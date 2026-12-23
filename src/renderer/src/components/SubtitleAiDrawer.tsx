/**
 * DogSC Windows — 字幕与 AI 助手工作台（F1–F11）
 */
import { useEffect, useState, useRef } from 'react'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Divider,
  Drawer,
  Input,
  InputNumber,
  Select,
  Slider,
  Space,
  Switch,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd'
import type { ExportRangeSpec } from '../../../export-options'
import type { SerializedSubtitleEntry } from '../../../project-types'
import {
  analyzeAutoEditSuggestions,
  buildAutoEditProposal,
  generateAiMotionFromPrompt,
  type AiEditProposal,
  type AiProposalPreviewResult,
  type AutoEditSuggestion,
} from '../core/AiCommandBus'
import {
  formatSrt,
  parseSrt,
  resolveSubtitlesForOutput,
  type SubtitleAnimationKind,
  type SubtitleDisplayMode,
  type SubtitlePositionMode,
  type SubtitleStyleConfig,
} from '../core/SubtitleEngine'
import type { TimelineMap } from '../core/TimelineMap'
import type { UnifiedOutputTimeline } from '../core/UnifiedOutputTimeline'
import { toFileUrl } from './fileUrl'

const { Text } = Typography

interface Props {
  open: boolean
  onClose: () => void
  primaryMediaPath: string | null
  primaryMediaId?: string | null
  currentTime: number
  totalDuration: number
  timelineMap: TimelineMap | null
  unifiedTimeline?: UnifiedOutputTimeline | null
  exportRange?: ExportRangeSpec | null
  subtitles: SerializedSubtitleEntry[]
  subtitleStyle: SubtitleStyleConfig
  onSubtitlesChange: (next: SerializedSubtitleEntry[]) => void
  onSubtitleStyleChange: (next: SubtitleStyleConfig) => void
  onAddVoiceoverClip: (clip: { path: string; name: string; duration: number; startTime: number }) => void
  pendingProposal: AiEditProposal | null
  pendingPreview: AiProposalPreviewResult | null
  onStageProposal: (proposal: AiEditProposal) => void
  onAcceptProposal: () => void
  onRejectProposal: () => void
  getProjectSummary: () => Record<string, unknown>
}

export default function SubtitleAiDrawer({
  open,
  onClose,
  primaryMediaPath,
  primaryMediaId = null,
  currentTime,
  totalDuration,
  timelineMap,
  unifiedTimeline = null,
  exportRange = null,
  subtitles,
  subtitleStyle,
  onSubtitlesChange,
  onSubtitleStyleChange,
  onAddVoiceoverClip,
  pendingProposal,
  pendingPreview,
  onStageProposal,
  onAcceptProposal,
  onRejectProposal,
  getProjectSummary,
}: Props) {
  const summaryNow = getProjectSummary()
  const version = String(summaryNow.id) + '/' + String(summaryNow.projectVersion)
  const versionRef = useRef(version)
  versionRef.current = version
  useEffect(() => { setAutoSuggestions([]) }, [version])
  const [asrCmd, setAsrCmd] = useState('')
  const [asrStatus, setAsrStatus] = useState<{ available: boolean; message: string; backend: string | null } | null>(null)
  const [asrBusy, setAsrBusy] = useState(false)
  const [translatorStatus, setTranslatorStatus] = useState<{
    available: boolean
    backend: string | null
    installedDirections: ('zh-en' | 'en-zh')[]
    message: string
  } | null>(null)
  const [translateBusy, setTranslateBusy] = useState(false)

  const [autoSuggestions, setAutoSuggestions] = useState<AutoEditSuggestion[]>([])
  const [autoBusy, setAutoBusy] = useState(false)

  const [voices, setVoices] = useState<{ name: string; culture: string }[]>([])
  const [selectedVoice, setSelectedVoice] = useState<string>('')
  const [ttsText, setTtsText] = useState('欢迎使用 DogSC 屏幕录制与智能剪辑工具。')
  const [ttsRate, setTtsRate] = useState(0)
  const [ttsBusy, setTtsBusy] = useState(false)
  const [lastTts, setLastTts] = useState<{ path: string; duration: number; voiceName: string } | null>(null)

  const [motionPrompt, setMotionPrompt] = useState('生成一个科技感蓝金卡片 HTML 动效：功能发布亮点')

  const [providers, setProviders] = useState<
    { id: 'codex' | 'antigravity'; name: string; available: boolean; mode: string; message: string }[]
  >([])
  const [activeProvider, setActiveProvider] = useState<'codex' | 'antigravity'>('codex')
  const [codexCmd, setCodexCmd] = useState('')
  const [agyCmd, setAgyCmd] = useState('')
  const [assistantPrompt, setAssistantPrompt] = useState('在 0.5 秒到 2.5 秒添加一条中英双语欢迎字幕')
  const [assistantBusy, setAssistantBusy] = useState(false)
  const [activeReqId, setActiveReqId] = useState<string | null>(null)

  const [mcpStatus, setMcpStatus] = useState<{ running: boolean; endpoint: string | null; port: number; auditCount: number }>({
    running: false,
    endpoint: null,
    port: 0,
    auditCount: 0,
  })
  const [mcpAudit, setMcpAudit] = useState<{ timestamp: string; method: string; toolName?: string; allowed: boolean; summary: string }[]>([])

  const refreshDiagnostics = async () => {
    const [asr, mt, vRes, prov, mcp, audit] = await Promise.all([
      window.dogsc.probeLocalAsr(asrCmd || undefined),
      window.dogsc.probeOfflineTranslator(),
      window.dogsc.listSapiVoices(),
      window.dogsc.probeAiProviders({
        codexCommand: codexCmd || undefined,
        antigravityCommand: agyCmd || undefined,
      }),
      window.dogsc.getMcpStatus(),
      window.dogsc.getMcpAuditLog(),
    ])
    setAsrStatus(asr)
    setTranslatorStatus(mt)
    if (vRes.ok) {
      setVoices(vRes.voices)
      if (!selectedVoice && vRes.voices.length > 0) {
        const zh = vRes.voices.find(v => v.culture.toLowerCase().startsWith('zh'))
        setSelectedVoice((zh ?? vRes.voices[0]).name)
      }
    }
    setProviders(prov)
    setMcpStatus(mcp)
    setMcpAudit(audit)
  }

  useEffect(() => {
    if (open) void refreshDiagnostics()
  }, [open])

  const handleImportSrt = async () => {
    const picked = await window.dogsc.pickImportSrt()
    if (!picked.ok || !picked.content) {
      if (!picked.canceled) message.error(picked.error || '导入 SRT 失败')
      return
    }
    const parsed = parseSrt(picked.content)
    onSubtitlesChange(
      parsed.entries.map(e => ({
        ...e,
        timeDomain: 'source' as const,
        ...(primaryMediaId ? { mediaId: primaryMediaId } : {}),
      }))
    )
    message.success(
      `已导入 ${parsed.entries.length} 条字幕（源时间域，自动随剪辑/变速/定格同步）${parsed.warnings.length > 0 ? `（跳过 ${parsed.warnings.length} 条异常）` : ''}`
    )
  }

  const handleExportSrt = async () => {
    const srt = formatSrt(subtitles, {
      displayMode: subtitleStyle.displayMode,
      unifiedTimeline,
      timelineMap,
      range: exportRange,
      fallbackDuration: totalDuration,
    })
    const res = await window.dogsc.saveExportSrt({ content: srt, defaultName: 'dogsc_subtitles.srt' })
    if (res.ok && res.path) message.success(`SRT 已导出：${res.path}`)
    else if (!res.canceled) message.error(res.error || '导出 SRT 失败')
  }

  const handleTranslateOffline = async (direction: 'zh-en' | 'en-zh') => {
    if (subtitles.length === 0) return
    setTranslateBusy(true)
    try {
      const texts = subtitles.map(e => (direction === 'zh-en' ? e.text : e.translation || e.text))
      const res = await window.dogsc.translateSubtitlesOffline({ texts, direction })
      if (!res.ok || !res.translations || res.translations.length !== subtitles.length) {
        message.error(res.error || '本地离线翻译模型未就绪，已中止（不会填充伪译文前缀）')
        return
      }
      onSubtitlesChange(
        subtitles.map((entry, idx) =>
          direction === 'zh-en'
            ? { ...entry, translation: res.translations![idx] }
            : { ...entry, text: res.translations![idx], translation: entry.translation || entry.text }
        )
      )
      message.success(`本地离线翻译完成（${res.backend}，耗时 ${res.elapsedMs}ms），共 ${subtitles.length} 条`)
    } finally {
      setTranslateBusy(false)
    }
  }

  const handleRunAsr = async () => {
    if (!primaryMediaPath) return message.warning('请先打开或录制一段视频')
    setAsrBusy(true)
    try {
      const res = await window.dogsc.runLocalAsr({
        mediaPath: primaryMediaPath,
        commandOverride: asrCmd || undefined,
        language: 'zh',
      })
      if (!res.ok) {
        message.warning(res.error || '本地语音识别未就绪')
        return
      }
      if (res.entries && res.entries.length > 0) {
        onSubtitlesChange(
          res.entries.map(e => ({
            ...e,
            timeDomain: 'source' as const,
            ...(primaryMediaId ? { mediaId: primaryMediaId } : {}),
          }))
        )
        message.success(`本地离线识别完成（${res.backend}，耗时 ${res.elapsedMs}ms），共 ${res.entries.length} 条`)
      } else {
        message.info(`识别完成（${res.elapsedMs}ms），未识别出有效字幕句`)
      }
    } finally {
      setAsrBusy(false)
    }
  }

  const handleScanAutoEdit = async () => {
    if (!primaryMediaPath) return message.warning('请先加载视频素材')
    setAutoBusy(true)
    try {
      const silRes = await window.dogsc.detectAudioSilences({
        mediaPath: primaryMediaPath,
        noiseDb: -35,
        minDurationSec: 0.45,
      })
      const raw = silRes.silences ?? []
      const clips = resolveSubtitlesForOutput(raw.map((s, i) => ({
        id: 's' + i, text: '停顿', startTime: s.start, endTime: s.end,
        timeDomain: 'source' as const, mediaId: primaryMediaId ?? undefined,
      })), unifiedTimeline, { fallbackDuration: totalDuration })
      const list = analyzeAutoEditSuggestions(
        clips.map(c => ({ start: c.startTime, end: c.endTime, duration: c.endTime - c.startTime })),
        resolveSubtitlesForOutput(subtitles, unifiedTimeline, { fallbackDuration: totalDuration }), totalDuration)
      if (version !== versionRef.current) return message.warning("工程已变化，请重新分析")
      setAutoSuggestions(list)
      message.info(`分析完成：发现 ${list.length} 处停顿/口误/重复建议`)
    } finally {
      setAutoBusy(false)
    }
  }

  const handleSynthesizeTts = async () => {
    if (!ttsText.trim()) return message.warning('请输入配音文案')
    setTtsBusy(true)
    try {
      const res = await window.dogsc.synthesizeTts({
        text: ttsText,
        voiceName: selectedVoice || undefined,
        rate: ttsRate,
      })
      if (!res.ok || !res.outputPath) {
        message.error(res.error || '配音合成失败')
        return
      }
      setLastTts({ path: res.outputPath, duration: res.duration ?? 1, voiceName: res.voiceName || 'SAPI' })
      message.success(`配音已生成（${(res.duration ?? 0).toFixed(2)}s），可试听或加入时间线`)
    } finally {
      setTtsBusy(false)
    }
  }

  const handleRequestAssistant = async (mode: 'general' | 'edit' | 'motion' = 'general') => {
    const summary = getProjectSummary()
    const script = resolveSubtitlesForOutput(subtitles, unifiedTimeline, { fallbackDuration: totalDuration })
    if (mode === 'edit' && !script.length) return message.warning('请先识别或导入字幕')
    const prompt = mode === 'edit'
      ? '分析字幕语义，提出删剪口误、多余停顿、重复的建议。保留最后正确表述。仅返回 JSON 对象，commands 数组每项为 {type:"removeOutputRange", startTime, endTime, reason}，单位秒，区间互不重叠。'
      : mode === 'motion'
        ? '按描述生成可编辑标注，每个对象一条命令。仅返回 JSON 对象，commands 数组每项为 {type:"addAnnotation",item:{kind:"arrow"或"rect"或"circle",label,x,y,width,height,rotationDeg,zIndex,startTime,endTime,color,strokeWidth,fillOpacity,fadeOutSec,enabled:true}}，坐标归一化，时间单位秒。需求为 ' + motionPrompt
        : assistantPrompt
    if (!prompt.trim()) return message.warning('请输入编辑需求')
    const reqId = `req_${Date.now()}`
    setActiveReqId(reqId)
    setAssistantBusy(true)
    try {
      const res = await window.dogsc.requestAiProposal({
        provider: activeProvider,
        prompt,
        projectSummary: mode === 'general' ? summary : {
          outputDuration: totalDuration, currentTime,
          ...(mode === 'edit' ? { subtitles: script.map(({text,startTime,endTime}) => ({text,startTime,endTime})) } : {}),
        },
        commandOverride: activeProvider === 'codex' ? codexCmd || undefined : agyCmd || undefined,
        timeoutMs: 30000,
        requestId: reqId,
      })
      if (!res.ok || !res.proposal) {
        message.error(res.error || '助手请求失败')
        return
      }
      if (version !== versionRef.current) return message.warning("工程已变化，请重新请求")
      const proposal = res.proposal as AiEditProposal
      if (mode === 'edit') {
        const commands = proposal.commands
        if (!commands.length || commands.some(c => c.type !== 'removeOutputRange' ||
          !Number.isFinite(c.startTime) || !Number.isFinite(c.endTime) || c.startTime < 0 ||
          c.endTime > totalDuration || c.endTime <= c.startTime + 0.05)) return message.error('助手返回了不合法的删剪区间')
        setAutoSuggestions(commands.flatMap((c, i) => c.type === 'removeOutputRange' ? [{
          id: 'suggestion-' + i, kind: 'correction' as const, startTime: c.startTime,
          endTime: c.endTime, reason: c.reason || '助手建议删剪', selected: false,
        }] : []))
        message.success('已收到建议，请勾选需要的区间再预览')
        return
      }
      if (mode === 'motion' && proposal.commands.some(c => c.type !== 'addAnnotation')) {
        return message.error('动效请求仅接受标注命令')
      }
      onStageProposal({ ...proposal, projectId: String(summary.id), projectVersion: Number(summary.projectVersion) })
      message.success('已收到结构化编辑建议，请在下方确认预览后应用')
    } finally {
      setAssistantBusy(false)
      setActiveReqId(null)
    }
  }

  const toggleMcp = async () => {
    if (mcpStatus.running) {
      await window.dogsc.stopMcpServer()
    } else {
      await window.dogsc.startMcpServer(0)
    }
    await refreshDiagnostics()
  }

  return (
    <Drawer
      title="字幕与 AI"
      placement="right"
      width={560}
      open={open}
      onClose={onClose}
      destroyOnClose={false}
    >
      <Tabs
        size="small"
        items={[
          {
            key: 'subtitles',
            label: `字幕与双语 (${subtitles.length})`,
            children: (
              <Space direction="vertical" style={{ width: '100%' }} size={10}>
                <Space wrap>
                  <Button size="small" onClick={handleImportSrt}>导入 SRT</Button>
                  <Button size="small" onClick={handleExportSrt} disabled={subtitles.length === 0}>导出 SRT</Button>
                  <Button
                    size="small"
                    onClick={() =>
                      onSubtitlesChange([
                        ...subtitles,
                        {
                          id: `sub_${Date.now()}`,
                          startTime: Number(currentTime.toFixed(2)),
                          endTime: Number(Math.min(totalDuration || currentTime + 2, currentTime + 2).toFixed(2)),
                          text: '新建中文字幕',
                          translation: 'New English subtitle',
                          timeDomain: 'output' as const,
                        },
                      ])
                    }
                  >
                    + 新增字幕
                  </Button>
                  <Button
                    size="small"
                    loading={translateBusy}
                    onClick={() => void handleTranslateOffline('zh-en')}
                    disabled={subtitles.length === 0}
                  >
                    离线中→英双语
                  </Button>
                  <Button
                    size="small"
                    loading={translateBusy}
                    onClick={() => void handleTranslateOffline('en-zh')}
                    disabled={subtitles.length === 0}
                  >
                    离线英→中
                  </Button>
                </Space>

                {translatorStatus && (
                  <Alert
                    type={translatorStatus.available ? 'success' : 'warning'}
                    showIcon
                    message={
                      translatorStatus.available
                        ? `离线神经翻译已就绪：${translatorStatus.backend}（${translatorStatus.installedDirections.join(', ')}）`
                        : '未检测到本地离线翻译模型'
                    }
                    description={translatorStatus.message}
                  />
                )}

                <Card size="small" title="离线语音识别">
                  <Space direction="vertical" style={{ width: '100%' }} size={6}>
                    {asrStatus && (
                      <Alert
                        type={asrStatus.available ? 'success' : 'info'}
                        showIcon
                        message={asrStatus.available ? `已就绪：${asrStatus.backend}` : '未检测到本地 ASR 模型/CLI'}
                        description={asrStatus.message}
                      />
                    )}
                    <Input
                      size="small"
                      placeholder="可选：本地 ASR 命令（支持 {input} 与 {lang} 占位符）"
                      value={asrCmd}
                      onChange={e => setAsrCmd(e.target.value)}
                    />
                    <Space>
                      <Button size="small" onClick={() => void refreshDiagnostics()}>重新探测</Button>
                      <Button size="small" type="primary" loading={asrBusy} onClick={handleRunAsr}>
                        执行离线识别
                      </Button>
                    </Space>
                  </Space>
                </Card>

                <Card size="small" title="字幕样式与双语模式">
                  <Space direction="vertical" style={{ width: '100%' }} size={8}>
                    <Space wrap>
                      <Switch
                        size="small"
                        checked={subtitleStyle.enabled}
                        onChange={v => onSubtitleStyleChange({ ...subtitleStyle, enabled: v })}
                      />
                      <Text>启用渲染</Text>
                      <Select<SubtitleDisplayMode>
                        size="small"
                        style={{ width: 120 }}
                        value={subtitleStyle.displayMode}
                        onChange={v => onSubtitleStyleChange({ ...subtitleStyle, displayMode: v })}
                        options={[
                          { value: 'bilingual', label: '中英双语' },
                          { value: 'primaryOnly', label: '仅原文' },
                          { value: 'translationOnly', label: '仅译文' },
                        ]}
                      />
                      <Select<SubtitlePositionMode>
                        size="small"
                        style={{ width: 100 }}
                        value={subtitleStyle.positionMode}
                        onChange={v => onSubtitleStyleChange({ ...subtitleStyle, positionMode: v })}
                        options={[
                          { value: 'bottom', label: '底部' },
                          { value: 'top', label: '顶部' },
                          { value: 'custom', label: '自定义 Y' },
                        ]}
                      />
                      <Select<SubtitleAnimationKind>
                        size="small"
                        style={{ width: 105 }}
                        value={subtitleStyle.animation}
                        onChange={v => onSubtitleStyleChange({ ...subtitleStyle, animation: v })}
                        options={[
                          { value: 'none', label: '无动画' },
                          { value: 'fade', label: '淡入淡出' },
                          { value: 'slideUp', label: '上滑入场' },
                          { value: 'highlight', label: '高亮框' },
                        ]}
                      />
                    </Space>
                    <Space wrap>
                      <Text type="secondary">字号</Text>
                      <InputNumber
                        size="small"
                        min={16}
                        max={100}
                        value={subtitleStyle.fontSize}
                        onChange={v => onSubtitleStyleChange({ ...subtitleStyle, fontSize: Number(v) || 44 })}
                      />
                      <Text type="secondary">原文色</Text>
                      <input
                        type="color"
                        value={subtitleStyle.textColor}
                        onChange={e => onSubtitleStyleChange({ ...subtitleStyle, textColor: e.target.value })}
                      />
                      <Text type="secondary">译文色</Text>
                      <input
                        type="color"
                        value={subtitleStyle.translationColor}
                        onChange={e => onSubtitleStyleChange({ ...subtitleStyle, translationColor: e.target.value })}
                      />
                      <Text type="secondary">底透明度</Text>
                      <Slider
                        style={{ width: 80 }}
                        min={0}
                        max={1}
                        step={0.05}
                        value={subtitleStyle.backgroundOpacity}
                        onChange={v => onSubtitleStyleChange({ ...subtitleStyle, backgroundOpacity: v })}
                      />
                    </Space>
                  </Space>
                </Card>

                <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                  {subtitles.map((entry, idx) => (
                    <Card key={entry.id} size="small" style={{ marginBottom: 6 }}>
                      <Space direction="vertical" style={{ width: '100%' }} size={4}>
                        <Space>
                          <Tag>#{idx + 1}</Tag>
                          <InputNumber
                            size="small"
                            step={0.1}
                            min={0}
                            value={entry.startTime}
                            onChange={v => {
                              const next = [...subtitles]
                              next[idx] = { ...entry, startTime: Number(v) || 0 }
                              onSubtitlesChange(next)
                            }}
                          />
                          <span>–</span>
                          <InputNumber
                            size="small"
                            step={0.1}
                            min={0}
                            value={entry.endTime}
                            onChange={v => {
                              const next = [...subtitles]
                              next[idx] = { ...entry, endTime: Number(v) || 0 }
                              onSubtitlesChange(next)
                            }}
                          />
                          <Button
                            size="small"
                            danger
                            onClick={() => onSubtitlesChange(subtitles.filter((_, i) => i !== idx))}
                          >
                            删
                          </Button>
                        </Space>
                        <Input
                          size="small"
                          placeholder="原文（中文/主语）"
                          value={entry.text}
                          onChange={e => {
                            const next = [...subtitles]
                            next[idx] = { ...entry, text: e.target.value }
                            onSubtitlesChange(next)
                          }}
                        />
                        <Input
                          size="small"
                          placeholder="译文（英文/双语第二行）"
                          value={entry.translation || ''}
                          onChange={e => {
                            const next = [...subtitles]
                            next[idx] = { ...entry, translation: e.target.value }
                            onSubtitlesChange(next)
                          }}
                        />
                      </Space>
                    </Card>
                  ))}
                </div>
              </Space>
            ),
          },
          {
            key: 'auto-edit',
            label: '自动剪辑',
            children: (
              <Space direction="vertical" style={{ width: '100%' }} size={10}>
                <Alert
                  type="info"
                  showIcon
                  message="本地规则辅助检测（FFmpeg 静音 + 常见语气词 + 邻句重复）"
                  description="适合快速粗剪并经 F11 预览确认；如需复杂语义级剪辑决策，请前往「Codex/AGY/MCP」页签发起结构化编辑提议。"
                />
                <Space>
                  <Button type="primary" size="small" loading={autoBusy} onClick={handleScanAutoEdit}>
                    扫描静音停顿、口误与重复句
                  </Button>
                  <Button
                    size="small"
                    disabled={autoSuggestions.filter(s => s.selected).length === 0}
                    onClick={() => onStageProposal(buildAutoEditProposal(autoSuggestions))}
                  >
                    生成删剪预览
                  </Button>
                </Space>
                <Space wrap>
                  <Button size="small" loading={assistantBusy} onClick={() => void handleRequestAssistant('edit')}>
                    发送字幕及时间码给 {activeProvider} 分析
                  </Button>
                  {activeReqId && <Button danger size="small" onClick={() => void window.dogsc.cancelAiProposal(activeReqId)}>取消请求</Button>}
                </Space>
                <Text type="secondary">仅点击发送时将字幕交给所选助手，可能使用云端服务。可在助手页切换服务。</Text>
                {autoSuggestions.length === 0 ? (
                  <Alert type="info" message="点击扫描后将列出每段建议删剪区间及原因，可自由取消勾选以保留指定片段。" />
                ) : (
                  autoSuggestions.map((s, idx) => (
                    <Card key={s.id} size="small">
                      <Checkbox
                        checked={s.selected}
                        onChange={e => {
                          const next = [...autoSuggestions]
                          next[idx] = { ...s, selected: e.target.checked }
                          setAutoSuggestions(next)
                        }}
                      >
                        <Tag color={s.kind === 'silence' ? 'blue' : s.kind === 'filler' ? 'orange' : 'purple'}>
                          {s.kind === 'silence' ? '停顿' : s.kind === 'repetition' ? '重复' : '口误或建议'}
                        </Tag>
                        <Text strong>{s.startTime.toFixed(2)}s – {s.endTime.toFixed(2)}s</Text>
                        <span style={{ marginLeft: 8 }}>{s.reason}</span>
                      </Checkbox>
                    </Card>
                  ))
                )}
              </Space>
            ),
          },
          {
            key: 'tts-motion',
            label: '配音与动效',
            children: (
              <Space direction="vertical" style={{ width: '100%' }} size={12}>
                <Card size="small" title="离线配音 · Windows SAPI">
                  <Space direction="vertical" style={{ width: '100%' }} size={8}>
                    <Select
                      size="small"
                      style={{ width: '100%' }}
                      value={selectedVoice}
                      onChange={setSelectedVoice}
                      placeholder="选择系统语音音色"
                      options={voices.map(v => ({ value: v.name, label: `${v.name} (${v.culture})` }))}
                    />
                    <Input.TextArea
                      rows={2}
                      value={ttsText}
                      onChange={e => setTtsText(e.target.value)}
                      placeholder="输入旁白文案（支持中英文）"
                    />
                    <Space>
                      <Text type="secondary">语速</Text>
                      <Slider style={{ width: 120 }} min={-5} max={5} value={ttsRate} onChange={setTtsRate} />
                      <Button size="small" type="primary" loading={ttsBusy} onClick={handleSynthesizeTts}>
                        生成配音
                      </Button>
                    </Space>
                    {lastTts && (
                      <Space direction="vertical" style={{ width: '100%' }} size={4}>
                        <Text type="success">
                          已生成（{lastTts.voiceName}，{lastTts.duration.toFixed(2)}s）：
                        </Text>
                        <audio controls src={toFileUrl(lastTts.path)} style={{ width: '100%', height: 32 }} />
                        <Button
                          size="small"
                          onClick={() => {
                            onAddVoiceoverClip({
                              path: lastTts.path,
                              name: `旁白配音 (${lastTts.voiceName})`,
                              duration: lastTts.duration,
                              startTime: currentTime,
                            })
                            message.success(`已插入音轨（起点 ${currentTime.toFixed(2)}s）`)
                          }}
                        >
                          放入人声音轨（当前播放头 {currentTime.toFixed(2)}s）
                        </Button>
                      </Space>
                    )}
                  </Space>
                </Card>

                <Card size="small" title="动效与标注">
                  <Space direction="vertical" style={{ width: '100%' }} size={8}>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      本入口基于本地关键词模板快速生成卡片/标注并经 F11 预览确认；需要自由语义生成时请通过「Codex/AGY/MCP」发起结构化提议。
                    </Text>
                    <Input.TextArea
                      rows={2}
                      value={motionPrompt}
                      onChange={e => setMotionPrompt(e.target.value)}
                      placeholder="例如：生成一个科技感蓝金卡片 HTML 动效：功能发布亮点 / 添加红色高亮箭头标注"
                    />
                    <Button
                      size="small"
                      type="primary"
                      onClick={() => {
                        const prop = generateAiMotionFromPrompt(motionPrompt, currentTime, totalDuration || 5)
                        onStageProposal(prop)
                      }}
                    >
                      本地生成预览
                    </Button>
                    <Button size="small" loading={assistantBusy} onClick={() => void handleRequestAssistant('motion')}>
                      发送描述及时间给 {activeProvider} 生成标注
                    </Button>
                    {activeReqId && <Button danger size="small" onClick={() => void window.dogsc.cancelAiProposal(activeReqId)}>取消请求</Button>}
                  </Space>
                </Card>
              </Space>
            ),
          },
          {
            key: 'agents-mcp',
            label: 'Codex/AGY/MCP',
            children: (
              <Space direction="vertical" style={{ width: '100%' }} size={10}>
                <Card size="small" title="Codex 与 Antigravity">
                  <Space direction="vertical" style={{ width: '100%' }} size={6}>
                    {providers.map(p => (
                      <Alert
                        key={p.id}
                        type={p.available ? 'success' : 'warning'}
                        showIcon
                        message={`${p.name}（${p.mode}）`}
                        description={p.message}
                      />
                    ))}
                    <Input
                      size="small"
                      placeholder="可选 Codex 本地命令适配器（如 node my-codex-adapter.mjs）"
                      value={codexCmd}
                      onChange={e => setCodexCmd(e.target.value)}
                    />
                    <Input
                      size="small"
                      placeholder="可选 Antigravity 本地命令适配器"
                      value={agyCmd}
                      onChange={e => setAgyCmd(e.target.value)}
                    />
                    <Space>
                      <Select<'codex' | 'antigravity'>
                        size="small"
                        style={{ width: 150 }}
                        value={activeProvider}
                        onChange={setActiveProvider}
                        options={[
                          { value: 'codex', label: '调用 Codex' },
                          { value: 'antigravity', label: '调用 Antigravity' },
                        ]}
                      />
                      <Button size="small" onClick={() => void refreshDiagnostics()}>刷新探测</Button>
                    </Space>
                    <Input.TextArea
                      rows={2}
                      value={assistantPrompt}
                      onChange={e => setAssistantPrompt(e.target.value)}
                      placeholder="输入自然语言编辑需求"
                    />
                    <Space>
                      <Button size="small" type="primary" loading={assistantBusy} onClick={() => void handleRequestAssistant()}>
                        发送结构化编辑请求
                      </Button>
                      {activeReqId && (
                        <Button
                          size="small"
                          danger
                          onClick={() => void window.dogsc.cancelAiProposal(activeReqId)}
                        >
                          取消请求
                        </Button>
                      )}
                    </Space>
                  </Space>
                </Card>

                <Card size="small" title="本地 MCP 服务">
                  <Space direction="vertical" style={{ width: '100%' }} size={6}>
                    <Space>
                      <Tag color={mcpStatus.running ? 'green' : 'default'}>
                        {mcpStatus.running ? '运行中' : '已停止'}
                      </Tag>
                      <Button size="small" type="primary" onClick={toggleMcp}>
                        {mcpStatus.running ? '停止 MCP 服务' : '启动本地 MCP 服务'}
                      </Button>
                    </Space>
                    {mcpStatus.endpoint && (
                      <Text code copyable>{mcpStatus.endpoint}</Text>
                    )}
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      审计日志（共 {mcpAudit.length} 条，支持工具发现 / 摘要读取 / 事务提议 / 越权拒绝）
                    </Text>
                    <div style={{ maxHeight: 120, overflowY: 'auto', fontSize: 12 }}>
                      {mcpAudit.slice(-8).reverse().map((a, i) => (
                        <div key={i} style={{ marginBottom: 2 }}>
                          <Tag color={a.allowed ? 'green' : 'red'}>{a.allowed ? '放行' : '拒绝'}</Tag>
                          <span>{a.toolName || a.method}: {a.summary}</span>
                        </div>
                      ))}
                    </div>
                  </Space>
                </Card>
              </Space>
            ),
          },
        ]}
      />

      {pendingProposal && pendingPreview && (
        <>
          <Divider style={{ margin: '12px 0' }} />
          <Card
            size="small"
            title={`预览修改 · ${pendingProposal.title}`}
            style={{ borderColor: pendingPreview.ok ? '#52c41a' : '#ff4d4f' }}
          >
            <Space direction="vertical" style={{ width: '100%' }} size={6}>
              {!pendingPreview.ok ? (
                <Alert type="error" message={pendingPreview.error || '预览校验失败'} />
              ) : (
                <>
                  <Text>
                    受影响轨道：{pendingPreview.affectedClips.join('、') || '无'} | 时长：
                    {pendingPreview.beforeDuration.toFixed(2)}s → {pendingPreview.afterDuration.toFixed(2)}s
                  </Text>
                  <ul style={{ margin: '4px 0', paddingLeft: 18, fontSize: 12 }}>
                    {pendingPreview.summaryLines.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </>
              )}
              <Space>
                <Button size="small" onClick={onRejectProposal}>拒绝（不改工程）</Button>
                <Button
                  size="small"
                  type="primary"
                  disabled={!pendingPreview.ok}
                  onClick={onAcceptProposal}
                >
                  接受并原子应用（一步可撤销）
                </Button>
              </Space>
            </Space>
          </Card>
        </>
      )}
    </Drawer>
  )
}
