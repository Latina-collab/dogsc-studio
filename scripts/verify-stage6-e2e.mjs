/**
 * 阶段 6 实机端到端验收测试（D1–D9 + G3 / G4）。
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const bundle = buildSync({
  entryPoints: [path.join(root, 'src/renderer/src/core/MultitrackEditingEngine.ts')],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
})
const {
  computeMagneticSnap,
  integrateSpeedCurveOutputDuration,
  outputTimeForCurveSourceTime,
  sourceTimeForCurveOutputTime,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)
const electronBin = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const ffmpegBin = process.env.DOGSC_FFMPEG || path.join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')

function ff(...args) {
  const r = spawnSync(ffmpegBin, ['-hide_banner', '-nostdin', ...args], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 60000,
  })
  if (r.error) throw r.error
  assert.equal(r.status, 0, r.stderr)
  return r.stderr
}

function probeDuration(filePath) {
  const r = spawnSync(ffmpegBin, ['-hide_banner', '-nostdin', '-i', filePath], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 20000,
  })
  const m = (r.stderr || '').match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0
}

function sampleRegionRgb(imgPath, x0, y0, x1, y1) {
  const py = `
import json, sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
w, h = im.size
box = (int(w*float(sys.argv[2])), int(h*float(sys.argv[3])), max(int(w*float(sys.argv[2]))+1, int(w*float(sys.argv[4]))), max(int(h*float(sys.argv[3]))+1, int(h*float(sys.argv[5]))))
px = list(im.crop(box).getdata())
n = len(px)
print(json.dumps([round(sum(p[i] for p in px)/n, 1) for i in range(3)]))
`
  const r = spawnSync('python', ['-c', py, imgPath, String(x0), String(y0), String(x1), String(y1)], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 20000,
  })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout.trim())
}

function runElectronDriver(driverCode, dataDir) {
  return new Promise(async (resolve, reject) => {
    const tmpFile = path.join(dataDir, `driver-s6-${Date.now()}.cjs`)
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
      reject(new Error(`Stage 6 E2E 超时\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    }, 150000)
    child.on('close', async code => {
      clearTimeout(timer)
      await fs.rm(tmpFile, { force: true }).catch(() => undefined)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`Electron exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    })
  })
}

// ---------------------------------------------------------------- 1. 纯算法预检（D5 / D9 曲线积分互逆）
{
  const sOn = computeMagneticSnap(2.03, [{ time: 2.0, source: 'clipEnd' }], 0.1, true)
  assert.equal(sOn.snapped, true)
  assert.equal(sOn.time, 2.0)
  assert.equal(sOn.guideTime, 2.0)
  const sOff = computeMagneticSnap(2.03, [{ time: 2.0, source: 'clipEnd' }], 0.1, false)
  assert.equal(sOff.snapped, false)
  assert.equal(sOff.time, 2.03)
  assert.equal(sOff.guideTime, null)

  const pts = [{ sourceTime: 0, rate: 0.5 }, { sourceTime: 2, rate: 1.5 }]
  const outDur = integrateSpeedCurveOutputDuration(2, pts)
  // 积分 ∫_0^2 1/(0.5 + 0.5s) ds = 2 * ln(1.5/0.5) = 2 * ln(3) ≈ 2.1972s
  assert.ok(Math.abs(outDur - 2 * Math.log(3)) < 0.02, `积分时长偏差过大: ${outDur}`)
  const tOutMid = outputTimeForCurveSourceTime(1.0, 2, pts)
  const tSrcBack = sourceTimeForCurveOutputTime(tOutMid, 2, pts)
  assert.ok(Math.abs(tSrcBack - 1.0) < 0.01, `正反曲线映射不互逆: ${tSrcBack}`)
}

// ---------------------------------------------------------------- 2. 真 Electron 全套实测
const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-stage6-e2e-'))
const dataDir = path.join(tmpRoot, 'Data')
const vidRedAudio = path.join(tmpRoot, 'clipA-red-640x360-30fps-audio.mp4')
const vidBlueSilent = path.join(tmpRoot, 'clipB-blue-320x240-24fps-silent.mp4')
const vidGreenPip = path.join(tmpRoot, 'pip-green.mp4')
const vidWaveHalf = path.join(tmpRoot, 'wave-half-silent.mp4')
const outMultiMp4 = path.join(tmpRoot, 'out-d1-multi.mp4')
const outFreezeMp4 = path.join(tmpRoot, 'out-d3-freeze.mp4')
const outPipBeautyMp4 = path.join(tmpRoot, 'out-d6d7-beauty.mp4')
const outPipRawMp4 = path.join(tmpRoot, 'out-d6d7-raw.mp4')
const outSlowMp4 = path.join(tmpRoot, 'out-d9-slow.mp4')
const outCurveMp4 = path.join(tmpRoot, 'out-d9-curve.mp4')
const reportJson = path.join(tmpRoot, 's6-report.json')

try {
  await fs.mkdir(dataDir, { recursive: true })
  // 构造不同分辨率/帧率/有无音轨的素材
  ff('-y', '-f', 'lavfi', '-i', 'color=c=0xDD2222:s=640x360:r=30:d=1', '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', vidRedAudio)
  ff('-y', '-f', 'lavfi', '-i', 'color=c=0x2244EE:s=320x240:r=24:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', vidBlueSilent)
  ff('-y', '-f', 'lavfi', '-i', 'color=c=0x229944:s=320x320:r=30:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', vidGreenPip)
  // 前 0.5s 静音 + 后 0.5s 440Hz 响声（验证 D4 真实波形峰值对齐！）
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x222222:s=320x180:r=30:d=1',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=0.5',
    '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=0.5',
    '-filter_complex', '[1:a][2:a]concat=n=2:v=0:a=1[a]',
    '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    vidWaveHalf
  )

  const driver = `
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
process.env.DOGSC_DATA_DIR = ${JSON.stringify(dataDir)}
app.setPath('userData', path.join(${JSON.stringify(dataDir)}, '_userData'))
require(${JSON.stringify(path.join(root, 'dist', 'main', 'index.js'))})

function wait(ms) { return new Promise(r => setTimeout(r, ms)) }

app.whenReady().then(async () => {
  try {
    let win = null
    for (let i = 0; i < 60; i++) {
      win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed())
      if (win) break
      await wait(150)
    }
    if (!win) throw new Error('主窗口未创建')
    for (let i = 0; i < 80; i++) {
      const ok = await win.webContents.executeJavaScript('Boolean(window.__dogscDebug && window.__dogscDebug.appendVideoByPath)')
      if (ok) break
      await wait(150)
    }

    const fRed = ${JSON.stringify(vidRedAudio.replace(/\\/g, '/'))}
    const fBlue = ${JSON.stringify(vidBlueSilent.replace(/\\/g, '/'))}
    const fGreen = ${JSON.stringify(vidGreenPip.replace(/\\/g, '/'))}
    const fWave = ${JSON.stringify(vidWaveHalf.replace(/\\/g, '/'))}
    const oMulti = ${JSON.stringify(outMultiMp4.replace(/\\/g, '/'))}
    const oFreeze = ${JSON.stringify(outFreezeMp4.replace(/\\/g, '/'))}
    const oPipBeauty = ${JSON.stringify(outPipBeautyMp4.replace(/\\/g, '/'))}
    const oPipRaw = ${JSON.stringify(outPipRawMp4.replace(/\\/g, '/'))}
    const oSlow = ${JSON.stringify(outSlowMp4.replace(/\\/g, '/'))}
    const oCurve = ${JSON.stringify(outCurveMp4.replace(/\\/g, '/'))}

    const report = await win.webContents.executeJavaScript(\`(async () => {
      const out = {}

      // 1. D4 真实 FFmpeg 波形提取与缓存
      const wf1 = await window.dogsc.extractWaveformPeaks(\${JSON.stringify(fWave)}, 40)
      const wf2 = await window.dogsc.extractWaveformPeaks(\${JSON.stringify(fWave)}, 40)
      const firstHalfAvg = wf1.peaks.slice(2, 16).reduce((a, b) => a + b, 0) / 14
      const secondHalfAvg = wf1.peaks.slice(24, 38).reduce((a, b) => a + b, 0) / 14
      out.d4 = { ok: wf1.ok, hasAudio: wf1.hasAudio, firstHalfAvg, secondHalfAvg, secondCallCached: wf2.cached }

      // 2. G3 素材库 & G4 跨工程收藏（导入 -> 收藏 -> 移出不删源文件）
      const addRes = await window.dogsc.addLibraryAsset({ sourcePath: \${JSON.stringify(fRed)}, name: '测试红屏素材', kind: 'video', duration: 1, width: 640, height: 360, fps: 30 })
      const favRes = await window.dogsc.toggleFavoriteAsset({ sourcePath: \${JSON.stringify(fRed)}, name: '常用红屏', kind: 'video' })
      const libBefore = await window.dogsc.listLibraryAssets()
      const rmRes = await window.dogsc.removeLibraryAsset(addRes.item.id)
      const favList = await window.dogsc.listFavorites()
      out.g3g4 = { added: addRes.ok, libCountBefore: libBefore.length, libCountAfterRemove: rmRes.items.length, favorited: favRes.favorited, favCount: favList.length }

      // 3. D1 多视频合轨（不同分辨率 640x360@30 有音轨 + 320x240@24 无音轨 -> 重排 B 在前 A 在后 -> 导出）
      await window.__dogscDebug.appendVideoByPath(\${JSON.stringify(fRed)}, '红屏')
      await new Promise(r => setTimeout(r, 150))
      await window.__dogscDebug.appendVideoByPath(\${JSON.stringify(fBlue)}, '蓝屏')
      await new Promise(r => setTimeout(r, 150))
      window.__dogscDebug.reorderPrimarySegment(1, 0) // 蓝屏移到第 1 段，红屏第 2 段
      await new Promise(r => setTimeout(r, 150))
      out.exportMulti = await window.__dogscDebug.exportComposited({ outputPath: \${JSON.stringify(oMulti)}, forceComposited: true })

      // 4. D2 多轨管理 + D3 定格帧（锁定轨不动，未锁定轨波纹顺移，输出总时长 +0.6s）
      const dRed = await window.dogsc.describeMedia(\${JSON.stringify(fRed)})
      window.__dogscDebug.loadAsset({
        id: 's6-red', path: dRed.path, name: '红屏主轨', duration: dRed.duration,
        width: dRed.width, height: dRed.height, fps: dRed.fps, size: dRed.size,
        origin: 'import', createdAt: Date.now(), thumbnails: [],
      })
      await new Promise(r => setTimeout(r, 150))
      window.__dogscDebug.addTrack('effect', '自定义特效轨')
      await new Promise(r => setTimeout(r, 80))
      window.__dogscDebug.seek(0.4)
      await new Promise(r => setTimeout(r, 80))
      window.__dogscDebug.insertFreeze(0.6)
      await new Promise(r => setTimeout(r, 120))
      out.d3OutDur = window.__dogscDebug.state().multiSourceOutputDuration
      out.exportFreeze = await window.__dogscDebug.exportComposited({ outputPath: \${JSON.stringify(oFreeze)}, forceComposited: true })

      // 5. D6 画中画 + D7 圆形蒙版与人像美化开关对比
      window.__dogscDebug.loadAsset({
        id: 's6-red-pip', path: dRed.path, name: '画中画底座', duration: dRed.duration,
        width: dRed.width, height: dRed.height, fps: dRed.fps, size: dRed.size,
        origin: 'import', createdAt: Date.now(), thumbnails: [],
      })
      await new Promise(r => setTimeout(r, 150))
      const pipItem = await window.__dogscDebug.addPipByPath(\${JSON.stringify(fGreen)}, '绿屏人像')
      await new Promise(r => setTimeout(r, 120))
      // 放在正中央大圆（方便精准采圆心与四角外围像素）
      window.__dogscDebug.setPipOverlays([{
        ...pipItem,
        x: 0.25, y: 0.15, width: 0.50, height: 0.70,
        startTime: 0, endTime: 1.0,
        maskShape: 'circle', borderWidth: 0,
        beautyEnabled: true, beautySmooth: 0.8, beautyBrighten: 0.9, beautyWarmth: 0.7,
      }])
      await new Promise(r => setTimeout(r, 120))
      out.exportPipBeauty = await window.__dogscDebug.exportComposited({
        outputPath: \${JSON.stringify(oPipBeauty)},
        range: { start: 0.1, end: 0.4 },
        forceComposited: true,
      })
      window.__dogscDebug.setPipOverlays([{
        ...pipItem,
        x: 0.25, y: 0.15, width: 0.50, height: 0.70,
        startTime: 0, endTime: 1.0,
        maskShape: 'circle', borderWidth: 0,
        beautyEnabled: false, beautySmooth: 0, beautyBrighten: 0, beautyWarmth: 0,
      }])
      await new Promise(r => setTimeout(r, 120))
      out.exportPipRaw = await window.__dogscDebug.exportComposited({
        outputPath: \${JSON.stringify(oPipRaw)},
        range: { start: 0.1, end: 0.4 },
        forceComposited: true,
      })

      // 6. D8 特效复制粘贴（深拷贝隔离 + 一步撤销）
      window.__dogscDebug.setMotion({ position: { x: 0.5, y: 0.5 }, scale: 1.3, rotationX: 12, rotationY: -15, rotationZ: 0, perspective: 1 })
      await new Promise(r => setTimeout(r, 80))
      const copied = window.__dogscDebug.copyEffects(['screenMotion'])
      window.__dogscDebug.setMotion({ position: { x: 0.5, y: 0.5 }, scale: 1, rotationX: 0, rotationY: 0, rotationZ: 0, perspective: 1 })
      await new Promise(r => setTimeout(r, 80))
      const beforePasteY = window.__dogscDebug.state().motion.rotationY
      window.__dogscDebug.pasteEffects(['screenMotion'], copied)
      await new Promise(r => setTimeout(r, 80))
      const afterPasteY = window.__dogscDebug.state().motion.rotationY
      window.__dogscDebug.undo()
      await new Promise(r => setTimeout(r, 80))
      const afterUndoY = window.__dogscDebug.state().motion.rotationY
      out.d8 = { beforePasteY, afterPasteY, afterUndoY }

      // 7. D9 慢动作 0.5x 与变速曲线导出时长验收
      window.__dogscDebug.loadAsset({
        id: 's6-slow', path: dRed.path, name: '慢动作测试', duration: dRed.duration,
        width: dRed.width, height: dRed.height, fps: dRed.fps, size: dRed.size,
        origin: 'import', createdAt: Date.now(), thumbnails: [],
      })
      await new Promise(r => setTimeout(r, 150))
      const firstSegId = window.__dogscDebug.state().segments[0].id
      window.__dogscDebug.setRateExtended(firstSegId, 0.5)
      await new Promise(r => setTimeout(r, 120))
      out.exportSlow = await window.__dogscDebug.exportComposited({ outputPath: \${JSON.stringify(oSlow)}, forceComposited: true })

      // 变速曲线：1s 源视频从 0.5x 过渡到 1.5x（积分时长 = ln(3) ≈ 1.0986s）
      window.__dogscDebug.setRateExtended(firstSegId, 1.0)
      window.__dogscDebug.setSpeedCurve({
        enabled: true,
        points: [{ sourceTime: 0, rate: 0.5 }, { sourceTime: 1.0, rate: 1.5 }],
      })
      await new Promise(r => setTimeout(r, 120))
      out.exportCurve = await window.__dogscDebug.exportComposited({ outputPath: \${JSON.stringify(oCurve)}, forceComposited: true })

      return out
    })()\`)

    fs.writeFileSync(${JSON.stringify(reportJson)}, JSON.stringify(report, null, 2), 'utf8')
    console.log('STAGE6_DRIVER_OK')
    app.exit(0)
  } catch (err) {
    console.error('STAGE6_DRIVER_ERR:', err && err.stack ? err.stack : err)
    app.exit(1)
  }
})
`

  const res = await runElectronDriver(driver, dataDir)
  assert.ok(res.stdout.includes('STAGE6_DRIVER_OK'), res.stdout + res.stderr)
  const report = JSON.parse(await fs.readFile(reportJson, 'utf8'))

  // 断言 D4 真实音频波形
  assert.equal(report.d4.ok, true)
  assert.equal(report.d4.hasAudio, true)
  assert.ok(report.d4.firstHalfAvg < 0.01, `D4 静音半段峰值应接近 0，实测 ${report.d4.firstHalfAvg}`)
  assert.ok(
    report.d4.secondHalfAvg > 0.08 && report.d4.secondHalfAvg > Math.max(report.d4.firstHalfAvg, 0.001) * 20,
    `D4 有声半段峰值应显著大于静音段（sine默认幅值~0.125），实测 ${report.d4.secondHalfAvg}`
  )
  assert.equal(report.d4.secondCallCached, true, 'D4 第二次提取应命中波形缓存')

  // 断言 G3/G4 素材库与收藏（移出不删源文件）
  assert.equal(report.g3g4.added, true)
  assert.equal(report.g3g4.libCountBefore, 1)
  assert.equal(report.g3g4.libCountAfterRemove, 0)
  assert.equal(report.g3g4.favorited, true)
  assert.equal(report.g3g4.favCount, 1)
  assert.ok((await fs.stat(vidRedAudio)).size > 1000, 'G3 移出素材库绝不可删除磁盘源文件！')

  // 断言 D1 多视频合轨导出（蓝屏在前 0..1s，红屏在后 1..2s，总长 ~2.0s）
  assert.equal(report.exportMulti.code, 0, `D1 导出失败: ${report.exportMulti.stderr}`)
  const multiDur = probeDuration(outMultiMp4)
  assert.ok(Math.abs(multiDur - 2.0) <= 0.12, `D1 双视频合轨时长应约 2.0s，实测 ${multiDur}s`)
  const mFrame1 = path.join(tmpRoot, 'multi-t03.png')
  const mFrame2 = path.join(tmpRoot, 'multi-t15.png')
  ff('-y', '-ss', '0.30', '-i', outMultiMp4, '-frames:v', '1', mFrame1)
  ff('-y', '-ss', '1.50', '-i', outMultiMp4, '-frames:v', '1', mFrame2)
  const rgb1 = sampleRegionRgb(mFrame1, 0.35, 0.35, 0.65, 0.65)
  const rgb2 = sampleRegionRgb(mFrame2, 0.35, 0.35, 0.65, 0.65)
  assert.ok(rgb1[2] > 160 && rgb1[0] < 80, `D1 重排后首段应为蓝屏，实测 ${JSON.stringify(rgb1)}`)
  assert.ok(rgb2[0] > 160 && rgb2[2] < 80, `D1 重排后次段应为红屏，实测 ${JSON.stringify(rgb2)}`)

  // 断言 D3 定格帧导出时长 1.0 + 0.6 = 1.6s
  assert.equal(report.exportFreeze.code, 0, `D3 导出失败: ${report.exportFreeze.stderr}`)
  const freezeDur = probeDuration(outFreezeMp4)
  assert.ok(Math.abs(freezeDur - 1.6) <= 0.12, `D3 插入 0.6s 定格帧后总时长应约 1.6s，实测 ${freezeDur}s`)

  // 断言 D6 画中画 + D7 圆形蒙版与人像美化开关差异
  assert.equal(report.exportPipBeauty.code, 0, `D6/D7 美化导出失败: ${report.exportPipBeauty.stderr}`)
  assert.equal(report.exportPipRaw.code, 0, `D6/D7 原画导出失败: ${report.exportPipRaw.stderr}`)
  const pBeautyPng = path.join(tmpRoot, 'pip-beauty.png')
  const pRawPng = path.join(tmpRoot, 'pip-raw.png')
  ff('-y', '-ss', '0.15', '-i', outPipBeautyMp4, '-frames:v', '1', pBeautyPng)
  ff('-y', '-ss', '0.15', '-i', outPipRawMp4, '-frames:v', '1', pRawPng)
  const pipOuter = sampleRegionRgb(pRawPng, 0.26, 0.16, 0.31, 0.21) // 画中画矩形内、圆形蒙版外角：必透出底图红屏
  const pipCenterRaw = sampleRegionRgb(pRawPng, 0.45, 0.45, 0.55, 0.55) // 圆心原素材：绿屏
  const pipCenterBeauty = sampleRegionRgb(pBeautyPng, 0.45, 0.45, 0.55, 0.55) // 圆心美化：更亮更暖
  assert.ok(pipOuter[0] > 150 && pipOuter[1] < 80, `D7 圆形蒙版外应透出底图红屏，实测 ${JSON.stringify(pipOuter)}`)
  assert.ok(pipCenterRaw[1] > 120 && pipCenterRaw[0] < 80, `D6 圆形蒙版圆心应显示绿屏画中画，实测 ${JSON.stringify(pipCenterRaw)}`)
  const beautyLumaDiff =
    (pipCenterBeauty[0] + pipCenterBeauty[1] + pipCenterBeauty[2]) -
    (pipCenterRaw[0] + pipCenterRaw[1] + pipCenterRaw[2])
  assert.ok(beautyLumaDiff > 25, `D7 开启人像美化后应显著提亮柔肤，实测差值 ${beautyLumaDiff}`)

  // 断言 D8 特效复制粘贴与一步撤销
  assert.equal(report.d8.beforePasteY, 0)
  assert.equal(report.d8.afterPasteY, -15)
  assert.equal(report.d8.afterUndoY, 0)

  // 断言 D9 慢动作 0.5x (~2.0s) & 变速曲线 (~1.10s)
  assert.equal(report.exportSlow.code, 0, `D9 慢动作导出失败: ${report.exportSlow.stderr}`)
  assert.equal(report.exportCurve.code, 0, `D9 变速曲线导出失败: ${report.exportCurve.stderr}`)
  const slowDur = probeDuration(outSlowMp4)
  const curveDur = probeDuration(outCurveMp4)
  assert.ok(Math.abs(slowDur - 2.0) <= 0.12, `D9 0.5x 慢动作时长应约 2.0s，实测 ${slowDur}s`)
  assert.ok(Math.abs(curveDur - Math.log(3)) <= 0.12, `D9 变速曲线积分时长应约 1.10s，实测 ${curveDur}s`)

  console.log(
    JSON.stringify(
      {
        stage6Passed: true,
        d1: { multiDur, firstClipRgb: rgb1, secondClipRgb: rgb2 },
        d3: { freezeDur },
        d4: report.d4,
        d6d7: { pipOuter, pipCenterRaw, pipCenterBeauty, beautyLumaDiff: Number(beautyLumaDiff.toFixed(1)) },
        d8: report.d8,
        d9: { slowDur, curveDur, expectedCurveDur: Number(Math.log(3).toFixed(3)) },
        g3g4: report.g3g4,
      },
      null,
      2
    )
  )
  console.log('STAGE6-E2E: ALL PASSED')
} finally {
  await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
}
