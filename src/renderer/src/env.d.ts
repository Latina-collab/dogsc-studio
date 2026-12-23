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
} from '../../capture-types'
import type {
  FramePipeStartRequest,
  SaveFrameRequest,
  ScenePresetItem,
  TimelineRequest,
} from '../../export-options'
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
} from '../../project-types'

export interface CaptureSource {
  displayId?: string
  id: string
  name: string
  type: 'screen' | 'window'
  thumbnail: string | null
  appIcon?: string | null
}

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

export interface DogscBridgeApi {
  listCaptureSources: (opts?: { withThumbnails?: boolean; thumbnailWidth?: number }) => Promise<CaptureSource[]>
  loadThumbnails: (width?: number) => Promise<{ id: string; thumbnail: string | null }[]>
  saveRecording: (data: ArrayBuffer, name?: string) => Promise<{ path: string; dir: string; size: number }>
  exportToMp4: (opts: { input: string; output?: string; fps?: number }) => Promise<{ code: number; output: string; dir?: string; stderr: string }>
  exportTimeline: (opts: TimelineRequest) => Promise<{ code: number; output: string; dir?: string; stderr: string }>
  onExportProgress: (cb: (pct: number) => void) => () => void
  revealFile: (filePath: string) => Promise<boolean>
  openRecordings: () => Promise<string>
  describeMedia: (filePath: string) => Promise<MediaDescription>
  importMedia: () => Promise<MediaDescription>
  listRecordings: () => Promise<RecordingListItem[]>
  openFile: (filePath: string) => Promise<boolean>
  adoptMedia: (filePath: string) => Promise<{ ok: boolean; path?: string; error?: string }>
  pickBackgroundMedia: () => Promise<{ ok: boolean; canceled?: boolean; kind?: 'image' | 'video'; path?: string; error?: string }>

  // ---- 阶段 1：存储路径与缓存管理（G6 / G7）
  getStorageConfig: () => Promise<StorageConfigResponse>
  updateStorageConfig: (patch: StorageUpdateRequest) => Promise<StorageUpdateResult>
  pickStorageDirectory: (defaultPath?: string) => Promise<{ ok: boolean; canceled?: boolean; path?: string }>
  getStorageSpaceOverview: () => Promise<StorageSpaceOverview>
  previewCacheCleanup: () => Promise<CacheCleanupPreview>
  executeCacheCleanup: (selectedPaths?: string[]) => Promise<CacheCleanupResult>
  cleanupRecoveryResiduals: (selectedSessionIds: string[]) => Promise<{
    ok: boolean
    deletedFiles: number
    freedBytes: number
    skippedSessions: string[]
    errors: string[]
  }>

  // ---- 阶段 1：工程持久化、自动保存、崩溃恢复与最近工程（G1 / G2 / G5）
  saveProject: (envelope: DogSCProjectEnvelope, opts?: { packageDir?: string; sessionId?: string }) => Promise<ProjectSaveResult>
  autosaveProject: (envelope: DogSCProjectEnvelope, opts: { packageDir?: string; sessionId: string }) => Promise<ProjectAutosaveResult>
  openProject: (packageDir: string, opts?: { preferAutosave?: boolean }) => Promise<ProjectLoadResult>
  listRecentProjects: () => Promise<ProjectCatalogEntry[]>
  removeRecentProject: (id: string) => Promise<boolean>
  relocateRecentProject: (id: string, newPackageDir: string) => Promise<ProjectCatalogEntry | null>
  relocateProjectMedia: (packageDir: string, mediaId: string, newAbsolutePath: string) => Promise<ProjectLoadResult>
  pickProjectDirectory: () => Promise<{ ok: boolean; canceled?: boolean; path?: string }>
  pickRelocateFile: (kind?: ProjectMediaKind | 'background') => Promise<{ ok: boolean; canceled?: boolean; path?: string }>
  markProjectSessionClean: (packageDir: string, sessionId?: string) => Promise<void>
  syncProtectedPaths: (paths: string[]) => Promise<boolean>

  // ---- 阶段 2：统一逐帧合成导出 / 单帧 PNG / 场景预设（C1 / C11 / H3 / H4）
  beginFramePipeExport: (req: FramePipeStartRequest) => Promise<{
    ok: boolean
    canceled?: boolean
    sessionId?: string
    seconds?: number
    output?: string
    error?: string
  }>
  writeFramePipeExport: (sessionId: string, frame: Uint8Array) => Promise<boolean>
  finishFramePipeExport: (sessionId: string) => Promise<{ code: number; output: string; dir?: string; stderr: string }>
  cancelFramePipeExport: (sessionId: string) => Promise<boolean>
  saveSingleFramePng: (req: SaveFrameRequest) => Promise<{
    ok: boolean
    canceled?: boolean
    output?: string
    size?: number
    error?: string
  }>
  loadScenePresets: () => Promise<ScenePresetItem[]>
  saveScenePreset: (input: {
    id?: string
    name: string
    canvasStyle: Record<string, unknown>
    opening?: Record<string, unknown>
    screenMotion?: Record<string, unknown>
  }) => Promise<{ ok: boolean; preset?: ScenePresetItem; presets?: ScenePresetItem[]; error?: string }>
  deleteScenePreset: (id: string) => Promise<{ ok: boolean; presets: ScenePresetItem[] }>

  // ---- 阶段 3：录屏采集增强、分轨、硬件编码、分块恢复、悬浮防捕获与全局光标（A1–A11 / B1）
  prepareDisplayMedia: (payload: { sourceId?: string | null; systemAudio?: boolean }) => Promise<{ ok: boolean }>
  selectCaptureRegion: () => Promise<CaptureRegionRect | null>
  listDisplays: () => Promise<
    { id: string; scaleFactor: number; bounds: { x: number; y: number; width: number; height: number } }[]
  >
  probeHardwareEncoders: (opts?: { forceRefresh?: boolean; simulateFailure?: boolean }) => Promise<HardwareEncoderProbeResult>
  runNativeHardwareCapture: (opts: {
    outputPath?: string
    durationSeconds: number
    fps: 30 | 60
    region?: CaptureRegionRect | null
    sourceMode: 'ddagrab' | 'gdigrab' | 'synthetic4k60'
    preferHardware?: boolean
    simulateHardwareFailure?: boolean
  }) => Promise<{
    ok: boolean
    outputPath: string
    encoderUsed: string
    fallbackNotice?: string
    stats?: CapturedFrameStats
    elapsedMs: number
    stderr?: string
  }>
  analyzeCapturedFrames: (videoPath: string, targetFps?: number) => Promise<CapturedFrameStats>
  startNativeInteractiveCapture: (opts: NativeInteractiveStartOptions) => Promise<NativeInteractiveStartResult>
  nativeStatus: (id: string) => Promise<string | null>
  pauseNativeInteractiveCapture: (sessionId: string) => Promise<{ ok: boolean; segmentCount: number; error?: string }>
  resumeNativeInteractiveCapture: (sessionId: string) => Promise<{ ok: boolean; error?: string }>
  stopNativeInteractiveCapture: (sessionId: string) => Promise<NativeInteractiveStopResult>
  beginRecordingChunkSession: (opts: {
    mode: 'screen' | 'window' | 'region' | 'cameraOnly'
    fps: number
    encoder: string
    region?: CaptureRegionRect | null
  }) => Promise<RecordingChunkJournal>
  appendRecordingChunk: (payload: {
    sessionId: string
    track: RecordingTrackRole
    data: Uint8Array
    activeDurationSec?: number
    minFreeBytes?: number
    simulateDiskFull?: boolean
    simulateDriveLost?: boolean
  }) => Promise<{
    ok: boolean
    chunkCount: number
    totalBytes: number
    error?: string
    recoveryBoundaryNote?: string
  }>
  updateRecordingSessionMeta: (payload: {
    sessionId: string
    state?: RecordingChunkJournal['state']
    pausedMs?: number
    activeDurationSec?: number
    markers?: { id: string; time: number; label: string }[]
    captureFrameSize?: { width: number; height: number } | null
    resolvedRegionCrop?: { x: number; y: number; width: number; height: number } | null
    preCropped?: boolean
  }) => Promise<{ ok: boolean }>
  finalizeRecordingSession: (payload: {
    sessionDirOrId: string
    pointerEvents?: unknown[]
    regionCrop?: { x: number; y: number; width: number; height: number } | null
  }) => Promise<RecordingFinalizeResult>
  listRecoverableRecordings: () => Promise<RecoverableRecordingSummary[]>
  startPointerCapture: (bounds: {
    physicalX: number
    physicalY: number
    physicalWidth: number
    physicalHeight: number
    dpiScale: number
    targetWindowHwnd?: number
  }) => Promise<{ ok: boolean }>
  updatePointerBounds: (bounds: {
    physicalX: number
    physicalY: number
    physicalWidth: number
    physicalHeight: number
    dpiScale: number
    targetWindowHwnd?: number
  }) => Promise<{ ok: boolean }>
  pausePointerCapture: () => Promise<{ ok: boolean }>
  resumePointerCapture: () => Promise<{ ok: boolean }>
  stopPointerCapture: () => Promise<CapturedPointerEvent[]>
  openTeleprompter: (settings: TeleprompterSettings) => Promise<{ opened: boolean; contentProtected: boolean }>
  closeTeleprompter: () => Promise<{ ok: boolean }>
  openFloatingControlBar: () => Promise<{ opened: boolean; contentProtected: boolean }>
  updateFloatingControlBar: (activeSeconds: number, paused: boolean) => Promise<{ ok: boolean }>
  closeFloatingControlBar: () => Promise<{ ok: boolean }>
  registerRecordingHotkeys: (hotkeys: GlobalRecordingHotkeys) => Promise<{
    toggleRecord: boolean
    togglePause: boolean
    addMarker: boolean
  }>
  unregisterRecordingHotkeys: () => Promise<{ ok: boolean }>
  getFloatingDiagnostics: () => Promise<{
    teleprompterOpen: boolean
    floatingBarOpen: boolean
    registeredHotkeys: string[]
  }>
  onRecordingControlCommand: (cb: (cmd: 'toggleRecord' | 'togglePause' | 'addMarker' | 'stop') => void) => () => void
  renderHtmlEffectFrame: (req: {
    html: string
    width: number
    height: number
    localTime: number
    duration: number
    params: Record<string, unknown>
  }) => Promise<{
    ok: boolean
    dataUrl?: string
    width: number
    height: number
    cached?: boolean
    error?: string
  }>
  testHtmlSandboxSecurity: () => Promise<{
    hasRequire: boolean
    hasProcess: boolean
    hasDogscBridge: boolean
    httpFetchBlocked: boolean
    fileFetchBlocked: boolean
    allIsolated: boolean
  }>
  listLibraryAssets: () => Promise<
    {
      id: string
      kind: 'video' | 'image' | 'audio'
      name: string
      sourcePath: string
      category: string
      tags: string[]
      duration: number
      width: number
      height: number
      fps: number
      size: number
      hasAudio: boolean
      addedAt: string
      missing?: boolean
    }[]
  >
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
  }) => Promise<{ ok: boolean; item?: unknown; items?: unknown[]; error?: string }>
  importLibraryAsset: () => Promise<{
    ok: boolean
    canceled?: boolean
    item?: {
      id: string
      kind: 'video' | 'image' | 'audio'
      name: string
      sourcePath: string
      category: string
      tags: string[]
      duration: number
      width: number
      height: number
      fps: number
      size: number
      hasAudio: boolean
      addedAt: string
      missing?: boolean
    }
    items?: unknown[]
    error?: string
  }>
  removeLibraryAsset: (id: string) => Promise<{ ok: boolean; items: unknown[] }>
  listFavorites: () => Promise<
    {
      id: string
      kind: 'video' | 'image' | 'audio' | 'preset'
      name: string
      sourcePath: string
      note?: string
      createdAt: string
      missing?: boolean
    }[]
  >
  toggleFavoriteAsset: (input: {
    sourcePath: string
    name: string
    kind?: 'video' | 'image' | 'audio' | 'preset'
    note?: string
  }) => Promise<{ ok: boolean; favorited: boolean; favorites: unknown[] }>
  extractWaveformPeaks: (
    filePath: string,
    bucketCount?: number
  ) => Promise<{
    ok: boolean
    hasAudio: boolean
    duration: number
    bucketCount: number
    peaks: number[]
    cached: boolean
    error?: string
  }>
  pickBgmAudioFile: () => Promise<{ ok: boolean; canceled?: boolean; path?: string; name?: string }>
  extractAudioTrack: (
    inputPath: string
  ) => Promise<{ ok: boolean; path?: string; name?: string; duration?: number; error?: string }>
  measureAudioStats: (filePath: string) => Promise<{
    ok: boolean
    meanVolumeDb?: number | null
    maxVolumeDb?: number | null
    integratedLufs?: number | null
    truePeakDb?: number | null
    error?: string
  }>
  // Stage 8（F1–F11）
  pickImportSrt: () => Promise<{ ok: boolean; canceled?: boolean; path?: string; name?: string; content?: string; error?: string }>
  saveExportSrt: (payload: {
    content: string
    defaultName?: string
    filePath?: string
  }) => Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>
  listSapiVoices: () => Promise<{ ok: boolean; voices: { name: string; culture: string }[]; error?: string }>
  synthesizeTts: (req: {
    text: string
    voiceName?: string
    rate?: number
    volume?: number
  }) => Promise<{
    ok: boolean
    outputPath?: string
    duration?: number
    voiceName?: string
    engine: 'windows-sapi'
    error?: string
  }>
  detectAudioSilences: (payload: {
    mediaPath: string
    noiseDb?: number
    minDurationSec?: number
  }) => Promise<{ ok: boolean; silences: { start: number; end: number; duration: number }[]; error?: string }>
  probeLocalAsr: (commandOverride?: string) => Promise<{
    available: boolean
    backend: string | null
    commandPath: string | null
    modelDir: string
    detectedModels: string[]
    message: string
  }>
  runLocalAsr: (payload: {
    mediaPath: string
    commandOverride?: string
    language?: string
  }) => Promise<{
    ok: boolean
    backend?: string
    elapsedMs: number
    entries?: { id: string; startTime: number; endTime: number; text: string }[]
    rawOutput?: string
    error?: string
  }>
  probeOfflineTranslator: () => Promise<{
    available: boolean
    backend: string | null
    packagesDir: string | null
    installedDirections: ('zh-en' | 'en-zh')[]
    message: string
  }>
  translateSubtitlesOffline: (req: {
    texts: string[]
    direction: 'zh-en' | 'en-zh'
    forceUnconfigured?: boolean
  }) => Promise<{
    ok: boolean
    backend?: string
    direction: 'zh-en' | 'en-zh'
    translations?: string[]
    elapsedMs: number
    error?: string
  }>
  probeAiProviders: (overrides?: {
    codexCommand?: string
    antigravityCommand?: string
  }) => Promise<
    {
      id: 'codex' | 'antigravity'
      name: string
      available: boolean
      cliCommand: string | null
      installedAppPath: string | null
      mode: 'cli-configured' | 'cli-detected' | 'app-only-no-cli' | 'not-found'
      message: string
    }[]
  >
  requestAiProposal: (req: {
    provider: 'codex' | 'antigravity'
    prompt: string
    projectSummary: Record<string, unknown>
    commandOverride?: string
    timeoutMs?: number
    requestId?: string
  }) => Promise<{
    ok: boolean
    provider: 'codex' | 'antigravity'
    code?: 'OK' | 'UNAVAILABLE' | 'UNAUTHENTICATED' | 'TIMEOUT' | 'CANCELED' | 'INVALID_JSON' | 'EXEC_ERROR'
    elapsedMs: number
    commandUsed?: string
    proposal?: {
      id: string
      source: 'codex' | 'antigravity'
      title: string
      description: string
      commands: unknown[]
      createdAt: number
    }
    rawStdout?: string
    rawStderr?: string
    error?: string
  }>
  cancelAiProposal: (requestId: string) => Promise<{ ok: boolean }>
  startMcpServer: (preferredPort?: number) => Promise<{ running: boolean; endpoint: string; port: number }>
  stopMcpServer: () => Promise<{ ok: boolean }>
  getMcpStatus: () => Promise<{ running: boolean; endpoint: string | null; port: number; auditCount: number }>
  getMcpAuditLog: () => Promise<{ timestamp: string; method: string; toolName?: string; allowed: boolean; summary: string }[]>
  onMcpRendererRequest: (
    cb: (req: { callId: string; action: string; args: Record<string, unknown> }) => void
  ) => () => void
  sendMcpRendererResponse: (payload: {
    callId: string
    ok: boolean
    data?: Record<string, unknown>
    error?: string
  }) => void
  // Stage 9（H1/H2/H5/H6/H7/G8/G11）
  cancelTimelineExport: () => Promise<boolean>
  resolveUniqueExportPath: (payload: { dir?: string; fileName: string; protectedPaths?: string[] }) => Promise<{ ok: boolean; path: string }>
  loadShortcutPreferences: () => Promise<{
    editor: {
      playPause: string
      split: string
      deleteSegment: string
      undo: string
      redo: string
      saveProject: string
      exportVideo: string
      addMarker: string
    }
    globalRecording: {
      toggleRecord: string
      togglePause: string
      addMarker: string
    }
  }>
  saveShortcutPreferences: (prefs: unknown) => Promise<{
    ok: boolean
    prefs?: unknown
    conflicts?: string[]
    error?: string
  }>
  resetShortcutPreferences: () => Promise<{
    editor: {
      playPause: string
      split: string
      deleteSegment: string
      undo: string
      redo: string
      saveProject: string
      exportVideo: string
      addMarker: string
    }
    globalRecording: {
      toggleRecord: string
      togglePause: string
      addMarker: string
    }
  }>
  loadUiPreferences: () => Promise<{ themeMode: 'dark' | 'light' }>
  saveUiPreferences: (prefs: { themeMode: 'dark' | 'light' }) => Promise<{ themeMode: 'dark' | 'light' }>
}

declare global {
  interface Window {
    dogsc: DogscBridgeApi
  }
}
