/**
 * DogSC Windows — 统一渲染计划与不可变导出快照执行器（R01 / R02 / C1 / H5）
 *
 * 所有导出入口（单次普通导出、批量队列导出、快捷键/调试导出）共用同一份 `executeUnifiedExport` 逻辑：
 * 1. 入队/发起时冻结完整 `ExportProjectSnapshot`（工程 ID、版本、所有媒体路径、时间线、画布、运镜、隐私遮罩/特效、字幕、画中画、多源、定格、变速曲线、独立音轨与音频处理）；
 * 2. 统一判定 `needsCompositedExport`；
 * 3. 合成导出失败时立即停止并报错，严禁静默降级为无遮罩原画导出；
 * 4. 聚合工程快照全部引用路径作为 `protectedPaths` 交给主进程 R01 防覆盖守卫。
 */
import type {
  AudioProcessingSpec,
  ExportRangeSpec,
  ExtraAudioTrackSpec,
  OutputOptions,
} from '../../../export-options'
import type { CapturedPointerEvent } from '../../../capture-types'
import type { ProjectMediaItem, SerializedSubtitleEntry } from '../../../project-types'
import type { CanvasStyle, CursorStyle, OpeningSequence } from './ProjectModel'
import type { ScreenMotionState } from './ScreenTransform'
import type { SmartMotionConfig } from './SmartMotionTypes'
import type { ZoomAnimationClip } from './ZoomAnimation'
import type { VisualEffectsConfig } from './VisualEffectsTypes'
import type {
  FreezeFrameItem,
  MultiSourceResolvedSegment,
  PipOverlayConfig,
  SegmentEffectsMap,
  SpeedCurveConfig,
} from './MultitrackEditingEngine'
import { resolveSubtitlesForOutput, type SubtitleStyleConfig } from './SubtitleEngine'
import { TimelineMap } from './TimelineMap'
import { UnifiedOutputTimeline } from './UnifiedOutputTimeline'
import { needsCompositedExport } from './SharedCanvasRenderer'
import { runCompositedExport } from './OfflineFrameExporter'

export interface SerializedExportSegment {
  id: string
  sourceStart: number
  sourceDuration: number
  playbackRate: number
}

export interface ExportProjectSnapshot {
  projectId: string
  projectTitle: string
  projectVersion: number
  capturedAt: number
  asset: {
    path: string
    name: string
    width: number
    height: number
    duration: number
    fps: number
  }
  primaryMediaId?: string | null
  primaryClipSources?: Record<string, string>
  sourceDuration: number
  outputDuration: number
  timelineSegments: SerializedExportSegment[]
  canvasStyle: CanvasStyle
  opening: OpeningSequence
  screenMotion: ScreenMotionState
  cursorStyle: CursorStyle
  pointerEvents: CapturedPointerEvent[]
  smartMotion: SmartMotionConfig
  manualZoomClips: ZoomAnimationClip[]
  visualEffects: VisualEffectsConfig
  multiSourceSegments: MultiSourceResolvedSegment[]
  hasMultiSource: boolean
  freezes: FreezeFrameItem[]
  pipOverlays: PipOverlayConfig[]
  mediaPool: ProjectMediaItem[]
  speedCurve: SpeedCurveConfig
  subtitles: SerializedSubtitleEntry[]
  subtitleStyle: SubtitleStyleConfig
  volume: number
  defaultOutput: OutputOptions
  extraAudioTracks: ExtraAudioTrackSpec[]
  audioProcessing: AudioProcessingSpec
  /** R08/D10：摄像头画中画同步校准偏移（毫秒） */
  cameraOffsetMs?: number
  /** R10：片段级特效覆盖表 */
  segmentEffects?: SegmentEffectsMap
  protectedPaths: string[]
}

export interface UnifiedExportResult {
  code: number
  output: string
  dir?: string
  stderr: string
  usedComposited: boolean
  modeLabel: string
}

/** 汇总当前工程或快照引用的全部绝对路径（供主进程 R01 防覆盖守卫使用）。 */
export function collectProtectedPathsFromState(input: {
  primaryPath?: string | null
  mediaPool?: { sourcePath?: string | null }[]
  multiSourceSegments?: { mediaPath?: string | null }[]
  extraAudioTracks?: { path?: string | null }[]
  canvasStyle?: CanvasStyle | null
  extraPaths?: string[]
}): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (p: string | null | undefined) => {
    if (!p || typeof p !== 'string') return
    const trimmed = p.trim()
    if (!trimmed) return
    const key = trimmed.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(trimmed)
  }

  push(input.primaryPath)
  if (Array.isArray(input.mediaPool)) {
    for (const m of input.mediaPool) push(m?.sourcePath)
  }
  if (Array.isArray(input.multiSourceSegments)) {
    for (const s of input.multiSourceSegments) push(s?.mediaPath)
  }
  if (Array.isArray(input.extraAudioTracks)) {
    for (const a of input.extraAudioTracks) push(a?.path)
  }
  const bg = input.canvasStyle?.backgroundSource as { absolutePath?: string } | undefined
  if (bg && typeof bg.absolutePath === 'string') {
    push(bg.absolutePath)
  }
  if (Array.isArray(input.extraPaths)) {
    for (const p of input.extraPaths) push(p)
  }
  return out
}

/** 深拷贝冻结工程快照，确保后续切工程、撤销或修改不会污染已入队的批量导出任务。 */
export function cloneExportProjectSnapshot(snapshot: ExportProjectSnapshot): ExportProjectSnapshot {
  return JSON.parse(JSON.stringify(snapshot)) as ExportProjectSnapshot
}

/** 生成用于批量队列 UI 展示的简明效果摘要标签。 */
export function summarizeSnapshotEffects(snapshot: ExportProjectSnapshot): string[] {
  const tags: string[] = []
  const activeMasks = snapshot.visualEffects.privacyMasks.filter(m => m.enabled).length
  if (activeMasks > 0) tags.push(`隐私遮罩(${activeMasks})`)
  if (snapshot.visualEffects.spotlights.some(s => s.enabled)) tags.push('聚光灯')
  if (snapshot.visualEffects.annotations.some(a => a.enabled)) tags.push('标注')
  if (snapshot.visualEffects.textOverlays.some(t => t.enabled)) tags.push('标题')
  if (snapshot.visualEffects.htmlMotions.some(h => h.enabled)) tags.push('HTML动效')
  if (snapshot.subtitleStyle.enabled && snapshot.subtitles.length > 0) {
    tags.push(`字幕(${snapshot.subtitles.length})`)
  }
  if (snapshot.pipOverlays.some(p => p.enabled)) tags.push('画中画')
  if (snapshot.hasMultiSource) tags.push('多源拼接')
  if (snapshot.freezes.length > 0) tags.push(`定格(${snapshot.freezes.length})`)
  if (snapshot.speedCurve.enabled && snapshot.speedCurve.points.length >= 2) tags.push('曲线变速')
  if (snapshot.extraAudioTracks.length > 0) tags.push(`附加音轨(${snapshot.extraAudioTracks.length})`)
  return tags
}

/** 统一判定某工程快照在给定格式下是否必须走逐帧合成导出。 */
export function shouldUseCompositedExport(
  snapshot: ExportProjectSnapshot,
  format: OutputOptions['format'],
  forceComposited = false
): boolean {
  if (format !== 'mp4' && format !== 'gif') return false
  if (forceComposited) return true
  return needsCompositedExport(snapshot.canvasStyle, snapshot.opening, snapshot.screenMotion, {
    hasPointerEvents: snapshot.pointerEvents.length > 0,
    smartConfig: snapshot.smartMotion,
    hasManualZoom: snapshot.manualZoomClips.length > 0,
    visualEffects: snapshot.visualEffects,
    hasPipOverlays: snapshot.pipOverlays.some(p => p.enabled),
    hasMultiSource: snapshot.hasMultiSource,
    hasFreezes: snapshot.freezes.length > 0,
    hasSpeedCurve: snapshot.speedCurve.enabled && snapshot.speedCurve.points.length >= 2,
    hasSubtitles: snapshot.subtitleStyle.enabled && snapshot.subtitles.length > 0,
    hasSegmentEffects: Boolean(snapshot.segmentEffects && Object.keys(snapshot.segmentEffects).length > 0),
  })
}

function buildUnifiedTimelineFromSnapshot(snapshot: ExportProjectSnapshot): UnifiedOutputTimeline {
  const rawSegments =
    snapshot.timelineSegments && snapshot.timelineSegments.length > 0
      ? snapshot.timelineSegments
      : snapshot.multiSourceSegments?.map(s => ({
          id: s.id,
          sourceStart: s.sourceStart,
          sourceDuration: s.sourceDuration,
          playbackRate: s.playbackRate,
        })) ?? []
  if (rawSegments.length === 0) {
    throw new Error('工程快照缺少可导出的有效时间线片段')
  }
  const clipSources: Record<string, string> = { ...(snapshot.primaryClipSources ?? {}) }
  if (Array.isArray(snapshot.multiSourceSegments)) {
    for (const s of snapshot.multiSourceSegments) {
      if (s.id && s.mediaId && !clipSources[s.id]) clipSources[s.id] = s.mediaId
    }
  }
  const mediaPool =
    Array.isArray(snapshot.mediaPool) && snapshot.mediaPool.length > 0
      ? snapshot.mediaPool
      : [
          {
            id: snapshot.primaryMediaId || 'primary',
            kind: 'video' as const,
            name: snapshot.asset.name,
            sourcePath: snapshot.asset.path,
            duration: snapshot.sourceDuration || snapshot.asset.duration,
            width: snapshot.asset.width,
            height: snapshot.asset.height,
            fps: snapshot.asset.fps,
            size: 0,
            hasAudio: true,
            origin: 'recording' as const,
            createdAt: snapshot.capturedAt,
          },
        ]
  return new UnifiedOutputTimeline({
    rawSegments,
    primaryMediaId: snapshot.primaryMediaId ?? mediaPool[0]?.id ?? null,
    primaryClipSources: clipSources,
    mediaPool,
    freezes: snapshot.freezes,
    speedCurve: snapshot.speedCurve,
    clipTransitions: snapshot.visualEffects?.clipTransitions ?? [],
  })
}

function buildTimelineMapFromSnapshot(snapshot: ExportProjectSnapshot, unified: UnifiedOutputTimeline): TimelineMap {
  if (!unified.hasMultiSource) {
    try {
      return new TimelineMap(
        { kind: 'edited', segments: snapshot.timelineSegments },
        Math.max(snapshot.sourceDuration, 0.05)
      )
    } catch {
      // 回落为等效输出时长映射，仅用于单源光标坐标参考，不用于主画面/音频裁切
    }
  }
  return new TimelineMap({ kind: 'fullRecording' }, Math.max(unified.outputDuration, 0.05))
}

/**
 * 单次导出与批量导出共用的唯一渲染执行器。
 * 渲染失败立即返回错误，严禁悄悄回退为无遮罩/无特效直出路径。
 */
export async function executeUnifiedExport(params: {
  snapshot: ExportProjectSnapshot
  outputPath?: string
  range?: ExportRangeSpec
  optionsOverride?: Partial<OutputOptions>
  forceComposited?: boolean
  extraProtectedPaths?: string[]
  simulateRenderFailure?: boolean
  onProgress?: (pct: number) => void
  signal?: AbortSignal
}): Promise<UnifiedExportResult> {
  const { snapshot } = params
  const mergedOutput: OutputOptions = {
    ...snapshot.defaultOutput,
    ...(params.optionsOverride ?? {}),
    volume: snapshot.volume,
  }
  const activeRange = params.range
  if (activeRange && activeRange.end <= activeRange.start + 0.02) {
    return {
      code: -1,
      output: '',
      stderr: '导出范围无效：结束时间必须大于开始时间',
      usedComposited: false,
      modeLabel: '',
    }
  }

  let unified: UnifiedOutputTimeline
  let map: TimelineMap
  try {
    unified = buildUnifiedTimelineFromSnapshot(snapshot)
    map = buildTimelineMapFromSnapshot(snapshot, unified)
  } catch (err) {
    return {
      code: -1,
      output: '',
      stderr: err instanceof Error ? err.message : String(err),
      usedComposited: false,
      modeLabel: '',
    }
  }

  const useComposited = shouldUseCompositedExport(
    snapshot,
    mergedOutput.format,
    Boolean(params.forceComposited)
  )
  const modeLabel =
    mergedOutput.format === 'gif'
      ? useComposited
        ? 'GIF 统一逐帧合成动图导出'
        : 'GIF 调色板动图导出'
      : useComposited
        ? '统一逐帧合成导出（所见即所得）'
        : mergedOutput.format === 'm4a'
          ? '纯音频 M4A 导出'
          : 'FFmpeg 极速剪辑导出'

  const protectedPaths = collectProtectedPathsFromState({
    primaryPath: snapshot.asset.path,
    mediaPool: snapshot.mediaPool,
    multiSourceSegments: snapshot.multiSourceSegments,
    extraAudioTracks: snapshot.extraAudioTracks,
    canvasStyle: snapshot.canvasStyle,
    extraPaths: [...snapshot.protectedPaths, ...(params.extraProtectedPaths ?? [])],
  })

  if (useComposited) {
    // 严禁在合成失败时静默降级为 exportTimeline（防止隐私遮挡/特效悄悄丢失）
    try {
      const r = await runCompositedExport({
        inputPath: snapshot.asset.path,
        sourceWidth: snapshot.asset.width,
        sourceHeight: snapshot.asset.height,
        timelineMap: map,
        unifiedTimeline: unified,
        canvasStyle: snapshot.canvasStyle,
        opening: snapshot.opening,
        screenMotion: snapshot.screenMotion,
        cursorStyle: snapshot.cursorStyle,
        pointerEvents: snapshot.pointerEvents,
        smartMotion: snapshot.smartMotion,
        manualZoomClips: snapshot.manualZoomClips,
        visualEffects: snapshot.visualEffects,
        multiSourceSegments: snapshot.multiSourceSegments,
        freezes: snapshot.freezes,
        pipOverlays: snapshot.pipOverlays,
        mediaPool: snapshot.mediaPool,
        speedCurve: snapshot.speedCurve,
        subtitles: resolveSubtitlesForOutput(snapshot.subtitles, unified),
        subtitleStyle: snapshot.subtitleStyle,
        cameraOffsetMs: snapshot.cameraOffsetMs ?? 0,
        segmentEffects: snapshot.segmentEffects,
        options: mergedOutput,
        range: activeRange,
        outputPath: params.outputPath,
        extraAudioTracks: snapshot.extraAudioTracks,
        audioProcessing: snapshot.audioProcessing,
        protectedPaths,
        simulateRenderFailure: params.simulateRenderFailure,
        onProgress: params.onProgress,
        signal: params.signal,
      })
      return { ...r, usedComposited: true, modeLabel }
    } catch (err) {
      return {
        code: -1,
        output: params.outputPath ?? '',
        stderr: `逐帧合成渲染失败（已停止导出，禁止回退无遮罩原画）：${err instanceof Error ? err.message : String(err)}`,
        usedComposited: true,
        modeLabel,
      }
    }
  }

  if (params.simulateRenderFailure) {
    return {
      code: -1,
      output: params.outputPath ?? '',
      stderr: '模拟导出失败（已停止，未生成半成品）',
      usedComposited: false,
      modeLabel,
    }
  }

  const audioSegments = unified.buildAudioSegmentSpecs()
  const unsub = params.onProgress ? window.dogsc.onExportProgress(pct => params.onProgress?.(pct)) : null
  try {
    const r = await window.dogsc.exportTimeline({
      input: snapshot.asset.path,
      output: params.outputPath,
      options: mergedOutput,
      range: activeRange,
      extraAudioTracks: snapshot.extraAudioTracks,
      audioProcessing: snapshot.audioProcessing,
      protectedPaths,
      segments: audioSegments,
    })
    return { ...r, usedComposited: false, modeLabel }
  } finally {
    unsub?.()
  }
}
