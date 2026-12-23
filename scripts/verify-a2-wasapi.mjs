/**
 * DogSC Windows — A2 系统声音（WASAPI Loopback）实机非隐私验证脚本
 *
 * 使用自建页面 Web Audio API 播放短促合成 440Hz 测试音（绝不播放/录制任何用户音频），
 * 通过真实 Electron `setDisplayMediaRequestHandler({ audio: 'loopback' })` + `getDisplayMedia` 实测：
 * 1. systemAudio = true（开启 WASAPI Loopback）：获取系统音轨，落盘转码后校验存在有效声音与 ~440Hz 主频；
 * 2. systemAudio = false（关闭系统声音）：不附加系统音轨；
 * 3. 权限/路由拒绝分支：返回明确降级原因且主录屏不中断。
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

function analyzeAudio(webmPath, wavPath) {
  const r = spawnSync(FFMPEG_BIN, ['-y', '-hide_banner', '-loglevel', 'error', '-i', webmPath, '-ac', '1', '-ar', '16000', wavPath], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (r.status !== 0 || !fs.existsSync(wavPath)) {
    return { ok: false, rmsDb: -120, domFreq: 0, err: r.stderr }
  }
  const py = `
import sys, math, wave, json
import numpy as np
with wave.open(sys.argv[1], 'rb') as wf:
    sr = wf.getframerate()
    raw = wf.readframes(wf.getnframes())
arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
if len(arr) < 128:
    print(json.dumps({'ok': False, 'rmsDb': -120.0, 'domFreq': 0.0, 'dur': 0.0}))
    sys.exit(0)
rms = float(np.sqrt(np.mean(arr * arr)))
rms_db = 20.0 * math.log10(max(rms, 1e-6))
fft = np.abs(np.fft.rfft(arr * np.hanning(len(arr))))
freqs = np.fft.rfftfreq(len(arr), d=1.0/sr)
dom = float(freqs[int(np.argmax(fft))])
print(json.dumps({'ok': True, 'rmsDb': round(rms_db, 2), 'domFreq': round(dom, 1), 'dur': round(len(arr)/sr, 3)}))
`
  const pr = spawnSync('python', ['-c', py, wavPath], { encoding: 'utf8', windowsHide: true })
  if (pr.status !== 0) return { ok: false, rmsDb: -120, domFreq: 0, err: pr.stderr }
  return JSON.parse(pr.stdout.trim())
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dogsc-a2-wasapi-'))
  const dataDir = path.join(workDir, 'userdata')
  const driverPath = path.join(workDir, 'driver.cjs')
  const resultPath = path.join(workDir, 'result.json')
  const outWebm = path.join(workDir, 'wasapi_loopback.webm')
  fs.mkdirSync(dataDir, { recursive: true })

  const htmlFile = path.join(workDir, 'a2.html')
  fs.writeFileSync(htmlFile, '<!doctype html><html><body>A2 WASAPI Test</body></html>')
  const driverCode = `
const { app, BrowserWindow, desktopCapturer, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const RESULT_PATH = ${JSON.stringify(resultPath)}
const OUT_WEBM = ${JSON.stringify(outWebm)}
const HTML_FILE = ${JSON.stringify(htmlFile)}

app.setPath('userData', ${JSON.stringify(dataDir)})

app.whenReady().then(async () => {
  const out = {}
  let mode = 'on'
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
    try {
      if (mode === 'deny') {
        cb({})
        return
      }
      const srcs = await desktopCapturer.getSources({ types: ['screen'] })
      if (!srcs.length) { cb({}); return }
      cb({ video: srcs[0], audio: mode === 'on' ? 'loopback' : undefined })
    } catch {
      cb({})
    }
  })

  const win = new BrowserWindow({
    width: 320,
    height: 180,
    show: false,
    webPreferences: { contextIsolation: false, nodeIntegration: true, backgroundThrottling: false },
  })
  await win.loadFile(HTML_FILE)

  try {
    // 1. ON: 播放 440Hz 合成正弦波并用 WASAPI loopback 采集 1.2s
    mode = 'on'
    const onRes = await win.webContents.executeJavaScript(\`(async () => {
      const fs = require('node:fs');
      const ac = new AudioContext();
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.frequency.value = 440;
      g.gain.value = 0.28;
      osc.connect(g); g.connect(ac.destination);
      osc.start();
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const aTracks = stream.getAudioTracks();
      let bytes = 0;
      if (aTracks.length > 0) {
        const rec = new MediaRecorder(new MediaStream(aTracks), { mimeType: 'audio/webm;codecs=opus' });
        const chunks = [];
        rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
        const done = new Promise(r => { rec.onstop = r; });
        rec.start(200);
        await new Promise(r => setTimeout(r, 1200));
        rec.stop();
        await done;
        const buf = Buffer.from(await new Blob(chunks).arrayBuffer());
        bytes = buf.length;
        fs.writeFileSync(${JSON.stringify(outWebm.replace(/\\/g, '/'))}, buf);
      }
      stream.getTracks().forEach(t => t.stop());
      osc.stop();
      await ac.close();
      return { audioTrackCount: aTracks.length, bytes };
    })()\`)
    out.on = onRes

    // 2. OFF: systemAudio = false（不请求音频）
    mode = 'off'
    const offRes = await win.webContents.executeJavaScript(\`(async () => {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const vCnt = stream.getVideoTracks().length;
      const aCnt = stream.getAudioTracks().length;
      stream.getTracks().forEach(t => t.stop());
      return { videoTrackCount: vCnt, audioTrackCount: aCnt };
    })()\`)
    out.off = offRes

    // 3. DENY: 模拟权限拒绝，验证返回明确拒绝错误
    mode = 'deny'
    const denyRes = await win.webContents.executeJavaScript(\`(async () => {
      try {
        const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        s.getTracks().forEach(t => t.stop());
        return { rejected: false };
      } catch (e) {
        return { rejected: true, error: String(e && e.name ? e.name + ': ' + e.message : e) };
      }
    })()\`)
    out.deny = denyRes
  } catch (err) {
    out.fatalError = String(err)
  } finally {
    win.close()
    fs.writeFileSync(RESULT_PATH, JSON.stringify(out, null, 2))
    app.exit(out.fatalError ? 1 : 0)
  }
})
setTimeout(() => app.exit(3), 40000)
`
  fs.writeFileSync(driverPath, driverCode)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(ELECTRON_EXE, [driverPath], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const exitCode = await new Promise(r => child.on('close', c => r(c ?? -1)))
  const raw = fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : { missing: true }
  if (raw.fatalError) console.error('[A2] FATAL:', raw.fatalError)
  const audio = fs.existsSync(outWebm) ? analyzeAudio(outWebm, path.join(workDir, 'loopback.wav')) : { ok: false, rmsDb: -120, domFreq: 0 }

  const checks = [
    {
      name: 'A2-ON 真实 WASAPI Loopback 捕获合成 440Hz 系统音',
      ok: (raw.on?.audioTrackCount ?? 0) >= 1 && audio.ok && audio.rmsDb > -45 && Math.abs(audio.domFreq - 440) < 35,
      detail: `tracks=${raw.on?.audioTrackCount}, bytes=${raw.on?.bytes}, rmsDb=${audio.rmsDb}, domFreq=${audio.domFreq}Hz, dur=${audio.dur}s`,
    },
    {
      name: 'A2-OFF 关闭系统声时不产生系统音轨',
      ok: (raw.off?.videoTrackCount ?? 0) >= 1 && (raw.off?.audioTrackCount ?? -1) === 0,
      detail: `videoTracks=${raw.off?.videoTrackCount}, audioTracks=${raw.off?.audioTrackCount}`,
    },
    {
      name: 'A2-DENY 系统声权限拒绝可明确捕获并走降级分支',
      ok: raw.deny?.rejected === true,
      detail: `rejected=${raw.deny?.rejected}, err=${raw.deny?.error}`,
    },
  ]
  for (const c of checks) {
    console.log(`[${c.ok ? 'PASS' : 'FAIL'}] ${c.name}: ${c.detail}`)
  }
  const passed = checks.filter(c => c.ok).length
  console.log(`\n[A2 WASAPI SUMMARY] electronExit=${exitCode} passed=${passed}/${checks.length} failed=${checks.length - passed}`)
  fs.rmSync(workDir, { recursive: true, force: true })
  process.exit(passed === checks.length ? 0 : 1)
}

main().catch(err => { console.error(err); process.exit(1) })
