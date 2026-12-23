/**
 * DogSC Windows — 扩展工程文档模型（D1 多视频合轨 / D2 多轨时间线 / G1 持久化包络）
 *
 * Windows 独有扩展层（兼容并内嵌上游 v27 RecorderProject，不虚构 Swift 源文件行号）。
 * 原则：纯 TypeScript、零 DOM/Node 依赖，可同时被渲染进程 Store 与纯逻辑自动化测试导入。
 */
import type { OutputOptions } from '../../../export-options'
import type {
  DogSCProjectEnvelope,
  ProjectMediaItem,
  SerializedAudioProcessingConfig,
  SerializedSubtitleEntry,
  TimelineTrackClip,
  TimelineTrackDefinition,
} from '../../../project-types'
import { makeExportSettings } from './ExportSettings'
import type { MediaAsset } from './MediaAsset'
import {
  decodeRecorderProject,
  encodeRecorderProject,
  makeProjectMediaManifest,
  makeProjectMediaReference,
  makeRecorderProject,
  type RecorderProject,
} from './ProjectMediaModel'
import {
  makeRecordingSegment,
  randomUUID,
  type RecordingSegment,
} from './ProjectTimeline'
import {
  validateAudioStyle,
  validateCameraStyle,
  validateCanvasStyle,
  validateCursorStyle,
  validateMotionStyle,
  validateRecorderProject,
} from './ProjectValidator'
import { DEFAULT_SCREEN_MOTION, type ScreenMotionState } from './ScreenTransform'

export const DOGSC_ENVELOPE_SCHEMA_VERSION = 28 as const
export const DOGSC_APP_VERSION = '0.2.0-win'

export const DEFAULT_AUDIO_PROCESSING: SerializedAudioProcessingConfig = {
  denoiseEnabled: false,
  denoiseStrength: 0.5,
  voiceEnhanceEnabled: false,
  voiceEnhanceStrength: 0.5,
  loudnessNormalizeEnabled: false,
  targetLufs: -16,
  duckingEnabled: false,
  duckingAmountDb: -12,
  duckingReleaseMs: 350,
  fadeInSeconds: 0,
  fadeOutSeconds: 0,
  detachedAudioTrackIds: [],
}

export interface ProjectDocumentState {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  appVersion: string
  recorderProject: RecorderProject
  primaryMediaId: string | null
  mediaPool: ProjectMediaItem[]
  primaryClipSources: Record<string, string>
  tracks: TimelineTrackDefinition[]
  screenMotion: ScreenMotionState
  audioMasterVolume: number
  outputOptions: Omit<OutputOptions, 'volume'>
  subtitles: SerializedSubtitleEntry[]
  audioProcessing: SerializedAudioProcessingConfig
  extensions: Record<string, unknown>
}

export function createDefaultTracks(): TimelineTrackDefinition[] {
  return [
    { id: 'track-video-main', kind: 'video', name: '主视频轨', zIndex: 10, locked: false, disabled: false, muted: false, solo: false, volume: 1, clips: [] },
    { id: 'track-pip', kind: 'pip', name: '画中画轨', zIndex: 20, locked: false, disabled: false, muted: false, solo: false, volume: 1, clips: [] },
    { id: 'track-effect', kind: 'effect', name: '标注与特效轨', zIndex: 30, locked: false, disabled: false, muted: false, solo: false, volume: 1, clips: [] },
    { id: 'track-subtitle', kind: 'subtitle', name: '字幕轨', zIndex: 40, locked: false, disabled: false, muted: false, solo: false, volume: 1, clips: [] },
    { id: 'track-audio-main', kind: 'audio', name: '人声与系统音轨', zIndex: 5, locked: false, disabled: false, muted: false, solo: false, volume: 1, clips: [] },
    { id: 'track-bgm', kind: 'bgm', name: '背景音乐轨', zIndex: 1, locked: false, disabled: false, muted: false, solo: false, volume: 0.6, clips: [] },
  ]
}

export function createDefaultOutputOptions(): Omit<OutputOptions, 'volume'> {
  return {
    ...makeExportSettings(),
    format: 'mp4',
    frameRate: 30,
  }
}

export function mediaAssetToProjectMediaItem(asset: MediaAsset, hasAudio = true): ProjectMediaItem {
  return {
    id: asset.id,
    kind: 'video',
    name: asset.name,
    sourcePath: asset.path,
    duration: asset.duration,
    width: asset.width,
    height: asset.height,
    fps: asset.fps,
    size: asset.size,
    hasAudio,
    origin: asset.origin,
    createdAt: asset.createdAt,
  }
}

export function projectMediaItemToMediaAsset(
  item: ProjectMediaItem,
  thumbnails: string[] = []
): MediaAsset {
  return {
    id: item.id,
    path: item.sourcePath,
    name: item.name,
    duration: item.duration,
    width: item.width,
    height: item.height,
    fps: item.fps,
    size: item.size,
    origin: item.origin === 'recording' ? 'recording' : 'import',
    createdAt: item.createdAt,
    thumbnails,
  }
}

export function createProjectDocumentState(opts?: {
  id?: string
  title?: string
  asset?: MediaAsset | null
  recorderProject?: RecorderProject
}): ProjectDocumentState {
  const now = new Date().toISOString()
  const id = opts?.id?.trim() || `proj_${randomUUID()}`
  const asset = opts?.asset ?? null
  const title = opts?.title?.trim() || asset?.name || '未命名工程'

  const mediaPool: ProjectMediaItem[] = asset ? [mediaAssetToProjectMediaItem(asset)] : []
  const primaryMediaId = asset ? asset.id : null

  const baseProject =
    opts?.recorderProject ??
    makeRecorderProject({
      title,
      createdAt: now,
      media: asset
        ? makeProjectMediaManifest({
            screen: makeProjectMediaReference({ relativePath: asset.path }),
          })
        : null,
    })

  return {
    id,
    title,
    createdAt: baseProject.createdAt || now,
    updatedAt: now,
    appVersion: DOGSC_APP_VERSION,
    recorderProject: { ...baseProject, title },
    primaryMediaId,
    mediaPool,
    primaryClipSources: {},
    tracks: createDefaultTracks(),
    screenMotion: { ...DEFAULT_SCREEN_MOTION },
    audioMasterVolume: 1,
    outputOptions: createDefaultOutputOptions(),
    subtitles: [],
    audioProcessing: { ...DEFAULT_AUDIO_PROCESSING, detachedAudioTrackIds: [] },
    extensions: {},
  }
}

export function createProjectEnvelope(opts?: {
  id?: string
  title?: string
  asset?: MediaAsset | null
  recorderProject?: RecorderProject
}): DogSCProjectEnvelope {
  return encodeProjectEnvelope(createProjectDocumentState(opts))
}

export function validateProjectDocumentState(state: ProjectDocumentState): void {
  if (!state.id || !state.id.trim()) throw new Error('工程缺少有效 ID')
  if (!state.title || !state.title.trim()) throw new Error('工程标题不能为空')

  const distinctSources = new Set(Object.values(state.primaryClipSources))
  const isMultiSource = distinctSources.size > 1
  if (!isMultiSource) {
    validateRecorderProject(state.recorderProject)
  } else {
    // D1 多视频合轨：画布/摄像头/音频/光标/动画沿用上游完整校验，主轨按媒体源分组校验不重叠
    validateCanvasStyle(state.recorderProject.canvas)
    validateCameraStyle(state.recorderProject.camera)
    validateAudioStyle(state.recorderProject.audio)
    validateCursorStyle(state.recorderProject.cursorStyle)
    validateMotionStyle(state.recorderProject.motion)
    const seq = state.recorderProject.timeline.sourceSequence
    if (seq.kind === 'edited') {
      if (seq.segments.length === 0) throw new Error('多视频合轨至少需要保留一段素材')
      const seenSegIds = new Set<string>()
      const byMedia = new Map<string, { start: number; end: number }[]>()
      for (const seg of seq.segments) {
        if (!seg.id || seenSegIds.has(seg.id)) throw new Error(`片段 ID 重复或为空：${seg.id}`)
        seenSegIds.add(seg.id)
        if (!Number.isFinite(seg.sourceStart) || seg.sourceStart < 0) throw new Error('片段起始时间非法')
        if (!Number.isFinite(seg.sourceDuration) || seg.sourceDuration <= 0) throw new Error('片段时长必须大于 0')
        if (!Number.isFinite(seg.playbackRate) || seg.playbackRate <= 0) throw new Error('片段倍速必须大于 0')
        const mId = state.primaryClipSources[seg.id] ?? state.primaryMediaId ?? '__primary__'
        const list = byMedia.get(mId) ?? []
        list.push({ start: seg.sourceStart, end: seg.sourceStart + seg.sourceDuration })
        byMedia.set(mId, list)
      }
      for (const [mId, ranges] of byMedia.entries()) {
        ranges.sort((a, b) => a.start - b.start)
        for (let i = 1; i < ranges.length; i += 1) {
          if (ranges[i].start < ranges[i - 1].end - 1e-4) {
            throw new Error(`同一媒体源（${mId}）存在重叠的片段源区间`)
          }
        }
      }
    }
  }

  if (!Number.isFinite(state.audioMasterVolume) || state.audioMasterVolume < 0 || state.audioMasterVolume > 4) {
    throw new Error(`主音量非法：${state.audioMasterVolume}`)
  }

  const mediaIds = new Set<string>()
  for (const m of state.mediaPool) {
    if (!m.id || mediaIds.has(m.id)) throw new Error(`媒体池存在重复或空 ID：${m.id}`)
    mediaIds.add(m.id)
    if (!Number.isFinite(m.duration) || m.duration < 0) throw new Error(`媒体时长非法：${m.name}`)
    if (!Number.isFinite(m.width) || m.width < 0 || !Number.isFinite(m.height) || m.height < 0) {
      throw new Error(`媒体分辨率非法：${m.name}`)
    }
  }
  if (state.primaryMediaId !== null && !mediaIds.has(state.primaryMediaId)) {
    throw new Error(`主媒体引用不存在于媒体池：${state.primaryMediaId}`)
  }
  for (const [segId, mediaId] of Object.entries(state.primaryClipSources)) {
    if (!mediaIds.has(mediaId)) {
      throw new Error(`片段 ${segId} 引用的媒体 ${mediaId} 不存在于媒体池`)
    }
  }

  const trackIds = new Set<string>()
  for (const tr of state.tracks) {
    if (!tr.id || trackIds.has(tr.id)) throw new Error(`轨道 ID 重复或为空：${tr.id}`)
    trackIds.add(tr.id)
    if (!Number.isFinite(tr.volume) || tr.volume < 0 || tr.volume > 4) {
      throw new Error(`轨道 ${tr.name} 音量非法`)
    }
    for (const clip of tr.clips) {
      if (!Number.isFinite(clip.outputStart) || clip.outputStart < 0) {
        throw new Error(`轨道 ${tr.name} 片段起始时间非法`)
      }
      if (!Number.isFinite(clip.outputDuration) || clip.outputDuration <= 0) {
        throw new Error(`轨道 ${tr.name} 片段时长必须大于 0`)
      }
      if (!Number.isFinite(clip.playbackRate) || clip.playbackRate <= 0) {
        throw new Error(`轨道 ${tr.name} 片段倍速必须大于 0`)
      }
    }
  }
}

export function encodeProjectEnvelope(state: ProjectDocumentState): DogSCProjectEnvelope {
  validateProjectDocumentState(state)
  return {
    schemaVersion: DOGSC_ENVELOPE_SCHEMA_VERSION,
    id: state.id,
    title: state.title,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    appVersion: state.appVersion || DOGSC_APP_VERSION,
    recorderProject: encodeRecorderProject({
      ...state.recorderProject,
      title: state.title,
    }),
    primaryMediaId: state.primaryMediaId,
    mediaPool: state.mediaPool.map(m => ({ ...m })),
    primaryClipSources: { ...state.primaryClipSources },
    tracks: state.tracks.map(t => ({
      ...t,
      clips: t.clips.map(c => ({ ...c, payload: c.payload ? { ...c.payload } : undefined })),
    })),
    screenMotion: {
      ...state.screenMotion,
      position: { ...state.screenMotion.position },
    },
    audioMasterVolume: state.audioMasterVolume,
    outputOptions: { ...state.outputOptions },
    subtitles: state.subtitles.map(s => ({ ...s })),
    audioProcessing: {
      ...state.audioProcessing,
      detachedAudioTrackIds: [...state.audioProcessing.detachedAudioTrackIds],
    },
    extensions: { ...state.extensions },
  }
}

function asFinite(value: unknown, fallback: number, fieldName: string): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`字段 ${fieldName} 不是合法有限数值`)
  }
  return value
}

export function decodeProjectEnvelope(raw: unknown): ProjectDocumentState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('工程文件不是合法 JSON 对象')
  }
  const obj = raw as Record<string, unknown>
  if (obj.schemaVersion !== DOGSC_ENVELOPE_SCHEMA_VERSION) {
    throw new Error(`不支持的工程包络版本：${String(obj.schemaVersion)}`)
  }
  if (typeof obj.id !== 'string' || !obj.id.trim()) throw new Error('工程缺少 id')
  if (typeof obj.title !== 'string' || !obj.title.trim()) throw new Error('工程缺少 title')
  if (!obj.recorderProject || typeof obj.recorderProject !== 'object') {
    throw new Error('工程缺少 recorderProject 字段')
  }

  const recorderProject = decodeRecorderProject(obj.recorderProject)
  if (!Array.isArray(obj.mediaPool)) throw new Error('工程缺少 mediaPool 数组')
  const mediaPool: ProjectMediaItem[] = obj.mediaPool.map((m, idx) => {
    if (!m || typeof m !== 'object') throw new Error(`mediaPool[${idx}] 非法`)
    const r = m as Record<string, unknown>
    if (typeof r.id !== 'string' || !r.id) throw new Error(`mediaPool[${idx}] 缺少 id`)
    const kind = r.kind === 'audio' || r.kind === 'image' ? r.kind : 'video'
    return {
      id: r.id,
      kind,
      name: typeof r.name === 'string' ? r.name : '未命名素材',
      sourcePath: typeof r.sourcePath === 'string' ? r.sourcePath : '',
      relativePath: typeof r.relativePath === 'string' ? r.relativePath : undefined,
      duration: asFinite(r.duration, 0, `mediaPool[${idx}].duration`),
      width: asFinite(r.width, 0, `mediaPool[${idx}].width`),
      height: asFinite(r.height, 0, `mediaPool[${idx}].height`),
      fps: asFinite(r.fps, 0, `mediaPool[${idx}].fps`),
      size: asFinite(r.size, 0, `mediaPool[${idx}].size`),
      hasAudio: r.hasAudio !== false,
      origin:
        r.origin === 'recording' || r.origin === 'import' || r.origin === 'asset' || r.origin === 'generated'
          ? r.origin
          : 'import',
      createdAt: asFinite(r.createdAt, Date.now(), `mediaPool[${idx}].createdAt`),
      missing: Boolean(r.missing),
    }
  })

  const rawSources = obj.primaryClipSources
  const primaryClipSources: Record<string, string> = {}
  if (rawSources && typeof rawSources === 'object' && !Array.isArray(rawSources)) {
    for (const [k, v] of Object.entries(rawSources as Record<string, unknown>)) {
      if (typeof v === 'string') primaryClipSources[k] = v
    }
  }

  const tracks: TimelineTrackDefinition[] = Array.isArray(obj.tracks)
    ? obj.tracks.map((t, idx) => {
        if (!t || typeof t !== 'object') throw new Error(`tracks[${idx}] 非法`)
        const r = t as Record<string, unknown>
        if (typeof r.id !== 'string' || !r.id) throw new Error(`tracks[${idx}] 缺少 id`)
        const clips: TimelineTrackClip[] = Array.isArray(r.clips)
          ? r.clips.map((c, cIdx) => {
              if (!c || typeof c !== 'object') throw new Error(`tracks[${idx}].clips[${cIdx}] 非法`)
              const cr = c as Record<string, unknown>
              return {
                id: typeof cr.id === 'string' && cr.id ? cr.id : randomUUID(),
                mediaId: typeof cr.mediaId === 'string' ? cr.mediaId : undefined,
                label: typeof cr.label === 'string' ? cr.label : '',
                outputStart: asFinite(cr.outputStart, 0, `tracks[${idx}].clips[${cIdx}].outputStart`),
                outputDuration: asFinite(cr.outputDuration, 1, `tracks[${idx}].clips[${cIdx}].outputDuration`),
                sourceStart: asFinite(cr.sourceStart, 0, `tracks[${idx}].clips[${cIdx}].sourceStart`),
                sourceDuration: asFinite(cr.sourceDuration, 1, `tracks[${idx}].clips[${cIdx}].sourceDuration`),
                playbackRate: asFinite(cr.playbackRate, 1, `tracks[${idx}].clips[${cIdx}].playbackRate`),
                volume: cr.volume !== undefined ? asFinite(cr.volume, 1, 'clip.volume') : undefined,
                muted: typeof cr.muted === 'boolean' ? cr.muted : undefined,
                fadeInSeconds: cr.fadeInSeconds !== undefined ? asFinite(cr.fadeInSeconds, 0, 'clip.fadeIn') : undefined,
                fadeOutSeconds: cr.fadeOutSeconds !== undefined ? asFinite(cr.fadeOutSeconds, 0, 'clip.fadeOut') : undefined,
                payload:
                  cr.payload && typeof cr.payload === 'object' && !Array.isArray(cr.payload)
                    ? { ...(cr.payload as Record<string, unknown>) }
                    : undefined,
              }
            })
          : []
        return {
          id: r.id,
          kind:
            r.kind === 'video' ||
            r.kind === 'pip' ||
            r.kind === 'audio' ||
            r.kind === 'bgm' ||
            r.kind === 'subtitle' ||
            r.kind === 'effect'
              ? r.kind
              : 'effect',
          name: typeof r.name === 'string' ? r.name : '未命名轨道',
          zIndex: asFinite(r.zIndex, idx * 10, `tracks[${idx}].zIndex`),
          locked: Boolean(r.locked),
          disabled: Boolean(r.disabled),
          muted: Boolean(r.muted),
          solo: Boolean(r.solo),
          volume: asFinite(r.volume, 1, `tracks[${idx}].volume`),
          clips,
        }
      })
    : createDefaultTracks()

  const sm = (obj.screenMotion ?? {}) as Record<string, unknown>
  const rawPos = (sm.position && typeof sm.position === 'object' ? sm.position : {}) as Record<string, unknown>
  const screenMotion: ScreenMotionState = {
    position: {
      x: asFinite(rawPos.x, DEFAULT_SCREEN_MOTION.position.x, 'screenMotion.position.x'),
      y: asFinite(rawPos.y, DEFAULT_SCREEN_MOTION.position.y, 'screenMotion.position.y'),
    },
    scale: asFinite(sm.scale, DEFAULT_SCREEN_MOTION.scale, 'screenMotion.scale'),
    rotationX: asFinite(sm.rotationX, DEFAULT_SCREEN_MOTION.rotationX, 'screenMotion.rotationX'),
    rotationY: asFinite(sm.rotationY, DEFAULT_SCREEN_MOTION.rotationY, 'screenMotion.rotationY'),
    rotationZ: asFinite(sm.rotationZ, DEFAULT_SCREEN_MOTION.rotationZ, 'screenMotion.rotationZ'),
    perspective: asFinite(sm.perspective, DEFAULT_SCREEN_MOTION.perspective, 'screenMotion.perspective'),
  }

  const audioMasterVolume = asFinite(obj.audioMasterVolume, 1, 'audioMasterVolume')
  const rawOut = (obj.outputOptions ?? {}) as Partial<Omit<OutputOptions, 'volume'>>
  const outputOptions: Omit<OutputOptions, 'volume'> = {
    ...createDefaultOutputOptions(),
    ...rawOut,
  }

  const subtitles: SerializedSubtitleEntry[] = Array.isArray(obj.subtitles)
    ? obj.subtitles
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map(s => ({
          id: typeof s.id === 'string' && s.id ? s.id : randomUUID(),
          startTime: asFinite(s.startTime, 0, 'subtitle.startTime'),
          endTime: asFinite(s.endTime, 0, 'subtitle.endTime'),
          text: typeof s.text === 'string' ? s.text : '',
          translation: typeof s.translation === 'string' ? s.translation : undefined,
        }))
    : []

  const ap = (obj.audioProcessing ?? {}) as Record<string, unknown>
  const audioProcessing: SerializedAudioProcessingConfig = {
    denoiseEnabled: Boolean(ap.denoiseEnabled),
    denoiseStrength: asFinite(ap.denoiseStrength, DEFAULT_AUDIO_PROCESSING.denoiseStrength, 'audioProcessing.denoiseStrength'),
    voiceEnhanceEnabled: Boolean(ap.voiceEnhanceEnabled),
    voiceEnhanceStrength: asFinite(ap.voiceEnhanceStrength, DEFAULT_AUDIO_PROCESSING.voiceEnhanceStrength, 'audioProcessing.voiceEnhanceStrength'),
    loudnessNormalizeEnabled: Boolean(ap.loudnessNormalizeEnabled),
    targetLufs: asFinite(ap.targetLufs, DEFAULT_AUDIO_PROCESSING.targetLufs, 'audioProcessing.targetLufs'),
    duckingEnabled: Boolean(ap.duckingEnabled),
    duckingAmountDb: asFinite(ap.duckingAmountDb, DEFAULT_AUDIO_PROCESSING.duckingAmountDb, 'audioProcessing.duckingAmountDb'),
    duckingReleaseMs: asFinite(ap.duckingReleaseMs, DEFAULT_AUDIO_PROCESSING.duckingReleaseMs, 'audioProcessing.duckingReleaseMs'),
    fadeInSeconds: asFinite(ap.fadeInSeconds, 0, 'audioProcessing.fadeInSeconds'),
    fadeOutSeconds: asFinite(ap.fadeOutSeconds, 0, 'audioProcessing.fadeOutSeconds'),
    detachedAudioTrackIds: Array.isArray(ap.detachedAudioTrackIds)
      ? ap.detachedAudioTrackIds.filter((x): x is string => typeof x === 'string')
      : [],
  }

  const state: ProjectDocumentState = {
    id: obj.id,
    title: obj.title,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : recorderProject.createdAt,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
    appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : DOGSC_APP_VERSION,
    recorderProject,
    primaryMediaId: typeof obj.primaryMediaId === 'string' ? obj.primaryMediaId : null,
    mediaPool,
    primaryClipSources,
    tracks,
    screenMotion,
    audioMasterVolume,
    outputOptions,
    subtitles,
    audioProcessing,
    extensions:
      obj.extensions && typeof obj.extensions === 'object' && !Array.isArray(obj.extensions)
        ? { ...(obj.extensions as Record<string, unknown>) }
        : {},
  }
  validateProjectDocumentState(state)
  return state
}

// ---------------------------------------------------------------- D1 多视频合轨操作

export function addMediaToPool(
  state: ProjectDocumentState,
  item: ProjectMediaItem
): ProjectDocumentState {
  const existingIdx = state.mediaPool.findIndex(m => m.id === item.id)
  const mediaPool =
    existingIdx >= 0
      ? state.mediaPool.map((m, i) => (i === existingIdx ? { ...item } : m))
      : [...state.mediaPool, { ...item }]
  return {
    ...state,
    mediaPool,
    primaryMediaId: state.primaryMediaId ?? (item.kind === 'video' ? item.id : null),
  }
}

export function appendMediaAsSegment(
  state: ProjectDocumentState,
  item: ProjectMediaItem,
  segmentId = randomUUID()
): ProjectDocumentState {
  if (!Number.isFinite(item.duration) || item.duration <= 0) {
    throw new Error(`素材 ${item.name} 时长无效，无法加入主轨`)
  }
  const withMedia = addMediaToPool(state, item)
  const seq = withMedia.recorderProject.timeline.sourceSequence
  let segments: RecordingSegment[]
  const clipSources: Record<string, string> = { ...withMedia.primaryClipSources }

  if (seq.kind === 'edited') {
    segments = [...seq.segments]
  } else {
    const primary = withMedia.mediaPool.find(m => m.id === withMedia.primaryMediaId)
    if (primary && primary.id !== item.id && primary.duration > 0) {
      const initialSegId = randomUUID()
      segments = [makeRecordingSegment({ id: initialSegId, sourceStart: 0, sourceDuration: primary.duration, playbackRate: 1 })]
      clipSources[initialSegId] = primary.id
    } else {
      segments = []
    }
  }

  const nextSeg = makeRecordingSegment({
    id: segmentId,
    sourceStart: 0,
    sourceDuration: item.duration,
    playbackRate: 1,
  })
  segments.push(nextSeg)
  clipSources[segmentId] = item.id

  return {
    ...withMedia,
    primaryClipSources: clipSources,
    recorderProject: {
      ...withMedia.recorderProject,
      timeline: {
        ...withMedia.recorderProject.timeline,
        sourceSequence: { kind: 'edited', segments },
      },
    },
  }
}

export function reorderPrimaryMediaSegments(
  state: ProjectDocumentState,
  fromIndex: number,
  toIndex: number
): ProjectDocumentState {
  const seq = state.recorderProject.timeline.sourceSequence
  if (seq.kind !== 'edited') return state
  if (
    fromIndex < 0 ||
    fromIndex >= seq.segments.length ||
    toIndex < 0 ||
    toIndex >= seq.segments.length ||
    fromIndex === toIndex
  ) {
    return state
  }
  const next = [...seq.segments]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return {
    ...state,
    recorderProject: {
      ...state.recorderProject,
      timeline: {
        ...state.recorderProject.timeline,
        sourceSequence: { kind: 'edited', segments: next },
      },
    },
  }
}

export function removePrimaryMediaSegmentById(
  state: ProjectDocumentState,
  segmentId: string
): ProjectDocumentState {
  const seq = state.recorderProject.timeline.sourceSequence
  if (seq.kind !== 'edited') throw new Error('未分段的单一素材无法按片段 ID 移除')
  if (seq.segments.length <= 1) throw new Error('至少需要保留一个主视频片段')
  const next = seq.segments.filter(s => s.id !== segmentId)
  if (next.length === seq.segments.length) return state
  const primaryClipSources = { ...state.primaryClipSources }
  delete primaryClipSources[segmentId]
  return {
    ...state,
    primaryClipSources,
    recorderProject: {
      ...state.recorderProject,
      timeline: {
        ...state.recorderProject.timeline,
        sourceSequence: { kind: 'edited', segments: next },
      },
    },
  }
}

export function computeMultiSourceOutputDuration(state: ProjectDocumentState): number {
  const seq = state.recorderProject.timeline.sourceSequence
  if (seq.kind === 'edited') {
    return seq.segments.reduce((acc, s) => acc + s.sourceDuration / (s.playbackRate || 1), 0)
  }
  const primary = state.mediaPool.find(m => m.id === state.primaryMediaId)
  return primary?.duration ?? 0
}

// ---------------------------------------------------------------- D2 多轨时间线操作

export function addTrack(
  state: ProjectDocumentState,
  track: Omit<TimelineTrackDefinition, 'id' | 'clips'> & { id?: string }
): ProjectDocumentState {
  const id = track.id?.trim() || `track-${track.kind}-${randomUUID().slice(0, 8)}`
  if (state.tracks.some(t => t.id === id)) throw new Error(`轨道 ID 已存在：${id}`)
  return {
    ...state,
    tracks: [...state.tracks, { ...track, id, clips: [] }],
  }
}

export function updateTrackFlags(
  state: ProjectDocumentState,
  trackId: string,
  patch: Partial<Pick<TimelineTrackDefinition, 'locked' | 'disabled' | 'muted' | 'solo' | 'volume' | 'name' | 'zIndex'>>
): ProjectDocumentState {
  const found = state.tracks.some(t => t.id === trackId)
  if (!found) throw new Error(`未找到轨道：${trackId}`)
  return {
    ...state,
    tracks: state.tracks.map(t => (t.id === trackId ? { ...t, ...patch } : t)),
  }
}

export function addClipToTrack(
  state: ProjectDocumentState,
  trackId: string,
  clip: TimelineTrackClip
): ProjectDocumentState {
  const target = state.tracks.find(t => t.id === trackId)
  if (!target) throw new Error(`未找到轨道：${trackId}`)
  if (target.locked) throw new Error(`轨道「${target.name}」已锁定，无法添加片段`)
  if (!Number.isFinite(clip.outputStart) || clip.outputStart < 0) throw new Error('片段起始时间非法')
  if (!Number.isFinite(clip.outputDuration) || clip.outputDuration <= 0) throw new Error('片段时长必须大于 0')
  return {
    ...state,
    tracks: state.tracks.map(t =>
      t.id === trackId ? { ...t, clips: [...t.clips, { ...clip }] } : t
    ),
  }
}

// Keep camera clips and the rendered overlays in sync in both editors.
function cameraClipChange(state: ProjectDocumentState, clip?: TimelineTrackClip, start?: number) {
  const raw = state.extensions.pipOverlays
  if (clip?.payload?.role !== 'camera' || !Array.isArray(raw)) return state.extensions
  const pipOverlays = raw.flatMap(p => {
    if (p.mediaId !== clip.mediaId) return [p]
    if (start === undefined) return []
    return [{ ...p, startTime: start, endTime: start + clip.outputDuration }]
  })
  return { ...state.extensions, pipOverlays }
}

export function moveClipInTrack(
  state: ProjectDocumentState,
  trackId: string,
  clipId: string,
  newOutputStart: number
): ProjectDocumentState {
  const target = state.tracks.find(t => t.id === trackId)
  if (!target) throw new Error(`未找到轨道：${trackId}`)
  if (target.locked) throw new Error(`轨道「${target.name}」已锁定，无法移动片段`)
  if (!Number.isFinite(newOutputStart) || newOutputStart < 0) throw new Error('目标时间不能为负数')
  return {
    ...state,
    extensions: cameraClipChange(state, target.clips.find(c => c.id === clipId), newOutputStart),
    tracks: state.tracks.map(t =>
      t.id === trackId
        ? { ...t, clips: t.clips.map(c => (c.id === clipId ? { ...c, outputStart: newOutputStart } : c)) }
        : t
    ),
  }
}

export function removeClipFromTrack(
  state: ProjectDocumentState,
  trackId: string,
  clipId: string
): ProjectDocumentState {
  const target = state.tracks.find(t => t.id === trackId)
  if (!target) throw new Error(`未找到轨道：${trackId}`)
  if (target.locked) throw new Error(`轨道「${target.name}」已锁定，无法删除片段`)
  return {
    ...state,
    extensions: cameraClipChange(state, target.clips.find(c => c.id === clipId)),
    tracks: state.tracks.map(t =>
      t.id === trackId ? { ...t, clips: t.clips.filter(c => c.id !== clipId) } : t
    ),
  }
}
