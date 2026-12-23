/** IPC contract shared by the isolated renderer, preload and main builds. */
export interface OutputOptions {
  format: 'mp4' | 'm4a' | 'gif'
  videoCodec: 'h264' | 'hevc'
  quality: 'compact' | 'high' | 'maximum'
  frameRate: 30 | 60
  resolution: '原始素材' | '1080p' | '1440p' | '4K'
  volume: number
  /** H1：硬件加速开关（auto 自动选用已探通 GPU 编码器，失败自动回退软件编码） */
  hardwareAccel?: 'auto' | 'off'
  /** H1：由主进程探测后填入的实际编码器名（如 h264_nvenc / hevc_nvenc / libx264） */
  resolvedVideoEncoder?: string
  /** H1：故障注入，验证硬件编码失败自动回退软件编码 */
  simulateHardwareFailure?: boolean
  /** H2：GIF 导出尺寸/帧率/循环参数 */
  gifWidth?: number
  gifFps?: 10 | 15 | 24
  gifLoop?: 0 | 1
  /** H7：码率控制模式（quality 预设 CRF/CQ vs custom 自定义固定目标码率） */
  bitrateMode?: 'quality' | 'custom'
  /** H7：自定义视频目标码率（kbps，合法范围 500..100000） */
  customBitrateKbps?: number
}

export interface TimelineSegmentSpec {
  sourceStart: number
  sourceDuration: number
  playbackRate: number
  /** D1 多视频合轨可选：该片段所属源文件路径（缺省时使用顶层 input） */
  inputPath?: string
  /** D1 多视频合轨可选：该源是否含音轨（无音轨片段混音时自动补齐同长度静音） */
  hasAudio?: boolean
}

export interface ExportRangeSpec {
  start: number
  end: number
}

export interface ExtraAudioTrackSpec {
  path: string
  volume: number
  muted?: boolean
  offsetMs?: number
  /** E4 / E5 / E7 / R06：轨道角色（bgm 参与侧链闪避，voiceover / detached / bgm 走独立时间定位） */
  role?: 'systemAudio' | 'micAudio' | 'bgm' | 'detached' | 'voiceover' | 'cameraAudio'
  /** E4 / E7：独立音轨在输出时间线的起始位置（秒） */
  outputStart?: number
  /** E4 / E7：独立音轨源内裁切起点（秒） */
  sourceStart?: number
  /** E4 / E7：独立音轨持续时长（秒） */
  outputDuration?: number
}

export interface AudioProcessingSpec {
  /** E1：麦克风/人声频谱降噪 */
  denoiseEnabled?: boolean
  denoiseStrength?: number
  /** E2：人声清晰度增强 + 动态压缩 + 限幅防削波 */
  voiceEnhanceEnabled?: boolean
  voiceEnhanceStrength?: number
  /** E3：EBU R128 自动响度平衡 */
  loudnessNormalizeEnabled?: boolean
  targetLufs?: number
  /** E5：人声触发背景音乐自动压低 */
  duckingEnabled?: boolean
  duckingAmountDb?: number
  duckingReleaseMs?: number
  /** E6：总输出音频淡入淡出（秒） */
  fadeInSeconds?: number
  fadeOutSeconds?: number
  /** E7：主视频原音轨已分离，跳过主视频内置音轨防重复混音 */
  mutePrimarySourceAudio?: boolean
}

export interface TimelineRequest {
  input: string
  segments: TimelineSegmentSpec[]
  output?: string
  options?: Partial<OutputOptions>
  range?: ExportRangeSpec
  extraAudioTracks?: ExtraAudioTrackSpec[]
  audioProcessing?: AudioProcessingSpec
  /** R01：该次导出必须禁止覆盖的全部受保护素材/工程引用绝对路径 */
  protectedPaths?: string[]
}

export interface FramePipeStartRequest {
  width: number
  height: number
  fps: 30 | 60
  input: string
  segments: TimelineSegmentSpec[]
  output?: string
  options?: Partial<OutputOptions>
  range?: ExportRangeSpec
  extraAudioTracks?: ExtraAudioTrackSpec[]
  audioProcessing?: AudioProcessingSpec
  /** R01：该次导出必须禁止覆盖的全部受保护素材/工程引用绝对路径 */
  protectedPaths?: string[]
}

export interface SaveFrameRequest {
  pngDataUrl: string
  output?: string
  defaultName?: string
  /** R01：单帧 PNG 保存时同样禁止覆盖工程引用的图片/素材 */
  protectedPaths?: string[]
}

export interface ScenePresetItem {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  canvasStyle: Record<string, unknown>
  opening?: Record<string, unknown>
  screenMotion?: Record<string, unknown>
}
