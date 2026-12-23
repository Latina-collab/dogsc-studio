/**
 * DogSC Windows — 素材库（G3）、跨工程收藏（G4）与真实 FFmpeg 音频峰值波形提取（D4）。
 *
 * 持久化路径：
 *   - 素材库：`<dataRoot>/config/asset-library.json`
 *   - 跨工程收藏：`<dataRoot>/config/favorites.json`（受 G7 清理白名单严格保护）
 *   - 波形缓存：`<cacheDir>/waveforms/<hash>.json`（属可安全清理的 DogSC 缓存）
 */
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { loadStorageConfig } from './storageConfig'

export type LibraryAssetKind = 'video' | 'image' | 'audio'

export interface LibraryAssetItem {
  id: string
  kind: LibraryAssetKind
  name: string
  sourcePath: string
  category: string
  tags: string[]
  duration: number
  width: number
  height: number
  fps: number
  size: number
  hasAudio: boolean
  addedAt: string
  /** 运行时检测：源文件是否缺失 */
  missing?: boolean
}

export interface FavoriteAssetEntry {
  id: string
  kind: LibraryAssetKind | 'preset'
  name: string
  sourcePath: string
  note?: string
  createdAt: string
  missing?: boolean
}

export interface WaveformPeaksResult {
  ok: boolean
  hasAudio: boolean
  duration: number
  bucketCount: number
  peaks: number[]
  cached: boolean
  error?: string
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(tmp, filePath)
}

async function readJsonSafe<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

async function fileExists(p: string): Promise<boolean> {
  if (!p) return false
  try {
    const st = await fs.stat(p)
    return st.isFile()
  } catch {
    return false
  }
}

function inferKindFromPath(filePath: string): LibraryAssetKind {
  const ext = path.extname(filePath).toLowerCase()
  if (['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'].includes(ext)) return 'image'
  if (['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus'].includes(ext)) return 'audio'
  return 'video'
}

// ---------------------------------------------------------------- G3 素材库

async function libraryFilePath(): Promise<string> {
  const { config: cfg } = await loadStorageConfig()
  return path.join(cfg.dataRoot, 'config', 'asset-library.json')
}

export async function listLibraryAssets(): Promise<LibraryAssetItem[]> {
  const file = await libraryFilePath()
  const items = await readJsonSafe<LibraryAssetItem[]>(file, [])
  const out: LibraryAssetItem[] = []
  for (const item of items) {
    if (!item || typeof item.sourcePath !== 'string') continue
    const ok = await fileExists(item.sourcePath)
    out.push({ ...item, missing: !ok })
  }
  return out
}

export async function addLibraryAsset(input: {
  sourcePath: string
  name?: string
  kind?: LibraryAssetKind
  category?: string
  tags?: string[]
  duration?: number
  width?: number
  height?: number
  fps?: number
  size?: number
  hasAudio?: boolean
}): Promise<{ ok: boolean; item?: LibraryAssetItem; items?: LibraryAssetItem[]; error?: string }> {
  try {
    if (!input.sourcePath || !path.isAbsolute(input.sourcePath)) {
      return { ok: false, error: '素材路径必须是本地绝对路径' }
    }
    const st = await fs.stat(input.sourcePath).catch(() => null)
    if (!st || !st.isFile()) {
      return { ok: false, error: `素材文件不存在：${input.sourcePath}` }
    }
    const file = await libraryFilePath()
    const current = await readJsonSafe<LibraryAssetItem[]>(file, [])
    const normalizedPath = path.resolve(input.sourcePath)
    const existing = current.find(
      x => path.resolve(x.sourcePath).toLowerCase() === normalizedPath.toLowerCase()
    )
    if (existing) {
      const updated: LibraryAssetItem = {
        ...existing,
        name: input.name?.trim() || existing.name,
        category: input.category?.trim() || existing.category,
        tags: input.tags ?? existing.tags,
        size: input.size ?? st.size,
        missing: false,
      }
      const next = current.map(x => (x.id === existing.id ? updated : x))
      await atomicWriteJson(file, next)
      return { ok: true, item: updated, items: await listLibraryAssets() }
    }

    const kind = input.kind ?? inferKindFromPath(normalizedPath)
    const item: LibraryAssetItem = {
      id: `lib_${crypto.randomUUID().slice(0, 12)}`,
      kind,
      name: input.name?.trim() || path.basename(normalizedPath),
      sourcePath: normalizedPath,
      category:
        input.category?.trim() ||
        (kind === 'video' ? '视频素材' : kind === 'audio' ? '音频与配乐' : '图片与贴图'),
      tags: Array.isArray(input.tags) ? input.tags : [],
      duration: Number.isFinite(input.duration) ? Math.max(0, input.duration!) : 0,
      width: Number.isFinite(input.width) ? Math.max(0, input.width!) : 0,
      height: Number.isFinite(input.height) ? Math.max(0, input.height!) : 0,
      fps: Number.isFinite(input.fps) ? Math.max(0, input.fps!) : 0,
      size: Number.isFinite(input.size) && input.size! > 0 ? input.size! : st.size,
      hasAudio: Boolean(input.hasAudio ?? (kind === 'audio' || kind === 'video')),
      addedAt: new Date().toISOString(),
      missing: false,
    }
    const next = [item, ...current]
    await atomicWriteJson(file, next)
    return { ok: true, item, items: await listLibraryAssets() }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 从素材库移出记录，严格不删除磁盘上的原文件。 */
export async function removeLibraryAsset(id: string): Promise<{ ok: boolean; items: LibraryAssetItem[] }> {
  const file = await libraryFilePath()
  const current = await readJsonSafe<LibraryAssetItem[]>(file, [])
  const next = current.filter(x => x.id !== id)
  await atomicWriteJson(file, next)
  return { ok: true, items: await listLibraryAssets() }
}

// ---------------------------------------------------------------- G4 跨工程常用素材收藏

async function favoritesFilePath(): Promise<string> {
  const { config: cfg } = await loadStorageConfig()
  return path.join(cfg.dataRoot, 'config', 'favorites.json')
}

export async function listFavorites(): Promise<FavoriteAssetEntry[]> {
  const file = await favoritesFilePath()
  const items = await readJsonSafe<FavoriteAssetEntry[]>(file, [])
  const out: FavoriteAssetEntry[] = []
  for (const item of items) {
    if (!item || typeof item.sourcePath !== 'string') continue
    const ok = item.kind === 'preset' ? true : await fileExists(item.sourcePath)
    out.push({ ...item, missing: !ok })
  }
  return out
}

export async function toggleFavoriteAsset(input: {
  sourcePath: string
  name: string
  kind?: LibraryAssetKind | 'preset'
  note?: string
}): Promise<{ ok: boolean; favorited: boolean; favorites: FavoriteAssetEntry[] }> {
  const file = await favoritesFilePath()
  const current = await readJsonSafe<FavoriteAssetEntry[]>(file, [])
  const key = input.kind === 'preset' ? input.sourcePath : path.resolve(input.sourcePath).toLowerCase()
  const idx = current.findIndex(x =>
    (x.kind === 'preset' ? x.sourcePath : path.resolve(x.sourcePath).toLowerCase()) === key
  )
  let favorited = false
  let next: FavoriteAssetEntry[]
  if (idx >= 0) {
    next = current.filter((_, i) => i !== idx)
    favorited = false
  } else {
    const entry: FavoriteAssetEntry = {
      id: `fav_${crypto.randomUUID().slice(0, 12)}`,
      kind: input.kind ?? inferKindFromPath(input.sourcePath),
      name: input.name.trim() || path.basename(input.sourcePath),
      sourcePath: input.kind === 'preset' ? input.sourcePath : path.resolve(input.sourcePath),
      note: input.note,
      createdAt: new Date().toISOString(),
    }
    next = [entry, ...current]
    favorited = true
  }
  await atomicWriteJson(file, next)
  return { ok: true, favorited, favorites: await listFavorites() }
}

// ---------------------------------------------------------------- D4 真实 FFmpeg 音频峰值波形提取

export async function extractAudioWaveformPeaks(
  ffmpegBin: string,
  filePath: string,
  bucketCount = 240
): Promise<WaveformPeaksResult> {
  const buckets = Math.max(16, Math.min(2000, Math.round(bucketCount)))
  try {
    if (!filePath || !path.isAbsolute(filePath)) {
      return { ok: false, hasAudio: false, duration: 0, bucketCount: buckets, peaks: [], cached: false, error: '路径无效' }
    }
    const st = await fs.stat(filePath).catch(() => null)
    if (!st || !st.isFile()) {
      return { ok: false, hasAudio: false, duration: 0, bucketCount: buckets, peaks: [], cached: false, error: '文件不存在' }
    }

    // 命中 <cacheDir>/waveforms/ 缓存（以路径 + 文件大小 + 修改时间 + 桶数为指纹）
    const { config: cfg } = await loadStorageConfig()
    const cacheDir = path.join(cfg.cacheDir, 'waveforms')
    await fs.mkdir(cacheDir, { recursive: true })
    const hash = crypto
      .createHash('sha1')
      .update(`${path.resolve(filePath)}|${st.size}|${st.mtimeMs}|${buckets}`)
      .digest('hex')
    const cacheFile = path.join(cacheDir, `wf_${hash}.json`)
    const cachedData = await readJsonSafe<WaveformPeaksResult | null>(cacheFile, null)
    if (cachedData && cachedData.ok && Array.isArray(cachedData.peaks) && cachedData.peaks.length === buckets) {
      return { ...cachedData, cached: true }
    }

    // 用 FFmpeg 解码单声道 2000Hz f32le 原始 PCM 流，真实按时间分桶取绝对峰值
    const sampleRate = 2000
    const { pcm, stderr, code } = await new Promise<{ pcm: Buffer; stderr: string; code: number }>((resolve, reject) => {
      const proc = spawn(
        ffmpegBin,
        [
          '-hide_banner',
          '-nostdin',
          '-i',
          filePath,
          '-vn',
          '-ac',
          '1',
          '-ar',
          String(sampleRate),
          '-f',
          'f32le',
          'pipe:1',
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      )
      const chunks: Buffer[] = []
      let errText = ''
      proc.stdout.on('data', (c: Buffer) => chunks.push(c))
      proc.stderr.on('data', (c: Buffer) => { errText += c.toString('utf8') })
      proc.on('error', reject)
      proc.on('close', exitCode => {
        resolve({ pcm: Buffer.concat(chunks), stderr: errText, code: exitCode ?? -1 })
      })
    })

    const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
    const duration = durMatch
      ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
      : 0

    if (code !== 0 || pcm.length < 4) {
      const noAudio = /does not contain any stream|Output file does not contain any stream/i.test(stderr)
      const res: WaveformPeaksResult = {
        ok: true,
        hasAudio: false,
        duration,
        bucketCount: buckets,
        peaks: new Array(buckets).fill(0),
        cached: false,
        error: noAudio ? undefined : stderr.slice(-300),
      }
      await atomicWriteJson(cacheFile, res).catch(() => undefined)
      return res
    }

    const totalSamples = Math.floor(pcm.length / 4)
    const rawPeaks = new Float64Array(buckets)
    let globalMax = 0
    for (let b = 0; b < buckets; b += 1) {
      const s0 = Math.floor((b * totalSamples) / buckets)
      const s1 = Math.max(s0 + 1, Math.floor(((b + 1) * totalSamples) / buckets))
      let peak = 0
      for (let i = s0; i < s1 && i < totalSamples; i += 1) {
        const v = Math.abs(pcm.readFloatLE(i * 4))
        if (Number.isFinite(v) && v > peak) peak = v
      }
      rawPeaks[b] = peak
      if (peak > globalMax) globalMax = peak
    }

    // 保留真实动态范围（若信号极弱不人为放大噪底，超过 0.01 时按 max(1, globalMax) 温和保护防超 1）
    const denom = globalMax > 1 ? globalMax : 1
    const peaks = Array.from(rawPeaks, v => Number(Math.min(1, v / denom).toFixed(4)))
    const actualDuration = duration > 0 ? duration : totalSamples / sampleRate

    const result: WaveformPeaksResult = {
      ok: true,
      hasAudio: true,
      duration: Number(actualDuration.toFixed(4)),
      bucketCount: buckets,
      peaks,
      cached: false,
    }
    await atomicWriteJson(cacheFile, result).catch(() => undefined)
    return result
  } catch (err) {
    return {
      ok: false,
      hasAudio: false,
      duration: 0,
      bucketCount: buckets,
      peaks: [],
      cached: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
