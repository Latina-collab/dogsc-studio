/**
 * 阶段 1 后端存储、工程持久化、崩溃恢复与安全缓存清理专项测试（G1 / G2 / G5 / G6 / G7）。
 * 全部运行在 os.tmpdir() 隔离临时目录中，测试后自动清理，绝不触碰用户真实目录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const storageConfig = require('../dist/main/storageConfig.js')
const storageManager = require('../dist/main/storageManager.js')
const projectStore = require('../dist/main/projectStore.js')

function makeTestEnvelope(id, title, mediaPathA, mediaPathB) {
  return {
    schemaVersion: 28,
    id,
    title,
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
    appVersion: '0.2.0-win',
    recorderProject: {
      version: 27,
      title,
      createdAt: '2026-12-20T12:00:00.000Z',
      canvas: { borderHex: '#112233', padding: 80 },
      timeline: {
        sourceSequence: {
          kind: 'edited',
          segments: [
            { id: 'seg-a', sourceStart: 0, sourceDuration: 2, playbackRate: 1 },
            { id: 'seg-b', sourceStart: 0, sourceDuration: 3, playbackRate: 2 },
          ],
        },
      },
    },
    primaryMediaId: 'media-a',
    mediaPool: [
      {
        id: 'media-a',
        kind: 'video',
        name: '片段一',
        sourcePath: mediaPathA,
        duration: 2,
        width: 1920,
        height: 1080,
        fps: 30,
        size: 1024,
        hasAudio: true,
        origin: 'import',
        createdAt: 1700000000000,
      },
      {
        id: 'media-b',
        kind: 'video',
        name: '片段二',
        sourcePath: mediaPathB,
        duration: 3,
        width: 1280,
        height: 720,
        fps: 60,
        size: 2048,
        hasAudio: false,
        origin: 'import',
        createdAt: 1700000001000,
      },
    ],
    primaryClipSources: { 'seg-a': 'media-a', 'seg-b': 'media-b' },
    tracks: [
      { id: 'track-video-main', kind: 'video', name: '主视频轨', zIndex: 10, locked: false, disabled: false, muted: false, solo: false, volume: 1, clips: [] },
      { id: 'track-subtitle', kind: 'subtitle', name: '字幕轨', zIndex: 40, locked: true, disabled: false, muted: false, solo: false, volume: 1, clips: [] },
    ],
    screenMotion: { position: { x: 0.1, y: -0.05 }, scale: 1.2, rotationX: 5, rotationY: -8, rotationZ: 0, perspective: 1200 },
    audioMasterVolume: 0.75,
    outputOptions: { format: 'mp4', videoCodec: 'h264', quality: 'high', resolution: '1080p', frameRate: 60 },
    subtitles: [{ id: 'sub-1', startTime: 0.2, endTime: 1.5, text: '你好世界', translation: 'Hello World' }],
    audioProcessing: {
      denoiseEnabled: true,
      denoiseStrength: 0.6,
      voiceEnhanceEnabled: false,
      voiceEnhanceStrength: 0.5,
      loudnessNormalizeEnabled: true,
      targetLufs: -16,
      duckingEnabled: false,
      duckingAmountDb: -12,
      duckingReleaseMs: 350,
      fadeInSeconds: 0.2,
      fadeOutSeconds: 0.3,
      detachedAudioTrackIds: [],
    },
    extensions: { note: 'stage1-test' },
  }
}

test('G6: custom storage paths support Chinese & spaces and reject missing drive / invalid path', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-g6-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const env = { DOGSC_DATA_DIR: path.join(root, '默认 数据') }

  const initial = await storageConfig.loadStorageConfig({ env })
  assert.equal(initial.envOverride, env.DOGSC_DATA_DIR)
  assert.ok(initial.uncontrolledWrites.length >= 2)
  assert.equal(initial.statuses.length, 5)
  assert.ok(initial.statuses.every(s => s.writable))

  const chineseProjects = path.join(root, '自定义 目录', '中文 工程 空间')
  const updated = await storageConfig.updateStorageConfig({ projectsDir: chineseProjects }, { env })
  assert.equal(updated.ok, true)
  assert.equal(updated.config.projectsDir, path.resolve(chineseProjects))

  const reloaded = await storageConfig.loadStorageConfig({ env })
  assert.equal(reloaded.config.projectsDir, path.resolve(chineseProjects))
  const projStatus = reloaded.statuses.find(s => s.key === 'projectsDir')
  assert.equal(projStatus.hasChinese, true)
  assert.equal(projStatus.hasSpaces, true)
  assert.equal(projStatus.writable, true)

  // 断盘 / 不存在盘符拒绝且保留旧配置
  const badDrive = await storageConfig.updateStorageConfig({ exportsDir: 'Q:\\不存在的断盘\\DogSC' }, { env })
  assert.equal(badDrive.ok, false)
  const afterFail = await storageConfig.loadStorageConfig({ env })
  assert.equal(afterFail.config.projectsDir, path.resolve(chineseProjects))

  // 相对路径拒绝
  const relRes = await storageConfig.updateStorageConfig({ cacheDir: 'relative\\cache' }, { env })
  assert.equal(relRes.ok, false)
})

test('G1 & G2 & G5: project save/reopen, missing media relocate, crash recovery, corrupt autosave/main fallback, recent list', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-g125-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const cfg = storageConfig.defaultStoragePaths(path.join(root, 'Data'))

  const mediaA = path.join(root, '素材 A.mp4')
  const mediaB = path.join(root, '素材 B.mp4')
  const mediaBRelocated = path.join(root, '移动后的 素材 B.mp4')
  await fs.writeFile(mediaA, 'fake-mp4-a')
  await fs.writeFile(mediaB, 'fake-mp4-b')

  // 1. G1 保存与重开
  const env1 = makeTestEnvelope('proj-alpha', '演示教学 工程一', mediaA, mediaB)
  const saved1 = await projectStore.saveProject(cfg, env1, { sessionId: 'sess-1' })
  assert.equal(saved1.ok, true)

  const opened1 = await projectStore.openProject(cfg, saved1.packageDir)
  assert.equal(opened1.ok, true)
  assert.equal(opened1.recoveredFrom, 'project')
  assert.equal(opened1.missingMedia.length, 0)
  assert.equal(opened1.envelope.audioMasterVolume, 0.75)
  assert.equal(opened1.envelope.subtitles[0].text, '你好世界')
  assert.equal(opened1.envelope.mediaPool.length, 2)

  // 2. G1 缺失素材检测与重新定位
  await fs.rename(mediaB, mediaBRelocated)
  const openedMissing = await projectStore.openProject(cfg, saved1.packageDir)
  assert.equal(openedMissing.ok, true)
  assert.equal(openedMissing.missingMedia.length, 1)
  assert.equal(openedMissing.missingMedia[0].mediaId, 'media-b')

  const relocated = await projectStore.relocateProjectMedia(cfg, saved1.packageDir, 'media-b', mediaBRelocated)
  assert.equal(relocated.ok, true)
  assert.equal(relocated.missingMedia.length, 0)
  assert.equal(relocated.envelope.mediaPool.find(m => m.id === 'media-b').sourcePath, mediaBRelocated)

  // 3. G2 模拟崩溃：写入 autosave.json（state=editing）但不 markSessionClean
  const envAutosave = { ...relocated.envelope, title: '演示教学 工程一（崩溃前自动保存）', audioMasterVolume: 0.42 }
  const autoRes = await projectStore.writeAutosave(cfg, envAutosave, { packageDir: saved1.packageDir, sessionId: 'sess-crash' })
  assert.equal(autoRes.ok, true)

  const openAfterCrash = await projectStore.openProject(cfg, saved1.packageDir)
  assert.equal(openAfterCrash.ok, true)
  assert.equal(openAfterCrash.recoveredFrom, 'project')
  assert.equal(openAfterCrash.autosaveAvailable, true)
  assert.equal(openAfterCrash.envelope.audioMasterVolume, 0.75) // 未覆盖正常工程

  const openPreferAutosave = await projectStore.openProject(cfg, saved1.packageDir, { preferAutosave: true })
  assert.equal(openPreferAutosave.ok, true)
  assert.equal(openPreferAutosave.recoveredFrom, 'autosave')
  assert.equal(openPreferAutosave.envelope.audioMasterVolume, 0.42)

  // 4. G2 损坏 autosave 不覆盖正常工程
  await fs.writeFile(path.join(saved1.packageDir, 'autosave.json'), '{ "schemaVersion": 28, truncated...', 'utf8')
  const openCorruptAuto = await projectStore.openProject(cfg, saved1.packageDir)
  assert.equal(openCorruptAuto.ok, true)
  assert.equal(openCorruptAuto.recoveredFrom, 'project')
  assert.ok(openCorruptAuto.warnings.some(w => w.includes('损坏的自动保存快照')))
  assert.equal(openCorruptAuto.envelope.audioMasterVolume, 0.75)

  // 5. G2 主工程文件损坏时自动从 .bak 回退（此前 relocateProjectMedia 已执行二次保存，生成了有效 .bak）
  await fs.writeFile(path.join(saved1.packageDir, 'project.json'), 'CORRUPTED_BYTES', 'utf8')
  const openBackup = await projectStore.openProject(cfg, saved1.packageDir)
  assert.equal(openBackup.ok, true)
  assert.equal(openBackup.recoveredFrom, 'backup')
  assert.ok(openBackup.warnings.some(w => w.includes('project.json.bak')))

  // 恢复主文件并保存第二个工程以验证 G5 最近工程列表
  await projectStore.saveProject(cfg, relocated.envelope, { packageDir: saved1.packageDir })
  const env2 = makeTestEnvelope('proj-beta', '第二个工程', mediaA, mediaBRelocated)
  const saved2 = await projectStore.saveProject(cfg, env2)
  assert.equal(saved2.ok, true)

  const recent1 = await projectStore.listRecentProjects(cfg)
  assert.equal(recent1.length, 2)
  assert.equal(recent1[0].id, 'proj-beta')

  // 移动第二个工程目录，验证列表标记 missing，并可重定位与移除记录
  const movedPkgDir = path.join(root, 'moved-proj-beta.dogscproj')
  await fs.rename(saved2.packageDir, movedPkgDir)
  const recentMissing = await projectStore.listRecentProjects(cfg)
  const betaMissing = recentMissing.find(x => x.id === 'proj-beta')
  assert.equal(betaMissing.missing, true)

  const relocatedProj = await projectStore.relocateRecentProject(cfg, 'proj-beta', movedPkgDir)
  assert.ok(relocatedProj)
  assert.equal(relocatedProj.missing, false)
  assert.equal(relocatedProj.packageDir, movedPkgDir)

  const removed = await projectStore.removeRecentProject(cfg, 'proj-beta')
  assert.equal(removed, true)
  // 移除记录不得删除磁盘上的工程目录
  const stillOnDisk = await fs.stat(movedPkgDir).then(s => s.isDirectory()).catch(() => false)
  assert.equal(stillOnDisk, true)
})

test('G7: space overview and safe cache cleanup preserve recordings/exports/projects/favorites/unknown files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-g7-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const cfg = storageConfig.defaultStoragePaths(path.join(root, 'Data'))
  for (const dir of [cfg.recordingsDir, cfg.projectsDir, cfg.assetsDir, cfg.exportsDir, cfg.cacheDir]) {
    await fs.mkdir(dir, { recursive: true })
  }

  // 放入受保护数据
  const rawRec = path.join(cfg.recordingsDir, 'raw-recording.mp4')
  const finalExp = path.join(cfg.exportsDir, 'final-export.mp4')
  const favAsset = path.join(cfg.assetsDir, 'favorite-logo.png')
  await fs.writeFile(rawRec, Buffer.alloc(4096, 1))
  await fs.writeFile(finalExp, Buffer.alloc(8192, 2))
  await fs.writeFile(favAsset, Buffer.alloc(2048, 3))
  await fs.mkdir(path.join(cfg.dataRoot, 'config'), { recursive: true })
  await fs.writeFile(path.join(cfg.dataRoot, 'config', 'favorites.json'), JSON.stringify([favAsset]), 'utf8')

  // 在可控缓存目录放入合法缓存 + 未知用户文件（不得删除）
  const thumbDir = path.join(cfg.cacheDir, 'thumb-12345')
  await fs.mkdir(thumbDir, { recursive: true })
  const thumbFile = path.join(thumbDir, 'f001.jpg')
  const waveFile = path.join(cfg.cacheDir, 'wave-abc.json')
  const tmpFile = path.join(cfg.cacheDir, '.dogsc-stale.tmp')
  const unknownUserFile = path.join(cfg.cacheDir, 'my-important-notes.txt')
  await fs.writeFile(thumbFile, Buffer.alloc(3000, 4))
  await fs.writeFile(waveFile, Buffer.alloc(1500, 5))
  await fs.writeFile(tmpFile, Buffer.alloc(1000, 6))
  await fs.writeFile(unknownUserFile, 'do not delete me', 'utf8')

  const overview = await storageManager.getStorageSpaceOverview(cfg)
  assert.equal(overview.categories.length, 5)
  assert.ok(overview.totalAppBytes >= 4096 + 8192 + 2048 + 3000 + 1500 + 1000)
  assert.ok(overview.disks.length >= 1)
  assert.ok(overview.disks[0].freeBytes > 0)

  const preview = await storageManager.previewCacheCleanup(cfg)
  assert.equal(preview.candidates.length, 3)
  assert.equal(preview.totalReclaimableBytes, 5500)
  assert.equal(preview.protectedSummary.recordingsProtected, true)
  assert.equal(preview.protectedSummary.favoritesProtected, true)
  assert.ok(preview.warnings.length >= 1) // 警告跳过未知用户文件

  // 尝试注入路径穿越与受保护文件路径 + 合法缓存路径
  const result = await storageManager.executeCacheCleanup(cfg, [
    thumbFile,
    waveFile,
    tmpFile,
    unknownUserFile,
    rawRec,
    path.join(cfg.cacheDir, '..', 'Recordings', 'raw-recording.mp4'),
  ])
  assert.equal(result.ok, true)
  assert.equal(result.deletedCount, 3)
  assert.equal(result.freedBytes, 5500)
  assert.ok(result.skippedCount >= 3)

  // 验证所有受保护文件与未知用户文件 100% 完好
  for (const mustKeep of [rawRec, finalExp, favAsset, unknownUserFile]) {
    const exists = await fs.stat(mustKeep).then(s => s.isFile()).catch(() => false)
    assert.equal(exists, true, `受保护文件丢失：${mustKeep}`)
  }
})
