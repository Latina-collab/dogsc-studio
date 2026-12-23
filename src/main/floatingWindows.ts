/**
 * DogSC Windows — 区域选框（A1）、防捕获悬浮提词器（A6）、防捕获悬浮控制栏（A7）与全局录制快捷键（A8）。
 *
 * 关键 Windows 特性：
 *   调用 `BrowserWindow.setContentProtection(true)`（底层 Win32 SetWindowDisplayAffinity
 *   WDA_EXCLUDEFROMCAPTURE），在 Windows 10 2004+ / Windows 11 上从系统合成层直接让
 *   提词器与录制控制栏对所有录屏 API（WGC / DXGI Desktop Duplication / GDI）完全隐身。
 */
import { BrowserWindow, globalShortcut, ipcMain, screen } from 'electron'
import type {
  CaptureRegionRect,
  GlobalRecordingHotkeys,
  TeleprompterSettings,
} from '../capture-types'
import { buildRegionPhysicalBounds } from './pointerCapture'

let regionWindow: BrowserWindow | null = null
let teleprompterWindow: BrowserWindow | null = null
let floatingBarWindow: BrowserWindow | null = null
let registeredAccelerators: string[] = []

function encodeInlineHtml(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/** A1：打开跨屏幕透明区域选框覆盖窗，用户拖框确定后返回跨 DPI 精准物理选区。 */
export function openRegionSelectorWindow(): Promise<CaptureRegionRect | null> {
  if (regionWindow && !regionWindow.isDestroyed()) {
    regionWindow.focus()
    return Promise.resolve(null)
  }

  return new Promise(resolve => {
    const displays = screen.getAllDisplays()
    const minX = Math.min(...displays.map(d => d.bounds.x))
    const minY = Math.min(...displays.map(d => d.bounds.y))
    const maxX = Math.max(...displays.map(d => d.bounds.x + d.bounds.width))
    const maxY = Math.max(...displays.map(d => d.bounds.y + d.bounds.height))

    let settled = false
    const finish = (rect: CaptureRegionRect | null) => {
      if (settled) return
      settled = true
      ipcMain.removeAllListeners('dogsc-region:done')
      ipcMain.removeAllListeners('dogsc-region:cancel')
      if (regionWindow && !regionWindow.isDestroyed()) {
        regionWindow.close()
      }
      regionWindow = null
      resolve(rect)
    }

    regionWindow = new BrowserWindow({
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      fullscreenable: false,
      hasShadow: false,
      webPreferences: {
        contextIsolation: false,
        nodeIntegration: true,
      },
    })
    regionWindow.setContentProtection(true)
    regionWindow.setAlwaysOnTop(true, 'screen-saver')

    ipcMain.once('dogsc-region:done', (_e, raw: { x: number; y: number; width: number; height: number }) => {
      const logical = {
        x: minX + raw.x,
        y: minY + raw.y,
        width: raw.width,
        height: raw.height,
      }
      const disp = screen.getDisplayMatching({
        x: Math.round(logical.x),
        y: Math.round(logical.y),
        width: Math.max(1, Math.round(logical.width)),
        height: Math.max(1, Math.round(logical.height)),
      })
      finish(
        buildRegionPhysicalBounds(logical, {
          id: String(disp.id),
          scaleFactor: disp.scaleFactor,
          bounds: disp.bounds,
        })
      )
    })
    ipcMain.once('dogsc-region:cancel', () => finish(null))
    regionWindow.on('closed', () => finish(null))

    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;cursor:crosshair;background:rgba(0,0,0,0.28);user-select:none;font-family:"Microsoft YaHei UI",sans-serif}
      #hint{position:fixed;top:24px;left:50%;transform:translateX(-50%);background:rgba(18,18,22,0.88);color:#fff;padding:8px 16px;border-radius:20px;font-size:13px;pointer-events:none;border:1px solid rgba(255,255,255,0.16)}
      #box{position:fixed;display:none;border:2px solid #1677ff;background:rgba(22,119,255,0.14);box-shadow:0 0 0 9999px rgba(0,0,0,0.32)}
      #dim{position:fixed;display:none;background:#1677ff;color:#fff;font-size:12px;padding:2px 8px;border-radius:4px;pointer-events:none}
    </style></head><body>
      <div id="hint">按住鼠标左键拖拽选择录屏区域 · 松开确认 · 按 ESC 取消</div>
      <div id="box"></div><div id="dim"></div>
      <script>
        const { ipcRenderer } = require('electron')
        let down = null
        const box = document.getElementById('box')
        const dim = document.getElementById('dim')
        window.addEventListener('keydown', e => { if (e.key === 'Escape') ipcRenderer.send('dogsc-region:cancel') })
        window.addEventListener('mousedown', e => {
          if (e.button !== 0) return
          down = { x: e.clientX, y: e.clientY }
          box.style.display = 'block'; dim.style.display = 'block'
        })
        window.addEventListener('mousemove', e => {
          if (!down) return
          const x = Math.min(down.x, e.clientX), y = Math.min(down.y, e.clientY)
          const w = Math.abs(e.clientX - down.x), h = Math.abs(e.clientY - down.y)
          box.style.left = x + 'px'; box.style.top = y + 'px'; box.style.width = w + 'px'; box.style.height = h + 'px'
          dim.style.left = x + 'px'; dim.style.top = Math.max(4, y - 24) + 'px'
          dim.textContent = Math.round(w) + ' × ' + Math.round(h) + ' (逻辑像素)'
        })
        window.addEventListener('mouseup', e => {
          if (!down) return
          const x = Math.min(down.x, e.clientX), y = Math.min(down.y, e.clientY)
          const w = Math.abs(e.clientX - down.x), h = Math.abs(e.clientY - down.y)
          down = null
          if (w < 24 || h < 24) { ipcRenderer.send('dogsc-region:cancel'); return }
          ipcRenderer.send('dogsc-region:done', { x, y, width: w, height: h })
        })
      </script>
    </body></html>`
    void regionWindow.loadURL(encodeInlineHtml(html))
  })
}

/** A6：打开防录屏捕获的悬浮提词器窗口。 */
export function openTeleprompterWindow(settings: TeleprompterSettings): { opened: boolean; contentProtected: boolean } {
  if (teleprompterWindow && !teleprompterWindow.isDestroyed()) {
    teleprompterWindow.setAlwaysOnTop(settings.alwaysOnTop, 'screen-saver')
    teleprompterWindow.setContentProtection(true)
    teleprompterWindow.webContents
      .executeJavaScript(`window.__updateTeleprompter && window.__updateTeleprompter(${JSON.stringify(settings)})`)
      .catch(() => undefined)
    teleprompterWindow.show()
    return { opened: true, contentProtected: true }
  }

  const primary = screen.getPrimaryDisplay().workArea
  teleprompterWindow = new BrowserWindow({
    width: 560,
    height: 240,
    x: Math.round(primary.x + (primary.width - 560) / 2),
    y: primary.y + 24,
    frame: false,
    transparent: false,
    backgroundColor: '#141418',
    alwaysOnTop: settings.alwaysOnTop,
    skipTaskbar: false,
    resizable: true,
    title: 'DogSC 悬浮提词器（录屏自动隐藏）',
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: false,
    },
  })
  // 核心：防录屏捕获（WDA_EXCLUDEFROMCAPTURE），整屏与区域录制均不出现提词器文字
  teleprompterWindow.setContentProtection(true)
  teleprompterWindow.setOpacity(Math.min(1, Math.max(0.45, settings.opacity || 0.9)))
  teleprompterWindow.on('closed', () => {
    teleprompterWindow = null
  })

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;height:100%;background:#141418;color:#f5f5f5;font-family:"Microsoft YaHei UI",sans-serif;overflow:hidden;display:flex;flex-direction:column}
    #bar{-webkit-app-region:drag;height:36px;padding:0 12px;background:#1f1f26;border-bottom:1px solid #2e2e38;display:flex;align-items:center;justify-content:space-between;font-size:12px}
    #bar button,#bar input{-webkit-app-region:no-drag}
    button{background:#2d2d3a;color:#fff;border:1px solid #444;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:12px}
    button:hover{background:#3c3c4f}
    #scroll{flex:1;overflow-y:auto;padding:18px 22px;line-height:1.75;white-space:pre-wrap}
  </style></head><body>
    <div id="bar">
      <span>提词器（录屏不可见）</span>
      <div style="display:flex;gap:8px;align-items:center">
        <button id="toggle">暂停</button>
        <label>速度 <input id="spd" type="range" min="10" max="160" style="width:70px;vertical-align:middle"/></label>
        <button id="topBtn">重置顶部</button>
        <button id="closeBtn">关闭</button>
      </div>
    </div>
    <div id="scroll"></div>
    <script>
      let state = ${JSON.stringify(settings)}
      const sc = document.getElementById('scroll')
      const btn = document.getElementById('toggle')
      const spd = document.getElementById('spd')
      function apply(s) {
        state = Object.assign({}, state, s)
        sc.textContent = state.text || '请在录制面板载入提词文稿…'
        sc.style.fontSize = (state.fontSize || 24) + 'px'
        spd.value = String(state.speedPxPerSec || 40)
        btn.textContent = state.paused ? '继续' : '暂停'
      }
      window.__updateTeleprompter = apply
      apply(state)
      btn.onclick = () => { state.paused = !state.paused; btn.textContent = state.paused ? '继续' : '暂停' }
      spd.oninput = () => { state.speedPxPerSec = Number(spd.value) }
      document.getElementById('topBtn').onclick = () => { sc.scrollTop = 0 }
      document.getElementById('closeBtn').onclick = () => window.close()
      let last = performance.now()
      function loop(now) {
        const dt = (now - last) / 1000; last = now
        if (!state.paused) sc.scrollTop += (state.speedPxPerSec || 40) * dt
        requestAnimationFrame(loop)
      }
      requestAnimationFrame(loop)
    </script>
  </body></html>`
  void teleprompterWindow.loadURL(encodeInlineHtml(html))
  return { opened: true, contentProtected: true }
}

export function closeTeleprompterWindow(): void {
  if (teleprompterWindow && !teleprompterWindow.isDestroyed()) {
    teleprompterWindow.close()
  }
  teleprompterWindow = null
}

/** A7：打开防录屏捕获的悬浮录制控制栏（实时显示有效时长，暂停不计入，支持暂停/继续/标记/停止）。 */
export function openFloatingControlWindow(callbacks: {
  onTogglePause: () => void
  onAddMarker: () => void
  onStop: () => void
}): { opened: boolean; contentProtected: boolean } {
  closeFloatingControlWindow()
  const primary = screen.getPrimaryDisplay().workArea
  floatingBarWindow = new BrowserWindow({
    width: 390,
    height: 52,
    x: Math.round(primary.x + (primary.width - 390) / 2),
    y: primary.y + primary.height - 68,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: true,
    title: 'DogSC 录制控制栏',
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: true,
    },
  })
  floatingBarWindow.setContentProtection(true)
  floatingBarWindow.setAlwaysOnTop(true, 'screen-saver')

  const onAction = (_e: unknown, action: string) => {
    if (action === 'pause') callbacks.onTogglePause()
    else if (action === 'marker') callbacks.onAddMarker()
    else if (action === 'stop') callbacks.onStop()
  }
  ipcMain.on('dogsc-floatbar:action', onAction)
  floatingBarWindow.on('closed', () => {
    ipcMain.removeListener('dogsc-floatbar:action', onAction)
    floatingBarWindow = null
  })

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:transparent;overflow:hidden;font-family:"Microsoft YaHei UI",sans-serif}
    #pill{-webkit-app-region:drag;height:44px;margin:4px;padding:0 14px;border-radius:22px;background:rgba(20,20,26,0.92);border:1px solid rgba(255,255,255,0.16);color:#fff;display:flex;align-items:center;gap:10px;font-size:13px}
    #dot{width:10px;height:10px;border-radius:50%;background:#ff4d4f;flex-shrink:0}
    #dot.paused{background:#faad14}
    #time{font-variant-numeric:tabular-nums;min-width:56px;font-weight:600}
    button{-webkit-app-region:no-drag;border:none;border-radius:14px;padding:4px 10px;font-size:12px;cursor:pointer;color:#fff;background:#30303d}
    button:hover{background:#434357}
    #stopBtn{background:#ff4d4f}
  </style></head><body>
    <div id="pill">
      <div id="dot"></div>
      <span id="time">00:00</span>
      <button id="pauseBtn">暂停</button>
      <button id="markBtn">打标记</button>
      <button id="stopBtn">停止</button>
    </div>
    <script>
      const { ipcRenderer } = require('electron')
      document.getElementById('pauseBtn').onclick = () => ipcRenderer.send('dogsc-floatbar:action', 'pause')
      document.getElementById('markBtn').onclick = () => ipcRenderer.send('dogsc-floatbar:action', 'marker')
      document.getElementById('stopBtn').onclick = () => ipcRenderer.send('dogsc-floatbar:action', 'stop')
      window.__updateBar = (s) => {
        const mm = String(Math.floor(s.activeSeconds / 60)).padStart(2, '0')
        const ss = String(Math.floor(s.activeSeconds % 60)).padStart(2, '0')
        document.getElementById('time').textContent = mm + ':' + ss
        document.getElementById('dot').className = s.paused ? 'paused' : ''
        document.getElementById('pauseBtn').textContent = s.paused ? '继续' : '暂停'
      }
    </script>
  </body></html>`
  void floatingBarWindow.loadURL(encodeInlineHtml(html))
  return { opened: true, contentProtected: true }
}

export function updateFloatingControlState(activeSeconds: number, paused: boolean): void {
  if (!floatingBarWindow || floatingBarWindow.isDestroyed()) return
  floatingBarWindow.webContents
    .executeJavaScript(`window.__updateBar && window.__updateBar(${JSON.stringify({ activeSeconds, paused })})`)
    .catch(() => undefined)
}

export function closeFloatingControlWindow(): void {
  if (floatingBarWindow && !floatingBarWindow.isDestroyed()) {
    floatingBarWindow.close()
  }
  floatingBarWindow = null
}

/** A8：注册全局录制快捷键（失焦可用），返回各快捷键注册成功状态。 */
export function registerRecordingHotkeys(
  hotkeys: GlobalRecordingHotkeys,
  callbacks: {
    onToggleRecord: () => void
    onTogglePause: () => void
    onAddMarker: () => void
  }
): { toggleRecord: boolean; togglePause: boolean; addMarker: boolean } {
  unregisterRecordingHotkeys()
  const tryReg = (accel: string, fn: () => void): boolean => {
    if (!accel || !accel.trim()) return false
    try {
      const ok = globalShortcut.register(accel.trim(), fn)
      if (ok) registeredAccelerators.push(accel.trim())
      return ok
    } catch {
      return false
    }
  }
  return {
    toggleRecord: tryReg(hotkeys.toggleRecord, callbacks.onToggleRecord),
    togglePause: tryReg(hotkeys.togglePause, callbacks.onTogglePause),
    addMarker: tryReg(hotkeys.addMarker, callbacks.onAddMarker),
  }
}

export function unregisterRecordingHotkeys(): void {
  for (const acc of registeredAccelerators) {
    try {
      globalShortcut.unregister(acc)
    } catch {
      // ignore
    }
  }
  registeredAccelerators = []
}

export function getFloatingWindowDiagnostics(): {
  teleprompterOpen: boolean
  floatingBarOpen: boolean
  registeredHotkeys: string[]
} {
  return {
    teleprompterOpen: Boolean(teleprompterWindow && !teleprompterWindow.isDestroyed()),
    floatingBarOpen: Boolean(floatingBarWindow && !floatingBarWindow.isDestroyed()),
    registeredHotkeys: [...registeredAccelerators],
  }
}
