/**
 * 阶段 1 工程扩展模型（D1 多视频合轨 / D2 多轨时间线 / G1 无损往返校验）专项测试。
 * 使用 esbuild 打包内存测试入口运行，风格与 verify-editing.mjs 保持一致。
 */
import assert from 'node:assert/strict'
import esbuild from 'esbuild'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const entryCode = `
export * from './src/renderer/src/core/ProjectExtendedModel.ts'
export * from './src/renderer/src/core/ProjectMediaModel.ts'
export * from './src/renderer/src/core/ProjectModel.ts'
export * from './src/renderer/src/core/OverlayTimeline.ts'
export * from './src/renderer/src/core/HexColor.ts'
`

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-stage1-model-'))
const outFile = path.join(tmpDir, 'bundle.mjs')
try {
  await esbuild.build({
    stdin: { contents: entryCode, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: outFile,
  })
  const m = await import(pathToFileURL(outFile).href)
  let passed = 0
  function check(name, actual, expected) {
    assert.deepEqual(actual, expected, name)
    passed += 1
  }
  function checkThrows(name, fn) {
    assert.throws(fn, name)
    passed += 1
  }

  // 1. ProjectMediaModel.encodeRecorderProject 无损往返修复验证（borderColor / cursorStyle / stickerClips）
  const baseRp = m.makeRecorderProject({
    title: '无损往返测试',
    canvas: m.makeCanvasStyle({ borderColor: '#22AA88', borderWidth: 6, padding: 64, cornerRadius: 20 }),
    cursorStyle: m.makeCursorStyle({ size: 1.5, clickHighlightColor: '#FF4400' }),
    timeline: {
      ...m.makeRecorderProject().timeline,
      stickerClips: [
        m.makeStickerClip({
          id: 'st-1',
          relativePath: 'assets/arrow.png',
          borderColor: m.HexColor.parse('#3366FF'),
          borderWidth: 3,
        }),
      ],
    },
  })
  const encodedRp = m.encodeRecorderProject(baseRp)
  const decodedRp = m.decodeRecorderProject(JSON.parse(JSON.stringify(encodedRp)))
  check('rp.roundtrip.borderColor', decodedRp.canvas.borderColor, '#22AA88')
  check('rp.roundtrip.cursorSize', decodedRp.cursorStyle.size, 1.5)
  check('rp.roundtrip.stickerBorder', decodedRp.timeline.stickerClips[0].borderColor.hexString, '#3366FF')

  // 2. DogSCProjectEnvelope 完整往返（含剪辑、3D、音量、导出、字幕、音频后期）
  const asset1 = {
    id: 'm1',
    path: 'C:\\example\\DogSC\\Recordings\\clip1.mp4',
    name: 'clip1',
    duration: 10,
    width: 1920,
    height: 1080,
    fps: 30,
    size: 50000,
    origin: 'recording',
    createdAt: 1700000000000,
  }
  let doc = m.createProjectDocumentState({ id: 'proj-round', title: '教学视频一', asset: asset1 })
  doc = {
    ...doc,
    audioMasterVolume: 0.65,
    screenMotion: { position: { x: 0.05, y: -0.02 }, scale: 1.15, rotationX: 4, rotationY: -6, rotationZ: 1, perspective: 1400 },
    outputOptions: { ...doc.outputOptions, videoCodec: 'hevc', frameRate: 60, resolution: '1440p' },
    subtitles: [{ id: 'sub1', startTime: 0.5, endTime: 2.0, text: '第一句', translation: 'First line' }],
    audioProcessing: { ...doc.audioProcessing, denoiseEnabled: true, duckingEnabled: true, fadeInSeconds: 0.4 },
    recorderProject: {
      ...doc.recorderProject,
      canvas: m.makeCanvasStyle({ ...doc.recorderProject.canvas, borderColor: '#ABCDEF', padding: 48 }),
    },
  }

  // 3. D1 多视频合轨（不同分辨率 1920x1080@30 + 1280x720@60 无音轨）
  const media2 = {
    id: 'm2',
    kind: 'video',
    name: '插播演示',
    sourcePath: 'C:\\example\\DogSC\\Recordings\\clip2.mp4',
    duration: 6,
    width: 1280,
    height: 720,
    fps: 60,
    size: 30000,
    hasAudio: false,
    origin: 'import',
    createdAt: 1700000005000,
  }
  doc = m.appendMediaAsSegment(doc, media2, 'seg-2')
  check('d1.mediaPoolLen', doc.mediaPool.length, 2)
  check('d1.segCount', doc.recorderProject.timeline.sourceSequence.segments.length, 2)
  check('d1.totalDuration', m.computeMultiSourceOutputDuration(doc), 16)
  check('d1.seg2Source', doc.primaryClipSources['seg-2'], 'm2')

  const firstSegId = doc.recorderProject.timeline.sourceSequence.segments[0].id
  doc = m.reorderPrimaryMediaSegments(doc, 0, 1)
  check('d1.reorderedFirst', doc.recorderProject.timeline.sourceSequence.segments[0].id, 'seg-2')
  check('d1.reorderedSecond', doc.recorderProject.timeline.sourceSequence.segments[1].id, firstSegId)

  // 4. D2 多轨时间线（添加轨、锁定保护、移动、禁用、删除）
  doc = m.addTrack(doc, { id: 'track-bgm-2', kind: 'bgm', name: '第二背景乐', zIndex: 2, locked: false, disabled: false, muted: false, solo: false, volume: 0.5 })
  doc = m.addClipToTrack(doc, 'track-bgm-2', {
    id: 'clip-bgm-1',
    mediaId: 'm1',
    label: '开场音乐',
    outputStart: 1.5,
    outputDuration: 5,
    sourceStart: 0,
    sourceDuration: 5,
    playbackRate: 1,
    volume: 0.8,
  })
  doc = m.moveClipInTrack(doc, 'track-bgm-2', 'clip-bgm-1', 2.25)
  check('d2.movedStart', doc.tracks.find(t => t.id === 'track-bgm-2').clips[0].outputStart, 2.25)

  doc = m.updateTrackFlags(doc, 'track-bgm-2', { locked: true, disabled: true })
  checkThrows('d2.lockedBlocksAdd', () =>
    m.addClipToTrack(doc, 'track-bgm-2', { id: 'c2', label: '禁止', outputStart: 0, outputDuration: 1, sourceStart: 0, sourceDuration: 1, playbackRate: 1 })
  )
  checkThrows('d2.lockedBlocksMove', () => m.moveClipInTrack(doc, 'track-bgm-2', 'clip-bgm-1', 3))
  checkThrows('d2.lockedBlocksRemove', () => m.removeClipFromTrack(doc, 'track-bgm-2', 'clip-bgm-1'))

  // 5. 全包络序列化 → JSON 往返 → 校验一致
  const envJson = JSON.stringify(m.encodeProjectEnvelope(doc))
  const restored = m.decodeProjectEnvelope(JSON.parse(envJson))
  check('env.roundtrip.title', restored.title, '教学视频一')
  check('env.roundtrip.volume', restored.audioMasterVolume, 0.65)
  check('env.roundtrip.codec', restored.outputOptions.videoCodec, 'hevc')
  check('env.roundtrip.borderColor', restored.recorderProject.canvas.borderColor, '#ABCDEF')
  check('env.roundtrip.motionRotY', restored.screenMotion.rotationY, -6)
  check('env.roundtrip.subText', restored.subtitles[0].text, '第一句')
  check('env.roundtrip.trackLocked', restored.tracks.find(t => t.id === 'track-bgm-2').locked, true)
  check('env.roundtrip.d1Segs', restored.recorderProject.timeline.sourceSequence.segments.length, 2)

  // 6. 非法数据拒绝
  checkThrows('env.rejectBadVersion', () => m.decodeProjectEnvelope({ schemaVersion: 99, id: 'x', title: 'x', recorderProject: {}, mediaPool: [] }))
  checkThrows('env.rejectNaNVolume', () =>
    m.decodeProjectEnvelope({ ...JSON.parse(envJson), audioMasterVolume: 'not-a-number' })
  )

  console.log(`STAGE1-MODEL-PASSED ${passed}`)
} finally {
  await fs.rm(tmpDir, { recursive: true, force: true })
}
