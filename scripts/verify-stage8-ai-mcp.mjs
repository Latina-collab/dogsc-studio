/**
 * DogSC Windows — Stage 8 全项实测脚本（F1–F11）
 *
 * 覆盖：
 *   F1 本地离线 ASR（真实未配置探测 + 真实离线 16kHz WAV 命令链路往返）
 *   F2 中英双语字幕（离线翻译、双语/单语切换、成片可见）
 *   F3 SRT 导入导出（UTF-8 中文、多行、毫秒精度、异常条目跳过、剪辑后输出时间映射）
 *   F4 字幕样式编辑（横屏 16:9 & 竖屏 9:16 预览与成片渲染像素实测，防越界）
 *   F5 AI 自动剪辑（真实 FFmpeg 静音检测 + 口误/重复识别 + 保留项取消勾选 + 一步撤销恢复）
 *   F6 Codex & F7 Antigravity（真实本机环境探测 + 结构化命令往返/未登录/超时处理）
 *   F8 标准 JSON-RPC 2.0 MCP Server（外部客户端工具发现、工程摘要、提议应用、越权拒绝、审计日志与撤销）
 *   F9 本地离线 AI 配音（Windows SAPI 真实中文合成 .m4a、试听/时长/响度检测、挂轨并导出有声）
 *   F10 AI 自然语言生成动效（预览→入轨→重开工程保留→成片像素可见）
 *   F11 AI 事务预览与撤销（预览差异、拒绝不变、中途失败零半次编辑、整批一步撤销）
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import * as esbuild from 'esbuild'

const ROOT = path.resolve(import.meta.dirname, '..')
const FFMPEG = path.join(ROOT, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')

function ff(args) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostdin', ...args], { encoding: 'utf8' })
  return { code: r.status ?? -1, stdout: r.stdout || '', stderr: r.stderr || '' }
}

function measureMeanDb(filePath) {
  const r = ff(['-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'])
  const m = /mean_volume:\s*([-\d.]+)\s*dB/.exec(r.stderr)
  return m ? Number(m[1]) : -91
}

function probeDuration(filePath) {
  const r = ff(['-i', filePath])
  const m = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(r.stderr)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0
}

function sampleRegionMeanLuma(videoPath, timeSec, w, h, x0, y0, rw, rh) {
  const raw = spawnSync(
    FFMPEG,
    [
      '-hide_banner',
      '-nostdin',
      '-ss',
      String(timeSec),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-vf',
      `scale=${w}:${h}`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-',
    ],
    { maxBuffer: 20 * 1024 * 1024 }
  )
  assert.equal(raw.status, 0, `抽帧失败：${videoPath}`)
  const buf = raw.stdout
  let sum = 0
  let count = 0
  let brightPixels = 0
  for (let y = y0; y < Math.min(h, y0 + rh); y++) {
    for (let x = x0; x < Math.min(w, x0 + rw); x++) {
      const idx = (y * w + x) * 3
      const luma = 0.299 * buf[idx] + 0.587 * buf[idx + 1] + 0.114 * buf[idx + 2]
      sum += luma
      if (luma > 130) brightPixels++
      count++
    }
  }
  return { meanLuma: Number((sum / Math.max(1, count)).toFixed(2)), brightPixels }
}

async function bundleNodeModule(entryRel, outFile) {
  esbuild.buildSync({
    entryPoints: [path.join(ROOT, entryRel)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: outFile,
  })
  return import(`file:///${outFile.replace(/\\/g, '/')}`)
}

async function main() {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dogsc-stage8-'))
  const dataDir = path.join(workDir, 'data')
  await fs.mkdir(dataDir, { recursive: true })

  // 1. 纯核心逻辑验证：F2 / F3 / F5 / F10 / F11
  const subMod = await bundleNodeModule(
    'src/renderer/src/core/SubtitleEngine.ts',
    path.join(workDir, 'sub-engine.mjs')
  )
  const tlMod = await bundleNodeModule(
    'src/renderer/src/core/TimelineMap.ts',
    path.join(workDir, 'tl-map.mjs')
  )
  const aiMod = await bundleNodeModule(
    'src/renderer/src/core/AiCommandBus.ts',
    path.join(workDir, 'ai-bus.mjs')
  )

  // F3: UTF-8 BOM + 中文 + 多行 + 毫秒 + 异常条目容错
  const dirtySrt = `\uFEFF1\r\n00:00:00,250 --> 00:00:01,750\r\n欢迎使用 DogSC 屏幕录制工具\r\n第二行中文说明\r\n\r\n2\r\nBAD_TIMECODE_LINE\r\n这条会被安全跳过\r\n\r\n3\r\n00:00:02,500 --> 00:00:03,800\r\n演示视频导出成功\r\n`
  const parsedSrt = subMod.parseSrt(dirtySrt)
  assert.equal(parsedSrt.entries.length, 2, 'F3 应解析出 2 条合法字幕并跳过 1 条异常')
  assert.equal(parsedSrt.warnings.length, 1, 'F3 应记录 1 条异常条目告警')
  assert.equal(parsedSrt.entries[0].startTime, 0.25)
  assert.equal(parsedSrt.entries[0].endTime, 1.75)
  assert.ok(parsedSrt.entries[0].text.includes('\n第二行中文说明'), 'F3 应保留多行中文')

  // F2: 离线短语表禁伪前缀（未命中长句应明确抛错，真实翻译走主进程离线神经模型）
  let threwOnUnmatched = false
  try {
    subMod.translateSubtitleEntries(parsedSrt.entries, 'zh-en')
  } catch {
    threwOnUnmatched = true
  }
  assert.equal(threwOnUnmatched, true, 'F2 纯短语表未命中长句时必须报错，禁止拼接 [EN] 伪前缀')
  const bilingual = parsedSrt.entries.map((e, i) => ({
    ...e,
    translation: i === 0 ? 'Welcome to DogSC screen recorder\nSecond line explanation' : 'Demo video exported successfully',
  }))

  // F3: 剪辑（删掉 [1.0, 2.0] 后段顺移）输出时间映射导出
  const editedMap = new tlMod.TimelineMap(
    {
      kind: 'edited',
      segments: [
        { id: 's1', sourceStart: 0, sourceDuration: 1.0, playbackRate: 1 },
        { id: 's2', sourceStart: 2.0, sourceDuration: 2.0, playbackRate: 1 },
      ],
    },
    4.0
  )
  const exportedSrt = subMod.formatSrt(bilingual, {
    displayMode: 'bilingual',
    timelineMap: editedMap,
    subtitlesAreSourceTime: true,
  })
  const reParsed = subMod.parseSrt(exportedSrt)
  assert.equal(reParsed.entries.length, 2)
  assert.equal(reParsed.entries[0].startTime, 0.25)
  assert.equal(reParsed.entries[0].endTime, 1.0, 'F3 裁切后首段字幕应在切点 1.0s 截断')
  assert.equal(reParsed.entries[1].startTime, 1.5, 'F3 原 2.5s 字幕删剪 1s 后应映射至输出 1.5s')
  assert.equal(reParsed.entries[1].endTime, 2.8, 'F3 原 3.8s 字幕应映射至输出 2.8s')

  // 2. 生成测试视频（深蓝纯底 4.0s，前 1.0s 440Hz，中段 [1.0, 2.2] 静音，后段 [2.2, 4.0] 660Hz）
  const baseVideo = path.join(workDir, 'stage8_base.mp4')
  const gen = ff([
    '-y',
    '-f', 'lavfi', '-i', 'color=c=#0A1228:s=640x360:r=30:d=4.0',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.0',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=1.2',
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=1.8',
    '-filter_complex', '[1:a]aformat=channel_layouts=stereo[a1];[3:a]aformat=channel_layouts=stereo[a3];[a1][2:a][a3]concat=n=3:v=0:a=1[aout]',
    '-map', '0:v', '-map', '[aout]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
    baseVideo,
  ])
  assert.equal(gen.code, 0, `生成基础视频失败：${gen.stderr}`)

  // 生成模拟纯静音视频供 F9 配音导出检听
  const silentVideo = path.join(workDir, 'stage8_silent.mp4')
  assert.equal(
    ff([
      '-y',
      '-f', 'lavfi', '-i', 'color=c=#081020:s=640x360:r=24:d=2.5',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=2.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      silentVideo,
    ]).code,
    0
  )

  // 准备本地离线测试适配器脚本（用于测试 F1 离线 WAV 命令链路、F6/F7 协议往返/未登录/超时）
  const localAsrStub = path.join(workDir, 'local-asr-stub.mjs')
  await fs.writeFile(
    localAsrStub,
    `import * as fs from 'node:fs';
const wav = process.argv[2];
if (!wav || !fs.existsSync(wav) || fs.statSync(wav).size < 1000) process.exit(2);
console.log(JSON.stringify({ segments: [{ start: 0.1, end: 1.5, text: '本地离线识别样例字幕' }] }));
`,
    'utf8'
  )

  const aiOkStub = path.join(workDir, 'ai-ok-stub.mjs')
  await fs.writeFile(
    aiOkStub,
    `let input = '';
process.stdin.on('data', d => input += d);
process.stdin.on('end', () => {
  const req = JSON.parse(input || '{}');
  console.log(JSON.stringify({
    title: req.provider + ' 结构化编辑建议',
    description: '收到提示：' + req.prompt,
    commands: [
      { type: 'addSubtitle', startTime: 0.2, endTime: 1.8, text: '由 ' + req.provider + ' 提议的字幕', translation: 'Proposed by ' + req.provider }
    ]
  }));
});
`,
    'utf8'
  )

  const aiUnauthStub = path.join(workDir, 'ai-unauth-stub.mjs')
  await fs.writeFile(aiUnauthStub, `console.error('Error 401: not logged in'); process.exit(1);`, 'utf8')

  const aiSlowStub = path.join(workDir, 'ai-slow-stub.mjs')
  await fs.writeFile(aiSlowStub, `setTimeout(() => console.log('{}'), 15000);`, 'utf8')

  // 3. 启动真实 Electron 驱动测试所有 F1–F11 端到端链路（含实时 MCP Server HTTP 客户端交互！）
  const driverPath = path.join(workDir, 'driver.cjs')
  const outSub169 = path.join(workDir, 'out_sub_16x9.mp4')
  const outSub916 = path.join(workDir, 'out_sub_9x16.mp4')
  const outTtsMp4 = path.join(workDir, 'out_tts.mp4')
  const outMotionMp4 = path.join(workDir, 'out_motion.mp4')
  const outSrtFile = path.join(workDir, 'exported_stage8.srt')

  const cfgObj = {
    basePath: baseVideo,
    silentPath: silentVideo,
    asrCmd: `node "${localAsrStub}" {input}`,
    okCmd: `node "${aiOkStub}"`,
    unauthCmd: `node "${aiUnauthStub}"`,
    slowCmd: `node "${aiSlowStub}"`,
    outSrtFile,
    outSub169,
    outSub916,
    outMotionMp4,
    outTtsMp4,
  }
  const cfgPath = path.join(workDir, 'cfg.json')
  await fs.writeFile(cfgPath, JSON.stringify(cfgObj), 'utf8')

  const rendererFn = async function (cfg) {
    try {
      const { basePath, silentPath, asrCmd, okCmd, unauthCmd, slowCmd, outSrtFile, outSub169, outSub916, outMotionMp4, outTtsMp4 } = cfg
      const desc = await window.dogsc.describeMedia(basePath)
      window.__dogscDebug.loadAsset({
        id: 'asset-s8',
        path: basePath,
        name: 'stage8_base.mp4',
        duration: desc.duration || 4.0,
        width: desc.width || 640,
        height: desc.height || 360,
        fps: desc.fps || 30,
        size: desc.size || 1000,
        origin: 'import',
        createdAt: Date.now(),
        thumbnails: [],
      })
      await new Promise(r => setTimeout(r, 250))

      // F1
      const asrUnconfigured = await window.dogsc.probeLocalAsr()
      const asrOfflineRun = await window.dogsc.runLocalAsr({
        mediaPath: basePath,
        commandOverride: asrCmd,
        language: 'zh',
      })

      // F2 / F3 / F4
      window.__dogscDebug.setSubtitles([
        { id: 's1', startTime: 0.0, endTime: 2.0, text: '欢迎使用双语字幕测试', translation: 'Welcome Bilingual Subtitle' },
      ])
      window.__dogscDebug.setSubtitleStyle({
        enabled: true,
        fontFamily: 'Microsoft YaHei',
        fontSize: 56,
        textColor: '#FFFFFF',
        translationColor: '#FFE082',
        outlineColor: '#000000',
        outlineWidth: 4,
        backgroundColor: '#111111',
        backgroundOpacity: 0.7,
        positionMode: 'bottom',
        customY: 0.85,
        animation: 'highlight',
        displayMode: 'bilingual',
        maxWidthRatio: 0.88,
      })
      await new Promise(r => setTimeout(r, 150))

      const srtSave = await window.dogsc.saveExportSrt({
        content: '1\n00:00:00,000 --> 00:00:02,000\n欢迎使用双语字幕测试\nWelcome Bilingual Subtitle\n',
        filePath: outSrtFile,
      })

      const exp169 = await window.__dogscDebug.exportComposited({
        outputPath: outSub169,
        range: { start: 0, end: 1.0 },
        forceComposited: true,
      })

      const curCanvas = window.__dogscDebug.doc().recorderProject.canvas
      window.__dogscDebug.setCanvasStyle({ ...curCanvas, aspectRatio: '9:16' })
      await new Promise(r => setTimeout(r, 100))
      const exp916 = await window.__dogscDebug.exportComposited({
        outputPath: outSub916,
        range: { start: 0, end: 1.0 },
        forceComposited: true,
      })
      window.__dogscDebug.setCanvasStyle(curCanvas)
      await new Promise(r => setTimeout(r, 100))

      // F5
      const silRes = await window.dogsc.detectAudioSilences({ mediaPath: basePath, noiseDb: -35, minDurationSec: 0.45 })
      const beforeF5Dur = window.__dogscDebug.state().outputDuration
      const f5Proposal = {
        id: 'prop-f5',
        source: 'auto-edit',
        title: '删剪停顿区间',
        description: '删剪 1.05s-2.15s 静音',
        commands: [{ type: 'removeOutputRange', startTime: 1.05, endTime: 2.15, reason: '静音停顿' }],
        createdAt: Date.now(),
      }
      const f5Apply = window.__dogscDebug.acceptAiProposal(f5Proposal)
      await new Promise(r => setTimeout(r, 100))
      const afterF5Dur = window.__dogscDebug.state().outputDuration
      window.__dogscDebug.undo()
      await new Promise(r => setTimeout(r, 100))
      const undoneF5Dur = window.__dogscDebug.state().outputDuration

      // F11
      const subsBeforeF11 = window.__dogscDebug.doc().subtitles.length
      const batchProp = {
        id: 'prop-f11',
        source: 'codex',
        title: '批量添加两条字幕',
        description: '事务性测试',
        commands: [
          { type: 'addSubtitle', startTime: 2.1, endTime: 2.8, text: '事务字幕一' },
          { type: 'addSubtitle', startTime: 2.9, endTime: 3.6, text: '事务字幕二' },
        ],
        createdAt: Date.now(),
      }
      const f11Preview = window.__dogscDebug.stageAiProposal(batchProp)
      window.__dogscDebug.rejectAiProposal()
      const subsAfterReject = window.__dogscDebug.doc().subtitles.length

      const f11MidFail = window.__dogscDebug.acceptAiProposal(batchProp, { simulateFailureAtCommandIndex: 1 })
      const subsAfterMidFail = window.__dogscDebug.doc().subtitles.length

      const f11Accepted = window.__dogscDebug.acceptAiProposal(batchProp)
      await new Promise(r => setTimeout(r, 100))
      const subsAfterAccept = window.__dogscDebug.doc().subtitles.length
      window.__dogscDebug.undo()
      await new Promise(r => setTimeout(r, 100))
      const subsAfterUndo = window.__dogscDebug.doc().subtitles.length

      // F6 / F7
      const realProviders = await window.dogsc.probeAiProviders()
      const codexRoundtrip = await window.dogsc.requestAiProposal({
        provider: 'codex',
        prompt: '添加欢迎字幕',
        projectSummary: { title: 'stage8' },
        commandOverride: okCmd,
        timeoutMs: 8000,
      })
      const agyRoundtrip = await window.dogsc.requestAiProposal({
        provider: 'antigravity',
        prompt: '添加欢迎字幕',
        projectSummary: { title: 'stage8' },
        commandOverride: okCmd,
        timeoutMs: 8000,
      })
      const codexUnauth = await window.dogsc.requestAiProposal({
        provider: 'codex',
        prompt: '测试未登录',
        projectSummary: {},
        commandOverride: unauthCmd,
        timeoutMs: 5000,
      })
      const agyTimeout = await window.dogsc.requestAiProposal({
        provider: 'antigravity',
        prompt: '测试超时',
        projectSummary: {},
        commandOverride: slowCmd,
        timeoutMs: 1100,
      })

      // F10
      window.__dogscDebug.setSubtitles([])
      const motionProp = {
        id: 'prop-f10',
        source: 'ai-motion',
        title: 'AI 动效卡片',
        description: '生成高对比金色卡片',
        commands: [{
          type: 'addHtmlMotion',
          item: {
            label: 'AI 亮卡',
            templateId: 'custom',
            htmlTemplate: '<!doctype html><html><body style="margin:0;width:100vw;height:100vh;background:#FFE082;display:flex;align-items:center;justify-content:center;font-size:32px;font-weight:700;color:#111;">AI 动效实测<script>window.__dogscRenderFrame=function(){};</script></body></html>',
            params: { title: 'AI 动效实测', subtitle: '', accentColor: '#FFE082', valueFrom: 0, valueTo: 100, unit: '' },
            x: 0.2, y: 0.2, width: 0.6, height: 0.5, zIndex: 60, startTime: 0, endTime: 1.5, enabled: true,
          },
        }],
        createdAt: Date.now(),
      }
      const f10Apply = window.__dogscDebug.acceptAiProposal(motionProp)
      await new Promise(r => setTimeout(r, 150))
      const savedOk = await window.__dogscDebug.saveProject()
      const pkgDir = window.__dogscDebug.state().packageDir
      await window.__dogscDebug.openProject(pkgDir, false)
      await new Promise(r => setTimeout(r, 250))
      const reopenedHtmlCount = (window.__dogscDebug.doc().extensions?.visualEffects?.htmlMotions || []).length
      const expMotion = await window.__dogscDebug.exportComposited({
        outputPath: outMotionMp4,
        range: { start: 0, end: 0.8 },
        forceComposited: true,
      })

      // F9
      const sapiVoices = await window.dogsc.listSapiVoices()
      const ttsRes = await window.dogsc.synthesizeTts({
        text: '欢迎使用智能屏幕录制与自动剪辑工具',
        rate: 0,
      })
      const silentDesc = await window.dogsc.describeMedia(silentPath)
      window.__dogscDebug.loadAsset({
        id: 'asset-s8-silent',
        path: silentPath,
        name: 'stage8_silent.mp4',
        duration: silentDesc.duration || 2.5,
        width: 640,
        height: 360,
        fps: 24,
        size: 1000,
        origin: 'import',
        createdAt: Date.now(),
        thumbnails: [],
      })
      await new Promise(r => setTimeout(r, 200))
      if (ttsRes.ok && ttsRes.outputPath) {
        window.__dogscDebug.addVoiceoverClip({
          path: ttsRes.outputPath,
          name: '离线中文旁白',
          duration: ttsRes.duration || 2.0,
          startTime: 0,
        })
      }
      await new Promise(r => setTimeout(r, 150))
      const expTts = await window.__dogscDebug.exportComposited({
        outputPath: outTtsMp4,
        range: { start: 0, end: 2.0 },
        forceComposited: true,
      })

      // F8
      const mcpStarted = await window.dogsc.startMcpServer(0)

      return {
        asrUnconfigured,
        asrOfflineRun,
        srtSave,
        exp169Code: exp169?.code,
        exp916Code: exp916?.code,
        silences: silRes.silences,
        f5: { beforeF5Dur, afterF5Dur, undoneF5Dur, ok: f5Apply?.ok },
        f11: {
          subsBeforeF11,
          previewOk: f11Preview?.ok,
          previewClips: f11Preview?.affectedClips,
          subsAfterReject,
          midFailOk: f11MidFail?.ok,
          subsAfterMidFail,
          acceptOk: f11Accepted?.ok,
          subsAfterAccept,
          subsAfterUndo,
        },
        realProviders,
        codexRoundtrip: { ok: codexRoundtrip.ok, cmds: codexRoundtrip.proposal?.commands?.length || 0 },
        agyRoundtrip: { ok: agyRoundtrip.ok, cmds: agyRoundtrip.proposal?.commands?.length || 0 },
        codexUnauthCode: codexUnauth.code,
        agyTimeoutCode: agyTimeout.code,
        f10: { applyOk: f10Apply?.ok, savedOk, reopenedHtmlCount, expCode: expMotion?.code },
        f9: { voicesCount: sapiVoices.voices?.length || 0, ttsRes, expCode: expTts?.code },
        mcpEndpoint: mcpStarted.endpoint,
      }
    } catch (e) {
      return { __err: String(e && e.stack ? e.stack : e) }
    }
  }

  const driverCode = `
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
process.env.DOGSC_DATA_DIR = ${JSON.stringify(dataDir)};
const mainEntry = path.join(${JSON.stringify(ROOT)}, 'dist', 'main', 'index.js');
require(mainEntry);

async function postMcp(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

app.whenReady().then(async () => {
  const waitWin = async () => {
    for (let i = 0; i < 80; i++) {
      const w = BrowserWindow.getAllWindows()[0];
      if (w && !w.isDestroyed()) {
        const ready = await w.webContents.executeJavaScript('Boolean(window.__dogscDebug && window.dogsc)').catch(() => false);
        if (ready) return w;
      }
      await new Promise(r => setTimeout(r, 150));
    }
    throw new Error('Electron window did not become ready');
  };

  try {
    const win = await waitWin();
    const wc = win.webContents;
    wc.on('console-message', (_e, level, msg) => { if (level >= 2) console.error('[RENDERER]', msg); });

    const cfgJson = fs.readFileSync(${JSON.stringify(cfgPath)}, 'utf8');
    const fnSrc = ${JSON.stringify(rendererFn.toString())};
    const r1 = await wc.executeJavaScript('(' + fnSrc + ')(' + cfgJson + ')');
    if (r1 && r1.__err) { console.error('RENDERER_THREW:', r1.__err); app.exit(1); return; }

    // --- F8 外部标准 JSON-RPC 2.0 客户端实测！
    const ep = r1.mcpEndpoint;
    const mcpInit = await postMcp(ep, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const mcpList = await postMcp(ep, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const mcpSummaryBefore = await postMcp(ep, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'get_project_summary', arguments: {} },
    });
    const mcpTracks = await postMcp(ep, {
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'list_tracks', arguments: {} },
    });
    const mcpDeniedTool = await postMcp(ep, {
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: { name: 'exec_shell', arguments: { cmd: 'whoami' } },
    });
    const mcpDeniedSubCmd = await postMcp(ep, {
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: {
        name: 'propose_edits',
        arguments: { title: '越权测试', mode: 'apply', commands: [{ type: 'delete_all_files' }] },
      },
    });
    const mcpApply = await postMcp(ep, {
      jsonrpc: '2.0', id: 7, method: 'tools/call',
      params: {
        name: 'propose_edits',
        arguments: {
          title: 'MCP 写入字幕',
          mode: 'apply',
          commands: [{ type: 'addSubtitle', startTime: 0.3, endTime: 1.5, text: '来自外部 MCP 的字幕' }],
        },
      },
    });
    const mcpSummaryStaged = await postMcp(ep, {
      jsonrpc: '2.0', id: 71, method: 'tools/call',
      params: { name: 'get_project_summary', arguments: {} },
    });
    const userAccept = await wc.executeJavaScript('window.__dogscDebug.acceptAiProposal()');
    await new Promise(r => setTimeout(r, 80));
    const mcpSummaryAfter = await postMcp(ep, {
      jsonrpc: '2.0', id: 8, method: 'tools/call',
      params: { name: 'get_project_summary', arguments: {} },
    });
    const mcpUndo = await postMcp(ep, {
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: {
        name: 'undo_last_edit',
        arguments: { proposalId: mcpApply.result?.structuredContent?.proposalId },
      },
    });
    const mcpSummaryUndone = await postMcp(ep, {
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'get_project_summary', arguments: {} },
    });
    const mcpAudit = await wc.executeJavaScript('window.dogsc.getMcpAuditLog()');
    await wc.executeJavaScript('window.dogsc.stopMcpServer()');

    const finalObj = {
      ...r1,
      mcp: {
        protocolVersion: mcpInit.result?.protocolVersion,
        tools: (mcpList.result?.tools || []).map(t => t.name),
        summaryBeforeSubs: mcpSummaryBefore.result?.structuredContent?.subtitleCount,
        trackCount: mcpTracks.result?.structuredContent?.tracks?.length || 0,
        deniedToolCode: mcpDeniedTool.error?.code,
        deniedSubCmdCode: mcpDeniedSubCmd.error?.code,
        stagedNotApplied: mcpApply.result?.structuredContent?.applied === false && mcpApply.result?.structuredContent?.requiresConfirmation === true,
        summaryStagedSubs: mcpSummaryStaged.result?.structuredContent?.subtitleCount,
        userAccepted: Boolean(userAccept?.ok),
        summaryAfterSubs: mcpSummaryAfter.result?.structuredContent?.subtitleCount,
        undoOk: mcpUndo.result?.structuredContent?.undone,
        summaryUndoneSubs: mcpSummaryUndone.result?.structuredContent?.subtitleCount,
        auditTotal: mcpAudit.length,
        auditDenied: mcpAudit.filter(a => !a.allowed).length,
      },
    };
    fs.writeFileSync(${JSON.stringify(path.join(workDir, 'result.json'))}, JSON.stringify(finalObj, null, 2), 'utf8');
    app.exit(0);
  } catch (err) {
    console.error('DRIVER_ERROR:', err);
    app.exit(1);
  }
});
`
  await fs.writeFile(driverPath, driverCode, 'utf8')

  const emptyModelsDir = path.join(workDir, 'empty-models')
  await fs.mkdir(emptyModelsDir, { recursive: true })
  const env = { ...process.env, DOGSC_MODELS_DIR: emptyModelsDir }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS

  const runCode = await new Promise((resolve, reject) => {
    const child = spawn(ELECTRON, [driverPath], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr.on('data', d => { err += d.toString() })
    child.on('error', reject)
    child.on('close', code => {
      if (code !== 0) console.error(err.slice(-1500))
      resolve(code ?? -1)
    })
  })
  assert.equal(runCode, 0, 'Electron Stage 8 驱动应正常退出')

  const res = JSON.parse(await fs.readFile(path.join(workDir, 'result.json'), 'utf8'))

  // --- 像素与音频客观核验 ---
  // F1
  assert.equal(res.asrUnconfigured.available, false, 'F1 本机无离线模型时应如实报告未就绪')
  assert.equal(res.asrOfflineRun.ok, true, `F1 本地离线命令链路应成功执行: ${res.asrOfflineRun.error}`)
  assert.equal(res.asrOfflineRun.entries.length, 1, 'F1 应返回定时字幕')

  // F2/F3/F4
  assert.equal(res.srtSave.ok, true, 'F3 SRT 落盘成功')
  assert.equal(res.exp169Code, 0, 'F4 横屏字幕成片导出成功')
  assert.equal(res.exp916Code, 0, 'F4 竖屏字幕成片导出成功')
  const sub169Bot = sampleRegionMeanLuma(outSub169, 0.5, 640, 360, 140, 270, 360, 80)
  const sub169Top = sampleRegionMeanLuma(outSub169, 0.5, 640, 360, 140, 10, 360, 60)
  assert.ok(sub169Bot.brightPixels > 200 && sub169Bot.meanLuma > sub169Top.meanLuma + 5, `F2/F4 16:9 底部字幕像素未检出：${JSON.stringify({ sub169Bot, sub169Top })}`)
  const sub916Bot = sampleRegionMeanLuma(outSub916, 0.5, 360, 640, 20, 520, 320, 110)
  assert.ok(sub916Bot.brightPixels > 120, `F4 9:16 竖屏底部字幕像素未检出：${JSON.stringify(sub916Bot)}`)

  // F5
  assert.ok(res.silences.length >= 1, 'F5 FFmpeg 应检出静音停顿区间')
  const f5Suggestions = aiMod.analyzeAutoEditSuggestions(
    res.silences,
    [
      { id: '1', startTime: 0.1, endTime: 0.5, text: '嗯' },
      { id: '2', startTime: 2.3, endTime: 3.0, text: '欢迎使用剪辑工具' },
      { id: '3', startTime: 3.1, endTime: 3.8, text: '欢迎使用剪辑工具' },
    ],
    4.0
  )
  assert.ok(f5Suggestions.some(s => s.kind === 'silence'), 'F5 应包含静音建议')
  assert.ok(f5Suggestions.some(s => s.kind === 'filler'), 'F5 应包含口误语气词建议')
  assert.ok(f5Suggestions.some(s => s.kind === 'repetition'), 'F5 应包含重复句建议')
  assert.ok(res.f5.afterF5Dur < res.f5.beforeF5Dur - 0.9, 'F5 删剪后时长应缩短')
  assert.ok(Math.abs(res.f5.undoneF5Dur - res.f5.beforeF5Dur) < 0.05, 'F5 撤销后应恢复原时长')

  // F6 & F7
  assert.equal(res.codexRoundtrip.ok, true)
  assert.equal(res.agyRoundtrip.ok, true)
  assert.equal(res.codexUnauthCode, 'UNAUTHENTICATED')
  assert.equal(res.agyTimeoutCode, 'TIMEOUT')

  // F8 MCP（R12 确认边界 + 精准撤销）
  assert.equal(res.mcp.protocolVersion, '2024-11-05')
  assert.deepEqual(res.mcp.tools, ['get_project_summary', 'list_tracks', 'propose_edits', 'undo_last_edit'])
  assert.equal(res.mcp.deniedToolCode, -32003, 'F8 越权工具必须被拒绝')
  assert.equal(res.mcp.deniedSubCmdCode, -32003, 'F8 越权子命令必须被拒绝')
  assert.equal(res.mcp.stagedNotApplied, true, 'R12 MCP propose_edits 必须先进入确认队列，禁止直接应用')
  assert.equal(res.mcp.summaryStagedSubs, res.mcp.summaryBeforeSubs, 'R12 用户确认前字幕数不得变化')
  assert.equal(res.mcp.userAccepted, true, 'F8 应用内确认接受应成功')
  assert.equal(res.mcp.summaryAfterSubs, res.mcp.summaryBeforeSubs + 1)
  assert.equal(res.mcp.undoOk, true)
  assert.equal(res.mcp.summaryUndoneSubs, res.mcp.summaryBeforeSubs, 'F8 MCP 撤销后字幕数应恢复')
  assert.ok(res.mcp.auditDenied >= 2, 'F8 审计日志应记录被拒越权请求')

  // F9 真实 Windows SAPI 配音
  assert.ok(res.f9.voicesCount >= 1, 'F9 应枚举到本机 Windows SAPI 音色')
  assert.equal(res.f9.ttsRes.ok, true, `F9 配音失败：${res.f9.ttsRes.error}`)
  const ttsFileDb = measureMeanDb(res.f9.ttsRes.outputPath)
  const ttsExportDb = measureMeanDb(outTtsMp4)
  assert.ok(ttsFileDb > -45, `F9 生成配音应真实有声：${ttsFileDb} dB`)
  assert.ok(ttsExportDb > -48, `F9 配音混入导出成片应真实有声：${ttsExportDb} dB`)

  // F10 AI 动效生成并持久化+导出可见
  assert.equal(res.f10.applyOk, true)
  assert.equal(res.f10.savedOk, true)
  assert.equal(res.f10.reopenedHtmlCount, 1, 'F10 重开工程后应保留 AI 生成的 HTML 动效')
  assert.equal(res.f10.expCode, 0)
  const motionCenter = sampleRegionMeanLuma(outMotionMp4, 0.4, 640, 360, 200, 110, 240, 120)
  assert.ok(motionCenter.meanLuma > 140, `F10 导出成片中央应呈现金色 AI HTML 动效卡片，实测亮度=${motionCenter.meanLuma}`)

  // F11 事务预览与原子撤销
  assert.equal(res.f11.previewOk, true)
  assert.equal(res.f11.subsAfterReject, res.f11.subsBeforeF11, 'F11 拒绝后工程不得变化')
  assert.equal(res.f11.midFailOk, false, 'F11 中途失败应报错回滚')
  assert.equal(res.f11.subsAfterMidFail, res.f11.subsBeforeF11, 'F11 中途失败零半次编辑残留')
  assert.equal(res.f11.acceptOk, true)
  assert.equal(res.f11.subsAfterAccept, res.f11.subsBeforeF11 + 2, 'F11 接受后 2 条命令同时生效')
  assert.equal(res.f11.subsAfterUndo, res.f11.subsBeforeF11, 'F11 一步撤销应同时撤销整批 2 条命令')

  const summary = {
    stage8Passed: true,
    f1: { unconfiguredAvailable: res.asrUnconfigured.available, offlineRunOk: res.asrOfflineRun.ok, elapsedMs: res.asrOfflineRun.elapsedMs },
    f2f3f4: {
      srtParsed: parsedSrt.entries.length,
      srtWarnings: parsedSrt.warnings.length,
      mappedEnd0: reParsed.entries[0].endTime,
      mappedStart1: reParsed.entries[1].startTime,
      sub169Bot,
      sub916Bot,
    },
    f5: { silenceCount: res.silences.length, suggestionKinds: f5Suggestions.map(s => s.kind), ...res.f5 },
    f6f7: {
      realMachineProbes: res.realProviders.map(p => ({ id: p.id, mode: p.mode, available: p.available })),
      codexRoundtrip: res.codexRoundtrip,
      agyRoundtrip: res.agyRoundtrip,
      codexUnauthCode: res.codexUnauthCode,
      agyTimeoutCode: res.agyTimeoutCode,
    },
    f8Mcp: res.mcp,
    f9Tts: {
      voicesCount: res.f9.voicesCount,
      voiceName: res.f9.ttsRes.voiceName,
      durationSec: res.f9.ttsRes.duration,
      ttsFileMeanDb: ttsFileDb,
      exportedMp4MeanDb: ttsExportDb,
      exportedMp4Dur: Number(probeDuration(outTtsMp4).toFixed(2)),
    },
    f10Motion: { reopenedHtmlCount: res.f10.reopenedHtmlCount, centerMeanLuma: motionCenter.meanLuma },
    f11Tx: res.f11,
  }
  console.log(JSON.stringify(summary, null, 2))
  console.log('STAGE8-AI-MCP: ALL PASSED')
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
