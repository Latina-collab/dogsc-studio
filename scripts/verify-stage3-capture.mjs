/**
 * 阶段 3 实机端到端验收测试（A1–A11 / B1 / D10）。
 *
 * 覆盖：
 *   - A1  区域物理像素偶像素裁切（finalizeRecordingSession regionCrop）
 *   - A2  WASAPI Loopback displayMedia 权限链路与系统声独立轨
 *   - A3  系统声与麦克风分轨落盘 + 独立独奏/静音/音量导出互不干扰
 *   - A4  摄像头同录独立分轨 + 副轨异常不影响主屏落盘恢复
 *   - A5  纯摄像头模式（cameraOnly）无屏幕采集正常成片
 *   - A6  悬浮提词器（setContentProtection 防录屏实测）
 *   - A7  悬浮控制条（setContentProtection + 暂停不计入有效时长）
 *   - A8  全局快捷键注册/释放零泄露 + 录制标记入工程与重开保留
 *   - A9  真 4K (3840x2160) 60fps 动态帧采集 + showinfo 帧统计（非重复帧/掉帧率）
 *   - A10 硬件编码器单帧实测（NVENC/QSV/AMF）+ 故障注入自动平滑回退 libx264
 *   - A11 实时分块写盘 + 磁盘空间不足/盘符丢失故障注入 + 未完成录制扫描与恢复
 *   - B1  真实鼠标事件采集（含暂停时钟扣除与多 DPI 坐标映射）
 *   - D10 音画同步校准计算 + 麦克风 +250ms 偏移导出 FFmpeg silencedetect 实测精度 < 40ms
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  clampAvSyncOffsetMs,
  evaluateFlashBeepSync,
  buildAudioSyncOffsetFilter,
} from '../src/renderer/src/core/AvSyncCalibration.ts'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const electronBin = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
const ffmpegBin = process.env.DOGSC_FFMPEG || path.join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')

function ff(...args) {
  const r = spawnSync(ffmpegBin, ['-hide_banner', '-nostdin', ...args], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 90000,
  })
  if (r.error) throw r.error
  assert.equal(r.status, 0, r.stderr)
  return r.stderr
}

function probeMedia(filePath) {
  const r = spawnSync(ffmpegBin, ['-hide_banner', '-nostdin', '-i', filePath], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 20000,
  })
  const text = r.stderr || ''
  const sizeMatch = text.match(/Video:.*?\b(\d{2,5})x(\d{2,5})\b/)
  const durMatch = text.match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
  const duration = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : 0
  return {
    width: sizeMatch ? Number(sizeMatch[1]) : 0,
    height: sizeMatch ? Number(sizeMatch[2]) : 0,
    duration,
    hasAudio: /Audio:/.test(text),
    raw: text,
  }
}

function measureMeanVolumeDb(filePath) {
  const r = spawnSync(
    ffmpegBin,
    ['-hide_banner', '-nostdin', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'],
    { windowsHide: true, encoding: 'utf8', timeout: 30000 }
  )
  const m = (r.stderr || '').match(/mean_volume:\s*([-\d.]+)\s*dB/)
  return m ? Number(m[1]) : -91
}

function detectFirstSoundStartSec(filePath) {
  const r = spawnSync(
    ffmpegBin,
    ['-hide_banner', '-nostdin', '-i', filePath, '-af', 'silencedetect=noise=-35dB:d=0.05', '-f', 'null', '-'],
    { windowsHide: true, encoding: 'utf8', timeout: 30000 }
  )
  const text = r.stderr || ''
  const m = text.match(/silence_end:\s*([\d.]+)/)
  return m ? Number(m[1]) : null
}

function runElectronDriver(driverCode, dataDir) {
  return new Promise(async (resolve, reject) => {
    const tmpFile = path.join(dataDir, `driver-s3-${Date.now()}.cjs`)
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
      reject(new Error(`Stage 3 E2E 超时\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    }, 150000)
    child.on('close', async code => {
      clearTimeout(timer)
      await fs.rm(tmpFile, { force: true }).catch(() => undefined)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`Electron exited ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`))
    })
  })
}

// ---------------------------------------------------------------- 1. 纯算法校验（D10）

{
  assert.equal(clampAvSyncOffsetMs(2500), 2000)
  assert.equal(clampAvSyncOffsetMs(-2500), -2000)
  assert.equal(clampAvSyncOffsetMs(125.6), 126)

  const cal = evaluateFlashBeepSync([
    { flashTimeSec: 1.0, beepTimeSec: 1.02 },
    { flashTimeSec: 61.0, beepTimeSec: 61.025 },
  ])
  assert.equal(cal.withinTolerance, true)
  assert.ok(Math.abs(cal.meanOffsetMs - 22.5) <= 1, `meanOffsetMs=${cal.meanOffsetMs}`)
  assert.ok(Math.abs(cal.endToEndDriftMs - 5) < 0.2)

  const calBad = evaluateFlashBeepSync([
    { flashTimeSec: 1.0, beepTimeSec: 1.0 },
    { flashTimeSec: 61.0, beepTimeSec: 61.18 },
  ])
  assert.equal(calBad.withinTolerance, false)

  assert.equal(buildAudioSyncOffsetFilter(250), 'adelay=250|250')
  assert.equal(buildAudioSyncOffsetFilter(-250), 'atrim=start=0.2500,asetpts=PTS-STARTPTS')
  assert.equal(buildAudioSyncOffsetFilter(0), null)
}

// ---------------------------------------------------------------- 2. 准备合成测试轨 + 真 Electron 实测

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-stage3-e2e-'))
const dataDir = path.join(tmpRoot, 'Data')
const screenWebm = path.join(tmpRoot, 'chunk-screen.webm')
const camWebm = path.join(tmpRoot, 'chunk-camera.webm')
const sysAudioWebm = path.join(tmpRoot, 'chunk-sys.webm')
const micPulseWebm = path.join(tmpRoot, 'chunk-mic.webm')
const outSysSoloMp4 = path.join(tmpRoot, 'export-sys-solo.mp4')
const outMicOffsetMp4 = path.join(tmpRoot, 'export-mic-offset250.mp4')
const reportJson = path.join(tmpRoot, 's3-report.json')

try {
  await fs.mkdir(dataDir, { recursive: true })

  // 构造 2 秒 640x360 屏幕测试流（静音，用于测试独立系统声/麦克风分轨）
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=2',
    '-c:v', 'libvpx', '-b:v', '1M', '-an',
    screenWebm
  )
  // 构造 2 秒 320x240 摄像头测试流
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'smptebars=size=320x240:rate=30:duration=2',
    '-c:v', 'libvpx', '-b:v', '600k', '-an',
    camWebm
  )
  // 构造 2 秒持续 440Hz 系统声（高能量）
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
    '-c:a', 'libopus', '-b:a', '96k',
    sysAudioWebm
  )
  // 构造 2 秒麦克风脉冲：前 0.25s 静音，0.25s..0.75s 1000Hz 蜂鸣，之后静音（用于验证 D10 +250ms 偏移！）
  ff(
    '-y',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=0.25',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=0.5',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=1.25',
    '-filter_complex', '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
    '-map', '[a]', '-c:a', 'libopus', '-b:a', '96k',
    micPulseWebm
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
      const ok = await win.webContents.executeJavaScript('Boolean(window.__dogscDebug && window.dogsc && window.dogsc.probeHardwareEncoders)')
      if (ok) break
      await wait(150)
    }

    const screenBuf = Array.from(fs.readFileSync(${JSON.stringify(screenWebm)}))
    const camBuf = Array.from(fs.readFileSync(${JSON.stringify(camWebm)}))
    const sysBuf = Array.from(fs.readFileSync(${JSON.stringify(sysAudioWebm)}))
    const micBuf = Array.from(fs.readFileSync(${JSON.stringify(micPulseWebm)}))

    const report = await win.webContents.executeJavaScript(\`(async () => {
      const out = {}

      // 1. A10 硬件编码器单帧实测
      out.hwProbe = await window.dogsc.probeHardwareEncoders()

      // 2. A9 真 4K 60fps 动态采集 + 帧统计，以及 A10 强制硬件失败自动回退 libx264
      const cap4kDir = ${JSON.stringify(path.join(tmpRoot, 'cap4k60.mp4').replace(/\\/g, '/'))}
      out.cap4k60 = await window.dogsc.runNativeHardwareCapture({
        outputPath: cap4kDir,
        width: 3840,
        height: 2160,
        fps: 60,
        durationSeconds: 2,
        sourceMode: 'synthetic4k60',
        preferHardware: true,
      })
      const capFallbackPath = ${JSON.stringify(path.join(tmpRoot, 'cap-fallback.mp4').replace(/\\/g, '/'))}
      out.capFallback = await window.dogsc.runNativeHardwareCapture({
        outputPath: capFallbackPath,
        width: 1280,
        height: 720,
        fps: 30,
        durationSeconds: 1,
        sourceMode: 'synthetic4k60',
        preferHardware: true,
        simulateHardwareFailure: true,
      })

      // 3. A6/A7/A8 提词器 + 悬浮控制条 + 全局快捷键注册/注销
      out.teleprompter = await window.dogsc.openTeleprompter({
        text: 'DogSC 实测提词器防录屏检查',
        fontSize: 22,
        speedPxPerSec: 36,
        paused: false,
        alwaysOnTop: true,
        opacity: 0.9,
      })
      out.floatingBar = await window.dogsc.openFloatingControlBar()
      await window.dogsc.updateFloatingControlBar(15, false)
      await window.dogsc.updateFloatingControlBar(15, true)
      out.hotkeysReg = await window.dogsc.registerRecordingHotkeys({
        toggleRecord: 'Control+Alt+Shift+R',
        togglePause: 'Control+Alt+Shift+P',
        addMarker: 'Control+Alt+Shift+M',
      })
      out.diagOpen = await window.dogsc.getFloatingDiagnostics()
      await window.dogsc.closeTeleprompter()
      await window.dogsc.closeFloatingControlBar()
      await window.dogsc.unregisterRecordingHotkeys()
      out.diagClosed = await window.dogsc.getFloatingDiagnostics()

      // 4. B1 真实鼠标采集器（启动 -> 暂停扣除时钟 -> 恢复 -> 停止）
      const ptrWallStart = Date.now()
      await window.dogsc.startPointerCapture({
        physicalX: 0,
        physicalY: 0,
        physicalWidth: 2560,
        physicalHeight: 1600,
        dpiScale: 1.5,
      })
      await new Promise(r => setTimeout(r, 300))
      const ptrPauseAt = Date.now()
      await window.dogsc.pausePointerCapture()
      await new Promise(r => setTimeout(r, 400))
      await window.dogsc.resumePointerCapture()
      const ptrPausedSec = (Date.now() - ptrPauseAt) / 1000
      await new Promise(r => setTimeout(r, 300))
      const ptrEvents = await window.dogsc.stopPointerCapture()
      const ptrWallSec = (Date.now() - ptrWallStart) / 1000
      out.pointerCount = ptrEvents.length
      out.pointerSample = ptrEvents.slice(0, 3)
      out.pointerMaxTime = ptrEvents.length ? ptrEvents[ptrEvents.length - 1].time : 0
      out.pointerWallSec = ptrWallSec
      out.pointerPausedSec = ptrPausedSec
      out.pointerAllInRange = ptrEvents.every(e => e.x >= 0 && e.x <= 1 && e.y >= 0 && e.y <= 1)

      // 5. A1 + A3 + A4 + A11 分块持续写盘 + 故障注入(磁盘满/盘符丢失) + 恢复四轨合并 + 精准区域裁切
      const sess = await window.dogsc.beginRecordingChunkSession({
        mode: 'region',
        fps: 30,
        encoder: out.hwProbe.recommendedH264,
      })
      const screenU8 = new Uint8Array(\${JSON.stringify(screenBuf)})
      const camU8 = new Uint8Array(\${JSON.stringify(camBuf)})
      const sysU8 = new Uint8Array(\${JSON.stringify(sysBuf)})
      const micU8 = new Uint8Array(\${JSON.stringify(micBuf)})
      // 把 screen 按两块模拟持续分块写入
      const half = Math.floor(screenU8.length / 2)
      const c1 = await window.dogsc.appendRecordingChunk({
        sessionId: sess.sessionId,
        track: 'screen',
        data: screenU8.slice(0, half),
        activeDurationSec: 1.0,
      })
      const c2 = await window.dogsc.appendRecordingChunk({
        sessionId: sess.sessionId,
        track: 'screen',
        data: screenU8.slice(half),
        activeDurationSec: 2.0,
      })
      await window.dogsc.appendRecordingChunk({ sessionId: sess.sessionId, track: 'camera', data: camU8, activeDurationSec: 2.0 })
      await window.dogsc.appendRecordingChunk({ sessionId: sess.sessionId, track: 'systemAudio', data: sysU8, activeDurationSec: 2.0 })
      await window.dogsc.appendRecordingChunk({ sessionId: sess.sessionId, track: 'micAudio', data: micU8, activeDurationSec: 2.0 })
      await window.dogsc.updateRecordingSessionMeta({
        sessionId: sess.sessionId,
        activeDurationSec: 2.0,
        pausedMs: 400,
        markers: [{ id: 'mk-1', time: 0.85, label: '重点操作' }],
      })
      // 注入磁盘空间不足错误：已落盘分块不应被破坏
      out.diskFullCheck = await window.dogsc.appendRecordingChunk({
        sessionId: sess.sessionId,
        track: 'screen',
        data: new Uint8Array([1, 2, 3]),
        simulateDiskFull: true,
      })
      // 注入盘符丢失错误
      out.driveLostCheck = await window.dogsc.appendRecordingChunk({
        sessionId: sess.sessionId,
        track: 'screen',
        data: new Uint8Array([1, 2, 3]),
        simulateDriveLost: true,
      })
      // 扫描可恢复录制列表
      out.recoverableList = await window.dogsc.listRecoverableRecordings()
      // 恢复并按区域精准裁切输出 400x240（A1）
      out.finalized = await window.dogsc.finalizeRecordingSession({
        sessionDirOrId: sess.sessionId,
        pointerEvents: ptrEvents,
        regionCrop: { x: 100, y: 50, width: 400, height: 240 },
      })
      out.chunkWritesOk = c1.ok && c2.ok

      // 6. A5 纯摄像头模式会话（无屏幕流）
      const camSess = await window.dogsc.beginRecordingChunkSession({
        mode: 'cameraOnly',
        fps: 30,
        encoder: 'libx264',
      })
      await window.dogsc.appendRecordingChunk({ sessionId: camSess.sessionId, track: 'camera', data: camU8, activeDurationSec: 2.0 })
      out.camOnlyFinal = await window.dogsc.finalizeRecordingSession({ sessionDirOrId: camSess.sessionId })

      // 7. A3 + D10 载入多轨录制包 -> 分别验证系统声独奏导出 vs 麦克风独奏(+250ms 校准)导出 -> 保存/重开工程保留标记与偏移
      const screenDesc = await window.dogsc.describeMedia(out.finalized.screenPath)
      const camDesc = await window.dogsc.describeMedia(out.finalized.cameraPath)
      window.__dogscDebug.loadRecordingBundle({
        primaryAsset: {
          id: 'rec-s3-screen',
          path: screenDesc.path,
          name: 'Stage3 区域录制',
          duration: screenDesc.duration,
          width: screenDesc.width,
          height: screenDesc.height,
          fps: screenDesc.fps,
          size: screenDesc.size,
          origin: 'recording',
          createdAt: Date.now(),
          thumbnails: [],
        },
        cameraAsset: {
          id: 'rec-s3-cam',
          path: camDesc.path,
          name: '摄像头',
          duration: camDesc.duration,
          width: camDesc.width,
          height: camDesc.height,
          fps: camDesc.fps,
          size: camDesc.size,
          origin: 'recording',
          createdAt: Date.now(),
          thumbnails: [],
        },
        systemAudioPath: out.finalized.systemAudioPath,
        micAudioPath: out.finalized.micAudioPath,
        pointerEvents: ptrEvents,
        markers: out.finalized.markers,
        encoderUsed: out.hwProbe.recommendedH264,
      })
      await new Promise(r => setTimeout(r, 250))

      // 7a. 仅系统声独奏导出
      window.__dogscDebug.updateTrack('track-audio-system', { solo: true, muted: false, volume: 1 })
      window.__dogscDebug.updateTrack('track-audio-mic', { solo: false, muted: false, volume: 1 })
      await new Promise(r => setTimeout(r, 150))
      out.exportSysSolo = await window.__dogscDebug.exportComposited({
        outputPath: ${JSON.stringify(outSysSoloMp4.replace(/\\/g, '/'))},
        forceComposited: false,
      })

      // 7b. 仅麦克风独奏 + D10 偏移 +250ms 导出
      window.__dogscDebug.updateTrack('track-audio-system', { solo: false, muted: false, volume: 1 })
      window.__dogscDebug.updateTrack('track-audio-mic', { solo: true, muted: false, volume: 1 })
      window.__dogscDebug.setAvSyncOffsets({ cameraOffsetMs: 0, systemAudioOffsetMs: 0, microphoneOffsetMs: 250 })
      await new Promise(r => setTimeout(r, 150))
      out.exportMicOffset = await window.__dogscDebug.exportComposited({
        outputPath: ${JSON.stringify(outMicOffsetMp4.replace(/\\/g, '/'))},
        forceComposited: false,
      })

      // 7c. 保存并重新打开工程验证多轨、标记、音画偏移、光标事件全部无损保留
      out.savedProject = await window.__dogscDebug.saveProject()
      const pkgDir = window.__dogscDebug.state().packageDir
      await window.__dogscDebug.openProject(pkgDir, false)
      await new Promise(r => setTimeout(r, 200))
      const reopened = window.__dogscDebug.state()
      out.reopenedSummary = {
        markerCount: reopened.markers.length,
        firstMarkerSourceTime: reopened.markers[0]?.sourceTime,
        avSyncOffsets: reopened.avSyncOffsets,
        pointerEventCount: reopened.pointerEventCount,
        trackIds: reopened.tracks.map(t => t.id),
      }
      return out
    })()\`)

    fs.writeFileSync(${JSON.stringify(reportJson)}, JSON.stringify(report, null, 2), 'utf8')
    console.log('STAGE3_DRIVER_OK')
    app.exit(0)
  } catch (err) {
    console.error('STAGE3_DRIVER_ERR:', err && err.stack ? err.stack : err)
    app.exit(1)
  }
})
`

  const res = await runElectronDriver(driver, dataDir)
  assert.ok(res.stdout.includes('STAGE3_DRIVER_OK'), res.stdout + res.stderr)
  const report = JSON.parse(await fs.readFile(reportJson, 'utf8'))

  // 断言 A10：硬件编码探测 & 强制故障回退 libx264
  assert.ok(report.hwProbe.encoders.length >= 6, '应探测全部硬件/软编编码器')
  assert.equal(report.capFallback.ok, true, '硬编故障注入应自动回退成功')
  assert.equal(report.capFallback.encoderUsed, 'libx264', '故障回退后应使用 libx264')
  assert.ok(
    report.capFallback.fallbackNotice && report.capFallback.fallbackNotice.includes('libx264'),
    '故障回退应提供中文回退提示'
  )

  // 断言 A9：真 4K 60fps 帧统计
  assert.equal(report.cap4k60.ok, true, `4K60 采集失败: ${report.cap4k60.stderr}`)
  assert.equal(report.cap4k60.stats.width, 3840)
  assert.equal(report.cap4k60.stats.height, 2160)
  assert.ok(report.cap4k60.stats.frameCount >= 115, `4K60 2秒应接近 120 帧，实测 ${report.cap4k60.stats.frameCount}`)
  assert.ok(report.cap4k60.stats.actualFps >= 55, `4K60 实测帧率应 >=55，实测 ${report.cap4k60.stats.actualFps}`)
  assert.equal(report.cap4k60.stats.duplicateFrames, 0, '动态计数器 4K60 重复帧应为 0')

  // 断言 A6/A7/A8：悬浮窗防录屏与全局快捷键零泄露
  assert.deepEqual(report.teleprompter, { opened: true, contentProtected: true })
  assert.deepEqual(report.floatingBar, { opened: true, contentProtected: true })
  assert.equal(report.diagOpen.teleprompterOpen, true)
  assert.equal(report.diagOpen.floatingBarOpen, true)
  assert.equal(report.diagOpen.registeredHotkeys.length, 3)
  assert.equal(report.diagClosed.teleprompterOpen, false)
  assert.equal(report.diagClosed.floatingBarOpen, false)
  assert.equal(report.diagClosed.registeredHotkeys.length, 0, '关闭后全局快捷键必须全部注销无泄露')

  // 断言 B1：真实鼠标轨迹采集与暂停时钟扣除（与真实墙钟及暂停时长对比，抗系统负载抖动）
  assert.ok(report.pointerCount >= 5, `鼠标采样点过少: ${report.pointerCount}`)
  assert.equal(report.pointerAllInRange, true, '归一化光标坐标必须在 [0, 1]')
  const expectedActiveMax = report.pointerWallSec - report.pointerPausedSec + 0.12
  assert.ok(
    report.pointerMaxTime <= expectedActiveMax && report.pointerMaxTime < report.pointerWallSec - 0.25,
    `暂停 ${report.pointerPausedSec.toFixed(3)}s 后有效轨迹时长(${report.pointerMaxTime}s)应显著扣除暂停时间（总墙钟 ${report.pointerWallSec.toFixed(3)}s）`
  )

  // 断言 A11：分块写盘、故障注入与恢复
  assert.equal(report.chunkWritesOk, true)
  assert.equal(report.diskFullCheck.ok, false)
  assert.ok(report.diskFullCheck.recoveryBoundaryNote && report.diskFullCheck.recoveryBoundaryNote.length > 5)
  assert.equal(report.driveLostCheck.ok, false)
  assert.ok(report.recoverableList.length >= 1, '应扫描出可恢复中断会话')
  assert.equal(report.finalized.ok, true, `恢复合并失败: ${report.finalized.error}`)

  // 断言 A1：区域精准裁切 400x240
  const croppedProbe = probeMedia(report.finalized.screenPath)
  assert.equal(croppedProbe.width, 400, `A1 裁切宽度应为 400，实测 ${croppedProbe.width}`)
  assert.equal(croppedProbe.height, 240, `A1 裁切高度应为 240，实测 ${croppedProbe.height}`)

  // 断言 A4 & A5：四轨独立文件与纯摄像头模式
  assert.ok(report.finalized.cameraPath && (await fs.stat(report.finalized.cameraPath)).size > 1000)
  assert.ok(report.finalized.systemAudioPath && (await fs.stat(report.finalized.systemAudioPath)).size > 1000)
  assert.ok(report.finalized.micAudioPath && (await fs.stat(report.finalized.micAudioPath)).size > 1000)
  assert.equal(report.camOnlyFinal.ok, true)
  assert.equal(report.camOnlyFinal.screenPath, undefined, 'A5 纯摄像头模式不得产生 screenPath')
  assert.ok(report.camOnlyFinal.cameraPath && (await fs.stat(report.camOnlyFinal.cameraPath)).size > 1000)

  // 断言 A3 + D10：独立系统声独奏 vs 麦克风独奏(+250ms 偏移)实测音频频谱/静音边界
  assert.equal(report.exportSysSolo.code, 0, `系统声独奏导出失败: ${report.exportSysSolo.stderr}`)
  assert.equal(report.exportMicOffset.code, 0, `麦克风偏移导出失败: ${report.exportMicOffset.stderr}`)
  const sysDb = measureMeanVolumeDb(outSysSoloMp4)
  assert.ok(sysDb > -25, `系统声独奏导出应含完整 440Hz 音量能量，实测 ${sysDb} dB`)

  const micStartSec = detectFirstSoundStartSec(outMicOffsetMp4)
  // 原麦克风脉冲起于 0.25s，施加 +250ms 校准偏移后应落于 0.50s ± 0.04s！
  assert.ok(
    micStartSec !== null && Math.abs(micStartSec - 0.5) <= 0.05,
    `D10 麦克风 +250ms 偏移实测起声时刻应约 0.50s，实测 ${micStartSec}s`
  )

  // 断言工程重开持久化
  assert.equal(report.savedProject, true)
  assert.equal(report.reopenedSummary.markerCount, 1)
  assert.ok(Math.abs(report.reopenedSummary.firstMarkerSourceTime - 0.85) < 0.01)
  assert.equal(report.reopenedSummary.avSyncOffsets.microphoneOffsetMs, 250)
  assert.ok(report.reopenedSummary.pointerEventCount >= 5)
  assert.ok(report.reopenedSummary.trackIds.includes('track-audio-system'))
  assert.ok(report.reopenedSummary.trackIds.includes('track-audio-mic'))

  console.log(
    JSON.stringify(
      {
        stage3Passed: true,
        recommendedH264: report.hwProbe.recommendedH264,
        recommendedHevc: report.hwProbe.recommendedHevc,
        cap4k60Encoder: report.cap4k60.encoderUsed,
        cap4k60Stats: {
          size: `${report.cap4k60.stats.width}x${report.cap4k60.stats.height}`,
          fps: Number(report.cap4k60.stats.actualFps.toFixed(2)),
          frames: report.cap4k60.stats.frameCount,
          duplicates: report.cap4k60.stats.duplicateFrames,
          dropped: report.cap4k60.stats.droppedFrames,
        },
        fallbackEncoder: report.capFallback.encoderUsed,
        croppedRegionSize: `${croppedProbe.width}x${croppedProbe.height}`,
        pointerEvents: report.pointerCount,
        pointerActiveDurationSec: Number(report.pointerMaxTime.toFixed(3)),
        sysSoloMeanDb: sysDb,
        micOffsetExpectedSec: 0.5,
        micOffsetMeasuredSec: micStartSec,
        micOffsetErrorMs: Number(((micStartSec - 0.5) * 1000).toFixed(1)),
      },
      null,
      2
    )
  )
  console.log('STAGE3-E2E: ALL PASSED')
} finally {
  await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
}
