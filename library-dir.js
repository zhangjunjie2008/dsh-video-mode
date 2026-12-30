/**
 * Video library location helpers. The library is self-contained: changing its
 * root never moves or deletes existing data unless the user explicitly asks
 * for a migration.
 */
import { existsSync, statSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, parse, relative, resolve } from 'node:path'

export const DEFAULT_LIBRARY_ROOT = resolve(join(homedir(), '.dsh', 'video-library'))
/** Default place for "download only" files; users can change it in settings. */
export const DEFAULT_DOWNLOAD_DIR = resolve(join(homedir(), 'Downloads', 'dsh-video-mode'))

function comparable(path) {
  const value = resolve(path)
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function samePath(left, right) {
  return comparable(left) === comparable(right)
}

function isWithin(parent, child) {
  const rel = relative(comparable(parent), comparable(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function normalizeMediaDir(value, label, example) {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本`)
  let text = value.trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1).trim()
  if (text === '') throw new Error(`${label}不能为空`)
  if (text.length > 1024) throw new Error(`${label}太长了`)
  if (!isAbsolute(text)) throw new Error(`${label}必须是完整的绝对路径，例如 ${example}`)
  const path = resolve(text)
  if (samePath(path, parse(path).root)) throw new Error(`不能把整个磁盘根目录设为${label}`)

  const home = resolve(homedir())
  // A target that contains the user's home (including home itself) is too broad.
  if (isWithin(path, home)) throw new Error(`不能把用户主目录或其上级目录设为${label}`)
  if (samePath(path, join(home, '.dsh'))) throw new Error(`请使用专用子目录，不能直接用 .dsh 目录作为${label}`)

  const protectedRoots = [
    process.env.SystemRoot,
    process.env.WINDIR,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramData,
  ]
  for (const root of protectedRoots) {
    if (typeof root === 'string' && root !== '' && isWithin(root, path)) {
      throw new Error(`不能把系统目录或程序目录设为${label}`)
    }
  }
  if (existsSync(path) && !statSync(path).isDirectory()) {
    throw new Error(`${label}指向了一个文件，请填写目录`)
  }
  return path
}

/**
 * Accept an absolute directory path, stripping the quotes Windows Explorer
 * adds to "Copy as path". Refuse system roots and an ancestor of the user's
 * home because cache clearing operates on children of this directory.
 */
export function normalizeLibraryDir(value) {
  return normalizeMediaDir(value, '视频库路径', 'D:\\DSH\\video-library')
}

/** Validate the "download only" directory (same safety rules as the library). */
export function normalizeDownloadDir(value) {
  return normalizeMediaDir(value, '下载目录', 'D:\\Videos\\dsh-video-mode')
}

export async function prepareDownloadDirectory(value) {
  const path = normalizeDownloadDir(value)
  await mkdir(path, { recursive: true })
  if (!(await stat(path)).isDirectory()) throw new Error('下载目录不是目录')
  return path
}

export async function prepareLibraryDirectory(value) {
  const path = normalizeLibraryDir(value)
  await mkdir(path, { recursive: true })
  if (!(await stat(path)).isDirectory()) throw new Error('视频库路径不是目录')
  return path
}

async function countFiles(dir) {
  let files = 0
  let bytes = 0
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = await countFiles(full)
      files += nested.files
      bytes += nested.bytes
    } else if (entry.isFile()) {
      files += 1
      try {
        bytes += (await stat(full)).size
      } catch {
        /* a file may disappear while counting */
      }
    }
  }
  return { files, bytes }
}

async function rewriteFramePaths(source, target) {
  for (const entry of await readdir(target, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const metaPath = join(target, entry.name, 'meta.json')
    let meta
    try {
      meta = JSON.parse(await readFile(metaPath, 'utf8'))
    } catch {
      continue
    }
    if (!Array.isArray(meta.frames)) continue
    let changed = false
    for (const frame of meta.frames) {
      if (typeof frame?.file !== 'string' || !isAbsolute(frame.file) || !isWithin(source, frame.file)) continue
      frame.file = join(target, relative(source, frame.file))
      changed = true
    }
    if (changed) await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  }
}

/**
 * Copy a library into a new root, preserving the old root. Conflicts are
 * refused before any file is written; a failure during copying removes the
 * entries created by this run. Absolute frame paths in metadata are rebased.
 */
export async function migrateLibraryData(sourceValue, targetValue) {
  const source = normalizeLibraryDir(sourceValue)
  const target = normalizeLibraryDir(targetValue)
  if (samePath(source, target)) throw new Error('新目录和当前视频库是同一个目录')
  if (isWithin(source, target) || isWithin(target, source)) {
    throw new Error('新目录不能位于当前视频库内部，也不能包含当前视频库')
  }
  await prepareLibraryDirectory(target)

  const entries = await readdir(source, { withFileTypes: true }).catch(() => [])
  const existing = new Set(await readdir(target))
  const conflicts = entries.map((entry) => entry.name).filter((name) => existing.has(name))
  if (conflicts.length > 0) {
    throw new Error(`新目录里已有同名内容：${conflicts.slice(0, 3).join('、')}${conflicts.length > 3 ? ' 等' : ''}`)
  }

  const created = []
  try {
    for (const entry of entries) {
      const destination = join(target, entry.name)
      await cp(join(source, entry.name), destination, {
        recursive: true,
        force: false,
        errorOnExist: true,
        preserveTimestamps: true,
      })
      created.push(destination)
    }
    await rewriteFramePaths(source, target)
    const counted = await countFiles(target)
    return { entries: entries.length, ...counted }
  } catch (error) {
    for (const path of created) await rm(path, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}
