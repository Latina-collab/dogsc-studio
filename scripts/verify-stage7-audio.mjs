/**
 * 阶段 7 实机端到端定量音频验收测试（E1–E7）。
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

function measureWindowDb(filePath, startSec = null, durSec = null, extraAf = '') {
  const args = ['-hide_banner', '-nostdin']
  if (startSec !== null) args.push('-ss', String(startSec))
  if (durSec !== null) args.push('-t', String(durSec))
  const af = extraAf ? `${extraAf},volumedetect` : 'volumedetect'
  args.push('-i', filePath, '-af', af, '-f', 'null', '-')
  const r = spawnSync(ffmpegBin, args, { windowsHide: true, encoding: 'utf8', timeout: 30000 })
  const text = r.stderr || ''
  const meanM = text.match(/mean_volume:\s*([-\d.]+)\s*dB/)
  const maxM = text.match(/max_volume:\s*([-\d.]+)\s*dB/)
  return {
    meanDb: meanM ? Number(meanM[1]) : -91,
    maxDb: maxM ? Number(maxM[1]) : -91,
  }
}

function measureLufs(filePath) {
  const r = spawnSync(
    ffmpegBin,
    ['-hide_banner', '-nostdin', '-i', filePath, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'],
    { windowsHide: true, encoding: 'utf8', timeout: 30000 }
  )
  const m = (r.stderr || '').match(/\{\s*"input_i"[\s\S]*?\}/)
  if (!m) return { lufs: null, truePeak: null }
  const parsed = JSON.parse(m[0])
  return { lufs: Number(parsed.input_i), truePeak: Number(parsed.input_tp) }
}

function runElectronDriver(driverCode, dataDir) {
  return new Promise(async (resolve, reject) => {
    const tmpFile = path.join(dataDir, `driver-s7-${Date.now()}.cjs`)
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
      reject(new Error(`Stage 7 E2E 超时\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    }, 150000)
    child.on('close', async code => {
      clearTimeout(timer)
      await fs.rm(tmpFile, { force: true }).catch(() => undefined)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`Electron exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    })
  })
}

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-stage7-audio-'))
const dataDir = path.join(tmpRoot, 'Data')
const noisyVid = path.join(tmpRoot, 'e1-noisy.mp4')
const voiceVid = path.join(tmpRoot, 'e2e3-voice.mp4')
const duckVoiceVid = path.join(tmpRoot, 'e5-voice-gap.mp4')
const bgmFile = path.join(tmpRoot, 'e4e5-bgm.m4a')

const outE1Off = path.join(tmpRoot, 'out-e1-off.mp4')
const outE1On = path.join(tmpRoot, 'out-e1-on.mp4')
const outE2On = path.join(tmpRoot, 'out-e2-on.mp4')
const outE3Off = path.join(tmpRoot, 'out-e3-off.mp4')
const outE3On = path.join(tmpRoot, 'out-e3-on.mp4')
const outE5NoDuck = path.join(tmpRoot, 'out-e5-noduck.mp4')
const outE5Duck = path.join(tmpRoot, 'out-e5-duck.mp4')
const outE6Fade = path.join(tmpRoot, 'out-e6-fade.mp4')
const outE7DetachedMuted = path.join(tmpRoot, 'out-e7-detached-muted.mp4')
const reportJson = path.join(tmpRoot, 's7-report.json')

try {
  await fs.mkdir(dataDir, { recursive: true })

  // E1 测试源：2s 带持续白噪声/风扇底噪视频
  ff('-y', '-f', 'lavfi', '-i', 'color=c=0x222222:s=320x180:r=30:d=2', '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.18:r=48000:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', noisyVid)

  // E2/E3/E6/E7 测试源：2s 偏轻音量 3200Hz/440Hz 混合音（低电平 ~ -32 dB，测试响度归一化拉升至 -16 LUFS + 防削波 + 淡入淡出）
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x223355:s=320x180:r=30:d=2',
    '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=2',
    '-filter_complex', '[1:a]volume=0.05[a]',
    '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    voiceVid
  )

  // E5 闪避测试源：前 1s 静音、后 1s 强 1200Hz 人声（高通/高能量）
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'color=c=0x332244:s=320x180:r=30:d=2',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=1',
    '-f', 'lavfi', '-i', 'sine=f=1200:r=48000:d=1',
    '-filter_complex', '[2:a]volume=0.8[v2];[1:a][v2]concat=n=2:v=0:a=1[a]',
    '-map', '0:v', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    duckVoiceVid
  )

  // E4/E5 BGM 文件：2s 恒定 220Hz 音乐
  ff('-y', '-f', 'lavfi', '-i', 'sine=f=220:r=48000:d=2', '-filter_complex', '[0:a]volume=0.6[a]', '-map', '[a]', '-c:a', 'aac', bgmFile)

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
      const ok = await win.webContents.executeJavaScript('Boolean(window.__dogscDebug && window.__dogscDebug.setAudioProcessing)')
      if (ok) break
      await wait(150)
    }

    const pNoisy = ${JSON.stringify(noisyVid.replace(/\\/g, '/'))}
    const pVoice = ${JSON.stringify(voiceVid.replace(/\\/g, '/'))}
    const pDuckV = ${JSON.stringify(duckVoiceVid.replace(/\\/g, '/'))}
    const pBgm = ${JSON.stringify(bgmFile.replace(/\\/g, '/'))}

    const report = await win.webContents.executeJavaScript(\`(async () => {
      const load = async (p, id) => {
        const d = await window.dogsc.describeMedia(p)
        window.__dogscDebug.loadAsset({
          id, path: d.path, name: id, duration: d.duration,
          width: d.width, height: d.height, fps: d.fps, size: d.size,
          origin: 'import', createdAt: Date.now(), thumbnails: [],
        })
        await new Promise(r => setTimeout(r, 120))
      }

      const out = {}

      // E1 降噪对比
      await load(\${JSON.stringify(pNoisy)}, 'e1-src')
      window.__dogscDebug.setAudioProcessing({ denoiseEnabled: false })
      await new Promise(r => setTimeout(r, 80))
      out.e1Off = await window.__dogscDebug.exportComposited({ outputPath: ${JSON.stringify(outE1Off.replace(/\\/g, '/'))}, forceComposited: false })
      window.__dogscDebug.setAudioProcessing({ denoiseEnabled: true, denoiseStrength: 0.9 })
      await new Promise(r => setTimeout(r, 80))
      out.e1On = await window.__dogscDebug.exportComposited({ outputPath: ${JSON.stringify(outE1On.replace(/\\/g, '/'))}, forceComposited: false })

      // E2 人声增强 + E3 自动响度平衡 + E6 淡入淡出
      await load(\${JSON.stringify(pVoice)}, 'e236-src')
      window.__dogscDebug.setAudioProcessing({ denoiseEnabled: false, voiceEnhanceEnabled: false, loudnessNormalizeEnabled: false, fadeInSeconds: 0, fadeOutSeconds: 0 })
      await new Promise(r => setTimeout(r, 80))
      out.e3Off = await window.__dogscDebug.exportComposited({ outputPath: ${JSON.stringify(outE3Off.replace(/\\/g, '/'))}, forceComposited: false })

      window.__dogscDebug.setAudioProcessing({ voiceEnhanceEnabled: true, voiceEnhanceStrength: 0.85, loudnessNormalizeEnabled: false })
      await new Promise(r => setTimeout(r, 80))
      out.e2On = await window.__dogscDebug.exportComposited({ outputPath: ${JSON.stringify(outE2On.replace(/\\/g, '/'))}, forceComposited: false })

      window.__dogscDebug.setAudioProcessing({ voiceEnhanceEnabled: false, loudnessNormalizeEnabled: true, targetLufs: -16 })
      await new Promise(r => setTimeout(r, 80))
      out.e3On = await window.__dogscDebug.exportComposited({ outputPath: ${JSON.stringify(outE3On.replace(/\\/g, '/'))}, forceComposited: false })

      window.__dogscDebug.setAudioProcessing({ loudnessNormalizeEnabled: false, fadeInSeconds: 0.65, fadeOutSeconds: 0.65 })
      await new Promise(r => setTimeout(r, 80))
      out.e6Fade = await window.__dogscDebug.exportComposited({ outputPath: ${JSON.stringify(outE6Fade.replace(/\\/g, '/'))}, forceComposited: false })

      // E4 独立 BGM 持久化 + E5 人声自动压低背景音
      await load(\${JSON.stringify(pDuckV)}, 'e5-src')
      await window.__dogscDebug.addBgmByPath(\${JSON.stringify(pBgm)}, '测试配乐')
      await new Promise(r => setTimeout(r, 120))
      window.__dogscDebug.updateTrack('track-bgm', { volume: 1.0, muted: false })
      window.__dogscDebug.setAudioProcessing({ duckingEnabled: false })
      await new Promise(r => setTimeout(r, 80))
      out.e5NoDuck = await window.__dogscDebug.exportComposited({ outputPath: ${JSON.stringify(outE5NoDuck.replace(/\\/g, '/'))}, forceComposited: false })

      window.__dogscDebug.setAudioProcessing({ duckingEnabled: true, duckingAmountDb: -18, duckingReleaseMs: 200 })
      await new Promise(r => setTimeout(r, 80))
      out.e5Duck = await window.__dogscDebug.exportComposited({ outputPath: ${JSON.stringify(outE5Duck.replace(/\\/g, '/'))}, forceComposited: false })

      // E4 保存重开确认 BGM 轨道和闪避参数持久化
      out.savedBgm = await window.__dogscDebug.saveProject()
      const pkgDir = window.__dogscDebug.state().packageDir
      await window.__dogscDebug.openProject(pkgDir, false)
      await new Promise(r => setTimeout(r, 150))
      const reopened = window.__dogscDebug.state()
      const bgmTrack = reopened.tracks.find(t => t.id === 'track-bgm')
      out.e4Persisted = { bgmClips: bgmTrack ? bgmTrack.clips.length : 0, duckingEnabled: reopened.audioProcessing.duckingEnabled }

      // E7 音视频分离：分离后将分离轨静音再导出，确认主视频原音不会重复混音泄漏；再撤销确认恢复原关联
      await load(\${JSON.stringify(pVoice)}, 'e7-src')
      out.e7DetachedOk = await window.__dogscDebug.detachPrimaryAudio()
      await new Promise(r => setTimeout(r, 120))
      window.__dogscDebug.updateTrack('track-audio-detached', { muted: true })
      await new Promise(r => setTimeout(r, 80))
      out.e7DetachedMutedExport = await window.__dogscDebug.exportComposited({ outputPath: ${JSON.stringify(outE7DetachedMuted.replace(/\\/g, '/'))}, forceComposited: false })
      const stateDetached = window.__dogscDebug.state().isPrimaryAudioDetached
      window.__dogscDebug.undo() // 撤销静音
      window.__dogscDebug.undo() // 撤销分离
      await new Promise(r => setTimeout(r, 100))
      const stateAfterUndo = window.__dogscDebug.state().isPrimaryAudioDetached
      out.e7States = { stateDetached, stateAfterUndo }

      return out
    })()\`)

    fs.writeFileSync(${JSON.stringify(reportJson)}, JSON.stringify(report, null, 2), 'utf8')
    console.log('STAGE7_DRIVER_OK')
    app.exit(0)
  } catch (err) {
    console.error('STAGE7_DRIVER_ERR:', err && err.stack ? err.stack : err)
    app.exit(1)
  }
})
`

  const res = await runElectronDriver(driver, dataDir)
  assert.ok(res.stdout.includes('STAGE7_DRIVER_OK'), res.stdout + res.stderr)
  const report = JSON.parse(await fs.readFile(reportJson, 'utf8'))

  // E1 降噪实测：白噪声底噪显著下降（>= 6 dB）
  assert.equal(report.e1Off.code, 0)
  assert.equal(report.e1On.code, 0)
  const e1OffDb = measureWindowDb(outE1Off)
  const e1OnDb = measureWindowDb(outE1On)
  const denoiseDropDb = e1OffDb.meanDb - e1OnDb.meanDb
  assert.ok(denoiseDropDb >= 6, `E1 降噪应明显压低底噪（>=6dB），实测 off=${e1OffDb.meanDb}dB, on=${e1OnDb.meanDb}dB, drop=${denoiseDropDb}dB`)

  // E2 人声增强：电平提升且无削波（maxDb <= -0.1 dB）
  assert.equal(report.e2On.code, 0)
  const e3OffDb = measureWindowDb(outE3Off)
  const e2OnDb = measureWindowDb(outE2On)
  assert.ok(e2OnDb.meanDb > e3OffDb.meanDb + 1.5, `E2 人声增强应提升人声清晰度与能量: off=${e3OffDb.meanDb}, on=${e2OnDb.meanDb}`)
  assert.ok(e2OnDb.maxDb <= -0.1, `E2 限幅器应防止削波爆音，实测 max=${e2OnDb.maxDb}dB`)

  // E3 自动响度平衡：极低响度（~-40 LUFS）归一化后精确拉齐至目标 -16 LUFS ± 2.5 LU
  assert.equal(report.e3Off.code, 0)
  assert.equal(report.e3On.code, 0)
  const lufsBefore = measureLufs(outE3Off)
  const lufsAfter = measureLufs(outE3On)
  assert.ok(lufsBefore.lufs !== null && lufsAfter.lufs !== null)
  assert.ok(Math.abs(lufsAfter.lufs - -16) <= 2.5, `E3 自动响度平衡应接近 -16 LUFS，实测 before=${lufsBefore.lufs}, after=${lufsAfter.lufs}`)
  assert.ok(lufsAfter.truePeak <= -0.5, `E3 真峰值应受保护不削波，实测 ${lufsAfter.truePeak} dBTP`)

  // E4 独立 BGM 持久化
  assert.equal(report.savedBgm, true)
  assert.equal(report.e4Persisted.bgmClips, 1)
  assert.equal(report.e4Persisted.duckingEnabled, true)

  // E5 人声自动压低背景音：通过 400Hz 低通分离 220Hz BGM 频段，直接定量测量讲话期 vs 静音期 BGM 真实衰减 dB
  assert.equal(report.e5NoDuck.code, 0)
  assert.equal(report.e5Duck.code, 0)
  const bgmFilter = 'lowpass=f=400,lowpass=f=400'
  const e5NoDuckQuiet = measureWindowDb(outE5NoDuck, 0.1, 0.7, bgmFilter)
  const e5NoDuckTalk = measureWindowDb(outE5NoDuck, 1.15, 0.75, bgmFilter)
  const e5DuckTalk = measureWindowDb(outE5Duck, 1.15, 0.75, bgmFilter)
  const e5DuckQuiet = measureWindowDb(outE5Duck, 0.1, 0.7, bgmFilter)
  const duckDropDb = e5NoDuckTalk.meanDb - e5DuckTalk.meanDb
  assert.ok(
    duckDropDb >= 5,
    `E5 讲话期间开启闪避应显著压低背景音乐（>=5dB），实测 noDuck=${e5NoDuckTalk.meanDb}dB, duck=${e5DuckTalk.meanDb}dB, drop=${duckDropDb.toFixed(1)}dB`
  )
  assert.ok(
    Math.abs(e5DuckQuiet.meanDb - e5NoDuckQuiet.meanDb) <= 1.5,
    `E5 静音段 BGM 应保持正常响度不变，实测 noDuck=${e5NoDuckQuiet.meanDb}dB, duck=${e5DuckQuiet.meanDb}dB`
  )

  // E6 淡入淡出：片头 0..0.2s 与片尾 1.8..2.0s 显著低于中段 0.7..1.3s
  assert.equal(report.e6Fade.code, 0)
  const fadeHead = measureWindowDb(outE6Fade, 0, 0.2)
  const fadeMid = measureWindowDb(outE6Fade, 0.7, 0.6)
  const fadeTail = measureWindowDb(outE6Fade, 1.8, 0.2)
  assert.ok(fadeMid.meanDb - fadeHead.meanDb >= 6, `E6 淡入衰减不足: head=${fadeHead.meanDb}, mid=${fadeMid.meanDb}`)
  assert.ok(fadeMid.meanDb - fadeTail.meanDb >= 6, `E6 淡出衰减不足: tail=${fadeTail.meanDb}, mid=${fadeMid.meanDb}`)

  // E7 音视频分离防重复混音 + 撤销恢复
  assert.equal(report.e7DetachedOk, true)
  assert.equal(report.e7DetachedMutedExport.code, 0)
  assert.equal(report.e7States.stateDetached, true)
  assert.equal(report.e7States.stateAfterUndo, false)
  // 分离并把分离轨静音后，导出文件不应含原视频音频流（无重复混音！）
  const e7Probe = spawnSync(ffmpegBin, ['-hide_banner', '-nostdin', '-i', outE7DetachedMuted], { encoding: 'utf8', windowsHide: true })
  assert.doesNotMatch(e7Probe.stderr || '', /Audio:/, 'E7 分离且静音分离轨后不得残留主视频原音轨（防止重复混音）')

  console.log(
    JSON.stringify(
      {
        stage7Passed: true,
        e1Denoise: { offDb: e1OffDb.meanDb, onDb: e1OnDb.meanDb, dropDb: Number(denoiseDropDb.toFixed(1)) },
        e2VoiceEnhance: { offDb: e3OffDb.meanDb, onDb: e2OnDb.meanDb, maxPeakDb: e2OnDb.maxDb },
        e3Loudnorm: { beforeLufs: lufsBefore.lufs, afterLufs: lufsAfter.lufs, truePeakDb: lufsAfter.truePeak },
        e4Persisted: report.e4Persisted,
        e5Ducking: { quietNoDuckDb: e5NoDuckQuiet.meanDb, quietDuckDb: e5DuckQuiet.meanDb, talkNoDuckDb: e5NoDuckTalk.meanDb, talkDuckDb: e5DuckTalk.meanDb, talkDropDb: Number(duckDropDb.toFixed(1)) },
        e6Fade: { headDb: fadeHead.meanDb, midDb: fadeMid.meanDb, tailDb: fadeTail.meanDb },
        e7Detach: { detachedNoLeak: true, undoRestored: !report.e7States.stateAfterUndo },
      },
      null,
      2
    )
  )
  console.log('STAGE7-AUDIO: ALL PASSED')
} finally {
  await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
}
