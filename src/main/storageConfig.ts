/**
 * G6 自定义存储路径配置与容错校验（主进程纯 Node 模块）。
 *
 * 职责：
 * - 解析默认数据根目录（优先 DOGSC_DATA_DIR，默认 %USERPROFILE%\Videos\DogSC Studio）
 * - 生成 5 类可控业务目录（Recordings / Projects / Assets / Exports / Cache）
 * - 通过独占探针文件检测真实可写性（捕获只读、无权限、盘符缺失、非目录节点等）
 * - 原子持久化 <dataRoot>/config/storage.json，非法修改一律拒绝并保留原配置
 * - 显式披露不受 DogSC 数据根目录控制的系统写入位置（Electron userData、OS temp）
 */
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  StorageConfigResponse,
  StoragePathKey,
  StoragePathStatus,
  StoragePathsConfig,
  StorageUpdateRequest,
  StorageUpdateResult,
  UncontrolledSystemWriteInfo,
} from '../project-types'

export const DEFAULT_DATA_ROOT = path.join(os.homedir(), 'Videos', 'DogSC Studio')

export const STORAGE_PATH_KEYS: readonly StoragePathKey[] = [
  'recordingsDir',
  'projectsDir',
  'assetsDir',
  'exportsDir',
  'cacheDir',
]

export const STORAGE_PATH_LABELS: Record<StoragePathKey, string> = {
  recordingsDir: '录像目录',
  projectsDir: '工程目录',
  assetsDir: '素材目录',
  exportsDir: '导出目录',
  cacheDir: '可控缓存目录',
}

const CHINESE_REGEX = /[\u4e00-\u9fff]/
const WHITESPACE_REGEX = /\s/
// 校验 Windows 盘符之后的非法字符（忽略前缀如 "E:\" 或 UNC "\\server\share\"）
const INVALID_WIN_PATH_CHARS = /[*?"<>|\x00-\x1f]/

function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code
  }
  return undefined
}

export function formatStorageFsError(err: unknown): string {
  const code = getErrnoCode(err)
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return '没有写入权限或目录为只读'
    case 'EROFS':
      return '目标文件系统或磁盘为只读'
    case 'ENOENT':
      return '路径不存在或目标盘符未连接'
    case 'ENOTDIR':
      return '路径中存在非文件夹节点'
    case 'ENOSPC':
      return '目标磁盘空间不足'
    case 'ENAMETOOLONG':
      return '路径长度超出操作系统限制'
    case 'EBUSY':
      return '目标路径正被其他程序占用'
    case 'EIO':
    case 'ENODEV':
    case 'UNKNOWN':
      return '目标存储设备不可用或已断开连接'
    default:
      return err instanceof Error ? err.message : String(err)
  }
}

function hasInvalidPathSyntax(absPath: string): boolean {
  if (absPath.includes('\0')) return true
  const parsed = path.parse(absPath)
  const remainder = absPath.slice(parsed.root.length)
  if (INVALID_WIN_PATH_CHARS.test(remainder)) return true
  // Windows 下盘符后不应再出现冒号
  if (process.platform === 'win32' && remainder.includes(':')) return true
  return false
}

export function resolveDefaultDataRoot(env: NodeJS.ProcessEnv = process.env): {
  root: string
  envOverride: string | null
} {
  const rawOverride = env.DOGSC_DATA_DIR?.trim()
  if (rawOverride) {
    return {
      root: path.resolve(rawOverride),
      envOverride: rawOverride,
    }
  }
  return {
    root: DEFAULT_DATA_ROOT,
    envOverride: null,
  }
}

export function defaultStoragePaths(dataRoot: string): StoragePathsConfig {
  const normalizedRoot = path.resolve(dataRoot)
  return {
    dataRoot: normalizedRoot,
    recordingsDir: path.join(normalizedRoot, 'Recordings'),
    projectsDir: path.join(normalizedRoot, 'Projects'),
    assetsDir: path.join(normalizedRoot, 'Assets'),
    exportsDir: path.join(normalizedRoot, 'Exports'),
    cacheDir: path.join(normalizedRoot, 'Cache'),
  }
}

export function getStorageConfigFilePath(dataRoot: string): string {
  return path.join(path.resolve(dataRoot), 'config', 'storage.json')
}

export function defaultUncontrolledSystemWrites(
  env: NodeJS.ProcessEnv = process.env
): UncontrolledSystemWriteInfo[] {
  const appData = env.APPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Roaming')
  return [
    {
      name: 'Electron userData（应用运行态配置与 Chromium 缓存）',
      path: path.join(appData, 'dogsc-win'),
      reason: 'Electron 与 Chromium 运行态数据（窗口状态、GPU 着色器缓存、LocalStorage 等），不受 DogSC 数据目录设置控制。',
    },
    {
      name: '系统临时目录（OS Temp）',
      path: os.tmpdir(),
      reason: '操作系统或外部子进程产生的短暂临时文件，由操作系统自行清理管理。',
    },
  ]
}

async function writeConfigJsonAtomic(filePath: string, payload: unknown): Promise<void> {
  const dir = path.dirname(filePath)
  await fs.mkdir(dir, { recursive: true })
  const serialized = JSON.stringify(payload, null, 2)
  const tempPath = path.join(dir, `.dogsc-storage-tmp-${randomUUID()}.json`)
  let handle: fs.FileHandle | null = null
  let createdTemp = false
  try {
    handle = await fs.open(tempPath, 'wx')
    createdTemp = true
    await handle.writeFile(serialized, 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
    await fs.rename(tempPath, filePath)
    createdTemp = false
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => undefined)
    }
    if (createdTemp) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined)
    }
    throw err
  }
}

/**
 * 在已有或临时创建的目录内写入并立刻删除随机探针文件，检测真实可写性。
 * 若目录原本不存在，仅安全回滚本次探针新建的空目录，绝不触碰任何既有文件。
 */
export async function probeStoragePath(
  key: StoragePathKey,
  label: string,
  dirPath: string
): Promise<StoragePathStatus> {
  const raw = typeof dirPath === 'string' ? dirPath.trim() : ''
  const hasChinese = CHINESE_REGEX.test(raw)
  const hasSpaces = WHITESPACE_REGEX.test(raw)

  if (!raw || !path.isAbsolute(raw)) {
    return {
      key,
      label,
      path: raw,
      exists: false,
      writable: false,
      hasChinese,
      hasSpaces,
      errorCode: 'EINVAL',
      errorMessage: '存储路径必须是绝对路径',
    }
  }

  if (hasInvalidPathSyntax(raw)) {
    return {
      key,
      label,
      path: raw,
      exists: false,
      writable: false,
      hasChinese,
      hasSpaces,
      errorCode: 'EINVAL',
      errorMessage: '存储路径包含操作系统不允许的非法字符',
    }
  }

  const normalizedPath = path.normalize(raw)
  const parsed = path.parse(normalizedPath)
  const rootPath = parsed.root

  // 1. 校验盘符或根目录是否存在/可访问
  try {
    await fs.stat(rootPath)
  } catch (err) {
    return {
      key,
      label,
      path: normalizedPath,
      exists: false,
      writable: false,
      hasChinese,
      hasSpaces,
      errorCode: getErrnoCode(err) ?? 'ENOENT',
      errorMessage: `盘符或根目录不可访问（${rootPath}）：${formatStorageFsError(err)}`,
    }
  }

  // 2. 检测目标目录当前状态
  let existedBefore = false
  try {
    const stat = await fs.stat(normalizedPath)
    if (!stat.isDirectory()) {
      return {
        key,
        label,
        path: normalizedPath,
        exists: true,
        writable: false,
        hasChinese,
        hasSpaces,
        errorCode: 'ENOTDIR',
        errorMessage: '目标路径已存在且不是文件夹',
      }
    }
    existedBefore = true
  } catch (err) {
    const code = getErrnoCode(err)
    if (code !== 'ENOENT') {
      return {
        key,
        label,
        path: normalizedPath,
        exists: false,
        writable: false,
        hasChinese,
        hasSpaces,
        errorCode: code ?? 'EACCES',
        errorMessage: `无法访问目录：${formatStorageFsError(err)}`,
      }
    }
  }

  // 若目录尚不存在，向上寻找最近已存在的祖先目录，记录需要清理的临时层级
  const createdDirs: string[] = []
  if (!existedBefore) {
    let cursor = normalizedPath
    const pending: string[] = []
    while (true) {
      try {
        const st = await fs.stat(cursor)
        if (!st.isDirectory()) {
          return {
            key,
            label,
            path: normalizedPath,
            exists: false,
            writable: false,
            hasChinese,
            hasSpaces,
            errorCode: 'ENOTDIR',
            errorMessage: `上级路径不是文件夹：${cursor}`,
          }
        }
        break
      } catch (err) {
        const code = getErrnoCode(err)
        if (code !== 'ENOENT') {
          return {
            key,
            label,
            path: normalizedPath,
            exists: false,
            writable: false,
            hasChinese,
            hasSpaces,
            errorCode: code ?? 'EACCES',
            errorMessage: `无法访问上级目录（${cursor}）：${formatStorageFsError(err)}`,
          }
        }
        pending.push(cursor)
        const parent = path.dirname(cursor)
        if (parent === cursor) break
        cursor = parent
      }
    }

    // 自上而下逐级创建，精准记录真正新建的目录以便无痕回滚
    pending.reverse()
    try {
      for (const dirToMake of pending) {
        try {
          await fs.mkdir(dirToMake)
          createdDirs.push(dirToMake)
        } catch (mkdirErr) {
          if (getErrnoCode(mkdirErr) !== 'EEXIST') throw mkdirErr
        }
      }
    } catch (err) {
      // 回滚本次新建的空目录
      for (let i = createdDirs.length - 1; i >= 0; i -= 1) {
        await fs.rmdir(createdDirs[i]).catch(() => undefined)
      }
      return {
        key,
        label,
        path: normalizedPath,
        exists: false,
        writable: false,
        hasChinese,
        hasSpaces,
        errorCode: getErrnoCode(err) ?? 'EACCES',
        errorMessage: `无法创建目标目录：${formatStorageFsError(err)}`,
      }
    }
  }

  // 3. 在目标目录内独占创建并立刻删除随机探针文件（绝不覆盖任何现有文件）
  const probeFile = path.join(normalizedPath, `.dogsc-write-probe-${randomUUID()}`)
  let probeHandle: fs.FileHandle | null = null
  let probeCreated = false
  try {
    probeHandle = await fs.open(probeFile, 'wx')
    probeCreated = true
    await probeHandle.writeFile('dogsc-probe', 'utf8')
    await probeHandle.close()
    probeHandle = null
    await fs.unlink(probeFile)
    probeCreated = false

    return {
      key,
      label,
      path: normalizedPath,
      exists: existedBefore,
      writable: true,
      hasChinese,
      hasSpaces,
    }
  } catch (err) {
    return {
      key,
      label,
      path: normalizedPath,
      exists: existedBefore,
      writable: false,
      hasChinese,
      hasSpaces,
      errorCode: getErrnoCode(err) ?? 'EACCES',
      errorMessage: `目录不可写入：${formatStorageFsError(err)}`,
    }
  } finally {
    if (probeHandle) {
      await probeHandle.close().catch(() => undefined)
    }
    if (probeCreated) {
      await fs.unlink(probeFile).catch(() => undefined)
    }
    // 仅使用 rmdir 清理本次探针新建的空目录，安全不删任何非空目录
    for (let i = createdDirs.length - 1; i >= 0; i -= 1) {
      await fs.rmdir(createdDirs[i]).catch(() => undefined)
    }
  }
}

export async function loadStorageConfig(opts?: {
  env?: NodeJS.ProcessEnv
  uncontrolledWrites?: UncontrolledSystemWriteInfo[]
}): Promise<StorageConfigResponse> {
  const env = opts?.env ?? process.env
  const { root: defaultRoot, envOverride } = resolveDefaultDataRoot(env)
  const defaults = defaultStoragePaths(defaultRoot)
  const configFile = getStorageConfigFilePath(defaultRoot)

  const config: StoragePathsConfig = { ...defaults }

  try {
    const rawText = await fs.readFile(configFile, 'utf8')
    const parsed: unknown = JSON.parse(rawText)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      for (const key of STORAGE_PATH_KEYS) {
        const value = record[key]
        if (typeof value === 'string') {
          const trimmed = value.trim()
          if (trimmed && path.isAbsolute(trimmed) && !hasInvalidPathSyntax(trimmed)) {
            config[key] = path.normalize(trimmed)
          }
        }
      }
    }
  } catch {
    // storage.json 不存在或损坏时回退默认配置，保证无损启动
  }

  const statuses: StoragePathStatus[] = []
  for (const key of STORAGE_PATH_KEYS) {
    statuses.push(await probeStoragePath(key, STORAGE_PATH_LABELS[key], config[key]))
  }

  return {
    config,
    configFile,
    statuses,
    uncontrolledWrites: opts?.uncontrolledWrites
      ? [...opts.uncontrolledWrites]
      : defaultUncontrolledSystemWrites(env),
    defaultRoot,
    envOverride,
  }
}

export async function updateStorageConfig(
  patch: StorageUpdateRequest,
  opts?: { env?: NodeJS.ProcessEnv }
): Promise<StorageUpdateResult> {
  const env = opts?.env ?? process.env
  const current = await loadStorageConfig({ env })

  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return {
      ok: false,
      config: current.config,
      statuses: current.statuses,
      error: '存储配置更新参数无效',
    }
  }

  const nextConfig: StoragePathsConfig = { ...current.config }
  const changedKeys: StoragePathKey[] = []

  // 全量预校验：任何一项不合法或不可写即整体拒绝，原配置保持不变
  for (const key of STORAGE_PATH_KEYS) {
    const candidate = patch[key]
    if (candidate === undefined) continue

    const label = STORAGE_PATH_LABELS[key]
    if (typeof candidate !== 'string' || !candidate.trim()) {
      return {
        ok: false,
        config: current.config,
        statuses: current.statuses,
        error: `${label}路径不能为空，已保留原配置`,
      }
    }

    const trimmed = candidate.trim()
    if (!path.isAbsolute(trimmed)) {
      return {
        ok: false,
        config: current.config,
        statuses: current.statuses,
        error: `${label}必须是绝对路径（当前值：${trimmed}），已保留原配置`,
      }
    }

    const probe = await probeStoragePath(key, label, trimmed)
    if (!probe.writable) {
      return {
        ok: false,
        config: current.config,
        statuses: current.statuses,
        error: `${label}不可写入（${probe.path}）：${probe.errorMessage ?? probe.errorCode ?? '未知错误'}，已保留原配置`,
      }
    }

    nextConfig[key] = probe.path
    changedKeys.push(key)
  }

  // 所有待改路径均通过可写校验，确保目录就绪并原子落盘 storage.json
  try {
    for (const key of changedKeys) {
      await fs.mkdir(nextConfig[key], { recursive: true })
    }
    await writeConfigJsonAtomic(current.configFile, {
      version: 1,
      updatedAt: new Date().toISOString(),
      ...nextConfig,
    })
  } catch (err) {
    return {
      ok: false,
      config: current.config,
      statuses: current.statuses,
      error: `写入存储配置文件失败（${current.configFile}）：${formatStorageFsError(err)}，已保留原配置`,
    }
  }

  const statuses = await Promise.all(
    STORAGE_PATH_KEYS.map((key) => probeStoragePath(key, STORAGE_PATH_LABELS[key], nextConfig[key]))
  )

  return {
    ok: true,
    config: nextConfig,
    statuses,
  }
}
