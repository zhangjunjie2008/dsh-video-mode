/**
 * Host-side diagnostics for agent-desktop. The settings page uses this only for
 * read-only status checks and one list-windows + snapshot smoke test.
 */
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { delimiter, dirname, extname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'

const ENV_NAMES = ['DSH_VIDEO_MODE_AGENT_DESKTOP', 'AGENT_DESKTOP_BIN']
const HOME_ENV = 'AGENT_DESKTOP_HOME'
const DEFAULT_STATE_DIRECTORY = '.dsh-agent-desktop'
const FALLBACK_COMMAND = 'agent-desktop'

/**
 * State root handed to every agent-desktop child spawned by this plugin.
 * Keeping one dedicated directory per plugin avoids inheriting the default
 * `~/.agent-desktop` ACLs that unrelated tools (for example a Codex sandbox)
 * may have added. It does not relocate agent-desktop's own ProgramData
 * interaction lock.
 */
export function resolveAgentDesktopHome() {
  const configured = typeof process.env[HOME_ENV] === 'string' ? process.env[HOME_ENV].trim() : ''
  return configured !== '' ? configured : join(homedir(), DEFAULT_STATE_DIRECTORY)
}

function ensureAgentDesktopHome() {
  const home = resolveAgentDesktopHome()
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 })
  } catch {
    /* agent-desktop will report a clear error if the directory is unusable */
  }
  return home
}

function onPath(command) {
  const directories = String(process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const extensions =
    process.platform === 'win32' && extname(command) === ''
      ? String(process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : ['']
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = join(directory, `${command}${extension}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

function fromEnv(name) {
  const raw = process.env[name]
  if (typeof raw !== 'string') return undefined
  const command = raw.trim().replace(/^"(.*)"$/u, '$1')
  if (command === '') return undefined
  if (isAbsolute(command)) return existsSync(command) ? command : undefined
  return onPath(command)
}

/**
 * Locate agent-desktop without baking a machine path into the package. Set
 * DSH_VIDEO_MODE_AGENT_DESKTOP (or AGENT_DESKTOP_BIN) to the platform binary,
 * or install agent-desktop and make it available on PATH.
 */
export function resolveAgentDesktopCommand() {
  for (const name of ENV_NAMES) {
    const command = fromEnv(name)
    if (command !== undefined) return { available: true, command, source: name }
  }
  const command = onPath('agent-desktop')
  if (command !== undefined) return { available: true, command, source: 'PATH' }
  return { available: false, command: FALLBACK_COMMAND, source: 'configuration' }
}

function packageInfo(command) {
  let resolved = command
  try {
    resolved = realpathSync(command)
  } catch {
    /* a missing command still yields a useful status object */
  }
  const packagePath = join(dirname(resolved), '..', 'package.json')
  try {
    const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'))
    return { path: packagePath, version: String(packageJson.version ?? '') }
  } catch {
    return { path: packagePath, version: '' }
  }
}

export function parseAgentDesktopVersion(text) {
  const match = String(text ?? '').match(/\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/u)
  return match === null ? '' : match[1]
}

function commandVersion(command) {
  return new Promise((resolve) => {
    try {
      execFile(command, ['--version'], { windowsHide: true, timeout: 5000 }, (error, stdout, stderr) => {
        const version = parseAgentDesktopVersion(`${stdout ?? ''}\n${stderr ?? ''}`)
        resolve(version)
      })
    } catch {
      resolve('')
    }
  })
}

async function detectedVersion(command) {
  const version = await commandVersion(command)
  if (version !== '') return version
  return packageInfo(command).version
}

function isAdministrator() {
  if (process.platform !== 'win32') return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const child = execFile('net.exe', ['session'], { windowsHide: true, timeout: 5000 }, (error) => {
      resolve(error === null)
    })
    child.on('error', () => resolve(false))
  })
}

export async function agentDesktopStatus() {
  const desktop = resolveAgentDesktopCommand()
  const version = desktop.available ? await detectedVersion(desktop.command) : ''
  return {
    available: desktop.available,
    path: desktop.command,
    source: desktop.source,
    version,
    admin: await isAdministrator(),
    stateHome: resolveAgentDesktopHome(),
  }
}

class McpSession {
  constructor(child) {
    this.child = child
    this.buffer = ''
    this.pending = new Map()
    this.nextId = 1
    this.closed = false
    this.closeError = undefined
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      this.buffer += chunk
      let newline
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline).trim()
        this.buffer = this.buffer.slice(newline + 1)
        if (line === '') continue
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        const pending = this.pending.get(message.id)
        if (pending === undefined) continue
        this.pending.delete(message.id)
        if (message.error !== undefined) pending.reject(new Error(String(message.error.message ?? JSON.stringify(message.error))))
        else pending.resolve(message.result)
      }
    })
    child.on('error', (error) => this.fail(error))
    child.on('close', (code, signal) => this.fail(new Error(`agent-desktop 已退出（${signal ?? code}）`)))
  }

  fail(error) {
    if (this.closed) return
    this.closed = true
    this.closeError = error
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
  }

  send(method, params, timeoutMs = 12000) {
    if (this.closed) return Promise.reject(this.closeError ?? new Error('agent-desktop 连接已关闭'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`agent-desktop 调用超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`)
    })
  }

  notify(method, params) {
    if (this.closed) return
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })}\n`)
  }

  close() {
    this.closed = true
    try {
      this.child.kill()
    } catch {
      /* the process may already have exited */
    }
  }
}

function toolFailure(result) {
  const structured = result?.structuredContent
  if (structured?.ok === false) {
    const detail = structured.error ?? {}
    const kind = detail.details?.kind
    const code = typeof detail.code === 'string' && detail.code !== '' ? `${detail.code}: ` : ''
    const message = detail.message ?? detail.description ?? 'agent-desktop 工具调用失败'
    return new Error(`${code}${message}${kind === undefined ? '' : `（${kind}）`}`)
  }
  if (result?.isError === true) {
    const text = Array.isArray(result.content)
      ? result.content.filter((part) => part?.type === 'text').map((part) => part.text).join(' ').trim()
      : ''
    return new Error(text || structured?.error?.message || 'agent-desktop 工具调用失败')
  }
  return undefined
}

function isDesktopHostWindow(window) {
  const app = String(window?.app_name ?? '').trim().toLowerCase()
  const title = String(window?.title ?? '')
  return app === 'deepseek harness.exe' || app === 'deepseek harness' || /DeepSeek Harness(?:\.exe)?\s*$/u.test(title)
}

/**
 * Pick a window for the smoke test. DSH's own Electron window can have a very
 * large or slow accessibility tree, and probing it would test the host rather
 * than desktop automation. Prefer any other visible, non-minimized window.
 */
export function selectProbeWindow(windows, ownPid = process.pid) {
  const candidates = Array.isArray(windows) ? windows : []
  const visible = candidates.filter((window) =>
    window?.visible === true && window?.minimized !== true && window?.accessible !== false)
  const usable = visible.length > 0 ? visible : candidates.filter((window) => window?.accessible !== false)
  return usable.find((window) => window?.pid !== ownPid && !isDesktopHostWindow(window)) ?? usable[0]
}

/**
 * Run one read-only smoke test with a short-lived MCP process. It never calls a
 * click, type, or other mutating tool.
 */
export async function probeAgentDesktop() {
  const desktop = resolveAgentDesktopCommand()
  if (!desktop.available) {
    return {
      ok: false,
      available: false,
      message:
        '找不到 agent-desktop。请安装后把 DSH_VIDEO_MODE_AGENT_DESKTOP 设为可执行文件路径，或把 agent-desktop 加入 PATH。',
    }
  }
  let child
  let session
  try {
    child = spawn(desktop.command, ['mcp'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AGENT_DESKTOP_HOME: ensureAgentDesktopHome() },
    })
    child.stderr.on('data', () => {})
    child.stdin.on('error', () => {})
    session = new McpSession(child)
    if (session.closed) throw session.closeError ?? new Error('agent-desktop 启动失败')
  } catch (error) {
    return { ok: false, available: true, message: String(error?.message ?? error) }
  }
  let version = ''
  let windowCount = 0
  try {
    const initialized = await session.send('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'dsh-video-mode-diagnostics', version: '1.16.1' },
    })
    session.notify('notifications/initialized')
    version = initialized?.serverInfo?.version ?? ''
    const windowsResult = await session.send('tools/call', { name: 'desktop_list_windows', arguments: {} }, 15000)
    const windowsFailure = toolFailure(windowsResult)
    if (windowsFailure !== undefined) throw windowsFailure
    const windows = windowsResult?.structuredContent?.data ?? []
    const candidates = Array.isArray(windows) ? windows : []
    windowCount = candidates.length
    const target = selectProbeWindow(candidates, process.pid)
    if (target === undefined) {
      return { ok: false, available: true, version, windows: candidates.length, message: '没有找到可测试的窗口' }
    }
    const snapshot = await session.send(
      'tools/call',
      {
        name: 'desktop_snapshot',
        arguments: { window_id: target.id, interactive_only: true, compact: true, timeout_ms: 12000 },
      },
      20000,
    )
    const snapshotFailure = toolFailure(snapshot)
    if (snapshotFailure !== undefined) throw snapshotFailure
    return {
      ok: true,
      available: true,
      version,
      windows: candidates.length,
      window: { id: String(target.id ?? ''), title: String(target.title ?? '') },
      message: '桌面快照成功',
    }
  } catch (error) {
    return { ok: false, available: true, version, windows: windowCount, message: String(error?.message ?? error) }
  } finally {
    session?.close()
  }
}
