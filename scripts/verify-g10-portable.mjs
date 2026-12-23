/**
 * DogSC Windows — G10 & T7 绿色便携版独立中文空格路径实测脚本
 *
 * 严格验证：
 *   1. 将打包产物复制到独立含中文与空格路径：`.test-output/portable/绿色版实测 目录/DogSC 便携测试/`
 *   2. 剥离系统 PATH 至仅保留 `C:\Windows\System32;C:\Windows`（无全局 Node / 无全局 FFmpeg）
 *   3. 启动复制后的独立 `DogSC.exe`（经 CDP 远程调试端口连接，不改动打包文件），
 *      实测中文界面启动、内置 `resources/ffmpeg/ffmpeg.exe` 导入探测、保存工程、重开工程与导出 MP4 成片！
 *   4. 同时启动单文件便携版 `DogSC-0.1.0-win-x64-portable.exe`（同样剥离 PATH、独立中文空格路径），验证免安装拉起正常！
 *   5. 输出安装包体积、SHA-256、内置 FFmpeg 路径及完整实测报告 JSON。
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const DELIVERABLES = path.join(ROOT, '.test-output', 'portable')
const FFMPEG_DEV = path.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')
const RELEASE_DIR = path.join(ROOT, 'release')
const PORTABLE_EXE_SRC = path.join(RELEASE_DIR, 'DogSC-0.1.0-win-x64-portable.exe')
const UNPACKED_SRC = path.join(RELEASE_DIR, 'win-unpacked')

const TEST_ROOT = path.join(DELIVERABLES, '绿色版实测 目录', 'DogSC 便携测试')
const UNPACKED_DST = path.join(TEST_ROOT, '免安装目录 版')
const PORTABLE_EXE_DST = path.join(TEST_ROOT, 'DogSC-0.1.0-win-x64-portable.exe')
const DATA_DIR = path.join(TEST_ROOT, '便携数据 目录')
const SAMPLE_DIR = path.join(TEST_ROOT, '测试素材 目录')

async function sha256File(filePath) {
  const buf = await fs.readFile(filePath)
  return createHash('sha256').update(buf).digest('hex')
}

async function copyDirRecursive(src, dst) {
  await fs.mkdir(dst, { recursive: true })
  const entries = await fs.readdir(src, { withFileTypes: true })
  for (const e of entries) {
    const s = path.join(src, e.name)
    const d = path.join(dst, e.name)
    if (e.isDirectory()) await copyDirRecursive(s, d)
    else await fs.copyFile(s, d)
  }
}

async function cdpEval(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    const timer = setTimeout(() => {
      try { ws.close() } catch {}
      reject(new Error('CDP eval timeout'))
    }, 45000)
    ws.onopen = () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true },
      }))
    }
    ws.onmessage = ev => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id === 1) {
        clearTimeout(timer)
        ws.close()
        if (msg.result?.exceptionDetails) {
          reject(new Error(JSON.stringify(msg.result.exceptionDetails)))
        } else {
          resolve(msg.result?.result?.value)
        }
      }
    }
    ws.onerror = err => {
      clearTimeout(timer)
      reject(err)
    }
  })
}

async function waitForCdpTarget(port, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json`)
      const list = await resp.json()
      const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 300))
  }
  throw new Error(`CDP port ${port} 未就绪`)
}

async function main() {
  // 清理旧测试目录，避免残留干扰
  await fs.rm(TEST_ROOT, { recursive: true, force: true }).catch(() => {})
  await fs.mkdir(DATA_DIR, { recursive: true })
  await fs.mkdir(SAMPLE_DIR, { recursive: true })

  // 1. 生成一份含中文与空格路径的测试视频
  const sampleVideo = path.join(SAMPLE_DIR, '便携实测 素材.mp4')
  const gen = spawnSync(
    FFMPEG_DEV,
    [
      '-hide_banner', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=2.0',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2.0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      sampleVideo,
    ],
    { encoding: 'utf8' }
  )
  assert.equal(gen.status, 0, `生成便携测试素材失败: ${gen.stderr}`)

  // 2. 复制便携版产物到独立中文空格目录
  await copyDirRecursive(UNPACKED_SRC, UNPACKED_DST)
  await fs.copyFile(PORTABLE_EXE_SRC, PORTABLE_EXE_DST)

  const portableStat = await fs.stat(PORTABLE_EXE_DST)
  const portableSha = await sha256File(PORTABLE_EXE_DST)
  const bundledFfmpeg = path.join(UNPACKED_DST, 'resources', 'ffmpeg', 'ffmpeg.exe')
  const ffmpegStat = await fs.stat(bundledFfmpeg)
  const ffmpegSha = await sha256File(bundledFfmpeg)

  // 3. 构造完全剥离全局 Node/FFmpeg 的最小干净环境
  const cleanEnv = {
    SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    WINDIR: process.env.WINDIR || 'C:\\Windows',
    TEMP: process.env.TEMP || 'C:\\Windows\\Temp',
    TMP: process.env.TMP || 'C:\\Windows\\Temp',
    USERPROFILE: process.env.USERPROFILE || '',
    APPDATA: process.env.APPDATA || '',
    LOCALAPPDATA: process.env.LOCALAPPDATA || '',
    PATH: 'C:\\Windows\\System32;C:\\Windows',
    DOGSC_DATA_DIR: DATA_DIR,
  }

  // 4. 启动独立免安装版 DogSC.exe 并经 CDP 完成全链路实测（导入→保存→重开→导出）
  const cdpPort = 9241
  const outMp4 = path.join(DATA_DIR, 'Exports', '便携独立导出 成片.mp4')
  const appProc = spawn(
    path.join(UNPACKED_DST, 'DogSC.exe'),
    [`--remote-debugging-port=${cdpPort}`],
    { env: cleanEnv, cwd: UNPACKED_DST, stdio: 'ignore' }
  )

  let unpackedResult
  try {
    const wsUrl = await waitForCdpTarget(cdpPort, 25000)
    // 等待 renderer mount
    for (let i = 0; i < 40; i++) {
      const ok = await cdpEval(wsUrl, 'Boolean(window.__dogscDebug && window.dogsc)').catch(() => false)
      if (ok) break
      await new Promise(r => setTimeout(r, 200))
    }

    const expr = `(async () => {
      const sample = ${JSON.stringify(sampleVideo)};
      const outMp4 = ${JSON.stringify(outMp4)};
      const zhOk = document.body.innerText.includes('工程') && document.body.innerText.includes('导出');
      const desc = await window.dogsc.describeMedia(sample);
      window.__dogscDebug.loadAsset({
        id: 'portable-1',
        path: sample,
        name: '便携实测 素材.mp4',
        duration: desc.duration || 2.0,
        width: desc.width || 640,
        height: desc.height || 360,
        fps: desc.fps || 30,
        size: desc.size || 1000,
        origin: 'import',
        createdAt: Date.now(),
        thumbnails: [],
      });
      await new Promise(r => setTimeout(r, 250));
      const saved = await window.__dogscDebug.saveProject();
      await new Promise(r => setTimeout(r, 200));
      const pkgDir = window.__dogscDebug.state().packageDir;
      await window.__dogscDebug.openProject(pkgDir, false);
      await new Promise(r => setTimeout(r, 250));
      const reopenedTitle = window.__dogscDebug.doc().title;
      const exp = await window.dogsc.exportTimeline({
        input: sample,
        output: outMp4,
        segments: [{ sourceStart: 0, sourceDuration: 1.5, playbackRate: 1 }],
        options: { format: 'mp4', videoCodec: 'h264', quality: 'high', resolution: '原始素材', frameRate: 30, volume: 1, hardwareAccel: 'auto' },
      });
      return { zhOk, descDuration: desc.duration, saved, pkgDir, reopenedTitle, expCode: exp.code, encoderUsed: exp.encoderUsed };
    })()`

    unpackedResult = await cdpEval(wsUrl, expr)
  } finally {
    try { appProc.kill('SIGKILL') } catch {}
    await new Promise(r => setTimeout(r, 600))
  }

  assert.equal(unpackedResult.zhOk, true, '独立免安装版应正常展示中文界面')
  assert.ok(unpackedResult.descDuration > 1.8, '内置 FFmpeg 应正常解析视频元数据')
  assert.equal(unpackedResult.saved, true, '独立中文空格路径应正常保存工程')
  assert.ok(typeof unpackedResult.pkgDir === 'string' && unpackedResult.pkgDir.endsWith('.dogscproj'), `应返回真实 .dogscproj 目录: ${unpackedResult.pkgDir}`)
  assert.equal(unpackedResult.expCode, 0, '剥离全局 PATH 后应通过内置 FFmpeg 正常导出 MP4')
  const exportedStat = await fs.stat(outMp4)
  assert.ok(exportedStat.size > 10000, '导出成片体积应正常')

  // 5. 同时验证单文件便携版 DogSC-0.1.0-win-x64-portable.exe 在剥离 PATH 下可自解压拉起中文主窗口！
  const cdpPort2 = 9242
  const portableProc = spawn(
    PORTABLE_EXE_DST,
    [`--remote-debugging-port=${cdpPort2}`],
    { env: cleanEnv, cwd: TEST_ROOT, stdio: 'ignore' }
  )
  let portableLaunchedZh = false
  try {
    const ws2 = await waitForCdpTarget(cdpPort2, 35000)
    for (let i = 0; i < 40; i++) {
      const ok = await cdpEval(ws2, `Boolean(document.body && document.body.innerText.includes('导出') && document.body.innerText.includes('工程'))`).catch(() => false)
      if (ok) {
        portableLaunchedZh = true
        break
      }
      await new Promise(r => setTimeout(r, 250))
    }
  } finally {
    try {
      spawnSync('taskkill', ['/PID', String(portableProc.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {}
    await new Promise(r => setTimeout(r, 600))
  }
  assert.equal(portableLaunchedZh, true, '单文件便携版 exe 在中文空格路径与纯净 PATH 下应正常自解压并启动中文窗口')

  // 6. 清理实测目录中体积较大的解压副本，仅保留单文件便携包元数据记录
  await fs.rm(UNPACKED_DST, { recursive: true, force: true }).catch(() => {})

  const report = {
    g10Passed: true,
    cleanPathUsed: cleanEnv.PATH,
    independentDir: TEST_ROOT,
    portableExe: {
      path: PORTABLE_EXE_SRC,
      sizeBytes: portableStat.size,
      sizeMB: Number((portableStat.size / 1024 / 1024).toFixed(2)),
      sha256: portableSha,
      launchedChineseUiStandalone: portableLaunchedZh,
    },
    bundledFfmpeg: {
      relativePath: 'resources/ffmpeg/ffmpeg.exe',
      sizeBytes: ffmpegStat.size,
      sha256: ffmpegSha,
    },
    unpackedStandaloneRun: {
      ...unpackedResult,
      exportedMp4Bytes: exportedStat.size,
    },
  }
  console.log(JSON.stringify(report, null, 2))
  console.log('G10-PORTABLE: ALL PASSED')
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
