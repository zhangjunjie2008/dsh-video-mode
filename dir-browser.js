/**
 * Host-side directory listing for the settings directory-picker dialog.
 *
 * DSH's built-in `directoryPicker.list` only works when the Host runs the
 * "browse" picker backend; desktop sessions use the "native" backend where
 * `list` is refused. Listing subdirectories directly here works on both native
 * and browse compositions and lets the dialog open at the currently selected
 * directory.
 */
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const MAX_DIRECTORIES = 500
const MAX_WALK_UP = 64
const DRIVE_PATTERN = /^[A-Za-z]:$/u

function normalizeTarget(input) {
  let raw = typeof input === 'string' ? input.trim() : ''
  if (raw === '') return resolve(homedir())
  if (raw === '~') return resolve(homedir())
  if (/^~[\\/]/u.test(raw)) raw = join(homedir(), raw.slice(2))
  const value = DRIVE_PATTERN.test(raw) ? `${raw}\\` : raw
  if (!isAbsolute(value)) throw new Error('请输入目录的绝对路径（例如 D:\\Videos）')
  return resolve(value)
}

function errorCode(error) {
  return typeof error?.code === 'string' ? error.code : ''
}

async function isDirectory(target) {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

async function listWindowsRoots() {
  const roots = []
  for (let code = 65; code <= 90; code += 1) {
    const drive = `${String.fromCharCode(code)}:\\`
    if (await isDirectory(drive)) roots.push(drive)
  }
  return roots
}

export async function listHostDirectory(pathInput = '') {
  const requestedPath = normalizeTarget(pathInput)
  let current = requestedPath
  let missing = false
  let walkUps = 0

  for (;;) {
    try {
      await readdir(current, { withFileTypes: true })
      break
    } catch (error) {
      const code = errorCode(error)
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        missing = true
        const parent = dirname(current)
        walkUps += 1
        if (parent === current || walkUps > MAX_WALK_UP) {
          throw new Error(`目录不存在或无法访问：${requestedPath}`)
        }
        current = parent
        continue
      }
      throw new Error(`无法读取目录（可能没有访问权限）：${current}`)
    }
  }

  const entries = await readdir(current, { withFileTypes: true })
  const names = []
  for (const entry of entries) {
    if (typeof entry?.name !== 'string' || entry.name === '') continue
    const fullPath = join(current, entry.name)
    if (entry.isDirectory()) {
      names.push(entry.name)
    } else if (entry.isSymbolicLink() && await isDirectory(fullPath)) {
      names.push(entry.name)
    }
  }
  names.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' }))

  const parent = dirname(current)
  const isWindows = process.platform === 'win32'
  const roots = isWindows ? await listWindowsRoots() : ['/']
  return {
    ok: true,
    path: current,
    requestedPath,
    parent: parent === current ? null : parent,
    roots,
    home: resolve(homedir()),
    missing,
    truncated: names.length > MAX_DIRECTORIES,
    directories: names.slice(0, MAX_DIRECTORIES).map((name) => ({ name, path: join(current, name) })),
  }
}
