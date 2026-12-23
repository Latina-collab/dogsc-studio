// Swift source: Sources/DogSCApp/Export/ExportFileTransaction.swift（40 行）@ 5322419
// L7–17 detect path aliases, L19–35 stage and publish beside the destination.
// Windows R01 增强：统一支持多源素材、画中画、背景、独立音轨、硬链接、符号链接/目录联接与大小写路径别名防覆盖，
// 并在开始前与原子 rename 发布前做两次复查，保证源素材与既有文件在任何失败场景下零损坏、零残留临时文件。
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

export type ExportFileFormat = 'mp4' | 'm4a' | 'gif' | 'png'

function stripWinLongPrefix(p: string): string {
  return p.startsWith('\\\\?\\') ? p.slice(4) : p
}

/** 将绝对路径规范化为可比对键（Windows 下忽略盘符/目录大小写与正反斜杠差异）。 */
export function normalizeComparablePath(filePath: string): string {
  const resolved = stripWinLongPrefix(path.resolve(filePath))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * 尽量解析规范真实路径：
 * - 文件已存在时直接 `fs.realpath`（穿透 symlink、junction 与 Windows 8.3 短文件名）；
 * - 文件尚不存在时逐级向上寻找最近的已存在祖先目录做 `fs.realpath`，再拼回剩余路径段。
 */
export async function resolveCanonicalPath(filePath: string): Promise<string> {
  const abs = path.resolve(filePath)
  try {
    return normalizeComparablePath(await fs.realpath(abs))
  } catch {
    // 目标文件尚未创建：解析最近存在的父目录 realpath
    const tailParts: string[] = []
    let cur = abs
    for (let depth = 0; depth < 64; depth++) {
      const parent = path.dirname(cur)
      tailParts.unshift(path.basename(cur))
      if (parent === cur) break
      cur = parent
      try {
        const realParent = await fs.realpath(cur)
        return normalizeComparablePath(path.join(realParent, ...tailParts))
      } catch {
        // 继续向上找
      }
    }
    return normalizeComparablePath(abs)
  }
}

/** 统一校验目标路径不与任何受保护工程引用/输入文件或其硬链接、符号链接、路径别名冲突。 */
export async function assertNoProtectedCollision(
  output: string,
  protectedPaths: Iterable<string>,
  format: ExportFileFormat
): Promise<void> {
  if (!output || !path.isAbsolute(output) || path.extname(output).toLowerCase() !== '.' + format) {
    throw new Error('请选择 .' + format + ' 格式的输出文件')
  }

  const uniqueProtected: string[] = []
  const seenKey = new Set<string>()
  for (const raw of protectedPaths) {
    if (!raw || typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed || !path.isAbsolute(trimmed)) continue
    const key = normalizeComparablePath(trimmed)
    if (seenKey.has(key)) continue
    seenKey.add(key)
    uniqueProtected.push(trimmed)
  }
  if (uniqueProtected.length === 0) return

  const targetNorm = normalizeComparablePath(output)
  const targetCanonical = await resolveCanonicalPath(output)
  const targetStat = await fs.stat(output, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })

  for (const srcPath of uniqueProtected) {
    const srcNorm = normalizeComparablePath(srcPath)
    if (srcNorm === targetNorm) {
      throw new Error(`不能覆盖原始素材（${path.basename(srcPath)}），请另选文件名`)
    }
    const srcCanonical = await resolveCanonicalPath(srcPath)
    if (srcCanonical === targetCanonical) {
      throw new Error(`不能覆盖原始素材（${path.basename(srcPath)}），请另选文件名`)
    }
    if (targetStat) {
      const srcStat = await fs.stat(srcPath, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null
        throw e
      })
      if (srcStat && srcStat.dev === targetStat.dev && srcStat.ino === targetStat.ino) {
        throw new Error(`不能覆盖原始素材（${path.basename(srcPath)}）或其硬链接别名，请另选文件名`)
      }
    }
  }
}

export async function publishExport(
  input: string,
  output: string,
  format: 'mp4' | 'm4a' | 'gif',
  encode: (temporary: string) => Promise<{ code: number; stderr: string }>,
  extraProtectedPaths: Iterable<string> = [],
  beginPublish?: () => boolean
) {
  const protectedList = [input, ...extraProtectedPaths]
  // R01：开始编码前校验全量受保护路径（要求主输入文件必须存在）
  await fs.stat(input, { bigint: true })
  await assertNoProtectedCollision(output, protectedList, format)

  await fs.mkdir(path.dirname(output), { recursive: true })
  const temp = path.join(path.dirname(output), '.dogsc-' + randomUUID() + '.' + format)
  try {
    const result = await encode(temp)
    if (result.code === 0) {
      if (!(await fs.stat(temp)).size) throw new Error('编码结果为空')
      // R01：原子发布前再次复查，防止编码期间目标路径变为受保护素材别名或硬链接
      await assertNoProtectedCollision(output, protectedList, format)
      // Last synchronous cancellation point before handing the rename to the OS.
      if (beginPublish && !beginPublish()) return { code: -2, stderr: '导出已取消' }
      await fs.rename(temp, output)
    }
    return result
  } finally {
    await fs.rm(temp, { force: true }).catch(() => undefined)
  }
}
