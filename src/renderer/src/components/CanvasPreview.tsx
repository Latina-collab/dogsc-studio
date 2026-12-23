/**
 * 画布预览区（阶段 2 统一合成版：C1 / C2 / C3 / C4 / H3）。
 *
 * 与离线导出（OfflineFrameExporter）共用同一份 `SharedCanvasRenderer.renderCompositeFrame`：
 *   - 隐藏的 <video> 负责硬件解码与音频播放；
 *   - 可见 <canvas> 按逻辑画布分辨率等比居中呈现最终合成画面；
 *   - 3D 拖拽手柄与光标预览置于独立上层覆盖层，绝不污染画布输出像素。
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Button, Space, Typography } from 'antd'
import { FolderOpenOutlined, ImportOutlined, ReloadOutlined } from '@ant-design/icons'
import type { AudioProcessingSpec, ExtraAudioTrackSpec, OutputOptions } from '../../../export-options'
import type { CapturedPointerEvent } from '../../../capture-types'
import type { MediaAsset } from '../core/MediaAsset'
import { formatFileSize, formatTimecode } from '../core/MediaAsset'
import type { ScreenMotionState } from '../core/ScreenTransform'
import { projectCard, quadToPolygonPoints } from '../core/ScreenTransform'
import type { TimelineMap } from '../core/TimelineMap'
import { playbackStep } from '../core/TimelineMap'
import type { UnifiedOutputTimeline } from '../core/UnifiedOutputTimeline'
import { composeTransitionSourceFrame } from '../core/VisualEffectsRenderer'
import type { CanvasStyle, CursorStyle, OpeningSequence } from '../core/ProjectModel'
import { wallpaperLoopPosition } from '../core/ExportLoopingWallpaperVideoReader'
import {
  renderActiveHtmlMotionFrames,
  renderSingleFramePngDataUrl,
} from '../core/OfflineFrameExporter'
import {
  renderCompositeFrame,
  resolveCompositeCanvasSize,
} from '../core/SharedCanvasRenderer'
import { evaluateSmartFrame } from '../core/SmartMotionEngine'
import { DEFAULT_SMART_MOTION_CONFIG, type SmartMotionConfig } from '../core/SmartMotionTypes'
import type { ZoomAnimationClip } from '../core/ZoomAnimation'
import type { VisualEffectsConfig } from '../core/VisualEffectsTypes'
import {
  computePipSourceTime,
  resolveSegmentEffectsAt,
  type PipOverlayConfig,
  type SegmentEffectsMap,
} from '../core/MultitrackEditingEngine'
import type { ProjectMediaItem, SerializedSubtitleEntry } from '../../../project-types'
import { resolveSubtitlesForOutput, type SubtitleStyleConfig } from '../core/SubtitleEngine'
import { PreviewAudioMonitor, type PreviewAudioBusState } from '../core/PreviewAudioMonitor'
import { toFileUrl } from './fileUrl'

export interface CanvasPreviewHandle {
  /** H3 / C1：按当前输出时刻与目标清晰度渲染纯成片 PNG（与离线导出共用渲染器，排除编辑手柄）。 */
  captureCurrentFrame: (
    resolution: OutputOptions['resolution']
  ) => Promise<{ dataUrl: string; width: number; height: number } | null>
  /** R08：获取预览统一音频监听总线实时状态（主视频静音/独立分轨路由/人声增强） */
  getAudioBusState: () => PreviewAudioBusState
}

interface Props {
  volume: number
  asset: MediaAsset | null
  timelineMap: TimelineMap | null
  unifiedTimeline?: UnifiedOutputTimeline | null
  currentTime: number
  playing: boolean
  onTimeUpdate: (t: number) => void
  onDurationChange: (d: number) => void
  onPlaybackEnd: () => void
  onTogglePlay: () => void
  onImport: () => void
  onOpenRecordings: () => void
  motion: ScreenMotionState
  onMotionChange: (next: ScreenMotionState) => void
  showHandles: boolean
  canvasStyle: CanvasStyle
  cursorStyle: CursorStyle
  opening: OpeningSequence
  pointerEvents?: CapturedPointerEvent[]
  smartMotion?: SmartMotionConfig
  manualZoomClips?: ZoomAnimationClip[]
  visualEffects?: VisualEffectsConfig
  pipOverlays?: PipOverlayConfig[]
  mediaPool?: ProjectMediaItem[]
  subtitles?: SerializedSubtitleEntry[]
  subtitleStyle?: SubtitleStyleConfig | null
  previewResolution?: OutputOptions['resolution']
  /** R08：与导出端共用同一份独立音轨和音频后处理参数驱动统一预览监听总线 */
  extraAudioTracks?: ExtraAudioTrackSpec[]
  audioProcessing?: AudioProcessingSpec
  /** R08/D10：摄像头画中画同步校准偏移（毫秒） */
  cameraOffsetMs?: number
  /** R10：片段级特效覆盖表 */
  segmentEffects?: SegmentEffectsMap
}

type DragMode =
  | { kind: 'rotate'; startX: number; startY: number; base: ScreenMotionState }
  | { kind: 'scale'; startX: number; startY: number; base: ScreenMotionState; startDist: number }

const CanvasPreview = forwardRef<CanvasPreviewHandle, Props>(function CanvasPreview(
  {
    asset,
    volume,
    timelineMap,
    unifiedTimeline = null,
    currentTime,
    playing,
    onTimeUpdate,
    onDurationChange,
    onTogglePlay,
    onPlaybackEnd,
    onImport,
    onOpenRecordings,
    motion,
    onMotionChange,
    showHandles,
    canvasStyle,
    cursorStyle,
    opening,
    pointerEvents = [],
    smartMotion = DEFAULT_SMART_MOTION_CONFIG,
    manualZoomClips = [],
    visualEffects,
    pipOverlays = [],
    mediaPool = [],
    subtitles = [],
    subtitleStyle = null,
    previewResolution = '1080p',
    extraAudioTracks = [],
    audioProcessing,
    cameraOffsetMs = 0,
    segmentEffects,
  },
  ref
) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const bgVideoRef = useRef<HTMLVideoElement>(null)
  const bgImgRef = useRef<HTMLImageElement | null>(null)
  const [bgReadyTick, setBgReadyTick] = useState(0)
  const htmlFramesRef = useRef<Map<string, CanvasImageSource>>(new Map())
  const [htmlReadyTick, setHtmlReadyTick] = useState(0)
  const pipSourcesRef = useRef<Map<string, { el: HTMLVideoElement | HTMLImageElement; kind: 'video' | 'image'; path: string }>>(new Map())
  const [pipReadyTick, setPipReadyTick] = useState(0)
  // R04：多源视频解码器缓存池（键为绝对文件路径，用于多素材合轨预览、播放与单帧 PNG 截图）
  const extraVideosRef = useRef<Map<string, HTMLVideoElement>>(new Map())
  const [extraVideoTick, setExtraVideoTick] = useState(0)
  // The two sides can be different frames of the same source.
  const decoders = useRef(new Map<string, HTMLVideoElement>())
  const transitionVideo = useCallback((side: string, path: string) => {
    const cached = decoders.current.get(side)
    const url = toFileUrl(path)
    if (cached?.getAttribute('src') === url) return cached
    if (cached) { cached.onseeked = cached.onloadeddata = null; cached.removeAttribute('src'); cached.load() }
    const el = document.createElement('video')
    el.muted = true
    el.preload = 'auto'
    el.onseeked = el.onloadeddata = () => setExtraVideoTick(n => n + 1)
    el.src = url
    decoders.current.set(side, el)
    return el
  }, [])
  useEffect(() => () => {
    for (const el of decoders.current.values()) {
      el.onseeked = el.onloadeddata = null
      el.removeAttribute('src')
      el.load()
    }
    decoders.current.clear()
  }, [asset?.path])
  // R08：统一预览音频监听总线（主视频静音隔离 + 独立音轨同步 + Web Audio 人声增强）
  const audioMonitorRef = useRef<PreviewAudioMonitor | null>(null)
  if (!audioMonitorRef.current) {
    audioMonitorRef.current = new PreviewAudioMonitor()
  }

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 })
  const dragRef = useRef<DragMode | null>(null)
  const lastReported = useRef<number | null>(null)
  const currentTimeRef = useRef(currentTime)
  currentTimeRef.current = currentTime

  useEffect(() => {
    const mon = audioMonitorRef.current
    return () => {
      mon?.dispose()
    }
  }, [])

  useEffect(() => {
    audioMonitorRef.current?.configure({
      primaryVideo: videoRef.current,
      extraVideos: extraVideosRef.current.values(),
      volume,
      extraAudioTracks,
      audioProcessing,
    })
  }, [asset, volume, extraAudioTracks, audioProcessing, extraVideoTick])

  useEffect(() => {
    audioMonitorRef.current?.syncPlayback(currentTime, playing)
  }, [currentTime, playing, extraAudioTracks, audioProcessing])

  // 加载自定义背景图片资源（图片背景走共享渲染器绘制）
  const bgSource = canvasStyle.backgroundSource
  const bgImagePath = bgSource.kind === 'systemImage' ? bgSource.absolutePath : null
  const bgVideoPath = bgSource.kind === 'systemVideo' ? bgSource.absolutePath : null

  useEffect(() => {
    if (!bgImagePath) {
      bgImgRef.current = null
      return
    }
    let alive = true
    const img = new Image()
    img.onload = () => {
      if (!alive) return
      bgImgRef.current = img
      setBgReadyTick(t => t + 1)
    }
    img.onerror = () => {
      if (!alive) return
      bgImgRef.current = null
      setBgReadyTick(t => t + 1)
    }
    img.src = toFileUrl(bgImagePath)
    return () => {
      alive = false
    }
  }, [bgImagePath])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(entries => {
      const r = entries[0].contentRect
      setStageSize({ w: r.width, h: r.height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [asset])

  const resolveSourceTime = useCallback(
    (outputTime: number): { mediaPath: string; sourceTime: number; rate: number; isFrozen: boolean } | null => {
      if (unifiedTimeline) {
        const r = unifiedTimeline.resolveVideoAt(outputTime)
        return {
          mediaPath: r.mediaPath || asset?.path || '',
          sourceTime: r.sourceTime,
          rate: r.effectiveRate,
          isFrozen: r.isFrozen,
        }
      }
      if (!timelineMap) return { mediaPath: asset?.path || '', sourceTime: outputTime, rate: 1, isFrozen: false }
      const segment = timelineMap.segmentAtOutputTime(outputTime)
      if (!segment) {
        const last = timelineMap.segments[timelineMap.segments.length - 1]
        if (!last) return null
        return { mediaPath: asset?.path || '', sourceTime: last.sourceStart + last.sourceDuration, rate: last.playbackRate, isFrozen: false }
      }
      return {
        mediaPath: asset?.path || '',
        sourceTime: segment.sourceStart + (outputTime - segment.outputStart) * segment.playbackRate,
        rate: segment.playbackRate,
        isFrozen: false,
      }
    },
    [unifiedTimeline, timelineMap, asset?.path]
  )

  const getVideoElementForPath = useCallback(
    (mediaPath: string): HTMLVideoElement | null => {
      if (!mediaPath || mediaPath === asset?.path) return videoRef.current
      return extraVideosRef.current.get(mediaPath) ?? videoRef.current
    },
    [asset?.path]
  )

  // R04：按需预加载多源时间线中非主视频源的独立解码器，确保 seek(3.0) 和 captureCurrentFrame 准确出帧
  useEffect(() => {
    const needed = new Set<string>()
    if (unifiedTimeline) {
      for (const seg of unifiedTimeline.segments) {
        if (seg.mediaPath && seg.mediaPath !== asset?.path) needed.add(seg.mediaPath)
      }
    }
    for (const [p, el] of Array.from(extraVideosRef.current.entries())) {
      if (!needed.has(p)) {
        el.pause()
        el.src = ''
        extraVideosRef.current.delete(p)
      }
    }
    for (const p of needed) {
      if (extraVideosRef.current.has(p)) continue
      const ev = document.createElement('video')
      ev.muted = false
      ev.volume = Math.min(Math.max(volume, 0), 1)
      ev.playsInline = true
      ev.preload = 'auto'
      ev.onloadeddata = () => setExtraVideoTick(t => t + 1)
      ev.onseeked = () => setExtraVideoTick(t => t + 1)
      ev.src = toFileUrl(p)
      ev.load()
      extraVideosRef.current.set(p, ev)
    }
  }, [unifiedTimeline, asset?.path, volume])

  useEffect(() => {
    const clampedVol = Math.min(Math.max(volume, 0), 1)
    for (const ev of extraVideosRef.current.values()) {
      ev.volume = clampedVol
    }
  }, [volume])

  useEffect(() => {
    lastReported.current = null
  }, [asset, timelineMap, unifiedTimeline])

  // D6/D7 + R10：按需加载全局与片段级画中画视频/图片源并随播放头同步寻帧
  useEffect(() => {
    const allPips: PipOverlayConfig[] = [...pipOverlays]
    if (segmentEffects) {
      for (const ov of Object.values(segmentEffects)) {
        if (Array.isArray(ov?.pipOverlays)) allPips.push(...ov.pipOverlays)
      }
    }
    const activeIds = new Set(allPips.filter(p => p.enabled).map(p => p.mediaId))
    const mediaById = new Map(mediaPool.map(m => [m.id, m]))
    for (const [id, entry] of Array.from(pipSourcesRef.current.entries())) {
      if (!activeIds.has(id)) {
        if (entry.kind === 'video') (entry.el as HTMLVideoElement).src = ''
        pipSourcesRef.current.delete(id)
      }
    }
    for (const id of activeIds) {
      const m = mediaById.get(id)
      if (!m || m.missing || !m.sourcePath) continue
      const existing = pipSourcesRef.current.get(id)
      if (existing && existing.path === m.sourcePath) continue
      if (m.kind === 'image') {
        const img = new Image()
        img.onload = () => setPipReadyTick(t => t + 1)
        img.src = toFileUrl(m.sourcePath)
        pipSourcesRef.current.set(id, { el: img, kind: 'image', path: m.sourcePath })
      } else if (m.kind === 'video') {
        const pv = document.createElement('video')
        pv.muted = true
        pv.playsInline = true
        pv.preload = 'auto'
        pv.onloadeddata = () => setPipReadyTick(t => t + 1)
        pv.onseeked = () => setPipReadyTick(t => t + 1)
        pv.src = toFileUrl(m.sourcePath)
        pv.load()
        pipSourcesRef.current.set(id, { el: pv, kind: 'video', path: m.sourcePath })
      }
    }
  }, [pipOverlays, segmentEffects, mediaPool])

  useEffect(() => {
    const resolvedSegId = unifiedTimeline?.resolveVideoAt(currentTime)?.segment?.id ?? null
    const activePips = resolveSegmentEffectsAt(
      { canvasStyle, screenMotion: motion, smartMotion, visualEffects: visualEffects ?? null, pipOverlays },
      segmentEffects,
      resolvedSegId
    ).pipOverlays
    for (const pip of activePips) {
      if (!pip.enabled) continue
      const entry = pipSourcesRef.current.get(pip.mediaId)
      if (!entry || entry.kind !== 'video') continue
      const pv = entry.el as HTMLVideoElement
      const localT = computePipSourceTime(currentTime, pip, cameraOffsetMs)
      if (Number.isFinite(pv.duration) && pv.duration > 0) {
        const target = Math.min(localT, Math.max(0, pv.duration - 0.01))
        if (Math.abs(pv.currentTime - target) > 0.02) pv.currentTime = target
      }
    }
  }, [pipOverlays, segmentEffects, canvasStyle, motion, smartMotion, visualEffects, unifiedTimeline, currentTime, cameraOffsetMs, pipReadyTick])

  // 同步当前时刻对应源视频与背景循环视频到输出时间（支持多源切换与定格暂停）
  useEffect(() => {
    const resolved = resolveSourceTime(currentTime)
    if (!asset || !resolved) return
    const v = getVideoElementForPath(resolved.mediaPath)
    if (v) {
      if (lastReported.current !== currentTime && Math.abs(v.currentTime - resolved.sourceTime) > 0.004) {
        v.currentTime = Math.max(resolved.sourceTime, 0)
      }
      const rate = Math.min(Math.max(resolved.rate, 0.0625), 16)
      if (Math.abs(v.playbackRate - rate) > 0.01) v.playbackRate = rate
    }

    const bgV = bgVideoRef.current
    if (bgV && bgVideoPath && bgV.duration > 0.05) {
      const loopPos = wallpaperLoopPosition(currentTime, bgV.duration)
      if (!playing && Math.abs(bgV.currentTime - loopPos.localTime) > 0.02) {
        bgV.currentTime = loopPos.localTime
      }
    }
  }, [currentTime, asset, resolveSourceTime, getVideoElementForPath, bgVideoPath, playing, extraVideoTick])

  useEffect(() => {
    const v = videoRef.current
    if (!v || !asset) return
    const bgV = bgVideoRef.current
    if (!playing) {
      v.pause()
      for (const ev of extraVideosRef.current.values()) ev.pause()
      bgV?.pause()
      return
    }
    if (!unifiedTimeline || (!unifiedTimeline.hasMultiSource && !unifiedTimeline.curveEnabled && unifiedTimeline.freezes.length === 0)) {
      void v.play().catch(e => {
        if (e.name !== 'AbortError') onPlaybackEnd()
      })
    }
    if (bgV && bgVideoPath) {
      void bgV.play().catch(() => undefined)
    }
  }, [playing, asset, bgVideoPath, onPlaybackEnd, unifiedTimeline])

  // 逻辑画布像素尺寸（与导出一致的比例），预览侧限制长边 <= 1280 兼顾清晰度与 60fps 流畅
  const logicalSize = useMemo(() => {
    const full = resolveCompositeCanvasSize(
      canvasStyle,
      previewResolution,
      asset?.width || 1920,
      asset?.height || 1080
    )
    const maxEdge = Math.max(full.width, full.height)
    if (maxEdge <= 1280) return full
    const scale = 1280 / maxEdge
    return {
      width: Math.max(16, Math.round((full.width * scale) / 2) * 2),
      height: Math.max(16, Math.round((full.height * scale) / 2) * 2),
    }
  }, [canvasStyle, previewResolution, asset?.width, asset?.height])

  const drawCurrentFrame = useCallback(
    (outTime: number) => {
      const canvas = canvasRef.current
      const v = videoRef.current
      if (!canvas || !v || !asset) return
      if (canvas.width !== logicalSize.width || canvas.height !== logicalSize.height) {
        canvas.width = logicalSize.width
        canvas.height = logicalSize.height
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      const bgV = bgVideoRef.current
      let bgMedia: CanvasImageSource | null = null
      let bgW = 0
      let bgH = 0
      if (bgImagePath && bgImgRef.current) {
        bgMedia = bgImgRef.current
        bgW = bgImgRef.current.naturalWidth
        bgH = bgImgRef.current.naturalHeight
      } else if (bgVideoPath && bgV && bgV.readyState >= 2) {
        bgMedia = bgV
        bgW = bgV.videoWidth
        bgH = bgV.videoHeight
      }

      const resolved = unifiedTimeline ? unifiedTimeline.resolveVideoAt(outTime) : null
      const activeFx = resolveSegmentEffectsAt(
        {
          canvasStyle,
          screenMotion: motion,
          smartMotion,
          visualEffects: visualEffects ?? null,
          pipOverlays,
        },
        segmentEffects,
        resolved?.segment?.id
      )
      const frameCanvasStyle = activeFx.canvasStyle as CanvasStyle
      const frameMotion = activeFx.screenMotion as ScreenMotionState
      const frameSmartMotion = (activeFx.smartMotion as SmartMotionConfig | null) ?? smartMotion
      const frameVisualEffects = (activeFx.visualEffects as VisualEffectsConfig | null) ?? null
      const framePipOverlays = activeFx.pipOverlays
      const effectiveSubtitles = resolveSubtitlesForOutput(subtitles, unifiedTimeline, {
        fallbackDuration: unifiedTimeline?.outputDuration ?? asset.duration,
      })

      const smartFrame = evaluateSmartFrame({
        outputTime: outTime,
        timelineMap,
        sourceEvents: pointerEvents,
        config: frameSmartMotion,
        manualZoomClips,
        cursorStyle,
      })

      const pipMediaSources = new Map<string, { source: CanvasImageSource; width: number; height: number }>()
      for (const [id, entry] of pipSourcesRef.current.entries()) {
        if (entry.kind === 'image') {
          const img = entry.el as HTMLImageElement
          if (img.naturalWidth > 0) pipMediaSources.set(id, { source: img, width: img.naturalWidth, height: img.naturalHeight })
        } else {
          const pv = entry.el as HTMLVideoElement
          if (pv.readyState >= 2) pipMediaSources.set(id, { source: pv, width: pv.videoWidth || 640, height: pv.videoHeight || 360 })
        }
      }

      const activeVideo = resolved ? (getVideoElementForPath(resolved.mediaPath) ?? v) : v
      const screenW = activeVideo.videoWidth || asset.width || 1920
      const screenH = activeVideo.videoHeight || asset.height || 1080
      let screenSource: CanvasImageSource | null = activeVideo.readyState >= 2 ? activeVideo : null
      if (resolved?.transition) {
        const tr = resolved.transition
        const prevV = transitionVideo('left', tr.prevMediaPath)
        const nextV = transitionVideo('right', tr.nextMediaPath)
        const seek = (el: HTMLVideoElement, t: number) => {
          if (!el.seeking && el.readyState >= 1 && Math.abs(el.currentTime - t) > 0.001) el.currentTime = t
        }
        seek(prevV, tr.prevSourceTime)
        seek(nextV, tr.nextSourceTime)
        if (prevV && nextV && prevV.readyState >= 2 && nextV.readyState >= 2) {
          screenSource = composeTransitionSourceFrame(
            prevV,
            nextV,
            screenW,
            screenH,
            resolved.transition.type,
            resolved.transition.progress
          )
        }
      }

      renderCompositeFrame(ctx, {
        outputTime: outTime,
        canvasWidth: logicalSize.width,
        canvasHeight: logicalSize.height,
        canvasStyle: frameCanvasStyle,
        opening,
        screenMotion: frameMotion,
        cursorStyle,
        smartFrame,
        visualEffects: frameVisualEffects,
        htmlFrameImages: htmlFramesRef.current,
        pipOverlays: framePipOverlays,
        pipMediaSources,
        subtitles: effectiveSubtitles,
        subtitleStyle,
        media: {
          screenSource,
          screenWidth: screenW,
          screenHeight: screenH,
          backgroundMedia: bgMedia,
          backgroundMediaWidth: bgW,
          backgroundMediaHeight: bgH,
        },
      })
    },
    [
      asset,
      logicalSize,
      canvasStyle,
      opening,
      motion,
      bgImagePath,
      bgVideoPath,
      timelineMap,
      unifiedTimeline,
      getVideoElementForPath,
      pointerEvents,
      smartMotion,
      manualZoomClips,
      cursorStyle,
      visualEffects,
      pipOverlays,
      segmentEffects,
      subtitles,
      subtitleStyle,
    ]
  )

  // C10：按当前输出时刻异步刷新受限沙箱 HTML 动效帧，拖动时间线精准复现同一帧
  useEffect(() => {
    const overlays = visualEffects?.htmlMotions
    if (!overlays || overlays.length === 0) {
      if (htmlFramesRef.current.size > 0) {
        htmlFramesRef.current = new Map()
        setHtmlReadyTick(t => t + 1)
      }
      return
    }
    let alive = true
    void renderActiveHtmlMotionFrames(
      overlays,
      currentTime,
      logicalSize.width,
      logicalSize.height
    ).then(map => {
      if (!alive) return
      htmlFramesRef.current = map
      setHtmlReadyTick(t => t + 1)
    })
    return () => {
      alive = false
    }
  }, [visualEffects?.htmlMotions, currentTime, logicalSize.width, logicalSize.height])

  // 静止或样式/时间/多源加载完成时立即重绘当前帧
  useEffect(() => {
    if (!asset) return
    drawCurrentFrame(currentTime)
  }, [asset, currentTime, drawCurrentFrame, bgReadyTick, htmlReadyTick, pipReadyTick, extraVideoTick])

  // 稳定播放循环（支持单源原生时钟与多源/定格/曲线统一输出时钟）
  useEffect(() => {
    const v = videoRef.current
    if (!v || !playing || !asset) return
    let rafId = 0
    const useUnifiedClock = Boolean(
      unifiedTimeline && (unifiedTimeline.hasMultiSource || unifiedTimeline.curveEnabled || unifiedTimeline.freezes.length > 0)
    )
    let lastWallMs = performance.now()

    const tick = (nowMs: number) => {
      if (useUnifiedClock && unifiedTimeline) {
        const dt = Math.min(0.1, Math.max(0, (nowMs - lastWallMs) / 1000))
        lastWallMs = nowMs
        const nextOut = currentTimeRef.current + dt
        if (nextOut >= unifiedTimeline.outputDuration) {
          v.pause()
          for (const ev of extraVideosRef.current.values()) ev.pause()
          lastReported.current = unifiedTimeline.outputDuration
          currentTimeRef.current = unifiedTimeline.outputDuration
          onTimeUpdate(unifiedTimeline.outputDuration)
          drawCurrentFrame(unifiedTimeline.outputDuration)
          onPlaybackEnd()
          return
        }
        const resolved = unifiedTimeline.resolveVideoAt(nextOut)
        const targetV = getVideoElementForPath(resolved.mediaPath) ?? v
        if (resolved.isFrozen) {
          if (!targetV.paused) targetV.pause()
        } else {
          if (Math.abs(targetV.currentTime - resolved.sourceTime) > 0.08 && !targetV.seeking) {
            targetV.currentTime = resolved.sourceTime
          }
          const rate = Math.min(Math.max(resolved.effectiveRate, 0.0625), 16)
          if (Math.abs(targetV.playbackRate - rate) > 0.02) targetV.playbackRate = rate
          if (targetV.paused) void targetV.play().catch(() => undefined)
        }
        // 暂停非当前活跃解码器，避免多源声音重叠
        if (v !== targetV && !v.paused) v.pause()
        for (const ev of extraVideosRef.current.values()) {
          if (ev !== targetV && !ev.paused) ev.pause()
        }
        lastReported.current = nextOut
        currentTimeRef.current = nextOut
        audioMonitorRef.current?.syncPlayback(nextOut, true)
        onTimeUpdate(nextOut)
        drawCurrentFrame(nextOut)
        rafId = requestAnimationFrame(tick)
        return
      }

      let nextTime = currentTimeRef.current
      if (!v.seeking && v.readyState >= 1) {
        const step = timelineMap
          ? playbackStep(timelineMap, currentTimeRef.current, v.currentTime, v.ended)
          : { outputTime: v.currentTime, seekTo: null, finished: v.ended }
        if (step.finished) {
          v.pause()
          audioMonitorRef.current?.syncPlayback(step.outputTime, false)
          lastReported.current = step.outputTime
          currentTimeRef.current = step.outputTime
          onTimeUpdate(step.outputTime)
          drawCurrentFrame(step.outputTime)
          onPlaybackEnd()
          return
        }
        if (step.seekTo !== null) v.currentTime = step.seekTo
        nextTime = step.outputTime
        lastReported.current = step.outputTime
        currentTimeRef.current = step.outputTime
        audioMonitorRef.current?.syncPlayback(step.outputTime, true)
        onTimeUpdate(step.outputTime)
      }
      drawCurrentFrame(nextTime)
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [playing, asset, timelineMap, unifiedTimeline, getVideoElementForPath, onTimeUpdate, onPlaybackEnd, drawCurrentFrame])

  useImperativeHandle(
    ref,
    () => ({
      getAudioBusState: () =>
        audioMonitorRef.current?.getState() ?? {
          primaryVideoMuted: false,
          primaryVideoVolume: volume,
          voiceEnhanceActive: false,
          denoiseActive: false,
          duckingActive: false,
          extraTrackCount: 0,
          activeAudibleRoles: [],
          tracks: [],
        },
      captureCurrentFrame: async resolution => {
        const v = videoRef.current
        if (!v || !asset) return null
        const outT = currentTimeRef.current
        const resolved = unifiedTimeline ? unifiedTimeline.resolveVideoAt(outT) : null
        const targetVideo = resolved ? (getVideoElementForPath(resolved.mediaPath) ?? v) : v
        const activeFx = resolveSegmentEffectsAt(
          {
            canvasStyle,
            screenMotion: motion,
            smartMotion,
            visualEffects: visualEffects ?? null,
            pipOverlays,
          },
          segmentEffects,
          resolved?.segment?.id
        )
        const frameCanvasStyle = activeFx.canvasStyle as CanvasStyle
        const frameMotion = activeFx.screenMotion as ScreenMotionState
        const frameSmartMotion = (activeFx.smartMotion as SmartMotionConfig | null) ?? smartMotion
        const frameVisualEffects = (activeFx.visualEffects as VisualEffectsConfig | null) ?? null
        const framePipOverlays = activeFx.pipOverlays
        const effectiveSubtitles = resolveSubtitlesForOutput(subtitles, unifiedTimeline, {
          fallbackDuration: unifiedTimeline?.outputDuration ?? asset.duration,
        })

        // R04/H3/R08：确保截单帧前主源与画中画视频已就绪并精确 seek 到当前输出时刻对应源时刻
        const ensureVideoAt = async (el: HTMLVideoElement, srcT: number) => {
          if (el.readyState < 2) {
            await new Promise<void>(resolve => {
              const t = window.setTimeout(resolve, 1200)
              el.addEventListener('loadeddata', () => { clearTimeout(t); resolve() }, { once: true })
            })
          }
          const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : srcT
          const clamped = Math.min(Math.max(0, srcT), Math.max(0, dur - 0.004))
          if (Math.abs(el.currentTime - clamped) > 0.004) {
            await new Promise<void>(resolve => {
              const t = window.setTimeout(resolve, 900)
              el.addEventListener('seeked', () => { clearTimeout(t); resolve() }, { once: true })
              el.currentTime = clamped
            })
          }
        }
        if (resolved) {
          await ensureVideoAt(targetVideo, resolved.sourceTime)
        }
        const bgV = bgVideoRef.current
        let bgMedia: CanvasImageSource | null = null
        let bgW = 0
        let bgH = 0
        if (bgImagePath && bgImgRef.current) {
          bgMedia = bgImgRef.current
          bgW = bgImgRef.current.naturalWidth
          bgH = bgImgRef.current.naturalHeight
        } else if (bgVideoPath && bgV && bgV.readyState >= 2) {
          bgMedia = bgV
          bgW = bgV.videoWidth
          bgH = bgV.videoHeight
        }
        const srcW = targetVideo.videoWidth || asset.width || 1920
        const srcH = targetVideo.videoHeight || asset.height || 1080
        const targetSize = resolveCompositeCanvasSize(
          frameCanvasStyle,
          resolution,
          srcW,
          srcH
        )
        const htmlFrameImages = await renderActiveHtmlMotionFrames(
          frameVisualEffects?.htmlMotions,
          outT,
          targetSize.width,
          targetSize.height
        )
        const smartFrame = evaluateSmartFrame({
          outputTime: outT,
          timelineMap,
          sourceEvents: pointerEvents,
          config: frameSmartMotion,
          manualZoomClips,
          cursorStyle,
        })
        const pipMediaSources = new Map<string, { source: CanvasImageSource; width: number; height: number }>()
        for (const pip of framePipOverlays) {
          if (!pip.enabled) continue
          if (outT < pip.startTime - 1e-4 || outT > pip.endTime + 1e-4) continue
          const entry = pipSourcesRef.current.get(pip.mediaId)
          if (!entry) continue
          if (entry.kind === 'image') {
            const img = entry.el as HTMLImageElement
            if (img.naturalWidth > 0) pipMediaSources.set(pip.mediaId, { source: img, width: img.naturalWidth, height: img.naturalHeight })
          } else {
            const pv = entry.el as HTMLVideoElement
            const pipSrcT = computePipSourceTime(outT, pip, cameraOffsetMs)
            await ensureVideoAt(pv, pipSrcT)
            if (pv.readyState >= 2) {
              pipMediaSources.set(pip.mediaId, { source: pv, width: pv.videoWidth || 640, height: pv.videoHeight || 360 })
            }
          }
        }
        let transitionFrame: CanvasImageSource | undefined
        const tr = resolved?.transition
        if (tr) {
          const left = transitionVideo('still-left', tr.prevMediaPath)
          const right = transitionVideo('still-right', tr.nextMediaPath)
          await Promise.all([ensureVideoAt(left, tr.prevSourceTime), ensureVideoAt(right, tr.nextSourceTime)])
          if (left.readyState < 2 || right.readyState < 2 || left.seeking || right.seeking) throw new Error('转场画面未就绪，请重试')
          transitionFrame = composeTransitionSourceFrame(left, right, srcW, srcH, tr.type, tr.progress)
        }
        return renderSingleFramePngDataUrl({
          transitionFrame,
          outputTime: outT,
          sourceVideo: targetVideo,
          sourceWidth: srcW,
          sourceHeight: srcH,
          canvasStyle: frameCanvasStyle,
          opening,
          screenMotion: frameMotion,
          cursorStyle,
          smartFrame,
          visualEffects: frameVisualEffects,
          htmlFrameImages,
          pipOverlays: framePipOverlays,
          pipMediaSources,
          subtitles: effectiveSubtitles,
          subtitleStyle,
          resolution,
          backgroundMedia: bgMedia,
          backgroundMediaWidth: bgW,
          backgroundMediaHeight: bgH,
        })
      },
    }),
    [
      asset,
      volume,
      canvasStyle,
      opening,
      motion,
      bgImagePath,
      bgVideoPath,
      timelineMap,
      unifiedTimeline,
      getVideoElementForPath,
      pointerEvents,
      smartMotion,
      manualZoomClips,
      cursorStyle,
      visualEffects,
      pipOverlays,
      segmentEffects,
      cameraOffsetMs,
      subtitles,
      subtitleStyle,
    ]
  )

  // 计算画布在容器内的等比 letterbox 显示尺寸
  const fittedDisplay = useMemo(() => {
    const availW = Math.max(100, stageSize.w - 8)
    const availH = Math.max(80, stageSize.h - 8)
    const aspect = logicalSize.width / logicalSize.height
    let w = availW
    let h = w / aspect
    if (h > availH) {
      h = availH
      w = h * aspect
    }
    return { w: Math.round(w), h: Math.round(h) }
  }, [stageSize, logicalSize])

  const projected = useMemo(() => {
    if (!showHandles || fittedDisplay.w <= 0 || fittedDisplay.h <= 0) return null
    return projectCard(motion, fittedDisplay.w, fittedDisplay.h, fittedDisplay.w * 0.8, fittedDisplay.h * 0.8)
  }, [showHandles, motion, fittedDisplay])

  const beginRotate = useCallback(
    (e: React.PointerEvent) => {
      if (!showHandles || e.button !== 0) return
      e.stopPropagation()
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      dragRef.current = { kind: 'rotate', startX: e.clientX, startY: e.clientY, base: { ...motion } }
    },
    [showHandles, motion]
  )

  const beginScale = useCallback(
    (e: React.PointerEvent) => {
      if (!showHandles || e.button !== 0) return
      e.stopPropagation()
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      const rect = stageRef.current?.getBoundingClientRect()
      const cx = rect ? rect.left + rect.width / 2 : e.clientX
      const cy = rect ? rect.top + rect.height / 2 : e.clientY
      const dist = Math.max(Math.hypot(e.clientX - cx, e.clientY - cy), 20)
      dragRef.current = {
        kind: 'scale',
        startX: e.clientX,
        startY: e.clientY,
        base: { ...motion },
        startDist: dist,
      }
    },
    [showHandles, motion]
  )

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return
      if (drag.kind === 'rotate') {
        const dx = e.clientX - drag.startX
        const dy = e.clientY - drag.startY
        onMotionChange({
          ...drag.base,
          rotationY: clamp(drag.base.rotationY + dx * 0.18, -45, 45),
          rotationX: clamp(drag.base.rotationX - dy * 0.18, -45, 45),
        })
      } else {
        const rect = stageRef.current?.getBoundingClientRect()
        const cx = rect ? rect.left + rect.width / 2 : e.clientX
        const cy = rect ? rect.top + rect.height / 2 : e.clientY
        const dist = Math.hypot(e.clientX - cx, e.clientY - cy)
        onMotionChange({
          ...drag.base,
          scale: clamp(drag.base.scale * (dist / drag.startDist), 0.3, 3.0),
        })
      }
    },
    [onMotionChange]
  )

  const endDrag = useCallback(() => {
    dragRef.current = null
  }, [])

  if (!asset) {
    return <div className="blank-stage">
      <div className="empty-reel"><ImportOutlined/></div>
      <strong>导入视频，开始剪辑</strong>
      <span>支持 MP4、MOV 和 WebM</span>
      <Space>
        <Button type="primary" onClick={onImport}>导入视频</Button>
        <Button icon={<FolderOpenOutlined />} onClick={onOpenRecordings}>录制目录</Button>
      </Space>
    </div>
  }

  return (
    <div
      ref={stageRef}
      data-dogsc-stage
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      style={{
        height: '100%',
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--stage)',
        padding: '14px 18px 38px',
        overflow: 'hidden',
        userSelect: 'none',
      }}
    >
      {/* 隐藏媒体解码源（<video> 负责音画解码与 seek，绝不直接暴露旧 CSS 差异） */}
      <video
        ref={videoRef}
        src={toFileUrl(asset.path)}
        playsInline
        preload="auto"
        style={{ position: 'fixed', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
        onLoadedMetadata={e => {
          const d = e.currentTarget.duration
          if (Number.isFinite(d) && d > 0) onDurationChange(d)
        }}
        onLoadedData={() => drawCurrentFrame(currentTimeRef.current)}
        onSeeked={() => drawCurrentFrame(currentTimeRef.current)}
        onEnded={() => {
          if (!timelineMap) onPlaybackEnd()
        }}
      />

      {bgVideoPath && (
        <video
          ref={bgVideoRef}
          src={toFileUrl(bgVideoPath)}
          muted
          loop
          playsInline
          preload="auto"
          style={{ position: 'fixed', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
          onLoadedData={() => setBgReadyTick(t => t + 1)}
          onSeeked={() => setBgReadyTick(t => t + 1)}
        />
      )}

      {/* 唯一统一合成画布容器 */}
      <div
        onClick={showHandles ? undefined : onTogglePlay}
        onPointerDown={beginRotate}
        style={{
          position: 'relative',
          width: fittedDisplay.w,
          height: fittedDisplay.h,
          boxShadow: '0 12px 40px rgba(0,0,0,0.55)',
          cursor: showHandles ? 'grab' : 'pointer',
        }}
      >
        <canvas
          ref={canvasRef}
          data-dogsc-canvas
          style={{
            width: '100%',
            height: '100%',
            display: 'block',
          }}
        />

        {/* 独立 3D 编辑手柄层（仅在运镜页签展示，绝不进入成片或单帧导出） */}
        {showHandles && projected && (
          <svg
            width={fittedDisplay.w}
            height={fittedDisplay.h}
            style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
          >
            <polygon
              points={quadToPolygonPoints(projected)}
              fill="none"
              stroke="#1677ff"
              strokeWidth={1.5}
              strokeDasharray="6 4"
            />
            {projected.corners.map((c, i) => (
              <circle
                key={i}
                cx={c.x}
                cy={c.y}
                r={7}
                fill="#1677ff"
                stroke="#ffffff"
                strokeWidth={2}
                style={{ pointerEvents: 'auto', cursor: 'nwse-resize' }}
                onPointerDown={beginScale}
              />
            ))}
          </svg>
        )}

        {/* 真实历史光标将在阶段 4 统一合入 SharedCanvasRenderer */}
      </div>

      {/* 底部信息条 */}
      <div
        style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          height: 32,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12,
          color: 'var(--muted)',
          fontSize: 12,
        }}
      >
        <span className="asset-title" title={asset.name}>{asset.name}</span>
        <span>
          画布 {logicalSize.width}×{logicalSize.height}（{canvasStyle.aspectRatio}）
        </span>
        <span>
          源 {asset.width}×{asset.height}
          {asset.fps ? ` · ${asset.fps.toFixed(0)} fps` : ''}
        </span>
        <span>{formatTimecode(asset.duration)}</span>
        <span>{formatFileSize(asset.size)}</span>
        <ReloadOutlined
          title="用系统播放器打开"
          style={{ cursor: 'pointer' }}
          onClick={() => void window.dogsc.openFile(asset.path)}
        />
      </div>
    </div>
  )
})

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

export default CanvasPreview
