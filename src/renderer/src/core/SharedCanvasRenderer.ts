/**
 * DogSC Windows — 统一预览与离线导出画面合成渲染器（C1 / C2 / C3 / C4 / H3 / H4 / B3–B9）
 *
 * 架构原则：
 *   1. 预览 CanvasPreview、单帧高清导出（H3）和离线逐帧成片导出（C1/H4）
 *      全部调用本文件同一个 `renderCompositeFrame` 函数。
 *   2. 严格按绝对输出时间 `outputTime` 确定性求值，不依赖 DOM 尺寸、系统墙钟或当前鼠标。
 *   3. 所有尺寸参数乘 `canonicalStyleScale = min(width, height) / 1080`，
 *      确保 720p 预览窗口、1080p 导出与 4K 导出构图、圆角、阴影、边框、光标比例完全一致。
 *   4. Stage 4 接入智能视口裁切缩放（B3/B4/B8）、矢量自定义光标与点击动效（B5/B6/B7）
 *      以及基于 ScreenProjection 的真 3D 透视网格光栅渲染（B9）。
 */
import type { OutputOptions } from '../../../export-options'
import { openingScreenProgress } from './BackgroundRender'
import type { CompositionPoint, CompositionRect } from './CompositionGeometry'
import {
  cursorClickGeometry,
  cursorRenderLayout,
  makeCursorAssetMetrics,
  type CursorAssetMetrics,
  type CursorClickGeometryFrame,
} from './CursorRenderGeometry'
import { HexColor } from './HexColor'
import {
  canvasPixelDimensions,
  clampedCrop,
  type BackgroundPatternPreset,
  type CanvasStyle,
  type CursorStyle,
  type DynamicBackgroundPreset,
  type NormalizedCrop,
  type OpeningSequence,
} from './ProjectModel'
import {
  projectScreen,
  type ProjectedScreenPointMapper,
  type ProjectedScreenQuad,
} from './ScreenProjection'
import { isIdentityMotion, type ScreenMotionState } from './ScreenTransform'
import type {
  EvaluatedCursorFrame,
  EvaluatedSmartFrame,
  SmartMotionConfig,
} from './SmartMotionTypes'
import { hasActiveVisualEffects, type VisualEffectsConfig } from './VisualEffectsTypes'
import {
  drawCanvasVisualOverlays,
  drawDeviceFrameAroundScreen,
  prepareSourceWithEffects,
} from './VisualEffectsRenderer'
import {
  renderPipOverlays,
  type PipOverlayConfig,
} from './MultitrackEditingEngine'
import type { SerializedSubtitleEntry } from '../../../project-types'
import {
  drawSubtitlesOverlay,
  type SubtitleStyleConfig,
} from './SubtitleEngine'

export interface CompositeMediaSources {
  /** 主屏幕视频帧或图片源 */
  screenSource: CanvasImageSource | null
  screenWidth: number
  screenHeight: number
  /** 可选自定义图片/视频背景源 */
  backgroundMedia?: CanvasImageSource | null
  backgroundMediaWidth?: number
  backgroundMediaHeight?: number
}

export interface CompositeLayoutMetrics {
  canvasWidth: number
  canvasHeight: number
  styleScale: number
  /** 源画面裁切后的像素框（相对于源视频） */
  sourceCropPx: { sx: number; sy: number; sw: number; sh: number }
  /** 屏幕卡片在画布上的最终矩形（未含 opening 动画前） */
  screenRect: { x: number; y: number; width: number; height: number }
  cornerRadiusPx: number
  borderWidthPx: number
}

export interface RenderCompositeFrameInput {
  outputTime: number
  canvasWidth: number
  canvasHeight: number
  canvasStyle: CanvasStyle
  opening: OpeningSequence
  screenMotion: ScreenMotionState
  media: CompositeMediaSources
  /** Stage 4（B3–B8）：确定性求值后的智能运镜视口 + 矢量光标与点击动效帧 */
  smartFrame?: EvaluatedSmartFrame | null
  /** 可选光标样式兜底（如 clickColor / assetID / clickEffectStyle 兜底） */
  cursorStyle?: CursorStyle
  /** Stage 5（C5–C10 / C12）：设备样机外框、源坐标打码/聚光灯、贴纸标注、文字与受限 HTML 动效 */
  visualEffects?: VisualEffectsConfig | null
  /** Stage 5（C10）：按 overlay.id 映射的当前时刻受限沙箱 HTML 动效帧图像 */
  htmlFrameImages?: Map<string, CanvasImageSource>
  /** Stage 6（D6 / D7）：画中画叠加层配置与对应媒体源帧表 */
  pipOverlays?: PipOverlayConfig[]
  pipMediaSources?: Map<string, { source: CanvasImageSource; width: number; height: number }>
  /** Stage 8（F2 / F3 / F4）：中英双语字幕列表与统一渲染样式 */
  subtitles?: SerializedSubtitleEntry[]
  subtitleStyle?: SubtitleStyleConfig | null
  /** 预留扩展图层回调（阶段 4/5/6/8 的光标/马赛克/聚光灯/贴纸/画中画/字幕共用） */
  renderOverlays?: (ctx: CanvasRenderingContext2D, layout: CompositeLayoutMetrics) => void
}

/** 兼容别称，方便上下游模块按 CompositeFrameParams 导入。 */
export type CompositeFrameParams = RenderCompositeFrameInput

export interface CompositedExportExtra {
  hasOverlays?: boolean
  hasPointerEvents?: boolean
  smartConfig?: SmartMotionConfig | null
  hasManualZoom?: boolean
  visualEffects?: VisualEffectsConfig | null
  hasPipOverlays?: boolean
  hasMultiSource?: boolean
  hasFreezes?: boolean
  hasSpeedCurve?: boolean
  hasSubtitles?: boolean
  hasSegmentEffects?: boolean
}

/** 与 CompositionScene.ts 一致：以短边 1080 为 1.0 基准。 */
export function canonicalStyleScale(width: number, height: number): number {
  return Math.min(width, height) / 1080
}

/** 计算给定工程画布样式与目标导出清晰度下的偶数像素画布尺寸。 */
export function resolveCompositeCanvasSize(
  canvasStyle: CanvasStyle,
  resolution: OutputOptions['resolution'],
  sourceWidth: number,
  sourceHeight: number
): { width: number; height: number } {
  const sw = Math.max(2, Math.round(sourceWidth || 1920))
  const sh = Math.max(2, Math.round(sourceHeight || 1080))
  const dims = canvasPixelDimensions(canvasStyle, resolution, sw / sh, { width: sw, height: sh })
  const w = Math.max(16, Math.round(dims.width / 2) * 2)
  const h = Math.max(16, Math.round(dims.height / 2) * 2)
  return { width: w, height: h }
}

/** 判断当前视觉设置是否需要走统一逐帧合成管线（全默认无美化且无智能运镜/光标轨迹时保留快速直出路径）。 */
export function needsCompositedExport(
  canvasStyle: CanvasStyle,
  opening: OpeningSequence,
  screenMotion: ScreenMotionState,
  extra?: boolean | CompositedExportExtra
): boolean {
  if (typeof extra === 'boolean') {
    if (extra) return true
  } else if (extra) {
    if (extra.hasOverlays) return true
    if (extra.hasPointerEvents) return true
    if (extra.hasManualZoom) return true
    if (extra.hasPipOverlays || extra.hasMultiSource || extra.hasFreezes || extra.hasSpeedCurve || extra.hasSubtitles || extra.hasSegmentEffects) return true
    if (hasActiveVisualEffects(extra.visualEffects)) return true
    if (
      extra.smartConfig &&
      (extra.smartConfig.autoFollowEnabled || extra.smartConfig.autoClickZoomEnabled)
    ) {
      return true
    }
  }
  if (opening.isEnabled) return true
  if (!isIdentityMotion(screenMotion)) return true
  if (canvasStyle.aspectRatio !== '适应') return true
  if (canvasStyle.padding > 0.5) return true
  if (canvasStyle.cornerRadius > 0.5) return true
  if (canvasStyle.borderWidth > 0.1) return true
  if (canvasStyle.shadowStrength > 0.01) return true
  if (canvasStyle.backgroundBlur > 0.1) return true
  if (canvasStyle.backgroundSource.kind !== 'pattern') return true
  const crop = clampedCrop(canvasStyle.crop)
  if (crop.x > 0.001 || crop.y > 0.001 || crop.width < 0.999 || crop.height < 0.999) return true
  return false
}

/** 计算当前帧的核心几何布局（纯计算，不依赖 Canvas API，方便测试与命中检测复用）。 */
export function computeCompositeLayout(
  canvasWidth: number,
  canvasHeight: number,
  canvasStyle: CanvasStyle,
  sourceWidth: number,
  sourceHeight: number
): CompositeLayoutMetrics {
  const swFull = Math.max(2, sourceWidth || 1920)
  const shFull = Math.max(2, sourceHeight || 1080)
  const crop = clampedCrop(canvasStyle.crop)
  const sx = crop.x * swFull
  const sy = crop.y * shFull
  const sw = Math.max(2, crop.width * swFull)
  const sh = Math.max(2, crop.height * shFull)

  const styleScale = canonicalStyleScale(canvasWidth, canvasHeight)
  const pad = Math.max(0, canvasStyle.padding * styleScale)
  const availW = Math.max(16, canvasWidth - pad * 2)
  const availH = Math.max(16, canvasHeight - pad * 2)

  // aspect-fit 严格保持裁切后原画面比例，绝不非预期拉伸
  const srcAspect = sw / sh
  let rectW = availW
  let rectH = rectW / srcAspect
  if (rectH > availH) {
    rectH = availH
    rectW = rectH * srcAspect
  }

  const contentScale = Math.max(0.2, Math.min(4, canvasStyle.contentScale || 1))
  rectW *= contentScale
  rectH *= contentScale

  const cx = canvasWidth * (canvasStyle.contentPosition?.x ?? 0.5)
  const cy = canvasHeight * (canvasStyle.contentPosition?.y ?? 0.5)
  const x = cx - rectW / 2
  const y = cy - rectH / 2

  const fullCover =
    pad < 0.5 &&
    Math.abs(rectW - canvasWidth) < 1 &&
    Math.abs(rectH - canvasHeight) < 1

  return {
    canvasWidth,
    canvasHeight,
    styleScale,
    sourceCropPx: { sx, sy, sw, sh },
    screenRect: { x, y, width: rectW, height: rectH },
    cornerRadiusPx: fullCover ? 0 : Math.max(0, canvasStyle.cornerRadius * styleScale),
    borderWidthPx: Math.max(0, canvasStyle.borderWidth * styleScale),
  }
}

// ---------------------------------------------------------------- 背景确定性绘制（C2）

function drawRadialBase(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cxRatio: number,
  cyRatio: number,
  innerColor: string,
  outerColor: string
): void {
  const cx = w * cxRatio
  const cy = h * cyRatio
  const r = Math.hypot(w, h) * 0.72
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
  g.addColorStop(0, innerColor)
  g.addColorStop(1, outerColor)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, w, h)
}

function drawGridLines(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cell: number,
  strokeStyle: string,
  offsetX = 0,
  offsetY = 0
): void {
  const step = Math.max(8, cell)
  ctx.save()
  ctx.strokeStyle = strokeStyle
  ctx.lineWidth = Math.max(1, step / 28)
  ctx.beginPath()
  const ox = ((offsetX % step) + step) % step
  const oy = ((offsetY % step) + step) % step
  for (let x = ox; x <= w; x += step) {
    ctx.moveTo(x, 0)
    ctx.lineTo(x, h)
  }
  for (let y = oy; y <= h; y += step) {
    ctx.moveTo(0, y)
    ctx.lineTo(w, y)
  }
  ctx.stroke()
  ctx.restore()
}

function drawDotMatrix(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cell: number,
  radius: number,
  fillStyle: string,
  offsetX = 0,
  offsetY = 0
): void {
  const step = Math.max(10, cell)
  ctx.save()
  ctx.fillStyle = fillStyle
  const ox = ((offsetX % step) + step) % step
  const oy = ((offsetY % step) + step) % step
  for (let y = oy; y <= h + step; y += step) {
    for (let x = ox; x <= w + step; x += step) {
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.restore()
}

function drawPatternBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  preset: BackgroundPatternPreset,
  scale: number,
  styleScale: number,
  opacity: number
): void {
  const cell = Math.max(10, 28 * scale * styleScale)
  switch (preset) {
    case '黑曜石网格':
      drawRadialBase(ctx, w, h, 0.3, 0.2, '#101423', '#070810')
      ctx.save()
      ctx.globalAlpha = opacity
      drawGridLines(ctx, w, h, cell, 'rgba(255,255,255,0.08)')
      ctx.restore()
      break
    case '工程白网格':
      drawRadialBase(ctx, w, h, 0.5, 0.05, '#f4f7fb', '#dfe6ef')
      ctx.save()
      ctx.globalAlpha = opacity
      drawGridLines(ctx, w, h, cell, 'rgba(20,40,80,0.12)')
      ctx.restore()
      break
    case '暗夜星阵':
      drawRadialBase(ctx, w, h, 0.7, 0.8, '#141a33', '#05060d')
      ctx.save()
      ctx.globalAlpha = opacity
      drawDotMatrix(ctx, w, h, cell, Math.max(1, 1.4 * styleScale), 'rgba(255,255,255,0.85)')
      drawDotMatrix(ctx, w, h, cell * 2.1, Math.max(1, 2.0 * styleScale), 'rgba(180,210,255,0.45)', cell * 0.5, cell * 0.5)
      ctx.restore()
      break
    case '建筑极简点':
      drawRadialBase(ctx, w, h, 0.2, 0.1, '#f6f4ef', '#e8e4dc')
      ctx.save()
      ctx.globalAlpha = opacity
      drawDotMatrix(ctx, w, h, cell, Math.max(1, 1.8 * styleScale), 'rgba(30,40,60,0.48)')
      ctx.restore()
      break
    case '立体等角网':
      drawRadialBase(ctx, w, h, 0.5, 0.95, '#0d1526', '#060a14')
      ctx.save()
      ctx.globalAlpha = opacity
      ctx.strokeStyle = 'rgba(120,160,220,0.28)'
      ctx.lineWidth = Math.max(1, styleScale)
      const diag = Math.hypot(w, h)
      for (const angle of [Math.PI / 3, -Math.PI / 3]) {
        ctx.save()
        ctx.translate(w / 2, h / 2)
        ctx.rotate(angle)
        ctx.beginPath()
        for (let y = -diag; y <= diag; y += cell) {
          ctx.moveTo(-diag, y)
          ctx.lineTo(diag, y)
        }
        ctx.stroke()
        ctx.restore()
      }
      ctx.restore()
      break
  }
}

/** 按输出时间 `outputTime` 确定性绘制动态背景（无墙钟依赖，预览与离线逐帧导出完全一致）。 */
function drawDynamicBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  preset: DynamicBackgroundPreset,
  outputTime: number,
  scale: number,
  styleScale: number,
  opacity: number
): void {
  const cell = Math.max(12, 28 * scale * styleScale)
  const driftX = Math.sin(outputTime * 0.45) * cell * 1.4
  const driftY = Math.cos(outputTime * 0.35) * cell * 1.1

  switch (preset) {
    case '赛博微流网格': {
      drawRadialBase(ctx, w, h, 0.5 + 0.08 * Math.sin(outputTime * 0.4), 0.5 + 0.06 * Math.cos(outputTime * 0.3), '#1d1838', '#090818')
      ctx.save()
      ctx.globalAlpha = opacity
      drawGridLines(ctx, w, h, cell, 'rgba(255,205,120,0.2)', driftX, driftY)
      ctx.restore()
      break
    }
    case '星辉漫步点阵': {
      drawRadialBase(ctx, w, h, 0.32 + 0.07 * Math.cos(outputTime * 0.35), 0.68 + 0.07 * Math.sin(outputTime * 0.4), '#2a2038', '#0c0a16')
      ctx.save()
      ctx.globalAlpha = opacity
      drawDotMatrix(ctx, w, h, cell * 1.5, Math.max(1.2, 1.7 * styleScale), 'rgba(255,214,150,0.85)', driftX, driftY)
      ctx.restore()
      break
    }
    case '极光流体星云': {
      drawRadialBase(ctx, w, h, 0.5, 0.5, '#12233f', '#070d18')
      ctx.save()
      ctx.globalAlpha = opacity
      const p1x = w * (0.28 + 0.14 * Math.sin(outputTime * 0.5))
      const p1y = h * (0.32 + 0.12 * Math.cos(outputTime * 0.38))
      const g1 = ctx.createRadialGradient(p1x, p1y, 0, p1x, p1y, Math.max(w, h) * 0.55)
      g1.addColorStop(0, 'rgba(43, 95, 176, 0.85)')
      g1.addColorStop(1, 'rgba(43, 95, 176, 0)')
      ctx.fillStyle = g1
      ctx.fillRect(0, 0, w, h)

      const p2x = w * (0.72 + 0.14 * Math.cos(outputTime * 0.44))
      const p2y = h * (0.64 + 0.12 * Math.sin(outputTime * 0.52))
      const g2 = ctx.createRadialGradient(p2x, p2y, 0, p2x, p2y, Math.max(w, h) * 0.5)
      g2.addColorStop(0, 'rgba(127, 182, 232, 0.72)')
      g2.addColorStop(1, 'rgba(127, 182, 232, 0)')
      ctx.fillStyle = g2
      ctx.fillRect(0, 0, w, h)
      ctx.restore()
      break
    }
  }
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  blurPx: number,
  opacity: number
): void {
  if (srcW <= 0 || srcH <= 0) return
  const scale = Math.max(dstW / srcW, dstH / srcH)
  const drawW = srcW * scale
  const drawH = srcH * scale
  const dx = (dstW - drawW) / 2
  const dy = (dstH - drawH) / 2
  ctx.save()
  ctx.globalAlpha = opacity
  if (blurPx > 0.2) {
    ctx.filter = `blur(${blurPx.toFixed(1)}px)`
  }
  ctx.drawImage(source, dx, dy, drawW, drawH)
  ctx.restore()
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(Math.max(0, r), w / 2, h / 2)
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius)
  } else {
    ctx.moveTo(x + radius, y)
    ctx.arcTo(x + w, y, x + w, y + h, radius)
    ctx.arcTo(x + w, y + h, x, y + h, radius)
    ctx.arcTo(x, y + h, x, y, radius)
    ctx.arcTo(x, y, x + w, y, radius)
    ctx.closePath()
  }
}

// ---------------------------------------------------------------- 智能视口 / 矢量光标与点击动效（B3–B8）

interface Rgb255 {
  r: number
  g: number
  b: number
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

function resolveEffectiveViewport(
  smartFrame?: EvaluatedSmartFrame | null
): { x: number; y: number; width: number; height: number } {
  if (!smartFrame || !(smartFrame.zoomScale > 1.0005) || !smartFrame.viewportRect) {
    return { x: 0, y: 0, width: 1, height: 1 }
  }
  const vr = smartFrame.viewportRect
  const vw = clamp(Number.isFinite(vr.width) ? vr.width : 1, 0.01, 1)
  const vh = clamp(Number.isFinite(vr.height) ? vr.height : 1, 0.01, 1)
  const vx = clamp(Number.isFinite(vr.x) ? vr.x : 0, 0, 1 - vw)
  const vy = clamp(Number.isFinite(vr.y) ? vr.y : 0, 0, 1 - vh)
  return { x: vx, y: vy, width: vw, height: vh }
}

function parseColorRgb(
  color: string | null | undefined,
  fallback: Rgb255 = { r: 255, g: 255, b: 255 }
): Rgb255 {
  if (!color || typeof color !== 'string') return fallback
  const trimmed = color.trim()
  const parsed = HexColor.parse(trimmed)
  if (parsed) {
    return {
      r: (parsed.rgb24 >> 16) & 0xff,
      g: (parsed.rgb24 >> 8) & 0xff,
      b: parsed.rgb24 & 0xff,
    }
  }
  const shortHex = /^#?([0-9a-fA-F]{3})$/.exec(trimmed)
  if (shortHex) {
    const s = shortHex[1]
    return {
      r: parseInt(s[0] + s[0], 16),
      g: parseInt(s[1] + s[1], 16),
      b: parseInt(s[2] + s[2], 16),
    }
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed)
  if (rgbMatch) {
    return {
      r: clamp(Number(rgbMatch[1]), 0, 255),
      g: clamp(Number(rgbMatch[2]), 0, 255),
      b: clamp(Number(rgbMatch[3]), 0, 255),
    }
  }
  return fallback
}

function rgbaCss(rgb: Rgb255, alpha: number): string {
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clamp(alpha, 0, 1).toFixed(3)})`
}

type NormalizedCursorKind =
  | 'hidden'
  | 'arrow'
  | 'arrowRounded'
  | 'arrowSlim'
  | 'touchDot'
  | 'crosshair'
  | 'pointingHand'
  | 'iBeam'
  | 'openHand'
  | 'closedHand'
  | 'notAllowed'

function normalizeCursorKind(assetID: string): NormalizedCursorKind {
  switch (assetID) {
    case 'system.hidden':
      return 'hidden'
    case 'system.touchDot':
    case 'system.touch-dot':
      return 'touchDot'
    case 'system.crosshair':
      return 'crosshair'
    case 'system.pointingHand':
    case 'system.pointing-hand':
      return 'pointingHand'
    case 'system.iBeam':
    case 'system.ibeam':
      return 'iBeam'
    case 'system.openHand':
    case 'system.open-hand':
      return 'openHand'
    case 'system.closedHand':
    case 'system.closed-hand':
      return 'closedHand'
    case 'system.notAllowed':
    case 'system.not-allowed':
      return 'notAllowed'
    case 'system.arrowRounded':
    case 'system.arrow-rounded':
      return 'arrowRounded'
    case 'system.arrowSlim':
    case 'system.arrow-slim':
      return 'arrowSlim'
    case 'system.arrow':
    case 'system.automatic':
    default:
      return 'arrow'
  }
}

function cursorMetricsForKind(kind: NormalizedCursorKind, clickHex: HexColor): CursorAssetMetrics {
  switch (kind) {
    case 'arrowRounded':
      return makeCursorAssetMetrics({
        hotspot: { x: 0, y: 0 },
        intrinsicSize: { width: 25, height: 32 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
    case 'arrowSlim':
      return makeCursorAssetMetrics({
        hotspot: { x: 0, y: 0 },
        intrinsicSize: { width: 20, height: 32 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
    case 'touchDot':
      return makeCursorAssetMetrics({
        hotspot: { x: 0.5, y: 0.5 },
        intrinsicSize: { width: 32, height: 32 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
    case 'crosshair':
      return makeCursorAssetMetrics({
        hotspot: { x: 0.5, y: 0.5 },
        intrinsicSize: { width: 32, height: 32 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
    case 'pointingHand':
      return makeCursorAssetMetrics({
        hotspot: { x: 0.36, y: 0.06 },
        intrinsicSize: { width: 28, height: 32 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
    case 'iBeam':
      return makeCursorAssetMetrics({
        hotspot: { x: 0.5, y: 0.5 },
        intrinsicSize: { width: 20, height: 32 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
    case 'openHand':
      return makeCursorAssetMetrics({
        hotspot: { x: 0.5, y: 0.5 },
        intrinsicSize: { width: 30, height: 32 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
    case 'closedHand':
      return makeCursorAssetMetrics({
        hotspot: { x: 0.5, y: 0.5 },
        intrinsicSize: { width: 28, height: 28 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
    case 'notAllowed':
      return makeCursorAssetMetrics({
        hotspot: { x: 0.5, y: 0.5 },
        intrinsicSize: { width: 28, height: 28 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
    case 'arrow':
    case 'hidden':
    default:
      return makeCursorAssetMetrics({
        hotspot: { x: 0, y: 0 },
        intrinsicSize: { width: 24, height: 32 },
        clickColor: clickHex,
        scaleReferenceHeight: 32,
      })
  }
}

/** B6：按 CursorClickGeometryFrame 绘制四类点击反馈（位于光标下方；'none' 零绘制）。 */
function drawCursorClickEffect(
  ctx: CanvasRenderingContext2D,
  pointer: CompositionPoint,
  geom: CursorClickGeometryFrame,
  rgb: Rgb255,
  cursorOpacity: number
): void {
  const alphaMul = clamp(cursorOpacity, 0, 1)
  if (alphaMul <= 0.005 || geom.style === 'none') return

  const px = pointer.x
  const py = pointer.y

  ctx.save()
  switch (geom.style) {
    case 'ripple': {
      // 主扩散环形水波纹
      const r1 = geom.primaryDiameter / 2
      const a1 = geom.primaryOpacity * alphaMul
      if (r1 > 0.5 && a1 > 0.005) {
        ctx.save()
        if (geom.primaryGlowRadius > 0.5) {
          ctx.shadowColor = rgbaCss(rgb, a1 * 0.7)
          ctx.shadowBlur = geom.primaryGlowRadius * 1.4
        }
        ctx.strokeStyle = rgbaCss(rgb, a1)
        ctx.lineWidth = Math.max(1, geom.primaryLineWidth)
        ctx.beginPath()
        ctx.arc(px, py, r1, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
      }
      // 初始中心涟漪微点
      const r2 = geom.secondaryDiameter / 2
      const a2 = geom.secondaryOpacity * alphaMul
      if (r2 > 0.4 && a2 > 0.005) {
        ctx.save()
        if (geom.secondaryGlowRadius > 0.5) {
          ctx.shadowColor = rgbaCss(rgb, a2 * 0.65)
          ctx.shadowBlur = geom.secondaryGlowRadius * 1.2
        }
        ctx.fillStyle = rgbaCss(rgb, a2)
        ctx.beginPath()
        ctx.arc(px, py, r2, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      break
    }

    case 'glow': {
      // 柔和径向光环
      const outerR = geom.primaryDiameter / 2 + geom.primaryGlowRadius
      const a1 = geom.primaryOpacity * alphaMul
      if (outerR > 1 && a1 > 0.005) {
        const g1 = ctx.createRadialGradient(px, py, 0, px, py, outerR)
        g1.addColorStop(0, rgbaCss(rgb, a1 * 0.85))
        g1.addColorStop(0.52, rgbaCss(rgb, a1 * 0.36))
        g1.addColorStop(1, rgbaCss(rgb, 0))
        ctx.fillStyle = g1
        ctx.beginPath()
        ctx.arc(px, py, outerR, 0, Math.PI * 2)
        ctx.fill()
      }
      // 中心亮核
      const coreR = geom.secondaryDiameter / 2 + geom.secondaryGlowRadius * 0.75
      const a2 = geom.secondaryOpacity * alphaMul
      if (coreR > 0.8 && a2 > 0.005) {
        const g2 = ctx.createRadialGradient(px, py, 0, px, py, coreR)
        g2.addColorStop(0, rgbaCss(rgb, a2))
        g2.addColorStop(0.6, rgbaCss(rgb, a2 * 0.35))
        g2.addColorStop(1, rgbaCss(rgb, 0))
        ctx.fillStyle = g2
        ctx.beginPath()
        ctx.arc(px, py, coreR, 0, Math.PI * 2)
        ctx.fill()
      }
      break
    }

    case 'pulse': {
      // 外层脉冲环与柔和实心缩放底圆
      const r1 = geom.primaryDiameter / 2
      const a1 = geom.primaryOpacity * alphaMul
      if (r1 > 0.5 && a1 > 0.005) {
        ctx.save()
        ctx.fillStyle = rgbaCss(rgb, a1 * 0.24)
        ctx.beginPath()
        ctx.arc(px, py, r1, 0, Math.PI * 2)
        ctx.fill()

        if (geom.primaryGlowRadius > 0.5) {
          ctx.shadowColor = rgbaCss(rgb, a1 * 0.65)
          ctx.shadowBlur = geom.primaryGlowRadius * 1.2
        }
        ctx.strokeStyle = rgbaCss(rgb, a1)
        ctx.lineWidth = Math.max(1, geom.primaryLineWidth)
        ctx.beginPath()
        ctx.arc(px, py, r1, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
      }
      // 实心缩放脉冲内核圆
      const r2 = geom.secondaryDiameter / 2
      const a2 = geom.secondaryOpacity * alphaMul
      if (r2 > 0.5 && a2 > 0.005) {
        ctx.save()
        if (geom.secondaryGlowRadius > 0.5) {
          ctx.shadowColor = rgbaCss(rgb, a2 * 0.7)
          ctx.shadowBlur = geom.secondaryGlowRadius * 1.2
        }
        ctx.fillStyle = rgbaCss(rgb, a2)
        ctx.beginPath()
        ctx.arc(px, py, r2, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      break
    }

    case 'burst': {
      // 次级微震环
      const r2 = geom.secondaryDiameter / 2
      const a2 = geom.secondaryOpacity * alphaMul
      if (r2 > 0.5 && a2 > 0.005) {
        ctx.strokeStyle = rgbaCss(rgb, a2)
        ctx.lineWidth = Math.max(1, geom.secondaryLineWidth)
        ctx.beginPath()
        ctx.arc(px, py, r2, 0, Math.PI * 2)
        ctx.stroke()
      }
      // 8 向放射星爆短线与粒子
      const aAcc = geom.accentOpacity * alphaMul
      if (geom.accentOffset > 0.5 && geom.accentSize > 0.4 && aAcc > 0.005) {
        const rayInner = Math.max(1.5, geom.accentOffset - geom.accentSize * 1.35)
        const rayOuter = geom.accentOffset + geom.accentSize * 0.85
        const particleR = geom.accentOffset + geom.accentSize * 1.45
        const dotRadius = Math.max(1.0, geom.accentSize * 0.42)

        ctx.save()
        ctx.strokeStyle = rgbaCss(rgb, aAcc)
        ctx.fillStyle = rgbaCss(rgb, aAcc * 0.92)
        ctx.lineCap = 'round'
        ctx.lineWidth = Math.max(1.2, geom.accentSize * 0.55)

        ctx.beginPath()
        for (let k = 0; k < 8; k += 1) {
          const angle = (k * Math.PI) / 4
          const cos = Math.cos(angle)
          const sin = Math.sin(angle)
          ctx.moveTo(px + cos * rayInner, py + sin * rayInner)
          ctx.lineTo(px + cos * rayOuter, py + sin * rayOuter)
        }
        ctx.stroke()

        for (let k = 0; k < 8; k += 1) {
          const angle = (k * Math.PI) / 4 + Math.PI / 8
          const cx = px + Math.cos(angle) * particleR
          const cy = py + Math.sin(angle) * particleR
          ctx.beginPath()
          ctx.arc(cx, cy, dotRadius, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
      }
      // 中心爆闪核点
      const r1 = geom.primaryDiameter / 2
      const a1 = geom.primaryOpacity * alphaMul
      if (r1 > 0.5 && a1 > 0.005) {
        ctx.save()
        if (geom.primaryGlowRadius > 0.5) {
          ctx.shadowColor = rgbaCss(rgb, a1 * 0.75)
          ctx.shadowBlur = geom.primaryGlowRadius * 1.3
        }
        ctx.fillStyle = rgbaCss(rgb, a1)
        ctx.beginPath()
        ctx.arc(px, py, r1, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      break
    }
  }
  ctx.restore()
}

function strokeAndFillCursorPath(
  ctx: CanvasRenderingContext2D,
  fillColor: string,
  outlineColor: string,
  outlineWidth: number,
  shadowScale: number
): void {
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.strokeStyle = outlineColor
  ctx.lineWidth = outlineWidth
  ctx.shadowColor = 'rgba(0, 0, 0, 0.34)'
  ctx.shadowBlur = Math.max(1.5, 3.2 * shadowScale)
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 1.4 * shadowScale
  ctx.stroke()

  ctx.shadowColor = 'transparent'
  ctx.shadowBlur = 0
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 0
  ctx.fillStyle = fillColor
  ctx.fill()
  ctx.restore()
}

/** B5：在设计坐标系内绘制全套矢量自定义光标（描边先于填充，确保尖端清晰与高对比度）。 */
function drawVectorCursorShape(
  ctx: CanvasRenderingContext2D,
  kind: NormalizedCursorKind,
  fillColor: string,
  outlineColor: string,
  fillRgb: Rgb255,
  shadowScale: number
): void {
  switch (kind) {
    case 'touchDot': {
      // 双环触控圆点（中心 16, 16）
      ctx.save()
      ctx.beginPath()
      ctx.arc(16, 16, 13, 0, Math.PI * 2)
      ctx.fillStyle = rgbaCss(fillRgb, 0.22)
      ctx.fill()
      ctx.lineWidth = 3.6
      ctx.strokeStyle = outlineColor
      ctx.shadowColor = 'rgba(0, 0, 0, 0.32)'
      ctx.shadowBlur = Math.max(1.5, 3.0 * shadowScale)
      ctx.shadowOffsetY = 1.2 * shadowScale
      ctx.stroke()

      ctx.shadowColor = 'transparent'
      ctx.shadowBlur = 0
      ctx.shadowOffsetY = 0
      ctx.lineWidth = 1.9
      ctx.strokeStyle = fillColor
      ctx.stroke()

      ctx.beginPath()
      ctx.arc(16, 16, 5.6, 0, Math.PI * 2)
      ctx.lineWidth = 2.6
      ctx.strokeStyle = outlineColor
      ctx.stroke()
      ctx.fillStyle = fillColor
      ctx.fill()
      ctx.restore()
      break
    }

    case 'crosshair': {
      // 精确定位十字准星（中心 16, 16）
      ctx.save()
      ctx.lineCap = 'round'
      // 外圈定位细环
      ctx.save()
      ctx.globalAlpha *= 0.78
      ctx.beginPath()
      ctx.arc(16, 16, 9.5, 0, Math.PI * 2)
      ctx.strokeStyle = outlineColor
      ctx.lineWidth = 2.4
      ctx.stroke()
      ctx.strokeStyle = fillColor
      ctx.lineWidth = 1.1
      ctx.stroke()
      ctx.restore()

      // 四向准星臂（中心留空精准瞄准）
      ctx.beginPath()
      ctx.moveTo(16, 1.5)
      ctx.lineTo(16, 11.2)
      ctx.moveTo(16, 20.8)
      ctx.lineTo(16, 30.5)
      ctx.moveTo(1.5, 16)
      ctx.lineTo(11.2, 16)
      ctx.moveTo(20.8, 16)
      ctx.lineTo(30.5, 16)
      ctx.strokeStyle = outlineColor
      ctx.lineWidth = 3.6
      ctx.shadowColor = 'rgba(0, 0, 0, 0.32)'
      ctx.shadowBlur = Math.max(1.2, 2.5 * shadowScale)
      ctx.shadowOffsetY = 1.0 * shadowScale
      ctx.stroke()

      ctx.shadowColor = 'transparent'
      ctx.shadowBlur = 0
      ctx.shadowOffsetY = 0
      ctx.strokeStyle = fillColor
      ctx.lineWidth = 1.7
      ctx.stroke()

      // 中心微点
      ctx.beginPath()
      ctx.arc(16, 16, 1.6, 0, Math.PI * 2)
      ctx.strokeStyle = outlineColor
      ctx.lineWidth = 1.6
      ctx.stroke()
      ctx.fillStyle = fillColor
      ctx.fill()
      ctx.restore()
      break
    }

    case 'pointingHand': {
      // 矢量指向手势（食指尖端精确对齐 10.08, 1.92）
      ctx.beginPath()
      ctx.arc(10.08, 4.12, 2.2, Math.PI, 0)
      ctx.lineTo(12.28, 12.1)
      ctx.quadraticCurveTo(13.9, 10.1, 15.85, 11.45)
      ctx.lineTo(16.15, 13.75)
      ctx.quadraticCurveTo(17.8, 11.65, 19.65, 13.15)
      ctx.lineTo(19.8, 15.55)
      ctx.quadraticCurveTo(21.45, 13.85, 22.85, 15.5)
      ctx.lineTo(22.65, 21.4)
      ctx.quadraticCurveTo(22.25, 28.7, 16.5, 29.8)
      ctx.lineTo(11.7, 29.8)
      ctx.quadraticCurveTo(7.7, 29.6, 5.5, 25.0)
      ctx.lineTo(2.35, 19.1)
      ctx.quadraticCurveTo(1.2, 16.8, 3.25, 15.4)
      ctx.quadraticCurveTo(5.2, 14.3, 6.8, 16.45)
      ctx.lineTo(7.88, 17.8)
      ctx.lineTo(7.88, 4.12)
      ctx.closePath()
      strokeAndFillCursorPath(ctx, fillColor, outlineColor, 3.0, shadowScale)

      // 细微指缝线提升辨识度
      ctx.save()
      ctx.globalAlpha *= 0.52
      ctx.strokeStyle = outlineColor
      ctx.lineCap = 'round'
      ctx.lineWidth = 1.1
      ctx.beginPath()
      ctx.moveTo(12.6, 14.3)
      ctx.lineTo(12.6, 18.8)
      ctx.moveTo(16.25, 15.3)
      ctx.lineTo(16.25, 19.3)
      ctx.moveTo(19.65, 16.6)
      ctx.lineTo(19.55, 19.8)
      ctx.stroke()
      ctx.restore()
      break
    }

    case 'iBeam': {
      // 文本输入 I 型光标（中心 10, 16）
      ctx.save()
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      ctx.moveTo(10, 3.8)
      ctx.lineTo(10, 28.2)
      ctx.moveTo(4.4, 2.2)
      ctx.quadraticCurveTo(8.0, 2.2, 10, 4.4)
      ctx.moveTo(15.6, 2.2)
      ctx.quadraticCurveTo(12.0, 2.2, 10, 4.4)
      ctx.moveTo(4.4, 29.8)
      ctx.quadraticCurveTo(8.0, 29.8, 10, 27.6)
      ctx.moveTo(15.6, 29.8)
      ctx.quadraticCurveTo(12.0, 29.8, 10, 27.6)
      ctx.moveTo(7.4, 16)
      ctx.lineTo(12.6, 16)

      ctx.strokeStyle = outlineColor
      ctx.lineWidth = 3.8
      ctx.shadowColor = 'rgba(0, 0, 0, 0.3)'
      ctx.shadowBlur = Math.max(1.2, 2.4 * shadowScale)
      ctx.shadowOffsetY = 1.0 * shadowScale
      ctx.stroke()

      ctx.shadowColor = 'transparent'
      ctx.shadowBlur = 0
      ctx.shadowOffsetY = 0
      ctx.strokeStyle = fillColor
      ctx.lineWidth = 1.75
      ctx.stroke()
      ctx.restore()
      break
    }

    case 'openHand': {
      // 张开手掌（抓握准备，中心 15, 16）
      ctx.beginPath()
      ctx.moveTo(8.2, 16.5)
      ctx.lineTo(7.4, 7.6)
      ctx.arc(9.4, 7.6, 2.0, Math.PI, 0)
      ctx.lineTo(11.6, 13.4)
      ctx.lineTo(11.8, 5.2)
      ctx.arc(13.8, 5.2, 2.0, Math.PI, 0)
      ctx.lineTo(16.0, 13.0)
      ctx.lineTo(16.4, 6.2)
      ctx.arc(18.4, 6.2, 2.0, Math.PI, 0)
      ctx.lineTo(20.4, 14.0)
      ctx.lineTo(21.2, 9.6)
      ctx.arc(23.1, 9.6, 1.9, Math.PI, 0)
      ctx.lineTo(24.8, 20.5)
      ctx.quadraticCurveTo(24.4, 28.4, 17.5, 29.6)
      ctx.lineTo(12.4, 29.6)
      ctx.quadraticCurveTo(8.5, 29.3, 6.2, 24.5)
      ctx.lineTo(3.2, 18.8)
      ctx.quadraticCurveTo(2.1, 16.4, 4.3, 15.1)
      ctx.quadraticCurveTo(6.1, 14.2, 7.6, 16.2)
      ctx.closePath()
      strokeAndFillCursorPath(ctx, fillColor, outlineColor, 2.8, shadowScale)
      break
    }

    case 'closedHand': {
      // 握拳抓取（中心 14, 14）
      ctx.beginPath()
      ctx.moveTo(6.2, 13.5)
      ctx.quadraticCurveTo(6.0, 8.6, 9.4, 8.6)
      ctx.quadraticCurveTo(11.4, 7.2, 13.8, 8.4)
      ctx.quadraticCurveTo(16.2, 7.2, 18.2, 8.8)
      ctx.quadraticCurveTo(21.2, 8.4, 22.0, 12.0)
      ctx.lineTo(22.2, 18.0)
      ctx.quadraticCurveTo(22.0, 24.4, 16.0, 25.2)
      ctx.lineTo(11.2, 25.2)
      ctx.quadraticCurveTo(6.8, 24.6, 5.4, 19.6)
      ctx.lineTo(4.0, 16.4)
      ctx.quadraticCurveTo(3.4, 14.0, 5.8, 13.4)
      ctx.closePath()
      strokeAndFillCursorPath(ctx, fillColor, outlineColor, 2.8, shadowScale)
      break
    }

    case 'notAllowed': {
      // 禁止符号（中心 14, 14）
      ctx.save()
      ctx.beginPath()
      ctx.arc(14, 14, 10.6, 0, Math.PI * 2)
      ctx.moveTo(6.6, 6.6)
      ctx.lineTo(21.4, 21.4)
      ctx.lineCap = 'round'
      ctx.strokeStyle = outlineColor
      ctx.lineWidth = 4.6
      ctx.shadowColor = 'rgba(0, 0, 0, 0.32)'
      ctx.shadowBlur = Math.max(1.2, 2.6 * shadowScale)
      ctx.shadowOffsetY = 1.0 * shadowScale
      ctx.stroke()

      ctx.shadowColor = 'transparent'
      ctx.shadowBlur = 0
      ctx.shadowOffsetY = 0
      ctx.strokeStyle = fillColor
      ctx.lineWidth = 2.4
      ctx.stroke()
      ctx.restore()
      break
    }

    case 'arrowRounded': {
      // 圆润现代箭头（热点精准对齐尖端 0, 0）
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(0.4, 22.4)
      ctx.quadraticCurveTo(0.6, 25.0, 3.0, 23.3)
      ctx.lineTo(6.8, 19.7)
      ctx.lineTo(10.5, 28.4)
      ctx.quadraticCurveTo(11.8, 30.8, 14.1, 29.5)
      ctx.quadraticCurveTo(15.8, 28.3, 14.8, 26.0)
      ctx.lineTo(11.1, 18.0)
      ctx.lineTo(17.4, 17.8)
      ctx.quadraticCurveTo(20.1, 17.6, 18.2, 15.6)
      ctx.closePath()
      strokeAndFillCursorPath(ctx, fillColor, outlineColor, 3.2, shadowScale)
      break
    }

    case 'arrowSlim': {
      // 纤细锐利箭头（热点精准对齐尖端 0, 0）
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(0, 23.2)
      ctx.lineTo(5.1, 18.0)
      ctx.lineTo(8.8, 30.2)
      ctx.lineTo(11.5, 29.1)
      ctx.lineTo(7.9, 17.2)
      ctx.lineTo(15.4, 16.8)
      ctx.closePath()
      strokeAndFillCursorPath(ctx, fillColor, outlineColor, 3.0, shadowScale)
      break
    }

    case 'arrow':
    default: {
      // 经典高对比矢量箭头（热点精准对齐尖端 0, 0）
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(0, 24.5)
      ctx.lineTo(6.2, 18.8)
      ctx.lineTo(10.5, 29.5)
      ctx.lineTo(14.1, 27.9)
      ctx.lineTo(9.9, 17.5)
      ctx.lineTo(18.4, 17.2)
      ctx.closePath()
      strokeAndFillCursorPath(ctx, fillColor, outlineColor, 3.2, shadowScale)
      break
    }
  }
}

/** B5 / B6 / B7：在屏幕画面局部坐标系中绘制矢量自定义光标与点击动效。 */
function drawSmartCursorLayer(
  ctx: CanvasRenderingContext2D,
  rectX: number,
  rectY: number,
  rectW: number,
  rectH: number,
  canvasShortEdge: number,
  crop: NormalizedCrop,
  viewport: { x: number; y: number; width: number; height: number },
  cursor: EvaluatedCursorFrame,
  cursorStyle?: CursorStyle
): void {
  if (!cursor.visible || !(cursor.opacity > 0.01)) return

  const assetID = cursor.assetID || cursorStyle?.assetID || 'system.arrow'
  const kind = normalizeCursorKind(assetID)
  if (kind === 'hidden') return

  const effCropX = crop.x + crop.width * viewport.x
  const effCropY = crop.y + crop.height * viewport.y
  const effCropW = Math.max(0.0001, crop.width * viewport.width)
  const effCropH = Math.max(0.0001, crop.height * viewport.height)
  const localU = (cursor.normX - effCropX) / effCropW
  const localV = (cursor.normY - effCropY) / effCropH
  if (
    !Number.isFinite(localU) ||
    !Number.isFinite(localV) ||
    localU < -0.25 ||
    localU > 1.25 ||
    localV < -0.25 ||
    localV > 1.25
  ) {
    return
  }

  const pointer: CompositionPoint = {
    x: rectX + localU * rectW,
    y: rectY + localV * rectH,
  }

  const fillColor = cursor.color || '#ffffff'
  const outlineColor = cursor.outlineColor || '#111111'
  const effectColorStr = cursorStyle?.clickColor || fillColor
  const clickHex = HexColor.parse(effectColorStr) ?? HexColor.white
  const metrics = cursorMetricsForKind(kind, clickHex)
  const styleSize = Number.isFinite(cursor.size) ? cursor.size : cursorStyle?.size ?? 1.25
  const layout = cursorRenderLayout(pointer, canvasShortEdge, styleSize, metrics)
  if (!layout) return

  const opacity = clamp(cursor.opacity, 0, 1)

  // 1. B6 点击动效（位于光标下方；'none' 严格零绘制零残留）
  const clickStyle = cursor.clickStyle ?? cursorStyle?.clickEffectStyle ?? 'none'
  if (
    clickStyle !== 'none' &&
    cursor.clickProgress !== null &&
    Number.isFinite(cursor.clickProgress)
  ) {
    const clickOpacity = Number.isFinite(cursor.clickOpacity)
      ? cursor.clickOpacity
      : cursorStyle?.clickOpacity ?? 0.8
    const clickScale = Number.isFinite(cursor.clickScale)
      ? cursor.clickScale
      : cursorStyle?.clickScale ?? 1.0
    const clickGeom = cursorClickGeometry(
      clickStyle,
      cursor.clickProgress,
      layout.clickEffectHeight,
      clickOpacity,
      clickScale
    )
    if (clickGeom) {
      drawCursorClickEffect(ctx, layout.pointer, clickGeom, parseColorRgb(effectColorStr), opacity)
    }
  }

  // 2. B5 矢量自定义光标（热点锚定旋转、按压微缩、B7 静止淡出）
  ctx.save()
  ctx.globalAlpha *= opacity
  ctx.translate(layout.pointer.x, layout.pointer.y)
  if (Number.isFinite(cursor.rotationRad) && Math.abs(cursor.rotationRad) > 1e-4) {
    ctx.rotate(cursor.rotationRad)
  }
  if (cursor.isClicking) {
    ctx.scale(0.92, 0.92)
  }
  const scaleX = layout.size.width / metrics.intrinsicSize.width
  const scaleY = layout.size.height / metrics.intrinsicSize.height
  ctx.translate(-layout.size.width * metrics.hotspot.x, -layout.size.height * metrics.hotspot.y)
  ctx.scale(scaleX, scaleY)
  drawVectorCursorShape(ctx, kind, fillColor, outlineColor, parseColorRgb(fillColor), Math.max(scaleX, scaleY))
  ctx.restore()
}

/** 统一绘制屏幕卡片内部画面（圆角裁切 + 视口缩放裁切 + 矢量光标/点击动效 + 精准圆角边框）。 */
function drawScreenCardContent(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rectW: number,
  rectH: number,
  cornerRadiusPx: number,
  borderWidthPx: number,
  borderColor: string,
  screenSource: CanvasImageSource,
  effSx: number,
  effSy: number,
  effSw: number,
  effSh: number,
  canvasShortEdge: number,
  crop: NormalizedCrop,
  viewport: { x: number; y: number; width: number; height: number },
  smartFrame?: EvaluatedSmartFrame | null,
  cursorStyle?: CursorStyle
): void {
  // 圆角裁切绘制源画面（叠加 canvasStyle.crop 与 smartFrame.viewportRect）+ 屏幕平面内光标层
  ctx.save()
  roundedRectPath(ctx, x, y, rectW, rectH, cornerRadiusPx)
  ctx.clip()
  if (viewport.width < 0.999 || viewport.height < 0.999) {
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
  }
  ctx.drawImage(screenSource, effSx, effSy, effSw, effSh, x, y, rectW, rectH)
  if (smartFrame?.cursor) {
    drawSmartCursorLayer(
      ctx,
      x,
      y,
      rectW,
      rectH,
      canvasShortEdge,
      crop,
      viewport,
      smartFrame.cursor,
      cursorStyle
    )
  }
  ctx.restore()

  // 精准圆角描边边框（C3）
  if (borderWidthPx > 0.1) {
    ctx.save()
    roundedRectPath(
      ctx,
      x + borderWidthPx / 2,
      y + borderWidthPx / 2,
      Math.max(1, rectW - borderWidthPx),
      Math.max(1, rectH - borderWidthPx),
      Math.max(0, cornerRadiusPx - borderWidthPx / 2)
    )
    ctx.strokeStyle = borderColor || '#FFFFFF'
    ctx.lineWidth = borderWidthPx
    ctx.stroke()
    ctx.restore()
  }
}

// ---------------------------------------------------------------- 真 3D 透视投影光栅渲染（B9）

let cachedPerspectiveCanvas: HTMLCanvasElement | null = null
let cachedPerspectiveFadeCanvas: HTMLCanvasElement | null = null

function acquireCachedCanvas(
  slot: 'card' | 'fade',
  width: number,
  height: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  let canvas = slot === 'card' ? cachedPerspectiveCanvas : cachedPerspectiveFadeCanvas
  if (!canvas) {
    canvas = document.createElement('canvas')
    if (slot === 'card') {
      cachedPerspectiveCanvas = canvas
    } else {
      cachedPerspectiveFadeCanvas = canvas
    }
  }
  const w = Math.max(2, Math.round(width))
  const h = Math.max(2, Math.round(height))
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  return canvas
}

/** 将目标三角形各边沿外法线精确外扩 expandPx 像素，消除相邻三角形抗锯齿接缝白线。 */
function expandTriangleOutward(
  p0: CompositionPoint,
  p1: CompositionPoint,
  p2: CompositionPoint,
  expandPx: number
): [CompositionPoint, CompositionPoint, CompositionPoint] {
  if (!(expandPx > 0)) return [p0, p1, p2]
  const pts: [CompositionPoint, CompositionPoint, CompositionPoint] = [p0, p1, p2]
  const twiceArea = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x)
  const sign = twiceArea >= 0 ? 1 : -1

  const normals: CompositionPoint[] = []
  for (let i = 0; i < 3; i += 1) {
    const a = pts[i]
    const b = pts[(i + 1) % 3]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    if (len <= 1e-6) {
      normals.push({ x: 0, y: 0 })
    } else {
      normals.push({ x: (sign * dy) / len, y: (-sign * dx) / len })
    }
  }

  const maxOffset = expandPx * 3
  const out: CompositionPoint[] = []
  for (let i = 0; i < 3; i += 1) {
    const nPrev = normals[(i + 2) % 3]
    const nNext = normals[i]
    const bx = nPrev.x + nNext.x
    const by = nPrev.y + nNext.y
    const denom = 1 + nPrev.x * nNext.x + nPrev.y * nNext.y
    let ox = 0
    let oy = 0
    if (denom > 0.15) {
      const k = expandPx / denom
      ox = bx * k
      oy = by * k
    } else {
      const bLen = Math.hypot(bx, by)
      if (bLen > 1e-6) {
        ox = (bx / bLen) * maxOffset
        oy = (by / bLen) * maxOffset
      }
    }
    const oLen = Math.hypot(ox, oy)
    if (oLen > maxOffset && oLen > 1e-6) {
      const clampRatio = maxOffset / oLen
      ox *= clampRatio
      oy *= clampRatio
    }
    out.push({ x: pts[i].x + ox, y: pts[i].y + oy })
  }
  return [out[0], out[1], out[2]]
}

/** 经精确仿射矩阵把单个源三角形纹理贴入目标投影三角形（带 0.4px 外扩防缝）。 */
function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  srcW: number,
  srcH: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
  d0: CompositionPoint,
  d1: CompositionPoint,
  d2: CompositionPoint,
  expandPx = 0.4
): void {
  const du1 = u1 - u0
  const dv1 = v1 - v0
  const du2 = u2 - u0
  const dv2 = v2 - v0
  const srcDet = du1 * dv2 - du2 * dv1
  if (Math.abs(srcDet) <= 1e-6) return

  const dx1 = d1.x - d0.x
  const dy1 = d1.y - d0.y
  const dx2 = d2.x - d0.x
  const dy2 = d2.y - d0.y
  const dstDet = dx1 * dy2 - dx2 * dy1
  if (Math.abs(dstDet) <= 1e-4) return

  const invDet = 1 / srcDet
  const a = (dx1 * dv2 - dx2 * dv1) * invDet
  const c = (du1 * dx2 - du2 * dx1) * invDet
  const b = (dy1 * dv2 - dy2 * dv1) * invDet
  const d = (du1 * dy2 - du2 * dy1) * invDet
  const e = d0.x - a * u0 - c * v0
  const f = d0.y - b * u0 - d * v0
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(c) ||
    !Number.isFinite(d) ||
    !Number.isFinite(e) ||
    !Number.isFinite(f)
  ) {
    return
  }

  const [ep0, ep1, ep2] = expandTriangleOutward(d0, d1, d2, expandPx)

  const pad = 2
  const srcX = Math.max(0, Math.floor(Math.min(u0, u1, u2)) - pad)
  const srcY = Math.max(0, Math.floor(Math.min(v0, v1, v2)) - pad)
  const srcMaxX = Math.min(srcW, Math.ceil(Math.max(u0, u1, u2)) + pad)
  const srcMaxY = Math.min(srcH, Math.ceil(Math.max(v0, v1, v2)) + pad)
  const subW = srcMaxX - srcX
  const subH = srcMaxY - srcY
  if (subW <= 0 || subH <= 0) return

  ctx.save()
  ctx.beginPath()
  ctx.moveTo(ep0.x, ep0.y)
  ctx.lineTo(ep1.x, ep1.y)
  ctx.lineTo(ep2.x, ep2.y)
  ctx.closePath()
  ctx.clip()
  ctx.transform(a, b, c, d, e, f)
  ctx.drawImage(source, srcX, srcY, subW, subH, srcX, srcY, subW, subH)
  ctx.restore()
}

/**
 * B9：高质量 Canvas2D 透视四边形网格渲染器。
 * 使用 ProjectedScreenPointMapper 单应矩阵逐格精确投影 (u, v) → quad.project(u, v)，
 * 将 gridSteps × gridSteps 网格切分为 2 * gridSteps² 个三角形（默认 8×8 = 128 三角形），
 * 每个三角形按精确仿射矩阵 + 0.4px 外扩防缝绘制，实现预览、单帧 PNG 与离线 MP4 像素级一致。
 */
export function drawPerspectiveQuad(
  ctx: CanvasRenderingContext2D,
  offscreenCanvas: HTMLCanvasElement,
  quad: ProjectedScreenQuad,
  gridSteps = 8
): void {
  const srcW = offscreenCanvas.width
  const srcH = offscreenCanvas.height
  if (srcW <= 0 || srcH <= 0) return

  // 纯仿射平行四边形快速路径（无透视畸变时单次精确仿射，零接缝且极速）
  const dx3 = quad.topLeft.x - quad.topRight.x + quad.bottomRight.x - quad.bottomLeft.x
  const dy3 = quad.topLeft.y - quad.topRight.y + quad.bottomRight.y - quad.bottomLeft.y
  if (Math.abs(dx3) <= 1e-3 && Math.abs(dy3) <= 1e-3) {
    const a = (quad.topRight.x - quad.topLeft.x) / srcW
    const b = (quad.topRight.y - quad.topLeft.y) / srcW
    const c = (quad.bottomLeft.x - quad.topLeft.x) / srcH
    const d = (quad.bottomLeft.y - quad.topLeft.y) / srcH
    const e = quad.topLeft.x
    const f = quad.topLeft.y
    const det = a * d - b * c
    if (Math.abs(det) > 1e-6 && Number.isFinite(det)) {
      ctx.save()
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.transform(a, b, c, d, e, f)
      ctx.drawImage(offscreenCanvas, 0, 0, srcW, srcH)
      ctx.restore()
    }
    return
  }

  const unitRect: CompositionRect = { x: 0, y: 0, width: 1, height: 1 }
  const mapper = quad.projector(unitRect)
  if (!mapper) return

  const steps = clamp(Math.round(gridSteps), 1, 32)
  const grid: (CompositionPoint | null)[][] = []
  for (let row = 0; row <= steps; row += 1) {
    const v = row / steps
    const rowPts: (CompositionPoint | null)[] = []
    for (let col = 0; col <= steps; col += 1) {
      const u = col / steps
      rowPts.push(mapper.project({ x: u, y: v }))
    }
    grid.push(rowPts)
  }

  ctx.save()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  for (let row = 0; row < steps; row += 1) {
    const v0 = (row / steps) * srcH
    const v1 = ((row + 1) / steps) * srcH
    for (let col = 0; col < steps; col += 1) {
      const u0 = (col / steps) * srcW
      const u1 = ((col + 1) / steps) * srcW
      const p00 = grid[row][col]
      const p10 = grid[row][col + 1]
      const p11 = grid[row + 1][col + 1]
      const p01 = grid[row + 1][col]
      if (!p00 || !p10 || !p11 || !p01) continue

      drawTexturedTriangle(ctx, offscreenCanvas, srcW, srcH, u0, v0, u1, v0, u1, v1, p00, p10, p11, 0.4)
      drawTexturedTriangle(ctx, offscreenCanvas, srcW, srcH, u0, v0, u1, v1, u0, v1, p00, p11, p01, 0.4)
    }
  }
  ctx.restore()
}

/** 在主画布投影多边形下方绘制 3D 透视圆角投影阴影。 */
function traceProjectedRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  quad: ProjectedScreenQuad,
  mapper: ProjectedScreenPointMapper | null,
  rectW: number,
  rectH: number,
  cornerRadiusPx: number
): boolean {
  const safeW = Math.max(1, rectW)
  const safeH = Math.max(1, rectH)
  const insetX = Math.min(0.004, 0.75 / safeW)
  const insetY = Math.min(0.004, 0.75 / safeH)
  const rx = Math.min(0.5 - insetX, Math.max(0, cornerRadiusPx) / safeW)
  const ry = Math.min(0.5 - insetY, Math.max(0, cornerRadiusPx) / safeH)

  const normPts: CompositionPoint[] = []
  if (!mapper || rx <= 0.001 || ry <= 0.001) {
    if (!mapper) {
      ctx.beginPath()
      ctx.moveTo(quad.topLeft.x, quad.topLeft.y)
      ctx.lineTo(quad.topRight.x, quad.topRight.y)
      ctx.lineTo(quad.bottomRight.x, quad.bottomRight.y)
      ctx.lineTo(quad.bottomLeft.x, quad.bottomLeft.y)
      ctx.closePath()
      return true
    }
    normPts.push(
      { x: insetX, y: insetY },
      { x: 1 - insetX, y: insetY },
      { x: 1 - insetX, y: 1 - insetY },
      { x: insetX, y: 1 - insetY }
    )
  } else {
    const arcSteps = 5
    const pushArc = (cx: number, cy: number, startAngle: number, endAngle: number) => {
      for (let i = 0; i <= arcSteps; i += 1) {
        const angle = startAngle + ((endAngle - startAngle) * i) / arcSteps
        normPts.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry })
      }
    }
    pushArc(insetX + rx, insetY + ry, Math.PI, Math.PI * 1.5)
    pushArc(1 - insetX - rx, insetY + ry, Math.PI * 1.5, Math.PI * 2)
    pushArc(1 - insetX - rx, 1 - insetY - ry, 0, Math.PI * 0.5)
    pushArc(insetX + rx, 1 - insetY - ry, Math.PI * 0.5, Math.PI)
  }

  let started = false
  ctx.beginPath()
  for (const np of normPts) {
    const p = mapper.project(np)
    if (!p) continue
    if (!started) {
      ctx.moveTo(p.x, p.y)
      started = true
    } else {
      ctx.lineTo(p.x, p.y)
    }
  }
  if (!started) return false
  ctx.closePath()
  return true
}

/**
 * 统一合成单帧：供 CanvasPreview、H3 单帧 PNG 导出、C1/H4 离线逐帧 MP4 导出共同调用。
 */
export function renderCompositeFrame(
  ctx: CanvasRenderingContext2D,
  input: RenderCompositeFrameInput
): CompositeLayoutMetrics {
  const { outputTime, canvasWidth: w, canvasHeight: h, canvasStyle, opening, screenMotion, media } = input
  const layout = computeCompositeLayout(w, h, canvasStyle, media.screenWidth, media.screenHeight)
  const { styleScale, sourceCropPx, screenRect, cornerRadiusPx, borderWidthPx } = layout

  const crop = clampedCrop(canvasStyle.crop)
  const viewport = resolveEffectiveViewport(input.smartFrame)
  const effSx = sourceCropPx.sx + sourceCropPx.sw * viewport.x
  const effSy = sourceCropPx.sy + sourceCropPx.sh * viewport.y
  const effSw = Math.max(1, sourceCropPx.sw * viewport.width)
  const effSh = Math.max(1, sourceCropPx.sh * viewport.height)
  const canvasShortEdge = Math.min(w, h)

  ctx.save()
  ctx.clearRect(0, 0, w, h)

  // 1. 背景层（C2）
  ctx.fillStyle = '#070810'
  ctx.fillRect(0, 0, w, h)
  const bg = canvasStyle.backgroundSource
  const bgOpacity = Math.max(0, Math.min(1, canvasStyle.patternOpacity ?? 1))
  if (bg.kind === 'pattern') {
    drawPatternBackground(ctx, w, h, bg.patternPreset, canvasStyle.patternScale || 1, styleScale, bgOpacity)
  } else if (bg.kind === 'dynamicFlow') {
    drawDynamicBackground(ctx, w, h, bg.dynamicPreset, outputTime, canvasStyle.patternScale || 1, styleScale, bgOpacity)
  } else if (media.backgroundMedia && (media.backgroundMediaWidth ?? 0) > 0 && (media.backgroundMediaHeight ?? 0) > 0) {
    drawCoverImage(
      ctx,
      media.backgroundMedia,
      media.backgroundMediaWidth!,
      media.backgroundMediaHeight!,
      w,
      h,
      (canvasStyle.backgroundBlur || 0) * styleScale,
      bgOpacity
    )
  } else {
    drawPatternBackground(ctx, w, h, '黑曜石网格', canvasStyle.patternScale || 1, styleScale, bgOpacity)
  }

  // 2. 主屏幕层（C3 圆角/阴影/边框 + C4 比例/裁切 + C5 样机外框 + C6/C7 源坐标打码聚光 + B3–B9 智能运镜与 3D 透视）
  const openState = openingScreenProgress(opening, outputTime)
  const openAlpha = Math.max(0, Math.min(1, openState.progress))
  if (media.screenSource && openAlpha > 0.001) {
    // C6 / C7：先在源画面坐标系应用局部模糊/马赛克与聚光灯，保证任何放大、裁切、3D 投影下严格锁死目标像素零漏遮
    const processedScreenSource = prepareSourceWithEffects(
      media.screenSource,
      Math.max(2, Math.round(media.screenWidth || 1920)),
      Math.max(2, Math.round(media.screenHeight || 1080)),
      outputTime,
      input.visualEffects
    )
    const cardCx = screenRect.x + screenRect.width / 2
    const cardCy = screenRect.y + screenRect.height / 2
    const shadow = clamp(canvasStyle.shadowStrength || 0, 0, 1)
    const identityMotion = isIdentityMotion(screenMotion)

    let rendered3D = false
    if (!identityMotion) {
      let openScale = 1
      let openOffsetX = 0
      let openRotX = 0
      if (openState.progress < 1) {
        if (opening.preset === '聚拢') {
          openScale = 0.72 + 0.28 * openState.progress
        } else if (opening.preset === '侧滑') {
          openOffsetX = (1 - openState.progress) * screenRect.width * 0.22
        } else if (opening.preset === '轻 3D') {
          openScale = 0.9 + 0.1 * openState.progress
          openRotX = (1 - openState.progress) * 24
        }
      }

      const motionScale = clamp(Number.isFinite(screenMotion.scale) ? screenMotion.scale : 1, 0.05, 8)
      const effectiveScale = motionScale * openScale
      const posX = Number.isFinite(screenMotion.position.x) ? screenMotion.position.x : 0.5
      const posY = Number.isFinite(screenMotion.position.y) ? screenMotion.position.y : 0.5
      const centerX = cardCx + (posX - 0.5) * w + openOffsetX
      const centerY = cardCy + (posY - 0.5) * h
      const scaledW = screenRect.width * effectiveScale
      const scaledH = screenRect.height * effectiveScale
      const motionRect: CompositionRect = {
        x: centerX - scaledW / 2,
        y: centerY - scaledH / 2,
        width: scaledW,
        height: scaledH,
      }

      const quad = projectScreen({
        rect: motionRect,
        rotationX: screenMotion.rotationX + openRotX,
        rotationY: screenMotion.rotationY,
        rotationZ: screenMotion.rotationZ,
        perspective: screenMotion.perspective,
        anchor: { x: centerX, y: centerY },
      })

      const desiredScale = clamp(Math.max(1, effectiveScale), 1, 2)
      const rawOffW = screenRect.width * desiredScale
      const rawOffH = screenRect.height * desiredScale
      const maxDim = 4096
      const capRatio = Math.max(rawOffW, rawOffH) > maxDim ? maxDim / Math.max(rawOffW, rawOffH) : 1
      const offW = Math.max(2, Math.round(rawOffW * capRatio))
      const offH = Math.max(2, Math.round(rawOffH * capRatio))
      const offCanvas = acquireCachedCanvas('card', offW, offH)
      const offCtx = offCanvas?.getContext('2d') ?? null

      if (offCanvas && offCtx) {
        offCtx.save()
        offCtx.clearRect(0, 0, offW, offH)
        offCtx.scale(offW / Math.max(1, screenRect.width), offH / Math.max(1, screenRect.height))
        drawScreenCardContent(
          offCtx,
          0,
          0,
          screenRect.width,
          screenRect.height,
          cornerRadiusPx,
          borderWidthPx,
          canvasStyle.borderColor || '#FFFFFF',
          processedScreenSource,
          effSx,
          effSy,
          effSw,
          effSh,
          canvasShortEdge,
          crop,
          viewport,
          input.smartFrame,
          input.cursorStyle
        )
        offCtx.restore()

        const mapper = quad.projector({ x: 0, y: 0, width: 1, height: 1 })
        const drawProjectedCardTo = (targetCtx: CanvasRenderingContext2D) => {
          if (shadow > 0.01) {
            targetCtx.save()
            if (
              traceProjectedRoundedRectPath(
                targetCtx,
                quad,
                mapper,
                screenRect.width,
                screenRect.height,
                cornerRadiusPx
              )
            ) {
              targetCtx.shadowColor = `rgba(0, 0, 0, ${(shadow * 0.62).toFixed(3)})`
              targetCtx.shadowBlur = Math.max(2, 48 * shadow * styleScale)
              targetCtx.shadowOffsetX = 0
              targetCtx.shadowOffsetY = 18 * shadow * styleScale
              targetCtx.fillStyle = '#000000'
              targetCtx.fill()
            }
            targetCtx.restore()
          }
          drawPerspectiveQuad(targetCtx, offCanvas, quad, 8)
        }

        // 若开场淡入半透明，先满不透明绘制到缓存层再整体合成，避免 8×8 三角外扩重叠产生双倍 Alpha 网格线
        if (openAlpha < 0.999) {
          const fadeCanvas = acquireCachedCanvas('fade', w, h)
          const fadeCtx = fadeCanvas?.getContext('2d') ?? null
          if (fadeCanvas && fadeCtx) {
            fadeCtx.save()
            fadeCtx.clearRect(0, 0, w, h)
            drawProjectedCardTo(fadeCtx)
            fadeCtx.restore()

            ctx.save()
            ctx.globalAlpha = openAlpha
            ctx.drawImage(fadeCanvas, 0, 0, w, h)
            ctx.restore()
          } else {
            ctx.save()
            ctx.globalAlpha = openAlpha
            drawProjectedCardTo(ctx)
            ctx.restore()
          }
        } else {
          drawProjectedCardTo(ctx)
        }
        rendered3D = true
      }
    }

    // 快速 2D 路径（screenMotion 恒等时保持 Stage 2 极高速与高精度；无 DOM 离屏环境时亦安全兜底）
    if (!rendered3D) {
      ctx.save()
      ctx.globalAlpha = openAlpha

      ctx.translate(cardCx, cardCy)

      // 开场位移与缩放（与 BackgroundRender.openingCardTransform 语义对齐）
      if (openState.progress < 1) {
        if (opening.preset === '聚拢') {
          const s = 0.72 + 0.28 * openState.progress
          ctx.scale(s, s)
        } else if (opening.preset === '侧滑') {
          ctx.translate((1 - openState.progress) * screenRect.width * 0.22, 0)
        } else if (opening.preset === '轻 3D') {
          const s = 0.9 + 0.1 * openState.progress
          const tiltRad = ((1 - openState.progress) * 24 * Math.PI) / 180
          ctx.scale(s, s * Math.max(0.45, Math.cos(tiltRad)))
        }
      }

      if (!identityMotion) {
        const posX = Number.isFinite(screenMotion.position.x) ? screenMotion.position.x : 0.5
        const posY = Number.isFinite(screenMotion.position.y) ? screenMotion.position.y : 0.5
        ctx.translate((posX - 0.5) * w, (posY - 0.5) * h)
        ctx.scale(screenMotion.scale, screenMotion.scale)
        if (Math.abs(screenMotion.rotationZ) > 0.01) {
          ctx.rotate((screenMotion.rotationZ * Math.PI) / 180)
        }
        const rxRad = (screenMotion.rotationX * Math.PI) / 180
        const ryRad = (screenMotion.rotationY * Math.PI) / 180
        const sxTilt = Math.max(0.35, Math.cos(ryRad))
        const syTilt = Math.max(0.35, Math.cos(rxRad))
        const skewX = Math.sin(ryRad) * 0.12
        const skewY = -Math.sin(rxRad) * 0.12
        ctx.transform(sxTilt, skewY, skewX, syTilt, 0, 0)
      }

      const localX = -screenRect.width / 2
      const localY = -screenRect.height / 2

      // 2a. 外部投影（C3）
      if (shadow > 0.01) {
        ctx.save()
        roundedRectPath(ctx, localX, localY, screenRect.width, screenRect.height, cornerRadiusPx)
        ctx.shadowColor = `rgba(0, 0, 0, ${(shadow * 0.62).toFixed(3)})`
        ctx.shadowBlur = Math.max(2, 48 * shadow * styleScale)
        ctx.shadowOffsetX = 0
        ctx.shadowOffsetY = 18 * shadow * styleScale
        ctx.fillStyle = '#000000'
        ctx.fill()
        ctx.restore()
      }

      // 2b + 2c. 圆角裁切源画面（含视口缩放 + 矢量光标/点击动效）+ 精准圆角描边边框
      drawScreenCardContent(
        ctx,
        localX,
        localY,
        screenRect.width,
        screenRect.height,
        cornerRadiusPx,
        borderWidthPx,
        canvasStyle.borderColor || '#FFFFFF',
        processedScreenSource,
        effSx,
        effSy,
        effSw,
        effSh,
        canvasShortEdge,
        crop,
        viewport,
        input.smartFrame,
        input.cursorStyle
      )

      // 2d. C5 设备样机外框（紧贴屏幕边缘，随开场与缩放同步变换）
      if (input.visualEffects?.deviceFrame && input.visualEffects.deviceFrame.preset !== 'none') {
        drawDeviceFrameAroundScreen(
          ctx,
          { x: localX, y: localY, width: screenRect.width, height: screenRect.height },
          styleScale,
          input.visualEffects.deviceFrame
        )
      }

      ctx.restore()
    }
  }

  // 2.9. Stage 6（D6 / D7）：画中画、圆形/自定义蒙版与可调人像美化
  if (input.pipOverlays && input.pipOverlays.length > 0 && input.pipMediaSources) {
    renderPipOverlays(
      ctx,
      w,
      h,
      styleScale,
      outputTime,
      input.pipOverlays,
      input.pipMediaSources
    )
  }

  // 3. Stage 5（C8 贴纸箭头标注 + C9 中文文字动画 + C10 受限沙箱 HTML 动效）按 zIndex 统一叠加
  drawCanvasVisualOverlays(ctx, layout, outputTime, input.visualEffects, input.htmlFrameImages)

  // 3.5. Stage 8（F2 / F3 / F4）：中英双语字幕确定性渲染（预览与成片像素一致）
  if (input.subtitles && input.subtitles.length > 0) {
    drawSubtitlesOverlay(ctx, w, h, styleScale, outputTime, input.subtitles, input.subtitleStyle)
  }

  // 4. 预留扩展覆盖层（画中画、字幕等）
  input.renderOverlays?.(ctx, layout)

  ctx.restore()
  return layout
}
