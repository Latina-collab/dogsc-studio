/**
 * DogSC Windows — 高级视觉特效、隐私打码、受限 HTML 动效与片段转场数据模型（C5–C10 / C12）。
 *
 * 所有配置持久化于 `doc.extensions.visualEffects`，纳入全字段撤销重做与工程保存/重开。
 */

// ---------------------------------------------------------------- C5 设备样机外框

export type DeviceFramePreset =
  | 'none'
  | 'desktopMonitor'
  | 'laptopPro'
  | 'phonePortrait'
  | 'phoneDark'

export interface DeviceFrameConfig {
  preset: DeviceFramePreset
  bezelColor: string
  showCameraDot: boolean
  showStand: boolean
}

export const DEFAULT_DEVICE_FRAME: DeviceFrameConfig = {
  preset: 'none',
  bezelColor: '#1c1f26',
  showCameraDot: true,
  showStand: true,
}

// ---------------------------------------------------------------- C6 局部模糊与马赛克

export type PrivacyMaskMode = 'pixelate' | 'blur'

export interface PrivacyMaskItem {
  id: string
  label: string
  mode: PrivacyMaskMode
  /** 归一化至源视频画面坐标 [0, 1]（确保放大、裁切、3D 投影时死锁目标区域零漏遮） */
  x: number
  y: number
  width: number
  height: number
  /** 输出时间线起止时刻（秒） */
  startTime: number
  endTime: number
  /** 强度 0.1..1.0（控制马赛克块尺寸或高斯模糊半径） */
  strength: number
  enabled: boolean
}

// ---------------------------------------------------------------- C7 聚光灯

export interface SpotlightItem {
  id: string
  label: string
  /** 归一化至源视频画面坐标 [0, 1]，随运镜放大/跟随自动保持在目标位置 */
  x: number
  y: number
  width: number
  height: number
  shape: 'roundedRect' | 'ellipse'
  cornerRadius: number
  /** 外围压暗不透明度 0.1..0.95 */
  dimOpacity: number
  startTime: number
  endTime: number
  enabled: boolean
}

// ---------------------------------------------------------------- C8 贴纸、矢量箭头与标注

export type AnnotationKind = 'arrow' | 'rect' | 'circle' | 'sticker' | 'badge'
export type StickerIconKind = 'star' | 'check' | 'warning' | 'heart' | 'pointer' | 'number'

export interface AnnotationItem {
  id: string
  kind: AnnotationKind
  label: string
  /** 归一化画布坐标 [0, 1] */
  x: number
  y: number
  width: number
  height: number
  rotationDeg: number
  zIndex: number
  startTime: number
  endTime: number
  color: string
  strokeWidth: number
  fillOpacity: number
  stickerIcon?: StickerIconKind
  badgeText?: string
  fadeOutSec?: number
  enabled: boolean
}

// ---------------------------------------------------------------- C9 中文文字与标题动画

export type TextAnimationKind = 'none' | 'fade' | 'slideUp' | 'pop' | 'typewriter'

export interface TextOverlayItem {
  id: string
  text: string
  /** 归一化画布锚点 [0, 1] */
  x: number
  y: number
  /** 文本框最大归一化宽度 0.15..0.96 */
  width: number
  /** 基准字号（基于短边 1080） */
  fontSize: number
  fontFamily: string
  color: string
  backgroundColor: string
  padding: number
  align: 'left' | 'center' | 'right'
  animation: TextAnimationKind
  animDuration: number
  zIndex: number
  startTime: number
  endTime: number
  enabled: boolean
}

// ---------------------------------------------------------------- C10 受限沙箱 HTML 动效

export type HtmlMotionTemplateId = 'lowerThird' | 'kpiCounter' | 'calloutCard' | 'custom'

export interface HtmlMotionParams {
  title: string
  subtitle: string
  accentColor: string
  valueFrom: number
  valueTo: number
  unit: string
}

export interface HtmlMotionOverlayItem {
  id: string
  label: string
  templateId: HtmlMotionTemplateId
  /** 自定义或内置模板 HTML，必须通过 window.__dogscRenderFrame(localTime, duration, params) 确定性渲染 */
  htmlTemplate: string
  params: HtmlMotionParams
  /** 归一化画布矩形 [0, 1] */
  x: number
  y: number
  width: number
  height: number
  zIndex: number
  startTime: number
  endTime: number
  enabled: boolean
}

// ---------------------------------------------------------------- C12 片段间转场动画

export type ClipTransitionKind = 'none' | 'dissolve' | 'slideLeft' | 'zoomIn' | 'wipeLeft'

export interface ClipTransitionItem {
  /** 切点索引：第 junctionIndex 段与第 junctionIndex+1 段之间（从 0 开始） */
  junctionIndex: number
  type: ClipTransitionKind
  /** 转场总时长（秒，渲染时自动钳制不超过前后片段有效时长的 45%） */
  duration: number
}

// ---------------------------------------------------------------- 统一视觉特效聚合配置

export interface VisualEffectsConfig {
  deviceFrame: DeviceFrameConfig
  privacyMasks: PrivacyMaskItem[]
  spotlights: SpotlightItem[]
  annotations: AnnotationItem[]
  textOverlays: TextOverlayItem[]
  htmlMotions: HtmlMotionOverlayItem[]
  clipTransitions: ClipTransitionItem[]
}

export const DEFAULT_VISUAL_EFFECTS: VisualEffectsConfig = {
  deviceFrame: { ...DEFAULT_DEVICE_FRAME },
  privacyMasks: [],
  spotlights: [],
  annotations: [],
  textOverlays: [],
  htmlMotions: [],
  clipTransitions: [],
}

/** 三个内置受限沙箱 HTML 动效模板（零外链、纯确定性时间驱动）。 */
export const HTML_MOTION_TEMPLATES: Record<Exclude<HtmlMotionTemplateId, 'custom'>, string> = {
  lowerThird: `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Microsoft YaHei","PingFang SC",sans-serif;}
    #wrap{position:absolute;left:16px;bottom:16px;display:flex;align-items:center;gap:12px;padding:12px 20px;border-radius:12px;background:rgba(18,22,30,0.88);border-left:6px solid #1677ff;color:#fff;box-sizing:border-box;}
    #title{font-size:24px;font-weight:700;line-height:1.25;}
    #sub{font-size:14px;color:rgba(255,255,255,0.78);margin-top:4px;}
  </style></head><body><div id="wrap"><div><div id="title"></div><div id="sub"></div></div></div>
  <script>
    window.__dogscRenderFrame = function(t, dur, p) {
      var w = document.getElementById('wrap');
      var tt = document.getElementById('title');
      var sub = document.getElementById('sub');
      tt.textContent = (p && p.title) || '产品功能演示';
      sub.textContent = (p && p.subtitle) || 'DogSC 确定性 HTML 动效';
      w.style.borderLeftColor = (p && p.accentColor) || '#1677ff';
      var enter = Math.min(1, Math.max(0, t / 0.35));
      var exit = Math.min(1, Math.max(0, (dur - t) / 0.3));
      var ease = 1 - Math.pow(1 - Math.min(enter, exit), 3);
      w.style.opacity = String(ease.toFixed(3));
      w.style.transform = 'translateX(' + ((1 - ease) * -40).toFixed(2) + 'px)';
    };
  </script></body></html>`,

  kpiCounter: `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Microsoft YaHei",sans-serif;display:flex;align-items:center;justify-content:center;}
    #card{padding:16px 28px;border-radius:16px;background:rgba(16,20,28,0.9);border:2px solid #52c41a;text-align:center;color:#fff;}
    #label{font-size:14px;color:rgba(255,255,255,0.78);}
    #num{font-size:40px;font-weight:800;margin-top:4px;font-variant-numeric:tabular-nums;}
  </style></head><body><div id="card"><div id="label"></div><div id="num"></div></div>
  <script>
    window.__dogscRenderFrame = function(t, dur, p) {
      var card = document.getElementById('card');
      var label = document.getElementById('label');
      var num = document.getElementById('num');
      var accent = (p && p.accentColor) || '#52c41a';
      card.style.borderColor = accent;
      num.style.color = accent;
      label.textContent = (p && p.title) || '实时指标';
      var from = Number((p && p.valueFrom) ?? 0);
      var to = Number((p && p.valueTo) ?? 100);
      var unit = (p && p.unit) || '%';
      var progress = Math.min(1, Math.max(0, t / Math.max(0.2, dur * 0.75)));
      var eased = 1 - Math.pow(1 - progress, 3);
      var val = from + (to - from) * eased;
      num.textContent = val.toFixed(0) + unit;
      var scale = 0.85 + 0.15 * Math.min(1, t / 0.25);
      card.style.transform = 'scale(' + scale.toFixed(3) + ')';
    };
  </script></body></html>`,

  calloutCard: `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Microsoft YaHei",sans-serif;display:flex;align-items:center;justify-content:center;}
    #box{padding:14px 20px;border-radius:14px;background:linear-gradient(135deg,rgba(24,28,40,0.92),rgba(36,44,62,0.92));border:2px solid #fa8c16;color:#fff;max-width:92%;}
    #h{font-size:20px;font-weight:700;}
    #b{font-size:14px;opacity:0.86;margin-top:6px;}
  </style></head><body><div id="box"><div id="h"></div><div id="b"></div></div>
  <script>
    window.__dogscRenderFrame = function(t, dur, p) {
      var box = document.getElementById('box');
      box.style.borderColor = (p && p.accentColor) || '#fa8c16';
      document.getElementById('h').textContent = (p && p.title) || '操作提示';
      document.getElementById('b').textContent = (p && p.subtitle) || '支持参数编辑与离线逐帧导出';
      var pIn = Math.min(1, Math.max(0, t / 0.3));
      var pOut = Math.min(1, Math.max(0, (dur - t) / 0.25));
      var a = Math.min(pIn, pOut);
      box.style.opacity = String(a.toFixed(3));
      box.style.transform = 'translateY(' + ((1 - a) * 18).toFixed(2) + 'px)';
    };
  </script></body></html>`,
}

export function sanitizeVisualEffectsConfig(raw?: Partial<VisualEffectsConfig> | null): VisualEffectsConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      deviceFrame: { ...DEFAULT_DEVICE_FRAME },
      privacyMasks: [],
      spotlights: [],
      annotations: [],
      textOverlays: [],
      htmlMotions: [],
      clipTransitions: [],
    }
  }
  const df = raw.deviceFrame
  const validPreset = (p: unknown): DeviceFramePreset =>
    p === 'desktopMonitor' || p === 'laptopPro' || p === 'phonePortrait' || p === 'phoneDark'
      ? p
      : 'none'
  return {
    deviceFrame: {
      preset: validPreset(df?.preset),
      bezelColor: typeof df?.bezelColor === 'string' && df.bezelColor ? df.bezelColor : DEFAULT_DEVICE_FRAME.bezelColor,
      showCameraDot: typeof df?.showCameraDot === 'boolean' ? df.showCameraDot : true,
      showStand: typeof df?.showStand === 'boolean' ? df.showStand : true,
    },
    privacyMasks: Array.isArray(raw.privacyMasks) ? raw.privacyMasks : [],
    spotlights: Array.isArray(raw.spotlights) ? raw.spotlights : [],
    annotations: Array.isArray(raw.annotations) ? raw.annotations : [],
    textOverlays: Array.isArray(raw.textOverlays) ? raw.textOverlays : [],
    htmlMotions: Array.isArray(raw.htmlMotions) ? raw.htmlMotions : [],
    clipTransitions: Array.isArray(raw.clipTransitions) ? raw.clipTransitions : [],
  }
}

export function hasActiveVisualEffects(cfg?: VisualEffectsConfig | null): boolean {
  if (!cfg) return false
  if (cfg.deviceFrame.preset !== 'none') return true
  if (cfg.privacyMasks.some(m => m.enabled)) return true
  if (cfg.spotlights.some(s => s.enabled)) return true
  if (cfg.annotations.some(a => a.enabled)) return true
  if (cfg.textOverlays.some(t => t.enabled && t.text.trim().length > 0)) return true
  if (cfg.htmlMotions.some(h => h.enabled)) return true
  if (cfg.clipTransitions.some(tr => tr.type !== 'none' && tr.duration > 0.01)) return true
  return false
}
