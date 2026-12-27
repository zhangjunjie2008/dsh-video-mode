/**
 * Browser-assisted Douyin sign-in.
 *
 * Douyin's web passport QR flow is protected by browser fingerprints and is
 * deliberately not reproduced here. Instead, this module opens a real, clean
 * Chromium window with a temporary profile, lets the user scan the site's own
 * QR code, and reads the resulting session cookies over localhost CDP. No
 * bypass or CAPTCHA handling is attempted.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const DOUYIN_LOGIN_URL = 'https://www.douyin.com/jingxuan'
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000
const START_TIMEOUT_MS = 20000

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function findBrowserExecutable() {
  if (process.env.DSH_DOUYIN_LOGIN_BROWSER && existsSync(process.env.DSH_DOUYIN_LOGIN_BROWSER)) {
    return { path: process.env.DSH_DOUYIN_LOGIN_BROWSER, name: '自定义浏览器' }
  }
  const candidates =
    process.platform === 'win32'
      ? [
          [process.env['ProgramFiles(x86)'], 'Microsoft\\Edge\\Application\\msedge.exe', 'Microsoft Edge'],
          [process.env.ProgramFiles, 'Microsoft\\Edge\\Application\\msedge.exe', 'Microsoft Edge'],
          [process.env.LOCALAPPDATA, 'Microsoft\\Edge\\Application\\msedge.exe', 'Microsoft Edge'],
          [process.env.ProgramFiles, 'Google\\Chrome\\Application\\chrome.exe', 'Google Chrome'],
          [process.env['ProgramFiles(x86)'], 'Google\\Chrome\\Application\\chrome.exe', 'Google Chrome'],
          [process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe', 'Google Chrome'],
        ]
      : process.platform === 'darwin'
        ? [
            ['/Applications', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Microsoft Edge'],
            ['/Applications', 'Google Chrome.app/Contents/MacOS/Google Chrome', 'Google Chrome'],
          ]
        : [
            ['/usr/bin', 'microsoft-edge', 'Microsoft Edge'],
            ['/usr/bin', 'google-chrome', 'Google Chrome'],
            ['/usr/bin', 'chromium', 'Chromium'],
          ]
  for (const [base, suffix, name] of candidates) {
    if (typeof base !== 'string' || base === '') continue
    const path = join(base, suffix)
    if (existsSync(path)) return { path, name }
  }
  return undefined
}

/** Collect the cookies that belong to Douyin web sessions from CDP output. */
export function collectDouyinCookies(cookies, now = Date.now()) {
  const relevant = (Array.isArray(cookies) ? cookies : [])
    .filter((cookie) => {
      if (typeof cookie?.name !== 'string' || cookie.name === '' || typeof cookie.value !== 'string') return false
      const domain = String(cookie.domain ?? '').toLowerCase().replace(/^\./u, '')
      if (domain !== 'douyin.com' && !domain.endsWith('.douyin.com') && domain !== 'iesdouyin.com' && !domain.endsWith('.iesdouyin.com')) {
        return false
      }
      if (Number.isFinite(cookie.expires) && cookie.expires > 0 && cookie.expires * 1000 <= now) return false
      return true
    })
    .sort((left, right) => {
      const priority = (cookie) => {
        const domain = String(cookie.domain ?? '').toLowerCase()
        if (domain === 'www.douyin.com') return 3
        if (domain === '.douyin.com') return 2
        if (domain.endsWith('.douyin.com')) return 1
        return 0
      }
      return (
        priority(right) - priority(left) ||
        String(right.path ?? '').length - String(left.path ?? '').length ||
        String(left.name).localeCompare(String(right.name))
      )
    })
  const chosen = new Map()
  for (const cookie of relevant) {
    if (!chosen.has(cookie.name)) chosen.set(cookie.name, cookie)
  }
  const list = [...chosen.values()]
  return {
    cookie: list.map((cookie) => `${cookie.name}=${cookie.value}`).join('; '),
    cookieNames: list.map((cookie) => cookie.name),
    hasSession: chosen.has('sessionid') || chosen.has('sessionid_ss'),
  }
}

class CdpConnection {
  constructor(socket, pending = new Map()) {
    this.socket = socket
    this.pending = pending
    this.nextId = 1
    this.closed = false
  }

  static connect(url, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      let socket
      try {
        socket = new WebSocket(url)
      } catch (error) {
        reject(error)
        return
      }
      const pending = new Map()
      const connection = new CdpConnection(socket, pending)
      const timer = setTimeout(() => {
        try {
          socket.close()
        } catch {
          /* already closed */
        }
        reject(new Error('连接浏览器调试通道超时'))
      }, timeoutMs)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(connection)
      })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('无法连接浏览器调试通道'))
      })
      socket.addEventListener('message', (event) => {
        let message
        try {
          message = JSON.parse(String(event.data))
        } catch {
          return
        }
        if (typeof message.id !== 'number') return
        const job = pending.get(message.id)
        if (job === undefined) return
        pending.delete(message.id)
        if (message.error !== undefined) {
          job.reject(new Error(String(message.error.message ?? '浏览器调试调用失败')))
        } else {
          job.resolve(message.result ?? {})
        }
      })
      socket.addEventListener('close', () => {
        connection.closed = true
        for (const job of pending.values()) job.reject(new Error('浏览器调试连接已关闭'))
        pending.clear()
      })
    })
  }

  call(method, params = {}, timeoutMs = 10000) {
    if (this.closed || this.socket.readyState !== 1) {
      return Promise.reject(new Error('浏览器调试连接已关闭'))
    }
    const id = this.nextId
    this.nextId += 1
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`浏览器调试调用超时：${method}`))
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
      try {
        this.socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  close() {
    this.closed = true
    try {
      this.socket.close()
    } catch {
      /* already closed */
    }
  }
}

async function waitForDevToolsPort(userDataDir, isAlive) {
  const file = join(userDataDir, 'DevToolsActivePort')
  const until = Date.now() + START_TIMEOUT_MS
  while (Date.now() < until) {
    try {
      const [port] = (await readFile(file, 'utf8')).trim().split(/\r?\n/u)
      if (/^\d+$/u.test(port ?? '')) return Number(port)
    } catch {
      /* Chromium writes the file once its debugging endpoint is ready. */
    }
    if (!isAlive()) throw new Error('扫码浏览器提前退出')
    await delay(120)
  }
  throw new Error('等待扫码浏览器启动超时')
}

async function findLoginPage(port, isAlive) {
  const until = Date.now() + START_TIMEOUT_MS
  while (Date.now() < until) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) })
      const targets = await response.json()
      const page = (Array.isArray(targets) ? targets : []).find(
        (target) => target.type === 'page' && typeof target.webSocketDebuggerUrl === 'string',
      )
      if (page !== undefined) return page
    } catch {
      /* the endpoint can refuse connections during browser startup */
    }
    if (!isAlive()) throw new Error('扫码浏览器提前退出')
    await delay(150)
  }
  throw new Error('没有找到扫码登录页面')
}

async function openDouyinLoginDialog(page, isAlive) {
  const until = Date.now() + START_TIMEOUT_MS
  while (Date.now() < until) {
    if (!isAlive()) throw new Error('扫码浏览器提前退出')
    let state
    try {
      const result = await page.call('Runtime.evaluate', {
        expression: `(() => {
          if (document.querySelector('#douyin_login_comp_flat_panel')) return JSON.stringify({ open: true })
          const button = [...document.querySelectorAll('button')].find((item) => {
            const rect = item.getBoundingClientRect()
            const style = getComputedStyle(item)
            return item.innerText.trim() === '登录' && rect.width > 20 && rect.height > 10 && style.display !== 'none' && style.visibility !== 'hidden'
          })
          if (!button) return JSON.stringify({ open: false })
          const rect = button.getBoundingClientRect()
          return JSON.stringify({ open: false, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
        })()`,
        returnByValue: true,
      })
      state = JSON.parse(result?.result?.value ?? '{"open":false}')
    } catch {
      state = undefined
    }
    if (state?.open === true) return true
    if (Number.isFinite(state?.x) && Number.isFinite(state?.y)) {
      try {
        await page.call('Page.bringToFront')
        await page.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: state.x, y: state.y })
        await page.call('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: state.x,
          y: state.y,
          button: 'left',
          clickCount: 1,
        })
        await page.call('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: state.x,
          y: state.y,
          button: 'left',
          clickCount: 1,
        })
        const panelUntil = Date.now() + 8000
        while (Date.now() < panelUntil) {
          await delay(300)
          const panel = await page.call('Runtime.evaluate', {
            expression: `!!document.querySelector('#douyin_login_comp_flat_panel')`,
            returnByValue: true,
          })
          if (panel?.result?.value === true) return true
        }
        return false
      } catch {
        return false
      }
    }
    await delay(400)
  }
  return false
}

function stopProcessTree(child) {
  if (child === undefined || child.exitCode !== null || child.killed) return
  if (process.platform === 'win32' && Number.isInteger(child.pid)) {
    try {
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      killer.unref()
      return
    } catch {
      /* fall through to child.kill */
    }
  }
  try {
    child.kill()
  } catch {
    /* the browser already exited */
  }
}

export class DouyinBrowserLogin {
  constructor() {
    this.session = undefined
    this.generation = 0
  }

  isActive() {
    const session = this.session
    return session !== undefined && !session.closed && !session.exited
  }

  async start() {
    const generation = ++this.generation
    if (this.session !== undefined) await this.closeSession(this.session, true)
    if (generation !== this.generation) return { ok: false, status: 'cancelled', message: '抖音扫码登录已取消' }
    const browser = findBrowserExecutable()
    if (browser === undefined) {
      return { ok: false, message: '没有找到 Microsoft Edge 或 Google Chrome，请安装后再试' }
    }
    let userDataDir
    try {
      userDataDir = await mkdtemp(join(tmpdir(), 'dsh-douyin-login-'))
    } catch (error) {
      return { ok: false, message: `无法创建扫码浏览器临时配置：${String(error?.message ?? error)}` }
    }
    if (generation !== this.generation) {
      await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, status: 'cancelled', message: '抖音扫码登录已取消' }
    }
    const args = [
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-background-networking',
      '--window-size=1080,760',
      `--app=${DOUYIN_LOGIN_URL}`,
    ]
    const session = {
      browser,
      userDataDir,
      child: undefined,
      page: undefined,
      openedAt: Date.now(),
      closed: false,
      exited: false,
      started: false,
      userAgent: undefined,
    }
    this.session = session
    try {
      const child = spawn(browser.path, args, {
        windowsHide: false,
        detached: false,
        stdio: 'ignore',
      })
      session.child = child
      child.once('error', () => {
        session.exited = true
      })
      child.once('exit', () => {
        session.exited = true
      })
      const isAlive = () => !session.closed && !session.exited
      const port = await waitForDevToolsPort(userDataDir, isAlive)
      const target = await findLoginPage(port, isAlive)
      const page = await CdpConnection.connect(target.webSocketDebuggerUrl)
      if (!isAlive()) throw new Error('扫码浏览器提前退出')
      session.page = page
      try {
        const agent = await page.call('Runtime.evaluate', {
          expression: 'navigator.userAgent',
          returnByValue: true,
        })
        session.userAgent = typeof agent?.result?.value === 'string' ? agent.result.value : undefined
      } catch {
        /* validation can fall back to the service User-Agent */
      }
      try {
        await page.call('Page.bringToFront')
      } catch {
        /* a visible window still opens without focus control */
      }
      const dialogOpened = await openDouyinLoginDialog(page, isAlive)
      session.started = true
      return {
        ok: true,
        status: 'waiting',
        browser: browser.name,
        dialogOpened,
        message: dialogOpened
          ? `已在 ${browser.name} 中打开抖音扫码窗口；请等二维码显示出来后用抖音 App 扫码并确认登录。登录完成后会自动保存 Cookie 并关闭临时窗口。`
          : `已在 ${browser.name} 中打开抖音；如果没看到登录框，请点右上角“登录”后用抖音 App 扫码。窗口可在设置页取消。`,
      }
    } catch (error) {
      const wasCancelled = session.closed && session.closedIntentionally
      await this.closeSession(session, true)
      if (wasCancelled) {
        return { ok: false, status: 'cancelled', message: '抖音扫码登录已取消' }
      }
      return { ok: false, message: `打开扫码浏览器失败：${String(error?.message ?? error)}` }
    }
  }

  async poll() {
    const session = this.session
    if (session === undefined || session.page === undefined || !session.started) {
      return { ok: false, status: 'idle', message: '当前没有正在进行的抖音扫码登录' }
    }
    if (session.closed) return { ok: false, status: 'cancelled', message: '抖音扫码登录已取消' }
    if (session.exited || session.page.closed) {
      await this.closeSession(session, false)
      return { ok: false, status: 'expired', message: '扫码浏览器已关闭；如果还没登录成功，请重新点击扫码登录' }
    }
    if (Date.now() - session.openedAt > LOGIN_TIMEOUT_MS) {
      await this.closeSession(session, true)
      return { ok: false, status: 'expired', message: '扫码登录超时，请重新点击扫码登录' }
    }
    let result
    try {
      result = await session.page.call('Network.getAllCookies')
    } catch (error) {
      if (session.exited || session.page.closed) {
        await this.closeSession(session, false)
        return { ok: false, status: 'expired', message: '扫码浏览器已关闭；如果还没登录成功，请重新点击扫码登录' }
      }
      throw error
    }
    const collected = collectDouyinCookies(result.cookies)
    if (!collected.hasSession) {
      return { ok: true, status: 'waiting', browser: session.browser.name }
    }
    return {
      ok: true,
      status: 'candidate',
      cookie: collected.cookie,
      cookieNames: collected.cookieNames,
      userAgent: session.userAgent,
    }
  }

  async cancel() {
    this.generation += 1
    const session = this.session
    if (session === undefined) return { ok: true, status: 'cancelled', message: '没有正在进行的抖音扫码登录' }
    await this.closeSession(session, true)
    return { ok: true, status: 'cancelled', message: '已取消抖音扫码登录' }
  }

  async complete() {
    const session = this.session
    if (session === undefined) return
    await this.closeSession(session, true)
  }

  async closeSession(session, intentional) {
    if (session.closed) return
    session.closed = true
    session.closedIntentionally = intentional
    try {
      await session.page?.call('Browser.close', {}, 2000)
    } catch {
      /* the browser can close before answering the command */
    }
    try {
      session.page?.close()
    } catch {
      /* already closed */
    }
    await delay(250)
    stopProcessTree(session.child)
    await delay(350)
    if (this.session === session) this.session = undefined
    try {
      await rm(session.userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
    } catch {
      /* Windows can keep a profile file locked briefly after the browser exits. */
    }
  }
}
