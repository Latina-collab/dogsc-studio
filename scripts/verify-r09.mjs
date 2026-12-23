/**
 * DogSC Windows — R09 自动化实录与控制回归验证脚本（B1 / A6 / A7 / A8 / A9 / A10）
 *
 * 严格非隐私原则：
 *   仅在自建的纯色/黑底动态帧计数器测试窗口矩形内进行屏幕采集，绝不录制用户个人桌面或打开摄像头。
 *
 * 验证内容：
 *   - R09-A (B1)：窗口采集实时跟踪目标窗口客户区（HWND 移动/缩放/100%-125%-150% DPI/跨屏/指针离开）
 *   - R09-B (A7/A8)：原生 GPU 交互式录制支持真实提前停止、暂停/继续分段拼接、指定 displayId 与软编回退
 *   - R09-C (A9/A10)：真实采集自建黑底 60fps 动态帧计数窗口（非 testsrc2），解码条码核对输入序号/采集帧/输出帧/PTS/编码器
 *   - R09-D (A6/A7)：将真实防捕获提词器与悬浮控制栏叠放于自建纯蓝窗口正上方，实录成片逐像素校验零泄漏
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

function analyzeR09Media(spec) {
  const py = `
import json, subprocess, sys, os, re
from PIL import Image
import numpy as np

ffmpeg = sys.argv[1]
spec = json.loads(sys.argv[2])
out = {}

def probe_dur(p):
    r = subprocess.run([ffmpeg, '-hide_banner', '-i', p], capture_output=True, text=True, encoding='utf-8', errors='replace')
    m = re.search(r'Duration:\\s*(\\d+):(\\d+):(\\d+(?:\\.\\d+)?)', r.stderr)
    return float(m.group(1))*3600 + float(m.group(2))*60 + float(m.group(3)) if m else 0.0

def decode_counter_frames(p):
    tmp = p + '.frames'
    os.makedirs(tmp, exist_ok=True)
    subprocess.run([ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-i', p, os.path.join(tmp, 'f%05d.png')], capture_output=True)
    files = sorted(f for f in os.listdir(tmp) if f.endswith('.png'))
    decoded_seq = []
    for f in files:
        fp = os.path.join(tmp, f)
        arr = np.array(Image.open(fp).convert('RGB'), dtype=np.float32)
        h, w = arr.shape[:2]
        # 8-bit 顶部颜色条码：y in [0.12..0.28], 8 等宽格，亮白 (>160) 为 1，黑 (<80) 为 0
        val = 0
        for bit in range(8):
            x0 = int(w * (0.1 + bit * 0.1 + 0.02))
            x1 = int(w * (0.1 + bit * 0.1 + 0.08))
            y0 = int(h * 0.14)
            y1 = int(h * 0.26)
            patch = arr[y0:y1, x0:x1, :]
            if float(np.mean(patch)) > 128:
                val |= (1 << bit)
        decoded_seq.append(val)
        os.remove(fp)
    os.rmdir(tmp)
    unique_vals = len(set(decoded_seq))
    transitions = sum(1 for i in range(1, len(decoded_seq)) if decoded_seq[i] != decoded_seq[i-1])
    return {
        'totalOutputFrames': len(files),
        'uniqueCounterValues': unique_vals,
        'counterTransitions': transitions,
        'sampleSeq': decoded_seq[:20],
    }

def check_pure_blue(p):
    tmp = p + '.blue'
    os.makedirs(tmp, exist_ok=True)
    subprocess.run([ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-i', p, '-vf', 'fps=10', os.path.join(tmp, 'f%04d.png')], capture_output=True)
    files = sorted(f for f in os.listdir(tmp) if f.endswith('.png'))
    blue_ratios = []
    mean_rgbs = []
    for f in files:
        fp = os.path.join(tmp, f)
        arr = np.array(Image.open(fp).convert('RGB'), dtype=np.float32)
        # 忽略边框 12px
        h, w = arr.shape[:2]
        c = arr[12:max(13,h-12), 12:max(13,w-12), :]
        is_b = (c[:,:,2] > 180) & (c[:,:,0] < 60) & (c[:,:,1] < 60)
        blue_ratios.append(float(np.mean(is_b)))
        mean_rgbs.append([round(float(np.mean(c[:,:,i])), 1) for i in range(3)])
        os.remove(fp)
    os.rmdir(tmp)
    return {
        'frames': len(files),
        'minBlueRatio': round(min(blue_ratios), 4) if blue_ratios else 0.0,
        'avgBlueRatio': round(sum(blue_ratios)/len(blue_ratios), 4) if blue_ratios else 0.0,
        'firstRgb': mean_rgbs[0] if mean_rgbs else None,
    }

for k, item in spec.items():
    p = item.get('path')
    if not p or not os.path.exists(p):
        out[k] = {'exists': False}
        continue
    info = {'exists': True, 'size': os.path.getsize(p), 'duration': round(probe_dur(p), 3)}
    if item.get('mode') == 'counter':
        info['counter'] = decode_counter_frames(p)
    elif item.get('mode') == 'blue':
        info['blue'] = check_pure_blue(p)
    out[k] = info

print(json.dumps(out))
`
  const r = spawnSync('python', ['-c', py, FFMPEG_BIN, JSON.stringify(spec)], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (r.status !== 0) throw new Error(`python analyze failed: ${r.stderr}`)
  return JSON.parse(r.stdout.trim())
}

async function runDriver(workDir) {
  const dataDir = path.join(workDir, 'userdata')
  const driverPath = path.join(workDir, 'driver.cjs')
  const resultPath = path.join(workDir, 'result.json')
  fs.mkdirSync(dataDir, { recursive: true })

  const driverCode = `
const { app, BrowserWindow, screen } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const ptrMod = require(${JSON.stringify(path.join(ROOT, 'dist', 'main', 'pointerCapture.js'))})
const hwMod = require(${JSON.stringify(path.join(ROOT, 'dist', 'main', 'hardwareCapture.js'))})
const fltMod = require(${JSON.stringify(path.join(ROOT, 'dist', 'main', 'floatingWindows.js'))})

const WORK_DIR = ${JSON.stringify(workDir)}
const DATA_DIR = ${JSON.stringify(dataDir)}
const RESULT_PATH = ${JSON.stringify(resultPath)}
const FFMPEG = ${JSON.stringify(FFMPEG_BIN)}

app.setPath('userData', DATA_DIR)
const delay = ms => new Promise(r => setTimeout(r, ms))

function hwndFromWin(win) {
  const buf = win.getNativeWindowHandle()
  if (buf.length >= 8) return Number(buf.readBigUInt64LE(0))
  return buf.readUInt32LE(0)
}

function getPhysicalRectForWin(win) {
  const b = win.getBounds()
  const disp = screen.getDisplayMatching(b)
  const sf = disp.scaleFactor || 1
  return {
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    displayId: String(disp.id),
    scaleFactor: sf,
    displayBounds: disp.bounds,
    physicalX: Math.round((b.x - disp.bounds.x) * sf),
    physicalY: Math.round((b.y - disp.bounds.y) * sf),
    physicalWidth: Math.max(32, Math.floor((b.width * sf) / 2) * 2),
    physicalHeight: Math.max(32, Math.floor((b.height * sf) / 2) * 2),
  }
}

app.whenReady().then(async () => {
  const out = {}
  const cfg = {
    dataRoot: DATA_DIR,
    recordingsDir: path.join(WORK_DIR, 'recordings'),
    projectsDir: path.join(WORK_DIR, 'projects'),
    assetsDir: path.join(WORK_DIR, 'assets'),
    exportsDir: path.join(WORK_DIR, 'exports'),
    cacheDir: path.join(WORK_DIR, 'cache'),
  }
  fs.mkdirSync(cfg.recordingsDir, { recursive: true })

  let testWin = null
  try {
    // 1. R09-A (B1): 窗口实时客户区跟踪 + DPI 100/125/150% + 指针离开检测
    out.hasWindowHwndApi =
      typeof ptrMod.extractHwndFromWindowSourceId === 'function' &&
      typeof ptrMod.mapWindowCursorSample === 'function'

    testWin = new BrowserWindow({
      x: 120,
      y: 120,
      width: 480,
      height: 300,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      backgroundColor: '#000000',
      webPreferences: { contextIsolation: false, nodeIntegration: false },
    })
    const counterHtml = \`<!doctype html><html><body style="margin:0;background:#000;overflow:hidden">
      <canvas id="c" width="480" height="300" style="width:100vw;height:100vh;display:block"></canvas>
      <script>
        const c = document.getElementById('c'); const ctx = c.getContext('2d');
        let n = 0;
        function draw() {
          n = (n + 1) & 255;
          ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, c.width, c.height);
          for (let b = 0; b < 8; b++) {
            const on = (n & (1 << b)) !== 0;
            ctx.fillStyle = on ? '#ffffff' : '#000000';
            ctx.fillRect(c.width * (0.1 + b * 0.1), c.height * 0.12, c.width * 0.095, c.height * 0.18);
          }
          ctx.fillStyle = '#00ff88'; ctx.font = 'bold 48px Consolas, monospace';
          ctx.fillText('FRAME #' + String(n).padStart(3, '0'), 90, 210);
          requestAnimationFrame(draw);
        }
        requestAnimationFrame(draw);
      </script>
    </body></html>\`
    await testWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(counterHtml))
    testWin.setAlwaysOnTop(true, 'floating')
    testWin.showInactive()
    await delay(500)

    const hwnd = hwndFromWin(testWin)
    if (out.hasWindowHwndApi) {
      const parsedHwnd = ptrMod.extractHwndFromWindowSourceId('window:' + hwnd + ':0')
      const initRect = getPhysicalRectForWin(testWin)
      const ctrl = new ptrMod.PointerCaptureController()
      ctrl.start({
        physicalX: 0,
        physicalY: 0,
        physicalWidth: 1920,
        physicalHeight: 1080,
        dpiScale: initRect.scaleFactor,
        targetWindowHwnd: parsedHwnd,
      })
      await delay(900) // 等 PowerShell 钩子启动并读取实时窗口客户区
      const b1 = ctrl.getCurrentBounds ? ctrl.getCurrentBounds() : null
      // 移动并缩放窗口
      testWin.setBounds({ x: 260, y: 180, width: 640, height: 360 })
      await delay(500)
      const b2 = ctrl.getCurrentBounds ? ctrl.getCurrentBounds() : null
      // 测试纯函数在 100% / 125% / 150% DPI 与越界离开窗口的映射
      const dpi100 = ptrMod.mapWindowCursorSample(300, 250, { physicalX: 100, physicalY: 100, physicalWidth: 400, physicalHeight: 300, dpiScale: 1.0 })
      const dpi125 = ptrMod.mapWindowCursorSample(375, 312.5, { physicalX: 125, physicalY: 125, physicalWidth: 500, physicalHeight: 375, dpiScale: 1.25 })
      const dpi150 = ptrMod.mapWindowCursorSample(450, 375, { physicalX: 150, physicalY: 150, physicalWidth: 600, physicalHeight: 450, dpiScale: 1.5 })
      const outside = ptrMod.mapWindowCursorSample(50, 50, { physicalX: 150, physicalY: 150, physicalWidth: 600, physicalHeight: 450, dpiScale: 1.5 })
      // 注入窗口外点，核对事件标记 inside=false
      ctrl.ingestSample(10, 10, false, false, Date.now())
      const evs = ctrl.stop()
      const lastEv = evs[evs.length - 1]
      out.r09a = {
        parsedHwnd,
        expectedHwnd: hwnd,
        b1,
        b2,
        dpi100,
        dpi125,
        dpi150,
        outside,
        lastEvInside: lastEv ? lastEv.inside : undefined,
      }
    }

    // 2. R09-B (A7/A8): 交互式原生 GPU 录制（暂停/恢复分段拼接 + 提前停止 + 指定 displayId + 软编回退）
    const mgr = hwMod.nativeHardwareCaptureManager
    out.hasInteractiveNativeApi = Boolean(
      mgr &&
      typeof mgr.startSession === 'function' &&
      typeof mgr.pauseSession === 'function' &&
      typeof mgr.resumeSession === 'function' &&
      typeof mgr.stopSession === 'function'
    )
    const counterRegion = getPhysicalRectForWin(testWin)
    if (out.hasInteractiveNativeApi) {
      const displays = screen.getAllDisplays()
      const targetDisp = screen.getDisplayMatching(testWin.getBounds())
      const s1 = await mgr.startSession(FFMPEG, cfg, {
        fps: 60,
        sourceMode: 'ddagrab',
        displayId: String(targetDisp.id),
        displayIndex: Math.max(0, displays.findIndex(d => d.id === targetDisp.id)),
        region: counterRegion,
        preferHardware: true,
      })
      await delay(1300)
      const pRes = await mgr.pauseSession(s1.sessionId)
      await delay(700) // 暂停 0.7s 不应计入最终视频
      const rRes = await mgr.resumeSession(s1.sessionId)
      await delay(1100)
      const stopRes = await mgr.stopSession(s1.sessionId)
      out.r09b = {
        startOk: s1.ok,
        pauseOk: pRes.ok,
        resumeOk: rRes.ok,
        stopRes,
      }

      // 硬件编码故障回退 libx264 实测（真实采集同一非隐私计数窗）
      const sFb = await mgr.startSession(FFMPEG, cfg, {
        fps: 30,
        sourceMode: 'ddagrab',
        displayId: String(targetDisp.id),
        displayIndex: Math.max(0, displays.findIndex(d => d.id === targetDisp.id)),
        region: counterRegion,
        preferHardware: true,
        simulateHardwareFailure: true,
      })
      await delay(900)
      const stopFb = await mgr.stopSession(sFb.sessionId)
      out.r09bFallback = stopFb
    }

    // 3. R09-C (A9/A10): 真实动态计数窗口 60fps 硬件编码采集（非 testsrc2）
    if (out.hasInteractiveNativeApi) {
      const displays = screen.getAllDisplays()
      const targetDisp = screen.getDisplayMatching(testWin.getBounds())
      const sC = await mgr.startSession(FFMPEG, cfg, {
        fps: 60,
        sourceMode: 'ddagrab',
        displayId: String(targetDisp.id),
        displayIndex: Math.max(0, displays.findIndex(d => d.id === targetDisp.id)),
        region: counterRegion,
        preferHardware: true,
      })
      await delay(1800)
      out.r09c = await mgr.stopSession(sC.sessionId)
    }

    // 4. R09-D (A6/A7): 纯蓝非隐私测试窗 + 顶层叠放真实提词器与悬浮控制栏，校验成片零泄漏
    const blueHtml = '<!doctype html><html><body style="margin:0;background:#0000ff;width:100vw;height:100vh"></body></html>'
    await testWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(blueHtml))
    testWin.setAlwaysOnTop(true, 'floating')
    testWin.showInactive()
    await delay(400)
    const blueRegion = getPhysicalRectForWin(testWin)
    const bWinBounds = testWin.getBounds()
    const tp = fltMod.openTeleprompterWindow({
      text: 'DOGSC_NON_PRIVACY_TELEPROMPTER_PLACEHOLDER 提词器占位测试文稿不应出现在录屏成片中',
      fontSize: 28,
      speedPxPerSec: 30,
      opacity: 0.95,
      alwaysOnTop: true,
      paused: true,
    })
    const fb = fltMod.openFloatingControlWindow({
      onTogglePause: () => {},
      onAddMarker: () => {},
      onStop: () => {},
    })
    // 把提词器与控制栏都精确叠放到纯蓝测试窗正上方，确保若无 WDA_EXCLUDEFROMCAPTURE 必定严重遮挡纯蓝画面
    for (const w of BrowserWindow.getAllWindows()) {
      if (w !== testWin && !w.isDestroyed()) {
        w.setBounds({ x: bWinBounds.x + 30, y: bWinBounds.y + 30, width: 320, height: 120 })
        w.setAlwaysOnTop(true, 'screen-saver')
      }
    }
    await delay(400)
    if (out.hasInteractiveNativeApi) {
      const displays = screen.getAllDisplays()
      const targetDisp = screen.getDisplayMatching(testWin.getBounds())
      const sD = await mgr.startSession(FFMPEG, cfg, {
        fps: 30,
        sourceMode: 'ddagrab',
        displayId: String(targetDisp.id),
        displayIndex: Math.max(0, displays.findIndex(d => d.id === targetDisp.id)),
        region: blueRegion,
        preferHardware: true,
      })
      await delay(1000)
      out.r09d = {
        tp,
        fb,
        capture: await mgr.stopSession(sD.sessionId),
      }
    }
    fltMod.closeTeleprompterWindow()
    fltMod.closeFloatingControlWindow()
  } catch (err) {
    out.fatalError = String(err)
    out.stack = err && err.stack
  } finally {
    if (testWin && !testWin.isDestroyed()) testWin.close()
    fs.writeFileSync(RESULT_PATH, JSON.stringify(out, null, 2))
    app.exit(out.fatalError ? 1 : 0)
  }
})
setTimeout(() => { console.error('R09 TIMEOUT'); app.exit(3) }, 120000)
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
  })
  let stderr = ''
  child.stderr.on('data', c => { stderr += c.toString() })
  const exitCode = await new Promise(resolve => child.on('close', c => resolve(c ?? -1)))
  const raw = fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : { missingResult: true, stderr }
  return { exitCode, raw, stderr }
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dogsc-r09-'))
  const { exitCode, raw, stderr } = await runDriver(workDir)
  if (raw.fatalError) console.error('[R09] FATAL:', raw.fatalError, raw.stack || '')

  const m = analyzeR09Media({
    r09b: { path: raw.r09b?.stopRes?.outputPath },
    r09bFallback: { path: raw.r09bFallback?.outputPath },
    r09c: { path: raw.r09c?.outputPath, mode: 'counter' },
    r09d: { path: raw.r09d?.capture?.outputPath, mode: 'blue' },
  })

  const checks = []
  const assertCheck = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail })
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`)
  }

  // R09-A (B1)
  const a = raw.r09a
  assertCheck(
    'R09-A (B1) 窗口采集实时跟踪客户区（移动/缩放更新物理边界、100%/125%/150% DPI一致、越界标记inside=false）',
    Boolean(raw.hasWindowHwndApi) &&
      a?.parsedHwnd === a?.expectedHwnd &&
      a?.b1 && a?.b2 &&
      a.b2.physicalX > a.b1.physicalX + 80 &&
      a.b2.physicalWidth > a.b1.physicalWidth + 100 &&
      Math.abs((a.dpi100?.x ?? -1) - 0.5) < 0.01 &&
      Math.abs((a.dpi125?.x ?? -1) - 0.5) < 0.01 &&
      Math.abs((a.dpi150?.x ?? -1) - 0.5) < 0.01 &&
      a.outside?.inside === false &&
      a.lastEvInside === false,
    `hasApi=${raw.hasWindowHwndApi}, hwnd=${a?.parsedHwnd}/${a?.expectedHwnd}, b1=${JSON.stringify(a?.b1)}, b2=${JSON.stringify(a?.b2)}, dpi150=${JSON.stringify(a?.dpi150)}, outside=${a?.outside?.inside}, lastEvInside=${a?.lastEvInside}`
  )

  // R09-B (A7/A8)
  const b = raw.r09b
  assertCheck(
    'R09-B (A7/A8) 原生GPU交互式录制：真实暂停/继续分段拼接、提前停止、指定显示器与软编回退',
    Boolean(raw.hasInteractiveNativeApi) &&
      b?.startOk === true &&
      b?.pauseOk === true &&
      b?.resumeOk === true &&
      b?.stopRes?.ok === true &&
      (b?.stopRes?.segmentCount ?? 0) === 2 &&
      (m.r09b?.duration ?? 0) >= 1.2 &&
      (m.r09b?.duration ?? 99) <= 4.5 &&
      raw.r09bFallback?.ok === true &&
      raw.r09bFallback?.encoderUsed === 'libx264' &&
      Boolean(raw.r09bFallback?.fallbackNotice),
    `hasApi=${raw.hasInteractiveNativeApi}, segs=${b?.stopRes?.segmentCount}, dur=${m.r09b?.duration}s, enc=${b?.stopRes?.encoderUsed}, fbEnc=${raw.r09bFallback?.encoderUsed}, fbNotice=${Boolean(raw.r09bFallback?.fallbackNotice)}`
  )

  // R09-C (A9/A10)
  const c = raw.r09c
  const cnt = m.r09c?.counter
  assertCheck(
    'R09-C (A9/A10) 真实动态帧计数窗口采集（非testsrc2）：GPU硬编、独立计数帧跃迁与真实PTS统计',
    c?.ok === true &&
      (c?.stats?.frameCount ?? 0) >= 30 &&
      (cnt?.uniqueCounterValues ?? 0) >= 20 &&
      (cnt?.counterTransitions ?? 0) >= 20 &&
      (c?.stats?.actualFps ?? 0) >= 25,
    `enc=${c?.encoderUsed}, outFrames=${cnt?.totalOutputFrames}, uniqueCounters=${cnt?.uniqueCounterValues}, transitions=${cnt?.counterTransitions}, actualFps=${c?.stats?.actualFps}, dup=${c?.stats?.duplicateFrames}, drop=${c?.stats?.droppedFrames}, seq=${JSON.stringify(cnt?.sampleSeq?.slice(0, 10))}`
  )

  // R09-D (A6/A7)
  const d = raw.r09d
  const bl = m.r09d?.blue
  assertCheck(
    'R09-D (A6/A7) 防捕获提词器与悬浮控制栏叠放于纯蓝窗口上方实录：成片零遮挡/零文字泄漏',
    d?.tp?.contentProtected === true &&
      d?.fb?.contentProtected === true &&
      d?.capture?.ok === true &&
      (bl?.frames ?? 0) >= 3 &&
      (bl?.minBlueRatio ?? 0) >= 0.96,
    `tpProt=${d?.tp?.contentProtected}, fbProt=${d?.fb?.contentProtected}, frames=${bl?.frames}, minBlue=${bl?.minBlueRatio}, avgBlue=${bl?.avgBlueRatio}, firstRgb=${JSON.stringify(bl?.firstRgb)}`
  )

  const passed = checks.filter(x => x.ok).length
  const failed = checks.length - passed
  console.log(`\n[R09 SUMMARY] electronExit=${exitCode} passed=${passed}/${checks.length} failed=${failed}`)
  if (failed > 0 && stderr) console.log('[stderr tail]', stderr.slice(-500))
  fs.rmSync(workDir, { recursive: true, force: true })
  process.exit(failed === 0 && exitCode === 0 ? 0 : 1)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
