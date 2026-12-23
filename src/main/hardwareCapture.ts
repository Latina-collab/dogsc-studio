/**
 * DogSC Windows — 硬件编码器探测（A10/H1）、4K60 帧率实测统计（A9）、
 * 区域/硬件采集管线（A1/A9/A10）与分块落盘崩溃恢复（A11）。
 */
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type {
  CapturedFrameStats,
  CaptureRegionRect,
  HardwareEncoderInfo,
  HardwareEncoderProbeResult,
  NativeInteractiveStartOptions,
  NativeInteractiveStartResult,
  NativeInteractiveStopResult,
  RecoverableRecordingSummary,
  RecordingChunkJournal,
  RecordingFinalizeResult,
  RecordingMarkerItem,
  RecordingTrackFinalizeOutcome,
  RecordingTrackRole,
  RegionCropRect,
} from '../capture-types'
import type { StoragePathsConfig } from '../project-types'
import { writeJsonAtomic } from './projectStore'
import { collectUserReferencedPaths } from './storageManager'

let cachedProbe: HardwareEncoderProbeResult | null = null

function runCmd(
  bin: string,
  args: string[],
  timeoutMs = 15000
): Promise<{ code: number; stderr: string; stdout: string }> {
  return new Promise(resolve => {
    const proc = spawn(bin, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    let finished = false
    const done = (code: number) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    }
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL') } catch { /* ignore */ }
      done(-1)
    }, timeoutMs)
    proc.stdout?.on('data', (d: Buffer) => { stdout += d.toString() })
    proc.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString()
      if (stderr.length > 131072) stderr = stderr.slice(-131072)
    })
    proc.on('close', code => done(code ?? -1))
    proc.on('error', err => {
      stderr += err.message
      done(-1)
    })
  })
}

/**
 * R07：带活动心跳看门狗的 FFmpeg 执行器。
 * 只要子进程持续输出进度/日志即自动续期，避免长录制因固定 60s/120s 总超时被误杀丢轨。
 */
function runCmdWithActivityTimeout(
  bin: string,
  args: string[],
  inactivityTimeoutMs = 60000
): Promise<{ code: number; stderr: string; stdout: string; timedOut: boolean }> {
  return new Promise(resolve => {
    const proc = spawn(bin, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    let finished = false
    let timedOut = false
    let timer: NodeJS.Timeout | null = null

    const done = (code: number) => {
      if (finished) return
      finished = true
      if (timer) clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut })
    }
    const resetWatchdog = () => {
      if (finished) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timedOut = true
        try { proc.kill('SIGKILL') } catch { /* ignore */ }
        stderr += `\n[DogSC] FFmpeg 超过 ${Math.round(inactivityTimeoutMs / 1000)}s 无进展，已终止防止卡死`
        done(-1)
      }, inactivityTimeoutMs)
    }

    resetWatchdog()
    proc.stdout?.on('data', (d: Buffer) => {
      resetWatchdog()
      stdout += d.toString()
    })
    proc.stderr?.on('data', (d: Buffer) => {
      resetWatchdog()
      stderr += d.toString()
      if (stderr.length > 131072) stderr = stderr.slice(-131072)
    })
    proc.on('close', code => done(code ?? -1))
    proc.on('error', err => {
      stderr += err.message
      done(-1)
    })
  })
}

async function probeMediaBasic(
  ffmpegBin: string,
  filePath: string
): Promise<{ exists: boolean; size: number; width: number; height: number; duration: number; hasVideo: boolean; hasAudio: boolean }> {
  const st = await fs.stat(filePath).catch(() => null)
  if (!st || st.size === 0) {
    return { exists: false, size: 0, width: 0, height: 0, duration: 0, hasVideo: false, hasAudio: false }
  }
  const r = await runCmd(ffmpegBin, ['-hide_banner', '-nostdin', '-i', filePath], 15000)
  const text = r.stderr
  const vm = text.match(/Video:.*?(\d{2,5})x(\d{2,5})(?:\s|,)/)
  const dm = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  const duration = dm ? Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3]) : 0
  return {
    exists: true,
    size: st.size,
    width: vm ? Number(vm[1]) : 0,
    height: vm ? Number(vm[2]) : 0,
    duration,
    hasVideo: Boolean(vm),
    hasAudio: /Audio:\s*\w+/.test(text),
  }
}

/** R03：从持久化元数据与实际源视频尺寸推导并严格校验区域裁切矩形，绝不允许缺参或越界放行整屏。 */
export function resolveAndValidateRegionCrop(
  journal: RecordingChunkJournal,
  explicitCrop: RegionCropRect | null | undefined,
  actualWidth: number,
  actualHeight: number
): { ok: true; crop: RegionCropRect | null; preCroppedVerified?: boolean } | { ok: false; error: string } {
  if (!(actualWidth >= 2 && actualHeight >= 2)) {
    return { ok: false, error: '无法读取已录视频分辨率，拒绝按未校验整屏交付' }
  }

  const validateRect = (raw: RegionCropRect): { ok: true; crop: RegionCropRect } | { ok: false; error: string } => {
    const x = Math.round(raw.x)
    const y = Math.round(raw.y)
    const width = Math.round(raw.width)
    const height = Math.round(raw.height)
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < 2 ||
      height < 2 ||
      x < 0 ||
      y < 0
    ) {
      return { ok: false, error: `区域裁切参数无效：${JSON.stringify(raw)}` }
    }
    if (x + width > actualWidth || y + height > actualHeight) {
      return {
        ok: false,
        error: `区域裁切矩形 (${x},${y},${width}x${height}) 超出源画面尺寸 (${actualWidth}x${actualHeight})，已阻止输出整屏画面`,
      }
    }
    const evenW = Math.max(2, width - (width % 2))
    const evenH = Math.max(2, height - (height % 2))
    return { ok: true, crop: { x, y, width: evenW, height: evenH } }
  }

  if (journal.mode !== 'region') {
    if (!explicitCrop) return { ok: true, crop: null }
    return validateRect(explicitCrop)
  }

  // 区域模式：若写盘前已前置裁切，必须校验实际视频尺寸确已匹配目标选区（容差 2px 偶像素对齐）
  if (journal.preCropped) {
    const expected = explicitCrop ?? journal.resolvedRegionCrop ?? (journal.region
      ? { x: 0, y: 0, width: journal.region.physicalWidth, height: journal.region.physicalHeight }
      : null)
    if (
      expected &&
      Math.abs(actualWidth - expected.width) <= 2 &&
      Math.abs(actualHeight - expected.height) <= 2
    ) {
      return { ok: true, crop: null, preCroppedVerified: true }
    }
    // 若实际尺寸超出预期，继续走严格裁切校验（防止前置裁切未生效却漏整屏）
  }

  let candidate: RegionCropRect | null = explicitCrop ?? journal.resolvedRegionCrop ?? null
  if (!candidate && journal.region) {
    const reg = journal.region
    const db = reg.displayBounds
    const scale = reg.scaleFactor > 0 ? reg.scaleFactor : 1
    const baseW = journal.captureFrameSize?.width || (db?.width ? Math.round(db.width * scale) : 0)
    const baseH = journal.captureFrameSize?.height || (db?.height ? Math.round(db.height * scale) : 0)
    if (baseW >= 2 && baseH >= 2 && db && db.width > 0 && db.height > 0) {
      const rx = ((reg.x - db.x) * scale) / baseW
      const ry = ((reg.y - db.y) * scale) / baseH
      const rw = (reg.width * scale) / baseW
      const rh = (reg.height * scale) / baseH
      candidate = {
        x: Math.round(rx * actualWidth),
        y: Math.round(ry * actualHeight),
        width: Math.round(rw * actualWidth),
        height: Math.round(rh * actualHeight),
      }
    } else if (reg.physicalWidth >= 2 && reg.physicalHeight >= 2) {
      candidate = {
        x: Math.round(reg.physicalX),
        y: Math.round(reg.physicalY),
        width: Math.round(reg.physicalWidth),
        height: Math.round(reg.physicalHeight),
      }
    }
  }

  if (!candidate) {
    return {
      ok: false,
      error: '区域录制缺少持久化的裁切矩形元数据，为防止暴露选区外画面已阻止整屏交付，请保留恢复会话检查参数',
    }
  }
  return validateRect(candidate)
}

/** A10 / H1：逐一实测本机可用硬件与软件视频编码器（真实执行 1 帧编码，不轻信 -encoders 文本列表）。 */
export async function probeHardwareEncoders(
  ffmpegBin: string,
  opts?: { forceRefresh?: boolean; simulateFailure?: boolean }
): Promise<HardwareEncoderProbeResult> {
  if (cachedProbe && !opts?.forceRefresh && !opts?.simulateFailure) {
    return cachedProbe
  }
  const candidates: { id: HardwareEncoderInfo['id']; label: string; codec: 'h264' | 'hevc'; hardware: boolean }[] = [
    { id: 'h264_nvenc', label: 'NVIDIA NVENC H.264', codec: 'h264', hardware: true },
    { id: 'hevc_nvenc', label: 'NVIDIA NVENC HEVC', codec: 'hevc', hardware: true },
    { id: 'h264_qsv', label: 'Intel QSV H.264', codec: 'h264', hardware: true },
    { id: 'hevc_qsv', label: 'Intel QSV HEVC', codec: 'hevc', hardware: true },
    { id: 'h264_amf', label: 'AMD AMF H.264', codec: 'h264', hardware: true },
    { id: 'hevc_amf', label: 'AMD AMF HEVC', codec: 'hevc', hardware: true },
    { id: 'libx264', label: 'CPU 软件编码 H.264 (libx264)', codec: 'h264', hardware: false },
    { id: 'libx265', label: 'CPU 软件编码 HEVC (libx265)', codec: 'hevc', hardware: false },
  ]

  const results: HardwareEncoderInfo[] = []
  for (const c of candidates) {
    if (opts?.simulateFailure && c.hardware) {
      results.push({
        ...c,
        available: false,
        testedMs: 0,
        error: '已模拟硬件编码器不可用，自动回退软件编码',
      })
      continue
    }
    const t0 = Date.now()
    const r = await runCmd(
      ffmpegBin,
      [
        '-hide_banner', '-nostdin', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'color=c=black:s=256x144:r=30:d=0.1',
        '-frames:v', '2',
        '-c:v', c.id,
        '-pix_fmt', 'yuv420p',
        '-f', 'null', '-',
      ],
      8000
    )
    results.push({
      ...c,
      available: r.code === 0,
      testedMs: Date.now() - t0,
      error: r.code === 0 ? undefined : (r.stderr.trim().split(/\r?\n/).slice(-1)[0] || `exit ${r.code}`),
    })
  }

  const recH264 = results.find(e => e.codec === 'h264' && e.hardware && e.available)?.id ?? 'libx264'
  const recHevc = results.find(e => e.codec === 'hevc' && e.hardware && e.available)?.id ?? 'libx265'
  const res: HardwareEncoderProbeResult = {
    encoders: results,
    recommendedH264: recH264,
    recommendedHevc: recHevc,
    probedAt: Date.now(),
  }
  if (!opts?.simulateFailure) cachedProbe = res
  return res
}

/**
 * A9：分析已采集视频的真实帧时间戳、实际帧率、重复帧与丢帧统计。
 * 使用 `showinfo`（真实 PTS）+ `mpdecimate` / 相邻帧间隔分析，拒绝靠插帧或改标称值过关。
 */
export async function analyzeCapturedFrameStats(
  ffmpegBin: string,
  videoPath: string,
  targetFps = 60
): Promise<CapturedFrameStats> {
  // Stream showinfo. Retain only a short sample, never the entire recording log.
  const child = spawn(ffmpegBin, ['-hide_banner', '-nostdin', '-nostats', '-i', videoPath,
    '-an', '-vf', 'showinfo', '-f', 'null', '-'], { windowsHide: true })
  let width = 0, height = 0, frameCount = 0, duplicateFrames = 0, droppedFrames = 0
  let maxGap = 0, first = 0, previous = 0, checksum = ''
  const ptsSamples: number[] = []
  const interval = 1 / Math.max(1, targetFps)
  const watchdog = setTimeout(() => child.kill(), 45000)
  const lines = createInterface({ input: child.stderr })
  lines.on('line', line => {
    watchdog.refresh()
    if (!width) {
      const size = /Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(line)
      if (size) { width = Number(size[1]); height = Number(size[2]) }
    }
    const pts = /\bpts_time:\s*([-\d.e+]+)/i.exec(line)
    if (!pts || !line.includes('showinfo')) return
    const t = Number(pts[1])
    if (!Number.isFinite(t)) return
    const cs = /\bchecksum:([0-9a-f]+)/i.exec(line)?.[1] ?? ''
    if (!frameCount) first = t
    else {
      const gap = t - previous
      maxGap = Math.max(maxGap, gap)
      if (gap > 1.65 * interval) droppedFrames += Math.round(gap / interval) - 1
      if (cs && cs === checksum) duplicateFrames++
    }
    if (ptsSamples.length < 120) ptsSamples.push(t)
    previous = t
    checksum = cs
    frameCount++
  })
  const ok = await new Promise<boolean>(resolve => {
    child.once('error', () => resolve(false))
    child.once('close', code => resolve(code === 0))
  })
  clearTimeout(watchdog)
  lines.close()
  if (!ok || !frameCount) throw new Error('录制视频解码检查未完成，已保留原始分段')
  const duration = Math.max(0.001, previous - first + interval)
  return {
    width, height, frameCount, duplicateFrames, droppedFrames, ptsSamples,
    durationSeconds: Number(duration.toFixed(3)), actualFps: Number((frameCount / duration).toFixed(2)),
    maxFrameGapMs: Number((maxGap * 1000).toFixed(2)),
  }
}

/**
 * A9 / A10：通过 FFmpeg 原生硬件采集（ddagrab / gdigrab / 合成高帧率测试源）+ GPU 硬件编码（含软件回退）。
 * 支持 draw_mouse=0 彻底防双光标（B1）。
 */
export async function runNativeHardwareCapture(
  ffmpegBin: string,
  opts: {
    outputPath: string
    durationSeconds: number
    fps: 30 | 60
    region?: CaptureRegionRect | null
    /** 'ddagrab' | 'gdigrab' | 'synthetic4k60'（用于无 4K 物理屏时的 3840x2160 60fps 管线压力验证） */
    sourceMode: 'ddagrab' | 'gdigrab' | 'synthetic4k60'
    preferHardware?: boolean
    simulateHardwareFailure?: boolean
  }
): Promise<{
  ok: boolean
  outputPath: string
  encoderUsed: string
  fallbackNotice?: string
  stats?: CapturedFrameStats
  elapsedMs: number
  stderr?: string
}> {
  const t0 = Date.now()
  const probe = await probeHardwareEncoders(ffmpegBin, {
    simulateFailure: opts.simulateHardwareFailure,
  })
  const preferHw = opts.preferHardware !== false
  let chosenEncoder = preferHw ? probe.recommendedH264 : 'libx264'
  let fallbackNotice: string | undefined

  if (preferHw && chosenEncoder === 'libx264') {
    fallbackNotice = opts.simulateHardwareFailure
      ? '硬件编码器不可用（模拟故障），已明确回退至 CPU 软件编码 (libx264)'
      : '未检测到可用 GPU 硬件编码器，已自动回退至 CPU 软件编码 (libx264)'
  }

  await fs.mkdir(path.dirname(opts.outputPath), { recursive: true })

  const buildInputArgs = (): string[] => {
    if (opts.sourceMode === 'synthetic4k60') {
      // 动态计数 4K 60fps 测试画面（每一帧内容唯一，绝无重复帧）
      return [
        '-f', 'lavfi',
        '-i', `testsrc2=size=3840x2160:rate=${opts.fps}:duration=${opts.durationSeconds}`,
      ]
    }
    if (opts.sourceMode === 'ddagrab') {
      const r = opts.region
      const filter = r
        ? `ddagrab=framerate=${opts.fps}:draw_mouse=0:offset_x=${r.physicalX}:offset_y=${r.physicalY}:video_size=${r.physicalWidth}x${r.physicalHeight},hwdownload,format=bgra`
        : `ddagrab=framerate=${opts.fps}:draw_mouse=0,hwdownload,format=bgra`
      return ['-f', 'lavfi', '-i', filter, '-t', String(opts.durationSeconds)]
    }
    const gdiArgs = ['-f', 'gdigrab', '-framerate', String(opts.fps), '-draw_mouse', '0']
    if (opts.region) {
      gdiArgs.push(
        '-offset_x', String(opts.region.physicalX),
        '-offset_y', String(opts.region.physicalY),
        '-video_size', `${opts.region.physicalWidth}x${opts.region.physicalHeight}`
      )
    }
    gdiArgs.push('-i', 'desktop', '-t', String(opts.durationSeconds))
    return gdiArgs
  }

  const buildEncodeArgs = (encoder: string): string[] => {
    const common = ['-y', '-nostdin', '-hide_banner', ...buildInputArgs()]
    if (encoder === 'h264_nvenc') {
      return [...common, '-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', opts.outputPath]
    }
    if (encoder === 'h264_qsv' || encoder === 'h264_amf') {
      return [...common, '-c:v', encoder, '-pix_fmt', 'yuv420p', '-movflags', '+faststart', opts.outputPath]
    }
    return [...common, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', opts.outputPath]
  }

  let res = await runCmd(ffmpegBin, buildEncodeArgs(chosenEncoder), Math.max(30000, opts.durationSeconds * 15000))
  if (res.code !== 0 && chosenEncoder !== 'libx264') {
    const hwErr = res.stderr.trim().split(/\r?\n/).slice(-1)[0] || `code ${res.code}`
    fallbackNotice = `硬件编码器 ${chosenEncoder} 初始化或编码失败（${hwErr}），已自动回退至软件编码 libx264`
    chosenEncoder = 'libx264'
    res = await runCmd(ffmpegBin, buildEncodeArgs('libx264'), Math.max(30000, opts.durationSeconds * 15000))
  }

  if (res.code !== 0) {
    return {
      ok: false,
      outputPath: opts.outputPath,
      encoderUsed: chosenEncoder,
      fallbackNotice,
      elapsedMs: Date.now() - t0,
      stderr: res.stderr.slice(-1500),
    }
  }

  const stats = await analyzeCapturedFrameStats(ffmpegBin, opts.outputPath, opts.fps)
  return {
    ok: true,
    outputPath: opts.outputPath,
    encoderUsed: chosenEncoder,
    fallbackNotice,
    stats,
    elapsedMs: Date.now() - t0,
  }
}

// ---------------------------------------------------------------- A11 长录制分块持久化与恢复管理器

export class RecordingChunkManager {
  private sessions = new Map<string, RecordingChunkJournal>()
  private writeChains = new Map<string, Promise<void>>()

  getRecoveryRoot(config: StoragePathsConfig): string {
    return path.join(config.dataRoot, 'Recovery')
  }

  private enqueue(sessionId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.writeChains.get(sessionId) ?? Promise.resolve()
    const next = prev.then(task, task)
    this.writeChains.set(sessionId, next)
    return next
  }

  async beginSession(
    config: StoragePathsConfig,
    opts: {
      mode: RecordingChunkJournal['mode']
      fps: number
      encoder: string
      region?: CaptureRegionRect | null
      captureFrameSize?: { width: number; height: number } | null
      resolvedRegionCrop?: RegionCropRect | null
      preCropped?: boolean
    }
  ): Promise<RecordingChunkJournal> {
    const sessionId = `rec_${Date.now()}_${randomUUID().slice(0, 8)}`
    const sessionDir = path.join(this.getRecoveryRoot(config), sessionId)
    await fs.mkdir(sessionDir, { recursive: true })
    const now = new Date().toISOString()
    const journal: RecordingChunkJournal = {
      version: 1,
      sessionId,
      sessionDir,
      startedAt: now,
      updatedAt: now,
      state: 'recording',
      mode: opts.mode,
      fps: opts.fps,
      encoder: opts.encoder,
      region: opts.region ?? null,
      captureFrameSize: opts.captureFrameSize ?? null,
      resolvedRegionCrop: opts.resolvedRegionCrop ?? null,
      preCropped: Boolean(opts.preCropped),
      pausedMs: 0,
      activeDurationSec: 0,
      tracks: {
        screen: { chunkFiles: [], totalBytes: 0 },
        camera: { chunkFiles: [], totalBytes: 0 },
        systemAudio: { chunkFiles: [], totalBytes: 0 },
        micAudio: { chunkFiles: [], totalBytes: 0 },
      },
      markers: [],
      memorySamplesMb: [],
    }
    this.sessions.set(sessionId, journal)
    await writeJsonAtomic(path.join(sessionDir, 'journal.json'), journal)
    return journal
  }

  /**
   * 串行写入分块并监控内存与磁盘剩余空间（A11）。
   * 支持通过 `minFreeBytes` 或 `simulateDiskFull` / `simulateDriveLost` 注入异常场景，
   * 异常时停止后续写入并保留之前所有已完成落盘的分块及明确恢复边界说明！
   */
  async appendChunk(
    sessionId: string,
    track: RecordingTrackRole,
    data: Uint8Array,
    opts?: {
      activeDurationSec?: number
      minFreeBytes?: number
      simulateDiskFull?: boolean
      simulateDriveLost?: boolean
    }
  ): Promise<{ ok: boolean; chunkCount: number; totalBytes: number; error?: string; recoveryBoundaryNote?: string }> {
    const journal = this.sessions.get(sessionId)
    if (!journal) {
      return { ok: false, chunkCount: 0, totalBytes: 0, error: '录制分块会话不存在' }
    }
    let result: { ok: boolean; chunkCount: number; totalBytes: number; error?: string; recoveryBoundaryNote?: string } = {
      ok: true,
      chunkCount: 0,
      totalBytes: 0,
    }

    await this.enqueue(sessionId, async () => {
      try {
        if (opts?.simulateDriveLost) {
          throw Object.assign(new Error('目标存储盘符不可用（模拟断盘）'), { code: 'ENOENT' })
        }
        const statFs = await fs.statfs(journal.sessionDir).catch(() => null)
        const freeBytes = statFs ? Number(statFs.bsize) * Number(statFs.bavail) : Number.MAX_SAFE_INTEGER
        const minFree = opts?.minFreeBytes ?? 100 * 1024 * 1024 // 默认保留 100MB 安全线
        if (opts?.simulateDiskFull || freeBytes < minFree) {
          journal.state = 'disk_full'
          journal.lastError = '目标磁盘可用空间低于安全阈值，已自动停止写入以保护已有录制'
          journal.recoveryBoundaryNote = `已安全落盘至 ${journal.activeDurationSec.toFixed(2)}s（主轨 ${journal.tracks.screen.chunkFiles.length} 块），后续帧因空间不足未写入`
          journal.updatedAt = new Date().toISOString()
          await writeJsonAtomic(path.join(journal.sessionDir, 'journal.json'), journal).catch(() => undefined)
          result = {
            ok: false,
            chunkCount: journal.tracks[track].chunkFiles.length,
            totalBytes: journal.tracks[track].totalBytes,
            error: journal.lastError,
            recoveryBoundaryNote: journal.recoveryBoundaryNote,
          }
          return
        }

        const trackState = journal.tracks[track]
        const idx = trackState.chunkFiles.length + 1
        const fileName = `${track}_${String(idx).padStart(5, '0')}.chunk`
        const target = path.join(journal.sessionDir, fileName)
        const tmp = path.join(journal.sessionDir, `.${fileName}.tmp`)
        const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
        await fs.writeFile(tmp, buf)
        await fs.rename(tmp, target)

        trackState.chunkFiles.push(fileName)
        trackState.totalBytes += buf.byteLength
        if (opts?.activeDurationSec !== undefined) {
          journal.activeDurationSec = opts.activeDurationSec
        }
        journal.updatedAt = new Date().toISOString()
        const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1))
        const freeDiskMb = Number((freeBytes / (1024 * 1024)).toFixed(1))
        journal.memorySamplesMb.push({ t: Number(journal.activeDurationSec.toFixed(2)), rssMb, freeDiskMb })
        if (journal.memorySamplesMb.length > 200) {
          journal.memorySamplesMb = journal.memorySamplesMb.slice(-200)
        }
        await writeJsonAtomic(path.join(journal.sessionDir, 'journal.json'), journal)

        result = {
          ok: true,
          chunkCount: trackState.chunkFiles.length,
          totalBytes: trackState.totalBytes,
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        journal.state = 'interrupted'
        journal.lastError = msg
        journal.recoveryBoundaryNote = `因存储中断停止于 ${journal.activeDurationSec.toFixed(2)}s，此前已完成 ${journal.tracks.screen.chunkFiles.length} 个分块可安全恢复`
        journal.updatedAt = new Date().toISOString()
        await writeJsonAtomic(path.join(journal.sessionDir, 'journal.json'), journal).catch(() => undefined)
        result = {
          ok: false,
          chunkCount: journal.tracks[track].chunkFiles.length,
          totalBytes: journal.tracks[track].totalBytes,
          error: msg,
          recoveryBoundaryNote: journal.recoveryBoundaryNote,
        }
      }
    })

    return result
  }

  async updateSessionMeta(
    sessionId: string,
    patch: Partial<
      Pick<
        RecordingChunkJournal,
        'state' | 'pausedMs' | 'activeDurationSec' | 'markers' | 'captureFrameSize' | 'resolvedRegionCrop' | 'preCropped'
      >
    >
  ): Promise<void> {
    const journal = this.sessions.get(sessionId)
    if (!journal) return
    await this.enqueue(sessionId, async () => {
      Object.assign(journal, patch, { updatedAt: new Date().toISOString() })
      await writeJsonAtomic(path.join(journal.sessionDir, 'journal.json'), journal).catch(() => undefined)
    })
  }

  private async mergeChunksToFile(sessionDir: string, chunkFiles: string[], outPath: string): Promise<number> {
    await fs.mkdir(path.dirname(outPath), { recursive: true })
    const handle = await fs.open(outPath, 'w')
    let total = 0
    try {
      for (const name of chunkFiles) {
        const p = path.join(sessionDir, name)
        const bytes = await fs.readFile(p).catch(() => null)
        if (!bytes || bytes.length === 0) continue
        await handle.writeFile(bytes)
        total += bytes.length
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
    return total
  }

  /**
   * 将分块会话合成为最终分轨素材（mp4 + 独立 system-audio.m4a / mic-audio.m4a / camera.mp4）。
   * - R03：区域录制强制读取并校验持久化裁切参数，缺失/越界/转码失败严禁输出整屏；全部目标轨验证成功后安全回收本次无引用临时分块。
   * - R07：按轨上报成功/缺失/可恢复/失败状态，已写入辅助轨失败时绝不标为 completed，保留失败轨分块与恢复列表入口，并使用活动心跳看门狗防长录误杀。
   */
  async finalizeOrRecoverSession(
    config: StoragePathsConfig,
    ffmpegBin: string,
    sessionDirOrId: string,
    opts?: {
      pointerEvents?: unknown[]
      regionCrop?: RegionCropRect | null
      keepJournalOnFailure?: boolean
      inactivityTimeoutMs?: number
    }
  ): Promise<RecordingFinalizeResult> {
    const sessionDir = path.isAbsolute(sessionDirOrId)
      ? sessionDirOrId
      : path.join(this.getRecoveryRoot(config), sessionDirOrId)
    const journalPath = path.join(sessionDir, 'journal.json')
    const inactivityMs = opts?.inactivityTimeoutMs ?? 60000

    let journal: RecordingChunkJournal
    try {
      journal = JSON.parse(await fs.readFile(journalPath, 'utf8')) as RecordingChunkJournal
    } catch (err) {
      return {
        ok: false,
        partialFailure: false,
        sessionId: sessionDirOrId,
        pointerEventCount: 0,
        markers: [],
        durationSeconds: 0,
        encoderUsed: 'unknown',
        error: `无法读取录制日志：${err instanceof Error ? err.message : String(err)}`,
      }
    }

    // 等待未完成队列落盘
    const pending = this.writeChains.get(journal.sessionId)
    if (pending) await pending.catch(() => undefined)

    const outDir = config.recordingsDir
    await fs.mkdir(outDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19)
    const baseName = `DogSC_${stamp}_${journal.sessionId.slice(-6)}`

    const probe = await probeHardwareEncoders(ffmpegBin)
    const encoderUsed = probe.recommendedH264

    const makeAbsent = (track: RecordingTrackRole): RecordingTrackFinalizeOutcome => ({
      track,
      status: 'absent',
      chunkCount: journal.tracks[track]?.chunkFiles.length ?? 0,
      totalBytes: journal.tracks[track]?.totalBytes ?? 0,
    })
    const trackOutcomes: Record<RecordingTrackRole, RecordingTrackFinalizeOutcome> = {
      screen: makeAbsent('screen'),
      camera: makeAbsent('camera'),
      systemAudio: makeAbsent('systemAudio'),
      micAudio: makeAbsent('micAudio'),
    }

    let screenPath: string | undefined
    let cameraPath: string | undefined
    let systemAudioPath: string | undefined
    let micAudioPath: string | undefined
    let pointerEventsPath: string | undefined
    const warnings: string[] = []

    // 1. 主视频轨（WebM 分块拼接 → MP4，区域模式强制裁切校验且禁止整屏回退）
    if (journal.tracks.screen.chunkFiles.length > 0) {
      const mergedWebm = path.join(sessionDir, 'screen_merged.webm')
      const bytes = await this.mergeChunksToFile(sessionDir, journal.tracks.screen.chunkFiles, mergedWebm)
      if (bytes <= 0) {
        trackOutcomes.screen = {
          track: 'screen',
          status: 'recoverable',
          chunkCount: journal.tracks.screen.chunkFiles.length,
          totalBytes: journal.tracks.screen.totalBytes,
          recoverableDir: sessionDir,
          error: '主画面分块为空或无法读取',
        }
      } else {
        const srcProbe = await probeMediaBasic(ffmpegBin, mergedWebm)
        const cropCheck = resolveAndValidateRegionCrop(journal, opts?.regionCrop, srcProbe.width, srcProbe.height)
        if (!cropCheck.ok) {
          trackOutcomes.screen = {
            track: 'screen',
            status: 'recoverable',
            chunkCount: journal.tracks.screen.chunkFiles.length,
            totalBytes: journal.tracks.screen.totalBytes,
            recoverableDir: sessionDir,
            error: cropCheck.error,
          }
          warnings.push(cropCheck.error)
        } else {
          const targetMp4 = path.join(outDir, `${baseName}.mp4`)
          const tmpMp4 = path.join(outDir, `.dogsc-rec-${randomUUID()}.mp4`)
          const vfParts: string[] = []
          if (cropCheck.crop) {
            const c = cropCheck.crop
            vfParts.push(`crop=${c.width}:${c.height}:${c.x}:${c.y}`)
          }
          vfParts.push('pad=ceil(iw/2)*2:ceil(ih/2)*2')
          const encArgs =
            encoderUsed === 'h264_nvenc'
              ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '21']
              : ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20']
          let conv = await runCmdWithActivityTimeout(
            ffmpegBin,
            ['-y', '-nostdin', '-i', mergedWebm, '-vf', vfParts.join(','), ...encArgs, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmpMp4],
            inactivityMs
          )
          if (conv.code !== 0 && encoderUsed !== 'libx264') {
            await fs.rm(tmpMp4, { force: true }).catch(() => undefined)
            conv = await runCmdWithActivityTimeout(
              ffmpegBin,
              ['-y', '-nostdin', '-i', mergedWebm, '-vf', vfParts.join(','), '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmpMp4],
              inactivityMs
            )
          }
          const outProbe = conv.code === 0 ? await probeMediaBasic(ffmpegBin, tmpMp4) : null
          const dimValid =
            Boolean(outProbe?.hasVideo) &&
            (!cropCheck.crop ||
              (Math.abs((outProbe?.width ?? 0) - cropCheck.crop.width) <= 2 &&
                Math.abs((outProbe?.height ?? 0) - cropCheck.crop.height) <= 2))
          if (conv.code === 0 && outProbe?.exists && dimValid) {
            await fs.rename(tmpMp4, targetMp4)
            screenPath = targetMp4
            trackOutcomes.screen = {
              track: 'screen',
              status: 'ok',
              chunkCount: journal.tracks.screen.chunkFiles.length,
              totalBytes: journal.tracks.screen.totalBytes,
              outputPath: targetMp4,
            }
          } else {
            await fs.rm(tmpMp4, { force: true }).catch(() => undefined)
            const reason =
              journal.mode === 'region'
                ? '区域录制裁切转码失败，为避免暴露选区外整屏画面已阻止交付，分块保留在恢复区供重试'
                : `主画面转码失败（code=${conv.code}），原始分块保留在恢复区供重试`
            trackOutcomes.screen = {
              track: 'screen',
              status: 'recoverable',
              chunkCount: journal.tracks.screen.chunkFiles.length,
              totalBytes: journal.tracks.screen.totalBytes,
              recoverableDir: sessionDir,
              error: reason,
            }
            warnings.push(reason)
          }
        }
      }
    }

    // 2. 摄像头独立轨（A4 / A5）
    if (journal.tracks.camera.chunkFiles.length > 0) {
      const mergedCam = path.join(sessionDir, 'camera_merged.webm')
      const bytes = await this.mergeChunksToFile(sessionDir, journal.tracks.camera.chunkFiles, mergedCam)
      if (bytes > 0) {
        const targetCam = path.join(outDir, `${baseName}_camera.mp4`)
        const tmpCam = path.join(outDir, `.dogsc-cam-${randomUUID()}.mp4`)
        const conv = await runCmdWithActivityTimeout(
          ffmpegBin,
          ['-y', '-nostdin', '-i', mergedCam, '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tmpCam],
          inactivityMs
        )
        const camProbe = conv.code === 0 ? await probeMediaBasic(ffmpegBin, tmpCam) : null
        if (conv.code === 0 && camProbe?.exists && camProbe.hasVideo) {
          await fs.rename(tmpCam, targetCam)
          cameraPath = targetCam
          trackOutcomes.camera = {
            track: 'camera',
            status: 'ok',
            chunkCount: journal.tracks.camera.chunkFiles.length,
            totalBytes: journal.tracks.camera.totalBytes,
            outputPath: targetCam,
          }
        } else {
          await fs.rm(tmpCam, { force: true }).catch(() => undefined)
          const errMsg = `摄像头轨道转码失败（code=${conv.code}），已保留原始分块可供恢复重试`
          trackOutcomes.camera = {
            track: 'camera',
            status: 'recoverable',
            chunkCount: journal.tracks.camera.chunkFiles.length,
            totalBytes: journal.tracks.camera.totalBytes,
            recoverableDir: sessionDir,
            error: errMsg,
          }
          warnings.push(errMsg)
        }
      } else {
        trackOutcomes.camera = {
          track: 'camera',
          status: 'recoverable',
          chunkCount: journal.tracks.camera.chunkFiles.length,
          totalBytes: journal.tracks.camera.totalBytes,
          recoverableDir: sessionDir,
          error: '摄像头分块数据为空',
        }
      }
    }

    // 3. 系统音频独立轨（A2 / A3）
    if (journal.tracks.systemAudio.chunkFiles.length > 0) {
      const mergedSys = path.join(sessionDir, 'sysaudio_merged.webm')
      const bytes = await this.mergeChunksToFile(sessionDir, journal.tracks.systemAudio.chunkFiles, mergedSys)
      if (bytes > 0) {
        const targetSys = path.join(outDir, `${baseName}_system.m4a`)
        const tmpSys = path.join(outDir, `.dogsc-sys-${randomUUID()}.m4a`)
        const conv = await runCmdWithActivityTimeout(
          ffmpegBin,
          ['-y', '-nostdin', '-i', mergedSys, '-vn', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmpSys],
          inactivityMs
        )
        const sysProbe = conv.code === 0 ? await probeMediaBasic(ffmpegBin, tmpSys) : null
        if (conv.code === 0 && sysProbe?.exists && sysProbe.hasAudio) {
          await fs.rename(tmpSys, targetSys)
          systemAudioPath = targetSys
          trackOutcomes.systemAudio = {
            track: 'systemAudio',
            status: 'ok',
            chunkCount: journal.tracks.systemAudio.chunkFiles.length,
            totalBytes: journal.tracks.systemAudio.totalBytes,
            outputPath: targetSys,
          }
        } else {
          await fs.rm(tmpSys, { force: true }).catch(() => undefined)
          const errMsg = `系统声音轨道转码失败（code=${conv.code}），原始分块已保留供重试`
          trackOutcomes.systemAudio = {
            track: 'systemAudio',
            status: 'recoverable',
            chunkCount: journal.tracks.systemAudio.chunkFiles.length,
            totalBytes: journal.tracks.systemAudio.totalBytes,
            recoverableDir: sessionDir,
            error: errMsg,
          }
          warnings.push(errMsg)
        }
      } else {
        trackOutcomes.systemAudio = {
          track: 'systemAudio',
          status: 'recoverable',
          chunkCount: journal.tracks.systemAudio.chunkFiles.length,
          totalBytes: journal.tracks.systemAudio.totalBytes,
          recoverableDir: sessionDir,
          error: '系统声音分块数据为空',
        }
      }
    }

    // 4. 麦克风独立轨（A3）
    if (journal.tracks.micAudio.chunkFiles.length > 0) {
      const mergedMic = path.join(sessionDir, 'micaudio_merged.webm')
      const bytes = await this.mergeChunksToFile(sessionDir, journal.tracks.micAudio.chunkFiles, mergedMic)
      if (bytes > 0) {
        const targetMic = path.join(outDir, `${baseName}_mic.m4a`)
        const tmpMic = path.join(outDir, `.dogsc-mic-${randomUUID()}.m4a`)
        const conv = await runCmdWithActivityTimeout(
          ffmpegBin,
          ['-y', '-nostdin', '-i', mergedMic, '-vn', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tmpMic],
          inactivityMs
        )
        const micProbe = conv.code === 0 ? await probeMediaBasic(ffmpegBin, tmpMic) : null
        if (conv.code === 0 && micProbe?.exists && micProbe.hasAudio) {
          await fs.rename(tmpMic, targetMic)
          micAudioPath = targetMic
          trackOutcomes.micAudio = {
            track: 'micAudio',
            status: 'ok',
            chunkCount: journal.tracks.micAudio.chunkFiles.length,
            totalBytes: journal.tracks.micAudio.totalBytes,
            outputPath: targetMic,
          }
        } else {
          await fs.rm(tmpMic, { force: true }).catch(() => undefined)
          const errMsg = `麦克风轨道转码失败（code=${conv.code}），原始分块已保留供重试`
          trackOutcomes.micAudio = {
            track: 'micAudio',
            status: 'recoverable',
            chunkCount: journal.tracks.micAudio.chunkFiles.length,
            totalBytes: journal.tracks.micAudio.totalBytes,
            recoverableDir: sessionDir,
            error: errMsg,
          }
          warnings.push(errMsg)
        }
      } else {
        trackOutcomes.micAudio = {
          track: 'micAudio',
          status: 'recoverable',
          chunkCount: journal.tracks.micAudio.chunkFiles.length,
          totalBytes: journal.tracks.micAudio.totalBytes,
          recoverableDir: sessionDir,
          error: '麦克风分块数据为空',
        }
      }
    }

    // 5. 光标轨迹 JSON（B1）
    const pointerList = opts?.pointerEvents ?? []
    if (pointerList.length > 0 && (screenPath || cameraPath)) {
      pointerEventsPath = path.join(outDir, `${baseName}_pointer.json`)
      await writeJsonAtomic(pointerEventsPath, {
        version: 1,
        sessionId: journal.sessionId,
        region: journal.region ?? null,
        events: pointerList,
      })
    }

    const failedOutcomes = (Object.values(trackOutcomes) as RecordingTrackFinalizeOutcome[]).filter(
      t => t.status === 'failed' || t.status === 'recoverable'
    )
    const primaryReady =
      journal.mode === 'cameraOnly' ? Boolean(cameraPath) : Boolean(screenPath)
    const partialFailure = primaryReady && failedOutcomes.length > 0
    const allTracksSucceeded = primaryReady && failedOutcomes.length === 0

    let cleanedTempFiles = 0
    journal.trackOutcomes = trackOutcomes
    journal.deliveredOutputs = {
      ...(screenPath ? { screen: screenPath } : {}),
      ...(cameraPath ? { camera: cameraPath } : {}),
      ...(systemAudioPath ? { systemAudio: systemAudioPath } : {}),
      ...(micAudioPath ? { micAudio: micAudioPath } : {}),
    }

    if (allTracksSucceeded) {
      // R03：全部目标轨均校验成功后，安全回收本次会话中未被工程/收藏引用的临时分块与 *_merged.webm
      const userRefs = await collectUserReferencedPaths(config).catch(() => new Set<string>())
      const entries = await fs.readdir(sessionDir, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (entry.isSymbolicLink() || !entry.isFile()) continue
        const lower = entry.name.toLowerCase()
        if (!lower.endsWith('.chunk') && !lower.endsWith('_merged.webm') && !lower.endsWith('.tmp')) {
          continue
        }
        const fullPath = path.join(sessionDir, entry.name)
        const norm = path.resolve(fullPath).toLowerCase()
        if (userRefs.has(norm)) continue
        await fs.unlink(fullPath).then(() => { cleanedTempFiles += 1 }).catch(() => undefined)
      }
      journal.state = 'completed'
      journal.cleanupCompleted = true
      journal.lastError = undefined
      journal.updatedAt = new Date().toISOString()
      await writeJsonAtomic(journalPath, journal).catch(() => undefined)
      this.sessions.delete(journal.sessionId)
    } else if (partialFailure) {
      // R07：主画面可用但有辅助轨失败 —— 绝不标记 completed，保留失败轨分块与恢复列表入口
      const summaryErr = failedOutcomes
        .map(f => `${f.track}: ${f.error ?? '转码失败'}`)
        .join('；')
      journal.state = 'partial_failed'
      journal.cleanupCompleted = false
      journal.lastError = summaryErr
      journal.recoveryBoundaryNote = `主画面已输出，但部分分轨失败（${summaryErr}），已保留原始分块供重试恢复`
      journal.updatedAt = new Date().toISOString()
      await writeJsonAtomic(journalPath, journal).catch(() => undefined)
      this.sessions.delete(journal.sessionId)
    } else {
      const summaryErr =
        failedOutcomes.map(f => f.error).filter(Boolean).join('；') ||
        '没有找到可恢复的有效视频分块'
      journal.state = 'failed'
      journal.cleanupCompleted = false
      journal.lastError = summaryErr
      journal.recoveryBoundaryNote = `录制收尾失败：${summaryErr}`
      journal.updatedAt = new Date().toISOString()
      await writeJsonAtomic(journalPath, journal).catch(() => undefined)
      this.sessions.delete(journal.sessionId)
    }

    const errorMessage = allTracksSucceeded
      ? undefined
      : failedOutcomes.map(f => `${f.track}: ${f.error ?? '处理失败'}`).join('；') ||
        '没有找到可恢复的有效视频分块'

    return {
      ok: primaryReady,
      partialFailure,
      sessionId: journal.sessionId,
      screenPath,
      cameraPath,
      systemAudioPath,
      micAudioPath,
      pointerEventsPath,
      pointerEventCount: pointerList.length,
      markers: journal.markers,
      durationSeconds: journal.activeDurationSec,
      encoderUsed,
      trackOutcomes,
      recoverableSessionDir: allTracksSucceeded ? undefined : sessionDir,
      warnings: warnings.length > 0 ? warnings : undefined,
      cleanedTempFiles,
      recoveryBoundaryNote:
        journal.recoveryBoundaryNote ||
        `已处理 ${journal.tracks.screen.chunkFiles.length} 个视频分块（时长约 ${journal.activeDurationSec.toFixed(2)}s）`,
      error: errorMessage,
    }
  }

  /** 扫描未完成、部分分轨失败或异常中断留下的可恢复录制会话（R03 / R07 / A11）。 */
  async listRecoverableSessions(config: StoragePathsConfig): Promise<RecoverableRecordingSummary[]> {
    const rootDir = this.getRecoveryRoot(config)
    const names = await fs.readdir(rootDir).catch(() => [] as string[])
    const list: RecoverableRecordingSummary[] = []
    for (const name of names) {
      const dir = path.join(rootDir, name)
      const journalPath = path.join(dir, 'journal.json')
      try {
        const j = JSON.parse(await fs.readFile(journalPath, 'utf8')) as RecordingChunkJournal
        if (j.state === 'completed') continue
        const chunkCount =
          j.tracks.screen.chunkFiles.length +
          j.tracks.camera.chunkFiles.length +
          j.tracks.systemAudio.chunkFiles.length +
          j.tracks.micAudio.chunkFiles.length
        if (chunkCount === 0) continue
        const totalBytes =
          j.tracks.screen.totalBytes +
          j.tracks.camera.totalBytes +
          j.tracks.systemAudio.totalBytes +
          j.tracks.micAudio.totalBytes
        const failedTracks = j.trackOutcomes
          ? (Object.values(j.trackOutcomes) as RecordingTrackFinalizeOutcome[])
              .filter(t => t.status === 'failed' || t.status === 'recoverable')
              .map(t => t.track)
          : undefined
        list.push({
          sessionId: j.sessionId,
          sessionDir: dir,
          startedAt: j.startedAt,
          updatedAt: j.updatedAt,
          state: j.state,
          mode: j.mode,
          activeDurationSec: j.activeDurationSec,
          totalBytes,
          chunkCount,
          hasScreen: j.tracks.screen.chunkFiles.length > 0,
          hasCamera: j.tracks.camera.chunkFiles.length > 0,
          hasSystemAudio: j.tracks.systemAudio.chunkFiles.length > 0,
          hasMicAudio: j.tracks.micAudio.chunkFiles.length > 0,
          failedTracks: failedTracks && failedTracks.length > 0 ? failedTracks : undefined,
          deliveredScreenPath: j.deliveredOutputs?.screen,
          recoveryBoundaryNote:
            j.recoveryBoundaryNote ||
            `状态 ${j.state}，已落盘 ${chunkCount} 个分块（约 ${j.activeDurationSec.toFixed(1)}s）`,
        })
      } catch {
        // 忽略无效目录
      }
    }
    return list.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }
}

export const recordingChunkManager = new RecordingChunkManager()

// ---------------------------------------------------------------- R09 / A7 / A8 / A9 / A10：交互式原生 GPU 硬件采集会话管理器

interface NativeInteractiveSession {
  sessionId: string
  ffmpegBin: string
  tempDir: string
  finalOutputPath: string
  fps: 30 | 60
  sourceMode: 'ddagrab' | 'gdigrab'
  displayId?: string
  displayIndex: number
  displayPhysicalBounds?: { x: number; y: number; width: number; height: number } | null
  region?: CaptureRegionRect | null
  encoderUsed: string
  fallbackNotice?: string
  state: 'recording' | 'paused' | 'stopped'
  startedAtMs: number
  segments: string[]
  activeProc: ChildProcess | null
  activeSegPath: string | null
  activeStderr: string
  captureError?: string
  activeExitPromise: Promise<number> | null
}

function buildInteractiveNativeInputArgs(s: {
  sourceMode: 'ddagrab' | 'gdigrab'
  fps: 30 | 60
  displayIndex: number
  displayPhysicalBounds?: { x: number; y: number; width: number; height: number } | null
  region?: CaptureRegionRect | null
}): string[] {
  if (s.sourceMode === 'ddagrab') {
    const outIdx = Math.max(0, Math.floor(s.displayIndex || 0))
    const r = s.region
    const filter = r
      ? `ddagrab=output_idx=${outIdx}:framerate=${s.fps}:draw_mouse=0:offset_x=${r.physicalX}:offset_y=${r.physicalY}:video_size=${r.physicalWidth}x${r.physicalHeight},hwdownload,format=bgra`
      : `ddagrab=output_idx=${outIdx}:framerate=${s.fps}:draw_mouse=0,hwdownload,format=bgra`
    return ['-f', 'lavfi', '-i', filter]
  }
  const gdiArgs = ['-f', 'gdigrab', '-framerate', String(s.fps), '-draw_mouse', '0']
  if (s.region) {
    const r = s.region
    const absX = Math.round(r.displayBounds.x * r.scaleFactor) + r.physicalX
    const absY = Math.round(r.displayBounds.y * r.scaleFactor) + r.physicalY
    gdiArgs.push(
      '-offset_x', String(absX),
      '-offset_y', String(absY),
      '-video_size', `${r.physicalWidth}x${r.physicalHeight}`
    )
  } else if (s.displayPhysicalBounds && s.displayPhysicalBounds.width >= 16 && s.displayPhysicalBounds.height >= 16) {
    gdiArgs.push(
      '-offset_x', String(Math.round(s.displayPhysicalBounds.x)),
      '-offset_y', String(Math.round(s.displayPhysicalBounds.y)),
      '-video_size', `${Math.round(s.displayPhysicalBounds.width)}x${Math.round(s.displayPhysicalBounds.height)}`
    )
  }
  gdiArgs.push('-i', 'desktop')
  return gdiArgs
}

function buildInteractiveNativeEncodeArgs(
  inputArgs: string[],
  encoder: string,
  outPath: string
): string[] {
  const common = ['-y', '-hide_banner', ...inputArgs]
  if (encoder === 'h264_nvenc') {
    return [...common, '-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '22', '-pix_fmt', 'yuv420p', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '2000000', outPath]
  }
  if (encoder === 'h264_qsv' || encoder === 'h264_amf') {
    return [...common, '-c:v', encoder, '-pix_fmt', 'yuv420p', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '2000000', outPath]
  }
  return [...common, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '2000000', outPath]
}

export class NativeHardwareCaptureSessionManager {
  private sessions = new Map<string, NativeInteractiveSession>()

  private async spawnSegment(session: NativeInteractiveSession): Promise<{ ok: boolean; error?: string }> {
    const segIdx = session.segments.length
    const segPath = path.join(session.tempDir, `seg_${String(segIdx).padStart(3, '0')}.mp4`)
    const inputArgs = buildInteractiveNativeInputArgs(session)

    const launchWith = (encoder: string) =>
      new Promise<{ ok: boolean; proc: ChildProcess; exitPromise: Promise<number>; stderr: string }>(resolve => {
        const args = buildInteractiveNativeEncodeArgs(inputArgs, encoder, segPath)
        const proc = spawn(session.ffmpegBin, args, {
          windowsHide: true,
          stdio: ['pipe', 'ignore', 'pipe'],
        })
        let stderr = ''
        let earlyExited = false
        let earlyCode = -1
        let resolveExit!: (code: number) => void
        const exitPromise = new Promise<number>(r => { resolveExit = r })
        proc.stderr?.on('data', (d: Buffer) => {
          const s = d.toString()
          stderr = (stderr + s).slice(-65536)
          session.activeStderr += s
          if (session.activeStderr.length > 65536) session.activeStderr = session.activeStderr.slice(-65536)
        })
        proc.on('close', code => {
          earlyExited = true
          earlyCode = code ?? -1
          resolveExit(earlyCode)
        })
        proc.on('error', err => {
          earlyExited = true
          stderr += err.message
          resolveExit(-1)
        })
        // 等待短暂启动期，检测编码器/源初始化是否立即失败
        setTimeout(() => {
          if (earlyExited && earlyCode !== 0) {
            resolve({ ok: false, proc, exitPromise, stderr })
          } else {
            resolve({ ok: true, proc, exitPromise, stderr })
          }
        }, 380)
      })

    let launched = await launchWith(session.encoderUsed)
    if (!launched.ok && session.encoderUsed !== 'libx264') {
      const hwErr = launched.stderr.trim().split(/\r?\n/).slice(-1)[0] || '初始化失败'
      session.fallbackNotice = `硬件编码器 ${session.encoderUsed} 启动失败（${hwErr}），已自动回退至 CPU 软件编码 libx264`
      session.encoderUsed = 'libx264'
      launched = await launchWith('libx264')
    }

    if (!launched.ok) {
      return { ok: false, error: launched.stderr.slice(-600) || 'FFmpeg 原生采集启动失败' }
    }

    launched.proc.stdin?.on('error', () => { /* close reports the encoder exit status */ })
    void launched.exitPromise.then(code => {
      if (session.activeProc === launched.proc) session.captureError = '采集进程意外退出，退出码 ' + code
    })
    session.activeProc = launched.proc
    session.activeSegPath = segPath
    session.activeExitPromise = launched.exitPromise
    session.state = 'recording'
    return { ok: true }
  }

  private async gracefullyFinishActiveSegment(session: NativeInteractiveSession): Promise<void> {
    const proc = session.activeProc
    const exitPromise = session.activeExitPromise
    const segPath = session.activeSegPath
    session.activeProc = null
    session.activeExitPromise = null
    session.activeSegPath = null

    if (proc && exitPromise) {
      try {
        proc.stdin?.write('q\n')
        proc.stdin?.end()
      } catch {
        try { proc.kill('SIGINT') } catch { /* ignore */ }
      }
      const exited = await Promise.race([
        exitPromise.then(() => true),
        new Promise<boolean>(r => setTimeout(() => r(false), 6000)),
      ])
      if (!exited) {
        try { proc.kill('SIGKILL') } catch { /* ignore */ }
        await Promise.race([exitPromise, new Promise(r => setTimeout(r, 1000))])
      }
    }
    if (segPath) {
      const st = await fs.stat(segPath).catch(() => null)
      if (st && st.size > 0 && await exitPromise === 0) {
        session.segments.push(segPath)
      } else session.captureError = '录制分段写入失败'
    }
  }

  async startSession(
    ffmpegBin: string,
    config: StoragePathsConfig,
    opts: NativeInteractiveStartOptions
  ): Promise<NativeInteractiveStartResult> {
    const probe = await probeHardwareEncoders(ffmpegBin, {
      simulateFailure: opts.simulateHardwareFailure,
    })
    const preferHw = opts.preferHardware !== false
    let chosenEncoder = preferHw ? probe.recommendedH264 : 'libx264'
    let fallbackNotice: string | undefined
    if (preferHw && chosenEncoder === 'libx264') {
      fallbackNotice = opts.simulateHardwareFailure
        ? '硬件编码器不可用（模拟故障），已明确回退至 CPU 软件编码 (libx264)'
        : '未检测到可用 GPU 硬件编码器，已自动回退至 CPU 软件编码 (libx264)'
    }

    const sessionId = `hw_${Date.now()}_${randomUUID().slice(0, 8)}`
    const tempDir = path.join(config.dataRoot, 'Recovery', 'native-capture', sessionId)
    await fs.mkdir(tempDir, { recursive: true })
    await fs.mkdir(config.recordingsDir, { recursive: true })
    const finalOutputPath =
      opts.outputPath && path.isAbsolute(opts.outputPath)
        ? opts.outputPath
        : path.join(config.recordingsDir, `DogSC_HW_${Date.now()}.mp4`)

    const session: NativeInteractiveSession = {
      sessionId,
      ffmpegBin,
      tempDir,
      finalOutputPath,
      fps: opts.fps,
      sourceMode: opts.sourceMode,
      displayId: opts.displayId,
      displayIndex: Math.max(0, Math.floor(opts.displayIndex ?? 0)),
      displayPhysicalBounds: opts.displayPhysicalBounds ?? null,
      region: opts.region ?? null,
      encoderUsed: chosenEncoder,
      fallbackNotice,
      state: 'paused',
      startedAtMs: Date.now(),
      segments: [],
      activeProc: null,
      activeSegPath: null,
      activeStderr: '',
      activeExitPromise: null,
    }

    const started = await this.spawnSegment(session)
    if (!started.ok) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      return {
        ok: false,
        sessionId,
        encoderUsed: session.encoderUsed,
        displayId: session.displayId,
        displayIndex: session.displayIndex,
        fallbackNotice: session.fallbackNotice,
        error: started.error,
      }
    }

    this.sessions.set(sessionId, session)
    return {
      ok: true,
      sessionId,
      encoderUsed: session.encoderUsed,
      displayId: session.displayId,
      displayIndex: session.displayIndex,
      fallbackNotice: session.fallbackNotice,
    }
  }

  interruptAll(): void {
    for (const s of this.sessions.values()) {
      try { s.activeProc?.stdin?.end('q\n') } catch { s.activeProc?.kill() }
    }
  }

  status(id: string): string | null {
    const s = this.sessions.get(id)
    return s ? s.captureError ?? null : '采集会话已关闭'
  }

  async pauseSession(sessionId: string): Promise<{ ok: boolean; segmentCount: number; error?: string }> {
    const session = this.sessions.get(sessionId)
    if (!session) return { ok: false, segmentCount: 0, error: '未找到活动的原生采集会话' }
    if (session.state !== 'recording') return { ok: true, segmentCount: session.segments.length }
    await this.gracefullyFinishActiveSegment(session)
    session.state = 'paused'
    return { ok: true, segmentCount: session.segments.length }
  }

  async resumeSession(sessionId: string): Promise<{ ok: boolean; error?: string }> {
    const session = this.sessions.get(sessionId)
    if (!session) return { ok: false, error: '未找到活动的原生采集会话' }
    if (session.state === 'recording') return { ok: true }
    const started = await this.spawnSegment(session)
    return started.ok ? { ok: true } : { ok: false, error: started.error }
  }

  async stopSession(sessionId: string): Promise<NativeInteractiveStopResult> {
    const session = this.sessions.get(sessionId)
    if (!session) {
      return {
        ok: false,
        outputPath: '',
        encoderUsed: '',
        segmentCount: 0,
        elapsedMs: 0,
        stderr: '未找到活动的原生采集会话',
      }
    }
    this.sessions.delete(sessionId)

    try {
      if (session.state === 'recording' || session.activeProc) {
        await this.gracefullyFinishActiveSegment(session)
      }
      session.state = 'stopped'

      if (session.captureError) throw new Error(session.captureError)
      if (session.segments.length === 0) {
        return {
          ok: false,
          outputPath: session.finalOutputPath,
          encoderUsed: session.encoderUsed,
          segmentCount: 0,
          displayId: session.displayId,
          fallbackNotice: session.fallbackNotice,
          elapsedMs: Date.now() - session.startedAtMs,
          stderr: session.activeStderr.slice(-1000) || '未采集到任何有效视频分段',
        }
      }

      await fs.mkdir(path.dirname(session.finalOutputPath), { recursive: true })
      const staged = path.join(session.tempDir, 'joined.mp4')
      {
        const listPath = path.join(session.tempDir, 'concat_list.txt')
        const listContent = session.segments
          .map(p => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
          .join('\n')
        await fs.writeFile(listPath, listContent, 'utf8')
        const concatRes = await runCmdWithActivityTimeout(
          session.ffmpegBin,
          [
            '-y', '-nostdin', '-hide_banner',
            '-f', 'concat', '-safe', '0', '-i', listPath,
            '-c', 'copy', '-movflags', '+faststart',
            staged,
          ],
          60000
        )
        if (concatRes.code !== 0) {
          return {
            ok: false,
            outputPath: session.finalOutputPath,
            encoderUsed: session.encoderUsed,
            segmentCount: session.segments.length,
            displayId: session.displayId,
            fallbackNotice: session.fallbackNotice,
            elapsedMs: Date.now() - session.startedAtMs,
            stderr: concatRes.stderr.slice(-800) + ' 分段保留在 ' + session.tempDir,
          }
        }
      }

      const stats = await analyzeCapturedFrameStats(session.ffmpegBin, staged, session.fps)
      await fs.copyFile(staged, session.finalOutputPath, fs.constants.COPYFILE_EXCL)
      await fs.rm(session.tempDir, { recursive: true, force: true }).catch(() => undefined)
      return {
        ok: true,
        outputPath: session.finalOutputPath,
        encoderUsed: session.encoderUsed,
        segmentCount: session.segments.length,
        displayId: session.displayId,
        fallbackNotice: session.fallbackNotice,
        stats,
        elapsedMs: Date.now() - session.startedAtMs,
      }
    } catch (err) {
      return {
        ok: false, outputPath: '', encoderUsed: session.encoderUsed,
        segmentCount: session.segments.length, elapsedMs: Date.now() - session.startedAtMs,
        stderr: String(err) + '。可恢复分段保留在 ' + session.tempDir,
      }
    }
  }
}

export const nativeHardwareCaptureManager = new NativeHardwareCaptureSessionManager()
