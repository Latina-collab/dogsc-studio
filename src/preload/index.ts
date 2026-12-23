import type {
  CapturedFrameStats,
  CapturedPointerEvent,
  CaptureRegionRect,
  GlobalRecordingHotkeys,
  HardwareEncoderProbeResult,
  NativeInteractiveStartOptions,
  NativeInteractiveStartResult,
  NativeInteractiveStopResult,
  RecoverableRecordingSummary,
  RecordingChunkJournal,
  RecordingFinalizeResult,
  RecordingTrackRole,
  TeleprompterSettings,
} from '../capture-types'
import type {
  FramePipeStartRequest,
  SaveFrameRequest,
  ScenePresetItem,
  TimelineRequest,
} from '../export-options'
import type {
  CacheCleanupPreview,
  CacheCleanupResult,
  DogSCProjectEnvelope,
  ProjectAutosaveResult,
  ProjectCatalogEntry,
  ProjectLoadResult,
  ProjectMediaKind,
  ProjectSaveResult,
  StorageConfigResponse,
  StorageSpaceOverview,
  StorageUpdateRequest,
  StorageUpdateResult,
} from '../project-types'
/**
 * 预加载脚本：向渲染进程暴露最小必要的 API。
 * 不暴露 nodeIntegration，只开白名单通道。
 */
import { contextBridge, ipcRenderer } from 'electron'

export interface CaptureSource {
  id: string
  name: string
  type: 'screen' | 'window'
  thumbnail: string | null
  appIcon?: string | null
}

export interface SaveRecordingResult {
  path: string
  dir: string
  size: number
}

export interface ExportResult {
  code: number
  output: string
  dir?: string
  stderr: string
}

/** 媒体元数据（探测 + 缩略图）。 */
export interface MediaDescription {
  ok: boolean
  path?: string
  name?: string
  duration?: number
  width?: number
  height?: number
  fps?: number
  size?: number
  thumbnails?: string[]
  error?: string
  canceled?: boolean
}

export interface RecordingListItem {
  path: string
  name: string
  size: number
  createdAt: number
}

contextBridge.exposeInMainWorld('dogsc', {
  /** 列出录制源。withThumbnails=false 可跳过耗时的缩略图抓取。 */
  listCaptureSources: (opts?: { withThumbnails?: boolean; thumbnailWidth?: number }) =>
    ipcRenderer.invoke('capture:sources', opts) as Promise<CaptureSource[]>,

  /** 单独补屏幕缩略图（窗口缩略图量大，按需再取）。 */
  loadThumbnails: (width?: number) =>
    ipcRenderer.invoke('capture:thumbnails', width) as Promise<
      { id: string; thumbnail: string | null }[]
    >,

  /** 把录好的 webm 数据落盘，返回绝对路径。 */
  saveRecording: (data: ArrayBuffer, name?: string) =>
    ipcRenderer.invoke('recording:save', { data, name }) as Promise<SaveRecordingResult>,

  /** webm → mp4。 */
  exportToMp4: (opts: { input: string; output?: string; fps?: number }) =>
    ipcRenderer.invoke('export:toMp4', opts) as Promise<ExportResult>,

  /** 按剪辑时间线导出成片；进度经 onExportProgress 推送（0~100）。 */
  exportTimeline: (opts: TimelineRequest) => ipcRenderer.invoke('export:timeline', opts) as Promise<ExportResult & { code: number }>,

  /** 订阅导出进度。 */
  onExportProgress: (cb: (pct: number) => void) => {
    const listener = (_e: unknown, pct: number) => cb(pct)
    ipcRenderer.on('export:progress', listener)
    return () => ipcRenderer.removeListener('export:progress', listener)
  },

  /** 在资源管理器中定位文件。 */
  revealFile: (filePath: string) => ipcRenderer.invoke('shell:revealFile', filePath) as Promise<boolean>,

  /** 打开录制目录。 */
  openRecordings: () => ipcRenderer.invoke('shell:openRecordings') as Promise<string>,

  // ------------------------------------------------------------ 媒体资产

  /** 读取某个视频的元数据与缩略图（录制完成后自动导入用）。 */
  describeMedia: (filePath: string) =>
    ipcRenderer.invoke('media:describe', filePath) as Promise<MediaDescription>,

  /** 弹窗选择一个视频并导入。 */
  importMedia: () => ipcRenderer.invoke('media:import') as Promise<MediaDescription>,

  /** 列出录制目录下已有视频。 */
  listRecordings: () => ipcRenderer.invoke('media:listRecordings') as Promise<RecordingListItem[]>,

  /** 用系统默认播放器打开。 */
  openFile: (filePath: string) => ipcRenderer.invoke('shell:openFile', filePath) as Promise<boolean>,

  /** 把外部视频复制进录制目录。 */
  adoptMedia: (filePath: string) =>
    ipcRenderer.invoke('media:adopt', filePath) as Promise<{ ok: boolean; path?: string; error?: string }>,

  /** 弹窗选择背景媒体（图片或视频），返回绝对路径与类型。 */
  pickBackgroundMedia: () =>
    ipcRenderer.invoke('media:pickBackground') as Promise<{
      ok: boolean
      canceled?: boolean
      kind?: 'image' | 'video'
      path?: string
      error?: string
    }>,

  // ------------------------------------------------------------ 存储路径与缓存（G6 / G7）

  getStorageConfig: () =>
    ipcRenderer.invoke('storage:getConfig') as Promise<StorageConfigResponse>,

  updateStorageConfig: (patch: StorageUpdateRequest) =>
    ipcRenderer.invoke('storage:updateConfig', patch) as Promise<StorageUpdateResult>,

  pickStorageDirectory: (defaultPath?: string) =>
    ipcRenderer.invoke('storage:pickDirectory', defaultPath) as Promise<{
      ok: boolean
      canceled?: boolean
      path?: string
    }>,

  getStorageSpaceOverview: () =>
    ipcRenderer.invoke('storage:spaceOverview') as Promise<StorageSpaceOverview>,

  previewCacheCleanup: () =>
    ipcRenderer.invoke('storage:previewCleanup') as Promise<CacheCleanupPreview>,

  executeCacheCleanup: (selectedPaths?: string[]) =>
    ipcRenderer.invoke('storage:executeCleanup', selectedPaths) as Promise<CacheCleanupResult>,

  cleanupRecoveryResiduals: (selectedSessionIds: string[]) =>
    ipcRenderer.invoke('storage:cleanupRecoveryResiduals', selectedSessionIds) as Promise<{
      ok: boolean
      deletedFiles: number
      freedBytes: number
      skippedSessions: string[]
      errors: string[]
    }>,

  // ------------------------------------------------------------ 工程管理与崩溃恢复（G1 / G2 / G5）

  saveProject: (
    envelope: DogSCProjectEnvelope,
    opts?: { packageDir?: string; sessionId?: string }
  ) => ipcRenderer.invoke('project:save', { envelope, opts }) as Promise<ProjectSaveResult>,

  autosaveProject: (
    envelope: DogSCProjectEnvelope,
    opts: { packageDir?: string; sessionId: string }
  ) => ipcRenderer.invoke('project:autosave', { envelope, opts }) as Promise<ProjectAutosaveResult>,

  openProject: (packageDir: string, opts?: { preferAutosave?: boolean }) =>
    ipcRenderer.invoke('project:open', { packageDir, opts }) as Promise<ProjectLoadResult>,

  listRecentProjects: () =>
    ipcRenderer.invoke('project:listRecent') as Promise<ProjectCatalogEntry[]>,

  removeRecentProject: (id: string) =>
    ipcRenderer.invoke('project:removeRecent', id) as Promise<boolean>,

  relocateRecentProject: (id: string, newPackageDir: string) =>
    ipcRenderer.invoke('project:relocateProject', { id, newPackageDir }) as Promise<ProjectCatalogEntry | null>,

  relocateProjectMedia: (packageDir: string, mediaId: string, newAbsolutePath: string) =>
    ipcRenderer.invoke('project:relocateMedia', {
      packageDir,
      mediaId,
      newAbsolutePath,
    }) as Promise<ProjectLoadResult>,

  pickProjectDirectory: () =>
    ipcRenderer.invoke('project:pickProjectDir') as Promise<{
      ok: boolean
      canceled?: boolean
      path?: string
    }>,

  pickRelocateFile: (kind?: ProjectMediaKind | 'background') =>
    ipcRenderer.invoke('project:pickRelocateFile', kind) as Promise<{
      ok: boolean
      canceled?: boolean
      path?: string
    }>,

  markProjectSessionClean: (packageDir: string, sessionId?: string) =>
    ipcRenderer.invoke('project:markClean', { packageDir, sessionId }) as Promise<void>,

  syncProtectedPaths: (paths: string[]) =>
    ipcRenderer.invoke('project:syncProtectedPaths', paths) as Promise<boolean>,

  // ------------------------------------------------------------ 统一合成导出 / 单帧 / 预设（C1 / C11 / H3 / H4）

  beginFramePipeExport: (req: FramePipeStartRequest) =>
    ipcRenderer.invoke('export:beginFramePipe', req) as Promise<{
      ok: boolean
      canceled?: boolean
      sessionId?: string
      seconds?: number
      output?: string
      error?: string
    }>,

  writeFramePipeExport: (sessionId: string, frame: Uint8Array) =>
    ipcRenderer.invoke('export:writeFramePipe', { sessionId, frame }) as Promise<boolean>,

  finishFramePipeExport: (sessionId: string) =>
    ipcRenderer.invoke('export:finishFramePipe', sessionId) as Promise<ExportResult>,

  cancelFramePipeExport: (sessionId: string) =>
    ipcRenderer.invoke('export:cancelFramePipe', sessionId) as Promise<boolean>,

  saveSingleFramePng: (req: SaveFrameRequest) =>
    ipcRenderer.invoke('export:saveFrame', req) as Promise<{
      ok: boolean
      canceled?: boolean
      output?: string
      size?: number
      error?: string
    }>,

  loadScenePresets: () =>
    ipcRenderer.invoke('presets:load') as Promise<ScenePresetItem[]>,

  saveScenePreset: (input: {
    id?: string
    name: string
    canvasStyle: Record<string, unknown>
    opening?: Record<string, unknown>
    screenMotion?: Record<string, unknown>
  }) =>
    ipcRenderer.invoke('presets:save', input) as Promise<{
      ok: boolean
      preset?: ScenePresetItem
      presets?: ScenePresetItem[]
      error?: string
    }>,

  deleteScenePreset: (id: string) =>
    ipcRenderer.invoke('presets:delete', id) as Promise<{
      ok: boolean
      presets: ScenePresetItem[]
    }>,

  // ------------------------------------------------------------ 阶段 3：录屏增强、硬件编码、分块恢复、悬浮窗与真实光标（A1–A11 / B1）

  prepareDisplayMedia: (payload: { sourceId?: string | null; systemAudio?: boolean }) =>
    ipcRenderer.invoke('capture:prepareDisplayMedia', payload) as Promise<{ ok: boolean }>,

  selectCaptureRegion: () =>
    ipcRenderer.invoke('capture:selectRegion') as Promise<CaptureRegionRect | null>,

  listDisplays: () =>
    ipcRenderer.invoke('capture:displays') as Promise<
      { id: string; scaleFactor: number; bounds: { x: number; y: number; width: number; height: number } }[]
    >,

  probeHardwareEncoders: (opts?: { forceRefresh?: boolean; simulateFailure?: boolean }) =>
    ipcRenderer.invoke('capture:probeEncoders', opts) as Promise<HardwareEncoderProbeResult>,

  runNativeHardwareCapture: (opts: {
    outputPath?: string
    durationSeconds: number
    fps: 30 | 60
    region?: CaptureRegionRect | null
    sourceMode: 'ddagrab' | 'gdigrab' | 'synthetic4k60'
    preferHardware?: boolean
    simulateHardwareFailure?: boolean
  }) =>
    ipcRenderer.invoke('capture:runNativeCapture', opts) as Promise<{
      ok: boolean
      outputPath: string
      encoderUsed: string
      fallbackNotice?: string
      stats?: CapturedFrameStats
      elapsedMs: number
      stderr?: string
    }>,

  analyzeCapturedFrames: (videoPath: string, targetFps?: number) =>
    ipcRenderer.invoke('capture:analyzeFrames', { videoPath, targetFps }) as Promise<CapturedFrameStats>,

  startNativeInteractiveCapture: (opts: NativeInteractiveStartOptions) =>
    ipcRenderer.invoke('capture:startNativeInteractive', opts) as Promise<NativeInteractiveStartResult>,

  nativeStatus: (id: string) => ipcRenderer.invoke('capture:nativeStatus', id) as Promise<string | null>,
  pauseNativeInteractiveCapture: (sessionId: string) =>
    ipcRenderer.invoke('capture:pauseNativeInteractive', sessionId) as Promise<{ ok: boolean; segmentCount: number; error?: string }>,

  resumeNativeInteractiveCapture: (sessionId: string) =>
    ipcRenderer.invoke('capture:resumeNativeInteractive', sessionId) as Promise<{ ok: boolean; error?: string }>,

  stopNativeInteractiveCapture: (sessionId: string) =>
    ipcRenderer.invoke('capture:stopNativeInteractive', sessionId) as Promise<NativeInteractiveStopResult>,

  beginRecordingChunkSession: (opts: {
    mode: 'screen' | 'window' | 'region' | 'cameraOnly'
    fps: number
    encoder: string
    region?: CaptureRegionRect | null
  }) => ipcRenderer.invoke('recording:beginChunkSession', opts) as Promise<RecordingChunkJournal>,

  appendRecordingChunk: (payload: {
    sessionId: string
    track: RecordingTrackRole
    data: Uint8Array
    activeDurationSec?: number
    minFreeBytes?: number
    simulateDiskFull?: boolean
    simulateDriveLost?: boolean
  }) =>
    ipcRenderer.invoke('recording:appendChunk', payload) as Promise<{
      ok: boolean
      chunkCount: number
      totalBytes: number
      error?: string
      recoveryBoundaryNote?: string
    }>,

  updateRecordingSessionMeta: (payload: {
    sessionId: string
    state?: RecordingChunkJournal['state']
    pausedMs?: number
    activeDurationSec?: number
    markers?: { id: string; time: number; label: string }[]
    captureFrameSize?: { width: number; height: number } | null
    resolvedRegionCrop?: { x: number; y: number; width: number; height: number } | null
    preCropped?: boolean
  }) => ipcRenderer.invoke('recording:updateSessionMeta', payload) as Promise<{ ok: boolean }>,

  finalizeRecordingSession: (payload: {
    sessionDirOrId: string
    pointerEvents?: unknown[]
    regionCrop?: { x: number; y: number; width: number; height: number } | null
  }) => ipcRenderer.invoke('recording:finalizeSession', payload) as Promise<RecordingFinalizeResult>,

  listRecoverableRecordings: () =>
    ipcRenderer.invoke('recording:listRecoverable') as Promise<RecoverableRecordingSummary[]>,

  startPointerCapture: (bounds: {
    physicalX: number
    physicalY: number
    physicalWidth: number
    physicalHeight: number
    dpiScale: number
    targetWindowHwnd?: number
  }) => ipcRenderer.invoke('pointer:start', bounds) as Promise<{ ok: boolean }>,

  updatePointerBounds: (bounds: {
    physicalX: number
    physicalY: number
    physicalWidth: number
    physicalHeight: number
    dpiScale: number
    targetWindowHwnd?: number
  }) => ipcRenderer.invoke('pointer:updateBounds', bounds) as Promise<{ ok: boolean }>,

  pausePointerCapture: () => ipcRenderer.invoke('pointer:pause') as Promise<{ ok: boolean }>,
  resumePointerCapture: () => ipcRenderer.invoke('pointer:resume') as Promise<{ ok: boolean }>,
  stopPointerCapture: () => ipcRenderer.invoke('pointer:stop') as Promise<CapturedPointerEvent[]>,

  openTeleprompter: (settings: TeleprompterSettings) =>
    ipcRenderer.invoke('floating:openTeleprompter', settings) as Promise<{ opened: boolean; contentProtected: boolean }>,
  closeTeleprompter: () => ipcRenderer.invoke('floating:closeTeleprompter') as Promise<{ ok: boolean }>,
  openFloatingControlBar: () =>
    ipcRenderer.invoke('floating:openControlBar') as Promise<{ opened: boolean; contentProtected: boolean }>,
  updateFloatingControlBar: (activeSeconds: number, paused: boolean) =>
    ipcRenderer.invoke('floating:updateControlBar', { activeSeconds, paused }) as Promise<{ ok: boolean }>,
  closeFloatingControlBar: () => ipcRenderer.invoke('floating:closeControlBar') as Promise<{ ok: boolean }>,
  registerRecordingHotkeys: (hotkeys: GlobalRecordingHotkeys) =>
    ipcRenderer.invoke('floating:registerHotkeys', hotkeys) as Promise<{
      toggleRecord: boolean
      togglePause: boolean
      addMarker: boolean
    }>,
  unregisterRecordingHotkeys: () => ipcRenderer.invoke('floating:unregisterHotkeys') as Promise<{ ok: boolean }>,
  getFloatingDiagnostics: () =>
    ipcRenderer.invoke('floating:diagnostics') as Promise<{
      teleprompterOpen: boolean
      floatingBarOpen: boolean
      registeredHotkeys: string[]
    }>,
  onRecordingControlCommand: (cb: (cmd: 'toggleRecord' | 'togglePause' | 'addMarker' | 'stop') => void) => {
    const listener = (_e: unknown, cmd: 'toggleRecord' | 'togglePause' | 'addMarker' | 'stop') => cb(cmd)
    ipcRenderer.on('recording:controlCommand', listener)
    return () => ipcRenderer.removeListener('recording:controlCommand', listener)
  },

  // ---------------------------------------------------------------- Stage 5：受限沙箱 HTML 动效（C10）
  renderHtmlEffectFrame: (req: {
    html: string
    width: number
    height: number
    localTime: number
    duration: number
    params: Record<string, unknown>
  }) => ipcRenderer.invoke('effects:renderHtmlFrame', req),
  testHtmlSandboxSecurity: () => ipcRenderer.invoke('effects:testHtmlSandboxSecurity'),

  // ---------------------------------------------------------------- Stage 6：素材库（G3）、收藏（G4）与波形（D4）
  listLibraryAssets: () => ipcRenderer.invoke('library:list'),
  addLibraryAsset: (input: {
    sourcePath: string
    name?: string
    kind?: 'video' | 'image' | 'audio'
    category?: string
    tags?: string[]
    duration?: number
    width?: number
    height?: number
    fps?: number
    size?: number
    hasAudio?: boolean
  }) => ipcRenderer.invoke('library:add', input),
  importLibraryAsset: () => ipcRenderer.invoke('library:importDialog'),
  removeLibraryAsset: (id: string) => ipcRenderer.invoke('library:remove', id),
  listFavorites: () => ipcRenderer.invoke('favorites:list'),
  toggleFavoriteAsset: (input: {
    sourcePath: string
    name: string
    kind?: 'video' | 'image' | 'audio' | 'preset'
    note?: string
  }) => ipcRenderer.invoke('favorites:toggle', input),
  extractWaveformPeaks: (filePath: string, bucketCount?: number) =>
    ipcRenderer.invoke('media:extractWaveform', { filePath, bucketCount }),

  // ---------------------------------------------------------------- Stage 7：音频后处理、分离提取与响度检测（E1–E7）
  pickBgmAudioFile: () => ipcRenderer.invoke('audio:pickBgmFile'),
  extractAudioTrack: (inputPath: string) => ipcRenderer.invoke('audio:extractTrack', inputPath),
  measureAudioStats: (filePath: string) => ipcRenderer.invoke('audio:measureStats', filePath),

  // ---------------------------------------------------------------- Stage 8：字幕、离线配音/ASR、AI 助手与 MCP（F1–F11）
  pickImportSrt: () => ipcRenderer.invoke('subtitles:pickImportSrt'),
  saveExportSrt: (payload: { content: string; defaultName?: string; filePath?: string }) =>
    ipcRenderer.invoke('subtitles:saveExportSrt', payload),
  listSapiVoices: () => ipcRenderer.invoke('ai:listSapiVoices'),
  synthesizeTts: (req: { text: string; voiceName?: string; rate?: number; volume?: number }) =>
    ipcRenderer.invoke('ai:synthesizeTts', req),
  detectAudioSilences: (payload: { mediaPath: string; noiseDb?: number; minDurationSec?: number }) =>
    ipcRenderer.invoke('ai:detectSilences', payload),
  probeLocalAsr: (commandOverride?: string) => ipcRenderer.invoke('ai:probeLocalAsr', commandOverride),
  runLocalAsr: (payload: { mediaPath: string; commandOverride?: string; language?: string }) =>
    ipcRenderer.invoke('ai:runLocalAsr', payload),
  probeOfflineTranslator: () => ipcRenderer.invoke('ai:probeOfflineTranslator'),
  translateSubtitlesOffline: (req: { texts: string[]; direction: 'zh-en' | 'en-zh'; forceUnconfigured?: boolean }) =>
    ipcRenderer.invoke('ai:translateSubtitlesOffline', req),
  probeAiProviders: (overrides?: { codexCommand?: string; antigravityCommand?: string }) =>
    ipcRenderer.invoke('ai:probeProviders', overrides),
  requestAiProposal: (req: {
    provider: 'codex' | 'antigravity'
    prompt: string
    projectSummary: Record<string, unknown>
    commandOverride?: string
    timeoutMs?: number
    requestId?: string
  }) => ipcRenderer.invoke('ai:requestProposal', req),
  cancelAiProposal: (requestId: string) => ipcRenderer.invoke('ai:cancelProposal', requestId),
  startMcpServer: (preferredPort?: number) => ipcRenderer.invoke('mcp:start', preferredPort),
  stopMcpServer: () => ipcRenderer.invoke('mcp:stop'),
  getMcpStatus: () => ipcRenderer.invoke('mcp:status'),
  getMcpAuditLog: () => ipcRenderer.invoke('mcp:auditLog'),
  onMcpRendererRequest: (
    cb: (req: { callId: string; action: string; args: Record<string, unknown> }) => void
  ) => {
    const listener = (_e: unknown, req: { callId: string; action: string; args: Record<string, unknown> }) => cb(req)
    ipcRenderer.on('mcp:rendererRequest', listener)
    return () => ipcRenderer.removeListener('mcp:rendererRequest', listener)
  },
  sendMcpRendererResponse: (payload: {
    callId: string
    ok: boolean
    data?: Record<string, unknown>
    error?: string
  }) => ipcRenderer.send('mcp:rendererResponse', payload),

  // ---------------------------------------------------------------- Stage 9：批量重命名、取消直出导出、快捷键与主题偏好（H5/H6/G8/G11）
  cancelTimelineExport: () => ipcRenderer.invoke('export:cancelTimeline') as Promise<boolean>,
  resolveUniqueExportPath: (payload: { dir?: string; fileName: string; protectedPaths?: string[] }) =>
    ipcRenderer.invoke('export:resolveUniquePath', payload) as Promise<{ ok: boolean; path: string }>,
  loadShortcutPreferences: () => ipcRenderer.invoke('prefs:loadShortcuts'),
  saveShortcutPreferences: (prefs: unknown) => ipcRenderer.invoke('prefs:saveShortcuts', prefs),
  resetShortcutPreferences: () => ipcRenderer.invoke('prefs:resetShortcuts'),
  loadUiPreferences: () => ipcRenderer.invoke('prefs:loadUi'),
  saveUiPreferences: (prefs: { themeMode: 'dark' | 'light' }) => ipcRenderer.invoke('prefs:saveUi', prefs),
})
