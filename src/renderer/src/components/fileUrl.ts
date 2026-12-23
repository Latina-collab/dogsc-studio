/**
 * 本地绝对路径 → 渲染进程安全媒体 URL（组件共享版）。
 *
 * - 当运行在 Electron 窗口（已注册 `dogsc-media://` 自定义协议，支持 HTTP 206 Range）时，
 *   优先使用 `dogsc-media://local/?path=<encodeURIComponent(p)>`，彻底解决：
 *   1. 中文/空格/`#`/`?`/`%` 等特殊字符在 `file://` 下加载失败；
 *   2. Vite dev server (`http://localhost:*`) 加载 `file://` 被 Chromium webSecurity 拦截。
 * - 退回 `file://` 时逐段 `encodeURIComponent`（保留盘符冒号与斜杠），正确转义 `#`、`?`、`%`。
 */
export function toFileUrl(p: string, preferCustomProtocol = true): string {
  if (!p) return ''
  if (/^(https?|blob|data|dogsc-media):/i.test(p)) return p
  const inElectronRenderer =
    preferCustomProtocol &&
    typeof window !== 'undefined' &&
    typeof (window as unknown as { dogsc?: unknown }).dogsc === 'object'
  if (inElectronRenderer) {
    return `dogsc-media://local/?path=${encodeURIComponent(p)}`
  }
  const normalized = p.replace(/\\/g, '/')
  const parts = normalized.split('/').map((seg, idx) => {
    if (idx === 0 && /^[A-Za-z]:$/.test(seg)) return seg
    return encodeURIComponent(seg)
  })
  const joined = parts.join('/')
  const withSlash = joined.startsWith('/') ? joined : `/${joined}`
  return `file://${withSlash}`
}
