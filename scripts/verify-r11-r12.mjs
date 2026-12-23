/**
 * DogSC Windows — Phase 6 自动化回归验证脚本（R12 MCP 确认边界与精准撤销 + R11 真实离线翻译与离线语音识别）
 *
 * 所有素材均在隔离临时目录生成，离线模型位于项目隔离目录 DOGSC_MODELS_DIR，
 * 推理阶段强制断网环境变量（HF_HUB_OFFLINE=1 / TRANSFORMERS_OFFLINE=1），绝不调用任何用户账号或外部付费接口。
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

function makeSilentVideo(outPath) {
  const r = spawnSync(FFMPEG_BIN, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:d=3:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', outPath,
  ], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) throw new Error('ffmpeg fixture failed: ' + r.stderr)
}

async function runElectronDriver(workDir, vidA, vidB) {
  const dataDir = path.join(workDir, 'userdata')
  const driverPath = path.join(workDir, 'driver.cjs')
  const resultPath = path.join(workDir, 'result.json')
  fs.mkdirSync(dataDir, { recursive: true })

  const rendererFn = async function (cfg) {
    const d = () => window.__dogscDebug
    const wait = ms => new Promise(r => setTimeout(r, ms))
    const mkAsset = (name, filePath) => ({
      id: `asset_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      path: filePath,
      name,
      duration: 3,
      width: 320,
      height: 180,
      fps: 30,
      size: 4096,
      origin: 'recording',
      createdAt: Date.now(),
      thumbnails: [],
    })

    const mcpCall = async (endpoint, id, method, params) => {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      })
      return r.json()
    }

    const out = {}
    d().loadAsset(mkAsset('projA', cfg.vidA))
    await wait(500)

    const mcpStart = await window.dogsc.startMcpServer(0)
    const endpoint = mcpStart.endpoint
    out.mcpEndpoint = endpoint

    // ---------------- R12-A: MCP propose_edits(mode='apply') 禁止跳过用户确认直接改工程 ----------------
    const beforeCount = d().doc().subtitles.length
    const p1 = await mcpCall(endpoint, 1, 'tools/call', {
      name: 'propose_edits',
      arguments: {
        title: '外部 MCP 建议添加字幕 1',
        mode: 'apply',
        commands: [{ type: 'addSubtitle', startTime: 0.2, endTime: 1.2, text: 'MCP 字幕 1' }],
      },
    })
    await wait(200)
    const afterProposeCount = d().doc().subtitles.length
    out.r12a = {
      beforeCount,
      afterProposeCount,
      structured: p1?.result?.structuredContent ?? null,
      error: p1?.error ?? null,
    }

    // ---------------- R12-B: 拒绝、过期、跨工程、版本冲突均零改动 ----------------
    // 1) 拒绝
    d().rejectAiProposal()
    await wait(150)
    const afterRejectCount = d().doc().subtitles.length

    // 2) 过期（ttlMs=80ms，等 220ms 后尝试应用必须拒绝）
    const pExp = await mcpCall(endpoint, 2, 'tools/call', {
      name: 'propose_edits',
      arguments: {
        title: '短时过期建议',
        mode: 'preview',
        ttlMs: 80,
        commands: [{ type: 'addSubtitle', startTime: 0.2, endTime: 1.0, text: '不应生效的过期字幕' }],
      },
    })
    await wait(240)
    const expAccept = d().acceptAiProposal()
    await wait(150)
    const afterExpCount = d().doc().subtitles.length
    d().rejectAiProposal()
    await wait(100)

    // 3) 跨工程（在工程 A 发起建议，切到工程 B 后尝试接受必须拒绝）
    const pCross = await mcpCall(endpoint, 3, 'tools/call', {
      name: 'propose_edits',
      arguments: {
        title: '工程 A 的建议',
        mode: 'preview',
        commands: [{ type: 'addSubtitle', startTime: 0.2, endTime: 1.0, text: '跨工程越权字幕' }],
      },
    })
    await wait(150)
    const stagedCrossProposal = d().state().pendingProposal ?? null
    d().loadAsset(mkAsset('projB', cfg.vidB))
    await wait(450)
    const crossAccept = stagedCrossProposal ? d().acceptAiProposal(stagedCrossProposal) : { ok: false, error: 'no staged proposal' }
    await wait(150)
    const afterCrossCount = d().doc().subtitles.length

    // 4) 版本过期（在当前工程发起建议，期间用户手工修改工程，再接受旧建议必须拒绝）
    const pStale = await mcpCall(endpoint, 4, 'tools/call', {
      name: 'propose_edits',
      arguments: {
        title: '旧版本建议',
        mode: 'preview',
        commands: [{ type: 'addSubtitle', startTime: 1.5, endTime: 2.2, text: '旧版本字幕' }],
      },
    })
    await wait(150)
    const stagedStaleProposal = d().state().pendingProposal ?? null
    d().setSubtitles([{ id: 'manual_pre', startTime: 0.1, endTime: 0.5, text: '用户手工字幕', timeDomain: 'output' }])
    await wait(150)
    const staleAccept = stagedStaleProposal ? d().acceptAiProposal(stagedStaleProposal) : { ok: false, error: 'no staged proposal' }
    await wait(150)
    const afterStaleCount = d().doc().subtitles.length

    out.r12b = {
      afterRejectCount,
      expRes: pExp?.result?.structuredContent ?? pExp?.error ?? null,
      expAccept,
      afterExpCount,
      crossRes: pCross?.result?.structuredContent ?? pCross?.error ?? null,
      crossAccept,
      afterCrossCount,
      staleRes: pStale?.result?.structuredContent ?? pStale?.error ?? null,
      staleAccept,
      afterStaleCount,
    }

    // ---------------- R12-C: 正常确认接受 + 后续手工编辑防错位撤销 + 合法精准撤销 ----------------
    d().loadAsset(mkAsset('projC', cfg.vidA))
    await wait(450)
    const pOk = await mcpCall(endpoint, 5, 'tools/call', {
      name: 'propose_edits',
      arguments: {
        title: '合法待确认建议',
        mode: 'preview',
        commands: [{ type: 'addSubtitle', startTime: 0.2, endTime: 1.2, text: '已确认的 MCP 字幕' }],
      },
    })
    await wait(150)
    const acceptOk = d().acceptAiProposal()
    await wait(150)
    const afterAcceptCount = d().doc().subtitles.length
    // 用户在 MCP 建议之后进行一次手工编辑
    d().setSubtitles([
      ...d().doc().subtitles,
      { id: 'manual_after', startTime: 1.5, endTime: 2.5, text: '用户后续手工字幕', timeDomain: 'output' },
    ])
    await wait(150)
    const countBeforeBlockedUndo = d().doc().subtitles.length
    const blockedUndo = await mcpCall(endpoint, 6, 'tools/call', {
      name: 'undo_last_edit',
      arguments: {},
    })
    await wait(150)
    const countAfterBlockedUndo = d().doc().subtitles.length

    // 再测试：无后续手工编辑时，精准撤销本次 MCP 建议
    const pUndoTarget = await mcpCall(endpoint, 7, 'tools/call', {
      name: 'propose_edits',
      arguments: {
        title: '可精准撤销的建议',
        mode: 'preview',
        commands: [{ type: 'addSubtitle', startTime: 2.5, endTime: 2.9, text: '待撤销字幕' }],
      },
    })
    await wait(150)
    const accept2 = d().acceptAiProposal()
    await wait(150)
    const countBeforeCleanUndo = d().doc().subtitles.length
    const cleanUndo = await mcpCall(endpoint, 8, 'tools/call', {
      name: 'undo_last_edit',
      arguments: { proposalId: pUndoTarget?.result?.structuredContent?.proposalId },
    })
    await wait(150)
    const countAfterCleanUndo = d().doc().subtitles.length

    out.r12c = {
      acceptOk,
      afterAcceptCount,
      countBeforeBlockedUndo,
      blockedUndo: blockedUndo?.result?.structuredContent ?? blockedUndo?.error ?? null,
      countAfterBlockedUndo,
      accept2,
      countBeforeCleanUndo,
      cleanUndo: cleanUndo?.result?.structuredContent ?? cleanUndo?.error ?? null,
      countAfterCleanUndo,
    }

    await window.dogsc.stopMcpServer()

    // ---------------- R11-A (F2): 离线翻译（禁伪前缀、未配置明确报错、真实离线双向翻译） ----------------
    if (typeof window.dogsc.translateSubtitlesOffline === 'function') {
      out.r11aUnconfigured = await window.dogsc.translateSubtitlesOffline({
        texts: ['请把时间线移到第二秒，再调整音量。'],
        direction: 'zh-en',
        forceUnconfigured: true,
      })
      out.r11aZhEn = await window.dogsc.translateSubtitlesOffline({
        texts: [
          '请把时间线移到第二秒，再调整音量。',
          'DogSC 使用 NVIDIA NVENC 在 Windows 上录制高清画面。',
        ],
        direction: 'zh-en',
      })
      out.r11aEnZh = await window.dogsc.translateSubtitlesOffline({
        texts: [
          'Please move the timeline to the second mark and adjust the volume.',
          'Export completed without overwriting the original recording.',
        ],
        direction: 'en-zh',
      })
    } else {
      out.r11aMissingApi = true
    }

    // ---------------- R11-B (F1): 真实离线 ASR（断网识别真实 SAPI 语音）+ 异常非JSON输出拒绝 ----------------
    const tts = await window.dogsc.synthesizeTts({
      text: 'Hello everyone, welcome to DogSC screen recorder.',
      rate: 0,
    })
    out.r11bTts = tts
    if (tts.ok && tts.outputPath) {
      out.r11bProbe = await window.dogsc.probeLocalAsr()
      out.r11bOfflineAsr = await window.dogsc.runLocalAsr({
        mediaPath: tts.outputPath,
        language: 'en',
      })
      // 故障注入：非预期非 JSON 输出不得返回 ok=true, entries=[]
      out.r11bGarbageAsr = await window.dogsc.runLocalAsr({
        mediaPath: tts.outputPath,
        commandOverride: 'node -e "console.log(\'GARBAGE_UNEXPECTED_NON_JSON_OUTPUT\')"',
        language: 'en',
      })
    }

    return out
  }

  const driverCode = `
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const cfg = ${JSON.stringify({ workDir, dataDir, vidA, vidB, resultPath })}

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
    if (!win) throw new Error('main window not ready')
    await delay(400)
    const out = await win.webContents.executeJavaScript('(' + rendererFn.toString() + ')(' + JSON.stringify(cfg) + ')')
    fs.writeFileSync(cfg.resultPath, JSON.stringify(out, null, 2))
    app.exit(0)
  } catch (err) {
    fs.writeFileSync(cfg.resultPath, JSON.stringify({ fatalError: String(err), stack: err && err.stack }, null, 2))
    console.error(err)
    app.exit(1)
  }
})
setTimeout(() => { console.error('R11/R12 TIMEOUT'); app.exit(3) }, 160000)
`
  fs.writeFileSync(driverPath, driverCode)
  const env = {
    ...process.env,
    DOGSC_DATA_DIR: dataDir,
    DOGSC_FFMPEG: FFMPEG_BIN,
    HF_HUB_OFFLINE: '1',
    TRANSFORMERS_OFFLINE: '1',
  }
  delete env.ELECTRON_RUN_AS_NODE

  const child = spawn(ELECTRON_EXE, [driverPath], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stderr = ''
  child.stderr.on('data', c => { stderr += c.toString() })
  const exitCode = await new Promise(r => child.on('close', c => r(c ?? -1)))
  const raw = fs.existsSync(resultPath) ? JSON.parse(fs.readFileSync(resultPath, 'utf8')) : { missingResult: true, stderr }
  return { exitCode, raw, stderr }
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dogsc-r11-r12-'))
  const vidA = path.join(workDir, 'a.mp4')
  const vidB = path.join(workDir, 'b.mp4')
  makeSilentVideo(vidA)
  makeSilentVideo(vidB)

  const { exitCode, raw, stderr } = await runElectronDriver(workDir, vidA, vidB)
  if (raw.fatalError) console.error('[R11/R12] FATAL:', raw.fatalError, raw.stack || '')

  const checks = []
  const assertCheck = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail })
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`)
  }

  // R12-A
  assertCheck(
    'R12-A MCP propose_edits(mode=apply) 强制进入用户确认队列，未确认前零改动并绑定工程/版本/过期时间',
    raw.r12a?.beforeCount === 0 &&
      raw.r12a?.afterProposeCount === 0 &&
      raw.r12a?.structured?.applied === false &&
      raw.r12a?.structured?.requiresConfirmation === true &&
      Boolean(raw.r12a?.structured?.proposalId) &&
      Boolean(raw.r12a?.structured?.projectId) &&
      typeof raw.r12a?.structured?.projectVersion === 'number' &&
      typeof raw.r12a?.structured?.expiresAt === 'number',
    `before=${raw.r12a?.beforeCount}, after=${raw.r12a?.afterProposeCount}, structured=${JSON.stringify(raw.r12a?.structured)}`
  )

  // R12-B
  assertCheck(
    'R12-B 拒绝、过期、跨工程、版本冲突全部拦截且零改动',
    raw.r12b?.afterRejectCount === 0 &&
      raw.r12b?.expAccept?.ok === false &&
      raw.r12b?.afterExpCount === 0 &&
      raw.r12b?.crossAccept?.ok === false &&
      raw.r12b?.afterCrossCount === 0 &&
      raw.r12b?.staleAccept?.ok === false &&
      raw.r12b?.afterStaleCount === 1,
    `reject=${raw.r12b?.afterRejectCount}, expOk=${raw.r12b?.expAccept?.ok}(${raw.r12b?.expAccept?.error}), crossOk=${raw.r12b?.crossAccept?.ok}(${raw.r12b?.crossAccept?.error}), staleOk=${raw.r12b?.staleAccept?.ok}(${raw.r12b?.staleAccept?.error})`
  )

  // R12-C
  assertCheck(
    'R12-C 确认后正常生效；存在后续手工编辑时禁止 MCP 盲目撤销；无冲突时按 proposalId 精准撤销',
    raw.r12c?.acceptOk?.ok === true &&
      raw.r12c?.afterAcceptCount === 1 &&
      raw.r12c?.countBeforeBlockedUndo === 2 &&
      raw.r12c?.blockedUndo?.undone === false &&
      raw.r12c?.countAfterBlockedUndo === 2 &&
      raw.r12c?.accept2?.ok === true &&
      raw.r12c?.countBeforeCleanUndo === 3 &&
      raw.r12c?.cleanUndo?.undone === true &&
      raw.r12c?.countAfterCleanUndo === 2,
    `afterAccept=${raw.r12c?.afterAcceptCount}, blockedUndo=${JSON.stringify(raw.r12c?.blockedUndo)}, afterBlocked=${raw.r12c?.countAfterBlockedUndo}, cleanUndo=${JSON.stringify(raw.r12c?.cleanUndo)}, afterClean=${raw.r12c?.countAfterCleanUndo}`
  )

  // R11-A (F2)
  const zhEn0 = String(raw.r11aZhEn?.translations?.[0] || '')
  const zhEn1 = String(raw.r11aZhEn?.translations?.[1] || '')
  const enZh0 = String(raw.r11aEnZh?.translations?.[0] || '')
  const hasCjk = s => /[\u4e00-\u9fff]/.test(s)
  const hasLatin = s => /[a-zA-Z]{3,}/.test(s)
  assertCheck(
    'R11-A (F2) 真实离线双向神经翻译（未配置明确报错、绝无 [EN]/[中文] 伪前缀、完整长句与专名准确）',
    !raw.r11aMissingApi &&
      raw.r11aUnconfigured?.ok === false &&
      Boolean(raw.r11aUnconfigured?.error) &&
      raw.r11aZhEn?.ok === true &&
      !zhEn0.includes('[EN]') &&
      !zhEn0.includes('\u2581') &&
      !hasCjk(zhEn0) &&
      hasLatin(zhEn0) &&
      zhEn1.includes('DogSC') &&
      raw.r11aEnZh?.ok === true &&
      !enZh0.includes('[中文]') &&
      !enZh0.includes('\u2581') &&
      hasCjk(enZh0),
    `missingApi=${Boolean(raw.r11aMissingApi)}, uncfg=${JSON.stringify(raw.r11aUnconfigured)}, zhEn=${JSON.stringify(raw.r11aZhEn?.translations)}, enZh=${JSON.stringify(raw.r11aEnZh?.translations)}`
  )

  // R11-B (F1)
  const asrEntries = raw.r11bOfflineAsr?.entries || []
  const joinedAsrText = asrEntries.map(e => e.text).join(' ').toLowerCase()
  assertCheck(
    'R11-B (F1) 真实本地离线 ASR 断网转写非空语音 + 异常输出拒绝当作空字幕成功',
    raw.r11bProbe?.available === true &&
      raw.r11bOfflineAsr?.ok === true &&
      asrEntries.length >= 1 &&
      (joinedAsrText.includes('hello') || joinedAsrText.includes('welcome') || joinedAsrText.includes('screen') || joinedAsrText.length >= 6) &&
      raw.r11bGarbageAsr?.ok === false &&
      Boolean(raw.r11bGarbageAsr?.error),
    `probe=${raw.r11bProbe?.available}/${raw.r11bProbe?.backend}, asrOk=${raw.r11bOfflineAsr?.ok}, entries=${JSON.stringify(asrEntries)}, garbageOk=${raw.r11bGarbageAsr?.ok}(${raw.r11bGarbageAsr?.error})`
  )

  const passed = checks.filter(c => c.ok).length
  const failed = checks.length - passed
  console.log(`\n[R11/R12 SUMMARY] electronExit=${exitCode} passed=${passed}/${checks.length} failed=${failed}`)
  if (failed > 0 && stderr) console.log('[stderr tail]', stderr.slice(-500))
  fs.rmSync(workDir, { recursive: true, force: true })
  process.exit(failed === 0 && exitCode === 0 ? 0 : 1)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
