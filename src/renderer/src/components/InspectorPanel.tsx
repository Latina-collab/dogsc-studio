/**
 * 检查器面板：右侧参数区，对应原版的 EditorInspectorView。
 *
 * Swift source: Sources/DogSCApp/EditorInspectorView.swift @ 567fd6e
 * 原版标签页：画面（比例/背景/样机）、运镜（缩放/跟随/3D）、
 *            光标（样式/点击反馈）、音频、导出设置。
 *
 * 当前状态：
 *   - 画面页：背景来源（图案/动态流/图片/视频）+ 密度/不透明度/圆角/阴影/边框 全部接通真实状态
 *   - 开场页：转场预设/时长/错峰/开关，实时驱动画布入场动画
 *   - 光标页：模拟指针样式；真实轨迹与点击动效待接入
 *   - 运镜页：3D 部分已接通真实状态；跟随/自动缩放待 PointerTrack 转写
 *   - 音频页：主音轨音量与静音，预览和导出共用
 */
import { useCallback, useEffect, useState } from 'react'
import {
  Tabs,
  Segmented,
  Slider,
  Switch,
  Select,
  Space,
  Button,
  Row,
  Col,
  ColorPicker,
  InputNumber,
  Input,
  Divider,
  Typography,
  message,
} from 'antd'
import {
  ReloadOutlined,
  RotateLeftOutlined,
  RotateRightOutlined,
  PictureOutlined,
  VideoCameraOutlined,
  SaveOutlined,
  DeleteOutlined,
  CheckOutlined,
} from '@ant-design/icons'
import type { ScenePresetItem } from '../../../export-options'
import type { AvSyncCalibrationOffsets } from '../../../capture-types'
import type {
  SerializedAudioProcessingConfig,
  TimelineTrackDefinition,
} from '../../../project-types'
import { DEFAULT_AUDIO_PROCESSING } from '../core/ProjectExtendedModel'
import {
  DEFAULT_AV_SYNC_OFFSETS,
  clampAvSyncOffsetMs,
  evaluateFlashBeepSync,
} from '../core/AvSyncCalibration'
import {
  DEFAULT_SMART_MOTION_CONFIG,
  type MotionConflictMode,
  type SmartMotionConfig,
} from '../core/SmartMotionTypes'
import { makeClip, type ZoomAnimationClip } from '../core/ZoomAnimation'
import { DEFAULT_VISUAL_EFFECTS, type VisualEffectsConfig } from '../core/VisualEffectsTypes'
import { detectFontAvailability } from '../core/VisualEffectsRenderer'
import EffectsTab from './EffectsTab'
import type { ScreenMotionState } from '../core/ScreenTransform'
import { DEFAULT_SCREEN_MOTION, isIdentityMotion } from '../core/ScreenTransform'
import type {
  BackgroundSource,
  CanvasAspectRatio,
  CanvasStyle,
  CursorClickEffectStyle,
  CursorStyle,
  OpeningSequence,
} from '../core/ProjectModel'
import {
  BACKGROUND_PATTERN_PRESETS,
  CANVAS_ASPECT_RATIOS,
  CURSOR_ASSET_TOUCH_DOT,
  DYNAMIC_BACKGROUND_PRESETS,
  clampedCrop,
  cropFromEdges,
  decodeCanvasStyle,
  decodeOpeningSequence,
  dynamicBackgroundDisplayName,
  encodeCanvasStyle,
} from '../core/ProjectModel'
import { CLICK_EFFECT_OPTIONS, CURSOR_ASSET_OPTIONS } from '../core/BackgroundRender'

export interface InspectorPanelProps {
  volume: number
  onVolumeChange: (volume: number) => void
  activeTab: string
  onTabChange: (k: string) => void
  motion: ScreenMotionState
  onMotionChange: (next: ScreenMotionState) => void
  canvasStyle: CanvasStyle
  onCanvasStyleChange: (next: CanvasStyle) => void
  cursorStyle: CursorStyle
  onCursorStyleChange: (next: CursorStyle) => void
  opening: OpeningSequence
  onOpeningChange: (next: OpeningSequence) => void
  onPickBackgroundMedia: () => void
  /** A3：独立音频轨道列表（系统声/麦克风/BGM等） */
  audioTracks?: TimelineTrackDefinition[]
  onUpdateTrack?: (trackId: string, patch: Partial<TimelineTrackDefinition>) => void
  /** D10：多源音画同步校准偏移（毫秒） */
  avSyncOffsets?: AvSyncCalibrationOffsets
  onAvSyncOffsetsChange?: (next: AvSyncCalibrationOffsets) => void
  /** B2–B10：智能光标与自动/手动运镜配置、手动关键帧与播放头时刻 */
  smartMotion?: SmartMotionConfig
  onSmartMotionChange?: (next: SmartMotionConfig) => void
  manualZoomClips?: ZoomAnimationClip[]
  onManualZoomClipsChange?: (next: ZoomAnimationClip[]) => void
  currentTime?: number
  outputDuration?: number
  pointerEventCount?: number
  /** Stage 5（C5–C10 / C12）：高级视觉特效与片段间转场 */
  visualEffects?: VisualEffectsConfig
  onVisualEffectsChange?: (next: VisualEffectsConfig) => void
  segmentCount?: number
  /** Stage 7（E1–E7）：音频后处理配置、背景音乐导入、音视频分离/重关联 */
  audioProcessing?: SerializedAudioProcessingConfig
  onAudioProcessingChange?: (next: SerializedAudioProcessingConfig) => void
  onPickBgmAudio?: () => void
  onDetachPrimaryAudio?: () => void
  onRelinkPrimaryAudio?: () => void
  isPrimaryAudioDetached?: boolean
  hasPrimaryAsset?: boolean
  onUpdateAudioClip?: (trackId: string, clipId: string, patch: { outputStart?: number; sourceStart?: number; outputDuration?: number }) => void
}

export default function InspectorPanel(props: InspectorPanelProps) {
  return (
    <div className="inspector-body">
      <Tabs
        tabBarGutter={0}
        activeKey={props.activeTab}
        onChange={props.onTabChange}
        size="small"
        items={[
          {
            key: 'canvas',
            label: '画面',
            children: (
              <CanvasTab
                canvasStyle={props.canvasStyle}
                onChange={props.onCanvasStyleChange}
                opening={props.opening}
                onOpeningChange={props.onOpeningChange}
                motion={props.motion}
                onMotionChange={props.onMotionChange}
                onPickBackgroundMedia={props.onPickBackgroundMedia}
              />
            ),
          },
          {
            key: 'motion',
            label: '运镜',
            children: (
              <MotionTab
                motion={props.motion}
                onMotionChange={props.onMotionChange}
                smartMotion={props.smartMotion ?? DEFAULT_SMART_MOTION_CONFIG}
                onSmartMotionChange={props.onSmartMotionChange}
                manualZoomClips={props.manualZoomClips ?? []}
                onManualZoomClipsChange={props.onManualZoomClipsChange}
                currentTime={props.currentTime ?? 0}
                outputDuration={props.outputDuration ?? 0}
              />
            ),
          },
          {
            key: 'opening',
            label: '转场',
            children: (
              <OpeningTab opening={props.opening} onChange={props.onOpeningChange} />
            ),
          },
          {
            key: 'cursor',
            label: '光标',
            children: (
              <CursorTab
                cursorStyle={props.cursorStyle}
                onChange={props.onCursorStyleChange}
                smartMotion={props.smartMotion ?? DEFAULT_SMART_MOTION_CONFIG}
                onSmartMotionChange={props.onSmartMotionChange}
                pointerEventCount={props.pointerEventCount ?? 0}
              />
            ),
          },
          {
            key: 'effects',
            label: '特效',
            children: (
              <EffectsTab
                effects={props.visualEffects ?? DEFAULT_VISUAL_EFFECTS}
                onChange={next => props.onVisualEffectsChange?.(next)}
                currentTime={props.currentTime ?? 0}
                outputDuration={props.outputDuration ?? 0}
                segmentCount={props.segmentCount ?? 1}
                onDetectFont={detectFontAvailability}
              />
            ),
          },
          {
            key: 'audio',
            label: '音频',
            children: (
              <AudioTab
                volume={props.volume}
                onVolumeChange={props.onVolumeChange}
                audioTracks={props.audioTracks ?? []}
                onUpdateTrack={props.onUpdateTrack}
                avSyncOffsets={props.avSyncOffsets ?? DEFAULT_AV_SYNC_OFFSETS}
                onAvSyncOffsetsChange={props.onAvSyncOffsetsChange}
                audioProcessing={props.audioProcessing ?? DEFAULT_AUDIO_PROCESSING}
                onAudioProcessingChange={props.onAudioProcessingChange}
                onPickBgmAudio={props.onPickBgmAudio}
                onDetachPrimaryAudio={props.onDetachPrimaryAudio}
                onRelinkPrimaryAudio={props.onRelinkPrimaryAudio}
                isPrimaryAudioDetached={props.isPrimaryAudioDetached ?? false}
                hasPrimaryAsset={props.hasPrimaryAsset ?? false}
                onUpdateAudioClip={props.onUpdateAudioClip}
              />
            ),
          },
        ]}
      />
    </div>
  )
}

// ---------------------------------------------------------------- 画面

/** 「画面」页：场景预设（C11）+ 比例裁切（C4）+ 背景来源（C2）+ 圆角/阴影/边框（C3） */
function CanvasTab(props: {
  canvasStyle: CanvasStyle
  onChange: (next: CanvasStyle) => void
  opening: OpeningSequence
  onOpeningChange: (next: OpeningSequence) => void
  motion: ScreenMotionState
  onMotionChange: (next: ScreenMotionState) => void
  onPickBackgroundMedia: () => void
}) {
  const { canvasStyle, onChange, opening, onOpeningChange, motion, onMotionChange } = props
  const patch = (part: Partial<CanvasStyle>) => onChange({ ...canvasStyle, ...part })
  const source = canvasStyle.backgroundSource
  const setSource = (next: BackgroundSource) => patch({ backgroundSource: next })

  // C11 场景预设状态
  const [presets, setPresets] = useState<ScenePresetItem[]>([])
  const [presetName, setPresetName] = useState('')
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null)

  const refreshPresets = useCallback(async () => {
    if (!window.dogsc?.loadScenePresets) return
    const list = await window.dogsc.loadScenePresets().catch(() => [])
    setPresets(list)
  }, [])

  useEffect(() => {
    void refreshPresets()
  }, [refreshPresets])

  const handleSavePreset = async (updateId?: string) => {
    const targetName =
      presetName.trim() ||
      (updateId ? presets.find(p => p.id === updateId)?.name : '') ||
      `场景 ${presets.length + 1}`
    const res = await window.dogsc.saveScenePreset({
      id: updateId,
      name: targetName,
      canvasStyle: encodeCanvasStyle(canvasStyle),
      opening: opening as unknown as Record<string, unknown>,
      screenMotion: motion as unknown as Record<string, unknown>,
    })
    if (!res.ok) {
      message.warning(res.error ?? '保存场景预设失败')
      return
    }
    setPresets(res.presets ?? [])
    if (res.preset) setSelectedPresetId(res.preset.id)
    setPresetName('')
    message.success(updateId ? `已更新预设「${targetName}」` : `已保存场景预设「${targetName}」`)
  }

  const handleApplyPreset = (preset: ScenePresetItem) => {
    // 深拷贝解码应用，隔离预设与当前工程及旧工程
    const nextCanvas = decodeCanvasStyle(JSON.parse(JSON.stringify(preset.canvasStyle)))
    onChange(nextCanvas)
    if (preset.opening) {
      onOpeningChange(decodeOpeningSequence(JSON.parse(JSON.stringify(preset.opening))))
    }
    if (preset.screenMotion) {
      onMotionChange(JSON.parse(JSON.stringify(preset.screenMotion)) as ScreenMotionState)
    }
    setSelectedPresetId(preset.id)
    message.success(`已应用预设「${preset.name}」`)
  }

  const handleDeletePreset = async (id: string) => {
    const res = await window.dogsc.deleteScenePreset(id)
    setPresets(res.presets)
    if (selectedPresetId === id) setSelectedPresetId(null)
    message.success('已删除场景预设（不影响已保存工程）')
  }

  const crop = clampedCrop(canvasStyle.crop)
  const cropLeft = Math.round(crop.x * 100)
  const cropRight = Math.round((1 - (crop.x + crop.width)) * 100)
  const cropTop = Math.round(crop.y * 100)
  const cropBottom = Math.round((1 - (crop.y + crop.height)) * 100)

  const updateCropEdge = (edge: 'left' | 'right' | 'top' | 'bottom', pct: number) => {
    const l = (edge === 'left' ? pct : cropLeft) / 100
    const r = (edge === 'right' ? pct : cropRight) / 100
    const t = (edge === 'top' ? pct : cropTop) / 100
    const b = (edge === 'bottom' ? pct : cropBottom) / 100
    patch({ crop: cropFromEdges(l, r, t, b) })
  }

  return (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      {/* C11 场景预设 */}
      <Field label="场景预设">
        <Space direction="vertical" size={6} style={{ width: '100%' }}>
          <Space.Compact style={{ width: '100%' }}>
            <Input
              size="small"
              placeholder="输入预设名称…"
              value={presetName}
              onChange={e => setPresetName(e.target.value)}
            />
            <Button
              size="small"
              type="primary"
              icon={<SaveOutlined />}
              onClick={() => void handleSavePreset()}
            >
              保存
            </Button>
          </Space.Compact>
          {presets.length > 0 && (
            <Space.Compact style={{ width: '100%' }}>
              <Select
                size="small"
                style={{ width: '100%' }}
                placeholder="选择预设应用…"
                value={selectedPresetId ?? undefined}
                options={presets.map(p => ({ value: p.id, label: p.name }))}
                onChange={id => {
                  const found = presets.find(p => p.id === id)
                  if (found) handleApplyPreset(found)
                }}
              />
              <Button
                size="small"
                title="用当前设置更新所选预设"
                icon={<CheckOutlined />}
                disabled={!selectedPresetId}
                onClick={() => selectedPresetId && void handleSavePreset(selectedPresetId)}
              />
              <Button
                size="small"
                danger
                title="删除所选预设"
                icon={<DeleteOutlined />}
                disabled={!selectedPresetId}
                onClick={() => selectedPresetId && void handleDeletePreset(selectedPresetId)}
              />
            </Space.Compact>
          )}
        </Space>
      </Field>

      <Divider style={{ margin: '4px 0' }} />

      {/* C4 画面比例与裁切 */}
      <Field label="画面比例">
        <Select
          size="small"
          style={{ width: '100%' }}
          value={canvasStyle.aspectRatio}
          options={CANVAS_ASPECT_RATIOS.map(r => ({ value: r, label: r }))}
          onChange={(v: CanvasAspectRatio) => patch({ aspectRatio: v })}
        />
      </Field>

      {canvasStyle.aspectRatio === '自定义' && (
        <Field label="自定义宽高比（宽 : 高）">
          <Row gutter={8}>
            <Col span={12}>
              <InputNumber
                size="small"
                min={0.1}
                max={20}
                step={0.1}
                value={canvasStyle.customAspectRatio.width}
                onChange={v =>
                  patch({
                    customAspectRatio: {
                      ...canvasStyle.customAspectRatio,
                      width: v && v > 0 ? v : 16,
                    },
                  })
                }
                addonBefore="宽"
                style={{ width: '100%' }}
              />
            </Col>
            <Col span={12}>
              <InputNumber
                size="small"
                min={0.1}
                max={20}
                step={0.1}
                value={canvasStyle.customAspectRatio.height}
                onChange={v =>
                  patch({
                    customAspectRatio: {
                      ...canvasStyle.customAspectRatio,
                      height: v && v > 0 ? v : 9,
                    },
                  })
                }
                addonBefore="高"
                style={{ width: '100%' }}
              />
            </Col>
          </Row>
        </Field>
      )}

      <Field label={`画布留白 ${Math.round(canvasStyle.padding)}px`}>
        <Slider
          min={0}
          max={260}
          value={canvasStyle.padding}
          onChange={v => patch({ padding: v })}
          style={{ width: '100%' }}
        />
      </Field>

      <Field label="画面裁切（%）">
        <Row gutter={[8, 6]}>
          <Col span={12}>
            <InputNumber
              size="small"
              min={0}
              max={45}
              value={cropLeft}
              onChange={v => updateCropEdge('left', v ?? 0)}
              addonBefore="左"
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={12}>
            <InputNumber
              size="small"
              min={0}
              max={45}
              value={cropRight}
              onChange={v => updateCropEdge('right', v ?? 0)}
              addonBefore="右"
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={12}>
            <InputNumber
              size="small"
              min={0}
              max={45}
              value={cropTop}
              onChange={v => updateCropEdge('top', v ?? 0)}
              addonBefore="上"
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={12}>
            <InputNumber
              size="small"
              min={0}
              max={45}
              value={cropBottom}
              onChange={v => updateCropEdge('bottom', v ?? 0)}
              addonBefore="下"
              style={{ width: '100%' }}
            />
          </Col>
        </Row>
      </Field>

      <Divider style={{ margin: '4px 0' }} />

      <Field label="背景来源">
        <Segmented
          block
          size="small"
          value={source.kind === 'pattern' ? 'pattern' : source.kind === 'dynamicFlow' ? 'dynamicFlow' : 'media'}
          options={[
            { value: 'pattern', label: '图案' },
            { value: 'dynamicFlow', label: '动态' },
            { value: 'media', label: '媒体' },
          ]}
          onChange={v => {
            if (v === 'pattern') setSource({ kind: 'pattern', patternPreset: BACKGROUND_PATTERN_PRESETS[0] })
            else if (v === 'dynamicFlow')
              setSource({ kind: 'dynamicFlow', dynamicPreset: DYNAMIC_BACKGROUND_PRESETS[0] })
            else props.onPickBackgroundMedia()
          }}
        />
      </Field>

      {source.kind === 'pattern' && (
        <Field label="图案预设">
          <Select
            size="small"
            style={{ width: '100%' }}
            value={source.patternPreset}
            options={BACKGROUND_PATTERN_PRESETS.map(p => ({ value: p, label: p }))}
            onChange={v => setSource({ kind: 'pattern', patternPreset: v })}
          />
        </Field>
      )}

      {source.kind === 'dynamicFlow' && (
        <Field label="动态预设">
          <Select
            size="small"
            style={{ width: '100%' }}
            value={source.dynamicPreset}
            options={DYNAMIC_BACKGROUND_PRESETS.map(p => ({ value: p, label: dynamicBackgroundDisplayName(p) }))}
            onChange={v => setSource({ kind: 'dynamicFlow', dynamicPreset: v })}
          />
        </Field>
      )}

      {(source.kind === 'projectImage' ||
        source.kind === 'systemImage' ||
        source.kind === 'projectVideo' ||
        source.kind === 'systemVideo') && (
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Field label={source.kind.includes('Image') ? '背景图片' : '背景视频'}>
            <Button
              size="small"
              icon={source.kind.includes('Image') ? <PictureOutlined /> : <VideoCameraOutlined />}
              onClick={props.onPickBackgroundMedia}
            >
              重新选择文件
            </Button>
          </Field>
          <Field label={`背景模糊 ${Math.round(canvasStyle.backgroundBlur)}px`}>
            <Slider
              min={0}
              max={40}
              value={canvasStyle.backgroundBlur}
              onChange={v => patch({ backgroundBlur: v })}
              style={{ width: '100%' }}
            />
          </Field>
        </Space>
      )}

      <Field label={`背景不透明度 ${(canvasStyle.patternOpacity * 100).toFixed(0)}%`}>
        <Slider
          min={0}
          max={1}
          step={0.01}
          value={canvasStyle.patternOpacity}
          onChange={v => patch({ patternOpacity: v })}
          style={{ width: '100%' }}
        />
      </Field>

      <Field label={`图案密度 ${canvasStyle.patternScale.toFixed(2)}×`}>
        <Slider
          min={0.4}
          max={6}
          step={0.05}
          value={canvasStyle.patternScale}
          onChange={v => patch({ patternScale: v })}
          style={{ width: '100%' }}
        />
      </Field>

      <Field label={`圆角 ${canvasStyle.cornerRadius}px`}>
        <Slider
          min={0}
          max={64}
          value={canvasStyle.cornerRadius}
          onChange={v => patch({ cornerRadius: v })}
          style={{ width: '100%' }}
        />
      </Field>

      <Field label={`阴影强度 ${(canvasStyle.shadowStrength * 100).toFixed(0)}%`}>
        <Slider
          min={0}
          max={1}
          step={0.01}
          value={canvasStyle.shadowStrength}
          onChange={v => patch({ shadowStrength: v })}
          style={{ width: '100%' }}
        />
      </Field>

      <Field label="边框">
        <Row gutter={8}>
          <Col span={12}>
            <InputNumber
              size="small"
              min={0}
              max={24}
              value={canvasStyle.borderWidth}
              onChange={v => patch({ borderWidth: v ?? 0 })}
              addonAfter="px"
              style={{ width: '100%' }}
            />
          </Col>
          <Col span={12}>
            <ColorPicker
              size="small"
              value={canvasStyle.borderColor}
              onChange={c => patch({ borderColor: c.toHexString() })}
              showText
            />
          </Col>
        </Row>
      </Field>

      <Typography.Text type="secondary" style={{ fontSize: 11 }}>
        比例、裁切、留白、背景、圆角、阴影与边框均实时进入预览、单帧图片与导出成片。
      </Typography.Text>
    </Space>
  )
}

// ---------------------------------------------------------------- 开场转场

/** 「转场」页：开场时间线（对应 EditorOpeningTimeline / ProjectOpening） */
function OpeningTab(props: { opening: OpeningSequence; onChange: (next: OpeningSequence) => void }) {
  const { opening, onChange } = props
  const patch = (part: Partial<OpeningSequence>) => {
    const next = { ...opening, ...part }
    // 时长/错峰约束由 makeOpeningSequence 的归一化语义负责，这里手动夹取
    next.duration = Math.min(Math.max(next.duration, 0.4), 8)
    const gapCount = Math.max(next.includedElements.length - 1, 0)
    const maxStagger = gapCount > 0 ? Math.min(1.2, (next.duration - 0.18) / gapCount) : 1.2
    next.stagger = Math.min(Math.max(next.stagger, 0), maxStagger)
    onChange(next)
  }

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Field label="启用开场转场">
        <Switch checked={opening.isEnabled} onChange={v => patch({ isEnabled: v })} size="small" />
      </Field>
      <Field label="转场预设">
        <Segmented
          block
          size="small"
          disabled={!opening.isEnabled}
          value={opening.preset}
          options={[
            { value: '聚拢', label: '聚拢' },
            { value: '侧滑', label: '侧滑' },
            { value: '轻 3D', label: '轻 3D' },
          ]}
          onChange={v => patch({ preset: v as OpeningSequence['preset'] })}
        />
      </Field>
      <Field label={`总时长 ${opening.duration.toFixed(2)}s`}>
        <Slider
          min={0.4}
          max={8}
          step={0.1}
          disabled={!opening.isEnabled}
          value={opening.duration}
          onChange={v => patch({ duration: v })}
          style={{ width: '100%' }}
        />
      </Field>
      <Field label={`错峰间隔 ${opening.stagger.toFixed(2)}s`}>
        <Slider
          min={0}
          max={1.2}
          step={0.02}
          disabled={!opening.isEnabled}
          value={opening.stagger}
          onChange={v => patch({ stagger: v })}
          style={{ width: '100%' }}
        />
      </Field>
      <div style={{ color: '#595959', fontSize: 11, lineHeight: 1.6 }}>
        提示：把播放头拖回 0 秒再按空格播放，可以看到屏幕元素的入场动画。
        摄像头与贴图元素待对应轨道接入后参与。
      </div>
    </Space>
  )
}

// ---------------------------------------------------------------- 运镜

/** 「运镜」页：B3 自动跟随 + B4 点击自动放大 + B8 手动运镜关键帧 + B10 跨切点平滑 + B9 3D 透视 */
function MotionTab(props: {
  motion: ScreenMotionState
  onMotionChange: (next: ScreenMotionState) => void
  smartMotion: SmartMotionConfig
  onSmartMotionChange?: (next: SmartMotionConfig) => void
  manualZoomClips: ZoomAnimationClip[]
  onManualZoomClipsChange?: (next: ZoomAnimationClip[]) => void
  currentTime: number
  outputDuration: number
}) {
  const {
    motion,
    onMotionChange,
    smartMotion,
    onSmartMotionChange,
    manualZoomClips,
    onManualZoomClipsChange,
    currentTime,
    outputDuration,
  } = props
  const isDefault = isIdentityMotion(motion)

  const patch = (part: Partial<ScreenMotionState>) => onMotionChange({ ...motion, ...part })
  const patchSmart = (part: Partial<SmartMotionConfig>) =>
    onSmartMotionChange?.({ ...smartMotion, ...part })

  const addManualKeyframe = () => {
    if (!onManualZoomClipsChange) return
    const start = Math.max(0, Number(currentTime.toFixed(2)))
    const maxEnd = outputDuration > 0 ? outputDuration : start + 2
    const end = Math.min(Math.max(start + 0.5, start + 1.5), Math.max(start + 0.5, maxEnd))
    const clip = makeClip({
      startTime: start,
      endTime: Number(end.toFixed(2)),
      scale: 2.0,
      focus: { x: 0.5, y: 0.5 },
      enterDuration: 0.35,
      exitDuration: 0.35,
      origin: 'manual',
    })
    onManualZoomClipsChange([...manualZoomClips, clip].sort((a, b) => a.startTime - b.startTime))
    message.success(`已添加手动运镜关键帧（${start.toFixed(2)}s → ${end.toFixed(2)}s）`)
  }

  const updateManualClip = (id: string, part: Partial<ZoomAnimationClip>) => {
    if (!onManualZoomClipsChange) return
    onManualZoomClipsChange(
      manualZoomClips.map(c => (c.id === id ? { ...c, ...part } : c))
    )
  }

  const removeManualClip = (id: string) => {
    if (!onManualZoomClipsChange) return
    onManualZoomClipsChange(manualZoomClips.filter(c => c.id !== id))
  }

  return (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      {/* B3 自动跟随 + B4 点击自动放大 + B10 跨切点平滑 */}
      <Field label="智能自动运镜">
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#d9d9d9', fontSize: 12 }}>点击自动放大（B4）</span>
            <Switch
              size="small"
              checked={smartMotion.autoClickZoomEnabled}
              onChange={v => patchSmart({ autoClickZoomEnabled: v })}
            />
          </div>
          {smartMotion.autoClickZoomEnabled && (
            <>
              <SliderRow
                label="点击放大倍率"
                value={smartMotion.autoClickZoomScale}
                min={1.2}
                max={4}
                step={0.1}
                unit="×"
                onChange={v => patchSmart({ autoClickZoomScale: v })}
              />
              <Row gutter={6}>
                <Col span={8}>
                  <InputNumber
                    size="small"
                    min={0.08}
                    max={2}
                    step={0.05}
                    value={smartMotion.autoClickEnterDuration}
                    addonBefore="入"
                    style={{ width: '100%' }}
                    onChange={v => patchSmart({ autoClickEnterDuration: v ?? 0.32 })}
                  />
                </Col>
                <Col span={8}>
                  <InputNumber
                    size="small"
                    min={0.1}
                    max={5}
                    step={0.1}
                    value={smartMotion.autoClickHoldDuration}
                    addonBefore="停"
                    style={{ width: '100%' }}
                    onChange={v => patchSmart({ autoClickHoldDuration: v ?? 0.85 })}
                  />
                </Col>
                <Col span={8}>
                  <InputNumber
                    size="small"
                    min={0.08}
                    max={2}
                    step={0.05}
                    value={smartMotion.autoClickExitDuration}
                    addonBefore="出"
                    style={{ width: '100%' }}
                    onChange={v => patchSmart({ autoClickExitDuration: v ?? 0.36 })}
                  />
                </Col>
              </Row>
            </>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#d9d9d9', fontSize: 12 }}>鼠标自动跟随（B3）</span>
            <Switch
              size="small"
              checked={smartMotion.autoFollowEnabled}
              onChange={v => patchSmart({ autoFollowEnabled: v })}
            />
          </div>
          {smartMotion.autoFollowEnabled && (
            <>
              <SliderRow
                label="跟随倍率"
                value={smartMotion.autoFollowZoom}
                min={1.1}
                max={3.5}
                step={0.1}
                unit="×"
                onChange={v => patchSmart({ autoFollowZoom: v })}
              />
              <SliderRow
                label="跟随平滑度"
                value={smartMotion.autoFollowResponsiveness}
                min={0.05}
                max={1}
                step={0.05}
                unit=""
                onChange={v => patchSmart({ autoFollowResponsiveness: v })}
              />
            </>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#d9d9d9', fontSize: 12 }}>跨剪辑点平滑过渡（B10）</span>
            <Switch
              size="small"
              checked={smartMotion.crossCutSmoothing}
              onChange={v => patchSmart({ crossCutSmoothing: v })}
            />
          </div>
        </Space>
      </Field>

      <Divider style={{ margin: '2px 0' }} />

      {/* B8 手动运镜关键帧 & 冲突裁决 */}
      <Field label={`手动运镜关键帧（${manualZoomClips.length}）`}>
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <Button size="small" type="primary" onClick={addManualKeyframe}>
              在 {currentTime.toFixed(1)}s 添加关键帧
            </Button>
            <Select
              size="small"
              style={{ width: 112 }}
              value={smartMotion.conflictMode}
              options={[
                { value: 'manualPriority', label: '手动优先' },
                { value: 'autoPriority', label: '自动优先' },
              ]}
              onChange={v => patchSmart({ conflictMode: v as MotionConflictMode })}
            />
          </div>
          {manualZoomClips.map((clip, idx) => (
            <div
              key={clip.id}
              style={{
                background: '#1a1a1a',
                border: '1px solid #303030',
                borderRadius: 6,
                padding: '6px 8px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <Typography.Text style={{ color: '#d9d9d9', fontSize: 11 }}>
                  关键帧 #{idx + 1} · {clip.scale.toFixed(1)}×
                </Typography.Text>
                <Button
                  size="small"
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => removeManualClip(clip.id)}
                />
              </div>
              <Row gutter={[6, 4]}>
                <Col span={12}>
                  <InputNumber
                    size="small"
                    min={0}
                    step={0.1}
                    value={Number(clip.startTime.toFixed(2))}
                    addonBefore="起"
                    style={{ width: '100%' }}
                    onChange={v => updateManualClip(clip.id, { startTime: Math.max(0, v ?? 0) })}
                  />
                </Col>
                <Col span={12}>
                  <InputNumber
                    size="small"
                    min={0.1}
                    step={0.1}
                    value={Number(clip.endTime.toFixed(2))}
                    addonBefore="止"
                    style={{ width: '100%' }}
                    onChange={v =>
                      updateManualClip(clip.id, { endTime: Math.max(clip.startTime + 0.1, v ?? clip.startTime + 1) })
                    }
                  />
                </Col>
                <Col span={12}>
                  <InputNumber
                    size="small"
                    min={1}
                    max={5}
                    step={0.1}
                    value={clip.scale}
                    addonBefore="倍率"
                    style={{ width: '100%' }}
                    onChange={v => updateManualClip(clip.id, { scale: Math.max(1, v ?? 1.5) })}
                  />
                </Col>
                <Col span={12}>
                  <InputNumber
                    size="small"
                    min={0.05}
                    max={2}
                    step={0.05}
                    value={clip.enterDuration}
                    addonBefore="过渡"
                    style={{ width: '100%' }}
                    onChange={v =>
                      updateManualClip(clip.id, { enterDuration: v ?? 0.35, exitDuration: v ?? 0.35 })
                    }
                  />
                </Col>
                <Col span={12}>
                  <InputNumber
                    size="small"
                    min={0}
                    max={1}
                    step={0.05}
                    value={Number(clip.focus.x.toFixed(2))}
                    addonBefore="X"
                    style={{ width: '100%' }}
                    onChange={v =>
                      updateManualClip(clip.id, { focus: { ...clip.focus, x: Math.min(1, Math.max(0, v ?? 0.5)) } })
                    }
                  />
                </Col>
                <Col span={12}>
                  <InputNumber
                    size="small"
                    min={0}
                    max={1}
                    step={0.05}
                    value={Number(clip.focus.y.toFixed(2))}
                    addonBefore="Y"
                    style={{ width: '100%' }}
                    onChange={v =>
                      updateManualClip(clip.id, { focus: { ...clip.focus, y: Math.min(1, Math.max(0, v ?? 0.5)) } })
                    }
                  />
                </Col>
              </Row>
            </div>
          ))}
        </Space>
      </Field>

      <Divider style={{ margin: '2px 0' }} />

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <span style={{ color: '#8c8c8c', fontSize: 12 }}>3D 透视运镜（B9）</span>
        <Space size={2}>
          <Button
            size="small"
            type="text"
            title="左转 15°"
            icon={<RotateLeftOutlined />}
            onClick={() => patch({ rotationY: Math.max(motion.rotationY - 15, -90) })}
          />
          <Button
            size="small"
            type="text"
            title="右转 15°"
            icon={<RotateRightOutlined />}
            onClick={() => patch({ rotationY: Math.min(motion.rotationY + 15, 90) })}
          />
          <Button
            size="small"
            type="text"
            title="重置运镜"
            disabled={isDefault}
            icon={<ReloadOutlined />}
            onClick={() => onMotionChange({ ...DEFAULT_SCREEN_MOTION })}
          />
        </Space>
      </div>

      <SliderRow
        label="水平旋转 Y"
        value={motion.rotationY}
        min={-90}
        max={90}
        step={1}
        unit="°"
        onChange={v => patch({ rotationY: v })}
      />
      <SliderRow
        label="垂直旋转 X"
        value={motion.rotationX}
        min={-90}
        max={90}
        step={1}
        unit="°"
        onChange={v => patch({ rotationX: v })}
      />
      <SliderRow
        label="画面旋转 Z"
        value={motion.rotationZ}
        min={-180}
        max={180}
        step={1}
        unit="°"
        onChange={v => patch({ rotationZ: v })}
      />
      <SliderRow
        label="透视强度"
        value={motion.perspective}
        min={0}
        max={2}
        step={0.05}
        unit=""
        onChange={v => patch({ perspective: v })}
      />
      <SliderRow
        label="缩放"
        value={motion.scale}
        min={0.2}
        max={4}
        step={0.01}
        unit="×"
        onChange={v => patch({ scale: v })}
      />

      <div>
        <div style={{ color: '#8c8c8c', fontSize: 12, marginBottom: 6 }}>位置</div>
        <Row gutter={8}>
          <Col span={12}>
            <Slider
              min={0}
              max={1}
              step={0.01}
              value={motion.position.x}
              tooltip={{ formatter: v => `${((v ?? 0) * 100).toFixed(0)}%` }}
              onChange={v => patch({ position: { ...motion.position, x: v } })}
            />
          </Col>
          <Col span={12}>
            <Slider
              min={0}
              max={1}
              step={0.01}
              value={motion.position.y}
              tooltip={{ formatter: v => `${((v ?? 0) * 100).toFixed(0)}%` }}
              onChange={v => patch({ position: { ...motion.position, y: v } })}
            />
          </Col>
        </Row>
      </div>

      <Space size={4} wrap>
        {[
          { label: '正面', v: { rotationX: 0, rotationY: 0, rotationZ: 0, scale: 1 } },
          { label: '侧倾', v: { rotationX: 0, rotationY: 32, rotationZ: 0 } },
          { label: '俯视', v: { rotationX: 28, rotationY: 0, rotationZ: 0 } },
          { label: '推进特写', v: { rotationX: 10, rotationY: -16, rotationZ: -4, scale: 1.25 } },
        ].map(p => (
          <Button key={p.label} size="small" onClick={() => patch(p.v)}>
            {p.label}
          </Button>
        ))}
      </Space>

      <div style={{ color: '#595959', fontSize: 11, lineHeight: 1.6 }}>
        提示：在画布上拖拽卡片可直接旋转；拖拽右下角蓝色手柄缩放。3D 透视、自动运镜与手动关键帧均在预览与成片像素级同步。
      </div>
    </Space>
  )
}

// ---------------------------------------------------------------- 光标

/** 「光标」页：B2 丝滑平滑 + B5 自定义样式/颜色 + B6 点击动效 + B7 静止隐藏 */
function CursorTab(props: {
  cursorStyle: CursorStyle
  onChange: (next: CursorStyle) => void
  smartMotion: SmartMotionConfig
  onSmartMotionChange?: (next: SmartMotionConfig) => void
  pointerEventCount: number
}) {
  const { cursorStyle, onChange, smartMotion, onSmartMotionChange, pointerEventCount } = props
  const patch = (part: Partial<CursorStyle>) => onChange({ ...cursorStyle, ...part })
  const patchSmart = (part: Partial<SmartMotionConfig>) =>
    onSmartMotionChange?.({ ...smartMotion, ...part })

  return (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      <div style={{ color: '#8c8c8c', fontSize: 11 }}>
        当前工程已录制轨迹点：{pointerEventCount} 个（回放时编辑鼠标不改变历史轨迹）
      </div>

      {/* B2 光标丝滑处理 */}
      <Field label={`光标丝滑平滑强度 ${Math.round(smartMotion.cursorSmoothingStrength * 100)}%`}>
        <Slider
          min={0}
          max={1}
          step={0.05}
          value={smartMotion.cursorSmoothingStrength}
          onChange={v => patchSmart({ cursorSmoothingStrength: v })}
          style={{ width: '100%' }}
        />
        <Space size={6}>
          <Button
            size="small"
            disabled={smartMotion.cursorSmoothingStrength === 0}
            onClick={() => patchSmart({ cursorSmoothingStrength: 0 })}
          >
            恢复原轨迹 (0%)
          </Button>
          <Button
            size="small"
            onClick={() => patchSmart({ cursorSmoothingStrength: 0.65 })}
          >
            默认丝滑 (65%)
          </Button>
        </Space>
      </Field>

      <Divider style={{ margin: '2px 0' }} />

      <Field label="光标资源（B5）">
        <Select
          size="small"
          style={{ width: '100%' }}
          value={cursorStyle.assetID}
          options={CURSOR_ASSET_OPTIONS.map(o => ({ value: o.id, label: o.label }))}
          onChange={v => patch({ assetID: v })}
        />
      </Field>
      <Field label={`光标大小 ${cursorStyle.size.toFixed(2)}×`}>
        <Slider
          min={0.25}
          max={6}
          step={0.05}
          value={cursorStyle.size}
          onChange={v => patch({ size: v })}
          style={{ width: '100%' }}
        />
      </Field>
      <Field label="点击反馈样式">
        <Select
          size="small"
          style={{ width: '100%' }}
          value={cursorStyle.clickEffectStyle}
          options={CLICK_EFFECT_OPTIONS.map(o => ({ value: o.value, label: o.label }))}
          onChange={(v: CursorClickEffectStyle) => patch({ clickEffectStyle: v })}
        />
      </Field>
      {cursorStyle.clickEffectStyle !== 'none' && (
        <>
          <Field label={`反馈不透明度 ${(cursorStyle.clickOpacity * 100).toFixed(0)}%`}>
            <Slider
              min={0.05}
              max={1}
              step={0.05}
              value={cursorStyle.clickOpacity}
              onChange={v => patch({ clickOpacity: v })}
              style={{ width: '100%' }}
            />
          </Field>
          <Field label={`反馈缩放 ${cursorStyle.clickScale.toFixed(2)}×`}>
            <Slider
              min={0.4}
              max={3}
              step={0.05}
              value={cursorStyle.clickScale}
              onChange={v => patch({ clickScale: v })}
              style={{ width: '100%' }}
            />
          </Field>
        </>
      )}
      <Field label="光标颜色与描边">
        <Space size={12}>
          <Space size={4}>
            <span style={{ color: '#8c8c8c', fontSize: 11 }}>主体</span>
            <ColorPicker
              size="small"
              value={smartMotion.cursorColor}
              onChange={c => patchSmart({ cursorColor: c.toHexString() })}
            />
          </Space>
          <Space size={4}>
            <span style={{ color: '#8c8c8c', fontSize: 11 }}>描边</span>
            <ColorPicker
              size="small"
              value={smartMotion.cursorOutlineColor}
              onChange={c => patchSmart({ cursorOutlineColor: c.toHexString() })}
            />
          </Space>
        </Space>
      </Field>
      <Field label="静止时隐藏（B7）">
        <Switch
          size="small"
          checked={cursorStyle.hideWhenIdle}
          onChange={v => patch({ hideWhenIdle: v })}
        />
      </Field>
      {cursorStyle.hideWhenIdle && (
        <Field label={`静止阈值 ${cursorStyle.idleDelay.toFixed(1)}s`}>
          <Slider
            min={0.2}
            max={8}
            step={0.1}
            value={cursorStyle.idleDelay}
            onChange={v => patch({ idleDelay: v })}
            style={{ width: '100%' }}
          />
        </Field>
      )}
      <div style={{ color: '#737373', fontSize: 11, lineHeight: 1.6 }}>
        点击反馈、平滑轨迹、自定义颜色与静止自动隐藏均已接入预览、单帧截图和 MP4 成片导出（点击落点零漂移）。
        {cursorStyle.assetID === CURSOR_ASSET_TOUCH_DOT && ' 触控圆点适合演示类视频。'}
      </div>
    </Space>
  )
}

function SliderRow(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit: string
  onChange: (v: number) => void
}) {
  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          color: '#8c8c8c',
          fontSize: 12,
          marginBottom: 2,
        }}
      >
        <span>{props.label}</span>
        <span style={{ fontVariantNumeric: 'tabular-nums', color: '#d9d9d9' }}>
          {props.step < 1 ? props.value.toFixed(2) : Math.round(props.value)}
          {props.unit}
        </span>
      </div>
      <Slider
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={props.onChange}
        style={{ width: '100%' }}
      />
    </div>
  )
}

function AudioTab({
  volume,
  onVolumeChange,
  audioTracks,
  onUpdateTrack,
  avSyncOffsets,
  onAvSyncOffsetsChange,
  audioProcessing,
  onAudioProcessingChange,
  onPickBgmAudio,
  onDetachPrimaryAudio,
  onRelinkPrimaryAudio,
  isPrimaryAudioDetached,
  hasPrimaryAsset,
  onUpdateAudioClip,
}: {
  volume: number
  onVolumeChange: (v: number) => void
  audioTracks: TimelineTrackDefinition[]
  onUpdateTrack?: (trackId: string, patch: Partial<TimelineTrackDefinition>) => void
  avSyncOffsets: AvSyncCalibrationOffsets
  onAvSyncOffsetsChange?: (next: AvSyncCalibrationOffsets) => void
  audioProcessing: SerializedAudioProcessingConfig
  onAudioProcessingChange?: (next: SerializedAudioProcessingConfig) => void
  onPickBgmAudio?: () => void
  onDetachPrimaryAudio?: () => void
  onRelinkPrimaryAudio?: () => void
  isPrimaryAudioDetached: boolean
  hasPrimaryAsset: boolean
  onUpdateAudioClip?: (trackId: string, clipId: string, patch: { outputStart?: number; sourceStart?: number; outputDuration?: number }) => void
}) {
  const [flashTimeMs, setFlashTimeMs] = useState(1000)
  const [beepTimeMs, setBeepTimeMs] = useState(1000)
  const [calibReport, setCalibReport] = useState<string | null>(null)
  const patchProc = (part: Partial<SerializedAudioProcessingConfig>) =>
    onAudioProcessingChange?.({ ...audioProcessing, ...part })

  const activeAudioTracks = audioTracks.filter(
    t => (t.kind === 'audio' || t.kind === 'bgm') && t.clips.length > 0
  )
  const anySolo = activeAudioTracks.some(t => t.solo)

  const patchSync = (part: Partial<AvSyncCalibrationOffsets>) => {
    if (!onAvSyncOffsetsChange) return
    onAvSyncOffsetsChange({
      cameraOffsetMs: clampAvSyncOffsetMs(part.cameraOffsetMs ?? avSyncOffsets.cameraOffsetMs),
      microphoneOffsetMs: clampAvSyncOffsetMs(part.microphoneOffsetMs ?? avSyncOffsets.microphoneOffsetMs),
      systemAudioOffsetMs: clampAvSyncOffsetMs(part.systemAudioOffsetMs ?? avSyncOffsets.systemAudioOffsetMs),
    })
  }

  const runFlashBeepCalibration = () => {
    const rep = evaluateFlashBeepSync([
      { flashTimeSec: flashTimeMs / 1000, beepTimeSec: beepTimeMs / 1000 },
    ])
    const suggestedOffset = clampAvSyncOffsetMs(Math.round(-rep.meanOffsetMs))
    patchSync({ microphoneOffsetMs: suggestedOffset })
    setCalibReport(
      `测得声画偏差 ${rep.meanOffsetMs} ms，已自动建议麦克风补偿 ${suggestedOffset} ms（${rep.withinTolerance ? '在 ±40ms 容差内' : '已施加偏移校正'}）`
    )
  }

  return (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      <Field label={'主音轨音量 · ' + Math.round(volume * 100) + '%'}>
        <Slider
          min={0}
          max={200}
          value={Math.round(volume * 100)}
          onChange={v => onVolumeChange(v / 100)}
        />
      </Field>
      <Space wrap>
        <Button size="small" onClick={() => onVolumeChange(0)}>静音</Button>
        <Button size="small" onClick={() => onVolumeChange(1)}>恢复原音量</Button>
        <Button size="small" type="primary" onClick={onPickBgmAudio}>导入背景音乐 (E4)</Button>
        {isPrimaryAudioDetached ? (
          <Button size="small" onClick={onRelinkPrimaryAudio}>重新关联原音轨 (E7)</Button>
        ) : (
          <Button size="small" disabled={!hasPrimaryAsset} onClick={onDetachPrimaryAudio}>
            分离原音轨 (E7)
          </Button>
        )}
      </Space>

      <Divider style={{ margin: '4px 0' }} />

      {/* E1 / E2 / E3 / E5 / E6 音频后处理 DSP 链 */}
      <Field label="音频后处理（E1–E3 / E5 / E6）">
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#d9d9d9', fontSize: 12 }}>麦克风降噪（E1）</span>
            <Switch size="small" checked={audioProcessing.denoiseEnabled} onChange={v => patchProc({ denoiseEnabled: v })} />
          </div>
          {audioProcessing.denoiseEnabled && (
            <SliderRow label="降噪强度" value={audioProcessing.denoiseStrength} min={0.1} max={1} step={0.05} unit="" onChange={v => patchProc({ denoiseStrength: v })} />
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#d9d9d9', fontSize: 12 }}>人声增强与防削波（E2）</span>
            <Switch size="small" checked={audioProcessing.voiceEnhanceEnabled} onChange={v => patchProc({ voiceEnhanceEnabled: v })} />
          </div>
          {audioProcessing.voiceEnhanceEnabled && (
            <SliderRow label="增强强度" value={audioProcessing.voiceEnhanceStrength} min={0.1} max={1} step={0.05} unit="" onChange={v => patchProc({ voiceEnhanceStrength: v })} />
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#d9d9d9', fontSize: 12 }}>自动响度平衡（E3）</span>
            <Switch size="small" checked={audioProcessing.loudnessNormalizeEnabled} onChange={v => patchProc({ loudnessNormalizeEnabled: v })} />
          </div>
          {audioProcessing.loudnessNormalizeEnabled && (
            <SliderRow label="目标响度" value={audioProcessing.targetLufs} min={-24} max={-10} step={1} unit=" LUFS" onChange={v => patchProc({ targetLufs: v })} />
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#d9d9d9', fontSize: 12 }}>人声自动压低背景音（E5）</span>
            <Switch size="small" checked={audioProcessing.duckingEnabled} onChange={v => patchProc({ duckingEnabled: v })} />
          </div>
          {audioProcessing.duckingEnabled && (
            <Row gutter={6}>
              <Col span={12}>
                <InputNumber size="small" min={-24} max={-3} step={1} value={audioProcessing.duckingAmountDb} addonBefore="压低" addonAfter="dB" style={{ width: '100%' }} onChange={v => patchProc({ duckingAmountDb: v ?? -12 })} />
              </Col>
              <Col span={12}>
                <InputNumber size="small" min={50} max={1500} step={50} value={audioProcessing.duckingReleaseMs} addonBefore="恢复" addonAfter="ms" style={{ width: '100%' }} onChange={v => patchProc({ duckingReleaseMs: v ?? 350 })} />
              </Col>
            </Row>
          )}

          <Row gutter={6}>
            <Col span={12}>
              <InputNumber size="small" min={0} max={10} step={0.1} value={audioProcessing.fadeInSeconds} addonBefore="淡入" addonAfter="s" style={{ width: '100%' }} onChange={v => patchProc({ fadeInSeconds: Math.max(0, v ?? 0) })} />
            </Col>
            <Col span={12}>
              <InputNumber size="small" min={0} max={10} step={0.1} value={audioProcessing.fadeOutSeconds} addonBefore="淡出" addonAfter="s" style={{ width: '100%' }} onChange={v => patchProc({ fadeOutSeconds: Math.max(0, v ?? 0) })} />
            </Col>
          </Row>
        </Space>
      </Field>

      <Divider style={{ margin: '4px 0' }} />

      {/* A3：独立音频分轨调音台 */}
      <Field label={`分轨音频控制（${activeAudioTracks.length} 条已载入）`}>
        {activeAudioTracks.length === 0 ? (
          <Typography.Text style={{ color: '#737373', fontSize: 11 }}>
            开启「系统声音」或「麦克风」分轨录制后，可在此分别独奏、静音或调节各轨音量。
          </Typography.Text>
        ) : (
          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            {activeAudioTracks.map(tr => {
              const silencedBySolo = anySolo && !tr.solo
              return (
                <div
                  key={tr.id}
                  style={{
                    background: '#1a1a1a',
                    border: '1px solid #303030',
                    borderRadius: 6,
                    padding: '8px 10px',
                    opacity: tr.muted || silencedBySolo ? 0.65 : 1,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 4,
                    }}
                  >
                    <Typography.Text style={{ color: '#e5e5e5', fontSize: 12 }} ellipsis>
                      {tr.name}
                    </Typography.Text>
                    <Space size={4}>
                      <Button
                        size="small"
                        type={tr.solo ? 'primary' : 'default'}
                        onClick={() => onUpdateTrack?.(tr.id, { solo: !tr.solo })}
                      >
                        独奏
                      </Button>
                      <Button
                        size="small"
                        danger={tr.muted}
                        onClick={() => onUpdateTrack?.(tr.id, { muted: !tr.muted })}
                      >
                        {tr.muted ? '已静音' : '静音'}
                      </Button>
                    </Space>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Slider
                      min={0}
                      max={200}
                      value={Math.round(tr.volume * 100)}
                      disabled={tr.muted || silencedBySolo}
                      onChange={v => onUpdateTrack?.(tr.id, { volume: v / 100 })}
                      style={{ flex: 1, margin: '4px 0' }}
                    />
                    <span style={{ color: '#a6a6a6', fontSize: 11, width: 38, textAlign: 'right' }}>
                      {Math.round(tr.volume * 100)}%
                    </span>
                  </div>
                  {(tr.kind === 'bgm' || tr.id === 'track-audio-detached') && tr.clips[0] && (
                    <Row gutter={6} style={{ marginTop: 6 }}>
                      <Col span={12}>
                        <InputNumber
                          size="small"
                          min={0}
                          step={0.1}
                          addonBefore="起点"
                          addonAfter="s"
                          value={Number(tr.clips[0].outputStart.toFixed(2))}
                          style={{ width: '100%' }}
                          onChange={v => onUpdateAudioClip?.(tr.id, tr.clips[0].id, { outputStart: Math.max(0, v ?? 0) })}
                        />
                      </Col>
                      <Col span={12}>
                        <InputNumber
                          size="small"
                          min={0.1}
                          step={0.1}
                          addonBefore="时长"
                          addonAfter="s"
                          value={Number(tr.clips[0].outputDuration.toFixed(2))}
                          style={{ width: '100%' }}
                          onChange={v => onUpdateAudioClip?.(tr.id, tr.clips[0].id, { outputDuration: Math.max(0.1, v ?? 1) })}
                        />
                      </Col>
                    </Row>
                  )}
                </div>
              )
            })}
          </Space>
        )}
      </Field>

      <Divider style={{ margin: '4px 0' }} />

      {/* D10：多源音画同步校准 */}
      <Field label="音画同步偏移校准（ms）">
        <Space direction="vertical" size={8} style={{ width: '100%' }}>
          <Row gutter={8} align="middle">
            <Col span={10}>
              <Typography.Text style={{ color: '#a6a6a6', fontSize: 11 }}>系统声音偏移</Typography.Text>
            </Col>
            <Col span={14}>
              <InputNumber
                size="small"
                min={-1000}
                max={1000}
                step={10}
                value={avSyncOffsets.systemAudioOffsetMs}
                addonAfter="ms"
                style={{ width: '100%' }}
                onChange={v => patchSync({ systemAudioOffsetMs: v ?? 0 })}
              />
            </Col>
          </Row>
          <Row gutter={8} align="middle">
            <Col span={10}>
              <Typography.Text style={{ color: '#a6a6a6', fontSize: 11 }}>麦克风偏移</Typography.Text>
            </Col>
            <Col span={14}>
              <InputNumber
                size="small"
                min={-1000}
                max={1000}
                step={10}
                value={avSyncOffsets.microphoneOffsetMs}
                addonAfter="ms"
                style={{ width: '100%' }}
                onChange={v => patchSync({ microphoneOffsetMs: v ?? 0 })}
              />
            </Col>
          </Row>
          <Row gutter={8} align="middle">
            <Col span={10}>
              <Typography.Text style={{ color: '#a6a6a6', fontSize: 11 }}>摄像头偏移</Typography.Text>
            </Col>
            <Col span={14}>
              <InputNumber
                size="small"
                min={-1000}
                max={1000}
                step={10}
                value={avSyncOffsets.cameraOffsetMs}
                addonAfter="ms"
                style={{ width: '100%' }}
                onChange={v => patchSync({ cameraOffsetMs: v ?? 0 })}
              />
            </Col>
          </Row>
          <Row gutter={6}>
            <Col span={12}>
              <InputNumber
                size="small"
                min={0}
                max={600000}
                value={flashTimeMs}
                addonBefore="闪帧"
                style={{ width: '100%' }}
                onChange={v => setFlashTimeMs(v ?? 0)}
              />
            </Col>
            <Col span={12}>
              <InputNumber
                size="small"
                min={0}
                max={600000}
                value={beepTimeMs}
                addonBefore="蜂鸣"
                style={{ width: '100%' }}
                onChange={v => setBeepTimeMs(v ?? 0)}
              />
            </Col>
          </Row>
          <Space>
            <Button size="small" onClick={runFlashBeepCalibration}>
              闪屏蜂鸣校准
            </Button>
            <Button
              size="small"
              onClick={() => {
                patchSync({ ...DEFAULT_AV_SYNC_OFFSETS })
                setCalibReport(null)
              }}
            >
              偏移归零
            </Button>
          </Space>
          {calibReport && (
            <Typography.Text style={{ color: '#73d13d', fontSize: 11 }}>
              {calibReport}
            </Typography.Text>
          )}
        </Space>
      </Field>

      <div style={{ color: '#737373', fontSize: 11 }}>
        正值延迟该音轨，负值提前该音轨；导出时通过 FFmpeg 精确应用到系统声与麦克风分轨。
      </div>
    </Space>
  )
}

function Field(props: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="field-label">{props.label}</div>
      {props.children}
    </div>
  )
}
