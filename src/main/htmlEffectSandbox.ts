/**
 * DogSC Windows — 受限沙箱 HTML 动效离屏逐帧渲染器（C10）。
 *
 * 安全隔离契约：
 *   1. 使用独立隐藏离屏 BrowserWindow + 独立 session partition（`dogsc-html-sandbox`）；
 *   2. 严格配置 `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`、无 preload；
 *   3. 通过 `webRequest.onBeforeRequest` 拦截一切外部网络（http/https/ws/wss）与本机文件（file://）访问，仅放行 `data:text/html`；
 *   4. 通过严格 CSP 禁止外部脚本/资源加载，绝不允许获得任意本机文件或系统命令权限；
 *   5. 通过确定性时钟 `window.__dogscRenderFrame(localTime, duration, params)` 渲染，拖动时间线与离线逐帧导出可 100% 复现同一帧。
 */
import crypto from 'node:crypto'
import { BrowserWindow, session } from 'electron'

const SANDBOX_PARTITION = 'dogsc-html-sandbox'
let sandboxWin: BrowserWindow | null = null
let sandboxSessionConfigured = false
let loadedHtmlHash = ''
let currentWidth = 0
let currentHeight = 0

/** 渲染帧缓存（LRU 上限 120 帧），避免反复拖动时间线或相同静止参数重复截屏。 */
const frameCache = new Map<string, string>()
const MAX_CACHE_ENTRIES = 120

/** 串行渲染队列，防止并发调用导致同一隐藏窗口竞态。 */
let renderQueue: Promise<unknown> = Promise.resolve()

function ensureSandboxSession(): Electron.Session {
  const sess = session.fromPartition(SANDBOX_PARTITION, { cache: false })
  if (!sandboxSessionConfigured) {
    sandboxSessionConfigured = true
    sess.webRequest.onBeforeRequest((details, callback) => {
      const url = details.url || ''
      if (url.startsWith('data:text/html') || url === 'about:blank') {
        callback({ cancel: false })
        return
      }
      // 严禁 HTML 动效访问任何网络地址、本机 file://、dogsc-media:// 或其他协议
      callback({ cancel: true })
    })
    sess.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false)
    })
  }
  return sess
}

function injectStrictCsp(rawHtml: string): string {
  const cspMeta =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:; connect-src \'none\'; media-src \'none\'; frame-src \'none\';">'
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head([^>]*)>/i, `<head$1>${cspMeta}`)
  }
  return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}</head><body>${rawHtml}</body></html>`
}

async function ensureSandboxWindow(width: number, height: number): Promise<BrowserWindow> {
  const sess = ensureSandboxSession()
  const w = Math.max(64, Math.min(1920, Math.round(width)))
  const h = Math.max(32, Math.min(1080, Math.round(height)))

  if (!sandboxWin || sandboxWin.isDestroyed()) {
    sandboxWin = new BrowserWindow({
      width: w,
      height: h,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      skipTaskbar: true,
      focusable: false,
      backgroundColor: '#00000000',
      webPreferences: {
        session: sess,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        javascript: true,
        backgroundThrottling: false,
      },
    })
    currentWidth = w
    currentHeight = h
    loadedHtmlHash = ''
  } else if (currentWidth !== w || currentHeight !== h) {
    sandboxWin.setContentSize(w, h)
    currentWidth = w
    currentHeight = h
  }
  return sandboxWin
}

export interface RenderHtmlEffectRequest {
  html: string
  width: number
  height: number
  localTime: number
  duration: number
  params: Record<string, unknown>
}

export interface RenderHtmlEffectResponse {
  ok: boolean
  dataUrl?: string
  width: number
  height: number
  cached?: boolean
  error?: string
}

async function renderHtmlEffectFrameInternal(
  req: RenderHtmlEffectRequest
): Promise<RenderHtmlEffectResponse> {
  const w = Math.max(64, Math.min(1920, Math.round(req.width || 640)))
  const h = Math.max(32, Math.min(1080, Math.round(req.height || 180)))
  const quantizedT = Math.round(Math.max(0, req.localTime) * 60) / 60
  const htmlHash = crypto.createHash('sha1').update(req.html || '').digest('hex')
  const cacheKey = `${htmlHash}:${w}x${h}:${quantizedT.toFixed(4)}:${req.duration.toFixed(3)}:${JSON.stringify(req.params ?? {})}`

  const hit = frameCache.get(cacheKey)
  if (hit) {
    return { ok: true, dataUrl: hit, width: w, height: h, cached: true }
  }

  try {
    const win = await ensureSandboxWindow(w, h)
    if (loadedHtmlHash !== htmlHash) {
      const safeHtml = injectStrictCsp(req.html || '')
      const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(safeHtml)}`
      await win.loadURL(dataUrl)
      loadedHtmlHash = htmlHash
    }

    await win.webContents.executeJavaScript(
      `(() => {
        if (typeof window.__dogscRenderFrame === 'function') {
          window.__dogscRenderFrame(${Number(quantizedT)}, ${Number(Math.max(0.05, req.duration))}, ${JSON.stringify(req.params ?? {})});
        }
        return true;
      })()`,
      false
    )
    // 等待浏览器合成一帧排版结果
    await new Promise(r => setTimeout(r, 12))
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h })
    const pngDataUrl = image.toDataURL()

    frameCache.set(cacheKey, pngDataUrl)
    if (frameCache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = frameCache.keys().next().value
      if (oldestKey) frameCache.delete(oldestKey)
    }

    return { ok: true, dataUrl: pngDataUrl, width: w, height: h, cached: false }
  } catch (err) {
    return {
      ok: false,
      width: w,
      height: h,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function renderHtmlEffectFrame(
  req: RenderHtmlEffectRequest
): Promise<RenderHtmlEffectResponse> {
  const next = renderQueue.then(() => renderHtmlEffectFrameInternal(req))
  renderQueue = next.catch(() => undefined)
  return next
}

export interface HtmlSandboxSecurityAudit {
  hasRequire: boolean
  hasProcess: boolean
  hasDogscBridge: boolean
  httpFetchBlocked: boolean
  fileFetchBlocked: boolean
  allIsolated: boolean
}

/** 运行受限沙箱真实安全测试：验证沙箱内无法访问 Node/IPC/网络/本机文件。 */
export function testHtmlSandboxSecurity(): Promise<HtmlSandboxSecurityAudit> {
  const next = renderQueue.then(async (): Promise<HtmlSandboxSecurityAudit> => {
    const win = await ensureSandboxWindow(320, 120)
    const probeHtml = injectStrictCsp('<!doctype html><html><head><meta charset="utf-8"></head><body>sandbox</body></html>')
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(probeHtml)}`)
    loadedHtmlHash = ''
    const res = (await win.webContents.executeJavaScript(
      `(async () => {
        const hasRequire = typeof window.require !== 'undefined'
        const hasProcess = typeof window.process !== 'undefined'
        const hasDogscBridge = typeof window.dogsc !== 'undefined'
        let httpFetchBlocked = false
        try {
          await fetch('http://127.0.0.1:9/probe')
        } catch {
          httpFetchBlocked = true
        }
        let fileFetchBlocked = false
        try {
          await fetch('file:///C:/Windows/win.ini')
        } catch {
          fileFetchBlocked = true
        }
        return {
          hasRequire,
          hasProcess,
          hasDogscBridge,
          httpFetchBlocked,
          fileFetchBlocked,
          allIsolated: !hasRequire && !hasProcess && !hasDogscBridge && httpFetchBlocked && fileFetchBlocked,
        }
      })()`,
      false
    )) as HtmlSandboxSecurityAudit
    return res
  })
  renderQueue = next.catch(() => undefined)
  return next
}

export function disposeHtmlEffectSandbox(): void {
  frameCache.clear()
  if (sandboxWin && !sandboxWin.isDestroyed()) {
    sandboxWin.destroy()
  }
  sandboxWin = null
  loadedHtmlHash = ''
}
