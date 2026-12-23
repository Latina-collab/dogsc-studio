/**
 * DogSC Windows — 主进程工程受保护素材引用收集器（R01）
 *
 * 统一汇总：
 * 1. 当前活跃工程在主进程登记的所有引用路径（多段原片、画中画、自定义背景图/视频、分离音轨、BGM、配音等）；
 * 2. 当次导出请求显式携带的 input、segments[].inputPath、extraAudioTracks[].path、protectedPaths[]；
 * 供 exportFile / framePipeExport / saveSingleFramePng / resolveUniquePath 共用防冲突守卫。
 */
import path from 'node:path'
import type { FramePipeStartRequest, SaveFrameRequest, TimelineRequest } from '../export-options'
import { assertNoProtectedCollision, normalizeComparablePath, resolveCanonicalPath } from './exportFile'

export { assertNoProtectedCollision, normalizeComparablePath, resolveCanonicalPath }

let activeProjectProtectedPaths: string[] = []

function addIfAbsPath(set: Set<string>, seenNorm: Set<string>, candidate: unknown): void {
  if (typeof candidate !== 'string') return
  const trimmed = candidate.trim()
  if (!trimmed || !path.isAbsolute(trimmed)) return
  const key = normalizeComparablePath(trimmed)
  if (seenNorm.has(key)) return
  seenNorm.add(key)
  set.add(trimmed)
}

/** 供渲染进程或工程打开/保存流程更新当前活跃工程的受保护素材清单。 */
export function setActiveProjectProtectedPaths(paths: Iterable<string>): string[] {
  const out = new Set<string>()
  const seen = new Set<string>()
  for (const p of paths) addIfAbsPath(out, seen, p)
  activeProjectProtectedPaths = [...out]
  return activeProjectProtectedPaths
}

export function mergeActiveProjectProtectedPaths(paths: Iterable<string>): string[] {
  const out = new Set<string>()
  const seen = new Set<string>()
  for (const p of activeProjectProtectedPaths) addIfAbsPath(out, seen, p)
  for (const p of paths) addIfAbsPath(out, seen, p)
  activeProjectProtectedPaths = [...out]
  return activeProjectProtectedPaths
}

export function getActiveProjectProtectedPaths(): string[] {
  return [...activeProjectProtectedPaths]
}

/** 从工程信封（DogSCProjectEnvelope）提取全部可能被引用的媒体绝对路径。 */
export function collectEnvelopeProtectedPaths(envelope: unknown): string[] {
  const out = new Set<string>()
  const seen = new Set<string>()
  if (!envelope || typeof envelope !== 'object') return []
  const env = envelope as Record<string, unknown>

  // 1. mediaPool（含主视频、多段拼接、摄像头、画中画、BGM、分离音轨、配音等）
  if (Array.isArray(env.mediaPool)) {
    for (const item of env.mediaPool) {
      if (item && typeof item === 'object') {
        addIfAbsPath(out, seen, (item as Record<string, unknown>).sourcePath)
        addIfAbsPath(out, seen, (item as Record<string, unknown>).path)
      }
    }
  }

  // 2. recorderProject.canvasStyle.backgroundSource（图片或视频背景）
  const rp = env.recorderProject as Record<string, unknown> | undefined
  const bg = (rp?.canvasStyle as Record<string, unknown> | undefined)?.backgroundSource as
    | Record<string, unknown>
    | undefined
  if (bg) {
    addIfAbsPath(out, seen, bg.absolutePath)
    addIfAbsPath(out, seen, bg.path)
  }

  // 3. extensions 中可能存有绝对路径的扩展集合
  const ext = env.extensions as Record<string, unknown> | undefined
  if (ext && typeof ext === 'object') {
    if (Array.isArray(ext.multiSourceSegments)) {
      for (const s of ext.multiSourceSegments) {
        if (s && typeof s === 'object') {
          addIfAbsPath(out, seen, (s as Record<string, unknown>).mediaPath)
          addIfAbsPath(out, seen, (s as Record<string, unknown>).inputPath)
        }
      }
    }
    if (Array.isArray(ext.pipOverlays)) {
      for (const p of ext.pipOverlays) {
        if (p && typeof p === 'object') {
          addIfAbsPath(out, seen, (p as Record<string, unknown>).mediaPath)
          addIfAbsPath(out, seen, (p as Record<string, unknown>).sourcePath)
        }
      }
    }
  }

  // 4. tracks[].clips[] 中可能携带的额外路径
  if (Array.isArray(env.tracks)) {
    for (const tr of env.tracks) {
      const clips = (tr as Record<string, unknown> | null)?.clips
      if (!Array.isArray(clips)) continue
      for (const clip of clips) {
        if (!clip || typeof clip !== 'object') continue
        const c = clip as Record<string, unknown>
        addIfAbsPath(out, seen, c.sourcePath)
        addIfAbsPath(out, seen, c.path)
        const payload = c.payload as Record<string, unknown> | undefined
        if (payload && typeof payload === 'object') {
          addIfAbsPath(out, seen, payload.sourcePath)
          addIfAbsPath(out, seen, payload.path)
          addIfAbsPath(out, seen, payload.audioPath)
          addIfAbsPath(out, seen, payload.mediaPath)
        }
      }
    }
  }

  return [...out]
}

/** 汇聚当次导出请求 + 当前活跃工程的所有受保护路径。 */
export function collectProtectedPathsForExport(
  req:
    | Partial<TimelineRequest>
    | Partial<FramePipeStartRequest>
    | Partial<SaveFrameRequest>
    | { input?: string; protectedPaths?: string[] },
  extraPaths: Iterable<string> = []
): string[] {
  const out = new Set<string>()
  const seen = new Set<string>()

  for (const p of activeProjectProtectedPaths) addIfAbsPath(out, seen, p)
  for (const p of extraPaths) addIfAbsPath(out, seen, p)

  if (req && typeof req === 'object') {
    const r = req as Record<string, unknown>
    addIfAbsPath(out, seen, r.input)
    if (Array.isArray(r.protectedPaths)) {
      for (const p of r.protectedPaths) addIfAbsPath(out, seen, p)
    }
    if (Array.isArray(r.segments)) {
      for (const seg of r.segments) {
        if (seg && typeof seg === 'object') {
          addIfAbsPath(out, seen, (seg as Record<string, unknown>).inputPath)
          addIfAbsPath(out, seen, (seg as Record<string, unknown>).mediaPath)
        }
      }
    }
    if (Array.isArray(r.extraAudioTracks)) {
      for (const tr of r.extraAudioTracks) {
        if (tr && typeof tr === 'object') {
          addIfAbsPath(out, seen, (tr as Record<string, unknown>).path)
        }
      }
    }
  }
  return [...out]
}

/** 判断某候选输出路径是否命中受保护集合（供自动重命名避让使用）。 */
export async function isProtectedPathCandidate(
  candidate: string,
  extraProtected: Iterable<string> = []
): Promise<boolean> {
  const ext = path.extname(candidate).toLowerCase().replace(/^\./, '')
  if (ext !== 'mp4' && ext !== 'm4a' && ext !== 'gif' && ext !== 'png') return false
  try {
    await assertNoProtectedCollision(
      candidate,
      [...activeProjectProtectedPaths, ...extraProtected],
      ext
    )
    return false
  } catch {
    return true
  }
}
