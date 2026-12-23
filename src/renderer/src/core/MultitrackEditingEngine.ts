/**
 * Stage 6 多轨剪辑核心纯逻辑与画中画 Canvas2D 渲染引擎（覆盖 D1 / D2 / D3 / D5 / D6 / D7 / D8 / D9）。
 *
 * 约定：
 * - 纯数据变换函数全部保持不可变（不修改入参，深拷贝隔离）。
 * - 不修改上游 ProjectTimeline.ts 常量，保护原有 verify-editing 断言。
 */

import type {
  ProjectMediaItem,
  TimelineTrackDefinition,
} from '../../../project-types'
import {
  FULL_RECORDING_SEGMENT_ID,
  MAXIMUM_PLAYBACK_RATE,
  randomUUID,
  type ProjectTimeline,
} from './ProjectTimeline'

// ---------------------------------------------------------------- 通用工具

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(Math.max(value, min), max)
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function deepClone<T>(value: T): T {
  if (value === undefined || value === null) return value
  return JSON.parse(JSON.stringify(value)) as T
}

// ---------------------------------------------------------------- D3：定格帧（Freeze Frame）

export interface FreezeFrameItem {
  id: string
  outputStart: number
  sourceTime: number
  holdDuration: number
  label: string
}

const FREEZE_RIPPLE_EPS = 1e-4

export function insertFreezeFrame(
  freezes: FreezeFrameItem[],
  tracks: TimelineTrackDefinition[],
  input: {
    outputStart: number
    sourceTime: number
    holdDuration: number
    label?: string
  }
): { freezes: FreezeFrameItem[]; tracks: TimelineTrackDefinition[] } {
  const holdDuration = finiteOr(input.holdDuration, 0)
  const outputStart = Math.max(0, finiteOr(input.outputStart, 0))
  const sourceTime = Math.max(0, finiteOr(input.sourceTime, 0))

  if (holdDuration <= 0) {
    return {
      freezes: freezes.map(f => ({ ...f })),
      tracks: tracks.map(t => ({
        ...t,
        clips: t.clips.map(c => ({ ...c })),
      })),
    }
  }

  const label =
    typeof input.label === 'string' && input.label.trim().length > 0
      ? input.label.trim()
      : `定格 ${sourceTime.toFixed(2)}s`

  const newFreeze: FreezeFrameItem = {
    id: `freeze-${randomUUID()}`,
    outputStart,
    sourceTime,
    holdDuration,
    label,
  }

  // 波纹顺移位于插入点及之后的既有定格帧，避免输出时间轴区间重叠
  const shiftedFreezes: FreezeFrameItem[] = freezes.map(f =>
    f.outputStart >= outputStart - FREEZE_RIPPLE_EPS
      ? { ...f, outputStart: f.outputStart + holdDuration }
      : { ...f }
  )
  shiftedFreezes.push(newFreeze)
  shiftedFreezes.sort((a, b) => a.outputStart - b.outputStart)

  // 波纹顺移所有未锁定轨道上 outputStart >= input.outputStart - 1e-4 的片段；锁定轨道保持不动
  const nextTracks: TimelineTrackDefinition[] = tracks.map(track => {
    if (track.locked) {
      return {
        ...track,
        clips: track.clips.map(clip => ({ ...clip })),
      }
    }
    return {
      ...track,
      clips: track.clips.map(clip =>
        clip.outputStart >= outputStart - FREEZE_RIPPLE_EPS
          ? { ...clip, outputStart: clip.outputStart + holdDuration }
          : { ...clip }
      ),
    }
  })

  return {
    freezes: shiftedFreezes,
    tracks: nextTracks,
  }
}

export function totalFreezeDuration(freezes: FreezeFrameItem[]): number {
  let total = 0
  for (const f of freezes) {
    if (Number.isFinite(f.holdDuration) && f.holdDuration > 0) {
      total += f.holdDuration
    }
  }
  return total
}

export function mapOutputTimeThroughFreezes(
  outputTime: number,
  freezes: FreezeFrameItem[]
): {
  baseOutputTime: number
  frozen: boolean
  freezeSourceTime: number | null
  activeFreezeId: string | null
} {
  const t = Math.max(0, finiteOr(outputTime, 0))
  if (!freezes.length) {
    return {
      baseOutputTime: t,
      frozen: false,
      freezeSourceTime: null,
      activeFreezeId: null,
    }
  }

  const sorted = freezes
    .filter(
      f =>
        Number.isFinite(f.outputStart) &&
        Number.isFinite(f.holdDuration) &&
        f.holdDuration > 0
    )
    .slice()
    .sort((a, b) => a.outputStart - b.outputStart)

  let accumulatedHold = 0
  const boundaryEps = 1e-9

  for (const f of sorted) {
    const freezeStart = Math.max(0, f.outputStart)
    const freezeEnd = freezeStart + f.holdDuration

    if (t < freezeStart - boundaryEps) {
      break
    }
    if (t <= freezeEnd + boundaryEps) {
      return {
        baseOutputTime: Math.max(0, freezeStart - accumulatedHold),
        frozen: true,
        freezeSourceTime: Math.max(0, finiteOr(f.sourceTime, 0)),
        activeFreezeId: f.id,
      }
    }
    accumulatedHold += f.holdDuration
  }

  return {
    baseOutputTime: Math.max(0, t - accumulatedHold),
    frozen: false,
    freezeSourceTime: null,
    activeFreezeId: null,
  }
}

// ---------------------------------------------------------------- D5：时间线磁性吸附

export interface SnapCandidate {
  time: number
  source: 'playhead' | 'clipStart' | 'clipEnd' | 'marker' | 'zero'
}

export interface MagneticSnapResult {
  time: number
  snapped: boolean
  guideTime: number | null
  snappedTo: SnapCandidate['source'] | null
}

const SNAP_SOURCE_PRIORITY: Record<SnapCandidate['source'], number> = {
  playhead: 0,
  clipStart: 1,
  clipEnd: 2,
  marker: 3,
  zero: 4,
}

export function computeMagneticSnap(
  rawTime: number,
  candidates: SnapCandidate[],
  thresholdSec: number,
  enabled: boolean
): MagneticSnapResult {
  const clampedRaw = Math.max(0, finiteOr(rawTime, 0))
  if (
    !enabled ||
    !Number.isFinite(thresholdSec) ||
    thresholdSec <= 0 ||
    candidates.length === 0
  ) {
    return {
      time: clampedRaw,
      snapped: false,
      guideTime: null,
      snappedTo: null,
    }
  }

  let best: SnapCandidate | null = null
  let bestDist = Infinity

  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.time) || candidate.time < 0) continue
    const dist = Math.abs(clampedRaw - candidate.time)
    if (dist > thresholdSec + 1e-9) continue

    if (
      best === null ||
      dist < bestDist - 1e-9 ||
      (Math.abs(dist - bestDist) <= 1e-9 &&
        SNAP_SOURCE_PRIORITY[candidate.source] < SNAP_SOURCE_PRIORITY[best.source])
    ) {
      best = candidate
      bestDist = dist
    }
  }

  if (best === null) {
    return {
      time: clampedRaw,
      snapped: false,
      guideTime: null,
      snappedTo: null,
    }
  }

  const targetTime = Math.max(0, best.time)
  return {
    time: targetTime,
    snapped: true,
    guideTime: targetTime,
    snappedTo: best.source,
  }
}

// ---------------------------------------------------------------- D6 / D7：画中画、蒙版与人像美化

export type PipMaskShape = 'rect' | 'rounded' | 'circle' | 'ellipse'

export interface PipOverlayConfig {
  id: string
  enabled: boolean
  mediaId: string
  label: string
  /** R08：标记该画中画是否来自同录摄像头轨（用于应用 D10 cameraOffsetMs 音画校准与轨道联动） */
  isCamera?: boolean
  x: number
  y: number
  width: number
  height: number
  startTime: number
  endTime: number
  zIndex: number
  maskShape: PipMaskShape
  cornerRadius: number
  borderWidth: number
  borderColor: string
  beautyEnabled: boolean
  beautySmooth: number
  beautyBrighten: number
  beautyWarmth: number
}

export const DEFAULT_PIP_CONFIG: Omit<PipOverlayConfig, 'id' | 'mediaId'> = {
  enabled: true,
  label: '画中画',
  x: 0.72,
  y: 0.66,
  width: 0.24,
  height: 0.26,
  startTime: 0,
  endTime: 3600,
  zIndex: 1,
  maskShape: 'rounded',
  cornerRadius: 18,
  borderWidth: 3,
  borderColor: '#ffffff',
  beautyEnabled: false,
  beautySmooth: 0.45,
  beautyBrighten: 0.25,
  beautyWarmth: 0.2,
}

const VALID_MASK_SHAPES: ReadonlySet<PipMaskShape> = new Set([
  'rect',
  'rounded',
  'circle',
  'ellipse',
])

export function sanitizePipOverlays(raw: unknown): PipOverlayConfig[] {
  if (!Array.isArray(raw)) return []

  const result: PipOverlayConfig[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>

    const id =
      typeof rec.id === 'string' && rec.id.trim().length > 0
        ? rec.id.trim()
        : `pip-${randomUUID()}`
    const mediaId = typeof rec.mediaId === 'string' ? rec.mediaId.trim() : ''
    const label =
      typeof rec.label === 'string' && rec.label.trim().length > 0
        ? rec.label.trim()
        : DEFAULT_PIP_CONFIG.label

    const startTime = Math.max(0, finiteOr(rec.startTime, DEFAULT_PIP_CONFIG.startTime))
    const endTime = Math.max(
      startTime,
      finiteOr(rec.endTime, Math.max(startTime, DEFAULT_PIP_CONFIG.endTime))
    )

    const maskShape: PipMaskShape =
      typeof rec.maskShape === 'string' &&
      VALID_MASK_SHAPES.has(rec.maskShape as PipMaskShape)
        ? (rec.maskShape as PipMaskShape)
        : DEFAULT_PIP_CONFIG.maskShape

    const borderColor =
      typeof rec.borderColor === 'string' && rec.borderColor.trim().length > 0
        ? rec.borderColor.trim()
        : DEFAULT_PIP_CONFIG.borderColor

    result.push({
      id,
      enabled:
        typeof rec.enabled === 'boolean' ? rec.enabled : DEFAULT_PIP_CONFIG.enabled,
      mediaId,
      label,
      ...(typeof rec.isCamera === 'boolean' ? { isCamera: rec.isCamera } : {}),
      x: clamp(finiteOr(rec.x, DEFAULT_PIP_CONFIG.x), 0, 1),
      y: clamp(finiteOr(rec.y, DEFAULT_PIP_CONFIG.y), 0, 1),
      width: clamp(finiteOr(rec.width, DEFAULT_PIP_CONFIG.width), 0.05, 1),
      height: clamp(finiteOr(rec.height, DEFAULT_PIP_CONFIG.height), 0.05, 1),
      startTime,
      endTime,
      zIndex: finiteOr(rec.zIndex, i + 1),
      maskShape,
      cornerRadius: clamp(
        finiteOr(rec.cornerRadius, DEFAULT_PIP_CONFIG.cornerRadius),
        0,
        240
      ),
      borderWidth: clamp(
        finiteOr(rec.borderWidth, DEFAULT_PIP_CONFIG.borderWidth),
        0,
        40
      ),
      borderColor,
      beautyEnabled:
        typeof rec.beautyEnabled === 'boolean'
          ? rec.beautyEnabled
          : DEFAULT_PIP_CONFIG.beautyEnabled,
      beautySmooth: clamp(
        finiteOr(rec.beautySmooth, DEFAULT_PIP_CONFIG.beautySmooth),
        0,
        1
      ),
      beautyBrighten: clamp(
        finiteOr(rec.beautyBrighten, DEFAULT_PIP_CONFIG.beautyBrighten),
        0,
        1
      ),
      beautyWarmth: clamp(
        finiteOr(rec.beautyWarmth, DEFAULT_PIP_CONFIG.beautyWarmth),
        0,
        1
      ),
    })
  }

  return result
}

/**
 * R08/D10：计算画中画视频源在给定输出时刻的精确采样时刻。
 * 符号约定与 FFmpeg adelay/atrim 一致：
 * - cameraOffsetMs > 0：摄像头画面整体后移（延迟），因此在输出时刻 t 需采样更早的源时刻 `t - offset`；
 * - cameraOffsetMs < 0：摄像头画面整体前移（提前），因此在输出时刻 t 需采样更晚的源时刻 `t + |offset|`。
 */
export function computePipSourceTime(
  outputTime: number,
  pip: Pick<PipOverlayConfig, 'startTime' | 'isCamera'>,
  cameraOffsetMs = 0,
  isCameraOverride?: boolean
): number {
  const isCam = isCameraOverride ?? Boolean(pip.isCamera)
  const clampedOffsetMs =
    isCam && Number.isFinite(cameraOffsetMs)
      ? Math.min(2000, Math.max(-2000, cameraOffsetMs))
      : 0
  return Math.max(0, outputTime - pip.startTime - clampedOffsetMs / 1000)
}

type ScratchCanvas = OffscreenCanvas | HTMLCanvasElement
type ScratchContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D

interface PipScratchBuffers {
  rawCanvas: ScratchCanvas
  rawCtx: ScratchContext
  beautyCanvas: ScratchCanvas
  beautyCtx: ScratchContext
}

let cachedScratch: PipScratchBuffers | null = null

function createScratchCanvas(width: number, height: number): ScratchCanvas | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height)
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
  }
  return null
}

function getScratchBuffers(width: number, height: number): PipScratchBuffers | null {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))

  if (!cachedScratch) {
    const rawCanvas = createScratchCanvas(w, h)
    const beautyCanvas = createScratchCanvas(w, h)
    if (!rawCanvas || !beautyCanvas) return null
    const rawCtx = rawCanvas.getContext('2d') as ScratchContext | null
    const beautyCtx = beautyCanvas.getContext('2d') as ScratchContext | null
    if (!rawCtx || !beautyCtx) return null
    cachedScratch = { rawCanvas, rawCtx, beautyCanvas, beautyCtx }
  } else {
    if (cachedScratch.rawCanvas.width !== w || cachedScratch.rawCanvas.height !== h) {
      cachedScratch.rawCanvas.width = w
      cachedScratch.rawCanvas.height = h
    }
    if (
      cachedScratch.beautyCanvas.width !== w ||
      cachedScratch.beautyCanvas.height !== h
    ) {
      cachedScratch.beautyCanvas.width = w
      cachedScratch.beautyCanvas.height = h
    }
  }

  return cachedScratch
}

function traceRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.min(Math.max(0, radius), w / 2, h / 2)
  ctx.beginPath()
  if (r <= 0.01) {
    ctx.rect(x, y, w, h)
  } else {
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
  }
  ctx.closePath()
}

function tracePipMaskPath(
  ctx: CanvasRenderingContext2D,
  shape: PipMaskShape,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  cornerRadiusPx: number
): { drawX: number; drawY: number; drawW: number; drawH: number } {
  if (shape === 'circle') {
    const diameter = Math.min(boxW, boxH)
    const radius = diameter / 2
    const cx = boxX + boxW / 2
    const cy = boxY + boxH / 2
    ctx.beginPath()
    ctx.arc(cx, cy, radius, 0, Math.PI * 2)
    ctx.closePath()
    return {
      drawX: cx - radius,
      drawY: cy - radius,
      drawW: diameter,
      drawH: diameter,
    }
  }

  if (shape === 'ellipse') {
    const cx = boxX + boxW / 2
    const cy = boxY + boxH / 2
    ctx.beginPath()
    ctx.ellipse(cx, cy, boxW / 2, boxH / 2, 0, 0, Math.PI * 2)
    ctx.closePath()
    return { drawX: boxX, drawY: boxY, drawW: boxW, drawH: boxH }
  }

  if (shape === 'rounded') {
    traceRoundedRectPath(ctx, boxX, boxY, boxW, boxH, cornerRadiusPx)
    return { drawX: boxX, drawY: boxY, drawW: boxW, drawH: boxH }
  }

  ctx.beginPath()
  ctx.rect(boxX, boxY, boxW, boxH)
  ctx.closePath()
  return { drawX: boxX, drawY: boxY, drawW: boxW, drawH: boxH }
}

function computeCoverCrop(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): { sx: number; sy: number; sw: number; sh: number } {
  const srcAspect = srcW / srcH
  const dstAspect = dstW / dstH

  if (srcAspect > dstAspect) {
    const sh = srcH
    const sw = srcH * dstAspect
    return { sx: (srcW - sw) / 2, sy: 0, sw, sh }
  }
  const sw = srcW
  const sh = srcW / dstAspect
  return { sx: 0, sy: (srcH - sh) / 2, sw, sh }
}

export function renderPipOverlays(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  styleScale: number,
  outputTime: number,
  pips: PipOverlayConfig[],
  mediaSources: Map<
    string,
    { source: CanvasImageSource; width: number; height: number }
  >
): void {
  if (canvasW <= 0 || canvasH <= 0 || pips.length === 0) return
  const scale = Number.isFinite(styleScale) && styleScale > 0 ? styleScale : 1
  const timeEps = 1e-4

  const active = pips
    .map((pip, index) => ({ pip, index }))
    .filter(
      ({ pip }) =>
        pip.enabled &&
        outputTime >= pip.startTime - timeEps &&
        outputTime <= pip.endTime + timeEps &&
        mediaSources.has(pip.mediaId)
    )
    .sort((a, b) =>
      a.pip.zIndex !== b.pip.zIndex ? a.pip.zIndex - b.pip.zIndex : a.index - b.index
    )

  for (const { pip } of active) {
    const media = mediaSources.get(pip.mediaId)
    if (!media || media.width <= 0 || media.height <= 0) continue

    const isPixelCoords = pip.width > 1.5 || pip.height > 1.5
    const boxX = isPixelCoords ? pip.x : pip.x * canvasW
    const boxY = isPixelCoords ? pip.y : pip.y * canvasH
    const boxW = Math.max(1, isPixelCoords ? pip.width : pip.width * canvasW)
    const boxH = Math.max(1, isPixelCoords ? pip.height : pip.height * canvasH)
    const cornerRadiusPx = Math.max(0, pip.cornerRadius * scale)

    // 1. 蒙版裁切并绘制画面
    ctx.save()
    const { drawX, drawY, drawW, drawH } = tracePipMaskPath(
      ctx,
      pip.maskShape,
      boxX,
      boxY,
      boxW,
      boxH,
      cornerRadiusPx
    )
    ctx.clip()

    const crop = computeCoverCrop(media.width, media.height, drawW, drawH)

    if (!pip.beautyEnabled) {
      // D7 契约：关闭美化时零滤镜直绘原素材，确保 100% 恢复原素材像素
      ctx.filter = 'none'
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      ctx.drawImage(
        media.source,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        drawX,
        drawY,
        drawW,
        drawH
      )
    } else {
      const smooth = clamp(pip.beautySmooth, 0, 1)
      const brighten = clamp(pip.beautyBrighten, 0, 1)
      const warmth = clamp(pip.beautyWarmth, 0, 1)

      const brightnessVal = (1 + brighten * 0.18).toFixed(4)
      const contrastVal = (1 - smooth * 0.08).toFixed(4)
      const saturateVal = (1 + warmth * 0.16).toFixed(4)
      const toneFilter = `brightness(${brightnessVal}) contrast(${contrastVal}) saturate(${saturateVal})`
      const blurPx = (1.5 + smooth * 4.5).toFixed(2)

      const buffers = getScratchBuffers(drawW, drawH)
      if (buffers) {
        const bw = buffers.rawCanvas.width
        const bh = buffers.rawCanvas.height
        const { rawCtx, beautyCtx, rawCanvas, beautyCanvas } = buffers

        // 1) 在离屏 rawCanvas 绘制无滤镜 cover 原图
        rawCtx.save()
        rawCtx.setTransform(1, 0, 0, 1, 0, 0)
        rawCtx.filter = 'none'
        rawCtx.globalAlpha = 1
        rawCtx.globalCompositeOperation = 'source-over'
        rawCtx.clearRect(0, 0, bw, bh)
        rawCtx.drawImage(
          media.source,
          crop.sx,
          crop.sy,
          crop.sw,
          crop.sh,
          0,
          0,
          bw,
          bh
        )
        rawCtx.restore()

        // 2) 柔和亮度/对比度/饱和度基底层
        beautyCtx.save()
        beautyCtx.setTransform(1, 0, 0, 1, 0, 0)
        beautyCtx.clearRect(0, 0, bw, bh)
        beautyCtx.globalAlpha = 1
        beautyCtx.globalCompositeOperation = 'source-over'
        beautyCtx.filter = toneFilter
        beautyCtx.drawImage(rawCanvas, 0, 0, bw, bh)
        beautyCtx.restore()

        // 3) 低不透明度柔和磨皮虚化层
        if (smooth > 0.001) {
          beautyCtx.save()
          beautyCtx.setTransform(1, 0, 0, 1, 0, 0)
          beautyCtx.globalCompositeOperation = 'source-over'
          beautyCtx.globalAlpha = smooth * 0.38
          beautyCtx.filter = `blur(${blurPx}px)`
          beautyCtx.drawImage(rawCanvas, 0, 0, bw, bh)
          beautyCtx.restore()
        }

        // 4) 微暖红润肤色提亮层
        if (warmth > 0.001) {
          beautyCtx.save()
          beautyCtx.setTransform(1, 0, 0, 1, 0, 0)
          beautyCtx.filter = 'none'
          beautyCtx.globalCompositeOperation = 'soft-light'
          beautyCtx.globalAlpha = warmth * 0.22
          beautyCtx.fillStyle = 'rgb(255, 210, 186)'
          beautyCtx.fillRect(0, 0, bw, bh)
          beautyCtx.globalCompositeOperation = 'source-over'
          beautyCtx.globalAlpha = warmth * 0.1
          beautyCtx.fillStyle = 'rgb(255, 224, 202)'
          beautyCtx.fillRect(0, 0, bw, bh)
          beautyCtx.restore()
        }

        // 5) 回绘到主画布裁切区域
        ctx.filter = 'none'
        ctx.globalAlpha = 1
        ctx.globalCompositeOperation = 'source-over'
        ctx.drawImage(beautyCanvas, drawX, drawY, drawW, drawH)
      } else {
        // 无离屏画布环境时的直接降级路径
        ctx.save()
        ctx.filter = toneFilter
        ctx.drawImage(
          media.source,
          crop.sx,
          crop.sy,
          crop.sw,
          crop.sh,
          drawX,
          drawY,
          drawW,
          drawH
        )
        ctx.restore()

        if (smooth > 0.001) {
          ctx.save()
          ctx.globalAlpha = smooth * 0.38
          ctx.filter = `blur(${blurPx}px)`
          ctx.drawImage(
            media.source,
            crop.sx,
            crop.sy,
            crop.sw,
            crop.sh,
            drawX,
            drawY,
            drawW,
            drawH
          )
          ctx.restore()
        }

        if (warmth > 0.001) {
          ctx.save()
          ctx.filter = 'none'
          ctx.globalCompositeOperation = 'soft-light'
          ctx.globalAlpha = warmth * 0.22
          ctx.fillStyle = 'rgb(255, 210, 186)'
          ctx.fillRect(drawX, drawY, drawW, drawH)
          ctx.globalCompositeOperation = 'source-over'
          ctx.globalAlpha = warmth * 0.1
          ctx.fillStyle = 'rgb(255, 224, 202)'
          ctx.fillRect(drawX, drawY, drawW, drawH)
          ctx.restore()
        }
      }
    }

    ctx.restore()

    // 2. 蒙版边缘平滑描边
    const borderPx = Math.max(0, pip.borderWidth * scale)
    if (borderPx > 0.05) {
      ctx.save()
      tracePipMaskPath(
        ctx,
        pip.maskShape,
        boxX,
        boxY,
        boxW,
        boxH,
        cornerRadiusPx
      )
      ctx.lineWidth = borderPx
      ctx.strokeStyle = pip.borderColor || '#ffffff'
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.stroke()
      ctx.restore()
    }
  }
}

// ---------------------------------------------------------------- D8：特效复制粘贴（深拷贝隔离）

export type EffectCopyGroup =
  | 'canvasStyle'
  | 'screenMotion'
  | 'smartMotion'
  | 'visualEffects'
  | 'pipOverlays'

export interface CopiedEffectsPayload {
  copiedAt: string
  sourceClipId?: string
  /** R10：源片段在输出轴上的起止区间，用于多目标片段粘贴时的时间校准 */
  sourceWindow?: { start: number; end: number }
  groups: EffectCopyGroup[]
  data: Partial<Record<EffectCopyGroup, unknown>>
}

export interface SegmentEffectOverride {
  canvasStyle?: unknown
  screenMotion?: unknown
  smartMotion?: unknown
  visualEffects?: unknown
  pipOverlays?: PipOverlayConfig[]
}

export type SegmentEffectsMap = Record<string, SegmentEffectOverride>

const VALID_EFFECT_GROUPS: ReadonlySet<EffectCopyGroup> = new Set([
  'canvasStyle',
  'screenMotion',
  'smartMotion',
  'visualEffects',
  'pipOverlays',
])

export function copySelectedEffects(
  source: Record<EffectCopyGroup, unknown>,
  groups: EffectCopyGroup[],
  sourceClipId?: string,
  sourceWindow?: { start: number; end: number }
): CopiedEffectsPayload {
  const uniqueGroups: EffectCopyGroup[] = []
  const seen = new Set<EffectCopyGroup>()
  const data: Partial<Record<EffectCopyGroup, unknown>> = {}

  for (const group of groups) {
    if (!VALID_EFFECT_GROUPS.has(group) || seen.has(group)) continue
    seen.add(group)
    uniqueGroups.push(group)
    if (source[group] !== undefined) {
      data[group] = deepClone(source[group])
    }
  }

  return {
    copiedAt: new Date().toISOString(),
    ...(sourceClipId !== undefined ? { sourceClipId } : {}),
    ...(sourceWindow ? { sourceWindow: { start: sourceWindow.start, end: sourceWindow.end } } : {}),
    groups: uniqueGroups,
    data,
  }
}

function calibrateTimedList<T extends { id?: string; startTime: number; endTime: number }>(
  items: T[] | undefined,
  srcWindow: { start: number; end: number },
  dstWindow: { start: number; end: number },
  targetTag: string
): T[] {
  if (!Array.isArray(items)) return []
  const dstSpan = Math.max(0.05, dstWindow.end - dstWindow.start)
  return items.map((item, idx) => {
    const relStart = item.startTime - srcWindow.start
    const relEnd = item.endTime - srcWindow.start
    const origDur = Math.max(0.05, relEnd - relStart)
    const nextStart = clamp(dstWindow.start + Math.max(0, relStart), dstWindow.start, dstWindow.end)
    const nextEnd = clamp(nextStart + Math.min(origDur, dstSpan), nextStart + 0.02, dstWindow.end)
    return {
      ...deepClone(item),
      ...(item.id ? { id: `${item.id}_${targetTag}_${idx}` } : {}),
      startTime: Number(nextStart.toFixed(4)),
      endTime: Number(nextEnd.toFixed(4)),
    }
  })
}

function calibrateGroupForTargetSegment(
  group: EffectCopyGroup,
  rawData: unknown,
  srcWindow: { start: number; end: number },
  dstWindow: { start: number; end: number },
  targetId: string
): unknown {
  const cloned = deepClone(rawData)
  const tag = targetId.slice(0, 8)
  if (group === 'visualEffects' && cloned && typeof cloned === 'object') {
    const vfx = cloned as Record<string, unknown>
    return {
      ...vfx,
      privacyMasks: calibrateTimedList(vfx.privacyMasks as { id?: string; startTime: number; endTime: number }[] | undefined, srcWindow, dstWindow, tag),
      spotlights: calibrateTimedList(vfx.spotlights as { id?: string; startTime: number; endTime: number }[] | undefined, srcWindow, dstWindow, tag),
      annotations: calibrateTimedList(vfx.annotations as { id?: string; startTime: number; endTime: number }[] | undefined, srcWindow, dstWindow, tag),
      textOverlays: calibrateTimedList(vfx.textOverlays as { id?: string; startTime: number; endTime: number }[] | undefined, srcWindow, dstWindow, tag),
      htmlMotions: calibrateTimedList(vfx.htmlMotions as { id?: string; startTime: number; endTime: number }[] | undefined, srcWindow, dstWindow, tag),
    }
  }
  if (group === 'pipOverlays' && Array.isArray(cloned)) {
    return calibrateTimedList(cloned as PipOverlayConfig[], srcWindow, dstWindow, tag)
  }
  return cloned
}

/**
 * R10：按所选效果组将已复制特效批量粘贴到多个目标片段，自动按目标片段输出区间校准时间并彻底深拷贝隔离。
 * 一次调用返回完整的新 `SegmentEffectsMap`，便于 `store.updateDocument` 单步撤销恢复所有目标片段。
 */
export function pasteEffectsToTargetSegments(
  existingMap: SegmentEffectsMap | undefined,
  payload: CopiedEffectsPayload,
  selectedGroups: EffectCopyGroup[],
  targets: Array<{ id: string; start: number; end: number }>,
  fallbackSourceWindow?: { start: number; end: number }
): SegmentEffectsMap {
  const nextMap: SegmentEffectsMap = existingMap ? deepClone(existingMap) : {}
  const allowed = new Set(selectedGroups.filter(g => VALID_EFFECT_GROUPS.has(g)))
  if (allowed.size === 0 || targets.length === 0) return nextMap
  const srcWin = payload.sourceWindow ?? fallbackSourceWindow ?? { start: 0, end: 1 }

  for (const target of targets) {
    if (!target.id) continue
    const prevOverride: SegmentEffectOverride = nextMap[target.id] ? deepClone(nextMap[target.id]) : {}
    for (const group of payload.groups) {
      if (!allowed.has(group)) continue
      if (payload.data[group] === undefined) continue
      const calibrated = calibrateGroupForTargetSegment(
        group,
        payload.data[group],
        srcWin,
        { start: target.start, end: target.end },
        target.id
      )
      ;(prevOverride as Record<string, unknown>)[group] = calibrated
    }
    nextMap[target.id] = prevOverride
  }
  return nextMap
}

/** R10：在给定片段 ID 处解析最终生效的效果（优先片段级覆盖，缺省回落工程全局配置）。 */
export function resolveSegmentEffectsAt<T extends {
  canvasStyle: unknown
  screenMotion: unknown
  smartMotion: unknown
  visualEffects: unknown
  pipOverlays: PipOverlayConfig[]
}>(
  base: T,
  segmentEffects: SegmentEffectsMap | undefined,
  segmentId: string | null | undefined
): T {
  if (!segmentId || !segmentEffects) return base
  const ov = segmentEffects[segmentId]
  if (!ov) return base
  const globalMasks = (base.visualEffects as { privacyMasks?: unknown[] } | null)?.privacyMasks
  const local = ov.visualEffects as { privacyMasks?: unknown[] } | undefined
  const visualEffects = local && globalMasks?.length
    ? { ...local, privacyMasks: [...globalMasks, ...(local.privacyMasks ?? [])] }
    : local ?? base.visualEffects
  return {
    ...base,
    canvasStyle: ov.canvasStyle ?? base.canvasStyle,
    screenMotion: ov.screenMotion ?? base.screenMotion,
    smartMotion: ov.smartMotion ?? base.smartMotion,
    visualEffects,
    pipOverlays: Array.isArray(ov.pipOverlays) ? ov.pipOverlays : base.pipOverlays,
  }
}

export function applyCopiedEffects<T extends Record<string, unknown>>(
  target: T,
  payload: CopiedEffectsPayload,
  selectedGroups?: EffectCopyGroup[]
): T {
  const next = deepClone(target) as Record<string, unknown>
  const allowedSet = selectedGroups ? new Set(selectedGroups) : null

  for (const group of payload.groups) {
    if (!VALID_EFFECT_GROUPS.has(group)) continue
    if (allowedSet && !allowedSet.has(group)) continue
    if (payload.data[group] !== undefined) {
      next[group] = deepClone(payload.data[group])
    }
  }

  return next as T
}

// ---------------------------------------------------------------- D9：慢动作（< 1×）与可编辑变速曲线

export interface SpeedCurvePoint {
  sourceTime: number
  rate: number
}

export interface SpeedCurveConfig {
  enabled: boolean
  points: SpeedCurvePoint[]
}

export const EXTENDED_MIN_PLAYBACK_RATE = 0.25
export const SPEED_CURVE_MIN_RATE = 0.25
export const SPEED_CURVE_MAX_RATE = 8.0

export function setSegmentExtendedRate(
  timeline: ProjectTimeline,
  segmentId: string,
  rate: number,
  fullSourceDuration: number
): ProjectTimeline {
  if (!Number.isFinite(rate)) return timeline
  const nextRate = clamp(rate, EXTENDED_MIN_PLAYBACK_RATE, MAXIMUM_PLAYBACK_RATE)

  if (timeline.sourceSequence.kind === 'fullRecording') {
    if (segmentId !== FULL_RECORDING_SEGMENT_ID) return timeline
    const duration = Math.max(0, finiteOr(fullSourceDuration, 0))
    if (duration <= 0) return timeline
    return {
      ...timeline,
      sourceSequence: {
        kind: 'edited',
        segments: [
          {
            id: FULL_RECORDING_SEGMENT_ID,
            sourceStart: 0,
            sourceDuration: duration,
            playbackRate: nextRate,
          },
        ],
      },
    }
  }

  let matched = false
  const nextSegments = timeline.sourceSequence.segments.map(seg => {
    if (seg.id !== segmentId) return { ...seg }
    matched = true
    return { ...seg, playbackRate: nextRate }
  })

  if (!matched) return timeline

  return {
    ...timeline,
    sourceSequence: {
      kind: 'edited',
      segments: nextSegments,
    },
  }
}

export function sanitizeSpeedCurve(
  points: SpeedCurvePoint[],
  sourceDuration: number
): SpeedCurvePoint[] {
  const duration = Math.max(0, finiteOr(sourceDuration, 0))
  if (duration <= 0) {
    return [{ sourceTime: 0, rate: 1 }]
  }

  const normalized = points
    .filter(
      p =>
        p !== null &&
        typeof p === 'object' &&
        Number.isFinite(p.sourceTime) &&
        Number.isFinite(p.rate)
    )
    .map(p => ({
      sourceTime: clamp(p.sourceTime, 0, duration),
      rate: clamp(p.rate, SPEED_CURVE_MIN_RATE, SPEED_CURVE_MAX_RATE),
    }))
    .sort((a, b) => a.sourceTime - b.sourceTime)

  const deduped: SpeedCurvePoint[] = []
  for (const pt of normalized) {
    const prev = deduped[deduped.length - 1]
    if (prev && Math.abs(pt.sourceTime - prev.sourceTime) < 1e-6) {
      prev.rate = pt.rate
    } else {
      deduped.push({ ...pt })
    }
  }

  if (deduped.length === 0) {
    return [
      { sourceTime: 0, rate: 1 },
      { sourceTime: duration, rate: 1 },
    ]
  }

  if (deduped[0].sourceTime > 1e-6) {
    deduped.unshift({ sourceTime: 0, rate: deduped[0].rate })
  } else {
    deduped[0].sourceTime = 0
  }

  const last = deduped[deduped.length - 1]
  if (last.sourceTime < duration - 1e-6) {
    deduped.push({ sourceTime: duration, rate: last.rate })
  } else {
    last.sourceTime = duration
  }

  return deduped
}

function evaluateSanitizedCurveRate(
  sourceTime: number,
  curve: SpeedCurvePoint[],
  sourceDuration: number
): number {
  if (curve.length === 0) return 1
  if (curve.length === 1) return curve[0].rate

  const s = clamp(sourceTime, 0, Math.max(0, sourceDuration))
  if (s <= curve[0].sourceTime) return curve[0].rate
  const lastIdx = curve.length - 1
  if (s >= curve[lastIdx].sourceTime) return curve[lastIdx].rate

  let lo = 0
  let hi = lastIdx
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (curve[mid].sourceTime <= s) {
      lo = mid
    } else {
      hi = mid
    }
  }

  const a = curve[lo]
  const b = curve[hi]
  const span = b.sourceTime - a.sourceTime
  if (span <= 1e-9) return b.rate
  const ratio = (s - a.sourceTime) / span
  return a.rate + (b.rate - a.rate) * ratio
}

export function evaluateSpeedCurveRateAtSource(
  sourceTime: number,
  points: SpeedCurvePoint[],
  sourceDuration: number
): number {
  const duration = Math.max(0, finiteOr(sourceDuration, 0))
  const curve = sanitizeSpeedCurve(points, duration)
  return evaluateSanitizedCurveRate(finiteOr(sourceTime, 0), curve, duration)
}

interface CurveIntegralTable {
  duration: number
  steps: number
  ds: number
  cumOut: Float64Array
}

function buildCurveIntegralTable(
  sourceDuration: number,
  points: SpeedCurvePoint[],
  steps: number
): CurveIntegralTable {
  const duration = Math.max(0, finiteOr(sourceDuration, 0))
  const n = Math.max(1, Math.floor(finiteOr(steps, 400)))
  const cumOut = new Float64Array(n + 1)

  if (duration <= 0) {
    return { duration: 0, steps: n, ds: 0, cumOut }
  }

  const curve = sanitizeSpeedCurve(points, duration)
  const ds = duration / n
  let prevInvRate = 1 / evaluateSanitizedCurveRate(0, curve, duration)

  for (let i = 1; i <= n; i++) {
    const s = i === n ? duration : i * ds
    const invRate = 1 / evaluateSanitizedCurveRate(s, curve, duration)
    cumOut[i] = cumOut[i - 1] + 0.5 * (prevInvRate + invRate) * ds
    prevInvRate = invRate
  }

  return { duration, steps: n, ds, cumOut }
}

export function integrateSpeedCurveOutputDuration(
  sourceDuration: number,
  points: SpeedCurvePoint[],
  steps = 400
): number {
  const table = buildCurveIntegralTable(sourceDuration, points, steps)
  return table.cumOut[table.steps]
}

export function outputTimeForCurveSourceTime(
  sourceTime: number,
  sourceDuration: number,
  points: SpeedCurvePoint[],
  steps = 400
): number {
  const table = buildCurveIntegralTable(sourceDuration, points, steps)
  if (table.duration <= 0) return 0

  const s = clamp(finiteOr(sourceTime, 0), 0, table.duration)
  if (s <= 0) return 0
  if (s >= table.duration) return table.cumOut[table.steps]

  const pos = s / table.ds
  const idx = Math.min(table.steps - 1, Math.floor(pos))
  const frac = pos - idx
  return table.cumOut[idx] + (table.cumOut[idx + 1] - table.cumOut[idx]) * frac
}

export function sourceTimeForCurveOutputTime(
  outputTime: number,
  sourceDuration: number,
  points: SpeedCurvePoint[],
  steps = 400
): number {
  const table = buildCurveIntegralTable(sourceDuration, points, steps)
  if (table.duration <= 0) return 0

  const totalOut = table.cumOut[table.steps]
  if (totalOut <= 0) return 0

  const o = clamp(finiteOr(outputTime, 0), 0, totalOut)
  if (o <= 0) return 0
  if (o >= totalOut) return table.duration

  let lo = 0
  let hi = table.steps
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (table.cumOut[mid] <= o) {
      lo = mid
    } else {
      hi = mid
    }
  }

  const segOut = table.cumOut[hi] - table.cumOut[lo]
  const frac = segOut > 0 ? (o - table.cumOut[lo]) / segOut : 0
  return Math.min(table.duration, (lo + frac) * table.ds)
}

export function approximateSpeedCurveAsSegments(
  sourceDuration: number,
  points: SpeedCurvePoint[],
  sliceCount = 12
): { sourceStart: number; sourceDuration: number; playbackRate: number }[] {
  const duration = Math.max(0, finiteOr(sourceDuration, 0))
  if (duration <= 0) return []

  const slices = Math.max(1, Math.floor(finiteOr(sliceCount, 12)))
  const table = buildCurveIntegralTable(duration, points, Math.max(400, slices * 32))
  const sliceSrcDur = duration / slices
  const segments: {
    sourceStart: number
    sourceDuration: number
    playbackRate: number
  }[] = []

  const lookupOut = (s: number): number => {
    if (s <= 0) return 0
    if (s >= table.duration) return table.cumOut[table.steps]
    const pos = s / table.ds
    const idx = Math.min(table.steps - 1, Math.floor(pos))
    const frac = pos - idx
    return table.cumOut[idx] + (table.cumOut[idx + 1] - table.cumOut[idx]) * frac
  }

  for (let i = 0; i < slices; i++) {
    const start = i * sliceSrcDur
    const end = i === slices - 1 ? duration : (i + 1) * sliceSrcDur
    const srcDur = end - start
    const outDur = lookupOut(end) - lookupOut(start)
    const effectiveRate =
      outDur > 1e-9
        ? clamp(srcDur / outDur, SPEED_CURVE_MIN_RATE, SPEED_CURVE_MAX_RATE)
        : 1

    segments.push({
      sourceStart: start,
      sourceDuration: srcDur,
      playbackRate: effectiveRate,
    })
  }

  return segments
}

// ---------------------------------------------------------------- D1：多视频合轨导出段构建

export interface MultiSourceResolvedSegment {
  id: string
  mediaId: string
  mediaPath: string
  hasAudio: boolean
  sourceStart: number
  sourceDuration: number
  playbackRate: number
  outputStart: number
  outputEnd: number
}

export function resolveMultiSourceSegments(
  segments: {
    id: string
    sourceStart: number
    sourceDuration: number
    playbackRate: number
  }[],
  primaryMediaId: string | null,
  primaryClipSources: Record<string, string>,
  mediaPool: ProjectMediaItem[]
): MultiSourceResolvedSegment[] {
  const mediaById = new Map<string, ProjectMediaItem>()
  for (const item of mediaPool) {
    mediaById.set(item.id, item)
  }

  const primaryMedia =
    (primaryMediaId ? mediaById.get(primaryMediaId) : undefined) ??
    mediaPool.find(item => item.kind === 'video') ??
    mediaPool[0]

  const resolved: MultiSourceResolvedSegment[] = []
  let outputCursor = 0

  for (const seg of segments) {
    const mappedId = primaryClipSources[seg.id]
    const matchedMedia =
      (mappedId ? mediaById.get(mappedId) : undefined) ?? primaryMedia
    const mediaId = matchedMedia?.id ?? mappedId ?? primaryMediaId ?? ''
    const mediaPath = matchedMedia?.sourcePath ?? ''
    const hasAudio = matchedMedia?.hasAudio ?? false

    const sourceStart = Math.max(0, finiteOr(seg.sourceStart, 0))
    const sourceDuration = Math.max(0, finiteOr(seg.sourceDuration, 0))
    const playbackRate =
      Number.isFinite(seg.playbackRate) && seg.playbackRate > 0
        ? seg.playbackRate
        : 1

    const outputDuration = sourceDuration / playbackRate
    const outputStart = outputCursor
    const outputEnd = outputStart + outputDuration
    outputCursor = outputEnd

    resolved.push({
      id: seg.id,
      mediaId,
      mediaPath,
      hasAudio,
      sourceStart,
      sourceDuration,
      playbackRate,
      outputStart,
      outputEnd,
    })
  }

  return resolved
}
