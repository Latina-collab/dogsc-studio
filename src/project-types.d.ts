/**
 * DogSC Windows 跨进程共享类型契约（仅含类型声明，供 main / preload / renderer 共享）。
 *
 * 约定：
 * 1. 本文件只包含 TypeScript `type` / `interface`，零运行时代码，
 *    保持 tsconfig.main.json / tsconfig.preload.json 的 rootDir 兼容与 Node 24 原生 TS 擦除兼容。
 * 2. 涵盖阶段 1（G1/G2/G5/G6/G7 + D1/D2 底座）及后续阶段预留字段，避免反复改存档 schema。
 */
import type { OutputOptions } from './export-options'

// ---------------------------------------------------------------- 存储路径与缓存管理（G6 / G7）

export interface StoragePathsConfig {
  /** 数据根目录（默认 %USERPROFILE%\Videos\DogSC Studio，可由 DOGSC_DATA_DIR 覆盖） */
  dataRoot: string
  /** 录像目录 */
  recordingsDir: string
  /** 工程目录 */
  projectsDir: string
  /** 素材目录 */
  assetsDir: string
  /** 导出目录 */
  exportsDir: string
  /** 可控缓存目录（缩略图、波形、临时转码/导出暂存） */
  cacheDir: string
}

export type StoragePathKey = keyof Omit<StoragePathsConfig, 'dataRoot'>

export interface StoragePathStatus {
  key: StoragePathKey
  label: string
  path: string
  exists: boolean
  writable: boolean
  hasChinese: boolean
  hasSpaces: boolean
  errorCode?: string
  errorMessage?: string
}

export interface UncontrolledSystemWriteInfo {
  name: string
  path: string
  reason: string
}

export interface StorageConfigResponse {
  config: StoragePathsConfig
  configFile: string
  statuses: StoragePathStatus[]
  uncontrolledWrites: UncontrolledSystemWriteInfo[]
  defaultRoot: string
  envOverride: string | null
}

export interface StorageUpdateRequest {
  recordingsDir?: string
  projectsDir?: string
  assetsDir?: string
  exportsDir?: string
  cacheDir?: string
}

export interface StorageUpdateResult {
  ok: boolean
  config?: StoragePathsConfig
  statuses?: StoragePathStatus[]
  error?: string
}

export interface StorageCategoryUsage {
  key: StoragePathKey
  label: string
  path: string
  bytes: number
  fileCount: number
  exists: boolean
  writable: boolean
  protected: boolean
  error?: string
}

export interface StorageSpaceOverview {
  categories: StorageCategoryUsage[]
  totalAppBytes: number
  disks: {
    root: string
    totalBytes: number
    freeBytes: number
    availableBytes: number
    error?: string
  }[]
  scannedAt: number
}

export interface CacheCleanupCandidate {
  path: string
  relativePath: string
  size: number
  mtimeMs: number
  category: 'thumbnails' | 'waveforms' | 'exportTemp' | 'previewTemp' | 'otherCache'
}

export interface CompletedRecoveryResidualItem {
  sessionId: string
  sessionDir: string
  mode: string
  startedAt: string
  updatedAt: string
  fileCount: number
  totalBytes: number
  files: string[]
}

export interface CacheCleanupPreview {
  cacheDir: string
  candidates: CacheCleanupCandidate[]
  totalReclaimableBytes: number
  /** R03/G7：历史已完成且无工程引用的录制临时分块残留清单（需用户显式勾选清理，不随默认缓存自动删除） */
  completedRecoveryResiduals?: CompletedRecoveryResidualItem[]
  protectedSummary: {
    recordingsProtected: boolean
    exportsProtected: boolean
    projectsProtected: boolean
    favoritesProtected: boolean
    recoveryProtected: boolean
    protectedPathCount: number
  }
  warnings: string[]
}

export interface CacheCleanupResult {
  ok: boolean
  deletedCount: number
  freedBytes: number
  skippedCount: number
  errors: string[]
  beforeCacheBytes: number
  afterCacheBytes: number
}

// ---------------------------------------------------------------- 多素材与多轨数据结构（D1 / D2）

export type ProjectMediaKind = 'video' | 'audio' | 'image'

export interface ProjectMediaItem {
  id: string
  kind: ProjectMediaKind
  name: string
  /** 当前指向的绝对路径（缺失时可重新定位更新） */
  sourcePath: string
  /** 可选：工程包内相对路径（例如 media/screen.mp4） */
  relativePath?: string
  duration: number
  width: number
  height: number
  fps: number
  size: number
  hasAudio: boolean
  origin: 'recording' | 'import' | 'asset' | 'generated'
  createdAt: number
  /** 运行时核验是否缺失（不持久化为 true 阻塞恢复，打开时动态刷新） */
  missing?: boolean
}

export type TimelineTrackKind = 'video' | 'pip' | 'audio' | 'bgm' | 'subtitle' | 'effect'

export interface TimelineTrackClip {
  id: string
  mediaId?: string
  label: string
  /** 在输出时间线上的起始时间（秒） */
  outputStart: number
  /** 在输出时间线上的持续时间（秒） */
  outputDuration: number
  /** 对应源媒体内的起始时间（秒） */
  sourceStart: number
  /** 对应源媒体内消耗的时长（秒） */
  sourceDuration: number
  playbackRate: number
  volume?: number
  muted?: boolean
  fadeInSeconds?: number
  fadeOutSeconds?: number
  /** 轨道专属扩展负载（画中画矩形、蒙版、字幕文本、马赛克/标注/HTML动效参数等） */
  payload?: Record<string, unknown>
}

export interface TimelineTrackDefinition {
  id: string
  kind: TimelineTrackKind
  name: string
  zIndex: number
  locked: boolean
  disabled: boolean
  muted: boolean
  solo: boolean
  volume: number
  clips: TimelineTrackClip[]
}

export interface SerializedScreenMotionState {
  position: { x: number; y: number }
  scale: number
  rotationX: number
  rotationY: number
  rotationZ: number
  perspective: number
}

export interface SerializedSubtitleEntry {
  id: string
  startTime: number
  endTime: number
  text: string
  translation?: string
  /** R06：字幕时间域（source = 跟随原素材源时间，随删段/变速/定格/拼接同步映射；output = 固定输出时间，随总时长裁剪防越界） */
  timeDomain?: 'source' | 'output'
  /** R06：源时间字幕归属的媒体 ID（多源合轨时用于绑定对应素材） */
  mediaId?: string
}

export interface SerializedAudioProcessingConfig {
  denoiseEnabled: boolean
  denoiseStrength: number
  voiceEnhanceEnabled: boolean
  voiceEnhanceStrength: number
  loudnessNormalizeEnabled: boolean
  targetLufs: number
  duckingEnabled: boolean
  duckingAmountDb: number
  duckingReleaseMs: number
  fadeInSeconds: number
  fadeOutSeconds: number
  detachedAudioTrackIds: string[]
}

/**
 * DogSC Windows 统一工程文件包络（project.json / autosave.json）。
 * 内嵌上游 schema v27 的 `recorderProject`，并在顶层附加 Windows 增强字段。
 */
export interface DogSCProjectEnvelope {
  schemaVersion: 28
  id: string
  title: string
  createdAt: string
  updatedAt: string
  appVersion: string
  /** 上游 v27 RecorderProject 经 encodeRecorderProject 序列化后的完整对象 */
  recorderProject: Record<string, unknown>
  /** 当前主媒体资产 ID（对应 mediaPool 中主视频） */
  primaryMediaId: string | null
  /** D1：工程内所有媒体池（主录屏、拼接视频、摄像头、分轨音频、BGM、背景图片等） */
  mediaPool: ProjectMediaItem[]
  /** D1：主时间线各 RecordingSegment.id → mediaPool[].id 映射（缺省时回落到 primaryMediaId） */
  primaryClipSources: Record<string, string>
  /** D2：多轨时间线定义（视频、画中画、音轨、BGM、字幕、特效） */
  tracks: TimelineTrackDefinition[]
  /** 兼容现有全局 3D 运镜面板状态 */
  screenMotion: SerializedScreenMotionState
  /** 预览与导出共用主音量（0..2） */
  audioMasterVolume: number
  /** 导出面板参数（不含 volume） */
  outputOptions: Omit<OutputOptions, 'volume'>
  /** F1–F4 预留字幕表 */
  subtitles: SerializedSubtitleEntry[]
  /** E1–E7 预留音频后期参数 */
  audioProcessing: SerializedAudioProcessingConfig
  /** 预留扩展块（定格帧、曲线变速、标注、HTML 动效、转场、音画同步偏移、自定义快捷键覆盖等） */
  extensions: Record<string, unknown>
}

// ---------------------------------------------------------------- 工程管理与崩溃恢复（G1 / G2 / G5）

export interface MissingMediaNotice {
  mediaId: string
  name: string
  kind: ProjectMediaKind | 'background'
  expectedPath: string
}

export interface ProjectCatalogEntry {
  id: string
  title: string
  packageDir: string
  projectFile: string
  createdAt: string
  updatedAt: string
  duration: number
  segmentCount: number
  primaryMediaName: string
  missing: boolean
  hasAutosave: boolean
  recoverable: boolean
  autosaveUpdatedAt?: string
}

export interface ProjectSaveResult {
  ok: boolean
  id?: string
  packageDir?: string
  projectFile?: string
  updatedAt?: string
  error?: string
  errorCode?: string
}

export interface ProjectAutosaveResult {
  ok: boolean
  autosaveFile?: string
  updatedAt?: string
  error?: string
  errorCode?: string
}

export interface ProjectLoadResult {
  ok: boolean
  packageDir?: string
  envelope?: DogSCProjectEnvelope
  recoveredFrom?: 'project' | 'backup' | 'autosave'
  autosaveAvailable?: boolean
  autosaveUpdatedAt?: string
  warnings: string[]
  missingMedia: MissingMediaNotice[]
  error?: string
  errorCode?: string
}
