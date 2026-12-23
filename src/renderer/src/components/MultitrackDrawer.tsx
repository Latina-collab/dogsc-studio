/**
 * DogSC Windows — 多轨非线性剪辑与高级编辑抽屉（D1 / D2 / D3 / D6 / D7 / D8 / D9）。
 */
import { useState } from 'react'
import {
  Button,
  Checkbox,
  Col,
  Divider,
  Drawer,
  InputNumber,
  Row,
  Select,
  Slider,
  Space,
  Switch,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd'
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CopyOutlined,
  DeleteOutlined,
  LockOutlined,
  PlusOutlined,
  SnippetsOutlined,
  UnlockOutlined,
} from '@ant-design/icons'
import type { ProjectMediaItem, TimelineTrackDefinition } from '../../../project-types'
import {
  DEFAULT_PIP_CONFIG,
  integrateSpeedCurveOutputDuration,
  sanitizeSpeedCurve,
  type CopiedEffectsPayload,
  type EffectCopyGroup,
  type FreezeFrameItem,
  type PipMaskShape,
  type PipOverlayConfig,
  type SegmentEffectsMap,
  type SpeedCurveConfig,
} from '../core/MultitrackEditingEngine'

export interface MultitrackDrawerProps {
  open: boolean
  onClose: () => void
  currentTime: number
  outputDuration: number
  sourceDuration: number
  mediaPool: ProjectMediaItem[]
  primarySegments: {
    id: string
    sourceStart: number
    sourceDuration: number
    playbackRate: number
    outputStart?: number
    outputEnd?: number
    mediaName: string
  }[]
  selectedSegmentId?: string | null
  segmentEffects?: SegmentEffectsMap
  tracks: TimelineTrackDefinition[]
  freezes: FreezeFrameItem[]
  pipOverlays: PipOverlayConfig[]
  speedCurve: SpeedCurveConfig
  copiedEffects: CopiedEffectsPayload | null
  onAppendVideoDialog: () => void
  onReorderPrimarySegment: (fromIdx: number, toIdx: number) => void
  onRemovePrimarySegment: (segId: string) => void
  onAddTrack: (kind: TimelineTrackDefinition['kind'], name: string) => void
  onUpdateTrack: (trackId: string, patch: Partial<TimelineTrackDefinition>) => void
  onMoveTrackClip: (trackId: string, clipId: string, newOutputStart: number) => void
  onRemoveTrackClip: (trackId: string, clipId: string) => void
  onInsertFreeze: (holdDuration: number) => void
  onRemoveFreeze: (freezeId: string) => void
  onUpdatePipOverlays: (next: PipOverlayConfig[]) => void
  onPickPipMediaDialog: () => void
  onCopyEffects: (groups: EffectCopyGroup[], sourceSegmentId?: string) => void
  onPasteEffects: (groups: EffectCopyGroup[]) => void
  onPasteEffectsToSegments?: (groups: EffectCopyGroup[], targetSegmentIds: string[]) => void
  onUpdateSpeedCurve: (next: SpeedCurveConfig) => void
}

const EFFECT_GROUP_OPTIONS: { label: string; value: EffectCopyGroup }[] = [
  { label: '画布样式（背景/裁切/圆角/边框）', value: 'canvasStyle' },
  { label: '3D 透视运镜', value: 'screenMotion' },
  { label: '智能光标与自动运镜', value: 'smartMotion' },
  { label: '高级视觉特效（样机/打码/聚光/标注/文字）', value: 'visualEffects' },
  { label: '画中画与人像美化', value: 'pipOverlays' },
]

export default function MultitrackDrawer(props: MultitrackDrawerProps) {
  const [freezeDur, setFreezeDur] = useState(1.5)
  const [newTrackKind, setNewTrackKind] = useState<TimelineTrackDefinition['kind']>('effect')
  const [selectedGroups, setSelectedGroups] = useState<EffectCopyGroup[]>([
    'canvasStyle',
    'screenMotion',
    'smartMotion',
    'visualEffects',
    'pipOverlays',
  ])
  const [copySourceSegmentId, setCopySourceSegmentId] = useState<string | undefined>(undefined)
  const [pasteTargetSegmentIds, setPasteTargetSegmentIds] = useState<string[]>([])

  const videoMediaItems = props.mediaPool.filter(m => m.kind === 'video' || m.kind === 'image')
  const curveOutDur =
    props.speedCurve.enabled && props.sourceDuration > 0
      ? integrateSpeedCurveOutputDuration(props.sourceDuration, props.speedCurve.points)
      : props.outputDuration

  const addPipFromMedia = (mediaId: string) => {
    const m = props.mediaPool.find(x => x.id === mediaId)
    if (!m) return
    const next: PipOverlayConfig = {
      ...DEFAULT_PIP_CONFIG,
      id: `pip-${Date.now()}`,
      mediaId: m.id,
      label: m.name || '画中画',
      startTime: Number(props.currentTime.toFixed(2)),
      endTime: Number(Math.max(props.currentTime + 2, props.outputDuration || props.currentTime + 3).toFixed(2)),
    }
    props.onUpdatePipOverlays([...props.pipOverlays, next])
    message.success(`已添加画中画：${next.label}`)
  }

  const updatePip = (id: string, patch: Partial<PipOverlayConfig>) => {
    props.onUpdatePipOverlays(props.pipOverlays.map(p => (p.id === id ? { ...p, ...patch } : p)))
  }

  const applyCurvePreset = (kind: 'slow05' | 'rampUp' | 'climaxSlow') => {
    const dur = Math.max(props.sourceDuration || 4, 0.5)
    const points =
      kind === 'slow05'
        ? [
            { sourceTime: 0, rate: 0.5 },
            { sourceTime: dur, rate: 0.5 },
          ]
        : kind === 'rampUp'
          ? [
              { sourceTime: 0, rate: 0.5 },
              { sourceTime: dur * 0.5, rate: 1.0 },
              { sourceTime: dur, rate: 2.5 },
            ]
          : [
              { sourceTime: 0, rate: 1.5 },
              { sourceTime: dur * 0.35, rate: 0.35 },
              { sourceTime: dur * 0.65, rate: 0.35 },
              { sourceTime: dur, rate: 1.5 },
            ]
    props.onUpdateSpeedCurve({ enabled: true, points: sanitizeSpeedCurve(points, dur) })
  }

  return (
    <Drawer
      title="多轨剪辑"
      open={props.open}
      onClose={props.onClose}
      width={560}
      destroyOnClose={false}
    >
      <Tabs
        size="small"
        items={[
          {
            key: 'tracks',
            label: '合轨与多轨',
            children: (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Typography.Text strong>主视频拼接序列（D1 · {props.primarySegments.length} 段）</Typography.Text>
                  <Button size="small" type="primary" icon={<PlusOutlined />} onClick={props.onAppendVideoDialog}>
                    追加拼接视频
                  </Button>
                </div>
                {props.primarySegments.map((seg, idx) => (
                  <div
                    key={seg.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 10px',
                      background: '#1c1c1c',
                      border: '1px solid #303030',
                      borderRadius: 6,
                    }}
                  >
                    <div>
                      <Typography.Text style={{ color: '#e5e5e5', fontSize: 12 }}>
                        #{idx + 1} {seg.mediaName}
                      </Typography.Text>
                      <div style={{ color: '#8c8c8c', fontSize: 11 }}>
                        源 {seg.sourceStart.toFixed(2)}s · 时长 {seg.sourceDuration.toFixed(2)}s · {seg.playbackRate}×
                      </div>
                    </div>
                    <Space size={4}>
                      <Button
                        size="small"
                        icon={<ArrowUpOutlined />}
                        disabled={idx === 0}
                        onClick={() => props.onReorderPrimarySegment(idx, idx - 1)}
                      />
                      <Button
                        size="small"
                        icon={<ArrowDownOutlined />}
                        disabled={idx === props.primarySegments.length - 1}
                        onClick={() => props.onReorderPrimarySegment(idx, idx + 1)}
                      />
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        disabled={props.primarySegments.length <= 1}
                        onClick={() => props.onRemovePrimarySegment(seg.id)}
                      />
                    </Space>
                  </div>
                ))}

                <Divider style={{ margin: '6px 0' }} />

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Typography.Text strong>多轨时间线管理（D2 · {props.tracks.length} 轨）</Typography.Text>
                  <Space size={6}>
                    <Select
                      size="small"
                      style={{ width: 96 }}
                      value={newTrackKind}
                      options={[
                        { value: 'video', label: '视频轨' },
                        { value: 'pip', label: '画中画轨' },
                        { value: 'audio', label: '音频轨' },
                        { value: 'bgm', label: 'BGM轨' },
                        { value: 'subtitle', label: '字幕轨' },
                        { value: 'effect', label: '特效轨' },
                      ]}
                      onChange={v => setNewTrackKind(v)}
                    />
                    <Button
                      size="small"
                      icon={<PlusOutlined />}
                      onClick={() => props.onAddTrack(newTrackKind, `新建${newTrackKind}轨`)}
                    >
                      新建轨道
                    </Button>
                  </Space>
                </div>

                {props.tracks.map(tr => (
                  <div
                    key={tr.id}
                    style={{
                      padding: '8px 10px',
                      background: '#1a1a1a',
                      border: '1px solid #303030',
                      borderRadius: 6,
                      opacity: tr.disabled ? 0.55 : 1,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Space size={6}>
                        <Tag>{tr.kind}</Tag>
                        <Typography.Text style={{ color: '#e5e5e5', fontSize: 12 }}>{tr.name}</Typography.Text>
                        <Typography.Text style={{ color: '#8c8c8c', fontSize: 11 }}>
                          层级 {tr.zIndex} · {tr.clips.length} 片段
                        </Typography.Text>
                      </Space>
                      <Space size={6}>
                        <InputNumber
                          size="small"
                          min={0}
                          max={999}
                          value={tr.zIndex}
                          style={{ width: 62 }}
                          disabled={tr.locked}
                          onChange={v => props.onUpdateTrack(tr.id, { zIndex: v ?? tr.zIndex })}
                        />
                        <Button
                          size="small"
                          type={tr.locked ? 'primary' : 'default'}
                          icon={tr.locked ? <LockOutlined /> : <UnlockOutlined />}
                          onClick={() => props.onUpdateTrack(tr.id, { locked: !tr.locked })}
                        >
                          {tr.locked ? '已锁' : '锁定'}
                        </Button>
                        <Switch
                          size="small"
                          checked={!tr.disabled}
                          disabled={tr.locked}
                          onChange={enabled => props.onUpdateTrack(tr.id, { disabled: !enabled })}
                        />
                      </Space>
                    </div>
                    {tr.clips.length > 0 && (
                      <Space direction="vertical" size={4} style={{ width: '100%', marginTop: 8 }}>
                        {tr.clips.map(clip => (
                          <div
                            key={clip.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              fontSize: 11,
                              color: '#bfbfbf',
                              paddingLeft: 8,
                            }}
                          >
                            <span>
                              {clip.label}（{clip.outputDuration.toFixed(2)}s）
                            </span>
                            <Space size={6}>
                              <InputNumber
                                size="small"
                                min={0}
                                step={0.1}
                                addonBefore="起点"
                                addonAfter="s"
                                value={Number(clip.outputStart.toFixed(2))}
                                disabled={tr.locked}
                                style={{ width: 120 }}
                                onChange={v => props.onMoveTrackClip(tr.id, clip.id, Math.max(0, v ?? 0))}
                              />
                              <Button
                                size="small"
                                danger
                                type="text"
                                icon={<DeleteOutlined />}
                                disabled={tr.locked}
                                onClick={() => props.onRemoveTrackClip(tr.id, clip.id)}
                              />
                            </Space>
                          </div>
                        ))}
                      </Space>
                    )}
                  </div>
                ))}
              </Space>
            ),
          },
          {
            key: 'freeze',
            label: `定格帧 (${props.freezes.length})`,
            children: (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  在当前播放头（{props.currentTime.toFixed(2)}s）插入定格帧并保持指定时长，所有未锁定轨道的后续片段自动波纹顺移。
                </Typography.Text>
                <Space>
                  <InputNumber
                    size="small"
                    min={0.2}
                    max={15}
                    step={0.1}
                    value={freezeDur}
                    addonBefore="保持时长"
                    addonAfter="s"
                    onChange={v => setFreezeDur(v ?? 1.5)}
                  />
                  <Button
                    size="small"
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={() => props.onInsertFreeze(freezeDur)}
                  >
                    插入定格帧
                  </Button>
                </Space>
                {props.freezes.map(f => (
                  <div
                    key={f.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 10px',
                      background: '#1c1c1c',
                      border: '1px solid #303030',
                      borderRadius: 6,
                    }}
                  >
                    <span style={{ color: '#e5e5e5', fontSize: 12 }}>
                      {f.label} · 起点 {f.outputStart.toFixed(2)}s · 保持 {f.holdDuration.toFixed(2)}s（锁源帧 {f.sourceTime.toFixed(2)}s）
                    </span>
                    <Button size="small" danger icon={<DeleteOutlined />} onClick={() => props.onRemoveFreeze(f.id)} />
                  </div>
                ))}
              </Space>
            ),
          },
          {
            key: 'pip',
            label: `画中画与人像 (${props.pipOverlays.length})`,
            children: (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                <Space wrap>
                  <Button size="small" type="primary" icon={<PlusOutlined />} onClick={props.onPickPipMediaDialog}>
                    导入外部视频为画中画
                  </Button>
                  {videoMediaItems.length > 0 && (
                    <Select
                      size="small"
                      style={{ width: 200 }}
                      placeholder="从工程媒体池添加画中画…"
                      value={undefined}
                      options={videoMediaItems.map(m => ({ value: m.id, label: m.name }))}
                      onChange={id => { if (id) addPipFromMedia(id) }}
                    />
                  )}
                </Space>
                {props.pipOverlays.map(pip => (
                  <div
                    key={pip.id}
                    style={{
                      padding: '10px 12px',
                      background: '#1c1c1c',
                      border: '1px solid #303030',
                      borderRadius: 6,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                      <Space>
                        <Switch size="small" checked={pip.enabled} onChange={v => updatePip(pip.id, { enabled: v })} />
                        <Typography.Text strong style={{ fontSize: 12 }}>{pip.label}</Typography.Text>
                      </Space>
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        onClick={() => props.onUpdatePipOverlays(props.pipOverlays.filter(p => p.id !== pip.id))}
                      />
                    </div>
                    <Row gutter={[8, 6]}>
                      <Col span={6}>
                        <InputNumber size="small" min={0} max={1} step={0.05} addonBefore="X" value={pip.x} style={{ width: '100%' }} onChange={v => updatePip(pip.id, { x: v ?? 0.7 })} />
                      </Col>
                      <Col span={6}>
                        <InputNumber size="small" min={0} max={1} step={0.05} addonBefore="Y" value={pip.y} style={{ width: '100%' }} onChange={v => updatePip(pip.id, { y: v ?? 0.65 })} />
                      </Col>
                      <Col span={6}>
                        <InputNumber size="small" min={0.08} max={1} step={0.05} addonBefore="宽" value={pip.width} style={{ width: '100%' }} onChange={v => updatePip(pip.id, { width: v ?? 0.24 })} />
                      </Col>
                      <Col span={6}>
                        <InputNumber size="small" min={0.08} max={1} step={0.05} addonBefore="高" value={pip.height} style={{ width: '100%' }} onChange={v => updatePip(pip.id, { height: v ?? 0.24 })} />
                      </Col>
                      <Col span={8}>
                        <Select
                          size="small"
                          style={{ width: '100%' }}
                          value={pip.maskShape}
                          options={[
                            { value: 'circle', label: '圆形蒙版' },
                            { value: 'rounded', label: '圆角矩形' },
                            { value: 'ellipse', label: '椭圆蒙版' },
                            { value: 'rect', label: '直角矩形' },
                          ]}
                          onChange={v => updatePip(pip.id, { maskShape: v as PipMaskShape })}
                        />
                      </Col>
                      <Col span={8}>
                        <InputNumber size="small" min={0} step={0.1} addonBefore="起" value={pip.startTime} style={{ width: '100%' }} onChange={v => updatePip(pip.id, { startTime: v ?? 0 })} />
                      </Col>
                      <Col span={8}>
                        <InputNumber size="small" min={0.1} step={0.1} addonBefore="止" value={pip.endTime} style={{ width: '100%' }} onChange={v => updatePip(pip.id, { endTime: v ?? 5 })} />
                      </Col>
                    </Row>
                    <Divider style={{ margin: '8px 0' }} />
                    <Space direction="vertical" size={4} style={{ width: '100%' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 12, color: '#d9d9d9' }}>人像美化（D7 · 关闭即恢复原素材）</span>
                        <Switch size="small" checked={pip.beautyEnabled} onChange={v => updatePip(pip.id, { beautyEnabled: v })} />
                      </div>
                      {pip.beautyEnabled && (
                        <Row gutter={8}>
                          <Col span={8}>
                            <div style={{ fontSize: 11, color: '#8c8c8c' }}>磨皮 {Math.round(pip.beautySmooth * 100)}%</div>
                            <Slider min={0} max={1} step={0.05} value={pip.beautySmooth} onChange={v => updatePip(pip.id, { beautySmooth: v })} />
                          </Col>
                          <Col span={8}>
                            <div style={{ fontSize: 11, color: '#8c8c8c' }}>提亮 {Math.round(pip.beautyBrighten * 100)}%</div>
                            <Slider min={0} max={1} step={0.05} value={pip.beautyBrighten} onChange={v => updatePip(pip.id, { beautyBrighten: v })} />
                          </Col>
                          <Col span={8}>
                            <div style={{ fontSize: 11, color: '#8c8c8c' }}>红润 {Math.round(pip.beautyWarmth * 100)}%</div>
                            <Slider min={-0.5} max={1} step={0.05} value={pip.beautyWarmth} onChange={v => updatePip(pip.id, { beautyWarmth: v })} />
                          </Col>
                        </Row>
                      )}
                    </Space>
                  </div>
                ))}
              </Space>
            ),
          },
          {
            key: 'copy',
            label: '特效复制粘贴',
            children: (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  勾选效果组，可从指定片段复制并批量粘贴到多个目标片段（自动校准各片段时间区间、深拷贝隔离、一步撤销）。
                </Typography.Text>
                <div>
                  <Typography.Text style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>复制来源片段（留空表示当前选中/全局）</Typography.Text>
                  <Select
                    size="small"
                    allowClear
                    style={{ width: '100%' }}
                    placeholder="当前选中片段或工程全局"
                    value={copySourceSegmentId}
                    onChange={v => setCopySourceSegmentId(v)}
                    options={props.primarySegments.map((s, idx) => ({
                      value: s.id,
                      label: `片段 #${idx + 1} · ${s.mediaName} (${(s.outputStart ?? 0).toFixed(2)}s–${(s.outputEnd ?? (s.sourceDuration / s.playbackRate)).toFixed(2)}s)${props.segmentEffects?.[s.id] ? ' [已自定义]' : ''}`,
                    }))}
                  />
                </div>
                <Checkbox.Group
                  style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                  options={EFFECT_GROUP_OPTIONS}
                  value={selectedGroups}
                  onChange={vals => setSelectedGroups(vals as EffectCopyGroup[])}
                />
                <div>
                  <Typography.Text style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>粘贴目标片段（可多选，未选片段保持原样）</Typography.Text>
                  <Select
                    size="small"
                    mode="multiple"
                    allowClear
                    style={{ width: '100%' }}
                    placeholder="选择一个或多个目标片段…"
                    value={pasteTargetSegmentIds}
                    onChange={vals => setPasteTargetSegmentIds(vals)}
                    options={props.primarySegments.map((s, idx) => ({
                      value: s.id,
                      label: `片段 #${idx + 1} · ${s.mediaName} (${(s.outputStart ?? 0).toFixed(2)}s–${(s.outputEnd ?? (s.sourceDuration / s.playbackRate)).toFixed(2)}s)`,
                    }))}
                  />
                </div>
                <Space wrap>
                  <Button
                    type="primary"
                    icon={<CopyOutlined />}
                    disabled={selectedGroups.length === 0}
                    onClick={() => props.onCopyEffects(selectedGroups, copySourceSegmentId ?? props.selectedSegmentId ?? undefined)}
                  >
                    复制所选特效
                  </Button>
                  <Button
                    type="primary"
                    ghost
                    icon={<SnippetsOutlined />}
                    disabled={!props.copiedEffects || selectedGroups.length === 0 || pasteTargetSegmentIds.length === 0 || !props.onPasteEffectsToSegments}
                    onClick={() => props.onPasteEffectsToSegments?.(selectedGroups, pasteTargetSegmentIds)}
                  >
                    粘贴到所选 {pasteTargetSegmentIds.length} 个片段
                  </Button>
                  <Button
                    icon={<SnippetsOutlined />}
                    disabled={!props.copiedEffects || selectedGroups.length === 0}
                    onClick={() => props.onPasteEffects(selectedGroups)}
                  >
                    粘贴到当前工程全局
                  </Button>
                </Space>
                {props.copiedEffects && (
                  <Tag color="blue">
                    剪贴板已缓存 {props.copiedEffects.groups.length} 组特效{props.copiedEffects.sourceClipId ? `（源自片段 ${props.copiedEffects.sourceClipId.slice(0, 8)}）` : ''}（{new Date(props.copiedEffects.copiedAt).toLocaleTimeString()}）
                  </Tag>
                )}
              </Space>
            ),
          },
          {
            key: 'curve',
            label: '变速曲线',
            children: (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: '#e5e5e5' }}>启用曲线变速（D9 · 支持 0.25× 慢动作）</span>
                  <Switch
                    size="small"
                    checked={props.speedCurve.enabled}
                    onChange={enabled => {
                      const dur = Math.max(props.sourceDuration || 4, 0.5)
                      const pts =
                        props.speedCurve.points.length >= 2
                          ? props.speedCurve.points
                          : [
                              { sourceTime: 0, rate: 1 },
                              { sourceTime: dur, rate: 1 },
                            ]
                      props.onUpdateSpeedCurve({ enabled, points: sanitizeSpeedCurve(pts, dur) })
                    }}
                  />
                </div>
                <Space size={6} wrap>
                  <Button size="small" onClick={() => applyCurvePreset('slow05')}>全程慢放 0.5×</Button>
                  <Button size="small" onClick={() => applyCurvePreset('rampUp')}>先慢后快</Button>
                  <Button size="small" onClick={() => applyCurvePreset('climaxSlow')}>高潮慢动作</Button>
                </Space>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  源时长 {props.sourceDuration.toFixed(2)}s → 积分后预计输出时长 <strong style={{ color: '#73d13d' }}>{curveOutDur.toFixed(2)}s</strong>
                </Typography.Text>
                {props.speedCurve.points.map((pt, idx) => (
                  <Row key={idx} gutter={8} align="middle">
                    <Col span={10}>
                      <InputNumber
                        size="small"
                        min={0}
                        max={Math.max(props.sourceDuration, 0.1)}
                        step={0.1}
                        addonBefore="源时刻"
                        addonAfter="s"
                        value={Number(pt.sourceTime.toFixed(2))}
                        style={{ width: '100%' }}
                        onChange={v => {
                          const next = props.speedCurve.points.map((p, i) =>
                            i === idx ? { ...p, sourceTime: v ?? p.sourceTime } : p
                          )
                          props.onUpdateSpeedCurve({
                            ...props.speedCurve,
                            points: sanitizeSpeedCurve(next, Math.max(props.sourceDuration, 0.1)),
                          })
                        }}
                      />
                    </Col>
                    <Col span={10}>
                      <InputNumber
                        size="small"
                        min={0.25}
                        max={8}
                        step={0.05}
                        addonBefore="倍速"
                        addonAfter="×"
                        value={Number(pt.rate.toFixed(2))}
                        style={{ width: '100%' }}
                        onChange={v => {
                          const next = props.speedCurve.points.map((p, i) =>
                            i === idx ? { ...p, rate: v ?? p.rate } : p
                          )
                          props.onUpdateSpeedCurve({
                            ...props.speedCurve,
                            points: sanitizeSpeedCurve(next, Math.max(props.sourceDuration, 0.1)),
                          })
                        }}
                      />
                    </Col>
                    <Col span={4}>
                      <Button
                        size="small"
                        danger
                        disabled={props.speedCurve.points.length <= 2}
                        icon={<DeleteOutlined />}
                        onClick={() => {
                          const next = props.speedCurve.points.filter((_, i) => i !== idx)
                          props.onUpdateSpeedCurve({
                            ...props.speedCurve,
                            points: sanitizeSpeedCurve(next, Math.max(props.sourceDuration, 0.1)),
                          })
                        }}
                      />
                    </Col>
                  </Row>
                ))}
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => {
                    const dur = Math.max(props.sourceDuration || 4, 0.5)
                    const next = [...props.speedCurve.points, { sourceTime: dur * 0.5, rate: 0.5 }]
                    props.onUpdateSpeedCurve({ enabled: true, points: sanitizeSpeedCurve(next, dur) })
                  }}
                >
                  添加曲线控制点
                </Button>
              </Space>
            ),
          },
        ]}
      />
    </Drawer>
  )
}
