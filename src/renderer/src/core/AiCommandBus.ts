/**
 * DogSC Windows — AI 事务命令总线、AI 自动剪辑分析与自然语言动效生成（F5 / F10 / F11）
 *
 * 原则：
 *   1. 白名单命令模型：拒绝任何越权/未知命令或非法参数。
 *   2. 严格事务性（F11）：
 *      - `previewAiProposal` 只在深拷贝上试运行并输出结构化预览差异，绝不改动原工程；
 *      - `applyAiProposalAtomic` 要么整批成功返回新状态（在 Store 中合为单一可撤销步），
 *        要么在任意单步失败/取消/超时时抛出错误，零半次编辑残留。
 */
import type { SerializedAudioProcessingConfig, SerializedSubtitleEntry } from '../../../project-types'
import {
  DEFAULT_SUBTITLE_STYLE,
  normalizeSubtitleStyle,
  type SubtitleStyleConfig,
} from './SubtitleEngine'
import type { ProjectDocumentState } from './ProjectExtendedModel'
import {
  makeRecordingSegment,
  randomUUID,
  type RecordingSegment,
} from './ProjectTimeline'
import { buildUnifiedTimelineFromDocument } from './UnifiedOutputTimeline'
import {
  DEFAULT_VISUAL_EFFECTS,
  sanitizeVisualEffectsConfig,
  type AnnotationItem,
  type HtmlMotionOverlayItem,
  type TextOverlayItem,
} from './VisualEffectsTypes'
import { makeClip } from './ZoomAnimation'

// ---------------------------------------------------------------- F11: 白名单命令契约

export type AiEditCommand =
  | { type: 'removeOutputRange'; startTime: number; endTime: number; reason?: string }
  | { type: 'setSegmentRate'; segmentIndex: number; playbackRate: number }
  | { type: 'addSubtitle'; startTime: number; endTime: number; text: string; translation?: string }
  | { type: 'updateSubtitle'; id: string; text?: string; translation?: string; startTime?: number; endTime?: number }
  | { type: 'setSubtitleStyle'; patch: Partial<SubtitleStyleConfig> }
  | { type: 'addAnnotation'; item: Omit<AnnotationItem, 'id'> & { id?: string } }
  | { type: 'addTextOverlay'; item: Omit<TextOverlayItem, 'id'> & { id?: string } }
  | { type: 'addHtmlMotion'; item: Omit<HtmlMotionOverlayItem, 'id'> & { id?: string } }
  | { type: 'setAudioProcessing'; patch: Partial<SerializedAudioProcessingConfig> }
  | { type: 'addZoomKeyframe'; startTime: number; duration: number; zoomFactor: number; x?: number; y?: number }

export const ALLOWED_AI_COMMAND_TYPES = new Set<string>([
  'removeOutputRange',
  'setSegmentRate',
  'addSubtitle',
  'updateSubtitle',
  'setSubtitleStyle',
  'addAnnotation',
  'addTextOverlay',
  'addHtmlMotion',
  'setAudioProcessing',
  'addZoomKeyframe',
])

export interface AiEditProposal {
  id: string
  source: 'auto-edit' | 'ai-motion' | 'codex' | 'antigravity' | 'mcp'
  title: string
  description: string
  commands: AiEditCommand[]
  createdAt: number
  /** R12：外部 MCP 建议绑定的目标工程 ID、工程版本号与过期时间戳（毫秒） */
  projectId?: string
  projectVersion?: number
  expiresAt?: number
  requiresUserConfirmation?: boolean
}

export interface AiProposalPreviewResult {
  ok: boolean
  proposalId: string
  summaryLines: string[]
  affectedClips: string[]
  affectedTimeRanges: { start: number; end: number; label: string }[]
  beforeDuration: number
  afterDuration: number
  error?: string
}

function deepCloneDoc(doc: ProjectDocumentState): ProjectDocumentState {
  return JSON.parse(JSON.stringify(doc)) as ProjectDocumentState
}

function resolveSegments(doc: ProjectDocumentState, fullDuration: number): RecordingSegment[] {
  const seq = doc.recorderProject.timeline.sourceSequence
  if (seq.kind === 'edited' && seq.segments.length > 0) {
    return seq.segments.map(s => ({ ...s }))
  }
  return [
    makeRecordingSegment({
      id: '00000000-0000-4000-8000-000000000001',
      sourceStart: 0,
      sourceDuration: Math.max(0.1, fullDuration),
      playbackRate: 1,
    }),
  ]
}

function computeTotalOutputDuration(segments: RecordingSegment[]): number {
  return segments.reduce((acc, s) => acc + s.sourceDuration / Math.max(0.1, s.playbackRate), 0)
}

export function validateAiCommand(cmd: unknown, index: number): AiEditCommand {
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) {
    throw new Error(`第 ${index + 1} 条 AI 命令格式非法：必须为对象`)
  }
  const o = cmd as Record<string, unknown>
  if (typeof o.type !== 'string' || !ALLOWED_AI_COMMAND_TYPES.has(o.type)) {
    throw new Error(`越权或不支持的 AI 命令类型：${String(o.type ?? 'undefined')}`)
  }
  switch (o.type) {
    case 'removeOutputRange': {
      const s = Number(o.startTime)
      const e = Number(o.endTime)
      if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e <= s + 0.02) {
        throw new Error(`removeOutputRange 区间非法：[${s}, ${e}]`)
      }
      return { type: 'removeOutputRange', startTime: s, endTime: e, reason: typeof o.reason === 'string' ? o.reason : undefined }
    }
    case 'setSegmentRate': {
      const idx = Number(o.segmentIndex)
      const rate = Number(o.playbackRate)
      if (!Number.isInteger(idx) || idx < 0) throw new Error(`setSegmentRate 片段索引非法：${idx}`)
      if (!Number.isFinite(rate) || rate < 0.25 || rate > 8) throw new Error(`setSegmentRate 倍速超界（0.25..8）：${rate}`)
      return { type: 'setSegmentRate', segmentIndex: idx, playbackRate: rate }
    }
    case 'addSubtitle': {
      const s = Number(o.startTime)
      const e = Number(o.endTime)
      const text = typeof o.text === 'string' ? o.text.trim() : ''
      if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e <= s) {
        throw new Error(`addSubtitle 时间码非法：[${s}, ${e}]`)
      }
      if (!text) throw new Error('addSubtitle 文本不能为空')
      return {
        type: 'addSubtitle',
        startTime: s,
        endTime: e,
        text,
        translation: typeof o.translation === 'string' ? o.translation.trim() : undefined,
      }
    }
    case 'updateSubtitle': {
      if (typeof o.id !== 'string' || !o.id.trim()) throw new Error('updateSubtitle 缺少字幕 ID')
      return {
        type: 'updateSubtitle',
        id: o.id.trim(),
        text: typeof o.text === 'string' ? o.text : undefined,
        translation: typeof o.translation === 'string' ? o.translation : undefined,
        startTime: typeof o.startTime === 'number' && Number.isFinite(o.startTime) ? o.startTime : undefined,
        endTime: typeof o.endTime === 'number' && Number.isFinite(o.endTime) ? o.endTime : undefined,
      }
    }
    case 'setSubtitleStyle': {
      if (!o.patch || typeof o.patch !== 'object') throw new Error('setSubtitleStyle 缺少样式补丁')
      return { type: 'setSubtitleStyle', patch: o.patch as Partial<SubtitleStyleConfig> }
    }
    case 'addAnnotation': {
      if (!o.item || typeof o.item !== 'object') throw new Error('addAnnotation 缺少标注对象')
      return { type: 'addAnnotation', item: o.item as Omit<AnnotationItem, 'id'> & { id?: string } }
    }
    case 'addTextOverlay': {
      if (!o.item || typeof o.item !== 'object') throw new Error('addTextOverlay 缺少文字对象')
      return { type: 'addTextOverlay', item: o.item as Omit<TextOverlayItem, 'id'> & { id?: string } }
    }
    case 'addHtmlMotion': {
      const item = o.item as Record<string, unknown> | undefined
      if (!item || typeof item !== 'object' || typeof item.htmlTemplate !== 'string' || !item.htmlTemplate.trim()) {
        throw new Error('addHtmlMotion 缺少有效 htmlTemplate 模板')
      }
      return { type: 'addHtmlMotion', item: item as unknown as Omit<HtmlMotionOverlayItem, 'id'> & { id?: string } }
    }
    case 'setAudioProcessing': {
      if (!o.patch || typeof o.patch !== 'object') throw new Error('setAudioProcessing 缺少参数对象')
      return { type: 'setAudioProcessing', patch: o.patch as Partial<SerializedAudioProcessingConfig> }
    }
    case 'addZoomKeyframe': {
      const s = Number(o.startTime)
      const d = Number(o.duration)
      const z = Number(o.zoomFactor)
      if (!Number.isFinite(s) || s < 0 || !Number.isFinite(d) || d <= 0.1 || !Number.isFinite(z) || z < 1 || z > 5) {
        throw new Error('addZoomKeyframe 参数非法')
      }
      return {
        type: 'addZoomKeyframe',
        startTime: s,
        duration: d,
        zoomFactor: z,
        x: typeof o.x === 'number' && Number.isFinite(o.x) ? Math.max(0, Math.min(1, o.x)) : 0.5,
        y: typeof o.y === 'number' && Number.isFinite(o.y) ? Math.max(0, Math.min(1, o.y)) : 0.5,
      }
    }
    default:
      throw new Error(`不支持的命令类型：${String(o.type)}`)
  }
}

function removeOutputRangeFromSegments(
  segments: RecordingSegment[],
  cutStart: number,
  cutEnd: number,
  sources: Record<string, string>
): RecordingSegment[] {
  const next: RecordingSegment[] = []
  let outCursor = 0
  for (const seg of segments) {
    const segOutDur = seg.sourceDuration / seg.playbackRate
    const segOutEnd = outCursor + segOutDur
    if (cutEnd <= outCursor + 1e-4 || cutStart >= segOutEnd - 1e-4) {
      next.push({ ...seg })
    } else {
      const parent = sources[seg.id]
      const offset = next.length
      const leftOut = Math.max(0, cutStart - outCursor)
      const rightOut = Math.max(0, segOutEnd - cutEnd)
      if (leftOut > 0.04) {
        next.push({
          ...seg,
          id: `${seg.id}_L_${randomUUID().slice(0, 6)}`,
          sourceDuration: leftOut * seg.playbackRate,
        })
      }
      if (rightOut > 0.04) {
        const rightSrcStart = seg.sourceStart + (segOutDur - rightOut) * seg.playbackRate
        next.push({
          ...seg,
          id: `${seg.id}_R_${randomUUID().slice(0, 6)}`,
          sourceStart: rightSrcStart,
          sourceDuration: rightOut * seg.playbackRate,
        })
      }
      if (parent) {
        delete sources[seg.id]
        for (const part of next.slice(offset)) sources[part.id] = parent
      }
    }
    outCursor = segOutEnd
  }
  if (next.length === 0) {
    throw new Error('删剪范围覆盖了全部素材，至少需保留 1 个有效片段')
  }
  return next
}

export function applyAiProposalAtomic(
  doc: ProjectDocumentState,
  proposal: AiEditProposal,
  fullDuration: number,
  options?: { simulateFailureAtCommandIndex?: number; aborted?: boolean }
): {
  nextDoc: ProjectDocumentState
  preview: AiProposalPreviewResult
} {
  if (options?.aborted) {
    throw new Error('AI 操作已取消，工程未发生任何修改')
  }
  if (!proposal || !Array.isArray(proposal.commands) || proposal.commands.length === 0) {
    throw new Error('AI 提议不包含任何有效编辑命令')
  }

  const validated = proposal.commands.map((c, idx) => validateAiCommand(c, idx))
  const nextDoc = deepCloneDoc(doc)
  const original = buildUnifiedTimelineFromDocument(doc, fullDuration)
  let segments = resolveSegments(nextDoc, original?.editedDuration ?? fullDuration)
  const beforeDuration = original?.outputDuration ?? computeTotalOutputDuration(segments)
  const editsTimeline = validated.some(c => c.type === 'removeOutputRange' || c.type === 'setSegmentRate')
  if (editsTimeline && doc.tracks.some(t => t.id === 'track-video-main' && t.locked)) throw new Error('请先解锁主视频轨')
  if (validated.some(c => c.type === 'addSubtitle' || c.type === 'updateSubtitle') && doc.tracks.some(t => t.kind === 'subtitle' && t.locked)) throw new Error('请先解锁字幕轨')

  const summaryLines: string[] = []
  const affectedClips = new Set<string>()
  const affectedTimeRanges: { start: number; end: number; label: string }[] = []

  const orderedCommands: { cmd: AiEditCommand; origIndex: number }[] = validated.map((cmd, origIndex) => ({
    cmd,
    origIndex,
  }))
  const removeIndices = orderedCommands
    .filter(x => x.cmd.type === 'removeOutputRange')
    .sort((a, b) => (b.cmd as { startTime: number }).startTime - (a.cmd as { startTime: number }).startTime)
  const nonRemoveCommands = orderedCommands.filter(x => x.cmd.type !== 'removeOutputRange')
  const execQueue = [...removeIndices, ...nonRemoveCommands]

  for (let step = 0; step < execQueue.length; step += 1) {
    const { cmd, origIndex } = execQueue[step]
    if (options?.simulateFailureAtCommandIndex === origIndex) {
      throw new Error(`模拟事务中途失败（第 ${origIndex + 1} 步），已整体回滚`)
    }
    switch (cmd.type) {
      case 'removeOutputRange': {
        if (cmd.endTime > beforeDuration + 0.001) throw new Error('删剪范围超出当前工程时长')
        const lo = original?.outputTimeToEditedTime(cmd.startTime) ?? cmd.startTime
        const hi = original?.outputTimeToEditedTime(cmd.endTime) ?? cmd.endTime
        if (hi - lo < 0.02) throw new Error('该范围在定格帧内，请直接调整定格时长')
        segments = removeOutputRangeFromSegments(segments, lo, hi, nextDoc.primaryClipSources)
        nextDoc.recorderProject.timeline.sourceSequence = {
          kind: 'edited',
          segments,
        }
        affectedClips.add('主视频轨')
        affectedTimeRanges.push({
          start: cmd.startTime,
          end: cmd.endTime,
          label: cmd.reason ? `删剪：${cmd.reason}` : '删剪片段',
        })
        summaryLines.push(
          `删剪输出区间 ${cmd.startTime.toFixed(2)}s – ${cmd.endTime.toFixed(2)}s${cmd.reason ? `（${cmd.reason}）` : ''}`
        )
        break
      }
      case 'setSegmentRate': {
        const target = segments[cmd.segmentIndex]
        if (!target) throw new Error(`片段索引越界：#${cmd.segmentIndex}`)
        target.playbackRate = cmd.playbackRate
        nextDoc.recorderProject.timeline.sourceSequence = { kind: 'edited', segments }
        affectedClips.add(`主轨片段 #${cmd.segmentIndex + 1}`)
        summaryLines.push(`将片段 #${cmd.segmentIndex + 1} 调整为 ${cmd.playbackRate}× 变速`)
        break
      }
      case 'addSubtitle': {
        const id = `sub_${randomUUID().slice(0, 8)}`
        nextDoc.subtitles.push({
          id,
          startTime: Number(cmd.startTime.toFixed(3)),
          endTime: Number(cmd.endTime.toFixed(3)),
          text: cmd.text,
          translation: cmd.translation,
        })
        nextDoc.subtitles.sort((a, b) => a.startTime - b.startTime)
        affectedClips.add('字幕轨')
        affectedTimeRanges.push({ start: cmd.startTime, end: cmd.endTime, label: `新增字幕：${cmd.text.slice(0, 14)}` })
        summaryLines.push(`新增字幕 [${cmd.startTime.toFixed(2)}s–${cmd.endTime.toFixed(2)}s]：${cmd.text}`)
        break
      }
      case 'updateSubtitle': {
        const target = nextDoc.subtitles.find(s => s.id === cmd.id)
        if (!target) throw new Error(`找不到字幕条目：${cmd.id}`)
        if (cmd.text !== undefined) target.text = cmd.text
        if (cmd.translation !== undefined) target.translation = cmd.translation
        if (cmd.startTime !== undefined) target.startTime = cmd.startTime
        if (cmd.endTime !== undefined) target.endTime = cmd.endTime
        affectedClips.add('字幕轨')
        affectedTimeRanges.push({ start: target.startTime, end: target.endTime, label: `更新字幕 ${target.id}` })
        summaryLines.push(`更新字幕 ${target.id}`)
        break
      }
      case 'setSubtitleStyle': {
        const cur = normalizeSubtitleStyle(nextDoc.extensions.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE)
        nextDoc.extensions.subtitleStyle = normalizeSubtitleStyle({ ...cur, ...cmd.patch })
        affectedClips.add('字幕样式')
        summaryLines.push('更新字幕样式配置')
        break
      }
      case 'addAnnotation': {
        const vfx = sanitizeVisualEffectsConfig(nextDoc.extensions.visualEffects ?? DEFAULT_VISUAL_EFFECTS)
        const id = cmd.item.id?.trim() || `ann_${randomUUID().slice(0, 8)}`
        const fullItem: AnnotationItem = { ...cmd.item, id }
        vfx.annotations = [...vfx.annotations, fullItem]
        nextDoc.extensions.visualEffects = vfx
        affectedClips.add('标注与特效轨')
        affectedTimeRanges.push({ start: fullItem.startTime, end: fullItem.endTime, label: `新增标注：${fullItem.label || fullItem.kind}` })
        summaryLines.push(`添加 ${fullItem.kind} 标注 [${fullItem.startTime.toFixed(2)}s–${fullItem.endTime.toFixed(2)}s]`)
        break
      }
      case 'addTextOverlay': {
        const vfx = sanitizeVisualEffectsConfig(nextDoc.extensions.visualEffects ?? DEFAULT_VISUAL_EFFECTS)
        const id = cmd.item.id?.trim() || `txt_${randomUUID().slice(0, 8)}`
        const fullItem: TextOverlayItem = { ...cmd.item, id }
        vfx.textOverlays = [...vfx.textOverlays, fullItem]
        nextDoc.extensions.visualEffects = vfx
        affectedClips.add('标注与特效轨')
        affectedTimeRanges.push({ start: fullItem.startTime, end: fullItem.endTime, label: `新增标题：${fullItem.text.slice(0, 12)}` })
        summaryLines.push(`添加标题文字「${fullItem.text}」[${fullItem.startTime.toFixed(2)}s–${fullItem.endTime.toFixed(2)}s]`)
        break
      }
      case 'addHtmlMotion': {
        const vfx = sanitizeVisualEffectsConfig(nextDoc.extensions.visualEffects ?? DEFAULT_VISUAL_EFFECTS)
        const id = cmd.item.id?.trim() || `html_${randomUUID().slice(0, 8)}`
        const fullItem: HtmlMotionOverlayItem = { ...cmd.item, id }
        vfx.htmlMotions = [...vfx.htmlMotions, fullItem]
        nextDoc.extensions.visualEffects = vfx
        affectedClips.add('HTML 动效轨')
        affectedTimeRanges.push({ start: fullItem.startTime, end: fullItem.endTime, label: `新增 HTML 动效：${fullItem.label}` })
        summaryLines.push(`添加受限沙箱 HTML 动效「${fullItem.label}」[${fullItem.startTime.toFixed(2)}s–${fullItem.endTime.toFixed(2)}s]`)
        break
      }
      case 'setAudioProcessing': {
        nextDoc.audioProcessing = {
          ...nextDoc.audioProcessing,
          ...cmd.patch,
        }
        affectedClips.add('音频处理总线')
        summaryLines.push('更新音频后处理参数')
        break
      }
      case 'addZoomKeyframe': {
        const clip = makeClip({
          id: `zoom_${randomUUID().slice(0, 8)}`,
          startTime: cmd.startTime,
          endTime: cmd.startTime + cmd.duration,
          scale: cmd.zoomFactor,
          focus: { x: cmd.x ?? 0.5, y: cmd.y ?? 0.5 },
          origin: 'manual',
        })
        nextDoc.recorderProject.timeline.zoomClips = [
          ...nextDoc.recorderProject.timeline.zoomClips,
          clip,
        ]
        affectedClips.add('运镜关键帧轨')
        affectedTimeRanges.push({
          start: cmd.startTime,
          end: cmd.startTime + cmd.duration,
          label: `手动放大 ${cmd.zoomFactor.toFixed(1)}×`,
        })
        summaryLines.push(`添加手动运镜放大 ${cmd.zoomFactor.toFixed(1)}× [${cmd.startTime.toFixed(2)}s–${(cmd.startTime + cmd.duration).toFixed(2)}s]`)
        break
      }
    }
  }

  const afterDuration = buildUnifiedTimelineFromDocument(nextDoc, fullDuration)?.outputDuration ?? computeTotalOutputDuration(segments)
  return {
    nextDoc,
    preview: {
      ok: true,
      proposalId: proposal.id,
      summaryLines,
      affectedClips: Array.from(affectedClips),
      affectedTimeRanges,
      beforeDuration: Number(beforeDuration.toFixed(3)),
      afterDuration: Number(afterDuration.toFixed(3)),
    },
  }
}

export function previewAiProposal(
  doc: ProjectDocumentState,
  proposal: AiEditProposal,
  fullDuration: number
): AiProposalPreviewResult {
  try {
    const { preview } = applyAiProposalAtomic(doc, proposal, fullDuration)
    return preview
  } catch (err) {
    return {
      ok: false,
      proposalId: proposal?.id ?? 'invalid',
      summaryLines: [],
      affectedClips: [],
      affectedTimeRanges: [],
      beforeDuration: fullDuration,
      afterDuration: fullDuration,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

// ---------------------------------------------------------------- F5: AI 自动剪辑分析器

export interface SilenceInterval {
  start: number
  end: number
  duration: number
}

export interface AutoEditSuggestion {
  id: string
  kind: 'silence' | 'filler' | 'repetition' | 'correction'
  startTime: number
  endTime: number
  reason: string
  sampleText?: string
  selected: boolean
}

const FILLER_REGEX = /^(嗯+|呃+|啊+|那个+|就是说|然后呢|um+|uh+|er+|like)[，。,.!?\s]*$/i

function normalizeForRepeat(text: string): string {
  return text.toLowerCase().replace(/[\s，。！？,.!?、；;：:]/g, '')
}

export function analyzeAutoEditSuggestions(
  silences: SilenceInterval[],
  subtitles: SerializedSubtitleEntry[],
  totalDuration: number
): AutoEditSuggestion[] {
  const results: AutoEditSuggestion[] = []
  let idx = 1

  for (const s of silences) {
    const start = Math.max(0, s.start)
    const end = Math.min(totalDuration, s.end)
    if (end - start >= 0.4) {
      results.push({
        id: `sug_sil_${idx++}`,
        kind: 'silence',
        startTime: Number(start.toFixed(3)),
        endTime: Number(end.toFixed(3)),
        reason: `检测到 ${(end - start).toFixed(2)}s 较长停顿静音`,
        selected: true,
      })
    }
  }

  const sortedSubs = [...subtitles].sort((a, b) => a.startTime - b.startTime)
  for (let i = 0; i < sortedSubs.length; i += 1) {
    const cur = sortedSubs[i]
    const trimmed = cur.text.trim()
    // Without word timestamps this boundary is an estimate. Leave it unchecked.
    const correction = /[，,、。！？\s](?:不对|说错了|应该是|更正一下|我说错了|我是说|sorry|i mean)[，,、。！\s]*/i.exec(trimmed)
    if (correction && correction.index > 0) {
      const pos = correction.index + correction[0].length
      const keep = trimmed.slice(pos)
      if (keep.length > 0) results.push({
        id: 'correction_' + idx++, kind: 'correction',
        startTime: cur.startTime,
        endTime: Number((cur.startTime + (cur.endTime - cur.startTime) * pos / trimmed.length).toFixed(3)),
        reason: '疑似自我更正，建议保留「' + keep + '」。分界按字数估算，请试听后勾选',
        selected: false, sampleText: trimmed,
      })
    }
    if (FILLER_REGEX.test(trimmed)) {
      results.push({
        id: `sug_fil_${idx++}`,
        kind: 'filler',
        startTime: Number(cur.startTime.toFixed(3)),
        endTime: Number(cur.endTime.toFixed(3)),
        reason: `检测到语气词/口误「${trimmed}」`,
        sampleText: trimmed,
        selected: true,
      })
      continue
    }
    if (i + 1 < sortedSubs.length) {
      const next = sortedSubs[i + 1]
      const a = normalizeForRepeat(trimmed)
      const b = normalizeForRepeat(next.text.trim())
      if (a.length >= 3 && (a === b || (b.startsWith(a) && a.length >= 4))) {
        results.push({
          id: `sug_rep_${idx++}`,
          kind: 'repetition',
          startTime: Number(cur.startTime.toFixed(3)),
          endTime: Number(cur.endTime.toFixed(3)),
          reason: `与下一句重复/重录（「${trimmed}」）`,
          sampleText: trimmed,
          selected: true,
        })
      }
    }
  }

  results.sort((a, b) => a.startTime - b.startTime)
  return results
}

export function buildAutoEditProposal(suggestions: AutoEditSuggestion[]): AiEditProposal {
  const picked: AutoEditSuggestion[] = []
  for (const item of suggestions.filter(s => s.selected && s.endTime > s.startTime + 0.05).sort((a,b) => a.startTime - b.startTime)) {
    const last = picked[picked.length - 1]
    if (last && item.startTime <= last.endTime) {
      last.endTime = Math.max(last.endTime, item.endTime)
      last.reason += '、' + item.reason
    } else picked.push({ ...item })
  }
  return {
    id: `prop_auto_${randomUUID().slice(0, 8)}`,
    source: 'auto-edit',
    title: `AI 自动剪辑（删剪 ${picked.length} 处停顿/口误/重复）`,
    description: '移除勾选的静音停顿、口误与重复句，保留未勾选项，支持整批一步撤销。',
    commands: picked.map(s => ({
      type: 'removeOutputRange',
      startTime: s.startTime,
      endTime: s.endTime,
      reason: s.reason,
    })),
    createdAt: Date.now(),
  }
}

// ---------------------------------------------------------------- F10: 自然语言生成可编辑动效/标注

export function generateAiMotionFromPrompt(
  prompt: string,
  currentTime: number,
  totalDuration: number
): AiEditProposal {
  const p = prompt.trim()
  const times = [...p.matchAll(/(?:第\s*)?(\d+(?:\.\d+)?)\s*(?:秒|s\b)/gi)].map(m => Number(m[1]))
  const start = Math.max(0, Math.min(totalDuration, times[0] ?? currentTime))
  const until = times[1] != null && /持续/.test(p) ? start + times[1] : times[1]
  const end = Number(Math.min(totalDuration, until ?? start + 2.5).toFixed(3))
  const dur = end - start
  const fadeOutSec = /淡出|渐隐|fade out/i.test(p) ? Math.min(0.4, dur / 2) : 0
  const lower = p.toLowerCase()

  const color = p.includes('蓝') ? '#2563EB'
    : p.includes('绿') ? '#10B981'
    : p.includes('黄') || p.includes('金') ? '#F59E0B'
    : p.includes('紫') ? '#8B5CF6'
    : '#EF4444'

  if (lower.includes('html') || p.includes('动效') || p.includes('粒子') || p.includes('光效') || p.includes('进度条') || p.includes('卡片')) {
    const titleMatch = p.match(/[：:「“"']([^」”"']{1,24})[」”"']?/)
    const label = titleMatch?.[1]?.trim() || (p.length <= 16 ? p : '重点功能演示')
    const safeLabel = label.replace(/[<>&]/g, '')
    const htmlTemplate = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Microsoft YaHei",sans-serif;}
#card{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);padding:18px 30px;border-radius:14px;
background:linear-gradient(135deg,${color},#111827);color:#fff;font-size:28px;font-weight:700;
box-shadow:0 12px 32px rgba(0,0,0,0.45);border:2px solid rgba(255,255,255,0.4);white-space:nowrap;}
#bar{height:4px;margin-top:10px;border-radius:99px;background:rgba(255,255,255,0.28);overflow:hidden;}
#fill{height:100%;width:0%;background:#FFE082;}
</style></head><body>
<div id="card"><div id="txt">${safeLabel}</div><div id="bar"><div id="fill"></div></div></div>
<script>
window.__dogscRenderFrame = function(t, dur, params) {
  var p = Math.max(0, Math.min(1, dur > 0 ? t / dur : 0));
  var ease = 1 - Math.pow(1 - Math.min(1, p * 3), 3);
  var card = document.getElementById('card');
  var fill = document.getElementById('fill');
  var txt = document.getElementById('txt');
  if (params && params.title) txt.textContent = String(params.title);
  card.style.opacity = String(ease.toFixed(3));
  card.style.transform = 'translate(-50%, ' + (-50 + (1 - ease) * 24).toFixed(1) + '%) scale(' + (0.85 + 0.15 * ease).toFixed(3) + ')';
  fill.style.width = (p * 100).toFixed(1) + '%';
};
</script></body></html>`
    return {
      id: `prop_motion_${randomUUID().slice(0, 8)}`,
      source: 'ai-motion',
      title: `AI 生成 HTML 动效：${label}`,
      description: `依据提示词「${p}」生成可编辑参数的受限沙箱 HTML 动效。`,
      commands: [
        {
          type: 'addHtmlMotion',
          item: {
            label: `AI 动效：${label}`,
            templateId: 'custom',
            htmlTemplate,
            params: {
              title: label,
              subtitle: 'AI 动效卡片',
              accentColor: color,
              valueFrom: 0,
              valueTo: 100,
              unit: '%',
            },
            x: 0.18,
            y: 0.14,
            width: 0.64,
            height: 0.24,
            startTime: Number(start.toFixed(3)),
            endTime: end,
            zIndex: 60,
            enabled: true,
          },
        },
      ],
      createdAt: Date.now(),
    }
  }

  if (p.includes('箭头') || p.includes('标注') || p.includes('框') || p.includes('贴纸') || p.includes('徽章')) {
    const kind: AnnotationItem['kind'] = p.includes('圆')
      ? 'circle'
      : p.includes('框') || p.includes('矩形')
        ? 'rect'
        : p.includes('贴纸')
          ? 'sticker'
          : p.includes('徽章')
            ? 'badge'
            : 'arrow'
    const token = p.match(/([一二两三四五六七八九\d])\s*(?:个|支|条|枚|只)\s*(?:[红绿蓝黄金紫色的]*)\s*(?:箭头|框|标注|贴纸|徽章)/)?.[1] ?? '1'
    const count = Math.max(1, Math.min(9, Number(token) || '零一二三四五六七八九'.indexOf(token === '两' ? '二' : token)))
    const lowerHalf = /左下|右下|底部|下方|bottom/.test(lower)
    const y0 = lowerHalf ? 0.56 : /上方|左上|右上|顶部|top/.test(lower) ? 0.05 : 0.32
    const x0 = /左|left/.test(lower) ? 0.06 : /右|right/.test(lower) ? 0.66 : 0.36
    const row = Math.min(0.2, 0.4 / count)
    return {
      id: `prop_motion_${randomUUID().slice(0, 8)}`,
      source: 'ai-motion',
      title: `AI 生成标注（${kind}）`,
      description: `依据提示词「${p}」生成可编辑矢量标注并加入特效轨。`,
      commands: Array.from({ length: count }, (_, i): AiEditCommand => ({
          type: 'addAnnotation',
          item: {
            kind,
            label: `AI 标注：${kind}`,
            x: x0,
            y: y0 + row * i,
            width: 0.28,
            height: row * 0.9,
            fadeOutSec,
            rotationDeg: 0,
            color,
            strokeWidth: 6,
            fillOpacity: kind === 'badge' ? 0.9 : 0.15,
            badgeText: kind === 'badge' ? '重点' : undefined,
            stickerIcon: kind === 'sticker' ? 'star' : undefined,
            startTime: Number(start.toFixed(3)),
            endTime: end,
            zIndex: 55,
            enabled: true,
          },
      })),
      createdAt: Date.now(),
    }
  }

  const cleanTitle = p.replace(/^(添加|生成|加一个|新建)(标题|文字|字幕)[：:\s]*/, '').trim() || '重点功能亮点'
  return {
    id: `prop_motion_${randomUUID().slice(0, 8)}`,
    source: 'ai-motion',
    title: `AI 生成标题动画：${cleanTitle.slice(0, 14)}`,
    description: `依据提示词「${p}」生成带入场动效的中文标题。`,
    commands: [
      {
        type: 'addTextOverlay',
        item: {
          text: cleanTitle,
          x: 0.5,
          y: 0.22,
          width: 0.72,
          fontSize: 52,
          fontFamily: 'Microsoft YaHei',
          color: '#FFFFFF',
          backgroundColor: color,
          padding: 16,
          align: 'center',
          animation: 'slideUp',
          animDuration: 0.35,
          startTime: Number(start.toFixed(3)),
          endTime: end,
          zIndex: 58,
          enabled: true,
        },
      },
    ],
    createdAt: Date.now(),
  }
}
