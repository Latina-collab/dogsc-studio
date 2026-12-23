/**
 * verify-model — ProjectModel 批次（CanvasCustomAspectRatio / ProjectModel /
 * ScreenFrameDefaults / ExportSettings / MotionStyle 扩展）数值断言。
 *
 * 用 esbuild 打包后以 ESM 导入运行，避免 Node 直接解析 TS。
 */
import { build } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const outDir = mkdtempSync(join(tmpdir(), 'dogsc-model-'))
await build({
  entryPoints: ['scripts/verify-model-entry.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: join(outDir, 'bundle.mjs'),
})
const m = await import(pathToFileURL(join(outDir, 'bundle.mjs')).href)

let passed = 0
let failed = 0
function check(name, actual, expected, tol = 1e-9) {
  const ok =
    typeof expected === 'number' && typeof actual === 'number'
      ? Math.abs(actual - expected) <= tol
      : actual === expected
  if (ok) {
    passed++
  } else {
    failed++
    console.error(`FAIL ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
}
function checkThrows(name, fn) {
  try {
    fn()
    failed++
    console.error(`FAIL ${name}: expected throw`)
  } catch {
    passed++
  }
}

const {
  // schema
  ProjectSchema, PROJECT_SCHEMA_CURRENT_VERSION,
  // canvas
  makeCanvasStyle, decodeCanvasStyle, encodeCanvasStyle, decodeScreenFrameStyle,
  canvasPixelDimensions, clampedCrop, cropFromEdges, cropRight, cropBottom,
  // opening
  makeOpeningSequence, maximumOpeningStagger, participatingOpeningElements,
  // background
  decodeDynamicBackgroundPreset, dynamicBackgroundDisplayName, decodeBackgroundSource,
  backgroundSourceUsesWallpaperMedia, BACKGROUND_SOURCE_SAFE_FALLBACK,
  // cursor
  makeCursorStyle, decodeCursorStyle, encodeCursorStyle, cursorAppearance,
  cursorClickEffectDuration, cursorShowsClickEffect, setCursorShowsClickEffect,
  decodeCameraShape,
  // audio/camera
  makeAudioStyle, decodeAudioStyle, makeCameraStyle, decodeCameraStyle,
  // aspect / frame defaults / export
  customAspectRatioValue, resolvedFixedAspectRatio, applyScreenFrameStyle,
  screenFrameDefaults, makeExportSettings, decodeExportSettings,
} = m
const {
  // ---- 批次 2 ----
  ScreenMotionTrack, makeAnchorViewport, mixAngle,
  makeMediaSyncAnchor, makeProjectMediaReference, decodeProjectMediaReference,
  makeProjectMediaManifest, decodeProjectMediaManifest,
  decodeRecorderProject, encodeRecorderProject, makeRecorderProject,
  MediaTimelinePlacement, MediaSyncAnchorCurve, anchor,
  makeTransitionTiming, makeProjectTimeline, makeClip, makeMotionStyle,
} = m

// ---- ProjectSchema
ProjectSchema.validateForDecoding(23)
ProjectSchema.validateForDecoding(27)
ProjectSchema.validateForEncoding(23)
checkThrows('schema.tooOld', () => ProjectSchema.validateForDecoding(22))
checkThrows('schema.tooNew', () => ProjectSchema.validateForDecoding(28))
check('schema.current', PROJECT_SCHEMA_CURRENT_VERSION, 27)

// ---- ScreenFrameStyle decode
check('sfs.retiredPaper', decodeScreenFrameStyle('paperWhite'), 'none')
check('sfs.retiredGraphite', decodeScreenFrameStyle('graphite'), 'none')
check('sfs.cyberNeon', decodeScreenFrameStyle('cyberNeon'), 'windowDark')
check('sfs.frostedGlass', decodeScreenFrameStyle('frostedGlass'), 'windowLight')
check('sfs.devicePhonePortrait', decodeScreenFrameStyle('devicePhonePortrait'), 'devicePhonePortrait')
checkThrows('sfs.unknown', () => decodeScreenFrameStyle('nope'))

// ---- OpeningSequence
const seq = makeOpeningSequence({ duration: 5, stagger: 3, includedElements: ['屏幕', '屏幕', '摄像头'] })
check('open.durClamp', seq.duration, 5)
check('open.staggerClampInit', seq.stagger, 1.2)
check('open.dedupe', seq.includedElements.length, 2)
check('open.orderAppendMissing', seq.elementOrder.join(','), '屏幕,摄像头,贴图')
check('open.maxStagger', maximumOpeningStagger(seq, 3), Math.min(1.2, (5 - 0.18) / 2))
const tiny = makeOpeningSequence({ duration: 0.2 })
check('open.minDur', tiny.duration, 0.4)
check('open.maxStaggerSingle', maximumOpeningStagger(tiny, 1), 1.2)
const part = participatingOpeningElements(
  makeOpeningSequence(),
  false,
  false
)
check('open.noCameraNoSticker', part.join(','), '屏幕')

// ---- backgrounds
check('dyn.legacyCross', decodeDynamicBackgroundPreset('旋转十字星阵'), '赛博微流网格')
check('dyn.displayName', dynamicBackgroundDisplayName('赛博微流网格'), '流金缓移网格')
checkThrows('dyn.unknown', () => decodeDynamicBackgroundPreset('不存在'))
const bg = decodeBackgroundSource({ kind: 'projectImage', relativePath: 'media/a.png' })
check('bg.roundtrip', bg.relativePath, 'media/a.png')
check('bg.wallpaper', backgroundSourceUsesWallpaperMedia(bg), true)
check('bg.fallbackKind', BACKGROUND_SOURCE_SAFE_FALLBACK.patternPreset, '黑曜石网格')
checkThrows('bg.badKind', () => decodeBackgroundSource({ kind: 'nope' }))

// ---- camera shape
check('shape.legacyRound', decodeCameraShape('圆角矩形'), '横向')
check('shape.legacyCont', decodeCameraShape('连续圆角'), '方形')
check('shape.unknown', decodeCameraShape('nope'), '方形')

// ---- cursor
const cs = makeCursorStyle({ size: 99, idleDelay: 0.01, clickOpacity: 5, clickScale: 0, motionTiltStrength: 1, assetID: '' })
check('cur.size', cs.size, 6)
check('cur.idle', cs.idleDelay, 0.2)
check('cur.opacity', cs.clickOpacity, 1.0)
check('cur.scale', cs.clickScale, 0.4)
check('cur.tilt', cs.motionTiltStrength, 2)
check('cur.emptyAsset', cs.assetID, 'system.arrow')
check('cur.effectDur', cursorClickEffectDuration('pulse'), 0.38)
check('cur.shows', cursorShowsClickEffect(cs), true)
setCursorShowsClickEffect(cs, false)
check('cur.unset', cs.clickEffectStyle, 'none')
setCursorShowsClickEffect(cs, true)
check('cur.reset', cs.clickEffectStyle, 'ripple')
const legacy = decodeCursorStyle({ appearance: '指向手势', showsClickEffect: false, size: 2 })
check('cur.legacyAsset', legacy.assetID, 'system.pointing-hand')
check('cur.legacyEffect', legacy.clickEffectStyle, 'none')
check('cur.appearanceView', cursorAppearance(legacy), '指向手势')
const encoded = encodeCursorStyle(legacy)
check('cur.encodeOmitsTilt', 'motionTiltStrength' in encoded, false)
check('cur.encodeShows', encoded.showsClickEffect, false)
check('cur.encodeOmitsColor', 'clickColor' in encoded, false)

// ---- crop
check('crop.clampWidth', clampedCrop({ x: 0.5, y: 0.5, width: 1, height: 1 }).width, 0.5)
check('crop.right', cropRight({ x: 0.1, y: 0, width: 0.4, height: 1 }), 0.5)
const edge = cropFromEdges(0.1, 0.2, 0.05, 0.05)
check('crop.fromEdgesW', edge.width, 0.7)
check('crop.fromEdgesH', edge.height, 0.9)
check('crop.minSize', clampedCrop({ x: 0.99, y: 0.99, width: 0, height: 0 }, 0.02).width, 0.02, 1e-12)

// ---- canvas style decode/encode
const decodedStyle = decodeCanvasStyle({
  aspectRatio: '16:9', padding: 80, borderHex: '#112233', screenFrame: 'windowDark',
  crop: { x: 0, y: 0, width: 2, height: 1 }, patternScale: 99, screenFrameScale: 9,
})
check('style.border', decodedStyle.borderColor, '#112233')
check('style.frame', decodedStyle.screenFrame, 'windowDark')
check('style.cropClamped', decodedStyle.crop.width, 1)
check('style.patternClamped', decodedStyle.patternScale, 6.0)
check('style.frameScaleClamped', decodedStyle.screenFrameScale, 1.6)
check('style.defaults', decodeCanvasStyle({}).padding, 100)
const enc = encodeCanvasStyle(decodedStyle)
check('style.encKey', enc.borderHex, '#112233')
check('style.encOmitsNilRadius', 'screenFrameOuterCornerRadius' in enc, false)
const withRadius = decodeCanvasStyle({ screenFrameOuterCornerRadius: 999 })
check('style.radiusClamped', withRadius.screenFrameOuterCornerRadius, 160)

// ---- pixelDimensions
const adaptive = makeCanvasStyle({ aspectRatio: '适应' })
check('pix.adaptive169', canvasPixelDimensions(adaptive, '1080p', 16 / 9).width, 1920)
check('pix.adaptive169h', canvasPixelDimensions(adaptive, '1080p', 16 / 9).height, 1080)
const portrait = canvasPixelDimensions(adaptive, '1080p', 9 / 16)
check('pix.portraitW', portrait.width, 1080)
check('pix.portraitH', portrait.height, 1920)
const wide = canvasPixelDimensions(adaptive, '1080p', 5.0)
check('pix.ratioClamp', wide.width, 1920)
check('pix.ratioClampH', wide.height, 384)
const cinema = makeCanvasStyle({ aspectRatio: '2.39:1' })
const cine = canvasPixelDimensions(cinema, '1440p')
check('pix.cinemaW', cine.width, 2560)
check('pix.cinemaH', cine.height, Math.round(2560 / 2.39 / 2) * 2)
const sq = canvasPixelDimensions(makeCanvasStyle({ aspectRatio: '1:1' }), '4K')
check('pix.square', sq.width, 2160)
check('pix.landscape', canvasPixelDimensions(makeCanvasStyle({ aspectRatio: '16:9' }), '4K').width, 3840)
// source 模式 + 裁切 + 固定比例不放大裁切包络
const cropped = makeCanvasStyle({ aspectRatio: '16:9', crop: { x: 0, y: 0, width: 0.5, height: 0.5 } })
const srcDim = canvasPixelDimensions(cropped, '原始素材', null, { width: 1920, height: 1080 })
check('pix.srcW', srcDim.width, 960)
check('pix.srcH', srcDim.height, 540)
const croppedTall = makeCanvasStyle({ aspectRatio: '9:16', crop: { x: 0, y: 0, width: 0.5, height: 0.5 } })
const srcTall = canvasPixelDimensions(croppedTall, '原始素材', null, { width: 1920, height: 1080 })
check('pix.srcFitW', srcTall.width, 304)
check('pix.srcFitH', srcTall.height, 540)
check('pix.defaultSource', canvasPixelDimensions(makeCanvasStyle(), '原始素材').width, 1920)

// ---- custom aspect ratio
check('car.value', customAspectRatioValue({ width: 21, height: 9 }), 21 / 9)
check('car.invalid', customAspectRatioValue({ width: -1, height: 0 }), 16 / 9)
check('car.clamp', customAspectRatioValue({ width: 100, height: 1 }), 10)

// ---- resolvedFixedAspectRatio / applyScreenFrameStyle
const customStyle = makeCanvasStyle({ aspectRatio: '自定义', customAspectRatio: { width: 21, height: 9 } })
check('rfa.custom', resolvedFixedAspectRatio(customStyle), 21 / 9)
check('rfa.adaptive', resolvedFixedAspectRatio(makeCanvasStyle()), null)
check('rfa.cinema', resolvedFixedAspectRatio(makeCanvasStyle({ aspectRatio: '2.39:1' })), 2.39)
const canvas = makeCanvasStyle()
applyScreenFrameStyle(canvas, 'windowDark')
check('sfd.applyFrame', canvas.screenFrame, 'windowDark')
check('sfd.applyToolbar', canvas.screenFrameToolbarScale, 0.9)
check('sfd.applyOuter', canvas.screenFrameOuterCornerRadius, 18)
check('sfd.applyContent', canvas.cornerRadius, 0)
check('sfd.applyShadow', canvas.shadowStrength, 0.3)
check('sfd.tablet', screenFrameDefaults('deviceTablet').outerRadius, 48)

// ---- audio
const audio = makeAudioStyle({ systemVolume: 2 })
check('audio.vol', audio.systemVolume, 1)
const decAudio = decodeAudioStyle({})
check('audio.defaults', decAudio.microphoneVolume, 0.9)
check('audio.mute', decAudio.isSystemMuted, false)

// ---- camera style
const cam = makeCameraStyle()
check('cam.pos', cam.position.x, 0.96)
check('cam.scale', cam.scaleDuringZoom, 0.7)
check('cam.decodeHidden', decodeCameraStyle({}).isHidden, false)
check('cam.decodeMirror', decodeCameraStyle({ isMirrored: false }).isMirrored, false)

// ---- export settings
check('exp.h264', makeExportSettings().videoCodec, 'h264')
check('exp.hevc', decodeExportSettings({videoCodec: 'hevc'}).videoCodec, 'hevc')
check('exp.legacyQuality', decodeExportSettings({}).quality, 'high')
check('exp.max', decodeExportSettings({quality: 'maximum'}).quality, 'maximum')
check('exp.unsupported', decodeExportSettings({resolution: '8K'}).resolution, '原始素材')
check('exp.default', makeExportSettings().frameRate, 60)
check('exp.decode90', decodeExportSettings({ frameRate: 90, resolution: '1080p' }).frameRate, 90)
check('exp.decodeBad', decodeExportSettings({ frameRate: 77 }).frameRate, 60)
check('exp.decodeRes', decodeExportSettings({ resolution: '4K' }).resolution, '4K')

// ---- 批次 2：mixAngle / ScreenMotionTrack
check('mixAngle.shortWay', mixAngle(170, -170, 0.5), 180)
check('mixAngle.zero', mixAngle(30, 30, 0.7), 30)

const baseState = { position: { x: 0.5, y: 0.5 }, scale: 1, rotationX: 0, rotationY: 0, rotationZ: 0, perspective: 0.65 }
const targetState = { position: { x: 0.3, y: 0.5 }, scale: 2, rotationX: 0, rotationY: 0, rotationZ: 0, perspective: 0.65 }
const timingA = makeTransitionTiming({ startTime: 0, duration: 2, leadInDuration: 1, easing: '线性' })
const track1 = new ScreenMotionTrack([
  { id: 'c1', timing: timingA, target: targetState, groupID: null, focusEffect: null },
])
check('sm.midScale', track1.sampleAt(0.5, baseState).scale, 1.5)
check('sm.midPosX', track1.sampleAt(0.5, baseState).position.x, 0.4)
const held = track1.sampleAt(3, baseState)
check('sm.holdScale', held.scale, 2)
check('sm.holdPos', held.position.x, 0.3)
check('sm.before', track1.sampleAt(-1, baseState).scale, 1)
check('sm.activeBefore', track1.activeClipAt(-1), null)
check('sm.activeMid', track1.activeClipAt(0.5)?.id, 'c1')
check('sm.activeAfterHold', track1.activeClipAt(3)?.id, 'c1')

// 带回落：1s 回落窗口
const timingR = makeTransitionTiming({ startTime: 0, duration: 2, leadInDuration: 1, easing: '线性', returnDuration: 1 })
const trackR = new ScreenMotionTrack([
  { id: 'r1', timing: timingR, target: targetState, groupID: null, focusEffect: null },
])
check('sm.retMid', trackR.sampleAt(2.5, baseState).scale, 1.5)
check('sm.retDone', trackR.sampleAt(3.5, baseState).scale, 1)
check('sm.retActiveGone', trackR.activeClipAt(3.2), null)
check('sm.retStillActive', trackR.activeClipAt(2.5)?.id, 'r1')

// 相接关键帧：前段回落被休眠
const timingB = makeTransitionTiming({ startTime: 2, duration: 2, leadInDuration: 1, easing: '线性' })
const targetC = { ...targetState, scale: 3, position: { x: 0.7, y: 0.5 } }
const trackChain = new ScreenMotionTrack([
  { id: 'a', timing: timingR, target: targetState, groupID: null, focusEffect: null },
  { id: 'b', timing: timingB, target: targetC, groupID: null, focusEffect: null },
])
check('sm.chainAt3', trackChain.sampleAt(3, baseState).scale, 3)
// t=2.0 恰在接点：最后开始的片段是 b，但 leadIn 进度 0 → 保持前段目标
check('sm.chainNoFalloff', trackChain.sampleAt(2.0, baseState).scale, 2)

// 视口锚点：rect 空间线性插值 + 像素 manualOffset
const vp = makeAnchorViewport(1920, 1080, 1600, 900)
const sampled = track1.sampleLayout(0.5, baseState, makeMotionStyle(), vp)
check('sm.vpPos', sampled.state.position.x, 0.23333333333333334, 1e-9)
check('sm.vpPosY', sampled.state.position.y, 0.5)
check('sm.vpOffset', sampled.manualOffset.x, 187.52, 1e-9)
check('sm.vpOffsetY', sampled.manualOffset.y, 0)
check('sm.vpAnchor', sampled.projectionAnchor.x, 0.3)
check('sm.noVpOffset', track1.sampleLayout(0.5, baseState, makeMotionStyle(), null).manualOffset, null)

// 畸形轨道走扫描路径（负时长片段被跳过）
const broken = new ScreenMotionTrack([
  { id: 'x', timing: makeTransitionTiming({ startTime: 0, duration: -1, easing: '线性' }), target: targetState, groupID: null, focusEffect: null },
  { id: 'y', timing: makeTransitionTiming({ startTime: 0, duration: 2, leadInDuration: 1, easing: '线性' }), target: targetState, groupID: null, focusEffect: null },
])
check('sm.brokenMid', broken.sampleAt(0.5, baseState).scale, 1.5)
check('sm.brokenSorted', broken.clips[0].id, 'x')

// ---- 批次 2：ProjectMediaModel
const anchorClamped = makeMediaSyncAnchor({ sourceTime: -5, offset: 99 })
check('pm.anchorTime', anchorClamped.sourceTime, 0)
check('pm.anchorOffset', anchorClamped.offset, 10)
check('pm.anchorLow', makeMediaSyncAnchor({ sourceTime: 1, offset: -99 }).offset, -10)
const ref = makeProjectMediaReference({
  relativePath: 'cam', startOffset: 2, sourceStartTime: 1, sourceTimeScale: 2, sourceEndTime: 11,
})
check('pm.refScale', ref.sourceTimeScale, 2)
check('pm.refEnd', ref.sourceEndTime, 11)
check('pm.refBadScale', makeProjectMediaReference({ relativePath: 'x', sourceTimeScale: 0 }).sourceTimeScale, null)
check('pm.refBadEnd', makeProjectMediaReference({ relativePath: 'x', sourceEndTime: -1 }).sourceEndTime, null)
const refDecoded = decodeProjectMediaReference({ relativePath: 'm', startOffset: 1, syncAnchors: [{ id: 'a', sourceTime: 5, offset: 3 }] })
check('pm.decAnchor', refDecoded.syncAnchors.length, 1)
check('pm.decDefaultScale', refDecoded.sourceTimeScale, null)

// v1-v6 兼容分支与 Swift 行为一致：validateForDecoding（最低 23）先行，
// 这些分支在当前 schema 下不可达，仅作为逐行转写保留。
checkThrows('pm.v1Rejected', () => decodeRecorderProject({
  version: 1,
  zoomKeyframes: [{ id: 'k1', time: 1, scale: 2, focus: { x: 0.5, y: 0.5 }, origin: 'manual' }],
}))
checkThrows('pm.v5Rejected', () =>
  decodeRecorderProject({ version: 5, exportSettings: { frameRate: 60, resolution: '1080p' } }))
checkThrows('pm.legacyRejected', () =>
  decodeRecorderProject({ version: 2, screenRecordingRelativePath: 'screen.mp4' }))
checkThrows('pm.v7Rejected', () =>
  decodeRecorderProject({ version: 7, exportSettings: { frameRate: 60, resolution: '1080p' } }))

// 默认与编码
const fresh = decodeRecorderProject({ version: 27 })
check('pm.freshTitle', fresh.title, '未命名录制')
check('pm.freshVersion', fresh.version, 27)
const encProject = encodeRecorderProject(fresh)
check('pm.encVersion', encProject.version, 27)
check('pm.encMediaOmitted', 'media' in encProject, false)
checkThrows('pm.futureVersion', () => decodeRecorderProject({ version: 99 }))

// ---- 批次 2：MediaTimelinePlacement
const place = new MediaTimelinePlacement(ref, 10, 100)
check('mt.timelineStart', place.timelineStart, 2)
check('mt.sourceStart', place.sourceStart, 1)
check('mt.playable', place.playableDuration, 4.5)
check('mt.sourceEnd', place.sourceEnd, 10)
check('mt.timelineEnd', place.timelineEnd, 6.5)
check('mt.stMap', place.sourceTimeAt(4.5), 6)
check('mt.tsMap', place.timelineTimeFor(6), 4.5)
check('mt.stOutside', place.sourceTimeAt(6.6), null)
check('mt.tsOutside', place.timelineTimeFor(10.1), null)
check('mt.contains', place.contains(4.5), true)
check('mt.containsOut', place.contains(6.6), false)
// 不可用前导：请求源起点 0.5 但可用区间从 1 开始 → 时间线起点右移 0.5
const refLead = makeProjectMediaReference({ relativePath: 'x', startOffset: 2, sourceStartTime: 0.5 })
const placeLead = new MediaTimelinePlacement(refLead, 10, 100, 1)
check('mt.leadStart', placeLead.timelineStart, 2.5)
check('mt.leadSource', placeLead.sourceStart, 1)
// 时间线时长不足时截断
const placeShort = new MediaTimelinePlacement(ref, 10, 4)
check('mt.shortTimeline', placeShort.timelineStart, 2)
check('mt.shortPlayable', placeShort.playableDuration, 2)

// ---- 批次 2：MediaSyncAnchorCurve
const curve = new MediaSyncAnchorCurve([
  anchor(20, 6, 'c'), anchor(0, 0, 'a'), anchor(10, 2, 'b'),
])
check('curve.sorted', curve.anchors.map((a) => a.sourceTime).join(','), '0,10,20')
check('curve.before', curve.offsetAt(-1), 0)
check('curve.mid', curve.offsetAt(5), 1)
check('curve.mid2', curve.offsetAt(15), 4)
check('curve.after', curve.offsetAt(30), 6)
check('curve.atAnchor', curve.offsetAt(10), 2)
const ramp = new MediaSyncAnchorCurve([anchor(10, 2, 'a')])
check('curve.rampFromZero', ramp.offsetAt(3), 0.6)
check('curve.atFirst', ramp.offsetAt(10), 2)
check('curve.afterFirst', ramp.offsetAt(15), 2)
check('curve.empty', new MediaSyncAnchorCurve([]).offsetAt(5), 0)


// ================================================================ OverlayTimeline
{
  const {
    makeOverlayRect, clampedOverlayRect, makeOverlayTiming, overlayEndTime, overlayContains,
    decodeMosaicEffectStyle, makeMosaicClip, decodeMosaicClip, encodeMosaicClip,
    stickerAutomaticExit, makeStickerClip, decodeStickerClip, encodeStickerClip,
  } = m

  // ---- NormalizedOverlayRect.clamped
  const r = clampedOverlayRect({ x: -0.2, y: 0.9, width: NaN, height: 0.5 })
  check('or.x', r.x, 0)
  check('or.y', r.y, 0.5)
  check('or.w', r.width, 0.3)
  check('or.h', r.height, 0.5)
  const r2 = clampedOverlayRect({ x: 0.35, y: 0.39, width: 0.9, height: 0.3 })
  check('or.xClamp', r2.x, 0.1)
  check('or.wMin', clampedOverlayRect({ width: 0.001 }).width, 0.01)

  // ---- OverlayTiming
  const t = makeOverlayTiming(2)
  check('ot.endTime', overlayEndTime(t), 5)
  check('ot.containsIn', overlayContains(t, 4.9), true)
  check('ot.containsEnd', overlayContains(t, 5), false)

  // ---- MosaicEffectStyle 解码迁移（v9 像素块 → blur）
  check('mos.spotlight', decodeMosaicEffectStyle('spotlight'), 'spotlight')
  check('mos.pixelBlock', decodeMosaicEffectStyle('pixelBlock'), 'blur')
  check('mos.unknown', decodeMosaicEffectStyle('whatever'), 'blur')

  // ---- MosaicClip：transitionStyle 缺省推导 + 编码往返
  const mc = makeMosaicClip({ timing: makeOverlayTiming(1, 2) })
  check('mc.defaults', mc.transitionStyle, 'none')
  const mcSpot = decodeMosaicClip({ id: 'm1', timing: { startTime: 0, duration: 1 }, sourceRect: { x: 0, y: 0, width: 0.2, height: 0.2 }, cornerRadius: 0.1, style: 'spotlight', intensity: 0.7 })
  check('mc.spotTransition', mcSpot.transitionStyle, 'smooth')
  check('mc.spotDimming', mcSpot.spotlightDimming, 0.22)
  const mcRound = decodeMosaicClip(encodeMosaicClip(mcSpot))
  check('mc.round.style', mcRound.style, 'spotlight')
  check('mc.round.intensity', mcRound.intensity, 0.7)
  check('mc.round.transition', mcRound.transitionStyle, 'smooth')

  // ---- StickerAnimationPreset.automaticExit
  check('sa.slideLeft', stickerAutomaticExit('slideLeft'), 'slideRight')
  check('sa.slideTopLeft', stickerAutomaticExit('slideTopLeft'), 'slideBottomRight')
  check('sa.pop', stickerAutomaticExit('pop'), 'pop')
  check('sa.fade', stickerAutomaticExit('fade'), 'fade')

  // ---- StickerClip：默认值 + 编码往返（HexColor → hexString）
  const sc = makeStickerClip({ timing: makeOverlayTiming(0, 4), relativePath: 'stickers/a.png' })
  check('sc.width', sc.width, 0.38)
  check('sc.animation', sc.animation, 'pop')
  check('sc.exitAuto', sc.exitAnimation, null)
  check('sc.borderHex', sc.borderColor.hexString, '#FFFFFF')
  const enc = encodeStickerClip(sc)
  check('sc.encBorderColor', enc.borderColor, '#FFFFFF')
  check('sc.encNoExit', 'exitAnimation' in enc, false)
  const scRound = decodeStickerClip(enc)
  check('sc.round.border', scRound.borderColor.hexString, '#FFFFFF')
  check('sc.round.curve', scRound.animationCurve, 'swift')
  const sc2 = decodeStickerClip({ id: 's1', timing: { startTime: 0, duration: 2 }, relativePath: 'x', position: { x: 0.5, y: 0.5 }, width: 0.5, rotationDegrees: 12, opacity: 0.9, cornerRadius: 8, borderWidth: 2, borderColor: '#FF8800', shadowOpacity: 0.3, shadowRadius: 10, shadowOffsetX: 1, shadowOffsetY: 2, animation: 'slideLeft', enterDuration: 0.5, exitDuration: 0.3, backdropBlur: 12, layerIndex: 3 })
  check('sc2.border', sc2.borderColor.hexString, '#FF8800')
  check('sc2.exit', sc2.exitAnimation, null)
  check('sc2.layer', sc2.layerIndex, 3)
  const enc2 = encodeStickerClip({ ...sc2, exitAnimation: 'slideRight' })
  check('sc2.encExit', enc2.exitAnimation, 'slideRight')
}


// ================================================================ CameraMotion
{
  const {
    CameraMotionTrack, makeCameraMotionState, makeCameraMotionClip,
    decodeCameraLayoutMode, encodeCameraLayoutMode, cameraMotionClipsNeedRepair,
  } = m
  const { makeTransitionTiming } = m

  // ---- resolve：形状 → 连续值
  const trk = new CameraMotionTrack([])
  const base = makeCameraMotionState()
  const s0 = trk.sample(0, base, 1.6, 16 / 9)
  check('cm.basePos', s0.position.x, 0.86)
  check('cm.baseAspect', s0.aspectRatio, 1)
  check('cm.baseCorner', s0.cornerFraction, 0.25)
  const fs = makeCameraMotionState({ layout: { kind: 'fullscreen' } })
  const sfs = trk.sample(0, fs, 1.6, 16 / 9)
  check('cm.fsAspect', sfs.aspectRatio, 16 / 9)
  check('cm.fsProgress', sfs.fullscreenProgress, 1)
  const circ = makeCameraMotionState({ layout: { kind: 'shape', shape: '圆形' } })
  check('cm.circleCorner', trk.sample(0, circ, 1.6, 16 / 9).cornerFraction, 0.5)
  const orig = makeCameraMotionState({ layout: { kind: 'shape', shape: '原始比例' } })
  check('cm.origAspect', trk.sample(0, orig, 1.6, 16 / 9).aspectRatio, 1.6)

  // ---- 单片段：leadIn 进入过渡
  const target = makeCameraMotionState({ position: { x: 0.2, y: 0.2 }, size: 0.5 })
  const clip = makeCameraMotionClip({
    id: 'c1',
    timing: makeTransitionTiming({ startTime: 1, duration: 2, leadInDuration: 1 }),
    target,
  })
  const t1 = new CameraMotionTrack([clip])
  const before = t1.sample(0.5, base, 1.6, 16 / 9)
  check('cm.beforePos', before.position.x, 0.86)
  const mid = t1.sample(1.5, base, 1.6, 16 / 9)
  // 三次方缓动 @0.5 ≈ 0.5（对称贝塞尔）；位置从 0.86 → 0.2
  check('cm.midPosBetween', mid.position.x > 0.2 && mid.position.x < 0.86, true)
  const held = t1.sample(2.5, base, 1.6, 16 / 9)
  check('cm.holdPos', held.position.x, 0.2)
  // returnDuration=0 → 保持目标
  const late = t1.sample(9, base, 1.6, 16 / 9)
  check('cm.keepTarget', late.position.x, 0.2)

  // ---- returnDuration 回落：endTime 后 1s 回到 base
  const clipR = makeCameraMotionClip({
    id: 'c2',
    timing: makeTransitionTiming({ startTime: 1, duration: 2, leadInDuration: 1, returnDuration: 1 }),
    target,
  })
  const t2 = new CameraMotionTrack([clipR])
  const half = t2.sample(2.5, base, 1.6, 16 / 9)
  check('cm.fallHalfBetween', half.position.x > 0.2 && half.position.x < 0.86, true)
  check('cm.fallDone', t2.sample(4.5, base, 1.6, 16 / 9).position.x, 0.86)

  // ---- 相接链：前段目标保持到后段
  const clipB = makeCameraMotionClip({
    id: 'c3',
    timing: makeTransitionTiming({ startTime: 3, duration: 2, leadInDuration: 1 }),
    target: makeCameraMotionState({ position: { x: 0.4, y: 0.4 } }),
  })
  const t3 = new CameraMotionTrack([clip, clipB])
  // clip endTime=3，clipB startTime=3 相接 → 3 处应已处于 clipB 的进入过渡起点（=clip 目标）
  const atJunction = t3.sample(3.0, base, 1.6, 16 / 9)
  check('cm.chainNoFlash', atJunction.position.x < 0.86, true)

  // ---- 隐藏目标：原地淡出，位置不动
  const hide = makeCameraMotionClip({
    id: 'c4',
    timing: makeTransitionTiming({ startTime: 1, duration: 2, leadInDuration: 1 }),
    target: makeCameraMotionState({ opacity: 0, position: { x: 0.1, y: 0.1 } }),
  })
  const t4 = new CameraMotionTrack([hide])
  const fading = t4.sample(1.5, base, 1.6, 16 / 9)
  check('cm.hidePos', fading.position.x, 0.86)
  check('cm.hideOpacity<1', fading.opacity < 1, true)

  // ---- 乱序修复
  check('cm.repairNeeded', cameraMotionClipsNeedRepair([clipB, clip]), true)
  const t5 = new CameraMotionTrack([clipB, clip])
  check('cm.repaired', t5.clips[0].id, 'c1')

  // ---- 编解码
  check('cm.encShape', encodeCameraLayoutMode({ kind: 'shape', shape: '横向' }).shape, '横向')
  check('cm.encFs', encodeCameraLayoutMode({ kind: 'fullscreen' }).kind, 'fullscreen')
  check('cm.decFs', decodeCameraLayoutMode({ kind: 'fullscreen' }).kind, 'fullscreen')
  check('cm.decShape', decodeCameraLayoutMode({ kind: 'shape', shape: '纵向' }).shape, '纵向')
}

// ---- 批次 5（PointerTrack / ProjectPointerTrack）----
function runPointerTrackBatch() {
  const {
    PointerTrack, PointerInterpolator, smootherStep, isContinuousMovement,
    monotoneTangent, ProjectPointerTrack, interpolatedRawPosition,
    TimelineMap, firstEventIndexAtOrAfter,
    makeMotionStyle, makeCursorStyle, makeRecordingSegment, makeClip,
  } = m
  const mkEvent = (time, x, y, kind = 'move', cursorAssetID = null) => ({
    time,
    location: { x, y },
    kind,
    modifiers: [],
    cursorAssetID,
  })
  const motion = makeMotionStyle()
  const style = makeCursorStyle()

  // smootherStep（五次）
  check('pt.smooth0', smootherStep(0), 0)
  check('pt.smooth1', smootherStep(1), 1)
  check('pt.smoothHalf', smootherStep(0.5), 0.5)

  // 连续运动判定
  check(
    'pt.contTrue',
    isContinuousMovement(mkEvent(0, 0, 0), mkEvent(0.05, 0.1, 0.1)),
    true
  )
  check(
    'pt.contFalse',
    isContinuousMovement(mkEvent(0, 0, 0), mkEvent(0.6, 0.4, 0.4)),
    false
  )

  // monotoneTangent：单调递增斜坡 → 切向为正
  const mt = monotoneTangent(
    mkEvent(0, 0, 0),
    mkEvent(1, 1, 1),
    mkEvent(2, 4, 4)
  )
  check('pt.mtPositive', mt.x > 0 && mt.y > 0, true)

  // 基本评估：「无」光标风格 → Hermite 线性插值（密集事件=连续运动）
  const linear = new PointerTrack([mkEvent(0, 0, 0), mkEvent(0.1, 1, 1)])
  const linearMotion = makeMotionStyle({ cursor: '无' })
  check('pt.linearMid', linear.evaluation(0.05, linearMotion, style).position.x, 0.5)

  // 轨迹开始前不透露未来样本
  check('pt.beforeStart', linear.evaluation(-0.1, linearMotion, style).position, null)

  // 隐藏光标：position 仍在，cursor 为 null（位置与可见性解耦）
  const hiddenStyle = makeCursorStyle({ assetID: 'system.hidden' })
  const hiddenEval = linear.evaluation(0.05, linearMotion, hiddenStyle)
  check('pt.hiddenPos', hiddenEval.position.x, 0.5)
  check('pt.hiddenCursor', hiddenEval.cursor, null)

  // 点击相位
  const withClick = new PointerTrack([
    mkEvent(0, 0.2, 0.2),
    mkEvent(0.5, 0.3, 0.3, 'leftClick'),
    mkEvent(1, 0.4, 0.4),
  ])
  const clickEval = withClick.evaluation(0.6, linearMotion, style)
  check('pt.clicking', clickEval.cursor.isClicking, true)
  check('pt.clickPhaseKind', clickEval.cursor.clickPhase.kind, 'leftClick')
  check('pt.clickPhaseProgress<1', clickEval.cursor.clickPhase.progress < 1, true)

  // 静止时不倾斜
  const staticEval = withClick.evaluation(0.05, linearMotion, style)
  check('pt.staticRotation', staticEval.cursor.rotationRadians, 0)

  // 弹簧路径（平滑）：密集事件=连续运动目标，弹簧在两点之间推进
  const springTrack = new PointerTrack([mkEvent(0, 0, 0), mkEvent(0.2, 1, 1)])
  const s0 = springTrack.evaluation(0.5, motion, style).position
  check('pt.springMid', s0.x > 0 && s0.x < 1, true)
  const s1 = springTrack.evaluation(2, motion, style).position
  check('pt.springReach', s1.x > 0.99 && s1.x <= 1.001, true)

  // 预热弹簧缓存
  const prewarmed = new PointerTrack([mkEvent(0, 0, 0), mkEvent(1, 1, 1)])
  check('pt.cacheBefore', prewarmed.cachedSpringVariantCount, 0)
  prewarmed.prewarmCursorSpring(motion)
  check('pt.cacheAfter', prewarmed.cachedSpringVariantCount, 1)

  // 乱序输入被规范化
  const unordered = new PointerTrack([mkEvent(1, 1, 1), mkEvent(0, 0, 0)])
  check('pt.normalized', unordered.events[0].time, 0)

  // PointerInterpolator 门面
  check(
    'pt.interp',
    PointerInterpolator.sample([mkEvent(0, 0.1, 0.1)], 0, linearMotion, style).location.x,
    0.1
  )

  // eventsBetween 二分切片：窗口 [0.4,0.9] 只含 0.5 处的点击
  check('pt.sliceLen', withClick.eventsBetween(0.4, 0.9).length, 1)
  check('pt.sliceInvalid', withClick.eventsBetween(2, 1).length, 0)

  // interpolatedRawPosition
  check('pt.rawMid', interpolatedRawPosition(0.5, [mkEvent(0, 0, 0.2), mkEvent(1, 1, 0.4)]).x, 0.5)
  check('pt.rawClamp', interpolatedRawPosition(5, [mkEvent(0, 0, 0), mkEvent(1, 1, 1)]).x, 1)

  // ---- ProjectPointerTrack ----
  const timelineMap = new TimelineMap({ kind: 'fullRecording' }, 10)
  // 密集事件（间隔 ≤0.12s = 连续运动），使插值在中点有效
  const sourceEvents = [
    mkEvent(0, 0, 0),
    mkEvent(0.05, 0.5, 0.5),
    mkEvent(0.1, 1, 1, 'leftClick'),
  ]
  const ppt = new ProjectPointerTrack(timelineMap, sourceEvents)
  check('ppt.segments', ppt.segments.length, 1)
  check('ppt.noDiscontinuity', ppt.segments[0].startsAfterSourceDiscontinuity, false)
  check('ppt.firstClick', ppt.segments[0].firstClickTime, 0.1)

  // 输出时钟评估（全片 1:1 映射；「无」风格线性 Hermite）
  check('ppt.evalStart', ppt.evaluation(0, linearMotion, style).position.x, 0)
  check('ppt.evalMid', ppt.evaluation(0.05, linearMotion, style).position.x, 0.5)

  // sample = evaluation().cursor
  check('ppt.sampleAlias', ppt.sample(0, linearMotion, style).location.x, 0)

  // 剪辑桥接：两段保留片段之间源不连续 → 光标五次缓动跨过剪辑
  const segA = makeRecordingSegment({ id: 'a', sourceStart: 0, sourceDuration: 1, playbackRate: 1 })
  const segB = makeRecordingSegment({ id: 'b', sourceStart: 5, sourceDuration: 1, playbackRate: 1 })
  const cutMap = new TimelineMap({ kind: 'edited', segments: [segA, segB] }, 10)
  const cutEvents = [
    mkEvent(0, 0, 0),
    mkEvent(0.9, 0.1, 0.1),
    mkEvent(5, 0.8, 0.8),
    mkEvent(5.9, 0.9, 0.9),
  ]
  const cutTrack = new ProjectPointerTrack(cutMap, cutEvents)
  check('ppt.cutSegments', cutTrack.segments.length, 2)
  check('ppt.cutDiscontinuity', cutTrack.segments[1].startsAfterSourceDiscontinuity, true)
  // 剪辑点 output=1.0 处：桥接中点位置应介于两端之间（用「无」风格避免弹簧滞后）
  const bridged = cutTrack.evaluation(1.14, linearMotion, style).position
  check('ppt.bridgeMid', bridged.x > 0.1 && bridged.x < 0.9, true)
  // 桥接结束之后回到保留片段自己的位置（output 1.95 ↔ 源 5.9）
  check('ppt.bridgeDone', cutTrack.evaluation(1.95, linearMotion, style).position.x, 0.9)

  // mapPointerEventSegments：片段起点无精确事件 → 注入位置种子
  const midMap = new TimelineMap(
    { kind: 'edited', segments: [makeRecordingSegment({ id: 'm', sourceStart: 0.6, sourceDuration: 0.2, playbackRate: 1 })] },
    10
  )
  const mapped = midMap.mapPointerEventSegments([
    mkEvent(0.5, 0.25, 0.25),
    mkEvent(0.7, 0.75, 0.75),
  ])
  check('ppt.mapSeedKind', mapped[0].events[0].kind, 'move')
  check('ppt.mapSeedTime', mapped[0].events[0].time, 0)
  check('ppt.mapSeedX', mapped[0].events[0].location.x, 0.25)
  check('ppt.mapMappedTime', Math.round(mapped[0].events[1].time * 100) / 100, 0.1)

  // firstEventIndexAtOrAfter
  check('ppt.binSearch', firstEventIndexAtOrAfter(0.06, sourceEvents), 2)
  check('ppt.binSearchEnd', firstEventIndexAtOrAfter(99, sourceEvents), 3)

  // automaticEntryStartsAfterCut：manual 片段恒 false
  const manualClip = makeClip({ startTime: 0, endTime: 1, origin: 'manual' })
  check('ppt.manualNoCut', cutTrack.automaticEntryStartsAfterCut(manualClip), false)
}

runPointerTrackBatch()

// ---- 批次 6（CompositionScene）----
function runCompositionSceneBatch() {
  const {
    canonicalStyleScale, decorationInsetsAtScaleOne, compositionSceneEvaluate,
    evaluateCameraStatic, evaluateCamera, SCREEN_DECORATION_ZERO,
    makeRecorderProject, makeCanvasStyle, makeCameraStyle, makeMotionStyle, projectedQuad,
  } = m

  // canonicalStyleScale：1080 短边基准
  check('cs.scale1080', canonicalStyleScale(1080, 1920), 1)
  check('cs.scale540', canonicalStyleScale(540, 960), 0.5)

  // decorationInsetsAtScaleOne
  check(
    'cs.insetsNone',
    decorationInsetsAtScaleOne('none', 1, 1, 800, 600, 1),
    SCREEN_DECORATION_ZERO
  )
  // 窗口：46px 工具栏 @scale1，受 25% 高度上限约束
  const winTop = decorationInsetsAtScaleOne('windowLight', 1, 1, 800, 600, 1).top
  check('cs.insetsWindow', winTop, 46)
  // 手机边框：短边 500 → 500*0.026 = 13
  const phone = decorationInsetsAtScaleOne('devicePhone', 1, 1, 500, 900, 1)
  check('cs.insetsPhone', phone.top, 13)
  check('cs.insetsPhoneSym', phone.left, 13)
  // frameScale 钳制：0.6*46=27.6 上限 25% (150) 之内
  const winScaled = decorationInsetsAtScaleOne('windowDark', 0.6, 1, 800, 600, 1).top
  check('cs.insetsWindowScaled', winScaled, 27.6)

  // evaluateCameraStatic：方形摄像头 @ 1080x1920
  const cam = evaluateCameraStatic(makeCameraStyle(), 1, 1, 1080, 1920, 1)
  // base=1080，height = max(1080*0.29, 72) = 313.2，方形 aspect 1
  check('cs.camHeight', cam.rect.height, 313.2, 1e-6)
  check('cs.camWidth', cam.rect.width, 313.2, 1e-6)
  check('cs.camBorder', cam.borderWidth, 3, 1e-6)
  check('cs.camOpacity', cam.opacity, 1)
  check('cs.camFullscreen', cam.fullscreenProgress, 0)

  // evaluateCamera：全屏过渡 → 铺满画布、边框消失
  const fsSample = {
    position: { x: 0.5, y: 0.5 },
    size: 0.29,
    aspectRatio: 1,
    cornerFraction: 0.5,
    fullscreenProgress: 1,
    opacity: 1,
  }
  const fs = evaluateCamera(makeCameraStyle(), fsSample, 1, 1080, 1920, 1)
  check('cs.fsX', fs.rect.x, 0)
  check('cs.fsY', fs.rect.y, 0)
  check('cs.fsW', fs.rect.width, 1080)
  check('cs.fsH', fs.rect.height, 1920)
  check('cs.fsBorder', fs.borderWidth, 0)

  // compositionSceneEvaluate：默认工程 1080x1080、16:9 源
  const project = makeRecorderProject({
    canvas: makeCanvasStyle({ padding: 100 }),
    camera: makeCameraStyle(),
    motion: makeMotionStyle(),
  })
  const scene = compositionSceneEvaluate({
    project,
    time: 0,
    canvasWidth: 1080,
    canvasHeight: 1080,
    sourceAspectRatio: 16 / 9,
  })
  // padding 100 → available 880 → fitted 880x495 居中
  check('cs.fittedW', scene.screen.fittedRect.width, 880, 1e-6)
  check('cs.fittedH', scene.screen.fittedRect.height, 495, 1e-6)
  check('cs.fittedX', scene.screen.fittedRect.x, 100, 1e-6)
  check('cs.fittedY', scene.screen.fittedRect.y, 292.5, 1e-6)
  // scale 1、居中 → baseRect = fittedRect
  check('cs.baseW', scene.screen.baseRect.width, 880, 1e-6)
  check('cs.baseX', scene.screen.baseRect.x, 100, 1e-6)
  check('cs.manualScale', scene.screen.manualScale, 1)
  // 无缩放 → viewport scale 1，finalRect = baseRect
  check('cs.vpScale', scene.screen.viewport.scale, 1)
  check('cs.finalX', scene.screen.finalRect.x, 100, 1e-6)
  // 未指定 cameraAspectRatio → camera null
  check('cs.noCamera', scene.camera, null)
  // 指定 cameraAspectRatio → camera 有值且位置合理
  const sceneCam = compositionSceneEvaluate({
    project,
    time: 0,
    canvasWidth: 1080,
    canvasHeight: 1080,
    sourceAspectRatio: 16 / 9,
    cameraAspectRatio: 4 / 3,
  })
  check('cs.hasCamera', sceneCam.camera !== null, true)
  check('cs.camOpacityScene', sceneCam.camera.opacity, 1)

  // keepsCanvasCovered：padding=0 且全画布覆盖 → finalCornerRadius 归零
  const fullProject = makeRecorderProject({
    canvas: makeCanvasStyle({ padding: 0, cornerRadius: 24, borderWidth: 0 }),
    camera: makeCameraStyle(),
    motion: makeMotionStyle(),
  })
  const fullScene = compositionSceneEvaluate({
    project: fullProject,
    time: 0,
    canvasWidth: 1920,
    canvasHeight: 1080,
    sourceAspectRatio: 16 / 9,
  })
  check('cs.coverRadius', fullScene.screen.finalCornerRadius, 0)
  check('cs.coverScale', fullScene.screen.viewport.scale, 1)

  // projectedQuad：无旋转时四角 = finalRect 四角
  const quad = projectedQuad(scene.screen)
  check('cs.quadTL', Math.round(quad.topLeft.x * 100) / 100, 100)
  check('cs.quadTR', Math.round(quad.topRight.x * 100) / 100, 980)
}

runCompositionSceneBatch()

function runFrameSceneBatch() {
  const {
    cameraContentFillLayout, cameraContentFillDestinationPoint, cameraContentFillMirrorAxisX,
    CAMERA_CONTENT_FILL_EDGE_OVERSCAN_SCALE,
    cursorRenderLayout, cursorClickGeometry, makeCursorAssetMetrics,
    CURSOR_CANONICAL_HEIGHT, CURSOR_CANONICAL_SHORT_EDGE,
    makeFocusEffect, focusEffectScene, focusEffectIsValid, normalizedAngle,
    focusEffectClearHalfWidth, focusEffectFeatherWidth,
    StickerTransitionTrack, FrameStickerBackdropScene,
    TimelineMediaPlan, ProjectTimelineMediaPlan, inferredSourceTimeScale, isSameBoundary,
    FrameSceneEvaluator, openingSample, openingRect, stickerAnimationTransform, smootherStep,
    overlayEffectProgress, screenDecoration, screenChromeKindFor, makeFrameMosaicScene,
    frameCursorScene, stickerScenes, FRAME_COLOR_SDR_DESKTOP, compositionSizeShortEdge,
    HexColor, makeZoomTrack,
    makeCanvasStyle, makeCameraStyle, makeRecorderProject, makeOpeningSequence,
    makeProjectTimeline, makeMosaicClip, makeStickerClip, makeOverlayTiming,
    makeMotionStyle, makeCursorStyle, TimelineMap, makeTransitionTiming,
  } = m

  // ---- CameraContentFill（Swift L12-67）
  const fill = cameraContentFillLayout(100, 100, { x: 0, y: 0, width: 200, height: 100 })
  check('ccf.overscan', CAMERA_CONTENT_FILL_EDGE_OVERSCAN_SCALE, 1.01)
  check('ccf.scale', fill.scale, 2 * 1.01)
  check('ccf.destW', fill.destination.width, 200 * 1.01)
  check('ccf.visibleW', Math.round(fill.visibleSource.width * 1000) / 1000, 99.01)
  check('ccf.visibleH', Math.round(fill.visibleSource.height * 1000) / 1000, 49.505)
  check('ccf.mirrorAxis', cameraContentFillMirrorAxisX(fill), 100)
  const mirrored = cameraContentFillDestinationPoint(fill, { x: 50, y: 50 }, false)
  check('ccf.pointX', Math.round(mirrored.x * 100) / 100, 100)
  check('ccf.badTarget', cameraContentFillLayout(100, 100, { x: 0, y: 0, width: 0, height: 10 }), null)
  check('ccf.zoomClamp', Math.round(cameraContentFillLayout(100, 100, { x: 0, y: 0, width: 100, height: 100 }, { x: 0.5, y: 0.5 }, 9).scale * 1000) / 1000, 4.04)

  // ---- CursorRenderGeometry（Swift L145-357）
  const metrics = makeCursorAssetMetrics({
    hotspot: { x: 0, y: 0 },
    intrinsicSize: { width: 32, height: 32 },
    clickColor: HexColor.white,
  })
  const layout = cursorRenderLayout({ x: 500, y: 400 }, 1080, 1, metrics)
  check('cur.canonical', CURSOR_CANONICAL_HEIGHT, 44)
  check('cur.shortEdge', CURSOR_CANONICAL_SHORT_EDGE, 1080)
  check('cur.height', layout.size.height, 44)
  check('cur.originX', layout.origin.x, 500)
  check('cur.clickD', layout.clickDiameter, 44 * 1.45)
  check('cur.lineWidth', layout.clickLineWidth, 44 * 0.08)
  check('cur.refHeight', layout.clickEffectHeight, 44)
  const centered = cursorRenderLayout(
    { x: 500, y: 400 },
    1080,
    1,
    makeCursorAssetMetrics({
      hotspot: { x: 0.5, y: 0.5 },
      intrinsicSize: { width: 32, height: 32 },
      clickColor: HexColor.white,
    })
  )
  check('cur.hotspotX', centered.origin.x, 478)
  check('cur.hotspotY', centered.origin.y, 378)
  check('cur.4k', cursorRenderLayout({ x: 0, y: 0 }, 2160, 1, metrics).size.height, 88)
  check('cur.badEdge', cursorRenderLayout({ x: 0, y: 0 }, 0, 1, metrics), null)

  const ripple0 = cursorClickGeometry('ripple', 0, 44)
  check('cur.rippleD', ripple0.primaryDiameter, 44 * 0.45)
  check('cur.rippleFoot', ripple0.maxFootprintDiameter, 44 * 2.2)
  check('cur.rippleDot', ripple0.secondaryIsFilled, true)
  const ripple1 = cursorClickGeometry('ripple', 0.5, 44)
  check('cur.rippleDotGone', ripple1.secondaryDiameter, 0)
  check('cur.glowFilled', cursorClickGeometry('glow', 0.5, 44).primaryIsFilled, true)
  check('cur.pulseInner', cursorClickGeometry('pulse', 0.275, 44).secondaryDiameter > 44 * 0.25, true)
  check('cur.burstAccent', cursorClickGeometry('burst', 0, 44).accentOffset, 44 * 0.28)
  check('cur.noneFx', cursorClickGeometry('none', 0.5, 44), null)
  check('cur.badHeight', cursorClickGeometry('ripple', 0.5, 0), null)
  check('cur.scaleClamp', cursorClickGeometry('ripple', 0, 44, 1, 9).maxFootprintDiameter, 44 * 3 * 2.2)

  // ---- FocusEffect（Swift L31-117）
  check('fe.angleNeg', normalizedAngle(-10), 350)
  check('fe.angleWrap', normalizedAngle(370), 10)
  check('fe.valid', focusEffectIsValid(makeFocusEffect()), true)
  check('fe.invalidSize', focusEffectIsValid({ ...makeFocusEffect(), size: 0.05 }), false)
  check('fe.invalidAngle', focusEffectIsValid({ ...makeFocusEffect(), angleDegrees: 400 }), false)
  check('fe.half', focusEffectClearHalfWidth(makeFocusEffect(), 1000), 225)
  check('fe.feather', focusEffectFeatherWidth(makeFocusEffect(), 1000), 200)
  const linearEffect = makeFocusEffect({ linear: true })
  check('fe.linearDimming', linearEffect.dimming, 0)
  check('fe.linearSize', linearEffect.size, 0.32)
  check('fe.noTracks', focusEffectScene({
    zoom: null, screen: null, zoomFocus: { x: 0.5, y: 0.5 },
    crop: { x: 0, y: 0, width: 1, height: 1 }, pointer: null,
    time: 1, motion: makeMotionStyle(),
  }), null)

  const focusClip = {
    id: 'fe-1',
    timing: makeTransitionTiming({ startTime: 0, duration: 2 }),
    target: { position: { x: 0.5, y: 0.5 }, scale: 1, rotationX: 0, rotationY: 0, rotationZ: 0, perspective: 0 },
    focusEffect: makeFocusEffect({ blur: 0.6, dimming: 0.2 }),
  }
  const focusMid = focusEffectScene({
    zoom: null, screen: focusClip, zoomFocus: { x: 0.5, y: 0.5 },
    crop: { x: 0, y: 0, width: 1, height: 1 }, pointer: null,
    time: 0.5, motion: makeMotionStyle(),
  })
  check('fe.anchorX', focusMid.center.x, 0.5)
  check('fe.enterPartial', focusMid.progress > 0 && focusMid.progress < 1, true)
  const focusAfter = focusEffectScene({
    zoom: null, screen: focusClip, zoomFocus: { x: 0.5, y: 0.5 },
    crop: { x: 0, y: 0, width: 1, height: 1 }, pointer: null,
    time: 3, motion: makeMotionStyle(),
  })
  check('fe.holds', focusAfter.progress, 1)
  // shape 为 nil 的 3D 聚焦按线性/固定目标解释（Swift L67-72），target 被覆盖
  const implicitLinear = focusEffectScene({
    zoom: null,
    screen: { ...focusClip, focusEffect: makeFocusEffect({ blur: 0.6, target: 'pointer' }) },
    zoomFocus: { x: 0.5, y: 0.5 },
    crop: { x: 0, y: 0, width: 1, height: 1 },
    pointer: { x: 0.2, y: 0.8 },
    time: 1, motion: makeMotionStyle(),
  })
  check('fe.implicitFixed', implicitLinear.center.y, 0.5)
  // 显式给出 shape 时指针目标生效
  const pointerFocus = focusEffectScene({
    zoom: null,
    screen: {
      ...focusClip,
      focusEffect: makeFocusEffect({ shape: 'radial', blur: 0.6, target: 'pointer' }),
    },
    zoomFocus: { x: 0.5, y: 0.5 },
    crop: { x: 0, y: 0, width: 1, height: 1 },
    pointer: { x: 0.2, y: 0.8 },
    time: 1, motion: makeMotionStyle(),
  })
  check('fe.pointerTarget', pointerFocus.center.y, 0.8)

  // ---- StickerTransition（Swift L6-265）
  const stickerA = makeStickerClip({
    id: 'a', timing: makeOverlayTiming(0, 2), animation: 'pop', layerIndex: 0, hidesScreen: true,
  })
  const stickerB = makeStickerClip({
    id: 'b', timing: makeOverlayTiming(2, 2), animation: 'pop', layerIndex: 1,
  })
  const stickerTrack = new StickerTransitionTrack([stickerA, stickerB])
  const stickerAt05 = stickerTrack.sample(0.5)
  check('st.visible', stickerAt05.stickers.length, 1)
  // hasJoinedEntry 只看「入场侧已接入」的贴图（Swift L214-216）
  check('st.joinedIncoming', stickerTrack.hasJoinedEntry('b'), true)
  check('st.joinedOutgoing', stickerTrack.hasJoinedEntry('a'), false)
  check('st.backdropSuppress', stickerAt05.backdrop.screenSuppression > 0, true)
  check('st.emptyAfter', stickerTrack.sample(5).stickers.length, 0)
  check('st.suppressEntry', stickerTrack.sample(0.05, true).stickers[0].visibility >= 0, true)
  const backdropFromClip = FrameStickerBackdropScene.fromClip(stickerA, 0.5)
  check('st.backdropBlurSuppressed', backdropFromClip.screenBlur, 0)
  const merged = backdropFromClip.interpolated(new FrameStickerBackdropScene(), 0.5)
  check('st.interpolate', merged.screenSuppression, 0.25)

  // ---- TimelineMediaPlan（Swift L5-231）
  const map10 = new TimelineMap({ kind: 'fullRecording' }, 10)
  const primaryPlan = TimelineMediaPlan.fromPrimary(map10)
  check('tmp.slices', primaryPlan.slices.length, 1)
  check('tmp.contains', primaryPlan.contains(5), true)
  check('tmp.notContainsEnd', primaryPlan.contains(10), false)
  check('tmp.sourceAt', primaryPlan.sourceTimeAt(2), 2)
  check('tmp.playable', primaryPlan.playableDuration, 10)
  check('tmp.boundary', isSameBoundary(1, 1 + 1e-12), true)
  const projPlan = ProjectTimelineMediaPlan.build({ kind: 'fullRecording' }, null, { start: 0, end: 10 })
  check('tmp.projDuration', projPlan.outputDuration, 10)
  check('tmp.projNoCamera', projPlan.camera, null)
  check('tmp.projPointer', projPlan.pointer.segments.length, 1)
  check('tmp.inferredScale', inferredSourceTimeScale({
    relativePath: 'cam', startOffset: 0, sourceStartTime: 0,
    sourceTimeScale: null, sourceEndTime: null, syncAnchors: [],
  }, { start: 0, end: 10 }, 10), 1)

  // ---- FrameScene 基础场景（Swift L541-833）
  const motion = makeMotionStyle()
  const baseCanvas = makeCanvasStyle({ screenFrame: 'none' })
  const baseProject = makeRecorderProject({
    canvas: baseCanvas,
    camera: makeCameraStyle({ isHidden: true }),
    motion,
    cursorStyle: makeCursorStyle(),
    openingSequence: makeOpeningSequence(),
    timeline: makeProjectTimeline(),
  })
  const scene = FrameSceneEvaluator.scene({
    project: baseProject,
    time: 0,
    outputDuration: 10,
    canvasSize: { width: 1920, height: 1080 },
    sourceAspectRatio: 16 / 9,
  })
  check('fs.time', scene.time, 0)
  check('fs.order', scene.layerOrder.join(','), 'background,screen')
  check('fs.noCamera', scene.camera, null)
  check('fs.noCursor', scene.cursor, null)
  check('fs.colorSpace', scene.color.outputSpace, 'sRGB')
  check('fs.shortEdge', compositionSizeShortEdge(scene.canvasSize), 1080)
  check('fs.fitsCanvas', scene.screen.finalRect.width <= 1920, true)
  check('fs.opacity', scene.screen.opacity, 1)
  check('fs.blurZero', scene.background.blurRadius, 0)
  check('fs.projection', typeof scene.screen.projectedQuad.topLeft.x, 'number')
  check('fs.noDecoration', scene.screen.decoration.type, 'none')
  check('fs.noMosaic', scene.screen.mosaics.length, 0)

  // 时间被夹取到 [0, outputDuration]
  const latePlan = FrameSceneEvaluator.renderPlan({
    project: baseProject,
    presentationTime: -5,
    outputDuration: 10,
    frameRate: 0,
    canvasSize: { width: 1920, height: 1080 },
    sourceAspectRatio: 16 / 9,
  })
  check('fs.planClampTime', latePlan.presentationTime, 0)
  check('fs.planRate', latePlan.frameRate, 1)
  check('fs.planDuration', latePlan.outputDuration, 10)

  // ---- 打码 + spotlight 层
  const mosaicProject = makeRecorderProject({
    canvas: baseCanvas,
    camera: makeCameraStyle({ isHidden: true }),
    motion,
    cursorStyle: makeCursorStyle(),
    openingSequence: makeOpeningSequence(),
    timeline: makeProjectTimeline({
      mosaicClips: [makeMosaicClip({ timing: makeOverlayTiming(0, 5), style: 'spotlight' })],
    }),
  })
  const mosaicScene = FrameSceneEvaluator.scene({
    project: mosaicProject,
    time: 1,
    outputDuration: 10,
    canvasSize: { width: 1920, height: 1080 },
    sourceAspectRatio: 16 / 9,
  })
  check('fs.mosaicCount', mosaicScene.screen.mosaics.length, 1)
  check('fs.spotlightLayer', mosaicScene.layerOrder.includes('spotlight'), true)
  check('fs.mosaicIdle', mosaicScene.screen.mosaics[0].intensity, 0.55)
  const mosaicOut = FrameSceneEvaluator.scene({
    project: mosaicProject,
    time: 8,
    outputDuration: 10,
    canvasSize: { width: 1920, height: 1080 },
    sourceAspectRatio: 16 / 9,
  })
  check('fs.mosaicExpired', mosaicOut.screen.mosaics.length, 0)

  // ---- 贴图层
  const stickerProject = makeRecorderProject({
    canvas: baseCanvas,
    camera: makeCameraStyle({ isHidden: true }),
    motion,
    cursorStyle: makeCursorStyle(),
    openingSequence: makeOpeningSequence(),
    timeline: makeProjectTimeline({
      stickerClips: [makeStickerClip({ timing: makeOverlayTiming(0, 5), animation: 'fade' })],
    }),
  })
  const stickerScene = FrameSceneEvaluator.scene({
    project: stickerProject,
    time: 2,
    outputDuration: 10,
    canvasSize: { width: 1920, height: 1080 },
    sourceAspectRatio: 16 / 9,
  })
  check('fs.stickerCount', stickerScene.stickers.length, 1)
  check('fs.stickerLayer', stickerScene.layerOrder.includes('stickers'), true)
  check('fs.stickerWidthClamp', stickerScene.stickers[0].width <= 2, true)
  check('fs.stickerBackdrop', stickerScene.stickerBackdrop.screenSuppression, 0)

  // ---- 开场序列（Swift L954-1078）
  check('fs.openingIdentity', openingSample('屏幕', makeOpeningSequence(), ['屏幕'], 0.5, 1920, 1080).opacity, 1)
  const openingProject = makeRecorderProject({
    canvas: baseCanvas,
    camera: makeCameraStyle({ isHidden: true }),
    motion,
    cursorStyle: makeCursorStyle(),
    openingSequence: makeOpeningSequence({ isEnabled: true, duration: 2, preset: '聚拢', stagger: 0.16 }),
    timeline: makeProjectTimeline(),
  })
  const openingSceneStart = FrameSceneEvaluator.scene({
    project: openingProject,
    time: 0,
    outputDuration: 10,
    canvasSize: { width: 1920, height: 1080 },
    sourceAspectRatio: 16 / 9,
  })
  check('fs.openingFadeIn', openingSceneStart.screen.opacity < 0.05, true)
  const openingSceneDone = FrameSceneEvaluator.scene({
    project: openingProject,
    time: 5,
    outputDuration: 10,
    canvasSize: { width: 1920, height: 1080 },
    sourceAspectRatio: 16 / 9,
  })
  check('fs.openingSettled', openingSceneDone.screen.opacity, 1)
  const shrink = openingRect(
    { x: 100, y: 100, width: 200, height: 100 },
    { opacity: 1, scale: 0.5, offset: { x: 10, y: 0 }, rotationX: 0, rotationY: 0, perspective: 0, remaining: 1 }
  )
  check('fs.openingRectW', shrink.width, 100)
  check('fs.openingRectCX', shrink.x + shrink.width / 2, 210)

  // ---- 贴图动画路径（Swift L882-932）
  check('fs.smootherStep', smootherStep(0.5), 0.5)
  check('fs.smootherLow', smootherStep(-1), 0)
  check('fs.smootherHigh', smootherStep(2), 1)
  check('fs.slideLeft', stickerAnimationTransform('slideLeft', 0, { x: 0.5, y: 0.5 }, 0.4).offset.x, -1.35)
  check('fs.slideLeftEnd', stickerAnimationTransform('slideLeft', 1, { x: 0.5, y: 0.5 }, 0.4).offset.x, 0)
  check('fs.popStart', stickerAnimationTransform('pop', 0, { x: 0.5, y: 0.5 }, 0.4).scale, 0.72)
  check('fs.popEnd', stickerAnimationTransform('pop', 1, { x: 0.5, y: 0.5 }, 0.4).scale, 1)
  check('fs.fadeStill', stickerAnimationTransform('fade', 0, { x: 0.5, y: 0.5 }, 0.4).scale, 1)
  check('fs.wideTravel', Math.round(stickerAnimationTransform('slideLeft', 0, { x: 0.5, y: 0.5 }, 3).offset.x * 100) / 100, -2.06)

  // ---- 打码过渡进度（Swift L1089-1119）
  check('fs.overlayLinear', overlayEffectProgress({ startTime: 0, duration: 2 }, 'linear', 0.3, 0.3, 0.15), 0.5)
  check('fs.overlaySmooth', overlayEffectProgress({ startTime: 0, duration: 2 }, 'smooth', 0.3, 0.3, 0.15), 0.5)
  check('fs.overlayNone', overlayEffectProgress({ startTime: 0, duration: 2 }, 'none', 0.3, 0.3, 0.15), 1)
  check('fs.overlayZero', overlayEffectProgress({ startTime: 0, duration: 0 }, 'smooth', 0.3, 0.3, 0.1), 0)

  // ---- 屏幕框装饰（Swift L1121-1230）
  const geometry = {
    fittedRect: { x: 100, y: 100, width: 1720, height: 880 },
    baseRect: { x: 100, y: 100, width: 1720, height: 880 },
    finalRect: { x: 100, y: 100, width: 1720, height: 880 },
    manualScale: 1,
    manualOffset: { x: 0, y: 0 },
    rotationX: 0,
    rotationY: 0,
    rotationZ: 0,
    perspective: 0,
    projectionAnchor: { x: 0.5, y: 0.5 },
    baseCornerRadius: 24,
    baseBorderWidth: 0,
    finalCornerRadius: 24,
    finalBorderWidth: 0,
    zoom: { scale: 1, focus: { x: 0.5, y: 0.5 }, framingProgress: 0, targetScale: 1 },
    viewport: { scale: 1 },
  }
  const decoNone = screenDecoration({
    style: 'none', frameScale: 1, toolbarScale: 1,
    outerCornerRadius: null, contentCornerRadius: null, title: '', browserAddress: '',
    geometry, styleScale: 1,
  })
  check('fs.decoNone', decoNone.type, 'none')
  const decoWindow = screenDecoration({
    style: 'windowLight', frameScale: 1, toolbarScale: 0.9,
    outerCornerRadius: null, contentCornerRadius: null, title: 'DogSC', browserAddress: '',
    geometry, styleScale: 1,
  })
  check('fs.decoChrome', decoWindow.type, 'chrome')
  check('fs.decoKind', decoWindow.chrome.kind, 'window')
  check('fs.decoToolbarH', decoWindow.chrome.toolbarRect.height > 0, true)
  check('fs.decoOuterW', decoWindow.chrome.outerRect.width, 1720)
  check('fs.decoTitle', decoWindow.chrome.title, 'DogSC')
  check('fs.decoRadiusClamp', decoWindow.chrome.outerCornerRadius <= 160, true)
  check('fs.kindPhoneWide', screenChromeKindFor('devicePhone', { x: 0, y: 0, width: 900, height: 500 }), 'devicePhoneLandscape')
  check('fs.kindPhoneTall', screenChromeKindFor('devicePhone', { x: 0, y: 0, width: 500, height: 900 }), 'devicePhonePortrait')
  check('fs.kindBrowser', screenChromeKindFor('browserDark', { x: 0, y: 0, width: 500, height: 900 }), 'browser')

  // ---- 光标场景（Swift L1232-1282）
  const cursorMetrics = makeCursorAssetMetrics({
    hotspot: { x: 0, y: 0 },
    intrinsicSize: { width: 32, height: 32 },
    clickColor: HexColor.white,
  })
  const cursorScene = frameCursorScene({
    sample: {
      location: { x: 0.5, y: 0.5 },
      isClicking: false,
      clickPhase: null,
      rotationRadians: 0,
      recordedCursorAssetID: null,
    },
    project: baseProject,
    metrics: cursorMetrics,
    metricsByAssetID: {},
    screen: scene.screen,
    canvasSize: { width: 1920, height: 1080 },
  })
  check('fs.cursorAsset', cursorScene.assetID, 'system.arrow')
  check('fs.cursorAttach', cursorScene.attachment, 'screen')
  check('fs.cursorLocalX', cursorScene.normalizedScreenPosition.x, 0.5)
  check('fs.cursorShadow', cursorScene.shadow !== null, true)
  check('fs.cursorNoMetrics', frameCursorScene({
    sample: {
      location: { x: 0.5, y: 0.5 }, isClicking: false, clickPhase: null,
      rotationRadians: 0, recordedCursorAssetID: null,
    },
    project: baseProject,
    metrics: null,
    metricsByAssetID: {},
    screen: scene.screen,
    canvasSize: { width: 1920, height: 1080 },
  }), null)
  check('fs.cursorOutside', frameCursorScene({
    sample: {
      location: { x: 1.5, y: 0.5 }, isClicking: false, clickPhase: null,
      rotationRadians: 0, recordedCursorAssetID: null,
    },
    project: baseProject,
    metrics: cursorMetrics,
    metricsByAssetID: {},
    screen: scene.screen,
    canvasSize: { width: 1920, height: 1080 },
  }), null)

  // ---- refreshingCursor（Swift L449-487）：只刷新光标，保留视频帧相位
  const zoomTrack = makeZoomTrack(baseProject.timeline.zoomClips, 10)
  const refreshed = FrameSceneEvaluator.refreshingCursor({
    plan: latePlan,
    presentationTime: 1,
    project: baseProject,
    pointerTrack: null,
    cursorMetrics: null,
    zoomTrack,
  })
  check('fs.refreshTime', refreshed.presentationTime, 1)
  check('fs.refreshSceneTime', refreshed.scene.time, 0)
  check('fs.refreshNoCursor', refreshed.scene.cursor, null)
  check('fs.refreshOrder', refreshed.scene.layerOrder.join(','), 'background,screen')
}

runFrameSceneBatch()

// ---- 批次 8（RecorderCore 收官：ExportPolicy / 三个诊断 / ScreenMotionCreationStyle
//      / ProjectValidator / AutoZoomPlanner / EditorTimeline）----
function runRecorderCoreBatch() {
  const {
    requiredProjectMedia, exportVideoBitrate, EXPORT_AUDIO_BITRATE,
    makeRecordingPerformanceSample, summaryFromSample, summaryIncludingSample,
    makeRecordingPerformanceSummary,
    makeAudioCaptureDiagnostics, totalDroppedSampleBuffers, appendedSampleBuffersPerSecond,
    makeCameraCaptureDiagnostics, decodeCameraCaptureDiagnostics, encodeCameraCaptureDiagnostics,
    systemDroppedFrames, applicationDroppedFrames, receivedFramesPerSecond, appendedFramesPerSecond,
    screenMotionCreationStyleFromClip, makeScreenMotionCreationStyle,
    screenMotionCreationStyleIsValid, screenMotionClipFromStyle,
    ProjectValidationError, validateRecorderProject, validateCanvasStyle, validateCameraStyle,
    validateAudioStyle, validateCursorStyle, validateMotionStyle, validateZoomAnimationClip,
    validateProjectTimeline,
    makeAutoZoomAnimations, makeAutoZoomAnimationsFromClicks, repairingLegacyAutomaticAnimations,
    makePerClickLegacyAnimations, extendingAutomaticHoldsThroughPointerActivity,
    mergingConnectedAutomaticEnvelopes, orderedValidClicks, pointerClicks,
    spatialFocusGroups, spatialFocusGroupFocus, clippedZoomAnimations, clippedZoomKeyframes,
    makeAutoZoomKeyframes, makeAutoZoomKeyframesFromClicks,
    fitZoomAnimation, manualZoomAnimation, manualZoomRangeKeyframes, clampedTime, xPosition,
    zoomSegmentsFromAnimations, splitZoomAnimation, zoomSequenceIsValid, effectiveExitDuration,
    exitNormalizations, movingZoomAnimation, resizingZoomAnimation, zoomHitZone, motionHitZone,
    fitMotionTiming, motionReturnNormalizations, zoomSegmentsFromKeyframes,
    makeKeyframe, makePointerClick, makeTimelineZoomSegment, makeClip, makeTransitionTiming,
  } = m

  const tol = 1e-6
  const baseProject = {
    ...m.makeRecorderProject(),
    canvas: m.makeCanvasStyle(),
    camera: m.makeCameraStyle(),
    audio: m.makeAudioStyle(),
    cursorStyle: m.makeCursorStyle(),
    motion: m.makeMotionStyle(),
    openingSequence: m.makeOpeningSequence(),
    timeline: m.makeProjectTimeline(),
  }

  // ================================================ ExportPolicy
  check('ep.audioBitrate', EXPORT_AUDIO_BITRATE, 192000)
  check('ep.bitrate1080', exportVideoBitrate(1920, 1080, 60), 20736000)
  // 4K：像素数 ≥ 7M → 上限抬到 130 Mbps
  check('ep.bitrate4k', exportVideoBitrate(3840, 2160, 60), 82944000)
  // 1440p：上限 100 Mbps（82.9M/6 不触顶，但 1440p60 会）
  check('ep.bitrate1440p60', exportVideoBitrate(2560, 1440, 60), 36864000)
  // 触顶需要更高帧率：1440p120 → 73.7M 仍低于上限；4K120 → 165.9M 被 130M 截断
  check('ep.bitrate4k120Cap', exportVideoBitrate(3840, 2160, 120), 130000000)
  // 极小分辨率：12 Mbps 下限生效
  check('ep.bitrateFloor', exportVideoBitrate(100, 100, 60), 12000000)
  // frameRate 0 按 1 处理
  check('ep.bitrateZeroFps', exportVideoBitrate(1920, 1080, 0), 12000000)

  const required = requiredProjectMedia(baseProject)
  check('ep.reqScreen', required.screenVideo, true)
  check('ep.reqSystemAudio', required.systemAudio, true)
  // media 为 null → 相机与麦克风都不需要
  check('ep.reqCamera', required.cameraVideo, false)
  check('ep.reqMic', required.microphoneAudio, false)
  check('ep.reqBgImage', required.backgroundImage, false)
  check('ep.reqBgVideo', required.backgroundVideo, false)

  // 静音后系统声不再需要
  const mutedProject = { ...baseProject, audio: m.makeAudioStyle({ isSystemMuted: true }) }
  check('ep.reqMutedSystem', requiredProjectMedia(mutedProject).systemAudio, false)
  // 相机隐藏 → 不需要相机视频
  const hiddenCamera = { ...baseProject, camera: m.makeCameraStyle({ isHidden: true }) }
  check('ep.reqCameraHidden', requiredProjectMedia(hiddenCamera).cameraVideo, false)

  // ================================================ RecordingPerformanceDiagnostics
  const sample1 = makeRecordingPerformanceSample({
    elapsed: NaN,
    processCPUPercent: -5,
    systemCPUPercent: 120,
    processResidentBytes: 1024,
    thermalState: 'nominal',
  })
  check('perf.elapsedNaN', sample1.elapsed, 0)
  check('perf.cpuNegative', sample1.processCPUPercent, 0)
  check('perf.systemCpuClamped', sample1.systemCPUPercent, 100)
  check('perf.metalNull', sample1.processMetalAllocatedBytes, null)

  const sample2 = makeRecordingPerformanceSample({
    elapsed: 2,
    processCPUPercent: 55,
    systemCPUPercent: 30,
    processResidentBytes: 4096,
    processMetalAllocatedBytes: 8192,
    availableDiskBytes: 1000,
    thermalState: 'serious',
  })
  const sample3 = makeRecordingPerformanceSample({
    elapsed: 3,
    processCPUPercent: 40,
    systemCPUPercent: 20,
    processResidentBytes: 2048,
    processMetalAllocatedBytes: 16384,
    availableDiskBytes: 500,
    thermalState: 'fair',
  })
  const summary = makeRecordingPerformanceSummary([sample2, sample3])
  check('perf.count', summary.sampleCount, 2)
  check('perf.peakCpu', summary.peakProcessCPUPercent, 55)
  check('perf.peakResident', summary.peakProcessResidentBytes, 4096)
  check('perf.peakMetal', summary.peakProcessMetalAllocatedBytes, 16384)
  check('perf.minDisk', summary.minimumAvailableDiskBytes, 500)
  check('perf.worstThermal', summary.worstThermalState, 'serious')
  check('perf.emptyCount', makeRecordingPerformanceSummary([]).sampleCount, 0)
  check('perf.emptyThermal', makeRecordingPerformanceSummary([]).worstThermalState, 'unknown')

  // unknown 严重度 -1：不会覆盖已观测到的 nominal
  const withUnknown = summaryIncludingSample(summaryFromSample(sample1), {
    ...sample1, thermalState: 'unknown',
  })
  check('perf.unknownKeepsWorst', withUnknown.worstThermalState, 'nominal')
  check('perf.unknownCount', withUnknown.sampleCount, 2)

  // ================================================ AudioCaptureDiagnostics
  const audioDiag = makeAudioCaptureDiagnostics({
    receivedSampleBuffers: 100,
    appendedSampleBuffers: 90,
    ingressDrops: -3,
    writerBackpressureDrops: 4,
    invalidTimestampDrops: 1,
    elapsed: 2,
    maximumSampleInterval: NaN,
  })
  check('ad.ingressClamped', audioDiag.ingressDrops, 0)
  check('ad.maxIntervalNaN', audioDiag.maximumSampleInterval, 0)
  check('ad.totalDropped', totalDroppedSampleBuffers(audioDiag), 5)
  check('ad.perSecond', appendedSampleBuffersPerSecond(audioDiag), 45, tol)
  check(
    'ad.perSecondZero',
    appendedSampleBuffersPerSecond(makeAudioCaptureDiagnostics({
      receivedSampleBuffers: 10, appendedSampleBuffers: 10, elapsed: 0,
    })),
    0
  )

  // ================================================ CameraCaptureDiagnostics
  const camDiag = makeCameraCaptureDiagnostics({
    receivedFrames: 61,
    appendedFrames: 31,
    systemLateDrops: 2,
    systemOutOfBufferDrops: 1,
    systemDiscontinuityDrops: 0,
    systemUnknownDrops: 3,
    encoderBackpressureDrops: 5,
    nonMonotonicTimestampDrops: 1,
    normalizedFrames: 4,
    formatChanges: 1,
    initialWidth: 1920,
    initialHeight: 1080,
    finalWidth: 1280,
    finalHeight: 720,
    elapsed: 2,
    maximumFrameInterval: 0.05,
  })
  check('cd.systemDropped', systemDroppedFrames(camDiag), 6)
  check('cd.appDropped', applicationDroppedFrames(camDiag), 6)
  // (N-1)/elapsed
  check('cd.receivedFps', receivedFramesPerSecond(camDiag), 30, tol)
  check('cd.appendedFps', appendedFramesPerSecond(camDiag), 15, tol)
  // 单帧无法算区间
  check(
    'cd.singleFrameFps',
    receivedFramesPerSecond({ ...camDiag, receivedFrames: 1 }),
    0
  )
  // 旧清单缺字段 → 中性默认
  const legacyDiag = decodeCameraCaptureDiagnostics({
    receivedFrames: 10, appendedFrames: 9,
    systemLateDrops: 0, systemOutOfBufferDrops: 0,
    systemDiscontinuityDrops: 0, systemUnknownDrops: 0,
    encoderBackpressureDrops: 0, nonMonotonicTimestampDrops: 0,
    normalizedFrames: 0, formatChanges: 0,
    elapsed: 1, maximumFrameInterval: 0.1,
  })
  check('cd.legacyInvalidSample', legacyDiag.invalidSampleDrops, 0)
  check('cd.legacyInterruptions', legacyDiag.sessionInterruptionCount, 0)
  check('cd.legacyPixelFormat', legacyDiag.initialPixelFormat, null)
  // 编码：可空字段省略，非可空 0 保留
  const encoded = encodeCameraCaptureDiagnostics(legacyDiag)
  check('cd.encodeOmitNull', 'initialWidth' in encoded, false)
  check('cd.encodeKeepZero', encoded.sessionInterruptionCount, 0)
  check('cd.encodeInvalidSample', encoded.invalidSampleDrops, 0)

  // ================================================ ScreenMotionCreationStyle
  const motionTiming = makeTransitionTiming({
    startTime: 2, duration: 3, leadInDuration: 1.2, returnDuration: 0.4,
  })
  const motionClip = {
    id: 'mc1',
    timing: motionTiming,
    target: { position: { x: 0.3, y: 0.7 }, scale: 1.4, rotationX: 5, rotationY: -3, rotationZ: 2, perspective: 0.65 },
    focusEffect: null,
  }
  const creationStyle = screenMotionCreationStyleFromClip(motionClip)
  check('sms.leadIn', creationStyle.leadInDuration, 1.2, tol)
  // 手授意图优先：preferredReturnDuration 为 null 时回落到已生效值 0.4（> 0）
  check('sms.return', creationStyle.returnDuration, 0.4, tol)
  check('sms.targetX', creationStyle.target.position.x, 0.3, tol)
  check('sms.valid', screenMotionCreationStyleIsValid(creationStyle), true)
  check('sms.invalidScale', screenMotionCreationStyleIsValid({
    ...creationStyle, target: { ...creationStyle.target, scale: 0 },
  }), false)
  check('sms.invalidPosition', screenMotionCreationStyleIsValid({
    ...creationStyle, target: { ...creationStyle.target, position: { x: 1.4, y: 0.5 } },
  }), false)
  check('sms.invalidLeadIn', screenMotionCreationStyleIsValid({
    ...creationStyle, leadInDuration: 6,
  }), false)
  check('sms.invalidCurve', screenMotionCreationStyleIsValid({
    ...creationStyle, customCurve: { x1: NaN, y1: 0, x2: 1, y2: 1 },
  }), false)

  // clip(timing:)：进入按整段截断，回落取 min(样式, 旧值)
  const applied = screenMotionClipFromStyle(
    { ...creationStyle, leadInDuration: 2.5, returnDuration: 0.9 },
    makeTransitionTiming({ startTime: 0, duration: 1.0, leadInDuration: 0.5, returnDuration: 0.3 }),
    'mc2'
  )
  check('sms.clipLeadInClamped', applied.timing.leadInDuration, 1.0, tol)
  // min(0.9, 0.3) = 0.3 —— 样式不能把回落放大
  check('sms.clipReturnMin', applied.timing.returnDuration, 0.3, tol)
  check('sms.clipPreferredLeadIn', applied.timing.preferredLeadInDuration, 2.5, tol)
  check('sms.clipPreferredReturn', applied.timing.preferredReturnDuration, 0.9, tol)
  check('sms.clipOffset', applied.timing.leadInProgressOffset, 0)
  check('sms.clipId', applied.id, 'mc2')

  // ================================================ ProjectValidator
  validateCanvasStyle(m.makeCanvasStyle())
  passed++
  validateCameraStyle(m.makeCameraStyle())
  passed++
  validateAudioStyle(m.makeAudioStyle())
  passed++
  validateCursorStyle(m.makeCursorStyle())
  passed++
  validateMotionStyle(m.makeMotionStyle())
  passed++
  validateRecorderProject(baseProject)
  passed++

  const expectKind = (name, fn, kind) => {
    try {
      fn()
      failed++
      console.error(`FAIL ${name}: expected throw ${kind}`)
    } catch (error) {
      if (error instanceof ProjectValidationError && error.kind === kind) {
        passed++
      } else {
        failed++
        console.error(`FAIL ${name}: got ${error && error.kind ? error.kind : error}`)
      }
    }
  }
  expectKind('pv.canvasPadding', () => validateCanvasStyle(m.makeCanvasStyle({ padding: 2000 })), 'invalidCanvas')
  // make* 工厂本身会规范化（clamp crop / 截断 title），因此必须绕过工厂直接覆盖
  expectKind('pv.canvasCrop', () => validateCanvasStyle({
    ...m.makeCanvasStyle(), crop: { x: 0.5, y: 0, width: 0.8, height: 1 },
  }), 'invalidCanvas')
  expectKind('pv.canvasTitle', () => validateCanvasStyle({
    ...m.makeCanvasStyle(), screenFrameTitle: 'x'.repeat(121),
  }), 'invalidCanvas')
  expectKind('pv.cameraSize', () => validateCameraStyle(m.makeCameraStyle({ size: 0 })), 'invalidCamera')
  expectKind('pv.audioVolume', () => validateAudioStyle({ ...m.makeAudioStyle(), systemVolume: 1.5 }), 'invalidAudio')
  // motionTiltStrength 合法域是 2...4
  expectKind('pv.cursorTilt', () => validateCursorStyle({ ...m.makeCursorStyle(), motionTiltStrength: 5 }), 'invalidCursor')
  expectKind('pv.cursorSize', () => validateCursorStyle({ ...m.makeCursorStyle(), size: 0.1 }), 'invalidCursor')
  expectKind('pv.motionScale', () => validateMotionStyle(m.makeMotionStyle({ defaultZoomScale: 8 })), 'invalidMotion')
  expectKind('pv.motionSpring', () => validateMotionStyle(
    m.makeMotionStyle({ cursorSpringMass: 0 })
  ), 'invalidMotion')
  expectKind('pv.openingStagger', () => validateRecorderProject({
    ...baseProject,
    openingSequence: { ...m.makeOpeningSequence(), duration: 0.5, stagger: 1.0 },
  }), 'invalidOpening')
  expectKind('pv.openingOrder', () => validateRecorderProject({
    ...baseProject,
    openingSequence: { ...m.makeOpeningSequence(), elementOrder: ['屏幕'] },
  }), 'invalidOpening')

  // 重复 ID → duplicateZoomID
  const dupClip = makeClip({ id: 'z1', startTime: 0, endTime: 1, scale: 1.6 })
  expectKind('pv.duplicateZoom', () => validateProjectTimeline(
    m.makeProjectTimeline({ zoomClips: [dupClip, { ...dupClip }] })
  ), 'duplicateZoomID')
  // 重叠（间隙落在回落窗口内）→ overlappingZoom
  expectKind('pv.overlapZoom', () => validateProjectTimeline(
    m.makeProjectTimeline({
      zoomClips: [
        makeClip({ id: 'a', startTime: 0, endTime: 2, scale: 1.6, exitDuration: 0.7 }),
        makeClip({ id: 'b', startTime: 2.2, endTime: 4, scale: 1.6 }),
      ],
    })
  ), 'overlappingZoom')
  // 单个片段入口走同一套规则
  expectKind('pv.zoomClip', () => validateZoomAnimationClip({
    ...makeClip({ id: 'bad', startTime: 0, endTime: 1, scale: 1.6 }), scale: 0.5,
  }), 'invalidZoom')

  // ================================================ AutoZoomPlanner
  const click = (time, x, y) => makePointerClick(time, { x, y })
  const evMove = (time, x, y) => ({ time, location: { x, y }, kind: 'move', clickPhase: null, rotationRadians: 0, recordedCursorAssetID: null })

  // 单点击：start = t - 0.7*0.18，end = t + 0.9
  const single = makeAutoZoomAnimationsFromClicks([click(2, 0.5, 0.5)])
  check('az.singleCount', single.length, 1)
  check('az.singleStart', single[0].startTime, 2 - 0.126, tol)
  check('az.singleEnd', single[0].endTime, 2.9, tol)
  check('az.singleOrigin', single[0].origin, 'automatic')
  check('az.singleExit', single[0].exitDuration, 0.7, tol)
  check('az.singleScale', single[0].scale, 1.6, tol)
  // focus 按 safeInset=0.12 夹取
  const corner = makeAutoZoomAnimationsFromClicks([click(2, 0.02, 0.98)])
  check('az.focusClampedX', corner[0].focus.x, 0.12, tol)
  check('az.focusClampedY', corner[0].focus.y, 0.88, tol)

  // 同区域两点击（时间近 + 空间近）→ 一个焦点组
  const near = makeAutoZoomAnimationsFromClicks([click(2, 0.5, 0.5), click(2.3, 0.52, 0.51)])
  check('az.nearCount', near.length, 1)
  // 空间远（跨度 0.8 > visibleExtent*0.5=0.3125）→ 两个焦点组
  const far = makeAutoZoomAnimationsFromClicks([click(2, 0.1, 0.5), click(2.3, 0.9, 0.5)])
  check('az.farCount', far.length, 2)
  // 时间远（> clickGroupGap 1.4）→ 两个时间组
  const late = makeAutoZoomAnimationsFromClicks([click(2, 0.5, 0.5), click(5, 0.5, 0.5)])
  check('az.timeGapCount', late.length, 2)

  // 空间分组细节
  const groups = spatialFocusGroups([click(1, 0.2, 0.2), click(2, 0.3, 0.3), click(3, 0.9, 0.9)], 0.5, 0.5)
  check('az.groupCount', groups.length, 2)
  check('az.groupFocus', spatialFocusGroupFocus(groups[0]).x, 0.25, tol)

  // 乱序 / 非法时间
  check('az.orderedSorted', orderedValidClicks([click(3, 0, 0), click(1, 0, 0)])[0].time, 1)
  check('az.orderedFiltered', orderedValidClicks([click(-1, 0, 0), click(1, 0, 0)]).length, 1)
  const alreadyOrdered = [click(1, 0, 0), click(2, 0, 0)]
  check('az.orderedIdentity', orderedValidClicks(alreadyOrdered) === alreadyOrdered, true)

  // pointerClicks 只认左右键
  check('az.pointerClicks', pointerClicks([
    evMove(1, 0.1, 0.1),
    { ...evMove(2, 0.2, 0.2), kind: 'leftClick' },
    { ...evMove(3, 0.3, 0.3), kind: 'rightClick' },
  ]).length, 2)

  // 指针活动延长保持：点击后连续移动 → endTime 被拉长
  const extended = makeAutoZoomAnimations(
    [evMove(1.9, 0.5, 0.5), { ...evMove(2, 0.5, 0.5), kind: 'leftClick' }, evMove(2.5, 0.55, 0.55), evMove(3.0, 0.6, 0.6)],
  )
  check('az.activityExtended', extended[0].endTime > 2.9, true)
  // settleHold 0.55：3.0 + 0.55 = 3.55
  check('az.activityEnd', extended[0].endTime, 3.55, tol)

  // 折叠：首尾相接、同 scale / easing 的自动片段合一
  const merged = mergingConnectedAutomaticEnvelopes([
    makeClip({ id: 'm1', startTime: 0, endTime: 2, scale: 1.6, origin: 'automatic', easing: '弹簧', exitDuration: 0 }),
    makeClip({ id: 'm2', startTime: 2, endTime: 4, scale: 1.6, origin: 'automatic', easing: '弹簧', exitDuration: 0.5 }),
  ])
  check('az.mergedCount', merged.length, 1)
  check('az.mergedEnd', merged[0].endTime, 4, tol)
  check('az.mergedExit', merged[0].exitDuration, 0.5, tol)
  // 手动片段不折叠
  check('az.mergedManual', mergingConnectedAutomaticEnvelopes([
    makeClip({ id: 'm3', startTime: 0, endTime: 2, scale: 1.6, origin: 'automatic', exitDuration: 0 }),
    makeClip({ id: 'm4', startTime: 2, endTime: 4, scale: 1.6, origin: 'manual' }),
  ]).length, 2)

  // 裁剪：末段夹到时长、退出收缩
  const clipped = clippedZoomAnimations(
    [makeClip({ id: 'c1', startTime: 0, endTime: 5, scale: 1.6, exitDuration: 0.7 })],
    3
  )
  check('az.clipEnd', clipped[0].endTime, 3, tol)
  check('az.clipExit', clipped[0].exitDuration, 0, tol)
  check('az.clipBeyond', clippedZoomAnimations(
    [makeClip({ id: 'c2', startTime: 10, endTime: 12, scale: 1.6 })], 3
  ).length, 0)
  check('az.clipInvalidDuration', clippedZoomAnimations([], 0).length, 0)

  // 关键帧裁剪：在裁点补一个采样帧
  const clippedFrames = clippedZoomKeyframes(
    [makeKeyframe({ time: 0, scale: 1, focus: { x: 0.5, y: 0.5 } }),
     makeKeyframe({ time: 5, scale: 1.6, focus: { x: 0.5, y: 0.5 } })],
    3,
    m.makeMotionStyle()
  )
  check('az.clipFramesTail', clippedFrames[clippedFrames.length - 1].time, 3, tol)
  check('az.clipFramesCount', clippedFrames.length, 2)

  // 旧版关键帧：单点击组 → 初始帧 + start/zoomed/release/return = 5
  const legacyFrames = makeAutoZoomKeyframesFromClicks([click(2, 0.5, 0.5)])
  check('az.legacyFrameCount', legacyFrames.length, 5)
  check('az.legacyStart', legacyFrames[1].time, 2 - 0.42 * 0.18, tol)
  check('az.legacyZoomed', legacyFrames[2].time, 2 - 0.42 * 0.18 + 0.42, tol)
  // release = max(t + hold, zoomed + hold)；zoomed 更晚时以 zoomed 为准
  check('az.legacyRelease', legacyFrames[3].time, 2 - 0.42 * 0.18 + 0.42 + 0.9, tol)
  check('az.legacyReturnScale', legacyFrames[4].scale, 1)

  // 一点击一片段的历史配方
  const perClick = makePerClickLegacyAnimations([click(2, 0.5, 0.5)])
  check('az.perClickCount', perClick.length, 1)
  check('az.perClickStart', perClick[0].startTime, 2 - 0.42 * 0.18, tol)
  check('az.perClickEnd', perClick[0].endTime, 2.9, tol)

  // 修复入口：只认纯自动轨
  const manualTrack = [makeClip({ id: 'x1', startTime: 0, endTime: 1, scale: 1.6, origin: 'manual' })]
  check('az.repairSkipsManual', repairingLegacyAutomaticAnimations(manualTrack, []).length, 1)
  check('az.repairEmpty', repairingLegacyAutomaticAnimations([], []).length, 0)
  // 当前规划器输出的轨道被识别 → 折叠（结果仍为 1 段）
  const currentTrack = makeAutoZoomAnimationsFromClicks([click(2, 0.5, 0.5)])
  const repaired = repairingLegacyAutomaticAnimations(currentTrack, [], { easing: '弹簧' })
  check('az.repairRecognized', repaired.length, 1)
  check('az.repairEasing', repaired[0].easing, '弹簧')

  // ================================================ EditorTimeline
  check('et.clampedTime', clampedTime(50, 100, 10), 5, tol)
  check('et.clampedTimeOutOfRange', clampedTime(200, 100, 10), 10, tol)
  check('et.clampedTimeZeroWidth', clampedTime(50, 0, 10), 0)
  check('et.xPosition', xPosition(5, 100, 10), 50, tol)
  check('et.xPositionZeroDuration', xPosition(5, 100, 0), 0)

  // 空轨道拟合
  const fitted = fitZoomAnimation({ start: 1, end: 2, animations: [], duration: 10 })
  check('et.fitStart', fitted.startTime, 1, tol)
  check('et.fitEnd', fitted.endTime, 2, tol)
  check('et.fitOrigin', fitted.origin, 'automatic')
  check('et.fitExit', fitted.exitDuration, 0.7, tol)
  check('et.fitPreferredEnter', fitted.preferredEnterDuration, 0.7, tol)
  // 点击（start == end）：默认 1.5s
  const clickFit = fitZoomAnimation({ start: 1, end: 1, animations: [], duration: 10 })
  check('et.fitClickLength', clickFit.endTime - clickFit.startTime, 1.5, tol)
  // 起点落入前段回落窗口「洞口」→ 吸到相接
  const neighbourClip = makeClip({ id: 'n1', startTime: 0, endTime: 2, scale: 1.6, exitDuration: 0.7 })
  const holeFit = fitZoomAnimation({
    start: 2.3, end: 3.3, animations: [neighbourClip], duration: 10,
  })
  // 起点被吸到相接处（lowerTouch=2），长度不变 → 终点随之前移
  check('et.fitHoleStart', holeFit.startTime, 2, tol)
  check('et.fitHoleEnd', holeFit.endTime, 3, tol)
  // 起点已让开回落窗口 → 保持原样
  const clearFit = fitZoomAnimation({
    start: 3, end: 4, animations: [neighbourClip], duration: 10,
  })
  check('et.fitClearStart', clearFit.startTime, 3, tol)
  // 完全没有空隙 → null
  const fullClip = makeClip({ id: 'n2', startTime: 0, endTime: 10, scale: 1.6 })
  check('et.fitNoRoom', fitZoomAnimation({
    start: 4, end: 5, animations: [fullClip], duration: 10,
  }), null)
  check('et.fitInvalidDuration', fitZoomAnimation({
    start: 1, end: 2, animations: [], duration: 0,
  }), null)

  // 手动画笔
  const manual = manualZoomAnimation({ start: 1, end: 3, duration: 10 })
  check('et.manualOrigin', manual.origin, 'manual')
  check('et.manualEnd', manual.endTime, 3, tol)
  // 极短拖动 → 按点击处理，最短 0.24
  const manualTiny = manualZoomAnimation({ start: 1, end: 1.01, duration: 10 })
  check('et.manualTinyEnd', manualTiny.endTime, 1 + Math.min(1.5, Math.max(10 * 0.2, 0.6)), tol)
  const manualFrames = manualZoomRangeKeyframes({ start: 1, end: 4, duration: 10 })
  check('et.manualFramesCount', manualFrames.length, 4)
  check('et.manualFramesOrigin', manualFrames[0].origin, 'manual')
  // transition = min(0.28, 3*0.3) = 0.28
  check('et.manualFramesIn', manualFrames[1].time, 1.28, tol)
  check('et.manualFramesOut', manualFrames[2].time, 3.72, tol)

  // 段表
  const segs = zoomSegmentsFromAnimations(
    [makeClip({ id: 's1', startTime: 1, endTime: 3, scale: 1.6 })], 10
  )
  check('et.segCount', segs.length, 1)
  check('et.segRepresentative', segs[0].representativeKeyframeID, 's1')
  // 超出时长的段被夹取
  const segsClamped = zoomSegmentsFromAnimations(
    [makeClip({ id: 's2', startTime: 1, endTime: 20, scale: 1.6 })], 10
  )
  check('et.segClampedEnd', segsClamped[0].endTime, 10, tol)
  // 退化段（时长 ≤ 0）被丢弃
  check('et.segDegenerate', zoomSegmentsFromAnimations(
    [makeClip({ id: 's3', startTime: 1, endTime: 1, scale: 1.6 })], 10
  ).length, 0)

  // 拆分
  const splitSource = makeClip({ id: 'sp', startTime: 0, endTime: 2, scale: 1.6 })
  const halves = splitZoomAnimation(splitSource, 1)
  check('et.splitLeftEnd', halves[0].endTime, 1, tol)
  check('et.splitLeftExit', halves[0].exitDuration, 0, tol)
  check('et.splitRightStart', halves[1].startTime, 1, tol)
  check('et.splitRightNewID', halves[1].id !== splitSource.id, true)
  // 右段至少 0.15 的交接时长
  check('et.splitRightEnter', halves[1].enterDuration, 0.7, tol)
  check('et.splitTooShort', splitZoomAnimation(splitSource, 0.05), null)

  // 邻接合法性
  const prevClip = makeClip({ id: 'p1', startTime: 0, endTime: 2, scale: 1.6, exitDuration: 0.7 })
  check('et.adjTouching', zoomSequenceIsValid(prevClip, makeClip({ id: 'p2', startTime: 2, endTime: 3, scale: 1.6 })), true)
  check('et.adjCleared', zoomSequenceIsValid(prevClip, makeClip({ id: 'p3', startTime: 2.7, endTime: 3, scale: 1.6 })), true)
  check('et.adjInHole', zoomSequenceIsValid(prevClip, makeClip({ id: 'p4', startTime: 2.3, endTime: 3, scale: 1.6 })), false)
  check('et.adjOverlap', zoomSequenceIsValid(prevClip, makeClip({ id: 'p5', startTime: 1.9, endTime: 3, scale: 1.6 })), false)
  check('et.effectiveExit', effectiveExitDuration(prevClip, 1.2), 0.7, tol)
  const zeroExit = makeClip({ id: 'p6', startTime: 0, endTime: 1, scale: 1.6, exitDuration: 0 })
  check('et.effectiveExitDefault', effectiveExitDuration(zeroExit, 1.2), 1.2, tol)

  // 移动：单片段自由平移
  const moved = movingZoomAnimation(
    makeClip({ id: 'mv', startTime: 1, endTime: 2, scale: 1.6 }), 3, [], 10
  )
  check('et.moveTo', moved.startTime, 3, tol)
  check('et.moveKeepsDuration', moved.endTime - moved.startTime, 1, tol)
  // 被前段回落窗口挡住 → 吸附到合法位置
  const movedIntoHole = movingZoomAnimation(
    makeClip({ id: 'mv2', startTime: 5, endTime: 6, scale: 1.6 }),
    2.2,
    [makeClip({ id: 'pp', startTime: 0, endTime: 2, scale: 1.6, exitDuration: 0.7 })],
    10
  )
  check('et.moveSnapped', movedIntoHole.startTime, 2, tol)

  // 调整右端
  const resized = resizingZoomAnimation({
    animation: makeClip({ id: 'rs', startTime: 1, endTime: 2, scale: 1.6 }),
    proposedEnd: 5,
    animations: [],
    duration: 10,
  })
  check('et.resizeEnd', resized.endTime, 5, tol)
  // 最短时长保护
  const resizedTiny = resizingZoomAnimation({
    animation: makeClip({ id: 'rs2', startTime: 1, endTime: 3, scale: 1.6 }),
    proposedEnd: 1.02,
    animations: [],
    duration: 10,
  })
  check('et.resizeMinimum', resizedTiny.endTime, 1.16, tol)

  // 命中测试
  const hitSegs = [makeTimelineZoomSegment({
    id: 'h1', startTime: 0, endTime: 5, scale: 1.6, origin: 'automatic', representativeKeyframeID: 'h1',
  })]
  check('et.hitEmptyOutsideBar', zoomHitZone({
    x: 10, y: 2, segments: hitSegs, width: 100, duration: 10, selectedID: null, hoveredID: null,
  }).kind, 'empty')
  check('et.hitMove', zoomHitZone({
    x: 10, y: 28, segments: hitSegs, width: 100, duration: 10, selectedID: null, hoveredID: null,
  }).kind, 'move')
  // 选中后靠近左端 → leading 手柄
  const leadingHit = zoomHitZone({
    x: 2, y: 28, segments: hitSegs, width: 100, duration: 10, selectedID: 'h1', hoveredID: null,
  })
  check('et.hitLeadingKind', leadingHit.kind, 'resize')
  check('et.hitLeadingSide', leadingHit.leading, true)
  // 靠近右端（段宽 50，右端 50）→ trailing 手柄
  const trailingHit = zoomHitZone({
    x: 48, y: 28, segments: hitSegs, width: 100, duration: 10, selectedID: null, hoveredID: 'h1',
  })
  check('et.hitTrailingSide', trailingHit.leading, false)
  // 空白处（段外）→ empty
  check('et.hitOutsideSegment', zoomHitZone({
    x: 80, y: 28, segments: hitSegs, width: 100, duration: 10, selectedID: null, hoveredID: null,
  }).kind, 'empty')

  // 运动命中（tuple 版）
  const motionItems = [{ id: 'mo1', timing: makeTransitionTiming({ startTime: 0, duration: 2 }) }]
  check('et.motionHitMove', motionHitZone({
    x: 10, y: 23, timings: motionItems, width: 100, duration: 10, selectedID: null, hoveredID: null,
  }).kind, 'move')
  // trackHeight 46 / barHeight 36 → bar 在 y ∈ [5, 41]
  check('et.motionHitOutside', motionHitZone({
    x: 10, y: 2, timings: motionItems, width: 100, duration: 10, selectedID: null, hoveredID: null,
  }).kind, 'empty')

  // 运动创建拟合
  const fittedTiming = fitMotionTiming({
    start: 1, end: 2, timings: [], duration: 10, returnDuration: 0.6,
  })
  check('et.fitMotionStart', fittedTiming.startTime, 1, tol)
  check('et.fitMotionDuration', fittedTiming.duration, 1, tol)
  // leadInDuration 默认整段
  check('et.fitMotionLeadIn', fittedTiming.leadInDuration, 1, tol)
  check('et.fitMotionReturn', fittedTiming.returnDuration, 0.6, tol)
  const fittedMotionClick = fitMotionTiming({
    start: 1, end: 1, timings: [], duration: 10, returnDuration: 0.6,
  })
  check('et.fitMotionClickLength', fittedMotionClick.duration, Math.min(1.2, Math.max(10 * 0.15, 0.5)), tol)
  // 间隙不足 0.16 → null
  check('et.fitMotionNoRoom', fitMotionTiming({
    start: 1, end: 2, timings: [makeTransitionTiming({ startTime: 0, duration: 10 })],
    duration: 10, returnDuration: 0.6,
  }), null)

  // 运动回落归一
  const returnPatches = motionReturnNormalizations(
    'r1',
    [
      { id: 'r1', timing: makeTransitionTiming({ startTime: 0, duration: 2, returnDuration: 0 }) },
      { id: 'r2', timing: makeTransitionTiming({ startTime: 2.5, duration: 1, returnDuration: 0 }) },
    ],
    0.7
  )
  check('et.returnPatchCount', returnPatches.length, 1)
  check('et.returnPatchId', returnPatches[0].id, 'r1')
  // 剩余间隙 0.5 < 默认回落 0.7 → 封顶到 0.5
  check('et.returnPatchDuration', returnPatches[0].timing.returnDuration, 0.5, tol)

  // 缩放退出归一
  const exitPatches = exitNormalizations(
    'e1',
    [
      makeClip({ id: 'e1', startTime: 0, endTime: 2, scale: 1.6, exitDuration: 0 }),
      makeClip({ id: 'e2', startTime: 2.5, endTime: 4, scale: 1.6 }),
    ],
    0.7
  )
  check('et.exitPatchCount', exitPatches.length, 1)
  check('et.exitPatchDuration', exitPatches[0].exitDuration, 0.5, tol)

  // 关键帧 → 段表
  const kfSegs = zoomSegmentsFromKeyframes(
    [
      makeKeyframe({ time: 0, scale: 1, focus: { x: 0.5, y: 0.5 } }),
      makeKeyframe({ time: 1, scale: 1.6, focus: { x: 0.5, y: 0.5 } }),
      makeKeyframe({ time: 3, scale: 1.6, focus: { x: 0.5, y: 0.5 } }),
      makeKeyframe({ time: 4, scale: 1, focus: { x: 0.5, y: 0.5 } }),
    ],
    10
  )
  check('et.kfSegCount', kfSegs.length, 1)
  // 段起点取前一个关键帧（开始爬升处）
  check('et.kfSegStart', kfSegs[0].startTime, 0, tol)
  check('et.kfSegEnd', kfSegs[0].endTime, 4, tol)
  check('et.kfSegScale', kfSegs[0].scale, 1.6, tol)
  check('et.kfSegEasing', kfSegs[0].easing, '三次方缓动')
  check('et.kfSegEnter', kfSegs[0].enterDuration, 0.55, tol)
  // 手动关键帧 → 段 origin 升级为 manual
  const manualKfSegs = zoomSegmentsFromKeyframes(
    [
      makeKeyframe({ time: 0, scale: 1, focus: { x: 0.5, y: 0.5 } }),
      makeKeyframe({ time: 1, scale: 2, focus: { x: 0.5, y: 0.5 }, origin: 'manual' }),
      makeKeyframe({ time: 2, scale: 1, focus: { x: 0.5, y: 0.5 } }),
    ],
    10
  )
  check('et.kfManualOrigin', manualKfSegs[0].origin, 'manual')
}

runRecorderCoreBatch()

// ---- 批次 9（时间线几何 / 磁吸 / 手授顺序 / 交互纯决策）----
function runTimelineGeometryBatch() {
  const {
    CLIP_CONTENT_INSET, CLIP_WAVEFORM_BAND_FRACTION, clipInteractionRange, clipWaveformBand,
    rulerMajorStep, nextFinerRulerStep, rulerScaleLayers, rulerVisibleTicks, rulerLabel,
    timelineGeometry, timelineViewportHeight, timelineDocumentHeight, timelineFrameDuration,
    snappedToProjectFrame, snappedTimelineTime, snappedEditableTime, steppedTimelineTime,
    EditorTimelineMagneticSnap, magneticTargets, magneticDelta,
    normalizeZoomClipOrder, normalizeScreenMotionClipOrder, normalizeCameraMotionClipOrder,
    PrimarySegmentReorderDraft, makePrimarySegmentTrimDraft,
    primaryLeadingGap, primaryTrailingGap, primarySegmentJunctions, junctionID,
  junctionHasRemovedSourceGap, primaryDisplaySegments,
    primaryTrimDraftOrigin, primarySnappedCutX, trimOutputTimeFromTranslation, trimPreviewTime,
    trimOutputTimeFromPointerX, EditorTimelineZoomAnchor,
    EDITOR_TIMELINE_MINIMUM_ZOOM, EDITOR_TIMELINE_MAXIMUM_ZOOM, clampedTimelineZoom,
    timelineZoomTargetFromWheel, EditorTimelineZoomInputCoalescer, timelineZoomTargetScrollOffset,
    fallbackTimelineZoomViewportX, overlayMoveActionName, overlayResizeActionName,
    primarySegmentIDFromSelection, primarySegmentIDs, reconcilingPrimarySelection,
    timelineDeleteTarget, timelineSplitTarget, timelineSelectionRevealTime,
    gestureSeeksDuringDrag, gestureIntentEquals, EditorTimelineGestureOwnership,
    TimelineMap, makeClip, makeTransitionTiming, makeRecordingSegment, makeProjectTimeline,
    makeRecorderProject, makeCanvasStyle, makeCameraStyle, makeAudioStyle, makeCursorStyle,
    makeMotionStyle, makeOpeningSequence,
  } = m

  const tol = 1e-6
  const mapWith = (segments) =>
    new TimelineMap({ kind: 'edited', segments }, 10)

  // ================================================ EditorTimelineClipGeometry
  check('geo.inset', CLIP_CONTENT_INSET, 3)
  check('geo.bandFraction', CLIP_WAVEFORM_BAND_FRACTION, 0.26)
  const range = clipInteractionRange(100, 500, { start: 0, end: 200 })
  check('geo.rangeStart', range.start, 0)
  check('geo.rangeEnd', range.end, 100)
  const rangeInside = clipInteractionRange(0, 500, { start: 120, end: 200 })
  check('geo.rangeInsideStart', rangeInside.start, 120)
  check('geo.rangeInsideEnd', rangeInside.end, 200)
  // 文档范围完全在片段右侧 → 空区间（start == end）
  const rangeBeyond = clipInteractionRange(0, 400, { start: 600, end: 800 })
  check('geo.rangeBeyond', rangeBeyond.start, 400)
  check('geo.rangeBeyondEnd', rangeBeyond.end, 400)
  const band = clipWaveformBand({ x: 10, y: 20, width: 200, height: 100 })
  // content 高 94，band 高 24.44，贴底
  check('geo.bandX', band.x, 10)
  check('geo.bandWidth', band.width, 200)
  check('geo.bandHeight', band.height, 94 * 0.26, tol)
  check('geo.bandY', band.y, 20 + 3 + 94 - 94 * 0.26, tol)

  // ================================================ 标尺
  // 60s 落在 600pt：每 128pt 一格 → raw 12.8s → 1/2/5 取 20
  check('geo.majorStep', rulerMajorStep(60, 600), 20)
  check('geo.majorStepInvalid', rulerMajorStep(0, 600), 1)
  check('geo.nextFiner20', nextFinerRulerStep(20), 10)
  check('geo.nextFiner10', nextFinerRulerStep(10), 5)
  check('geo.nextFiner5', nextFinerRulerStep(5), 2)
  check('geo.nextFiner2', nextFinerRulerStep(2), 1)
  check('geo.nextFinerInvalid', nextFinerRulerStep(0), 0.5)

  // 交叉淡化两端
  // rawStep 正好等于 coarseStep（60s / 3 格）→ 进度 0 → 只用粗层
  const layersCoarse = rulerScaleLayers(60, 384)
  check('geo.layersCoarseCount', layersCoarse.length, 1)
  check('geo.layersCoarseStep', layersCoarse[0].majorStep, 20)
  // 进度落在中间 → 两层同时存在且不透明度互补
  const layersMid = rulerScaleLayers(60, 750)
  check('geo.layersMidCount', layersMid.length, 2)
  check('geo.layersMidSum', layersMid[0].opacity + layersMid[1].opacity, 1, tol)
  check('geo.layersMidFine', layersMid[1].majorStep, 10)
  check('geo.layersInvalid', rulerScaleLayers(0, 600).length, 0)

  // 视口内刻度：60s / 600pt，major 20s → minor 10s
  const ticks = rulerVisibleTicks({
    majorStep: 20, duration: 60, width: 600, visibleRange: { start: 0, end: 600 }, guardBand: 0,
  })
  check('geo.ticksFirst', ticks[0].time, 0)
  check('geo.ticksFirstMajor', ticks[0].isMajor, true)
  // 每 10s 一个次刻度，主刻度在偶数索引
  check('geo.ticksStep', ticks[1].time, 10)
  check('geo.ticksMinor', ticks[1].isMajor, false)
  check('geo.ticksLastAtMostDuration', ticks[ticks.length - 1].time <= 60, true)
  // 视口收窄后刻度数显著减少
  const narrowTicks = rulerVisibleTicks({
    majorStep: 20, duration: 60, width: 600, visibleRange: { start: 200, end: 300 }, guardBand: 0,
  })
  check('geo.ticksNarrowFewer', narrowTicks.length < ticks.length, true)
  check('geo.ticksGuarded', rulerVisibleTicks({
    majorStep: 20, duration: 60, width: 600, visibleRange: { start: 200, end: 300 }, guardBand: 80,
  }).length, narrowTicks.length + 2)

  // 标签：整秒省略百分秒
  check('geo.label18', rulerLabel(18), '0:18')
  check('geo.label18_5', rulerLabel(18.5), '0:18.50')
  check('geo.labelZero', rulerLabel(0), '0:00')
  check('geo.labelNegative', rulerLabel(-5), '0:00')
  check('geo.labelOverMinute', rulerLabel(125.25), '2:05.25')

  // ================================================ 行高几何
  const fullVisibility = {
    showsZoomTimeline: true,
    showsCameraSyncTimeline: true,
    showsScreenMotionTimeline: true,
    showsCameraMotionTimeline: true,
    showsOverlayTimeline: true,
    overlayTimelineRowCount: 2,
  }
  const geoRegular = timelineGeometry({ compact: false }, fullVisibility, false)
  check('geo.rulerHeight', geoRegular.timelineRulerHeight, 32)
  check('geo.primaryVideo', geoRegular.primaryVideoHeight, 64)
  check('geo.primaryLine', geoRegular.primaryTimelineHeight, 76)
  check('geo.cameraSync', geoRegular.cameraSyncTimelineHeight, 62)
  check('geo.motion', geoRegular.motionTimelineHeight, 44)
  check('geo.overlayRows', geoRegular.overlayTimelineHeight, 2 * 34 + 16)
  // 32 + 76 + 44 + 62 + 44 + 44 + 84
  check('geo.canvasHeight', geoRegular.timelineCanvasHeight, 32 + 76 + 44 + 62 + 44 + 44 + 84)
  check('geo.labelWidth', geoRegular.timelineLabelWidth, 156)
  check('geo.labelWidthCollapsed', timelineGeometry({ compact: false }, fullVisibility, true).timelineLabelWidth, 52)

  const geoCompact = timelineGeometry({ compact: true }, fullVisibility, false)
  check('geo.compactRuler', geoCompact.timelineRulerHeight, 28)
  check('geo.compactVideo', geoCompact.primaryVideoHeight, 52)
  check('geo.compactMotion', geoCompact.motionTimelineHeight, 40)
  check('geo.compactLabel', geoCompact.timelineLabelWidth, 128)
  // 轨道全部隐藏时只剩标尺 + 主轨
  const geoBare = timelineGeometry({ compact: false }, {
    showsZoomTimeline: false,
    showsCameraSyncTimeline: false,
    showsScreenMotionTimeline: false,
    showsCameraMotionTimeline: false,
    showsOverlayTimeline: false,
    overlayTimelineRowCount: 0,
  }, false)
  check('geo.bareCanvas', geoBare.timelineCanvasHeight, 32 + 76)
  // 叠加轨至少 1 行高
  check('geo.overlayMinimum', geoBare.overlayTimelineHeight, Math.max(34 + 16, 44))

  check('geo.viewportMin', timelineViewportHeight(10, geoRegular), 80)
  // 面板 400：400 - 44 - 20 - 1 = 335 > 80
  check('geo.viewportNormal', timelineViewportHeight(400, geoRegular), 400 - 44 - 20 - 1)
  check('geo.documentHeight', timelineDocumentHeight(400, geoRegular),
    Math.max(geoRegular.timelineCanvasHeight, 400 - 65))

  // ================================================ 帧吸附
  check('geo.frameDuration', timelineFrameDuration(60), 1 / 60, tol)
  check('geo.frameDurationGuard', timelineFrameDuration(0), 1)
  check('geo.snappedFrame', snappedToProjectFrame(1.01, 1 / 60), Math.round(1.01 * 60) / 60, tol)
  check('geo.snappedFrameNaN', snappedToProjectFrame(NaN, 1 / 60), 0)

  // 首/尾半帧归到精确端点（保留非整数帧的媒体时长）
  check('geo.snappedTimelineHead', snappedTimelineTime(0.005, 10.008, 1 / 60), 0)
  check('geo.snappedTimelineTail', snappedTimelineTime(10.006, 10.008, 1 / 60), 10.008)
  check('geo.snappedTimelineMid', snappedTimelineTime(5.008, 10, 1 / 60), Math.round(5.008 * 60) / 60, tol)
  check('geo.snappedTimelineClamp', snappedTimelineTime(99, 10, 1 / 60), 10)

  check('geo.snappedEditableLower', snappedEditableTime(2.004, 2, 8, 1 / 60), 2)
  check('geo.snappedEditableUpper', snappedEditableTime(7.999, 2, 8, 1 / 60), 8)
  check('geo.stepped', steppedTimelineTime(1, 3, 1 / 30), 1 + 3 / 30, tol)

  // ================================================ 手授顺序归一
  const orderedClips = [
    makeClip({ id: 'a', startTime: 1, endTime: 2, scale: 1.6 }),
    makeClip({ id: 'b', startTime: 3, endTime: 4, scale: 1.6 }),
  ]
  const orderedResult = normalizeZoomClipOrder(orderedClips)
  check('order.identity', orderedResult.items === orderedClips, true)
  check('order.noSort', orderedResult.didSort, false)
  const inverted = [
    makeClip({ id: 'c', startTime: 5, endTime: 6, scale: 1.6 }),
    makeClip({ id: 'd', startTime: 2, endTime: 3, scale: 1.6 }),
  ]
  const invertedResult = normalizeZoomClipOrder(inverted)
  check('order.sorted', invertedResult.didSort, true)
  check('order.sortedFirst', invertedResult.items[0].id, 'd')
  // 起点相同按 id 字典序，保证确定性
  const tie = normalizeZoomClipOrder([
    makeClip({ id: 'z9', startTime: 1, endTime: 2, scale: 1.6 }),
    makeClip({ id: 'a1', startTime: 1, endTime: 2, scale: 1.6 }),
  ])
  check('order.tieByID', tie.items[0].id, 'a1')
  check('order.empty', normalizeZoomClipOrder([]).didSort, false)
  check('order.single', normalizeZoomClipOrder([orderedClips[0]]).didSort, false)
  // 运动轨同规则
  const motionTie = normalizeScreenMotionClipOrder([
    { id: 'mb', timing: makeTransitionTiming({ startTime: 2, duration: 1 }), target: { position: { x: 0.5, y: 0.5 }, scale: 1, rotationX: 0, rotationY: 0, rotationZ: 0, perspective: 0.65 } },
    { id: 'ma', timing: makeTransitionTiming({ startTime: 1, duration: 1 }), target: { position: { x: 0.5, y: 0.5 }, scale: 1, rotationX: 0, rotationY: 0, rotationZ: 0, perspective: 0.65 } },
  ])
  check('order.motionSorted', motionTie.items[0].id, 'ma')
  check('order.cameraEmpty', normalizeCameraMotionClipOrder([]).didSort, false)

  // ================================================ 磁吸
  const snap = new EditorTimelineMagneticSnap()
  const targets = () => [0, 5, 10]
  // 指针 4.95 落在 5 的 7pt 捕获内（10pt/s → capture 0.7s）
  check('snap.capture', snap.resolve(4.95, [0], 10, { targets }), 5, tol)
  check('snap.targetTime', snap.targetTime, 5)
  // 已吸住：指针微抖仍输出同一个吸附目标
  check('snap.held', snap.resolve(5.05, [0], 10, { targets }), 5, tol)
  // 超出 14pt 脱开半径（1.4s）→ 松开
  check('snap.escape', snap.resolve(6.6, [0], 10, { targets }), 6.6, tol)
  check('snap.released', snap.targetTime, null)
  // 初始边缘被屏蔽：起点就在 5 上时不吸自己
  const selfSnap = new EditorTimelineMagneticSnap()
  check('snap.selfSuppressed', selfSnap.resolve(5.0, [0], 10, { targets, initial: [5] }), 5, tol)
  check('snap.selfNoTarget', selfSnap.targetTime, null)
  // Shift 临时跳过
  check('snap.skip', snap.resolve(4.95, [0], 10, { targets, skipRequested: true }), 4.95, tol)
  // validate：合法落点没走到目标 → 释放
  const validated = new EditorTimelineMagneticSnap()
  validated.resolve(4.95, [0], 10, { targets })
  validated.validate([4.0])
  check('snap.validateReleased', validated.targetTime, null)
  const kept = new EditorTimelineMagneticSnap()
  kept.resolve(4.95, [0], 10, { targets })
  kept.validate([5.0])
  check('snap.validateKept', kept.targetTime, 5)
  // reset 清空候选缓存
  kept.reset()
  check('snap.reset', kept.targetTime, null)
  // 非法比例尺直接返回原值
  check('snap.invalidScale', new EditorTimelineMagneticSnap().resolve(1, [0], 0, { targets }), 1)
  // 移动模式两端参与：终点被吸到 10
  const moveSnap = new EditorTimelineMagneticSnap()
  const moved = moveSnap.resolve(8.95, [0, 1], 10, { targets })
  check('snap.offsetEdge', moved, 9, tol)
  check('snap.offsetTarget', moveSnap.targetTime, 10)

  // magneticTargets：端点收集 + 排除 + scrub
  const targetList = magneticTargets({
    duration: 20,
    primarySegments: [{ id: 'p1', outputStart: 0, outputDuration: 5 }],
    zoomClips: [{ id: 'z1', startTime: 2, endTime: 4 }],
    screenMotionClips: [{ id: 's1', startTime: 6, endTime: 8 }],
    cameraMotionClips: [{ id: 'c1', startTime: 9, endTime: 11 }],
    mosaicClips: [{ id: 'm1', startTime: 12, endTime: 13 }],
    stickerClips: [{ id: 'k1', startTime: 14, endTime: 15 }],
    playbackTime: 7,
    showsZoomTimeline: true,
    showsScreenMotionTimeline: true,
    showsCameraMotionTimeline: true,
    showsOverlayTimeline: true,
    excludedIDs: new Set(['m1']),
    isScrubbing: false,
  })
  check('snap.targetsHasZero', targetList.includes(0), true)
  check('snap.targetsHasDuration', targetList.includes(20), true)
  check('snap.targetsHasPrimaryEnd', targetList.includes(5), true)
  check('snap.targetsHasZoom', targetList.includes(2), true)
  check('snap.targetsHasPlayback', targetList.includes(7), true)
  check('snap.targetsExcluded', targetList.includes(12), false)
  check('snap.targetsHasSticker', targetList.includes(14), true)
  // scrub 时播放头不作为目标
  check('snap.targetsNoPlaybackWhileScrub', magneticTargets({
    ...{
      duration: 20,
      primarySegments: [],
      zoomClips: [],
      screenMotionClips: [],
      cameraMotionClips: [],
      mosaicClips: [],
      stickerClips: [],
      showsZoomTimeline: false,
      showsScreenMotionTimeline: false,
      showsCameraMotionTimeline: false,
      showsOverlayTimeline: false,
      excludedIDs: new Set(),
    },
    playbackTime: 7,
    isScrubbing: true,
  }).includes(7), false)
  // 隐藏轨道不贡献目标
  check('snap.targetsHiddenTrack', magneticTargets({
    duration: 20,
    primarySegments: [],
    zoomClips: [{ id: 'z1', startTime: 2, endTime: 4 }],
    screenMotionClips: [],
    cameraMotionClips: [],
    mosaicClips: [],
    stickerClips: [],
    playbackTime: 7,
    showsZoomTimeline: false,
    showsScreenMotionTimeline: false,
    showsCameraMotionTimeline: false,
    showsOverlayTimeline: false,
    excludedIDs: new Set(),
    isScrubbing: true,
  }).includes(2), false)

  // ================================================ 主轨呈现
  // 开头缺口：首段 sourceStart = 2
  const gapMap = mapWith([
    makeRecordingSegment({ id: 'g1', sourceStart: 2, sourceDuration: 3 }),
    makeRecordingSegment({ id: 'g2', sourceStart: 5, sourceDuration: 2 }),
  ])
  check('main.leadingGap', primaryLeadingGap(gapMap).removedDuration, 2, tol)
  check('main.leadingGapID', primaryLeadingGap(gapMap).nextSegmentID, 'g1')
  // 无缺口
  const noGapMap = mapWith([makeRecordingSegment({ id: 'n1', sourceStart: 0, sourceDuration: 5 })])
  check('main.noLeadingGap', primaryLeadingGap(noGapMap), null)
  // 结尾缺口：整段 10s，末段到 8
  check('main.trailingGap', primaryTrailingGap(noGapMap).removedDuration, 5, tol)
  check('main.trailingGapOutput', primaryTrailingGap(noGapMap).outputTime, 5, tol)
  const fullMap = mapWith([makeRecordingSegment({ id: 'f1', sourceStart: 0, sourceDuration: 10 })])
  check('main.noTrailingGap', primaryTrailingGap(fullMap), null)

  // 接缝：两段相邻但有源缺口
  const junctionMap = mapWith([
    makeRecordingSegment({ id: 'j1', sourceStart: 0, sourceDuration: 2 }),
    makeRecordingSegment({ id: 'j2', sourceStart: 3, sourceDuration: 2 }),
  ])
  const junctions = primarySegmentJunctions(junctionMap)
  check('main.junctionCount', junctions.length, 1)
  check('main.junctionRemoved', junctions[0].removedDuration, 1, tol)
  check('main.junctionOutput', junctions[0].outputTime, 2, tol)
  check('main.junctionHasGap', junctionHasRemovedSourceGap(junctions[0]), true)
  check('main.junctionID', junctionID(junctions[0]), 'j2')
  // 倒回剪切的接缝被跳过
  const reversedMap = mapWith([
    makeRecordingSegment({ id: 'r1', sourceStart: 5, sourceDuration: 2 }),
    makeRecordingSegment({ id: 'r2', sourceStart: 1, sourceDuration: 2 }),
  ])
  check('main.reversedSkipped', primarySegmentJunctions(reversedMap).length, 0)

  // 修剪草稿叠加：右侧修剪把输出时长缩短，后续片段左移
  const trimMap = mapWith([
    makeRecordingSegment({ id: 't1', sourceStart: 0, sourceDuration: 4, playbackRate: 1 }),
    makeRecordingSegment({ id: 't2', sourceStart: 4, sourceDuration: 2, playbackRate: 1 }),
  ])
  const trimDraft = makePrimarySegmentTrimDraft({
    segmentID: 't1',
    edge: 'right',
    original: trimMap.segments[0],
    proposedOutputTime: 2,
  })
  const trimmed = primaryDisplaySegments(trimMap, trimDraft, null)
  check('main.trimOutput', trimmed[0].outputStart + trimmed[0].sourceDuration, 2, tol)
  check('main.trimRipple', trimmed[1].outputStart, 2, tol)
  // 左侧修剪：源起点右移，源时长减少（乘 playbackRate）
  const leftDraft = makePrimarySegmentTrimDraft({
    segmentID: 't1', edge: 'left', original: trimMap.segments[0], proposedOutputTime: 1,
  })
  const leftTrimmed = primaryDisplaySegments(trimMap, leftDraft, null)
  check('main.trimLeftSource', leftTrimmed[0].sourceStart, 1, tol)
  check('main.trimLeftDuration', leftTrimmed[0].sourceDuration, 3, tol)
  // 变速草稿夹取
  const retimed = primaryDisplaySegments(trimMap, null, {
    segmentID: 't2', original: trimMap.segments[1], proposedRate: 1000,
  })
  check('main.retimeClamp', retimed[1].playbackRate, 100)
  // 草稿指向不存在的片段 → 原样返回
  const missingDraft = makePrimarySegmentTrimDraft({
    segmentID: 'nope', edge: 'right', original: trimMap.segments[0], proposedOutputTime: 1,
  })
  check('main.draftMissing', primaryDisplaySegments(trimMap, missingDraft, null), trimMap.segments)

  // trimDraftOrigin：两侧可还原余量
  const originDraft = primaryTrimDraftOrigin({
    segmentID: 't2', edge: 'left', map: trimMap, fullSourceDuration: 10,
  })
  check('main.originMinimum', originDraft.minimumOutputTime, 4, tol)
  // 整段源素材 0~10s，t2 只用到 4~6 → 右侧还能还原 4s
  check('main.originMaximum', originDraft.maximumOutputTime, 10, tol)

  // snappedCutX：切点命中片段边界
  const cutMap = mapWith([
    makeRecordingSegment({ id: 'c1', sourceStart: 0, sourceDuration: 5 }),
    makeRecordingSegment({ id: 'c2', sourceStart: 5, sourceDuration: 5 }),
  ])
  const cutX = primarySnappedCutX({
    pointerX: 253, width: 500, duration: 10, segments: cutMap.segments, playbackTime: 8,
  })
  check('main.cutSnapToBoundary', cutX, 250, tol)
  // 无片段边界可吸 → 回落播放头
  const cutPlayback = primarySnappedCutX({
    pointerX: 402, width: 500, duration: 10,
    segments: [makeRecordingSegment({ id: 'c3', sourceStart: 0, sourceDuration: 10 })],
    playbackTime: 8,
  })
  check('main.cutSnapToPlayback', cutPlayback, 400, tol)
  // 都不命中 → 原值
  check('main.cutRaw', primarySnappedCutX({
    pointerX: 300, width: 500, duration: 10,
    segments: [makeRecordingSegment({ id: 'c4', sourceStart: 0, sourceDuration: 10 })],
    playbackTime: 1,
  }), 300)

  // 增量修剪：保留最短时长
  const trimSegment = cutMap.segments[0]
  // 未给 maximumOutputTime 时不能扩张到自身之外
  check('main.trimNoExpand', trimOutputTimeFromTranslation({
    segment: trimSegment, edge: 'right', translation: 50, laneWidth: 500,
    outputDuration: 10, minimumSegmentDuration: 0.16,
  }), 5, tol)
  check('main.trimTranslation', trimOutputTimeFromTranslation({
    segment: trimSegment, edge: 'right', translation: 50, laneWidth: 500,
    outputDuration: 10, minimumSegmentDuration: 0.16, maximumOutputTime: 8,
  }), 6, tol)
  // 缩到负 → 保留 0.16
  check('main.trimRetained', trimOutputTimeFromTranslation({
    segment: trimSegment, edge: 'right', translation: -500, laneWidth: 500,
    outputDuration: 10, minimumSegmentDuration: 0.16,
  }), 0.16, tol)
  // 左边缘向右拖 → 起点右移
  check('main.trimLeft', trimOutputTimeFromTranslation({
    segment: trimSegment, edge: 'left', translation: 100, laneWidth: 500,
    outputDuration: 10, minimumSegmentDuration: 0.16,
  }), 2, tol)

  // 预览相位：右边缘显示最后一帧（proposed − frame）
  const previewDraft = makePrimarySegmentTrimDraft({
    segmentID: 'c1', edge: 'right', original: trimSegment, proposedOutputTime: 3,
  })
  check('main.previewRight', trimPreviewTime(previewDraft, 0.1), 2.9, tol)
  const leftPreviewDraft = makePrimarySegmentTrimDraft({
    segmentID: 'c1', edge: 'left', original: trimSegment, proposedOutputTime: 3,
  })
  check('main.previewLeft', trimPreviewTime(leftPreviewDraft, 0.1), 3, tol)

  // 绝对位置修剪
  check('main.trimPointer', trimOutputTimeFromPointerX({
    segment: trimSegment, edge: 'right', pointerX: 300, laneWidth: 500,
    outputDuration: 10, minimumSegmentDuration: 0.16, maximumOutputTime: 8,
  }), 6, tol)

  // ================================================ 缩放锚点
  const anchor = new EditorTimelineZoomAnchor({
    pointerViewportX: 100, contentOffsetX: 0, contentWidth: 500, targetContentWidth: 1000,
  })
  // 语义时刻 = 100/500 = 20% → 新偏移 200 − 100 = 100
  check('zoom.anchorFraction', anchor.contentFraction, 0.2, tol)
  check('zoom.anchorOffset', anchor.scrollOffset(500), 100, tol)
  // 上限夹取
  check('zoom.anchorClamp', new EditorTimelineZoomAnchor({
    pointerViewportX: 0, contentOffsetX: 0, contentWidth: 500, targetContentWidth: 500,
  }).scrollOffset(500), 0)
  check('zoom.min', EDITOR_TIMELINE_MINIMUM_ZOOM, 1)
  check('zoom.max', EDITOR_TIMELINE_MAXIMUM_ZOOM, 4096)
  check('zoom.clampLow', clampedTimelineZoom(0.1), 1)
  check('zoom.clampHigh', clampedTimelineZoom(99999), 4096)
  check('zoom.clampNaN', clampedTimelineZoom(NaN), 1)
  // 每单位 deltaY 缩放 1.24 倍
  check('zoom.wheel', timelineZoomTargetFromWheel(1, 1), 1.24, tol)
  check('zoom.wheelClamp', timelineZoomTargetFromWheel(4000, 10), 4096)

  // 输入合并器：累计而非替换
  const coalescer = new EditorTimelineZoomInputCoalescer()
  let scheduled = 0
  coalescer.enqueueWheel(1, 1, 100, () => { scheduled += 1 })
  coalescer.enqueueWheel(1, 1, 200, () => { scheduled += 1 })
  check('zoom.coalesceScheduleOnce', scheduled, 1)
  const flushed = coalescer.flush()
  // 1 × 1.24 × 1.24
  check('zoom.coalesceAccumulated', flushed.targetZoom, 1.24 * 1.24, tol)
  check('zoom.coalescePointer', flushed.pointerViewportX, 200)
  check('zoom.coalesceEmpty', coalescer.flush(), null)
  // 绝对目标也夹取
  const absolute = new EditorTimelineZoomInputCoalescer()
  absolute.enqueueTarget(99999, null, () => {})
  check('zoom.coalesceAbsolute', absolute.flush().targetZoom, 4096)
  // cancel 丢弃
  const cancelled = new EditorTimelineZoomInputCoalescer()
  cancelled.enqueueTarget(2, null, () => {})
  cancelled.cancel()
  check('zoom.coalesceCancel', cancelled.flush(), null)

  // 目标偏移：视口宽 × 缩放
  const zoomTarget = timelineZoomTargetScrollOffset({
    requestedZoom: 2, viewportWidth: 500, currentContentWidth: 500,
    currentContentOffsetX: 0, pointerViewportX: 250,
  })
  check('zoom.targetWidth', zoomTarget.targetContentWidth, 1000, tol)
  // 锚点在视口中心 → 新偏移 = 500 − 250 = 250
  check('zoom.targetOffset', zoomTarget.scrollOffsetX, 250, tol)
  check('zoom.fallbackViewportX', fallbackTimelineZoomViewportX({
    contentWidth: 500, viewportWidth: 500, contentOffset: 0,
  }), 250, tol)

  // ================================================ 叠加轨命名
  check('ov.mosaicMove', overlayMoveActionName('mosaic'), '移动打码')
  check('ov.stickerMove', overlayMoveActionName('sticker'), '移动贴图')
  check('ov.mosaicResize', overlayResizeActionName('mosaic'), '调整打码时长')
  check('ov.stickerResize', overlayResizeActionName('sticker'), '调整贴图时长')

  // ================================================ 选择策略
  check('sel.primaryID', primarySegmentIDFromSelection({ kind: 'primarySegment', id: 'x' }), 'x')
  check('sel.primaryIDNone', primarySegmentIDFromSelection({ kind: 'canvas' }), null)
  check('sel.primaryIDsFull', primarySegmentIDs(makeProjectTimeline())[0].length > 0, true)
  const editedTimeline = makeProjectTimeline({
    sourceSequence: {
      kind: 'edited',
      segments: [makeRecordingSegment({ id: 'e1', sourceStart: 0, sourceDuration: 3 })],
    },
  })
  check('sel.primaryIDsEdited', primarySegmentIDs(editedTimeline).join(','), 'e1')
  // 已删除的片段 id → 回退画布
  check('sel.reconcileRemoved', reconcilingPrimarySelection(
    { kind: 'primarySegment', id: 'gone' }, editedTimeline
  ).kind, 'canvas')
  check('sel.reconcileKept', reconcilingPrimarySelection(
    { kind: 'primarySegment', id: 'e1' }, editedTimeline
  ).kind, 'primarySegment')
  // 非主片段选择原样返回
  check('sel.reconcileOther', reconcilingPrimarySelection({ kind: 'canvas' }, editedTimeline).kind, 'canvas')

  check('sel.deleteTarget', timelineDeleteTarget({ kind: 'zoom', id: 'q' }).kind, 'zoom')
  check('sel.deleteTargetNone', timelineDeleteTarget({ kind: 'zoomTrack' }), null)
  check('sel.splitTarget', timelineSplitTarget({ kind: 'sticker', id: 'k' }).kind, 'sticker')
  // 主片段不能拆（S 键回落到主轨拆分）
  check('sel.splitTargetPrimary', timelineSplitTarget({ kind: 'primarySegment', id: 'p' }), null)

  // 选中揭示：播放头已在片段内 → 不移动
  const revealProject = {
    ...makeRecorderProject(),
    canvas: makeCanvasStyle(),
    camera: makeCameraStyle(),
    audio: makeAudioStyle(),
    cursorStyle: makeCursorStyle(),
    motion: makeMotionStyle(),
    openingSequence: makeOpeningSequence(),
    timeline: makeProjectTimeline({
      zoomClips: [makeClip({ id: 'rv', startTime: 2, endTime: 5, scale: 1.6, enterDuration: 0.7 })],
    }),
  }
  check('sel.revealInside', timelineSelectionRevealTime({
    selection: { kind: 'zoom', id: 'rv' }, project: revealProject, currentTime: 3,
  }), null)
  // 播放头在片段外 → 跳到进入完成点
  check('sel.revealOutside', timelineSelectionRevealTime({
    selection: { kind: 'zoom', id: 'rv' }, project: revealProject, currentTime: 9,
  }), 2.7, tol)
  // 未命中选择 → null
  check('sel.revealMissing', timelineSelectionRevealTime({
    selection: { kind: 'zoom', id: 'none' }, project: revealProject, currentTime: 0,
  }), null)

  // ================================================ 手势意图
  check('gesture.scrubSeeks', gestureSeeksDuringDrag({ kind: 'scrub' }), true)
  check('gesture.zoomMoveNoSeek', gestureSeeksDuringDrag({ kind: 'zoomMove', id: 'z' }), false)
  check('gesture.trimSeeks', gestureSeeksDuringDrag({ kind: 'primaryTrim', id: 'p', edge: 'left' }), true)
  check('gesture.equalsTrim', gestureIntentEquals(
    { kind: 'primaryTrim', id: 'p', edge: 'left' },
    { kind: 'primaryTrim', id: 'p', edge: 'left' }
  ), true)
  check('gesture.differsTrimEdge', gestureIntentEquals(
    { kind: 'primaryTrim', id: 'p', edge: 'left' },
    { kind: 'primaryTrim', id: 'p', edge: 'right' }
  ), false)
  check('gesture.equalsResize', gestureIntentEquals(
    { kind: 'zoomResize', id: 'z', leading: true },
    { kind: 'zoomResize', id: 'z', leading: false }
  ), false)

  // 所有权：先到先得，跨意图抢占失败，同意图重入成功
  const ownership = new EditorTimelineGestureOwnership()
  check('gesture.beginFirst', ownership.begin({ kind: 'zoomCreate' }), true)
  check('gesture.blockOther', ownership.begin({ kind: 'zoomMove', id: 'z' }), false)
  check('gesture.reenterSame', ownership.begin({ kind: 'zoomCreate' }), true)
  check('gesture.activeKind', ownership.activeIntent.kind, 'zoomCreate')
  ownership.end({ kind: 'zoomMove', id: 'z' })
  check('gesture.endMismatchKeeps', ownership.activeIntent.kind, 'zoomCreate')
  ownership.end({ kind: 'zoomCreate' })
  check('gesture.ended', ownership.activeIntent, null)
  ownership.begin({ kind: 'overlayCreate' })
  ownership.cancel()
  check('gesture.cancelled', ownership.activeIntent, null)

  // 重排草稿
  const reorderMap = mapWith([
    makeRecordingSegment({ id: 'a', sourceStart: 0, sourceDuration: 2 }),
    makeRecordingSegment({ id: 'b', sourceStart: 2, sourceDuration: 2 }),
    makeRecordingSegment({ id: 'c', sourceStart: 4, sourceDuration: 2 }),
  ])
  const draft = PrimarySegmentReorderDraft.make('a', reorderMap.segments)
  check('reorder.initialIndex', draft.destination, 0)
  check('reorder.initialInsertion', draft.insertionTime, 0)
  // 向右拖过 b 的中心（位移 3s > 1+1）
  draft.update(3)
  check('reorder.movedIndex', draft.destination, 1)
  check('reorder.newOrder', draft.segments.map((s) => s.id).join(','), 'b,a,c')
  check('reorder.newStarts', draft.segments.map((s) => s.outputStart).join(','), '0,2,4')
  // 拖到最右
  draft.update(99)
  check('reorder.lastIndex', draft.destination, 2)
  check('reorder.missing', PrimarySegmentReorderDraft.make('nope', reorderMap.segments), null)

}

runTimelineGeometryBatch()

async function runMediaAnalysisBatch() {
  const {
    EMPTY_MEDIA_INVENTORY, MediaAnalysisError, MediaWaveformSession,
    MEDIA_ANALYZER_DEFAULT_SAMPLE_COUNT, TimestampedWaveformAccumulator,
    inventoryHasAudio, inventoryHasVideo, makeMediaAssetInventory,
    mediaAnalysisErrorMessage, mediaInventoryEquals, mediaInventoryFromProbe,
    waveformFrameBoundary,
    CameraLetterboxCache, LETTERBOX_LUMA_B, LETTERBOX_LUMA_G, LETTERBOX_LUMA_R,
    LETTERBOX_MINIMUM_DURATION, LETTERBOX_SAMPLE_FRACTIONS, analyzeCameraLetterbox,
    cameraLetterboxMediaVersion, cameraLetterboxMediaVersionKey, centralDetailedBand,
    conservativeBounds, contentBounds, coreImageCropRect, croppedDisplaySize,
    croppedOriginTranslation, downsampleToLetterboxGrid, letterboxGridDimension,
    letterboxLumaProfile, letterboxSampleTimes, medianArea, stableCrop,
    CAMERA_TIMESTAMP_REPAIRED_SUFFIX, PROJECT_OPEN_WARNING, PROJECT_PACKAGE_ENTRY_FILE,
    loadProjectOpenSnapshot, normalizeProjectPackagePath, originalCameraRecordingPath,
    snapshotIsSaved, zoomClipArraysEqual,
    LEGACY_CURSOR_SPRING, LEGACY_MOTION_UPGRADE_TOLERANCE, LEGACY_SCREEN_SPRING,
    UPGRADED_CURSOR_SPRING, UPGRADED_SCREEN_SPRING, motionStyleEquals,
    upgradeLegacyMotionDefaults,
    bucketIndex, makeRecorderProject, makeCanvasStyle, makeMotionStyle,
    makeProjectTimeline, makeProjectMediaManifest, makeProjectMediaReference,
    makeStickerClip,
  } = m

  // ================================================ MediaAnalysis（Swift 327 行）
  check('ma.defaultSampleCount', MEDIA_ANALYZER_DEFAULT_SAMPLE_COUNT, 160)
  check('ma.emptyDuration', EMPTY_MEDIA_INVENTORY.duration, 0)
  check('ma.emptyHasVideo', inventoryHasVideo(EMPTY_MEDIA_INVENTORY), false)
  check('ma.emptyHasAudio', inventoryHasAudio(EMPTY_MEDIA_INVENTORY), false)
  check('ma.videoFrameRateDefault', EMPTY_MEDIA_INVENTORY.videoFrameRate, null)

  // bucketIndex：Swift L28-38
  check('ma.bucketMid', bucketIndex({ start: 0, end: 10 }, 5, 160), 80)
  check('ma.bucketStart', bucketIndex({ start: 0, end: 10 }, 0, 160), 0)
  check('ma.bucketAtEnd', bucketIndex({ start: 0, end: 10 }, 10, 160), null)
  check('ma.bucketBeforeStart', bucketIndex({ start: 2, end: 10 }, 1.9, 160), null)
  check('ma.bucketZeroCount', bucketIndex({ start: 0, end: 10 }, 5, 0), null)
  check('ma.bucketNaN', bucketIndex({ start: 0, end: 10 }, NaN, 160), null)

  // 错误文案逐字照搬
  check('ma.errMissing', mediaAnalysisErrorMessage('missingAudioTrack'), '媒体中没有可用的音频轨。')
  check('ma.errCannotRead', mediaAnalysisErrorMessage('cannotReadAudio'), '无法创建音频读取器。')
  check('ma.errFormat', mediaAnalysisErrorMessage('unsupportedAudioFormat'), '音频轨格式无法用于波形分析。')
  check('ma.errRange', mediaAnalysisErrorMessage('invalidAudioTimeRange'), '音频轨的时间范围为空或无效。')
  check('ma.errReader', mediaAnalysisErrorMessage('readerFailed', 'boom'), '音频分析失败：boom')
  const maErr = new MediaAnalysisError('readerFailed', '磁盘坏道')
  check('ma.errIsError', maErr instanceof Error, true)
  check('ma.errKind', maErr.kind, 'readerFailed')
  check('ma.errMessage', maErr.message, '音频分析失败：磁盘坏道')

  // TimestampedWaveformAccumulator（L49-172）
  const waveRange = { start: 0, end: 1 }
  const acc = new TimestampedWaveformAccumulator(waveRange, 10)
  check('ma.accCount', acc.sampleCount, 10)
  check('ma.accZeroSampleClamped', new TimestampedWaveformAccumulator(waveRange, 0).sampleCount, 1)
  acc.record(0.5, 0.35)
  check('ma.accBucket3', acc.peaks[3], 0.5)
  acc.record(0.2, 0.35)
  check('ma.accKeepsMax', acc.peaks[3], 0.5)
  acc.record(0.9, 0.32)
  check('ma.accSameBucket', acc.peaks[3], 0.9)
  acc.record(0.9, 1.0)
  acc.record(-1, 0.05)
  acc.record(NaN, 0.05)
  check('ma.accGuardedTotal', acc.peaks.reduce((s, v) => s + v, 0), 0.9)
  // normalizedSamples：噪声底 0.012 + pow(x, 0.95)
  const expectedCurve = Math.pow((0.9 - 0.012) / (1 - 0.012), 0.95)
  check('ma.accCurve', acc.normalizedSamples[3], expectedCurve, 1e-12)
  check('ma.accSilence', acc.normalizedSamples[0], 0)
  const accFloor = new TimestampedWaveformAccumulator(waveRange, 4)
  accFloor.record(0.012, 0.1)
  check('ma.accFloorZero', accFloor.normalizedSamples[0], 0)

  // waveformFrameBoundary（L150-161）：容差 max(|raw|,1)*eps*16
  check('ma.frameExact', waveformFrameBoundary(0.1, 0.1, 48000, 4800), 0)
  check('ma.frameJustBelow', waveformFrameBoundary(0.1 + 4799.999999999 / 48000, 0.1, 48000, 4800), 4800)
  check('ma.frameClampLow', waveformFrameBoundary(-5, 0.1, 48000, 4800), 0)
  check('ma.frameClampHigh', waveformFrameBoundary(10, 0.1, 48000, 4800), 4800)
  const toleranceAt4800 = Math.max(Math.abs(4800), 1) * Number.EPSILON * 16
  check('ma.frameTolerance', toleranceAt4800, 4800 * 2.220446049250313e-16 * 16, 1e-18)

  // recordInterleavedPCM（L78-148）：10 帧 / 10 桶 / 单声道
  const pcmMono = new Int16Array(10)
  for (let i = 0; i < 10; i++) pcmMono[i] = (i + 1) * 1000
  const accPcm = new TimestampedWaveformAccumulator(waveRange, 10)
  accPcm.recordInterleavedPCM(pcmMono, 1, 10, 0)
  check('ma.pcmFirstBucket', accPcm.peaks[0], 1000 / 32768, 1e-12)
  check('ma.pcmLastBucket', accPcm.peaks[9], 10000 / 32768, 1e-12)
  check('ma.pcmBuckets', accPcm.peaks.filter((v) => v > 0).length, 10)

  // 立体声：最大值跨声道取
  const pcmStereo = new Int16Array(20)
  for (let i = 0; i < 10; i++) {
    pcmStereo[i * 2] = 1000 * (i + 1)
    pcmStereo[i * 2 + 1] = -30000
  }
  const accStereo = new TimestampedWaveformAccumulator(waveRange, 10)
  accStereo.recordInterleavedPCM(pcmStereo, 2, 10, 0)
  check('ma.stereoMax', accStereo.peaks[0], 30000 / 32768, 1e-12)

  // 守卫：channels=0 / sampleRate=0 / 空缓冲 / 非有限 presentationTime
  const accGuard = new TimestampedWaveformAccumulator(waveRange, 10)
  accGuard.recordInterleavedPCM(pcmMono, 0, 10, 0)
  accGuard.recordInterleavedPCM(pcmMono, 1, 0, 0)
  accGuard.recordInterleavedPCM(new Int16Array(0), 1, 10, 0)
  accGuard.recordInterleavedPCM(pcmMono, 1, 10, NaN)
  check('ma.guardsNoWrite', accGuard.peaks.reduce((s, v) => s + v, 0), 0)
  // 缓冲完全落在时间区间之外
  const accOut = new TimestampedWaveformAccumulator(waveRange, 10)
  accOut.recordInterleavedPCM(pcmMono, 1, 10, 5)
  check('ma.outOfRangeNoWrite', accOut.peaks.reduce((s, v) => s + v, 0), 0)
  // 取消回调：bucket 0 与 64 各触发一次
  const accCancel = new TimestampedWaveformAccumulator({ start: 0, end: 1 }, 200)
  let cancelCalls = 0
  accCancel.recordInterleavedPCM(new Int16Array(200), 1, 200, 0, {
    checkCancellation: () => {
      cancelCalls++
    }
  })
  check('ma.cancelCalls', cancelCalls, 4) // 0,64,128,192

  // MediaWaveformSession（L281-314 循环骨架）
  const session = new MediaWaveformSession(waveRange, 10)
  session.append(pcmMono, 1, 10, NaN)
  session.append(new Int16Array(0), 1, 10, 0)
  session.append(pcmMono, 1, 10, 0)
  check('ma.sessionPeak', session.finish()[9], Math.pow((10000 / 32768 - 0.012) / (1 - 0.012), 0.95), 1e-12)

  // mediaInventoryFromProbe（L212-229）
  const invFull = mediaInventoryFromProbe({
    assetDuration: 3,
    videoTimeRange: { start: 0, end: 4 },
    audioTimeRange: { start: 0, end: 6 },
    videoWidth: 1920.4,
    videoHeight: 1080.6,
    videoFrameRate: 59.94
  })
  check('ma.invDurationMax', invFull.duration, 6)
  check('ma.invWidthRounded', invFull.videoWidth, 1920)
  check('ma.invHeightRounded', invFull.videoHeight, 1081)
  check('ma.invFrameRate', invFull.videoFrameRate, 59.94)
  const invNoVideo = mediaInventoryFromProbe({
    assetDuration: NaN,
    videoTimeRange: null,
    audioTimeRange: { start: 0, end: 2.5 },
    videoWidth: 800,
    videoHeight: 600,
    videoFrameRate: 30
  })
  check('ma.invNaNRange', invNoVideo.duration, 2.5)
  check('ma.invNoVideoWidth', invNoVideo.videoWidth, null)
  check('ma.invNoVideoRate', invNoVideo.videoFrameRate, null)
  const invZeroSize = mediaInventoryFromProbe({
    assetDuration: 1,
    videoTimeRange: { start: 0, end: 1 },
    audioTimeRange: null,
    videoWidth: 0,
    videoHeight: 720,
    videoFrameRate: 0
  })
  check('ma.invZeroWidth', invZeroSize.videoWidth, null)
  check('ma.invZeroRate', invZeroSize.videoFrameRate, null)
  check('ma.invEquals', mediaInventoryEquals(invFull, { ...invFull }), true)
  check(
    'ma.invNotEquals',
    mediaInventoryEquals(invFull, { ...invFull, duration: 7 }),
    false
  )
  check(
    'ma.invFactory',
    mediaInventoryEquals(makeMediaAssetInventory({ duration: 0 }), EMPTY_MEDIA_INVENTORY),
    true
  )

  // ================================================ CameraLetterboxAnalysis（Swift 335 行）
  check('lb.lumaR', LETTERBOX_LUMA_R, 0.2126)
  check('lb.lumaSum', LETTERBOX_LUMA_R + LETTERBOX_LUMA_G + LETTERBOX_LUMA_B, 1, 1e-12)
  check('lb.minDuration', LETTERBOX_MINIMUM_DURATION, 0.2)
  const grid1080 = letterboxGridDimension(1920, 1080)
  check('lb.gridWidth', grid1080.gridWidth, 360)
  check('lb.gridHeight', grid1080.gridHeight, 203) // round(1080/1920*360) = round(202.5)
  const gridSmall = letterboxGridDimension(40, 40)
  check('lb.gridSmallWidth', gridSmall.gridWidth, 40)
  check('lb.gridSmallHeight', gridSmall.gridHeight, 40)
  check('lb.gridInvalid', letterboxGridDimension(0, 10), null)

  // conservativeBounds（L195-206）：确认有黑边的一侧内收一格
  const spanFull = conservativeBounds({ first: 0, last: 9 }, 10)
  check('lb.spanFullStart', spanFull.start, 0)
  check('lb.spanFullEnd', spanFull.end, 1)
  const spanTop = conservativeBounds({ first: 2, last: 9 }, 10)
  check('lb.spanTopStart', spanTop.start, 0.3)
  const spanBottom = conservativeBounds({ first: 0, last: 5 }, 10)
  check('lb.spanBottomEnd', spanBottom.end, 0.5)

  // centralDetailedBand（L221-265）
  check('lb.bandTooShort', centralDetailedBand([0, 0, 0, 0, 0, 0, 0]), null)
  check('lb.bandFlat', centralDetailedBand(new Array(20).fill(0)), null)
  const detailGap = new Array(20).fill(0)
  for (let i = 5; i <= 8; i++) detailGap[i] = 10
  for (let i = 11; i <= 14; i++) detailGap[i] = 10
  const bandGap = centralDetailedBand(detailGap)
  check('lb.bandBridgedFirst', bandGap.first, 4)
  check('lb.bandBridgedLast', bandGap.last, 15)

  // contentBounds：合成 40x40，白色内容块 rows 10..29 / cols 5..34
  const makeRaster = (width, height, paint) => {
    const pixels = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4
        const value = paint(x, y) ? 255 : 0
        pixels[o] = value
        pixels[o + 1] = value
        pixels[o + 2] = value
        pixels[o + 3] = 255
      }
    }
    return { width, height, pixels }
  }
  const insideBox = makeRaster(40, 40, (x, y) => y >= 10 && y <= 29 && x >= 5 && x <= 34)
  const boxCrop = contentBounds(insideBox)
  check('lb.boxX', boxCrop.x, 0.15) // (5+1)/40
  check('lb.boxY', boxCrop.y, 0.275) // (10+1)/40
  check('lb.boxWidth', boxCrop.width, 0.7) // 34/40 - 6/40
  check('lb.boxHeight', boxCrop.height, 0.45) // 29/40 - 11/40
  // 满幅内容：没有黑边 → 返回 null（调用方按原样使用素材）
  check('lb.fullFrameNull', contentBounds(makeRaster(40, 40, () => true)), null)
  // 全黑：无内容 → null
  check('lb.blackNull', contentBounds(makeRaster(40, 40, () => false)), null)
  check('lb.invalidImage', contentBounds({ width: 0, height: 0, pixels: new Uint8ClampedArray(0) }), null)

  // 竖屏分支：20x80，纹理带在 rows 30..49（棋盘列）
  const portraitTextured = makeRaster(20, 80, (x, y) => y >= 30 && y <= 49 && x % 2 === 1)
  const portraitCrop = contentBounds(portraitTextured)
  check('lb.portraitX', portraitCrop.x, 0)
  // 纹理带 rows 30..49，radius=2 平滑后 active 覆盖 28..51
  check('lb.portraitY', portraitCrop.y, 0.3625) // (28+1)/80
  check('lb.portraitWidth', portraitCrop.width, 1)
  check('lb.portraitHeight', portraitCrop.height, 0.275) // 51/80 - 29/80

  // letterboxLumaProfile：行/列均值与行细节
  const profileOfBox = letterboxLumaProfile(insideBox.pixels, 40, 40)
  check('lb.profileRow', profileOfBox.rowLuma[10], 191.25) // 255*30/40
  check('lb.profileCol', profileOfBox.colLuma[5], 127.5) // 255*20/40
  // 内容块左右各一次 0→255 跳变：2*255/39
  check('lb.profileDetail', profileOfBox.rowDetail[10], 510 / 39) // 13.0769…
  const profileOfPortrait = letterboxLumaProfile(portraitTextured.pixels, 20, 80)
  check('lb.portraitDetail', profileOfPortrait.rowDetail[30], 255)

  // 下采样：2x2 → 1x1 等权平均
  const tiny = makeRaster(2, 2, () => false)
  for (let i = 0; i < 4; i++) {
    tiny.pixels[i * 4] = 100
    tiny.pixels[i * 4 + 3] = 255
  }
  const gridTiny = downsampleToLetterboxGrid(tiny, 1, 1)
  check('lb.downsampleR', gridTiny[0], 100)

  // stableCrop（L270-299）：离群帧不能带动全片取景
  const stableBase = { x: 0.1, y: 0.2, width: 0.6, height: 0.5 }
  const candidates = [
    stableBase,
    stableBase,
    stableBase,
    { ...stableBase },
    { x: 0.9, y: 0.0, width: 0.1, height: 1 }
  ]
  const stable = stableCrop(candidates)
  check('lb.stableX', stable.x, 0.1)
  check('lb.stableY', stable.y, 0.2)
  check('lb.stableWidth', stable.width, 0.6)
  check('lb.stableHeight', stable.height, 0.5)
  check('lb.stableEmpty', stableCrop([]), null)
  // 等量簇时取中位面积更小的那个
  const tie = stableCrop([
    { x: 0, y: 0, width: 1, height: 0.5 },
    { x: 0, y: 0, width: 1, height: 0.5 },
    { x: 0.4, y: 0, width: 0.3, height: 0.2 },
    { x: 0.4, y: 0, width: 0.3, height: 0.2 }
  ])
  check('lb.stableTieHeight', tie.height, 0.2)
  check('lb.medianAreaEmpty', medianArea([]) === Infinity, true)
  // Swift `areas[areas.count / 2]`：偶数个取上中位数 → 0.5
  check('lb.medianArea', medianArea([{ width: 1, height: 0.5 }, { width: 1, height: 0.1 }]), 0.5)

  // Core Image y 轴翻转（L318-328）
  const ciRect = coreImageCropRect(
    { x: 0, y: 0, width: 100, height: 200 },
    { x: 0.1, y: 0.25, width: 0.5, height: 0.5 }
  )
  check('lb.ciX', ciRect.x, 10)
  check('lb.ciY', ciRect.y, 50) // 200*(1-0.25-0.5)
  check('lb.ciWidth', ciRect.width, 50)
  check('lb.ciHeight', ciRect.height, 100)
  const ciMoved = croppedOriginTranslation(
    { x: 0, y: 0, width: 100, height: 200 },
    { x: 0.1, y: 0.25, width: 0.5, height: 0.5 }
  )
  check('lb.ciTranslateX', ciMoved.x, -10)
  check('lb.ciTranslateY', ciMoved.y, -50)
  const displaySize = croppedDisplaySize({ width: 1000, height: 800 }, { x: 0, y: 0, width: 0.5, height: 0.25 })
  check('lb.displayWidth', displaySize.width, 500)
  check('lb.displayHeight', displaySize.height, 200)
  check('lb.displayNullCrop', croppedDisplaySize({ width: 10, height: 20 }, null).width, 10)
  check('lb.displayNullSize', croppedDisplaySize(null, { x: 0, y: 0, width: 1, height: 1 }), null)

  // 采样时间点（L84-95）：0.1 … 0.9
  check('lb.fractionCount', LETTERBOX_SAMPLE_FRACTIONS.length, 9)
  check('lb.fractionLast', LETTERBOX_SAMPLE_FRACTIONS[8], 0.9)
  check('lb.sampleMid', letterboxSampleTimes(10)[4], 5)
  // 时长不足 0.2s 直接放弃
  let sampleCalls = 0
  const shortResult = await analyzeCameraLetterbox(0.1, () => {
    sampleCalls++
    return null
  })
  check('lb.shortNull', shortResult, null)
  check('lb.shortNoSample', sampleCalls, 0)
  const sampled = await analyzeCameraLetterbox(10, (time) => (time >= 1 && time <= 9 ? insideBox : null))
  check('lb.sampledY', sampled.y, 0.275)
  const cancelled = await analyzeCameraLetterbox(
    10,
    () => insideBox,
    { isCancelled: () => true }
  )
  check('lb.cancelledNull', cancelled, null)

  // 缓存：同版本只分析一次、nil 结果也缓存、超容量按插入顺序淘汰（L27-48）
  const lbCache = new CameraLetterboxCache(2)
  let analyzeCalls = 0
  const versionA = cameraLetterboxMediaVersion('/a.mov', { size: 10n })
  const versionA2 = cameraLetterboxMediaVersion('/a.mov', { size: 10n })
  const versionB = cameraLetterboxMediaVersion('/a.mov', { size: 11n })
  const versionC = cameraLetterboxMediaVersion('/a.mov', { size: 12n })
  check('lb.versionKeyEqual', cameraLetterboxMediaVersionKey(versionA), cameraLetterboxMediaVersionKey(versionA2))
  await lbCache.value(versionA, async () => {
    analyzeCalls++
    return null
  })
  await lbCache.value(versionA2, async () => {
    analyzeCalls++
    return null
  })
  check('lb.cacheSingleFlight', analyzeCalls, 1)
  check('lb.cacheSize', lbCache.size, 1)
  await lbCache.value(versionB, async () => null)
  await lbCache.value(versionC, async () => null)
  check('lb.cacheEvicted', lbCache.size, 2)
  lbCache.clear()
  check('lb.cacheCleared', lbCache.size, 0)

  // ================================================ LegacyMotionDefaultsUpgrade
  check('lm.tolerance', LEGACY_MOTION_UPGRADE_TOLERANCE, 0.000001)
  const legacyMotion = makeMotionStyle({
    screenSpringMass: 1,
    screenSpringStiffness: 180,
    screenSpringDamping: 24,
    cursorSpringMass: 1,
    cursorSpringStiffness: 260,
    cursorSpringDamping: 30,
    defaultZoomEasing: '三次方缓动',
    defaultZoomTransitionDuration: 0.55
  })
  const upgradedMotion = upgradeLegacyMotionDefaults(legacyMotion)
  check('lm.screenMass', upgradedMotion.screenSpringMass, UPGRADED_SCREEN_SPRING.mass)
  check('lm.screenStiffness', upgradedMotion.screenSpringStiffness, 210)
  check('lm.screenDamping', upgradedMotion.screenSpringDamping, 42)
  check('lm.cursorMass', upgradedMotion.cursorSpringMass, UPGRADED_CURSOR_SPRING.mass)
  check('lm.cursorStiffness', upgradedMotion.cursorSpringStiffness, 450)
  check('lm.cursorDamping', upgradedMotion.cursorSpringDamping, 66)
  check('lm.easing', upgradedMotion.defaultZoomEasing, '弹簧')
  check('lm.duration', upgradedMotion.defaultZoomTransitionDuration, 0.7)
  check('lm.originalPreserved', legacyMotion.screenSpringMass, LEGACY_SCREEN_SPRING.mass)
  check('lm.changed', motionStyleEquals(legacyMotion, upgradedMotion), false)
  // 用户手写值保持权威
  const authored = makeMotionStyle({
    screenSpringMass: 1,
    screenSpringStiffness: 190,
    screenSpringDamping: 24,
    defaultZoomEasing: '三次方缓动',
    defaultZoomTransitionDuration: 0.55
  })
  const authoredUpgrade = upgradeLegacyMotionDefaults(authored)
  check('lm.authoredScreenMass', authoredUpgrade.screenSpringMass, 1)
  check('lm.authoredEasingStillUpgrades', authoredUpgrade.defaultZoomEasing, '弹簧')
  // 上一代弹簧默认 0.6s 只改时长
  const nearSpring = makeMotionStyle({ defaultZoomEasing: '弹簧', defaultZoomTransitionDuration: 0.6 })
  check('lm.springDuration', upgradeLegacyMotionDefaults(nearSpring).defaultZoomTransitionDuration, 0.7)
  const userSpring = makeMotionStyle({ defaultZoomEasing: '弹簧', defaultZoomTransitionDuration: 0.9 })
  check('lm.userSpringDuration', upgradeLegacyMotionDefaults(userSpring).defaultZoomTransitionDuration, 0.9)

  // ================================================ ProjectOpening（Swift 219 行）
  check('po.entryFile', PROJECT_PACKAGE_ENTRY_FILE, 'project.json')
  check('po.normalizeInner', normalizeProjectPackagePath('/a/b/project.json'), '/a/b')
  check('po.normalizeDir', normalizeProjectPackagePath('/a/b'), '/a/b')
  check('po.normalizeTrailingSlash', normalizeProjectPackagePath('/a/b/'), '/a/b')
  check('po.normalizeWindows', normalizeProjectPackagePath('C:\\a\\b\\project.json'), 'C:\\a\\b')
  check('po.suffix', CAMERA_TIMESTAMP_REPAIRED_SUFFIX, '-timestamp-repaired.mov')
  check('po.warnRelocated', PROJECT_OPEN_WARNING.relocatedMedia(3), '已在项目包内安全重新定位 3 项素材。')
  check('po.warnStickers', PROJECT_OPEN_WARNING.missingStickers(2), '有 2 项贴图素材不存在或路径无效。')
  check('po.warnPointer', PROJECT_OPEN_WARNING.brokenPointerEvents('X'), '鼠标事件轨损坏：X')

  const repairedResolver = {
    resolve: (relativePath) => (relativePath === 'media/cam.mov' ? '/P/media/cam.mov' : null)
  }
  check(
    'po.originalCameraMigrated',
    originalCameraRecordingPath('media/cam-timestamp-repaired.mov', repairedResolver, {}),
    'media/cam.mov'
  )
  check('po.originalCameraNotProxy', originalCameraRecordingPath('media/cam.mov', repairedResolver, {}), null)
  check(
    'po.originalCameraMissing',
    originalCameraRecordingPath('media/other-timestamp-repaired.mov', repairedResolver, {}),
    null
  )

  // zoomClipArraysEqual：Swift 数组值语义
  check('po.clipsEqual', zoomClipArraysEqual([], []), true)
  check('po.clipsLength', zoomClipArraysEqual([{ id: 'a' }], []), false)
  check('po.clipsValue', zoomClipArraysEqual([{ id: 'a' }], [{ id: 'b' }]), false)

  // 完整加载流程
  const makeOpenProject = (overrides = {}) =>
    makeRecorderProject({
      canvas: {
        ...makeCanvasStyle(),
        backgroundSource: { kind: 'projectImage', relativePath: 'assets/bg.png' },
        ...(overrides.canvas ?? {})
      },
      media:
        overrides.media !== undefined
          ? overrides.media
          : makeProjectMediaManifest({
              screen: makeProjectMediaReference({ relativePath: 'media/screen.mov' }),
              camera: makeProjectMediaReference({
                relativePath: 'media/cam-timestamp-repaired.mov',
                sourceTimeScale: 1.5,
                sourceEndTime: 9
              }),
              pointerEvents: makeProjectMediaReference({ relativePath: 'events/pointer.json' })
            }),
      timeline: makeProjectTimeline({
        stickerClips: [makeStickerClip({ relativePath: 'assets/sticker.png' })]
      }),
      motion: makeMotionStyle({
        screenSpringMass: 1,
        screenSpringStiffness: 180,
        screenSpringDamping: 24
      }),
      ...(overrides.project ?? {})
    })

  const openProject = makeOpenProject()
  const resolverA = {
    isRecoverableProject: () => true,
    isWorkingProject: () => false,
    loadProject: (normalizedPath) => ({
      project: openProject,
      session: { root: normalizedPath },
      recoveredFromPreviousRevision: true
    }),
    resolve: (relativePath) =>
      relativePath === 'media/screen.mov' || relativePath === 'media/cam.mov'
        ? `/P/${relativePath}`
        : null,
    relocatedRelativePath: () => null,
    fileExists: () => false,
    loadPointerEvents: () => {
      throw new Error('事件文件损坏')
    }
  }
  const snapshotA = loadProjectOpenSnapshot('/P/project.json', resolverA)
  check('po.snapshotPath', snapshotA.normalizedPath, '/P')
  check('po.snapshotInterrupted', snapshotA.wasInterrupted, true)
  check('po.snapshotScreen', snapshotA.recordingURL, '/P/media/screen.mov')
  check('po.snapshotCameraMigrated', snapshotA.cameraRecordingURL, '/P/media/cam.mov')
  check('po.snapshotCameraPath', openProject.media.camera.relativePath, 'media/cam.mov')
  check('po.snapshotCameraScale', openProject.media.camera.sourceTimeScale, null)
  check('po.snapshotCameraEnd', openProject.media.camera.sourceEndTime, null)
  check('po.snapshotMicrophone', snapshotA.microphoneRecordingURL, null)
  check('po.snapshotEventsEmpty', snapshotA.pointerEvents.length, 0)
  check('po.snapshotWarningCount', snapshotA.warnings.length, 4)
  check('po.snapshotWarn0', snapshotA.warnings[0], PROJECT_OPEN_WARNING.recoveredFromPreviousRevision)
  check('po.snapshotWarn1', snapshotA.warnings[1], PROJECT_OPEN_WARNING.missingBackgroundMedia)
  check('po.snapshotWarn2', snapshotA.warnings[2], PROJECT_OPEN_WARNING.missingStickers(1))
  check('po.snapshotWarn3', snapshotA.warnings[3], PROJECT_OPEN_WARNING.brokenPointerEvents('事件文件损坏'))
  check('po.snapshotMotionUpgraded', openProject.motion.screenSpringMass, 2.4)
  check('po.snapshotSaved', snapshotIsSaved(snapshotA, resolverA), true)
  check('po.snapshotWorking', snapshotIsSaved(snapshotA, { isWorkingProject: () => true }), false)

  // 重定位分支：素材在包内被移动过
  const relocProject = makeOpenProject({
    canvas: { backgroundSource: makeCanvasStyle().backgroundSource },
    media: makeProjectMediaManifest({
      screen: makeProjectMediaReference({ relativePath: 'media/screen.mov' }),
      camera: makeProjectMediaReference({ relativePath: 'camera-moved.mov' })
    }),
    project: { timeline: makeProjectTimeline({ stickerClips: [] }) }
  })
  const resolverB = {
    isRecoverableProject: () => false,
    isWorkingProject: () => false,
    loadProject: (normalizedPath) => ({
      project: relocProject,
      session: { root: normalizedPath },
      recoveredFromPreviousRevision: false
    }),
    resolve: (relativePath) =>
      relativePath === 'media/screen.mov' || relativePath === 'media/cam.mov'
        ? `/P/${relativePath}`
        : null,
    relocatedRelativePath: (path, session, directories) =>
      path === 'camera-moved.mov' && directories.includes('media') ? 'media/cam.mov' : null,
    fileExists: () => true,
    loadPointerEvents: () => []
  }
  const snapshotB = loadProjectOpenSnapshot('/P', resolverB)
  check('po.relocatedPath', relocProject.media.camera.relativePath, 'media/cam.mov')
  check('po.relocatedWarnings', snapshotB.warnings.length, 1)
  check('po.relocatedWarning', snapshotB.warnings[0], PROJECT_OPEN_WARNING.relocatedMedia(1))
  check('po.relocatedCameraURL', snapshotB.cameraRecordingURL, '/P/media/cam.mov')

  // 系统背景缺失
  const systemBgProject = makeOpenProject({
    canvas: { backgroundSource: { kind: 'systemImage', absolutePath: '/System/bg.heic' } },
    project: { timeline: makeProjectTimeline({ stickerClips: [] }) }
  })
  const resolverC = {
    ...resolverB,
    loadProject: (normalizedPath) => ({
      project: systemBgProject,
      session: { root: normalizedPath },
      recoveredFromPreviousRevision: false
    }),
    fileExists: () => false,
    loadPointerEvents: () => []
  }
  const snapshotC = loadProjectOpenSnapshot('/P', resolverC)
  check('po.systemBgWarn', snapshotC.warnings.includes(PROJECT_OPEN_WARNING.missingSystemBackground), true)
  check('po.systemBgNoProjectWarn', snapshotC.warnings.includes(PROJECT_OPEN_WARNING.missingBackgroundMedia), false)

}


await runMediaAnalysisBatch()

async function runFileBoundaryBatch() {
  const {
    EXPORT_TEMP_DEFAULT_EXTENSION, EXPORT_TEMP_INFIX, canonicalExportPath,
    exportFileTransactionCollides, exportPromotionMode, exportPromotionPlan,
    normalizePath, splitFilePath, temporaryExportPath,
    EXPORT_WATCHDOG_DEFAULT_TIMEOUT, ExportActivityWatchdog, watchdogRepeatInterval,
    DisposalCancelledError, moveProjectPackageToTrash, performDisposalWork,
    removeProjectPackageIfPresent,
    ProjectDocument, projectsEqual, replaceProjectSnapshot, stableStringify,
    PROJECT_CATALOG_PRESENTED_RECENT_LIMIT, PROJECT_CATALOG_RECENT_QUERY_LIMIT,
    loadProjectCatalogSnapshot, projectCatalogSnapshotEquals,
    RECOVERY_DEFAULT_SCREEN_RELATIVE_PATH, RecordingRecoveryJournal,
    makeRecordingRecoverySnapshot,
    SC_FRAME_STATUS, SC_STREAM_FRAME_INFO_STATUS_KEY, decodeFrameStatus,
    frameStatusHasContent, frameStatusName, readAttachmentStatus,
    screenCaptureFrameStatus,
    CAPTURE_STREAM_EXTRA_SURFACE_COST_MIB, CAPTURE_STREAM_MAXIMUM_FPS,
    CAPTURE_STREAM_QUEUE_DEPTH, RECORDING_PERFORMANCE_ACTIVITY_OPTIONS,
    captureStreamMinimumFrameInterval, captureStreamMinimumFrameIntervalSeconds,
    cmTimeSeconds, recordingActivityDisablesIdleSleep,
    makeRecorderProject,
  } = m

  // ================================================ ExportFileTransaction（Swift 33 行）
  check('ft.normalizeDots', normalizePath('/a/b/../c//d/./e'), '/a/c/d/e')
  check('ft.normalizeRoot', normalizePath('/'), '/')
  check('ft.normalizeRelative', normalizePath('a/./b'), 'a/b')
  check('ft.normalizeUp', normalizePath('../a'), '../a')
  check('ft.splitFolder', splitFilePath('/out/a.b.mp4').folder, '/out')
  check('ft.splitBase', splitFilePath('/out/a.b.mp4').base, 'a.b')
  check('ft.splitExtension', splitFilePath('/out/a.b.mp4').fileExtension, 'mp4')
  check('ft.splitNoExtension', splitFilePath('/out/clip').fileExtension, '')
  check('ft.splitHidden', splitFilePath('/out/.hidden').fileExtension, '')
  check('ft.tempInfix', EXPORT_TEMP_INFIX, 'dogsc-export')
  check('ft.tempDefaultExt', EXPORT_TEMP_DEFAULT_EXTENSION, 'mp4')
  check(
    'ft.tempPath',
    temporaryExportPath('/out/video.mp4', 'ABC-123'),
    '/out/.video.dogsc-export-abc-123.tmp.mp4'
  )
  check(
    'ft.tempPathNoExtension',
    temporaryExportPath('/out/video', 'U1'),
    '/out/.video.dogsc-export-u1.tmp.mp4'
  )
  check(
    'ft.tempPathDotBase',
    temporaryExportPath('/out/final.cut.mp4', 'U2'),
    '/out/.final.cut.dogsc-export-u2.tmp.mp4'
  )
  check('ft.collides', exportFileTransactionCollides('/out/a.mp4', ['/out/a.mp4']), true)
  check('ft.collidesDots', exportFileTransactionCollides('/out/./a.mp4', ['/out/a.mp4']), true)
  check('ft.notCollides', exportFileTransactionCollides('/out/a.mp4', ['/out/b.mp4']), false)
  check(
    'ft.collidesSymlink',
    exportFileTransactionCollides('/out/link.mp4', ['/out/real.mp4'], (p) =>
      p === '/out/link.mp4' ? '/out/real.mp4' : p
    ),
    true
  )
  check('ft.promoteExisting', exportPromotionMode(true), 'replace')
  check('ft.promoteNew', exportPromotionMode(false), 'move')
  check('ft.planMode', exportPromotionPlan('/out/.t.tmp.mp4', '/out/a.mp4', true).mode, 'replace')

  // ================================================ ExportActivityWatchdog（Swift 54 行）
  check('wd.defaultTimeout', EXPORT_WATCHDOG_DEFAULT_TIMEOUT, 120)
  check('wd.repeatLong', watchdogRepeatInterval(120), 2)
  check('wd.repeatShort', watchdogRepeatInterval(3), 1.5)

  const makeScheduler = () => {
    let clock = 0
    const timers = []
    return {
      now: () => clock,
      schedule: (delaySeconds, repeatSeconds, callback) => {
        const entry = { delaySeconds, repeatSeconds, callback, active: true }
        timers.push(entry)
        return () => {
          entry.active = false
        }
      },
      advance: (seconds) => {
        clock += seconds
      },
      fireActive: () => {
        for (const entry of timers) if (entry.active) entry.callback()
      },
      timers
    }
  }

  const sched = makeScheduler()
  let stalls = 0
  const watchdog = new ExportActivityWatchdog({
    timeout: 120,
    onStall: () => {
      stalls++
    },
    scheduler: sched
  })
  check('wd.scheduleDelay', sched.timers[0].delaySeconds, 120)
  check('wd.scheduleRepeat', sched.timers[0].repeatSeconds, 2)
  sched.advance(119.9)
  sched.fireActive()
  check('wd.notYet', stalls, 0)
  check('wd.notStopped', watchdog.isStopped, false)
  sched.advance(0.2)
  sched.fireActive()
  check('wd.stalled', stalls, 1)
  check('wd.stopped', watchdog.isStopped, true)
  sched.advance(500)
  sched.fireActive()
  check('wd.stallOnceOnly', stalls, 1)

  // 进度刷新会顺延：读与写都算进度
  const sched2 = makeScheduler()
  let stalls2 = 0
  const watchdog2 = new ExportActivityWatchdog({
    timeout: 10,
    onStall: () => {
      stalls2++
    },
    scheduler: sched2
  })
  sched2.advance(9)
  watchdog2.recordProgress()
  check('wd.progressTime', watchdog2.lastProgressTime, 9)
  sched2.advance(5)
  sched2.fireActive()
  check('wd.progressResets', stalls2, 0)

  // cancel 后不再触发
  const sched3 = makeScheduler()
  let stalls3 = 0
  const watchdog3 = new ExportActivityWatchdog({
    timeout: 10,
    onStall: () => {
      stalls3++
    },
    scheduler: sched3
  })
  watchdog3.cancel()
  sched3.advance(100)
  sched3.fireActive()
  check('wd.cancelNoStall', stalls3, 0)
  check('wd.cancelStopped', watchdog3.isStopped, true)
  watchdog.dispose()
  watchdog2.dispose()
  watchdog3.dispose()

  // ================================================ ProjectPackageDisposal（Swift 36 行）
  const makeFileSystem = (existing) => {
    const calls = []
    return {
      calls,
      trashItem: (path) => calls.push(['trash', path]),
      removeItem: (path) => calls.push(['remove', path]),
      fileExists: (path) => existing.includes(path)
    }
  }
  const fsTrash = makeFileSystem(['/P'])
  await moveProjectPackageToTrash(fsTrash, '/P')
  check('pd.trashCalled', fsTrash.calls.length, 1)
  check('pd.trashPath', fsTrash.calls[0][1], '/P')
  check('pd.trashNeverRemoves', fsTrash.calls.some((c) => c[0] === 'remove'), false)

  const fsExisting = makeFileSystem(['/P'])
  await removeProjectPackageIfPresent(fsExisting, '/P')
  check('pd.removeExisting', fsExisting.calls.length, 1)
  const fsAbsent = makeFileSystem([])
  await removeProjectPackageIfPresent(fsAbsent, '/P')
  check('pd.removeSkipped', fsAbsent.calls.length, 0)
  const fsFailing = {
    trashItem: () => {},
    removeItem: () => {
      throw new Error('权限不足')
    },
    fileExists: () => true
  }
  let swallowed = false
  await removeProjectPackageIfPresent(fsFailing, '/P')
  swallowed = true
  check('pd.removeSwallows', swallowed, true)

  let operated = 0
  const cancelFlag = { cancelled: false }
  let cancelThrown = false
  try {
    await performDisposalWork(
      () => {
        operated++
      },
      { isCancelled: () => true }
    )
  } catch (error) {
    cancelThrown = error instanceof DisposalCancelledError
  }
  check('pd.cancelThrows', cancelThrown, true)
  check('pd.cancelSkipsOperation', operated, 0)
  let postCancel = false
  try {
    await performDisposalWork(
      () => {
        operated++
        // 操作过程中被取消：结束后的检查必须抛
        cancelFlag.cancelled = true
      },
      { isCancelled: () => cancelFlag.cancelled }
    )
  } catch (error) {
    postCancel = error instanceof DisposalCancelledError
  }
  check('pd.cancelAfterOperation', postCancel, true)

  // ================================================ ProjectDocument（Swift 24 行）
  const docProjectA = makeRecorderProject({ title: 'A' })
  const docProjectB = makeRecorderProject({ title: 'B' })
  // 同一份数据的深拷贝（makeRecorderProject 每次都生成新 createdAt，不能直接对比两次构造）
  const docProjectACopy = JSON.parse(JSON.stringify(docProjectA))
  check('doc.equal', projectsEqual(docProjectA, docProjectACopy), true)
  check('doc.notEqual', projectsEqual(docProjectA, docProjectB), false)
  check(
    'doc.keyOrderInsensitive',
    stableStringify({ a: 1, b: 2 }) === stableStringify({ b: 2, a: 1 }),
    true
  )
  const plainDoc = new ProjectDocument(docProjectA)
  check('doc.noopReplace', plainDoc.replace(docProjectACopy), false)
  check('doc.commitReplace', plainDoc.replace(docProjectB), true)
  check('doc.projectUpdated', plainDoc.project.title, 'B')
  let notified = 0
  const observedDoc = new ProjectDocument(docProjectA, () => {
    notified++
  })
  observedDoc.replace(docProjectB)
  observedDoc.replace(docProjectB)
  check('doc.notifyOnce', notified, 1)
  const pureReplace = replaceProjectSnapshot(docProjectA, docProjectA)
  check('doc.pureNoopKeepsReference', pureReplace.project === docProjectA, true)
  check('doc.pureNoopFlag', pureReplace.didCommit, false)

  // ================================================ ProjectCatalogSnapshot（Swift 19 行）
  check('cat.queryLimit', PROJECT_CATALOG_RECENT_QUERY_LIMIT, 50)
  check('cat.presentedLimit', PROJECT_CATALOG_PRESENTED_RECENT_LIMIT, 8)
  const allProjects = Array.from({ length: 60 }, (_, i) => `/P/${i}`)
  let receivedCandidates = null
  const catalog = loadProjectCatalogSnapshot({
    recentProjectPaths: (limit) => allProjects.slice(0, limit),
    recoverableProjectPaths: (candidates) => {
      receivedCandidates = candidates
      return ['/P/40']
    }
  })
  check('cat.recentTrimmed', catalog.recent.length, 8)
  check('cat.recentFirst', catalog.recent[0], '/P/0')
  check('cat.recoverableUsesFullQuery', receivedCandidates.length, 50)
  check('cat.recoverableValue', catalog.recoverable[0], '/P/40')
  check('cat.equals', projectCatalogSnapshotEquals(catalog, { ...catalog }), true)
  check(
    'cat.notEquals',
    projectCatalogSnapshotEquals(catalog, { recent: catalog.recent, recoverable: [] }),
    false
  )

  // ================================================ RecordingRecoveryJournal（Swift 44 行）
  check('rj.defaultScreen', RECOVERY_DEFAULT_SCREEN_RELATIVE_PATH, 'media/screen-0001.mp4')
  const recoverySnapshot = makeRecordingRecoverySnapshot({
    state: 'recording',
    session: { root: '/P' },
    frameRate: 60
  })
  check('rj.defaultState', recoverySnapshot.state, 'recording')
  check('rj.defaultNoSample', recoverySnapshot.appendsPerformanceSample, false)
  check('rj.defaultScreenPath', recoverySnapshot.screenRelativePath, 'media/screen-0001.mp4')
  check('rj.defaultMeasurement', recoverySnapshot.measurement, null)

  const events = []
  const journalStore = {
    appendRecordingPerformanceSample: async (sample) => {
      events.push(`sample:${sample.count}`)
    },
    writeRecoveryManifest: async (fields) => {
      events.push(`manifest:${fields.state}:${fields.performanceSummary == null ? 'none' : 'summary'}`)
    }
  }
  const journal = new RecordingRecoveryJournal(journalStore)
  const monitor = {
    sample: () => ({ count: 7 }),
    summary: { sampleCount: 7 }
  }
  await journal.persist(
    makeRecordingRecoverySnapshot({
      state: 'recording',
      session: {},
      frameRate: 60,
      performanceMonitor: monitor,
      appendsPerformanceSample: true
    })
  )
  check('rj.appendFirst', events[0], 'sample:7')
  check('rj.manifestSecond', events[1], 'manifest:recording:summary')
  await journal.persist(
    makeRecordingRecoverySnapshot({
      state: 'recording',
      session: {},
      frameRate: 60,
      performanceMonitor: monitor,
      appendsPerformanceSample: false
    })
  )
  check('rj.skipsSample', events[2], 'manifest:recording:summary')
  check('rj.eventsTotal', events.length, 3)
  // 终态写与心跳写共用队列：顺序严格保持
  const order = []
  const slowStore = {
    appendRecordingPerformanceSample: () => {},
    writeRecoveryManifest: async (fields) => {
      await new Promise((resolve) => setTimeout(resolve, fields.state === 'recording' ? 20 : 0))
      order.push(fields.state)
    }
  }
  const journal2 = new RecordingRecoveryJournal(slowStore)
  const heartbeat = journal2.persist(
    makeRecordingRecoverySnapshot({ state: 'recording', session: {}, frameRate: 60 })
  )
  const complete = journal2.persist(
    makeRecordingRecoverySnapshot({ state: 'complete', session: {}, frameRate: 60 })
  )
  await Promise.all([heartbeat, complete])
  await journal2.drain()
  check('rj.serializedFirst', order[0], 'recording')
  check('rj.serializedSecond', order[1], 'complete')

  // ================================================ ScreenCaptureFrameMetadata（Swift 31 行）
  check('sm.statusKey', SC_STREAM_FRAME_INFO_STATUS_KEY, 'status')
  check('sm.complete', SC_FRAME_STATUS.complete, 0)
  check('sm.stopped', SC_FRAME_STATUS.stopped, 5)
  check('sm.dictComplete', screenCaptureFrameStatus([{ status: 0 }]), 0)
  check('sm.dictIdle', screenCaptureFrameStatus([{ status: 1 }]), 1)
  check('sm.mapValue', screenCaptureFrameStatus([new Map([['status', 3]])]), 3)
  check('sm.stringNumber', screenCaptureFrameStatus([{ status: '2' }]), 2)
  check('sm.missingKey', screenCaptureFrameStatus([{}]), null)
  check('sm.emptyArray', screenCaptureFrameStatus([]), null)
  check('sm.nullArray', screenCaptureFrameStatus(null), null)
  check('sm.unknownRaw', screenCaptureFrameStatus([{ status: 9 }]), null)
  check('sm.unknownDecode', decodeFrameStatus(42), null)
  check('sm.readNumber', readAttachmentStatus({ status: 4 }), 4)
  check('sm.readNonObject', readAttachmentStatus(4), null)
  check('sm.nameComplete', frameStatusName(0), 'complete')
  check('sm.nameUnknown', frameStatusName(null), 'unknown')
  check('sm.hasContentComplete', frameStatusHasContent(0), true)
  check('sm.hasContentIdle', frameStatusHasContent(1), false)
  check('sm.hasContentBlank', frameStatusHasContent(2), false)

  // ================================================ CaptureStreamCadence（Swift 40 行）
  check('cs.maxFps', CAPTURE_STREAM_MAXIMUM_FPS, 60)
  const displayInterval = captureStreamMinimumFrameInterval('display')
  check('cs.displayValue', displayInterval.value, 1)
  check('cs.displayTimescale', displayInterval.timescale, 60)
  check('cs.windowSame', cmTimeSeconds(captureStreamMinimumFrameInterval('window')), 1 / 60)
  check('cs.areaSame', cmTimeSeconds(captureStreamMinimumFrameInterval('area')), 1 / 60)
  check('cs.deviceZero', cmTimeSeconds(captureStreamMinimumFrameInterval('device')), 0)
  check('cs.deviceSeconds', captureStreamMinimumFrameIntervalSeconds('device'), 0)
  check('cs.displaySeconds', captureStreamMinimumFrameIntervalSeconds('display'), 1 / 60)
  check('cs.queueDepth', CAPTURE_STREAM_QUEUE_DEPTH, 8)
  check('cs.surfaceCost', CAPTURE_STREAM_EXTRA_SURFACE_COST_MIB, 42)
  check('cs.activityCount', RECORDING_PERFORMANCE_ACTIVITY_OPTIONS.length, 3)
  check('cs.activityNoIdleSleep', recordingActivityDisablesIdleSleep(), true)

}

await runFileBoundaryBatch()

async function runCaptureSupportBatch() {
  const {
    EditorThumbnailPermits, ThumbnailPermitCancelledError,
    cameraReadinessEquals, cameraReadinessPermitsRecording, recorderCameraReadiness,
    recorderStartAvailability, startAvailabilityPermitsRecording,
    captureAreaSelectionOutcome, captureDisplayIdentity, resolveCaptureDisplay,
    resolveCaptureDisplayScreen, screenDeviceDisplayID,
    EDITOR_EXTERNAL_ACTIONS, interactionEndPolicy, preparationAllowsProceeding,
    prepareExternalAction,
    CAPTURE_AREA_SAFE_MARGIN, CAPTURE_AREA_TOOLBAR_GAP, CAPTURE_AREA_TOOLBAR_HEIGHT,
    CAPTURE_AREA_TOOLBAR_WIDTH, captureAreaSelectionScale, captureAreaToolbarFrame,
    rectMaxX, rectMaxY, rectMidX, rectMinX, rectMinY,
    CAPTURE_AREA_SELECTION_MOTION_DURATION, CaptureAreaSelectionMotion,
    selectionMotionIsComplete, selectionMotionProgress,
    persistRecordingPointerEvents, prepareRecordingPointerFinalization,
    SCENE_PRESET_ASSET_SUBDIRECTORY, makeScenePresetBackgroundAsset,
    retainedScenePresetAsset, retainedScenePresetFilename, scenePresetAssetDirectory,
    scenePresetAssetExtension, scenePresetAssetIsAvailable, scenePresetAssetPath,
    scenePresetBackgroundSource,
  } = m

  // ================================================ EditorThumbnailPermits（Swift 49 行）
  const permits = new EditorThumbnailPermits(2)
  check('tp.limit', permits.permitLimit, 2)
  await permits.acquire()
  await permits.acquire()
  check('tp.activeFull', permits.activeCount, 2)
  check('tp.noWaiting', permits.waitingCount, 0)
  let thirdGranted = false
  const third = permits.acquire().then(() => {
    thirdGranted = true
  })
  check('tp.queued', permits.waitingCount, 1)
  check('tp.queuedNotGranted', thirdGranted, false)
  // release 是「转移许可」：队首直接拿到，active 不变
  permits.release()
  await third
  check('tp.transferred', thirdGranted, true)
  check('tp.activeUnchanged', permits.activeCount, 2)
  check('tp.queueDrained', permits.waitingCount, 0)
  permits.release()
  permits.release()
  check('tp.activeDecremented', permits.activeCount, 0)
  permits.release()
  check('tp.activeFloor', permits.activeCount, 0)

  // 排队中取消：立即出队并拒绝
  const permits2 = new EditorThumbnailPermits(1)
  await permits2.acquire()
  let cancelWaiter = null
  const queued = permits2.acquire({ registerCancellation: (cancel) => { cancelWaiter = cancel } })
  check('tp2.queued', permits2.waitingCount, 1)
  cancelWaiter()
  let cancelledError = null
  try {
    await queued
  } catch (error) {
    cancelledError = error
  }
  check('tp2.cancelled', cancelledError instanceof ThumbnailPermitCancelledError, true)
  check('tp2.queueEmptyAfterCancel', permits2.waitingCount, 0)
  permits2.release()
  // 入口即取消
  const permits3 = new EditorThumbnailPermits(1)
  let immediateCancel = false
  try {
    await permits3.acquire({ isCancelled: () => true })
  } catch (error) {
    immediateCancel = error instanceof ThumbnailPermitCancelledError
  }
  check('tp3.immediateCancel', immediateCancel, true)
  check('tp3.noPermitConsumed', permits3.activeCount, 0)

  // ================================================ RecorderStartAvailability（Swift 47 行）
  const noCamera = recorderCameraReadiness(false, null)
  check('sa.disabledKind', noCamera.kind, 'disabled')
  check('sa.disabledPermits', cameraReadinessPermitsRecording(noCamera), true)
  const preparing = recorderCameraReadiness(true, null)
  check('sa.preparingKind', preparing.kind, 'preparing')
  check('sa.preparingBlocks', cameraReadinessPermitsRecording(preparing), false)
  const readyCamera = recorderCameraReadiness(true, { width: 1920, height: 1080, framesPerSecond: 30 })
  check('sa.readyKind', readyCamera.kind, 'ready')
  check('sa.readyPermits', cameraReadinessPermitsRecording(readyCamera), true)
  check(
    'sa.readyFormat',
    cameraReadinessEquals(readyCamera, recorderCameraReadiness(true, { width: 1920, height: 1080, framesPerSecond: 30 })),
    true
  )
  check(
    'sa.formatDiffers',
    cameraReadinessEquals(readyCamera, recorderCameraReadiness(true, { width: 1280, height: 720, framesPerSecond: 30 })),
    false
  )
  check('sa.kindDiffers', cameraReadinessEquals(noCamera, preparing), false)
  check('sa.needsTarget', recorderStartAvailability(false, noCamera), 'needsCaptureTarget')
  check('sa.needsTargetWins', recorderStartAvailability(false, preparing), 'needsCaptureTarget')
  check('sa.preparingCamera', recorderStartAvailability(true, preparing), 'preparingCamera')
  check('sa.readyNoCamera', recorderStartAvailability(true, noCamera), 'ready')
  check('sa.permitsReady', startAvailabilityPermitsRecording('ready'), true)
  check('sa.permitsPreparing', startAvailabilityPermitsRecording('preparingCamera'), false)

  // ================================================ CaptureDisplayResolution（Swift 67 行）
  const screens = [
    { id: 1, name: '内建' },
    { id: 2, name: '外接 A' },
    { id: null, name: '虚拟' }
  ]
  check('cd.explicitHit', resolveCaptureDisplay(2, screens, (s) => s.id, 1).name, '外接 A')
  // 显式 ID 找不到 → null，绝不降级到别的屏
  check('cd.explicitMiss', resolveCaptureDisplay(9, screens, (s) => s.id, 1), null)
  check('cd.preferred', resolveCaptureDisplay(null, screens, (s) => s.id, 2).name, '外接 A')
  check('cd.preferredMissing', resolveCaptureDisplay(null, screens, (s) => s.id, 7).name, '内建')
  check(
    'cd.firstWithID',
    resolveCaptureDisplay(null, [{ id: null, name: 'X' }, { id: 5, name: 'Y' }], (s) => s.id, null).name,
    'Y'
  )
  check('cd.allNull', resolveCaptureDisplay(null, [{ id: null, name: 'X' }], (s) => s.id, null), null)
  check('cd.screenWrapper', resolveCaptureDisplayScreen(1, screens, 2).name, '内建')
  check('cd.identity', captureDisplayIdentity({ id: 3, name: '屏' }).id, 3)
  check('cd.identityNull', captureDisplayIdentity({ id: null, name: '屏' }), null)
  check('cd.deviceID', screenDeviceDisplayID({ NSScreenNumber: 2 }), 2)
  check('cd.deviceIDString', screenDeviceDisplayID({ NSScreenNumber: '4' }), 4)
  check('cd.deviceIDMissing', screenDeviceDisplayID({}), null)
  check('cd.deviceIDNull', screenDeviceDisplayID(null), null)
  const selectedOutcome = captureAreaSelectionOutcome(
    { display: { id: 1, name: '屏' }, rect: { x: 0, y: 0, width: 1, height: 1 } },
    false,
    1
  )
  check('cd.outcomeSelected', selectedOutcome.kind, 'selected')
  check('cd.outcomeCancelled', captureAreaSelectionOutcome(null, true, 1).kind, 'cancelled')
  const unavailable = captureAreaSelectionOutcome(null, false, 9)
  check('cd.outcomeUnavailable', unavailable.kind, 'displayUnavailable')
  check('cd.outcomeRequestedID', unavailable.requestedID, 9)

  // ================================================ EditorInteractionLifecycle（Swift 29 行）
  check('il.actionCount', EDITOR_EXTERNAL_ACTIONS.length, 4)
  check('il.policyExport', interactionEndPolicy('export'), 'cancel')
  check('il.policyDeactivation', interactionEndPolicy('windowDeactivation'), 'cancel')
  check('il.policyClosing', interactionEndPolicy('windowClosing'), 'cancel')
  check('il.policyReplacement', interactionEndPolicy('projectReplacement'), 'cancel')
  check('il.noDraft', prepareExternalAction('export', false), 'ready')
  check('il.draftCancelled', prepareExternalAction('export', true), 'cancelledDraft')
  check('il.allowsProceed', preparationAllowsProceeding('cancelledDraft'), true)

  // ================================================ CaptureAreaSelectionLayout（Swift 26 行）
  check('al.toolbarWidth', CAPTURE_AREA_TOOLBAR_WIDTH, 642)
  check('al.toolbarHeight', CAPTURE_AREA_TOOLBAR_HEIGHT, 60)
  check('al.margin', CAPTURE_AREA_SAFE_MARGIN, 12)
  check('al.gap', CAPTURE_AREA_TOOLBAR_GAP, 14)
  const bigDisplay = { x: 0, y: 0, width: 1920, height: 1080 }
  check('al.scalePreferred', captureAreaSelectionScale(bigDisplay, 1), 1)
  const smallDisplay = { x: 0, y: 0, width: 300, height: 60 }
  check('al.scaleWidthBound', captureAreaSelectionScale(smallDisplay, 1), 300 / 666, 1e-12)
  check('al.scalePreferredWins', captureAreaSelectionScale(bigDisplay, 0.5), 0.5)
  check('al.rectMidX', rectMidX({ x: 100, y: 0, width: 200, height: 0 }), 200)
  check('al.rectMaxY', rectMaxY({ x: 0, y: 100, width: 0, height: 50 }), 150)
  check('al.rectMinX', rectMinX({ x: 7, y: 0, width: 0, height: 0 }), 7)
  check('al.rectMaxX', rectMaxX({ x: 7, y: 0, width: 3, height: 0 }), 10)
  check('al.rectMinY', rectMinY({ x: 0, y: 9, width: 0, height: 0 }), 9)
  const toolbar = captureAreaToolbarFrame(
    { x: 100, y: 100, width: 200, height: 100 },
    { x: 0, y: 0, width: 1000, height: 800 },
    1
  )
  check('al.frameBelowY', toolbar.y, 26) // 100 - 60 - 14
  check('al.frameX', toolbar.x, 12) // 夹到安全区左边
  check('al.frameWidth', toolbar.width, 642)
  check('al.frameHeight', toolbar.height, 60)
  const toolbarAbove = captureAreaToolbarFrame(
    { x: 400, y: 10, width: 200, height: 100 },
    { x: 0, y: 0, width: 1000, height: 800 },
    1
  )
  check('al.frameAboveY', toolbarAbove.y, 124) // 110 + 14
  check('al.frameCenteredX', toolbarAbove.x, 500 - 321)
  const toolbarClamped = captureAreaToolbarFrame(
    { x: 400, y: 400, width: 100, height: 10 },
    { x: 0, y: 0, width: 700, height: 300 },
    1
  )
  check('al.frameClampedY', toolbarClamped.y, 300 - 12 - 60)

  // ================================================ CaptureAreaSelectionMotion（Swift 38 行）
  check('mo.duration', CAPTURE_AREA_SELECTION_MOTION_DURATION, 0.32)
  check('mo.start', selectionMotionProgress(0), 0)
  check('mo.mid', selectionMotionProgress(0.16), 0.875)
  check('mo.end', selectionMotionProgress(0.32), 1)
  check('mo.clampHigh', selectionMotionProgress(1), 1)
  check('mo.clampLow', selectionMotionProgress(-1), 0)
  check('mo.reduceMotion', selectionMotionProgress(0.1, 0.32, true), 1)
  check('mo.completeAtOne', selectionMotionIsComplete(1), true)
  check('mo.incomplete', selectionMotionIsComplete(0.999), false)

  const motionValues = []
  let currentTime = 0
  let pendingFrame = null
  const motion = new CaptureAreaSelectionMotion(() => false)
  motion.start((progress) => motionValues.push(progress), {
    now: () => currentTime,
    nextFrame: (callback) => {
      pendingFrame = callback
      return () => {
        pendingFrame = null
      }
    }
  })
  check('mo.firstFrameZero', motionValues[0], 0)
  check('mo.running', motion.isRunning, true)
  currentTime = 0.16
  pendingFrame()
  check('mo.tickMid', motionValues[1], 0.875)
  currentTime = 0.4
  pendingFrame()
  check('mo.tickEnd', motionValues[2], 1)
  check('mo.stoppedAtEnd', motion.isRunning, false)
  check('mo.framesTotal', motionValues.length, 3)
  // reduceMotion 下直接到终态并停止
  const motionRM = new CaptureAreaSelectionMotion(() => true)
  const rmValues = []
  let pendingRM = null
  motionRM.start((progress) => rmValues.push(progress), {
    now: () => 0,
    nextFrame: (callback) => {
      pendingRM = callback
      return () => {
        pendingRM = null
      }
    }
  })
  pendingRM()
  check('mo.reduceMotionEnd', rmValues[rmValues.length - 1], 1)
  check('mo.reduceMotionStops', motionRM.isRunning, false)

  // ================================================ RecordingPointerFinalization（Swift 49 行）
  let checks = 0
  const finalized = prepareRecordingPointerFinalization([], {
    startOffset: 0,
    sourceStartTime: 0,
    createsAutomaticZooms: true,
    easing: '弹簧',
    transitionDuration: 0.7,
    checkCancellation: () => {
      checks++
    }
  })
  check('pf.cancelChecks', checks, 3)
  check('pf.emptyEvents', finalized.events.length, 0)
  check('pf.emptyAnimations', finalized.automaticZoomAnimations.length, 0)
  const noZoom = prepareRecordingPointerFinalization([], {
    startOffset: 0,
    sourceStartTime: 0,
    createsAutomaticZooms: false,
    easing: '弹簧',
    transitionDuration: 0.7
  })
  check('pf.noAutoZoom', noZoom.automaticZoomAnimations.length, 0)
  const savedEvents = []
  let persistChecks = 0
  await persistRecordingPointerEvents([], { root: '/P' }, {
    savePointerEvents: (events) => savedEvents.push(events.length)
  }, {
    checkCancellation: () => {
      persistChecks++
    }
  })
  check('pf.persistChecks', persistChecks, 2)
  check('pf.persisted', savedEvents.length, 1)

  // ================================================ ScenePresetBackgroundAsset（Swift 47 行）
  check('sp.subdirectory', SCENE_PRESET_ASSET_SUBDIRECTORY, 'DogSC/ScenePresets/Assets')
  check('sp.directory', scenePresetAssetDirectory('/AppData'), '/AppData/DogSC/ScenePresets/Assets')
  check('sp.directoryTrailing', scenePresetAssetDirectory('/AppData/'), '/AppData/DogSC/ScenePresets/Assets')
  const asset = makeScenePresetBackgroundAsset('scene-1.png', false)
  check('sp.path', scenePresetAssetPath(asset, '/Assets'), '/Assets/scene-1.png')
  check('sp.rejectEmpty', scenePresetAssetPath(makeScenePresetBackgroundAsset('', false), '/Assets'), null)
  check('sp.rejectSlash', scenePresetAssetPath(makeScenePresetBackgroundAsset('a/b.png', false), '/Assets'), null)
  check('sp.rejectBackslash', scenePresetAssetPath(makeScenePresetBackgroundAsset('a\\b.png', false), '/Assets'), null)
  check('sp.rejectDot', scenePresetAssetPath(makeScenePresetBackgroundAsset('.', false), '/Assets'), null)
  check('sp.rejectDotDot', scenePresetAssetPath(makeScenePresetBackgroundAsset('..', false), '/Assets'), null)
  check('sp.available', scenePresetAssetIsAvailable(asset, '/Assets', () => true), true)
  check('sp.unavailable', scenePresetAssetIsAvailable(asset, '/Assets', () => false), false)
  const imageSource = scenePresetBackgroundSource(asset, '/Assets', () => true)
  check('sp.sourceKind', imageSource.kind, 'systemImage')
  check('sp.sourcePath', imageSource.absolutePath, '/Assets/scene-1.png')
  const videoSource = scenePresetBackgroundSource(
    makeScenePresetBackgroundAsset('scene-1.mov', true),
    '/Assets',
    () => true
  )
  check('sp.videoKind', videoSource.kind, 'systemVideo')
  check('sp.sourceMissing', scenePresetBackgroundSource(asset, '/Assets', () => false), null)
  check('sp.extGiven', scenePresetAssetExtension('/tmp/clip.MP4', true), 'MP4')
  check('sp.extVideoDefault', scenePresetAssetExtension('/tmp/clip', true), 'mov')
  check('sp.extImageDefault', scenePresetAssetExtension('/tmp/clip', false), 'png')
  check('sp.extTrailingDot', scenePresetAssetExtension('/tmp/clip.', false), 'png')
  check('sp.retainedName', retainedScenePresetFilename('/tmp/clip.mov', true, 'ABC'), 'scene-ABC.mov')
  const retained = retainedScenePresetAsset('/tmp/clip.heic', false, 'DEF')
  check('sp.retainedFilename', retained.filename, 'scene-DEF.heic')
  check('sp.retainedIsVideo', retained.asset.isVideo, false)

}

await runCaptureSupportBatch()

async function runExportStatusBatch() {
  const {
    EXPORT_STAGES, exportDurationText, exportStageFromRawValue, exportStageRawValue,
    exportStageTitle, exportStatusElapsedLabel, exportStatusRemainingLabel,
    exportStatusTitle, makeExportStatus, ExportTimeEstimator,
    ExportProgressCoalescer, ExportProgressRelay,
    exportProgressDeliveryDelayNanoseconds,
    makeScreenTopologyNode, screenTopologyGeometryFacts, screenTopologyModeFacts,
    screenTopologyNodeEquals, ScreenTopologySnapshot, ScreenTopologyDelta,
    ScreenTopologyReconfigurationState, ScreenTopologyMonitor,
  } = m

  // ================================================ ExportStatus（Swift 85 行）
  check('es.stageCount', EXPORT_STAGES.length, 4)
  check('es.rawCancelling', exportStageRawValue('cancelling'), 3)
  check('es.fromRaw', exportStageFromRawValue(2), 'finishing')
  check('es.fromRawOutOfRange', exportStageFromRawValue(9), null)
  check('es.titlePreparing', exportStageTitle('preparing', false), '正在准备素材')
  check('es.titleProcessingVideo', exportStageTitle('processing', false), '正在合成与编码')
  check('es.titleProcessingAudio', exportStageTitle('processing', true), '正在处理音频')
  check('es.titleFinishing', exportStageTitle('finishing', false), '正在完成文件')
  check('es.titleCancelling', exportStageTitle('cancelling', false), '正在取消导出')

  check('es.defaultStage', makeExportStatus().stage, 'preparing')
  check('es.defaultRemaining', makeExportStatus().remaining, null)
  check('es.title', exportStatusTitle(makeExportStatus({ stage: 'processing', audioOnly: true })), '正在处理音频')
  check('es.elapsedLabel', exportStatusElapsedLabel(makeExportStatus({ elapsed: 65 })), '已用时 1:05')
  // 五级优先级
  check(
    'es.labelCancellingFirst',
    exportStatusRemainingLabel(makeExportStatus({ stage: 'cancelling', secondsWithoutProgress: 60 })),
    '正在释放导出资源…'
  )
  check(
    'es.labelStalled',
    exportStatusRemainingLabel(makeExportStatus({ secondsWithoutProgress: 20, remaining: 30 })),
    '暂未收到新进度，可继续等待或取消后重试'
  )
  check(
    'es.labelFinishing',
    exportStatusRemainingLabel(makeExportStatus({ stage: 'finishing', remaining: 30 })),
    '正在写入最终文件…'
  )
  check(
    'es.labelEstimating',
    exportStatusRemainingLabel(makeExportStatus({ remaining: null })),
    '正在估算剩余时间…'
  )
  check(
    'es.labelRemaining',
    exportStatusRemainingLabel(makeExportStatus({ remaining: 125 })),
    '预计剩余约 2:05'
  )
  check(
    'es.labelStalledBelowThreshold',
    exportStatusRemainingLabel(makeExportStatus({ secondsWithoutProgress: 19.9, remaining: 10 })),
    '预计剩余约 0:10'
  )
  // durationText 向上取整
  check('es.durationZero', exportDurationText(0), '0:00')
  check('es.durationCeil', exportDurationText(4.2), '0:05')
  check('es.durationExact', exportDurationText(59), '0:59')
  check('es.durationMinute', exportDurationText(60), '1:00')
  check('es.durationLastMinute', exportDurationText(3599), '59:59')
  check('es.durationHour', exportDurationText(3600), '1:00:00')
  check('es.durationHourMinute', exportDurationText(3661), '1:01:01')
  check('es.durationNaN', exportDurationText(NaN), '0:00')
  check('es.durationNegative', exportDurationText(-5), '0:00')
  check('es.durationInfinity', exportDurationText(Infinity), '0:00')

  // ExportTimeEstimator：线性进度 → 精确剩余
  const estimator = new ExportTimeEstimator()
  estimator.restart(0, 0)
  let lastEstimate = null
  for (let t = 0; t <= 20; t++) {
    lastEstimate = estimator.sample(t, t * 0.025)
  }
  check('es.estimateRemaining', lastEstimate.remaining, 20)
  check('es.estimateIdle', lastEstimate.idle, 0)
  // 早期不给估算（进度 < 3%）
  const early = new ExportTimeEstimator()
  early.restart(0, 0)
  const earlySample = early.sample(1, 0.01)
  check('es.estimateEarlyNull', earlySample.remaining, null)
  // 卡住超过 5s 不给估算
  const stalled = new ExportTimeEstimator()
  stalled.restart(0, 0)
  for (let t = 0; t <= 12; t++) stalled.sample(t, t * 0.025)
  const stalledSample = stalled.sample(20, 12 * 0.025)
  check('es.estimateStalledNull', stalledSample.remaining, null)
  check('es.estimateStalledIdle', stalledSample.idle, 8)
  // 速率突变 → 隐藏估算
  const jumpy = new ExportTimeEstimator()
  jumpy.restart(0, 0)
  for (let t = 0; t <= 12; t++) jumpy.sample(t, t * 0.02)
  const jumped = jumpy.sample(13, 0.6)
  check('es.estimateRateMismatchNull', jumped.remaining, null)
  // 完成时不给估算
  const finished = new ExportTimeEstimator()
  finished.restart(0, 0)
  for (let t = 0; t <= 12; t++) finished.sample(t, t * 0.02)
  check('es.estimateCompleteNull', finished.sample(13, 1).remaining, null)
  // 样本窗口只留 24 秒
  const pruning = new ExportTimeEstimator()
  pruning.restart(0, 0)
  for (let t = 0; t <= 60; t++) pruning.sample(t, Math.min(t * 0.02, 0.99))
  const prunedSample = pruning.sample(61, 0.99)
  check('es.estimatePrunedWindow', prunedSample.remaining, null)

  // ================================================ ExportProgressRelay（Swift 85 行）
  const coalescer = new ExportProgressCoalescer()
  check('pr.initialActive', coalescer.isActive, true)
  check('pr.firstSubmit', coalescer.submit(0.5), true)
  check('pr.secondSubmit', coalescer.submit(0.7), false)
  check('pr.latestKept', coalescer.latestValue, 0.7)
  check('pr.scheduled', coalescer.deliveryIsScheduled, true)
  const delivered = coalescer.takePendingForDelivery()
  check('pr.takeValue', delivered, 0.7)
  check('pr.clearedAfterTake', coalescer.latestValue, null)
  check('pr.unscheduledAfterTake', coalescer.deliveryIsScheduled, false)
  check('pr.takeAgain', coalescer.takePendingForDelivery(), null)
  check('pr.clampLow', (coalescer.submit(-1), coalescer.latestValue), 0)
  check('pr.clampHigh', (coalescer.submit(2), coalescer.latestValue), 1)
  check('pr.clampNonFinite', (coalescer.submit(NaN), coalescer.latestValue), 0)
  coalescer.invalidate()
  check('pr.inactive', coalescer.isActive, false)
  check('pr.submitAfterInvalidate', coalescer.submit(0.4), false)
  check('pr.takeAfterInvalidate', coalescer.takePendingForDelivery(), null)

  check('pr.delayDefault', exportProgressDeliveryDelayNanoseconds(15), 66666667)
  check('pr.delayNonFinite', exportProgressDeliveryDelayNanoseconds(NaN), 66666667)
  check('pr.delayFloorOne', exportProgressDeliveryDelayNanoseconds(0), 1_000_000_000)
  check('pr.delaySixty', exportProgressDeliveryDelayNanoseconds(60), 16666667)

  const deliveries = []
  const relay = new ExportProgressRelay({
    maximumUpdatesPerSecond: 15,
    delivery: (value) => deliveries.push(value)
  })
  check('pr.relayDelay', relay.deliveryDelayMilliseconds, 66.666667, 1e-6)
  relay.submit(0.1)
  relay.submit(0.2)
  relay.submit(0.3)
  check('pr.relayPending', deliveries.length, 0)
  relay.flush()
  check('pr.relayOneDelivery', deliveries.length, 1)
  check('pr.relayLatestValue', deliveries[0], 0.3)
  relay.invalidate()
  relay.submit(0.9)
  relay.flush()
  check('pr.relayInvalidatedNoDelivery', deliveries.length, 1)

  // ================================================ ScreenTopology（Swift 313 行）
  const makeNode = (overrides = {}) =>
    makeScreenTopologyNode({
      id: 1,
      name: '内建',
      frame: { x: 0, y: 0, width: 1440, height: 900 },
      visibleFrame: { x: 0, y: 0, width: 1440, height: 875 },
      pixelWidth: 2880,
      pixelHeight: 1800,
      backingScale: 2,
      maximumFramesPerSecond: 120,
      ...overrides
    })
  const nodeA = makeNode()
  check('st.pixelWidth', nodeA.pixelSize.width, 2880)
  check('st.clampedPixel', makeNode({ pixelWidth: 0, pixelHeight: -5 }).pixelSize.width, 1)
  check('st.clampedScale', makeNode({ backingScale: 0.5 }).backingScale, 1)
  check('st.clampedFps', makeNode({ maximumFramesPerSecond: 0 }).maximumFramesPerSecond, 1)
  check('st.geometryFacts', screenTopologyGeometryFacts(nodeA), '0,0,1440,900|0,0,1440,875')
  check('st.modeFacts', screenTopologyModeFacts(nodeA), '2880x1800@2#120')
  // 名称变化不算几何变化，也不算模式变化
  check('st.nameNotIdentity', screenTopologyGeometryFacts(makeNode({ name: '改名' })), screenTopologyGeometryFacts(nodeA))

  const nodeB = makeNode({ id: 2, name: '外接' })
  const snapshotA = new ScreenTopologySnapshot(0, [nodeB, nodeA], 1)
  check('st.nodesSorted', snapshotA.nodes.map((n) => n.id).join(','), '1,2')
  check('st.nodeLookup', snapshotA.node(2).name, '外接')
  check('st.nodeMissing', snapshotA.node(9), null)
  check('st.mainResolved', ScreenTopologySnapshot.mainDisplayIDFor([nodeA, nodeB], 2), 2)
  check('st.mainMissing', ScreenTopologySnapshot.mainDisplayIDFor([nodeA], 9), null)
  // 同 id 重复 → 后者胜出
  const deduped = new ScreenTopologySnapshot(0, [nodeA, makeNode({ name: '新' })], 1)
  check('st.dedupeNewestWins', deduped.node(1).name, '新')
  check('st.assignGeneration', snapshotA.assigningGeneration(7).generation, 7)
  check('st.assignKeepsNodes', snapshotA.assigningGeneration(7).nodes.length, 2)
  check('st.equals', snapshotA.equals(snapshotA.assigningGeneration(0)), true)
  check('st.notEqualsGeneration', snapshotA.equals(snapshotA.assigningGeneration(3)), false)

  // Delta：新增 / 移除 / 几何 / 模式 / 主屏
  const snapshotB = new ScreenTopologySnapshot(1, [nodeA, makeNode({ id: 3, name: '第三块' })], 2)
  const deltaAdd = ScreenTopologyDelta.between(snapshotA, snapshotB)
  check('st.deltaAdded', [...deltaAdd.added].join(','), '3')
  check('st.deltaRemoved', [...deltaAdd.removed].join(','), '2')
  check('st.deltaNoGeometry', deltaAdd.geometryChanged.size, 0)
  check('st.deltaMainChanged', deltaAdd.mainChanged, true)
  check('st.deltaNotEmpty', deltaAdd.isEmpty, false)
  check('st.deltaGenerations', `${deltaAdd.previousGeneration}->${deltaAdd.generation}`, '0->1')

  const movedNode = makeNode({ frame: { x: 100, y: 0, width: 1440, height: 900 } })
  const deltaMove = ScreenTopologyDelta.between(
    snapshotA,
    new ScreenTopologySnapshot(2, [nodeA, movedNode], 1)
  )
  check('st.deltaGeometry', [...deltaMove.geometryChanged].join(','), '1')
  check('st.deltaModeUnchanged', deltaMove.modeChanged.size, 0)
  check('st.deltaMainSame', deltaMove.mainChanged, false)

  const scaledNode = makeNode({ pixelWidth: 3840, pixelHeight: 2160 })
  const deltaMode = ScreenTopologyDelta.between(
    snapshotA,
    new ScreenTopologySnapshot(3, [nodeA, scaledNode], 1)
  )
  check('st.deltaMode', [...deltaMode.modeChanged].join(','), '1')
  check('st.deltaGeometryUnchanged', deltaMode.geometryChanged.size, 0)

  const deltaSame = ScreenTopologyDelta.between(snapshotA, snapshotA.assigningGeneration(4))
  check('st.deltaEmpty', deltaSame.isEmpty, true)

  // 重配置状态
  const reconfig = new ScreenTopologyReconfigurationState()
  check('st.reconfigInitial', reconfig.generation, 0)
  check('st.reconfigAdvance', reconfig.advance(), 1)
  check('st.reconfigCurrentHit', reconfig.isCurrent(1), true)
  check('st.reconfigCurrentMiss', reconfig.isCurrent(0), false)
  reconfig.invalidate()
  check('st.reconfigInvalidated', reconfig.generation, 2)
  check('st.reconfigDefault', new ScreenTopologyReconfigurationState(5).isCurrent(5), true)

  // Monitor：一次通知合并成一次稳定刷新
  const monitorEvents = []
  const pendingRefreshes = []
  const monitor = new ScreenTopologyMonitor({
    snapshotProvider: () => new ScreenTopologySnapshot(999, [nodeA, nodeB], 1),
    scheduleStableRefresh: (operation) => {
      pendingRefreshes.push(operation)
    }
  })
  check('st.monitorInitialGeneration', monitor.snapshot.generation, 0)
  check('st.monitorNotRunning', monitor.isRunning, false)
  monitor.start()
  check('st.monitorRunning', monitor.isRunning, true)
  monitor.onChange = (snapshot, delta) => monitorEvents.push({ snapshot, delta })
  monitor.screenParametersDidChange()
  monitor.screenParametersDidChange()
  check('st.monitorCoalesced', pendingRefreshes.length, 1)
  pendingRefreshes.shift()()
  check('st.monitorPublished', monitor.snapshot.generation, 1)
  check('st.monitorEvents', monitorEvents.length, 1)
  check('st.monitorDeltaEmpty', monitorEvents[0].delta.isEmpty, true)
  // stop 会作废在途刷新
  monitor.screenParametersDidChange()
  const staleRefresh = pendingRefreshes.shift()
  monitor.stop()
  check('st.monitorStopped', monitor.isRunning, false)
  staleRefresh()
  check('st.monitorStaleIgnored', monitor.snapshot.generation, 1)
  check('st.monitorNoExtraEvent', monitorEvents.length, 1)

}

await runExportStatusBatch()

async function runZoomEnvelopeBatch() {
  const {
    ENVELOPE_HEIGHT, ENVELOPE_HOVER_RADIUS, ENVELOPE_DRAG_RADIUS, ENVELOPE_MAX_SCALE,
    ENVELOPE_MINIMUM_PEAK, ENVELOPE_MINIMUM_SPAN_LABEL_WIDTH, ENVELOPE_NODES,
    ENVELOPE_PLOT_INSETS, ENVELOPE_RULE_LEVELS, envelopeAxisSpans,
    envelopeCurveCacheKeyEquals, envelopeCurveDuration, envelopeCurvePoints,
    envelopeCurveSteps, envelopeEffectiveEnter, envelopeMagnificationAt,
    envelopeMagnificationAtY, envelopeMoveResult, envelopeNearestNode,
    envelopeNodePoint, envelopePlayheadPoint, envelopePlotRect, envelopeRuleLines,
    envelopeTimeAtX, envelopeTotal, envelopeVisibleNodes, envelopeX, envelopeY,
  } = m

  // ================================================ EditorZoomEnvelope（Swift 345 行）
  check('ze.height', ENVELOPE_HEIGHT, 156)
  check('ze.insetTop', ENVELOPE_PLOT_INSETS.top, 16)
  check('ze.insetLeading', ENVELOPE_PLOT_INSETS.leading, 12)
  check('ze.insetBottom', ENVELOPE_PLOT_INSETS.bottom, 26)
  check('ze.maxScale', ENVELOPE_MAX_SCALE, 6)
  check('ze.minimumPeak', ENVELOPE_MINIMUM_PEAK, 1.05)
  check('ze.hoverRadius', ENVELOPE_HOVER_RADIUS, 22)
  check('ze.dragRadius', ENVELOPE_DRAG_RADIUS, 26)
  check('ze.ruleCount', ENVELOPE_RULE_LEVELS.length, 5)
  check('ze.ruleLast', ENVELOPE_RULE_LEVELS[4], 6)
  check('ze.minSpan', ENVELOPE_MINIMUM_SPAN_LABEL_WIDTH, 30)

  const plot = envelopePlotRect({ width: 300, height: 156 })
  check('ze.plotX', plot.x, 12)
  check('ze.plotY', plot.y, 16)
  check('ze.plotWidth', plot.width, 276)
  check('ze.plotHeight', plot.height, 114)
  const tinyPlot = envelopePlotRect({ width: 4, height: 4 })
  check('ze.plotMinWidth', tinyPlot.width, 1)
  check('ze.plotMinHeight', tinyPlot.height, 1)

  const makeEnvelopeClip = (overrides = {}) => ({
    id: 'clip-1',
    startTime: 0,
    endTime: 2,
    scale: 2,
    focus: { x: 0.5, y: 0.5 },
    origin: 'manual',
    easing: '弹簧',
    customCurve: { x1: 0.3, y1: 0.8, x2: 0.3, y2: 1 },
    enterDuration: 0.5,
    exitDuration: 0.6,
    enterProgressOffset: 0,
    exitProgressOffset: 0,
    ...overrides
  })
  const envelopeClip = makeEnvelopeClip()
  check('ze.curveDuration', envelopeCurveDuration(envelopeClip), 2.6)
  check('ze.totalDefault', envelopeTotal(2.6, null), 2.6)
  check('ze.totalFrozen', envelopeTotal(2.6, 5), 5)
  check('ze.totalFloor', envelopeTotal(0, null), 0.001)
  check('ze.effectiveEnterOwn', envelopeEffectiveEnter(envelopeClip, false, 0.7), 0.5)
  // 进入为 0 且左侧有相邻片段 → 用工程默认过渡时长
  check('ze.effectiveEnterHandoff', envelopeEffectiveEnter(makeEnvelopeClip({ enterDuration: 0 }), true, 0.7), 0.7)
  // 但不能超过片段自身时长
  check(
    'ze.effectiveEnterClampedByDuration',
    envelopeEffectiveEnter(makeEnvelopeClip({ enterDuration: 0, endTime: 0.4 }), true, 0.7),
    0.4
  )
  check('ze.effectiveEnterZeroNoNeighbour', envelopeEffectiveEnter(makeEnvelopeClip({ enterDuration: 0 }), false, 0.7), 0)
  check('ze.visibleNodesAll', envelopeVisibleNodes(envelopeClip).length, 3)
  check('ze.visibleNodesMinimal', envelopeVisibleNodes(makeEnvelopeClip({ exitDuration: 0 })).length, 2)

  // 坐标映射
  check('ze.xStart', envelopeX(0, 2, plot), 12)
  check('ze.xMid', envelopeX(1, 2, plot), 150)
  check('ze.xEnd', envelopeX(3, 2, plot), 288)
  check('ze.xNegativeClamped', envelopeX(-1, 2, plot), 12)
  check('ze.yOne', envelopeY(1, plot), 130)
  check('ze.yMax', envelopeY(6, plot), 16)
  const lnRatio = Math.log(2) / Math.log(6)
  check('ze.yTwo', envelopeY(2, plot), 130 - lnRatio * 114, 1e-9)
  check('ze.timeAtX', envelopeTimeAtX(150, 2, plot), 1)
  check('ze.magAtBottom', envelopeMagnificationAtY(130, plot), 1, 1e-9)
  check('ze.magAtTop', envelopeMagnificationAtY(16, plot), 6, 1e-9)
  check('ze.magRoundTrip', envelopeMagnificationAtY(envelopeY(3, plot), plot), 3, 1e-9)
  // 0.9 下限：低于 1× 也允许画到轴下
  check('ze.yBelowOneClamped', envelopeY(0.5, plot), 130 - (Math.log(0.9) / Math.log(6)) * 114, 1e-9)

  // 节点位置：退出终点恒为 1×
  const constantSampler = () => 2
  const exitPoint = envelopeNodePoint('exitEnd', envelopeClip, 0.5, 2.6, plot, 2.6, constantSampler)
  check('ze.exitNodeX', exitPoint.x, 288)
  check('ze.exitNodeY', exitPoint.y, 130)
  const enterPoint = envelopeNodePoint('enterEnd', envelopeClip, 0.5, 2.6, plot, 2.6, constantSampler)
  check('ze.enterNodeX', enterPoint.x, 12 + (0.5 / 2.6) * 276, 1e-9)
  check('ze.enterNodeY', enterPoint.y, 130 - lnRatio * 114, 1e-9)
  const holdPoint = envelopeNodePoint('holdEnd', envelopeClip, 0.5, 2.6, plot, 2.6, constantSampler)
  check('ze.holdNodeX', holdPoint.x, 12 + (2 / 2.6) * 276, 1e-9)

  // 命中测试
  const candidates = [
    { node: 'enterEnd', point: enterPoint },
    { node: 'holdEnd', point: holdPoint },
    { node: 'exitEnd', point: exitPoint }
  ]
  check('ze.nearestExact', envelopeNearestNode(enterPoint, candidates, 22), 'enterEnd')
  check(
    'ze.nearestWithin',
    envelopeNearestNode({ x: enterPoint.x + 10, y: enterPoint.y }, candidates, 22),
    'enterEnd'
  )
  check(
    'ze.nearestOutside',
    envelopeNearestNode({ x: enterPoint.x + 40, y: enterPoint.y - 40 }, candidates, 22),
    null
  )
  // 两个都在半径内时取更近的
  const closeCandidates = [
    { node: 'enterEnd', point: { x: 100, y: 100 } },
    { node: 'holdEnd', point: { x: 105, y: 100 } }
  ]
  check('ze.nearestPicksClosest', envelopeNearestNode({ x: 104, y: 100 }, closeCandidates, 22), 'holdEnd')

  // 拖拽夹取
  const enterDrag = envelopeMoveResult('enterEnd', { x: envelopeX(1, 2.6, plot), y: envelopeY(3, plot) }, envelopeClip, 2.6, plot)
  check('ze.dragEnterValue', enterDrag.enter, 1)
  check('ze.dragEnterScale', enterDrag.scale, 3, 1e-9)
  const enterTooLong = envelopeMoveResult(
    'enterEnd',
    { x: envelopeX(2.5, 2.6, plot), y: envelopeY(2, plot) },
    envelopeClip,
    2.6,
    plot
  )
  check('ze.dragEnterClampedByDuration', enterTooLong.enter, 2) // min(duration, 3)
  const holdDrag = envelopeMoveResult('holdEnd', { x: 100, y: envelopeY(4, plot) }, envelopeClip, 2.6, plot)
  check('ze.dragHoldScale', holdDrag.scale, 4, 1e-9)
  check('ze.dragHoldNoEnter', holdDrag.enter, undefined)
  const exitDrag = envelopeMoveResult(
    'exitEnd',
    { x: envelopeX(2.5, 2.6, plot), y: envelopeY(1, plot) },
    envelopeClip,
    2.6,
    plot
  )
  check('ze.dragExitValue', exitDrag.exit, 0.5)
  const exitTooLong = envelopeMoveResult(
    'exitEnd',
    { x: envelopeX(2.6, 2.6, plot), y: envelopeY(1, plot) },
    makeEnvelopeClip({ endTime: 0.2, exitDuration: 0 }),
    2.6,
    plot
  )
  check('ze.dragExitClampedThree', exitTooLong.exit, 2.4)
  // 峰值上下限
  const highPeak = envelopeMoveResult('holdEnd', { x: 100, y: 0 }, envelopeClip, 2.6, plot)
  check('ze.dragPeakMax', highPeak.scale, 6)
  const lowPeak = envelopeMoveResult('holdEnd', { x: 100, y: 400 }, envelopeClip, 2.6, plot)
  check('ze.dragPeakMin', lowPeak.scale, 1.05)

  // 曲线采样
  check('ze.stepsWide', envelopeCurveSteps(276), 92)
  check('ze.stepsNarrow', envelopeCurveSteps(30), 24)
  const curvePoints = envelopeCurvePoints(envelopeClip, 2.6, 8, plot, 2.6, constantSampler)
  check('ze.curvePointCount', curvePoints.length, 9)
  check('ze.curveFlatY', curvePoints[0].y, 130 - lnRatio * 114, 1e-9)
  check('ze.curveStartX', curvePoints[0].x, 12)
  check('ze.curveEndX', curvePoints[8].x, 288)

  // 播放头
  const playheadInside = envelopePlayheadPoint(1, envelopeClip, 2.6, plot, 2.6, constantSampler)
  check('ze.playheadX', playheadInside.x, 12 + (1 / 2.6) * 276, 1e-9)
  check('ze.playheadBefore', envelopePlayheadPoint(-0.5, envelopeClip, 2.6, plot, 2.6, constantSampler), null)
  check('ze.playheadAfter', envelopePlayheadPoint(3, envelopeClip, 2.6, plot, 2.6, constantSampler), null)
  check('ze.playheadAtStart', envelopePlayheadPoint(0, envelopeClip, 2.6, plot, 2.6, constantSampler).x, 12)

  // 参考线
  const rules = envelopeRuleLines(plot)
  check('ze.rulesCount', rules.length, 5)
  check('ze.rulesOne', rules[0], 130)
  check('ze.rulesSix', rules[4], 16)

  // 阶段标签：跨度 > 30pt 才显示
  const spans = envelopeAxisSpans(envelopeClip, 0.5, 2.6, plot)
  check('ze.spanEnterVisible', spans[0].visible, true)
  check('ze.spanHoldMidpoint', spans[1].midpoint, (12 + (0.5 / 2.6) * 276 + 12 + (2 / 2.6) * 276) / 2, 1e-9)
  check('ze.spanLabels', spans.map((s) => s.label).join(','), '进入,保持,退出')
  const narrowSpans = envelopeAxisSpans(envelopeClip, 0.5, 2.6, envelopePlotRect({ width: 100, height: 156 }))
  check('ze.spanEnterHidden', narrowSpans[0].visible, false)

  // 缓存键
  const keyA = {
    trackID: 't1',
    animationID: 'a1',
    motionKey: 'm1',
    steps: 92,
    plot,
    total: 2.6
  }
  check('ze.cacheSame', envelopeCurveCacheKeyEquals(keyA, { ...keyA }), true)
  check('ze.cacheStepsDiffer', envelopeCurveCacheKeyEquals(keyA, { ...keyA, steps: 24 }), false)
  check('ze.cachePlotDiffer', envelopeCurveCacheKeyEquals(keyA, { ...keyA, plot: { ...plot, width: 200 } }), false)
  check('ze.cacheNull', envelopeCurveCacheKeyEquals(null, null), true)
  check('ze.cacheNullVsValue', envelopeCurveCacheKeyEquals(null, keyA), false)

}

await runZoomEnvelopeBatch()

async function runEditorInteractionSupportBatch() {
  const {
    EditorKnobDragState, KNOB_DEAD_ZONE_RADIUS, KNOB_FINE_MULTIPLIER, KNOB_START_ANGLE,
    KNOB_SWEEP_ANGLE, clampKnobFraction, knobAngle, knobNeedleAngle,
    editorMotionCurveDetail, editorMotionCurveOption, editorMotionCurveSymbol,
    editorMotionCurveTitle,
    CANVAS_SLEEP_FADE_DURATION, EditorCanvasSleepPresentation,
    PANEL_FADE_DURATION, RecorderPanelTransition, panelTransitionDuration,
    EditorPlaybackTimelineObserverHub, makeEditorPlaybackTimelineSnapshot,
    CAMERA_SYNC_DISMISSAL, CAMERA_SYNC_TRACK_AMPLITUDE, CAMERA_SYNC_TRACK_CENTER_Y,
    CAMERA_SYNC_MINIMUM_DISPLAY_RANGE, cameraSyncDisplayRange, cameraSyncOffsetLabel,
    cameraSyncY, presentedCameraSyncAnchor, removeCameraSyncAnchor,
    rectContains, rectIntersection, targetsTextInput, textInputRegionContains,
    INITIAL_FRAME_DEFAULT_ADVANCE_INTERVAL, InitialFrameMediaDataWaiter,
  } = m

  // ================================================ EditorKnobDrag（Swift 55 行）
  check('kn.sweep', KNOB_SWEEP_ANGLE, 270)
  check('kn.start', KNOB_START_ANGLE, -135)
  check('kn.deadZone', KNOB_DEAD_ZONE_RADIUS, 6)
  check('kn.fine', KNOB_FINE_MULTIPLIER, 0.2)
  check('kn.clampNaN', clampKnobFraction(NaN), 0)
  check('kn.clampLow', clampKnobFraction(-1), 0)
  check('kn.clampHigh', clampKnobFraction(2), 1)
  check('kn.needleStart', knobNeedleAngle(0), -135)
  check('kn.needleMid', knobNeedleAngle(0.5), 0)
  check('kn.needleEnd', knobNeedleAngle(1), 135)
  const knobCenter = { x: 0, y: 0 }
  check('kn.angleUp', knobAngle({ x: 0, y: -10 }, knobCenter), 0)
  check('kn.angleRight', knobAngle({ x: 10, y: 0 }, knobCenter), 90)
  check('kn.angleDown', knobAngle({ x: 0, y: 10 }, knobCenter), 180)
  check('kn.angleLeft', knobAngle({ x: -10, y: 0 }, knobCenter), -90)
  check('kn.angleDeadZone', knobAngle({ x: 2, y: 2 }, knobCenter), null)
  check('kn.angleNaN', knobAngle({ x: NaN, y: 0 }, knobCenter), null)
  // 顺时针拖动：每 90° 走 90/270 = 1/3
  const knob = new EditorKnobDragState(0, { x: 0, y: -10 }, knobCenter)
  check('kn.initialFraction', knob.fraction, 0)
  check('kn.rotateQuarter', knob.update({ x: 10, y: 0 }, false), 1 / 3, 1e-9)
  check('kn.rotateHalf', knob.update({ x: 0, y: 10 }, false), 2 / 3, 1e-9)
  // 精细模式慢 5 倍
  const fineKnob = new EditorKnobDragState(0, { x: 0, y: -10 }, knobCenter)
  check('kn.fineQuarter', fineKnob.update({ x: 10, y: 0 }, true), (1 / 3) * 0.2, 1e-9)
  // 跨底缝：+179° → -179° 只走 +2°，不会被解释成 -358°
  const seamKnob = new EditorKnobDragState(0.5, { x: 0.1745, y: 9.998 }, knobCenter)
  const seamStart = knobAngle({ x: 0.1745, y: 9.998 }, knobCenter)
  check('kn.seamStartAngle', Math.round(seamStart), 179)
  const seamResult = seamKnob.update({ x: -0.1745, y: 9.998 }, false)
  check('kn.seamShortestPath', seamResult, 0.5 + 2 / 270, 1e-6)
  // 经过圆心：锚点清空，不跳半圈
  const centerKnob = new EditorKnobDragState(0.5, { x: 0, y: -10 }, knobCenter)
  check('kn.centerKeepsValue', centerKnob.update({ x: 1, y: 1 }, false), 0.5)
  check('kn.afterCenterNoJump', centerKnob.update({ x: 0, y: 10 }, false), 0.5)
  // 离开死区后的第一步只重新锚定（上一条），之后才恢复正常步进
  check('kn.afterCenterReanchored', centerKnob.update({ x: 10, y: 0 }, false), 0.5 - 90 / 270, 1e-9)
  // 夹取到 [0,1]
  const fullKnob = new EditorKnobDragState(0.95, { x: 0, y: -10 }, knobCenter)
  check('kn.clampedAtOne', fullKnob.update({ x: 10, y: 0 }, false), 1)
  // 滚轮
  check(
    'kn.wheelNormal',
    EditorKnobDragState.wheelDelta({ vertical: 10, horizontal: 0, precise: false, inverted: false, fine: false }),
    0.08
  )
  check(
    'kn.wheelPrecise',
    EditorKnobDragState.wheelDelta({ vertical: 60, horizontal: 0, precise: true, inverted: false, fine: false }),
    0.08
  )
  check(
    'kn.wheelInverted',
    EditorKnobDragState.wheelDelta({ vertical: 10, horizontal: 0, precise: false, inverted: true, fine: false }),
    -0.08
  )
  check(
    'kn.wheelFine',
    EditorKnobDragState.wheelDelta({ vertical: 5, horizontal: 0, precise: false, inverted: false, fine: true }),
    0.08 * 0.2 // 0.1 先夹到 0.08，再乘精细倍率
  )
  check(
    'kn.wheelHorizontalDominant',
    EditorKnobDragState.wheelDelta({ vertical: 1, horizontal: 5, precise: false, inverted: false, fine: false }),
    null
  )
  check(
    'kn.wheelTooSmall',
    EditorKnobDragState.wheelDelta({ vertical: 0.00005, horizontal: 0, precise: false, inverted: false, fine: false }),
    null
  )
  check(
    'kn.wheelNaN',
    EditorKnobDragState.wheelDelta({ vertical: NaN, horizontal: 0, precise: false, inverted: false, fine: false }),
    null
  )

  // ================================================ EditorMotionCurveStyle（Swift 27 行）
  check('mc.smoothTitle', editorMotionCurveTitle('smooth'), '顺滑')
  check('mc.swiftTitle', editorMotionCurveTitle('swift'), '利落')
  check('mc.gentleTitle', editorMotionCurveTitle('gentle'), '柔和')
  check('mc.smoothSymbol', editorMotionCurveSymbol('smooth'), 'waveform.path')
  check('mc.swiftSymbol', editorMotionCurveSymbol('swift'), 'bolt.fill')
  check('mc.gentleSymbol', editorMotionCurveSymbol('gentle'), 'wind')
  check('mc.smoothDetail', editorMotionCurveDetail('smooth'), '均衡加减速，适合大多数元素。')
  check('mc.swiftDetail', editorMotionCurveDetail('swift'), '快速进入并干净收尾，节奏更明确。')
  check('mc.gentleDetail', editorMotionCurveDetail('gentle'), '起落更慢，适合较大的画面和样机。')
  check('mc.option', editorMotionCurveOption('swift').title, '利落')

  // ================================================ EditorCanvasSleepPresentation（Swift 46 行）
  check('cs.fadeDuration', CANVAS_SLEEP_FADE_DURATION, 0.26)
  const fadeCalls = []
  const fakeAnimator = {
    animate: (from, to, duration, completion) => {
      fadeCalls.push({ from, to, duration, completion })
      return () => {}
    }
  }
  const sleep = new EditorCanvasSleepPresentation(fakeAnimator)
  check('cs.initialOpacity', sleep.opacity, 0)
  let sleepCompletions = 0
  sleep.setCovered(true, false, () => {
    sleepCompletions++
  })
  check('cs.coverTarget', sleep.opacity, 1)
  check('cs.coverDuration', fadeCalls[0].duration, 0.26)
  check('cs.coverAnimating', sleep.animating, true)
  check('cs.coverPendingCompletion', sleepCompletions, 0)
  fadeCalls[0].completion()
  check('cs.coverCompletionRan', sleepCompletions, 1)
  check('cs.coverStopped', sleep.animating, false)
  // reduce motion → 时长为 0
  const sleepReduced = new EditorCanvasSleepPresentation(fakeAnimator)
  sleepReduced.setCovered(true, true, () => {})
  check('cs.reducedMotionDuration', fadeCalls[fadeCalls.length - 1].duration, 0)
  // 同目标重复请求：不重启动画，但会替换 completion；未在动画中则立即完成
  const sleepIdle = new EditorCanvasSleepPresentation(fakeAnimator)
  let idleCompletions = 0
  sleepIdle.setCovered(false, false, () => {
    idleCompletions++
  })
  check('cs.sameTargetImmediate', idleCompletions, 1)
  const sleepBusy = new EditorCanvasSleepPresentation(fakeAnimator)
  let busyFirst = 0
  let busySecond = 0
  const beforeCount = fadeCalls.length
  sleepBusy.setCovered(true, false, () => {
    busyFirst++
  })
  const busyFade = fadeCalls[fadeCalls.length - 1]
  sleepBusy.setCovered(true, false, () => {
    busySecond++
  })
  check('cs.sameTargetNoRestart', fadeCalls.length - beforeCount, 1)
  busyFade.completion()
  check('cs.sameTargetFirstReplaced', busyFirst, 0)
  check('cs.sameTargetSecondRuns', busySecond, 1)
  // invalidate 作废在途 completion
  const sleepInvalidated = new EditorCanvasSleepPresentation(fakeAnimator)
  sleepInvalidated.setCovered(true, false, () => {
    sleepCompletions++
  })
  const invalidatedFade = fadeCalls[fadeCalls.length - 1]
  const completionsBefore = sleepCompletions
  sleepInvalidated.invalidate()
  invalidatedFade.completion()
  check('cs.invalidateDropsCompletion', sleepCompletions, completionsBefore)
  check('cs.invalidateStops', sleepInvalidated.animating, false)

  // ================================================ RecorderPanelTransition（Swift 57 行）
  check('pt.fadeDuration', PANEL_FADE_DURATION, 0.18)
  check('pt.fadeReduced', panelTransitionDuration(true, true), 0.1)
  check('pt.fadeNormal', panelTransitionDuration(true, false), 0.18)
  check('pt.fadeDisabled', panelTransitionDuration(false, false), 0)
  const makePanelWindow = () => {
    const state = { visible: false, alpha: 1, pointer: true, orderOutCount: 0 }
    return {
      state,
      get isVisible() {
        return state.visible
      },
      setAlpha(value) {
        state.alpha = value
      },
      orderFront() {
        state.visible = true
      },
      orderOut() {
        state.visible = false
        state.orderOutCount++
      },
      setPointerInteractionEnabled(enabled) {
        state.pointer = enabled
      }
    }
  }
  const panelAnimations = []
  const panelTransition = new RecorderPanelTransition({
    animate: (target, duration, completion) => {
      panelAnimations.push({ target, duration, completion })
    }
  })
  const panelWindow = makePanelWindow()
  panelTransition.show(panelWindow, true)
  check('pt.showVisible', panelWindow.state.visible, true)
  check('pt.showPointer', panelWindow.state.pointer, true)
  check('pt.showAlphaZeroFirst', panelWindow.state.alpha, 0)
  check('pt.showAnimationTarget', panelAnimations[0].target, 1)
  check('pt.showRevision', panelTransition.currentRevision, 1)
  // 已可见再 show → 空操作
  const animCountBefore = panelAnimations.length
  panelTransition.show(panelWindow, true)
  check('pt.showIdempotent', panelAnimations.length, animCountBefore)
  // hide 动画：完成前不送走窗口
  panelTransition.hide(panelWindow, true)
  check('pt.hidePointerOff', panelWindow.state.pointer, false)
  check('pt.hideStillVisible', panelWindow.state.visible, true)
  panelAnimations[panelAnimations.length - 1].completion()
  check('pt.hideOrderedOut', panelWindow.state.visible, false)
  check('pt.hideAlphaReset', panelWindow.state.alpha, 1)
  // 淡出被 show 抢走：过期回调不送窗口
  panelTransition.show(panelWindow, false)
  const staleFadeIndex = panelAnimations.length
  panelTransition.hide(panelWindow, true)
  const retiring = panelAnimations[panelAnimations.length - 1]
  panelTransition.show(panelWindow, false)
  const visibleAfterReshow = panelWindow.state.visible
  retiring.completion()
  check('pt.staleFadeIgnored', panelWindow.state.visible, visibleAfterReshow)
  check('pt.staleFadeWasCancelled', staleFadeIndex > 0, true)
  // 非动画 hide 直接送走
  const quickWindow = makePanelWindow()
  const quickTransition = new RecorderPanelTransition({ animate: () => {} })
  quickTransition.show(quickWindow, false)
  quickTransition.hide(quickWindow, false)
  check('pt.immediateHide', quickWindow.state.visible, false)
  check('pt.immediateAlpha', quickWindow.state.alpha, 1)
  // 已隐藏且非动画 → 仍然走一遍（guard 只在 animated 时生效）
  check('pt.hideGuardOnlyWhenAnimated', quickWindow.state.orderOutCount >= 1, true)

  // ================================================ EditorPlaybackTimelineObserver（Swift 63 行）
  const snapshotDefault = makeEditorPlaybackTimelineSnapshot({ outputTime: 0, duration: 10, isPlaying: false })
  check('ob.defaultReveal', snapshotDefault.allowsViewportReveal, true)
  const batchLog = []
  const hub = new EditorPlaybackTimelineObserverHub({
    begin: () => batchLog.push('begin'),
    end: () => batchLog.push('end')
  })
  const received = []
  const observerA = {
    editorPlaybackTimelineDidUpdate: (snapshot) => received.push(`A:${snapshot.outputTime}`)
  }
  const observerB = {
    editorPlaybackTimelineDidUpdate: (snapshot) => received.push(`B:${snapshot.outputTime}`)
  }
  hub.add(observerA, snapshotDefault)
  hub.add(observerB, snapshotDefault)
  check('ob.addImmediatePush', received.length, 2)
  check('ob.count', hub.observerCount, 2)
  received.length = 0
  hub.publish(makeEditorPlaybackTimelineSnapshot({ outputTime: 1, duration: 10, isPlaying: true }))
  check('ob.publishBoth', received.join(','), 'A:1,B:1')
  check('ob.singleTransaction', batchLog.join(','), 'begin,end')
  // 重复 add 不重复注册
  hub.add(observerA, snapshotDefault)
  check('ob.addDedupes', hub.observerCount, 2)
  // 移除
  hub.remove(observerB)
  check('ob.removed', hub.observerCount, 1)
  // 过期（弱引用被回收）自动清理
  const hubWithRefs = new EditorPlaybackTimelineObserverHub({ begin: () => {}, end: () => {} })
  let observerAlive = true
  hubWithRefs.add(observerA, snapshotDefault, () => ({
    deref: () => (observerAlive ? observerA : null)
  }))
  observerAlive = false
  const beforeCleanup = received.length
  hubWithRefs.publish(snapshotDefault)
  check('ob.expiredSkipped', received.length, beforeCleanup)
  check('ob.expiredPruned', hubWithRefs.observerCount, 0)

  // ================================================ EditorTimelineCameraSync（Swift 58 行）
  check('csx.centerY', CAMERA_SYNC_TRACK_CENTER_Y, 41)
  check('csx.amplitude', CAMERA_SYNC_TRACK_AMPLITUDE, 14)
  check('csx.zeroOffset', cameraSyncY(0, 2), 41)
  check('csx.fullPositive', cameraSyncY(2, 2), 27)
  check('csx.fullNegative', cameraSyncY(-2, 2), 55)
  check('csx.clampedPositive', cameraSyncY(9, 2), 27)
  check('csx.halfOffset', cameraSyncY(1, 2), 34)
  check('csx.zeroRangeFloor', cameraSyncY(0, 0), 41)
  check('csx.labelPositive', cameraSyncOffsetLabel(0.012), '+12 ms')
  check('csx.labelNegative', cameraSyncOffsetLabel(-0.012), '-12 ms')
  check('csx.labelZero', cameraSyncOffsetLabel(0), '+0 ms')
  check('csx.labelHalfMs', cameraSyncOffsetLabel(0.0005), '+1 ms')
  const anchors = [
    { id: 'a1', sourceTime: 1, offset: 0.01 },
    { id: 'a2', sourceTime: 2, offset: -0.02 }
  ]
  check('csx.presentedCommitted', presentedCameraSyncAnchor('a1', anchors, null).offset, 0.01)
  check(
    'csx.presentedDraft',
    presentedCameraSyncAnchor('a1', anchors, { originalID: 'a1', draft: { id: 'a1', sourceTime: 1, offset: 0.05 } }).offset,
    0.05
  )
  check('csx.presentedMissing', presentedCameraSyncAnchor('a9', anchors, null), null)
  const removal = removeCameraSyncAnchor('a1', anchors, 'a1', (sourceTime) => sourceTime + 100)
  check('csx.removalRemaining', removal.anchors.length, 1)
  check('csx.removalClearsSelection', removal.clearsSelection, true)
  check('csx.removalAudition', removal.auditionOutputTime, 101)
  const removalUnselected = removeCameraSyncAnchor('a2', anchors, 'a1', () => null)
  check('csx.removalKeepsSelection', removalUnselected.clearsSelection, false)
  check('csx.removalNoAudition', removalUnselected.auditionOutputTime, null)
  check('csx.dismissalCancelsAudition', CAMERA_SYNC_DISMISSAL.cancelAudition, true)

  // ================================================ EditorTextInputHitTesting（Swift 60 行）
  check('tx.rectContains', rectContains({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5 }), true)
  check('tx.rectOutside', rectContains({ x: 0, y: 0, width: 10, height: 10 }, { x: 11, y: 5 }), false)
  check('tx.intersection', rectIntersection({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }).width, 5)
  check('tx.intersectionNone', rectIntersection({ x: 0, y: 0, width: 1, height: 1 }, { x: 5, y: 5, width: 1, height: 1 }), null)
  // 区域命中：窗口必须一致；命中区取 bounds ∩ visibleRect
  const region = { bounds: { x: 0, y: 0, width: 100, height: 20 }, visibleRect: { x: 0, y: 0, width: 50, height: 20 } }
  check('tx.regionInside', textInputRegionContains(region, { windowID: 1, locationInWindow: { x: 10, y: 10 } }, 1), true)
  check('tx.regionOutsideVisible', textInputRegionContains(region, { windowID: 1, locationInWindow: { x: 80, y: 10 } }, 1), false)
  check('tx.regionOtherWindow', textInputRegionContains(region, { windowID: 2, locationInWindow: { x: 10, y: 10 } }, 1), false)
  check('tx.regionNoWindow', textInputRegionContains(region, { windowID: 1, locationInWindow: { x: 10, y: 10 } }, null), false)
  // 命中链
  const plainView = { isEditableTextField: false, isEditableTextView: false, parent: null }
  const editableField = { isEditableTextField: true, isEditableTextView: false, parent: plainView }
  check('tx.fieldEditorWins', targetsTextInput({ pointInWindow: { x: 5, y: 5 }, fieldEditorBounds: { x: 0, y: 0, width: 10, height: 10 }, hitCandidate: null }), true)
  check('tx.chainTextField', targetsTextInput({ pointInWindow: { x: 50, y: 50 }, fieldEditorBounds: null, hitCandidate: editableField }), true)
  check('tx.chainPlain', targetsTextInput({ pointInWindow: { x: 50, y: 50 }, fieldEditorBounds: null, hitCandidate: plainView }), false)
  check('tx.chainMissing', targetsTextInput({ pointInWindow: { x: 50, y: 50 }, fieldEditorBounds: null, hitCandidate: null }), false)
  check(
    'tx.chainTextView',
    targetsTextInput({
      pointInWindow: { x: 1, y: 1 },
      fieldEditorBounds: null,
      hitCandidate: { isEditableTextField: false, isEditableTextView: true, parent: null }
    }),
    true
  )

  // ================================================ EditorPlaybackInitialFrameWaiter（Swift 72 行）
  check('fw.defaultAdvance', INITIAL_FRAME_DEFAULT_ADVANCE_INTERVAL, 0.005)
  const makeOutputPort = () => {
    const state = { delegate: null, requested: null, delegateClears: 0 }
    return {
      state,
      setDelegate(callback) {
        state.delegate = callback
        if (callback == null) state.delegateClears++
      },
      requestNotificationOfMediaDataChange(interval) {
        state.requested = interval
      }
    }
  }
  const pendingTimeouts = []
  const outputA = makeOutputPort()
  const waiterA = new InitialFrameMediaDataWaiter({
    output: outputA,
    scheduleTimeout: (seconds, callback) => {
      pendingTimeouts.push({ seconds, callback })
      return () => {
        pendingTimeouts.pop()
      }
    }
  })
  const waitA = waiterA.wait(1.5, 0.01)
  check('fw.requestedInterval', outputA.state.requested, 0.01)
  check('fw.delegateInstalled', typeof outputA.state.delegate, 'function')
  check('fw.timeoutScheduled', pendingTimeouts[pendingTimeouts.length - 1].seconds, 1.5)
  outputA.state.delegate()
  check('fw.resolvedTrue', await waitA, true)
  check('fw.delegateCleared', outputA.state.delegateClears, 1)
  check('fw.cachedValue', waiterA.value, true)
  // 已解析后再 wait：直接返回缓存值，不再请求
  outputA.state.requested = null
  check('fw.cachedWait', await waiterA.wait(1), true)
  check('fw.noSecondRequest', outputA.state.requested, null)
  // 超时 → false
  const outputB = makeOutputPort()
  const timeoutsB = []
  const waiterB = new InitialFrameMediaDataWaiter({
    output: outputB,
    scheduleTimeout: (seconds, callback) => {
      timeoutsB.push(callback)
      return () => {}
    }
  })
  const waitB = waiterB.wait(0.1)
  timeoutsB[0]()
  check('fw.timeoutFalse', await waitB, false)
  check('fw.timeoutClearsDelegate', outputB.state.delegateClears, 1)
  // 取消 → false
  const outputC = makeOutputPort()
  const cancellers = []
  const waiterC = new InitialFrameMediaDataWaiter({
    output: outputC,
    scheduleTimeout: () => () => {},
    registerCancellation: (cancel) => cancellers.push(cancel)
  })
  const waitC = waiterC.wait(1)
  cancellers[0]()
  check('fw.cancelledFalse', await waitC, false)
  check('fw.cancelClearsDelegate', outputC.state.delegateClears, 1)

}

await runEditorInteractionSupportBatch()


async function runEditorExportRequestBatch() {
  // ============================================ EditorExportRequest（Swift 431 行）
  const {
    EXPORT_OUTPUT_KINDS, exportOutputFileExtension, exportAssetRoleDisplayName,
    editorMediaFileVersion, editorMediaFileVersionEquals,
    editorExportScopeOutputRange, editorExportScopeSelectedSegmentCount,
    editorExportRequestErrorMessage, EditorExportRequestError,
    isFileURLPath, validateExistingLocalFile, validateCurrentVersion,
    makeExportAssetFromPath, validateCurrentAssetVersions, exportAssetInputURLs,
    exportFileNameComponent, exportOutputPath, exportTimestampText, defaultExportOutputPath,
    buildEditorExportRequest,
  } = m

  function kindOf(fn) {
    try {
      fn()
      return 'no-throw'
    } catch (error) {
      return error instanceof EditorExportRequestError ? error.kind : `other:${error}`
    }
  }
  function messageOf(fn) {
    try {
      fn()
      return 'no-throw'
    } catch (error) {
      return error.message
    }
  }

  check('ex.kinds', EXPORT_OUTPUT_KINDS.join(','), 'video,audio')
  check('ex.extVideo', exportOutputFileExtension('video'), 'mp4')
  check('ex.extAudio', exportOutputFileExtension('audio'), 'm4a')

  check('ex.roleScreen', exportAssetRoleDisplayName('screenRecording'), '主录屏')
  check('ex.roleCamera', exportAssetRoleDisplayName('cameraRecording'), '摄像头')
  check('ex.roleMic', exportAssetRoleDisplayName('microphoneRecording'), '麦克风')
  check('ex.roleWallpaper', exportAssetRoleDisplayName('wallpaper'), '背景素材')
  check('ex.roleSticker', exportAssetRoleDisplayName('sticker'), '贴图')

  // --- 文件代次
  const versionA = editorMediaFileVersion('/in/a.mp4', {
    systemNumber: 16777220n,
    systemFileNumber: 99n,
    size: 1024n,
    modificationDate: 1700000000000,
  })
  check('ex.versionPath', versionA.standardizedPath, '/in/a.mp4')
  check('ex.versionSize', versionA.fileSize === 1024n, true)
  check('ex.versionEquals', editorMediaFileVersionEquals(versionA, { ...versionA }), true)
  check(
    'ex.versionSizeDiffers',
    editorMediaFileVersionEquals(versionA, { ...versionA, fileSize: 2048n }),
    false
  )
  check(
    'ex.versionDateDiffers',
    editorMediaFileVersionEquals(versionA, { ...versionA, modificationDate: 1700000000001 }),
    false
  )
  check(
    'ex.versionMissingAttrs',
    editorMediaFileVersion('/in/b.mp4', null).fileSystemNumber === null,
    true
  )

  // --- 导出范围
  const scopeRange = { start: 1.5, end: 4.5 }
  check('ex.scopeFullRange', editorExportScopeOutputRange({ kind: 'fullProject' }) === null, true)
  check('ex.scopeFullCount', editorExportScopeSelectedSegmentCount({ kind: 'fullProject' }), 0)
  check(
    'ex.scopeRangeStart',
    editorExportScopeOutputRange({ kind: 'timelineRange', range: scopeRange, selectedSegmentCount: 3 }).start,
    1.5
  )
  check(
    'ex.scopeRangeCount',
    editorExportScopeSelectedSegmentCount({ kind: 'timelineRange', range: scopeRange, selectedSegmentCount: 3 }),
    3
  )

  // --- 错误文案（逐字）
  check(
    'ex.msgSession',
    editorExportRequestErrorMessage('editorSessionMismatch'),
    '导出素材不属于当前编辑会话，请等待预览重新准备。'
  )
  check(
    'ex.msgGeneration',
    editorExportRequestErrorMessage('mediaGenerationMismatch'),
    '导出素材已经被新的编辑代次取代，请重新导出。'
  )
  check(
    'ex.msgSequence',
    editorExportRequestErrorMessage('sourceSequenceMismatch'),
    '剪辑时间线已变化，请等待预览更新后重试。'
  )
  check(
    'ex.msgManifest',
    editorExportRequestErrorMessage('mediaManifestMismatch'),
    '项目素材清单已变化，请等待预览更新后重试。'
  )
  check(
    'ex.msgMissingRef',
    editorExportRequestErrorMessage('missingAssetReference', { role: 'cameraRecording' }),
    '项目需要摄像头素材，但当前编辑会话没有对应文件。'
  )
  check(
    'ex.msgMissingFile',
    editorExportRequestErrorMessage('missingAssetFile', { role: 'screenRecording', path: '/x.mp4' }),
    '主录屏素材不存在：/x.mp4。'
  )
  check(
    'ex.msgNonFile',
    // 上游 displayName(wallpaper) = "背景素材"，模板是 "\(displayName)素材不是…"，
    // 因此文案里出现「背景素材素材」是原样照搬，不做改写。
    editorExportRequestErrorMessage('nonFileAsset', { role: 'wallpaper', value: '/dir' }),
    '背景素材素材不是可用的本地文件：/dir。'
  )
  check(
    'ex.msgChanged',
    editorExportRequestErrorMessage('assetVersionChanged', { role: 'sticker', path: '/s.png' }),
    '贴图素材在导出前已变化：/s.png。请重新打开或刷新项目。'
  )
  check(
    'ex.msgInvalidURL',
    editorExportRequestErrorMessage('invalidOutputURL', { value: 'https://x/y.mp4' }),
    '导出位置不是本地文件路径：https://x/y.mp4。'
  )
  check(
    'ex.msgCollides',
    editorExportRequestErrorMessage('outputCollidesWithInput', { path: '/in.mp4' }),
    '导出位置不能覆盖项目素材：/in.mp4。'
  )
  check(
    'ex.msgRange',
    editorExportRequestErrorMessage('invalidOutputRange'),
    '所选片段已经变化，无法确定有效的导出范围。请重新选择片段。'
  )

  // --- 本地文件判定
  check('ex.isLocal', isFileURLPath('/in/a.mp4'), true)
  check('ex.isLocalWin', isFileURLPath('C:\\clips\\a.mp4'), true)
  check('ex.isRemote', isFileURLPath('https://x/a.mp4'), false)
  check('ex.isFileScheme', isFileURLPath('file:///in/a.mp4'), false)

  const fakeFileSystem = (files) => ({
    fileExists: (path) => Object.prototype.hasOwnProperty.call(files, path),
    isDirectory: (path) => files[path] === 'dir',
    attributes: (path) =>
      files[path] === 'dir' || !Object.prototype.hasOwnProperty.call(files, path)
        ? null
        : { systemNumber: 1n, systemFileNumber: 2n, size: BigInt(files[path]), modificationDate: 1000 },
  })
  const filesBase = { '/in/screen.mp4': 100, '/in/cam.mov': 200, '/in/mic.m4a': 300, '/in/sticker.png': 400 }
  const fsA = fakeFileSystem(filesBase)

  check('ex.validLocal', kindOf(() => validateExistingLocalFile('/in/screen.mp4', 'screenRecording', fsA)), 'no-throw')
  check('ex.validRemote', kindOf(() => validateExistingLocalFile('https://x/a.mp4', 'sticker', fsA)), 'nonFileAsset')
  check('ex.validMissing', kindOf(() => validateExistingLocalFile('/in/none.mp4', 'sticker', fsA)), 'missingAssetFile')
  const fsDir = fakeFileSystem({ ...filesBase, '/in/somedir': 'dir' })
  check('ex.validDirectory', kindOf(() => validateExistingLocalFile('/in/somedir', 'wallpaper', fsDir)), 'nonFileAsset')

  // --- 素材冻结与代次比对
  const screenAsset = makeExportAssetFromPath('/in/screen.mp4', 'screenRecording', fsA)
  check('ex.assetSize', screenAsset.version.fileSize === 100n, true)
  check('ex.assetStable', kindOf(() => validateCurrentVersion(screenAsset, 'screenRecording', fsA)), 'no-throw')
  const fsReplaced = fakeFileSystem({ ...filesBase, '/in/screen.mp4': 999 })
  check(
    'ex.assetReplaced',
    kindOf(() => validateCurrentVersion(screenAsset, 'screenRecording', fsReplaced)),
    'assetVersionChanged'
  )
  const fsGone = fakeFileSystem({ '/in/cam.mov': 200 })
  check(
    'ex.assetGone',
    kindOf(() => validateCurrentVersion(screenAsset, 'screenRecording', fsGone)),
    'missingAssetFile'
  )

  const stickerAsset = makeExportAssetFromPath('/in/sticker.png', 'sticker', fsA)
  const micAsset = makeExportAssetFromPath('/in/mic.m4a', 'microphoneRecording', fsA)
  const assetUnion = {
    source: screenAsset,
    camera: null,
    microphone: micAsset,
    wallpaper: null,
    stickers: { 'stickers/a.png': stickerAsset },
  }
  check('ex.assetUnionURLs', exportAssetInputURLs(assetUnion).length, 3)
  check('ex.assetUnionFirst', exportAssetInputURLs(assetUnion)[0], '/in/screen.mp4')
  check('ex.assetUnionAllValid', kindOf(() => validateCurrentAssetVersions(assetUnion, fsA)), 'no-throw')
  check(
    'ex.assetUnionBadSticker',
    kindOf(() =>
      validateCurrentAssetVersions(assetUnion, fakeFileSystem({ '/in/screen.mp4': 100, '/in/mic.m4a': 300 }))
    ),
    'missingAssetFile'
  )

  // --- 文件名净化
  check('ex.nameBlank', exportFileNameComponent('   '), null)
  check('ex.namePlain', exportFileNameComponent('  我的录像  '), '我的录像')
  check('ex.nameSlash', exportFileNameComponent('a/b:c'), 'a-b-c')
  check('ex.nameNewline', exportFileNameComponent('第一行\n第二行'), '第一行-第二行')
  check('ex.nameLeadingSeparator', exportFileNameComponent('/开头'), '开头')
  check('ex.nameControl', exportFileNameComponent('a\u0000b'), 'a-b')
  check('ex.nameCollapse', exportFileNameComponent('a / b'), 'a-b')

  // --- 输出路径
  const noFiles = () => false
  check(
    'ex.outPathPlain',
    exportOutputPath({ folder: '/out', baseName: '成片', outputKind: 'video', fileExists: noFiles }),
    '/out/成片.mp4'
  )
  check(
    'ex.outPathAudio',
    exportOutputPath({ folder: '/out', baseName: '音频', outputKind: 'audio', fileExists: noFiles }),
    '/out/音频.m4a'
  )
  const taken = new Set(['/out/成片.mp4', '/out/成片-2.mp4'])
  check(
    'ex.outPathSuffix',
    exportOutputPath({
      folder: '/out/',
      baseName: '成片',
      outputKind: 'video',
      fileExists: (path) => taken.has(path),
    }),
    '/out/成片-3.mp4'
  )
  check(
    'ex.outPathBlankName',
    kindOf(() =>
      exportOutputPath({ folder: '/out', baseName: ' : ', outputKind: 'video', fileExists: noFiles })
    ),
    'invalidOutputURL'
  )

  // --- 时间戳与默认名
  const stamp = exportTimestampText(new Date(2024, 0, 2, 3, 4, 5).getTime())
  check('ex.timestamp', stamp, '2024-01-02-03-04-05')
  check(
    'ex.defaultVideoNamed',
    defaultExportOutputPath({
      folder: '/out',
      projectName: '项目一',
      frameRate: 30,
      outputKind: 'video',
      timestampMilliseconds: 0,
      fileExists: noFiles,
    }),
    '/out/项目一-30fps.mp4'
  )
  check(
    'ex.defaultVideoUnnamed',
    defaultExportOutputPath({
      folder: '/out',
      projectName: '   ',
      frameRate: 60,
      outputKind: 'video',
      timestampMilliseconds: new Date(2024, 0, 2, 3, 4, 5).getTime(),
      fileExists: noFiles,
    }),
    '/out/成片-2024-01-02-03-04-05-60fps.mp4'
  )
  check(
    'ex.defaultAudioNamed',
    defaultExportOutputPath({
      folder: '/out',
      projectName: '项目一',
      frameRate: 30,
      outputKind: 'audio',
      timestampMilliseconds: 0,
      fileExists: noFiles,
    }),
    '/out/项目一-音频.m4a'
  )
  check(
    'ex.defaultAudioUnnamed',
    defaultExportOutputPath({
      folder: '/out',
      projectName: null,
      frameRate: 30,
      outputKind: 'audio',
      timestampMilliseconds: new Date(2024, 0, 2, 3, 4, 5).getTime(),
      fileExists: noFiles,
    }),
    '/out/音频-2024-01-02-03-04-05.m4a'
  )

  // --- 构建器：正常路径
  const requiredNone = {
    cameraVideo: false,
    microphoneAudio: false,
    backgroundImage: false,
    backgroundVideo: false,
  }
  const preparedBase = {
    editorSessionID: 'session-1',
    generation: 7,
    sourceSequenceKey: 'seq-1',
    sourceAsset: screenAsset,
    cameraAsset: null,
    microphoneAsset: null,
    sourceVideoTimeRange: { start: 0, end: 10 },
  }
  const buildInput = (overrides = {}) => ({
    editorSessionID: 'session-1',
    mediaGeneration: 7,
    project: { timeline: { stickerClips: [] } },
    prepared: preparedBase,
    hasMediaManifest: true,
    projectSourceSequenceKey: 'seq-1',
    preparedManifestKey: 'manifest-1',
    projectManifestKey: 'manifest-1',
    requiredMedia: requiredNone,
    wallpaperPath: null,
    stickerPaths: {},
    outputURL: '/out/final.mp4',
    outputKind: 'video',
    outputRange: null,
    fileSystem: fsA,
    buildMediaPlan: () => ({ outputDuration: 10 }),
    defaultOutputPath: () => '/out/default.mp4',
    ...overrides,
  })

  const happy = buildEditorExportRequest(buildInput())
  check('ex.buildURL', happy.outputURL, '/out/final.mp4')
  check('ex.buildSession', happy.editorSessionID, 'session-1')
  check('ex.buildGeneration', happy.mediaGeneration, 7)
  check('ex.buildKind', happy.outputKind, 'video')
  check('ex.buildRange', happy.outputRange === null, true)
  check('ex.buildDuration', happy.mediaPlan.outputDuration, 10)
  check('ex.buildCameraNull', happy.assets.camera === null, true)
  check('ex.buildMicNull', happy.assets.microphone === null, true)
  check('ex.buildWallpaperNull', happy.assets.wallpaper === null, true)
  check('ex.buildStickerCount', Object.keys(happy.assets.stickers).length, 0)

  const defaulted = buildEditorExportRequest(buildInput({ outputURL: null }))
  check('ex.buildDefaultURL', defaulted.outputURL, '/out/default.mp4')

  // --- 构建器：错误优先级
  check(
    'ex.buildSessionMismatch',
    kindOf(() => buildEditorExportRequest(buildInput({ editorSessionID: 'other' }))),
    'editorSessionMismatch'
  )
  check(
    'ex.buildGenerationMismatch',
    kindOf(() => buildEditorExportRequest(buildInput({ mediaGeneration: 8 }))),
    'mediaGenerationMismatch'
  )
  check(
    'ex.buildSequenceMismatch',
    kindOf(() => buildEditorExportRequest(buildInput({ projectSourceSequenceKey: 'seq-2' }))),
    'sourceSequenceMismatch'
  )
  check(
    'ex.buildManifestMismatch',
    kindOf(() => buildEditorExportRequest(buildInput({ projectManifestKey: 'manifest-2' }))),
    'mediaManifestMismatch'
  )
  check(
    'ex.buildNoManifest',
    kindOf(() => buildEditorExportRequest(buildInput({ hasMediaManifest: false }))),
    'missingAssetReference'
  )
  // 会话优先于清单：两者都不对时先报会话
  check(
    'ex.buildPrioritySession',
    kindOf(() => buildEditorExportRequest(buildInput({ editorSessionID: 'x', hasMediaManifest: false }))),
    'editorSessionMismatch'
  )

  // 缺素材（按后期状态决定）
  const needCamera = { ...requiredNone, cameraVideo: true }
  check(
    'ex.buildCameraMissing',
    kindOf(() => buildEditorExportRequest(buildInput({ requiredMedia: needCamera }))),
    'missingAssetReference'
  )
  check(
    'ex.buildCameraMissingMsg',
    messageOf(() => buildEditorExportRequest(buildInput({ requiredMedia: needCamera }))),
    '项目需要摄像头素材，但当前编辑会话没有对应文件。'
  )
  const needMic = { ...requiredNone, microphoneAudio: true }
  check(
    'ex.buildMicMissing',
    kindOf(() => buildEditorExportRequest(buildInput({ requiredMedia: needMic }))),
    'missingAssetReference'
  )
  const needWallpaper = { ...requiredNone, backgroundImage: true }
  check(
    'ex.buildWallpaperMissing',
    kindOf(() => buildEditorExportRequest(buildInput({ requiredMedia: needWallpaper }))),
    'missingAssetReference'
  )
  const camAsset = makeExportAssetFromPath('/in/cam.mov', 'cameraRecording', fsA)
  const withCamera = buildEditorExportRequest(
    buildInput({ requiredMedia: needCamera, prepared: { ...preparedBase, cameraAsset: camAsset } })
  )
  check('ex.buildCameraKept', withCamera.assets.camera !== null && withCamera.assets.camera.url, '/in/cam.mov')
  // 只导音频时不要摄像头
  const audioOnly = buildEditorExportRequest(
    buildInput({ outputKind: 'audio', outputURL: '/out/final.m4a', requiredMedia: needCamera })
  )
  check('ex.buildAudioSkipsCamera', audioOnly.assets.camera === null, true)

  const stickerProject = { timeline: { stickerClips: [{ relativePath: 'stickers/a.png' }] } }
  check(
    'ex.buildStickerMissing',
    kindOf(() => buildEditorExportRequest(buildInput({ project: stickerProject }))),
    'missingAssetReference'
  )
  const stickered = buildEditorExportRequest(
    buildInput({ project: stickerProject, stickerPaths: { 'stickers/a.png': '/in/sticker.png' } })
  )
  check('ex.buildStickerKept', stickered.assets.stickers['stickers/a.png'].url, '/in/sticker.png')

  // 素材在准备之后被替换
  check(
    'ex.buildAssetChanged',
    kindOf(() => buildEditorExportRequest(buildInput({ fileSystem: fsReplaced }))),
    'assetVersionChanged'
  )

  // 输出路径
  check(
    'ex.buildRemoteOutput',
    kindOf(() => buildEditorExportRequest(buildInput({ outputURL: 'https://x/final.mp4' }))),
    'invalidOutputURL'
  )
  check(
    'ex.buildWrongExtension',
    kindOf(() => buildEditorExportRequest(buildInput({ outputURL: '/out/final.m4a' }))),
    'invalidOutputURL'
  )
  check(
    'ex.buildWrongExtensionMsg',
    messageOf(() => buildEditorExportRequest(buildInput({ outputURL: '/out/final.m4a' }))),
    '导出位置不是本地文件路径：音视频类型与扩展名不匹配：/out/final.m4a。'
  )
  check(
    'ex.buildCaseInsensitiveExtension',
    buildEditorExportRequest(buildInput({ outputURL: '/out/final.MP4' })).outputURL,
    '/out/final.MP4'
  )
  check(
    'ex.buildCollides',
    kindOf(() => buildEditorExportRequest(buildInput({ outputURL: '/in/screen.mp4' }))),
    'outputCollidesWithInput'
  )

  // 源视频轨缺失
  check(
    'ex.buildNoSourceRange',
    kindOf(() =>
      buildEditorExportRequest(buildInput({ prepared: { ...preparedBase, sourceVideoTimeRange: null } }))
    ),
    'mediaManifestMismatch'
  )

  // 范围校验
  const ranged = buildEditorExportRequest(buildInput({ outputRange: { start: 2, end: 8 } }))
  check('ex.buildRangeKept', ranged.outputRange.start, 2)
  check('ex.buildRangeEnd', ranged.outputRange.end, 8)
  check(
    'ex.buildRangeNegative',
    kindOf(() => buildEditorExportRequest(buildInput({ outputRange: { start: -0.5, end: 8 } }))),
    'invalidOutputRange'
  )
  check(
    'ex.buildRangeOverflow',
    kindOf(() => buildEditorExportRequest(buildInput({ outputRange: { start: 1, end: 10.5 } }))),
    'invalidOutputRange'
  )
  check(
    'ex.buildRangeEmpty',
    kindOf(() => buildEditorExportRequest(buildInput({ outputRange: { start: 5, end: 5 } }))),
    'invalidOutputRange'
  )
  // 浮点尾差被容差吸收并夹取
  const tolerant = buildEditorExportRequest(
    buildInput({ outputRange: { start: -1e-9, end: 10 + 1e-9 } })
  )
  check('ex.buildRangeToleranceStart', tolerant.outputRange.start, 0)
  check('ex.buildRangeToleranceEnd', tolerant.outputRange.end, 10)

}

await runEditorExportRequestBatch()

async function runUiSmallPartsBatch() {
  // ============================== UI 小件与运行时身份（12 文件 / 303 行）
  const {
    RECORDER_ACCESSIBILITY_ID, recorderPhaseAccessibilityID,
    EDITOR_ICON_LINE_GRID, EDITOR_MAGNET_ICON_SCALE, EDITOR_MAGNET_ICON_KIND,
    EDITOR_MAGNET_ICON_ACCESSIBILITY_HIDDEN, editorMagnetIconGlyphSize, editorMagnetIconLayout,
    APP_IDENTITY_FALLBACK_DISPLAY_NAME, appDisplayName,
    WINDOW_SURFACE_CORNER_CURVE, WINDOW_SURFACE_MASKS_TO_BOUNDS, appWindowSurfaceStyle,
    windowSurfaceCornerRadius,
    ROTATION_HANDLE_SIZE, ROTATION_HANDLE_GLYPH_SIZE, ROTATION_HANDLE_SYMBOL,
    ROTATION_HANDLE_FONT_SIZE, ROTATION_HANDLE_FONT_WEIGHT, ROTATION_HANDLE_SHADOW,
    rotationHandleGlyphRotation, rotationHandleSurface,
    colorChannelByte, cssColorFromHexColor, hexColorFromRgbComponents,
    recorderViewStyleRoundTrip, RECORDER_VIEW_FALLBACK_HEX_COLOR, HexColor,
    compositeSharedFrame,
    ISLAND_CONTENT_BLUR, ISLAND_CANVAS_VERTICAL_SLACK, compactIslandLayout,
    islandCanvasHorizontalMargin, morphIslandLayout,
    SOURCE_THUMBNAIL_WIDTH, SOURCE_THUMBNAIL_MINIMUM_HEIGHT, SOURCE_THUMBNAIL_SHOWS_CURSOR,
    sourceThumbnailSize, resolveSourceThumbnailTarget,
    CAMERA_FULL_HD_PIXELS, CAMERA_FULL_HD_PIXEL_HEADROOM, cameraFormatIsLandscape,
    preferredCameraFormatIndex,
    MINIATURE_CORNER_RADIUS, MINIATURE_GEOMETRY, MINIATURE_PALETTE,
    miniatureContentRowCount, miniatureLayers,
    APPEARANCE_PREFERENCE_KEY, APPEARANCE_DEFAULT_PREFERENCE, APPEARANCE_TOGGLE_CORNER_RADIUS,
    appearanceToggleState, appearanceToggleTransition, appearanceToggleAnimation,
  } = m

  // ------------------------------------------------ RecorderAccessibility.swift
  check('ra.phaseSetup', RECORDER_ACCESSIBILITY_ID.phaseSetup, 'recorder.phase.setup')
  check('ra.phaseFinishing', RECORDER_ACCESSIBILITY_ID.phaseFinishing, 'recorder.phase.finishing')
  check('ra.permissionGate', RECORDER_ACCESSIBILITY_ID.permissionGate, 'recorder.permission-gate')
  check('ra.pauseResume', RECORDER_ACCESSIBILITY_ID.recordingPauseResume, 'recorder.recording.pause-resume')
  check('ra.stop', RECORDER_ACCESSIBILITY_ID.recordingStop, 'recorder.recording.stop')
  check('ra.phasePreparing', recorderPhaseAccessibilityID('preparing'), 'recorder.phase.preparing')
  check('ra.phaseRecording', recorderPhaseAccessibilityID('recording'), 'recorder.phase.recording')
  check(
    'ra.idCount',
    Object.keys(RECORDER_ACCESSIBILITY_ID).length,
    7
  )

  // ------------------------------------------------ EditorMagnetIcon.swift
  check('mi.grid', EDITOR_ICON_LINE_GRID, 18)
  check('mi.scale', EDITOR_MAGNET_ICON_SCALE, 1.15)
  check('mi.kind', EDITOR_MAGNET_ICON_KIND, 'magnet')
  check('mi.hidden', EDITOR_MAGNET_ICON_ACCESSIBILITY_HIDDEN, true)
  check('mi.glyphSquare', editorMagnetIconGlyphSize(20, 20), 23, 1e-9)
  check('mi.glyphMinAxis', editorMagnetIconGlyphSize(20, 30), 23, 1e-9)
  const magnetLayout = editorMagnetIconLayout(40, 24)
  check('mi.frameWidth', magnetLayout.frameWidth, 40)
  check('mi.frameHeight', magnetLayout.frameHeight, 24)
  check('mi.layoutGlyph', magnetLayout.glyphSize, 24 * 1.15, 1e-9)

  // ------------------------------------------------ AppIdentity.swift
  check('ai.fallback', APP_IDENTITY_FALLBACK_DISPLAY_NAME, 'DogSC')
  check('ai.null', appDisplayName(null), 'DogSC')
  check('ai.undefined', appDisplayName(undefined), 'DogSC')
  check('ai.blank', appDisplayName('   '), 'DogSC')
  check('ai.trimmed', appDisplayName('  DogSC Dev\n'), 'DogSC Dev')
  check('ai.passthrough', appDisplayName('狗录屏'), '狗录屏')

  // ------------------------------------------------ AppWindowSurface.swift
  check('ws.curve', WINDOW_SURFACE_CORNER_CURVE, 'continuous')
  check('ws.masks', WINDOW_SURFACE_MASKS_TO_BOUNDS, true)
  check('ws.radiusKept', windowSurfaceCornerRadius(16, 100, 40), 16)
  check('ws.radiusClamped', windowSurfaceCornerRadius(16, 100, 30), 15)
  check('ws.radiusNegative', windowSurfaceCornerRadius(-4, 100, 40), 0)
  check('ws.radiusNaN', windowSurfaceCornerRadius(NaN, 100, 40), 0)
  const surfaceStyle = appWindowSurfaceStyle(30, 60, 40)
  check('ws.styleRadius', surfaceStyle.cornerRadius, 20)
  check('ws.styleCurve', surfaceStyle.cornerCurve, 'continuous')
  check('ws.styleMasks', surfaceStyle.masksToBounds, true)

  // --------------------------------- EditorLinearFocusRotationHandle.swift
  check('rh.size', ROTATION_HANDLE_SIZE, 28)
  check('rh.glyph', ROTATION_HANDLE_GLYPH_SIZE, 17)
  check('rh.symbol', ROTATION_HANDLE_SYMBOL, 'arrow.triangle.2.circlepath')
  check('rh.fontSize', ROTATION_HANDLE_FONT_SIZE, 13)
  check('rh.fontWeight', ROTATION_HANDLE_FONT_WEIGHT, 600)
  check('rh.shadowY', ROTATION_HANDLE_SHADOW.offsetY, 1)
  check('rh.shadowOpacity', ROTATION_HANDLE_SHADOW.opacity, 0.24)
  const idleHandle = rotationHandleSurface(false)
  const activeHandle = rotationHandleSurface(true)
  check('rh.idleWhite', idleHandle.white, 0.19)
  check('rh.activeWhite', activeHandle.white, 0.13)
  check('rh.idleStroke', idleHandle.strokeWhite, 0.6)
  check('rh.activeStroke', activeHandle.strokeWhite, 0.85)
  check('rh.surfaceOpacity', idleHandle.opacity, 0.94)
  check('rh.strokeWidth', activeHandle.strokeWidth, 0.75)
  check('rh.rotationPassThrough', rotationHandleGlyphRotation(37.5), 37.5)
  check('rh.rotationNaN', rotationHandleGlyphRotation(NaN), 0)

  // ------------------------------------------- RecorderViewStyle.swift
  check('vs.byteMid', colorChannelByte(0.5), 128)
  check('vs.byteLow', colorChannelByte(-1), 0)
  check('vs.byteHigh', colorChannelByte(2), 255)
  check('vs.byteNaN', colorChannelByte(NaN), 0)
  check('vs.byteOne', colorChannelByte(1), 255)
  const sampleHex = HexColor.fromRgb24(0x33_66_99)
  check('vs.css', cssColorFromHexColor(sampleHex), 'rgb(51, 102, 153)')
  const rebuilt = hexColorFromRgbComponents(0.2, 0.4, 0.6)
  check('vs.rgb24', rebuilt.rgb24, 0x33_66_99)
  check('vs.roundTrip', recorderViewStyleRoundTrip(sampleHex).rgb24, 0x33_66_99)
  check('vs.roundTripTwice', recorderViewStyleRoundTrip(recorderViewStyleRoundTrip(sampleHex)).rgb24, 0x33_66_99)
  check('vs.fallbackWhite', RECORDER_VIEW_FALLBACK_HEX_COLOR.rgb24, 0xff_ff_ff)
  check('vs.clampsComponents', hexColorFromRgbComponents(-5, 5, NaN).rgb24, 0x00_ff_00)

  // ------------------------------------------- SharedFrameCompositor.swift
  const compositorCalls = []
  const compositorPorts = (preparedBackground, wallpaperSource = null) => ({
    preparedBackground,
    wallpaperSource,
    backgroundImage: (args) => {
      compositorCalls.push(['background', args.time, args.canvasRect.width])
      return 'computed-bg'
    },
    renderOver: (scene, resources, background) => {
      compositorCalls.push(['render', background, resources.tag])
      return `stack(${background})`
    },
    crop: (image, extent) => {
      compositorCalls.push(['crop', extent.width, extent.height])
      return `cropped(${image})`
    },
  })
  check(
    'fc.zeroExtent',
    compositeSharedFrame({ scene: { time: 1 } }, { tag: 'r' }, { width: 0, height: 10 }, compositorPorts('bg')),
    null
  )
  check('fc.zeroExtentNoCalls', compositorCalls.length, 0)
  compositorCalls.length = 0
  check(
    'fc.reusesPrepared',
    compositeSharedFrame({ scene: { time: 2 } }, { tag: 'r' }, { width: 8, height: 4 }, compositorPorts('ready-bg')),
    'cropped(stack(ready-bg))'
  )
  check('fc.reusesPreparedCalls', compositorCalls.length, 2)
  check('fc.reusesPreparedFirst', compositorCalls[0][0], 'render')
  compositorCalls.length = 0
  check(
    'fc.computesBackground',
    compositeSharedFrame({ scene: { time: 3 } }, { tag: 'r' }, { width: 8, height: 4 }, compositorPorts(null, 'wall')),
    'cropped(stack(computed-bg))'
  )
  check('fc.computesTime', compositorCalls[0][1], 3)
  check('fc.computesCanvas', compositorCalls[0][2], 8)
  check('fc.cropsToExtent', compositorCalls[2][1], 8)

  // ------------------------------------------- RecorderIslandLayout.swift
  check('il.blur', ISLAND_CONTENT_BLUR, 6)
  check('il.slack', ISLAND_CANVAS_VERTICAL_SLACK, 32)
  const compactIsland = compactIslandLayout({ width: 200, height: 40 })
  check('il.compactCanvas', compactIsland.canvasWidth, 200)
  check('il.compactPlacement', compactIsland.placementHeight, 40)
  check('il.marginFloor', islandCanvasHorizontalMargin(100), 16)
  check('il.marginPercent', islandCanvasHorizontalMargin(1000), 50)
  const morphed = morphIslandLayout({ width: 200, height: 40 }, { width: 260, height: 40 }, compactIsland)
  check('il.morphPlacement', morphed.placementWidth, 260)
  check('il.morphCanvasWidth', morphed.canvasWidth, 292)
  check('il.morphCanvasHeight', morphed.canvasHeight, 72)
  // 重指向到更小的内容：canvas 只增不减
  const shrunk = morphIslandLayout({ width: 260, height: 40 }, { width: 180, height: 36 }, morphed)
  check('il.shrinkKeepsCanvas', shrunk.canvasWidth, 292)
  check('il.shrinkPlacement', shrunk.placementWidth, 260)
  check('il.shrinkHeightCanvas', shrunk.canvasHeight, 72)

  // ------------------------------------------- RecorderSourceThumbnail.swift
  check('st.width', SOURCE_THUMBNAIL_WIDTH, 256)
  check('st.minHeight', SOURCE_THUMBNAIL_MINIMUM_HEIGHT, 2)
  check('st.noCursor', SOURCE_THUMBNAIL_SHOWS_CURSOR, false)
  const hd = sourceThumbnailSize(1920, 1080)
  check('st.hdWidth', hd.width, 256)
  check('st.hdHeight', hd.height, 144)
  check('st.tallHeight', sourceThumbnailSize(1000, 4000).height, 1024)
  check('st.zeroHeight', sourceThumbnailSize(0, 0).height, 2)
  check('st.ultraWideHeight', sourceThumbnailSize(3840, 1080).height, 72)
  check(
    'st.windowPreferred',
    resolveSourceThumbnailTarget({ windowID: 5, displayID: 1, availableWindowIDs: [5], availableDisplayIDs: [1] }).kind,
    'window'
  )
  check(
    'st.displayFallback',
    resolveSourceThumbnailTarget({ windowID: 9, displayID: 1, availableWindowIDs: [5], availableDisplayIDs: [1] })
      .kind,
    'display'
  )
  check(
    'st.displayExcludesOwn',
    resolveSourceThumbnailTarget({ windowID: null, displayID: 1, availableWindowIDs: [], availableDisplayIDs: [1] })
      .excludesOwnApplications,
    true
  )
  check(
    'st.none',
    resolveSourceThumbnailTarget({ windowID: 9, displayID: 7, availableWindowIDs: [5], availableDisplayIDs: [1] }),
    null
  )

  // --------------------------------------- CameraCaptureFormatSelector.swift
  check('cf.fullHd', CAMERA_FULL_HD_PIXELS, 2073600)
  check('cf.headroom', CAMERA_FULL_HD_PIXEL_HEADROOM, 1.05)
  check('cf.landscape', cameraFormatIsLandscape({ width: 1920, height: 1080 }), true)
  check('cf.landscapeSquare', cameraFormatIsLandscape({ width: 1080, height: 1080 }), true)
  const formats = [
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
    { width: 3840, height: 2160 },
    { width: 1080, height: 1920 },
  ]
  check('cf.capsAtFullHd', preferredCameraFormatIndex(formats, true), 1)
  check('cf.portraitDeviceKeepsTallest', preferredCameraFormatIndex(formats, false), 2)
  check(
    'cf.noLandscapeFallsBack',
    preferredCameraFormatIndex([{ width: 1080, height: 1920 }, { width: 720, height: 1280 }], true),
    0
  )
  check('cf.allInvalid', preferredCameraFormatIndex([{ width: 0, height: 1080 }, { width: 1920, height: 0 }], true), null)
  check('cf.empty', preferredCameraFormatIndex([], false), null)
  check('cf.tieKeepsFirst', preferredCameraFormatIndex([{ width: 1280, height: 720 }, { width: 1280, height: 720 }], true), 0)
  check(
    'cf.headroomAccepted',
    preferredCameraFormatIndex([{ width: 1936, height: 1088 }, { width: 1280, height: 720 }], true),
    0
  )
  check(
    'cf.skipInvalidKeepsOriginalIndex',
    preferredCameraFormatIndex([{ width: 0, height: 0 }, { width: 1280, height: 720 }], true),
    1
  )

  // --------------------------------------- SettingsAppearanceMiniature.swift
  check('mn.corner', MINIATURE_CORNER_RADIUS, 6)
  check('mn.sidebarWidth', MINIATURE_GEOMETRY.sidebarWidth, 30)
  check('mn.sidebarPadding', MINIATURE_GEOMETRY.sidebarPadding, 7)
  check('mn.dotSize', MINIATURE_GEOMETRY.sidebarDotSize, 5)
  check('mn.contentBars', MINIATURE_GEOMETRY.contentRowCount, 3)
  check('mn.trailingPadding', MINIATURE_GEOMETRY.contentTrailingPadding, 8)
  check('mn.canvasDark', MINIATURE_PALETTE.canvasDark, 0.1)
  check('mn.sidebarLight', MINIATURE_PALETTE.sidebarLight, 0.94)
  check('mn.rowCount', miniatureContentRowCount(), 3)
  const systemLayers = miniatureLayers('system')
  check('mn.systemLayers', systemLayers.length, 2)
  check('mn.systemBaseLight', systemLayers[0].dark, false)
  check('mn.systemOverlayDark', systemLayers[1].dark, true)
  check('mn.systemMask', systemLayers[1].trailingMaskFraction, 0.5)
  check('mn.lightSingle', miniatureLayers('light').length, 1)
  check('mn.lightDark', miniatureLayers('light')[0].dark, false)
  check('mn.darkSingle', miniatureLayers('dark')[0].dark, true)
  check('mn.darkMask', miniatureLayers('dark')[0].trailingMaskFraction, 0)

  // ------------------------------------- EditorAppearanceToggleButton.swift
  check('at.key', APPEARANCE_PREFERENCE_KEY, 'app.appearance')
  check('at.default', APPEARANCE_DEFAULT_PREFERENCE, 'dark')
  check('at.corner', APPEARANCE_TOGGLE_CORNER_RADIUS, 16)
  const darkState = appearanceToggleState(true)
  check('at.darkNext', darkState.nextPreference, 'light')
  check('at.darkSymbol', darkState.symbolName, 'moon.stars.fill')
  check('at.darkTitle', darkState.actionTitle, '切换为浅色外观')
  check('at.darkValue', darkState.accessibilityValue, '深色')
  const lightState = appearanceToggleState(false)
  check('at.lightNext', lightState.nextPreference, 'dark')
  check('at.lightSymbol', lightState.symbolName, 'sun.max.fill')
  check('at.lightTitle', lightState.actionTitle, '切换为深色外观')
  check('at.lightValue', lightState.accessibilityValue, '浅色')
  check('at.label', lightState.accessibilityLabel, '界面外观')
  check('at.identifier', lightState.accessibilityIdentifier, 'editor.appearance')
  // 「跟随系统」不写回偏好：目标永远是具体浅/深
  check('at.neverSystem', darkState.nextPreference !== 'system' && lightState.nextPreference !== 'system', true)
  const fadeTransition = appearanceToggleTransition(true)
  check('at.reduceTransition', fadeTransition.kind, 'opacity')
  const scaledTransition = appearanceToggleTransition(false)
  check('at.scaleIn', scaledTransition.insertionScale, 0.6)
  check('at.scaleOut', scaledTransition.removalScale, 1.3)
  check('at.animSpring', appearanceToggleAnimation(false).dampingFraction, 1)
  check('at.animSpringResponse', appearanceToggleAnimation(false).response, 0.38)
  check('at.animReduceKind', appearanceToggleAnimation(true).kind, 'easeOut')
  check('at.animReduceDuration', appearanceToggleAnimation(true).duration, 0.18)

}

await runUiSmallPartsBatch()

async function runOnboardingAndChromeBatch() {
  // ======================== 引导高亮 / 支持面板 / 采集过滤 / 字体（6 文件 / 289 行）
  const {
    TOUR_HIGHLIGHT_RECORDER_INPUTS, TOUR_HIGHLIGHT_RECORDER_SOURCES, flipTourHighlightY,
    tourHighlightCornerRadii, tourHighlightInsetRect, tourHighlightRounded, tourHighlightSegments,
    SUPPORT_APPRECIATION_IMAGE_RESOURCE, SUPPORT_IMAGE_CONTENT_MODE, SUPPORT_SHEET_ACCESSIBILITY,
    SUPPORT_SHEET_FOOTER, SUPPORT_SHEET_METRICS, SUPPORT_SHEET_MISSING_IMAGE_TEXT,
    SUPPORT_SHEET_TITLE, supportImageState,
    CAMERA_SESSION_NOTIFICATION, CAMERA_SESSION_UNKNOWN_ERROR_CODE,
    CAMERA_SESSION_UNKNOWN_ERROR_MESSAGE, CameraCaptureSessionEventMonitor,
    cameraSessionEventForNotification, cameraSessionRuntimeErrorEvent,
    DOCK_BUNDLE_IDENTIFIER, FINDER_BUNDLE_IDENTIFIER, captureSurfaceFilterPlan,
    finderDesktopWindowIDs,
    SAVE_ACTION_ROW_HEIGHT, SAVE_ACTION_DISABLED_OPACITY, SAVE_ACTION_PRESSED_SCALE,
    SAVE_ACTION_PRESS_ANIMATION_DURATION, SAVE_ACTION_CORNER_RADIUS, SAVE_TOGGLE_ROW_HEIGHT,
    SAVE_TOGGLE_ROW_LAYOUT, saveActionRowLayout, saveActionTrailing,
    APP_TYPOGRAPHY_FAMILY, APP_TYPOGRAPHY_FONT_FILES, APP_TYPOGRAPHY_RESOURCE_DIRECTORY,
    APP_TIMECODE_FONT_FAMILY, appRegularTextFontFamily, appTextStyleFont, appTextStyleSize,
    appTypographyFace, appUIFont,
  } = m

  // ---------------------------------------- FirstUseTourHighlight.swift
  check('th.sourcesSegments', TOUR_HIGHLIGHT_RECORDER_SOURCES.segments, 4)
  check('th.sourcesSpacing', TOUR_HIGHLIGHT_RECORDER_SOURCES.spacing, 2)
  check('th.sourcesInset', TOUR_HIGHLIGHT_RECORDER_SOURCES.inset, 2)
  check('th.sourcesContinuous', TOUR_HIGHLIGHT_RECORDER_SOURCES.continuous, false)
  check('th.inputsSegments', TOUR_HIGHLIGHT_RECORDER_INPUTS.segments, 3)
  check('th.inputsSpacing', TOUR_HIGHLIGHT_RECORDER_INPUTS.spacing, 0)
  const roundedAll = tourHighlightRounded(12)
  check('th.roundedRadius', roundedAll.radius, 12)
  check('th.roundedContinuous', roundedAll.continuous, true)
  check('th.roundedSegments', roundedAll.segments, 1)
  check('th.roundedInset', roundedAll.inset, 0)
  const radiiAll = tourHighlightCornerRadii(20, 'all')
  check('th.allTopLeading', radiiAll.topLeading, 20)
  check('th.allBottomTrailing', radiiAll.bottomTrailing, 20)
  const radiiTop = tourHighlightCornerRadii(20, 'top')
  check('th.topTopLeading', radiiTop.topLeading, 20)
  check('th.topBottomLeading', radiiTop.bottomLeading, 0)
  const radiiBottom = tourHighlightCornerRadii(20, 'bottom')
  check('th.bottomTopLeading', radiiBottom.topLeading, 0)
  check('th.bottomBottomTrailing', radiiBottom.bottomTrailing, 20)
  const tourBounds = { minX: 0, minY: 0, width: 100, height: 50 }
  const insetRect = tourHighlightInsetRect(tourBounds, 2)
  check('th.insetX', insetRect.minX, 2)
  check('th.insetWidth', insetRect.width, 96)
  check('th.insetHeight', insetRect.height, 46)
  const sourceSegments = tourHighlightSegments(TOUR_HIGHLIGHT_RECORDER_SOURCES, tourBounds)
  check('th.segmentCount', sourceSegments.length, 4)
  check('th.segmentWidth', sourceSegments[0].width, 22.5)
  check('th.segmentFirstX', sourceSegments[0].x, 2)
  check('th.segmentSecondX', sourceSegments[1].x, 26.5)
  check('th.segmentLastX', sourceSegments[3].x, 75.5)
  check('th.segmentHeight', sourceSegments[0].height, 46)
  check('th.segmentRadius', sourceSegments[0].cornerRadii.topLeading, 20)
  const singleSegment = tourHighlightSegments(tourHighlightRounded(8), tourBounds)
  check('th.singleCount', singleSegment.length, 1)
  check('th.singleWidth', singleSegment[0].width, 100)
  check('th.flipY', flipTourHighlightY(10, tourBounds), 40)

  // ----------------------------------------------- AppSupportSheet.swift
  check('sp.subdirectory', SUPPORT_APPRECIATION_IMAGE_RESOURCE.subdirectory, 'Support')
  check('sp.extension', SUPPORT_APPRECIATION_IMAGE_RESOURCE.extension, 'jpg')
  check('sp.title', SUPPORT_SHEET_TITLE, '请我喝杯咖啡')
  check('sp.footer', SUPPORT_SHEET_FOOTER, '免费开源 · 自愿支持')
  check('sp.missingText', SUPPORT_SHEET_MISSING_IMAGE_TEXT, '赞赏码暂时无法显示')
  check('sp.width', SUPPORT_SHEET_METRICS.width, 448)
  check('sp.padding', SUPPORT_SHEET_METRICS.padding, 24)
  check('sp.imageSize', SUPPORT_SHEET_METRICS.imageSize, 400)
  check('sp.imageRadius', SUPPORT_SHEET_METRICS.imageCornerRadius, 8)
  check('sp.borderWidth', SUPPORT_SHEET_METRICS.imageBorderWidth, 0.75)
  check('sp.closeSize', SUPPORT_SHEET_METRICS.closeButtonSize, 28)
  check('sp.closeLabel', SUPPORT_SHEET_ACCESSIBILITY.closeLabel, '关闭赞赏码')
  check('sp.imageHint', SUPPORT_SHEET_ACCESSIBILITY.imageHint, '使用手机扫描图片中的赞赏码')
  check('sp.contentMode', SUPPORT_IMAGE_CONTENT_MODE, 'contain')
  const missingState = supportImageState(null)
  check('sp.missingKind', missingState.kind, 'missing')
  check('sp.missingSize', missingState.size, 400)
  check('sp.missingTextState', missingState.text, '赞赏码暂时无法显示')
  const readyState = supportImageState('F:/res/Support/AppreciationCode.jpg')
  check('sp.readyKind', readyState.kind, 'ready')
  check('sp.readySize', readyState.size, 400)

  // ------------------------------- CameraCaptureSessionEventMonitor.swift
  check('cm.unknownMessage', CAMERA_SESSION_UNKNOWN_ERROR_MESSAGE, '摄像头会话发生未知运行错误')
  check('cm.unknownCode', CAMERA_SESSION_UNKNOWN_ERROR_CODE, -11800)
  check('cm.runtimeName', CAMERA_SESSION_NOTIFICATION.runtimeError, 'AVCaptureSessionRuntimeErrorNotification')
  const synthesized = cameraSessionRuntimeErrorEvent(null)
  check('cm.synthKind', synthesized.kind, 'runtimeError')
  check('cm.synthMessage', synthesized.message, '摄像头会话发生未知运行错误')
  check('cm.synthCode', synthesized.code, -11800)
  const blankError = cameraSessionRuntimeErrorEvent({ message: '   ' })
  check('cm.blankMessageSynthesized', blankError.message, '摄像头会话发生未知运行错误')
  const realError = cameraSessionRuntimeErrorEvent({ message: '设备已断开', code: 42 })
  check('cm.realMessage', realError.message, '设备已断开')
  check('cm.realCode', realError.code, 42)
  check(
    'cm.notifyInterrupted',
    cameraSessionEventForNotification(CAMERA_SESSION_NOTIFICATION.wasInterrupted).kind,
    'interrupted'
  )
  check(
    'cm.notifyEnded',
    cameraSessionEventForNotification(CAMERA_SESSION_NOTIFICATION.interruptionEnded).kind,
    'interruptionEnded'
  )
  check('cm.notifyUnknown', cameraSessionEventForNotification('SomethingElse'), null)
  const cameraEvents = []
  const cameraMonitor = new CameraCaptureSessionEventMonitor((event) => cameraEvents.push(event))
  const unsubscribers = []
  cameraMonitor.observe(CAMERA_SESSION_NOTIFICATION.wasInterrupted, (callback) => {
    unsubscribers.push(() => callback(null))
    return () => {
      const index = unsubscribers.length
      unsubscribers.length = Math.max(0, index - 1)
    }
  })
  check('cm.observerCount', cameraMonitor.observerCount, 1)
  cameraMonitor.dispose()
  check('cm.disposed', cameraMonitor.isDisposed, true)
  check('cm.disposedCount', cameraMonitor.observerCount, 0)

  // ------------------------------------------- CaptureSurfaceFilter.swift
  check('cf.dockBundle', DOCK_BUNDLE_IDENTIFIER, 'com.apple.dock')
  check('cf.finderBundle', FINDER_BUNDLE_IDENTIFIER, 'com.apple.finder')
  const ownApps = [
    { processID: 100, bundleIdentifier: 'com.dogsc.app' },
    { processID: 100, bundleIdentifier: 'com.dogsc.helper' },
  ]
  const otherApps = [
    { processID: 200, bundleIdentifier: 'com.apple.dock' },
    { processID: 300, bundleIdentifier: 'com.apple.finder' },
  ]
  const filterWindows = [
    { windowID: 5, ownerProcessID: 100 },
    { windowID: 6, ownerProcessID: 100 },
    { windowID: 7, ownerProcessID: 300 },
    { windowID: 8, ownerProcessID: 300 },
  ]
  const filterInput = (overrides = {}) => ({
    configuration: { hidesDock: true, hidesDesktopFiles: true },
    applications: [...ownApps, ...otherApps],
    windows: filterWindows,
    ownProcessID: 100,
    editorWindowIDs: [5],
    finderDesktopWindowIDs: [8],
    ...overrides,
  })
  const fullPlan = captureSurfaceFilterPlan(filterInput())
  check('cf.excludedCount', fullPlan.excludedApplications.length, 3)
  check('cf.excludedOwn', fullPlan.excludedApplications.filter((a) => a.processID === 100).length, 2)
  check('cf.excludedDock', fullPlan.excludedApplications.some((a) => a.bundleIdentifier === 'com.apple.dock'), true)
  check('cf.exceptingWindows', fullPlan.exceptingWindowIDs.join(','), '5,8')
  check('cf.editorWindows', fullPlan.editorWindowIDs.join(','), '5')
  const leanPlan = captureSurfaceFilterPlan(
    filterInput({ configuration: { hidesDock: false, hidesDesktopFiles: false } })
  )
  check('cf.leanExcluded', leanPlan.excludedApplications.length, 2)
  check('cf.leanExcepting', leanPlan.exceptingWindowIDs.join(','), '5')
  const desktopWindows = [
    { ownerProcessID: 300, ownerBundleIdentifier: 'com.apple.finder', layer: -1, windowNumber: 8 },
    { ownerProcessID: 300, ownerBundleIdentifier: 'com.apple.finder', layer: 0, windowNumber: 9 },
    { ownerProcessID: 200, ownerBundleIdentifier: 'com.apple.dock', layer: -1, windowNumber: 10 },
  ]
  check('cf.desktopIDs', finderDesktopWindowIDs(desktopWindows).join(','), '8')

  // ----------------------------------------- RecorderSaveActions.swift
  check('sa.rowHeight', SAVE_ACTION_ROW_HEIGHT, 36)
  check('sa.toggleHeight', SAVE_TOGGLE_ROW_HEIGHT, 34)
  check('sa.pressedScale', SAVE_ACTION_PRESSED_SCALE, 0.98)
  check('sa.pressDuration', SAVE_ACTION_PRESS_ANIMATION_DURATION, 0.13)
  check('sa.disabledOpacity', SAVE_ACTION_DISABLED_OPACITY, 0.4)
  check('sa.cornerRadius', SAVE_ACTION_CORNER_RADIUS, 9)
  check('sa.toggleTint', SAVE_TOGGLE_ROW_LAYOUT.tint, 'mint')
  check('sa.toggleControlSize', SAVE_TOGGLE_ROW_LAYOUT.controlSize, 'small')
  check('sa.trailingDetail', saveActionTrailing('12 MB', true), 'detail')
  check('sa.trailingDetailEmpty', saveActionTrailing('', true), 'chevron')
  check('sa.trailingChevron', saveActionTrailing(null, true), 'chevron')
  check('sa.trailingNone', saveActionTrailing(null, false), 'none')
  const pressedLayout = saveActionRowLayout({
    title: '保存到文件',
    symbol: 'square.and.arrow.down',
    detail: null,
    enabled: true,
    showsChevron: true,
    pressed: true,
  })
  check('sa.pressedScaleApplied', pressedLayout.scale, 0.98)
  check('sa.enabledOpacity', pressedLayout.opacity, 1)
  check('sa.animationKind', pressedLayout.pressedAnimation.kind, 'easeOut')
  check('sa.animationDuration', pressedLayout.pressedAnimation.duration, 0.13)
  check('sa.idleScale', saveActionRowLayout({ title: 't', symbol: 's', detail: null, enabled: true, showsChevron: false, pressed: false }).scale, 1)
  check(
    'sa.disabledDim',
    saveActionRowLayout({ title: 't', symbol: 's', detail: null, enabled: false, showsChevron: false, pressed: false }).opacity,
    0.4
  )

  // ------------------------------------------------ AppTypography.swift
  check('ty.family', APP_TYPOGRAPHY_FAMILY, 'AlibabaPuHuiTi_3')
  check('ty.resourceDir', APP_TYPOGRAPHY_RESOURCE_DIRECTORY, 'Fonts')
  check('ty.fileCount', APP_TYPOGRAPHY_FONT_FILES.length, 3)
  check('ty.firstFile', APP_TYPOGRAPHY_FONT_FILES[0].file, 'AlibabaPuHuiTi-3-55-Regular.otf')
  check('ty.firstFace', APP_TYPOGRAPHY_FONT_FILES[0].face, '55_Regular')
  check('ty.regularFace', appTypographyFace('regular'), '55_Regular')
  check('ty.lightFace', appTypographyFace('light'), '55_Regular')
  check('ty.mediumFace', appTypographyFace('medium'), '65_Medium')
  check('ty.semiboldFace', appTypographyFace('semibold'), '75_SemiBold')
  check('ty.boldFace', appTypographyFace('bold'), '75_SemiBold')
  check('ty.blackFace', appTypographyFace('black'), '75_SemiBold')
  check('ty.sizeTitle2', appTextStyleSize('title2'), 18)
  check('ty.sizeHeadline', appTextStyleSize('headline'), 13)
  check('ty.sizeCaption2', appTextStyleSize('caption2'), 10)
  check('ty.sizeUnknown', appTextStyleSize('nope'), 13)
  const bodyFont = appUIFont(13)
  check('ty.bodyFamily', bodyFont.family, 'AlibabaPuHuiTi_3_55_Regular')
  check('ty.bodyCustom', bodyFont.custom, true)
  check('ty.monoUsesSystem', appUIFont(13, 'regular', 'monospaced').family, 'system-ui')
  check('ty.monoNotCustom', appUIFont(13, 'regular', 'monospaced').custom, false)
  check('ty.unregisteredFallsBack', appUIFont(13, 'regular', 'default', false).family, 'system-ui')
  const headlineFont = appTextStyleFont('headline')
  check('ty.headlineWeight', headlineFont.weight, 'semibold')
  check('ty.headlineSize', headlineFont.size, 13)
  check('ty.headlineFamily', headlineFont.family, 'AlibabaPuHuiTi_3_75_SemiBold')
  check('ty.captionWeight', appTextStyleFont('caption2').weight, 'regular')
  check('ty.explicitWeightWins', appTextStyleFont('headline', 'regular').weight, 'regular')
  check('ty.measureFamily', appRegularTextFontFamily(), 'AlibabaPuHuiTi_3_55_Regular')
  check('ty.measureFamilyFallback', appRegularTextFontFamily(false), 'system-ui')
  check('ty.timecodeIsSystemMono', APP_TIMECODE_FONT_FAMILY.includes('ui-monospace'), true)

}

await runOnboardingAndChromeBatch()

async function runEditorChromeMathBatch() {
  // ===== 滑块行程 / 录制标记 / 工作区布局 / 暂停帧 / 裁切呈现 / 键盘桥（6 文件 / 500 行）
  const {
    EDITOR_SLIDER_MINIMUM_KNEE, EDITOR_SLIDER_TICK_MINIMUM_SPACING, EDITOR_SLIDER_SCALE_LINEAR,
    linearTickStep, logarithmicSliderScale, sliderFraction, sliderScaleForValueFormat, sliderTicks,
    sliderValue,
    RECORDING_MARKER_DEBOUNCE_SECONDS, RECORDING_MARKER_HOTKEY_ID, RECORDING_MARKER_HOTKEY_KEY_CODE,
    RECORDING_MARKER_HOTKEY_SIGNATURE, canAddRecordingMarker,
    nextRecordingMarkerNumber, recordingMarkerHotKeyShouldBeRegistered,
    recordingMarkerIsTooSoon, recordingMarkerShortcutAvailable, recordingMarkerToAppend,
    EDITOR_MINIMUM_WINDOW_SIZE, EDITOR_INTERFACE_RADIUS, editorChromeScaledSize,
    editorChromeUnscaledSize, editorTimelineHeight, editorWorkspaceCompression,
    editorWorkspaceMetrics, editorWorkspaceValue,
    pausedCameraImageDecision, pausedFrameIndex, pausedFramePublicationIsCurrent, pausedFrameTime,
    nextPausedFrameDecodeToken, shouldRefreshPausedFrames,
    EDITOR_CROP_ONLY_ACTIONS, EDITOR_STANDARD_TOOLBAR_ACTIONS, EDITOR_CROP_TOOLBAR_ACTIONS,
    editorCropPresentation, editorCropPresentationIsActive, editorCropToolbarPermits,
    SLIDER_ARROW_KEY_CODES, SLIDER_KEY_CODE_DOWN, SLIDER_KEY_CODE_LEFT, SLIDER_KEY_CODE_RIGHT,
    SLIDER_KEY_CODE_UP, sliderAcceptsFocus, sliderKeyboardStep, sliderMouseDownReleasesFocus,
    sliderShouldRequestFocus, sliderStepDirection,
  } = m

  const noModifiers = { shift: false, command: false, control: false, option: false }

  // ---------------------------------------------- EditorSliderScale.swift
  check('ss.minimumKnee', EDITOR_SLIDER_MINIMUM_KNEE, 0.000001)
  check('ss.tickSpacing', EDITOR_SLIDER_TICK_MINIMUM_SPACING, 38)
  check('ss.linearKind', EDITOR_SLIDER_SCALE_LINEAR.kind, 'linear')
  const range10 = { lower: 0, upper: 10 }
  check('ss.linearFraction', sliderFraction(EDITOR_SLIDER_SCALE_LINEAR, 2.5, range10), 0.25)
  check('ss.linearBelow', sliderFraction(EDITOR_SLIDER_SCALE_LINEAR, -5, range10), 0)
  check('ss.linearAbove', sliderFraction(EDITOR_SLIDER_SCALE_LINEAR, 20, range10), 1)
  check('ss.zeroSpan', sliderFraction(EDITOR_SLIDER_SCALE_LINEAR, 5, { lower: 5, upper: 5 }), 0)
  check('ss.nanValue', sliderFraction(EDITOR_SLIDER_SCALE_LINEAR, NaN, range10), 0)
  const logKnee1 = logarithmicSliderScale(1)
  check('ss.logFractionAtKnee', sliderFraction(logKnee1, 1, range10), Math.log1p(1) / Math.log1p(10), 1e-12)
  check('ss.logFractionZero', sliderFraction(logKnee1, 0, range10), 0)
  check('ss.logValueRoundTrip', sliderValue(logKnee1, sliderFraction(logKnee1, 5, range10), range10), 5, 1e-9)
  check('ss.logValueClamped', sliderValue(logKnee1, 1.5, range10), 10, 1e-9)
  check('ss.linearValue', sliderValue(EDITOR_SLIDER_SCALE_LINEAR, 0.5, range10), 5)
  check('ss.valueBelowZero', sliderValue(EDITOR_SLIDER_SCALE_LINEAR, -1, range10), 0)
  check('ss.tickStep', linearTickStep(10), 5)
  check('ss.tickStepSmall', linearTickStep(4), 1)
  check('ss.linearTicks', sliderTicks(EDITOR_SLIDER_SCALE_LINEAR, range10, 400).join(','), '0,5,10')
  check('ss.linearTicksFiltered', sliderTicks(EDITOR_SLIDER_SCALE_LINEAR, range10, 60).join(','), '0,10')
  const logTicks = sliderTicks(logKnee1, { lower: 1, upper: 100 }, 500)
  check('ss.logTickCount', logTicks.length, 7)
  check('ss.logTickFirst', logTicks[0], 1)
  check('ss.logTickSecond', logTicks[1], 2)
  check('ss.logTickLast', logTicks[logTicks.length - 1], 100)
  check('ss.degenerateTicks', sliderTicks(EDITOR_SLIDER_SCALE_LINEAR, { lower: 3, upper: 3 }, 100).join(','), '3')
  check('ss.scaleMultiplier', sliderScaleForValueFormat('multiplier', range10).knee, 1)
  check('ss.scaleSeconds', sliderScaleForValueFormat('seconds', range10).knee, 0.5)
  check('ss.scalePoints', sliderScaleForValueFormat('points', { lower: 0, upper: 100 }).knee, 12.5)
  check('ss.scalePointsFloor', sliderScaleForValueFormat('points', { lower: 0, upper: 4 }).knee, 1)
  check('ss.scalePercentLinear', sliderScaleForValueFormat('percent', range10).kind, 'linear')
  check('ss.scaleAngleLinear', sliderScaleForValueFormat('angle', range10).kind, 'linear')
  check('ss.negativeRangeLinear', sliderScaleForValueFormat('multiplier', { lower: -2, upper: 2 }).kind, 'linear')

  // ------------------------------------------------ RecordingMarkers.swift
  check('rm.signature', RECORDING_MARKER_HOTKEY_SIGNATURE, 0x4447_4d4b)
  check('rm.hotkeyID', RECORDING_MARKER_HOTKEY_ID, 1)
  check('rm.keyCode', RECORDING_MARKER_HOTKEY_KEY_CODE, 0x4d)
  check('rm.debounce', RECORDING_MARKER_DEBOUNCE_SECONDS, 0.3)
  check('rm.canAdd', canAddRecordingMarker({ phase: 'recording', isPaused: false, isPauseTransitioning: false, sourceTime: 1.2 }), true)
  check('rm.blockedPaused', canAddRecordingMarker({ phase: 'recording', isPaused: true, isPauseTransitioning: false, sourceTime: 1.2 }), false)
  check('rm.blockedTransitioning', canAddRecordingMarker({ phase: 'recording', isPaused: false, isPauseTransitioning: true, sourceTime: 1.2 }), false)
  check('rm.blockedSetup', canAddRecordingMarker({ phase: 'setup', isPaused: false, isPauseTransitioning: false, sourceTime: 1.2 }), false)
  check('rm.blockedNoTime', canAddRecordingMarker({ phase: 'recording', isPaused: false, isPauseTransitioning: false, sourceTime: null }), false)
  check('rm.tooSoon', recordingMarkerIsTooSoon([{ sourceTime: 10, number: 1 }], 10.2), true)
  check('rm.notTooSoon', recordingMarkerIsTooSoon([{ sourceTime: 10, number: 1 }], 10.5), false)
  check('rm.emptyNotTooSoon', recordingMarkerIsTooSoon([], 1), false)
  check('rm.numberFromEmpty', nextRecordingMarkerNumber([]), 1)
  check('rm.numberAfterGap', nextRecordingMarkerNumber([{ sourceTime: 1, number: 1 }, { sourceTime: 2, number: 5 }]), 6)
  const appendedMarker = recordingMarkerToAppend(
    { phase: 'recording', isPaused: false, isPauseTransitioning: false, sourceTime: 4.2 },
    [{ sourceTime: 1, number: 1 }]
  )
  check('rm.appendNumber', appendedMarker.number, 2)
  check('rm.appendTime', appendedMarker.sourceTime, 4.2)
  check(
    'rm.appendRejectedTooSoon',
    recordingMarkerToAppend(
      { phase: 'recording', isPaused: false, isPauseTransitioning: false, sourceTime: 1.1 },
      [{ sourceTime: 1, number: 1 }]
    ),
    null
  )
  check(
    'rm.appendRejectedNotFinite',
    recordingMarkerToAppend(
      { phase: 'recording', isPaused: false, isPauseTransitioning: false, sourceTime: NaN },
      []
    ),
    null
  )
  check('rm.registerWhileRecording', recordingMarkerHotKeyShouldBeRegistered('recording'), true)
  check('rm.unregisterOtherwise', recordingMarkerHotKeyShouldBeRegistered('finishing'), false)
  check('rm.shortcutAvailable', recordingMarkerShortcutAvailable(true, true), true)
  check('rm.shortcutUnavailable', recordingMarkerShortcutAvailable(true, false), false)

  // --------------------------------------------- EditorWorkspaceLayout.swift
  check('wl.minWidth', EDITOR_MINIMUM_WINDOW_SIZE.width, 840)
  check('wl.minHeight', EDITOR_MINIMUM_WINDOW_SIZE.height, 600)
  check('wl.floatingRadius', EDITOR_INTERFACE_RADIUS.floating, 20)
  const roomy = editorWorkspaceMetrics({ width: 1440, height: 820 })
  check('wl.roomyCompression', roomy.compression, 0)
  check('wl.roomyCompact', roomy.isCompact, false)
  check('wl.roomyChrome', roomy.chromeScale, 1)
  check('wl.roomyToolbar', roomy.toolbarHeight, 72)
  check('wl.roomyInset', roomy.outerInset, 16)
  check('wl.roomyGap', roomy.timelineGap, 12)
  check('wl.roomyRadius', roomy.surfaceRadius, 20)
  check('wl.roomyInspectorLogical', roomy.inspectorLogicalWidth, 384)
  check('wl.roomyInspector', roomy.inspectorWidth, 384)
  check('wl.roomyRail', roomy.railWidth, 72)
  check('wl.roomyNoCompactControls', roomy.compactTimelineControls, false)
  const tight = editorWorkspaceMetrics({ width: 1024, height: 700 })
  check('wl.tightCompression', tight.compression, 1)
  check('wl.tightChrome', tight.chromeScale, 0.86)
  check('wl.tightToolbar', tight.toolbarHeight, 56)
  check('wl.tightInset', tight.outerInset, 10)
  check('wl.tightGap', tight.timelineGap, 8)
  check('wl.tightEdge', tight.workspaceEdge, 12)
  check('wl.tightRadius', tight.surfaceRadius, 20 * 0.86, 1e-9)
  check('wl.tightInspector', tight.inspectorWidth, 384 * 0.86, 1e-9)
  check('wl.tightRail', tight.railWidth, 72 * 0.86, 1e-9)
  check('wl.tightCanvasOffset', tight.canvasToolbarOffset, 46 * 0.86, 1e-9)
  check('wl.tightCompactControls', tight.compactTimelineControls, true)
  check('wl.tightIconOnly', tight.iconOnlyTimelineControls, true)
  // 窗口够大但屏幕小：仍然要紧凑（1080p 上最大化也一样）
  check(
    'wl.screenPressure',
    editorWorkspaceCompression({ width: 1600, height: 900, screenWidth: 1280, screenHeight: 800 }),
    1
  )
  // 中间态线性插值
  const mid = editorWorkspaceCompression({ width: 1296, height: 730 })
  check('wl.midCompression', mid, 0.4090909090909091, 1e-9)
  check('wl.midValue', editorWorkspaceValue(mid, 72, 56), 72 + (56 - 72) * mid, 1e-9)
  check('wl.timelinePreferred', editorTimelineHeight(0, 300, 900), 300)
  check('wl.timelineDefault', editorTimelineHeight(0, null, 900), 300)
  check('wl.timelineClampedToBudget', editorTimelineHeight(0, 800, 900), 552)
  check('wl.timelineCompactBudget', editorTimelineHeight(1, 400, 700), 308)
  check('wl.timelineFloor', editorTimelineHeight(1, 400, 300), 170)
  check('wl.timelineShortPreferred', editorTimelineHeight(1, 100, 300), 100)
  // 提案先除以 scale 再问子视图：scale 0.5 时 200 的空间等于 400 的未缩放内容
  check('wl.chromeUnscaledWidth', editorChromeUnscaledSize(0.5, { width: 200, height: null }).width, 400)
  check('wl.chromeUnscaledNullHeight', editorChromeUnscaledSize(0.5, { width: 200, height: null }).height, null)
  check('wl.chromeScaled', editorChromeScaledSize(0.86, { width: 100, height: 50 }).width, 86, 1e-9)

  // ----------------------------------------- EditorPlaybackPausedFrames.swift
  check('pf.refreshGate', shouldRefreshPausedFrames({ isPreviewActive: true, hasPreparedMedia: true, isPlaying: false }), true)
  check('pf.refreshBlockedPlaying', shouldRefreshPausedFrames({ isPreviewActive: true, hasPreparedMedia: true, isPlaying: true }), false)
  check('pf.refreshBlockedInactive', shouldRefreshPausedFrames({ isPreviewActive: false, hasPreparedMedia: true, isPlaying: false }), false)
  check('pf.alignedTime', pausedFrameTime(1.55, 10, 30), 46 / 30, 1e-12)
  check('pf.alignedIndex', pausedFrameIndex(1.55, 10, 30), 46)
  check('pf.zeroRateFallsBack', pausedFrameIndex(1.55, 10, 0), 1)
  check('pf.negativeClamped', pausedFrameIndex(-1, 10, 30), 0)
  check('pf.overrunClamped', pausedFrameIndex(20, 10, 30), 300)
  const ticket = { generation: 3, seekToken: 7, decodeToken: 11 }
  check('pf.publishCurrent', pausedFramePublicationIsCurrent(ticket, { ...ticket }, false), true)
  check('pf.publishPlaying', pausedFramePublicationIsCurrent(ticket, { ...ticket }, true), false)
  check('pf.publishStaleDecode', pausedFramePublicationIsCurrent(ticket, { ...ticket, decodeToken: 12 }, false), false)
  check('pf.publishStaleSeek', pausedFramePublicationIsCurrent(ticket, { ...ticket, seekToken: 8 }, false), false)
  check('pf.publishStaleGeneration', pausedFramePublicationIsCurrent(ticket, { ...ticket, generation: 4 }, false), false)
  check('pf.cameraSet', pausedCameraImageDecision(true, true), 'set')
  check('pf.cameraKeep', pausedCameraImageDecision(true, false), 'keep')
  check('pf.cameraClear', pausedCameraImageDecision(false, false), 'clear')
  check('pf.decodeTokenWrap', nextPausedFrameDecodeToken(0xffff_ffff), 0)

  // ----------------------------------------------- EditorCropPresentation.swift
  check('cp.actionCount', EDITOR_CROP_TOOLBAR_ACTIONS.length, 6)
  check('cp.standardActions', EDITOR_STANDARD_TOOLBAR_ACTIONS.join(','), 'changeCanvasAspectRatio,beginCrop,openScreenAppearance')
  check('cp.cropOnlyActions', EDITOR_CROP_ONLY_ACTIONS.join(','), 'resetCrop,cancelCrop,confirmCrop')
  const idleCrop = editorCropPresentation(null)
  check('cp.idleToolbar', idleCrop.toolbarMode, 'standardControls')
  check('cp.idleInspector', idleCrop.inspectorMode, 'selectedInspector')
  check('cp.idleCanvas', idleCrop.canvasMode, 'composition')
  check('cp.idleDraft', idleCrop.draft, null)
  check('cp.idleActive', editorCropPresentationIsActive(idleCrop), false)
  const halfCrop = editorCropPresentation({
    tool: 'crop',
    selection: 'clip',
    crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
  })
  check('cp.needsBothSelection', halfCrop.toolbarMode, 'standardControls')
  const activeCrop = editorCropPresentation({
    tool: 'crop',
    selection: 'crop',
    crop: { x: 0.2, y: 0.2, width: 0.5, height: 0.5 },
  })
  check('cp.activeToolbar', activeCrop.toolbarMode, 'cropControls')
  check('cp.activeInspector', activeCrop.inspectorMode, 'cropInspector')
  check('cp.activeCanvas', activeCrop.canvasMode, 'cropEditor')
  check('cp.activeDraftX', activeCrop.draft.x, 0.2)
  check('cp.activeIsActive', editorCropPresentationIsActive(activeCrop), true)
  const clampedActive = editorCropPresentation({
    tool: 'crop',
    selection: 'crop',
    crop: { x: 1.5, y: -1, width: 0, height: 5 },
  })
  check('cp.clampX', clampedActive.draft.x, 0.98)
  check('cp.clampY', clampedActive.draft.y, 0)
  check('cp.clampWidth', clampedActive.draft.width, 0.02)
  check('cp.clampHeight', clampedActive.draft.height, 1)
  check('cp.standardBegin', editorCropToolbarPermits('standardControls', 'beginCrop'), true)
  check('cp.standardConfirmBlocked', editorCropToolbarPermits('standardControls', 'confirmCrop'), false)
  check('cp.cropConfirm', editorCropToolbarPermits('cropControls', 'confirmCrop'), true)
  check('cp.cropBeginBlocked', editorCropToolbarPermits('cropControls', 'beginCrop'), false)

  // ----------------------------------------- EditorSliderKeyboardBridge.swift
  check('sk.left', SLIDER_KEY_CODE_LEFT, 123)
  check('sk.right', SLIDER_KEY_CODE_RIGHT, 124)
  check('sk.down', SLIDER_KEY_CODE_DOWN, 125)
  check('sk.up', SLIDER_KEY_CODE_UP, 126)
  check('sk.arrowCount', SLIDER_ARROW_KEY_CODES.length, 4)
  check('sk.dirRight', sliderStepDirection(124), 1)
  check('sk.dirUp', sliderStepDirection(126), 1)
  check('sk.dirLeft', sliderStepDirection(123), -1)
  check('sk.dirDown', sliderStepDirection(125), -1)
  const plainStep = sliderKeyboardStep(124, noModifiers, true)
  check('sk.stepDirection', plainStep.direction, 1)
  check('sk.stepNotFine', plainStep.fine, false)
  check('sk.shiftFine', sliderKeyboardStep(123, { ...noModifiers, shift: true }, true).fine, true)
  check('sk.commandBlocked', sliderKeyboardStep(124, { ...noModifiers, command: true }, true), null)
  check('sk.controlBlocked', sliderKeyboardStep(124, { ...noModifiers, control: true }, true), null)
  check('sk.optionBlocked', sliderKeyboardStep(124, { ...noModifiers, option: true }, true), null)
  check('sk.disabledBlocked', sliderKeyboardStep(124, noModifiers, false), null)
  check('sk.nonArrowBlocked', sliderKeyboardStep(0, noModifiers, true), null)
  check('sk.acceptsFocus', sliderAcceptsFocus(true), true)
  check('sk.disabledNoFocus', sliderAcceptsFocus(false), false)
  check('sk.requestOnEdge', sliderShouldRequestFocus(true, false), true)
  check('sk.noRepeatRequest', sliderShouldRequestFocus(true, true), false)
  check('sk.otherWindowReleases', sliderMouseDownReleasesFocus(false, true), true)
  check('sk.outsideReleases', sliderMouseDownReleasesFocus(true, false), true)
  check('sk.insideKeeps', sliderMouseDownReleasesFocus(true, true), false)

}

await runEditorChromeMathBatch()

async function runPreviewAndAudioBatch() {
  // ========== 提示卡 / 预览采样 / 弹出菜单 / 纯音频导出（4 文件 / 335 行）
  const {
    TRANSIENT_NOTICE_METRICS, TRANSIENT_NOTICE_PROJECT_OPENED_PREFIX,
    TRANSIENT_NOTICE_SAME_TRACK_MESSAGE, TRANSIENT_NOTICE_INSUFFICIENT_TAIL_MESSAGE,
    TRANSIENT_NOTICE_SECONDS_PER_CHARACTER, TRANSIENT_NOTICE_MINIMUM_SECONDS,
    TRANSIENT_NOTICE_MAXIMUM_SECONDS, transientNoticeContent, transientNoticeLifetime,
    transientNoticeAnimatesProgress, transientNoticeProgressWidth,
    PREVIEW_ANIMATION_FRAMES_PER_SECOND, PREVIEW_ANIMATION_FRAME_DURATION,
    PREVIEW_ZOOM_ENTRY_MAXIMUM, PREVIEW_PREWARM_CAPACITY, previewAnimationSampleTime,
    previewAnimationIntervals, previewPrewarmTimes,
    POPOVER_ENTRY_KEYS, POPOVER_ENTRY_VIEW_SIZE, POPOVER_EXIT_KEY,
    POPOVER_PASSES_SPACEBAR_TO_WORKSPACE, eventTargetsPresentedContent, popoverKeyboardEntryHandles,
    AUDIO_EXPORT_PROGRESS_POLL_MILLISECONDS, AUDIO_EXPORT_PROGRESS_CEILING, AUDIO_EXPORT_PRESET,
    AUDIO_EXPORT_FILE_TYPE, AUDIO_EXPORT_TIME_PITCH_ALGORITHM, AudioExportError,
    audioExportFailureKind, audioExportHasTracks, audioExportReportedProgress,
    audioExportTimeRange, audioExportVolume,
  } = m

  // -------------------------------------------- EditorTransientNotice.swift
  check('tn.width', TRANSIENT_NOTICE_METRICS.width, 352)
  check('tn.padding', TRANSIENT_NOTICE_METRICS.padding, 14)
  check('tn.corner', TRANSIENT_NOTICE_METRICS.cornerRadius, 16)
  check('tn.progressHeight', TRANSIENT_NOTICE_METRICS.progressHeight, 2)
  check('tn.progressLeading', TRANSIENT_NOTICE_METRICS.progressLeading, 41)
  check('tn.perCharacter', TRANSIENT_NOTICE_SECONDS_PER_CHARACTER, 0.08)
  const sameTrack = transientNoticeContent(TRANSIENT_NOTICE_SAME_TRACK_MESSAGE)
  check('tn.sameTrackTitle', sameTrack.title, '这里已有片段')
  check('tn.sameTrackDetail', sameTrack.detail, '移到空白处，或贴近边缘再粘贴')
  const tailShort = transientNoticeContent(TRANSIENT_NOTICE_INSUFFICIENT_TAIL_MESSAGE)
  check('tn.tailTitle', tailShort.title, '剩余空间不够')
  check('tn.tailDetail', tailShort.detail, '移到更靠前的位置，保留完整片段')
  const opened = transientNoticeContent(TRANSIENT_NOTICE_PROJECT_OPENED_PREFIX + '摄像头素材已重新定位。')
  check('tn.openedTitle', opened.title, '项目已打开，需要留意')
  check('tn.openedDetail', opened.detail, '摄像头素材已重新定位。')
  const fallback = transientNoticeContent('保存失败')
  check('tn.fallbackTitle', fallback.title, '操作未完成')
  check('tn.fallbackDetail', fallback.detail, '保存失败')
  check('tn.lifetimeFloor', transientNoticeLifetime('短提示'), 5)
  check('tn.lifetimeMid', transientNoticeLifetime('x'.repeat(100)), 8)
  check('tn.lifetimeCeiling', transientNoticeLifetime('x'.repeat(400)), 10)
  check('tn.lifetimeExact', transientNoticeLifetime('x'.repeat(75)), 6)
  check('tn.animatesWhenAllowed', transientNoticeAnimatesProgress(false), true)
  check('tn.noAnimationOnReduceMotion', transientNoticeAnimatesProgress(true), false)
  check('tn.progressFull', transientNoticeProgressWidth(352, 1), 283)
  check('tn.progressHalf', transientNoticeProgressWidth(352, 0.5), 141.5)
  check('tn.progressClamped', transientNoticeProgressWidth(352, 2), 283)

  // --------------------------------------- PreviewAnimationPreparation.swift
  check('pa.fps', PREVIEW_ANIMATION_FRAMES_PER_SECOND, 60)
  check('pa.frameDuration', PREVIEW_ANIMATION_FRAME_DURATION, 1 / 60)
  check('pa.zoomEntryCap', PREVIEW_ZOOM_ENTRY_MAXIMUM, 0.6)
  check('pa.prewarmCapacity', PREVIEW_PREWARM_CAPACITY, 4)
  check('pa.sampleExact', previewAnimationSampleTime(1), 1)
  check('pa.sampleRounds', previewAnimationSampleTime(0.02), 1 / 60, 1e-12)
  check('pa.sampleNegative', previewAnimationSampleTime(-5), 0)
  check('pa.sampleNaN', previewAnimationSampleTime(NaN), 0)
  const previewEval = {
    outputDuration: 20,
    opening: { isEnabled: true, duration: 2 },
    zoomAnimations: [{ startTime: 1, effectEndTime: 3 }],
    screenMotionClips: [{ startTime: 5, effectEndTime: 7, leadInDuration: 0.3 }],
    cameraMotionClips: [],
    mosaicClips: [{ startTime: 9, endTime: 10, transitionInDuration: 0.4 }],
    stickerClips: [{ startTime: 11, endTime: 12, enterDuration: 0.5 }],
  }
  const previewIntervals = previewAnimationIntervals(previewEval)
  check('pa.intervalCount', previewIntervals.length, 5)
  check('pa.openingFirst', previewIntervals[0].isOpening, true)
  check('pa.openingEntry', previewIntervals[0].entryDuration, 2)
  check('pa.zoomEntryCapped', previewIntervals[1].entryDuration, 0.6)
  check('pa.screenEntry', previewIntervals[2].entryDuration, 0.3)
  check('pa.mosaicEntry', previewIntervals[3].entryDuration, 0.4)
  check('pa.stickerEntry', previewIntervals[4].entryDuration, 0.5)
  check('pa.noOpeningWhenDisabled', previewAnimationIntervals({ ...previewEval, opening: { isEnabled: false, duration: 2 } }).length, 4)
  const prewarmEarly = previewPrewarmTimes(0, previewEval)
  check('pa.prewarmCount', prewarmEarly.length, 4)
  check('pa.prewarmFirst', prewarmEarly[0], 1)
  check('pa.prewarmSecond', prewarmEarly[1], 1.3)
  check('pa.prewarmOpeningEightyTwo', prewarmEarly[2], 1.64)
  check('pa.prewarmLast', prewarmEarly[3], 5.15)
  const prewarmMid = previewPrewarmTimes(4, previewEval)
  check('pa.prewarmMidCount', prewarmMid.length, 3)
  check('pa.prewarmMidFirst', prewarmMid[0], 5.15)
  check('pa.prewarmMidMosaic', prewarmMid[1], 9.2)
  check('pa.prewarmMidSticker', prewarmMid[2], 11.25)
  // 超过容量时只保留最早的 4 个
  const crowded = previewPrewarmTimes(0, {
    ...previewEval,
    outputDuration: 40,
    stickerClips: [
      { startTime: 0.5, endTime: 1, enterDuration: 0.1 },
      { startTime: 2.5, endTime: 3, enterDuration: 0.1 },
      { startTime: 3.5, endTime: 4, enterDuration: 0.1 },
      { startTime: 4.5, endTime: 5, enterDuration: 0.1 },
      { startTime: 5.5, endTime: 6, enterDuration: 0.1 },
    ],
  })
  check('pa.prewarmCapacity', crowded.length, 4)

  // -------------------------------------------------- EditorPopover.swift
  check('po.entryKeys', POPOVER_ENTRY_KEYS.join(','), 'return,downArrow')
  check('po.entryViewSize', POPOVER_ENTRY_VIEW_SIZE, 1)
  check('po.exitKey', POPOVER_EXIT_KEY, 'escape')
  check('po.spacebarGoesToWorkspace', POPOVER_PASSES_SPACEBAR_TO_WORKSPACE, true)
  check('po.returnHandled', popoverKeyboardEntryHandles({ key: 'return', modifiers: [] }, true), true)
  check('po.downArrowHandled', popoverKeyboardEntryHandles({ key: 'downArrow', modifiers: [] }, true), true)
  check('po.commandIgnored', popoverKeyboardEntryHandles({ key: 'downArrow', modifiers: ['command'] }, true), false)
  check('po.shiftIgnored', popoverKeyboardEntryHandles({ key: 'return', modifiers: ['shift'] }, true), false)
  check('po.disabledIgnored', popoverKeyboardEntryHandles({ key: 'return', modifiers: [] }, false), false)
  check('po.spaceIgnored', popoverKeyboardEntryHandles({ key: 'space', modifiers: [] }, true), false)
  check(
    'po.targetsPresented',
    eventTargetsPresentedContent({
      hasEventWindow: true,
      hasResponderView: true,
      responderHasWindow: true,
      responderWindowIsEventWindow: false,
    }),
    true
  )
  check(
    'po.sameWindowNotPresented',
    eventTargetsPresentedContent({
      hasEventWindow: true,
      hasResponderView: true,
      responderHasWindow: true,
      responderWindowIsEventWindow: true,
    }),
    false
  )
  check(
    'po.noResponder',
    eventTargetsPresentedContent({
      hasEventWindow: true,
      hasResponderView: false,
      responderHasWindow: false,
      responderWindowIsEventWindow: false,
    }),
    false
  )

  // ------------------------------------------- AudioOnlyExportPipeline.swift
  check('ae.pollInterval', AUDIO_EXPORT_PROGRESS_POLL_MILLISECONDS, 120)
  check('ae.ceiling', AUDIO_EXPORT_PROGRESS_CEILING, 0.99)
  check('ae.preset', AUDIO_EXPORT_PRESET, 'AVAssetExportPresetAppleM4A')
  check('ae.fileType', AUDIO_EXPORT_FILE_TYPE, 'm4a')
  check('ae.timePitch', AUDIO_EXPORT_TIME_PITCH_ALGORITHM, 'spectral')
  check('ae.noTracks', audioExportHasTracks({ hasSystemAudioTrack: false, hasMicrophoneAudioTrack: false }), false)
  check('ae.systemOnly', audioExportHasTracks({ hasSystemAudioTrack: true, hasMicrophoneAudioTrack: false }), true)
  check('ae.micOnly', audioExportHasTracks({ hasSystemAudioTrack: false, hasMicrophoneAudioTrack: true }), true)
  check('ae.volumePassThrough', audioExportVolume(0.5, false), 0.5)
  check('ae.volumeClampHigh', audioExportVolume(1.4, false), 1)
  check('ae.volumeClampLow', audioExportVolume(-1, false), 0)
  check('ae.volumeMuted', audioExportVolume(0.5, true), 0)
  check('ae.volumeNaN', audioExportVolume(NaN, false), 0)
  check('ae.defaultRange', audioExportTimeRange(null, 12.5).duration, 12.5)
  check('ae.defaultRangeStart', audioExportTimeRange(null, 12.5).start, 0)
  check('ae.explicitRange', audioExportTimeRange({ start: 2, duration: 3 }, 12.5).start, 2)
  check('ae.progressClampHigh', audioExportReportedProgress(1.5), 0.99)
  check('ae.progressClampLow', audioExportReportedProgress(-1), 0)
  check('ae.progressNaN', audioExportReportedProgress(NaN), 0)
  check('ae.progressPassThrough', audioExportReportedProgress(0.42), 0.42)
  check('ae.cancelledKind', audioExportFailureKind(true), 'cancelled')
  check('ae.failedKind', audioExportFailureKind(false), 'exportFailed')
  check('ae.errorKind', new AudioExportError('noAudioToExport').kind, 'noAudioToExport')
  check('ae.errorMessage', new AudioExportError('noAudioToExport').message, '项目里没有可导出的音频轨。')
  check(
    'ae.errorMessageDetail',
    new AudioExportError('exportFailed', '磁盘已满').message,
    '音频导出失败。（磁盘已满）'
  )

}

await runPreviewAndAudioBatch()

async function runInspectorAndChromeBatch() {
  // ========== 12 文件 / 990 行：转义关窗 / 缩放相位条 / 权限引导 / 更新器 /
  //            壁纸手风琴 / 拖动刷帧 / 标题栏交互 / 色彩配置 / 裁切命令 /
  //            检查器派生 / 页签栏 / 窗口淡化
  const {
    escapeDismissalAction,
    ZOOM_PHASE_BAR_HEIGHT, ZOOM_PHASE_SEAM_HEIGHT, ZOOM_PHASE_LABEL_MINIMUM_WIDTH,
    ZOOM_PHASE_EDGE_OPACITY, ZOOM_PHASE_SEAM_OPACITY, ZOOM_PHASE_LABELS,
    zoomPhaseSegments, zoomPhaseGradientStops, zoomPhaseSeamVisible,
    zoomPhaseLabelVisible, zoomPhaseLabelFrame,
    PermissionTourFlow, permissionFirstRequiredStep, permissionAccessAllGranted,
    permissionAccessGrants,
    APP_FORMAL_BUNDLE_IDENTIFIER, APP_UPDATE_PLACEHOLDER, APP_UPDATE_TEXT,
    appIsFormalRelease, appUpdateVersionDescription, appUpdateAvailabilityDescription,
    appUpdateStartDecision, appUpdateCheckAllowed, APP_UPDATE_CHECK_SEQUENCE,
    AppUpdateController,
    WALLPAPER_ACCORDION_SPACING, WALLPAPER_ACCORDION_HEIGHT, WALLPAPER_HOVER_WEIGHT,
    WALLPAPER_SELECTED_WEIGHT, WALLPAPER_IDLE_WEIGHT, WALLPAPER_LABEL_MINIMUM_WIDTH,
    wallpaperAccordionWeight, wallpaperAccordionLayout, wallpaperSliceState,
    SCRUB_SEEK_TIMESCALE, playbackClampedTime, ScrubSeekCoalescer, EditorScrubbingSession,
    titlebarDoubleClickAction, chromeClickKind, titlebarDoubleClickEffect,
    EDITOR_CHROME_ACCEPTS_FIRST_RESPONDER, EDITOR_CHROME_ACCEPTS_FIRST_MOUSE,
    FRAME_COLOR_PROFILE_ERRORS, FrameColorProfileError, resolveFrameColorProfile,
    frameColorProfileContextOptions, frameColorProfileMetalContextOptions,
    FRAME_COLOR_VIDEO_PROPERTIES, avVideoColorProperties, frameColorProfileAttachments,
    EDITOR_WINDOW_IDENTIFIER, CROP_FULL, cropCommandPlan, cropDraftValue,
    cropDraftUpdateAllowed, selectionAfterExternalAction, performEditorCommand,
    editorCropPresentation,
    BACKGROUND_BLUR_RANGE, backgroundBlurSectionVisible, zoomTransitionAvailability,
    zoomPhaseSecondsText, zoomTransitionConstrainedLine, ZOOM_TRANSITION_TEXTS,
    SEGMENT_AUDIO_TEXTS, segmentAudioScopeText, segmentAudioHeader, segmentAudioRangeText,
    segmentAudioRestoreVisible, segmentAudioOutsideWarningVisible, segmentAudioSourceDetail,
    selectedAudioContextVerticalPadding, selectedAudioContextRowSpacing,
    INSPECTOR_TAB_BAR_HEIGHT, INSPECTOR_TAB_MINIMUM_TARGET, INSPECTOR_TABS,
    INSPECTOR_TAB_BAR_DISABLED_OPACITY, INSPECTOR_TAB_UNAVAILABLE_OPACITY,
    inspectorTabAvailable, inspectorTabHelp, inspectorTabAccessibilityIdentifier,
    inspectorTabPresentations, inspectorTabSelectionChanges,
    APPEARANCE_CROSSFADE_DURATION, WINDOW_CROSSFADE_DURATION, SNAPSHOT_FADE_DELAY,
    CROSSFADE_TIMING, appearanceTransitionPlan, crossfadePlan,
    SNAPSHOT_ACCEPTS_HIT_TESTING, WINDOW_SERVER_CAPTURE_ARGUMENTS,
  } = m

  // ---------------------------------------------- EscapeDismissibleWindow.swift
  check('esc.withSheet', escapeDismissalAction(true), 'deferToSuper')
  check('esc.withoutSheet', escapeDismissalAction(false), 'close')

  // ------------------------------------------------ EditorZoomPhaseBar.swift
  check('zpb.height', ZOOM_PHASE_BAR_HEIGHT, 28)
  check('zpb.seamHeight', ZOOM_PHASE_SEAM_HEIGHT, 14)
  check('zpb.labels', ZOOM_PHASE_LABELS.map(l => l.title).join('/'), '进入/保持/退出')
  check('zpb.edgeOpacity', ZOOM_PHASE_EDGE_OPACITY, 0.28)
  {
    const seg = zoomPhaseSegments(300, { duration: 6, enterDuration: 1.5, exitDuration: 1.5 })
    check('zpb.total', seg.total, 7.5)
    check('zpb.enter', seg.enter, 60)
    check('zpb.hold', seg.hold, 180)
    check('zpb.exit', seg.exit, 60)
    const stops = zoomPhaseGradientStops(300, seg)
    check('zpb.stopCount', stops.length, 4)
    check('zpb.stopLocations', stops.map(s => s.location).join(','), '0,0.2,0.8,1')
    check('zpb.stopEdge', stops[3].opacity, 0.28)
    check('zpb.stopTop', stops[1].opacity, 1)
  }
  {
    // 全零片段：0.001 兜底，整条退化为纯退出段，不产生 NaN
    const seg = zoomPhaseSegments(200, { duration: 0, enterDuration: 0, exitDuration: 0 })
    check('zpb.zeroTotal', seg.total, 0.001)
    check('zpb.zeroEnter', seg.enter, 0)
    check('zpb.zeroHold', seg.hold, 0)
    check('zpb.zeroExit', seg.exit, 200)
    check('zpb.zeroFinite', Number.isFinite(seg.enter + seg.hold + seg.exit), true)
  }
  {
    // 进入段被时长挤压：hold 必须归零而不是负数
    const seg = zoomPhaseSegments(120, { duration: 1, enterDuration: 2, exitDuration: 0 })
    check('zpb.squeezedEnter', seg.enter, 120)
    check('zpb.squeezedHold', seg.hold, 0)
    check('zpb.squeezedExit', seg.exit, 0)
  }
  check('zpb.seamVisible', zoomPhaseSeamVisible(60, 180), true)
  check('zpb.seamHiddenLeft', zoomPhaseSeamVisible(0, 180), false)
  check('zpb.seamHiddenRight', zoomPhaseSeamVisible(60, 0), false)
  check('zpb.seamOpacity', ZOOM_PHASE_SEAM_OPACITY, 0.22)
  check('zpb.labelAtThreshold', zoomPhaseLabelVisible(ZOOM_PHASE_LABEL_MINIMUM_WIDTH), false)
  check('zpb.labelOverThreshold', zoomPhaseLabelVisible(58.5), true)
  check('zpb.labelFrame', zoomPhaseLabelFrame(60), 59)
  check('zpb.labelFrameFloor', zoomPhaseLabelFrame(0), 0)

  // ---------------------------------------------------- PermissionTourFlow.swift
  check('pt.allGrantedBoth', permissionAccessAllGranted({ screen: true, accessibility: true }), true)
  check('pt.allGrantedOne', permissionAccessAllGranted({ screen: true, accessibility: false }), false)
  check('pt.firstScreen', permissionFirstRequiredStep({ screen: false, accessibility: false }), 'screen')
  check('pt.firstAccessibility', permissionFirstRequiredStep({ screen: true, accessibility: false }), 'accessibility')
  check('pt.firstReady', permissionFirstRequiredStep({ screen: true, accessibility: true }), 'ready')
  check('pt.grantsScreen', permissionAccessGrants({ screen: true, accessibility: false }, 'screen'), true)
  check('pt.grantsReadyNeedsBoth', permissionAccessGrants({ screen: true, accessibility: false }, 'ready'), false)
  {
    const flow = new PermissionTourFlow({ screen: false, accessibility: false }, false)
    check('pt.initialStep', flow.currentStep, 'screen')
    check('pt.primaryOpenSettings', flow.primaryAction().kind, 'openSettings')
    check('pt.primaryTarget', flow.primaryAction().step, 'screen')
  }
  {
    // 复盘模式从第一步开始，即使权限已全齐
    const flow = new PermissionTourFlow({ screen: true, accessibility: true }, true)
    check('pt.reviewStartsAtScreen', flow.currentStep, 'screen')
    check('pt.reviewPrimaryAdvance', flow.primaryAction().kind, 'advance')
    flow.advance()
    check('pt.reviewAdvance', flow.currentStep, 'accessibility')
    flow.previous()
    check('pt.reviewPrevious', flow.currentStep, 'screen')
  }
  {
    const flow = new PermissionTourFlow({ screen: true, accessibility: true }, false)
    check('pt.readyStep', flow.currentStep, 'ready')
    check('pt.readyEnter', flow.primaryAction().kind, 'enter')
  }
  {
    // 系统设置期间保留来源步骤：轮询看到成功也不跳步
    const flow = new PermissionTourFlow({ screen: false, accessibility: false }, false)
    flow.openedSettings('screen')
    check('pt.settingsStep', flow.settingsStep, 'screen')
    flow.update({ screen: true, accessibility: false })
    check('pt.heldStep', flow.currentStep, 'screen')
    flow.returnedFromSettings({ screen: true, accessibility: false })
    check('pt.returnedAdvance', flow.currentStep, 'accessibility')
    check('pt.settingsCleared', flow.settingsStep, null)
  }
  {
    // 返回时仍未授权：停在原步
    const flow = new PermissionTourFlow({ screen: false, accessibility: false }, false)
    flow.openedSettings('screen')
    flow.returnedFromSettings({ screen: false, accessibility: false })
    check('pt.returnedHeld', flow.currentStep, 'screen')
  }
  {
    // 未授予时 advance 是空操作（guard primaryAction === 'advance'）
    const flow = new PermissionTourFlow({ screen: false, accessibility: false }, false)
    flow.advance()
    check('pt.advanceBlocked', flow.currentStep, 'screen')
    check('pt.advanceBlockedAction', flow.primaryAction().kind, 'openSettings')
  }
  {
    // 复盘模式连按两次 advance 到 ready；权限齐时停在 ready
    const flow = new PermissionTourFlow({ screen: true, accessibility: true }, true)
    flow.advance()
    flow.advance()
    check('pt.advanceToReady', flow.currentStep, 'ready')
    check('pt.advanceReadyEnter', flow.primaryAction().kind, 'enter')
  }
  {
    const flow = new PermissionTourFlow({ screen: false, accessibility: false }, false)
    flow.openedSettings('ready')
    check('pt.readyRejectsSettings', flow.settingsStep, null)
  }
  {
    // 权限被撤销时 ready 必须退回
    const flow = new PermissionTourFlow({ screen: true, accessibility: true }, false)
    flow.update({ screen: false, accessibility: true })
    check('pt.revokedFallsBack', flow.currentStep, 'screen')
  }
  {
    const flow = new PermissionTourFlow({ screen: true, accessibility: false }, false)
    const before = flow.currentStep
    flow.previous()
    check('pt.previousWithoutReview', flow.currentStep, before)
  }

  // --------------------------------------------------- AppUpdateController.swift
  check('up.formalId', APP_FORMAL_BUNDLE_IDENTIFIER, 'cn.laogou.dogsc')
  check('up.isFormal', appIsFormalRelease('cn.laogou.dogsc'), true)
  check('up.isDev', appIsFormalRelease('cn.laogou.dogsc.dev'), false)
  check('up.isNull', appIsFormalRelease(null), false)
  check('up.placeholder', APP_UPDATE_PLACEHOLDER, '—')
  check('up.version', appUpdateVersionDescription('1.2', '34'), '1.2（34）')
  check('up.versionMissingBoth', appUpdateVersionDescription(null, null), '—（—）')
  check('up.versionMissingBuild', appUpdateVersionDescription('1.2', null), '1.2（—）')
  check('up.availabilityAuto', appUpdateAvailabilityDescription({ isFormalRelease: true, automaticallyChecksForUpdates: true }), APP_UPDATE_TEXT.automaticOn)
  check('up.availabilityManual', appUpdateAvailabilityDescription({ isFormalRelease: true, automaticallyChecksForUpdates: false }), APP_UPDATE_TEXT.automaticOff)
  check('up.availabilityDev', appUpdateAvailabilityDescription({ isFormalRelease: false, automaticallyChecksForUpdates: true }), APP_UPDATE_TEXT.development)
  check('up.decisionStarted', appUpdateStartDecision({ didStart: true, isFormalRelease: true }), 'alreadyStarted')
  check('up.decisionDev', appUpdateStartDecision({ didStart: false, isFormalRelease: false }), 'development')
  check('up.decisionStart', appUpdateStartDecision({ didStart: false, isFormalRelease: true }), 'start')
  check('up.checkAllowedDev', appUpdateCheckAllowed(false), false)
  check('up.checkSequence', APP_UPDATE_CHECK_SEQUENCE.join('>'), 'startIfEligible>activateApplication>checkForUpdates')
  {
    const calls = []
    const port = {
      readAutomaticallyChecksForUpdates: () => true,
      startUpdater: () => calls.push('start'),
      checkForUpdates: () => calls.push('check'),
      activateApplication: () => calls.push('activate'),
      writeAutomaticallyChecksForUpdates: (v) => calls.push(`write:${v}`),
    }
    const controller = new AppUpdateController(port, false)
    controller.startIfEligible()
    controller.startIfEligible()
    controller.checkForUpdates()
    check('up.devNeverStarts', calls.length, 0)
    check('up.devDidStartRecorded', controller.snapshot.didStart, true)
    check('up.devNotReady', controller.snapshot.isReady, false)
  }
  {
    const calls = []
    const port = {
      readAutomaticallyChecksForUpdates: () => true,
      startUpdater: () => calls.push('start'),
      checkForUpdates: () => calls.push('check'),
      activateApplication: () => calls.push('activate'),
      writeAutomaticallyChecksForUpdates: (v) => calls.push(`write:${v}`),
    }
    const controller = new AppUpdateController(port, true)
    controller.startIfEligible()
    check('up.formalStarts', calls.join(','), 'start')
    check('up.formalReady', controller.snapshot.isReady, true)
    check('up.formalAutoState', controller.snapshot.automaticallyChecksForUpdates, true)
    controller.checkForUpdates()
    check('up.formalActivateThenCheck', calls.join(','), 'start,activate,check')
    controller.setAutomaticallyChecksForUpdates(false)
    check('up.formalWrite', calls[calls.length - 1], 'write:false')
    check('up.formalAutoFalse', controller.snapshot.automaticallyChecksForUpdates, false)
    check('up.formalAvailability', controller.availabilityDescription, APP_UPDATE_TEXT.automaticOff)
  }

  // ---------------------------------------------- EditorWallpaperAccordion.swift
  check('wa.spacing', WALLPAPER_ACCORDION_SPACING, 4)
  check('wa.height', WALLPAPER_ACCORDION_HEIGHT, 124)
  check('wa.weights', [WALLPAPER_HOVER_WEIGHT, WALLPAPER_SELECTED_WEIGHT, WALLPAPER_IDLE_WEIGHT].join('/'), '5/3.4/1')
  check('wa.weightHovered', wallpaperAccordionWeight({ id: 'a', hoveredID: 'a', selectedGroupID: null }), 5)
  check('wa.weightSelected', wallpaperAccordionWeight({ id: 'a', hoveredID: null, selectedGroupID: 'a' }), 3.4)
  // 指针在别的切片上时，选中片退回 1 —— 否则两条同时张开
  check('wa.weightSelectedWhileOtherHovered', wallpaperAccordionWeight({ id: 'a', hoveredID: 'b', selectedGroupID: 'a' }), 1)
  {
    const layout = wallpaperAccordionLayout({ width: 400, ids: ['a', 'b', 'c'], hoveredID: null, selectedGroupID: null })
    check('wa.layoutAvailable', layout.available, 392)
    check('wa.layoutTotalWeight', layout.totalWeight, 3)
    check('wa.layoutEven', Math.round(layout.widths[0] * 1000) / 1000, 130.667)
  }
  {
    const layout = wallpaperAccordionLayout({ width: 400, ids: ['a', 'b', 'c'], hoveredID: 'a', selectedGroupID: 'b' })
    check('wa.layoutHoverTotal', layout.totalWeight, 7)
    check('wa.layoutHoverWidth', layout.widths[0], 280)
    check('wa.layoutIdleWidth', Math.round(layout.widths[1] * 100) / 100, 56)
  }
  {
    const layout = wallpaperAccordionLayout({ width: 10, ids: [], hoveredID: null, selectedGroupID: null })
    check('wa.layoutEmptyAvailable', layout.available, 10)
    check('wa.layoutEmptyTotal', layout.totalWeight, 1)
    check('wa.layoutEmptyWidths', layout.widths.length, 0)
  }
  {
    const open = wallpaperSliceState({ id: 'a', width: 100, hoveredID: null, selectedGroupID: 'a' })
    check('wa.openSelected', open.isOpen, true)
    check('wa.openShowsLabel', open.showsLabel, true)
    check('wa.openOffset', open.labelOffsetY, 0)
    check('wa.openOpacity', open.opacity, 1)
    check('wa.openBorder', open.borderWidth, 2)
    check('wa.openAccent', open.borderIsAccent, true)
  }
  {
    const narrow = wallpaperSliceState({ id: 'a', width: 60, hoveredID: 'a', selectedGroupID: 'a' })
    check('wa.narrowNoLabel', narrow.showsLabel, false)
    check('wa.narrowStillOpen', narrow.isOpen, true)
  }
  {
    const idle = wallpaperSliceState({ id: 'a', width: 100, hoveredID: null, selectedGroupID: 'b' })
    check('wa.idleClosed', idle.isOpen, false)
    check('wa.idleOffset', idle.labelOffsetY, 5)
    check('wa.idleOpacity', idle.opacity, 0.82)
    check('wa.idleBorder', idle.borderWidth, 0.75)
    check('wa.idleNotAccent', idle.borderIsAccent, false)
    check('wa.labelMinWidth', WALLPAPER_LABEL_MINIMUM_WIDTH, 72)
  }

  // --------------------------------------------- EditorPlaybackScrubbing.swift
  check('sc.timescale', SCRUB_SEEK_TIMESCALE, 60000)
  check('sc.clampNaN', playbackClampedTime(NaN, 10), 0)
  check('sc.clampBelow', playbackClampedTime(-5, 10), 0)
  check('sc.clampAbove', playbackClampedTime(12, 10), 10)
  check('sc.clampNegativeDuration', playbackClampedTime(3, -1), 0)
  {
    const coalescer = new ScrubSeekCoalescer()
    coalescer.update(1)
    coalescer.update(2)
    check('sc.coalesceLatest', coalescer.pendingTarget, 2)
    check('sc.takeOnce', coalescer.takePending(), 2)
    check('sc.takeClears', coalescer.pendingTarget, null)
    coalescer.update(3)
    coalescer.cancel()
    check('sc.cancelClears', coalescer.takePending(), null)
  }
  {
    // 单飞：第二次 update 在前一次 seek 未完成时不再发起新 seek
    const seeks = []
    let resolvers = []
    const primary = {
      pauseTransport: () => {},
      cancelPendingSeeks: () => {},
      seekTransport: (seconds) => {
        seeks.push(seconds)
        return new Promise((resolve) => resolvers.push(resolve))
      },
    }
    const state = { finished: [], anchors: [] }
    const session = new EditorScrubbingSession({
      primaryPlayer: primary,
      cameraPlayer: null,
      outputTime: () => 0,
      endHoverPreview: () => {},
      clearPausedFrames: () => {},
      cancelPausedFrameDecode: () => {},
      resetPlaybackAnchor: (t) => state.anchors.push(t),
      synchronizeCamera: () => {},
      advanceDiscontinuity: () => {},
      seekFinally: (t) => state.finished.push(t),
    })
    session.begin()
    check('sc.beginActive', session.state.isScrubbing, true)
    session.update(2, 10)
    session.update(4, 10)
    check('sc.singleFlightSeeks', seeks.length, 1)
    check('sc.singleFlightFirstTarget', seeks[0], 2)
    check('sc.latestClock', session.state.latestOutputTime, 4)
    check('sc.anchorCalls', state.anchors.join(','), '2,4')
    resolvers.shift()(true)
    await Promise.resolve()
    await Promise.resolve()
    check('sc.chasedLatest', seeks.length, 2)
    check('sc.chasedTarget', seeks[1], 4)
    check('sc.previewAfterFirst', session.state.previewTime, 2)
    resolvers.shift()(true)
    await Promise.resolve()
    await Promise.resolve()
    check('sc.previewChased', session.state.previewTime, 4)
    session.end()
    check('sc.endInactive', session.state.isScrubbing, false)
    check('sc.endFinalSeek', state.finished.join(','), '4')
  }
  {
    // 松手时优先用未消化的待办目标
    const finals = []
    const primary = { pauseTransport: () => {}, cancelPendingSeeks: () => {}, seekTransport: () => new Promise(() => {}) }
    const session = new EditorScrubbingSession({
      primaryPlayer: primary,
      cameraPlayer: null,
      outputTime: () => 1.5,
      endHoverPreview: () => {},
      clearPausedFrames: () => {},
      cancelPausedFrameDecode: () => {},
      resetPlaybackAnchor: () => {},
      synchronizeCamera: () => {},
      advanceDiscontinuity: () => {},
      seekFinally: (t) => finals.push(t),
    })
    session.begin()
    session.update(6, 10)
    session.update(7, 10)
    session.end()
    check('sc.endUsesPending', finals[0], 7)
  }
  {
    // 会话代次变了：迟到的 seek 结果不得回写预览帧
    let resolveSeek
    const primary = {
      pauseTransport: () => {},
      cancelPendingSeeks: () => {},
      seekTransport: () => new Promise((resolve) => { resolveSeek = resolve }),
    }
    const session = new EditorScrubbingSession({
      primaryPlayer: primary,
      cameraPlayer: null,
      outputTime: () => 0,
      endHoverPreview: () => {},
      clearPausedFrames: () => {},
      cancelPausedFrameDecode: () => {},
      resetPlaybackAnchor: () => {},
      synchronizeCamera: () => {},
      advanceDiscontinuity: () => {},
      seekFinally: () => {},
    })
    session.begin()
    session.update(3, 10)
    session.end()
    resolveSeek(true)
    await Promise.resolve()
    await Promise.resolve()
    check('sc.staleSeekDiscarded', session.state.previewTime, null)
    check('sc.staleEndedAt', session.state.latestOutputTime, 3)
  }
  {
    // 没有主播放器时 update 不启动会话
    const session = new EditorScrubbingSession({
      primaryPlayer: null,
      cameraPlayer: null,
      outputTime: () => 0,
      endHoverPreview: () => {},
      clearPausedFrames: () => {},
      cancelPausedFrameDecode: () => {},
      resetPlaybackAnchor: () => {},
      synchronizeCamera: () => {},
      advanceDiscontinuity: () => {},
      seekFinally: () => {},
    })
    session.update(5, 10)
    check('sc.noPlayerStaysIdle', session.state.isScrubbing, false)
  }

  // ------------------------------------------ EditorWindowChromeInteraction.swift
  check('wc.acceptsFirstResponder', EDITOR_CHROME_ACCEPTS_FIRST_RESPONDER, false)
  check('wc.acceptsFirstMouse', EDITOR_CHROME_ACCEPTS_FIRST_MOUSE, true)
  check('wc.minimizeToken', titlebarDoubleClickAction({ actionString: 'Minimize' }), 'minimize')
  check('wc.miniaturizeToken', titlebarDoubleClickAction({ actionString: ' miniaturize ' }), 'minimize')
  check('wc.doNothingToken', titlebarDoubleClickAction({ actionString: 'Do Nothing' }), 'none')
  check('wc.zoomToken', titlebarDoubleClickAction({ actionString: 'maximize' }), 'zoom')
  check('wc.fillToken', titlebarDoubleClickAction({ actionString: 'fill' }), 'zoom')
  check('wc.unknownFallsBackToLegacy', titlebarDoubleClickAction({ actionString: 'whatever', miniaturizeOnDoubleClick: true }), 'minimize')
  check('wc.legacyFalseZooms', titlebarDoubleClickAction({ actionString: null, miniaturizeOnDoubleClick: false }), 'zoom')
  check('wc.defaultZoom', titlebarDoubleClickAction({}), 'zoom')
  check('wc.clickDouble', chromeClickKind(2), 'doubleClick')
  check('wc.clickSingle', chromeClickKind(1), 'drag')
  check('wc.clickTriple', chromeClickKind(3), 'drag')
  check('wc.effectZoom', titlebarDoubleClickEffect('zoom'), 'zoom')
  check('wc.effectNone', titlebarDoubleClickEffect('none'), null)

  // ----------------------------------------- CoreImageFrameColorProfile.swift
  check('cc.unsupportedText', FRAME_COLOR_PROFILE_ERRORS.unsupported, '当前版本只支持桌面 SDR 成片。')
  check('cc.unavailableText', FRAME_COLOR_PROFILE_ERRORS.unavailableColorSpace, '系统无法建立 sRGB 色彩空间。')
  {
    const profile = resolveFrameColorProfile('sdrDesktop')
    check('cc.working', profile.workingColorSpace, 'linear-srgb')
    check('cc.output', profile.outputColorSpace, 'srgb')
    const options = frameColorProfileContextOptions(profile, false)
    check('cc.cacheFlag', options.cacheIntermediates, false)
    check('cc.optionsWorking', options.workingColorSpace, 'linear-srgb')
    const metal = frameColorProfileMetalContextOptions(profile, true)
    check('cc.metalQueue', metal.commandQueueRequired, true)
    check('cc.metalCache', metal.cacheIntermediates, true)
    check('cc.videoPrimaries', avVideoColorProperties(profile).colorPrimaries, 'ITU_R_709_2')
    check('cc.videoTransfer', avVideoColorProperties(profile).transferFunction, 'sRGB')
    check('cc.videoMatrix', avVideoColorProperties(profile).yCbCrMatrix, 'ITU_R_709_2')
    check('cc.attachmentCount', frameColorProfileAttachments(profile).length, 3)
    check('cc.attachmentPropagate', frameColorProfileAttachments(profile).every((a) => a.propagate), true)
    check('cc.propertiesConst', FRAME_COLOR_VIDEO_PROPERTIES.transferFunction, 'sRGB')
  }
  {
    let caught = null
    try {
      resolveFrameColorProfile('hdr10')
    } catch (error) {
      caught = error
    }
    check('cc.thrown', caught instanceof FrameColorProfileError, true)
    check('cc.thrownKind', caught.kind, 'unsupported')
    check('cc.thrownContract', caught.contract, 'hdr10')
    check('cc.thrownMessage', caught.message, FRAME_COLOR_PROFILE_ERRORS.unsupported)
  }

  // ------------------------------------------- EditorViewCropAndPreset.swift
  check('cv.windowId', EDITOR_WINDOW_IDENTIFIER, 'cn.laogou.dogsc.editor-window')
  check('cv.fullCrop', JSON.stringify(CROP_FULL), '{"x":0,"y":0,"width":1,"height":1}')
  {
    const standard = editorCropPresentation(null)
    check('cv.standardToolbar', standard.toolbarMode, 'standardControls')
    const begin = cropCommandPlan(standard, 'beginCrop')
    check('cv.beginRuns', begin.kind, 'run')
    check('cv.beginStopsPlayback', begin.stopsPlayback, true)
    check('cv.beginCrossfades', begin.crossfadesWindow, true)
    check('cv.beginKeepsSelection', begin.resetsSelectionToScreen, false)
    check('cv.confirmBlockedInStandard', cropCommandPlan(standard, 'confirmCrop').kind, 'ignored')
    check('cv.resetBlockedInStandard', cropCommandPlan(standard, 'resetCrop').kind, 'ignored')
  }
  {
    const cropping = editorCropPresentation({ tool: 'crop', selection: 'crop', crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } })
    check('cv.cropToolbar', cropping.toolbarMode, 'cropControls')
    check('cv.beginBlockedInCrop', cropCommandPlan(cropping, 'beginCrop').kind, 'ignored')
    const confirm = cropCommandPlan(cropping, 'confirmCrop')
    check('cv.confirmRuns', confirm.kind, 'run')
    check('cv.confirmResetsSelection', confirm.resetsSelectionToScreen, true)
    check('cv.confirmKeepsPlayback', confirm.stopsPlayback, false)
    const reset = cropCommandPlan(cropping, 'resetCrop')
    check('cv.resetNoCrossfade', reset.crossfadesWindow, false)
  }
  {
    const cropping = editorCropPresentation({ tool: 'crop', selection: 'crop', crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } })
    const draft = cropDraftValue(cropping, { x: 0, y: 0, width: 1, height: 1 })
    check('cv.draftPreferred', draft.width, 0.5)
    const fromProject = cropDraftValue(editorCropPresentation(null), { x: -1, y: 0, width: 3, height: 1 })
    check('cv.projectClamped', fromProject.x, 0)
    check('cv.projectClampedWidth', fromProject.width, 1)
    check('cv.draftAllowedWhileCropping', cropDraftUpdateAllowed(cropping), true)
    check('cv.draftBlockedIdle', cropDraftUpdateAllowed(editorCropPresentation(null)), false)
  }
  check('cv.selectionCropToScreen', selectionAfterExternalAction({ wasCropping: true, selection: 'crop' }), 'screen')
  check('cv.selectionKept', selectionAfterExternalAction({ wasCropping: true, selection: 'segment' }), 'segment')
  check('cv.selectionUntouched', selectionAfterExternalAction({ wasCropping: false, selection: 'crop' }), 'crop')
  {
    const errors = []
    check('cv.commandOk', performEditorCommand(() => {}, (msg) => errors.push(msg)), true)
    check('cv.commandNoError', errors.length, 0)
    check('cv.commandFails', performEditorCommand(() => { throw new Error('裁切失败') }, (msg) => errors.push(msg)), false)
    check('cv.commandReported', errors[0], '裁切失败')
    check('cv.commandNonError', performEditorCommand(() => { throw 'x' }, (msg) => errors.push(msg)), false)
    check('cv.commandStringReported', errors[1], 'x')
  }

  // --------------------------------------- EditorInspectorScopeControls.swift
  check('is.blurRange', `${BACKGROUND_BLUR_RANGE.lower}-${BACKGROUND_BLUR_RANGE.upper}`, '0-80')
  check('is.blurHiddenPattern', backgroundBlurSectionVisible({ kind: 'pattern', patternPreset: '黑曜石网格' }), false)
  check('is.blurShownImage', backgroundBlurSectionVisible({ kind: 'systemImage', absolutePath: '/w.png' }), true)
  check('is.blurShownVideo', backgroundBlurSectionVisible({ kind: 'projectVideo', relativePath: 'media/bg.mp4' }), true)
  {
    const fits = zoomTransitionAvailability(
      { enterDuration: 0.6, exitDuration: 0.45, endTime: 3 },
      { enterDuration: 0.6, exitDuration: 0.45, endTime: 3 }
    )
    check('is.zoomFits', fits.kind, 'fits')
    const enterDiff = zoomTransitionAvailability(
      { enterDuration: 0.602, exitDuration: 0.45, endTime: 3 },
      { enterDuration: 0.6, exitDuration: 0.45, endTime: 3 }
    )
    check('is.zoomEnterConstrained', enterDiff.kind, 'constrained')
    const endDiff = zoomTransitionAvailability(
      { enterDuration: 0.6, exitDuration: 0.45, endTime: 2.5 },
      { enterDuration: 0.6, exitDuration: 0.45, endTime: 3 }
    )
    check('is.zoomEndConstrained', endDiff.kind, 'constrained')
    check('is.zoomMissing', zoomTransitionAvailability(null, { enterDuration: 1, exitDuration: 1, endTime: 1 }).kind, 'fits')
    check('is.zoomLine', zoomTransitionConstrainedLine({ enterDuration: 1.25, exitDuration: 0.75, endTime: 2 }), '实际进入 1.25s · 退出 0.75s')
    check('is.zoomTitle', ZOOM_TRANSITION_TEXTS.constrainedTitle, '已按可用时间适配')
    check('is.zoomNote', ZOOM_TRANSITION_TEXTS.constrainedNote, '保留上方设定；片尾前完成退出，相邻动画紧接时连续衔接。')
    check('is.zoomFitsText', ZOOM_TRANSITION_TEXTS.fits, '设定时长均可完整播放。')
  }
  check('is.secondsText', zoomPhaseSecondsText(1.5), '1.50s')
  check('is.secondsTextNaN', zoomPhaseSecondsText(NaN), '0.00s')
  check('is.scopeInherits', segmentAudioScopeText(false), '继承全片声音设置')
  check('is.scopeOverrides', segmentAudioScopeText(true), '已覆盖此段的声音设置')
  check('is.headerNumbered', segmentAudioHeader({ index: 2, hasOverrides: false, compact: false }), '第 3 段')
  check('is.headerCompact', segmentAudioHeader({ index: 0, hasOverrides: true, compact: true }), SEGMENT_AUDIO_TEXTS.overrides)
  check('is.range', segmentAudioRangeText(0.5, 2.1), '00:00.50 – 00:02.10')
  check('is.restoreVisible', segmentAudioRestoreVisible(true), true)
  check('is.restoreHidden', segmentAudioRestoreVisible(false), false)
  check('is.outsideBefore', segmentAudioOutsideWarningVisible({ playbackTime: 0.5, outputStart: 1, outputEnd: 3 }), true)
  check('is.outsideAtEnd', segmentAudioOutsideWarningVisible({ playbackTime: 3, outputStart: 1, outputEnd: 3 }), true)
  check('is.inside', segmentAudioOutsideWarningVisible({ playbackTime: 2, outputStart: 1, outputEnd: 3 }), false)
  check('is.detailBoth', segmentAudioSourceDetail({ volume: 0.5, mute: false }), '仅此片段，自定义设置')
  check('is.detailVolumeOnly', segmentAudioSourceDetail({ volume: 0.5, mute: null }), '继承全片设置')
  check('is.detailNone', segmentAudioSourceDetail({ volume: null, mute: null }), SEGMENT_AUDIO_TEXTS.inheritDetail)
  check('is.paddingCompact', selectedAudioContextVerticalPadding(true), 0)
  check('is.paddingRegular', selectedAudioContextVerticalPadding(false), 4)
  check('is.spacingCompact', selectedAudioContextRowSpacing(true), 6)
  check('is.spacingRegular', selectedAudioContextRowSpacing(false), 9)

  // ------------------------------------------------ EditorInspectorTabBar.swift
  check('it.height', INSPECTOR_TAB_BAR_HEIGHT, 60)
  check('it.target', INSPECTOR_TAB_MINIMUM_TARGET, 44)
  check('it.count', INSPECTOR_TABS.length, 6)
  check('it.order', INSPECTOR_TABS.map((t) => t.key).join(','), 'frame,opening,zoom,cursor,camera,audio')
  check('it.labels', INSPECTOR_TABS.map((t) => t.label).join('/'), '画面/开场/运镜/光标/摄像头/声音')
  check('it.icons', INSPECTOR_TABS[4].icon, 'video')
  check('it.cameraUnavailable', inspectorTabAvailable('camera', { cameraAvailable: false, audioAvailable: true, cursorAvailable: true }), false)
  check('it.audioAvailable', inspectorTabAvailable('audio', { cameraAvailable: false, audioAvailable: true, cursorAvailable: false }), true)
  check('it.cursorAvailable', inspectorTabAvailable('cursor', { cameraAvailable: false, audioAvailable: false, cursorAvailable: true }), true)
  check('it.frameAlways', inspectorTabAvailable('frame', { cameraAvailable: false, audioAvailable: false, cursorAvailable: false }), true)
  check('it.zoomAlways', inspectorTabAvailable('zoom', { cameraAvailable: false, audioAvailable: false, cursorAvailable: false }), true)
  check('it.helpCamera', inspectorTabHelp('camera', false), '当前项目没有摄像头素材')
  check('it.helpAudio', inspectorTabHelp('audio', false), '当前项目没有系统声音或麦克风素材')
  check('it.helpCursor', inspectorTabHelp('cursor', false), '当前项目没有记录鼠标事件')
  check('it.helpAvailable', inspectorTabHelp('zoom', true), '运镜')
  check('it.a11yFrame', inspectorTabAccessibilityIdentifier('frame'), 'editor.workspace.tool.画面')
  check('it.a11yCamera', inspectorTabAccessibilityIdentifier('camera'), 'editor.workspace.tool.摄像头')
  {
    const rows = inspectorTabPresentations({
      selection: 'frame',
      hoveredTab: null,
      isCropping: false,
      cameraAvailable: false,
      audioAvailable: true,
      cursorAvailable: true,
    })
    check('it.selectedRow', rows[0].selected, true)
    check('it.selectedShowsLabel', rows[0].showsLabel, true)
    check('it.selectedLeading', rows[0].leadingPadding, 14)
    check('it.selectedTrailing', rows[0].trailingPadding, 16)
    check('it.unselectedHidesLabel', rows[1].showsLabel, false)
    check('it.unselectedPadding', rows[1].leadingPadding, 0)
    check('it.cameraDimmed', rows[4].opacity, INSPECTOR_TAB_UNAVAILABLE_OPACITY)
    check('it.frameFullOpacity', rows[0].opacity, 1)
  }
  {
    const rows = inspectorTabPresentations({
      selection: 'zoom',
      hoveredTab: 'zoom',
      isCropping: true,
      cameraAvailable: true,
      audioAvailable: true,
      cursorAvailable: true,
    })
    check('it.croppingOpacity', rows[0].opacity, INSPECTOR_TAB_BAR_DISABLED_OPACITY)
    check('it.croppingDimmedUnavailable', rows[4].opacity, INSPECTOR_TAB_BAR_DISABLED_OPACITY)
    // 选中页签不算 hover（选中态已由胶囊表达）
    check('it.selectedNotHovered', rows[2].hovered, false)
  }
  {
    const rows = inspectorTabPresentations({
      selection: 'frame',
      hoveredTab: 'zoom',
      isCropping: false,
      cameraAvailable: true,
      audioAvailable: true,
      cursorAvailable: true,
    })
    check('it.hoveredOther', rows[2].hovered, true)
    check('it.hoverKeepsLabelOff', rows[2].showsLabel, false)
  }
  check('it.selectChanges', inspectorTabSelectionChanges('frame', 'zoom'), true)
  check('it.selectSame', inspectorTabSelectionChanges('frame', 'frame'), false)

  // ---------------------------------------- WindowAppearanceTransition.swift
  check('wt.appearanceDuration', APPEARANCE_CROSSFADE_DURATION, 0.34)
  check('wt.crossfadeDuration', WINDOW_CROSSFADE_DURATION, 0.26)
  check('wt.snapshotDelay', SNAPSHOT_FADE_DELAY, 0.05)
  check('wt.timing', CROSSFADE_TIMING.join(','), '0.4,0,0.2,1')
  check('wt.noHitTesting', SNAPSHOT_ACCEPTS_HIT_TESTING, false)
  check('wt.serverCaptureOption', WINDOW_SERVER_CAPTURE_ARGUMENTS.windowListOption, 8)
  {
    const base = {
      previousAppearance: 'dark', nextAppearance: 'light',
      applicationActive: true, applicationHidden: false,
      windowVisible: true, windowMiniaturized: false, windowOccluded: false,
      reduceMotion: false,
    }
    check('wt.changedAnimates', appearanceTransitionPlan(base).animate, true)
    check('wt.changedDuration', appearanceTransitionPlan(base).duration, 0.34)
    check('wt.sameAppearance', appearanceTransitionPlan({ ...base, nextAppearance: 'dark' }).animate, false)
    check('wt.occludedSkips', appearanceTransitionPlan({ ...base, windowOccluded: true }).animate, false)
    check('wt.miniaturizedSkips', appearanceTransitionPlan({ ...base, windowMiniaturized: true }).animate, false)
    check('wt.inactiveSkips', appearanceTransitionPlan({ ...base, applicationActive: false }).animate, false)
    check('wt.reduceMotionSkips', appearanceTransitionPlan({ ...base, reduceMotion: true }).animate, false)
    check('wt.alwaysApplies', appearanceTransitionPlan({ ...base, reduceMotion: true }).applyAppearance, true)
  }
  {
    const base = {
      hasWindow: true, hasContentView: true, windowVisible: true, windowOccluded: false,
      reduceMotion: false, boundsWidth: 800, boundsHeight: 600,
      windowServerImageAvailable: true, bitmapRepresentationAvailable: true,
    }
    check('wt.serverSnapshot', crossfadePlan(base).mode, 'snapshotWindowServer')
    check('wt.redrawFallback', crossfadePlan({ ...base, windowServerImageAvailable: false }).mode, 'snapshotRedraw')
    check('wt.noImage', crossfadePlan({ ...base, windowServerImageAvailable: false, bitmapRepresentationAvailable: false }).mode, 'directChange')
    check('wt.noWindow', crossfadePlan({ ...base, hasWindow: false }).mode, 'directChange')
    check('wt.hiddenWindow', crossfadePlan({ ...base, windowVisible: false }).mode, 'directChange')
    check('wt.occludedWindow', crossfadePlan({ ...base, windowOccluded: true }).mode, 'directChange')
    check('wt.reduceMotionDirect', crossfadePlan({ ...base, reduceMotion: true }).mode, 'directChange')
    check('wt.tinyWindow', crossfadePlan({ ...base, boundsWidth: 1 }).mode, 'directChange')
    check('wt.planDelay', crossfadePlan(base).delay, 0.05)
    check('wt.planDuration', crossfadePlan(base).duration, 0.26)
    check('wt.customDuration', crossfadePlan(base, 0.34).duration, 0.34)
    check('wt.directNoDelay', crossfadePlan({ ...base, reduceMotion: true }).delay, 0)
  }

}

await runInspectorAndChromeBatch()

async function runRecordingShellBatch() {
  // ========== 10 文件 / 1,255 行：录制标记 / 保存徽章 / 工程工作区 / 设备解析 /
  //            摄像头节奏 / 画面预览 / 录制条交互 / 快捷键表 / 工程替换 / 片段外观
  const {
    MARKER_BOOKMARK_GLYPH_WIDTH, MARKER_BOOKMARK_HIT_WIDTH, MARKER_BOOKMARK_RULER_INSET,
    MARKER_BOOKMARK_RGB, MARKER_SCROLL_MARGIN, MARKER_SCROLL_CENTER_FRACTION,
    recordingMarkerTimestamp, makeEditorRecordingMarker, visibleRecordingMarkerIndices,
    recordingMarkerOffsetX, recordingMarkerRulerHidden, recordingMarkerScrollPlan,
    recordingMarkerHelpText, RECORDING_MARKER_MENU_TEXT,
    editorPersistenceBadgeState, EDITOR_PERSISTENCE_TITLES, EDITOR_PERSISTENCE_ACCESSIBILITY,
    EDITOR_PERSISTENCE_IDENTIFIERS, EDITOR_PERSISTENCE_BADGE_METRICS,
    EDITOR_PERSISTENCE_BADGE_COLORS, EDITOR_SAVE_DOT, editorSaveDotFrame,
    editorPersistenceMarker,
    ProjectWorkspace,
    captureInputDeviceRequest, captureInputDeviceRequestRole, captureInputDeviceRequestedUniqueID,
    CAPTURE_DEVICE_ERROR_MESSAGES, captureDeviceResolutionErrorMessage,
    CaptureInputDeviceResolutionError, resolveCaptureInputDevice, CAPTURE_INPUT_DEVICE_ROLES,
    CAMERA_CADENCE_WINDOW_CAPACITY, CAMERA_CADENCE_MINIMUM_SAMPLES, CAMERA_CADENCE_FPS_DELTA,
    RollingHostTimeWindow, CameraRuntimeFormatMonitor, fourCC,
    FRAME_PREVIEW_HEIGHT, FRAME_PREVIEW_CHROME_BAR_HEIGHT, FRAME_PREVIEW_DEVICE_BEZEL,
    FRAME_PREVIEW_MINIMUM_CONTENT_SIDE, FRAME_PREVIEW_TRAFFIC_LIGHTS,
    framePreviewIsDark, framePreviewScreenGeometry, framePreviewScreenPosition,
    framePreviewWallpaperBlur, framePreviewAddressBarColor, framePreviewChromeBarBackground,
    DRAG_GRIP_WIDTH, DRAG_GRIP_HEIGHT, DRAG_GRIP_DOT_DIAMETER, DRAG_GRIP_DOTS_PER_COLUMN,
    DRAG_GRIP_ACCESSIBILITY_IDENTIFIER, DRAG_GRIP_LABEL,
    panelPointerDecision, roundedRectContains, PANEL_POINTER_EVENTS, panelPointerMonitorAction,
    ISLAND_INTERACTION_VIEW_ACCEPTS_HIT_TEST, RECORDER_HOSTING_ACCEPTS_FIRST_MOUSE,
    EDITOR_SHORTCUT_GROUPS, SHORTCUT_KEY_COLUMN_MINIMUM, SHORTCUT_KEY_COLUMN_PADDING,
    SHORTCUT_PANEL_EXPLANATION_WIDTH, SHORTCUT_PANEL_HEIGHT, SHORTCUT_KEYCAP,
    shortcutKeyColumnWidth, shortcutPanelWidth, shortcutEntryCount, SHORTCUT_PANEL_TEXT,
    EDITOR_BUSY_MESSAGE, projectSaveFailureMessage, canCrossSaveBarrier, openProjectDecision,
    phaseObservationAction, saveBarrierOutcome, restoreEditorState,
    resolveTimelineClipEmphasis, timelineClipShowsHandles, timelineClipEmphasisMetrics,
    timelineClipSurface, primaryTimelineSurface, timelineClipChromeStyle,
    TIMELINE_CLIP_CHROME_ANIMATION, TIMELINE_CLIP_CHROME_HIT_TESTING,
  } = m

  // ------------------------------------- EditorTimelineRecordingMarkers.swift
  check('mk.glyph', `${MARKER_BOOKMARK_GLYPH_WIDTH}x${MARKER_BOOKMARK_HIT_WIDTH}`, '8x18')
  check('mk.rulerInset', MARKER_BOOKMARK_RULER_INSET, 21)
  check('mk.rgb', `${MARKER_BOOKMARK_RGB.red}/${MARKER_BOOKMARK_RGB.green}/${MARKER_BOOKMARK_RGB.blue}`, '0.65/0.47/0.22')
  check('mk.menuSeek', RECORDING_MARKER_MENU_TEXT.seek, '跳转到标记')
  check('mk.menuRemove', RECORDING_MARKER_MENU_TEXT.remove, '删除录制标记')
  check('mk.ts.zero', recordingMarkerTimestamp(0), '00:00.00')
  check('mk.ts.frac', recordingMarkerTimestamp(1.239), '00:01.23')
  check('mk.ts.minute', recordingMarkerTimestamp(65.5), '01:05.50')
  check('mk.ts.negative', recordingMarkerTimestamp(-3), '00:00.00')
  check('mk.ts.long', recordingMarkerTimestamp(6000), '100:00.00')
  {
    const marker = makeEditorRecordingMarker({ id: 'm1', number: 3 }, 12.34)
    check('mk.label', marker.label, '标记 3')
    check('mk.timestamp', marker.timestamp, '00:12.34')
    check('mk.idKept', marker.id, 'm1')
    check('mk.help', recordingMarkerHelpText(marker, (t) => `t${t}`), '标记 3 · t12.34')
  }
  check(
    'mk.visibleIndices',
    visibleRecordingMarkerIndices([{ outputTime: 1 }, { outputTime: 5 }, { outputTime: 9 }], { lower: 2, upper: 9 }).join(','),
    '1,2'
  )
  check('mk.offset', recordingMarkerOffsetX({ outputTime: 5, duration: 10, width: 200 }), 91)
  check('mk.offsetZeroDuration', recordingMarkerOffsetX({ outputTime: 5, duration: 0, width: 200 }), 999991)
  check('mk.hiddenRestore', recordingMarkerRulerHidden({ isRestoreCutMode: true, hasTrimDraft: false, hasReorderDraft: false }), true)
  check('mk.hiddenTrim', recordingMarkerRulerHidden({ isRestoreCutMode: false, hasTrimDraft: true, hasReorderDraft: false }), true)
  check('mk.hiddenReorder', recordingMarkerRulerHidden({ isRestoreCutMode: false, hasTrimDraft: false, hasReorderDraft: true }), true)
  check('mk.visibleNormal', recordingMarkerRulerHidden({ isRestoreCutMode: false, hasTrimDraft: false, hasReorderDraft: false }), false)
  {
    const visible = recordingMarkerScrollPlan({
      outputTime: 5, timelineDuration: 10, timelineContentWidth: 1000,
      viewportMinX: 400, viewportMaxX: 900, viewportWidth: 500, documentWidth: 1000,
    })
    check('mk.noScrollWhenVisible', visible.scrolls, false)
    const left = recordingMarkerScrollPlan({
      outputTime: 1, timelineDuration: 10, timelineContentWidth: 1000,
      viewportMinX: 400, viewportMaxX: 900, viewportWidth: 500, documentWidth: 1000,
    })
    check('mk.scrollLeft', left.scrolls, true)
    check('mk.scrollLeftClamped', left.targetX, 0)
    const right = recordingMarkerScrollPlan({
      outputTime: 9, timelineDuration: 10, timelineContentWidth: 1000,
      viewportMinX: 400, viewportMaxX: 900, viewportWidth: 500, documentWidth: 1000,
    })
    check('mk.scrollRight', right.targetX, 500)
    check('mk.margin', MARKER_SCROLL_MARGIN, 24)
    check('mk.centerFraction', MARKER_SCROLL_CENTER_FRACTION, 0.4)
  }

  // ---------------------------------------- EditorPersistenceIndicator.swift
  check('pi.stateFailed', editorPersistenceBadgeState({ status: 'failed', hasDraft: false }), 'failed')
  check('pi.stateSaving', editorPersistenceBadgeState({ status: 'saving', hasDraft: false }), 'saving')
  check('pi.stateEditing', editorPersistenceBadgeState({ status: 'clean', hasDraft: true }), 'editing')
  check('pi.stateSaved', editorPersistenceBadgeState({ status: 'clean', hasDraft: false }), 'saved')
  check('pi.titles', Object.values(EDITOR_PERSISTENCE_TITLES).join('/'), '已保存/正在保存/编辑中/保存失败')
  check('pi.a11y', EDITOR_PERSISTENCE_ACCESSIBILITY.failed, '查看自动保存失败原因')
  check('pi.ids', EDITOR_PERSISTENCE_IDENTIFIERS.editing, 'editor.persistence.editing')
  check('pi.metrics', `${EDITOR_PERSISTENCE_BADGE_METRICS.height}/${EDITOR_PERSISTENCE_BADGE_METRICS.markerSize}/${EDITOR_PERSISTENCE_BADGE_METRICS.spacing}`, '26/12/7')
  check('pi.colors', EDITOR_PERSISTENCE_BADGE_COLORS.failedFillOpacity, 0.1)
  check('pi.markers', ['saved', 'saving', 'editing', 'failed'].map(editorPersistenceMarker).join(','), 'check,progressDot,pencil,warning')
  {
    const rest = editorSaveDotFrame(0, false)
    check('pi.dotRestScale', rest.scale, EDITOR_SAVE_DOT.minScale)
    check('pi.dotRestOpacity', rest.opacity, EDITOR_SAVE_DOT.minOpacity)
    const peak = editorSaveDotFrame(EDITOR_SAVE_DOT.period, false)
    check('pi.dotPeakScale', peak.scale, 1)
    const back = editorSaveDotFrame(EDITOR_SAVE_DOT.period * 2, false)
    check('pi.dotBackScale', Math.round(back.scale * 1000) / 1000, 0.6)
    const still = editorSaveDotFrame(0.3, true)
    check('pi.dotReduceMotion', `${still.scale}/${still.opacity}`, '1/1')
  }

  // ---------------------------------------------------- ProjectWorkspace.swift
  {
    const scheduled = []
    const events = []
    const persistence = {
      session: null,
      isSaved: true,
      status: 'clean',
      scheduleAutosave: (project) => scheduled.push(project),
      activate: (session, saved) => events.push(`activate:${session.id}:${saved}`),
      flush: async () => ({ savedAt: 7 }),
      move: async () => null,
      moveAndInvalidate: async () => null,
      flushAndInvalidate: async () => null,
      invalidateCurrentSession: async () => null,
    }
    const document = { project: { name: 'p' } }
    const workspace = new ProjectWorkspace(document, persistence)
    check('pw.initialSaved', workspace.isSaved, true)
    check('pw.initialStatus', workspace.status, 'clean')
    const snapshot = { name: 'q' }
    workspace.notifyProjectChanged(snapshot)
    workspace.notifyProjectChanged(snapshot)
    check('pw.autosaveOncePerProject', scheduled.length, 1)
    workspace.notifyProjectChanged({ name: 'r' })
    check('pw.autosaveOnNewSnapshot', scheduled.length, 2)
    workspace.activate({ id: 's1' }, false)
    check('pw.activateForwarded', events.join(','), 'activate:s1:false')
    const receipt = await workspace.flush({ name: 'q' })
    check('pw.flushReceipt', receipt.savedAt, 7)
    const invalidated = await workspace.invalidateCurrentSession()
    check('pw.invalidateNull', invalidated, null)
  }

  // ------------------------------------------------ CaptureDeviceResolution.swift
  check('cdr.roles', CAPTURE_INPUT_DEVICE_ROLES.join(','), 'camera,microphone,iosDevice')
  {
    const automatic = captureInputDeviceRequest('camera', null)
    check('cdr.automaticKind', automatic.kind, 'automatic')
    check('cdr.automaticRole', captureInputDeviceRequestRole(automatic), 'camera')
    check('cdr.automaticId', captureInputDeviceRequestedUniqueID(automatic), null)
    const exact = captureInputDeviceRequest('microphone', '')
    check('cdr.emptyStringIsExact', exact.kind, 'exact')
    check('cdr.exactId', captureInputDeviceRequestedUniqueID(exact), '')
  }
  check('cdr.msgCameraAuto', captureDeviceResolutionErrorMessage('camera', null), CAPTURE_DEVICE_ERROR_MESSAGES.cameraAutomatic)
  check('cdr.msgCameraExact', captureDeviceResolutionErrorMessage('camera', 'abc'), CAPTURE_DEVICE_ERROR_MESSAGES.cameraExact)
  check('cdr.msgMicAuto', captureDeviceResolutionErrorMessage('microphone', null), '没有找到可用的麦克风。')
  check('cdr.msgMicExact', captureDeviceResolutionErrorMessage('microphone', 'abc'), '所选麦克风已断开或不可用，请重新选择。')
  check('cdr.msgIosAuto', captureDeviceResolutionErrorMessage('iosDevice', null), '请先选择要录制的 iPhone 或 iPad。')
  check('cdr.msgIosExact', captureDeviceResolutionErrorMessage('iosDevice', 'abc'), '所选 iPhone 或 iPad 已断开或不可用，请重新选择。')
  {
    const error = new CaptureInputDeviceResolutionError('camera', 'abc')
    check('cdr.errorKind', error.info.kind, 'cameraUnavailable')
    check('cdr.errorMessage', error.message, CAPTURE_DEVICE_ERROR_MESSAGES.cameraExact)
    check('cdr.errorRequested', error.info.requestedUniqueID, 'abc')
  }
  {
    const candidates = [
      { role: 'camera', uniqueID: 'cam-1', localizedName: '内建摄像头' },
      { role: 'microphone', uniqueID: 'mic-1', localizedName: '内建麦克风' },
      { role: 'iosDevice', uniqueID: 'ios-1', localizedName: 'iPhone' },
    ]
    const exact = resolveCaptureInputDevice({
      request: captureInputDeviceRequest('camera', 'cam-1'), candidates, defaultUniqueID: null,
    })
    check('cdr.exactFound', exact.ok, true)
    check('cdr.exactName', exact.device.localizedName, '内建摄像头')
    // 同名 ID 但角色不同 → 必须失败（角色是身份的一部分）
    const wrongRole = resolveCaptureInputDevice({
      request: captureInputDeviceRequest('camera', 'mic-1'), candidates, defaultUniqueID: null,
    })
    check('cdr.roleMismatch', wrongRole.ok, false)
    check('cdr.roleMismatchKind', wrongRole.error.kind, 'cameraUnavailable')
    const automatic = resolveCaptureInputDevice({
      request: captureInputDeviceRequest('camera', null), candidates, defaultUniqueID: 'cam-1',
    })
    check('cdr.automaticDefault', automatic.ok, true)
    const noDefault = resolveCaptureInputDevice({
      request: captureInputDeviceRequest('camera', null), candidates, defaultUniqueID: null,
    })
    check('cdr.automaticNoDefault', noDefault.ok, false)
    const defaultIsOtherRole = resolveCaptureInputDevice({
      request: captureInputDeviceRequest('microphone', null), candidates, defaultUniqueID: 'cam-1',
    })
    check('cdr.defaultRoleMismatch', defaultIsOtherRole.ok, false)
    // iOS 端点永不接受自动选择
    const iosAutomatic = resolveCaptureInputDevice({
      request: captureInputDeviceRequest('iosDevice', null), candidates, defaultUniqueID: 'ios-1',
    })
    check('cdr.iosNeverAutomatic', iosAutomatic.ok, false)
    check('cdr.iosMessage', iosAutomatic.error.message, CAPTURE_DEVICE_ERROR_MESSAGES.iosAutomatic)
    const iosExact = resolveCaptureInputDevice({
      request: captureInputDeviceRequest('iosDevice', 'ios-1'), candidates, defaultUniqueID: null,
    })
    check('cdr.iosExactWorks', iosExact.ok, true)
  }

  // ------------------------------------------------- CameraRuntimeFormatMonitor.swift
  check('cf.capacity', CAMERA_CADENCE_WINDOW_CAPACITY, 31)
  check('cf.minimumSamples', CAMERA_CADENCE_MINIMUM_SAMPLES, 8)
  check('cf.fpsDelta', CAMERA_CADENCE_FPS_DELTA, 0.5)
  {
    const window = new RollingHostTimeWindow(3)
    window.append(1); window.append(2); window.append(3)
    check('cf.windowCount', window.count, 3)
    check('cf.windowFirst', window.first, 1)
    check('cf.windowLast', window.last, 3)
    window.append(4)
    check('cf.windowWrappedFirst', window.first, 2)
    check('cf.windowWrappedLast', window.last, 4)
    window.reset()
    check('cf.windowReset', window.count, 0)
    check('cf.windowResetFirst', window.first, null)
    const guarded = new RollingHostTimeWindow(0)
    check('cf.windowCapacityFloor', guarded.capacity, 1)
  }
  {
    const layout = { isStructurallyValid: true, width: 1920, height: 1080, pixelFormat: 0x42475241, planeCount: 1, bytesPerRow: 7680 }
    const monitor = new CameraRuntimeFormatMonitor()
    check('cf.invalidLayout', monitor.observe({ layout: { ...layout, isStructurallyValid: false }, hostTime: 0, deliveredDuration: 1 / 30 }), null)
    check('cf.nonFiniteTime', monitor.observe({ layout, hostTime: NaN, deliveredDuration: 1 / 30 }), null)
    const first = monitor.observe({ layout, hostTime: 0, deliveredDuration: 1 / 30 })
    check('cf.firstReportFps', first.framesPerSecond, 30)
    check('cf.firstReportWidth', first.width, 1920)
    const suppressed = monitor.observe({ layout, hostTime: 0.2, deliveredDuration: 1 / 30.2 })
    check('cf.suppressedWithinSecond', suppressed, null)
    const cadenceChanged = monitor.observe({ layout, hostTime: 1.5, deliveredDuration: 1 / 29.4 })
    check('cf.reportedAfterInterval', cadenceChanged !== null, true)
    const dimsChanged = monitor.observe({
      layout: { ...layout, width: 1280, height: 720 }, hostTime: 1.6, deliveredDuration: 1 / 29.4,
    })
    check('cf.dimensionsReportImmediately', dimsChanged.width, 1280)
    check('cf.logLine', monitor.logLine({ width: 1280, height: 720, framesPerSecond: 29.4 }, layout).includes('pixelFormat=BGRA'), true)
    monitor.reset()
    const afterReset = monitor.observe({ layout, hostTime: 9, deliveredDuration: 1 / 60 })
    check('cf.reportsAgainAfterReset', afterReset.framesPerSecond, 60)
  }
  {
    // 窗口估算：样本自身时长无效时用 8 个主机时间点算
    const layout = { isStructurallyValid: true, width: 640, height: 480, pixelFormat: 0x42475241, planeCount: 1, bytesPerRow: 2560 }
    const monitor = new CameraRuntimeFormatMonitor()
    let last = null
    for (let i = 0; i < 8; i += 1) {
      last = monitor.observe({ layout, hostTime: i / 30, deliveredDuration: 0 })
    }
    check('cf.windowFps', last.framesPerSecond, 30)
    check('cf.windowWidth', last.width, 640)
  }
  check('cf.fourCCPrintable', fourCC(0x42475241), 'BGRA')
  check('cf.fourCCFallback', fourCC(1), '0x00000001')

  // ------------------------------------------------------- EditorFramePreview.swift
  check('fp.height', FRAME_PREVIEW_HEIGHT, 146)
  check('fp.barHeight', FRAME_PREVIEW_CHROME_BAR_HEIGHT, 11)
  check('fp.bezel', FRAME_PREVIEW_DEVICE_BEZEL, 4.5)
  check('fp.minimumContent', FRAME_PREVIEW_MINIMUM_CONTENT_SIDE, 20)
  check('fp.trafficLights', FRAME_PREVIEW_TRAFFIC_LIGHTS.length, 3)
  check('fp.darkWindow', framePreviewIsDark('windowDark'), true)
  check('fp.darkBrowser', framePreviewIsDark('browserDark'), true)
  check('fp.lightBrowser', framePreviewIsDark('browserLight'), false)
  check('fp.deviceNotDark', framePreviewIsDark('devicePhone'), false)
  {
    const geometry = framePreviewScreenGeometry({
      stageWidth: 400, stageHeight: 146,
      canvas: { padding: 40, cornerRadius: 24, borderWidth: 20, shadowStrength: 0.28, screenFrame: 'none', screenFrameScale: 1 },
      baseWidth: 320, baseHeight: 180,
    })
    check('fp.margin', Math.round(geometry.margin * 1000) / 1000, 18.218)
    check('fp.noneBar', geometry.bar, 0)
    check('fp.noneBezel', geometry.bezel, 0)
    check('fp.noneScale', geometry.scale, 1)
    check('fp.contentWidth', geometry.contentWidth, 320)
    check('fp.contentHeight', Math.round(geometry.contentHeight * 100) / 100, 109.56)
    check('fp.contentRadius', Math.round(geometry.contentRadius * 100) / 100, 4.35)
    check('fp.outerRadiusNone', Math.round(geometry.outerRadius * 100) / 100, 4.35)
    check('fp.borderWidth', geometry.borderWidth, 6)
    check('fp.shadow', Math.round(geometry.shadowOpacity * 1000) / 1000, 0.292)
    check('fp.insetRadiusNone', Math.round(geometry.contentInsetRadius * 100) / 100, 4.35)
  }
  {
    const geometry = framePreviewScreenGeometry({
      stageWidth: 400, stageHeight: 146,
      canvas: { padding: 40, cornerRadius: 24, borderWidth: 20, shadowStrength: 0.28, screenFrame: 'browserLight', screenFrameScale: 2 },
      baseWidth: 320, baseHeight: 100,
    })
    check('fp.browserBar', geometry.bar, 11)
    check('fp.scaleClamped', geometry.scale, 1.6)
    check('fp.browserOuterRadius', geometry.outerRadius, 6)
    check('fp.browserInsetRadius', geometry.contentInsetRadius, 0)
    check('fp.availableHeight', Math.round(geometry.availableHeight * 100) / 100, 98.56)
  }
  {
    const geometry = framePreviewScreenGeometry({
      stageWidth: 300, stageHeight: 200,
      canvas: { padding: 0, cornerRadius: 0, borderWidth: 0, shadowStrength: 0, screenFrame: 'devicePhone', screenFrameScale: 0.1, screenFrameContentCornerRadius: 40 },
      baseWidth: 100, baseHeight: 200,
    })
    check('fp.deviceBezel', geometry.bezel, 4.5)
    check('fp.deviceScaleFloor', geometry.scale, 0.6)
    check('fp.deviceOuterRadius', geometry.outerRadius, 13.5)
    check('fp.deviceInsetRadius', geometry.contentInsetRadius, 3)
    check('fp.marginBase', Math.round(geometry.margin * 1000) / 1000, 14)
    check('fp.zeroShadow', geometry.shadowOpacity, 0.18)
  }
  {
    const position = framePreviewScreenPosition({
      stageWidth: 400, stageHeight: 146, totalWidth: 320, totalHeight: 110,
      contentPosition: { x: 0.5, y: 0.5 },
    })
    check('fp.positionX', position.x, 200)
    check('fp.positionY', position.y, 73)
    const corner = framePreviewScreenPosition({
      stageWidth: 400, stageHeight: 146, totalWidth: 320, totalHeight: 110,
      contentPosition: { x: 1, y: 1 },
    })
    check('fp.positionCornerX', corner.x, 240)
    check('fp.positionCornerY', corner.y, 91)
    const overflow = framePreviewScreenPosition({
      stageWidth: 100, stageHeight: 100, totalWidth: 320, totalHeight: 110,
      contentPosition: { x: 1, y: 1 },
    })
    check('fp.positionNoFreeSpace', `${overflow.x}/${overflow.y}`, '160/55')
  }
  check('fp.blur', framePreviewWallpaperBlur(40), 10)
  check('fp.blurClamped', framePreviewWallpaperBlur(400), 10)
  check('fp.blurZero', framePreviewWallpaperBlur(-5), 0)
  check('fp.addressDark', framePreviewAddressBarColor(true).opacity, 0.12)
  check('fp.addressLight', framePreviewAddressBarColor(false).opacity, 0.07)
  check('fp.chromeDark', framePreviewChromeBarBackground(true), 0.17)
  check('fp.chromeLight', framePreviewChromeBarBackground(false), 0.96)

  // --------------------------------------------------- RecorderPanelInteraction.swift
  check('rp.grip', `${DRAG_GRIP_WIDTH}x${DRAG_GRIP_HEIGHT}`, '22x40')
  check('rp.gripDot', DRAG_GRIP_DOT_DIAMETER, 2)
  check('rp.gripDots', DRAG_GRIP_DOTS_PER_COLUMN * 2, 6)
  check('rp.gripId', DRAG_GRIP_ACCESSIBILITY_IDENTIFIER, 'recorder.window-drag-grip')
  check('rp.gripLabel', DRAG_GRIP_LABEL, '拖动录制条')
  check('rp.events', PANEL_POINTER_EVENTS.join(','), 'mouseMoved,leftMouseUp,rightMouseUp,otherMouseUp')
  check('rp.islandNoHitTest', ISLAND_INTERACTION_VIEW_ACCEPTS_HIT_TEST, false)
  check('rp.hostingFirstMouse', RECORDER_HOSTING_ACCEPTS_FIRST_MOUSE, true)
  check(
    'rp.monitorInstall',
    panelPointerMonitorAction({ enabled: true, hasLocalMonitor: false, hasGlobalMonitor: false }),
    'install'
  )
  check(
    'rp.monitorRefresh',
    panelPointerMonitorAction({ enabled: true, hasLocalMonitor: true, hasGlobalMonitor: true }),
    'refresh'
  )
  check(
    'rp.monitorRemove',
    panelPointerMonitorAction({ enabled: false, hasLocalMonitor: true, hasGlobalMonitor: true }),
    'remove'
  )
  {
    const island = { x: 0, y: 0, width: 100, height: 100 }
    const base = {
      enabled: true, hasIslandView: true, islandBelongsToWindow: true,
      pressedMouseButtons: 0, pointer: { x: 50, y: 50 }, island,
    }
    check('rp.inside', panelPointerDecision(base), 'accept')
    check('rp.outside', panelPointerDecision({ ...base, pointer: { x: 150, y: 50 } }), 'ignore')
    // 圆角矩形的角上：矩形内但圆外
    check('rp.cornerRejected', panelPointerDecision({ ...base, pointer: { x: 1, y: 1 } }), 'ignore')
    check('rp.pressedKeeps', panelPointerDecision({ ...base, pressedMouseButtons: 1, pointer: { x: 500, y: 500 } }), 'keep')
    check('rp.disabled', panelPointerDecision({ ...base, enabled: false }), 'ignore')
    check('rp.noIsland', panelPointerDecision({ ...base, hasIslandView: false }), 'ignore')
    check('rp.otherWindow', panelPointerDecision({ ...base, islandBelongsToWindow: false }), 'ignore')
    check('rp.noPointer', panelPointerDecision({ ...base, pointer: null }), 'ignore')
    check('rp.rectContains', roundedRectContains(island, 50, { x: 50, y: 0 }), true)
    check('rp.rectEdge', roundedRectContains(island, 50, { x: 50, y: 101 }), false)
    check('rp.zeroRadius', roundedRectContains(island, 0, { x: 99, y: 99 }), true)
  }

  // ------------------------------------------------- EditorShortcutCheatsheet.swift
  check('sk.groups', EDITOR_SHORTCUT_GROUPS.map((g) => g.title).join('/'), '播放与浏览/剪辑/运镜与轨道/通用')
  check('sk.entryCount', shortcutEntryCount(), 26)
  check('sk.minimumColumn', SHORTCUT_KEY_COLUMN_MINIMUM, 96)
  check('sk.columnPadding', SHORTCUT_KEY_COLUMN_PADDING, 16)
  check('sk.panelHeight', SHORTCUT_PANEL_HEIGHT, 480)
  check('sk.panelWidth', shortcutPanelWidth(116), 460)
  check('sk.panelExplanation', SHORTCUT_PANEL_EXPLANATION_WIDTH, 344)
  check('sk.keycapRadius', SHORTCUT_KEYCAP.cornerRadius, 6)
  check('sk.keycapStroke', SHORTCUT_KEYCAP.strokeOpacity, 0.12)
  check('sk.title', SHORTCUT_PANEL_TEXT.title, '快捷键速查')
  check('sk.closeA11y', SHORTCUT_PANEL_TEXT.closeAccessibility, '关闭快捷键速查')
  check('sk.widthFromMeasure', shortcutKeyColumnWidth(() => 100), 116)
  check('sk.widthFloor', shortcutKeyColumnWidth(() => 10), 96)
  check('sk.widthCeil', shortcutKeyColumnWidth(() => 87), 103)
  check(
    'sk.widthFromTable',
    shortcutKeyColumnWidth((text) => text.length * 7),
    107
  )
  check(
    'sk.entriesHaveKeys',
    EDITOR_SHORTCUT_GROUPS.every((group) => group.entries.every((entry) => entry.keys.length > 0 && entry.action.length > 0)),
    true
  )

  // ----------------------------------------------------- RecordingProjectEditor.swift
  check('rpe.busy', EDITOR_BUSY_MESSAGE, '请先完成当前项目的打开、保存或导出操作。')
  check('rpe.saveFailure', projectSaveFailureMessage('磁盘已满'), '保存项目失败：磁盘已满')
  {
    const idle = { phase: 'editor', isExporting: false, isMediaExchangeRunning: false, hasSession: true }
    check('rpe.barrierOk', canCrossSaveBarrier({ isCrossingSaveBarrier: false, model: idle }), true)
    check('rpe.barrierNoModel', canCrossSaveBarrier({ isCrossingSaveBarrier: false, model: null }), false)
    check('rpe.barrierCrossing', canCrossSaveBarrier({ isCrossingSaveBarrier: true, model: idle }), false)
    check('rpe.barrierExporting', canCrossSaveBarrier({ isCrossingSaveBarrier: false, model: { ...idle, isExporting: true } }), false)
    check('rpe.barrierExchanging', canCrossSaveBarrier({ isCrossingSaveBarrier: false, model: { ...idle, isMediaExchangeRunning: true } }), false)
    check('rpe.barrierNoSession', canCrossSaveBarrier({ isCrossingSaveBarrier: false, model: { ...idle, hasSession: false } }), false)
    check('rpe.barrierFinishing', canCrossSaveBarrier({ isCrossingSaveBarrier: false, model: { ...idle, phase: 'finishing' } }), false)
  }
  {
    check('rpe.openCrossing', openProjectDecision({ isCrossingSaveBarrier: true, hasModel: true, model: null }).kind, 'ignore')
    check('rpe.openFresh', openProjectDecision({ isCrossingSaveBarrier: false, hasModel: false, model: null }).kind, 'createModel')
    const idle = { phase: 'editor', isExporting: false, isMediaExchangeRunning: false, hasSession: true }
    check('rpe.openReuse', openProjectDecision({ isCrossingSaveBarrier: false, hasModel: true, model: idle }).kind, 'reuseModel')
    const busy = openProjectDecision({
      isCrossingSaveBarrier: false, hasModel: true,
      model: { ...idle, isExporting: true },
    })
    check('rpe.openReject', busy.kind, 'reject')
    check('rpe.openRejectMessage', busy.message, EDITOR_BUSY_MESSAGE)
  }
  check(
    'rpe.observeNotCurrent',
    phaseObservationAction({ isCurrentModel: false, phase: 'setup' }).kind,
    'notifyOnly'
  )
  check(
    'rpe.observeSetupError',
    phaseObservationAction({ isCurrentModel: true, phase: 'setup', errorMessage: '坏文件' }).kind,
    'releaseWithError'
  )
  check(
    'rpe.observeSetupSilent',
    phaseObservationAction({ isCurrentModel: true, phase: 'setup' }).kind,
    'release'
  )
  check(
    'rpe.observeEditor',
    phaseObservationAction({ isCurrentModel: true, phase: 'editor' }).kind,
    'notifyOnly'
  )
  check('rpe.outcomeReplacement', saveBarrierOutcome({ purpose: 'replacement', flushReturnedReceipt: true }).action, 'closeProject')
  check('rpe.outcomeTermination', saveBarrierOutcome({ purpose: 'termination', flushReturnedReceipt: true }).action, 'stayOpen')
  {
    const failed = saveBarrierOutcome({ purpose: 'termination', flushReturnedReceipt: false })
    check('rpe.outcomeFailure', failed.ok, false)
    check('rpe.outcomeFailureMessage', failed.message, '保存项目失败：未能写入项目文件。')
    const withReason = saveBarrierOutcome({ purpose: 'termination', flushReturnedReceipt: false, failureReason: '只读卷' })
    check('rpe.outcomeFailureReason', withReason.message, '保存项目失败：只读卷')
  }
  {
    const restored = restoreEditorState('保存项目失败：x')
    check('rpe.restorePhase', restored.phase, 'editor')
    check('rpe.restoreStage', restored.transitionStage, 'idle')
    check('rpe.restoreMessage', restored.errorMessage, '保存项目失败：x')
  }

  // ------------------------------------------------ EditorTimelineClipChrome.swift
  check('tcl.resolveEditing', resolveTimelineClipEmphasis({ isEditing: true, isSelected: true, isHovered: true }), 'editing')
  check('tcl.resolveSelected', resolveTimelineClipEmphasis({ isEditing: false, isSelected: true, isHovered: true }), 'selected')
  check('tcl.resolveHovered', resolveTimelineClipEmphasis({ isEditing: false, isSelected: false, isHovered: true }), 'hovered')
  check('tcl.resolveIdle', resolveTimelineClipEmphasis({ isEditing: false, isSelected: false, isHovered: false }), 'idle')
  {
    const idle = timelineClipEmphasisMetrics('idle')
    check('tcl.idleStroke', `${idle.strokeOpacity}/${idle.strokeWidth}`, '0.08/0.65')
    check('tcl.idleHandles', idle.handleOpacity, 0)
    const editing = timelineClipEmphasisMetrics('editing')
    check('tcl.editingStroke', `${editing.strokeOpacity}/${editing.strokeWidth}`, '1/1.5')
    check('tcl.editingHandles', editing.handleOpacity, 1)
    const hovered = timelineClipEmphasisMetrics('hovered')
    check('tcl.hoveredTrackLight', hovered.trackLightFillOpacity, 0.34)
    check('tcl.selectedTrackDark', timelineClipEmphasisMetrics('selected').trackDarkFillOpacity, 0.4)
    check('tcl.primaryNeutral', timelineClipEmphasisMetrics('selected').primaryNeutralFillOpacity, 0.065)
  }
  check('tcl.handlesIdle', timelineClipShowsHandles('idle'), false)
  check('tcl.handlesHovered', timelineClipShowsHandles('hovered'), true)
  check('tcl.surfaceLight', timelineClipSurface('selected', 'light').opacity, 0.46)
  check('tcl.surfaceDark', timelineClipSurface('selected', 'dark').opacity, 0.4)
  check('tcl.surfaceSource', timelineClipSurface('idle', 'light').source, 'trackWash')
  check('tcl.primarySource', primaryTimelineSurface('editing').source, 'chrome')
  check('tcl.primaryOpacity', primaryTimelineSurface('editing').opacity, 0.07)
  {
    const tintHover = timelineClipChromeStyle({ emphasis: 'hovered', hasTint: true, hasSelectionRing: false })
    check('tcl.tintHoverOpacity', tintHover.opacity, 0.7)
    check('tcl.tintHoverWidth', tintHover.strokeWidth, 0.75)
    check('tcl.tintSource', tintHover.ringSource, 'tint')
    const noTintHover = timelineClipChromeStyle({ emphasis: 'hovered', hasTint: false, hasSelectionRing: false })
    check('tcl.noTintHoverOpacity', noTintHover.opacity, 0.2)
    const noTintIdle = timelineClipChromeStyle({ emphasis: 'idle', hasTint: false, hasSelectionRing: false })
    check('tcl.noTintIdleOpacity', noTintIdle.opacity, 0.1)
    check('tcl.defaultRing', noTintIdle.ringSource, 'defaultRing')
    const selectionOnly = timelineClipChromeStyle({ emphasis: 'idle', hasTint: false, hasSelectionRing: true })
    check('tcl.selectionRingSource', selectionOnly.ringSource, 'selectionTint')
    const selected = timelineClipChromeStyle({ emphasis: 'selected', hasTint: true, hasSelectionRing: true })
    check('tcl.selectedRing', `${selected.opacity}/${selected.strokeWidth}`, '1/1.5')
  }
  check('tcl.animation', `${TIMELINE_CLIP_CHROME_ANIMATION.kind}/${TIMELINE_CLIP_CHROME_ANIMATION.duration}`, 'easeOut/0.14')
  check('tcl.noHitTesting', TIMELINE_CLIP_CHROME_HIT_TESTING, false)

}

await runRecordingShellBatch()

async function runCapturePipelineBatch() {
  // ========== 6 文件 / 649 行：循环壁纸读取 / 输入开关 / 样本重定基 /
  //            摄像头格式配置 / 预览效果预热 / 轨道标签
  const {
    WALLPAPER_SAMPLE_TOLERANCE, wallpaperLoopPosition, wallpaperReaderResetRequired,
    wallpaperAdvanceIndex, LoopingWallpaperReader, wallpaperFallbackIndex,
    INPUT_TOGGLE_SPACING, INPUT_TOGGLE_MINIMUM_SPACER, INPUT_TOGGLE_FOCUS_RING_OPACITY,
    INPUT_TOGGLE_NATIVE_FOCUS_RING, INPUT_TOGGLE_LABEL_ACCESSIBILITY_HIDDEN,
    inputToggleIsOn, inputToggleFocusReport, inputToggleFocusCueVisible, inputToggleRowLayout,
    retimePath, adjustTiming, retimeSampleTimings,
    widestCadenceFormat, formatsMatchingDimensions, preferredFormatPlan, cameraFormatPlan,
    cameraFormatNeedsApply, cameraFormatFailureMessage, CAMERA_AUTOMATIC_CADENCE_FRAME_DURATIONS,
    cameraConfiguredLogLine,
    EFFECT_PREWARM_DELAY, EFFECT_PREWARM_SIGNATURE_LIMIT, EFFECT_PREWARM_MINIMUM_SIDE,
    EFFECT_PREWARM_MINIMUM_SCALE, EFFECT_PREWARM_TEXTURE, previewEffectPrewarmKey,
    previewEffectPrewarmKeyString, effectPrewarmIsCurrent, effectSignatureSetAction,
    previewDestinationScale,
    LANE_LABEL_ICON_SIZE, LANE_LABEL_TILE_SIZE, LANE_LABEL_TILE_RADIUS,
    LANE_LABEL_TILE_TINT_OPACITY, LANE_LABEL_SPACING, LANE_LABEL_HORIZONTAL_INSET,
    LANE_LABEL_COLLAPSED_INSET, LANE_HIDE_BUTTON_SIZE, LANE_ROW_DIVIDER_HEIGHT,
    TIMELINE_SWAP_IN_DELAY, LANE_LABEL_TEXT, laneLabelHorizontalPadding,
    laneHideButtonVisible, laneLabelShowsTitle, laneLabelUsesPrimaryText,
    laneRowDividerOpacity, laneTransitionSpec, timelineRowHeights,
  } = m

  // ---------------------------------- ExportLoopingWallpaperVideoReader.swift
  check('wl.tolerance', WALLPAPER_SAMPLE_TOLERANCE, 0.0005)
  {
    const position = wallpaperLoopPosition(2.5, 2)
    check('wl.loopIndex', position.loopIndex, 1)
    check('wl.localTime', position.localTime, 0.5)
    check('wl.zeroPosition', wallpaperLoopPosition(0, 2).loopIndex, 0)
    check('wl.nanClamped', wallpaperLoopPosition(NaN, 2).localTime, 0)
    check('wl.negativeClamped', wallpaperLoopPosition(-3, 2).loopIndex, 0)
  }
  check('wl.resetNoReader', wallpaperReaderResetRequired({ hasReader: false, loopIndex: 0, previousLoopIndex: -1, localTime: 0, currentLocalTime: -1 }), true)
  check('wl.noResetForward', wallpaperReaderResetRequired({ hasReader: true, loopIndex: 1, previousLoopIndex: 1, localTime: 0.5, currentLocalTime: 0.2 }), false)
  check('wl.resetOnLoopChange', wallpaperReaderResetRequired({ hasReader: true, loopIndex: 2, previousLoopIndex: 1, localTime: 0.1, currentLocalTime: 1.9 }), true)
  // 同一圈内回拖：必须重建，否则只能拿到后面的帧
  check('wl.resetOnRewind', wallpaperReaderResetRequired({ hasReader: true, loopIndex: 1, previousLoopIndex: 1, localTime: 0.2, currentLocalTime: 0.9 }), true)
  {
    const samples = [0, 1 / 30, 2 / 30, 3 / 30]
    check('wl.advanceFirst', wallpaperAdvanceIndex({ sampleTimes: samples, startOffset: 0, localTime: 0 }), 0)
    check('wl.advanceThird', wallpaperAdvanceIndex({ sampleTimes: samples, startOffset: 0, localTime: 0.071 }), 2)
    check('wl.advanceWithOffset', wallpaperAdvanceIndex({ sampleTimes: [10, 10.5, 11], startOffset: 10, localTime: 0.4 }), 0)
    check('wl.advanceNone', wallpaperAdvanceIndex({ sampleTimes: [5], startOffset: 0, localTime: 1 }), -1)
  }
  {
    let threw = null
    try {
      new LoopingWallpaperReader(0)
    } catch (error) {
      threw = error
    }
    check('wl.zeroDurationThrows', threw instanceof RangeError, true)
    check('wl.errorMessage', threw.message, 'unusableMediaRange')
    const reader = new LoopingWallpaperReader(2)
    const first = reader.plan(2.5)
    check('wl.firstPlanResets', first.reset, true)
    check('wl.firstPlanLoop', first.loopIndex, 1)
    const second = reader.plan(2.6)
    check('wl.forwardNoReset', second.reset, false)
    const rewind = reader.plan(0.2)
    check('wl.rewindResets', rewind.reset, true)
    check('wl.readerStateLoop', reader.state.loopIndex, 0)
    check('wl.failureMessage', LoopingWallpaperReader.failureMessage('背景素材'), '背景素材视频轨读取失败')
  }
  check('wl.fallbackKeep', wallpaperFallbackIndex({ hasCurrentFrame: true, hasNextSample: true }), 'keepCurrent')
  check('wl.fallbackNext', wallpaperFallbackIndex({ hasCurrentFrame: false, hasNextSample: true }), 'takeNext')
  check('wl.fallbackNone', wallpaperFallbackIndex({ hasCurrentFrame: false, hasNextSample: false }), 'none')

  // ------------------------------------------------- RecorderInputToggle.swift
  check('itg.spacing', INPUT_TOGGLE_SPACING, 8)
  check('itg.minimumSpacer', INPUT_TOGGLE_MINIMUM_SPACER, 8)
  check('itg.ringOpacity', INPUT_TOGGLE_FOCUS_RING_OPACITY, 0.4)
  check('itg.nativeRing', INPUT_TOGGLE_NATIVE_FOCUS_RING, 'none')
  check('itg.labelHidden', INPUT_TOGGLE_LABEL_ACCESSIBILITY_HIDDEN, true)
  check('itg.onState', inputToggleIsOn('on'), true)
  check('itg.offState', inputToggleIsOn('off'), false)
  check('itg.mixedState', inputToggleIsOn('mixed'), false)
  check('itg.focusReported', inputToggleFocusReport(true), true)
  check('itg.focusCue', inputToggleFocusCueVisible(true, true), true)
  check('itg.focusCueDisabled', inputToggleFocusCueVisible(true, false), false)
  {
    const layout = inputToggleRowLayout({ availableWidth: 200, switchWidth: 38 })
    check('itg.labelWidth', layout.labelWidth, 146)
    check('itg.switchWidth', layout.switchWidth, 38)
    const tight = inputToggleRowLayout({ availableWidth: 40, switchWidth: 38 })
    check('itg.tightFloors', tight.labelWidth, 8)
  }

  // ---------------------------------------------- SampleBufferTimeRetimer.swift
  check('rt.pathSkip', retimePath(0), 'skip')
  check('rt.pathSingle', retimePath(1), 'single')
  check('rt.pathMultiple', retimePath(3), 'multiple')
  {
    const entries = [{ duration: 0.1, presentationTime: 5, decodeTime: null }]
    check('rt.zeroOffsetUnchanged', retimeSampleTimings(entries, 0).kind, 'unchanged')
    check('rt.negativeOffsetUnchanged', retimeSampleTimings(entries, -2).kind, 'unchanged')
    check('rt.nanOffsetUnchanged', retimeSampleTimings(entries, NaN).kind, 'unchanged')
    check('rt.emptyUnchanged', retimeSampleTimings([], 3).kind, 'unchanged')
    const retimed = retimeSampleTimings(entries, 2)
    check('rt.retimed', retimed.kind, 'retimed')
    check('rt.presentationShifted', retimed.entries[0].presentationTime, 3)
    check('rt.decodeStaysInvalid', retimed.entries[0].decodeTime, null)
    check('rt.durationUntouched', retimed.entries[0].duration, 0.1)
    const adjusted = adjustTiming({ duration: null, presentationTime: 10, decodeTime: 9 }, 4)
    check('rt.adjustPresentation', adjusted.presentationTime, 6)
    check('rt.adjustDecode', adjusted.decodeTime, 5)
  }

  // --------------------------------------- CameraCaptureDeviceConfigurator.swift
  {
    const formats = [
      { width: 1920, height: 1080, frameRateMaximums: [30] },
      { width: 1920, height: 1080, frameRateMaximums: [60] },
      { width: 1920, height: 1080, frameRateMaximums: [60] },
    ]
    // 并列时保留先出现的（Swift 用严格小于）
    const widest = widestCadenceFormat(formats)
    check('cfg.widestTieKeepsFirst', widest.frameRateMaximums[0], 60)
    check('cfg.widestIndexTwo', formats.indexOf(widest), 1)
    check('cfg.widestEmpty', widestCadenceFormat([]), null)
  }
  {
    const formats = [
      { width: 1280, height: 720, frameRateMaximums: [30] },
      { width: 1280, height: 720, frameRateMaximums: [] },
      { width: 1920, height: 1080, frameRateMaximums: [30] },
    ]
    const matched = formatsMatchingDimensions(formats, { width: 1280, height: 720 })
    check('cfg.matchExcludesNoCadence', matched.length, 1)
    check('cfg.matchDimensions', matched[0].width, 1280)
    const none = formatsMatchingDimensions(formats, { width: 640, height: 480 })
    check('cfg.matchNone', none.length, 0)
  }
  {
    const formats = [
      { width: 1920, height: 1080, frameRateMaximums: [30] },
      { width: 1920, height: 1080, frameRateMaximums: [60] },
      { width: 1280, height: 720, frameRateMaximums: [60] },
    ]
    const plan = preferredFormatPlan({ formats, role: 'camera' })
    check('cfg.preferredApplies', plan.kind, 'apply')
    check('cfg.preferredWidest', plan.format.frameRateMaximums[0], 60)
    check('cfg.preferredEmpty', preferredFormatPlan({ formats: [], role: 'camera' }).kind, 'skip')
    check(
      'cfg.preferredInvalidDims',
      preferredFormatPlan({ formats: [{ width: 0, height: 0, frameRateMaximums: [30] }], role: 'camera' }).kind,
      'skip'
    )
  }
  {
    const formats = [
      { width: 1280, height: 720, frameRateMaximums: [24] },
      { width: 1280, height: 720, frameRateMaximums: [30] },
    ]
    const plan = cameraFormatPlan(formats, { width: 1280, height: 720, label: '720p' }, '摄像头')
    check('cfg.exactApplies', plan.kind, 'apply')
    check('cfg.exactWidest', plan.format.frameRateMaximums[0], 30)
    const unsupported = cameraFormatPlan(formats, { width: 640, height: 480, label: '480p' }, '摄像头')
    check('cfg.exactUnsupported', unsupported.kind, 'unsupported')
    check('cfg.exactMessage', unsupported.message, '摄像头：摄像头不再支持所选分辨率 480p')
  }
  check('cfg.sameFormatSkips', cameraFormatNeedsApply({ isSameFormat: true }), false)
  check('cfg.differentFormatApplies', cameraFormatNeedsApply({ isSameFormat: false }), true)
  check(
    'cfg.failureWithLabel',
    cameraFormatFailureMessage({ label: '1080p', reason: '被占用', roleDisplayName: '摄像头' }),
    '摄像头：无法选择 1080p：被占用'
  )
  check(
    'cfg.failureWithoutLabel',
    cameraFormatFailureMessage({ reason: '被占用', roleDisplayName: '摄像头' }),
    '摄像头：无法锁定设备采集格式：被占用'
  )
  check('cfg.autoCadence', `${CAMERA_AUTOMATIC_CADENCE_FRAME_DURATIONS.minimum}/${CAMERA_AUTOMATIC_CADENCE_FRAME_DURATIONS.maximum}`, 'null/null')
  check('cfg.logLine', cameraConfiguredLogLine({ width: 1280, height: 720 }), 'camera configured size=1280x720 fps=automatic')

  // ------------------------------------ SharedPreviewEffectPreparation.swift
  check('pw.delay', EFFECT_PREWARM_DELAY, 0.12)
  check('pw.signatureLimit', EFFECT_PREWARM_SIGNATURE_LIMIT, 16)
  check('pw.minimumSide', EFFECT_PREWARM_MINIMUM_SIDE, 2)
  check('pw.minimumScale', EFFECT_PREWARM_MINIMUM_SCALE, 0.0001)
  check('pw.textureFormat', EFFECT_PREWARM_TEXTURE.pixelFormat, 'bgra8Unorm')
  {
    const scene = {
      canvasSize: { width: 100, height: 50 },
      screen: {
        decoration: 'none', cornerRadius: 0, borderWidth: 0, shadowOpacity: 0,
        opacity: 1, hasFocusEffect: false, isIdentityProjection: true, mosaics: [],
      },
      cursorPresent: false,
      camera: null,
      backgroundBlurRadius: 0,
      stickerBackdrop: { screenBlur: 0, cameraBlur: 0, screenSuppression: 0, cameraSuppression: 0 },
      stickers: [],
    }
    const resources = { hasCursor: false, hasCamera: false, stickerPaths: [] }
    const key = previewEffectPrewarmKey({ scene, resources, destinationSize: { width: 99.6, height: 50.2 } })
    check('pw.branchCount', key.branches.length, 17)
    check('pw.widthRounded', key.width, 100)
    check('pw.heightRounded', key.height, 50)
    check('pw.allBranchesFalse', key.branches.every((flag) => flag === false), true)
    const decorated = previewEffectPrewarmKey({
      scene: {
        ...scene,
        cursorPresent: true,
        screen: { ...scene.screen, decoration: 'chrome', cornerRadius: 8, borderWidth: 2, shadowOpacity: 0.2, opacity: 0.5, hasFocusEffect: true, isIdentityProjection: false, mosaics: [{ style: 'pixel' }] },
      },
      resources: { hasCursor: true, hasCamera: true, stickerPaths: ['s.png'] },
      destinationSize: { width: 100, height: 50 },
    })
    check('pw.identity', decorated.branches[0], true)
    check('pw.chrome', decorated.branches[1], true)
    check('pw.corner', decorated.branches[2], true)
    check('pw.translucent', decorated.branches[5], true)
    check('pw.focus', decorated.branches[6], true)
    check('pw.cursorNeedsResource', decorated.branches[7], true)
    check('pw.mosaicStyle', decorated.mosaicStyles.join(','), 'pixel')
    check('pw.noStickers', decorated.stickerBranches.length, 0)
    check('pw.keyStable', previewEffectPrewarmKeyString(key), previewEffectPrewarmKeyString(
      previewEffectPrewarmKey({ scene, resources, destinationSize: { width: 100, height: 50 } })
    ))
    check('pw.keyDiffersBySize', previewEffectPrewarmKeyString(key) !== previewEffectPrewarmKeyString(decorated), true)
  }
  {
    const base = {
      jobGeneration: 1, renderGeneration: 1, jobEpoch: 2, presentationEpoch: 2,
      jobColorContract: 'sdr', queueColorContract: 'sdr',
    }
    check('pw.currentOk', effectPrewarmIsCurrent(base), true)
    check('pw.staleGeneration', effectPrewarmIsCurrent({ ...base, renderGeneration: 2 }), false)
    check('pw.staleEpoch', effectPrewarmIsCurrent({ ...base, presentationEpoch: 3 }), false)
    check('pw.colorMismatch', effectPrewarmIsCurrent({ ...base, queueColorContract: 'hdr' }), false)
  }
  check('pw.signatureSkip', effectSignatureSetAction({ alreadyPrepared: true, size: 3 }), 'skip')
  check('pw.signatureInsert', effectSignatureSetAction({ alreadyPrepared: false, size: 15 }), 'insert')
  check('pw.signatureClear', effectSignatureSetAction({ alreadyPrepared: false, size: 16 }), 'clearAndInsert')
  {
    const shrink = previewDestinationScale({ canvasSize: { width: 100, height: 100 }, bounds: { width: 50, height: 25 } })
    check('pw.scaleX', shrink.scaleX, 0.5)
    check('pw.scaleY', shrink.scaleY, 0.25)
    check('pw.usesLanczos', shrink.usesLanczos, true)
    check('pw.aspectRatio', shrink.aspectRatio, 2)
    const grow = previewDestinationScale({ canvasSize: { width: 100, height: 100 }, bounds: { width: 200, height: 200 } })
    check('pw.growNoLanczos', grow.usesLanczos, false)
    check('pw.growAspect', grow.aspectRatio, 1)
    const tiny = previewDestinationScale({ canvasSize: { width: 0, height: 0 }, bounds: { width: 1, height: 1 } })
    check('pw.canvasFloor', tiny.scaleX, 0.5)
  }

  // ------------------------------------------- EditorTimelineLaneLabel.swift
  check('ll.icon', `${LANE_LABEL_ICON_SIZE}/${LANE_LABEL_TILE_SIZE}`, '12/22')
  check('ll.tileRadius', LANE_LABEL_TILE_RADIUS, 8)
  check('ll.tintOpacity', LANE_LABEL_TILE_TINT_OPACITY, 0.18)
  check('ll.spacing', LANE_LABEL_SPACING, 9)
  check('ll.hideSize', LANE_HIDE_BUTTON_SIZE, 24)
  check('ll.dividerHeight', LANE_ROW_DIVIDER_HEIGHT, 0.5)
  check('ll.swapDelay', TIMELINE_SWAP_IN_DELAY, 0.1)
  check('ll.paddingRegular', laneLabelHorizontalPadding(false, LANE_LABEL_HORIZONTAL_INSET), 12)
  check('ll.paddingCollapsed', laneLabelHorizontalPadding(true, 40), 15)
  check('ll.collapsedInset', LANE_LABEL_COLLAPSED_INSET, 15)
  check('ll.hideVisible', laneHideButtonVisible({ hasHideAction: true, collapsed: false, hovered: true }), true)
  check('ll.hideHiddenNotHovered', laneHideButtonVisible({ hasHideAction: true, collapsed: false, hovered: false }), false)
  check('ll.hideHiddenCollapsed', laneHideButtonVisible({ hasHideAction: true, collapsed: true, hovered: true }), false)
  check('ll.hideHiddenNoAction', laneHideButtonVisible({ hasHideAction: false, collapsed: false, hovered: true }), false)
  check('ll.titleHiddenWhenCollapsed', laneLabelShowsTitle(true), false)
  check('ll.titleShown', laneLabelShowsTitle(false), true)
  check('ll.hoverPrimary', laneLabelUsesPrimaryText(true), true)
  check('ll.restSecondary', laneLabelUsesPrimaryText(false), false)
  check('ll.dividerNormal', laneRowDividerOpacity(false), 0.055)
  check('ll.dividerStrong', laneRowDividerOpacity(true), 0.085)
  check('ll.hideHelp', LANE_LABEL_TEXT.hideHelpFormat('缩放'), '隐藏“缩放”轨道；效果仍然生效')
  check('ll.hideA11y', LANE_LABEL_TEXT.hideAccessibilityFormat('缩放'), '隐藏“缩放”轨道')
  {
    const motion = laneTransitionSpec(false)
    check('ll.insertDuration', motion.insertion.duration, 0.22)
    check('ll.insertDelay', motion.insertion.delay, 0.12)
    check('ll.insertOffset', motion.insertion.offsetY, -6)
    check('ll.removeDuration', motion.removal.duration, 0.1)
    const reduced = laneTransitionSpec(true)
    check('ll.reducedInsertKind', reduced.insertion.kind, 'opacity')
    check('ll.reducedOffset', reduced.insertion.offsetY, 0)
    check('ll.reducedRemove', reduced.removal.duration, 0)
  }
  {
    const heights = timelineRowHeights({
      rulerHeight: 30, primaryVideoHeight: 64, cameraSyncTimelineHeight: 22,
      zoomTimelineHeight: 26, motionTimelineHeight: 24, overlayTimelineHeight: 20,
      showsCameraSync: true, showsZoom: false, showsScreenMotion: true,
      showsCameraMotion: false, showsOverlay: false,
    })
    check('ll.rowCount', heights.length, 4)
    check('ll.primaryPadded', heights[1], 76)
    check('ll.rowOrder', heights.join(','), '30,76,22,24')
  }

}

await runCapturePipelineBatch()


async function runEditorChromeAndPresetBatch() {
  // ========== 8 文件 / 1117 行：聚焦检查器 / 性能采样 / 编辑窗口过滤 /
  //            完成过渡 / 键盘焦点外观 / 图标目录 / 关于页 / 样式预设
  const {
    // ---- EditorFocusEffectInspector.swift
    FOCUS_EFFECT_INSPECTOR_ACTION_NAME, FOCUS_EFFECT_TARGET_TITLES,
    FOCUS_EFFECT_INSPECTOR_TITLES, FOCUS_EFFECT_INSPECTOR_TOGGLE_LABELS,
    FOCUS_EFFECT_INSPECTOR_ROTATION_SLIDER, FOCUS_EFFECT_INSPECTOR_SLIDERS,
    focusEffectInspectorSelectionEffect, focusEffectInspectorIsLinear,
    focusEffectInspectorTitle, focusEffectInspectorAccessibilityLabel,
    focusEffectInspectorToggleProposal, normalizeFocusEffectForLinear,
    focusEffectInspectorAcceptsUpdate, editorSelectionEqual,
    focusEffectInspectorSlider, focusEffectInspectorTargetChange,
    focusEffectInspectorCenterChange, focusEffectInspectorPositionPadVisible,
    focusEffectInspectorSliderVisible, focusEffectInspectorTargetPickerVisible,
    focusEffectInspectorWritePlan, applyFocusEffectWritePlan,
    makeFocusEffect,
    // ---- RecordingPerformanceMonitor.swift
    NANOSECONDS_PER_SECOND, subtractWrappingUInt64, performanceSampleWallDelta,
    processCPUPercent, systemCPUPercent, performanceDelta,
    availableDiskBytesFromCandidates, thermalStateFromName, performanceSampleFrom,
    RecordingPerformanceMonitor,
    // ---- CaptureEditorWindows.swift
    EDITOR_WINDOW_IDENTIFIER, editorWindowRegistrationIDs, CaptureEditorWindowsRegistry,
    captureEditorRefreshSupported, CAPTURE_EDITOR_REFRESH_RETRY_DELAYS_MS,
    CAPTURE_EDITOR_REFRESH_FALLBACK_DETAIL, captureEditorRefreshFailureMessage,
    captureEditorRefreshPlan, windowIDSetEqual, runCaptureEditorRefresh,
    CaptureEditorWindowRefresh,
    // ---- RecordingCompletionTransition.swift
    RECORDING_COMPLETION_DURATION, RECORDING_COMPLETION_REDUCED_DURATION,
    RECORDING_COMPLETION_CARD_RADIUS, completionTransitionDuration,
    completionTransitionProgress, completionTransitionGeometry,
    completionTransitionElapsed, completionTransitionTime, completionTransitionFrame,
    completionTransitionAlphas, completionTransitionFrameAt,
    COMPLETION_TRANSITION_INITIAL_STATE, recordingCompletionCardOrigins,
    COMPLETION_TRANSITION_RUN_LOOP_MODES,
    // ---- AppControlFocusAppearance.swift
    APP_KEYBOARD_FOCUS_NAVIGATION_KEY_CODES, APP_KEYBOARD_FOCUS_BLOCKING_MODIFIERS,
    APP_SHOWS_KEYBOARD_FOCUS_DEFAULT, APP_KEYBOARD_FOCUS_CUE_LINE_WIDTH,
    APP_KEYBOARD_FOCUS_CUE_DEFAULT_CHROME_LEVEL, APP_CONTROL_FOCUS_ROOT_ATTRIBUTE,
    appKeyboardFocusEventAction, keyboardFocusCueVisible, keyboardFocusEnvironmentValue,
    AppKeyboardFocusVisibility,
    // ---- EditorSymbol.swift
    EDITOR_SYMBOL_SCALE, EDITOR_SYMBOL_LABEL_DEFAULT_SIZE, EDITOR_SYMBOL_CATALOG,
    editorSymbolKind, editorSymbolSize, editorSymbolKinds,
    // ---- AppAboutSettingsView.swift
    ABOUT_SUBTITLE, ABOUT_HERO_ICON_SIZE, ABOUT_HERO_ICON_SHADOW, ABOUT_HERO_ENTRY_SCALE,
    ABOUT_HERO_ENTRY_OFFSET_Y, ABOUT_HERO_ARRIVAL_DELAY, ABOUT_TITLE_SIZE,
    ABOUT_SUBTITLE_SIZE, ABOUT_VERSION_PILL, ABOUT_HERO_PADDING, ABOUT_LINK_TILE_SPACING,
    ABOUT_LINK_TILE_METRICS, ABOUT_LINK_TILE_HOVER_OFFSET, ABOUT_UPDATE_BAR_METRICS,
    ABOUT_PAGE_PADDING, ABOUT_AUTOMATIC_UPDATE_TITLE, ABOUT_CHECK_UPDATES_TITLE,
    ABOUT_CHECK_UPDATES_HINT, APP_PROJECT_LINKS, ABOUT_LINK_TILES, aboutHeroArrival,
    aboutLinkTileTrailingOffset, aboutLinkTileAccessibilityIdentifier,
    aboutCheckForUpdatesEnabled, aboutAutoUpdateEnabled, aboutCheckForUpdatesHelp,
    // ---- EditorStylePresetStore.swift
    EDITOR_STYLE_PRESET_KEY, EDITOR_LAST_USED_STYLE_KEY, EDITOR_DEFAULT_PRESET_ID_KEY,
    EDITOR_STYLE_PRESET_FORMAT_VERSION, EDITOR_LAST_USED_STYLE_FORMAT_VERSION,
    EDITOR_LAST_USED_STYLE_NAME, styleValueEqual, editorStylePresetIncludesCrop,
    makeEditorStylePreset, applyEditorStylePreset, editorStylePresetMatchesConfiguration,
    editorStylePresetHasAvailableBackground, editorStylePresetBackgroundIsAvailable,
    loadEditorStylePresets, saveEditorStylePresets, readDefaultPresetID,
    writeDefaultPresetID, rememberLastUsedStyle, applyingLastUsedStyle,
    clearEditorStylePresetStorage,
    // ---- 工程构造（复用既有批次）
    makeRecorderProject, makeProjectTimeline, makeCanvasStyle, makeCameraStyle,
    makeMotionStyle, makeCursorStyle, makeAudioStyle, makeOpeningSequence,
  } = m

  const projectWith = (overrides = {}) =>
    makeRecorderProject({
      canvas: makeCanvasStyle(overrides.canvas ?? {}),
      camera: makeCameraStyle(overrides.camera ?? {}),
      motion: makeMotionStyle(overrides.motion ?? {}),
      cursorStyle: makeCursorStyle(),
      audio: makeAudioStyle(),
      openingSequence: makeOpeningSequence(),
      timeline: makeProjectTimeline(overrides.timeline ?? {}),
    })

  // ---------------------------------------------------------------------------
  // EditorFocusEffectInspector.swift（135 行）
  // ---------------------------------------------------------------------------
  check('efi.actionName', FOCUS_EFFECT_INSPECTOR_ACTION_NAME, '调整聚焦')
  check('efi.titleRadial', FOCUS_EFFECT_INSPECTOR_TITLES.radial, '聚焦')
  check('efi.titleLinear', FOCUS_EFFECT_INSPECTOR_TITLES.linear, '线性虚化')
  check('efi.a11yRadial', FOCUS_EFFECT_INSPECTOR_TOGGLE_LABELS.radial, '启用聚焦')
  check('efi.a11yLinear', FOCUS_EFFECT_INSPECTOR_TOGGLE_LABELS.linear, '启用线性虚化')
  check('efi.targetTitles', Object.values(FOCUS_EFFECT_TARGET_TITLES).join(','), '随运镜,随鼠标,固定')
  check('efi.titleUsesLinear', focusEffectInspectorTitle(true), '线性虚化')
  check('efi.titleUsesRadial', focusEffectInspectorTitle(false), '聚焦')
  check('efi.a11yUsesLinear', focusEffectInspectorAccessibilityLabel(true), '启用线性虚化')
  check('efi.rotationMin', FOCUS_EFFECT_INSPECTOR_ROTATION_SLIDER.min, 0)
  check('efi.rotationMax', FOCUS_EFFECT_INSPECTOR_ROTATION_SLIDER.max, 360)
  check('efi.rotationFormat', FOCUS_EFFECT_INSPECTOR_ROTATION_SLIDER.format, 'degrees')
  check('efi.sliderTitles', FOCUS_EFFECT_INSPECTOR_SLIDERS.map((s) => s.title).join(','),
    '清晰范围,模糊程度,羽化范围,暗角')
  check('efi.sliderRanges', FOCUS_EFFECT_INSPECTOR_SLIDERS.map((s) => `${s.min}-${s.max}`).join(','),
    '0.1-1,0-1,0-1,0-1')
  check('efi.dimmingHiddenWhenLinear',
    FOCUS_EFFECT_INSPECTOR_SLIDERS[3].hiddenWhenLinear, true)
  check('efi.dimmingHiddenInLinear',
    focusEffectInspectorSliderVisible(FOCUS_EFFECT_INSPECTOR_SLIDERS[3], true), false)
  check('efi.dimmingVisibleInRadial',
    focusEffectInspectorSliderVisible(FOCUS_EFFECT_INSPECTOR_SLIDERS[3], false), true)
  check('efi.sizeAlwaysVisible',
    focusEffectInspectorSliderVisible(FOCUS_EFFECT_INSPECTOR_SLIDERS[0], true), true)
  check('efi.targetPickerRadial', focusEffectInspectorTargetPickerVisible(false), true)
  check('efi.targetPickerLinear', focusEffectInspectorTargetPickerVisible(true), false)

  {
    const effect = makeFocusEffect()
    const project = projectWith({
      timeline: {
        zoomClips: [{ id: 'z1', focusEffect: effect }, { id: 'z2', focusEffect: null }],
        screenMotionClips: [{ id: 'm1', focusEffect: makeFocusEffect({ linear: true }) }],
      },
    })
    check('efi.selectionZoomEffect',
      focusEffectInspectorSelectionEffect({ kind: 'zoom', id: 'z1' }, project) === effect, true)
    check('efi.selectionZoomNull',
      focusEffectInspectorSelectionEffect({ kind: 'zoom', id: 'z2' }, project), null)
    check('efi.selectionMissingClip',
      focusEffectInspectorSelectionEffect({ kind: 'zoom', id: 'zz' }, project), null)
    check('efi.selectionScreenMotionShape',
      focusEffectInspectorSelectionEffect({ kind: 'screenMotion', id: 'm1' }, project).shape, 'linear')
    check('efi.selectionCanvas',
      focusEffectInspectorSelectionEffect({ kind: 'canvas' }, project), null)
    check('efi.selectionNull', focusEffectInspectorSelectionEffect(null, project), null)
  }

  check('efi.linearByScreenMotion',
    focusEffectInspectorIsLinear({ kind: 'screenMotion', id: 'm1' }, null), true)
  check('efi.linearByShape',
    focusEffectInspectorIsLinear({ kind: 'zoom', id: 'z1' }, makeFocusEffect({ linear: true })), true)
  check('efi.radialByDefault',
    focusEffectInspectorIsLinear({ kind: 'zoom', id: 'z1' }, makeFocusEffect()), false)
  check('efi.radialForCanvasSelection',
    focusEffectInspectorIsLinear({ kind: 'canvas' }, null), false)

  {
    const off = focusEffectInspectorToggleProposal(true, false)
    check('efi.toggleOffNull', off, null)
    const linear = focusEffectInspectorToggleProposal(true, true)
    check('efi.toggleLinearShape', linear.shape, 'linear')
    check('efi.toggleLinearTarget', linear.target, 'fixed')
    check('efi.toggleLinearDimming', linear.dimming, 0)
    const radial = focusEffectInspectorToggleProposal(false, true)
    check('efi.toggleRadialShape', radial.shape, null)
    check('efi.toggleRadialDimming', radial.dimming, 0.18)
    check('efi.toggleRadialSize', radial.size, 0.45)
  }

  {
    const source = makeFocusEffect({ dimming: 0.4, target: 'pointer' })
    check('efi.normalizeNull', normalizeFocusEffectForLinear(null, true), null)
    check('efi.normalizeRadialKeepsRef', normalizeFocusEffectForLinear(source, false) === source, true)
    const linear = normalizeFocusEffectForLinear(source, true)
    check('efi.normalizeShape', linear.shape, 'linear')
    check('efi.normalizeTarget', linear.target, 'fixed')
    check('efi.normalizeDimming', linear.dimming, 0)
    check('efi.normalizeNoMutation', source.dimming, 0.4)
    check('efi.normalizeKeepsSize', linear.size, source.size)
  }

  check('efi.selectionSameID',
    editorSelectionEqual({ kind: 'zoom', id: 'a' }, { kind: 'zoom', id: 'a' }), true)
  check('efi.selectionDiffID',
    editorSelectionEqual({ kind: 'zoom', id: 'a' }, { kind: 'zoom', id: 'b' }), false)
  check('efi.selectionDiffKind',
    editorSelectionEqual({ kind: 'zoom', id: 'a' }, { kind: 'screenMotion', id: 'a' }), false)
  check('efi.selectionBothNull', editorSelectionEqual(null, null), true)
  check('efi.selectionNullVsCanvas', editorSelectionEqual(null, { kind: 'canvas' }), false)
  check('efi.acceptsSame',
    focusEffectInspectorAcceptsUpdate({ kind: 'zoom', id: 'a' }, { kind: 'zoom', id: 'a' }), true)
  check('efi.acceptsChanged',
    focusEffectInspectorAcceptsUpdate({ kind: 'zoom', id: 'a' }, { kind: 'zoom', id: 'b' }), false)

  {
    const effect = makeFocusEffect({ size: 0.5 })
    check('efi.sliderSize', focusEffectInspectorSlider(effect, 'size', 0.9).size, 0.9)
    check('efi.sliderNoMutation', effect.size, 0.5)
    check('efi.sliderAngle', focusEffectInspectorSlider(effect, 'angleDegrees', 45).angleDegrees, 45)
    check('efi.targetChange', focusEffectInspectorTargetChange(effect, 'pointer').target, 'pointer')
    const moved = focusEffectInspectorCenterChange(effect, { x: 0.2, y: 0.7 })
    check('efi.centerChange', `${moved.center.x},${moved.center.y}`, '0.2,0.7')
  }

  check('efi.padVisibleFixed',
    focusEffectInspectorPositionPadVisible(makeFocusEffect({ target: 'fixed' }), false), true)
  check('efi.padHiddenPointer',
    focusEffectInspectorPositionPadVisible(makeFocusEffect({ target: 'pointer' }), false), false)
  check('efi.padHiddenLinear',
    focusEffectInspectorPositionPadVisible(makeFocusEffect({ target: 'fixed' }), true), false)
  check('efi.padHiddenNoEffect', focusEffectInspectorPositionPadVisible(null, false), false)

  {
    check('efi.writePlanCanvas', focusEffectInspectorWritePlan({ kind: 'canvas' }, null), null)
    const zoomPlan = focusEffectInspectorWritePlan({ kind: 'zoom', id: 'z9' }, null)
    check('efi.writePlanKind', zoomPlan.selectionKind, 'zoom')
    check('efi.writePlanID', zoomPlan.clipID, 'z9')
    const project = projectWith({ timeline: { zoomClips: [{ id: 'z9', focusEffect: null }] } })
    const effect = makeFocusEffect({ linear: true })
    check('efi.writePlanApplied', applyFocusEffectWritePlan(project, zoomPlan), true)
    check('efi.writePlanWrote', project.timeline.zoomClips[0].focusEffect, null)
    check('efi.applyMissing',
      applyFocusEffectWritePlan(project, { selectionKind: 'zoom', clipID: 'nope', effect }), false)
    const motionProject = projectWith({ timeline: { screenMotionClips: [{ id: 'm9', focusEffect: null }] } })
    check('efi.applyScreenMotion',
      applyFocusEffectWritePlan(motionProject, { selectionKind: 'screenMotion', clipID: 'm9', effect }), true)
    check('efi.applyScreenMotionWrote', motionProject.timeline.screenMotionClips[0].focusEffect, effect)
  }

  // ---------------------------------------------------------------------------
  // RecordingPerformanceMonitor.swift（136 行）
  // ---------------------------------------------------------------------------
  check('pm.nanosPerSecond', Number(NANOSECONDS_PER_SECOND), 1_000_000_000)
  check('pm.wrapSubtract', subtractWrappingUInt64(5n, 10n), 18446744073709551611n)
  check('pm.plainSubtract', subtractWrappingUInt64(10n, 5n), 5n)
  check('pm.wallDeltaFirst', performanceSampleWallDelta(12.5, null), 0)
  check('pm.wallDeltaNormal', performanceSampleWallDelta(12.5, 11), 1.5)
  check('pm.wallDeltaClamped', performanceSampleWallDelta(10, 12), 0)
  check('pm.processCPUNoPrevious', processCPUPercent(null, 1), 0)
  check('pm.processCPUZeroWall', processCPUPercent(1_000_000_000n, 0), 0)
  check('pm.processCPUFullCore', processCPUPercent(1_000_000_000n, 1), 100)
  check('pm.processCPUHalfCore', processCPUPercent(500_000_000n, 2), 25)
  check('pm.systemCPUHalf', systemCPUPercent(50n, 100n), 50)
  check('pm.systemCPUZeroTotal', systemCPUPercent(50n, 0n), 0)
  check('pm.systemCPUNullUsed', systemCPUPercent(null, 100n), 0)

  {
    const first = { processNanoseconds: 100n, residentBytes: 400n, systemUsedTicks: 10n, systemTotalTicks: 100n }
    const second = { processNanoseconds: 1_000_000_100n, residentBytes: 800n, systemUsedTicks: 60n, systemTotalTicks: 200n }
    const delta0 = performanceDelta(first, null, 10, null)
    check('pm.deltaFirstProcess', delta0.processDelta, null)
    check('pm.deltaFirstWall', delta0.wallDelta, 0)
    const delta1 = performanceDelta(second, first, 11, 10)
    check('pm.deltaProcess', delta1.processDelta, 1_000_000_000n)
    check('pm.deltaSystemUsed', delta1.systemUsedDelta, 50n)
    check('pm.deltaSystemTotal', delta1.systemTotalDelta, 100n)
    check('pm.deltaWall', delta1.wallDelta, 1)
  }

  check('pm.diskImportantFirst',
    availableDiskBytesFromCandidates({ importantUsage: 3, capacity: 2, fileSystemFree: 1 }), 3)
  check('pm.diskCapacitySecond',
    availableDiskBytesFromCandidates({ importantUsage: null, capacity: 2, fileSystemFree: 1 }), 2)
  check('pm.diskFreeThird',
    availableDiskBytesFromCandidates({ importantUsage: null, capacity: null, fileSystemFree: 1 }), 1)
  check('pm.diskNone',
    availableDiskBytesFromCandidates({ importantUsage: null, capacity: null, fileSystemFree: null }), null)
  check('pm.thermalNominal', thermalStateFromName('nominal'), 'nominal')
  check('pm.thermalFair', thermalStateFromName('fair'), 'fair')
  check('pm.thermalSerious', thermalStateFromName('serious'), 'serious')
  check('pm.thermalCritical', thermalStateFromName('critical'), 'critical')
  check('pm.thermalUnknown', thermalStateFromName('sleeping'), 'unknown')

  {
    const sample = performanceSampleFrom({
      uptime: 10,
      startedAt: 12,
      delta: { wallDelta: 1, processDelta: 500_000_000n, systemUsedDelta: 25n, systemTotalDelta: 100n },
      residentBytes: 2048n,
      metalAllocatedBytes: 4096,
      availableDiskBytes: 1024,
      thermalState: 'fair',
    })
    check('pm.sampleElapsedClamped', sample.elapsed, 0)
    check('pm.sampleProcessCPU', sample.processCPUPercent, 50)
    check('pm.sampleSystemCPU', sample.systemCPUPercent, 25)
    check('pm.sampleResident', sample.processResidentBytes, 2048)
    check('pm.sampleMetal', sample.processMetalAllocatedBytes, 4096)
    check('pm.sampleDisk', sample.availableDiskBytes, 1024)
    check('pm.sampleThermal', sample.thermalState, 'fair')
  }

  {
    let uptime = 100
    let counters = { processNanoseconds: 0n, residentBytes: 100n, systemUsedTicks: 0n, systemTotalTicks: 0n }
    let readable = true
    const monitor = new RecordingPerformanceMonitor({
      uptime: () => uptime,
      readCpuCounters: () => (readable ? counters : null),
      allocatedMetalBytes: () => 512,
      availableDiskBytes: () => 4096,
      thermalState: () => 'nominal',
    })
    check('pm.monitorStart', monitor.startUptime, 100)
    check('pm.monitorSummaryEmpty', monitor.summary, null)
    const first = monitor.sample()
    check('pm.monitorFirstElapsed', first.elapsed, 0)
    check('pm.monitorFirstProcessCPU', first.processCPUPercent, 0)
    check('pm.monitorSummaryCount', monitor.summary.sampleCount, 1)

    uptime = 102
    counters = { processNanoseconds: 2_000_000_000n, residentBytes: 200n, systemUsedTicks: 60n, systemTotalTicks: 240n }
    const second = monitor.sample()
    check('pm.monitorSecondElapsed', second.elapsed, 2)
    check('pm.monitorSecondProcessCPU', second.processCPUPercent, 100)
    check('pm.monitorSecondSystemCPU', second.systemCPUPercent, 25)
    check('pm.monitorSecondResident', second.processResidentBytes, 200)
    check('pm.monitorSummaryPeakCPU', monitor.summary.peakProcessCPUPercent, 100)

    // 拿不到计数器时采样缺席，且**不**推进上一帧快照。
    readable = false
    check('pm.monitorMissingCounters', monitor.sample(), null)
    check('pm.monitorSummaryUnchanged', monitor.summary.sampleCount, 2)
    readable = true
    uptime = 104
    counters = { processNanoseconds: 3_000_000_000n, residentBytes: 200n, systemUsedTicks: 90n, systemTotalTicks: 360n }
    const fourth = monitor.sample()
    check('pm.monitorDeltaSpansGap', fourth.processCPUPercent, 50)
    check('pm.monitorSummaryFinal', monitor.summary.sampleCount, 3)

    const snapshot = monitor.summary
    snapshot.sampleCount = 99
    check('pm.monitorSummarySnapshot', monitor.summary.sampleCount, 3)
  }

  // ---------------------------------------------------------------------------
  // CaptureEditorWindows.swift（137 行）
  // ---------------------------------------------------------------------------
  check('cew.identifier', EDITOR_WINDOW_IDENTIFIER, 'cn.laogou.dogsc.editor-window')
  check('cew.registerMatch',
    editorWindowRegistrationIDs(EDITOR_WINDOW_IDENTIFIER, 42).join(','), '42')
  check('cew.registerMismatch',
    editorWindowRegistrationIDs('other-window', 42).length, 0)
  check('cew.registerZero', editorWindowRegistrationIDs(EDITOR_WINDOW_IDENTIFIER, 0).length, 0)
  check('cew.registerNegative', editorWindowRegistrationIDs(EDITOR_WINDOW_IDENTIFIER, -3).length, 0)
  check('cew.registerFraction',
    editorWindowRegistrationIDs(EDITOR_WINDOW_IDENTIFIER, 1.5).length, 0)

  {
    const registry = new CaptureEditorWindowsRegistry()
    check('cew.registryEmpty', registry.windowIDs.length, 0)
    registry.register('other-window', 9)
    check('cew.registryIgnoresMismatch', registry.windowIDs.length, 0)
    registry.register(EDITOR_WINDOW_IDENTIFIER, 7)
    check('cew.registryRegistered', registry.windowIDs.join(','), '7')
    registry.register(EDITOR_WINDOW_IDENTIFIER, 7)
    check('cew.registryStable', registry.windowIDs.join(','), '7')
    registry.register(EDITOR_WINDOW_IDENTIFIER, 8)
    check('cew.registryReplaces', registry.windowIDs.join(','), '8')
    registry.unregister(7)
    check('cew.registryKeepsLatest', registry.windowIDs.join(','), '8')
    registry.unregister(8)
    check('cew.registryCleared', registry.windowIDs.length, 0)
    registry.register(EDITOR_WINDOW_IDENTIFIER, 11)
    check('cew.includes', registry.includes(11), true)
    check('cew.excludes', registry.includes(12), false)
  }

  check('cew.supportsDisplay', captureEditorRefreshSupported('display'), true)
  check('cew.supportsArea', captureEditorRefreshSupported('area'), true)
  check('cew.rejectsWindow', captureEditorRefreshSupported('window'), false)
  check('cew.rejectsDevice', captureEditorRefreshSupported('device'), false)
  check('cew.retryDelays', CAPTURE_EDITOR_REFRESH_RETRY_DELAYS_MS.join(','), '100,250,500,1000,1500')
  check('cew.fallbackDetail', CAPTURE_EDITOR_REFRESH_FALLBACK_DETAIL, '未取得编辑窗口的录制目录')
  check('cew.failureMessage', captureEditorRefreshFailureMessage('超时'), '编辑窗口录制过滤更新失败：超时')

  check('cew.planTaskRunning',
    captureEditorRefreshPlan({ taskRunning: true, runID: 'r', hasRefreshHandler: true, desiredWindowIDs: [1], appliedWindowIDs: [] }), null)
  check('cew.planNoRun',
    captureEditorRefreshPlan({ taskRunning: false, runID: null, hasRefreshHandler: true, desiredWindowIDs: [1], appliedWindowIDs: [] }), null)
  check('cew.planNoHandler',
    captureEditorRefreshPlan({ taskRunning: false, runID: 'r', hasRefreshHandler: false, desiredWindowIDs: [1], appliedWindowIDs: [] }), null)
  check('cew.planNoChange',
    captureEditorRefreshPlan({ taskRunning: false, runID: 'r', hasRefreshHandler: true, desiredWindowIDs: [1], appliedWindowIDs: [1] }), null)
  check('cew.planChange',
    captureEditorRefreshPlan({ taskRunning: false, runID: 'r', hasRefreshHandler: true, desiredWindowIDs: [1], appliedWindowIDs: [] }) !== null, true)

  check('cew.setEqual', windowIDSetEqual([1, 2], [2, 1]), true)
  check('cew.setLengthDiff', windowIDSetEqual([1, 2], [1]), false)
  check('cew.setValueDiff', windowIDSetEqual([1, 2], [1, 3]), false)
  check('cew.setDuplicateCollapse', windowIDSetEqual([1, 1], [1]), false)

  {
    const makeHost = (applied, desired, failRefreshTimes = 0) => {
      const state = { applied: [...applied], calls: 0 }
      return {
        state,
        host: {
          sleep: async () => {},
          refresh: async () => {
            state.calls += 1
            if (state.calls <= failRefreshTimes) throw new Error('boom')
            state.applied = [...desired]
          },
          appliedWindowIDs: () => state.applied,
          desiredWindowIDs: () => desired,
        },
      }
    }

    const settled = makeHost([1], [1])
    const settledOutcome = await runCaptureEditorRefresh(settled.host, 'r')
    check('cew.loopAlreadySettled', settledOutcome.settled, true)
    check('cew.loopAlreadySettledAttempts', settledOutcome.attempts, 0)
    check('cew.loopAlreadySettledCalls', settled.state.calls, 0)

    const once = makeHost([1], [2])
    const onceOutcome = await runCaptureEditorRefresh(once.host, 'r')
    check('cew.loopOneAttempt', onceOutcome.attempts, 1)
    check('cew.loopSettled', onceOutcome.settled, true)
    check('cew.loopApplied', once.state.applied.join(','), '2')

    const failing = makeHost([1], [2], 99)
    const failOutcome = await runCaptureEditorRefresh(failing.host, 'r')
    check('cew.loopFailAttempts', failOutcome.attempts, 5)
    check('cew.loopFailSettled', failOutcome.settled, false)
    check('cew.loopFailError', failOutcome.lastError instanceof Error, true)

    const cancelledHost = {
      sleep: async () => { throw new Error('cancelled') },
      refresh: async () => {},
      appliedWindowIDs: () => [1],
      desiredWindowIDs: () => [2],
    }
    const cancelledOutcome = await runCaptureEditorRefresh(cancelledHost, 'r')
    check('cew.loopCancelled', cancelledOutcome.cancelled, true)
    check('cew.loopCancelledAttempts', cancelledOutcome.attempts, 0)
  }

  {
    const refresh = new CaptureEditorWindowRefresh()
    check('cew.refreshInitiallyIdle', refresh.currentRunID, null)
    check('cew.refreshNoObservation', refresh.observesEditorWindows, false)
    const config = { source: 'display' }
    refresh.start({ runID: 'run1', configuration: config, appliedWindowIDs: [], refresh: async () => {} })
    check('cew.refreshStarted', refresh.currentRunID, 'run1')
    check('cew.refreshObserves', refresh.observesEditorWindows, true)
    check('cew.refreshConfigMatch', refresh.configurationFor('run1') === config, true)
    check('cew.refreshConfigMismatch', refresh.configurationFor('run2'), null)
    check('cew.refreshNeedsUpdate', refresh.needsUpdate(config, [5]), true)
    check('cew.refreshFailureInitiallyNull', refresh.failureMessage, null)
    refresh.didApply([5], config, 'run1', [5])
    check('cew.refreshSettled', refresh.needsUpdate(config, [5]), false)
    refresh.didApply([5], config, 'run2', [5])
    check('cew.refreshIgnoresOtherRun', refresh.needsUpdate(config, [5]), false)
    refresh.stop('run2')
    check('cew.refreshStopMismatch', refresh.currentRunID, 'run1')
    refresh.stop('run1')
    check('cew.refreshStopped', refresh.currentRunID, null)
    check('cew.refreshStoppedObservation', refresh.observesEditorWindows, false)

    const windowOnly = new CaptureEditorWindowRefresh()
    windowOnly.start({ runID: 'run3', configuration: { source: 'window' }, appliedWindowIDs: [], refresh: async () => {} })
    check('cew.refreshWindowSourceNotObserved', windowOnly.observesEditorWindows, false)
  }

  // ---------------------------------------------------------------------------
  // RecordingCompletionTransition.swift（137 行）
  // ---------------------------------------------------------------------------
  check('rct.duration', completionTransitionDuration(false), RECORDING_COMPLETION_DURATION)
  check('rct.durationDefault', RECORDING_COMPLETION_DURATION, 0.32)
  check('rct.durationReduced', completionTransitionDuration(true), RECORDING_COMPLETION_REDUCED_DURATION)
  check('rct.durationReducedValue', RECORDING_COMPLETION_REDUCED_DURATION, 0.14)
  check('rct.cardRadius', RECORDING_COMPLETION_CARD_RADIUS, 28)
  check('rct.progressStart', completionTransitionProgress(0), 0)
  check('rct.progressEnd', completionTransitionProgress(1), 1)
  check('rct.progressQuarter', completionTransitionProgress(0.25), 0.3671875)
  check('rct.progressHalf', completionTransitionProgress(0.5), 0.8125)
  check('rct.progressMonotonic',
    completionTransitionProgress(0.3) < completionTransitionProgress(0.4), true)
  check('rct.progressNoOvershoot', completionTransitionProgress(2), 1)
  check('rct.progressClampNegative', completionTransitionProgress(-1), 0)
  check('rct.geometryReduced', completionTransitionGeometry(0.5, true), 1)
  check('rct.geometryNormal', completionTransitionGeometry(0.5, false), 0.8125)
  check('rct.elapsedClampHigh', completionTransitionElapsed(0, 5, 0.32), 0.32)
  check('rct.elapsedClampLow', completionTransitionElapsed(5, 4, 0.32), 0)
  check('rct.elapsedNormal', completionTransitionElapsed(1, 1.16, 0.32), 0.16)
  check('rct.timeHalf', completionTransitionTime(0.16, 0.32), 0.5)
  check('rct.timeZeroDuration', completionTransitionTime(5, 0), 1)

  {
    const start = { x: 0, y: 0, width: 100, height: 100 }
    const target = { x: 10, y: 20, width: 300, height: 220 }
    const atZero = completionTransitionFrame(start, target, 0)
    check('rct.frameStart', `${atZero.x},${atZero.y},${atZero.width},${atZero.height}`, '0,0,100,100')
    const atOne = completionTransitionFrame(start, target, 1)
    check('rct.frameEnd', `${atOne.x},${atOne.y},${atOne.width},${atOne.height}`, '10,20,300,220')
    const atHalf = completionTransitionFrame(start, target, 0.5)
    check('rct.frameHalf', `${atHalf.x},${atHalf.y},${atHalf.width},${atHalf.height}`, '5,10,200,160')
    check('rct.frameNonFinite', completionTransitionFrame(start, target, NaN).x, 0)
  }

  check('rct.alphaAtZero',
    Object.values(completionTransitionAlphas(0)).join(','), '1,0')
  check('rct.alphaSum', (() => {
    const a = completionTransitionAlphas(0.37)
    return a.outgoing + a.incoming
  })(), 1)

  {
    const start = { x: 0, y: 0, width: 100, height: 100 }
    const target = { x: 0, y: 0, width: 200, height: 200 }
    const mid = completionTransitionFrameAt({
      elapsed: 0.16, duration: 0.32, reducesMotion: false, startFrame: start, targetFrame: target,
    })
    check('rct.frameAtProgress', mid.progress, 0.8125)
    check('rct.frameAtGeometry', mid.geometry, 0.8125)
    check('rct.frameAtWidth', mid.frame.width, 181.25)
    check('rct.frameAtFinished', mid.finished, false)
    const done = completionTransitionFrameAt({
      elapsed: 0.32, duration: 0.32, reducesMotion: false, startFrame: start, targetFrame: target,
    })
    check('rct.frameAtDone', done.finished, true)
    check('rct.frameAtDoneAlpha', done.incomingAlpha, 1)
    const reduced = completionTransitionFrameAt({
      elapsed: 0.05, duration: 0.14, reducesMotion: true, startFrame: start, targetFrame: target,
    })
    check('rct.frameAtReducedGeometry', reduced.geometry, 1)
    check('rct.frameAtReducedWidth', reduced.frame.width, 200)
    check('rct.frameAtReducedAlpha', reduced.incomingAlpha, completionTransitionProgress(0.05 / 0.14))
    const overshoot = completionTransitionFrameAt({
      elapsed: 9, duration: 0.32, reducesMotion: false, startFrame: start, targetFrame: target,
    })
    check('rct.frameAtClamp', overshoot.elapsed, 0.32)
  }

  check('rct.initialOutgoing', COMPLETION_TRANSITION_INITIAL_STATE.outgoingAlpha, 1)
  check('rct.initialIncoming', COMPLETION_TRANSITION_INITIAL_STATE.incomingAlpha, 0)
  check('rct.initialVisible',
    `${COMPLETION_TRANSITION_INITIAL_STATE.outgoingHidden},${COMPLETION_TRANSITION_INITIAL_STATE.incomingHidden}`,
    'false,false')
  check('rct.runLoopModes', COMPLETION_TRANSITION_RUN_LOOP_MODES.join(','), 'common,modalPanel')

  {
    const layout = recordingCompletionCardOrigins({ bounds: { x: 4, y: 6, width: 320, height: 480 } })
    check('rct.layoutBackground',
      `${layout.background.x},${layout.background.y},${layout.background.width},${layout.background.height}`,
      '4,6,320,480')
    check('rct.layoutViewport',
      `${layout.viewport.x},${layout.viewport.y},${layout.viewport.width},${layout.viewport.height}`,
      '4,6,320,480')
    check('rct.layoutResultOrigin',
      `${layout.resultOrigin.x},${layout.resultOrigin.y}`, '0,0')
  }

  // ---------------------------------------------------------------------------
  // AppControlFocusAppearance.swift（141 行）
  // ---------------------------------------------------------------------------
  check('kf.navKeyCodes', APP_KEYBOARD_FOCUS_NAVIGATION_KEY_CODES.join(','), '48,123,124,125,126')
  check('kf.blockingModifiers', APP_KEYBOARD_FOCUS_BLOCKING_MODIFIERS.join(','), 'command,control,option')
  check('kf.environmentDefault', APP_SHOWS_KEYBOARD_FOCUS_DEFAULT, false)
  check('kf.cueLineWidth', APP_KEYBOARD_FOCUS_CUE_LINE_WIDTH, 1.5)
  check('kf.defaultChrome', APP_KEYBOARD_FOCUS_CUE_DEFAULT_CHROME_LEVEL, 0.4)
  check('kf.rootAttribute', APP_CONTROL_FOCUS_ROOT_ATTRIBUTE, 'data-app-focus-root')
  check('kf.tabShows', appKeyboardFocusEventAction({ type: 'keyDown', keyCode: 48 }), 'show')
  check('kf.leftArrowShows', appKeyboardFocusEventAction({ type: 'keyDown', keyCode: 123 }), 'show')
  check('kf.upArrowShows', appKeyboardFocusEventAction({ type: 'keyDown', keyCode: 126 }), 'show')
  check('kf.letterIgnored', appKeyboardFocusEventAction({ type: 'keyDown', keyCode: 0 }), 'ignore')
  check('kf.commandIgnored',
    appKeyboardFocusEventAction({ type: 'keyDown', keyCode: 48, modifiers: ['command'] }), 'ignore')
  check('kf.controlIgnored',
    appKeyboardFocusEventAction({ type: 'keyDown', keyCode: 48, modifiers: ['control'] }), 'ignore')
  check('kf.optionIgnored',
    appKeyboardFocusEventAction({ type: 'keyDown', keyCode: 48, modifiers: ['option'] }), 'ignore')
  check('kf.shiftStillShows',
    appKeyboardFocusEventAction({ type: 'keyDown', keyCode: 48, modifiers: ['shift'] }), 'show')
  check('kf.missingKeyCode',
    appKeyboardFocusEventAction({ type: 'keyDown' }), 'ignore')
  check('kf.mouseDownHides', appKeyboardFocusEventAction({ type: 'leftMouseDown' }), 'hide')
  check('kf.keyUpHides', appKeyboardFocusEventAction({ type: 'keyUp' }), 'hide')

  check('kf.cueVisible',
    keyboardFocusCueVisible({ isEnabled: true, isFocused: true, showsKeyboardFocus: true }), true)
  check('kf.cueHiddenDisabled',
    keyboardFocusCueVisible({ isEnabled: false, isFocused: true, showsKeyboardFocus: true }), false)
  check('kf.cueHiddenUnfocused',
    keyboardFocusCueVisible({ isEnabled: true, isFocused: false, showsKeyboardFocus: true }), false)
  check('kf.cueHiddenNotNavigating',
    keyboardFocusCueVisible({ isEnabled: true, isFocused: true, showsKeyboardFocus: false }), false)
  check('kf.cueExplicitOverridesFalse',
    keyboardFocusCueVisible({ isEnabled: true, isFocused: false, showsKeyboardFocus: true, explicitFocus: true }), true)
  check('kf.cueExplicitOverridesTrue',
    keyboardFocusCueVisible({ isEnabled: true, isFocused: true, showsKeyboardFocus: true, explicitFocus: false }), false)
  check('kf.cueExplicitNullFallsBack',
    keyboardFocusCueVisible({ isEnabled: true, isFocused: true, showsKeyboardFocus: true, explicitFocus: null }), true)
  check('kf.environmentValue', keyboardFocusEnvironmentValue(true), true)

  {
    const visibility = new AppKeyboardFocusVisibility()
    check('kf.acquireNeedsMonitor', visibility.acquire(), true)
    check('kf.acquireSecond', visibility.acquire(), false)
    check('kf.mountedCount', visibility.mountedCount, 2)
    check('kf.releaseNotLast', visibility.release(), false)
    check('kf.stillMonitoring', visibility.isMonitoring, true)
    check('kf.releaseLast', visibility.release(), true)
    check('kf.monitorDetached', visibility.isMonitoring, false)
    check('kf.releaseUnderflow', visibility.release(), false)
    check('kf.releaseClamped', visibility.mountedCount, 0)

    const single = new AppKeyboardFocusVisibility()
    single.acquire()
    check('kf.showsOnTab', single.handle({ type: 'keyDown', keyCode: 48 }), true)
    check('kf.visible', single.isVisible, true)
    check('kf.repeatShowsNoChange', single.handle({ type: 'keyDown', keyCode: 48 }), false)
    check('kf.hidesOnPointer', single.handle({ type: 'leftMouseDown' }), true)
    check('kf.hidden', single.isVisible, false)
    check('kf.ignoredLetter', single.handle({ type: 'keyDown', keyCode: 3 }), false)
  }

  // ---------------------------------------------------------------------------
  // EditorSymbol.swift（142 行）
  // ---------------------------------------------------------------------------
  check('sym.catalogSize', Object.keys(EDITOR_SYMBOL_CATALOG).length, 124)
  check('sym.catalogDistinct', new Set(Object.values(EDITOR_SYMBOL_CATALOG)).size, 77)
  check('sym.scale', EDITOR_SYMBOL_SCALE.join(','), '12,14,16,18,20')
  check('sym.labelDefault', EDITOR_SYMBOL_LABEL_DEFAULT_SIZE, 14)
  check('sym.minusCircle', editorSymbolKind('minus.circle'), 'minus')
  check('sym.squareStack', editorSymbolKind('square.stack'), 'layers')
  check('sym.rectangleStack', editorSymbolKind('rectangle.stack'), 'layers')
  check('sym.linkBadgePlus', editorSymbolKind('link.badge.plus'), 'link')
  check('sym.rectangleFill', editorSymbolKind('rectangle.fill'), 'shapeWide')
  check('sym.squareFill', editorSymbolKind('square.fill'), 'shapeRounded')
  check('sym.timelineSelection', editorSymbolKind('timeline.selection'), 'film')
  check('sym.moonStarsFill', editorSymbolKind('moon.stars.fill'), 'moon')
  check('sym.cursorMotion', editorSymbolKind('cursorarrow.motionlines'), 'cursorMotion')
  check('sym.unknownName', editorSymbolKind('no.such.symbol'), null)
  check('sym.layerOrderFallsBack', editorSymbolKind('square.3.layers.3d.top.filled'), null)
  check('sym.batchKinds',
    editorSymbolKinds(['plus', 'video', 'video.slash', 'nope']).join(','),
    'plus,camera,cameraOff,')
  check('sym.sizeExact', editorSymbolSize(16), 16)
  check('sym.sizeTieDown', editorSymbolSize(13), 12)
  check('sym.sizeTieUp', editorSymbolSize(19), 18)
  check('sym.sizeMid', editorSymbolSize(15), 14)
  check('sym.sizeBelow', editorSymbolSize(2), 12)
  check('sym.sizeAbove', editorSymbolSize(100), 20)
  check('sym.sizeInvalid', editorSymbolSize(NaN), 14)

  // ---------------------------------------------------------------------------
  // AppAboutSettingsView.swift（144 行）
  // ---------------------------------------------------------------------------
  check('about.subtitle', ABOUT_SUBTITLE, '丝滑、优雅的高性能屏幕录制工具')
  check('about.iconSize', ABOUT_HERO_ICON_SIZE, 76)
  check('about.iconShadow', `${ABOUT_HERO_ICON_SHADOW.radius},${ABOUT_HERO_ICON_SHADOW.offsetY}`, '12,6')
  check('about.entryScale', ABOUT_HERO_ENTRY_SCALE, 0.84)
  check('about.entryOffset', ABOUT_HERO_ENTRY_OFFSET_Y, 6)
  check('about.arrivalDelay', ABOUT_HERO_ARRIVAL_DELAY, 0.14)
  check('about.titleSize', ABOUT_TITLE_SIZE, 21)
  check('about.subtitleSize', ABOUT_SUBTITLE_SIZE, 12)
  check('about.versionPillHeight', ABOUT_VERSION_PILL.height, 22)
  check('about.versionPillPadding', ABOUT_VERSION_PILL.horizontalPadding, 10)
  check('about.heroPadding', `${ABOUT_HERO_PADDING.top},${ABOUT_HERO_PADDING.bottom}`, '24,22')
  check('about.tileSpacing', ABOUT_LINK_TILE_SPACING, 8)
  check('about.tileMinHeight', ABOUT_LINK_TILE_METRICS.minHeight, 100)
  check('about.tilePadding', ABOUT_LINK_TILE_METRICS.contentPadding, 12)
  check('about.tilePressScale', ABOUT_LINK_TILE_METRICS.pressScale, 0.97)
  check('about.tileIconSize', ABOUT_LINK_TILE_METRICS.iconSize, 22)
  check('about.hoverOffset', `${ABOUT_LINK_TILE_HOVER_OFFSET.x},${ABOUT_LINK_TILE_HOVER_OFFSET.y}`, '2,-2')
  check('about.updateBarMinHeight', ABOUT_UPDATE_BAR_METRICS.minHeight, 56)
  check('about.updateBarPadding', ABOUT_UPDATE_BAR_METRICS.horizontalPadding, 14)
  check('about.pagePadding', `${ABOUT_PAGE_PADDING.horizontal},${ABOUT_PAGE_PADDING.bottom}`, '6,6')
  check('about.updateTitle', ABOUT_AUTOMATIC_UPDATE_TITLE, '自动检查更新')
  check('about.checkTitle', ABOUT_CHECK_UPDATES_TITLE, '检查更新')
  check('about.checkHint', ABOUT_CHECK_UPDATES_HINT, '从 GitHub Release 检查并安装 DogSC 新版本')
  check('about.sourceURL', APP_PROJECT_LINKS.source, 'https://github.com/laogou717/dogsc')
  check('about.feedbackURL', APP_PROJECT_LINKS.feedback, 'https://github.com/laogou717/dogsc/issues')
  check('about.tileCount', ABOUT_LINK_TILES.length, 3)
  check('about.tileIcons', ABOUT_LINK_TILES.map((t) => t.icon).join(','), 'code,feedback,cup')
  check('about.tileTitles', ABOUT_LINK_TILES.map((t) => t.title).join(','),
    '开源仓库 (GitHub),反馈与建议,自愿赞赏支持')
  check('about.tileTrailing', ABOUT_LINK_TILES.map((t) => t.trailingIcon).join(','), 'external,external,chevron')
  check('about.tileSupportID', ABOUT_LINK_TILES[2].accessibilityIdentifier, 'settings.about.support')
  check('about.tileSupportNoURL', ABOUT_LINK_TILES[2].opensURL, null)

  {
    const pending = aboutHeroArrival({ heroArrived: false, reducesMotion: false })
    check('about.heroPendingScale', pending.scale, 0.84)
    check('about.heroPendingOffset', pending.offsetY, 6)
    const arrived = aboutHeroArrival({ heroArrived: true, reducesMotion: false })
    check('about.heroArrivedScale', arrived.scale, 1)
    check('about.heroArrivedOffset', arrived.offsetY, 0)
    const reduced = aboutHeroArrival({ heroArrived: false, reducesMotion: true })
    check('about.heroReducedScale', reduced.scale, 1)
    check('about.heroReducedOffset', reduced.offsetY, 0)
  }

  {
    const external = aboutLinkTileTrailingOffset({ hovered: true, reducesMotion: false, trailingIcon: 'external' })
    check('about.externalHoverX', external.x, 2)
    check('about.externalHoverY', external.y, -2)
    const chevron = aboutLinkTileTrailingOffset({ hovered: true, reducesMotion: false, trailingIcon: 'chevron' })
    check('about.chevronHoverX', chevron.x, 2)
    check('about.chevronHoverY', chevron.y, 0)
    const idle = aboutLinkTileTrailingOffset({ hovered: false, reducesMotion: false, trailingIcon: 'external' })
    check('about.idleOffset', `${idle.x},${idle.y}`, '0,0')
    const reducedHover = aboutLinkTileTrailingOffset({ hovered: true, reducesMotion: true, trailingIcon: 'external' })
    check('about.reducedHoverOffset', `${reducedHover.x},${reducedHover.y}`, '0,0')
  }

  check('about.a11yFallback', aboutLinkTileAccessibilityIdentifier('反馈与建议', null),
    'settings.about.反馈与建议')
  check('about.a11yExplicit', aboutLinkTileAccessibilityIdentifier('自愿赞赏支持', 'settings.about.support'),
    'settings.about.support')
  check('about.checkEnabled', aboutCheckForUpdatesEnabled({ isFormalRelease: true, isReady: true }), true)
  check('about.checkNotFormal', aboutCheckForUpdatesEnabled({ isFormalRelease: false, isReady: true }), false)
  check('about.checkNotReady', aboutCheckForUpdatesEnabled({ isFormalRelease: true, isReady: false }), false)
  check('about.autoUpdateFormal', aboutAutoUpdateEnabled(true), true)
  check('about.autoUpdateNotFormal', aboutAutoUpdateEnabled(false), false)
  check('about.helpPassthrough', aboutCheckForUpdatesHelp('可以从 GitHub 检查更新'), '可以从 GitHub 检查更新')

  // ---------------------------------------------------------------------------
  // EditorStylePresetStore.swift（146 行）
  // ---------------------------------------------------------------------------
  check('sp.presetKey', EDITOR_STYLE_PRESET_KEY, 'editor-style-presets-v1')
  check('sp.lastUsedKey', EDITOR_LAST_USED_STYLE_KEY, 'editor-last-used-style-v1')
  check('sp.defaultIDKey', EDITOR_DEFAULT_PRESET_ID_KEY, 'editor-scene-preset.default-id')
  check('sp.formatVersion', EDITOR_STYLE_PRESET_FORMAT_VERSION, 2)
  check('sp.lastUsedFormatVersion', EDITOR_LAST_USED_STYLE_FORMAT_VERSION, 1)
  check('sp.lastUsedName', EDITOR_LAST_USED_STYLE_NAME, '上次使用')
  check('sp.cropMissingVersion', editorStylePresetIncludesCrop({ formatVersion: null }), false)
  check('sp.cropV1', editorStylePresetIncludesCrop({ formatVersion: 1 }), false)
  check('sp.cropV2', editorStylePresetIncludesCrop({ formatVersion: 2 }), true)

  const baseProject = projectWith({
    canvas: { crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 }, backgroundSource: { kind: 'pattern', patternPreset: '黑曜石网格' } },
    camera: { isHidden: true },
    motion: { defaultZoomScale: 1.5 },
  })

  {
    const preset = makeEditorStylePreset({ name: '预设 A', project: baseProject })
    check('sp.makeName', preset.name, '预设 A')
    check('sp.makeIDDefault', preset.id, '')
    check('sp.makeFormatVersion', preset.formatVersion, 2)
    check('sp.makeIncludesBackground', preset.includesBackground, true)
    check('sp.makeZoomScale', preset.motion.defaultZoomScale, 1.5)
    check('sp.makeCameraHidden', preset.camera.isHidden, true)
    check('sp.makeCrop', preset.canvas.crop.width, 0.5)
    const scaled = makeEditorStylePreset({
      name: 'B',
      project: projectWith({ motion: { defaultZoomScale: null } }),
      zoomCreationScale: 2.4,
    })
    check('sp.makeZoomCreationScale', scaled.motion.defaultZoomScale, 2.4)
    const privateBackground = makeEditorStylePreset({
      name: 'C',
      project: projectWith({ canvas: { backgroundSource: { kind: 'projectImage', relativePath: 'a.png' } } }),
    })
    check('sp.makePrivateBackgroundExcluded', privateBackground.includesBackground, false)
  }

  {
    const preset = makeEditorStylePreset({ name: 'V2', project: baseProject })
    preset.canvas.crop = { x: 0, y: 0, width: 1, height: 1 }
    const applied = applyEditorStylePreset({ preset, baseline: baseProject })
    check('sp.applyCropReplaced', applied.canvas.crop.width, 1)
    check('sp.applyCameraHidden', applied.camera.isHidden, true)
    check('sp.applyNoMutation', baseProject.canvas.crop.width, 0.5)

    const legacy = makeEditorStylePreset({ name: 'V1', project: baseProject })
    legacy.formatVersion = 1
    legacy.canvas.crop = { x: 0, y: 0, width: 1, height: 1 }
    legacy.camera.isHidden = false
    const legacyApplied = applyEditorStylePreset({ preset: legacy, baseline: baseProject })
    check('sp.applyLegacyCropKept', legacyApplied.canvas.crop.width, 0.5)
    check('sp.applyLegacyCameraKept', legacyApplied.camera.isHidden, true)
  }

  {
    // 背景三重闸门
    const preset = makeEditorStylePreset({ name: 'BG', project: baseProject })
    preset.canvas.backgroundSource = { kind: 'systemImage', absolutePath: '/nope/a.png' }
    const override = { kind: 'pattern', patternPreset: '极光' }
    const withOverride = applyEditorStylePreset({
      preset, baseline: baseProject, backgroundOverride: override,
    })
    check('sp.applyOverrideWins', withOverride.canvas.backgroundSource.patternPreset, '极光')

    const missing = applyEditorStylePreset({
      preset, baseline: baseProject, fileExists: () => false,
    })
    check('sp.applyMissingKeepsBaseline', missing.canvas.backgroundSource.kind, 'pattern')

    const present = applyEditorStylePreset({
      preset, baseline: baseProject, fileExists: () => true,
    })
    check('sp.applyPresentUsesPreset', present.canvas.backgroundSource.kind, 'systemImage')

    const excluded = makeEditorStylePreset({
      name: 'NB',
      project: projectWith({ canvas: { backgroundSource: { kind: 'projectImage', relativePath: 'a.png' } } }),
    })
    excluded.canvas.backgroundSource = { kind: 'systemImage', absolutePath: '/x.png' }
    const kept = applyEditorStylePreset({ preset: excluded, baseline: baseProject, fileExists: () => true })
    check('sp.applyExcludedKeepsBaseline', kept.canvas.backgroundSource.kind, 'pattern')
  }

  {
    const noScale = makeEditorStylePreset({
      name: 'NS',
      project: projectWith({ motion: { defaultZoomScale: null } }),
    })
    const applied = applyEditorStylePreset({ preset: noScale, baseline: baseProject })
    check('sp.applyZoomScaleInherited', applied.motion.defaultZoomScale, 1.5)

    const noAudio = makeEditorStylePreset({ name: 'NA', project: baseProject })
    noAudio.audio = null
    const noOpening = makeEditorStylePreset({ name: 'NO', project: baseProject })
    noOpening.opening = null
    const baselineAudio = baseProject.audio.systemVolume
    const applied2 = applyEditorStylePreset({ preset: noAudio, baseline: baseProject })
    check('sp.applyAudioKeptWhenNull', applied2.audio.systemVolume, baselineAudio)
    const applied3 = applyEditorStylePreset({ preset: noOpening, baseline: baseProject })
    check('sp.applyOpeningKeptWhenNull', applied3.openingSequence.duration, baseProject.openingSequence.duration)
  }

  {
    const preset = makeEditorStylePreset({ name: 'M', project: baseProject })
    check('sp.matchesSame', editorStylePresetMatchesConfiguration(preset, baseProject), true)
    const changed = projectWith({ canvas: { padding: 20 } })
    check('sp.matchesChanged', editorStylePresetMatchesConfiguration(preset, changed), false)
    // includesBackground / formatVersion 不参与比较
    const shapeOnly = { ...preset, includesBackground: !preset.includesBackground, formatVersion: 1 }
    check('sp.matchesIgnoresBookkeeping', editorStylePresetMatchesConfiguration(shapeOnly, baseProject), true)
  }

  check('sp.availablePattern', editorStylePresetHasAvailableBackground({
    preset: { includesBackground: true, canvas: { backgroundSource: { kind: 'pattern', patternPreset: 'x' } } },
  }), true)
  check('sp.availableProjectImage', editorStylePresetHasAvailableBackground({
    preset: { includesBackground: true, canvas: { backgroundSource: { kind: 'projectImage', relativePath: 'a.png' } } },
  }), false)
  check('sp.availableExcluded', editorStylePresetHasAvailableBackground({
    preset: { includesBackground: false, canvas: { backgroundSource: { kind: 'pattern', patternPreset: 'x' } } },
  }), false)
  check('sp.availableAssetMissing', editorStylePresetHasAvailableBackground({
    preset: { includesBackground: true, canvas: { backgroundSource: { kind: 'pattern', patternPreset: 'x' } }, backgroundAsset: { filename: 'scene-a.png', isVideo: false } },
    assetDirectory: '/assets',
    fileExists: () => false,
  }), false)
  check('sp.availableAssetPresent', editorStylePresetHasAvailableBackground({
    preset: { includesBackground: true, canvas: { backgroundSource: { kind: 'pattern', patternPreset: 'x' } }, backgroundAsset: { filename: 'scene-a.png', isVideo: false } },
    assetDirectory: '/assets',
    fileExists: (path) => path === '/assets/scene-a.png',
  }), true)
  check('sp.availableAssetTraversal', editorStylePresetHasAvailableBackground({
    preset: { includesBackground: true, canvas: { backgroundSource: { kind: 'pattern', patternPreset: 'x' } }, backgroundAsset: { filename: '../a.png', isVideo: false } },
    assetDirectory: '/assets',
    fileExists: () => true,
  }), false)
  check('sp.backgroundProjectVideo',
    editorStylePresetBackgroundIsAvailable({ kind: 'projectVideo', relativePath: 'a.mov' }, () => true), false)
  check('sp.backgroundDynamicFlow',
    editorStylePresetBackgroundIsAvailable({ kind: 'dynamicFlow', dynamicPreset: '星辉漫步点阵' }, () => true), true)
  check('sp.backgroundSystemVideo',
    editorStylePresetBackgroundIsAvailable({ kind: 'systemVideo', absolutePath: '/a.mov' }, (p) => p === '/a.mov'), true)

  {
    const store = new Map()
    const storage = {
      read: (key) => (store.has(key) ? store.get(key) : null),
      write: (key, value) => { if (value === null) store.delete(key); else store.set(key, value) },
    }
    check('sp.loadEmpty', loadEditorStylePresets(storage).length, 0)
    store.set(EDITOR_STYLE_PRESET_KEY, 'not json')
    check('sp.loadCorrupt', loadEditorStylePresets(storage).length, 0)
    store.set(EDITOR_STYLE_PRESET_KEY, '{"a":1}')
    check('sp.loadNonArray', loadEditorStylePresets(storage).length, 0)

    const presets = [makeEditorStylePreset({ name: 'P1', project: baseProject, id: 'id-1' })]
    saveEditorStylePresets(storage, presets)
    const loaded = loadEditorStylePresets(storage)
    check('sp.roundTripCount', loaded.length, 1)
    check('sp.roundTripName', loaded[0].name, 'P1')
    check('sp.roundTripCrop', loaded[0].canvas.crop.width, 0.5)

    check('sp.defaultIDEmpty', readDefaultPresetID(storage), null)
    writeDefaultPresetID(storage, 'id-1')
    check('sp.defaultIDWritten', readDefaultPresetID(storage), 'id-1')
    writeDefaultPresetID(storage, null)
    check('sp.defaultIDCleared', readDefaultPresetID(storage), null)

    const snapshot = rememberLastUsedStyle(storage, baseProject)
    check('sp.rememberFormatVersion', snapshot.formatVersion, 1)
    check('sp.rememberName', snapshot.name, '上次使用')
    check('sp.rememberStored', store.has(EDITOR_LAST_USED_STYLE_KEY), true)

    // 无默认预设时，隐式快照不会带上裁切
    const target = projectWith({ canvas: { crop: { x: 0.2, y: 0.2, width: 0.3, height: 0.3 } } })
    const restored = applyingLastUsedStyle({ storage, project: target })
    check('sp.lastUsedKeepsTargetCrop', restored.canvas.crop.width, 0.3)

    // 有默认预设时按显式预设应用（含裁切）
    writeDefaultPresetID(storage, 'id-1')
    const explicit = applyingLastUsedStyle({ storage, project: target })
    check('sp.defaultPresetCropTravels', explicit.canvas.crop.width, 0.5)

    const empty = new Map()
    const emptyStorage = {
      read: (key) => (empty.has(key) ? empty.get(key) : null),
      write: (key, value) => { if (value === null) empty.delete(key); else empty.set(key, value) },
    }
    const untouched = applyingLastUsedStyle({ storage: emptyStorage, project: target })
    check('sp.noStyleKeepsProject', untouched.canvas.crop.width, 0.3)
    check('sp.noStyleNewObject', untouched !== target, true)

    clearEditorStylePresetStorage(storage)
    check('sp.clearedPresets', store.has(EDITOR_STYLE_PRESET_KEY), false)
    check('sp.clearedLastUsed', store.has(EDITOR_LAST_USED_STYLE_KEY), false)
  }

  check('sp.valueEqualKeyOrder', styleValueEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true)
  check('sp.valueEqualArrayOrder', styleValueEqual([1, 2], [2, 1]), false)
  check('sp.valueEqualNested', styleValueEqual({ a: [{ b: 1 }] }, { a: [{ b: 1 }] }), true)
  check('sp.valueEqualNull', styleValueEqual(null, { a: 1 }), false)
}

await runEditorChromeAndPresetBatch()


async function runHoverAndInputBatch() {
  // ========== 8 文件 / 1480 行：悬浮预览 / 控制台配色 / 波形缓存 / 旋钮输入 /
  //            本地化 / 动作菜单 / 源文件交换 / 设备生命周期
  const {
    // ---- EditorPlaybackHoverPreview.swift
    HOVER_SEEK_TIMESCALE, hoverRenderTick, canStartHoverPreview, hoverPreviewTarget,
    shouldScheduleHoverSeek, hoverPreviewEndPlan, hoverRestoreTarget,
    hoverSeekResultShouldPublish, hoverInFlightCountAfterLanding, EditorHoverPreview,
    // ---- EditorInspectorPalette.swift
    EDITOR_CONSOLE_SCROLL_SPACE, paletteRGB, rgbHex, blendTowardWhite, rgbaString,
    CONSOLE_SOFT_ALPHA, CONSOLE_LIFTED_FILL_FRACTION, vividPalette,
    EDITOR_CONSOLE_PRIMARY, EDITOR_CONSOLE_TRACK_HEX, EDITOR_CONSOLE_TRACK_HUES,
    EDITOR_CONSOLE_TRACKS, EDITOR_CONSOLE_WAVEFORM_INK, consolePaletteForTab,
    consolePaletteForSelection, paletteAdaptiveWash, INSPECTOR_TABS_ORDER,
    // ---- EditorTimelineWaveformCache.swift
    WAVEFORM_CACHE_SCHEMA_VERSION, WAVEFORM_CACHE_ENTRY_LIMIT, WAVEFORM_MAX_SAMPLES,
    WAVEFORM_CACHE_IDENTITY_VERSION, WAVEFORM_CACHE_SUBDIRECTORY,
    waveformCacheEntryLimit, waveformCacheDirectory, waveformSampleIsValid,
    waveformSamplesAreValid, waveformCacheEnvelopeAccepts, waveformCacheIdentityFields,
    waveformCacheIdentity, doubleBitPattern, waveformOverflowEvictionCount,
    waveformOverflowEvictions, waveformCacheEntryEligible, waveformCacheFileName,
    // ---- EditorKnobInput.swift
    KNOB_WHEEL_IDLE_TIMEOUT_MS, KNOB_CURSOR_IDLE, KNOB_CURSOR_ACTIVE, KNOB_INPUT_TRAITS,
    KNOB_TRACKING_OPTIONS, knobInputIsLive, knobHitTestEnabled, knobInputShouldFinish,
    knobPointerAction, knobMouseDownPlan, knobWheelAction, knobWheelShouldBegin,
    knobWheelCompletionIsCurrent, knobWheelEndEmitsEnd, knobFinishPlan,
    // ---- AppLocalization.swift
    APP_SUPPORTED_LANGUAGES, APP_LANGUAGE_FALLBACK, APP_LANGUAGE_DID_CHANGE,
    resolveAppLanguage, appLanguageSnapshot, appLocalizedString, LocalizedStringCache,
    AppLocalizationStore, appLocaleTag, localizeWindowTitle, formatWithArguments,
    // ---- EditorActionMenu.swift
    EDITOR_ACTION_MENU_MIN_WIDTH, EDITOR_ACTION_MENU_MAX_WIDTH,
    EDITOR_ACTION_MENU_WIDTH_SLACK, EDITOR_ACTION_MENU_MAX_CONTENT_HEIGHT,
    EDITOR_ACTION_MENU_INFO_SLACK, EDITOR_ACTION_MENU_ACTION_SLACK,
    EDITOR_ACTION_MENU_ICON_COLUMN, EDITOR_ACTION_MENU_ROW_HEIGHTS,
    EDITOR_ACTION_MENU_SEPARATOR_HEIGHT, EDITOR_ACTION_MENU_LAYOUT,
    EDITOR_ACTION_MENU_BUTTON_RADIUS, editorActionMenuWidth,
    editorActionMenuContentHeight, editorActionRowMinHeight, editorActionRowShowsIcon,
    editorActionRowCheckmarkOpacity, editorActionRowForeground, editorActionRowIsLit,
    editorActionRowFill, EDITOR_ACTION_ROW_SELECTED_FILL, editorActionRowBorderOpacity,
    EDITOR_ACTION_ROW_BORDER_WIDTH, editorActionRowOffset, editorActionRowScale,
    editorActionMenuReturnKeyAction, editorActionMenuPerformPlan,
    editorActionRowAccessibilityTraits, editorActionRowHelpText,
    // ---- ProjectMediaExchange.swift
    PROJECT_MEDIA_EXPORT_BASENAMES, PROJECT_MEDIA_EXPORT_FOLDER_SUFFIX,
    MEDIA_COPY_FALLBACK_EXTENSION, MEDIA_MINIMUM_DURATION, UNTITLED_RECORDING_NAME,
    CAMERA_REPLACEMENT_FOLDER_PREFIX, sanitizedMediaFilename, exportFolderBaseName,
    uniqueExportFolderName, mediaCopyExtension, mediaCopySourceIsReadable,
    mediaInspectionAccepts, cameraReplacementRequirements, cameraReplacementFolderName,
    cameraRelativePath, mediaExchangeErrorMessage, missingMediaFileMessage,
    missingMediaTrackMessage, mediaExportPlan,
    // ---- CaptureDeviceLifecycle.swift
    CAPTURE_DEVICE_OPERATION_DOMAINS, captureDeviceGenerationNext,
    CaptureDeviceGenerationState, CAPTURE_DEVICE_REFRESH_DELAYS_MS,
    captureDeviceRefreshShouldSleep, captureDeviceNotificationAction,
    captureDeviceRefreshPlan, captureDeviceRefreshShouldContinue,
    CAPTURE_DEVICE_CONNECTION_NOTIFICATIONS, CaptureDeviceLifecycle,
  } = m

  // ---------------------------------------------------------------------------
  // EditorPlaybackHoverPreview.swift（147 行）
  // ---------------------------------------------------------------------------
  check('hp.timescale', HOVER_SEEK_TIMESCALE, 60000)
  check('hp.tickNoEndpoints',
    hoverRenderTick({ hasEndpoints: false, mediaGeneration: 1, discontinuityID: 0, hoverPreviewTime: 3, duration: 10, cameraIsAvailable: true }), null)
  check('hp.tickNoPreview',
    hoverRenderTick({ hasEndpoints: true, mediaGeneration: 1, discontinuityID: 0, hoverPreviewTime: null, duration: 10, cameraIsAvailable: true }), null)
  {
    const tick = hoverRenderTick({ hasEndpoints: true, mediaGeneration: 7, discontinuityID: 2, hoverPreviewTime: 12.5, duration: 10, cameraIsAvailable: false })
    check('hp.tickClamped', tick.outputTime, 10)
    check('hp.tickGeneration', tick.mediaGeneration, 7)
    check('hp.tickDiscontinuity', tick.discontinuityID, 2)
    check('hp.tickItemTime', `${tick.itemTime.seconds},${tick.itemTime.timescale}`, '10,60000')
    check('hp.tickCamera', tick.cameraIsAvailable, false)
    check('hp.tickNotPlaying', tick.isPlaying, false)
  }

  check('hp.canStart',
    canStartHoverPreview({ isPlaying: false, scrubIsActive: false, hasPrimaryPlayer: true }), true)
  check('hp.cannotWhilePlaying',
    canStartHoverPreview({ isPlaying: true, scrubIsActive: false, hasPrimaryPlayer: true }), false)
  check('hp.cannotWhileScrubbing',
    canStartHoverPreview({ isPlaying: false, scrubIsActive: true, hasPrimaryPlayer: true }), false)
  check('hp.cannotWithoutPlayer',
    canStartHoverPreview({ isPlaying: false, scrubIsActive: false, hasPrimaryPlayer: false }), false)
  check('hp.targetClampLow', hoverPreviewTarget(-4, 10), 0)
  check('hp.targetClampHigh', hoverPreviewTarget(40, 10), 10)
  check('hp.targetKeep', hoverPreviewTarget(3.5, 10), 3.5)

  check('hp.scheduleOk',
    shouldScheduleHoverSeek({ hoverSeekTaskRunning: false, hoverSeekInFlightCount: 0, isPlaying: false, scrubIsActive: false }), true)
  check('hp.scheduleTaskRunning',
    shouldScheduleHoverSeek({ hoverSeekTaskRunning: true, hoverSeekInFlightCount: 0, isPlaying: false, scrubIsActive: false }), false)
  check('hp.scheduleInFlight',
    shouldScheduleHoverSeek({ hoverSeekTaskRunning: false, hoverSeekInFlightCount: 1, isPlaying: false, scrubIsActive: false }), false)
  check('hp.schedulePlaying',
    shouldScheduleHoverSeek({ hoverSeekTaskRunning: false, hoverSeekInFlightCount: 0, isPlaying: true, scrubIsActive: false }), false)

  {
    const idle = hoverPreviewEndPlan({ hoverPreviewTime: null, hoverSeekInFlightCount: 0, hoverSeekTaskRunning: false, coalescerPendingTarget: null, hasPrimaryPlayer: true, restoreTransport: true })
    check('hp.endIdleInvalidate', idle.shouldInvalidate, false)

    const previewing = hoverPreviewEndPlan({ hoverPreviewTime: 4, hoverSeekInFlightCount: 0, hoverSeekTaskRunning: false, coalescerPendingTarget: null, hasPrimaryPlayer: true, restoreTransport: true })
    check('hp.endPreviewInvalidate', previewing.shouldInvalidate, true)
    check('hp.endPreviewWasPreviewing', previewing.wasPreviewing, true)
    check('hp.endPreviewNeedsRestore', previewing.needsTransportRestore, true)
    check('hp.endPreviewRestores', previewing.shouldRestoreTransport, true)

    const handoff = hoverPreviewEndPlan({ hoverPreviewTime: 4, hoverSeekInFlightCount: 0, hoverSeekTaskRunning: false, coalescerPendingTarget: null, hasPrimaryPlayer: true, restoreTransport: false })
    check('hp.endHandoffInvalidate', handoff.shouldInvalidate, true)
    check('hp.endHandoffNoRestore', handoff.shouldRestoreTransport, false)

    const inFlightOnly = hoverPreviewEndPlan({ hoverPreviewTime: null, hoverSeekInFlightCount: 2, hoverSeekTaskRunning: false, coalescerPendingTarget: null, hasPrimaryPlayer: true, restoreTransport: true })
    check('hp.endInFlightOnlyNotPreviewing', inFlightOnly.wasPreviewing, false)
    check('hp.endInFlightOnlyRestores', inFlightOnly.shouldRestoreTransport, true)

    const scheduledOnly = hoverPreviewEndPlan({ hoverPreviewTime: null, hoverSeekInFlightCount: 0, hoverSeekTaskRunning: true, coalescerPendingTarget: 5, hasPrimaryPlayer: true, restoreTransport: true })
    check('hp.endScheduledInvalidate', scheduledOnly.shouldInvalidate, true)
    check('hp.endScheduledNoRestore', scheduledOnly.shouldRestoreTransport, false)

    const noPlayer = hoverPreviewEndPlan({ hoverPreviewTime: 4, hoverSeekInFlightCount: 0, hoverSeekTaskRunning: false, coalescerPendingTarget: null, hasPrimaryPlayer: false, restoreTransport: true })
    check('hp.endNoPlayerNeedsRestore', noPlayer.needsTransportRestore, true)
    check('hp.endNoPlayerNoSeek', noPlayer.shouldRestoreTransport, false)
  }

  check('hp.publishOk',
    hoverSeekResultShouldPublish({ belongsToCurrentHoverSession: true, seekTokenMatches: true, generationMatches: true, finished: true }), true)
  check('hp.publishOtherSession',
    hoverSeekResultShouldPublish({ belongsToCurrentHoverSession: false, seekTokenMatches: true, generationMatches: true, finished: true }), false)
  check('hp.publishStaleToken',
    hoverSeekResultShouldPublish({ belongsToCurrentHoverSession: true, seekTokenMatches: false, generationMatches: true, finished: true }), false)
  check('hp.publishStaleGeneration',
    hoverSeekResultShouldPublish({ belongsToCurrentHoverSession: true, seekTokenMatches: true, generationMatches: false, finished: true }), false)
  check('hp.publishUnfinished',
    hoverSeekResultShouldPublish({ belongsToCurrentHoverSession: true, seekTokenMatches: true, generationMatches: true, finished: false }), false)
  check('hp.inFlightDecrement', hoverInFlightCountAfterLanding(2, true), 1)
  check('hp.inFlightFloor', hoverInFlightCountAfterLanding(0, true), 0)
  check('hp.inFlightIgnoredForOtherSession', hoverInFlightCountAfterLanding(2, false), 2)
  check('hp.restoreClampLow', hoverRestoreTarget(-1, 10), 0)
  check('hp.restoreClampHigh', hoverRestoreTarget(20, 10), 10)
  check('hp.restoreKeep', hoverRestoreTarget(4, 10), 4)

  {
    const host = {
      playing: false,
      scrubbing: false,
      duration: 10,
      isPlaying() { return this.playing },
      scrubIsActive() { return this.scrubbing },
      duration() { return this.duration },
      outputTime() { return 0 },
      cancelPendingSeeks() {},
      seekTransport: async () => true,
    }
    const hover = new EditorHoverPreview()
    check('hp.machineInitialTime', hover.hoverPreviewTime, null)
    check('hp.machineRequestWhilePlaying', (() => { host.playing = true; const ok = hover.request(2, 10, host); host.playing = false; return ok })(), false)
    check('hp.machineRequestOk', hover.request(2, 10, host), true)
    check('hp.machinePending', hover.pendingHoverTarget, 2)
    check('hp.machinePendingClamped', (() => { hover.request(20, 10, host); return hover.pendingHoverTarget })(), 10)
    check('hp.machineTakePending', hover.takePending(), 10)
    check('hp.machineTakePendingClears', hover.pendingHoverTarget, null)
    const generation = hover.beginSeek()
    check('hp.machineInFlight', hover.inFlightCount, 1)
    check('hp.machineLandMatch', hover.land(generation), 0)
    check('hp.machineLandOtherSession', (() => { hover.beginSeek(); return hover.land(generation + 99) })(), 1)
    hover.publish(3)
    check('hp.machinePublished', hover.hoverPreviewTime, 3)
    const plan = hover.end(true, host)
    check('hp.machineEndPlanInvalidate', plan.shouldInvalidate, true)
    check('hp.machineEndCleared', hover.hoverPreviewTime, null)
    check('hp.machineEndInFlight', hover.inFlightCount, 0)
    check('hp.machineEndGeneration', hover.hoverGeneration, 1)
  }

  // ---------------------------------------------------------------------------
  // EditorInspectorPalette.swift（149 行）
  // ---------------------------------------------------------------------------
  check('pal.scrollSpace', EDITOR_CONSOLE_SCROLL_SPACE, 'inspector.scroll')
  check('pal.tabOrder', INSPECTOR_TABS_ORDER.join(','), 'frame,opening,zoom,cursor,camera,audio')
  {
    const rgb = paletteRGB(0xb5e655)
    check('pal.rgbRed', rgb.r, 181 / 255)
    check('pal.rgbGreen', rgb.g, 230 / 255)
    check('pal.rgbBlue', rgb.b, 85 / 255)
    check('pal.rgbRoundTrip', rgbHex(rgb), '#b5e655')
    check('pal.rgbBlack', rgbHex(paletteRGB(0x000000)), '#000000')
    check('pal.rgbWhite', rgbHex(paletteRGB(0xffffff)), '#ffffff')
  }
  check('pal.liftFraction', CONSOLE_LIFTED_FILL_FRACTION, 0.38)
  {
    const lifted = blendTowardWhite({ r: 0, g: 0, b: 0 }, 0.38)
    check('pal.liftBlack', lifted.r, 0.38)
    const untouched = blendTowardWhite({ r: 1, g: 1, b: 1 }, 0.38)
    check('pal.liftWhite', untouched.r, 1)
    const clamped = blendTowardWhite({ r: 0.5, g: 0.5, b: 0.5 }, 5)
    check('pal.liftClamp', clamped.r, 1)
  }
  check('pal.softAlphaLight', CONSOLE_SOFT_ALPHA.light, 0.24)
  check('pal.softAlphaDark', CONSOLE_SOFT_ALPHA.dark, 0.2)
  check('pal.rgbaLight', rgbaString({ r: 181 / 255, g: 230 / 255, b: 85 / 255 }, 0.24),
    'rgba(181, 230, 85, 0.24)')
  check('pal.rgbaDark', rgbaString({ r: 181 / 255, g: 230 / 255, b: 85 / 255 }, 0.2),
    'rgba(181, 230, 85, 0.2)')

  {
    const zoom = EDITOR_CONSOLE_TRACKS.zoom
    check('pal.zoomFill', zoom.fill, '#b5e655')
    check('pal.zoomStrokeLight', zoom.stroke.light, '#5a9e1c')
    check('pal.zoomStrokeDark', zoom.stroke.dark, '#b5e655')
    check('pal.zoomInk', zoom.ink, '#223400')
    check('pal.zoomTextLight', zoom.text.light, '#2f5a05')
    check('pal.zoomTextDark', zoom.text.dark, '#b5e655')
    check('pal.zoomSoftLight', zoom.soft.light, 'rgba(181, 230, 85, 0.24)')
    check('pal.zoomSoftDark', zoom.soft.dark, 'rgba(181, 230, 85, 0.2)')
    check('pal.zoomSoftInkLight', zoom.softInk.light, '#223400')
    check('pal.zoomSoftInkLifted', zoom.softInk.dark !== zoom.fill, true)
  }

  check('pal.trackHexOrder', Object.keys(EDITOR_CONSOLE_TRACK_HEX).join(','),
    'zoom,screenMotion,cameraMotion,overlay,cameraSync')
  check('pal.trackHues', Object.values(EDITOR_CONSOLE_TRACK_HUES).join(','), '80,45,18,172,340')
  check('pal.screenMotionFill', EDITOR_CONSOLE_TRACKS.screenMotion.fill, '#f7c548')
  check('pal.cameraMotionFill', EDITOR_CONSOLE_TRACKS.cameraMotion.fill, '#ff8a5c')
  check('pal.overlayFill', EDITOR_CONSOLE_TRACKS.overlay.fill, '#45cbb8')
  check('pal.cameraSyncFill', EDITOR_CONSOLE_TRACKS.cameraSync.fill, '#f27e9f')
  check('pal.vividMatchesTable',
    vividPalette(EDITOR_CONSOLE_TRACK_HEX.zoom).fill, EDITOR_CONSOLE_TRACKS.zoom.fill)

  check('pal.primaryIsShared',
    consolePaletteForTab('zoom') === EDITOR_CONSOLE_PRIMARY, true)
  check('pal.allTabsPrimary',
    INSPECTOR_TABS_ORDER.every((tab) => consolePaletteForTab(tab) === EDITOR_CONSOLE_PRIMARY), true)
  check('pal.selectionZoom', consolePaletteForSelection('zoom') === EDITOR_CONSOLE_TRACKS.zoom, true)
  check('pal.selectionZoomTrack', consolePaletteForSelection('zoomTrack') === EDITOR_CONSOLE_TRACKS.zoom, true)
  check('pal.selectionScreenMotion',
    consolePaletteForSelection('screenMotion') === EDITOR_CONSOLE_TRACKS.screenMotion, true)
  check('pal.selectionCameraMotion',
    consolePaletteForSelection('cameraMotion') === EDITOR_CONSOLE_TRACKS.cameraMotion, true)
  check('pal.selectionMosaic',
    consolePaletteForSelection('mosaic') === EDITOR_CONSOLE_TRACKS.overlay, true)
  check('pal.selectionSticker',
    consolePaletteForSelection('sticker') === EDITOR_CONSOLE_TRACKS.overlay, true)
  check('pal.selectionCanvas', consolePaletteForSelection('canvas') === EDITOR_CONSOLE_PRIMARY, true)
  check('pal.selectionNull', consolePaletteForSelection(null) === EDITOR_CONSOLE_PRIMARY, true)
  check('pal.waveformInkLight', EDITOR_CONSOLE_WAVEFORM_INK.lightAlpha, 0.34)
  check('pal.waveformInkDark', EDITOR_CONSOLE_WAVEFORM_INK.darkAlpha, 0.4)
  {
    const wash = paletteAdaptiveWash(EDITOR_CONSOLE_TRACKS.zoom, 0.5, 0.3)
    check('pal.washLight', wash.light, 'rgba(181, 230, 85, 0.5)')
    check('pal.washDark', wash.dark, 'rgba(181, 230, 85, 0.3)')
  }

  // ---------------------------------------------------------------------------
  // EditorTimelineWaveformCache.swift（149 行）
  // ---------------------------------------------------------------------------
  check('wfc.schemaVersion', WAVEFORM_CACHE_SCHEMA_VERSION, 2)
  check('wfc.entryLimit', WAVEFORM_CACHE_ENTRY_LIMIT, 24)
  check('wfc.maxSamples', WAVEFORM_MAX_SAMPLES, 6000)
  check('wfc.identityVersion', WAVEFORM_CACHE_IDENTITY_VERSION, 'waveform-v1')
  check('wfc.subdirectory', WAVEFORM_CACHE_SUBDIRECTORY, 'cn.laogou.dogsc/Waveforms')
  check('wfc.dirJoin', waveformCacheDirectory('/root'), '/root/cn.laogou.dogsc/Waveforms')
  check('wfc.dirTrailingSlash', waveformCacheDirectory('/root/'), '/root/cn.laogou.dogsc/Waveforms')
  check('wfc.limitFloor', waveformCacheEntryLimit(0), 1)
  check('wfc.limitNegative', waveformCacheEntryLimit(-3), 1)
  check('wfc.limitKeep', waveformCacheEntryLimit(24), 24)
  check('wfc.sampleZero', waveformSampleIsValid(0), true)
  check('wfc.sampleOne', waveformSampleIsValid(1), true)
  check('wfc.sampleNegative', waveformSampleIsValid(-0.01), false)
  check('wfc.sampleAbove', waveformSampleIsValid(1.01), false)
  check('wfc.sampleNaN', waveformSampleIsValid(Number.NaN), false)
  check('wfc.samplesValid', waveformSamplesAreValid([0, 0.5, 1], 3), true)
  check('wfc.samplesCountMismatch', waveformSamplesAreValid([0, 0.5], 3), false)
  check('wfc.samplesBadValue', waveformSamplesAreValid([0, 2, 1], 3), false)

  check('wfc.envelopeNull', waveformCacheEnvelopeAccepts(null, 3), false)
  check('wfc.envelopeVersionMismatch',
    waveformCacheEnvelopeAccepts({ schemaVersion: 1, samples: [0, 0, 0] }, 3), false)
  check('wfc.envelopeOk',
    waveformCacheEnvelopeAccepts({ schemaVersion: 2, samples: [0, 0.5, 1] }, 3), true)
  check('wfc.envelopeCountMismatch',
    waveformCacheEnvelopeAccepts({ schemaVersion: 2, samples: [0, 1] }, 3), false)

  {
    const version = {
      standardizedPath: '/media/screen.mov',
      fileSystemNumber: 12345,
      fileNumber: 678,
      fileSize: 99_000_000,
      modificationDate: 700_000_000.25,
    }
    const range = { start: 1.5, end: 11.5 }
    const fields = waveformCacheIdentityFields({ version, sourceRange: range, sampleCount: 6000 })
    check('wfc.fieldCount', fields.length, 9)
    check('wfc.fieldPrefix', fields[0], 'waveform-v1')
    check('wfc.fieldPath', fields[1], '/media/screen.mov')
    check('wfc.fieldFileSystem', fields[2], '12345')
    check('wfc.fieldFileNumber', fields[3], '678')
    check('wfc.fieldFileSize', fields[4], '99000000')
    check('wfc.fieldModification', fields[5], '700000000.25')
    check('wfc.fieldStart', fields[6], '1.5')
    check('wfc.fieldDuration', fields[7], '10')
    check('wfc.fieldSampleCount', fields[8], '6000')
    check('wfc.identitySeparator', waveformCacheIdentity({ version, sourceRange: range, sampleCount: 6000 }).split('\u0000').length, 9)

    const missing = waveformCacheIdentityFields({
      version: { standardizedPath: '/a.mov', fileSystemNumber: null, fileNumber: null, fileSize: null, modificationDate: null },
      sourceRange: { start: 0, end: 1 },
      sampleCount: 10,
    })
    check('wfc.fieldPlaceholders', missing.slice(2, 6).join(','), '-,-,-,-')

    // 时长相同但区间不同的两段必须得到不同的键
    const a = waveformCacheIdentity({ version, sourceRange: { start: 0, end: 10 }, sampleCount: 100 })
    const b = waveformCacheIdentity({ version, sourceRange: { start: 5, end: 15 }, sampleCount: 100 })
    check('wfc.identityDistinguishesOffset', a !== b, true)
    const sameA = waveformCacheIdentity({ version, sourceRange: { start: 0, end: 10 }, sampleCount: 100 })
    check('wfc.identityStable', a === sameA, true)
  }

  check('wfc.bitPatternZero', doubleBitPattern(0), '0')
  check('wfc.bitPatternNegativeZero', doubleBitPattern(-0), '-0')
  check('wfc.bitPatternNaN', doubleBitPattern(Number.NaN), 'nan')
  check('wfc.bitPatternValue', doubleBitPattern(1.25), '1.25')

  check('wfc.evictionNone', waveformOverflowEvictionCount(24, 24), 0)
  check('wfc.evictionSome', waveformOverflowEvictionCount(30, 24), 6)
  check('wfc.evictionLimitFloor', waveformOverflowEvictionCount(5, 0), 4)
  {
    const evicted = waveformOverflowEvictions([
      { name: 'b.plist', modifiedAt: 20 },
      { name: 'a.plist', modifiedAt: 10 },
      { name: 'c.plist', modifiedAt: 30 },
    ], 2)
    check('wfc.evictOldestFirst', evicted.join(','), 'a.plist')
  }
  check('wfc.entryEligible', waveformCacheEntryEligible({ pathExtension: 'plist', isRegularFile: true }), true)
  check('wfc.entryDirectory', waveformCacheEntryEligible({ pathExtension: 'plist', isRegularFile: false }), false)
  check('wfc.entryOtherExtension', waveformCacheEntryEligible({ pathExtension: 'json', isRegularFile: true }), false)
  check('wfc.fileName', waveformCacheFileName('abc'), 'abc.plist')

  // ---------------------------------------------------------------------------
  // EditorKnobInput.swift（153 行）
  // ---------------------------------------------------------------------------
  check('ki.idleTimeout', KNOB_WHEEL_IDLE_TIMEOUT_MS, 220)
  check('ki.idleCursor', KNOB_CURSOR_IDLE, 'openHand')
  check('ki.activeCursor', KNOB_CURSOR_ACTIVE, 'closedHand')
  check('ki.traits', `${KNOB_INPUT_TRAITS.isFlipped},${KNOB_INPUT_TRAITS.mouseDownCanMoveWindow},${KNOB_INPUT_TRAITS.acceptsFirstMouse}`,
    'true,false,true')
  check('ki.trackingOptions', KNOB_TRACKING_OPTIONS.join(','),
    'mouseEnteredAndExited,activeInKeyWindow,inVisibleRect')
  check('ki.liveEnabled', knobInputIsLive(true), true)
  check('ki.liveDisabled', knobInputIsLive(false), false)
  check('ki.hitTestEnabled', knobHitTestEnabled(true), true)
  check('ki.hitTestDisabled', knobHitTestEnabled(false), false)
  check('ki.finishNoWindow', knobInputShouldFinish({ hasWindow: false, windowResignedKey: false }), true)
  check('ki.finishResignedKey', knobInputShouldFinish({ hasWindow: true, windowResignedKey: true }), true)
  check('ki.finishStay', knobInputShouldFinish({ hasWindow: true, windowResignedKey: false }), false)

  check('ki.pointerHoverIn', knobPointerAction({ event: 'entered', rotating: false }), 'hoverIn')
  check('ki.pointerHoverOut', knobPointerAction({ event: 'exited', rotating: false }), 'hoverOut')
  check('ki.pointerDragged', knobPointerAction({ event: 'dragged', rotating: true }), 'dragChange')
  check('ki.pointerDraggedIdle', knobPointerAction({ event: 'dragged', rotating: false }), 'ignore')
  check('ki.pointerUp', knobPointerAction({ event: 'up', rotating: true }), 'dragEnd')
  check('ki.pointerUpIdle', knobPointerAction({ event: 'up', rotating: false }), 'ignore')
  check('ki.mouseDownBegin', knobMouseDownPlan({ isEnabled: true, dragBeginAccepted: true }).beginDrag, true)
  check('ki.mouseDownRejected', knobMouseDownPlan({ isEnabled: true, dragBeginAccepted: false }).beginDrag, false)
  check('ki.mouseDownDisabled', knobMouseDownPlan({ isEnabled: false, dragBeginAccepted: true }).beginDrag, false)
  check('ki.mouseDownAlwaysFinishesWheel', knobMouseDownPlan({ isEnabled: false, dragBeginAccepted: false }).finishWheel, true)

  {
    const base = {
      isEnabled: true, isKeyWindow: true, rotating: false, hasCommandModifier: false,
      momentumPhaseEmpty: true, phaseEndedOrCancelled: false,
      vertical: -40, horizontal: 0, precise: true, inverted: false, fine: false,
      scrolling: false, wheelBeginAccepted: true,
    }
    check('ki.wheelBegin', knobWheelAction(base).kind, 'begin')
    check('ki.wheelChange', knobWheelAction({ ...base, scrolling: true }).kind, 'change')
    check('ki.wheelBeginRejected', knobWheelAction({ ...base, wheelBeginAccepted: false }).kind, 'passThrough')
    check('ki.wheelDisabled', knobWheelAction({ ...base, isEnabled: false }).kind, 'passThrough')
    check('ki.wheelNotKeyWindow', knobWheelAction({ ...base, isKeyWindow: false }).kind, 'passThrough')
    check('ki.wheelRotating', knobWheelAction({ ...base, rotating: true }).kind, 'passThrough')
    check('ki.wheelCommand', knobWheelAction({ ...base, hasCommandModifier: true }).kind, 'passThrough')
    check('ki.wheelMomentum', knobWheelAction({ ...base, momentumPhaseEmpty: false }).kind, 'finishWheel')
    check('ki.wheelPhaseEnded', knobWheelAction({ ...base, phaseEndedOrCancelled: true }).kind, 'finishWheel')
    check('ki.wheelHorizontalOnly', knobWheelAction({ ...base, vertical: 0, horizontal: 40 }).kind, 'passThrough')
    check('ki.wheelInvertedFlips', (() => {
      const forward = knobWheelAction({ ...base, vertical: -40 })
      const inverted = knobWheelAction({ ...base, vertical: -40, inverted: true })
      return forward.delta * inverted.delta < 0
    })(), true)
  }

  check('ki.wheelShouldBegin', knobWheelShouldBegin({ scrolling: false, wheelBeginAccepted: true }), true)
  check('ki.wheelShouldBeginAlready', knobWheelShouldBegin({ scrolling: true, wheelBeginAccepted: true }), false)
  check('ki.wheelShouldBeginRejected', knobWheelShouldBegin({ scrolling: false, wheelBeginAccepted: false }), false)
  check('ki.completionCurrent', knobWheelCompletionIsCurrent(3, 3), true)
  check('ki.completionStale', knobWheelCompletionIsCurrent(4, 3), false)
  check('ki.wheelEndEmits', knobWheelEndEmitsEnd(true), true)
  check('ki.wheelEndSilent', knobWheelEndEmitsEnd(false), false)
  {
    const plan = knobFinishPlan({ scrolling: true, rotating: true })
    check('ki.finishPlan', `${plan.finishWheel},${plan.endDrag},${plan.setHoverOut},${plan.invalidateCursorRects}`,
      'true,true,true,true')
    const idle = knobFinishPlan({ scrolling: false, rotating: false })
    check('ki.finishPlanIdle', `${idle.finishWheel},${idle.endDrag},${idle.setHoverOut}`,
      'false,false,true')
  }

  // ---------------------------------------------------------------------------
  // AppLocalization.swift（159 行）
  // ---------------------------------------------------------------------------
  check('loc.supported', APP_SUPPORTED_LANGUAGES.join(','), 'en,zh-Hans')
  check('loc.fallback', APP_LANGUAGE_FALLBACK, 'en')
  check('loc.notification', APP_LANGUAGE_DID_CHANGE, 'cn.laogou.dogsc.language.changed')
  check('loc.resolveZh',
    resolveAppLanguage({ preferenceLanguages: ['zh-Hans'], systemLanguages: [] }), 'zh-Hans')
  check('loc.resolveZhHant',
    resolveAppLanguage({ preferenceLanguages: ['zh-Hant'], systemLanguages: [] }), 'zh-Hans')
  check('loc.resolveEnUS',
    resolveAppLanguage({ preferenceLanguages: ['en-US'], systemLanguages: [] }), 'en')
  check('loc.resolveUnknown',
    resolveAppLanguage({ preferenceLanguages: ['fr-FR'], systemLanguages: [] }), 'en')
  check('loc.resolveFallsBackToSystem',
    resolveAppLanguage({ preferenceLanguages: null, systemLanguages: ['zh-Hans'] }), 'zh-Hans')
  check('loc.resolvePreferenceWins',
    resolveAppLanguage({ preferenceLanguages: ['en'], systemLanguages: ['zh-Hans'] }), 'en')
  check('loc.resolveEmpty',
    resolveAppLanguage({ preferenceLanguages: [], systemLanguages: ['en'] }), 'en')
  check('loc.snapshot', appLanguageSnapshot('zh-Hans').locale, 'zh-Hans')
  check('loc.localeTag', appLocaleTag(appLanguageSnapshot('en')), 'en')
  check('loc.localizedHit', appLocalizedString('确定', { 确定: 'OK' }), 'OK')
  check('loc.localizedMiss', appLocalizedString('确定', {}), '确定')

  {
    const cache = new LocalizedStringCache()
    let calls = 0
    const first = cache.string('k', () => { calls += 1; return 'v' })
    const second = cache.string('k', () => { calls += 1; return 'v2' })
    check('loc.cacheFirst', first, 'v')
    check('loc.cacheSecond', second, 'v')
    check('loc.cacheResolveOnce', calls, 1)
    check('loc.cacheSize', cache.size, 1)
    cache.reset()
    check('loc.cacheReset', cache.size, 0)
  }

  {
    const store = new AppLocalizationStore({ identifier: 'en', table: { 打开: 'Open' } })
    check('loc.storeInitial', store.language.identifier, 'en')
    check('loc.storeTranslate', store.localizedString('打开'), 'Open')
    check('loc.storeMissingKey', store.localizedString('关闭'), '关闭')
    check('loc.storeApplySame', store.apply('en'), false)
    check('loc.storeApplyNew', store.apply('zh-Hans'), true)
    check('loc.storeSwitched', store.language.identifier, 'zh-Hans')
    check('loc.storeLocale', store.locale, 'zh-Hans')
  }

  check('loc.formatSingle', formatWithArguments('%d 项已导出', []), '%d 项已导出')
  check('loc.formatOne', formatWithArguments('已导出 %d 项', []), '已导出 %d 项')
  check('loc.formatTwo', formatWithArguments('%@ / %@', ['a', 'b']), 'a / b')
  check('loc.formatMissingArgument', formatWithArguments('%@ %@', ['a']), 'a %@')
  check('loc.titleNoPrefix', localizeWindowTitle({ key: '设置', prefix: null, arguments: [], translate: (k) => k }), '设置')
  check('loc.titleWithPrefix',
    localizeWindowTitle({ key: '设置', prefix: 'DogSC', arguments: [], translate: (k) => k }), 'DogSC 设置')
  check('loc.titleWithArguments',
    localizeWindowTitle({ key: '导出 %@', prefix: null, arguments: ['项目 A'], translate: (k) => k }),
    '导出 项目 A')

  // ---------------------------------------------------------------------------
  // EditorActionMenu.swift（159 行）
  // ---------------------------------------------------------------------------
  check('am.minWidth', EDITOR_ACTION_MENU_MIN_WIDTH, 270)
  check('am.maxWidth', EDITOR_ACTION_MENU_MAX_WIDTH, 360)
  check('am.widthSlack', EDITOR_ACTION_MENU_WIDTH_SLACK, 2)
  check('am.maxContentHeight', EDITOR_ACTION_MENU_MAX_CONTENT_HEIGHT, 360)
  check('am.infoSlack', EDITOR_ACTION_MENU_INFO_SLACK, 36)
  check('am.actionSlack', EDITOR_ACTION_MENU_ACTION_SLACK, 88)
  check('am.iconColumn', EDITOR_ACTION_MENU_ICON_COLUMN, 34)
  check('am.rowHeights',
    `${EDITOR_ACTION_MENU_ROW_HEIGHTS.separator},${EDITOR_ACTION_MENU_ROW_HEIGHTS.info},${EDITOR_ACTION_MENU_ROW_HEIGHTS.actionCompact},${EDITOR_ACTION_MENU_ROW_HEIGHTS.actionWithDetail}`,
    '15,40,40,56')
  check('am.separatorHeight', EDITOR_ACTION_MENU_SEPARATOR_HEIGHT, 6)
  check('am.buttonRadius', EDITOR_ACTION_MENU_BUTTON_RADIUS, 'capsule')
  check('am.layoutGaps', `${EDITOR_ACTION_MENU_LAYOUT.outerSpacing},${EDITOR_ACTION_MENU_LAYOUT.rowSpacing},${EDITOR_ACTION_MENU_LAYOUT.cardPadding}`,
    '4,4,8')
  check('am.rowPadding', EDITOR_ACTION_MENU_LAYOUT.rowHorizontalPadding, 12)
  check('am.iconTile', `${EDITOR_ACTION_MENU_LAYOUT.iconTileSize},${EDITOR_ACTION_MENU_LAYOUT.iconGlyphSize}`,
    '30,15')

  const measure = (text) => text.length * 7
  check('am.widthMin', editorActionMenuWidth([{ kind: 'info', title: 'info' }], measure), 270)
  check('am.widthMiddle',
    editorActionMenuWidth([{ kind: 'action', title: 'x'.repeat(30) }], measure), 300)
  check('am.widthCapped',
    editorActionMenuWidth([{ kind: 'action', title: 'x'.repeat(45) }], measure), 360)
  check('am.widthWithIcon',
    editorActionMenuWidth([{ kind: 'action', title: 'x'.repeat(30), systemImage: 'plus' }], measure), 334)
  check('am.widthDetailDominates',
    editorActionMenuWidth([{ kind: 'action', title: 'x'.repeat(5), detail: 'y'.repeat(30) }], measure), 300)
  check('am.widthSeparatorOnly',
    editorActionMenuWidth([{ kind: 'separator', title: '' }], measure), 270)
  check('am.widthEmpty', editorActionMenuWidth([], measure), 270)
  check('am.widthInfoWins',
    editorActionMenuWidth([
      { kind: 'info', title: 'x'.repeat(40) },
      { kind: 'action', title: 'y'.repeat(10) },
    ], measure), 318)

  check('am.heightMixed', editorActionMenuContentHeight([
    { kind: 'separator', title: '' },
    { kind: 'info', title: 'i' },
    { kind: 'action', title: 'a' },
    { kind: 'action', title: 'b', detail: 'd' },
  ]), 151)
  check('am.heightCapped', editorActionMenuContentHeight(
    Array.from({ length: 10 }, (_, i) => ({ kind: 'action', title: `a${i}`, detail: 'd' }))
  ), 360)
  check('am.heightEmpty', editorActionMenuContentHeight([]), 0)

  check('am.rowMinHeightCompact', editorActionRowMinHeight({ kind: 'action', title: 'a' }), 36)
  check('am.rowMinHeightDetail', editorActionRowMinHeight({ kind: 'action', title: 'a', detail: 'd' }), 52)
  check('am.rowShowsIcon', editorActionRowShowsIcon({ kind: 'action', title: 'a', systemImage: 'plus' }), true)
  check('am.rowHidesIcon', editorActionRowShowsIcon({ kind: 'action', title: 'a', systemImage: null }), false)
  check('am.checkmarkOn', editorActionRowCheckmarkOpacity(true), 1)
  check('am.checkmarkOff', editorActionRowCheckmarkOpacity(false), 0)

  check('am.foregroundIdle', editorActionRowForeground({ isEnabled: true, hovered: false }), 0.86)
  check('am.foregroundHover', editorActionRowForeground({ isEnabled: true, hovered: true }), 0.96)
  check('am.foregroundDisabled', editorActionRowForeground({ isEnabled: false, hovered: true }), 0.32)
  check('am.litEnabledHover', editorActionRowIsLit({ isEnabled: true, hovered: true }), true)
  check('am.litDisabledHover', editorActionRowIsLit({ isEnabled: false, hovered: true }), false)

  check('am.fillPressed',
    editorActionRowFill({ isEnabled: true, isPressed: true, hovered: false, selected: false }).kind, 'pressed')
  check('am.fillHover',
    editorActionRowFill({ isEnabled: true, isPressed: false, hovered: true, selected: false }).kind, 'hover')
  check('am.fillSelected',
    editorActionRowFill({ isEnabled: true, isPressed: false, hovered: false, selected: true }).kind, 'selected')
  check('am.fillSelectedOpacity', EDITOR_ACTION_ROW_SELECTED_FILL, 0.045)
  check('am.fillNone',
    editorActionRowFill({ isEnabled: true, isPressed: false, hovered: false, selected: false }).kind, 'none')
  check('am.fillDisabledPressed',
    editorActionRowFill({ isEnabled: false, isPressed: true, hovered: true, selected: true }).kind, 'selected')
  check('am.borderLit', editorActionRowBorderOpacity(true), 0.06)
  check('am.borderIdle', editorActionRowBorderOpacity(false), 0)
  check('am.borderWidth', EDITOR_ACTION_ROW_BORDER_WIDTH, 0.5)
  check('am.offsetHover',
    editorActionRowOffset({ isEnabled: true, hovered: true, reducesMotion: false }), 2)
  check('am.offsetReduced',
    editorActionRowOffset({ isEnabled: true, hovered: true, reducesMotion: true }), 0)
  check('am.offsetIdle',
    editorActionRowOffset({ isEnabled: true, hovered: false, reducesMotion: false }), 0)
  check('am.scalePressed',
    editorActionRowScale({ isEnabled: true, isPressed: true, reducesMotion: false }), 0.985)
  check('am.scaleReduced',
    editorActionRowScale({ isEnabled: true, isPressed: true, reducesMotion: true }), 1)
  check('am.scaleIdle',
    editorActionRowScale({ isEnabled: true, isPressed: false, reducesMotion: false }), 1)
  check('am.returnPerforms', editorActionMenuReturnKeyAction({ isEnabled: true, modifiers: [] }), 'perform')
  check('am.returnWithModifier',
    editorActionMenuReturnKeyAction({ isEnabled: true, modifiers: ['shift'] }), 'ignored')
  check('am.returnDisabled',
    editorActionMenuReturnKeyAction({ isEnabled: false, modifiers: [] }), 'ignored')
  check('am.performPlan', editorActionMenuPerformPlan().dismissFirst, true)
  check('am.traitsOn', editorActionRowAccessibilityTraits(true).join(','), 'selected')
  check('am.traitsOff', editorActionRowAccessibilityTraits(false).length, 0)
  check('am.helpUsesDetail',
    editorActionRowHelpText({ kind: 'action', title: 'a', detail: 'd' }), 'd')
  check('am.helpFallsBack', editorActionRowHelpText({ kind: 'action', title: 'a' }), 'a')

  // ---------------------------------------------------------------------------
  // ProjectMediaExchange.swift（164 行）
  // ---------------------------------------------------------------------------
  check('pmx.basenames',
    `${PROJECT_MEDIA_EXPORT_BASENAMES.screen},${PROJECT_MEDIA_EXPORT_BASENAMES.camera},${PROJECT_MEDIA_EXPORT_BASENAMES.microphone}`,
    '屏幕,摄像头,麦克风')
  check('pmx.folderSuffix', PROJECT_MEDIA_EXPORT_FOLDER_SUFFIX, '-源文件')
  check('pmx.audioFallback', MEDIA_COPY_FALLBACK_EXTENSION.audio, 'm4a')
  check('pmx.videoFallback', MEDIA_COPY_FALLBACK_EXTENSION.video, 'mov')
  check('pmx.minimumDuration', MEDIA_MINIMUM_DURATION, 0.01)
  check('pmx.untitled', UNTITLED_RECORDING_NAME, '未命名录制')
  check('pmx.folderPrefix', CAMERA_REPLACEMENT_FOLDER_PREFIX, 'camera-replacement-')

  check('pmx.sanitizeSlash', sanitizedMediaFilename('a/b'), 'a-b')
  check('pmx.sanitizeColon', sanitizedMediaFilename('a:b'), 'a-b')
  check('pmx.sanitizeBoth', sanitizedMediaFilename('a/b:c/d'), 'a-b-c-d')
  check('pmx.sanitizeTrim', sanitizedMediaFilename('  录制  '), '录制')
  check('pmx.sanitizeEmpty', sanitizedMediaFilename('   '), '未命名录制')
  check('pmx.sanitizeKeepsSpaces', sanitizedMediaFilename('项目 一'), '项目 一')
  check('pmx.exportBase', exportFolderBaseName('项目 A'), '项目 A-源文件')
  check('pmx.exportBaseEmpty', exportFolderBaseName(''), '未命名录制-源文件')

  {
    const taken = new Set(['X', 'X-2', 'X-3'])
    check('pmx.uniqueFirst', uniqueExportFolderName('Y', (n) => n === 'Y'), 'Y-2')
    check('pmx.uniqueSkipsExisting', uniqueExportFolderName('X', (n) => taken.has(n)), 'X-4')
    check('pmx.uniqueFree', uniqueExportFolderName('Z', () => false), 'Z')
  }

  check('pmx.extLowered', mediaCopyExtension('/a/b.MOV', PROJECT_MEDIA_EXPORT_BASENAMES.camera), 'mov')
  check('pmx.extAudioFallback', mediaCopyExtension('/a/b', PROJECT_MEDIA_EXPORT_BASENAMES.microphone), 'm4a')
  check('pmx.extAudioEnglish', mediaCopyExtension('/a/b', 'microphone'), 'm4a')
  check('pmx.extVideoFallback', mediaCopyExtension('/a/b', PROJECT_MEDIA_EXPORT_BASENAMES.screen), 'mov')
  check('pmx.extHiddenFile', mediaCopyExtension('/a/.hidden', PROJECT_MEDIA_EXPORT_BASENAMES.screen), 'mov')
  check('pmx.extTrailingDot', mediaCopyExtension('/a/b.', PROJECT_MEDIA_EXPORT_BASENAMES.screen), 'mov')
  check('pmx.extWindowsPath', mediaCopyExtension('C:\\media\\a.M4A', PROJECT_MEDIA_EXPORT_BASENAMES.microphone), 'm4a')

  check('pmx.copyReadable', mediaCopySourceIsReadable(true), true)
  check('pmx.copyMissing', mediaCopySourceIsReadable(false), false)
  check('pmx.inspectNoTracks', mediaInspectionAccepts({ trackCount: 0, duration: 5 }), false)
  check('pmx.inspectNaN', mediaInspectionAccepts({ trackCount: 1, duration: Number.NaN }), false)
  check('pmx.inspectTooShort', mediaInspectionAccepts({ trackCount: 1, duration: 0.01 }), false)
  check('pmx.inspectOk', mediaInspectionAccepts({ trackCount: 1, duration: 0.02 }), true)
  check('pmx.cameraRequirementsOnlyVideo', cameraReplacementRequirements().requiredMediaType, 'video')
  check('pmx.replacementFolder', cameraReplacementFolderName('ABC-123'), 'camera-replacement-abc-123')
  check('pmx.relativePath', cameraRelativePath('f1', 'camera.mov'), 'media/f1/camera.mov')

  check('pmx.errorMissing',
    mediaExchangeErrorMessage('missingProjectMedia', '摄像头'), '项目没有可导出的摄像头源文件。')
  check('pmx.errorInvalid', mediaExchangeErrorMessage('invalidMedia', '坏文件'), '坏文件')
  check('pmx.missingFile', missingMediaFileMessage('/x/y.mov'), '选择的文件不存在：/x/y.mov')
  check('pmx.missingVideoTrack',
    missingMediaTrackMessage('a.mov', 'video'), 'a.mov 没有可用的视频轨。')
  check('pmx.missingAudioTrack',
    missingMediaTrackMessage('a.m4a', 'audio'), 'a.m4a 没有可用的音频轨。')

  {
    const plan = mediaExportPlan({
      sources: { screen: '/r/screen.mov', camera: '/r/cam.mov', microphone: '/r/mic.m4a' },
      projectTitle: '演示',
      exists: () => false,
    })
    check('pmx.planFolder', plan.folderName, '演示-源文件')
    check('pmx.planCopyCount', plan.copies.length, 3)
    check('pmx.planOrder', plan.copies.map((c) => c.baseName).join(','), '屏幕,摄像头,麦克风')
    check('pmx.planExtensions', plan.copies.map((c) => c.extension).join(','), 'mov,mov,m4a')
    const screenOnly = mediaExportPlan({
      sources: { screen: '/r/screen.mov', camera: null, microphone: null },
      projectTitle: '演示',
      exists: () => false,
    })
    check('pmx.planScreenOnly', screenOnly.copies.length, 1)
    const taken = mediaExportPlan({
      sources: { screen: '/r/screen.mov', camera: null, microphone: null },
      projectTitle: '演示',
      exists: (n) => n === '演示-源文件',
    })
    check('pmx.planDeduped', taken.folderName, '演示-源文件-2')
  }

  // ---------------------------------------------------------------------------
  // CaptureDeviceLifecycle.swift（165 行）
  // ---------------------------------------------------------------------------
  check('cdl.domains', CAPTURE_DEVICE_OPERATION_DOMAINS.join(','),
    'catalogRefresh,screenDevice,camera,microphone')
  check('cdl.nextFirst', captureDeviceGenerationNext(0n), 1n)
  check('cdl.nextIncrement', captureDeviceGenerationNext(5n), 6n)
  check('cdl.nextWrapSkipsZero',
    captureDeviceGenerationNext(0xffffffffffffffffn), 1n)
  check('cdl.delays', CAPTURE_DEVICE_REFRESH_DELAYS_MS.join(','), '0,250,500,1000,2000,3000,5000')
  check('cdl.sleepFirstImmediate', captureDeviceRefreshShouldSleep(0), false)
  check('cdl.sleepLater', captureDeviceRefreshShouldSleep(250), true)
  check('cdl.notifications', CAPTURE_DEVICE_CONNECTION_NOTIFICATIONS.length, 2)

  {
    const state = new CaptureDeviceGenerationState()
    check('cdl.initialGeneration', state.generationOf('camera'), 0n)
    const first = state.begin('camera')
    check('cdl.tokenGeneration', first.generation, 1n)
    check('cdl.tokenDomain', first.domain, 'camera')
    check('cdl.isCurrentFirst', state.isCurrent(first), true)
    const second = state.begin('camera')
    check('cdl.secondGeneration', second.generation, 2n)
    check('cdl.firstSuperseded', state.isCurrent(first), false)
    check('cdl.secondCurrent', state.isCurrent(second), true)
    check('cdl.domainsIndependent', state.generationOf('microphone'), 0n)
    const mic = state.begin('microphone')
    check('cdl.micFirst', mic.generation, 1n)
    check('cdl.cameraUnchanged', state.generationOf('camera'), 2n)
  }

  check('cdl.actionNoSession',
    captureDeviceNotificationAction({ observationSessionID: null, notificationSessionID: 'a' }), 'ignore')
  check('cdl.actionMismatch',
    captureDeviceNotificationAction({ observationSessionID: 'b', notificationSessionID: 'a' }), 'ignore')
  check('cdl.actionMatch',
    captureDeviceNotificationAction({ observationSessionID: 'a', notificationSessionID: 'a' }), 'scheduleRefresh')
  check('cdl.continueOk',
    captureDeviceRefreshShouldContinue({ cancelled: false, isCurrent: true }), true)
  check('cdl.continueCancelled',
    captureDeviceRefreshShouldContinue({ cancelled: true, isCurrent: true }), false)
  check('cdl.continueStale',
    captureDeviceRefreshShouldContinue({ cancelled: false, isCurrent: false }), false)

  {
    let refreshes = 0
    const lifecycle = new CaptureDeviceLifecycle(() => { refreshes += 1 })
    const observed = []
    const started = lifecycle.start({
      createSessionID: () => 's1',
      observe: (handler) => {
        observed.push(handler)
        return { names: CAPTURE_DEVICE_CONNECTION_NOTIFICATIONS, dispose() {} }
      },
    })
    check('cdl.startOk', started, true)
    check('cdl.startRefreshesOnce', refreshes, 1)
    check('cdl.sessionID', lifecycle.sessionID, 's1')
    check('cdl.isObserving', lifecycle.isObserving, true)
    check('cdl.startIdempotent', lifecycle.start({
      createSessionID: () => 's2',
      observe: () => ({ names: [], dispose() {} }),
    }), false)

    // 同一会话的通知会排一轮刷新
    const plan = lifecycle.scheduleCatalogRefresh()
    check('cdl.planOperation', plan.operation.domain, 'catalogRefresh')
    check('cdl.planDelayCount', plan.delays.length, 7)
    check('cdl.isRefreshing', lifecycle.isRefreshing, true)
    check('cdl.refreshIfCurrent', lifecycle.refreshIfCurrent(plan, false), true)
    check('cdl.refreshCount', refreshes, 2)
    check('cdl.refreshIfCancelled', lifecycle.refreshIfCurrent(plan, true), false)

    // 新计划作废旧计划
    const newer = lifecycle.scheduleCatalogRefresh()
    check('cdl.oldPlanStale', lifecycle.refreshIfCurrent(plan, false), false)
    check('cdl.newPlanCurrent', lifecycle.refreshIfCurrent(newer, false), true)

    lifecycle.finishCatalogRefresh()
    check('cdl.finishedRefreshing', lifecycle.isRefreshing, false)

    const token = lifecycle.beginOperation('camera')
    check('cdl.lifecycleToken', lifecycle.isCurrent(token), true)

    lifecycle.stop()
    check('cdl.stoppedSession', lifecycle.sessionID, null)
    check('cdl.stoppedObserving', lifecycle.isObserving, false)
    check('cdl.stopInvalidatesPlans', lifecycle.refreshIfCurrent(newer, false), false)
    // stop() 只推进 catalogRefresh；其它域的代次刻意不动。
    check('cdl.stopKeepsOtherDomains', lifecycle.isCurrent(token), true)
  }
}

await runHoverAndInputBatch()


async function runCaptureWindowBatch() {
  // ========== 6 文件 / 1038 行：录制支撑 / 帧规格归一 / 窗口几何 /
  //            窗口层级与卡片 / 调色面板 / 场景预设弹窗
  const {
    // ---- CaptureRecordingSupport.swift
    cameraRecorderErrorMessage, MOVIE_CAPTURE_ROLES, movieCaptureRoleDisplayName,
    movieCaptureRoleInputDeviceRole, microphoneRecorderErrorMessage,
    recorderSetupErrorRecoveryForMessage, isPermissionMessage, isSurfaceUpdateErrorMessage,
    CaptureCancellationFlag, captureActivityRecordingRequestID,
    captureActivityOwnsRecordingOutput, captureActivityIsRecording, captureFinishOutcome,
    captureSampleHostTime, formatArguments,
    // ---- CameraSampleWriterFrameNormalizer.swift
    CAMERA_FRAME_SCALING_MODE, CAMERA_FRAME_REALTIME, cameraFrameOutputDimensions,
    cameraFrameNeedsNormalization, cameraFrameContract, cameraFrameNormalizeAction,
    CAMERA_FRAME_ERROR_TEXT, cameraFramePoolAllocationMessage, cameraFrameTransferMessage,
    cameraFrameSessionCreationMessage, cameraFrameSessionConfigurationMessage,
    cameraFrameShouldCreateSession, CameraSampleFrameNormalizer,
    // ---- CaptureWindowGeometry.swift
    CAPTURE_WINDOW_GEOMETRY_OPTIONS, CAPTURE_WINDOW_POLL_INTERVAL_MS,
    CAPTURE_WINDOW_RECORDING_POLL_INTERVAL_MS, captureWindowHoverSelection,
    captureWindowLockedWindow, resolveCaptureWindowGeometry, captureWindowGeometryEqual,
    captureWindowLookupPublication, CaptureWindowGeometryRuntime,
    // ---- CaptureWindowPresentationPolicy.swift
    NS_WINDOW_LEVEL_FLOATING, NS_WINDOW_LEVEL_CAPTURE_OVERLAY,
    NS_WINDOW_LEVEL_ACTIVE_RECORDER, captureWindowLevel, captureOverlayKeyScreenIndex,
    captureLargestIntersectionIndex, CAPTURE_SELECTION_CARD_EDGE_INSET,
    CAPTURE_SELECTION_CARD_ATTACHMENT_GAP, captureSelectionCardGlobalCenter,
    captureSelectionCardLocalCenter, clampCenter, RECORDER_CAPTURE_SOURCE_ACCESSIBILITY_IDS,
    recorderCaptureSourceAccessibilityID, CAMERA_PREVIEW_WINDOW_IDENTIFIER,
    recorderAnchorFrame, rectIntersection,
    // ---- EditorColorPalette.swift
    COLOR_PALETTE_WIDTH, COLOR_PALETTE_PADDING, COLOR_PALETTE_PLANE_HEIGHT,
    COLOR_PALETTE_THUMB_SIZE, COLOR_PALETTE_THUMB_RADIUS, COLOR_PALETTE_HUE_STRIP_INSET,
    COLOR_PALETTE_HUE_STRIP_HEIGHT, COLOR_PALETTE_BRIGHTNESS_STEP,
    COLOR_PALETTE_HUE_STEP, COLOR_PALETTE_HUE_RETAIN_THRESHOLD, COLOR_PALETTE_INVALID_HINT,
    hsbToRgb, hsbFromRgb, colorPaletteRebase, colorPalettePlanePoint,
    colorPalettePlaneDragValue, colorPaletteHueTravel, colorPaletteHueThumbOffset,
    colorPaletteHueDragValue, colorPaletteHueGradientHues, colorPaletteHexIsValid,
    colorPaletteHexPreview, colorPaletteSubmitText, colorPalettePlaneAccessibilityValue,
    colorPaletteHueAccessibilityValue, colorPaletteHexAccessibilityLabel,
    colorPaletteHexFromHsb,
    // ---- EditorScenePresetSheet.swift
    scenePresetSheetTitle, scenePresetSaveTitle, SCENE_PRESET_SHEET_SUBTITLE,
    SCENE_PRESET_NAME_PLACEHOLDER, SCENE_PRESET_CONFLICT_HINT, SCENE_PRESET_FOOTNOTE,
    SCENE_PRESET_SAVING_LABEL, SCENE_PRESET_APPLY_LABEL, SCENE_PRESET_SHEET_WIDTH,
    SCENE_PRESET_SHEET_PADDING, SCENE_PRESET_PREVIEW_WIDTH, SCENE_PRESET_CONFIGURATION_ROWS,
    scenePresetSaveEnabled, scenePresetPreviewSize, sceneCropSummary,
    normalizedCropIsFull, scenePresetOutlineRect, scenePresetDimensionSummary,
    SCENE_PRESET_PREVIEW_TEXTS,
  } = m

  // ---------------------------------------------------------------------------
  // CaptureRecordingSupport.swift（168 行）
  // ---------------------------------------------------------------------------
  check('crs.cameraPermission',
    cameraRecorderErrorMessage('permissionDenied', ['摄像头']), '没有摄像头采集权限。')
  check('crs.cameraConfigure',
    cameraRecorderErrorMessage('cannotConfigure', ['摄像头']), '无法配置摄像头录制。')
  check('crs.cameraRecording',
    cameraRecorderErrorMessage('recordingFailed', ['摄像头', '设备忙']), '摄像头录制失败：设备忙')
  check('crs.movieRoles', MOVIE_CAPTURE_ROLES.join(','), 'camera,iosDevice')
  check('crs.movieRoleCamera', movieCaptureRoleDisplayName('camera'), '摄像头')
  check('crs.movieRoleIOS', movieCaptureRoleDisplayName('iosDevice'), 'iPhone/iPad 屏幕')
  check('crs.movieRoleInputCamera', movieCaptureRoleInputDeviceRole('camera'), 'camera')
  check('crs.movieRoleInputIOS', movieCaptureRoleInputDeviceRole('iosDevice'), 'iosDevice')
  check('crs.micPermission',
    microphoneRecorderErrorMessage('permissionDenied', []), '没有麦克风权限。')
  check('crs.micRecording',
    microphoneRecorderErrorMessage('recordingFailed', ['设备被占用']), '麦克风录制失败：设备被占用')
  check('crs.formatArguments', formatArguments('%@录制失败：%@', ['摄像头', '超时']), '摄像头录制失败：超时')

  check('crs.recoveryProjectFolder',
    recorderSetupErrorRecoveryForMessage('保存目录不可用：/x'), 'projectFolder')
  check('crs.recoveryCamera',
    recorderSetupErrorRecoveryForMessage('没有摄像头采集权限。'), 'camera')
  check('crs.recoveryMicrophone',
    recorderSetupErrorRecoveryForMessage('没有麦克风权限。'), 'microphone')
  check('crs.recoveryOther', recorderSetupErrorRecoveryForMessage('磁盘已满'), 'none')
  check('crs.recoveryLocalizedCamera',
    recorderSetupErrorRecoveryForMessage('Camera access denied', {
      cameraPermissionMessage: 'Camera access denied',
    }), 'camera')
  check('crs.recoveryLocalizedMic',
    recorderSetupErrorRecoveryForMessage('Microphone access denied', {
      microphonePermissionMessage: 'Microphone access denied',
    }), 'microphone')

  check('crs.permissionContains',
    isPermissionMessage('需要屏幕录制权限'), true)
  check('crs.permissionCamera', isPermissionMessage('没有摄像头采集权限。'), true)
  check('crs.permissionScreen',
    isPermissionMessage('没有屏幕录制权限。请在系统设置中允许后重新启动。'), true)
  check('crs.permissionUnrelated', isPermissionMessage('文件写入失败'), false)
  check('crs.surfaceErrorPrefix', isSurfaceUpdateErrorMessage('无法更新录制画面：设备断开'), true)
  check('crs.surfaceErrorPlain', isSurfaceUpdateErrorMessage('无法更新录制画面'), true)
  check('crs.surfaceErrorOther', isSurfaceUpdateErrorMessage('导出失败'), false)

  {
    const flag = new CaptureCancellationFlag()
    check('crs.flagInitial', flag.isCancelled, false)
    flag.cancel()
    check('crs.flagCancelled', flag.isCancelled, true)
    flag.cancel()
    check('crs.flagIdempotent', flag.isCancelled, true)
  }

  check('crs.idleNoRequest', captureActivityRecordingRequestID({ kind: 'idle' }), null)
  check('crs.idleNoOutput', captureActivityOwnsRecordingOutput({ kind: 'idle' }), false)
  check('crs.previewNoRequest',
    captureActivityRecordingRequestID({ kind: 'livePreview', requestID: 'p1' }), null)
  check('crs.previewNoOutput', captureActivityOwnsRecordingOutput({ kind: 'livePreview', requestID: 'p1' }), false)
  check('crs.startingRequest',
    captureActivityRecordingRequestID({ kind: 'starting', requestID: 'r1' }), 'r1')
  check('crs.startingOwnsOutput', captureActivityOwnsRecordingOutput({ kind: 'starting', requestID: 'r1' }), true)
  check('crs.startingNotRecording', captureActivityIsRecording({ kind: 'starting', requestID: 'r1' }), false)
  check('crs.recordingIsRecording', captureActivityIsRecording({ kind: 'recording', requestID: 'r1' }), true)
  check('crs.stoppingOwnsOutput', captureActivityOwnsRecordingOutput({ kind: 'stopping', requestID: 'r1' }), true)
  check('crs.stoppingNotRecording', captureActivityIsRecording({ kind: 'stopping', requestID: 'r1' }), false)

  {
    const clean = captureFinishOutcome({ hasError: false, successfullyFinishedFlag: false })
    check('crs.finishClean', clean.succeeded, true)
    check('crs.finishCleanReason', clean.failureReason, '未知错误')
    const benign = captureFinishOutcome({
      hasError: true, successfullyFinishedFlag: true, errorDescription: 'benign',
    })
    check('crs.finishBenignSucceeded', benign.succeeded, true)
    check('crs.finishBenignReason', benign.failureReason, 'benign')
    const failed = captureFinishOutcome({ hasError: true, successfullyFinishedFlag: false, errorDescription: 'disk full' })
    check('crs.finishFailed', failed.succeeded, false)
    check('crs.finishFailedReason', failed.failureReason, 'disk full')
  }

  check('crs.hostTimeNotNumeric',
    captureSampleHostTime({ presentationSeconds: 1, presentationIsNumeric: false, convertedSeconds: null }), null)
  check('crs.hostTimeNoMaster',
    captureSampleHostTime({ presentationSeconds: 12.5, presentationIsNumeric: true, convertedSeconds: null }), 12.5)
  check('crs.hostTimeConverted',
    captureSampleHostTime({ presentationSeconds: 1, presentationIsNumeric: true, convertedSeconds: 99.25 }), 99.25)
  check('crs.hostTimeConvertedInvalid',
    captureSampleHostTime({ presentationSeconds: 1, presentationIsNumeric: true, convertedSeconds: Number.NaN, convertedIsNumeric: false }), null)
  check('crs.hostTimeConvertedNaN',
    captureSampleHostTime({ presentationSeconds: 1, presentationIsNumeric: true, convertedSeconds: Number.NaN }), null)

  // ---------------------------------------------------------------------------
  // CameraSampleWriterFrameNormalizer.swift（168 行）
  // ---------------------------------------------------------------------------
  check('csw.scalingMode', CAMERA_FRAME_SCALING_MODE, 'trim')
  check('csw.realtime', CAMERA_FRAME_REALTIME, true)
  {
    const configured = cameraFrameOutputDimensions({
      configuredWidth: 1280, configuredHeight: 720, sourceWidth: 1920, sourceHeight: 1080,
    })
    check('csw.dimsConfigured', `${configured.width},${configured.height}`, '1280,720')
    const missing = cameraFrameOutputDimensions({
      configuredWidth: null, configuredHeight: 720, sourceWidth: 1920, sourceHeight: 1080,
    })
    check('csw.dimsSourceFallback', `${missing.width},${missing.height}`, '1920,1080')
    const zero = cameraFrameOutputDimensions({
      configuredWidth: 0, configuredHeight: 0, sourceWidth: 0, sourceHeight: 0,
    })
    check('csw.dimsFloorOne', `${zero.width},${zero.height}`, '1,1')
    const negative = cameraFrameOutputDimensions({
      configuredWidth: -4, configuredHeight: -2, sourceWidth: 640, sourceHeight: 480,
    })
    check('csw.dimsNegativeIgnored', `${negative.width},${negative.height}`, '640,480')
  }
  check('csw.needsWidth',
    cameraFrameNeedsNormalization({ contractWidth: 1280, contractHeight: 720, contractPixelFormat: 1, sourceWidth: 1920, sourceHeight: 720, sourcePixelFormat: 1 }), true)
  check('csw.needsHeight',
    cameraFrameNeedsNormalization({ contractWidth: 1280, contractHeight: 720, contractPixelFormat: 1, sourceWidth: 1280, sourceHeight: 480, sourcePixelFormat: 1 }), true)
  check('csw.needsPixelFormat',
    cameraFrameNeedsNormalization({ contractWidth: 1280, contractHeight: 720, contractPixelFormat: 1, sourceWidth: 1280, sourceHeight: 720, sourcePixelFormat: 2 }), true)
  check('csw.needsNothing',
    cameraFrameNeedsNormalization({ contractWidth: 1280, contractHeight: 720, contractPixelFormat: 1, sourceWidth: 1280, sourceHeight: 720, sourcePixelFormat: 1 }), false)

  check('csw.contractRequiresSession',
    cameraFrameContract({ width: 1280, height: 720, pixelFormat: 1, sourceWidth: 1920, sourceHeight: 1080, sourcePixelFormat: 1 }).requiresTransferSession, true)
  check('csw.contractNoSession',
    cameraFrameContract({ width: 1280, height: 720, pixelFormat: 1, sourceWidth: 1280, sourceHeight: 720, sourcePixelFormat: 1 }).requiresTransferSession, false)

  check('csw.actionNoContract',
    cameraFrameNormalizeAction({ hasContract: false, contractWidth: 0, contractHeight: 0, contractPixelFormat: 0, sourceWidth: 10, sourceHeight: 10, sourcePixelFormat: 1 }).kind, 'passThrough')
  check('csw.actionSame',
    cameraFrameNormalizeAction({ hasContract: true, contractWidth: 1280, contractHeight: 720, contractPixelFormat: 1, sourceWidth: 1280, sourceHeight: 720, sourcePixelFormat: 1 }).kind, 'passThrough')
  {
    const action = cameraFrameNormalizeAction({ hasContract: true, contractWidth: 1280, contractHeight: 720, contractPixelFormat: 1, sourceWidth: 1920, sourceHeight: 1080, sourcePixelFormat: 1 })
    check('csw.actionTransfer', action.kind, 'transfer')
    check('csw.actionTransferSize', `${action.width},${action.height}`, '1280,720')
  }

  check('csw.poolMessage', cameraFramePoolAllocationMessage(-6680), '无法申请摄像头等比裁切缓冲（-6680）')
  check('csw.transferMessage', cameraFrameTransferMessage(1920, 1080, -1), '无法把摄像头画面等比转换为 1920x1080（-1）')
  check('csw.creationMessage', cameraFrameSessionCreationMessage(-1), '无法创建摄像头画面规格转换器（-1）')
  check('csw.configMessage', cameraFrameSessionConfigurationMessage(0, -1), '无法配置摄像头等比裁切（0/-1）')
  check('csw.poolNotReadyText', CAMERA_FRAME_ERROR_TEXT.poolNotReady, '摄像头画面规格转换缓冲池尚未准备')
  check('csw.shouldCreate', cameraFrameShouldCreateSession(false), true)
  check('csw.shouldReuse', cameraFrameShouldCreateSession(true), false)

  {
    const normalizer = new CameraSampleFrameNormalizer()
    check('csw.normalizerInitialWidth', normalizer.width, null)
    check('csw.normalizerInitialPrepared', normalizer.isPrepared, false)
    const plan = normalizer.prepareContract({
      width: 1280, height: 720, pixelFormat: 875704422,
      sourceWidth: 1920, sourceHeight: 1080, sourcePixelFormat: 875704422,
    })
    check('csw.normalizerContract', `${normalizer.width},${normalizer.height}`, '1280,720')
    check('csw.normalizerPixelFormat', normalizer.pixelFormat, 875704422)
    check('csw.normalizerPrepared', normalizer.isPrepared, plan.requiresTransferSession)
    check('csw.normalizerSamePassThrough',
      normalizer.normalizeAction({ sourceWidth: 1280, sourceHeight: 720, sourcePixelFormat: 875704422 }).kind, 'passThrough')
    check('csw.normalizerDifferentTransfer',
      normalizer.normalizeAction({ sourceWidth: 640, sourceHeight: 480, sourcePixelFormat: 875704422 }).kind, 'transfer')
    normalizer.reset()
    check('csw.normalizerReset', normalizer.width, null)
    check('csw.normalizerResetAction',
      normalizer.normalizeAction({ sourceWidth: 100, sourceHeight: 100, sourcePixelFormat: 1 }).kind, 'passThrough')
  }

  // ---------------------------------------------------------------------------
  // CaptureWindowGeometry.swift（169 行）
  // ---------------------------------------------------------------------------
  check('cwg.options', CAPTURE_WINDOW_GEOMETRY_OPTIONS.join(','), 'optionIncludingWindow,excludeDesktopElements')
  check('cwg.pollInterval', CAPTURE_WINDOW_POLL_INTERVAL_MS, 75)
  check('cwg.recordingPollInterval', CAPTURE_WINDOW_RECORDING_POLL_INTERVAL_MS, 250)

  check('cwg.hoverKeepsInside',
    captureWindowHoverSelection({ previous: 'A', pointerIsInsideRecorderWindow: true, frontmostCandidate: 'B' }), 'A')
  check('cwg.hoverFollowsOutside',
    captureWindowHoverSelection({ previous: 'A', pointerIsInsideRecorderWindow: false, frontmostCandidate: 'B' }), 'B')
  check('cwg.hoverClearsOutside',
    captureWindowHoverSelection({ previous: 'A', pointerIsInsideRecorderWindow: false, frontmostCandidate: null }), null)

  {
    const catalog = [{ id: 3 }, { id: 5 }]
    check('cwg.lockedNoGeometry',
      captureWindowLockedWindow({ id: 3, catalog, geometry: null }), null)
    check('cwg.lockedWrongGeometry',
      captureWindowLockedWindow({ id: 3, catalog, geometry: { windowID: 5, frame: { x: 0, y: 0, width: 1, height: 1 } } }), null)
    check('cwg.lockedFound',
      captureWindowLockedWindow({ id: 5, catalog, geometry: { windowID: 5, frame: { x: 0, y: 0, width: 1, height: 1 } } }).id, 5)
    check('cwg.lockedNotInCatalog',
      captureWindowLockedWindow({ id: 9, catalog, geometry: { windowID: 9, frame: { x: 0, y: 0, width: 1, height: 1 } } }), null)
  }

  check('cwg.resolveNotFound',
    resolveCaptureWindowGeometry({ windowID: 1, descriptions: [], mainDisplayHeight: 1000 }), null)
  check('cwg.resolveWrongLayer',
    resolveCaptureWindowGeometry({
      windowID: 1,
      descriptions: [{ number: 1, layer: 1, bounds: { x: 0, y: 0, width: 10, height: 10 } }],
      mainDisplayHeight: 1000,
    }), null)
  check('cwg.resolveNoBounds',
    resolveCaptureWindowGeometry({
      windowID: 1, descriptions: [{ number: 1, layer: 0, bounds: null }], mainDisplayHeight: 1000,
    }), null)
  check('cwg.resolveZeroSize',
    resolveCaptureWindowGeometry({
      windowID: 1,
      descriptions: [{ number: 1, layer: 0, bounds: { x: 0, y: 0, width: 0, height: 10 } }],
      mainDisplayHeight: 1000,
    }), null)
  {
    const geometry = resolveCaptureWindowGeometry({
      windowID: 7,
      descriptions: [{ number: 7, layer: 0, bounds: { x: 10, y: 200, width: 300, height: 400 } }],
      mainDisplayHeight: 1000,
    })
    check('cwg.resolveWindowID', geometry.windowID, 7)
    check('cwg.resolveFlippedY', geometry.frame.y, 400)
    check('cwg.resolveKeepsX', geometry.frame.x, 10)
    check('cwg.resolveKeepsSize', `${geometry.frame.width},${geometry.frame.height}`, '300,400')
  }

  check('cwg.equalBothNull', captureWindowGeometryEqual(null, null), true)
  check('cwg.equalOneNull', captureWindowGeometryEqual(null, { windowID: 1, frame: { x: 0, y: 0, width: 1, height: 1 } }), false)
  check('cwg.equalSame',
    captureWindowGeometryEqual(
      { windowID: 1, frame: { x: 1, y: 2, width: 3, height: 4 } },
      { windowID: 1, frame: { x: 1, y: 2, width: 3, height: 4 } }), true)
  check('cwg.equalDifferent',
    captureWindowGeometryEqual(
      { windowID: 1, frame: { x: 1, y: 2, width: 3, height: 4 } },
      { windowID: 1, frame: { x: 1, y: 2, width: 3, height: 5 } }), false)

  check('cwg.publishNull', captureWindowLookupPublication(null, 3), null)
  check('cwg.publishOtherWindow',
    captureWindowLookupPublication({ windowID: 4, frame: { x: 0, y: 0, width: 1, height: 1 } }, 3), null)
  {
    const replacement = { windowID: 3, frame: { x: 5, y: 6, width: 7, height: 8 } }
    check('cwg.publishAccepted', captureWindowLookupPublication(replacement, 3) === replacement, true)
  }

  {
    const runtime = new CaptureWindowGeometryRuntime()
    const seen = []
    runtime.setOnChange((geometry) => seen.push(geometry === null ? 'null' : geometry.windowID))
    const started = runtime.start({ windowID: 4, initialFrame: { x: 0, y: 10, width: 100, height: 50 } })
    check('cwg.runtimePolls', started.polls, true)
    check('cwg.runtimeGeneration', started.generation, 1)
    check('cwg.runtimeNotified', seen.join(','), '4')
    check('cwg.runtimeFrame', runtime.frameFor(4).y, 10)
    check('cwg.runtimeFrameOtherWindow', runtime.frameFor(5), null)
    check('cwg.runtimePublishDedupes', runtime.applyPoll({ windowID: 4, frame: { x: 0, y: 10, width: 100, height: 50 } }, 4), undefined)
    check('cwg.runtimeNotifiedOnce', seen.join(','), '4')
    runtime.applyPoll({ windowID: 4, frame: { x: 0, y: 20, width: 100, height: 50 } }, 4)
    check('cwg.runtimeNotifiedTwice', seen.join(','), '4,4')
    runtime.applyPoll({ windowID: 9, frame: { x: 0, y: 0, width: 1, height: 1 } }, 4)
    check('cwg.runtimeOtherWindowClears', runtime.geometry, null)
    check('cwg.runtimeAcceptPoll', runtime.shouldAcceptPoll({ generation: 1, windowID: 4 }), true)
    check('cwg.runtimeRejectGeneration', runtime.shouldAcceptPoll({ generation: 0, windowID: 4 }), false)
    check('cwg.runtimeRejectWindow', runtime.shouldAcceptPoll({ generation: 1, windowID: 5 }), false)
    runtime.stop()
    check('cwg.runtimeStoppedWindow', runtime.windowID, null)
    check('cwg.runtimeStoppedFrame', runtime.frameFor(4), null)
    check('cwg.runtimeStopGeneration', runtime.activeGeneration, 2)
  }
  {
    const manual = new CaptureWindowGeometryRuntime({ pollIntervalMs: null })
    check('cwg.runtimeNoPoll',
      manual.start({ windowID: 1, initialFrame: { x: 0, y: 0, width: 1, height: 1 } }).polls, false)
    const overridden = new CaptureWindowGeometryRuntime({ pollIntervalMs: null })
    check('cwg.runtimeOverridePoll',
      overridden.start({ windowID: 1, initialFrame: { x: 0, y: 0, width: 1, height: 1 }, pollIntervalMs: 250 }).polls, true)
  }

  // ---------------------------------------------------------------------------
  // CaptureWindowPresentationPolicy.swift（178 行）
  // ---------------------------------------------------------------------------
  check('cwp.floating', NS_WINDOW_LEVEL_FLOATING, 3)
  check('cwp.overlay', NS_WINDOW_LEVEL_CAPTURE_OVERLAY, 4)
  check('cwp.activeRecorder', NS_WINDOW_LEVEL_ACTIVE_RECORDER, 5)
  check('cwp.levelMemo', captureWindowLevel({ kind: 'recorderMemo' }), 6)
  check('cwp.levelSelectionOverlay', captureWindowLevel({ kind: 'selectionOverlay' }), 4)
  check('cwp.levelGuide', captureWindowLevel({ kind: 'recordingGuideOverlay' }), 4)
  check('cwp.levelSetupActive',
    captureWindowLevel({ kind: 'recorderPanel', phase: 'setup', selectionActive: true }), 5)
  check('cwp.levelSetupIdle',
    captureWindowLevel({ kind: 'recorderPanel', phase: 'setup', selectionActive: false }), 3)
  check('cwp.levelPreparing',
    captureWindowLevel({ kind: 'recorderPanel', phase: 'preparing', selectionActive: false }), 5)
  check('cwp.levelRecording',
    captureWindowLevel({ kind: 'recorderPanel', phase: 'recording', selectionActive: false }), 5)
  check('cwp.levelFinishing',
    captureWindowLevel({ kind: 'recorderPanel', phase: 'finishing', selectionActive: true }), 3)
  check('cwp.levelEditor',
    captureWindowLevel({ kind: 'recorderPanel', phase: 'editor', selectionActive: false }), 3)
  check('cwp.levelComplete',
    captureWindowLevel({ kind: 'recorderPanel', phase: 'recordingComplete', selectionActive: false }), 3)

  {
    const frames = [
      { x: 0, y: 0, width: 1000, height: 800 },
      { x: 1000, y: 0, width: 1000, height: 800 },
    ]
    check('cwp.keyScreenFirst', captureOverlayKeyScreenIndex({ x: 10, y: 10 }, frames), 0)
    check('cwp.keyScreenSecond', captureOverlayKeyScreenIndex({ x: 1500, y: 100 }, frames), 1)
    check('cwp.keyScreenFallback', captureOverlayKeyScreenIndex({ x: -50, y: -50 }, frames), 0)
    check('cwp.keyScreenEmpty', captureOverlayKeyScreenIndex({ x: 0, y: 0 }, []), null)

    check('cwp.largestFirst',
      captureLargestIntersectionIndex({ x: 0, y: 0, width: 100, height: 100 }, frames), 0)
    check('cwp.largestSecond',
      captureLargestIntersectionIndex({ x: 900, y: 0, width: 300, height: 100 }, frames), 1)
    check('cwp.largestNone',
      captureLargestIntersectionIndex({ x: 5000, y: 0, width: 100, height: 100 }, frames), null)
    // 面积并列时保留先出现的（复刻 `if area > bestArea` 的严格大于）
    check('cwp.largestTieKeepsFirst',
      captureLargestIntersectionIndex({ x: 500, y: 0, width: 1000, height: 100 },
        [frames[1], frames[0]]), 0)
  }

  check('cwp.edgeInset', CAPTURE_SELECTION_CARD_EDGE_INSET, 16)
  check('cwp.attachmentGap', CAPTURE_SELECTION_CARD_ATTACHMENT_GAP, 12)
  {
    const visibleFrame = { x: 0, y: 0, width: 1000, height: 800 }
    const cardSize = { width: 200, height: 100 }
    const centered = captureSelectionCardGlobalCenter({ anchorFrame: null, cardSize, visibleFrame })
    check('cwp.cardNoAnchor', `${centered.x},${centered.y}`, '500,400')
    const below = captureSelectionCardGlobalCenter({
      anchorFrame: { x: 400, y: 300, width: 200, height: 50 }, cardSize, visibleFrame,
    })
    check('cwp.cardBelowX', below.x, 500)
    check('cwp.cardBelowY', below.y, 238)
    const above = captureSelectionCardGlobalCenter({
      anchorFrame: { x: 400, y: 20, width: 200, height: 50 }, cardSize, visibleFrame,
    })
    check('cwp.cardAboveY', above.y, 132)
    const tooTall = captureSelectionCardGlobalCenter({
      anchorFrame: { x: 400, y: 5, width: 200, height: 50 },
      cardSize: { width: 200, height: 800 },
      visibleFrame,
    })
    check('cwp.cardInvertedClampY', tooTall.y, 400)
    const farRight = captureSelectionCardGlobalCenter({
      anchorFrame: { x: 980, y: 300, width: 20, height: 50 }, cardSize, visibleFrame,
    })
    check('cwp.cardClampedRight', farRight.x, 884)

    const local = captureSelectionCardLocalCenter({
      anchorFrame: { x: 400, y: 300, width: 200, height: 50 },
      cardSize,
      screenFrame: { x: 0, y: 0, width: 1000, height: 800 },
      visibleFrame,
    })
    check('cwp.cardLocalX', local.x, 500)
    check('cwp.cardLocalY', local.y, 562)
    const offsetLocal = captureSelectionCardLocalCenter({
      anchorFrame: { x: 400, y: 300, width: 200, height: 50 },
      cardSize,
      screenFrame: { x: 100, y: 50, width: 1000, height: 800 },
      visibleFrame: { x: 100, y: 50, width: 1000, height: 800 },
    })
    check('cwp.cardLocalOffsetX', offsetLocal.x, 400)
  }

  check('cwp.clampInside', clampCenter(5, 0, 10), 5)
  check('cwp.clampLow', clampCenter(-5, 0, 10), 0)
  check('cwp.clampHigh', clampCenter(50, 0, 10), 10)
  check('cwp.clampInverted', clampCenter(0, 10, 4), 7)

  check('cwp.a11yDisplay', recorderCaptureSourceAccessibilityID('display'), 'recorder.capture-source.display')
  check('cwp.a11yWindow', recorderCaptureSourceAccessibilityID('window'), 'recorder.capture-source.window')
  check('cwp.a11yArea', recorderCaptureSourceAccessibilityID('area'), 'recorder.capture-source.area')
  check('cwp.a11yDevice', recorderCaptureSourceAccessibilityID('device'), 'recorder.capture-source.device')
  check('cwp.a11yKeys', Object.keys(RECORDER_CAPTURE_SOURCE_ACCESSIBILITY_IDS).join(','),
    'display,window,area,device')
  check('cwp.cameraPreviewID', CAMERA_PREVIEW_WINDOW_IDENTIFIER, 'cn.laogou.dogsc.camera-preview')
  check('cwp.anchorNull', recorderAnchorFrame(null), null)
  check('cwp.anchorZero',
    recorderAnchorFrame({ x: 0, y: 0, width: 0, height: 40 }), null)
  check('cwp.anchorOk',
    recorderAnchorFrame({ x: 1, y: 2, width: 3, height: 4 }).width, 3)

  check('cwp.rectIntersectNull',
    rectIntersection({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 10, height: 10 }), null)
  {
    const overlap = rectIntersection({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 })
    check('cwp.rectIntersect', `${overlap.x},${overlap.y},${overlap.width},${overlap.height}`, '5,5,5,5')
  }

  // ---------------------------------------------------------------------------
  // EditorColorPalette.swift（178 行）
  // ---------------------------------------------------------------------------
  check('cp.width', COLOR_PALETTE_WIDTH, 272)
  check('cp.padding', COLOR_PALETTE_PADDING, 16)
  check('cp.planeHeight', COLOR_PALETTE_PLANE_HEIGHT, 164)
  check('cp.thumb', `${COLOR_PALETTE_THUMB_SIZE},${COLOR_PALETTE_THUMB_RADIUS}`, '16,8')
  check('cp.hueStrip', `${COLOR_PALETTE_HUE_STRIP_INSET},${COLOR_PALETTE_HUE_STRIP_HEIGHT}`, '8,20')
  check('cp.brightnessStep', COLOR_PALETTE_BRIGHTNESS_STEP, 0.05)
  check('cp.hueStep', COLOR_PALETTE_HUE_STEP, 0.025)
  check('cp.hueThreshold', COLOR_PALETTE_HUE_RETAIN_THRESHOLD, 0.0001)
  check('cp.invalidHint', COLOR_PALETTE_INVALID_HINT, '请输入六位色值，例如 #EDA647')

  {
    const red = hsbFromRgb({ red: 1, green: 0, blue: 0 })
    check('cp.hsbRedHue', red.hue, 0)
    check('cp.hsbRedSaturation', red.saturation, 1)
    check('cp.hsbRedBrightness', red.brightness, 1)
    const green = hsbFromRgb({ red: 0, green: 1, blue: 0 })
    check('cp.hsbGreenHue', green.hue, 1 / 3)
    const blue = hsbFromRgb({ red: 0, green: 0, blue: 1 })
    check('cp.hsbBlueHue', blue.hue, 2 / 3)
    const gray = hsbFromRgb({ red: 0.5, green: 0.5, blue: 0.5 })
    check('cp.hsbGraySaturation', gray.saturation, 0)
    check('cp.hsbGrayHue', gray.hue, 0)
    const black = hsbFromRgb({ red: 0, green: 0, blue: 0 })
    check('cp.hsbBlackBrightness', black.brightness, 0)
    check('cp.hsbBlackSaturation', black.saturation, 0)
  }
  {
    const back = hsbToRgb({ hue: 0, saturation: 1, brightness: 1 })
    check('cp.hsvToRgbRed', `${back.red},${back.green},${back.blue}`, '1,0,0')
    const white = hsbToRgb({ hue: 0.3, saturation: 0, brightness: 1 })
    check('cp.hsvToRgbWhite', `${white.red},${white.green},${white.blue}`, '1,1,1')
    const wrapped = hsbToRgb({ hue: 1.25, saturation: 1, brightness: 1 })
    check('cp.hsvWrapHue', wrapped.green, 1)
  }

  check('cp.rebaseKeepsHue',
    colorPaletteRebase({ hue: 0.7, saturation: 0.5, brightness: 0.5 }, { hue: 0, saturation: 0, brightness: 0 }).hue, 0.7)
  check('cp.rebaseTakesHue',
    colorPaletteRebase({ hue: 0.7, saturation: 0.5, brightness: 0.5 }, { hue: 0.2, saturation: 0.4, brightness: 0.9 }).hue, 0.2)
  check('cp.rebaseThresholdBoundary',
    colorPaletteRebase({ hue: 0.7, saturation: 0, brightness: 0 }, { hue: 0.2, saturation: 0.0001, brightness: 0.5 }).hue, 0.7)

  {
    const point = colorPalettePlanePoint({ saturation: 0.5, brightness: 1, width: 200, height: 100 })
    check('cp.planePointX', point.x, 100)
    check('cp.planePointYClamped', point.y, 8)
    const maxPoint = colorPalettePlanePoint({ saturation: 1, brightness: 0, width: 200, height: 100 })
    check('cp.planePointXMax', maxPoint.x, 192)
    check('cp.planePointYMax', maxPoint.y, 92)
    const drag = colorPalettePlaneDragValue({ x: 100, y: 50, width: 200, height: 100 })
    check('cp.planeDragSaturation', drag.saturation, 0.5)
    check('cp.planeDragBrightness', drag.brightness, 0.5)
    const zero = colorPalettePlaneDragValue({ x: 100, y: 50, width: 0, height: 0 })
    check('cp.planeDragZeroWidth', zero.saturation, 1)
    check('cp.planeDragZeroHeight', zero.brightness, 0)
  }

  check('cp.hueTravel', colorPaletteHueTravel(200), 184)
  check('cp.hueTravelFloor', colorPaletteHueTravel(4), 1)
  check('cp.hueThumbHalf', colorPaletteHueThumbOffset(0.5, 200), 92)
  check('cp.hueDragStart', colorPaletteHueDragValue(8, 200), 0)
  check('cp.hueDragEnd', colorPaletteHueDragValue(192, 200), 1)
  check('cp.hueDragMiddle', colorPaletteHueDragValue(100, 200), 0.5)
  check('cp.hueDragNegative', colorPaletteHueDragValue(0, 200), 0)
  check('cp.hueGradient', colorPaletteHueGradientHues().join(','), '0,0.16666666666666666,0.3333333333333333,0.5,0.6666666666666666,0.8333333333333334,1')

  check('cp.hexValidHash', colorPaletteHexIsValid('#EDA647'), true)
  check('cp.hexValidPlain', colorPaletteHexIsValid('EDA647'), true)
  check('cp.hexInvalidShort', colorPaletteHexIsValid('#EDA64'), false)
  check('cp.hexInvalidEmpty', colorPaletteHexIsValid(''), false)
  check('cp.hexPreviewNull', colorPaletteHexPreview('#EDA64'), null)
  check('cp.hexPreviewValue', colorPaletteHexPreview('#EDA647').hexString, '#EDA647')
  check('cp.submitText', colorPaletteSubmitText(colorPaletteHexPreview('#123456')), '#123456')

  check('cp.planeA11y',
    colorPalettePlaneAccessibilityValue({ hue: 0.1, saturation: 0.5, brightness: 0.8 }),
    '饱和度 50%，亮度 80%')
  check('cp.hueA11y', colorPaletteHueAccessibilityValue(0.5), '180 度')
  check('cp.hexA11y', colorPaletteHexAccessibilityLabel('文字颜色'), '文字颜色十六进制值')
  check('cp.hexFromHsb', colorPaletteHexFromHsb({ hue: 0, saturation: 1, brightness: 1 }).hexString, '#FF0000')
  check('cp.hexFromHsbBlack', colorPaletteHexFromHsb({ hue: 0.5, saturation: 0, brightness: 0 }).hexString, '#000000')

  // ---------------------------------------------------------------------------
  // EditorScenePresetSheet.swift（179 行）
  // ---------------------------------------------------------------------------
  check('sps.titleSave', scenePresetSheetTitle(false), '保存场景预设')
  check('sps.titleUpdate', scenePresetSheetTitle(true), '更新场景预设')
  check('sps.saveTitleSave', scenePresetSaveTitle(false), '保存预设')
  check('sps.saveTitleUpdate', scenePresetSaveTitle(true), '更新预设')
  check('sps.subtitle', SCENE_PRESET_SHEET_SUBTITLE, '把这套配置留给下一次录制。')
  check('sps.placeholder', SCENE_PRESET_NAME_PLACEHOLDER, '例如：全屏上下裁切')
  check('sps.conflictHint',
    SCENE_PRESET_CONFLICT_HINT, '这个名称已存在，请换一个名称；更新已有预设请使用“更新此预设”。')
  check('sps.savingLabel', SCENE_PRESET_SAVING_LABEL, '正在保存背景与配置…')
  check('sps.applyLabel', SCENE_PRESET_APPLY_LABEL, '应用预设')
  check('sps.footnotePrefix', SCENE_PRESET_FOOTNOTE.startsWith('保留当前项目的素材'), true)
  check('sps.sheetWidth', SCENE_PRESET_SHEET_WIDTH, 480)
  check('sps.sheetPadding', SCENE_PRESET_SHEET_PADDING, 24)
  check('sps.previewWidth', SCENE_PRESET_PREVIEW_WIDTH, 500)
  check('sps.rowCount', SCENE_PRESET_CONFIGURATION_ROWS.length, 4)
  check('sps.rowTitles',
    SCENE_PRESET_CONFIGURATION_ROWS.map((r) => r.title).join(','),
    '画布与屏幕,摄像头,光标与运镜,声音与背景')
  check('sps.rowIcons',
    SCENE_PRESET_CONFIGURATION_ROWS.map((r) => r.icon).join(','),
    'rectangle.inset.filled,person.crop.rectangle,cursorarrow.motionlines,speaker.wave.2')
  check('sps.previewTexts',
    `${SCENE_PRESET_PREVIEW_TEXTS.title}|${SCENE_PRESET_PREVIEW_TEXTS.thumbnailUnavailable}`,
    '检查裁切适配|预览暂不可用，可取消后稍后重试。')

  check('sps.saveEnabled',
    scenePresetSaveEnabled({ isSaving: false, nameConflict: false, name: '场景 A' }), true)
  check('sps.saveBlockedSaving',
    scenePresetSaveEnabled({ isSaving: true, nameConflict: false, name: '场景 A' }), false)
  check('sps.saveBlockedConflict',
    scenePresetSaveEnabled({ isSaving: false, nameConflict: true, name: '场景 A' }), false)
  check('sps.saveBlockedBlank',
    scenePresetSaveEnabled({ isSaving: false, nameConflict: false, name: '   ' }), false)
  check('sps.saveBlockedEmpty',
    scenePresetSaveEnabled({ isSaving: false, nameConflict: false, name: '' }), false)
  check('sps.saveAllowsInnerSpace',
    scenePresetSaveEnabled({ isSaving: false, nameConflict: false, name: ' 场景 A ' }), true)

  {
    const landscape = scenePresetPreviewSize({ width: 1920, height: 1080 })
    check('sps.previewLandscapeWidth', landscape.width, 452)
    check('sps.previewLandscapeHeight', landscape.height, 254.25)
    const portrait = scenePresetPreviewSize({ width: 1080, height: 1920 })
    check('sps.previewPortraitWidth', portrait.width, 146.25)
    check('sps.previewPortraitHeight', portrait.height, 260)
    const square = scenePresetPreviewSize({ width: 500, height: 500 })
    check('sps.previewSquare', `${square.width},${square.height}`, '260,260')
    const zero = scenePresetPreviewSize({ width: 0, height: 0 })
    check('sps.previewZero', `${zero.width},${zero.height}`, '260,260')
  }

  check('sps.cropSummaryFull',
    sceneCropSummary({ x: 0, y: 0, width: 1, height: 1 }, { width: 1000, height: 500 }), '完整画面')
  check('sps.cropSummaryInsets',
    sceneCropSummary({ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, { width: 1000, height: 500 }),
    '上 50 · 下 50 · 左 100 · 右 100 px')
  check('sps.cropSummaryRoundsDown',
    sceneCropSummary({ x: 0.1, y: 0.1049, width: 0.8, height: 0.8 }, { width: 1000, height: 500 }).startsWith('上 52'),
    true)
  check('sps.cropSummaryRoundsUp',
    sceneCropSummary({ x: 0.1, y: 0.105, width: 0.8, height: 0.8 }, { width: 1000, height: 500 }).startsWith('上 53'),
    true)
  check('sps.fullCropDetected', normalizedCropIsFull({ x: 0, y: 0, width: 1, height: 1 }), true)
  check('sps.notFullCrop', normalizedCropIsFull({ x: 0, y: 0, width: 0.9, height: 1 }), false)
  {
    const rect = scenePresetOutlineRect({ x: 0.1, y: 0.2, width: 0.5, height: 0.4 }, { width: 1000, height: 500 })
    check('sps.outlineRect', `${rect.x},${rect.y},${rect.width},${rect.height}`, '100,100,500,200')
  }
  check('sps.dimensionSummaryNull',
    scenePresetDimensionSummary({ sourceDimensions: null, currentSize: { width: 100, height: 50 } }), null)
  check('sps.dimensionSummary',
    scenePresetDimensionSummary({
      sourceDimensions: { width: 2880, height: 1620 },
      currentSize: { width: 1920, height: 1080 },
    }), '2880 × 1620 → 1920 × 1080')
}

await runCaptureWindowBatch()



async function runPreviewAndSelectionBatch() {
  // ========== 7 文件 / 1375 行：预览诊断 / 录制就绪 / 选择反馈 /
  //            选择状态机 / 选择过渡 / 设备目录 / 音频增益分段
  const {
    // ---- PreviewFrameDiagnostics.swift
    PREVIEW_DIAGNOSTICS_ENVIRONMENT_KEY, PREVIEW_DIAGNOSTICS_MAX_CAPTURES,
    PREVIEW_DIAGNOSTICS_CAPTURE_WINDOW_SECONDS, PREVIEW_DIAGNOSTICS_MAX_MEASUREMENTS,
    PREVIEW_DIAGNOSTICS_REPORT_DELAY_SECONDS, PREVIEW_DIAGNOSTICS_INFO_SAMPLE_INTERVAL,
    PREVIEW_DIAGNOSTICS_MAX_PENDING_RENDER_INFO, PREVIEW_DIAGNOSTICS_REPORT_NOTE,
    previewDiagnosticsConfigured, previewDiagnosticsEnqueueFrame,
    previewDiagnosticsPercentile, previewDiagnosticsStats,
    previewDiagnosticsPresentedFPS, previewDiagnosticsDeadlineDelayMS,
    previewDiagnosticsWithinWindow, previewDiagnosticsShouldCollectRenderInfo,
    previewDiagnosticsRenderInfoUpdate, previewDiagnosticsBuildReport,
    PreviewFrameDiagnostics,
    // ---- CaptureReadiness.swift
    captureDisplayDimensions, captureDisplayPickerLabel, captureDisplayFromSnapshot,
    CAPTURE_UNKNOWN_DISPLAY, captureHasSufficientDisk, captureInsufficientDiskMessage,
    captureDisplayCanShowTargetRate, captureFrameRateWarningText,
    captureAvailableDiskBytes, estimateRecordingBytes, captureReadinessCurrent,
    capturePermissionStateFromAuthorizationStatus, capturePermissionStateLabel,
    CAPTURE_PERMISSION_STATE_LABELS, formatFileByteCount,
    // ---- AppChoiceFeedback.swift
    APP_CHOICE_MINIMUM_PRESS_DURATION, APP_CHOICE_ACTIVATION_RELEASE_WINDOW,
    APP_CHOICE_DISABLED_OPACITY, APP_CHOICE_CONTENT_PRESSED_SCALE,
    APP_CHOICE_ICON_PRESSED_SCALE, APP_CHOICE_PRESS_ANIMATION_SECONDS,
    APP_CHOICE_PRESS_DEFAULT, appChoiceKeyPressDecision, AppChoiceFeedback,
    appChoiceContentScale, appChoiceIconScale,
    // ---- CaptureSelectionState.swift
    makeCaptureSelectionToken, captureSelectionTokensEqual, captureSelectionTargetSource,
    materializeCaptureSelectionTarget, CAPTURE_SELECTION_IDLE, captureSelectionSession,
    captureSelectionSelectedSource, captureSelectionTarget, captureSelectionCanStartRecording,
    captureSelectionTargetsEqual, captureSelectionStatesEqual, reduceCaptureSelection,
    CaptureSelectionCoordinator,
    // ---- CaptureSelectionTransition.swift
    CAPTURE_SELECTION_PRESENT_FADE_SECONDS, CAPTURE_SELECTION_RETIRE_FADE_SECONDS,
    CAPTURE_SELECTION_CARD_HIDE_SECONDS, CAPTURE_SELECTION_CARD_OFFSET_Y,
    CAPTURE_SELECTION_CARD_SCALE, CAPTURE_SELECTION_CARD_MOTION_SECONDS,
    CAPTURE_SELECTION_RETIRE_PREREQUISITES, captureSelectionFadePlan,
    captureSelectionPresentStartAlpha, CaptureSelectionWindowTransition,
    captureSelectionCardShowPlan, framesEqual, captureSelectionCardHidePlan,
    captureSelectionCardAnimatePlan, captureSelectionCardMotion,
    CaptureSelectionCardTransition,
    // ---- CaptureDeviceCatalog.swift
    runtimeFormatResolution, runtimeFormatLabel, captureDeviceInfos,
    CAPTURE_DEVICE_IOS_MODEL_ID, CAPTURE_DEVICE_DISCOVERY_ROLES,
    captureDeviceRequiresIOSModelID, captureDeviceIsEligible,
    captureEnableIOSScreenCaptureDecision, captureDeviceResolutionsFromFormats,
    captureDeviceDefaultQueryForRequest, captureResolveLiveDevice,
    CaptureDeviceCatalogScheduler,
    // ---- TimelineAudioGainProcessor.swift
    TIMELINE_AUDIO_GAIN_EPSILON, timelineAudioGainClamped, timelineAudioGainValidSpans,
    timelineAudioGainNeedsProcessor, timelineAudioGainParametersPlan,
    timelineAudioGainFirstSpanIndex, timelineAudioGainNextBoundaryFrame,
    timelineAudioGainSegments, timelineAudioGainScaleKind, timelineAudioGainSampleCount,
    // ---- 依赖（CaptureConfiguration，本批顺带导出）
    makeCaptureConfiguration,
  } = m

  // ---------------------------------------------------------------------------
  // PreviewFrameDiagnostics.swift（180 行）
  // ---------------------------------------------------------------------------
  check('pfd.envKey', PREVIEW_DIAGNOSTICS_ENVIRONMENT_KEY, 'DOGSC_PREVIEW_DIAGNOSTICS')
  check('pfd.configuredOn', previewDiagnosticsConfigured({ DOGSC_PREVIEW_DIAGNOSTICS: '1' }), true)
  check('pfd.configuredTrueString',
    previewDiagnosticsConfigured({ DOGSC_PREVIEW_DIAGNOSTICS: 'true' }), false)
  check('pfd.configuredAbsent', previewDiagnosticsConfigured({}), false)
  check('pfd.maxCaptures', PREVIEW_DIAGNOSTICS_MAX_CAPTURES, 3)
  check('pfd.windowSeconds', PREVIEW_DIAGNOSTICS_CAPTURE_WINDOW_SECONDS, 10)
  check('pfd.maxMeasurements', PREVIEW_DIAGNOSTICS_MAX_MEASUREMENTS, 900)
  check('pfd.reportDelay', PREVIEW_DIAGNOSTICS_REPORT_DELAY_SECONDS, 11)
  check('pfd.infoInterval', PREVIEW_DIAGNOSTICS_INFO_SAMPLE_INTERVAL, 0.25)
  check('pfd.maxPending', PREVIEW_DIAGNOSTICS_MAX_PENDING_RENDER_INFO, 4)

  const enqueued = previewDiagnosticsEnqueueFrame(
    { captureID: 2, index: 5, queuedAt: 1, collectsRenderInfo: true }, 9.5)
  check('pfd.enqueueQueuedAt', enqueued.queuedAt, 9.5)
  check('pfd.enqueueKeepsCaptureID', enqueued.captureID, 2)
  check('pfd.enqueueKeepsIndex', enqueued.index, 5)
  check('pfd.enqueueKeepsCollects', enqueued.collectsRenderInfo, true)

  check('pfd.percentileTwenty',
    previewDiagnosticsPercentile([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20], 0.95), 19)
  check('pfd.percentileSingle', previewDiagnosticsPercentile([7], 0.95), 7)
  check('pfd.percentileEmpty', previewDiagnosticsPercentile([], 0.95), 0)
  check('pfd.percentileZeroFraction', previewDiagnosticsPercentile([3, 9], 0), 3)

  check('pfd.statsEmptyNull', previewDiagnosticsStats([]), null)
  const st = previewDiagnosticsStats([2, 4, 6])
  check('pfd.statsCount', st.count, 3)
  check('pfd.statsMean', st.mean, 4)
  check('pfd.statsP95', st.p95, 4)
  check('pfd.statsMax', st.max, 6)

  check('pfd.fpsSixtyInOneSecond', previewDiagnosticsPresentedFPS(61, 1), 60)
  check('pfd.fpsZeroSpan', previewDiagnosticsPresentedFPS(61, 0), 0)
  check('pfd.fpsSingleShown', previewDiagnosticsPresentedFPS(1, 2), 0)
  check('pfd.fpsNegativeSpan', previewDiagnosticsPresentedFPS(5, -1), 0)

  check('pfd.deadlineClampedEarly', previewDiagnosticsDeadlineDelayMS(1.0, 1.2), 0)
  check('pfd.deadlineLate', previewDiagnosticsDeadlineDelayMS(1.25, 1.2), 50, 1e-6)

  check('pfd.withinWindow', previewDiagnosticsWithinWindow(0, 9.9), true)
  check('pfd.atWindowEdge', previewDiagnosticsWithinWindow(0, 10), false)

  check('pfd.collectFirstFrame',
    previewDiagnosticsShouldCollectRenderInfo({ now: 100, lastInfoSampleAt: 0, pendingRenderInfo: 0 }), true)
  check('pfd.collectTooSoon',
    previewDiagnosticsShouldCollectRenderInfo({ now: 100.1, lastInfoSampleAt: 100, pendingRenderInfo: 0 }), false)
  check('pfd.collectBackpressure',
    previewDiagnosticsShouldCollectRenderInfo({ now: 100, lastInfoSampleAt: 0, pendingRenderInfo: 4 }), false)
  check('pfd.collectUnderLimit',
    previewDiagnosticsShouldCollectRenderInfo({ now: 100.3, lastInfoSampleAt: 100, pendingRenderInfo: 3 }), true)

  const renderInfo = previewDiagnosticsRenderInfoUpdate(
    { kernelCompileSeconds: 0.002, kernelExecutionSeconds: 0.004, passCount: 3, pixelsProcessed: 1000 })
  check('pfd.renderInfoCompileMS', renderInfo.compileMS, 2)
  check('pfd.renderInfoExecutionMS', renderInfo.executionMS, 4)
  check('pfd.renderInfoPasses', renderInfo.passes, 3)
  check('pfd.renderInfoPixels', renderInfo.pixels, 1000)

  {
    const diag = new PreviewFrameDiagnostics()
    const first = diag.beginFrame({ epoch: 10, outputTime: 0, target: 0, evaluationMS: 1, now: 0 })
    check('pfd.classFirstCapture', first.captureID, 1)
    check('pfd.classFirstIndex', first.index, 0)
    // 首帧时 lastInfoSampleAt 仍是 0，now 也是 0 → 0 - 0 < 0.25 → 不采样
    check('pfd.classFirstNoInfo', first.collectsRenderInfo, false)
    const second = diag.beginFrame({ epoch: 10, outputTime: 1, target: 1, evaluationMS: 2, now: 0.3 })
    check('pfd.classSameEpochIndex', second.index, 1)
    check('pfd.classSecondCollects', second.collectsRenderInfo, true)
    diag.encoded(second, { queueMS: 1, graphMS: 2, drawableWaitMS: 3, encodeMS: 4 })
    diag.presented(second, 1.5)
    // 0 表示没显示 → 不得写入
    const third = diag.beginFrame({ epoch: 10, outputTime: 2, target: 2, evaluationMS: 3, now: 0.6 })
    diag.presented(third, 0)
    const report = diag.report(1)
    check('pfd.classReportTicks', report.ticks, 3)
    check('pfd.classReportSubmitted', report.submitted, 1)
    check('pfd.classReportPresented', report.actuallyPresented, 1)
    check('pfd.classReportPresentedFPS', report.presentedFPS, 0)
    check('pfd.classReportOutputStart', report.outputStart, 0)
    check('pfd.classReportOutputEnd', report.outputEnd, 2)
    check('pfd.classReportEpoch', report.epoch, 10)
    check('pfd.classReportNullAfterRemoval', diag.report(1), null)
    check('pfd.classReportNote', report.note, PREVIEW_DIAGNOSTICS_REPORT_NOTE)
    // 已出报告之后同 epoch 的帧：captureCount 仍指向那条已删除的批次
    check('pfd.classAfterReportRejected',
      diag.beginFrame({ epoch: 10, outputTime: 3, target: 3, evaluationMS: 4, now: 0.9 }), null)
  }

  {
    const diag = new PreviewFrameDiagnostics()
    check('pfd.capEpoch1',
      diag.beginFrame({ epoch: 1, outputTime: 0, target: 0, evaluationMS: 0, now: 0 }) != null, true)
    check('pfd.capEpoch2',
      diag.beginFrame({ epoch: 2, outputTime: 0, target: 0, evaluationMS: 0, now: 0 }) != null, true)
    check('pfd.capEpoch3',
      diag.beginFrame({ epoch: 3, outputTime: 0, target: 0, evaluationMS: 0, now: 0 }) != null, true)
    check('pfd.capEpoch4Rejected',
      diag.beginFrame({ epoch: 4, outputTime: 0, target: 0, evaluationMS: 0, now: 0 }), null)
    check('pfd.capCount', diag.captureCountValue, 3)
    // 第 4 个 epoch 被拒时不能污染 lastEpoch
    check('pfd.capLastEpoch', diag.lastEpochValue, 3)
  }

  {
    const diag = new PreviewFrameDiagnostics()
    diag.beginFrame({ epoch: 1, outputTime: 0, target: 0, evaluationMS: 0, now: 0 })
    check('pfd.windowInside',
      diag.beginFrame({ epoch: 1, outputTime: 1, target: 1, evaluationMS: 1, now: 9.99 }) != null, true)
    check('pfd.windowOutside',
      diag.beginFrame({ epoch: 1, outputTime: 2, target: 2, evaluationMS: 2, now: 10 }), null)
  }

  {
    const diag = new PreviewFrameDiagnostics()
    let accepted = 0
    let rejectedAt = -1
    for (let index = 0; index < 901; index += 1) {
      const frame = diag.beginFrame({ epoch: 1, outputTime: index, target: index, evaluationMS: 0, now: 0 })
      if (frame == null) { rejectedAt = index } else { accepted += 1 }
    }
    check('pfd.maxMeasurementsAccepted', accepted, 900)
    check('pfd.maxMeasurementsRejectedAt', rejectedAt, 900)
  }

  {
    const diag = new PreviewFrameDiagnostics()
    const frame = diag.beginFrame({ epoch: 1, outputTime: 0, target: 0, evaluationMS: 0, now: 100 })
    check('pfd.reserveOK', diag.reserveRenderInfo(frame), true)
    check('pfd.reservePending', diag.pendingRenderInfoCount, 1)
    diag.releaseRenderInfo(frame, null)
    check('pfd.releasePending', diag.pendingRenderInfoCount, 0)
    diag.releaseRenderInfo(frame, { kernelCompileSeconds: 0.001, kernelExecutionSeconds: 0.003, passCount: 1, pixelsProcessed: 10 })
    check('pfd.releaseNeverNegative', diag.pendingRenderInfoCount, 0)
    const report = diag.report(1)
    check('pfd.releaseAppliedCompile', report.ciKernelCompileMS.max, 1)
    check('pfd.releaseAppliedExecution', report.ciKernelExecutionMS.max, 3)
    // 报告已摘掉 → 再预留必须失败
    check('pfd.reserveAfterReport', diag.reserveRenderInfo(frame), false)
  }

  check('pfd.coalescedCount', (() => {
    const diag = new PreviewFrameDiagnostics()
    const frame = diag.beginFrame({ epoch: 1, outputTime: 0, target: 0, evaluationMS: 0, now: 0 })
    diag.coalesced(frame)
    diag.failed(frame)
    const report = diag.report(1)
    return `${report.coalesced}/${report.failed}`
  })(), '1/1')

  check('pfd.buildReportFPS', (() => {
    const report = previewDiagnosticsBuildReport(1, {
      epoch: 7, startedAt: 0, lastInfoSampleAt: 0,
      measurements: [
        { outputTime: 0, target: 0, evaluationMS: 0, presentedAt: 1.0 },
        { outputTime: 1, target: 1, evaluationMS: 0, presentedAt: 1.5 },
        { outputTime: 2, target: 2, evaluationMS: 0 },
      ],
    })
    return `${report.actuallyPresented}:${report.presentedFPS}`
  })(), '2:2')
  check('pfd.buildReportIntervals', (() => {
    const report = previewDiagnosticsBuildReport(1, {
      epoch: 7, startedAt: 0, lastInfoSampleAt: 0,
      measurements: [
        { outputTime: 0, target: 0, evaluationMS: 0, presentedAt: 1.0 },
        { outputTime: 1, target: 1, evaluationMS: 0, presentedAt: 1.5 },
      ],
    })
    return report.displayIntervalMS.max
  })(), 500)
  const deadlineReport = previewDiagnosticsBuildReport(1, {
    epoch: 7, startedAt: 0, lastInfoSampleAt: 0,
    measurements: [
      { outputTime: 0, target: 1.0, evaluationMS: 0, presentedAt: 1.2 },
      // 提前送达（1.9 < 2.0）夹到 0，不得算成负延迟
      { outputTime: 1, target: 2.0, evaluationMS: 0, presentedAt: 1.9 },
    ],
  })
  check('pfd.buildReportDeadlineMax', deadlineReport.deadlineDelayMS.max, 200, 1e-6)
  check('pfd.buildReportDeadlineMean', deadlineReport.deadlineDelayMS.mean, 100, 1e-6)

  // ---------------------------------------------------------------------------
  // CaptureReadiness.swift（181 行）
  // ---------------------------------------------------------------------------
  const display5K = { id: 1, name: 'Studio Display', width: 5120, height: 2880, refreshRate: 60 }
  check('cr.h264Envelope', (() => {
    const d = captureDisplayDimensions(display5K, 'h264')
    return `${d.width}x${d.height}`
  })(), '4096x2304')
  check('cr.nativeEnvelope', (() => {
    const d = captureDisplayDimensions(display5K, 'hevc')
    return `${d.width}x${d.height}`
  })(), '5120x2880')
  check('cr.pickerLabel', captureDisplayPickerLabel(
    { id: 2, name: '内置', width: 2560, height: 1440, refreshRate: 60 }),
    '内置 · 2560×1440 · 60 Hz')

  check('cr.snapshotNoID', captureDisplayFromSnapshot({
    displayID: null, name: 'x', modeRefreshRate: 60, maximumFramesPerSecond: 60,
    pixelWidth: 100, pixelHeight: 100 }), null)
  check('cr.snapshotRefreshFallback', captureDisplayFromSnapshot({
    displayID: 1, name: 'x', modeRefreshRate: 0, maximumFramesPerSecond: 120,
    pixelWidth: 100, pixelHeight: 100 }).refreshRate, 120)
  check('cr.snapshotRefreshMin', captureDisplayFromSnapshot({
    displayID: 1, name: 'x', modeRefreshRate: 0, maximumFramesPerSecond: 0,
    pixelWidth: 100, pixelHeight: 100 }).refreshRate, 1)
  check('cr.snapshotRefreshRounded', captureDisplayFromSnapshot({
    displayID: 1, name: 'x', modeRefreshRate: 59.94, maximumFramesPerSecond: 60,
    pixelWidth: 100, pixelHeight: 100 }).refreshRate, 60)
  check('cr.snapshotDimensionFloor', (() => {
    const d = captureDisplayFromSnapshot({
      displayID: 1, name: 'x', modeRefreshRate: 60, maximumFramesPerSecond: 60,
      pixelWidth: 0, pixelHeight: 0 })
    return `${d.width}x${d.height}`
  })(), '1x1')

  const readinessBase = {
    hasScreenRecordingPermission: true, availableDiskBytes: 1_000_000_000,
    estimatedOneMinuteBytes: 1_000_000_000, displayRefreshRate: 60,
    targetFrameRate: 60, captureCodec: 'h264',
  }
  check('cr.sufficientNull', captureHasSufficientDisk({ ...readinessBase, availableDiskBytes: null }), true)
  check('cr.sufficientEqual', captureHasSufficientDisk(readinessBase), true)
  check('cr.insufficient',
    captureHasSufficientDisk({ ...readinessBase, availableDiskBytes: 999_999_999 }), false)
  check('cr.messageNullWhenEnough', captureInsufficientDiskMessage(readinessBase), null)
  check('cr.messageNullWhenUnknown',
    captureInsufficientDiskMessage({ ...readinessBase, availableDiskBytes: null }), null)
  check('cr.messageText',
    captureInsufficientDiskMessage({ ...readinessBase, availableDiskBytes: 500_000_000 }),
    '开始录制需预留约 1 分钟的空间（1 GB），当前可用 500 MB。请再释放约 500 MB 后重试。')

  check('cr.canShowNull',
    captureDisplayCanShowTargetRate({ ...readinessBase, displayRefreshRate: null }), true)
  check('cr.canShowEqual', captureDisplayCanShowTargetRate(readinessBase), true)
  check('cr.canShowBelow',
    captureDisplayCanShowTargetRate({ ...readinessBase, displayRefreshRate: 30 }), false)
  check('cr.warningNull', captureFrameRateWarningText(readinessBase), null)
  check('cr.warningText',
    captureFrameRateWarningText({ ...readinessBase, displayRefreshRate: 30 }),
    '目标为 60 FPS，但显示器当前仅报告 30 Hz；录制会保留实际帧率，不会补帧冒充。')

  check('cr.diskWalksUp', captureAvailableDiskBytes({
    workingFolder: '/Users/me/Library/Working',
    pathExists: (p) => p === '/Users/me',
    freeBytesAtPath: (p) => (p === '/Users/me' ? 42 : null),
  }), 42)
  check('cr.diskExistingFolder', captureAvailableDiskBytes({
    workingFolder: '/data',
    pathExists: () => true,
    freeBytesAtPath: (p) => (p === '/data' ? 7 : null),
  }), 7)
  check('cr.diskRootFallback', captureAvailableDiskBytes({
    workingFolder: '/a/b/c',
    pathExists: (p) => p === '/',
    freeBytesAtPath: (p) => (p === '/' ? 11 : null),
  }), 11)

  const noBitrate = () => 2_000_000
  check('cr.estimateProRes', estimateRecordingBytes({
    width: 1920, height: 1080, frameRate: 30, codec: 'proRes422', duration: 60,
    exportBitrate: noBitrate,
  }), 934_560_000)
  check('cr.estimateProResFloor', estimateRecordingBytes({
    width: 320, height: 240, frameRate: 30, codec: 'proRes422', duration: 60,
    exportBitrate: noBitrate,
  }), 751_440_000)
  check('cr.estimateHevc', estimateRecordingBytes({
    width: 1920, height: 1080, frameRate: 30, codec: 'hevc', duration: 60,
    exportBitrate: noBitrate,
  }), 16_440_000)

  check('cr.currentFirstDisplay', (() => {
    const r = captureReadinessCurrent({
      displays: [{ id: 3, name: 'A', width: 1920, height: 1080, refreshRate: 60 }],
      displayID: null, targetFrameRate: 60, captureCodec: 'hevc',
      hasScreenRecordingPermission: true, availableDiskBytes: 100,
      exportBitrate: noBitrate,
    })
    return `${r.displayRefreshRate}:${r.estimatedOneMinuteBytes}`
  })(), '60:16440000')
  check('cr.currentByID', (() => {
    const r = captureReadinessCurrent({
      displays: [
        { id: 3, name: 'A', width: 1920, height: 1080, refreshRate: 60 },
        { id: 4, name: 'B', width: 1280, height: 720, refreshRate: 30 },
      ],
      displayID: 4, targetFrameRate: 30, captureCodec: 'h264',
      hasScreenRecordingPermission: false, availableDiskBytes: null,
      exportBitrate: noBitrate,
    })
    return `${r.displayRefreshRate}:${r.hasScreenRecordingPermission}`
  })(), '30:false')
  check('cr.currentUnknownDisplay', (() => {
    const r = captureReadinessCurrent({
      displays: [], displayID: 9, targetFrameRate: 60, captureCodec: 'hevc',
      hasScreenRecordingPermission: true, availableDiskBytes: 0,
      exportBitrate: noBitrate,
    })
    return `${r.displayRefreshRate}:${r.estimatedOneMinuteBytes}`
  })(), `60:${CAPTURE_UNKNOWN_DISPLAY.width === 1920 ? 16_440_000 : -1}`)

  check('cr.permissionUnknown', capturePermissionStateFromAuthorizationStatus('unknown'), 'restricted')
  check('cr.permissionAuthorized',
    capturePermissionStateFromAuthorizationStatus('authorized'), 'authorized')
  check('cr.permissionLabel', capturePermissionStateLabel('denied'), '未授权')
  check('cr.permissionLabels', Object.keys(CAPTURE_PERMISSION_STATE_LABELS).length, 4)

  check('cr.byteCount999', formatFileByteCount(999), '999 bytes')
  check('cr.byteCount1000', formatFileByteCount(1000), '1 KB')
  check('cr.byteCount1500', formatFileByteCount(1500), '1.5 KB')
  check('cr.byteCountZero', formatFileByteCount(0), '0 bytes')
  check('cr.byteCountNaN', formatFileByteCount(Number.NaN), '0 bytes')

  // ---------------------------------------------------------------------------
  // AppChoiceFeedback.swift（182 行）
  // ---------------------------------------------------------------------------
  check('acf.minimumPress', APP_CHOICE_MINIMUM_PRESS_DURATION, 0.1)
  check('acf.activationWindow', APP_CHOICE_ACTIVATION_RELEASE_WINDOW, 0.05)
  check('acf.disabledOpacity', APP_CHOICE_DISABLED_OPACITY, 0.45)
  check('acf.contentScale', APP_CHOICE_CONTENT_PRESSED_SCALE, 0.96)
  check('acf.iconScale', APP_CHOICE_ICON_PRESSED_SCALE, 0.9)
  check('acf.pressAnimation', APP_CHOICE_PRESS_ANIMATION_SECONDS, 0.09)
  check('acf.defaultNotPressed', APP_CHOICE_PRESS_DEFAULT.pressed, false)

  check('acf.keyDisabled',
    appChoiceKeyPressDecision({ key: 'return', isEnabled: false, modifiers: [] }), 'ignored')
  check('acf.keyWithModifier',
    appChoiceKeyPressDecision({ key: 'return', isEnabled: true, modifiers: ['command'] }), 'ignored')
  check('acf.keyReturn',
    appChoiceKeyPressDecision({ key: 'return', isEnabled: true, modifiers: [] }), 'handled')
  check('acf.keyOther',
    appChoiceKeyPressDecision({ key: 'space', isEnabled: true, modifiers: [] }), 'ignored')

  {
    const feedback = new AppChoiceFeedback()
    feedback.trackPress(1, true, true)
    check('acf.trackBegins', `${feedback.press.pressed}/${feedback.press.wasSelected}`, 'true/true')
    feedback.trackPress(1.05, false, true)
    check('acf.shortPressHeld', feedback.press.pressed, true)
    check('acf.shortPressDelay', feedback.pendingReleaseDelay(1.05), 0.05, 1e-9)
    check('acf.shortPressSettleEarly', feedback.settle(1.099), false)
    check('acf.shortPressSettleAt', feedback.settle(1.1), true)
    check('acf.shortPressReleased', feedback.press.pressed, false)
    check('acf.shortPressDelayGone', feedback.pendingReleaseDelay(1.2), null)
  }

  {
    const feedback = new AppChoiceFeedback()
    feedback.trackPress(1, true, false)
    feedback.trackPress(1.5, false, false)
    check('acf.longHoldReleasesNow', feedback.press.pressed, false)
    check('acf.longHoldNoDelay', feedback.pendingReleaseDelay(1.5), null)
  }

  {
    const feedback = new AppChoiceFeedback()
    feedback.trackPress(1, true, true)
    // action 与 isPressed=false 的先后任意：这里先等 action
    feedback.activate(1.02, true)
    check('acf.activateConsumesNative', feedback.press.pressed, true)
    feedback.trackPress(1.05, false, true)
    // 若 activate 重新 begin 过，startedAt 会变成 1.02 → 结束于 1.12
    check('acf.activateDidNotRestart', feedback.pendingReleaseDelay(1.05), 0.05, 1e-9)
  }

  {
    const feedback = new AppChoiceFeedback()
    // 键盘/无障碍触发：完全没有原生按下过程
    feedback.activate(5, false)
    check('acf.activateWithoutNative', feedback.press.pressed, true)
    check('acf.activateWithoutNativeDelay', feedback.pendingReleaseDelay(5), 0.1, 1e-9)
    feedback.settle(5.1)
    check('acf.activateSettles', feedback.press.pressed, false)
  }

  check('acf.contentScaleEngaged',
    appChoiceContentScale({ press: { pressed: true, wasSelected: true }, reduceMotion: false }), 0.96)
  check('acf.contentScaleOther',
    appChoiceContentScale({ press: { pressed: true, wasSelected: false }, reduceMotion: false }), 1)
  check('acf.contentScaleReduceMotion',
    appChoiceContentScale({ press: { pressed: true, wasSelected: true }, reduceMotion: true }), 1)
  check('acf.iconScaleEngaged',
    appChoiceIconScale({ press: { pressed: true, wasSelected: false }, reduceMotion: false }), 0.9)
  check('acf.iconScaleSelected',
    appChoiceIconScale({ press: { pressed: true, wasSelected: true }, reduceMotion: false }), 1)

  // ---------------------------------------------------------------------------
  // CaptureSelectionState.swift（204 行）
  // ---------------------------------------------------------------------------
  check('css.tokenEqual',
    captureSelectionTokensEqual(makeCaptureSelectionToken(3), makeCaptureSelectionToken(3)), true)
  check('css.tokenNotEqual',
    captureSelectionTokensEqual(makeCaptureSelectionToken(3), makeCaptureSelectionToken(4)), false)
  check('css.tokenNullEqual', captureSelectionTokensEqual(null, null), true)
  check('css.tokenNullVsValue',
    captureSelectionTokensEqual(null, makeCaptureSelectionToken(1)), false)

  check('css.targetSourceDisplay', captureSelectionTargetSource({ kind: 'display', id: 1, name: 'A' }), 'display')
  check('css.targetSourceWindow',
    captureSelectionTargetSource({ kind: 'window', id: 1, name: 'W',
      applicationBundleIdentifier: null, applicationName: null }), 'window')
  check('css.targetSourceArea',
    captureSelectionTargetSource({ kind: 'area', displayID: null, displayName: null,
      rect: { x: 0, y: 0, width: 1, height: 1 } }), 'area')
  check('css.targetSourceDevice',
    captureSelectionTargetSource({ kind: 'device', id: 'd', name: 'D' }), 'device')

  const selectionBase = makeCaptureConfiguration({
    windowID: 7, windowName: 'OldWindow', deviceID: 'old', deviceName: 'Old',
    area: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
    systemAudioScope: 'selectedApplication',
  })
  check('css.materializeDisplayClears',
    (() => {
      const c = materializeCaptureSelectionTarget(selectionBase, { kind: 'display', id: 2, name: 'D2' })
      return `${c.source}:${c.windowID}:${c.deviceID}:${c.area}:${c.displayID}`
    })(), 'display:null:null:null:2')
  check('css.materializeDisplayKeepsScope',
    materializeCaptureSelectionTarget(selectionBase, { kind: 'display', id: 2, name: 'D2' })
      .systemAudioScope, 'selectedApplication')
  check('css.materializeWindowWithoutBundle',
    materializeCaptureSelectionTarget(selectionBase, { kind: 'window', id: 9, name: 'C',
      applicationBundleIdentifier: null, applicationName: null }).systemAudioScope, 'all')
  check('css.materializeWindowWithBundle',
    (() => {
      const c = materializeCaptureSelectionTarget(selectionBase, { kind: 'window', id: 9, name: 'C',
        applicationBundleIdentifier: 'com.example', applicationName: 'C' })
      return `${c.systemAudioScope}:${c.selectedApplicationBundleIdentifier}`
    })(), 'selectedApplication:com.example')
  check('css.materializeAreaConstrained',
    (() => {
      const c = materializeCaptureSelectionTarget(selectionBase, { kind: 'area', displayID: 5,
        displayName: 'D5', rect: { x: -1, y: 0.5, width: 2, height: 2 } })
      return `${c.area.x},${c.area.y},${c.area.width},${c.area.height}`
    })(), '0,0.5,1,0.5')
  check('css.materializeAreaScope',
    materializeCaptureSelectionTarget(selectionBase, { kind: 'area', displayID: 5, displayName: 'D5',
      rect: { x: 0, y: 0, width: 0.5, height: 0.5 } }).systemAudioScope, 'all')
  check('css.materializeDeviceScope',
    materializeCaptureSelectionTarget(selectionBase, { kind: 'device', id: 'cam', name: 'Cam' })
      .systemAudioScope, 'all')

  const t1 = makeCaptureSelectionToken(1)
  const t2 = makeCaptureSelectionToken(2)
  const displayTarget = { kind: 'display', id: 2, name: 'D2' }
  const windowTarget = { kind: 'window', id: 3, name: 'W3',
    applicationBundleIdentifier: null, applicationName: null }

  check('css.reduceChoose',
    reduceCaptureSelection(CAPTURE_SELECTION_IDLE,
      { kind: 'choose', source: 'display', token: t1 }).kind, 'selecting')
  const selecting = reduceCaptureSelection(CAPTURE_SELECTION_IDLE,
    { kind: 'choose', source: 'display', token: t1 })
  check('css.reduceConfirmStaleToken',
    reduceCaptureSelection(selecting, { kind: 'confirm', target: displayTarget, token: t2 }) === selecting, true)
  check('css.reduceConfirmSourceMismatch',
    reduceCaptureSelection(selecting, { kind: 'confirm', target: windowTarget, token: t1 }) === selecting, true)
  const ready = reduceCaptureSelection(selecting, { kind: 'confirm', target: displayTarget, token: t1 })
  check('css.reduceConfirmReady', ready.kind, 'ready')
  check('css.reduceConfirmTarget', captureSelectionTarget(ready).name, 'D2')
  check('css.reduceCanStart', captureSelectionCanStartRecording(ready), true)
  check('css.reduceCanStartSelecting', captureSelectionCanStartRecording(selecting), false)
  check('css.reduceSelectedSource', captureSelectionSelectedSource(ready), 'display')
  check('css.reduceSessionToken', captureSelectionSession(ready).token.rawValue, 1)
  check('css.reduceIdleSession', captureSelectionSession(CAPTURE_SELECTION_IDLE), null)
  check('css.reduceUnlock', reduceCaptureSelection(ready, { kind: 'unlock', token: t1 }).kind, 'selecting')
  check('css.reduceUnlockStale',
    reduceCaptureSelection(ready, { kind: 'unlock', token: t2 }) === ready, true)
  check('css.reduceCancel', reduceCaptureSelection(ready, { kind: 'cancel', token: t1 }).kind, 'idle')
  check('css.reduceCancelStale',
    reduceCaptureSelection(ready, { kind: 'cancel', token: t2 }) === ready, true)

  check('css.targetsEqual',
    captureSelectionTargetsEqual(displayTarget, { kind: 'display', id: 2, name: 'D2' }), true)
  check('css.targetsNotEqual',
    captureSelectionTargetsEqual(displayTarget, { kind: 'display', id: 2, name: 'D3' }), false)
  check('css.targetsDifferentKind',
    captureSelectionTargetsEqual(displayTarget, windowTarget), false)
  check('css.statesEqual', captureSelectionStatesEqual(ready, { ...ready }), true)
  check('css.statesNotEqualKind',
    captureSelectionStatesEqual(ready, selecting), false)

  {
    const coordinator = new CaptureSelectionCoordinator()
    const notifications = []
    const observed = new CaptureSelectionCoordinator((state) => notifications.push(state.kind))
    const session = observed.choose('window')
    check('css.coordinatorToken', session.token.rawValue, 1)
    check('css.coordinatorSource', session.source, 'window')
    check('css.coordinatorIsCurrent', observed.isCurrent(session.token), true)
    check('css.coordinatorIsNotCurrent', observed.isCurrent(makeCaptureSelectionToken(99)), false)
    check('css.coordinatorConfirmMismatch',
      observed.confirm(displayTarget, session.token), false)
    check('css.coordinatorConfirm',
      observed.confirm({ kind: 'window', id: 4, name: 'W4',
        applicationBundleIdentifier: null, applicationName: null }, session.token), true)
    check('css.coordinatorConfirmAgain',
      observed.confirm({ kind: 'window', id: 4, name: 'W4',
        applicationBundleIdentifier: null, applicationName: null }, session.token), false)
    check('css.coordinatorUnlock', observed.unlock(session.token), true)
    check('css.coordinatorUnlockAgain', observed.unlock(session.token), false)
    check('css.coordinatorCancel', observed.cancel(session.token), true)
    check('css.coordinatorCancelIdle', observed.cancel(session.token), false)
    check('css.coordinatorResetIdle', observed.reset(), false)
    observed.choose('device')
    check('css.coordinatorResetActive', observed.reset(), true)
    check('css.coordinatorStateAfterReset', observed.state.kind, 'idle')
    // 状态未变时不通知
    check('css.coordinatorNotifications', notifications.join(','),
      'selecting,ready,selecting,idle,selecting,idle')
    check('css.coordinatorFreshToken', coordinator.choose('display').token.rawValue, 1)
  }

  // ---------------------------------------------------------------------------
  // CaptureSelectionTransition.swift（217 行）
  // ---------------------------------------------------------------------------
  check('cst.presentFade', CAPTURE_SELECTION_PRESENT_FADE_SECONDS, 0.18)
  check('cst.retireFade', CAPTURE_SELECTION_RETIRE_FADE_SECONDS, 0.16)
  check('cst.cardHide', CAPTURE_SELECTION_CARD_HIDE_SECONDS, 0.14)
  check('cst.cardOffset', CAPTURE_SELECTION_CARD_OFFSET_Y, 6)
  check('cst.cardScale', CAPTURE_SELECTION_CARD_SCALE, 0.985)
  check('cst.cardMotionSeconds', CAPTURE_SELECTION_CARD_MOTION_SECONDS, 0.2)
  check('cst.retirePrerequisites', CAPTURE_SELECTION_RETIRE_PREREQUISITES.length, 4)

  check('cst.fadeIn', (() => {
    const p = captureSelectionFadePlan({ retiring: false, reduceMotion: false })
    return `${p.duration}:${p.closeOnCompletion}:${p.immediate}:${p.targetAlpha}`
  })(), '0.18:false:false:1')
  check('cst.fadeOut', (() => {
    const p = captureSelectionFadePlan({ retiring: true, reduceMotion: false })
    return `${p.duration}:${p.closeOnCompletion}:${p.immediate}:${p.targetAlpha}`
  })(), '0.16:true:false:0')
  check('cst.fadeOutReduceMotion', (() => {
    const p = captureSelectionFadePlan({ retiring: true, reduceMotion: true })
    return `${p.duration}:${p.closeOnCompletion}:${p.immediate}:${p.targetAlpha}`
  })(), '0:true:true:0')
  check('cst.presentStartAlpha', captureSelectionPresentStartAlpha(false), 0)
  check('cst.presentStartAlphaReduce', captureSelectionPresentStartAlpha(true), 1)

  {
    const closed = []
    const alphas = []
    const transition = new CaptureSelectionWindowTransition({
      reduceMotion: () => false,
      closeWindow: (key) => closed.push(key),
      setAlpha: (key, alpha) => alphas.push(`${key}=${alpha}`),
    })
    transition.present('a')
    check('cst.presentPending', transition.pendingCount, 1)
    transition.retire(['a'], true)
    check('cst.retireStillPending', transition.pendingCount, 1)
    transition.finishImmediately()
    check('cst.finishClears', transition.pendingCount, 0)
    check('cst.finishCloses', closed.join(','), 'a')
  }

  {
    const closed = []
    const transition = new CaptureSelectionWindowTransition({
      reduceMotion: () => true,
      closeWindow: (key) => closed.push(key),
      setAlpha: () => {},
    })
    transition.retire(['b'], true)
    check('cst.reduceMotionClosesImmediately', closed.join(','), 'b')
    check('cst.reduceMotionNoPending', transition.pendingCount, 0)
  }

  {
    const closed = []
    const transition = new CaptureSelectionWindowTransition({
      reduceMotion: () => false,
      closeWindow: (key) => closed.push(key),
      setAlpha: () => {},
    })
    transition.retire(['c'], false)
    check('cst.unanimatedRetireCloses', closed.join(','), 'c')
  }

  {
    const alphas = []
    const transition = new CaptureSelectionWindowTransition({
      reduceMotion: () => false,
      closeWindow: () => {},
      setAlpha: (key, alpha) => alphas.push(`${key}=${alpha}`),
    })
    transition.present('d')
    transition.settlePresentation(['d'])
    check('cst.settlePinsAlpha', alphas.join(',').endsWith('d=1'), true)
    check('cst.settleClears', transition.pendingCount, 0)
  }

  {
    const rect = { x: 10, y: 20, width: 100, height: 50 }
    check('cst.framesEqual', framesEqual(rect, { ...rect }), true)
    check('cst.framesNotEqual', framesEqual(rect, { ...rect, y: 21 }), false)
    check('cst.showFirst', (() => {
      const p = captureSelectionCardShowPlan({ isPresented: false, targetFrame: null, target: rect })
      return `${p.entering}:${p.updateFrame}`
    })(), 'true:true')
    check('cst.showSameFrame', (() => {
      const p = captureSelectionCardShowPlan({ isPresented: true, targetFrame: rect, target: { ...rect } })
      return `${p.entering}:${p.updateFrame}`
    })(), 'false:false')
    check('cst.showMovedFrame', (() => {
      const p = captureSelectionCardShowPlan({ isPresented: true, targetFrame: rect,
        target: { ...rect, x: 30 } })
      return `${p.entering}:${p.updateFrame}`
    })(), 'false:true')
  }

  check('cst.hideNeverShownAnimated',
    captureSelectionCardHidePlan({ isPresented: false, animated: true, reduceMotion: false }), null)
  check('cst.hideNeverShownImmediate', (() => {
    const p = captureSelectionCardHidePlan({ isPresented: false, animated: false, reduceMotion: false })
    return `${p.duration}:${p.hideOnCompletion}:${p.immediate}`
  })(), '0:true:true')
  check('cst.hideAnimated', (() => {
    const p = captureSelectionCardHidePlan({ isPresented: true, animated: true, reduceMotion: false })
    return `${p.duration}:${p.hideOnCompletion}:${p.immediate}`
  })(), '0.14:true:false')
  check('cst.hideAnimatedReduce', (() => {
    const p = captureSelectionCardHidePlan({ isPresented: true, animated: true, reduceMotion: true })
    return `${p.duration}:${p.immediate}`
  })(), '0:true')

  check('cst.animateReduced', (() => {
    const p = captureSelectionCardAnimatePlan({ initialAlpha: 0, alpha: 1, duration: 0.16,
      reduceMotion: true, hideOnCompletion: false })
    return `${p.animate}:${p.duration}`
  })(), 'false:0')
  check('cst.animateSameAlpha', (() => {
    const p = captureSelectionCardAnimatePlan({ initialAlpha: 0, alpha: 0, duration: 0.14,
      reduceMotion: false, hideOnCompletion: true })
    return `${p.animate}:${p.hideOnCompletion}`
  })(), 'false:true')
  check('cst.animateNormal', (() => {
    const p = captureSelectionCardAnimatePlan({ initialAlpha: 0, alpha: 1, duration: 0.16,
      reduceMotion: false, hideOnCompletion: false })
    return `${p.animate}:${p.duration}`
  })(), 'true:0.16')

  check('cst.motionVisible', (() => {
    const p = captureSelectionCardMotion({ appeared: true, retiring: false, reduceMotion: false })
    return `${p.offsetY}:${p.scale}:${p.duration}`
  })(), '0:1:0.2')
  check('cst.motionEntering', (() => {
    const p = captureSelectionCardMotion({ appeared: false, retiring: false, reduceMotion: false })
    return `${p.offsetY}:${p.scale}`
  })(), '6:0.985')
  check('cst.motionRetiringDuration',
    captureSelectionCardMotion({ appeared: true, retiring: true, reduceMotion: false }).duration, 0.16)
  check('cst.motionReduceMotion', (() => {
    const p = captureSelectionCardMotion({ appeared: false, retiring: false, reduceMotion: true })
    return `${p.offsetY}:${p.scale}:${p.duration}`
  })(), '0:1:null')

  {
    const card = new CaptureSelectionCardTransition()
    check('cst.cardStartsHidden', card.isPresented, false)
    card.show('v', { x: 0, y: 0, width: 10, height: 10 })
    check('cst.cardShown', card.isPresented, true)
    check('cst.cardFrame', card.targetFrame.width, 10)
    check('cst.cardGeneration', card.generationValue, 1)
    card.show('v', { x: 0, y: 0, width: 10, height: 10 })
    check('cst.cardSameFrameNoBump', card.generationValue, 1)
    card.show('v', { x: 5, y: 0, width: 10, height: 10 })
    check('cst.cardMovedNoBump', card.generationValue, 1)
    check('cst.cardHidePlanDuration', card.hide(true, false).duration, 0.14)
    check('cst.cardHidden', card.isPresented, false)
    check('cst.cardHideBumps', card.generationValue, 2)
    check('cst.cardHideAgainNull', card.hide(true, false), null)
    card.show('v', { x: 1, y: 1, width: 2, height: 2 })
    card.stop()
    check('cst.cardStopClears', `${card.isPresented}:${card.targetFrame}`, 'false:null')
  }

  // ---------------------------------------------------------------------------
  // CaptureDeviceCatalog.swift（216 行）
  // ---------------------------------------------------------------------------
  check('cdc.runtimeResolution',
    (() => {
      const r = runtimeFormatResolution({ width: 1920, height: 1080, framesPerSecond: 30 })
      return `${r.width}x${r.height}`
    })(), '1920x1080')
  check('cdc.runtimeLabel',
    runtimeFormatLabel({ width: 1920, height: 1080, framesPerSecond: 30 }),
    '1080p · 16:9 · 30.0 FPS')
  check('cdc.runtimeLabelRounded',
    runtimeFormatLabel({ width: 1280, height: 720, framesPerSecond: 29.97 }),
    '720p · 16:9 · 30.0 FPS')
  check('cdc.deviceInfos', (() => {
    const infos = captureDeviceInfos([
      { uniqueID: 'a', localizedName: 'A' },
      { uniqueID: 'b', localizedName: 'B' },
    ])
    return `${infos.length}:${infos[0].id}:${infos[1].name}`
  })(), '2:a:B')
  check('cdc.iosModelID', CAPTURE_DEVICE_IOS_MODEL_ID, 'iOS Device')
  check('cdc.discoveryRoleCount', CAPTURE_DEVICE_DISCOVERY_ROLES.length, 3)
  check('cdc.iosRequiresModel',
    captureDeviceRequiresIOSModelID('iosDevice'), true)
  check('cdc.cameraNoModel', captureDeviceRequiresIOSModelID('camera'), false)
  check('cdc.eligibleCamera',
    captureDeviceIsEligible({ role: 'camera', isConnected: true, modelID: 'FaceTime HD' }), true)
  check('cdc.eligibleDisconnected',
    captureDeviceIsEligible({ role: 'camera', isConnected: false, modelID: 'x' }), false)
  check('cdc.eligibleIOSWrongModel',
    captureDeviceIsEligible({ role: 'iosDevice', isConnected: true, modelID: 'iPad' }), false)
  check('cdc.eligibleIOSRightModel',
    captureDeviceIsEligible({ role: 'iosDevice', isConnected: true, modelID: 'iOS Device' }), true)
  check('cdc.enableIOSOK', captureEnableIOSScreenCaptureDecision(0), true)
  check('cdc.enableIOSFail', captureEnableIOSScreenCaptureDecision(-50), false)

  check('cdc.resolutionsDedupedSorted', (() => {
    const list = captureDeviceResolutionsFromFormats([
      { width: 1280, height: 720, supportedFrameRateRangeCount: 1 },
      { width: 1920, height: 1080, supportedFrameRateRangeCount: 2 },
      { width: 1920, height: 1080, supportedFrameRateRangeCount: 1 },
      { width: 640, height: 480, supportedFrameRateRangeCount: 1 },
    ])
    return list.map((r) => `${r.width}x${r.height}`).join(',')
  })(), '1920x1080,1280x720,640x480')
  check('cdc.resolutionsSkipped', (() => {
    const list = captureDeviceResolutionsFromFormats([
      { width: 0, height: 1080, supportedFrameRateRangeCount: 1 },
      { width: 1920, height: 0, supportedFrameRateRangeCount: 1 },
      { width: 1920, height: 1080, supportedFrameRateRangeCount: 0 },
      { width: 1024, height: 768, supportedFrameRateRangeCount: 1 },
    ])
    return list.map((r) => `${r.width}x${r.height}`).join(',')
  })(), '1024x768')
  check('cdc.resolutionsTieByWidth', (() => {
    const list = captureDeviceResolutionsFromFormats([
      { width: 1440, height: 2560, supportedFrameRateRangeCount: 1 },
      { width: 2560, height: 1440, supportedFrameRateRangeCount: 1 },
    ])
    return list.map((r) => r.width).join(',')
  })(), '2560,1440')

  check('cdc.defaultQueryExact',
    captureDeviceDefaultQueryForRequest({ kind: 'exact', role: 'camera', uniqueID: 'x' }), 'none')
  check('cdc.defaultQueryCamera',
    captureDeviceDefaultQueryForRequest({ kind: 'automatic', role: 'camera' }), 'video')
  check('cdc.defaultQueryMicrophone',
    captureDeviceDefaultQueryForRequest({ kind: 'automatic', role: 'microphone' }), 'audio')
  check('cdc.defaultQueryIOS',
    captureDeviceDefaultQueryForRequest({ kind: 'automatic', role: 'iosDevice' }), 'none')

  check('cdc.resolveAutomaticAppendsDefault', (() => {
    const result = captureResolveLiveDevice({
      request: { kind: 'automatic', role: 'camera' },
      candidates: [{ role: 'camera', uniqueID: 'builtin', localizedName: '内置' }],
      defaultDevice: { uniqueID: 'usb', isConnected: true },
    })
    return `${result.ok}:${result.appendedDefault}:${result.device.uniqueID}`
  })(), 'true:true:usb')
  check('cdc.resolveAutomaticExistingDefault', (() => {
    const result = captureResolveLiveDevice({
      request: { kind: 'automatic', role: 'camera' },
      candidates: [{ role: 'camera', uniqueID: 'usb', localizedName: 'USB' }],
      defaultDevice: { uniqueID: 'usb', isConnected: true },
    })
    return `${result.appendedDefault}:${result.device.uniqueID}`
  })(), 'false:usb')
  check('cdc.resolveExactNeverUsesDefault', (() => {
    const result = captureResolveLiveDevice({
      request: { kind: 'exact', role: 'camera', uniqueID: 'missing' },
      candidates: [{ role: 'camera', uniqueID: 'builtin', localizedName: '内置' }],
      defaultDevice: { uniqueID: 'usb', isConnected: true },
    })
    return `${result.ok}:${result.requestedUniqueID}`
  })(), 'false:missing')
  check('cdc.resolveDisconnectedDefault', (() => {
    const result = captureResolveLiveDevice({
      request: { kind: 'automatic', role: 'camera' },
      candidates: [{ role: 'camera', uniqueID: 'builtin', localizedName: '内置' }],
      defaultDevice: { uniqueID: 'usb', isConnected: false },
    })
    // Swift L148-152：未连接的默认设备不补进候选，但 defaultUniqueID 仍然传下去
    // → 策略在候选里找不到它 → 解析失败（requestedUniqueID 为 null）
    return `${result.ok}:${result.requestedUniqueID}`
  })(), 'false:null')
  check('cdc.resolveAutomaticNoDefault', (() => {
    const result = captureResolveLiveDevice({
      request: { kind: 'automatic', role: 'camera' },
      candidates: [{ role: 'camera', uniqueID: 'builtin', localizedName: '内置' }],
      defaultDevice: null,
    })
    return `${result.ok}:${result.requestedUniqueID}`
  })(), 'false:null')

  check('cdc.schedulerCoalesces', await (async () => {
    let calls = 0
    const scheduler = new CaptureDeviceCatalogScheduler(async () => {
      calls += 1
      return { screenDevices: [], cameras: [], microphones: [] }
    })
    const first = scheduler.snapshot()
    const second = scheduler.snapshot()
    check('cdc.schedulerSamePromise', first === second, true)
    await Promise.all([first, second])
    check('cdc.schedulerCalls', calls, 1)
    check('cdc.schedulerIdle', scheduler.isEnumerating, false)
    return true
  })(), true)

  // ---------------------------------------------------------------------------
  // TimelineAudioGainProcessor.swift（195 行）
  // ---------------------------------------------------------------------------
  check('tag.epsilon', TIMELINE_AUDIO_GAIN_EPSILON, 1e-7)
  check('tag.clampHigh', timelineAudioGainClamped(2), 1)
  check('tag.clampLow', timelineAudioGainClamped(-1), 0)
  check('tag.clampNaN', timelineAudioGainClamped(Number.NaN), 0)
  check('tag.clampKeep', timelineAudioGainClamped(0.35), 0.35)

  check('tag.validSpans', (() => {
    const spans = timelineAudioGainValidSpans([
      { start: 2, end: 3, gain: 0.5 },
      { start: 0, end: 0, gain: 0.5 },
      { start: 1, end: 2, gain: 0.2 },
      { start: Number.NaN, end: 4, gain: 0.1 },
    ])
    return spans.map((s) => s.start).join(',')
  })(), '1,2')

  check('tag.needsProcessor', timelineAudioGainNeedsProcessor(0.5, [
    { start: 0, end: 1, gain: 0.2 },
  ]), true)
  check('tag.noProcessorWhenAllSame', timelineAudioGainNeedsProcessor(0.5, [
    { start: 0, end: 1, gain: 0.5 },
    { start: 1, end: 2, gain: 0.5 },
  ]), false)
  check('tag.noProcessorWhenClampedSame', timelineAudioGainNeedsProcessor(1, [
    { start: 0, end: 1, gain: 2 },
  ]), false)

  check('tag.planNoProcessor', (() => {
    const p = timelineAudioGainParametersPlan({
      defaultGain: 0.8, spans: [{ start: 0, end: 1, gain: 0.8 }], processorAvailable: true,
    })
    return `${p.volume}:${p.usesProcessor}:${p.spans.length}`
  })(), '0.8:false:0')
  check('tag.planWithProcessor', (() => {
    const p = timelineAudioGainParametersPlan({
      defaultGain: 0.8, spans: [{ start: 0, end: 1, gain: 0 }], processorAvailable: true,
    })
    return `${p.volume}:${p.usesProcessor}:${p.spans[0].gain}`
  })(), '1:true:0')
  check('tag.planProcessorUnavailable', (() => {
    const p = timelineAudioGainParametersPlan({
      defaultGain: 0.8, spans: [{ start: 0, end: 1, gain: 0 }], processorAvailable: false,
    })
    return `${p.volume}:${p.usesProcessor}`
  })(), '0:false')
  check('tag.planClampsDefault', timelineAudioGainParametersPlan({
    defaultGain: 5, spans: [], processorAvailable: true,
  }).volume, 1)

  const sortedSpans = [
    { start: 0, end: 1, gain: 0.5 },
    { start: 1, end: 2, gain: 0.2 },
    { start: 2, end: 3, gain: 0.8 },
  ]
  check('tag.firstIndexAtZero', timelineAudioGainFirstSpanIndex(sortedSpans, 0), 0)
  check('tag.firstIndexAtBoundary', timelineAudioGainFirstSpanIndex(sortedSpans, 1), 1)
  check('tag.firstIndexInside', timelineAudioGainFirstSpanIndex(sortedSpans, 1.5), 1)
  check('tag.firstIndexPast', timelineAudioGainFirstSpanIndex(sortedSpans, 3), 3)
  check('tag.firstIndexEmpty', timelineAudioGainFirstSpanIndex([], 0), 0)

  check('tag.nextBoundary', timelineAudioGainNextBoundaryFrame({
    frame: 0, frameCount: 100, boundary: 0.5, start: 0, step: 0.01,
  }), 50)
  check('tag.nextBoundaryAtLeastOne', timelineAudioGainNextBoundaryFrame({
    frame: 10, frameCount: 100, boundary: 0.05, start: 0, step: 0.01,
  }), 11)
  check('tag.nextBoundaryClamped', timelineAudioGainNextBoundaryFrame({
    frame: 99, frameCount: 100, boundary: 100, start: 0, step: 0.01,
  }), 100)

  check('tag.segmentsSplitsAtSpans', (() => {
    const segments = timelineAudioGainSegments({
      spans: sortedSpans, defaultGain: 1, start: 0, sampleRate: 100, frameCount: 300,
    })
    return segments.map((s) => `${s.startFrame}-${s.endFrame}:${s.gain}`).join('|')
  })(), '0-100:0.5|100-200:0.2|200-300:0.8')
  check('tag.segmentsDefaultBeforeFirstSpan', (() => {
    const segments = timelineAudioGainSegments({
      spans: [{ start: 0.5, end: 1, gain: 0 }], defaultGain: 1, start: 0, sampleRate: 100,
      frameCount: 100,
    })
    return segments.map((s) => `${s.startFrame}-${s.endFrame}:${s.gain}`).join('|')
  })(), '0-50:1|50-100:0')
  check('tag.segmentsDefaultAfterLastSpan', (() => {
    const segments = timelineAudioGainSegments({
      spans: [{ start: 0, end: 0.5, gain: 0 }], defaultGain: 1, start: 0, sampleRate: 100,
      frameCount: 100,
    })
    return segments.map((s) => `${s.startFrame}-${s.endFrame}:${s.gain}`).join('|')
  })(), '0-50:0|50-100:1')
  check('tag.segmentsEmpty', timelineAudioGainSegments({
    spans: [], defaultGain: 1, start: 0, sampleRate: 100, frameCount: 0,
  }).length, 0)
  check('tag.segmentsInvalidSampleRate', (() => {
    const segments = timelineAudioGainSegments({
      spans: [], defaultGain: 1, start: 0, sampleRate: 0, frameCount: 10,
    })
    return `${segments.length}:${segments[0].gain}:${segments[0].endFrame}`
  })(), '1:0:10')
  check('tag.segmentsNonFiniteStart', timelineAudioGainSegments({
    spans: [], defaultGain: 1, start: Number.NaN, sampleRate: 100, frameCount: 10,
  })[0].gain, 0)
  check('tag.segmentsCoverage', (() => {
    const segments = timelineAudioGainSegments({
      spans: sortedSpans, defaultGain: 1, start: 0, sampleRate: 50, frameCount: 137,
    })
    const last = segments[segments.length - 1]
    return `${segments[0].startFrame}:${last.endFrame}`
  })(), '0:137')

  check('tag.scaleIdentity',
    timelineAudioGainScaleKind({ gain: 1, isFloat: true, isSignedInteger: false, bytesPerSample: 4 }), 'identity')
  check('tag.scaleZero',
    timelineAudioGainScaleKind({ gain: 0, isFloat: true, isSignedInteger: false, bytesPerSample: 4 }), 'zero')
  check('tag.scaleFloat32',
    timelineAudioGainScaleKind({ gain: 0.5, isFloat: true, isSignedInteger: false, bytesPerSample: 4 }), 'multiplyFloat32')
  check('tag.scaleFloat64',
    timelineAudioGainScaleKind({ gain: 0.5, isFloat: true, isSignedInteger: false, bytesPerSample: 8 }), 'multiplyFloat64')
  check('tag.scaleInt16',
    timelineAudioGainScaleKind({ gain: 0.5, isFloat: false, isSignedInteger: true, bytesPerSample: 2 }), 'multiplyInteger')
  check('tag.scaleInt32',
    timelineAudioGainScaleKind({ gain: 0.5, isFloat: false, isSignedInteger: true, bytesPerSample: 4 }), 'multiplyInteger')
  check('tag.scaleUnknownFormat',
    timelineAudioGainScaleKind({ gain: 0.5, isFloat: false, isSignedInteger: false, bytesPerSample: 3 }), 'zero')

  check('tag.sampleCount', timelineAudioGainSampleCount({
    lowerFrame: 0, upperFrame: 10, channels: 2, byteSize: 80, bytesPerSample: 4,
  }), 20)
  check('tag.sampleCountClamped', timelineAudioGainSampleCount({
    lowerFrame: 0, upperFrame: 100, channels: 2, byteSize: 40, bytesPerSample: 4,
  }), 10)
  check('tag.sampleCountEmpty', timelineAudioGainSampleCount({
    lowerFrame: 5, upperFrame: 5, channels: 2, byteSize: 40, bytesPerSample: 4,
  }), 0)
  check('tag.sampleCountZeroBytes', timelineAudioGainSampleCount({
    lowerFrame: 0, upperFrame: 5, channels: 2, byteSize: 10, bytesPerSample: 0,
  }), 0)
}

await runPreviewAndSelectionBatch()



async function runWindowAndMarkerBatch() {
  // ========== 8 文件 / 1794 行：编辑器窗口桥 / 悬浮参考线 / 连续圆角 /
  //            画布比例 / 设置窗口 / 倾斜板 / 标记列表 / 录制运行安全
  const {
    // ---- EditorWindowLifecycleBridge.swift
    EDITOR_TITLE_BAR_HEIGHT, EDITOR_TRAFFIC_LIGHT_LEADING_INSET,
    EDITOR_TRAFFIC_LIGHT_SPACING, EDITOR_TRAFFIC_LIGHT_BUTTONS,
    editorWindowTitle, editorWindowIsActive, editorTitleBarContainerFrame,
    editorTrafficLightOrigin, editorShouldAlignTrafficLights,
    editorScreenSizeDecision, editorDeferredDispatchShouldRun, EditorWindowObservation,
    // ---- EditorTimelineHoverGuide.swift
    TIMELINE_HOVER_GUIDE_LINE_WIDTH, TIMELINE_HOVER_GUIDE_DASH,
    TIMELINE_HOVER_BADGE_WIDTH, TIMELINE_HOVER_BADGE_HEIGHT,
    TIMELINE_HOVER_BADGE_CORNER_RADIUS, TIMELINE_HOVER_BADGE_BORDER_WIDTH,
    TIMELINE_HOVER_BADGE_SHADOW_OPACITY, TIMELINE_HOVER_BADGE_SHADOW_RADIUS,
    TIMELINE_HOVER_BADGE_SHADOW_OFFSET_Y, TIMELINE_HOVER_BADGE_LABEL_FONT_SIZE,
    TIMELINE_HOVER_GUIDE_STROKE_ALPHA, TIMELINE_HOVER_GUIDE_BORDER_ALPHA,
    TIMELINE_HOVER_GUIDE_TEXT_ALPHA, TIMELINE_HOVER_BADGE_LEADING_GAP,
    TIMELINE_HOVER_BADGE_TRAILING_INSET, timelineHoverTimecodeLabel,
    timelineHoverGuideLayout, timelineHoverBadgeLabelFrame,
    timelineHoverGuideConfigurePlan, timelineHoverBackingScale, TimelineHoverGuideState,
    // ---- ContinuousCornerMask.swift
    CORNER_MASK_CACHE_COUNT_LIMIT, CORNER_MASK_CACHE_COST_LIMIT,
    CORNER_MASK_BITS_PER_COMPONENT, CORNER_MASK_EXTENT_TOLERANCE,
    continuousCornerMaskCacheKey, continuousCornerClampedRadius,
    continuousCornerMaskKind, continuousCornerIsCircle, continuousCornerAtlasCap,
    continuousCornerAtlasPlan, continuousCornerAtlasSlices,
    continuousCornerAtlasTranslation, continuousCornerStretchPlan,
    continuousCornerStretchAccepts, continuousCornerCacheCost,
    continuousCornerMaskTranslation, ContinuousCornerMaskCache,
    // ---- EditorCanvasRatioSelector.swift
    EDITOR_CANVAS_RATIO_PRESETS, EDITOR_CANVAS_CUSTOM_RATIO_MIN,
    EDITOR_CANVAS_CUSTOM_RATIO_MAX, EDITOR_CANVAS_RATIO_PANEL_WIDTH,
    EDITOR_CANVAS_RATIO_PANEL_PADDING, EDITOR_CANVAS_RATIO_GRID_COLUMNS,
    EDITOR_CANVAS_RATIO_GRID_SPACING, EDITOR_CANVAS_RATIO_ITEM_HEIGHT,
    EDITOR_CANVAS_RATIO_THUMB_MAX_EDGE, EDITOR_CANVAS_RATIO_THUMB_BOX,
    EDITOR_CANVAS_RATIO_PANEL_TITLE_SIZE, EDITOR_CANVAS_RATIO_CLOSE_GLYPH_SIZE,
    EDITOR_CANVAS_RATIO_CUSTOM_HINT, editorCanvasIsPortrait, editorCanvasSelectedPreset,
    editorCanvasCustomAspectRatio, editorCanvasRatioNumberText, editorCanvasRatioFields,
    editorCanvasOrientedRatio, editorCanvasPresetAspectValue, editorCanvasPresetThumbSize,
    editorCanvasCustomFieldID, editorCanvasPresetUsesIcon, editorCanvasPresetSymbol,
    editorCanvasShowsOrientationControl, editorCanvasPresetTitleKey,
    editorCanvasRatioValueLabel, editorCanvasStyleIsPortrait,
    // ---- AppSettingsWindowController.swift
    SETTINGS_WINDOW_CONTENT_WIDTH, SETTINGS_WINDOW_MAXIMUM_CONTENT_HEIGHT,
    SETTINGS_WINDOW_INITIAL_CONTENT_HEIGHT, SETTINGS_WINDOW_MINIMUM_CONTENT_HEIGHT,
    SETTINGS_WINDOW_SCREEN_HEIGHT_RESERVE, SETTINGS_WINDOW_MINIMUM_LIMIT,
    SETTINGS_WINDOW_IDENTIFIER, SETTINGS_HEIGHT_SPRING_INTERVAL,
    SETTINGS_HEIGHT_EPSILON, SETTINGS_WINDOW_STYLE, settingsHeightLimit,
    settingsInitialHeight, settingsWindowOrigin, settingsFinishPresentationPlan,
    settingsTargetHeight, settingsHeightAppliesImmediately, windowHeightSpringFrame,
    WindowHeightSpring, settingsReferenceSpring,
    // ---- EditorTiltPad.swift
    TILT_PAD_MAXIMUM_X, TILT_PAD_MAXIMUM_Y, TILT_PAD_WIDTH, TILT_PAD_HEIGHT,
    TILT_PAD_INSET, TILT_PAD_OUTER_CORNER_RADIUS, TILT_PAD_PLATE_CORNER_RADIUS,
    TILT_PAD_PLATE_HORIZONTAL_PADDING, TILT_PAD_PLATE_VERTICAL_PADDING,
    TILT_PAD_PREVIEW_ROTATION_SCALE, TILT_PAD_PREVIEW_PERSPECTIVE,
    TILT_PAD_CROSS_ALPHA, TILT_PAD_ACTIVE_CROSS_ALPHA, TILT_PAD_HANDLE_INNER_IDLE,
    TILT_PAD_HANDLE_INNER_ACTIVE, TILT_PAD_HANDLE_OUTER_IDLE, TILT_PAD_HANDLE_OUTER_ACTIVE,
    TILT_PAD_DEAD_ZONE_DEGREES, TILT_PAD_NEUTRAL_EPSILON, TILT_PAD_READOUT_UNIT,
    TILT_PAD_READOUT_DIGITS, tiltPadClamped, tiltPadIsNeutral, tiltPadHandlePoint,
    tiltPadTiltAt, tiltPadPlateRotation, tiltPadHandleSize, tiltPadIsActive,
    tiltPadAllowsHitTesting, TiltPadDragState,
    // ---- EditorMarkerListControl.swift
    EDITOR_MARKER_ENTRY_HEIGHT, EDITOR_MARKER_ENTRY_HORIZONTAL_PADDING,
    EDITOR_MARKER_ENTRY_CORNER_RADIUS, EDITOR_MARKER_CARD_CORNER_RADIUS,
    EDITOR_MARKER_CARD_BORDER_WIDTH, EDITOR_MARKER_CARD_BORDER_ALPHA,
    EDITOR_MARKER_ROW_HEIGHT, EDITOR_MARKER_ROW_SPACING, EDITOR_MARKER_ROW_STRIDE,
    EDITOR_MARKER_LIST_MINIMUM_HEIGHT, EDITOR_MARKER_LIST_MAXIMUM_HEIGHT,
    EDITOR_MARKER_LIST_CHROME_HEIGHT, EDITOR_MARKER_EMPTY_HINT, EDITOR_MARKER_SUBTITLE,
    EDITOR_MARKER_FOOTER_HINT, EDITOR_MARKER_TRASH_WIDTH, EDITOR_MARKER_TRASH_HEIGHT,
    EDITOR_MARKER_TRASH_ALPHA_IDLE, EDITOR_MARKER_TRASH_ALPHA_HOVERED,
    EDITOR_MARKER_PANEL_MAXIMUM_WIDTH, EDITOR_MARKER_PANEL_SCREEN_INSET,
    EDITOR_MARKER_PANEL_ANCHOR_GAP, EDITOR_MARKER_PANEL_MINIMUM_HEIGHT,
    EDITOR_MARKER_PANEL_IDENTIFIER, EDITOR_MARKER_ESCAPE_KEY_CODE,
    editorMarkerListHeight, editorMarkerTrashAlpha, editorMarkerPanelLevel,
    editorMarkerPanelFrame, EDITOR_MARKER_DISMISS_ORDER, editorMarkerEventDecision,
    EditorMarkerCardPresenter,
    // ---- ScreenRecorderRunSafety.swift
    ScreenRecorderRunSafetyState, CAPTURE_OUTPUT_ERROR_DOMAIN,
    CAPTURE_OUTPUT_TERMINAL_ERROR_CODES, CAPTURE_OUTPUT_TERMINAL_STAGE_DESCRIPTIONS,
    captureOutputTerminalErrorCode, captureOutputTerminalErrorDescription,
    CaptureOutputTerminalState,
    // ---- 依赖
    makeCanvasStyle,
  } = m

  // ---------------------------------------------------------------------------
  // EditorWindowLifecycleBridge.swift（189 行）
  // ---------------------------------------------------------------------------
  check('ewl.titleBarHeight', EDITOR_TITLE_BAR_HEIGHT, 46)
  check('ewl.trafficLeading', EDITOR_TRAFFIC_LIGHT_LEADING_INSET, 16)
  check('ewl.trafficSpacing', EDITOR_TRAFFIC_LIGHT_SPACING, 20)
  check('ewl.trafficButtons', EDITOR_TRAFFIC_LIGHT_BUTTONS.length, 3)

  check('ewl.titleWithProject',
    editorWindowTitle({ projectTitle: '  我的片子  ', appDisplayName: 'DogSC' }),
    '我的片子 — DogSC')
  check('ewl.titleBlank',
    editorWindowTitle({ projectTitle: '   ', appDisplayName: 'DogSC' }), 'DogSC 编辑器')
  check('ewl.titleKeepsInnerSpace',
    editorWindowTitle({ projectTitle: 'a b', appDisplayName: 'DogSC' }), 'a b — DogSC')

  const activeAll = {
    applicationIsActive: true, applicationIsHidden: false,
    windowIsMiniaturized: false, windowIsVisible: true, windowIsOccluded: true,
  }
  check('ewl.active', editorWindowIsActive(activeAll), true)
  check('ewl.activeAppInactive',
    editorWindowIsActive({ ...activeAll, applicationIsActive: false }), false)
  check('ewl.activeAppHidden',
    editorWindowIsActive({ ...activeAll, applicationIsHidden: true }), false)
  check('ewl.activeMiniaturized',
    editorWindowIsActive({ ...activeAll, windowIsMiniaturized: true }), false)
  check('ewl.activeInvisible',
    editorWindowIsActive({ ...activeAll, windowIsVisible: false }), false)
  check('ewl.activeOccluded',
    editorWindowIsActive({ ...activeAll, windowIsOccluded: false }), false)

  check('ewl.trafficLightFirst',
    (() => {
      const o = editorTrafficLightOrigin({ index: 0, barHeight: 46, buttonHeight: 14 })
      return `${o.x},${o.y}`
    })(), '16,16')
  check('ewl.trafficLightThird',
    (() => {
      const o = editorTrafficLightOrigin({ index: 2, barHeight: 46, buttonHeight: 14 })
      return `${o.x},${o.y}`
    })(), '56,16')
  check('ewl.trafficLightRoundsUp',
    editorTrafficLightOrigin({ index: 0, barHeight: 46, buttonHeight: 13 }).y, 17)

  check('ewl.containerFrame',
    (() => {
      const f = editorTitleBarContainerFrame({ windowWidth: 900, windowHeight: 600, barHeight: 46 })
      return `${f.x},${f.y},${f.width},${f.height}`
    })(), '0,554,900,46')
  check('ewl.alignOk',
    editorShouldAlignTrafficLights({ hasWindow: true, isFullScreen: false, hasTitlebarAccessory: true }),
    true)
  check('ewl.alignFullScreen',
    editorShouldAlignTrafficLights({ hasWindow: true, isFullScreen: true, hasTitlebarAccessory: true }),
    false)
  check('ewl.alignNoWindow',
    editorShouldAlignTrafficLights({ hasWindow: false, isFullScreen: false, hasTitlebarAccessory: true }),
    false)

  check('ewl.screenSizeFirst',
    editorScreenSizeDecision({ lastScreenSize: null, screenSize: { width: 100, height: 50 } }).schedule,
    true)
  check('ewl.screenSizeSame',
    editorScreenSizeDecision({
      lastScreenSize: { width: 100, height: 50 }, screenSize: { width: 100, height: 50 },
    }).schedule, false)
  check('ewl.screenSizeChanged',
    editorScreenSizeDecision({
      lastScreenSize: { width: 100, height: 50 }, screenSize: { width: 100, height: 51 },
    }).schedule, true)
  check('ewl.screenSizeNull',
    editorScreenSizeDecision({ lastScreenSize: { width: 100, height: 50 }, screenSize: null }).schedule,
    false)
  check('ewl.deferredSame', editorDeferredDispatchShouldRun(5, 5), true)

  {
    const changes = []
    const sizes = []
    const observation = new EditorWindowObservation({
      onActivityChanged: (active) => changes.push(active),
      onScreenSizeChanged: (size) => sizes.push(`${size.width}x${size.height}`),
    })
    check('ewl.obsFirstActivity', observation.updateActivity(activeAll), true)
    check('ewl.obsSameActivity', observation.updateActivity(activeAll), false)
    await Promise.resolve()
    check('ewl.obsNotifiedOnce', changes.join(','), 'true')
    observation.reset()
    check('ewl.obsResetClears', observation.activityValue, null)
    check('ewl.obsReNotifyAfterReset', observation.updateActivity(activeAll), true)
    check('ewl.obsFirstScreenSize', observation.updateScreenSize({ width: 800, height: 600 }), true)
    check('ewl.obsSameScreenSize', observation.updateScreenSize({ width: 800, height: 600 }), false)
    await Promise.resolve()
    check('ewl.obsScreenNotified', sizes.join(','), '800x600')
  }

  // ---------------------------------------------------------------------------
  // EditorTimelineHoverGuide.swift（204 行）
  // ---------------------------------------------------------------------------
  check('thg.lineWidth', TIMELINE_HOVER_GUIDE_LINE_WIDTH, 1)
  check('thg.dash', TIMELINE_HOVER_GUIDE_DASH.join(','), '3,4')
  check('thg.badgeWidth', TIMELINE_HOVER_BADGE_WIDTH, 62)
  check('thg.badgeHeight', TIMELINE_HOVER_BADGE_HEIGHT, 18)
  check('thg.badgeRadius', TIMELINE_HOVER_BADGE_CORNER_RADIUS, 9)
  check('thg.badgeBorder', TIMELINE_HOVER_BADGE_BORDER_WIDTH, 0.75)
  check('thg.badgeShadowOpacity', TIMELINE_HOVER_BADGE_SHADOW_OPACITY, 0.34)
  check('thg.badgeShadowRadius', TIMELINE_HOVER_BADGE_SHADOW_RADIUS, 4)
  check('thg.badgeShadowOffset', TIMELINE_HOVER_BADGE_SHADOW_OFFSET_Y, 2)
  check('thg.labelFont', TIMELINE_HOVER_BADGE_LABEL_FONT_SIZE, 9)
  check('thg.strokeAlpha', TIMELINE_HOVER_GUIDE_STROKE_ALPHA, 0.34)
  check('thg.borderAlpha', TIMELINE_HOVER_GUIDE_BORDER_ALPHA, 0.18)
  check('thg.textAlpha', TIMELINE_HOVER_GUIDE_TEXT_ALPHA, 0.92)
  check('thg.leadingGap', TIMELINE_HOVER_BADGE_LEADING_GAP, 3)
  check('thg.trailingInset', TIMELINE_HOVER_BADGE_TRAILING_INSET, 65)

  check('thg.timecodeZero', timelineHoverTimecodeLabel(0), '0:00.00')
  check('thg.timecodeMinute', timelineHoverTimecodeLabel(6000), '1:00.00')
  check('thg.timecodeMixed', timelineHoverTimecodeLabel(6150), '1:01.50')
  check('thg.timecodeMax', timelineHoverTimecodeLabel(359999), '59:59.99')
  check('thg.timecodeNegative', timelineHoverTimecodeLabel(-5), '0:00.00')

  const guideBounds = { x: 0, y: 0, width: 1000, height: 200 }
  const guideVisible = { x: 0, y: 0, width: 1000, height: 200 }
  const guideBase = {
    isEnabled: true,
    viewportPoint: { x: 500, y: 50 },
    bounds: guideBounds,
    visible: guideVisible,
    duration: 10,
    canvasHeight: 180,
    badgeY: 2,
  }
  check('thg.layoutCenter', (() => {
    const l = timelineHoverGuideLayout(guideBase)
    return `${l.lineX}:${l.badgeX}:${l.centiseconds}:${l.label}`
  })(), '499.5:469:500:0:05.00')
  check('thg.layoutScrolled', (() => {
    const l = timelineHoverGuideLayout({
      ...guideBase,
      viewportPoint: { x: 100, y: 50 },
      visible: { x: 200, y: 0, width: 400, height: 200 },
    })
    return `${l.centiseconds}:${l.badgeX}`
  })(), '300:269')
  check('thg.layoutClampedLeft', (() => {
    const l = timelineHoverGuideLayout({ ...guideBase, viewportPoint: { x: -600, y: 50 } })
    return `${l.lineX}:${l.badgeX}`
  })(), '-0.5:3')
  check('thg.layoutClampedRight', (() => {
    const l = timelineHoverGuideLayout({ ...guideBase, viewportPoint: { x: 5000, y: 50 } })
    return `${l.lineX}:${l.badgeX}:${l.label}`
  })(), '999.5:935:0:10.00')
  check('thg.layoutNarrowVisible', (() => {
    const l = timelineHoverGuideLayout({
      ...guideBase,
      visible: { x: 0, y: 0, width: 50, height: 200 },
    })
    return l.badgeX
  })(), 3)
  check('thg.layoutDisabled',
    timelineHoverGuideLayout({ ...guideBase, isEnabled: false }).showsGuide, false)
  check('thg.layoutNoPoint',
    timelineHoverGuideLayout({ ...guideBase, viewportPoint: null }).showsGuide, false)
  check('thg.layoutZeroWidth',
    timelineHoverGuideLayout({ ...guideBase, bounds: { x: 0, y: 0, width: 0, height: 200 } }).showsGuide,
    false)
  check('thg.layoutNegativeDuration',
    timelineHoverGuideLayout({ ...guideBase, duration: -5 }).centiseconds, 0)

  check('thg.labelFrame', (() => {
    const f = timelineHoverBadgeLabelFrame(11)
    return `${f.y}:${f.height}:${f.width}`
  })(), '3:11:62')
  check('thg.labelFrameCeils', timelineHoverBadgeLabelFrame(10.2).height, 11)
  check('thg.backingScaleFallback', timelineHoverBackingScale(null), 2)
  check('thg.backingScaleGiven', timelineHoverBackingScale(1), 1)

  check('thg.configureNone', (() => {
    const p = timelineHoverGuideConfigurePlan({
      locationChanged: false, canvasHeightChanged: false, scrollViewChanged: false,
    })
    return `${p.rebindsLocation}:${p.rebuildsPath}:${p.rebindsScrollView}`
  })(), 'false:false:false')
  check('thg.configureAll', (() => {
    const p = timelineHoverGuideConfigurePlan({
      locationChanged: true, canvasHeightChanged: true, scrollViewChanged: true,
    })
    return `${p.rebindsLocation}:${p.rebuildsPath}:${p.rebindsScrollView}`
  })(), 'true:true:true')

  {
    const state = new TimelineHoverGuideState()
    check('thg.stateInitial', state.label, '0:00.00')
    check('thg.stateFirstUpdate', state.updateCentiseconds(500), true)
    check('thg.stateLabel', state.label, '0:05.00')
    check('thg.stateSameUpdate', state.updateCentiseconds(500), false)
    check('thg.stateChanged', state.updateCentiseconds(600), true)
    check('thg.stateCentiseconds', state.centisecondsValue, 600)
  }

  // ---------------------------------------------------------------------------
  // ContinuousCornerMask.swift（218 行）
  // ---------------------------------------------------------------------------
  check('cc.cacheCountLimit', CORNER_MASK_CACHE_COUNT_LIMIT, 48)
  check('cc.cacheCostLimit', CORNER_MASK_CACHE_COST_LIMIT, 67108864)
  check('cc.bitsPerComponent', CORNER_MASK_BITS_PER_COMPONENT, 8)
  check('cc.extentTolerance', CORNER_MASK_EXTENT_TOLERANCE, 0.001)

  check('cc.cacheKey',
    continuousCornerMaskCacheKey({ width: 100.5, height: 50.25, clampedRadius: 12 }),
    '100.5x50.25@12')
  check('cc.clampRadius', continuousCornerClampedRadius(100, 200, 100), 50)
  check('cc.clampRadiusSmall', continuousCornerClampedRadius(4, 200, 100), 4)

  check('cc.kindTransparent',
    continuousCornerMaskKind({ width: 0, height: 10, radius: 4 }), 'transparent')
  check('cc.kindTransparentHeight',
    continuousCornerMaskKind({ width: 10, height: 0, radius: 4 }), 'transparent')
  check('cc.kindOpaque', continuousCornerMaskKind({ width: 10, height: 10, radius: 0 }), 'opaque')
  check('cc.kindRounded', continuousCornerMaskKind({ width: 10, height: 10, radius: 2 }), 'rounded')

  check('cc.isCircle',
    continuousCornerIsCircle({ width: 100, height: 100, clampedRadius: 50 }), true)
  check('cc.isCircleCapsule',
    continuousCornerIsCircle({ width: 400, height: 100, clampedRadius: 50 }), false)
  check('cc.isCircleNotFull',
    continuousCornerIsCircle({ width: 100, height: 100, clampedRadius: 49 }), false)
  check('cc.isCircleNearSquare',
    continuousCornerIsCircle({ width: 100, height: 100.4, clampedRadius: 50 }), true)

  check('cc.atlasCap', continuousCornerAtlasCap(12), 26)
  check('cc.atlasPlanLarge', (() => {
    const p = continuousCornerAtlasPlan({ width: 1000, height: 600, clampedRadius: 12, isCircle: false })
    return `${p.usesAtlas}:${p.drawingWidth}x${p.drawingHeight}:${p.usesFullPath}`
  })(), 'true:54x54:false')
  check('cc.atlasPlanSmall', (() => {
    const p = continuousCornerAtlasPlan({ width: 50, height: 50, clampedRadius: 12, isCircle: false })
    return `${p.usesAtlas}:${p.drawingWidth}x${p.drawingHeight}`
  })(), 'false:50x50')
  check('cc.atlasPlanStrictBoundary', (() => {
    // cap*2+2 = 54；54 > 54 为假 → 走整路径（严格大于）
    const p = continuousCornerAtlasPlan({ width: 54, height: 54, clampedRadius: 12, isCircle: false })
    return p.usesAtlas
  })(), false)
  check('cc.atlasPlanCircle', (() => {
    const p = continuousCornerAtlasPlan({ width: 100.4, height: 100.4, clampedRadius: 50, isCircle: true })
    return `${p.usesAtlas}:${p.drawingWidth}:${p.usesFullPath}`
  })(), 'false:101:true')

  check('cc.slices', (() => {
    const slices = continuousCornerAtlasSlices(10)
    return slices.map((s) => `${s.origin}+${s.length}`).join('|')
  })(), '0+10|10+2|12+10')
  check('cc.translationLast', continuousCornerAtlasTranslation({
    index: 2, drawingSize: 54, targetSize: 1000,
  }), -946)
  check('cc.translationFirst', continuousCornerAtlasTranslation({
    index: 0, drawingSize: 54, targetSize: 1000,
  }), 0)

  check('cc.stretchPlan', (() => {
    const p = continuousCornerStretchPlan({ cap: 26, width: 1000, height: 600, drawingWidth: 54, drawingHeight: 54 })
    return `${p.breakpoint0.x},${p.breakpoint0.y}|${p.breakpoint1.x},${p.breakpoint1.y}|${p.growAmount.x},${p.growAmount.y}`
  })(), '26,26|28,28|946,546')

  const acceptsBase = {
    hasOutput: true, isFinite: true, isNull: false,
    extentWidth: 1000, extentHeight: 600, targetWidth: 1000, targetHeight: 600,
  }
  check('cc.accepts', continuousCornerStretchAccepts(acceptsBase), true)
  check('cc.acceptsOffByTolerance',
    continuousCornerStretchAccepts({ ...acceptsBase, extentWidth: 1000.002 }), false)
  check('cc.acceptsWithinTolerance',
    continuousCornerStretchAccepts({ ...acceptsBase, extentWidth: 1000.0005 }), true)
  check('cc.acceptsNull',
    continuousCornerStretchAccepts({ ...acceptsBase, isNull: true }), false)
  check('cc.acceptsInfinite',
    continuousCornerStretchAccepts({ ...acceptsBase, isFinite: false }), false)
  check('cc.acceptsNoOutput',
    continuousCornerStretchAccepts({ ...acceptsBase, hasOutput: false }), false)

  check('cc.cacheCostFloor', continuousCornerCacheCost(0), 1)
  check('cc.cacheCostKeep', continuousCornerCacheCost(500), 500)
  check('cc.maskTranslation', (() => {
    const t = continuousCornerMaskTranslation({ minX: 10, minY: 20 })
    return `${t.x},${t.y}`
  })(), '10,20')

  {
    const cache = new ContinuousCornerMaskCache()
    cache.set('a', 100)
    check('cc.cacheAfterSet', `${cache.count}:${cache.cost}`, '1:100')
    cache.set('a', 50)
    check('cc.cacheReplacesCost', `${cache.count}:${cache.cost}`, '1:50')
    cache.removeAll()
    check('cc.cacheCleared', `${cache.count}:${cache.cost}`, '0:0')
    for (let index = 0; index < CORNER_MASK_CACHE_COUNT_LIMIT + 1; index += 1) {
      cache.set(`k${index}`, 1)
    }
    check('cc.cacheEvictsByCount', cache.count, CORNER_MASK_CACHE_COUNT_LIMIT)
    check('cc.cacheEvictedOldest', cache.has('k0'), false)
    const oversize = new ContinuousCornerMaskCache()
    oversize.set('huge', CORNER_MASK_CACHE_COST_LIMIT + 1)
    check('cc.cacheEvictsByCost', `${oversize.count}:${oversize.cost}`, '0:0')
  }

  // ---------------------------------------------------------------------------
  // EditorCanvasRatioSelector.swift（225 行）
  // ---------------------------------------------------------------------------
  check('crs.presets', EDITOR_CANVAS_RATIO_PRESETS.join(','), '适应,16:9,4:3,2.39:1,1:1,自定义')
  check('crs.customRatioMin', EDITOR_CANVAS_CUSTOM_RATIO_MIN, 0.1)
  check('crs.customRatioMax', EDITOR_CANVAS_CUSTOM_RATIO_MAX, 10)
  check('crs.panelWidth', EDITOR_CANVAS_RATIO_PANEL_WIDTH, 320)
  check('crs.panelPadding', EDITOR_CANVAS_RATIO_PANEL_PADDING, 16)
  check('crs.gridColumns', EDITOR_CANVAS_RATIO_GRID_COLUMNS, 3)
  check('crs.gridSpacing', EDITOR_CANVAS_RATIO_GRID_SPACING, 8)
  check('crs.itemHeight', EDITOR_CANVAS_RATIO_ITEM_HEIGHT, 68)
  check('crs.thumbMaxEdge', EDITOR_CANVAS_RATIO_THUMB_MAX_EDGE, 24)
  check('crs.thumbBox', EDITOR_CANVAS_RATIO_THUMB_BOX, 32)
  check('crs.titleSize', EDITOR_CANVAS_RATIO_PANEL_TITLE_SIZE, 14)
  check('crs.closeGlyph', EDITOR_CANVAS_RATIO_CLOSE_GLYPH_SIZE, 14)
  check('crs.customHint', EDITOR_CANVAS_RATIO_CUSTOM_HINT,
    '输入宽高比例，例如 3:2（支持 1:10 至 10:1）')

  check('crs.isPortrait', editorCanvasIsPortrait(0.5), true)
  check('crs.isPortraitSquare', editorCanvasIsPortrait(1), false)
  check('crs.isPortraitNull', editorCanvasIsPortrait(null), false)
  check('crs.selectedPresetPortrait',
    editorCanvasSelectedPreset({ aspectRatio: '9:16', editingCustom: false }), '16:9')
  check('crs.selectedPresetStandardPortrait',
    editorCanvasSelectedPreset({ aspectRatio: '3:4', editingCustom: false }), '4:3')
  check('crs.selectedPresetCinemaPortrait',
    editorCanvasSelectedPreset({ aspectRatio: '1:2.39', editingCustom: false }), '2.39:1')
  check('crs.selectedPresetSquare',
    editorCanvasSelectedPreset({ aspectRatio: '1:1', editingCustom: false }), '1:1')
  check('crs.selectedPresetEditing',
    editorCanvasSelectedPreset({ aspectRatio: '16:9', editingCustom: true }), '自定义')

  check('crs.customValid', (() => {
    const r = editorCanvasCustomAspectRatio('16', '9')
    return `${r.width}:${r.height}`
  })(), '16:9')
  check('crs.customBoundaryLow', editorCanvasCustomAspectRatio('1', '10') != null, true)
  check('crs.customBoundaryHigh', editorCanvasCustomAspectRatio('10', '1') != null, true)
  check('crs.customOutOfRange', editorCanvasCustomAspectRatio('100', '1'), null)
  check('crs.customZero', editorCanvasCustomAspectRatio('0', '9'), null)
  check('crs.customNegative', editorCanvasCustomAspectRatio('-1', '9'), null)
  check('crs.customNaN', editorCanvasCustomAspectRatio('abc', '9'), null)

  check('crs.numberInteger', editorCanvasRatioNumberText(16), '16')
  check('crs.numberFraction', editorCanvasRatioNumberText(3.5), '3.5')
  check('crs.numberTruncated', editorCanvasRatioNumberText(0.3333), '0.333')
  check('crs.numberZero', editorCanvasRatioNumberText(0), '0')
  check('crs.numberTen', editorCanvasRatioNumberText(10), '10')
  check('crs.numberNaN', editorCanvasRatioNumberText(Number.NaN), '0')

  check('crs.fields', (() => {
    const f = editorCanvasRatioFields({
      aspectRatio: '自定义', customAspectRatio: { width: 16, height: 9 },
    })
    return `${f.editingCustom}:${f.widthText}:${f.heightText}`
  })(), 'true:16:9')
  check('crs.fieldsNotCustom', editorCanvasRatioFields({
    aspectRatio: '16:9', customAspectRatio: { width: 4, height: 3 },
  }).editingCustom, false)

  check('crs.oriented', editorCanvasOrientedRatio('16:9', true), '9:16')
  check('crs.orientedKeep', editorCanvasOrientedRatio('16:9', false), '16:9')
  check('crs.orientedSquare', editorCanvasOrientedRatio('1:1', true), '1:1')
  check('crs.orientedCinema', editorCanvasOrientedRatio('2.39:1', true), '1:2.39')
  check('crs.orientedCustom', editorCanvasOrientedRatio('自定义', true), '自定义')

  check('crs.aspectValue', editorCanvasPresetAspectValue('16:9'), 16 / 9)
  check('crs.aspectValueFallback', editorCanvasPresetAspectValue('1:1'), 1)
  check('crs.thumbWideWidth', editorCanvasPresetThumbSize('16:9').width, 32, 1e-9)
  check('crs.thumbWideHeight', editorCanvasPresetThumbSize('16:9').height, 18, 1e-9)
  check('crs.thumbSquare', (() => {
    const s = editorCanvasPresetThumbSize('1:1')
    return `${s.width}x${s.height}`
  })(), '24x24')
  check('crs.thumbCinemaWidth', editorCanvasPresetThumbSize('2.39:1').width, 32, 1e-6)
  check('crs.thumbCinemaHeight',
    editorCanvasPresetThumbSize('2.39:1').height / editorCanvasPresetThumbSize('2.39:1').width,
    1 / 2.39, 1e-9)

  check('crs.customFieldWidth', editorCanvasCustomFieldID('width'), 'editor.canvas.custom.width')
  check('crs.customFieldHeight', editorCanvasCustomFieldID('height'), 'editor.canvas.custom.height')
  check('crs.usesIconCustom', editorCanvasPresetUsesIcon('自定义'), true)
  check('crs.usesIconAdaptive', editorCanvasPresetUsesIcon('适应'), true)
  check('crs.usesIconLandscape', editorCanvasPresetUsesIcon('16:9'), false)
  check('crs.symbolCustom', editorCanvasPresetSymbol('自定义'), 'slider.horizontal.3')
  check('crs.symbolAdaptive', editorCanvasPresetSymbol('适应'), 'arrow.up.left.and.arrow.down.right')
  check('crs.symbolNone', editorCanvasPresetSymbol('16:9'), null)

  check('crs.orientationShown',
    editorCanvasShowsOrientationControl({ editingCustom: false, selectedPreset: '16:9' }), true)
  check('crs.orientationHiddenSquare',
    editorCanvasShowsOrientationControl({ editingCustom: false, selectedPreset: '1:1' }), false)
  check('crs.orientationHiddenAdaptive',
    editorCanvasShowsOrientationControl({ editingCustom: false, selectedPreset: '适应' }), false)
  check('crs.orientationHiddenEditing',
    editorCanvasShowsOrientationControl({ editingCustom: true, selectedPreset: '16:9' }), false)

  check('crs.titleKeyCinema', editorCanvasPresetTitleKey('2.39:1'), '电影')
  check('crs.titleKeyOther', editorCanvasPresetTitleKey('16:9'), '16:9')
  check('crs.valueLabel', editorCanvasRatioValueLabel('自定义'), '自定义')
  check('crs.styleIsPortrait', editorCanvasStyleIsPortrait(
    makeCanvasStyle({ aspectRatio: '9:16' })), true)
  check('crs.styleIsPortraitLandscape', editorCanvasStyleIsPortrait(
    makeCanvasStyle({ aspectRatio: '16:9' })), false)

  // ---------------------------------------------------------------------------
  // AppSettingsWindowController.swift（237 行）
  // ---------------------------------------------------------------------------
  check('swc.width', SETTINGS_WINDOW_CONTENT_WIDTH, 560)
  check('swc.heightMax', SETTINGS_WINDOW_MAXIMUM_CONTENT_HEIGHT, 640)
  check('swc.heightInitial', SETTINGS_WINDOW_INITIAL_CONTENT_HEIGHT, 540)
  check('swc.heightMin', SETTINGS_WINDOW_MINIMUM_CONTENT_HEIGHT, 240)
  check('swc.screenReserve', SETTINGS_WINDOW_SCREEN_HEIGHT_RESERVE, 100)
  check('swc.minimumLimit', SETTINGS_WINDOW_MINIMUM_LIMIT, 420)
  check('swc.identifier', SETTINGS_WINDOW_IDENTIFIER, 'cn.laogou.dogsc.settings-window')
  check('swc.springInterval', SETTINGS_HEIGHT_SPRING_INTERVAL, 1 / 120)
  check('swc.epsilon', SETTINGS_HEIGHT_EPSILON, 0.5)
  check('swc.styleAlwaysOnTop', SETTINGS_WINDOW_STYLE.alwaysOnTop, false)
  check('swc.styleHidesOnDeactivate', SETTINGS_WINDOW_STYLE.hidesOnDeactivate, true)
  check('swc.styleRestorable', SETTINGS_WINDOW_STYLE.restorable, false)

  check('swc.limitTallScreen', settingsHeightLimit(900), 640)
  check('swc.limitSmallScreen', settingsHeightLimit(300), 420)
  check('swc.limitHugeScreen', settingsHeightLimit(1500), 640)
  check('swc.limitBoundary', settingsHeightLimit(1120), 640)
  check('swc.initialWithMemory',
    settingsInitialHeight({ lastPreferredHeight: 600, limit: 500 }), 500)
  check('swc.initialDefault', settingsInitialHeight({ lastPreferredHeight: null, limit: 640 }), 540)

  check('swc.origin', (() => {
    const o = settingsWindowOrigin({
      visibleBounds: { x: 0, y: 0, width: 1000, height: 800 },
      windowWidth: 560, windowHeight: 566, typicalFrameHeight: 566,
    })
    return `${o.x},${o.y}`
  })(), '220,117')

  check('swc.finishOk', (() => {
    const p = settingsFinishPresentationPlan({
      isLatestRequest: true, applicationIsActive: true, hasWindow: true, clearsInitialFocus: false,
    })
    return `${p.shouldPresent}:${p.shouldClearFirstResponder}`
  })(), 'true:false')
  check('swc.finishClearsFocus', settingsFinishPresentationPlan({
    isLatestRequest: true, applicationIsActive: true, hasWindow: true, clearsInitialFocus: true,
  }).shouldClearFirstResponder, true)
  check('swc.finishStaleRequest', settingsFinishPresentationPlan({
    isLatestRequest: false, applicationIsActive: true, hasWindow: true, clearsInitialFocus: false,
  }).shouldPresent, false)
  check('swc.finishInactive', settingsFinishPresentationPlan({
    isLatestRequest: true, applicationIsActive: false, hasWindow: true, clearsInitialFocus: false,
  }).shouldPresent, false)

  check('swc.targetClamp', settingsTargetHeight(100), 240)
  check('swc.targetMax', settingsTargetHeight(900), 640)
  check('swc.targetRounds', settingsTargetHeight(540.6), 541)
  check('swc.targetKeep', settingsTargetHeight(300), 300)

  check('swc.appliesImmediatelyInvisible',
    settingsHeightAppliesImmediately({ windowIsVisible: false, reduceMotion: false }), true)
  check('swc.appliesImmediatelyReduceMotion',
    settingsHeightAppliesImmediately({ windowIsVisible: true, reduceMotion: true }), true)
  check('swc.appliesAnimated',
    settingsHeightAppliesImmediately({ windowIsVisible: true, reduceMotion: false }), false)

  check('swc.springFrame', (() => {
    const f = windowHeightSpringFrame({
      currentFrame: { x: 10, y: 100, width: 560, height: 566 },
      width: 560, contentHeight: 600, frameHeightForContent: 600,
    })
    return `${f.x},${f.y},${f.width},${f.height}`
  })(), '10,66,560,600')

  {
    const spring = settingsReferenceSpring()
    const heights = []
    const animator = new WindowHeightSpring({
      spring, from: 500, to: 600, now: 0,
      setHeight: (height) => heights.push(height),
    })
    check('swc.springSettlingRounded', Math.round(spring.settlingDuration * 1000), 308)
    animator.start()
    check('swc.springRunning', animator.isRunning, true)
    check('swc.springNoRetargetSame', animator.retarget(600, 0.05), false)
    check('swc.springRetarget', animator.retarget(700, 0.05), true)
    check('swc.springRetargetTo', animator.currentTo, 700)
    check('swc.springTickEarly', animator.tick(0.06), true)
    check('swc.springTickSettles', animator.tick(2), false)
    check('swc.springFinalHeight', heights[heights.length - 1], 700)
    check('swc.springStopped', animator.isRunning, false)
  }

  {
    const animator = new WindowHeightSpring({
      spring: settingsReferenceSpring(), from: 500, to: 600, now: 0, setHeight: () => {},
    })
    animator.start()
    animator.detachWindow()
    check('swc.springDetachedStops', animator.tick(0.01), false)
    check('swc.springDetachedNotRunning', animator.isRunning, false)
  }

  // ---------------------------------------------------------------------------
  // EditorTiltPad.swift（238 行）
  // ---------------------------------------------------------------------------
  check('tp.maxX', TILT_PAD_MAXIMUM_X, 28)
  check('tp.maxY', TILT_PAD_MAXIMUM_Y, 32)
  check('tp.width', TILT_PAD_WIDTH, 184)
  check('tp.height', TILT_PAD_HEIGHT, 126)
  check('tp.inset', TILT_PAD_INSET, 12)
  check('tp.outerRadius', TILT_PAD_OUTER_CORNER_RADIUS, 12)
  check('tp.plateRadius', TILT_PAD_PLATE_CORNER_RADIUS, 9)
  check('tp.platePaddingX', TILT_PAD_PLATE_HORIZONTAL_PADDING, 24)
  check('tp.platePaddingY', TILT_PAD_PLATE_VERTICAL_PADDING, 18)
  check('tp.previewScale', TILT_PAD_PREVIEW_ROTATION_SCALE, 0.55)
  check('tp.previewPerspective', TILT_PAD_PREVIEW_PERSPECTIVE, 0.72)
  check('tp.crossAlpha', TILT_PAD_CROSS_ALPHA, 0.13)
  check('tp.activeCrossAlpha', TILT_PAD_ACTIVE_CROSS_ALPHA, 0.27)
  check('tp.handleInnerIdle', TILT_PAD_HANDLE_INNER_IDLE, 14)
  check('tp.handleInnerActive', TILT_PAD_HANDLE_INNER_ACTIVE, 16)
  check('tp.handleOuterIdle', TILT_PAD_HANDLE_OUTER_IDLE, 24)
  check('tp.handleOuterActive', TILT_PAD_HANDLE_OUTER_ACTIVE, 28)
  check('tp.deadZone', TILT_PAD_DEAD_ZONE_DEGREES, 1.4)
  check('tp.neutralEpsilon', TILT_PAD_NEUTRAL_EPSILON, 0.0005)
  check('tp.readoutUnit', TILT_PAD_READOUT_UNIT, '°')
  check('tp.readoutDigits', TILT_PAD_READOUT_DIGITS, 1)

  check('tp.clampInside', tiltPadClamped(5, -28, 28), 5)
  check('tp.clampHigh', tiltPadClamped(100, -28, 28), 28)
  check('tp.clampNaN', tiltPadClamped(Number.NaN, -28, 28), 0)
  check('tp.neutral', tiltPadIsNeutral(0.0001, -0.0002), true)
  check('tp.notNeutral', tiltPadIsNeutral(0.001, 0), false)

  const padSize = { width: TILT_PAD_WIDTH, height: TILT_PAD_HEIGHT }
  check('tp.handleCenter', (() => {
    const p = tiltPadHandlePoint({ rotationX: 0, rotationY: 0, size: padSize, inset: TILT_PAD_INSET })
    return `${p.x},${p.y}`
  })(), '92,63')
  check('tp.handleTopRight', (() => {
    const p = tiltPadHandlePoint({
      rotationX: TILT_PAD_MAXIMUM_X, rotationY: TILT_PAD_MAXIMUM_Y,
      size: padSize, inset: TILT_PAD_INSET,
    })
    return `${p.x},${p.y}`
  })(), '172,12')
  check('tp.handleBottomLeft', (() => {
    const p = tiltPadHandlePoint({
      rotationX: -TILT_PAD_MAXIMUM_X, rotationY: -TILT_PAD_MAXIMUM_Y,
      size: padSize, inset: TILT_PAD_INSET,
    })
    return `${p.x},${p.y}`
  })(), '12,114')
  check('tp.handleClampsBeyondMax', (() => {
    const p = tiltPadHandlePoint({
      rotationX: 999, rotationY: 999, size: padSize, inset: TILT_PAD_INSET,
    })
    return `${p.x},${p.y}`
  })(), '172,12')

  check('tp.tiltCenter', (() => {
    const t = tiltPadTiltAt({
      location: { x: 92, y: 63 }, size: padSize, inset: TILT_PAD_INSET,
    })
    return `${t.x},${t.y}`
  })(), '0,0')
  check('tp.tiltTop', (() => {
    const t = tiltPadTiltAt({
      location: { x: 92, y: TILT_PAD_INSET }, size: padSize, inset: TILT_PAD_INSET,
    })
    return `${t.x},${t.y}`
  })(), '28,0')
  check('tp.tiltLeft', (() => {
    const t = tiltPadTiltAt({
      location: { x: TILT_PAD_INSET, y: 63 }, size: padSize, inset: TILT_PAD_INSET,
    })
    return `${t.x},${t.y}`
  })(), '0,-32')
  check('tp.tiltDeadZone', (() => {
    // vertical 0.48 → x = (0.5 − 0.48) × 56 = 1.12，落在 1.4 死区内 → 归零
    const t = tiltPadTiltAt({
      location: { x: 92, y: 12 + 0.48 * 102 }, size: padSize, inset: TILT_PAD_INSET,
    })
    return t.x
  })(), 0)
  check('tp.tiltOutsideClamps', (() => {
    const t = tiltPadTiltAt({
      location: { x: -999, y: -999 }, size: padSize, inset: TILT_PAD_INSET,
    })
    return `${t.x},${t.y}`
  })(), '28,-32')

  const plateNormal = tiltPadPlateRotation({ rotationX: 28, rotationY: 32 })
  check('tp.plateRotationX', plateNormal.x, 15.4, 1e-9)
  check('tp.plateRotationY', plateNormal.y, 17.6, 1e-9)
  const plateClamped = tiltPadPlateRotation({ rotationX: 56, rotationY: 64 })
  check('tp.plateRotationClampsX', plateClamped.x, 15.4, 1e-9)
  check('tp.plateRotationClampsY', plateClamped.y, 17.6, 1e-9)

  check('tp.handleSizeIdle', (() => {
    const s = tiltPadHandleSize(false)
    return `${s.inner},${s.outer}`
  })(), '14,24')
  check('tp.handleSizeActive', (() => {
    const s = tiltPadHandleSize(true)
    return `${s.inner},${s.outer}`
  })(), '16,28')
  check('tp.isActive', tiltPadIsActive({ isDragging: false, isAngleEditing: true }), true)
  check('tp.allowsHitTesting', tiltPadAllowsHitTesting(true), false)
  check('tp.allowsHitTestingIdle', tiltPadAllowsHitTesting(false), true)

  {
    const changes = []
    let ended = 0
    const drag = new TiltPadDragState({
      rotationX: 5, rotationY: 5,
      onChanged: (x, y) => changes.push(`${x},${y}`),
      onEnded: () => { ended += 1 },
    })
    const tilt = drag.dragChanged({ x: 92, y: TILT_PAD_INSET }, {
      size: padSize, inset: TILT_PAD_INSET,
    })
    check('tp.dragEmitsChange', changes.join('|'), '28,0')
    check('tp.dragNotifiesX', tilt.x, 28)
    check('tp.dragActive', drag.isDragging, true)
    drag.dragEnded()
    check('tp.dragEnded', `${drag.isDragging}:${ended}`, 'false:1')
    drag.resetToNeutral()
    check('tp.resetEmits', changes.join('|'), '28,0|0,0')
    check('tp.resetRotation', `${drag.rotation.x},${drag.rotation.y}`, '0,0')
    check('tp.resetEnded', ended, 2)
  }

  // ---------------------------------------------------------------------------
  // EditorMarkerListControl.swift（239 行）
  // ---------------------------------------------------------------------------
  check('mlc.entryHeight', EDITOR_MARKER_ENTRY_HEIGHT, 30)
  check('mlc.entryPadding', EDITOR_MARKER_ENTRY_HORIZONTAL_PADDING, 8)
  check('mlc.entryRadius', EDITOR_MARKER_ENTRY_CORNER_RADIUS, 8)
  check('mlc.cardRadius', EDITOR_MARKER_CARD_CORNER_RADIUS, 16)
  check('mlc.cardBorder', EDITOR_MARKER_CARD_BORDER_WIDTH, 1)
  check('mlc.cardBorderAlpha', EDITOR_MARKER_CARD_BORDER_ALPHA, 0.09)
  check('mlc.rowHeight', EDITOR_MARKER_ROW_HEIGHT, 41)
  check('mlc.rowSpacing', EDITOR_MARKER_ROW_SPACING, 3)
  check('mlc.rowStride', EDITOR_MARKER_ROW_STRIDE, 44)
  check('mlc.listMin', EDITOR_MARKER_LIST_MINIMUM_HEIGHT, 44)
  check('mlc.listMax', EDITOR_MARKER_LIST_MAXIMUM_HEIGHT, 261)
  check('mlc.listChrome', EDITOR_MARKER_LIST_CHROME_HEIGHT, 120)
  check('mlc.emptyHint', EDITOR_MARKER_EMPTY_HINT, '标记所在素材已被剪掉，恢复剪辑后可重新定位')
  check('mlc.subtitle', EDITOR_MARKER_SUBTITLE, '快速找回重点与重录位置')
  check('mlc.footerHint', EDITOR_MARKER_FOOTER_HINT, '点击定位 · 点删除图标移除')
  check('mlc.trashSize', `${EDITOR_MARKER_TRASH_WIDTH}x${EDITOR_MARKER_TRASH_HEIGHT}`, '24x30')
  check('mlc.trashAlphaIdle', EDITOR_MARKER_TRASH_ALPHA_IDLE, 0.28)
  check('mlc.trashAlphaHovered', EDITOR_MARKER_TRASH_ALPHA_HOVERED, 0.55)
  check('mlc.panelWidth', EDITOR_MARKER_PANEL_MAXIMUM_WIDTH, 304)
  check('mlc.panelInset', EDITOR_MARKER_PANEL_SCREEN_INSET, 12)
  check('mlc.panelGap', EDITOR_MARKER_PANEL_ANCHOR_GAP, 8)
  check('mlc.panelMinHeight', EDITOR_MARKER_PANEL_MINIMUM_HEIGHT, 100)
  check('mlc.panelIdentifier', EDITOR_MARKER_PANEL_IDENTIFIER, 'editor.recording-markers')
  check('mlc.escapeKeyCode', EDITOR_MARKER_ESCAPE_KEY_CODE, 53)

  check('mlc.listHeightThree', editorMarkerListHeight(3, 500), 129)
  check('mlc.listHeightOne', editorMarkerListHeight(1, 500), 41)
  check('mlc.listHeightMany', editorMarkerListHeight(20, 500), 261)
  check('mlc.listHeightTight', editorMarkerListHeight(2, 200), 80)
  check('mlc.listHeightVeryTight', editorMarkerListHeight(2, 100), 44)
  // 空列表时上游公式会得到 −3；这个分支不会被渲染（只在非空时进列表），
  // 这里锁定行为，避免有人把它「修」成 0 而让 max(44, …) 的下限失去意义。
  check('mlc.listHeightEmpty', editorMarkerListHeight(0, 500), -3)

  check('mlc.trashAlphaHover', editorMarkerTrashAlpha(true), 0.55)
  check('mlc.trashAlphaIdleValue', editorMarkerTrashAlpha(false), 0.28)
  check('mlc.panelLevel', editorMarkerPanelLevel(3), 4)

  const markerVisible = { x: 0, y: 0, width: 1000, height: 800 }
  check('mlc.panelFlippedAbove', (() => {
    const f = editorMarkerPanelFrame({
      visibleFrame: markerVisible,
      anchorRect: { x: 100, y: 200, width: 100, height: 30 },
      contentHeight: 300,
    })
    return `${f.x},${f.y},${f.width},${f.height},${f.placedAbove}`
  })(), '100,238,304,300,true')
  check('mlc.panelBelow', (() => {
    const f = editorMarkerPanelFrame({
      visibleFrame: markerVisible,
      anchorRect: { x: 100, y: 600, width: 100, height: 30 },
      contentHeight: 300,
    })
    return `${f.y},${f.placedAbove}`
  })(), '292,false')
  check('mlc.panelClampsRight', (() => {
    const f = editorMarkerPanelFrame({
      visibleFrame: markerVisible,
      anchorRect: { x: 900, y: 600, width: 100, height: 30 },
      contentHeight: 300,
    })
    return f.x
  })(), 684)
  check('mlc.panelMinHeightApplied', (() => {
    const f = editorMarkerPanelFrame({
      visibleFrame: markerVisible,
      anchorRect: { x: 100, y: 600, width: 100, height: 30 },
      contentHeight: 40,
    })
    return f.height
  })(), 100)
  check('mlc.dismissOrder', EDITOR_MARKER_DISMISS_ORDER.length, 7)

  check('mlc.eventEscape', editorMarkerEventDecision({
    isKeyDown: true, keyCode: 53, isPanelWindow: false, isAnchorWindow: false, isInsideAnchorBounds: false,
  }), 'dismissRestoreFocus')
  check('mlc.eventOtherKey', editorMarkerEventDecision({
    isKeyDown: true, keyCode: 12, isPanelWindow: false, isAnchorWindow: false, isInsideAnchorBounds: false,
  }), 'passThrough')
  check('mlc.eventInsidePanel', editorMarkerEventDecision({
    isKeyDown: false, keyCode: 0, isPanelWindow: true, isAnchorWindow: false, isInsideAnchorBounds: false,
  }), 'passThrough')
  check('mlc.eventAnchorToggle', editorMarkerEventDecision({
    isKeyDown: false, keyCode: 0, isPanelWindow: false, isAnchorWindow: true, isInsideAnchorBounds: true,
  }), 'dismissRestoreFocus')
  check('mlc.eventOutsideAnchor', editorMarkerEventDecision({
    isKeyDown: false, keyCode: 0, isPanelWindow: false, isAnchorWindow: true, isInsideAnchorBounds: false,
  }), 'dismiss')
  check('mlc.eventOtherWindow', editorMarkerEventDecision({
    isKeyDown: false, keyCode: 0, isPanelWindow: false, isAnchorWindow: false, isInsideAnchorBounds: false,
  }), 'dismiss')

  {
    const notifications = []
    const presenter = new EditorMarkerCardPresenter((presented) => notifications.push(presented))
    check('mlc.presenterRejectsWithoutAnchor', presenter.toggle(null), 'rejected')
    check('mlc.presenterNotPresented', presenter.isPresented, false)
    check('mlc.presenterOpens', presenter.toggle(3), 'presented')
    check('mlc.presenterLevel', presenter.panelLevel, 4)
    check('mlc.presenterTogglesClosed', presenter.toggle(3), 'dismissed')
    check('mlc.presenterNotifications', notifications.join(','), 'true,false')
    check('mlc.presenterDismissIdle', presenter.dismiss(), false)
    presenter.toggle(2)
    presenter.detach()
    check('mlc.presenterDetach', `${presenter.isPresented}:${presenter.panelLevel}`, 'false:0')
  }

  // ---------------------------------------------------------------------------
  // ScreenRecorderRunSafety.swift（244 行）
  // ---------------------------------------------------------------------------
  {
    const state = new ScreenRecorderRunSafetyState()
    const begun = state.begin('run-a')
    check('srs.beginAccepted', begun.kind, 'accepted')
    check('srs.beginGeneration', begun.token.streamGeneration, 1)
    const token = begun.token
    check('srs.activeRunID', state.activeRunID, 'run-a')
    check('srs.beginAgain', state.begin('run-b').kind, 'alreadyActive')
    check('srs.beginAgainRunID', state.begin('run-b').runID, 'run-a')
    check('srs.lifecycleStarting', state.lifecycle(token), 'starting')
    check('srs.registerStreams', state.registerStreams('s1', 's2', token), true)
    check('srs.registerWrongToken', state.registerStreams('s3', null, {
      runID: 'run-a', streamGeneration: 99,
    }), false)
    check('srs.tokenForPrimary', state.tokenForDelegate('s1').streamGeneration, 1)
    check('srs.tokenForUnknown', state.tokenForDelegate('nope'), null)
    check('srs.rolePrimary', state.streamRole('s1', token), 'primary')
    check('srs.roleSecondary', state.streamRole('s2', token), 'secondary')
    check('srs.roleUnknown', state.streamRole('nope', token), null)
    check('srs.markCapturing', state.markCapturing(token), true)
    check('srs.markCapturingAgain', state.markCapturing(token), false)
    check('srs.lifecycleCapturing', state.lifecycle(token), 'capturing')

    const update = state.makeSurfaceUpdate('run-a')
    check('srs.surfaceRevision', update.revision, 1)
    check('srs.surfaceDecisionApply', state.surfaceUpdateDecision(update, false), 'apply')
    check('srs.surfaceDecisionCancelled', state.surfaceUpdateDecision(update, true), 'cancelled')
    const second = state.makeSurfaceUpdate('run-a')
    check('srs.surfaceRevisionIncrements', second.revision, 2)
    check('srs.surfaceDecisionStaleRevision',
      state.surfaceUpdateDecision(update, false), 'stale')
    check('srs.surfaceUpdateWrongRun', state.makeSurfaceUpdate('run-b'), null)

    const error = { message: '磁盘已满' }
    check('srs.claimTerminal', state.claimTerminal(error, token), true)
    check('srs.lifecycleTerminal', state.lifecycle(token), 'terminal')
    check('srs.terminalError', state.terminalError('run-a').message, '磁盘已满')
    check('srs.terminalErrorOtherRun', state.terminalError('run-b'), null)
    check('srs.tokenForDelegateAfterTerminal', state.tokenForDelegate('s1'), null)
    check('srs.surfaceUpdateAfterTerminal', state.makeSurfaceUpdate('run-a'), null)
    check('srs.claimTerminalTwice', state.claimTerminal({ message: 'x' }, token), false)
    check('srs.beginStoppingFromTerminal', state.beginStopping('run-a').streamGeneration, 1)
    check('srs.lifecycleStopping', state.lifecycle(token), 'stopping')
    check('srs.end', state.end(token), true)
    check('srs.endedActive', state.activeRunID, null)
    check('srs.endTwice', state.end(token), false)
    check('srs.lifecycleAfterEnd', state.lifecycle(token), null)
    check('srs.beginAfterEnd', state.begin('run-c').token.streamGeneration, 2)
  }

  {
    const state = new ScreenRecorderRunSafetyState()
    const token = state.begin('run-x').token
    check('srs.deferTerminal', state.deferTerminalDuringStart({ message: '提前终止' }, token), true)
    check('srs.deferTerminalTwice', state.deferTerminalDuringStart({ message: 'again' }, token), false)
    check('srs.markCapturingAfterDefer', state.markCapturing(token), false)
    check('srs.lifecycleStillStarting', state.lifecycle(token), 'starting')
    check('srs.claimTerminalDuringStart', state.claimTerminal({ message: 'x' }, token), false)
    check('srs.deferredTerminalError', state.terminalError('run-x').message, '提前终止')
    check('srs.beginStoppingDuringStart', state.beginStopping('run-x'), null)
    // starting 阶段仍可换 token（代理回调可能先到）
    check('srs.deferRegister', state.registerStreams('s1', null, token), true)
    check('srs.deferTokenForDelegate', state.tokenForDelegate('s1').runID, 'run-x')
  }

  check('srs.outputErrorDomain', CAPTURE_OUTPUT_ERROR_DOMAIN, 'cn.laogou.dogsc.capture-output')
  check('srs.outputStages', Object.keys(CAPTURE_OUTPUT_TERMINAL_STAGE_DESCRIPTIONS).length, 3)
  check('srs.outputCodeWriter', captureOutputTerminalErrorCode('writerStart'), 1)
  check('srs.outputCodeVideo', captureOutputTerminalErrorCode('videoAppend'), 2)
  check('srs.outputCodeAudio', captureOutputTerminalErrorCode('audioAppend'), 3)
  check('srs.outputDescription', captureOutputTerminalErrorDescription('audioAppend', '磁盘已满'),
    '写入系统声音失败：磁盘已满')
  check('srs.outputCodesTable', CAPTURE_OUTPUT_TERMINAL_ERROR_CODES.writerStart, 1)

  {
    const terminal = new CaptureOutputTerminalState()
    check('srs.terminalNoStage', terminal.stage, null)
    check('srs.terminalClaimFirst', terminal.claim('writerStart'), true)
    check('srs.terminalClaimSecond', terminal.claim('videoAppend'), false)
    check('srs.terminalStage', terminal.stage, 'writerStart')
  }
}

await runWindowAndMarkerBatch()

async function runPreviewSurfaceBatch() {
  // ========== 6 文件 / 1,567 行：预览帧流水线 / drawable 提交 / 图层退役 /
  //            窗口可见性 / 合并波形 / 样机转盘
  const {
    // ---- SharedPreviewFramePipeline.swift
    previewVisualSignaturesEqual, previewScenesMatchVisually, previewLayerOrdersMatch,
    previewCursorPixelDimension, PREVIEW_CURSOR_BITMAP_COUNT_LIMIT,
    PREVIEW_CURSOR_BITMAP_COST_LIMIT, PreviewCursorBitmapCache, cursorBitmapKey,
    PreviewPreparedBackgroundCache, canUseCachedPreviewFrame, shouldHoldPresentedFrame,
    shouldSuspendPreviewPresentation, shouldFinalizePreviewLayerRetirement,
    previewMaximumInFlight, previewShouldDiscardBeforeRendering, previewShouldPresent,
    canSeparatePreviewCursor, previewRectUnion, previewRectInsetBy, previewRectOffsetBy,
    previewRectsIntersect, previewCursorIntersectsLaterCamera, previewRasterPlan,
    // ---- SharedPreviewRenderPipeline.swift
    previewDrawableTextureSize, previewDrawableDisplayBounds,
    previewColorContractDidChange, previewDrawableDecision, previewDrawableReportsFailure,
    previewPresentHostTime, previewTimingSegments, PREVIEW_DESTINATION_IS_FLIPPED,
    previewQueueRebuildPlan,
    // ---- SharedPreviewLayerRetirement.swift
    PREVIEW_METAL_LAYER_CONFIGURATION, previewMetalLayerNeedsDeviceRepair,
    previewRestoredLayerNeedsFullReconfigure, PREVIEW_RETIREMENT_DRAWABLE_SIZE,
    PREVIEW_RETIREMENT_CLEAR_COLOR, PREVIEW_CURSOR_SUBLAYER_ORDER,
    previewRestoreSublayerOrder, previewRetireSublayerOrder,
    previewSuspendBackingLayerDecision, previewTinyRetirementStep,
    previewTinyRetirementBailsSilently, previewRetirementCanFinalize,
    previewBumpsRetirementGeneration, PREVIEW_INSTALL_STEP_ORDER,
    // ---- SharedPreviewWindowVisibility.swift
    PREVIEW_ANIMATION_CADENCE_FPS, PREVIEW_RETIREMENT_WATCHDOG_SECONDS,
    previewCadenceFramesPerSecond, previewCadenceRange,
    PREVIEW_VISIBILITY_WINDOW_NOTIFICATIONS, PREVIEW_VISIBILITY_APPLICATION_NOTIFICATIONS,
    previewVisibilityNotificationRoute, previewForegroundResumeAllowed,
    previewVisibilityUpdateDecision, PREVIEW_SUSPEND_STEP_ORDER,
    previewCanShowSleepCoverTransition, previewSuspensionScheduling,
    previewFrameBecameReadyAccepted, previewSleepCoverRequestAccepted,
    previewFinishSuspensionAllowed, previewDisplayLinkShouldPause,
    PREVIEW_RESUME_STEP_ORDER, previewStopObservingBumpsRevision,
    previewAttachForcesVisibilityUpdate,
    // ---- EditorTimelineMergedWaveform.swift
    MERGED_WAVEFORM_MIN_SAMPLES, MERGED_WAVEFORM_MAX_SAMPLES,
    MERGED_WAVEFORM_CELL_FRACTIONS, MERGED_WAVEFORM_PEAK_FLOOR,
    MERGED_WAVEFORM_RUN_THRESHOLD, mergedWaveformSampleCount, mergedWaveformRequest,
    waveformChannelAmplitude, sampleMergedEnvelope, waveformEnvelopeGeometry,
    waveformPeakHeight, waveformAmplitudeRuns, waveformRunEdgePoints,
    mergedWaveformAnimation, mergedWaveformRequestsEqual, mergedWaveformCacheAccepts,
    mergedWaveformShouldCheckCancellation,
    // ---- EditorMockupTurntable.swift
    MOCKUP_TURNTABLE_CARD_WIDTH, MOCKUP_TURNTABLE_POINTS_PER_CARD,
    MOCKUP_TURNTABLE_VIEW_HEIGHT, MOCKUP_TURNTABLE_INDICATOR_SELECTED_WIDTH,
    MOCKUP_TURNTABLE_INDICATOR_WIDTH, MOCKUP_TURNTABLE_INDICATOR_HEIGHT,
    MOCKUP_TURNTABLE_MOMENTUM, MOCKUP_TURNTABLE_MINIMUM_DRAG,
    MOCKUP_TURNTABLE_HIT_THRESHOLD, mockupTurntableCount, mockupTurntableRounded,
    wrappedTurntableOffset, mockupTurntableSelectedIndex, mockupTurntableSettle,
    mockupTurntableArrowTarget, mockupTurntableDragRotation,
    mockupTurntableProjectedRotation, mockupTurntableCardProjection,
    mockupTurntableCardIsSelected, mockupTurntableTapTarget, mockupTurntableSyncAction,
    mockupTurntableSettleSpring, MOCKUP_TURNTABLE_STYLE_NAMES, mockupTurntableStyleName,
    mockupTurntableSafeGet, mockupTurntableIndicatorWidth, mockupTurntableArrowLabel,
    MOCKUP_TURNTABLE_HELP_TEXT,
  } = m

  // ---------------- 光标像素尺寸（消抖取整）
  check('pvp.cursorPixel110', previewCursorPixelDimension(110.00000000000003), 110)
  check('pvp.cursorPixelHalf', previewCursorPixelDimension(110.5), 111)
  check('pvp.cursorPixelOne', previewCursorPixelDimension(1), 1)
  check('pvp.cursorPixelZero', previewCursorPixelDimension(0), 1)
  check('pvp.cursorPixelNegative', previewCursorPixelDimension(-3), 1)
  check('pvp.cursorPixelNaN', previewCursorPixelDimension(Number.NaN), 1)
  check('pvp.cursorPixelSmall', previewCursorPixelDimension(0.3), 1)

  // ---------------- 层序比较（跳过 cursor 必须逐项对齐）
  check('pvp.layerSame', previewLayerOrdersMatch(['screen', 'camera'], ['screen', 'camera'], false), true)
  check('pvp.layerLengthDiff', previewLayerOrdersMatch(['screen', 'cursor', 'camera'], ['screen', 'camera'], false), false)
  check('pvp.layerSkipMid', previewLayerOrdersMatch(['screen', 'cursor', 'camera'], ['screen', 'camera'], true), true)
  check('pvp.layerSkipHead', previewLayerOrdersMatch(['cursor', 'screen', 'camera'], ['screen', 'camera'], true), true)
  check('pvp.layerSkipReorder', previewLayerOrdersMatch(['screen', 'camera', 'cursor'], ['camera', 'screen'], true), false)
  check('pvp.layerSkipTrailing', previewLayerOrdersMatch(['screen'], ['screen', 'cursor'], true), true)
  check('pvp.layerSkipEmpty', previewLayerOrdersMatch([], ['cursor'], true), true)
  check('pvp.layerSkipMismatch', previewLayerOrdersMatch(['cursor'], ['screen'], true), false)
  check('pvp.layerNoSkipTrailing', previewLayerOrdersMatch(['screen', 'camera'], ['screen', 'camera', 'cursor'], false), false)

  // ---------------- 视觉签名
  const pvpScene = (over = {}) => ({
    time: 1,
    canvasSize: { width: 1920, height: 1080 },
    color: { space: 'sdr' },
    background: { source: { kind: 'solid' }, blurRadius: 0, patternScale: 1, patternOpacity: 1 },
    screen: { opacity: 1 },
    camera: { rect: { x: 0, y: 0, width: 100, height: 100 } },
    cursor: { assetID: 'system.arrow' },
    stickers: [],
    stickerBackdrop: null,
    layerOrder: ['screen', 'camera', 'cursor'],
    ...over,
  })
  const pvpPlan = (scene) => ({ presentationTime: 0, outputDuration: 5, frameRate: 60, scene })
  const pvpSig = (over = {}) => ({
    plan: pvpPlan(pvpScene()),
    separatesCursor: false,
    contentRevision: 7,
    backingScale: 2,
    destinationPixelSize: { width: 1920, height: 1080 },
    colorContract: { identifier: 'sdr-desktop' },
    ...over,
  })
  check('pvp.sigEqual', previewVisualSignaturesEqual(pvpSig(), pvpSig()), true)
  check('pvp.sigSeparates', previewVisualSignaturesEqual(pvpSig(), pvpSig({ separatesCursor: true })), false)
  check('pvp.sigRevision', previewVisualSignaturesEqual(pvpSig(), pvpSig({ contentRevision: 8 })), false)
  check('pvp.sigScale', previewVisualSignaturesEqual(pvpSig(), pvpSig({ backingScale: 1 })), false)
  check('pvp.sigPixelSize', previewVisualSignaturesEqual(
    pvpSig(), pvpSig({ destinationPixelSize: { width: 1920, height: 1081 } })), false)
  check('pvp.sigContractNull', previewVisualSignaturesEqual(
    pvpSig(), pvpSig({ colorContract: null })), false)
  check('pvp.sigContractSame', previewVisualSignaturesEqual(
    pvpSig({ colorContract: null }), pvpSig({ colorContract: null })), true)
  check('pvp.sigFrameRate', previewVisualSignaturesEqual(
    pvpSig({ plan: pvpPlan(pvpScene()) }),
    pvpSig({ plan: { ...pvpPlan(pvpScene()), frameRate: 30 } })), false)
  check('pvp.sigStaticTimeIgnored', previewVisualSignaturesEqual(
    pvpSig({ plan: pvpPlan(pvpScene({ time: 1 })) }),
    pvpSig({ plan: pvpPlan(pvpScene({ time: 9 })) })), true)
  check('pvp.sigDynamicTimeMatters', previewVisualSignaturesEqual(
    pvpSig({ plan: pvpPlan(pvpScene({ time: 1, background: { source: { kind: 'dynamicFlow' }, blurRadius: 0, patternScale: 1, patternOpacity: 1 } })) }),
    pvpSig({ plan: pvpPlan(pvpScene({ time: 2, background: { source: { kind: 'dynamicFlow' }, blurRadius: 0, patternScale: 1, patternOpacity: 1 } })) })), false)
  check('pvp.sigCursorMatters', previewVisualSignaturesEqual(
    pvpSig({ plan: pvpPlan(pvpScene({ cursor: { assetID: 'a' } })) }),
    pvpSig({ plan: pvpPlan(pvpScene({ cursor: { assetID: 'b' } })) })), false)
  check('pvp.sigCursorSkipped', previewVisualSignaturesEqual(
    pvpSig({ separatesCursor: true, plan: pvpPlan(pvpScene({ cursor: { assetID: 'a' } })) }),
    pvpSig({ separatesCursor: true, plan: pvpPlan(pvpScene({ cursor: { assetID: 'b' } })) })), true)

  // ---------------- 场景逐字段
  check('pvp.sceneSame', previewScenesMatchVisually(pvpScene(), pvpScene(), false), true)
  check('pvp.sceneCanvas', previewScenesMatchVisually(
    pvpScene(), pvpScene({ canvasSize: { width: 1080, height: 1920 } }), false), false)
  check('pvp.sceneCamera', previewScenesMatchVisually(
    pvpScene(), pvpScene({ camera: null }), false), false)
  check('pvp.sceneStickers', previewScenesMatchVisually(
    pvpScene(), pvpScene({ stickers: [{ id: 's1' }] }), false), false)
  check('pvp.sceneBackdrop', previewScenesMatchVisually(
    pvpScene(), pvpScene({ stickerBackdrop: { id: 'bd' } }), false), false)
  check('pvp.sceneColor', previewScenesMatchVisually(
    pvpScene(), pvpScene({ color: { space: 'hdr' } }), false), false)
  check('pvp.sceneScreen', previewScenesMatchVisually(
    pvpScene(), pvpScene({ screen: { opacity: 0.5 } }), false), false)
  check('pvp.sceneBackground', previewScenesMatchVisually(
    pvpScene(), pvpScene({ background: { source: { kind: 'wallpaper' }, blurRadius: 2, patternScale: 1, patternOpacity: 1 } }), false), false)

  // ---------------- 光标位图 LRU
  check('pvp.bitmapCountLimit', PREVIEW_CURSOR_BITMAP_COUNT_LIMIT, 12)
  check('pvp.bitmapCostLimit', PREVIEW_CURSOR_BITMAP_COST_LIMIT, 2 * 1024 * 1024)
  check('pvp.cursorKey', cursorBitmapKey({ assetID: 'system.arrow', width: 32, height: 48 }), 'system.arrow@32x48')
  {
    const cache = new PreviewCursorBitmapCache()
    const made = cache.image({ assetID: 'a', width: 10, height: 10 }, () => ({ cost: 100 }))
    check('pvp.bitmapMadeCost', made.cost, 100)
    check('pvp.bitmapCount1', cache.count, 1)
    check('pvp.bitmapCost1', cache.cost, 100)
    check('pvp.bitmapKeys', cache.keys().join(','), 'a@10x10')
    cache.image({ assetID: 'a', width: 10, height: 10 }, () => ({ cost: 100 }))
    check('pvp.bitmapHitNoGrow', cache.count, 1)
    check('pvp.bitmapHitCostStable', cache.cost, 100)
    const nullMake = cache.image({ assetID: 'b', width: 1, height: 1 }, () => null)
    check('pvp.bitmapNullMake', nullMake, null)
    check('pvp.bitmapNullNoStore', cache.count, 1)
    const oversized = cache.image({ assetID: 'big', width: 5, height: 5 }, () => ({ cost: 3 * 1024 * 1024 }))
    check('pvp.bitmapOversizedReturned', oversized.cost, 3 * 1024 * 1024)
    check('pvp.bitmapOversizedNotStored', cache.count, 1)
    cache.reset()
    check('pvp.bitmapResetCount', cache.count, 0)
    check('pvp.bitmapResetCost', cache.cost, 0)
  }
  {
    const cache = new PreviewCursorBitmapCache()
    for (let i = 0; i < 12; i++) {
      cache.image({ assetID: `k${i}`, width: 1, height: 1 }, () => ({ cost: 10 }))
    }
    check('pvp.bitmapFull', cache.count, 12)
    cache.image({ assetID: 'k12', width: 1, height: 1 }, () => ({ cost: 10 }))
    check('pvp.bitmapEvictKeepsLimit', cache.count, 12)
    check('pvp.bitmapEvictOldest', cache.keys()[0], 'k1@1x1')
    check('pvp.bitmapEvictNewest', cache.keys()[11], 'k12@1x1')
    cache.image({ assetID: 'k11', width: 1, height: 1 }, () => ({ cost: 10 }))
    check('pvp.bitmapLruMovesToEnd', cache.keys()[11], 'k11@1x1')
  }

  // ---------------- 背景缓存
  {
    const cache = new PreviewPreparedBackgroundCache()
    check('pvp.bgEmptyCached', cache.isCached, false)
    const solid = { scene: { source: { kind: 'solid' } }, canvasSize: { width: 100, height: 100 }, wallpaperRevision: 0 }
    check('pvp.bgFirstRebuild', cache.image(solid), 'rebuild')
    check('pvp.bgAfterCached', cache.isCached, true)
    check('pvp.bgReuse', cache.image(solid), 'reuse')
    check('pvp.bgRevisionRebuild', cache.image({ ...solid, wallpaperRevision: 1 }), 'rebuild')
    check('pvp.bgDynamicBypass', cache.image({ ...solid, scene: { source: { kind: 'dynamicFlow' } } }), 'bypass')
    check('pvp.bgDynamicClears', cache.isCached, false)
    check('pvp.bgVideoBypass', cache.image({ ...solid, scene: { source: { kind: 'projectVideo', assetID: 'v1' } } }), 'bypass')
    cache.reset()
    check('pvp.bgReset', cache.isCached, false)
  }

  // ---------------- 相机帧连续性
  check('pvp.cacheFrameSame', canUseCachedPreviewFrame({
    cachedMediaGeneration: 1, cachedDiscontinuityID: 2,
    currentMediaGeneration: 1, currentDiscontinuityID: 2, presentationIsPaused: false,
  }), true)
  check('pvp.cacheFrameMediaChanged', canUseCachedPreviewFrame({
    cachedMediaGeneration: 1, cachedDiscontinuityID: 2,
    currentMediaGeneration: 2, currentDiscontinuityID: 2, presentationIsPaused: true,
  }), false)
  check('pvp.cacheFramePausedSeek', canUseCachedPreviewFrame({
    cachedMediaGeneration: 1, cachedDiscontinuityID: 2,
    currentMediaGeneration: 1, currentDiscontinuityID: 3, presentationIsPaused: true,
  }), true)
  check('pvp.cacheFramePlayingSeek', canUseCachedPreviewFrame({
    cachedMediaGeneration: 1, cachedDiscontinuityID: 2,
    currentMediaGeneration: 1, currentDiscontinuityID: 3, presentationIsPaused: false,
  }), false)

  check('pvp.holdFrame', shouldHoldPresentedFrame({
    cameraOpacity: 0.5, cameraIsExpected: true, hasCameraFrame: false }), true)
  check('pvp.holdFrameTransparent', shouldHoldPresentedFrame({
    cameraOpacity: 0, cameraIsExpected: true, hasCameraFrame: false }), false)
  check('pvp.holdFrameArrived', shouldHoldPresentedFrame({
    cameraOpacity: 0.5, cameraIsExpected: true, hasCameraFrame: true }), false)
  check('pvp.holdFrameNotExpected', shouldHoldPresentedFrame({
    cameraOpacity: 0.5, cameraIsExpected: false, hasCameraFrame: false }), false)
  check('pvp.holdFrameNullOpacity', shouldHoldPresentedFrame({
    cameraOpacity: null, cameraIsExpected: true, hasCameraFrame: false }), false)

  // ---------------- 可见性 / 退役 / 在飞
  check('pvp.suspendNoWindow', shouldSuspendPreviewPresentation({
    hasWindow: false, isMiniaturized: false, isVisible: true }), true)
  check('pvp.suspendOk', shouldSuspendPreviewPresentation({
    hasWindow: true, isMiniaturized: false, isVisible: true }), false)
  check('pvp.suspendMini', shouldSuspendPreviewPresentation({
    hasWindow: true, isMiniaturized: true, isVisible: true }), true)
  check('pvp.suspendHidden', shouldSuspendPreviewPresentation({
    hasWindow: true, isMiniaturized: false, isVisible: false }), true)
  check('pvp.suspendInactive', shouldSuspendPreviewPresentation({
    hasWindow: true, isMiniaturized: false, isVisible: true, isApplicationActive: false }), true)
  check('pvp.suspendDefaultActive', shouldSuspendPreviewPresentation({
    hasWindow: true, isMiniaturized: false, isVisible: true, isApplicationActive: undefined }), false)

  check('pvp.retireFinalize', shouldFinalizePreviewLayerRetirement({
    requestedGeneration: 3, latestGeneration: 3, isSuspended: true, ownsRequestedLayer: true }), true)
  check('pvp.retireStaleGen', shouldFinalizePreviewLayerRetirement({
    requestedGeneration: 2, latestGeneration: 3, isSuspended: true, ownsRequestedLayer: true }), false)
  check('pvp.retireNotSuspended', shouldFinalizePreviewLayerRetirement({
    requestedGeneration: 3, latestGeneration: 3, isSuspended: false, ownsRequestedLayer: true }), false)
  check('pvp.retireNotOwner', shouldFinalizePreviewLayerRetirement({
    requestedGeneration: 3, latestGeneration: 3, isSuspended: true, ownsRequestedLayer: false }), false)

  check('pvp.inFlightPaused', previewMaximumInFlight({ isPausedFrame: true, playbackLimit: 4 }), 1)
  check('pvp.inFlightPlayback', previewMaximumInFlight({ isPausedFrame: false, playbackLimit: 4 }), 4)
  check('pvp.inFlightZeroClamped', previewMaximumInFlight({ isPausedFrame: false, playbackLimit: 0 }), 1)

  check('pvp.discardPaused', previewShouldDiscardBeforeRendering({
    isPausedFrame: true, generation: 3, latestGeneration: 4 }), true)
  check('pvp.discardPlaybackKept', previewShouldDiscardBeforeRendering({
    isPausedFrame: false, generation: 3, latestGeneration: 4 }), false)
  check('pvp.discardSameGen', previewShouldDiscardBeforeRendering({
    isPausedFrame: true, generation: 4, latestGeneration: 4 }), false)

  check('pvp.presentSameEpoch', previewShouldPresent({ jobEpochID: 5, latestEpochID: 5 }), true)
  check('pvp.presentRetiredEpoch', previewShouldPresent({ jobEpochID: 4, latestEpochID: 5 }), false)

  // ---------------- 光标分离
  check('pvp.separateSuppressed', canSeparatePreviewCursor({
    screenSuppression: 0.5, layerOrder: ['screen', 'cursor'], isIdentityProjection: true,
    hasCamera: false, cursorIntersectsLaterCamera: false }), false)
  check('pvp.separateSpotlight', canSeparatePreviewCursor({
    screenSuppression: 0, layerOrder: ['screen', 'spotlight', 'cursor'], isIdentityProjection: true,
    hasCamera: false, cursorIntersectsLaterCamera: false }), false)
  check('pvp.separateIntersects', canSeparatePreviewCursor({
    screenSuppression: 0, layerOrder: ['screen', 'cursor', 'camera'], isIdentityProjection: true,
    hasCamera: true, cursorIntersectsLaterCamera: true }), false)
  check('pvp.separateNoIntersect', canSeparatePreviewCursor({
    screenSuppression: 0, layerOrder: ['screen', 'cursor', 'camera'], isIdentityProjection: true,
    hasCamera: true, cursorIntersectsLaterCamera: false }), true)
  check('pvp.separate3dWithCamera', canSeparatePreviewCursor({
    screenSuppression: 0, layerOrder: ['screen', 'cursor', 'camera'], isIdentityProjection: false,
    hasCamera: true, cursorIntersectsLaterCamera: false }), false)
  check('pvp.separate3dNoCamera', canSeparatePreviewCursor({
    screenSuppression: 0, layerOrder: ['screen', 'cursor'], isIdentityProjection: false,
    hasCamera: false, cursorIntersectsLaterCamera: true }), true)

  // ---------------- 矩形工具
  const pvpUnion = previewRectUnion({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 20, width: 10, height: 5 })
  check('pvp.unionX', pvpUnion.x, 0)
  check('pvp.unionY', pvpUnion.y, 0)
  check('pvp.unionW', pvpUnion.width, 15)
  check('pvp.unionH', pvpUnion.height, 25)
  const pvpInset = previewRectInsetBy({ x: 10, y: 10, width: 20, height: 20 }, 3)
  check('pvp.insetX', pvpInset.x, 7)
  check('pvp.insetW', pvpInset.width, 26)
  const pvpOffset = previewRectOffsetBy({ x: 1, y: 2, width: 3, height: 4 }, 5, -1)
  check('pvp.offsetX', pvpOffset.x, 6)
  check('pvp.offsetY', pvpOffset.y, 1)
  check('pvp.offsetW', pvpOffset.width, 3)
  check('pvp.intersectYes', previewRectsIntersect(
    { x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }), true)
  check('pvp.intersectEdgeTouching', previewRectsIntersect(
    { x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }), false)
  check('pvp.intersectApart', previewRectsIntersect(
    { x: 0, y: 0, width: 10, height: 10 }, { x: 50, y: 50, width: 10, height: 10 }), false)

  // ---------------- 光标与后置相机相交
  const pvpCursor = (over = {}) => ({
    layout: {
      origin: { x: 100, y: 100 },
      size: { width: 20, height: 20 },
      pointer: { x: 110, y: 110 },
      clickDiameter: 40,
      clickEffectHeight: 40,
      clickLineWidth: 2,
    },
    isClicking: false,
    clickScale: 1,
    shadow: null,
    ...over,
  })
  const pvpCamera = (over = {}) => ({
    rect: { x: 108, y: 108, width: 200, height: 200 },
    borderWidth: 0,
    opacity: 1,
    shadow: null,
    ...over,
  })
  check('pvp.cursorCameraNull', previewCursorIntersectsLaterCamera({
    cursor: null, camera: pvpCamera(), layerOrder: ['cursor', 'camera'] }), false)
  check('pvp.cursorCameraNoCamera', previewCursorIntersectsLaterCamera({
    cursor: pvpCursor(), camera: null, layerOrder: ['cursor', 'camera'] }), false)
  check('pvp.cursorCameraTransparent', previewCursorIntersectsLaterCamera({
    cursor: pvpCursor(), camera: pvpCamera({ opacity: 0 }), layerOrder: ['cursor', 'camera'] }), false)
  check('pvp.cursorCameraOrderWrong', previewCursorIntersectsLaterCamera({
    cursor: pvpCursor(), camera: pvpCamera(), layerOrder: ['camera', 'cursor'] }), false)
  check('pvp.cursorCameraOverlap', previewCursorIntersectsLaterCamera({
    cursor: pvpCursor(), camera: pvpCamera(), layerOrder: ['cursor', 'camera'] }), true)
  check('pvp.cursorCameraApart', previewCursorIntersectsLaterCamera({
    cursor: pvpCursor(), camera: pvpCamera({ rect: { x: 900, y: 900, width: 50, height: 50 } }),
    layerOrder: ['cursor', 'camera'] }), false)
  check('pvp.cursorCameraClickReaches', previewCursorIntersectsLaterCamera({
    cursor: pvpCursor({ isClicking: true }),
    camera: pvpCamera({ rect: { x: 150, y: 100, width: 50, height: 50 } }),
    layerOrder: ['cursor', 'camera'] }), true)
  check('pvp.cursorCameraBorderGrows', previewCursorIntersectsLaterCamera({
    cursor: pvpCursor(), camera: pvpCamera({ rect: { x: 122, y: 100, width: 50, height: 50 }, borderWidth: 4 }),
    layerOrder: ['cursor', 'camera'] }), true)

  // ---------------- 光栅计划
  const pvpRasterScene = pvpScene({ time: 3.5 })
  const pvpRaster = previewRasterPlan({
    presentationTime: 9, outputDuration: 12, frameRate: 60, scene: pvpRasterScene }, false)
  check('pvp.rasterPresentationZero', pvpRaster.presentationTime, 0)
  check('pvp.rasterDurationZero', pvpRaster.outputDuration, 0)
  check('pvp.rasterFrameRate', pvpRaster.frameRate, 60)
  check('pvp.rasterSceneTimeKept', pvpRaster.scene.time, 3.5)
  check('pvp.rasterKeepsCursor', pvpRaster.scene.cursor == null, false)
  check('pvp.rasterKeepsOrder', pvpRaster.scene.layerOrder.join(','), 'screen,camera,cursor')
  const pvpRasterSep = previewRasterPlan({
    presentationTime: 9, outputDuration: 12, frameRate: 60, scene: pvpRasterScene }, true)
  check('pvp.rasterDropsCursor', pvpRasterSep.scene.cursor, null)
  check('pvp.rasterDropsOrder', pvpRasterSep.scene.layerOrder.join(','), 'screen,camera')
  check('pvp.rasterDoesNotMutateSource', pvpRasterScene.layerOrder.length, 3)

  // ================= SharedPreviewRenderPipeline =================
  const pvpTex = previewDrawableTextureSize({ width: 2.4, height: 1.4 })
  check('prp.textureW', pvpTex.width, 2)
  check('prp.textureH', pvpTex.height, 2)
  const pvpTex2 = previewDrawableTextureSize({ width: 1920.6, height: 1080.4 })
  check('prp.textureRoundW', pvpTex2.width, 1921)
  check('prp.textureRoundH', pvpTex2.height, 1080)
  check('prp.textureZeroWidth', previewDrawableTextureSize({ width: 0, height: 720 }).width, 2)
  const pvpBounds = previewDrawableDisplayBounds({ width: 2.4, height: 1.4 })
  check('prp.boundsKeepsFraction', pvpBounds.width, 2.4)
  check('prp.boundsHeightFloor', pvpBounds.height, 2)
  check('prp.boundsOriginX', pvpBounds.x, 0)

  check('prp.contractFirst', previewColorContractDidChange({
    currentContract: null, incomingContract: 'sdr' }), true)
  check('prp.contractSame', previewColorContractDidChange({
    currentContract: 'sdr', incomingContract: 'sdr' }), false)
  check('prp.contractChanged', previewColorContractDidChange({
    currentContract: 'sdr', incomingContract: 'hdr' }), true)

  const prpFacts = (over = {}) => ({
    shouldDiscardBeforeRendering: false,
    hasDevice: true,
    colorContractChanged: false,
    canMakeCommandQueue: true,
    hasContextAndQueue: true,
    renderedFrame: true,
    drawableAcquired: true,
    drawableSizeMatches: true,
    renderTaskStarted: true,
    commandBufferAvailable: true,
    epochStillCurrent: true,
    ...over,
  })
  const prpDiscard = previewDrawableDecision(prpFacts({ shouldDiscardBeforeRendering: true }))
  check('prp.outcomeDiscard', prpDiscard.outcome, 'discarded-stale-paused')
  check('prp.discardSubmit', prpDiscard.submissionSucceeded, true)
  check('prp.discardPresent', prpDiscard.presentationResult, false)
  check('prp.discardCommit', prpDiscard.commitsCommandBuffer, false)
  check('prp.discardEffects', prpDiscard.schedulesEffectPreparation, false)

  const prpNoDevice = previewDrawableDecision(prpFacts({ hasDevice: false }))
  check('prp.outcomeNoDevice', prpNoDevice.outcome, 'missing-device')
  check('prp.noDeviceSubmit', prpNoDevice.submissionSucceeded, false)
  check('prp.noDevicePresent', prpNoDevice.presentationResult, null)
  check('prp.noDeviceCallsSubmit', prpNoDevice.callsSubmissionCompletion, true)

  check('prp.outcomeQueue', previewDrawableDecision(prpFacts({
    colorContractChanged: true, canMakeCommandQueue: false })).outcome, 'missing-command-queue')
  check('prp.outcomeContext', previewDrawableDecision(prpFacts({
    hasContextAndQueue: false })).outcome, 'missing-context')
  check('prp.outcomeRender', previewDrawableDecision(prpFacts({
    renderedFrame: false })).outcome, 'render-failed')
  check('prp.outcomeDrawable', previewDrawableDecision(prpFacts({
    drawableAcquired: false })).outcome, 'drawable-unavailable')
  check('prp.outcomeDrawableSize', previewDrawableDecision(prpFacts({
    drawableSizeMatches: false })).outcome, 'drawable-unavailable')
  check('prp.outcomeTask', previewDrawableDecision(prpFacts({
    renderTaskStarted: false })).outcome, 'render-task-failed')
  check('prp.outcomeBuffer', previewDrawableDecision(prpFacts({
    commandBufferAvailable: false })).outcome, 'command-buffer-unavailable')
  const prpRetired = previewDrawableDecision(prpFacts({ epochStillCurrent: false }))
  check('prp.outcomeRetired', prpRetired.outcome, 'retired-epoch')
  check('prp.retiredSubmit', prpRetired.submissionSucceeded, true)
  check('prp.retiredPresent', prpRetired.presentationResult, false)
  check('prp.retiredCommit', prpRetired.commitsCommandBuffer, true)
  check('prp.retiredEffects', prpRetired.schedulesEffectPreparation, false)

  const prpPresented = previewDrawableDecision(prpFacts())
  check('prp.outcomePresented', prpPresented.outcome, 'presented')
  check('prp.presentedSubmit', prpPresented.submissionSucceeded, true)
  check('prp.presentedPresent', prpPresented.presentationResult, true)
  check('prp.presentedCommit', prpPresented.commitsCommandBuffer, true)
  check('prp.presentedEffects', prpPresented.schedulesEffectPreparation, true)

  check('prp.failOnDiscard', previewDrawableReportsFailure({
    hasDiagnostics: true, decision: prpDiscard }), true)
  check('prp.failOnPresented', previewDrawableReportsFailure({
    hasDiagnostics: true, decision: prpPresented }), false)
  check('prp.failNoDiagnostics', previewDrawableReportsFailure({
    hasDiagnostics: false, decision: prpDiscard }), false)

  check('prp.hostTimeNull', previewPresentHostTime(null), null)
  check('prp.hostTimeValue', previewPresentHostTime(1234.5), 1234.5)
  check('prp.isFlipped', PREVIEW_DESTINATION_IS_FLIPPED, true)

  const prpTiming = previewTimingSegments({
    queuedAt: 0, renderStarted: 0.002, graphFinished: 0.012,
    drawableAcquired: 0.017, encodedAt: 0.021,
  })
  check('prp.queueMS', prpTiming.queueMS, 2)
  check('prp.graphMS', prpTiming.graphMS, 10)
  check('prp.drawableWaitMS', prpTiming.drawableWaitMS, 5)
  check('prp.encodeMS', prpTiming.encodeMS, 4)

  check('prp.rebuildAll', previewQueueRebuildPlan({ colorContractChanged: true }).rebuildContext, true)
  check('prp.rebuildQueue', previewQueueRebuildPlan({ colorContractChanged: true }).recreateCommandQueue, true)
  check('prp.rebuildClears', previewQueueRebuildPlan({ colorContractChanged: true }).clearPreparedEffectSignatures, true)
  check('prp.rebuildNone', previewQueueRebuildPlan({ colorContractChanged: false }).rebuildContext, false)

  // ================= SharedPreviewLayerRetirement =================
  check('plr.pixelFormat', PREVIEW_METAL_LAYER_CONFIGURATION.pixelFormat, 'bgra8Unorm')
  check('plr.framebufferOnly', PREVIEW_METAL_LAYER_CONFIGURATION.framebufferOnly, false)
  check('plr.drawableCount', PREVIEW_METAL_LAYER_CONFIGURATION.maximumDrawableCount, 3)
  check('plr.displaySync', PREVIEW_METAL_LAYER_CONFIGURATION.displaySyncEnabled, false)
  check('plr.presentsWithTransaction', PREVIEW_METAL_LAYER_CONFIGURATION.presentsWithTransaction, false)
  check('plr.drawableTimeout', PREVIEW_METAL_LAYER_CONFIGURATION.allowsNextDrawableTimeout, true)
  check('plr.isOpaque', PREVIEW_METAL_LAYER_CONFIGURATION.isOpaque, false)
  check('plr.background', PREVIEW_METAL_LAYER_CONFIGURATION.backgroundColor, 'clear')
  check('plr.coreImage', PREVIEW_METAL_LAYER_CONFIGURATION.acceptsCoreImageRendering, true)

  check('plr.needsDeviceRepair', previewMetalLayerNeedsDeviceRepair({ hasDevice: false }), true)
  check('plr.noDeviceRepair', previewMetalLayerNeedsDeviceRepair({ hasDevice: true }), false)

  check('plr.restoredMissingDevice', previewRestoredLayerNeedsFullReconfigure({
    isMetalLayer: true, hasDevice: false, drawableWidth: 1920, drawableHeight: 1080,
    isHidden: false }), true)
  check('plr.restoredTinyDrawable', previewRestoredLayerNeedsFullReconfigure({
    isMetalLayer: true, hasDevice: true, drawableWidth: 2, drawableHeight: 1080,
    isHidden: false }), true)
  check('plr.restoredHidden', previewRestoredLayerNeedsFullReconfigure({
    isMetalLayer: true, hasDevice: true, drawableWidth: 1920, drawableHeight: 1080,
    isHidden: true }), true)
  check('plr.restoredHealthy', previewRestoredLayerNeedsFullReconfigure({
    isMetalLayer: true, hasDevice: true, drawableWidth: 1920, drawableHeight: 1080,
    isHidden: false }), false)
  check('plr.restoredNotMetal', previewRestoredLayerNeedsFullReconfigure({
    isMetalLayer: false, hasDevice: false, drawableWidth: 2, drawableHeight: 2,
    isHidden: true }), false)

  check('plr.tinySizeW', PREVIEW_RETIREMENT_DRAWABLE_SIZE.width, 2)
  check('plr.tinySizeH', PREVIEW_RETIREMENT_DRAWABLE_SIZE.height, 2)
  check('plr.clearAlpha', PREVIEW_RETIREMENT_CLEAR_COLOR.alpha, 0)
  check('plr.clearRed', PREVIEW_RETIREMENT_CLEAR_COLOR.red, 0)

  check('plr.sublayerCount', PREVIEW_CURSOR_SUBLAYER_ORDER.length, 5)
  check('plr.sublayerFirst', PREVIEW_CURSOR_SUBLAYER_ORDER[0], 'cursorClickGradientLayer')
  check('plr.sublayerLast', PREVIEW_CURSOR_SUBLAYER_ORDER[4], 'cursorImageLayer')
  check('plr.restoreOrderMatchesRetire', previewRestoreSublayerOrder().join(','), previewRetireSublayerOrder().join(','))

  check('plr.suspendNoLayer', previewSuspendBackingLayerDecision({
    wantsLayer: false, isMetalLayer: true }), 'ignore')
  check('plr.suspendMetal', previewSuspendBackingLayerDecision({
    wantsLayer: true, isMetalLayer: true }), 'retire-metal')
  check('plr.suspendPlainLayer', previewSuspendBackingLayerDecision({
    wantsLayer: true, isMetalLayer: false }), 'drop-layer')

  const plrTiny = (over = {}) => ({
    generationMatches: true,
    layerAlive: true,
    hasDevice: true,
    drawableAcquired: true,
    hasCommandQueue: true,
    hasCommandBuffer: true,
    encoderAvailable: true,
    ...over,
  })
  check('plr.tinyProceed', previewTinyRetirementStep(plrTiny()), 'proceed')
  check('plr.tinyStaleGen', previewTinyRetirementStep(plrTiny({ generationMatches: false })), 'stale-generation')
  check('plr.tinyDeadLayer', previewTinyRetirementStep(plrTiny({ layerAlive: false })), 'layer-deallocated')
  check('plr.tinyNoDevice', previewTinyRetirementStep(plrTiny({ hasDevice: false })), 'missing-device')
  check('plr.tinyNoDrawable', previewTinyRetirementStep(plrTiny({ drawableAcquired: false })), 'drawable-unavailable')
  check('plr.tinyNoQueue', previewTinyRetirementStep(plrTiny({ hasCommandQueue: false })), 'drawable-unavailable')
  check('plr.tinyNoBuffer', previewTinyRetirementStep(plrTiny({ hasCommandBuffer: false })), 'drawable-unavailable')
  check('plr.tinyNoEncoder', previewTinyRetirementStep(plrTiny({ encoderAvailable: false })), 'encoder-unavailable')
  check('plr.tinyStaleSilent', previewTinyRetirementBailsSilently('stale-generation'), true)
  check('plr.tinyDeadSilent', previewTinyRetirementBailsSilently('layer-deallocated'), true)
  check('plr.tinyNoDeviceNotSilent', previewTinyRetirementBailsSilently('missing-device'), false)

  check('plr.finalizeOk', previewRetirementCanFinalize({
    requestedGeneration: 5, latestGeneration: 5, isSuspended: true, stillOwnsLayer: true }), true)
  check('plr.finalizeStale', previewRetirementCanFinalize({
    requestedGeneration: 4, latestGeneration: 5, isSuspended: true, stillOwnsLayer: true }), false)
  check('plr.finalizeResumed', previewRetirementCanFinalize({
    requestedGeneration: 5, latestGeneration: 5, isSuspended: false, stillOwnsLayer: true }), false)
  check('plr.finalizeSwapped', previewRetirementCanFinalize({
    requestedGeneration: 5, latestGeneration: 5, isSuspended: true, stillOwnsLayer: false }), false)

  check('plr.bumpSuspend', previewBumpsRetirementGeneration('suspend'), true)
  check('plr.bumpInstall', previewBumpsRetirementGeneration('install'), true)
  check('plr.bumpInvalidate', previewBumpsRetirementGeneration('invalidate'), false)
  check('plr.installSteps', PREVIEW_INSTALL_STEP_ORDER.length, 6)
  check('plr.installFirst', PREVIEW_INSTALL_STEP_ORDER[0], 'bump-retirement-generation')
  check('plr.installBumpBeforeLayer', PREVIEW_INSTALL_STEP_ORDER.indexOf('bump-retirement-generation')
    < PREVIEW_INSTALL_STEP_ORDER.indexOf('reconfigure-metal-layer'), true)

  // ================= SharedPreviewWindowVisibility =================
  check('pwv.cadenceBudget', PREVIEW_ANIMATION_CADENCE_FPS, 60)
  check('pwv.watchdogSeconds', PREVIEW_RETIREMENT_WATCHDOG_SECONDS, 1)
  check('pwv.cadence120', previewCadenceFramesPerSecond({ screenMaximumFramesPerSecond: 120 }), 60)
  check('pwv.cadenceNull', previewCadenceFramesPerSecond({ screenMaximumFramesPerSecond: null }), 60)
  check('pwv.cadence30', previewCadenceFramesPerSecond({ screenMaximumFramesPerSecond: 30 }), 30)
  check('pwv.cadenceZero', previewCadenceFramesPerSecond({ screenMaximumFramesPerSecond: 0 }), 1)
  check('pwv.cadenceNegative', previewCadenceFramesPerSecond({ screenMaximumFramesPerSecond: -5 }), 1)
  check('pwv.cadenceCustomBudget', previewCadenceFramesPerSecond({
    screenMaximumFramesPerSecond: 144, budgetFramesPerSecond: 90 }), 90)
  const pwvRange = previewCadenceRange({ screenMaximumFramesPerSecond: 120 })
  check('pwv.rangeMin', pwvRange.minimum, 60)
  check('pwv.rangeMax', pwvRange.maximum, 60)
  check('pwv.rangePreferred', pwvRange.preferred, 60)

  check('pwv.windowNotifications', PREVIEW_VISIBILITY_WINDOW_NOTIFICATIONS.length, 8)
  check('pwv.appNotifications', PREVIEW_VISIBILITY_APPLICATION_NOTIFICATIONS.length, 4)
  check('pwv.notificationTotal', PREVIEW_VISIBILITY_WINDOW_NOTIFICATIONS.length
    + PREVIEW_VISIBILITY_APPLICATION_NOTIFICATIONS.length, 12)

  const pwvRoute = (name) => previewVisibilityNotificationRoute(name)
  check('pwv.routeExpose', pwvRoute('NSWindow.didExposeNotification').route, 'resume-explicit')
  check('pwv.routeExposeEarly', pwvRoute('NSWindow.didExposeNotification').returnsEarly, true)
  check('pwv.routeUpdate', pwvRoute('NSWindow.didUpdateNotification').route, 'resume-implicit')
  check('pwv.routeActive', pwvRoute('NSApplication.didBecomeActiveNotification').route, 'resume-explicit')
  check('pwv.routeScreen', pwvRoute('NSWindow.didChangeScreenNotification').route, 'update-only')
  check('pwv.routeScreenCadence', pwvRoute('NSWindow.didChangeScreenNotification').reconfigureCadence, true)
  check('pwv.routeScreenNoEarly', pwvRoute('NSWindow.didChangeScreenNotification').returnsEarly, false)
  check('pwv.routeDeminiaturize', pwvRoute('NSWindow.didDeminiaturizeNotification').route, 'update-then-async-resume')
  check('pwv.routeDeminiaturizeExplicit', pwvRoute('NSWindow.didDeminiaturizeNotification').asyncResumeIsExplicit, true)
  check('pwv.routeKey', pwvRoute('NSWindow.didBecomeKeyNotification').route, 'update-then-async-resume')
  check('pwv.routeMain', pwvRoute('NSWindow.didBecomeMainNotification').route, 'update-then-async-resume')
  check('pwv.routeOcclusion', pwvRoute('NSWindow.didChangeOcclusionStateNotification').route, 'update-only')
  check('pwv.routeOcclusionNoCadence', pwvRoute('NSWindow.didChangeOcclusionStateNotification').reconfigureCadence, false)
  check('pwv.routeHide', pwvRoute('NSApplication.didHideNotification').route, 'update-only')
  check('pwv.routeResign', pwvRoute('NSApplication.didResignActiveNotification').route, 'update-only')
  check('pwv.routeMiniaturize', pwvRoute('NSWindow.didMiniaturizeNotification').route, 'update-only')
  check('pwv.routeUnknown', pwvRoute('something.else').route, 'update-only')

  const pwvResume = (over = {}) => ({
    isSuspended: true,
    hasView: true,
    hasWindow: true,
    applicationIsActive: true,
    applicationIsHidden: false,
    windowIsVisible: true,
    windowIsMiniaturized: false,
    acceptsExplicitForegroundSignal: true,
    occlusionStateIsVisible: false,
    isKeyWindow: false,
    isMainWindow: false,
    ...over,
  })
  check('pwv.resumeExplicit', previewForegroundResumeAllowed(pwvResume()), true)
  check('pwv.resumeOccluded', previewForegroundResumeAllowed(pwvResume({
    acceptsExplicitForegroundSignal: false })), false)
  check('pwv.resumeOcclusionVisible', previewForegroundResumeAllowed(pwvResume({
    acceptsExplicitForegroundSignal: false, occlusionStateIsVisible: true })), true)
  check('pwv.resumeKeyWindow', previewForegroundResumeAllowed(pwvResume({
    acceptsExplicitForegroundSignal: false, isKeyWindow: true })), true)
  check('pwv.resumeMainWindow', previewForegroundResumeAllowed(pwvResume({
    acceptsExplicitForegroundSignal: false, isMainWindow: true })), true)
  check('pwv.resumeNotSuspended', previewForegroundResumeAllowed(pwvResume({ isSuspended: false })), false)
  check('pwv.resumeNoView', previewForegroundResumeAllowed(pwvResume({ hasView: false })), false)
  check('pwv.resumeNoWindow', previewForegroundResumeAllowed(pwvResume({ hasWindow: false })), false)
  check('pwv.resumeInactive', previewForegroundResumeAllowed(pwvResume({ applicationIsActive: false })), false)
  check('pwv.resumeAppHidden', previewForegroundResumeAllowed(pwvResume({ applicationIsHidden: true })), false)
  check('pwv.resumeWindowHidden', previewForegroundResumeAllowed(pwvResume({ windowIsVisible: false })), false)
  check('pwv.resumeMiniaturized', previewForegroundResumeAllowed(pwvResume({ windowIsMiniaturized: true })), false)

  check('pwv.updateForce', previewVisibilityUpdateDecision({
    force: true, shouldSuspend: false, isSuspended: false }), 'force-apply')
  check('pwv.updateSame', previewVisibilityUpdateDecision({
    force: false, shouldSuspend: true, isSuspended: true }), 'state-unchanged')
  check('pwv.updateDiffer', previewVisibilityUpdateDecision({
    force: false, shouldSuspend: true, isSuspended: false }), 'apply')

  check('pwv.suspendSteps', PREVIEW_SUSPEND_STEP_ORDER.length, 10)
  check('pwv.suspendFirstStep', PREVIEW_SUSPEND_STEP_ORDER[0], 'bump-transition-revision')
  check('pwv.suspendLastStep', PREVIEW_SUSPEND_STEP_ORDER[9], 'request-sleep-cover')

  check('pwv.coverAllGood', previewCanShowSleepCoverTransition({
    windowIsVisible: true, windowIsMiniaturized: false, applicationIsHidden: false,
    occlusionStateIsVisible: true, hasSleepCoverHandler: true }), true)
  check('pwv.coverNoHandler', previewCanShowSleepCoverTransition({
    windowIsVisible: true, windowIsMiniaturized: false, applicationIsHidden: false,
    occlusionStateIsVisible: true, hasSleepCoverHandler: false }), false)
  check('pwv.coverHidden', previewCanShowSleepCoverTransition({
    windowIsVisible: true, windowIsMiniaturized: false, applicationIsHidden: true,
    occlusionStateIsVisible: true, hasSleepCoverHandler: true }), false)
  check('pwv.coverOccluded', previewCanShowSleepCoverTransition({
    windowIsVisible: true, windowIsMiniaturized: false, applicationIsHidden: false,
    occlusionStateIsVisible: false, hasSleepCoverHandler: true }), false)

  check('pwv.scheduleImmediate', previewSuspensionScheduling({
    canShowTransition: false, hasSleepCoverHandler: true }), 'finish-immediately')
  check('pwv.scheduleWatchdog', previewSuspensionScheduling({
    canShowTransition: true, hasSleepCoverHandler: true }), 'start-watchdog')
  check('pwv.scheduleNoHandler', previewSuspensionScheduling({
    canShowTransition: true, hasSleepCoverHandler: false }), 'finish-immediately')

  check('pwv.readyAccepted', previewFrameBecameReadyAccepted({
    isSuspended: false, isAwaitingResumedFrame: true, epochMatches: true }), true)
  check('pwv.readySuspended', previewFrameBecameReadyAccepted({
    isSuspended: true, isAwaitingResumedFrame: true, epochMatches: true }), false)
  check('pwv.readyNotAwaiting', previewFrameBecameReadyAccepted({
    isSuspended: false, isAwaitingResumedFrame: false, epochMatches: true }), false)
  check('pwv.readyStaleEpoch', previewFrameBecameReadyAccepted({
    isSuspended: false, isAwaitingResumedFrame: true, epochMatches: false }), false)

  check('pwv.coverRevisionMatch', previewSleepCoverRequestAccepted({
    dispatchedRevision: 4, currentRevision: 4 }), true)
  check('pwv.coverRevisionStale', previewSleepCoverRequestAccepted({
    dispatchedRevision: 4, currentRevision: 5 }), false)

  check('pwv.finishAllowed', previewFinishSuspensionAllowed({
    isSuspended: true, revisionMatches: true, hasRetiredForSuspension: false }), true)
  check('pwv.finishResumed', previewFinishSuspensionAllowed({
    isSuspended: false, revisionMatches: true, hasRetiredForSuspension: false }), false)
  check('pwv.finishStaleRevision', previewFinishSuspensionAllowed({
    isSuspended: true, revisionMatches: false, hasRetiredForSuspension: false }), false)
  check('pwv.finishAlreadyRetired', previewFinishSuspensionAllowed({
    isSuspended: true, revisionMatches: true, hasRetiredForSuspension: true }), false)

  check('pwv.linkPausedWhenSuspended', previewDisplayLinkShouldPause({
    isSuspended: true, isPlaying: true }), true)
  check('pwv.linkPausedWhenIdle', previewDisplayLinkShouldPause({
    isSuspended: false, isPlaying: false }), true)
  check('pwv.linkRunning', previewDisplayLinkShouldPause({
    isSuspended: false, isPlaying: true }), false)

  check('pwv.resumeSteps', PREVIEW_RESUME_STEP_ORDER.length, 8)
  check('pwv.resumeAwaitBeforeRender', PREVIEW_RESUME_STEP_ORDER.indexOf('mark-awaiting-resumed-frame')
    < PREVIEW_RESUME_STEP_ORDER.indexOf('render-current-frame'), true)
  check('pwv.resumeInstallOnView', PREVIEW_RESUME_STEP_ORDER.includes('install-backing-layer'), true)
  check('pwv.stopObservingBumps', previewStopObservingBumpsRevision(), true)
  check('pwv.attachNoWindowForces', previewAttachForcesVisibilityUpdate({ hasWindow: false }), true)
  check('pwv.attachWithWindow', previewAttachForcesVisibilityUpdate({ hasWindow: true }), false)

  // ================= EditorTimelineMergedWaveform =================
  check('mw.minSamples', MERGED_WAVEFORM_MIN_SAMPLES, 2)
  check('mw.maxSamples', MERGED_WAVEFORM_MAX_SAMPLES, 4096)
  check('mw.cellFractions', MERGED_WAVEFORM_CELL_FRACTIONS.join(','), '0.2,0.5,0.8')
  check('mw.peakFloor', MERGED_WAVEFORM_PEAK_FLOOR, 0.001)
  check('mw.runThreshold', MERGED_WAVEFORM_RUN_THRESHOLD, 0.0001)
  check('mw.countZeroWidth', mergedWaveformSampleCount(0), 2)
  check('mw.countTiny', mergedWaveformSampleCount(2), 2)
  check('mw.countFour', mergedWaveformSampleCount(4), 2)
  check('mw.countTen', mergedWaveformSampleCount(10), 5)
  check('mw.countHundred', mergedWaveformSampleCount(100), 50)
  check('mw.countHuge', mergedWaveformSampleCount(200000), 4096)

  const mwReq = mergedWaveformRequest({
    width: 100, outputStart: 2, outputDuration: 8,
    channels: [{ hasData: true, hasPlan: true }, { hasData: true, hasPlan: false }],
  })
  check('mw.requestChannels', mwReq.channelCount, 1)
  check('mw.requestCount', mwReq.count, 50)
  check('mw.requestStart', mwReq.start, 2)
  check('mw.requestDuration', mwReq.duration, 8)

  check('mw.ampSilent', waveformChannelAmplitude({ gain: 0, peak: 0.9, displayGain: 1 }), 0)
  check('mw.ampPlain', waveformChannelAmplitude({ gain: 0.5, peak: 0.8, displayGain: 1 }), 0.4)
  check('mw.ampClampBeforeGain', waveformChannelAmplitude({ gain: 0.5, peak: 1.5, displayGain: 1 }), 0.5)
  check('mw.ampBoost', waveformChannelAmplitude({ gain: 2, peak: 1, displayGain: 1 }), 2)
  check('mw.ampTinyPeak', waveformChannelAmplitude({ gain: 1, peak: 0.0005, displayGain: 1 }), 0)
  check('mw.ampNaN', waveformChannelAmplitude({ gain: 1, peak: Number.NaN, displayGain: 1 }), 0)
  check('mw.ampNegativeGain', waveformChannelAmplitude({ gain: -1, peak: 1, displayGain: 1 }), 0)

  check('mw.envelopeEmpty', sampleMergedEnvelope({
    request: { channelCount: 0, count: 4, start: 0, duration: 4 },
    amplitudeAt: () => 1 }).length, 0)
  const mwEnvelope = sampleMergedEnvelope({
    request: { channelCount: 1, count: 2, start: 0, duration: 2 },
    amplitudeAt: (time) => time })
  check('mw.envelopeLen', mwEnvelope.length, 2)
  check('mw.envelopeCell0', mwEnvelope[0], 0.8)
  check('mw.envelopeCell1', mwEnvelope[1], 1.8)
  const mwMaxMerge = sampleMergedEnvelope({
    request: { channelCount: 2, count: 1, start: 0, duration: 1 },
    amplitudeAt: (time) => (time < 0.3 ? 0.2 : 0.9) })
  check('mw.envelopeMerged', mwMaxMerge[0], 0.9)

  const mwGeom0 = waveformEnvelopeGeometry({
    sampleCount: 101, expansion: 0,
    rect: { x: 0, y: 0, width: 100, height: 40 },
    band: { x: 0, y: 20, width: 100, height: 20 },
  })
  check('mw.geomProgress0', mwGeom0.progress, 0)
  check('mw.geomCenter0', mwGeom0.center, 30)
  check('mw.geomCompact', mwGeom0.compactAmplitude, 7.6)
  check('mw.geomAmp0', mwGeom0.amplitude, 7.6)
  check('mw.geomStep', mwGeom0.step, 1)
  const mwGeom1 = waveformEnvelopeGeometry({
    sampleCount: 101, expansion: 1,
    rect: { x: 0, y: 0, width: 100, height: 40 },
    band: { x: 0, y: 20, width: 100, height: 20 },
  })
  check('mw.geomCenter1', mwGeom1.center, 20)
  check('mw.geomAmp1', mwGeom1.amplitude, 12)
  check('mw.geomProgressClamped', waveformEnvelopeGeometry({
    sampleCount: 3, expansion: 4,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    band: { x: 0, y: 5, width: 10, height: 5 },
  }).progress, 1)
  check('mw.geomProgressNegative', waveformEnvelopeGeometry({
    sampleCount: 3, expansion: -2,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    band: { x: 0, y: 5, width: 10, height: 5 },
  }).progress, 0)
  check('mw.geomSingleSampleStep', waveformEnvelopeGeometry({
    sampleCount: 1, expansion: 0,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    band: { x: 0, y: 5, width: 10, height: 5 },
  }).step, 0)

  check('mw.peakHeightCompact', waveformPeakHeight({ sample: 0.5, progress: 0, amplitude: 7.6 }), 3.8)
  check('mw.peakHeightClamped', waveformPeakHeight({ sample: 1.5, progress: 0, amplitude: 7.6 }), 7.6)
  check('mw.peakHeightExpanded', waveformPeakHeight({ sample: 1.5, progress: 1, amplitude: 12 }), 18)

  check('mw.runsEmpty', waveformAmplitudeRuns([]).length, 0)
  check('mw.runsSingle', waveformAmplitudeRuns([0.5]).length, 0)
  const mwRuns = waveformAmplitudeRuns([0, 0.5, 0.4, 0, 0, 0.3])
  check('mw.runsCount', mwRuns.length, 2)
  check('mw.runsFirstStart', mwRuns[0].startIndex, 1)
  check('mw.runsFirstEnd', mwRuns[0].endIndex, 2)
  check('mw.runsLastStart', mwRuns[1].startIndex, 5)
  check('mw.runsLastEnd', mwRuns[1].endIndex, 5)
  const mwTailRuns = waveformAmplitudeRuns([0.5, 0.4, 0, 0])
  check('mw.runsTailCount', mwTailRuns.length, 1)
  check('mw.runsTailEnd', mwTailRuns[0].endIndex, 1)
  check('mw.runsThreshold', waveformAmplitudeRuns([0.0001]).length, 0)

  const mwEdge = waveformRunEdgePoints({
    run: { startIndex: 2, endIndex: 5 }, step: 10, rectWidth: 1000 })
  check('mw.edgeOpen', mwEdge.openX, 15)
  check('mw.edgeClose', mwEdge.closeX, 55)
  check('mw.edgeOpenClamped', waveformRunEdgePoints({
    run: { startIndex: 0, endIndex: 1 }, step: 10, rectWidth: 1000 }).openX, 0)
  check('mw.edgeCloseClamped', waveformRunEdgePoints({
    run: { startIndex: 9, endIndex: 10 }, step: 10, rectWidth: 100 }).closeX, 100)

  const mwAnimExpanded = mergedWaveformAnimation({ expanded: true, swapInDelay: 0.25 })
  check('mw.animExpandedKind', mwAnimExpanded.kind, 'spring')
  check('mw.animExpandedResponse', mwAnimExpanded.response, 0.42)
  check('mw.animExpandedDamping', mwAnimExpanded.dampingFraction, 0.86)
  check('mw.animExpandedDelay', mwAnimExpanded.delay, 0.25)
  const mwAnimCollapsed = mergedWaveformAnimation({ expanded: false, swapInDelay: 0.25 })
  check('mw.animCollapsedKind', mwAnimCollapsed.kind, 'ease-in')
  check('mw.animCollapsedDuration', mwAnimCollapsed.duration, 0.12)
  check('mw.animCollapsedDelay', mwAnimCollapsed.delay, 0)

  const mwR1 = { channelCount: 1, count: 50, start: 2, duration: 8, expansion: 0 }
  check('mw.reqEqual', mergedWaveformRequestsEqual(mwR1, { ...mwR1 }), true)
  check('mw.reqExpansion', mergedWaveformRequestsEqual(mwR1, { ...mwR1, expansion: 1 }), false)
  check('mw.reqCount', mergedWaveformRequestsEqual(mwR1, { ...mwR1, count: 51 }), false)
  check('mw.cacheMissNull', mergedWaveformCacheAccepts({ cachedRequest: null, request: mwR1 }), false)
  check('mw.cacheHit', mergedWaveformCacheAccepts({ cachedRequest: { ...mwR1 }, request: mwR1 }), true)
  check('mw.cancelCheck0', mergedWaveformShouldCheckCancellation(0), true)
  check('mw.cancelCheck128', mergedWaveformShouldCheckCancellation(128), true)
  check('mw.cancelCheck127', mergedWaveformShouldCheckCancellation(127), false)

  // ================= EditorMockupTurntable =================
  check('mt.cardWidth', MOCKUP_TURNTABLE_CARD_WIDTH, 142)
  check('mt.pointsPerCard', MOCKUP_TURNTABLE_POINTS_PER_CARD, 78)
  check('mt.viewHeight', MOCKUP_TURNTABLE_VIEW_HEIGHT, 118)
  check('mt.indicatorSelected', MOCKUP_TURNTABLE_INDICATOR_SELECTED_WIDTH, 18)
  check('mt.indicatorWidth', MOCKUP_TURNTABLE_INDICATOR_WIDTH, 5)
  check('mt.indicatorHeight', MOCKUP_TURNTABLE_INDICATOR_HEIGHT, 5)
  check('mt.momentum', MOCKUP_TURNTABLE_MOMENTUM, 0.55)
  check('mt.minimumDrag', MOCKUP_TURNTABLE_MINIMUM_DRAG, 3)
  check('mt.hitThreshold', MOCKUP_TURNTABLE_HIT_THRESHOLD, 0.2)

  check('mt.countZero', mockupTurntableCount(0), 1)
  check('mt.countSix', mockupTurntableCount(6), 6)
  check('mt.roundedHalfUp', mockupTurntableRounded(3.5), 4)
  check('mt.roundedHalfDown', mockupTurntableRounded(-3.5), -4)
  check('mt.roundedNormal', mockupTurntableRounded(2.4), 2)

  check('mt.wrapEightOfSix', wrappedTurntableOffset(8, 6), 2)
  check('mt.wrapNegativeOne', wrappedTurntableOffset(-1, 6), -1)
  check('mt.wrapHalfTurnsLeft', wrappedTurntableOffset(3, 6), -3)
  check('mt.wrapZero', wrappedTurntableOffset(0, 6), 0)
  check('mt.wrapSameCard', wrappedTurntableOffset(12, 6), 0)
  check('mt.wrapEmptyStyles', wrappedTurntableOffset(5, 0), 0)

  check('mt.selectedDirect', mockupTurntableSelectedIndex({
    styles: ['none', 'windowLight', 'devicePhone'], selected: 'windowLight',
    selectedIsDeviceFrame: false, fallbackDeviceStyle: 'devicePhone' }), 1)
  check('mt.selectedDeviceFallback', mockupTurntableSelectedIndex({
    styles: ['none', 'windowLight', 'devicePhone'], selected: 'deviceTabletPortrait',
    selectedIsDeviceFrame: true, fallbackDeviceStyle: 'devicePhone' }), 2)
  check('mt.selectedUnknown', mockupTurntableSelectedIndex({
    styles: ['none', 'windowLight'], selected: 'zzz',
    selectedIsDeviceFrame: false, fallbackDeviceStyle: 'devicePhone' }), 0)
  check('mt.selectedNoFallback', mockupTurntableSelectedIndex({
    styles: ['none', 'windowLight'], selected: 'deviceTablet',
    selectedIsDeviceFrame: true, fallbackDeviceStyle: 'devicePhone' }), 0)

  const mtSettle = mockupTurntableSettle({ target: -1, styleCount: 6, selectedIndex: 4 })
  check('mt.settleIndex', mtSettle.index, 5)
  check('mt.settleRotation', mtSettle.rotation, -1)
  check('mt.settleChanges', mtSettle.changesSelection, true)
  check('mt.settleSame', mockupTurntableSettle({
    target: 2, styleCount: 6, selectedIndex: 2 }).changesSelection, false)
  check('mt.settleWrapIndex', mockupTurntableSettle({
    target: 8, styleCount: 6, selectedIndex: 0 }).index, 2)

  check('mt.arrowRight', mockupTurntableArrowTarget(3.4, 1), 4)
  check('mt.arrowLeft', mockupTurntableArrowTarget(3.6, -1), 3)
  check('mt.arrowLeftNegative', mockupTurntableArrowTarget(-0.6, -1), -2)

  check('mt.dragDefault', mockupTurntableDragRotation({ dragStart: 2, translationX: 156 }), 0)
  check('mt.dragCustom', mockupTurntableDragRotation({
    dragStart: 1, translationX: 78, pointsPerCard: 39 }), -1)
  check('mt.projected', mockupTurntableProjectedRotation({
    base: 0, predictedEndTranslationX: 156 }), -1.1)
  check('mt.projectedCustom', mockupTurntableProjectedRotation({
    base: 5, predictedEndTranslationX: 0, momentum: 0 }), 5)

  const mtFront = mockupTurntableCardProjection({ index: 0, rotation: 0, styleCount: 6 })
  check('mt.frontOffset', mtFront.offset, 0)
  check('mt.frontAngle', mtFront.angle, 0)
  check('mt.frontFacing', mtFront.facing, 1)
  check('mt.frontIsFront', mtFront.isFront, true)
  check('mt.frontScale', mtFront.scale, 1)
  check('mt.frontOffsetX', mtFront.offsetX, 0)
  check('mt.frontOpacity', mtFront.opacity, 1)
  check('mt.frontBrightness', mtFront.brightness, 0)
  check('mt.frontZIndex', mtFront.zIndex, 1)
  check('mt.frontHit', mtFront.hitTestable, true)
  check('mt.frontRotationY', mtFront.rotationYDegrees, 0)
  check('mt.frontRadius', mtFront.radius, 139.16)

  const mtSixty = mockupTurntableCardProjection({ index: 1, rotation: 0, styleCount: 6 })
  check('mt.sixtyAngle', mtSixty.angle, 60)
  check('mt.sixtyFacing', mtSixty.facing, 0.5)
  check('mt.sixtyScale', mtSixty.scale, 0.86)
  check('mt.sixtyOpacity', mtSixty.opacity, 0.675)
  check('mt.sixtyBrightness', mtSixty.brightness, -0.125)
  check('mt.sixtyHit', mtSixty.hitTestable, true)
  check('mt.sixtyRotationY', mtSixty.rotationYDegrees, -48)
  check('mt.sixtyIsFront', mtSixty.isFront, false)

  const mtBack = mockupTurntableCardProjection({ index: 3, rotation: 0, styleCount: 6 })
  check('mt.backAngle', mtBack.angle, -180)
  check('mt.backFacing', mtBack.facing, -1)
  check('mt.backScale', mtBack.scale, 0.72)
  check('mt.backOpacity', mtBack.opacity, 0)
  check('mt.backBrightness', mtBack.brightness, -0.25)
  check('mt.backHit', mtBack.hitTestable, false)
  check('mt.backRotationY', mtBack.rotationYDegrees, 144)

  check('mt.selectedByStyle', mockupTurntableCardIsSelected({
    isFront: true, style: 'windowLight', selected: 'windowLight',
    styleIsDevicePhone: false, selectedIsDeviceFrame: false }), true)
  check('mt.selectedNotFront', mockupTurntableCardIsSelected({
    isFront: false, style: 'windowLight', selected: 'windowLight',
    styleIsDevicePhone: false, selectedIsDeviceFrame: false }), false)
  check('mt.selectedDevicePhone', mockupTurntableCardIsSelected({
    isFront: true, style: 'devicePhone', selected: 'deviceTabletPortrait',
    styleIsDevicePhone: true, selectedIsDeviceFrame: true }), true)
  check('mt.selectedOther', mockupTurntableCardIsSelected({
    isFront: true, style: 'devicePhone', selected: 'none',
    styleIsDevicePhone: true, selectedIsDeviceFrame: false }), false)

  check('mt.tapTargetShortest', mockupTurntableTapTarget({
    index: 5, rotation: 0, styleCount: 6 }), -1)
  check('mt.tapTargetForward', mockupTurntableTapTarget({
    index: 2, rotation: 0, styleCount: 6 }), 2)
  check('mt.tapTargetSame', mockupTurntableTapTarget({
    index: 3, rotation: 3, styleCount: 6 }), 3)

  check('mt.syncInitial', mockupTurntableSyncAction({
    kind: 'appear', hasPlacedInitial: false, isDragging: false, changeDelta: 0 }), 'place-initial')
  check('mt.syncInitialTwice', mockupTurntableSyncAction({
    kind: 'appear', hasPlacedInitial: true, isDragging: false, changeDelta: 0 }), 'skip-initial-already-placed')
  check('mt.syncDragging', mockupTurntableSyncAction({
    kind: 'change', hasPlacedInitial: true, isDragging: true, changeDelta: 3 }), 'skip-dragging')
  check('mt.syncNegligible', mockupTurntableSyncAction({
    kind: 'change', hasPlacedInitial: true, isDragging: false, changeDelta: 0.005 }), 'skip-negligible')
  check('mt.syncAnimate', mockupTurntableSyncAction({
    kind: 'change', hasPlacedInitial: true, isDragging: false, changeDelta: 0.5 }), 'animate-to-index')

  check('mt.springReduced', mockupTurntableSettleSpring(true), null)
  check('mt.springResponse', mockupTurntableSettleSpring(false).response, 0.62)
  check('mt.springDamping', mockupTurntableSettleSpring(false).dampingFraction, 0.74)

  check('mt.styleNameCount', Object.keys(MOCKUP_TURNTABLE_STYLE_NAMES).length, 11)
  check('mt.styleNamePhone', mockupTurntableStyleName('devicePhone'), '自适应设备框')
  check('mt.styleNameNone', mockupTurntableStyleName('none'), '无边框')
  check('mt.styleNameBrowser', mockupTurntableStyleName('browserDark'), '浏览器·深色')
  check('mt.styleNameUnknown', mockupTurntableStyleName('zzz'), '')
  check('mt.styleNameUndefined', mockupTurntableStyleName(undefined), '')
  check('mt.safeGetHit', mockupTurntableSafeGet([10, 20], 1), 20)
  check('mt.safeGetOut', mockupTurntableSafeGet([10, 20], 2), undefined)
  check('mt.safeGetNegative', mockupTurntableSafeGet([10, 20], -1), undefined)
  check('mt.indicatorSelectedWidth', mockupTurntableIndicatorWidth(true), 18)
  check('mt.indicatorDotWidth', mockupTurntableIndicatorWidth(false), 5)
  check('mt.arrowLabelPrev', mockupTurntableArrowLabel('chevron.left'), '上一个样机')
  check('mt.arrowLabelNext', mockupTurntableArrowLabel('chevron.right'), '下一个样机')
  check('mt.helpText', MOCKUP_TURNTABLE_HELP_TEXT.includes('3D'), true)
}
await runPreviewSurfaceBatch()



async function runCanvasInteractionBatch() {
  // ========== 6 文件 / 1,386 行：画布场景求值 / 预览栅格策略 /
  //            线性虚化直接操作 / 叠加层渲染 / 键盘焦点滚动 / 拖拽读数
  const {
    // ---- EditorCanvasPreviewLayout.swift
    previewSourcePixelSize, canvasPreviewStickerTrackDecision, canvasPreviewAutomaticClip,
    canvasPreviewAutomaticCameraPosition, canvasPreviewInheritedAutomaticPosition,
    canvasPreviewShouldReanchorAutomaticEntry, canvasPreviewOverlayAuthoringPlan,
    OVERLAY_AUTHORING_FRAME_TOLERANCE, overlayAuthoringFrameDuration,
    overlayAuthoringClipIsOnFirstFrame, CANVAS_PREVIEW_CAMERA_SOURCE_SIZE_IS_PIXELS,
    CANVAS_PREVIEW_POINT_SCENE_IS_INTERACTION_ONLY, CANVAS_PREVIEW_LAYOUT_FIELDS,
    // ---- EditorCanvasPreviewSupport.swift
    EDITOR_PREVIEW_RESOLUTION_MODES, EDITOR_PREVIEW_RESOLUTION_DEFAULT,
    EDITOR_PREVIEW_RESOLUTION_LABELS, EDITOR_PREVIEW_RESOLUTION_DETAILS,
    editorPreviewResolutionLabel, editorPreviewResolutionDetail,
    CANVAS_PREVIEW_MAXIMUM_TEXTURE_DIMENSION, canvasPreviewRasterPixelSize,
    canvasPreviewDrawablePixelSize, canvasPreviewShowsEditingOverlays,
    pausedPreviewFrameAppliesTrackTransform, PAUSED_PREVIEW_FRAME_TIME_TOLERANCE,
    CANVAS_PREVIEW_PLAYBACK_CADENCE_FPS, canvasPreviewPlaybackSampleTime,
    canvasPreviewFrameSampleTime, CANVAS_PLAYBACK_EVALUATION_FIELDS,
    canvasPreviewReusesEvaluatedScene, immutablePreviewAssetIsTransferable,
    // ---- EditorLinearFocusCanvasOverlay.swift
    LINEAR_FOCUS_MINIMUM_DRAG, LINEAR_FOCUS_HANDLE_SIZE, LINEAR_FOCUS_HANDLE_EDGE_INSET,
    LINEAR_FOCUS_ROTATION_HANDLE_FACTOR, LINEAR_FOCUS_FEATHER_DASH,
    LINEAR_FOCUS_GUIDE_WIDTH, LINEAR_FOCUS_GUIDE_ACTIVE_WIDTH, LINEAR_FOCUS_HIT_WIDTH,
    LINEAR_FOCUS_SHADOW_ALPHA, LINEAR_FOCUS_LINE_ALPHA, LINEAR_FOCUS_HANDLE_IDLE_ALPHA,
    LINEAR_FOCUS_PARALLEL_EPSILON, linearFocusPlane, linearFocusShortEdge,
    linearFocusCenter, linearFocusTangent, linearFocusNormal, linearFocusOffset,
    linearFocusProjectedAngle, linearFocusBandMetrics, linearFocusGuidePoints,
    linearFocusRotationHandlePoint, linearFocusHandlePoint, clipPolygonByHalfPlane,
    linearFocusClearBandVertices, linearFocusLineClip, linearFocusDragAccepted,
    linearFocusDragResult, linearFocusNormalDelta, linearFocusSuppressesImplicitAnimation,
    linearFocusShouldDropOwnedInteraction, LINEAR_FOCUS_HELP_POSITION,
    LINEAR_FOCUS_HELP_REGION, LINEAR_FOCUS_HELP_FEATHER, LINEAR_FOCUS_TITLE_POSITION,
    LINEAR_FOCUS_TITLE_DIRECTION, LINEAR_FOCUS_COMMIT_ACTION,
    // ---- SharedFrameOverlayRenderer.swift
    OVERLAY_TRANSITION_MINIMUM_PROGRESS, MOSAIC_BLUR_BASE_RADIUS,
    MOSAIC_BLUR_INTENSITY_RADIUS, MOSAIC_SAMPLE_EXPANSION_FACTOR,
    OVERLAY_MINIMUM_RECT_EDGE, OVERLAY_MINIMUM_STICKER_WIDTH, OVERLAY_DESIGN_REFERENCE_WIDTH,
    OVERLAY_MINIMUM_BORDER_WIDTH, OVERLAY_SHADOW_MINIMUM_OPACITY,
    OVERLAY_ROTATION_MINIMUM_RADIANS, OVERLAY_OPACITY_MAXIMUM, mosaicBlurShouldApply,
    mosaicBlurRect, mosaicBlurRadius, mosaicSampleRect, mosaicCornerRadius,
    stickerTargetRect, stickerCornerRadius, stickerBorderWidth, stickerOuterCornerRadius,
    stickerShadowRadius, stickerShadowTranslation, stickerShadowShouldApply,
    stickerRotationApplies, stickerRotationCoreImageRadians, stickerOpacityApplies,
    stickerOpacityVector, overlayClippedExtent, overlayNormalizingTranslation,
    OVERLAY_RENDERER_EXCLUDES_SPOTLIGHT, intersectRects, insetRect,
    // ---- AppKeyboardFocusScrollView.swift
    KEYBOARD_FOCUS_SCROLL_DURATION, KEYBOARD_FOCUS_SCROLL_DEFAULT_ENABLED,
    keyboardFocusScrollRequestAccepted, keyboardFocusScrollAnimation,
    scrollRememberedOffset, scrollRestoreOffset, scrollRestoreY, scrollRestoreCanSchedule,
    scrollRestoreIsReady, scrollRememberCanRun, keyboardFocusScrollTargetValue,
    keyboardFocusScrollPreferenceReduce, scrollObserverAcceptsHitTesting,
    scrollBridgeConfigureStep, scrollBridgeNeedsReattach, AppScrollPositionMemory,
    // ---- EditorCanvasDragFeedback.swift
    CANVAS_MANIPULATION_SNAP_ANGLES, CANVAS_MANIPULATION_SNAP_TOLERANCE,
    CANVAS_MANIPULATION_READOUT_FLIP_THRESHOLD, CANVAS_MANIPULATION_READOUT_EDGE_INSET,
    CANVAS_MANIPULATION_READOUT_HEIGHT, CANVAS_MANIPULATION_READOUT_CORNER_RADIUS,
    CANVAS_MANIPULATION_READOUT_HORIZONTAL_PADDING, CANVAS_MANIPULATION_READOUT_SPACING,
    CANVAS_MANIPULATION_READOUT_DIVIDER_WIDTH, CANVAS_MANIPULATION_READOUT_DIVIDER_HEIGHT,
    CANVAS_MANIPULATION_READOUT_FONT_SIZE, CANVAS_MANIPULATION_READOUT_BORDER_WIDTH,
    CANVAS_MANIPULATION_READOUT_SHADOW_OPACITY, CANVAS_MANIPULATION_READOUT_SHADOW_RADIUS,
    CANVAS_MANIPULATION_READOUT_SHADOW_OFFSET_Y, CANVAS_MANIPULATION_READOUT_BACKGROUND,
    CANVAS_MANIPULATION_READOUT_BACKGROUND_ALPHA, CANVAS_MANIPULATION_TITLE_ALPHA,
    CANVAS_MANIPULATION_DIVIDER_ALPHA, CANVAS_SNAP_DOT_SIZE, CANVAS_SNAP_DOT_BORDER_WIDTH,
    CANVAS_SNAP_DOT_SHADOW_OPACITY, CANVAS_SNAP_DOT_SHADOW_RADIUS, CANVAS_SNAP_GUIDE_WIDTH,
    CANVAS_SNAP_GUIDE_DASH, CANVAS_SNAP_GUIDE_ALPHA, canvasManipulationDirectSelection,
    canvasManipulationReadoutY, canvasManipulationFixed, canvasManipulationPercent,
    canvasManipulationPositionValue, canvasManipulationMosaicSizeValue,
    canvasManipulationMosaicCenterValue, canvasManipulationStickerWidthValue,
    canvasManipulationStickerRotationValue, canvasManipulationCameraScaleValue,
    canvasManipulationScreenScaleValue, canvasManipulationScreenReadout,
    canvasManipulationCameraReadout, canvasManipulationPositionReadout,
    canvasManipulationMosaicReadout, canvasManipulationStickerReadout,
    CANVAS_MANIPULATION_CLEAR_ORDER, CANVAS_MANIPULATION_CLEAR_SCHEDULES,
    canvasSnapGuideSegments, canvasManipulationSuppressesAnimation,
  } = m

  // ---------------- 源像素尺寸
  const glPx = previewSourcePixelSize({ width: 100.4, height: 0.2 })
  check('gl.sourcePixelW', glPx.width, 100)
  check('gl.sourcePixelH', glPx.height, 2)
  const glPx2 = previewSourcePixelSize({ width: 2.6, height: 3.4 })
  check('gl.sourcePixelRoundW', glPx2.width, 3)
  check('gl.sourcePixelRoundH', glPx2.height, 3)
  const glPx3 = previewSourcePixelSize({ width: 0, height: 0 })
  check('gl.sourcePixelZero', glPx3.width, 2)
  check('gl.sourcePixelZeroH', glPx3.height, 2)

  // ---------------- 贴图过渡轨复用
  check('gl.trackReuse', canvasPreviewStickerTrackDecision({
    evaluatedClipsMatchProject: true, hasSuppliedTrack: true }), 'reuse')
  check('gl.trackRebuildNoSupplied', canvasPreviewStickerTrackDecision({
    evaluatedClipsMatchProject: true, hasSuppliedTrack: false }), 'rebuild')
  check('gl.trackRebuildChanged', canvasPreviewStickerTrackDecision({
    evaluatedClipsMatchProject: false, hasSuppliedTrack: true }), 'rebuild')

  // ---------------- 自动构图
  const glAutoClip = { id: 'z1', origin: 'automatic', startTime: 0, endTime: 2, focus: { x: 0.4, y: 0.6 } }
  const glManualClip = { id: 'z2', origin: 'manual', startTime: 2, endTime: 4, focus: { x: 0.1, y: 0.1 } }
  check('gl.automaticNull', canvasPreviewAutomaticClip(null), null)
  check('gl.automaticKept', canvasPreviewAutomaticClip(glAutoClip).id, 'z1')
  check('gl.automaticDropsManual', canvasPreviewAutomaticClip(glManualClip), null)

  check('gl.cameraPosNoClip', canvasPreviewAutomaticCameraPosition({
    automaticClip: null, trackedFocus: { x: 1, y: 1 } }), null)
  check('gl.cameraPosTracked', canvasPreviewAutomaticCameraPosition({
    automaticClip: glAutoClip, trackedFocus: { x: 0.2, y: 0.3 } }).x, 0.2)
  check('gl.cameraPosFallback', canvasPreviewAutomaticCameraPosition({
    automaticClip: glAutoClip, trackedFocus: null }).x, 0.4)

  check('gl.inheritedNoActive', canvasPreviewInheritedAutomaticPosition({
    activeClip: null, previousClip: glAutoClip, trackedFocus: null }), null)
  check('gl.inheritedNoPrevious', canvasPreviewInheritedAutomaticPosition({
    activeClip: glAutoClip, previousClip: null, trackedFocus: null }), null)
  check('gl.inheritedManualPrevious', canvasPreviewInheritedAutomaticPosition({
    activeClip: glAutoClip, previousClip: glManualClip, trackedFocus: null }), null)
  check('gl.inheritedTracked', canvasPreviewInheritedAutomaticPosition({
    activeClip: glAutoClip, previousClip: { ...glAutoClip, id: 'z0' },
    trackedFocus: { x: 0.9, y: 0.1 } }).x, 0.9)
  check('gl.inheritedFallback', canvasPreviewInheritedAutomaticPosition({
    activeClip: glAutoClip, previousClip: { ...glAutoClip, id: 'z0' },
    trackedFocus: null }).y, 0.6)

  check('gl.reanchorNoClip', canvasPreviewShouldReanchorAutomaticEntry({
    automaticClip: null, startsAfterCut: true }), false)
  check('gl.reanchorAfterCut', canvasPreviewShouldReanchorAutomaticEntry({
    automaticClip: glAutoClip, startsAfterCut: true }), true)
  check('gl.reanchorNotAfterCut', canvasPreviewShouldReanchorAutomaticEntry({
    automaticClip: glAutoClip, startsAfterCut: false }), false)

  // ---------------- 暂停授权
  check('gl.frameTolerance', OVERLAY_AUTHORING_FRAME_TOLERANCE, 0.0001)
  check('gl.frameDuration60', overlayAuthoringFrameDuration(60), 1 / 60)
  check('gl.frameDurationZero', overlayAuthoringFrameDuration(0), 1)
  check('gl.firstFrameYes', overlayAuthoringClipIsOnFirstFrame({
    playbackTime: 0.01, startTime: 0, endTime: 1, frameDuration: 1 / 60 }), true)
  check('gl.firstFrameNo', overlayAuthoringClipIsOnFirstFrame({
    playbackTime: 0.02, startTime: 0, endTime: 1, frameDuration: 1 / 60 }), false)
  check('gl.firstFrameOutside', overlayAuthoringClipIsOnFirstFrame({
    playbackTime: 1.5, startTime: 0, endTime: 1, frameDuration: 1 / 60 }), false)

  const glClips = [
    { id: 'a', startTime: 0, endTime: 2 },
    { id: 'b', startTime: 0, endTime: 2 },
    { id: 'c', startTime: 5, endTime: 7 },
  ]
  const glPlanBase = {
    frameRate: 60, playbackTime: 0.005, stickerClips: glClips, mosaicClips: [],
    hasJoinedEntry: (id) => id === 'b',
  }
  check('gl.planPlaying', canvasPreviewOverlayAuthoringPlan({
    ...glPlanBase, isPlaying: true, selection: { kind: 'sticker', id: 'a' } }).action,
    'unchanged-playing')
  check('gl.planOther', canvasPreviewOverlayAuthoringPlan({
    ...glPlanBase, isPlaying: false, selection: { kind: 'other' } }).action,
    'unchanged-not-selected')
  check('gl.planMissingClip', canvasPreviewOverlayAuthoringPlan({
    ...glPlanBase, isPlaying: false, selection: { kind: 'sticker', id: 'zz' } }).action,
    'unchanged-clip-missing')
  check('gl.planLateFrame', canvasPreviewOverlayAuthoringPlan({
    ...glPlanBase, playbackTime: 0.5, isPlaying: false,
    selection: { kind: 'sticker', id: 'a' } }).action, 'unchanged-outside-first-frame')
  const glStickerPlan = canvasPreviewOverlayAuthoringPlan({
    ...glPlanBase, isPlaying: false, selection: { kind: 'sticker', id: 'a' } })
  check('gl.planClearSticker', glStickerPlan.action, 'clear-sticker-entrances')
  check('gl.planClearStickerIDs', glStickerPlan.stickerClipIDsToClear.join(','), 'a')
  check('gl.planClearStickerMosaic', glStickerPlan.mosaicClipIndexToClear, -1)

  const glMosaicClips = [{ id: 'm0', startTime: 0, endTime: 3 }, { id: 'm1', startTime: 0, endTime: 3 }]
  const glMosaicPlan = canvasPreviewOverlayAuthoringPlan({
    ...glPlanBase, mosaicClips: glMosaicClips, isPlaying: false,
    selection: { kind: 'mosaic', id: 'm1' } })
  check('gl.planClearMosaic', glMosaicPlan.action, 'clear-mosaic-transition')
  check('gl.planClearMosaicIndex', glMosaicPlan.mosaicClipIndexToClear, 1)
  check('gl.planClearMosaicStickers', glMosaicPlan.stickerClipIDsToClear.length, 0)
  check('gl.planMosaicLate', canvasPreviewOverlayAuthoringPlan({
    ...glPlanBase, mosaicClips: glMosaicClips, playbackTime: 1, isPlaying: false,
    selection: { kind: 'mosaic', id: 'm1' } }).action, 'unchanged-outside-first-frame')

  check('gl.cameraPixels', CANVAS_PREVIEW_CAMERA_SOURCE_SIZE_IS_PIXELS, true)
  check('gl.pointSceneInteractionOnly', CANVAS_PREVIEW_POINT_SCENE_IS_INTERACTION_ONLY, true)
  check('gl.layoutFields', CANVAS_PREVIEW_LAYOUT_FIELDS.length, 6)
  check('gl.layoutRasterField', CANVAS_PREVIEW_LAYOUT_FIELDS.includes('rasterFrameScene'), true)

  // ---------------- 栅格策略
  check('gs.modes', EDITOR_PREVIEW_RESOLUTION_MODES.join(','), 'low,full')
  check('gs.defaultMode', EDITOR_PREVIEW_RESOLUTION_DEFAULT, 'full')
  check('gs.labelLow', editorPreviewResolutionLabel('low'), '清晰预览')
  check('gs.labelFull', editorPreviewResolutionLabel('full'), '完整分辨率')
  check('gs.detailLow', editorPreviewResolutionDetail('low'), '播放更流畅')
  check('gs.detailFull', editorPreviewResolutionDetail('full'), '保留素材细节')
  check('gs.labelTable', EDITOR_PREVIEW_RESOLUTION_LABELS.full, '完整分辨率')
  check('gs.detailTable', EDITOR_PREVIEW_RESOLUTION_DETAILS.low, '播放更流畅')
  check('gs.textureLimit', CANVAS_PREVIEW_MAXIMUM_TEXTURE_DIMENSION, 16384)

  const gsLow = canvasPreviewRasterPixelSize({
    points: { width: 800.2, height: 600.1 }, mode: 'low' })
  check('gs.lowCeilW', gsLow.width, 801)
  check('gs.lowCeilH', gsLow.height, 601)
  const gsLowIgnoresFull = canvasPreviewRasterPixelSize({
    points: { width: 800, height: 600 }, mode: 'low',
    fullResolution: { width: 1920, height: 1080 } })
  check('gs.lowIgnoresFull', gsLowIgnoresFull.width, 800)
  const gsFull = canvasPreviewRasterPixelSize({
    points: { width: 800, height: 600 }, mode: 'full',
    fullResolution: { width: 1920, height: 1080 } })
  check('gs.fullW', gsFull.width, 1920)
  check('gs.fullH', gsFull.height, 1080)
  check('gs.fullNoResolution', canvasPreviewRasterPixelSize({
    points: { width: 800, height: 600 }, mode: 'full', fullResolution: null }).width, 800)
  check('gs.fullZeroWidth', canvasPreviewRasterPixelSize({
    points: { width: 800, height: 600 }, mode: 'full',
    fullResolution: { width: 0, height: 1080 } }).width, 800)
  check('gs.fullNaN', canvasPreviewRasterPixelSize({
    points: { width: 800, height: 600 }, mode: 'full',
    fullResolution: { width: Number.NaN, height: 1080 } }).width, 800)
  check('gs.fullTinyClamped', canvasPreviewRasterPixelSize({
    points: { width: 800, height: 600 }, mode: 'full',
    fullResolution: { width: 0.5, height: 0.5 } }).width, 2)
  check('gs.defaultIsFull', canvasPreviewRasterPixelSize({
    points: { width: 10, height: 10 },
    fullResolution: { width: 100, height: 50 } }).width, 100)
  check('gs.displayScaleIgnored', canvasPreviewRasterPixelSize({
    points: { width: 800, height: 600 }, displayScale: 2, mode: 'low' }).width, 800)

  const gsDrawable = canvasPreviewDrawablePixelSize({
    rasterCanvasSize: { width: 1920, height: 1080 } })
  check('gs.drawableW', gsDrawable.width, 1920)
  check('gs.drawableH', gsDrawable.height, 1080)
  const gsClamped = canvasPreviewDrawablePixelSize({
    rasterCanvasSize: { width: 20000, height: 1000 } })
  check('gs.drawableClampedW', gsClamped.width, 16384)
  check('gs.drawableClampedH', gsClamped.height, 819)
  const gsTinyDrawable = canvasPreviewDrawablePixelSize({
    rasterCanvasSize: { width: 1, height: 1 } })
  check('gs.drawableFloorW', gsTinyDrawable.width, 2)
  check('gs.drawableFloorH', gsTinyDrawable.height, 2)
  const gsCustomLimit = canvasPreviewDrawablePixelSize({
    rasterCanvasSize: { width: 1000, height: 500 }, maximumTextureDimension: 100 })
  check('gs.drawableCustomLimitW', gsCustomLimit.width, 100)
  check('gs.drawableCustomLimitH', gsCustomLimit.height, 50)

  check('gs.overlaysHiddenWhilePlaying', canvasPreviewShowsEditingOverlays(true), false)
  check('gs.overlaysShownPaused', canvasPreviewShowsEditingOverlays(false), true)
  check('gs.trackTransformWithoutComposition', pausedPreviewFrameAppliesTrackTransform(false), true)
  check('gs.trackTransformWithComposition', pausedPreviewFrameAppliesTrackTransform(true), false)
  check('gs.timeTolerance', PAUSED_PREVIEW_FRAME_TIME_TOLERANCE, 0)
  check('gs.cadence', CANVAS_PREVIEW_PLAYBACK_CADENCE_FPS, 60)
  check('gs.sampleDown', canvasPreviewPlaybackSampleTime(0.008), 0)
  check('gs.sampleUp', canvasPreviewPlaybackSampleTime(0.01), 1 / 60)
  check('gs.sampleNaN', canvasPreviewPlaybackSampleTime(Number.NaN), 0)
  check('gs.sampleNegative', canvasPreviewPlaybackSampleTime(-1), 0)
  check('gs.sampleExact', canvasPreviewPlaybackSampleTime(1), 1)
  check('gs.frameSampleExact', canvasPreviewFrameSampleTime('exact', 0.008), 0.008)
  check('gs.frameSamplePlayback', canvasPreviewFrameSampleTime('playback', 0.01), 1 / 60)
  check('gs.evaluationFields', CANVAS_PLAYBACK_EVALUATION_FIELDS.length, 14)
  check('gs.reusesScene', canvasPreviewReusesEvaluatedScene(), true)
  check('gs.assetTransferable', immutablePreviewAssetIsTransferable({ hasAsset: true }), true)

  // ---------------- 线性虚化：常量
  check('lf.minimumDrag', LINEAR_FOCUS_MINIMUM_DRAG, 2)
  check('lf.handleSize', LINEAR_FOCUS_HANDLE_SIZE, 28)
  check('lf.edgeInset', LINEAR_FOCUS_HANDLE_EDGE_INSET, 18)
  check('lf.rotationFactor', LINEAR_FOCUS_ROTATION_HANDLE_FACTOR, 0.36)
  check('lf.featherDash', LINEAR_FOCUS_FEATHER_DASH.join(','), '4,6')
  check('lf.guideWidth', LINEAR_FOCUS_GUIDE_WIDTH, 1)
  check('lf.guideActiveWidth', LINEAR_FOCUS_GUIDE_ACTIVE_WIDTH, 1.5)
  check('lf.hitWidth', LINEAR_FOCUS_HIT_WIDTH, 10)
  check('lf.shadowAlpha', LINEAR_FOCUS_SHADOW_ALPHA, 0.38)
  check('lf.lineAlpha', LINEAR_FOCUS_LINE_ALPHA, 0.8)
  check('lf.idleAlpha', LINEAR_FOCUS_HANDLE_IDLE_ALPHA, 0.65)
  check('lf.parallelEpsilon', LINEAR_FOCUS_PARALLEL_EPSILON, 0.00001)

  // ---------------- 线性虚化：源平面
  const lfPlane = linearFocusPlane({
    crop: { x: 0, y: 0, width: 1, height: 1 }, sourceAspect: 16 / 9,
    baseRect: { x: 0, y: 0, width: 1600, height: 900 },
    finalRect: { x: 0, y: 0, width: 1600, height: 900 },
  })
  check('lf.planeWidth', lfPlane.width, 1600)
  check('lf.planeHeight', lfPlane.height, 900)
  check('lf.planeX', lfPlane.x, 0)
  const lfPlaneSquare = linearFocusPlane({
    crop: { x: 0, y: 0, width: 1, height: 1 }, sourceAspect: 1,
    baseRect: { x: 0, y: 0, width: 1600, height: 900 },
    finalRect: { x: 0, y: 0, width: 1600, height: 900 },
  })
  check('lf.planeSquareWidth', lfPlaneSquare.width, 900)
  check('lf.planeSquareX', lfPlaneSquare.x, 350)
  check('lf.shortEdge', linearFocusShortEdge({ x: 0, y: 0, width: 100, height: 40 }), 40)

  const lfCenterPoint = linearFocusCenter({
    effect: { center: { x: 0.25, y: 0.75 } },
    plane: { x: 0, y: 0, width: 100, height: 100 },
    crop: { x: 0, y: 0, width: 1, height: 1 },
  })
  check('lf.centerX', lfCenterPoint.x, 25)
  check('lf.centerY', lfCenterPoint.y, 75)
  const lfCenterCrop = linearFocusCenter({
    effect: { center: { x: 0.5, y: 0.5 } },
    plane: { x: 0, y: 0, width: 100, height: 100 },
    crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
  })
  check('lf.centerCropX', lfCenterCrop.x, 50)
  check('lf.centerCropMissing', linearFocusCenter({
    effect: { center: { x: 0.5, y: 0.5 } },
    plane: { x: 0, y: 0, width: 100, height: 100 },
    crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
  }).x, 0)

  const lfTan0 = linearFocusTangent(0)
  check('lf.tangentX', lfTan0.x, 1)
  check('lf.tangentY', lfTan0.y, 0)
  const lfTan90 = linearFocusTangent(90)
  check('lf.tangent90X', lfTan90.x, 0)
  check('lf.tangent90Y', lfTan90.y, 1)
  check('lf.tangentNull', linearFocusTangent(null).x, 1)
  check('lf.normalX', linearFocusNormal({ x: 1, y: 0 }).x, 0)
  check('lf.normalY', linearFocusNormal({ x: 1, y: 0 }).y, 1)
  check('lf.normalFlip', linearFocusNormal({ x: 0, y: 1 }).x, -1)
  check('lf.offsetX', linearFocusOffset({ x: 0, y: 0 }, { x: 1, y: 0 }, 5).x, 5)

  check('lf.projectedAngleAlongX', linearFocusProjectedAngle({
    point: { x: 10, y: 20 }, tangent: { x: 1, y: 0 }, project: (p) => p }), 0)
  check('lf.projectedAngleAlongY', linearFocusProjectedAngle({
    point: { x: 10, y: 20 }, tangent: { x: 0, y: 1 }, project: (p) => p }), 90)
  check('lf.projectedAngleScaled', linearFocusProjectedAngle({
    point: { x: 0, y: 0 }, tangent: { x: 1, y: 1 }, project: (p) => ({ x: p.x, y: p.y * 2 }) }), 63.43494882292201)

  const lfMetrics = linearFocusBandMetrics({
    effect: { size: 0.5, softness: 0.2 }, shortEdge: 100 })
  check('lf.radius', lfMetrics.radius, 25)
  check('lf.feather', lfMetrics.feather, 8)
  check('lf.featherFloor', linearFocusBandMetrics({
    effect: { size: 0.5, softness: 0 }, shortEdge: 100 }).feather, 1)

  const lfGuides = linearFocusGuidePoints({
    center: { x: 0, y: 0 }, normal: { x: 0, y: 1 }, radius: 10, feather: 5 })
  check('lf.guideCount', lfGuides.length, 2)
  check('lf.guideNegInner', lfGuides[0].inner.y, -10)
  check('lf.guideNegOuter', lfGuides[0].outer.y, -15)
  check('lf.guidePosInner', lfGuides[1].inner.y, 10)
  check('lf.guidePosOuter', lfGuides[1].outer.y, 15)
  check('lf.rotationHandlePoint', linearFocusRotationHandlePoint({
    center: { x: 0, y: 0 }, tangent: { x: 1, y: 0 }, shortEdge: 100 }).x, 36)

  const lfHandleIn = linearFocusHandlePoint({ point: { x: 5, y: 5 }, canvasSize: { width: 800, height: 600 } })
  check('lf.handleClampMinX', lfHandleIn.x, 18)
  check('lf.handleClampMinY', lfHandleIn.y, 18)
  const lfHandleOut = linearFocusHandlePoint({ point: { x: 790, y: 590 }, canvasSize: { width: 800, height: 600 } })
  check('lf.handleClampMaxX', lfHandleOut.x, 782)
  check('lf.handleClampMaxY', lfHandleOut.y, 582)
  check('lf.handleTinyCanvas', linearFocusHandlePoint({
    point: { x: 5, y: 5 }, canvasSize: { width: 30, height: 30 } }).x, 18)

  // ---------------- 线性虚化：裁剪
  const lfSquare = [
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
  ]
  const lfClipped = clipPolygonByHalfPlane({
    vertices: lfSquare, center: { x: 5, y: 5 }, normal: { x: 1, y: 0 },
    radius: 2, side: 1 })
  check('lf.clipCount', lfClipped.length, 4)
  check('lf.clipMaxX', Math.max(...lfClipped.map((p) => p.x)), 7)
  const lfClippedBoth = clipPolygonByHalfPlane({
    vertices: lfClipped, center: { x: 5, y: 5 }, normal: { x: 1, y: 0 },
    radius: 2, side: -1 })
  check('lf.clipBothCount', lfClippedBoth.length, 4)
  check('lf.clipBothMinX', Math.min(...lfClippedBoth.map((p) => p.x)), 3)
  check('lf.clipEmptyInput', clipPolygonByHalfPlane({
    vertices: [], center: { x: 0, y: 0 }, normal: { x: 1, y: 0 }, radius: 1, side: 1 }).length, 0)

  check('lf.bandNoProjector', linearFocusClearBandVertices({
    plane: { x: 0, y: 0, width: 10, height: 10 }, center: { x: 5, y: 5 },
    normal: { x: 1, y: 0 }, radius: 2, hasProjector: false }).length, 0)
  check('lf.bandZeroPlane', linearFocusClearBandVertices({
    plane: { x: 0, y: 0, width: 0, height: 10 }, center: { x: 5, y: 5 },
    normal: { x: 1, y: 0 }, radius: 2, hasProjector: true }).length, 0)
  check('lf.bandCoversAll', linearFocusClearBandVertices({
    plane: { x: 0, y: 0, width: 10, height: 10 }, center: { x: 5, y: 5 },
    normal: { x: 1, y: 0 }, radius: 50, hasProjector: true }).length, 4)
  check('lf.bandMissesAll', linearFocusClearBandVertices({
    plane: { x: 0, y: 0, width: 10, height: 10 }, center: { x: 100, y: 100 },
    normal: { x: 1, y: 0 }, radius: 2, hasProjector: true }).length, 0)

  const lfLine = linearFocusLineClip({
    point: { x: 50, y: 50 }, tangent: { x: 1, y: 0 },
    plane: { x: 0, y: 0, width: 100, height: 100 } })
  check('lf.lineLower', lfLine.lower, -50)
  check('lf.lineUpper', lfLine.upper, 50)
  const lfLineOffset = linearFocusLineClip({
    point: { x: 150, y: 50 }, tangent: { x: 1, y: 0 },
    plane: { x: 0, y: 0, width: 100, height: 100 } })
  check('lf.lineOffsetLower', lfLineOffset.lower, -150)
  check('lf.lineOffsetUpper', lfLineOffset.upper, -50)
  check('lf.lineParallelOutside', linearFocusLineClip({
    point: { x: 150, y: 50 }, tangent: { x: 0, y: 1 },
    plane: { x: 0, y: 0, width: 100, height: 100 } }), null)
  check('lf.lineVerticalOutside', linearFocusLineClip({
    point: { x: 50, y: 150 }, tangent: { x: 1, y: 0 },
    plane: { x: 0, y: 0, width: 100, height: 100 } }), null)

  // ---------------- 线性虚化：拖拽
  check('lf.dragAccepted', linearFocusDragAccepted({
    selectionIsOwnClip: true, hasInteractionID: true, interactionIDMatches: true }), true)
  check('lf.dragWrongSelection', linearFocusDragAccepted({
    selectionIsOwnClip: false, hasInteractionID: true, interactionIDMatches: true }), false)
  check('lf.dragNoInteraction', linearFocusDragAccepted({
    selectionIsOwnClip: true, hasInteractionID: false, interactionIDMatches: false }), false)
  check('lf.dragStolenInteraction', linearFocusDragAccepted({
    selectionIsOwnClip: true, hasInteractionID: true, interactionIDMatches: false }), false)

  check('lf.normalDeltaAlongNormal', linearFocusNormalDelta({
    delta: { x: 3, y: 4 }, tangent: { x: 1, y: 0 } }), 4)
  check('lf.normalDeltaAlongTangent', linearFocusNormalDelta({
    delta: { x: 3, y: 4 }, tangent: { x: 0, y: 1 } }), -3)

  const lfDragBase = {
    delta: { x: 10, y: 20 }, normalDelta: 10,
    plane: { x: 0, y: 0, width: 100, height: 200 },
    crop: { x: 0, y: 0, width: 1, height: 1 },
    shortEdge: 100, startAngle: 0, currentAngle: 0,
  }
  const lfPos = linearFocusDragResult({
    ...lfDragBase, handle: { kind: 'position' },
    effect: { center: { x: 0.5, y: 0.5 }, size: 0.5, softness: 0.5 } })
  check('lf.dragPosKind', lfPos.kind, 'center')
  check('lf.dragPosX', lfPos.center.x, 0.6)
  check('lf.dragPosY', lfPos.center.y, 0.6)
  const lfPosClamped = linearFocusDragResult({
    ...lfDragBase, delta: { x: 1000, y: -1000 }, handle: { kind: 'position' },
    effect: { center: { x: 0.5, y: 0.5 }, size: 0.5, softness: 0.5 } })
  check('lf.dragPosClampMax', lfPosClamped.center.x, 1)
  check('lf.dragPosClampMin', lfPosClamped.center.y, 0)

  const lfAngle = linearFocusDragResult({
    ...lfDragBase, handle: { kind: 'direction' },
    startAngle: 0, currentAngle: Math.PI / 2,
    effect: { center: { x: 0.5, y: 0.5 }, angleDegrees: 350, size: 0.5, softness: 0.5 } })
  check('lf.dragAngleKind', lfAngle.kind, 'angle')
  check('lf.dragAngleWrapped', lfAngle.angleDegrees, 80)
  const lfAngleBack = linearFocusDragResult({
    ...lfDragBase, handle: { kind: 'direction' },
    startAngle: 0, currentAngle: (3 * Math.PI) / 2,
    effect: { center: { x: 0.5, y: 0.5 }, angleDegrees: 350, size: 0.5, softness: 0.5 } })
  check('lf.dragAngleShortest', lfAngleBack.angleDegrees, 260)

  const lfSize = linearFocusDragResult({
    ...lfDragBase, handle: { kind: 'region', side: 1 },
    effect: { center: { x: 0.5, y: 0.5 }, size: 0.5, softness: 0.5 } })
  check('lf.dragSizeKind', lfSize.kind, 'size')
  check('lf.dragSizeGrow', lfSize.size, 0.7)
  const lfSizeShrink = linearFocusDragResult({
    ...lfDragBase, handle: { kind: 'region', side: -1 },
    effect: { center: { x: 0.5, y: 0.5 }, size: 0.5, softness: 0.5 } })
  check('lf.dragSizeShrink', lfSizeShrink.size, 0.3)
  check('lf.dragSizeClamp', linearFocusDragResult({
    ...lfDragBase, normalDelta: 1000, handle: { kind: 'region', side: 1 },
    effect: { center: { x: 0.5, y: 0.5 }, size: 0.5, softness: 0.5 } }).size, 1)
  check('lf.dragSizeFloor', linearFocusDragResult({
    ...lfDragBase, normalDelta: -1000, handle: { kind: 'region', side: 1 },
    effect: { center: { x: 0.5, y: 0.5 }, size: 0.5, softness: 0.5 } }).size, 0.1)

  const lfFeather = linearFocusDragResult({
    ...lfDragBase, handle: { kind: 'feather', side: 1 },
    effect: { center: { x: 0.5, y: 0.5 }, size: 0.5, softness: 0.5 } })
  check('lf.dragFeatherKind', lfFeather.kind, 'softness')
  check('lf.dragFeatherGrow', lfFeather.softness, 0.75)
  const lfFeatherShrink = linearFocusDragResult({
    ...lfDragBase, handle: { kind: 'feather', side: -1 },
    effect: { center: { x: 0.5, y: 0.5 }, size: 0.5, softness: 0.5 } })
  check('lf.dragFeatherShrink', lfFeatherShrink.softness, 0.25)

  check('lf.suppressAnimation', linearFocusSuppressesImplicitAnimation(), true)
  check('lf.dropNoOwned', linearFocusShouldDropOwnedInteraction({
    ownedInteractionID: null, currentInteractionID: 'a' }), false)
  check('lf.dropChanged', linearFocusShouldDropOwnedInteraction({
    ownedInteractionID: 'a', currentInteractionID: 'b' }), true)
  check('lf.dropSame', linearFocusShouldDropOwnedInteraction({
    ownedInteractionID: 'a', currentInteractionID: 'a' }), false)
  check('lf.helpPosition', LINEAR_FOCUS_HELP_POSITION, '拖动清晰区域移动位置')
  check('lf.helpRegion', LINEAR_FOCUS_HELP_REGION, '拖动实线调整清晰区域')
  check('lf.helpFeather', LINEAR_FOCUS_HELP_FEATHER, '拖动虚线调整羽化范围')
  check('lf.titlePosition', LINEAR_FOCUS_TITLE_POSITION, '移动清晰带')
  check('lf.titleDirection', LINEAR_FOCUS_TITLE_DIRECTION, '旋转清晰带')
  check('lf.commitAction', LINEAR_FOCUS_COMMIT_ACTION, '调整线性虚化')

  // ---------------- 叠加层渲染
  check('ov.progressFloor', OVERLAY_TRANSITION_MINIMUM_PROGRESS, 0.001)
  check('ov.blurBase', MOSAIC_BLUR_BASE_RADIUS, 4)
  check('ov.blurIntensity', MOSAIC_BLUR_INTENSITY_RADIUS, 44)
  check('ov.sampleExpansion', MOSAIC_SAMPLE_EXPANSION_FACTOR, 3)
  check('ov.minRectEdge', OVERLAY_MINIMUM_RECT_EDGE, 1)
  check('ov.minStickerWidth', OVERLAY_MINIMUM_STICKER_WIDTH, 2)
  check('ov.designWidth', OVERLAY_DESIGN_REFERENCE_WIDTH, 1920)
  check('ov.minBorderWidth', OVERLAY_MINIMUM_BORDER_WIDTH, 0.5)
  check('ov.shadowFloor', OVERLAY_SHADOW_MINIMUM_OPACITY, 0.001)
  check('ov.rotationFloor', OVERLAY_ROTATION_MINIMUM_RADIANS, 0.0001)
  check('ov.opacityCeiling', OVERLAY_OPACITY_MAXIMUM, 0.999)

  check('ov.blurSkipOtherStyle', mosaicBlurShouldApply({
    style: 'pixelate', transitionProgress: 1 }), false)
  check('ov.blurSkipTinyProgress', mosaicBlurShouldApply({
    style: 'blur', transitionProgress: 0.0005 }), false)
  check('ov.blurApply', mosaicBlurShouldApply({
    style: 'blur', transitionProgress: 0.01 }), true)

  const ovExtent = { x: 0, y: 0, width: 100, height: 200 }
  const ovRect = mosaicBlurRect({
    extent: ovExtent, sourceRect: { x: 0, y: 0, width: 0.5, height: 0.5 } })
  check('ov.mosaicRectX', ovRect.x, 0)
  check('ov.mosaicRectYFlipped', ovRect.y, 100)
  check('ov.mosaicRectW', ovRect.width, 50)
  check('ov.mosaicRectH', ovRect.height, 100)
  const ovRect2 = mosaicBlurRect({
    extent: { x: 0, y: 0, width: 100, height: 200 },
    sourceRect: { x: 0.2, y: 0.3, width: 0.4, height: 0.4 } })
  check('ov.mosaicRect2X', ovRect2.x, 20)
  check('ov.mosaicRect2Y', ovRect2.y, 60)
  check('ov.mosaicRect2W', ovRect2.width, 40)
  check('ov.mosaicRect2H', ovRect2.height, 80)
  const ovRectClipped = mosaicBlurRect({
    extent: { x: 0, y: 0, width: 100, height: 100 },
    sourceRect: { x: 0.9, y: 0.9, width: 0.5, height: 0.5 } })
  check('ov.mosaicRectClippedX', ovRectClipped.x, 90)
  check('ov.mosaicRectClippedY', ovRectClipped.y, 0)
  check('ov.mosaicRectClippedW', ovRectClipped.width, 10)
  check('ov.mosaicRectTooSmall', mosaicBlurRect({
    extent: { x: 0, y: 0, width: 100, height: 100 },
    sourceRect: { x: 0.999, y: 0, width: 0.001, height: 1 } }), null)

  check('ov.blurRadiusMin', mosaicBlurRadius({ intensity: 0, transitionProgress: 1 }), 4)
  check('ov.blurRadiusMax', mosaicBlurRadius({ intensity: 1, transitionProgress: 1 }), 48)
  check('ov.blurRadiusHalf', mosaicBlurRadius({ intensity: 0.5, transitionProgress: 0.5 }), 13)

  const ovSample = mosaicSampleRect({
    rect: { x: 10, y: 10, width: 20, height: 20 }, radius: 2,
    extent: { x: 0, y: 0, width: 100, height: 100 } })
  check('ov.sampleX', ovSample.x, 4)
  check('ov.sampleW', ovSample.width, 32)
  const ovSampleClamped = mosaicSampleRect({
    rect: { x: 10, y: 10, width: 20, height: 20 }, radius: 20,
    extent: { x: 0, y: 0, width: 100, height: 100 } })
  check('ov.sampleClampedW', ovSampleClamped.width, 90)
  check('ov.cornerRadius', mosaicCornerRadius({
    rect: { x: 0, y: 0, width: 100, height: 40 }, cornerRadius: 0.5 }), 20)

  const ovSticker = stickerTargetRect({
    canvasRect: { width: 1920, height: 1080 },
    position: { x: 0.5, y: 0.5 }, offset: { x: 0, y: 0 },
    width: 0.25, scale: 1, sourceSize: { width: 400, height: 200 } })
  check('ov.stickerW', ovSticker.width, 480)
  check('ov.stickerH', ovSticker.height, 240)
  check('ov.stickerX', ovSticker.x, 720)
  check('ov.stickerY', ovSticker.y, 420)
  const ovStickerOffset = stickerTargetRect({
    canvasRect: { width: 1920, height: 1080 },
    position: { x: 0.5, y: 0.5 }, offset: { x: 0.1, y: -0.1 },
    width: 0.25, scale: 1, sourceSize: { width: 400, height: 200 } })
  check('ov.stickerOffsetX', ovStickerOffset.x, 912)
  check('ov.stickerOffsetY', ovStickerOffset.y, 528)
  check('ov.stickerMinWidth', stickerTargetRect({
    canvasRect: { width: 1920, height: 1080 },
    position: { x: 0.5, y: 0.5 }, offset: { x: 0, y: 0 },
    width: 0, scale: 1, sourceSize: { width: 400, height: 200 } }).width, 2)

  check('ov.cornerRadiusScaled', stickerCornerRadius({
    cornerRadius: 20, width: 960, height: 540 }), 10)
  check('ov.cornerRadiusShortEdge', stickerCornerRadius({
    cornerRadius: 200, width: 960, height: 100 }), 50)
  check('ov.cornerRadiusNegative', stickerCornerRadius({
    cornerRadius: -5, width: 960, height: 540 }), 0)
  check('ov.borderWidthFloor', stickerBorderWidth({ borderWidth: 0, canvasWidth: 1920 }), 0.5)
  check('ov.borderWidthScaled', stickerBorderWidth({ borderWidth: 2, canvasWidth: 1920 }), 2)
  check('ov.borderWidthHalfCanvas', stickerBorderWidth({ borderWidth: 1, canvasWidth: 960 }), 0.5)
  check('ov.outerCorner', stickerOuterCornerRadius({ cornerRadius: 10, borderWidth: 2 }), 12)
  check('ov.shadowRadius', stickerShadowRadius({ shadowRadius: 8, canvasWidth: 1920 }), 8)
  check('ov.shadowRadiusHalf', stickerShadowRadius({ shadowRadius: 8, canvasWidth: 960 }), 4)
  const ovShadowOffset = stickerShadowTranslation({ offset: { x: 4, y: 6 }, canvasWidth: 1920 })
  check('ov.shadowOffsetX', ovShadowOffset.x, 4)
  check('ov.shadowOffsetYFlipped', ovShadowOffset.y, -6)
  check('ov.shadowSkip', stickerShadowShouldApply(0.001), false)
  check('ov.shadowApply', stickerShadowShouldApply(0.0015), true)
  check('ov.rotationSkip', stickerRotationApplies(0.00005), false)
  check('ov.rotationApply', stickerRotationApplies(0.001), true)
  check('ov.rotationSignFlipped', stickerRotationCoreImageRadians(0.5), -0.5)
  check('ov.opacitySkip', stickerOpacityApplies(0.999), false)
  check('ov.opacityApply', stickerOpacityApplies(0.5), true)
  const ovVec = stickerOpacityVector(0.4)
  check('ov.opacityVectorW', ovVec.w, 0.4)
  check('ov.opacityVectorX', ovVec.x, 0)

  const ovClip = overlayClippedExtent({
    canvasRect: { x: 0, y: 0, width: 100, height: 100 },
    maskExtent: { x: 50, y: 50, width: 100, height: 100 } })
  check('ov.clipX', ovClip.x, 50)
  check('ov.clipW', ovClip.width, 50)
  check('ov.clipNoMask', overlayClippedExtent({
    canvasRect: { x: 0, y: 0, width: 100, height: 100 }, maskExtent: null }), null)
  check('ov.clipDisjoint', overlayClippedExtent({
    canvasRect: { x: 0, y: 0, width: 10, height: 10 },
    maskExtent: { x: 50, y: 50, width: 10, height: 10 } }), null)
  check('ov.normalizeX', overlayNormalizingTranslation({ x: 10, y: 20, width: 1, height: 1 }).x, -10)
  check('ov.normalizeY', overlayNormalizingTranslation({ x: 10, y: 20, width: 1, height: 1 }).y, -20)
  check('ov.excludesSpotlight', OVERLAY_RENDERER_EXCLUDES_SPOTLIGHT, true)
  check('ov.intersectOverlap', intersectRects(
    { x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }).width, 5)
  check('ov.intersectTouching', intersectRects(
    { x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }), null)
  check('ov.insetPositive', insetRect({ x: 0, y: 0, width: 10, height: 10 }, 2).width, 6)
  check('ov.insetNegative', insetRect({ x: 10, y: 10, width: 10, height: 10 }, -2).x, 8)

  // ---------------- 键盘焦点滚动
  check('kf.duration', KEYBOARD_FOCUS_SCROLL_DURATION, 0.16)
  check('kf.defaultEnabled', KEYBOARD_FOCUS_SCROLL_DEFAULT_ENABLED, false)
  check('kf.requestNoTarget', keyboardFocusScrollRequestAccepted({
    target: null, viewportWidth: 100, viewportHeight: 100 }), false)
  check('kf.requestZeroViewport', keyboardFocusScrollRequestAccepted({
    target: 'a', viewportWidth: 0, viewportHeight: 100 }), false)
  check('kf.requestAccepted', keyboardFocusScrollRequestAccepted({
    target: 'a', viewportWidth: 100, viewportHeight: 100 }), true)
  const kfAnim = keyboardFocusScrollAnimation(false)
  check('kf.animEasing', kfAnim.easing, 'ease-out')
  check('kf.animDuration', kfAnim.duration, 0.16)
  check('kf.animReduced', keyboardFocusScrollAnimation(true), null)

  check('kf.rememberFlipped', scrollRememberedOffset({
    isFlipped: true, viewportMinY: 100, viewportMaxY: 500,
    documentMinY: 0, documentMaxY: 1000 }), 100)
  check('kf.rememberUnflipped', scrollRememberedOffset({
    isFlipped: false, viewportMinY: 0, viewportMaxY: 900,
    documentMinY: 0, documentMaxY: 1000 }), 100)
  check('kf.rememberClamped', scrollRememberedOffset({
    isFlipped: false, viewportMinY: 0, viewportMaxY: 900,
    documentMinY: 0, documentMaxY: 500 }), 0)

  check('kf.restoreFits', scrollRestoreOffset({
    topOffset: 300, documentHeight: 1000, clipHeight: 400 }), 300)
  check('kf.restoreClamped', scrollRestoreOffset({
    topOffset: 800, documentHeight: 1000, clipHeight: 400 }), 600)
  check('kf.restoreShortDoc', scrollRestoreOffset({
    topOffset: 800, documentHeight: 300, clipHeight: 400 }), 0)

  check('kf.restoreYFlipped', scrollRestoreY({
    isFlipped: true, documentMinY: 0, documentMaxY: 1000,
    clipHeight: 400, offset: 300 }), 300)
  check('kf.restoreYUnflipped', scrollRestoreY({
    isFlipped: false, documentMinY: 0, documentMaxY: 1000,
    clipHeight: 400, offset: 300 }), 300)
  check('kf.restoreYScaled', scrollRestoreY({
    isFlipped: true, documentMinY: 50, documentMaxY: 1050,
    clipHeight: 400, offset: 300 }), 350)

  check('kf.scheduleOk', scrollRestoreCanSchedule({
    needsRestore: true, restoreIsScheduled: false }), true)
  check('kf.scheduleBusy', scrollRestoreCanSchedule({
    needsRestore: true, restoreIsScheduled: true }), false)
  check('kf.scheduleNotNeeded', scrollRestoreCanSchedule({
    needsRestore: false, restoreIsScheduled: false }), false)
  check('kf.readyZeroClip', scrollRestoreIsReady({ clipHeight: 0, documentHeight: 100 }), false)
  check('kf.readyOk', scrollRestoreIsReady({ clipHeight: 1, documentHeight: 1 }), true)

  check('kf.rememberBlockedByRestore', scrollRememberCanRun({
    needsRestore: true, hasPosition: true, hasScrollView: true, hasDocumentView: true }), false)
  check('kf.rememberOk', scrollRememberCanRun({
    needsRestore: false, hasPosition: true, hasScrollView: true, hasDocumentView: true }), true)
  check('kf.rememberNoPosition', scrollRememberCanRun({
    needsRestore: false, hasPosition: false, hasScrollView: true, hasDocumentView: true }), false)

  check('kf.targetMechanismOff', keyboardFocusScrollTargetValue({
    isScrollEnabled: false, isFocused: true, showsKeyboardFocus: true, isEnabled: true }),
    'mechanism-off')
  check('kf.targetRegistered', keyboardFocusScrollTargetValue({
    isScrollEnabled: true, isFocused: true, showsKeyboardFocus: true, isEnabled: true }),
    'registered')
  check('kf.targetNoFocusRing', keyboardFocusScrollTargetValue({
    isScrollEnabled: true, isFocused: true, showsKeyboardFocus: false, isEnabled: true }),
    'not-registered')
  check('kf.targetDisabled', keyboardFocusScrollTargetValue({
    isScrollEnabled: true, isFocused: true, showsKeyboardFocus: true, isEnabled: false }),
    'not-registered')

  check('kf.reduceOverrides', keyboardFocusScrollPreferenceReduce('a', 'b'), 'b')
  check('kf.reduceKeeps', keyboardFocusScrollPreferenceReduce('a', null), 'a')
  check('kf.reduceEmpty', keyboardFocusScrollPreferenceReduce(null, null), null)
  check('kf.noHitTesting', scrollObserverAcceptsHitTesting(), false)
  check('kf.configureSame', scrollBridgeConfigureStep({ samePosition: true }), 'connect-only')
  check('kf.configureChanged', scrollBridgeConfigureStep({ samePosition: false }),
    'reconnect-and-restore')
  check('kf.reattachFresh', scrollBridgeNeedsReattach({
    currentScrollViewAttached: false, resolvedScrollViewChanged: false }), true)
  check('kf.reattachChanged', scrollBridgeNeedsReattach({
    currentScrollViewAttached: true, resolvedScrollViewChanged: true }), true)
  check('kf.reattachStable', scrollBridgeNeedsReattach({
    currentScrollViewAttached: true, resolvedScrollViewChanged: false }), false)

  {
    const memory = new AppScrollPositionMemory()
    check('kf.memoryEmpty', memory.slotCount, 0)
    const slotA = memory.position('a')
    check('kf.memoryCreates', slotA.topOffset, 0)
    check('kf.memorySlots', memory.slotCount, 1)
    check('kf.memorySameReference', memory.position('a') === slotA, true)
    slotA.topOffset = 40
    check('kf.memoryOffsets', memory.offsets().a, 40)
    memory.position('b')
    check('kf.memoryTwoSlots', memory.slotCount, 2)
    check('kf.memoryIndependent', memory.offsets().b, 0)
  }

  // ---------------- 拖拽读数
  check('df.snapAngles', CANVAS_MANIPULATION_SNAP_ANGLES.join(','), '-180,-90,0,90,180')
  check('df.snapTolerance', CANVAS_MANIPULATION_SNAP_TOLERANCE, 0.001)
  check('df.flipThreshold', CANVAS_MANIPULATION_READOUT_FLIP_THRESHOLD, 0.65)
  check('df.edgeInset', CANVAS_MANIPULATION_READOUT_EDGE_INSET, 22)
  check('df.readoutHeight', CANVAS_MANIPULATION_READOUT_HEIGHT, 32)
  check('df.readoutCorner', CANVAS_MANIPULATION_READOUT_CORNER_RADIUS, 9)
  check('df.readoutPadding', CANVAS_MANIPULATION_READOUT_HORIZONTAL_PADDING, 12)
  check('df.readoutSpacing', CANVAS_MANIPULATION_READOUT_SPACING, 7)
  check('df.dividerWidth', CANVAS_MANIPULATION_READOUT_DIVIDER_WIDTH, 1)
  check('df.dividerHeight', CANVAS_MANIPULATION_READOUT_DIVIDER_HEIGHT, 13)
  check('df.fontSize', CANVAS_MANIPULATION_READOUT_FONT_SIZE, 12)
  check('df.borderWidth', CANVAS_MANIPULATION_READOUT_BORDER_WIDTH, 0.75)
  check('df.shadowOpacity', CANVAS_MANIPULATION_READOUT_SHADOW_OPACITY, 0.25)
  check('df.shadowRadius', CANVAS_MANIPULATION_READOUT_SHADOW_RADIUS, 6)
  check('df.shadowY', CANVAS_MANIPULATION_READOUT_SHADOW_OFFSET_Y, 2)
  check('df.background', CANVAS_MANIPULATION_READOUT_BACKGROUND.join(','), '0.11,0.12,0.13')
  check('df.backgroundAlpha', CANVAS_MANIPULATION_READOUT_BACKGROUND_ALPHA, 0.96)
  check('df.titleAlpha', CANVAS_MANIPULATION_TITLE_ALPHA, 0.82)
  check('df.dividerAlpha', CANVAS_MANIPULATION_DIVIDER_ALPHA, 0.25)
  check('df.dotSize', CANVAS_SNAP_DOT_SIZE, 7)
  check('df.dotBorder', CANVAS_SNAP_DOT_BORDER_WIDTH, 1.25)
  check('df.dotShadowOpacity', CANVAS_SNAP_DOT_SHADOW_OPACITY, 0.38)
  check('df.dotShadowRadius', CANVAS_SNAP_DOT_SHADOW_RADIUS, 4)
  check('df.guideWidth', CANVAS_SNAP_GUIDE_WIDTH, 1)
  check('df.guideDash', CANVAS_SNAP_GUIDE_DASH.join(','), '3,3')
  check('df.guideAlpha', CANVAS_SNAP_GUIDE_ALPHA, 0.88)

  const dfFlags = (over = {}) => ({
    screenScaleOrigin: false, screenScaleSelection: null,
    screenDragOrigin: false, screenDragSelection: null,
    cameraSizeOrigin: false, cameraSizeSelection: null,
    cameraDragOrigin: false, cameraDragSelection: null,
    stickerRotationID: null, overlayResizeSelection: null, overlayDragSelection: null,
    mosaicDragOrResizeActive: false, interactionSelection: null,
    ...over,
  })
  check('df.noManipulation', canvasManipulationDirectSelection(dfFlags()), null)
  check('df.screenScaleWins', canvasManipulationDirectSelection(dfFlags({
    screenScaleOrigin: true, screenScaleSelection: 'screen',
    screenDragOrigin: true, screenDragSelection: 'drag' })), 'screen')
  check('df.screenDrag', canvasManipulationDirectSelection(dfFlags({
    screenDragOrigin: true, screenDragSelection: 'drag' })), 'drag')
  check('df.cameraSize', canvasManipulationDirectSelection(dfFlags({
    cameraSizeOrigin: true, cameraSizeSelection: 'cam' })), 'cam')
  check('df.stickerRotation', canvasManipulationDirectSelection(dfFlags({
    stickerRotationID: 'x1' })), 'sticker:x1')
  check('df.overlayResize', canvasManipulationDirectSelection(dfFlags({
    overlayResizeSelection: 'ov' })), 'ov')
  check('df.overlayDrag', canvasManipulationDirectSelection(dfFlags({
    overlayDragSelection: 'od' })), 'od')
  check('df.mosaicFromInteraction', canvasManipulationDirectSelection(dfFlags({
    mosaicDragOrResizeActive: true, interactionSelection: 'sel' })), 'sel')
  check('df.mosaicNoInteraction', canvasManipulationDirectSelection(dfFlags({
    mosaicDragOrResizeActive: true })), null)

  check('df.readoutYTop', canvasManipulationReadoutY({ objectY: 0.7, canvasHeight: 600 }), 22)
  check('df.readoutYBottom', canvasManipulationReadoutY({ objectY: 0.5, canvasHeight: 600 }), 578)
  check('df.readoutYAtThreshold', canvasManipulationReadoutY({ objectY: 0.65, canvasHeight: 600 }), 578)
  check('df.readoutYTinyCanvas', canvasManipulationReadoutY({ objectY: 0.5, canvasHeight: 30 }), 22)

  check('df.fixedOneDigit', canvasManipulationFixed(3.14159, 1), '3.1')
  check('df.fixedNegativeZero', canvasManipulationFixed(-0, 1), '0.0')
  check('df.fixedRound', canvasManipulationFixed(-2.6, 0), '-3')
  check('df.percent', canvasManipulationPercent(0.1234), '12%')
  check('df.percentRoundsUp', canvasManipulationPercent(0.995), '100%')
  check('df.positionValue', canvasManipulationPositionValue({ x: 0.5, y: 0.25 }),
    'X 50% · Y 25%')
  check('df.mosaicSizeValue', canvasManipulationMosaicSizeValue({ width: 0.4, height: 0.6 }),
    'W 40% · H 60%')
  check('df.mosaicCenterValue', canvasManipulationMosaicCenterValue({
    x: 0.2, y: 0.2, width: 0.4, height: 0.4 }), 'X 40% · Y 40%')
  check('df.stickerWidthValue', canvasManipulationStickerWidthValue(0.35), 'W 35%')
  check('df.rotationSnapped', canvasManipulationStickerRotationValue(-90), '-90° · 已吸附')
  check('df.rotationZero', canvasManipulationStickerRotationValue(0), '0° · 已吸附')
  check('df.rotationFree', canvasManipulationStickerRotationValue(12.34), '12.3°')
  check('df.rotationNearSnap', canvasManipulationStickerRotationValue(90.0005), '90° · 已吸附')
  check('df.cameraScale', canvasManipulationCameraScaleValue(0.75), '75%')
  check('df.screenScale', canvasManipulationScreenScaleValue((v, u) => `${v}${u}`, 1.5), '1.5×')

  const dfScreenScaling = canvasManipulationScreenReadout({
    isScaling: true, position: { x: 0.5, y: 0.8 }, scale: 1.25,
    compact: (v, u) => `${v}${u}` })
  check('df.screenScalingTitle', dfScreenScaling.title, '屏幕大小')
  check('df.screenScalingValue', dfScreenScaling.value, '1.25×')
  check('df.screenScalingObjectY', dfScreenScaling.objectY, 0.8)
  const dfScreenMoving = canvasManipulationScreenReadout({
    isScaling: false, position: { x: 0.5, y: 0.5 }, scale: 1,
    compact: (v, u) => `${v}${u}` })
  check('df.screenMovingTitle', dfScreenMoving.title, '屏幕位置')
  check('df.screenMovingValue', dfScreenMoving.value, 'X 50% · Y 50%')
  check('df.screenMovingIcon', dfScreenMoving.systemImage, 'rectangle.on.rectangle')

  check('df.cameraScalingTitle', canvasManipulationCameraReadout({
    isScaling: true, position: { x: 0.1, y: 0.2 }, scale: 0.8 }).title, '摄像头大小')
  check('df.cameraScalingValue', canvasManipulationCameraReadout({
    isScaling: true, position: { x: 0.1, y: 0.2 }, scale: 0.8 }).value, '80%')
  check('df.cameraMovingIcon', canvasManipulationCameraReadout({
    isScaling: false, position: { x: 0.1, y: 0.2 }, scale: 0.8 }).systemImage, 'video.fill')

  const dfMosaicResize = canvasManipulationMosaicReadout({
    isResizing: true, rect: { x: 0.2, y: 0.2, width: 0.4, height: 0.2 } })
  check('df.mosaicResizeTitle', dfMosaicResize.title, '区域大小')
  check('df.mosaicResizeValue', dfMosaicResize.value, 'W 40% · H 20%')
  check('df.mosaicResizeObjectY', dfMosaicResize.objectY, 0.30000000000000004)
  const dfMosaicMove = canvasManipulationMosaicReadout({
    isResizing: false, rect: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 } })
  check('df.mosaicMoveTitle', dfMosaicMove.title, '区域位置')
  check('df.mosaicMoveValue', dfMosaicMove.value, 'X 40% · Y 40%')

  check('df.stickerRotateTitle', canvasManipulationStickerReadout({
    isRotating: true, rotationDegrees: 45, isResizing: true, width: 0.3,
    position: { x: 0.1, y: 0.9 } }).title, '贴图旋转')
  check('df.stickerRotateValue', canvasManipulationStickerReadout({
    isRotating: true, rotationDegrees: 45, isResizing: false, width: 0.3,
    position: { x: 0.1, y: 0.9 } }).value, '45.0°')
  check('df.stickerResizeTitle', canvasManipulationStickerReadout({
    isRotating: false, rotationDegrees: 0, isResizing: true, width: 0.3,
    position: { x: 0.1, y: 0.9 } }).title, '贴图大小')
  check('df.stickerMoveTitle', canvasManipulationStickerReadout({
    isRotating: false, rotationDegrees: 0, isResizing: false, width: 0.3,
    position: { x: 0.1, y: 0.9 } }).title, '贴图位置')
  check('df.positionReadoutIcon', canvasManipulationPositionReadout(
    'photo', '贴图位置', { x: 0.1, y: 0.9 }).systemImage, 'photo')

  check('df.clearOrderCount', CANVAS_MANIPULATION_CLEAR_ORDER.length, 20)
  check('df.clearOrderFirst', CANVAS_MANIPULATION_CLEAR_ORDER[0], 'screenDragOrigin')
  check('df.clearOrderLast', CANVAS_MANIPULATION_CLEAR_ORDER[19], 'cameraCompositorSuppressed')
  check('df.clearIncludesGuides', CANVAS_MANIPULATION_CLEAR_ORDER.includes('canvasSnapGuideX'), true)
  check('df.clearSchedulesCount', CANVAS_MANIPULATION_CLEAR_SCHEDULES.length, 2)

  const dfSegments = canvasSnapGuideSegments({
    guideX: 0.5, guideY: 0.25, canvasSize: { width: 800, height: 600 } })
  check('df.verticalFromY', dfSegments.vertical.from.y, 0)
  check('df.verticalX', dfSegments.vertical.to.x, 400)
  check('df.verticalToY', dfSegments.vertical.to.y, 600)
  check('df.horizontalFromX', dfSegments.horizontal.from.x, 0)
  check('df.horizontalY', dfSegments.horizontal.to.y, 150)
  check('df.crossingX', dfSegments.crossing.x, 400)
  check('df.crossingY', dfSegments.crossing.y, 150)
  const dfNoSegments = canvasSnapGuideSegments({
    guideX: null, guideY: null, canvasSize: { width: 800, height: 600 } })
  check('df.noVertical', dfNoSegments.vertical, null)
  check('df.noHorizontal', dfNoSegments.horizontal, null)
  check('df.noCrossing', dfNoSegments.crossing, null)
  check('df.suppressAnimation', canvasManipulationSuppressesAnimation(), true)
}
await runCanvasInteractionBatch()


async function runRecorderSetupBatch() {
  // ========== 6 文件 / 1,626 行：壁纸视频播放 / 缩放焦点地图 / 十六进制颜色输入 /
  //            录制待机小岛 / 录制浮层宿主 / 录制作业与代数
  const {
    // ---- PreviewWallpaperVideoPlayback.swift
    WALLPAPER_FORWARD_BUFFER_SECONDS, WALLPAPER_TIMESCALE, WALLPAPER_PIXEL_FORMAT,
    WALLPAPER_PIXEL_FORMAT_METAL_COMPATIBLE, WALLPAPER_PLAYER_IS_MUTED,
    WALLPAPER_ACTION_AT_ITEM_END, WALLPAPER_WAITS_TO_MINIMIZE_STALLING,
    WALLPAPER_PREVENTS_DISPLAY_SLEEP, WALLPAPER_PAUSED_RESYNC_TOLERANCE,
    WALLPAPER_PLAYING_RESYNC_TOLERANCE, WALLPAPER_LOOP_BOUNDARY_MARGIN,
    WALLPAPER_READY_POLL_ATTEMPTS, WALLPAPER_READY_POLL_INTERVAL_MS,
    wallpaperLocalTime, wallpaperConfigureNeedsRebuild, wallpaperSyncAction,
    wallpaperSynchronizeStep, wallpaperPausedSeekStep, wallpaperResumesQueuedSeek,
    wallpaperFrameCopyAccepted, wallpaperSeekTolerance, wallpaperReadyOutcome,
    WALLPAPER_INVALIDATE_ORDER, wallpaperPrimedAction, wallpaperPreparationStillOwns,
    // ---- EditorZoomViews.swift
    ZOOM_MAP_HEIGHT_BASE, ZOOM_MAP_MINIMUM_ASPECT, ZOOM_MAP_MINIMUM_HEIGHT,
    ZOOM_MAP_MAXIMUM_HEIGHT, ZOOM_MAP_PADDING, ZOOM_MAP_THUMBNAIL_CORNER_RADIUS,
    ZOOM_GUIDE_CORNER_RADIUS, ZOOM_MAP_CORNER_RADIUS, ZOOM_GUIDE_STROKE_WIDTH,
    ZOOM_GUIDE_STROKE_DASH, ZOOM_GUIDE_STROKE_ALPHA, ZOOM_CROSSHAIR_ALPHA,
    ZOOM_CROSSHAIR_STROKE_WIDTH, ZOOM_CROSSHAIR_DASH, ZOOM_PUCK_DIAMETER,
    ZOOM_PUCK_PIP_DIAMETER, ZOOM_PUCK_ACTIVE_SCALE, ZOOM_MAP_BORDER_ACTIVE_ALPHA,
    ZOOM_MAP_BORDER_HOVER_ALPHA, ZOOM_MAP_BORDER_IDLE_ALPHA, ZOOM_CENTER_TOLERANCE,
    ZOOM_MAP_REFRESH_INTERVAL, zoomClamp01, zoomFocusMapRect, zoomFocusMapHeight,
    zoomFocusPoint, zoomNormalizedFocus, zoomFocusIsCentered, zoomGuideRect,
    zoomCrosshairSegments, zoomFocusSurfaceIsActive, zoomPuckScale, zoomMapBorderAlpha,
    zoomTimelinePaused, zoomFocusEditingStep, zoomThumbnailRequestID,
    zoomShouldCancelOnDisappear, zoomFocusSurfaceAcceptsHitTesting,
    zoomShowsCoordinateControls,
    // ---- EditorHexColorInput.swift
    HexColorDraft, HEX_COLOR_INPUT_INVALID_MESSAGE, HEX_COLOR_SWATCH_WIDTH,
    HEX_COLOR_SWATCH_HEIGHT, HEX_COLOR_SWATCH_CONTAINER_WIDTH,
    HEX_COLOR_SWATCH_CONTAINER_HEIGHT, HEX_COLOR_SWATCH_CORNER_RADIUS,
    HEX_COLOR_SWATCH_HIT_RADIUS, HEX_COLOR_FIELD_HEIGHT,
    HEX_COLOR_FIELD_HORIZONTAL_PADDING, HEX_COLOR_FIELD_CORNER_RADIUS,
    HEX_COLOR_FIELD_FOCUSED_BORDER_WIDTH, HEX_COLOR_FIELD_IDLE_BORDER_WIDTH,
    HEX_COLOR_FIELD_FOCUSED_BORDER_ALPHA, HEX_COLOR_FIELD_IDLE_BORDER_ALPHA,
    HEX_COLOR_SWATCH_BORDER_ALPHA, hexColorInputShowsValidation,
    hexColorInputSwatchColor, hexColorInputTextDraftUpdate, hexColorInputSubmit,
    hexColorInputBlurAction, hexColorInputApplyBlur, HEX_COLOR_ESCAPE_STEP_ORDER,
    hexColorInputShouldRebase, hexColorPickerToggleAction, hexColorPickerInitialDraft,
    hexColorInteractionStep, hexColorInputPickerPreview,
    hexColorTransactionalCommitAllowed, hexColorUsesPaletteLifecycle,
    // ---- RecorderSetupSurface.swift
    RECORDER_SETUP_HEIGHT, RECORDER_SETUP_HORIZONTAL_PADDING,
    RECORDER_SETUP_INPUTS_LEADING, RECORDER_SETUP_RECORD_LEADING,
    RECORDER_SETUP_BUTTON_SIZE, RECORDER_WHEEL_LEADING, RECORDER_WHEEL_TRAILING,
    RECORDER_WHEEL_HEIGHT, RECORDER_WHEEL_NOTCH, RECORDER_WHEEL_LINE_MULTIPLIER,
    RECORDER_RECORD_DISC_DIAMETER, RECORDER_RECORD_PIP_DIAMETER,
    RECORDER_MODE_GLYPH_STROKE_DIVISOR, RECORDER_MODE_GLYPH_GRID,
    RECORDER_MICROPHONE_RING_SIZE, RECORDER_MICROPHONE_RING_BASE_SCALE,
    RECORDER_MICROPHONE_RING_SCALE_GAIN, RECORDER_MICROPHONE_RING_OPACITY_GAIN,
    RECORDER_LEVEL_BAR_RESPONSE, RECORDER_LEVEL_BAR_GAIN, RECORDER_LEVEL_BAR_WIDTH,
    RECORDER_LEVEL_BAR_MINIMUM_HEIGHT, RECORDER_LEVEL_BAR_SPACING,
    RECORDER_LEVEL_BAR_ACTIVE_THRESHOLD, RECORDER_CAPTURE_SOURCE_LABELS,
    RECORDER_CAPTURE_SOURCES, recorderSetupMode, recorderCaptureSourceLabel,
    recorderWheelRoll, recorderWheelTravel, recorderWheelKeyStep, recorderWheelClickStep,
    recorderMicrophoneRing, recorderLevelBarReach, recorderLevelBarHeight,
    recorderLevelBarIsActive, recorderInputGlyphSymbol, recorderInputGlyphTone,
    recorderMicrophoneAccessibilityValue, recorderModeGlyphStrokeWidth,
    recorderModeGlyphUnit, recorderModeGlyphRect, recorderModeGlyphPoint,
    RECORDER_MODE_GLYPH_SHAPES, recorderModeGlyphUsesViewfinder, recorderSetupTourEnabled,
    // ---- RecorderPopover.swift
    RECORDER_POPOVER_SCREEN_INSET, RECORDER_POPOVER_EDGE_GAP,
    RECORDER_POPOVER_MINIMUM_HEIGHT, RECORDER_POPOVER_DEFAULT_WIDTH,
    RECORDER_POPOVER_CORNER_RADIUS, RECORDER_POPOVER_CONTENT_PADDING,
    RECORDER_POPOVER_INITIAL_CONTENT_HEIGHT, RECORDER_POPOVER_RESIZE_EPSILON,
    RECORDER_POPOVER_ESCAPE_KEY_CODE, RECORDER_POPOVER_ARRIVAL_OFFSET,
    RECORDER_POPOVER_IDENTIFIER_PREFIX, RECORDER_POPOVER_TRIGGER_IDENTIFIER_PREFIX,
    RECORDER_POPOVER_COLLECTION_BEHAVIOR, RECORDER_POPOVER_DISMISS_NOTIFICATIONS,
    RECORDER_POPOVER_LOCAL_EVENTS, RECORDER_POPOVER_GLOBAL_EVENTS,
    recorderPopoverToggleStep, recorderPopoverVisibleFrame, recorderPopoverMaxHeight,
    recorderPopoverInitialHeight, recorderPopoverX, recorderPopoverY,
    recorderPopoverResizeAccepted, recorderPopoverLevel, recorderPopoverIdentifier,
    recorderPopoverTriggerIdentifier, recorderPopoverCanBecomeMain,
    recorderPopoverLocalEvent, RECORDER_DISMISS_AND_PERFORM_ORDER,
    recorderDismissRestoresOwnerKey, RECORDER_POPOVER_DISMISS_ORDER,
    recorderPopoverViewportHeight, recorderPopoverMeasuredHeight,
    recorderPopoverAcceptsMeasuredHeight, recorderPopoverButtonCornerRadius,
    recorderPopoverSurfaceOffset, recorderPopoverSurfaceOpacity, recorderChoiceRowAlpha,
    recorderChoiceRowTone, recorderChoiceRowFontWeight, recorderChoiceRowCheckmark,
    recorderChoiceRowRadio, recorderChoiceRowAccessibilityValue,
    RECORDER_CHOICE_ROW_RADIO_SIZE, RECORDER_CHOICE_ROW_RADIO_INNER_PADDING,
    RECORDER_CHOICE_ROW_HORIZONTAL_PADDING, RECORDER_CHOICE_ROW_VERTICAL_PADDING,
    RECORDER_CHOICE_ROW_MINIMUM_HEIGHT, RECORDER_CHOICE_ROW_CORNER_RADIUS,
    RECORDER_CHOICE_ROW_SPACING, recorderActionListItemKind,
    RECORDER_ACTION_LIST_SEPARATOR_HEIGHT, RECORDER_ACTION_LIST_SPACING,
    // ---- RecordingRun.swift
    RECORDING_PLAN_ERROR_DESCRIPTIONS, recordingPlanErrorDescription,
    recordingPlanTargetError, recordingPlanInputDeviceError,
    recordingPlanInputDeviceRequests, recordingPlanPrimaryRelativePath,
    recordingPlanInitialMediaManifest, recordingPlanAvailabilityError,
    RECORDING_TRACK_BITS, recordingStartedTracksUnion, recordingStartedTrackEnabled,
    RecordingRunState, pointerCaptureFrame, pointerCaptureAreaFallsBackToScreen,
    pointerCaptureWindowMayDegradeToScreen, CAPTURE_WINDOW_LIST_OPTIONS,
    recordingRunAdding,
    // ---- HexColor（既有导出）
    HexColor,
  } = m

  // ================ 壁纸视频播放
  check('wp.buffer', WALLPAPER_FORWARD_BUFFER_SECONDS, 1.5)
  check('wp.timescale', WALLPAPER_TIMESCALE, 600)
  check('wp.pixelFormat', WALLPAPER_PIXEL_FORMAT, '420YpCbCr8BiPlanarVideoRange')
  check('wp.metalCompatible', WALLPAPER_PIXEL_FORMAT_METAL_COMPATIBLE, true)
  check('wp.muted', WALLPAPER_PLAYER_IS_MUTED, true)
  check('wp.actionAtEnd', WALLPAPER_ACTION_AT_ITEM_END, 'pause')
  check('wp.waitsToMinimize', WALLPAPER_WAITS_TO_MINIMIZE_STALLING, false)
  check('wp.preventsSleep', WALLPAPER_PREVENTS_DISPLAY_SLEEP, false)
  check('wp.pausedTolerance', WALLPAPER_PAUSED_RESYNC_TOLERANCE, 1 / 120)
  check('wp.playingTolerance', WALLPAPER_PLAYING_RESYNC_TOLERANCE, 0.25)
  check('wp.loopMargin', WALLPAPER_LOOP_BOUNDARY_MARGIN, 0.08)
  check('wp.pollAttempts', WALLPAPER_READY_POLL_ATTEMPTS, 500)
  check('wp.pollInterval', WALLPAPER_READY_POLL_INTERVAL_MS, 10)

  check('wp.localWraps', wallpaperLocalTime(7, 5), 2)
  check('wp.localInside', wallpaperLocalTime(2, 5), 2)
  check('wp.localNegative', wallpaperLocalTime(-1, 5), 4)
  check('wp.localZero', wallpaperLocalTime(0, 5), 0)
  check('wp.localExactMultiple', wallpaperLocalTime(5, 5), 0)
  check('wp.localNoDuration', wallpaperLocalTime(3, 0), 0)
  check('wp.localNaN', wallpaperLocalTime(Number.NaN, 5), 0)

  check('wp.rebuildBothNull', wallpaperConfigureNeedsRebuild({
    currentURL: null, incomingURL: null }), false)
  check('wp.rebuildFirst', wallpaperConfigureNeedsRebuild({
    currentURL: null, incomingURL: 'a' }), true)
  check('wp.rebuildSame', wallpaperConfigureNeedsRebuild({
    currentURL: 'a', incomingURL: 'a' }), false)
  check('wp.rebuildChanged', wallpaperConfigureNeedsRebuild({
    currentURL: 'a', incomingURL: 'b' }), true)

  const wpSync = (over = {}) => ({
    isPlaying: false, force: false, discontinuityChanged: false,
    currentTime: 5, targetTime: 5, playbackRate: 1, ...over,
  })
  check('wp.pausedNoSeek', wallpaperSyncAction(wpSync()), 'pause-without-seek')
  check('wp.pausedWithinHalfFrame', wallpaperSyncAction(wpSync({ targetTime: 5.005 })),
    'pause-without-seek')
  check('wp.pausedNeedsSeek', wallpaperSyncAction(wpSync({ targetTime: 5.5 })), 'pause-and-seek')
  check('wp.pausedForce', wallpaperSyncAction(wpSync({ force: true })), 'pause-and-seek')
  check('wp.pausedDiscontinuity', wallpaperSyncAction(wpSync({
    discontinuityChanged: true })), 'pause-and-seek')
  check('wp.pausedNonFinite', wallpaperSyncAction(wpSync({
    currentTime: Number.NaN })), 'pause-and-seek')

  check('wp.playingStable', wallpaperSyncAction(wpSync({ isPlaying: true })), 'keep-playing')
  check('wp.playingRateZero', wallpaperSyncAction(wpSync({ isPlaying: true, playbackRate: 0 })),
    'realign-playback')
  check('wp.playingLargeDrift', wallpaperSyncAction(wpSync({ isPlaying: true, targetTime: 5.3 })),
    'realign-playback')
  check('wp.playingSmallDrift', wallpaperSyncAction(wpSync({ isPlaying: true, targetTime: 5.2 })),
    'keep-playing')
  check('wp.playingLoopCrossed', wallpaperSyncAction(wpSync({ isPlaying: true, targetTime: 4.9 })),
    'realign-playback')
  check('wp.playingLoopNotCrossed', wallpaperSyncAction(wpSync({
    isPlaying: true, targetTime: 4.95 })), 'keep-playing')

  check('wp.syncNoTick', wallpaperSynchronizeStep({
    hasTick: false, duration: 5, isPrimed: true }), 'pause-only')
  check('wp.syncNoDuration', wallpaperSynchronizeStep({
    hasTick: true, duration: 0, isPrimed: true }), 'ignore')
  check('wp.syncNotPrimed', wallpaperSynchronizeStep({
    hasTick: true, duration: 5, isPrimed: false }), 'ignore')
  check('wp.syncApply', wallpaperSynchronizeStep({
    hasTick: true, duration: 5, isPrimed: true }), 'apply')

  check('wp.seekNoPlayer', wallpaperPausedSeekStep({
    seekIsInFlight: false, hasPlayer: false }), 'queue-until-idle')
  check('wp.seekInFlight', wallpaperPausedSeekStep({
    seekIsInFlight: true, hasPlayer: true }), 'queue-until-idle')
  check('wp.seekIdle', wallpaperPausedSeekStep({
    seekIsInFlight: false, hasPlayer: true }), 'start-now')
  check('wp.resumeQueued', wallpaperResumesQueuedSeek({ hasQueuedSeek: true }), true)
  check('wp.resumeNothing', wallpaperResumesQueuedSeek({ hasQueuedSeek: false }), false)

  check('wp.copyNoDuration', wallpaperFrameCopyAccepted({
    duration: 0, hasOutput: true, displayTimeIsNumeric: true,
    displayTimeEqualsLast: false }), false)
  check('wp.copyNoOutput', wallpaperFrameCopyAccepted({
    duration: 5, hasOutput: false, displayTimeIsNumeric: true,
    displayTimeEqualsLast: false }), false)
  check('wp.copyDuplicate', wallpaperFrameCopyAccepted({
    duration: 5, hasOutput: true, displayTimeIsNumeric: true,
    displayTimeEqualsLast: true }), false)
  check('wp.copyFresh', wallpaperFrameCopyAccepted({
    duration: 5, hasOutput: true, displayTimeIsNumeric: true,
    displayTimeEqualsLast: false }), true)
  check('wp.copyNonNumeric', wallpaperFrameCopyAccepted({
    duration: 5, hasOutput: true, displayTimeIsNumeric: false,
    displayTimeEqualsLast: true }), true)

  check('wp.toleranceExact', wallpaperSeekTolerance(true), 0)
  check('wp.toleranceLoose', wallpaperSeekTolerance(false), 1 / 30)
  check('wp.readyReady', wallpaperReadyOutcome('readyToPlay'), 'ready')
  check('wp.readyUnknown', wallpaperReadyOutcome('unknown'), 'keep-waiting')
  check('wp.readyFailed', wallpaperReadyOutcome('failed'), 'failed')
  check('wp.readyOther', wallpaperReadyOutcome('other'), 'failed')
  check('wp.invalidateSteps', WALLPAPER_INVALIDATE_ORDER.length, 13)
  check('wp.invalidateFirst', WALLPAPER_INVALIDATE_ORDER[0], 'cancel-preparation-task')

  check('wp.primedPlaying', wallpaperPrimedAction({ hasTick: true, isPlaying: true }),
    'apply-playing')
  check('wp.primedPaused', wallpaperPrimedAction({ hasTick: true, isPlaying: false }),
    'pause-and-remember')
  check('wp.primedNoTick', wallpaperPrimedAction({ hasTick: false, isPlaying: true }),
    'pause-and-remember')
  check('wp.ownsStill', wallpaperPreparationStillOwns({
    currentURL: 'a', expectedURL: 'a' }), true)
  check('wp.ownsSwapped', wallpaperPreparationStillOwns({
    currentURL: 'b', expectedURL: 'a' }), false)

  // ================ 缩放焦点地图
  check('zv.heightBase', ZOOM_MAP_HEIGHT_BASE, 312)
  check('zv.minAspect', ZOOM_MAP_MINIMUM_ASPECT, 0.5)
  check('zv.minHeight', ZOOM_MAP_MINIMUM_HEIGHT, 150)
  check('zv.maxHeight', ZOOM_MAP_MAXIMUM_HEIGHT, 200)
  check('zv.padding', ZOOM_MAP_PADDING, 8)
  check('zv.thumbnailCorner', ZOOM_MAP_THUMBNAIL_CORNER_RADIUS, 7)
  check('zv.guideCorner', ZOOM_GUIDE_CORNER_RADIUS, 6)
  check('zv.mapCorner', ZOOM_MAP_CORNER_RADIUS, 14)
  check('zv.guideStroke', ZOOM_GUIDE_STROKE_WIDTH, 0.75)
  check('zv.guideDash', ZOOM_GUIDE_STROKE_DASH.join(','), '4,4')
  check('zv.guideAlpha', ZOOM_GUIDE_STROKE_ALPHA, 0.65)
  check('zv.crosshairAlpha', ZOOM_CROSSHAIR_ALPHA, 0.7)
  check('zv.crosshairStroke', ZOOM_CROSSHAIR_STROKE_WIDTH, 0.75)
  check('zv.crosshairDash', ZOOM_CROSSHAIR_DASH.join(','), '2.5,3.5')
  check('zv.puckDiameter', ZOOM_PUCK_DIAMETER, 22)
  check('zv.puckPip', ZOOM_PUCK_PIP_DIAMETER, 8)
  check('zv.puckScale', ZOOM_PUCK_ACTIVE_SCALE, 1.1)
  check('zv.borderActive', ZOOM_MAP_BORDER_ACTIVE_ALPHA, 0.8)
  check('zv.borderHover', ZOOM_MAP_BORDER_HOVER_ALPHA, 0.35)
  check('zv.borderIdle', ZOOM_MAP_BORDER_IDLE_ALPHA, 0)
  check('zv.centerTolerance', ZOOM_CENTER_TOLERANCE, 0.0005)
  check('zv.refreshInterval', ZOOM_MAP_REFRESH_INTERVAL, 1 / 30)

  check('zv.clampInside', zoomClamp01(0.3), 0.3)
  check('zv.clampLow', zoomClamp01(-1), 0)
  check('zv.clampHigh', zoomClamp01(2), 1)
  check('zv.clampNaN', zoomClamp01(Number.NaN), 0.5)
  check('zv.clampInfinity', zoomClamp01(Number.POSITIVE_INFINITY), 0.5)

  check('zv.heightWide', zoomFocusMapHeight({ width: 1600, height: 900 }), 175.5, 1e-6)
  check('zv.heightSquare', zoomFocusMapHeight({ width: 100, height: 100 }), 200)
  check('zv.heightTall', zoomFocusMapHeight({ width: 100, height: 200 }), 200)
  check('zv.heightVeryTall', zoomFocusMapHeight({ width: 100, height: 1000 }), 200)
  check('zv.heightUltraWide', zoomFocusMapHeight({ width: 1000, height: 100 }), 150)
  check('zv.heightZeroHeight', zoomFocusMapHeight({ width: 100, height: 0 }), 150)

  const zvRectTall = zoomFocusMapRect({
    size: { width: 200, height: 200 }, sourcePixelSize: { width: 1600, height: 900 } })
  check('zv.rectTallX', zvRectTall.x, 8)
  check('zv.rectTallY', zvRectTall.y, 48.25, 1e-6)
  check('zv.rectTallW', zvRectTall.width, 184)
  check('zv.rectTallH', zvRectTall.height, 103.5, 1e-6)
  const zvRectWide = zoomFocusMapRect({
    size: { width: 400, height: 200 }, sourcePixelSize: { width: 1600, height: 900 } })
  check('zv.rectWideX', zvRectWide.x, 36.44444444444444, 1e-6)
  check('zv.rectWideY', zvRectWide.y, 8)
  check('zv.rectWideW', zvRectWide.width, 327.1111111111111, 1e-6)
  check('zv.rectWideH', zvRectWide.height, 184)

  const zvPoint = zoomFocusPoint({
    mapRect: { x: 0, y: 0, width: 100, height: 200 }, focus: { x: 0.5, y: 0.25 } })
  check('zv.pointX', zvPoint.x, 50)
  check('zv.pointY', zvPoint.y, 50)
  const zvPointClamped = zoomFocusPoint({
    mapRect: { x: 0, y: 0, width: 100, height: 200 }, focus: { x: 2, y: -1 } })
  check('zv.pointClampX', zvPointClamped.x, 100)
  check('zv.pointClampY', zvPointClamped.y, 0)

  const zvNorm = zoomNormalizedFocus({
    point: { x: 50, y: 50 }, rect: { x: 0, y: 0, width: 100, height: 200 } })
  check('zv.normX', zvNorm.x, 0.5)
  check('zv.normY', zvNorm.y, 0.25)
  const zvNormOutside = zoomNormalizedFocus({
    point: { x: 150, y: 300 }, rect: { x: 0, y: 0, width: 100, height: 200 } })
  check('zv.normClampX', zvNormOutside.x, 1)
  check('zv.normClampY', zvNormOutside.y, 1)
  const zvNormZeroRect = zoomNormalizedFocus({
    point: { x: 10, y: 10 }, rect: { x: 0, y: 0, width: 0, height: 0 } })
  check('zv.normZeroRect', zvNormZeroRect.x, 1)

  check('zv.centered', zoomFocusIsCentered({ x: 0.5, y: 0.5 }), true)
  check('zv.centeredWithinTolerance', zoomFocusIsCentered({ x: 0.5001, y: 0.5 }), true)
  check('zv.centeredOff', zoomFocusIsCentered({ x: 0.6, y: 0.5 }), false)

  const zvGuide = zoomGuideRect({
    mapRect: { x: 0, y: 0, width: 100, height: 200 }, guideInset: 0.05 })
  check('zv.guideW', zvGuide.width, 90, 1e-9)
  check('zv.guideH', zvGuide.height, 180, 1e-9)
  check('zv.guideX', zvGuide.x, 5, 1e-9)
  check('zv.guideY', zvGuide.y, 10, 1e-9)

  const zvSegments = zoomCrosshairSegments({
    point: { x: 50, y: 50 }, mapRect: { x: 10, y: 20, width: 100, height: 200 } })
  check('zv.verticalFromY', zvSegments.vertical.from.y, 20)
  check('zv.verticalToY', zvSegments.vertical.to.y, 220)
  check('zv.verticalX', zvSegments.vertical.from.x, 50)
  check('zv.horizontalFromX', zvSegments.horizontal.from.x, 10)
  check('zv.horizontalToX', zvSegments.horizontal.to.x, 110)
  check('zv.horizontalY', zvSegments.horizontal.from.y, 50)

  check('zv.surfaceInactive', zoomFocusSurfaceIsActive({
    isEditingFocus: false, isCoordinateEditing: false }), false)
  check('zv.surfaceDrag', zoomFocusSurfaceIsActive({
    isEditingFocus: true, isCoordinateEditing: false }), true)
  check('zv.surfaceEditing', zoomFocusSurfaceIsActive({
    isEditingFocus: false, isCoordinateEditing: true }), true)
  check('zv.puckActive', zoomPuckScale({ isActive: true, reducesMotion: false }), 1.1)
  check('zv.puckReduced', zoomPuckScale({ isActive: true, reducesMotion: true }), 1)
  check('zv.puckIdle', zoomPuckScale({ isActive: false, reducesMotion: false }), 1)
  check('zv.mapBorderActive', zoomMapBorderAlpha({ isActive: true, isHovered: false }), 0.8)
  check('zv.mapBorderHover', zoomMapBorderAlpha({ isActive: false, isHovered: true }), 0.35)
  check('zv.mapBorderIdle', zoomMapBorderAlpha({ isActive: false, isHovered: false }), 0)

  check('zv.timelineRunning', zoomTimelinePaused({
    refreshesDuringPlayback: true, isPlaying: true,
    isCoordinateEditing: false, isEditingFocus: false }), false)
  check('zv.timelineNoRefresh', zoomTimelinePaused({
    refreshesDuringPlayback: false, isPlaying: true,
    isCoordinateEditing: false, isEditingFocus: false }), true)
  check('zv.timelineNotPlaying', zoomTimelinePaused({
    refreshesDuringPlayback: true, isPlaying: false,
    isCoordinateEditing: false, isEditingFocus: false }), true)
  check('zv.timelineEditingText', zoomTimelinePaused({
    refreshesDuringPlayback: true, isPlaying: true,
    isCoordinateEditing: true, isEditingFocus: false }), true)
  check('zv.timelineDragging', zoomTimelinePaused({
    refreshesDuringPlayback: true, isPlaying: true,
    isCoordinateEditing: false, isEditingFocus: true }), true)

  check('zv.editBegin', zoomFocusEditingStep({
    action: 'begin', isEditingFocus: false }), 'begin')
  check('zv.editBeginTwice', zoomFocusEditingStep({
    action: 'begin', isEditingFocus: true }), 'noop-begin')
  check('zv.editEnd', zoomFocusEditingStep({
    action: 'end', isEditingFocus: true }), 'end')
  check('zv.editEndIdle', zoomFocusEditingStep({
    action: 'end', isEditingFocus: false }), 'noop-end')
  check('zv.editCancel', zoomFocusEditingStep({
    action: 'cancel', isEditingFocus: true }), 'cancel')
  check('zv.editCancelIdle', zoomFocusEditingStep({
    action: 'cancel', isEditingFocus: false }), 'noop-cancel')

  check('zv.thumbnailID', zoomThumbnailRequestID({
    generation: 'g1', outputTime: 1.23456 }), 'g1#1.235')
  check('zv.thumbnailNoGeneration', zoomThumbnailRequestID({
    generation: null, outputTime: 0 }), 'none#0.000')
  check('zv.cancelOnDisappear', zoomShouldCancelOnDisappear({ isEditingFocus: true }), true)
  check('zv.noCancelOnDisappear', zoomShouldCancelOnDisappear({ isEditingFocus: false }), false)
  check('zv.hitAllowed', zoomFocusSurfaceAcceptsHitTesting({
    allowsEditing: true, isCoordinateEditing: false }), true)
  check('zv.hitBlockedWhileTyping', zoomFocusSurfaceAcceptsHitTesting({
    allowsEditing: true, isCoordinateEditing: true }), false)
  check('zv.hitBlockedReadOnly', zoomFocusSurfaceAcceptsHitTesting({
    allowsEditing: false, isCoordinateEditing: false }), false)
  check('zv.showsControls', zoomShowsCoordinateControls({ allowsEditing: true }), true)
  check('zv.hidesControls', zoomShowsCoordinateControls({ allowsEditing: false }), false)

  // ================ 十六进制颜色输入
  check('hx.invalidMessage', HEX_COLOR_INPUT_INVALID_MESSAGE,
    '请输入 6 位十六进制颜色，例如 #D8B26A')
  check('hx.swatchW', HEX_COLOR_SWATCH_WIDTH, 32)
  check('hx.swatchH', HEX_COLOR_SWATCH_HEIGHT, 26)
  check('hx.swatchContainerW', HEX_COLOR_SWATCH_CONTAINER_WIDTH, 36)
  check('hx.swatchContainerH', HEX_COLOR_SWATCH_CONTAINER_HEIGHT, 30)
  check('hx.swatchCorner', HEX_COLOR_SWATCH_CORNER_RADIUS, 5)
  check('hx.swatchHit', HEX_COLOR_SWATCH_HIT_RADIUS, 7)
  check('hx.fieldHeight', HEX_COLOR_FIELD_HEIGHT, 30)
  check('hx.fieldPadding', HEX_COLOR_FIELD_HORIZONTAL_PADDING, 9)
  check('hx.fieldCorner', HEX_COLOR_FIELD_CORNER_RADIUS, 7)
  check('hx.fieldFocusedBorder', HEX_COLOR_FIELD_FOCUSED_BORDER_WIDTH, 1)
  check('hx.fieldIdleBorder', HEX_COLOR_FIELD_IDLE_BORDER_WIDTH, 0.75)
  check('hx.fieldFocusedAlpha', HEX_COLOR_FIELD_FOCUSED_BORDER_ALPHA, 0.24)
  check('hx.fieldIdleAlpha', HEX_COLOR_FIELD_IDLE_BORDER_ALPHA, 0.085)
  check('hx.swatchBorderAlpha', HEX_COLOR_SWATCH_BORDER_ALPHA, 0.24)

  {
    const base = HexColor.parse('#D8B26A')
    const draft = new HexColorDraft(base)
    check('hx.draftText', draft.text, '#D8B26A')
    check('hx.draftClean', draft.isDirty, false)
    check('hx.draftValid', draft.isValid, true)
    check('hx.draftParsed', draft.parsed.hexString, '#D8B26A')
    draft.updateText('#000000')
    check('hx.draftDirty', draft.isDirty, true)
    draft.updateText('zzz')
    check('hx.draftInvalid', draft.isValid, false)
    check('hx.draftParsedNull', draft.parsed, null)
    draft.cancel()
    check('hx.draftCancelText', draft.text, '#D8B26A')
    check('hx.draftCancelClean', draft.isDirty, false)
    draft.updateText('#123456')
    draft.rebase(HexColor.parse('#112233'))
    check('hx.draftRebaseCommitted', draft.committed.hexString, '#112233')
    check('hx.draftRebaseText', draft.text, '#112233')
  }
  {
    const draft = new HexColorDraft(HexColor.parse('#D8B26A'))
    check('hx.validationClean', hexColorInputShowsValidation(draft), false)
    draft.updateText('#00FF00')
    check('hx.validationValidDirty', hexColorInputShowsValidation(draft), false)
    draft.updateText('#00FF')
    check('hx.validationInvalidDirty', hexColorInputShowsValidation(draft), true)
    check('hx.swatchFallback', hexColorInputSwatchColor(draft).hexString, '#D8B26A')
    const update = hexColorInputTextDraftUpdate({ draft, text: '#00FF00' })
    check('hx.textUpdateColor', update.color.hexString, '#00FF00')
    check('hx.textUpdateBegins', update.beginsInteraction, true)
    check('hx.textUpdatePreviews', update.previewsColor, true)
    const invalidUpdate = hexColorInputTextDraftUpdate({ draft, text: '#00FF' })
    check('hx.textUpdateInvalid', invalidUpdate.color, null)
    check('hx.textUpdateNoBegin', invalidUpdate.beginsInteraction, false)
  }
  {
    const draft = new HexColorDraft(HexColor.parse('#D8B26A'))
    draft.updateText('#00FF00')
    const submit = hexColorInputSubmit(draft)
    check('hx.submitColor', submit.color.hexString, '#00FF00')
    check('hx.submitRebases', submit.rebases, true)
    check('hx.submitBlurs', submit.blurs, true)
    check('hx.submitCleanAfter', draft.isDirty, false)
    draft.updateText('#00FF')
    const badSubmit = hexColorInputSubmit(draft)
    check('hx.submitInvalidColor', badSubmit.color, null)
    check('hx.submitInvalidBlur', badSubmit.blurs, false)
  }
  {
    const draft = new HexColorDraft(HexColor.parse('#D8B26A'))
    const picker = HexColor.parse('#112233')
    draft.updateText('#ZZZ')
    check('hx.blurRevert', hexColorInputBlurAction({ draft, pickerDraft: picker }),
      'revert-text-to-picker')
    check('hx.blurRevertResult', hexColorInputApplyBlur({ draft, pickerDraft: picker }), null)
    check('hx.blurRevertText', draft.text, '#112233')
    draft.updateText('#445566')
    check('hx.blurAccept', hexColorInputBlurAction({ draft, pickerDraft: picker }), 'accept-color')
    check('hx.blurAcceptColor', hexColorInputApplyBlur({ draft, pickerDraft: picker }).hexString,
      '#445566')
  }
  check('hx.escapeSteps', HEX_COLOR_ESCAPE_STEP_ORDER.length, 4)
  check('hx.escapeFirst', HEX_COLOR_ESCAPE_STEP_ORDER[0], 'reset-picker-draft')
  check('hx.escapeThird', HEX_COLOR_ESCAPE_STEP_ORDER[2], 'preview-committed')

  check('hx.rebaseIdle', hexColorInputShouldRebase({
    interactionIsActive: false, newValueEqualsPickerDraft: false }), true)
  check('hx.rebaseOwnPreview', hexColorInputShouldRebase({
    interactionIsActive: true, newValueEqualsPickerDraft: true }), false)
  check('hx.rebaseExternalWhileActive', hexColorInputShouldRebase({
    interactionIsActive: true, newValueEqualsPickerDraft: false }), true)

  check('hx.pickerOpen', hexColorPickerToggleAction({ isPresented: true }), 'begin-interaction')
  check('hx.pickerClose', hexColorPickerToggleAction({ isPresented: false }), 'rebase-and-end')

  {
    const draft = new HexColorDraft(HexColor.parse('#D8B26A'))
    check('hx.pickerInitialParsed', hexColorPickerInitialDraft(draft).hexString, '#D8B26A')
    draft.updateText('#00')
    check('hx.pickerInitialFallback', hexColorPickerInitialDraft(draft).hexString, '#D8B26A')
    const preview = hexColorInputPickerPreview({ draft, color: HexColor.parse('#AABBCC') })
    check('hx.pickerPreviewBegins', preview.beginsInteraction, true)
    check('hx.pickerPreviewText', preview.text, '#AABBCC')
  }

  check('hx.interactionBegin', hexColorInteractionStep({
    action: 'begin', interactionIsActive: false }), 'begin')
  check('hx.interactionBeginTwice', hexColorInteractionStep({
    action: 'begin', interactionIsActive: true }), 'noop-begin')
  check('hx.interactionEnd', hexColorInteractionStep({
    action: 'end', interactionIsActive: true }), 'end')
  check('hx.interactionEndIdle', hexColorInteractionStep({
    action: 'end', interactionIsActive: false }), 'noop-end')

  check('hx.commitAllowed', hexColorTransactionalCommitAllowed({
    ownedInteractionID: 'i1', currentInteractionID: 'i1',
    ownedScope: 's', currentScope: 's' }), true)
  check('hx.commitNoOwner', hexColorTransactionalCommitAllowed({
    ownedInteractionID: null, currentInteractionID: 'i1',
    ownedScope: 's', currentScope: 's' }), false)
  check('hx.commitIDMismatch', hexColorTransactionalCommitAllowed({
    ownedInteractionID: 'i1', currentInteractionID: 'i2',
    ownedScope: 's', currentScope: 's' }), false)
  check('hx.commitScopeMismatch', hexColorTransactionalCommitAllowed({
    ownedInteractionID: 'i1', currentInteractionID: 'i1',
    ownedScope: 's', currentScope: 't' }), false)
  check('hx.paletteLifecycle', hexColorUsesPaletteLifecycle(true), true)
  check('hx.noPaletteLifecycle', hexColorUsesPaletteLifecycle(false), false)

  // ================ 录制待机小岛
  check('rs.height', RECORDER_SETUP_HEIGHT, 56)
  check('rs.horizontalPadding', RECORDER_SETUP_HORIZONTAL_PADDING, 8)
  check('rs.inputsLeading', RECORDER_SETUP_INPUTS_LEADING, 6)
  check('rs.recordLeading', RECORDER_SETUP_RECORD_LEADING, 4)
  check('rs.buttonSize', RECORDER_SETUP_BUTTON_SIZE, 44)
  check('rs.wheelLeading', RECORDER_WHEEL_LEADING, 14)
  check('rs.wheelTrailing', RECORDER_WHEEL_TRAILING, 11)
  check('rs.wheelHeight', RECORDER_WHEEL_HEIGHT, 40)
  check('rs.wheelNotch', RECORDER_WHEEL_NOTCH, 26)
  check('rs.wheelLineMultiplier', RECORDER_WHEEL_LINE_MULTIPLIER, 14)
  check('rs.recordDisc', RECORDER_RECORD_DISC_DIAMETER, 36)
  check('rs.recordPip', RECORDER_RECORD_PIP_DIAMETER, 12)
  check('rs.glyphStrokeDivisor', RECORDER_MODE_GLYPH_STROKE_DIVISOR, 11)
  check('rs.glyphGrid', RECORDER_MODE_GLYPH_GRID, 18)
  check('rs.ringSize', RECORDER_MICROPHONE_RING_SIZE, 30)
  check('rs.ringBaseScale', RECORDER_MICROPHONE_RING_BASE_SCALE, 0.78)
  check('rs.ringScaleGain', RECORDER_MICROPHONE_RING_SCALE_GAIN, 0.34)
  check('rs.ringOpacityGain', RECORDER_MICROPHONE_RING_OPACITY_GAIN, 4)
  check('rs.barResponse', RECORDER_LEVEL_BAR_RESPONSE.join(','), '0.62,1,0.8,0.5,0.9,0.7,0.55,0.95')
  check('rs.barGain', RECORDER_LEVEL_BAR_GAIN, 1.6)
  check('rs.barWidth', RECORDER_LEVEL_BAR_WIDTH, 2.5)
  check('rs.barMinHeight', RECORDER_LEVEL_BAR_MINIMUM_HEIGHT, 3)
  check('rs.barSpacing', RECORDER_LEVEL_BAR_SPACING, 2)
  check('rs.barActiveThreshold', RECORDER_LEVEL_BAR_ACTIVE_THRESHOLD, 0.02)
  check('rs.sourceOrder', RECORDER_CAPTURE_SOURCES.join(','), 'display,window,area,device')
  check('rs.labelCount', Object.keys(RECORDER_CAPTURE_SOURCE_LABELS).length, 4)

  check('rs.modeSelectedWins', recorderSetupMode({
    selectedCaptureSource: 'window', storedMode: 'area' }), 'window')
  check('rs.modeStoredFallback', recorderSetupMode({
    selectedCaptureSource: null, storedMode: 'area' }), 'area')
  check('rs.modeStoredInvalid', recorderSetupMode({
    selectedCaptureSource: null, storedMode: 'bogus' }), 'display')
  check('rs.modeDefault', recorderSetupMode({
    selectedCaptureSource: null, storedMode: null }), 'display')
  check('rs.labelDevice', recorderCaptureSourceLabel('device'), '设备')
  check('rs.labelUnknown', recorderCaptureSourceLabel('zzz'), '')

  const rsRollForward = recorderWheelRoll({ step: 1, currentMode: 'display' })
  check('rs.rollForwardIndex', rsRollForward.nextIndex, 1)
  check('rs.rollForwardMode', rsRollForward.nextMode, 'window')
  check('rs.rollForwardFlag', rsRollForward.rollsForward, true)
  const rsRollBackward = recorderWheelRoll({ step: -1, currentMode: 'display' })
  check('rs.rollBackwardIndex', rsRollBackward.nextIndex, 3)
  check('rs.rollBackwardMode', rsRollBackward.nextMode, 'device')
  check('rs.rollBackwardFlag', rsRollBackward.rollsForward, false)
  check('rs.rollZero', recorderWheelRoll({ step: 0, currentMode: 'display' }), null)
  check('rs.rollFullLoop', recorderWheelRoll({ step: 4, currentMode: 'display' }).nextIndex, 0)
  check('rs.rollOverflowBackward', recorderWheelRoll({
    step: -5, currentMode: 'window' }).nextIndex, 0)
  check('rs.rollUnknownMode', recorderWheelRoll({ step: 1, currentMode: 'bogus' }), null)

  const rsTravelSmall = recorderWheelTravel({
    travel: 0, scrollingDeltaY: 10, hasPreciseScrollingDeltas: true, phaseBegan: false })
  check('rs.travelSmallAccum', rsTravelSmall.travel, 10)
  check('rs.travelSmallSteps', rsTravelSmall.steps.length, 0)
  const rsTravelNotch = recorderWheelTravel({
    travel: 20, scrollingDeltaY: 10, hasPreciseScrollingDeltas: true, phaseBegan: false })
  check('rs.travelNotchAccum', rsTravelNotch.travel, 4)
  check('rs.travelNotchSteps', rsTravelNotch.steps.join(','), '-1')
  const rsTravelBack = recorderWheelTravel({
    travel: 0, scrollingDeltaY: -30, hasPreciseScrollingDeltas: true, phaseBegan: false })
  check('rs.travelBackAccum', rsTravelBack.travel, -4)
  check('rs.travelBackSteps', rsTravelBack.steps.join(','), '1')
  const rsTravelMouse = recorderWheelTravel({
    travel: 100, scrollingDeltaY: 5, hasPreciseScrollingDeltas: false, phaseBegan: true })
  check('rs.travelMouseAccum', rsTravelMouse.travel, 18)
  check('rs.travelMouseSteps', rsTravelMouse.steps.join(','), '-1,-1')
  const rsTravelBeginResets = recorderWheelTravel({
    travel: 25, scrollingDeltaY: 1, hasPreciseScrollingDeltas: true, phaseBegan: true })
  check('rs.travelBeginResets', rsTravelBeginResets.travel, 1)
  check('rs.travelBeginNoSteps', rsTravelBeginResets.steps.length, 0)

  check('rs.keyDown', recorderWheelKeyStep(125), 1)
  check('rs.keyRight', recorderWheelKeyStep(124), 1)
  check('rs.keyUp', recorderWheelKeyStep(126), -1)
  check('rs.keyLeft', recorderWheelKeyStep(123), -1)
  check('rs.keyOther', recorderWheelKeyStep(0), 0)
  check('rs.clickStep', recorderWheelClickStep(), 1)

  const rsRing = recorderMicrophoneRing({ meterValue: 0.5, enabled: true })
  check('rs.ringLevel', rsRing.level, 0.5)
  check('rs.ringScale', rsRing.scale, 0.95, 1e-9)
  check('rs.ringOpacity', rsRing.opacity, 1)
  const rsRingOff = recorderMicrophoneRing({ meterValue: 0.5, enabled: false })
  check('rs.ringOffLevel', rsRingOff.level, 0)
  check('rs.ringOffScale', rsRingOff.scale, 0.78)
  check('rs.ringOffOpacity', rsRingOff.opacity, 0)
  check('rs.ringQuietOpacity', recorderMicrophoneRing({
    meterValue: 0.1, enabled: true }).opacity, 0.4, 1e-9)
  check('rs.ringClampLevel', recorderMicrophoneRing({
    meterValue: 2, enabled: true }).level, 1)

  check('rs.barReachFirst', recorderLevelBarReach({ level: 1, index: 0, active: true }),
    0.992, 1e-9)
  check('rs.barReachSecond', recorderLevelBarReach({ level: 1, index: 1, active: true }), 1)
  check('rs.barReachThird', recorderLevelBarReach({ level: 0.5, index: 2, active: true }),
    0.64, 1e-9)
  check('rs.barReachWraps', recorderLevelBarReach({ level: 1, index: 8, active: true }),
    0.992, 1e-9)
  check('rs.barReachInactive', recorderLevelBarReach({ level: 1, index: 0, active: false }), 0)

  check('rs.barHeightFloor', recorderLevelBarHeight({ height: 14, reach: 0 }), 3)
  check('rs.barHeightFull', recorderLevelBarHeight({ height: 14, reach: 1 }), 14)
  check('rs.barHeightHalf', recorderLevelBarHeight({ height: 14, reach: 0.5 }), 8.5, 1e-9)
  check('rs.barActiveAtThreshold', recorderLevelBarIsActive(0.02, true), false)
  check('rs.barActive', recorderLevelBarIsActive(0.03, true), true)
  check('rs.barInactiveFlag', recorderLevelBarIsActive(0.5, false), false)

  check('rs.glyphOn', recorderInputGlyphSymbol({ on: 'mic.fill', off: 'mic.slash.fill', enabled: true }),
    'mic.fill')
  check('rs.glyphOff', recorderInputGlyphSymbol({ on: 'mic.fill', off: 'mic.slash.fill', enabled: false }),
    'mic.slash.fill')
  check('rs.toneEnabled', recorderInputGlyphTone(true), 'ink')
  check('rs.toneDisabled', recorderInputGlyphTone(false), 'faint')
  check('rs.micValue', recorderMicrophoneAccessibilityValue(0.456), '45%')
  check('rs.glyphStroke', recorderModeGlyphStrokeWidth(18), 18 / 11)
  check('rs.glyphUnit', recorderModeGlyphUnit(18), 1)
  const rsGlyphRect = recorderModeGlyphRect({
    originX: 0, originY: 0, unit: 1, x: 1.5, y: 2.5, width: 15, height: 10 })
  check('rs.glyphRectX', rsGlyphRect.x, 1.5)
  check('rs.glyphRectW', rsGlyphRect.width, 15)
  const rsGlyphPoint = recorderModeGlyphPoint({
    originX: 0, originY: 0, unit: 1, x: 6, y: 15.6 })
  check('rs.glyphPointY', rsGlyphPoint.y, 15.6)
  check('rs.glyphShapes', Object.keys(RECORDER_MODE_GLYPH_SHAPES).length, 3)
  check('rs.glyphDisplayRect', RECORDER_MODE_GLYPH_SHAPES.display.rect[0], 1.5)
  check('rs.glyphAreaViewfinder', recorderModeGlyphUsesViewfinder('area'), true)
  check('rs.glyphWindowNotViewfinder', recorderModeGlyphUsesViewfinder('window'), false)
  check('rs.tourEnabled', recorderSetupTourEnabled({
    phase: 'setup', showsRequiredPermissionGate: false }), true)
  check('rs.tourGated', recorderSetupTourEnabled({
    phase: 'setup', showsRequiredPermissionGate: true }), false)
  check('rs.tourWrongPhase', recorderSetupTourEnabled({
    phase: 'recording', showsRequiredPermissionGate: false }), false)

  // ================ 录制浮层宿主
  check('rp.screenInset', RECORDER_POPOVER_SCREEN_INSET, 12)
  check('rp.edgeGap', RECORDER_POPOVER_EDGE_GAP, 16)
  check('rp.minimumHeight', RECORDER_POPOVER_MINIMUM_HEIGHT, 80)
  check('rp.defaultWidth', RECORDER_POPOVER_DEFAULT_WIDTH, 290)
  check('rp.cornerRadius', RECORDER_POPOVER_CORNER_RADIUS, 18)
  check('rp.contentPadding', RECORDER_POPOVER_CONTENT_PADDING, 10)
  check('rp.initialContentHeight', RECORDER_POPOVER_INITIAL_CONTENT_HEIGHT, 300)
  check('rp.resizeEpsilon', RECORDER_POPOVER_RESIZE_EPSILON, 1)
  check('rp.escapeKey', RECORDER_POPOVER_ESCAPE_KEY_CODE, 53)
  check('rp.arrivalOffset', RECORDER_POPOVER_ARRIVAL_OFFSET, -6)
  check('rp.identifierPrefix', RECORDER_POPOVER_IDENTIFIER_PREFIX, 'recorder.popover.')
  check('rp.triggerPrefix', RECORDER_POPOVER_TRIGGER_IDENTIFIER_PREFIX, 'recorder.config.')
  check('rp.collectionBehavior', RECORDER_POPOVER_COLLECTION_BEHAVIOR.join(','),
    'canJoinAllSpaces,fullScreenAuxiliary,ignoresCycle')
  check('rp.dismissNotifications', RECORDER_POPOVER_DISMISS_NOTIFICATIONS.length, 2)
  check('rp.localEvents', RECORDER_POPOVER_LOCAL_EVENTS.length, 3)
  check('rp.globalEvents', RECORDER_POPOVER_GLOBAL_EVENTS.join(','), 'leftMouseDown,rightMouseDown')

  check('rp.toggleFirst', recorderPopoverToggleStep({
    currentIdentifier: null, requestedIdentifier: 'a' }), 'replace-and-open')
  check('rp.toggleSame', recorderPopoverToggleStep({
    currentIdentifier: 'a', requestedIdentifier: 'a' }), 'dismiss')
  check('rp.toggleOther', recorderPopoverToggleStep({
    currentIdentifier: 'a', requestedIdentifier: 'b' }), 'replace-and-open')

  const rpVisible = recorderPopoverVisibleFrame({ x: 0, y: 0, width: 1000, height: 800 })
  check('rp.visibleX', rpVisible.x, 12)
  check('rp.visibleW', rpVisible.width, 976)
  check('rp.visibleH', rpVisible.height, 776)
  check('rp.maxHeight', recorderPopoverMaxHeight(rpVisible), 760)
  check('rp.initialFits', recorderPopoverInitialHeight({ fittingHeight: 200, maxHeight: 760 }), 200)
  check('rp.initialMinimum', recorderPopoverInitialHeight({ fittingHeight: 50, maxHeight: 760 }), 80)
  check('rp.initialClamped', recorderPopoverInitialHeight({ fittingHeight: 900, maxHeight: 760 }), 760)

  check('rp.xCentered', recorderPopoverX({
    anchorMidX: 500, width: 290, visibleFrame: rpVisible }), 355)
  check('rp.xClampedLeft', recorderPopoverX({
    anchorMidX: 10, width: 290, visibleFrame: rpVisible }), 12)
  check('rp.xClampedRight', recorderPopoverX({
    anchorMidX: 950, width: 290, visibleFrame: rpVisible }), 698)

  // 下方放置 = anchor.minY − height − 16 = 500 − 200 − 16 = 284（不是 +16）
  check('rp.yBelow', recorderPopoverY({
    anchorRect: { x: 0, y: 500, width: 44, height: 44 },
    height: 200, visibleFrame: rpVisible }), 284)
  check('rp.yFlippedAbove', recorderPopoverY({
    anchorRect: { x: 0, y: 100, width: 44, height: 44 },
    height: 200, visibleFrame: rpVisible }), 160)
  check('rp.yHighAnchor', recorderPopoverY({
    anchorRect: { x: 0, y: 700, width: 44, height: 44 },
    height: 200, visibleFrame: rpVisible }), 484)

  check('rp.resizeAccepted', recorderPopoverResizeAccepted({
    currentHeight: 100, newHeight: 101.5 }), true)
  check('rp.resizeTooSmall', recorderPopoverResizeAccepted({
    currentHeight: 100, newHeight: 100.5 }), false)
  check('rp.resizeSame', recorderPopoverResizeAccepted({
    currentHeight: 100, newHeight: 100 }), false)
  check('rp.level', recorderPopoverLevel(3), 4)
  check('rp.identifier', recorderPopoverIdentifier('microphone'), 'recorder.popover.microphone')
  check('rp.triggerIdentifier', recorderPopoverTriggerIdentifier('camera'), 'recorder.config.camera')
  check('rp.notMain', recorderPopoverCanBecomeMain(), false)

  check('rp.eventEscape', recorderPopoverLocalEvent({
    isKeyDown: true, keyCode: 53, eventWindowIsPanel: true,
    anchorRectContainsMouse: false }), 'dismiss-and-consume')
  check('rp.eventOtherKey', recorderPopoverLocalEvent({
    isKeyDown: true, keyCode: 12, eventWindowIsPanel: false,
    anchorRectContainsMouse: true }), 'pass-through')
  check('rp.eventInsidePanel', recorderPopoverLocalEvent({
    isKeyDown: false, keyCode: 0, eventWindowIsPanel: true,
    anchorRectContainsMouse: false }), 'pass-through')
  check('rp.eventOnAnchor', recorderPopoverLocalEvent({
    isKeyDown: false, keyCode: 0, eventWindowIsPanel: false,
    anchorRectContainsMouse: true }), 'dismiss-click-and-consume')
  check('rp.eventOutside', recorderPopoverLocalEvent({
    isKeyDown: false, keyCode: 0, eventWindowIsPanel: false,
    anchorRectContainsMouse: false }), 'dismiss-click-and-pass')

  check('rp.performOrder', RECORDER_DISMISS_AND_PERFORM_ORDER.length, 5)
  check('rp.performFirst', RECORDER_DISMISS_AND_PERFORM_ORDER[0], 'capture-owner-window')
  check('rp.restoresKey', recorderDismissRestoresOwnerKey({ ownerIsVisible: true }), true)
  check('rp.noRestore', recorderDismissRestoresOwnerKey({ ownerIsVisible: false }), false)
  check('rp.dismissOrder', RECORDER_POPOVER_DISMISS_ORDER.length, 8)
  check('rp.dismissFirst', RECORDER_POPOVER_DISMISS_ORDER[0], 'remove-local-monitor')
  check('rp.dismissLast', RECORDER_POPOVER_DISMISS_ORDER[7], 'close')

  check('rp.viewportClamped', recorderPopoverViewportHeight({
    contentHeight: 300, maxHeight: 200 }), 200)
  check('rp.viewportFits', recorderPopoverViewportHeight({
    contentHeight: 150, maxHeight: 200 }), 150)
  check('rp.measuredCeil', recorderPopoverMeasuredHeight(10.2), 11)
  check('rp.measuredZeroIgnored', recorderPopoverAcceptsMeasuredHeight(0), false)
  check('rp.measuredPositive', recorderPopoverAcceptsMeasuredHeight(1), true)
  check('rp.buttonCornerRound', recorderPopoverButtonCornerRadius({
    width: 44, height: 44, groupRadius: 10 }), 22)
  check('rp.buttonCornerGroup', recorderPopoverButtonCornerRadius({
    width: 44, height: 30, groupRadius: 10 }), 10)
  check('rp.surfaceOffset', recorderPopoverSurfaceOffset({
    arrived: false, reducesMotion: false }), -6)
  check('rp.surfaceOffsetArrived', recorderPopoverSurfaceOffset({
    arrived: true, reducesMotion: false }), 0)
  check('rp.surfaceOffsetReduced', recorderPopoverSurfaceOffset({
    arrived: false, reducesMotion: true }), 0)
  check('rp.surfaceOpacityIn', recorderPopoverSurfaceOpacity(true), 1)
  check('rp.surfaceOpacityOut', recorderPopoverSurfaceOpacity(false), 0)

  check('rp.rowAlphaEnabled', recorderChoiceRowAlpha(true), 1)
  check('rp.rowAlphaDisabled', recorderChoiceRowAlpha(false), 0.4)
  check('rp.rowToneSelected', recorderChoiceRowTone({
    selected: true, isAlternative: false }), 'ink')
  check('rp.rowToneAlternativeOff', recorderChoiceRowTone({
    selected: false, isAlternative: true }), 'muted')
  check('rp.rowToneMenu', recorderChoiceRowTone({
    selected: false, isAlternative: false }), 'ink')
  check('rp.rowWeightSelected', recorderChoiceRowFontWeight(true), 'medium')
  check('rp.rowWeightIdle', recorderChoiceRowFontWeight(false), 'regular')
  const rpCheckOn = recorderChoiceRowCheckmark(true)
  check('rp.checkOpacityOn', rpCheckOn.opacity, 1)
  check('rp.checkScaleOn', rpCheckOn.scale, 1)
  const rpCheckOff = recorderChoiceRowCheckmark(false)
  check('rp.checkOpacityOff', rpCheckOff.opacity, 0)
  check('rp.checkScaleOff', rpCheckOff.scale, 0.4)
  const rpRadioOn = recorderChoiceRowRadio(true)
  check('rp.radioScaleOn', rpRadioOn.innerScale, 1)
  check('rp.radioBorderOn', rpRadioOn.borderTone, 'ink')
  const rpRadioOff = recorderChoiceRowRadio(false)
  check('rp.radioScaleOff', rpRadioOff.innerScale, 0.01)
  check('rp.radioOpacityOff', rpRadioOff.innerOpacity, 0)
  check('rp.radioBorderOff', rpRadioOff.borderTone, 'faint')
  check('rp.rowAccessibilityOn', recorderChoiceRowAccessibilityValue(true), '已选择')
  check('rp.rowAccessibilityOff', recorderChoiceRowAccessibilityValue(false), '')
  check('rp.radioSize', RECORDER_CHOICE_ROW_RADIO_SIZE, 15)
  check('rp.radioInnerPadding', RECORDER_CHOICE_ROW_RADIO_INNER_PADDING, 4)
  check('rp.rowHorizontalPadding', RECORDER_CHOICE_ROW_HORIZONTAL_PADDING, 10)
  check('rp.rowVerticalPadding', RECORDER_CHOICE_ROW_VERTICAL_PADDING, 7)
  check('rp.rowMinHeight', RECORDER_CHOICE_ROW_MINIMUM_HEIGHT, 36)
  check('rp.rowCorner', RECORDER_CHOICE_ROW_CORNER_RADIUS, 10)
  check('rp.rowSpacing', RECORDER_CHOICE_ROW_SPACING, 11)
  check('rp.itemSeparator', recorderActionListItemKind('separator'), 'separator')
  check('rp.itemInfo', recorderActionListItemKind('info'), 'info')
  check('rp.itemAction', recorderActionListItemKind('action'), 'action')
  check('rp.itemUnknown', recorderActionListItemKind('zzz'), 'action')
  check('rp.separatorHeight', RECORDER_ACTION_LIST_SEPARATOR_HEIGHT, 1)
  check('rp.listSpacing', RECORDER_ACTION_LIST_SPACING, 2)

  // ================ 录制作业与代数
  check('rr.errorCount', Object.keys(RECORDING_PLAN_ERROR_DESCRIPTIONS).length, 10)
  check('rr.errorArea', recordingPlanErrorDescription('invalidArea'), '请先拖动选择要录制的区域。')
  check('rr.errorWindow', recordingPlanErrorDescription('windowUnavailable'),
    '已选择的窗口已关闭，请重新选择。')
  check('rr.errorCamera', recordingPlanErrorDescription('missingCamera'),
    '已开启摄像头，但没有选择可用的摄像头。')

  check('rr.targetDisplayOk', recordingPlanTargetError({ kind: 'display', displayID: 5 }), null)
  check('rr.targetDisplayZero', recordingPlanTargetError({ kind: 'display', displayID: 0 }),
    'invalidDisplay')
  check('rr.targetWindowOk', recordingPlanTargetError({ kind: 'window', windowID: 3 }), null)
  check('rr.targetWindowZero', recordingPlanTargetError({ kind: 'window', windowID: 0 }),
    'invalidWindow')
  check('rr.targetAreaOk', recordingPlanTargetError({
    kind: 'area', displayID: 1, rectIsConstrained: true,
    rect: { x: 0, y: 0, width: 1, height: 1 } }), null)
  check('rr.targetAreaNoDisplay', recordingPlanTargetError({
    kind: 'area', displayID: null, rectIsConstrained: true,
    rect: { x: 0, y: 0, width: 1, height: 1 } }), 'invalidArea')
  check('rr.targetAreaUnconstrained', recordingPlanTargetError({
    kind: 'area', displayID: 1, rectIsConstrained: false,
    rect: { x: 0, y: 0, width: 1, height: 1 } }), 'invalidArea')
  check('rr.targetAreaNaN', recordingPlanTargetError({
    kind: 'area', displayID: 1, rectIsConstrained: true,
    rect: { x: Number.NaN, y: 0, width: 1, height: 1 } }), 'invalidArea')
  check('rr.targetDeviceOk', recordingPlanTargetError({ kind: 'device', deviceID: 'abc' }), null)
  check('rr.targetDeviceBlank', recordingPlanTargetError({
    kind: 'device', deviceID: '   ' }), 'invalidDevice')
  check('rr.targetDeviceEmpty', recordingPlanTargetError({
    kind: 'device', deviceID: '' }), 'invalidDevice')

  check('rr.deviceMissingCameraNull', recordingPlanInputDeviceError({
    recordsCamera: true, cameraDeviceID: null,
    recordsMicrophone: false, microphoneDeviceID: null }), 'missingCamera')
  check('rr.deviceMissingCameraEmpty', recordingPlanInputDeviceError({
    recordsCamera: true, cameraDeviceID: '',
    recordsMicrophone: false, microphoneDeviceID: null }), 'missingCamera')
  check('rr.deviceCameraOk', recordingPlanInputDeviceError({
    recordsCamera: true, cameraDeviceID: 'cam',
    recordsMicrophone: false, microphoneDeviceID: null }), null)
  check('rr.deviceMissingMicrophone', recordingPlanInputDeviceError({
    recordsCamera: false, cameraDeviceID: null,
    recordsMicrophone: true, microphoneDeviceID: null }), 'missingMicrophone')
  check('rr.deviceAllOff', recordingPlanInputDeviceError({
    recordsCamera: false, cameraDeviceID: null,
    recordsMicrophone: false, microphoneDeviceID: null }), null)

  const rrDeviceRequests = recordingPlanInputDeviceRequests({
    target: { kind: 'device', deviceID: 'iphone-1' },
    recordsCamera: true, cameraDeviceID: 'cam-1',
    recordsMicrophone: true, microphoneDeviceID: 'mic-1' })
  check('rr.requestCount', rrDeviceRequests.length, 3)
  check('rr.requestRoles', rrDeviceRequests.map((r) => r.role).join(','),
    'iosDevice,camera,microphone')
  check('rr.requestAllExact', rrDeviceRequests.every((r) => r.kind === 'exact'), true)
  check('rr.requestFirstID', rrDeviceRequests[0].uniqueID, 'iphone-1')
  const rrDisplayRequests = recordingPlanInputDeviceRequests({
    target: { kind: 'display', displayID: 1 },
    recordsCamera: true, cameraDeviceID: 'cam-1',
    recordsMicrophone: false, microphoneDeviceID: null })
  check('rr.displayRequestRoles', rrDisplayRequests.map((r) => r.role).join(','), 'camera')
  check('rr.noRequests', recordingPlanInputDeviceRequests({
    target: { kind: 'window', windowID: 2 },
    recordsCamera: false, cameraDeviceID: null,
    recordsMicrophone: false, microphoneDeviceID: null }).length, 0)

  check('rr.pathDevice', recordingPlanPrimaryRelativePath({
    source: 'device', captureCodecUsesMOVContainer: true }), 'media/device-0001.mov')
  check('rr.pathScreenMov', recordingPlanPrimaryRelativePath({
    source: 'display', captureCodecUsesMOVContainer: true }), 'media/screen-0001.mov')
  check('rr.pathScreenMp4', recordingPlanPrimaryRelativePath({
    source: 'display', captureCodecUsesMOVContainer: false }), 'media/screen-0001.mp4')

  const rrManifest = recordingPlanInitialMediaManifest({
    source: 'display', captureCodecUsesMOVContainer: false,
    recordsCamera: true, recordsMicrophone: true })
  check('rr.manifestScreen', rrManifest.screen.relativePath, 'media/screen-0001.mp4')
  check('rr.manifestCamera', rrManifest.camera.relativePath, 'media/camera-0001.mov')
  check('rr.manifestMicrophone', rrManifest.microphone.relativePath, 'media/microphone.m4a')
  check('rr.manifestPointer', rrManifest.pointerEvents.relativePath, 'events/pointer.jsonl')
  const rrDeviceManifest = recordingPlanInitialMediaManifest({
    source: 'device', captureCodecUsesMOVContainer: true,
    recordsCamera: false, recordsMicrophone: false })
  check('rr.manifestDevicePointer', rrDeviceManifest.pointerEvents, null)
  check('rr.manifestDeviceCamera', rrDeviceManifest.camera, null)

  check('rr.availDisplayOk', recordingPlanAvailabilityError({
    target: { kind: 'display', displayID: 1 }, displayIDs: new Set([1]),
    windowIDs: new Set(), deviceIDs: new Set() }), null)
  check('rr.availDisplayGone', recordingPlanAvailabilityError({
    target: { kind: 'display', displayID: 2 }, displayIDs: new Set([1]),
    windowIDs: new Set(), deviceIDs: new Set() }), 'displayUnavailable')
  check('rr.availAreaOk', recordingPlanAvailabilityError({
    target: { kind: 'area', displayID: 1, rectIsConstrained: true,
      rect: { x: 0, y: 0, width: 1, height: 1 } },
    displayIDs: new Set([1]), windowIDs: new Set(), deviceIDs: new Set() }), null)
  check('rr.availAreaNoDisplay', recordingPlanAvailabilityError({
    target: { kind: 'area', displayID: null, rectIsConstrained: true,
      rect: { x: 0, y: 0, width: 1, height: 1 } },
    displayIDs: new Set([1]), windowIDs: new Set(), deviceIDs: new Set() }),
    'displayUnavailable')
  check('rr.availWindowOk', recordingPlanAvailabilityError({
    target: { kind: 'window', windowID: 5 }, displayIDs: new Set(),
    windowIDs: new Set([5]), deviceIDs: new Set() }), null)
  check('rr.availWindowGone', recordingPlanAvailabilityError({
    target: { kind: 'window', windowID: 6 }, displayIDs: new Set(),
    windowIDs: new Set([5]), deviceIDs: new Set() }), 'windowUnavailable')
  check('rr.availDeviceOk', recordingPlanAvailabilityError({
    target: { kind: 'device', deviceID: 'd1' }, displayIDs: new Set(),
    windowIDs: new Set(), deviceIDs: new Set(['d1']) }), null)
  check('rr.availDeviceGone', recordingPlanAvailabilityError({
    target: { kind: 'device', deviceID: 'd2' }, displayIDs: new Set(),
    windowIDs: new Set(), deviceIDs: new Set(['d1']) }), 'deviceUnavailable')

  check('rr.trackScreen', RECORDING_TRACK_BITS.screen, 1)
  check('rr.trackDevice', RECORDING_TRACK_BITS.device, 2)
  check('rr.trackCamera', RECORDING_TRACK_BITS.camera, 4)
  check('rr.trackMicrophone', RECORDING_TRACK_BITS.microphone, 8)
  check('rr.trackPointer', RECORDING_TRACK_BITS.pointer, 16)
  check('rr.union', recordingStartedTracksUnion(1, 4), 5)
  check('rr.unionIdempotent', recordingStartedTracksUnion(5, 1), 5)
  check('rr.enabledScreen', recordingStartedTrackEnabled(5, 'screen'), true)
  check('rr.enabledCamera', recordingStartedTrackEnabled(5, 'camera'), true)
  check('rr.disabledPointer', recordingStartedTrackEnabled(5, 'pointer'), false)
  check('rr.enabledUnknown', recordingStartedTrackEnabled(5, 'zzz'), false)

  {
    const state = new RecordingRunState()
    check('rr.stateEmpty', state.activeID, null)
    state.begin('r1')
    check('rr.stateBegun', state.activeID, 'r1')
    check('rr.stateTracksEmpty', state.activeTracks, 0)
    check('rr.stateCurrent', state.isCurrent('r1'), true)
    check('rr.stateNotCurrent', state.isCurrent('r0'), false)
    check('rr.markStale', state.markStarted('screen', 'r0'), false)
    check('rr.markStaleNoChange', state.activeTracks, 0)
    check('rr.markScreen', state.markStarted('screen', 'r1'), true)
    check('rr.markScreenBits', state.activeTracks, 1)
    check('rr.markCamera', state.markStarted('camera', 'r1'), true)
    check('rr.markCameraBits', state.activeTracks, 5)
    check('rr.markUnknownTrack', state.markStarted('zzz', 'r1'), false)
    check('rr.endStale', state.end('r0'), null)
    check('rr.endStaleKeeps', state.activeID, 'r1')
    state.begin('r2')
    check('rr.stateReplaced', state.activeID, 'r2')
    check('rr.stateReplacedTracks', state.activeTracks, 0)
    check('rr.endOldRun', state.end('r1'), null)
    check('rr.stateStillNew', state.activeID, 'r2')
    const ended = state.end('r2')
    check('rr.endReturns', ended.id, 'r2')
    check('rr.stateCleared', state.activeID, null)
  }

  const rrScreen = { x: 0, y: 0, width: 1000, height: 800 }
  const rrBaseFrame = {
    target: { kind: 'display', displayID: 1 },
    screenFrame: rrScreen, screenResolvedWithoutRequest: false,
    area: null, windowIsAvailable: false, windowGeometry: null,
  }
  const rrDisplayFrame = pointerCaptureFrame(rrBaseFrame)
  check('rr.frameDisplayOk', rrDisplayFrame.ok, true)
  check('rr.frameDisplayWidth', rrDisplayFrame.frame.width, 1000)
  const rrNoScreen = pointerCaptureFrame({
    ...rrBaseFrame, screenFrame: null })
  check('rr.frameNoScreenOk', rrNoScreen.ok, false)
  check('rr.frameNoScreenError', rrNoScreen.error, 'displayUnavailable')
  const rrNoScreenUnrequested = pointerCaptureFrame({
    ...rrBaseFrame, screenFrame: null, screenResolvedWithoutRequest: true })
  check('rr.frameNoScreenInvalid', rrNoScreenUnrequested.error, 'invalidDisplay')

  const rrAreaFrame = pointerCaptureFrame({
    ...rrBaseFrame,
    target: { kind: 'area', displayID: 1, rectIsConstrained: true,
      rect: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } },
    area: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } })
  check('rr.frameAreaOk', rrAreaFrame.ok, true)
  check('rr.frameAreaX', rrAreaFrame.frame.x, 250)
  check('rr.frameAreaY', rrAreaFrame.frame.y, 200)
  check('rr.frameAreaW', rrAreaFrame.frame.width, 500)
  check('rr.frameAreaH', rrAreaFrame.frame.height, 400)
  const rrAreaNoRect = pointerCaptureFrame({
    ...rrBaseFrame,
    target: { kind: 'area', displayID: 1, rectIsConstrained: true,
      rect: { x: 0, y: 0, width: 1, height: 1 } },
    area: null })
  check('rr.frameAreaFallsBack', rrAreaNoRect.frame.width, 1000)

  const rrWindowFrame = pointerCaptureFrame({
    ...rrBaseFrame,
    target: { kind: 'window', windowID: 7 },
    windowIsAvailable: true,
    windowGeometry: { windowID: 7, frame: { x: 10, y: 20, width: 640, height: 480 } } })
  check('rr.frameWindowOk', rrWindowFrame.ok, true)
  check('rr.frameWindowX', rrWindowFrame.frame.x, 10)
  const rrWindowGone = pointerCaptureFrame({
    ...rrBaseFrame,
    target: { kind: 'window', windowID: 7 },
    windowIsAvailable: false,
    windowGeometry: { windowID: 7, frame: { x: 10, y: 20, width: 640, height: 480 } } })
  check('rr.frameWindowGone', rrWindowGone.error, 'windowUnavailable')
  const rrWindowMismatch = pointerCaptureFrame({
    ...rrBaseFrame,
    target: { kind: 'window', windowID: 7 },
    windowIsAvailable: true,
    windowGeometry: { windowID: 8, frame: { x: 10, y: 20, width: 640, height: 480 } } })
  check('rr.frameWindowReusedID', rrWindowMismatch.error, 'windowUnavailable')
  const rrDeviceFrame = pointerCaptureFrame({
    ...rrBaseFrame, target: { kind: 'device', deviceID: 'd1' } })
  check('rr.frameDeviceOk', rrDeviceFrame.ok, true)
  check('rr.frameDeviceZero', rrDeviceFrame.frame.width, 0)

  check('rr.areaFallsBack', pointerCaptureAreaFallsBackToScreen({ hasArea: false }), true)
  check('rr.areaNoFallback', pointerCaptureAreaFallsBackToScreen({ hasArea: true }), false)
  check('rr.windowNoDegrade', pointerCaptureWindowMayDegradeToScreen(), false)
  check('rr.windowListOptions', CAPTURE_WINDOW_LIST_OPTIONS.join(','),
    'optionAll,excludeDesktopElements')
  check('rr.adding', recordingRunAdding({ currentTracks: 0, addedMask: 4 }), 4)
  check('rr.addingMerge', recordingRunAdding({ currentTracks: 1, addedMask: 4 }), 5)
}

await runRecorderSetupBatch()


async function runOnboardingSurfaceBatch() {
  // ========== 6 文件 / 1,821 行：权限引导页 / 轨道收尾 / 胶片条 / 工作区表面 /
  //            采集源按钮 / 位置盘
  const {
    // ---- PermissionOnboardingContent.swift
    PERMISSION_ONBOARDING_WIDTH, PERMISSION_ONBOARDING_HEIGHT, PERMISSION_BRAND_INSET_X,
    PERMISSION_BRAND_INSET_Y, PERMISSION_BRAND_SIZE, PERMISSION_LINE_ALPHA,
    PERMISSION_HEADER_SPACING, PERMISSION_BRAND_FONT_SIZE, PERMISSION_HEADER_TOP_PADDING,
    PERMISSION_TITLE_SPACING, PERMISSION_TITLE_FONT_SIZE, PERMISSION_SUBTITLE_FONT_SIZE,
    PERMISSION_CARD_TOP_PADDING, PERMISSION_CARD_CORNER_RADIUS, PERMISSION_CARD_SHADOW_ALPHA,
    PERMISSION_CARD_SHADOW_RADIUS, PERMISSION_CARD_SHADOW_OFFSET_Y, PERMISSION_CARD_BORDER_WIDTH,
    PERMISSION_SEPARATOR_HEIGHT, PERMISSION_SEPARATOR_INSET, PERMISSION_NOTES_TOP_PADDING,
    PERMISSION_PAGE_BOTTOM_PADDING, PERMISSION_FOOTER_SPACER_MIN, PERMISSION_ROW_HEIGHT,
    PERMISSION_ROW_SPACING, PERMISSION_ROW_HORIZONTAL_PADDING, PERMISSION_ROW_ICON_SIZE,
    PERMISSION_ROW_ICON_CORNER_RADIUS, PERMISSION_ROW_ICON_ALPHA, PERMISSION_ROW_TEXT_SPACING,
    PERMISSION_ROW_TITLE_FONT_SIZE, PERMISSION_ROW_PURPOSE_FONT_SIZE,
    PERMISSION_ROW_ACTION_SPACER_MIN, PERMISSION_ROW_ACTION_WIDTH, PERMISSION_ROW_ACTION_HEIGHT,
    PERMISSION_GRANTED_SCALE, PERMISSION_ROW_ANIMATION, PERMISSION_ACTION_HEIGHT,
    PERMISSION_ACTION_CORNER_RADIUS, PERMISSION_ACTION_SPACING, PERMISSION_ACTION_FONT_SIZE,
    PERMISSION_ACTION_TITLE_REVIEW, PERMISSION_ACTION_TITLE_ENTRY, PERMISSION_INTRO_OFFSET_Y,
    PERMISSION_INTRO_RESPONSE, PERMISSION_INTRO_DAMPING, PERMISSION_INTRO_DELAY_PER_ORDER,
    permissionIntroIsShown, permissionIntroOpacity, permissionIntroOffsetY, permissionIntroDelay,
    permissionIntroAnimates, permissionHeaderOpacity, permissionPageAcceptsHitTesting,
    permissionPrimaryFillAlpha, permissionSecondaryFillAlpha, permissionFocusStrokeAlpha,
    permissionFocusLineWidth, permissionPressShadowAlpha, PERMISSION_PRESS_SHADOW_RADIUS,
    PERMISSION_PRESS_SHADOW_OFFSET_Y, permissionPressScale, PERMISSION_HOVER_DURATION,
    PERMISSION_PRESS_DURATION, PERMISSION_NOTE_LABELS, PERMISSION_NOTE_SYMBOLS,
    PERMISSION_NOTES_HORIZONTAL_SPACING, PERMISSION_NOTES_VERTICAL_SPACING,
    PERMISSION_NOTES_FONT_SIZE, PERMISSION_GRANTED_LABEL, PERMISSION_OPEN_SETTINGS_LABEL,
    PERMISSION_DRAG_ASSISTANT_TITLE, permissionActionTitle, permissionOpenSettingsAccessibilityLabel,
    permissionCenterAccessibilityLabel, permissionDragAssistantMessage, PERMISSION_TOUR_TARGET_SCREEN,
    PERMISSION_TOUR_TARGET_POINTER, PERMISSION_TOUR_TARGET_FINISH, PERMISSION_ROW_TOUR_RADIUS,
    PERMISSION_FINISH_TOUR_RADIUS, PERMISSION_POLL_INTERVAL_SECONDS, permissionPollingContinues,
    permissionPollingAction, PERMISSION_DRAG_ICON_SIZE, PERMISSION_DRAG_CARD_HEIGHT,
    PERMISSION_DRAG_CARD_CORNER_RADIUS, PERMISSION_DRAG_CARD_PADDING, PERMISSION_DRAG_SPACING,
    permissionDragIconAlpha, PERMISSION_DRAG_ICON_CORNER_RADIUS, PERMISSION_DRAG_ICON_SHADOW_RADIUS,
    PERMISSION_DRAG_ICON_SHADOW_OFFSET_Y, PERMISSION_DRAG_CARD_SHADOW_RADIUS,
    PERMISSION_DRAG_CARD_SHADOW_OFFSET_Y, PERMISSION_DRAG_CARD_BORDER_ALPHA,
    PERMISSION_DRAG_CARD_BORDER_WIDTH, PERMISSION_DRAG_TEXT_SPACING, PERMISSION_DRAG_TITLE_FONT_SIZE,
    PERMISSION_DRAG_MESSAGE_FONT_SIZE, permissionOnboardingTourAccess, permissionEntryButtonVisible,
    PERMISSION_ACCESSIBILITY_IDENTIFIER, permissionCardHeight,
    // ---- RecordingTrackFinalizer.swift
    recordingTrackFinalizationIntentKey, RECORDING_TRACK_STOP_TARGETS,
    recordingTrackStopTargetDisplayName, recordingTrackStopFailureMessage,
    recordingPreparationRollbackMessage, recordingTrackStopFailure,
    recordingTrackFinalizationFailures, recordingTrackFinalizationOutputURL,
    RECORDING_TRACK_FINALIZER_ERRORS, recordingTrackFinalizerErrorDescription,
    recordingTrackFinalizerDecision, recordingTrackFinalizerFreezesPointer,
    recordingTrackFinalizerClearsActive, recordingTrackFinalizerPrimaryTarget,
    RECORDING_TRACK_FINALIZER_OUTCOME_TARGETS, recordingTrackFinalizerAuxiliaryTargets,
    RECORDING_TRACK_BIT, recordingTrackFinalizationTrackStarted,
    recordingTrackFinalizationOutcomes, recordingTrackStopSucceeded,
    recordingTrackFinalizerPendingCount,
    // ---- EditorTimelineFilmstrip.swift
    FILMSTRIP_REVEAL_DURATION, FILMSTRIP_TICK_INTERVAL, FILMSTRIP_CLEANUP_DELAY_MS,
    FILMSTRIP_MINIMUM_TILE_WIDTH, FILMSTRIP_DEFAULT_ASPECT, FILMSTRIP_TIME_SCALE,
    FILMSTRIP_GRID_STEPS_PER_SECOND, FILMSTRIP_GRID_MULTIPLIER, FILMSTRIP_MAXIMUM_TOLERANCE,
    FILMSTRIP_TOLERANCE_BUCKETS_PER_SECOND, FILMSTRIP_TOLERANCE_BUCKET_SCALE,
    FILMSTRIP_PRIORITY_DELAY_MS, FILMSTRIP_BUFFERED_DELAY_MS, FILMSTRIP_RETRY_ATTEMPTS,
    FILMSTRIP_RETRY_DELAYS_MS, FILMSTRIP_PUBLISH_BATCH, FILMSTRIP_CACHE_LIMIT_MULTIPLIER,
    FILMSTRIP_CACHE_LIMIT_MINIMUM, FILMSTRIP_CACHE_LIMIT_MAXIMUM, FILMSTRIP_LOGGER_CATEGORY,
    filmstripSourceAspect, filmstripTileWidth, filmstripVisibleIndexRange, filmstripVisibleTiles,
    filmstripRoundHalfAwayFromZero, filmstripToleranceValue, filmstripPriorityTiles,
    filmstripOrderedSamples, filmstripRequestIsCurrent, filmstripSourceIdentityEquals,
    filmstripShouldLoad, filmstripInitialDelayMs, filmstripRetryDelayMs, filmstripShouldRetry,
    filmstripShouldPublishAfterDecode, filmstripRevealProgress, filmstripRevealOpacity,
    filmstripUsesCrossfade, filmstripPrunesReveal, filmstripNearestTime, filmstripMergeFrames,
    filmstripCompatibleTimes, filmstripCacheLimit, filmstripRetentionRank,
    filmstripRetentionOrder, filmstripCenterTimeValue, filmstripRevealTargets, filmstripTileRect,
    filmstripCanvasMetrics, filmstripTimelinePaused,
    // ---- EditorWorkspaceSurface.swift
    EDITOR_FLOATING_CORNER_RADIUS, EDITOR_FLOATING_SHADOWS, EDITOR_CAPSULE_SHADOWS,
    EDITOR_ISLAND_OUTLINE_WIDTH, EDITOR_ISLAND_HIGHLIGHT_INSET, EDITOR_ISLAND_HIGHLIGHT_WIDTH,
    EDITOR_SWAP_INSERTION, EDITOR_SWAP_REMOVAL, EDITOR_SWAP_CROSSFADE, EDITOR_SWAP_LAYOUT_SPRING,
    editorSwapLayoutAnimation, EDITOR_PAGE_REDUCED_FADE_DURATION, EDITOR_LABEL_INSERTION,
    EDITOR_LABEL_REMOVAL_DURATION, EDITOR_LABEL_HIDDEN_SCALE, EDITOR_LABEL_HIDDEN_BLUR,
    editorSwapEdge, editorPageTransition, editorPagePhase, editorLabelPhase,
    editorSwapUsesSubpageTransition, EDITOR_SCROLL_EDGE_FADE_TOP, EDITOR_SCROLL_EDGE_FADE_BOTTOM,
    EDITOR_SCROLL_EDGE_FADE_STOPS, EDITOR_WORKSPACE_GRID_SPACING, EDITOR_WORKSPACE_GRID_ORIGIN,
    EDITOR_WORKSPACE_GRID_DOT_SIZE, EDITOR_WORKSPACE_GRID_ALPHA_LIGHT,
    EDITOR_WORKSPACE_GRID_ALPHA_DARK, EDITOR_WORKSPACE_GRID_LIGHT_CENTER_Y,
    EDITOR_WORKSPACE_GRID_LIGHT_RADIUS_RATIO, EDITOR_WORKSPACE_GRID_MASK_CENTER_Y,
    EDITOR_WORKSPACE_GRID_MASK_START_RATIO, EDITOR_WORKSPACE_GRID_MASK_END_RATIO,
    EDITOR_WORKSPACE_GRID_MASK_MID_ALPHA, EDITOR_WORKSPACE_GRID_VIGNETTE_START_RATIO,
    EDITOR_WORKSPACE_GRID_VIGNETTE_END_RATIO, EDITOR_STAGE_DOTS_SPACING, EDITOR_STAGE_DOTS_SIZE,
    EDITOR_STAGE_DOTS_HALF, EDITOR_STAGE_DOTS_ALPHA_LIGHT, EDITOR_STAGE_DOTS_ALPHA_DARK,
    editorWorkspaceGridReach, editorWorkspaceGridAlpha, editorStageDotsAlpha,
    editorWorkspaceAspectRatio, editorSoftPrimaryOverlayAlpha, editorSoftPrimaryGlowAlpha,
    editorSoftPrimaryGlowRadius, EDITOR_SOFT_BUTTON_GLOW_OFFSET_Y, editorSoftSecondaryFillAlpha,
    editorSoftSecondaryBorderAlpha, EDITOR_SOFT_BUTTON_BORDER_WIDTH, EDITOR_SOFT_BUTTON_PRESS_SCALE,
    EDITOR_SOFT_BUTTON_DISABLED_OPACITY, editorSoftButtonFocusAlpha, editorSoftButtonForgetsHover,
    editorSoftButtonInteractionState, inspectorTabLineIcon,
    // ---- CaptureSources.swift
    CAPTURE_SELECTION_ACCENT_WHITE, CAPTURE_SELECTION_PLATINUM, CAPTURE_SELECTION_RAISED_ALPHA,
    CAPTURE_SELECTION_CARD_OPAQUE, CAPTURE_SELECTION_CARD_RADIUS, CAPTURE_LAYER_Z_SHADE,
    CAPTURE_LAYER_Z_FOCUS, CAPTURE_KEYBOARD_FOCUS_ALPHA, CAPTURE_KEYBOARD_FOCUS_LINE_WIDTH,
    captureButtonScale, captureButtonShadeAlpha, captureButtonAnimationDuration,
    CAPTURE_BUTTON_ANIMATION_CURVE, captureButtonInteractionState, captureKeyboardFocusVisible,
    captureKeyboardFocusUsesEmittedValue, captureKeyboardFocusInset, captureKeyboardFocusRadius,
    captureKeyboardFocusPathAllowed, captureKeyboardFocusTracking, captureKeyboardWindowStateMatches,
    capturePointerHovering, capturePointerStateChanged, captureShouldRefreshSiblings,
    CAPTURE_TRACKING_AREA_OPTIONS, captureTrackingAreaNeedsManualRect, CAPTURE_BUTTON_CORNER_RADIUS,
    capturePrimaryFillAlpha, CAPTURE_BUTTON_FOCUS_ALPHA, CAPTURE_PRIMARY_DISABLED_OPACITY,
    CAPTURE_PRIMARY_FOREGROUND, CAPTURE_SECONDARY_FOREGROUND, captureSelectionHasSinglePrimaryAction,
    // ---- EditorPositionPad.swift
    POSITION_PAD_INSET, POSITION_PAD_HEIGHT, POSITION_PAD_COMPACT_HEIGHT,
    POSITION_PAD_COMPACT_WIDTH, POSITION_PAD_CORNER_RADIUS, POSITION_PAD_SECTION_SPACING,
    POSITION_PAD_HEADER_SPACING, POSITION_PAD_TITLE_FONT_SIZE, POSITION_PAD_CENTER_FONT_SIZE,
    POSITION_PAD_DETAIL_FONT_SIZE, POSITION_PAD_DETAIL_ALPHA, POSITION_PAD_COMPACT_SPACING,
    POSITION_PAD_COMPACT_STACK_SPACING, positionPadSurfaceFillAlpha, POSITION_PAD_FILL_ANIMATION,
    positionPadClamp01, positionPadPointToPixel, positionPadPointAt, POSITION_GRID_ANCHORS,
    POSITION_GRID_TOLERANCE, positionPadSnappedToGrid, positionPadSnapAxis,
    positionPadNearestAnchor, POSITION_ANCHOR_STEPS, POSITION_ANCHOR_TOLERANCE,
    positionPadAnchorDotSize, positionPadAnchorAlpha, positionPadAnchorPosition,
    positionPadAnchorIsAwake, POSITION_REGION_NAMES, POSITION_REGION_CUSTOM,
    positionPadRegionName, POSITION_CENTER_TOLERANCE, positionPadIsCentered, POSITION_CENTER_POINT,
    POSITION_CENTER_ANIMATION, POSITION_CROSSHAIR_LINE_WIDTH, POSITION_CROSSHAIR_DASH,
    POSITION_CROSSHAIR_ALPHA, positionPadCrosshairSegments, POSITION_PUCK_HALO_SIZE,
    POSITION_PUCK_BODY_SIZE, POSITION_PUCK_CORE_SIZE, positionPadPuckHaloAlpha,
    positionPadPuckScale, POSITION_PUCK_SCALE_ANIMATION, POSITION_PUCK_GLIDE_ANIMATION,
    positionPadIsDirectlyEditing, positionPadDisplayedPoint, positionPadAcceptsHitTesting,
    POSITION_REGION_FONT_SIZE, POSITION_REGION_LABEL_HEIGHT, POSITION_REGION_TRANSITION_OFFSET,
    positionPadRegionTransition, POSITION_REGION_VISIBLE_STATE, POSITION_REGION_ANIMATION,
    positionPadUsesTransaction, positionPadBeginsInteractionOnEveryChange, positionPadCanCancel,
    positionPadAccessibilityTitle, positionPadPercentText,
  } = m

  // ================ 权限引导页
  check('po.width', PERMISSION_ONBOARDING_WIDTH, 640)
  check('po.height', PERMISSION_ONBOARDING_HEIGHT, 460)
  check('po.insetX', PERMISSION_BRAND_INSET_X, 36)
  check('po.insetY', PERMISSION_BRAND_INSET_Y, 34)
  check('po.brand', PERMISSION_BRAND_SIZE, 32)
  check('po.brandFont', PERMISSION_BRAND_FONT_SIZE, 15)
  check('po.line', PERMISSION_LINE_ALPHA, 0.08)
  check('po.headerSpacing', PERMISSION_HEADER_SPACING, 9)
  check('po.headerTop', PERMISSION_HEADER_TOP_PADDING, 18)
  check('po.titleSpacing', PERMISSION_TITLE_SPACING, 5)
  check('po.title', PERMISSION_TITLE_FONT_SIZE, 26)
  check('po.subtitle', PERMISSION_SUBTITLE_FONT_SIZE, 14)
  check('po.cardTop', PERMISSION_CARD_TOP_PADDING, 22)
  check('po.cardRadius', PERMISSION_CARD_CORNER_RADIUS, 15)
  check('po.cardShadowAlpha', PERMISSION_CARD_SHADOW_ALPHA, 0.875)
  check('po.cardShadowRadius', PERMISSION_CARD_SHADOW_RADIUS, 14)
  check('po.cardShadowY', PERMISSION_CARD_SHADOW_OFFSET_Y, 6)
  check('po.cardBorder', PERMISSION_CARD_BORDER_WIDTH, 1)
  check('po.separator', PERMISSION_SEPARATOR_HEIGHT, 0.5)
  check('po.separatorInset', PERMISSION_SEPARATOR_INSET, 18)
  check('po.notesTop', PERMISSION_NOTES_TOP_PADDING, 20)
  check('po.bottom', PERMISSION_PAGE_BOTTOM_PADDING, 28)
  check('po.spacer', PERMISSION_FOOTER_SPACER_MIN, 18)

  check('po.rowHeight', PERMISSION_ROW_HEIGHT, 76)
  check('po.rowSpacing', PERMISSION_ROW_SPACING, 14)
  check('po.rowPadding', PERMISSION_ROW_HORIZONTAL_PADDING, 18)
  check('po.iconSize', PERMISSION_ROW_ICON_SIZE, 40)
  check('po.iconRadius', PERMISSION_ROW_ICON_CORNER_RADIUS, 11)
  check('po.iconAlpha', PERMISSION_ROW_ICON_ALPHA, 0.07)
  check('po.rowTextSpacing', PERMISSION_ROW_TEXT_SPACING, 5)
  check('po.rowTitleFont', PERMISSION_ROW_TITLE_FONT_SIZE, 14)
  check('po.rowPurposeFont', PERMISSION_ROW_PURPOSE_FONT_SIZE, 12)
  check('po.rowActionSpacer', PERMISSION_ROW_ACTION_SPACER_MIN, 12)
  check('po.actionWidth', PERMISSION_ROW_ACTION_WIDTH, 92)
  check('po.actionHeight', PERMISSION_ROW_ACTION_HEIGHT, 34)
  check('po.grantedScale', PERMISSION_GRANTED_SCALE, 0.86)
  check('po.rowAnimResponse', PERMISSION_ROW_ANIMATION.response, 0.4)
  check('po.rowAnimDamping', PERMISSION_ROW_ANIMATION.dampingFraction, 0.86)

  check('po.actionH', PERMISSION_ACTION_HEIGHT, 34)
  check('po.actionRadius', PERMISSION_ACTION_CORNER_RADIUS, 10)
  check('po.actionSpacing', PERMISSION_ACTION_SPACING, 8)
  check('po.actionFont', PERMISSION_ACTION_FONT_SIZE, 13)
  check('po.titleReview', PERMISSION_ACTION_TITLE_REVIEW, '完成')
  check('po.titleEntry', PERMISSION_ACTION_TITLE_ENTRY, '进入 DogSC')
  check('po.actionTitleReview', permissionActionTitle(true), '完成')
  check('po.actionTitleEntry', permissionActionTitle(false), '进入 DogSC')

  check('po.introOffset', PERMISSION_INTRO_OFFSET_Y, 16)
  check('po.introResponse', PERMISSION_INTRO_RESPONSE, 0.62)
  check('po.introDamping', PERMISSION_INTRO_DAMPING, 0.86)
  check('po.introDelayStep', PERMISSION_INTRO_DELAY_PER_ORDER, 0.07)
  check('po.introShown', permissionIntroIsShown(true), true)
  check('po.introOpacityShown', permissionIntroOpacity(true), 1)
  check('po.introOpacityHidden', permissionIntroOpacity(false), 0)
  check('po.introOffsetShown', permissionIntroOffsetY(true), 0)
  check('po.introOffsetHidden', permissionIntroOffsetY(false), 16)
  check('po.introDelay0', permissionIntroDelay(0), 0)
  check('po.introDelay3', permissionIntroDelay(3), 0.21)
  check('po.introDelayNegative', permissionIntroDelay(-2), 0)
  check('po.introAnimates', permissionIntroAnimates(true), true)
  check('po.headerOpacityAnimating', permissionHeaderOpacity(true), 0)
  check('po.headerOpacityIdle', permissionHeaderOpacity(false), 1)
  check('po.hitTestAnimating', permissionPageAcceptsHitTesting(true), false)
  check('po.hitTestIdle', permissionPageAcceptsHitTesting(false), true)

  check('po.primaryPressed', permissionPrimaryFillAlpha(true, true), 0.82)
  check('po.primaryHovered', permissionPrimaryFillAlpha(false, true), 1.0)
  check('po.primaryIdle', permissionPrimaryFillAlpha(false, false), 0.94)
  check('po.secondaryPressed', permissionSecondaryFillAlpha(true, false), 0.16)
  check('po.secondaryHovered', permissionSecondaryFillAlpha(false, true), 0.14)
  check('po.secondaryIdle', permissionSecondaryFillAlpha(false, false), 0.08)
  check('po.focusFocused', permissionFocusStrokeAlpha(true, false), 0.6)
  check('po.focusPrimaryIdle', permissionFocusStrokeAlpha(false, true), 0)
  check('po.focusSecondaryIdle', permissionFocusStrokeAlpha(false, false), 0.12)
  check('po.focusLineFocused', permissionFocusLineWidth(true), 1.5)
  check('po.focusLineIdle', permissionFocusLineWidth(false), 0.75)
  check('po.pressShadow', permissionPressShadowAlpha(true), 0)
  check('po.restShadow', permissionPressShadowAlpha(false), 0.2)
  check('po.pressShadowRadius', PERMISSION_PRESS_SHADOW_RADIUS, 3)
  check('po.pressShadowY', PERMISSION_PRESS_SHADOW_OFFSET_Y, 1)
  check('po.pressScale', permissionPressScale(true, false), 0.98)
  check('po.pressScaleReduced', permissionPressScale(true, true), 1)
  check('po.hoverDuration', PERMISSION_HOVER_DURATION, 0.14)
  check('po.pressDuration', PERMISSION_PRESS_DURATION, 0.12)

  check('po.noteCount', PERMISSION_NOTE_LABELS.length, 2)
  check('po.note0', PERMISSION_NOTE_LABELS[0], '返回后自动检查')
  check('po.note1', PERMISSION_NOTE_LABELS[1], '摄像头和麦克风在启用时再授权')
  check('po.symbol0', PERMISSION_NOTE_SYMBOLS[0], 'checkmark.circle')
  check('po.symbol1', PERMISSION_NOTE_SYMBOLS[1], 'video')
  check('po.notesHSpacing', PERMISSION_NOTES_HORIZONTAL_SPACING, 20)
  check('po.notesVSpacing', PERMISSION_NOTES_VERTICAL_SPACING, 6)
  check('po.notesFont', PERMISSION_NOTES_FONT_SIZE, 12)
  check('po.grantedLabel', PERMISSION_GRANTED_LABEL, '已授权')
  check('po.settingsLabel', PERMISSION_OPEN_SETTINGS_LABEL, '打开设置')
  check('po.dragTitle', PERMISSION_DRAG_ASSISTANT_TITLE, '找不到 DogSC？')
  check('po.settingsA11y', permissionOpenSettingsAccessibilityLabel('屏幕录制'), '打开屏幕录制设置')
  check('po.centerA11y', permissionCenterAccessibilityLabel('位置'), '居中位置')
  check('po.dragMessage', permissionDragAssistantMessage('屏幕录制'), '把图标拖入“屏幕录制”列表，再打开开关。')

  check('po.tourScreen', PERMISSION_TOUR_TARGET_SCREEN, 'permission.screen')
  check('po.tourPointer', PERMISSION_TOUR_TARGET_POINTER, 'permission.pointer')
  check('po.tourFinish', PERMISSION_TOUR_TARGET_FINISH, 'permission.finish')
  check('po.tourRowRadius', PERMISSION_ROW_TOUR_RADIUS, 15)
  check('po.tourFinishRadius', PERMISSION_FINISH_TOUR_RADIUS, 10)
  check('po.pollInterval', PERMISSION_POLL_INTERVAL_SECONDS, 1)
  check('po.pollContinuesSetup', permissionPollingContinues({ phaseIsSetup: true, isReview: false }), true)
  check('po.pollContinuesReview', permissionPollingContinues({ phaseIsSetup: false, isReview: true }), true)
  check('po.pollStops', permissionPollingContinues({ phaseIsSetup: false, isReview: false }), false)
  check('po.pollVerify', permissionPollingAction({ phaseIsSetup: true, isReview: true }), 'verify')
  check('po.pollRefresh', permissionPollingAction({ phaseIsSetup: false, isReview: true }), 'refresh')
  check('po.pollStop', permissionPollingAction({ phaseIsSetup: false, isReview: false }), 'stop')

  check('po.dragIcon', PERMISSION_DRAG_ICON_SIZE, 72)
  check('po.dragCardH', PERMISSION_DRAG_CARD_HEIGHT, 116)
  check('po.dragCardRadius', PERMISSION_DRAG_CARD_CORNER_RADIUS, 18)
  check('po.dragPadding', PERMISSION_DRAG_CARD_PADDING, 22)
  check('po.dragSpacing', PERMISSION_DRAG_SPACING, 18)
  check('po.dragIconHover', permissionDragIconAlpha(true), 0.14)
  check('po.dragIconIdle', permissionDragIconAlpha(false), 0.07)
  check('po.dragIconRadius', PERMISSION_DRAG_ICON_CORNER_RADIUS, 15)
  check('po.dragIconShadow', PERMISSION_DRAG_ICON_SHADOW_RADIUS, 6)
  check('po.dragIconShadowY', PERMISSION_DRAG_ICON_SHADOW_OFFSET_Y, 3)
  check('po.dragCardShadow', PERMISSION_DRAG_CARD_SHADOW_RADIUS, 10)
  check('po.dragCardShadowY', PERMISSION_DRAG_CARD_SHADOW_OFFSET_Y, 4)
  check('po.dragCardBorder', PERMISSION_DRAG_CARD_BORDER_ALPHA, 0.12)
  check('po.dragCardBorderW', PERMISSION_DRAG_CARD_BORDER_WIDTH, 1)
  check('po.dragTextSpacing', PERMISSION_DRAG_TEXT_SPACING, 7)
  check('po.dragTitleFont', PERMISSION_DRAG_TITLE_FONT_SIZE, 15)
  check('po.dragMessageFont', PERMISSION_DRAG_MESSAGE_FONT_SIZE, 13)

  const poAccess = permissionOnboardingTourAccess({
    screenRecordingPermissionForOnboarding: true, accessibilityPermission: false })
  check('po.accessScreen', poAccess.screen, true)
  check('po.accessAccessibility', poAccess.accessibility, false)
  check('po.entryVisible', permissionEntryButtonVisible(true), true)
  check('po.entryHidden', permissionEntryButtonVisible(false), false)
  check('po.a11yID', PERMISSION_ACCESSIBILITY_IDENTIFIER, 'permission.gate')
  check('po.cardHeight2', permissionCardHeight(76, 2), 152.5)
  check('po.cardHeight1', permissionCardHeight(76, 1), 76)
  check('po.cardHeight0', permissionCardHeight(76, 0), 0)
  check('po.cardHeight3', permissionCardHeight(76, 3), 229)

  // ================ 轨道收尾
  check('rt.intentCommit', recordingTrackFinalizationIntentKey({ kind: 'commit' }), 'commit')
  check('rt.intentDiscardRestart',
    recordingTrackFinalizationIntentKey({ kind: 'discard', restart: true }), 'discard:restart')
  check('rt.intentDiscardHold',
    recordingTrackFinalizationIntentKey({ kind: 'discard', restart: false }), 'discard:hold')
  check('rt.intentRollback',
    recordingTrackFinalizationIntentKey({ kind: 'rollbackFailedPreparation' }), 'rollback')

  check('rt.targetCount', RECORDING_TRACK_STOP_TARGETS.length, 4)
  check('rt.target0', RECORDING_TRACK_STOP_TARGETS[0], 'screen')
  check('rt.target3', RECORDING_TRACK_STOP_TARGETS[3], 'microphone')
  check('rt.nameScreen', recordingTrackStopTargetDisplayName('screen'), '屏幕')
  check('rt.nameDevice', recordingTrackStopTargetDisplayName('iosDevice'), 'iPhone/iPad')
  check('rt.nameCamera', recordingTrackStopTargetDisplayName('camera'), '摄像头')
  check('rt.nameMic', recordingTrackStopTargetDisplayName('microphone'), '麦克风')
  check('rt.stopMessage', recordingTrackStopFailureMessage('screen', '句柄无效'),
    '屏幕轨道停止失败：句柄无效')

  check('rt.rollbackBare', recordingPreparationRollbackMessage({
    startFailureMessage: '起不来', stopFailures: [] }), '起不来')
  const rtFailure = recordingTrackStopFailure({
    target: 'screen', domain: 'AVFoundation', code: -11800, message: '句柄无效' })
  check('rt.failureDomain', rtFailure.domain, 'AVFoundation')
  check('rt.failureCode', rtFailure.code, -11800)
  check('rt.rollbackJoined', recordingPreparationRollbackMessage({
    startFailureMessage: '起不来', stopFailures: [rtFailure] }), '起不来；屏幕轨道停止失败：句柄无效')
  check('rt.rollbackTwoFailures', recordingPreparationRollbackMessage({
    startFailureMessage: '起不来',
    stopFailures: [rtFailure, recordingTrackStopFailure({
      target: 'microphone', domain: 'CoreAudio', code: 1, message: '设备占用' })] }),
    '起不来；屏幕轨道停止失败：句柄无效；麦克风轨道停止失败：设备占用')

  check('rt.errStale', RECORDING_TRACK_FINALIZER_ERRORS['stale-run'],
    '这次录制已结束或已被替换，不能再停止它的轨道。')
  check('rt.errConflict', recordingTrackFinalizerErrorDescription('intent-conflict'),
    '这次录制已经按另一种方式结束，不能在写入过程中改变结束意图。')
  check('rt.errAnother', recordingTrackFinalizerErrorDescription('another-run-finalizing'),
    '另一次录制仍在结束写入，不能同时停止新的录制。')

  const rtBase = { requestRunID: 'r1', requestIntentKey: 'commit' }
  check('rt.decReuse', recordingTrackFinalizerDecision({ ...rtBase,
    completedRunID: 'r1', completedIntentKey: 'commit', activeRunID: null, activeIntentKey: null,
    currentRunID: 'r1' }), 'reuse-completed')
  check('rt.decConflictCompleted', recordingTrackFinalizerDecision({ ...rtBase,
    completedRunID: 'r1', completedIntentKey: 'discard:hold', activeRunID: null,
    activeIntentKey: null, currentRunID: 'r1' }), 'intent-conflict-completed')
  check('rt.decJoin', recordingTrackFinalizerDecision({ ...rtBase,
    completedRunID: null, completedIntentKey: null, activeRunID: 'r1', activeIntentKey: 'commit',
    currentRunID: 'r1' }), 'join-active')
  check('rt.decConflictActive', recordingTrackFinalizerDecision({ ...rtBase,
    completedRunID: null, completedIntentKey: null, activeRunID: 'r1',
    activeIntentKey: 'discard:restart', currentRunID: 'r1' }), 'intent-conflict-active')
  check('rt.decAnotherRun', recordingTrackFinalizerDecision({ ...rtBase,
    completedRunID: null, completedIntentKey: null, activeRunID: 'r2', activeIntentKey: 'commit',
    currentRunID: 'r1' }), 'another-run-finalizing')
  check('rt.decStart', recordingTrackFinalizerDecision({ ...rtBase,
    completedRunID: null, completedIntentKey: null, activeRunID: null, activeIntentKey: null,
    currentRunID: 'r1' }), 'start')
  check('rt.decStale', recordingTrackFinalizerDecision({ ...rtBase,
    completedRunID: null, completedIntentKey: null, activeRunID: null, activeIntentKey: null,
    currentRunID: 'r2' }), 'stale-run')
  // active 优先于 stale 判定：即便 currentRunID 已换，也要先报「另一个还在收尾」
  check('rt.decActiveBeforeStale', recordingTrackFinalizerDecision({ ...rtBase,
    completedRunID: null, completedIntentKey: null, activeRunID: 'r2', activeIntentKey: 'commit',
    currentRunID: 'r9' }), 'another-run-finalizing')

  check('rt.bitScreen', RECORDING_TRACK_BIT.screen, 1)
  check('rt.bitDevice', RECORDING_TRACK_BIT.device, 2)
  check('rt.bitCamera', RECORDING_TRACK_BIT.camera, 4)
  check('rt.bitMic', RECORDING_TRACK_BIT.microphone, 8)
  check('rt.bitPointer', RECORDING_TRACK_BIT.pointer, 16)
  check('rt.startedScreen', recordingTrackFinalizationTrackStarted(3, 'screen'), true)
  check('rt.startedCamera', recordingTrackFinalizationTrackStarted(3, 'camera'), false)
  check('rt.freezePointerYes', recordingTrackFinalizerFreezesPointer(16), true)
  check('rt.freezePointerNo', recordingTrackFinalizerFreezesPointer(8), false)

  check('rt.clearActive', recordingTrackFinalizerClearsActive({ activeRunID: 'r1',
    activeIntentKey: 'commit', requestRunID: 'r1', requestIntentKey: 'commit' }), true)
  check('rt.clearActiveOtherRun', recordingTrackFinalizerClearsActive({ activeRunID: 'r2',
    activeIntentKey: 'commit', requestRunID: 'r1', requestIntentKey: 'commit' }), false)
  check('rt.clearActiveOtherIntent', recordingTrackFinalizerClearsActive({ activeRunID: 'r1',
    activeIntentKey: 'discard:hold', requestRunID: 'r1', requestIntentKey: 'commit' }), false)

  const rtBits = { deviceTrackBit: 2, screenTrackBit: 1 }
  check('rt.primaryDeviceFirst', recordingTrackFinalizerPrimaryTarget({ startedTracks: 3, ...rtBits }),
    'iosDevice')
  check('rt.primaryScreen', recordingTrackFinalizerPrimaryTarget({ startedTracks: 1, ...rtBits }),
    'screen')
  check('rt.primaryNone', recordingTrackFinalizerPrimaryTarget({ startedTracks: 0, ...rtBits }), null)
  check('rt.outcomeOrderCount', RECORDING_TRACK_FINALIZER_OUTCOME_TARGETS.length, 3)
  check('rt.outcomeOrder0', RECORDING_TRACK_FINALIZER_OUTCOME_TARGETS[0], 'primary')

  const rtAuxBoth = recordingTrackFinalizerAuxiliaryTargets(12)
  check('rt.auxBothCount', rtAuxBoth.length, 2)
  check('rt.auxBoth0', rtAuxBoth[0], 'camera')
  check('rt.auxBoth1', rtAuxBoth[1], 'microphone')
  check('rt.auxCameraOnly', recordingTrackFinalizerAuxiliaryTargets(4).length, 1)
  check('rt.auxNone', recordingTrackFinalizerAuxiliaryTargets(1).length, 0)

  const rtScreenOutcome = { target: 'screen', outputURL: 'file:///a.mp4', failure: null }
  const rtOutcomes = recordingTrackFinalizationOutcomes({
    primary: rtScreenOutcome, camera: null, microphone: null })
  check('rt.outcomesCount', rtOutcomes.length, 1)
  check('rt.outcomesTarget', rtOutcomes[0].target, 'screen')
  check('rt.failuresNone', recordingTrackFinalizationFailures(rtOutcomes).length, 0)
  check('rt.outputURL', recordingTrackFinalizationOutputURL(rtOutcomes, 'screen'), 'file:///a.mp4')
  check('rt.outputURLMissing', recordingTrackFinalizationOutputURL(rtOutcomes, 'camera'), null)
  check('rt.succeeded', recordingTrackStopSucceeded(rtScreenOutcome), true)
  check('rt.failed', recordingTrackStopSucceeded({ target: 'screen', outputURL: null,
    failure: rtFailure }), false)
  check('rt.failuresOne', recordingTrackFinalizationFailures([{ target: 'screen',
    outputURL: null, failure: rtFailure }]).length, 1)

  check('rt.pendingScreen', recordingTrackFinalizerPendingCount(1), 1)
  check('rt.pendingDeviceScreen', recordingTrackFinalizerPendingCount(3), 1)
  check('rt.pendingAuxOnly', recordingTrackFinalizerPendingCount(12), 2)
  check('rt.pendingAll', recordingTrackFinalizerPendingCount(31), 3)
  check('rt.pendingPointerOnly', recordingTrackFinalizerPendingCount(16), 0)

  // ================ 胶片条
  check('fs.revealDuration', FILMSTRIP_REVEAL_DURATION, 0.18)
  check('fs.tickInterval', FILMSTRIP_TICK_INTERVAL, 1 / 30)
  check('fs.cleanupDelay', FILMSTRIP_CLEANUP_DELAY_MS, 180)
  check('fs.minimumTile', FILMSTRIP_MINIMUM_TILE_WIDTH, 40)
  check('fs.defaultAspect', FILMSTRIP_DEFAULT_ASPECT, 16 / 9)
  check('fs.timeScale', FILMSTRIP_TIME_SCALE, 600)
  check('fs.gridSteps', FILMSTRIP_GRID_STEPS_PER_SECOND, 15)
  check('fs.gridMultiplier', FILMSTRIP_GRID_MULTIPLIER, 40)
  check('fs.maxTolerance', FILMSTRIP_MAXIMUM_TOLERANCE, 0.12)
  check('fs.toleranceBuckets', FILMSTRIP_TOLERANCE_BUCKETS_PER_SECOND, 50)
  check('fs.toleranceScale', FILMSTRIP_TOLERANCE_BUCKET_SCALE, 12)
  check('fs.priorityDelay', FILMSTRIP_PRIORITY_DELAY_MS, 45)
  check('fs.bufferedDelay', FILMSTRIP_BUFFERED_DELAY_MS, 180)
  check('fs.retryAttempts', FILMSTRIP_RETRY_ATTEMPTS, 3)
  check('fs.retryDelays', FILMSTRIP_RETRY_DELAYS_MS.length, 2)
  check('fs.retryDelay0', FILMSTRIP_RETRY_DELAYS_MS[0], 300)
  check('fs.retryDelay1', FILMSTRIP_RETRY_DELAYS_MS[1], 1200)
  check('fs.publishBatch', FILMSTRIP_PUBLISH_BATCH, 3)
  check('fs.cacheMultiplier', FILMSTRIP_CACHE_LIMIT_MULTIPLIER, 2)
  check('fs.cacheMin', FILMSTRIP_CACHE_LIMIT_MINIMUM, 32)
  check('fs.cacheMax', FILMSTRIP_CACHE_LIMIT_MAXIMUM, 160)
  check('fs.logger', FILMSTRIP_LOGGER_CATEGORY, 'timeline-filmstrip')

  check('fs.aspect', filmstripSourceAspect(1920, 1080), 1920 / 1080, 1e-12)
  check('fs.aspectZeroWidth', filmstripSourceAspect(0, 1080), 16 / 9, 1e-12)
  check('fs.aspectZeroHeight', filmstripSourceAspect(1920, 0), 16 / 9, 1e-12)
  check('fs.tileWidth', filmstripTileWidth(64, 1920 / 1080), 64 * (1920 / 1080), 1e-12)
  check('fs.tileWidthMinimum', filmstripTileWidth(10, 1), 40)
  check('fs.rangeBasic', filmstripVisibleIndexRange({
    tileWidth: 100, visibleLower: 250, visibleUpper: 1000, canvasWidth: 800 }).first, 2)
  check('fs.rangeBasicEnd', filmstripVisibleIndexRange({
    tileWidth: 100, visibleLower: 250, visibleUpper: 1000, canvasWidth: 800 }).end, 8)
  check('fs.rangeNegativeLower', filmstripVisibleIndexRange({
    tileWidth: 100, visibleLower: -50, visibleUpper: 100, canvasWidth: 800 }).first, 0)
  check('fs.rangeNegativeEnd', filmstripVisibleIndexRange({
    tileWidth: 100, visibleLower: -50, visibleUpper: 100, canvasWidth: 800 }).end, 1)
  check('fs.rangeZeroTile', filmstripVisibleIndexRange({
    tileWidth: 0, visibleLower: 0, visibleUpper: 100, canvasWidth: 800 }).end, 0)

  check('fs.roundHalf', filmstripRoundHalfAwayFromZero(0.5), 1)
  check('fs.roundTwoHalf', filmstripRoundHalfAwayFromZero(2.5), 3)
  check('fs.roundNegHalf', filmstripRoundHalfAwayFromZero(-0.5), -1)
  check('fs.roundDown', filmstripRoundHalfAwayFromZero(1.4), 1)
  check('fs.roundNegDown', filmstripRoundHalfAwayFromZero(-1.4), -1)

  const fsTiles = filmstripVisibleTiles({
    sizeWidth: 800, sizeHeight: 64, sourceWidth: 1920, sourceHeight: 1080,
    sourceStart: 0, sourceDuration: 10, visibleLower: 0, visibleUpper: 800 })
  check('fs.tilesCount', fsTiles.length, 8)
  check('fs.tile0Origin', fsTiles[0].origin, 0)
  check('fs.tile0Width', fsTiles[0].width, 64 * (1920 / 1080), 1e-9)
  check('fs.tile0Time', fsTiles[0].sample.timeValue, 440)
  check('fs.tile0Tolerance', fsTiles[0].sample.toleranceValue, 72)
  check('fs.tile7Origin', fsTiles[7].origin, 7 * 64 * (1920 / 1080), 1e-9)
  check('fs.tile7Width', fsTiles[7].width, 800 - 7 * 64 * (1920 / 1080), 1e-9)
  // 末块中心越过片段终点 → 时间值被 lastTimeValue（5999）夹住
  check('fs.tile7TimeClamped', fsTiles[7].sample.timeValue, 5999)
  check('fs.tile7ToleranceZero', fsTiles[7].sample.toleranceValue, 0)
  check('fs.tilesEmptyWhenPadding', filmstripVisibleTiles({
    sizeWidth: 800, sizeHeight: 0, sourceWidth: 1920, sourceHeight: 1080,
    sourceStart: 0, sourceDuration: 10, visibleLower: 0, visibleUpper: 800 }).length, 0)
  check('fs.tilesEmptyWhenDuration', filmstripVisibleTiles({
    sizeWidth: 800, sizeHeight: 64, sourceWidth: 1920, sourceHeight: 1080,
    sourceStart: 0, sourceDuration: 0, visibleLower: 0, visibleUpper: 800 }).length, 0)
  check('fs.tilesEmptyWhenLeft', filmstripVisibleTiles({
    sizeWidth: 800, sizeHeight: 64, sourceWidth: 1920, sourceHeight: 1080,
    sourceStart: 0, sourceDuration: 10, visibleLower: 900, visibleUpper: 1000 }).length, 0)

  check('fs.toleranceCapped', filmstripToleranceValue({
    width: 300, canvasWidth: 800, sourceStart: 0, sourceDuration: 10, time: 5 }), 72)
  // 到右边界只剩 0.1 秒；floor(0.0999999... × 50) = 4 → 48（不是 60）
  check('fs.toleranceBounded', filmstripToleranceValue({
    width: 100, canvasWidth: 800, sourceStart: 0, sourceDuration: 10, time: 9.9 }), 48)
  check('fs.toleranceNegativeClamped', filmstripToleranceValue({
    width: 100, canvasWidth: 800, sourceStart: 0, sourceDuration: 10, time: -5 }), 0)

  const fsPriority = filmstripPriorityTiles(fsTiles, 200, 400)
  // 瓦片宽 113.78：索引 1 的右界 227.6、3 的左界 341.3，半重叠也算优先
  check('fs.priorityCount', fsPriority.length, 3)
  check('fs.priorityFirst', fsPriority[0].index, 1)
  check('fs.prioritySecond', fsPriority[1].index, 2)

  const fsSamples = filmstripOrderedSamples(fsTiles,
    new Set([fsTiles[7].index, fsTiles[6].index]))
  check('fs.samplesDeduped', fsSamples.length, fsTiles.length)
  check('fs.samplesPriorityFirst', fsSamples[0].timeValue, fsTiles[6].sample.timeValue)
  const fsSameTime = [
    { index: 0, origin: 0, width: 50, sample: { timeValue: 100, toleranceValue: 0 } },
    { index: 1, origin: 50, width: 50, sample: { timeValue: 100, toleranceValue: 24 } },
  ]
  check('fs.samplesCollapsed', filmstripOrderedSamples(fsSameTime, new Set()).length, 1)

  check('fs.currentOK', filmstripRequestIsCurrent({ cancelled: false, requestGeneration: 3,
    currentGeneration: 3, requestSource: { inputID: 'a', timeOffset: 0 },
    currentSource: { inputID: 'a', timeOffset: 0 } }), true)
  check('fs.currentCancelled', filmstripRequestIsCurrent({ cancelled: true, requestGeneration: 3,
    currentGeneration: 3, requestSource: { inputID: 'a', timeOffset: 0 },
    currentSource: { inputID: 'a', timeOffset: 0 } }), false)
  check('fs.currentGenerationChanged', filmstripRequestIsCurrent({ cancelled: false,
    requestGeneration: 2, currentGeneration: 3, requestSource: { inputID: 'a', timeOffset: 0 },
    currentSource: { inputID: 'a', timeOffset: 0 } }), false)
  check('fs.currentOffsetChanged', filmstripRequestIsCurrent({ cancelled: false,
    requestGeneration: 3, currentGeneration: 3, requestSource: { inputID: 'a', timeOffset: 0 },
    currentSource: { inputID: 'a', timeOffset: 1.5 } }), false)
  check('fs.identityBothNull', filmstripSourceIdentityEquals(null, null), true)
  check('fs.identityOneNull', filmstripSourceIdentityEquals(null,
    { inputID: 'a', timeOffset: 0 }), false)
  check('fs.identityEqual', filmstripSourceIdentityEquals({ inputID: 'a', timeOffset: 2 },
    { inputID: 'a', timeOffset: 2 }), true)
  check('fs.identityInputDiff', filmstripSourceIdentityEquals({ inputID: 'a', timeOffset: 2 },
    { inputID: 'b', timeOffset: 2 }), false)

  check('fs.shouldLoad', filmstripShouldLoad({ isEnabled: true, isEditorActive: true,
    hasSource: true, sampleCount: 3 }), true)
  check('fs.shouldLoadDisabled', filmstripShouldLoad({ isEnabled: false, isEditorActive: true,
    hasSource: true, sampleCount: 3 }), false)
  check('fs.shouldLoadInactive', filmstripShouldLoad({ isEnabled: true, isEditorActive: false,
    hasSource: true, sampleCount: 3 }), false)
  check('fs.shouldLoadNoSource', filmstripShouldLoad({ isEnabled: true, isEditorActive: true,
    hasSource: false, sampleCount: 3 }), false)
  check('fs.delayPriority', filmstripInitialDelayMs(false), 45)
  check('fs.delayBuffered', filmstripInitialDelayMs(true), 180)
  check('fs.retryDelayFirst', filmstripRetryDelayMs(0), 300)
  check('fs.retryDelaySecond', filmstripRetryDelayMs(1), 1200)
  check('fs.retryDelayExhausted', filmstripRetryDelayMs(2), null)
  check('fs.retryYes0', filmstripShouldRetry(0), true)
  check('fs.retryYes1', filmstripShouldRetry(1), true)
  check('fs.retryNo2', filmstripShouldRetry(2), false)

  check('fs.publishFirst', filmstripShouldPublishAfterDecode({ hasPublishedNewFrame: false,
    unpublishedCount: 1 }), true)
  check('fs.publishBatchTwo', filmstripShouldPublishAfterDecode({ hasPublishedNewFrame: true,
    unpublishedCount: 2 }), false)
  check('fs.publishBatchThree', filmstripShouldPublishAfterDecode({ hasPublishedNewFrame: true,
    unpublishedCount: 3 }), true)

  check('fs.revealHalf', filmstripRevealProgress(0, 90), 0.5, 1e-9)
  check('fs.revealClamped', filmstripRevealProgress(0, 500), 1)
  check('fs.revealNegative', filmstripRevealProgress(1000, 900), 0)
  check('fs.revealOpacityHalf', filmstripRevealOpacity(0.5), 0.875, 1e-9)
  check('fs.revealOpacityZero', filmstripRevealOpacity(0), 0)
  check('fs.revealOpacityOne', filmstripRevealOpacity(1), 1)
  check('fs.crossfadeYes', filmstripUsesCrossfade({ exactFrameExists: true, hasReveal: true,
    elapsedSeconds: 0.05 }), true)
  check('fs.crossfadeNoExact', filmstripUsesCrossfade({ exactFrameExists: false, hasReveal: true,
    elapsedSeconds: 0.05 }), false)
  check('fs.crossfadeExpired', filmstripUsesCrossfade({ exactFrameExists: true, hasReveal: true,
    elapsedSeconds: 0.2 }), false)
  check('fs.pruneYes', filmstripPrunesReveal({ startedAtMs: 0, nowMs: 200 }), true)
  check('fs.pruneNo', filmstripPrunesReveal({ startedAtMs: 0, nowMs: 100 }), false)

  check('fs.nearestExact', filmstripNearestTime(200, [100, 200, 300]), 200)
  check('fs.nearestCloser', filmstripNearestTime(240, [100, 200, 300]), 200)
  // 等距取更早的一帧：250 到 200 与 300 都是 50
  check('fs.nearestTieEarlier', filmstripNearestTime(250, [100, 200, 300]), 200)
  check('fs.nearestEmpty', filmstripNearestTime(100, []), null)

  const fsMerged = filmstripMergeFrames(new Map([[1, 'local']]), new Map([[1, 'shared'], [2, 'shared2']]))
  check('fs.mergeKeepsLocal', fsMerged.get(1), 'local')
  check('fs.mergeAddsShared', fsMerged.get(2), 'shared2')
  const fsCompat = filmstripCompatibleTimes({ times: [0, 600, 6000, 12000],
    sourceStart: 0, sourceDuration: 10 })
  check('fs.compatibleCount', fsCompat.length, 2)
  check('fs.compatibleLast', fsCompat[1], 600)

  check('fs.cacheMin', filmstripCacheLimit(10), 32)
  check('fs.cacheMid', filmstripCacheLimit(50), 100)
  check('fs.cacheMax', filmstripCacheLimit(100), 160)
  check('fs.rankPriority', filmstripRetentionRank({ timeValue: 5,
    priorityTimes: new Set([5]), requestedTimes: new Set([5]) }), 0)
  check('fs.rankRequested', filmstripRetentionRank({ timeValue: 5,
    priorityTimes: new Set(), requestedTimes: new Set([5]) }), 1)
  check('fs.rankOther', filmstripRetentionRank({ timeValue: 5,
    priorityTimes: new Set(), requestedTimes: new Set() }), 2)
  const fsOrder = filmstripRetentionOrder({ times: [100, 300, 200, 50],
    priorityTimes: new Set([100]), requestedTimes: new Set([100, 300]), centerTimeValue: 200 })
  check('fs.order0', fsOrder[0], 100)
  check('fs.order1', fsOrder[1], 300)
  check('fs.order2', fsOrder[2], 200)
  check('fs.order3', fsOrder[3], 50)
  check('fs.center', filmstripCenterTimeValue([{ timeValue: 100, toleranceValue: 0 },
    { timeValue: 300, toleranceValue: 0 }]), 200)
  check('fs.centerEmpty', filmstripCenterTimeValue([]), 0)

  const fsReveal = filmstripRevealTargets({ retainedTimes: [10, 20, 30],
    previousTimes: [20], reducesMotion: false })
  check('fs.revealTargetsCount', fsReveal.length, 2)
  check('fs.revealTargets0', fsReveal[0], 10)
  check('fs.revealReducedMotion', filmstripRevealTargets({ retainedTimes: [10],
    previousTimes: [], reducesMotion: true }).length, 0)

  const fsExactRect = filmstripTileRect({ tileOrigin: 100, tileWidth: 64 * (1920 / 1080),
    drawingOrigin: 0, frameWidth: 1920, frameHeight: 1080, height: 64 })
  check('fs.rectExactX', fsExactRect.x, 100, 1e-9)
  check('fs.rectExactY', fsExactRect.y, 0, 1e-9)
  check('fs.rectExactW', fsExactRect.width, 64 * (1920 / 1080), 1e-9)
  check('fs.rectExactH', fsExactRect.height, 64, 1e-9)
  // 瓦片被压到 40 宽时画面横向出血（由调用方裁掉）
  const fsCropRect = filmstripTileRect({ tileOrigin: 0, tileWidth: 40,
    drawingOrigin: 0, frameWidth: 1920, frameHeight: 1080, height: 64 })
  check('fs.rectCropX', fsCropRect.x, (40 - 64 * (1920 / 1080)) / 2, 1e-9)
  check('fs.rectCropW', fsCropRect.width, 64 * (1920 / 1080), 1e-9)

  const fsMetrics = filmstripCanvasMetrics(fsTiles)
  check('fs.metricsOrigin', fsMetrics.drawingOrigin, 0)
  // 末块宽度被画布右界夹到 3.56，所以总长正好是画布宽 800
  check('fs.metricsEnd', fsMetrics.drawingEnd, 800, 1e-9)
  check('fs.metricsEmptyWidth', filmstripCanvasMetrics([]).canvasWidth, 1)
  check('fs.pausedNoReveal', filmstripTimelinePaused({ revealCount: 0, isEnabled: true,
    isEditorActive: true }), true)
  check('fs.pausedDisabled', filmstripTimelinePaused({ revealCount: 1, isEnabled: false,
    isEditorActive: true }), true)
  check('fs.pausedInactive', filmstripTimelinePaused({ revealCount: 1, isEnabled: true,
    isEditorActive: false }), true)
  check('fs.running', filmstripTimelinePaused({ revealCount: 1, isEnabled: true,
    isEditorActive: true }), false)

  // ================ 工作区表面
  check('ws.floatingRadius', EDITOR_FLOATING_CORNER_RADIUS, 20)
  check('ws.floatingShadowCount', EDITOR_FLOATING_SHADOWS.length, 3)
  check('ws.contactRadius', EDITOR_FLOATING_SHADOWS[0].radius, 1.5)
  check('ws.contactY', EDITOR_FLOATING_SHADOWS[0].offsetY, 1)
  check('ws.softRadius', EDITOR_FLOATING_SHADOWS[1].radius, 18)
  check('ws.softY', EDITOR_FLOATING_SHADOWS[1].offsetY, 9)
  check('ws.ambientRadius', EDITOR_FLOATING_SHADOWS[2].radius, 44)
  check('ws.ambientY', EDITOR_FLOATING_SHADOWS[2].offsetY, 22)
  check('ws.capsuleCount', EDITOR_CAPSULE_SHADOWS.length, 3)
  check('ws.capsuleSoftAlpha', EDITOR_CAPSULE_SHADOWS[1].alpha, 0.75)
  check('ws.capsuleSoftRadius', EDITOR_CAPSULE_SHADOWS[1].radius, 14)
  check('ws.capsuleAmbientAlpha', EDITOR_CAPSULE_SHADOWS[2].alpha, 0.8)
  check('ws.capsuleAmbientRadius', EDITOR_CAPSULE_SHADOWS[2].radius, 30)
  check('ws.islandOutline', EDITOR_ISLAND_OUTLINE_WIDTH, 0.5)
  check('ws.islandInset', EDITOR_ISLAND_HIGHLIGHT_INSET, 0.5)
  check('ws.islandHighlight', EDITOR_ISLAND_HIGHLIGHT_WIDTH, 1)

  check('ws.insertionX1', EDITOR_SWAP_INSERTION.x1, 0.2)
  check('ws.insertionY1', EDITOR_SWAP_INSERTION.y1, 0.8)
  check('ws.insertionX2', EDITOR_SWAP_INSERTION.x2, 0.2)
  check('ws.insertionY2', EDITOR_SWAP_INSERTION.y2, 1)
  check('ws.insertionDuration', EDITOR_SWAP_INSERTION.duration, 0.34)
  check('ws.removalX1', EDITOR_SWAP_REMOVAL.x1, 0.4)
  check('ws.removalX2', EDITOR_SWAP_REMOVAL.x2, 1)
  check('ws.removalDuration', EDITOR_SWAP_REMOVAL.duration, 0.18)
  check('ws.crossfadeX1', EDITOR_SWAP_CROSSFADE.x1, 0.4)
  check('ws.crossfadeX2', EDITOR_SWAP_CROSSFADE.x2, 0.2)
  check('ws.crossfadeDuration', EDITOR_SWAP_CROSSFADE.duration, 0.3)
  check('ws.layoutResponse', EDITOR_SWAP_LAYOUT_SPRING.response, 0.4)
  check('ws.layoutDamping', EDITOR_SWAP_LAYOUT_SPRING.dampingFraction, 0.84)
  check('ws.layoutAnim', editorSwapLayoutAnimation(false).response, 0.4)
  check('ws.layoutAnimReduced', editorSwapLayoutAnimation(true), null)
  check('ws.pageReducedFade', EDITOR_PAGE_REDUCED_FADE_DURATION, 0.16)
  check('ws.labelInsertDuration', EDITOR_LABEL_INSERTION.duration, 0.24)
  check('ws.labelInsertDelay', EDITOR_LABEL_INSERTION.delay, 0.06)
  check('ws.labelRemoval', EDITOR_LABEL_REMOVAL_DURATION, 0.08)
  check('ws.labelScale', EDITOR_LABEL_HIDDEN_SCALE, 0.9)
  check('ws.labelBlur', EDITOR_LABEL_HIDDEN_BLUR, 4)

  const wsOrder = ['first', 'second', 'third']
  check('ws.edgeForward', editorSwapEdge({ from: 'first', to: 'third', order: wsOrder }), 'trailing')
  check('ws.edgeBackward', editorSwapEdge({ from: 'third', to: 'first', order: wsOrder }), 'leading')
  check('ws.edgeSame', editorSwapEdge({ from: 'second', to: 'second', order: wsOrder }), 'trailing')
  check('ws.edgeVerticalForward', editorSwapEdge({ from: 'first', to: 'third', order: wsOrder,
    vertical: true }), 'bottom')
  check('ws.edgeVerticalBackward', editorSwapEdge({ from: 'third', to: 'first', order: wsOrder,
    vertical: true }), 'top')
  // 未知选项退化成索引 0，不崩
  check('ws.edgeUnknown', editorSwapEdge({ from: 'nope', to: 'first', order: wsOrder }), 'trailing')

  const wsTrans = editorPageTransition(false)
  check('ws.transInsertion', wsTrans.insertionDuration, 0.34)
  check('ws.transRemoval', wsTrans.removalDuration, 0.18)
  check('ws.transInsertOffset', wsTrans.insertionOffsetY, 1)
  check('ws.transRemoveOffset', wsTrans.removalOffsetY, 0)
  const wsTransReduced = editorPageTransition(true)
  check('ws.transReducedInsertion', wsTransReduced.insertionDuration, 0.16)
  check('ws.transReducedOffset', wsTransReduced.insertionOffsetY, 0)

  const wsHidden = editorPagePhase({ hidden: true, driftX: 40, driftY: 0 })
  check('ws.phaseHiddenOpacity', wsHidden.opacity, 0)
  check('ws.phaseHiddenX', wsHidden.offsetX, 40)
  const wsShown = editorPagePhase({ hidden: false, driftX: 40, driftY: 0 })
  check('ws.phaseShownOpacity', wsShown.opacity, 1)
  check('ws.phaseShownX', wsShown.offsetX, 0)
  const wsLabelHidden = editorLabelPhase(true)
  check('ws.labelHiddenOpacity', wsLabelHidden.opacity, 0)
  check('ws.labelHiddenScale', wsLabelHidden.scale, 0.9)
  check('ws.labelHiddenBlur', wsLabelHidden.blur, 4)
  check('ws.labelShownScale', editorLabelPhase(false).scale, 1)
  check('ws.swapSubpage', editorSwapUsesSubpageTransition(), true)

  check('ws.fadeTop', EDITOR_SCROLL_EDGE_FADE_TOP, 10)
  check('ws.fadeBottom', EDITOR_SCROLL_EDGE_FADE_BOTTOM, 14)
  check('ws.fadeStops', EDITOR_SCROLL_EDGE_FADE_STOPS.length, 2)
  check('ws.fadeStop0', EDITOR_SCROLL_EDGE_FADE_STOPS[0], 'clear→black')

  check('ws.gridSpacing', EDITOR_WORKSPACE_GRID_SPACING, 24)
  check('ws.gridOrigin', EDITOR_WORKSPACE_GRID_ORIGIN, 12)
  check('ws.gridDot', EDITOR_WORKSPACE_GRID_DOT_SIZE, 1.2)
  check('ws.gridAlphaLight', EDITOR_WORKSPACE_GRID_ALPHA_LIGHT, 0.11)
  check('ws.gridAlphaDark', EDITOR_WORKSPACE_GRID_ALPHA_DARK, 0.075)
  check('ws.gridLightCenterY', EDITOR_WORKSPACE_GRID_LIGHT_CENTER_Y, 0.42)
  check('ws.gridLightRadius', EDITOR_WORKSPACE_GRID_LIGHT_RADIUS_RATIO, 0.62)
  check('ws.gridMaskCenterY', EDITOR_WORKSPACE_GRID_MASK_CENTER_Y, 0.45)
  check('ws.gridMaskStart', EDITOR_WORKSPACE_GRID_MASK_START_RATIO, 0.08)
  check('ws.gridMaskEnd', EDITOR_WORKSPACE_GRID_MASK_END_RATIO, 0.6)
  check('ws.gridMaskMid', EDITOR_WORKSPACE_GRID_MASK_MID_ALPHA, 0.35)
  check('ws.vignetteStart', EDITOR_WORKSPACE_GRID_VIGNETTE_START_RATIO, 0.36)
  check('ws.vignetteEnd', EDITOR_WORKSPACE_GRID_VIGNETTE_END_RATIO, 0.85)
  check('ws.dotsSpacing', EDITOR_STAGE_DOTS_SPACING, 18)
  check('ws.dotsSize', EDITOR_STAGE_DOTS_SIZE, 1.6)
  check('ws.dotsHalf', EDITOR_STAGE_DOTS_HALF, 0.8)
  check('ws.dotsAlphaLight', EDITOR_STAGE_DOTS_ALPHA_LIGHT, 0.13)
  check('ws.dotsAlphaDark', EDITOR_STAGE_DOTS_ALPHA_DARK, 0.09)
  check('ws.reachWide', editorWorkspaceGridReach(1600, 900), 1600)
  check('ws.reachTall', editorWorkspaceGridReach(900, 1400), 1400)
  check('ws.gridAlphaDarkFn', editorWorkspaceGridAlpha(true), 0.075)
  check('ws.gridAlphaLightFn', editorWorkspaceGridAlpha(false), 0.11)
  check('ws.dotsAlphaDarkFn', editorStageDotsAlpha(true), 0.09)
  check('ws.dotsAlphaLightFn', editorStageDotsAlpha(false), 0.13)

  check('ws.aspectSource', editorWorkspaceAspectRatio({ fixedAspectRatio: null, cropWidth: 1,
    cropHeight: 1, sourceWidth: 1920, sourceHeight: 1080 }), 1920 / 1080, 1e-12)
  check('ws.aspectFixed', editorWorkspaceAspectRatio({ fixedAspectRatio: 1, cropWidth: 1,
    cropHeight: 1, sourceWidth: 1920, sourceHeight: 1080 }), 1)
  check('ws.aspectFixedWide', editorWorkspaceAspectRatio({ fixedAspectRatio: 2.39, cropWidth: 1,
    cropHeight: 1, sourceWidth: 1920, sourceHeight: 1080 }), 2.39)
  check('ws.aspectCropHalf', editorWorkspaceAspectRatio({ fixedAspectRatio: null, cropWidth: 0.5,
    cropHeight: 0.5, sourceWidth: 1920, sourceHeight: 1080 }), 1920 / 1080, 1e-12)
  check('ws.aspectEmptySource', editorWorkspaceAspectRatio({ fixedAspectRatio: null, cropWidth: 1,
    cropHeight: 1, sourceWidth: 0, sourceHeight: 0 }), 16 / 9, 1e-12)
  // 极端细条被下限夹到 0.01
  check('ws.aspectSliver', editorWorkspaceAspectRatio({ fixedAspectRatio: null, cropWidth: 1,
    cropHeight: 1, sourceWidth: 1, sourceHeight: 10000 }), 0.01)

  check('ws.primaryPressed', editorSoftPrimaryOverlayAlpha(true, true), 0.16)
  check('ws.primaryHovered', editorSoftPrimaryOverlayAlpha(false, true), 0.06)
  check('ws.primaryIdle', editorSoftPrimaryOverlayAlpha(false, false), 0)
  check('ws.glowAlphaHover', editorSoftPrimaryGlowAlpha(true), 1)
  check('ws.glowAlphaIdle', editorSoftPrimaryGlowAlpha(false), 0.55)
  check('ws.glowRadiusHover', editorSoftPrimaryGlowRadius(true), 12)
  check('ws.glowRadiusIdle', editorSoftPrimaryGlowRadius(false), 7)
  check('ws.glowOffsetY', EDITOR_SOFT_BUTTON_GLOW_OFFSET_Y, 3)
  check('ws.secondaryPressed', editorSoftSecondaryFillAlpha(true, true), 0.15)
  check('ws.secondaryHovered', editorSoftSecondaryFillAlpha(false, true), 0.13)
  check('ws.secondaryIdle', editorSoftSecondaryFillAlpha(false, false), 0.05)
  check('ws.secondaryBorderHover', editorSoftSecondaryBorderAlpha(true), 0.08)
  check('ws.secondaryBorderIdle', editorSoftSecondaryBorderAlpha(false), 0.045)
  check('ws.softBorderWidth', EDITOR_SOFT_BUTTON_BORDER_WIDTH, 0.5)
  check('ws.softPressScale', EDITOR_SOFT_BUTTON_PRESS_SCALE, 0.96)
  check('ws.softDisabled', EDITOR_SOFT_BUTTON_DISABLED_OPACITY, 0.38)
  check('ws.softFocusPrimary', editorSoftButtonFocusAlpha(true), 0.65)
  check('ws.softFocusSecondary', editorSoftButtonFocusAlpha(false), 0.4)
  check('ws.forgetsHover', editorSoftButtonForgetsHover(false), true)
  check('ws.keepsHover', editorSoftButtonForgetsHover(true), false)
  const wsSoftEnabled = editorSoftButtonInteractionState({ isEnabled: true, isPressed: true,
    isHovered: true })
  check('ws.softPressed', wsSoftEnabled.pressed, true)
  check('ws.softHovered', wsSoftEnabled.hovered, true)
  const wsSoftDisabled = editorSoftButtonInteractionState({ isEnabled: false, isPressed: true,
    isHovered: true })
  check('ws.softPressedDisabled', wsSoftDisabled.pressed, false)
  check('ws.softHoveredDisabled', wsSoftDisabled.hovered, false)

  check('ws.iconFrame', inspectorTabLineIcon('frame'), 'scene')
  check('ws.iconOpening', inspectorTabLineIcon('opening'), 'opening')
  check('ws.iconZoom', inspectorTabLineIcon('zoom'), 'zoom')
  check('ws.iconCursor', inspectorTabLineIcon('cursor'), 'cursorMotion')
  check('ws.iconCamera', inspectorTabLineIcon('camera'), 'camera')
  check('ws.iconAudio', inspectorTabLineIcon('audio'), 'speaker')

  // ================ 采集源按钮
  check('cs.accentWhite', CAPTURE_SELECTION_ACCENT_WHITE, 1)
  check('cs.platinumR', CAPTURE_SELECTION_PLATINUM.r, 1.0)
  check('cs.platinumG', CAPTURE_SELECTION_PLATINUM.g, 0.27)
  check('cs.platinumB', CAPTURE_SELECTION_PLATINUM.b, 0.23)
  check('cs.platinumA', CAPTURE_SELECTION_PLATINUM.a, 1)
  check('cs.raisedAlpha', CAPTURE_SELECTION_RAISED_ALPHA, 0.1)
  check('cs.cardOpaque', CAPTURE_SELECTION_CARD_OPAQUE, true)
  check('cs.cardRadius', CAPTURE_SELECTION_CARD_RADIUS, 24)
  check('cs.zShade', CAPTURE_LAYER_Z_SHADE, 1)
  check('cs.zFocus', CAPTURE_LAYER_Z_FOCUS, 2)
  check('cs.focusAlpha', CAPTURE_KEYBOARD_FOCUS_ALPHA, 0.62)
  check('cs.focusWidth', CAPTURE_KEYBOARD_FOCUS_LINE_WIDTH, 1.5)

  check('cs.scalePressed', captureButtonScale({ isEnabled: true, pressed: true, hovering: true,
    reduceMotion: false }), 0.985)
  check('cs.scaleHovered', captureButtonScale({ isEnabled: true, pressed: false, hovering: true,
    reduceMotion: false }), 1.008)
  check('cs.scaleIdle', captureButtonScale({ isEnabled: true, pressed: false, hovering: false,
    reduceMotion: false }), 1)
  check('cs.scaleDisabled', captureButtonScale({ isEnabled: false, pressed: true, hovering: true,
    reduceMotion: false }), 1)
  check('cs.scaleReduced', captureButtonScale({ isEnabled: true, pressed: true, hovering: false,
    reduceMotion: true }), 1)
  check('cs.shadePressed', captureButtonShadeAlpha(true, true), 0.1)
  check('cs.shadeHovered', captureButtonShadeAlpha(false, true), 0.05)
  check('cs.shadeIdle', captureButtonShadeAlpha(false, false), 0)
  check('cs.durationPressed', captureButtonAnimationDuration(true), 0.09)
  check('cs.durationReleased', captureButtonAnimationDuration(false), 0.15)
  check('cs.curve', CAPTURE_BUTTON_ANIMATION_CURVE, 'easeOut')

  const csEnabledState = captureButtonInteractionState({ isEnabled: true, isHighlighted: true,
    isPointerInside: true })
  check('cs.statePressed', csEnabledState.pressed, true)
  check('cs.stateHovering', csEnabledState.hovering, true)
  const csDisabledState = captureButtonInteractionState({ isEnabled: false, isHighlighted: true,
    isPointerInside: true })
  check('cs.statePressedDisabled', csDisabledState.pressed, false)
  check('cs.stateHoveringDisabled', csDisabledState.hovering, false)

  check('cs.focusVisible', captureKeyboardFocusVisible({ isEnabled: true, hasNativeFocus: true,
    isKeyWindow: true, navigationIsVisible: true }), true)
  check('cs.focusNotKey', captureKeyboardFocusVisible({ isEnabled: true, hasNativeFocus: true,
    isKeyWindow: false, navigationIsVisible: true }), false)
  check('cs.focusDisabled', captureKeyboardFocusVisible({ isEnabled: false, hasNativeFocus: true,
    isKeyWindow: true, navigationIsVisible: true }), false)
  check('cs.focusNavHidden', captureKeyboardFocusVisible({ isEnabled: true, hasNativeFocus: true,
    isKeyWindow: true, navigationIsVisible: false }), false)
  check('cs.focusNoNative', captureKeyboardFocusVisible({ isEnabled: true, hasNativeFocus: false,
    isKeyWindow: true, navigationIsVisible: true }), false)
  check('cs.focusEmitted', captureKeyboardFocusUsesEmittedValue(), true)
  check('cs.focusInset', captureKeyboardFocusInset(1.5), 0.75)
  check('cs.focusInsetZero', captureKeyboardFocusInset(0), 0)
  check('cs.focusRadius', captureKeyboardFocusRadius(12, 1.5), 11.25)
  check('cs.focusRadiusFloor', captureKeyboardFocusRadius(0.5, 1.5), 0)
  check('cs.focusPathOK', captureKeyboardFocusPathAllowed({ width: 20, height: 20,
    lineWidth: 1.5 }), true)
  check('cs.focusPathTooSmall', captureKeyboardFocusPathAllowed({ width: 1, height: 20,
    lineWidth: 1.5 }), false)
  check('cs.trackingOn', captureKeyboardFocusTracking({ hasWindow: true, isEnabled: true }), true)
  check('cs.trackingNoWindow', captureKeyboardFocusTracking({ hasWindow: false,
    isEnabled: true }), false)
  check('cs.trackingDisabled', captureKeyboardFocusTracking({ hasWindow: true,
    isEnabled: false }), false)
  check('cs.windowMatches', captureKeyboardWindowStateMatches({ changedWindowIsOwn: true }), true)
  check('cs.windowMismatch', captureKeyboardWindowStateMatches({ changedWindowIsOwn: false }), false)

  const csHoverBase = { isEnabled: true, isHiddenOrHasHiddenAncestor: false, hasWindow: true,
    windowIsVisible: true, windowIgnoresMouseEvents: false, pointInsideRoundedBounds: true }
  check('cs.hoverAll', capturePointerHovering(csHoverBase), true)
  check('cs.hoverIgnoringMouse', capturePointerHovering({ ...csHoverBase,
    windowIgnoresMouseEvents: true }), false)
  check('cs.hoverHidden', capturePointerHovering({ ...csHoverBase,
    isHiddenOrHasHiddenAncestor: true }), false)
  check('cs.hoverWindowHidden', capturePointerHovering({ ...csHoverBase,
    windowIsVisible: false }), false)
  check('cs.hoverOutside', capturePointerHovering({ ...csHoverBase,
    pointInsideRoundedBounds: false }), false)
  check('cs.hoverNoWindow', capturePointerHovering({ ...csHoverBase, hasWindow: false }), false)
  check('cs.pointerChanged', capturePointerStateChanged(false, true), true)
  check('cs.pointerUnchanged', capturePointerStateChanged(true, true), false)
  check('cs.siblingsYes', captureShouldRefreshSiblings(true), true)
  check('cs.siblingsNo', captureShouldRefreshSiblings(false), false)
  check('cs.trackingAreaCount', CAPTURE_TRACKING_AREA_OPTIONS.length, 3)
  check('cs.trackingArea0', CAPTURE_TRACKING_AREA_OPTIONS[0], 'mouseEnteredAndExited')
  check('cs.trackingArea1', CAPTURE_TRACKING_AREA_OPTIONS[1], 'activeAlways')
  check('cs.trackingArea2', CAPTURE_TRACKING_AREA_OPTIONS[2], 'inVisibleRect')
  check('cs.trackingManualRect', captureTrackingAreaNeedsManualRect(), false)
  check('cs.buttonRadius', CAPTURE_BUTTON_CORNER_RADIUS, 12)
  check('cs.primaryPressed', capturePrimaryFillAlpha(true), 0.8)
  check('cs.primaryIdle', capturePrimaryFillAlpha(false), 1)
  check('cs.buttonFocusAlpha', CAPTURE_BUTTON_FOCUS_ALPHA, 0.65)
  check('cs.primaryDisabled', CAPTURE_PRIMARY_DISABLED_OPACITY, 0.4)
  check('cs.primaryForeground', CAPTURE_PRIMARY_FOREGROUND, 'white')
  check('cs.secondaryForeground', CAPTURE_SECONDARY_FOREGROUND, 'ink')
  check('cs.singlePrimary', captureSelectionHasSinglePrimaryAction(), true)

  // ================ 位置盘
  check('pp.inset', POSITION_PAD_INSET, 12)
  check('pp.height', POSITION_PAD_HEIGHT, 128)
  check('pp.compactHeight', POSITION_PAD_COMPACT_HEIGHT, 112)
  check('pp.compactWidth', POSITION_PAD_COMPACT_WIDTH, 158)
  check('pp.radius', POSITION_PAD_CORNER_RADIUS, 14)
  check('pp.sectionSpacing', POSITION_PAD_SECTION_SPACING, 9)
  check('pp.headerSpacing', POSITION_PAD_HEADER_SPACING, 8)
  check('pp.titleFont', POSITION_PAD_TITLE_FONT_SIZE, 11)
  check('pp.centerFont', POSITION_PAD_CENTER_FONT_SIZE, 10)
  check('pp.detailFont', POSITION_PAD_DETAIL_FONT_SIZE, 10)
  check('pp.detailAlpha', POSITION_PAD_DETAIL_ALPHA, 0.5)
  check('pp.compactSpacing', POSITION_PAD_COMPACT_SPACING, 18)
  check('pp.compactStack', POSITION_PAD_COMPACT_STACK_SPACING, 10)
  check('pp.fillInTile', positionPadSurfaceFillAlpha({ insideTile: true,
    isDirectlyEditing: true }), null)
  check('pp.fillEditing', positionPadSurfaceFillAlpha({ insideTile: false,
    isDirectlyEditing: true }), 0.065)
  check('pp.fillIdle', positionPadSurfaceFillAlpha({ insideTile: false,
    isDirectlyEditing: false }), 0.045)
  check('pp.fillAnimResponse', POSITION_PAD_FILL_ANIMATION.response, 0.24)

  check('pp.clampHigh', positionPadClamp01(1.5), 1)
  check('pp.clampLow', positionPadClamp01(-0.5), 0)
  check('pp.clampNaN', positionPadClamp01(NaN), 0.5)
  check('pp.clampInfinite', positionPadClamp01(Infinity), 0.5)
  check('pp.clampMid', positionPadClamp01(0.25), 0.25)

  const ppCenter = positionPadPointToPixel({ point: { x: 0.5, y: 0.5 }, width: 158,
    height: 112, inset: 12 })
  check('pp.centerX', ppCenter.x, 79)
  check('pp.centerY', ppCenter.y, 56)
  const ppCorner = positionPadPointToPixel({ point: { x: 1, y: 1 }, width: 158, height: 112,
    inset: 12 })
  check('pp.cornerX', ppCorner.x, 146)
  check('pp.cornerY', ppCorner.y, 100)
  const ppOrigin = positionPadPointToPixel({ point: { x: 0, y: 0 }, width: 158, height: 112,
    inset: 12 })
  check('pp.originX', ppOrigin.x, 12)
  check('pp.originY', ppOrigin.y, 12)
  // 宽高为 0 时可用区下限 1，不会除零
  const ppDegenerate = positionPadPointToPixel({ point: { x: 0.5, y: 0.5 }, width: 0,
    height: 0, inset: 12 })
  check('pp.degenerateX', ppDegenerate.x, 12.5)
  check('pp.degenerateY', ppDegenerate.y, 12.5)

  const ppDragCenter = positionPadPointAt({ locationX: 79, locationY: 56, width: 158,
    height: 112, inset: 12, snapsToGrid: false })
  check('pp.dragCenterX', ppDragCenter.x, 0.5)
  check('pp.dragCenterY', ppDragCenter.y, 0.5)
  const ppDragOrigin = positionPadPointAt({ locationX: 12, locationY: 12, width: 158,
    height: 112, inset: 12, snapsToGrid: false })
  check('pp.dragOriginX', ppDragOrigin.x, 0)
  check('pp.dragOriginY', ppDragOrigin.y, 0)
  // 吸附开启时 0.34 → 1/3
  const ppDragSnapped = positionPadPointAt({ locationX: 12 + 0.34 * 134, locationY: 12,
    width: 158, height: 112, inset: 12, snapsToGrid: true })
  check('pp.dragSnappedX', ppDragSnapped.x, 1 / 3, 1e-9)
  check('pp.dragSnappedY', ppDragSnapped.y, 0)

  check('pp.gridAnchorCount', POSITION_GRID_ANCHORS.length, 5)
  check('pp.gridAnchor1', POSITION_GRID_ANCHORS[1], 1 / 3, 1e-12)
  check('pp.gridAnchor3', POSITION_GRID_ANCHORS[3], 2 / 3, 1e-12)
  check('pp.gridTolerance', POSITION_GRID_TOLERANCE, 0.035)
  check('pp.snapToThird', positionPadSnapAxis(0.34), 1 / 3, 1e-12)
  check('pp.snapToCenter', positionPadSnapAxis(0.52), 0.5)
  check('pp.snapToOne', positionPadSnapAxis(0.97), 1)
  check('pp.snapToZero', positionPadSnapAxis(0.02), 0)
  check('pp.snapFree', positionPadSnapAxis(0.2), 0.2)
  const ppSnapped = positionPadSnappedToGrid({ x: 0.34, y: 0.97 })
  check('pp.snappedX', ppSnapped.x, 1 / 3, 1e-12)
  check('pp.snappedY', ppSnapped.y, 1)

  check('pp.anchorSteps', POSITION_ANCHOR_STEPS.length, 3)
  check('pp.anchor1', POSITION_ANCHOR_STEPS[1], 0.5)
  check('pp.anchorTolerance', POSITION_ANCHOR_TOLERANCE, 0.04)
  const ppAnchorNW = positionPadNearestAnchor({ x: 0.02, y: 0.03 })
  check('pp.anchorNWRow', ppAnchorNW.row, 0)
  check('pp.anchorNWColumn', ppAnchorNW.column, 0)
  const ppAnchorCenter = positionPadNearestAnchor({ x: 0.5, y: 0.5 })
  check('pp.anchorCenterRow', ppAnchorCenter.row, 1)
  check('pp.anchorCenterColumn', ppAnchorCenter.column, 1)
  check('pp.anchorCustom', positionPadNearestAnchor({ x: 0.2, y: 0.5 }), null)
  // 只有一轴命中不算（否则会显示一个错的角名）
  check('pp.anchorHalfHit', positionPadNearestAnchor({ x: 0.5, y: 0.2 }), null)

  check('pp.dotAwake', positionPadAnchorDotSize(true), 7)
  check('pp.dotIdle', positionPadAnchorDotSize(false), 4.5)
  check('pp.anchorAwakeAlpha', positionPadAnchorAlpha(true), 0.5)
  check('pp.anchorIdleAlpha', positionPadAnchorAlpha(false), 0.22)
  const ppDot4 = positionPadAnchorPosition({ index: 4, inset: 12, usableWidth: 134,
    usableHeight: 88 })
  check('pp.dot4Row', ppDot4.row, 1)
  check('pp.dot4Column', ppDot4.column, 1)
  check('pp.dot4X', ppDot4.x, 79)
  check('pp.dot4Y', ppDot4.y, 56)
  const ppDot8 = positionPadAnchorPosition({ index: 8, inset: 12, usableWidth: 134,
    usableHeight: 88 })
  check('pp.dot8Row', ppDot8.row, 2)
  check('pp.dot8X', ppDot8.x, 146)
  check('pp.dot8Y', ppDot8.y, 100)
  check('pp.dotAwakeHit', positionPadAnchorIsAwake(1, 1, { row: 1, column: 1 }), true)
  check('pp.dotAwakeMiss', positionPadAnchorIsAwake(0, 0, { row: 1, column: 1 }), false)
  check('pp.dotAwakeNull', positionPadAnchorIsAwake(0, 0, null), false)

  check('pp.regionName00', POSITION_REGION_NAMES[0][0], '左上')
  check('pp.regionName11', POSITION_REGION_NAMES[1][1], '居中')
  check('pp.regionName22', POSITION_REGION_NAMES[2][2], '右下')
  check('pp.regionCustomLabel', POSITION_REGION_CUSTOM, '自定义')
  check('pp.regionTopLeft', positionPadRegionName({ x: 0, y: 0 }), '左上')
  check('pp.regionCenter', positionPadRegionName({ x: 0.5, y: 0.5 }), '居中')
  check('pp.regionRight', positionPadRegionName({ x: 1, y: 0.5 }), '右')
  check('pp.regionCustom', positionPadRegionName({ x: 0.2, y: 0.5 }), '自定义')

  check('pp.centerTolerance', POSITION_CENTER_TOLERANCE, 0.0005)
  check('pp.centered', positionPadIsCentered({ x: 0.5, y: 0.5 }), true)
  check('pp.centeredNear', positionPadIsCentered({ x: 0.5004, y: 0.5 }), true)
  check('pp.notCentered', positionPadIsCentered({ x: 0.501, y: 0.5 }), false)
  check('pp.centerPointX', POSITION_CENTER_POINT.x, 0.5)
  check('pp.centerAnimResponse', POSITION_CENTER_ANIMATION.response, 0.26)

  check('pp.crosshairWidth', POSITION_CROSSHAIR_LINE_WIDTH, 0.75)
  check('pp.crosshairDashCount', POSITION_CROSSHAIR_DASH.length, 2)
  check('pp.crosshairDash0', POSITION_CROSSHAIR_DASH[0], 2.5)
  check('pp.crosshairDash1', POSITION_CROSSHAIR_DASH[1], 3.5)
  check('pp.crosshairAlpha', POSITION_CROSSHAIR_ALPHA, 0.5)
  const ppSegments = positionPadCrosshairSegments({ x: 79, y: 56, inset: 12,
    usableWidth: 134, usableHeight: 88 })
  check('pp.segmentsCount', ppSegments.length, 2)
  check('pp.segmentVerticalTop', ppSegments[0].y1, 12)
  check('pp.segmentVerticalBottom', ppSegments[0].y2, 100)
  check('pp.segmentHorizontalLeft', ppSegments[1].x1, 12)
  check('pp.segmentHorizontalRight', ppSegments[1].x2, 146)

  check('pp.haloSize', POSITION_PUCK_HALO_SIZE, 36)
  check('pp.bodySize', POSITION_PUCK_BODY_SIZE, 20)
  check('pp.coreSize', POSITION_PUCK_CORE_SIZE, 6)
  check('pp.haloAlphaEditing', positionPadPuckHaloAlpha(true), 0.18)
  check('pp.haloAlphaIdle', positionPadPuckHaloAlpha(false), 0)
  check('pp.puckScaleEditing', positionPadPuckScale(true, false), 1.1)
  check('pp.puckScaleReduced', positionPadPuckScale(true, true), 1)
  check('pp.puckScaleIdle', positionPadPuckScale(false, false), 1)
  check('pp.puckScaleAnim', POSITION_PUCK_SCALE_ANIMATION.response, 0.26)
  check('pp.puckGlideAnim', POSITION_PUCK_GLIDE_ANIMATION.response, 0.4)

  check('pp.editingDrag', positionPadIsDirectlyEditing({ isDragging: true,
    isCoordinateEditing: false }), true)
  check('pp.editingTyping', positionPadIsDirectlyEditing({ isDragging: false,
    isCoordinateEditing: true }), true)
  check('pp.editingNone', positionPadIsDirectlyEditing({ isDragging: false,
    isCoordinateEditing: false }), false)
  const ppDisplayed = positionPadDisplayedPoint({ x: 0.2, y: 0.8 }, { x: 0.5, y: 0.5 })
  check('pp.displayedDragX', ppDisplayed.x, 0.2)
  check('pp.displayedDragY', ppDisplayed.y, 0.8)
  const ppFallback = positionPadDisplayedPoint(null, { x: 0.5, y: 0.5 })
  check('pp.displayedFallbackX', ppFallback.x, 0.5)
  check('pp.hitTestTyping', positionPadAcceptsHitTesting(true), false)
  check('pp.hitTestIdle', positionPadAcceptsHitTesting(false), true)

  check('pp.regionFont', POSITION_REGION_FONT_SIZE, 22)
  check('pp.regionLabelHeight', POSITION_REGION_LABEL_HEIGHT, 28)
  check('pp.regionOffset', POSITION_REGION_TRANSITION_OFFSET, 16)
  const ppInsert = positionPadRegionTransition('insertion')
  check('pp.regionInsertOpacity', ppInsert.opacity, 0)
  check('pp.regionInsertOffset', ppInsert.offsetY, 16)
  const ppRemove = positionPadRegionTransition('removal')
  check('pp.regionRemoveOffset', ppRemove.offsetY, -16)
  check('pp.regionVisibleOpacity', POSITION_REGION_VISIBLE_STATE.opacity, 1)
  check('pp.regionVisibleOffset', POSITION_REGION_VISIBLE_STATE.offsetY, 0)
  check('pp.regionAnimResponse', POSITION_REGION_ANIMATION.response, 0.45)

  check('pp.usesTransaction', positionPadUsesTransaction(true), true)
  check('pp.noTransaction', positionPadUsesTransaction(false), false)
  check('pp.beginsAlways', positionPadBeginsInteractionOnEveryChange(), true)
  check('pp.cancelOK', positionPadCanCancel({ interactionCommandScope: 's', commandScope: 's',
    interactionSelection: null, selection: null }), true)
  check('pp.cancelSelectionMismatch', positionPadCanCancel({ interactionCommandScope: 's',
    commandScope: 's', interactionSelection: 'a', selection: 'b' }), false)
  check('pp.cancelScopeMismatch', positionPadCanCancel({ interactionCommandScope: 's',
    commandScope: 't', interactionSelection: null, selection: null }), false)
  check('pp.cancelNoSelectionRequired', positionPadCanCancel({ interactionCommandScope: 's',
    commandScope: 's', interactionSelection: 'a', selection: null }), true)

  check('pp.a11yX', positionPadAccessibilityTitle('X', '位置'), '位置 X 坐标')
  check('pp.a11yY', positionPadAccessibilityTitle('Y', '位置'), '位置 Y 坐标')
  check('pp.percentHalf', positionPadPercentText(0.5), '50%')
  check('pp.percentRound', positionPadPercentText(0.376), '38%')
  check('pp.percentClamp', positionPadPercentText(1.5), '100%')
  check('pp.percentZero', positionPadPercentText(0), '0%')
}
await runOnboardingSurfaceBatch()


async function runTimelineCacheBatch() {
  // ========== 6 文件 / 1,965 行：时间线派生缓存 / 轨道显隐 / 显示器选择 /
  //            原生控件 / 场景预设 / 画布预览缓存
  const {
    // ---- EditorTimelineDerivedPresentationCache.swift
    editorRecordingMarkers, editorTimelineCacheReuses, editorTimelineInputEquals,
    editorIndexByID, editorIndexLookup, editorMotionClipIsVisible, editorMotionClipOrder,
    editorMotionTimelineClips, EDITOR_PRIMARY_PRESENTATION_PARTS,
    editorPrimaryPresentationStale, EDITOR_SYNC_DISPLAY_RANGE_MINIMUM,
    EDITOR_SYNC_DISPLAY_RANGE_FACTOR, editorSyncDisplayRange, editorFirstAnchorIndexAfter,
    editorCameraSyncSampleReserveCapacity, editorCameraSyncCurveSamples,
    editorCameraSyncPathUsesPreparedCurve, editorTimelineWaveformSegmentKey,
    editorTimelinePlanConstructionFailureIsSilent,
    // ---- EditorTimelineTrackVisibility.swift
    TIMELINE_TRACK_MANAGER_INSET, TIMELINE_TRACK_MANAGER_ICON_SIZE,
    TIMELINE_TRACK_MANAGER_ICON_FRAME, TIMELINE_TRACK_MANAGER_SPACING,
    TIMELINE_TRACK_MANAGER_LABEL_FONT_SIZE, TIMELINE_TRACK_MANAGER_LABEL,
    TIMELINE_TRACK_MANAGER_CHEVRON_SIZE, TIMELINE_TRACK_MANAGER_CHEVRON_FRAME,
    TIMELINE_TRACK_MANAGER_COLLAPSED_INSET, timelineTrackManagerAlpha,
    timelineTrackManagerChevronAlpha, timelineTrackManagerBackgroundAlpha,
    TIMELINE_TRACK_MANAGER_OPEN_WASH, TIMELINE_TRACK_MANAGER_HOVER_WASH,
    timelineTrackManagerBorderAlpha, TIMELINE_TRACK_MANAGER_BORDER_WIDTH,
    TIMELINE_TRACK_MANAGER_CORNER_RADIUS, TIMELINE_TRACK_MANAGER_HELP,
    timelineTrackManagerAccessibilityValue, timelineTrackManagerHorizontalInset,
    TIMELINE_TRACK_ROW_DISABLED_OPACITY, TIMELINE_TRACK_ROW_CORNER_RADIUS,
    timelineTrackRowScale, timelineTrackRowBackgroundAlpha, TIMELINE_TRACK_ROW_ANIMATION,
    timelineEmptyHintVisibleWidth, TIMELINE_EMPTY_HINT_MAXIMUM_WIDTH,
    TIMELINE_EMPTY_HINT_SPACING, TIMELINE_EMPTY_HINT_PLUS_SIZE, TIMELINE_EMPTY_HINT_FONT_SIZE,
    TIMELINE_EMPTY_HINT_PLUS_ALPHA, TIMELINE_EMPTY_HINT_TEXT_ALPHA,
    TIMELINE_EMPTY_HINT_PADDING, TIMELINE_EMPTY_HINT_HEIGHT,
    TIMELINE_EMPTY_HINT_CORNER_RADIUS, TIMELINE_EMPTY_HINT_FILL_ALPHA,
    TIMELINE_EMPTY_HINT_BORDER_ALPHA, TIMELINE_EMPTY_HINT_BORDER_WIDTH,
    TIMELINE_EMPTY_HINT_BORDER_DASH, TIMELINE_EMPTY_HINT_LEADING_REGULAR,
    TIMELINE_EMPTY_HINT_LEADING_COMPACT, timelineEmptyHintLeading,
    timelineEmptyHintAcceptsHitTesting, timelineEmptyHintOffsetX, TIMELINE_OPTIONAL_TRACKS,
    TIMELINE_OPTIONAL_TRACK_COUNT_MAXIMUM, timelineVisibleOptionalTrackCount,
    timelineTrackCountBadgeText, timelineTrackIsVisible, timelineTrackContentCountText,
    TIMELINE_TRACK_PANEL_WIDTH, TIMELINE_TRACK_PANEL_PADDING,
    TIMELINE_TRACK_PANEL_SECTION_SPACING, TIMELINE_TRACK_PANEL_TITLE_FONT_SIZE,
    TIMELINE_TRACK_PANEL_DETAIL_FONT_SIZE, TIMELINE_TRACK_PANEL_TITLE_STACK_SPACING,
    TIMELINE_TRACK_PANEL_HEADER_SPACING, TIMELINE_TRACK_PANEL_TITLE,
    TIMELINE_TRACK_PANEL_DETAIL, TIMELINE_TRACK_COUNT_BADGE_HEIGHT,
    TIMELINE_TRACK_COUNT_BADGE_PADDING, TIMELINE_TRACK_COUNT_BADGE_BACKGROUND_ALPHA,
    TIMELINE_TRACK_ROW_TILE_PADDING, TIMELINE_TRACK_ROW_SPACING,
    TIMELINE_TRACK_TILE_CORNER_RADIUS, TIMELINE_TRACK_ROW_ICON_CORNER_RADIUS,
    TIMELINE_TRACK_ROW_INNER_SPACING, TIMELINE_TRACK_ROW_ICON_SIZE,
    TIMELINE_TRACK_ROW_ICON_FRAME, timelineTrackRowIconSaturation, timelineTrackRowIconOpacity,
    TIMELINE_TRACK_ROW_TITLE_FONT_SIZE, TIMELINE_TRACK_ROW_DETAIL_FONT_SIZE,
    TIMELINE_TRACK_ROW_TEXT_SPACING, TIMELINE_TRACK_ROW_HEIGHT, TIMELINE_TRACK_ROW_PADDING,
    TIMELINE_TRACK_ROW_UNAVAILABLE_OPACITY, TIMELINE_TRACK_ROW_SETTLE_ANIMATION,
    TIMELINE_TRACK_ROW_TOGGLE_SPACER_MIN, TIMELINE_TRACK_UNAVAILABLE_DETAIL,
    timelineTrackRowDetailText, TIMELINE_TRACK_ROW_DEFINITIONS, timelineOptionalTrackSymbol,
    timelineTrackVisibilityValueLabel, timelineTrackToggleAccessibilityLabel,
    timelineTrackToggleHelpText, timelineSetTrackCancelsGesture,
    // ---- CaptureDisplaySelection.swift
    CAPTURE_DISPLAY_PANEL_STYLE_MASK, CAPTURE_DISPLAY_PANEL_COLLECTION_BEHAVIOR,
    CAPTURE_DISPLAY_PANEL_SHARING_TYPE, CAPTURE_DISPLAY_PANEL_IS_OPAQUE,
    CAPTURE_DISPLAY_PANEL_HAS_SHADOW, CAPTURE_DISPLAY_PANEL_HIDES_ON_DEACTIVATE,
    captureDisplayCanBecomeKey, captureDisplayCanBecomeMain, CAPTURE_DISPLAY_SCREEN_NUMBER_KEY,
    CAPTURE_DISPLAY_ESCAPE_KEY_CODE, captureDisplayKeyCommand,
    captureDisplayCommandSwallowsEvent, captureDisplayReconcilePlan,
    captureDisplayShouldAutoSelect, captureDisplayRefreshOutcome,
    captureDisplaySelectionGuard, captureDisplayKeyPanelIndex,
    captureDisplayClearsFirstResponderAfterKey, CAPTURE_DISPLAY_RETIRE_ORDER,
    captureDisplayFinishesTransitionImmediately, CAPTURE_DISPLAY_RETIREMENT_STEPS,
    captureViewfinderInset, CAPTURE_VIEWFINDER_HIDDEN_INSET, CAPTURE_VIEWFINDER_IDLE_INSET,
    CAPTURE_VIEWFINDER_SELECTED_INSET, captureViewfinderArm, captureViewfinderStrokeAlpha,
    captureViewfinderLineWidth, CAPTURE_VIEWFINDER_SHADOW_ALPHA, CAPTURE_VIEWFINDER_SHADOW_RADIUS,
    captureDisplayDimAlpha, captureDisplayOverlayTapSelects, captureDisplayOverlayAcceptsHitTesting,
    CAPTURE_DISPLAY_ISLAND_BOTTOM_PADDING, CAPTURE_DISPLAY_ISLAND_CORNER_RADIUS,
    CAPTURE_DISPLAY_ISLAND_PADDING, CAPTURE_DISPLAY_ISLAND_SPACING,
    CAPTURE_DISPLAY_ISLAND_NAME_LEADING, CAPTURE_DISPLAY_ISLAND_NAME_TRAILING,
    CAPTURE_DISPLAY_ISLAND_NAME_FONT_SIZE, CAPTURE_DISPLAY_ISLAND_SPEC_FONT_SIZE,
    CAPTURE_DISPLAY_ISLAND_TEXT_SPACING, CAPTURE_DISPLAY_RECORD_PIP_SIZE,
    captureDisplayIslandOpacity, captureDisplayIslandOffsetY, captureDisplayIslandBlur,
    captureDisplayIslandScale, CAPTURE_DISPLAY_ISLAND_HIDDEN_OFFSET_Y,
    CAPTURE_DISPLAY_ISLAND_HIDDEN_BLUR, CAPTURE_DISPLAY_ISLAND_HIDDEN_SCALE,
    captureDisplayPrimaryButtonKind, captureDisplayActionLabel, CAPTURE_DISPLAY_SELECT_LABEL,
    CAPTURE_DISPLAY_START_LABEL, CAPTURE_DISPLAY_CANCEL_LABEL, CAPTURE_DISPLAY_ESCAPE_HINT,
    CAPTURE_DISPLAY_START_HINT, CAPTURE_DISPLAY_CANCEL_HELP, captureDisplaySpecText,
    captureDisplayButtonSizesForBothLabels, CAPTURE_DISPLAY_MORPH_ANIMATION,
    CAPTURE_DISPLAY_SETTLE_ANIMATION,
    // ---- RecorderNativeControls.swift
    RECORDER_MENU_SEPARATOR_TITLE, recorderMenuActionItem, recorderMenuInfoItem,
    recorderMenuSeparatorItem, recorderMenuItemIsInteractive, recorderMenuItemIsVisible,
    RECORDER_MENU_FOCUS_ALPHA, RECORDER_MENU_FOCUS_LINE_WIDTH, recorderMenuFocusVisible,
    RECORDER_MENU_FOCUS_INSET, recorderMenuFocusRadius, recorderMenuFocusPathAllowed,
    recorderMenuFocusTracking, recorderMenuWindowMatches, RECORDER_MENU_HOVER_CORNER_RADIUS,
    RECORDER_MENU_HOVER_OPACITY, recorderMenuIsCircle, recorderMenuCornerCurve,
    recorderMenuMasksToBounds, RECORDER_MENU_HOVER_NOTIFICATION, RECORDER_MENU_HOVER_GAIN,
    recorderMenuHoverAlpha, recorderMenuHoverDuration, RECORDER_MENU_HOVER_DURATION,
    RECORDER_MENU_HOVER_CURVE, RECORDER_MENU_HOVER_ANIMATION_KEY, recorderMenuHoverStyleChanged,
    recorderMenuHovering, recorderMenuHoverObservationNeeded, recorderMenuShouldRemoveHoverObservation,
    RECORDER_MENU_TRACKING_AREA_OPTIONS, RECORDER_MENU_TRACKING_AREA_USES_ZERO_RECT,
    recorderMenuAcceptsFirstMouse, recorderMenuPressChangeEnabled,
    recorderMenuRequiresMouseMovedEvents, RECORDER_ACTION_TRIGGER_CORNER_RADIUS,
    RECORDER_ACTION_TRIGGER_HIGHLIGHT_OPACITY, RECORDER_ACTION_TRIGGER_SEND_ON,
    RECORDER_ACTION_TRIGGER_FOCUS_RING, RECORDER_ACTION_TRIGGER_IS_BORDERED,
    RECORDER_ACTION_TRIGGER_TITLE, RECORDER_ACTION_TRIGGER_UPDATE_FIELDS,
    recorderActionTriggerIdentifier,
    // ---- EditorScenePresets.swift
    SCENE_PRESET_NAME_PREFIX, scenePresetNextName, scenePresetNameKey, scenePresetNameConflict,
    scenePresetTrimmedName, scenePresetCanSave, scenePresetBeginEditing,
    SCENE_PRESET_LABEL_TRUNCATE_THRESHOLD, SCENE_PRESET_LABEL_PREFIX_LENGTH,
    SCENE_PRESET_LABEL_ELLIPSIS, scenePresetLabelText, scenePresetMenuButtonTitle,
    SCENE_PRESET_EMPTY_SAVE_LABEL, SCENE_PRESET_DEFAULT_LABEL, SCENE_PRESET_MENU_TITLE,
    SCENE_PRESET_UPDATE_LABEL, SCENE_PRESET_MODIFIED_BADGE, SCENE_PRESET_MODIFIED_DOT_SIZE,
    SCENE_PRESET_MODIFIED_DOT_FONT_SIZE, SCENE_PRESET_BUTTON_CORNER_RADIUS,
    scenePresetIsModified, scenePresetBackgroundIsKnown, SCENE_PRESET_ROW_HEIGHT,
    SCENE_PRESET_LIST_MAXIMUM_HEIGHT, scenePresetListHeight, SCENE_PRESET_POPOVER_WIDTH,
    SCENE_PRESET_POPOVER_PADDING, SCENE_PRESET_MENU_SPACING, SCENE_PRESET_CARD_SPACING,
    SCENE_PRESET_ROW_ICON_SIZE, SCENE_PRESET_ROW_ICON_FRAME, SCENE_PRESET_ROW_SPACING,
    SCENE_PRESET_ROW_PADDING, SCENE_PRESET_ROW_TITLE_FONT_SIZE, SCENE_PRESET_ADD_BUTTON_SIZE,
    SCENE_PRESET_ADD_BUTTON_ICON_SIZE, SCENE_PRESET_DELETE_BUTTON_WIDTH,
    SCENE_PRESET_DELETE_BUTTON_HEIGHT, SCENE_PRESET_DEFAULT_BUTTON_HEIGHT,
    SCENE_PRESET_UPDATE_BUTTON_HEIGHT, SCENE_PRESET_CARD_BORDER_WIDTH,
    scenePresetCardBorderAlpha, scenePresetRowIconTone, scenePresetRowIconBackgroundAlpha,
    scenePresetRowCheckmarkVisible, SCENE_PRESET_CARD_FOOTER_PADDING,
    SCENE_PRESET_CARD_FOOTER_SPACING, scenePresetDefaultButtonTitle,
    scenePresetDefaultButtonSymbol, scenePresetDefaultToggleTarget, scenePresetDefaultHintText,
    scenePresetDeleteHelpText, scenePresetRequiresSourceConfirmation,
    SCENE_PRESET_NOTICE_MISSING_BACKGROUND, SCENE_PRESET_NOTICE_LEGACY_PRESET,
    SCENE_PRESET_NOTICE_NO_CAMERA_MEDIA, SCENE_PRESET_NOTICE_SEPARATOR, scenePresetNotices,
    scenePresetNoticesText, SCENE_PRESET_SAVE_ERROR, scenePresetShouldReportSaveError,
    scenePresetShouldReportApplyError, scenePresetShouldRejectStaleProject,
    SCENE_PRESET_STALE_STATE_DOMAIN, scenePresetApplyActionName, SCENE_PRESET_APPLY_COMMANDS,
    scenePresetOpeningCommandNeeded, scenePresetDeleteOutcome,
    scenePresetKnownBackgroundSourcesAfterSave, scenePresetKnownBackgroundSourcesAfterApply,
    SCENE_PRESET_MISSING_BACKGROUND_ERROR,
    // ---- EditorCanvasPreviewCaches.swift
    editorCanvasZoomTrackNeedsRebuild, editorCanvasTrackNeedsRebuild, EDITOR_CANVAS_TRACK_ORDER,
    editorCanvasPrewarmPlanCount, editorCanvasPrewarmReuses, editorCanvasCropFrameReusable,
    EDITOR_CANVAS_PLAN_IDLE_GATE_MS, EDITOR_CANVAS_PLAN_BATCH_SIZE,
    EDITOR_CANVAS_PLAN_HORIZON_SECONDS, EDITOR_CANVAS_PLAN_LEAD_SECONDS,
    EDITOR_CANVAS_PLAN_TRAIL_SECONDS, EDITOR_CANVAS_PLAN_MINIMUM_SPAN_SECONDS,
    EDITOR_CANVAS_PLAN_MAXIMUM_SPAN_SECONDS, editorCanvasFrameIndex, editorCanvasHandleIsCurrent,
    editorCanvasPreparationStep, editorCanvasShouldStopPreparation,
    editorCanvasCanKeepHandleWhileBusy, editorCanvasShouldStartPreparation,
    editorCanvasInstallAllowed, editorCanvasClearsFramesOnStart, editorCanvasCompletedIndices,
    editorCanvasShouldDecodeIndex, editorCanvasFrameTime, editorCanvasShouldInstallFinalBatch,
    EDITOR_CANVAS_INVALIDATE_ORDER, editorCanvasFrameOrNothing,
    editorCanvasAnimationFrameRange, editorCanvasSelectInterval, editorCanvasFrameRangeCount,
    editorCanvasFramesIncomplete, EDITOR_CANVAS_PLAN_CACHES_PIXELS,
  } = m

  // ================ 时间线派生缓存
  const tdMarkers = editorRecordingMarkers({
    markers: [{ number: 3 }, { number: 1 }, { number: 2 }, { number: 9 }],
    outputTimeOf: (marker) => (marker.number === 9 ? null : marker.number === 2 ? 1 : 2),
  })
  check('td.markersCount', tdMarkers.length, 3)
  check('td.markersFirst', tdMarkers[0].marker.number, 2)
  check('td.markersSecond', tdMarkers[1].marker.number, 1)
  check('td.markersThird', tdMarkers[2].marker.number, 3)
  check('td.markersUnmappedDropped', tdMarkers.every((entry) => entry.marker.number !== 9), true)

  check('td.equalsSame', editorTimelineInputEquals({ a: 1 }, { a: 1 }), true)
  check('td.equalsDiff', editorTimelineInputEquals({ a: 1 }, { a: 2 }), false)
  check('td.equalsArrays', editorTimelineInputEquals([1, 2], [1, 2]), true)
  check('td.equalsArrayLength', editorTimelineInputEquals([1], [1, 2]), false)
  check('td.equalsNested', editorTimelineInputEquals({ a: { b: [1, { c: 3 }] } },
    { a: { b: [1, { c: 3 }] } }), true)
  check('td.equalsKeyCount', editorTimelineInputEquals({ a: 1 }, { a: 1, b: 2 }), false)
  check('td.reusesNull', editorTimelineCacheReuses(null, { a: 1 }), false)
  const tdInput = { clips: [1, 2], duration: 5 }
  check('td.reusesSame', editorTimelineCacheReuses(tdInput, { clips: [1, 2], duration: 5 }), true)
  check('td.reusesChanged', editorTimelineCacheReuses(tdInput, { clips: [1], duration: 5 }), false)

  const tdIndex = editorIndexByID(['a', 'b', 'a'])
  check('td.indexSize', tdIndex.size, 2)
  check('td.indexFirst', tdIndex.get('a'), 0)
  check('td.indexSecond', tdIndex.get('b'), 1)
  check('td.lookupHit', editorIndexLookup(tdIndex, 'b'), 1)
  check('td.lookupMiss', editorIndexLookup(tdIndex, 'zz'), null)
  check('td.lookupNull', editorIndexLookup(tdIndex, null), null)

  check('td.visibleNormal', editorMotionClipIsVisible({ startTime: 0, endTime: 1,
    duration: 2 }), true)
  check('td.visibleStartsAtEnd', editorMotionClipIsVisible({ startTime: 2, endTime: 3,
    duration: 2 }), false)
  check('td.visibleZeroLength', editorMotionClipIsVisible({ startTime: 0, endTime: 0,
    duration: 2 }), false)
  check('td.orderByStart', editorMotionClipOrder({ startTime: 0, id: 'z' },
    { startTime: 1, id: 'a' }), -1)
  check('td.orderById', editorMotionClipOrder({ startTime: 1, id: 'b' },
    { startTime: 1, id: 'a' }), 1)
  check('td.orderSame', editorMotionClipOrder({ startTime: 1, id: 'a' },
    { startTime: 1, id: 'a' }), 0)

  const tdClips = editorMotionTimelineClips({
    clips: [
      { id: 'c', startTime: 0, endTime: 1, groupID: null },
      { id: 'a', startTime: 0, endTime: 1, groupID: 'g' },
      { id: 'b', startTime: 0, endTime: 1, groupID: null },
      { id: 'dropped', startTime: 20, endTime: 21, groupID: null },
    ],
    duration: 10,
    track: 'screen',
  })
  check('td.clipsCount', tdClips.length, 3)
  check('td.clipsSorted0', tdClips[0].id, 'a')
  check('td.clipsSorted1', tdClips[1].id, 'b')
  check('td.clipsSorted2', tdClips[2].id, 'c')
  check('td.clipsTrack', tdClips[0].track, 'screen')
  check('td.clipsGroup', tdClips[0].groupID, 'g')
  check('td.cameraTrack', editorMotionTimelineClips({
    clips: [{ id: 'x', startTime: 0, endTime: 1, groupID: null }], duration: 10,
    track: 'camera' })[0].track, 'camera')

  check('td.presentationParts', EDITOR_PRIMARY_PRESENTATION_PARTS.length, 3)
  check('td.presentationStaleSame', editorPrimaryPresentationStale(tdInput, tdInput), false)
  check('td.presentationStaleOther', editorPrimaryPresentationStale(tdInput, { clips: [],
    duration: 5 }), true)

  check('td.syncMinimum', EDITOR_SYNC_DISPLAY_RANGE_MINIMUM, 0.1)
  check('td.syncFactor', EDITOR_SYNC_DISPLAY_RANGE_FACTOR, 1.18)
  check('td.syncFloor', editorSyncDisplayRange([0.02, -0.05]), 0.118, 1e-12)
  check('td.syncEmpty', editorSyncDisplayRange([]), 0.118, 1e-12)
  check('td.syncAbove', editorSyncDisplayRange([0.3, -0.2]), 0.354, 1e-12)

  check('td.anchorFound', editorFirstAnchorIndexAfter(5, [1, 3, 5, 7]), 3)
  check('td.anchorZero', editorFirstAnchorIndexAfter(0, [0, 1]), 1)
  check('td.anchorBeyond', editorFirstAnchorIndexAfter(9, [1, 2]), 2)
  check('td.anchorEmpty', editorFirstAnchorIndexAfter(0, []), 0)
  check('td.reserveCapacity', editorCameraSyncSampleReserveCapacity(2, 3), 7)
  check('td.reserveCapacityZero', editorCameraSyncSampleReserveCapacity(0, 0), 0)

  const tdSamplesSingle = editorCameraSyncCurveSamples({
    segments: [{ outputStart: 0, outputEnd: 1, sourceStart: 0, sourceEnd: 1 }],
    anchorSourceTimes: [0.5],
    offsetAtSourceTime: (time) => time * 10,
  })
  check('td.samplesSingleCount', tdSamplesSingle.length, 3)
  check('td.samplesStartSubpath', tdSamplesSingle[0].startsSubpath, true)
  check('td.samplesStartTime', tdSamplesSingle[0].outputTime, 0)
  check('td.samplesStartOffset', tdSamplesSingle[0].offset, 0)
  check('td.samplesAnchorSubpath', tdSamplesSingle[1].startsSubpath, false)
  check('td.samplesAnchorTime', tdSamplesSingle[1].outputTime, 0.5)
  check('td.samplesAnchorOffset', tdSamplesSingle[1].offset, 5)
  check('td.samplesEndTime', tdSamplesSingle[2].outputTime, 1)
  check('td.samplesEndOffset', tdSamplesSingle[2].offset, 10)

  const tdSamplesTwo = editorCameraSyncCurveSamples({
    segments: [
      { outputStart: 0, outputEnd: 1, sourceStart: 0, sourceEnd: 1 },
      { outputStart: 1, outputEnd: 2, sourceStart: 1, sourceEnd: 2 },
    ],
    anchorSourceTimes: [1.5],
    offsetAtSourceTime: (time) => time * 10,
  })
  check('td.samplesTwoCount', tdSamplesTwo.length, 5)
  check('td.samplesTwoSecondStart', tdSamplesTwo[2].startsSubpath, true)
  check('td.samplesTwoSecondStartOffset', tdSamplesTwo[2].offset, 10)
  check('td.samplesTwoAnchorTime', tdSamplesTwo[3].outputTime, 1.5)
  check('td.samplesTwoAnchorOffset', tdSamplesTwo[3].offset, 15)
  check('td.samplesTwoEndOffset', tdSamplesTwo[4].offset, 20)

  // 正好落在片段末尾的锚点由终点承担，不重复添加
  const tdSamplesBoundary = editorCameraSyncCurveSamples({
    segments: [{ outputStart: 0, outputEnd: 1, sourceStart: 0, sourceEnd: 1 }],
    anchorSourceTimes: [1],
    offsetAtSourceTime: (time) => time,
  })
  check('td.samplesBoundaryCount', tdSamplesBoundary.length, 2)
  check('td.samplesBoundaryEnd', tdSamplesBoundary[1].offset, 1)

  check('td.pathUsesPrepared', editorCameraSyncPathUsesPreparedCurve(), true)
  check('td.waveformKey', editorTimelineWaveformSegmentKey({ id: 'a', sourceStart: 1,
    sourceDuration: 2, playbackRate: 1 }), 'a|1|2|1')
  check('td.planFailureSilent', editorTimelinePlanConstructionFailureIsSilent(), true)

  // ================ 轨道显隐
  check('tv.managerInset', TIMELINE_TRACK_MANAGER_INSET, 16)
  check('tv.managerIcon', TIMELINE_TRACK_MANAGER_ICON_SIZE, 15.5)
  check('tv.managerIconFrame', TIMELINE_TRACK_MANAGER_ICON_FRAME, 20)
  check('tv.managerSpacing', TIMELINE_TRACK_MANAGER_SPACING, 8)
  check('tv.managerLabelFont', TIMELINE_TRACK_MANAGER_LABEL_FONT_SIZE, 11)
  check('tv.managerLabel', TIMELINE_TRACK_MANAGER_LABEL, '轨道')
  check('tv.managerChevron', TIMELINE_TRACK_MANAGER_CHEVRON_SIZE, 10.5)
  check('tv.managerChevronFrame', TIMELINE_TRACK_MANAGER_CHEVRON_FRAME, 24)
  check('tv.managerCollapsedInset', TIMELINE_TRACK_MANAGER_COLLAPSED_INSET, 16)
  check('tv.managerAlphaHover', timelineTrackManagerAlpha(true, false), 0.96)
  check('tv.managerAlphaPresented', timelineTrackManagerAlpha(false, true), 0.96)
  check('tv.managerAlphaIdle', timelineTrackManagerAlpha(false, false), 0.74)
  check('tv.chevronAlphaHover', timelineTrackManagerChevronAlpha(true, false), 0.82)
  check('tv.chevronAlphaIdle', timelineTrackManagerChevronAlpha(false, false), 0.46)
  check('tv.bgPresented', timelineTrackManagerBackgroundAlpha({ presented: true,
    hovered: false }), 0.14)
  check('tv.bgHover', timelineTrackManagerBackgroundAlpha({ presented: false,
    hovered: true }), 0.08)
  check('tv.bgIdle', timelineTrackManagerBackgroundAlpha({ presented: false,
    hovered: false }), 0)
  check('tv.openWash', TIMELINE_TRACK_MANAGER_OPEN_WASH, 0.14)
  check('tv.hoverWash', TIMELINE_TRACK_MANAGER_HOVER_WASH, 0.08)
  check('tv.borderPresented', timelineTrackManagerBorderAlpha({ presented: true,
    hovered: true }), 0.18)
  check('tv.borderHover', timelineTrackManagerBorderAlpha({ presented: false,
    hovered: true }), 0.11)
  check('tv.borderIdle', timelineTrackManagerBorderAlpha({ presented: false,
    hovered: false }), 0)
  check('tv.borderWidth', TIMELINE_TRACK_MANAGER_BORDER_WIDTH, 0.75)
  check('tv.managerRadius', TIMELINE_TRACK_MANAGER_CORNER_RADIUS, 8)
  check('tv.managerHelp', TIMELINE_TRACK_MANAGER_HELP, '管理动画轨道')
  check('tv.a11yValue', timelineTrackManagerAccessibilityValue(3), '3 条显示')
  check('tv.insetCollapsed', timelineTrackManagerHorizontalInset({ collapsed: true,
    regular: 12, compact: 6 }), 16)
  check('tv.insetExpanded', timelineTrackManagerHorizontalInset({ collapsed: false,
    regular: 12, compact: 6 }), 12)

  check('tv.rowDisabledOpacity', TIMELINE_TRACK_ROW_DISABLED_OPACITY, 0.42)
  check('tv.rowRadius', TIMELINE_TRACK_ROW_CORNER_RADIUS, 10)
  check('tv.rowScalePressed', timelineTrackRowScale(true, true), 0.985)
  check('tv.rowScaleDisabled', timelineTrackRowScale(true, false), 1)
  check('tv.rowScaleIdle', timelineTrackRowScale(false, true), 1)
  check('tv.rowBgDisabled', timelineTrackRowBackgroundAlpha({ enabled: false,
    pressed: true, hovered: true }), 0)
  check('tv.rowBgPressed', timelineTrackRowBackgroundAlpha({ enabled: true, pressed: true,
    hovered: true }), 0.11)
  check('tv.rowBgHovered', timelineTrackRowBackgroundAlpha({ enabled: true, pressed: false,
    hovered: true }), 0.065)
  check('tv.rowBgIdle', timelineTrackRowBackgroundAlpha({ enabled: true, pressed: false,
    hovered: false }), 0)
  check('tv.rowAnimResponse', TIMELINE_TRACK_ROW_ANIMATION.response, 0.26)

  check('tv.hintWidthMeasured', timelineEmptyHintVisibleWidth({ measuredWidth: 500,
    documentWidth: 1000 }), 500)
  // 桥接首帧的 0...1 哨兵值 → 退回文档宽并夹到 1200
  check('tv.hintWidthSentinel', timelineEmptyHintVisibleWidth({ measuredWidth: 1,
    documentWidth: 2000 }), 1200)
  check('tv.hintWidthSentinelZero', timelineEmptyHintVisibleWidth({ measuredWidth: 0.5,
    documentWidth: 0 }), 1)
  check('tv.hintWidthSentinelDoc', timelineEmptyHintVisibleWidth({ measuredWidth: 1,
    documentWidth: 800 }), 800)
  check('tv.hintMaximumWidth', TIMELINE_EMPTY_HINT_MAXIMUM_WIDTH, 1200)
  check('tv.hintSpacing', TIMELINE_EMPTY_HINT_SPACING, 7)
  check('tv.hintPlusSize', TIMELINE_EMPTY_HINT_PLUS_SIZE, 13.5)
  check('tv.hintFont', TIMELINE_EMPTY_HINT_FONT_SIZE, 12)
  check('tv.hintPlusAlpha', TIMELINE_EMPTY_HINT_PLUS_ALPHA, 0.4)
  check('tv.hintTextAlpha', TIMELINE_EMPTY_HINT_TEXT_ALPHA, 0.48)
  check('tv.hintPadding', TIMELINE_EMPTY_HINT_PADDING, 13)
  check('tv.hintHeight', TIMELINE_EMPTY_HINT_HEIGHT, 28)
  check('tv.hintRadius', TIMELINE_EMPTY_HINT_CORNER_RADIUS, 14)
  check('tv.hintFill', TIMELINE_EMPTY_HINT_FILL_ALPHA, 0.03)
  check('tv.hintBorderAlpha', TIMELINE_EMPTY_HINT_BORDER_ALPHA, 0.14)
  check('tv.hintBorderWidth', TIMELINE_EMPTY_HINT_BORDER_WIDTH, 1)
  check('tv.hintDashCount', TIMELINE_EMPTY_HINT_BORDER_DASH.length, 2)
  check('tv.hintDash0', TIMELINE_EMPTY_HINT_BORDER_DASH[0], 5)
  check('tv.hintDash1', TIMELINE_EMPTY_HINT_BORDER_DASH[1], 4)
  check('tv.hintLeadingRegular', TIMELINE_EMPTY_HINT_LEADING_REGULAR, 26)
  check('tv.hintLeadingCompact', TIMELINE_EMPTY_HINT_LEADING_COMPACT, 22)
  check('tv.hintLeadingCompactFn', timelineEmptyHintLeading(true), 22)
  check('tv.hintLeadingRegularFn', timelineEmptyHintLeading(false), 26)
  check('tv.hintNoHitTesting', timelineEmptyHintAcceptsHitTesting(), false)
  check('tv.hintOffset', timelineEmptyHintOffsetX(120), 120)
  check('tv.hintOffsetNaN', timelineEmptyHintOffsetX(NaN), 0)

  check('tv.optionalTracks', TIMELINE_OPTIONAL_TRACKS.length, 4)
  check('tv.optionalFirst', TIMELINE_OPTIONAL_TRACKS[0], 'zoom')
  check('tv.optionalMaximum', TIMELINE_OPTIONAL_TRACK_COUNT_MAXIMUM, 4)
  const tvAllOff = { zoom: false, screenMotion: false, cameraMotion: false, overlays: false }
  const tvAllOn = { zoom: true, screenMotion: true, cameraMotion: true, overlays: true }
  check('tv.countAllOn', timelineVisibleOptionalTrackCount(tvAllOn), 4)
  check('tv.countAllOff', timelineVisibleOptionalTrackCount(tvAllOff), 0)
  check('tv.countZoomOnly', timelineVisibleOptionalTrackCount({ ...tvAllOff,
    zoom: true }), 1)
  check('tv.badgeText', timelineTrackCountBadgeText(2), '2 / 4')
  check('tv.badgeTextZero', timelineTrackCountBadgeText(0), '0 / 4')
  check('tv.isVisibleOverlays', timelineTrackIsVisible('overlays', { ...tvAllOff,
    overlays: true }), true)
  check('tv.isVisibleZoomOff', timelineTrackIsVisible('zoom', tvAllOff), false)
  check('tv.contentCount', timelineTrackContentCountText(5), '5 个内容')

  check('tv.panelWidth', TIMELINE_TRACK_PANEL_WIDTH, 300)
  check('tv.panelPadding', TIMELINE_TRACK_PANEL_PADDING, 12)
  check('tv.panelSectionSpacing', TIMELINE_TRACK_PANEL_SECTION_SPACING, 12)
  check('tv.panelTitleFont', TIMELINE_TRACK_PANEL_TITLE_FONT_SIZE, 14)
  check('tv.panelDetailFont', TIMELINE_TRACK_PANEL_DETAIL_FONT_SIZE, 11)
  check('tv.panelTitleStack', TIMELINE_TRACK_PANEL_TITLE_STACK_SPACING, 3)
  check('tv.panelHeaderSpacing', TIMELINE_TRACK_PANEL_HEADER_SPACING, 10)
  check('tv.panelTitle', TIMELINE_TRACK_PANEL_TITLE, '轨道显示')
  check('tv.panelDetail', TIMELINE_TRACK_PANEL_DETAIL, '隐藏只收起编辑区，不会停用效果')
  check('tv.badgeHeight', TIMELINE_TRACK_COUNT_BADGE_HEIGHT, 24)
  check('tv.badgePadding', TIMELINE_TRACK_COUNT_BADGE_PADDING, 9)
  check('tv.badgeBg', TIMELINE_TRACK_COUNT_BADGE_BACKGROUND_ALPHA, 0.06)
  check('tv.rowTilePadding', TIMELINE_TRACK_ROW_TILE_PADDING, 6)
  check('tv.rowSpacing', TIMELINE_TRACK_ROW_SPACING, 2)
  check('tv.tileRadius', TIMELINE_TRACK_TILE_CORNER_RADIUS, 18)
  check('tv.rowIconRadius', TIMELINE_TRACK_ROW_ICON_CORNER_RADIUS, 8)
  check('tv.rowInnerSpacing', TIMELINE_TRACK_ROW_INNER_SPACING, 11)
  check('tv.rowIcon', TIMELINE_TRACK_ROW_ICON_SIZE, 15)
  check('tv.rowIconFrame', TIMELINE_TRACK_ROW_ICON_FRAME, 30)
  check('tv.iconSaturationOn', timelineTrackRowIconSaturation(true), 1)
  check('tv.iconSaturationOff', timelineTrackRowIconSaturation(false), 0.2)
  check('tv.iconOpacityOn', timelineTrackRowIconOpacity(true), 1)
  check('tv.iconOpacityOff', timelineTrackRowIconOpacity(false), 0.7)
  check('tv.rowTitleFont', TIMELINE_TRACK_ROW_TITLE_FONT_SIZE, 13)
  check('tv.rowDetailFont', TIMELINE_TRACK_ROW_DETAIL_FONT_SIZE, 11)
  check('tv.rowTextSpacing', TIMELINE_TRACK_ROW_TEXT_SPACING, 2)
  check('tv.rowHeight', TIMELINE_TRACK_ROW_HEIGHT, 48)
  check('tv.rowPadding', TIMELINE_TRACK_ROW_PADDING, 8)
  check('tv.rowUnavailable', TIMELINE_TRACK_ROW_UNAVAILABLE_OPACITY, 0.45)
  check('tv.rowSettleResponse', TIMELINE_TRACK_ROW_SETTLE_ANIMATION.response, 0.34)
  check('tv.rowToggleSpacer', TIMELINE_TRACK_ROW_TOGGLE_SPACER_MIN, 6)
  check('tv.unavailableDetail', TIMELINE_TRACK_UNAVAILABLE_DETAIL, '当前不可用')
  check('tv.detailDisabled', timelineTrackRowDetailText({ enabled: false, clipCount: 5,
    disabledDetail: '无摄像头素材' }), '无摄像头素材')
  check('tv.detailDisabledFallback', timelineTrackRowDetailText({ enabled: false,
    clipCount: 5, disabledDetail: null }), '当前不可用')
  check('tv.detailEnabled', timelineTrackRowDetailText({ enabled: true, clipCount: 5,
    disabledDetail: null }), '5 个内容')

  check('tv.rowDefs', TIMELINE_TRACK_ROW_DEFINITIONS.length, 4)
  check('tv.rowDef0', TIMELINE_TRACK_ROW_DEFINITIONS[0].title, '缩放')
  check('tv.rowDef1', TIMELINE_TRACK_ROW_DEFINITIONS[1].title, '屏幕 3D')
  check('tv.rowDef2Track', TIMELINE_TRACK_ROW_DEFINITIONS[2].track, 'cameraMotion')
  check('tv.symbolZoom', timelineOptionalTrackSymbol('zoom'), 'plus.magnifyingglass')
  check('tv.symbolOverlays', timelineOptionalTrackSymbol('overlays'), 'square.3.layers.3d')
  check('tv.symbolFallback', timelineOptionalTrackSymbol('unknown'), 'square.stack')
  check('tv.valueLabelOn', timelineTrackVisibilityValueLabel(true), '轨道状态 · 显示')
  check('tv.valueLabelOff', timelineTrackVisibilityValueLabel(false), '轨道状态 · 隐藏')
  check('tv.toggleA11y', timelineTrackToggleAccessibilityLabel('缩放'), '缩放轨道')
  check('tv.helpHide', timelineTrackToggleHelpText({ enabled: true, visible: true,
    localizedTitle: '缩放', disabledDetail: null }), '隐藏“缩放”轨道；隐藏不会停用效果')
  check('tv.helpShow', timelineTrackToggleHelpText({ enabled: true, visible: false,
    localizedTitle: '缩放', disabledDetail: null }), '显示“缩放”轨道；隐藏不会停用效果')
  check('tv.helpDisabled', timelineTrackToggleHelpText({ enabled: false, visible: true,
    localizedTitle: '缩放', disabledDetail: '无摄像头素材' }), '无摄像头素材')
  check('tv.setTrackCancelsGesture', timelineSetTrackCancelsGesture(), true)

  // ================ 显示器选择
  check('ds.styleMask', CAPTURE_DISPLAY_PANEL_STYLE_MASK.length, 2)
  check('ds.styleMask0', CAPTURE_DISPLAY_PANEL_STYLE_MASK[0], 'borderless')
  check('ds.styleMask1', CAPTURE_DISPLAY_PANEL_STYLE_MASK[1], 'nonactivatingPanel')
  check('ds.collectionCount', CAPTURE_DISPLAY_PANEL_COLLECTION_BEHAVIOR.length, 4)
  check('ds.collection1', CAPTURE_DISPLAY_PANEL_COLLECTION_BEHAVIOR[1], 'fullScreenAuxiliary')
  check('ds.sharing', CAPTURE_DISPLAY_PANEL_SHARING_TYPE, 'readOnly')
  check('ds.isOpaque', CAPTURE_DISPLAY_PANEL_IS_OPAQUE, false)
  check('ds.hasShadow', CAPTURE_DISPLAY_PANEL_HAS_SHADOW, false)
  check('ds.hidesOnDeactivate', CAPTURE_DISPLAY_PANEL_HIDES_ON_DEACTIVATE, false)
  check('ds.canBecomeKey', captureDisplayCanBecomeKey(false), true)
  check('ds.cannotBecomeKeyRetiring', captureDisplayCanBecomeKey(true), false)
  check('ds.cannotBecomeMain', captureDisplayCanBecomeMain(), false)
  check('ds.screenNumberKey', CAPTURE_DISPLAY_SCREEN_NUMBER_KEY, 'NSScreenNumber')

  check('ds.escapeKeyCode', CAPTURE_DISPLAY_ESCAPE_KEY_CODE, 53)
  check('ds.keyCancel', captureDisplayKeyCommand({ keyCode: 53, hasCommandModifier: false,
    charactersIgnoringModifiers: null }), 'cancel')
  check('ds.keyStart', captureDisplayKeyCommand({ keyCode: 15, hasCommandModifier: true,
    charactersIgnoringModifiers: 'r' }), 'start')
  check('ds.keyStartUpper', captureDisplayKeyCommand({ keyCode: 15, hasCommandModifier: true,
    charactersIgnoringModifiers: 'R' }), 'start')
  check('ds.keyPassNoCommand', captureDisplayKeyCommand({ keyCode: 15, hasCommandModifier: false,
    charactersIgnoringModifiers: 'r' }), 'pass')
  check('ds.keyPassOther', captureDisplayKeyCommand({ keyCode: 3, hasCommandModifier: true,
    charactersIgnoringModifiers: 'f' }), 'pass')
  check('ds.swallowsCancel', captureDisplayCommandSwallowsEvent('cancel'), true)
  check('ds.swallowsStart', captureDisplayCommandSwallowsEvent('start'), true)
  check('ds.swallowsPass', captureDisplayCommandSwallowsEvent('pass'), false)

  const dsPlan = captureDisplayReconcilePlan({ screenDisplayIDs: [1, 2, 3],
    availableDisplayIDs: [1, 2, 3], previousPanelDisplayIDs: [2] })
  check('ds.planReuseCount', dsPlan.reuse.length, 1)
  check('ds.planReuseScreen', dsPlan.reuse[0].screenIndex, 1)
  check('ds.planReusePanel', dsPlan.reuse[0].panelIndex, 0)
  check('ds.planCreateCount', dsPlan.create.length, 2)
  check('ds.planCreate0', dsPlan.create[0], 0)
  check('ds.planCreate1', dsPlan.create[1], 2)
  check('ds.planRetireCount', dsPlan.retire.length, 0)

  const dsPlanRemoved = captureDisplayReconcilePlan({ screenDisplayIDs: [1, 9],
    availableDisplayIDs: [1], previousPanelDisplayIDs: [1, 2] })
  check('ds.planRemovedReuse', dsPlanRemoved.reuse.length, 1)
  check('ds.planRemovedCreate', dsPlanRemoved.create.length, 0)
  check('ds.planRemovedRetire', dsPlanRemoved.retire.length, 1)
  check('ds.planRemovedRetireIndex', dsPlanRemoved.retire[0], 1)

  // 不在可录列表里的屏幕（null / 未授权）不建面板
  const dsPlanUnknown = captureDisplayReconcilePlan({ screenDisplayIDs: [null, 7],
    availableDisplayIDs: [7], previousPanelDisplayIDs: [] })
  check('ds.planUnknownCreate', dsPlanUnknown.create.length, 1)
  check('ds.planUnknownCreateIndex', dsPlanUnknown.create[0], 1)

  check('ds.autoSelectOne', captureDisplayShouldAutoSelect(1), true)
  check('ds.autoSelectTwo', captureDisplayShouldAutoSelect(2), false)
  check('ds.refreshEmpty', captureDisplayRefreshOutcome({ displaysEmpty: true,
    selectedStillPresent: true }), 'cancel')
  check('ds.refreshSelectedGone', captureDisplayRefreshOutcome({ displaysEmpty: false,
    selectedStillPresent: false }), 'cancel')
  check('ds.refreshOK', captureDisplayRefreshOutcome({ displaysEmpty: false,
    selectedStillPresent: true }), 'reconcile')
  check('ds.guardOK', captureDisplaySelectionGuard({ activeTokenMatches: true,
    displayStillAvailable: true }), true)
  check('ds.guardStaleToken', captureDisplaySelectionGuard({ activeTokenMatches: false,
    displayStillAvailable: true }), false)
  check('ds.guardGone', captureDisplaySelectionGuard({ activeTokenMatches: true,
    displayStillAvailable: false }), false)

  check('ds.keyPanelUnderPointer', captureDisplayKeyPanelIndex({ pointerInsideIndices: [2],
    panelCount: 3 }), 2)
  check('ds.keyPanelFallback', captureDisplayKeyPanelIndex({ pointerInsideIndices: [],
    panelCount: 3 }), 0)
  check('ds.keyPanelNone', captureDisplayKeyPanelIndex({ pointerInsideIndices: [],
    panelCount: 0 }), null)
  check('ds.clearsFirstResponder', captureDisplayClearsFirstResponderAfterKey(), true)
  check('ds.retireOrder', CAPTURE_DISPLAY_RETIRE_ORDER.length, 5)
  check('ds.retireOrder0', CAPTURE_DISPLAY_RETIRE_ORDER[0], 'clearActiveToken')
  check('ds.retireOrder4', CAPTURE_DISPLAY_RETIRE_ORDER[4], 'retirePanels')
  check('ds.finishImmediately', captureDisplayFinishesTransitionImmediately(false), true)
  check('ds.preserveRetiring', captureDisplayFinishesTransitionImmediately(true), false)
  check('ds.retirementSteps', CAPTURE_DISPLAY_RETIREMENT_STEPS.length, 5)

  check('ds.insetHidden', captureViewfinderInset({ shown: false, selected: true }), -80)
  check('ds.insetSelected', captureViewfinderInset({ shown: true, selected: true }), 20)
  check('ds.insetIdle', captureViewfinderInset({ shown: true, selected: false }), 34)
  check('ds.hiddenInset', CAPTURE_VIEWFINDER_HIDDEN_INSET, -80)
  check('ds.idleInset', CAPTURE_VIEWFINDER_IDLE_INSET, 34)
  check('ds.selectedInset', CAPTURE_VIEWFINDER_SELECTED_INSET, 20)
  check('ds.armSelected', captureViewfinderArm(true), 54)
  check('ds.armIdle', captureViewfinderArm(false), 38)
  check('ds.strokeSelected', captureViewfinderStrokeAlpha(true), 1)
  check('ds.strokeIdle', captureViewfinderStrokeAlpha(false), 0.62)
  check('ds.widthSelected', captureViewfinderLineWidth(true), 3)
  check('ds.widthIdle', captureViewfinderLineWidth(false), 2)
  check('ds.shadowAlpha', CAPTURE_VIEWFINDER_SHADOW_ALPHA, 0.4)
  check('ds.shadowRadius', CAPTURE_VIEWFINDER_SHADOW_RADIUS, 8)

  check('ds.dimHidden', captureDisplayDimAlpha({ shown: false, selected: true }), 0)
  check('ds.dimSelected', captureDisplayDimAlpha({ shown: true, selected: true }), 0.08)
  check('ds.dimIdle', captureDisplayDimAlpha({ shown: true, selected: false }), 0.26)
  check('ds.tapSelectsIdle', captureDisplayOverlayTapSelects(false), true)
  check('ds.tapSelectsSelected', captureDisplayOverlayTapSelects(true), false)
  check('ds.hitTestOK', captureDisplayOverlayAcceptsHitTesting(false), true)
  check('ds.hitTestRetiring', captureDisplayOverlayAcceptsHitTesting(true), false)

  check('ds.islandBottom', CAPTURE_DISPLAY_ISLAND_BOTTOM_PADDING, 132)
  check('ds.islandRadius', CAPTURE_DISPLAY_ISLAND_CORNER_RADIUS, 30)
  check('ds.islandPadding', CAPTURE_DISPLAY_ISLAND_PADDING, 8)
  check('ds.islandSpacing', CAPTURE_DISPLAY_ISLAND_SPACING, 6)
  check('ds.islandLeading', CAPTURE_DISPLAY_ISLAND_NAME_LEADING, 24)
  check('ds.islandTrailing', CAPTURE_DISPLAY_ISLAND_NAME_TRAILING, 18)
  check('ds.islandNameFont', CAPTURE_DISPLAY_ISLAND_NAME_FONT_SIZE, 14)
  check('ds.islandSpecFont', CAPTURE_DISPLAY_ISLAND_SPEC_FONT_SIZE, 11)
  check('ds.islandTextSpacing', CAPTURE_DISPLAY_ISLAND_TEXT_SPACING, 2)
  check('ds.pipSize', CAPTURE_DISPLAY_RECORD_PIP_SIZE, 8)
  check('ds.islandOpacityShown', captureDisplayIslandOpacity(true), 1)
  check('ds.islandOpacityHidden', captureDisplayIslandOpacity(false), 0)
  check('ds.islandOffsetShown', captureDisplayIslandOffsetY(true, false), 0)
  check('ds.islandOffsetHidden', captureDisplayIslandOffsetY(false, false), 36)
  check('ds.islandOffsetReduced', captureDisplayIslandOffsetY(false, true), 0)
  check('ds.islandBlurShown', captureDisplayIslandBlur(true), 0)
  check('ds.islandBlurHidden', captureDisplayIslandBlur(false), 8)
  check('ds.islandScaleShown', captureDisplayIslandScale(true, false), 1)
  check('ds.islandScaleHidden', captureDisplayIslandScale(false, false), 0.94)
  check('ds.islandScaleReduced', captureDisplayIslandScale(false, true), 1)
  check('ds.hiddenOffset', CAPTURE_DISPLAY_ISLAND_HIDDEN_OFFSET_Y, 36)
  check('ds.hiddenBlur', CAPTURE_DISPLAY_ISLAND_HIDDEN_BLUR, 8)
  check('ds.hiddenScale', CAPTURE_DISPLAY_ISLAND_HIDDEN_SCALE, 0.94)

  check('ds.buttonKindSelected', captureDisplayPrimaryButtonKind(true), 'record')
  check('ds.buttonKindIdle', captureDisplayPrimaryButtonKind(false), 'primary')
  check('ds.actionLabelSelected', captureDisplayActionLabel(true), '开始录制')
  check('ds.actionLabelIdle', captureDisplayActionLabel(false), '选择此显示器')
  check('ds.selectLabel', CAPTURE_DISPLAY_SELECT_LABEL, '选择此显示器')
  check('ds.startLabel', CAPTURE_DISPLAY_START_LABEL, '开始录制')
  check('ds.cancelLabel', CAPTURE_DISPLAY_CANCEL_LABEL, '取消')
  check('ds.escapeHint', CAPTURE_DISPLAY_ESCAPE_HINT, 'esc')
  check('ds.startHint', CAPTURE_DISPLAY_START_HINT, '⌘R')
  check('ds.cancelHelp', CAPTURE_DISPLAY_CANCEL_HELP, '按 Esc 取消')
  check('ds.specText', captureDisplaySpecText({ width: 2560, height: 1440,
    refreshRate: 120 }), '2560 × 1440 · 120 Hz')
  check('ds.bothLabelsSize', captureDisplayButtonSizesForBothLabels(), true)
  check('ds.morphResponse', CAPTURE_DISPLAY_MORPH_ANIMATION.response, 0.42)
  check('ds.settleResponse', CAPTURE_DISPLAY_SETTLE_ANIMATION.response, 0.3)

  // ================ 原生控件
  check('rn.separatorTitle', RECORDER_MENU_SEPARATOR_TITLE, '')
  const rnAction = recorderMenuActionItem({ title: '打开' })
  check('rn.actionKind', rnAction.kind, 'action')
  check('rn.actionOn', rnAction.isOn, false)
  check('rn.actionEnabled', rnAction.isEnabled, true)
  check('rn.actionImage', rnAction.systemImage, null)
  const rnActionFull = recorderMenuActionItem({ title: '打开', systemImage: 'star',
    detail: '说明', isOn: true, isEnabled: false })
  check('rn.actionImage', rnActionFull.systemImage, 'star')
  check('rn.actionDetail', rnActionFull.detail, '说明')
  check('rn.actionOn', rnActionFull.isOn, true)
  check('rn.actionDisabled', rnActionFull.isEnabled, false)
  const rnInfo = recorderMenuInfoItem('说明行')
  check('rn.infoKind', rnInfo.kind, 'info')
  check('rn.infoDisabled', rnInfo.isEnabled, false)
  check('rn.infoTitle', rnInfo.title, '说明行')
  const rnSep = recorderMenuSeparatorItem()
  check('rn.sepKind', rnSep.kind, 'separator')
  check('rn.sepTitle', rnSep.title, '')
  check('rn.interactiveAction', recorderMenuItemIsInteractive('action'), true)
  check('rn.interactiveInfo', recorderMenuItemIsInteractive('info'), false)
  check('rn.interactiveSeparator', recorderMenuItemIsInteractive('separator'), false)
  check('rn.visibleAction', recorderMenuItemIsVisible('action'), true)
  check('rn.visibleSeparator', recorderMenuItemIsVisible('separator'), false)

  check('rn.focusAlpha', RECORDER_MENU_FOCUS_ALPHA, 0.62)
  check('rn.focusWidth', RECORDER_MENU_FOCUS_LINE_WIDTH, 1.5)
  const rnFocusBase = { isEnabled: true, hasNativeFocus: true, isKeyWindow: true,
    navigationIsVisible: true }
  check('rn.focusVisible', recorderMenuFocusVisible(rnFocusBase), true)
  check('rn.focusNotKey', recorderMenuFocusVisible({ ...rnFocusBase,
    isKeyWindow: false }), false)
  check('rn.focusNavHidden', recorderMenuFocusVisible({ ...rnFocusBase,
    navigationIsVisible: false }), false)
  check('rn.focusDisabled', recorderMenuFocusVisible({ ...rnFocusBase,
    isEnabled: false }), false)
  check('rn.focusInset', RECORDER_MENU_FOCUS_INSET, 0.75)
  check('rn.focusRadius', recorderMenuFocusRadius(10), 9.25)
  check('rn.focusRadiusFloor', recorderMenuFocusRadius(0.5), 0)
  check('rn.focusPathOK', recorderMenuFocusPathAllowed(20, 20), true)
  check('rn.focusPathTooNarrow', recorderMenuFocusPathAllowed(1, 20), false)
  check('rn.focusTracking', recorderMenuFocusTracking({ hasWindow: true,
    isEnabled: true }), true)
  check('rn.focusTrackingNoWindow', recorderMenuFocusTracking({ hasWindow: false,
    isEnabled: true }), false)
  check('rn.windowMatches', recorderMenuWindowMatches(true), true)
  check('rn.windowMismatch', recorderMenuWindowMatches(false), false)

  check('rn.hoverRadius', RECORDER_MENU_HOVER_CORNER_RADIUS, 10)
  check('rn.hoverOpacity', RECORDER_MENU_HOVER_OPACITY, 0.065)
  check('rn.isCircle', recorderMenuIsCircle({ width: 30, height: 30, cornerRadius: 15 }), true)
  check('rn.isCircleSmallRadius', recorderMenuIsCircle({ width: 30, height: 30,
    cornerRadius: 14 }), false)
  check('rn.isCircleOblong', recorderMenuIsCircle({ width: 30, height: 20,
    cornerRadius: 15 }), false)
  check('rn.isCircleZero', recorderMenuIsCircle({ width: 0, height: 0, cornerRadius: 15 }), false)
  check('rn.curveCircle', recorderMenuCornerCurve(true), 'circular')
  check('rn.curveContinuous', recorderMenuCornerCurve(false), 'continuous')
  check('rn.masksToBounds', recorderMenuMasksToBounds(), true)
  check('rn.hoverNotification', RECORDER_MENU_HOVER_NOTIFICATION,
    'cn.laogou.dogsc.recorder-hover-changed')
  check('rn.hoverGain', RECORDER_MENU_HOVER_GAIN, 1.6)
  check('rn.hoverAlpha', recorderMenuHoverAlpha({ hovering: true, isEnabled: true,
    highlightOpacity: 0.065 }), 0.104, 1e-12)
  check('rn.hoverAlphaNotHovering', recorderMenuHoverAlpha({ hovering: false,
    isEnabled: true, highlightOpacity: 0.065 }), 0)
  check('rn.hoverAlphaDisabled', recorderMenuHoverAlpha({ hovering: true, isEnabled: false,
    highlightOpacity: 0.065 }), 0)
  check('rn.hoverDurationReduced', recorderMenuHoverDuration(true), 0)
  check('rn.hoverDuration', recorderMenuHoverDuration(false), 0.14)
  check('rn.hoverDurationConstant', RECORDER_MENU_HOVER_DURATION, 0.14)
  check('rn.hoverCurve', RECORDER_MENU_HOVER_CURVE, 'easeOut')
  check('rn.hoverAnimationKey', RECORDER_MENU_HOVER_ANIMATION_KEY, 'recorderMenuHover')
  check('rn.hoverStyleChanged', recorderMenuHoverStyleChanged('a', 'b'), true)
  check('rn.hoverStyleSame', recorderMenuHoverStyleChanged('a', 'a'), false)
  check('rn.hoveringNoWindow', recorderMenuHovering({ hasWindow: false,
    boundsContainsPointer: true }), false)
  check('rn.hoveringInside', recorderMenuHovering({ hasWindow: true,
    boundsContainsPointer: true }), true)
  check('rn.hoverObserveNeeded', recorderMenuHoverObservationNeeded({ hasWindow: true,
    alreadyObserving: false }), true)
  check('rn.hoverObserveDuplicate', recorderMenuHoverObservationNeeded({ hasWindow: true,
    alreadyObserving: true }), false)
  check('rn.hoverObserveNoWindow', recorderMenuHoverObservationNeeded({ hasWindow: false,
    alreadyObserving: false }), false)
  check('rn.hoverRemove', recorderMenuShouldRemoveHoverObservation({ hasWindow: false,
    alreadyObserving: true }), true)
  check('rn.hoverKeep', recorderMenuShouldRemoveHoverObservation({ hasWindow: true,
    alreadyObserving: true }), false)

  check('rn.trackingAreaCount', RECORDER_MENU_TRACKING_AREA_OPTIONS.length, 4)
  check('rn.trackingArea3', RECORDER_MENU_TRACKING_AREA_OPTIONS[3], 'enabledDuringMouseDrag')
  check('rn.trackingZeroRect', RECORDER_MENU_TRACKING_AREA_USES_ZERO_RECT, true)
  check('rn.acceptsFirstMouse', recorderMenuAcceptsFirstMouse(), true)
  check('rn.pressChangeEnabled', recorderMenuPressChangeEnabled(true), true)
  check('rn.pressChangeDisabled', recorderMenuPressChangeEnabled(false), false)
  check('rn.mouseMovedEvents', recorderMenuRequiresMouseMovedEvents(), true)

  check('rn.triggerRadius', RECORDER_ACTION_TRIGGER_CORNER_RADIUS, 10)
  check('rn.triggerHighlight', RECORDER_ACTION_TRIGGER_HIGHLIGHT_OPACITY, 0.075)
  check('rn.triggerSendOn', RECORDER_ACTION_TRIGGER_SEND_ON, 'leftMouseUp')
  check('rn.triggerFocusRing', RECORDER_ACTION_TRIGGER_FOCUS_RING, 'none')
  check('rn.triggerBordered', RECORDER_ACTION_TRIGGER_IS_BORDERED, false)
  check('rn.triggerTitle', RECORDER_ACTION_TRIGGER_TITLE, '')
  check('rn.triggerUpdateFields', RECORDER_ACTION_TRIGGER_UPDATE_FIELDS.length, 7)
  check('rn.triggerIdentifier', recorderActionTriggerIdentifier('a'), 'a')
  check('rn.triggerIdentifierNull', recorderActionTriggerIdentifier(null), null)

  // ================ 场景预设
  check('sp.namePrefix', SCENE_PRESET_NAME_PREFIX, '场景')
  check('sp.nextFirst', scenePresetNextName([]), '场景 1')
  check('sp.nextSecond', scenePresetNextName(['场景 1']), '场景 2')
  check('sp.nextFourth', scenePresetNextName(['场景 1', '场景 2', '场景 3']), '场景 4')
  check('sp.nextGap', scenePresetNextName(['场景 2']), '场景 1')
  check('sp.nameKey', scenePresetNameKey('AbC'), 'abc')
  check('sp.conflict', scenePresetNameConflict({ name: 'A', savedNames: ['a'],
    savedIDs: ['1'], updatingID: null }), true)
  check('sp.conflictSelf', scenePresetNameConflict({ name: 'A', savedNames: ['a'],
    savedIDs: ['1'], updatingID: '1' }), false)
  check('sp.noConflict', scenePresetNameConflict({ name: 'B', savedNames: ['a'],
    savedIDs: ['1'], updatingID: null }), false)
  check('sp.trimmed', scenePresetTrimmedName('  x  '), 'x')
  check('sp.canSave', scenePresetCanSave({ name: 'x', hasConflict: false,
    isSaving: false }), true)
  check('sp.cannotSaveBlank', scenePresetCanSave({ name: '   ', hasConflict: false,
    isSaving: false }), false)
  check('sp.cannotSaveConflict', scenePresetCanSave({ name: 'x', hasConflict: true,
    isSaving: false }), false)
  check('sp.cannotSaveBusy', scenePresetCanSave({ name: 'x', hasConflict: false,
    isSaving: true }), false)
  check('sp.beginNew', scenePresetBeginEditing({ existingName: null,
    nextName: '场景 1' }).name, '场景 1')
  check('sp.beginUpdate', scenePresetBeginEditing({ existingName: 'A',
    nextName: '场景 1' }).name, 'A')
  check('sp.beginClearsError', scenePresetBeginEditing({ existingName: 'A',
    nextName: '场景 1' }).error, null)

  check('sp.truncateThreshold', SCENE_PRESET_LABEL_TRUNCATE_THRESHOLD, 14)
  check('sp.prefixLength', SCENE_PRESET_LABEL_PREFIX_LENGTH, 13)
  check('sp.ellipsis', SCENE_PRESET_LABEL_ELLIPSIS, '…')
  check('sp.labelShort', scenePresetLabelText('短名'), '短名')
  check('sp.labelExactLimit', scenePresetLabelText('12345678901234'), '12345678901234')
  check('sp.labelTruncated', scenePresetLabelText('123456789012345'), '1234567890123…')
  check('sp.labelTruncatedLength', scenePresetLabelText('123456789012345').length, 14)

  check('sp.buttonEmpty', scenePresetMenuButtonTitle({ hasSavedPresets: false,
    activeName: 'x' }), '保存场景')
  check('sp.buttonActive', scenePresetMenuButtonTitle({ hasSavedPresets: true,
    activeName: 'x' }), 'x')
  check('sp.buttonDefault', scenePresetMenuButtonTitle({ hasSavedPresets: true,
    activeName: null }), '场景预设')
  check('sp.emptySaveLabel', SCENE_PRESET_EMPTY_SAVE_LABEL, '保存场景')
  check('sp.defaultLabel', SCENE_PRESET_DEFAULT_LABEL, '场景预设')
  check('sp.menuTitle', SCENE_PRESET_MENU_TITLE, '场景预设')
  check('sp.updateLabel', SCENE_PRESET_UPDATE_LABEL, '更新此预设…')
  check('sp.modifiedBadge', SCENE_PRESET_MODIFIED_BADGE, '已修改')
  check('sp.modifiedDot', SCENE_PRESET_MODIFIED_DOT_SIZE, 9)
  check('sp.modifiedDotFont', SCENE_PRESET_MODIFIED_DOT_FONT_SIZE, 5)
  check('sp.buttonRadius', SCENE_PRESET_BUTTON_CORNER_RADIUS, 16)

  check('sp.notModifiedNoSnapshot', scenePresetIsModified({ hasSnapshot: false,
    backgroundSourceIsKnown: true, matchesRaw: false, matchesWithSubstitutedSource: false }), false)
  // 背景源已知时改用替换后的比较结果 —— 刚应用完的预设不该立刻显示「已修改」
  check('sp.substitutionSavesIt', scenePresetIsModified({ hasSnapshot: true,
    backgroundSourceIsKnown: true, matchesRaw: false, matchesWithSubstitutedSource: true }), false)
  check('sp.substitutionNotApplied', scenePresetIsModified({ hasSnapshot: true,
    backgroundSourceIsKnown: false, matchesRaw: true, matchesWithSubstitutedSource: false }), false)
  check('sp.modifiedWhenMismatch', scenePresetIsModified({ hasSnapshot: true,
    backgroundSourceIsKnown: true, matchesRaw: true, matchesWithSubstitutedSource: false }), true)
  check('sp.modifiedRawMismatch', scenePresetIsModified({ hasSnapshot: true,
    backgroundSourceIsKnown: false, matchesRaw: false, matchesWithSubstitutedSource: true }), true)

  const spKnownBase = { activePresetIDMatches: true, assetAvailable: true,
    snapshotAssetMatches: true, sourceInActiveSet: true, fileExists: true }
  check('sp.backgroundKnown', scenePresetBackgroundIsKnown(spKnownBase), true)
  check('sp.backgroundFileGone', scenePresetBackgroundIsKnown({ ...spKnownBase,
    fileExists: false }), false)
  check('sp.backgroundAssetGone', scenePresetBackgroundIsKnown({ ...spKnownBase,
    assetAvailable: false }), false)
  check('sp.backgroundNotInSet', scenePresetBackgroundIsKnown({ ...spKnownBase,
    sourceInActiveSet: false }), false)

  check('sp.rowHeight', SCENE_PRESET_ROW_HEIGHT, 84)
  check('sp.listMax', SCENE_PRESET_LIST_MAXIMUM_HEIGHT, 320)
  check('sp.listHeightTwo', scenePresetListHeight(2), 168)
  check('sp.listHeightClamped', scenePresetListHeight(10), 320)
  check('sp.listHeightEmpty', scenePresetListHeight(0), 0)
  check('sp.popoverWidth', SCENE_PRESET_POPOVER_WIDTH, 320)
  check('sp.popoverPadding', SCENE_PRESET_POPOVER_PADDING, 18)
  check('sp.menuSpacing', SCENE_PRESET_MENU_SPACING, 12)
  check('sp.cardSpacing', SCENE_PRESET_CARD_SPACING, 8)
  check('sp.rowIcon', SCENE_PRESET_ROW_ICON_SIZE, 14)
  check('sp.rowIconFrame', SCENE_PRESET_ROW_ICON_FRAME, 28)
  check('sp.rowSpacing', SCENE_PRESET_ROW_SPACING, 10)
  check('sp.rowPadding', SCENE_PRESET_ROW_PADDING, 12)
  check('sp.rowTitleFont', SCENE_PRESET_ROW_TITLE_FONT_SIZE, 13)
  check('sp.addButton', SCENE_PRESET_ADD_BUTTON_SIZE, 30)
  check('sp.addButtonIcon', SCENE_PRESET_ADD_BUTTON_ICON_SIZE, 14)
  check('sp.deleteWidth', SCENE_PRESET_DELETE_BUTTON_WIDTH, 26)
  check('sp.deleteHeight', SCENE_PRESET_DELETE_BUTTON_HEIGHT, 24)
  check('sp.defaultButtonHeight', SCENE_PRESET_DEFAULT_BUTTON_HEIGHT, 26)
  check('sp.updateButtonHeight', SCENE_PRESET_UPDATE_BUTTON_HEIGHT, 36)
  check('sp.cardBorderWidth', SCENE_PRESET_CARD_BORDER_WIDTH, 1.5)
  check('sp.cardBorderActive', scenePresetCardBorderAlpha(true), 1)
  check('sp.cardBorderIdle', scenePresetCardBorderAlpha(false), 0)
  check('sp.iconToneActive', scenePresetRowIconTone(true), 'primaryText')
  check('sp.iconToneIdle', scenePresetRowIconTone(false), 'secondaryText')
  check('sp.iconBgActive', scenePresetRowIconBackgroundAlpha(true), null)
  check('sp.iconBgIdle', scenePresetRowIconBackgroundAlpha(false), 0.06)
  check('sp.checkmarkActive', scenePresetRowCheckmarkVisible(true), true)
  check('sp.footerPadding', SCENE_PRESET_CARD_FOOTER_PADDING, 8)
  check('sp.footerSpacing', SCENE_PRESET_CARD_FOOTER_SPACING, 8)
  check('sp.defaultTitleOn', scenePresetDefaultButtonTitle(true), '新录制默认')
  check('sp.defaultTitleOff', scenePresetDefaultButtonTitle(false), '设为新录制默认')
  check('sp.defaultSymbolOn', scenePresetDefaultButtonSymbol(true), 'checkmark.circle.fill')
  check('sp.defaultSymbolOff', scenePresetDefaultButtonSymbol(false), 'circle')
  check('sp.defaultToggleOff', scenePresetDefaultToggleTarget('a', 'a'), null)
  check('sp.defaultToggleOn', scenePresetDefaultToggleTarget('a', 'b'), 'b')
  check('sp.defaultToggleFromNone', scenePresetDefaultToggleTarget(null, 'a'), 'a')
  check('sp.defaultHintOn', scenePresetDefaultHintText(true), '新录制将应用已选默认场景')
  check('sp.defaultHintOff', scenePresetDefaultHintText(false), '新录制沿用上次外观')
  check('sp.deleteHelp', scenePresetDeleteHelpText('A'), '删除预设：A')

  check('sp.noCrop', scenePresetRequiresSourceConfirmation({ includesCrop: false,
    cropIsFull: false, presetSourceDimensions: null, currentSourceDimensions: null }), false)
  check('sp.fullCrop', scenePresetRequiresSourceConfirmation({ includesCrop: true,
    cropIsFull: true, presetSourceDimensions: { width: 1920, height: 1080 },
    currentSourceDimensions: { width: 3840, height: 2160 } }), false)
  check('sp.noPresetDimensions', scenePresetRequiresSourceConfirmation({ includesCrop: true,
    cropIsFull: false, presetSourceDimensions: null,
    currentSourceDimensions: { width: 3840, height: 2160 } }), false)
  check('sp.sameDimensions', scenePresetRequiresSourceConfirmation({ includesCrop: true,
    cropIsFull: false, presetSourceDimensions: { width: 1920, height: 1080 },
    currentSourceDimensions: { width: 1920, height: 1080 } }), false)
  check('sp.differentDimensions', scenePresetRequiresSourceConfirmation({ includesCrop: true,
    cropIsFull: false, presetSourceDimensions: { width: 1920, height: 1080 },
    currentSourceDimensions: { width: 3840, height: 2160 } }), true)
  check('sp.unknownCurrentDimensions', scenePresetRequiresSourceConfirmation({ includesCrop: true,
    cropIsFull: false, presetSourceDimensions: { width: 1920, height: 1080 },
    currentSourceDimensions: null }), true)

  check('sp.noticeMissing', SCENE_PRESET_NOTICE_MISSING_BACKGROUND,
    '此预设的背景未包含或已不可用，已保留当前背景。')
  check('sp.noticeLegacy', SCENE_PRESET_NOTICE_LEGACY_PRESET,
    '这是旧版外观预设，已保留当前裁切和摄像头显隐。更新此预设后可保存完整场景。')
  check('sp.noticeNoCamera', SCENE_PRESET_NOTICE_NO_CAMERA_MEDIA,
    '摄像头布局已应用；当前项目没有摄像头素材。')
  check('sp.noticeSeparator', SCENE_PRESET_NOTICE_SEPARATOR, '\n\n')
  check('sp.noticesAll', scenePresetNotices({ hasAvailableBackground: false,
    includesCrop: false, cameraVisible: true, projectHasCameraMedia: false }).length, 3)
  check('sp.noticesNone', scenePresetNotices({ hasAvailableBackground: true,
    includesCrop: true, cameraVisible: true, projectHasCameraMedia: true }).length, 0)
  check('sp.noticesCameraHidden', scenePresetNotices({ hasAvailableBackground: true,
    includesCrop: true, cameraVisible: false, projectHasCameraMedia: false }).length, 0)
  const spNotices = scenePresetNotices({ hasAvailableBackground: true, includesCrop: true,
    cameraVisible: true, projectHasCameraMedia: false })
  check('sp.noticesOne', spNotices.length, 1)
  check('sp.noticesOneText', spNotices[0], SCENE_PRESET_NOTICE_NO_CAMERA_MEDIA)
  check('sp.noticesText', scenePresetNoticesText(['a', 'b']), 'a\n\nb')
  check('sp.noticesTextEmpty', scenePresetNoticesText([]), '')

  check('sp.saveError', SCENE_PRESET_SAVE_ERROR, '预设未保存。请确认背景文件可读取后重试。')
  check('sp.reportSaveError', scenePresetShouldReportSaveError(false), true)
  check('sp.silentOnCancel', scenePresetShouldReportSaveError(true), false)
  check('sp.reportApplyError', scenePresetShouldReportApplyError(false), true)
  check('sp.rejectStale', scenePresetShouldRejectStaleProject(true), true)
  check('sp.acceptFresh', scenePresetShouldRejectStaleProject(false), false)
  check('sp.staleDomain', SCENE_PRESET_STALE_STATE_DOMAIN, '场景配置')
  check('sp.actionName', scenePresetApplyActionName('A'), '应用场景预设“A”')
  check('sp.applyCommands', SCENE_PRESET_APPLY_COMMANDS.length, 6)
  check('sp.applyCommands0', SCENE_PRESET_APPLY_COMMANDS[0], 'replacingCanvas')
  check('sp.openingNeeded', scenePresetOpeningCommandNeeded(true), true)
  check('sp.openingSkipped', scenePresetOpeningCommandNeeded(false), false)

  const spDeleteDefault = scenePresetDeleteOutcome({ deletingID: 'a', defaultID: 'a',
    activeID: 'b' })
  check('sp.deleteClearsDefault', spDeleteDefault.clearsDefault, true)
  check('sp.deleteKeepsActive', spDeleteDefault.clearsActive, false)
  const spDeleteActive = scenePresetDeleteOutcome({ deletingID: 'a', defaultID: 'b',
    activeID: 'a' })
  check('sp.deleteClearsActive', spDeleteActive.clearsActive, true)
  check('sp.deleteKeepsDefault', spDeleteActive.clearsDefault, false)

  const spSavedSources = scenePresetKnownBackgroundSourcesAfterSave({ hasBackgroundAsset: true,
    backgroundSource: 's' })
  check('sp.savedSourcesCount', spSavedSources.length, 1)
  check('sp.savedSources0', spSavedSources[0], 's')
  check('sp.savedNoAsset', scenePresetKnownBackgroundSourcesAfterSave({ hasBackgroundAsset: false,
    backgroundSource: 's' }).length, 0)
  check('sp.savedNullSource', scenePresetKnownBackgroundSourcesAfterSave({ hasBackgroundAsset: true,
    backgroundSource: null }).length, 0)

  const spAppliedSources = scenePresetKnownBackgroundSourcesAfterApply({
    previousKnownSources: ['a'], newBackgroundSource: 'b' })
  check('sp.appliedSourcesCount', spAppliedSources.length, 2)
  check('sp.appliedSources0', spAppliedSources[0], 'a')
  check('sp.appliedSources1', spAppliedSources[1], 'b')
  check('sp.appliedDeduped', scenePresetKnownBackgroundSourcesAfterApply({
    previousKnownSources: ['a'], newBackgroundSource: 'a' }).length, 1)
  check('sp.appliedNoBackground', scenePresetKnownBackgroundSourcesAfterApply({
    previousKnownSources: ['a'], newBackgroundSource: null }).length, 0)
  check('sp.missingBackgroundError', SCENE_PRESET_MISSING_BACKGROUND_ERROR, 'fileReadNoSuchFile')

  // ================ 画布预览缓存
  check('cc.zoomRebuildNone', editorCanvasZoomTrackNeedsRebuild({ clipsChanged: false,
    durationChanged: false }), false)
  check('cc.zoomRebuildClips', editorCanvasZoomTrackNeedsRebuild({ clipsChanged: true,
    durationChanged: false }), true)
  // 片段没变但时长变了也必须重建（缩放索引按秒定位）
  check('cc.zoomRebuildDuration', editorCanvasZoomTrackNeedsRebuild({ clipsChanged: false,
    durationChanged: true }), true)
  check('cc.trackRebuildNone', editorCanvasTrackNeedsRebuild(false), false)
  check('cc.trackRebuild', editorCanvasTrackNeedsRebuild(true), true)
  check('cc.trackOrder', EDITOR_CANVAS_TRACK_ORDER.length, 4)
  check('cc.trackOrder3', EDITOR_CANVAS_TRACK_ORDER[3], 'stickers')
  check('cc.prewarmCount', editorCanvasPrewarmPlanCount([1, 2, 3]), 3)
  check('cc.prewarmReuse', editorCanvasPrewarmReuses({ contextEqual: true,
    timesEqual: true }), true)
  check('cc.prewarmStaleTimes', editorCanvasPrewarmReuses({ contextEqual: true,
    timesEqual: false }), false)
  check('cc.cropReuse', editorCanvasCropFrameReusable({ projectEqual: true, sizeEqual: true,
    aspectEqual: true, hasCachedFrame: true }), true)
  check('cc.cropNoFrame', editorCanvasCropFrameReusable({ projectEqual: true, sizeEqual: true,
    aspectEqual: true, hasCachedFrame: false }), false)
  check('cc.cropSizeChanged', editorCanvasCropFrameReusable({ projectEqual: true,
    sizeEqual: false, aspectEqual: true, hasCachedFrame: true }), false)

  check('cc.idleGate', EDITOR_CANVAS_PLAN_IDLE_GATE_MS, 180)
  check('cc.batchSize', EDITOR_CANVAS_PLAN_BATCH_SIZE, 8)
  check('cc.horizon', EDITOR_CANVAS_PLAN_HORIZON_SECONDS, 8)
  check('cc.lead', EDITOR_CANVAS_PLAN_LEAD_SECONDS, 0.2)
  check('cc.trail', EDITOR_CANVAS_PLAN_TRAIL_SECONDS, 0.2)
  check('cc.minSpan', EDITOR_CANVAS_PLAN_MINIMUM_SPAN_SECONDS, 0.5)
  check('cc.maxSpan', EDITOR_CANVAS_PLAN_MAXIMUM_SPAN_SECONDS, 2.5)

  check('cc.frameIndex', editorCanvasFrameIndex(1.5, 60), 90)
  check('cc.frameIndexNegative', editorCanvasFrameIndex(-1, 60), 0)
  check('cc.frameIndexNaN', editorCanvasFrameIndex(NaN, 60), 0)
  check('cc.frameIndexZeroRate', editorCanvasFrameIndex(0.5, 0), 1)
  check('cc.handleCurrent', editorCanvasHandleIsCurrent(1, 1), true)
  check('cc.handleStale', editorCanvasHandleIsCurrent(1, 2), false)

  check('cc.stepInvalidatePlaying', editorCanvasPreparationStep({ contextChanged: true,
    isPlaying: true, isInteracting: false, hasUsableFrames: true }), 'invalidate-then-stop')
  check('cc.stepKeepPlaying', editorCanvasPreparationStep({ contextChanged: false,
    isPlaying: true, isInteracting: false, hasUsableFrames: true }), 'keep-handle-while-playing')
  check('cc.stepKeepInteracting', editorCanvasPreparationStep({ contextChanged: false,
    isPlaying: false, isInteracting: true, hasUsableFrames: true }), 'keep-handle-while-playing')
  check('cc.stepStopNoFrames', editorCanvasPreparationStep({ contextChanged: false,
    isPlaying: true, isInteracting: false, hasUsableFrames: false }), 'stop-without-handle')
  check('cc.stepStart', editorCanvasPreparationStep({ contextChanged: false,
    isPlaying: false, isInteracting: false, hasUsableFrames: false }), 'start-preparation')
  check('cc.stopPlaying', editorCanvasShouldStopPreparation({ isPlaying: true,
    isInteracting: false }), true)
  check('cc.stopInteracting', editorCanvasShouldStopPreparation({ isPlaying: false,
    isInteracting: true }), true)
  check('cc.stopIdle', editorCanvasShouldStopPreparation({ isPlaying: false,
    isInteracting: false }), false)
  check('cc.keepHandleOK', editorCanvasCanKeepHandleWhileBusy({ contextStillMatches: true,
    frameCount: 3 }), true)
  check('cc.keepHandleNoFrames', editorCanvasCanKeepHandleWhileBusy({ contextStillMatches: true,
    frameCount: 0 }), false)
  check('cc.keepHandleContext', editorCanvasCanKeepHandleWhileBusy({ contextStillMatches: false,
    frameCount: 3 }), false)

  check('cc.startInputChanged', editorCanvasShouldStartPreparation({ inputChanged: true,
    taskIsNil: true, frameCount: 10, requestedFrameCount: 10 }), true)
  // 任务被取消后帧只装了一半 —— 必须重新启动
  check('cc.startPartial', editorCanvasShouldStartPreparation({ inputChanged: false,
    taskIsNil: true, frameCount: 3, requestedFrameCount: 10 }), true)
  check('cc.startComplete', editorCanvasShouldStartPreparation({ inputChanged: false,
    taskIsNil: true, frameCount: 10, requestedFrameCount: 10 }), false)
  check('cc.startTaskRunning', editorCanvasShouldStartPreparation({ inputChanged: false,
    taskIsNil: false, frameCount: 3, requestedFrameCount: 10 }), false)

  check('cc.installAllowed', editorCanvasInstallAllowed({ requestedGeneration: 1,
    currentGeneration: 1, inputMatches: true }), true)
  check('cc.installStaleGeneration', editorCanvasInstallAllowed({ requestedGeneration: 1,
    currentGeneration: 2, inputMatches: true }), false)
  check('cc.installInputChanged', editorCanvasInstallAllowed({ requestedGeneration: 1,
    currentGeneration: 1, inputMatches: false }), false)
  check('cc.clearsFrames', editorCanvasClearsFramesOnStart(true), true)
  check('cc.keepsFrames', editorCanvasClearsFramesOnStart(false), false)
  check('cc.completedSet', editorCanvasCompletedIndices([1, 2]).has(2), true)
  check('cc.skipCompleted', editorCanvasShouldDecodeIndex(1, new Set([1])), false)
  check('cc.decodeMissing', editorCanvasShouldDecodeIndex(2, new Set([1])), true)
  check('cc.frameTime', editorCanvasFrameTime(60, 60), 1)
  check('cc.frameTimeZeroRate', editorCanvasFrameTime(30, 0), 30)
  check('cc.installFinalEmpty', editorCanvasShouldInstallFinalBatch({ batchCount: 0,
    cancelled: false }), false)
  check('cc.installFinalOK', editorCanvasShouldInstallFinalBatch({ batchCount: 1,
    cancelled: false }), true)
  check('cc.installFinalCancelled', editorCanvasShouldInstallFinalBatch({ batchCount: 1,
    cancelled: true }), false)
  check('cc.invalidateOrder', EDITOR_CANVAS_INVALIDATE_ORDER.length, 4)
  check('cc.invalidateOrder0', EDITOR_CANVAS_INVALIDATE_ORDER[0], 'bumpGeneration')

  const ccFrames = new Map([[1, 'a'], [2, 'b']])
  check('cc.frameFound', editorCanvasFrameOrNothing(ccFrames, 1), 'a')
  // 不做「就近取一帧」回退
  check('cc.frameMissing', editorCanvasFrameOrNothing(ccFrames, 9), null)

  const ccRange = editorCanvasAnimationFrameRange({ requestedTime: 0, duration: 10,
    intervals: [{ start: 1, end: 2 }], frameRate: 60 })
  check('cc.rangeFirst', ccRange.firstFrame, 48)
  check('cc.rangeLast', ccRange.lastFrame, 132)
  check('cc.rangeNoDuration', editorCanvasAnimationFrameRange({ requestedTime: 0,
    duration: 0, intervals: [{ start: 1, end: 2 }], frameRate: 60 }), null)
  check('cc.rangeNoInterval', editorCanvasAnimationFrameRange({ requestedTime: 0,
    duration: 10, intervals: [], frameRate: 60 }), null)
  check('cc.rangeNaNTime', editorCanvasAnimationFrameRange({ requestedTime: NaN,
    duration: 10, intervals: [{ start: 1, end: 2 }], frameRate: 60 }).firstFrame, 48)
  // 区间太短时按 0.50 秒最短跨度撑开
  const ccShortRange = editorCanvasAnimationFrameRange({ requestedTime: 0, duration: 10,
    intervals: [{ start: 0, end: 0.1 }], frameRate: 60 })
  check('cc.shortRangeFirst', ccShortRange.firstFrame, 0)
  check('cc.shortRangeLast', ccShortRange.lastFrame, 30)

  check('cc.selectEarlier', editorCanvasSelectInterval([{ start: 2, end: 3 },
    { start: 1, end: 5 }], 0, 8).start, 1)
  check('cc.selectShorterEnd', editorCanvasSelectInterval([{ start: 0, end: 1 },
    { start: 0, end: 0.5 }], 0, 8).end, 0.5)
  check('cc.selectEnded', editorCanvasSelectInterval([{ start: 0, end: 1 }], 5, 8), null)
  check('cc.selectBeyondHorizon', editorCanvasSelectInterval([{ start: 9, end: 10 }], 0, 8), null)
  check('cc.rangeCount', editorCanvasFrameRangeCount({ firstFrame: 48, lastFrame: 132 }), 85)
  check('cc.rangeCountEmpty', editorCanvasFrameRangeCount({ firstFrame: 10,
    lastFrame: 5 }), 0)
  check('cc.framesIncomplete', editorCanvasFramesIncomplete({ frameCount: 80,
    firstFrame: 48, lastFrame: 132 }), true)
  check('cc.framesComplete', editorCanvasFramesIncomplete({ frameCount: 85,
    firstFrame: 48, lastFrame: 132 }), false)
  check('cc.cachesNoPixels', EDITOR_CANVAS_PLAN_CACHES_PIXELS, false)
}

await runTimelineCacheBatch()





async function runDesignSystemBatch() {
  // ========== 6 文件 / 2,105 行：设计令牌 / 录制器面层 / 配置弹层 /
  //            检查器动效 / 菜单桥 / 线条图标
  const {
    // ---- EditorDesignTokens.swift
    tokenRGBA, tokenGray, tokenBlack, tokenWhite, adaptiveColor, resolveAdaptive,
    colorWithOpacity, colorToCSS, EDITOR_BACKGROUND_DEEP, EDITOR_PANEL_SURFACE,
    EDITOR_SLEEPING_MONITOR, EDITOR_PANEL_RAISED, EDITOR_CARD_ELEVATED, EDITOR_CARD_TOP,
    EDITOR_CARD_BOTTOM, EDITOR_CHROME_BAR, EDITOR_STAGE, EDITOR_CARD_GRADIENT,
    EDITOR_STAGE_LIGHT, EDITOR_STAGE_VIGNETTE, EDITOR_ACCENT_GLOW, EDITOR_PLATINUM_ACCENT,
    EDITOR_PLATINUM_ACCENT_DEEP, EDITOR_PLATINUM_GRADIENT, EDITOR_TIMELINE_CLIP_TOP,
    EDITOR_TIMELINE_CLIP_BOTTOM, EDITOR_TIMELINE_ZOOM_SURFACE, EDITOR_TIMELINE_ZOOM_ACCENT,
    EDITOR_TIMELINE_ZOOM_INK, EDITOR_RECORDER_SURFACE, EDITOR_MEDIA_ACCENT, EDITOR_PLATINUM_MUTED,
    EDITOR_ON_ACCENT, EDITOR_CONTROL_WELL, EDITOR_AMBER_ACCENT, EDITOR_SUCCESS, EDITOR_RECORDING,
    EDITOR_SELECTION_TINT, EDITOR_RAIL_SELECTION_WASH, EDITOR_SELECTION_WASH, editorChrome,
    EDITOR_HAIRLINE, EDITOR_CONTROL_BORDER, EDITOR_GROUP_SURFACE, EDITOR_CARD_FILL,
    EDITOR_POPOVER_SELECTION_SURFACE, EDITOR_POPOVER_SECONDARY_TEXT, EDITOR_TOP_HIGHLIGHT,
    EDITOR_SLIDER_RAIL, EDITOR_SLIDER_INK, EDITOR_SLIDER_THUMB, EDITOR_ISLAND_OUTLINE,
    EDITOR_CONTACT_SHADOW, EDITOR_SOFT_SHADOW, EDITOR_AMBIENT_SHADOW, EDITOR_PRIMARY_TEXT,
    EDITOR_SECONDARY_TEXT, EDITOR_TERTIARY_TEXT, EDITOR_THEME_TOKENS, editorThemeColor,
    EDITOR_STATE_WASH_HOVER, EDITOR_STATE_WASH_OPEN, EDITOR_STATE_WASH_PRESSED,
    editorStateWashOpacity, EDITOR_FONT_PANEL_TITLE, EDITOR_FONT_SECTION_TITLE,
    EDITOR_FONT_CONTROL_LABEL, EDITOR_FONT_CONTROL_VALUE, EDITOR_FONT_HELPER,
    EDITOR_FONT_CAPTION, EDITOR_FONT_EYEBROW, EDITOR_TYPOGRAPHY, editorFont, editorFontCSS,
    EDITOR_SPACING_INSPECTOR_INSET, EDITOR_SPACING_SECTION_GAP, EDITOR_SPACING_CONTROL_GAP,
    EDITOR_SPACING_HEADING_GAP, EDITOR_SPACING_TILE_INSET, EDITOR_INTERFACE_SPACING,
    EDITOR_RADIUS_COMPACT, EDITOR_RADIUS_CONTROL, EDITOR_RADIUS_GROUP, EDITOR_RADIUS_CARD,
    EDITOR_RADIUS_FLOATING, EDITOR_RADIUS_TILE, editorRadiusOrderIsValid, EDITOR_HEIGHT_COMPACT,
    EDITOR_HEIGHT_SELECTION, EDITOR_HEIGHT_ACTION, EDITOR_INTERFACE_HEIGHT, editorClampedRadius,
    SPRING_INTERACTIVE, SPRING_FLUID, SPRING_SNAPPY, SPRING_GENTLE, SPRING_SETTLE, SPRING_LIFT,
    SPRING_CROSSFADE_DURATION, SPRING_HOVER_DURATION, SPRING_HOVER_REDUCED_DURATION,
    springAnimation, springMotion, editorRaisedThumbStyle, editorRaisedThumbShadowOpacity,
    EDITOR_FADING_HAIRLINE_STOPS, EDITOR_FADING_HAIRLINE_OPACITY, editorHairlineSize,
    editorFadingHairlineStops,
    // ---- RecorderSurfaceStyle.swift
    RECORDER_CHROME, RECORDER_INK, RECORDER_BASE, RECORDER_CANVAS, RECORDER_MUTED,
    RECORDER_FAINT, RECORDER_MINT, RECORDER_POSITIVE_INK, RECORDER_SELECTION, RECORDER_LIFT,
    RECORDER_RECORDING, RECORDER_DESTRUCTIVE_INK, RECORDER_AMBER_INK, RECORDER_MEDIA_OVERLAY,
    RECORDER_MEDIA_INK, RECORDER_PRIMARY_FILL, RECORDER_ON_PRIMARY, RECORDER_EDGE_TOP,
    RECORDER_EDGE_BOTTOM, RECORDER_MINT_WASH_ALPHA, RECORDER_SILVER_ALPHA, RECORDER_WELL_ALPHA,
    RECORDER_LINE_ALPHA, RECORDER_STYLE_TOKENS, recorderStyleColor, recorderStyleCSS,
    recorderDerived, RECORDER_MORPH_SPRING, RECORDER_SETTLE_SPRING, RECORDER_QUICK_SPRING,
    RECORDER_FADE_DURATION, recorderMotion, RECORDER_SURFACE_EDGE_WIDTH,
    RECORDER_SURFACE_SHADOW_RADIUS, RECORDER_SURFACE_SHADOW_Y, RECORDER_SURFACE_SHADOW_ALPHA,
    recorderSurfaceSpec, recorderSurfaceStyle, RECORDER_PILL_KINDS, RECORDER_PILL_HEIGHT,
    RECORDER_PILL_FONT_SIZE, RECORDER_PILL_FONT_WEIGHT, recorderPillHorizontalPadding,
    RECORDER_PILL_PRESS_SCALE, RECORDER_PILL_DISABLED_OPACITY, recorderPillForeground,
    recorderPillFillAlpha, recorderPillFillBase, recorderPillFill, recorderPillFocusColor,
    recorderPillRender, RECORDER_KEY_HINT_SIZE, RECORDER_KEY_HINT_OPACITY,
    CAPTURE_VIEWFINDER_CORNER_RADIUS, captureViewfinderCorners, captureViewfinderCommands,
    captureViewfinderArmFits, RECORDER_RAISED_RADIUS, recorderRaisedFill,
    RECORDER_BUTTON_PRESS_ALPHA, RECORDER_BUTTON_PRIMARY_ALPHA, recorderButtonForeground,
    recorderButtonFill, RECORDER_BUTTON_FOCUS_ALPHA, RECORDER_PLAIN_PRESS_CORNER_RADIUS,
    RECORDER_PRESS_SCALE, RECORDER_PRESS_OPACITY, RECORDER_PRESS_SPRING_DOWN,
    RECORDER_PRESS_SPRING_UP, RECORDER_PRESS_SPRING_DAMPING, recorderPressFeedback,
    RECORDER_NATIVE_ACTION_HIGHLIGHT_OPACITY, RECORDER_NATIVE_ACTION_DISABLED_OPACITY,
    RECORDER_SELECTION_ENTRANCE_OFFSET, RECORDER_SELECTION_ENTRANCE_SCALE,
    RECORDER_SELECTION_ENTRANCE_DURATION, RECORDER_SELECTION_ENTRANCE_REDUCED_DURATION,
    recorderSelectionEntrance, RECORDER_OVERLAY_FADE_IN_DURATION, recorderOverlayShouldAnimate,
    RECORDER_CIRCLE_PRESS_RADIUS, RECORDER_CIRCLE_PRESS_HOVER_ALPHA, recorderCircleHoverAlpha,
    // ---- RecorderConfigurationViews.swift
    RECORDER_INPUT_KINDS, recorderInputTitle, recorderInputIsOn, recorderInputToggleIntent,
    recorderInputRefreshesDevicesOnAppear, RECORDER_INPUT_POPOVER_SPACING,
    RECORDER_INPUT_TOGGLE_ROW_HEIGHT, RECORDER_INPUT_TOGGLE_ROW_PADDING,
    RECORDER_INPUT_TOGGLE_FONT_SIZE, RECORDER_INPUT_TOGGLE_FONT_WEIGHT,
    RECORDER_LEVEL_WAVE_HEIGHT, RECORDER_LEVEL_WAVE_PADDING_HORIZONTAL,
    RECORDER_LEVEL_WAVE_PADDING_TOP, RECORDER_LEVEL_WAVE_PADDING_BOTTOM,
    RECORDER_CAMERA_PREVIEW_HEIGHT, RECORDER_CAMERA_PREVIEW_RADIUS,
    RECORDER_CAMERA_PREVIEW_PADDING_HORIZONTAL, RECORDER_CAMERA_PREVIEW_PADDING_TOP,
    RECORDER_CAMERA_PREVIEW_BUTTON_SPACING, RECORDER_CAMERA_PREVIEW_BUTTON_PADDING,
    RECORDER_CAMERA_PREVIEW_BUTTON_SIZE, RECORDER_CAMERA_PREVIEW_BUTTON_FONT_SIZE,
    RECORDER_CAMERA_PREVIEW_BUTTON_FONT_WEIGHT, RECORDER_CAMERA_PREVIEW_BUTTON_PRESS_RADIUS,
    RECORDER_CAMERA_PREVIEW_INSERT_SCALE, RECORDER_RESOLUTION_ROW_HEIGHT,
    RECORDER_RESOLUTION_ROW_PADDING, RECORDER_RESOLUTION_ROW_RADIUS,
    RECORDER_RESOLUTION_ROW_FONT_SIZE, RECORDER_RESOLUTION_CHEVRON_SIZE,
    RECORDER_RESOLUTION_CHEVRON_ROTATION, recorderChevronRotation,
    RECORDER_RESOLUTION_PLACEHOLDER, RECORDER_RESOLUTION_AUTO_TITLE,
    RECORDER_DEVICE_LIST_EMPTY_TITLE, RECORDER_DEVICE_LIST_EMPTY_PADDING_HORIZONTAL,
    RECORDER_DEVICE_LIST_EMPTY_PADDING_VERTICAL, RECORDER_SYSTEM_AUDIO_DISABLED_OPACITY,
    RECORDER_DEVICE_AUDIO_NOTE, RECORDER_DEVICE_AUDIO_NOTE_PADDING_HORIZONTAL,
    RECORDER_DEVICE_AUDIO_NOTE_PADDING_VERTICAL, RECORDER_LEVEL_WAVE_SAMPLE_COUNT,
    RECORDER_LEVEL_WAVE_BAR_SPACING, RECORDER_LEVEL_WAVE_TICK_SECONDS,
    RECORDER_LEVEL_WAVE_ACTIVE_THRESHOLD, RECORDER_LEVEL_WAVE_HEIGHT_GAIN,
    RECORDER_LEVEL_WAVE_MIN_HEIGHT, RECORDER_LEVEL_WAVE_MIN_OPACITY,
    RECORDER_LEVEL_WAVE_OPACITY_RANGE, recorderLevelWaveBarWidth, recorderLevelWaveBarHeight,
    recorderLevelWaveBarOpacity, recorderLevelWaveBarColor, recorderLevelWavePush,
    recorderLevelWaveInitialSamples, recorderLevelWaveAnimates,
    RECORDER_LEVEL_WAVE_TICK_ANIMATION_DURATION, RECORDER_SAVE_POPOVER_WIDTH,
    RECORDER_SAVE_POPOVER_SPACING, RECORDER_SAVE_TEXTFIELD_HEIGHT,
    RECORDER_SAVE_TEXTFIELD_PADDING, RECORDER_SAVE_TEXTFIELD_OUTER_HORIZONTAL,
    RECORDER_SAVE_TEXTFIELD_OUTER_VERTICAL, RECORDER_SAVE_TEXTFIELD_PLACEHOLDER,
    RECORDER_CODEC_SEGMENT_HEIGHT, RECORDER_CODEC_SEGMENT_RADIUS,
    RECORDER_CODEC_SEGMENT_OUTER_PADDING, RECORDER_CODEC_SEGMENT_FONT_SIZE,
    recorderCodecSegmentLabel, RECORDER_CODEC_SELECTED_AX_VALUE, RECORDER_QUALITY_ROW_HEIGHT,
    RECORDER_QUALITY_ROW_PADDING, RECORDER_QUALITY_ROW_ICON_SLOT, RECORDER_QUALITY_ROW_SPACING,
    RECORDER_QUALITY_ROW_FONT_SIZE, RECORDER_QUALITY_GROUP_INDENT, RECORDER_QUALITY_LABEL,
    RECORDER_SAVE_RULE_HEIGHT, RECORDER_SAVE_RULE_PADDING_HORIZONTAL,
    RECORDER_SAVE_RULE_PADDING_VERTICAL, RECORDER_SAVE_WARNING_FONT_SIZE,
    RECORDER_SAVE_WARNING_PADDING_HORIZONTAL, RECORDER_SAVE_WARNING_PADDING_TOP,
    RECORDER_SAVE_ACTION_SPECS, recorderSaveActionRows, recorderShowsCodecSegments,
    recorderShowsDesktopToggles, RECORDER_HIDE_DESKTOP_FILES_ROW, RECORDER_HIDE_DOCK_ROW,
    recorderShowsFrameRateWarning, RECORDER_SYSTEM_AUDIO_ALL_TITLE, RECORDER_SYSTEM_AUDIO_APP_TITLE,
    recorderSelectedAppRowEnabled, recorderSelectedAppSubtitle,
    RECORDER_CAMERA_PREVIEW_VIDEO_GRAVITY, RECORDER_CAMERA_PREVIEW_BACKGROUND_ALPHA,
    RECORDER_CAMERA_PREVIEW_DEFAULT_MIRRORED, recorderCameraPreviewTransform,
    RECORDER_CAMERA_PREVIEW_DISABLES_LAYOUT_ACTIONS, recorderCameraPreviewLayerFrame,
    recorderCameraPreviewLayerPosition, RECORDER_CAMERA_PREVIEW_RELEASE_ORDER,
    RECORDER_CAMERA_PREVIEW_REDRAWS_ON_APPEARANCE_CHANGE, recorderCameraPreviewBackground,
    recorderPreviewButtonStyle, RECORDER_CAMERA_PREVIEW_ACTIONS, RECORDER_CAMERA_EFFECTS_ORDER,
    recorderConfigurationColors,
    // ---- EditorInspectorMotion.swift
    EDITOR_PAGE_OUTGOING, EDITOR_PAGE_INCOMING_DELAY, CONSOLE_REVEAL_SPRING,
    CONSOLE_REVEAL_OFFSET_Y, CONSOLE_REVEAL_SCALE, CONSOLE_REVEAL_ANCHOR,
    CONSOLE_REVEAL_DISTANCE_CAP, CONSOLE_REVEAL_MAX_EXTRA_DELAY, consoleRevealDelay,
    consoleRevealHidden, consoleRevealStyle, consoleRevealAnimation, CONSOLE_DROP_OFFSET_Y,
    CONSOLE_DROP_SCALE, CONSOLE_DROP_TIMING_CURVE, consoleDropStyle, consolePageTransition,
    editorSubpageIncomingOffset, EDITOR_SUBPAGE_OUTGOING_RATIO, editorSubpageOutgoingOffset,
    EDITOR_SUBPAGE_SPRING, EDITOR_SUBPAGE_OPACITY, EDITOR_SUBPAGE_SCALE,
    editorSubpageTransition, CONSOLE_PAGE_ARRIVAL_OFFSET_Y, CONSOLE_PAGE_ARRIVAL_SPRING,
    consolePageArrivalHidden, consolePageArrivalStyle, EDITOR_ROLLING_TITLE_SIZE,
    EDITOR_ROLLING_TITLE_HEIGHT_RATIO, EDITOR_ROLLING_TITLE_TRACKING_RATIO,
    editorRollingTitleHeight, EDITOR_ROLLING_GLYPH_TRAVEL_RATIO, editorRollingGlyphTravel,
    editorRollingGlyphPhases, EDITOR_ROLLING_SPRING, EDITOR_ROLLING_GLYPH_DELAY_BASE,
    EDITOR_ROLLING_GLYPH_DELAY_STEP, editorRollingGlyphDelay, editorRollingGlyphChange,
    EDITOR_CONSOLE_HUD_HOLD_SECONDS, EDITOR_CONSOLE_HUD_RELEASE_SECONDS, EDITOR_CONSOLE_HUD_IDLE,
    editorConsoleHUDShow, editorConsoleHUDRelease, editorConsoleHUDHide,
    EDITOR_CONSOLE_HUD_INSET_ACTIVE, EDITOR_CONSOLE_HUD_INSET_IDLE, editorConsoleHUDInset,
    EDITOR_CONSOLE_HUD_BRACKET_SIZE, EDITOR_CONSOLE_HUD_BRACKET_LINE_WIDTH,
    EDITOR_CONSOLE_HUD_BRACKET_RADIUS, EDITOR_CONSOLE_HUD_BRACKET_SHADOW_ALPHA,
    EDITOR_CONSOLE_HUD_BRACKET_SHADOW_RADIUS, editorConsoleHUDCornerPosition,
    EDITOR_CONSOLE_HUD_CAPSULE_HEIGHT, EDITOR_CONSOLE_HUD_CAPSULE_PADDING,
    EDITOR_CONSOLE_HUD_LABEL_SPACING, EDITOR_CONSOLE_HUD_BACKGROUND_ALPHA,
    EDITOR_CONSOLE_HUD_LABEL_OPACITY, EDITOR_CONSOLE_HUD_FONT_SIZE,
    editorConsoleHUDCapsuleOffset, EDITOR_CONSOLE_HUD_HIDDEN_OFFSET_Y, editorConsoleHUDStyle,
    EDITOR_CONSOLE_HUD_SPRING, editorConsoleHUDAnimation, editorConsoleHUDBracketPath,
    // ---- EditorMenuBridge.swift
    EDITOR_MENU_FILE_IDENTIFIER, EDITOR_MENU_EDIT_IDENTIFIER,
    EDITOR_MENU_PROJECT_MEDIA_SEPARATOR_IDENTIFIER, EDITOR_MENU_EXPORT_PROJECT_MEDIA_IDENTIFIER,
    EDITOR_MENU_REPLACE_CAMERA_MEDIA_IDENTIFIER, EDITOR_MENU_PROJECT_MEDIA_IDENTIFIERS,
    editorMenuItem, EDITOR_MENU_ACTION_OPEN_PROJECT, EDITOR_MENU_ACTION_EXPORT,
    EDITOR_MENU_ACTION_UNDO, EDITOR_MENU_ACTION_REDO, EDITOR_MENU_ACTION_SHOW_HELP,
    EDITOR_MENU_ACTION_TOGGLE_FULL_SCREEN, EDITOR_MENU_SELECTOR_UNDO_NATIVE,
    EDITOR_MENU_SELECTOR_REDO_NATIVE, EDITOR_MENU_FILE_ITEMS, EDITOR_MENU_UNDO_ITEM,
    EDITOR_MENU_REDO_ITEM, EDITOR_MENU_FILE_INSERTION_INDEX, editorMenuEditInsertionIndex,
    editorMenuFindRoot, editorMenuFindByAction, editorMenuInstallPlan,
    editorMenuFindExistingEditRoot, editorMenuEditInstallPlan, editorMenuIsViewRoot,
    editorMenuVisibilityTargets, editorMenuVisibilityPlan, editorMenuIsGeneratedHelpRoot,
    editorMenuHelpRootsToRemove, EDITOR_MENU_CLEARS_HELP_MENU_ROLE,
    EDITOR_MENU_STANDARD_TITLES, EDITOR_MENU_HIDE_FORMAT, EDITOR_MENU_FULL_SCREEN_ENTER_TITLE,
    EDITOR_MENU_FULL_SCREEN_EXIT_TITLE, EDITOR_MENU_SERVICES_TITLE, EDITOR_MENU_WINDOWS_TITLE,
    EDITOR_MENU_VIEW_TITLE, editorMenuHideTitle, editorMenuFullScreenTitle,
    editorMenuLocalizedTitle, editorMenuLocalizePlan, editorMenuUndoTarget, editorMenuRedoTarget,
    editorMenuUndoTitle, editorMenuRedoTitle, editorMenuValidate, editorMenuAttach,
    editorMenuDetach, EDITOR_MENU_REQUEST_CHANNELS,
    // ---- AppLineIcon.swift
    APP_LINE_ICON_GRID, APP_LINE_ICON_DEFAULT_SIZE, APP_LINE_ICON_KINDS,
    appLineIconStrokeWidth, appLineIconOps, appLineIconOpCount, appLineIconScale,
    appLineIconCommands, appLineIconBounds, appLineIconFitsGrid, appLineIconCenter,
    appLineIconRender, appLineIconCommandSummary, APP_LINE_ICON_MIRROR_PAIRS,
    APP_LINE_ICON_ADDITIVE_PAIRS,
  } = m

  // ================= EditorDesignTokens：颜色模型 =================
  const dtRGBA = tokenRGBA(0.1, 0.2, 0.3)
  check('dt.rgbaR', dtRGBA.r, 0.1)
  check('dt.rgbaAlphaDefault', dtRGBA.a, 1)
  check('dt.grayAll', tokenGray(0.42).b, 0.42)
  check('dt.blackZero', tokenBlack(0.5).r, 0)
  check('dt.whiteOne', tokenWhite().g, 1)
  const dtFaded = colorWithOpacity(tokenWhite(1), 0.06)
  check('dt.fadeAlpha', dtFaded.a, 0.06)
  check('dt.fadeKeepsRGB', dtFaded.r, 1)
  check('dt.cssHalf', colorToCSS(tokenRGBA(0.5, 0.25, 0, 1)), 'rgba(128, 64, 0, 1)')
  check('dt.cssClamp', colorToCSS(tokenRGBA(2, -1, 0.5, 2)), 'rgba(255, 0, 128, 1)')
  check('dt.cssBase', colorToCSS(RECORDER_BASE('light')), 'rgba(253, 253, 254, 1)')
  const dtAdaptive = adaptiveColor(tokenWhite(1), tokenBlack(1))
  check('dt.adaptiveLight', resolveAdaptive(dtAdaptive, 'light').r, 1)
  check('dt.adaptiveDark', resolveAdaptive(dtAdaptive, 'dark').r, 0)

  // ================= EditorDesignTokens：色板 =================
  check('dt.deepLight', EDITOR_BACKGROUND_DEEP.light.r, 0.925)
  check('dt.deepDark', EDITOR_BACKGROUND_DEEP.dark.b, 0.033)
  check('dt.panelLight', EDITOR_PANEL_SURFACE.light.b, 0.996)
  check('dt.panelDark', EDITOR_PANEL_SURFACE.dark.r, 0.063)
  check('dt.sleepLight', EDITOR_SLEEPING_MONITOR.light.r, 0.79)
  check('dt.sleepDark', EDITOR_SLEEPING_MONITOR.dark.r, 0.24)
  check('dt.raisedDark', EDITOR_PANEL_RAISED.dark.b, 0.11)
  check('dt.cardElevatedEqualsPanel', EDITOR_CARD_ELEVATED.light.r, EDITOR_PANEL_SURFACE.light.r)
  check('dt.cardTopEqualsCardBottom', EDITOR_CARD_TOP.dark.r, EDITOR_CARD_BOTTOM.dark.r)
  check('dt.chromeBarDark', EDITOR_CHROME_BAR.dark.g, 0.065)
  check('dt.stageLight', EDITOR_STAGE.light.g, 0.929)
  check('dt.cardGradientFrom', EDITOR_CARD_GRADIENT.from, EDITOR_CARD_TOP)
  check('dt.cardGradientTo', EDITOR_CARD_GRADIENT.to, EDITOR_CARD_BOTTOM)
  check('dt.cardGradientStart', EDITOR_CARD_GRADIENT.startPoint, 'top')
  check('dt.stageLightAlphaDark', EDITOR_STAGE_LIGHT.dark.a, 0.075)
  check('dt.stageLightBlueDark', EDITOR_STAGE_LIGHT.dark.r, 0.55)
  check('dt.vignetteDark', EDITOR_STAGE_VIGNETTE.dark.a, 0.42)
  check('dt.accentGlowLight', EDITOR_ACCENT_GLOW.light.a, 0.22)
  check('dt.platinumLight', EDITOR_PLATINUM_ACCENT.light.r, 0.12)
  check('dt.platinumDark', EDITOR_PLATINUM_ACCENT.dark.r, 0.97)
  check('dt.platinumDeepSameLight', EDITOR_PLATINUM_ACCENT_DEEP.light.r, EDITOR_PLATINUM_ACCENT.light.r)
  check('dt.platinumGradientEnd', EDITOR_PLATINUM_GRADIENT.to, EDITOR_PLATINUM_ACCENT_DEEP)
  check('dt.clipTopDark', EDITOR_TIMELINE_CLIP_TOP.dark.r, 0.22)
  check('dt.clipBottomDark', EDITOR_TIMELINE_CLIP_BOTTOM.dark.r, 0.17)
  check('dt.zoomSurfaceDarkLight', EDITOR_TIMELINE_ZOOM_SURFACE.light.a, 0.06)
  check('dt.zoomAccentLight', EDITOR_TIMELINE_ZOOM_ACCENT.light.a, 0.24)
  check('dt.zoomInkDark', EDITOR_TIMELINE_ZOOM_INK.dark.r, 0.72)
  check('dt.recorderSurfaceIsPanel', EDITOR_RECORDER_SURFACE.light.r, EDITOR_PANEL_SURFACE.light.r)
  check('dt.mediaAccent', EDITOR_MEDIA_ACCENT.g, 0.941)
  check('dt.platinumMutedLight', EDITOR_PLATINUM_MUTED.light.r, 0.4)
  check('dt.onAccentLight', EDITOR_ON_ACCENT.light.r, 1)
  check('dt.onAccentDark', EDITOR_ON_ACCENT.dark.r, 0.08)
  check('dt.controlWellLight', EDITOR_CONTROL_WELL.light.a, 0.05)
  check('dt.controlWellDark', EDITOR_CONTROL_WELL.dark.a, 0.06)
  check('dt.amber', EDITOR_AMBER_ACCENT.g, 0.68)
  check('dt.success', EDITOR_SUCCESS.g, 0.82)
  check('dt.recordingRed', EDITOR_RECORDING.r, 1)
  check('dt.selectionTintIsPlatinum', EDITOR_SELECTION_TINT, EDITOR_PLATINUM_ACCENT)
  check('dt.railWashLight', EDITOR_RAIL_SELECTION_WASH.light.a, 0.075)
  check('dt.railWashDark', EDITOR_RAIL_SELECTION_WASH.dark.a, 0.14)
  check('dt.selectionWashDark', EDITOR_SELECTION_WASH.dark.a, 0.14)

  // ================= EditorDesignTokens：chrome 派生 =================
  check('dt.chromeLightInk', editorChrome(0.06).light.r, 0)
  check('dt.chromeDarkInk', editorChrome(0.06).dark.r, 1)
  check('dt.chromeAlpha', editorChrome(0.06).dark.a, 0.06)
  check('dt.chromeDefault', editorChrome().light.a, 1)
  check('dt.hairline', EDITOR_HAIRLINE.dark.a, 0.06)
  check('dt.controlBorder', EDITOR_CONTROL_BORDER.light.a, 0.085)
  check('dt.groupSurface', EDITOR_GROUP_SURFACE.dark.a, 0.035)
  check('dt.cardFill', EDITOR_CARD_FILL.light.a, 0.045)
  check('dt.popoverSelection', EDITOR_POPOVER_SELECTION_SURFACE.light.a, 0.045)
  check('dt.popoverSecondaryLight', EDITOR_POPOVER_SECONDARY_TEXT.light.r, 0.32)
  check('dt.popoverSecondaryDark', EDITOR_POPOVER_SECONDARY_TEXT.dark.r, 0.86)
  check('dt.topHighlightLight', EDITOR_TOP_HIGHLIGHT.light.a, 1)
  check('dt.topHighlightDark', EDITOR_TOP_HIGHLIGHT.dark.a, 0.17)
  check('dt.sliderRail', EDITOR_SLIDER_RAIL.light.a, 0.075)
  check('dt.sliderInkLight', EDITOR_SLIDER_INK.light.r, 0.12)
  check('dt.sliderThumbDark', EDITOR_SLIDER_THUMB.dark.r, 0.97)
  check('dt.islandOutlineLight', EDITOR_ISLAND_OUTLINE.light.a, 0.075)
  check('dt.islandOutlineDark', EDITOR_ISLAND_OUTLINE.dark.a, 0.07)
  check('dt.contactShadowDark', EDITOR_CONTACT_SHADOW.dark.a, 0.5)
  check('dt.softShadowLight', EDITOR_SOFT_SHADOW.light.a, 0.11)
  check('dt.ambientShadowDark', EDITOR_AMBIENT_SHADOW.dark.a, 0.3)
  check('dt.primaryTextLight', EDITOR_PRIMARY_TEXT.light.r, 0.1)
  check('dt.primaryTextDark', EDITOR_PRIMARY_TEXT.dark.r, 0.96)
  check('dt.secondaryTextDark', EDITOR_SECONDARY_TEXT.dark.r, 0.66)
  check('dt.tertiaryTextDark', EDITOR_TERTIARY_TEXT.dark.r, 0.46)
  // 深色下 tertiary 比 secondary 暗 —— 与浅色方向一致（0.52 > 0.46 反了）
  check('dt.tertiaryDarkerThanSecondaryDark',
    EDITOR_TERTIARY_TEXT.dark.r < EDITOR_SECONDARY_TEXT.dark.r, true)
  check('dt.themeTokenCount', Object.keys(EDITOR_THEME_TOKENS).length, 31)
  const dtTokenNames = Object.keys(EDITOR_THEME_TOKENS)
  for (const name of dtTokenNames) {
    check(`dt.token.${name}.light`, editorThemeColor(name, 'light') !== null, true)
    check(`dt.token.${name}.dark`, editorThemeColor(name, 'dark') !== null, true)
  }
  check('dt.tokenUnknown', editorThemeColor('nope', 'dark'), null)
  check('dt.tokenPrimaryDark', editorThemeColor('primaryText', 'dark').r, 0.96)

  // ================= EditorDesignTokens：状态洗色 =================
  check('dt.washHover', EDITOR_STATE_WASH_HOVER, 0.07)
  check('dt.washOpen', EDITOR_STATE_WASH_OPEN, 0.1)
  check('dt.washPressed', EDITOR_STATE_WASH_PRESSED, 0.12)
  check('dt.washIdle', editorStateWashOpacity('idle'), 0)
  check('dt.washOrderOpen', editorStateWashOpacity('open') > editorStateWashOpacity('hover'), true)
  check('dt.washOrderPressed',
    editorStateWashOpacity('pressed') > editorStateWashOpacity('open'), true)

  // ================= EditorDesignTokens：字号 / 间距 / 圆角 / 高度 =================
  check('dt.fontPanelTitleSize', EDITOR_FONT_PANEL_TITLE.size, 15)
  check('dt.fontPanelTitleWeight', EDITOR_FONT_PANEL_TITLE.weight, 600)
  check('dt.fontSectionTitle', EDITOR_FONT_SECTION_TITLE.size, 12)
  check('dt.fontControlValueWeight', EDITOR_FONT_CONTROL_VALUE.weight, 500)
  check('dt.fontHelperWeight', EDITOR_FONT_HELPER.weight, 400)
  check('dt.fontCaption', EDITOR_FONT_CAPTION.size, 11)
  check('dt.fontEyebrowWeight', EDITOR_FONT_EYEBROW.weight, 600)
  check('dt.typographyRoles', Object.keys(EDITOR_TYPOGRAPHY).length, 7)
  for (const role of Object.keys(EDITOR_TYPOGRAPHY)) {
    check(`dt.font.${role}.inRange`,
      EDITOR_TYPOGRAPHY[role].size >= 10 && EDITOR_TYPOGRAPHY[role].size <= 15, true)
    check(`dt.font.${role}.notMono`, EDITOR_TYPOGRAPHY[role].monospacedDigit, false)
  }
  check('dt.fontMonoOptIn', editorFont('helper', true).monospacedDigit, true)
  check('dt.fontMonoDefault', editorFont('helper').monospacedDigit, false)
  check('dt.fontMonoKeepsSize', editorFont('caption', true).size, 11)
  check('dt.fontCSS', editorFontCSS('caption'), '500 11px PuHui')
  check('dt.spacingInset', EDITOR_SPACING_INSPECTOR_INSET, 14)
  check('dt.spacingSection', EDITOR_SPACING_SECTION_GAP, 16)
  check('dt.spacingControl', EDITOR_SPACING_CONTROL_GAP, 8)
  check('dt.spacingHeading', EDITOR_SPACING_HEADING_GAP, 6)
  check('dt.spacingTile', EDITOR_SPACING_TILE_INSET, 14)
  check('dt.spacingCount', Object.keys(EDITOR_INTERFACE_SPACING).length, 5)
  check('dt.spacingSectionLargest',
    EDITOR_INTERFACE_SPACING.sectionGap > EDITOR_INTERFACE_SPACING.controlGap, true)
  check('dt.radiusCompact', EDITOR_RADIUS_COMPACT, 8)
  check('dt.radiusControl', EDITOR_RADIUS_CONTROL, 10)
  check('dt.radiusGroup', EDITOR_RADIUS_GROUP, 12)
  check('dt.radiusCard', EDITOR_RADIUS_CARD, 14)
  check('dt.radiusTile', EDITOR_RADIUS_TILE, 18)
  check('dt.radiusFloating', EDITOR_RADIUS_FLOATING, 20)
  check('dt.radiusOrder', editorRadiusOrderIsValid(), true)
  check('dt.heightCompact', EDITOR_HEIGHT_COMPACT, 30)
  check('dt.heightSelection', EDITOR_HEIGHT_SELECTION, 32)
  check('dt.heightAction', EDITOR_HEIGHT_ACTION, 32)
  check('dt.heightCount', Object.keys(EDITOR_INTERFACE_HEIGHT).length, 3)
  check('dt.clampRadiusBelowHalf', editorClampedRadius(20, 30), 15)
  check('dt.clampRadiusKeepsSmall', editorClampedRadius(4, 30), 4)
  check('dt.clampRadiusNegative', editorClampedRadius(-3, 30), 0)
  check('dt.clampRadiusZeroHeight', editorClampedRadius(8, 0), 0)

  // ================= EditorDesignTokens：弹簧 =================
  check('dt.springInteractive', SPRING_INTERACTIVE.response, 0.3)
  check('dt.springInteractiveDamping', SPRING_INTERACTIVE.dampingFraction, 1)
  check('dt.springFluid', SPRING_FLUID.response, 0.45)
  check('dt.springSnappy', SPRING_SNAPPY.response, 0.24)
  check('dt.springGentle', SPRING_GENTLE.response, 0.55)
  check('dt.springSettle', SPRING_SETTLE.response, 0.38)
  check('dt.springLift', SPRING_LIFT.response, 0.28)
  check('dt.crossfadeDuration', SPRING_CROSSFADE_DURATION, 0.16)
  check('dt.hoverDuration', SPRING_HOVER_DURATION, 0.15)
  check('dt.hoverReducedDuration', SPRING_HOVER_REDUCED_DURATION, 0.01)
  check('dt.springAnimationKind', springAnimation(SPRING_SETTLE).kind, 'spring')
  check('dt.springMotionInteractive', springMotion('interactive', false).kind, 'spring')
  check('dt.springMotionCrossfade', springMotion('crossfade', false).kind, 'easeOut')
  check('dt.springMotionCrossfadeDuration', springMotion('crossfade', false).duration, 0.16)
  check('dt.springMotionSettleReduced', springMotion('settle', true), null)
  check('dt.springMotionHoverReducedKind', springMotion('hover', true).kind, 'linear')
  check('dt.springMotionHoverReducedDuration', springMotion('hover', true).duration, 0.01)
  check('dt.springMotionHoverKind', springMotion('hover', false).kind, 'easeOut')
  check('dt.springMotionLift', springMotion('lift', false).response, 0.28)
  check('dt.raisedThumbAccent', editorRaisedThumbStyle(true, true, true).fill, 'palette')
  check('dt.raisedThumbAccentNoStroke', editorRaisedThumbStyle(true, true, true).strokeWidth, 0)
  check('dt.raisedThumbNoPalette', editorRaisedThumbStyle(false, true, true).fill, 'color')
  check('dt.raisedThumbStroke', editorRaisedThumbStyle(false, true, true).strokeWidth, 0.5)
  check('dt.raisedThumbShadowRadius', editorRaisedThumbStyle(true, true, true).shadowRadius, 2)
  check('dt.raisedThumbShadowY', editorRaisedThumbStyle(true, true, true).shadowY, 1)
  check('dt.raisedThumbShadowOn', editorRaisedThumbShadowOpacity(true), 1)
  check('dt.raisedThumbShadowOff', editorRaisedThumbShadowOpacity(false), 0)

  // ================= EditorDesignTokens：渐隐细线 =================
  check('dt.hairlineStopCount', EDITOR_FADING_HAIRLINE_STOPS.length, 4)
  check('dt.hairlineStopMiddle', EDITOR_FADING_HAIRLINE_STOPS[1].location, 0.18)
  check('dt.hairlineOpacity', EDITOR_FADING_HAIRLINE_OPACITY, 0.08)
  const dtStops = editorFadingHairlineStops(0.08)
  check('dt.stopsFirstTransparent', dtStops[0].alpha, 0)
  check('dt.stopsSecondAlpha', dtStops[1].alpha, 0.08)
  check('dt.stopsThirdAlpha', dtStops[2].alpha, 0.08)
  check('dt.stopsLastTransparent', dtStops[3].alpha, 0)
  check('dt.hairlineHorizontal', editorHairlineSize('horizontal').height, 1)
  check('dt.hairlineHorizontalWidth', editorHairlineSize('horizontal').width, null)
  check('dt.hairlineVerticalWidth', editorHairlineSize('vertical').width, 1)
  check('dt.hairlineVerticalHeight', editorHairlineSize('vertical').height, null)

  // ================= RecorderSurfaceStyle：色板 =================
  check('rs.chromeLight', RECORDER_CHROME('light').r, 0)
  check('rs.chromeDark', RECORDER_CHROME('dark').r, 1)
  check('rs.inkLight', RECORDER_INK('light').r, 0.1)
  check('rs.inkDark', RECORDER_INK('dark').a, 0.96)
  check('rs.baseLight', RECORDER_BASE('light').g, 0.992)
  check('rs.canvasDark', RECORDER_CANVAS('dark').g, 0.029)
  check('rs.mutedLight', RECORDER_MUTED('light').r, 0.36)
  check('rs.mutedDark', RECORDER_MUTED('dark').a, 0.56)
  check('rs.faintLight', RECORDER_FAINT('light').r, 0.5)
  check('rs.faintDark', RECORDER_FAINT('dark').a, 0.32)
  check('rs.mintGreen', RECORDER_MINT.g, 0.85)
  check('rs.positiveLightGreen', RECORDER_POSITIVE_INK('light').g, 0.46)
  check('rs.positiveDarkGreen', RECORDER_POSITIVE_INK('dark').g, 0.85)
  check('rs.mintWashAlpha', RECORDER_MINT_WASH_ALPHA, 0.18)
  check('rs.silverAlpha', RECORDER_SILVER_ALPHA, 0.06)
  check('rs.wellAlpha', RECORDER_WELL_ALPHA, 0.08)
  check('rs.selectionLight', RECORDER_SELECTION('light').a, 0.075)
  check('rs.selectionDark', RECORDER_SELECTION('dark').a, 0.14)
  check('rs.lineAlpha', RECORDER_LINE_ALPHA, 0.09)
  check('rs.liftLight', RECORDER_LIFT('light').a, 0.14)
  check('rs.liftDark', RECORDER_LIFT('dark').a, 0.4)
  check('rs.recordingGreen', RECORDER_RECORDING.g, 0.27)
  check('rs.destructiveLight', RECORDER_DESTRUCTIVE_INK('light').r, 0.76)
  check('rs.amberInkLight', RECORDER_AMBER_INK('light').g, 0.34)
  check('rs.mediaOverlayLight', RECORDER_MEDIA_OVERLAY('light').a, 0.94)
  check('rs.mediaOverlayDark', RECORDER_MEDIA_OVERLAY('dark').a, 0.55)
  check('rs.mediaInkDark', RECORDER_MEDIA_INK('dark').r, 1)
  check('rs.primaryFillLight', RECORDER_PRIMARY_FILL('light').r, 0.12)
  check('rs.onPrimaryDark', RECORDER_ON_PRIMARY('dark').r, 0.08)
  check('rs.edgeTopDark', RECORDER_EDGE_TOP('dark').a, 0.17)
  check('rs.edgeBottomLight', RECORDER_EDGE_BOTTOM('light').a, 0.07)
  check('rs.edgeBottomDark', RECORDER_EDGE_BOTTOM('dark').a, 0.04)
  check('rs.styleTokenCount', Object.keys(RECORDER_STYLE_TOKENS).length, 17)
  check('rs.styleColorLookup', recorderStyleColor('onPrimary', 'dark').r, 0.08)
  check('rs.styleCSS', recorderStyleCSS('base', 'light'), 'rgba(253, 253, 254, 1)')
  check('rs.derivedAlpha', recorderDerived('chrome', 0.06, 'light').a, 0.06)
  check('rs.derivedLightInk', recorderDerived('chrome', 0.06, 'light').r, 0)
  check('rs.derivedDarkInk', recorderDerived('chrome', 0.06, 'dark').r, 1)

  // ================= RecorderSurfaceStyle：动效 =================
  check('rs.morphResponse', RECORDER_MORPH_SPRING.response, 0.5)
  check('rs.morphDamping', RECORDER_MORPH_SPRING.dampingFraction, 0.82)
  check('rs.settleResponse', RECORDER_SETTLE_SPRING.response, 0.36)
  check('rs.settleDamping', RECORDER_SETTLE_SPRING.dampingFraction, 0.84)
  check('rs.quickResponse', RECORDER_QUICK_SPRING.response, 0.26)
  check('rs.fadeDuration', RECORDER_FADE_DURATION, 0.18)
  check('rs.motionMorph', recorderMotion('morph', false).response, 0.5)
  check('rs.motionMorphReduced', recorderMotion('morph', true), null)
  check('rs.motionSettleReduced', recorderMotion('settle', true), null)
  check('rs.motionQuickReduced', recorderMotion('quick', true), null)
  // fade 是唯一在减弱动态下仍然存在的动画
  check('rs.motionFadeReduced', recorderMotion('fade', true).kind, 'easeOut')
  check('rs.motionFadeReducedDuration', recorderMotion('fade', true).duration, 0.18)

  // ================= RecorderSurfaceStyle：面形 =================
  check('rs.edgeWidth', RECORDER_SURFACE_EDGE_WIDTH, 1)
  check('rs.shadowRadius', RECORDER_SURFACE_SHADOW_RADIUS, 22)
  check('rs.shadowY', RECORDER_SURFACE_SHADOW_Y, 10)
  check('rs.shadowAlphaConst', RECORDER_SURFACE_SHADOW_ALPHA, 0.85)
  check('rs.surfaceSpecDefaultShadow', recorderSurfaceSpec(18).castsShadow, false)
  check('rs.surfaceSpecRadius', recorderSurfaceSpec(18).radius, 18)
  const rsSurfaceFlat = recorderSurfaceStyle({ radius: 18, castsShadow: false }, 'light')
  check('rs.surfaceNoShadow', rsSurfaceFlat.shadowAlpha, 0)
  check('rs.surfaceFlatRadius', rsSurfaceFlat.radius, 18)
  check('rs.surfaceStrokeWidth', rsSurfaceFlat.strokeWidth, 1)
  check('rs.surfaceFill', rsSurfaceFlat.fill, 'rgba(253, 253, 254, 1)')
  const rsSurfaceLifted = recorderSurfaceStyle({ radius: 22, castsShadow: true }, 'dark')
  check('rs.surfaceShadowOn', rsSurfaceLifted.shadowAlpha, 0.85)
  check('rs.surfaceShadowY', rsSurfaceLifted.shadowY, 10)
  check('rs.surfaceStrokeTopDark', rsSurfaceLifted.strokeTop, 'rgba(255, 255, 255, 0.17)')
  check('rs.surfaceStrokeBottomDark', rsSurfaceLifted.strokeBottom, 'rgba(255, 255, 255, 0.04)')

  // ================= RecorderSurfaceStyle：药丸按钮 =================
  check('rs.pillKindCount', RECORDER_PILL_KINDS.length, 4)
  check('rs.pillHeight', RECORDER_PILL_HEIGHT, 44)
  check('rs.pillFontSize', RECORDER_PILL_FONT_SIZE, 13)
  check('rs.pillFontWeight', RECORDER_PILL_FONT_WEIGHT, 600)
  check('rs.pillPaddingQuiet', recorderPillHorizontalPadding('quiet'), 14)
  check('rs.pillPaddingRecord', recorderPillHorizontalPadding('record'), 18)
  check('rs.pillPaddingSoft', recorderPillHorizontalPadding('soft'), 18)
  check('rs.pillPressScale', RECORDER_PILL_PRESS_SCALE, 0.96)
  check('rs.pillDisabledOpacity', RECORDER_PILL_DISABLED_OPACITY, 0.4)
  check('rs.pillRecordWhite', recorderPillForeground('record', 'light').r, 1)
  check('rs.pillPrimaryDark', recorderPillForeground('primary', 'dark').r, 0.08)
  check('rs.pillSoftInk', recorderPillForeground('soft', 'light').r, 0.1)
  check('rs.pillQuietAlpha', recorderPillForeground('quiet', 'dark').a, 0.7488)
  // record / primary：静止最实、悬停次之、按下更淡
  check('rs.fillRecordIdle', recorderPillFillAlpha('record', false, false), 1)
  check('rs.fillRecordHover', recorderPillFillAlpha('record', true, false), 0.9)
  check('rs.fillRecordPressed', recorderPillFillAlpha('record', false, true), 0.78)
  check('rs.fillPrimaryIdle', recorderPillFillAlpha('primary', false, false), 0.96)
  check('rs.fillPrimaryPressed', recorderPillFillAlpha('primary', false, true), 0.78)
  // soft / quiet：静止最淡、按下最深（方向与上面相反）
  check('rs.fillSoftIdle', recorderPillFillAlpha('soft', false, false), 0.1)
  check('rs.fillSoftHover', recorderPillFillAlpha('soft', true, false), 0.15)
  check('rs.fillSoftPressed', recorderPillFillAlpha('soft', false, true), 0.2)
  check('rs.fillQuietIdle', recorderPillFillAlpha('quiet', false, false), 0)
  check('rs.fillQuietHover', recorderPillFillAlpha('quiet', true, false), 0.09)
  check('rs.fillQuietPressed', recorderPillFillAlpha('quiet', false, true), 0.14)
  check('rs.fillBaseRecord', recorderPillFillBase('record', 'light').r, 1)
  check('rs.fillSoftIsChrome', recorderPillFillBase('soft', 'dark').r, 1)
  check('rs.fillComposed', recorderPillFill('soft', false, false, 'light').a, 0.1)
  check('rs.focusPrimaryAlpha', recorderPillFocusColor('primary', 'light').a, 0.7)
  check('rs.focusOtherUsesChrome', recorderPillFocusColor('soft', 'dark').r, 1)
  const rsPillPressed = recorderPillRender('record',
    { hovered: false, pressed: true, enabled: true, reduces: false }, 'light')
  check('rs.pillRenderPressedScale', rsPillPressed.scale, 0.96)
  check('rs.pillRenderPressedOpacity', rsPillPressed.opacity, 1)
  check('rs.pillRenderForeground', rsPillPressed.foreground, 'rgba(255, 255, 255, 1)')
  const rsPillReduced = recorderPillRender('record',
    { hovered: false, pressed: true, enabled: true, reduces: true }, 'light')
  check('rs.pillRenderReducedNoScale', rsPillReduced.scale, 1)
  const rsPillDisabled = recorderPillRender('soft',
    { hovered: true, pressed: false, enabled: false, reduces: false }, 'light')
  check('rs.pillRenderDisabledOpacity', rsPillDisabled.opacity, 0.4)
  check('rs.pillRenderDisabledIgnoresHover',
    rsPillDisabled.fill, colorToCSS(colorWithOpacity(RECORDER_CHROME('light'), 0.1)))

  // ================= RecorderSurfaceStyle：键位 / 取景框 =================
  check('rs.keyHintSize', RECORDER_KEY_HINT_SIZE, 10.5)
  check('rs.keyHintOpacity', RECORDER_KEY_HINT_OPACITY, 0.62)
  check('rs.viewfinderRadius', CAPTURE_VIEWFINDER_CORNER_RADIUS, 16)
  const rsCorners = captureViewfinderCorners(10, 30, { width: 200, height: 100 })
  check('rs.cornerCount', rsCorners.length, 4)
  check('rs.corner0StartY', rsCorners[0].start[1], 40)
  check('rs.corner0StartX', rsCorners[0].start[0], 10)
  check('rs.corner0EndX', rsCorners[0].end[0], 40)
  check('rs.corner1StartX', rsCorners[1].start[0], 190)
  check('rs.corner1EndX', rsCorners[1].end[0], 160)
  check('rs.corner2StartY', rsCorners[2].start[1], 60)
  check('rs.corner3EndY', rsCorners[3].end[1], 90)
  const rsCmds = captureViewfinderCommands(10, 30, { width: 200, height: 100 })
  check('rs.commandCount', rsCmds.length, 8)
  check('rs.commandFirstOp', rsCmds[0].op, 'M')
  check('rs.commandSecondOp', rsCmds[1].op, 'Q')
  check('rs.commandArcStartX', rsCmds[0].points[0][0], 10)
  check('rs.commandArcStartY', rsCmds[0].points[0][1], 24)
  check('rs.armFits', captureViewfinderArmFits(30, { width: 200, height: 100 }, 10), true)
  check('rs.armTooLong', captureViewfinderArmFits(41, { width: 200, height: 100 }, 10), false)
  check('rs.armExact', captureViewfinderArmFits(40, { width: 200, height: 100 }, 10), true)

  // ================= RecorderSurfaceStyle：按钮 / 按压 =================
  check('rs.raisedRadius', RECORDER_RAISED_RADIUS, 12)
  check('rs.raisedSelected', recorderRaisedFill(true, 'light').a, 0.075)
  check('rs.raisedUnselected', recorderRaisedFill(false, 'light').a, 0.08)
  check('rs.buttonPressAlpha', RECORDER_BUTTON_PRESS_ALPHA, 0.8)
  check('rs.buttonPrimaryAlpha', RECORDER_BUTTON_PRIMARY_ALPHA, 0.95)
  check('rs.buttonForegroundPlain', recorderButtonForeground(false, false, 'light').r, 0.1)
  check('rs.buttonForegroundRecord', recorderButtonForeground(true, true, 'light').r, 1)
  check('rs.buttonForegroundPrimary', recorderButtonForeground(true, false, 'dark').r, 0.08)
  check('rs.buttonFillRecord', recorderButtonFill(true, true, false, 'light').a, 1)
  check('rs.buttonFillRecordPressed', recorderButtonFill(true, true, true, 'light').a, 0.8)
  check('rs.buttonFillPrimary', recorderButtonFill(true, false, false, 'light').a, 0.95)
  check('rs.buttonFillPlain', recorderButtonFill(false, false, false, 'light').a, 0.08)
  check('rs.buttonFocusAlpha', RECORDER_BUTTON_FOCUS_ALPHA, 0.65)
  check('rs.plainPressRadius', RECORDER_PLAIN_PRESS_CORNER_RADIUS, 10)
  check('rs.pressScale', RECORDER_PRESS_SCALE, 0.92)
  check('rs.pressOpacity', RECORDER_PRESS_OPACITY, 0.62)
  check('rs.pressSpringDown', RECORDER_PRESS_SPRING_DOWN, 0.14)
  check('rs.pressSpringUp', RECORDER_PRESS_SPRING_UP, 0.3)
  check('rs.pressSpringDamping', RECORDER_PRESS_SPRING_DAMPING, 0.7)
  const rsPressDown = recorderPressFeedback(true, true, false)
  check('rs.pressDownScale', rsPressDown.scale, 0.92)
  check('rs.pressDownOpacity', rsPressDown.opacity, 0.62)
  check('rs.pressDownResponse', rsPressDown.animation.response, 0.14)
  const rsPressUp = recorderPressFeedback(false, true, false)
  check('rs.pressUpResponse', rsPressUp.animation.response, 0.3)
  check('rs.pressUpOpacity', rsPressUp.opacity, 1)
  const rsPressReduced = recorderPressFeedback(true, true, true)
  check('rs.pressReducedNoScale', rsPressReduced.scale, 1)
  // 减弱动态只抑制位移，不抑制明暗
  check('rs.pressReducedKeepsOpacity', rsPressReduced.opacity, 0.62)
  check('rs.pressReducedNoAnimation', rsPressReduced.animation, null)
  check('rs.pressDisabled', recorderPressFeedback(true, false, false).scale, 1)
  check('rs.nativeHighlight', RECORDER_NATIVE_ACTION_HIGHLIGHT_OPACITY, 0.04)
  check('rs.nativeDisabled', RECORDER_NATIVE_ACTION_DISABLED_OPACITY, 0.4)

  // ================= RecorderSurfaceStyle：入场 / 淡入 / 圆形 =================
  check('rs.entranceOffset', RECORDER_SELECTION_ENTRANCE_OFFSET, 7)
  check('rs.entranceScale', RECORDER_SELECTION_ENTRANCE_SCALE, 0.985)
  check('rs.entranceDuration', RECORDER_SELECTION_ENTRANCE_DURATION, 0.2)
  check('rs.entranceReducedDuration', RECORDER_SELECTION_ENTRANCE_REDUCED_DURATION, 0.1)
  const rsEntrance = recorderSelectionEntrance(false)
  check('rs.entranceOffsetValue', rsEntrance.offsetY, 7)
  check('rs.entranceScaleValue', rsEntrance.scale, 0.985)
  check('rs.entranceDurationValue', rsEntrance.duration, 0.2)
  const rsEntranceReduced = recorderSelectionEntrance(true)
  check('rs.entranceReducedNoOffset', rsEntranceReduced.offsetY, 0)
  check('rs.entranceReducedNoScale', rsEntranceReduced.scale, 1)
  check('rs.entranceReducedDurationValue', rsEntranceReduced.duration, 0.1)
  check('rs.overlayDuration', RECORDER_OVERLAY_FADE_IN_DURATION, 0.18)
  check('rs.overlayAnimate', recorderOverlayShouldAnimate(false), true)
  check('rs.overlayNoAnimate', recorderOverlayShouldAnimate(true), false)
  check('rs.circleRadius', RECORDER_CIRCLE_PRESS_RADIUS, 18)
  check('rs.circleHoverAlpha', RECORDER_CIRCLE_PRESS_HOVER_ALPHA, 0.1)
  check('rs.circleHoverOn', recorderCircleHoverAlpha(true, true, false), 0.1)
  check('rs.circleHoverWhilePressed', recorderCircleHoverAlpha(true, true, true), 0)
  check('rs.circleHoverDisabled', recorderCircleHoverAlpha(false, true, false), 0)

  // ================= RecorderConfigurationViews：输入种类 =================
  check('rv.kindCount', RECORDER_INPUT_KINDS.length, 3)
  check('rv.kindOrder', RECORDER_INPUT_KINDS.join(','), 'microphone,camera,systemAudio')
  check('rv.titleMic', recorderInputTitle('microphone', 'screen'), '麦克风')
  check('rv.titleCamera', recorderInputTitle('camera', 'screen'), '摄像头')
  check('rv.titleSystemAudioScreen', recorderInputTitle('systemAudio', 'screen'), '系统声音')
  check('rv.titleSystemAudioDevice', recorderInputTitle('systemAudio', 'device'), '设备声音')
  const rvSnapshot = {
    source: 'screen',
    recordsMicrophone: true,
    recordsCamera: false,
    recordsSystemAudio: true,
    microphoneDeviceID: 'mic-1',
    cameraDeviceID: 'cam-2',
    cameraCaptureResolution: '1920×1080',
    systemAudioScope: 'all',
    selectedApplicationBundleIdentifier: 'cn.laogou.dogsc',
    selectedApplicationName: 'DogSC',
  }
  check('rv.isOnMic', recorderInputIsOn('microphone', rvSnapshot), true)
  check('rv.isOnCamera', recorderInputIsOn('camera', rvSnapshot), false)
  check('rv.isOnAudio', recorderInputIsOn('systemAudio', rvSnapshot), true)
  const rvToggleMic = recorderInputToggleIntent('microphone', false, rvSnapshot, 'cam-9')
  check('rv.toggleMicKind', rvToggleMic.kind, 'set-microphone-enabled')
  check('rv.toggleMicValue', rvToggleMic.value, false)
  check('rv.toggleMicKeepsDevice', rvToggleMic.deviceID, 'mic-1')
  const rvToggleCamOn = recorderInputToggleIntent('camera', true, rvSnapshot, 'cam-9')
  check('rv.toggleCameraKind', rvToggleCamOn.kind, 'select-camera')
  check('rv.toggleCameraFirstDevice', rvToggleCamOn.deviceID, 'cam-9')
  const rvToggleCamOff = recorderInputToggleIntent('camera', false, rvSnapshot, 'cam-9')
  check('rv.toggleCameraOffNil', rvToggleCamOff.deviceID, null)
  const rvToggleAudio = recorderInputToggleIntent('systemAudio', true, rvSnapshot, null)
  check('rv.toggleAudioKind', rvToggleAudio.kind, 'set-system-audio-enabled')
  check('rv.toggleAudioScope', rvToggleAudio.scope, 'all')
  check('rv.refreshMic', recorderInputRefreshesDevicesOnAppear('microphone'), true)
  check('rv.refreshAudio', recorderInputRefreshesDevicesOnAppear('systemAudio'), false)

  // ================= RecorderConfigurationViews：尺寸 =================
  check('rv.popoverSpacing', RECORDER_INPUT_POPOVER_SPACING, 4)
  check('rv.toggleRowHeight', RECORDER_INPUT_TOGGLE_ROW_HEIGHT, 40)
  check('rv.toggleRowPadding', RECORDER_INPUT_TOGGLE_ROW_PADDING, 10)
  check('rv.toggleFontSize', RECORDER_INPUT_TOGGLE_FONT_SIZE, 15)
  check('rv.toggleFontWeight', RECORDER_INPUT_TOGGLE_FONT_WEIGHT, 600)
  check('rv.waveHeight', RECORDER_LEVEL_WAVE_HEIGHT, 40)
  check('rv.wavePaddingH', RECORDER_LEVEL_WAVE_PADDING_HORIZONTAL, 10)
  check('rv.wavePaddingTop', RECORDER_LEVEL_WAVE_PADDING_TOP, 8)
  check('rv.wavePaddingBottom', RECORDER_LEVEL_WAVE_PADDING_BOTTOM, 6)
  check('rv.wavePaddingAsymmetric',
    RECORDER_LEVEL_WAVE_PADDING_TOP > RECORDER_LEVEL_WAVE_PADDING_BOTTOM, true)
  check('rv.previewHeight', RECORDER_CAMERA_PREVIEW_HEIGHT, 152)
  check('rv.previewRadius', RECORDER_CAMERA_PREVIEW_RADIUS, 14)
  check('rv.previewPaddingH', RECORDER_CAMERA_PREVIEW_PADDING_HORIZONTAL, 10)
  check('rv.previewPaddingTop', RECORDER_CAMERA_PREVIEW_PADDING_TOP, 6)
  check('rv.previewButtonSpacing', RECORDER_CAMERA_PREVIEW_BUTTON_SPACING, 6)
  check('rv.previewButtonPadding', RECORDER_CAMERA_PREVIEW_BUTTON_PADDING, 8)
  check('rv.previewButtonSize', RECORDER_CAMERA_PREVIEW_BUTTON_SIZE, 28)
  check('rv.previewButtonFont', RECORDER_CAMERA_PREVIEW_BUTTON_FONT_SIZE, 11)
  check('rv.previewButtonWeight', RECORDER_CAMERA_PREVIEW_BUTTON_FONT_WEIGHT, 600)
  check('rv.previewButtonPressRadius', RECORDER_CAMERA_PREVIEW_BUTTON_PRESS_RADIUS, 14)
  check('rv.previewInsertScale', RECORDER_CAMERA_PREVIEW_INSERT_SCALE, 0.96)
  check('rv.resolutionRowHeight', RECORDER_RESOLUTION_ROW_HEIGHT, 34)
  check('rv.resolutionRowPadding', RECORDER_RESOLUTION_ROW_PADDING, 10)
  check('rv.resolutionRowRadius', RECORDER_RESOLUTION_ROW_RADIUS, 10)
  check('rv.resolutionRowFont', RECORDER_RESOLUTION_ROW_FONT_SIZE, 12)
  check('rv.resolutionChevron', RECORDER_RESOLUTION_CHEVRON_SIZE, 9)
  check('rv.resolutionChevronRotation', RECORDER_RESOLUTION_CHEVRON_ROTATION, 180)
  check('rv.chevronCollapsed', recorderChevronRotation(false), 0)
  check('rv.chevronExpanded', recorderChevronRotation(true), 180)
  check('rv.resolutionPlaceholder', RECORDER_RESOLUTION_PLACEHOLDER, '采集分辨率')
  check('rv.resolutionAuto', RECORDER_RESOLUTION_AUTO_TITLE, '自动')
  check('rv.deviceEmpty', RECORDER_DEVICE_LIST_EMPTY_TITLE, '未发现设备')
  check('rv.deviceEmptyPaddingH', RECORDER_DEVICE_LIST_EMPTY_PADDING_HORIZONTAL, 10)
  check('rv.deviceEmptyPaddingV', RECORDER_DEVICE_LIST_EMPTY_PADDING_VERTICAL, 8)
  check('rv.audioDisabledOpacity', RECORDER_SYSTEM_AUDIO_DISABLED_OPACITY, 0.4)
  check('rv.deviceAudioNote', RECORDER_DEVICE_AUDIO_NOTE, '录制所选设备的声音')
  check('rv.deviceAudioNotePaddingH', RECORDER_DEVICE_AUDIO_NOTE_PADDING_HORIZONTAL, 10)
  check('rv.deviceAudioNotePaddingV', RECORDER_DEVICE_AUDIO_NOTE_PADDING_VERTICAL, 6)

  // ================= RecorderConfigurationViews：电平波形 =================
  check('rv.sampleCount', RECORDER_LEVEL_WAVE_SAMPLE_COUNT, 44)
  check('rv.barSpacing', RECORDER_LEVEL_WAVE_BAR_SPACING, 2.5)
  check('rv.tickSeconds', RECORDER_LEVEL_WAVE_TICK_SECONDS, 0.05)
  check('rv.tickWindow', RECORDER_LEVEL_WAVE_SAMPLE_COUNT * RECORDER_LEVEL_WAVE_TICK_SECONDS, 2.2)
  check('rv.activeThreshold', RECORDER_LEVEL_WAVE_ACTIVE_THRESHOLD, 0.03)
  check('rv.heightGain', RECORDER_LEVEL_WAVE_HEIGHT_GAIN, 1.5)
  check('rv.minHeight', RECORDER_LEVEL_WAVE_MIN_HEIGHT, 2.5)
  check('rv.minOpacity', RECORDER_LEVEL_WAVE_MIN_OPACITY, 0.35)
  check('rv.opacityRange', RECORDER_LEVEL_WAVE_OPACITY_RANGE, 0.65)
  check('rv.barWidth300', recorderLevelWaveBarWidth(300, 44), 4.375)
  check('rv.barWidthTiny', recorderLevelWaveBarWidth(20, 44), 1)
  check('rv.barWidthZeroCount', recorderLevelWaveBarWidth(300, 0), 1)
  check('rv.barHeightSilent', recorderLevelWaveBarHeight(40, 0), 2.5)
  check('rv.barHeightFull', recorderLevelWaveBarHeight(40, 1), 40)
  check('rv.barHeightHalf', recorderLevelWaveBarHeight(40, 0.5), 30)
  check('rv.barHeightClamped', recorderLevelWaveBarHeight(40, 4), 40)
  check('rv.barOpacityFirst', recorderLevelWaveBarOpacity(0, 44), 0.35)
  check('rv.barOpacityLast', recorderLevelWaveBarOpacity(43, 44), 1)
  check('rv.barOpacityMiddle', recorderLevelWaveBarOpacity(10, 44), 0.35 + (0.65 * 10) / 43)
  check('rv.barOpacitySingle', recorderLevelWaveBarOpacity(0, 1), 1)
  check('rv.barColorSilent', recorderLevelWaveBarColor(0.03, 'light').g,
    RECORDER_FAINT('light').g)
  check('rv.barColorActive', recorderLevelWaveBarColor(0.031, 'light').g, RECORDER_MINT.g)
  const rvSamples = recorderLevelWaveInitials()
  function recorderLevelWaveInitials() { return recorderLevelWaveInitialSamples() }
  check('rv.initialCount', rvSamples.length, 44)
  check('rv.initialZero', rvSamples.every((v) => v === 0), true)
  const rvPushed = recorderLevelWavePush(rvSamples, 0.5)
  check('rv.pushLength', rvPushed.length, 44)
  check('rv.pushLast', rvPushed[43], 0.5)
  check('rv.pushDropsFirst', rvPushed[0], 0)
  const rvPushedNegative = recorderLevelWavePush(rvSamples, -3)
  check('rv.pushClampLow', rvPushedNegative[43], 0)
  const rvPushedHigh = recorderLevelWavePush(rvSamples, 9)
  check('rv.pushClampHigh', rvPushedHigh[43], 1)
  check('rv.animates', recorderLevelWaveAnimates(false), true)
  check('rv.noAnimates', recorderLevelWaveAnimates(true), false)
  check('rv.tickAnimation', RECORDER_LEVEL_WAVE_TICK_ANIMATION_DURATION, 0.05)

  // ================= RecorderConfigurationViews：保存页 =================
  check('rv.saveWidth', RECORDER_SAVE_POPOVER_WIDTH, 300)
  check('rv.saveSpacing', RECORDER_SAVE_POPOVER_SPACING, 4)
  check('rv.textfieldHeight', RECORDER_SAVE_TEXTFIELD_HEIGHT, 34)
  check('rv.textfieldPadding', RECORDER_SAVE_TEXTFIELD_PADDING, 12)
  check('rv.textfieldOuterH', RECORDER_SAVE_TEXTFIELD_OUTER_HORIZONTAL, 6)
  check('rv.textfieldOuterV', RECORDER_SAVE_TEXTFIELD_OUTER_VERTICAL, 4)
  check('rv.textfieldPlaceholder', RECORDER_SAVE_TEXTFIELD_PLACEHOLDER, '自动命名')
  check('rv.codecHeight', RECORDER_CODEC_SEGMENT_HEIGHT, 30)
  check('rv.codecRadiusIsHalf', RECORDER_CODEC_SEGMENT_RADIUS * 2, RECORDER_CODEC_SEGMENT_HEIGHT)
  check('rv.codecPadding', RECORDER_CODEC_SEGMENT_OUTER_PADDING, 2)
  check('rv.codecFont', RECORDER_CODEC_SEGMENT_FONT_SIZE, 12)
  check('rv.codecProResLabel', recorderCodecSegmentLabel('proRes422'), 'ProRes')
  check('rv.codecRawLabel', recorderCodecSegmentLabel('h264'), 'h264')
  check('rv.codecAxValue', RECORDER_CODEC_SELECTED_AX_VALUE, '已选择')
  check('rv.qualityHeight', RECORDER_QUALITY_ROW_HEIGHT, 36)
  check('rv.qualityPadding', RECORDER_QUALITY_ROW_PADDING, 8)
  check('rv.qualityIconSlot', RECORDER_QUALITY_ROW_ICON_SLOT, 18)
  check('rv.qualitySpacing', RECORDER_QUALITY_ROW_SPACING, 10)
  check('rv.qualityFont', RECORDER_QUALITY_ROW_FONT_SIZE, 13)
  check('rv.qualityIndent', RECORDER_QUALITY_GROUP_INDENT, 20)
  check('rv.qualityLabel', RECORDER_QUALITY_LABEL, '画质')
  check('rv.ruleHeight', RECORDER_SAVE_RULE_HEIGHT, 1)
  check('rv.rulePaddingH', RECORDER_SAVE_RULE_PADDING_HORIZONTAL, 8)
  check('rv.rulePaddingV', RECORDER_SAVE_RULE_PADDING_VERTICAL, 6)
  check('rv.warningFont', RECORDER_SAVE_WARNING_FONT_SIZE, 11)
  check('rv.warningPaddingH', RECORDER_SAVE_WARNING_PADDING_HORIZONTAL, 8)
  check('rv.warningPaddingTop', RECORDER_SAVE_WARNING_PADDING_TOP, 4)
  check('rv.saveActionSpecCount', RECORDER_SAVE_ACTION_SPECS.length, 7)
  check('rv.saveActionSeparators',
    RECORDER_SAVE_ACTION_SPECS.filter((s) => s.separatorBefore).map((s) => s.id).join(','),
    'open-project,quit')

  const rvMinimalState = {
    source: 'screen',
    recordsMicrophone: false,
    recordsCamera: false,
    recordsSystemAudio: false,
    microphoneDeviceID: null,
    cameraDeviceID: null,
    cameraCaptureResolution: null,
    systemAudioScope: 'all',
    selectedApplicationBundleIdentifier: null,
    selectedApplicationName: null,
    destinationName: 'Movies',
    recordingTitleDraft: '',
    captureCodec: 'h264',
    captureResolutionLimit: '原始',
    hidesDesktopFiles: false,
    hidesDock: false,
    recentProjectCount: 0,
    recoverableProjectCount: 0,
    hasScreenRecordingPermission: true,
    memoVisible: false,
    frameRateWarningText: null,
  }
  const rvRowsMinimal = recorderSaveActionRows(rvMinimalState)
  check('rv.rowsMinimalCount', rvRowsMinimal.length, 4)
  check('rv.rowsMinimalIds', rvRowsMinimal.map((r) => r.id).join(','),
    'destination,open-project,memo,quit')
  check('rv.rowsDestinationTitle', rvRowsMinimal[0].title, 'Movies')
  check('rv.rowsDestinationChevron', rvRowsMinimal[0].showsChevron, true)
  const rvRowsFull = recorderSaveActionRows({
    ...rvMinimalState,
    recentProjectCount: 2,
    recoverableProjectCount: 1,
    hasScreenRecordingPermission: false,
    memoVisible: true,
  })
  check('rv.rowsFullCount', rvRowsFull.length, 7)
  check('rv.rowsFullIds', rvRowsFull.map((r) => r.id).join(','),
    'destination,open-project,most-recent,recover,screen-permission,memo,quit')
  check('rv.rowsMemoClose', rvRowsFull.find((r) => r.id === 'memo').title, '收起备忘录')
  check('rv.rowsRecoverTitle', rvRowsFull.find((r) => r.id === 'recover').title, '恢复中断录制')
  check('rv.rowsPermissionTitle',
    rvRowsFull.find((r) => r.id === 'screen-permission').title, '打开录屏权限设置')
  check('rv.rowsQuitTitle', rvRowsFull.find((r) => r.id === 'quit').title, '退出DogSC')
  check('rv.rowsRecoverHiddenWhenNone',
    recorderSaveActionRows({ ...rvMinimalState, recentProjectCount: 0 })
      .some((r) => r.id === 'recover'), false)
  check('rv.rowsPermissionHiddenWhenGranted',
    rvRowsMinimal.some((r) => r.id === 'screen-permission'), false)
  check('rv.rowsAlwaysOpenProject',
    rvRowsMinimal.some((r) => r.id === 'open-project'), true)
  check('rv.codecShownOnScreen', recorderShowsCodecSegments(rvMinimalState), true)
  check('rv.codecHiddenOnDevice',
    recorderShowsCodecSegments({ ...rvMinimalState, source: 'device' }), false)
  check('rv.desktopTogglesShown', recorderShowsDesktopToggles(rvMinimalState), true)
  check('rv.desktopTogglesHidden',
    recorderShowsDesktopToggles({ ...rvMinimalState, source: 'device' }), false)
  check('rv.hideDesktopRow', RECORDER_HIDE_DESKTOP_FILES_ROW.title, '隐藏桌面文件')
  check('rv.hideDockRow', RECORDER_HIDE_DOCK_ROW.title, '隐藏 Dock')
  check('rv.warningHiddenWhenNull', recorderShowsFrameRateWarning(rvMinimalState), false)
  check('rv.warningShownWhenText',
    recorderShowsFrameRateWarning({ ...rvMinimalState, frameRateWarningText: '帧率过低' }), true)
  check('rv.warningHiddenWhenEmpty',
    recorderShowsFrameRateWarning({ ...rvMinimalState, frameRateWarningText: '' }), false)

  // ================= RecorderConfigurationViews：系统声音 / 图层 =================
  check('rv.audioAllTitle', RECORDER_SYSTEM_AUDIO_ALL_TITLE, '全部系统声音')
  check('rv.audioAppTitle', RECORDER_SYSTEM_AUDIO_APP_TITLE, '所选窗口 App')
  check('rv.appRowEnabled', recorderSelectedAppRowEnabled(rvSnapshot), true)
  check('rv.appRowDisabled',
    recorderSelectedAppRowEnabled({ ...rvSnapshot, selectedApplicationBundleIdentifier: null }),
    false)
  check('rv.appSubtitle', recorderSelectedAppSubtitle(rvSnapshot), 'DogSC')
  check('rv.appSubtitleNull',
    recorderSelectedAppSubtitle({ ...rvSnapshot, selectedApplicationBundleIdentifier: null }), null)
  check('rv.previewGravity', RECORDER_CAMERA_PREVIEW_VIDEO_GRAVITY, 'resizeAspectFill')
  check('rv.previewBackgroundAlpha', RECORDER_CAMERA_PREVIEW_BACKGROUND_ALPHA, 0.06)
  check('rv.previewDefaultMirrored', RECORDER_CAMERA_PREVIEW_DEFAULT_MIRRORED, true)
  check('rv.previewTransformMirrored', recorderCameraPreviewTransform(true)[0], -1)
  check('rv.previewTransformPlain', recorderCameraPreviewTransform(false)[0], 1)
  check('rv.previewTransformNoSkew', recorderCameraPreviewTransform(true)[1], 0)
  check('rv.previewDisablesActions', RECORDER_CAMERA_PREVIEW_DISABLES_LAYOUT_ACTIONS, true)
  const rvLayerFrame = recorderCameraPreviewLayerFrame({ width: 268, height: 152 })
  check('rv.layerFrameWidth', rvLayerFrame.width, 268)
  const rvLayerPosition = recorderCameraPreviewLayerPosition({ width: 268, height: 152 })
  check('rv.layerPositionX', rvLayerPosition.x, 134)
  check('rv.layerPositionY', rvLayerPosition.y, 76)
  check('rv.releaseOrder', RECORDER_CAMERA_PREVIEW_RELEASE_ORDER.join(','),
    'detach-sink,flush-and-remove-image')
  check('rv.redrawsOnAppearance', RECORDER_CAMERA_PREVIEW_REDRAWS_ON_APPEARANCE_CHANGE, true)
  check('rv.previewBackgroundCSS', recorderCameraPreviewBackground('light'),
    'rgba(0, 0, 0, 0.06)')
  const rvPreviewActive = recorderPreviewButtonStyle(true, 'light')
  check('rv.previewActiveForeground', rvPreviewActive.foreground, 'rgba(255, 255, 255, 1)')
  check('rv.previewActiveSize', rvPreviewActive.size, 28)
  check('rv.previewActiveRadius', rvPreviewActive.radius, 14)
  const rvPreviewIdle = recorderPreviewButtonStyle(false, 'light')
  check('rv.previewIdleBackground', rvPreviewIdle.background, 'rgba(252, 252, 252, 0.94)')
  check('rv.previewActionCount', RECORDER_CAMERA_PREVIEW_ACTIONS.length, 2)
  check('rv.previewMirrorTitle', RECORDER_CAMERA_PREVIEW_ACTIONS[0].title, '镜像画面')
  check('rv.effectsOrder', RECORDER_CAMERA_EFFECTS_ORDER.join(','),
    'dismiss-popover,show-system-video-effects')
  const rvColors = recorderConfigurationColors('light')
  check('rv.colorsMuted', rvColors.muted, 'rgba(92, 92, 92, 1)')
  check('rv.colorsWell', rvColors.well, 'rgba(0, 0, 0, 0.08)')
  check('rv.colorsMint', rvColors.mint, 'rgba(77, 217, 140, 1)')
  const rvColorsDark = recorderConfigurationColors('dark')
  check('rv.colorsWellDark', rvColorsDark.well, 'rgba(255, 255, 255, 0.08)')

  // ================= EditorInspectorMotion：页面时钟 =================
  check('im.outgoing', EDITOR_PAGE_OUTGOING, 0.14)
  check('im.incomingDelay', EDITOR_PAGE_INCOMING_DELAY, 0.12)
  check('im.incomingDelayShorter', EDITOR_PAGE_INCOMING_DELAY < EDITOR_PAGE_OUTGOING, true)
  check('im.revealSpringResponse', CONSOLE_REVEAL_SPRING.response, 0.62)
  check('im.revealSpringDamping', CONSOLE_REVEAL_SPRING.dampingFraction, 0.82)
  check('im.revealOffset', CONSOLE_REVEAL_OFFSET_Y, 40)
  check('im.revealScale', CONSOLE_REVEAL_SCALE, 0.96)
  check('im.revealAnchor', CONSOLE_REVEAL_ANCHOR, 'top')
  check('im.revealCap', CONSOLE_REVEAL_DISTANCE_CAP, 900)
  check('im.revealExtra', CONSOLE_REVEAL_MAX_EXTRA_DELAY, 0.3)
  check('im.delayTop', consoleRevealDelay(0), 0.14)
  check('im.delayMiddle', consoleRevealDelay(450), 0.29)
  check('im.delayBottom', consoleRevealDelay(900), 0.44)
  check('im.delayNegative', consoleRevealDelay(-100), 0.14)
  check('im.delayBeyondCap', consoleRevealDelay(5000), 0.44)
  check('im.delayMonotonic', consoleRevealDelay(300) < consoleRevealDelay(600), true)
  check('im.hiddenAllTrue', consoleRevealHidden(true, false, false), true)
  check('im.hiddenAlreadyShown', consoleRevealHidden(true, true, false), false)
  check('im.hiddenNoReveal', consoleRevealHidden(false, false, false), false)
  check('im.hiddenReduced', consoleRevealHidden(true, false, true), false)
  const imRevealHidden = consoleRevealStyle(true)
  check('im.revealHiddenOpacity', imRevealHidden.opacity, 0)
  check('im.revealHiddenOffset', imRevealHidden.offsetY, 40)
  check('im.revealHiddenScale', imRevealHidden.scale, 0.96)
  const imRevealShown = consoleRevealStyle(false)
  check('im.revealShownOpacity', imRevealShown.opacity, 1)
  check('im.revealShownScale', imRevealShown.scale, 1)
  check('im.revealAnimationDelay', consoleRevealAnimation(0, false).delay, 0.14)
  check('im.revealAnimationKind', consoleRevealAnimation(0, false).kind, 'spring')
  check('im.revealAnimationReduced', consoleRevealAnimation(0, true), null)

  // ================= EditorInspectorMotion：离开 / 子页 =================
  check('im.dropOffset', CONSOLE_DROP_OFFSET_Y, 26)
  check('im.dropScale', CONSOLE_DROP_SCALE, 0.985)
  check('im.dropCurve', CONSOLE_DROP_TIMING_CURVE.join(','), '0.5,0,0.9,0.5')
  const imDrop = consoleDropStyle(true)
  check('im.dropOpacity', imDrop.opacity, 0)
  check('im.dropOffsetValue', imDrop.offsetY, 26)
  const imDropIdentity = consoleDropStyle(false)
  check('im.dropIdentityOpacity', imDropIdentity.opacity, 1)
  check('im.pageTransitionReduced', consolePageTransition(true).removal, 'opacity')
  check('im.pageTransitionRemoval', consolePageTransition(false).removal, 'drop')
  check('im.pageTransitionInsertion', consolePageTransition(false).insertion, 'identity')
  check('im.pageTransitionDuration', consolePageTransition(false).removalDuration, 0.14)
  check('im.subpageLeading', editorSubpageIncomingOffset('leading').width, -26)
  check('im.subpageTrailing', editorSubpageIncomingOffset('trailing').width, 26)
  check('im.subpageTop', editorSubpageIncomingOffset('top').height, -14)
  check('im.subpageBottom', editorSubpageIncomingOffset('bottom').height, 14)
  check('im.subpageRatio', EDITOR_SUBPAGE_OUTGOING_RATIO, 18 / 26)
  check('im.subpageOutgoingLeading', editorSubpageOutgoingOffset('leading').width, 18)
  check('im.subpageOutgoingTrailing', editorSubpageOutgoingOffset('trailing').width, -18)
  check('im.subpageOutgoingTop', editorSubpageOutgoingOffset('top').height, 9.692307692307692)
  check('im.subpageOutgoingShorter', Math.abs(editorSubpageOutgoingOffset('leading').width)
    < Math.abs(editorSubpageIncomingOffset('leading').width), true)
  check('im.subpageSpringResponse', EDITOR_SUBPAGE_SPRING.response, 0.4)
  check('im.subpageSpringDamping', EDITOR_SUBPAGE_SPRING.dampingFraction, 0.84)
  check('im.subpageOpacity', EDITOR_SUBPAGE_OPACITY, 0)
  check('im.subpageScale', EDITOR_SUBPAGE_SCALE, 0.985)
  const imSubpage = editorSubpageTransition('trailing', false)
  check('im.subpageInsertOffset', imSubpage.insertionOffset.width, 26)
  check('im.subpageRemovalOffset', imSubpage.removalOffset.width, -18)
  check('im.subpageInsertDelay', imSubpage.insertionAnimation.delay, 0.12)
  check('im.subpageRemovalDuration', imSubpage.removalAnimation.duration, 0.14)
  const imSubpageReduced = editorSubpageTransition('trailing', true)
  check('im.subpageReducedOffset', imSubpageReduced.insertionOffset.width, 0)
  check('im.subpageReducedScale', imSubpageReduced.inactiveScale, 1)
  check('im.subpageReducedNoAnim', imSubpageReduced.insertionAnimation, null)

  // ================= EditorInspectorMotion：整页到达 =================
  check('im.arrivalOffset', CONSOLE_PAGE_ARRIVAL_OFFSET_Y, 14)
  check('im.arrivalSmallerThanModule', CONSOLE_PAGE_ARRIVAL_OFFSET_Y < CONSOLE_REVEAL_OFFSET_Y, true)
  check('im.arrivalSpring', CONSOLE_PAGE_ARRIVAL_SPRING.response, 0.42)
  check('im.arrivalDamping', CONSOLE_PAGE_ARRIVAL_SPRING.dampingFraction, 0.86)
  check('im.arrivalHidden', consolePageArrivalHidden(false, false), true)
  check('im.arrivalHiddenReduced', consolePageArrivalHidden(false, true), false)
  check('im.arrivalShown', consolePageArrivalHidden(true, false), false)
  check('im.arrivalStyleHidden', consolePageArrivalStyle(true).offsetY, 14)
  check('im.arrivalStyleShown', consolePageArrivalStyle(false).opacity, 1)

  // ================= EditorInspectorMotion：滚动标题 =================
  check('im.titleSize', EDITOR_ROLLING_TITLE_SIZE, 38)
  check('im.titleHeightRatio', EDITOR_ROLLING_TITLE_HEIGHT_RATIO, 1.22)
  check('im.titleTracking', EDITOR_ROLLING_TITLE_TRACKING_RATIO, -0.03)
  check('im.titleHeight', editorRollingTitleHeight(), 46.36)
  check('im.titleHeightCustom', editorRollingTitleHeight(20), 24.4)
  check('im.travelRatio', EDITOR_ROLLING_GLYPH_TRAVEL_RATIO, 1.1)
  check('im.travel', editorRollingGlyphTravel(38), 41.8)
  const imPhaseStart = editorRollingGlyphPhases(38, 0)
  check('im.phaseStartPrevOffset', imPhaseStart.previous.offsetY, 0)
  check('im.phaseStartPrevOpacity', imPhaseStart.previous.opacity, 1)
  check('im.phaseStartPrevBlur', imPhaseStart.previous.blur, 0)
  check('im.phaseStartCurOffset', imPhaseStart.current.offsetY, 41.8)
  check('im.phaseStartCurOpacity', imPhaseStart.current.opacity, 0)
  check('im.phaseStartCurBlur', imPhaseStart.current.blur, 8)
  const imPhaseEnd = editorRollingGlyphPhases(38, 1)
  check('im.phaseEndPrevOffset', imPhaseEnd.previous.offsetY, -41.8)
  check('im.phaseEndPrevOpacity', imPhaseEnd.previous.opacity, 0)
  check('im.phaseEndPrevBlur', imPhaseEnd.previous.blur, 6)
  check('im.phaseEndCurOffset', imPhaseEnd.current.offsetY, 0)
  check('im.phaseEndCurOpacity', imPhaseEnd.current.opacity, 1)
  check('im.phaseEndCurBlur', imPhaseEnd.current.blur, 0)
  const imPhaseMid = editorRollingGlyphPhases(38, 0.5)
  check('im.phaseMidPrevOpacity', imPhaseMid.previous.opacity, 0)
  check('im.phaseMidCurOpacity', imPhaseMid.current.opacity, 1)
  check('im.phaseMidCurBlur', imPhaseMid.current.blur, 4)
  const imPhaseEarly = editorRollingGlyphPhases(38, 0.2)
  check('im.phaseEarlyPrevOpacity', imPhaseEarly.previous.opacity, 0.4)
  check('im.phaseEarlyCurOpacity', imPhaseEarly.current.opacity, 0.48)
  check('im.rollingSpring', EDITOR_ROLLING_SPRING.response, 0.66)
  check('im.rollingDamping', EDITOR_ROLLING_SPRING.dampingFraction, 0.74)
  check('im.glyphDelayBase', EDITOR_ROLLING_GLYPH_DELAY_BASE, 0.04)
  check('im.glyphDelayStep', EDITOR_ROLLING_GLYPH_DELAY_STEP, 0.07)
  check('im.glyphDelay0', editorRollingGlyphDelay(0), 0.04)
  check('im.glyphDelay3', editorRollingGlyphDelay(3), 0.25)
  const imGlyphSame = editorRollingGlyphChange('A', 'A', 4, false)
  check('im.glyphSameRevision', imGlyphSame.revision, 4)
  check('im.glyphSameProgress', imGlyphSame.progress, 1)
  check('im.glyphSameNoAnimation', imGlyphSame.animation, null)
  const imGlyphReduced = editorRollingGlyphChange('A', 'B', 4, true)
  check('im.glyphReducedRevision', imGlyphReduced.revision, 5)
  check('im.glyphReducedNoPrevious', imGlyphReduced.previous, null)
  check('im.glyphReducedProgress', imGlyphReduced.progress, 1)
  const imGlyph = editorRollingGlyphChange('A', 'B', 4, false, 2)
  check('im.glyphPrevious', imGlyph.previous, 'A')
  check('im.glyphCurrent', imGlyph.current, 'B')
  check('im.glyphProgress', imGlyph.progress, 0)
  check('im.glyphRevision', imGlyph.revision, 5)
  check('im.glyphDelay', imGlyph.animation.delay, 0.18)

  // ================= EditorInspectorMotion：HUD =================
  check('im.hudHold', EDITOR_CONSOLE_HUD_HOLD_SECONDS, 1.6)
  check('im.hudRelease', EDITOR_CONSOLE_HUD_RELEASE_SECONDS, 0.9)
  check('im.hudReleaseShorter', EDITOR_CONSOLE_HUD_RELEASE_SECONDS < EDITOR_CONSOLE_HUD_HOLD_SECONDS, true)
  check('im.hudIdleInactive', EDITOR_CONSOLE_HUD_IDLE.isActive, false)
  check('im.hudIdleLabel', EDITOR_CONSOLE_HUD_IDLE.label, '')
  const imHudShow = editorConsoleHUDShow('大小', '42')
  check('im.hudShowLabel', imHudShow.state.label, '大小')
  check('im.hudShowValue', imHudShow.state.value, '42')
  check('im.hudShowActive', imHudShow.state.isActive, true)
  check('im.hudShowHideAfter', imHudShow.hideAfter, 1.6)
  check('im.hudReleaseHideAfter', editorConsoleHUDRelease().hideAfter, 0.9)
  const imHudHidden = editorConsoleHUDHide(imHudShow.state)
  check('im.hudHiddenInactive', imHudHidden.isActive, false)
  check('im.hudHiddenKeepsValue', imHudHidden.value, '42')
  check('im.hudInsetActive', EDITOR_CONSOLE_HUD_INSET_ACTIVE, 20)
  check('im.hudInsetIdle', EDITOR_CONSOLE_HUD_INSET_IDLE, 8)
  check('im.hudInsetActiveValue', editorConsoleHUDInset(true), 20)
  check('im.hudInsetIdleValue', editorConsoleHUDInset(false), 8)
  check('im.hudBracketSize', EDITOR_CONSOLE_HUD_BRACKET_SIZE, 18)
  check('im.hudBracketLine', EDITOR_CONSOLE_HUD_BRACKET_LINE_WIDTH, 2.2)
  check('im.hudBracketRadius', EDITOR_CONSOLE_HUD_BRACKET_RADIUS, 5)
  check('im.hudBracketShadow', EDITOR_CONSOLE_HUD_BRACKET_SHADOW_ALPHA, 0.45)
  check('im.hudBracketShadowRadius', EDITOR_CONSOLE_HUD_BRACKET_SHADOW_RADIUS, 2)
  const imCorners = [
    editorConsoleHUDCornerPosition(0, { width: 400, height: 300 }, true),
    editorConsoleHUDCornerPosition(1, { width: 400, height: 300 }, true),
    editorConsoleHUDCornerPosition(2, { width: 400, height: 300 }, true),
    editorConsoleHUDCornerPosition(3, { width: 400, height: 300 }, true),
  ]
  check('im.corner0', `${imCorners[0].x},${imCorners[0].y}`, '29,29')
  check('im.corner1', `${imCorners[1].x},${imCorners[1].y}`, '371,29')
  check('im.corner2', `${imCorners[2].x},${imCorners[2].y}`, '29,271')
  check('im.corner3', `${imCorners[3].x},${imCorners[3].y}`, '371,271')
  const imCornerIdle = editorConsoleHUDCornerPosition(0, { width: 400, height: 300 }, false)
  check('im.cornerIdleInset', imCornerIdle.x, 17)
  check('im.hudCapsuleHeight', EDITOR_CONSOLE_HUD_CAPSULE_HEIGHT, 28)
  check('im.hudCapsulePadding', EDITOR_CONSOLE_HUD_CAPSULE_PADDING, 12)
  check('im.hudLabelSpacing', EDITOR_CONSOLE_HUD_LABEL_SPACING, 7)
  check('im.hudBackground', EDITOR_CONSOLE_HUD_BACKGROUND_ALPHA, 0.58)
  check('im.hudLabelOpacity', EDITOR_CONSOLE_HUD_LABEL_OPACITY, 0.78)
  check('im.hudFontSize', EDITOR_CONSOLE_HUD_FONT_SIZE, 12)
  const imCapsuleOffset = editorConsoleHUDCapsuleOffset(true)
  check('im.capsuleLeading', imCapsuleOffset.leading, 24)
  check('im.capsuleBottom', imCapsuleOffset.bottom, 22)
  check('im.capsuleIdleLeading', editorConsoleHUDCapsuleOffset(false).leading, 12)
  check('im.hudHiddenOffset', EDITOR_CONSOLE_HUD_HIDDEN_OFFSET_Y, 6)
  check('im.hudStyleActive', editorConsoleHUDStyle(true).opacity, 1)
  check('im.hudStyleIdleOffset', editorConsoleHUDStyle(false).offsetY, 6)
  check('im.hudSpring', EDITOR_CONSOLE_HUD_SPRING.response, 0.42)
  check('im.hudDamping', EDITOR_CONSOLE_HUD_SPRING.dampingFraction, 0.8)
  check('im.hudAnimationKind', editorConsoleHUDAnimation(false).kind, 'spring')
  check('im.hudAnimationReduced', editorConsoleHUDAnimation(true), null)
  const imBracket0 = editorConsoleHUDBracketPath(0, 18)
  check('im.bracketCommandCount', imBracket0.length, 4)
  check('im.bracketStart', `${imBracket0[0].points[0][0]},${imBracket0[0].points[0][1]}`, '0,18')
  check('im.bracketQuad', imBracket0[2].op, 'Q')
  const imBracket1 = editorConsoleHUDBracketPath(1, 18)
  check('im.bracket1Start', `${imBracket1[0].points[0][0]},${imBracket1[0].points[0][1]}`, '0,0')
  check('im.bracket1Line', imBracket1[1].points[0][0], 13)
  const imBracket3 = editorConsoleHUDBracketPath(3, 18)
  check('im.bracket3Last', `${imBracket3[3].points[0][0]},${imBracket3[3].points[0][1]}`, '18,0')

  // ================= EditorMenuBridge：标识符 / 动作 =================
  check('mb.fileId', EDITOR_MENU_FILE_IDENTIFIER, 'cn.laogou.dogsc.file-menu')
  check('mb.editId', EDITOR_MENU_EDIT_IDENTIFIER, 'cn.laogou.dogsc.edit-menu')
  check('mb.separatorId', EDITOR_MENU_PROJECT_MEDIA_SEPARATOR_IDENTIFIER,
    'cn.laogou.dogsc.file-menu.project-media-separator')
  check('mb.exportMediaId', EDITOR_MENU_EXPORT_PROJECT_MEDIA_IDENTIFIER,
    'cn.laogou.dogsc.file-menu.export-project-media')
  check('mb.replaceCameraId', EDITOR_MENU_REPLACE_CAMERA_MEDIA_IDENTIFIER,
    'cn.laogou.dogsc.file-menu.replace-camera-media')
  check('mb.projectMediaCount', EDITOR_MENU_PROJECT_MEDIA_IDENTIFIERS.length, 3)
  check('mb.openProjectAction', EDITOR_MENU_ACTION_OPEN_PROJECT, 'openProjectFromMenu:')
  check('mb.exportAction', EDITOR_MENU_ACTION_EXPORT, 'exportFromMenu:')
  check('mb.undoAction', EDITOR_MENU_ACTION_UNDO, 'undoFromMenu:')
  check('mb.nativeUndoSelector', EDITOR_MENU_SELECTOR_UNDO_NATIVE, 'undo:')
  check('mb.nativeRedoSelector', EDITOR_MENU_SELECTOR_REDO_NATIVE, 'redo:')
  check('mb.showHelpAction', EDITOR_MENU_ACTION_SHOW_HELP, 'showHelp:')
  check('mb.fullScreenAction', EDITOR_MENU_ACTION_TOGGLE_FULL_SCREEN, 'toggleFullScreen:')
  check('mb.fileItemCount', EDITOR_MENU_FILE_ITEMS.length, 2)
  check('mb.fileOpenShortcut', EDITOR_MENU_FILE_ITEMS[0].keyEquivalent, 'o')
  check('mb.fileExportShortcut', EDITOR_MENU_FILE_ITEMS[1].keyEquivalent, 'e')
  check('mb.undoKey', EDITOR_MENU_UNDO_ITEM.keyEquivalent, 'z')
  check('mb.undoModifiers', EDITOR_MENU_UNDO_ITEM.modifiers.join(','), 'command')
  check('mb.redoModifiers', EDITOR_MENU_REDO_ITEM.modifiers.join(','), 'command,shift')
  check('mb.redoSameKey', EDITOR_MENU_REDO_ITEM.keyEquivalent, EDITOR_MENU_UNDO_ITEM.keyEquivalent)
  check('mb.fileInsertIndex', EDITOR_MENU_FILE_INSERTION_INDEX, 1)
  check('mb.editInsertIndex', editorMenuEditInsertionIndex(5), 2)
  check('mb.editInsertClamped', editorMenuEditInsertionIndex(1), 1)
  check('mb.editInsertZero', editorMenuEditInsertionIndex(0), 0)
  const mbItem = editorMenuItem({ title: 'X', action: 'x:', keyEquivalent: 'x' })
  check('mb.itemDefaultModifiers', mbItem.modifiers.join(','), 'command')
  check('mb.itemDefaultHidden', mbItem.hidden, false)
  check('mb.itemDefaultSubmenu', mbItem.submenu.length, 0)
  check('mb.itemNoIdentifier', mbItem.identifier, null)

  // ================= EditorMenuBridge：安装计划 =================
  const mbEmptyMenu = []
  const mbInstall = editorMenuInstallPlan(mbEmptyMenu, '文件')
  check('mb.installStepCount', mbInstall.length, 3)
  check('mb.installFirstOp', mbInstall[0].op, 'insert-root')
  check('mb.installIndex', mbInstall[0].index, 1)
  check('mb.installTitle', mbInstall[0].title, '文件')
  check('mb.installItemAction', mbInstall[1].action, EDITOR_MENU_ACTION_OPEN_PROJECT)
  check('mb.installItemParent', mbInstall[1].parent, EDITOR_MENU_FILE_IDENTIFIER)
  const mbFileTree = [
    editorMenuItem({ title: 'DogSC', identifier: 'app' }),
    editorMenuItem({
      title: '文件',
      identifier: EDITOR_MENU_FILE_IDENTIFIER,
      submenu: [editorMenuItem({ title: '打开项目…', action: EDITOR_MENU_ACTION_OPEN_PROJECT })],
    }),
  ]
  const mbReinstall = editorMenuInstallPlan(mbFileTree, 'File')
  check('mb.reinstallStepCount', mbReinstall.length, 1)
  check('mb.reinstallOp', mbReinstall[0].op, 'retitle-root')
  check('mb.reinstallTitle', mbReinstall[0].title, 'File')
  check('mb.findRootIndex', editorMenuFindRoot(mbFileTree, EDITOR_MENU_FILE_IDENTIFIER).index, 1)
  check('mb.findRootMiss', editorMenuFindRoot(mbFileTree, 'nope'), null)
  check('mb.findByAction',
    editorMenuFindByAction(mbFileTree, EDITOR_MENU_ACTION_OPEN_PROJECT).title, '打开项目…')
  check('mb.findByActionMiss', editorMenuFindByAction(mbFileTree, 'nope:'), null)

  const mbEditInstall = editorMenuEditInstallPlan([], '编辑')
  check('mb.editInstallCount', mbEditInstall.length, 3)
  check('mb.editInstallRootOp', mbEditInstall[0].op, 'insert-root')
  check('mb.editInstallIndex', mbEditInstall[0].index, 0)
  check('mb.editInstallUndo', mbEditInstall[1].action, EDITOR_MENU_ACTION_UNDO)
  check('mb.editInstallRedo', mbEditInstall[2].action, EDITOR_MENU_ACTION_REDO)
  check('mb.editInstallRedoModifiers', mbEditInstall[2].modifiers.join(','), 'command,shift')

  const mbNativeEditTree = [
    editorMenuItem({ title: 'DogSC', identifier: 'app' }),
    editorMenuItem({
      title: 'Edit',
      identifier: null,
      submenu: [editorMenuItem({ title: 'Undo', action: EVENT_UNDO_SELECTOR() })],
    }),
  ]
  function EVENT_UNDO_SELECTOR() { return EDITOR_MENU_SELECTOR_UNDO_NATIVE }
  const mbExistingEdit = editorMenuFindExistingEditRoot(mbNativeEditTree)
  check('mb.existingEditBySelector', mbExistingEdit.index, 1)
  check('mb.existingEditByIdentifier',
    editorMenuFindExistingEditRoot([
      editorMenuItem({ title: '编辑', identifier: EDITOR_MENU_EDIT_IDENTIFIER }),
    ]).index, 0)
  check('mb.existingEditNone',
    editorMenuFindExistingEditRoot([editorMenuItem({ title: 'DogSC', identifier: 'app' })]), null)
  check('mb.existingEditCustomAction',
    editorMenuFindExistingEditRoot([
      editorMenuItem({
        title: '编辑',
        submenu: [editorMenuItem({ title: '撤销', action: EDITOR_MENU_ACTION_UNDO })],
      }),
    ]).index, 0)

  // ================= EditorMenuBridge：可见性 / 帮助 =================
  const mbVisTree = [
    editorMenuItem({ title: 'DogSC', identifier: 'app' }),
    editorMenuItem({
      title: '文件',
      identifier: EDITOR_MENU_FILE_IDENTIFIER,
      submenu: [
        editorMenuItem({ title: '打开项目…', action: EDITOR_MENU_ACTION_OPEN_PROJECT }),
        editorMenuItem({ title: '导出成片…', action: EDITOR_MENU_ACTION_EXPORT }),
        editorMenuItem({ title: '', identifier: EDITOR_MENU_PROJECT_MEDIA_SEPARATOR_IDENTIFIER }),
      ],
    }),
    editorMenuItem({ title: '编辑', identifier: EDITOR_MENU_EDIT_IDENTIFIER }),
    editorMenuItem({
      title: '显示',
      identifier: 'view',
      submenu: [editorMenuItem({ title: '进入全屏', action: EDITOR_MENU_ACTION_TOGGLE_FULL_SCREEN })],
    }),
    editorMenuItem({ title: '窗口', identifier: 'win' }),
  ]
  const mbIsWin = (node) => node.identifier === 'win'
  const mbViewByAction = editorMenuIsViewRoot(mbVisTree[3], false, ['显示', 'View'])
  check('mb.viewByFullScreenAction', mbViewByAction, true)
  check('mb.viewExcludesWindowsMenu',
    editorMenuIsViewRoot(mbVisTree[4], true, ['显示', 'View']), false)
  check('mb.viewByTitle',
    editorMenuIsViewRoot(editorMenuItem({ title: 'View' }), false, ['显示', 'View']), true)
  check('mb.viewTitleMismatch',
    editorMenuIsViewRoot(editorMenuItem({ title: 'Other' }), false, ['显示', 'View']), false)
  const mbTargets = editorMenuVisibilityTargets(mbVisTree, mbIsWin)
  check('mb.visibilityTargetCount', mbTargets.length, 5)
  check('mb.visibilityTargetsOrder', mbTargets.join('|'),
    `${EDITOR_MENU_EDIT_IDENTIFIER}|${EDITOR_MENU_FILE_IDENTIFIER}/${EDITOR_MENU_ACTION_EXPORT}|` +
    `${EDITOR_MENU_FILE_IDENTIFIER}/${EDITOR_MENU_PROJECT_MEDIA_SEPARATOR_IDENTIFIER}|view|win`)
  check('mb.visibilityNoOpenProject',
    mbTargets.some((t) => t.includes(EDITOR_MENU_ACTION_OPEN_PROJECT)), false)
  check('mb.visibilityHiddenTrue', editorMenuVisibilityPlan(mbVisTree, false, mbIsWin).hidden, true)
  check('mb.visibilityHiddenFalse', editorMenuVisibilityPlan(mbVisTree, true, mbIsWin).hidden, false)

  const mbHelpTree = [
    editorMenuItem({ title: 'DogSC', identifier: 'app' }),
    editorMenuItem({ title: '帮助', identifier: 'help' }),
  ]
  check('mb.helpByTitle', editorMenuIsGeneratedHelpRoot(mbHelpTree[1], false), true)
  check('mb.helpByRole', editorMenuIsGeneratedHelpRoot(editorMenuItem({ title: 'X' }), true), true)
  check('mb.helpByAction', editorMenuIsGeneratedHelpRoot(
    editorMenuItem({ title: 'X', submenu: [editorMenuItem({ title: 'Y', action: EDITOR_MENU_ACTION_SHOW_HELP })] }),
    false), true)
  check('mb.helpFalse', editorMenuIsGeneratedHelpRoot(editorMenuItem({ title: 'DogSC' }), false), false)
  check('mb.helpRoots', editorMenuHelpRootsToRemove(mbHelpTree, () => false).join(','), 'help')
  check('mb.helpSkipsFirst', editorMenuHelpRootsToRemove(
    [editorMenuItem({ title: '帮助', identifier: 'help0' }),
      editorMenuItem({ title: 'DogSC', identifier: 'app' })], () => false).length, 0)
  check('mb.helpClearsRole', EDITOR_MENU_CLEARS_HELP_MENU_ROLE, true)

  // ================= EditorMenuBridge：本地化 =================
  check('mb.titleCut', EDITOR_MENU_STANDARD_TITLES['cut:'], '剪切')
  check('mb.titleCopy', EDITOR_MENU_STANDARD_TITLES['copy:'], '拷贝')
  check('mb.titleArrange', EDITOR_MENU_STANDARD_TITLES['arrangeInFront:'], '前置所有窗口')
  check('mb.titleCount', Object.keys(EDITOR_MENU_STANDARD_TITLES).length, 11)
  check('mb.hideFormat', EDITOR_MENU_HIDE_FORMAT, '隐藏%@')
  check('mb.hideTitle', editorMenuHideTitle('DogSC'), '隐藏DogSC')
  check('mb.fullScreenEnter', EDITOR_MENU_FULL_SCREEN_ENTER_TITLE, '进入全屏')
  check('mb.fullScreenExit', EDITOR_MENU_FULL_SCREEN_EXIT_TITLE, '退出全屏')
  check('mb.fullScreenTitleIn', editorMenuFullScreenTitle(false), '进入全屏')
  check('mb.fullScreenTitleOut', editorMenuFullScreenTitle(true), '退出全屏')
  check('mb.servicesTitle', EDITOR_MENU_SERVICES_TITLE, '服务')
  check('mb.windowsTitle', EDITOR_MENU_WINDOWS_TITLE, '窗口')
  check('mb.viewTitle', EDITOR_MENU_VIEW_TITLE, '显示')
  const mbLocalizeCtx = { appDisplayName: 'DogSC', anyKeyWindowFullScreen: false }
  check('mb.localizedCopy', editorMenuLocalizedTitle('copy:', mbLocalizeCtx), '拷贝')
  check('mb.localizedHide', editorMenuLocalizedTitle('hide:', mbLocalizeCtx), '隐藏DogSC')
  check('mb.localizedFullScreen', editorMenuLocalizedTitle('toggleFullScreen:', mbLocalizeCtx),
    '进入全屏')
  check('mb.localizedUnknown', editorMenuLocalizedTitle('nope:', mbLocalizeCtx), null)
  const mbLocalizePlan = editorMenuLocalizePlan(
    [
      editorMenuItem({
        title: 'Edit',
        identifier: 'edit',
        submenu: [editorMenuItem({ title: 'Copy', action: 'copy:' })],
      }),
    ],
    mbLocalizeCtx,
    () => null
  )
  check('mb.localizePlanCount', mbLocalizePlan.length, 1)
  check('mb.localizePlanTitle', mbLocalizePlan[0].title, '拷贝')
  check('mb.localizePlanPath', mbLocalizePlan[0].path, 'edit/Copy')
  const mbLocalizeRoles = editorMenuLocalizePlan(
    [
      editorMenuItem({ title: 'S', identifier: 'services' }),
      editorMenuItem({ title: 'W', identifier: 'windows' }),
      editorMenuItem({ title: 'V', identifier: 'view' }),
    ],
    mbLocalizeCtx,
    (node) => (node.identifier === 'services' ? 'services'
      : node.identifier === 'windows' ? 'windows' : node.identifier === 'view' ? 'view' : null)
  )
  check('mb.localizeRolesCount', mbLocalizeRoles.length, 0)

  // ================= EditorMenuBridge：撤销路由 / 校验 =================
  const mbCtxBase = {
    hasEditableTextFocus: false,
    textCanUndo: false,
    textCanRedo: false,
    editorCanUndo: true,
    editorCanRedo: false,
    editorUndoActionName: null,
    editorRedoActionName: null,
    isEditorActive: true,
  }
  check('mb.undoToEditor', editorMenuUndoTarget(mbCtxBase), 'editor')
  check('mb.undoToText', editorMenuUndoTarget({ ...mbCtxBase, hasEditableTextFocus: true }), 'text')
  check('mb.undoNone', editorMenuUndoTarget({ ...mbCtxBase, editorCanUndo: false }), 'none')
  check('mb.redoToEditor',
    editorMenuRedoTarget({ ...mbCtxBase, editorCanRedo: true }), 'editor')
  check('mb.redoToText', editorMenuRedoTarget({ ...mbCtxBase, hasEditableTextFocus: true }), 'text')
  check('mb.redoNone', editorMenuRedoTarget(mbCtxBase), 'none')
  check('mb.undoTitleNamed', editorMenuUndoTitle('复制'), '撤销“复制”')
  check('mb.undoTitlePlain', editorMenuUndoTitle(null), '撤销')
  check('mb.undoTitleEmpty', editorMenuUndoTitle(''), '撤销')
  check('mb.redoTitleNamed', editorMenuRedoTitle('粘贴'), '重做“粘贴”')
  check('mb.redoTitlePlain', editorMenuRedoTitle(null), '重做')

  const mbValidateUndo = editorMenuValidate(EDITOR_MENU_ACTION_UNDO, mbCtxBase, '撤销')
  check('mb.validateUndoEnabled', mbValidateUndo.enabled, true)
  check('mb.validateUndoTitle', mbValidateUndo.title, '撤销')
  const mbValidateUndoNamed = editorMenuValidate(
    EDITOR_MENU_ACTION_UNDO, { ...mbCtxBase, editorUndoActionName: '移动片段' }, '撤销')
  check('mb.validateUndoNamedTitle', mbValidateUndoNamed.title, '撤销“移动片段”')
  const mbValidateUndoText = editorMenuValidate(
    EDITOR_MENU_ACTION_UNDO,
    { ...mbCtxBase, hasEditableTextFocus: true, textCanUndo: false, editorUndoActionName: 'X' }, '撤销')
  check('mb.validateUndoTextDisabled', mbValidateUndoText.enabled, false)
  // 文本域焦点下标题必须回到「撤销」，不能带编辑器的动作名
  check('mb.validateUndoTextTitle', mbValidateUndoText.title, '撤销')
  const mbValidateRedo = editorMenuValidate(EDITOR_MENU_ACTION_REDO, mbCtxBase, '重做')
  check('mb.validateRedoDisabled', mbValidateRedo.enabled, false)
  check('mb.validateRedoTitle', mbValidateRedo.title, '重做')
  check('mb.validateExportInactive',
    editorMenuValidate(EDITOR_MENU_ACTION_EXPORT, { ...mbCtxBase, isEditorActive: false }, '')
      .enabled, false)
  check('mb.validateExportActive',
    editorMenuValidate(EDITOR_MENU_ACTION_EXPORT, mbCtxBase, '').enabled, true)
  check('mb.validateExportNoTitle',
    editorMenuValidate(EDITOR_MENU_ACTION_EXPORT, mbCtxBase, '导出').title, null)
  check('mb.validateOpenProjectAlways',
    editorMenuValidate(EDITOR_MENU_ACTION_OPEN_PROJECT,
      { ...mbCtxBase, isEditorActive: false }, '').enabled, true)
  check('mb.validateUnknown', editorMenuValidate('nope:', mbCtxBase, 'X').enabled, true)

  const mbAttached = editorMenuAttach(true)
  check('mb.attachActive', mbAttached.isEditorActive, true)
  check('mb.attachUndoManager', mbAttached.hasUndoManager, true)
  const mbDetach = editorMenuDetach(7, 7)
  check('mb.detachAccepted', mbDetach.accepted, true)
  check('mb.detachInactive', mbDetach.isEditorActive, false)
  const mbDetachStale = editorMenuDetach(7, 8)
  check('mb.detachStaleRejected', mbDetachStale.accepted, false)
  // 旧编辑器的延迟卸载不得清掉新编辑器
  check('mb.detachStaleKeepsActive', mbDetachStale.isEditorActive, true)
  check('mb.requestChannels', EDITOR_MENU_REQUEST_CHANNELS.length, 3)
  check('mb.requestChannelsNames', EDITOR_MENU_REQUEST_CHANNELS.join(','),
    'exportRequest,shortcutCheatsheetRequest,quitRequest')

  // ================= AppLineIcon：网格 / 线宽 =================
  check('ic.grid', APP_LINE_ICON_GRID, 18)
  check('ic.defaultSize', APP_LINE_ICON_DEFAULT_SIZE, 18)
  check('ic.kindCount', APP_LINE_ICON_KINDS.length, 93)
  check('ic.stroke18', appLineIconStrokeWidth(18), 1.5)
  check('ic.stroke12Clamped', appLineIconStrokeWidth(12), 1.2)
  check('ic.stroke14Clamped', appLineIconStrokeWidth(14), 1.2)
  check('ic.stroke24', appLineIconStrokeWidth(24), 24 / 14)
  check('ic.stroke28', appLineIconStrokeWidth(28), 2)
  check('ic.strokeMonotonic',
    appLineIconStrokeWidth(16) <= appLineIconStrokeWidth(18), true)
  check('ic.strokeJumpAt24',
    appLineIconStrokeWidth(24) > appLineIconStrokeWidth(23), true)
  check('ic.scaleNormal', appLineIconScale(18).scaleX, 1)
  check('ic.scaleDouble', appLineIconScale(36).scaleX, 2)
  check('ic.scaleOffset', appLineIconScale(36).offsetX, 0)

  // 每个图标：至少一条指令、在网格内（留 5 的余量）、包围盒非退化
  for (const kind of APP_LINE_ICON_KINDS) {
    check(`ic.ops.${kind}`, appLineIconOps(kind).length > 0, true)
    check(`ic.cmds.${kind}`, appLineIconCommands(kind).length > 0, true)
    check(`ic.grid.${kind}`, appLineIconFitsGrid(kind, 5), true)
    const b = appLineIconBounds(kind)
    // 单线图标（例如 `minus`）高度为 0 是正常的，只要至少一个方向有长度
    check(`ic.bounds.${kind}`, b.width >= 0 && b.height >= 0 && (b.width > 0 || b.height > 0), true)
  }

  // ================= AppLineIcon：具体几何 =================
  check('ic.recordOps', appLineIconOpCount('record'), 2)
  check('ic.recordCmds', appLineIconCommands('record').length, 2)
  check('ic.recordSummary', JSON.stringify(appLineIconCommandSummary('record')), '{"E":2}')
  check('ic.recordCenterX', appLineIconCenter('record').x, 9)
  check('ic.recordCenterY', appLineIconCenter('record').y, 9)
  check('ic.recordBounds', appLineIconBounds('record').width, 14)
  check('ic.plusOps', appLineIconOpCount('plus'), 2)
  // 一条两点的 line 展开成 M + L
  check('ic.plusCmds', appLineIconCommands('plus').length, 4)
  check('ic.plusMinX', appLineIconBounds('plus').minX, 3.5)
  check('ic.plusMaxY', appLineIconBounds('plus').maxY, 14.5)
  check('ic.minusCmd', appLineIconCommands('minus').length, 2)
  check('ic.checkCmds', appLineIconCommands('check').length, 3)
  check('ic.checkSummary', JSON.stringify(appLineIconCommandSummary('check')), '{"M":1,"L":2}')
  check('ic.checkCircleCmds', appLineIconCommands('checkCircle').length, 4)
  check('ic.circleCmd', appLineIconCommands('shapeCircle').length, 1)
  check('ic.circleCmdOp', appLineIconCommands('shapeCircle')[0].op, 'E')
  check('ic.roundedCmdOp', appLineIconCommands('shapeRounded')[0].op, 'R')
  check('ic.globeEllipse', appLineIconCommands('globe').filter((c) => c.op === 'O').length, 1)
  check('ic.settingsCmds', appLineIconCommands('settings').length, 50)
  check('ic.sunCmds', appLineIconCommands('sun').length, 17)
  check('ic.zoomCmds', appLineIconCommands('zoom').length, 9)
  check('ic.waveformCmds', appLineIconCommands('waveform').length, 10)
  check('ic.listCmds', appLineIconCommands('list').length, 9)
  check('ic.filmCmds', appLineIconCommands('film').length, 13)

  // 镜像：同一份几何沿 x=9 翻转
  const icUndo = appLineIconCommands('undo')
  const icRedo = appLineIconCommands('redo')
  check('ic.undoLen', icUndo.length, 7)
  check('ic.redoLen', icRedo.length, 7)
  check('ic.undoStartX', icUndo[0].x, 7)
  check('ic.redoStartX', icRedo[0].x, 11)
  check('ic.redoMirrorsX', icUndo[0].y, icRedo[0].y)
  for (const [a, b] of APP_LINE_ICON_MIRROR_PAIRS) {
    check(`ic.mirror.${a}.${b}`,
      appLineIconCommands(a).length, appLineIconCommands(b).length)
  }
  // 叠加组：第二个不比第一个少
  for (const [a, b] of APP_LINE_ICON_ADDITIVE_PAIRS) {
    check(`ic.additive.${a}.${b}`,
      appLineIconCommands(b).length >= appLineIconCommands(a).length, true)
  }
  check('ic.eyeOffLonger',
    appLineIconCommands('eyeOff').length > appLineIconCommands('eye').length, true)
  check('ic.speakerOffSameLength',
    appLineIconCommands('speakerOff').length, appLineIconCommands('speaker').length)

  // 超网格的图标：控制点在画布外，包围盒必须能报出来
  const icMoon = appLineIconBounds('moon')
  check('ic.moonMinX', icMoon.minX, -5)
  check('ic.moonMaxY', icMoon.maxY, 22)
  check('ic.moonOutsideGrid', appLineIconFitsGrid('moon', 0), false)
  check('ic.moonInsidePadded', appLineIconFitsGrid('moon', 5), true)
  const icSpeaker = appLineIconBounds('speaker')
  check('ic.speakerMaxX', icSpeaker.maxX, 18.5)
  const icCup = appLineIconBounds('cup')
  check('ic.cupMaxX', icCup.maxX, 18)

  // 渲染描述
  const icRender = appLineIconRender('sliders', 20)
  check('ic.renderKind', icRender.kind, 'sliders')
  check('ic.renderSize', icRender.size, 20)
  check('ic.renderStroke', icRender.strokeWidth, 1.55)
  check('ic.renderLineCap', icRender.lineCap, 'round')
  check('ic.renderLineJoin', icRender.lineJoin, 'round')
  check('ic.renderHidden', icRender.hiddenFromAX, true)
  check('ic.renderCommands', icRender.commands.length, 15)
  const icRender36 = appLineIconRender('plus', 36)
  check('ic.render36Stroke', icRender36.strokeWidth, 36 / 14)

  // 每个镜像对里的图标都必须能渲染出非空指令
  for (const [a, b] of APP_LINE_ICON_ADDITIVE_PAIRS) {
    check(`ic.additiveRender.${a}`, appLineIconRender(a).commands.length > 0, true)
    check(`ic.additiveRender.${b}`, appLineIconRender(b).commands.length > 0, true)
  }
}

await runDesignSystemBatch()

async function runWindowsR01R02Batch() {
  const {
    collectProtectedPathsFromState,
    cloneExportProjectSnapshot,
    summarizeSnapshotEffects,
    shouldUseCompositedExport,
    makeCanvasStyle,
    makeCursorStyle,
  } = m
  const paths = collectProtectedPathsFromState({
    primaryPath: 'C:/media/a.mp4',
    mediaPool: [{ sourcePath: 'C:/media/b.mp4' }, { sourcePath: 'C:/media/A.MP4' }],
    multiSourceSegments: [{ mediaPath: 'C:/media/c.mp4' }],
    extraAudioTracks: [{ path: 'C:/media/bgm.m4a' }],
    canvasStyle: { backgroundSource: { kind: 'systemImage', absolutePath: 'C:/media/bg.png' } },
  })
  check('r01.protectedCountDedup', paths.length, 5)
  const snap = {
    projectId: 'p1',
    projectTitle: '测试工程',
    projectVersion: 3,
    capturedAt: 1,
    asset: { path: 'C:/media/a.mp4', name: 'a', width: 320, height: 180, duration: 2, fps: 30 },
    sourceDuration: 2,
    outputDuration: 2,
    timelineSegments: [{ id: 's1', sourceStart: 0, sourceDuration: 2, playbackRate: 1 }],
    canvasStyle: makeCanvasStyle(),
    opening: { enabled: false, duration: 0, kind: 'none' },
    screenMotion: { scale: 1, offsetX: 0, offsetY: 0, rotateX: 0, rotateY: 0, perspective: 1200 },
    cursorStyle: makeCursorStyle(),
    pointerEvents: [],
    smartMotion: {
      smoothEnabled: false,
      smoothStrength: 0.5,
      autoFollowEnabled: false,
      autoFollowZoom: 1.5,
      clickZoomEnabled: false,
      clickZoomScale: 2,
      clickEffectKind: 'none',
      clickEffectColor: '#ffffff',
      autoHideCursorEnabled: false,
      autoHideDelaySeconds: 2,
      smoothCutTransitionEnabled: false,
      smoothCutDurationSeconds: 0.3,
    },
    manualZoomClips: [],
    visualEffects: {
      deviceFrame: { preset: 'none', bezelColor: '#000', showCameraDot: false, showStand: false },
      privacyMasks: [
        {
          id: 'm1',
          label: '遮罩',
          mode: 'blur',
          x: 0.1,
          y: 0.1,
          width: 0.8,
          height: 0.8,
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
    },
    multiSourceSegments: [],
    hasMultiSource: false,
    freezes: [],
    pipOverlays: [],
    mediaPool: [],
    speedCurve: { enabled: false, points: [] },
    subtitles: [],
    subtitleStyle: { enabled: false },
    volume: 1,
    defaultOutput: { format: 'mp4', videoCodec: 'h264', quality: 'high', frameRate: 30, resolution: '原始素材', volume: 1 },
    extraAudioTracks: [],
    audioProcessing: {},
    protectedPaths: paths,
  }
  const cloned = cloneExportProjectSnapshot(snap)
  snap.visualEffects.privacyMasks[0].enabled = false
  snap.asset.path = 'C:/media/other.mp4'
  check('r02.snapshotImmutablePath', cloned.asset.path, 'C:/media/a.mp4')
  check('r02.snapshotImmutableMask', cloned.visualEffects.privacyMasks[0].enabled, true)
  check('r02.needsCompositedMp4', shouldUseCompositedExport(cloned, 'mp4'), true)
  check('r02.needsCompositedGif', shouldUseCompositedExport(cloned, 'gif'), true)
  check('r02.needsCompositedM4a', shouldUseCompositedExport(cloned, 'm4a'), false)
  check('r02.summaryHasMask', summarizeSnapshotEffects(cloned).includes('隐私遮罩(1)'), true)
}

await runWindowsR01R02Batch()

async function runWindowsR04R05Batch() {
  const { UnifiedOutputTimeline } = m
  const pool = [
    { id: 'm1', kind: 'video', name: 'A', sourcePath: 'C:/a.mp4', duration: 2, width: 320, height: 180, fps: 30, size: 1, hasAudio: true, origin: 'import', createdAt: 1 },
    { id: 'm2', kind: 'video', name: 'B', sourcePath: 'C:/b.mp4', duration: 2, width: 320, height: 180, fps: 30, size: 1, hasAudio: true, origin: 'import', createdAt: 1 },
  ]
  // R05：删后 1s + 1x 恒定曲线绝不带回已删区间
  const cutCurve = new UnifiedOutputTimeline({
    rawSegments: [{ id: 's1', sourceStart: 0, sourceDuration: 1, playbackRate: 1 }],
    primaryMediaId: 'm1',
    primaryClipSources: { s1: 'm1' },
    mediaPool: pool,
    speedCurve: { enabled: true, points: [{ sourceTime: 0, rate: 1 }, { sourceTime: 2, rate: 1 }] },
  })
  check('r05.cutCurveDuration', cutCurve.outputDuration, 1, 1e-3)
  check('r05.cutCurveEndSrc', cutCurve.resolveVideoAt(0.99).sourceTime <= 1.0, true)

  // R05：2s 开 0.5x 恒定曲线输出 4s
  const slowCurve = new UnifiedOutputTimeline({
    rawSegments: [{ id: 's1', sourceStart: 0, sourceDuration: 2, playbackRate: 1 }],
    primaryMediaId: 'm1',
    primaryClipSources: { s1: 'm1' },
    mediaPool: pool,
    speedCurve: { enabled: true, points: [{ sourceTime: 0, rate: 0.5 }, { sourceTime: 2, rate: 0.5 }] },
  })
  check('r05.slowCurveDuration', slowCurve.outputDuration, 4, 1e-2)
  const slowAudioDur = slowCurve.buildAudioSegmentSpecs().reduce((a, s) => a + s.sourceDuration / s.playbackRate, 0)
  check('r05.slowCurveAudioDur', slowAudioDur, 4, 0.05)

  // R04：两段 2s 合轨 + 转场 + 1x 曲线共存，第 3s 归属 m2
  const multi = new UnifiedOutputTimeline({
    rawSegments: [
      { id: 's1', sourceStart: 0, sourceDuration: 2, playbackRate: 1 },
      { id: 's2', sourceStart: 0, sourceDuration: 2, playbackRate: 1 },
    ],
    primaryMediaId: 'm1',
    primaryClipSources: { s1: 'm1', s2: 'm2' },
    mediaPool: pool,
    speedCurve: { enabled: true, points: [{ sourceTime: 0, rate: 1 }, { sourceTime: 4, rate: 1 }] },
    clipTransitions: [{ junctionIndex: 0, type: 'dissolve', duration: 0.4 }],
  })
  check('r04.multiDuration', multi.outputDuration, 4, 1e-3)
  check('r04.multiAt3sMedia', multi.resolveVideoAt(3.0).mediaId, 'm2')
  check('r04.multiAt2sHasTrans', Boolean(multi.resolveVideoAt(2.0).transition), true)

  // R04：2s + 0.6s 定格帧，总时长 2.6s 且音频含静音段
  const frozen = new UnifiedOutputTimeline({
    rawSegments: [{ id: 's1', sourceStart: 0, sourceDuration: 2, playbackRate: 1 }],
    primaryMediaId: 'm1',
    primaryClipSources: { s1: 'm1' },
    mediaPool: pool,
    freezes: [{ id: 'f1', outputStart: 0.4, sourceTime: 0.4, holdDuration: 0.6, label: '定格' }],
  })
  check('r04.freezeDuration', frozen.outputDuration, 2.6, 1e-3)
  check('r04.freezeIsFrozen', frozen.resolveVideoAt(0.7).isFrozen, true)
  const freezeSpecs = frozen.buildAudioSegmentSpecs()
  check('r04.freezeAudioHasSilentSeg', freezeSpecs.some(s => s.hasAudio === false && Math.abs(s.sourceDuration - 0.6) < 1e-3), true)
  check('r04.freezeAudioTotalDur', freezeSpecs.reduce((a, s) => a + s.sourceDuration / s.playbackRate, 0), 2.6, 1e-3)

  // R04：非法空序列显式抛错，绝不静默退回整片
  checkThrows('r04.emptyThrows', () => new UnifiedOutputTimeline({
    rawSegments: [],
    primaryMediaId: 'm1',
    primaryClipSources: {},
    mediaPool: pool,
  }))
}

await runWindowsR04R05Batch()

async function runWindowsR06R08R10Batch() {
  const {
    UnifiedOutputTimeline,
    resolveSubtitlesForOutput,
    formatSrtUnified,
    computePipSourceTime,
    copySelectedEffects,
    pasteEffectsToTargetSegments,
    resolveSegmentEffectsAt,
  } = m

  const pool = [
    { id: 'm1', kind: 'video', name: 'v1', sourcePath: '/v1.mp4', duration: 2, width: 320, height: 180, fps: 30, size: 1, hasAudio: true, origin: 'recording', createdAt: 0 },
  ]
  // R06：源时间字幕随删段/变速/定格/范围精确映射，输出时间字幕越界被裁剪
  const cutTl = new UnifiedOutputTimeline({
    rawSegments: [{ id: 's1', sourceStart: 0, sourceDuration: 1, playbackRate: 2 }],
    primaryMediaId: 'm1',
    primaryClipSources: { s1: 'm1' },
    mediaPool: pool,
    freezes: [{ id: 'f1', outputStart: 0.2, sourceTime: 0.4, holdDuration: 0.5, label: 'f' }],
  })
  const subs = [
    { id: 'u1', startTime: 0.1, endTime: 0.8, text: 'keep', timeDomain: 'source' },
    { id: 'u2', startTime: 1.2, endTime: 1.7, text: 'drop', timeDomain: 'source' },
    { id: 'u3', startTime: 1.5, endTime: 2.0, text: 'oob', timeDomain: 'output' },
  ]
  const outSubs = resolveSubtitlesForOutput(subs, cutTl)
  check('r06.subCount', outSubs.length, 1)
  check('r06.subStart', outSubs[0].startTime, 0.05, 1e-3)
  check('r06.subEndWithFreeze', outSubs[0].endTime, 0.9, 1e-3)
  const rangedSrt = formatSrtUnified(subs, { unifiedTimeline: cutTl, range: { start: 0.2, end: 0.8 } })
  check('r06.rangedSrt', rangedSrt.includes('00:00:00,000 --> 00:00:00,600'), true)

  // R08：摄像头偏移 ±250ms 确定性寻帧计算（与 FFmpeg adelay/atrim 符号一致）
  check('r08.camPlus250', computePipSourceTime(0.65, { startTime: 0, isCamera: true }, 250), 0.4, 1e-4)
  check('r08.camMinus250', computePipSourceTime(0.35, { startTime: 0, isCamera: true }, -250), 0.6, 1e-4)
  check('r08.nonCamIgnoresOffset', computePipSourceTime(0.65, { startTime: 0, isCamera: false }, 250), 0.65, 1e-4)

  // R10：片段级多目标复制粘贴 + 时间校准 + 深拷贝隔离
  const payload = copySelectedEffects(
    {
      canvasStyle: { padding: 48 },
      screenMotion: { scale: 1.2 },
      smartMotion: {},
      visualEffects: {
        privacyMasks: [],
        spotlights: [],
        annotations: [{ id: 'a1', startTime: 0.1, endTime: 0.9 }],
        textOverlays: [],
        htmlMotions: [],
      },
      pipOverlays: [],
    },
    ['canvasStyle', 'visualEffects'],
    'segA',
    { start: 0, end: 1 }
  )
  const pasted = pasteEffectsToTargetSegments(
    { segA: { canvasStyle: { padding: 48 } } },
    payload,
    ['canvasStyle', 'visualEffects'],
    [
      { id: 'segB', start: 1, end: 2 },
      { id: 'segC', start: 2, end: 3 },
    ]
  )
  check('r10.hasB', Boolean(pasted.segB), true)
  check('r10.hasC', Boolean(pasted.segC), true)
  check('r10.noD', Boolean(pasted.segD), false)
  check('r10.bAnnCalibrated', pasted.segB.visualEffects.annotations[0].startTime, 1.1, 1e-3)
  check('r10.cAnnCalibrated', pasted.segC.visualEffects.annotations[0].startTime, 2.1, 1e-3)
  pasted.segB.canvasStyle.padding = 99
  check('r10.cIsolated', pasted.segC.canvasStyle.padding, 48)
  const resolvedD = resolveSegmentEffectsAt(
    { canvasStyle: { padding: 0 }, screenMotion: {}, smartMotion: {}, visualEffects: {}, pipOverlays: [] },
    pasted,
    'segD'
  )
  check('r10.dFallback', resolvedD.canvasStyle.padding, 0)
}

await runWindowsR06R08R10Batch()

// ---- Windows R11：字幕翻译禁止伪前缀（未命中必须返回 null / 抛错，绝不拼 [EN]/[中文]）----
async function runWindowsR11Batch() {
  const { translateLineOffline, translateSubtitleEntries } = m
  check('r11.unmatchedZhEnNull', translateLineOffline('这是一段复杂的全新业务说明文本', 'zh-en'), null)
  check('r11.unmatchedEnZhNull', translateLineOffline('This is a brand new complex sentence.', 'en-zh'), null)
  checkThrows('r11.unmatchedThrows', () =>
    translateSubtitleEntries(
      [{ id: 's1', startTime: 0, endTime: 1, text: '这是一段复杂的全新业务说明文本' }],
      'zh-en'
    )
  )
}

await runWindowsR11Batch()

// Windows editor regression cases reproduced against 2fa137e.
{
  const media = { id: 'one', kind: 'video', sourcePath: 'first.mp4', duration: 3 }
  const seg = (id, sourceStart, sourceDuration = 1) => ({ id, sourceStart, sourceDuration, playbackRate: 1 })
  const rawSegments = [seg('left', 0), seg('right', 2)]
  const t = new m.UnifiedOutputTimeline({
    primaryMediaId: 'one', primaryClipSources: {}, mediaPool: [media], rawSegments,
    freezes: [{ id: 'f', mediaId: 'one', sourceTime: 2.45, outputStart: 1.45, holdDuration: 0.6 }]
  })
  check('hold.segment', t.resolveVideoAt(1.75).segment.id, 'right')
  check('hold.source', t.resolveVideoAt(1.75).sourceTime, 2.45)
  check('hold.excludesCut', Array.from({length:78}, (_,i) => t.resolveVideoAt(i/30).sourceTime).every(s => s < 1 || s >= 2), true)
  const doc = segments => ({
    id: 'demo', primaryMediaId: 'one', mediaPool: [media], primaryClipSources: {}, tracks: [],
    recorderProject: { timeline: { sourceSequence: { kind: 'edited', segments } } },
    extensions: {
      visualEffects: {privacyMasks:[{id:'g', startTime:1, endTime:2}]},
      segmentEffects: {right:{visualEffects:{privacyMasks:[{id:'p', startTime:1, endTime:2}]}}}
    }
  })
  const prev = doc(rawSegments)
  const split = m.retimeEdits(prev, doc([seg('left',0),seg('right',2,0.5),seg('child',2.5,0.5)]))
  const copied = split.extensions.segmentEffects.child.visualEffects.privacyMasks[0]
  check('mask.child.start', copied.startTime, 1.5)
  check('mask.child.end', copied.endTime, 2)
  check('mask.original', prev.extensions.segmentEffects.right.visualEffects.privacyMasks[0].endTime, 2)
  const ripple = m.retimeEdits(prev, doc([seg('right',2)]))
  check('mask.ripple', ripple.extensions.visualEffects.privacyMasks[0].startTime, 0)
  check('mask.localRipple', ripple.extensions.segmentEffects.right.visualEffects.privacyMasks[0].endTime, 1)
  const multi = doc(rawSegments)
  multi.mediaPool.push({...media,id:'two',sourcePath:'second.mp4'})
  multi.primaryClipSources = {left:'one',right:'two'}
  const cut = m.applyAiProposalAtomic(multi,{commands:[{type:'removeOutputRange',startTime:1.2,endTime:1.5}]},3)
  check('ai.cut.media', Object.values(cut.nextDoc.primaryClipSources).filter(id => id === 'two').length, 2)
  const corrections = m.analyzeAutoEditSuggestions([], [{text:'我说的是十五，不对，是五十。',startTime:0,endTime:2}], 3)
  check('correction.review', corrections[0]?.selected, false)
  check('correction.keep', corrections[0]?.reason.includes('五十'), true)
  const motion = m.generateAiMotionFromPrompt('第 2 秒在左下方显示两个绿箭头，第 4 秒淡出',0,6)
  check('motion.count', motion.commands.length, 2)
  check('motion.position', motion.commands.every(({item}) => item.x < .25 && item.y > .5), true)
  check('motion.time', motion.commands.every(({item}) => item.startTime === 2 && item.endTime === 4 && item.fadeOutSec > 0), true)
}

check('studio.badDate', m.recentDate('bad date'), '—')
check('studio.date', m.recentDate(new Date(2026, 2, 9, 11, 4).getTime()), '2026/03/09  11:04')
check('studio.rulerFine', m.rulerTick(0.25, .25), '00:00.25')
check('studio.rulerLarge', m.rulerTick(3690, 5), '61:30')
check('studio.rulerCarry', m.rulerTick(59.9999, .1), '01:00.00')
check('studio.rulerMinimum', m.rulerTick(-1, 1), '00:00')

console.log(`MODEL-RESULT passed=${passed} failed=${failed}`)
if (failed > 0) process.exit(1)
