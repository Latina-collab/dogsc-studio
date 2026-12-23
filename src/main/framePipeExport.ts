/**
 * DogSC Windows — 流式逐帧合成导出会话管理（C1 / H4 / H6）与单帧 PNG 导出（H3）。
 *
 * 复用 `exportFile.ts` / `exportGuard.ts` 的全量工程引用与硬链接/别名防覆盖校验，
 * 以及同目录临时文件原子发布语义（启动前 + 发布前二次复查），
 * 保证合成导出失败或取消时临时文件必清理、源素材与原有成片完好无损。
 */
import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { FramePipeStartRequest, SaveFrameRequest } from '../export-options'
import { planFramePipeExport } from './exportPlan'
import { assertNoProtectedCollision, collectProtectedPathsForExport } from './exportGuard'

interface PipeSession {
  id: string
  input: string
  output: string
  ext: 'mp4' | 'gif'
  protectedPaths: string[]
  tempPath: string
  proc: ChildProcess
  stderr: string
  canceled: boolean
  donePromise: Promise<{ code: number; stderr: string }>
}

const sessions = new Map<string, PipeSession>()

function tail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(text.length - max)
}

export async function beginFramePipeSession(
  ffmpegBin: string,
  req: FramePipeStartRequest,
  output: string,
  hasAudio: boolean,
  extraProtectedPaths: Iterable<string> = []
): Promise<{ sessionId: string; seconds: number; output: string; encoderUsed?: string }> {
  const ext: 'mp4' | 'gif' = req.options?.format === 'gif' ? 'gif' : 'mp4'
  const protectedPaths = collectProtectedPathsForExport(req, extraProtectedPaths)
  await fs.stat(req.input, { bigint: true })
  await assertNoProtectedCollision(output, protectedPaths, ext)

  const plan = planFramePipeExport(req, hasAudio)
  const dir = path.dirname(output)
  await fs.mkdir(dir, { recursive: true })
  const tempPath = path.join(dir, `.dogsc-pipe-${randomUUID()}.${ext}`)

  const proc = spawn(ffmpegBin, [...plan.args, tempPath], {
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'pipe'],
  })

  const id = randomUUID()
  const session: PipeSession = {
    id,
    input: req.input,
    output,
    ext,
    protectedPaths,
    tempPath,
    proc,
    stderr: '',
    canceled: false,
    donePromise: Promise.resolve({ code: -1, stderr: '' }),
  }

  proc.stderr?.on('data', (chunk: Buffer) => {
    session.stderr = tail(session.stderr + chunk.toString(), 65536)
  })

  session.donePromise = new Promise(resolve => {
    proc.on('close', code => resolve({ code: code ?? -1, stderr: session.stderr }))
    proc.on('error', err => resolve({ code: -1, stderr: err.message }))
  })

  sessions.set(id, session)
  return {
    sessionId: id,
    seconds: plan.seconds,
    output,
    encoderUsed:
      req.options?.format === 'gif'
        ? 'gif-palette'
        : req.options?.resolvedVideoEncoder || (req.options?.videoCodec === 'hevc' ? 'libx265' : 'libx264'),
  }
}

export async function writeFrameToPipe(sessionId: string, frameBuffer: Uint8Array): Promise<boolean> {
  const session = sessions.get(sessionId)
  if (!session || session.canceled || !session.proc.stdin || session.proc.stdin.destroyed) {
    return false
  }
  const buf = Buffer.from(frameBuffer.buffer, frameBuffer.byteOffset, frameBuffer.byteLength)
  return new Promise<boolean>((resolve, reject) => {
    const stdin = session.proc.stdin!
    const onError = (err: Error) => {
      cleanup()
      reject(err)
    }
    const onDrain = () => {
      cleanup()
      resolve(true)
    }
    const cleanup = () => {
      stdin.off('error', onError)
      stdin.off('drain', onDrain)
    }
    stdin.once('error', onError)
    const ok = stdin.write(buf)
    if (ok) {
      cleanup()
      resolve(true)
    } else {
      stdin.once('drain', onDrain)
    }
  })
}

export async function finishFramePipeSession(
  sessionId: string
): Promise<{ code: number; output: string; dir?: string; stderr: string }> {
  const session = sessions.get(sessionId)
  if (!session) return { code: -1, output: '', stderr: '导出会话不存在或已结束' }
  try {
    if (session.proc.stdin && !session.proc.stdin.destroyed) {
      session.proc.stdin.end()
    }
    const result = await session.donePromise
    if (session.canceled) {
      return { code: -2, output: '', stderr: '导出已取消' }
    }
    if (result.code !== 0) {
      return { code: result.code, output: session.output, stderr: tail(result.stderr, 2000) }
    }
    const st = await fs.stat(session.tempPath).catch(() => null)
    if (!st || st.size === 0) {
      return { code: -1, output: session.output, stderr: '合成导出结果为空' }
    }
    // R01：原子发布前再次复查当前工程与本次请求全部受保护路径，绝不覆盖源文件
    const finalProtected = collectProtectedPathsForExport({ input: session.input }, session.protectedPaths)
    await assertNoProtectedCollision(session.output, finalProtected, session.ext)
    await fs.rename(session.tempPath, session.output)
    return { code: 0, output: session.output, dir: path.dirname(session.output), stderr: '' }
  } catch (err) {
    return {
      code: -1,
      output: session.output,
      stderr: err instanceof Error ? err.message : String(err),
    }
  } finally {
    sessions.delete(sessionId)
    await fs.rm(session.tempPath, { force: true }).catch(() => undefined)
  }
}

export async function cancelFramePipeSession(sessionId: string): Promise<boolean> {
  const session = sessions.get(sessionId)
  if (!session) return false
  session.canceled = true
  try {
    session.proc.stdin?.destroy()
    session.proc.kill('SIGKILL')
  } catch {
    // 忽略已退出进程
  }
  await session.donePromise.catch(() => undefined)
  sessions.delete(sessionId)
  await fs.rm(session.tempPath, { force: true }).catch(() => undefined)
  return true
}

/** H3：单帧高清 PNG 原子落盘（接入 R01 防覆盖守卫，写前 + 发布前二次复查）。 */
export async function saveSingleFramePng(
  req: SaveFrameRequest,
  targetPath: string,
  extraProtectedPaths: Iterable<string> = []
): Promise<{ ok: boolean; output?: string; size?: number; error?: string }> {
  try {
    if (!targetPath || !path.isAbsolute(targetPath)) {
      throw new Error('保存路径必须是绝对路径')
    }
    const protectedPaths = collectProtectedPathsForExport(req, extraProtectedPaths)
    await assertNoProtectedCollision(targetPath, protectedPaths, 'png')

    const match = req.pngDataUrl?.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/)
    if (!match) throw new Error('无效的 PNG 图像数据')
    const bytes = Buffer.from(match[1], 'base64')
    if (bytes.length === 0) throw new Error('图像数据为空')

    const dir = path.dirname(targetPath)
    await fs.mkdir(dir, { recursive: true })
    const tmp = path.join(dir, `.dogsc-frame-${randomUUID()}.png`)
    try {
      await fs.writeFile(tmp, bytes)
      // 发布前二次复查
      await assertNoProtectedCollision(targetPath, collectProtectedPathsForExport(req, protectedPaths), 'png')
      await fs.rename(tmp, targetPath)
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => undefined)
      throw err
    }
    return { ok: true, output: targetPath, size: bytes.length }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
