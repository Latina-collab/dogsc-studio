// Windows editor: keep source-bound effects and still frames attached across edits.
import type { ProjectDocumentState as Doc } from './ProjectExtendedModel'
import { buildUnifiedTimelineFromDocument as timeline, type UnifiedSegment as Seg } from './UnifiedOutputTimeline'
import type { FreezeFrameItem, SegmentEffectsMap } from './MultitrackEditingEngine'
import type { VisualEffectsConfig as Effects } from './VisualEffectsTypes'

type Span = { id: string; startTime: number; endTime: number }
type Pair = { from: Seg; to: Seg }
const end = (s: Seg) => s.sourceStart + s.sourceDuration
const at = (s: Seg, t: number) => s.editedStart + (t - s.sourceStart) / s.playbackRate
const eps = 1e-6

export function retimeEdits(prev: Doc, next: Doc): Doc {
  if (prev === next || !prev.primaryMediaId || prev.id !== next.id || prev.primaryMediaId !== next.primaryMediaId) return next
  const a = prev.extensions, b = next.extensions
  const seqChanged = prev.recorderProject.timeline.sourceSequence !== next.recorderProject.timeline.sourceSequence
  const changed = seqChanged || a.speedCurve !== b.speedCurve || a.freezes !== b.freezes
  if (!changed) return next
  if (prev.tracks.some(t => t.id === 'track-video-main' && t.locked)) return prev
  const fx = b.visualEffects as Effects | undefined
  const overrides = b.segmentEffects as SegmentEffectsMap | undefined
  if (!overrides && !fx?.privacyMasks?.length && !Array.isArray(b.freezes)) return next

  const old = timeline(prev)
  if (!old) return next
  const ext = { ...b }
  if (old.freezes.length && JSON.stringify(a.freezes) === JSON.stringify(b.freezes)) {
    const bare = timeline({ ...next, extensions: { ...b, freezes: [] } })
    if (!bare) return next
    const anchored: FreezeFrameItem[] = []
    for (const f of old.freezes) {
      const pos = old.resolveVideoAt(f.outputStart)
      const candidates = bare.segments.filter(s => s.mediaId === pos.mediaId &&
        pos.sourceTime >= s.sourceStart - eps && pos.sourceTime < end(s))
      const dest = candidates.find(s => s.id === pos.segment.id) ??
        candidates.find(s => !old.segmentById(s.id))
      if (dest) anchored.push({ ...f, sourceTime: pos.sourceTime, outputStart: bare.editedToCurveTime(at(dest, pos.sourceTime)) })
    }
    let offset = 0
    for (const f of anchored.sort((l, r) => l.outputStart - r.outputStart)) {
      f.outputStart += offset
      offset += f.holdDuration
    }
    ext.freezes = anchored
  }
  const fresh = timeline({ ...next, extensions: ext })
  if (!fresh) return next
  const pairs: Pair[] = []
  for (const to of fresh.segments) {
    const matched = old.segmentById(to.id)
    const candidates = old.segments.filter(s => s.mediaId === to.mediaId &&
      Math.min(end(s), end(to)) > Math.max(s.sourceStart, to.sourceStart) + eps)
    // A newly split right-hand segment gets a new ID. Retain its parent's effects.
    const from = matched ?? candidates.find(s => to.sourceStart >= s.sourceStart - eps && end(to) <= end(s) + eps)
    if (from) pairs.push({ from, to })
  }
  function project<T extends Span>(item: T, { from, to }: Pair): T[] {
    const src = (t: number) => from.sourceStart + (old!.outputTimeToEditedTime(t) - from.editedStart) * from.playbackRate
    const l = Math.max(from.sourceStart, to.sourceStart, src(item.startTime))
    const h = Math.min(end(from), end(to), src(item.endTime))
    if (h <= l + eps) return []
    let startTime = fresh!.editedTimeToOutputTime(at(to, l))
    const endTime = fresh!.editedTimeToOutputTime(at(to, h))
    // The inverse mapping at a hold points to its end. Include the held frames too.
    for (const f of fresh!.freezes) {
      if (Math.abs(f.outputStart + f.holdDuration - startTime) < 1e-4) startTime = f.outputStart
    }
    return [{ ...item, startTime, endTime }]
  }
  if (fx?.privacyMasks?.length) {
    const masks = fx.privacyMasks.flatMap(mask => {
      const spans = pairs.flatMap(pair => project(mask, pair))
      const merged: typeof spans = []
      for (const span of spans) {
        const tail = merged[merged.length - 1]
        if (tail && span.startTime <= tail.endTime + eps) tail.endTime = Math.max(tail.endTime, span.endTime)
        else merged.push({ ...span, id: merged.length ? mask.id + '-' + merged.length : mask.id })
      }
      return merged
    })
    ext.visualEffects = { ...fx, privacyMasks: masks }
  }
  if (overrides) {
    const updated: SegmentEffectsMap = {}
    for (const pair of pairs) {
      const ov = overrides[pair.from.id]
      if (!ov) continue
      const copy = structuredClone(ov)
      const config = copy.visualEffects as Effects | undefined
      if (config) {
        const remap = <T extends Span>(items: T[]) => items?.flatMap(item => project(item, pair)) ?? []
        config.privacyMasks = remap(config.privacyMasks)
        config.spotlights = remap(config.spotlights)
        config.annotations = remap(config.annotations)
        config.textOverlays = remap(config.textOverlays)
        config.htmlMotions = remap(config.htmlMotions)
      }
      if (copy.pipOverlays) copy.pipOverlays = copy.pipOverlays.flatMap(p => project(p, pair))
      updated[pair.to.id] = copy
    }
    ext.segmentEffects = updated
  }
  return { ...next, extensions: ext }
}
