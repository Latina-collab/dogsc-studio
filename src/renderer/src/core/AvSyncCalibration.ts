/**
 * DogSC Windows — 音画同步校准算法与偏移参数工具（D10）
 *
 * 支持：
 *   1. 用已知闪光帧时间序列（亮度跃升时刻）与提示音峰值时刻（包络跃升时刻）自动计算毫秒级偏移与首尾漂移率；
 *   2. 限制合法偏移范围（-2000ms .. +2000ms）并生成对应的 FFmpeg 延迟/裁切音频滤镜片段。
 */
import type { AvSyncCalibrationOffsets } from '../../../capture-types'

export const DEFAULT_AV_SYNC_OFFSETS: AvSyncCalibrationOffsets = {
  cameraOffsetMs: 0,
  microphoneOffsetMs: 0,
  systemAudioOffsetMs: 0,
}

export function clampAvSyncOffsetMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0
  return Math.round(Math.min(2000, Math.max(-2000, ms)))
}

export interface FlashBeepSample {
  /** 视频闪光亮帧时刻（秒） */
  flashTimeSec: number
  /** 对应音轨提示音峰值时刻（秒） */
  beepTimeSec: number
}

export interface AvSyncDriftReport {
  /** 建议施加给音频轨的校正偏移（ms；正值表示音频滞后需提前/裁切，负值表示音频超前需延迟） */
  meanOffsetMs: number
  /** 首尾漂移差（ms） */
  endToEndDriftMs: number
  /** 漂移率（ppm，百万分比） */
  driftPpm: number
  /** 是否在良好同步门限内（|首尾漂移| <= 40ms） */
  withinTolerance: boolean
  sampleCount: number
}

/** 根据一组（如长片片头与片尾）闪光+提示音观测样本计算精确同步偏移与漂移统计。 */
export function evaluateFlashBeepSync(samples: FlashBeepSample[]): AvSyncDriftReport {
  const valid = samples.filter(
    s => Number.isFinite(s.flashTimeSec) && Number.isFinite(s.beepTimeSec)
  )
  if (valid.length === 0) {
    return {
      meanOffsetMs: 0,
      endToEndDriftMs: 0,
      driftPpm: 0,
      withinTolerance: true,
      sampleCount: 0,
    }
  }
  const offsetsMs = valid.map(s => (s.beepTimeSec - s.flashTimeSec) * 1000)
  const meanOffsetMs = offsetsMs.reduce((a, b) => a + b, 0) / offsetsMs.length

  if (valid.length === 1) {
    return {
      meanOffsetMs: Math.round(meanOffsetMs),
      endToEndDriftMs: 0,
      driftPpm: 0,
      withinTolerance: true,
      sampleCount: 1,
    }
  }

  const ordered = [...valid].sort((a, b) => a.flashTimeSec - b.flashTimeSec)
  const first = ordered[0]
  const last = ordered[ordered.length - 1]
  const firstOff = (first.beepTimeSec - first.flashTimeSec) * 1000
  const lastOff = (last.beepTimeSec - last.flashTimeSec) * 1000
  const endToEndDriftMs = lastOff - firstOff
  const spanSec = Math.max(0.001, last.flashTimeSec - first.flashTimeSec)
  const driftPpm = (endToEndDriftMs / 1000 / spanSec) * 1_000_000

  return {
    meanOffsetMs: Math.round(meanOffsetMs),
    endToEndDriftMs: Number(endToEndDriftMs.toFixed(2)),
    driftPpm: Number(driftPpm.toFixed(1)),
    withinTolerance: Math.abs(endToEndDriftMs) <= 40,
    sampleCount: valid.length,
  }
}

/**
 * 将校准偏移量（ms）转换为 FFmpeg 音频滤镜片段：
 * - offsetMs > 0：音频延迟（adelay=N|N）
 * - offsetMs < 0：音频提前（atrim=start=|offset|/1000,asetpts=PTS-STARTPTS）
 */
export function buildAudioSyncOffsetFilter(offsetMs: number): string | null {
  const clamped = clampAvSyncOffsetMs(offsetMs)
  if (clamped === 0) return null
  if (clamped > 0) {
    return `adelay=${clamped}|${clamped}`
  }
  const trimSec = Math.abs(clamped) / 1000
  return `atrim=start=${trimSec.toFixed(4)},asetpts=PTS-STARTPTS`
}
