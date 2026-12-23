/**
 * DogSC Windows — 确定性高级视觉特效渲染与检测引擎（C5–C10 / C12）。
 *
 * 所有函数均为纯时间驱动、确定性渲染，可供实时预览 Canvas 与离线逐帧导出管线共用，
 * 保证预览与导出像素级一致。
 */

import type {
  AnnotationItem,
  ClipTransitionItem,
  ClipTransitionKind,
  DeviceFrameConfig,
  HtmlMotionOverlayItem,
  PrivacyMaskItem,
  SpotlightItem,
  StickerIconKind,
  TextOverlayItem,
  VisualEffectsConfig,
} from './VisualEffectsTypes'
import {
  type TimelineMap,
  resolvedOutputDuration,
  resolvedSourceEnd,
} from './TimelineMap'

const TIME_EPSILON = 1e-4

// ---------------------------------------------------------------- 模块级离屏 Canvas 复用池

let sourceEffectCanvas: HTMLCanvasElement | null = null
let pixelateTmpCanvas: HTMLCanvasElement | null = null
let blurTmpCanvas: HTMLCanvasElement | null = null
let transitionCanvas: HTMLCanvasElement | null = null
let fontMeasureCanvas: HTMLCanvasElement | null = null

export interface FontAvailabilityResult {
  available: boolean
  resolvedFont: string
  fallbackNotice?: string
}

const fontAvailabilityCache = new Map<string, FontAvailabilityResult>()

const GENERIC_FONT_FAMILIES = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
])

const FALLBACK_FONT_STACK = '"Microsoft YaHei", "PingFang SC", sans-serif'
const FONT_PROBE_SAMPLE = 'DogSC测试字体AbCdEf123456'

// ---------------------------------------------------------------- 基础几何与时间工具

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min
  if (v < min) return min
  if (v > max) return max
  return v
}

function clamp01(v: number): number {
  return clamp(v, 0, 1)
}

function isActiveAtTime(outputTime: number, startTime: number, endTime: number): boolean {
  return outputTime >= startTime - TIME_EPSILON && outputTime <= endTime + TIME_EPSILON
}

function easeOutCubic(p: number): number {
  const t = clamp01(p)
  return 1 - Math.pow(1 - t, 3)
}

function easeOutBack(p: number): number {
  const t = clamp01(p)
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
}

function ensureCanvas(
  existing: HTMLCanvasElement | null,
  width: number,
  height: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const canvas = existing ?? document.createElement('canvas')
  if (canvas.width !== w) canvas.width = w
  if (canvas.height !== h) canvas.height = h
  return canvas
}

function addRoundedRectSubpath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2))
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function clampPixelRect(
  normX: number,
  normY: number,
  normW: number,
  normH: number,
  sw: number,
  sh: number
): { rx: number; ry: number; rw: number; rh: number } {
  const minW = Math.min(2, sw)
  const minH = Math.min(2, sh)
  const x1 = clamp(Math.round(normX * sw), 0, Math.max(0, sw - minW))
  const y1 = clamp(Math.round(normY * sh), 0, Math.max(0, sh - minH))
  const x2 = clamp(Math.round((normX + normW) * sw), Math.min(sw, x1 + minW), sw)
  const y2 = clamp(Math.round((normH + normY) * sh), Math.min(sh, y1 + minH), sh)
  return {
    rx: x1,
    ry: y1,
    rw: Math.max(minW, x2 - x1),
    rh: Math.max(minH, y2 - y1),
  }
}

// ---------------------------------------------------------------- 1. C6 + C7 源画面坐标系预处理

function applyPrivacyMask(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  sw: number,
  sh: number,
  mask: PrivacyMaskItem
): void {
  const { rx, ry, rw, rh } = clampPixelRect(mask.x, mask.y, mask.width, mask.height, sw, sh)
  const strength = clamp(Number.isFinite(mask.strength) ? mask.strength : 0.6, 0.1, 1.0)

  if (mask.mode === 'pixelate') {
    const blockPx = Math.max(6, Math.round(6 + strength * 34))
    const smallW = Math.max(1, Math.round(rw / blockPx))
    const smallH = Math.max(1, Math.round(rh / blockPx))

    pixelateTmpCanvas = ensureCanvas(pixelateTmpCanvas, smallW, smallH)
    const pCtx = pixelateTmpCanvas?.getContext('2d')
    if (!pixelateTmpCanvas || !pCtx) return

    pCtx.save()
    pCtx.setTransform(1, 0, 0, 1, 0, 0)
    pCtx.imageSmoothingEnabled = true
    pCtx.clearRect(0, 0, smallW, smallH)
    pCtx.drawImage(canvas, rx, ry, rw, rh, 0, 0, smallW, smallH)
    pCtx.restore()

    ctx.save()
    ctx.beginPath()
    ctx.rect(rx, ry, rw, rh)
    ctx.clip()
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(pixelateTmpCanvas, 0, 0, smallW, smallH, rx, ry, rw, rh)
    ctx.restore()
    return
  }

  // mode === 'blur'：带边缘内扩采样 + 双遍高斯模糊，彻底避免边缘透漏原字或出现暗边
  const blurPx = Math.round(8 + strength * 28)
  const pad = Math.min(Math.max(blurPx * 2, 16), 96)
  const bw = rw + pad * 2
  const bh = rh + pad * 2

  blurTmpCanvas = ensureCanvas(blurTmpCanvas, bw, bh)
  const bCtx = blurTmpCanvas?.getContext('2d')
  if (!blurTmpCanvas || !bCtx) return

  const fillPaddedBuffer = (): void => {
    bCtx.save()
    bCtx.setTransform(1, 0, 0, 1, 0, 0)
    bCtx.filter = 'none'
    bCtx.imageSmoothingEnabled = true
    // 先将目标区域拉伸铺底，确保四周边距全不透明（避免边缘黑边/透字）
    bCtx.drawImage(canvas, rx, ry, rw, rh, 0, 0, bw, bh)
    // 再叠加源画布真实外扩像素
    const sx1 = Math.max(0, rx - pad)
    const sy1 = Math.max(0, ry - pad)
    const sx2 = Math.min(sw, rx + rw + pad)
    const sy2 = Math.min(sh, ry + rh + pad)
    const copyW = sx2 - sx1
    const copyH = sy2 - sy1
    if (copyW > 0 && copyH > 0) {
      bCtx.drawImage(
        canvas,
        sx1,
        sy1,
        copyW,
        copyH,
        sx1 - (rx - pad),
        sy1 - (ry - pad),
        copyW,
        copyH
      )
    }
    bCtx.restore()
  }

  // Pass 1：主模糊
  fillPaddedBuffer()
  ctx.save()
  ctx.beginPath()
  ctx.rect(rx, ry, rw, rh)
  ctx.clip()
  ctx.filter = `blur(${blurPx}px)`
  ctx.drawImage(blurTmpCanvas, rx - pad, ry - pad)
  ctx.filter = 'none'
  ctx.restore()

  // Pass 2：二次平滑，消除极高对比度小字残留轮廓
  const pass2Blur = Math.max(4, Math.round(blurPx * 0.65))
  fillPaddedBuffer()
  ctx.save()
  ctx.beginPath()
  ctx.rect(rx, ry, rw, rh)
  ctx.clip()
  ctx.filter = `blur(${pass2Blur}px)`
  ctx.drawImage(blurTmpCanvas, rx - pad, ry - pad)
  ctx.filter = 'none'
  ctx.restore()
}

function addSpotlightHolePath(
  ctx: CanvasRenderingContext2D,
  spot: SpotlightItem,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  scale: number
): void {
  if (spot.shape === 'ellipse') {
    const cx = rx + rw / 2
    const cy = ry + rh / 2
    ctx.moveTo(cx + rw / 2, cy)
    ctx.ellipse(cx, cy, Math.max(1, rw / 2), Math.max(1, rh / 2), 0, 0, Math.PI * 2)
    ctx.closePath()
  } else {
    const radius = Math.max(0, (Number.isFinite(spot.cornerRadius) ? spot.cornerRadius : 16) * scale)
    addRoundedRectSubpath(ctx, rx, ry, rw, rh, radius)
  }
}

function applySpotlight(
  ctx: CanvasRenderingContext2D,
  sw: number,
  sh: number,
  spot: SpotlightItem
): void {
  const { rx, ry, rw, rh } = clampPixelRect(spot.x, spot.y, spot.width, spot.height, sw, sh)
  const scale = Math.max(0.25, Math.min(sw, sh) / 1080)
  const dimOpacity = clamp(Number.isFinite(spot.dimOpacity) ? spot.dimOpacity : 0.65, 0.1, 0.95)

  // 1) evenodd 外围压暗层
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, sw, sh)
  addSpotlightHolePath(ctx, spot, rx, ry, rw, rh, scale)
  ctx.fillStyle = `rgba(0, 0, 0, ${dimOpacity.toFixed(3)})`
  ctx.fill('evenodd')
  ctx.restore()

  // 2) 高亮孔周围柔和亮边
  ctx.save()
  ctx.beginPath()
  addSpotlightHolePath(ctx, spot, rx, ry, rw, rh, scale)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)'
  ctx.lineWidth = Math.max(2, 4 * scale)
  ctx.shadowColor = 'rgba(255, 255, 255, 0.72)'
  ctx.shadowBlur = Math.max(6, 14 * scale)
  ctx.stroke()

  ctx.shadowBlur = 0
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)'
  ctx.lineWidth = Math.max(1.25, 1.8 * scale)
  ctx.stroke()
  ctx.restore()
}

/**
 * C6（局部模糊/马赛克）+ C7（聚光灯）源画面坐标系预处理。
 * 若当前时刻无生效遮罩与聚光灯，零拷贝直接返回原 `source`。
 */
export function prepareSourceWithEffects(
  source: CanvasImageSource,
  sw: number,
  sh: number,
  outputTime: number,
  effects?: VisualEffectsConfig | null
): CanvasImageSource {
  if (!effects || !(sw > 0) || !(sh > 0)) return source

  const activeMasks = effects.privacyMasks.filter(
    (m) => m.enabled && isActiveAtTime(outputTime, m.startTime, m.endTime)
  )
  const activeSpotlights = effects.spotlights.filter(
    (s) => s.enabled && isActiveAtTime(outputTime, s.startTime, s.endTime)
  )

  if (activeMasks.length === 0 && activeSpotlights.length === 0) {
    return source
  }

  const width = Math.max(1, Math.round(sw))
  const height = Math.max(1, Math.round(sh))
  sourceEffectCanvas = ensureCanvas(sourceEffectCanvas, width, height)
  const ctx = sourceEffectCanvas?.getContext('2d')
  if (!sourceEffectCanvas || !ctx) return source

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.filter = 'none'
  ctx.imageSmoothingEnabled = true
  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(source, 0, 0, width, height)

  for (const mask of activeMasks) {
    applyPrivacyMask(ctx, sourceEffectCanvas, width, height, mask)
  }

  for (const spot of activeSpotlights) {
    applySpotlight(ctx, width, height, spot)
  }

  ctx.restore()
  return sourceEffectCanvas
}

// ---------------------------------------------------------------- 2. C5 设备样机外框

function fillBezelRing(
  ctx: CanvasRenderingContext2D,
  outer: { x: number; y: number; w: number; h: number; r: number },
  inner: { x: number; y: number; w: number; h: number; r: number },
  baseColor: string,
  rimStrokeColor: string,
  rimWidth: number
): void {
  // 1) 主体外壳（evenodd 挖空屏幕区域，绝不遮挡画面内容）
  ctx.save()
  ctx.beginPath()
  addRoundedRectSubpath(ctx, outer.x, outer.y, outer.w, outer.h, outer.r)
  addRoundedRectSubpath(ctx, inner.x, inner.y, inner.w, inner.h, inner.r)
  ctx.fillStyle = baseColor
  ctx.fill('evenodd')

  // 2) 柔和金属光泽渐变叠层
  const sheen = ctx.createLinearGradient(outer.x, outer.y, outer.x, outer.y + outer.h)
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.14)')
  sheen.addColorStop(0.22, 'rgba(255, 255, 255, 0.03)')
  sheen.addColorStop(0.75, 'rgba(0, 0, 0, 0.04)')
  sheen.addColorStop(1, 'rgba(0, 0, 0, 0.24)')
  ctx.fillStyle = sheen
  ctx.fill('evenodd')
  ctx.restore()

  // 3) 外轮廓高光细边与屏幕内倒角细线
  ctx.save()
  ctx.beginPath()
  addRoundedRectSubpath(ctx, outer.x, outer.y, outer.w, outer.h, outer.r)
  ctx.strokeStyle = rimStrokeColor
  ctx.lineWidth = rimWidth
  ctx.stroke()

  ctx.beginPath()
  addRoundedRectSubpath(ctx, inner.x, inner.y, inner.w, inner.h, inner.r)
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)'
  ctx.lineWidth = Math.max(1, rimWidth * 0.65)
  ctx.stroke()
  ctx.restore()
}

function drawCameraLens(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.fillStyle = '#0b0e14'
  ctx.fill()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)'
  ctx.lineWidth = Math.max(0.8, radius * 0.22)
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(cx, cy, radius * 0.48, 0, Math.PI * 2)
  ctx.fillStyle = '#1e3a5f'
  ctx.fill()

  ctx.beginPath()
  ctx.arc(cx - radius * 0.22, cy - radius * 0.22, Math.max(0.6, radius * 0.18), 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(180, 225, 255, 0.78)'
  ctx.fill()
  ctx.restore()
}

/**
 * C5 设备样机外框：在 `screenRect` 外围绘制贴合边缘的纯矢量高质感设备外框。
 */
export function drawDeviceFrameAroundScreen(
  ctx: CanvasRenderingContext2D,
  screenRect: { x: number; y: number; width: number; height: number },
  styleScale: number,
  frame?: DeviceFrameConfig | null
): void {
  if (!frame || frame.preset === 'none') return
  const { x, y, width: w, height: h } = screenRect
  if (!(w > 0) || !(h > 0)) return

  const s = Math.max(0.2, Number.isFinite(styleScale) ? styleScale : 1)
  const bezelColor = frame.bezelColor || '#1c1f26'
  const innerR = Math.min(4 * s, w * 0.04, h * 0.04)

  ctx.save()

  if (frame.preset === 'desktopMonitor') {
    const sidePad = Math.max(8, Math.round(16 * s))
    const topPad = Math.max(10, Math.round(20 * s))
    const chinH = Math.max(18, Math.round(36 * s))
    const outerX = x - sidePad
    const outerY = y - topPad
    const outerW = w + sidePad * 2
    const outerH = h + topPad + chinH
    const outerR = Math.min(16 * s, outerW * 0.08, outerH * 0.08)

    fillBezelRing(
      ctx,
      { x: outerX, y: outerY, w: outerW, h: outerH, r: outerR },
      { x, y, w, h, r: innerR },
      bezelColor,
      'rgba(255, 255, 255, 0.24)',
      Math.max(1.2, 1.8 * s)
    )

    if (frame.showCameraDot) {
      drawCameraLens(ctx, x + w / 2, y - topPad / 2, Math.max(2.5, 3.8 * s))
    }

    // 下巴指示灯
    const ledY = y + h + chinH * 0.52
    ctx.save()
    ctx.beginPath()
    ctx.arc(x + w / 2, ledY, Math.max(2, 2.8 * s), 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(120, 210, 255, 0.85)'
    ctx.shadowColor = 'rgba(120, 210, 255, 0.7)'
    ctx.shadowBlur = Math.max(4, 8 * s)
    ctx.fill()
    ctx.restore()

    if (frame.showStand) {
      const neckTopW = Math.min(w * 0.14, 108 * s)
      const neckBotW = Math.min(w * 0.19, 146 * s)
      const neckH = Math.max(18, Math.round(44 * s))
      const neckY = outerY + outerH
      const cx = x + w / 2

      const neckGrad = ctx.createLinearGradient(cx - neckBotW / 2, neckY, cx + neckBotW / 2, neckY)
      neckGrad.addColorStop(0, '#5a6270')
      neckGrad.addColorStop(0.35, '#adb6c4')
      neckGrad.addColorStop(0.65, '#8c95a4')
      neckGrad.addColorStop(1, '#4c5360')

      ctx.beginPath()
      ctx.moveTo(cx - neckTopW / 2, neckY)
      ctx.lineTo(cx + neckTopW / 2, neckY)
      ctx.lineTo(cx + neckBotW / 2, neckY + neckH)
      ctx.lineTo(cx - neckBotW / 2, neckY + neckH)
      ctx.closePath()
      ctx.fillStyle = neckGrad
      ctx.fill()

      // 颈部顶部柔和投影线
      ctx.fillStyle = 'rgba(0, 0, 0, 0.34)'
      ctx.fillRect(cx - neckTopW / 2, neckY, neckTopW, Math.max(3, 6 * s))

      // 底部宽底座平板
      const baseW = Math.min(outerW * 0.46, 320 * s)
      const baseH = Math.max(7, Math.round(12 * s))
      const baseX = cx - baseW / 2
      const baseY = neckY + neckH - Math.max(1, 2 * s)
      const baseGrad = ctx.createLinearGradient(baseX, baseY, baseX + baseW, baseY)
      baseGrad.addColorStop(0, '#6a7280')
      baseGrad.addColorStop(0.5, '#d2d8e2')
      baseGrad.addColorStop(1, '#5c6472')

      ctx.beginPath()
      addRoundedRectSubpath(ctx, baseX, baseY, baseW, baseH, baseH / 2)
      ctx.fillStyle = baseGrad
      ctx.fill()
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)'
      ctx.lineWidth = Math.max(0.8, 1 * s)
      ctx.stroke()
    }
  } else if (frame.preset === 'laptopPro') {
    const sidePad = Math.max(8, Math.round(14 * s))
    const topPad = Math.max(12, Math.round(22 * s))
    const bottomPad = Math.max(10, Math.round(18 * s))
    const outerX = x - sidePad
    const outerY = y - topPad
    const outerW = w + sidePad * 2
    const outerH = h + topPad + bottomPad
    const outerR = Math.min(18 * s, outerW * 0.08, outerH * 0.08)

    fillBezelRing(
      ctx,
      { x: outerX, y: outerY, w: outerW, h: outerH, r: outerR },
      { x, y, w, h, r: innerR },
      bezelColor,
      'rgba(225, 232, 245, 0.28)',
      Math.max(1.2, 1.8 * s)
    )

    if (frame.showCameraDot) {
      const notchW = Math.min(w * 0.14, 72 * s)
      const notchH = Math.max(7, Math.min(topPad * 0.72, 13 * s))
      const notchX = x + (w - notchW) / 2
      const notchY = y - topPad + (topPad - notchH) / 2
      ctx.beginPath()
      addRoundedRectSubpath(ctx, notchX, notchY, notchW, notchH, notchH / 2)
      ctx.fillStyle = 'rgba(8, 10, 14, 0.85)'
      ctx.fill()
      drawCameraLens(ctx, x + w / 2, notchY + notchH / 2, Math.max(2.2, 3.2 * s))
    }

    if (frame.showStand) {
      const deckExtra = Math.max(18, Math.round(36 * s))
      const deckW = outerW + deckExtra * 2
      const deckH = Math.max(10, Math.round(18 * s))
      const deckX = outerX - deckExtra
      const deckY = outerY + outerH - Math.max(1, Math.round(2 * s))
      const deckGrad = ctx.createLinearGradient(deckX, deckY, deckX + deckW, deckY)
      deckGrad.addColorStop(0, '#7c8492')
      deckGrad.addColorStop(0.12, '#cfd6e0')
      deckGrad.addColorStop(0.5, '#dfe5ee')
      deckGrad.addColorStop(0.88, '#c5ccd8')
      deckGrad.addColorStop(1, '#6e7684')

      ctx.beginPath()
      addRoundedRectSubpath(ctx, deckX, deckY, deckW, deckH, Math.min(deckH * 0.55, 10 * s))
      ctx.fillStyle = deckGrad
      ctx.fill()

      // 铝合金底面暗边层次
      ctx.beginPath()
      addRoundedRectSubpath(
        ctx,
        deckX + 2 * s,
        deckY + deckH * 0.62,
        deckW - 4 * s,
        deckH * 0.38,
        deckH * 0.3
      )
      ctx.fillStyle = 'rgba(0, 0, 0, 0.22)'
      ctx.fill()

      // 居中开合凹槽
      const indentW = Math.min(w * 0.16, 92 * s)
      const indentH = Math.max(3, Math.round(5.5 * s))
      const indentX = x + (w - indentW) / 2
      ctx.beginPath()
      addRoundedRectSubpath(ctx, indentX, deckY, indentW, indentH, indentH / 2)
      ctx.fillStyle = 'rgba(42, 48, 58, 0.58)'
      ctx.fill()
    }
  } else {
    // 'phonePortrait' | 'phoneDark'
    const isDark = frame.preset === 'phoneDark'
    const sidePad = Math.max(10, Math.round(16 * s))
    const topPad = Math.max(18, Math.round(30 * s))
    const bottomPad = Math.max(16, Math.round(26 * s))
    const outerX = x - sidePad
    const outerY = y - topPad
    const outerW = w + sidePad * 2
    const outerH = h + topPad + bottomPad
    const outerR = Math.min(Math.round(34 * s), outerW * 0.22, outerH * 0.12)
    const phoneInnerR = Math.min(Math.round(12 * s), w * 0.06, h * 0.06)

    const bodyColor = isDark ? '#11141a' : bezelColor
    const metallicStroke = isDark ? 'rgba(130, 140, 160, 0.42)' : 'rgba(220, 228, 240, 0.72)'
    const btnColor = isDark ? '#2a2f3a' : '#8e96a6'

    // 侧边音量键、静音键与电源键凸起（位于外框外侧）
    const btnDepth = Math.max(2.5, Math.round(3.8 * s))
    const leftX = outerX - btnDepth
    const rightX = outerX + outerW
    ctx.fillStyle = btnColor

    const drawSideButton = (bx: number, by: number, bw: number, bh: number): void => {
      ctx.beginPath()
      addRoundedRectSubpath(ctx, bx, by, bw, bh, Math.min(bw, bh) / 2)
      ctx.fill()
    }

    drawSideButton(leftX, outerY + outerH * 0.17, btnDepth + 1, Math.max(12, 22 * s))
    drawSideButton(leftX, outerY + outerH * 0.25, btnDepth + 1, Math.max(20, 40 * s))
    drawSideButton(leftX, outerY + outerH * 0.34, btnDepth + 1, Math.max(20, 40 * s))
    drawSideButton(rightX - 1, outerY + outerH * 0.26, btnDepth + 1, Math.max(28, 54 * s))

    fillBezelRing(
      ctx,
      { x: outerX, y: outerY, w: outerW, h: outerH, r: outerR },
      { x, y, w, h, r: phoneInnerR },
      bodyColor,
      metallicStroke,
      Math.max(2, 3 * s)
    )

    // 顶部听筒 / 灵动岛胶囊（位于 topPad 内，绝不遮挡画面）
    if (frame.showCameraDot) {
      const islandW = Math.min(w * 0.32, 92 * s)
      const islandH = Math.max(8, Math.min(topPad * 0.52, 14 * s))
      const islandX = x + (w - islandW) / 2
      const islandY = y - topPad + (topPad - islandH) / 2
      ctx.beginPath()
      addRoundedRectSubpath(ctx, islandX, islandY, islandW, islandH, islandH / 2)
      ctx.fillStyle = '#07090d'
      ctx.fill()
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)'
      ctx.lineWidth = Math.max(0.8, 1 * s)
      ctx.stroke()
      drawCameraLens(
        ctx,
        islandX + islandW - islandH * 0.65,
        islandY + islandH / 2,
        Math.max(2, islandH * 0.28)
      )
    }

    // 底部 Home 指示条（位于 bottomPad 内）
    const homeW = Math.min(w * 0.34, 114 * s)
    const homeH = Math.max(2.5, 4 * s)
    const homeX = x + (w - homeW) / 2
    const homeY = y + h + (bottomPad - homeH) / 2
    ctx.beginPath()
    addRoundedRectSubpath(ctx, homeX, homeY, homeW, homeH, homeH / 2)
    ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.42)' : 'rgba(255, 255, 255, 0.62)'
    ctx.fill()
  }

  ctx.restore()
}

// ---------------------------------------------------------------- 3. C9 字体可用性检测与替代

/**
 * C9 字体可用性检测与自动替代。
 * 通过离屏 Canvas `measureText` 比对目标字体与基准回退字体的渲染宽度差异，
 * 未安装时自动回退至 `"Microsoft YaHei", "PingFang SC", sans-serif` 并给出中文提示。
 */
export function detectFontAvailability(fontFamily: string): FontAvailabilityResult {
  const rawName = typeof fontFamily === 'string' ? fontFamily : ''
  const cleaned = rawName.trim().replace(/^["']+|["']+$/g, '').replace(/["\\]/g, '')

  const cacheKey = `${rawName}::${cleaned}`
  const cached = fontAvailabilityCache.get(cacheKey)
  if (cached) return cached

  const makeFallback = (): FontAvailabilityResult => ({
    available: false,
    resolvedFont: FALLBACK_FONT_STACK,
    fallbackNotice: `字体「${rawName || cleaned}」未安装，已自动使用「Microsoft YaHei」替代`,
  })

  if (!cleaned) {
    const res = makeFallback()
    fontAvailabilityCache.set(cacheKey, res)
    return res
  }

  if (GENERIC_FONT_FAMILIES.has(cleaned.toLowerCase())) {
    const res: FontAvailabilityResult = {
      available: true,
      resolvedFont: `${cleaned}, "Microsoft YaHei", sans-serif`,
    }
    fontAvailabilityCache.set(cacheKey, res)
    return res
  }

  fontMeasureCanvas = ensureCanvas(fontMeasureCanvas, 16, 16)
  const ctx = fontMeasureCanvas?.getContext('2d')
  if (!ctx) {
    const res = makeFallback()
    fontAvailabilityCache.set(cacheKey, res)
    return res
  }

  ctx.font = '48px monospace'
  const baseMono = ctx.measureText(FONT_PROBE_SAMPLE).width
  ctx.font = `48px "${cleaned}", monospace`
  const testMono = ctx.measureText(FONT_PROBE_SAMPLE).width

  ctx.font = '48px serif'
  const baseSerif = ctx.measureText(FONT_PROBE_SAMPLE).width
  ctx.font = `48px "${cleaned}", serif`
  const testSerif = ctx.measureText(FONT_PROBE_SAMPLE).width

  const available = Math.abs(testMono - baseMono) > 0.1 || Math.abs(testSerif - baseSerif) > 0.1
  const res: FontAvailabilityResult = available
    ? {
        available: true,
        resolvedFont: `"${cleaned}", "Microsoft YaHei", sans-serif`,
      }
    : makeFallback()

  fontAvailabilityCache.set(cacheKey, res)
  return res
}

// ---------------------------------------------------------------- 4. C8 + C9 + C10 画布顶层视觉叠加

function drawStickerSymbol(
  ctx: CanvasRenderingContext2D,
  icon: StickerIconKind,
  radius: number,
  labelText: string
): void {
  ctx.save()
  ctx.fillStyle = '#ffffff'
  ctx.strokeStyle = '#ffffff'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  switch (icon) {
    case 'star': {
      const outerR = radius * 0.62
      const innerR = outerR * 0.44
      ctx.beginPath()
      for (let i = 0; i < 10; i++) {
        const angle = -Math.PI / 2 + (i * Math.PI) / 5
        const r = i % 2 === 0 ? outerR : innerR
        const px = Math.cos(angle) * r
        const py = Math.sin(angle) * r
        if (i === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      }
      ctx.closePath()
      ctx.fill()
      break
    }
    case 'check': {
      ctx.lineWidth = Math.max(2.5, radius * 0.22)
      ctx.beginPath()
      ctx.moveTo(-radius * 0.4, 0)
      ctx.lineTo(-radius * 0.1, radius * 0.34)
      ctx.lineTo(radius * 0.45, -radius * 0.32)
      ctx.stroke()
      break
    }
    case 'warning': {
      ctx.lineWidth = Math.max(2.5, radius * 0.2)
      ctx.beginPath()
      ctx.moveTo(0, -radius * 0.46)
      ctx.lineTo(0, radius * 0.12)
      ctx.stroke()

      ctx.beginPath()
      ctx.arc(0, radius * 0.4, Math.max(2, radius * 0.12), 0, Math.PI * 2)
      ctx.fill()
      break
    }
    case 'heart': {
      const s = radius * 0.56
      ctx.beginPath()
      ctx.moveTo(0, s * 0.85)
      ctx.bezierCurveTo(-s * 1.15, s * 0.12, -s * 0.95, -s * 0.85, 0, -s * 0.28)
      ctx.bezierCurveTo(s * 0.95, -s * 0.85, s * 1.15, s * 0.12, 0, s * 0.85)
      ctx.closePath()
      ctx.fill()
      break
    }
    case 'pointer': {
      const s = radius * 0.58
      ctx.beginPath()
      ctx.moveTo(-s * 0.52, -s * 0.72)
      ctx.lineTo(s * 0.68, s * 0.08)
      ctx.lineTo(s * 0.12, s * 0.18)
      ctx.lineTo(s * 0.36, s * 0.72)
      ctx.lineTo(s * 0.05, s * 0.84)
      ctx.lineTo(-s * 0.2, s * 0.3)
      ctx.lineTo(-s * 0.54, s * 0.58)
      ctx.closePath()
      ctx.fill()
      break
    }
    case 'number': {
      const numText = labelText.trim() || '1'
      const fontPx = Math.max(10, Math.round(radius * 1.05))
      ctx.font = `800 ${fontPx}px ${FALLBACK_FONT_STACK}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(numText, 0, radius * 0.04)
      break
    }
  }

  ctx.restore()
}

function drawAnnotationItem(
  ctx: CanvasRenderingContext2D,
  item: AnnotationItem,
  canvasWidth: number,
  canvasHeight: number,
  styleScale: number
): void {
  const ax = item.x * canvasWidth
  const ay = item.y * canvasHeight
  const aw = Math.max(4, item.width * canvasWidth)
  const ah = Math.max(4, item.height * canvasHeight)
  const cx = ax + aw / 2
  const cy = ay + ah / 2

  const color = item.color || '#ff4d4f'
  const strokeW = Math.max(1.5, (Number.isFinite(item.strokeWidth) ? item.strokeWidth : 4) * styleScale)
  const fillOpacity = clamp(Number.isFinite(item.fillOpacity) ? item.fillOpacity : 0.16, 0, 1)

  ctx.save()
  ctx.translate(cx, cy)
  if (Number.isFinite(item.rotationDeg) && Math.abs(item.rotationDeg) > 1e-4) {
    ctx.rotate((item.rotationDeg * Math.PI) / 180)
  }

  switch (item.kind) {
    case 'arrow': {
      const halfW = aw / 2
      const headLen = Math.min(aw * 0.45, Math.max(14 * styleScale, strokeW * 3.8))
      const headWing = Math.min(ah * 0.48, Math.max(headLen * 0.62, strokeW * 2.2))
      const startX = -halfW + strokeW * 0.5
      const shaftEndX = Math.max(startX, halfW - headLen * 0.72)

      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)'
      ctx.shadowBlur = Math.max(3, 6 * styleScale)
      ctx.strokeStyle = color
      ctx.fillStyle = color
      ctx.lineWidth = strokeW
      ctx.lineCap = 'round'

      ctx.beginPath()
      ctx.moveTo(startX, 0)
      ctx.lineTo(shaftEndX, 0)
      ctx.stroke()

      ctx.beginPath()
      ctx.moveTo(halfW, 0)
      ctx.lineTo(halfW - headLen, -headWing)
      ctx.lineTo(halfW - headLen * 0.72, 0)
      ctx.lineTo(halfW - headLen, headWing)
      ctx.closePath()
      ctx.fill()
      break
    }

    case 'rect': {
      const r = Math.min(12 * styleScale, aw * 0.2, ah * 0.2)
      ctx.beginPath()
      addRoundedRectSubpath(ctx, -aw / 2, -ah / 2, aw, ah, r)
      if (fillOpacity > 0.001) {
        ctx.save()
        ctx.globalAlpha *= fillOpacity
        ctx.fillStyle = color
        ctx.fill()
        ctx.restore()
      }
      ctx.strokeStyle = color
      ctx.lineWidth = strokeW
      ctx.stroke()
      break
    }

    case 'circle': {
      ctx.beginPath()
      ctx.ellipse(0, 0, Math.max(2, aw / 2), Math.max(2, ah / 2), 0, 0, Math.PI * 2)
      if (fillOpacity > 0.001) {
        ctx.save()
        ctx.globalAlpha *= fillOpacity
        ctx.fillStyle = color
        ctx.fill()
        ctx.restore()
      }
      ctx.strokeStyle = color
      ctx.lineWidth = strokeW
      ctx.stroke()
      break
    }

    case 'sticker': {
      const r = Math.max(8, Math.min(aw, ah) / 2)
      ctx.save()
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)'
      ctx.shadowBlur = Math.max(4, 10 * styleScale)
      ctx.beginPath()
      ctx.arc(0, 0, r, 0, Math.PI * 2)
      ctx.fillStyle = color
      ctx.fill()
      ctx.shadowBlur = 0
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)'
      ctx.lineWidth = Math.max(2, 2.8 * styleScale)
      ctx.stroke()
      ctx.restore()

      const numberFallback = item.badgeText?.trim() || item.label.match(/\d+/)?.[0] || '1'
      drawStickerSymbol(ctx, item.stickerIcon ?? 'star', r, numberFallback)
      break
    }

    case 'badge': {
      const r = Math.min(aw / 2, ah / 2)
      ctx.save()
      ctx.shadowColor = 'rgba(0, 0, 0, 0.32)'
      ctx.shadowBlur = Math.max(4, 8 * styleScale)
      ctx.beginPath()
      addRoundedRectSubpath(ctx, -aw / 2, -ah / 2, aw, ah, r)
      ctx.fillStyle = color
      ctx.fill()
      ctx.shadowBlur = 0
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)'
      ctx.lineWidth = Math.max(1, 1.5 * styleScale)
      ctx.stroke()
      ctx.restore()

      const text = (item.badgeText && item.badgeText.trim()) || item.label || '标注'
      const padX = Math.max(8, ah * 0.35)
      const availW = Math.max(12, aw - padX * 2)
      let fontPx = Math.max(11, Math.round(Math.min(ah * 0.52, 26 * styleScale)))
      ctx.font = `700 ${fontPx}px ${FALLBACK_FONT_STACK}`
      const measured = ctx.measureText(text).width
      if (measured > availW && measured > 0) {
        fontPx = Math.max(10, Math.floor(fontPx * (availW / measured)))
        ctx.font = `700 ${fontPx}px ${FALLBACK_FONT_STACK}`
      }
      ctx.fillStyle = '#ffffff'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(text, 0, fontPx * 0.04)
      break
    }
  }

  ctx.restore()
}

function wrapTextMultiline(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n')
  const lines: string[] = []

  for (const para of paragraphs) {
    const chars = Array.from(para)
    if (chars.length === 0) {
      lines.push('')
      continue
    }

    let current = ''
    for (const ch of chars) {
      const candidate = current + ch
      if (current.length > 0 && ctx.measureText(candidate).width > maxWidth) {
        // 对含空格的英文词组尽量在较靠后的空格处断行，中文无空格则直接按字符断行
        const lastSpace = current.lastIndexOf(' ')
        if (lastSpace > Math.floor(current.length * 0.45) && ch !== ' ') {
          lines.push(current.slice(0, lastSpace))
          current = current.slice(lastSpace + 1) + ch
        } else {
          lines.push(current)
          current = ch
        }
      } else {
        current = candidate
      }
    }
    if (current.length > 0) {
      lines.push(current)
    }
  }

  return lines.length > 0 ? lines : ['']
}

function sliceLinesByCodePoints(lines: string[], maxChars: number): string[] {
  let remaining = Math.max(0, maxChars)
  const out: string[] = []
  for (const line of lines) {
    if (remaining <= 0) {
      out.push('')
      continue
    }
    const chars = Array.from(line)
    if (chars.length <= remaining) {
      out.push(line)
      remaining -= chars.length
    } else {
      out.push(chars.slice(0, remaining).join(''))
      remaining = 0
    }
  }
  return out
}

function drawTextOverlayItem(
  ctx: CanvasRenderingContext2D,
  item: TextOverlayItem,
  outputTime: number,
  canvasWidth: number,
  canvasHeight: number,
  styleScale: number
): void {
  const totalDur = Math.max(0.05, item.endTime - item.startTime)
  const localT = clamp(outputTime - item.startTime, 0, totalDur)
  const remainT = clamp(item.endTime - outputTime, 0, totalDur)
  const rawAnimDur = Number.isFinite(item.animDuration) ? item.animDuration : 0.35
  const animDur = clamp(rawAnimDur, 0.05, totalDur * 0.5)
  const enterP = clamp01(localT / animDur)
  const exitP = clamp01(remainT / Math.min(animDur, 0.25))

  const fontInfo = detectFontAvailability(item.fontFamily || 'Microsoft YaHei')
  const fontPx = Math.max(12, Math.round((Number.isFinite(item.fontSize) ? item.fontSize : 42) * styleScale))
  const lineHeight = Math.round(fontPx * 1.35)
  const pad = Math.max(0, Math.round((Number.isFinite(item.padding) ? item.padding : 16) * styleScale))
  const maxBoxW = clamp(Number.isFinite(item.width) ? item.width : 0.6, 0.15, 0.96) * canvasWidth
  const maxTextW = Math.max(fontPx, maxBoxW - pad * 2)

  ctx.save()
  ctx.font = `600 ${fontPx}px ${fontInfo.resolvedFont}`

  const wrappedLines = wrapTextMultiline(ctx, item.text, maxTextW)
  let maxLineW = 0
  for (const line of wrappedLines) {
    const w = ctx.measureText(line).width
    if (w > maxLineW) maxLineW = w
  }

  let alpha = 1
  let offsetY = 0
  let scale = 1
  let visibleLines = wrappedLines

  switch (item.animation) {
    case 'none':
      break
    case 'fade': {
      alpha = Math.min(easeOutCubic(enterP), easeOutCubic(exitP))
      break
    }
    case 'slideUp': {
      const eIn = easeOutCubic(enterP)
      const eOut = easeOutCubic(exitP)
      alpha = Math.min(eIn, eOut)
      offsetY = (1 - eIn) * 32 * styleScale
      break
    }
    case 'pop': {
      const eIn = easeOutBack(enterP)
      const eOut = easeOutCubic(exitP)
      alpha = Math.min(easeOutCubic(enterP), eOut)
      scale = Math.max(0.05, (0.65 + 0.35 * eIn) * (0.9 + 0.1 * eOut))
      break
    }
    case 'typewriter': {
      const totalChars = wrappedLines.reduce((acc, l) => acc + Array.from(l).length, 0)
      const typeDur = Math.min(totalDur * 0.85, Math.max(0.15, rawAnimDur))
      const typeP = clamp01(localT / typeDur)
      const visibleCount =
        typeP >= 1 ? totalChars : Math.min(totalChars, Math.floor(totalChars * typeP + (localT > 0 ? 1 : 0)))
      visibleLines = sliceLinesByCodePoints(wrappedLines, visibleCount)
      alpha = easeOutCubic(exitP)
      break
    }
  }

  if (alpha <= 0.002) {
    ctx.restore()
    return
  }

  const boxW = Math.min(maxBoxW, Math.max(fontPx + pad * 2, Math.ceil(maxLineW) + pad * 2))
  const boxH = wrappedLines.length * lineHeight + pad * 2
  const align = item.align || 'center'

  let bx = item.x * canvasWidth
  if (align === 'center') bx -= boxW / 2
  else if (align === 'right') bx -= boxW
  let by = item.y * canvasHeight - boxH / 2

  // 边界自动钳制，防止文字卡片超出画布被截断
  const margin = Math.max(6, Math.round(10 * styleScale))
  bx = clamp(bx, margin, Math.max(margin, canvasWidth - boxW - margin))
  by = clamp(by, margin, Math.max(margin, canvasHeight - boxH - margin))

  const centerX = bx + boxW / 2
  const centerY = by + boxH / 2
  ctx.globalAlpha *= clamp01(alpha)
  ctx.translate(centerX, centerY + offsetY)
  if (Math.abs(scale - 1) > 1e-4) {
    ctx.scale(scale, scale)
  }
  ctx.translate(-centerX, -centerY)

  // 背景卡片
  const bg = (item.backgroundColor || '').trim()
  const hasBg = bg.length > 0 && bg !== 'transparent' && bg !== 'none'
  if (hasBg) {
    const radius = Math.min(14 * styleScale, boxH * 0.35, boxW * 0.25)
    ctx.beginPath()
    addRoundedRectSubpath(ctx, bx, by, boxW, boxH, radius)
    ctx.fillStyle = bg
    ctx.fill()
  }

  // 文字本体
  ctx.fillStyle = item.color || '#ffffff'
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  if (!hasBg) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
    ctx.shadowBlur = Math.max(3, 6 * styleScale)
    ctx.shadowOffsetY = Math.max(1, 2 * styleScale)
  }

  const textX = align === 'left' ? bx + pad : align === 'right' ? bx + boxW - pad : bx + boxW / 2
  for (let i = 0; i < visibleLines.length; i++) {
    const line = visibleLines[i]
    if (!line) continue
    const lineY = by + pad + (i + 0.5) * lineHeight
    ctx.fillText(line, textX, lineY)
  }

  ctx.restore()
}

type OverlayEntry =
  | { kind: 'annotation'; zIndex: number; order: number; item: AnnotationItem }
  | { kind: 'text'; zIndex: number; order: number; item: TextOverlayItem }
  | { kind: 'html'; zIndex: number; order: number; item: HtmlMotionOverlayItem }

/**
 * C8（标注/贴纸）+ C9（中文文字与动画）+ C10（受限 HTML 动效帧）统一按 `zIndex` 升序绘制到画布顶层。
 */
export function drawCanvasVisualOverlays(
  ctx: CanvasRenderingContext2D,
  layout: { canvasWidth: number; canvasHeight: number; styleScale: number },
  outputTime: number,
  effects?: VisualEffectsConfig | null,
  htmlFrameImages?: Map<string, CanvasImageSource>
): void {
  if (!effects) return
  const { canvasWidth, canvasHeight } = layout
  if (!(canvasWidth > 0) || !(canvasHeight > 0)) return
  const styleScale = Math.max(0.2, Number.isFinite(layout.styleScale) ? layout.styleScale : 1)

  const entries: OverlayEntry[] = []
  let order = 0

  for (const a of effects.annotations) {
    if (a.enabled && isActiveAtTime(outputTime, a.startTime, a.endTime)) {
      entries.push({ kind: 'annotation', zIndex: Number.isFinite(a.zIndex) ? a.zIndex : 0, order: order++, item: a })
    }
  }

  for (const t of effects.textOverlays) {
    if (t.enabled && t.text.trim().length > 0 && isActiveAtTime(outputTime, t.startTime, t.endTime)) {
      entries.push({ kind: 'text', zIndex: Number.isFinite(t.zIndex) ? t.zIndex : 0, order: order++, item: t })
    }
  }

  for (const h of effects.htmlMotions) {
    if (h.enabled && isActiveAtTime(outputTime, h.startTime, h.endTime)) {
      entries.push({ kind: 'html', zIndex: Number.isFinite(h.zIndex) ? h.zIndex : 0, order: order++, item: h })
    }
  }

  if (entries.length === 0) return

  entries.sort((a, b) => a.zIndex - b.zIndex || a.order - b.order)

  for (const entry of entries) {
    if (entry.kind === 'annotation') {
      ctx.save()
      const fade = entry.item.fadeOutSec
      if (fade && fade > 0) ctx.globalAlpha *= clamp((entry.item.endTime - outputTime) / fade, 0, 1)
      drawAnnotationItem(ctx, entry.item, canvasWidth, canvasHeight, styleScale)
      ctx.restore()
    } else if (entry.kind === 'text') {
      drawTextOverlayItem(ctx, entry.item, outputTime, canvasWidth, canvasHeight, styleScale)
    } else {
      const img = htmlFrameImages?.get(entry.item.id)
      if (!img) continue
      const hx = entry.item.x * canvasWidth
      const hy = entry.item.y * canvasHeight
      const hw = Math.max(1, entry.item.width * canvasWidth)
      const hh = Math.max(1, entry.item.height * canvasHeight)
      ctx.save()
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(img, hx, hy, hw, hh)
      ctx.restore()
    }
  }
}

// ---------------------------------------------------------------- 5. C12 片段间转场求解与双画面合成

export interface ActiveClipTransition {
  junctionIndex: number
  type: ClipTransitionKind
  progress: number
  prevSourceTime: number
  nextSourceTime: number
  duration: number
}

/**
 * C12 片段间转场求解：若 `outputTime` 落于某有效切点转场区间内，返回转场进度与前后片段对应的安全源时刻。
 */
export function evaluateClipTransition(
  outputTime: number,
  timelineMap: TimelineMap | null,
  transitions?: ClipTransitionItem[] | null
): ActiveClipTransition | null {
  if (!timelineMap || !transitions || transitions.length === 0) return null
  const segments = timelineMap.segments
  if (segments.length < 2) return null

  for (const tr of transitions) {
    if (!tr || tr.type === 'none' || !Number.isFinite(tr.duration) || tr.duration <= 0.01) {
      continue
    }
    const j = tr.junctionIndex
    if (!Number.isInteger(j) || j < 0 || j >= segments.length - 1) {
      continue
    }

    const prevSeg = segments[j]
    const nextSeg = segments[j + 1]
    const prevOutDur = resolvedOutputDuration(prevSeg)
    const nextOutDur = resolvedOutputDuration(nextSeg)
    const effDur = Math.min(tr.duration, prevOutDur * 0.45, nextOutDur * 0.45)
    if (!(effDur > 0.005)) continue

    const cutT = nextSeg.outputStart
    const startT = cutT - effDur / 2
    const endT = cutT + effDur / 2

    if (outputTime >= startT - TIME_EPSILON && outputTime <= endT + TIME_EPSILON) {
      const progress = clamp01((outputTime - startT) / effDur)

      const prevMaxEnd = Math.max(prevSeg.sourceStart, resolvedSourceEnd(prevSeg) - 0.04)
      const prevRawSource = prevSeg.sourceStart + (outputTime - prevSeg.outputStart) * prevSeg.playbackRate
      const prevSourceTime = clamp(prevRawSource, prevSeg.sourceStart, prevMaxEnd)

      const nextMaxEnd = Math.max(nextSeg.sourceStart, resolvedSourceEnd(nextSeg) - 0.04)
      const nextMinStart = Math.min(nextMaxEnd, nextSeg.sourceStart + 0.005)
      const nextRawSource = nextSeg.sourceStart + (outputTime - nextSeg.outputStart) * nextSeg.playbackRate
      const nextSourceTime = clamp(nextRawSource, nextMinStart, nextMaxEnd)

      return {
        junctionIndex: j,
        type: tr.type,
        progress,
        prevSourceTime,
        nextSourceTime,
        duration: effDur,
      }
    }
  }

  return null
}

/**
 * C12 双画面转场合成：复用模块级离屏 Canvas，全程满亮度覆盖、零黑帧。
 */
export function composeTransitionSourceFrame(
  prevSource: CanvasImageSource,
  nextSource: CanvasImageSource,
  width: number,
  height: number,
  type: ClipTransitionKind,
  progress: number
): CanvasImageSource {
  const p = clamp01(Number.isFinite(progress) ? progress : 0)
  if (type === 'none') {
    return p < 0.5 ? prevSource : nextSource
  }

  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  transitionCanvas = ensureCanvas(transitionCanvas, w, h)
  const ctx = transitionCanvas?.getContext('2d')
  if (!transitionCanvas || !ctx) {
    return p < 0.5 ? prevSource : nextSource
  }

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.filter = 'none'
  ctx.imageSmoothingEnabled = true

  switch (type) {
    case 'dissolve': {
      ctx.drawImage(prevSource, 0, 0, w, h)
      ctx.globalAlpha = p
      ctx.drawImage(nextSource, 0, 0, w, h)
      break
    }

    case 'slideLeft': {
      const dx = Math.round(p * w)
      ctx.drawImage(prevSource, -dx, 0, w, h)
      ctx.drawImage(nextSource, w - dx, 0, w, h)
      break
    }

    case 'zoomIn': {
      // prevSource 满不透明度微放大铺底（保证零黑边/零黑帧），nextSource 由 0.88x 放大至 1.0x 淡入
      const prevScale = 1 + p * 0.14
      const prevW = w * prevScale
      const prevH = h * prevScale
      ctx.drawImage(prevSource, (w - prevW) / 2, (h - prevH) / 2, prevW, prevH)

      const nextScale = 0.88 + p * 0.12
      const nextW = w * nextScale
      const nextH = h * nextScale
      ctx.globalAlpha = p
      ctx.drawImage(nextSource, (w - nextW) / 2, (h - nextH) / 2, nextW, nextH)
      break
    }

    case 'wipeLeft': {
      ctx.drawImage(prevSource, 0, 0, w, h)
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, 0, p * w, h)
      ctx.clip()
      ctx.drawImage(nextSource, 0, 0, w, h)
      ctx.restore()
      break
    }
  }

  ctx.restore()
  return transitionCanvas
}
