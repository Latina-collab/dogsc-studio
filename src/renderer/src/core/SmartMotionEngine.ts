/**
 * DogSC Windows — 智能光标与自动/手动运镜确定性求解引擎（B2–B10）。
 *
 * 严格遵循单点真相原则：
 *   - 预览（CanvasPreview）、单帧 PNG（H3）与离线 MP4 导出（OfflineFrameExporter）
 *     共用同一份 `evaluateSmartFrame`，按绝对输出时刻 `outputTime` 确定性求值；
 *   - 绝不依赖播放顺序或编辑者实时鼠标状态（彻底杜绝 B1 双指针污染）；
 *   - 复用上游 `TimelineMap`、`AutoZoomPlanner`、`ZoomAnimation`、`ZoomTransitionResolution`。
 */
import type { CapturedPointerEvent } from '../../../capture-types'
import {
  extendingAutomaticHoldsThroughPointerActivity,
  makeAutoZoomAnimationsFromClicks,
  mergingConnectedAutomaticEnvelopes,
  pointerClicks,
} from './AutoZoomPlanner'
import { makeMotionStyle, type MotionStyle } from './MotionStyle'
import type { CursorStyle } from './ProjectModel'
import {
  DEFAULT_SMART_MOTION_CONFIG,
  type EvaluatedCursorFrame,
  type EvaluatedSmartFrame,
  type SmartMotionConfig,
} from './SmartMotionTypes'
import type { TimelineMap, TimelineMappedPointerSegment } from './TimelineMap'
import {
  makeTrack,
  makeZoomSample,
  trackSample,
  type PointerEventRecord,
  type ZoomAnimationClip,
  type ZoomSample,
} from './ZoomAnimation'
import { resolveZoomTransitions } from './ZoomTransitionResolution'

const CLICK_EFFECT_DURATION_SEC = 0.42
const CUT_BRIDGE_DURATION_SEC = 0.28
const IDLE_FADE_DURATION_SEC = 0.22
const IDLE_MOVE_THRESHOLD = 0.004
const FOLLOW_DEADBAND = 0.024

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.5
  return Math.min(1, Math.max(0, v))
}

function smootherStep(t: number): number {
  const x = clamp01(t)
  return x * x * x * (x * (x * 6 - 15) + 10)
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function sanitizeSmartMotionConfig(raw?: Partial<SmartMotionConfig> | null): SmartMotionConfig {
  const base = DEFAULT_SMART_MOTION_CONFIG
  if (!raw || typeof raw !== 'object') return { ...base }
  const num = (v: unknown, def: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def
  return {
    cursorSmoothingStrength: num(raw.cursorSmoothingStrength, base.cursorSmoothingStrength, 0, 1),
    autoFollowEnabled: typeof raw.autoFollowEnabled === 'boolean' ? raw.autoFollowEnabled : base.autoFollowEnabled,
    autoFollowZoom: num(raw.autoFollowZoom, base.autoFollowZoom, 1.05, 4),
    autoFollowResponsiveness: num(raw.autoFollowResponsiveness, base.autoFollowResponsiveness, 0.05, 1),
    autoClickZoomEnabled:
      typeof raw.autoClickZoomEnabled === 'boolean' ? raw.autoClickZoomEnabled : base.autoClickZoomEnabled,
    autoClickZoomScale: num(raw.autoClickZoomScale, base.autoClickZoomScale, 1.1, 4.5),
    autoClickEnterDuration: num(raw.autoClickEnterDuration, base.autoClickEnterDuration, 0.06, 2),
    autoClickHoldDuration: num(raw.autoClickHoldDuration, base.autoClickHoldDuration, 0.1, 5),
    autoClickExitDuration: num(raw.autoClickExitDuration, base.autoClickExitDuration, 0.06, 2),
    cursorColor: typeof raw.cursorColor === 'string' && raw.cursorColor.trim() ? raw.cursorColor : base.cursorColor,
    cursorOutlineColor:
      typeof raw.cursorOutlineColor === 'string' && raw.cursorOutlineColor.trim()
        ? raw.cursorOutlineColor
        : base.cursorOutlineColor,
    conflictMode: raw.conflictMode === 'autoPriority' ? 'autoPriority' : 'manualPriority',
    crossCutSmoothing: typeof raw.crossCutSmoothing === 'boolean' ? raw.crossCutSmoothing : base.crossCutSmoothing,
  }
}

/** 将录制期捕获的物理归一化事件转换为上游标准 `PointerEventRecord[]`。 */
export function capturedEventsToPointerRecords(events: CapturedPointerEvent[]): PointerEventRecord[] {
  if (!Array.isArray(events) || events.length === 0) return []
  const out: PointerEventRecord[] = []
  for (const e of events) {
    if (!e || !Number.isFinite(e.time) || e.time < 0) continue
    if (!Number.isFinite(e.x) || !Number.isFinite(e.y)) continue
    const kind =
      e.kind === 'leftDown'
        ? 'leftClick'
        : e.kind === 'rightDown'
          ? 'rightClick'
          : 'move'
    out.push({
      time: e.time,
      location: { x: clamp01(e.x), y: clamp01(e.y) },
      kind,
      modifiers: [],
    })
  }
  out.sort((a, b) => a.time - b.time)
  return out
}

/** 严格边缘钳制焦点：确保任何放大倍率的视口窗口严格落在 `[0, 1]` 内，靠边绝不露黑边。 */
export function clampFocusForZoom(
  focusX: number,
  focusY: number,
  zoomScale: number
): { x: number; y: number } {
  const z = Number.isFinite(zoomScale) ? Math.max(1, zoomScale) : 1
  if (z <= 1.0001) return { x: 0.5, y: 0.5 }
  const half = 0.5 / z
  return {
    x: Math.min(1 - half, Math.max(half, clamp01(focusX))),
    y: Math.min(1 - half, Math.max(half, clamp01(focusY))),
  }
}

/** 由放大倍率与焦点生成严格无越界的归一化视口裁切矩形。 */
export function computeViewportRect(
  focusX: number,
  focusY: number,
  zoomScale: number
): { x: number; y: number; width: number; height: number } {
  const z = Number.isFinite(zoomScale) ? Math.max(1, zoomScale) : 1
  if (z <= 1.0001) return { x: 0, y: 0, width: 1, height: 1 }
  const clamped = clampFocusForZoom(focusX, focusY, z)
  const w = 1 / z
  const h = 1 / z
  return {
    x: Math.max(0, Math.min(1 - w, clamped.x - w / 2)),
    y: Math.max(0, Math.min(1 - h, clamped.y - h / 2)),
    width: w,
    height: h,
  }
}

/**
 * B2 鼠标丝滑处理（点击落点零漂移）：
 * - `strength <= 0.001` 时返回原轨迹拷贝（恢复原轨迹）；
 * - `strength > 0` 时对移动轨迹施加时间窗高斯滤波，同时强制锁定点击事件坐标并在 ±0.08s
 *   内锚定回真实点击落点，保证高频手抖显著收敛且点击落点绝对不偏移。
 */
export function smoothPointerSegmentEvents(
  events: PointerEventRecord[],
  strength: number
): PointerEventRecord[] {
  if (events.length === 0) return []
  const s = Math.min(1, Math.max(0, Number.isFinite(strength) ? strength : 0))
  if (s <= 0.001) {
    return events.map(e => ({ ...e, location: { x: e.location.x, y: e.location.y } }))
  }

  const sigma = 0.018 + s * 0.14
  const radius = sigma * 2.6
  const clicks = events.filter(e => e.kind === 'leftClick' || e.kind === 'rightClick')
  const anchorRadius = 0.075

  return events.map((ev, i) => {
    if (ev.kind === 'leftClick' || ev.kind === 'rightClick') {
      return { ...ev, location: { x: ev.location.x, y: ev.location.y } }
    }
    let wSum = 0
    let xSum = 0
    let ySum = 0
    for (let j = i; j >= 0; j -= 1) {
      const dt = ev.time - events[j].time
      if (dt > radius) break
      const w = Math.exp(-0.5 * (dt / sigma) ** 2)
      wSum += w
      xSum += events[j].location.x * w
      ySum += events[j].location.y * w
    }
    for (let j = i + 1; j < events.length; j += 1) {
      const dt = events[j].time - ev.time
      if (dt > radius) break
      const w = Math.exp(-0.5 * (dt / sigma) ** 2)
      wSum += w
      xSum += events[j].location.x * w
      ySum += events[j].location.y * w
    }
    let sx = wSum > 0 ? xSum / wSum : ev.location.x
    let sy = wSum > 0 ? ySum / wSum : ev.location.y

    // 邻近点击强制锚定，确保点击落点零漂移且进入点击瞬间无跳变
    let nearestClick: PointerEventRecord | null = null
    let minClickDist = Infinity
    for (const c of clicks) {
      const d = Math.abs(c.time - ev.time)
      if (d < minClickDist) {
        minClickDist = d
        nearestClick = c
      }
    }
    if (nearestClick && minClickDist < anchorRadius) {
      const pull = 1 - smootherStep(minClickDist / anchorRadius)
      sx = lerp(sx, nearestClick.location.x, pull)
      sy = lerp(sy, nearestClick.location.y, pull)
    }

    return {
      ...ev,
      location: { x: clamp01(sx), y: clamp01(sy) },
    }
  })
}

/** 计算给定轨迹的抖动指标（总折线路径长度，用于 B2 平滑前后定量验证）。 */
export function measurePointerJitterMetric(events: PointerEventRecord[]): number {
  if (events.length < 2) return 0
  let total = 0
  for (let i = 1; i < events.length; i += 1) {
    const dx = events[i].location.x - events[i - 1].location.x
    const dy = events[i].location.y - events[i - 1].location.y
    total += Math.hypot(dx, dy)
  }
  return total
}

function sampleSegmentRaw(events: PointerEventRecord[], time: number): { x: number; y: number; vx: number } {
  if (events.length === 0) return { x: 0.5, y: 0.5, vx: 0 }
  if (time <= events[0].time) return { x: events[0].location.x, y: events[0].location.y, vx: 0 }
  const last = events[events.length - 1]
  if (time >= last.time) return { x: last.location.x, y: last.location.y, vx: 0 }

  let lo = 0
  let hi = events.length - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (events[mid].time <= time) lo = mid
    else hi = mid
  }
  const a = events[lo]
  const b = events[hi]
  const span = Math.max(1e-6, b.time - a.time)
  // 超过 0.35s 无中间采样视为光标静止停留，避免静止期向下一个远点缓慢漂移
  if (span > 0.35) {
    const moveWindow = 0.08
    if (time < b.time - moveWindow) {
      return { x: a.location.x, y: a.location.y, vx: 0 }
    }
    const localT = clamp01((time - (b.time - moveWindow)) / moveWindow)
    return {
      x: lerp(a.location.x, b.location.x, localT),
      y: lerp(a.location.y, b.location.y, localT),
      vx: (b.location.x - a.location.x) / moveWindow,
    }
  }
  const t = clamp01((time - a.time) / span)
  const x = lerp(a.location.x, b.location.x, t)
  const y = lerp(a.location.y, b.location.y, t)
  const vx = (b.location.x - a.location.x) / span
  return { x, y, vx }
}

/** B4：基于映射后的有效输出片段构建自动点击放大片段（自动排除已删除片段的点击）。 */
export function buildAutoClickZoomClips(
  mappedSegments: TimelineMappedPointerSegment[],
  outputDuration: number,
  config: SmartMotionConfig
): ZoomAnimationClip[] {
  if (!config.autoClickZoomEnabled || outputDuration <= 0.01) return []
  const allOutputEvents: PointerEventRecord[] = []
  for (const seg of mappedSegments) {
    for (const ev of seg.events) allOutputEvents.push(ev)
  }
  if (allOutputEvents.length === 0) return []

  const clicks = pointerClicks(allOutputEvents)
  if (clicks.length === 0) return []

  const rawClips = makeAutoZoomAnimationsFromClicks(clicks, {
    zoomScale: config.autoClickZoomScale,
    enterDuration: config.autoClickEnterDuration,
    holdDuration: config.autoClickHoldDuration,
    exitDuration: config.autoClickExitDuration,
    easing: '五次平滑',
  })
  const extended = extendingAutomaticHoldsThroughPointerActivity(
    rawClips,
    clicks,
    allOutputEvents,
    Math.max(0.4, config.autoClickHoldDuration),
    Math.min(0.6, config.autoClickHoldDuration * 0.5)
  )
  const merged = mergingConnectedAutomaticEnvelopes(extended)
  return resolveZoomTransitions(merged, outputDuration)
}

/** B3：基于确定性时间步进的平稳自动跟随求解（靠边自动钳制 + 死区防静止微抖）。 */
function evaluateAutoFollowFocus(
  outputTime: number,
  smoothedSegments: { seg: TimelineMappedPointerSegment; events: PointerEventRecord[] }[],
  config: SmartMotionConfig
): { x: number; y: number } {
  const stepDt = 1 / 60
  const maxSteps = Math.min(Math.max(1, Math.ceil(outputTime / stepDt)), 1800)
  const startT = Math.max(0, outputTime - maxSteps * stepDt)
  const alpha = 1 - Math.exp(-stepDt * (2.5 + config.autoFollowResponsiveness * 16))

  const sampleAt = (t: number) => sampleCursorPositionAcrossSegments(t, smoothedSegments, config.crossCutSmoothing)
  const initial = sampleAt(startT)
  let fx = initial.x
  let fy = initial.y

  for (let i = 1; i <= maxSteps; i += 1) {
    const t = Math.min(outputTime, startT + i * stepDt)
    const target = sampleAt(t)
    const dist = Math.hypot(target.x - fx, target.y - fy)
    // 死区防微抖：光标在极小范围内微动或停顿时，相机保持稳定不动
    if (dist > FOLLOW_DEADBAND) {
      const pull = Math.min(1, (dist - FOLLOW_DEADBAND) / Math.max(dist, 1e-6))
      fx += (target.x - fx) * alpha * pull
      fy += (target.y - fy) * alpha * pull
    }
  }
  return clampFocusForZoom(fx, fy, config.autoFollowZoom)
}

/** B10：跨剪辑点位置求值（支持开启平滑桥接或关闭硬切，绝不引入已删片段位置）。 */
function sampleCursorPositionAcrossSegments(
  outputTime: number,
  smoothedSegments: { seg: TimelineMappedPointerSegment; events: PointerEventRecord[] }[],
  crossCutSmoothing: boolean
): { x: number; y: number; vx: number; segmentIndex: number } {
  if (smoothedSegments.length === 0) return { x: 0.5, y: 0.5, vx: 0, segmentIndex: -1 }
  let segIdx = smoothedSegments.findIndex(
    item =>
      outputTime >= item.seg.outputRange.start - 1e-6 &&
      outputTime <= item.seg.outputRange.end + 1e-6
  )
  if (segIdx < 0) {
    segIdx = outputTime < smoothedSegments[0].seg.outputRange.start ? 0 : smoothedSegments.length - 1
  }
  const cur = smoothedSegments[segIdx]
  const curPos = sampleSegmentRaw(cur.events, outputTime)

  if (crossCutSmoothing && segIdx > 0) {
    const cutStart = cur.seg.outputRange.start
    const elapsedSinceCut = outputTime - cutStart
    if (elapsedSinceCut >= 0 && elapsedSinceCut < CUT_BRIDGE_DURATION_SEC) {
      const prev = smoothedSegments[segIdx - 1]
      const prevEndPos = sampleSegmentRaw(prev.events, prev.seg.outputRange.end)
      const bridgeT = smootherStep(elapsedSinceCut / CUT_BRIDGE_DURATION_SEC)
      return {
        x: lerp(prevEndPos.x, curPos.x, bridgeT),
        y: lerp(prevEndPos.y, curPos.y, bridgeT),
        vx: curPos.vx,
        segmentIndex: segIdx,
      }
    }
  }
  return { ...curPos, segmentIndex: segIdx }
}

/** 轻量预处理上下文缓存，避免 60fps 预览/导出每帧重复映射与平滑计算。 */
interface CachedMotionContext {
  timelineMap: TimelineMap
  sourceEvents: CapturedPointerEvent[]
  smoothingStrength: number
  autoClickKey: string
  manualKey: string
  smoothedSegments: { seg: TimelineMappedPointerSegment; events: PointerEventRecord[] }[]
  allOutputEvents: PointerEventRecord[]
  autoClickClips: ZoomAnimationClip[]
  manualClipsResolved: ZoomAnimationClip[]
}

let cachedContext: CachedMotionContext | null = null

function getPreparedContext(
  timelineMap: TimelineMap,
  sourceEvents: CapturedPointerEvent[],
  config: SmartMotionConfig,
  manualZoomClips: ZoomAnimationClip[]
): CachedMotionContext {
  const autoClickKey = [
    config.autoClickZoomEnabled,
    config.autoClickZoomScale,
    config.autoClickEnterDuration,
    config.autoClickHoldDuration,
    config.autoClickExitDuration,
  ].join('|')
  const manualKey = JSON.stringify(manualZoomClips)

  if (
    cachedContext &&
    cachedContext.timelineMap === timelineMap &&
    cachedContext.sourceEvents === sourceEvents &&
    cachedContext.smoothingStrength === config.cursorSmoothingStrength &&
    cachedContext.autoClickKey === autoClickKey &&
    cachedContext.manualKey === manualKey
  ) {
    return cachedContext
  }

  const records = capturedEventsToPointerRecords(sourceEvents)
  const mappedSegments = timelineMap.mapPointerEventSegments(records)
  const smoothedSegments = mappedSegments.map(seg => ({
    seg,
    events: smoothPointerSegmentEvents(seg.events, config.cursorSmoothingStrength),
  }))
  const allOutputEvents: PointerEventRecord[] = []
  for (const item of smoothedSegments) {
    for (const ev of item.events) allOutputEvents.push(ev)
  }

  const autoClickClips = buildAutoClickZoomClips(mappedSegments, timelineMap.outputDuration, config)
  const manualOnly = manualZoomClips.map(c => ({ ...c, origin: 'manual' as const }))
  const manualClipsResolved = resolveZoomTransitions(manualOnly, timelineMap.outputDuration)

  cachedContext = {
    timelineMap,
    sourceEvents,
    smoothingStrength: config.cursorSmoothingStrength,
    autoClickKey,
    manualKey,
    smoothedSegments,
    allOutputEvents,
    autoClickClips,
    manualClipsResolved,
  }
  return cachedContext
}

function sampleTrackSafe(
  clips: ZoomAnimationClip[],
  outputTime: number,
  outputDuration: number,
  motionStyle: MotionStyle
): ZoomSample {
  if (clips.length === 0) {
    return makeZoomSample(1, { x: 0.5, y: 0.5 }, 0, 1)
  }
  const track = makeTrack(clips, outputDuration)
  return trackSample(track, outputTime, motionStyle)
}

export interface EvaluateSmartFrameParams {
  outputTime: number
  timelineMap: TimelineMap | null
  sourceEvents: CapturedPointerEvent[]
  config: SmartMotionConfig
  manualZoomClips: ZoomAnimationClip[]
  cursorStyle: CursorStyle
  motionStyle?: MotionStyle
}

/**
 * 统一确定性智能光标与运镜求值入口（B2–B10）。
 */
export function evaluateSmartFrame(params: EvaluateSmartFrameParams): EvaluatedSmartFrame {
  const { outputTime, timelineMap, sourceEvents, manualZoomClips, cursorStyle } = params
  const config = sanitizeSmartMotionConfig(params.config)
  const motionStyle = params.motionStyle ?? makeMotionStyle()
  const t = Math.max(0, Number.isFinite(outputTime) ? outputTime : 0)

  if (!timelineMap) {
    return {
      zoomScale: 1,
      focusX: 0.5,
      focusY: 0.5,
      activeZoomSource: 'none',
      viewportRect: { x: 0, y: 0, width: 1, height: 1 },
      cursor: null,
    }
  }

  const ctx = getPreparedContext(timelineMap, sourceEvents, config, manualZoomClips)
  const outDur = timelineMap.outputDuration

  // 1. 分别求值：手动关键帧（B8）、点击自动放大（B4）、自动跟随（B3）
  const manualSample = sampleTrackSafe(ctx.manualClipsResolved, t, outDur, motionStyle)
  const autoClickSample = config.autoClickZoomEnabled
    ? sampleTrackSafe(ctx.autoClickClips, t, outDur, motionStyle)
    : makeZoomSample(1, { x: 0.5, y: 0.5 }, 0, 1)

  const manualActive = manualSample.framingProgress > 0.001 || manualSample.scale > 1.001
  const autoClickActive = autoClickSample.framingProgress > 0.001 || autoClickSample.scale > 1.001
  const hasPointer = ctx.allOutputEvents.length > 0
  const autoFollowActive = config.autoFollowEnabled && hasPointer && config.autoFollowZoom > 1.01

  let zoomScale = 1
  let focusX = 0.5
  let focusY = 0.5
  let activeZoomSource: EvaluatedSmartFrame['activeZoomSource'] = 'none'

  if (config.conflictMode === 'manualPriority') {
    if (manualActive) {
      zoomScale = manualSample.scale
      focusX = manualSample.focus.x
      focusY = manualSample.focus.y
      activeZoomSource = 'manual'
    } else if (autoClickActive) {
      zoomScale = autoClickSample.scale
      focusX = autoClickSample.focus.x
      focusY = autoClickSample.focus.y
      activeZoomSource = 'autoClick'
    } else if (autoFollowActive) {
      const f = evaluateAutoFollowFocus(t, ctx.smoothedSegments, config)
      zoomScale = config.autoFollowZoom
      focusX = f.x
      focusY = f.y
      activeZoomSource = 'autoFollow'
    }
  } else {
    // autoPriority：点击自动放大优先，其次手动关键帧，其次自动跟随
    if (autoClickActive) {
      zoomScale = autoClickSample.scale
      focusX = autoClickSample.focus.x
      focusY = autoClickSample.focus.y
      activeZoomSource = 'autoClick'
    } else if (manualActive) {
      zoomScale = manualSample.scale
      focusX = manualSample.focus.x
      focusY = manualSample.focus.y
      activeZoomSource = 'manual'
    } else if (autoFollowActive) {
      const f = evaluateAutoFollowFocus(t, ctx.smoothedSegments, config)
      zoomScale = config.autoFollowZoom
      focusX = f.x
      focusY = f.y
      activeZoomSource = 'autoFollow'
    }
  }

  const clampedFocus = clampFocusForZoom(focusX, focusY, zoomScale)
  const viewportRect = computeViewportRect(clampedFocus.x, clampedFocus.y, zoomScale)

  // 2. 求值光标与点击动效（B2 / B5 / B6 / B7 / B10）
  let cursor: EvaluatedCursorFrame | null = null
  if (hasPointer) {
    const pos = sampleCursorPositionAcrossSegments(t, ctx.smoothedSegments, config.crossCutSmoothing)

    // B6：在映射后的输出事件中找最近点击（已删片段的点击不会出现在 allOutputEvents 中）
    let recentClickTime: number | null = null
    let isClicking = false
    for (let i = ctx.allOutputEvents.length - 1; i >= 0; i -= 1) {
      const ev = ctx.allOutputEvents[i]
      if (ev.time > t + 1e-6) continue
      if (ev.kind === 'leftClick' || ev.kind === 'rightClick') {
        if (t - ev.time <= CLICK_EFFECT_DURATION_SEC) {
          recentClickTime = ev.time
          if (t - ev.time <= 0.12) isClicking = true
        }
        break
      }
    }

    const clickProgress =
      cursorStyle.clickEffectStyle !== 'none' && recentClickTime !== null
        ? clamp01((t - recentClickTime) / CLICK_EFFECT_DURATION_SEC)
        : null

    // B7：静止自动隐藏（查找最近一次显著移动或点击时刻）
    let lastActivityTime = ctx.allOutputEvents[0]?.time ?? 0
    for (let i = ctx.allOutputEvents.length - 1; i >= 0; i -= 1) {
      const ev = ctx.allOutputEvents[i]
      if (ev.time > t + 1e-6) continue
      if (ev.kind === 'leftClick' || ev.kind === 'rightClick') {
        lastActivityTime = ev.time
        break
      }
      const dx = ev.location.x - pos.x
      const dy = ev.location.y - pos.y
      if (Math.hypot(dx, dy) > IDLE_MOVE_THRESHOLD) {
        const nextEv = ctx.allOutputEvents[Math.min(i + 1, ctx.allOutputEvents.length - 1)]
        lastActivityTime = nextEv.time <= t ? nextEv.time : ev.time
        break
      }
      if (i === 0) {
        lastActivityTime = ev.time
      }
    }

    let opacity = 1
    if (cursorStyle.hideWhenIdle) {
      const idleSec = Math.max(0, t - lastActivityTime)
      if (idleSec > cursorStyle.idleDelay) {
        const fade = clamp01((idleSec - cursorStyle.idleDelay) / IDLE_FADE_DURATION_SEC)
        opacity = 1 - smootherStep(fade)
      }
    }

    const tiltRad =
      config.cursorSmoothingStrength > 0.01
        ? Math.max(-0.22, Math.min(0.22, pos.vx * 0.14 * config.cursorSmoothingStrength))
        : 0

    cursor = {
      visible: opacity > 0.01,
      opacity,
      normX: pos.x,
      normY: pos.y,
      rotationRad: tiltRad,
      isClicking,
      clickProgress,
      clickStyle: cursorStyle.clickEffectStyle,
      assetID: cursorStyle.assetID,
      size: cursorStyle.size,
      color: config.cursorColor,
      outlineColor: config.cursorOutlineColor,
      clickOpacity: cursorStyle.clickOpacity,
      clickScale: cursorStyle.clickScale,
    }
  }

  return {
    zoomScale,
    focusX: clampedFocus.x,
    focusY: clampedFocus.y,
    activeZoomSource,
    viewportRect,
    cursor,
  }
}
