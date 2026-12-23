/**
 * DogSC 主窗口
 *
 * 布局复刻自 laogou717/dogsc 的 EditorView（docs/images/editor.png）：
 *   ┌──────────────────────────────────────────────┐
 *   │  顶栏：项目名 / 撤销重做 / 导出               │
 *   ├──────────────────────────────┬───────────────┤
 *   │                              │  检查器面板    │
 *   │        画布预览区            │  (画面/运镜/  │
 *   │   （带背景的居中预览）        │   光标/音频)  │
 *   ├──────────────────────────────┴───────────────┤
 *   │  时间线：轨道 + 胶片缩略图 + 播放头            │
 *   └──────────────────────────────────────────────┘
 *
 * 数据流：
 *   录制完成 ─┬─→ onAssetReady ─┐
 *   导入视频 ─┴─────────────────┴─→ store.openAsset → 画布 + 时间线同步
 *
 * 剪辑数据流：
 *   用户操作 → ProjectTimelineEditing.*（纯函数，抛错即拒绝）
 *           → store.applyEdit（自动压入撤销栈）
 *           → timeline 变化 → TimelineMap 重算 → 时间线/画布重绘
 *
 * Swift source: Sources/DogSCApp/EditorView.swift @ laogou717/dogsc 567fd6e
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Layout,
  Button,
  Space,
  Tooltip,
  Dropdown,
  message,
  Modal,
  List,
  Typography,
  Select,
  Divider,
  Progress,
  Tag,
  Switch,
  InputNumber,
  ConfigProvider,
  theme,
} from 'antd'
import StudioHome, { StudioBrand } from './components/StudioHome'
import './studio.css'
import { HomeOutlined, SunOutlined, MoonOutlined, StepBackwardOutlined, StepForwardOutlined, PlayCircleFilled, PauseCircleFilled, DoubleLeftOutlined, DoubleRightOutlined } from '@ant-design/icons'
import zhCN from 'antd/locale/zh_CN'
import {
  ExportOutlined,
  UndoOutlined,
  RedoOutlined,
  ImportOutlined,
  FolderOpenOutlined,
  DownOutlined,
  ScissorOutlined,
  DeleteOutlined,
  ThunderboltOutlined,
  SaveOutlined,
  HddOutlined,
  ProjectOutlined,
  CameraOutlined,
  FlagOutlined,
  AppstoreOutlined,
  BarsOutlined,
  PushpinOutlined,
  RobotOutlined,
  SettingOutlined,
  OrderedListOutlined,
} from '@ant-design/icons'
import CanvasPreview, { type CanvasPreviewHandle } from './components/CanvasPreview'
import InspectorPanel from './components/InspectorPanel'
import TimelineView, {
  primeThumbnailCache,
  type TimelineTrackViewMode,
} from './components/TimelineView'
import RecordButton, { type CapturedRecordingBundle } from './components/RecordButton'
import ProjectManagerModal from './components/ProjectManagerModal'
import StorageSettingsModal from './components/StorageSettingsModal'
import AssetLibraryModal from './components/AssetLibraryModal'
import MultitrackDrawer from './components/MultitrackDrawer'
import SubtitleAiDrawer from './components/SubtitleAiDrawer'
import BatchExportModal, { type BatchExportJob } from './components/BatchExportModal'
import PreferencesModal, { type ShortcutPreferences } from './components/PreferencesModal'
import {
  DEFAULT_SUBTITLE_STYLE,
  formatSrt,
  normalizeSubtitleStyle,
  resolveSubtitlesForOutput,
  type SubtitleStyleConfig,
} from './core/SubtitleEngine'
import {
  applyAiProposalAtomic,
  previewAiProposal,
  type AiEditProposal,
  type AiProposalPreviewResult,
} from './core/AiCommandBus'
import { useEditorStore } from './store/useEditorStore'
import { formatTimecode, formatFileSize } from './core/MediaAsset'
import {
  addMediaToPool,
  addTrack,
  appendMediaAsSegment,
  computeMultiSourceOutputDuration,
  createProjectDocumentState,
  decodeProjectEnvelope,
  mediaAssetToProjectMediaItem,
  moveClipInTrack,
  removeClipFromTrack,
  removePrimaryMediaSegmentById,
  reorderPrimaryMediaSegments,
} from './core/ProjectExtendedModel'
import {
  DEFAULT_PIP_CONFIG,
  applyCopiedEffects,
  copySelectedEffects,
  insertFreezeFrame,
  pasteEffectsToTargetSegments,
  resolveMultiSourceSegments,
  resolveSegmentEffectsAt,
  sanitizePipOverlays,
  sanitizeSpeedCurve,
  setSegmentExtendedRate,
  totalFreezeDuration,
  type CopiedEffectsPayload,
  type EffectCopyGroup,
  type FreezeFrameItem,
  type PipOverlayConfig,
  type SegmentEffectOverride,
  type SegmentEffectsMap,
  type SpeedCurveConfig,
} from './core/MultitrackEditingEngine'
import { DEFAULT_AV_SYNC_OFFSETS } from './core/AvSyncCalibration'
import { makeRecordingMarker } from './core/RecordingMarker'
import {
  removeUnifiedDocumentSegment,
  setUnifiedDocumentSegmentRate,
  splitUnifiedDocumentAt,
  trimUnifiedDocumentSegment,
} from './core/UnifiedOutputTimeline'
import { needsCompositedExport } from './core/SharedCanvasRenderer'
import {
  cloneExportProjectSnapshot,
  collectProtectedPathsFromState,
  executeUnifiedExport,
  shouldUseCompositedExport,
  summarizeSnapshotEffects,
  type ExportProjectSnapshot,
} from './core/UnifiedExportRunner'
import { evaluateSmartFrame, sanitizeSmartMotionConfig } from './core/SmartMotionEngine'
import type { SmartMotionConfig } from './core/SmartMotionTypes'
import {
  sanitizeVisualEffectsConfig,
  type VisualEffectsConfig,
} from './core/VisualEffectsTypes'
import { detectFontAvailability } from './core/VisualEffectsRenderer'
import type { ZoomAnimationClip } from './core/ZoomAnimation'
import type { ScreenMotionState } from './core/ScreenTransform'
import * as Editing from './core/ProjectTimelineEditing'
import { MAXIMUM_PLAYBACK_RATE, MINIMUM_PLAYBACK_RATE, randomUUID } from './core/ProjectTimeline'
import type { CanvasStyle, CursorStyle, OpeningSequence } from './core/ProjectModel'
import { makeCanvasStyle } from './core/ProjectModel'
import type {
  AudioProcessingSpec,
  ExportRangeSpec,
  ExtraAudioTrackSpec,
} from '../../export-options'
import type { AvSyncCalibrationOffsets, CapturedPointerEvent } from '../../capture-types'
import type {
  MissingMediaNotice,
  ProjectMediaItem,
  SerializedAudioProcessingConfig,
  TimelineTrackDefinition,
} from '../../project-types'

const { Header, Sider, Content, Footer } = Layout

export default function App() {
  const [tab, setTab] = useState('canvas')
  const store = useEditorStore()
  const { project, timeline, map, unifiedTimeline, timelineError } = store
  const asset = project.asset
  const [home, setHome] = useState(true)
  const [recordSlot, setRecordSlot] = useState<HTMLDivElement | null>(null)
  const [inspectorHidden, setInspectorHidden] = useState(false)

  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [recentOpen, setRecentOpen] = useState(false)
  const [recent, setRecent] = useState<{ path: string; name: string; size: number; createdAt: number }[]>([])
  const [projectManagerOpen, setProjectManagerOpen] = useState(false)
  const [storageModalOpen, setStorageModalOpen] = useState(false)
  const [assetLibraryOpen, setAssetLibraryOpen] = useState(false)
  const [multitrackOpen, setMultitrackOpen] = useState(false)
  const [subtitleAiOpen, setSubtitleAiOpen] = useState(false)
  const [batchExportOpen, setBatchExportOpen] = useState(false)
  const [batchJobs, setBatchJobs] = useState<BatchExportJob[]>([])
  const projectVersionRef = useRef<number>(1)
  const prevDocRef = useRef(store.doc)
  if (prevDocRef.current !== store.doc) {
    prevDocRef.current = store.doc
    projectVersionRef.current += 1
  }
  const [prefsOpen, setPrefsOpen] = useState(false)
  const [themeMode, setThemeMode] = useState<'dark' | 'light'>('dark')
  const [shortcuts, setShortcuts] = useState<ShortcutPreferences>({
    editor: {
      playPause: 'Space',
      split: 'KeyS',
      deleteSegment: 'Delete',
      undo: 'Ctrl+KeyZ',
      redo: 'Ctrl+Shift+KeyZ',
      saveProject: 'Ctrl+KeyS',
      exportVideo: 'Ctrl+KeyE',
      addMarker: 'KeyM',
    },
    globalRecording: {
      toggleRecord: 'CommandOrControl+Shift+R',
      togglePause: 'CommandOrControl+Shift+P',
      addMarker: 'CommandOrControl+Shift+M',
    },
  })
  const [pendingProposal, setPendingProposal] = useState<AiEditProposal | null>(null)
  const [pendingPreview, setPendingPreview] = useState<AiProposalPreviewResult | null>(null)
  const lastAppliedMcpProposalRef = useRef<{
    proposalId: string
    projectId: string
    expectedVersion: number
  } | null>(null)
  const [timelineViewMode, setTimelineViewMode] = useState<TimelineTrackViewMode>('both')
  const [magneticSnapEnabled, setMagneticSnapEnabled] = useState(true)
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>([])
  const [waveformDuration, setWaveformDuration] = useState(0)
  const [waveformPeaksByMediaId, setWaveformPeaksByMediaId] = useState<
    Record<string, { peaks: number[]; duration: number }>
  >({})
  const [copiedEffects, setCopiedEffects] = useState<CopiedEffectsPayload | null>(null)
  const [recoverableCount, setRecoverableCount] = useState(0)
  const sessionIdRef = useRef<string>(randomUUID())

  /** 当前选中的主片段 id（剪辑操作的作用对象）。 */
  const [selectedSegmentID, setSelectedSegmentID] = useState<string | null>(null)
  /** 裁切拖拽中的预览值：提交前不写入 store，避免撤销栈被拖拽淹没。 */
  const trimPreviewRef = useRef<{
    segmentID: string
    edge: 'left' | 'right'
    time: number
  } | null>(null)

  // 从统一工程文档 store 派生画布/光标/开场/3D运镜/音量/导出参数（均纳入撤销重做与工程持久化）
  const {
    motion,
    setMotion,
    volume,
    setVolume,
    output,
    setOutput,
    canvasStyle,
    setCanvasStyle,
    cursorStyle,
    setCursorStyle,
    opening,
    setOpening,
  } = store

  // 导出弹窗状态
  const canvasPreviewRef = useRef<CanvasPreviewHandle>(null)
  const exportAbortRef = useRef<AbortController | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [rangeEnabled, setRangeEnabled] = useState(false)
  const [rangeStart, setRangeStart] = useState(0)
  const [rangeEnd, setRangeEnd] = useState(0)
  const [exportOpen, setExportOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportPct, setExportPct] = useState(0)
  const [exportModeLabel, setExportModeLabel] = useState('')
  const [exportResult, setExportResult] = useState<{ ok: boolean; output?: string; error?: string } | null>(null)
  // 是否显示画布 3D 编辑手柄：只在「运镜」页签时显示，避免干扰播放
  const showHandles = tab === 'motion' && !!asset

  const outputDuration = store.outputDuration
  const sourceDuration = store.sourceDuration
  const subtitles = store.doc.subtitles
  const visibleSubtitles = useMemo(() => store.tracks.some(t => t.kind === 'subtitle' && t.disabled)
    ? [] : subtitles, [store.tracks, subtitles])
  const subtitleStyle = useMemo<SubtitleStyleConfig>(
    () => normalizeSubtitleStyle(store.doc.extensions?.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE),
    [store.doc.extensions?.subtitleStyle]
  )

  const handleSubtitlesChange = useCallback(
    (next: typeof store.doc.subtitles) => {
      if (store.tracks.some(t => t.kind === 'subtitle' && t.locked)) return void message.warning('请先解锁字幕轨')
      store.updateDocument(doc => ({ ...doc, subtitles: next }))
    },
    [store]
  )

  const handleSubtitleStyleChange = useCallback(
    (next: SubtitleStyleConfig) => {
      store.updateDocument(doc => ({
        ...doc,
        extensions: { ...doc.extensions, subtitleStyle: normalizeSubtitleStyle(next) },
      }))
    },
    [store]
  )

  const handleAddVoiceoverClip = useCallback(
    (clip: { path: string; name: string; duration: number; startTime: number }) => {
      const mediaId = `media-tts-${Date.now()}`
      store.updateDocument(doc => {
        const withPool = addMediaToPool(doc, {
          id: mediaId,
          kind: 'audio',
          name: clip.name,
          sourcePath: clip.path,
          duration: clip.duration,
          width: 0,
          height: 0,
          fps: 0,
          size: 0,
          hasAudio: true,
          origin: 'generated',
          createdAt: Date.now(),
        })
        const tracks = withPool.tracks.map(t =>
          t.id === 'track-audio-main'
            ? {
                ...t,
                clips: [
                  ...t.clips,
                  {
                    id: `clip-tts-${Date.now()}`,
                    mediaId,
                    label: clip.name,
                    outputStart: Math.max(0, clip.startTime),
                    outputDuration: clip.duration,
                    sourceStart: 0,
                    sourceDuration: clip.duration,
                    playbackRate: 1,
                    volume: 1,
                    muted: false,
                    payload: { role: 'voiceover' },
                  },
                ],
              }
            : t
        )
        return { ...withPool, tracks }
      })
    },
    [store]
  )

  const buildAiProjectSummary = useCallback((): Record<string, unknown> => {
    return {
      id: store.doc.id,
      projectVersion: projectVersionRef.current,
      title: store.doc.title,
      outputDuration: Number(outputDuration.toFixed(3)),
      sourceDuration: Number(sourceDuration.toFixed(3)),
      segmentCount: unifiedTimeline?.segments.length ?? 0,
      subtitleCount: store.doc.subtitles.length,
      trackCount: store.doc.tracks.length,
      audioProcessing: store.doc.audioProcessing,
    }
  }, [store.doc, outputDuration, sourceDuration, unifiedTimeline])

  const handleStageProposal = useCallback(
    (proposal: AiEditProposal) => {
      const boundProposal: AiEditProposal = {
        ...proposal,
        projectId: proposal.projectId ?? store.doc.id,
        projectVersion: proposal.projectVersion ?? projectVersionRef.current,
      }
      const prev = previewAiProposal(store.doc, boundProposal, Math.max(sourceDuration, outputDuration, 0.1))
      setPendingProposal(boundProposal)
      setPendingPreview(prev)
      return prev
    },
    [store.doc, sourceDuration, outputDuration]
  )

  const handleAcceptProposal = useCallback(
    (overrideProposal?: AiEditProposal, opts?: { simulateFailureAtCommandIndex?: number; aborted?: boolean }) => {
      const target = overrideProposal ?? pendingProposal
      if (!target) return { ok: false, error: '当前无待确认 AI 提议' }
      if (typeof target.expiresAt === 'number' && Date.now() > target.expiresAt) {
        if (!overrideProposal) {
          setPendingProposal(null)
          setPendingPreview(null)
        }
        const errMsg = '该编辑提议已过期，请重新发起提议'
        message.warning(errMsg)
        return { ok: false, error: errMsg }
      }
      if (target.projectId && target.projectId !== store.doc.id) {
        const errMsg = '该编辑提议绑定于其他工程，已拦截跨工程写入'
        message.error(errMsg)
        return { ok: false, error: errMsg }
      }
      if (typeof target.projectVersion === 'number' && target.projectVersion !== projectVersionRef.current) {
        const errMsg = '当前工程在提议生成后已被修改（版本冲突），请重新生成提议'
        message.error(errMsg)
        return { ok: false, error: errMsg }
      }
      try {
        const res = applyAiProposalAtomic(
          store.doc,
          target,
          Math.max(sourceDuration, outputDuration, 0.1),
          opts
        )
        const baseVersion = projectVersionRef.current
        // 整批提议合为一次 store.updateDocument，确保 Ctrl+Z 一步撤销全部命令
        store.updateDocument(() => res.nextDoc)
        if (target.source === 'mcp' && res.nextDoc !== store.doc) {
          lastAppliedMcpProposalRef.current = {
            proposalId: target.id,
            projectId: store.doc.id,
            expectedVersion: baseVersion + 1,
          }
        }
        setPendingProposal(null)
        setPendingPreview(null)
        message.success(`已应用：${target.title}（支持 Ctrl+Z 一步撤销）`)
        return { ok: true, preview: res.preview }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        message.error(`事务已回滚，工程未修改：${errMsg}`)
        return { ok: false, error: errMsg }
      }
    },
    [pendingProposal, store, sourceDuration, outputDuration]
  )

  const handleRejectProposal = useCallback(() => {
    setPendingProposal(null)
    setPendingPreview(null)
    message.info('已拒绝 AI 提议，工程未发生改动')
  }, [])

  // F8 / R12：监听主进程 MCP Server 转发的工具调用并安全路由至只读查询 / F11 待确认事务队列
  useEffect(() => {
    const unsub = window.dogsc?.onMcpRendererRequest?.(req => {
      try {
        if (req.action === 'get_project_summary') {
          window.dogsc.sendMcpRendererResponse({ callId: req.callId, ok: true, data: buildAiProjectSummary() })
          return
        }
        if (req.action === 'list_tracks') {
          window.dogsc.sendMcpRendererResponse({
            callId: req.callId,
            ok: true,
            data: {
              tracks: store.doc.tracks.map(t => ({
                id: t.id,
                kind: t.kind,
                name: t.name,
                locked: t.locked,
                muted: t.muted,
                clipCount: t.clips.length,
              })),
            },
          })
          return
        }
        if (req.action === 'undo_last_edit') {
          const last = lastAppliedMcpProposalRef.current
          const reqProposalId =
            typeof req.args?.proposalId === 'string' && req.args.proposalId.trim()
              ? req.args.proposalId.trim()
              : undefined
          if (!last) {
            window.dogsc.sendMcpRendererResponse({
              callId: req.callId,
              ok: true,
              data: { undone: false, error: '当前没有可撤销的已确认 MCP 编辑提议' },
            })
            return
          }
          if (last.projectId !== store.doc.id) {
            window.dogsc.sendMcpRendererResponse({
              callId: req.callId,
              ok: true,
              data: { undone: false, error: '当前已切换工程，禁止跨工程撤销 MCP 提议' },
            })
            return
          }
          if (reqProposalId && last.proposalId !== reqProposalId) {
            window.dogsc.sendMcpRendererResponse({
              callId: req.callId,
              ok: true,
              data: { undone: false, error: `指定的 proposalId (${reqProposalId}) 不是最近一条已应用的 MCP 提议` },
            })
            return
          }
          if (projectVersionRef.current !== last.expectedVersion) {
            window.dogsc.sendMcpRendererResponse({
              callId: req.callId,
              ok: true,
              data: {
                undone: false,
                proposalId: last.proposalId,
                error: '该 MCP 提议之后已存在用户后续手工编辑，拒绝盲目撤销以免误撤用户操作',
              },
            })
            return
          }
          if (!store.canUndo) {
            window.dogsc.sendMcpRendererResponse({
              callId: req.callId,
              ok: true,
              data: { undone: false, error: '当前撤销栈为空' },
            })
            return
          }
          const undoneProposalId = last.proposalId
          lastAppliedMcpProposalRef.current = null
          store.undo()
          window.setTimeout(() => {
            window.dogsc.sendMcpRendererResponse({
              callId: req.callId,
              ok: true,
              data: { undone: true, proposalId: undoneProposalId, canUndoRemaining: store.canUndo },
            })
          }, 40)
          return
        }
        if (req.action === 'propose_edits') {
          const requestedProjectId =
            typeof req.args.projectId === 'string' && req.args.projectId.trim()
              ? req.args.projectId.trim()
              : undefined
          if (requestedProjectId && requestedProjectId !== store.doc.id) {
            window.dogsc.sendMcpRendererResponse({
              callId: req.callId,
              ok: false,
              error: `目标 projectId (${requestedProjectId}) 与当前打开工程 (${store.doc.id}) 不匹配`,
            })
            return
          }
          if (
            typeof req.args.projectVersion === 'number' &&
            Number.isFinite(req.args.projectVersion) &&
            req.args.projectVersion !== projectVersionRef.current
          ) {
            window.dogsc.sendMcpRendererResponse({
              callId: req.callId,
              ok: false,
              error: `目标 projectVersion (${req.args.projectVersion}) 与当前工程版本 (${projectVersionRef.current}) 不匹配`,
            })
            return
          }
          const rawTtl = typeof req.args.ttlMs === 'number' && Number.isFinite(req.args.ttlMs) ? req.args.ttlMs : 300_000
          const ttlMs = Math.max(20, Math.min(3_600_000, Math.round(rawTtl)))
          const now = Date.now()
          const proposal: AiEditProposal = {
            id: `prop_mcp_${now}_${Math.random().toString(36).slice(2, 6)}`,
            source: 'mcp',
            title: String(req.args.title || 'MCP 编辑提议'),
            description: String(req.args.description || ''),
            commands: (Array.isArray(req.args.commands) ? req.args.commands : []) as AiEditProposal['commands'],
            createdAt: now,
            projectId: store.doc.id,
            projectVersion: projectVersionRef.current,
            expiresAt: now + ttlMs,
            requiresUserConfirmation: true,
          }
          // R12 安全边界：无论调用方传入 preview 还是 apply，均强制进入应用内用户确认队列，禁止静默修改工程
          const prev = handleStageProposal(proposal)
          window.dogsc.sendMcpRendererResponse({
            callId: req.callId,
            ok: prev.ok,
            data: prev.ok
              ? {
                  mode: 'preview',
                  requestedMode: req.args.mode === 'apply' ? 'apply' : 'preview',
                  staged: true,
                  applied: false,
                  requiresConfirmation: true,
                  proposalId: proposal.id,
                  projectId: proposal.projectId,
                  projectVersion: proposal.projectVersion,
                  expiresAt: proposal.expiresAt,
                  diffSummary: prev.summaryLines,
                  preview: prev,
                }
              : undefined,
            error: prev.ok ? undefined : prev.error,
          })
          return
        }
        window.dogsc.sendMcpRendererResponse({ callId: req.callId, ok: false, error: `未知 MCP 动作：${req.action}` })
      } catch (err) {
        window.dogsc.sendMcpRendererResponse({
          callId: req.callId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })
    return () => unsub?.()
  }, [buildAiProjectSummary, store, handleStageProposal])

  // 仅当打开的工程/主资产 ID 切换时重置播放会话态，不覆盖工程内保存的音量/运镜/样式
  useEffect(() => {
    if (asset) setHome(false)
    setCurrentTime(0)
    setDuration(asset?.duration ?? 0)
    setPlaying(false)
    setSelectedSegmentID(null)
    setPendingProposal(null)
    setPendingPreview(null)
    lastAppliedMcpProposalRef.current = null
    trimPreviewRef.current = null
    if (asset?.thumbnails?.length) primeThumbnailCache(asset.thumbnails)
  }, [store.doc.id, asset?.id])

  // D4：资产变更时调用主进程真实 FFmpeg PCM 峰值波形提取
  useEffect(() => {
    if (!asset?.path || !window.dogsc?.extractWaveformPeaks) {
      setWaveformPeaks([])
      setWaveformDuration(0)
      return
    }
    let cancelled = false
    window.dogsc
      .extractWaveformPeaks(asset.path, 240)
      .then(res => {
        if (cancelled) return
        if (res.ok && res.peaks.length > 0) {
          setWaveformPeaks(res.peaks)
          setWaveformDuration(res.duration || asset.duration)
        } else {
          setWaveformPeaks([])
          setWaveformDuration(0)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [asset?.path, asset?.duration])

  // R04/D4：为共享时间线中涉及的每个 mediaId 独立提取并缓存真实音频波形峰值
  useEffect(() => {
    if (!unifiedTimeline || typeof window.dogsc?.extractWaveformPeaks !== 'function') return
    let cancelled = false
    const seen = new Map<string, { path: string; duration: number }>()
    for (const seg of unifiedTimeline.segments) {
      if (seg.mediaId && seg.mediaPath && !seen.has(seg.mediaId)) {
        seen.set(seg.mediaId, { path: seg.mediaPath, duration: seg.mediaDuration })
      }
    }
    const entries = [...seen.entries()]
    if (entries.length === 0) return
    void Promise.all(
      entries.map(async ([mediaId, info]) => {
        const res = await window.dogsc.extractWaveformPeaks(info.path, 360).catch(() => null)
        return {
          mediaId,
          peaks: res?.ok && Array.isArray(res.peaks) ? res.peaks : [],
          duration: res?.duration && res.duration > 0 ? res.duration : info.duration,
        }
      })
    ).then(results => {
      if (cancelled) return
      setWaveformPeaksByMediaId(prev => {
        const next = { ...prev }
        for (const r of results) {
          next[r.mediaId] = { peaks: r.peaks, duration: r.duration }
        }
        return next
      })
    })
    return () => {
      cancelled = true
    }
  }, [unifiedTimeline])

  // 启动时加载持久化主题与自定义快捷键
  useEffect(() => {
    window.dogsc?.loadUiPreferences?.().then(u => {
      if (u?.themeMode === 'light' || u?.themeMode === 'dark') setThemeMode(u.themeMode)
    }).catch(() => undefined)
    window.dogsc?.loadShortcutPreferences?.().then(sc => {
      if (sc?.editor) setShortcuts(sc)
    }).catch(() => undefined)
  }, [])

  const handleThemeModeChange = useCallback((mode: 'dark' | 'light') => {
    setThemeMode(mode)
    void window.dogsc?.saveUiPreferences?.({ themeMode: mode })
  }, [])

  // 启动时扫描最近工程，若存在未正常关闭的可恢复自动保存快照，提示用户进入工程管理恢复
  useEffect(() => {
    let cancelled = false
    window.dogsc
      ?.listRecentProjects?.()
      .then(list => {
        if (cancelled) return
        const rec = list.filter(x => x.recoverable && !x.missing)
        setRecoverableCount(rec.length)
        if (rec.length > 0) {
          message.warning(
            `有 ${rec.length} 个工程可以恢复，请打开「工程管理」查看`,
            6
          )
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  // 防抖自动保存：每当已打开媒体/工程且发生修改后 2 秒自动落盘 autosave.json
  useEffect(() => {
    if (!store.dirty || (!asset && !store.packageDir)) return
    const timer = window.setTimeout(async () => {
      try {
        const envelope = store.toEnvelope()
        const res = await window.dogsc.autosaveProject(envelope, {
          packageDir: store.packageDir ?? undefined,
          sessionId: sessionIdRef.current,
        })
        if (!res.ok) {
          store.setSaveState({ status: 'error', error: res.error ?? '自动保存失败' })
        }
      } catch (err) {
        store.setSaveState({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [store.doc, store.dirty, store.packageDir, asset, store])

  const handleSaveProject = useCallback(async (): Promise<boolean> => {
    if (!asset && store.mediaPool.length === 0) {
      message.info('请先录制或导入素材后再保存工程')
      return false
    }
    store.setSaveState({ status: 'saving', error: null })
    try {
      const envelope = store.toEnvelope()
      const res = await window.dogsc.saveProject(envelope, {
        packageDir: store.packageDir ?? undefined,
        sessionId: sessionIdRef.current,
      })
      if (!res.ok) {
        store.setSaveState({ status: 'error', error: res.error ?? '保存失败' })
        message.error(`保存工程失败：${res.error ?? '未知错误'}`)
        return false
      }
      store.setSaveState({
        status: 'saved',
        packageDir: res.packageDir ?? store.packageDir,
        lastSavedAt: res.updatedAt ?? new Date().toISOString(),
        error: null,
        clearDirty: true,
      })
      message.success(`工程已保存：${store.doc.title}`)
      return true
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      store.setSaveState({ status: 'error', error: errMsg })
      message.error(`保存工程失败：${errMsg}`)
      return false
    }
  }, [asset, store])

  const handleOpenProjectPackage = useCallback(
    async (packageDir: string, preferAutosave = false) => {
      const res = await window.dogsc.openProject(packageDir, { preferAutosave })
      if (!res.ok || !res.envelope) {
        message.error(`打开工程失败：${res.error ?? '工程文件无效'}`)
        return
      }
      try {
        const doc = decodeProjectEnvelope(res.envelope)
        const thumbsMap: Record<string, string[]> = {}
        const primary = doc.mediaPool.find(m => m.id === doc.primaryMediaId)
        if (primary && !primary.missing && primary.sourcePath) {
          const desc = await window.dogsc.describeMedia(primary.sourcePath)
          if (desc.ok && desc.thumbnails) {
            thumbsMap[primary.id] = desc.thumbnails
            primeThumbnailCache(desc.thumbnails)
          }
        }
        setHome(false)
        store.loadDocument(doc, {
          packageDir: res.packageDir ?? packageDir,
          thumbnailsByMediaId: thumbsMap,
          missingMedia: res.missingMedia,
          warnings: res.warnings,
        })
        if (res.recoveredFrom === 'backup') {
          message.warning('主工程文件异常，已自动从上一份完好备份恢复')
        } else if (res.recoveredFrom === 'autosave') {
          message.success('已从自动保存快照恢复工程')
        } else {
          message.success(`已打开工程：${doc.title}`)
        }
        if (res.autosaveAvailable && !preferAutosave) {
          Modal.confirm({
            title: '检测到未正常关闭前的自动保存快照',
            content: `自动保存时间：${res.autosaveUpdatedAt ? new Date(res.autosaveUpdatedAt).toLocaleString() : '较新'}。是否切换到自动保存版本？`,
            okText: '恢复自动保存',
            cancelText: '保留当前版本',
            onOk: () => void handleOpenProjectPackage(packageDir, true),
          })
        } else if (res.missingMedia.length > 0) {
          message.warning(`工程中有 ${res.missingMedia.length} 个素材缺失，请在「工程管理」中重新定位`)
          setProjectManagerOpen(true)
        }
      } catch (err) {
        message.error(`解析工程失败：${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [store]
  )

  const handleRelocateMedia = useCallback(
    async (mediaId: string, kind: MissingMediaNotice['kind']) => {
      if (!store.packageDir) return
      const picked = await window.dogsc.pickRelocateFile(kind)
      if (!picked.ok || !picked.path) return
      const res = await window.dogsc.relocateProjectMedia(store.packageDir, mediaId, picked.path)
      if (!res.ok || !res.envelope) {
        message.error(`重新定位失败：${res.error ?? '未知错误'}`)
        return
      }
      await handleOpenProjectPackage(store.packageDir, false)
      message.success('素材已重新定位并保存')
    },
    [store.packageDir, handleOpenProjectPackage]
  )

  /** 统一的剪辑执行入口：捕获校验错误并提示用户。 */
  const runEdit = useCallback(
    (label: string, edit: (t: typeof timeline, d: number) => typeof timeline): boolean => {
      try {
        let changed = false
        store.applyEdit((current, fullSourceDuration) => {
          const next = edit(current, fullSourceDuration)
          changed = next !== current
          return next
        })
        return changed
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        message.warning(`${label}失败：${reason}`)
        return false
      }
    },
    [store, timeline]
  )

  const mainLocked = store.tracks.some(t => t.id === 'track-video-main' && t.locked)
  const isLocked = (id: string) => store.tracks.some(t => t.id === id && t.locked)

  // ---------------------------------------------------------------- 剪辑操作

  const splitAtPlayhead = useCallback(() => {
      if (mainLocked) return void message.warning('请先解锁主视频轨')
    if (!unifiedTimeline || outputDuration <= 0) return
    const newID = randomUUID()
    try {
      store.updateDocument(doc => splitUnifiedDocumentAt(doc, currentTime, newID, unifiedTimeline))
      setSelectedSegmentID(newID)
      message.success('已在播放头处分割')
    } catch (error) {
      message.warning(`分割失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [unifiedTimeline, outputDuration, currentTime, store])

  // 当删剪导致输出总时长变短时自动钳制播放头，避免闭包读到旧 outputDuration
  useEffect(() => {
    if (outputDuration > 0 && currentTime > outputDuration) {
      setCurrentTime(Math.max(outputDuration - 0.05, 0))
    }
  }, [outputDuration, currentTime])

  const deleteSelected = useCallback(() => {
      if (mainLocked) return void message.warning('请先解锁主视频轨')
    const id = selectedSegmentID ?? unifiedTimeline?.segmentAtOutputTime(currentTime)?.id ?? null
    if (!id || !unifiedTimeline) {
      message.info('请先在时间线上选中要删除的片段')
      return
    }
    try {
      store.updateDocument(doc => removeUnifiedDocumentSegment(doc, id, unifiedTimeline))
      setSelectedSegmentID(null)
      message.success('片段已删除，后续内容已自动前移')
    } catch (error) {
      message.warning(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [selectedSegmentID, unifiedTimeline, currentTime, store])

  const setRate = useCallback(
    (rate: number) => {
      if (mainLocked) return void message.warning('请先解锁主视频轨')
      const id = selectedSegmentID ?? unifiedTimeline?.segmentAtOutputTime(currentTime)?.id ?? null
      if (!id || !unifiedTimeline) {
        message.info('请先在时间线上选中片段')
        return
      }
      try {
        store.updateDocument(doc => setUnifiedDocumentSegmentRate(doc, id, rate, unifiedTimeline))
        message.success(`已设为 ${rate}× 播放`)
      } catch (error) {
        message.warning(`变速失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [selectedSegmentID, unifiedTimeline, currentTime, store]
  )

  const restoreJunction = useCallback(
    (previousID: string, nextID: string) => {
      if (mainLocked) return void message.warning('请先解锁主视频轨')
      const ok = runEdit('还原', (t, d) =>
        Editing.restorePrimaryGap(t, previousID, nextID, randomUUID(), d)
      )
      if (ok) message.success('已还原被删掉的素材')
      else message.info('这里没有可还原的素材')
    },
    [runEdit]
  )

  // 裁切预览：只更新本地播放头，不动 store
  const handleTrimPreview = useCallback(
    (segmentID: string, edge: 'left' | 'right', outputTime: number) => {
      trimPreviewRef.current = { segmentID, edge, time: outputTime }
      setCurrentTime(outputTime)
    },
    []
  )

  const handleTrimCommit = useCallback(
    (segmentID: string, edge: 'left' | 'right') => {
      if (mainLocked) return void message.warning('请先解锁主视频轨')
      const preview = trimPreviewRef.current
      trimPreviewRef.current = null
      if (!preview || preview.segmentID !== segmentID || !unifiedTimeline) return
      const target = preview.time
      try {
        store.updateDocument(doc => trimUnifiedDocumentSegment(doc, segmentID, edge, target, unifiedTimeline))
      } catch (error) {
        message.warning(`裁切失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [unifiedTimeline, store]
  )

  // ---------------------------------------------------------------- 导入 / 录制

  const handleImport = useCallback(async () => {
    const r = await window.dogsc.importMedia()
    if (!r.ok) {
      if (!r.canceled) message.error(`导入失败：${r.error ?? '未知错误'}`)
      return
    }
    const adopted = await window.dogsc.adoptMedia(r.path!)
    const finalPath = adopted.ok && adopted.path ? adopted.path : r.path!
    store.openAsset({
      id: `imp-${Date.now()}`,
      path: finalPath,
      name: r.name ?? '导入视频',
      duration: r.duration ?? 0,
      width: r.width ?? 0,
      height: r.height ?? 0,
      fps: r.fps ?? 0,
      size: r.size ?? 0,
      origin: 'import',
      createdAt: Date.now(),
      thumbnails: r.thumbnails ?? [],
    })
    message.success('已导入')
  }, [store])

  const handleAssetReady = useCallback(
    (a: Parameters<typeof store.openAsset>[0]) => {
      store.openAsset(a)
    },
    [store]
  )

  /** A1–A11 / B1 / D10：完整多轨录制包载入编辑器（屏幕 + 摄像头 + 系统声 + 麦克风 + 光标轨迹 + 标记） */
  const handleRecordingReady = useCallback(
    (bundle: CapturedRecordingBundle) => {
      const baseDoc = createProjectDocumentState({ asset: bundle.primaryAsset })
      const mediaPool: ProjectMediaItem[] = [...baseDoc.mediaPool]
      const tracks: TimelineTrackDefinition[] = baseDoc.tracks.map(t => ({ ...t, clips: [...t.clips] }))
      const dur = Math.max(bundle.primaryAsset.duration || 0, 0.1)

      const initialPipOverlays: PipOverlayConfig[] = []
      if (bundle.cameraAsset) {
        const camItem = mediaAssetToProjectMediaItem(bundle.cameraAsset, false)
        mediaPool.push(camItem)
        const camDur = Math.max(bundle.cameraAsset.duration || dur, 0.1)
        const pipTrack = tracks.find(t => t.id === 'track-pip')
        if (pipTrack) {
          pipTrack.clips.push({
            id: `clip-cam-${Date.now()}`,
            mediaId: camItem.id,
            label: bundle.cameraAsset.name || '摄像头画面',
            outputStart: 0,
            outputDuration: camDur,
            sourceStart: 0,
            sourceDuration: camDur,
            playbackRate: 1,
            payload: { role: 'camera' },
          })
        }
        // R08：同录摄像头自动连通到画中画叠加层，加载后立即在预览与导出可见且可编辑
        initialPipOverlays.push({
          ...DEFAULT_PIP_CONFIG,
          id: `pip-cam-${Date.now()}`,
          mediaId: camItem.id,
          label: bundle.cameraAsset.name || '摄像头画面',
          isCamera: true,
          enabled: true,
          startTime: 0,
          endTime: camDur,
        })
      }

      if (bundle.systemAudioPath) {
        const sysId = `media-sys-audio-${Date.now()}`
        mediaPool.push({
          id: sysId,
          kind: 'audio',
          name: '系统声音',
          sourcePath: bundle.systemAudioPath,
          duration: dur,
          width: 0,
          height: 0,
          fps: 0,
          size: 0,
          hasAudio: true,
          origin: 'recording',
          createdAt: Date.now(),
        })
        tracks.push({
          id: 'track-audio-system',
          kind: 'audio',
          name: '系统声音轨',
          zIndex: 6,
          locked: false,
          disabled: false,
          muted: false,
          solo: false,
          volume: 1,
          clips: [
            {
              id: `clip-sys-${Date.now()}`,
              mediaId: sysId,
              label: '系统声音',
              outputStart: 0,
              outputDuration: dur,
              sourceStart: 0,
              sourceDuration: dur,
              playbackRate: 1,
              volume: 1,
              muted: false,
              payload: { role: 'systemAudio' },
            },
          ],
        })
      }

      if (bundle.micAudioPath) {
        const micId = `media-mic-audio-${Date.now()}`
        mediaPool.push({
          id: micId,
          kind: 'audio',
          name: '麦克风人声',
          sourcePath: bundle.micAudioPath,
          duration: dur,
          width: 0,
          height: 0,
          fps: 0,
          size: 0,
          hasAudio: true,
          origin: 'recording',
          createdAt: Date.now(),
        })
        tracks.push({
          id: 'track-audio-mic',
          kind: 'audio',
          name: '麦克风轨',
          zIndex: 7,
          locked: false,
          disabled: false,
          muted: false,
          solo: false,
          volume: 1,
          clips: [
            {
              id: `clip-mic-${Date.now()}`,
              mediaId: micId,
              label: '麦克风人声',
              outputStart: 0,
              outputDuration: dur,
              sourceStart: 0,
              sourceDuration: dur,
              playbackRate: 1,
              volume: 1,
              muted: false,
              payload: { role: 'micAudio' },
            },
          ],
        })
      }

      const markerLabels: Record<string, string> = {}
      const recordingMarkers = (bundle.markers ?? []).map((m, idx) => {
        const rm = makeRecordingMarker({ id: m.id, sourceTime: m.time, number: idx + 1 })
        markerLabels[rm.id] = m.label || `标记 #${idx + 1}`
        return rm
      })

      const doc = {
        ...baseDoc,
        mediaPool,
        tracks,
        recorderProject: {
          ...baseDoc.recorderProject,
          recordingMarkers,
        },
        extensions: {
          ...baseDoc.extensions,
          pointerEvents: bundle.pointerEvents ?? [],
          markerLabels,
          avSyncOffsets: { ...DEFAULT_AV_SYNC_OFFSETS },
          lastEncoderUsed: bundle.encoderUsed ?? '',
          ...(initialPipOverlays.length > 0 ? { pipOverlays: initialPipOverlays } : {}),
        },
      }
      store.loadDocument(doc, {
        packageDir: null,
        thumbnailsByMediaId: { [bundle.primaryAsset.id]: bundle.primaryAsset.thumbnails ?? [] },
      })
      if (bundle.fallbackNotice) message.warning(bundle.fallbackNotice, 5)
      if (bundle.recoveryBoundaryNote) message.info(bundle.recoveryBoundaryNote, 5)
    },
    [store]
  )

  /** A3：更新任意轨道状态（独奏/静音/音量/锁定/禁用） */
  const handleUpdateTrack = useCallback(
    (trackId: string, patch: Partial<TimelineTrackDefinition>) => {
      store.updateDocument(doc => ({
        ...doc,
        tracks: doc.tracks.map(t => (t.id === trackId ? { ...t, ...patch } : t)),
      }))
    },
    [store]
  )

  /** D10：读取与修改多源音画同步校准偏移（毫秒） */
  const avSyncOffsets = useMemo<AvSyncCalibrationOffsets>(() => {
    const raw = store.doc.extensions?.avSyncOffsets as Partial<AvSyncCalibrationOffsets> | undefined
    return {
      cameraOffsetMs: typeof raw?.cameraOffsetMs === 'number' ? raw.cameraOffsetMs : 0,
      microphoneOffsetMs: typeof raw?.microphoneOffsetMs === 'number' ? raw.microphoneOffsetMs : 0,
      systemAudioOffsetMs: typeof raw?.systemAudioOffsetMs === 'number' ? raw.systemAudioOffsetMs : 0,
    }
  }, [store.doc.extensions])

  const handleAvSyncOffsetsChange = useCallback(
    (next: AvSyncCalibrationOffsets) => {
      store.updateDocument(doc => ({
        ...doc,
        extensions: { ...doc.extensions, avSyncOffsets: next },
      }))
    },
    [store]
  )

  /** B2–B10：派生与修改智能运镜配置、录制光标事件和手动运镜关键帧（均纳入撤销/重做与工程持久化） */
  const pointerEvents = useMemo<CapturedPointerEvent[]>(() => {
    const raw = store.doc.extensions?.pointerEvents
    return Array.isArray(raw) ? (raw as CapturedPointerEvent[]) : []
  }, [store.doc.extensions])

  const smartMotion = useMemo<SmartMotionConfig>(
    () =>
      sanitizeSmartMotionConfig(
        store.doc.extensions?.smartMotion as Partial<SmartMotionConfig> | undefined
      ),
    [store.doc.extensions]
  )

  const manualZoomClips = useMemo<ZoomAnimationClip[]>(
    () =>
      (store.doc.recorderProject.timeline.zoomClips ?? []).filter(
        c => c.origin === 'manual'
      ),
    [store.doc.recorderProject.timeline.zoomClips]
  )

  const handleSmartMotionChange = useCallback(
    (next: SmartMotionConfig) => {
      const clean = sanitizeSmartMotionConfig(next)
      store.updateDocument(doc => ({
        ...doc,
        extensions: { ...doc.extensions, smartMotion: clean },
      }))
    },
    [store]
  )

  const handleManualZoomClipsChange = useCallback(
    (next: ZoomAnimationClip[]) => {
      store.updateDocument(doc => ({
        ...doc,
        recorderProject: {
          ...doc.recorderProject,
          timeline: {
            ...doc.recorderProject.timeline,
            zoomClips: next.map(c => ({ ...c, origin: 'manual' as const })),
          },
        },
      }))
    },
    [store]
  )

  /** Stage 5（C5–C10 / C12）：派生与修改高级视觉特效配置（纳入撤销重做与工程持久化） */
  const visualEffects = useMemo<VisualEffectsConfig>(
    () =>
      sanitizeVisualEffectsConfig(
        store.doc.extensions?.visualEffects as Partial<VisualEffectsConfig> | undefined
      ),
    [store.doc.extensions]
  )

  const handleVisualEffectsChange = useCallback(
    (next: VisualEffectsConfig) => {
      if (isLocked('track-effect')) return void message.warning('请先解锁特效轨')
      const clean = sanitizeVisualEffectsConfig(next)
      store.updateDocument(doc => ({
        ...doc,
        extensions: { ...doc.extensions, visualEffects: clean },
      }))
    },
    [store]
  )

  /** Stage 6：多视频合轨、多轨操作、定格帧、画中画/人像美化、特效复制粘贴与变速曲线 */
  const freezes = useMemo<FreezeFrameItem[]>(() => {
    const raw = store.doc.extensions?.freezes
    return Array.isArray(raw) ? (raw as FreezeFrameItem[]) : []
  }, [store.doc.extensions])

  const pipOverlays = useMemo<PipOverlayConfig[]>(() => {
    const rawPips = sanitizePipOverlays(store.doc.extensions?.pipOverlays)
    const pipTrack = store.tracks.find(t => t.id === 'track-pip' || t.kind === 'pip')
    const camClips = pipTrack?.clips?.filter(c => c.mediaId && c.payload?.role === 'camera') ?? []
    const camMediaIds = new Set(camClips.map(c => c.mediaId!))
    const merged: PipOverlayConfig[] = rawPips.map(p => ({
      ...p,
      isCamera: p.isCamera ?? camMediaIds.has(p.mediaId),
      enabled: pipTrack?.disabled ? false : p.enabled,
    }))
    // R08：兼容旧工程或外部加载的 track-pip 摄像头片段，自动补齐可编辑画中画叠加层
    for (const clip of Array.isArray(store.doc.extensions.pipOverlays) ? [] : camClips) {
      if (!merged.some(p => p.mediaId === clip.mediaId)) {
        merged.push({
          ...DEFAULT_PIP_CONFIG,
          id: `pip-cam-${clip.id}`,
          mediaId: clip.mediaId!,
          label: clip.label || '摄像头画面',
          isCamera: true,
          enabled: !pipTrack?.disabled,
          startTime: Math.max(0, clip.outputStart),
          endTime: clip.outputStart + clip.outputDuration,
        })
      }
    }
    return merged
  }, [store.doc.extensions, store.tracks, outputDuration])

  const updatePipOverlays = useCallback((next: PipOverlayConfig[]) => {
    if (isLocked('track-pip')) return void message.warning('请先解锁画中画轨')
    store.updateDocument(doc => ({
      ...doc,
      tracks: doc.tracks.map(t => t.kind !== 'pip' ? t : {
        ...t, clips: t.clips.flatMap(c => {
          if (c.payload?.role !== 'camera') return [c]
          const overlay = next.find(p => p.mediaId === c.mediaId)
          return overlay ? [{ ...c, outputStart: overlay.startTime, outputDuration: overlay.endTime - overlay.startTime }] : []
        }),
      }),
      extensions: { ...doc.extensions, pipOverlays: next },
    }))
  }, [store])

  const segmentEffects = useMemo<SegmentEffectsMap>(() => {
    const raw = store.doc.extensions?.segmentEffects
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as SegmentEffectsMap) : {}
  }, [store.doc.extensions])

  const effectiveSubtitles = useMemo(
    () =>
      resolveSubtitlesForOutput(visibleSubtitles, unifiedTimeline, {
        fallbackDuration: outputDuration || sourceDuration,
      }),
    [visibleSubtitles, unifiedTimeline, outputDuration, sourceDuration]
  )

  const speedCurve = useMemo<SpeedCurveConfig>(() => {
    const raw = store.doc.extensions?.speedCurve as Partial<SpeedCurveConfig> | undefined
    if (!raw || typeof raw !== 'object') return { enabled: false, points: [] }
    return {
      enabled: Boolean(raw.enabled),
      points: Array.isArray(raw.points) ? raw.points : [],
    }
  }, [store.doc.extensions])

  const multiSourceSegments = useMemo(() => {
    const seq = store.doc.recorderProject.timeline.sourceSequence
    const rawSegs =
      seq.kind === 'edited'
        ? seq.segments
        : asset && asset.duration > 0
          ? [{ id: 'full-recording', sourceStart: 0, sourceDuration: asset.duration, playbackRate: 1 }]
          : []
    return resolveMultiSourceSegments(
      rawSegs,
      store.doc.primaryMediaId,
      store.doc.primaryClipSources,
      store.doc.mediaPool
    )
  }, [store.doc, asset])

  const hasMultiSource = useMemo(
    () => new Set(multiSourceSegments.map(s => s.mediaPath)).size > 1,
    [multiSourceSegments]
  )

  const handleAppendVideoByPath = useCallback(
    async (filePath: string, name?: string) => {
      const desc = await window.dogsc.describeMedia(filePath)
      if (!desc.ok || !desc.path || !desc.duration) {
        message.error(`无法追加视频：${desc.error ?? '读取媒体信息失败'}`)
        return false
      }
      const hasAudioProbe = await window.dogsc
        .extractWaveformPeaks(desc.path, 16)
        .then(r => r.hasAudio)
        .catch(() => true)
      const mediaItem: ProjectMediaItem = {
        id: `m-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        kind: 'video',
        name: name?.trim() || desc.name || '拼接视频',
        sourcePath: desc.path,
        duration: desc.duration,
        width: desc.width ?? 1920,
        height: desc.height ?? 1080,
        fps: desc.fps ?? 30,
        size: desc.size ?? 0,
        hasAudio: hasAudioProbe,
        origin: 'import',
        createdAt: Date.now(),
      }
      if (!store.doc.primaryMediaId) {
        store.openAsset({
          id: mediaItem.id,
          path: mediaItem.sourcePath,
          name: mediaItem.name,
          duration: mediaItem.duration,
          width: mediaItem.width,
          height: mediaItem.height,
          fps: mediaItem.fps,
          size: mediaItem.size,
          origin: 'import',
          createdAt: mediaItem.createdAt,
          thumbnails: desc.thumbnails ?? [],
        })
        return true
      }
      store.updateDocument(doc => appendMediaAsSegment(doc, mediaItem))
      message.success(`已追加视频片段：${mediaItem.name}`)
      return true
    },
    [store]
  )

  const handleAppendVideoDialog = useCallback(async () => {
    const r = await window.dogsc.importMedia()
    if (!r.ok || !r.path) return
    await handleAppendVideoByPath(r.path, r.name)
  }, [handleAppendVideoByPath])

  const handleAddPipByPath = useCallback(
    async (filePath: string, name?: string) => {
      const desc = await window.dogsc.describeMedia(filePath)
      const isImg = /\.(png|jpe?g|webp|bmp)$/i.test(filePath)
      const mediaId = `pip-media-${Date.now()}`
      const item: ProjectMediaItem = {
        id: mediaId,
        kind: isImg ? 'image' : 'video',
        name: name?.trim() || desc.name || '画中画',
        sourcePath: desc.path || filePath,
        duration: desc.duration || Math.max(outputDuration, 3),
        width: desc.width || 640,
        height: desc.height || 360,
        fps: desc.fps || 30,
        size: desc.size || 0,
        hasAudio: false,
        origin: 'import',
        createdAt: Date.now(),
      }
      const nextPip: PipOverlayConfig = {
        ...DEFAULT_PIP_CONFIG,
        id: `pip-${Date.now()}`,
        mediaId,
        label: item.name,
        startTime: Number(currentTime.toFixed(2)),
        endTime: Number(Math.max(currentTime + 2, outputDuration || currentTime + 3).toFixed(2)),
      }
      store.updateDocument(doc => {
        const withPool = addMediaToPool(doc, item)
        const existingPips = sanitizePipOverlays(withPool.extensions?.pipOverlays)
        return {
          ...withPool,
          extensions: { ...withPool.extensions, pipOverlays: [...existingPips, nextPip] },
        }
      })
      message.success(`已添加画中画：${item.name}`)
      return nextPip
    },
    [store, currentTime, outputDuration]
  )

  const handleAddBgmByPath = useCallback(
    async (filePath: string, name?: string) => {
      const wf = await window.dogsc.extractWaveformPeaks(filePath, 32).catch(() => null)
      const dur = wf?.duration && wf.duration > 0 ? wf.duration : Math.max(outputDuration, 10)
      const mediaId = `bgm-${Date.now()}`
      const item: ProjectMediaItem = {
        id: mediaId,
        kind: 'audio',
        name: name?.trim() || filePath.split(/[\\/]/).pop() || '背景音乐',
        sourcePath: filePath,
        duration: dur,
        width: 0,
        height: 0,
        fps: 0,
        size: 0,
        hasAudio: true,
        origin: 'asset',
        createdAt: Date.now(),
      }
      store.updateDocument(doc => {
        const withPool = addMediaToPool(doc, item)
        const tracks = withPool.tracks.map(t =>
          t.id === 'track-bgm'
            ? {
                ...t,
                clips: [
                  ...t.clips,
                  {
                    id: `clip-bgm-${Date.now()}`,
                    mediaId,
                    label: item.name,
                    outputStart: 0,
                    outputDuration: Math.min(dur, Math.max(outputDuration, dur)),
                    sourceStart: 0,
                    sourceDuration: dur,
                    playbackRate: 1,
                    volume: 0.6,
                    muted: false,
                    payload: { role: 'bgm' },
                  },
                ],
              }
            : t
        )
        return { ...withPool, tracks }
      })
      message.success(`已添加到背景音乐轨：${item.name}`)
    },
    [store, outputDuration]
  )

  const handleInsertFreeze = useCallback(
    (holdDuration: number) => {
      if (mainLocked) return void message.warning('请先解锁主视频轨')
      if (!asset || !unifiedTimeline) return
      const resolved = unifiedTimeline.resolveVideoAt(currentTime)
      const srcT = resolved.sourceTime
      store.updateDocument(doc => {
        const existing = Array.isArray(doc.extensions?.freezes)
          ? (doc.extensions.freezes as FreezeFrameItem[])
          : []
        const res = insertFreezeFrame(existing, doc.tracks, {
          outputStart: currentTime,
          sourceTime: srcT,
          holdDuration,
          label: `定格 ${currentTime.toFixed(1)}s`,
        })
        // 附带媒体 ID 锚点，确保多源场景下定格到正确片段
        const enrichedFreezes = res.freezes.map(f =>
          Math.abs(f.outputStart - currentTime) < 1e-4 && !(f as { mediaId?: string }).mediaId
            ? ({ ...f, mediaId: resolved.mediaId } as FreezeFrameItem)
            : f
        )
        return {
          ...doc,
          tracks: res.tracks,
          extensions: { ...doc.extensions, freezes: enrichedFreezes },
        }
      })
      message.success(`已在 ${currentTime.toFixed(2)}s 插入 ${holdDuration.toFixed(1)}s 定格帧`)
    },
    [asset, unifiedTimeline, currentTime, store]
  )

  const handleSetSegmentEffectOverride = useCallback(
    (segmentId: string, patch: Partial<SegmentEffectOverride>) => {
      if (!segmentId) return
      store.updateDocument(doc => {
        const existing =
          doc.extensions?.segmentEffects && typeof doc.extensions.segmentEffects === 'object'
            ? (JSON.parse(JSON.stringify(doc.extensions.segmentEffects)) as SegmentEffectsMap)
            : {}
        const prev = existing[segmentId] ?? {}
        existing[segmentId] = {
          ...prev,
          ...(patch.canvasStyle !== undefined ? { canvasStyle: JSON.parse(JSON.stringify(patch.canvasStyle)) } : {}),
          ...(patch.screenMotion !== undefined ? { screenMotion: JSON.parse(JSON.stringify(patch.screenMotion)) } : {}),
          ...(patch.smartMotion !== undefined ? { smartMotion: JSON.parse(JSON.stringify(patch.smartMotion)) } : {}),
          ...(patch.visualEffects !== undefined ? { visualEffects: JSON.parse(JSON.stringify(patch.visualEffects)) } : {}),
          ...(patch.pipOverlays !== undefined ? { pipOverlays: JSON.parse(JSON.stringify(patch.pipOverlays)) } : {}),
        }
        return {
          ...doc,
          extensions: { ...doc.extensions, segmentEffects: existing },
        }
      })
    },
    [store]
  )

  const handleCopyEffects = useCallback(
    (groups: EffectCopyGroup[], explicitSourceSegId?: string) => {
      const srcSegId = explicitSourceSegId ?? selectedSegmentID ?? undefined
      const srcSeg = srcSegId && unifiedTimeline ? unifiedTimeline.segmentById(srcSegId) : null
      const resolvedSrc = resolveSegmentEffectsAt(
        {
          canvasStyle,
          screenMotion: motion,
          smartMotion,
          visualEffects,
          pipOverlays,
        },
        segmentEffects,
        srcSeg?.id
      )
      const srcWindow = srcSeg
        ? { start: srcSeg.outputStart, end: srcSeg.outputEnd }
        : { start: 0, end: Math.max(outputDuration || 1, 0.1) }
      const payload = copySelectedEffects(
        {
          canvasStyle: resolvedSrc.canvasStyle,
          screenMotion: resolvedSrc.screenMotion,
          smartMotion: resolvedSrc.smartMotion,
          visualEffects: resolvedSrc.visualEffects,
          pipOverlays: resolvedSrc.pipOverlays,
        },
        groups,
        srcSeg?.id ?? srcSegId,
        srcWindow
      )
      setCopiedEffects(payload)
      message.success(`已复制 ${groups.length} 组特效（深拷贝隔离）`)
      return payload
    },
    [canvasStyle, motion, smartMotion, visualEffects, pipOverlays, segmentEffects, selectedSegmentID, unifiedTimeline, outputDuration]
  )

  const handlePasteEffectsToSegments = useCallback(
    (groups: EffectCopyGroup[], targetSegmentIds: string[], overridePayload?: CopiedEffectsPayload) => {
      const payload = overridePayload ?? copiedEffects
      if (!payload) {
        message.warning('剪贴板里还没有已复制的特效')
        return false
      }
      if (!unifiedTimeline || targetSegmentIds.length === 0) {
        message.warning('请至少选择一个目标片段')
        return false
      }
      const targets = targetSegmentIds
        .map(id => unifiedTimeline.segmentById(id))
        .filter((s): s is NonNullable<typeof s> => Boolean(s))
        .map(s => ({ id: s.id, start: s.outputStart, end: s.outputEnd }))
      if (targets.length === 0) {
        message.warning('未找到有效的目标片段')
        return false
      }
      store.updateDocument(doc => {
        const existing =
          doc.extensions?.segmentEffects && typeof doc.extensions.segmentEffects === 'object'
            ? (doc.extensions.segmentEffects as SegmentEffectsMap)
            : {}
        const nextMap = pasteEffectsToTargetSegments(existing, payload, groups, targets)
        return {
          ...doc,
          extensions: { ...doc.extensions, segmentEffects: nextMap },
        }
      })
      message.success(`已将 ${groups.length} 组特效批量粘贴到 ${targets.length} 个片段（已时间校准，支持一步撤销）`)
      return true
    },
    [copiedEffects, unifiedTimeline, store]
  )

  const handlePasteEffects = useCallback(
    (groups: EffectCopyGroup[], overridePayload?: CopiedEffectsPayload) => {
      const payload = overridePayload ?? copiedEffects
      if (!payload) {
        message.warning('剪贴板里还没有已复制的特效')
        return false
      }
      store.updateDocument(doc => {
        const merged = applyCopiedEffects(
          {
            canvasStyle: doc.recorderProject.canvas,
            screenMotion: doc.screenMotion,
            smartMotion: doc.extensions?.smartMotion,
            visualEffects: doc.extensions?.visualEffects,
            pipOverlays: doc.extensions?.pipOverlays,
          },
          payload,
          groups
        )
        return {
          ...doc,
          recorderProject: {
            ...doc.recorderProject,
            canvas: (merged.canvasStyle as CanvasStyle) ?? doc.recorderProject.canvas,
          },
          screenMotion: (merged.screenMotion as ScreenMotionState) ?? doc.screenMotion,
          extensions: {
            ...doc.extensions,
            ...(merged.smartMotion !== undefined ? { smartMotion: merged.smartMotion } : {}),
            ...(merged.visualEffects !== undefined ? { visualEffects: merged.visualEffects } : {}),
            ...(merged.pipOverlays !== undefined ? { pipOverlays: merged.pipOverlays } : {}),
          },
        }
      })
      message.success(`已粘贴 ${groups.length} 组特效（支持 Ctrl+Z 一步撤销）`)
      return true
    },
    [copiedEffects, store]
  )

  /** A8：在当前播放头手动添加录制标记 */
  const handleAddEditorMarker = useCallback(() => {
    if (!asset || !unifiedTimeline) return
    const { sourceTime: srcTime, mediaId } = unifiedTimeline.resolveVideoAt(currentTime)
    store.updateDocument(doc => {
      const existing = doc.recorderProject.recordingMarkers ?? []
      const nextNum = existing.length + 1
      const marker = makeRecordingMarker({ sourceTime: srcTime, number: nextNum })
      const labels = {
        ...((doc.extensions?.markerLabels as Record<string, string> | undefined) ?? {}),
        [marker.id]: `标记 #${nextNum}`,
      }
      return {
        ...doc,
        recorderProject: {
          ...doc.recorderProject,
          recordingMarkers: [...existing, marker],
        },
        extensions: { ...doc.extensions, markerLabels: labels,
          markerMedia: { ...(doc.extensions.markerMedia as Record<string, string> ?? {}), [marker.id]: mediaId } },
      }
    })
    message.success(`已在 ${formatTimecode(currentTime)} 添加标记`)
  }, [asset, unifiedTimeline, currentTime, store])

  const markerTime = (marker: { id: string; sourceTime: number }) => {
    const mid = (store.doc.extensions.markerMedia as Record<string, string> | undefined)?.[marker.id] ?? store.doc.primaryMediaId
    const s = unifiedTimeline?.segments.find(seg => seg.mediaId === mid && marker.sourceTime >= seg.sourceStart && marker.sourceTime < seg.sourceStart + seg.sourceDuration)
    return s && unifiedTimeline ? unifiedTimeline.editedTimeToOutputTime(s.editedStart + (marker.sourceTime - s.sourceStart) / s.playbackRate) : null
  }

  /** Stage 7（E1–E7）：音频后处理配置、背景音乐导入、原音轨分离与重关联 */
  const audioProcessing = store.doc.audioProcessing
  const isPrimaryAudioDetached = Boolean(
    store.doc.primaryMediaId &&
      audioProcessing.detachedAudioTrackIds.includes(store.doc.primaryMediaId)
  )

  const handleAudioProcessingChange = useCallback(
    (next: SerializedAudioProcessingConfig) => {
      store.updateDocument(doc => ({ ...doc, audioProcessing: next }))
    },
    [store]
  )

  const handlePickBgmDialog = useCallback(async () => {
    const picked = await window.dogsc.pickBgmAudioFile()
    if (!picked.ok || !picked.path) return
    await handleAddBgmByPath(picked.path, picked.name)
  }, [handleAddBgmByPath])

  const handleDetachPrimaryAudio = useCallback(async () => {
    if (!asset?.path || !store.doc.primaryMediaId) return
    const res = await window.dogsc.extractAudioTrack(asset.path)
    if (!res.ok || !res.path) {
      message.warning(`无法分离原音轨：${res.error ?? '源视频不含音频流'}`)
      return false
    }
    const dur = res.duration && res.duration > 0 ? res.duration : asset.duration
    const mediaId = `detached-audio-${Date.now()}`
    const audioItem: ProjectMediaItem = {
      id: mediaId,
      kind: 'audio',
      name: `分离音轨 · ${asset.name}`,
      sourcePath: res.path,
      duration: dur,
      width: 0,
      height: 0,
      fps: 0,
      size: 0,
      hasAudio: true,
      origin: 'generated',
      createdAt: Date.now(),
    }
    store.updateDocument(doc => {
      const withPool = addMediaToPool(doc, audioItem)
      const detachedIds = doc.primaryMediaId
        ? Array.from(new Set([...doc.audioProcessing.detachedAudioTrackIds, doc.primaryMediaId]))
        : doc.audioProcessing.detachedAudioTrackIds
      const existingTrack = withPool.tracks.find(t => t.id === 'track-audio-detached')
      const newClip = {
        id: `clip-detached-${Date.now()}`,
        mediaId,
        label: audioItem.name,
        outputStart: 0,
        outputDuration: dur,
        sourceStart: 0,
        sourceDuration: dur,
        playbackRate: 1,
        volume: 1,
        muted: false,
        payload: { role: 'detached' },
      }
      const nextTracks = existingTrack
        ? withPool.tracks.map(t => (t.id === 'track-audio-detached' ? { ...t, clips: [newClip] } : t))
        : [
            ...withPool.tracks,
            {
              id: 'track-audio-detached',
              kind: 'audio' as const,
              name: '已分离原音轨',
              zIndex: 8,
              locked: false,
              disabled: false,
              muted: false,
              solo: false,
              volume: 1,
              clips: [newClip],
            },
          ]
      return {
        ...withPool,
        tracks: nextTracks,
        audioProcessing: { ...withPool.audioProcessing, detachedAudioTrackIds: detachedIds },
      }
    })
    message.success('原音轨已分离至独立轨道（主视频原音已静默防重复混音，可 Ctrl+Z 撤销）')
    return true
  }, [asset, store])

  const handleRelinkPrimaryAudio = useCallback(() => {
    store.updateDocument(doc => ({
      ...doc,
      tracks: doc.tracks.filter(t => t.id !== 'track-audio-detached'),
      audioProcessing: {
        ...doc.audioProcessing,
        detachedAudioTrackIds: doc.audioProcessing.detachedAudioTrackIds.filter(
          id => id !== doc.primaryMediaId
        ),
      },
    }))
    message.success('已重新关联主视频原音轨')
  }, [store])

  const handleUpdateAudioClip = useCallback(
    (trackId: string, clipId: string, patch: { outputStart?: number; sourceStart?: number; outputDuration?: number }) => {
      store.updateDocument(doc => ({
        ...doc,
        tracks: doc.tracks.map(t =>
          t.id === trackId
            ? { ...t, clips: t.clips.map(c => (c.id === clipId ? { ...c, ...patch } : c)) }
            : t
        ),
      }))
    },
    [store]
  )

  const buildAudioProcessingSpec = useCallback((): AudioProcessingSpec => {
    const p = store.doc.audioProcessing
    const anyAudioSolo = store.tracks.some(
      t => (t.kind === 'audio' || t.kind === 'bgm') && !t.disabled && t.clips.length > 0 && t.solo
    )
    const primaryVideoTrack = store.tracks.find(t => t.id === 'track-video-main')
    const primarySilencedBySolo = anyAudioSolo && !primaryVideoTrack?.solo
    return {
      denoiseEnabled: p.denoiseEnabled,
      denoiseStrength: p.denoiseStrength,
      voiceEnhanceEnabled: p.voiceEnhanceEnabled,
      voiceEnhanceStrength: p.voiceEnhanceStrength,
      loudnessNormalizeEnabled: p.loudnessNormalizeEnabled,
      targetLufs: p.targetLufs,
      duckingEnabled: p.duckingEnabled,
      duckingAmountDb: p.duckingAmountDb,
      duckingReleaseMs: p.duckingReleaseMs,
      fadeInSeconds: p.fadeInSeconds,
      fadeOutSeconds: p.fadeOutSeconds,
      mutePrimarySourceAudio:
        isPrimaryAudioDetached || primarySilencedBySolo || Boolean(primaryVideoTrack?.muted),
    }
  }, [store.doc.audioProcessing, store.tracks, isPrimaryAudioDetached])

  /** 构造要混入导出与预览监听的独立音频轨清单（结合 A3 独奏/静音/音量 + D10 音画偏移 + R06/E4/E5/E7 角色与位置） */
  const buildExtraAudioTracks = useCallback((): ExtraAudioTrackSpec[] => {
    const audioTracks = store.tracks.filter(
      t => (t.kind === 'audio' || t.kind === 'bgm') && !t.disabled && t.clips.length > 0
    )
    if (audioTracks.length === 0) return []
    const anySolo = audioTracks.some(t => t.solo)
    const mediaById = new Map(store.mediaPool.map(m => [m.id, m]))
    const result: ExtraAudioTrackSpec[] = []
    for (const tr of audioTracks) {
      const silencedBySolo = anySolo && !tr.solo
      for (const clip of tr.clips) {
        if (!clip.mediaId) continue
        const media = mediaById.get(clip.mediaId)
        if (!media || media.missing || !media.sourcePath) continue
        const rawRole = String(clip.payload?.role ?? '')
        const role: ExtraAudioTrackSpec['role'] =
          tr.kind === 'bgm' || rawRole === 'bgm'
            ? 'bgm'
            : tr.id === 'track-audio-detached' || rawRole === 'detached'
              ? 'detached'
              : rawRole === 'voiceover'
                ? 'voiceover'
                : tr.id === 'track-audio-system' || rawRole === 'systemAudio'
                  ? 'systemAudio'
                  : tr.id === 'track-audio-mic' || rawRole === 'micAudio'
                    ? 'micAudio'
                    : rawRole === 'cameraAudio'
                      ? 'cameraAudio'
                      : undefined
        const offsetMs =
          role === 'systemAudio'
            ? avSyncOffsets.systemAudioOffsetMs
            : role === 'micAudio'
              ? avSyncOffsets.microphoneOffsetMs
              : role === 'cameraAudio'
                ? avSyncOffsets.cameraOffsetMs
                : 0
        const hasExplicitIndependentTiming =
          role === 'bgm' ||
          role === 'detached' ||
          role === 'voiceover' ||
          (Number.isFinite(clip.outputStart) && clip.outputStart > 0.0001) ||
          (Number.isFinite(clip.sourceStart) && clip.sourceStart > 0.0001)
        result.push({
          path: media.sourcePath,
          volume: Math.max(0, tr.volume * (clip.volume ?? 1)),
          muted: tr.muted || Boolean(clip.muted) || silencedBySolo,
          offsetMs,
          role,
          ...(hasExplicitIndependentTiming
            ? {
                outputStart: clip.outputStart,
                sourceStart: clip.sourceStart,
                outputDuration: clip.outputDuration,
              }
            : {}),
        })
      }
    }
    return result
  }, [store.tracks, store.mediaPool, avSyncOffsets])

  const liveExtraAudioTracks = useMemo(() => buildExtraAudioTracks(), [buildExtraAudioTracks])
  const liveAudioProcessingSpec = useMemo(() => buildAudioProcessingSpec(), [buildAudioProcessingSpec])

  /** R01：汇总当前活跃工程全部受保护媒体路径并实时同步给主进程防覆盖守卫。 */
  const currentProtectedPaths = useMemo(
    () =>
      collectProtectedPathsFromState({
        primaryPath: asset?.path,
        mediaPool: store.mediaPool,
        multiSourceSegments,
        extraAudioTracks: buildExtraAudioTracks(),
        canvasStyle,
      }),
    [asset?.path, store.mediaPool, multiSourceSegments, buildExtraAudioTracks, canvasStyle]
  )

  useEffect(() => {
    if (typeof window.dogsc?.syncProtectedPaths === 'function') {
      void window.dogsc.syncProtectedPaths(currentProtectedPaths).catch(() => undefined)
    }
  }, [currentProtectedPaths])

  /** R02 + R04：冻结当前工程完整导出快照（基于 UnifiedOutputTimeline 统一多源/定格/曲线）。 */
  const captureExportSnapshot = useCallback((): ExportProjectSnapshot | null => {
    if (!asset || !unifiedTimeline || unifiedTimeline.segments.length === 0) return null
    const extraAudioTracks = buildExtraAudioTracks()
    const audioProcessingSpec = buildAudioProcessingSpec()
    const protectedPaths = collectProtectedPathsFromState({
      primaryPath: asset.path,
      mediaPool: store.mediaPool,
      multiSourceSegments,
      extraAudioTracks,
      canvasStyle,
    })
    const snapshot: ExportProjectSnapshot = {
      projectId: store.doc.id,
      projectTitle: project.title || asset.name || '未命名工程',
      projectVersion: projectVersionRef.current,
      capturedAt: Date.now(),
      asset: {
        path: asset.path,
        name: asset.name,
        width: asset.width,
        height: asset.height,
        duration: asset.duration,
        fps: asset.fps,
      },
      primaryMediaId: store.doc.primaryMediaId,
      primaryClipSources: store.doc.primaryClipSources,
      sourceDuration,
      outputDuration: unifiedTimeline.outputDuration,
      timelineSegments: unifiedTimeline.segments.map(s => ({
        id: s.id,
        sourceStart: s.sourceStart,
        sourceDuration: s.sourceDuration,
        playbackRate: s.playbackRate,
      })),
      canvasStyle,
      opening,
      screenMotion: motion,
      cursorStyle,
      pointerEvents,
      smartMotion,
      manualZoomClips,
      visualEffects,
      multiSourceSegments,
      hasMultiSource,
      freezes,
      pipOverlays,
      mediaPool: store.mediaPool,
      speedCurve,
      subtitles: visibleSubtitles,
      subtitleStyle,
      volume,
      defaultOutput: { ...output, volume },
      extraAudioTracks,
      audioProcessing: audioProcessingSpec,
      cameraOffsetMs: avSyncOffsets.cameraOffsetMs,
      segmentEffects,
      protectedPaths,
    }
    return cloneExportProjectSnapshot(snapshot)
  }, [
    asset,
    unifiedTimeline,
    store.doc.id,
    store.doc.primaryMediaId,
    store.doc.primaryClipSources,
    project.title,
    sourceDuration,
    canvasStyle,
    opening,
    motion,
    cursorStyle,
    pointerEvents,
    smartMotion,
    manualZoomClips,
    visualEffects,
    multiSourceSegments,
    hasMultiSource,
    freezes,
    pipOverlays,
    store.mediaPool,
    speedCurve,
    visibleSubtitles,
    subtitleStyle,
    volume,
    output,
    avSyncOffsets.cameraOffsetMs,
    segmentEffects,
    buildExtraAudioTracks,
    buildAudioProcessingSpec,
  ])

  const openRecent = useCallback(async () => {
    const list = await window.dogsc.listRecordings()
    setRecent(list)
    setRecentOpen(true)
  }, [])

  const pickRecent = useCallback(
    async (p: string) => {
      setRecentOpen(false)
      const desc = await window.dogsc.describeMedia(p)
      if (!desc.ok || !desc.path) {
        message.error(`载入失败：${desc.error ?? '未知错误'}`)
        return
      }
      store.openAsset({
        id: `rec-${Date.now()}`,
        path: desc.path,
        name: desc.name ?? '录制',
        duration: desc.duration ?? 0,
        width: desc.width ?? 0,
        height: desc.height ?? 0,
        fps: desc.fps ?? 0,
        size: desc.size ?? 0,
        origin: 'recording',
        createdAt: Date.now(),
        thumbnails: desc.thumbnails ?? [],
      })
    },
    [store]
  )

  const togglePlay = useCallback(() => {
    if (!asset) return
    if (!playing && currentTime >= outputDuration) setCurrentTime(0)
    setPlaying(p => !p)
  }, [asset, playing, currentTime, outputDuration])

  const stopPlayback = useCallback(() => setPlaying(false), [])

  /** 背景媒体选择：图片 → systemImage，视频 → systemVideo（EditorBackgroundInspector 的媒体页签）。 */
  const pickBackgroundMedia = useCallback(async () => {
    const r = await window.dogsc.pickBackgroundMedia()
    if (!r.ok) {
      if (!r.canceled) message.error(`背景选择失败：${r.error ?? '未知错误'}`)
      return
    }
    setCanvasStyle(style =>
      makeCanvasStyle({
        ...style,
        backgroundSource:
          r.kind === 'image'
            ? { kind: 'systemImage', absolutePath: r.path! }
            : { kind: 'systemVideo', absolutePath: r.path! },
      })
    )
  }, [])

  /** H3：按当前输出时刻保存单帧高清 PNG（包含可见效果，自动排除编辑器手柄）。 */
  const handleExportSingleFrame = useCallback(async () => {
    if (!asset || !canvasPreviewRef.current) return
    try {
      const captured = await canvasPreviewRef.current.captureCurrentFrame(output.resolution)
      if (!captured) {
        message.warning('当前画面尚未准备就绪，请稍候重试')
        return
      }
      const res = await window.dogsc.saveSingleFramePng({
        pngDataUrl: captured.dataUrl,
        defaultName: `${project.title || 'DogSC'}_${currentTime.toFixed(2)}s.png`,
        protectedPaths: currentProtectedPaths,
      })
      if (res.canceled) return
      if (!res.ok) {
        message.error(`单帧导出失败：${res.error ?? '未知错误'}`)
        return
      }
      message.success(`单帧高清图片已导出（${captured.width}×${captured.height}）`)
    } catch (err) {
      message.error(`单帧导出失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }, [asset, output.resolution, project.title, currentTime])

  /** C1 / H1 / H2 / H4 / H7：导出成片（与批量导出共用同一份统一渲染计划与防覆盖守卫）。 */
  const runExport = useCallback(async (overrideOpts?: {
    outputPath?: string
    range?: ExportRangeSpec
    forceComposited?: boolean
    optionsOverride?: Partial<typeof output>
    simulateRenderFailure?: boolean
  }) => {
    const snapshot = captureExportSnapshot()
    if (!snapshot) return
    const mergedOutput = { ...snapshot.defaultOutput, ...(overrideOpts?.optionsOverride ?? {}) }
    const activeRange: ExportRangeSpec | undefined =
      overrideOpts?.range ??
      (rangeEnabled
        ? {
            start: Math.max(0, Math.min(rangeStart, snapshot.outputDuration)),
            end: Math.max(0, Math.min(rangeEnd || snapshot.outputDuration, snapshot.outputDuration)),
          }
        : undefined)

    if (activeRange && activeRange.end <= activeRange.start + 0.02) {
      message.warning('导出范围无效：结束时间必须大于开始时间')
      return
    }

    const useComposited = shouldUseCompositedExport(
      snapshot,
      mergedOutput.format,
      Boolean(overrideOpts?.forceComposited)
    )

    setSettingsOpen(false)
    setExportOpen(true)
    setExporting(true)
    setExportPct(0)
    setExportModeLabel(
      mergedOutput.format === 'gif'
        ? useComposited
          ? 'GIF 统一逐帧合成动图导出'
          : 'GIF 调色板动图导出'
        : useComposited
          ? '统一逐帧合成导出（所见即所得）'
          : 'FFmpeg 极速剪辑导出'
    )
    setExportResult(null)

    const abortController = new AbortController()
    exportAbortRef.current = abortController

    try {
      const r = await executeUnifiedExport({
        snapshot,
        outputPath: overrideOpts?.outputPath,
        range: activeRange,
        optionsOverride: overrideOpts?.optionsOverride,
        forceComposited: overrideOpts?.forceComposited,
        extraProtectedPaths: currentProtectedPaths,
        simulateRenderFailure: overrideOpts?.simulateRenderFailure,
        onProgress: pct => setExportPct(pct),
        signal: abortController.signal,
      })

      if (r.code === -2) {
        setExportOpen(false)
        message.info('导出已取消')
      } else if (r.code === 0) {
        setExportResult({ ok: true, output: r.output })
        message.success('导出完成')
      } else {
        setExportResult({ ok: false, error: r.stderr })
        message.error(`导出失败：${r.stderr.slice(0, 120)}`)
      }
      return r
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setExportResult({ ok: false, error: msg })
      message.error(`导出失败：${msg}`)
      return { code: -1, output: '', stderr: msg }
    } finally {
      exportAbortRef.current = null
      setExporting(false)
    }
  }, [
    captureExportSnapshot,
    currentProtectedPaths,
    rangeEnabled,
    rangeStart,
    rangeEnd,
  ])

  /**
   * 开发期调试钩子：把载入资产、运镜与剪辑操作暴露到 window，
   * 供自动化脚本驱动 UI（正常用户操作不会用到）。
   */
  useEffect(() => {
    interface DebugApi {
      loadAsset: (a: Parameters<typeof store.openAsset>[0]) => void
      loadRecordingBundle: (b: CapturedRecordingBundle) => void
      updateTrack: (trackId: string, patch: Partial<TimelineTrackDefinition>) => void
      setAvSyncOffsets: (next: AvSyncCalibrationOffsets) => void
      setPointerEvents: (events: CapturedPointerEvent[]) => void
      setSmartMotion: (cfg: Partial<SmartMotionConfig>) => void
      setManualZoomClips: (clips: ZoomAnimationClip[]) => void
      setVisualEffects: (next: VisualEffectsConfig) => void
      detectFont: (font: string) => ReturnType<typeof detectFontAvailability>
      appendVideoByPath: (filePath: string, name?: string) => Promise<boolean>
      reorderPrimarySegment: (fromIdx: number, toIdx: number) => void
      removePrimarySegment: (segId: string) => void
      addTrack: (kind: TimelineTrackDefinition['kind'], name: string) => void
      moveTrackClip: (trackId: string, clipId: string, outputStart: number) => void
      insertFreeze: (holdDuration: number) => void
      addPipByPath: (filePath: string, name?: string) => Promise<PipOverlayConfig>
      setPipOverlays: (next: PipOverlayConfig[]) => void
      setSpeedCurve: (next: SpeedCurveConfig) => void
      setRateExtended: (id: string, rate: number) => void
      copyEffects: (groups: EffectCopyGroup[], sourceSegId?: string) => CopiedEffectsPayload
      pasteEffects: (groups: EffectCopyGroup[], payload?: CopiedEffectsPayload) => boolean
      pasteEffectsToSegments: (groups: EffectCopyGroup[], targetSegIds: string[], payload?: CopiedEffectsPayload) => boolean
      setSegmentEffectOverride: (segmentId: string, patch: Partial<SegmentEffectOverride>) => void
      exportSrtContent: (range?: ExportRangeSpec) => string
      getPreviewAudioBusState: () => ReturnType<CanvasPreviewHandle['getAudioBusState']> | null
      setAudioProcessing: (patch: Partial<SerializedAudioProcessingConfig>) => void
      addBgmByPath: (filePath: string, name?: string) => Promise<void>
      detachPrimaryAudio: () => Promise<boolean>
      relinkPrimaryAudio: () => void
      updateAudioClip: (trackId: string, clipId: string, patch: { outputStart?: number; sourceStart?: number; outputDuration?: number }) => void
      setSubtitles: (next: typeof store.doc.subtitles) => void
      setSubtitleStyle: (next: SubtitleStyleConfig) => void
      addVoiceoverClip: (clip: { path: string; name: string; duration: number; startTime: number }) => void
      stageAiProposal: (proposal: AiEditProposal) => AiProposalPreviewResult
      acceptAiProposal: (proposal?: AiEditProposal, opts?: { simulateFailureAtCommandIndex?: number; aborted?: boolean }) => unknown
      rejectAiProposal: () => void
      setThemeMode: (mode: 'dark' | 'light') => void
      getThemeMode: () => 'dark' | 'light'
      exportWithOptions: (opts: { outputPath: string; range?: ExportRangeSpec; forceComposited?: boolean; optionsOverride?: Partial<typeof output>; simulateRenderFailure?: boolean }) => Promise<unknown>
      enqueueFailingBatchJob: (fileName: string, mode?: 'invalid' | 'renderFail') => boolean
      getBatchJobs: () => { id: string; fileName: string; projectId: string; projectTitle: string; status: string; outputPath?: string; error?: string }[]
      cancelActiveExport: () => Promise<void>
      undo: () => void
      redo: () => void
      evaluateSmartFrameAt: (t: number) => ReturnType<typeof evaluateSmartFrame>
      setMotion: (m: ScreenMotionState) => void
      setTab: (t: string) => void
      setCanvasStyle: (s: CanvasStyle) => void
      setCursorStyle: (s: CursorStyle) => void
      setOpening: (o: OpeningSequence) => void
      split: (t: number) => void
      remove: (id: string) => void
      setRate: (id: string, rate: number) => void
      trim: (id: string, edge: 'left' | 'right', t: number) => void
      seek: (t: number) => void
      saveProject: () => Promise<boolean>
      openProject: (dir: string, preferAutosave?: boolean) => Promise<void>
      captureFrame: (res?: '原始素材' | '1080p' | '1440p' | '4K') => Promise<{ dataUrl: string; width: number; height: number } | null>
      exportComposited: (opts: { outputPath: string; range?: ExportRangeSpec; forceComposited?: boolean }) => Promise<unknown>
      state: () => unknown
      timeline: () => unknown
      doc: () => unknown
    }
    const w = window as unknown as { __dogscDebug?: DebugApi }
    w.__dogscDebug = {
      loadAsset: a => store.openAsset(a),
      loadRecordingBundle: b => handleRecordingReady(b),
      updateTrack: (id, patch) => handleUpdateTrack(id, patch),
      setAvSyncOffsets: next => handleAvSyncOffsetsChange(next),
      setPointerEvents: events => {
        store.updateDocument(doc => ({
          ...doc,
          extensions: { ...doc.extensions, pointerEvents: events },
        }))
      },
      setSmartMotion: cfg => handleSmartMotionChange({ ...smartMotion, ...cfg }),
      setManualZoomClips: clips => handleManualZoomClipsChange(clips),
      setVisualEffects: next => handleVisualEffectsChange(next),
      detectFont: font => detectFontAvailability(font),
      appendVideoByPath: (p, n) => handleAppendVideoByPath(p, n),
      reorderPrimarySegment: (from, to) => store.updateDocument(doc => reorderPrimaryMediaSegments(doc, from, to)),
      removePrimarySegment: segId => store.updateDocument(doc => removePrimaryMediaSegmentById(doc, segId)),
      addTrack: (kind, name) =>
        store.updateDocument(doc =>
          addTrack(doc, { kind, name, zIndex: 50, locked: false, disabled: false, muted: false, solo: false, volume: 1 })
        ),
      moveTrackClip: (trackId, clipId, outputStart) =>
        store.updateDocument(doc => moveClipInTrack(doc, trackId, clipId, outputStart)),
      insertFreeze: hold => handleInsertFreeze(hold),
      addPipByPath: (p, n) => handleAddPipByPath(p, n),
      setPipOverlays: updatePipOverlays,
      setSpeedCurve: next =>
        store.updateDocument(doc => {
          const baseDur = unifiedTimeline?.editedDuration ?? Math.max(sourceDuration, 0.1)
          return {
            ...doc,
            extensions: {
              ...doc.extensions,
              speedCurve: { enabled: next.enabled, points: sanitizeSpeedCurve(next.points, Math.max(baseDur, 0.1)) },
            },
          }
        }),
      setRateExtended: (id, rate) => {
        if (!unifiedTimeline) return
        store.updateDocument(doc => setUnifiedDocumentSegmentRate(doc, id, rate, unifiedTimeline))
      },
      copyEffects: (groups, sourceSegId) => handleCopyEffects(groups, sourceSegId),
      pasteEffects: (groups, payload) => handlePasteEffects(groups, payload),
      pasteEffectsToSegments: (groups, targetIds, payload) => handlePasteEffectsToSegments(groups, targetIds, payload),
      setSegmentEffectOverride: (segId, patch) => handleSetSegmentEffectOverride(segId, patch),
      exportSrtContent: range =>
        formatSrt(subtitles, {
          displayMode: subtitleStyle.displayMode,
          unifiedTimeline,
          timelineMap: map,
          range: range ?? null,
          fallbackDuration: outputDuration || sourceDuration,
        }),
      getPreviewAudioBusState: () => canvasPreviewRef.current?.getAudioBusState() ?? null,
      setAudioProcessing: patch =>
        store.updateDocument(doc => ({
          ...doc,
          audioProcessing: { ...doc.audioProcessing, ...patch },
        })),
      addBgmByPath: (p, n) => handleAddBgmByPath(p, n),
      detachPrimaryAudio: () => handleDetachPrimaryAudio().then(Boolean),
      relinkPrimaryAudio: () => handleRelinkPrimaryAudio(),
      updateAudioClip: (tid, cid, patch) => handleUpdateAudioClip(tid, cid, patch),
      setSubtitles: next => handleSubtitlesChange(next),
      setSubtitleStyle: next => handleSubtitleStyleChange(next),
      addVoiceoverClip: clip => handleAddVoiceoverClip(clip),
      stageAiProposal: p => handleStageProposal(p),
      acceptAiProposal: (p, opts) => handleAcceptProposal(p, opts),
      rejectAiProposal: () => handleRejectProposal(),
      setThemeMode: m => handleThemeModeChange(m),
      getThemeMode: () => themeMode,
      exportWithOptions: opts => runExport(opts),
      enqueueFailingBatchJob: (fileName, mode = 'invalid') => {
        const snap = captureExportSnapshot()
        if (!snap) return false
        const cleanBase = fileName.replace(/\.(mp4|m4a|gif)$/i, '')
        const job: BatchExportJob = {
          id: `job_fail_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          label: `${cleanBase}.mp4 (MP4 · 原始素材)`,
          projectId: snap.projectId,
          projectTitle: snap.projectTitle,
          projectVersion: snap.projectVersion,
          effectTags: summarizeSnapshotEffects(snap),
          snapshot: snap,
          format: 'mp4',
          resolution: '原始素材',
          quality: 'high',
          bitrateMode: 'quality',
          fileName: `${cleanBase}.mp4`,
          status: 'queued',
          progress: 0,
          forceFailInvalidPath: mode === 'invalid',
          simulateRenderFailure: mode === 'renderFail',
        }
        setBatchJobs(prev => [...prev, job])
        return true
      },
      getBatchJobs: () =>
        batchJobs.map(j => ({
          id: j.id,
          fileName: j.fileName,
          projectId: j.projectId,
          projectTitle: j.projectTitle,
          status: j.status,
          outputPath: j.outputPath,
          error: j.error,
        })),
      cancelActiveExport: async () => {
        exportAbortRef.current?.abort()
        await window.dogsc.cancelTimelineExport()
      },
      undo: () => store.undo(),
      redo: () => store.redo(),
      evaluateSmartFrameAt: t =>
        evaluateSmartFrame({
          outputTime: t,
          timelineMap: map,
          sourceEvents: pointerEvents,
          config: smartMotion,
          manualZoomClips,
          cursorStyle,
        }),
      setMotion: m => setMotion(m),
      setTab: t => setTab(t),
      setCanvasStyle: s => setCanvasStyle(s),
      setCursorStyle: s => setCursorStyle(s),
      setOpening: o => setOpening(o),
      split: t => {
        if (!unifiedTimeline) return
        store.updateDocument(doc => splitUnifiedDocumentAt(doc, t, randomUUID(), unifiedTimeline))
      },
      remove: id => {
        if (!unifiedTimeline) return
        store.updateDocument(doc => removeUnifiedDocumentSegment(doc, id, unifiedTimeline))
      },
      setRate: (id, rate) => {
        if (!unifiedTimeline) return
        store.updateDocument(doc => setUnifiedDocumentSegmentRate(doc, id, rate, unifiedTimeline))
      },
      trim: (id, edge, t) => {
        if (!unifiedTimeline) return
        store.updateDocument(doc => trimUnifiedDocumentSegment(doc, id, edge, t, unifiedTimeline))
      },
      seek: t => setCurrentTime(t),
      saveProject: () => handleSaveProject(),
      openProject: (dir, preferAutosave) => handleOpenProjectPackage(dir, preferAutosave),
      captureFrame: res => canvasPreviewRef.current?.captureCurrentFrame(res ?? output.resolution) ?? Promise.resolve(null),
      exportComposited: opts => runExport(opts),
      state: () => ({
        currentTime,
        outputDuration,
        sourceDuration,
        playing,
        selectedSegmentID,
        packageDir: store.packageDir,
        dirty: store.dirty,
        saveStatus: store.saveStatus,
        missingMedia: store.missingMedia,
        canvasStyle,
        cursorStyle,
        opening,
        motion,
        volume,
        output,
        avSyncOffsets,
        smartMotion,
        manualZoomClips,
        visualEffects,
        audioProcessing,
        isPrimaryAudioDetached,
        freezes,
        pipOverlays,
        segmentEffects,
        effectiveSubtitles,
        pendingProposal,
        projectVersion: projectVersionRef.current,
        speedCurve,
        multiSourceSegments,
        multiSourceOutputDuration: unifiedTimeline?.outputDuration ?? (computeMultiSourceOutputDuration(store.doc) + totalFreezeDuration(freezes)),
        timelineError,
        waveformPeaksCount: waveformPeaks.length,
        waveformPeaksByMediaId,
        markers: store.doc.recorderProject.recordingMarkers ?? [],
        pointerEventCount: Array.isArray(store.doc.extensions?.pointerEvents)
          ? (store.doc.extensions.pointerEvents as CapturedPointerEvent[]).length
          : 0,
        tracks: store.tracks,
        segments:
          (unifiedTimeline?.segments.map(s => ({
            id: s.id,
            mediaId: s.mediaId,
            mediaPath: s.mediaPath,
            sourceStart: s.sourceStart,
            sourceDuration: s.sourceDuration,
            playbackRate: s.playbackRate,
            outputStart: s.outputStart,
            outputEnd: s.outputEnd,
          })) ??
            map?.segments.map(s => ({
              id: s.id,
              sourceStart: s.sourceStart,
              sourceDuration: s.sourceDuration,
              playbackRate: s.playbackRate,
              outputStart: s.outputStart,
              outputEnd: s.outputStart + s.sourceDuration / s.playbackRate,
            })) ??
            []),
      }),
      timeline: () => timeline,
      doc: () => store.doc,
    }
    return () => {
      delete w.__dogscDebug
    }
  })

  const handleSeek = useCallback((t: number) => {
    setCurrentTime(t)
  }, [])

  // G8 自定义快捷键：支持动态重绑定与输入框内自动屏蔽防误触
  useEffect(() => {
    const matchesCombo = (e: KeyboardEvent, combo: string): boolean => {
      if (!combo) return false
      const parts = combo.split('+').map(p => p.trim().toLowerCase())
      const wantCtrl = parts.includes('ctrl') || parts.includes('cmd') || parts.includes('commandorcontrol')
      const wantShift = parts.includes('shift')
      const wantAlt = parts.includes('alt')
      const keyCode = parts[parts.length - 1]
      if ((e.ctrlKey || e.metaKey) !== wantCtrl) return false
      if (e.shiftKey !== wantShift) return false
      if (e.altKey !== wantAlt) return false
      return e.code.toLowerCase() === keyCode || e.key.toLowerCase() === keyCode
    }
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const inField =
        !!target &&
        typeof target.closest === 'function' &&
        !!target.closest('input,textarea,[contenteditable="true"]')
      if (inField || home || document.querySelector('.ant-modal-wrap:not([style*="display: none"]), .ant-drawer-open')) return

      const ed = shortcuts.editor
      if (matchesCombo(e, ed.playPause)) {
        e.preventDefault()
        togglePlay()
        return
      }
      if (matchesCombo(e, ed.saveProject)) {
        e.preventDefault()
        void handleSaveProject()
        return
      }
      if (matchesCombo(e, ed.redo)) {
        e.preventDefault()
        store.redo()
        return
      }
      if (matchesCombo(e, ed.undo)) {
        e.preventDefault()
        store.undo()
        return
      }
      if (matchesCombo(e, ed.split)) {
        e.preventDefault()
        splitAtPlayhead()
        return
      }
      if (matchesCombo(e, ed.exportVideo)) {
        e.preventDefault()
        if (asset) setSettingsOpen(true)
        return
      }
      if (matchesCombo(e, ed.addMarker)) {
        e.preventDefault()
        if (asset) handleAddEditorMarker()
        return
      }
      if (matchesCombo(e, ed.deleteSegment) || e.key === 'Backspace') {
        e.preventDefault()
        deleteSelected()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [home, shortcuts, togglePlay, splitAtPlayhead, deleteSelected, handleSaveProject, handleAddEditorMarker, asset, store])

  const importMenu = {
    items: [
      { key: 'file', icon: <ImportOutlined />, label: '导入视频文件…' },
      { key: 'recent', icon: <FolderOpenOutlined />, label: '打开最近录制…' },
      { key: 'dir', icon: <FolderOpenOutlined />, label: '打开录制目录' },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === 'file') void handleImport()
      else if (key === 'recent') void openRecent()
      else void window.dogsc.openRecordings()
    },
  }

  const rateOptions = useMemo(
    () =>
      [0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8, 16, 32, 64, MAXIMUM_PLAYBACK_RATE].map(r => ({
        value: r,
        label: r < 1 ? `${r}× 慢放` : `${r}×`,
      })),
    []
  )

  const activeSegment = selectedSegmentID
    ? unifiedTimeline?.segmentById(selectedSegmentID) ?? map?.segmentByID(selectedSegmentID) ?? null
    : unifiedTimeline?.segmentAtOutputTime(currentTime) ?? map?.segmentAtOutputTime(currentTime) ?? null

  const isDark = themeMode === 'dark'
  const barBg = isDark ? '#191f27' : '#fff'
  const borderCol = isDark ? '#2d3540' : '#dfe4eb'
  // Moving to the studio pauses playback and keeps the current document in memory.
  const goHome = () => {
    setPlaying(false)
    if (store.dirty && (asset || store.mediaPool.length)) {
      Modal.confirm({title:'保存修改并返回首页？', content:'保存后，可以从最近工程继续剪辑。', okText:'保存并返回',cancelText:'继续剪辑',
        onOk: async () => { if (await handleSaveProject()) setHome(true) },
      })
      return
    }
    setHome(true)
  }
  const browseProject = async () => {
    const picked = await window.dogsc.pickProjectDirectory()
    if (picked.ok && picked.path) await handleOpenProjectPackage(picked.path)
  }
  useEffect(() => { document.body.dataset.theme = themeMode }, [themeMode])

  const executeBatchJob = useCallback(
    async (
      job: BatchExportJob,
      onProgress: (pct: number) => void
    ): Promise<{ ok: boolean; output?: string; error?: string }> => {
      if (!job.snapshot || !job.snapshot.asset?.path) {
        return { ok: false, error: '批量任务未绑定有效工程快照' }
      }
      if (job.forceFailInvalidPath) {
        return { ok: false, error: '模拟单任务失败（隔离测试）' }
      }
      const combinedProtected = [...job.snapshot.protectedPaths, ...currentProtectedPaths]
      const unique = await window.dogsc.resolveUniqueExportPath({
        fileName: job.fileName,
        protectedPaths: combinedProtected,
      })
      const res = await executeUnifiedExport({
        snapshot: job.snapshot,
        outputPath: unique.path,
        range: job.range,
        optionsOverride: {
          format: job.format,
          resolution: job.resolution,
          quality: job.quality,
          bitrateMode: job.bitrateMode,
          customBitrateKbps: job.customBitrateKbps,
        },
        extraProtectedPaths: combinedProtected,
        simulateRenderFailure: job.simulateRenderFailure,
        onProgress,
      })
      if (res.code === 0) return { ok: true, output: res.output || unique.path }
      return { ok: false, error: res.stderr || `退出码 ${res.code}` }
    },
    [currentProtectedPaths]
  )

  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: isDark ? '#45dfc1' : '#087c70',
          colorInfo: isDark ? '#45dfc1' : '#087c70',
          colorBgContainer: barBg,
          colorBgElevated: isDark ? '#202731' : '#fff',
          colorBorder: isDark ? '#3b4654' : '#d3dce4',
          colorBorderSecondary: borderCol,
          colorTextSecondary: isDark ? '#acb8c7' : '#596579',
          fontFamily: '"Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif',
          controlHeightSM: 28, borderRadius: 8, borderRadiusSM: 6,
        },
        components: {
          Button: { primaryShadow: 'none', defaultShadow: 'none', primaryColor: isDark ? '#072722' : '#fff' },
          Modal: { borderRadiusLG: 16 },
          Tabs: { horizontalItemGutter: 16 },
        }
      }}
    >
    <Layout className={'studio ' + (home ? 'at-home' : 'editing')}>
      {home && <>
        <Header className="home-head">
          <div className="home-width"><StudioBrand/>
            <div className="title-tools">
              <Tooltip title={isDark ? '切换到浅色' : '切换到深色'}>
                <Button className="switch-theme" type="text" aria-label="切换主题" icon={isDark ? <SunOutlined/> : <MoonOutlined/>} onClick={()=>handleThemeModeChange(isDark?'light':'dark')}/>
              </Tooltip>
              <Button type="text" icon={<HddOutlined/>} onClick={()=>setStorageModalOpen(true)}>存储</Button>
              <Button type="text" icon={<SettingOutlined/>} onClick={()=>setPrefsOpen(true)}>设置</Button>
              <Divider type="vertical"/>
              <Button className="enter-editor" onClick={()=>setHome(false)} icon={<ScissorOutlined/>}>{asset?'返回剪辑':'剪辑台'}</Button>
            </div>
          </div>
        </Header>
        <StudioHome recordSlot={setRecordSlot} onImport={()=>void handleImport()} onFolder={()=>void window.dogsc.openRecordings()}
          onLibrary={()=>setAssetLibraryOpen(true)} onManage={()=>setProjectManagerOpen(true)}
          onOpen={path=>void handleOpenProjectPackage(path)} onRecording={path=>void pickRecent(path)}
          onBrowse={()=>void browseProject()} onEditor={()=>setHome(false)} resume={asset ? project.title : undefined}
          refreshKey={[projectManagerOpen,storageModalOpen,store.packageDir].join(':')}/>
      </>}
      <Header className="editor-head">
        <div className="identity">
          <Tooltip title="回到首页"><Button className="return-home" type="text" aria-label="回到首页" onClick={()=>void goHome()} icon={<HomeOutlined/>}/></Tooltip>
          <Divider type="vertical"/>
          <strong title={project.title}>{project.title}</strong>
          {store.saveStatus === 'saved' && !store.dirty && (
            <Tag color="success" style={{ margin: 0 }}>已保存</Tag>
          )}
          {store.saveStatus === 'saving' && (
            <Tag color="processing" style={{ margin: 0 }}>保存中…</Tag>
          )}
          {store.saveStatus === 'error' && (
            <Tag color="error" style={{ margin: 0 }} title={store.saveError ?? ''}>保存失败</Tag>
          )}
          {store.dirty && store.saveStatus !== 'saving' && (
            <Tag color="warning" style={{ margin: 0 }}>未保存</Tag>
          )}
          {timelineError && (
            <Tag color="error" style={{ margin: 0 }} title={timelineError}>
              时间线映射无效
            </Tag>
          )}
          {store.missingMedia.length > 0 && (
            <Tag
              color="error"
              style={{ margin: 0, cursor: 'pointer' }}
              onClick={() => setProjectManagerOpen(true)}
            >
              缺 {store.missingMedia.length} 个素材
            </Tag>
          )}
        </div>
        <div className="editor-tools">
          <Button
            size="small"
            type="text"
            icon={<ProjectOutlined />}
            onClick={() => setProjectManagerOpen(true)}
          >
            工程{recoverableCount > 0 ? ` (${recoverableCount}可恢复)` : ''}
          </Button>
          <Tooltip title="保存工程 (Ctrl+S)">
            <Button
              size="small"
              type="text"
              icon={<SaveOutlined />}
              disabled={!asset && store.mediaPool.length === 0}
              onClick={() => void handleSaveProject()}
            >
              保存
            </Button>
          </Tooltip>
          <Tooltip title="素材库与跨工程收藏">
            <Button
              size="small"
              type="text"
              icon={<AppstoreOutlined />}
              onClick={() => setAssetLibraryOpen(true)}
            >
              素材库
            </Button>
          </Tooltip>
          <Tooltip title="多轨剪辑、拼接、定格帧、画中画、复制特效与变速曲线">
            <Button
              size="small"
              type="text"
              icon={<BarsOutlined />}
              onClick={() => setMultitrackOpen(true)}
            >
              多轨
            </Button>
          </Tooltip>
          <Tooltip title="字幕、双语、离线配音、AI 助手与 MCP">
            <Button
              size="small"
              type="text"
              icon={<RobotOutlined />}
              onClick={() => setSubtitleAiOpen(true)}
            >
              字幕与 AI
            </Button>
          </Tooltip>
          <Tooltip title="自定义存储路径与缓存清理">
            <Button
              size="small"
              type="text"
              icon={<HddOutlined />}
              onClick={() => setStorageModalOpen(true)}
            >
              存储
            </Button>
          </Tooltip>
          <Tooltip title="批量导出队列">
            <Button
              size="small"
              type="text"
              icon={<OrderedListOutlined />}
              disabled={!asset}
              onClick={() => setBatchExportOpen(true)}
            >
              批量
            </Button>
          </Tooltip>
          <Tooltip title="深浅双主题与自定义快捷键设置">
            <Button
              size="small"
              type="text"
              icon={<SettingOutlined />}
              onClick={() => setPrefsOpen(true)}
            >
              设置
            </Button>
          </Tooltip>
          <Dropdown menu={importMenu} trigger={['click']}>
            <Button size="small" type="text" icon={<ImportOutlined />}>
              导入 <DownOutlined style={{ fontSize: 10 }} />
            </Button>
          </Dropdown>
          <Divider type="vertical"/>
          <Button
            size="small"
            type="primary"
            className="do-export" icon={<ExportOutlined />}
            disabled={!asset || exporting}
            onClick={() => {
              setRangeStart(0)
              setRangeEnd(Number(outputDuration.toFixed(2)))
              setSettingsOpen(true)
            }}
          >
            导出
          </Button>
        </div>
      </Header>

      <Layout className="desk">
        {/* 中间：画布预览 */}
        <Content className="player">
          <CanvasPreview
            ref={canvasPreviewRef}
            volume={volume}
            asset={asset}
            timelineMap={map}
            unifiedTimeline={unifiedTimeline}
            currentTime={currentTime}
            playing={playing}
            onTimeUpdate={setCurrentTime}
            onDurationChange={d => setDuration(d)}
            onTogglePlay={togglePlay}
            onPlaybackEnd={stopPlayback}
            onImport={() => void handleImport()}
            onOpenRecordings={() => void window.dogsc.openRecordings()}
            motion={motion}
            onMotionChange={setMotion}
            showHandles={showHandles}
            canvasStyle={canvasStyle}
            cursorStyle={cursorStyle}
            opening={opening}
            pointerEvents={pointerEvents}
            smartMotion={smartMotion}
            manualZoomClips={manualZoomClips}
            visualEffects={visualEffects}
            pipOverlays={pipOverlays}
            mediaPool={store.mediaPool}
            subtitles={visibleSubtitles}
            subtitleStyle={subtitleStyle}
            previewResolution={output.resolution}
            extraAudioTracks={liveExtraAudioTracks}
            audioProcessing={liveAudioProcessingSpec}
            cameraOffsetMs={avSyncOffsets.cameraOffsetMs}
            segmentEffects={segmentEffects}
          />

          <div className="transport">
            <div className="transport-time"><b>{formatTimecode(currentTime)}</b> / {formatTimecode(outputDuration || duration)}</div>
            <div className="transport-group">
              <Tooltip title="回到开头"><Button type="text" aria-label="回到开头" disabled={!asset} icon={<StepBackwardOutlined/>} onClick={()=>{setPlaying(false);handleSeek(0)}}/></Tooltip>
              <Button type="text" className="play-now" aria-label={playing?'暂停':'播放'} disabled={!asset} onClick={togglePlay} icon={playing?<PauseCircleFilled/>:<PlayCircleFilled/>}/>
              <Tooltip title="跳到末尾"><Button type="text" aria-label="跳到末尾" disabled={!asset} icon={<StepForwardOutlined/>} onClick={()=>{setPlaying(false);handleSeek(outputDuration)}}/></Tooltip>
            </div>
            <div className="transport-right">
              <Tooltip title="导出 PNG 单帧"><Button type="text" aria-label="导出单帧" disabled={!asset || exporting} icon={<CameraOutlined/>} onClick={()=>void handleExportSingleFrame()}/></Tooltip>
              <Tooltip title={inspectorHidden?'显示属性面板':'收起属性面板'}><Button aria-label="切换属性面板" className="toggle-inspector" type="text" icon={inspectorHidden?<DoubleLeftOutlined/>:<DoubleRightOutlined/>} onClick={()=>setInspectorHidden(v=>!v)}/></Tooltip>
            </div>
          </div>
          <RecordButton home={home} recordSlot={recordSlot} onAssetReady={handleAssetReady} onRecordingReady={handleRecordingReady} />
        </Content>

        {/* 右侧：检查器 */}
        <Sider className="inspector" collapsed={inspectorHidden} collapsedWidth={0} width={336} theme={isDark ? 'dark' : 'light'} style={{ borderLeft: `1px solid ${borderCol}`, background: barBg }}>
          <InspectorPanel
            volume={volume}
            onVolumeChange={setVolume}
            activeTab={tab}
            onTabChange={setTab}
            motion={motion}
            onMotionChange={setMotion}
            canvasStyle={canvasStyle}
            onCanvasStyleChange={setCanvasStyle}
            cursorStyle={cursorStyle}
            onCursorStyleChange={setCursorStyle}
            opening={opening}
            onOpeningChange={setOpening}
            onPickBackgroundMedia={() => void pickBackgroundMedia()}
            audioTracks={store.tracks}
            onUpdateTrack={handleUpdateTrack}
            avSyncOffsets={avSyncOffsets}
            onAvSyncOffsetsChange={handleAvSyncOffsetsChange}
            smartMotion={smartMotion}
            onSmartMotionChange={handleSmartMotionChange}
            manualZoomClips={manualZoomClips}
            onManualZoomClipsChange={handleManualZoomClipsChange}
            currentTime={currentTime}
            outputDuration={outputDuration}
            pointerEventCount={pointerEvents.length}
            visualEffects={selectedSegmentID && segmentEffects[selectedSegmentID]?.visualEffects
              ? sanitizeVisualEffectsConfig(segmentEffects[selectedSegmentID].visualEffects)
              : visualEffects}
            onVisualEffectsChange={next => {
              if (isLocked('track-effect')) return void message.warning('请先解锁特效轨')
              if (selectedSegmentID && segmentEffects[selectedSegmentID]?.visualEffects) {
                handleSetSegmentEffectOverride(selectedSegmentID, { visualEffects: sanitizeVisualEffectsConfig(next) })
              } else handleVisualEffectsChange(next)
            }}
            segmentCount={unifiedTimeline?.segments.length ?? map?.segments.length ?? 1}
            audioProcessing={audioProcessing}
            onAudioProcessingChange={handleAudioProcessingChange}
            onPickBgmAudio={() => void handlePickBgmDialog()}
            onDetachPrimaryAudio={() => void handleDetachPrimaryAudio()}
            onRelinkPrimaryAudio={handleRelinkPrimaryAudio}
            isPrimaryAudioDetached={isPrimaryAudioDetached}
            hasPrimaryAsset={Boolean(asset)}
            onUpdateAudioClip={handleUpdateAudioClip}
          />
        </Sider>
      </Layout>

      {/* 底部：剪辑工具条 + 时间线 */}
      <Footer className="timeline-panel">
        <div className="edit-actions">
          <Tooltip title="撤销"><Button size="small" type="text" aria-label="撤销" disabled={!store.canUndo} onClick={store.undo} icon={<UndoOutlined/>}/></Tooltip>
          <Tooltip title="重做"><Button size="small" type="text" aria-label="重做" disabled={!store.canRedo} onClick={store.redo} icon={<RedoOutlined/>}/></Tooltip>
          <Divider type="vertical"/>
          <Tooltip title="在播放头处分割 (S)">
            <Button
              size="small"
              type="text"
              icon={<ScissorOutlined />}
              disabled={!asset}
              onClick={splitAtPlayhead}
            >分割</Button>
          </Tooltip>
          <Tooltip title="删除选中片段，后续前移 (Delete)">
            <Button
              size="small"
              type="text"
              icon={<DeleteOutlined />}
              disabled={!asset}
              onClick={deleteSelected}
            >删除</Button>
          </Tooltip>
          <Divider type="vertical" style={{ margin: '0 2px' }} />
          <ThunderboltOutlined style={{ color: '#8c8c8c', fontSize: 13 }} />
          <Select
            size="small"
            style={{ width: 88 }}
            disabled={!asset}
            value={
              activeSegment && Math.abs(activeSegment.playbackRate - 1) > 0.001
                ? activeSegment.playbackRate
                : 1
            }
            options={rateOptions}
            onChange={v => setRate(v)}
          />
          <Divider type="vertical" style={{ margin: '0 2px' }} />
          <Tooltip title="在当前播放头插入 1.5s 定格帧">
            <Button
              size="small"
              type="text"
              icon={<PushpinOutlined />}
              disabled={!asset}
              onClick={() => handleInsertFreeze(1.5)}
            >
              定格
            </Button>
          </Tooltip>
          <Select
            size="small"
            style={{ width: 92 }}
            value={timelineViewMode}
            options={[
              { value: 'both', label: '图+波形' },
              { value: 'waveform', label: '纯波形' },
              { value: 'thumbnails', label: '纯缩略图' },
            ]}
            onChange={v => setTimelineViewMode(v as TimelineTrackViewMode)}
          />
          <Tooltip title="磁性吸附开关（拖拽时按住 Alt 可临时关闭吸附精调）">
            <Button
              size="small"
              type={magneticSnapEnabled ? 'primary' : 'text'}
              onClick={() => setMagneticSnapEnabled(v => !v)}
            >
              吸附{magneticSnapEnabled ? '开' : '关'}
            </Button>
          </Tooltip>
          <Divider type="vertical" style={{ margin: '0 2px' }} />
          <Tooltip title="在当前播放头添加标记">
            <Button
              size="small"
              type="text"
              icon={<FlagOutlined />}
              disabled={!asset}
              onClick={handleAddEditorMarker}
            >
              打标
            </Button>
          </Tooltip>
          {(store.doc.recorderProject.recordingMarkers?.length ?? 0) > 0 && (
            <Select
              size="small"
              style={{ width: 136 }}
              placeholder={`标记 (${store.doc.recorderProject.recordingMarkers.length})`}
              value={undefined}
              options={store.doc.recorderProject.recordingMarkers.map(m => {
                const labels = (store.doc.extensions?.markerLabels as Record<string, string> | undefined) ?? {}
                const outT = markerTime(m)
                return {
                  value: m.id,
                  disabled: outT === null,
                  label: `${labels[m.id] ?? `标记 #${m.number}`} (${outT === null ? "已剪除" : formatTimecode(outT)})`,
                }
              })}
              onChange={id => {
                const found = store.doc.recorderProject.recordingMarkers.find(x => x.id === id)
                if (!found) return
                const outT = markerTime(found)
                if (outT === null) return
                setCurrentTime(Math.max(0, Math.min(outT, outputDuration || outT)))
              }}
            />
          )}
          <Divider type="vertical" style={{ margin: '0 2px' }} />
          <Typography.Text style={{ color: '#8c8c8c', fontSize: 11 }}>
            {activeSegment
              ? `片段 源 ${formatTimecode(activeSegment.sourceStart)} → ${formatTimecode(
                  activeSegment.sourceStart + activeSegment.sourceDuration
                )}（${activeSegment.sourceDuration.toFixed(2)}s）`
              : '点击时间线选中片段'}
          </Typography.Text>
          <div style={{ flex: 1 }} />
          <Typography.Text style={{ color: '#595959', fontSize: 11 }}>
            Ctrl+滚轮 缩放 · 拖两端裁切 · 双击接点还原
          </Typography.Text>
        </div>
        <div className="timeline-canvas">
          <TimelineView
            light={!isDark}
            asset={asset}
            timelineMap={map}
            unifiedTimeline={unifiedTimeline}
            currentTime={currentTime}
            duration={outputDuration || duration || asset?.duration || 0}
            selectedSegmentID={selectedSegmentID}
            onSelectSegment={setSelectedSegmentID}
            onSeek={handleSeek}
            onTrimPreview={handleTrimPreview}
            onTrimCommit={handleTrimCommit}
            onRestoreJunction={restoreJunction}
            waveformPeaks={waveformPeaks}
            waveformDuration={waveformDuration}
            waveformPeaksByMediaId={waveformPeaksByMediaId}
            viewMode={timelineViewMode}
            magneticSnapEnabled={magneticSnapEnabled}
          />
        </div>
      </Footer>

      <Modal destroyOnHidden title="导出设置" className="export-dialog" centered width={570} open={settingsOpen} onCancel={() => setSettingsOpen(false)}
        okText="选择保存位置" cancelText="取消" onOk={() => void runExport()}
        okButtonProps={{ disabled: !unifiedTimeline || !!timelineError || (output.format === 'm4a' && volume === 0 && !liveExtraAudioTracks.some(t => !t.muted && t.volume > 0)) }}>
        <Space direction="vertical" size={18} style={{ width: '100%' }}>
          <div className="export-summary"><ExportOutlined/><strong>{project.title}</strong><span>{formatTimecode(outputDuration)}</span></div>
          <Space>格式
            <Select value={output.format} style={{ width: 160 }}
              options={[
                { value: 'mp4', label: 'MP4 视频' },
                { value: 'gif', label: 'GIF 动图' },
                { value: 'm4a', label: 'M4A 纯音频' },
              ]}
              onChange={format => setOutput({ ...output, format })} />
          </Space>
          {output.format === 'gif' && (
            <Space wrap>
              宽度
              <Select
                value={output.gifWidth ?? 640}
                style={{ width: 100 }}
                options={[320, 480, 640, 800, 960].map(v => ({ value: v, label: `${v}px` }))}
                onChange={gifWidth => setOutput({ ...output, gifWidth })}
              />
              帧率
              <Select<10 | 15 | 24>
                value={output.gifFps ?? 15}
                style={{ width: 92 }}
                options={[10, 15, 24].map(v => ({ value: v as 10 | 15 | 24, label: `${v} fps` }))}
                onChange={gifFps => setOutput({ ...output, gifFps })}
              />
              循环
              <Select<0 | 1>
                value={output.gifLoop ?? 0}
                style={{ width: 108 }}
                options={[
                  { value: 0, label: '无限循环' },
                  { value: 1, label: '仅播一次' },
                ]}
                onChange={gifLoop => setOutput({ ...output, gifLoop })}
              />
            </Space>
          )}
          {output.format === 'mp4' && <>
            <Space>编码
              <Select value={output.videoCodec} style={{ width: 112 }}
                options={[{ value: 'h264', label: 'H.264' }, { value: 'hevc', label: 'HEVC' }]}
                onChange={videoCodec => setOutput({ ...output, videoCodec })} />
              硬件加速
              <Switch
                size="small"
                checked={(output.hardwareAccel ?? 'auto') !== 'off'}
                onChange={checked => setOutput({ ...output, hardwareAccel: checked ? 'auto' : 'off' })}
              />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {(output.hardwareAccel ?? 'auto') !== 'off' ? '自动选择编码器' : '纯软件编码'}
              </Typography.Text>
            </Space>
            <Space wrap>码率控制
              <Select<'quality' | 'custom'>
                value={output.bitrateMode ?? 'quality'}
                style={{ width: 120 }}
                options={[
                  { value: 'quality', label: '画质档位' },
                  { value: 'custom', label: '自定义码率' },
                ]}
                onChange={bitrateMode => setOutput({ ...output, bitrateMode, customBitrateKbps: output.customBitrateKbps ?? 6000 })}
              />
              {(output.bitrateMode ?? 'quality') === 'quality' ? (
                <Select value={output.quality} style={{ width: 128 }}
                  options={[{ value: 'compact', label: '体积优先' }, { value: 'high', label: '高质量' }, { value: 'maximum', label: '极致' }]}
                  onChange={quality => setOutput({ ...output, quality })} />
              ) : (
                <InputNumber
                  min={500}
                  max={100000}
                  step={500}
                  value={output.customBitrateKbps ?? 6000}
                  onChange={v => setOutput({ ...output, customBitrateKbps: Number(v) || 6000 })}
                  addonAfter="kbps"
                  style={{ width: 150 }}
                />
              )}
            </Space>
            {(output.bitrateMode ?? 'quality') === 'custom' && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                说明：自定义码率（500–100000 kbps）会覆盖画质预设档位，按目标平均码率进行编码控制。
              </Typography.Text>
            )}
            <Space>尺寸
              <Select value={output.resolution} style={{ width: 160 }}
                options={['原始素材', '1080p', '1440p', '4K'].map(value => ({ value, label: value }))}
                onChange={resolution => setOutput({ ...output, resolution })} />
              帧率
              <Select value={output.frameRate} style={{ width: 105 }}
                options={[30, 60].map(value => ({ value, label: value + ' fps' }))}
                onChange={frameRate => setOutput({ ...output, frameRate })} />
            </Space>
            <Typography.Text type="secondary">
              {needsCompositedExport(canvasStyle, opening, motion, {
                hasPointerEvents: pointerEvents.length > 0,
                smartConfig: smartMotion,
                hasManualZoom: manualZoomClips.length > 0,
                visualEffects,
                hasPipOverlays: pipOverlays.some(p => p.enabled),
                hasMultiSource,
                hasFreezes: freezes.length > 0,
                hasSpeedCurve: speedCurve.enabled && speedCurve.points.length >= 2,
                hasSubtitles: subtitleStyle.enabled && subtitles.length > 0,
              })
                ? '将合成画面、字幕和已启用的效果。'
                : '当前无需合成画面效果，使用快速导出。'}
            </Typography.Text>
          </>}
          <Divider style={{ margin: '4px 0' }} />
          <Space>
            <span>仅导出指定范围</span>
            <Switch size="small" checked={rangeEnabled} onChange={setRangeEnabled} />
            {rangeEnabled && (
              <>
                <InputNumber
                  size="small"
                  min={0}
                  max={Math.max(0, outputDuration)}
                  step={0.1}
                  value={rangeStart}
                  onChange={v => setRangeStart(v ?? 0)}
                  addonBefore="起"
                  addonAfter="s"
                  style={{ width: 116 }}
                />
                <InputNumber
                  size="small"
                  min={0}
                  max={Math.max(0, outputDuration)}
                  step={0.1}
                  value={rangeEnd}
                  onChange={v => setRangeEnd(v ?? outputDuration)}
                  addonBefore="止"
                  addonAfter="s"
                  style={{ width: 116 }}
                />
              </>
            )}
          </Space>
          <Typography.Text type={output.format === 'm4a' && !volume ? 'danger' : 'secondary'}>
            {rangeEnabled
              ? `导出范围 ${formatTimecode(rangeStart)} → ${formatTimecode(rangeEnd)}（${formatTimecode(Math.max(0, rangeEnd - rangeStart))}）`
              : formatTimecode(outputDuration)}{' '}
            · {volume ? '主音轨音量 ' + Math.round(volume * 100) + '%'
              : output.format === 'm4a' ? '请先到音频面板恢复音量' : '静音，将移除音轨'}
          </Typography.Text>
        </Space>
      </Modal>

      {/* 导出进度 / 结果 */}
      <Modal
        title="导出成片"
        open={exportOpen}
        onCancel={() => { if (!exporting) setExportOpen(false) }}
        footer={
          exporting ? (
            <Button
              danger
              onClick={() => {
                exportAbortRef.current?.abort()
                void window.dogsc.cancelTimelineExport()
              }}
            >
              取消导出
            </Button>
          ) : exportResult?.ok ? (
            <Space>
              <Button
                type="primary"
                onClick={() => void window.dogsc.revealFile(exportResult.output!)}
              >
                在文件夹中显示
              </Button>
              <Button onClick={() => setExportOpen(false)}>关闭</Button>
            </Space>
          ) : (
            <Space>
              {exportResult?.error && (
                <Button
                  onClick={() => {
                    void navigator.clipboard?.writeText(exportResult.error || '')
                    message.success('已复制技术详情到剪贴板')
                  }}
                >
                  复制技术详情
                </Button>
              )}
              <Button type="primary" onClick={() => void runExport()}>重试导出</Button>
              <Button onClick={() => setExportOpen(false)}>关闭</Button>
            </Space>
          )
        }
        width={480}
      >
        {exporting ? (
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            <Typography.Text strong>{exportModeLabel}</Typography.Text>
            <Typography.Text>
              正在按 {unifiedTimeline?.segments.length ?? 0} 个片段输出（{formatTimecode(rangeEnabled ? Math.max(0, rangeEnd - rangeStart) : outputDuration)}）
            </Typography.Text>
            <Progress percent={exportPct} status="active" />
          </Space>
        ) : exportResult?.ok ? (
          <Typography.Text>已导出：{exportResult.output}</Typography.Text>
        ) : exportResult ? (
          <Typography.Text type="danger">导出失败：{exportResult.error}</Typography.Text>
        ) : (
          <Typography.Text type="secondary">准备中…</Typography.Text>
        )}
      </Modal>

      {/* 最近录制列表 */}
      <Modal
        title="最近录制"
        open={recentOpen}
        onCancel={() => setRecentOpen(false)}
        footer={null}
        width={560}
      >
        {recent.length === 0 ? (
          <Typography.Text type="secondary">录制目录里还没有视频</Typography.Text>
        ) : (
          <List
            dataSource={recent}
            renderItem={item => (
              <List.Item
                style={{ cursor: 'pointer' }}
                onClick={() => void pickRecent(item.path)}
                actions={[
                  <Typography.Link
                    key="reveal"
                    onClick={e => {
                      e.stopPropagation()
                      void window.dogsc.revealFile(item.path)
                    }}
                  >
                    定位
                  </Typography.Link>,
                ]}
              >
                <List.Item.Meta
                  title={item.name}
                  description={`${formatFileSize(item.size)} · ${new Date(
                    item.createdAt
                  ).toLocaleString()}`}
                />
              </List.Item>
            )}
          />
        )}
      </Modal>

      {/* 工程管理、最近工程与缺失素材重定位 */}
      <ProjectManagerModal
        open={projectManagerOpen}
        onClose={() => setProjectManagerOpen(false)}
        onOpenProject={handleOpenProjectPackage}
        currentPackageDir={store.packageDir}
        missingMedia={store.missingMedia}
        onRelocateMedia={handleRelocateMedia}
      />

      {/* 自定义存储路径与缓存空间管理 */}
      <StorageSettingsModal
        open={storageModalOpen}
        onClose={() => setStorageModalOpen(false)}
      />

      {/* 素材库与跨工程收藏 */}
      <AssetLibraryModal
        open={assetLibraryOpen}
        onClose={() => setAssetLibraryOpen(false)}
        onAppendVideoToTimeline={(p, n) => void handleAppendVideoByPath(p, n)}
        onAddPipVideo={(p, n) => void handleAddPipByPath(p, n)}
        onAddBgmAudio={(p, n) => void handleAddBgmByPath(p, n)}
        onSetBackgroundImage={p =>
          setCanvasStyle(style =>
            makeCanvasStyle({ ...style, backgroundSource: { kind: 'systemImage', absolutePath: p } })
          )
        }
      />

      {/* 多轨非线性剪辑与高级编辑抽屉 */}
      <MultitrackDrawer
        open={multitrackOpen}
        onClose={() => setMultitrackOpen(false)}
        currentTime={currentTime}
        outputDuration={outputDuration}
        sourceDuration={sourceDuration}
        mediaPool={store.mediaPool}
        primarySegments={(unifiedTimeline?.segments ?? multiSourceSegments).map(s => ({
          id: s.id,
          sourceStart: s.sourceStart,
          sourceDuration: s.sourceDuration,
          playbackRate: s.playbackRate,
          outputStart: s.outputStart,
          outputEnd: s.outputEnd,
          mediaName: store.mediaPool.find(m => m.id === s.mediaId)?.name ?? '主视频',
        }))}
        selectedSegmentId={selectedSegmentID}
        segmentEffects={segmentEffects}
        tracks={store.tracks}
        freezes={freezes}
        pipOverlays={pipOverlays}
        speedCurve={speedCurve}
        copiedEffects={copiedEffects}
        onAppendVideoDialog={() => void handleAppendVideoDialog()}
        onReorderPrimarySegment={(from, to) =>
          store.updateDocument(doc => reorderPrimaryMediaSegments(doc, from, to))
        }
        onRemovePrimarySegment={segId =>
          store.updateDocument(doc => removePrimaryMediaSegmentById(doc, segId))
        }
        onAddTrack={(kind, name) =>
          store.updateDocument(doc =>
            addTrack(doc, { kind, name, zIndex: 50, locked: false, disabled: false, muted: false, solo: false, volume: 1 })
          )
        }
        onUpdateTrack={handleUpdateTrack}
        onMoveTrackClip={(trackId, clipId, newStart) => {
          try {
            store.updateDocument(doc => moveClipInTrack(doc, trackId, clipId, newStart))
          } catch (err) {
            message.warning(err instanceof Error ? err.message : String(err))
          }
        }}
        onRemoveTrackClip={(trackId, clipId) => {
          try {
            store.updateDocument(doc => removeClipFromTrack(doc, trackId, clipId))
          } catch (err) {
            message.warning(err instanceof Error ? err.message : String(err))
          }
        }}
        onInsertFreeze={handleInsertFreeze}
        onRemoveFreeze={id =>
          store.updateDocument(doc => ({
            ...doc,
            extensions: {
              ...doc.extensions,
              freezes: (Array.isArray(doc.extensions?.freezes)
                ? (doc.extensions.freezes as FreezeFrameItem[])
                : []
              ).filter(f => f.id !== id),
            },
          }))
        }
        onUpdatePipOverlays={updatePipOverlays}
        onPickPipMediaDialog={async () => {
          const r = await window.dogsc.importMedia()
          if (r.ok && r.path) await handleAddPipByPath(r.path, r.name)
        }}
        onCopyEffects={handleCopyEffects}
        onPasteEffects={handlePasteEffects}
        onPasteEffectsToSegments={handlePasteEffectsToSegments}
        onUpdateSpeedCurve={next =>
          store.updateDocument(doc => ({ ...doc, extensions: { ...doc.extensions, speedCurve: next } }))
        }
      />

      {/* 字幕、双语、离线配音、AI 自动剪辑/动效、Codex/AGY 与 MCP 工作台 */}
      <SubtitleAiDrawer
        open={subtitleAiOpen}
        onClose={() => setSubtitleAiOpen(false)}
        primaryMediaPath={asset?.path ?? null}
        primaryMediaId={store.doc.primaryMediaId}
        currentTime={currentTime}
        totalDuration={outputDuration || sourceDuration}
        timelineMap={map}
        unifiedTimeline={unifiedTimeline}
        exportRange={rangeEnabled ? { start: rangeStart, end: rangeEnd || outputDuration } : null}
        subtitles={subtitles}
        subtitleStyle={subtitleStyle}
        onSubtitlesChange={handleSubtitlesChange}
        onSubtitleStyleChange={handleSubtitleStyleChange}
        onAddVoiceoverClip={handleAddVoiceoverClip}
        pendingProposal={pendingProposal}
        pendingPreview={pendingPreview}
        onStageProposal={handleStageProposal}
        onAcceptProposal={() => void handleAcceptProposal()}
        onRejectProposal={handleRejectProposal}
        getProjectSummary={buildAiProjectSummary}
      />
      {/* 批量导出队列（R02 / H5） */}
      <BatchExportModal
        open={batchExportOpen}
        onClose={() => setBatchExportOpen(false)}
        defaultTitle={project.title}
        outputDuration={outputDuration || duration}
        jobs={batchJobs}
        setJobs={setBatchJobs}
        onCaptureSnapshot={captureExportSnapshot}
        onExecuteSingleJob={executeBatchJob}
      />

      {/* 外观主题与自定义快捷键设置 */}
      <PreferencesModal
        open={prefsOpen}
        onClose={() => setPrefsOpen(false)}
        themeMode={themeMode}
        onThemeModeChange={handleThemeModeChange}
        shortcuts={shortcuts}
        onShortcutsChange={setShortcuts}
      />
    </Layout>
    </ConfigProvider>
  )
}
