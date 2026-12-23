/**
 * DogSC Windows — R03（区域录制防越界恢复 + 临时分块安全回收 + G7 清单清理）与 R07（分轨部分失败明确上报 + 长录/异常恢复）
 * 自动化回归验证脚本。
 *
 * 所有音视频样本均在独立临时目录即时合成，不接触真实用户素材或设备。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const FFMPEG_BIN =
  process.env.DOGSC_FFMPEG ||
  path.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')

const { RecordingChunkManager } = require(path.join(ROOT, 'dist', 'main', 'hardwareCapture.js'))
const storageMod = require(path.join(ROOT, 'dist', 'main', 'storageManager.js'))

function runFfmpeg(args) {
  const r = spawnSync(FFMPEG_BIN, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (r.status !== 0) throw new Error(`ffmpeg failed (${r.status}): ${r.stderr}`)
}

function probeVideo(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return { exists: false }
  const r = spawnSync(FFMPEG_BIN, ['-hide_banner', '-i', filePath], {
    encoding: 'utf8',
    windowsHide: true,
  })
  const dimMatch = r.stderr.match(/Video:.*?(\d{2,5})x(\d{2,5})(?:\s|,)/)
  const durMatch = r.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  const duration = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : 0
  return {
    exists: true,
    size: fs.statSync(filePath).size,
    dim: dimMatch ? `${dimMatch[1]}x${dimMatch[2]}` : null,
    width: dimMatch ? Number(dimMatch[1]) : 0,
    height: dimMatch ? Number(dimMatch[2]) : 0,
    duration,
  }
}

function measureMeanRgb(videoPath) {
  const py = `
import json, subprocess, sys, os
from PIL import Image
import numpy as np
ffmpeg, p = sys.argv[1], sys.argv[2]
tmp = p + '.probe.png'
r = subprocess.run([ffmpeg, '-y', '-hide_banner', '-loglevel', 'error', '-ss', '0.4', '-i', p, '-frames:v', '1', tmp], capture_output=True)
if r.returncode != 0 or not os.path.exists(tmp):
    print(json.dumps({'ok': False}))
    sys.exit(0)
arr = np.array(Image.open(tmp).convert('RGB'), dtype=np.float32)
os.remove(tmp)
print(json.dumps({'ok': True, 'shape': list(arr.shape), 'meanRgb': [float(np.mean(arr[:,:,i])) for i in range(3)]}))
`
  const r = spawnSync('python', ['-c', py, FFMPEG_BIN, videoPath], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (r.status !== 0) return { ok: false, stderr: r.stderr }
  return JSON.parse(r.stdout.trim())
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dogsc-r03-r07-'))
  const config = {
    dataRoot: path.join(workDir, 'Data'),
    recordingsDir: path.join(workDir, 'Data', 'Recordings'),
    projectsDir: path.join(workDir, 'Data', 'Projects'),
    assetsDir: path.join(workDir, 'Data', 'Assets'),
    exportsDir: path.join(workDir, 'Data', 'Exports'),
    cacheDir: path.join(workDir, 'Data', 'Cache'),
  }
  for (const d of Object.values(config)) fs.mkdirSync(d, { recursive: true })

  // 320x180 蓝色背景，左上 160x90 为纯红色（选区仅含红块）
  const fullWebm = path.join(workDir, 'full_320x180.webm')
  const toneWebm = path.join(workDir, 'tone.webm')
  runFfmpeg([
    '-f', 'lavfi',
    '-i', 'color=blue:size=320x180:rate=30:duration=1,drawbox=x=0:y=0:w=160:h=90:color=red:t=fill',
    '-c:v', 'libvpx-vp9',
    fullWebm,
  ])
  runFfmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:a', 'libopus',
    toneWebm,
  ])
  const fullBytes = fs.readFileSync(fullWebm)
  const toneBytes = fs.readFileSync(toneWebm)

  const regionSpec = {
    x: 0,
    y: 0,
    width: 160,
    height: 90,
    displayId: '1',
    scaleFactor: 1,
    displayBounds: { x: 0, y: 0, width: 320, height: 180 },
    physicalX: 0,
    physicalY: 0,
    physicalWidth: 160,
    physicalHeight: 90,
  }

  const checks = []
  const assertCheck = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail })
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`)
  }

  // ---------------- R03-A: 正常区域录制与完成后安全回收临时整屏分块 ----------------
  {
    const mgr = new RecordingChunkManager()
    const j = await mgr.beginSession(config, { mode: 'region', fps: 30, encoder: 'libx264', region: regionSpec })
    await mgr.appendChunk(j.sessionId, 'screen', fullBytes, { activeDurationSec: 1 })
    await mgr.appendChunk(j.sessionId, 'micAudio', toneBytes, { activeDurationSec: 1 })
    const res = await mgr.finalizeOrRecoverSession(config, FFMPEG_BIN, j.sessionDir, {
      regionCrop: { x: 0, y: 0, width: 160, height: 90 },
    })
    const pv = probeVideo(res.screenPath)
    const rgb = res.screenPath ? measureMeanRgb(res.screenPath) : { ok: false }
    const leftoverMedia = fs.existsSync(j.sessionDir)
      ? fs.readdirSync(j.sessionDir).filter(f => f.endsWith('.chunk') || f.endsWith('_merged.webm'))
      : []
    assertCheck(
      'R03-A1 正常区域录制输出严格 160x90 纯红画面且无越界蓝色',
      res.ok && !res.partialFailure && pv.dim === '160x90' && rgb.ok && rgb.meanRgb[0] > 200 && rgb.meanRgb[2] < 40,
      `ok=${res.ok}, partial=${res.partialFailure}, dim=${pv.dim}, rgb=${JSON.stringify(rgb.meanRgb?.map(v => Math.round(v)))}`
    )
    assertCheck(
      'R03-A2 全部轨道校验成功后安全回收本次整屏 .chunk 与 *_merged.webm',
      leftoverMedia.length === 0,
      `leftoverMedia=${JSON.stringify(leftoverMedia)}`
    )
  }

  // ---------------- R03-B: 崩溃重启后新建管理器恢复区域录制（不传 regionCrop） ----------------
  {
    const mgr1 = new RecordingChunkManager()
    const j = await mgr1.beginSession(config, { mode: 'region', fps: 30, encoder: 'libx264', region: regionSpec })
    await mgr1.appendChunk(j.sessionId, 'screen', fullBytes, { activeDurationSec: 1 })
    // 模拟进程重启，新建 RecordingChunkManager，像 RecordButton.handleRecoverSession 一样只传 sessionDir
    const mgr2 = new RecordingChunkManager()
    const res = await mgr2.finalizeOrRecoverSession(config, FFMPEG_BIN, j.sessionDir, {})
    const pv = probeVideo(res.screenPath)
    const rgb = res.screenPath ? measureMeanRgb(res.screenPath) : { ok: false }
    const leftoverMedia = fs.existsSync(j.sessionDir)
      ? fs.readdirSync(j.sessionDir).filter(f => f.endsWith('.chunk') || f.endsWith('_merged.webm'))
      : []
    assertCheck(
      'R03-B 恢复区域录制（不传 regionCrop）仍严格输出 160x90 纯红且回收整屏分块',
      res.ok && pv.dim === '160x90' && rgb.ok && rgb.meanRgb[0] > 200 && rgb.meanRgb[2] < 40 && leftoverMedia.length === 0,
      `ok=${res.ok}, dim=${pv.dim}, rgb=${JSON.stringify(rgb.meanRgb?.map(v => Math.round(v)))}, leftover=${leftoverMedia.length}`
    )
  }

  // ---------------- R03-C: 非法越界裁切 & 缺元数据区域录制，严禁把整屏拷贝成可交付成片 ----------------
  {
    const beforeRecFiles = new Set(fs.readdirSync(config.recordingsDir))
    const mgr = new RecordingChunkManager()
    const j = await mgr.beginSession(config, { mode: 'region', fps: 30, encoder: 'libx264', region: regionSpec })
    await mgr.appendChunk(j.sessionId, 'screen', fullBytes, { activeDurationSec: 1 })
    const resBad = await mgr.finalizeOrRecoverSession(config, FFMPEG_BIN, j.sessionDir, {
      regionCrop: { x: 0, y: 0, width: 640, height: 90 },
    })
    const newRecFiles = fs.readdirSync(config.recordingsDir).filter(f => !beforeRecFiles.has(f))
    const recList = await mgr.listRecoverableSessions(config)
    const stillRecoverable = recList.some(item => item.sessionId === j.sessionId)
    assertCheck(
      'R03-C1 非法越界裁切拒绝交付整屏视频、不泄漏到 Recordings 且保留受控恢复入口',
      !resBad.ok && !resBad.screenPath && newRecFiles.length === 0 && stillRecoverable,
      `ok=${resBad.ok}, screenPath=${resBad.screenPath || 'none'}, newRecFiles=${JSON.stringify(newRecFiles)}, stillRecoverable=${stillRecoverable}, err=${resBad.error}`
    )

    // R03-C2: 区域会话 journal 缺失 region/resolvedRegionCrop，必须拒绝交付整屏
    const jMissing = await mgr.beginSession(config, { mode: 'region', fps: 30, encoder: 'libx264', region: null })
    await mgr.appendChunk(jMissing.sessionId, 'screen', fullBytes, { activeDurationSec: 1 })
    const beforeRec2 = new Set(fs.readdirSync(config.recordingsDir))
    const resMissing = await mgr.finalizeOrRecoverSession(config, FFMPEG_BIN, jMissing.sessionDir, {})
    const newRec2 = fs.readdirSync(config.recordingsDir).filter(f => !beforeRec2.has(f))
    assertCheck(
      'R03-C2 区域会话缺失裁切元数据时明确失败，绝不输出未裁切整屏',
      !resMissing.ok && !resMissing.screenPath && newRec2.length === 0,
      `ok=${resMissing.ok}, screenPath=${resMissing.screenPath || 'none'}, newRec2=${JSON.stringify(newRec2)}, err=${resMissing.error}`
    )
  }

  // ---------------- R07-A: 损坏麦克风分块 + 正常主画面（分轨部分失败明确上报且可恢复） ----------------
  {
    const mgr = new RecordingChunkManager()
    const j = await mgr.beginSession(config, { mode: 'region', fps: 30, encoder: 'libx264', region: regionSpec })
    await mgr.appendChunk(j.sessionId, 'screen', fullBytes, { activeDurationSec: 1 })
    await mgr.appendChunk(j.sessionId, 'micAudio', Buffer.from('damaged test audio bytes'), { activeDurationSec: 1 })
    const res = await mgr.finalizeOrRecoverSession(config, FFMPEG_BIN, j.sessionDir, {
      regionCrop: { x: 0, y: 0, width: 160, height: 90 },
    })
    const journalAfter = JSON.parse(fs.readFileSync(path.join(j.sessionDir, 'journal.json'), 'utf8'))
    const recList = await mgr.listRecoverableSessions(config)
    const inRecoveryList = recList.some(item => item.sessionId === j.sessionId)
    const micChunksKept = fs.readdirSync(j.sessionDir).filter(f => f.startsWith('micAudio_') && f.endsWith('.chunk'))
    const pv = probeVideo(res.screenPath)
    assertCheck(
      'R07-A1 主画面仍可用 (160x90)，但损坏麦克风必须上报 partialFailure=true + 非空错误 + 逐轨状态',
      Boolean(res.screenPath) &&
        pv.dim === '160x90' &&
        res.partialFailure === true &&
        Boolean(res.error) &&
        res.trackOutcomes?.screen?.status === 'ok' &&
        (res.trackOutcomes?.micAudio?.status === 'recoverable' || res.trackOutcomes?.micAudio?.status === 'failed') &&
        res.trackOutcomes?.camera?.status === 'absent',
      `screenDim=${pv.dim}, partialFailure=${res.partialFailure}, error=${res.error}, outcomes=${JSON.stringify(res.trackOutcomes)}`
    )
    assertCheck(
      'R07-A2 部分失败会话不得标为 completed，保留在恢复列表且保留失败轨分块',
      journalAfter.state !== 'completed' && inRecoveryList && micChunksKept.length > 0,
      `state=${journalAfter.state}, inRecoveryList=${inRecoveryList}, micChunksKept=${micChunksKept.length}`
    )
  }

  // ---------------- R07-B: 空间不足 / 断盘中断与回挂恢复 / 多块长录曲线 ----------------
  {
    // 1. 磁盘空间不足保护
    const mgrDisk = new RecordingChunkManager()
    const jd = await mgrDisk.beginSession(config, { mode: 'region', fps: 30, encoder: 'libx264', region: regionSpec })
    const ok1 = await mgrDisk.appendChunk(jd.sessionId, 'screen', fullBytes, { activeDurationSec: 1 })
    const failFull = await mgrDisk.appendChunk(jd.sessionId, 'screen', fullBytes, { activeDurationSec: 2, simulateDiskFull: true })
    const recFull = await mgrDisk.finalizeOrRecoverSession(config, FFMPEG_BIN, jd.sessionDir, {})
    const pvDisk = probeVideo(recFull.screenPath)

    // 2. 断盘异常中断与回挂恢复
    const mgrDrive = new RecordingChunkManager()
    const jdr = await mgrDrive.beginSession(config, { mode: 'region', fps: 30, encoder: 'libx264', region: regionSpec })
    await mgrDrive.appendChunk(jdr.sessionId, 'screen', fullBytes, { activeDurationSec: 1 })
    const failDrive = await mgrDrive.appendChunk(jdr.sessionId, 'screen', fullBytes, { activeDurationSec: 2, simulateDriveLost: true })
    const recDrive = await new RecordingChunkManager().finalizeOrRecoverSession(config, FFMPEG_BIN, jdr.sessionDir, {})
    const pvDrive = probeVideo(recDrive.screenPath)

    // 3. 长录制多块写入（采样资源曲线 + 活动心跳超时支持）
    const mgrLong = new RecordingChunkManager()
    const jl = await mgrLong.beginSession(config, { mode: 'screen', fps: 30, encoder: 'libx264' })
    // 将同一合法 webm 分片写入模拟多次落盘（注意：测试曲线记录用第 1 块完整视频 + 后续空/音频多块）
    await mgrLong.appendChunk(jl.sessionId, 'screen', fullBytes, { activeDurationSec: 1 })
    for (let i = 1; i <= 10; i++) {
      await mgrLong.appendChunk(jl.sessionId, 'micAudio', toneBytes, { activeDurationSec: 1 + i })
    }
    const jLongRead = JSON.parse(fs.readFileSync(path.join(jl.sessionDir, 'journal.json'), 'utf8'))
    const resLong = await mgrLong.finalizeOrRecoverSession(config, FFMPEG_BIN, jl.sessionDir, {})

    assertCheck(
      'R07-B 空间不足/断盘保护与回挂恢复有效，长录制资源曲线正常采样且恢复完整',
      ok1.ok &&
        !failFull.ok &&
        recFull.ok &&
        pvDisk.dim === '160x90' &&
        !failDrive.ok &&
        recDrive.ok &&
        pvDrive.dim === '160x90' &&
        jLongRead.memorySamplesMb.length >= 10 &&
        resLong.ok,
      `diskFullRec=${pvDisk.dim}, driveLostRec=${pvDrive.dim}, samples=${jLongRead.memorySamplesMb.length}, longOk=${resLong.ok}`
    )
  }

  // ---------------- R03-D / G7: 旧已完成残留恢复会话列清单供勾选清理，保护未完成与被工程引用文件 ----------------
  {
    const recoveryRoot = path.join(config.dataRoot, 'Recovery')
    fs.mkdirSync(recoveryRoot, { recursive: true })

    // 1) 历史遗留的已完成会话（仍有整屏 .chunk 与 screen_merged.webm，无工程引用）
    const oldCompletedDir = path.join(recoveryRoot, 'rec_legacy_completed')
    fs.mkdirSync(oldCompletedDir, { recursive: true })
    fs.writeFileSync(path.join(oldCompletedDir, 'screen_00001.chunk'), fullBytes)
    fs.writeFileSync(path.join(oldCompletedDir, 'screen_merged.webm'), fullBytes)
    fs.writeFileSync(
      path.join(oldCompletedDir, 'journal.json'),
      JSON.stringify({
        version: 1,
        sessionId: 'rec_legacy_completed',
        sessionDir: oldCompletedDir,
        startedAt: new Date(Date.now() - 3600_000).toISOString(),
        updatedAt: new Date(Date.now() - 3500_000).toISOString(),
        state: 'completed',
        mode: 'region',
        fps: 30,
        encoder: 'libx264',
        pausedMs: 0,
        activeDurationSec: 1,
        tracks: {
          screen: { chunkFiles: ['screen_00001.chunk'], totalBytes: fullBytes.length },
          camera: { chunkFiles: [], totalBytes: 0 },
          systemAudio: { chunkFiles: [], totalBytes: 0 },
          micAudio: { chunkFiles: [], totalBytes: 0 },
        },
        markers: [],
        memorySamplesMb: [],
      })
    )

    // 2) 未完成中断会话（必须严格受保护，禁止进入可清理清单）
    const activeInterruptedDir = path.join(recoveryRoot, 'rec_active_interrupted')
    fs.mkdirSync(activeInterruptedDir, { recursive: true })
    fs.writeFileSync(path.join(activeInterruptedDir, 'screen_00001.chunk'), fullBytes)
    fs.writeFileSync(
      path.join(activeInterruptedDir, 'journal.json'),
      JSON.stringify({
        version: 1,
        sessionId: 'rec_active_interrupted',
        sessionDir: activeInterruptedDir,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        state: 'interrupted',
        mode: 'screen',
        fps: 30,
        encoder: 'libx264',
        pausedMs: 0,
        activeDurationSec: 1,
        tracks: {
          screen: { chunkFiles: ['screen_00001.chunk'], totalBytes: fullBytes.length },
          camera: { chunkFiles: [], totalBytes: 0 },
          systemAudio: { chunkFiles: [], totalBytes: 0 },
          micAudio: { chunkFiles: [], totalBytes: 0 },
        },
        markers: [],
        memorySamplesMb: [],
      })
    )

    // 3) 已完成但被某 .dogscproj 工程直接引用了其中的 screen_merged.webm（必须保护）
    const referencedDir = path.join(recoveryRoot, 'rec_referenced_completed')
    fs.mkdirSync(referencedDir, { recursive: true })
    const refWebm = path.join(referencedDir, 'screen_merged.webm')
    fs.writeFileSync(refWebm, fullBytes)
    fs.writeFileSync(
      path.join(referencedDir, 'journal.json'),
      JSON.stringify({
        version: 1,
        sessionId: 'rec_referenced_completed',
        sessionDir: referencedDir,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        state: 'completed',
        mode: 'screen',
        fps: 30,
        encoder: 'libx264',
        pausedMs: 0,
        activeDurationSec: 1,
        tracks: {
          screen: { chunkFiles: [], totalBytes: fullBytes.length },
          camera: { chunkFiles: [], totalBytes: 0 },
          systemAudio: { chunkFiles: [], totalBytes: 0 },
          micAudio: { chunkFiles: [], totalBytes: 0 },
        },
        markers: [],
        memorySamplesMb: [],
      })
    )
    const projPkg = path.join(config.projectsDir, 'proj_ref.dogscproj')
    fs.mkdirSync(projPkg, { recursive: true })
    fs.writeFileSync(
      path.join(projPkg, 'project.json'),
      JSON.stringify({ mediaPool: [{ id: 'm1', sourcePath: refWebm }] })
    )

    const preview = await storageMod.previewCacheCleanup(config)
    const residuals = preview.completedRecoveryResiduals || []
    const hasLegacy = residuals.some(r => r.sessionId === 'rec_legacy_completed')
    const hasInterrupted = residuals.some(r => r.sessionId === 'rec_active_interrupted')
    const hasReferenced = residuals.some(r => r.sessionId === 'rec_referenced_completed')

    // 默认自动缓存清理（未勾选旧残留）不得擅自删除旧残留
    await storageMod.executeCacheCleanup(config)
    const legacyStillBeforeConfirm = fs.existsSync(path.join(oldCompletedDir, 'screen_merged.webm'))

    // 显式按清单勾选清理旧残留
    let cleanRes = null
    if (typeof storageMod.cleanupCompletedRecoveryResiduals === 'function') {
      cleanRes = await storageMod.cleanupCompletedRecoveryResiduals(config, [
        'rec_legacy_completed',
        'rec_active_interrupted',
        'rec_referenced_completed',
      ])
    }
    const legacyRemovedAfterConfirm =
      !fs.existsSync(path.join(oldCompletedDir, 'screen_merged.webm')) &&
      !fs.existsSync(path.join(oldCompletedDir, 'screen_00001.chunk'))
    const interruptedIntact = fs.existsSync(path.join(activeInterruptedDir, 'screen_00001.chunk'))
    const referencedIntact = fs.existsSync(refWebm)

    assertCheck(
      'R03-D / G7 旧已完成残留列清单供勾选清理，默认不擅自删除，未完成与被引用文件强制保护',
      hasLegacy &&
        !hasInterrupted &&
        !hasReferenced &&
        legacyStillBeforeConfirm &&
        Boolean(cleanRes?.ok) &&
        legacyRemovedAfterConfirm &&
        interruptedIntact &&
        referencedIntact,
      `hasLegacy=${hasLegacy}, hasInterrupted=${hasInterrupted}, hasReferenced=${hasReferenced}, stillBeforeConfirm=${legacyStillBeforeConfirm}, removedAfterConfirm=${legacyRemovedAfterConfirm}, interruptedIntact=${interruptedIntact}, referencedIntact=${referencedIntact}`
    )
  }

  const passed = checks.filter(c => c.ok).length
  const failed = checks.length - passed
  console.log(`\n[R03/R07 SUMMARY] passed=${passed}/${checks.length} failed=${failed}`)
  fs.rmSync(workDir, { recursive: true, force: true })
  process.exit(failed === 0 ? 0 : 1)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
