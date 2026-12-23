/**
 * DogSC Windows — 字幕核心引擎（F2 中英双语 / F3 SRT 往返与输出时间映射 / F4 样式编辑与统一 Canvas 渲染）
 *
 * 原则：
 *   1. 纯 TypeScript（除渲染函数外零 DOM 依赖），预览 CanvasPreview、单帧 PNG（H3）与离线导出（OfflineFrameExporter）
 *      全部调用同一个 `drawSubtitlesOverlay` 函数，保证横竖屏预览与成片像素一致。
 *   2. 严格处理 UTF-8 BOM、多行字幕、毫秒时间码与异常条目容错。
 */
import type { ExportRangeSpec } from '../../../export-options'
import type { SerializedSubtitleEntry } from '../../../project-types'
import { TimelineMap } from './TimelineMap'
import type { UnifiedOutputTimeline } from './UnifiedOutputTimeline'

export type SubtitlePositionMode = 'bottom' | 'top' | 'custom'
export type SubtitleAnimationKind = 'none' | 'fade' | 'slideUp' | 'highlight'
export type SubtitleDisplayMode = 'bilingual' | 'primaryOnly' | 'translationOnly'

export interface SubtitleStyleConfig {
  enabled: boolean
  fontFamily: string
  fontSize: number
  textColor: string
  translationColor: string
  outlineColor: string
  outlineWidth: number
  backgroundColor: string
  backgroundOpacity: number
  positionMode: SubtitlePositionMode
  /** 归一化垂直中心（0.08..0.92），仅 positionMode === 'custom' 时使用 */
  customY: number
  animation: SubtitleAnimationKind
  displayMode: SubtitleDisplayMode
  /** 最大宽度占比（0.5..0.94），避免横竖屏越界截断 */
  maxWidthRatio: number
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyleConfig = {
  enabled: true,
  fontFamily: 'Microsoft YaHei',
  fontSize: 44,
  textColor: '#FFFFFF',
  translationColor: '#FFE082',
  outlineColor: '#000000',
  outlineWidth: 4,
  backgroundColor: '#000000',
  backgroundOpacity: 0.58,
  positionMode: 'bottom',
  customY: 0.86,
  animation: 'fade',
  displayMode: 'bilingual',
  maxWidthRatio: 0.88,
}

export function normalizeSubtitleStyle(raw: unknown): SubtitleStyleConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SUBTITLE_STYLE }
  const o = raw as Record<string, unknown>
  const pos = o.positionMode
  const anim = o.animation
  const mode = o.displayMode
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : DEFAULT_SUBTITLE_STYLE.enabled,
    fontFamily: typeof o.fontFamily === 'string' && o.fontFamily.trim() ? o.fontFamily.trim() : DEFAULT_SUBTITLE_STYLE.fontFamily,
    fontSize: typeof o.fontSize === 'number' && Number.isFinite(o.fontSize) ? Math.max(16, Math.min(120, o.fontSize)) : DEFAULT_SUBTITLE_STYLE.fontSize,
    textColor: typeof o.textColor === 'string' && o.textColor.trim() ? o.textColor.trim() : DEFAULT_SUBTITLE_STYLE.textColor,
    translationColor: typeof o.translationColor === 'string' && o.translationColor.trim() ? o.translationColor.trim() : DEFAULT_SUBTITLE_STYLE.translationColor,
    outlineColor: typeof o.outlineColor === 'string' && o.outlineColor.trim() ? o.outlineColor.trim() : DEFAULT_SUBTITLE_STYLE.outlineColor,
    outlineWidth: typeof o.outlineWidth === 'number' && Number.isFinite(o.outlineWidth) ? Math.max(0, Math.min(14, o.outlineWidth)) : DEFAULT_SUBTITLE_STYLE.outlineWidth,
    backgroundColor: typeof o.backgroundColor === 'string' && o.backgroundColor.trim() ? o.backgroundColor.trim() : DEFAULT_SUBTITLE_STYLE.backgroundColor,
    backgroundOpacity: typeof o.backgroundOpacity === 'number' && Number.isFinite(o.backgroundOpacity) ? Math.max(0, Math.min(1, o.backgroundOpacity)) : DEFAULT_SUBTITLE_STYLE.backgroundOpacity,
    positionMode: pos === 'top' || pos === 'custom' || pos === 'bottom' ? pos : DEFAULT_SUBTITLE_STYLE.positionMode,
    customY: typeof o.customY === 'number' && Number.isFinite(o.customY) ? Math.max(0.08, Math.min(0.92, o.customY)) : DEFAULT_SUBTITLE_STYLE.customY,
    animation: anim === 'none' || anim === 'fade' || anim === 'slideUp' || anim === 'highlight' ? anim : DEFAULT_SUBTITLE_STYLE.animation,
    displayMode: mode === 'bilingual' || mode === 'primaryOnly' || mode === 'translationOnly' ? mode : DEFAULT_SUBTITLE_STYLE.displayMode,
    maxWidthRatio: typeof o.maxWidthRatio === 'number' && Number.isFinite(o.maxWidthRatio) ? Math.max(0.5, Math.min(0.94, o.maxWidthRatio)) : DEFAULT_SUBTITLE_STYLE.maxWidthRatio,
  }
}

// ---------------------------------------------------------------- F3: SRT 解析与导出

export interface SrtParseResult {
  entries: SerializedSubtitleEntry[]
  warnings: string[]
}

const SRT_TIME_RE = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/

export function parseSrtTimestamp(token: string): number | null {
  const m = SRT_TIME_RE.exec(token.trim())
  if (!m) return null
  const hh = Number(m[1])
  const mm = Number(m[2])
  const ss = Number(m[3])
  const msStr = m[4].padEnd(3, '0').slice(0, 3)
  const ms = Number(msStr)
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || !Number.isFinite(ss) || !Number.isFinite(ms)) {
    return null
  }
  if (mm >= 60 || ss >= 60) return null
  return hh * 3600 + mm * 60 + ss + ms / 1000
}

export function formatSrtTimestamp(seconds: number): string {
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const totalMs = Math.round(clamped * 1000)
  const ms = totalMs % 1000
  const totalSec = Math.floor(totalMs / 1000)
  const ss = totalSec % 60
  const totalMin = Math.floor(totalSec / 60)
  const mm = totalMin % 60
  const hh = Math.floor(totalMin / 60)
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

export function parseSrt(raw: string): SrtParseResult {
  const cleaned = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const blocks = cleaned.split(/\n{2,}/)
  const entries: SerializedSubtitleEntry[] = []
  const warnings: string[] = []

  blocks.forEach((rawBlock, idx) => {
    const lines = rawBlock.split('\n').map(l => l.trimEnd()).filter((l, i, arr) => {
      if (i === 0 && l.trim() === '') return false
      if (i === arr.length - 1 && l.trim() === '') return false
      return true
    })
    if (lines.length === 0) return

    let timeLineIndex = lines.findIndex(l => l.includes('-->'))
    if (timeLineIndex < 0) {
      warnings.push(`第 ${idx + 1} 块缺少有效时间码行（-->），已跳过`)
      return
    }
    const timeLine = lines[timeLineIndex]
    const parts = timeLine.split('-->')
    if (parts.length < 2) {
      warnings.push(`第 ${idx + 1} 块时间码格式异常：${timeLine}`)
      return
    }
    const start = parseSrtTimestamp(parts[0])
    const end = parseSrtTimestamp(parts[1])
    if (start === null || end === null || end <= start) {
      warnings.push(`第 ${idx + 1} 块起止时间非法（${timeLine}），已跳过`)
      return
    }

    const textLines = lines.slice(timeLineIndex + 1).filter(l => l.trim().length > 0)
    if (textLines.length === 0) {
      warnings.push(`第 ${idx + 1} 块字幕正文为空，已跳过`)
      return
    }

    entries.push({
      id: `sub_${entries.length + 1}_${Math.round(start * 1000)}`,
      startTime: Number(start.toFixed(3)),
      endTime: Number(end.toFixed(3)),
      text: textLines.join('\n'),
    })
  })

  entries.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime)
  return { entries, warnings }
}

/**
 * 将源时间轴上的字幕映射到剪辑/变速后的输出时间轴（用于 F3 剪辑后按输出时间导出 SRT）。
 * 若 `subtitlesAreSourceTime === false`（字幕本就在输出时间上），直接按区间裁剪与规范化返回。
 */
export function mapSubtitlesToOutputTime(
  entries: SerializedSubtitleEntry[],
  timelineMap: TimelineMap | null,
  subtitlesAreSourceTime = false
): SerializedSubtitleEntry[] {
  if (!timelineMap || !subtitlesAreSourceTime) {
    return entries
      .filter(e => Number.isFinite(e.startTime) && Number.isFinite(e.endTime) && e.endTime > e.startTime)
      .map(e => ({ ...e }))
      .sort((a, b) => a.startTime - b.startTime)
  }

  const mapped: SerializedSubtitleEntry[] = []
  for (const entry of entries) {
    for (const seg of timelineMap.segments) {
      const segSrcEnd = seg.sourceStart + seg.sourceDuration
      const overlapStart = Math.max(entry.startTime, seg.sourceStart)
      const overlapEnd = Math.min(entry.endTime, segSrcEnd)
      if (overlapEnd - overlapStart <= 0.005) continue
      const outStart = seg.outputStart + (overlapStart - seg.sourceStart) / seg.playbackRate
      const outEnd = seg.outputStart + (overlapEnd - seg.sourceStart) / seg.playbackRate
      if (outEnd - outStart <= 0.005) continue
      mapped.push({
        ...entry,
        id: `${entry.id}_${seg.id}`,
        startTime: Number(outStart.toFixed(3)),
        endTime: Number(outEnd.toFixed(3)),
      })
    }
  }
  mapped.sort((a, b) => a.startTime - b.startTime)
  return mapped
}

/**
 * R06：将工程字幕按各自时间域（source / output）统一映射到最终输出时间轴，
 * 并可选按导出范围 `[range.start, range.end]` 求交并重设零点。
 *
 * 预览、单帧 PNG、离线烧录导出与 SRT 导出共用同一份映射逻辑，保证彻底一致：
 * - `timeDomain === 'source'`（ASR / 源对齐 SRT）：仅保留与保留片段有交集的部分，随删段/变速/曲线/多源/定格精确映射。
 * - `timeDomain === 'output'`（手工输出时间字幕或旧工程默认）：严格裁剪到 `[0, outputDuration]`，越界字幕绝不残留。
 */
export function resolveSubtitlesForOutput(
  entries: SerializedSubtitleEntry[],
  unifiedTimeline: UnifiedOutputTimeline | null,
  opts?: {
    range?: ExportRangeSpec | null
    fallbackDuration?: number
    /** 无 timeDomain 字段的旧条目默认按哪个域处理（默认 'output'，按输出总时长钳制防越界） */
    defaultDomain?: 'source' | 'output'
  }
): SerializedSubtitleEntry[] {
  if (!Array.isArray(entries) || entries.length === 0) return []
  const defaultDomain = opts?.defaultDomain ?? 'output'
  const totalOut = unifiedTimeline
    ? unifiedTimeline.outputDuration
    : Math.max(0, Number.isFinite(opts?.fallbackDuration) ? opts!.fallbackDuration! : Infinity)

  const resolved: SerializedSubtitleEntry[] = []

  for (const entry of entries) {
    if (!entry || !Number.isFinite(entry.startTime) || !Number.isFinite(entry.endTime) || entry.endTime <= entry.startTime) {
      continue
    }
    const domain = entry.timeDomain ?? defaultDomain

    if (domain === 'source' && unifiedTimeline) {
      for (const seg of unifiedTimeline.segments) {
        if (entry.mediaId && seg.mediaId && entry.mediaId !== seg.mediaId) continue
        const segSrcEnd = seg.sourceStart + seg.sourceDuration
        const overlapStart = Math.max(entry.startTime, seg.sourceStart)
        const overlapEnd = Math.min(entry.endTime, segSrcEnd)
        if (overlapEnd - overlapStart <= 0.005) continue
        const uStart = seg.editedStart + (overlapStart - seg.sourceStart) / seg.playbackRate
        const uEnd = seg.editedStart + (overlapEnd - seg.sourceStart) / seg.playbackRate
        const outStart = unifiedTimeline.editedTimeToOutputTime(uStart)
        const outEnd = unifiedTimeline.editedTimeToOutputTime(uEnd)
        if (outEnd - outStart <= 0.005) continue
        resolved.push({
          ...entry,
          id: unifiedTimeline.segments.length > 1 ? `${entry.id}_${seg.id}` : entry.id,
          startTime: Number(outStart.toFixed(3)),
          endTime: Number(outEnd.toFixed(3)),
          timeDomain: 'output',
        })
      }
    } else {
      const clampedStart = Math.max(0, entry.startTime)
      const clampedEnd = Number.isFinite(totalOut) ? Math.min(totalOut, entry.endTime) : entry.endTime
      if (clampedEnd - clampedStart <= 0.005) continue
      resolved.push({
        ...entry,
        startTime: Number(clampedStart.toFixed(3)),
        endTime: Number(clampedEnd.toFixed(3)),
        timeDomain: 'output',
      })
    }
  }

  let finalList = resolved
  if (opts?.range && Number.isFinite(opts.range.start) && Number.isFinite(opts.range.end) && opts.range.end > opts.range.start + 0.005) {
    const rStart = Math.max(0, opts.range.start)
    const rEnd = opts.range.end
    finalList = []
    for (const e of resolved) {
      const cs = Math.max(rStart, e.startTime)
      const ce = Math.min(rEnd, e.endTime)
      if (ce - cs <= 0.005) continue
      finalList.push({
        ...e,
        startTime: Number((cs - rStart).toFixed(3)),
        endTime: Number((ce - rStart).toFixed(3)),
      })
    }
  }

  finalList.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime)
  return finalList
}

export function formatSrt(
  entries: SerializedSubtitleEntry[],
  opts?: {
    displayMode?: SubtitleDisplayMode
    timelineMap?: TimelineMap | null
    unifiedTimeline?: UnifiedOutputTimeline | null
    range?: ExportRangeSpec | null
    fallbackDuration?: number
    subtitlesAreSourceTime?: boolean
  }
): string {
  const mode = opts?.displayMode ?? 'bilingual'
  const list = opts?.unifiedTimeline
    ? resolveSubtitlesForOutput(entries, opts.unifiedTimeline, {
        range: opts.range ?? null,
        fallbackDuration: opts.fallbackDuration,
        defaultDomain: opts.subtitlesAreSourceTime ? 'source' : 'output',
      })
    : mapSubtitlesToOutputTime(
        entries,
        opts?.timelineMap ?? null,
        Boolean(opts?.subtitlesAreSourceTime)
      )
  const blocks: string[] = []
  let index = 1
  for (const e of list) {
    const primary = (e.text || '').trim()
    const trans = (e.translation || '').trim()
    let body = ''
    if (mode === 'primaryOnly') {
      body = primary
    } else if (mode === 'translationOnly') {
      body = trans || primary
    } else {
      body = trans ? `${primary}\n${trans}` : primary
    }
    if (!body) continue
    blocks.push(
      `${index}\n${formatSrtTimestamp(e.startTime)} --> ${formatSrtTimestamp(e.endTime)}\n${body}`
    )
    index += 1
  }
  return blocks.join('\n\n') + (blocks.length > 0 ? '\n' : '')
}

// ---------------------------------------------------------------- F2: 本地离线中英双语翻译词典

const ZH_TO_EN_PHRASES: [string, string][] = [
  ['欢迎使用 DogSC 屏幕录制工具', 'Welcome to DogSC Screen Recorder'],
  ['欢迎使用', 'Welcome to'],
  ['屏幕录制', 'screen recording'],
  ['视频剪辑', 'video editing'],
  ['导出成片', 'export final video'],
  ['导出成功', 'Export succeeded'],
  ['自动剪辑', 'AI auto-edit'],
  ['人声增强', 'voice enhancement'],
  ['背景音乐', 'background music'],
  ['麦克风降噪', 'microphone noise reduction'],
  ['中英双语字幕', 'bilingual Chinese-English subtitles'],
  ['双语字幕', 'bilingual subtitles'],
  ['画中画', 'picture-in-picture'],
  ['快捷键', 'keyboard shortcut'],
  ['点击这里', 'click here'],
  ['开始录制', 'start recording'],
  ['停止录制', 'stop recording'],
  ['演示视频', 'demo video'],
  ['大家好', 'Hello everyone'],
  ['你好世界', 'Hello World'],
  ['你好', 'Hello'],
  ['谢谢观看', 'Thanks for watching'],
  ['接下来', 'Next'],
  ['现在我们来看', 'Now let us look at'],
  ['保存工程', 'save project'],
  ['测试字幕', 'test subtitle'],
]

const EN_TO_ZH_PHRASES: [string, string][] = ZH_TO_EN_PHRASES.map(([zh, en]) => [en, zh])

export function translateLineOffline(text: string, direction: 'zh-en' | 'en-zh'): string | null {
  const src = text.trim()
  if (!src) return ''
  const table = direction === 'zh-en' ? ZH_TO_EN_PHRASES : EN_TO_ZH_PHRASES
  const lowerSrc = src.toLowerCase()
  for (const [k, v] of table) {
    if (lowerSrc === k.toLowerCase()) return v
  }
  // R11：严禁对未命中的完整句加 [EN]/[中文] 占位前缀假装翻译成功；未命中时返回 null 交由离线神经翻译模型处理或诚实报错
  return null
}

export function translateSubtitleEntries(
  entries: SerializedSubtitleEntry[],
  direction: 'zh-en' | 'en-zh'
): SerializedSubtitleEntry[] {
  return entries.map(e => {
    const lines = e.text.split('\n')
    const translated: string[] = []
    for (const line of lines) {
      const hit = translateLineOffline(line, direction)
      if (hit === null) {
        throw new Error(`本地词表未覆盖该句子，请安装并使用本地离线神经翻译模型：${line}`)
      }
      translated.push(hit)
    }
    return {
      ...e,
      translation: translated.join('\n'),
    }
  })
}

// ---------------------------------------------------------------- F4: 统一 Canvas 字幕渲染

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const result: string[] = []
  for (const para of text.split('\n')) {
    if (!para) continue
    if (ctx.measureText(para).width <= maxWidth) {
      result.push(para)
      continue
    }
    let cur = ''
    for (const ch of Array.from(para)) {
      const next = cur + ch
      if (ctx.measureText(next).width > maxWidth && cur.length > 0) {
        result.push(cur)
        cur = ch
      } else {
        cur = next
      }
    }
    if (cur) result.push(cur)
  }
  return result
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim()
  let r = 0
  let g = 0
  let b = 0
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16)
    g = parseInt(clean[1] + clean[1], 16)
    b = parseInt(clean[2] + clean[2], 16)
  } else if (clean.length >= 6) {
    r = parseInt(clean.slice(0, 2), 16)
    g = parseInt(clean.slice(2, 4), 16)
    b = parseInt(clean.slice(4, 6), 16)
  }
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(0,0,0,${alpha.toFixed(3)})`
  }
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`
}

export function drawSubtitlesOverlay(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  styleScale: number,
  outputTime: number,
  subtitles: SerializedSubtitleEntry[] | undefined,
  rawStyle?: SubtitleStyleConfig | null
): void {
  if (!subtitles || subtitles.length === 0) return
  const style = normalizeSubtitleStyle(rawStyle)
  if (!style.enabled) return

  const active = subtitles.filter(
    s => outputTime >= s.startTime - 1e-4 && outputTime <= s.endTime + 1e-4
  )
  if (active.length === 0) return
  const entry = active[active.length - 1]

  const primaryText = (entry.text || '').trim()
  const transText = (entry.translation || '').trim()
  const showPrimary =
    (style.displayMode === 'bilingual' || style.displayMode === 'primaryOnly') && primaryText.length > 0
  const showTranslation =
    (style.displayMode === 'bilingual' || style.displayMode === 'translationOnly') && transText.length > 0
  if (!showPrimary && !showTranslation) return

  const dur = Math.max(0.05, entry.endTime - entry.startTime)
  const localT = Math.max(0, Math.min(dur, outputTime - entry.startTime))
  const inDur = Math.min(0.22, dur * 0.35)
  const outDur = Math.min(0.18, dur * 0.3)

  let alpha = 1
  let slideOffsetY = 0
  let scaleBoost = 1
  if (style.animation === 'fade') {
    if (localT < inDur) alpha = localT / inDur
    else if (localT > dur - outDur) alpha = Math.max(0, (dur - localT) / outDur)
  } else if (style.animation === 'slideUp') {
    const p = localT < inDur ? localT / inDur : 1
    const ease = 1 - Math.pow(1 - p, 3)
    alpha = ease
    slideOffsetY = (1 - ease) * 28 * styleScale
  } else if (style.animation === 'highlight') {
    const p = localT < inDur ? localT / inDur : 1
    scaleBoost = 0.94 + 0.06 * Math.min(1, p)
  }

  const safeMarginX = Math.max(16, Math.round(canvasWidth * 0.04))
  const safeMarginY = Math.max(16, Math.round(canvasHeight * 0.04))
  const maxTextW = Math.max(80, Math.min(canvasWidth - safeMarginX * 2, canvasWidth * style.maxWidthRatio))

  const primaryFontPx = Math.max(14, Math.round(style.fontSize * styleScale * scaleBoost))
  const transFontPx = Math.max(12, Math.round(primaryFontPx * 0.82))
  const fontStack = `"${style.fontFamily}", "Microsoft YaHei", "Segoe UI", sans-serif`

  ctx.save()
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  interface RenderLine {
    text: string
    fontPx: number
    color: string
    lineHeight: number
  }
  const renderLines: RenderLine[] = []
  if (showPrimary) {
    ctx.font = `700 ${primaryFontPx}px ${fontStack}`
    for (const line of wrapTextLines(ctx, primaryText, maxTextW)) {
      renderLines.push({
        text: line,
        fontPx: primaryFontPx,
        color: style.textColor,
        lineHeight: Math.round(primaryFontPx * 1.32),
      })
    }
  }
  if (showTranslation) {
    ctx.font = `600 ${transFontPx}px ${fontStack}`
    for (const line of wrapTextLines(ctx, transText, maxTextW)) {
      renderLines.push({
        text: line,
        fontPx: transFontPx,
        color: style.translationColor,
        lineHeight: Math.round(transFontPx * 1.28),
      })
    }
  }

  if (renderLines.length === 0) {
    ctx.restore()
    return
  }

  let boxW = 0
  let totalH = 0
  for (const rl of renderLines) {
    ctx.font = `${rl.fontPx === primaryFontPx ? 700 : 600} ${rl.fontPx}px ${fontStack}`
    boxW = Math.max(boxW, ctx.measureText(rl.text).width)
    totalH += rl.lineHeight
  }

  const padX = Math.max(12, Math.round(22 * styleScale))
  const padY = Math.max(8, Math.round(12 * styleScale))
  const bgW = Math.min(canvasWidth - safeMarginX * 2, boxW + padX * 2)
  const bgH = totalH + padY * 2

  let anchorY: number
  if (style.positionMode === 'top') {
    anchorY = safeMarginY + bgH / 2
  } else if (style.positionMode === 'custom') {
    anchorY = canvasHeight * style.customY
  } else {
    anchorY = canvasHeight - safeMarginY - bgH / 2
  }
  // 严格安全边距钳制，确保横竖屏都不截断越界
  anchorY = Math.max(safeMarginY + bgH / 2, Math.min(canvasHeight - safeMarginY - bgH / 2, anchorY + slideOffsetY))

  const bgX = (canvasWidth - bgW) / 2
  const bgY = anchorY - bgH / 2
  const radius = Math.max(4, Math.round(10 * styleScale))

  if (style.backgroundOpacity > 0.01) {
    ctx.fillStyle = hexToRgba(style.backgroundColor, style.backgroundOpacity)
    ctx.beginPath()
    ctx.roundRect(bgX, bgY, bgW, bgH, radius)
    ctx.fill()
  }

  if (style.animation === 'highlight') {
    ctx.strokeStyle = 'rgba(255, 224, 130, 0.85)'
    ctx.lineWidth = Math.max(1.5, 2.5 * styleScale)
    ctx.beginPath()
    ctx.roundRect(bgX, bgY, bgW, bgH, radius)
    ctx.stroke()
  }

  const strokePx = Math.max(0, style.outlineWidth * styleScale)
  let cursorY = bgY + padY
  for (const rl of renderLines) {
    const cy = cursorY + rl.lineHeight / 2
    ctx.font = `${rl.fontPx === primaryFontPx ? 700 : 600} ${rl.fontPx}px ${fontStack}`
    if (strokePx > 0.1) {
      ctx.lineWidth = strokePx * 2
      ctx.lineJoin = 'round'
      ctx.strokeStyle = style.outlineColor
      ctx.strokeText(rl.text, canvasWidth / 2, cy, maxTextW)
    }
    ctx.fillStyle = rl.color
    ctx.fillText(rl.text, canvasWidth / 2, cy, maxTextW)
    cursorY += rl.lineHeight
  }

  ctx.restore()
}
