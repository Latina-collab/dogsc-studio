/**
 * DogSC Windows — 第二轮 Phase 8 双便携版独立实测脚本（G10 & T7）
 *
 * 严格分别在全新中文+空格路径 + 剥离开发工具 PATH（仅 C:\Windows\System32;C:\Windows）下，
 * 对「免安装目录版（win-unpacked）」与「单文件便携版（DogSC-0.1.0-win-x64-portable.exe）」
 * 各自完整执行：启动中文界面 → 导入素材 → 剪辑/样式编辑 → 保存工程 → 彻底退出重启 →
 * 从磁盘重开工程校验状态持久 → 真实导出合成 MP4 成片并校验时长/体积/原片完好。
 * 同时核验内置 FFmpeg、第三方许可说明与离线推理脚本全部随包到位，输出双包 SHA-256。
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const DELIVERABLES = path.join(ROOT, '.test-output', 'dual-portable')
const FFMPEG_DEV = path.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')
const RELEASE_DIR = path.join(ROOT, 'release')
const PORTABLE_EXE_SRC = path.join(RELEASE_DIR, 'DogSC-0.1.0-win-x64-portable.exe')
const UNPACKED_SRC = path.join(RELEASE_DIR, 'win-unpacked')

const TEST_ROOT = path.join(DELIVERABLES, '双便携实测 目录', 'DogSC 第二轮测试')
const UNPACKED_DST = path.join(TEST_ROOT, '免安装目录 版')
const SINGLE_DIR = path.join(TEST_ROOT, '单文件便携 版')
const PORTABLE_EXE_DST = path.join(SINGLE_DIR, 'DogSC-0.1.0-win-x64-portable.exe')
const DATA_DIR_UNPACKED = path.join(TEST_ROOT, '目录版数据 目录')
const DATA_DIR_SINGLE = path.join(TEST_ROOT, '单文件数据 目录')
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

function probeDuration(ffmpegBin, filePath) {
  const r = spawnSync(ffmpegBin, ['-hide_banner', '-i', filePath], {
    encoding: 'utf8',
    windowsHide: true,
  })
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr || '')
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0
}

async function cdpEval(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    const timer = setTimeout(() => {
      try { ws.close() } catch {}
      reject(new Error('CDP eval timeout'))
    }, 60000)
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

async function waitForCdpTarget(port, timeoutMs = 40000) {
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

function killTree(pid) {
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } catch {}
}

async function runFullColdRestartCycle({ label, exePath, cwd, dataDir, sampleVideo, outMp4, port1, port2 }) {
  const cleanEnv = {
    SystemRoot: process.env.SystemRoot || 'C:\\Windows',
    WINDIR: process.env.WINDIR || 'C:\\Windows',
    TEMP: process.env.TEMP || 'C:\\Windows\\Temp',
    TMP: process.env.TMP || 'C:\\Windows\\Temp',
    USERPROFILE: process.env.USERPROFILE || '',
    APPDATA: process.env.APPDATA || '',
    LOCALAPPDATA: process.env.LOCALAPPDATA || '',
    PATH: 'C:\\Windows\\System32;C:\\Windows',
    DOGSC_DATA_DIR: dataDir,
  }

  // ---- Session 1: 启动 → 中文界面校验 → 导入 → 剪辑/样式/字幕编辑 → 保存工程 → 彻底退出 ----
  const proc1 = spawn(exePath, [`--remote-debugging-port=${port1}`], {
    env: cleanEnv,
    cwd,
    stdio: 'ignore',
    windowsHide: true,
  })
  let s1
  try {
    const ws1 = await waitForCdpTarget(port1, 45000)
    for (let i = 0; i < 60; i++) {
      const ready = await cdpEval(ws1, 'Boolean(window.__dogscDebug && window.dogsc)').catch(() => false)
      if (ready) break
      await new Promise(r => setTimeout(r, 250))
    }
    const expr1 = `(async () => {
      const sample = ${JSON.stringify(sampleVideo)};
      const zhOk = document.body.innerText.includes('工程') && document.body.innerText.includes('导出');
      const desc = await window.dogsc.describeMedia(sample);
      window.__dogscDebug.loadAsset({
        id: 'dual-portable-1',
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
      await new Promise(r => setTimeout(r, 300));
      window.__dogscDebug.split(1.0);
      window.__dogscDebug.setCanvasStyle({ ...window.__dogscDebug.state().canvasStyle, padding: 54, cornerRadius: 20 });
      window.__dogscDebug.setSubtitles([{ id: 's1', startTime: 0.1, endTime: 1.5, text: '双便携冷重启验证字幕', timeDomain: 'output' }]);
      await new Promise(r => setTimeout(r, 250));
      const saved = await window.__dogscDebug.saveProject();
      await new Promise(r => setTimeout(r, 250));
      const pkgDir = window.__dogscDebug.state().packageDir;
      const segCount = window.__dogscDebug.state().segments.length;
      return { zhOk, descDuration: desc.duration, saved, pkgDir, segCount };
    })()`
    s1 = await cdpEval(ws1, expr1)
  } finally {
    killTree(proc1.pid)
    await new Promise(r => setTimeout(r, 900))
  }

  assert.equal(s1.zhOk, true, `${label}: 首次启动应显示完整中文界面`)
  assert.ok(s1.descDuration > 1.8, `${label}: 内置 FFmpeg 应正常解析视频元数据`)
  assert.equal(s1.saved, true, `${label}: 保存工程应成功`)
  assert.ok(typeof s1.pkgDir === 'string' && s1.pkgDir.endsWith('.dogscproj'), `${label}: 应返回有效 .dogscproj 目录`)
  assert.equal(s1.segCount, 2, `${label}: 分割后应有 2 段`)

  // ---- Session 2: 全新冷启动 → 从磁盘重开工程 → 校验剪辑/样式/字幕完整保留 → 导出合成 MP4 ----
  const proc2 = spawn(exePath, [`--remote-debugging-port=${port2}`], {
    env: cleanEnv,
    cwd,
    stdio: 'ignore',
    windowsHide: true,
  })
  let s2
  try {
    const ws2 = await waitForCdpTarget(port2, 45000)
    for (let i = 0; i < 60; i++) {
      const ready = await cdpEval(ws2, 'Boolean(window.__dogscDebug && window.dogsc)').catch(() => false)
      if (ready) break
      await new Promise(r => setTimeout(r, 250))
    }
    const expr2 = `(async () => {
      const pkgDir = ${JSON.stringify(s1.pkgDir)};
      const outMp4 = ${JSON.stringify(outMp4)};
      await window.__dogscDebug.openProject(pkgDir, false);
      await new Promise(r => setTimeout(r, 400));
      const st = window.__dogscDebug.state();
      const doc = window.__dogscDebug.doc();
      const exp = await window.__dogscDebug.exportComposited({
        outputPath: outMp4,
        range: { start: 0, end: 1.4 },
        optionsOverride: { resolution: '原始素材', frameRate: 24, format: 'mp4' },
        forceComposited: true,
      });
      return {
        reopenedTitle: doc.title,
        reopenedPadding: st.canvasStyle.padding,
        reopenedCorner: st.canvasStyle.cornerRadius,
        reopenedSegs: st.segments.length,
        reopenedSubs: doc.subtitles.length,
        missingMedia: st.missingMedia.length,
        expCode: exp?.code,
      };
    })()`
    s2 = await cdpEval(ws2, expr2)
  } finally {
    killTree(proc2.pid)
    await new Promise(r => setTimeout(r, 900))
  }

  assert.equal(s2.reopenedPadding, 54, `${label}: 冷重启重开工程后画布 padding 应完整保留`)
  assert.equal(s2.reopenedCorner, 20, `${label}: 冷重启重开工程后圆角应完整保留`)
  assert.equal(s2.reopenedSegs, 2, `${label}: 冷重启重开工程后分割片段数应保留为 2`)
  assert.equal(s2.reopenedSubs, 1, `${label}: 冷重启重开工程后字幕应完整保留`)
  assert.equal(s2.missingMedia, 0, `${label}: 重开工程不应缺素材`)
  assert.equal(s2.expCode, 0, `${label}: 剥离 PATH 下合成导出 MP4 应成功`)

  const outStat = await fs.stat(outMp4)
  const outDur = probeDuration(FFMPEG_DEV, outMp4)
  assert.ok(outStat.size > 10000, `${label}: 导出成片体积应正常 (${outStat.size})`)
  assert.ok(outDur >= 1.25 && outDur <= 1.65, `${label}: 导出成片时长应约 1.4s，实测=${outDur}`)

  return {
    label,
    session1: s1,
    session2: s2,
    exportedBytes: outStat.size,
    exportedDurationSec: Number(outDur.toFixed(2)),
  }
}

async function main() {
  await fs.rm(TEST_ROOT, { recursive: true, force: true }).catch(() => {})
  await fs.mkdir(DATA_DIR_UNPACKED, { recursive: true })
  await fs.mkdir(DATA_DIR_SINGLE, { recursive: true })
  await fs.mkdir(SAMPLE_DIR, { recursive: true })
  await fs.mkdir(SINGLE_DIR, { recursive: true })

  // 1. 生成含中文与空格路径的测试视频，并记录原片 SHA-256 校验防覆盖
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
    { encoding: 'utf8', windowsHide: true }
  )
  assert.equal(gen.status, 0, `生成便携测试素材失败: ${gen.stderr}`)
  const sampleShaBefore = await sha256File(sampleVideo)

  // 2. 复制双便携版至全新中文+空格路径并校验随包资源（FFmpeg / 许可声明 / 离线推理脚本）
  await copyDirRecursive(UNPACKED_SRC, UNPACKED_DST)
  await fs.copyFile(PORTABLE_EXE_SRC, PORTABLE_EXE_DST)

  const bundledFfmpeg = path.join(UNPACKED_DST, 'resources', 'ffmpeg', 'ffmpeg.exe')
  const bundledLicense = path.join(UNPACKED_DST, 'resources', 'THIRD_PARTY_LICENSES.md')
  const bundledAsrRunner = path.join(UNPACKED_DST, 'resources', 'scripts', 'local-asr-runner.py')
  const bundledMtRunner = path.join(UNPACKED_DST, 'resources', 'scripts', 'local-translate-runner.py')
  for (const p of [bundledFfmpeg, bundledLicense, bundledAsrRunner, bundledMtRunner]) {
    await fs.access(p)
  }

  const portableStat = await fs.stat(PORTABLE_EXE_SRC)
  const portableSha = await sha256File(PORTABLE_EXE_SRC)
  const unpackedExeStat = await fs.stat(path.join(UNPACKED_SRC, 'DogSC.exe'))
  const unpackedExeSha = await sha256File(path.join(UNPACKED_SRC, 'DogSC.exe'))
  const ffmpegStat = await fs.stat(bundledFfmpeg)
  const ffmpegSha = await sha256File(bundledFfmpeg)

  // 3. 分别执行「目录版」与「单文件便携版」完整冷重启全链路实测
  const outUnpackedMp4 = path.join(DATA_DIR_UNPACKED, 'Exports', '目录版冷重启成片 导出.mp4')
  const outSingleMp4 = path.join(DATA_DIR_SINGLE, 'Exports', '单文件版冷重启成片 导出.mp4')

  const unpackedRun = await runFullColdRestartCycle({
    label: '免安装目录版 (win-unpacked)',
    exePath: path.join(UNPACKED_DST, 'DogSC.exe'),
    cwd: UNPACKED_DST,
    dataDir: DATA_DIR_UNPACKED,
    sampleVideo,
    outMp4: outUnpackedMp4,
    port1: 9251,
    port2: 9252,
  })

  const singleRun = await runFullColdRestartCycle({
    label: '单文件便携版 (portable.exe)',
    exePath: PORTABLE_EXE_DST,
    cwd: SINGLE_DIR,
    dataDir: DATA_DIR_SINGLE,
    sampleVideo,
    outMp4: outSingleMp4,
    port1: 9253,
    port2: 9254,
  })

  // 4. 校验源素材 SHA-256 零修改
  const sampleShaAfter = await sha256File(sampleVideo)
  assert.equal(sampleShaAfter, sampleShaBefore, '双便携实测前后原始素材 SHA-256 必须完全不变')

  // 5. 清理测试目录中庞大的可执行副本（保留导出样片可选或全部清理释放空间）
  await fs.rm(TEST_ROOT, { recursive: true, force: true }).catch(() => {})

  const report = {
    dualPortablePassed: true,
    cleanPathUsed: 'C:\\Windows\\System32;C:\\Windows',
    bundledResourcesVerified: {
      ffmpeg: 'resources/ffmpeg/ffmpeg.exe',
      licenses: 'resources/THIRD_PARTY_LICENSES.md',
      asrRunner: 'resources/scripts/local-asr-runner.py',
      translateRunner: 'resources/scripts/local-translate-runner.py',
    },
    artifacts: {
      portableExe: {
        path: PORTABLE_EXE_SRC,
        sizeBytes: portableStat.size,
        sizeMB: Number((portableStat.size / 1024 / 1024).toFixed(2)),
        sha256: portableSha,
      },
      unpackedMainExe: {
        path: path.join(UNPACKED_SRC, 'DogSC.exe'),
        sizeBytes: unpackedExeStat.size,
        sizeMB: Number((unpackedExeStat.size / 1024 / 1024).toFixed(2)),
        sha256: unpackedExeSha,
      },
      bundledFfmpeg: {
        sizeBytes: ffmpegStat.size,
        sizeMB: Number((ffmpegStat.size / 1024 / 1024).toFixed(2)),
        sha256: ffmpegSha,
      },
    },
    sourceVideoIntact: sampleShaAfter === sampleShaBefore,
    unpackedRun,
    singleRun,
  }
  console.log(JSON.stringify(report, null, 2))
  console.log('G10-DUAL-PORTABLE: ALL PASSED')
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
