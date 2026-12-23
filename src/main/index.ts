/**
 * DogSC for Windows — Electron 主进程
 *
 * 职责：窗口管理、录屏源枚举、录制落盘、ffmpeg 导出子进程。
 * 渲染进程只做 UI，不碰文件系统与子进程。
 *
 * Swift source: Sources/DogSCApp/AppModel+CaptureLifecycle.swift @ laogou717/dogsc 567fd6e
 */
import { app, BrowserWindow, Menu, ipcMain, desktopCapturer, shell, dialog, protocol, session, screen } from 'electron'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { spawn, ChildProcess } from 'node:child_process'
import { createReadStream, promises as fs } from 'node:fs'
import { Readable } from 'node:stream'
import type {
  FramePipeStartRequest,
  SaveFrameRequest,
  TimelineRequest,
} from '../export-options'
import type {
  DogSCProjectEnvelope,
  ProjectMediaKind,
  StoragePathsConfig,
  StorageUpdateRequest,
} from '../project-types'
import { planExport } from './exportPlan'
import { publishExport } from './exportFile'
import {
  collectEnvelopeProtectedPaths,
  collectProtectedPathsForExport,
  isProtectedPathCandidate,
  mergeActiveProjectProtectedPaths,
  setActiveProjectProtectedPaths,
} from './exportGuard'
import {
  beginFramePipeSession,
  cancelFramePipeSession,
  finishFramePipeSession,
  saveSingleFramePng,
  writeFrameToPipe,
} from './framePipeExport'
import type {
  CaptureRegionRect,
  GlobalRecordingHotkeys,
  RecordingTrackRole,
  TeleprompterSettings,
} from '../capture-types'
import {
  analyzeCapturedFrameStats,
  nativeHardwareCaptureManager,
  probeHardwareEncoders,
  recordingChunkManager,
  runNativeHardwareCapture,
} from './hardwareCapture'
import {
  pointerCaptureController,
  type PointerTargetBounds,
} from './pointerCapture'
import {
  cancelAiProviderRequest,
  detectAudioSilences,
  listWindowsSapiVoices,
  probeAiProviders,
  probeLocalAsrStatus,
  probeOfflineTranslatorStatus,
  requestAiProviderProposal,
  runLocalAsr,
  synthesizeWindowsTts,
  translateSubtitlesOffline,
} from './aiAndMcpBridge'
import { DogscMcpServer } from './mcpServer'
import {
  loadShortcutPreferences,
  loadUiPreferences,
  resetShortcutPreferences,
  saveShortcutPreferences,
  saveUiPreferences,
  type ShortcutPreferences,
  type UiPreferences,
} from './preferencesStore'
import {
  closeFloatingControlWindow,
  closeTeleprompterWindow,
  getFloatingWindowDiagnostics,
  openFloatingControlWindow,
  openRegionSelectorWindow,
  openTeleprompterWindow,
  registerRecordingHotkeys,
  unregisterRecordingHotkeys,
  updateFloatingControlState,
} from './floatingWindows'
import {
  disposeHtmlEffectSandbox,
  renderHtmlEffectFrame,
  testHtmlSandboxSecurity,
  type RenderHtmlEffectRequest,
} from './htmlEffectSandbox'
import {
  addLibraryAsset,
  extractAudioWaveformPeaks,
  listFavorites,
  listLibraryAssets,
  removeLibraryAsset,
  toggleFavoriteAsset,
  type LibraryAssetKind,
} from './assetLibraryStore'
import {
  defaultUncontrolledSystemWrites,
  loadStorageConfig,
  updateStorageConfig,
} from './storageConfig'
import {
  cleanupCompletedRecoveryResiduals,
  executeCacheCleanup,
  getStorageSpaceOverview,
  previewCacheCleanup,
} from './storageManager'
import {
  listRecentProjects,
  markSessionClean,
  openProject,
  relocateProjectMedia,
  relocateRecentProject,
  removeRecentProject,
  saveProject,
  writeAutosave,
} from './projectStore'
// ffmpeg-static 只在开发期使用，且必须延迟 require：
// 打包配置排除 node_modules，静态 import 会让绿色包启动即报「缺少模块」。
type FfmpegStatic = string | null
function requireFfmpegStatic(): FfmpegStatic {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('ffmpeg-static') as FfmpegStatic
  } catch {
    return null
  }
}

import {
  deleteScenePreset,
  loadScenePresets,
  saveScenePreset,
} from './presetStore'

// Electron 33 系统音频 Loopback 选源状态（A2）：渲染进程先指定目标源与是否开系统声，再调用 getDisplayMedia
let pendingDisplaySourceId: string | null = null
let pendingDisplaySystemAudio = false

function setupDisplayMediaLoopback(): void {
  if (!session?.defaultSession?.setDisplayMediaRequestHandler) return
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 0, height: 0 },
      })
      // Never substitute another desktop for a closed window or a disconnected monitor.
      const target = sources.find(s => s.id === pendingDisplaySourceId)
      if (!target) {
        callback({})
        return
      }
      callback({
        video: target,
        audio: pendingDisplaySystemAudio ? 'loopback' : undefined,
      })
    } catch {
      callback({})
    }
  })
}
let mainWindow: BrowserWindow | null = null
let activeProjectPackageDir: string | null = null
let activeSessionId: string = randomUUID()

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'dogsc-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
])

async function getActiveStorageConfig(): Promise<StoragePathsConfig> {
  const res = await loadStorageConfig({
    uncontrolledWrites: defaultUncontrolledSystemWrites({
      electronUserData: safeGetUserDataPath(),
    }),
  })
  return res.config
}

function safeGetUserDataPath(): string {
  try {
    return app.getPath('userData')
  } catch {
    return ''
  }
}

function mimeTypeForMedia(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.mp4': return 'video/mp4'
    case '.webm': return 'video/webm'
    case '.mov': return 'video/quicktime'
    case '.mkv': return 'video/x-matroska'
    case '.m4a': return 'audio/mp4'
    case '.mp3': return 'audio/mpeg'
    case '.wav': return 'audio/wav'
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    case '.bmp': return 'image/bmp'
    case '.svg': return 'image/svg+xml'
    default: return 'application/octet-stream'
  }
}

function registerMediaProtocol(): void {
  if (!protocol?.handle) return
  protocol.handle('dogsc-media', async request => {
    try {
      const url = new URL(request.url)
      const filePath = url.searchParams.get('path') || ''
      if (!filePath || !path.isAbsolute(filePath)) {
        return new Response('Invalid media path', { status: 400 })
      }
      const stat = await fs.stat(filePath).catch(() => null)
      if (!stat || !stat.isFile()) {
        return new Response('Media file not found', { status: 404 })
      }
      const mime = mimeTypeForMedia(filePath)
      const rangeHeader = request.headers.get('range')
      if (rangeHeader) {
        const m = rangeHeader.match(/bytes=(\d*)-(\d*)/)
        if (m) {
          const start = m[1] ? Number(m[1]) : 0
          const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1
          if (start <= end && start < stat.size) {
            const nodeStream = createReadStream(filePath, { start, end })
            const webStream = Readable.toWeb(nodeStream) as ReadableStream
            return new Response(webStream, {
              status: 206,
              headers: {
                'Content-Type': mime,
                'Accept-Ranges': 'bytes',
                'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                'Content-Length': String(end - start + 1),
              },
            })
          }
        }
      }
      const nodeStream = createReadStream(filePath)
      const webStream = Readable.toWeb(nodeStream) as ReadableStream
      return new Response(webStream, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(stat.size),
        },
      })
    } catch {
      return new Response('Failed to load media', { status: 500 })
    }
  })
}

function createWindow(): void {
  // 隐藏 Electron 默认菜单栏（File/Edit/View/Window/Help）。
  // setApplicationMenu(null) 彻底移除；autoHideMenuBar 兜底防 Alt 唤出。
  Menu.setApplicationMenu(null)
  const area = screen.getPrimaryDisplay().workAreaSize
  mainWindow = new BrowserWindow({
    width: Math.min(1440, area.width),
    height: Math.min(900, area.height),
    minWidth: Math.min(1120, area.width),
    minHeight: Math.min(680, area.height),
    icon: app.isPackaged ? path.join(process.resourcesPath, 'dogsc.ico') : path.resolve(__dirname, '../../build/icon.ico'),
    title: 'DogSC',
    autoHideMenuBar: true,
    backgroundColor: '#101419',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  // 开发时加载 Vite dev server；生产加载构建产物
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  registerMediaProtocol()
  setupDisplayMediaLoopback()
  createWindow()
})
app.on('before-quit', () => {
  nativeHardwareCaptureManager.interruptAll()
  pointerCaptureController.stop()
  unregisterRecordingHotkeys()
  closeFloatingControlWindow()
  closeTeleprompterWindow()
  disposeHtmlEffectSandbox()
  if (activeProjectPackageDir) {
    void markSessionClean(activeProjectPackageDir, activeSessionId)
  }
})
app.on('window-all-closed', () => app.quit())

// ---------------------------------------------------------------- IPC

/**
 * 枚举可采集的屏幕与窗口。
 *
 * 性能要点：缩略图抓取是这里最慢的一步（要逐窗口截图）。
 * 支持传入 thumbnailSize=0 跳过缩略图，让渲染进程先拿到列表立即开框，
 * 缩略图再用第二通道补。
 */
ipcMain.handle(
  'capture:sources',
  async (_e, opts?: { withThumbnails?: boolean; thumbnailWidth?: number }) => {
    const withThumbnails = opts?.withThumbnails !== false
    const width = Math.max(0, opts?.thumbnailWidth ?? 320)
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: withThumbnails ? { width, height: Math.round((width * 9) / 16) } : { width: 0, height: 0 },
      fetchWindowIcons: withThumbnails
    })
    return sources.map(s => ({
      id: s.id,
      displayId: s.display_id || undefined,
      name: s.name,
      type: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumbnail: withThumbnails && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
      appIcon: withThumbnails && s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null
    }))
  }
)

/** 单独补一次屏幕缩略图（窗口缩略图量大，按需再取）。 */
ipcMain.handle('capture:thumbnails', async (_e, width = 320) => {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height: Math.round((width * 9) / 16) },
    fetchWindowIcons: false
  })
  return sources.map(s => ({
    id: s.id,
    thumbnail: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL()
  }))
})

/**
 * 把渲染进程录好的 webm 落盘。
 *
 * 渲染进程通过 IPC 传 ArrayBuffer，主进程写到 Recordings 目录。
 * 返回绝对路径，供后续 ffmpeg 使用。
 */
ipcMain.handle('recording:save', async (_e, payload: { data: ArrayBuffer; name?: string }) => {
  const cfg = await getActiveStorageConfig()
  const dir = cfg.recordingsDir
  await fs.mkdir(dir, { recursive: true })
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .slice(0, 19)
  const base = payload.name?.trim() || `DogSC_${stamp}`
  const target = path.join(dir, `${sanitizeFileName(base)}.webm`)
  await fs.writeFile(target, Buffer.from(payload.data), { flag: 'wx' })
  return { path: target, dir, size: payload.data.byteLength }
})

/**
 * 启动 ffmpeg 导出：把落盘的 webm 转成 mp4。
 * 失败时返回非 0 code 与 stderr 尾部，便于界面展示真实原因。
 */
ipcMain.handle(
  'export:toMp4',
  async (_e, opts: { input: string; output?: string; fps?: number }) => {
    try {
      if (!opts?.input) throw new Error('缺少输入文件路径')

      // 防御：渲染进程传来的必须是绝对路径且文件存在
      if (!path.isAbsolute(opts.input)) {
        throw new Error(`输入路径不是绝对路径：${opts.input}`)
      }
      const stat = await fs.stat(opts.input).catch(() => null)
      if (!stat || stat.size === 0) {
        throw new Error(`输入文件不存在或为空：${opts.input}`)
      }

      const output = opts.output ?? opts.input.replace(/\.webm$/i, '.mp4')
      const bin = resolveFfmpegPath()
      const binExist = await fs.stat(bin).catch(() => null)
      if (!binExist) throw new Error(`未找到 ffmpeg：${bin}`)

      const protectedPaths = collectProtectedPathsForExport({ input: opts.input })
      const result = await publishExport(opts.input, output, 'mp4', temp => runFfmpeg([
        '-nostdin', '-n',
        '-i', opts.input,
        '-r', String(opts.fps ?? 60),
        '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-c:a', 'aac', '-b:a', '160k',
        '-c:v', 'libx264',
        '-preset', 'medium',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        temp
      ]), protectedPaths)

      if (result.code !== 0) {
        return { code: result.code, output, stderr: tail(result.stderr, 2000) }
      }
      return { code: 0, output, dir: path.dirname(output), stderr: '' }
    } catch (err) {
      return {
        code: -1,
        output: '',
        stderr: err instanceof Error ? err.message : String(err)
      }
    }
  }
)

/**
 * 按剪辑后的时间线导出成片（TimelineMap → ffmpeg trim/setpts/concat）。
 *
 * 对照上游：DirectExportPipeline.swift / TimelineCompositionBuilder.swift 的
 * 「保留片段顺序拼接」语义；背景/光标/转场合成待 FrameScene 转写后接入。
 * 进度通过 'export:progress' 推给渲染进程（0~100）。
 */
interface TimelineJob { proc: ChildProcess | null; canceled: boolean; publishing: boolean }
let activeTimelineJob: TimelineJob | null = null

async function resolveExportVideoEncoder(
  bin: string,
  videoCodec: 'h264' | 'hevc',
  hardwareAccel: 'auto' | 'off' = 'auto',
  simulateHardwareFailure = false
): Promise<{ encoder: string; isHardware: boolean; fallbackReason?: string }> {
  const sw = videoCodec === 'hevc' ? 'libx265' : 'libx264'
  if (hardwareAccel === 'off') {
    return { encoder: sw, isHardware: false }
  }
  if (simulateHardwareFailure) {
    return {
      encoder: sw,
      isHardware: false,
      fallbackReason: '硬件编码器故障注入（模拟 GPU 不可用），已自动回退为软件编码',
    }
  }
  try {
    const probe = await probeHardwareEncoders(bin)
    const hit = probe.encoders.find(e => e.available && e.hardware && e.codec === videoCodec)
    if (hit) return { encoder: hit.id, isHardware: true }
  } catch {
    // 探测异常回退软件
  }
  return { encoder: sw, isHardware: false }
}

ipcMain.handle('export:cancelTimeline', async () => {
  const job = activeTimelineJob
  if (!job || job.publishing) return false
  job.canceled = true
  try {
    job.proc?.kill('SIGKILL')
  } catch {
    // ignore
  }
  return true
})

ipcMain.handle(
  'export:resolveUniquePath',
  async (_e, payload: { dir?: string; fileName: string; protectedPaths?: string[] }) => {
    const cfg = await getActiveStorageConfig()
    const dir = payload.dir && path.isAbsolute(payload.dir) ? payload.dir : cfg.exportsDir
    await fs.mkdir(dir, { recursive: true })
    const ext = path.extname(payload.fileName) || '.mp4'
    const base = sanitizeFileName(path.basename(payload.fileName, ext)) || 'DogSC_导出'
    let candidate = path.join(dir, `${base}${ext}`)
    let seq = 1
    while (
      (await fs.stat(candidate).then(() => true).catch(() => false)) ||
      (await isProtectedPathCandidate(candidate, payload.protectedPaths ?? []))
    ) {
      candidate = path.join(dir, `${base}_${seq}${ext}`)
      seq += 1
    }
    return { ok: true, path: candidate }
  }
)

ipcMain.handle(
  'export:timeline',
  async (_e, opts: TimelineRequest) => {
    if (activeTimelineJob) return { code: -1, output: '', stderr: '已有导出任务正在运行' }
    const job: TimelineJob = { proc: null, canceled: false, publishing: false }
    activeTimelineJob = job
    const t0 = Date.now()
    const canceled = () => ({ code: -2, output: '', stderr: '导出已取消', elapsedMs: Date.now() - t0 })
    const win = BrowserWindow.getAllWindows()[0]
    const report = (pct: number) => {
      try { win?.webContents.send('export:progress', Math.min(Math.max(Math.round(pct), 0), 100)) } catch { /* 窗口已关 */ }
    }
    try {
      if (!opts?.input || !path.isAbsolute(opts.input)) throw new Error('缺少输入文件路径')
      const stat = await fs.stat(opts.input).catch(() => null)
      if (!stat || stat.size === 0) throw new Error(`输入文件不存在：${opts.input}`)
      const probe = await runFfmpeg(['-nostdin', '-hide_banner', '-i', opts.input])
      if (job.canceled) return canceled()
      const hasAud = hasAudioStream(probe.stderr)
      const bin = resolveFfmpegPath()
      const videoCodec = opts.options?.videoCodec === 'hevc' ? 'hevc' : 'h264'
      const reqFormat = opts.options?.format ?? 'mp4'
      const encDecision =
        reqFormat === 'mp4'
          ? await resolveExportVideoEncoder(
              bin,
              videoCodec,
              opts.options?.hardwareAccel ?? 'auto',
              Boolean(opts.options?.simulateHardwareFailure)
            )
          : { encoder: reqFormat === 'gif' ? 'gif-palette' : 'aac', isHardware: false }

      const runWithEncoder = async (resolvedVideoEncoder: string, output: string) => {
        const plan = planExport(
          {
            ...opts,
            options: { ...(opts.options ?? {}), resolvedVideoEncoder },
          },
          hasAud
        )
        let lastPct = -1
        report(0)
        const protectedPaths = collectProtectedPathsForExport(opts)
        const res = await publishExport(opts.input, output, plan.format, temp =>
          job.canceled ? Promise.resolve(canceled()) : runFfmpeg(
            [...plan.args, temp],
            chunk => {
              const m = chunk.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/)
              if (m && plan.seconds > 0) {
                const t = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
                const pct = (t / plan.seconds) * 100
                if (Math.round(pct) > lastPct) { lastPct = Math.round(pct); report(Math.min(99, pct)) }
              }
            },
            proc => {
              job.proc = proc
            }
          ).finally(() => {
            job.proc = null
          }),
          protectedPaths,
          () => {
            if (job.canceled) return false
            job.publishing = true
            return true
          }
        )
        return { res, plan }
      }

      if (job.canceled) return canceled()
      // 先校验参数并确定输出路径
      const prePlan = planExport(
        {
          ...opts,
          options: { ...(opts.options ?? {}), resolvedVideoEncoder: encDecision.encoder },
        },
        hasAud
      )
      let output = opts.output ?? ''
      if (!output) {
        const cfg = await getActiveStorageConfig()
        const dir = cfg.exportsDir
        await fs.mkdir(dir, { recursive: true })
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
        const filterLabel =
          prePlan.format === 'mp4' ? 'MP4 视频' : prePlan.format === 'gif' ? 'GIF 动图' : 'M4A 音频'
        const picked = await dialog.showSaveDialog(win, {
          title: '导出成片',
          defaultPath: path.join(dir, 'DogSC_导出_' + stamp + '.' + prePlan.format),
          filters: [{ name: filterLabel, extensions: [prePlan.format] }],
        })
        if (picked.canceled || !picked.filePath) return { code: -2, output: '', stderr: '已取消' }
        output = picked.filePath
      }

      let encoderUsed = encDecision.encoder
      let fallbackUsed = Boolean(encDecision.fallbackReason)
      let fallbackReason = encDecision.fallbackReason

      let attempt = await runWithEncoder(encoderUsed, output)
      if (job.canceled) return canceled()
      // H1：若硬件编码运行失败，自动回退软件编码重试一次
      if (attempt.res.code !== 0 && encDecision.isHardware) {
        const sw = videoCodec === 'hevc' ? 'libx265' : 'libx264'
        fallbackUsed = true
        fallbackReason = `硬件编码器 ${encoderUsed} 执行失败，已自动回退至软件编码 ${sw}`
        encoderUsed = sw
        attempt = await runWithEncoder(sw, output)
      }
      if (job.canceled) return canceled()
      if (attempt.res.code === 0) report(100)

      if (attempt.res.code !== 0) {
        return {
          code: attempt.res.code,
          output,
          stderr: tail(attempt.res.stderr, 2000),
          encoderUsed,
          fallbackUsed,
          fallbackReason,
          elapsedMs: Date.now() - t0,
        }
      }
      return {
        code: 0,
        output,
        dir: path.dirname(output),
        stderr: '',
        encoderUsed,
        fallbackUsed,
        fallbackReason,
        elapsedMs: Date.now() - t0,
      }
    } catch (err) {
      if (job.canceled) return canceled()
      return {
        code: -1,
        output: '',
        stderr: err instanceof Error ? err.message : String(err),
        elapsedMs: Date.now() - t0,
      }
    } finally {
      activeTimelineJob = null
    }
  }
)

/** 在资源管理器中定位文件（仅允许本地绝对路径）。 */
ipcMain.handle('shell:revealFile', async (_e, filePath: string) => {
  if (!filePath || !path.isAbsolute(filePath) || /^[a-z]+:\/\//i.test(filePath)) return false
  shell.showItemInFolder(filePath)
  return true
})

/** 打开录制目录。 */
ipcMain.handle('shell:openRecordings', async () => {
  const cfg = await getActiveStorageConfig()
  const dir = cfg.recordingsDir
  await fs.mkdir(dir, { recursive: true })
  await shell.openPath(dir)
  return dir
})

// ---------------------------------------------------------------- 媒体资产

/**
 * 探测媒体元数据（时长/分辨率/帧率）。
 * 用 ffmpeg -i 解析 stderr，避免额外依赖 ffprobe。
 */
async function probeMedia(filePath: string): Promise<{
  duration: number
  width: number
  height: number
  fps: number
}> {
  const r = await runFfmpeg(['-hide_banner', '-i', filePath])
  const text = r.stderr

  // Duration: 00:00:03.04, start: 0.000000, bitrate: 2401 kb/s
  let duration = 0
  const dm = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  if (dm) {
    duration = Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3])
  }

  // Video: h264 ..., 1920x1080 [SAR 1:1 DAR 16:9], 2401 kb/s, 30 fps
  let width = 0
  let height = 0
  let fps = 0
  const vm = text.match(/Video:.*?(\d{2,5})x(\d{2,5})/)
  if (vm) {
    width = Number(vm[1])
    height = Number(vm[2])
  }
  const fm = text.match(/(\d+(?:\.\d+)?)\s*fps/)
  if (fm) fps = Number(fm[1])

  return { duration, width, height, fps }
}

/**
 * 从视频均匀抽 N 帧，返回 data URL 数组，用于时间线胶片条。
 *
 * 用单次 ffmpeg 调用的 fps 滤镜一次性抽帧，而非 N 次 -ss 寻址
 * （后者每个点都要重新 seek，12 帧约 4 秒；一次调用约 0.3 秒）。
 */
async function extractThumbnails(
  filePath: string,
  count = 12,
  width = 160,
  knownDuration?: number
): Promise<string[]> {
  const cfg = await getActiveStorageConfig()
  const tmpDir = path.join(cfg.cacheDir, `thumb-${randomUUID()}`)
  await fs.mkdir(tmpDir, { recursive: true })
  try {
    const duration =
      knownDuration && knownDuration > 0
        ? knownDuration
        : (await probeMedia(filePath)).duration || 1
    // 目标：在 duration 内均匀取 count 帧
    const fps = count / duration

    const pattern = path.join(tmpDir, 'f%03d.jpg')
    await runFfmpeg([
      '-hide_banner',
      '-i', filePath,
      '-vf', `fps=${fps.toFixed(4)},scale=${width}:-2`,
      '-frames:v', String(count),
      '-q:v', '7',
      '-y', pattern,
    ])

    const files = (await fs.readdir(tmpDir))
      .filter(f => f.endsWith('.jpg'))
      .sort()
      .slice(0, count)

    const results: string[] = []
    for (const f of files) {
      const buf = await fs.readFile(path.join(tmpDir, f))
      results.push(`data:image/jpeg;base64,${buf.toString('base64')}`)
    }
    return results
  } catch {
    return []
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** 按绝对路径读取完整媒体信息 + 缩略图。 */
ipcMain.handle('media:describe', async (_e, filePath: string) => {
  try {
    if (!filePath || !path.isAbsolute(filePath)) {
      throw new Error(`需要绝对路径：${filePath}`)
    }
    const stat = await fs.stat(filePath)
    const meta = await probeMedia(filePath)
    const thumbnails = await extractThumbnails(filePath, 12, 160, meta.duration)
    return {
      ok: true as const,
      path: filePath,
      name: path.basename(filePath, path.extname(filePath)),
      duration: meta.duration,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      size: stat.size,
      thumbnails,
    }
  } catch (err) {
    return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
  }
})

/** 弹出文件选择框导入视频，返回选中文件的描述信息。 */
ipcMain.handle('media:import', async () => {
  const win = BrowserWindow.getAllWindows()[0]
  const picked = await dialog.showOpenDialog(win, {
    title: '导入视频',
    properties: ['openFile'],
    filters: [
      { name: '视频', extensions: ['mp4', 'webm', 'mov', 'mkv', 'avi'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  })
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false as const, canceled: true }
  }
  const filePath = picked.filePaths[0]
  const stat = await fs.stat(filePath)
  const meta = await probeMedia(filePath)
  const thumbnails = await extractThumbnails(filePath, 12, 160, meta.duration)
  return {
    ok: true as const,
    path: filePath,
    name: path.basename(filePath, path.extname(filePath)),
    duration: meta.duration,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    size: stat.size,
    thumbnails,
  }
})

/**
 * 选择背景媒体（EditorBackgroundInspector 的壁纸页签）。
 * 图片 → systemImage，视频 → systemVideo；只回路径，不复制进工程。
 */
ipcMain.handle('media:pickBackground', async () => {
  const win = BrowserWindow.getAllWindows()[0]
  const picked = await dialog.showOpenDialog(win, {
    title: '选择背景媒体',
    properties: ['openFile'],
    filters: [
      { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
      { name: '视频', extensions: ['mp4', 'webm', 'mov', 'mkv'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  })
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false as const, canceled: true }
  }
  const filePath = picked.filePaths[0]
  const kind = /\.(png|jpe?g|webp|gif|bmp)$/i.test(filePath) ? 'image' : 'video'
  return { ok: true as const, kind, path: filePath }
})

/** 列出录制目录下已有的视频（供「最近录制」入口）。 */
ipcMain.handle('media:listRecordings', async () => {
  const cfg = await getActiveStorageConfig()
  const dir = cfg.recordingsDir
  try {
    const names = await fs.readdir(dir)
    const videos = names.filter(n => /\.(mp4|webm)$/i.test(n))
    const items = await Promise.all(
      videos.map(async name => {
        const full = path.join(dir, name)
        const st = await fs.stat(full).catch(() => null)
        if (!st) return null
        return {
          path: full,
          name: path.basename(name, path.extname(name)),
          size: st.size,
          createdAt: st.mtimeMs,
        }
      })
    )
    return items
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
})

/** 用系统默认播放器打开视频（仅允许本地已存在的绝对路径）。 */
ipcMain.handle('shell:openFile', async (_e, filePath: string) => {
  if (!filePath || !path.isAbsolute(filePath) || /^[a-z]+:\/\//i.test(filePath)) return false
  const exists = await fs.stat(filePath).then(s => s.isFile()).catch(() => false)
  if (!exists) return false
  await shell.openPath(filePath)
  return true
})

/** 把外部视频复制进录制目录，让工程引用统一。 */
ipcMain.handle('media:adopt', async (_e, filePath: string) => {
  try {
    if (!path.isAbsolute(filePath)) throw new Error('需要绝对路径')
    const cfg = await getActiveStorageConfig()
    const dir = cfg.recordingsDir
    await fs.mkdir(dir, { recursive: true })
    const already = path.dirname(filePath).toLowerCase() === dir.toLowerCase()
    if (already) return { ok: true as const, path: filePath }

    const ext = path.extname(filePath)
    const base = path.basename(filePath, ext)
    let target = path.join(dir, `${base}${ext}`)
    let n = 1
    while (true) {
      const exists = await fs.stat(target).catch(() => null)
      if (!exists) break
      target = path.join(dir, `${base} (${n})${ext}`)
      n += 1
    }
    await fs.copyFile(filePath, target)
    return { ok: true as const, path: target }
  } catch (err) {
    return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
  }
})

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
}

function tail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(text.length - max)
}

function resolveFfmpegPath(): string {
  // 打包后 ffmpeg 由 extraResources 放到 resources/ffmpeg/ffmpeg.exe，
  // 开发期则直接用 node_modules 里 ffmpeg-static 下载的二进制。
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe')
  }
  return requireFfmpegStatic() || 'ffmpeg'
}

function runFfmpeg(
  args: string[],
  onStderr?: (chunk: string) => void,
  onSpawn?: (proc: ChildProcess) => void
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const bin = resolveFfmpegPath()
    const proc: ChildProcess = spawn(bin, args, { windowsHide: true })
    onSpawn?.(proc)
    let stderr = ''
    proc.stderr?.on('data', (d: Buffer) => {
      stderr = tail(stderr + d.toString(), 65536)
      onStderr?.(d.toString())
    })
    proc.on('close', code => resolve({ code: code ?? -1, stderr }))
    proc.on('error', reject)
  })
}

/** 是否含音频流（决定导出滤镜是否接音频支路）。 */
function hasAudioStream(probeText: string): boolean {
  return /Stream #\d+:\d+.*: Audio:/.test(probeText)
}

// ---------------------------------------------------------------- 存储路径与缓存管理（G6 / G7）

ipcMain.handle('storage:getConfig', async () => {
  return loadStorageConfig({
    uncontrolledWrites: defaultUncontrolledSystemWrites({
      electronUserData: safeGetUserDataPath(),
    }),
  })
})

ipcMain.handle('storage:updateConfig', async (_e, patch: StorageUpdateRequest) => {
  return updateStorageConfig(patch ?? {})
})

ipcMain.handle('storage:pickDirectory', async (_e, defaultPath?: string) => {
  const win = BrowserWindow.getAllWindows()[0]
  const picked = await dialog.showOpenDialog(win, {
    title: '选择存储目录',
    defaultPath: defaultPath && path.isAbsolute(defaultPath) ? defaultPath : undefined,
    properties: ['openDirectory', 'createDirectory'],
  })
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false, canceled: true }
  }
  return { ok: true, path: picked.filePaths[0] }
})

ipcMain.handle('storage:spaceOverview', async () => {
  const cfg = await getActiveStorageConfig()
  return getStorageSpaceOverview(cfg)
})

ipcMain.handle('storage:previewCleanup', async () => {
  const cfg = await getActiveStorageConfig()
  return previewCacheCleanup(cfg)
})

ipcMain.handle('storage:executeCleanup', async (_e, selectedPaths?: string[]) => {
  const cfg = await getActiveStorageConfig()
  return executeCacheCleanup(cfg, selectedPaths)
})

ipcMain.handle('storage:cleanupRecoveryResiduals', async (_e, selectedSessionIds: string[]) => {
  const cfg = await getActiveStorageConfig()
  return cleanupCompletedRecoveryResiduals(cfg, Array.isArray(selectedSessionIds) ? selectedSessionIds : [])
})

// ---------------------------------------------------------------- 工程管理与崩溃恢复（G1 / G2 / G5）

ipcMain.handle(
  'project:save',
  async (
    _e,
    payload: { envelope: DogSCProjectEnvelope; opts?: { packageDir?: string; sessionId?: string } }
  ) => {
    const cfg = await getActiveStorageConfig()
    const res = await saveProject(cfg, payload.envelope, {
      packageDir: payload.opts?.packageDir,
      sessionId: payload.opts?.sessionId ?? activeSessionId,
    })
    if (res.ok && res.packageDir) {
      activeProjectPackageDir = res.packageDir
    }
    mergeActiveProjectProtectedPaths(collectEnvelopeProtectedPaths(payload.envelope))
    return res
  }
)

ipcMain.handle(
  'project:syncProtectedPaths',
  async (_e, paths: string[]) => {
    setActiveProjectProtectedPaths(Array.isArray(paths) ? paths : [])
    return true
  }
)

ipcMain.handle(
  'project:autosave',
  async (
    _e,
    payload: { envelope: DogSCProjectEnvelope; opts: { packageDir?: string; sessionId: string } }
  ) => {
    const cfg = await getActiveStorageConfig()
    const sessionId = payload.opts?.sessionId || activeSessionId
    activeSessionId = sessionId
    const res = await writeAutosave(cfg, payload.envelope, {
      packageDir: payload.opts?.packageDir,
      sessionId,
    })
    if (res.ok && res.autosaveFile) {
      activeProjectPackageDir = path.dirname(res.autosaveFile)
    }
    return res
  }
)

ipcMain.handle(
  'project:open',
  async (_e, payload: { packageDir: string; opts?: { preferAutosave?: boolean } }) => {
    const cfg = await getActiveStorageConfig()
    const res = await openProject(cfg, payload.packageDir, payload.opts)
    if (res.ok && res.packageDir) {
      activeProjectPackageDir = res.packageDir
    }
    if (res.ok && res.envelope) {
      setActiveProjectProtectedPaths(collectEnvelopeProtectedPaths(res.envelope))
    }
    return res
  }
)

ipcMain.handle('project:listRecent', async () => {
  const cfg = await getActiveStorageConfig()
  return listRecentProjects(cfg)
})

ipcMain.handle('project:removeRecent', async (_e, id: string) => {
  const cfg = await getActiveStorageConfig()
  return removeRecentProject(cfg, id)
})

ipcMain.handle(
  'project:relocateProject',
  async (_e, payload: { id: string; newPackageDir: string }) => {
    const cfg = await getActiveStorageConfig()
    return relocateRecentProject(cfg, payload.id, payload.newPackageDir)
  }
)

ipcMain.handle(
  'project:relocateMedia',
  async (_e, payload: { packageDir: string; mediaId: string; newAbsolutePath: string }) => {
    const cfg = await getActiveStorageConfig()
    return relocateProjectMedia(cfg, payload.packageDir, payload.mediaId, payload.newAbsolutePath)
  }
)

ipcMain.handle('project:pickProjectDir', async () => {
  const win = BrowserWindow.getAllWindows()[0]
  const cfg = await getActiveStorageConfig()
  const picked = await dialog.showOpenDialog(win, {
    title: '选择 DogSC 工程目录（.dogscproj）或 project.json',
    defaultPath: cfg.projectsDir,
    properties: ['openDirectory'],
  })
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false, canceled: true }
  }
  return { ok: true, path: picked.filePaths[0] }
})

ipcMain.handle('project:pickRelocateFile', async (_e, kind?: ProjectMediaKind | 'background') => {
  const win = BrowserWindow.getAllWindows()[0]
  const filters =
    kind === 'audio'
      ? [{ name: '音频', extensions: ['m4a', 'mp3', 'wav', 'aac', 'flac', 'ogg'] }]
      : kind === 'image'
        ? [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }]
        : kind === 'background'
          ? [
              { name: '图片或视频', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'webm', 'mov'] },
            ]
          : [{ name: '视频', extensions: ['mp4', 'webm', 'mov', 'mkv', 'avi'] }]
  const picked = await dialog.showOpenDialog(win, {
    title: '重新定位缺失素材',
    properties: ['openFile'],
    filters: [...filters, { name: '所有文件', extensions: ['*'] }],
  })
  if (picked.canceled || picked.filePaths.length === 0) {
    return { ok: false, canceled: true }
  }
  return { ok: true, path: picked.filePaths[0] }
})

ipcMain.handle(
  'project:markClean',
  async (_e, payload: { packageDir: string; sessionId?: string }) => {
    await markSessionClean(payload.packageDir, payload.sessionId ?? activeSessionId)
    if (activeProjectPackageDir === payload.packageDir) {
      activeProjectPackageDir = null
    }
  }
)

// ---------------------------------------------------------------- 统一合成逐帧导出 / 单帧 PNG / 场景预设（C1 / C11 / H3 / H4）

ipcMain.handle('export:beginFramePipe', async (_e, req: FramePipeStartRequest) => {
  try {
    if (!req?.input || !path.isAbsolute(req.input)) {
      return { ok: false, error: '缺少有效输入文件路径' }
    }
    const stat = await fs.stat(req.input).catch(() => null)
    if (!stat || stat.size === 0) {
      return { ok: false, error: `输入文件不存在：${req.input}` }
    }
    let output = req.output ?? ''
    const ext = req.options?.format === 'gif' ? 'gif' : 'mp4'
    if (!output) {
      const cfg = await getActiveStorageConfig()
      await fs.mkdir(cfg.exportsDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
      const win = BrowserWindow.getAllWindows()[0]
      const picked = await dialog.showSaveDialog(win, {
        title: ext === 'gif' ? '导出 GIF 动图' : '导出合成成片',
        defaultPath: path.join(cfg.exportsDir, `DogSC_合成导出_${stamp}.${ext}`),
        filters: [{ name: ext === 'gif' ? 'GIF 动图' : 'MP4 视频', extensions: [ext] }],
      })
      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true }
      }
      output = picked.filePath
    }
    const probe = await runFfmpeg(['-nostdin', '-hide_banner', '-i', req.input])
    const bin = resolveFfmpegPath()
    const videoCodec = req.options?.videoCodec === 'hevc' ? 'hevc' : 'h264'
    const encDecision =
      ext === 'mp4'
        ? await resolveExportVideoEncoder(
            bin,
            videoCodec,
            req.options?.hardwareAccel ?? 'auto',
            Boolean(req.options?.simulateHardwareFailure)
          )
        : { encoder: 'gif-palette', isHardware: false }
    const enrichedReq: FramePipeStartRequest = {
      ...req,
      options: {
        ...(req.options ?? {}),
        resolvedVideoEncoder: encDecision.encoder,
      },
    }
    const started = await beginFramePipeSession(bin, enrichedReq, output, hasAudioStream(probe.stderr))
    return {
      ok: true,
      ...started,
      fallbackUsed: Boolean(encDecision.fallbackReason),
      fallbackReason: encDecision.fallbackReason,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
})

ipcMain.handle(
  'export:writeFramePipe',
  async (_e, payload: { sessionId: string; frame: Uint8Array }) => {
    try {
      return await writeFrameToPipe(payload.sessionId, payload.frame)
    } catch {
      return false
    }
  }
)

ipcMain.handle('export:finishFramePipe', async (_e, sessionId: string) => {
  return finishFramePipeSession(sessionId)
})

ipcMain.handle('export:cancelFramePipe', async (_e, sessionId: string) => {
  return cancelFramePipeSession(sessionId)
})

ipcMain.handle('export:saveFrame', async (_e, req: SaveFrameRequest) => {
  try {
    let targetPath = req.output ?? ''
    if (!targetPath) {
      const cfg = await getActiveStorageConfig()
      await fs.mkdir(cfg.exportsDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
      const win = BrowserWindow.getAllWindows()[0]
      const picked = await dialog.showSaveDialog(win, {
        title: '导出单帧高清图片',
        defaultPath: path.join(cfg.exportsDir, req.defaultName || `DogSC_单帧_${stamp}.png`),
        filters: [{ name: 'PNG 图片', extensions: ['png'] }],
      })
      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true }
      }
      targetPath = picked.filePath
    }
    return await saveSingleFramePng(req, targetPath)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
})

ipcMain.handle('presets:load', async () => {
  const cfg = await getActiveStorageConfig()
  return loadScenePresets(cfg)
})

ipcMain.handle(
  'presets:save',
  async (
    _e,
    input: {
      id?: string
      name: string
      canvasStyle: Record<string, unknown>
      opening?: Record<string, unknown>
      screenMotion?: Record<string, unknown>
    }
  ) => {
    const cfg = await getActiveStorageConfig()
    return saveScenePreset(cfg, input)
  }
)

ipcMain.handle('presets:delete', async (_e, id: string) => {
  const cfg = await getActiveStorageConfig()
  return deleteScenePreset(cfg, id)
})

// ---------------------------------------------------------------- 阶段 3：采集、分轨、硬件编码、悬浮防捕获窗、光标与恢复（A1–A11 / B1）

ipcMain.handle(
  'capture:prepareDisplayMedia',
  async (_e, payload: { sourceId?: string | null; systemAudio?: boolean }) => {
    pendingDisplaySourceId = payload?.sourceId ?? null
    pendingDisplaySystemAudio = Boolean(payload?.systemAudio)
    return { ok: true, sourceId: pendingDisplaySourceId, systemAudio: pendingDisplaySystemAudio }
  }
)

ipcMain.handle('capture:selectRegion', async () => {
  return openRegionSelectorWindow()
})

ipcMain.handle('capture:displays', async () => {
  return screen.getAllDisplays().map(d => ({
    id: String(d.id),
    scaleFactor: d.scaleFactor,
    bounds: d.bounds,
    workArea: d.workArea,
    size: d.size,
  }))
})

ipcMain.handle('capture:probeEncoders', async (_e, opts?: { forceRefresh?: boolean; simulateFailure?: boolean }) => {
  return probeHardwareEncoders(resolveFfmpegPath(), opts)
})

ipcMain.handle(
  'capture:runNativeCapture',
  async (
    _e,
    opts: {
      outputPath?: string
      durationSeconds: number
      fps: 30 | 60
      region?: CaptureRegionRect | null
      sourceMode: 'ddagrab' | 'gdigrab' | 'synthetic4k60'
      preferHardware?: boolean
      simulateHardwareFailure?: boolean
    }
  ) => {
    const cfg = await getActiveStorageConfig()
    await fs.mkdir(cfg.recordingsDir, { recursive: true })
    const outPath =
      opts.outputPath && path.isAbsolute(opts.outputPath)
        ? opts.outputPath
        : path.join(cfg.recordingsDir, `DogSC_HW_${Date.now()}.mp4`)
    return runNativeHardwareCapture(resolveFfmpegPath(), { ...opts, outputPath: outPath })
  }
)

ipcMain.handle(
  'capture:startNativeInteractive',
  async (
    _e,
    opts: {
      outputPath?: string
      fps: 30 | 60
      sourceMode: 'ddagrab' | 'gdigrab'
      displayId?: string
      region?: CaptureRegionRect | null
      preferHardware?: boolean
      simulateHardwareFailure?: boolean
    }
  ) => {
    const cfg = await getActiveStorageConfig()
    const displays = screen.getAllDisplays()
    const targetDisplayId = opts.region?.displayId ?? opts.displayId
    const matchedIdx = targetDisplayId ? displays.findIndex(d => String(d.id) === String(targetDisplayId)) : -1
    if (matchedIdx < 0) return { ok: false, error: '所选显示器已不可用，请重新选择' }
    const dispIdx = matchedIdx
    const disp = displays[dispIdx] ?? screen.getPrimaryDisplay()
    const sf = disp.scaleFactor || 1
    const displayPhysicalBounds = {
      x: Math.round(disp.bounds.x * sf),
      y: Math.round(disp.bounds.y * sf),
      width: Math.max(16, Math.floor((disp.bounds.width * sf) / 2) * 2),
      height: Math.max(16, Math.floor((disp.bounds.height * sf) / 2) * 2),
    }
    return nativeHardwareCaptureManager.startSession(resolveFfmpegPath(), cfg, {
      ...opts,
      displayId: String(disp.id),
      displayIndex: dispIdx,
      displayPhysicalBounds,
    })
  }
)

// Serialize pause/resume/stop for each recorder. Rapid hotkeys must not orphan an encoder.
const captureQueue = new Map<string, Promise<unknown>>()
function queueCapture<T>(id: string, run: () => Promise<T>): Promise<T> {
  const result = (captureQueue.get(id) ?? Promise.resolve()).then(run, run)
  captureQueue.set(id, result)
  const clear = () => { if (captureQueue.get(id) === result) captureQueue.delete(id) }
  void result.then(clear, clear)
  return result
}
ipcMain.handle('capture:nativeStatus', (_e, id: string) => nativeHardwareCaptureManager.status(id))
ipcMain.handle('capture:pauseNativeInteractive', (_e, id: string) =>
  queueCapture(id, () => nativeHardwareCaptureManager.pauseSession(id)))
ipcMain.handle('capture:resumeNativeInteractive', (_e, id: string) =>
  queueCapture(id, () => nativeHardwareCaptureManager.resumeSession(id)))
ipcMain.handle('capture:stopNativeInteractive', (_e, id: string) =>
  queueCapture(id, () => nativeHardwareCaptureManager.stopSession(id)))

ipcMain.handle('capture:analyzeFrames', async (_e, payload: { videoPath: string; targetFps?: number }) => {
  return analyzeCapturedFrameStats(resolveFfmpegPath(), payload.videoPath, payload.targetFps ?? 60)
})

ipcMain.handle(
  'recording:beginChunkSession',
  async (
    _e,
    opts: {
      mode: 'screen' | 'window' | 'region' | 'cameraOnly'
      fps: number
      encoder: string
      region?: CaptureRegionRect | null
    }
  ) => {
    const cfg = await getActiveStorageConfig()
    return recordingChunkManager.beginSession(cfg, opts)
  }
)

ipcMain.handle(
  'recording:appendChunk',
  async (
    _e,
    payload: {
      sessionId: string
      track: RecordingTrackRole
      data: Uint8Array
      activeDurationSec?: number
      minFreeBytes?: number
      simulateDiskFull?: boolean
      simulateDriveLost?: boolean
    }
  ) => {
    return recordingChunkManager.appendChunk(payload.sessionId, payload.track, payload.data, {
      activeDurationSec: payload.activeDurationSec,
      minFreeBytes: payload.minFreeBytes,
      simulateDiskFull: payload.simulateDiskFull,
      simulateDriveLost: payload.simulateDriveLost,
    })
  }
)

ipcMain.handle(
  'recording:updateSessionMeta',
  async (
    _e,
    payload: {
      sessionId: string
      state?: 'recording' | 'paused' | 'completed' | 'partial_failed' | 'interrupted' | 'disk_full' | 'failed'
      pausedMs?: number
      activeDurationSec?: number
      markers?: { id: string; time: number; label: string }[]
      captureFrameSize?: { width: number; height: number } | null
      resolvedRegionCrop?: { x: number; y: number; width: number; height: number } | null
      preCropped?: boolean
    }
  ) => {
    await recordingChunkManager.updateSessionMeta(payload.sessionId, payload)
    return { ok: true }
  }
)

ipcMain.handle(
  'recording:finalizeSession',
  async (
    _e,
    payload: {
      sessionDirOrId: string
      pointerEvents?: unknown[]
      regionCrop?: { x: number; y: number; width: number; height: number } | null
    }
  ) => {
    const cfg = await getActiveStorageConfig()
    return recordingChunkManager.finalizeOrRecoverSession(
      cfg,
      resolveFfmpegPath(),
      payload.sessionDirOrId,
      {
        pointerEvents: payload.pointerEvents,
        regionCrop: payload.regionCrop,
      }
    )
  }
)

ipcMain.handle('recording:listRecoverable', async () => {
  const cfg = await getActiveStorageConfig()
  return recordingChunkManager.listRecoverableSessions(cfg)
})

ipcMain.handle('pointer:start', async (_e, bounds: PointerTargetBounds) => {
  pointerCaptureController.start(bounds)
  return { ok: true }
})

ipcMain.handle('pointer:updateBounds', async (_e, bounds: PointerTargetBounds) => {
  pointerCaptureController.updateBounds(bounds)
  return { ok: true }
})

ipcMain.handle('pointer:pause', async () => {
  pointerCaptureController.pause()
  return { ok: true }
})

ipcMain.handle('pointer:resume', async () => {
  pointerCaptureController.resume()
  return { ok: true }
})

ipcMain.handle('pointer:stop', async () => {
  return pointerCaptureController.stop()
})

ipcMain.handle('floating:openTeleprompter', async (_e, settings: TeleprompterSettings) => {
  return openTeleprompterWindow(settings)
})

ipcMain.handle('floating:closeTeleprompter', async () => {
  closeTeleprompterWindow()
  return { ok: true }
})

ipcMain.handle('floating:openControlBar', async () => {
  const sendCommand = (cmd: 'togglePause' | 'addMarker' | 'stop') => {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows()[0]
    try { win?.webContents.send('recording:controlCommand', cmd) } catch { /* ignore */ }
  }
  return openFloatingControlWindow({
    onTogglePause: () => sendCommand('togglePause'),
    onAddMarker: () => sendCommand('addMarker'),
    onStop: () => sendCommand('stop'),
  })
})

ipcMain.handle('floating:updateControlBar', async (_e, payload: { activeSeconds: number; paused: boolean }) => {
  updateFloatingControlState(payload.activeSeconds, payload.paused)
  return { ok: true }
})

ipcMain.handle('floating:closeControlBar', async () => {
  closeFloatingControlWindow()
  return { ok: true }
})

ipcMain.handle('floating:registerHotkeys', async (_e, hotkeys: GlobalRecordingHotkeys) => {
  const sendCommand = (cmd: 'toggleRecord' | 'togglePause' | 'addMarker') => {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows()[0]
    try { win?.webContents.send('recording:controlCommand', cmd) } catch { /* ignore */ }
  }
  return registerRecordingHotkeys(hotkeys, {
    onToggleRecord: () => sendCommand('toggleRecord'),
    onTogglePause: () => sendCommand('togglePause'),
    onAddMarker: () => sendCommand('addMarker'),
  })
})

ipcMain.handle('floating:unregisterHotkeys', async () => {
  unregisterRecordingHotkeys()
  return { ok: true }
})

ipcMain.handle('floating:diagnostics', async () => {
  return getFloatingWindowDiagnostics()
})

// ---------------------------------------------------------------- Stage 5：受限沙箱 HTML 动效（C10）

ipcMain.handle('effects:renderHtmlFrame', async (_e, req: RenderHtmlEffectRequest) => {
  return renderHtmlEffectFrame(req)
})

ipcMain.handle('effects:testHtmlSandboxSecurity', async () => {
  return testHtmlSandboxSecurity()
})

// ---------------------------------------------------------------- Stage 6：素材库（G3）、跨工程收藏（G4）与真实音频波形（D4）

ipcMain.handle('library:list', async () => {
  return listLibraryAssets()
})

ipcMain.handle(
  'library:add',
  async (
    _e,
    input: {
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
    }
  ) => {
    return addLibraryAsset(input)
  }
)

ipcMain.handle('library:importDialog', async () => {
  const win = BrowserWindow.getAllWindows()[0]
  const picked = await dialog.showOpenDialog(win, {
    title: '导入素材到素材库',
    properties: ['openFile'],
    filters: [
      {
        name: '音视频与图片素材',
        extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'png', 'jpg', 'jpeg', 'webp'],
      },
      { name: '所有文件', extensions: ['*'] },
    ],
  })
  if (picked.canceled || !picked.filePaths[0]) {
    return { ok: false, canceled: true }
  }
  const filePath = picked.filePaths[0]
  const ext = path.extname(filePath).toLowerCase()
  const isImg = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'].includes(ext)
  const isAudio = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus'].includes(ext)
  let duration = 0
  let width = 0
  let height = 0
  let fps = 0
  let hasAudio = isAudio
  if (!isImg) {
    const probe = await runFfmpeg(['-nostdin', '-hide_banner', '-i', filePath]).catch(() => ({
      code: -1,
      stderr: '',
    }))
    const text = probe.stderr || ''
    const durM = text.match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
    if (durM) duration = Number(durM[1]) * 3600 + Number(durM[2]) * 60 + Number(durM[3])
    const sizeM = text.match(/Video:.*?\b(\d{2,5})x(\d{2,5})\b/)
    if (sizeM) {
      width = Number(sizeM[1])
      height = Number(sizeM[2])
    }
    const fpsM = text.match(/(\d+(?:\.\d+)?)\s*fps\b/)
    if (fpsM) fps = Number(fpsM[1])
    hasAudio = /Audio:/.test(text)
  }
  return addLibraryAsset({
    sourcePath: filePath,
    kind: isImg ? 'image' : isAudio ? 'audio' : 'video',
    duration,
    width,
    height,
    fps,
    hasAudio,
  })
})

ipcMain.handle('library:remove', async (_e, id: string) => {
  return removeLibraryAsset(id)
})

ipcMain.handle('favorites:list', async () => {
  return listFavorites()
})

ipcMain.handle(
  'favorites:toggle',
  async (
    _e,
    input: { sourcePath: string; name: string; kind?: LibraryAssetKind | 'preset'; note?: string }
  ) => {
    return toggleFavoriteAsset(input)
  }
)

ipcMain.handle(
  'media:extractWaveform',
  async (_e, payload: { filePath: string; bucketCount?: number }) => {
    return extractAudioWaveformPeaks(resolveFfmpegPath(), payload.filePath, payload.bucketCount ?? 240)
  }
)

// ---------------------------------------------------------------- Stage 7：音频后处理、分离提取与响度检测（E1–E7）

ipcMain.handle('audio:pickBgmFile', async () => {
  const win = BrowserWindow.getAllWindows()[0]
  const picked = await dialog.showOpenDialog(win, {
    title: '选择背景音乐文件',
    properties: ['openFile'],
    filters: [{ name: '音频文件', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'] }],
  })
  if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true }
  return { ok: true, path: picked.filePaths[0], name: path.basename(picked.filePaths[0]) }
})

ipcMain.handle('audio:extractTrack', async (_e, inputPath: string) => {
  try {
    if (!inputPath || !path.isAbsolute(inputPath)) throw new Error('无效源文件路径')
    const st = await fs.stat(inputPath).catch(() => null)
    if (!st || !st.isFile()) throw new Error('源文件不存在')
    const cfg = await getActiveStorageConfig()
    const outDir = path.join(cfg.assetsDir, 'detached')
    await fs.mkdir(outDir, { recursive: true })
    const base = sanitizeFileName(path.basename(inputPath, path.extname(inputPath)))
    const outPath = path.join(outDir, `${base}_audio_${Date.now()}.m4a`)
    const res = await runFfmpeg([
      '-nostdin',
      '-y',
      '-i',
      inputPath,
      '-vn',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      outPath,
    ])
    if (res.code !== 0) {
      return { ok: false, error: tail(res.stderr, 800) || '源文件不包含可分离音轨' }
    }
    const durM = res.stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
    const duration = durM ? Number(durM[1]) * 3600 + Number(durM[2]) * 60 + Number(durM[3]) : 0
    return { ok: true, path: outPath, name: path.basename(outPath), duration }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
})

ipcMain.handle('audio:measureStats', async (_e, filePath: string) => {
  try {
    if (!filePath || !path.isAbsolute(filePath)) throw new Error('路径无效')
    const vol = await runFfmpeg(['-nostdin', '-hide_banner', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'])
    const meanM = vol.stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/)
    const maxM = vol.stderr.match(/max_volume:\s*([-\d.]+)\s*dB/)
    const ln = await runFfmpeg([
      '-nostdin',
      '-hide_banner',
      '-i',
      filePath,
      '-af',
      'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json',
      '-f',
      'null',
      '-',
    ])
    let integratedLufs: number | null = null
    let truePeakDb: number | null = null
    const jsonM = ln.stderr.match(/\{\s*"input_i"[\s\S]*?\}/)
    if (jsonM) {
      try {
        const parsed = JSON.parse(jsonM[0]) as { input_i?: string; input_tp?: string }
        if (parsed.input_i && Number.isFinite(Number(parsed.input_i))) integratedLufs = Number(parsed.input_i)
        if (parsed.input_tp && Number.isFinite(Number(parsed.input_tp))) truePeakDb = Number(parsed.input_tp)
      } catch {
        // ignore parse failure
      }
    }
    return {
      ok: true,
      meanVolumeDb: meanM ? Number(meanM[1]) : null,
      maxVolumeDb: maxM ? Number(maxM[1]) : null,
      integratedLufs,
      truePeakDb,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
})

// ---------------------------------------------------------------- Stage 8：字幕 SRT、离线配音/ASR、AI 助手与 MCP Server（F1–F11）

ipcMain.handle('subtitles:pickImportSrt', async () => {
  const win = BrowserWindow.getAllWindows()[0]
  const picked = await dialog.showOpenDialog(win, {
    title: '导入 SRT 字幕文件',
    properties: ['openFile'],
    filters: [{ name: 'SRT 字幕', extensions: ['srt', 'txt'] }],
  })
  if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true }
  const filePath = picked.filePaths[0]
  try {
    const content = await fs.readFile(filePath, 'utf8')
    return { ok: true, path: filePath, name: path.basename(filePath), content }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
})

ipcMain.handle('subtitles:saveExportSrt', async (_e, payload: { content: string; defaultName?: string; filePath?: string }) => {
  try {
    let target = payload.filePath?.trim()
    if (!target) {
      const win = BrowserWindow.getAllWindows()[0]
      const cfg = await getActiveStorageConfig()
      const picked = await dialog.showSaveDialog(win, {
        title: '导出 SRT 字幕文件',
        defaultPath: path.join(cfg.exportsDir, payload.defaultName || 'subtitles.srt'),
        filters: [{ name: 'SRT 字幕', extensions: ['srt'] }],
      })
      if (picked.canceled || !picked.filePath) return { ok: false, canceled: true }
      target = picked.filePath
    }
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, payload.content, 'utf8')
    return { ok: true, path: target }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
})

ipcMain.handle('ai:listSapiVoices', async () => listWindowsSapiVoices())

ipcMain.handle(
  'ai:synthesizeTts',
  async (_e, req: { text: string; voiceName?: string; rate?: number; volume?: number }) => {
    return synthesizeWindowsTts({
      ...req,
      ffmpegPath: resolveFfmpegPath(),
    })
  }
)

ipcMain.handle(
  'ai:detectSilences',
  async (_e, payload: { mediaPath: string; noiseDb?: number; minDurationSec?: number }) => {
    return detectAudioSilences(resolveFfmpegPath(), payload.mediaPath, {
      noiseDb: payload.noiseDb,
      minDurationSec: payload.minDurationSec,
    })
  }
)

ipcMain.handle('ai:probeLocalAsr', async (_e, commandOverride?: string) => probeLocalAsrStatus(commandOverride))

ipcMain.handle('ai:probeOfflineTranslator', async () => probeOfflineTranslatorStatus())

ipcMain.handle(
  'ai:translateSubtitlesOffline',
  async (_e, req: { texts: string[]; direction: 'zh-en' | 'en-zh'; forceUnconfigured?: boolean }) =>
    translateSubtitlesOffline(req)
)

ipcMain.handle(
  'ai:runLocalAsr',
  async (_e, payload: { mediaPath: string; commandOverride?: string; language?: string }) => {
    return runLocalAsr({
      ffmpegPath: resolveFfmpegPath(),
      mediaPath: payload.mediaPath,
      commandOverride: payload.commandOverride,
      language: payload.language,
    })
  }
)

ipcMain.handle(
  'ai:probeProviders',
  async (_e, overrides?: { codexCommand?: string; antigravityCommand?: string }) => probeAiProviders(overrides)
)

ipcMain.handle(
  'ai:requestProposal',
  async (
    _e,
    req: {
      provider: 'codex' | 'antigravity'
      prompt: string
      projectSummary: Record<string, unknown>
      commandOverride?: string
      timeoutMs?: number
      requestId?: string
    }
  ) => requestAiProviderProposal(req)
)

ipcMain.handle('ai:cancelProposal', async (_e, requestId: string) => ({
  ok: cancelAiProviderRequest(requestId),
}))

const pendingMcpRpc = new Map<
  string,
  { resolve: (val: Record<string, unknown>) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
>()

ipcMain.on(
  'mcp:rendererResponse',
  (_e, payload: { callId: string; ok: boolean; data?: Record<string, unknown>; error?: string }) => {
    const entry = pendingMcpRpc.get(payload.callId)
    if (!entry) return
    pendingMcpRpc.delete(payload.callId)
    clearTimeout(entry.timer)
    if (payload.ok) entry.resolve(payload.data ?? {})
    else entry.reject(new Error(payload.error || '渲染进程执行 MCP 工具失败'))
  }
)

function invokeRendererMcp(action: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows()[0]
  if (!win || win.isDestroyed()) {
    return Promise.reject(new Error('编辑器窗口未就绪，无法执行 MCP 工具'))
  }
  const callId = `mcp_${randomUUID()}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingMcpRpc.delete(callId)
      reject(new Error(`MCP 工具 ${action} 响应超时`))
    }, 15000)
    pendingMcpRpc.set(callId, { resolve, reject, timer })
    win.webContents.send('mcp:rendererRequest', { callId, action, args })
  })
}

const mcpServer = new DogscMcpServer({
  getProjectSummary: () => invokeRendererMcp('get_project_summary'),
  listTracks: () => invokeRendererMcp('list_tracks'),
  proposeEdits: args => invokeRendererMcp('propose_edits', args as unknown as Record<string, unknown>),
  undoLastEdit: args => invokeRendererMcp('undo_last_edit', (args ?? {}) as Record<string, unknown>),
})

ipcMain.handle('mcp:start', async (_e, preferredPort?: number) => mcpServer.start(preferredPort ?? 0))
ipcMain.handle('mcp:stop', async () => {
  await mcpServer.stop()
  return { ok: true }
})
ipcMain.handle('mcp:status', async () => mcpServer.getStatus())
ipcMain.handle('mcp:auditLog', async () => mcpServer.getAuditLog())

// ---------------------------------------------------------------- Stage 9：快捷键与深浅双主题偏好（G8 / G11）
ipcMain.handle('prefs:loadShortcuts', async () => loadShortcutPreferences())
ipcMain.handle('prefs:saveShortcuts', async (_e, prefs: ShortcutPreferences) => saveShortcutPreferences(prefs))
ipcMain.handle('prefs:resetShortcuts', async () => resetShortcutPreferences())
ipcMain.handle('prefs:loadUi', async () => loadUiPreferences())
ipcMain.handle('prefs:saveUi', async (_e, prefs: UiPreferences) => saveUiPreferences(prefs))
