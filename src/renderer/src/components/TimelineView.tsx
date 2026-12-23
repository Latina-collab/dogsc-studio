import { rulerTick } from '../core/StudioDisplay'
/**
 * 时间线视图：底部多轨区域，对应原版 EditorTimelineView。
 *
 * Swift source: Sources/DogSCApp/EditorTimelineView.swift @ laogou717/dogsc 567fd6e
 * 原版功能：分割、裁短、重排、变速、吸附、缩略图/波形、标记点。
 *
 * 渲染方式：Canvas 2D（AntD 与 React 生态都没有现成组件，手写）。
 *
 * 时间语义完全来自 TimelineMap：
 *   · 每个 resolved segment 直接对应一个色块，色块宽度 = 输出时长
 *   · 缩略图按**源时间**取样，所以裁切后胶片条会跟着变化
 *   · 拖动片段两端 → trim；点选片段 → 高亮；双击分割点 → 还原
 *
 * Windows 版新增：hover 时显示左右裁切光标，接点处显示 8px 吸附带。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MediaAsset } from '../core/MediaAsset'
import { formatTimecode } from '../core/MediaAsset'
import type { TimelineMap } from '../core/TimelineMap'
import { resolvedOutputEnd, resolvedSourceEnd } from '../core/TimelineMap'
import type { UnifiedOutputTimeline } from '../core/UnifiedOutputTimeline'
import { computeMagneticSnap, type SnapCandidate } from '../core/MultitrackEditingEngine'

export type TimelineTrackViewMode = 'both' | 'thumbnails' | 'waveform'

export interface TimelineProps {
  light?: boolean
  asset: MediaAsset | null
  timelineMap: TimelineMap | null
  /** R04/R05：共享输出时间线（优先于单源 timelineMap 用于绘制多源片段、定格与曲线时长） */
  unifiedTimeline?: UnifiedOutputTimeline | null
  currentTime: number
  /** 输出时间线总时长。 */
  duration: number
  /** 当前选中片段 id（主片段）。 */
  selectedSegmentID: string | null
  onSelectSegment: (id: string | null) => void
  onSeek: (t: number) => void
  /** 裁切进行中（预览用，尚未提交）。 */
  onTrimPreview: (segmentID: string, edge: 'left' | 'right', outputTime: number) => void
  /** 提交裁切。 */
  onTrimCommit: (segmentID: string, edge: 'left' | 'right') => void
  /** 拖动接点还原被删素材。 */
  onRestoreJunction?: (previousID: string, nextID: string) => void
  /** D4：真实 FFmpeg 提取的音频峰值数组（0..1）及对应源时长 */
  waveformPeaks?: number[]
  waveformDuration?: number
  /** R04/D4：按 mediaId 分开的真实音频波形峰值，用于多素材合轨各段独立展示波形 */
  waveformPeaksByMediaId?: Record<string, { peaks: number[]; duration: number }>
  /** D4：轨道展示模式（同时展示 / 仅胶片缩略图 / 仅放大波形） */
  viewMode?: TimelineTrackViewMode
  /** D5：磁性吸附开关（拖拽时按住 Alt 键也可临时关闭吸附精调） */
  magneticSnapEnabled?: boolean
}

const GUTTER = 40 // 左侧轨道标签区宽度
const RULER_H = 26
const VIDEO_TRACK_H = 64
const AUDIO_TRACK_H = 36
const HANDLE_HIT = 7 // 片段边缘命中宽度（px）
const SNAP_PX = 8 // 吸附像素阈值

interface HitResult {
  kind: 'trim' | 'select' | 'ruler'
  segmentID?: string
  edge?: 'left' | 'right'
  time: number
}

export default function TimelineView({
  asset,
  timelineMap,
  unifiedTimeline = null,
  currentTime,
  duration,
  selectedSegmentID,
  onSelectSegment,
  onSeek,
  onTrimPreview,
  onTrimCommit,
  onRestoreJunction,
  waveformPeaks = [],
  waveformDuration = 0,
  waveformPeaksByMediaId = {},
  light = false,
  viewMode = 'both',
  magneticSnapEnabled = true,
}: TimelineProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const [hoverEdge, setHoverEdge] = useState<'left' | 'right' | null>(null)
  const [snapGuideTime, setSnapGuideTime] = useState<number | null>(null)
  const scrollRef = useRef(0)
  const [viewportWidth, setViewportWidth] = useState(0)

  const totalDuration = duration > 0 ? duration : asset?.duration ?? 0

  /**
   * 缩放：时间线内容宽度 = 视口宽度 × zoom。
   * zoom = 1 表示整条时间线刚好铺满；放大后可横向滚动。
   * 这对裁切精度很关键 —— 10 分钟录屏在 900px 宽度下 1px ≈ 0.67s，
   * 没有缩放就无法精确裁切。
   */
  const [zoom, setZoom] = useState(1)

  const trackW = Math.max(viewportWidth - GUTTER - 12, 0)
  const contentW = trackW * zoom
  const pxPerSec = totalDuration > 0 ? contentW / totalDuration : 0

  const dragRef = useRef<{
    kind: 'trim' | 'seek'
    segmentID?: string
    edge?: 'left' | 'right'
  } | null>(null)

  // ---- 尺寸观察
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ro = new ResizeObserver(entries => {
      const r = entries[0].contentRect
      setViewportWidth(r.width)
    })
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [])

  // ---- 缝合坐标换算
  const timeToX = useCallback(
    (t: number) => GUTTER + t * pxPerSec - scrollRef.current,
    [pxPerSec]
  )
  const xToTime = useCallback(
    (x: number) => {
      if (pxPerSec <= 0) return 0
      return (x + scrollRef.current - GUTTER) / pxPerSec
    },
    [pxPerSec]
  )

  // R04：统一派生待绘制与命中测试的片段列表（优先使用 UnifiedOutputTimeline，完整呈现多源/曲线/定格输出时间）
  const displaySegments = useMemo(() => {
    if (unifiedTimeline) {
      return unifiedTimeline.segments.map(s => ({
        id: s.id,
        mediaId: s.mediaId,
        sourceStart: s.sourceStart,
        sourceDuration: s.sourceDuration,
        playbackRate: s.playbackRate,
        outputStart: s.outputStart,
        outputEnd: s.outputEnd,
      }))
    }
    if (timelineMap) {
      return timelineMap.segments.map(s => ({
        id: s.id,
        mediaId: asset?.id ?? '',
        sourceStart: s.sourceStart,
        sourceDuration: s.sourceDuration,
        playbackRate: s.playbackRate,
        outputStart: s.outputStart,
        outputEnd: resolvedOutputEnd(s),
      }))
    }
    return []
  }, [unifiedTimeline, timelineMap, asset?.id])

  /** D5：磁性吸附（对齐播放头与其他片段边界，支持关闭或按住 Alt 暂时禁用，并返回可见引导线时刻）。 */
  const snapTimeWithGuide = useCallback(
    (t: number, altBypass = false): { time: number; guide: number | null } => {
      if (displaySegments.length === 0 || pxPerSec <= 0) {
        return { time: Math.min(Math.max(t, 0), totalDuration), guide: null }
      }
      const threshold = SNAP_PX / pxPerSec
      const candidates: SnapCandidate[] = [
        { time: 0, source: 'zero' },
        { time: currentTime, source: 'playhead' },
      ]
      for (const segment of displaySegments) {
        candidates.push({ time: segment.outputStart, source: 'clipStart' })
        candidates.push({ time: segment.outputEnd, source: 'clipEnd' })
      }
      const res = computeMagneticSnap(t, candidates, threshold, magneticSnapEnabled && !altBypass)
      return {
        time: Math.min(Math.max(res.time, 0), totalDuration),
        guide: res.snapped ? res.guideTime : null,
      }
    },
    [displaySegments, pxPerSec, totalDuration, currentTime, magneticSnapEnabled]
  )

  /** 命中测试：片段边缘 → trim，片段内部 → select，标尺/空白 → seek。 */
  const hitTest = useCallback(
    (x: number, y: number): HitResult => {
      const time = Math.min(Math.max(xToTime(x), 0), totalDuration)
      if (displaySegments.length === 0 || pxPerSec <= 0) return { kind: 'ruler', time }
      if (y < RULER_H || y > RULER_H + 8 + VIDEO_TRACK_H) return { kind: 'ruler', time }

      for (const segment of displaySegments) {
        const x0 = timeToX(segment.outputStart)
        const x1 = timeToX(segment.outputEnd)
        if (x < x0 - HANDLE_HIT || x > x1 + HANDLE_HIT) continue
        if (x <= x0 + HANDLE_HIT) {
          return { kind: 'trim', segmentID: segment.id, edge: 'left', time }
        }
        if (x >= x1 - HANDLE_HIT) {
          return { kind: 'trim', segmentID: segment.id, edge: 'right', time }
        }
        return { kind: 'select', segmentID: segment.id, time }
      }
      return { kind: 'ruler', time }
    },
    [displaySegments, pxPerSec, timeToX, xToTime, totalDuration]
  )

  // ---- 绘制
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    const dpr = window.devicePixelRatio || 1

    const { width, height } = canvas.getBoundingClientRect()
    canvas.width = Math.max(width * dpr, 1)
    canvas.height = Math.max(height * dpr, 1)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    ctx.fillStyle = light ? '#f8fafc' : '#131920'
    ctx.fillRect(0, 0, width, height)

    const drawTrackW = Math.max(width - GUTTER - 12, 0)
    const drawContentW = drawTrackW * zoom
    const scale = totalDuration > 0 ? drawContentW / totalDuration : 0
    const scroll = scrollRef.current
    const tx = (t: number) => GUTTER + t * scale - scroll

    // ---- 标尺：按时长自适应刻度间隔
    const niceSteps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
    const targetTicks = Math.max(Math.floor(drawTrackW / 90), 2)
    const step =
      niceSteps.find(s => totalDuration / s <= targetTicks) ??
      niceSteps[niceSteps.length - 1]

    ctx.save()
    ctx.beginPath()
    ctx.rect(GUTTER, 0, drawTrackW, height)
    ctx.clip()

    ctx.font = '11px Consolas'
    ctx.fillStyle = light ? '#546476' : '#a9b8c9'
    ctx.strokeStyle = light ? '#d2dae4' : '#303b48'
    ctx.lineWidth = 1
    for (let t = 0; t <= totalDuration + 0.0001; t += step) {
      const x = tx(t)
      if (x < GUTTER - 20 || x > width + 20) continue
      ctx.fillText(rulerTick(t, step), x, 12)
      ctx.beginPath()
      ctx.moveTo(x, 16)
      ctx.lineTo(x, RULER_H)
      ctx.stroke()
    }

    // ---- 轨道底色
    const videoY = RULER_H + 8
    const audioY = videoY + VIDEO_TRACK_H + 8
    ctx.fillStyle = light ? '#e8edf4' : '#202933'
    ctx.fillRect(0, videoY, width, VIDEO_TRACK_H)
    ctx.fillRect(0, audioY, width, AUDIO_TRACK_H)

    // ---- 片段（基于 UnifiedOutputTimeline 支持多源、曲线与定格展示）
    if (asset && displaySegments.length > 0 && scale > 0) {
      displaySegments.forEach((segment, index) => {
        const x0 = tx(segment.outputStart)
        const x1 = tx(segment.outputEnd)
        const w = Math.max(x1 - x0, 1)
        if (x1 < GUTTER || x0 > width) return
        const selected = segment.id === selectedSegmentID

        // 画面轨
        ctx.save()
        ctx.beginPath()
        ctx.roundRect(x0, videoY + 4, w, VIDEO_TRACK_H - 8, 4)
        ctx.clip()

        ctx.fillStyle = selected ? '#21645d' : '#274a63'
        ctx.fillRect(x0, videoY + 4, w, VIDEO_TRACK_H - 8)

        // 胶片缩略图：按源时间取样
        const thumbs = asset.thumbnails ?? []
        if (viewMode !== 'waveform' && thumbs.length && segment.sourceDuration > 0) {
          const thumbH = VIDEO_TRACK_H - 12
          const thumbW = thumbH * (16 / 9)
          const count = Math.max(Math.ceil(w / thumbW), 1)
          for (let i = 0; i < count; i++) {
            // 该缩略图覆盖的源时刻
            const fraction = (i + 0.5) / count
            const sourceTime = segment.sourceStart + fraction * segment.sourceDuration
            const thumbIndex = Math.min(
              thumbs.length - 1,
              Math.max(0, Math.floor((sourceTime / Math.max(asset.duration, 0.001)) * thumbs.length))
            )
            const img = thumbCache.get(thumbs[thumbIndex])
            if (img?.complete && img.naturalWidth > 0) {
              ctx.globalAlpha = selected ? 0.95 : 0.8
              ctx.drawImage(img, x0 + i * thumbW, videoY + 6, thumbW - 2, thumbH)
              ctx.globalAlpha = 1
            }
          }
        }
        ctx.restore()

        // 边框
        ctx.strokeStyle = selected ? '#61e6d1' : '#3a5a7a'
        ctx.lineWidth = selected ? 2 : 1
        ctx.beginPath()
        ctx.roundRect(x0 + 0.5, videoY + 4.5, w - 1, VIDEO_TRACK_H - 9, 4)
        ctx.stroke()

        // 片段序号 + 时长 + 倍速
        ctx.save()
        ctx.beginPath()
        ctx.rect(x0, videoY + 4, w, VIDEO_TRACK_H - 8)
        ctx.clip()
        ctx.font = '11px Segoe UI'
        ctx.fillStyle = 'rgba(9,18,28,.72)'
        ctx.fillRect(x0, videoY + 4, 29, 17)
        if (w > 74) ctx.fillRect(x0, videoY + VIDEO_TRACK_H - 25, Math.abs(segment.playbackRate - 1) > .001 ? 100 : 51, 21)
        ctx.fillStyle = '#fff'
        const label = `#${index + 1}`
        ctx.fillText(label, x0 + 6, videoY + 16)
        if (w > 74) {
          ctx.fillStyle = '#fff'
          ctx.fillText(
            `${segment.sourceDuration.toFixed(1)}s${
              Math.abs(segment.playbackRate - 1) > 0.001 ? ` · ${segment.playbackRate}×` : ''
            }`,
            x0 + 6,
            videoY + VIDEO_TRACK_H - 12
          )
        }

        ctx.restore()
        // 边缘手柄提示（选中或 hover 时）
        if (selected || hoverEdge) {
          ctx.fillStyle = selected ? '#61e6d1' : 'rgba(97,230,209,0.55)'
          ctx.fillRect(x0, videoY + 4, 3, VIDEO_TRACK_H - 8)
          ctx.fillRect(x0 + w - 3, videoY + 4, 3, VIDEO_TRACK_H - 8)
        }

        // 音频轨（D4）：使用真实 FFmpeg 提取的 PCM 峰值按源时间采样绘制；支持波形/缩略图模式切换
        if (viewMode !== 'thumbnails') {
          const waveTop = viewMode === 'waveform' ? videoY + 4 : audioY + 4
          const waveH = viewMode === 'waveform' ? VIDEO_TRACK_H + AUDIO_TRACK_H - 4 : AUDIO_TRACK_H - 8
          ctx.save()
          ctx.beginPath()
          ctx.roundRect(x0, waveTop, w, waveH, 3)
          ctx.clip()
          ctx.fillStyle = selected ? '#1c544b' : '#173e3b'
          ctx.fillRect(x0, waveTop, w, waveH)
          ctx.strokeStyle = selected ? '#59d6b1' : '#3abc9d'
          ctx.lineWidth = 1.2
          const midY = waveTop + waveH / 2
          const segWave = segment.mediaId ? waveformPeaksByMediaId[segment.mediaId] : undefined
          const activePeaks = segWave && segWave.peaks.length > 0 ? segWave.peaks : waveformPeaks
          const srcDurForPeaks =
            segWave && segWave.duration > 0
              ? segWave.duration
              : waveformDuration > 0
                ? waveformDuration
                : Math.max(asset?.duration ?? 0, 0.01)
          const hasRealPeaks = activePeaks.length > 0
          for (let x = x0; x < x0 + w; x += 2.5) {
            const frac = w > 0 ? (x - x0) / w : 0
            const srcT = segment.sourceStart + frac * segment.sourceDuration
            let amp = 0
            if (hasRealPeaks) {
              const bIdx = Math.min(
                activePeaks.length - 1,
                Math.max(0, Math.floor((srcT / srcDurForPeaks) * activePeaks.length))
              )
              amp = activePeaks[bIdx] ?? 0
            }
            const barH = Math.max(1.5, amp * (waveH - 8) * 0.48)
            ctx.beginPath()
            ctx.moveTo(x, midY - barH)
            ctx.lineTo(x, midY + barH)
            ctx.stroke()
          }
          ctx.restore()
        }
      })

      // ---- 被删掉的间隙：在轨道上用斜线底纹提示"这里原本有素材"（单源模式）
      const gaps = timelineMap ? computeSourceGaps(timelineMap) : []
      if (gaps.length) {
        for (const gap of gaps) {
          const x0 = tx(gap.outputStart)
          const x1 = tx(gap.outputStart) + gap.duration * scale
          if (x1 < GUTTER || x0 > width) continue
          ctx.fillStyle = 'rgba(255,77,79,0.10)'
          ctx.fillRect(x0, videoY, Math.max(x1 - x0, 2), VIDEO_TRACK_H)
          ctx.fillRect(Math.max(x0, x0), audioY, Math.max(x1 - x0, 2), AUDIO_TRACK_H)
          ctx.strokeStyle = 'rgba(255,77,79,0.55)'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(x0, videoY)
          ctx.lineTo(x0, audioY + AUDIO_TRACK_H)
          ctx.moveTo(x1, videoY)
          ctx.lineTo(x1, audioY + AUDIO_TRACK_H)
          ctx.stroke()
          if (x1 - x0 > 40) {
            ctx.fillStyle = 'rgba(255,120,120,0.85)'
            ctx.font = '10px system-ui'
            ctx.fillText(`已删 ${gap.sourceDuration.toFixed(1)}s`, x0 + 4, videoY + 14)
          }
        }
      }
    }

    // ---- hover 提示线
    if (hoverTime != null && totalDuration > 0) {
      const hx = tx(hoverTime)
      ctx.strokeStyle = 'rgba(255,255,255,0.25)'
      ctx.beginPath()
      ctx.moveTo(hx, RULER_H)
      ctx.lineTo(hx, height)
      ctx.stroke()
    }

    // ---- D5 磁性吸附金色对齐引导线
    if (snapGuideTime != null && totalDuration > 0) {
      const gx = tx(snapGuideTime)
      if (gx >= GUTTER && gx <= width) {
        ctx.save()
        ctx.strokeStyle = '#fadb14'
        ctx.lineWidth = 1.5
        ctx.setLineDash([4, 3])
        ctx.beginPath()
        ctx.moveTo(gx, RULER_H)
        ctx.lineTo(gx, height)
        ctx.stroke()
        ctx.restore()
      }
    }

    // ---- 播放头
    if (totalDuration > 0) {
      const px = tx(Math.min(currentTime, totalDuration))
      if (px >= GUTTER - 8 && px <= width + 8) {
        ctx.strokeStyle = '#ff735c'
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.moveTo(px, RULER_H - 6)
        ctx.lineTo(px, height)
        ctx.stroke()
        ctx.fillStyle = '#ff735c'
        ctx.beginPath()
        ctx.roundRect(px - 5, RULER_H - 10, 10, 10, 2)
        ctx.fill()
      }
    }

    ctx.restore()

    // ---- 左侧栏（不随滚动移动）
    ctx.fillStyle = light ? '#f3f6f9' : '#191f27'
    ctx.fillRect(0, 0, GUTTER, height)
    ctx.fillStyle = light ? '#49596a' : '#b6c2d1'
    ctx.font = '12px Microsoft YaHei UI'
    ctx.fillText('画面', 8, videoY + VIDEO_TRACK_H / 2 + 4)
    ctx.fillText('音频', 8, audioY + AUDIO_TRACK_H / 2 + 4)
    ctx.strokeStyle = light ? '#d2dae4' : '#303b48'
    ctx.beginPath()
    ctx.moveTo(GUTTER - 0.5, 0)
    ctx.lineTo(GUTTER - 0.5, height)
    ctx.stroke()
  }, [
    asset,
    timelineMap,
    displaySegments,
    currentTime,
    totalDuration,
    hoverTime,
    hoverEdge,
    snapGuideTime,
    selectedSegmentID,
    viewportWidth,
    light,
    zoom,
    waveformPeaks,
    waveformDuration,
    waveformPeaksByMediaId,
    viewMode,
  ])

  // ---- 交互
  const localPoint = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  function handlePointerDown(e: React.MouseEvent<HTMLCanvasElement>) {
    if (totalDuration <= 0) return
    const { x, y } = localPoint(e)
    const hit = hitTest(x, y)
    if (hit.kind === 'trim' && hit.segmentID && hit.edge) {
      onSelectSegment(hit.segmentID)
      dragRef.current = { kind: 'trim', segmentID: hit.segmentID, edge: hit.edge }
      return
    }
    if (hit.kind === 'select' && hit.segmentID) {
      onSelectSegment(hit.segmentID)
    } else {
      onSelectSegment(null)
    }
    dragRef.current = { kind: 'seek' }
    onSeek(hit.time)
  }

  function handlePointerMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (totalDuration <= 0) return
    const { x, y } = localPoint(e)
    const drag = dragRef.current

    if (drag?.kind === 'trim' && drag.segmentID && drag.edge) {
      const snapped = snapTimeWithGuide(xToTime(x), e.altKey)
      setSnapGuideTime(snapped.guide)
      onTrimPreview(drag.segmentID, drag.edge, snapped.time)
      return
    }

    const hit = hitTest(x, y)
    setHoverTime(hit.time)
    setHoverEdge(hit.kind === 'trim' ? hit.edge ?? null : null)
    if (drag?.kind === 'seek') {
      const snapped = snapTimeWithGuide(hit.time, e.altKey)
      setSnapGuideTime(snapped.guide)
      onSeek(snapped.time)
    } else {
      setSnapGuideTime(null)
    }
  }

  function handlePointerUp() {
    const drag = dragRef.current
    if (drag?.kind === 'trim' && drag.segmentID && drag.edge) {
      onTrimCommit(drag.segmentID, drag.edge)
    }
    dragRef.current = null
    setSnapGuideTime(null)
  }

  const cursor = useMemo(() => {
    if (hoverEdge) return 'ew-resize'
    if (dragRef.current?.kind === 'trim') return 'ew-resize'
    return 'pointer'
  }, [hoverEdge])

  // ---- 滚轮：Ctrl/⌘ 缩放，否则横向滚动
  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLCanvasElement>) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const factor = e.deltaY > 0 ? 0.88 : 1 / 0.88
        setZoom(z => Math.min(Math.max(z * factor, 1), 60))
        return
      }
      const maxScroll = Math.max(contentW - trackW, 0)
      if (maxScroll <= 0) return
      const next = Math.min(
        Math.max(scrollRef.current + (e.deltaY || e.deltaX), 0),
        maxScroll
      )
      if (next !== scrollRef.current) {
        scrollRef.current = next
        // 触发重绘
        setHoverTime(t => t)
      }
    },
    [contentW, trackW]
  )

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative' }}>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block', cursor }}
        onMouseDown={handlePointerDown}
        onMouseMove={handlePointerMove}
        onMouseUp={handlePointerUp}
        onMouseLeave={() => {
          dragRef.current = null
          setHoverTime(null)
          setHoverEdge(null)
          setSnapGuideTime(null)
        }}
        onDoubleClick={e => {
          // 双击接点 → 还原被删素材（仅在确实存在间隙时生效）
          if (!timelineMap || !onRestoreJunction) return
          const { x, y } = localPoint(e)
          const hit = hitTest(x, y)
          if (hit.kind !== 'trim' || !hit.segmentID) return
          const index = timelineMap.segments.findIndex(s => s.id === hit.segmentID)
          if (index < 0) return
          const previousID =
            hit.edge === 'left'
              ? timelineMap.segments[index - 1]?.id
              : timelineMap.segments[index].id
          const nextID =
            hit.edge === 'left'
              ? timelineMap.segments[index].id
              : timelineMap.segments[index + 1]?.id
          if (previousID && nextID) onRestoreJunction(previousID, nextID)
        }}
        onWheel={handleWheel}
      />
      {zoom > 1 && (
        <div
          style={{
            position: 'absolute',
            right: 8,
            top: 4,
            fontSize: 10,
            color: '#666',
            pointerEvents: 'none',
          }}
        >
          {zoom.toFixed(1)}×
        </div>
      )}
    </div>
  )
}

/**
 * 计算「被删掉的源素材间隙」在输出时间线上的位置（用于红色底纹提示）。
 * 间隙本身没有输出时长，所以这里返回的是间隙两侧接点的输出坐标，
 * duration 表示被删掉的源秒数（供文案显示）。
 */
function computeSourceGaps(
  map: TimelineMap
): { outputStart: number; sourceDuration: number; duration: number }[] {
  const result: { outputStart: number; sourceDuration: number; duration: number }[] = []
  for (let i = 0; i + 1 < map.segments.length; i++) {
    const current = map.segments[i]
    const next = map.segments[i + 1]
    const gap = next.sourceStart - resolvedSourceEnd(current)
    if (gap > 1 / 120) {
      result.push({
        outputStart: resolvedOutputEnd(current),
        sourceDuration: gap,
        // 在输出时钟上间隙宽度按下一片段倍速折算，用于绘制底纹宽度
        duration: gap / next.playbackRate,
      })
    }
  }
  return result
}

/** 缩略图解码缓存：data URL → HTMLImageElement，避免每次重绘重复解码。 */
const thumbCache = new Map<string, HTMLImageElement>()

export function primeThumbnailCache(urls: string[]) {
  for (const url of urls) {
    if (thumbCache.has(url)) continue
    const img = new Image()
    img.src = url
    thumbCache.set(url, img)
  }
}
