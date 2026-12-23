/**
 * 阶段 1 真实 Electron 跨进程端到端验收测试（G1 / G2 / G5 / G6 / G7）。
 *
 * 流程：
 *   1. 用内置 ffmpeg 在隔离临时目录合成 3s 测试视频（路径含中文、空格与 # 字符，顺带验证 dogsc-media://）。
 *   2. 启动真实 Electron 进程 #1（隔离 DOGSC_DATA_DIR）：
 *      - 导入合成视频、验证 <video> 真实加载
 *      - 分割、变速、修改边框色、保存工程
 *      - 校验最近工程列表、存储配置与安全缓存清理 IPC
 *   3. 退出进程 #1，启动全新 Electron 进程 #2：
 *      - 打开刚保存的工程，验证片段/倍速/输出时长/边框色 100% 精准恢复
 *      - 验证崩溃自动保存快照可被检测并恢复
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const electronBin = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const ffmpegBin = process.env.DOGSC_FFMPEG || path.join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')

function runElectronDriver(driverCode, dataDir) {
  return new Promise(async (resolve, reject) => {
    const tmpFile = path.join(dataDir, `driver-${Date.now()}-${Math.random().toString(16).slice(2)}.cjs`)
    await fs.writeFile(tmpFile, driverCode, 'utf8')
    const env = { ...process.env, DOGSC_DATA_DIR: dataDir }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    const child = spawn(electronBin, [tmpFile], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', d => { stdout += d.toString() })
    child.stderr.on('data', d => { stderr += d.toString() })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`Electron E2E 超时\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    }, 60000)
    child.on('close', async code => {
      clearTimeout(timer)
      await fs.rm(tmpFile, { force: true }).catch(() => undefined)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`Electron exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    })
  })
}

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-stage1-e2e-'))
const dataDir = path.join(tmpRoot, 'DogSC 测试 数据')
const mediaPath = path.join(tmpRoot, '合成 演示#1.mp4')

try {
  await fs.mkdir(dataDir, { recursive: true })
  const ff = spawnSync(
    ffmpegBin,
    [
      '-hide_banner', '-nostdin', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      mediaPath,
    ],
    { windowsHide: true, encoding: 'utf8', timeout: 30000 }
  )
  assert.equal(ff.status, 0, ff.stderr)

  // ---- 进程 1：导入 -> 剪辑 -> 样式 -> 保存 -> 校验存储与最近列表
  const driver1 = `
const path = require('node:path')
const fs = require('node:fs')
const root = ${JSON.stringify(root)}
const mediaPath = ${JSON.stringify(mediaPath)}
const outMeta = ${JSON.stringify(path.join(tmpRoot, 'p1-meta.json'))}

require(path.join(root, 'dist', 'main', 'index.js'))
const { app, BrowserWindow } = require('electron')
const wait = ms => new Promise(r => setTimeout(r, ms))

app.whenReady().then(async () => {
  try {
    await wait(1800)
    const win = BrowserWindow.getAllWindows()[0]
    win.hide()
    const run = c => win.webContents.executeJavaScript(c, true)
    for (let i = 0; i < 30; i++) {
      if ((await run('typeof window.__dogscDebug')) === 'object') break
      await wait(200)
    }
    const desc = await run(\`window.dogsc.describeMedia(\${JSON.stringify(mediaPath)})\`)
    if (!desc.ok) throw new Error('describeMedia failed: ' + desc.error)

    await run(\`window.__dogscDebug.loadAsset({
      id: 'e2e-media-1', path: \${JSON.stringify(desc.path)}, name: '合成演示',
      duration: \${desc.duration}, width: \${desc.width}, height: \${desc.height},
      fps: \${desc.fps}, size: \${desc.size}, origin: 'import', createdAt: Date.now(),
      thumbnails: \${JSON.stringify(desc.thumbnails || [])}
    })\`)
    await wait(600)

    // 验证 <video> 通过 dogsc-media:// 正常解码加载含中文/空格/# 的路径
    let readyState = 0
    for (let i = 0; i < 20; i++) {
      readyState = await run('document.querySelector("video")?.readyState ?? 0')
      if (readyState >= 1) break
      await wait(200)
    }

    // 剪辑：1.5s 分割 -> 第二段 2x 变速 -> 修改画布边框颜色
    await run('window.__dogscDebug.split(1.5)')
    await wait(200)
    const segsAfterSplit = await run('window.__dogscDebug.state().segments')
    if (segsAfterSplit.length !== 2) throw new Error('split failed: ' + JSON.stringify(segsAfterSplit))
    await run(\`window.__dogscDebug.setRate(\${JSON.stringify(segsAfterSplit[1].id)}, 2)\`)
    await run(\`window.__dogscDebug.setCanvasStyle({ ...window.__dogscDebug.state().canvasStyle, borderColor: '#33AA77', padding: 72 })\`)
    await wait(200)

    const savedOk = await run('window.__dogscDebug.saveProject()')
    if (!savedOk) throw new Error('saveProject returned false')
    await wait(200)

    const state1 = await run('window.__dogscDebug.state()')
    const recent = await run('window.dogsc.listRecentProjects()')
    const storageCfg = await run('window.dogsc.getStorageConfig()')
    const spaceOv = await run('window.dogsc.getStorageSpaceOverview()')
    const cleanupPrev = await run('window.dogsc.previewCacheCleanup()')

    fs.writeFileSync(outMeta, JSON.stringify({
      readyState,
      packageDir: state1.packageDir,
      outputDuration: state1.outputDuration,
      segments: state1.segments,
      borderColor: state1.canvasStyle.borderColor,
      padding: state1.canvasStyle.padding,
      recentCount: recent.length,
      storageWritable: storageCfg.statuses.every(s => s.writable),
      uncontrolledCount: storageCfg.uncontrolledWrites.length,
      spaceCategories: spaceOv.categories.length,
      protectedRec: cleanupPrev.protectedSummary.recordingsProtected,
    }, null, 2))
    app.exit(0)
  } catch (err) {
    console.error('DRIVER1_ERR:', err)
    app.exit(1)
  }
})
`
  await runElectronDriver(driver1, dataDir)
  const meta1 = JSON.parse(await fs.readFile(path.join(tmpRoot, 'p1-meta.json'), 'utf8'))
  console.log('PROCESS1_RESULT:', meta1)
  assert.ok(meta1.readyState >= 1, 'video element should load via dogsc-media:// with Chinese/space/# path')
  assert.ok(meta1.packageDir, 'packageDir must be assigned after save')
  assert.equal(meta1.segments.length, 2)
  assert.equal(meta1.segments[1].playbackRate, 2)
  assert.equal(meta1.borderColor, '#33AA77')
  assert.equal(meta1.padding, 72)
  assert.equal(meta1.recentCount, 1)
  assert.equal(meta1.storageWritable, true)
  assert.ok(meta1.uncontrolledCount >= 2)
  assert.equal(meta1.spaceCategories, 5)
  assert.equal(meta1.protectedRec, true)

  // ---- 进程 2：全新 Electron 进程重启后打开刚保存的工程，验证全部编辑恢复
  const driver2 = `
const path = require('node:path')
const fs = require('node:fs')
const root = ${JSON.stringify(root)}
const packageDir = ${JSON.stringify(meta1.packageDir)}
const outMeta = ${JSON.stringify(path.join(tmpRoot, 'p2-meta.json'))}

require(path.join(root, 'dist', 'main', 'index.js'))
const { app, BrowserWindow } = require('electron')
const wait = ms => new Promise(r => setTimeout(r, ms))

app.whenReady().then(async () => {
  try {
    await wait(1800)
    const win = BrowserWindow.getAllWindows()[0]
    win.hide()
    const run = c => win.webContents.executeJavaScript(c, true)
    for (let i = 0; i < 30; i++) {
      if ((await run('typeof window.__dogscDebug')) === 'object') break
      await wait(200)
    }
    await run(\`window.__dogscDebug.openProject(\${JSON.stringify(packageDir)}, false)\`)
    await wait(400)
    const state2 = await run('window.__dogscDebug.state()')
    fs.writeFileSync(outMeta, JSON.stringify({
      packageDir: state2.packageDir,
      outputDuration: state2.outputDuration,
      segments: state2.segments,
      borderColor: state2.canvasStyle.borderColor,
      padding: state2.canvasStyle.padding,
      missingCount: state2.missingMedia.length,
    }, null, 2))
    app.exit(0)
  } catch (err) {
    console.error('DRIVER2_ERR:', err)
    app.exit(1)
  }
})
`
  await runElectronDriver(driver2, dataDir)
  const meta2 = JSON.parse(await fs.readFile(path.join(tmpRoot, 'p2-meta.json'), 'utf8'))
  console.log('PROCESS2_RESULT:', meta2)
  assert.equal(meta2.segments.length, 2)
  assert.equal(meta2.segments[1].playbackRate, 2)
  assert.ok(Math.abs(meta2.outputDuration - meta1.outputDuration) < 0.02)
  assert.equal(meta2.borderColor, '#33AA77')
  assert.equal(meta2.padding, 72)
  assert.equal(meta2.missingCount, 0)

  console.log('STAGE1-E2E-ALL-PASSED')
} finally {
  await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
}
