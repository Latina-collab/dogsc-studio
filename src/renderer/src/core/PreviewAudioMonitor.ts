/**
 * DogSC Windows — 统一预览音频监听总线（R08 / A3 / E2 / E4 / E7 / D10）
 *
 * 与导出端共用同一份 `ExtraAudioTrackSpec[]` 与 `AudioProcessingSpec`：
 * - 主视频原音在分离（mutePrimarySourceAudio）或独奏其它音轨时自动静音，避免双声叠加；
 * - 独立音频轨（系统声 / 麦克风 / BGM / 分离原音 / 配音）按 outputStart / sourceStart / outputDuration / offsetMs 同步播放；
 * - 启用人声增强（E2）或降噪高通（E1）时在 Web Audio 监听链挂接对应 BiquadFilter + DynamicsCompressorNode；
 * - 提供确定的状态遥测 `getState()` 供 UI 诊断与自动化回归校验。
 */
import type { AudioProcessingSpec, ExtraAudioTrackSpec } from '../../../export-options'
import { toFileUrl } from '../components/fileUrl'

export interface PreviewAudioTrackTelemetry {
  role: string
  path: string
  muted: boolean
  effectiveGain: number
  outputStart: number
  offsetMs: number
  playing: boolean
}

export interface PreviewAudioBusState {
  primaryVideoMuted: boolean
  primaryVideoVolume: number
  voiceEnhanceActive: boolean
  denoiseActive: boolean
  duckingActive: boolean
  extraTrackCount: number
  activeAudibleRoles: string[]
  tracks: PreviewAudioTrackTelemetry[]
}

interface MountedTrack {
  key: string
  spec: ExtraAudioTrackSpec
  el: HTMLAudioElement
  sourceNode: MediaElementAudioSourceNode | null
  gainNode: GainNode | null
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min
  return Math.min(Math.max(v, min), max)
}

export class PreviewAudioMonitor {
  private ctx: AudioContext | null = null
  private voiceBusIn: GainNode | null = null
  private voiceHighpass: BiquadFilterNode | null = null
  private voiceMudCut: BiquadFilterNode | null = null
  private voicePresence: BiquadFilterNode | null = null
  private voiceCompressor: DynamicsCompressorNode | null = null
  private bgmBusIn: GainNode | null = null
  private masterGain: GainNode | null = null

  private tracks = new Map<string, MountedTrack>()
  private primaryVideoEl: HTMLVideoElement | null = null
  private lastVolume = 1
  private lastProcessing: AudioProcessingSpec = {}
  private lastExtraSpecs: ExtraAudioTrackSpec[] = []
  private primaryMuted = false
  private primaryVolume = 1

  private ensureAudioGraph(): AudioContext | null {
    if (this.ctx) return this.ctx
    if (typeof window === 'undefined') return null
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return null
    try {
      const ctx = new AudioCtx()
      const voiceIn = ctx.createGain()
      const hp = ctx.createBiquadFilter()
      hp.type = 'highpass'
      hp.frequency.value = 20

      const mud = ctx.createBiquadFilter()
      mud.type = 'peaking'
      mud.frequency.value = 240
      mud.Q.value = 1.2
      mud.gain.value = 0

      const pres = ctx.createBiquadFilter()
      pres.type = 'peaking'
      pres.frequency.value = 3200
      pres.Q.value = 1.4
      pres.gain.value = 0

      const comp = ctx.createDynamicsCompressor()
      comp.threshold.value = -20
      comp.ratio.value = 1
      comp.attack.value = 0.008
      comp.release.value = 0.12

      const bgmIn = ctx.createGain()
      const master = ctx.createGain()

      voiceIn.connect(hp)
      hp.connect(mud)
      mud.connect(pres)
      pres.connect(comp)
      comp.connect(master)
      bgmIn.connect(master)
      master.connect(ctx.destination)

      this.ctx = ctx
      this.voiceBusIn = voiceIn
      this.voiceHighpass = hp
      this.voiceMudCut = mud
      this.voicePresence = pres
      this.voiceCompressor = comp
      this.bgmBusIn = bgmIn
      this.masterGain = master
      return ctx
    } catch {
      return null
    }
  }

  private applyProcessingNodes(proc: AudioProcessingSpec, masterVolume: number): void {
    if (!this.ctx) return
    const now = this.ctx.currentTime
    if (this.masterGain) {
      this.masterGain.gain.setValueAtTime(clamp(masterVolume, 0, 2), now)
    }
    if (this.voiceHighpass) {
      this.voiceHighpass.frequency.setValueAtTime(proc.denoiseEnabled ? 85 : 20, now)
    }
    const enhanceOn = Boolean(proc.voiceEnhanceEnabled)
    const s = clamp(proc.voiceEnhanceStrength ?? 0.6, 0.05, 1)
    if (this.voiceMudCut) {
      this.voiceMudCut.gain.setValueAtTime(enhanceOn ? -(1.5 + s * 3.0) : 0, now)
    }
    if (this.voicePresence) {
      this.voicePresence.gain.setValueAtTime(enhanceOn ? 2.0 + s * 4.5 : 0, now)
    }
    if (this.voiceCompressor) {
      this.voiceCompressor.ratio.setValueAtTime(enhanceOn ? 2.0 + s * 2.5 : 1, now)
      this.voiceCompressor.threshold.setValueAtTime(enhanceOn ? -20 : 0, now)
    }
  }

  /** 更新主视频音频静音/音量、独立音轨池与 DSP 滤镜状态。 */
  configure(params: {
    primaryVideo: HTMLVideoElement | null
    extraVideos?: Iterable<HTMLVideoElement>
    volume: number
    extraAudioTracks: ExtraAudioTrackSpec[]
    audioProcessing?: AudioProcessingSpec
  }): void {
    const proc = params.audioProcessing ?? {}
    this.primaryVideoEl = params.primaryVideo
    this.lastVolume = clamp(params.volume, 0, 2)
    this.lastProcessing = { ...proc }
    this.lastExtraSpecs = params.extraAudioTracks.map(t => ({ ...t }))

    const primaryMuted = Boolean(proc.mutePrimarySourceAudio) || this.lastVolume <= 0.0001
    const primaryVol = primaryMuted ? 0 : clamp(this.lastVolume, 0, 1)
    this.primaryMuted = primaryMuted
    this.primaryVolume = primaryVol

    if (params.primaryVideo) {
      params.primaryVideo.muted = primaryMuted
      params.primaryVideo.volume = primaryVol
    }
    if (params.extraVideos) {
      for (const ev of params.extraVideos) {
        ev.muted = primaryMuted
        ev.volume = primaryVol
      }
    }

    const activeKeys = new Set<string>()
    const ctx = this.lastExtraSpecs.length > 0 ? this.ensureAudioGraph() : this.ctx
    if (ctx) {
      this.applyProcessingNodes(proc, this.lastVolume)
    }

    this.lastExtraSpecs.forEach((spec, idx) => {
      const key = `${idx}:${spec.path}`
      activeKeys.add(key)
      let mounted = this.tracks.get(key)
      if (!mounted) {
        const el = document.createElement('audio')
        el.preload = 'auto'
        el.crossOrigin = 'anonymous'
        el.src = toFileUrl(spec.path)
        let sourceNode: MediaElementAudioSourceNode | null = null
        let gainNode: GainNode | null = null
        if (ctx && this.voiceBusIn && this.bgmBusIn) {
          try {
            sourceNode = ctx.createMediaElementSource(el)
            gainNode = ctx.createGain()
            sourceNode.connect(gainNode)
            gainNode.connect(spec.role === 'bgm' ? this.bgmBusIn : this.voiceBusIn)
          } catch {
            sourceNode = null
            gainNode = null
          }
        }
        mounted = { key, spec: { ...spec }, el, sourceNode, gainNode }
        this.tracks.set(key, mounted)
      } else {
        mounted.spec = { ...spec }
      }

      const effectiveGain = spec.muted ? 0 : clamp(spec.volume * this.lastVolume, 0, 2)
      mounted.el.muted = Boolean(spec.muted) || effectiveGain <= 0.0001
      if (mounted.gainNode && ctx) {
        mounted.gainNode.gain.setValueAtTime(effectiveGain, ctx.currentTime)
        mounted.el.volume = 1
      } else {
        mounted.el.volume = clamp(effectiveGain, 0, 1)
      }
    })

    for (const [key, mounted] of Array.from(this.tracks.entries())) {
      if (!activeKeys.has(key)) {
        mounted.el.pause()
        mounted.el.src = ''
        try {
          mounted.sourceNode?.disconnect()
          mounted.gainNode?.disconnect()
        } catch {
          // ignore
        }
        this.tracks.delete(key)
      }
    }
  }

  /** 按当前输出时刻同步所有独立音轨的播放、暂停与寻址（与 exportPlan.ts 同公式）。 */
  syncPlayback(outputTime: number, playing: boolean): void {
    if (playing && this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => undefined)
    }

    // 若开启闪避且存在有声人声轨，监听侧同步压低 BGM 增益
    const anyAudibleVoice = Array.from(this.tracks.values()).some(
      t => t.spec.role !== 'bgm' && !t.spec.muted && t.spec.volume > 0
    ) || !this.primaryMuted
    if (this.bgmBusIn && this.ctx) {
      const duckGain =
        this.lastProcessing.duckingEnabled && anyAudibleVoice
          ? Math.pow(10, clamp(this.lastProcessing.duckingAmountDb ?? -12, -24, -3) / 20)
          : 1
      this.bgmBusIn.gain.setValueAtTime(duckGain, this.ctx.currentTime)
    }

    for (const mounted of this.tracks.values()) {
      const { spec, el } = mounted
      const offsetSec = Number.isFinite(spec.offsetMs)
        ? Math.round(clamp(spec.offsetMs!, -2000, 2000)) / 1000
        : 0
      const outStart = (Number.isFinite(spec.outputStart) ? spec.outputStart! : 0) + offsetSec
      const srcStart = Math.max(0, Number.isFinite(spec.sourceStart) ? spec.sourceStart! : 0)
      const outDur = Number.isFinite(spec.outputDuration) ? Math.max(0.01, spec.outputDuration!) : Infinity
      const inWindow = outputTime >= outStart - 0.01 && outputTime <= outStart + outDur + 0.01
      const shouldPlay = playing && !spec.muted && spec.volume > 0 && inWindow

      if (!shouldPlay) {
        if (!el.paused) el.pause()
        continue
      }

      const targetSrcTime = Math.max(0, srcStart + (outputTime - outStart))
      if (Number.isFinite(el.duration) && el.duration > 0) {
        if (targetSrcTime >= el.duration - 0.02) {
          if (!el.paused) el.pause()
          continue
        }
        if (Math.abs(el.currentTime - targetSrcTime) > 0.12) {
          try {
            el.currentTime = targetSrcTime
          } catch {
            // ignore unseekable state
          }
        }
      }
      if (el.paused) {
        void el.play().catch(() => undefined)
      }
    }
  }

  getState(): PreviewAudioBusState {
    const tracks: PreviewAudioTrackTelemetry[] = []
    const activeAudibleRoles: string[] = []
    for (const mounted of this.tracks.values()) {
      const spec = mounted.spec
      const role = spec.role || 'audio'
      const effectiveGain = spec.muted ? 0 : clamp(spec.volume * this.lastVolume, 0, 2)
      const isAudible = !spec.muted && effectiveGain > 0.0001
      if (isAudible && !activeAudibleRoles.includes(role)) {
        activeAudibleRoles.push(role)
      }
      tracks.push({
        role,
        path: spec.path,
        muted: Boolean(spec.muted),
        effectiveGain: Number(effectiveGain.toFixed(4)),
        outputStart: spec.outputStart ?? 0,
        offsetMs: spec.offsetMs ?? 0,
        playing: !mounted.el.paused,
      })
    }
    return {
      primaryVideoMuted: this.primaryVideoEl ? this.primaryVideoEl.muted : this.primaryMuted,
      primaryVideoVolume: Number(this.primaryVolume.toFixed(4)),
      voiceEnhanceActive: Boolean(this.lastProcessing.voiceEnhanceEnabled),
      denoiseActive: Boolean(this.lastProcessing.denoiseEnabled),
      duckingActive: Boolean(this.lastProcessing.duckingEnabled),
      extraTrackCount: this.tracks.size,
      activeAudibleRoles,
      tracks,
    }
  }

  dispose(): void {
    for (const mounted of this.tracks.values()) {
      mounted.el.pause()
      mounted.el.src = ''
      try {
        mounted.sourceNode?.disconnect()
        mounted.gainNode?.disconnect()
      } catch {
        // ignore
      }
    }
    this.tracks.clear()
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined)
      this.ctx = null
    }
  }
}
