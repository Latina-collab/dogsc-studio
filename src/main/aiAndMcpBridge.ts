/**
 * DogSC Windows — 主进程本地语音识别(F1)、静音分析(F5)、Codex/Antigravity 适配(F6/F7)与 Windows SAPI 配音(F9)
 *
 * 原则：
 *   - 绝不伪造外部模型或未登录云服务的调用结果；
 *   - F9 使用 Windows 原生 System.Speech.Synthesis.SpeechSynthesizer 离线生成真实可听的中文/英文配音；
 *   - F1 优先探测本机真实 ASR CLI/模型（DOGSC_ASR_CMD / models/asr / whisper-cli），无模型时返回真实缺失状态；
 *   - F6 / F7 真实探测本机 codex / antigravity 可执行文件与可配置的本地命令适配器，完整支持超时、取消与未登录错误上报。
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { loadStorageConfig } from './storageConfig'

const execFileAsync = promisify(execFile)

export interface SapiVoiceInfo {
  name: string
  culture: string
}

export interface TtsSynthesizeRequest {
  text: string
  voiceName?: string
  rate?: number // -10 .. 10
  volume?: number // 0 .. 100
  ffmpegPath: string
}

export interface TtsSynthesizeResult {
  ok: boolean
  outputPath?: string
  duration?: number
  voiceName?: string
  engine: 'windows-sapi'
  error?: string
}

export interface LocalAsrStatus {
  available: boolean
  backend: string | null
  commandPath: string | null
  modelDir: string
  detectedModels: string[]
  message: string
}

export interface LocalAsrRunResult {
  ok: boolean
  backend?: string
  elapsedMs: number
  entries?: { id: string; startTime: number; endTime: number; text: string }[]
  rawOutput?: string
  error?: string
}

export interface SilenceInterval {
  start: number
  end: number
  duration: number
}

export interface AiProviderStatus {
  id: 'codex' | 'antigravity'
  name: string
  available: boolean
  cliCommand: string | null
  installedAppPath: string | null
  mode: 'cli-configured' | 'cli-detected' | 'app-only-no-cli' | 'not-found'
  message: string
}

export interface AiProviderRequest {
  provider: 'codex' | 'antigravity'
  prompt: string
  projectSummary: Record<string, unknown>
  /** 可选覆盖命令（如用户在设置中配置本机 CLI 或测试适配器） */
  commandOverride?: string
  timeoutMs?: number
  requestId?: string
}

export interface AiProviderResponse {
  ok: boolean
  provider: 'codex' | 'antigravity'
  code?: 'OK' | 'UNAVAILABLE' | 'UNAUTHENTICATED' | 'TIMEOUT' | 'CANCELED' | 'INVALID_JSON' | 'EXEC_ERROR'
  elapsedMs: number
  commandUsed?: string
  proposal?: {
    id: string
    source: 'codex' | 'antigravity'
    title: string
    description: string
    commands: unknown[]
    createdAt: number
  }
  rawStdout?: string
  rawStderr?: string
  error?: string
}

const activeAiProcesses = new Map<string, ChildProcess>()

// ---------------------------------------------------------------- 工具函数

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

async function whichCommand(cmd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('where.exe', [cmd], { timeout: 3000 })
    const first = stdout
      .split(/\r?\n/)
      .map(s => s.trim())
      .find(Boolean)
    return first || null
  } catch {
    return null
  }
}

async function probeMediaDuration(ffmpegPath: string, filePath: string): Promise<number> {
  return new Promise(resolve => {
    const proc = spawn(ffmpegPath, ['-hide_banner', '-i', filePath], { windowsHide: true })
    let err = ''
    proc.stderr.on('data', d => { err += d.toString() })
    proc.on('close', () => {
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err)
      if (!m) return resolve(0)
      resolve(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]))
    })
    proc.on('error', () => resolve(0))
  })
}

// ---------------------------------------------------------------- F9: Windows SAPI 真实离线配音

export async function listWindowsSapiVoices(): Promise<{ ok: boolean; voices: SapiVoiceInfo[]; error?: string }> {
  const script = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$list = @($s.GetInstalledVoices() | ForEach-Object { @{ name = $_.VoiceInfo.Name; culture = $_.VoiceInfo.Culture.Name } })
$list | ConvertTo-Json -Compress
`
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 10000, windowsHide: true }
    )
    const trimmed = stdout.trim()
    if (!trimmed) return { ok: true, voices: [] }
    const parsed = JSON.parse(trimmed)
    const arr = Array.isArray(parsed) ? parsed : [parsed]
    const voices: SapiVoiceInfo[] = arr
      .filter((v): v is { name: string; culture: string } => Boolean(v && typeof v.name === 'string'))
      .map(v => ({ name: v.name, culture: v.culture || '' }))
    return { ok: true, voices }
  } catch (err) {
    return { ok: false, voices: [], error: `枚举 Windows 语音引擎失败：${err instanceof Error ? err.message : String(err)}` }
  }
}

export async function synthesizeWindowsTts(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
  const text = (req.text || '').trim()
  if (!text) {
    return { ok: false, engine: 'windows-sapi', error: '配音文案不能为空' }
  }

  const { config } = await loadStorageConfig()
  const ttsDir = path.join(config.assetsDir, 'tts')
  await fs.mkdir(ttsDir, { recursive: true })

  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  const tmpWav = path.join(os.tmpdir(), `dogsc-tts-${stamp}.wav`)
  const outM4a = path.join(ttsDir, `voiceover_${stamp}.m4a`)
  const rate = Math.max(-10, Math.min(10, Math.round(req.rate ?? 0)))
  const volume = Math.max(10, Math.min(100, Math.round(req.volume ?? 100)))

  // 通过 UTF-8 临时文本文件传参，杜绝命令行转义或中文乱码
  const tmpTxt = path.join(os.tmpdir(), `dogsc-tts-${stamp}.txt`)
  await fs.writeFile(tmpTxt, text, 'utf8')

  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voiceReq = $env:DOGSC_TTS_VOICE
if ($voiceReq) {
  $synth.SelectVoice($voiceReq)
} else {
  $zh = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh*' } | Select-Object -First 1
  if ($zh) { $synth.SelectVoice($zh.VoiceInfo.Name) }
}
$synth.Rate = [int]$env:DOGSC_TTS_RATE
$synth.Volume = [int]$env:DOGSC_TTS_VOL
$text = Get-Content -LiteralPath $env:DOGSC_TTS_TXT -Raw -Encoding UTF8
$synth.SetOutputToWaveFile($env:DOGSC_TTS_WAV)
$synth.Speak($text)
$synth.Dispose()
Write-Output $synth.Voice.Name
`
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        timeout: 30000,
        windowsHide: true,
        env: {
          ...process.env,
          DOGSC_TTS_VOICE: req.voiceName || '',
          DOGSC_TTS_RATE: String(rate),
          DOGSC_TTS_VOL: String(volume),
          DOGSC_TTS_TXT: tmpTxt,
          DOGSC_TTS_WAV: tmpWav,
        },
      }
    )

    if (!(await fileExists(tmpWav))) {
      return { ok: false, engine: 'windows-sapi', error: '语音合成未生成有效音频文件' }
    }

    // 使用内置 FFmpeg 转码为 48kHz 立体声 M4A，完美兼容后续多轨混音导出
    await new Promise<void>((resolve, reject) => {
      const ff = spawn(
        req.ffmpegPath,
        [
          '-hide_banner',
          '-nostdin',
          '-y',
          '-i',
          tmpWav,
          '-ar',
          '48000',
          '-ac',
          '2',
          '-c:a',
          'aac',
          '-b:a',
          '160k',
          outM4a,
        ],
        { windowsHide: true }
      )
      let stderr = ''
      ff.stderr.on('data', d => { stderr += d.toString() })
      ff.on('error', reject)
      ff.on('close', code => {
        if (code === 0) resolve()
        else reject(new Error(`FFmpeg 转码配音失败 (${code}): ${stderr.slice(-240)}`))
      })
    })

    const duration = await probeMediaDuration(req.ffmpegPath, outM4a)
    if (duration <= 0.05) {
      return { ok: false, engine: 'windows-sapi', error: '生成的配音时长为 0，请检查文案内容' }
    }

    return {
      ok: true,
      outputPath: outM4a,
      duration: Number(duration.toFixed(3)),
      voiceName: stdout.trim() || req.voiceName || 'Windows SAPI',
      engine: 'windows-sapi',
    }
  } catch (err) {
    return {
      ok: false,
      engine: 'windows-sapi',
      error: `离线配音合成失败：${err instanceof Error ? err.message : String(err)}`,
    }
  } finally {
    await fs.rm(tmpTxt, { force: true }).catch(() => {})
    await fs.rm(tmpWav, { force: true }).catch(() => {})
  }
}

// ---------------------------------------------------------------- F5: FFmpeg 静音区间检测

export async function detectAudioSilences(
  ffmpegPath: string,
  mediaPath: string,
  opts?: { noiseDb?: number; minDurationSec?: number }
): Promise<{ ok: boolean; silences: SilenceInterval[]; error?: string }> {
  const noiseDb = Number.isFinite(opts?.noiseDb) ? Number(opts?.noiseDb) : -35
  const minDur = Number.isFinite(opts?.minDurationSec) ? Math.max(0.15, Number(opts?.minDurationSec)) : 0.45

  return new Promise(resolve => {
    const proc = spawn(
      ffmpegPath,
      [
        '-hide_banner',
        '-nostdin',
        '-i',
        mediaPath,
        '-af',
        `silencedetect=noise=${noiseDb}dB:d=${minDur}`,
        '-f',
        'null',
        '-',
      ],
      { windowsHide: true }
    )
    let stderr = ''
    proc.stderr.on('data', d => { stderr += d.toString() })
    proc.on('error', err => resolve({ ok: false, silences: [], error: err.message }))
    proc.on('close', () => {
      const silences: SilenceInterval[] = []
      let currentStart: number | null = null
      for (const line of stderr.split(/\r?\n/)) {
        const ms = /silence_start:\s*([0-9.]+)/.exec(line)
        if (ms) {
          currentStart = Number(ms[1])
          continue
        }
        const me = /silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/.exec(line)
        if (me) {
          const end = Number(me[1])
          const duration = Number(me[2])
          const start = currentStart !== null ? currentStart : Math.max(0, end - duration)
          if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
            silences.push({
              start: Number(start.toFixed(3)),
              end: Number(end.toFixed(3)),
              duration: Number(duration.toFixed(3)),
            })
          }
          currentStart = null
        }
      }
      resolve({ ok: true, silences })
    })
  })
}

// ---------------------------------------------------------------- F1: 本地离线语音识别探针与适配器

/** R11：按优先级查找项目隔离目录（DOGSC_MODELS_DIR 或 dataRoot\models）中的本地离线模型与轻量 Python 运行环境。 */
async function resolveBundledOfflineModelsRoot(dataRoot: string): Promise<{
  modelsRoot: string | null
  pythonExe: string | null
  asrModelDir: string | null
  argosPackagesDir: string | null
}> {
  const explicitOverride = process.env.DOGSC_MODELS_DIR?.trim()
  const candidates = explicitOverride
    ? [explicitOverride]
    : [path.join(dataRoot, 'models')]

  for (const root of candidates) {
    const py = path.join(root, '.venv', 'Scripts', 'python.exe')
    const asrDir = path.join(root, 'asr', 'faster-whisper-tiny')
    const argosDir = path.join(root, 'argos-packages')
    const hasPy = await fileExists(py)
    const hasAsr = await fileExists(path.join(asrDir, 'model.bin'))
    const hasArgos = await fileExists(argosDir)
    if (hasPy || hasAsr || hasArgos) {
      return {
        modelsRoot: root,
        pythonExe: hasPy ? py : null,
        asrModelDir: hasAsr ? asrDir : null,
        argosPackagesDir: hasArgos ? argosDir : null,
      }
    }
  }
  return { modelsRoot: null, pythonExe: null, asrModelDir: null, argosPackagesDir: null }
}

async function resolveRunnerScript(fileName: string): Promise<string | null> {
  const candidates = [
    path.resolve(__dirname, '..', '..', 'scripts', fileName),
    path.resolve(process.cwd(), 'scripts', fileName),
    process.resourcesPath ? path.resolve(process.resourcesPath, 'scripts', fileName) : '',
  ].filter(Boolean)
  for (const p of candidates) {
    if (await fileExists(p)) return p
  }
  return null
}

export async function probeLocalAsrStatus(commandOverride?: string): Promise<LocalAsrStatus> {
  const { config } = await loadStorageConfig()
  const modelDir = path.join(config.dataRoot, 'models', 'asr')
  let detectedModels: string[] = []
  try {
    const items = await fs.readdir(modelDir)
    detectedModels = items.filter(f => /\.(bin|onnx|gguf|pt|model)$/i.test(f))
  } catch {
    detectedModels = []
  }

  const configured = (commandOverride || process.env.DOGSC_ASR_CMD || '').trim()
  if (configured) {
    return {
      available: true,
      backend: 'configured-local-asr',
      commandPath: configured,
      modelDir,
      detectedModels,
      message: `已配置本地离线 ASR 命令：${configured}`,
    }
  }

  // R11：优先探测项目隔离目录中已安装的 faster-whisper 离线轻量模型
  const bundled = await resolveBundledOfflineModelsRoot(config.dataRoot)
  if (bundled.pythonExe && bundled.asrModelDir) {
    const runner = await resolveRunnerScript('local-asr-runner.py')
    if (runner) {
      return {
        available: true,
        backend: 'faster-whisper-local-offline',
        commandPath: `"${bundled.pythonExe}" "${runner}" "${bundled.asrModelDir}" {input} {lang}`,
        modelDir: bundled.asrModelDir,
        detectedModels: ['faster-whisper-tiny (CTranslate2 int8)'],
        message: `已就绪本地离线语音识别模型：faster-whisper-tiny（${bundled.asrModelDir}，支持完全断网转写）`,
      }
    }
  }

  for (const bin of ['whisper-cli', 'whisper', 'faster-whisper', 'sherpa-onnx-offline']) {
    const found = await whichCommand(bin)
    if (found) {
      return {
        available: detectedModels.length > 0 || bin !== 'whisper-cli',
        backend: bin,
        commandPath: found,
        modelDir,
        detectedModels,
        message:
          detectedModels.length > 0 || bin !== 'whisper-cli'
            ? `已检测到本地语音识别工具：${bin}（${found}）`
            : `检测到 ${bin}，但模型目录 ${modelDir} 尚无离线权重文件（.bin/.onnx）`,
      }
    }
  }

  return {
    available: false,
    backend: null,
    commandPath: null,
    modelDir,
    detectedModels,
    message: `未检测到本地语音识别模型或 CLI（whisper-cli / faster-whisper）。可将离线模型放入 ${modelDir}，或配置本地 ASR 命令后断网使用。`,
  }
}

export async function runLocalAsr(opts: {
  ffmpegPath: string
  mediaPath: string
  commandOverride?: string
  language?: string
}): Promise<LocalAsrRunResult> {
  const t0 = Date.now()
  const status = await probeLocalAsrStatus(opts.commandOverride)
  if (!status.available || !status.commandPath) {
    return {
      ok: false,
      elapsedMs: Date.now() - t0,
      error: status.message,
    }
  }

  const tmpWav = path.join(os.tmpdir(), `dogsc-asr-${Date.now()}.wav`)
  try {
    // 统一抽取 16kHz 单声道 WAV 供本地 ASR 引擎离线读取
    await new Promise<void>((resolve, reject) => {
      const ff = spawn(
        opts.ffmpegPath,
        ['-hide_banner', '-nostdin', '-y', '-i', opts.mediaPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', tmpWav],
        { windowsHide: true }
      )
      let err = ''
      ff.stderr.on('data', d => { err += d.toString() })
      ff.on('error', reject)
      ff.on('close', c => (c === 0 ? resolve() : reject(new Error(`抽取 ASR 音频失败：${err.slice(-200)}`))))
    })

    const cmdLine = status.commandPath
      .replace(/\{input\}/gi, `"${tmpWav}"`)
      .replace(/\{lang\}/gi, opts.language || 'zh')

    const { stdout } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      const isCustomTemplate = /\{input\}/i.test(status.commandPath!) || /\s/.test(status.commandPath!)
      const child = isCustomTemplate
        ? spawn(cmdLine, {
            shell: true,
            windowsHide: true,
            env: {
              ...process.env,
              HF_HUB_OFFLINE: '1',
              TRANSFORMERS_OFFLINE: '1',
              PYTHONUTF8: '1',
              PYTHONIOENCODING: 'utf-8',
            },
          })
        : spawn(status.commandPath!, [tmpWav, '--language', opts.language || 'zh'], {
            windowsHide: true,
            env: {
              ...process.env,
              HF_HUB_OFFLINE: '1',
              TRANSFORMERS_OFFLINE: '1',
              PYTHONUTF8: '1',
              PYTHONIOENCODING: 'utf-8',
            },
          })
      let out = ''
      let err = ''
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error('本地语音识别执行超时（120 秒）'))
      }, 120000)
      child.stdout.on('data', d => { out += d.toString() })
      child.stderr.on('data', d => { err += d.toString() })
      child.on('error', e => { clearTimeout(timer); reject(e) })
      child.on('close', code => {
        clearTimeout(timer)
        if (code === 0) resolve({ stdout: out, stderr: err })
        else reject(new Error(`本地 ASR 退出码 ${code}：${err.slice(-300) || out.slice(-300)}`))
      })
    })

    const trimmed = stdout.trim()
    if (!trimmed) {
      return {
        ok: false,
        backend: status.backend || 'local-asr',
        elapsedMs: Date.now() - t0,
        error: '本地语音识别未返回任何输出，已拒绝当作空字幕成功',
      }
    }
    let entries: { id: string; startTime: number; endTime: number; text: string }[] = []
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed)
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.segments)
          ? parsed.segments
          : Array.isArray(parsed.entries)
            ? parsed.entries
            : null
      if (!list) {
        return {
          ok: false,
          backend: status.backend || 'local-asr',
          elapsedMs: Date.now() - t0,
          rawOutput: trimmed.slice(-300),
          error: '本地语音识别 JSON 缺少有效 entries/segments 数组，已拒绝当作空字幕成功',
        }
      }
      entries = list
        .map((it: Record<string, unknown>, idx: number) => ({
          id: `asr_${idx + 1}`,
          startTime: Number(it.startTime ?? it.start ?? 0),
          endTime: Number(it.endTime ?? it.end ?? 0),
          text: String(it.text ?? '').trim(),
        }))
        .filter((e: { startTime: number; endTime: number; text: string }) => e.text.length > 0 && e.endTime > e.startTime)
    } else {
      // R11：非预期文本输出绝不能伪装为空字幕成功
      return {
        ok: false,
        backend: status.backend || 'local-asr',
        elapsedMs: Date.now() - t0,
        rawOutput: trimmed.slice(-300),
        error: `本地语音识别返回了无法解析的非预期格式输出（${trimmed.slice(0, 80)}），已拒绝当作空字幕成功`,
      }
    }
    return {
      ok: true,
      backend: status.backend || 'local-asr',
      elapsedMs: Date.now() - t0,
      entries,
      rawOutput: trimmed,
    }
  } catch (err) {
    return {
      ok: false,
      backend: status.backend || undefined,
      elapsedMs: Date.now() - t0,
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    await fs.rm(tmpWav, { force: true }).catch(() => {})
  }
}

// ---------------------------------------------------------------- F2 / R11: 本地离线神经翻译（Argos Translate / OpenNMT，绝无伪前缀）

export interface OfflineTranslatorStatus {
  available: boolean
  backend: string | null
  packagesDir: string | null
  installedDirections: ('zh-en' | 'en-zh')[]
  message: string
}

export async function probeOfflineTranslatorStatus(): Promise<OfflineTranslatorStatus> {
  const { config } = await loadStorageConfig()
  const bundled = await resolveBundledOfflineModelsRoot(config.dataRoot)
  const runner = await resolveRunnerScript('local-translate-runner.py')
  if (!bundled.pythonExe || !bundled.argosPackagesDir || !runner) {
    return {
      available: false,
      backend: null,
      packagesDir: bundled.argosPackagesDir,
      installedDirections: [],
      message: '未检测到本地离线翻译模型（Argos zh↔en 语言包）。请安装本地离线翻译模型后再执行双语翻译（绝不返回伪前缀占位文本）。',
    }
  }
  const dirs = await fs.readdir(bundled.argosPackagesDir).catch(() => [] as string[])
  const installedDirections: ('zh-en' | 'en-zh')[] = []
  if (dirs.some(d => /zh[_-]en/i.test(d))) installedDirections.push('zh-en')
  if (dirs.some(d => /en[_-]zh/i.test(d))) installedDirections.push('en-zh')
  if (installedDirections.length === 0) {
    return {
      available: false,
      backend: 'argostranslate-local',
      packagesDir: bundled.argosPackagesDir,
      installedDirections: [],
      message: `目录 ${bundled.argosPackagesDir} 中尚未安装 zh↔en 离线语言包。`,
    }
  }
  return {
    available: true,
    backend: 'argostranslate-local-offline',
    packagesDir: bundled.argosPackagesDir,
    installedDirections,
    message: `本地离线神经翻译就绪（${installedDirections.join(' / ')}，${bundled.argosPackagesDir}）`,
  }
}

export async function translateSubtitlesOffline(req: {
  texts: string[]
  direction: 'zh-en' | 'en-zh'
  forceUnconfigured?: boolean
}): Promise<{
  ok: boolean
  backend?: string
  direction: 'zh-en' | 'en-zh'
  translations?: string[]
  elapsedMs: number
  error?: string
}> {
  const t0 = Date.now()
  if (req.forceUnconfigured) {
    return {
      ok: false,
      direction: req.direction,
      elapsedMs: Date.now() - t0,
      error: '未配置本地离线翻译模型，无法执行翻译（已阻止回退 [EN]/[中文] 伪前缀）。',
    }
  }
  const { config } = await loadStorageConfig()
  const status = await probeOfflineTranslatorStatus()
  if (!status.available || !status.packagesDir || !status.installedDirections.includes(req.direction)) {
    return {
      ok: false,
      direction: req.direction,
      elapsedMs: Date.now() - t0,
      error: status.message,
    }
  }
  const bundled = await resolveBundledOfflineModelsRoot(config.dataRoot)
  const runner = await resolveRunnerScript('local-translate-runner.py')
  if (!bundled.pythonExe || !runner) {
    return {
      ok: false,
      direction: req.direction,
      elapsedMs: Date.now() - t0,
      error: '未找到本地离线翻译 Python 运行环境',
    }
  }

  return new Promise(resolve => {
    const child = spawn(bundled.pythonExe!, [runner, status.packagesDir!], {
      windowsHide: true,
      env: {
        ...process.env,
        ARGOS_PACKAGES_DIR: status.packagesDir!,
        HF_HUB_OFFLINE: '1',
        TRANSFORMERS_OFFLINE: '1',
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
      },
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      resolve({
        ok: false,
        backend: status.backend || undefined,
        direction: req.direction,
        elapsedMs: Date.now() - t0,
        error: '本地离线翻译超时（60 秒）',
      })
    }, 60000)

    child.stdout.on('data', d => { stdout += d.toString('utf8') })
    child.stderr.on('data', d => { stderr += d.toString('utf8') })
    child.on('error', err => {
      clearTimeout(timer)
      resolve({
        ok: false,
        backend: status.backend || undefined,
        direction: req.direction,
        elapsedMs: Date.now() - t0,
        error: `启动本地离线翻译进程失败：${err.message}`,
      })
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (code !== 0) {
        return resolve({
          ok: false,
          backend: status.backend || undefined,
          direction: req.direction,
          elapsedMs: Date.now() - t0,
          error: `本地离线翻译失败 (${code})：${stderr.slice(-300) || stdout.slice(-200)}`,
        })
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as { ok?: boolean; translations?: string[] }
        if (!parsed.ok || !Array.isArray(parsed.translations) || parsed.translations.length !== req.texts.length) {
          throw new Error('翻译输出长度与输入不匹配')
        }
        resolve({
          ok: true,
          backend: status.backend || 'argostranslate-local-offline',
          direction: req.direction,
          translations: parsed.translations,
          elapsedMs: Date.now() - t0,
        })
      } catch (err) {
        resolve({
          ok: false,
          backend: status.backend || undefined,
          direction: req.direction,
          elapsedMs: Date.now() - t0,
          error: `解析离线翻译结果失败：${err instanceof Error ? err.message : String(err)}`,
        })
      }
    })

    try {
      child.stdin.write(JSON.stringify({ texts: req.texts, direction: req.direction }), 'utf8')
      child.stdin.end()
    } catch {
      // ignore
    }
  })
}

// ---------------------------------------------------------------- F6 / F7: Codex & Antigravity 真实探针与命令适配器

// A normal Explorer launch does not inherit the Codex desktop app's PATH.
async function desktopCodexCli(): Promise<string | null> {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return null
  try {
    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const { stdout } = await execFileAsync(powershell, [
      '-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation',
    ], { timeout: 5000, windowsHide: true })
    const location = stdout.trim()
    if (!path.isAbsolute(location)) return null
    const exe = path.join(location, 'app', 'resources', 'codex.exe')
    return await fileExists(exe) ? exe : null
  } catch { return null }
}

export async function probeAiProviders(overrides?: {
  codexCommand?: string
  antigravityCommand?: string
}): Promise<AiProviderStatus[]> {
  const codexCustom = (overrides?.codexCommand || process.env.DOGSC_CODEX_CMD || '').trim()
  const agyCustom = (overrides?.antigravityCommand || process.env.DOGSC_ANTIGRAVITY_CMD || '').trim()

  const codexBin = codexCustom ? null : (await whichCommand('codex')) || (await desktopCodexCli())
  const agyBin = agyCustom ? null : (await whichCommand('agy')) || (await whichCommand('antigravity'))

  const agyGuiPath = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'Antigravity.exe')
  const hasAgyGui = Boolean(process.env.LOCALAPPDATA) && (await fileExists(agyGuiPath))

  const codexStatus: AiProviderStatus = codexCustom
    ? {
        id: 'codex',
        name: 'Codex 助手',
        available: true,
        cliCommand: codexCustom,
        installedAppPath: null,
        mode: 'cli-configured',
        message: `已配置本地 Codex 命令适配器：${codexCustom}`,
      }
    : codexBin
      ? {
          id: 'codex',
          name: 'Codex 助手',
          available: true,
          cliCommand: codexBin,
          installedAppPath: codexBin,
          mode: 'cli-detected',
          message: `已检测到本机 Codex CLI：${codexBin}`,
        }
      : {
          id: 'codex',
          name: 'Codex 助手',
          available: false,
          cliCommand: null,
          installedAppPath: null,
          mode: 'not-found',
          message: '没有检测到可用的 Codex 命令行。可安装并登录 Codex CLI，或在上方填入本机可执行命令后调用。',
        }

  const agyStatus: AiProviderStatus = agyCustom
    ? {
        id: 'antigravity',
        name: 'Antigravity 助手',
        available: true,
        cliCommand: agyCustom,
        installedAppPath: hasAgyGui ? agyGuiPath : null,
        mode: 'cli-configured',
        message: `已配置本地 Antigravity 命令适配器：${agyCustom}`,
      }
    : agyBin
      ? {
          id: 'antigravity',
          name: 'Antigravity 助手',
          available: true,
          cliCommand: agyBin,
          installedAppPath: hasAgyGui ? agyGuiPath : agyBin,
          mode: 'cli-detected',
          message: `已检测到本机 Antigravity CLI：${agyBin}`,
        }
      : hasAgyGui
        ? {
            id: 'antigravity',
            name: 'Antigravity 助手',
            available: false,
            cliCommand: null,
            installedAppPath: agyGuiPath,
            mode: 'app-only-no-cli',
            message: `检测到桌面应用 ${agyGuiPath}，但未检测到非交互式 agy CLI（可通过 MCP 接口接入或在上方配置本地命令适配器）。`,
          }
        : {
            id: 'antigravity',
            name: 'Antigravity 助手',
            available: false,
            cliCommand: null,
            installedAppPath: null,
            mode: 'not-found',
            message: '当前机器未检测到 agy / antigravity CLI。可通过本机 MCP 接口接入或配置本地命令适配器。',
          }

  return [codexStatus, agyStatus]
}

export function cancelAiProviderRequest(requestId: string): boolean {
  const proc = activeAiProcesses.get(requestId)
  if (!proc) return false
  activeAiProcesses.delete(requestId)
  try {
    proc.kill('SIGKILL')
  } catch {
    // ignore
  }
  return true
}

export async function requestAiProviderProposal(req: AiProviderRequest): Promise<AiProviderResponse> {
  const t0 = Date.now()
  const requestId = req.requestId || `ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const timeoutMs = Math.max(1000, Math.min(180000, req.timeoutMs ?? 45000))

  const statuses = await probeAiProviders({
    codexCommand: req.provider === 'codex' ? req.commandOverride : undefined,
    antigravityCommand: req.provider === 'antigravity' ? req.commandOverride : undefined,
  })
  const st = statuses.find(s => s.id === req.provider)
  if (!st || !st.available || !st.cliCommand) {
    return {
      ok: false,
      provider: req.provider,
      code: 'UNAVAILABLE',
      elapsedMs: Date.now() - t0,
      error: st?.message || `${req.provider} 不可用`,
    }
  }

  const nativeCodex = st.mode === 'cli-detected' && req.provider === 'codex' && /\.exe$/i.test(st.cliCommand)
  const payload = JSON.stringify({
    ...(nativeCodex ? { instructions: '只提出编辑建议。不要读写文件或使用工具。仅输出 JSON 对象，包含 title、description、commands 数组。命令如 {type:"addSubtitle",text,startTime,endTime}，时间单位为秒。' } : {}),
    provider: req.provider,
    prompt: req.prompt,
    projectSummary: req.projectSummary,
  })

  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let canceled = false

    const child = spawn(st.cliCommand!, nativeCodex
      ? ['exec', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check', '-'] : [], {
      shell: !nativeCodex,
      windowsHide: true,
      env: {
        ...process.env,
        DOGSC_AI_PROVIDER: req.provider,
      },
    })
    child.stdin.on('error', () => { /* Early exit is reported by close. */ })
    activeAiProcesses.set(requestId, child)

    const timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }, timeoutMs)

    child.stdout.on('data', d => { stdout += d.toString() })
    child.stderr.on('data', d => { stderr += d.toString() })

    child.on('error', err => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      activeAiProcesses.delete(requestId)
      resolve({
        ok: false,
        provider: req.provider,
        code: 'EXEC_ERROR',
        elapsedMs: Date.now() - t0,
        commandUsed: st.cliCommand!,
        error: `启动 ${st.name} 进程失败：${err.message}`,
      })
    })

    child.on('close', (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const wasActive = activeAiProcesses.delete(requestId)
      if (!wasActive && !timedOut) canceled = true

      if (timedOut) {
        return resolve({
          ok: false,
          provider: req.provider,
          code: 'TIMEOUT',
          elapsedMs: Date.now() - t0,
          commandUsed: st.cliCommand!,
          rawStdout: stdout.slice(-500),
          rawStderr: stderr.slice(-500),
          error: `${st.name} 请求超时（${timeoutMs}ms），已中止且未修改工程`,
        })
      }
      if (canceled || signal === 'SIGKILL') {
        return resolve({
          ok: false,
          provider: req.provider,
          code: 'CANCELED',
          elapsedMs: Date.now() - t0,
          commandUsed: st.cliCommand!,
          error: `${st.name} 请求已取消，工程未改动`,
        })
      }

      const combinedErr = `${stderr}\n${stdout}`.toLowerCase()
      if (code !== 0) {
        const isUnauth =
          combinedErr.includes('not logged in') ||
          combinedErr.includes('unauthenticated') ||
          combinedErr.includes('api key') ||
          combinedErr.includes('401') ||
          combinedErr.includes('登录')
        return resolve({
          ok: false,
          provider: req.provider,
          code: isUnauth ? 'UNAUTHENTICATED' : 'EXEC_ERROR',
          elapsedMs: Date.now() - t0,
          commandUsed: st.cliCommand!,
          rawStdout: stdout.slice(-500),
          rawStderr: stderr.slice(-500),
          error: isUnauth
            ? `${st.name} 未登录或缺少认证凭据，请先完成本机认证后重试`
            : `${st.name} 返回非零退出码 (${code})：${(stderr || stdout).trim().slice(-280)}`,
        })
      }

      try {
        // 提取最后一段 JSON 对象
        const trimmed = stdout.trim()
        const jsonStart = trimmed.indexOf('{')
        const jsonEnd = trimmed.lastIndexOf('}')
        if (jsonStart < 0 || jsonEnd <= jsonStart) {
          throw new Error('输出中未找到 JSON 结构')
        }
        const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>
        const commands = Array.isArray(parsed.commands) ? parsed.commands : []
        if (commands.length === 0) {
          throw new Error('返回 JSON 缺少非空 commands 数组')
        }
        resolve({
          ok: true,
          provider: req.provider,
          code: 'OK',
          elapsedMs: Date.now() - t0,
          commandUsed: st.cliCommand!,
          rawStdout: stdout.slice(-500),
          proposal: {
            id: `prop_${req.provider}_${Date.now()}`,
            source: req.provider,
            title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : `${st.name} 编辑建议`,
            description: typeof parsed.description === 'string' ? parsed.description : req.prompt,
            commands,
            createdAt: Date.now(),
          },
        })
      } catch (err) {
        resolve({
          ok: false,
          provider: req.provider,
          code: 'INVALID_JSON',
          elapsedMs: Date.now() - t0,
          commandUsed: st.cliCommand!,
          rawStdout: stdout.slice(-500),
          rawStderr: stderr.slice(-500),
          error: `${st.name} 返回内容无法解析为结构化编辑建议：${err instanceof Error ? err.message : String(err)}`,
        })
      }
    })

    try {
      child.stdin.write(payload, 'utf8')
      child.stdin.end()
    } catch {
      // ignore broken pipe on early exit
    }
  })
}
