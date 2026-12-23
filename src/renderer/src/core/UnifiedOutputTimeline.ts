/**
 * DogSC Windows — 共享统一输出时间线引擎（R04 / R05 / C1 / C12 / D1 / D3 / D4 / D9 / H3 / H4）
 *
 * 作为预览播放、时间线 UI、多源波形、单帧 PNG、导出范围上限、逐帧合成 MP4/GIF 与纯音频 M4A 的唯一事实来源。
 *
 * 严格三层正交变换流水线（已删除内容在数学上绝不可能复现）：
 *   Layer 1 — 已剪序列轴（Edited Base Time u ∈ [0, U_edited]）：
 *             仅包含当前保留的有序多源片段，每段明确归属 mediaId / mediaPath / [sourceStart, sourceEnd]。
 *   Layer 2 — 曲线变速轴（Curve Time v ∈ [0, V_curve]）：
 *             速度曲线仅作用在已剪轴 u ∈ [0, U_edited] 上积分；1× 恒等曲线严格等于未开启曲线；多素材下不关闭曲线。
 *   Layer 3 — 定格帧最终输出轴（Output Time t ∈ [0, T_output]）：
 *             在输出轴叠加有序定格帧（视频冻结到锚定媒体源帧，音频生成显式等长静音段），最终总时长 T_output = V_curve + Σhold。
 *   转场（C12）：
 *             对任意相邻切点（单源、多源、开曲线全支持）求混合进度，且前/后两帧源时刻严格钳位在各自保留片段区间内。
 */
import type { TimelineSegmentSpec } from '../../../export-options'
import type { ProjectMediaItem } from '../../../project-types'
import type { ProjectDocumentState } from './ProjectExtendedModel'
import { FULL_RECORDING_SEGMENT_ID, MAXIMUM_PLAYBACK_RATE } from './ProjectTimeline'
import {
  EXTENDED_MIN_PLAYBACK_RATE,
  SPEED_CURVE_MAX_RATE,
  SPEED_CURVE_MIN_RATE,
  evaluateSpeedCurveRateAtSource,
  integrateSpeedCurveOutputDuration,
  mapOutputTimeThroughFreezes,
  outputTimeForCurveSourceTime,
  sanitizeSpeedCurve,
  sourceTimeForCurveOutputTime,
  totalFreezeDuration,
  type FreezeFrameItem,
  type SpeedCurveConfig,
  type SpeedCurvePoint,
} from './MultitrackEditingEngine'
import type { ClipTransitionItem } from './VisualEffectsTypes'

const EPS = 1e-6

export class UnifiedTimelineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnifiedTimelineError'
  }
}

export interface RawSequenceSegment {
  id: string
  sourceStart: number
  sourceDuration: number
  playbackRate: number
}

export interface UnifiedSegment {
  id: string
  mediaId: string
  mediaPath: string
  mediaDuration: number
  hasAudio: boolean
  sourceStart: number
  sourceDuration: number
  playbackRate: number
  /** 已剪轴起点（未叠加曲线与定格） */
  editedStart: number
  /** 已剪轴终点 */
  editedEnd: number
  /** 最终输出轴起点（已叠加曲线与定格） */
  outputStart: number
  /** 最终输出轴终点 */
  outputEnd: number
}

export interface UnifiedTransitionResolution {
  junctionIndex: number
  type: ClipTransitionItem['type']
  progress: number
  prevMediaId: string
  prevMediaPath: string
  prevSourceTime: number
  nextMediaId: string
  nextMediaPath: string
  nextSourceTime: number
}

export interface UnifiedVideoResolution {
  outputTime: number
  /** 剥离定格后的曲线输出时间 v */
  curveOutputTime: number
  /** 剥离定格与曲线后的已剪基础时间 u */
  editedTime: number
  segmentIndex: number
  segment: UnifiedSegment
  mediaId: string
  mediaPath: string
  sourceTime: number
  /** 当前时刻源视频相对输出时钟的瞬时播放倍速 */
  effectiveRate: number
  isFrozen: boolean
  activeFreezeId: string | null
  transition: UnifiedTransitionResolution | null
}

export interface BuildUnifiedTimelineInput {
  rawSegments: RawSequenceSegment[]
  primaryMediaId: string | null
  primaryClipSources: Record<string, string>
  mediaPool: ProjectMediaItem[]
  freezes?: FreezeFrameItem[]
  speedCurve?: SpeedCurveConfig | null
  clipTransitions?: ClipTransitionItem[]
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min
  return Math.min(Math.max(v, min), max)
}

export class UnifiedOutputTimeline {
  readonly segments: UnifiedSegment[]
  readonly freezes: FreezeFrameItem[]
  readonly speedCurve: SpeedCurveConfig
  readonly clipTransitions: ClipTransitionItem[]
  readonly editedDuration: number
  readonly curveEnabled: boolean
  readonly curvePoints: SpeedCurvePoint[]
  readonly curveOutputDuration: number
  readonly freezeDuration: number
  readonly outputDuration: number
  readonly hasMultiSource: boolean

  constructor(input: BuildUnifiedTimelineInput) {
    const rawSegs = input.rawSegments
    if (!Array.isArray(rawSegs) || rawSegs.length === 0) {
      throw new UnifiedTimelineError('时间线至少需要保留一个有效主视频片段')
    }

    const mediaById = new Map<string, ProjectMediaItem>()
    for (const m of input.mediaPool) {
      if (m && m.id) mediaById.set(m.id, m)
    }
    const primaryMedia =
      (input.primaryMediaId ? mediaById.get(input.primaryMediaId) : undefined) ??
      input.mediaPool.find(m => m.kind === 'video') ??
      input.mediaPool[0] ??
      null

    const seenIds = new Set<string>()
    let editedCursor = 0
    const tempSegs: Omit<UnifiedSegment, 'outputStart' | 'outputEnd'>[] = []

    for (const raw of rawSegs) {
      if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) {
        throw new UnifiedTimelineError('时间线存在缺少标识的无效片段')
      }
      if (seenIds.has(raw.id)) {
        throw new UnifiedTimelineError(`时间线存在重复片段 ID：${raw.id}`)
      }
      seenIds.add(raw.id)

      if (
        !Number.isFinite(raw.sourceStart) ||
        !Number.isFinite(raw.sourceDuration) ||
        !Number.isFinite(raw.playbackRate) ||
        raw.sourceStart < -EPS ||
        raw.sourceDuration <= EPS ||
        raw.playbackRate < EXTENDED_MIN_PLAYBACK_RATE - EPS ||
        raw.playbackRate > MAXIMUM_PLAYBACK_RATE + EPS
      ) {
        throw new UnifiedTimelineError(
          `片段 ${raw.id} 包含非法时间范围或倍速（start=${raw.sourceStart}, dur=${raw.sourceDuration}, rate=${raw.playbackRate}）`
        )
      }

      const mappedId = input.primaryClipSources?.[raw.id]
      if (mappedId && !mediaById.has(mappedId)) {
        throw new UnifiedTimelineError('缺少片段引用的素材，请重新关联后导出')
      }
      const media = (mappedId ? mediaById.get(mappedId) : undefined) ?? primaryMedia
      const mediaId = media?.id ?? mappedId ?? input.primaryMediaId ?? ''
      const mediaPath = media?.sourcePath ?? ''
      const mediaDuration = media?.duration && media.duration > 0 ? media.duration : 0
      if (mediaDuration > 0 && raw.sourceStart + raw.sourceDuration > mediaDuration + 0.12) {
        throw new UnifiedTimelineError(
          `片段 ${raw.id} 超出所属媒体 ${media?.name ?? mediaId} 可用时长（${(raw.sourceStart + raw.sourceDuration).toFixed(2)}s > ${mediaDuration.toFixed(2)}s）`
        )
      }

      const editedDur = raw.sourceDuration / raw.playbackRate
      const editedStart = editedCursor
      const editedEnd = editedStart + editedDur
      editedCursor = editedEnd

      tempSegs.push({
        id: raw.id,
        mediaId,
        mediaPath,
        mediaDuration,
        hasAudio: media?.hasAudio !== false,
        sourceStart: Math.max(0, raw.sourceStart),
        sourceDuration: raw.sourceDuration,
        playbackRate: raw.playbackRate,
        editedStart,
        editedEnd,
      })
    }

    this.editedDuration = editedCursor
    if (!(this.editedDuration > EPS)) {
      throw new UnifiedTimelineError('已剪时间线总时长必须大于 0')
    }

    const rawCurve = input.speedCurve
    this.curveEnabled = Boolean(rawCurve?.enabled && Array.isArray(rawCurve.points) && rawCurve.points.length >= 2)
    this.curvePoints = this.curveEnabled
      ? sanitizeSpeedCurve(rawCurve!.points, this.editedDuration)
      : [
          { sourceTime: 0, rate: 1 },
          { sourceTime: this.editedDuration, rate: 1 },
        ]
    this.speedCurve = { enabled: this.curveEnabled, points: this.curvePoints }

    this.curveOutputDuration = this.curveEnabled
      ? integrateSpeedCurveOutputDuration(this.editedDuration, this.curvePoints)
      : this.editedDuration

    this.freezes = Array.isArray(input.freezes)
      ? input.freezes
          .filter(
            f =>
              f &&
              Number.isFinite(f.outputStart) &&
              Number.isFinite(f.holdDuration) &&
              f.holdDuration > 0.005
          )
          .map(f => ({ ...f }))
          .sort((a, b) => a.outputStart - b.outputStart)
      : []

    this.freezeDuration = totalFreezeDuration(this.freezes)
    this.outputDuration = this.curveOutputDuration + this.freezeDuration
    this.clipTransitions = Array.isArray(input.clipTransitions)
      ? input.clipTransitions.map(t => ({ ...t }))
      : []

    // 计算每段在最终输出轴上的 [outputStart, outputEnd]
    this.segments = tempSegs.map((s, idx) => {
      const outStart = this.editedTimeToOutputTime(s.editedStart)
      const outEnd =
        idx === tempSegs.length - 1
          ? this.outputDuration
          : this.editedTimeToOutputTime(s.editedEnd)
      return {
        ...s,
        outputStart: outStart,
        outputEnd: Math.max(outStart, outEnd),
      }
    })

    const distinctPaths = new Set(this.segments.map(s => s.mediaPath).filter(Boolean))
    this.hasMultiSource = distinctPaths.size > 1
  }

  /** 将已剪轴时间 u 映射到无定格曲线输出时间 v。 */
  editedToCurveTime(editedTime: number): number {
    const u = clamp(editedTime, 0, this.editedDuration)
    if (!this.curveEnabled) return u
    return outputTimeForCurveSourceTime(u, this.editedDuration, this.curvePoints)
  }

  /** 将无定格曲线输出时间 v 反映射回已剪轴时间 u。 */
  curveToEditedTime(curveTime: number): number {
    const v = clamp(curveTime, 0, this.curveOutputDuration)
    if (!this.curveEnabled) return v
    return sourceTimeForCurveOutputTime(v, this.editedDuration, this.curvePoints)
  }

  /** 将已剪轴时间 u 映射到最终输出轴时间 t（含定格帧偏移）。 */
  editedTimeToOutputTime(editedTime: number): number {
    const v = this.editedToCurveTime(editedTime)
    if (this.freezes.length === 0) return v
    let accHold = 0
    for (const f of this.freezes) {
      const freezeCurvePos = Math.max(0, f.outputStart - accHold)
      if (v >= freezeCurvePos - 1e-7) {
        accHold += f.holdDuration
      } else {
        break
      }
    }
    return clamp(v + accHold, 0, this.outputDuration)
  }

  /** 将最终输出轴时间 t 映射到已剪轴时间 u（定格期间停在定格点对应的 u）。 */
  outputTimeToEditedTime(outputTime: number): number {
    const clamped = clamp(outputTime, 0, this.outputDuration)
    const fMap = mapOutputTimeThroughFreezes(clamped, this.freezes)
    return this.curveToEditedTime(fMap.baseOutputTime)
  }

  /** 按已剪轴时间 u 定位唯一归属片段与源内时刻（严禁越出该保留片段源区间）。 */
  private locateInEditedAxis(editedTime: number): {
    segmentIndex: number
    segment: UnifiedSegment
    sourceTime: number
    curveRate: number
  } {
    const u = clamp(editedTime, 0, this.editedDuration)
    let segIdx = this.segments.length - 1
    for (let i = 0; i < this.segments.length; i++) {
      const s = this.segments[i]
      if (u < s.editedEnd - 1e-7 || i === this.segments.length - 1) {
        segIdx = i
        break
      }
    }
    const seg = this.segments[segIdx]
    const localEdited = clamp(u - seg.editedStart, 0, Math.max(0, seg.editedEnd - seg.editedStart))
    const rawSrc = seg.sourceStart + localEdited * seg.playbackRate
    const maxSrc = seg.sourceStart + Math.max(0, seg.sourceDuration - 0.0005)
    const sourceTime = clamp(rawSrc, seg.sourceStart, Math.max(seg.sourceStart, maxSrc))
    const curveRate = this.curveEnabled
      ? evaluateSpeedCurveRateAtSource(u, this.curvePoints, this.editedDuration)
      : 1
    return { segmentIndex: segIdx, segment: seg, sourceTime, curveRate }
  }

  segmentById(id: string): UnifiedSegment | null {
    return this.segments.find(s => s.id === id) ?? null
  }

  segmentAtOutputTime(outputTime: number): UnifiedSegment | null {
    if (this.segments.length === 0) return null
    const u = this.outputTimeToEditedTime(outputTime)
    return this.locateInEditedAxis(u).segment
  }

  sourceTimeAtOutputTime(outputTime: number): number | null {
    if (this.segments.length === 0) return null
    return this.resolveVideoAt(outputTime).sourceTime
  }

  /**
   * 在最终输出轴任意时刻 t 解析视频画面归属、源时刻、瞬时倍速、定格状态及跨切点转场（单源/多源/曲线全支持）。
   */
  resolveVideoAt(outputTime: number): UnifiedVideoResolution {
    const t = clamp(outputTime, 0, this.outputDuration)
    const fMap = mapOutputTimeThroughFreezes(t, this.freezes)
    const editedTime = this.curveToEditedTime(fMap.baseOutputTime)
    const loc = this.locateInEditedAxis(editedTime)

    if (fMap.frozen) {
      // 定格期间：视频保持在定格锚点对应的所属片段与源时刻（若定格条目显式记录了 sourceTime，则钳位在所属片段合法源区间内）
      // Several disjoint clips can share a file. The segment at the held output time
      // is authoritative. A stale anchor must never select the next (deleted) frame.
      const matchedSeg = loc.segment
      const end = matchedSeg.sourceStart + matchedSeg.sourceDuration
      const anchor = fMap.freezeSourceTime
      const frozenSrc = anchor !== null && anchor >= matchedSeg.sourceStart && anchor < end
        ? Math.min(anchor, Math.max(matchedSeg.sourceStart, end - 0.0005))
        : loc.sourceTime
      return {
        outputTime: t,
        curveOutputTime: fMap.baseOutputTime,
        editedTime,
        segmentIndex: loc.segmentIndex,
        segment: matchedSeg,
        mediaId: matchedSeg.mediaId,
        mediaPath: matchedSeg.mediaPath,
        sourceTime: frozenSrc,
        effectiveRate: 1,
        isFrozen: true,
        activeFreezeId: fMap.activeFreezeId,
        transition: null,
      }
    }

    // 检查是否命中任意相邻片段切点转场（多源与曲线变速同样完全生效！）
    let transition: UnifiedTransitionResolution | null = null
    if (this.clipTransitions.length > 0 && this.segments.length >= 2) {
      for (const tr of this.clipTransitions) {
        if (!tr || tr.type === 'none' || !(tr.duration > 0.01)) continue
        const jIdx = Math.round(tr.junctionIndex)
        if (jIdx < 0 || jIdx >= this.segments.length - 1) continue
        const prevSeg = this.segments[jIdx]
        const nextSeg = this.segments[jIdx + 1]
        const junctionOutTime = this.editedTimeToOutputTime(prevSeg.editedEnd)
        const prevOutDur = Math.max(0.02, prevSeg.outputEnd - prevSeg.outputStart)
        const nextOutDur = Math.max(0.02, nextSeg.outputEnd - nextSeg.outputStart)
        const effDur = Math.min(tr.duration, prevOutDur * 0.9, nextOutDur * 0.9)
        const half = effDur / 2
        if (t >= junctionOutTime - half && t <= junctionOutTime + half) {
          const progress = clamp((t - (junctionOutTime - half)) / Math.max(effDur, 1e-5), 0, 1)
          // 两侧源时刻均严格钳位在前后两段各自合法源区间内，绝不越界采样已删帧
          const prevEndSrc = prevSeg.sourceStart + Math.max(0, prevSeg.sourceDuration - 0.002)
          const nextEndSrc = nextSeg.sourceStart + Math.max(0, nextSeg.sourceDuration - 0.002)
          const prevOffsetOut = Math.max(0, junctionOutTime - t)
          const nextOffsetOut = Math.max(0, t - junctionOutTime)
          const prevSrc = clamp(
            prevEndSrc - prevOffsetOut * prevSeg.playbackRate * loc.curveRate,
            prevSeg.sourceStart,
            prevEndSrc
          )
          const nextSrc = clamp(
            nextSeg.sourceStart + nextOffsetOut * nextSeg.playbackRate * loc.curveRate,
            nextSeg.sourceStart,
            nextEndSrc
          )
          transition = {
            junctionIndex: jIdx,
            type: tr.type,
            progress,
            prevMediaId: prevSeg.mediaId,
            prevMediaPath: prevSeg.mediaPath,
            prevSourceTime: prevSrc,
            nextMediaId: nextSeg.mediaId,
            nextMediaPath: nextSeg.mediaPath,
            nextSourceTime: nextSrc,
          }
          break
        }
      }
    }

    return {
      outputTime: t,
      curveOutputTime: fMap.baseOutputTime,
      editedTime,
      segmentIndex: loc.segmentIndex,
      segment: loc.segment,
      mediaId: loc.segment.mediaId,
      mediaPath: loc.segment.mediaPath,
      sourceTime: loc.sourceTime,
      effectiveRate: clamp(loc.segment.playbackRate * loc.curveRate, 0.0625, 100),
      isFrozen: false,
      activeFreezeId: null,
      transition,
    }
  }

  /**
   * 构建给 FFmpeg 混音 / 纯音频 M4A 导出用的统一音频段表：
   * - 严禁引用任何已删除源区间；
   * - 支持多源合轨 + 曲线变速（对每个保留片段独立离散化）+ 定格帧（插入精确等长静音段 hasAudio: false）。
   */
  buildAudioSegmentSpecs(curveSlicesPerSecond = 8): TimelineSegmentSpec[] {
    const baseSpecs: TimelineSegmentSpec[] = []

    for (const seg of this.segments) {
      if (!this.curveEnabled) {
        baseSpecs.push({
          sourceStart: seg.sourceStart,
          sourceDuration: seg.sourceDuration,
          playbackRate: seg.playbackRate,
          inputPath: seg.mediaPath || undefined,
          hasAudio: seg.hasAudio,
        })
        continue
      }

      const segEditedDur = Math.max(0, seg.editedEnd - seg.editedStart)
      const sliceCount = Math.max(2, Math.min(24, Math.ceil(segEditedDur * curveSlicesPerSecond)))
      const dU = segEditedDur / sliceCount
      for (let i = 0; i < sliceCount; i++) {
        const u0 = seg.editedStart + i * dU
        const u1 = i === sliceCount - 1 ? seg.editedEnd : seg.editedStart + (i + 1) * dU
        const v0 = this.editedToCurveTime(u0)
        const v1 = this.editedToCurveTime(u1)
        const sliceOutDur = v1 - v0
        const srcStart = seg.sourceStart + (u0 - seg.editedStart) * seg.playbackRate
        const srcDur = (u1 - u0) * seg.playbackRate
        if (!(srcDur > 1e-5) || !(sliceOutDur > 1e-5)) continue
        const effRate = clamp(srcDur / sliceOutDur, SPEED_CURVE_MIN_RATE * 0.25, MAXIMUM_PLAYBACK_RATE)
        baseSpecs.push({
          sourceStart: srcStart,
          sourceDuration: srcDur,
          playbackRate: effRate,
          inputPath: seg.mediaPath || undefined,
          hasAudio: seg.hasAudio,
        })
      }
    }

    if (this.freezes.length === 0) return baseSpecs

    // 沿有序定格帧切开音频并插入等长静音段（hasAudio: false），与 MP4 和 M4A 严格等长且定格期显式静音
    let specs = [...baseSpecs]
    for (const f of this.freezes) {
      if (!(f.holdDuration > 0.005)) continue
      const next: TimelineSegmentSpec[] = []
      let cursor = 0
      let inserted = false
      for (const seg of specs) {
        const segOut = seg.sourceDuration / seg.playbackRate
        const segEnd = cursor + segOut
        if (!inserted && f.outputStart >= cursor - 1e-4 && f.outputStart <= segEnd + 1e-4) {
          const leftOut = Math.max(0, f.outputStart - cursor)
          const rightOut = Math.max(0, segEnd - f.outputStart)
          if (leftOut > 1e-4) {
            next.push({ ...seg, sourceDuration: leftOut * seg.playbackRate })
          }
          next.push({
            sourceStart: 0,
            sourceDuration: f.holdDuration,
            playbackRate: 1,
            hasAudio: false,
          })
          if (rightOut > 1e-4) {
            next.push({
              ...seg,
              sourceStart: seg.sourceStart + leftOut * seg.playbackRate,
              sourceDuration: rightOut * seg.playbackRate,
            })
          }
          inserted = true
        } else {
          next.push(seg)
        }
        cursor = segEnd
      }
      if (!inserted) {
        next.push({
          sourceStart: 0,
          sourceDuration: f.holdDuration,
          playbackRate: 1,
          hasAudio: false,
        })
      }
      specs = next
    }
    return specs
  }
}

/** 从 ProjectDocumentState 构造 UnifiedOutputTimeline（合法返回实例，非法显式抛出 UnifiedTimelineError）。 */
export function buildUnifiedTimelineFromDocument(
  doc: ProjectDocumentState,
  fallbackPrimaryDuration = 0
): UnifiedOutputTimeline | null {
  const primaryMedia =
    (doc.primaryMediaId ? doc.mediaPool.find(m => m.id === doc.primaryMediaId) : undefined) ??
    doc.mediaPool.find(m => m.kind === 'video') ??
    null
  const primaryDur = primaryMedia?.duration && primaryMedia.duration > 0 ? primaryMedia.duration : fallbackPrimaryDuration
  const seq = doc.recorderProject.timeline.sourceSequence
  const rawSegments: RawSequenceSegment[] =
    seq.kind === 'edited'
      ? seq.segments
      : primaryDur > 0
        ? [{ id: FULL_RECORDING_SEGMENT_ID, sourceStart: 0, sourceDuration: primaryDur, playbackRate: 1 }]
        : []
  if (rawSegments.length === 0) return null

  const freezes = Array.isArray(doc.extensions?.freezes)
    ? (doc.extensions.freezes as FreezeFrameItem[])
    : []
  const rawCurve = doc.extensions?.speedCurve as Partial<SpeedCurveConfig> | undefined
  const speedCurve: SpeedCurveConfig =
    rawCurve && typeof rawCurve === 'object'
      ? { enabled: Boolean(rawCurve.enabled), points: Array.isArray(rawCurve.points) ? rawCurve.points : [] }
      : { enabled: false, points: [] }
  const rawVfx = doc.extensions?.visualEffects as { clipTransitions?: ClipTransitionItem[] } | undefined
  const clipTransitions = Array.isArray(rawVfx?.clipTransitions) ? rawVfx!.clipTransitions : []

  return new UnifiedOutputTimeline({
    rawSegments,
    primaryMediaId: doc.primaryMediaId,
    primaryClipSources: doc.primaryClipSources,
    mediaPool: doc.mediaPool,
    freezes,
    speedCurve,
    clipTransitions,
  })
}

// ---------------------------------------------------------------- 多源兼容的统一剪辑操作

const MIN_SEG_OUTPUT_SEC = 0.05

export function splitUnifiedDocumentAt(
  doc: ProjectDocumentState,
  outputTime: number,
  newSegmentId: string,
  unified: UnifiedOutputTimeline
): ProjectDocumentState {
  const res = unified.resolveVideoAt(outputTime)
  if (res.isFrozen) {
    throw new UnifiedTimelineError('无法在定格帧内部执行分割，请移动播放头到视频片段处')
  }
  const seg = res.segment
  const leftSrcDur = res.sourceTime - seg.sourceStart
  const rightSrcDur = seg.sourceStart + seg.sourceDuration - res.sourceTime
  if (leftSrcDur / seg.playbackRate < MIN_SEG_OUTPUT_SEC || rightSrcDur / seg.playbackRate < MIN_SEG_OUTPUT_SEC) {
    throw new UnifiedTimelineError('分割点过于靠近片段边缘，请留出至少 0.05 秒')
  }

  const nextRaw: RawSequenceSegment[] = []
  for (const s of unified.segments) {
    if (s.id !== seg.id) {
      nextRaw.push({
        id: s.id,
        sourceStart: s.sourceStart,
        sourceDuration: s.sourceDuration,
        playbackRate: s.playbackRate,
      })
    } else {
      nextRaw.push({
        id: s.id,
        sourceStart: s.sourceStart,
        sourceDuration: leftSrcDur,
        playbackRate: s.playbackRate,
      })
      nextRaw.push({
        id: newSegmentId,
        sourceStart: s.sourceStart + leftSrcDur,
        sourceDuration: rightSrcDur,
        playbackRate: s.playbackRate,
      })
    }
  }

  const nextSources = { ...doc.primaryClipSources }
  if (seg.mediaId) {
    nextSources[seg.id] = seg.mediaId
    nextSources[newSegmentId] = seg.mediaId
  }

  return {
    ...doc,
    primaryClipSources: nextSources,
    recorderProject: {
      ...doc.recorderProject,
      timeline: {
        ...doc.recorderProject.timeline,
        sourceSequence: { kind: 'edited', segments: nextRaw },
      },
    },
  }
}

export function removeUnifiedDocumentSegment(
  doc: ProjectDocumentState,
  segmentId: string,
  unified: UnifiedOutputTimeline
): ProjectDocumentState {
  if (unified.segments.length <= 1) {
    throw new UnifiedTimelineError('至少需要保留一个主视频片段，无法全部删除')
  }
  const remaining = unified.segments.filter(s => s.id !== segmentId)
  if (remaining.length === unified.segments.length) return doc
  const nextSources = { ...doc.primaryClipSources }
  delete nextSources[segmentId]
  return {
    ...doc,
    primaryClipSources: nextSources,
    recorderProject: {
      ...doc.recorderProject,
      timeline: {
        ...doc.recorderProject.timeline,
        sourceSequence: {
          kind: 'edited',
          segments: remaining.map(s => ({
            id: s.id,
            sourceStart: s.sourceStart,
            sourceDuration: s.sourceDuration,
            playbackRate: s.playbackRate,
          })),
        },
      },
    },
  }
}

export function setUnifiedDocumentSegmentRate(
  doc: ProjectDocumentState,
  segmentId: string,
  rate: number,
  unified: UnifiedOutputTimeline
): ProjectDocumentState {
  if (!Number.isFinite(rate) || rate < EXTENDED_MIN_PLAYBACK_RATE || rate > MAXIMUM_PLAYBACK_RATE) {
    throw new UnifiedTimelineError(`倍速超出允许范围（${EXTENDED_MIN_PLAYBACK_RATE}×..${MAXIMUM_PLAYBACK_RATE}×）`)
  }
  let matched = false
  const nextRaw = unified.segments.map(s => {
    if (s.id === segmentId) {
      matched = true
      return {
        id: s.id,
        sourceStart: s.sourceStart,
        sourceDuration: s.sourceDuration,
        playbackRate: rate,
      }
    }
    return {
      id: s.id,
      sourceStart: s.sourceStart,
      sourceDuration: s.sourceDuration,
      playbackRate: s.playbackRate,
    }
  })
  if (!matched) return doc
  return {
    ...doc,
    recorderProject: {
      ...doc.recorderProject,
      timeline: {
        ...doc.recorderProject.timeline,
        sourceSequence: { kind: 'edited', segments: nextRaw },
      },
    },
  }
}

export function trimUnifiedDocumentSegment(
  doc: ProjectDocumentState,
  segmentId: string,
  edge: 'left' | 'right',
  targetOutputTime: number,
  unified: UnifiedOutputTimeline
): ProjectDocumentState {
  const seg = unified.segmentById(segmentId)
  if (!seg) return doc
  const targetEdited = unified.outputTimeToEditedTime(targetOutputTime)
  let nextStart = seg.sourceStart
  let nextDur = seg.sourceDuration

  if (edge === 'left') {
    const deltaEdited = targetEdited - seg.editedStart
    const candidateStart = seg.sourceStart + deltaEdited * seg.playbackRate
    const maxStart = seg.sourceStart + seg.sourceDuration - MIN_SEG_OUTPUT_SEC * seg.playbackRate
    nextStart = clamp(candidateStart, 0, Math.max(0, maxStart))
    nextDur = seg.sourceStart + seg.sourceDuration - nextStart
  } else {
    const newEditedDur = Math.max(MIN_SEG_OUTPUT_SEC, targetEdited - seg.editedStart)
    const maxSrcDur = seg.mediaDuration > 0 ? Math.max(MIN_SEG_OUTPUT_SEC * seg.playbackRate, seg.mediaDuration - seg.sourceStart) : Infinity
    nextDur = clamp(newEditedDur * seg.playbackRate, MIN_SEG_OUTPUT_SEC * seg.playbackRate, maxSrcDur)
  }

  const nextRaw = unified.segments.map(s =>
    s.id === segmentId
      ? { id: s.id, sourceStart: nextStart, sourceDuration: nextDur, playbackRate: s.playbackRate }
      : { id: s.id, sourceStart: s.sourceStart, sourceDuration: s.sourceDuration, playbackRate: s.playbackRate }
  )
  return {
    ...doc,
    recorderProject: {
      ...doc.recorderProject,
      timeline: {
        ...doc.recorderProject.timeline,
        sourceSequence: { kind: 'edited', segments: nextRaw },
      },
    },
  }
}
