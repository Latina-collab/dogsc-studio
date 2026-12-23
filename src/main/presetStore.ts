/**
 * DogSC Windows — 场景预设持久化（C11）
 *
 * 存储于 `<dataRoot>/config/scene-presets.json`。
 * 当预设包含自定义图片/视频背景时，拷贝副本到 `<assetsDir>/presets/`，
 * 确保应用、更新或删除预设永远不会改动旧工程已保存内容。
 */
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ScenePresetItem } from '../export-options'
import type { StoragePathsConfig } from '../project-types'
import { writeJsonAtomic } from './projectStore'

interface PresetFileDocument {
  version: 1
  presets: ScenePresetItem[]
}

function getPresetsFile(config: StoragePathsConfig): string {
  return path.join(config.dataRoot, 'config', 'scene-presets.json')
}

async function isolatePresetBackgroundMedia(
  config: StoragePathsConfig,
  canvasStyle: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const cloned = JSON.parse(JSON.stringify(canvasStyle)) as Record<string, unknown>
  const bg = cloned.backgroundSource as { kind?: string; absolutePath?: string } | undefined
  if (
    bg &&
    (bg.kind === 'systemImage' || bg.kind === 'systemVideo') &&
    typeof bg.absolutePath === 'string' &&
    path.isAbsolute(bg.absolutePath)
  ) {
    const presetAssetsDir = path.join(config.assetsDir, 'presets')
    const alreadyIsolated = path
      .resolve(bg.absolutePath)
      .toLowerCase()
      .startsWith(path.resolve(presetAssetsDir).toLowerCase())
    if (!alreadyIsolated) {
      const exists = await fs.stat(bg.absolutePath).then(s => s.isFile()).catch(() => false)
      if (exists) {
        await fs.mkdir(presetAssetsDir, { recursive: true })
        const ext = path.extname(bg.absolutePath) || '.bin'
        const dest = path.join(presetAssetsDir, `preset-bg-${randomUUID()}${ext}`)
        await fs.copyFile(bg.absolutePath, dest)
        bg.absolutePath = dest
      }
    }
  }
  return cloned
}

export async function loadScenePresets(config: StoragePathsConfig): Promise<ScenePresetItem[]> {
  try {
    const raw = JSON.parse(await fs.readFile(getPresetsFile(config), 'utf8')) as Partial<PresetFileDocument>
    return Array.isArray(raw.presets) ? raw.presets : []
  } catch {
    return []
  }
}

export async function saveScenePreset(
  config: StoragePathsConfig,
  input: {
    id?: string
    name: string
    canvasStyle: Record<string, unknown>
    opening?: Record<string, unknown>
    screenMotion?: Record<string, unknown>
  }
): Promise<{ ok: boolean; preset?: ScenePresetItem; presets?: ScenePresetItem[]; error?: string }> {
  try {
    const name = input.name?.trim()
    if (!name) return { ok: false, error: '预设名称不能为空' }
    const existing = await loadScenePresets(config)
    const dup = existing.find(
      p => p.name.toLowerCase() === name.toLowerCase() && p.id !== input.id
    )
    if (dup) return { ok: false, error: `已存在同名预设「${name}」` }

    const now = new Date().toISOString()
    const isolatedCanvas = await isolatePresetBackgroundMedia(config, input.canvasStyle)
    const idx = input.id ? existing.findIndex(p => p.id === input.id) : -1

    let nextPreset: ScenePresetItem
    let nextList: ScenePresetItem[]
    if (idx >= 0) {
      nextPreset = {
        ...existing[idx],
        name,
        updatedAt: now,
        canvasStyle: isolatedCanvas,
        opening: input.opening ? JSON.parse(JSON.stringify(input.opening)) : undefined,
        screenMotion: input.screenMotion ? JSON.parse(JSON.stringify(input.screenMotion)) : undefined,
      }
      nextList = existing.map((p, i) => (i === idx ? nextPreset : p))
    } else {
      nextPreset = {
        id: input.id?.trim() || `preset_${randomUUID()}`,
        name,
        createdAt: now,
        updatedAt: now,
        canvasStyle: isolatedCanvas,
        opening: input.opening ? JSON.parse(JSON.stringify(input.opening)) : undefined,
        screenMotion: input.screenMotion ? JSON.parse(JSON.stringify(input.screenMotion)) : undefined,
      }
      nextList = [nextPreset, ...existing]
    }

    await writeJsonAtomic(getPresetsFile(config), {
      version: 1,
      presets: nextList,
    } satisfies PresetFileDocument)
    return { ok: true, preset: nextPreset, presets: nextList }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function deleteScenePreset(
  config: StoragePathsConfig,
  id: string
): Promise<{ ok: boolean; presets: ScenePresetItem[] }> {
  const existing = await loadScenePresets(config)
  const next = existing.filter(p => p.id !== id)
  await writeJsonAtomic(getPresetsFile(config), {
    version: 1,
    presets: next,
  } satisfies PresetFileDocument)
  return { ok: true, presets: next }
}
