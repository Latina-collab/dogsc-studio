/**
 * DogSC 工程状态机（单一原子 useReducer，覆盖 G1/G2/D1/D2 与全字段撤销重做）。
 *
 * - 彻底消除原先 undo/redo 的嵌套 setState 反模式。
 * - 将时间线、画布样式、光标样式、开场动画、3D 运镜、主音量、导出参数、
 *   多素材池（D1）与多轨定义（D2）统一收编进 `ProjectDocumentState`，
 *   任意变更均支持原子撤销/重做与无损工程保存/重开。
 */
import { useCallback, useMemo, useReducer, useRef } from 'react'
import type { OutputOptions } from '../../../export-options'
import type {
  DogSCProjectEnvelope,
  MissingMediaNotice,
  ProjectMediaItem,
  TimelineTrackDefinition,
} from '../../../project-types'
import type { EditorProject, MediaAsset } from '../core/MediaAsset'
import {
  createProjectDocumentState,
  encodeProjectEnvelope,
  projectMediaItemToMediaAsset,
  type ProjectDocumentState,
} from '../core/ProjectExtendedModel'
import type { CanvasStyle, CursorStyle, OpeningSequence } from '../core/ProjectModel'
import { type ProjectTimeline } from '../core/ProjectTimeline'
import type { ScreenMotionState } from '../core/ScreenTransform'
import { TimelineMap } from '../core/TimelineMap'
import {
  buildUnifiedTimelineFromDocument,
  type UnifiedOutputTimeline,
} from '../core/UnifiedOutputTimeline'

import { retimeEdits } from '../core/RetimeEdits'

const HISTORY_LIMIT = 100

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

interface StoreState {
  doc: ProjectDocumentState
  past: ProjectDocumentState[]
  future: ProjectDocumentState[]
  loading: boolean
  packageDir: string | null
  dirty: boolean
  saveStatus: SaveStatus
  lastSavedAt: string | null
  saveError: string | null
  missingMedia: MissingMediaNotice[]
  warnings: string[]
  thumbnailsByMediaId: Record<string, string[]>
}

type StoreAction =
  | { type: 'OPEN_ASSET'; asset: MediaAsset }
  | { type: 'CLOSE_PROJECT' }
  | {
      type: 'LOAD_DOCUMENT'
      doc: ProjectDocumentState
      packageDir: string | null
      thumbnailsByMediaId?: Record<string, string[]>
      missingMedia?: MissingMediaNotice[]
      warnings?: string[]
    }
  | {
      type: 'COMMIT_DOC'
      recipe: (doc: ProjectDocumentState) => ProjectDocumentState
      recordHistory: boolean
    }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'SET_LOADING'; value: boolean }
  | {
      type: 'SET_SAVE_STATE'
      status: SaveStatus
      packageDir?: string | null
      lastSavedAt?: string | null
      error?: string | null
      clearDirty?: boolean
    }
  | { type: 'SET_MISSING_MEDIA'; items: MissingMediaNotice[] }
  | { type: 'SET_WARNINGS'; warnings: string[] }
  | { type: 'SET_THUMBNAILS'; mediaId: string; thumbnails: string[] }

function makeInitialState(): StoreState {
  return {
    doc: createProjectDocumentState(),
    past: [],
    future: [],
    loading: false,
    packageDir: null,
    dirty: false,
    saveStatus: 'idle',
    lastSavedAt: null,
    saveError: null,
    missingMedia: [],
    warnings: [],
    thumbnailsByMediaId: {},
  }
}

function reducer(state: StoreState, action: StoreAction): StoreState {
  switch (action.type) {
    case 'OPEN_ASSET': {
      const doc = createProjectDocumentState({ asset: action.asset })
      return {
        doc,
        past: [],
        future: [],
        loading: false,
        packageDir: null,
        dirty: true,
        saveStatus: 'idle',
        lastSavedAt: null,
        saveError: null,
        missingMedia: [],
        warnings: [],
        thumbnailsByMediaId: { [action.asset.id]: action.asset.thumbnails ?? [] },
      }
    }
    case 'CLOSE_PROJECT':
      return makeInitialState()
    case 'LOAD_DOCUMENT':
      return {
        doc: action.doc,
        past: [],
        future: [],
        loading: false,
        packageDir: action.packageDir,
        dirty: false,
        saveStatus: action.packageDir ? 'saved' : 'idle',
        lastSavedAt: action.doc.updatedAt ?? null,
        saveError: null,
        missingMedia: action.missingMedia ?? [],
        warnings: action.warnings ?? [],
        thumbnailsByMediaId: action.thumbnailsByMediaId ?? {},
      }
    case 'COMMIT_DOC': {
      const next = retimeEdits(state.doc, action.recipe(state.doc))
      if (next === state.doc) return state
      const stamped: ProjectDocumentState = {
        ...next,
        updatedAt: new Date().toISOString(),
      }
      return {
        ...state,
        doc: stamped,
        past: action.recordHistory ? [...state.past, state.doc].slice(-HISTORY_LIMIT) : state.past,
        future: action.recordHistory ? [] : state.future,
        dirty: true,
        saveStatus: state.saveStatus === 'saved' ? 'idle' : state.saveStatus,
      }
    }
    case 'UNDO': {
      if (state.past.length === 0) return state
      const previous = state.past[state.past.length - 1]
      return {
        ...state,
        doc: previous,
        past: state.past.slice(0, -1),
        future: [...state.future, state.doc].slice(-HISTORY_LIMIT),
        dirty: true,
      }
    }
    case 'REDO': {
      if (state.future.length === 0) return state
      const next = state.future[state.future.length - 1]
      return {
        ...state,
        doc: next,
        past: [...state.past, state.doc].slice(-HISTORY_LIMIT),
        future: state.future.slice(0, -1),
        dirty: true,
      }
    }
    case 'SET_LOADING':
      return { ...state, loading: action.value }
    case 'SET_SAVE_STATE':
      return {
        ...state,
        saveStatus: action.status,
        packageDir: action.packageDir !== undefined ? action.packageDir : state.packageDir,
        lastSavedAt: action.lastSavedAt !== undefined ? action.lastSavedAt : state.lastSavedAt,
        saveError: action.error !== undefined ? action.error : state.saveError,
        dirty: action.clearDirty ? false : state.dirty,
      }
    case 'SET_MISSING_MEDIA':
      return { ...state, missingMedia: action.items }
    case 'SET_WARNINGS':
      return { ...state, warnings: action.warnings }
    case 'SET_THUMBNAILS':
      return {
        ...state,
        thumbnailsByMediaId: { ...state.thumbnailsByMediaId, [action.mediaId]: action.thumbnails },
      }
    default:
      return state
  }
}

export interface EditorStore {
  /** 兼容旧版 UI 的轻量视图投影 */
  project: EditorProject
  /** 权威完整工程文档 */
  doc: ProjectDocumentState
  loading: boolean
  packageDir: string | null
  dirty: boolean
  saveStatus: SaveStatus
  lastSavedAt: string | null
  saveError: string | null
  missingMedia: MissingMediaNotice[]
  warnings: string[]
  mediaPool: ProjectMediaItem[]
  tracks: TimelineTrackDefinition[]
  /** 剪辑决策（源序列 + 效果轨道）。 */
  timeline: ProjectTimeline
  /** 由 timeline + 资产时长推导的单源时间线映射（多源时为 null，绝不静默退回整片）。 */
  map: TimelineMap | null
  /** R04/R05：共享输出时间线唯一事实来源（多源/定格/曲线/转场全统一）。 */
  unifiedTimeline: UnifiedOutputTimeline | null
  /** R04：时间线映射异常时的显式报错文本。 */
  timelineError: string | null
  outputDuration: number
  sourceDuration: number
  canUndo: boolean
  canRedo: boolean
  canvasStyle: CanvasStyle
  cursorStyle: CursorStyle
  opening: OpeningSequence
  motion: ScreenMotionState
  volume: number
  output: Omit<OutputOptions, 'volume'>
  openAsset: (asset: MediaAsset) => void
  closeProject: () => void
  setLoading: (v: boolean) => void
  applyEdit: (edit: (timeline: ProjectTimeline, fullSourceDuration: number) => ProjectTimeline) => void
  updateDocument: (
    recipe: (doc: ProjectDocumentState) => ProjectDocumentState,
    opts?: { recordHistory?: boolean }
  ) => void
  loadDocument: (
    doc: ProjectDocumentState,
    meta: {
      packageDir: string | null
      thumbnailsByMediaId?: Record<string, string[]>
      missingMedia?: MissingMediaNotice[]
      warnings?: string[]
    }
  ) => void
  setCanvasStyle: (next: CanvasStyle | ((prev: CanvasStyle) => CanvasStyle)) => void
  setCursorStyle: (next: CursorStyle | ((prev: CursorStyle) => CursorStyle)) => void
  setOpening: (next: OpeningSequence | ((prev: OpeningSequence) => OpeningSequence)) => void
  setMotion: (next: ScreenMotionState | ((prev: ScreenMotionState) => ScreenMotionState)) => void
  setVolume: (v: number) => void
  setOutput: (
    next:
      | Omit<OutputOptions, 'volume'>
      | ((prev: Omit<OutputOptions, 'volume'>) => Omit<OutputOptions, 'volume'>)
  ) => void
  setTitle: (title: string) => void
  setSaveState: (opts: {
    status: SaveStatus
    packageDir?: string | null
    lastSavedAt?: string | null
    error?: string | null
    clearDirty?: boolean
  }) => void
  setThumbnails: (mediaId: string, thumbnails: string[]) => void
  toEnvelope: () => DogSCProjectEnvelope
  undo: () => void
  redo: () => void
}

export function useEditorStore(): EditorStore {
  const [state, dispatch] = useReducer(reducer, undefined, makeInitialState)
  const docRef = useRef(state.doc)
  docRef.current = state.doc

  const primaryMediaItem = useMemo(() => {
    if (!state.doc.primaryMediaId) return null
    return state.doc.mediaPool.find(m => m.id === state.doc.primaryMediaId) ?? null
  }, [state.doc.mediaPool, state.doc.primaryMediaId])

  const primaryAsset = useMemo<MediaAsset | null>(() => {
    if (!primaryMediaItem) return null
    const thumbs = state.thumbnailsByMediaId[primaryMediaItem.id] ?? []
    return projectMediaItemToMediaAsset(primaryMediaItem, thumbs)
  }, [primaryMediaItem, state.thumbnailsByMediaId])

  const project = useMemo<EditorProject>(
    () => ({
      title: state.doc.title,
      origin: !primaryAsset ? 'empty' : primaryAsset.origin === 'recording' ? 'record' : 'import',
      asset: primaryAsset,
    }),
    [state.doc.title, primaryAsset]
  )

  const timeline = state.doc.recorderProject.timeline
  const sourceDuration = primaryAsset?.duration ?? 0

  // R04/R05：构建共享输出时间线（映射异常显式暴露 timelineError，绝不静默退回单源整片）
  const { unifiedTimeline, timelineError } = useMemo<{
    unifiedTimeline: UnifiedOutputTimeline | null
    timelineError: string | null
  }>(() => {
    if (!primaryAsset && state.doc.mediaPool.length === 0) {
      return { unifiedTimeline: null, timelineError: null }
    }
    try {
      const u = buildUnifiedTimelineFromDocument(state.doc, sourceDuration)
      return { unifiedTimeline: u, timelineError: null }
    } catch (err) {
      return {
        unifiedTimeline: null,
        timelineError: err instanceof Error ? err.message : String(err),
      }
    }
  }, [state.doc, primaryAsset, sourceDuration])

  const map = useMemo(() => {
    if (!primaryAsset || sourceDuration <= 0) return null
    if (unifiedTimeline?.hasMultiSource) return null
    try {
      return new TimelineMap(timeline.sourceSequence, sourceDuration)
    } catch {
      return null
    }
  }, [primaryAsset, sourceDuration, timeline.sourceSequence, unifiedTimeline?.hasMultiSource])

  const openAsset = useCallback((asset: MediaAsset) => {
    dispatch({ type: 'OPEN_ASSET', asset })
  }, [])

  const closeProject = useCallback(() => {
    dispatch({ type: 'CLOSE_PROJECT' })
  }, [])

  const setLoading = useCallback((value: boolean) => {
    dispatch({ type: 'SET_LOADING', value })
  }, [])

  const updateDocument = useCallback(
    (
      recipe: (doc: ProjectDocumentState) => ProjectDocumentState,
      opts?: { recordHistory?: boolean }
    ) => {
      dispatch({ type: 'COMMIT_DOC', recipe, recordHistory: opts?.recordHistory !== false })
    },
    []
  )

  const applyEdit = useCallback(
    (edit: (t: ProjectTimeline, fullSourceDuration: number) => ProjectTimeline) => {
      if (sourceDuration <= 0) return
      const current = docRef.current
      const currentTimeline = current.recorderProject.timeline
      // 同步执行纯函数校验，出错立即向外抛出，绝不污染 reducer 状态
      const nextTimeline = edit(currentTimeline, sourceDuration)
      if (nextTimeline === currentTimeline) return
      dispatch({
        type: 'COMMIT_DOC',
        recipe: d => ({
          ...d,
          recorderProject: {
            ...d.recorderProject,
            timeline: nextTimeline,
          },
        }),
        recordHistory: true,
      })
    },
    [sourceDuration]
  )

  const loadDocument = useCallback(
    (
      doc: ProjectDocumentState,
      meta: {
        packageDir: string | null
        thumbnailsByMediaId?: Record<string, string[]>
        missingMedia?: MissingMediaNotice[]
        warnings?: string[]
      }
    ) => {
      dispatch({
        type: 'LOAD_DOCUMENT',
        doc,
        packageDir: meta.packageDir,
        thumbnailsByMediaId: meta.thumbnailsByMediaId,
        missingMedia: meta.missingMedia,
        warnings: meta.warnings,
      })
    },
    []
  )

  const setCanvasStyle = useCallback(
    (next: CanvasStyle | ((prev: CanvasStyle) => CanvasStyle)) => {
      updateDocument(d => {
        const prev = d.recorderProject.canvas
        const resolved = typeof next === 'function' ? next(prev) : next
        if (resolved === prev) return d
        return { ...d, recorderProject: { ...d.recorderProject, canvas: resolved } }
      })
    },
    [updateDocument]
  )

  const setCursorStyle = useCallback(
    (next: CursorStyle | ((prev: CursorStyle) => CursorStyle)) => {
      updateDocument(d => {
        const prev = d.recorderProject.cursorStyle
        const resolved = typeof next === 'function' ? next(prev) : next
        if (resolved === prev) return d
        return { ...d, recorderProject: { ...d.recorderProject, cursorStyle: resolved } }
      })
    },
    [updateDocument]
  )

  const setOpening = useCallback(
    (next: OpeningSequence | ((prev: OpeningSequence) => OpeningSequence)) => {
      updateDocument(d => {
        const prev = d.recorderProject.openingSequence
        const resolved = typeof next === 'function' ? next(prev) : next
        if (resolved === prev) return d
        return { ...d, recorderProject: { ...d.recorderProject, openingSequence: resolved } }
      })
    },
    [updateDocument]
  )

  const setMotion = useCallback(
    (next: ScreenMotionState | ((prev: ScreenMotionState) => ScreenMotionState)) => {
      updateDocument(d => {
        const prev = d.screenMotion
        const resolved = typeof next === 'function' ? next(prev) : next
        if (resolved === prev) return d
        return { ...d, screenMotion: resolved }
      })
    },
    [updateDocument]
  )

  const setVolume = useCallback(
    (v: number) => {
      const clamped = Number.isFinite(v) ? Math.min(Math.max(v, 0), 2) : 1
      updateDocument(d => (d.audioMasterVolume === clamped ? d : { ...d, audioMasterVolume: clamped }))
    },
    [updateDocument]
  )

  const setOutput = useCallback(
    (
      next:
        | Omit<OutputOptions, 'volume'>
        | ((prev: Omit<OutputOptions, 'volume'>) => Omit<OutputOptions, 'volume'>)
    ) => {
      updateDocument(d => {
        const resolved = typeof next === 'function' ? next(d.outputOptions) : next
        if (resolved === d.outputOptions) return d
        return { ...d, outputOptions: resolved }
      })
    },
    [updateDocument]
  )

  const setTitle = useCallback(
    (title: string) => {
      const trimmed = title.trim() || '未命名工程'
      updateDocument(d =>
        d.title === trimmed
          ? d
          : { ...d, title: trimmed, recorderProject: { ...d.recorderProject, title: trimmed } }
      )
    },
    [updateDocument]
  )

  const setSaveState = useCallback(
    (opts: {
      status: SaveStatus
      packageDir?: string | null
      lastSavedAt?: string | null
      error?: string | null
      clearDirty?: boolean
    }) => {
      dispatch({ type: 'SET_SAVE_STATE', ...opts })
    },
    []
  )

  const setThumbnails = useCallback((mediaId: string, thumbnails: string[]) => {
    dispatch({ type: 'SET_THUMBNAILS', mediaId, thumbnails })
  }, [])

  const toEnvelope = useCallback(() => encodeProjectEnvelope(docRef.current), [])
  const undo = useCallback(() => dispatch({ type: 'UNDO' }), [])
  const redo = useCallback(() => dispatch({ type: 'REDO' }), [])

  return useMemo(
    () => ({
      project,
      doc: state.doc,
      loading: state.loading,
      packageDir: state.packageDir,
      dirty: state.dirty,
      saveStatus: state.saveStatus,
      lastSavedAt: state.lastSavedAt,
      saveError: state.saveError,
      missingMedia: state.missingMedia,
      warnings: state.warnings,
      mediaPool: state.doc.mediaPool,
      tracks: state.doc.tracks,
      timeline,
      map,
      unifiedTimeline,
      timelineError,
      outputDuration: unifiedTimeline?.outputDuration ?? map?.outputDuration ?? sourceDuration,
      sourceDuration,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      canvasStyle: state.doc.recorderProject.canvas,
      cursorStyle: state.doc.recorderProject.cursorStyle,
      opening: state.doc.recorderProject.openingSequence,
      motion: state.doc.screenMotion,
      volume: state.doc.audioMasterVolume,
      output: state.doc.outputOptions,
      openAsset,
      closeProject,
      setLoading,
      applyEdit,
      updateDocument,
      loadDocument,
      setCanvasStyle,
      setCursorStyle,
      setOpening,
      setMotion,
      setVolume,
      setOutput,
      setTitle,
      setSaveState,
      setThumbnails,
      toEnvelope,
      undo,
      redo,
    }),
    [
      project,
      state,
      timeline,
      map,
      sourceDuration,
      openAsset,
      closeProject,
      setLoading,
      applyEdit,
      updateDocument,
      loadDocument,
      setCanvasStyle,
      setCursorStyle,
      setOpening,
      setMotion,
      setVolume,
      setOutput,
      setTitle,
      setSaveState,
      setThumbnails,
      toEnvelope,
      undo,
      redo,
    ]
  )
}
