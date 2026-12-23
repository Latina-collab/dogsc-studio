/**
 * DogSC Windows — 录制期全局真实鼠标轨迹与点击采集器（B1）
 *
 * 设计要点：
 *   1. 仅在录制期间运行，停止后立即终止采样进程释放所有系统资源。
 *   2. 通过轻量单进程 PowerShell + Win32 user32.dll（GetCursorPos + GetAsyncKeyState）
 *      以 ~60Hz 采样真实物理像素坐标与左右键按下/抬起事件，零第三方原生依赖。
 *   3. 支持 100%/125%/150%/200% DPI 缩放边界换算与窗口移动实时更新目标矩形，
 *      所有事件统一使用录制有效时钟（自动扣除暂停区间）。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { screen } from 'electron'
import type { CapturedPointerEvent, CaptureRegionRect } from '../capture-types'

export interface PointerTargetBounds {
  /** 被采集画面的物理像素矩形（支持窗口移动时动态更新） */
  physicalX: number
  physicalY: number
  physicalWidth: number
  physicalHeight: number
  dpiScale: number
  /** R09/B1：窗口采集模式下的目标 Win32 HWND，开启后自动按客户区实时更新边界 */
  targetWindowHwnd?: number
}

/** R09/B1：从 Electron desktopCapturer 的 window:<hwnd>:0 标识中提取 Win32 窗口句柄。 */
export function extractHwndFromWindowSourceId(sourceId?: string | null): number | null {
  if (!sourceId || typeof sourceId !== 'string') return null
  const m = sourceId.match(/^window:(\d+):/i)
  if (!m) return null
  const hwnd = Number(m[1])
  return Number.isSafeInteger(hwnd) && hwnd > 0 ? hwnd : null
}

/**
 * 纯函数：把物理屏幕像素坐标归一化到目标采集区域 `[0, 1]`（供跨 DPI 自动化测试直接复验）。
 */
export function mapPhysicalCursorToNormalized(
  rawX: number,
  rawY: number,
  bounds: PointerTargetBounds
): { x: number; y: number; inside: boolean } {
  const w = Math.max(1, bounds.physicalWidth)
  const h = Math.max(1, bounds.physicalHeight)
  const nx = (rawX - bounds.physicalX) / w
  const ny = (rawY - bounds.physicalY) / h
  const inside = nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1
  return {
    x: Math.min(1, Math.max(0, Number(nx.toFixed(6)))),
    y: Math.min(1, Math.max(0, Number(ny.toFixed(6)))),
    inside,
  }
}

/** R09/B1：窗口采集模式实时客户区坐标映射（覆盖窗口移动、缩放、跨屏、DPI 100%/125%/150% 及指针离开）。 */
export function mapWindowCursorSample(
  rawX: number,
  rawY: number,
  clientRect: PointerTargetBounds
): { x: number; y: number; inside: boolean; dpiScale: number } {
  const mapped = mapPhysicalCursorToNormalized(rawX, rawY, clientRect)
  return {
    ...mapped,
    dpiScale: clientRect.dpiScale > 0 ? clientRect.dpiScale : 1,
  }
}

/** 根据显示器逻辑边界与 DPI 缩放比计算物理选区边界（偶像素对齐，防越界）。 */
export function buildRegionPhysicalBounds(
  logicalRect: { x: number; y: number; width: number; height: number },
  display: { id: string; scaleFactor: number; bounds: { x: number; y: number; width: number; height: number } }
): CaptureRegionRect {
  const scale = display.scaleFactor > 0 ? display.scaleFactor : 1
  const clampedX = Math.max(display.bounds.x, Math.min(logicalRect.x, display.bounds.x + display.bounds.width - 16))
  const clampedY = Math.max(display.bounds.y, Math.min(logicalRect.y, display.bounds.y + display.bounds.height - 16))
  const maxW = display.bounds.x + display.bounds.width - clampedX
  const maxH = display.bounds.y + display.bounds.height - clampedY
  const clampedW = Math.max(16, Math.min(logicalRect.width, maxW))
  const clampedH = Math.max(16, Math.min(logicalRect.height, maxH))

  const physX = Math.round((clampedX - display.bounds.x) * scale)
  const physY = Math.round((clampedY - display.bounds.y) * scale)
  const physW = Math.max(16, Math.floor((clampedW * scale) / 2) * 2)
  const physH = Math.max(16, Math.floor((clampedH * scale) / 2) * 2)

  return {
    x: Math.round(clampedX),
    y: Math.round(clampedY),
    width: Math.round(clampedW),
    height: Math.round(clampedH),
    displayId: display.id,
    scaleFactor: scale,
    displayBounds: { ...display.bounds },
    physicalX: physX,
    physicalY: physY,
    physicalWidth: physW,
    physicalHeight: physH,
  }
}

const PS_POLL_SCRIPT = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DogscCursorHook {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);
}
"@
try {
  [DogscCursorHook]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null
} catch {
  try { [DogscCursorHook]::SetProcessDPIAware() | Out-Null } catch {}
}
$targetHwndVal = [Int64]0
if ($env:DOGSC_TARGET_HWND) { [Int64]::TryParse($env:DOGSC_TARGET_HWND, [ref]$targetHwndVal) | Out-Null }
$targetHwnd = [IntPtr]$targetHwndVal
$pt = New-Object DogscCursorHook+POINT
$rc = New-Object DogscCursorHook+RECT
$tl = New-Object DogscCursorHook+POINT
while ($true) {
  [DogscCursorHook]::GetCursorPos([ref]$pt) | Out-Null
  $l = ([DogscCursorHook]::GetAsyncKeyState(0x01) -band 0x8000) -ne 0
  $r = ([DogscCursorHook]::GetAsyncKeyState(0x02) -band 0x8000) -ne 0
  if ($targetHwndVal -gt 0 -and [DogscCursorHook]::IsWindow($targetHwnd)) {
    if ([DogscCursorHook]::GetClientRect($targetHwnd, [ref]$rc)) {
      $tl.X = 0; $tl.Y = 0
      [DogscCursorHook]::ClientToScreen($targetHwnd, [ref]$tl) | Out-Null
      $w = [Math]::Max(0, $rc.Right - $rc.Left)
      $h = [Math]::Max(0, $rc.Bottom - $rc.Top)
      $dpi = 96
      try { $d = [DogscCursorHook]::GetDpiForWindow($targetHwnd); if ($d -ge 48) { $dpi = $d } } catch {}
      [Console]::WriteLine("$($pt.X),$($pt.Y),$([int]$l),$([int]$r),$($tl.X),$($tl.Y),$w,$h,$dpi")
    } else {
      [Console]::WriteLine("$($pt.X),$($pt.Y),$([int]$l),$([int]$r)")
    }
  } else {
    [Console]::WriteLine("$($pt.X),$($pt.Y),$([int]$l),$([int]$r)")
  }
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 16
}
`

export class PointerCaptureController {
  private proc: ChildProcess | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private psLive = false
  private events: CapturedPointerEvent[] = []
  private bounds: PointerTargetBounds = {
    physicalX: 0,
    physicalY: 0,
    physicalWidth: 1920,
    physicalHeight: 1080,
    dpiScale: 1,
  }
  private startedAtMs = 0
  private pausedAtMs: number | null = null
  private pausedAccumMs = 0
  private lastX = -1
  private lastY = -1
  private lastEmitMs = 0
  private lastLeft = false
  private lastRight = false
  private active = false

  start(bounds: PointerTargetBounds, startTimeMs = Date.now()): void {
    this.stop()
    this.bounds = { ...bounds }
    this.events = []
    this.startedAtMs = startTimeMs
    this.pausedAtMs = null
    this.pausedAccumMs = 0
    this.lastX = -1
    this.lastY = -1
    this.lastEmitMs = 0
    this.lastLeft = false
    this.lastRight = false
    this.psLive = false
    this.active = true

    // 零延迟内置 Electron 物理光标轮询（在 PowerShell 编译 Win32 按键钩子前即刻生效，防止录制前 500ms 漏轨）
    const sampleViaElectron = () => {
      if (!this.active || this.pausedAtMs !== null || this.psLive) return
      try {
        const dip = screen.getCursorScreenPoint()
        const phys = typeof screen.dipToScreenPoint === 'function' ? screen.dipToScreenPoint(dip) : dip
        this.ingestSample(phys.x, phys.y, this.lastLeft, this.lastRight, Date.now())
      } catch {
        // 非 Electron 环境下忽略
      }
    }
    sampleViaElectron()
    this.pollTimer = setInterval(sampleViaElectron, 20)

    try {
      const encoded = Buffer.from(PS_POLL_SCRIPT, 'utf16le').toString('base64')
      const psEnv: NodeJS.ProcessEnv = { ...process.env }
      if (this.bounds.targetWindowHwnd && this.bounds.targetWindowHwnd > 0) {
        psEnv.DOGSC_TARGET_HWND = String(this.bounds.targetWindowHwnd)
      } else {
        delete psEnv.DOGSC_TARGET_HWND
      }
      const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        windowsHide: true,
        env: psEnv,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      this.proc = proc
      let buf = ''
      proc.stdout?.on('data', (chunk: Buffer) => {
        if (!this.active) return
        this.psLive = true
        buf += chunk.toString('utf8')
        const lines = buf.split(/\r?\n/)
        buf = lines.pop() ?? ''
        for (const line of lines) {
          this.ingestRawSample(line.trim(), Date.now())
        }
      })
      proc.on('error', () => {
        this.proc = null
      })
    } catch {
      this.proc = null
    }
  }

  /** 窗口移动或 DPI 变化时动态更新采集目标物理边界。 */
  updateBounds(bounds: PointerTargetBounds): void {
    this.bounds = { ...this.bounds, ...bounds }
  }

  getCurrentBounds(): PointerTargetBounds {
    return { ...this.bounds }
  }

  pause(nowMs = Date.now()): void {
    if (!this.active || this.pausedAtMs !== null) return
    this.pausedAtMs = nowMs
  }

  resume(nowMs = Date.now()): void {
    if (!this.active || this.pausedAtMs === null) return
    this.pausedAccumMs += Math.max(0, nowMs - this.pausedAtMs)
    this.pausedAtMs = null
  }

  /** 也可供自动化测试直接注入可控物理坐标与按键样本。 */
  ingestSample(rawX: number, rawY: number, leftDown: boolean, rightDown: boolean, nowMs = Date.now()): void {
    if (!this.active || this.pausedAtMs !== null) return
    const t = Math.max(0, (nowMs - this.startedAtMs - this.pausedAccumMs) / 1000)
    const mapped = mapPhysicalCursorToNormalized(rawX, rawY, this.bounds)

    const moved = Math.abs(rawX - this.lastX) >= 1 || Math.abs(rawY - this.lastY) >= 1
    const heartbeat = nowMs - this.lastEmitMs >= 100
    if (moved || heartbeat) {
      this.events.push({
        time: Number(t.toFixed(4)),
        x: mapped.x,
        y: mapped.y,
        kind: 'move',
        rawX,
        rawY,
        dpiScale: this.bounds.dpiScale,
        inside: mapped.inside,
      })
      this.lastX = rawX
      this.lastY = rawY
      this.lastEmitMs = nowMs
    }
    if (leftDown !== this.lastLeft) {
      this.events.push({
        time: Number(t.toFixed(4)),
        x: mapped.x,
        y: mapped.y,
        kind: leftDown ? 'leftDown' : 'leftUp',
        rawX,
        rawY,
        dpiScale: this.bounds.dpiScale,
        inside: mapped.inside,
      })
      this.lastLeft = leftDown
    }
    if (rightDown !== this.lastRight) {
      this.events.push({
        time: Number(t.toFixed(4)),
        x: mapped.x,
        y: mapped.y,
        kind: rightDown ? 'rightDown' : 'rightUp',
        rawX,
        rawY,
        dpiScale: this.bounds.dpiScale,
        inside: mapped.inside,
      })
      this.lastRight = rightDown
    }
  }

  private ingestRawSample(line: string, nowMs: number): void {
    if (!line) return
    const parts = line.split(',')
    if (parts.length !== 4 && parts.length !== 9) return
    const x = Number(parts[0])
    const y = Number(parts[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (parts.length === 9) {
      const wx = Number(parts[4])
      const wy = Number(parts[5])
      const ww = Number(parts[6])
      const wh = Number(parts[7])
      const wdpi = Number(parts[8])
      if (Number.isFinite(wx) && Number.isFinite(wy) && Number.isFinite(ww) && Number.isFinite(wh) && ww >= 16 && wh >= 16) {
        this.bounds = {
          ...this.bounds,
          physicalX: wx,
          physicalY: wy,
          physicalWidth: ww,
          physicalHeight: wh,
          dpiScale: Number.isFinite(wdpi) && wdpi >= 48 ? Number((wdpi / 96).toFixed(4)) : this.bounds.dpiScale,
        }
      }
    }
    this.ingestSample(x, y, parts[2] === '1', parts[3] === '1', nowMs)
  }

  getActiveElapsedSeconds(nowMs = Date.now()): number {
    if (!this.active) return 0
    const effectiveNow = this.pausedAtMs ?? nowMs
    return Math.max(0, (effectiveNow - this.startedAtMs - this.pausedAccumMs) / 1000)
  }

  stop(): CapturedPointerEvent[] {
    this.active = false
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.proc) {
      try { this.proc.kill('SIGKILL') } catch { /* ignore */ }
      this.proc = null
    }
    return [...this.events]
  }
}

export const pointerCaptureController = new PointerCaptureController()
