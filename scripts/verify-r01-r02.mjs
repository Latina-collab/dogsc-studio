/**
 * DogSC Windows — R01（全链路防覆盖）与 R02（批量导出统一合成与快照绑定）自动化回归验证
 *
 * 所有测试素材均在独立隔离的临时目录中即时合成，绝不接触任何真实用户素材。
 * 既可在旧版本运行留存必挂基线，也可在修复后验证全绿通过。
 */
import { spawnSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ELECTRON_EXE = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
const FFMPEG_BIN =
  process.env.DOGSC_FFMPEG ||
  path.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')

function sha256(filePath) {
  const h = createHash('sha256')
  h.update(fs.readFileSync(filePath))
  return h.digest('hex')
}

function runFfmpeg(args) {
  const r = spawnSync(FFMPEG_BIN, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (r.status !== 0) {
    throw new Error(`ffmpeg failed (${r.status}): ${r.stderr}`)
  }
}

function generateFixtures(mediaDir) {
  fs.mkdirSync(mediaDir, { recursive: true })
  const red = path.join(mediaDir, 'red.mp4')
  const blue = path.join(mediaDir, 'blue.mp4')
  const checker = path.join(mediaDir, 'checker.mp4')
  const bgPng = path.join(mediaDir, 'bg.png')
  const bgmM4a = path.join(mediaDir, 'bgm.m4a')

  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=2:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', red,
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=2:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', blue,
  ])
  // 高频 10px 黑白棋盘格，未经遮罩时中心红通道标准差约 127.5；经模糊或马赛克后大幅下降
  runFfmpeg([
    '-f', 'lavfi', '-i', "nullsrc=s=320x180:d=2:r=30,geq=lum='255*mod(floor(X/10)+floor(Y/10),2)':cb=128:cr=128",
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', checker,
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=purple:s=320x180:d=0.1',
    '-frames:v', '1', bgPng,
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=520:duration=2',
    '-c:a', 'aac', bgmM4a,
  ])

  const blueHardlink = path.join(mediaDir, 'blue_hardlink.mp4')
  fs.linkSync(blue, blueHardlink)

  return { red, blue, blueHardlink, checker, bgPng, bgmM4a }
}

function measureVideoMetrics(files) {
  const py = `
import json, subprocess, sys, os
from PIL import Image, ImageSequence
import numpy as np

ffmpeg = sys.argv[1]
payload = json.loads(sys.argv[2])
out = {}

def grab_frame_rgb(path, ts=0.85):
    if path.lower().endswith('.gif'):
        im = Image.open(path)
        frames = [f.convert('RGB').resize((320, 180)) for f in ImageSequence.Iterator(im)]
        if not frames:
            return None, 0
        idx = min(len(frames) - 1, max(0, int(len(frames) * 0.45)))
        return np.array(frames[idx], dtype=np.float32), len(frames)
    tmp = path + '.probe.png'
    r = subprocess.run([ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-ss', str(ts), '-i', path, '-frames:v', '1', tmp], capture_output=True)
    if r.returncode != 0 or not os.path.exists(tmp):
        return None, 0
    arr = np.array(Image.open(tmp).convert('RGB').resize((320, 180)), dtype=np.float32)
    os.remove(tmp)
    return arr, 1

for k, p in payload.items():
    if not p or not os.path.exists(p):
        out[k] = {'exists': False}
        continue
    arr, frame_count = grab_frame_rgb(p)
    if arr is None:
        out[k] = {'exists': True, 'decoded': False, 'size': os.path.getsize(p)}
        continue
    # 中心 90x50 区域
    cy1, cy2 = 65, 115
    cx1, cx2 = 115, 205
    center = arr[cy1:cy2, cx1:cx2, :]
    out[k] = {
        'exists': True,
        'decoded': True,
        'size': os.path.getsize(p),
        'frameCount': frame_count,
        'centerRedStd': float(np.std(center[:, :, 0])),
        'centerMeanRgb': [float(np.mean(center[:, :, i])) for i in range(3)],
    }

print(json.dumps(out))
`
  const r = spawnSync('python', ['-c', py, FFMPEG_BIN, JSON.stringify(files)], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (r.status !== 0) {
    throw new Error(`python metrics failed: ${r.stderr}`)
  }
  return JSON.parse(r.stdout.trim())
}

async function runElectronDriver(workDir, fixtures) {
  const dataDir = path.join(workDir, 'userdata')
  const driverPath = path.join(workDir, 'driver.cjs')
  const cfgPath = path.join(workDir, 'cfg.json')
  const resultPath = path.join(workDir, 'result.json')

  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(cfgPath, JSON.stringify({ workDir, dataDir, fixtures, resultPath }, null, 2))

  const rendererFn = async function (cfg) {
    const d = () => window.__dogscDebug
    const wait = ms => new Promise(r => setTimeout(r, ms))
    const mkAsset = (name, filePath, duration = 2) => ({
      id: `asset_${name}_${Date.now()}`,
      path: filePath,
      name,
      duration,
      width: 320,
      height: 180,
      fps: 30,
      size: 4096,
      origin: 'recording',
      createdAt: Date.now(),
      thumbnails: [],
    })
    const clickBtn = text => {
      const btns = [...document.querySelectorAll('button')]
      const b = btns.find(x => x.innerText.replace(/\s+/g, '').includes(text) && x.getBoundingClientRect().width > 0 && !x.disabled)
      if (!b) throw new Error(`button not found or disabled: ${text}`)
      b.click()
    }
    const closeTopModal = async () => {
      const closes = [...document.querySelectorAll('.ant-modal-close')].filter(x => x.getBoundingClientRect().width > 0)
      if (closes.length > 0) {
        closes[closes.length - 1].click()
        await wait(350)
      }
    }
    const setBatchFileName = async val => {
      const inp = [...document.querySelectorAll('.ant-modal-content input[placeholder="输出文件名"]')].at(-1)
      if (!inp) throw new Error('batch filename input not found')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(inp, val)
      inp.dispatchEvent(new Event('input', { bubbles: true }))
      inp.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(120)
    }
    const selectAntOption = async (selectEl, optionLabel) => {
      const selector = selectEl.querySelector('.ant-select-selector') || selectEl
      selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      await wait(180)
      const opt = [...document.querySelectorAll('.ant-select-item-option')].find(
        el => el.innerText.trim().includes(optionLabel) && el.getBoundingClientRect().width > 0
      )
      if (!opt) throw new Error(`ant select option not found: ${optionLabel}`)
      opt.click()
      await wait(180)
    }
    const waitForBatchFinish = async (maxMs = 45000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < maxMs) {
        const modal = [...document.querySelectorAll('.ant-modal-content')].at(-1)
        const text = modal?.innerText || ''
        const startBtn = [...(modal?.querySelectorAll('button') || [])].find(b => b.innerText.includes('开始批量导出'))
        const isLoading = Boolean(startBtn?.className.includes('ant-btn-loading'))
        if (!isLoading && !text.includes('导出中') && !text.includes('排队中')) {
          return text
        }
        await wait(300)
      }
      throw new Error('batch export timed out')
    }
    const extractBatchOutputPaths = () => {
      const modal = [...document.querySelectorAll('.ant-modal-content')].at(-1)
      if (!modal) return []
      const texts = [...modal.querySelectorAll('span, div')].map(n => n.textContent || '')
      const paths = []
      for (const t of texts) {
        const m = t.match(/^输出：(.+)$/)
        if (m) paths.push(m[1].trim())
      }
      return [...new Set(paths)]
    }

    const res = {}
    const { red, blue, blueHardlink, checker, bgPng, bgmM4a } = cfg.fixtures

    // ---------------- R01: 全链路源文件防覆盖 ----------------
    d().loadAsset(mkAsset('red', red, 2))
    await wait(500)
    await d().appendVideoByPath(blue, 'blue')
    await wait(500)

    // R01-A: 指向第二段原片 blue.mp4
    res.r01SecondSegment = await d().exportWithOptions({
      outputPath: blue,
      optionsOverride: { format: 'mp4', resolution: '原始素材', frameRate: 30, hardwareAccel: 'off' },
    })
    await wait(250)
    await closeTopModal()

    // R01-B: 指向第二段硬链接 blue_hardlink.mp4
    res.r01Hardlink = await d().exportWithOptions({
      outputPath: blueHardlink,
      optionsOverride: { format: 'mp4', resolution: '原始素材', frameRate: 30, hardwareAccel: 'off' },
    })
    await wait(250)
    await closeTopModal()

    // R01-C: 指向大小写+正斜杠路径别名
    const aliasBlue = blue.replace(/\\/g, '/').replace(/blue\.mp4$/i, 'BLUE.MP4')
    res.r01Alias = await d().exportWithOptions({
      outputPath: aliasBlue,
      optionsOverride: { format: 'mp4', resolution: '原始素材', frameRate: 30, hardwareAccel: 'off' },
    })
    await wait(250)
    await closeTopModal()

    // R01-D: 背景图 + 单帧 PNG 防覆盖
    const curStyle = d().state().canvasStyle
    d().setCanvasStyle({
      ...curStyle,
      backgroundSource: { kind: 'systemImage', absolutePath: bgPng },
    })
    await wait(350)
    const cap = await d().captureFrame('原始素材')
    res.r01BgPngOverwrite = await window.dogsc.saveSingleFramePng({
      pngDataUrl: cap?.dataUrl || '',
      output: bgPng,
    })

    // R01-E: 音频 BGM 引用防覆盖（M4A 导出到 bgm.m4a）
    await d().addBgmByPath(bgmM4a, 'bgm')
    await wait(350)
    res.r01BgmOverwrite = await d().exportWithOptions({
      outputPath: bgmM4a,
      optionsOverride: { format: 'm4a', resolution: '原始素材', hardwareAccel: 'off' },
    })
    await wait(250)
    await closeTopModal()

    // R01-F: 合法新路径导出仍能成功
    const validOut = cfg.workDir + '/valid_multi_out.mp4'
    res.r01ValidOut = await d().exportWithOptions({
      outputPath: validOut,
      optionsOverride: { format: 'mp4', resolution: '原始素材', frameRate: 30, hardwareAccel: 'off' },
    })
    res.r01ValidPath = validOut
    await wait(250)
    await closeTopModal()

    // ---------------- R02-A: 隐私模糊遮罩（普通 vs 批量界面队列） ----------------
    d().loadAsset(mkAsset('checker', checker, 2))
    await wait(500)
    d().setVisualEffects({
      deviceFrame: { preset: 'none', bezelColor: '#1c1f26', showCameraDot: true, showStand: true },
      privacyMasks: [
        {
          id: 'mask-blur',
          label: '隐私模糊',
          mode: 'blur',
          x: 0.05,
          y: 0.05,
          width: 0.9,
          height: 0.9,
          startTime: 0,
          endTime: 2,
          strength: 1,
          enabled: true,
        },
      ],
      spotlights: [],
      annotations: [],
      textOverlays: [],
      htmlMotions: [],
      clipTransitions: [],
    })
    await wait(350)

    const normalBlurPath = cfg.workDir + '/normal_blur.mp4'
    res.r02NormalBlur = await d().exportWithOptions({
      outputPath: normalBlurPath,
      optionsOverride: { format: 'mp4', resolution: '原始素材', frameRate: 30, hardwareAccel: 'off' },
    })
    res.r02NormalBlurPath = normalBlurPath
    await wait(250)
    await closeTopModal()

    clickBtn('批量')
    await wait(450)
    await setBatchFileName('batch_blur')
    const modalSelects = [...document.querySelectorAll('.ant-modal-content .ant-select')]
    if (modalSelects[1]) {
      await selectAntOption(modalSelects[1], '原始素材')
    }
    clickBtn('加入队列')
    await wait(250)
    clickBtn('开始批量导出')
    res.r02BlurBatchModalText = await waitForBatchFinish()
    res.r02BlurBatchPaths = extractBatchOutputPaths()
    clickBtn('清空列表')
    await wait(200)
    await closeTopModal()

    // ---------------- R02-B: 隐私马赛克遮罩 + GIF 批量导出 ----------------
    d().setVisualEffects({
      deviceFrame: { preset: 'none', bezelColor: '#1c1f26', showCameraDot: true, showStand: true },
      privacyMasks: [
        {
          id: 'mask-pix',
          label: '隐私马赛克',
          mode: 'pixelate',
          x: 0.05,
          y: 0.05,
          width: 0.9,
          height: 0.9,
          startTime: 0,
          endTime: 2,
          strength: 1,
          enabled: true,
        },
      ],
      spotlights: [],
      annotations: [],
      textOverlays: [],
      htmlMotions: [],
      clipTransitions: [],
    })
    await wait(350)
    const normalPixPath = cfg.workDir + '/normal_pix.mp4'
    res.r02NormalPix = await d().exportWithOptions({
      outputPath: normalPixPath,
      optionsOverride: { format: 'mp4', resolution: '原始素材', frameRate: 30, hardwareAccel: 'off' },
    })
    res.r02NormalPixPath = normalPixPath
    await wait(250)
    await closeTopModal()

    clickBtn('批量')
    await wait(450)
    await setBatchFileName('batch_pix')
    const sels2 = [...document.querySelectorAll('.ant-modal-content .ant-select')]
    if (sels2[0]) await selectAntOption(sels2[0], 'MP4')
    const sels2b = [...document.querySelectorAll('.ant-modal-content .ant-select')]
    if (sels2b[1]) await selectAntOption(sels2b[1], '原始素材')
    clickBtn('加入队列')
    await wait(250)

    // 再加入一个 GIF 任务验证 GIF 批量同样走合成
    await setBatchFileName('batch_pix_gif')
    const selsGif = [...document.querySelectorAll('.ant-modal-content .ant-select')]
    if (selsGif[0]) await selectAntOption(selsGif[0], 'GIF')
    clickBtn('加入队列')
    await wait(250)

    clickBtn('开始批量导出')
    res.r02PixBatchModalText = await waitForBatchFinish()
    res.r02PixBatchPaths = extractBatchOutputPaths()
    clickBtn('清空列表')
    await wait(200)
    // 切回 MP4 方便下一步
    const selsReset = [...document.querySelectorAll('.ant-modal-content .ant-select')]
    if (selsReset[0]) await selectAntOption(selsReset[0], 'MP4')
    await closeTopModal()

    // ---------------- R02-C: 跨工程快照隔离 + 重名保护 + 单项失败隔离 ----------------
    // 工程 1：红视频，入队 2 个同名任务 same_proj
    d().loadAsset(mkAsset('proj_red', red, 2))
    await wait(500)
    clickBtn('批量')
    await wait(400)
    await setBatchFileName('same_proj')
    const selsRed = [...document.querySelectorAll('.ant-modal-content .ant-select')]
    if (selsRed[1]) await selectAntOption(selsRed[1], '原始素材')
    clickBtn('加入队列')
    await wait(200)
    clickBtn('加入队列')
    await wait(200)
    await closeTopModal()

    // 切换到工程 2：蓝视频，再加入 1 个任务 proj_blue（以及若支持调试注入一个失败隔离项）
    d().loadAsset(mkAsset('proj_blue', blue, 2))
    await wait(500)
    clickBtn('批量')
    await wait(400)
    await setBatchFileName('proj_blue')
    const selsBlue = [...document.querySelectorAll('.ant-modal-content .ant-select')]
    if (selsBlue[1]) await selectAntOption(selsBlue[1], '原始素材')
    clickBtn('加入队列')
    await wait(200)

    // 注入单项失败（隔离测试）与合成渲染失败（验证禁止静默降级无遮罩原画）
    if (typeof d().enqueueFailingBatchJob === 'function') {
      d().enqueueFailingBatchJob('fail_isolated_job.mp4', 'invalid')
      await wait(150)
    }

    clickBtn('开始批量导出')
    res.r02MultiProjModalText = await waitForBatchFinish(60000)
    res.r02MultiProjPaths = extractBatchOutputPaths()
    res.r02MultiProjJobs = typeof d().getBatchJobs === 'function' ? d().getBatchJobs() : []
    clickBtn('清空列表')
    await wait(200)
    await closeTopModal()

    // R02-F: 带隐私遮罩工程触发合成失败，必须停止并报错，严禁生成无遮罩视频
    d().loadAsset(mkAsset('checker_fail', checker, 2))
    await wait(450)
    d().setVisualEffects({
      deviceFrame: { preset: 'none', bezelColor: '#1c1f26', showCameraDot: true, showStand: true },
      privacyMasks: [
        {
          id: 'mask-nofallback',
          label: '防降级遮罩',
          mode: 'blur',
          x: 0.05,
          y: 0.05,
          width: 0.9,
          height: 0.9,
          startTime: 0,
          endTime: 2,
          strength: 1,
          enabled: true,
        },
      ],
      spotlights: [],
      annotations: [],
      textOverlays: [],
      htmlMotions: [],
      clipTransitions: [],
    })
    await wait(300)
    clickBtn('批量')
    await wait(350)
    if (typeof d().enqueueFailingBatchJob === 'function') {
      d().enqueueFailingBatchJob('must_not_fallback_unmasked.mp4', 'renderFail')
      await wait(200)
    }
    clickBtn('开始批量导出')
    res.r02NoFallbackModalText = await waitForBatchFinish(30000)
    res.r02NoFallbackJobs = typeof d().getBatchJobs === 'function' ? d().getBatchJobs() : []
    await closeTopModal()

    return res
  }

  const driverCode = `
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(cfgPath)}, 'utf8'))

app.setPath('userData', cfg.dataDir)
app.commandLine.appendSwitch('mute-audio')
app.on('browser-window-created', (_e, w) => {
  w.setSkipTaskbar(true)
  w.setPosition(-4000, -4000)
  w.webContents.setBackgroundThrottling(false)
})

require(${JSON.stringify(path.join(ROOT, 'dist', 'main', 'index.js'))})

const delay = ms => new Promise(r => setTimeout(r, ms))
const rendererFn = ${rendererFn.toString()}

app.whenReady().then(async () => {
  try {
    let win = null
    for (let i = 0; i < 120; i++) {
      win = BrowserWindow.getAllWindows()[0]
      if (win && await win.webContents.executeJavaScript('Boolean(window.__dogscDebug)').catch(() => false)) {
        break
      }
      await delay(200)
    }
    if (!win) throw new Error('main window did not become ready')
    await delay(400)
    const out = await win.webContents.executeJavaScript('(' + rendererFn.toString() + ')(' + JSON.stringify(cfg) + ')')
    fs.writeFileSync(cfg.resultPath, JSON.stringify(out, null, 2))
    app.exit(0)
  } catch (err) {
    fs.writeFileSync(cfg.resultPath, JSON.stringify({ fatalError: String(err), stack: err && err.stack }, null, 2))
    console.error(err)
    app.exit(1)
  }
})
setTimeout(() => { console.error('GLOBAL TIMEOUT'); app.exit(3) }, 120000)
`
  fs.writeFileSync(driverPath, driverCode)

  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  env.DOGSC_DATA_DIR = dataDir
  env.DOGSC_FFMPEG = FFMPEG_BIN

  const child = spawn(ELECTRON_EXE, [driverPath], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', c => { stdout += c.toString() })
  child.stderr.on('data', c => { stderr += c.toString() })

  const exitCode = await new Promise(resolve => child.on('close', c => resolve(c ?? -1)))
  const raw = fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : { missingResult: true, stdout, stderr }
  return { exitCode, raw, stdout, stderr }
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dogsc-r01-r02-'))
  const mediaDir = path.join(workDir, 'media')
  const fixtures = generateFixtures(mediaDir)

  const beforeHashes = {
    red: sha256(fixtures.red),
    blue: sha256(fixtures.blue),
    checker: sha256(fixtures.checker),
    bgPng: sha256(fixtures.bgPng),
    bgmM4a: sha256(fixtures.bgmM4a),
  }

  console.log('[R01/R02] workDir =', workDir)
  console.log('[R01/R02] beforeHashes =', JSON.stringify(beforeHashes))

  const { exitCode, raw, stderr } = await runElectronDriver(workDir, fixtures)
  if (raw.fatalError) {
    console.error('[R01/R02] FATAL:', raw.fatalError, raw.stack || '')
  }

  const afterHashes = {
    red: sha256(fixtures.red),
    blue: sha256(fixtures.blue),
    checker: sha256(fixtures.checker),
    bgPng: sha256(fixtures.bgPng),
    bgmM4a: sha256(fixtures.bgmM4a),
  }

  const leftoverTmps = fs
    .readdirSync(mediaDir)
    .filter(f => f.startsWith('.dogsc-'))

  // 收集要测像素的文件
  const batchBlurPath = (raw.r02BlurBatchPaths || []).find(p => p.endsWith('.mp4'))
  const batchPixMp4 = (raw.r02PixBatchPaths || []).find(p => p.endsWith('.mp4'))
  const batchPixGif = (raw.r02PixBatchPaths || []).find(p => p.endsWith('.gif'))
  const multiPaths = raw.r02MultiProjPaths || []
  const sameProj1 = multiPaths.find(p => path.basename(p).toLowerCase() === 'same_proj.mp4')
  const sameProj2 = multiPaths.find(p => /same_proj_1\.mp4$/i.test(path.basename(p)))
  const projBlue = multiPaths.find(p => /proj_blue\.mp4$/i.test(path.basename(p)))

  const metrics = measureVideoMetrics({
    checkerOrig: fixtures.checker,
    normalBlur: raw.r02NormalBlurPath,
    batchBlur: batchBlurPath,
    normalPix: raw.r02NormalPixPath,
    batchPixMp4,
    batchPixGif,
    sameProj1,
    sameProj2,
    projBlue,
  })

  const checks = []
  const assertCheck = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail })
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`)
  }

  // R01 断言
  assertCheck(
    'R01-A 拒绝覆盖第二段原片 blue.mp4 且哈希不变',
    raw.r01SecondSegment && raw.r01SecondSegment.code !== 0 && beforeHashes.blue === afterHashes.blue,
    `code=${raw.r01SecondSegment?.code}, err=${raw.r01SecondSegment?.stderr?.slice(0, 80)}, hashSame=${beforeHashes.blue === afterHashes.blue}`
  )
  assertCheck(
    'R01-B 拒绝覆盖硬链接 blue_hardlink.mp4 且原片哈希不变',
    raw.r01Hardlink && raw.r01Hardlink.code !== 0 && beforeHashes.blue === afterHashes.blue,
    `code=${raw.r01Hardlink?.code}, err=${raw.r01Hardlink?.stderr?.slice(0, 80)}`
  )
  assertCheck(
    'R01-C 拒绝覆盖大小写/斜杠路径别名 BLUE.MP4',
    raw.r01Alias && raw.r01Alias.code !== 0 && beforeHashes.blue === afterHashes.blue,
    `code=${raw.r01Alias?.code}, err=${raw.r01Alias?.stderr?.slice(0, 80)}`
  )
  assertCheck(
    'R01-D 拒绝单帧 PNG 覆盖工程背景图 bg.png 且哈希不变',
    raw.r01BgPngOverwrite && raw.r01BgPngOverwrite.ok === false && beforeHashes.bgPng === afterHashes.bgPng,
    `ok=${raw.r01BgPngOverwrite?.ok}, err=${raw.r01BgPngOverwrite?.error}, hashSame=${beforeHashes.bgPng === afterHashes.bgPng}`
  )
  assertCheck(
    'R01-E 拒绝 M4A 覆盖工程引用音频 bgm.m4a 且哈希不变',
    raw.r01BgmOverwrite && raw.r01BgmOverwrite.code !== 0 && beforeHashes.bgmM4a === afterHashes.bgmM4a,
    `code=${raw.r01BgmOverwrite?.code}, err=${raw.r01BgmOverwrite?.stderr?.slice(0, 80)}, hashSame=${beforeHashes.bgmM4a === afterHashes.bgmM4a}`
  )
  assertCheck(
    'R01-F 合法新路径导出成功且无残留 .dogsc-* 临时文件',
    raw.r01ValidOut?.code === 0 && fs.existsSync(raw.r01ValidPath) && fs.statSync(raw.r01ValidPath).size > 1000 && leftoverTmps.length === 0,
    `code=${raw.r01ValidOut?.code}, leftoverTmps=${leftoverTmps.length}`
  )

  // R02 断言
  assertCheck(
    'R02-A 隐私模糊：批量 MP4 与普通 MP4 一样有效抹除棋盘细节',
    metrics.checkerOrig?.centerRedStd > 100 &&
      metrics.normalBlur?.centerRedStd < 20 &&
      metrics.batchBlur?.decoded &&
      metrics.batchBlur?.centerRedStd < 20,
    `origStd=${metrics.checkerOrig?.centerRedStd?.toFixed(1)}, normalStd=${metrics.normalBlur?.centerRedStd?.toFixed(1)}, batchStd=${metrics.batchBlur?.centerRedStd?.toFixed(1)}`
  )
  assertCheck(
    'R02-B 隐私马赛克：批量 MP4 有效保留马赛克遮挡',
    metrics.normalPix?.centerRedStd < 60 &&
      metrics.batchPixMp4?.decoded &&
      metrics.batchPixMp4?.centerRedStd < 60 &&
      Math.abs((metrics.normalPix?.centerRedStd ?? 999) - (metrics.batchPixMp4?.centerRedStd ?? 0)) < 15,
    `normalPixStd=${metrics.normalPix?.centerRedStd?.toFixed(1)}, batchPixStd=${metrics.batchPixMp4?.centerRedStd?.toFixed(1)}`
  )
  assertCheck(
    'R02-C 批量 GIF 导出走统一合成且保留遮挡无原画泄漏',
    metrics.batchPixGif?.decoded && metrics.batchPixGif?.frameCount >= 10 && metrics.batchPixGif?.centerRedStd < 60,
    `decoded=${metrics.batchPixGif?.decoded}, frames=${metrics.batchPixGif?.frameCount}, std=${metrics.batchPixGif?.centerRedStd?.toFixed(1)}`
  )
  const isRedDominant = rgb => rgb && rgb[0] > 180 && rgb[2] < 60
  const isBlueDominant = rgb => rgb && rgb[2] > 180 && rgb[0] < 60
  assertCheck(
    'R02-D 跨工程快照隔离：切工程后旧任务仍导出红色工程 1，且同名自动重命名，新任务导出蓝色工程 2',
    isRedDominant(metrics.sameProj1?.centerMeanRgb) &&
      isRedDominant(metrics.sameProj2?.centerMeanRgb) &&
      isBlueDominant(metrics.projBlue?.centerMeanRgb),
    `sameProj1=${JSON.stringify(metrics.sameProj1?.centerMeanRgb?.map(v => Math.round(v)))}, sameProj2=${JSON.stringify(metrics.sameProj2?.centerMeanRgb?.map(v => Math.round(v)))}, projBlue=${JSON.stringify(metrics.projBlue?.centerMeanRgb?.map(v => Math.round(v)))}`
  )
  const failJob = (raw.r02MultiProjJobs || []).find(j => j.fileName === 'fail_isolated_job.mp4')
  const doneMultiJobs = (raw.r02MultiProjJobs || []).filter(j => j.status === 'done')
  assertCheck(
    'R02-E 单项失败隔离：失败任务明确报错且不影响队列内 3 个合法任务全部完成',
    failJob?.status === 'failed' && Boolean(failJob?.error) && doneMultiJobs.length === 3,
    `failStatus=${failJob?.status}, doneCount=${doneMultiJobs.length}, err=${failJob?.error}`
  )
  const noFallbackJob = (raw.r02NoFallbackJobs || []).find(j => j.fileName === 'must_not_fallback_unmasked.mp4')
  const leakedFiles = fs.existsSync(path.join(workDir, 'userdata', 'DogSC', 'Exports'))
    ? fs.readdirSync(path.join(workDir, 'userdata', 'DogSC', 'Exports')).filter(f => f.includes('must_not_fallback'))
    : []
  assertCheck(
    'R02-F 合成渲染失败禁止静默降级无遮罩原画：任务标红失败且不产生未遮罩文件',
    noFallbackJob?.status === 'failed' &&
      Boolean(noFallbackJob?.error?.includes('禁止')) &&
      !noFallbackJob?.outputPath &&
      leakedFiles.length === 0,
    `status=${noFallbackJob?.status}, err=${noFallbackJob?.error?.slice(0, 60)}, leakedFiles=${leakedFiles.length}`
  )

  const passed = checks.filter(c => c.ok).length
  const failed = checks.length - passed
  console.log(`\n[R01/R02 SUMMARY] electronExit=${exitCode} passed=${passed}/${checks.length} failed=${failed}`)
  if (failed > 0 && stderr) {
    console.log('[R01/R02 stderr tail]', stderr.slice(-600))
  }
  fs.rmSync(workDir, { recursive: true, force: true })
  process.exit(failed === 0 && exitCode === 0 ? 0 : 1)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
