// Swift source: Sources/DogSCApp/Export/DirectExportPipeline.swift（1162 行）@ 5322419
// L9–16 codec policy → videoFilters / encoder. Windows uses FFmpeg for the cut timeline.
// Audio only follows AudioOnlyExportPipeline.swift L5–16.
// Stage 2 additions: H4 output range slicing + C1 rawvideo RGBA frame-pipe compositing mux plan.
import type {
  AudioProcessingSpec,
  ExportRangeSpec,
  ExtraAudioTrackSpec,
  FramePipeStartRequest,
  TimelineRequest,
  TimelineSegmentSpec,
} from '../export-options'

function tempo(rate: number) {
  const chain: string[] = []
  while (rate > 2) { chain.push('atempo=2'); rate /= 2 }
  while (rate < 0.5) { chain.push('atempo=0.5'); rate *= 2 }
  return [...chain, 'atempo=' + rate.toFixed(8)].join(',')
}

function buildOffsetFilter(offsetMs?: number): string {
  const ms = Number.isFinite(offsetMs) ? Math.round(Math.min(2000, Math.max(-2000, offsetMs!))) : 0
  if (ms > 0) return `,adelay=${ms}:all=1`
  if (ms < 0) return `,atrim=start=${(Math.abs(ms) / 1000).toFixed(4)},asetpts=PTS-STARTPTS`
  return ''
}

function activeExtraTracks(tracks?: ExtraAudioTrackSpec[]): ExtraAudioTrackSpec[] {
  if (!Array.isArray(tracks)) return []
  return tracks.filter(t => t && typeof t.path === 'string' && t.path.length > 0 && !t.muted && Number.isFinite(t.volume) && t.volume > 0)
}

/** E1/E2：构建作用于人声/主音频链的降噪与人声增强+限幅滤镜串。 */
function buildVoiceDspFilters(proc?: AudioProcessingSpec): string[] {
  if (!proc) return []
  const chain: string[] = []
  if (proc.denoiseEnabled) {
    const s = Math.min(1, Math.max(0.05, Number.isFinite(proc.denoiseStrength) ? proc.denoiseStrength! : 0.6))
    const nr = Math.round(12 + s * 28) // 12..40 dB 噪声抑制强度
    chain.push(`highpass=f=85`)
    chain.push(`afftdn=nr=${nr}:nf=-22:tn=1`)
  }
  if (proc.voiceEnhanceEnabled) {
    const s = Math.min(1, Math.max(0.05, Number.isFinite(proc.voiceEnhanceStrength) ? proc.voiceEnhanceStrength! : 0.6))
    const mudCut = -(1.5 + s * 3.0)
    const presenceBoost = 2.0 + s * 4.5
    const ratio = 2.0 + s * 2.5
    chain.push(`equalizer=f=240:width_type=o:width=1.2:g=${mudCut.toFixed(2)}`)
    chain.push(`equalizer=f=3200:width_type=o:width=1.4:g=${presenceBoost.toFixed(2)}`)
    chain.push(`acompressor=threshold=-20dB:ratio=${ratio.toFixed(2)}:attack=8:release=120:makeup=${(1 + s * 2).toFixed(2)}`)
    // 硬保护限幅器：防止人声增强导致削波/爆音
    chain.push(`alimiter=limit=0.92:attack=5:release=50`)
  }
  return chain
}

/** E3/E6：构建作用于最终混音母线的响度平衡与钳制淡入淡出滤镜串。 */
function buildMasterBusFilters(proc: AudioProcessingSpec | undefined, totalSeconds: number): string[] {
  if (!proc) return []
  const chain: string[] = []
  if (proc.loudnessNormalizeEnabled) {
    const target = Math.min(-10, Math.max(-24, Number.isFinite(proc.targetLufs) ? proc.targetLufs! : -16))
    chain.push(`loudnorm=I=${target.toFixed(1)}:TP=-1.5:LRA=11`)
  }
  const safeDur = Math.max(0.05, totalSeconds)
  const fadeIn = Number.isFinite(proc.fadeInSeconds) ? Math.max(0, proc.fadeInSeconds!) : 0
  const fadeOut = Number.isFinite(proc.fadeOutSeconds) ? Math.max(0, proc.fadeOutSeconds!) : 0
  const effIn = Math.min(fadeIn, safeDur * 0.45)
  const effOut = Math.min(fadeOut, safeDur * 0.45)
  if (effIn > 0.005) {
    chain.push(`afade=t=in:st=0:d=${effIn.toFixed(4)}`)
  }
  if (effOut > 0.005) {
    const stOut = Math.max(0, safeDur - effOut)
    chain.push(`afade=t=out:st=${stOut.toFixed(4)}:d=${effOut.toFixed(4)}`)
  }
  return chain
}

/** E4/E5/E7 统一多轨混音与侧链闪避滤镜构造（供 planExport 与 planFramePipeExport 共用）。 */
function appendUnifiedAudioMixFilters(params: {
  filters: string[]
  voiceLabels: string[]
  bgmLabels: string[]
  totalSeconds: number
  proc?: AudioProcessingSpec
}): void {
  const { filters, voiceLabels, bgmLabels, totalSeconds, proc } = params
  const voiceDsp = buildVoiceDspFilters(proc)
  const masterDsp = buildMasterBusFilters(proc, totalSeconds)

  let finalVoiceLabel: string | null = null
  if (voiceLabels.length === 1) {
    const chain = voiceDsp.length ? voiceDsp.join(',') : 'anull'
    filters.push(`${voiceLabels[0]}${chain}[avoice_bus]`)
    finalVoiceLabel = '[avoice_bus]'
  } else if (voiceLabels.length > 1) {
    const dsp = voiceDsp.length ? `,${voiceDsp.join(',')}` : ''
    filters.push(`${voiceLabels.join('')}amix=inputs=${voiceLabels.length}:duration=longest:normalize=0${dsp}[avoice_bus]`)
    finalVoiceLabel = '[avoice_bus]'
  }

  let finalBgmLabel: string | null = null
  if (bgmLabels.length === 1) {
    filters.push(`${bgmLabels[0]}anull[abgm_raw]`)
    finalBgmLabel = '[abgm_raw]'
  } else if (bgmLabels.length > 1) {
    filters.push(`${bgmLabels.join('')}amix=inputs=${bgmLabels.length}:duration=longest:normalize=0[abgm_raw]`)
    finalBgmLabel = '[abgm_raw]'
  }

  const mixSources: string[] = []
  if (finalVoiceLabel && finalBgmLabel && proc?.duckingEnabled) {
    // E5：人声触发背景音乐自动侧链压低（threshold 低门限确保语音即刻压低，停顿按 releaseMs 平滑恢复）
    const amountDb = Math.abs(Math.min(-3, Math.max(-24, Number.isFinite(proc.duckingAmountDb) ? proc.duckingAmountDb! : -12)))
    const ratio = Math.min(20, Math.max(2, Number((amountDb / 1.5).toFixed(2))))
    const releaseMs = Math.min(1500, Math.max(50, Math.round(proc.duckingReleaseMs ?? 350)))
    filters.push(`${finalVoiceLabel}asplit=2[avoice_mix][avoice_sc]`)
    filters.push(
      `${finalBgmLabel}[avoice_sc]sidechaincompress=threshold=0.004:ratio=${ratio}:attack=12:release=${releaseMs}:level_sc=4:makeup=1[abgm_ducked]`
    )
    mixSources.push('[avoice_mix]', '[abgm_ducked]')
  } else {
    if (finalVoiceLabel) mixSources.push(finalVoiceLabel)
    if (finalBgmLabel) mixSources.push(finalBgmLabel)
  }

  const masterTail = masterDsp.length ? `,${masterDsp.join(',')}` : ''
  const clampDur = Math.max(0.05, totalSeconds).toFixed(6)
  if (mixSources.length === 1) {
    filters.push(`${mixSources[0]}atrim=duration=${clampDur},asetpts=PTS-STARTPTS${masterTail}[aout]`)
  } else {
    filters.push(`${mixSources.join('')}amix=inputs=${mixSources.length}:duration=longest:normalize=0,atrim=duration=${clampDur},asetpts=PTS-STARTPTS${masterTail}[aout]`)
  }
}

/** 构造独立音频轨（BGM / 配音 / 分离音轨 / 系统声 / 麦克风）的时间裁切、范围交集与起始偏移滤镜。 */
function buildExtraTrackFilter(
  inIdx: number,
  tr: ExtraAudioTrackSpec,
  idx: number,
  activeSegments: TimelineSegmentSpec[],
  totalSeconds: number,
  filters: string[],
  range?: ExportRangeSpec
): string {
  const isIndependentPos =
    tr.role === 'bgm' ||
    tr.role === 'detached' ||
    tr.role === 'voiceover' ||
    tr.outputStart !== undefined ||
    tr.outputDuration !== undefined
  const safeTotal = Math.max(0.05, totalSeconds)
  if (isIndependentPos) {
    const winStart = range ? Math.max(0, range.start) : 0
    const winEnd = winStart + safeTotal
    const offsetSec = Number.isFinite(tr.offsetMs)
      ? Math.round(Math.min(2000, Math.max(-2000, tr.offsetMs!))) / 1000
      : 0
    const clipOutStart = (Number.isFinite(tr.outputStart) ? tr.outputStart! : 0) + offsetSec
    const clipBaseSrcStart = Math.max(0, Number.isFinite(tr.sourceStart) ? tr.sourceStart! : 0)
    const clipOutDur = Math.max(
      0.01,
      Number.isFinite(tr.outputDuration) ? tr.outputDuration! : Math.max(0.05, winEnd - Math.min(0, clipOutStart))
    )
    const clipOutEnd = clipOutStart + clipOutDur

    const interStart = Math.max(winStart, clipOutStart)
    const interEnd = Math.min(winEnd, clipOutEnd)
    if (interEnd <= interStart + 1e-4) {
      filters.push(
        `anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=duration=${safeTotal.toFixed(6)}[aex${idx}]`
      )
      return `[aex${idx}]`
    }

    const trimmedSrcStart = Math.max(0, clipBaseSrcStart + (interStart - clipOutStart))
    const trimmedDur = interEnd - interStart
    const localDelayMs = Math.max(0, Math.round((interStart - winStart) * 1000))
    const delayPart = localDelayMs > 0 ? `,adelay=${localDelayMs}:all=1` : ''
    filters.push(
      `[${inIdx}:a:0]atrim=start=${trimmedSrcStart.toFixed(6)}:end=${(trimmedSrcStart + trimmedDur).toFixed(6)},asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,volume=${tr.volume.toFixed(6)}${delayPart},apad,atrim=duration=${safeTotal.toFixed(6)}[aex${idx}]`
    )
    return `[aex${idx}]`
  }

  const trInputs: string[] = []
  activeSegments.forEach(({ sourceStart: start, sourceDuration: duration, playbackRate: rate }, sIdx) => {
    const trim = 'atrim=start=' + start.toFixed(6) + ':end=' + (start + duration).toFixed(6)
    filters.push(
      `[${inIdx}:a:0]${trim},asetpts=PTS-STARTPTS,${tempo(rate)},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad,atrim=duration=${(duration / rate).toFixed(6)}[ex${idx}_${sIdx}]`
    )
    trInputs.push(`[ex${idx}_${sIdx}]`)
  })
  const offFilter = buildOffsetFilter(tr.offsetMs)
  filters.push(
    `${trInputs.join('')}concat=n=${activeSegments.length}:v=0:a=1,volume=${tr.volume.toFixed(6)}${offFilter},apad,atrim=duration=${safeTotal.toFixed(6)}[aex${idx}]`
  )
  return `[aex${idx}]`
}

/**
 * H4：按输出时间区间 `[range.start, range.end]` 精确裁剪片段列表，
 * 自动换算跨切点与变速片段的源时间起止，保证积分时长严格等于所选区间。
 */
export function sliceSegmentsByOutputRange(
  segments: TimelineSegmentSpec[],
  range?: ExportRangeSpec
): TimelineSegmentSpec[] {
  if (!Array.isArray(segments) || !segments.length) throw new Error('没有可导出的片段')
  for (let i = 0; i < segments.length; i += 1) {
    const { sourceStart: start, sourceDuration: duration, playbackRate: rate } = segments[i]
    if (![start, duration, rate, start + duration].every(Number.isFinite) ||
        start < 0 || duration <= 0 || rate < 1 / 16 || rate > 100) {
      throw new Error('无效时间线片段 ' + (i + 1))
    }
  }
  if (!range) return segments

  const { start, end } = range
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start + 1e-4) {
    throw new Error('导出范围起止时间无效')
  }

  let cursor = 0
  const sliced: TimelineSegmentSpec[] = []
  for (const seg of segments) {
    const segOutDur = seg.sourceDuration / seg.playbackRate
    const segOutStart = cursor
    const segOutEnd = cursor + segOutDur
    cursor = segOutEnd

    const clipStart = Math.max(start, segOutStart)
    const clipEnd = Math.min(end, segOutEnd)
    if (clipEnd - clipStart > 1e-5) {
      const localOutOffset = clipStart - segOutStart
      const localOutDur = clipEnd - clipStart
      sliced.push({
        sourceStart: seg.sourceStart + localOutOffset * seg.playbackRate,
        sourceDuration: localOutDur * seg.playbackRate,
        playbackRate: seg.playbackRate,
        ...(seg.inputPath ? { inputPath: seg.inputPath } : {}),
        ...(seg.hasAudio !== undefined ? { hasAudio: seg.hasAudio } : {}),
      })
    }
  }
  if (!sliced.length) throw new Error('所选导出范围内没有有效画面片段')
  return sliced
}

/** H1/H7：构造视频编码参数（支持 NVENC/QSV/AMF 硬件编码与自定义码率控制）。 */
function buildVideoEncoderArgs(opts: {
  videoCodec: 'h264' | 'hevc'
  quality: 'compact' | 'high' | 'maximum'
  resolvedVideoEncoder?: string
  bitrateMode?: 'quality' | 'custom'
  customBitrateKbps?: number
}): string[] {
  const hevc = opts.videoCodec === 'hevc'
  const enc = opts.resolvedVideoEncoder || (hevc ? 'libx265' : 'libx264')
  const isCustomBitrate = opts.bitrateMode === 'custom'
  let customKbps = 0
  if (isCustomBitrate) {
    const k = Number(opts.customBitrateKbps)
    if (!Number.isFinite(k) || k < 500 || k > 100000) {
      throw new Error('自定义码率超出合法范围（500 – 100000 kbps）')
    }
    customKbps = Math.round(k)
  }

  const out: string[] = ['-c:v', enc]
  if (enc.endsWith('_nvenc')) {
    out.push('-preset', 'p4')
    if (isCustomBitrate) {
      out.push('-rc', 'vbr', '-b:v', `${customKbps}k`, '-maxrate', `${Math.round(customKbps * 1.25)}k`, '-bufsize', `${customKbps * 2}k`)
    } else {
      const cq = { compact: 28, high: 22, maximum: 17 }[opts.quality] + (hevc ? 2 : 0)
      out.push('-rc', 'vbr', '-cq', String(cq), '-b:v', '0')
    }
    out.push('-pix_fmt', 'yuv420p')
  } else if (enc.endsWith('_qsv') || enc.endsWith('_amf')) {
    if (isCustomBitrate) {
      out.push('-b:v', `${customKbps}k`, '-maxrate', `${Math.round(customKbps * 1.25)}k`, '-bufsize', `${customKbps * 2}k`)
    } else {
      const q = { compact: 27, high: 21, maximum: 16 }[opts.quality]
      out.push('-global_quality', String(q))
    }
    out.push('-pix_fmt', 'yuv420p')
  } else {
    out.push('-preset', 'medium')
    if (isCustomBitrate) {
      out.push('-b:v', `${customKbps}k`, '-maxrate', `${Math.round(customKbps * 1.25)}k`, '-bufsize', `${customKbps * 2}k`)
    } else {
      const crf = { compact: 26, high: 20, maximum: 15 }[opts.quality] + (hevc ? 4 : 0)
      out.push('-crf', String(crf))
    }
    out.push('-pix_fmt', 'yuv420p')
  }
  if (hevc) out.push('-tag:v', 'hvc1')
  return out
}

export function planExport({ input, segments, options = {}, range, extraAudioTracks, audioProcessing }: TimelineRequest, hasAudio: boolean) {
  const {
    format = 'mp4',
    videoCodec = 'h264',
    quality = 'high',
    frameRate,
    resolution = '原始素材',
    volume = 1,
    resolvedVideoEncoder,
    gifWidth = 640,
    gifFps = 15,
    gifLoop = 0,
    bitrateMode = 'quality',
    customBitrateKbps,
  } = options
  if (!['mp4', 'm4a', 'gif'].includes(format) || !['h264', 'hevc'].includes(videoCodec) ||
      !['compact', 'high', 'maximum'].includes(quality) ||
      !['原始素材', '1080p', '1440p', '4K'].includes(resolution) ||
      (frameRate !== undefined && frameRate !== 30 && frameRate !== 60) ||
      !Number.isFinite(volume) || volume < 0 || volume > 2) throw new Error('导出参数无效')

  const activeSegments = sliceSegmentsByOutputRange(segments, range)
  const extras = activeExtraTracks(extraAudioTracks)
  const isGif = format === 'gif'
  const video = format === 'mp4' || isGif
  const segHasAnyAudio =
    !isGif &&
    activeSegments.some(s => {
      const isPrimary = !s.inputPath || s.inputPath === input
      return isPrimary ? hasAudio && s.hasAudio !== false : s.hasAudio !== false
    })
  const mainAudio = !isGif && segHasAnyAudio && volume > 0 && !audioProcessing?.mutePrimarySourceAudio
  const anyAudio = !isGif && (mainAudio || extras.length > 0)
  if (!video && !anyAudio) throw new Error(segHasAnyAudio || hasAudio ? '请先取消静音并调高音量' : '素材没有音轨，无法导出 M4A')

  // R04：支持多源 inputPath 去重映射与无声/定格静音段（hasAudio: false → anullsrc）
  const inputArgs: string[] = ['-i', input]
  const sourceIndexByPath = new Map<string, number>([[input, 0]])
  for (const seg of activeSegments) {
    if (seg.inputPath && !sourceIndexByPath.has(seg.inputPath)) {
      sourceIndexByPath.set(seg.inputPath, sourceIndexByPath.size)
      inputArgs.push('-i', seg.inputPath)
    }
  }
  const hasMultiSourceInSegments = sourceIndexByPath.size > 1

  let seconds = 0
  const filters: string[] = []
  const inputs: string[] = []
  activeSegments.forEach((seg, i) => {
    const { sourceStart: start, sourceDuration: duration, playbackRate: rate } = seg
    const outDur = duration / rate
    seconds += outDur
    const srcIdx = seg.inputPath ? (sourceIndexByPath.get(seg.inputPath) ?? 0) : 0
    const trim = 'trim=start=' + start.toFixed(6) + ':end=' + (start + duration).toFixed(6)
    if (video) {
      filters.push(`[${srcIdx}:v:0]${trim},settb=AVTB,setpts=(PTS-STARTPTS)/${rate.toFixed(8)}[v${i}]`)
      inputs.push(`[v${i}]`)
    }
    if (mainAudio) {
      const isPrimary = !seg.inputPath || seg.inputPath === input
      const segHasAudio = isPrimary ? hasAudio && seg.hasAudio !== false : seg.hasAudio !== false
      if (segHasAudio) {
        const normFmt = hasMultiSourceInSegments || activeSegments.some(s => s.hasAudio === false)
          ? ',aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo'
          : ''
        filters.push(`[${srcIdx}:a:0]a${trim},asetpts=PTS-STARTPTS,${tempo(rate)}${normFmt},apad,atrim=duration=${outDur.toFixed(6)}[a${i}]`)
      } else {
        filters.push(`anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=duration=${outDur.toFixed(6)}[a${i}]`)
      }
      inputs.push(`[a${i}]`)
    }
  })
  if (video || mainAudio) {
    filters.push(inputs.join('') + `concat=n=${activeSegments.length}:v=${+video}:a=${+mainAudio}` +
      (video ? '[cut]' : '') + (mainAudio ? '[sound]' : ''))
  }

  const voiceLabels: string[] = []
  const bgmLabels: string[] = []
  if (mainAudio) {
    filters.push('[sound]volume=' + volume.toFixed(6) + '[amain]')
    voiceLabels.push('[amain]')
  }
  const extraBaseIndex = sourceIndexByPath.size
  extras.forEach((tr, idx) => {
    const inputIdx = extraBaseIndex + idx
    inputArgs.push('-i', tr.path)
    const label = buildExtraTrackFilter(inputIdx, tr, idx, activeSegments, seconds, filters, range)
    if (tr.role === 'bgm') bgmLabels.push(label)
    else voiceLabels.push(label)
  })

  const output: string[] = []
  if (isGif) {
    const safeGifW = Math.max(160, Math.min(1280, Math.round(Number(gifWidth) || 640)))
    const safeGifFps = [10, 15, 24].includes(Number(gifFps)) ? Number(gifFps) : 15
    const safeLoop = Number(gifLoop) === 1 ? 1 : 0
    filters.push(
      `[cut]fps=${safeGifFps},scale=${safeGifW}:-2:flags=lanczos,split[gs0][gs1];[gs0]palettegen=stats_mode=full[gp];[gs1][gp]paletteuse=dither=bayer:bayer_scale=3:diff_mode=none[vout]`
    )
    output.push('-map', '[vout]', '-loop', String(safeLoop))
  } else if (video) {
    const hevc = videoCodec === 'hevc'
    const limit = { '原始素材': hevc ? 0 : 4096, '1080p': 1920, '1440p': 2560, '4K': 3840 }[resolution]
    const vf = []
    if (limit) vf.push(`scale=w='min(iw,${limit})':h='min(ih,${limit})':force_original_aspect_ratio=decrease:force_divisible_by=2`)
    else vf.push('pad=ceil(iw/2)*2:ceil(ih/2)*2')
    if (frameRate) vf.push('fps=' + frameRate)
    filters.push('[cut]' + vf.join(',') + '[vout]')
    output.push(
      '-map',
      '[vout]',
      ...buildVideoEncoderArgs({
        videoCodec,
        quality,
        resolvedVideoEncoder,
        bitrateMode,
        customBitrateKbps,
      })
    )
  }
  if (anyAudio) {
    appendUnifiedAudioMixFilters({
      filters,
      voiceLabels,
      bgmLabels,
      totalSeconds: seconds,
      proc: audioProcessing,
    })
    output.push('-map', '[aout]', '-c:a', 'aac', '-b:a', video ? '160k' : '256k')
  }
  const faststart = isGif ? [] : ['-movflags', '+faststart']
  return {
    format,
    seconds,
    args: ['-nostdin', '-n', ...inputArgs, '-filter_complex', filters.join(';'), ...output, ...faststart],
  }
}

/**
 * C1 统一画面合成离线逐帧导出：
 * 输入 0 为渲染进程通过同一套 SharedCanvasRenderer 输出的 rawvideo RGBA 帧流（pipe:0），
 * 输入 1..N 按剪辑/变速/多源/定格/音频后处理链（E1–E7）同步混音。
 */
export function planFramePipeExport(req: FramePipeStartRequest, hasAudio: boolean) {
  const { width, height, fps, input, segments, options = {}, range, extraAudioTracks, audioProcessing } = req
  const {
    format = 'mp4',
    videoCodec = 'h264',
    quality = 'high',
    volume = 1,
    resolvedVideoEncoder,
    gifWidth = 640,
    gifFps = 15,
    gifLoop = 0,
    bitrateMode = 'quality',
    customBitrateKbps,
  } = options
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 16 || width % 2 !== 0 || height % 2 !== 0) {
    throw new Error(`合成画布尺寸必须为有效偶数：${width}x${height}`)
  }
  if (fps !== 30 && fps !== 60) throw new Error(`不支持的帧率：${fps}`)
  if (!['mp4', 'gif'].includes(format) || !['h264', 'hevc'].includes(videoCodec) ||
      !['compact', 'high', 'maximum'].includes(quality) ||
      !Number.isFinite(volume) || volume < 0 || volume > 2) {
    throw new Error('合成导出参数无效')
  }

  const isGif = format === 'gif'
  const activeSegments = sliceSegmentsByOutputRange(segments, range)
  const extras = isGif ? [] : activeExtraTracks(extraAudioTracks)
  const segHasAnyAudio =
    !isGif &&
    activeSegments.some(s => {
      const isPrimary = !s.inputPath || s.inputPath === input
      return isPrimary ? hasAudio && s.hasAudio !== false : s.hasAudio !== false
    })
  let seconds = 0
  const audioFilters: string[] = []
  const audioInputs: string[] = []
  const useMainAudio = !isGif && segHasAnyAudio && volume > 0 && !audioProcessing?.mutePrimarySourceAudio
  const useAnyAudio = !isGif && (useMainAudio || extras.length > 0)

  const args: string[] = [
    '-y',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-s', `${width}x${height}`,
    '-r', String(fps),
    '-i', 'pipe:0',
  ]

  if (useAnyAudio) {
    const voiceLabels: string[] = []
    const bgmLabels: string[] = []
    let nextInputIdx = 1
    const inputIdxByPath = new Map<string, number>()
    const ensureInput = (p: string): number => {
      const hit = inputIdxByPath.get(p)
      if (hit !== undefined) return hit
      const idx = nextInputIdx++
      args.push('-i', p)
      inputIdxByPath.set(p, idx)
      return idx
    }

    if (useMainAudio) {
      activeSegments.forEach((seg, i) => {
        const outDur = seg.sourceDuration / seg.playbackRate
        seconds += outDur
        const segPath = seg.inputPath || input
        const isPrimary = !seg.inputPath || seg.inputPath === input
        const segAudio = isPrimary ? hasAudio && seg.hasAudio !== false : seg.hasAudio !== false
        if (segAudio) {
          const inIdx = ensureInput(segPath)
          const trim = 'atrim=start=' + seg.sourceStart.toFixed(6) + ':end=' + (seg.sourceStart + seg.sourceDuration).toFixed(6)
          audioFilters.push(
            `[${inIdx}:a:0]${trim},asetpts=PTS-STARTPTS,${tempo(seg.playbackRate)},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad,atrim=duration=${outDur.toFixed(6)}[a${i}]`
          )
        } else {
          audioFilters.push(
            `anullsrc=r=48000:cl=stereo,atrim=duration=${outDur.toFixed(6)},asetpts=PTS-STARTPTS[a${i}]`
          )
        }
        audioInputs.push(`[a${i}]`)
      })
      audioFilters.push(`${audioInputs.join('')}concat=n=${activeSegments.length}:v=0:a=1[sound]`)
      audioFilters.push(`[sound]volume=${volume.toFixed(6)}[amain]`)
      voiceLabels.push('[amain]')
    } else {
      activeSegments.forEach(seg => {
        seconds += seg.sourceDuration / seg.playbackRate
      })
    }
    extras.forEach((tr, idx) => {
      const inIdx = ensureInput(tr.path)
      const label = buildExtraTrackFilter(inIdx, tr, idx, activeSegments, seconds, audioFilters, range)
      if (tr.role === 'bgm') bgmLabels.push(label)
      else voiceLabels.push(label)
    })
    appendUnifiedAudioMixFilters({
      filters: audioFilters,
      voiceLabels,
      bgmLabels,
      totalSeconds: seconds,
      proc: audioProcessing,
    })
    args.push('-filter_complex', audioFilters.join(';'))
    args.push('-map', '0:v:0', '-map', '[aout]')
  } else {
    activeSegments.forEach(seg => {
      seconds += seg.sourceDuration / seg.playbackRate
    })
    args.push('-map', '0:v:0')
  }

  if (isGif) {
    const safeGifW = Math.max(160, Math.min(1280, Math.round(Number(gifWidth) || 640)))
    const safeGifFps = [10, 15, 24].includes(Number(gifFps)) ? Number(gifFps) : 15
    const safeLoop = Number(gifLoop) === 1 ? 1 : 0
    args.push(
      '-vf',
      `fps=${safeGifFps},scale=${safeGifW}:-2:flags=lanczos,split[gs0][gs1];[gs0]palettegen=stats_mode=full[gp];[gs1][gp]paletteuse=dither=bayer:bayer_scale=3:diff_mode=none`,
      '-loop',
      String(safeLoop)
    )
    return { format: 'gif' as const, seconds, args }
  }

  args.push(
    ...buildVideoEncoderArgs({
      videoCodec,
      quality,
      resolvedVideoEncoder,
      bitrateMode,
      customBitrateKbps,
    })
  )
  if (useAnyAudio) {
    args.push('-c:a', 'aac', '-b:a', '160k', '-shortest')
  }
  args.push('-movflags', '+faststart')

  return { format: 'mp4' as const, seconds, args }
}
