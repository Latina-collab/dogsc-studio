/**
 * DogSC Windows — Stage 9 实测脚本（H1 / H2 / H5 / H6 / H7 / G8 / G9 / G11）
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const FFMPEG = path.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')

function ff(args) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostdin', ...args], { encoding: 'utf8' })
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' }
}

function probeDuration(filePath) {
  const r = ff(['-i', filePath])
  const m = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(r.stderr)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0
}

function inspectGifWithPil(gifPath) {
  const py = `
import json, sys
from PIL import Image, ImageSequence
im = Image.open(sys.argv[1])
frames = getattr(im, 'n_frames', 1)
loop = im.info.get('loop', -1)
w, h = im.size
seq = [f.convert('RGB') for f in ImageSequence.Iterator(im)]
f0 = seq[0].getpixel((w // 2, h // 2))
fl = seq[-1].getpixel((w // 2, h // 2))
print(json.dumps({"format": im.format, "width": w, "height": h, "frames": len(seq), "loop": loop, "firstRgb": list(f0), "lastRgb": list(fl)}))
`
  const r = spawnSync('python', ['-c', py, gifPath], { encoding: 'utf8' })
  assert.equal(r.status, 0, `PIL 检查 GIF 失败: ${r.stderr}`)
  return JSON.parse(r.stdout.trim())
}

function compareDataUrlPngs(dataUrlA, dataUrlB) {
  const bufA = Buffer.from(dataUrlA.replace(/^data:image\/png;base64,/, ''), 'base64')
  const bufB = Buffer.from(dataUrlB.replace(/^data:image\/png;base64,/, ''), 'base64')
  return { exactByteEqual: bufA.equals(bufB), sizeA: bufA.length, sizeB: bufB.length }
}

async function main() {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-stage9-'))
  const dataDir = path.join(workDir, 'data')
  const expDir = path.join(workDir, 'exports')
  await fs.mkdir(dataDir, { recursive: true })
  await fs.mkdir(expDir, { recursive: true })

  // 1. 生成 5.0s 动态 720p 画面（用于 H1 GPU/CPU 对比 & H7 自定义码率实测）
  const dynVideo = path.join(workDir, 'dynamic_5s.mp4')
  assert.equal(
    ff([
      '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=5.0',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=5.0',
      '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
      dynVideo,
    ]).code,
    0,
    '生成 5s 动态素材失败'
  )

  // 2. 生成 1.5s 红→蓝渐变视频（用于 H2 GIF 帧序与色彩验证）
  const colorVideo = path.join(workDir, 'color_gif_src.mp4')
  assert.equal(
    ff([
      '-y',
      '-f', 'lavfi', '-i', 'color=c=#E62020:s=640x360:r=24:d=0.75',
      '-f', 'lavfi', '-i', 'color=c=#2040E6:s=640x360:r=24:d=0.75',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      colorVideo,
    ]).code,
    0,
    '生成 GIF 测试视频失败'
  )

  // 预创建已有成片文件供 H6 取消保护验证
  const keepFile = path.join(expDir, 'existing_keep.mp4')
  const sentinel = Buffer.from('DOGSC-EXISTING-SENTINEL-2026')
  await fs.writeFile(keepFile, sentinel)

  const cfg = {
    dynVideo,
    colorVideo,
    expDir,
    outHw: path.join(expDir, 'h1_hw.mp4'),
    outSw: path.join(expDir, 'h1_sw.mp4'),
    outFallback: path.join(expDir, 'h1_fallback.mp4'),
    outGif: path.join(expDir, 'h2_anim.gif'),
    outLowBr: path.join(expDir, 'h7_low_800k.mp4'),
    outHighBr: path.join(expDir, 'h7_high_6000k.mp4'),
    keepFile,
  }
  const cfgPath = path.join(workDir, 'cfg.json')
  await fs.writeFile(cfgPath, JSON.stringify(cfg), 'utf8')

  const rendererFn = async function (c) {
    try {
      const desc = await window.dogsc.describeMedia(c.dynVideo)
      window.__dogscDebug.loadAsset({
        id: 'asset-s9',
        path: c.dynVideo,
        name: 'dynamic_5s.mp4',
        duration: desc.duration || 5.0,
        width: desc.width || 1280,
        height: desc.height || 720,
        fps: desc.fps || 30,
        size: desc.size || 1000,
        origin: 'import',
        createdAt: Date.now(),
        thumbnails: [],
      })
      await new Promise(r => setTimeout(r, 250))

      const segs5s = [{ sourceStart: 0, sourceDuration: 5.0, playbackRate: 1 }]

      // --- H1: 硬件加速 vs 软件编码 vs 硬件故障自动回退
      const hwRes = await window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: c.outHw,
        segments: segs5s,
        options: { format: 'mp4', videoCodec: 'h264', quality: 'high', resolution: '原始素材', frameRate: 30, volume: 1, hardwareAccel: 'auto' },
      })
      const swRes = await window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: c.outSw,
        segments: segs5s,
        options: { format: 'mp4', videoCodec: 'h264', quality: 'high', resolution: '原始素材', frameRate: 30, volume: 1, hardwareAccel: 'off' },
      })
      const fbRes = await window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: c.outFallback,
        segments: segs5s,
        options: { format: 'mp4', videoCodec: 'h264', quality: 'high', resolution: '原始素材', frameRate: 30, volume: 1, hardwareAccel: 'auto', simulateHardwareFailure: true },
      })

      // --- H2: GIF 导出
      const gifRes = await window.dogsc.exportTimeline({
        input: c.colorVideo,
        output: c.outGif,
        segments: [{ sourceStart: 0, sourceDuration: 1.5, playbackRate: 1 }],
        options: { format: 'gif', gifWidth: 480, gifFps: 15, gifLoop: 0, volume: 0 },
      })

      // --- H7: 自定义码率（越界拒绝 + 800kbps vs 6000kbps 对比）
      const badLowBr = await window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: c.outLowBr,
        segments: segs5s,
        options: { format: 'mp4', videoCodec: 'h264', bitrateMode: 'custom', customBitrateKbps: 100, hardwareAccel: 'off', volume: 1 },
      })
      const lowBrRes = await window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: c.outLowBr,
        segments: segs5s,
        options: { format: 'mp4', videoCodec: 'h264', bitrateMode: 'custom', customBitrateKbps: 800, hardwareAccel: 'off', volume: 1 },
      })
      const highBrRes = await window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: c.outHighBr,
        segments: segs5s,
        options: { format: 'mp4', videoCodec: 'h264', bitrateMode: 'custom', customBitrateKbps: 6000, hardwareAccel: 'off', volume: 1 },
      })

      // --- H5: 批量队列（同名自动重命名 + 单项失败隔离）
      const p1 = await window.dogsc.resolveUniqueExportPath({ dir: c.expDir, fileName: 'batch_demo.mp4' })
      const b1 = await window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: p1.path,
        segments: [{ sourceStart: 0, sourceDuration: 1.0, playbackRate: 1 }],
        options: { format: 'mp4', videoCodec: 'h264', quality: 'compact', hardwareAccel: 'auto', volume: 1 },
      })
      const bFail = await window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: c.expDir + '/bad_fail.mp4',
        segments: [{ sourceStart: 0, sourceDuration: 1.0, playbackRate: 1 }],
        options: { format: 'mp4', videoCodec: 'h264', bitrateMode: 'custom', customBitrateKbps: 999999, volume: 1 },
      })
      const p3 = await window.dogsc.resolveUniqueExportPath({ dir: c.expDir, fileName: 'batch_demo.mp4' })
      const b3 = await window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: p3.path,
        segments: [{ sourceStart: 0, sourceDuration: 1.0, playbackRate: 1 }],
        options: { format: 'mp4', videoCodec: 'h264', quality: 'compact', hardwareAccel: 'auto', volume: 1 },
      })

      // --- H6: 取消保护已有文件且零临时文件残留
      const requestCancelTest = () => window.dogsc.exportTimeline({
        input: c.dynVideo,
        output: c.keepFile,
        segments: segs5s,
        options: { format: 'mp4', videoCodec: 'h264', quality: 'maximum', hardwareAccel: 'off', volume: 1 },
      })
      const immediate = requestCancelTest()
      const accepted = await window.dogsc.cancelTimelineExport()
      const early = await immediate
      const cancelPromise = requestCancelTest()
      await new Promise(r => setTimeout(r, 120))
      await window.dogsc.cancelTimelineExport()
      const cancelRes = await cancelPromise

      // --- G8: 自定义快捷键（保存、冲突检测、重读持久化、输入框防误触、恢复默认）
      const defaultSc = await window.dogsc.loadShortcutPreferences()
      const conflictRes = await window.dogsc.saveShortcutPreferences({
        ...defaultSc,
        editor: { ...defaultSc.editor, playPause: 'KeyK', split: 'KeyK' },
      })
      const saveScRes = await window.dogsc.saveShortcutPreferences({
        ...defaultSc,
        editor: { ...defaultSc.editor, playPause: 'KeyK' },
      })
      const reloadedSc = await window.dogsc.loadShortcutPreferences()
      const resetSc = await window.dogsc.resetShortcutPreferences()

      // --- G11: 深浅双主题切换 + 持久化 + 导出单帧零像素变化
      window.__dogscDebug.setThemeMode('dark')
      await new Promise(r => setTimeout(r, 120))
      const darkBg = getComputedStyle(document.querySelector('.ant-layout')).backgroundColor
      const darkFrame = await window.__dogscDebug.captureFrame('1080p')

      window.__dogscDebug.setThemeMode('light')
      await new Promise(r => setTimeout(r, 120))
      const lightBg = getComputedStyle(document.querySelector('.ant-layout')).backgroundColor
      const savedUi = await window.dogsc.loadUiPreferences()
      const lightFrame = await window.__dogscDebug.captureFrame('1080p')

      // 恢复深色默认
      window.__dogscDebug.setThemeMode('dark')
      await new Promise(r => setTimeout(r, 80))

      // --- G9: 中文界面实检（核心入口全部为中文，无 undefined/NaN 漏出）
      const bodyText = document.body.innerText || ''
      const expectedZh = ['工程', '保存', '素材库', '多轨', '字幕与 AI', '存储', '批量', '设置', '导出']
      const missingZh = expectedZh.filter(t => !bodyText.includes(t))
      const hasBadToken = bodyText.includes('undefined') || bodyText.includes('NaN')

      return {
        h1: {
          hw: { code: hwRes.code, encoder: hwRes.encoderUsed, ms: hwRes.elapsedMs },
          sw: { code: swRes.code, encoder: swRes.encoderUsed, ms: swRes.elapsedMs },
          fb: { code: fbRes.code, encoder: fbRes.encoderUsed, fallbackUsed: fbRes.fallbackUsed, reason: fbRes.fallbackReason },
        },
        h2: { code: gifRes.code },
        h5: { p1: p1.path, b1Code: b1.code, bFailCode: bFail.code, p3: p3.path, b3Code: b3.code },
        h6: { cancelCode: cancelRes.code, accepted, earlyCode: early.code },
        h7: { badLowCode: badLowBr.code, badLowErr: badLowBr.stderr, lowCode: lowBrRes.code, highCode: highBrRes.code },
        g8: {
          conflictOk: conflictRes.ok,
          conflictCount: (conflictRes.conflicts || []).length,
          saveOk: saveScRes.ok,
          reloadedPlayPause: reloadedSc.editor.playPause,
          resetPlayPause: resetSc.editor.playPause,
        },
        g9: { missingZh, hasBadToken },
        g11: { darkBg, lightBg, persistedTheme: savedUi.themeMode, darkFrame, lightFrame },
      }
    } catch (e) {
      return { __err: String(e && e.stack ? e.stack : e) }
    }
  }

  const driverPath = path.join(workDir, 'driver.cjs')
  const resultPath = path.join(workDir, 'result.json')
  await fs.writeFile(
    driverPath,
    `
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
process.env.DOGSC_DATA_DIR = ${JSON.stringify(dataDir)};
require(path.join(${JSON.stringify(ROOT)}, 'dist', 'main', 'index.js'));

app.whenReady().then(async () => {
  try {
    let win = null;
    for (let i = 0; i < 80; i++) {
      const w = BrowserWindow.getAllWindows()[0];
      if (w && !w.isDestroyed()) {
        const ready = await w.webContents.executeJavaScript('Boolean(window.__dogscDebug && window.dogsc)').catch(() => false);
        if (ready) { win = w; break; }
      }
      await new Promise(r => setTimeout(r, 150));
    }
    if (!win) throw new Error('Window not ready');
    const cfgJson = fs.readFileSync(${JSON.stringify(cfgPath)}, 'utf8');
    const res = await win.webContents.executeJavaScript('(' + ${JSON.stringify(rendererFn.toString())} + ')(' + cfgJson + ')');
    if (res && res.__err) { console.error('RENDERER_THREW:', res.__err); app.exit(1); return; }
    fs.writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify(res), 'utf8');
    app.exit(0);
  } catch (err) {
    console.error('DRIVER_ERROR:', err);
    app.exit(1);
  }
});
`,
    'utf8'
  )

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(ELECTRON, [driverPath], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr.on('data', d => { err += d.toString() })
    child.on('error', reject)
    child.on('close', code => {
      if (code !== 0) console.error(err.slice(-1500))
      resolve(code ?? -1)
    })
  })
  assert.equal(exitCode, 0, 'Stage 9 Electron 驱动应正常退出')

  const res = JSON.parse(await fs.readFile(resultPath, 'utf8'))

  // H1 核验
  assert.equal(res.h1.hw.code, 0, 'H1 硬件编码导出成功')
  assert.equal(res.h1.hw.encoder, 'h264_nvenc', 'H1 本机 RTX 5060 应启用 h264_nvenc')
  assert.equal(res.h1.sw.code, 0, 'H1 软件编码对照导出成功')
  assert.equal(res.h1.sw.encoder, 'libx264')
  assert.equal(res.h1.fb.code, 0, 'H1 硬件故障回退导出成功')
  assert.equal(res.h1.fb.fallbackUsed, true)
  assert.equal(res.h1.fb.encoder, 'libx264')
  const hwDur = probeDuration(cfg.outHw)
  assert.ok(Math.abs(hwDur - 5.0) < 0.25, `H1 导出时长异常: ${hwDur}`)

  // H2 GIF 核验
  assert.equal(res.h2.code, 0, 'H2 GIF 导出成功')
  const gifInfo = inspectGifWithPil(cfg.outGif)
  assert.equal(gifInfo.format, 'GIF')
  assert.equal(gifInfo.width, 480)
  assert.ok(gifInfo.frames >= 18, `H2 GIF 帧数不足: ${gifInfo.frames}`)
  assert.equal(gifInfo.loop, 0)
  assert.ok(gifInfo.firstRgb[0] > 180 && gifInfo.firstRgb[2] < 80, `H2 首帧应偏红: ${gifInfo.firstRgb}`)
  assert.ok(gifInfo.lastRgb[2] > 180 && gifInfo.lastRgb[0] < 80, `H2 末帧应偏蓝: ${gifInfo.lastRgb}`)

  // H5 批量队列核验
  assert.equal(res.h5.b1Code, 0)
  assert.notEqual(res.h5.bFailCode, 0, 'H5 异常任务应失败隔离')
  assert.equal(res.h5.b3Code, 0, 'H5 单项失败后后续任务仍应完成')
  assert.notEqual(res.h5.p1, res.h5.p3, 'H5 同名任务应自动重命名不覆盖')
  assert.ok(res.h5.p3.endsWith('batch_demo_1.mp4'), `H5 重命名不符合预期: ${res.h5.p3}`)

  // H6 取消与临时文件清理核验
  assert.equal(res.h6.accepted, true, 'H6 探测时取消应被接受')
  assert.equal(res.h6.earlyCode, -2)
  assert.equal(res.h6.cancelCode, -2)
  const keepAfter = await fs.readFile(keepFile)
  assert.ok(keepAfter.equals(sentinel), 'H6 取消或中断绝不可破坏已有同名成片')
  const expFiles = await fs.readdir(expDir)
  const leftoverTmp = expFiles.filter(f => f.includes('.tmp') || f.startsWith('.dogsc-'))
  assert.equal(leftoverTmp.length, 0, `H6 存在临时文件残留: ${leftoverTmp.join(', ')}`)

  // H7 自定义码率核验
  assert.notEqual(res.h7.badLowCode, 0, 'H7 超界码率应被拒绝')
  assert.equal(res.h7.lowCode, 0)
  assert.equal(res.h7.highCode, 0)
  const lowSize = (await fs.stat(cfg.outLowBr)).size
  const highSize = (await fs.stat(cfg.outHighBr)).size
  const lowKbps = Math.round((lowSize * 8) / 5 / 1000)
  const highKbps = Math.round((highSize * 8) / 5 / 1000)
  assert.ok(highSize > lowSize * 3, `H7 高码率体积(${highSize})应显著大于低码率(${lowSize})`)

  // G8 快捷键核验
  assert.equal(res.g8.conflictOk, false, 'G8 冲突快捷键应拒绝保存')
  assert.ok(res.g8.conflictCount >= 1)
  assert.equal(res.g8.saveOk, true)
  assert.equal(res.g8.reloadedPlayPause, 'KeyK', 'G8 快捷键应持久化生效')
  assert.equal(res.g8.resetPlayPause, 'Space', 'G8 恢复默认应生效')

  // G9 中文界面审计核验
  assert.deepEqual(res.g9.missingZh, [], `G9 缺少中文入口: ${res.g9.missingZh}`)
  assert.equal(res.g9.hasBadToken, false, 'G9 界面不得出现 undefined/NaN')

  // G11 深浅主题与导出零像素影响核验
  assert.notEqual(res.g11.darkBg, res.g11.lightBg, 'G11 深浅主题背景色应明显切换')
  assert.equal(res.g11.persistedTheme, 'light', 'G11 主题偏好应持久化')
  const frameDiff = compareDataUrlPngs(res.g11.darkFrame.dataUrl, res.g11.lightFrame.dataUrl)
  assert.equal(frameDiff.exactByteEqual, true, 'G11 深浅主题切换不得改变渲染/导出帧像素（字节完全一致）')

  const summary = {
    stage9Passed: true,
    h1: { ...res.h1, hwDuration: Number(hwDur.toFixed(2)) },
    h2Gif: gifInfo,
    h5Batch: { first: path.basename(res.h5.p1), third: path.basename(res.h5.p3), failIsolated: true },
    h6Cancel: { existingIntact: true, leftoverTmpCount: 0, cancelCode: res.h6.cancelCode },
    h7Bitrate: { lowSizeBytes: lowSize, lowActualKbps: lowKbps, highSizeBytes: highSize, highActualKbps: highKbps, ratio: Number((highSize / lowSize).toFixed(2)) },
    g8Shortcuts: res.g8,
    g9ZhAudit: res.g9,
    g11Theme: { darkBg: res.g11.darkBg, lightBg: res.g11.lightBg, persistedTheme: res.g11.persistedTheme, exportFrameExactByteEqual: frameDiff.exactByteEqual },
  }
  console.log(JSON.stringify(summary, null, 2))
  console.log('STAGE9-FINAL: ALL PASSED')
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
