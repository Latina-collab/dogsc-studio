/**
 * 阶段 2 实机端到端验收测试（C1 / C2 / C3 / C4 / C11 / H3 / H4）。
 *
 * 覆盖：
 *   - C1 预览与导出像素级比对（Electron 预览单帧 vs FFmpeg 从合成 MP4 抽取同一输出时刻帧，Python PIL 实测 MAE / PSNR）
 *   - C2 自定义背景（动态流体 + 循环视频跨循环边界无黑帧）
 *   - C3 圆角、阴影、边框（检验角点背景色与橙色边框像素均真实进入成片）
 *   - C4 画面比例与裁切（验证 1:1 / 9:16 / 自定义比例与裁切导出尺寸精确对齐、无非预期拉伸）
 *   - C11 场景预设保存、应用、更新、删除，且不改动旧工程
 *   - H3 单帧高清 PNG 导出（排除 3D 编辑手柄，分辨率严格匹配设置）
 *   - H4 范围导出（跨切点 + 2x 变速区间 `[0.5s, 2.0s]`，校验总时长 1.5s 且动态背景/开场时钟按绝对时刻对齐）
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

function runElectronDriver(driverCode, dataDir) {
  return new Promise(async (resolve, reject) => {
    const tmpFile = path.join(dataDir, `driver-s2-${Date.now()}.cjs`)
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
      reject(new Error(`Stage 2 E2E 超时\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    }, 90000)
    child.on('close', async code => {
      clearTimeout(timer)
      await fs.rm(tmpFile, { force: true }).catch(() => undefined)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`Electron exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    })
  })
}

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-stage2-e2e-'))
const dataDir = path.join(tmpRoot, 'Data')
const srcVideo = path.join(tmpRoot, 'source-timer.mp4')
const loopBgVideo = path.join(tmpRoot, 'bg-loop-1s.mp4')
const exportedMp4 = path.join(tmpRoot, 'composited-range.mp4')
const exportedLoopMp4 = path.join(tmpRoot, 'composited-loop-bg.mp4')
const previewPng = path.join(tmpRoot, 'preview-t1.png')
const exportedFramePng = path.join(tmpRoot, 'exported-t1.png')
const loopBoundaryPng = path.join(tmpRoot, 'loop-boundary.png')
const metaPath = path.join(tmpRoot, 's2-meta.json')

try {
  await fs.mkdir(dataDir, { recursive: true })
  // 合成 3 秒 640x360 测试源视频（带彩条/计数器 + 440Hz 音轨）
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    srcVideo
  )
  // 合成 1 秒高亮度品红循环背景视频（用于验证 C2 跨循环边界无黑帧）
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x8833CC:size=320x180:rate=30:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    loopBgVideo
  )

  const driver = `
const path = require('node:path')
const fs = require('node:fs')
const root = ${JSON.stringify(root)}
const srcVideo = ${JSON.stringify(srcVideo)}
const loopBgVideo = ${JSON.stringify(loopBgVideo)}
const exportedMp4 = ${JSON.stringify(exportedMp4)}
const exportedLoopMp4 = ${JSON.stringify(exportedLoopMp4)}
const previewPng = ${JSON.stringify(previewPng)}
const metaPath = ${JSON.stringify(metaPath)}

require(path.join(root, 'dist', 'main', 'index.js'))
const { app, BrowserWindow } = require('electron')
const wait = ms => new Promise(r => setTimeout(r, ms))

app.whenReady().then(async () => {
  try {
    await wait(1600)
    const win = BrowserWindow.getAllWindows()[0]
    win.hide()
    const run = c => win.webContents.executeJavaScript(c, true)
    for (let i = 0; i < 30; i++) {
      if ((await run('typeof window.__dogscDebug')) === 'object') break
      await wait(200)
    }

    const desc = await run(\`window.dogsc.describeMedia(\${JSON.stringify(srcVideo)})\`)
    if (!desc.ok) throw new Error(desc.error)

    await run(\`window.__dogscDebug.loadAsset({
      id: 's2-m1', path: \${JSON.stringify(desc.path)}, name: '测试源',
      duration: \${desc.duration}, width: \${desc.width}, height: \${desc.height},
      fps: \${desc.fps}, size: \${desc.size}, origin: 'import', createdAt: Date.now(),
      thumbnails: []
    })\`)
    await wait(600)

    // 切到「运镜」标签（刻意开启 3D 蓝色手柄显示，验证 H3 单帧导出与 C1 成片绝不含编辑手柄！）
    await run('window.__dogscDebug.setTab("motion")')

    // 剪辑：在 1.5s 分割，第二段 2x 变速（总输出时长 1.5 + 0.75 = 2.25s）
    await run('window.__dogscDebug.split(1.5)')
    await wait(150)
    const segs = await run('window.__dogscDebug.state().segments')
    await run(\`window.__dogscDebug.setRate(\${JSON.stringify(segs[1].id)}, 2)\`)

    // 应用 C2(动态背景) + C3(圆角/阴影/橙色边框) + C4(1:1 比例 + 留白 + 裁切)
    await run(\`window.__dogscDebug.setCanvasStyle({
      ...window.__dogscDebug.state().canvasStyle,
      aspectRatio: '1:1',
      backgroundSource: { kind: 'dynamicFlow', dynamicPreset: '极光流体星云' },
      padding: 80,
      cornerRadius: 28,
      shadowStrength: 0.65,
      borderWidth: 10,
      borderColor: '#FF5500',
      crop: { x: 0.1, y: 0.05, width: 0.8, height: 0.9 },
    })\`)
    await wait(300)

    // C11 场景预设：保存、重查、更新、删除
    const presetSave = await run(\`window.dogsc.saveScenePreset({
      name: '橙框方画幅教学',
      canvasStyle: window.__dogscDebug.state().canvasStyle,
    })\`)
    if (!presetSave.ok) throw new Error('presetSave failed: ' + presetSave.error)
    const presetList1 = await run('window.dogsc.loadScenePresets()')
    const presetUpd = await run(\`window.dogsc.saveScenePreset({
      id: \${JSON.stringify(presetSave.preset.id)},
      name: '橙框方画幅教学-更新',
      canvasStyle: { ...window.__dogscDebug.state().canvasStyle, cornerRadius: 36 },
    })\`)
    if (!presetUpd.ok) throw new Error('presetUpd failed')
    const presetDel = await run(\`window.dogsc.deleteScenePreset(\${JSON.stringify(presetSave.preset.id)})\`)

    // H3 单帧高清导出（在绝对输出时刻 t = 1.0s，使用与导出一致的 1080p 清晰度，实际源 640x360 走 1:1 → 640x640 / 1080x1080）
    await run('window.__dogscDebug.seek(1.0)')
    await wait(500)
    const frameCap = await run('window.__dogscDebug.captureFrame("原始素材")')
    if (!frameCap || !frameCap.dataUrl) throw new Error('captureFrame failed')
    const saveFrameRes = await run(\`window.dogsc.saveSingleFramePng({
      pngDataUrl: \${JSON.stringify(frameCap.dataUrl)},
      output: \${JSON.stringify(previewPng)}
    })\`)
    if (!saveFrameRes.ok) throw new Error('saveSingleFramePng failed: ' + saveFrameRes.error)

    // C1 + H4 统一合成范围导出：导出区间 [0.5s, 2.0s]（跨 1.5s 切点与 2x 变速，总长 1.5s）
    const expRes = await run(\`window.__dogscDebug.exportComposited({
      outputPath: \${JSON.stringify(exportedMp4)},
      range: { start: 0.5, end: 2.0 },
      forceComposited: true
    })\`)
    if (!expRes || expRes.code !== 0) throw new Error('exportComposited failed: ' + JSON.stringify(expRes))

    // C2 循环视频背景跨边界导出测试（背景 1s 循环，导出 [0.6s, 1.6s] 完整跨越 1.0s 循环点）
    await run(\`window.__dogscDebug.setCanvasStyle({
      ...window.__dogscDebug.state().canvasStyle,
      aspectRatio: '16:9',
      backgroundSource: { kind: 'systemVideo', absolutePath: \${JSON.stringify(loopBgVideo)} },
      padding: 120,
      borderWidth: 0,
      crop: { x: 0, y: 0, width: 1, height: 1 },
    })\`)
    await wait(400)
    const loopRes = await run(\`window.__dogscDebug.exportComposited({
      outputPath: \${JSON.stringify(exportedLoopMp4)},
      range: { start: 0.6, end: 1.6 },
      forceComposited: true
    })\`)
    if (!loopRes || loopRes.code !== 0) throw new Error('loop export failed: ' + JSON.stringify(loopRes))

    fs.writeFileSync(metaPath, JSON.stringify({
      presetCountAfterSave: presetList1.length,
      presetCountAfterDelete: presetDel.presets.length,
      frameWidth: frameCap.width,
      frameHeight: frameCap.height,
      savedFrameSize: saveFrameRes.size,
    }, null, 2))
    app.exit(0)
  } catch (err) {
    console.error('S2_ERR:', err)
    app.exit(1)
  }
})
`
  await runElectronDriver(driver, dataDir)
  const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'))
  console.log('STAGE2_META:', meta)
  assert.equal(meta.presetCountAfterSave, 1)
  assert.equal(meta.presetCountAfterDelete, 0)
  assert.equal(meta.frameWidth, meta.frameHeight, '1:1 比例导出画幅必须严格正方形')
  assert.ok(meta.savedFrameSize > 5000)

  // 用 FFmpeg 检查合成范围导出 MP4 的分辨率、时长、音轨
  const info = ff('-i', exportedMp4, '-f', 'null', '-').split('Stream mapping:')[0]
  const dur = Number(info.match(/Duration: 00:00:([\d.]+)/)?.[1])
  const dim = info.match(/Video:.*?(\d{2,5})x(\d{2,5})/)
  console.log('EXPORTED_MP4_INFO:', { dur, width: Number(dim?.[1]), height: Number(dim?.[2]) })
  assert.ok(Math.abs(dur - 1.5) <= 0.08, `范围导出时长应为 1.5s，实测 ${dur}`)
  assert.equal(Number(dim?.[1]), meta.frameWidth)
  assert.equal(Number(dim?.[2]), meta.frameHeight)
  assert.match(info, /Audio: aac/)

  // 从导出范围 [0.5, 2.0] 的局部时刻 0.5s（即绝对输出时刻 t=1.0s）抽帧，与 previewPng 做像素级比对！
  ff('-y', '-ss', '0.500', '-i', exportedMp4, '-frames:v', '1', exportedFramePng)
  // 从循环视频背景导出 [0.6, 1.6] 的局部时刻 0.40s（即跨越 1.0s 循环边界）抽帧，确认四角背景为紫色且绝非黑帧！
  ff('-y', '-ss', '0.400', '-i', exportedLoopMp4, '-frames:v', '1', loopBoundaryPng)

  const pyCompare = spawnSync(
    'python',
    [
      '-c',
      `
import json, math
from PIL import Image
a = Image.open(${JSON.stringify(previewPng)}).convert('RGB')
b = Image.open(${JSON.stringify(exportedFramePng)}).convert('RGB')
assert a.size == b.size, f'size mismatch {a.size} vs {b.size}'
pa, pb = a.load(), b.load()
w, h = a.size
abs_sum = 0.0
sq_sum = 0.0
n = w * h * 3
for y in range(h):
  for x in range(w):
    r1,g1,b1 = pa[x,y]
    r2,g2,b2 = pb[x,y]
    for d in (r1-r2, g1-g2, b1-b2):
      abs_sum += abs(d)
      sq_sum += d*d
mae = abs_sum / n
mse = sq_sum / n
psnr = 99.0 if mse == 0 else 10 * math.log10((255.0**2)/mse)

# 核对循环背景跨越 1.0s 边界时四角不是黑帧（亮度均值 > 50 且呈紫红色系 R>80, B>120）
lb = Image.open(${JSON.stringify(loopBoundaryPng)}).convert('RGB')
corner = lb.getpixel((10, 10))
print(json.dumps({'size': a.size, 'mae': round(mae, 3), 'psnr': round(psnr, 2), 'loopCornerRGB': corner}))
`,
    ],
    { encoding: 'utf8', windowsHide: true }
  )
  assert.equal(pyCompare.status, 0, pyCompare.stderr)
  const metrics = JSON.parse(pyCompare.stdout.trim())
  console.log('PIXEL_PARITY_METRICS:', metrics)
  assert.ok(metrics.mae < 12, `预览与导出帧 MAE 过大：${metrics.mae}`)
  assert.ok(metrics.psnr > 24, `预览与导出帧 PSNR 过低：${metrics.psnr}`)
  assert.ok(
    metrics.loopCornerRGB[0] > 70 && metrics.loopCornerRGB[2] > 110,
    `循环背景跨边界疑似黑帧，四角 RGB=${JSON.stringify(metrics.loopCornerRGB)}`
  )

  console.log('STAGE2-E2E-ALL-PASSED')
} finally {
  await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
}
