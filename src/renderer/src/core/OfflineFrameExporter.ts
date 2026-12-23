/**
 * DogSC Windows — 离线逐帧所见即所得导出器（C1 / C2 / C3 / C4 / H3 / H4）
 *
 * 使用与 CanvasPreview 完全相同的 `renderCompositeFrame` 在离屏 Canvas 上按输出帧时间步进渲染，
 * 通过流式 pipe 喂给主进程 FFmpeg 合成 MP4，确保预览与成片逐帧像素级一致。
 */
import type {
  AudioProcessingSpec,
  ExportRangeSpec,
  ExtraAudioTrackSpec,
  OutputOptions,
} from '../../../export-options'
import type { CapturedPointerEvent } from '../../../capture-types'
import { toFileUrl } from '../components/fileUrl'
import { wallpaperLoopPosition } from './ExportLoopingWallpaperVideoReader'
import { makeCursorStyle, type CanvasStyle, type CursorStyle, type OpeningSequence } from './ProjectModel'
import type { ScreenMotionState } from './ScreenTransform'
import {
  renderCompositeFrame,
  resolveCompositeCanvasSize,
  type CompositeLayoutMetrics,
} from './SharedCanvasRenderer'
import { evaluateSmartFrame } from './SmartMotionEngine'
import { DEFAULT_SMART_MOTION_CONFIG, type SmartMotionConfig } from './SmartMotionTypes'
import type { TimelineMap } from './TimelineMap'
import type { ZoomAnimationClip } from './ZoomAnimation'
import type { HtmlMotionOverlayItem, VisualEffectsConfig } from './VisualEffectsTypes'
import {
  composeTransitionSourceFrame,
} from './VisualEffectsRenderer'
import {
  computePipSourceTime,
  resolveSegmentEffectsAt,
  type FreezeFrameItem,
  type MultiSourceResolvedSegment,
  type PipOverlayConfig,
  type SegmentEffectsMap,
  type SpeedCurveConfig,
} from './MultitrackEditingEngine'
import { UnifiedOutputTimeline } from './UnifiedOutputTimeline'
import type { ProjectMediaItem, SerializedSubtitleEntry } from '../../../project-types'
import { resolveSubtitlesForOutput, type SubtitleStyleConfig } from './SubtitleEngine'

export interface OfflineExportParams {
  inputPath: string
  sourceWidth: number
  sourceHeight: number
  timelineMap: TimelineMap
  /** R04/R05：统一共享输出时间线（优先使用，缺失时自动从入参构建） */
  unifiedTimeline?: UnifiedOutputTimeline
  canvasStyle: CanvasStyle
  opening: OpeningSequence
  screenMotion: ScreenMotionState
  cursorStyle?: CursorStyle
  pointerEvents?: CapturedPointerEvent[]
  smartMotion?: SmartMotionConfig
  manualZoomClips?: ZoomAnimationClip[]
  visualEffects?: VisualEffectsConfig
  /** Stage 6（D1）：多视频合轨片段表 */
  multiSourceSegments?: MultiSourceResolvedSegment[]
  /** Stage 6（D3）：定格帧列表 */
  freezes?: FreezeFrameItem[]
  /** Stage 6（D6/D7）：画中画列表与媒体池 */
  pipOverlays?: PipOverlayConfig[]
  mediaPool?: ProjectMediaItem[]
  /** Stage 6（D9）：可编辑变速曲线 */
  speedCurve?: SpeedCurveConfig
  /** Stage 8（F2/F3/F4）：双语字幕与统一渲染样式 */
  subtitles?: SerializedSubtitleEntry[]
  subtitleStyle?: SubtitleStyleConfig | null
  /** R08/D10：摄像头画中画同步校准偏移（毫秒） */
  cameraOffsetMs?: number
  /** R10：按主片段 ID 生效的片段级特效覆盖表 */
  segmentEffects?: SegmentEffectsMap
  options: OutputOptions
  range?: ExportRangeSpec
  outputPath?: string
  extraAudioTracks?: ExtraAudioTrackSpec[]
  audioProcessing?: AudioProcessingSpec
  /** R01：该次导出必须禁止覆盖的全部受保护素材绝对路径 */
  protectedPaths?: string[]
  /** R02：故障注入，模拟合成渲染阶段报错以验证禁止静默降级无遮罩原画 */
  simulateRenderFailure?: boolean
  onProgress?: (pct: number) => void
  signal?: AbortSignal
  renderOverlays?: (ctx: CanvasRenderingContext2D, layout: CompositeLayoutMetrics) => void
}

function loadVideoElement(filePath: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    const onLoaded = () => {
      cleanup()
      resolve(v)
    }
    const onErr = () => {
      cleanup()
      reject(new Error(`无法加载导出视频源：${filePath}`))
    }
    const cleanup = () => {
      v.removeEventListener('loadeddata', onLoaded)
      v.removeEventListener('error', onErr)
    }
    v.addEventListener('loadeddata', onLoaded, { once: true })
    v.addEventListener('error', onErr, { once: true })
    v.src = toFileUrl(filePath)
    v.load()
  })
}

function loadImageElement(filePath: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`无法加载背景图片：${filePath}`))
    img.src = toFileUrl(filePath)
  })
}

export function loadDataUrlImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('无法解码沙箱 HTML 动效图像'))
    img.src = dataUrl
  })
}

/** C10：在给定输出时刻渲染所有生效的受限沙箱 HTML 动效帧并返回图像映射表。 */
export async function renderActiveHtmlMotionFrames(
  overlays: HtmlMotionOverlayItem[] | undefined,
  outputTime: number,
  canvasWidth: number,
  canvasHeight: number
): Promise<Map<string, CanvasImageSource>> {
  const map = new Map<string, CanvasImageSource>()
  if (!overlays || overlays.length === 0 || !window.dogsc?.renderHtmlEffectFrame) return map
  for (const item of overlays) {
    if (!item.enabled) continue
    if (outputTime < item.startTime - 1e-4 || outputTime > item.endTime + 1e-4) continue
    const w = Math.max(64, Math.round(item.width * canvasWidth))
    const h = Math.max(32, Math.round(item.height * canvasHeight))
    const dur = Math.max(0.05, item.endTime - item.startTime)
    const localTime = Math.max(0, Math.min(dur, outputTime - item.startTime))
    const res = await window.dogsc.renderHtmlEffectFrame({
      html: item.htmlTemplate,
      width: w,
      height: h,
      localTime,
      duration: dur,
      params: item.params as unknown as Record<string, unknown>,
    })
    if (res.ok && res.dataUrl) {
      const img = await loadDataUrlImage(res.dataUrl).catch(() => null)
      if (img) map.set(item.id, img)
    }
  }
  return map
}

async function seekVideoExact(video: HTMLVideoElement, targetSeconds: number): Promise<void> {
  const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : targetSeconds
  const clamped = Math.min(Math.max(0, targetSeconds), Math.max(0, dur - 0.004))
  if (Math.abs(video.currentTime - clamped) < 0.002 && video.readyState >= 2) {
    return
  }
  await new Promise<void>(resolve => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      video.removeEventListener('seeked', done)
      resolve()
    }
    const timer = window.setTimeout(done, 800)
    video.addEventListener('seeked', done, { once: true })
    video.currentTime = clamped
  })
}

/** H3：按当前输出时刻渲染高清单帧 PNG DataURL（与预览和成片使用同一份合成代码，自动排除编辑手柄）。 */
export async function renderSingleFramePngDataUrl(params: {
  outputTime: number
  sourceVideo: HTMLVideoElement
  transitionFrame?: CanvasImageSource
  sourceWidth: number
  sourceHeight: number
  canvasStyle: CanvasStyle
  opening: OpeningSequence
  screenMotion: ScreenMotionState
  cursorStyle?: CursorStyle
  smartFrame?: ReturnType<typeof evaluateSmartFrame> | null
  visualEffects?: VisualEffectsConfig | null
  htmlFrameImages?: Map<string, CanvasImageSource>
  pipOverlays?: PipOverlayConfig[]
  pipMediaSources?: Map<string, { source: CanvasImageSource; width: number; height: number }>
  subtitles?: SerializedSubtitleEntry[]
  subtitleStyle?: SubtitleStyleConfig | null
  resolution: OutputOptions['resolution']
  backgroundMedia?: CanvasImageSource | null
  backgroundMediaWidth?: number
  backgroundMediaHeight?: number
  renderOverlays?: (ctx: CanvasRenderingContext2D, layout: CompositeLayoutMetrics) => void
}): Promise<{ dataUrl: string; width: number; height: number }> {
  const { width, height } = resolveCompositeCanvasSize(
    params.canvasStyle,
    params.resolution,
    params.sourceWidth || params.sourceVideo.videoWidth || 1920,
    params.sourceHeight || params.sourceVideo.videoHeight || 1080
  )
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建离屏 2D 画布上下文')

  renderCompositeFrame(ctx, {
    outputTime: params.outputTime,
    canvasWidth: width,
    canvasHeight: height,
    canvasStyle: params.canvasStyle,
    opening: params.opening,
    screenMotion: params.screenMotion,
    cursorStyle: params.cursorStyle,
    smartFrame: params.smartFrame ?? null,
    visualEffects: params.visualEffects ?? null,
    htmlFrameImages: params.htmlFrameImages,
    pipOverlays: params.pipOverlays,
    pipMediaSources: params.pipMediaSources,
    subtitles: params.subtitles,
    subtitleStyle: params.subtitleStyle,
    media: {
      screenSource: params.transitionFrame ?? params.sourceVideo,
      screenWidth: params.sourceWidth || params.sourceVideo.videoWidth || 1920,
      screenHeight: params.sourceHeight || params.sourceVideo.videoHeight || 1080,
      backgroundMedia: params.backgroundMedia,
      backgroundMediaWidth: params.backgroundMediaWidth,
      backgroundMediaHeight: params.backgroundMediaHeight,
    },
    renderOverlays: params.renderOverlays,
  })

  return { dataUrl: canvas.toDataURL('image/png'), width, height }
}

/** C1 / H4：逐帧离屏合成导出主流程。 */
export async function runCompositedExport(
  params: OfflineExportParams
): Promise<{ code: number; output: string; dir?: string; stderr: string }> {
  const {
    inputPath,
    sourceWidth,
    sourceHeight,
    timelineMap,
    unifiedTimeline: providedUnifiedTimeline,
    canvasStyle,
    opening,
    screenMotion,
    cursorStyle,
    pointerEvents,
    smartMotion,
    manualZoomClips,
    visualEffects,
    multiSourceSegments,
    freezes = [],
    pipOverlays = [],
    mediaPool = [],
    speedCurve,
    subtitles,
    subtitleStyle,
    cameraOffsetMs = 0,
    segmentEffects,
    options,
    range,
    outputPath,
    extraAudioTracks,
    audioProcessing,
    protectedPaths = [],
    simulateRenderFailure = false,
    onProgress,
    signal,
    renderOverlays,
  } = params
  const resolvedCursorStyle = cursorStyle ?? makeCursorStyle()
  const resolvedSmartConfig = smartMotion ?? DEFAULT_SMART_MOTION_CONFIG
  const resolvedPointerEvents = pointerEvents ?? []
  const resolvedManualClips = manualZoomClips ?? []

  // R04/R05：始终基于 UnifiedOutputTimeline 求值（严禁绕过保留片段使用 fullSourceDuration！）
  const unified =
    providedUnifiedTimeline ??
    (() => {
      const hasMultiSegs = Boolean(multiSourceSegments && multiSourceSegments.length > 0)
      const rawSegments = hasMultiSegs
        ? multiSourceSegments!.map(s => ({
            id: s.id,
            sourceStart: s.sourceStart,
            sourceDuration: s.sourceDuration,
            playbackRate: s.playbackRate,
          }))
        : timelineMap.segments.map(s => ({
            id: s.id,
            sourceStart: s.sourceStart,
            sourceDuration: s.sourceDuration,
            playbackRate: s.playbackRate,
          }))
      const clipSources: Record<string, string> = {}
      const pool: ProjectMediaItem[] = [...mediaPool]
      const poolById = new Map(pool.map(m => [m.id, m]))
      if (hasMultiSegs && multiSourceSegments) {
        for (const s of multiSourceSegments) {
          const mid = s.mediaId || `media_${s.mediaPath}`
          clipSources[s.id] = mid
          if (!poolById.has(mid) && s.mediaPath) {
            const item: ProjectMediaItem = {
              id: mid,
              kind: 'video',
              name: s.id,
              sourcePath: s.mediaPath,
              duration: 0,
              width: sourceWidth,
              height: sourceHeight,
              fps: 30,
              size: 0,
              hasAudio: s.hasAudio,
              origin: 'import',
              createdAt: 0,
            }
            pool.push(item)
            poolById.set(mid, item)
          }
        }
      }
      if (pool.length === 0) {
        pool.push({
          id: 'primary',
          kind: 'video',
          name: 'primary',
          sourcePath: inputPath,
          duration: timelineMap.fullSourceDuration,
          width: sourceWidth,
          height: sourceHeight,
          fps: 30,
          size: 0,
          hasAudio: true,
          origin: 'recording',
          createdAt: 0,
        })
      }
      return new UnifiedOutputTimeline({
        rawSegments,
        primaryMediaId: pool[0]?.id ?? null,
        primaryClipSources: clipSources,
        mediaPool: pool,
        freezes,
        speedCurve,
        clipTransitions: visualEffects?.clipTransitions ?? [],
      })
    })()

  const totalOut = unified.outputDuration
  const rangeStart = range ? Math.max(0, range.start) : 0
  const rangeEnd = range ? Math.min(totalOut, range.end) : totalOut
  if (rangeEnd <= rangeStart + 0.01) {
    return { code: -1, output: '', stderr: '导出时间区间无效' }
  }

  const fps: 30 | 60 = options.frameRate === 60 ? 60 : 30
  const { width, height } = resolveCompositeCanvasSize(
    canvasStyle,
    options.resolution,
    sourceWidth,
    sourceHeight
  )

  const audioSegmentSpecs = unified.buildAudioSegmentSpecs()

  if (simulateRenderFailure) {
    return {
      code: -1,
      output: outputPath ?? '',
      stderr: '模拟合成渲染失败（已立即停止，禁止降级为无遮罩原画导出）',
    }
  }

  // R01：汇总该次逐帧合成涉及的所有工程素材引用路径传给主进程防覆盖守卫
  const allProtectedPaths = new Set<string>(protectedPaths)
  allProtectedPaths.add(inputPath)
  if (multiSourceSegments) {
    for (const seg of multiSourceSegments) {
      if (seg.mediaPath) allProtectedPaths.add(seg.mediaPath)
    }
  }
  for (const m of mediaPool) {
    if (m.sourcePath) allProtectedPaths.add(m.sourcePath)
  }
  if (extraAudioTracks) {
    for (const tr of extraAudioTracks) {
      if (tr.path) allProtectedPaths.add(tr.path)
    }
  }
  const bgAbs = (canvasStyle.backgroundSource as { absolutePath?: string } | undefined)?.absolutePath
  if (bgAbs) allProtectedPaths.add(bgAbs)

  const begin = await window.dogsc.beginFramePipeExport({
    width,
    height,
    fps,
    input: inputPath,
    segments: audioSegmentSpecs,
    output: outputPath,
    options,
    range: range ? { start: rangeStart, end: rangeEnd } : undefined,
    extraAudioTracks,
    audioProcessing,
    protectedPaths: [...allProtectedPaths],
  })
  if (!begin.ok || !begin.sessionId) {
    return { code: begin.canceled ? -2 : -1, output: '', stderr: begin.error ?? '无法启动合成导出' }
  }

  const sessionId = begin.sessionId
  const video = await loadVideoElement(inputPath)
  // D1 + C12：多源视频主解码器池与转场辅解码器池（确保同源或跨源切点转场都能同时寻帧两侧）
  const extraVideoByPath = new Map<string, HTMLVideoElement>()
  const prevVideoByPath = new Map<string, HTMLVideoElement>()
  extraVideoByPath.set(inputPath, video)
  for (const seg of unified.segments) {
    if (seg.mediaPath && !extraVideoByPath.has(seg.mediaPath)) {
      const v = await loadVideoElement(seg.mediaPath)
      extraVideoByPath.set(seg.mediaPath, v)
    }
  }
  const hasTransitions = Boolean(
    visualEffects?.clipTransitions?.some(tr => tr.type !== 'none' && tr.duration > 0.01)
  )
  if (hasTransitions) {
    for (const p of extraVideoByPath.keys()) {
      const pv = await loadVideoElement(p).catch(() => null)
      if (pv) prevVideoByPath.set(p, pv)
    }
  }
  // D6/D7 + R10：收集全局与所有片段级覆盖中启用的画中画视频/图片源并预加载
  const pipVideoByMediaId = new Map<string, HTMLVideoElement>()
  const pipImageByMediaId = new Map<string, HTMLImageElement>()
  const mediaById = new Map(mediaPool.map(m => [m.id, m]))
  const allPipsToPreload: PipOverlayConfig[] = [...pipOverlays]
  if (segmentEffects) {
    for (const ov of Object.values(segmentEffects)) {
      if (Array.isArray(ov?.pipOverlays)) allPipsToPreload.push(...ov.pipOverlays)
    }
  }
  for (const pip of allPipsToPreload) {
    if (!pip.enabled) continue
    const m = mediaById.get(pip.mediaId)
    if (!m || m.missing || !m.sourcePath) continue
    if (m.kind === 'image') {
      if (!pipImageByMediaId.has(m.id)) {
        const img = await loadImageElement(m.sourcePath).catch(() => null)
        if (img) pipImageByMediaId.set(m.id, img)
      }
    } else if (m.kind === 'video') {
      if (!pipVideoByMediaId.has(m.id)) {
        const pv = await loadVideoElement(m.sourcePath).catch(() => null)
        if (pv) pipVideoByMediaId.set(m.id, pv)
      }
    }
  }
  const effectiveSubtitles = resolveSubtitlesForOutput(subtitles ?? [], unified)
  let bgImage: HTMLImageElement | null = null
  let bgVideo: HTMLVideoElement | null = null
  let bgLastValidCanvas: HTMLCanvasElement | null = null

  try {
    const bgSrc = canvasStyle.backgroundSource
    if (bgSrc.kind === 'systemImage' && bgSrc.absolutePath) {
      bgImage = await loadImageElement(bgSrc.absolutePath).catch(() => null)
    } else if (bgSrc.kind === 'systemVideo' && bgSrc.absolutePath) {
      bgVideo = await loadVideoElement(bgSrc.absolutePath).catch(() => null)
      if (bgVideo) {
        bgLastValidCanvas = document.createElement('canvas')
        bgLastValidCanvas.width = bgVideo.videoWidth || 1280
        bgLastValidCanvas.height = bgVideo.videoHeight || 720
      }
    }

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('无法初始化导出画布')

    const rangeDur = rangeEnd - rangeStart
    const totalFrames = Math.max(1, Math.round(rangeDur * fps))
    const realW = sourceWidth || video.videoWidth || 1920
    const realH = sourceHeight || video.videoHeight || 1080

    onProgress?.(1)
    for (let i = 0; i < totalFrames; i += 1) {
      if (signal?.aborted) {
        await window.dogsc.cancelFramePipeExport(sessionId)
        return { code: -2, output: '', stderr: '已取消' }
      }
      // R04 + R05 + C12：统一经 UnifiedOutputTimeline 解析源视频、源时刻、定格与跨切点转场
      const outTime = Math.min(rangeEnd - 0.0001, rangeStart + i / fps)
      const resolved = unified.resolveVideoAt(outTime)
      const currentVideo = extraVideoByPath.get(resolved.mediaPath) ?? video
      const curSrcW = currentVideo.videoWidth || realW
      const curSrcH = currentVideo.videoHeight || realH

      let activeScreenSource: CanvasImageSource = currentVideo
      const activeTrans = resolved.transition
      if (activeTrans) {
        const prevV = prevVideoByPath.get(activeTrans.prevMediaPath) ?? extraVideoByPath.get(activeTrans.prevMediaPath) ?? video
        const nextV = extraVideoByPath.get(activeTrans.nextMediaPath) ?? video
        await seekVideoExact(prevV, activeTrans.prevSourceTime)
        await seekVideoExact(nextV, activeTrans.nextSourceTime)
        activeScreenSource = composeTransitionSourceFrame(
          prevV,
          nextV,
          curSrcW,
          curSrcH,
          activeTrans.type,
          activeTrans.progress
        )
      } else {
        await seekVideoExact(currentVideo, resolved.sourceTime)
      }

      // R10：按当前片段解析最终生效的画布/运镜/视觉特效/画中画配置
      const activeFx = resolveSegmentEffectsAt(
        {
          canvasStyle,
          screenMotion,
          smartMotion: resolvedSmartConfig,
          visualEffects: visualEffects ?? null,
          pipOverlays,
        },
        segmentEffects,
        resolved.segment?.id
      )
      const frameCanvasStyle = activeFx.canvasStyle as CanvasStyle
      const frameScreenMotion = activeFx.screenMotion as ScreenMotionState
      const frameSmartConfig = (activeFx.smartMotion as SmartMotionConfig | null) ?? resolvedSmartConfig
      const frameVisualEffects = (activeFx.visualEffects as VisualEffectsConfig | null) ?? null
      const framePipOverlays = activeFx.pipOverlays

      // D6/D7/R08：同步寻帧所有当前时刻生效的画中画视频源（应用 cameraOffsetMs 音画同步校准）
      const pipMediaSources = new Map<string, { source: CanvasImageSource; width: number; height: number }>()
      for (const pip of framePipOverlays) {
        if (!pip.enabled) continue
        if (outTime < pip.startTime - 1e-4 || outTime > pip.endTime + 1e-4) continue
        const pv = pipVideoByMediaId.get(pip.mediaId)
        if (pv) {
          const localT = computePipSourceTime(outTime, pip, cameraOffsetMs)
          await seekVideoExact(pv, localT)
          pipMediaSources.set(pip.mediaId, {
            source: pv,
            width: pv.videoWidth || 640,
            height: pv.videoHeight || 360,
          })
        } else {
          const img = pipImageByMediaId.get(pip.mediaId)
          if (img) {
            pipMediaSources.set(pip.mediaId, {
              source: img,
              width: img.naturalWidth || 640,
              height: img.naturalHeight || 360,
            })
          }
        }
      }

      // C10：在当前绝对输出时刻渲染生效的受限沙箱 HTML 动效帧
      const htmlFrameImages = await renderActiveHtmlMotionFrames(
        frameVisualEffects?.htmlMotions,
        outTime,
        width,
        height
      )

      // 循环背景视频确定性寻帧（C2 防跨界黑帧：若本帧解码异常回退上一有效缓存帧）
      let bgSource: CanvasImageSource | null = bgImage
      let bgW = bgImage?.naturalWidth ?? 0
      let bgH = bgImage?.naturalHeight ?? 0
      if (bgVideo && bgVideo.duration > 0.05) {
        const loopPos = wallpaperLoopPosition(outTime, bgVideo.duration)
        await seekVideoExact(bgVideo, loopPos.localTime)
        if (bgVideo.readyState >= 2 && bgLastValidCanvas) {
          const bctx = bgLastValidCanvas.getContext('2d')
          if (bctx) bctx.drawImage(bgVideo, 0, 0, bgLastValidCanvas.width, bgLastValidCanvas.height)
          bgSource = bgLastValidCanvas
          bgW = bgLastValidCanvas.width
          bgH = bgLastValidCanvas.height
        } else if (bgLastValidCanvas) {
          bgSource = bgLastValidCanvas
          bgW = bgLastValidCanvas.width
          bgH = bgLastValidCanvas.height
        }
      }

      const smartFrame = evaluateSmartFrame({
        outputTime: outTime,
        timelineMap,
        sourceEvents: resolvedPointerEvents,
        config: frameSmartConfig,
        manualZoomClips: resolvedManualClips,
        cursorStyle: resolvedCursorStyle,
      })

      renderCompositeFrame(ctx, {
        outputTime: outTime,
        canvasWidth: width,
        canvasHeight: height,
        canvasStyle: frameCanvasStyle,
        opening,
        screenMotion: frameScreenMotion,
        cursorStyle: resolvedCursorStyle,
        smartFrame,
        visualEffects: frameVisualEffects,
        htmlFrameImages,
        pipOverlays: framePipOverlays,
        pipMediaSources,
        subtitles: effectiveSubtitles,
        subtitleStyle,
        media: {
          screenSource: activeScreenSource,
          screenWidth: curSrcW,
          screenHeight: curSrcH,
          backgroundMedia: bgSource,
          backgroundMediaWidth: bgW,
          backgroundMediaHeight: bgH,
        },
        renderOverlays,
      })

      const frameData = ctx.getImageData(0, 0, width, height).data
      const frameBytes = new Uint8Array(frameData.buffer, frameData.byteOffset, frameData.byteLength)
      const ok = await window.dogsc.writeFramePipeExport(sessionId, frameBytes)
      if (!ok) {
        await window.dogsc.cancelFramePipeExport(sessionId)
        return { code: -1, output: '', stderr: '帧管道写入中断' }
      }
      if (i % 3 === 0 || i === totalFrames - 1) {
        onProgress?.(Math.min(98, Math.round(((i + 1) / totalFrames) * 98)))
      }
    }

    const finished = await window.dogsc.finishFramePipeExport(sessionId)
    if (finished.code === 0) onProgress?.(100)
    return finished
  } catch (err) {
    await window.dogsc.cancelFramePipeExport(sessionId).catch(() => undefined)
    return {
      code: -1,
      output: '',
      stderr: err instanceof Error ? err.message : String(err),
    }
  } finally {
    for (const v of extraVideoByPath.values()) v.src = ''
    for (const v of prevVideoByPath.values()) v.src = ''
    for (const pv of pipVideoByMediaId.values()) pv.src = ''
    if (bgVideo) bgVideo.src = ''
  }
}
