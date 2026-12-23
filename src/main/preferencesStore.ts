/**
 * DogSC Windows — 用户偏好与自定义快捷键持久化（G8 自定义快捷键 / G11 深浅双主题）
 *
 * 持久化于 `<dataRoot>/config/shortcuts.json` 与 `<dataRoot>/config/ui-prefs.json`（原子写盘）。
 */
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { loadStorageConfig } from './storageConfig'

export interface EditorShortcutMap {
  playPause: string
  split: string
  deleteSegment: string
  undo: string
  redo: string
  saveProject: string
  exportVideo: string
  addMarker: string
}

export interface ShortcutPreferences {
  editor: EditorShortcutMap
  globalRecording: {
    toggleRecord: string
    togglePause: string
    addMarker: string
  }
}

export interface UiPreferences {
  themeMode: 'dark' | 'light'
}

export const DEFAULT_SHORTCUTS: ShortcutPreferences = {
  editor: {
    playPause: 'Space',
    split: 'KeyS',
    deleteSegment: 'Delete',
    undo: 'Ctrl+KeyZ',
    redo: 'Ctrl+Shift+KeyZ',
    saveProject: 'Ctrl+KeyS',
    exportVideo: 'Ctrl+KeyE',
    addMarker: 'KeyM',
  },
  globalRecording: {
    toggleRecord: 'CommandOrControl+Shift+R',
    togglePause: 'CommandOrControl+Shift+P',
    addMarker: 'CommandOrControl+Shift+M',
  },
}

export const DEFAULT_UI_PREFS: UiPreferences = {
  themeMode: 'dark',
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(tmp, filePath)
}

export async function loadShortcutPreferences(): Promise<ShortcutPreferences> {
  const { config } = await loadStorageConfig()
  const file = path.join(config.dataRoot, 'config', 'shortcuts.json')
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<ShortcutPreferences>
    return {
      editor: { ...DEFAULT_SHORTCUTS.editor, ...(raw.editor ?? {}) },
      globalRecording: { ...DEFAULT_SHORTCUTS.globalRecording, ...(raw.globalRecording ?? {}) },
    }
  } catch {
    return {
      editor: { ...DEFAULT_SHORTCUTS.editor },
      globalRecording: { ...DEFAULT_SHORTCUTS.globalRecording },
    }
  }
}

export function detectShortcutConflicts(prefs: ShortcutPreferences): string[] {
  const conflicts: string[] = []
  const seenEditor = new Map<string, string>()
  for (const [k, v] of Object.entries(prefs.editor)) {
    const norm = (v || '').trim().toLowerCase()
    if (!norm) continue
    if (seenEditor.has(norm)) {
      conflicts.push(`编辑器快捷键冲突：${seenEditor.get(norm)} 与 ${k} 均绑定为 ${v}`)
    } else {
      seenEditor.set(norm, k)
    }
  }
  const seenGlobal = new Map<string, string>()
  for (const [k, v] of Object.entries(prefs.globalRecording)) {
    const norm = (v || '').trim().toLowerCase()
    if (!norm) continue
    if (seenGlobal.has(norm)) {
      conflicts.push(`全局录制快捷键冲突：${seenGlobal.get(norm)} 与 ${k} 均绑定为 ${v}`)
    } else {
      seenGlobal.set(norm, k)
    }
  }
  return conflicts
}

export async function saveShortcutPreferences(
  prefs: ShortcutPreferences
): Promise<{ ok: boolean; prefs?: ShortcutPreferences; conflicts?: string[]; error?: string }> {
  const normalized: ShortcutPreferences = {
    editor: { ...DEFAULT_SHORTCUTS.editor, ...(prefs?.editor ?? {}) },
    globalRecording: { ...DEFAULT_SHORTCUTS.globalRecording, ...(prefs?.globalRecording ?? {}) },
  }
  const conflicts = detectShortcutConflicts(normalized)
  if (conflicts.length > 0) {
    return { ok: false, conflicts, error: conflicts.join('；') }
  }
  const { config } = await loadStorageConfig()
  const file = path.join(config.dataRoot, 'config', 'shortcuts.json')
  await atomicWriteJson(file, normalized)
  return { ok: true, prefs: normalized, conflicts: [] }
}

export async function resetShortcutPreferences(): Promise<ShortcutPreferences> {
  const { config } = await loadStorageConfig()
  const file = path.join(config.dataRoot, 'config', 'shortcuts.json')
  const fresh: ShortcutPreferences = {
    editor: { ...DEFAULT_SHORTCUTS.editor },
    globalRecording: { ...DEFAULT_SHORTCUTS.globalRecording },
  }
  await atomicWriteJson(file, fresh)
  return fresh
}

export async function loadUiPreferences(): Promise<UiPreferences> {
  const { config } = await loadStorageConfig()
  const file = path.join(config.dataRoot, 'config', 'ui-prefs.json')
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<UiPreferences>
    return { themeMode: raw.themeMode === 'light' ? 'light' : 'dark' }
  } catch {
    return { ...DEFAULT_UI_PREFS }
  }
}

export async function saveUiPreferences(prefs: UiPreferences): Promise<UiPreferences> {
  const normalized: UiPreferences = {
    themeMode: prefs?.themeMode === 'light' ? 'light' : 'dark',
  }
  const { config } = await loadStorageConfig()
  const file = path.join(config.dataRoot, 'config', 'ui-prefs.json')
  await atomicWriteJson(file, normalized)
  return normalized
}
