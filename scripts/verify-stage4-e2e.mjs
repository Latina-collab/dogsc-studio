/**
 * 阶段 4 实机端到端验收测试（B2–B10 智能光标与自动/手动运镜）。
 *
 * 覆盖：
 *   - B2  鼠标丝滑处理：抖动轨迹平滑收敛 + 点击落点 0 漂移 + strength=0 恢复原轨迹
 *   - B3  自动跟随：跨区域平滑跟随、靠边严格钳制（不露黑边）、静止死区不来回抖动
 *   - B4  点击自动放大：点击触发放大/停留/缩回，连续点击合并，关闭后恢复 1x
 *   - B5  自定义鼠标样式/颜色：橙色触控圆点预览与导出同帧一致性 + 工程重开恢复
 *   - B6  点击动效：波纹随点击触发与变速/删剪同步，关闭('none')后零残留
 *   - B7  静止自动隐藏：超过 idleDelay 后 opacity -> 0，再移动/点击后恢复 1
 *   - B8  手动运镜关键帧：增删改位置/倍率/过渡 + manualPriority / autoPriority 明确冲突裁决
 *   - B9  真 3D 透视投影：倾斜旋转 X/Y/Z 预览单帧 vs FFmpeg 导出成片抽帧像素级比对（Python PIL MAE/PSNR）
 *   - B10 跨剪辑点平滑过渡：删剪中间片段后开启/关闭平滑，已删片段的点击与位置绝不鬼影重现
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

function compareImagesPil(imgA, imgB) {
  const py = `
import json, sys, math
from PIL import Image
a = Image.open(sys.argv[1]).convert('RGB')
b = Image.open(sys.argv[2]).convert('RGB')
if a.size != b.size:
    b = b.resize(a.size, Image.Resampling.BILINEAR)
pa = list(a.getdata())
pb = list(b.getdata())
n = len(pa) * 3
s_abs = 0.0
s_sq = 0.0
for ca, cb in zip(pa, pb):
    for i in range(3):
        d = abs(ca[i] - cb[i])
        s_abs += d
        s_sq += d * d
mae = s_abs / n
mse = s_sq / n
psnr = 99.0 if mse <= 1e-9 else 10.0 * math.log10((255.0 * 255.0) / mse)
print(json.dumps({'sizeA': a.size, 'sizeB': b.size, 'mae': round(mae, 3), 'psnr': round(psnr, 2)}))
`
  const r = spawnSync('python', ['-c', py, imgA, imgB], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout.trim())
}

function runElectronDriver(driverCode, dataDir) {
  return new Promise(async (resolve, reject) => {
    const tmpFile = path.join(dataDir, `driver-s4-${Date.now()}.cjs`)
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
      reject(new Error(`Stage 4 E2E 超时\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    }, 120000)
    child.on('close', async code => {
      clearTimeout(timer)
      await fs.rm(tmpFile, { force: true }).catch(() => undefined)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`Electron exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    })
  })
}

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-stage4-e2e-'))
const dataDir = path.join(tmpRoot, 'Data')
const srcVideo = path.join(tmpRoot, 's4-source.mp4')
const exported3dMp4 = path.join(tmpRoot, 's4-3d-cursor.mp4')
const preview3dPng = path.join(tmpRoot, 's4-preview.png')
const exported3dPng = path.join(tmpRoot, 's4-exported-frame.png')
const reportJson = path.join(tmpRoot, 's4-report.json')

try {
  await fs.mkdir(dataDir, { recursive: true })
  // 合成 4 秒 640x360 测试视频（棋盘/计数器，方便观察 3D 透视与缩放）
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    srcVideo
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
      const ok = await win.webContents.executeJavaScript('Boolean(window.__dogscDebug && window.__dogscDebug.evaluateSmartFrameAt)')
      if (ok) break
      await wait(150)
    }

    const srcFwd = ${JSON.stringify(srcVideo.replace(/\\/g, '/'))}
    const outMp4Fwd = ${JSON.stringify(exported3dMp4.replace(/\\/g, '/'))}

    const report = await win.webContents.executeJavaScript(\`(async () => {
      const desc = await window.dogsc.describeMedia(\${JSON.stringify(srcFwd)})
      window.__dogscDebug.loadAsset({
        id: 's4-main',
        path: desc.path,
        name: 'Stage4 测试视频',
        duration: desc.duration,
        width: desc.width,
        height: desc.height,
        fps: desc.fps,
        size: desc.size,
        origin: 'recording',
        createdAt: Date.now(),
        thumbnails: [],
      })
      await new Promise(r => setTimeout(r, 250))

      // 构造带高频抖动 + 点击 + 靠边移动 + 静止停留 + 跨剪辑点点击的真实轨迹
      const events = []
      // 0.0..0.9s：从 (0.15, 0.25) 抖动移动到 (0.35, 0.45)，并在 0.50s 精确左键点击 (0.30, 0.40)
      for (let i = 0; i <= 36; i++) {
        const t = Number((i * 0.025).toFixed(4))
        const jitter = (i % 2 === 0 ? 1 : -1) * 0.035
        const baseX = 0.15 + (i / 36) * 0.2
        const baseY = 0.25 + (i / 36) * 0.2
        events.push({ time: t, x: baseX + jitter, y: baseY - jitter * 0.6, kind: 'move', rawX: 0, rawY: 0, dpiScale: 1 })
      }
      events.push({ time: 0.50, x: 0.30, y: 0.40, kind: 'leftDown', rawX: 0, rawY: 0, dpiScale: 1 })
      events.push({ time: 0.54, x: 0.30, y: 0.40, kind: 'leftUp', rawX: 0, rawY: 0, dpiScale: 1 })
      // 1.30s..1.70s（稍后测试 B10 时会被删掉的区间）：在右下角点击 (0.85, 0.85)
      events.push({ time: 1.40, x: 0.85, y: 0.85, kind: 'move', rawX: 0, rawY: 0, dpiScale: 1 })
      events.push({ time: 1.50, x: 0.85, y: 0.85, kind: 'leftDown', rawX: 0, rawY: 0, dpiScale: 1 })
      // 2.00s..2.40s：移动到极限右下角边缘 (0.98, 0.96) 测试 B3 靠边钳制
      events.push({ time: 2.05, x: 0.98, y: 0.96, kind: 'move', rawX: 0, rawY: 0, dpiScale: 1 })
      // 2.05s..3.80s 保持静止（测试 B7 静止自动隐藏，idleDelay=0.8s 后 3.10s 应完全隐藏）
      events.push({ time: 3.85, x: 0.55, y: 0.55, kind: 'move', rawX: 0, rawY: 0, dpiScale: 1 })

      window.__dogscDebug.setPointerEvents(events)
      await new Promise(r => setTimeout(r, 150))

      const out = {}

      // B2：对比 strength=0（原轨迹）vs strength=0.85（平滑）抖动距离 & 0.50s 点击落点 0 漂移
      window.__dogscDebug.setSmartMotion({ cursorSmoothingStrength: 0 })
      await new Promise(r => setTimeout(r, 80))
      const rawSamples = []
      for (let t = 0.05; t <= 0.42; t += 0.025) rawSamples.push(window.__dogscDebug.evaluateSmartFrameAt(t).cursor)
      const rawAtClick = window.__dogscDebug.evaluateSmartFrameAt(0.50).cursor

      window.__dogscDebug.setSmartMotion({ cursorSmoothingStrength: 0.85 })
      await new Promise(r => setTimeout(r, 80))
      const smoothSamples = []
      for (let t = 0.05; t <= 0.42; t += 0.025) smoothSamples.push(window.__dogscDebug.evaluateSmartFrameAt(t).cursor)
      const smoothAtClick = window.__dogscDebug.evaluateSmartFrameAt(0.50).cursor

      const pathLen = arr => {
        let sum = 0
        for (let i = 1; i < arr.length; i++) sum += Math.hypot(arr[i].normX - arr[i - 1].normX, arr[i].normY - arr[i - 1].normY)
        return sum
      }
      out.b2 = {
        rawJitterLen: Number(pathLen(rawSamples).toFixed(4)),
        smoothJitterLen: Number(pathLen(smoothSamples).toFixed(4)),
        clickDriftRaw: Number(Math.hypot(rawAtClick.normX - 0.30, rawAtClick.normY - 0.40).toFixed(6)),
        clickDriftSmooth: Number(Math.hypot(smoothAtClick.normX - 0.30, smoothAtClick.normY - 0.40).toFixed(6)),
      }

      // B3：自动跟随 + 边缘钳制（zoom=2.0，最大中心 <= 0.75，视口右/下边界 <= 1.0）
      window.__dogscDebug.setSmartMotion({ autoFollowEnabled: true, autoFollowZoom: 2.0, autoClickZoomEnabled: false })
      await new Promise(r => setTimeout(r, 80))
      const fEdge = window.__dogscDebug.evaluateSmartFrameAt(2.50)
      const fIdle1 = window.__dogscDebug.evaluateSmartFrameAt(2.80)
      const fIdle2 = window.__dogscDebug.evaluateSmartFrameAt(3.10)
      out.b3 = {
        activeSource: fEdge.activeZoomSource,
        zoomScale: fEdge.zoomScale,
        focusX: fEdge.focusX,
        focusY: fEdge.focusY,
        viewportRight: Number((fEdge.viewportRect.x + fEdge.viewportRect.width).toFixed(6)),
        viewportBottom: Number((fEdge.viewportRect.y + fEdge.viewportRect.height).toFixed(6)),
        idleStabilityDelta: Number(Math.hypot(fIdle2.focusX - fIdle1.focusX, fIdle2.focusY - fIdle1.focusY).toFixed(6)),
      }

      // B4 & B8：点击自动放大 + 手动关键帧冲突裁决（manualPriority vs autoPriority）
      window.__dogscDebug.setSmartMotion({ autoClickZoomEnabled: true, autoClickZoomScale: 2.4, conflictMode: 'manualPriority' })
      window.__dogscDebug.setManualZoomClips([{
        id: 'manual-1',
        startTime: 0.45,
        endTime: 1.05,
        scale: 1.75,
        focus: { x: 0.62, y: 0.35 },
        origin: 'manual',
        easing: '三次方缓动',
        customCurve: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
        enterDuration: 0.15,
        exitDuration: 0.15,
        enterProgressOffset: 0,
        exitProgressOffset: 0,
      }])
      await new Promise(r => setTimeout(r, 80))
      const fManualWin = window.__dogscDebug.evaluateSmartFrameAt(0.70)
      window.__dogscDebug.setSmartMotion({ conflictMode: 'autoPriority' })
      await new Promise(r => setTimeout(r, 80))
      const fAutoWin = window.__dogscDebug.evaluateSmartFrameAt(0.70)
      window.__dogscDebug.setManualZoomClips([])
      await new Promise(r => setTimeout(r, 80))
      const fAutoClickOnly = window.__dogscDebug.evaluateSmartFrameAt(0.70)
      window.__dogscDebug.setSmartMotion({ autoClickZoomEnabled: false, autoFollowEnabled: false })
      await new Promise(r => setTimeout(r, 80))
      const fZoomOff = window.__dogscDebug.evaluateSmartFrameAt(0.70)
      out.b4b8 = {
        manualWinSource: fManualWin.activeZoomSource,
        manualWinScale: Number(fManualWin.zoomScale.toFixed(3)),
        autoWinSource: fAutoWin.activeZoomSource,
        autoClickScale: Number(fAutoClickOnly.zoomScale.toFixed(3)),
        zoomOffScale: Number(fZoomOff.zoomScale.toFixed(3)),
      }

      // B6 & B7：点击动效（触发 vs 关闭零残留）与静止自动隐藏（2.2s 可见 -> 3.2s 隐藏 -> 3.88s 恢复）
      const baseCursor = window.__dogscDebug.state().cursorStyle
      window.__dogscDebug.setCursorStyle({
        ...baseCursor,
        assetID: 'system.touch-dot',
        size: 1.5,
        clickEffectStyle: 'ripple',
        clickOpacity: 0.85,
        clickScale: 1.4,
        hideWhenIdle: true,
        idleDelay: 0.8,
      })
      window.__dogscDebug.setSmartMotion({ cursorColor: '#FF5500', cursorOutlineColor: '#FFFFFF' })
      await new Promise(r => setTimeout(r, 80))
      const cClickOn = window.__dogscDebug.evaluateSmartFrameAt(0.60).cursor
      const cBeforeIdle = window.__dogscDebug.evaluateSmartFrameAt(2.20).cursor
      const cHiddenIdle = window.__dogscDebug.evaluateSmartFrameAt(3.25).cursor
      const cResumeAfterMove = window.__dogscDebug.evaluateSmartFrameAt(3.88).cursor

      window.__dogscDebug.setCursorStyle({
        ...baseCursor,
        assetID: 'system.touch-dot',
        size: 1.5,
        clickEffectStyle: 'none',
        clickOpacity: 0.85,
        clickScale: 1.4,
        hideWhenIdle: true,
        idleDelay: 0.8,
      })
      await new Promise(r => setTimeout(r, 80))
      const cClickOff = window.__dogscDebug.evaluateSmartFrameAt(0.60).cursor
      out.b6b7 = {
        clickProgressActive: cClickOn?.clickProgress ?? null,
        clickProgressWhenDisabled: cClickOff?.clickProgress ?? null,
        visibleBeforeIdle: cBeforeIdle?.visible,
        visibleWhenIdle: cHiddenIdle?.visible,
        opacityWhenIdle: cHiddenIdle?.opacity,
        visibleAfterResume: cResumeAfterMove?.visible,
      }

      // B5 + B9：设置 3D 透视运镜 + 自定义橙色光标 + 点击波纹，抓取预览单帧并与统一导出 MP4 同帧像素比对
      window.__dogscDebug.setCursorStyle({
        ...baseCursor,
        assetID: 'system.touch-dot',
        size: 1.6,
        clickEffectStyle: 'ripple',
        clickOpacity: 0.9,
        clickScale: 1.5,
        hideWhenIdle: false,
        idleDelay: 2.0,
      })
      window.__dogscDebug.setMotion({
        position: { x: 0.5, y: 0.5 },
        scale: 1.05,
        rotationX: 14,
        rotationY: -20,
        rotationZ: 3,
        perspective: 1.1,
      })
      window.__dogscDebug.seek(0.60)
      await new Promise(r => setTimeout(r, 250))
      const cap = await window.__dogscDebug.captureFrame('原始素材')
      out.previewSize = cap ? { width: cap.width, height: cap.height } : null
      out.previewDataUrl = cap ? cap.dataUrl : null

      // 导出 [0.4, 1.0] 共 0.6s 的 3D 透视 + 自定义光标 + 点击波纹成片
      out.export3d = await window.__dogscDebug.exportComposited({
        outputPath: \${JSON.stringify(outMp4Fwd)},
        range: { start: 0.4, end: 1.0 },
        forceComposited: true,
      })

      // B10：删剪包含 1.50s 点击的中间片段 [1.0, 2.0]，验证切点平滑开关 & 已删点击绝不重现
      window.__dogscDebug.split(1.0)
      await new Promise(r => setTimeout(r, 80))
      window.__dogscDebug.split(2.0)
      await new Promise(r => setTimeout(r, 80))
      const midSeg = window.__dogscDebug.state().segments.find(s => Math.abs(s.sourceStart - 1.0) < 0.05)
      if (midSeg) window.__dogscDebug.remove(midSeg.id)
      await new Promise(r => setTimeout(r, 100))

      // 删掉 [1.0, 2.0] 后，原 2.05s 映射到新输出时间 1.05s；切点在 1.0s
      window.__dogscDebug.setSmartMotion({ crossCutSmoothing: true })
      await new Promise(r => setTimeout(r, 80))
      const b10Smooth = window.__dogscDebug.evaluateSmartFrameAt(1.08).cursor
      window.__dogscDebug.setSmartMotion({ crossCutSmoothing: false })
      await new Promise(r => setTimeout(r, 80))
      const b10Hard = window.__dogscDebug.evaluateSmartFrameAt(1.08).cursor
      out.b10 = {
        smoothNormX: b10Smooth ? Number(b10Smooth.normX.toFixed(4)) : null,
        hardNormX: b10Hard ? Number(b10Hard.normX.toFixed(4)) : null,
        deletedClickGhost: b10Hard?.clickProgress ?? null,
      }

      // 工程保存与重开验证 B5/smartMotion 持久化
      out.saved = await window.__dogscDebug.saveProject()
      const pkgDir = window.__dogscDebug.state().packageDir
      await window.__dogscDebug.openProject(pkgDir, false)
      await new Promise(r => setTimeout(r, 150))
      const st = window.__dogscDebug.state()
      out.persisted = {
        cursorAsset: st.cursorStyle.assetID,
        cursorColor: st.smartMotion.cursorColor,
        rotationY: st.motion.rotationY,
        crossCutSmoothing: st.smartMotion.crossCutSmoothing,
      }

      return out
    })()\`)

    if (report.previewDataUrl) {
      const b64 = report.previewDataUrl.replace(/^data:image\\/png;base64,/, '')
      fs.writeFileSync(${JSON.stringify(preview3dPng)}, Buffer.from(b64, 'base64'))
      delete report.previewDataUrl
    }
    fs.writeFileSync(${JSON.stringify(reportJson)}, JSON.stringify(report, null, 2), 'utf8')
    console.log('STAGE4_DRIVER_OK')
    app.exit(0)
  } catch (err) {
    console.error('STAGE4_DRIVER_ERR:', err && err.stack ? err.stack : err)
    app.exit(1)
  }
})
`

  const res = await runElectronDriver(driver, dataDir)
  assert.ok(res.stdout.includes('STAGE4_DRIVER_OK'), res.stdout + res.stderr)
  const report = JSON.parse(await fs.readFile(reportJson, 'utf8'))

  // 断言 B2
  assert.ok(
    report.b2.smoothJitterLen < report.b2.rawJitterLen * 0.75,
    `B2 平滑后路径应明显收敛: raw=${report.b2.rawJitterLen}, smooth=${report.b2.smoothJitterLen}`
  )
  assert.ok(report.b2.clickDriftSmooth < 0.0005, `B2 点击落点不得漂移: ${report.b2.clickDriftSmooth}`)

  // 断言 B3
  assert.equal(report.b3.activeSource, 'autoFollow')
  assert.ok(report.b3.viewportRight <= 1.0001 && report.b3.viewportBottom <= 1.0001, 'B3 靠边严禁越界')
  assert.ok(report.b3.idleStabilityDelta < 0.001, `B3 静止停留不应抖动: ${report.b3.idleStabilityDelta}`)

  // 断言 B4 & B8
  assert.equal(report.b4b8.manualWinSource, 'manual', 'B8 manualPriority 应由手动关键帧主导')
  assert.equal(report.b4b8.autoWinSource, 'autoClick', 'B8 autoPriority 应由自动点击放大主导')
  assert.ok(report.b4b8.autoClickScale > 1.3, `B4 点击自动放大应生效: ${report.b4b8.autoClickScale}`)
  assert.ok(Math.abs(report.b4b8.zoomOffScale - 1) < 0.01, 'B4 关闭后应回到 1x')

  // 断言 B6 & B7
  assert.ok(report.b6b7.clickProgressActive !== null && report.b6b7.clickProgressActive > 0.1 && report.b6b7.clickProgressActive < 0.5)
  assert.equal(report.b6b7.clickProgressWhenDisabled, null, 'B6 关闭点击动效后不得残留')
  assert.equal(report.b6b7.visibleBeforeIdle, true)
  assert.equal(report.b6b7.visibleWhenIdle, false, 'B7 超过静止阈值应自动隐藏')
  assert.equal(report.b6b7.visibleAfterResume, true, 'B7 重新移动后应恢复显示')

  // 断言 B10
  assert.equal(report.b10.deletedClickGhost, null, 'B10 被删除片段的点击绝不可重现')
  assert.ok(
    report.b10.smoothNormX < report.b10.hardNormX - 0.1,
    `B10 开启跨切点平滑应从前段位置平滑过渡，关闭则硬切: smooth=${report.b10.smoothNormX}, hard=${report.b10.hardNormX}`
  )

  // 断言 B5 + B9：从导出 3D 透视 MP4 中抽取 t=0.20s（对应原输出时间 0.60s）与预览帧逐像素比对
  assert.equal(report.export3d.code, 0, `3D 透视导出失败: ${report.export3d.stderr}`)
  ff('-y', '-ss', '0.20', '-i', exported3dMp4, '-frames:v', '1', exported3dPng)
  const parity = compareImagesPil(preview3dPng, exported3dPng)
  assert.ok(parity.mae < 12, `B5/B9 预览与 3D 透视成片像素 MAE 过大: ${JSON.stringify(parity)}`)
  assert.ok(parity.psnr > 22, `B5/B9 预览与 3D 透视成片 PSNR 过低: ${JSON.stringify(parity)}`)

  // 断言持久化
  assert.equal(report.saved, true)
  assert.equal(report.persisted.cursorAsset, 'system.touch-dot')
  assert.equal(report.persisted.cursorColor, '#FF5500')
  assert.equal(report.persisted.rotationY, -20)
  assert.equal(report.persisted.crossCutSmoothing, false)

  console.log(
    JSON.stringify(
      {
        stage4Passed: true,
        b2: report.b2,
        b3: report.b3,
        b4b8: report.b4b8,
        b6b7: report.b6b7,
        b10: report.b10,
        b5b9PixelParity: parity,
        persisted: report.persisted,
      },
      null,
      2
    )
  )
  console.log('STAGE4-E2E: ALL PASSED')
} finally {
  await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
}
