/**
 * DogSC Windows — 工程包持久化、自动保存、崩溃恢复与最近工程列表（G1 / G2 / G5）
 *
 * Windows 独有实现，对应上游 ProjectDocument / ProjectWorkspace / ProjectOpening / ProjectCatalogSnapshot 语义。
 * 磁盘布局：<projectsDir>/<id>.dogscproj/
 *   - project.json       主工程文件（写入前先轮转备份有效旧版到 project.json.bak）
 *   - project.json.bak   上一份经验证有效的工程备份
 *   - autosave.json      自动保存快照（绝不直接覆写 project.json）
 *   - session.json       会话心跳（state: 'editing' | 'clean'）
 */
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type {
  DogSCProjectEnvelope,
  MissingMediaNotice,
  ProjectAutosaveResult,
  ProjectCatalogEntry,
  ProjectLoadResult,
  ProjectSaveResult,
  StoragePathsConfig,
} from '../project-types'
import { formatStorageFsError } from './storageConfig'

export const PROJECT_EXTENSION = '.dogscproj'
export const SCHEMA_VERSION = 28

const PROJECT_FILE = 'project.json'
const BACKUP_FILE = 'project.json.bak'
const AUTOSAVE_FILE = 'autosave.json'
const SESSION_FILE = 'session.json'
const CATALOG_FILE = 'catalog.json'

interface SessionState {
  sessionId: string
  state: 'editing' | 'clean'
  updatedAt: string
}

interface CatalogDocument {
  version: 1
  entries: ProjectCatalogEntry[]
}

function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function sanitizeProjectId(id: string): string {
  const cleaned = id.trim().replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
  return cleaned || `proj_${Date.now()}`
}

export function getProjectPackageDir(config: StoragePathsConfig, projectId: string): string {
  return path.join(config.projectsDir, `${sanitizeProjectId(projectId)}${PROJECT_EXTENSION}`)
}

export function validateEnvelopeBasic(raw: unknown): raw is DogSCProjectEnvelope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const o = raw as Record<string, unknown>
  if (o.schemaVersion !== SCHEMA_VERSION) return false
  if (typeof o.id !== 'string' || !o.id.trim()) return false
  if (typeof o.title !== 'string' || !o.title.trim()) return false
  if (!o.recorderProject || typeof o.recorderProject !== 'object' || Array.isArray(o.recorderProject)) return false
  if (!Array.isArray(o.mediaPool)) return false
  if (!Array.isArray(o.tracks)) return false
  if (!o.primaryClipSources || typeof o.primaryClipSources !== 'object' || Array.isArray(o.primaryClipSources)) return false
  if (typeof o.audioMasterVolume !== 'number' || !Number.isFinite(o.audioMasterVolume)) return false
  if (!o.outputOptions || typeof o.outputOptions !== 'object' || Array.isArray(o.outputOptions)) return false
  return true
}

/** 原子写入 JSON：先写同目录临时文件并 fsync，再 rename 覆盖目标，故障时不触碰旧文件。 */
export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath)
  await fs.mkdir(dir, { recursive: true })
  const text = JSON.stringify(data, null, 2)
  const tmpPath = path.join(dir, `.dogsc-tmp-${randomUUID()}.json`)
  try {
    const handle = await fs.open(tmpPath, 'w')
    try {
      await handle.writeFile(text, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fs.rename(tmpPath, filePath)
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined)
    throw err
  }
}

async function readJsonValidated<T>(
  filePath: string,
  validator: (v: unknown) => v is T
): Promise<{ status: 'missing' } | { status: 'corrupt'; error: string } | { status: 'ok'; data: T }> {
  let rawText: string
  try {
    rawText = await fs.readFile(filePath, 'utf8')
  } catch (err) {
    if (getErrnoCode(err) === 'ENOENT') return { status: 'missing' }
    return { status: 'corrupt', error: formatStorageFsError(err) }
  }
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (!validator(parsed)) return { status: 'corrupt', error: '工程结构校验失败或版本不兼容' }
    return { status: 'ok', data: parsed }
  } catch (err) {
    return { status: 'corrupt', error: err instanceof Error ? err.message : String(err) }
  }
}

function isSessionState(raw: unknown): raw is SessionState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const o = raw as Record<string, unknown>
  return (
    typeof o.sessionId === 'string' &&
    (o.state === 'editing' || o.state === 'clean') &&
    typeof o.updatedAt === 'string'
  )
}

function summarizeEnvelopeMeta(envelope: DogSCProjectEnvelope): {
  duration: number
  segmentCount: number
  primaryMediaName: string
} {
  const primary =
    envelope.mediaPool.find(m => m.id === envelope.primaryMediaId) ?? envelope.mediaPool[0] ?? null
  let segmentCount = 1
  const rp = envelope.recorderProject as {
    timeline?: { sourceSequence?: { kind?: string; segments?: unknown[] } }
  }
  const seq = rp.timeline?.sourceSequence
  if (seq?.kind === 'edited' && Array.isArray(seq.segments)) {
    segmentCount = seq.segments.length
  } else if (!primary) {
    segmentCount = 0
  }
  return {
    duration: primary?.duration ?? 0,
    segmentCount,
    primaryMediaName: primary?.name ?? '',
  }
}

async function inspectMissingMedia(envelope: DogSCProjectEnvelope): Promise<MissingMediaNotice[]> {
  const missing: MissingMediaNotice[] = []
  for (const item of envelope.mediaPool) {
    const exists = Boolean(item.sourcePath) && (await fs.stat(item.sourcePath).then(s => s.isFile()).catch(() => false))
    item.missing = !exists
    if (!exists) {
      missing.push({
        mediaId: item.id,
        name: item.name,
        kind: item.kind,
        expectedPath: item.sourcePath,
      })
    }
  }
  const rp = envelope.recorderProject as {
    canvas?: { backgroundSource?: { kind?: string; absolutePath?: string } }
  }
  const bg = rp.canvas?.backgroundSource
  if (bg && (bg.kind === 'systemImage' || bg.kind === 'systemVideo') && typeof bg.absolutePath === 'string' && bg.absolutePath) {
    const exists = await fs.stat(bg.absolutePath).then(s => s.isFile()).catch(() => false)
    if (!exists) {
      missing.push({
        mediaId: '__background__',
        name: path.basename(bg.absolutePath) || '自定义背景媒体',
        kind: 'background',
        expectedPath: bg.absolutePath,
      })
    }
  }
  return missing
}

// ---------------------------------------------------------------- 目录索引 catalog.json

async function readCatalog(config: StoragePathsConfig): Promise<ProjectCatalogEntry[]> {
  const catalogPath = path.join(config.projectsDir, CATALOG_FILE)
  try {
    const raw = JSON.parse(await fs.readFile(catalogPath, 'utf8')) as Partial<CatalogDocument>
    return Array.isArray(raw.entries) ? raw.entries : []
  } catch {
    return []
  }
}

async function writeCatalog(config: StoragePathsConfig, entries: ProjectCatalogEntry[]): Promise<void> {
  const catalogPath = path.join(config.projectsDir, CATALOG_FILE)
  const doc: CatalogDocument = { version: 1, entries }
  await writeJsonAtomic(catalogPath, doc)
}

async function upsertCatalogEntry(
  config: StoragePathsConfig,
  entry: ProjectCatalogEntry
): Promise<void> {
  try {
    const entries = await readCatalog(config)
    const filtered = entries.filter(e => e.id !== entry.id && path.resolve(e.packageDir).toLowerCase() !== path.resolve(entry.packageDir).toLowerCase())
    filtered.unshift(entry)
    await writeCatalog(config, filtered.slice(0, 100))
  } catch {
    // 目录索引写入失败不应阻塞工程本身保存
  }
}

// ---------------------------------------------------------------- 核心 API

export async function saveProject(
  config: StoragePathsConfig,
  envelope: DogSCProjectEnvelope,
  opts?: { packageDir?: string; sessionId?: string }
): Promise<ProjectSaveResult> {
  try {
    if (!validateEnvelopeBasic(envelope)) {
      return { ok: false, error: '工程数据校验失败，无法保存', errorCode: 'INVALID_ENVELOPE' }
    }
    const packageDir = opts?.packageDir ? path.resolve(opts.packageDir) : getProjectPackageDir(config, envelope.id)
    const projectFile = path.join(packageDir, PROJECT_FILE)
    const backupFile = path.join(packageDir, BACKUP_FILE)
    const autosaveFile = path.join(packageDir, AUTOSAVE_FILE)
    const sessionFile = path.join(packageDir, SESSION_FILE)

    await fs.mkdir(packageDir, { recursive: true })

    // 保留上一份已验证有效的工程到 project.json.bak
    const existing = await readJsonValidated(projectFile, validateEnvelopeBasic)
    if (existing.status === 'ok') {
      await writeJsonAtomic(backupFile, existing.data)
    }

    const updatedAt = new Date().toISOString()
    const toSave: DogSCProjectEnvelope = {
      ...envelope,
      updatedAt,
    }
    await writeJsonAtomic(projectFile, toSave)

    const session: SessionState = {
      sessionId: opts?.sessionId ?? 'manual-save',
      state: 'clean',
      updatedAt,
    }
    await writeJsonAtomic(sessionFile, session)
    await fs.rm(autosaveFile, { force: true }).catch(() => undefined)

    const meta = summarizeEnvelopeMeta(toSave)
    await upsertCatalogEntry(config, {
      id: toSave.id,
      title: toSave.title,
      packageDir,
      projectFile,
      createdAt: toSave.createdAt,
      updatedAt,
      duration: meta.duration,
      segmentCount: meta.segmentCount,
      primaryMediaName: meta.primaryMediaName,
      missing: false,
      hasAutosave: false,
      recoverable: false,
    })

    return { ok: true, id: toSave.id, packageDir, projectFile, updatedAt }
  } catch (err) {
    return {
      ok: false,
      error: formatStorageFsError(err),
      errorCode: getErrnoCode(err),
    }
  }
}

export async function writeAutosave(
  config: StoragePathsConfig,
  envelope: DogSCProjectEnvelope,
  opts: { packageDir?: string; sessionId: string }
): Promise<ProjectAutosaveResult> {
  try {
    if (!validateEnvelopeBasic(envelope)) {
      return { ok: false, error: '自动保存校验失败', errorCode: 'INVALID_ENVELOPE' }
    }
    const packageDir = opts.packageDir ? path.resolve(opts.packageDir) : getProjectPackageDir(config, envelope.id)
    const autosaveFile = path.join(packageDir, AUTOSAVE_FILE)
    const sessionFile = path.join(packageDir, SESSION_FILE)

    await fs.mkdir(packageDir, { recursive: true })
    const updatedAt = new Date().toISOString()
    const snapshot: DogSCProjectEnvelope = { ...envelope, updatedAt }
    await writeJsonAtomic(autosaveFile, snapshot)
    await writeJsonAtomic(sessionFile, {
      sessionId: opts.sessionId,
      state: 'editing',
      updatedAt,
    } satisfies SessionState)

    return { ok: true, autosaveFile, updatedAt }
  } catch (err) {
    return {
      ok: false,
      error: formatStorageFsError(err),
      errorCode: getErrnoCode(err),
    }
  }
}

export async function markSessionClean(packageDir: string, sessionId = 'shutdown'): Promise<void> {
  if (!packageDir || !path.isAbsolute(packageDir)) return
  const exists = await fs.stat(packageDir).then(s => s.isDirectory()).catch(() => false)
  if (!exists) return
  const sessionFile = path.join(packageDir, SESSION_FILE)
  const session: SessionState = {
    sessionId,
    state: 'clean',
    updatedAt: new Date().toISOString(),
  }
  await writeJsonAtomic(sessionFile, session).catch(() => undefined)
}

export async function openProject(
  config: StoragePathsConfig,
  packageDirInput: string,
  opts?: { preferAutosave?: boolean }
): Promise<ProjectLoadResult> {
  const warnings: string[] = []
  if (!packageDirInput || !path.isAbsolute(packageDirInput)) {
    return { ok: false, warnings, missingMedia: [], error: '工程路径必须是绝对路径', errorCode: 'INVALID_PATH' }
  }
  const packageDir = packageDirInput.toLowerCase().endsWith(PROJECT_FILE)
    ? path.dirname(path.resolve(packageDirInput))
    : path.resolve(packageDirInput)

  const dirStat = await fs.stat(packageDir).catch(() => null)
  if (!dirStat || !dirStat.isDirectory()) {
    return { ok: false, warnings, missingMedia: [], error: `工程目录不存在：${packageDir}`, errorCode: 'ENOENT' }
  }

  const projectFile = path.join(packageDir, PROJECT_FILE)
  const backupFile = path.join(packageDir, BACKUP_FILE)
  const autosaveFile = path.join(packageDir, AUTOSAVE_FILE)
  const sessionFile = path.join(packageDir, SESSION_FILE)

  const [mainRes, bakRes, autoRes, sessRes] = await Promise.all([
    readJsonValidated(projectFile, validateEnvelopeBasic),
    readJsonValidated(backupFile, validateEnvelopeBasic),
    readJsonValidated(autosaveFile, validateEnvelopeBasic),
    readJsonValidated(sessionFile, isSessionState),
  ])

  let autosaveAvailable = false
  let autosaveUpdatedAt: string | undefined

  if (autoRes.status === 'corrupt') {
    warnings.push(`检测到损坏的自动保存快照（${autoRes.error}），已忽略并保留原工程。`)
  } else if (autoRes.status === 'ok') {
    const unclean = sessRes.status === 'ok' ? sessRes.data.state === 'editing' : true
    const newerThanMain =
      mainRes.status !== 'ok' ||
      Date.parse(autoRes.data.updatedAt) >= Date.parse(mainRes.data.updatedAt)
    if (unclean && newerThanMain) {
      autosaveAvailable = true
      autosaveUpdatedAt = autoRes.data.updatedAt
    }
  }

  let envelope: DogSCProjectEnvelope | null = null
  let recoveredFrom: 'project' | 'backup' | 'autosave' = 'project'

  if (opts?.preferAutosave && autoRes.status === 'ok') {
    envelope = autoRes.data
    recoveredFrom = 'autosave'
    autosaveAvailable = false
  } else if (mainRes.status === 'ok') {
    envelope = mainRes.data
    recoveredFrom = 'project'
  } else if (bakRes.status === 'ok') {
    envelope = bakRes.data
    recoveredFrom = 'backup'
    warnings.push('主工程文件已损坏或缺失，已自动从上一份有效备份（project.json.bak）恢复。')
  } else if (autoRes.status === 'ok') {
    envelope = autoRes.data
    recoveredFrom = 'autosave'
    warnings.push('主工程文件不可用，已自动从最近的自动保存快照恢复。')
  } else {
    return {
      ok: false,
      packageDir,
      warnings,
      missingMedia: [],
      error: '工程文件与备份均已损坏或不存在，无法打开。',
      errorCode: 'CORRUPT_PROJECT',
    }
  }

  const missingMedia = await inspectMissingMedia(envelope)
  if (missingMedia.length > 0) {
    warnings.push(`有 ${missingMedia.length} 个素材文件缺失，可在工程弹窗中重新定位。`)
  }

  const meta = summarizeEnvelopeMeta(envelope)
  await upsertCatalogEntry(config, {
    id: envelope.id,
    title: envelope.title,
    packageDir,
    projectFile,
    createdAt: envelope.createdAt,
    updatedAt: envelope.updatedAt,
    duration: meta.duration,
    segmentCount: meta.segmentCount,
    primaryMediaName: meta.primaryMediaName,
    missing: false,
    hasAutosave: autosaveAvailable,
    recoverable: autosaveAvailable,
    autosaveUpdatedAt,
  })

  return {
    ok: true,
    packageDir,
    envelope,
    recoveredFrom,
    autosaveAvailable,
    autosaveUpdatedAt,
    warnings,
    missingMedia,
  }
}

export async function relocateProjectMedia(
  config: StoragePathsConfig,
  packageDir: string,
  mediaId: string,
  newAbsolutePath: string
): Promise<ProjectLoadResult> {
  if (!newAbsolutePath || !path.isAbsolute(newAbsolutePath)) {
    return { ok: false, warnings: [], missingMedia: [], error: '重定位目标必须是绝对路径' }
  }
  const st = await fs.stat(newAbsolutePath).catch(() => null)
  if (!st || !st.isFile()) {
    return { ok: false, warnings: [], missingMedia: [], error: `文件不存在：${newAbsolutePath}` }
  }
  const loaded = await openProject(config, packageDir)
  if (!loaded.ok || !loaded.envelope) return loaded

  const env = loaded.envelope
  let matched = false
  if (mediaId === '__background__') {
    const rp = env.recorderProject as {
      canvas?: { backgroundSource?: { kind?: string; absolutePath?: string } }
    }
    if (rp.canvas?.backgroundSource && (rp.canvas.backgroundSource.kind === 'systemImage' || rp.canvas.backgroundSource.kind === 'systemVideo')) {
      rp.canvas.backgroundSource.absolutePath = newAbsolutePath
      matched = true
    }
  } else {
    for (const item of env.mediaPool) {
      if (item.id === mediaId) {
        item.sourcePath = newAbsolutePath
        item.size = st.size
        item.missing = false
        matched = true
        break
      }
    }
  }
  if (!matched) {
    return { ok: false, warnings: loaded.warnings, missingMedia: loaded.missingMedia, error: `未找到待重定位素材：${mediaId}` }
  }

  const saved = await saveProject(config, env, { packageDir })
  if (!saved.ok) {
    return { ok: false, warnings: loaded.warnings, missingMedia: loaded.missingMedia, error: saved.error }
  }
  return openProject(config, packageDir)
}

async function buildEntryFromPackageDir(packageDir: string): Promise<ProjectCatalogEntry | null> {
  const projectFile = path.join(packageDir, PROJECT_FILE)
  const backupFile = path.join(packageDir, BACKUP_FILE)
  const autosaveFile = path.join(packageDir, AUTOSAVE_FILE)
  const sessionFile = path.join(packageDir, SESSION_FILE)

  const [mainRes, bakRes, autoRes, sessRes] = await Promise.all([
    readJsonValidated(projectFile, validateEnvelopeBasic),
    readJsonValidated(backupFile, validateEnvelopeBasic),
    readJsonValidated(autosaveFile, validateEnvelopeBasic),
    readJsonValidated(sessionFile, isSessionState),
  ])

  const env =
    mainRes.status === 'ok'
      ? mainRes.data
      : bakRes.status === 'ok'
        ? bakRes.data
        : autoRes.status === 'ok'
          ? autoRes.data
          : null
  if (!env) return null

  const hasAutosave = autoRes.status === 'ok'
  const unclean = sessRes.status === 'ok' ? sessRes.data.state === 'editing' : false
  const recoverable =
    hasAutosave &&
    (unclean ||
      mainRes.status !== 'ok' ||
      Date.parse(autoRes.data.updatedAt) > Date.parse(env.updatedAt))
  const meta = summarizeEnvelopeMeta(env)

  return {
    id: env.id,
    title: env.title,
    packageDir,
    projectFile,
    createdAt: env.createdAt,
    updatedAt: env.updatedAt,
    duration: meta.duration,
    segmentCount: meta.segmentCount,
    primaryMediaName: meta.primaryMediaName,
    missing: false,
    hasAutosave,
    recoverable,
    autosaveUpdatedAt: autoRes.status === 'ok' ? autoRes.data.updatedAt : undefined,
  }
}

export async function listRecentProjects(config: StoragePathsConfig): Promise<ProjectCatalogEntry[]> {
  const catalogEntries = await readCatalog(config)
  const byId = new Map<string, ProjectCatalogEntry>()

  // 1) 检查 catalog 中所有已登记条目（丢失或移动时保留并标记 missing: true）
  for (const item of catalogEntries) {
    const dirExists = await fs.stat(item.packageDir).then(s => s.isDirectory()).catch(() => false)
    if (!dirExists) {
      byId.set(item.id, { ...item, missing: true, hasAutosave: false, recoverable: false })
      continue
    }
    const fresh = await buildEntryFromPackageDir(item.packageDir)
    if (fresh) {
      byId.set(fresh.id, fresh)
    } else {
      byId.set(item.id, { ...item, missing: true, hasAutosave: false, recoverable: false })
    }
  }

  // 2) 扫描 projectsDir 下新发现的 .dogscproj 目录
  const dirNames = await fs.readdir(config.projectsDir).catch(() => [] as string[])
  for (const name of dirNames) {
    if (!name.toLowerCase().endsWith(PROJECT_EXTENSION)) continue
    const pkgDir = path.join(config.projectsDir, name)
    const st = await fs.stat(pkgDir).catch(() => null)
    if (!st || !st.isDirectory()) continue
    const entry = await buildEntryFromPackageDir(pkgDir)
    if (entry && !byId.has(entry.id)) {
      byId.set(entry.id, entry)
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)
  )
}

export async function removeRecentProject(config: StoragePathsConfig, id: string): Promise<boolean> {
  const entries = await readCatalog(config)
  const next = entries.filter(e => e.id !== id)
  if (next.length === entries.length) return false
  await writeCatalog(config, next)
  return true
}

export async function relocateRecentProject(
  config: StoragePathsConfig,
  id: string,
  newPackageDir: string
): Promise<ProjectCatalogEntry | null> {
  if (!newPackageDir || !path.isAbsolute(newPackageDir)) return null
  const resolved = newPackageDir.toLowerCase().endsWith(PROJECT_FILE)
    ? path.dirname(path.resolve(newPackageDir))
    : path.resolve(newPackageDir)
  const entry = await buildEntryFromPackageDir(resolved)
  if (!entry) return null
  const entries = await readCatalog(config)
  const filtered = entries.filter(e => e.id !== id && e.id !== entry.id)
  filtered.unshift(entry)
  await writeCatalog(config, filtered.slice(0, 100))
  return entry
}
