import { createPortal } from 'react-dom'
/**
 * 悬浮录制按钮与 Stage 3 专业录制全流程（A1–A11 / B1）。
 *
 * 能力清单：
 *   - A1 采集模式：全屏 / 窗口 / 跨 DPI 框选区域 / A5 纯摄像头
 *   - A2 系统声音（WASAPI Loopback）与 A3 麦克风完全独立分轨落盘
 *   - A4 摄像头同录与热拔插容错（副轨断开不中断主录屏、不丢已落盘分块）
 *   - A6 防录屏捕获悬浮提词器（台词/字号/滚速/透明度）
 *   - A7 防录屏捕获悬浮控制条与暂停/继续（暂停期间不计有效时长）
 *   - A8 全局录制快捷键（开始/停止、暂停/继续、打标）与有效时间标记
 *   - A9 4K 60fps 与 A10 硬件编码器探测（NVENC/QSV/AMF 及软编回退）+ 原生 GPU 采集
 *   - A11 分块流式落盘（timeslice = 2000ms，零内存堆积）、磁盘异常安全收尾与断电恢复
 *   - B1 录制期全局真实光标轨迹与点击采集（支持多 DPI 边界与暂停联动）
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Alert,
  Badge,
  Button,
  Divider,
  Input,
  InputNumber,
  List,
  Modal,
  Segmented,
  Select,
  Skeleton,
  Slider,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  AudioOutlined,
  BorderOuterOutlined,
  CameraOutlined,
  DesktopOutlined,
  FileTextOutlined,
  FlagOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  KeyOutlined,
  LoadingOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SoundOutlined,
  StopOutlined,
  ThunderboltOutlined,
  VideoCameraOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import type {
  CapturedPointerEvent,
  CaptureRegionRect,
  GlobalRecordingHotkeys,
  HardwareEncoderProbeResult,
  RecoverableRecordingSummary,
  RecordingMarkerItem,
  RecordingTrackRole,
  TeleprompterSettings,
} from '../../../capture-types'
import { formatFileSize, type MediaAsset } from '../core/MediaAsset'

export interface CapturedRecordingBundle {
  primaryAsset: MediaAsset
  cameraAsset?: MediaAsset | null
  systemAudioPath?: string
  micAudioPath?: string
  pointerEvents: CapturedPointerEvent[]
  markers: RecordingMarkerItem[]
  encoderUsed?: string
  fallbackNotice?: string
  recoveryBoundaryNote?: string
}

interface Props {
  home?: boolean
  recordSlot?: HTMLDivElement | null
  /** 录制完成后回调，把主资产交给上层自动导入工程（向后兼容）。 */
  onAssetReady: (asset: MediaAsset) => void
  /** 录制完成后的完整分轨与光标/标记包回调；优先调用，若未传则回落到 onAssetReady。 */
  onRecordingReady?: (bundle: CapturedRecordingBundle) => void
}

type CaptureMode = 'screen' | 'window' | 'region' | 'cameraOnly'
type ResolutionCap = '1080p' | '1440p' | '4k'
type Source = Awaited<ReturnType<typeof window.dogsc.listCaptureSources>>[number]

interface TrackRuntime {
  role: RecordingTrackRole
  recorder: MediaRecorder
  stream: MediaStream
  stopped: boolean
  stopPromise: Promise<void>
  resolveStop: () => void
}

const CHUNK_TIMESLICE_MS = 2000
const BITRATE_PER_PIXEL = 0.085
const CACHE_TTL = 15_000

const DEFAULT_HOTKEYS: GlobalRecordingHotkeys = {
  toggleRecord: 'Control+Alt+R',
  togglePause: 'Control+Alt+P',
  addMarker: 'Control+Alt+M',
}

const DEFAULT_TELEPROMPTER: TeleprompterSettings = {
  text: '欢迎观看本次演示！\n\n您可以在此编辑口播台词，开启后悬浮提词器将在 Windows 录屏画面中自动隐藏，不会被录进视频。',
  fontSize: 24,
  speedPxPerSec: 40,
  paused: false,
  alwaysOnTop: true,
  opacity: 0.9,
}

const RESOLUTION_CAPS: Record<ResolutionCap, { width: number; height: number; label: string }> = {
  '1080p': { width: 1920, height: 1080, label: '1080p (1920×1080)' },
  '1440p': { width: 2560, height: 1440, label: '1440p (2560×1440)' },
  '4k': { width: 3840, height: 2160, label: '4K (3840×2160)' },
}

function formatMMSS(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0))
  const mm = String(Math.floor(safe / 60)).padStart(2, '0')
  const ss = String(safe % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

function pickVideoRecorderOptions(
  stream: MediaStream,
  targetFps: 30 | 60,
  cap: ResolutionCap
): MediaRecorderOptions {
  const settings = stream.getVideoTracks()[0]?.getSettings() ?? {}
  const maxDim = RESOLUTION_CAPS[cap]
  const width = Math.min(settings.width ?? maxDim.width, maxDim.width)
  const height = Math.min(settings.height ?? maxDim.height, maxDim.height)
  const rawBitrate = Math.round(width * height * targetFps * BITRATE_PER_PIXEL)
  const bitrate = Math.max(2_500_000, Math.min(rawBitrate, cap === '4k' ? 36_000_000 : 20_000_000))

  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm;codecs=h264',
    'video/webm',
  ]
  const mimeType = candidates.find(m => MediaRecorder.isTypeSupported(m)) ?? ''
  return {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: bitrate,
  }
}

function pickAudioRecorderOptions(): MediaRecorderOptions {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm']
  const mimeType = candidates.find(m => MediaRecorder.isTypeSupported(m)) ?? ''
  return {
    ...(mimeType ? { mimeType } : {}),
    audioBitsPerSecond: 192_000,
  }
}

/** 将所选逻辑/物理区域按实际采集轨道分辨率安全换算为偶像素 crop 矩形。 */
function computeRegionCrop(
  region: CaptureRegionRect,
  trackWidth: number,
  trackHeight: number
): { x: number; y: number; width: number; height: number } {
  const dispPhysW = Math.max(1, Math.round(region.displayBounds.width * region.scaleFactor))
  const dispPhysH = Math.max(1, Math.round(region.displayBounds.height * region.scaleFactor))
  const w = trackWidth > 0 ? trackWidth : dispPhysW
  const h = trackHeight > 0 ? trackHeight : dispPhysH
  const sx = w / dispPhysW
  const sy = h / dispPhysH

  const x = Math.max(0, Math.min(Math.round(region.physicalX * sx), Math.max(0, w - 16)))
  const y = Math.max(0, Math.min(Math.round(region.physicalY * sy), Math.max(0, h - 16)))
  const cw = Math.max(16, Math.floor(Math.min(region.physicalWidth * sx, w - x) / 2) * 2)
  const ch = Math.max(16, Math.floor(Math.min(region.physicalHeight * sy, h - y) / 2) * 2)
  return { x, y, width: cw, height: ch }
}

async function buildMediaAsset(
  filePath: string,
  fallbackName: string,
  idPrefix = 'rec'
): Promise<MediaAsset | null> {
  const desc = await window.dogsc.describeMedia(filePath)
  if (!desc.ok || !desc.path) return null
  return {
    id: `${idPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    path: desc.path,
    name: desc.name ?? fallbackName,
    duration: desc.duration ?? 0,
    width: desc.width ?? 0,
    height: desc.height ?? 0,
    fps: desc.fps ?? 0,
    size: desc.size ?? 0,
    origin: 'recording',
    createdAt: Date.now(),
    thumbnails: desc.thumbnails ?? [],
  }
}

function formatRecoveryStateTag(state: RecoverableRecordingSummary['state']): { color: string; text: string } {
  switch (state) {
    case 'partial_failed':
      return { color: 'error', text: '部分分轨失败' }
    case 'disk_full':
      return { color: 'error', text: '空间不足' }
    case 'interrupted':
      return { color: 'warning', text: '异常中断' }
    case 'paused':
      return { color: 'gold', text: '暂停未结束' }
    case 'failed':
      return { color: 'error', text: '写入/恢复失败' }
    default:
      return { color: 'processing', text: '未正常结束' }
  }
}

/**
 * R03：在写盘前优先于离屏 Canvas 对选定区域进行实时裁切，避免将选区外整屏像素写入磁盘分块。
 * 返回裁切后的 MediaStream 及清理函数；若当前环境不支持 canvas.captureStream 则返回 null 交由持久化元数据强裁切兜底。
 */
async function createPreCroppedRegionStream(
  sourceStream: MediaStream,
  crop: { x: number; y: number; width: number; height: number },
  fps: number
): Promise<{ stream: MediaStream; dispose: () => void } | null> {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  if (typeof canvas.captureStream !== 'function') return null
  canvas.width = Math.max(2, crop.width - (crop.width % 2))
  canvas.height = Math.max(2, crop.height - (crop.height % 2))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = sourceStream
  try {
    await video.play()
  } catch {
    video.srcObject = null
    return null
  }

  let disposed = false
  const drawFrame = () => {
    if (disposed || video.readyState < 2) return
    ctx.drawImage(
      video,
      crop.x,
      crop.y,
      crop.width,
      crop.height,
      0,
      0,
      canvas.width,
      canvas.height
    )
  }
  drawFrame()
  const intervalMs = Math.max(12, Math.floor(1000 / Math.max(15, fps)))
  const timerId = window.setInterval(drawFrame, intervalMs)
  const croppedStream = canvas.captureStream(fps)
  const dispose = () => {
    if (disposed) return
    disposed = true
    window.clearInterval(timerId)
    croppedStream.getTracks().forEach(t => t.stop())
    video.pause()
    video.srcObject = null
  }
  return { stream: croppedStream, dispose }
}

export default function RecordButton({ home, recordSlot, onAssetReady, onRecordingReady }: Props) {
  // ---- 弹窗与模式配置（A1 / A5）
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<CaptureMode>('screen')
  const [loadingSources, setLoadingSources] = useState(false)
  const [sources, setSources] = useState<Source[]>([])
  const [selectedScreenId, setSelectedScreenId] = useState<string>()
  const [selectedWindowId, setSelectedWindowId] = useState<string>()
  const [region, setRegion] = useState<CaptureRegionRect | null>(null)
  const [selectingRegion, setSelectingRegion] = useState(false)

  // ---- 音视频分轨配置（A2 / A3 / A4）
  const [systemAudio, setSystemAudio] = useState(false)
  const [micEnabled, setMicEnabled] = useState(false)
  const [micDeviceId, setMicDeviceId] = useState<string>('default')
  const [cameraEnabled, setCameraEnabled] = useState(false)
  const [cameraDeviceId, setCameraDeviceId] = useState<string>('default')
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([])
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([])

  // ---- 画质、编码器与原生 GPU 硬件采集（A9 / A10）
  const [fps, setFps] = useState<30 | 60>(30)
  const [maxResolution, setMaxResolution] = useState<ResolutionCap>('1080p')
  const [encoderProbe, setEncoderProbe] = useState<HardwareEncoderProbeResult | null>(null)
  const [probingEncoders, setProbingEncoders] = useState(false)
  const [useNativeCapture, setUseNativeCapture] = useState(false)
  const [nativeSourceMode, setNativeSourceMode] = useState<'ddagrab' | 'gdigrab'>('ddagrab')
  const [nativeDurationSec, setNativeDurationSec] = useState<number>(0)
  const [preferHardware, setPreferHardware] = useState(true)

  // ---- 提词器（A6）与全局快捷键（A8）
  const [teleprompterModalOpen, setTeleprompterModalOpen] = useState(false)
  const [teleprompterOpen, setTeleprompterOpen] = useState(false)
  const [teleprompterProtected, setTeleprompterProtected] = useState(false)
  const [teleprompter, setTeleprompter] = useState<TeleprompterSettings>(DEFAULT_TELEPROMPTER)

  const [hotkeysEnabled, setHotkeysEnabled] = useState(true)
  const [hotkeys, setHotkeys] = useState<GlobalRecordingHotkeys>(DEFAULT_HOTKEYS)
  const [hotkeyStatus, setHotkeyStatus] = useState<{
    toggleRecord: boolean
    togglePause: boolean
    addMarker: boolean
  } | null>(null)

  // ---- 分块恢复列表（A11）
  const [recoverableList, setRecoverableList] = useState<RecoverableRecordingSummary[]>([])
  const [recoveringId, setRecoveringId] = useState<string | null>(null)

  // ---- 录制运行态
  const [recording, setRecording] = useState(false)
  const [paused, setPaused] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [chunkCount, setChunkCount] = useState(0)
  const [markers, setMarkers] = useState<RecordingMarkerItem[]>([])
  const [activeTrackFlags, setActiveTrackFlags] = useState<{
    screen: boolean
    camera: boolean
    systemAudio: boolean
    micAudio: boolean
    cameraLost: boolean
    micLost: boolean
  }>({
    screen: false,
    camera: false,
    systemAudio: false,
    micAudio: false,
    cameraLost: false,
    micLost: false,
  })

  // ---- 运行时 Refs（避免重渲染、闭包旧值与内存积累）
  const tracksRef = useRef<Map<RecordingTrackRole, TrackRuntime>>(new Map())
  const sessionIdRef = useRef<string | null>(null)
  const activeModeRef = useRef<CaptureMode>('screen')
  const activeRegionCropRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  const preCropDisposeRef = useRef<(() => void) | null>(null)
  const chunkWritesRef = useRef<Promise<void>>(Promise.resolve())
  const diskFailureTriggeredRef = useRef(false)
  const recoveryBoundaryNoteRef = useRef<string | undefined>(undefined)
  const stoppingRef = useRef(false)
  const recordingRef = useRef(false)
  const pausedRef = useRef(false)
  const busyRef = useRef<string | null>(null)
  const nativeCapturingRef = useRef(false)
  const nativeSessionIdRef = useRef<string | null>(null)
  const pointerActiveRef = useRef(false)
  const timerRef = useRef<number | null>(null)
  const sessionStartMsRef = useRef<number>(0)
  const pausedAtMsRef = useRef<number | null>(null)
  const pausedAccumMsRef = useRef<number>(0)
  const markersRef = useRef<RecordingMarkerItem[]>([])
  const lastFallbackNoticeRef = useRef<string | undefined>(undefined)

  const cacheRef = useRef<{ at: number; list: Source[] } | null>(null)
  const thumbCacheRef = useRef<{ at: number; map: Map<string, string | null> } | null>(null)

  const handlersRef = useRef({
    toggleRecord: () => {},
    togglePause: () => {},
    addMarker: () => {},
    stop: () => {},
    onDeviceChange: () => {},
  })

  busyRef.current = busy

  const screenSources = useMemo(() => sources.filter(s => s.type === 'screen'), [sources])
  const windowSources = useMemo(() => sources.filter(s => s.type === 'window'), [sources])

  const deliverBundle = useCallback(
    (bundle: CapturedRecordingBundle) => {
      if (onRecordingReady) {
        onRecordingReady(bundle)
      } else {
        onAssetReady(bundle.primaryAsset)
      }
    },
    [onAssetReady, onRecordingReady]
  )

  const getActiveDurationSec = useCallback((nowMs = Date.now()): number => {
    if (!sessionStartMsRef.current) return 0
    const effectiveNow = pausedAtMsRef.current ?? nowMs
    return Math.max(0, (effectiveNow - sessionStartMsRef.current - pausedAccumMsRef.current) / 1000)
  }, [])

  // ---- 枚举媒体设备（麦克风 / 摄像头）
  const refreshMediaDevices = useCallback(async (): Promise<MediaDeviceInfo[]> => {
    if (!navigator.mediaDevices?.enumerateDevices) return []
    try {
      const all = await navigator.mediaDevices.enumerateDevices()
      const mics = all.filter(d => d.kind === 'audioinput')
      const cams = all.filter(d => d.kind === 'videoinput')
      setAudioInputs(mics)
      setVideoInputs(cams)
      setMicDeviceId(prev =>
        prev === 'default' || mics.some(d => d.deviceId === prev)
          ? prev
          : mics[0]?.deviceId ?? 'default'
      )
      setCameraDeviceId(prev =>
        prev === 'default' || cams.some(d => d.deviceId === prev)
          ? prev
          : cams[0]?.deviceId ?? 'default'
      )
      return all
    } catch {
      return []
    }
  }, [])

  // ---- 探测硬件编码器（A10）
  const refreshHardwareEncoders = useCallback(async (forceRefresh = false) => {
    if (!window.dogsc?.probeHardwareEncoders) return
    setProbingEncoders(true)
    try {
      const res = await window.dogsc.probeHardwareEncoders({ forceRefresh })
      setEncoderProbe(res)
    } catch (err) {
      message.warning(`探测硬件编码器失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setProbingEncoders(false)
    }
  }, [])

  // ---- 扫描可恢复录制（A11）
  const refreshRecoverableRecordings = useCallback(async () => {
    if (!window.dogsc?.listRecoverableRecordings) return
    try {
      const list = await window.dogsc.listRecoverableRecordings()
      setRecoverableList(list)
    } catch {
      setRecoverableList([])
    }
  }, [])

  // ---- 枚举屏幕/窗口源（带短时缓存，点击弹窗零阻塞）
  const freshSources = useCallback(async (force = false): Promise<Source[]> => {
    const c = cacheRef.current
    if (!force && c && Date.now() - c.at < CACHE_TTL) return c.list
    const list = await window.dogsc.listCaptureSources({ withThumbnails: false })
    cacheRef.current = { at: Date.now(), list }
    return list
  }, [])

  const freshThumbnails = useCallback(async (force = false): Promise<Map<string, string | null>> => {
    const c = thumbCacheRef.current
    if (!force && c && Date.now() - c.at < CACHE_TTL) return c.map
    const thumbs = await window.dogsc.loadThumbnails(320)
    const map = new Map(thumbs.map(t => [t.id, t.thumbnail]))
    thumbCacheRef.current = { at: Date.now(), map }
    return map
  }, [])

  const refreshSources = useCallback(
    async (force = false) => {
      const cached = !force && cacheRef.current && Date.now() - cacheRef.current.at < CACHE_TTL
      if (!cached) setLoadingSources(true)

      const [listResult, thumbsResult] = await Promise.allSettled([
        freshSources(force),
        freshThumbnails(force),
      ])

      if (listResult.status === 'rejected') {
        setLoadingSources(false)
        const err = listResult.reason
        message.error(`枚举录制源失败：${err instanceof Error ? err.message : String(err)}`)
        return
      }

      const list = listResult.value
      setSources(list)
      const firstScreen = list.find(s => s.type === 'screen')?.id
      const firstWindow = list.find(s => s.type === 'window')?.id
      setSelectedScreenId(prev =>
        prev && list.some(s => s.id === prev && s.type === 'screen') ? prev : firstScreen
      )
      setSelectedWindowId(prev =>
        prev && list.some(s => s.id === prev && s.type === 'window') ? prev : firstWindow
      )
      setLoadingSources(false)

      if (thumbsResult.status === 'fulfilled') {
        const map = thumbsResult.value
        setSources(prev => prev.map(s => ({ ...s, thumbnail: map.get(s.id) ?? s.thumbnail })))
      }
    },
    [freshSources, freshThumbnails]
  )

  // ---- 应用 / 释放全局快捷键（A8）
  const applyGlobalHotkeys = useCallback(
    async (enabled: boolean, cfg: GlobalRecordingHotkeys, silent = false) => {
      if (!window.dogsc?.registerRecordingHotkeys || !window.dogsc?.unregisterRecordingHotkeys) return
      if (!enabled) {
        await window.dogsc.unregisterRecordingHotkeys().catch(() => undefined)
        setHotkeyStatus(null)
        if (!silent) message.info('已停用全局录制快捷键')
        return
      }
      try {
        const st = await window.dogsc.registerRecordingHotkeys(cfg)
        setHotkeyStatus(st)
        if (!silent) {
          const failed: string[] = []
          if (!st.toggleRecord) failed.push(`开始/停止(${cfg.toggleRecord})`)
          if (!st.togglePause) failed.push(`暂停/继续(${cfg.togglePause})`)
          if (!st.addMarker) failed.push(`打标(${cfg.addMarker})`)
          if (failed.length > 0) {
            message.warning(`部分全局快捷键注册失败（可能被其他程序占用）：${failed.join('、')}`)
          } else {
            message.success('全局录制快捷键已生效')
          }
        }
      } catch (err) {
        if (!silent) {
          message.warning(`注册快捷键失败：${err instanceof Error ? err.message : String(err)}`)
        }
      }
    },
    []
  )

  // ---- 提词器控制（A6）
  const handleOpenOrUpdateTeleprompter = useCallback(async () => {
    try {
      const res = await window.dogsc.openTeleprompter(teleprompter)
      setTeleprompterOpen(res.opened)
      setTeleprompterProtected(res.contentProtected)
      message.success(
        res.contentProtected
          ? '提词器已打开（已启用防录屏捕获保护）'
          : '提词器已打开'
      )
    } catch (err) {
      message.error(`打开提词器失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [teleprompter])

  const handleCloseTeleprompter = useCallback(async () => {
    try {
      await window.dogsc.closeTeleprompter()
      setTeleprompterOpen(false)
      message.info('已关闭悬浮提词器')
    } catch {
      // ignore
    }
  }, [])

  // ---- 框选区域（A1）
  const handleSelectRegion = useCallback(async () => {
    setSelectingRegion(true)
    try {
      const picked = await window.dogsc.selectCaptureRegion()
      if (picked) {
        setRegion(picked)
        message.success(
          `已选定区域：${picked.width}×${picked.height} 逻辑像素（物理 ${picked.physicalWidth}×${picked.physicalHeight}，DPI ${Math.round(picked.scaleFactor * 100)}%）`
        )
      } else {
        message.info('已取消区域框选')
      }
    } catch (err) {
      message.error(`区域框选失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSelectingRegion(false)
    }
  }, [])

  // ---- 打开录制配置弹窗（立即弹出，后台并行拉取源/设备/编码器/恢复列表）
  const openPicker = useCallback(() => {
    setOpen(true)
    if (cacheRef.current) {
      const cachedThumbs = thumbCacheRef.current?.map
      setSources(
        cacheRef.current.list.map(s => ({
          ...s,
          thumbnail: cachedThumbs?.get(s.id) ?? s.thumbnail,
        }))
      )
    }
    void refreshSources(false)
    void refreshMediaDevices()
    void refreshHardwareEncoders(false)
    void refreshRecoverableRecordings()
    if (hotkeysEnabled) {
      void applyGlobalHotkeys(true, hotkeys, true)
    }
  }, [
    applyGlobalHotkeys,
    hotkeys,
    hotkeysEnabled,
    refreshHardwareEncoders,
    refreshMediaDevices,
    refreshRecoverableRecordings,
    refreshSources,
  ])

  // ---- 监听悬浮控制条/全局快捷键命令、设备热拔插以及卸载清理
  useEffect(() => {
    const offCmd = window.dogsc?.onRecordingControlCommand?.(cmd => {
      if (cmd === 'toggleRecord') handlersRef.current.toggleRecord()
      else if (cmd === 'togglePause') handlersRef.current.togglePause()
      else if (cmd === 'addMarker') handlersRef.current.addMarker()
      else if (cmd === 'stop') handlersRef.current.stop()
    })

    const onDeviceChange = () => {
      handlersRef.current.onDeviceChange()
    }
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange)

    return () => {
      offCmd?.()
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange)
      if (timerRef.current) {
        window.clearInterval(timerRef.current)
        timerRef.current = null
      }
      for (const tr of tracksRef.current.values()) {
        try {
          if (tr.recorder.state !== 'inactive') tr.recorder.stop()
        } catch {
          // ignore
        }
        tr.stream.getTracks().forEach(t => t.stop())
      }
      tracksRef.current.clear()
      if (pointerActiveRef.current) {
        pointerActiveRef.current = false
        void window.dogsc?.stopPointerCapture?.().catch(() => undefined)
      }
      void window.dogsc?.unregisterRecordingHotkeys?.().catch(() => undefined)
      void window.dogsc?.closeFloatingControlBar?.().catch(() => undefined)
    }
  }, [])

  // ---- 计算 B1 光标采集物理边界（窗口模式携带 targetWindowHwnd 实时追踪客户区）
  const resolvePointerBounds = useCallback(
    async (captureMode: CaptureMode, sourceId?: string) => {
      if (captureMode === 'region' && region) {
        return {
          physicalX: Math.round(region.displayBounds.x * region.scaleFactor) + region.physicalX,
          physicalY: Math.round(region.displayBounds.y * region.scaleFactor) + region.physicalY,
          physicalWidth: region.physicalWidth,
          physicalHeight: region.physicalHeight,
          dpiScale: region.scaleFactor,
        }
      }
      const winMatch = captureMode === 'window' && sourceId ? sourceId.match(/^window:(\d+):/i) : null
      const targetWindowHwnd = winMatch ? Number(winMatch[1]) : undefined
      const displays = await window.dogsc.listDisplays().catch(() => [])
      const targetDisplayId = screenSources.find(s => s.id === sourceId)?.displayId
      const disp =
        (targetDisplayId ? displays.find(d => d.id === targetDisplayId) : null) ??
        displays.find(d => d.bounds.x === 0 && d.bounds.y === 0) ??
        displays[0]
      const scale = disp?.scaleFactor || window.devicePixelRatio || 1
      return {
        physicalX: Math.round((disp?.bounds.x ?? 0) * scale),
        physicalY: Math.round((disp?.bounds.y ?? 0) * scale),
        physicalWidth: Math.max(16, Math.round((disp?.bounds.width ?? window.screen.width) * scale)),
        physicalHeight: Math.max(16, Math.round((disp?.bounds.height ?? window.screen.height) * scale)),
        dpiScale: scale,
        ...(targetWindowHwnd && Number.isSafeInteger(targetWindowHwnd) && targetWindowHwnd > 0
          ? { targetWindowHwnd }
          : {}),
      }
    },
    [region, screenSources]
  )

  // ---- 安全清理当前运行资源（用于启动失败回滚）
  const abortActiveResources = useCallback(async () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    for (const tr of tracksRef.current.values()) {
      tr.stopped = true
      try {
        if (tr.recorder.state !== 'inactive') tr.recorder.stop()
      } catch {
        // ignore
      }
      tr.stream.getTracks().forEach(t => t.stop())
      tr.resolveStop()
    }
    tracksRef.current.clear()
    if (pointerActiveRef.current) {
      pointerActiveRef.current = false
      await window.dogsc.stopPointerCapture().catch(() => [])
    }
    recordingRef.current = false
    pausedRef.current = false
    stoppingRef.current = false
    nativeCapturingRef.current = false
    sessionIdRef.current = null
    setRecording(false)
    setPaused(false)
    await window.dogsc.closeFloatingControlBar().catch(() => undefined)
    await window.dogsc.unregisterRecordingHotkeys().catch(() => undefined)
  }, [])

  // ---- 停止单个副轨（A4 热拔插容错：绝不中断主录屏、不丢已落盘分块）
  const stopSingleAuxTrack = useCallback(
    (role: 'camera' | 'micAudio' | 'systemAudio', warnText: string) => {
      const tr = tracksRef.current.get(role)
      if (!tr || tr.stopped) return
      tr.stopped = true
      try {
        if (tr.recorder.state !== 'inactive') tr.recorder.stop()
      } catch {
        tr.resolveStop()
      }
      tr.stream.getTracks().forEach(t => {
        t.onended = null
        t.stop()
      })
      setActiveTrackFlags(prev => ({
        ...prev,
        [role]: false,
        cameraLost: role === 'camera' ? true : prev.cameraLost,
        micLost: role === 'micAudio' ? true : prev.micLost,
      }))
      message.warning(warnText, 6)
    },
    []
  )

  // ---- 将分块实时写入磁盘，绝不在内存累积 Blob 数组（A11）
  const enqueueChunkWrite = useCallback((track: RecordingTrackRole, blob: Blob) => {
    if (!blob || blob.size === 0) return
    const sid = sessionIdRef.current
    if (!sid) return
    const activeSec = Number(getActiveDurationSec().toFixed(2))
    chunkWritesRef.current = chunkWritesRef.current.then(async () => {
      if (diskFailureTriggeredRef.current) return
      try {
        const ab = await blob.arrayBuffer()
        const bytes = new Uint8Array(ab)
        const res = await window.dogsc.appendRecordingChunk({
          sessionId: sid,
          track,
          data: bytes,
          activeDurationSec: activeSec,
        })
        if (res.ok) {
          if (track === 'screen' || (activeModeRef.current === 'cameraOnly' && track === 'camera')) {
            setChunkCount(res.chunkCount)
          }
        } else {
          diskFailureTriggeredRef.current = true
          recoveryBoundaryNoteRef.current = res.recoveryBoundaryNote
          const errMsg = res.error || '磁盘写入失败（可能空间不足）'
          Modal.warning({
            title: '磁盘写入异常，已自动安全停止录制',
            content: (
              <Space direction="vertical" size={4}>
                <Typography.Text>{errMsg}</Typography.Text>
                {res.recoveryBoundaryNote && (
                  <Typography.Text type="secondary">{res.recoveryBoundaryNote}</Typography.Text>
                )}
                <Typography.Text type="secondary">
                  正在自动合并并保留此前已安全落盘的分块…
                </Typography.Text>
              </Space>
            ),
            okText: '知道了',
          })
          handlersRef.current.stop()
        }
      } catch (err) {
        if (!diskFailureTriggeredRef.current) {
          diskFailureTriggeredRef.current = true
          message.error(`分块落盘异常：${err instanceof Error ? err.message : String(err)}`)
          handlersRef.current.stop()
        }
      }
    })
  }, [getActiveDurationSec])

  // ---- 为指定轨道创建独立 MediaRecorder 并挂接分块落盘
  const registerTrackRecorder = useCallback(
    (role: RecordingTrackRole, stream: MediaStream, options: MediaRecorderOptions): TrackRuntime => {
      let resolveStop = () => {}
      const stopPromise = new Promise<void>(resolve => {
        resolveStop = resolve
      })
      const recorder = new MediaRecorder(stream, options)
      const runtime: TrackRuntime = {
        role,
        recorder,
        stream,
        stopped: false,
        stopPromise,
        resolveStop,
      }
      recorder.ondataavailable = e => {
        if (e.data && e.data.size > 0) {
          enqueueChunkWrite(role, e.data)
        }
      }
      recorder.onstop = () => {
        runtime.stopped = true
        resolveStop()
      }
      recorder.onerror = e => {
        const errMsg = (e as unknown as { error?: Error }).error?.message ?? '未知编码错误'
        if (role === 'screen' || (activeModeRef.current === 'cameraOnly' && role === 'camera')) {
          message.error(`主录制轨出错：${errMsg}，正在保存已落盘内容`)
          handlersRef.current.stop()
        } else {
          stopSingleAuxTrack(
            role as 'camera' | 'micAudio' | 'systemAudio',
            `副轨（${role}）编码异常（${errMsg}），已停止该副轨，主画面继续录制`
          )
        }
      }
      tracksRef.current.set(role, runtime)
      return runtime
    },
    [enqueueChunkWrite, stopSingleAuxTrack]
  )

  // ---- 监听设备热拔插（A4）
  const handleDeviceChange = useCallback(async () => {
    const devices = await refreshMediaDevices()
    if (!recordingRef.current || stoppingRef.current || nativeCapturingRef.current) return

    const camRt = tracksRef.current.get('camera')
    if (camRt && !camRt.stopped && activeModeRef.current !== 'cameraOnly') {
      const vt = camRt.stream.getVideoTracks()[0]
      const devId = vt?.getSettings().deviceId
      const missing =
        vt?.readyState === 'ended' ||
        (Boolean(devId) && devices.length > 0 && !devices.some(d => d.kind === 'videoinput' && d.deviceId === devId))
      if (missing) {
        stopSingleAuxTrack(
          'camera',
          '检测到摄像头设备断开，已安全停止摄像头副轨并保留已落盘分块，屏幕录制继续进行'
        )
      }
    }

    const micRt = tracksRef.current.get('micAudio')
    if (micRt && !micRt.stopped) {
      const at = micRt.stream.getAudioTracks()[0]
      const devId = at?.getSettings().deviceId
      const missing =
        at?.readyState === 'ended' ||
        (Boolean(devId) && devices.length > 0 && !devices.some(d => d.kind === 'audioinput' && d.deviceId === devId))
      if (missing) {
        stopSingleAuxTrack(
          'micAudio',
          '检测到麦克风设备断开，已安全停止麦克风音轨并保留已落盘分块，主画面录制继续进行'
        )
      }
    }
  }, [refreshMediaDevices, stopSingleAuxTrack])

  // ---- 暂停 / 继续录制（A7 + B1 + R09 原生 GPU 交互式分段联动）
  const togglePause = useCallback(() => {
    if (!recordingRef.current || stoppingRef.current) return
    if (nativeCapturingRef.current) {
      const nsid = nativeSessionIdRef.current
      if (!nsid) return
      if (!pausedRef.current) {
        pausedAtMsRef.current = Date.now()
        pausedRef.current = true
        setPaused(true)
        if (pointerActiveRef.current) {
          void window.dogsc.pausePointerCapture().catch(() => undefined)
        }
        const activeSec = Number(getActiveDurationSec().toFixed(2))
        void window.dogsc.updateFloatingControlBar(Math.floor(activeSec), true).catch(() => undefined)
        void window.dogsc.pauseNativeInteractiveCapture(nsid).then(res => {
          if (!res.ok) message.warning(`原生录制暂停异常：${res.error ?? '未知错误'}`)
        })
      } else {
        const delta = pausedAtMsRef.current ? Math.max(0, Date.now() - pausedAtMsRef.current) : 0
        pausedAccumMsRef.current += delta
        pausedAtMsRef.current = null
        pausedRef.current = false
        setPaused(false)
        if (pointerActiveRef.current) {
          void window.dogsc.resumePointerCapture().catch(() => undefined)
        }
        const activeSec = Number(getActiveDurationSec().toFixed(2))
        void window.dogsc.updateFloatingControlBar(Math.floor(activeSec), false).catch(() => undefined)
        void window.dogsc.resumeNativeInteractiveCapture(nsid).then(res => {
          if (!res.ok && nativeSessionIdRef.current === nsid) {
            pausedRef.current = true
            pausedAtMsRef.current = Date.now()
            setPaused(true)
            void window.dogsc.pausePointerCapture().catch(() => undefined)
            void window.dogsc.updateFloatingControlBar(Math.floor(activeSec), true)
            message.warning(res.error ?? '原生录制恢复异常')
          }
        })
      }
      return
    }
    const sid = sessionIdRef.current
    if (!pausedRef.current) {
      pausedAtMsRef.current = Date.now()
      pausedRef.current = true
      setPaused(true)
      for (const tr of tracksRef.current.values()) {
        if (!tr.stopped && tr.recorder.state === 'recording') {
          try {
            tr.recorder.pause()
          } catch {
            // ignore
          }
        }
      }
      if (pointerActiveRef.current) {
        void window.dogsc.pausePointerCapture().catch(() => undefined)
      }
      const activeSec = Number(getActiveDurationSec().toFixed(2))
      if (sid) {
        void window.dogsc
          .updateRecordingSessionMeta({
            sessionId: sid,
            state: 'paused',
            pausedMs: pausedAccumMsRef.current,
            activeDurationSec: activeSec,
          })
          .catch(() => undefined)
      }
      void window.dogsc.updateFloatingControlBar(Math.floor(activeSec), true).catch(() => undefined)
    } else {
      const delta = pausedAtMsRef.current ? Math.max(0, Date.now() - pausedAtMsRef.current) : 0
      pausedAccumMsRef.current += delta
      pausedAtMsRef.current = null
      pausedRef.current = false
      setPaused(false)
      for (const tr of tracksRef.current.values()) {
        if (!tr.stopped && tr.recorder.state === 'paused') {
          try {
            tr.recorder.resume()
          } catch {
            // ignore
          }
        }
      }
      if (pointerActiveRef.current) {
        void window.dogsc.resumePointerCapture().catch(() => undefined)
      }
      const activeSec = Number(getActiveDurationSec().toFixed(2))
      if (sid) {
        void window.dogsc
          .updateRecordingSessionMeta({
            sessionId: sid,
            state: 'recording',
            pausedMs: pausedAccumMsRef.current,
            activeDurationSec: activeSec,
          })
          .catch(() => undefined)
      }
      void window.dogsc.updateFloatingControlBar(Math.floor(activeSec), false).catch(() => undefined)
    }
  }, [getActiveDurationSec])

  // ---- 添加有效时间标记（A8）
  const addMarker = useCallback(
    (customLabel?: string) => {
      if (!recordingRef.current || stoppingRef.current) return
      const t = Number(getActiveDurationSec().toFixed(2))
      const idx = markersRef.current.length + 1
      const item: RecordingMarkerItem = {
        id: `mk_${Date.now()}_${idx}`,
        time: t,
        label: customLabel?.trim() || `标记 #${idx}`,
      }
      const next = [...markersRef.current, item]
      markersRef.current = next
      setMarkers(next)
      const sid = sessionIdRef.current
      if (sid) {
        void window.dogsc
          .updateRecordingSessionMeta({
            sessionId: sid,
            activeDurationSec: t,
            markers: next,
          })
          .catch(() => undefined)
      }
      message.info(`已添加「${item.label}」@ ${formatMMSS(t)}`, 1.5)
    },
    [getActiveDurationSec]
  )

  // ---- 加载已合并结果到编辑器
  const loadFinalizedIntoEditor = useCallback(
    async (
      result: Awaited<ReturnType<typeof window.dogsc.finalizeRecordingSession>>,
      pointerEvents: CapturedPointerEvent[],
      msgKey: string,
      extraFallbackNotice?: string
    ) => {
      if (!result.ok) {
        message.error({
          content: `合并录制失败：${result.error ?? '未找到有效分块'}`,
          key: msgKey,
          duration: 8,
        })
        return false
      }

      const primaryPath = result.screenPath || result.cameraPath
      if (!primaryPath) {
        message.error({ content: '未生成可载入的视频文件', key: msgKey, duration: 6 })
        return false
      }

      message.loading({ content: '正在载入到编辑器…', key: msgKey, duration: 0 })
      const primaryAsset = await buildMediaAsset(
        primaryPath,
        result.screenPath ? '屏幕录制' : '摄像头录制',
        'rec'
      )
      const cameraAsset =
        result.screenPath && result.cameraPath
          ? await buildMediaAsset(result.cameraPath, '摄像头画面', 'cam')
          : null

      if (!primaryAsset) {
        message.warning({
          content: (
            <Space>
              <span>已生成录制文件，但载入编辑器失败</span>
              <Typography.Link onClick={() => void window.dogsc.revealFile(primaryPath)}>
                打开所在文件夹
              </Typography.Link>
            </Space>
          ),
          key: msgKey,
          duration: 8,
        })
        return false
      }

      const mergedNotice = [extraFallbackNotice, result.fallbackNotice].filter(Boolean).join('；') || undefined
      const bundle: CapturedRecordingBundle = {
        primaryAsset,
        cameraAsset,
        systemAudioPath: result.systemAudioPath,
        micAudioPath: result.micAudioPath,
        pointerEvents,
        markers: result.markers ?? markersRef.current,
        encoderUsed: result.encoderUsed,
        fallbackNotice: mergedNotice,
        recoveryBoundaryNote: recoveryBoundaryNoteRef.current ?? result.recoveryBoundaryNote,
      }
      deliverBundle(bundle)

      const trackTags: string[] = []
      if (result.screenPath) trackTags.push('主画面')
      if (result.cameraPath) trackTags.push('摄像头')
      if (result.systemAudioPath) trackTags.push('系统声')
      if (result.micAudioPath) trackTags.push('麦克风')
      if (pointerEvents.length > 0) trackTags.push(`${pointerEvents.length}条光标点`)
      if (bundle.markers.length > 0) trackTags.push(`${bundle.markers.length}个标记`)

      if (result.partialFailure) {
        message.warning({
          content: `主画面已载入，但部分分轨失败（${result.error ?? '请查看恢复列表重试'}），失败轨原始分块已保留在恢复列表可供重试`,
          key: msgKey,
          duration: 10,
        })
      } else {
        message.success({
          content: `录制完成并已载入编辑器（${trackTags.join(' · ')} · 编码 ${result.encoderUsed}）`,
          key: msgKey,
          duration: 4,
        })
      }
      return true
    },
    [deliverBundle]
  )

  // ---- 停止录制、等待全部落盘分块并合并分轨（A11 + B1 + R09 原生 GPU 交互式停止）
  const stopRecording = useCallback(async () => {
    if (!recordingRef.current || stoppingRef.current) return
    if (nativeCapturingRef.current) {
      const nsid = nativeSessionIdRef.current
      if (!nsid) return
      stoppingRef.current = true
      recordingRef.current = false
      pausedRef.current = false
      nativeCapturingRef.current = false
      nativeSessionIdRef.current = null

      if (timerRef.current) {
        window.clearInterval(timerRef.current)
        timerRef.current = null
      }
      setRecording(false)
      setPaused(false)
      void window.dogsc.closeFloatingControlBar().catch(() => undefined)
      void window.dogsc.unregisterRecordingHotkeys().catch(() => undefined)

      const key = 'native-hw-stop'
      setBusy('正在完成原生 GPU 分段合并…')
      message.loading({ content: '正在结束原生 GPU 录制并封装 MP4…', key, duration: 0 })
      try {
        const pointerEvents = pointerActiveRef.current
          ? await window.dogsc.stopPointerCapture().catch(() => [] as CapturedPointerEvent[])
          : []
        pointerActiveRef.current = false

        const res = await window.dogsc.stopNativeInteractiveCapture(nsid)
        if (!res.ok) {
          message.error({ content: `原生硬件采集失败：${res.stderr?.slice(-200) || '未知错误'}`, key, duration: 8 })
          return
        }
        if (res.fallbackNotice) message.warning(res.fallbackNotice, 6)
        const primaryAsset = await buildMediaAsset(res.outputPath, '硬件录制', 'hw')
        if (!primaryAsset) {
          message.warning({ content: '硬件采集已完成，但载入编辑器失败', key, duration: 8 })
          return
        }
        deliverBundle({
          primaryAsset,
          cameraAsset: null,
          pointerEvents,
          markers: markersRef.current,
          encoderUsed: res.encoderUsed,
          fallbackNotice: res.fallbackNotice,
        })
        const statText = res.stats
          ? ` · 实测 ${res.stats.width}×${res.stats.height} @ ${res.stats.actualFps}fps`
          : ''
        message.success({
          content: `原生 GPU 采集完成并已载入（编码 ${res.encoderUsed} · ${res.segmentCount} 段${statText}）`,
          key,
          duration: 5,
        })
      } catch (err) {
        message.error({ content: `停止原生采集失败：${err instanceof Error ? err.message : String(err)}`, key, duration: 8 })
      } finally {
        stoppingRef.current = false
        setBusy(null)
      }
      return
    }
    stoppingRef.current = true
    recordingRef.current = false
    pausedRef.current = false

    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    setRecording(false)
    setPaused(false)

    // 释放全局快捷键与悬浮控制条（A7 / A8）
    void window.dogsc.closeFloatingControlBar().catch(() => undefined)
    void window.dogsc.unregisterRecordingHotkeys().catch(() => undefined)

    const key = 'rec-finalize'
    setBusy('正在收尾并保存分块…')
    message.loading({ content: '正在结束录制并落盘最后分块…', key, duration: 0 })

    try {
      const activeTracks = Array.from(tracksRef.current.values())
      for (const tr of activeTracks) {
        if (!tr.stopped) {
          try {
            if (tr.recorder.state !== 'inactive') tr.recorder.stop()
            else tr.resolveStop()
          } catch {
            tr.resolveStop()
          }
        }
      }

      // 等待各轨 MediaRecorder 触发末块 ondataavailable 与 onstop（最多等待 5 秒防挂起）
      await Promise.race([
        Promise.all(activeTracks.map(t => t.stopPromise)),
        new Promise<void>(resolve => window.setTimeout(resolve, 5000)),
      ])

      for (const tr of activeTracks) {
        tr.stream.getTracks().forEach(t => {
          t.onended = null
          t.stop()
        })
      }
      tracksRef.current.clear()
      if (preCropDisposeRef.current) {
        preCropDisposeRef.current()
        preCropDisposeRef.current = null
      }

      // 等待所有串行 IPC 写入落盘完成
      await chunkWritesRef.current.catch(() => undefined)

      // 停止并收集真实光标轨迹（B1）
      const pointerEvents = pointerActiveRef.current
        ? await window.dogsc.stopPointerCapture().catch(() => [] as CapturedPointerEvent[])
        : []
      pointerActiveRef.current = false

      const sid = sessionIdRef.current
      sessionIdRef.current = null
      if (!sid) {
        message.warning({ content: '没有找到活动录制会话', key, duration: 4 })
        return
      }

      const finalActiveSec = Number(getActiveDurationSec().toFixed(2))
      await window.dogsc
        .updateRecordingSessionMeta({
          sessionId: sid,
          activeDurationSec: finalActiveSec,
          pausedMs: pausedAccumMsRef.current,
          markers: markersRef.current,
        })
        .catch(() => undefined)

      message.loading({ content: '正在合并分轨并编码输出…', key, duration: 0 })
      const finalized = await window.dogsc.finalizeRecordingSession({
        sessionDirOrId: sid,
        pointerEvents,
        regionCrop: activeRegionCropRef.current,
      })
      await loadFinalizedIntoEditor(finalized, pointerEvents, key, lastFallbackNoticeRef.current)
      void refreshRecoverableRecordings()
    } catch (err) {
      message.error({
        content: `结束录制失败：${err instanceof Error ? err.message : String(err)}`,
        key,
        duration: 8,
      })
    } finally {
      stoppingRef.current = false
      setBusy(null)
    }
  }, [getActiveDurationSec, loadFinalizedIntoEditor, refreshRecoverableRecordings])

  // ---- 获取桌面视频轨（含 A2 WASAPI Loopback 系统声音及降级逻辑）
  const acquireDesktopCapture = useCallback(
    async (
      sourceId: string,
      wantSystemAudio: boolean
    ): Promise<{ videoStream: MediaStream; systemAudioStream: MediaStream | null; fallbackNotice?: string }> => {
      const maxDim = RESOLUTION_CAPS[maxResolution]
      let fallbackNotice: string | undefined

      if (wantSystemAudio) {
        try {
          await window.dogsc.prepareDisplayMedia({ sourceId, systemAudio: true })
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: { cursor: 'never' } as MediaTrackConstraints,
            audio: true,
          })
          const vTracks = displayStream.getVideoTracks()
          if (vTracks.length === 0) {
            displayStream.getTracks().forEach(t => t.stop())
            throw new Error('未获取到桌面视频轨')
          }
          await vTracks[0]
            .applyConstraints({
              frameRate: { ideal: fps, max: fps },
              width: { max: maxDim.width },
              height: { max: maxDim.height },
            })
            .catch(() => undefined)

          const videoStream = new MediaStream(vTracks)
          const aTracks = displayStream.getAudioTracks()
          if (aTracks.length > 0) {
            return { videoStream, systemAudioStream: new MediaStream(aTracks) }
          }
          fallbackNotice = '系统声音 (WASAPI Loopback) 未返回音频轨道，已自动降级为仅录屏继续录制'
          message.warning(fallbackNotice, 5)
          return { videoStream, systemAudioStream: null, fallbackNotice }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          fallbackNotice = `系统声音 (WASAPI Loopback) 不可用（${reason}），已自动降级为仅录屏继续录制`
          message.warning(fallbackNotice, 5)
        }
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          // Electron 旧式约束：mandatory 不能与新式的 frameRate/advanced 混用
          // @ts-expect-error chrome 专有字段
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: sourceId,
            maxFrameRate: fps,
            minFrameRate: 1,
            maxWidth: maxDim.width,
            maxHeight: maxDim.height,
          },
        },
      })
      return { videoStream: stream, systemAudioStream: null, fallbackNotice }
    },
    [fps, maxResolution]
  )

  // ---- 原生 GPU 交互式硬件采集（R09 / A7 / A8 / A9 / A10：支持选屏、真暂停/恢复、随时停止、打标）
  const startNativeHardwareCaptureFlow = useCallback(async () => {
    if (mode === 'region' && !region) {
      message.warning('区域模式请先点击「框选区域」')
      return
    }
    const key = 'native-hw-capture'
    const selectedDisplayId =
      mode === 'region' && region
        ? region.displayId
        : screenSources.find(s => s.id === selectedScreenId)?.displayId
    if (!selectedDisplayId) {
      message.warning('无法确认显示器，请刷新后重新选择')
      return
    }

    setBusy(`正在启动原生 GPU 采集（${nativeSourceMode} · ${fps}fps）…`)
    try {
      const startRes = await window.dogsc.startNativeInteractiveCapture({
        fps,
        sourceMode: nativeSourceMode,
        displayId: selectedDisplayId,
        region: mode === 'region' ? region : null,
        preferHardware,
      })
      if (!startRes.ok) {
        message.error({
          content: `启动原生 GPU 采集失败：${startRes.error ?? '未知错误'}`,
          key,
          duration: 8,
        })
        return
      }

      nativeSessionIdRef.current = startRes.sessionId
      nativeCapturingRef.current = true
      recordingRef.current = true
      pausedRef.current = false
      stoppingRef.current = false
      markersRef.current = []
      sessionStartMsRef.current = Date.now()
      pausedAtMsRef.current = null
      pausedAccumMsRef.current = 0
      setMarkers([])
      setElapsed(0)
      setPaused(false)
      setRecording(true)
      setOpen(false)
      setActiveTrackFlags({
        screen: true,
        camera: false,
        systemAudio: false,
        micAudio: false,
        cameraLost: false,
        micLost: false,
      })

      if (hotkeysEnabled) {
        void applyGlobalHotkeys(true, hotkeys, true)
      }
      const bounds = await resolvePointerBounds(mode, selectedScreenId)
      await window.dogsc.startPointerCapture(bounds).catch(() => undefined)
      pointerActiveRef.current = true

      await window.dogsc.openFloatingControlBar().catch(() => undefined)
      await window.dogsc.updateFloatingControlBar(0, false).catch(() => undefined)
      timerRef.current = window.setInterval(() => {
        if (pausedRef.current) return
        const sec = Math.floor(getActiveDurationSec())
        const sid = nativeSessionIdRef.current
        if (sid) void window.dogsc.nativeStatus(sid).then(error => {
          if (error && nativeSessionIdRef.current === sid) void stopRecording()
        }).catch(() => undefined)
        if (nativeCapturingRef.current && nativeDurationSec > 0 && sec >= nativeDurationSec) {
          void stopRecording()
          return
        }
        setElapsed(sec)
        void window.dogsc.updateFloatingControlBar(sec, false).catch(() => undefined)
      }, 1000)

      if (startRes.fallbackNotice) {
        message.warning(startRes.fallbackNotice, 6)
      }
      message.success({
        content: `原生 GPU 录制已开始（${startRes.encoderUsed} · 显示器 #${startRes.displayIndex + 1} · 可随时暂停/打标/停止）`,
        key,
        duration: 4,
      })
    } catch (err) {
      message.error({
        content: `原生硬件采集启动异常：${err instanceof Error ? err.message : String(err)}`,
        key,
        duration: 8,
      })
    } finally {
      setBusy(null)
    }
  }, [
    applyGlobalHotkeys,
    fps,
    getActiveDurationSec,
    hotkeys,
    hotkeysEnabled,
    mode,
    nativeSourceMode,
    nativeDurationSec,
    stopRecording,
    preferHardware,
    region,
    resolvePointerBounds,
    selectedScreenId,
    screenSources,
  ])

  // ---- 启动多轨分块录制主流程（A1–A11 / B1）
  const startRecording = useCallback(async () => {
    if (recordingRef.current || busyRef.current) return

    if (mode === 'region' && !region) {
      message.warning('请先点击「框选区域」划定录制范围')
      return
    }
    if ((mode === 'screen' || mode === 'region') && useNativeCapture) {
      await startNativeHardwareCaptureFlow()
      return
    }

    let effectiveSourceId: string | undefined
    if (mode === 'screen') {
      effectiveSourceId = selectedScreenId ?? screenSources[0]?.id
      if (!effectiveSourceId) {
        message.warning('请先选择一个屏幕源')
        return
      }
    } else if (mode === 'window') {
      effectiveSourceId = selectedWindowId ?? windowSources[0]?.id
      if (!effectiveSourceId) {
        message.warning('请先选择一个窗口源')
        return
      }
    } else if (mode === 'region' && region) {
      effectiveSourceId =
        screenSources.find(s => s.displayId === region.displayId)?.id
      if (!effectiveSourceId) {
        message.warning('未找到对应的屏幕采集源，请刷新后重试')
        return
      }
    }

    setBusy('正在启动多轨采集…')
    tracksRef.current.clear()
    chunkWritesRef.current = Promise.resolve()
    diskFailureTriggeredRef.current = false
    recoveryBoundaryNoteRef.current = undefined
    lastFallbackNoticeRef.current = undefined
    stoppingRef.current = false
    activeModeRef.current = mode
    activeRegionCropRef.current = null
    markersRef.current = []
    setMarkers([])
    setChunkCount(0)

    try {
      if (effectiveSourceId) {
        const available = await window.dogsc.listCaptureSources({ withThumbnails: false })
        const live = available.find(s => s.id === effectiveSourceId)
        if (!live || (mode === 'region' && live.displayId !== region?.displayId)) {
          throw new Error('录制目标已变化，请重新选择')
        }
      }
      // 1. 创建分块落盘会话（A11）
      const encoderName = encoderProbe?.recommendedH264 ?? 'libx264'
      const journal = await window.dogsc.beginRecordingChunkSession({
        mode,
        fps,
        encoder: encoderName,
        region: mode === 'region' ? region : null,
      })
      sessionIdRef.current = journal.sessionId

      let hasScreen = false
      let hasSystemAudio = false
      let hasCamera = false
      let hasMicAudio = false

      // 2. 主画面与系统声音独立分轨（A1 / A2）
      if (mode !== 'cameraOnly' && effectiveSourceId) {
        const cap = await acquireDesktopCapture(effectiveSourceId, systemAudio)
        lastFallbackNoticeRef.current = cap.fallbackNotice

        const vTrack = cap.videoStream.getVideoTracks()[0]
        if (!vTrack) throw new Error('未获取到有效画面视频轨道')
        const vSettings = vTrack.getSettings()
        const capW = vSettings.width ?? 0
        const capH = vSettings.height ?? 0
        let streamForScreenRecorder = cap.videoStream
        let preCropped = false
        if (mode === 'region' && region) {
          const resolvedCrop = computeRegionCrop(region, capW, capH)
          activeRegionCropRef.current = resolvedCrop
          if (resolvedCrop) {
            const pre = await createPreCroppedRegionStream(cap.videoStream, resolvedCrop, fps).catch(() => null)
            if (pre) {
              preCropDisposeRef.current = () => {
                pre.dispose()
                cap.videoStream.getTracks().forEach(t => t.stop())
              }
              streamForScreenRecorder = pre.stream
              preCropped = true
            }
          }
          // R03：强制将真实采集尺寸、最终像素裁切矩形与前置裁切标志持久化到 journal.json，恢复时强校验
          await window.dogsc
            .updateRecordingSessionMeta({
              sessionId: journal.sessionId,
              captureFrameSize: capW > 0 && capH > 0 ? { width: capW, height: capH } : null,
              resolvedRegionCrop: resolvedCrop,
              preCropped,
            })
            .catch(() => undefined)
        }

        registerTrackRecorder(
          'screen',
          streamForScreenRecorder,
          pickVideoRecorderOptions(streamForScreenRecorder, fps, maxResolution)
        )
        hasScreen = true
        vTrack.onended = () => {
          if (recordingRef.current && !stoppingRef.current) {
            message.info('录制画面源已关闭，正在保存已录制内容…')
            void stopRecording()
          }
        }

        if (cap.systemAudioStream && cap.systemAudioStream.getAudioTracks().length > 0) {
          registerTrackRecorder('systemAudio', cap.systemAudioStream, pickAudioRecorderOptions())
          hasSystemAudio = true
          cap.systemAudioStream.getAudioTracks().forEach(at => {
            at.onended = () => {
              if (recordingRef.current && !stoppingRef.current) {
                stopSingleAuxTrack(
                  'systemAudio',
                  '系统声音轨道已断开，已安全保留已落盘音频，屏幕画面继续录制'
                )
              }
            }
          })
        }
      }

      // 3. 摄像头独立轨道（A4 同录 / A5 纯摄像头）
      if (mode === 'cameraOnly' || cameraEnabled) {
        const camVideoConstraint: MediaTrackConstraints = {
          ...(cameraDeviceId && cameraDeviceId !== 'default'
            ? { deviceId: { exact: cameraDeviceId } }
            : {}),
          width: { ideal: mode === 'cameraOnly' ? 1920 : 1280 },
          height: { ideal: mode === 'cameraOnly' ? 1080 : 720 },
          frameRate: { ideal: Math.min(fps, 30) },
        }
        try {
          const camStream = await navigator.mediaDevices.getUserMedia({
            video: camVideoConstraint,
            audio: false,
          })
          registerTrackRecorder(
            'camera',
            camStream,
            pickVideoRecorderOptions(camStream, Math.min(fps, 30) as 30 | 60, mode === 'cameraOnly' ? maxResolution : '1080p')
          )
          hasCamera = true
          camStream.getVideoTracks().forEach(vt => {
            vt.onended = () => {
              if (!recordingRef.current || stoppingRef.current) return
              if (activeModeRef.current === 'cameraOnly') {
                message.warning('摄像头已断开，已自动停止录制并保留此前落盘内容')
                void stopRecording()
              } else {
                stopSingleAuxTrack(
                  'camera',
                  '摄像头已断开连接，已安全停止摄像头副轨并保留已落盘分块，屏幕录制继续进行'
                )
              }
            }
          })
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          if (mode === 'cameraOnly') {
            throw new Error(`无法打开摄像头：${reason}`)
          }
          message.warning(`摄像头启动失败（${reason}），已降级继续录制主画面`, 5)
        }
      }

      // 4. 麦克风完全独立分轨（A3）
      if (micEnabled) {
        const micConstraint: boolean | MediaTrackConstraints =
          micDeviceId && micDeviceId !== 'default'
            ? { deviceId: { exact: micDeviceId } }
            : true
        try {
          const micStream = await navigator.mediaDevices.getUserMedia({
            audio: micConstraint,
            video: false,
          })
          if (micStream.getAudioTracks().length > 0) {
            registerTrackRecorder('micAudio', micStream, pickAudioRecorderOptions())
            hasMicAudio = true
            micStream.getAudioTracks().forEach(at => {
              at.onended = () => {
                if (recordingRef.current && !stoppingRef.current) {
                  stopSingleAuxTrack(
                    'micAudio',
                    '麦克风已断开连接，已安全停止麦克风音轨并保留已落盘分块，主画面录制继续进行'
                  )
                }
              }
            })
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          message.warning(`麦克风打开失败（${reason}），将继续录制其余轨道`, 5)
        }
      }

      if (tracksRef.current.size === 0) {
        throw new Error('没有成功启动任何音视频采集轨道')
      }

      // 5. 启动 B1 全局真实光标轨迹采集（非纯摄像头模式）
      if (mode !== 'cameraOnly') {
        const bounds = await resolvePointerBounds(mode, effectiveSourceId)
        await window.dogsc.startPointerCapture(bounds).catch(() => undefined)
        pointerActiveRef.current = true
      }

      // 6. 启动有效时钟、各轨 MediaRecorder（2s 切片）、快捷键与悬浮控制条（A7 / A8 / A11）
      sessionStartMsRef.current = Date.now()
      pausedAtMsRef.current = null
      pausedAccumMsRef.current = 0
      recordingRef.current = true
      pausedRef.current = false

      for (const tr of tracksRef.current.values()) {
        tr.recorder.start(CHUNK_TIMESLICE_MS)
      }

      if (hotkeysEnabled) {
        void applyGlobalHotkeys(true, hotkeys, true)
      }
      await window.dogsc.openFloatingControlBar().catch(() => undefined)
      await window.dogsc.updateFloatingControlBar(0, false).catch(() => undefined)

      setActiveTrackFlags({
        screen: hasScreen,
        camera: hasCamera,
        systemAudio: hasSystemAudio,
        micAudio: hasMicAudio,
        cameraLost: false,
        micLost: false,
      })
      setRecording(true)
      setPaused(false)
      setElapsed(0)
      setOpen(false)

      timerRef.current = window.setInterval(() => {
        const sec = Math.floor(getActiveDurationSec())
        setElapsed(sec)
        void window.dogsc.updateFloatingControlBar(sec, pausedRef.current).catch(() => undefined)
      }, 1000)
    } catch (err) {
      await abortActiveResources()
      message.error(`无法开始录制：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(null)
    }
  }, [
    abortActiveResources,
    acquireDesktopCapture,
    applyGlobalHotkeys,
    cameraDeviceId,
    cameraEnabled,
    encoderProbe,
    fps,
    getActiveDurationSec,
    hotkeys,
    hotkeysEnabled,
    maxResolution,
    micDeviceId,
    micEnabled,
    mode,
    region,
    registerTrackRecorder,
    resolvePointerBounds,
    screenSources,
    selectedScreenId,
    selectedWindowId,
    startNativeHardwareCaptureFlow,
    stopRecording,
    stopSingleAuxTrack,
    systemAudio,
    useNativeCapture,
    windowSources,
  ])

  // ---- 恢复未完成/异常中断的分块录制（A11）
  const handleRecoverSession = useCallback(
    async (item: RecoverableRecordingSummary) => {
      if (busyRef.current || recoveringId) return
      const key = `recover-${item.sessionId}`
      setRecoveringId(item.sessionId)
      setBusy('正在恢复未完成录制…')
      message.loading({ content: '正在合并恢复已落盘分块…', key, duration: 0 })
      try {
        recoveryBoundaryNoteRef.current = item.recoveryBoundaryNote
        const res = await window.dogsc.finalizeRecordingSession({
          sessionDirOrId: item.sessionDir,
        })
        const ok = await loadFinalizedIntoEditor(res, [], key)
        await refreshRecoverableRecordings()
        if (ok) setOpen(false)
      } catch (err) {
        message.error({
          content: `恢复录制失败：${err instanceof Error ? err.message : String(err)}`,
          key,
          duration: 8,
        })
      } finally {
        setRecoveringId(null)
        setBusy(null)
      }
    },
    [loadFinalizedIntoEditor, recoveringId, refreshRecoverableRecordings]
  )

  // ---- 同步最新回调引用供全局快捷键与 devicechange 事件调用
  handlersRef.current = {
    toggleRecord: () => {
      if (recordingRef.current) {
        void stopRecording()
      } else if (open && !busyRef.current) {
        if (mode === 'region' && !region) {
          openPicker()
          message.info('区域模式请先框选录制区域')
        } else {
          void startRecording()
        }
      }
    },
    togglePause: () => togglePause(),
    addMarker: () => addMarker(),
    stop: () => {
      void stopRecording()
    },
    onDeviceChange: () => {
      void handleDeviceChange()
    },
  }

  const mmss = formatMMSS(elapsed)

  const startDisabled =
    Boolean(busy) ||
    (mode === 'region' && !region) ||
    (mode === 'screen' && !useNativeCapture && (loadingSources || (!selectedScreenId && screenSources.length === 0))) ||
    (mode === 'window' && (loadingSources || (!selectedWindowId && windowSources.length === 0)))

  const availableHwEncoders = encoderProbe?.encoders.filter(e => e.hardware && e.available) ?? []
  const recommendedH264Info = encoderProbe?.encoders.find(e => e.id === encoderProbe.recommendedH264)

  const sectionCardStyle = {
    background: 'var(--well)',
    border: '1px solid var(--line)',
    borderRadius: 12,
    padding: '14px 16px',
  } as const

  const renderSourceOption = (o: { value?: string | number; label?: ReactNode }) => {
    const src = sources.find(s => s.id === o.value)
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {src?.thumbnail ? (
          <img src={src.thumbnail} alt="" style={{ width: 64, height: 36, objectFit: 'cover', borderRadius: 4 }} />
        ) : (
          <div
            style={{
              width: 64,
              height: 36,
              borderRadius: 4,
              background: 'rgba(128,128,128,0.18)',
              flexShrink: 0,
            }}
          />
        )}
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.label}</span>
          <span style={{ color: '#888', fontSize: 12 }}>
            {src?.type === 'screen' ? '整屏采集' : '单个窗口'}
          </span>
        </div>
      </div>
    )
  }

  return (
    <>
      {home && recordSlot ? createPortal(
        <button className={'start-record'+(recording?' is-recording':'')} disabled={Boolean(busy) && !recording}
          onClick={recording ? () => void stopRecording() : openPicker}>
          {busy ? <LoadingOutlined/> : recording ? <StopOutlined/> : <i/>}
          {recording ? '停止录制' : '开始录制'}
        </button>, recordSlot
      ) : (
        <Button className="editor-record" danger={recording} icon={busy ? <LoadingOutlined/> : recording ? <StopOutlined/> : <VideoCameraOutlined/>}
          disabled={Boolean(busy) && !recording} onClick={recording ? () => void stopRecording() : openPicker}>
          {recording ? '停止录制' : '录制'}
        </Button>
      )}

      {recording && createPortal(
        <div className="record-hud"
          style={{
            position: 'absolute',
            right: 82,
            bottom: 18,
            zIndex: 20,
            background: 'rgba(20, 20, 26, 0.92)',
            border: '1px solid rgba(255, 255, 255, 0.16)',
            borderRadius: 22,
            padding: '6px 12px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
          }}
        >
          <span
            style={{
              color: paused ? '#faad14' : '#ff4d4f',
              fontVariantNumeric: 'tabular-nums',
              fontWeight: 600,
              fontSize: 13,
              whiteSpace: 'nowrap',
            }}
          >
            ● {mmss} {paused ? '已暂停' : ''}
          </span>

          <Space size={4} wrap={false}>
            {activeTrackFlags.systemAudio && <Tag color="blue" style={{ margin: 0 }}>系统声</Tag>}
            {activeTrackFlags.micAudio && <Tag color="cyan" style={{ margin: 0 }}>麦</Tag>}
            {activeTrackFlags.micLost && (
              <Tag color="warning" icon={<WarningOutlined />} style={{ margin: 0 }}>
                麦已断开
              </Tag>
            )}
            {activeTrackFlags.camera && <Tag color="purple" style={{ margin: 0 }}>摄像头</Tag>}
            {activeTrackFlags.cameraLost && (
              <Tag color="warning" icon={<WarningOutlined />} style={{ margin: 0 }}>
                摄像头已断开
              </Tag>
            )}
            {chunkCount > 0 && <Tag style={{ margin: 0 }}>{chunkCount} 块</Tag>}
            {markers.length > 0 && <Tag color="gold" style={{ margin: 0 }}>{markers.length} 标记</Tag>}
          </Space>

          <Tooltip title={paused ? '继续录制' : '暂停录制（暂停时长不计入有效时间）'}>
              <Button
                size="small"
                type="text"
                icon={paused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
                onClick={togglePause}
                style={{ color: '#fff' }}
              >
                {paused ? '继续' : '暂停'}
              </Button>
          </Tooltip>

          <Tooltip title={`添加标记（${hotkeys.addMarker}）`}>
            <Button
              size="small"
              type="text"
              icon={<FlagOutlined />}
              onClick={() => addMarker()}
              style={{ color: '#ffd666' }}
            >
              打标
            </Button>
          </Tooltip>

          <Tooltip title="打开或调整悬浮提词器（录屏不可见）">
            <Button
              size="small"
              type="text"
              icon={<FileTextOutlined />}
              onClick={() => setTeleprompterModalOpen(true)}
              style={{ color: teleprompterOpen ? '#69b1ff' : '#d9d9d9' }}
            >
              提词器
            </Button>
          </Tooltip>
        </div>, document.body
      )}

      {/* 主录制配置弹窗（A1–A11 / B1） */}
      <Modal
        title={
          <Space>
            <span>录制设置</span>
            {recoverableList.length > 0 && (
              <Badge count={recoverableList.length} size="small">
                <Tag color="warning" icon={<HistoryOutlined />}>
                  可恢复录制
                </Tag>
              </Badge>
            )}
          </Space>
        }
        className="record-dialog" centered destroyOnHidden
        open={open}
        onOk={() => { if (open && !startDisabled) void startRecording() }}
        closable={!busy}
        cancelButtonProps={{ disabled: Boolean(busy) }}
        onCancel={() => {
          if (!busy) {
            setOpen(false)
            if (!recordingRef.current) void window.dogsc.unregisterRecordingHotkeys().catch(() => undefined)
          }
        }}
        okText={useNativeCapture && (mode === 'screen' || mode === 'region') ? '开始原生 GPU 录制' : '开始录制'}
        cancelText="取消"
        width={720}
        styles={{ body: { maxHeight: 'calc(100vh - 168px)', overflowY: 'auto', paddingRight: 4 } }}
        okButtonProps={{ disabled: startDisabled, loading: Boolean(busy) }}
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          {/* A1 / A5：采集模式切换 */}
          <Segmented
            block
            disabled={Boolean(busy)}
            value={mode}
            onChange={val => {
              const nextMode = val as CaptureMode
              setMode(nextMode)
              if (nextMode === 'window' || nextMode === 'cameraOnly') {
                setUseNativeCapture(false)
              }
            }}
            options={[
              { label: '全屏', value: 'screen', icon: <DesktopOutlined /> },
              { label: '窗口', value: 'window', icon: <BorderOuterOutlined /> },
              { label: '区域', value: 'region', icon: <BorderOuterOutlined /> },
              { label: '纯摄像头', value: 'cameraOnly', icon: <CameraOutlined /> },
            ]}
          />

          {/* A11：未完成/异常中断录制恢复提示 */}
          {recoverableList.length > 0 && (
            <Alert
              type="warning"
              showIcon
              icon={<HistoryOutlined />}
              message={`检测到 ${recoverableList.length} 个未完成的录制分块会话，可直接合并恢复并载入编辑器`}
              description={
                <List
                  size="small"
                  style={{ marginTop: 6 }}
                  dataSource={recoverableList}
                  renderItem={item => {
                    const stTag = formatRecoveryStateTag(item.state)
                    return (
                      <List.Item
                        style={{ padding: '6px 0' }}
                        actions={[
                          <Button
                            key="recover"
                            size="small"
                            type="primary"
                            loading={recoveringId === item.sessionId}
                            disabled={Boolean(busy) && recoveringId !== item.sessionId}
                            onClick={() => void handleRecoverSession(item)}
                          >
                            恢复并载入
                          </Button>,
                        ]}
                      >
                        <List.Item.Meta
                          title={
                            <Space size={6} wrap>
                              <Tag color={stTag.color} style={{ margin: 0 }}>
                                {stTag.text}
                              </Tag>
                              <Typography.Text style={{ fontSize: 12 }}>
                                {new Date(item.startedAt).toLocaleString()}
                              </Typography.Text>
                              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                                约 {item.activeDurationSec.toFixed(1)}s · {item.chunkCount} 块 ·{' '}
                                {formatFileSize(item.totalBytes)}
                              </Typography.Text>
                            </Space>
                          }
                          description={
                            <Space direction="vertical" size={2}>
                              <Space size={4} wrap>
                                {item.hasScreen && <Tag style={{ margin: 0 }}>屏幕</Tag>}
                                {item.hasCamera && <Tag color="purple" style={{ margin: 0 }}>摄像头</Tag>}
                                {item.hasSystemAudio && <Tag color="blue" style={{ margin: 0 }}>系统声</Tag>}
                                {item.hasMicAudio && <Tag color="cyan" style={{ margin: 0 }}>麦克风</Tag>}
                              </Space>
                              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                                {item.recoveryBoundaryNote}
                              </Typography.Text>
                            </Space>
                          }
                        />
                      </List.Item>
                    )
                  }}
                />
              }
            />
          )}

          {/* 区块 1：采集源 / 区域 / 纯摄像头设备 */}
          <div style={sectionCardStyle}>
            <Space direction="vertical" size={8} style={{ width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Typography.Text strong>
                  {mode === 'screen'
                    ? '选择屏幕'
                    : mode === 'window'
                      ? '选择窗口'
                      : mode === 'region'
                        ? '框选屏幕区域（跨 DPI 物理像素换算）'
                        : '纯摄像头录制设备'}
                </Typography.Text>
                {(mode === 'screen' || mode === 'window') && (
                  <Button
                    size="small"
                    type="text"
                    icon={<ReloadOutlined />}
                    loading={loadingSources}
                    onClick={() => void refreshSources(true)}
                  >
                    刷新源
                  </Button>
                )}
                {mode === 'cameraOnly' && (
                  <Button
                    size="small"
                    type="text"
                    icon={<ReloadOutlined />}
                    onClick={() => void refreshMediaDevices()}
                  >
                    刷新设备
                  </Button>
                )}
              </div>

              {(mode === 'screen' || mode === 'window') && (
                loadingSources && sources.length === 0 ? (
                  <Skeleton active paragraph={{ rows: 1 }} />
                ) : (
                  <Select
                    style={{ width: '100%' }}
                    disabled={Boolean(busy)}
                    placeholder={mode === 'screen' ? '选择要录制的屏幕' : '选择要录制的窗口'}
                    value={mode === 'screen' ? selectedScreenId : selectedWindowId}
                    onChange={val => {
                      if (mode === 'screen') setSelectedScreenId(val)
                      else setSelectedWindowId(val)
                    }}
                    showSearch
                    optionFilterProp="label"
                    options={(mode === 'screen' ? screenSources : windowSources).map(s => ({
                      value: s.id,
                      label: `${s.type === 'screen' ? '屏幕' : '窗口'} · ${s.name || s.id}`,
                    }))}
                    optionRender={renderSourceOption}
                  />
                )
              )}

              {mode === 'region' && (
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  <Space>
                    <Button
                      type="primary"
                      ghost
                      icon={<BorderOuterOutlined />}
                      loading={selectingRegion}
                      disabled={Boolean(busy)}
                      onClick={() => void handleSelectRegion()}
                    >
                      {region ? '重新框选区域' : '框选区域'}
                    </Button>
                    {region && (
                      <Button size="small" onClick={() => setRegion(null)} disabled={Boolean(busy)}>
                        清除选区
                      </Button>
                    )}
                  </Space>
                  {region ? (
                    <Space size={6} wrap>
                      <Tag color="blue">
                        逻辑：{region.width} × {region.height}（起点 {region.x}, {region.y}）
                      </Tag>
                      <Tag color="geekblue">
                        物理：{region.physicalWidth} × {region.physicalHeight}（偏移 {region.physicalX},{' '}
                        {region.physicalY}）
                      </Tag>
                      <Tag color="purple">
                        DPI 缩放：{Math.round(region.scaleFactor * 100)}%（{region.scaleFactor}x）
                      </Tag>
                      <Tag>显示器 #{region.displayId}</Tag>
                    </Space>
                  ) : (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      点击「框选区域」后在任意显示器按住左键拖拽确定范围，按 ESC 取消。
                    </Typography.Text>
                  )}
                </Space>
              )}

              {mode === 'cameraOnly' && (
                <Space direction="vertical" size={6} style={{ width: '100%' }}>
                  <Select
                    style={{ width: '100%' }}
                    disabled={Boolean(busy)}
                    value={cameraDeviceId}
                    onChange={setCameraDeviceId}
                    placeholder="选择摄像头设备"
                    options={[
                      { value: 'default', label: '默认摄像头' },
                      ...videoInputs.map((d, i) => ({
                        value: d.deviceId,
                        label: d.label || `摄像头 ${i + 1}`,
                      })),
                    ]}
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    只录制摄像头画面，可在下方开启麦克风。
                  </Typography.Text>
                </Space>
              )}
            </Space>
          </div>

          {/* 区块 2：系统声音 / 麦克风 / 摄像头分轨配置（A2 / A3 / A4） */}
          <div style={sectionCardStyle}>
            <Space direction="vertical" size={10} style={{ width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Typography.Text strong>声音与摄像头</Typography.Text>
                <Button
                  size="small"
                  type="text"
                  icon={<ReloadOutlined />}
                  onClick={() => void refreshMediaDevices()}
                >
                  刷新设备
                </Button>
              </div>

              {mode !== 'cameraOnly' && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                  <Space>
                    <SoundOutlined style={{ color: '#69b1ff' }} />
                    <Switch
                      checked={systemAudio}
                      disabled={Boolean(busy) || useNativeCapture}
                      onChange={setSystemAudio}
                      aria-label="录制系统声音"
                    />
                    <span>系统声音</span>
                  </Space>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {useNativeCapture
                      ? '原生 GPU 模式暂不混入系统声'
                      : '单独保存音轨'}
                  </Typography.Text>
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <Space>
                  <AudioOutlined style={{ color: '#5cdbd3' }} />
                  <Switch
                    checked={micEnabled}
                    disabled={Boolean(busy) || useNativeCapture}
                    onChange={setMicEnabled}
                    aria-label="录制麦克风"
                  />
                  <span>麦克风</span>
                </Space>
                <Select
                  size="small"
                  style={{ flex: 1, minWidth: 200 }}
                  disabled={!micEnabled || Boolean(busy) || useNativeCapture}
                  value={micDeviceId}
                  onChange={setMicDeviceId}
                  options={[
                    { value: 'default', label: '系统默认麦克风' },
                    ...audioInputs.map((d, i) => ({
                      value: d.deviceId,
                      label: d.label || `麦克风 ${i + 1}`,
                    })),
                  ]}
                />
              </div>

              {mode !== 'cameraOnly' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <Space>
                    <CameraOutlined style={{ color: '#b37feb' }} />
                    <Switch
                      checked={cameraEnabled}
                      disabled={Boolean(busy) || useNativeCapture}
                      onChange={setCameraEnabled}
                      aria-label="同时录制摄像头"
                    />
                    <span>同时录制摄像头</span>
                  </Space>
                  <Select
                    size="small"
                    style={{ flex: 1, minWidth: 200 }}
                    disabled={!cameraEnabled || Boolean(busy) || useNativeCapture}
                    value={cameraDeviceId}
                    onChange={setCameraDeviceId}
                    options={[
                      { value: 'default', label: '系统默认摄像头' },
                      ...videoInputs.map((d, i) => ({
                        value: d.deviceId,
                        label: d.label || `摄像头 ${i + 1}`,
                      })),
                    ]}
                  />
                </div>
              )}

              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                声音和摄像头会分别保存。设备断开时，屏幕录制仍会继续。
              </Typography.Text>
            </Space>
          </div>

          {/* 区块 3：帧率、分辨率与硬件编码器（A9 / A10） */}
          <div style={sectionCardStyle}>
            <Space direction="vertical" size={10} style={{ width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Space>
                  <ThunderboltOutlined style={{ color: '#ffd666' }} />
                  <Typography.Text strong>录制画质</Typography.Text>
                </Space>
                <Button
                  size="small"
                  type="text"
                  icon={<ReloadOutlined />}
                  loading={probingEncoders}
                  onClick={() => void refreshHardwareEncoders(true)}
                >
                  重新探测编码器
                </Button>
              </div>

              <Space size={16} wrap>
                <Space size={8}>
                  <span>帧率</span>
                  <Segmented
                    size="small"
                    disabled={Boolean(busy)}
                    value={fps}
                    onChange={v => setFps(v as 30 | 60)}
                    options={[
                      { label: '30 fps', value: 30 },
                      { label: '60 fps', value: 60 },
                    ]}
                  />
                </Space>

                <Space size={8}>
                  <span>分辨率上限</span>
                  <Select
                    size="small"
                    style={{ width: 170 }}
                    disabled={Boolean(busy) || useNativeCapture}
                    value={maxResolution}
                    onChange={v => setMaxResolution(v as ResolutionCap)}
                    options={[
                      { value: '1080p', label: RESOLUTION_CAPS['1080p'].label },
                      { value: '1440p', label: RESOLUTION_CAPS['1440p'].label },
                      { value: '4k', label: RESOLUTION_CAPS['4k'].label },
                    ]}
                  />
                </Space>
              </Space>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {probingEncoders && !encoderProbe ? (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    正在实测本机硬件编码器（NVENC / QSV / AMF）…
                  </Typography.Text>
                ) : encoderProbe ? (
                  <>
                    <Tag color={recommendedH264Info?.hardware ? 'success' : 'gold'}>
                      推荐编码：{recommendedH264Info?.label ?? encoderProbe.recommendedH264}
                    </Tag>
                    {availableHwEncoders.length > 0 ? (
                      availableHwEncoders.map(enc => (
                        <Tag key={enc.id} color="blue">
                          {enc.id} ({enc.testedMs}ms)
                        </Tag>
                      ))
                    ) : (
                      <Tag color="warning">未检测到可用 GPU 硬件编码器，将使用 CPU 软编回退</Tag>
                    )}
                  </>
                ) : (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    尚未完成硬件编码器探测
                  </Typography.Text>
                )}
              </div>

              {(mode === 'screen' || mode === 'region') && (
                <>
                  <Divider style={{ margin: '2px 0' }} />
                  <Space direction="vertical" size={8} style={{ width: '100%' }}>
                    <Space wrap>
                      <Switch
                        size="small"
                        checked={useNativeCapture}
                        disabled={Boolean(busy)}
                        onChange={setUseNativeCapture}
                      />
                      <span>原生 GPU 采集</span>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        硬件编码不可用时自动切换为软件编码
                      </Typography.Text>
                    </Space>

                    {useNativeCapture && (
                      <Space size={12} wrap>
                        <Space size={6}>
                          <span>采集引擎</span>
                          <Select
                            size="small"
                            style={{ width: 180 }}
                            disabled={Boolean(busy)}
                            value={nativeSourceMode}
                            onChange={v => setNativeSourceMode(v as 'ddagrab' | 'gdigrab')}
                            options={[
                              { value: 'ddagrab', label: 'ddagrab (DXGI GPU)' },
                              { value: 'gdigrab', label: 'gdigrab (GDI 兼容)' },
                            ]}
                          />
                        </Space>
                        <Space size={6}>
                          <span>定时停止（0 表示手动）</span>
                          <InputNumber
                            size="small"
                            min={0}
                            max={86400}
                            value={nativeDurationSec}
                            disabled={Boolean(busy)}
                            onChange={v => setNativeDurationSec(v ?? 0)}
                            addonAfter="秒"
                            style={{ width: 108 }}
                          />
                        </Space>
                        <Space size={6}>
                          <Switch
                            size="small"
                            checked={preferHardware}
                            disabled={Boolean(busy)}
                            onChange={setPreferHardware}
                          />
                          <span style={{ fontSize: 12 }}>优先硬件编码</span>
                        </Space>
                      </Space>
                    )}
                  </Space>
                </>
              )}
            </Space>
          </div>

          {/* 区块 4：提词器与全局快捷键（A6 / A8） */}
          <div style={sectionCardStyle}>
            <Space direction="vertical" size={10} style={{ width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Space>
                  <KeyOutlined style={{ color: '#95de64' }} />
                  <Switch
                    size="small"
                    checked={hotkeysEnabled}
                    disabled={Boolean(busy)}
                    onChange={checked => {
                      setHotkeysEnabled(checked)
                      void applyGlobalHotkeys(checked, hotkeys, false)
                    }}
                  />
                  <span>全局录制快捷键</span>
                </Space>

                <Space>
                  <Button
                    size="small"
                    icon={<FileTextOutlined />}
                    type={teleprompterOpen ? 'primary' : 'default'}
                    ghost={teleprompterOpen}
                    onClick={() => setTeleprompterModalOpen(true)}
                  >
                    {teleprompterOpen ? '提词器（已开启）' : '提词器'}
                  </Button>
                  <Button
                    size="small"
                    icon={<FolderOpenOutlined />}
                    onClick={() => void window.dogsc.openRecordings()}
                  >
                    打开录制目录
                  </Button>
                </Space>
              </div>

              {hotkeysEnabled && (
                <Space size={8} wrap align="center">
                  <Input
                    size="small"
                    style={{ width: 190 }}
                    addonBefore="开始/停"
                    disabled={Boolean(busy)}
                    value={hotkeys.toggleRecord}
                    onChange={e => setHotkeys(prev => ({ ...prev, toggleRecord: e.target.value }))}
                  />
                  <Input
                    size="small"
                    style={{ width: 190 }}
                    addonBefore="暂停/续"
                    disabled={Boolean(busy)}
                    value={hotkeys.togglePause}
                    onChange={e => setHotkeys(prev => ({ ...prev, togglePause: e.target.value }))}
                  />
                  <Input
                    size="small"
                    style={{ width: 175 }}
                    addonBefore="打标记"
                    disabled={Boolean(busy)}
                    value={hotkeys.addMarker}
                    onChange={e => setHotkeys(prev => ({ ...prev, addMarker: e.target.value }))}
                  />
                  <Button
                    size="small"
                    disabled={Boolean(busy)}
                    onClick={() => void applyGlobalHotkeys(true, hotkeys, false)}
                  >
                    应用
                  </Button>
                  {hotkeyStatus && (
                    <Tag
                      color={
                        hotkeyStatus.toggleRecord && hotkeyStatus.togglePause && hotkeyStatus.addMarker
                          ? 'success'
                          : 'warning'
                      }
                      style={{ margin: 0 }}
                    >
                      {hotkeyStatus.toggleRecord && hotkeyStatus.togglePause && hotkeyStatus.addMarker
                        ? '全部已注册'
                        : '部分热键冲突'}
                    </Tag>
                  )}
                </Space>
              )}

              <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                录制分块每 2 秒实时写入磁盘（零内存堆积，断电或磁盘满可安全恢复）；录制时自动弹出防捕获悬浮控制条；非纯摄像头模式同步记录真实光标轨迹与点击事件。
              </Typography.Text>
            </Space>
          </div>
        </Space>
      </Modal>

      {/* A6：防录屏捕获悬浮提词器配置弹窗（弹窗内与录制中均可随时打开/更新） */}
      <Modal
        title="悬浮提词器（录屏自动隐藏）"
        open={teleprompterModalOpen}
        onCancel={() => setTeleprompterModalOpen(false)}
        width={560}
        footer={
          <Space>
            {teleprompterOpen && (
              <Button danger onClick={() => void handleCloseTeleprompter()}>
                关闭提词器
              </Button>
            )}
            <Button type="primary" onClick={() => void handleOpenOrUpdateTeleprompter()}>
              {teleprompterOpen ? '更新悬浮提词器' : '打开悬浮提词器'}
            </Button>
            <Button onClick={() => setTeleprompterModalOpen(false)}>完成</Button>
          </Space>
        }
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          {teleprompterOpen && (
            <Alert
              type="success"
              showIcon
              message={
                teleprompterProtected
                  ? '悬浮提词器运行中（已启用 Windows WDA_EXCLUDEFROMCAPTURE 防录屏保护）'
                  : '悬浮提词器运行中'
              }
            />
          )}

          <div>
            <Typography.Text strong style={{ display: 'block', marginBottom: 6 }}>
              口播台词
            </Typography.Text>
            <Input.TextArea
              rows={6}
              value={teleprompter.text}
              onChange={e => setTeleprompter(prev => ({ ...prev, text: e.target.value }))}
              placeholder="在此输入或粘贴提词稿…"
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <div>
              <Typography.Text style={{ fontSize: 12 }}>字号：{teleprompter.fontSize} px</Typography.Text>
              <Slider
                min={14}
                max={56}
                value={teleprompter.fontSize}
                onChange={v => setTeleprompter(prev => ({ ...prev, fontSize: v }))}
              />
            </div>
            <div>
              <Typography.Text style={{ fontSize: 12 }}>
                滚动速度：{teleprompter.speedPxPerSec} px/s
              </Typography.Text>
              <Slider
                min={10}
                max={160}
                value={teleprompter.speedPxPerSec}
                onChange={v => setTeleprompter(prev => ({ ...prev, speedPxPerSec: v }))}
              />
            </div>
          </div>

          <div>
            <Typography.Text style={{ fontSize: 12 }}>
              窗口透明度：{Math.round(teleprompter.opacity * 100)}%
            </Typography.Text>
            <Slider
              min={0.45}
              max={1}
              step={0.05}
              value={teleprompter.opacity}
              onChange={v => setTeleprompter(prev => ({ ...prev, opacity: v }))}
            />
          </div>

          <Space size={24}>
            <Space size={8}>
              <Switch
                size="small"
                checked={teleprompter.alwaysOnTop}
                onChange={checked => setTeleprompter(prev => ({ ...prev, alwaysOnTop: checked }))}
              />
              <span>窗口始终置顶</span>
            </Space>
            <Space size={8}>
              <Switch
                size="small"
                checked={teleprompter.paused}
                onChange={checked => setTeleprompter(prev => ({ ...prev, paused: checked }))}
              />
              <span>打开时先暂停滚动</span>
            </Space>
          </Space>
        </Space>
      </Modal>
    </>
  )
}
