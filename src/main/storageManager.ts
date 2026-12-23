/**
 * G7 缓存清理与磁盘空间管理（主进程纯 Node 模块）。
 *
 * 职责：
 * - 递归统计 5 类可控存储目录的文件数与总字节数，并查询各所在盘符磁盘余量（fs.statfs）
 * - 汇总全量受保护路径（录像/导出/工程/素材目录前缀、工程引用的媒体、session.json、收藏夹、恢复区）
 * - 仅预览与清理 cacheDir 内符合 DogSC 可控缓存命名且不在受保护集合中的文件
 * - 跳过所有非 DogSC 命名的未知用户文件，并彻底防御路径穿越与符号链接逃逸
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type {
  CacheCleanupCandidate,
  CacheCleanupPreview,
  CacheCleanupResult,
  CompletedRecoveryResidualItem,
  StorageCategoryUsage,
  StoragePathsConfig,
  StorageSpaceOverview,
} from '../project-types'
import {
  STORAGE_PATH_KEYS,
  STORAGE_PATH_LABELS,
  formatStorageFsError,
  probeStoragePath,
} from './storageConfig'

const PROJECT_EXTENSION = '.dogscproj'

export function normalizeProtectedPath(p: string): string {
  return path.resolve(p).toLowerCase()
}

function isSubPath(parentResolved: string, targetResolved: string): boolean {
  const parentNorm = parentResolved.toLowerCase()
  const targetNorm = targetResolved.toLowerCase()
  if (parentNorm === targetNorm) return false
  const prefix = parentNorm.endsWith(path.sep) ? parentNorm : `${parentNorm}${path.sep}`
  return targetNorm.startsWith(prefix)
}

function isSameOrSubPath(prefixNorm: string, targetNorm: string): boolean {
  if (targetNorm === prefixNorm) return true
  const prefix = prefixNorm.endsWith(path.sep) ? prefixNorm : `${prefixNorm}${path.sep}`
  return targetNorm.startsWith(prefix)
}

export function classifyDogSCCacheName(
  entryName: string
): CacheCleanupCandidate['category'] | null {
  if (/^thumb-/i.test(entryName)) return 'thumbnails'
  if (/^wave-/i.test(entryName)) return 'waveforms'
  if (/^export-tmp-/i.test(entryName)) return 'exportTemp'
  if (/^preview-/i.test(entryName)) return 'previewTemp'
  if (/^\.dogsc-.*\.tmp$/i.test(entryName)) return 'otherCache'
  if (/^cache-/i.test(entryName)) return 'otherCache'
  return null
}

function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code
  }
  return undefined
}

interface DirStats {
  bytes: number
  fileCount: number
  exists: boolean
  error?: string
}

/**
 * 递归统计目录大小与文件数：
 * - 不跟踪符号链接/目录联接，防止循环引用与逃逸
 * - 维护已访问真实目录集合，进一步杜绝死循环
 */
async function measureDirectory(dirPath: string): Promise<DirStats> {
  let rootStat
  try {
    rootStat = await fs.lstat(dirPath)
  } catch (err) {
    if (getErrnoCode(err) === 'ENOENT') {
      return { bytes: 0, fileCount: 0, exists: false }
    }
    return {
      bytes: 0,
      fileCount: 0,
      exists: false,
      error: formatStorageFsError(err),
    }
  }

  if (!rootStat.isDirectory()) {
    return {
      bytes: rootStat.isFile() ? rootStat.size : 0,
      fileCount: rootStat.isFile() ? 1 : 0,
      exists: true,
      error: '目标路径不是文件夹',
    }
  }

  let bytes = 0
  let fileCount = 0
  let firstError: string | undefined
  const visitedRealDirs = new Set<string>()
  const queue: string[] = [path.resolve(dirPath)]

  while (queue.length > 0) {
    const current = queue.pop()!
    let realKey: string
    try {
      realKey = (await fs.realpath(current)).toLowerCase()
    } catch {
      realKey = current.toLowerCase()
    }
    if (visitedRealDirs.has(realKey)) continue
    visitedRealDirs.add(realKey)

    let entries
    try {
      entries = await fs.readdir(current, { withFileTypes: true })
    } catch (err) {
      if (!firstError) firstError = formatStorageFsError(err)
      continue
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        queue.push(fullPath)
      } else if (entry.isFile()) {
        try {
          const st = await fs.lstat(fullPath)
          if (!st.isSymbolicLink() && st.isFile()) {
            bytes += st.size
            fileCount += 1
          }
        } catch (err) {
          if (!firstError) firstError = formatStorageFsError(err)
        }
      }
    }
  }

  return { bytes, fileCount, exists: true, error: firstError }
}

export async function getStorageSpaceOverview(
  config: StoragePathsConfig
): Promise<StorageSpaceOverview> {
  const categories: StorageCategoryUsage[] = await Promise.all(
    STORAGE_PATH_KEYS.map(async (key) => {
      const dirPath = config[key]
      const label = STORAGE_PATH_LABELS[key]
      const [stats, probe] = await Promise.all([
        measureDirectory(dirPath),
        probeStoragePath(key, label, dirPath),
      ])
      return {
        key,
        label,
        path: path.resolve(dirPath),
        bytes: stats.bytes,
        fileCount: stats.fileCount,
        exists: stats.exists,
        writable: probe.writable,
        protected: key !== 'cacheDir',
        ...(stats.error || probe.errorMessage
          ? { error: stats.error ?? probe.errorMessage }
          : {}),
      }
    })
  )

  const totalAppBytes = categories.reduce((sum, item) => sum + item.bytes, 0)

  // 对 5 个目录所在盘符去重，查询磁盘空间
  const uniqueRoots = new Map<string, string>()
  for (const key of STORAGE_PATH_KEYS) {
    const raw = config[key]
    if (!raw || !path.isAbsolute(raw)) continue
    const root = path.parse(path.resolve(raw)).root
    if (!root) continue
    const normRoot = root.toLowerCase()
    if (!uniqueRoots.has(normRoot)) {
      uniqueRoots.set(normRoot, root)
    }
  }

  const disks = await Promise.all(
    Array.from(uniqueRoots.values()).map(async (root) => {
      try {
        const stat = await fs.statfs(root)
        const blockSize = Number(stat.bsize) > 0 ? Number(stat.bsize) : 4096
        return {
          root,
          totalBytes: blockSize * stat.blocks,
          freeBytes: blockSize * stat.bfree,
          availableBytes: blockSize * stat.bavail,
        }
      } catch (err) {
        return {
          root,
          totalBytes: 0,
          freeBytes: 0,
          availableBytes: 0,
          error: formatStorageFsError(err),
        }
      }
    })
  )

  return {
    categories,
    totalAppBytes,
    disks,
    scannedAt: Date.now(),
  }
}

function addNormalizedPath(target: Set<string>, rawPath: unknown, baseDir?: string): void {
  if (typeof rawPath !== 'string') return
  const trimmed = rawPath.trim()
  if (!trimmed) return
  if (path.isAbsolute(trimmed)) {
    target.add(normalizeProtectedPath(trimmed))
  } else if (baseDir) {
    target.add(normalizeProtectedPath(path.resolve(baseDir, trimmed)))
  }
}

function collectMediaPathsFromEnvelopeObject(
  raw: unknown,
  packageDir: string,
  protectedPaths: Set<string>
): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const obj = raw as Record<string, unknown>

  // mediaPool 引用
  if (Array.isArray(obj.mediaPool)) {
    for (const item of obj.mediaPool) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const media = item as Record<string, unknown>
      addNormalizedPath(protectedPaths, media.sourcePath)
      addNormalizedPath(protectedPaths, media.relativePath, packageDir)
    }
  }

  // recorderProject 内的背景媒体与媒体清单
  if (obj.recorderProject && typeof obj.recorderProject === 'object' && !Array.isArray(obj.recorderProject)) {
    const rp = obj.recorderProject as Record<string, unknown>

    if (rp.canvas && typeof rp.canvas === 'object' && !Array.isArray(rp.canvas)) {
      const canvas = rp.canvas as Record<string, unknown>
      if (canvas.backgroundSource && typeof canvas.backgroundSource === 'object' && !Array.isArray(canvas.backgroundSource)) {
        const bg = canvas.backgroundSource as Record<string, unknown>
        if (bg.kind === 'systemImage' || bg.kind === 'systemVideo') {
          addNormalizedPath(protectedPaths, bg.absolutePath)
          addNormalizedPath(protectedPaths, bg.path)
        } else if (bg.kind === 'projectImage' || bg.kind === 'projectVideo') {
          addNormalizedPath(protectedPaths, bg.relativePath, packageDir)
        }
      }
    }

    if (rp.media && typeof rp.media === 'object' && !Array.isArray(rp.media)) {
      const media = rp.media as Record<string, unknown>
      for (const slot of ['screen', 'camera', 'microphone', 'pointerEvents']) {
        const ref = media[slot]
        if (ref && typeof ref === 'object' && !Array.isArray(ref)) {
          addNormalizedPath(protectedPaths, (ref as Record<string, unknown>).relativePath, packageDir)
        }
      }
    }
  }

  // tracks 扩展负载中可能引用的绝对媒体路径
  if (Array.isArray(obj.tracks)) {
    for (const track of obj.tracks) {
      if (!track || typeof track !== 'object' || Array.isArray(track)) continue
      const clips = (track as Record<string, unknown>).clips
      if (!Array.isArray(clips)) continue
      for (const clip of clips) {
        if (!clip || typeof clip !== 'object' || Array.isArray(clip)) continue
        const payload = (clip as Record<string, unknown>).payload
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
          const pObj = payload as Record<string, unknown>
          addNormalizedPath(protectedPaths, pObj.sourcePath)
          addNormalizedPath(protectedPaths, pObj.filePath)
        }
      }
    }
  }
}

function collectFavoriteEntries(raw: unknown, dataRoot: string, protectedPaths: Set<string>): void {
  if (typeof raw === 'string') {
    addNormalizedPath(protectedPaths, raw, dataRoot)
    return
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      collectFavoriteEntries(item, dataRoot, protectedPaths)
    }
    return
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    addNormalizedPath(protectedPaths, obj.path, dataRoot)
    addNormalizedPath(protectedPaths, obj.sourcePath, dataRoot)
    addNormalizedPath(protectedPaths, obj.filePath, dataRoot)
    if (Array.isArray(obj.items)) collectFavoriteEntries(obj.items, dataRoot, protectedPaths)
    if (Array.isArray(obj.favorites)) collectFavoriteEntries(obj.favorites, dataRoot, protectedPaths)
    if (Array.isArray(obj.paths)) collectFavoriteEntries(obj.paths, dataRoot, protectedPaths)
  }
}

async function collectFilesRecursively(dirPath: string, out: Set<string>): Promise<void> {
  const visited = new Set<string>()
  const queue = [path.resolve(dirPath)]

  while (queue.length > 0) {
    const current = queue.pop()!
    let key: string
    try {
      key = (await fs.realpath(current)).toLowerCase()
    } catch {
      key = current.toLowerCase()
    }
    if (visited.has(key)) continue
    visited.add(key)

    let entries
    try {
      entries = await fs.readdir(current, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        queue.push(fullPath)
      } else if (entry.isFile()) {
        out.add(normalizeProtectedPath(fullPath))
      }
    }
  }
}

/**
 * 收集工程清单与收藏夹直接引用的全部文件路径（不包含整个 Recovery 目录前缀），
 * 供 R03 安全回收临时分块和历史残留清理检查使用，保证任何被用户工程/收藏引用的文件永不删除。
 */
export async function collectUserReferencedPaths(config: StoragePathsConfig): Promise<Set<string>> {
  const referenced = new Set<string>()
  try {
    const projectEntries = await fs.readdir(config.projectsDir, { withFileTypes: true })
    for (const entry of projectEntries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue
      if (!entry.name.toLowerCase().endsWith(PROJECT_EXTENSION)) continue
      const pkgDir = path.join(config.projectsDir, entry.name)
      for (const manifestName of ['project.json', 'project.json.bak', 'autosave.json']) {
        const manifestPath = path.join(pkgDir, manifestName)
        try {
          const text = await fs.readFile(manifestPath, 'utf8')
          const parsed: unknown = JSON.parse(text)
          collectMediaPathsFromEnvelopeObject(parsed, pkgDir, referenced)
        } catch {
          // 忽略缺失或损坏快照
        }
      }
    }
  } catch {
    // projectsDir 不存在
  }

  const favoritesFile = path.join(path.resolve(config.dataRoot), 'config', 'favorites.json')
  try {
    const favText = await fs.readFile(favoritesFile, 'utf8')
    const parsed: unknown = JSON.parse(favText)
    collectFavoriteEntries(parsed, config.dataRoot, referenced)
  } catch {
    // favorites.json 不存在
  }
  return referenced
}

function isRecoveryTempArtifact(fileName: string): boolean {
  const lower = fileName.toLowerCase()
  return lower.endsWith('.chunk') || lower.endsWith('_merged.webm') || lower.endsWith('.tmp')
}

/**
 * R03 / G7：扫描已完成（state === 'completed'）且无任何工程/收藏引用的历史录制临时分块残留清单。
 * 未完成、部分失败、中断、空间不足，或被任何工程/收藏引用的会话均严格排除在外。
 */
export async function listCompletedRecoveryResiduals(
  config: StoragePathsConfig
): Promise<CompletedRecoveryResidualItem[]> {
  const recoveryRoot = path.join(path.resolve(config.dataRoot), 'Recovery')
  const entries = await fs.readdir(recoveryRoot, { withFileTypes: true }).catch(() => [])
  if (entries.length === 0) return []
  const userRefs = await collectUserReferencedPaths(config)
  const items: CompletedRecoveryResidualItem[] = []

  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue
    const sessionDir = path.join(recoveryRoot, entry.name)
    const journalPath = path.join(sessionDir, 'journal.json')
    let journal: Record<string, unknown>
    try {
      journal = JSON.parse(await fs.readFile(journalPath, 'utf8')) as Record<string, unknown>
    } catch {
      continue
    }
    if (journal.state !== 'completed') continue

    const dirEntries = await fs.readdir(sessionDir, { withFileTypes: true }).catch(() => [])
    const tempFiles: string[] = []
    let totalBytes = 0
    let hasReferencedTemp = false
    for (const child of dirEntries) {
      if (child.isSymbolicLink() || !child.isFile()) continue
      if (!isRecoveryTempArtifact(child.name)) continue
      const fullPath = path.join(sessionDir, child.name)
      const norm = normalizeProtectedPath(fullPath)
      if (userRefs.has(norm)) {
        hasReferencedTemp = true
        break
      }
      const st = await fs.lstat(fullPath).catch(() => null)
      if (!st || st.isSymbolicLink() || !st.isFile()) continue
      tempFiles.push(child.name)
      totalBytes += st.size
    }
    if (hasReferencedTemp || tempFiles.length === 0) continue

    items.push({
      sessionId: typeof journal.sessionId === 'string' ? journal.sessionId : entry.name,
      sessionDir,
      mode: typeof journal.mode === 'string' ? journal.mode : 'screen',
      startedAt: typeof journal.startedAt === 'string' ? journal.startedAt : '',
      updatedAt: typeof journal.updatedAt === 'string' ? journal.updatedAt : '',
      fileCount: tempFiles.length,
      totalBytes,
      files: tempFiles.sort(),
    })
  }

  return items.sort((a, b) => Date.parse(b.updatedAt || '0') - Date.parse(a.updatedAt || '0'))
}

/** R03 / G7：仅删除用户在清单中显式勾选的、已校验完成且无工程引用的历史录制临时副本。 */
export async function cleanupCompletedRecoveryResiduals(
  config: StoragePathsConfig,
  selectedSessionIds: string[]
): Promise<{ ok: boolean; deletedFiles: number; freedBytes: number; skippedSessions: string[]; errors: string[] }> {
  const allowed = await listCompletedRecoveryResiduals(config)
  const byId = new Map(allowed.map(item => [item.sessionId, item]))
  const wanted = new Set((selectedSessionIds ?? []).filter(Boolean))

  let deletedFiles = 0
  let freedBytes = 0
  const skippedSessions: string[] = []
  const errors: string[] = []

  for (const sid of wanted) {
    const item = byId.get(sid)
    if (!item) {
      skippedSessions.push(sid)
      continue
    }
    for (const name of item.files) {
      const fullPath = path.join(item.sessionDir, name)
      try {
        const st = await fs.lstat(fullPath)
        if (st.isSymbolicLink() || !st.isFile()) continue
        await fs.unlink(fullPath)
        deletedFiles += 1
        freedBytes += st.size
      } catch (err) {
        if (getErrnoCode(err) !== 'ENOENT') {
          errors.push(`清理历史恢复临时文件失败（${sid}/${name}）：${formatStorageFsError(err)}`)
        }
      }
    }
    try {
      const jp = path.join(item.sessionDir, 'journal.json')
      const j = JSON.parse(await fs.readFile(jp, 'utf8')) as Record<string, unknown>
      j.cleanupCompleted = true
      j.updatedAt = new Date().toISOString()
      await fs.writeFile(jp, JSON.stringify(j, null, 2), 'utf8')
    } catch {
      // ignore
    }
  }

  return {
    ok: errors.length === 0,
    deletedFiles,
    freedBytes,
    skippedSessions,
    errors,
  }
}

/**
 * 收集全量受保护路径集合（规范化为 path.resolve(p).toLowerCase()）：
 * 1) recordingsDir / exportsDir / projectsDir / assetsDir 目录前缀
 * 2) projectsDir 下所有 .dogscproj 中的 project.json / project.json.bak / autosave.json 引用的媒体与 session.json
 * 3) <dataRoot>/config/favorites.json（若存在）中的收藏素材路径
 * 4) <dataRoot>/recovery/（若存在）及其中所有恢复文件
 */
export async function collectProtectedPaths(config: StoragePathsConfig): Promise<Set<string>> {
  const protectedPaths = new Set<string>()

  // 1) 四大受保护业务目录前缀
  for (const dir of [
    config.recordingsDir,
    config.exportsDir,
    config.projectsDir,
    config.assetsDir,
  ]) {
    if (dir && path.isAbsolute(dir)) {
      protectedPaths.add(normalizeProtectedPath(dir))
    }
  }

  // 2) 扫描 projectsDir 下所有 .dogscproj 工程包
  try {
    const projectEntries = await fs.readdir(config.projectsDir, { withFileTypes: true })
    for (const entry of projectEntries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue
      if (!entry.name.toLowerCase().endsWith(PROJECT_EXTENSION)) continue
      const pkgDir = path.join(config.projectsDir, entry.name)

      // 保护 session.json
      const sessionPath = path.join(pkgDir, 'session.json')
      const sessionStat = await fs.lstat(sessionPath).catch(() => null)
      if (sessionStat && sessionStat.isFile()) {
        protectedPaths.add(normalizeProtectedPath(sessionPath))
      }

      // 扫描 project.json / project.json.bak / autosave.json 引用的媒体路径
      for (const manifestName of ['project.json', 'project.json.bak', 'autosave.json']) {
        const manifestPath = path.join(pkgDir, manifestName)
        try {
          const text = await fs.readFile(manifestPath, 'utf8')
          protectedPaths.add(normalizeProtectedPath(manifestPath))
          const parsed: unknown = JSON.parse(text)
          collectMediaPathsFromEnvelopeObject(parsed, pkgDir, protectedPaths)
        } catch {
          // 缺失或损坏的快照不阻塞受保护路径收集
        }
      }
    }
  } catch {
    // projectsDir 不存在或暂不可读
  }

  // 3) 读取 <dataRoot>/config/favorites.json
  const favoritesFile = path.join(path.resolve(config.dataRoot), 'config', 'favorites.json')
  try {
    const favText = await fs.readFile(favoritesFile, 'utf8')
    protectedPaths.add(normalizeProtectedPath(favoritesFile))
    const parsed: unknown = JSON.parse(favText)
    collectFavoriteEntries(parsed, config.dataRoot, protectedPaths)
  } catch {
    // favorites.json 不存在或损坏时忽略
  }

  // 4) 保护 <dataRoot>/recovery/ 下的恢复文件
  const recoveryDir = path.join(path.resolve(config.dataRoot), 'recovery')
  const recoveryStat = await fs.lstat(recoveryDir).catch(() => null)
  if (recoveryStat && !recoveryStat.isSymbolicLink() && recoveryStat.isDirectory()) {
    protectedPaths.add(normalizeProtectedPath(recoveryDir))
    await collectFilesRecursively(recoveryDir, protectedPaths)
  }

  return protectedPaths
}

function isProtectedBySet(filePath: string, protectedList: readonly string[], protectedSet: Set<string>): boolean {
  const norm = normalizeProtectedPath(filePath)
  if (protectedSet.has(norm)) return true
  for (const prefix of protectedList) {
    if (isSameOrSubPath(prefix, norm)) return true
  }
  return false
}

export async function previewCacheCleanup(
  config: StoragePathsConfig
): Promise<CacheCleanupPreview> {
  const cacheDirResolved = path.resolve(config.cacheDir)
  const protectedPaths = await collectProtectedPaths(config)
  const protectedList = Array.from(protectedPaths)

  const candidates: CacheCleanupCandidate[] = []
  const warnings: string[] = []
  const skippedUnknownNames: string[] = []
  let skippedProtectedCount = 0
  let skippedSymlinkCount = 0

  const protectedSummary = {
    recordingsProtected: true,
    exportsProtected: true,
    projectsProtected: true,
    favoritesProtected: true,
    recoveryProtected: true,
    protectedPathCount: protectedPaths.size,
  }

  // 如果 cacheDir 本身位于某个受保护目录内，则零候选并告警
  if (isProtectedBySet(cacheDirResolved, protectedList, protectedPaths)) {
    warnings.push('可控缓存目录与受保护数据区重叠，出于安全考虑已禁止清理任何文件。')
    return {
      cacheDir: cacheDirResolved,
      candidates,
      totalReclaimableBytes: 0,
      protectedSummary,
      warnings,
    }
  }

  let topEntries
  try {
    topEntries = await fs.readdir(cacheDirResolved, { withFileTypes: true })
  } catch (err) {
    if (getErrnoCode(err) !== 'ENOENT') {
      warnings.push(`无法读取缓存目录：${formatStorageFsError(err)}`)
    }
    return {
      cacheDir: cacheDirResolved,
      candidates,
      totalReclaimableBytes: 0,
      protectedSummary,
      warnings,
    }
  }

  const collectFromControlledDir = async (
    dir: string,
    category: CacheCleanupCandidate['category']
  ): Promise<void> => {
    const visited = new Set<string>()
    const queue = [dir]

    while (queue.length > 0) {
      const current = queue.pop()!
      let realKey: string
      try {
        realKey = (await fs.realpath(current)).toLowerCase()
      } catch {
        realKey = current.toLowerCase()
      }
      if (visited.has(realKey)) continue
      visited.add(realKey)

      let entries
      try {
        entries = await fs.readdir(current, { withFileTypes: true })
      } catch (err) {
        warnings.push(`读取缓存子目录失败（${current}）：${formatStorageFsError(err)}`)
        continue
      }

      for (const child of entries) {
        if (child.isSymbolicLink()) {
          skippedSymlinkCount += 1
          continue
        }
        const fullPath = path.resolve(current, child.name)
        if (!isSubPath(cacheDirResolved, fullPath)) {
          skippedProtectedCount += 1
          continue
        }
        if (child.isDirectory()) {
          queue.push(fullPath)
        } else if (child.isFile()) {
          if (isProtectedBySet(fullPath, protectedList, protectedPaths)) {
            skippedProtectedCount += 1
            continue
          }
          try {
            const st = await fs.lstat(fullPath)
            if (st.isSymbolicLink() || !st.isFile()) continue
            candidates.push({
              path: fullPath,
              relativePath: path.relative(cacheDirResolved, fullPath),
              size: st.size,
              mtimeMs: st.mtimeMs,
              category,
            })
          } catch (err) {
            warnings.push(`读取缓存文件状态失败（${fullPath}）：${formatStorageFsError(err)}`)
          }
        }
      }
    }
  }

  for (const entry of topEntries) {
    if (entry.isSymbolicLink()) {
      skippedSymlinkCount += 1
      continue
    }

    const category = classifyDogSCCacheName(entry.name)
    if (!category) {
      skippedUnknownNames.push(entry.name)
      continue
    }

    const fullPath = path.resolve(cacheDirResolved, entry.name)
    if (!isSubPath(cacheDirResolved, fullPath)) {
      skippedProtectedCount += 1
      continue
    }

    if (entry.isDirectory()) {
      await collectFromControlledDir(fullPath, category)
    } else if (entry.isFile()) {
      if (isProtectedBySet(fullPath, protectedList, protectedPaths)) {
        skippedProtectedCount += 1
        continue
      }
      try {
        const st = await fs.lstat(fullPath)
        if (st.isSymbolicLink() || !st.isFile()) continue
        candidates.push({
          path: fullPath,
          relativePath: path.relative(cacheDirResolved, fullPath),
          size: st.size,
          mtimeMs: st.mtimeMs,
          category,
        })
      } catch (err) {
        warnings.push(`读取缓存文件状态失败（${fullPath}）：${formatStorageFsError(err)}`)
      }
    }
  }

  if (skippedUnknownNames.length > 0) {
    const previewSample = skippedUnknownNames.slice(0, 5).join('、')
    const suffix = skippedUnknownNames.length > 5 ? ` 等 ${skippedUnknownNames.length} 项` : ''
    warnings.push(
      `已跳过非 DogSC 可控缓存命名的未知文件/目录（${previewSample}${suffix}），不会将其纳入清理。`
    )
  }

  if (skippedProtectedCount > 0) {
    warnings.push(`已保护并跳过 ${skippedProtectedCount} 个受工程、收藏或恢复区引用的文件。`)
  }

  if (skippedSymlinkCount > 0) {
    warnings.push(`已跳过 ${skippedSymlinkCount} 个符号链接条目以防止误删外部数据。`)
  }

  candidates.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  const totalReclaimableBytes = candidates.reduce((sum, item) => sum + item.size, 0)
  const completedRecoveryResiduals = await listCompletedRecoveryResiduals(config)

  return {
    cacheDir: cacheDirResolved,
    candidates,
    totalReclaimableBytes,
    completedRecoveryResiduals,
    protectedSummary,
    warnings,
  }
}

async function pruneEmptyControlledCacheDirs(
  cacheDirResolved: string,
  touchedDirs: Set<string>
): Promise<void> {
  // 按路径深度从深到浅尝试清理空目录
  const orderedDirs = Array.from(touchedDirs).sort((a, b) => b.length - a.length)

  for (const startDir of orderedDirs) {
    let current = path.resolve(startDir)
    while (isSubPath(cacheDirResolved, current)) {
      const rel = path.relative(cacheDirResolved, current)
      const topSegment = rel.split(path.sep)[0]
      if (!topSegment || classifyDogSCCacheName(topSegment) === null) {
        break
      }

      try {
        const remaining = await fs.readdir(current)
        if (remaining.length > 0) break
        await fs.rmdir(current)
      } catch {
        break
      }

      const parent = path.dirname(current)
      if (parent === current) break
      current = parent
    }
  }
}

export async function executeCacheCleanup(
  config: StoragePathsConfig,
  selectedPaths?: string[]
): Promise<CacheCleanupResult> {
  const cacheDirResolved = path.resolve(config.cacheDir)
  const beforeStats = await measureDirectory(cacheDirResolved)
  const beforeCacheBytes = beforeStats.bytes

  const preview = await previewCacheCleanup(config)
  const candidateByNorm = new Map<string, CacheCleanupCandidate>()
  for (const candidate of preview.candidates) {
    candidateByNorm.set(normalizeProtectedPath(candidate.path), candidate)
  }

  let targets: CacheCleanupCandidate[] = []
  let skippedCount = 0

  if (selectedPaths === undefined) {
    targets = [...preview.candidates]
  } else {
    const queued = new Set<string>()
    for (const rawSelected of selectedPaths) {
      if (typeof rawSelected !== 'string' || !rawSelected.trim()) {
        skippedCount += 1
        continue
      }
      const trimmed = rawSelected.trim()
      const resolved = path.isAbsolute(trimmed)
        ? path.resolve(trimmed)
        : path.resolve(cacheDirResolved, trimmed)
      const norm = normalizeProtectedPath(resolved)

      // 双重校验：必须严格位于 cacheDir 内，且在最新合法候选集合内
      if (!isSubPath(cacheDirResolved, resolved)) {
        skippedCount += 1
        continue
      }
      const matched = candidateByNorm.get(norm)
      if (!matched) {
        skippedCount += 1
        continue
      }
      if (!queued.has(norm)) {
        queued.add(norm)
        targets.push(matched)
      }
    }
  }

  let deletedCount = 0
  let freedBytes = 0
  const errors: string[] = []
  const touchedDirs = new Set<string>()

  for (const target of targets) {
    // 再次安全确认，确保待删文件严格位于 cacheDir 内且非符号链接
    if (!isSubPath(cacheDirResolved, target.path)) {
      skippedCount += 1
      continue
    }
    try {
      const st = await fs.lstat(target.path)
      if (st.isSymbolicLink() || !st.isFile()) {
        skippedCount += 1
        continue
      }
      await fs.unlink(target.path)
      deletedCount += 1
      freedBytes += st.size
      touchedDirs.add(path.dirname(target.path))
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') {
        skippedCount += 1
      } else {
        skippedCount += 1
        errors.push(`删除缓存文件失败（${target.relativePath}）：${formatStorageFsError(err)}`)
      }
    }
  }

  await pruneEmptyControlledCacheDirs(cacheDirResolved, touchedDirs)

  const afterStats = await measureDirectory(cacheDirResolved)
  const afterCacheBytes = afterStats.bytes

  return {
    ok: errors.length === 0,
    deletedCount,
    freedBytes,
    skippedCount,
    errors,
    beforeCacheBytes,
    afterCacheBytes,
  }
}
