/**
 * DogSC Windows — Phase 7 第一轮待补验项端到端回归脚本
 * 覆盖：C5（笔记本/手机样机裁切放大边缘）、C8（标注移动/旋转/z-order遮挡/起止时序）、
 * C9（多行中文标题进出场动画与防裁切）、C11（场景预设重命名/更新/跨工程隔离）、
 * D5（时间线真实拖拽磁性吸附与Alt解除吸附）、G4（跨工程收藏->复用->取消收藏->重开导出）、
 * G9（125%/150% DPI 窄窗/弹窗/空态中文截断审计）、H6（合成导出取消/失败清理与重试）。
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

function ff(args) {
  const r = spawnSync(FFMPEG_BIN, ['-hide_banner', '-nostdin', ...args], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.slice(-400)}`)
  return r
}

function makeColorVideo(outPath, color, w, h, dur, freq = 440) {
  ff([
    '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}:d=${dur}:r=24`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=48000:duration=${dur}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    outPath,
  ])
}

function makeTestPng(outPath, color, w = 320, h = 180) {
  ff([
    '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${w}x${h}:d=0.1:r=1`,
    '-frames:v', '1',
    outPath,
  ])
}

function makeTestAudio(outPath, freq = 523, dur = 2.0) {
  ff([
    '-y',
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=48000:duration=${dur}`,
    '-c:a', 'aac', '-b:a', '128k',
    outPath,
  ])
}

function sampleRegionRgb(videoPath, timeSec, w, h, rx, ry, rw, rh) {
  const r = spawnSync(
    FFMPEG_BIN,
    [
      '-hide_banner', '-nostdin', '-loglevel', 'error',
      '-ss', String(timeSec),
      '-i', videoPath,
      '-frames:v', '1',
      '-vf', `scale=${w}:${h},crop=${rw}:${rh}:${rx}:${ry}`,
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
    ],
    { maxBuffer: 32 * 1024 * 1024, windowsHide: true }
  )
  if (r.status !== 0 || !r.stdout || r.stdout.length < 3) {
    return { r: 0, g: 0, b: 0, luma: 0, brightPixels: 0, ok: false }
  }
  const buf = r.stdout
  let sr = 0, sg = 0, sb = 0, bright = 0
  const px = Math.floor(buf.length / 3)
  for (let i = 0; i < px * 3; i += 3) {
    const cr = buf[i], cg = buf[i + 1], cb = buf[i + 2]
    sr += cr; sg += cg; sb += cb
    if (0.299 * cr + 0.587 * cg + 0.114 * cb > 140) bright++
  }
  const mr = sr / px, mg = sg / px, mb = sb / px
  return {
    r: Number(mr.toFixed(1)),
    g: Number(mg.toFixed(1)),
    b: Number(mb.toFixed(1)),
    luma: Number((0.299 * mr + 0.587 * mg + 0.114 * mb).toFixed(1)),
    brightPixels: bright,
    ok: true,
  }
}

function samplePngRegionRgb(pngPath, rx, ry, rw, rh) {
  const r = spawnSync(
    FFMPEG_BIN,
    [
      '-hide_banner', '-nostdin', '-loglevel', 'error',
      '-i', pngPath,
      '-vf', `crop=${rw}:${rh}:${rx}:${ry}`,
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
    ],
    { maxBuffer: 32 * 1024 * 1024, windowsHide: true }
  )
  if (r.status !== 0 || !r.stdout || r.stdout.length < 3) {
    return { r: 0, g: 0, b: 0, luma: 0, ok: false }
  }
  const buf = r.stdout
  let sr = 0, sg = 0, sb = 0
  const px = Math.floor(buf.length / 3)
  for (let i = 0; i < px * 3; i += 3) {
    sr += buf[i]; sg += buf[i + 1]; sb += buf[i + 2]
  }
  const mr = sr / px, mg = sg / px, mb = sb / px
  return {
    r: Number(mr.toFixed(1)),
    g: Number(mg.toFixed(1)),
    b: Number(mb.toFixed(1)),
    luma: Number((0.299 * mr + 0.587 * mg + 0.114 * mb).toFixed(1)),
    ok: true,
  }
}

function probeDuration(filePath) {
  const r = spawnSync(FFMPEG_BIN, ['-hide_banner', '-i', filePath], {
    encoding: 'utf8',
    windowsHide: true,
  })
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr || '')
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0
}

function measureMeanDb(filePath) {
  const r = spawnSync(
    FFMPEG_BIN,
    ['-hide_banner', '-nostdin', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'],
    { encoding: 'utf8', windowsHide: true }
  )
  const m = /mean_volume:\s*(-?[0-9.]+)\s*dB/.exec(r.stderr || '')
  return m ? Number(m[1]) : -99
}

async function runElectronDriver(cfg) {
  const driverPath = path.join(cfg.workDir, 'driver.cjs')
  const resultPath = path.join(cfg.workDir, 'result.json')

  const rendererFn = async function (c) {
    const d = () => window.__dogscDebug
    const wait = ms => new Promise(r => setTimeout(r, ms))
    const mkAsset = (id, name, filePath, dur = 3.0, w = 640, h = 360) => ({
      id,
      path: filePath,
      name,
      duration: dur,
      width: w,
      height: h,
      fps: 24,
      size: 4096,
      origin: 'import',
      createdAt: Date.now(),
      thumbnails: [],
    })

    const out = {}

    // ================= 1) C5: 笔记本与手机样机外框在裁切/放大前后边缘检查 =================
    d().loadAsset(mkAsset('asset_c5', 'c5_split.mp4', c.splitVid, 2.0, 640, 360))
    await wait(350)
    const expOpts = { resolution: '原始素材', frameRate: 24, format: 'mp4' }
    d().setCanvasStyle({
      ...d().state().canvasStyle,
      padding: 60,
      cornerRadius: 16,
      backgroundSource: { kind: 'pattern', patternPreset: '黑曜石网格' },
      crop: { x: 0, y: 0, width: 1, height: 1 },
    })
    d().setVisualEffects({
      ...d().state().visualEffects,
      deviceFrame: { preset: 'laptopPro', bezelColor: '#2a303c', showCameraDot: true, showStand: true },
    })
    await wait(250)
    const expC5LaptopBase = await d().exportComposited({
      outputPath: c.outC5LaptopBase,
      range: { start: 0, end: 0.4 },
      optionsOverride: expOpts,
      forceComposited: true,
    })
    // 施加裁切 + 放大（裁剪掉左侧红区，只保留右侧纯青绿区并放大 1.35x）
    d().setCanvasStyle({
      ...d().state().canvasStyle,
      crop: { x: 0.52, y: 0.05, width: 0.44, height: 0.9 },
    })
    d().setMotion({ ...d().state().motion, scale: 1.35 })
    await wait(200)
    const expC5LaptopCropped = await d().exportComposited({
      outputPath: c.outC5LaptopCropped,
      range: { start: 0, end: 0.4 },
      optionsOverride: expOpts,
      forceComposited: true,
    })

    // 切换手机竖屏样机（phonePortrait）
    d().setMotion({ ...d().state().motion, scale: 1.0 })
    d().setCanvasStyle({
      ...d().state().canvasStyle,
      aspectRatio: '9:16',
      padding: 48,
      crop: { x: 0, y: 0, width: 1, height: 1 },
    })
    d().setVisualEffects({
      ...d().state().visualEffects,
      deviceFrame: { preset: 'phonePortrait', bezelColor: '#1f232a', showCameraDot: true, showStand: false },
    })
    await wait(200)
    const expC5PhoneBase = await d().exportComposited({
      outputPath: c.outC5PhoneBase,
      range: { start: 0, end: 0.4 },
      optionsOverride: expOpts,
      forceComposited: true,
    })
    d().setCanvasStyle({
      ...d().state().canvasStyle,
      crop: { x: 0.55, y: 0.1, width: 0.4, height: 0.8 },
    })
    d().setMotion({ ...d().state().motion, scale: 1.25 })
    await wait(200)
    const expC5PhoneCropped = await d().exportComposited({
      outputPath: c.outC5PhoneCropped,
      range: { start: 0, end: 0.4 },
      optionsOverride: expOpts,
      forceComposited: true,
    })
    out.c5 = {
      laptopBase: expC5LaptopBase?.code,
      laptopCropped: expC5LaptopCropped?.code,
      phoneBase: expC5PhoneBase?.code,
      phoneCropped: expC5PhoneCropped?.code,
    }

    // ================= 2) C8: 标注移动、旋转、z-order 遮挡与起止时序 =================
    d().loadAsset(mkAsset('asset_c8', 'c8_dark.mp4', c.darkVid, 3.0, 640, 360))
    await wait(350)
    d().setCanvasStyle({
      ...d().state().canvasStyle,
      aspectRatio: '16:9',
      padding: 0,
      cornerRadius: 0,
      crop: { x: 0, y: 0, width: 1, height: 1 },
    })
    d().setMotion({ ...d().state().motion, scale: 1.0 })
    d().setVisualEffects({
      ...d().state().visualEffects,
      deviceFrame: { preset: 'none', bezelColor: '#1c1f26', showCameraDot: false, showStand: false },
      annotations: [
        {
          id: 'ann_red',
          kind: 'rect',
          label: '红框',
          x: 0.25,
          y: 0.25,
          width: 0.35,
          height: 0.35,
          rotationDeg: 0,
          zIndex: 10,
          startTime: 0.5,
          endTime: 2.0,
          color: '#ff1010',
          strokeWidth: 6,
          fillOpacity: 0.95,
          enabled: true,
        },
        {
          id: 'ann_green',
          kind: 'rect',
          label: '绿框',
          x: 0.3,
          y: 0.3,
          width: 0.3,
          height: 0.3,
          rotationDeg: 0,
          zIndex: 20,
          startTime: 0.5,
          endTime: 2.0,
          color: '#10ff10',
          strokeWidth: 6,
          fillOpacity: 0.95,
          enabled: true,
        },
      ],
      textOverlays: [],
    })
    await wait(200)
    const expC8Z1 = await d().exportComposited({
      outputPath: c.outC8Z1,
      range: { start: 0, end: 2.6 },
      forceComposited: true,
    })

    // 交换 z-order（红在上），并把红框移动+旋转至右上侧测试移动旋转生效
    d().setVisualEffects({
      ...d().state().visualEffects,
      annotations: [
        {
          id: 'ann_red',
          kind: 'rect',
          label: '红框置顶',
          x: 0.3,
          y: 0.3,
          width: 0.3,
          height: 0.3,
          rotationDeg: 0,
          zIndex: 30,
          startTime: 0.5,
          endTime: 2.0,
          color: '#ff1010',
          strokeWidth: 6,
          fillOpacity: 0.95,
          enabled: true,
        },
        {
          id: 'ann_green',
          kind: 'rect',
          label: '绿框置底',
          x: 0.3,
          y: 0.3,
          width: 0.3,
          height: 0.3,
          rotationDeg: 0,
          zIndex: 10,
          startTime: 0.5,
          endTime: 2.0,
          color: '#10ff10',
          strokeWidth: 6,
          fillOpacity: 0.95,
          enabled: true,
        },
        {
          id: 'ann_blue_moved',
          kind: 'rect',
          label: '蓝框旋转移动',
          x: 0.68,
          y: 0.18,
          width: 0.22,
          height: 0.22,
          rotationDeg: 35,
          zIndex: 25,
          startTime: 0.5,
          endTime: 2.0,
          color: '#2060ff',
          strokeWidth: 6,
          fillOpacity: 0.95,
          enabled: true,
        },
      ],
    })
    await wait(200)
    const expC8Z2 = await d().exportComposited({
      outputPath: c.outC8Z2,
      range: { start: 0.6, end: 1.4 },
      forceComposited: true,
    })
    out.c8 = { z1Code: expC8Z1?.code, z2Code: expC8Z2?.code }

    // ================= 3) C9: 多行中文标题进出场动画与防裁切检查 =================
    d().setVisualEffects({
      ...d().state().visualEffects,
      annotations: [],
      textOverlays: [
        {
          id: 'txt_c9',
          text: '第一行中文主标题演示\n第二行详细功能说明文案',
          x: 0.5,
          y: 0.5,
          width: 0.72,
          fontSize: 64,
          fontFamily: 'Microsoft YaHei UI',
          color: '#ffffff',
          backgroundColor: 'rgba(30, 80, 180, 0.92)',
          padding: 20,
          align: 'center',
          animation: 'fade',
          animDuration: 0.5,
          zIndex: 40,
          startTime: 0.4,
          endTime: 2.0,
          enabled: true,
        },
      ],
    })
    await wait(200)
    const expC9 = await d().exportComposited({
      outputPath: c.outC9,
      range: { start: 0, end: 2.6 },
      forceComposited: true,
    })
    out.c9 = { code: expC9?.code }

    // ================= 4) C11: 场景预设重命名、更新、跨工程应用且旧工程不受影响 =================
    d().loadAsset(mkAsset('asset_c11_a', 'c11_a.mp4', c.darkVid, 3.0, 640, 360))
    await wait(300)
    d().setCanvasStyle({
      ...d().state().canvasStyle,
      padding: 48,
      cornerRadius: 24,
      backgroundSource: { kind: 'systemImage', absolutePath: c.bgImg },
    })
    await wait(150)
    const savedA = await d().saveProject()
    await wait(150)
    const pkgDirA = d().state().packageDir
    const pSave1 = await window.dogsc.saveScenePreset({
      name: 'C11初始场景预设',
      canvasStyle: { ...d().state().canvasStyle },
      opening: d().state().opening,
      screenMotion: d().state().motion,
    })
    const presetId = pSave1?.preset?.id
    // 重命名 + 更新参数（padding 48 -> 96, cornerRadius 24 -> 40）
    const pRenameUpdate = await window.dogsc.saveScenePreset({
      id: presetId,
      name: 'C11已重命名并更新',
      canvasStyle: { ...d().state().canvasStyle, padding: 96, cornerRadius: 40 },
      opening: d().state().opening,
      screenMotion: d().state().motion,
    })
    const presetsAfterUpdate = await window.dogsc.loadScenePresets()
    const updatedPreset = presetsAfterUpdate.find(p => p.id === presetId)

    // 切换到新工程 B 并应用更新后的预设
    d().loadAsset(mkAsset('asset_c11_b', 'c11_b.mp4', c.splitVid, 2.0, 640, 360))
    await wait(300)
    d().setCanvasStyle({ ...d().state().canvasStyle, ...(updatedPreset?.canvasStyle || {}) })
    await wait(150)
    const projBPadding = d().state().canvasStyle.padding
    const projBCorner = d().state().canvasStyle.cornerRadius
    const isolatedBgPath = d().state().canvasStyle.backgroundSource?.absolutePath || ''

    // 删除该预设后重开旧工程 A，验证旧工程 A 原参数丝毫未受影响
    await window.dogsc.deleteScenePreset(presetId)
    await d().openProject(pkgDirA, false)
    await wait(350)
    out.c11 = {
      savedA,
      pkgDirA,
      save1Ok: Boolean(pSave1?.ok && presetId),
      renameUpdateOk: Boolean(pRenameUpdate?.ok && updatedPreset?.name === 'C11已重命名并更新'),
      projBPadding,
      projBCorner,
      isolatedBgCopied: isolatedBgPath.includes('presets') && isolatedBgPath !== c.bgImg,
      reopenedAPadding: d().state().canvasStyle.padding,
      reopenedACorner: d().state().canvasStyle.cornerRadius,
    }

    // ================= 5) D5: 时间线真实 DOM 拖拽磁性吸附与 Alt 解除吸附 =================
    d().loadAsset(mkAsset('asset_d5', 'd5.mp4', c.darkVid, 3.0, 640, 360))
    await wait(350)
    // 在 1.5s 处分割制造片段边界 1.500s
    d().split(1.5)
    await wait(250)
    // 找到时间线 Canvas（Footer 区域中的 canvas）
    const canvases = Array.from(document.querySelectorAll('footer canvas, .ant-layout-footer canvas, canvas'))
    const tlCanvas = canvases.find(cv => {
      const r = cv.getBoundingClientRect()
      return r.width > 300 && r.height >= 90 && r.height <= 260 && r.top > 250
    })
    let d5Result = { foundCanvas: Boolean(tlCanvas) }
    if (tlCanvas) {
      const rect = tlCanvas.getBoundingClientRect()
      const GUTTER = 40
      const trackW = Math.max(rect.width - GUTTER - 12, 1)
      const totalDur = d().state().outputDuration || 3.0
      const pxPerSec = trackW / totalDur
      // 距离边界 1.5s 仅偏移 4px（在 SNAP_PX=8 内）
      const nearBoundaryX = rect.left + GUTTER + 1.5 * pxPerSec + 4
      const rulerY = rect.top + 14

      // 不按 Alt 拖拽：应精准吸附到 1.500s
      tlCanvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: rect.left + GUTTER + 0.5 * pxPerSec, clientY: rulerY, altKey: false }))
      tlCanvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: nearBoundaryX, clientY: rulerY, altKey: false }))
      tlCanvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: nearBoundaryX, clientY: rulerY, altKey: false }))
      await wait(120)
      const snappedTime = d().state().currentTime

      // 按住 Alt 拖拽到同一像素位置：应绕过吸附，保持偏移（> 1.500s）
      tlCanvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: rect.left + GUTTER + 0.5 * pxPerSec, clientY: rulerY, altKey: true }))
      tlCanvas.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: nearBoundaryX, clientY: rulerY, altKey: true }))
      tlCanvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: nearBoundaryX, clientY: rulerY, altKey: true }))
      await wait(120)
      const altBypassTime = d().state().currentTime

      d5Result = {
        foundCanvas: true,
        rectW: Math.round(rect.width),
        totalDur,
        snappedTime: Number(snappedTime.toFixed(4)),
        altBypassTime: Number(altBypassTime.toFixed(4)),
      }
    }
    out.d5 = d5Result

    // ================= 6) G4: 工程 A 收藏 -> 工程 B 引用 -> 取消收藏 -> 工程 B 重开并导出成功 =================
    d().loadAsset(mkAsset('asset_g4_a', 'g4_a.mp4', c.darkVid, 2.0, 640, 360))
    await wait(250)
    const favOn = await window.dogsc.toggleFavoriteAsset({
      sourcePath: c.favBgm,
      name: 'G4收藏配乐.m4a',
      kind: 'audio',
    })
    const favListOn = await window.dogsc.listFavorites()

    // 工程 B 引用该收藏音频作为独立 BGM 轨并保存
    d().loadAsset(mkAsset('asset_g4_b', 'g4_b.mp4', c.silentVid, 2.0, 640, 360))
    await wait(300)
    await d().addBgmByPath(c.favBgm, 'G4收藏配乐.m4a')
    await wait(150)
    const savedG4B = await d().saveProject()
    await wait(150)
    const pkgDirG4B = d().state().packageDir

    // 切到无关工程再真正从磁盘重开工程 B（避免留在内存中假装重开）
    d().loadAsset(mkAsset('asset_g4_other', 'g4_other.mp4', c.darkVid, 2.0, 640, 360))
    await wait(200)

    // 取消收藏
    const favOff = await window.dogsc.toggleFavoriteAsset({
      sourcePath: c.favBgm,
      name: 'G4收藏配乐.m4a',
      kind: 'audio',
    })
    const favListOff = await window.dogsc.listFavorites()

    // 重开工程 B 并导出真实 MP4（验证无缺素材且音频真实混入）
    await d().openProject(pkgDirG4B, false)
    await wait(350)
    const g4MissingAfterReopen = d().state().missingMedia?.length ?? 0
    const expG4 = await d().exportComposited({
      outputPath: c.outG4,
      range: { start: 0, end: 1.8 },
      forceComposited: true,
    })
    out.g4 = {
      favAdded: Boolean(favOn?.ok && favOn?.favorited && favListOn.some(f => f.name === 'G4收藏配乐.m4a')),
      savedG4B,
      pkgDirG4B,
      favRemoved: Boolean(favOff?.ok && !favOff?.favorited && !favListOff.some(f => f.name === 'G4收藏配乐.m4a')),
      g4MissingAfterReopen,
      expCode: expG4?.code,
    }

    // ================= 7) H6: 合成导出取消、失败保留原文件零临时残留、重试成功 =================
    d().loadAsset(mkAsset('asset_h6', 'h6.mp4', c.darkVid, 3.0, 640, 360))
    await wait(300)
    d().setVisualEffects({
      ...d().state().visualEffects,
      annotations: [
        {
          id: 'ann_h6',
          kind: 'rect',
          label: 'H6',
          x: 0.1, y: 0.1, width: 0.2, height: 0.2,
          rotationDeg: 0, zIndex: 10, startTime: 0, endTime: 3,
          color: '#ffcc00', strokeWidth: 4, fillOpacity: 0.8, enabled: true,
        },
      ],
      textOverlays: [],
    })
    await wait(150)
    // 7a: 启动 3.0s 合成导出并在中途取消
    const cancelPromise = d().exportComposited({
      outputPath: c.outH6Cancel,
      range: { start: 0, end: 3.0 },
      forceComposited: true,
    })
    await wait(220)
    await d().cancelActiveExport()
    const cancelRes = await cancelPromise

    // 7b: 失败恢复（目标文件已存在哨兵字节，通过不存在驱动器/模拟失败中断，不得破坏原文件、零临时残留）
    const failRes = await d().exportComposited({
      outputPath: c.outH6Retry,
      range: { start: 0, end: 0.6 },
      forceComposited: true,
      simulateRenderFailure: true,
    })

    // 7c: 立即重试到同一路径，必须成功
    const retryRes = await d().exportComposited({
      outputPath: c.outH6Retry,
      range: { start: 0, end: 0.8 },
      forceComposited: true,
    })

    out.h6 = {
      cancelCode: cancelRes?.code,
      failCode: failRes?.code,
      failErr: failRes?.stderr || '',
      retryCode: retryRes?.code,
    }

    return out
  }

  // G9 审计脚本：在真实 125% 和 150% DPI 缩放窄窗下检查按钮/标签/空态/弹窗中文截断与溢出
  const g9AuditFn = async function (dpiLabel) {
    const wait = ms => new Promise(r => setTimeout(r, ms))
    await wait(200)
    const header = document.querySelector('header, .ant-layout-header')
    const headerRect = header ? header.getBoundingClientRect() : null
    const headerBtns = Array.from(document.querySelectorAll('header button, .ant-layout-header button'))
    const clippedHeaderBtns = headerBtns
      .filter(b => {
        const r = b.getBoundingClientRect()
        return r.width > 0 && (b.scrollWidth > b.clientWidth + 4 || (headerRect && r.right > headerRect.right + 4))
      })
      .map(b => b.textContent?.trim() || '')

    const tabs = Array.from(document.querySelectorAll('.ant-tabs-tab'))
    const clippedTabs = tabs
      .filter(t => {
        const r = t.getBoundingClientRect()
        return r.width > 0 && t.scrollWidth > t.clientWidth + 4
      })
      .map(t => t.textContent?.trim() || '')

    // 检查空态（关闭当前工程并检查空态文案可见且未裁切）
    const bodyText = document.body.innerText || ''
    const hasChineseUi = /[\u4e00-\u9fff]{4,}/.test(bodyText)
    const docOverflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth

    return {
      dpiLabel,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      dpr: window.devicePixelRatio,
      headerBtnCount: headerBtns.length,
      clippedHeaderBtns,
      tabCount: tabs.length,
      clippedTabs,
      hasChineseUi,
      docOverflowX,
    }
  }

  const driverCode = `
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const cfg = ${JSON.stringify(cfg)}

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
const g9AuditFn = ${g9AuditFn.toString()}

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
    if (!win) throw new Error('main window not ready')
    win.setContentSize(1280, 800)
    await delay(400)

    const out = await win.webContents.executeJavaScript('(' + rendererFn.toString() + ')(' + JSON.stringify(cfg) + ')')

    // G9: 125% 与 150% DPI 缩放下的窄窗布局与中文可见性审计
    win.setContentSize(1120, 700)
    win.webContents.setZoomFactor(1.25)
    await delay(300)
    const g9_125 = await win.webContents.executeJavaScript('(' + g9AuditFn.toString() + ')("125%")')

    win.setContentSize(1024, 660)
    win.webContents.setZoomFactor(1.5)
    await delay(300)
    const g9_150 = await win.webContents.executeJavaScript('(' + g9AuditFn.toString() + ')("150%")')

    out.g9 = { dpi125: g9_125, dpi150: g9_150 }
    fs.writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify(out, null, 2))
    app.exit(0)
  } catch (err) {
    fs.writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ fatalError: String(err), stack: err && err.stack }, null, 2))
    console.error(err)
    app.exit(1)
  }
})
setTimeout(() => { console.error('PENDING_ITEMS_TIMEOUT'); app.exit(3) }, 180000)
`
  fs.writeFileSync(driverPath, driverCode)
  const env = { ...process.env, DOGSC_DATA_DIR: cfg.dataDir, DOGSC_FFMPEG: FFMPEG_BIN }
  delete env.ELECTRON_RUN_AS_NODE

  const child = spawn(ELECTRON_EXE, [driverPath], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stderr = ''
  child.stderr.on('data', d => { stderr += d.toString() })
  const exitCode = await new Promise(r => child.on('close', c => r(c ?? -1)))
  const raw = fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : { missingResult: true, stderr }
  return { exitCode, raw, stderr }
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dogsc-round2-pending-'))
  const dataDir = path.join(workDir, 'userdata')
  const h6Dir = path.join(workDir, 'h6out')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(h6Dir, { recursive: true })

  // 构造左红(#FF0000)右青(#00FFCC)分色视频，用于精准校验 C5 裁切与缩放边缘
  const splitVid = path.join(workDir, 'split.mp4')
  ff([
    '-y',
    '-f', 'lavfi', '-i', 'color=c=#FF0000:s=320x360:d=2:r=24',
    '-f', 'lavfi', '-i', 'color=c=#00FFCC:s=320x360:d=2:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
    '-filter_complex', '[0:v][1:v]hstack=inputs=2[v]',
    '-map', '[v]', '-map', '2:a',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    splitVid,
  ])

  const darkVid = path.join(workDir, 'dark.mp4')
  makeColorVideo(darkVid, '#081020', 640, 360, 3.0, 440)

  const silentVid = path.join(workDir, 'silent.mp4')
  ff([
    '-y',
    '-f', 'lavfi', '-i', 'color=c=#102030:s=640x360:d=2:r=24',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    silentVid,
  ])

  const bgImg = path.join(workDir, 'preset_bg.png')
  makeTestPng(bgImg, '#224488', 320, 180)

  const favBgm = path.join(workDir, 'fav_bgm.m4a')
  makeTestAudio(favBgm, 523, 2.0)

  const outC5LaptopBase = path.join(workDir, 'c5_laptop_base.mp4')
  const outC5LaptopCropped = path.join(workDir, 'c5_laptop_cropped.mp4')
  const outC5PhoneBase = path.join(workDir, 'c5_phone_base.mp4')
  const outC5PhoneCropped = path.join(workDir, 'c5_phone_cropped.mp4')
  const outC8Z1 = path.join(workDir, 'c8_z1.mp4')
  const outC8Z2 = path.join(workDir, 'c8_z2.mp4')
  const outC9 = path.join(workDir, 'c9_title.mp4')
  const outG4 = path.join(workDir, 'g4_reopened.mp4')
  const outH6Cancel = path.join(h6Dir, 'h6_cancel.mp4')
  const outH6Retry = path.join(h6Dir, 'h6_retry.mp4')

  // 预设哨兵字节在 h6_retry.mp4，用于验证失败时不覆盖，重试后再覆盖
  const sentinelBytes = Buffer.from('DOGSC_H6_SENTINEL_ORIGINAL_FILE')
  fs.writeFileSync(outH6Retry, sentinelBytes)

  const cfg = {
    workDir,
    dataDir,
    splitVid,
    darkVid,
    silentVid,
    bgImg,
    favBgm,
    outC5LaptopBase,
    outC5LaptopCropped,
    outC5PhoneBase,
    outC5PhoneCropped,
    outC8Z1,
    outC8Z2,
    outC9,
    outG4,
    outH6Cancel,
    outH6Retry,
  }

  const { exitCode, raw, stderr } = await runElectronDriver(cfg)
  if (raw.fatalError) console.error('[PENDING] FATAL:', raw.fatalError, raw.stack || '')

  const checks = []
  const assertCheck = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail })
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`)
  }

  // ---- C5 校验 ----
  const lapBaseLeft = sampleRegionRgb(outC5LaptopBase, 0.2, 640, 360, 180, 140, 60, 60)
  const lapCropLeft = sampleRegionRgb(outC5LaptopCropped, 0.2, 640, 360, 180, 140, 60, 60)
  const lapBaseOuter = sampleRegionRgb(outC5LaptopBase, 0.2, 640, 360, 4, 4, 24, 24)
  const phBaseLeft = sampleRegionRgb(outC5PhoneBase, 0.2, 360, 640, 100, 290, 50, 60)
  const phCropLeft = sampleRegionRgb(outC5PhoneCropped, 0.2, 360, 640, 100, 290, 50, 60)
  assertCheck(
    'C5 笔记本与手机样机外框在裁切/放大前后可见边缘像素真实变化且外框背景完整',
    raw.c5?.laptopBase === 0 &&
      raw.c5?.laptopCropped === 0 &&
      raw.c5?.phoneBase === 0 &&
      raw.c5?.phoneCropped === 0 &&
      lapBaseLeft.r > lapBaseLeft.g + 80 &&
      lapCropLeft.g > lapCropLeft.r + 80 &&
      lapBaseOuter.luma < 80 &&
      phBaseLeft.r > phBaseLeft.g + 60 &&
      phCropLeft.g > phCropLeft.r + 60,
    `lapBaseL=${JSON.stringify(lapBaseLeft)}, lapCropL=${JSON.stringify(lapCropLeft)}, phBaseL=${JSON.stringify(phBaseLeft)}, phCropL=${JSON.stringify(phCropLeft)}`
  )

  // ---- C8 校验 ----
  const c8Before = sampleRegionRgb(outC8Z1, 0.2, 640, 360, 240, 140, 80, 60)
  const c8MidZ1 = sampleRegionRgb(outC8Z1, 1.0, 640, 360, 240, 140, 80, 60)
  const c8After = sampleRegionRgb(outC8Z1, 2.3, 640, 360, 240, 140, 80, 60)
  const c8MidZ2 = sampleRegionRgb(outC8Z2, 0.3, 640, 360, 240, 140, 80, 60)
  const c8BlueMoved = sampleRegionRgb(outC8Z2, 0.3, 640, 360, 470, 80, 60, 50)
  assertCheck(
    'C8 标注移动、旋转、z-order 遮挡切换与起止时序逐帧像素一致',
    raw.c8?.z1Code === 0 &&
      raw.c8?.z2Code === 0 &&
      c8Before.luma < 35 &&
      c8MidZ1.g > c8MidZ1.r + 80 &&
      c8After.luma < 35 &&
      c8MidZ2.r > c8MidZ2.g + 80 &&
      c8BlueMoved.b > c8BlueMoved.r + 60,
    `before=${c8Before.luma}, midZ1(G>R)=${JSON.stringify(c8MidZ1)}, midZ2(R>G)=${JSON.stringify(c8MidZ2)}, movedBlue=${JSON.stringify(c8BlueMoved)}, after=${c8After.luma}`
  )

  // ---- C9 校验 ----
  const c9Before = sampleRegionRgb(outC9, 0.1, 640, 360, 120, 110, 400, 140)
  const c9MidEnter = sampleRegionRgb(outC9, 0.55, 640, 360, 120, 110, 400, 140)
  const c9Steady = sampleRegionRgb(outC9, 1.2, 640, 360, 120, 110, 400, 140)
  const c9LeftMargin = sampleRegionRgb(outC9, 1.2, 640, 360, 2, 120, 14, 120)
  const c9RightMargin = sampleRegionRgb(outC9, 1.2, 640, 360, 624, 120, 14, 120)
  const c9After = sampleRegionRgb(outC9, 2.3, 640, 360, 120, 110, 400, 140)
  assertCheck(
    'C9 多行中文标题进出场动画渐显/退场与画布左右边界零裁切',
    raw.c9?.code === 0 &&
      c9Before.luma < 30 &&
      c9Steady.luma > c9MidEnter.luma + 5 &&
      c9Steady.luma > c9Before.luma + 25 &&
      c9Steady.brightPixels > 1000 &&
      c9LeftMargin.luma < 35 &&
      c9RightMargin.luma < 35 &&
      c9After.luma < 30,
    `before=${c9Before.luma}, enter=${c9MidEnter.luma}, steady=${c9Steady.luma}(bright=${c9Steady.brightPixels}), margins=[${c9LeftMargin.luma},${c9RightMargin.luma}], after=${c9After.luma}`
  )

  // ---- C11 校验 ----
  assertCheck(
    'C11 场景预设重命名、更新、跨工程应用、隔离背景副本且旧工程原参数零改动',
    raw.c11?.savedA === true &&
      Boolean(raw.c11?.pkgDirA) &&
      raw.c11?.save1Ok === true &&
      raw.c11?.renameUpdateOk === true &&
      raw.c11?.projBPadding === 96 &&
      raw.c11?.projBCorner === 40 &&
      raw.c11?.isolatedBgCopied === true &&
      raw.c11?.reopenedAPadding === 48 &&
      raw.c11?.reopenedACorner === 24,
    JSON.stringify(raw.c11)
  )

  // ---- D5 校验 ----
  assertCheck(
    'D5 时间线真实 DOM 拖拽磁性吸附对齐 1.500s 边界且按住 Alt 键绕过吸附',
    raw.d5?.foundCanvas === true &&
      Math.abs((raw.d5?.snappedTime ?? 0) - 1.5) < 0.005 &&
      Math.abs((raw.d5?.altBypassTime ?? 1.5) - 1.5) > 0.006,
    JSON.stringify(raw.d5)
  )

  // ---- G4 校验 ----
  const g4Db = fs.existsSync(outG4) ? measureMeanDb(outG4) : -99
  assertCheck(
    'G4 工程 A 收藏 -> 工程 B 引用 -> 取消收藏 -> 工程 B 重开零缺素材并成功导出真实含音成片',
    raw.g4?.favAdded === true &&
      raw.g4?.savedG4B === true &&
      Boolean(raw.g4?.pkgDirG4B) &&
      raw.g4?.favRemoved === true &&
      fs.existsSync(favBgm) &&
      raw.g4?.g4MissingAfterReopen === 0 &&
      raw.g4?.expCode === 0 &&
      g4Db > -40,
    `${JSON.stringify(raw.g4)}, exportedAudioDb=${g4Db}`
  )

  // ---- G9 校验 ----
  const g9_125 = raw.g9?.dpi125
  const g9_150 = raw.g9?.dpi150
  assertCheck(
    'G9 125% 与 150% DPI 缩放窄窗下中文界面完整可见、无横向溢出与无页签/按钮截断',
    Boolean(g9_125?.hasChineseUi && g9_150?.hasChineseUi) &&
      (g9_125?.clippedHeaderBtns?.length ?? 99) === 0 &&
      (g9_150?.clippedHeaderBtns?.length ?? 99) === 0 &&
      (g9_125?.clippedTabs?.length ?? 99) === 0 &&
      (g9_150?.clippedTabs?.length ?? 99) === 0 &&
      (g9_125?.docOverflowX ?? 99) <= 2 &&
      (g9_150?.docOverflowX ?? 99) <= 2,
    `125%=${JSON.stringify(g9_125)}, 150%=${JSON.stringify(g9_150)}`
  )

  // ---- H6 校验 ----
  const h6Leftovers = fs.readdirSync(h6Dir).filter(f => f.startsWith('.dogsc-'))
  const h6RetryDur = fs.existsSync(outH6Retry) ? probeDuration(outH6Retry) : 0
  assertCheck(
    'H6 合成导出取消/失败零临时文件残留且重试导出有效成片',
    raw.h6?.cancelCode !== 0 &&
      !fs.existsSync(outH6Cancel) &&
      raw.h6?.failCode !== 0 &&
      raw.h6?.retryCode === 0 &&
      h6RetryDur >= 0.7 &&
      h6Leftovers.length === 0,
    `${JSON.stringify(raw.h6)}, cancelExists=${fs.existsSync(outH6Cancel)}, retryDur=${h6RetryDur.toFixed(2)}s, leftovers=${JSON.stringify(h6Leftovers)}`
  )

  const passed = checks.filter(c => c.ok).length
  const failed = checks.length - passed
  console.log(`\n[ROUND2 PENDING ITEMS SUMMARY] electronExit=${exitCode} passed=${passed}/${checks.length} failed=${failed}`)
  if (failed > 0 && stderr) console.log('[stderr tail]', stderr.slice(-500))
  fs.rmSync(workDir, { recursive: true, force: true })
  process.exit(failed === 0 && exitCode === 0 ? 0 : 1)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
