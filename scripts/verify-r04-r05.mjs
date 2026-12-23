/**
 * DogSC Windows — R04（统一共享输出时间线：多源/定格/预览/PNG/M4A/范围/波形）与
 * R05（曲线变速在已剪时间轴求值、禁已删内容回流、多源+曲线+转场共存）自动化回归验证脚本。
 *
 * 所有素材均在独立隔离临时目录现合成，绝不触碰真实用户文件。
 */
import { spawn, spawnSync } from 'node:child_process'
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

function runFfmpeg(args) {
  const r = spawnSync(FFMPEG_BIN, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (r.status !== 0) throw new Error(`ffmpeg failed (${r.status}): ${r.stderr}`)
}

function generateFixtures(mediaDir) {
  fs.mkdirSync(mediaDir, { recursive: true })
  const red = path.join(mediaDir, 'red.mp4')
  const blue = path.join(mediaDir, 'blue.mp4')
  const two = path.join(mediaDir, 'two.mp4') // 0-1s 红 440Hz, 1-2s 蓝 1000Hz
  const redGreen = path.join(mediaDir, 'red_green.mp4') // 0-1s 红, 1-2s 绿
  const blueYellow = path.join(mediaDir, 'blue_yellow.mp4') // 0-1s 蓝, 1-2s 黄

  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=2:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', red,
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=2:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', blue,
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=1',
    '-filter_complex', '[0:v][1:a][2:v][3:a]concat=n=2:v=1:a=1[v][a]',
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', two,
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
    '-f', 'lavfi', '-i', 'color=c=lime:s=320x180:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=1',
    '-filter_complex', '[0:v][1:a][2:v][3:a]concat=n=2:v=1:a=1[v][a]',
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', redGreen,
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=1',
    '-f', 'lavfi', '-i', 'color=c=yellow:s=320x180:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=1320:sample_rate=48000:duration=1',
    '-filter_complex', '[0:v][1:a][2:v][3:a]concat=n=2:v=1:a=1[v][a]',
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', blueYellow,
  ])

  return { red, blue, two, redGreen, blueYellow }
}

function analyzeMedia(spec) {
  const py = `
import json, subprocess, sys, os, re, math
from PIL import Image
import numpy as np

ffmpeg = sys.argv[1]
spec = json.loads(sys.argv[2])
out = {}

def probe_dur(p):
    r = subprocess.run([ffmpeg, '-hide_banner', '-i', p], capture_output=True, text=True, encoding='utf-8', errors='replace')
    m = re.search(r'Duration:\\s*(\\d+):(\\d+):(\\d+(?:\\.\\d+)?)', r.stderr)
    return float(m.group(1))*3600 + float(m.group(2))*60 + float(m.group(3)) if m else 0.0

def rgb_at(p, ts):
    if p.lower().endswith('.png'):
        arr = np.array(Image.open(p).convert('RGB'), dtype=np.float32)
        h, w = arr.shape[:2]
        c = arr[h//3:2*h//3, w//3:2*w//3, :]
        return [float(np.mean(c[:,:,i])) for i in range(3)]
    tmp = p + f'.f{int(ts*1000)}.png'
    r = subprocess.run([ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-ss', str(ts), '-i', p, '-frames:v', '1', tmp], capture_output=True)
    if r.returncode != 0 or not os.path.exists(tmp):
        return None
    arr = np.array(Image.open(tmp).convert('RGB'), dtype=np.float32)
    os.remove(tmp)
    h, w = arr.shape[:2]
    c = arr[h//3:2*h//3, w//3:2*w//3, :]
    return [float(np.mean(c[:,:,i])) for i in range(3)]

def scan_all_frames(p):
    tmp_dir = p + '.scan'
    os.makedirs(tmp_dir, exist_ok=True)
    subprocess.run([ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-i', p, '-vf', 'fps=15,scale=64:36', os.path.join(tmp_dir, 'f%04d.png')], capture_output=True)
    files = sorted(f for f in os.listdir(tmp_dir) if f.endswith('.png'))
    has_blue = False
    has_green = False
    has_yellow = False
    max_b = 0.0
    max_g = 0.0
    for f in files:
        arr = np.array(Image.open(os.path.join(tmp_dir, f)).convert('RGB'), dtype=np.float32)
        h, w = arr.shape[:2]
        c = arr[h//4:3*h//4, w//4:3*w//4, :]
        r_m, g_m, b_m = float(np.mean(c[:,:,0])), float(np.mean(c[:,:,1])), float(np.mean(c[:,:,2]))
        max_b = max(max_b, b_m)
        max_g = max(max_g, g_m)
        if b_m > 120 and r_m < 80: has_blue = True
        if g_m > 140 and r_m < 80 and b_m < 80: has_green = True
        if r_m > 160 and g_m > 160 and b_m < 80: has_yellow = True
        os.remove(os.path.join(tmp_dir, f))
    os.rmdir(tmp_dir)
    return {'frames': len(files), 'hasBlue': has_blue, 'hasGreen': has_green, 'hasYellow': has_yellow, 'maxB': max_b, 'maxG': max_g}

def audio_window(p, start, dur):
    r = subprocess.run([
        ffmpeg, '-hide_banner', '-loglevel', 'error',
        '-ss', str(start), '-t', str(dur), '-i', p,
        '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'
    ], capture_output=True)
    if r.returncode != 0 or len(r.stdout) < 64:
        return {'rmsDb': -120.0, 'domFreq': 0.0}
    arr = np.frombuffer(r.stdout, dtype=np.float32)
    rms = float(np.sqrt(np.mean(arr * arr)))
    rms_db = 20.0 * math.log10(max(rms, 1e-6))
    fft = np.abs(np.fft.rfft(arr * np.hanning(len(arr))))
    freqs = np.fft.rfftfreq(len(arr), d=1.0/16000.0)
    idx = int(np.argmax(fft))
    return {'rmsDb': round(rms_db, 2), 'domFreq': round(float(freqs[idx]), 1)}

for key, item in spec.items():
    p = item.get('path')
    if not p or not os.path.exists(p):
        out[key] = {'exists': False}
        continue
    info = {'exists': True, 'size': os.path.getsize(p)}
    if not p.lower().endswith('.png'):
        info['duration'] = round(probe_dur(p), 3)
    if item.get('rgbAt'):
        info['rgb'] = {str(float(t)): rgb_at(p, float(t)) for t in item['rgbAt']}
    if item.get('pngRgb'):
        info['rgb'] = rgb_at(p, 0)
    if item.get('scanFrames'):
        info['scan'] = scan_all_frames(p)
    if item.get('audioWindows'):
        info['audio'] = {w['name']: audio_window(p, w['start'], w['dur']) for w in item['audioWindows']}
    out[key] = info

print(json.dumps(out))
`
  const r = spawnSync('python', ['-c', py, FFMPEG_BIN, JSON.stringify(spec)], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (r.status !== 0) throw new Error(`python analyze failed: ${r.stderr}`)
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
      id: `asset_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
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
    const closeTopModal = async () => {
      const closes = [...document.querySelectorAll('.ant-modal-close')].filter(x => x.getBoundingClientRect().width > 0)
      if (closes.length > 0) {
        closes[closes.length - 1].click()
        await wait(250)
      }
    }
    const exp = async (fileName, format = 'mp4', range = undefined) => {
      const p = cfg.workDir + '/' + fileName
      const r = await d().exportWithOptions({
        outputPath: p,
        range,
        optionsOverride: { format, resolution: '原始素材', frameRate: 30, hardwareAccel: 'off' },
      })
      await wait(220)
      await closeTopModal()
      return { res: r, path: p }
    }

    const out = {}
    const { red, blue, two, redGreen, blueYellow } = cfg.fixtures

    // ---------------- R05-A: 2s(红+蓝) 删蓝段 + 1x 曲线 ----------------
    d().loadAsset(mkAsset('two', two, 2))
    await wait(500)
    d().split(1)
    await wait(250)
    const segsTwo = d().state().segments
    d().remove(segsTwo[1].id)
    await wait(250)
    d().setSpeedCurve({ enabled: true, points: [{ sourceTime: 0, rate: 1 }, { sourceTime: 2, rate: 1 }] })
    await wait(300)
    out.r05aState = {
      outputDuration: d().state().outputDuration,
      segCount: d().state().segments.length,
    }
    out.r05aMp4 = await exp('r05a_cut_curve.mp4', 'mp4')
    out.r05aM4a = await exp('r05a_cut_curve.m4a', 'm4a')

    // ---------------- R05-B: 2s 开 0.5x 恒定曲线（编辑器与 MP4/M4A 均为 4s） ----------------
    d().loadAsset(mkAsset('red_slow', red, 2))
    await wait(450)
    d().setSpeedCurve({ enabled: true, points: [{ sourceTime: 0, rate: 0.5 }, { sourceTime: 2, rate: 0.5 }] })
    await wait(300)
    out.r05bState = { outputDuration: d().state().outputDuration }
    out.r05bMp4 = await exp('r05b_slow_curve.mp4', 'mp4')
    out.r05bM4a = await exp('r05b_slow_curve.m4a', 'm4a')

    // ---------------- R05-C: 多源 + 删段 + 重排 + 转场 + 曲线共存 ----------------
    d().loadAsset(mkAsset('rg', redGreen, 2))
    await wait(450)
    // 删掉 green (1-2s)，保留 red (0-1s)
    d().split(1)
    await wait(200)
    d().remove(d().state().segments[1].id)
    await wait(200)
    // 追加 blueYellow (2s)，分割并删掉 yellow
    await d().appendVideoByPath(blueYellow, 'by')
    await wait(450)
    // 此时段0=red(0..1s), 段1=blueYellow(0..2s) 位于输出 1..3s；在输出 2.0s 分割删掉后段(yellow)
    d().split(2)
    await wait(250)
    const segsRgBy = d().state().segments
    if (segsRgBy.length >= 3) {
      d().remove(segsRgBy[2].id)
      await wait(200)
    }
    // 重排：把蓝段放到红段之前（0..1s 蓝, 1..2s 红）
    d().reorderPrimarySegment(1, 0)
    await wait(250)
    // 设置切点 dissolve 转场 0.4s，先导出无曲线基线，再开 1x 曲线对比
    d().setVisualEffects({
      deviceFrame: { preset: 'none', bezelColor: '#1c1f26', showCameraDot: true, showStand: true },
      privacyMasks: [],
      spotlights: [],
      annotations: [],
      textOverlays: [],
      htmlMotions: [],
      clipTransitions: [{ junctionIndex: 0, type: 'dissolve', duration: 0.4 }],
    })
    await wait(250)
    out.r05cNoCurve = await exp('r05c_nocurve.mp4', 'mp4')
    d().setSpeedCurve({ enabled: true, points: [{ sourceTime: 0, rate: 1 }, { sourceTime: 2, rate: 1 }] })
    await wait(250)
    out.r05cState = {
      outputDuration: d().state().outputDuration,
      segCount: d().state().segments.length,
    }
    out.r05cWithCurve = await exp('r05c_curve_trans.mp4', 'mp4')

    // ---------------- R04-A: 两段各 2s 先红后蓝合轨（预览/PNG/MP4/M4A/范围/波形/重开/撤销） ----------------
    d().loadAsset(mkAsset('red_m', red, 2))
    await wait(500)
    await d().appendVideoByPath(blue, 'blue_m')
    await wait(700)
    out.r04aState = {
      outputDuration: d().state().outputDuration,
      segCount: d().state().segments.length,
      multiCount: d().state().multiSourceSegments.length,
      waveformByMediaCount: Object.keys(d().state().waveformPeaksByMediaId || {}).length,
    }
    d().seek(3.0)
    await wait(550)
    const cap3 = await d().captureFrame('原始素材')
    out.r04aPng3DataUrl = cap3?.dataUrl || null
    out.r04aMp4 = await exp('r04a_multi.mp4', 'mp4')
    out.r04aM4a = await exp('r04a_multi.m4a', 'm4a')
    out.r04aRangeMp4 = await exp('r04a_range.mp4', 'mp4', { start: 1.5, end: 3.5 })
    out.r04aRangeM4a = await exp('r04a_range.m4a', 'm4a', { start: 1.5, end: 3.5 })

    // 保存重开验证 R04-A 持久化一致性
    await d().saveProject()
    await wait(300)
    const savedPkg = d().state().packageDir
    if (savedPkg) {
      await d().openProject(savedPkg, false)
      await wait(600)
      d().seek(3.0)
      await wait(500)
      const capAfterReopen = await d().captureFrame('原始素材')
      out.r04aReopen = {
        outputDuration: d().state().outputDuration,
        segCount: d().state().segments.length,
        pngDataUrl: capAfterReopen?.dataUrl || null,
      }
    }

    // ---------------- R04-B: 2s 红视频 0.4s 处插入 0.6s 定格（编辑/MP4/M4A 均为 2.6s + 定格静音） ----------------
    d().loadAsset(mkAsset('red_freeze', red, 2))
    await wait(450)
    d().seek(0.4)
    await wait(200)
    d().insertFreeze(0.6)
    await wait(350)
    out.r04bState = {
      outputDuration: d().state().outputDuration,
      freezeCount: d().state().freezes.length,
    }
    out.r04bMp4 = await exp('r04b_frozen.mp4', 'mp4')
    out.r04bM4a = await exp('r04b_frozen.m4a', 'm4a')

    return out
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
    if (out.r04aPng3DataUrl) {
      const p = path.join(cfg.workDir, 'r04a_preview3.png')
      fs.writeFileSync(p, Buffer.from(out.r04aPng3DataUrl.split(',')[1], 'base64'))
      out.r04aPng3Path = p
      delete out.r04aPng3DataUrl
    }
    if (out.r04aReopen && out.r04aReopen.pngDataUrl) {
      const p = path.join(cfg.workDir, 'r04a_reopen3.png')
      fs.writeFileSync(p, Buffer.from(out.r04aReopen.pngDataUrl.split(',')[1], 'base64'))
      out.r04aReopen.pngPath = p
      delete out.r04aReopen.pngDataUrl
    }
    fs.writeFileSync(cfg.resultPath, JSON.stringify(out, null, 2))
    app.exit(0)
  } catch (err) {
    fs.writeFileSync(cfg.resultPath, JSON.stringify({ fatalError: String(err), stack: err && err.stack }, null, 2))
    console.error(err)
    app.exit(1)
  }
})
setTimeout(() => { console.error('GLOBAL TIMEOUT'); app.exit(3) }, 140000)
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
  let stderr = ''
  child.stderr.on('data', c => { stderr += c.toString() })
  const exitCode = await new Promise(resolve => child.on('close', c => resolve(c ?? -1)))
  const raw = fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : { missingResult: true, stderr }
  return { exitCode, raw, stderr }
}

const isRed = rgb => Array.isArray(rgb) && rgb[0] > 180 && rgb[1] < 60 && rgb[2] < 60
const isBlue = rgb => Array.isArray(rgb) && rgb[2] > 180 && rgb[0] < 60 && rgb[1] < 60
const isPurpleBlend = rgb => Array.isArray(rgb) && rgb[0] > 70 && rgb[2] > 70 && rgb[1] < 60

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dogsc-r04-r05-'))
  const fixtures = generateFixtures(path.join(workDir, 'media'))
  const { exitCode, raw, stderr } = await runElectronDriver(workDir, fixtures)
  if (raw.fatalError) console.error('[R04/R05] FATAL:', raw.fatalError, raw.stack || '')

  const m = analyzeMedia({
    r05aMp4: { path: raw.r05aMp4?.path, scanFrames: true, audioWindows: [{ name: 'all', start: 0.1, dur: 0.7 }] },
    r05aM4a: { path: raw.r05aM4a?.path, audioWindows: [{ name: 'all', start: 0.1, dur: 0.7 }] },
    r05bMp4: { path: raw.r05bMp4?.path },
    r05bM4a: { path: raw.r05bM4a?.path },
    r05cNoCurve: { path: raw.r05cNoCurve?.path, rgbAt: [0.3, 1.0, 1.7], scanFrames: true },
    r05cWithCurve: { path: raw.r05cWithCurve?.path, rgbAt: [0.3, 1.0, 1.7], scanFrames: true },
    r04aPng3: { path: raw.r04aPng3Path, pngRgb: true },
    r04aReopenPng3: { path: raw.r04aReopen?.pngPath, pngRgb: true },
    r04aMp4: {
      path: raw.r04aMp4?.path,
      rgbAt: [1.0, 3.0],
      audioWindows: [
        { name: 'first', start: 0.3, dur: 1.0 },
        { name: 'second', start: 2.3, dur: 1.0 },
      ],
    },
    r04aM4a: {
      path: raw.r04aM4a?.path,
      audioWindows: [
        { name: 'first', start: 0.3, dur: 1.0 },
        { name: 'second', start: 2.3, dur: 1.0 },
      ],
    },
    r04aRangeMp4: { path: raw.r04aRangeMp4?.path, rgbAt: [0.2, 1.6] },
    r04aRangeM4a: { path: raw.r04aRangeM4a?.path },
    r04bMp4: {
      path: raw.r04bMp4?.path,
      audioWindows: [
        { name: 'freeze', start: 0.48, dur: 0.42 },
        { name: 'after', start: 1.3, dur: 0.6 },
      ],
    },
    r04bM4a: {
      path: raw.r04bM4a?.path,
      audioWindows: [
        { name: 'freeze', start: 0.48, dur: 0.42 },
        { name: 'after', start: 1.3, dur: 0.6 },
      ],
    },
  })

  const checks = []
  const assertCheck = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail })
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`)
  }

  // R05 断言
  assertCheck(
    'R05-A 删后1s蓝段+1x曲线：编辑器/MP4/M4A 均为 1.0s，零蓝帧回流，音频仅 440Hz',
    Math.abs((raw.r05aState?.outputDuration ?? 0) - 1.0) < 0.08 &&
      Math.abs((m.r05aMp4?.duration ?? 0) - 1.0) < 0.12 &&
      Math.abs((m.r05aM4a?.duration ?? 0) - 1.0) < 0.12 &&
      m.r05aMp4?.scan?.hasBlue === false &&
      Math.abs((m.r05aM4a?.audio?.all?.domFreq ?? 0) - 440) < 25,
    `uiDur=${raw.r05aState?.outputDuration?.toFixed(2)}, mp4Dur=${m.r05aMp4?.duration}, m4aDur=${m.r05aM4a?.duration}, hasBlue=${m.r05aMp4?.scan?.hasBlue}, freq=${m.r05aM4a?.audio?.all?.domFreq}`
  )
  assertCheck(
    'R05-B 2s开0.5x恒定曲线：编辑器/MP4/M4A 全部统一为 4.0s',
    Math.abs((raw.r05bState?.outputDuration ?? 0) - 4.0) < 0.1 &&
      Math.abs((m.r05bMp4?.duration ?? 0) - 4.0) < 0.18 &&
      Math.abs((m.r05bM4a?.duration ?? 0) - 4.0) < 0.18,
    `uiDur=${raw.r05bState?.outputDuration?.toFixed(2)}, mp4Dur=${m.r05bMp4?.duration}, m4aDur=${m.r05bM4a?.duration}`
  )
  assertCheck(
    'R05-C 多源+删段+重排+转场+1x曲线：零绿/黄已删帧回流，切点1.0s呈现蓝红溶解混合色',
    Math.abs((m.r05cNoCurve?.duration ?? 0) - 2.0) < 0.15 &&
      Math.abs((m.r05cWithCurve?.duration ?? 0) - 2.0) < 0.15 &&
      m.r05cWithCurve?.scan?.hasGreen === false &&
      m.r05cWithCurve?.scan?.hasYellow === false &&
      isBlue(m.r05cWithCurve?.rgb?.['0.3']) &&
      isPurpleBlend(m.r05cWithCurve?.rgb?.['1.0']) &&
      isRed(m.r05cWithCurve?.rgb?.['1.7']),
    `noCurveDur=${m.r05cNoCurve?.duration}, curveDur=${m.r05cWithCurve?.duration}, hasG=${m.r05cWithCurve?.scan?.hasGreen}, hasY=${m.r05cWithCurve?.scan?.hasYellow}, rgb03=${JSON.stringify(m.r05cWithCurve?.rgb?.['0.3']?.map(v => Math.round(v)))}, midRgb=${JSON.stringify(m.r05cWithCurve?.rgb?.['1.0']?.map(v => Math.round(v)))}, rgb17=${JSON.stringify(m.r05cWithCurve?.rgb?.['1.7']?.map(v => Math.round(v)))}`
  )

  // R04 断言
  assertCheck(
    'R04-A1 两段2s红蓝合轨：编辑器=4.0s(2段)、第3s PNG=蓝、MP4=4s(1s红/3s蓝)、M4A=4s(440Hz→1000Hz)',
    Math.abs((raw.r04aState?.outputDuration ?? 0) - 4.0) < 0.1 &&
      raw.r04aState?.segCount === 2 &&
      isBlue(m.r04aPng3?.rgb) &&
      Math.abs((m.r04aMp4?.duration ?? 0) - 4.0) < 0.15 &&
      isRed(m.r04aMp4?.rgb?.['1.0']) &&
      isBlue(m.r04aMp4?.rgb?.['3.0']) &&
      Math.abs((m.r04aM4a?.duration ?? 0) - 4.0) < 0.15 &&
      Math.abs((m.r04aM4a?.audio?.first?.domFreq ?? 0) - 440) < 25 &&
      Math.abs((m.r04aM4a?.audio?.second?.domFreq ?? 0) - 1000) < 35,
    `uiDur=${raw.r04aState?.outputDuration?.toFixed(2)}, segs=${raw.r04aState?.segCount}, png3=${JSON.stringify(m.r04aPng3?.rgb?.map(v => Math.round(v)))}, mp4Dur=${m.r04aMp4?.duration}, mp4Rgb1=${JSON.stringify(m.r04aMp4?.rgb?.['1.0']?.map(v => Math.round(v)))}, mp4Rgb3=${JSON.stringify(m.r04aMp4?.rgb?.['3.0']?.map(v => Math.round(v)))}, m4aDur=${m.r04aM4a?.duration}, f1=${m.r04aM4a?.audio?.first?.domFreq}, f2=${m.r04aM4a?.audio?.second?.domFreq}`
  )
  assertCheck(
    'R04-A2 多源范围导出[1.5,3.5]：MP4与M4A均为2.0s且前红后蓝，波形按mediaId独立加载，重开一致',
    Math.abs((m.r04aRangeMp4?.duration ?? 0) - 2.0) < 0.15 &&
      Math.abs((m.r04aRangeM4a?.duration ?? 0) - 2.0) < 0.15 &&
      isRed(m.r04aRangeMp4?.rgb?.['0.2']) &&
      isBlue(m.r04aRangeMp4?.rgb?.['1.6']) &&
      (raw.r04aState?.waveformByMediaCount ?? 0) >= 2 &&
      Math.abs((raw.r04aReopen?.outputDuration ?? 0) - 4.0) < 0.1 &&
      isBlue(m.r04aReopenPng3?.rgb),
    `rangeMp4=${m.r04aRangeMp4?.duration}, rangeM4a=${m.r04aRangeM4a?.duration}, waves=${raw.r04aState?.waveformByMediaCount}, reopenDur=${raw.r04aReopen?.outputDuration?.toFixed(2)}, reopenPng3=${JSON.stringify(m.r04aReopenPng3?.rgb?.map(v => Math.round(v)))}`
  )
  assertCheck(
    'R04-B 2s加0.6s定格：编辑器/MP4/M4A 均为 2.60s，定格期间显式静音且定格后恢复 440Hz',
    Math.abs((raw.r04bState?.outputDuration ?? 0) - 2.6) < 0.08 &&
      Math.abs((m.r04bMp4?.duration ?? 0) - 2.6) < 0.15 &&
      Math.abs((m.r04bM4a?.duration ?? 0) - 2.6) < 0.15 &&
      (m.r04bM4a?.audio?.freeze?.rmsDb ?? 0) < -55 &&
      (m.r04bM4a?.audio?.after?.rmsDb ?? -100) > -30 &&
      Math.abs((m.r04bM4a?.audio?.after?.domFreq ?? 0) - 440) < 25,
    `uiDur=${raw.r04bState?.outputDuration?.toFixed(2)}, mp4Dur=${m.r04bMp4?.duration}, m4aDur=${m.r04bM4a?.duration}, freezeDb=${m.r04bM4a?.audio?.freeze?.rmsDb}, afterDb=${m.r04bM4a?.audio?.after?.rmsDb}, afterFreq=${m.r04bM4a?.audio?.after?.domFreq}`
  )

  const passed = checks.filter(c => c.ok).length
  const failed = checks.length - passed
  console.log(`\n[R04/R05 SUMMARY] electronExit=${exitCode} passed=${passed}/${checks.length} failed=${failed}`)
  if (failed > 0 && stderr) console.log('[stderr tail]', stderr.slice(-500))
  fs.rmSync(workDir, { recursive: true, force: true })
  process.exit(failed === 0 && exitCode === 0 ? 0 : 1)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
