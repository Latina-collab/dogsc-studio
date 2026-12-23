/**
 * DogSC Windows — 录屏采集、硬件编码、分块恢复、悬浮窗口与真实光标轨迹类型契约（A1–A11 / B1 / D10）。
 * 仅包含 TypeScript 类型，兼容 main / preload / renderer 与 Node 24 擦除。
 */

export interface CaptureRegionRect {
  /** 逻辑 DIP 坐标（相对于虚拟桌面） */
  x: number
  y: number
  width: number
  height: number
  /** 所在显示器 ID 与缩放比（1 / 1.25 / 1.5 / 2） */
  displayId: string
  scaleFactor: number
  /** 显示器逻辑原点 */
  displayBounds: { x: number; y: number; width: number; height: number }
  /** 换算后的物理像素坐标（偶像素对齐，直接用于 ddagrab / gdigrab / 精准裁切） */
  physicalX: number
  physicalY: number
  physicalWidth: number
  physicalHeight: number
}

export type CapturedPointerKind = 'move' | 'leftDown' | 'leftUp' | 'rightDown' | 'rightUp'

export interface CapturedPointerEvent {
  /** 相对录制有效起始时刻的秒数（已扣除暂停时长） */
  time: number
  /** 归一化至被采集画面的 X 坐标（0..1） */
  x: number
  /** 归一化至被采集画面的 Y 坐标（0..1） */
  y: number
  kind: CapturedPointerKind
  rawX: number
  rawY: number
  dpiScale: number
  /** R09/B1：指针是否位于被采集目标客户区内部（移出窗口或选区时标记 false） */
  inside?: boolean
}

export interface HardwareEncoderInfo {
  id: 'h264_nvenc' | 'hevc_nvenc' | 'h264_qsv' | 'hevc_qsv' | 'h264_amf' | 'hevc_amf' | 'libx264' | 'libx265'
  label: string
  codec: 'h264' | 'hevc'
  hardware: boolean
  available: boolean
  testedMs: number
  error?: string
}

export interface HardwareEncoderProbeResult {
  encoders: HardwareEncoderInfo[]
  recommendedH264: string
  recommendedHevc: string
  probedAt: number
}

export interface CapturedFrameStats {
  width: number
  height: number
  durationSeconds: number
  frameCount: number
  actualFps: number
  duplicateFrames: number
  droppedFrames: number
  maxFrameGapMs: number
  ptsSamples: number[]
}

export type RecordingTrackRole = 'screen' | 'camera' | 'systemAudio' | 'micAudio'

export interface RegionCropRect {
  x: number
  y: number
  width: number
  height: number
}

export type RecordingTrackFinalizeStatus = 'ok' | 'absent' | 'recoverable' | 'failed'

export interface RecordingTrackFinalizeOutcome {
  track: RecordingTrackRole
  status: RecordingTrackFinalizeStatus
  chunkCount: number
  totalBytes: number
  outputPath?: string
  recoverableDir?: string
  error?: string
}

export interface RecordingChunkJournal {
  version: 1
  sessionId: string
  sessionDir: string
  startedAt: string
  updatedAt: string
  state: 'recording' | 'paused' | 'completed' | 'partial_failed' | 'interrupted' | 'disk_full' | 'failed'
  mode: 'screen' | 'window' | 'region' | 'cameraOnly'
  fps: number
  encoder: string
  region?: CaptureRegionRect | null
  /** R03：真实采集流像素尺寸 */
  captureFrameSize?: { width: number; height: number } | null
  /** R03：持久化的最终像素裁切矩形（恢复时强校验） */
  resolvedRegionCrop?: RegionCropRect | null
  /** R03：是否在写盘前已在采集端完成区域裁切 */
  preCropped?: boolean
  pausedMs: number
  activeDurationSec: number
  tracks: Record<RecordingTrackRole, { chunkFiles: string[]; totalBytes: number }>
  markers: RecordingMarkerItem[]
  memorySamplesMb: { t: number; rssMb: number; freeDiskMb: number }[]
  lastError?: string
  recoveryBoundaryNote?: string
  /** R07：按轨收尾结果 */
  trackOutcomes?: Record<RecordingTrackRole, RecordingTrackFinalizeOutcome>
  /** R03：已校验交付的输出路径 */
  deliveredOutputs?: Partial<Record<RecordingTrackRole, string>>
  /** R03：是否已安全回收本次会话临时分块/合并副本 */
  cleanupCompleted?: boolean
}

export interface RecordingMarkerItem {
  id: string
  time: number
  label: string
}

export interface RecoverableRecordingSummary {
  sessionId: string
  sessionDir: string
  startedAt: string
  updatedAt: string
  state: RecordingChunkJournal['state']
  mode?: RecordingChunkJournal['mode']
  activeDurationSec: number
  totalBytes: number
  chunkCount: number
  hasScreen: boolean
  hasCamera: boolean
  hasSystemAudio: boolean
  hasMicAudio: boolean
  failedTracks?: RecordingTrackRole[]
  deliveredScreenPath?: string
  recoveryBoundaryNote: string
}

export interface RecordingFinalizeResult {
  ok: boolean
  /** R07：存在已写入轨道合并/转码失败（即使主画面可用，也必须明确提示并保留恢复入口） */
  partialFailure?: boolean
  sessionId: string
  screenPath?: string
  cameraPath?: string
  systemAudioPath?: string
  micAudioPath?: string
  pointerEventsPath?: string
  pointerEventCount: number
  markers: RecordingMarkerItem[]
  durationSeconds: number
  encoderUsed: string
  trackOutcomes?: Record<RecordingTrackRole, RecordingTrackFinalizeOutcome>
  recoverableSessionDir?: string
  warnings?: string[]
  cleanedTempFiles?: number
  fallbackNotice?: string
  recoveryBoundaryNote?: string
  error?: string
}

export interface TeleprompterSettings {
  text: string
  fontSize: number
  speedPxPerSec: number
  paused: boolean
  alwaysOnTop: boolean
  opacity: number
}

export interface GlobalRecordingHotkeys {
  toggleRecord: string
  togglePause: string
  addMarker: string
}

export interface AvSyncCalibrationOffsets {
  cameraOffsetMs: number
  microphoneOffsetMs: number
  systemAudioOffsetMs: number
}

export interface NativeInteractiveStartOptions {
  outputPath?: string
  fps: 30 | 60
  sourceMode: 'ddagrab' | 'gdigrab'
  displayId?: string
  displayIndex?: number
  displayPhysicalBounds?: { x: number; y: number; width: number; height: number } | null
  region?: CaptureRegionRect | null
  preferHardware?: boolean
  simulateHardwareFailure?: boolean
}

export interface NativeInteractiveStartResult {
  ok: boolean
  sessionId: string
  encoderUsed: string
  displayId?: string
  displayIndex: number
  fallbackNotice?: string
  error?: string
}

export interface NativeInteractiveStopResult {
  ok: boolean
  outputPath: string
  encoderUsed: string
  segmentCount: number
  displayId?: string
  fallbackNotice?: string
  stats?: CapturedFrameStats
  elapsedMs: number
  stderr?: string
}
