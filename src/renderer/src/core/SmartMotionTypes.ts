/**
 * DogSC Windows — 智能光标与自动/手动运镜共享类型契约（B2–B10）。
 * 独立文件以便 SmartMotionEngine / SharedCanvasRenderer / InspectorPanel / App 共享无循环依赖。
 */
import type { CursorClickEffectStyle } from './ProjectModel'

export type MotionConflictMode = 'manualPriority' | 'autoPriority'

export interface SmartMotionConfig {
  /** B2：光标丝滑平滑强度（0 = 严格原轨迹，0..1 = 弹簧/滤波强度，点击落点强制锚定零漂移） */
  cursorSmoothingStrength: number
  /** B3：自动跟随开关 */
  autoFollowEnabled: boolean
  /** B3：自动跟随镜头放大倍率（1.1..4.0） */
  autoFollowZoom: number
  /** B3：自动跟随响应度（0.05..1.0，越低越柔和） */
  autoFollowResponsiveness: number
  /** B4：点击自动放大开关 */
  autoClickZoomEnabled: boolean
  /** B4：点击放大倍率（1.2..4.0） */
  autoClickZoomScale: number
  /** B4：放大入场时长（秒） */
  autoClickEnterDuration: number
  /** B4：点击停留保持时长（秒） */
  autoClickHoldDuration: number
  /** B4：缩回退出时长（秒） */
  autoClickExitDuration: number
  /** B5：自定义光标主色调（十六进制颜色） */
  cursorColor: string
  /** B5：自定义光标描边色 */
  cursorOutlineColor: string
  /** B8：手动与自动运镜冲突时的裁决策略 */
  conflictMode: MotionConflictMode
  /** B10：跨剪辑点（删剪/重排/变速）指针与镜头平滑过渡开关 */
  crossCutSmoothing: boolean
}

export const DEFAULT_SMART_MOTION_CONFIG: SmartMotionConfig = {
  cursorSmoothingStrength: 0.65,
  autoFollowEnabled: false,
  autoFollowZoom: 1.5,
  autoFollowResponsiveness: 0.25,
  autoClickZoomEnabled: false,
  autoClickZoomScale: 2.0,
  autoClickEnterDuration: 0.32,
  autoClickHoldDuration: 0.85,
  autoClickExitDuration: 0.36,
  cursorColor: '#ffffff',
  cursorOutlineColor: '#111111',
  conflictMode: 'manualPriority',
  crossCutSmoothing: true,
}

export interface EvaluatedCursorFrame {
  /** 是否可见（B7 静止隐藏或无轨迹时为 false） */
  visible: boolean
  /** 不透明度（0..1，用于静止渐隐） */
  opacity: number
  /** 在源视频归一化坐标系 [0,1]×[0,1] 中的光标热点位置 */
  normX: number
  normY: number
  /** 动态倾斜角（弧度） */
  rotationRad: number
  /** 当前是否处于点击按压态 */
  isClicking: boolean
  /** 点击动效进度（0..1），无点击动效时为 null */
  clickProgress: number | null
  clickStyle: CursorClickEffectStyle
  assetID: string
  size: number
  color: string
  outlineColor: string
  clickOpacity: number
  clickScale: number
}

export interface EvaluatedSmartFrame {
  /** 当前镜头有效放大倍率（>= 1） */
  zoomScale: number
  /** 当前镜头中心归一化焦点（已按 zoomScale 边缘钳制，永不越界露黑边） */
  focusX: number
  focusY: number
  /** 本帧主导运镜来源（用于调试与冲突裁决验证） */
  activeZoomSource: 'none' | 'manual' | 'autoClick' | 'autoFollow'
  /** 归一化可见裁切窗口（位于屏幕源 [0,1]×[0,1] 内） */
  viewportRect: { x: number; y: number; width: number; height: number }
  /** 确定性光标与点击动效帧 */
  cursor: EvaluatedCursorFrame | null
}
