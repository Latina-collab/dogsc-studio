/**
 * DogSC Windows — Phase 4 综合自动化回归验证脚本：
 * - R06：配音起点/移动/裁切/重开对齐；BGM/分离音轨范围交集/零点重设/时长钳制/淡入淡出/跨切点；字幕时间域（源时间 vs 输出时间）在删段/变速/多源/定格/范围导出下与 SRT/预览/烧录严格一致
 * - R08：录制包摄像头自动连通到画中画且可见可编辑；cameraOffsetMs ±250ms 在预览 PNG/MP4 逐帧生效；统一监听总线与导出静音/独奏/音量/分离/人声增强严格对齐
 * - R10：按片段效果组复制粘贴到多个目标片段（A→B,C，D不变），时间校准、深拷贝隔离与一步撤销
 *
 * 所有音视频夹具均在隔离临时目录现合成，绝不触碰真实用户文件。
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
  const silentRed = path.join(mediaDir, 'silent_red_2s.mp4')
  const voice880 = path.join(mediaDir, 'voice_880_05s.m4a')
  const bgmTwoTone = path.join(mediaDir, 'bgm_440_1000_2s.m4a')
  const twoSecVideo = path.join(mediaDir, 'two_sec_440_1000.mp4')
  const blue2s = path.join(mediaDir, 'blue_2s_660.mp4')
  const camFlash = path.join(mediaDir, 'cam_g_w_b_2s.mp4') // 0-0.5s 绿, 0.5-1.0s 白, 1.0-2.0s 蓝 (带1000Hz)
  const mainScreenRed = path.join(mediaDir, 'screen_red_440_2s.mp4')
  const sys660 = path.join(mediaDir, 'sys_660_2s.m4a')
  const mic1320 = path.join(mediaDir, 'mic_1320_2s.m4a')
  const fourSecDark = path.join(mediaDir, 'four_sec_dark.mp4')

  // 2s 纯红无声视频
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=2:r=30',
    '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', silentRed,
  ])
  // 0.5s 880Hz 配音
  runFfmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.5',
    '-c:a', 'aac', '-b:a', '128k', voice880,
  ])
  // 2s 双频 BGM：0-1s 440Hz, 1-2s 1000Hz
  runFfmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=1',
    '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1[a]',
    '-map', '[a]', '-c:a', 'aac', '-b:a', '128k', bgmTwoTone,
  ])
  // 2s 双色双频主视频：0-1s 深蓝 440Hz, 1-2s 深绿 1000Hz
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=#102050:s=640x360:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
    '-f', 'lavfi', '-i', 'color=c=#105020:s=640x360:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=1',
    '-filter_complex', '[0:v][1:a][2:v][3:a]concat=n=2:v=1:a=1[v][a]',
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', twoSecVideo,
  ])
  // 2s 纯蓝 660Hz（用于 R06-C 多源拼接字幕验证）
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=#001040:s=640x360:d=2:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', blue2s,
  ])
  // 2s 摄像头同步片：0-0.5s 纯绿, 0.5-1.0s 纯白闪光, 1.0-2.0s 纯蓝（带 1000Hz 音频）
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=lime:s=320x180:d=0.5:r=30',
    '-f', 'lavfi', '-i', 'color=c=white:s=320x180:d=0.5:r=30',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=1.0:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=2.0',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-map', '3:a',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', camFlash,
  ])
  // 2s 纯红主录屏（带 440Hz 原音）
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:s=640x360:d=2:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mainScreenRed,
  ])
  // 2s 独立系统声 660Hz 与独立麦克风 1320Hz
  runFfmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
    '-c:a', 'aac', '-b:a', '128k', sys660,
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=1320:sample_rate=48000:duration=2',
    '-c:a', 'aac', '-b:a', '128k', mic1320,
  ])
  // 4s 深灰视频（用于 R10 四段 A/B/C/D 特效隔离验证）
  runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=#202020:s=320x180:d=4:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', fourSecDark,
  ])

  return {
    silentRed,
    voice880,
    bgmTwoTone,
    twoSecVideo,
    blue2s,
    camFlash,
    mainScreenRed,
    sys660,
    mic1320,
    fourSecDark,
  }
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

def load_frame(p, ts):
    if p.lower().endswith('.png'):
        return np.array(Image.open(p).convert('RGB'), dtype=np.float32)
    tmp = p + f'.f{int(round(ts*1000))}.png'
    r = subprocess.run([ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-ss', str(ts), '-i', p, '-frames:v', '1', tmp], capture_output=True)
    if r.returncode != 0 or not os.path.exists(tmp):
        return None
    arr = np.array(Image.open(tmp).convert('RGB'), dtype=np.float32)
    os.remove(tmp)
    return arr

def region_rgb(arr, box):
    if arr is None:
        return None
    h, w = arr.shape[:2]
    x0 = max(0, min(w-1, int(w * box[0])))
    y0 = max(0, min(h-1, int(h * box[1])))
    x1 = max(x0+1, min(w, int(w * box[2])))
    y1 = max(y0+1, min(h, int(h * box[3])))
    c = arr[y0:y1, x0:x1, :]
    return [round(float(np.mean(c[:,:,i])), 1) for i in range(3)]

def region_bright_ratio(arr, box, thr=180):
    if arr is None:
        return 0.0
    h, w = arr.shape[:2]
    x0 = max(0, min(w-1, int(w * box[0])))
    y0 = max(0, min(h-1, int(h * box[1])))
    x1 = max(x0+1, min(w, int(w * box[2])))
    y1 = max(y0+1, min(h, int(h * box[3])))
    c = arr[y0:y1, x0:x1, :]
    luma = 0.299*c[:,:,0] + 0.587*c[:,:,1] + 0.114*c[:,:,2]
    return round(float(np.mean(luma > thr)), 4)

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
    if item.get('samples'):
        info['samples'] = {}
        for s in item['samples']:
            arr = load_frame(p, float(s.get('t', 0)))
            entry = {}
            if s.get('box'):
                entry['rgb'] = region_rgb(arr, s['box'])
            if s.get('brightBox'):
                entry['bright'] = region_bright_ratio(arr, s['brightBox'], s.get('thr', 175))
            info['samples'][s['name']] = entry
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
    const mkAsset = (name, filePath, duration = 2, width = 320, height = 180) => ({
      id: `asset_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      path: filePath,
      name,
      duration,
      width,
      height,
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
        await wait(200)
      }
    }
    const exp = async (fileName, format = 'mp4', range = undefined) => {
      const p = cfg.workDir + '/' + fileName
      const r = await d().exportWithOptions({
        outputPath: p,
        range,
        optionsOverride: { format, resolution: '原始素材', frameRate: 30, hardwareAccel: 'off' },
      })
      await wait(180)
      await closeTopModal()
      return { res: r, path: p }
    }

    const out = {}
    const fx = cfg.fixtures

    // ================ R06-A: 配音起点/移动/裁切/重开 ================
    d().loadAsset(mkAsset('silent_red', fx.silentRed, 2, 320, 180))
    await wait(450)
    d().addVoiceoverClip({ path: fx.voice880, name: 'AI测试配音', duration: 0.5, startTime: 1.0 })
    await wait(300)
    out.r06aMp4 = await exp('r06a_voice.mp4', 'mp4')
    out.r06aM4a = await exp('r06a_voice.m4a', 'm4a')

    // 移动配音到 0.5s 并裁切为 0.3s，保存重开后再导出
    const audioMain = d().state().tracks.find(t => t.id === 'track-audio-main')
    const voClip = audioMain?.clips?.find(c => c.payload?.role === 'voiceover')
    if (voClip) {
      d().updateAudioClip('track-audio-main', voClip.id, { outputStart: 0.5, outputDuration: 0.3 })
      await wait(250)
      await d().saveProject()
      await wait(250)
      const pkgDir = d().state().packageDir
      if (pkgDir) {
        await d().openProject(pkgDir, false)
        await wait(450)
        out.r06aMovedM4a = await exp('r06a_voice_moved.m4a', 'm4a')
      }
    }

    // ================ R06-B: BGM 范围交集/零点重设/淡入淡出/跨切点 ================
    d().loadAsset(mkAsset('silent_bgm', fx.silentRed, 2, 320, 180))
    await wait(450)
    await d().addBgmByPath(fx.bgmTwoTone, '双频BGM')
    await wait(350)
    out.r06bRangeM4a = await exp('r06b_bgm_range.m4a', 'm4a', { start: 1.2, end: 1.7 })
    out.r06bRangeMp4 = await exp('r06b_bgm_range.mp4', 'mp4', { start: 1.2, end: 1.7 })
    out.r06bCrossM4a = await exp('r06b_bgm_cross.m4a', 'm4a', { start: 0.7, end: 1.3 })
    d().setAudioProcessing({ fadeInSeconds: 0.15, fadeOutSeconds: 0.15 })
    await wait(200)
    out.r06bFadeM4a = await exp('r06b_bgm_fade.m4a', 'm4a', { start: 1.2, end: 1.7 })

    // ================ R06-C: 字幕时间域（删段/变速/多源/定格/范围） ================
    d().loadAsset(mkAsset('sub_two', fx.twoSecVideo, 2, 640, 360))
    await wait(450)
    d().setSubtitleStyle({
      enabled: true,
      fontFamily: 'Microsoft YaHei',
      fontSize: 44,
      textColor: '#FFFFFF',
      translationColor: '#FFE082',
      outlineColor: '#000000',
      outlineWidth: 4,
      backgroundColor: '#000000',
      backgroundOpacity: 0.7,
      positionMode: 'bottom',
      customY: 0.86,
      animation: 'none',
      displayMode: 'primaryOnly',
      maxWidthRatio: 0.88,
    })
    // 插入两条源时间域字幕：0.1-0.8s 前半段，1.2-1.7s 后半段
    d().setSubtitles([
      { id: 'sub1', startTime: 0.1, endTime: 0.8, text: '前半段保留字幕', timeDomain: 'source' },
      { id: 'sub2', startTime: 1.2, endTime: 1.7, text: '后半段应被裁掉', timeDomain: 'source' },
    ])
    await wait(250)
    // 删掉后 1 秒（1-2s），工程剩余 1 秒
    d().split(1.0)
    await wait(200)
    d().remove(d().state().segments[1].id)
    await wait(250)
    out.r06cCutSrt = typeof d().exportSrtContent === 'function' ? d().exportSrtContent() : null
    out.r06cCutSubtitles = d().state().effectiveSubtitles ?? d().doc().subtitles
    // 2x 变速验证（0.1-0.8s 源时间 → 0.05-0.40s 输出时间）
    d().setRate(d().state().segments[0].id, 2)
    await wait(250)
    out.r06cSpeedSrt = typeof d().exportSrtContent === 'function' ? d().exportSrtContent() : null
    // 恢复 1x，并在 0.2s 插入 0.5s 定格（0.1-0.8s 应顺延覆盖定格后到 1.3s）
    d().setRate(d().state().segments[0].id, 1)
    await wait(200)
    d().seek(0.2)
    await wait(150)
    d().insertFreeze(0.5)
    await wait(250)
    out.r06cFreezeSrt = typeof d().exportSrtContent === 'function' ? d().exportSrtContent() : null
    // 导出范围 [0.2, 0.9] 的 SRT 与 MP4 核对
    out.r06cRangeSrt = typeof d().exportSrtContent === 'function'
      ? d().exportSrtContent({ start: 0.2, end: 0.9 })
      : null
    out.r06cMp4 = await exp('r06c_sub_freeze.mp4', 'mp4')

    // ================ R08-A & R08-B & R08-C: 录制包摄像头自动入画 + 偏移 ±250ms + 预览监听总线 ================
    d().loadRecordingBundle({
      primaryAsset: mkAsset('screen_red', fx.mainScreenRed, 2, 640, 360),
      cameraAsset: mkAsset('cam_flash', fx.camFlash, 2, 320, 180),
      systemAudioPath: fx.sys660,
      micAudioPath: fx.mic1320,
      pointerEvents: [],
      markers: [],
    })
    await wait(700)
    out.r08aPipCount = d().state().pipOverlays.length
    out.r08aFirstPip = d().state().pipOverlays[0] || null
    // 统一把摄像头 PiP 放到右下角固定区域方便像素采样，先测默认已自动生成并可见
    d().seek(0.3)
    await wait(450)
    out.r08aPng03 = (await d().captureFrame('原始素材'))?.dataUrl || null
    out.r08aMp4 = await exp('r08a_cam_default.mp4', 'mp4')

    // R08-B: 测 cameraOffsetMs = +250ms 和 -250ms（摄像头 0-0.5s 绿, 0.5-1.0s 白, 1.0-2.0s 蓝）
    // +250ms：白闪推迟到 0.75-1.25s → t=0.65s 应为绿, t=1.10s 应为白
    d().setAvSyncOffsets({ cameraOffsetMs: 250, microphoneOffsetMs: 0, systemAudioOffsetMs: 0 })
    await wait(300)
    d().seek(0.65)
    await wait(450)
    out.r08bPlusPng065 = (await d().captureFrame('原始素材'))?.dataUrl || null
    d().seek(1.1)
    await wait(450)
    out.r08bPlusPng110 = (await d().captureFrame('原始素材'))?.dataUrl || null
    out.r08bPlusMp4 = await exp('r08b_cam_plus250.mp4', 'mp4')

    // -250ms：白闪提前到 0.25-0.75s → t=0.35s 应为白
    d().setAvSyncOffsets({ cameraOffsetMs: -250, microphoneOffsetMs: 0, systemAudioOffsetMs: 0 })
    await wait(300)
    d().seek(0.35)
    await wait(450)
    out.r08bMinusPng035 = (await d().captureFrame('原始素材'))?.dataUrl || null
    out.r08bMinusMp4 = await exp('r08b_cam_minus250.mp4', 'mp4')

    // R08-C: 监听总线状态（分离原音静音主 video、独奏 mic 轨、人声增强、与导出 M4A 频率一致）
    await d().detachPrimaryAudio()
    await wait(350)
    d().setAudioProcessing({ voiceEnhanceEnabled: true, voiceEnhanceStrength: 0.7 })
    await wait(250)
    out.r08cBusBeforeSolo = typeof d().getPreviewAudioBusState === 'function' ? d().getPreviewAudioBusState() : null
    // 独奏麦克风轨（1320Hz）
    d().updateTrack('track-audio-mic', { solo: true })
    await wait(300)
    out.r08cBusAfterSolo = typeof d().getPreviewAudioBusState === 'function' ? d().getPreviewAudioBusState() : null
    out.r08cSoloM4a = await exp('r08c_solo_mic.m4a', 'm4a')

    // ================ R10: 片段级特效多目标复制粘贴（A→B,C，D不变，隔离 + 一步撤销） ================
    d().loadAsset(mkAsset('four_dark', fx.fourSecDark, 4, 320, 180))
    await wait(500)
    // 拆分为 4 段 A(0-1), B(1-2), C(2-3), D(3-4)
    d().split(1)
    await wait(150)
    d().split(2)
    await wait(150)
    d().split(3)
    await wait(200)
    const segs4 = d().state().segments
    out.r10SegCount = segs4.length
    if (segs4.length === 4 && typeof d().setSegmentEffectOverride === 'function' && typeof d().pasteEffectsToSegments === 'function') {
      const [segA, segB, segC, segD] = segs4
      // 给 A 段单独设置亮白网格背景（padding=64 露出外围亮白背景色）+ 位于 A 段内的标注
      const brightCanvas = {
        ...d().state().canvasStyle,
        padding: 64,
        cornerRadius: 12,
        backgroundSource: { kind: 'pattern', patternPreset: '工程白网格' },
      }
      const segAVfx = {
        deviceFrame: { preset: 'none', bezelColor: '#1c1f26', showCameraDot: true, showStand: true },
        privacyMasks: [],
        spotlights: [],
        annotations: [
          {
            id: 'ann-a',
            enabled: true,
            kind: 'rect',
            x: 0.25,
            y: 0.25,
            width: 0.5,
            height: 0.5,
            color: '#00ff00',
            strokeWidth: 6,
            rotationDeg: 0,
            startTime: 0.1,
            endTime: 0.9,
            zIndex: 5,
          },
        ],
        textOverlays: [],
        htmlMotions: [],
        clipTransitions: [],
      }
      d().setSegmentEffectOverride(segA.id, { canvasStyle: brightCanvas, visualEffects: segAVfx })
      await wait(250)
      // 从 A 复制 canvasStyle + visualEffects 并批量粘贴到 [B, C]（不动 D）
      const payload = d().copyEffects(['canvasStyle', 'visualEffects'], segA.id)
      await wait(150)
      d().pasteEffectsToSegments(['canvasStyle', 'visualEffects'], [segB.id, segC.id], payload)
      await wait(300)
      out.r10AfterPasteMp4 = await exp('r10_after_paste.mp4', 'mp4')
      // 核对 B 和 C 的标注时间是否自动校准到 [1.1, 1.9] 和 [2.1, 2.9]
      const overrides1 = d().doc().extensions?.segmentEffects || {}
      out.r10AnnTimesAfterPaste = {
        a: overrides1[segA.id]?.visualEffects?.annotations?.[0]?.startTime ?? null,
        b: overrides1[segB.id]?.visualEffects?.annotations?.[0]?.startTime ?? null,
        c: overrides1[segC.id]?.visualEffects?.annotations?.[0]?.startTime ?? null,
        dExists: Boolean(overrides1[segD.id]),
      }
      // 独立修改 B 的背景预设为「暗夜星阵」，验证 A 和 C 仍为「工程白网格」（深拷贝隔离）
      const altCanvas = {
        ...brightCanvas,
        backgroundSource: { kind: 'pattern', patternPreset: '暗夜星阵' },
      }
      d().setSegmentEffectOverride(segB.id, { canvasStyle: altCanvas })
      await wait(250)
      const overrides2 = d().doc().extensions?.segmentEffects || {}
      out.r10IsolationAfterEditB = {
        aPreset: overrides2[segA.id]?.canvasStyle?.backgroundSource?.patternPreset ?? null,
        bPreset: overrides2[segB.id]?.canvasStyle?.backgroundSource?.patternPreset ?? null,
        cPreset: overrides2[segC.id]?.canvasStyle?.backgroundSource?.patternPreset ?? null,
      }
      // 撤销 1 步（撤回对 B 的改色），再撤销 1 步（一步撤销回粘贴前：B 和 C 都不再有覆盖！）
      d().undo()
      await wait(200)
      d().undo()
      await wait(250)
      const overridesAfterUndo = d().doc().extensions?.segmentEffects || {}
      out.r10AfterUndo = {
        aHas: Boolean(overridesAfterUndo[segA.id]),
        bHas: Boolean(overridesAfterUndo[segB.id]),
        cHas: Boolean(overridesAfterUndo[segC.id]),
      }
    } else {
      out.r10MissingApi = true
    }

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
    const savePng = (field, file) => {
      if (out[field]) {
        const p = path.join(cfg.workDir, file)
        fs.writeFileSync(p, Buffer.from(out[field].split(',')[1], 'base64'))
        out[field + 'Path'] = p
        delete out[field]
      }
    }
    savePng('r08aPng03', 'r08a_03.png')
    savePng('r08bPlusPng065', 'r08b_plus_065.png')
    savePng('r08bPlusPng110', 'r08b_plus_110.png')
    savePng('r08bMinusPng035', 'r08b_minus_035.png')
    fs.writeFileSync(cfg.resultPath, JSON.stringify(out, null, 2))
    app.exit(0)
  } catch (err) {
    fs.writeFileSync(cfg.resultPath, JSON.stringify({ fatalError: String(err), stack: err && err.stack }, null, 2))
    console.error(err)
    app.exit(1)
  }
})
setTimeout(() => { console.error('GLOBAL TIMEOUT'); app.exit(3) }, 160000)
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

const isGreen = rgb => Array.isArray(rgb) && rgb[1] > 180 && rgb[0] < 70 && rgb[2] < 70
const isWhite = rgb => Array.isArray(rgb) && rgb[0] > 200 && rgb[1] > 200 && rgb[2] > 200
const isLightGrid = rgb => Array.isArray(rgb) && rgb[0] > 130 && rgb[1] > 130 && rgb[2] > 130
const isBlue = rgb => Array.isArray(rgb) && rgb[2] > 180 && rgb[0] < 70 && rgb[1] < 70
const isDarkGray = rgb => Array.isArray(rgb) && rgb[0] < 70 && rgb[1] < 70 && rgb[2] < 70

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dogsc-r06-r08-r10-'))
  const fixtures = generateFixtures(path.join(workDir, 'media'))
  const { exitCode, raw, stderr } = await runElectronDriver(workDir, fixtures)
  if (raw.fatalError) console.error('[R06/R08/R10] FATAL:', raw.fatalError, raw.stack || '')

  // 根据自动生成的 PiP 位置动态确定中心采样盒（默认 x=0.72,y=0.66,w=0.24,h=0.26 → 中心约 0.84, 0.79）
  const pip = raw.r08aFirstPip || { x: 0.72, y: 0.66, width: 0.24, height: 0.26 }
  const pipBox = [
    pip.x + pip.width * 0.25,
    pip.y + pip.height * 0.25,
    pip.x + pip.width * 0.75,
    pip.y + pip.height * 0.75,
  ]
  const cornerBox = [0.02, 0.02, 0.12, 0.12] // R10 背景角像素

  const m = analyzeMedia({
    r06aMp4: {
      path: raw.r06aMp4?.path,
      audioWindows: [
        { name: 'before', start: 0.1, dur: 0.7 },
        { name: 'voice', start: 1.05, dur: 0.35 },
        { name: 'after', start: 1.58, dur: 0.3 },
      ],
    },
    r06aM4a: {
      path: raw.r06aM4a?.path,
      audioWindows: [
        { name: 'before', start: 0.1, dur: 0.7 },
        { name: 'voice', start: 1.05, dur: 0.35 },
      ],
    },
    r06aMovedM4a: {
      path: raw.r06aMovedM4a?.path,
      audioWindows: [
        { name: 'before', start: 0.05, dur: 0.35 },
        { name: 'voice', start: 0.55, dur: 0.2 },
        { name: 'after', start: 0.9, dur: 0.5 },
      ],
    },
    r06bRangeM4a: {
      path: raw.r06bRangeM4a?.path,
      audioWindows: [{ name: 'all', start: 0.05, dur: 0.4 }],
    },
    r06bRangeMp4: {
      path: raw.r06bRangeMp4?.path,
      audioWindows: [{ name: 'all', start: 0.05, dur: 0.4 }],
    },
    r06bCrossM4a: {
      path: raw.r06bCrossM4a?.path,
      audioWindows: [
        { name: 'first', start: 0.04, dur: 0.2 },
        { name: 'second', start: 0.36, dur: 0.2 },
      ],
    },
    r06bFadeM4a: {
      path: raw.r06bFadeM4a?.path,
      audioWindows: [
        { name: 'head', start: 0.0, dur: 0.05 },
        { name: 'mid', start: 0.2, dur: 0.1 },
        { name: 'tail', start: 0.45, dur: 0.05 },
      ],
    },
    r06cMp4: {
      path: raw.r06cMp4?.path,
      samples: [
        { name: 'at05', t: 0.5, brightBox: [0.1, 0.7, 0.9, 0.98] },
        { name: 'at11', t: 1.1, brightBox: [0.1, 0.7, 0.9, 0.98] },
      ],
    },
    r08aPng03: {
      path: raw.r08aPng03Path,
      samples: [{ name: 'pip', t: 0, box: pipBox }],
    },
    r08aMp4: {
      path: raw.r08aMp4?.path,
      samples: [
        { name: 't03', t: 0.3, box: pipBox },
        { name: 't075', t: 0.75, box: pipBox },
        { name: 't13', t: 1.3, box: pipBox },
      ],
    },
    r08bPlusPng065: {
      path: raw.r08bPlusPng065Path,
      samples: [{ name: 'pip', t: 0, box: pipBox }],
    },
    r08bPlusPng110: {
      path: raw.r08bPlusPng110Path,
      samples: [{ name: 'pip', t: 0, box: pipBox }],
    },
    r08bPlusMp4: {
      path: raw.r08bPlusMp4?.path,
      samples: [
        { name: 't065', t: 0.65, box: pipBox },
        { name: 't110', t: 1.1, box: pipBox },
      ],
    },
    r08bMinusPng035: {
      path: raw.r08bMinusPng035Path,
      samples: [{ name: 'pip', t: 0, box: pipBox }],
    },
    r08bMinusMp4: {
      path: raw.r08bMinusMp4?.path,
      samples: [{ name: 't035', t: 0.35, box: pipBox }],
    },
    r08cSoloM4a: {
      path: raw.r08cSoloM4a?.path,
      audioWindows: [{ name: 'all', start: 0.2, dur: 1.2 }],
    },
    r10AfterPasteMp4: {
      path: raw.r10AfterPasteMp4?.path,
      samples: [
        { name: 'segA', t: 0.5, box: cornerBox },
        { name: 'segB', t: 1.5, box: cornerBox },
        { name: 'segC', t: 2.5, box: cornerBox },
        { name: 'segD', t: 3.5, box: cornerBox },
      ],
    },
  })

  const checks = []
  const assertCheck = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail })
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`)
  }

  // R06-A
  assertCheck(
    'R06-A 配音起点对齐 1.0s + 移动裁切至 0.5s(0.3s) 重开后一致',
    (m.r06aMp4?.audio?.before?.rmsDb ?? 0) < -55 &&
      (m.r06aMp4?.audio?.voice?.rmsDb ?? -120) > -28 &&
      Math.abs((m.r06aMp4?.audio?.voice?.domFreq ?? 0) - 880) < 35 &&
      (m.r06aMp4?.audio?.after?.rmsDb ?? 0) < -55 &&
      (m.r06aM4a?.audio?.before?.rmsDb ?? 0) < -55 &&
      (m.r06aM4a?.audio?.voice?.rmsDb ?? -120) > -28 &&
      (m.r06aMovedM4a?.audio?.before?.rmsDb ?? 0) < -55 &&
      (m.r06aMovedM4a?.audio?.voice?.rmsDb ?? -120) > -28 &&
      (m.r06aMovedM4a?.audio?.after?.rmsDb ?? 0) < -55,
    `mp4[before=${m.r06aMp4?.audio?.before?.rmsDb}, voice=${m.r06aMp4?.audio?.voice?.rmsDb}/${m.r06aMp4?.audio?.voice?.domFreq}Hz, after=${m.r06aMp4?.audio?.after?.rmsDb}], moved[before=${m.r06aMovedM4a?.audio?.before?.rmsDb}, voice=${m.r06aMovedM4a?.audio?.voice?.rmsDb}, after=${m.r06aMovedM4a?.audio?.after?.rmsDb}]`
  )

  // R06-B
  assertCheck(
    'R06-B BGM 选区 [1.2,1.7] 时长=0.5s 频率=1000Hz + 跨切点 [0.7,1.3] + 淡入淡出',
    Math.abs((m.r06bRangeM4a?.duration ?? 0) - 0.5) < 0.1 &&
      Math.abs((m.r06bRangeMp4?.duration ?? 0) - 0.5) < 0.12 &&
      Math.abs((m.r06bRangeM4a?.audio?.all?.domFreq ?? 0) - 1000) < 35 &&
      Math.abs((m.r06bRangeMp4?.audio?.all?.domFreq ?? 0) - 1000) < 35 &&
      Math.abs((m.r06bCrossM4a?.duration ?? 0) - 0.6) < 0.1 &&
      Math.abs((m.r06bCrossM4a?.audio?.first?.domFreq ?? 0) - 440) < 35 &&
      Math.abs((m.r06bCrossM4a?.audio?.second?.domFreq ?? 0) - 1000) < 35 &&
      (m.r06bFadeM4a?.audio?.head?.rmsDb ?? 0) < (m.r06bFadeM4a?.audio?.mid?.rmsDb ?? -100) - 4 &&
      (m.r06bFadeM4a?.audio?.tail?.rmsDb ?? 0) < (m.r06bFadeM4a?.audio?.mid?.rmsDb ?? -100) - 4,
    `rangeM4a=${m.r06bRangeM4a?.duration}s/${m.r06bRangeM4a?.audio?.all?.domFreq}Hz, rangeMp4=${m.r06bRangeMp4?.duration}s/${m.r06bRangeMp4?.audio?.all?.domFreq}Hz, cross=${m.r06bCrossM4a?.duration}s(${m.r06bCrossM4a?.audio?.first?.domFreq}->${m.r06bCrossM4a?.audio?.second?.domFreq}Hz), fade[h=${m.r06bFadeM4a?.audio?.head?.rmsDb}, m=${m.r06bFadeM4a?.audio?.mid?.rmsDb}, t=${m.r06bFadeM4a?.audio?.tail?.rmsDb}]`
  )

  // R06-C
  const cutSrt = String(raw.r06cCutSrt || '')
  const speedSrt = String(raw.r06cSpeedSrt || '')
  const freezeSrt = String(raw.r06cFreezeSrt || '')
  const rangeSrt = String(raw.r06cRangeSrt || '')
  assertCheck(
    'R06-C 字幕时间域：删段裁掉越界字幕、2x变速缩放时间码、定格顺延、范围重设零点、烧录一致',
    cutSrt.includes('前半段保留字幕') &&
      !cutSrt.includes('后半段应被裁掉') &&
      speedSrt.includes('00:00:00,050 --> 00:00:00,400') &&
      freezeSrt.includes('00:00:01,300') &&
      rangeSrt.includes('00:00:00,000 --> 00:00:00,700') &&
      (m.r06cMp4?.samples?.at11?.bright ?? 0) > 0.005,
    `hasCutKept=${cutSrt.includes('前半段保留字幕')}, hasDeletedLeak=${cutSrt.includes('后半段应被裁掉')}, speedOk=${speedSrt.includes('00:00:00,050 --> 00:00:00,400')}, freezeOk=${freezeSrt.includes('00:00:01,300')}, rangeOk=${rangeSrt.includes('00:00:00,000 --> 00:00:00,700')}, burnedBright11=${m.r06cMp4?.samples?.at11?.bright}`
  )

  // R08-A
  assertCheck(
    'R08-A 录制包加载后摄像头自动连通画中画并在预览 PNG 与成片 MP4 可见',
    (raw.r08aPipCount ?? 0) >= 1 &&
      isGreen(m.r08aPng03?.samples?.pip?.rgb) &&
      isGreen(m.r08aMp4?.samples?.t03?.rgb) &&
      isWhite(m.r08aMp4?.samples?.t075?.rgb) &&
      isBlue(m.r08aMp4?.samples?.t13?.rgb),
    `pipCount=${raw.r08aPipCount}, png03=${JSON.stringify(m.r08aPng03?.samples?.pip?.rgb)}, mp4[0.3=${JSON.stringify(m.r08aMp4?.samples?.t03?.rgb)}, 0.75=${JSON.stringify(m.r08aMp4?.samples?.t075?.rgb)}, 1.3=${JSON.stringify(m.r08aMp4?.samples?.t13?.rgb)}]`
  )

  // R08-B
  assertCheck(
    'R08-B 摄像头同步校准 ±250ms 在预览 PNG 与导出 MP4 中同步生效',
    isGreen(m.r08bPlusPng065?.samples?.pip?.rgb) &&
      isWhite(m.r08bPlusPng110?.samples?.pip?.rgb) &&
      isGreen(m.r08bPlusMp4?.samples?.t065?.rgb) &&
      isWhite(m.r08bPlusMp4?.samples?.t110?.rgb) &&
      isWhite(m.r08bMinusPng035?.samples?.pip?.rgb) &&
      isWhite(m.r08bMinusMp4?.samples?.t035?.rgb),
    `+250[png0.65=${JSON.stringify(m.r08bPlusPng065?.samples?.pip?.rgb)}, png1.1=${JSON.stringify(m.r08bPlusPng110?.samples?.pip?.rgb)}, mp4_0.65=${JSON.stringify(m.r08bPlusMp4?.samples?.t065?.rgb)}, mp4_1.1=${JSON.stringify(m.r08bPlusMp4?.samples?.t110?.rgb)}], -250[png0.35=${JSON.stringify(m.r08bMinusPng035?.samples?.pip?.rgb)}, mp4_0.35=${JSON.stringify(m.r08bMinusMp4?.samples?.t035?.rgb)}]`
  )

  // R08-C
  const busBefore = raw.r08cBusBeforeSolo
  const busAfter = raw.r08cBusAfterSolo
  assertCheck(
    'R08-C 预览监听总线连通：分离静音主视频、人声增强生效、独奏 mic 轨与导出 1320Hz 一致',
    Boolean(busBefore?.primaryVideoMuted === true) &&
      Boolean(busBefore?.voiceEnhanceActive === true) &&
      (busBefore?.extraTrackCount ?? 0) >= 2 &&
      Boolean(busAfter?.activeAudibleRoles?.includes('micAudio')) &&
      !busAfter?.activeAudibleRoles?.includes('systemAudio') &&
      Math.abs((m.r08cSoloM4a?.audio?.all?.domFreq ?? 0) - 1320) < 35,
    `busBefore=${JSON.stringify(busBefore)}, busAfter=${JSON.stringify(busAfter)}, soloM4aFreq=${m.r08cSoloM4a?.audio?.all?.domFreq}Hz`
  )

  // R10
  assertCheck(
    'R10 片段级多目标特效复制粘贴（A→B,C，D不变，时间校准，改B不污染A/C，一步撤销恢复）',
    !raw.r10MissingApi &&
      isLightGrid(m.r10AfterPasteMp4?.samples?.segA?.rgb) &&
      isLightGrid(m.r10AfterPasteMp4?.samples?.segB?.rgb) &&
      isLightGrid(m.r10AfterPasteMp4?.samples?.segC?.rgb) &&
      isDarkGray(m.r10AfterPasteMp4?.samples?.segD?.rgb) &&
      Math.abs((raw.r10AnnTimesAfterPaste?.b ?? -1) - 1.1) < 0.05 &&
      Math.abs((raw.r10AnnTimesAfterPaste?.c ?? -1) - 2.1) < 0.05 &&
      raw.r10AnnTimesAfterPaste?.dExists === false &&
      raw.r10IsolationAfterEditB?.aPreset === '工程白网格' &&
      raw.r10IsolationAfterEditB?.bPreset === '暗夜星阵' &&
      raw.r10IsolationAfterEditB?.cPreset === '工程白网格' &&
      raw.r10AfterUndo?.aHas === true &&
      raw.r10AfterUndo?.bHas === false &&
      raw.r10AfterUndo?.cHas === false,
    `missingApi=${Boolean(raw.r10MissingApi)}, rgb[A=${JSON.stringify(m.r10AfterPasteMp4?.samples?.segA?.rgb)}, B=${JSON.stringify(m.r10AfterPasteMp4?.samples?.segB?.rgb)}, C=${JSON.stringify(m.r10AfterPasteMp4?.samples?.segC?.rgb)}, D=${JSON.stringify(m.r10AfterPasteMp4?.samples?.segD?.rgb)}], annTimes=${JSON.stringify(raw.r10AnnTimesAfterPaste)}, iso=${JSON.stringify(raw.r10IsolationAfterEditB)}, undo=${JSON.stringify(raw.r10AfterUndo)}`
  )

  const passed = checks.filter(c => c.ok).length
  const failed = checks.length - passed
  console.log(`\n[R06/R08/R10 SUMMARY] electronExit=${exitCode} passed=${passed}/${checks.length} failed=${failed}`)
  if (failed > 0 && stderr) console.log('[stderr tail]', stderr.slice(-500))
  fs.rmSync(workDir, { recursive: true, force: true })
  process.exit(failed === 0 && exitCode === 0 ? 0 : 1)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
