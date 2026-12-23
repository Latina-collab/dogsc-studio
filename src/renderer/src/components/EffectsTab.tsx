/**
 * 特效检查器标签页（C5–C10 / C12）：
 * - 样机/转场：C5 设备样机外框 + C12 片段间转场
 * - 打码/聚光：C6 局部模糊与马赛克 + C7 聚光灯
 * - 标注/文字：C8 贴纸/箭头/标注 + C9 中文文字与标题动画（含缺失字体检测回退提示）
 * - HTML 动效：C10 受限沙箱 HTML 动效 + 沙箱隔离安全实测
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  AutoComplete,
  Button,
  Col,
  Collapse,
  ColorPicker,
  Divider,
  Input,
  InputNumber,
  Row,
  Segmented,
  Select,
  Slider,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd'
import {
  CodeOutlined,
  DeleteOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons'
import {
  HTML_MOTION_TEMPLATES,
  type AnnotationItem,
  type AnnotationKind,
  type ClipTransitionItem,
  type ClipTransitionKind,
  type DeviceFramePreset,
  type HtmlMotionOverlayItem,
  type HtmlMotionTemplateId,
  type PrivacyMaskItem,
  type PrivacyMaskMode,
  type SpotlightItem,
  type StickerIconKind,
  type TextAnimationKind,
  type TextOverlayItem,
  type VisualEffectsConfig,
} from '../core/VisualEffectsTypes'

export interface FontDetectionResult {
  available: boolean
  resolvedFont: string
  fallbackNotice?: string
}

export interface HtmlSandboxAuditResult {
  allIsolated: boolean
  detail: string
}

export interface EffectsTabProps {
  effects: VisualEffectsConfig
  onChange: (next: VisualEffectsConfig) => void
  currentTime: number
  outputDuration: number
  segmentCount: number
  onDetectFont?: (font: string) => FontDetectionResult
  onRunHtmlSandboxAudit?: () => Promise<HtmlSandboxAuditResult>
}

type EffectsSubGroup = 'frame' | 'privacy' | 'overlay' | 'html'

const DEVICE_FRAME_OPTIONS: { value: DeviceFramePreset; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'desktopMonitor', label: '桌面显示器' },
  { value: 'laptopPro', label: '笔记本电脑' },
  { value: 'phonePortrait', label: '浅色手机' },
  { value: 'phoneDark', label: '深色手机' },
]

const TRANSITION_OPTIONS: { value: ClipTransitionKind; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'dissolve', label: '交叉叠化' },
  { value: 'slideLeft', label: '向左滑入' },
  { value: 'zoomIn', label: '缩放切入' },
  { value: 'wipeLeft', label: '线性擦除' },
]

const ANNOTATION_KIND_OPTIONS: { value: AnnotationKind; label: string }[] = [
  { value: 'arrow', label: '箭头' },
  { value: 'rect', label: '矩形框' },
  { value: 'circle', label: '圆圈' },
  { value: 'sticker', label: '贴纸' },
  { value: 'badge', label: '徽章' },
]

const STICKER_ICON_OPTIONS: { value: StickerIconKind; label: string }[] = [
  { value: 'star', label: '星星' },
  { value: 'check', label: '对勾' },
  { value: 'warning', label: '警告' },
  { value: 'heart', label: '爱心' },
  { value: 'pointer', label: '指示' },
  { value: 'number', label: '序号' },
]

const TEXT_ANIMATION_OPTIONS: { value: TextAnimationKind; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'fade', label: '淡入' },
  { value: 'slideUp', label: '上滑' },
  { value: 'pop', label: '弹入' },
  { value: 'typewriter', label: '打字机' },
]

const COMMON_FONT_OPTIONS: { value: string; label: string }[] = [
  { value: 'Microsoft YaHei', label: '微软雅黑 (Microsoft YaHei)' },
  { value: 'SimHei', label: '黑体 (SimHei)' },
  { value: 'KaiTi', label: '楷体 (KaiTi)' },
  { value: 'SimSun', label: '宋体 (SimSun)' },
  { value: 'FangSong', label: '仿宋 (FangSong)' },
  { value: 'PingFang SC', label: '苹方 (PingFang SC)' },
  { value: 'Noto Sans SC', label: '思源黑体 (Noto Sans SC)' },
  { value: 'Arial', label: 'Arial' },
]

const HTML_TEMPLATE_META: Record<
  Exclude<HtmlMotionTemplateId, 'custom'>,
  {
    name: string
    title: string
    subtitle: string
    accentColor: string
    valueFrom: number
    valueTo: number
    unit: string
    x: number
    y: number
    width: number
    height: number
  }
> = {
  lowerThird: {
    name: '标题字幕条',
    title: '产品功能演示',
    subtitle: 'DogSC 确定性 HTML 动效',
    accentColor: '#1677ff',
    valueFrom: 0,
    valueTo: 100,
    unit: '%',
    x: 0.04,
    y: 0.72,
    width: 0.56,
    height: 0.22,
  },
  kpiCounter: {
    name: '动态数字卡片',
    title: '核心效率提升',
    subtitle: '实时帧同步统计',
    accentColor: '#52c41a',
    valueFrom: 0,
    valueTo: 98,
    unit: '%',
    x: 0.62,
    y: 0.1,
    width: 0.32,
    height: 0.26,
  },
  calloutCard: {
    name: '重点提示卡',
    title: '操作提示',
    subtitle: '支持参数编辑与离线逐帧导出',
    accentColor: '#fa8c16',
    valueFrom: 0,
    valueTo: 100,
    unit: '',
    x: 0.22,
    y: 0.12,
    width: 0.56,
    height: 0.24,
  },
}

function createEffectId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function clamp01(value: number, min = 0, max = 1): number {
  return round2(Math.min(max, Math.max(min, value)))
}

function computeDefaultTimeSpan(
  currentTime: number,
  outputDuration: number,
  defaultLength = 3,
): { startTime: number; endTime: number } {
  const safeCurrent = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0
  const maxDur =
    Number.isFinite(outputDuration) && outputDuration > 0.4
      ? outputDuration
      : Math.max(10, safeCurrent + defaultLength)
  const startTime = round2(Math.min(safeCurrent, Math.max(0, maxDur - 0.5)))
  const endTime = round2(Math.min(maxDur, Math.max(startTime + 0.5, startTime + defaultLength)))
  return { startTime, endTime }
}

function formatTimeRange(startTime: number, endTime: number): string {
  return `${startTime.toFixed(1)}s-${endTime.toFixed(1)}s`
}

function builtinDetectFont(font: string): FontDetectionResult {
  const trimmed = font.trim()
  if (!trimmed) {
    return {
      available: false,
      resolvedFont: 'Microsoft YaHei',
      fallbackNotice: '未填写字体名称，将自动回退至「Microsoft YaHei」。',
    }
  }
  const generics = new Set(['sans-serif', 'serif', 'monospace', 'system-ui', 'cursive', 'fantasy'])
  if (generics.has(trimmed.toLowerCase())) {
    return { available: true, resolvedFont: trimmed }
  }
  if (typeof document === 'undefined') {
    return { available: true, resolvedFont: trimmed }
  }
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) return { available: true, resolvedFont: trimmed }
    const sample = '中文字体排版测试AaBbWw0123456789'
    const bases = ['monospace', 'sans-serif', 'serif'] as const
    const quoted = `"${trimmed.replace(/"/g, '\\"')}"`
    for (const base of bases) {
      ctx.font = `48px ${base}`
      const baseWidth = ctx.measureText(sample).width
      ctx.font = `48px ${quoted}, ${base}`
      const testWidth = ctx.measureText(sample).width
      if (Math.abs(testWidth - baseWidth) > 0.5) {
        return { available: true, resolvedFont: trimmed }
      }
    }
    const fallback = 'Microsoft YaHei'
    return {
      available: false,
      resolvedFont: fallback,
      fallbackNotice: `未检测到系统字体「${trimmed}」，将自动替代为「${fallback}」。`,
    }
  } catch {
    return { available: true, resolvedFont: trimmed }
  }
}

export function EffectsTab(props: EffectsTabProps) {
  const { effects, onChange, currentTime, outputDuration, segmentCount, onDetectFont, onRunHtmlSandboxAudit } = props
  const [subGroup, setSubGroup] = useState<EffectsSubGroup>('frame')

  const patchEffects = useCallback(
    (patch: Partial<VisualEffectsConfig>) => {
      onChange({ ...effects, ...patch })
    },
    [effects, onChange],
  )

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Segmented
        block
        size="small"
        value={subGroup}
        onChange={v => setSubGroup(v as EffectsSubGroup)}
        options={[
          { value: 'frame', label: '样机/转场' },
          { value: 'privacy', label: '打码/聚光' },
          { value: 'overlay', label: '标注/文字' },
          { value: 'html', label: 'HTML 动效' },
        ]}
      />

      {subGroup === 'frame' && (
        <FrameAndTransitionsSection
          effects={effects}
          segmentCount={segmentCount}
          onPatch={patchEffects}
        />
      )}

      {subGroup === 'privacy' && (
        <PrivacyAndSpotlightSection
          effects={effects}
          currentTime={currentTime}
          outputDuration={outputDuration}
          onPatch={patchEffects}
        />
      )}

      {subGroup === 'overlay' && (
        <AnnotationsAndTextSection
          effects={effects}
          currentTime={currentTime}
          outputDuration={outputDuration}
          onDetectFont={onDetectFont}
          onPatch={patchEffects}
        />
      )}

      {subGroup === 'html' && (
        <HtmlMotionSection
          effects={effects}
          currentTime={currentTime}
          outputDuration={outputDuration}
          onRunHtmlSandboxAudit={onRunHtmlSandboxAudit}
          onPatch={patchEffects}
        />
      )}
    </Space>
  )
}

export default EffectsTab

// ---------------------------------------------------------------- 分组 1：样机 / 转场

function FrameAndTransitionsSection(props: {
  effects: VisualEffectsConfig
  segmentCount: number
  onPatch: (patch: Partial<VisualEffectsConfig>) => void
}) {
  const { effects, segmentCount, onPatch } = props
  const { deviceFrame, clipTransitions } = effects

  const patchDeviceFrame = (patch: Partial<VisualEffectsConfig['deviceFrame']>) => {
    onPatch({ deviceFrame: { ...deviceFrame, ...patch } })
  }

  const junctionCount = Math.max(0, Math.floor(segmentCount) - 1)
  const transitionMap = useMemo(() => {
    const map = new Map<number, ClipTransitionItem>()
    for (const item of clipTransitions) {
      map.set(item.junctionIndex, item)
    }
    return map
  }, [clipTransitions])

  const updateTransition = (junctionIndex: number, patch: Partial<ClipTransitionItem>) => {
    const existing = transitionMap.get(junctionIndex) ?? {
      junctionIndex,
      type: 'none' as ClipTransitionKind,
      duration: 0.5,
    }
    const updated: ClipTransitionItem = {
      ...existing,
      ...patch,
      junctionIndex,
      duration: round2(Math.min(2.0, Math.max(0.1, patch.duration ?? existing.duration))),
    }
    const nextList = clipTransitions
      .filter(t => t.junctionIndex !== junctionIndex)
      .concat(updated)
      .sort((a, b) => a.junctionIndex - b.junctionIndex)
    onPatch({ clipTransitions: nextList })
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <SectionCard title="设备样机外框">
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Field label="样机预设">
            <Select
              size="small"
              style={{ width: '100%' }}
              value={deviceFrame.preset}
              options={DEVICE_FRAME_OPTIONS}
              onChange={preset => patchDeviceFrame({ preset })}
            />
          </Field>

          <Row gutter={8} align="middle">
            <Col span={12}>
              <Field label="边框颜色">
                <ColorPicker
                  size="small"
                  showText
                  disabled={deviceFrame.preset === 'none'}
                  value={deviceFrame.bezelColor}
                  onChange={color => patchDeviceFrame({ bezelColor: color.toHexString() })}
                />
              </Field>
            </Col>
            <Col span={12}>
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                <SwitchRow
                  label="摄像头圆点"
                  checked={deviceFrame.showCameraDot}
                  disabled={deviceFrame.preset === 'none'}
                  onChange={showCameraDot => patchDeviceFrame({ showCameraDot })}
                />
                <SwitchRow
                  label="底部支架"
                  checked={deviceFrame.showStand}
                  disabled={deviceFrame.preset === 'none'}
                  onChange={showStand => patchDeviceFrame({ showStand })}
                />
              </Space>
            </Col>
          </Row>
        </Space>
      </SectionCard>

      <SectionCard title={`片段间转场（${junctionCount} 个切点）`}>
        {junctionCount === 0 ? (
          <Alert
            type="info"
            showIcon
            message="在时间线按 S 分割后可配置片段间转场"
            style={{ fontSize: 12 }}
          />
        ) : (
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            {Array.from({ length: junctionCount }, (_, junctionIndex) => {
              const item = transitionMap.get(junctionIndex) ?? {
                junctionIndex,
                type: 'none' as ClipTransitionKind,
                duration: 0.5,
              }
              return (
                <div
                  key={junctionIndex}
                  style={{
                    padding: 8,
                    borderRadius: 6,
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid rgba(255,255,255,0.06)',
                  }}
                >
                  <div style={{ fontSize: 12, color: '#d9d9d9', marginBottom: 6 }}>
                    切点 #{junctionIndex + 1}（片段 {junctionIndex + 1} → {junctionIndex + 2}）
                  </div>
                  <Row gutter={6} align="middle">
                    <Col span={13}>
                      <Select
                        size="small"
                        style={{ width: '100%' }}
                        value={item.type}
                        options={TRANSITION_OPTIONS}
                        onChange={type => updateTransition(junctionIndex, { type })}
                      />
                    </Col>
                    <Col span={11}>
                      <InputNumber
                        size="small"
                        style={{ width: '100%' }}
                        min={0.1}
                        max={2.0}
                        step={0.1}
                        suffix="s"
                        disabled={item.type === 'none'}
                        value={item.duration}
                        onChange={v => {
                          if (typeof v === 'number' && Number.isFinite(v)) {
                            updateTransition(junctionIndex, { duration: v })
                          }
                        }}
                      />
                    </Col>
                  </Row>
                  {item.type !== 'none' && (
                    <Slider
                      min={0.1}
                      max={2.0}
                      step={0.05}
                      value={item.duration}
                      tooltip={{ formatter: v => `${(v ?? 0).toFixed(2)}s` }}
                      style={{ margin: '6px 4px 2px' }}
                      onChange={duration => updateTransition(junctionIndex, { duration })}
                    />
                  )}
                </div>
              )
            })}
          </Space>
        )}
      </SectionCard>
    </Space>
  )
}

// ---------------------------------------------------------------- 分组 2：打码 / 聚光

function PrivacyAndSpotlightSection(props: {
  effects: VisualEffectsConfig
  currentTime: number
  outputDuration: number
  onPatch: (patch: Partial<VisualEffectsConfig>) => void
}) {
  const { effects, currentTime, outputDuration, onPatch } = props
  const [openMaskKeys, setOpenMaskKeys] = useState<string[]>([])
  const [openSpotKeys, setOpenSpotKeys] = useState<string[]>([])

  const addPrivacyMask = () => {
    const span = computeDefaultTimeSpan(currentTime, outputDuration, 3)
    const item: PrivacyMaskItem = {
      id: createEffectId('mask'),
      label: `打码 #${effects.privacyMasks.length + 1}`,
      mode: 'pixelate',
      x: 0.35,
      y: 0.35,
      width: 0.3,
      height: 0.2,
      startTime: span.startTime,
      endTime: span.endTime,
      strength: 0.6,
      enabled: true,
    }
    onPatch({ privacyMasks: [...effects.privacyMasks, item] })
    setOpenMaskKeys([item.id])
  }

  const updateMask = (id: string, patch: Partial<PrivacyMaskItem>) => {
    onPatch({
      privacyMasks: effects.privacyMasks.map(m => (m.id === id ? { ...m, ...patch } : m)),
    })
  }

  const removeMask = (id: string) => {
    onPatch({ privacyMasks: effects.privacyMasks.filter(m => m.id !== id) })
  }

  const addSpotlight = () => {
    const span = computeDefaultTimeSpan(currentTime, outputDuration, 3)
    const item: SpotlightItem = {
      id: createEffectId('spot'),
      label: `聚光 #${effects.spotlights.length + 1}`,
      x: 0.3,
      y: 0.3,
      width: 0.4,
      height: 0.35,
      shape: 'roundedRect',
      cornerRadius: 16,
      dimOpacity: 0.65,
      startTime: span.startTime,
      endTime: span.endTime,
      enabled: true,
    }
    onPatch({ spotlights: [...effects.spotlights, item] })
    setOpenSpotKeys([item.id])
  }

  const updateSpotlight = (id: string, patch: Partial<SpotlightItem>) => {
    onPatch({
      spotlights: effects.spotlights.map(s => (s.id === id ? { ...s, ...patch } : s)),
    })
  }

  const removeSpotlight = (id: string) => {
    onPatch({ spotlights: effects.spotlights.filter(s => s.id !== id) })
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <SectionCard
        title={`局部模糊与马赛克（${effects.privacyMasks.length}）`}
        extra={
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addPrivacyMask}>
            在当前时刻添加打码
          </Button>
        }
      >
        {effects.privacyMasks.length === 0 ? (
          <EmptyHint text="暂无打码区域，点击上方按钮在当前播放时刻添加。" />
        ) : (
          <Collapse
            size="small"
            activeKey={openMaskKeys}
            onChange={keys => setOpenMaskKeys(Array.isArray(keys) ? keys : [keys])}
            items={effects.privacyMasks.map(item => ({
              key: item.id,
              label: (
                <Space size={4}>
                  <span style={{ fontSize: 12 }}>{item.label}</span>
                  <Tag style={{ marginInlineEnd: 0, fontSize: 10 }}>
                    {item.mode === 'pixelate' ? '马赛克' : '模糊'}
                  </Tag>
                  <span style={{ fontSize: 10, color: '#8c8c8c' }}>
                    {formatTimeRange(item.startTime, item.endTime)}
                  </span>
                </Space>
              ),
              extra: (
                <ItemHeaderActions
                  enabled={item.enabled}
                  onToggle={enabled => updateMask(item.id, { enabled })}
                  onDelete={() => removeMask(item.id)}
                />
              ),
              children: (
                <Space direction="vertical" size="small" style={{ width: '100%' }}>
                  <Field label="模式">
                    <Segmented
                      block
                      size="small"
                      value={item.mode}
                      onChange={v => updateMask(item.id, { mode: v as PrivacyMaskMode })}
                      options={[
                        { value: 'pixelate', label: '马赛克' },
                        { value: 'blur', label: '模糊' },
                      ]}
                    />
                  </Field>

                  <RectFields
                    x={item.x}
                    y={item.y}
                    width={item.width}
                    height={item.height}
                    onChange={rect => updateMask(item.id, rect)}
                  />

                  <TimeRangeFields
                    startTime={item.startTime}
                    endTime={item.endTime}
                    outputDuration={outputDuration}
                    onChange={range => updateMask(item.id, range)}
                  />

                  <Field label={`强度（${Math.round(item.strength * 100)}%）`}>
                    <Slider
                      min={0.1}
                      max={1.0}
                      step={0.05}
                      value={item.strength}
                      onChange={strength => updateMask(item.id, { strength })}
                    />
                  </Field>
                </Space>
              ),
            }))}
          />
        )}
      </SectionCard>

      <SectionCard
        title={`聚光灯（${effects.spotlights.length}）`}
        extra={
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addSpotlight}>
            在当前时刻添加聚光灯
          </Button>
        }
      >
        {effects.spotlights.length === 0 ? (
          <EmptyHint text="暂无聚光灯，点击上方按钮高亮画面重点区域。" />
        ) : (
          <Collapse
            size="small"
            activeKey={openSpotKeys}
            onChange={keys => setOpenSpotKeys(Array.isArray(keys) ? keys : [keys])}
            items={effects.spotlights.map(item => ({
              key: item.id,
              label: (
                <Space size={4}>
                  <span style={{ fontSize: 12 }}>{item.label}</span>
                  <Tag style={{ marginInlineEnd: 0, fontSize: 10 }}>
                    {item.shape === 'roundedRect' ? '圆角矩形' : '椭圆'}
                  </Tag>
                  <span style={{ fontSize: 10, color: '#8c8c8c' }}>
                    {formatTimeRange(item.startTime, item.endTime)}
                  </span>
                </Space>
              ),
              extra: (
                <ItemHeaderActions
                  enabled={item.enabled}
                  onToggle={enabled => updateSpotlight(item.id, { enabled })}
                  onDelete={() => removeSpotlight(item.id)}
                />
              ),
              children: (
                <Space direction="vertical" size="small" style={{ width: '100%' }}>
                  <Field label="聚光形状">
                    <Segmented
                      block
                      size="small"
                      value={item.shape}
                      onChange={v => updateSpotlight(item.id, { shape: v as SpotlightItem['shape'] })}
                      options={[
                        { value: 'roundedRect', label: '圆角矩形' },
                        { value: 'ellipse', label: '椭圆' },
                      ]}
                    />
                  </Field>

                  {item.shape === 'roundedRect' && (
                    <Field label={`圆角半径（${item.cornerRadius}px）`}>
                      <Slider
                        min={0}
                        max={64}
                        step={2}
                        value={item.cornerRadius}
                        onChange={cornerRadius => updateSpotlight(item.id, { cornerRadius })}
                      />
                    </Field>
                  )}

                  <RectFields
                    x={item.x}
                    y={item.y}
                    width={item.width}
                    height={item.height}
                    onChange={rect => updateSpotlight(item.id, rect)}
                  />

                  <Field label={`外围压暗强度（${Math.round(item.dimOpacity * 100)}%）`}>
                    <Slider
                      min={0.1}
                      max={0.95}
                      step={0.05}
                      value={item.dimOpacity}
                      onChange={dimOpacity => updateSpotlight(item.id, { dimOpacity })}
                    />
                  </Field>

                  <TimeRangeFields
                    startTime={item.startTime}
                    endTime={item.endTime}
                    outputDuration={outputDuration}
                    onChange={range => updateSpotlight(item.id, range)}
                  />
                </Space>
              ),
            }))}
          />
        )}
      </SectionCard>
    </Space>
  )
}

// ---------------------------------------------------------------- 分组 3：标注 / 文字

function AnnotationsAndTextSection(props: {
  effects: VisualEffectsConfig
  currentTime: number
  outputDuration: number
  onDetectFont?: (font: string) => FontDetectionResult
  onPatch: (patch: Partial<VisualEffectsConfig>) => void
}) {
  const { effects, currentTime, outputDuration, onDetectFont, onPatch } = props
  const [openAnnoKeys, setOpenAnnoKeys] = useState<string[]>([])
  const [openTextKeys, setOpenTextKeys] = useState<string[]>([])
  const [fontCheckMap, setFontCheckMap] = useState<Record<string, FontDetectionResult>>({})

  const detectFont = useCallback(
    (font: string): FontDetectionResult => {
      if (onDetectFont) return onDetectFont(font)
      return builtinDetectFont(font)
    },
    [onDetectFont],
  )

  const runFontCheck = useCallback(
    (id: string, font: string) => {
      const result = detectFont(font)
      setFontCheckMap(prev => ({ ...prev, [id]: result }))
    },
    [detectFont],
  )

  useEffect(() => {
    if (effects.textOverlays.length === 0) return
    setFontCheckMap(prev => {
      let changed = false
      const next = { ...prev }
      for (const item of effects.textOverlays) {
        if (!next[item.id]) {
          next[item.id] = detectFont(item.fontFamily)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [effects.textOverlays, detectFont])

  const addAnnotation = (kind: AnnotationKind) => {
    const span = computeDefaultTimeSpan(currentTime, outputDuration, 3)
    const kindLabel = ANNOTATION_KIND_OPTIONS.find(o => o.value === kind)?.label ?? '标注'
    const item: AnnotationItem = {
      id: createEffectId('anno'),
      kind,
      label: `${kindLabel} #${effects.annotations.length + 1}`,
      x: 0.38,
      y: 0.38,
      width: kind === 'badge' ? 0.16 : 0.22,
      height: kind === 'badge' ? 0.08 : 0.16,
      rotationDeg: 0,
      zIndex: 10 + effects.annotations.length,
      startTime: span.startTime,
      endTime: span.endTime,
      color: kind === 'arrow' ? '#ff4d4f' : kind === 'sticker' ? '#faad14' : '#1677ff',
      strokeWidth: 4,
      fillOpacity: kind === 'badge' || kind === 'sticker' ? 0.92 : 0.15,
      stickerIcon: kind === 'sticker' ? 'star' : undefined,
      badgeText: kind === 'badge' ? '重点' : undefined,
      enabled: true,
    }
    onPatch({ annotations: [...effects.annotations, item] })
    setOpenAnnoKeys([item.id])
  }

  const updateAnnotation = (id: string, patch: Partial<AnnotationItem>) => {
    onPatch({
      annotations: effects.annotations.map(a => (a.id === id ? { ...a, ...patch } : a)),
    })
  }

  const removeAnnotation = (id: string) => {
    onPatch({ annotations: effects.annotations.filter(a => a.id !== id) })
  }

  const addTextOverlay = () => {
    const span = computeDefaultTimeSpan(currentTime, outputDuration, 3.5)
    const item: TextOverlayItem = {
      id: createEffectId('text'),
      text: '请输入标题文字',
      x: 0.5,
      y: 0.82,
      width: 0.72,
      fontSize: 44,
      fontFamily: 'Microsoft YaHei',
      color: '#ffffff',
      backgroundColor: 'rgba(18, 22, 30, 0.72)',
      padding: 14,
      align: 'center',
      animation: 'fade',
      animDuration: 0.4,
      zIndex: 20 + effects.textOverlays.length,
      startTime: span.startTime,
      endTime: span.endTime,
      enabled: true,
    }
    onPatch({ textOverlays: [...effects.textOverlays, item] })
    setOpenTextKeys([item.id])
    runFontCheck(item.id, item.fontFamily)
  }

  const updateTextOverlay = (id: string, patch: Partial<TextOverlayItem>) => {
    onPatch({
      textOverlays: effects.textOverlays.map(t => (t.id === id ? { ...t, ...patch } : t)),
    })
  }

  const removeTextOverlay = (id: string) => {
    onPatch({ textOverlays: effects.textOverlays.filter(t => t.id !== id) })
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <SectionCard title={`贴纸、箭头与标注（${effects.annotations.length}）`}>
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Space wrap size={4}>
            {ANNOTATION_KIND_OPTIONS.map(opt => (
              <Button
                key={opt.value}
                size="small"
                icon={<PlusOutlined />}
                onClick={() => addAnnotation(opt.value)}
              >
                {opt.label}
              </Button>
            ))}
          </Space>

          {effects.annotations.length === 0 ? (
            <EmptyHint text="点击上方按钮在当前时刻添加矢量标注或贴纸。" />
          ) : (
            <Collapse
              size="small"
              activeKey={openAnnoKeys}
              onChange={keys => setOpenAnnoKeys(Array.isArray(keys) ? keys : [keys])}
              items={effects.annotations.map(item => ({
                key: item.id,
                label: (
                  <Space size={4}>
                    <Tag style={{ marginInlineEnd: 0, fontSize: 10 }}>
                      {ANNOTATION_KIND_OPTIONS.find(o => o.value === item.kind)?.label ?? item.kind}
                    </Tag>
                    <span style={{ fontSize: 12 }}>{item.label}</span>
                  </Space>
                ),
                extra: (
                  <ItemHeaderActions
                    enabled={item.enabled}
                    onToggle={enabled => updateAnnotation(item.id, { enabled })}
                    onDelete={() => removeAnnotation(item.id)}
                  />
                ),
                children: (
                  <Space direction="vertical" size="small" style={{ width: '100%' }}>
                    <Row gutter={6}>
                      <Col span={12}>
                        <Field label="标注类型">
                          <Select
                            size="small"
                            style={{ width: '100%' }}
                            value={item.kind}
                            options={ANNOTATION_KIND_OPTIONS}
                            onChange={kind =>
                              updateAnnotation(item.id, {
                                kind,
                                stickerIcon: kind === 'sticker' ? item.stickerIcon ?? 'star' : item.stickerIcon,
                                badgeText: kind === 'badge' ? item.badgeText ?? '重点' : item.badgeText,
                              })
                            }
                          />
                        </Field>
                      </Col>
                      <Col span={12}>
                        <Field label="层级 zIndex">
                          <InputNumber
                            size="small"
                            style={{ width: '100%' }}
                            min={0}
                            max={999}
                            value={item.zIndex}
                            onChange={v => {
                              if (typeof v === 'number' && Number.isFinite(v)) {
                                updateAnnotation(item.id, { zIndex: Math.round(v) })
                              }
                            }}
                          />
                        </Field>
                      </Col>
                    </Row>

                    {item.kind === 'sticker' && (
                      <Field label="贴纸图标">
                        <Select
                          size="small"
                          style={{ width: '100%' }}
                          value={item.stickerIcon ?? 'star'}
                          options={STICKER_ICON_OPTIONS}
                          onChange={stickerIcon => updateAnnotation(item.id, { stickerIcon })}
                        />
                      </Field>
                    )}

                    {(item.kind === 'badge' || (item.kind === 'sticker' && item.stickerIcon === 'number')) && (
                      <Field label="徽章文字">
                        <Input
                          size="small"
                          value={item.badgeText ?? ''}
                          placeholder="例如：步骤 1"
                          onChange={e => updateAnnotation(item.id, { badgeText: e.target.value })}
                        />
                      </Field>
                    )}

                    <RectFields
                      x={item.x}
                      y={item.y}
                      width={item.width}
                      height={item.height}
                      onChange={rect => updateAnnotation(item.id, rect)}
                    />

                    <Field label={`旋转角度（${item.rotationDeg}°）`}>
                      <Slider
                        min={-180}
                        max={180}
                        step={1}
                        value={item.rotationDeg}
                        onChange={rotationDeg => updateAnnotation(item.id, { rotationDeg })}
                      />
                    </Field>

                    <Row gutter={6} align="middle">
                      <Col span={10}>
                        <Field label="颜色">
                          <ColorPicker
                            size="small"
                            showText
                            value={item.color}
                            onChange={color => updateAnnotation(item.id, { color: color.toHexString() })}
                          />
                        </Field>
                      </Col>
                      <Col span={7}>
                        <Field label="线宽">
                          <InputNumber
                            size="small"
                            style={{ width: '100%' }}
                            min={1}
                            max={24}
                            value={item.strokeWidth}
                            onChange={v => {
                              if (typeof v === 'number' && Number.isFinite(v)) {
                                updateAnnotation(item.id, { strokeWidth: v })
                              }
                            }}
                          />
                        </Field>
                      </Col>
                      <Col span={7}>
                        <Field label="填充%">
                          <InputNumber
                            size="small"
                            style={{ width: '100%' }}
                            min={0}
                            max={100}
                            value={Math.round(item.fillOpacity * 100)}
                            onChange={v => {
                              if (typeof v === 'number' && Number.isFinite(v)) {
                                updateAnnotation(item.id, { fillOpacity: clamp01(v / 100) })
                              }
                            }}
                          />
                        </Field>
                      </Col>
                    </Row>

                    <TimeRangeFields
                      startTime={item.startTime}
                      endTime={item.endTime}
                      outputDuration={outputDuration}
                      onChange={range => updateAnnotation(item.id, range)}
                    />
                  </Space>
                ),
              }))}
            />
          )}
        </Space>
      </SectionCard>

      <SectionCard
        title={`中文文字与标题动画（${effects.textOverlays.length}）`}
        extra={
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addTextOverlay}>
            添加文字
          </Button>
        }
      >
        {effects.textOverlays.length === 0 ? (
          <EmptyHint text="暂无文字标题，点击右上角按钮在当前时刻添加。" />
        ) : (
          <Collapse
            size="small"
            activeKey={openTextKeys}
            onChange={keys => setOpenTextKeys(Array.isArray(keys) ? keys : [keys])}
            items={effects.textOverlays.map(item => {
              const fontStatus = fontCheckMap[item.id]
              const previewText = item.text.trim().split('\n')[0] || '未命名文字'
              return {
                key: item.id,
                label: (
                  <span
                    style={{
                      fontSize: 12,
                      display: 'inline-block',
                      maxWidth: 135,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      verticalAlign: 'bottom',
                    }}
                  >
                    {previewText}
                  </span>
                ),
                extra: (
                  <ItemHeaderActions
                    enabled={item.enabled}
                    onToggle={enabled => updateTextOverlay(item.id, { enabled })}
                    onDelete={() => removeTextOverlay(item.id)}
                  />
                ),
                children: (
                  <Space direction="vertical" size="small" style={{ width: '100%' }}>
                    <Field label="文字内容（支持换行）">
                      <Input.TextArea
                        size="small"
                        rows={2}
                        value={item.text}
                        placeholder="输入中文或英文标题"
                        onChange={e => updateTextOverlay(item.id, { text: e.target.value })}
                      />
                    </Field>

                    <Field label="字体（可选常用中文字体或手输任意字体名）">
                      <AutoComplete
                        size="small"
                        style={{ width: '100%' }}
                        value={item.fontFamily}
                        options={COMMON_FONT_OPTIONS}
                        placeholder="如 Microsoft YaHei / SimHei"
                        onChange={fontFamily => {
                          updateTextOverlay(item.id, { fontFamily })
                          runFontCheck(item.id, fontFamily)
                        }}
                        onSelect={fontFamily => {
                          updateTextOverlay(item.id, { fontFamily })
                          runFontCheck(item.id, fontFamily)
                        }}
                        onBlur={() => runFontCheck(item.id, item.fontFamily)}
                      />
                    </Field>

                    {fontStatus && !fontStatus.available && (
                      <Alert
                        type="warning"
                        showIcon
                        message={
                          fontStatus.fallbackNotice ??
                          `未检测到字体「${item.fontFamily}」，将自动使用替代字体「${fontStatus.resolvedFont}」。`
                        }
                        style={{ fontSize: 11, padding: '6px 10px' }}
                      />
                    )}

                    <Row gutter={6}>
                      <Col span={10}>
                        <Field label="字号">
                          <InputNumber
                            size="small"
                            style={{ width: '100%' }}
                            min={12}
                            max={160}
                            value={item.fontSize}
                            onChange={v => {
                              if (typeof v === 'number' && Number.isFinite(v)) {
                                updateTextOverlay(item.id, { fontSize: Math.round(v) })
                              }
                            }}
                          />
                        </Field>
                      </Col>
                      <Col span={14}>
                        <Field label="对齐方式">
                          <Segmented
                            block
                            size="small"
                            value={item.align}
                            onChange={v => updateTextOverlay(item.id, { align: v as TextOverlayItem['align'] })}
                            options={[
                              { value: 'left', label: '左' },
                              { value: 'center', label: '中' },
                              { value: 'right', label: '右' },
                            ]}
                          />
                        </Field>
                      </Col>
                    </Row>

                    <Row gutter={6}>
                      <Col span={12}>
                        <Field label="文字颜色">
                          <ColorPicker
                            size="small"
                            showText
                            value={item.color}
                            onChange={color => updateTextOverlay(item.id, { color: color.toHexString() })}
                          />
                        </Field>
                      </Col>
                      <Col span={12}>
                        <Field label="背景底色">
                          <ColorPicker
                            size="small"
                            showText
                            value={item.backgroundColor}
                            onChange={color => updateTextOverlay(item.id, { backgroundColor: color.toRgbString() })}
                          />
                        </Field>
                      </Col>
                    </Row>

                    <Row gutter={6}>
                      <Col span={8}>
                        <InputNumber
                          size="small"
                          style={{ width: '100%' }}
                          addonBefore="X"
                          min={0}
                          max={1}
                          step={0.02}
                          value={item.x}
                          onChange={v => {
                            if (typeof v === 'number' && Number.isFinite(v)) {
                              updateTextOverlay(item.id, { x: clamp01(v) })
                            }
                          }}
                        />
                      </Col>
                      <Col span={8}>
                        <InputNumber
                          size="small"
                          style={{ width: '100%' }}
                          addonBefore="Y"
                          min={0}
                          max={1}
                          step={0.02}
                          value={item.y}
                          onChange={v => {
                            if (typeof v === 'number' && Number.isFinite(v)) {
                              updateTextOverlay(item.id, { y: clamp01(v) })
                            }
                          }}
                        />
                      </Col>
                      <Col span={8}>
                        <InputNumber
                          size="small"
                          style={{ width: '100%' }}
                          addonBefore="宽"
                          min={0.15}
                          max={0.96}
                          step={0.02}
                          value={item.width}
                          onChange={v => {
                            if (typeof v === 'number' && Number.isFinite(v)) {
                              updateTextOverlay(item.id, { width: clamp01(v, 0.15, 0.96) })
                            }
                          }}
                        />
                      </Col>
                    </Row>

                    <Row gutter={6}>
                      <Col span={14}>
                        <Field label="动画预设">
                          <Select
                            size="small"
                            style={{ width: '100%' }}
                            value={item.animation}
                            options={TEXT_ANIMATION_OPTIONS}
                            onChange={animation => updateTextOverlay(item.id, { animation })}
                          />
                        </Field>
                      </Col>
                      <Col span={10}>
                        <Field label="层级 zIndex">
                          <InputNumber
                            size="small"
                            style={{ width: '100%' }}
                            min={0}
                            max={999}
                            value={item.zIndex}
                            onChange={v => {
                              if (typeof v === 'number' && Number.isFinite(v)) {
                                updateTextOverlay(item.id, { zIndex: Math.round(v) })
                              }
                            }}
                          />
                        </Field>
                      </Col>
                    </Row>

                    {item.animation !== 'none' && (
                      <Field label={`动画时长（${item.animDuration.toFixed(2)}s）`}>
                        <Slider
                          min={0.1}
                          max={3.0}
                          step={0.05}
                          value={item.animDuration}
                          onChange={animDuration => updateTextOverlay(item.id, { animDuration })}
                        />
                      </Field>
                    )}

                    <TimeRangeFields
                      startTime={item.startTime}
                      endTime={item.endTime}
                      outputDuration={outputDuration}
                      onChange={range => updateTextOverlay(item.id, range)}
                    />
                  </Space>
                ),
              }
            })}
          />
        )}
      </SectionCard>
    </Space>
  )
}

// ---------------------------------------------------------------- 分组 4：HTML 动效

function HtmlMotionSection(props: {
  effects: VisualEffectsConfig
  currentTime: number
  outputDuration: number
  onRunHtmlSandboxAudit?: () => Promise<HtmlSandboxAuditResult>
  onPatch: (patch: Partial<VisualEffectsConfig>) => void
}) {
  const { effects, currentTime, outputDuration, onRunHtmlSandboxAudit, onPatch } = props
  const [openKeys, setOpenKeys] = useState<string[]>([])
  const [auditing, setAuditing] = useState(false)
  const [auditResult, setAuditResult] = useState<{
    ok: boolean
    title: string
    detail: string
  } | null>(null)

  const addFromTemplate = (templateId: Exclude<HtmlMotionTemplateId, 'custom'>) => {
    const meta = HTML_TEMPLATE_META[templateId]
    const span = computeDefaultTimeSpan(currentTime, outputDuration, 4)
    const item: HtmlMotionOverlayItem = {
      id: createEffectId('html'),
      label: `${meta.name} #${effects.htmlMotions.length + 1}`,
      templateId,
      htmlTemplate: HTML_MOTION_TEMPLATES[templateId],
      params: {
        title: meta.title,
        subtitle: meta.subtitle,
        accentColor: meta.accentColor,
        valueFrom: meta.valueFrom,
        valueTo: meta.valueTo,
        unit: meta.unit,
      },
      x: meta.x,
      y: meta.y,
      width: meta.width,
      height: meta.height,
      zIndex: 30 + effects.htmlMotions.length,
      startTime: span.startTime,
      endTime: span.endTime,
      enabled: true,
    }
    onPatch({ htmlMotions: [...effects.htmlMotions, item] })
    setOpenKeys([item.id])
  }

  const updateHtmlMotion = (id: string, patch: Partial<HtmlMotionOverlayItem>) => {
    onPatch({
      htmlMotions: effects.htmlMotions.map(h => (h.id === id ? { ...h, ...patch } : h)),
    })
  }

  const updateHtmlParams = (id: string, paramPatch: Partial<HtmlMotionOverlayItem['params']>) => {
    onPatch({
      htmlMotions: effects.htmlMotions.map(h =>
        h.id === id ? { ...h, params: { ...h.params, ...paramPatch } } : h,
      ),
    })
  }

  const removeHtmlMotion = (id: string) => {
    onPatch({ htmlMotions: effects.htmlMotions.filter(h => h.id !== id) })
  }

  const handleRunSandboxAudit = async () => {
    setAuditing(true)
    try {
      if (onRunHtmlSandboxAudit) {
        const res = await onRunHtmlSandboxAudit()
        setAuditResult({
          ok: res.allIsolated,
          title: res.allIsolated ? '沙箱隔离验证通过' : '沙箱隔离存在风险',
          detail: res.detail,
        })
        return
      }
      if (!window.dogsc?.testHtmlSandboxSecurity) {
        setAuditResult({
          ok: false,
          title: '未检测到桌面端沙箱接口',
          detail: '当前运行环境未挂载 window.dogsc.testHtmlSandboxSecurity，请在 Electron 桌面端内验证。',
        })
        return
      }
      const res = await window.dogsc.testHtmlSandboxSecurity()
      const checks = [
        `require 隔离：${!res.hasRequire ? '通过' : '泄漏'}`,
        `process 隔离：${!res.hasProcess ? '通过' : '泄漏'}`,
        `dogsc 桥隔离：${!res.hasDogscBridge ? '通过' : '泄漏'}`,
        `外网 HTTP 拦截：${res.httpFetchBlocked ? '已拦截' : '未拦截'}`,
        `本地 file:// 拦截：${res.fileFetchBlocked ? '已拦截' : '未拦截'}`,
      ]
      setAuditResult({
        ok: res.allIsolated,
        title: res.allIsolated ? '沙箱隔离验证全部通过（5/5）' : '沙箱隔离检查未全部通过',
        detail: checks.join('；'),
      })
    } catch (err) {
      setAuditResult({
        ok: false,
        title: '沙箱安全验证执行失败',
        detail: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setAuditing(false)
    }
  }

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <SectionCard title={`受限沙箱 HTML 动效（${effects.htmlMotions.length}）`}>
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Space wrap size={4}>
            <Button size="small" icon={<PlusOutlined />} onClick={() => addFromTemplate('lowerThird')}>
              标题字幕条
            </Button>
            <Button size="small" icon={<PlusOutlined />} onClick={() => addFromTemplate('kpiCounter')}>
              动态数字卡片
            </Button>
            <Button size="small" icon={<PlusOutlined />} onClick={() => addFromTemplate('calloutCard')}>
              重点提示卡
            </Button>
          </Space>

          {effects.htmlMotions.length === 0 ? (
            <EmptyHint text="从上方模板一键添加零外链、确定性时间驱动的 HTML 动效卡片。" />
          ) : (
            <Collapse
              size="small"
              activeKey={openKeys}
              onChange={keys => setOpenKeys(Array.isArray(keys) ? keys : [keys])}
              items={effects.htmlMotions.map(item => {
                const tplTag =
                  item.templateId === 'custom'
                    ? '自定义'
                    : HTML_TEMPLATE_META[item.templateId]?.name ?? item.templateId
                return {
                  key: item.id,
                  label: (
                    <Space size={4}>
                      <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 10 }}>
                        {tplTag}
                      </Tag>
                      <span style={{ fontSize: 12 }}>{item.label}</span>
                    </Space>
                  ),
                  extra: (
                    <ItemHeaderActions
                      enabled={item.enabled}
                      onToggle={enabled => updateHtmlMotion(item.id, { enabled })}
                      onDelete={() => removeHtmlMotion(item.id)}
                    />
                  ),
                  children: (
                    <Space direction="vertical" size="small" style={{ width: '100%' }}>
                      <Field label="标题">
                        <Input
                          size="small"
                          value={item.params.title}
                          onChange={e => updateHtmlParams(item.id, { title: e.target.value })}
                        />
                      </Field>

                      <Field label="副标题">
                        <Input
                          size="small"
                          value={item.params.subtitle}
                          onChange={e => updateHtmlParams(item.id, { subtitle: e.target.value })}
                        />
                      </Field>

                      <Row gutter={6} align="middle">
                        <Col span={12}>
                          <Field label="强调色">
                            <ColorPicker
                              size="small"
                              showText
                              value={item.params.accentColor}
                              onChange={color =>
                                updateHtmlParams(item.id, { accentColor: color.toHexString() })
                              }
                            />
                          </Field>
                        </Col>
                        <Col span={12}>
                          <Field label="层级 zIndex">
                            <InputNumber
                              size="small"
                              style={{ width: '100%' }}
                              min={0}
                              max={999}
                              value={item.zIndex}
                              onChange={v => {
                                if (typeof v === 'number' && Number.isFinite(v)) {
                                  updateHtmlMotion(item.id, { zIndex: Math.round(v) })
                                }
                              }}
                            />
                          </Field>
                        </Col>
                      </Row>

                      <Row gutter={6}>
                        <Col span={8}>
                          <Field label="起始值">
                            <InputNumber
                              size="small"
                              style={{ width: '100%' }}
                              value={item.params.valueFrom}
                              onChange={v => {
                                if (typeof v === 'number' && Number.isFinite(v)) {
                                  updateHtmlParams(item.id, { valueFrom: v })
                                }
                              }}
                            />
                          </Field>
                        </Col>
                        <Col span={8}>
                          <Field label="目标值">
                            <InputNumber
                              size="small"
                              style={{ width: '100%' }}
                              value={item.params.valueTo}
                              onChange={v => {
                                if (typeof v === 'number' && Number.isFinite(v)) {
                                  updateHtmlParams(item.id, { valueTo: v })
                                }
                              }}
                            />
                          </Field>
                        </Col>
                        <Col span={8}>
                          <Field label="单位">
                            <Input
                              size="small"
                              value={item.params.unit}
                              placeholder="%"
                              onChange={e => updateHtmlParams(item.id, { unit: e.target.value })}
                            />
                          </Field>
                        </Col>
                      </Row>

                      <RectFields
                        x={item.x}
                        y={item.y}
                        width={item.width}
                        height={item.height}
                        onChange={rect => updateHtmlMotion(item.id, rect)}
                      />

                      <TimeRangeFields
                        startTime={item.startTime}
                        endTime={item.endTime}
                        outputDuration={outputDuration}
                        onChange={range => updateHtmlMotion(item.id, range)}
                      />

                      <Collapse
                        size="small"
                        ghost
                        items={[
                          {
                            key: 'code',
                            label: (
                              <Space size={4} style={{ fontSize: 11, color: '#a6a6a6' }}>
                                <CodeOutlined />
                                <span>自定义 HTML 代码（受限沙箱）</span>
                              </Space>
                            ),
                            children: (
                              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                                <Input.TextArea
                                  size="small"
                                  rows={6}
                                  value={item.htmlTemplate}
                                  style={{
                                    fontFamily: 'Consolas, "Courier New", monospace',
                                    fontSize: 11,
                                  }}
                                  onChange={e =>
                                    updateHtmlMotion(item.id, {
                                      templateId: 'custom',
                                      htmlTemplate: e.target.value,
                                    })
                                  }
                                />
                                <Typography.Text style={{ fontSize: 11, color: '#737373' }}>
                                  需实现 window.__dogscRenderFrame(t, dur, params)；沙箱已禁止外网与本地文件访问。
                                </Typography.Text>
                              </Space>
                            ),
                          },
                        ]}
                      />
                    </Space>
                  ),
                }
              })}
            />
          )}
        </Space>
      </SectionCard>

      <Divider style={{ margin: '4px 0' }} />

      <SectionCard title="沙箱隔离安全审计">
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Button
            size="small"
            block
            icon={<SafetyCertificateOutlined />}
            loading={auditing}
            onClick={handleRunSandboxAudit}
          >
            验证沙箱隔离安全
          </Button>
          {auditResult && (
            <Alert
              type={auditResult.ok ? 'success' : 'error'}
              showIcon
              message={auditResult.title}
              description={auditResult.detail}
              style={{ fontSize: 11 }}
            />
          )}
        </Space>
      </SectionCard>
    </Space>
  )
}

// ---------------------------------------------------------------- 通用紧凑子控件

function SectionCard(props: {
  title: string
  extra?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div
      style={{
        padding: 10,
        borderRadius: 8,
        background: 'rgba(255,255,255,0.025)',
        border: '1px solid rgba(255,255,255,0.08)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          marginBottom: 8,
          flexWrap: 'wrap',
        }}
      >
        <span style={{ fontSize: 12, fontWeight: 600, color: '#e6e6e6' }}>{props.title}</span>
        {props.extra}
      </div>
      {props.children}
    </div>
  )
}

function Field(props: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ color: '#8c8c8c', fontSize: 11, marginBottom: 4 }}>{props.label}</div>
      {props.children}
    </div>
  )
}

function SwitchRow(props: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
      <span style={{ fontSize: 11, color: props.disabled ? '#595959' : '#bfbfbf' }}>{props.label}</span>
      <Switch size="small" checked={props.checked} disabled={props.disabled} onChange={props.onChange} />
    </div>
  )
}

function EmptyHint(props: { text: string }) {
  return <div style={{ fontSize: 11, color: '#737373', lineHeight: 1.5 }}>{props.text}</div>
}

function ItemHeaderActions(props: {
  enabled: boolean
  onToggle: (enabled: boolean) => void
  onDelete: () => void
}) {
  return (
    <Space size={4} onClick={e => e.stopPropagation()}>
      <Switch size="small" checked={props.enabled} onChange={props.onToggle} />
      <Button
        size="small"
        type="text"
        danger
        icon={<DeleteOutlined />}
        onClick={props.onDelete}
        style={{ paddingInline: 4 }}
      />
    </Space>
  )
}

function RectFields(props: {
  x: number
  y: number
  width: number
  height: number
  onChange: (patch: { x?: number; y?: number; width?: number; height?: number }) => void
}) {
  return (
    <Field label="位置与尺寸（0 ~ 1）">
      <Row gutter={[6, 6]}>
        <Col span={12}>
          <InputNumber
            size="small"
            style={{ width: '100%' }}
            addonBefore="X"
            min={0}
            max={1}
            step={0.02}
            value={props.x}
            onChange={v => {
              if (typeof v === 'number' && Number.isFinite(v)) props.onChange({ x: clamp01(v) })
            }}
          />
        </Col>
        <Col span={12}>
          <InputNumber
            size="small"
            style={{ width: '100%' }}
            addonBefore="Y"
            min={0}
            max={1}
            step={0.02}
            value={props.y}
            onChange={v => {
              if (typeof v === 'number' && Number.isFinite(v)) props.onChange({ y: clamp01(v) })
            }}
          />
        </Col>
        <Col span={12}>
          <InputNumber
            size="small"
            style={{ width: '100%' }}
            addonBefore="宽"
            min={0.02}
            max={1}
            step={0.02}
            value={props.width}
            onChange={v => {
              if (typeof v === 'number' && Number.isFinite(v)) {
                props.onChange({ width: clamp01(v, 0.02, 1) })
              }
            }}
          />
        </Col>
        <Col span={12}>
          <InputNumber
            size="small"
            style={{ width: '100%' }}
            addonBefore="高"
            min={0.02}
            max={1}
            step={0.02}
            value={props.height}
            onChange={v => {
              if (typeof v === 'number' && Number.isFinite(v)) {
                props.onChange({ height: clamp01(v, 0.02, 1) })
              }
            }}
          />
        </Col>
      </Row>
    </Field>
  )
}

function TimeRangeFields(props: {
  startTime: number
  endTime: number
  outputDuration: number
  onChange: (patch: { startTime: number; endTime: number }) => void
}) {
  const maxTime = Math.max(props.outputDuration > 0 ? props.outputDuration : 600, props.endTime + 60, 600)
  return (
    <Field label="起止时间（秒）">
      <Row gutter={6}>
        <Col span={12}>
          <InputNumber
            size="small"
            style={{ width: '100%' }}
            addonBefore="起"
            min={0}
            max={maxTime}
            step={0.1}
            value={props.startTime}
            onChange={v => {
              if (typeof v === 'number' && Number.isFinite(v)) {
                const startTime = round2(Math.max(0, v))
                const endTime = startTime >= props.endTime ? round2(startTime + 0.2) : props.endTime
                props.onChange({ startTime, endTime })
              }
            }}
          />
        </Col>
        <Col span={12}>
          <InputNumber
            size="small"
            style={{ width: '100%' }}
            addonBefore="止"
            min={round2(props.startTime + 0.1)}
            max={maxTime}
            step={0.1}
            value={props.endTime}
            onChange={v => {
              if (typeof v === 'number' && Number.isFinite(v)) {
                const endTime = round2(Math.max(props.startTime + 0.1, v))
                props.onChange({ startTime: props.startTime, endTime })
              }
            }}
          />
        </Col>
      </Row>
    </Field>
  )
}
