/**
 * Host-side directory listing for the settings directory-picker dialog.
 *
 * DSH's built-in `directoryPicker.list` only works when the Host runs the
 * "browse" picker backend; desktop sessions use the "native" backend where
 * `list` is refused. Listing subdirectories directly here works on both native
 * and browse compositions and lets the dialog open at the currently selected
 * directory.
 */
import { spawn } from 'node:child_process'
import { mkdir, readdir, stat } from 'node:fs/promises'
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

/**
 * Open a directory in the OS native file manager on the Host machine.
 * Runs on the Host via our own videoMode service (no reliance on client-side
 * desktopFiles remote namespaces). Creates the folder first if missing.
 */
export async function openDirectoryOnHost(targetPath, deps = {}) {
  const raw = typeof targetPath === 'string' ? targetPath.trim() : ''
  if (raw === '' || !isAbsolute(raw)) throw new Error('请提供有效的目录绝对路径')
  const target = resolve(raw)
  const platform = deps.platform ?? process.platform
  const env = deps.env ?? process.env
  const mkdirImpl = deps.mkdirImpl ?? mkdir
  const statImpl = deps.statImpl ?? stat
  const spawnImpl = deps.spawnImpl ?? spawn

  let existed = false
  try {
    const st = await statImpl(target)
    existed = true
    if (!st || !st.isDirectory()) return { ok: false, message: `该路径不是文件夹：${target}` }
  } catch {
    existed = false
  }
  if (!existed) {
    try {
      await mkdirImpl(target, { recursive: true })
    } catch (error) {
      return { ok: false, message: `无法创建目录：${target}（${String(error?.message ?? error)}）` }
    }
  }

  let command
  let args
  if (platform === 'win32') {
    command = 'explorer.exe'
    args = [target]
  } else if (platform === 'darwin') {
    command = 'open'
    args = [target]
  } else if (platform === 'linux') {
    const isWsl = typeof env.WSL_DISTRO_NAME === 'string' && env.WSL_DISTRO_NAME !== ''
    if (!isWsl && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
      return {
        ok: false,
        message: `当前 Host 是无图形桌面的 Linux 服务器/无头环境，无法弹出文件管理器窗口。请直接在服务器上查看该目录：${target}`,
      }
    }
    command = isWsl ? 'explorer.exe' : 'xdg-open'
    args = isWsl ? [target] : [target]
  } else {
    return { ok: false, message: `当前平台（${platform}）不支持打开系统文件管理器，请手动访问：${target}` }
  }

  await new Promise((resolvePromise, rejectPromise) => {
    let child
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error !== null) rejectPromise(error)
      else resolvePromise()
    }
    // Safety timer: some shims do not emit 'spawn'; Explorer returning quickly is normal.
    const timer = setTimeout(() => finish(null), 3000)
    try {
      child = spawnImpl(command, args, { detached: true, stdio: 'ignore' })
    } catch (error) {
      finish(new Error(`启动文件管理器失败：${String(error?.message ?? error)}`))
      return
    }
    if (child && typeof child.once === 'function') {
      child.once('spawn', () => finish(null))
      child.once('error', (err) => finish(new Error(`启动文件管理器失败：${String(err?.message ?? err)}`)))
    } else {
      finish(null)
    }
    if (child && typeof child.unref === 'function') child.unref()
  })
  return { ok: true, path: target }
}
