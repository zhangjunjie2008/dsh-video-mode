/**
 * Browser-assisted sign-in for Douyin, X (Twitter) and Instagram.
 *
 * These sites' web login flows are protected by browser fingerprints and are
 * deliberately not reproduced here. Instead, this module opens a real, clean
 * Chromium window with an isolated profile, lets the user complete the site's
 * own login (QR scan / password / 2FA), and reads the resulting session cookies.
 * No bypass or CAPTCHA handling is attempted.
 *
 * Two engine modes share the window lifecycle:
 * - Douyin keeps its original temporary-profile QR flow over localhost CDP
 *   (Node built-in WebSocket + a random loopback debugging port).
 * - X / Instagram use "quiet login": a normal browser window WITHOUT any
 *   --remote-debugging-* flags (no automation fingerprint for risk control).
 *   start() returns waiting immediately; while the window is open poll()
 *   returns waiting; once the user closes the window, poll() decrypts the
 *   session cookies from the persistent profile on disk (browser-cookie-read.js,
 *   zero npm dependencies) and reports candidate / expired.
 *   A persistent profile directory can be supplied (from settings); when it is
 *   empty X/IG fall back to a default persistent directory (never a throwaway
 *   temp profile), so the login survives across runs.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readChromiumCookies } from './browser-cookie-read.js'

export const DOUYIN_LOGIN_URL = 'https://www.douyin.com/jingxuan'
export const X_LOGIN_URL = 'https://x.com/login'
export const INSTAGRAM_LOGIN_URL = 'https://www.instagram.com/accounts/login/'
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000
const START_TIMEOUT_MS = 20000

/**
 * Settings keys (owned by the settings workstation) that control the dedicated
 * login window. They are read here by convention from a settings snapshot; the
 * settings store validates/persists them. Keeping the names in one place makes
 * the cross-workstation contract explicit and easy to align.
 * - loginProfileDir: optional persistent browser profile directory. When empty,
 *   Douyin uses a throwaway temporary profile (deleted on close) while X/IG
 *   fall back to defaultLoginProfileDir() so their login persists.
 * - loginBrowser: 'auto' | 'edge' | 'chrome' preference for the login window.
 */
export const LOGIN_PROFILE_DIR_SETTING = 'loginProfileDir'
export const LOGIN_BROWSER_SETTING = 'loginBrowser'

/** Read the dedicated-login-window options from a settings snapshot. */
export function readLoginWindowSettings(settings) {
  const source = settings !== null && typeof settings === 'object' ? settings : {}
  const rawDir = source[LOGIN_PROFILE_DIR_SETTING]
  const profileDir = typeof rawDir === 'string' && rawDir.trim() !== '' ? rawDir.trim() : undefined
  const rawBrowser = String(source[LOGIN_BROWSER_SETTING] ?? '').toLowerCase()
  const browser = rawBrowser === 'edge' || rawBrowser === 'chrome' ? rawBrowser : 'auto'
  return { profileDir, browser }
}

/**
 * Default persistent profile directory for the quiet X/IG login window, used
 * when settings leave loginProfileDir empty. Lives under the user's app-data
 * area (never a temp dir, never deleted on close) and outside ~/.dsh so it
 * satisfies the settings-store directory safety rules if the user adopts it.
 */
export function defaultLoginProfileDir() {
  const appData =
    process.platform === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(appData, 'dsh-video-mode', 'login-profile')
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function findBrowserExecutable({ prefer = 'auto', browserPath } = {}) {
  if (typeof browserPath === 'string' && browserPath !== '' && existsSync(browserPath)) {
    return { path: browserPath, name: '自定义浏览器' }
  }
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
  const found = []
  for (const [base, suffix, name] of candidates) {
    if (typeof base !== 'string' || base === '') continue
    const path = join(base, suffix)
    if (existsSync(path)) found.push({ path, name })
  }
  if (found.length === 0) return undefined
  if (prefer === 'chrome') {
    const chrome = found.find((browser) => /chrome|chromium/iu.test(browser.name))
    if (chrome !== undefined) return chrome
  }
  if (prefer === 'edge') {
    const edge = found.find((browser) => /edge/iu.test(browser.name))
    if (edge !== undefined) return edge
  }
  return found[0]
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
      if (Number.isFinite(cookie.expires) && cookie.expires * 1000 <= now && cookie.expires > 0) return false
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

/**
 * Generic cookie collection for a set of registrable domains. Filters by domain
 * and expiry, deduplicates by name (longest path wins), and reports whether any
 * of the platform's session cookies is present. Pure function on CDP output.
 */
export function collectSocialCookies(cookies, { domains, sessionNames, now = Date.now() }) {
  const bases = (Array.isArray(domains) ? domains : []).map((domain) => String(domain).toLowerCase().replace(/^\./u, ''))
  const matchesDomain = (raw) => {
    const domain = String(raw ?? '').toLowerCase().replace(/^\./u, '')
    return bases.some((base) => domain === base || domain.endsWith(`.${base}`))
  }
  const relevant = (Array.isArray(cookies) ? cookies : [])
    .filter((cookie) => {
      if (typeof cookie?.name !== 'string' || cookie.name === '' || typeof cookie.value !== 'string') return false
      if (!matchesDomain(cookie.domain)) return false
      if (Number.isFinite(cookie.expires) && cookie.expires > 0 && cookie.expires * 1000 <= now) return false
      return true
    })
    .sort(
      (left, right) =>
        String(right.path ?? '').length - String(left.path ?? '').length ||
        String(left.name).localeCompare(String(right.name)),
    )
  const chosen = new Map()
  for (const cookie of relevant) {
    if (!chosen.has(cookie.name)) chosen.set(cookie.name, cookie)
  }
  const list = [...chosen.values()]
  return {
    cookie: list.map((cookie) => `${cookie.name}=${cookie.value}`).join('; '),
    cookieNames: list.map((cookie) => cookie.name),
    hasSession: (Array.isArray(sessionNames) ? sessionNames : []).some((name) => chosen.has(name)),
  }
}

/** X session cookies: auth_token is the login marker; ct0 is the CSRF token. */
export function collectXCookies(cookies, now = Date.now()) {
  return collectSocialCookies(cookies, { domains: ['x.com', 'twitter.com'], sessionNames: ['auth_token'], now })
}

/** Instagram session cookies: sessionid is the login marker; csrftoken/ds_user_id assist APIs. */
export function collectInstagramCookies(cookies, now = Date.now()) {
  return collectSocialCookies(cookies, { domains: ['instagram.com'], sessionNames: ['sessionid'], now })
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

async function waitForDevToolsPort(userDataDir, isAlive, messages = {}) {
  const exitedMessage = messages.exited ?? '扫码浏览器提前退出'
  const timeoutMessage = messages.timeout ?? '等待扫码浏览器启动超时'
  const file = join(userDataDir, 'DevToolsActivePort')
  const until = Date.now() + START_TIMEOUT_MS
  while (Date.now() < until) {
    try {
      const [port] = (await readFile(file, 'utf8')).trim().split(/\r?\n/u)
      if (/^\d+$/u.test(port ?? '')) return Number(port)
    } catch {
      /* Chromium writes the file once its debugging endpoint is ready. */
    }
    if (!isAlive()) throw new Error(exitedMessage)
    await delay(120)
  }
  throw new Error(timeoutMessage)
}

async function findLoginPage(port, isAlive, messages = {}) {
  const exitedMessage = messages.exited ?? '扫码浏览器提前退出'
  const notFoundMessage = messages.notFound ?? '没有找到扫码登录页面'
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
    if (!isAlive()) throw new Error(exitedMessage)
    await delay(150)
  }
  throw new Error(notFoundMessage)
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

function stopProcessTree(child, spawnImpl = spawn) {
  if (child === undefined || child.exitCode !== null || child.killed) return
  if (process.platform === 'win32' && Number.isInteger(child.pid)) {
    try {
      const killer = spawnImpl('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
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

/**
 * Per-platform login descriptors. `collect` decides when the user is signed in;
 * `openDialog` (Douyin only) drives the site's own login panel open. `messages`
 * keeps each platform's user-facing wording. The shared engine below consumes
 * these so the browser lifecycle is written once. `quiet: true` (X/Instagram)
 * selects the no-CDP mode: a normal window, cookies read after it is closed.
 */
const LOGIN_TARGETS = Object.freeze({
  douyin: {
    platform: 'douyin',
    loginUrl: DOUYIN_LOGIN_URL,
    tempPrefix: 'dsh-douyin-login-',
    collect: collectDouyinCookies,
    openDialog: openDouyinLoginDialog,
    helperMessages: { exited: '扫码浏览器提前退出', timeout: '等待扫码浏览器启动超时', notFound: '没有找到扫码登录页面' },
    messages: {
      noBrowser: '没有找到 Microsoft Edge 或 Google Chrome，请安装后再试',
      profileCreateFail: (detail) => `无法创建扫码浏览器临时配置：${detail}`,
      cancelled: '抖音扫码登录已取消',
      startOpened: (name) =>
        `已在 ${name} 中打开抖音扫码窗口；请等二维码显示出来后用抖音 App 扫码并确认登录。登录完成后会自动保存 Cookie 并关闭临时窗口。`,
      startFallback: (name) =>
        `已在 ${name} 中打开抖音；如果没看到登录框，请点右上角“登录”后用抖音 App 扫码。窗口可在设置页取消。`,
      startFail: (detail) => `打开扫码浏览器失败：${detail}`,
      pollIdle: '当前没有正在进行的抖音扫码登录',
      browserClosed: '扫码浏览器已关闭；如果还没登录成功，请重新点击扫码登录',
      loginTimeout: '扫码登录超时，请重新点击扫码登录',
      cancelNone: '没有正在进行的抖音扫码登录',
      cancelDone: '已取消抖音扫码登录',
    },
  },
  x: {
    platform: 'x',
    loginUrl: X_LOGIN_URL,
    tempPrefix: 'dsh-x-login-',
    quiet: true,
    collect: collectXCookies,
    openDialog: undefined,
    helperMessages: { exited: '登录浏览器提前退出', timeout: '等待登录浏览器启动超时', notFound: '没有找到 X 登录页面' },
    messages: {
      noBrowser: '没有找到 Microsoft Edge 或 Google Chrome，请安装后再试',
      profileCreateFail: (detail) => `无法创建登录浏览器配置目录：${detail}`,
      cancelled: 'X 登录已取消',
      startOpened: (name) =>
        `已在 ${name} 中打开 X 登录窗口；请用你自己的账号完成登录（含两步验证）。登录完成后直接关闭窗口，插件会自动读取并保存登录态。窗口可在设置页取消。`,
      startFallback: (name) =>
        `已在 ${name} 中打开 X 登录窗口；请用你自己的账号完成登录。登录完成后直接关闭窗口，插件会自动读取并保存登录态。窗口可在设置页取消。`,
      startFail: (detail) => `打开登录浏览器失败：${detail}`,
      pollIdle: '当前没有正在进行的 X 登录',
      browserClosed: '登录浏览器已关闭；如果还没登录成功，请重新点击登录',
      noSessionAfterClose: '未检测到登录态，请重新登录',
      loginTimeout: 'X 登录超时，请重新点击登录',
      cancelNone: '没有正在进行的 X 登录',
      cancelDone: '已取消 X 登录',
    },
  },
  instagram: {
    platform: 'instagram',
    loginUrl: INSTAGRAM_LOGIN_URL,
    tempPrefix: 'dsh-ig-login-',
    quiet: true,
    collect: collectInstagramCookies,
    openDialog: undefined,
    helperMessages: { exited: '登录浏览器提前退出', timeout: '等待登录浏览器启动超时', notFound: '没有找到 Instagram 登录页面' },
    messages: {
      noBrowser: '没有找到 Microsoft Edge 或 Google Chrome，请安装后再试',
      profileCreateFail: (detail) => `无法创建登录浏览器配置目录：${detail}`,
      cancelled: 'Instagram 登录已取消',
      startOpened: (name) =>
        `已在 ${name} 中打开 Instagram 登录窗口；请用你自己的账号完成登录（含两步验证）。登录完成后直接关闭窗口，插件会自动读取并保存登录态。窗口可在设置页取消。`,
      startFallback: (name) =>
        `已在 ${name} 中打开 Instagram 登录窗口；请用你自己的账号完成登录。登录完成后直接关闭窗口，插件会自动读取并保存登录态。窗口可在设置页取消。`,
      startFail: (detail) => `打开登录浏览器失败：${detail}`,
      pollIdle: '当前没有正在进行的 Instagram 登录',
      browserClosed: '登录浏览器已关闭；如果还没登录成功，请重新点击登录',
      noSessionAfterClose: '未检测到登录态，请重新登录',
      loginTimeout: 'Instagram 登录超时，请重新点击登录',
      cancelNone: '没有正在进行的 Instagram 登录',
      cancelDone: '已取消 Instagram 登录',
    },
  },
})

/**
 * Shared dedicated-window login engine. Opens an isolated Chromium window,
 * waits for the platform's session cookie, and returns it for credential
 * storage. Cookie values are only returned to the caller for durable storage;
 * they are never logged. A persistent profile (options.profileDir) is kept on
 * close; a temporary profile is removed.
 *
 * Targets marked `quiet` (X / Instagram) skip CDP entirely: the window opens
 * without any --remote-debugging-* flag, start() returns waiting immediately,
 * and poll() reads the cookies from the persistent profile once the user has
 * closed the window (zero-dependency decryption, see browser-cookie-read.js).
 * Douyin keeps the original CDP flow (waitForDevToolsPort → findLoginPage →
 * CdpConnection → Network.getAllCookies polling).
 *
 * Test seams: options.spawn injects the child_process spawn implementation and
 * options.cookieReader injects the profile cookie reader; production callers
 * pass neither.
 */
export class DedicatedWindowLogin {
  constructor(platform, options = {}) {
    const target = LOGIN_TARGETS[platform]
    if (target === undefined) throw new Error(`不支持的登录平台：${String(platform)}`)
    this.target = target
    this.quiet = target.quiet === true
    const rawProfileDir = typeof options.profileDir === 'string' ? options.profileDir.trim() : ''
    // Quiet targets always keep a persistent profile: an explicit directory
    // from settings, or the default app-data directory. Douyin keeps its
    // throwaway temp profile when no directory is configured.
    this.profileDir = rawProfileDir !== '' ? rawProfileDir : this.quiet ? defaultLoginProfileDir() : undefined
    this.browserPrefer = options.browser === 'edge' || options.browser === 'chrome' ? options.browser : 'auto'
    this.browserPath = typeof options.browserPath === 'string' && options.browserPath !== '' ? options.browserPath : undefined
    this.loginTimeoutMs = Number.isFinite(options.loginTimeoutMs) && options.loginTimeoutMs > 0 ? options.loginTimeoutMs : LOGIN_TIMEOUT_MS
    this.spawnImpl = typeof options.spawn === 'function' ? options.spawn : spawn
    this.cookieReader = typeof options.cookieReader === 'function' ? options.cookieReader : readChromiumCookies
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
    if (generation !== this.generation) return { ok: false, status: 'cancelled', message: this.target.messages.cancelled }
    const browser = findBrowserExecutable({ prefer: this.browserPrefer, browserPath: this.browserPath })
    if (browser === undefined) {
      return { ok: false, message: this.target.messages.noBrowser }
    }
    const persistent = this.profileDir !== undefined
    let userDataDir
    try {
      if (persistent) {
        userDataDir = resolve(this.profileDir)
        await mkdir(userDataDir, { recursive: true })
      } else {
        userDataDir = await mkdtemp(join(tmpdir(), this.target.tempPrefix))
      }
    } catch (error) {
      return { ok: false, message: this.target.messages.profileCreateFail(String(error?.message ?? error)) }
    }
    if (generation !== this.generation) {
      if (!persistent) await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, status: 'cancelled', message: this.target.messages.cancelled }
    }
    // Quiet mode: a normal window with the login URL as a plain argument and
    // NO debugging endpoint at all (no automation fingerprint for risk control).
    const args = [
      `--user-data-dir=${userDataDir}`,
      ...(this.quiet
        ? []
        : ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--remote-allow-origins=*']),
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-background-networking',
      '--window-size=1080,760',
      ...(this.quiet ? [this.target.loginUrl] : [`--app=${this.target.loginUrl}`]),
    ]
    const session = {
      browser,
      userDataDir,
      persistent,
      child: undefined,
      page: undefined,
      openedAt: Date.now(),
      closed: false,
      exited: false,
      started: false,
      userAgent: undefined,
      spawnError: undefined,
    }
    this.session = session
    try {
      const child = this.spawnImpl(browser.path, args, {
        windowsHide: false,
        detached: false,
        stdio: 'ignore',
      })
      session.child = child
      child.once('error', (error) => {
        session.spawnError = error
        session.exited = true
      })
      child.once('exit', () => {
        session.exited = true
      })
      if (this.quiet) {
        // No CDP handshake: the window is up and the user logs in manually.
        // The session cookie is read from disk after they close the window.
        session.started = true
        return {
          ok: true,
          status: 'waiting',
          browser: browser.name,
          dialogOpened: true,
          message: this.target.messages.startOpened(browser.name),
        }
      }
      const isAlive = () => !session.closed && !session.exited
      const port = await waitForDevToolsPort(userDataDir, isAlive, this.target.helperMessages)
      const target = await findLoginPage(port, isAlive, this.target.helperMessages)
      const page = await CdpConnection.connect(target.webSocketDebuggerUrl)
      if (!isAlive()) throw new Error(this.target.helperMessages.exited)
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
      const dialogOpened = this.target.openDialog === undefined ? true : await this.target.openDialog(page, isAlive)
      session.started = true
      return {
        ok: true,
        status: 'waiting',
        browser: browser.name,
        dialogOpened,
        message: dialogOpened ? this.target.messages.startOpened(browser.name) : this.target.messages.startFallback(browser.name),
      }
    } catch (error) {
      const wasCancelled = session.closed && session.closedIntentionally
      await this.closeSession(session, true)
      if (wasCancelled) {
        return { ok: false, status: 'cancelled', message: this.target.messages.cancelled }
      }
      return { ok: false, message: this.target.messages.startFail(String(error?.message ?? error)) }
    }
  }

  async poll() {
    const session = this.session
    if (session === undefined || !session.started || (!this.quiet && session.page === undefined)) {
      return { ok: false, status: 'idle', message: this.target.messages.pollIdle }
    }
    if (session.closed) return { ok: false, status: 'cancelled', message: this.target.messages.cancelled }
    if (this.quiet) return this.pollQuietSession(session)
    if (session.exited || session.page.closed) {
      await this.closeSession(session, false)
      return { ok: false, status: 'expired', message: this.target.messages.browserClosed }
    }
    if (Date.now() - session.openedAt > this.loginTimeoutMs) {
      await this.closeSession(session, true)
      return { ok: false, status: 'expired', message: this.target.messages.loginTimeout }
    }
    let result
    try {
      result = await session.page.call('Network.getAllCookies')
    } catch (error) {
      if (session.exited || session.page.closed) {
        await this.closeSession(session, false)
        return { ok: false, status: 'expired', message: this.target.messages.browserClosed }
      }
      throw error
    }
    const collected = this.target.collect(result.cookies)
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

  /**
   * Quiet-mode poll (X / Instagram). While the window is alive: waiting (with
   * the shared loginTimeoutMs budget). Once the user closes the window: decrypt
   * the profile's cookies and let the platform collector decide — candidate
   * when the session cookie is present, otherwise expired asking for a re-login.
   * A detected candidate is cached on the session and returned again on every
   * later poll (without re-reading the cookie database) until complete() or
   * cancel() closes the session: the caller may need several polls while it
   * re-verifies the account, and tearing the session down on the first
   * candidate would turn those follow-up polls into a misleading idle error.
   */
  async pollQuietSession(session) {
    if (session.exited) {
      if (session.pendingCandidate !== undefined) return session.pendingCandidate
      if (session.spawnError !== undefined) {
        const detail = String(session.spawnError?.message ?? session.spawnError)
        await this.closeSession(session, false)
        return { ok: false, status: 'expired', message: this.target.messages.startFail(detail) }
      }
      let cookies = []
      try {
        cookies = await this.cookieReader(session.userDataDir)
      } catch {
        /* an unreadable profile is treated as "no login state detected" */
      }
      const collected = this.target.collect(cookies)
      if (collected.hasSession) {
        // Keep the session (and its persistent profile) alive so repeated
        // polls keep yielding this same candidate until complete()/cancel().
        session.pendingCandidate = {
          ok: true,
          status: 'candidate',
          cookie: collected.cookie,
          cookieNames: collected.cookieNames,
          userAgent: session.userAgent,
        }
        return session.pendingCandidate
      }
      await this.closeSession(session, false)
      return { ok: false, status: 'expired', message: this.target.messages.noSessionAfterClose }
    }
    if (Date.now() - session.openedAt > this.loginTimeoutMs) {
      await this.closeSession(session, true)
      return { ok: false, status: 'expired', message: this.target.messages.loginTimeout }
    }
    return { ok: true, status: 'waiting', browser: session.browser.name }
  }

  async cancel() {
    this.generation += 1
    const session = this.session
    if (session === undefined) return { ok: true, status: 'cancelled', message: this.target.messages.cancelNone }
    await this.closeSession(session, true)
    return { ok: true, status: 'cancelled', message: this.target.messages.cancelDone }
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
    stopProcessTree(session.child, this.spawnImpl)
    await delay(350)
    if (this.session === session) this.session = undefined
    // A persistent profile is the user's durable login store: never delete it.
    if (session.persistent) return
    try {
      await rm(session.userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 })
    } catch {
      /* Windows can keep a profile file locked briefly after the browser exits. */
    }
  }
}

/** Douyin QR sign-in (temporary profile). Preserves the original public API. */
export class DouyinBrowserLogin extends DedicatedWindowLogin {
  constructor() {
    super('douyin')
  }
}

/**
 * X / Instagram dedicated-window sign-in. Construct with the platform and an
 * optional { profileDir, browser, browserPath } taken from settings via
 * readLoginWindowSettings(). Same start/poll/cancel/complete contract as Douyin,
 * but in quiet mode: no CDP debugging port; start() returns waiting right away
 * and poll() yields candidate/expired only after the user closes the window
 * (cookies are then decrypted from the persistent profile). A detected
 * candidate stays pollable until complete()/cancel() so the caller can retry
 * account verification. An empty profileDir falls back to
 * defaultLoginProfileDir() instead of a throwaway temp profile.
 */
export class SocialBrowserLogin extends DedicatedWindowLogin {
  constructor(platform, options = {}) {
    if (platform !== 'x' && platform !== 'instagram') {
      throw new Error(`SocialBrowserLogin 只支持 x 或 instagram，收到：${String(platform)}`)
    }
    super(platform, options)
  }
}

/** Convenience factory for the social login entry point. */
export function createSocialBrowserLogin(platform, options = {}) {
  return new SocialBrowserLogin(platform, options)
}
