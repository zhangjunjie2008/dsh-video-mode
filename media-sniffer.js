/**
 * CocoCut-style browser media-stream sniffing fallback for download_video.
 *
 * Runs entirely inside the Host backend: launches a temporary, isolated headless
 * Edge/Chrome browser over CDP, navigates to the page, lets its <video> elements
 * play and records media network requests (m3u8/mpd manifests and media files).
 * It never extracts or returns page text, titles, comments or frames — only
 * candidate media stream URLs to the downloader in the backend.
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

export const SNIFF_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'

const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|svg|ico|bmp|avif)(?:$|\?)/iu
const ASSET_EXT_RE = /\.(?:css|js|mjs|woff2?|ttf|otf|wasm)(?:$|\?)/iu
const SEGMENT_RE = /\.(?:ts|m4s|f4s)(?:$|\?)/iu

function isNonMediaResource(url, mimeType) {
  const mime = String(mimeType || '').toLowerCase()
  if (mime.startsWith('video/') || mime.startsWith('audio/') || mime.includes('mpegurl') || mime.includes('dash+xml')) return false
  if (mime.startsWith('image/') || mime.startsWith('font/') || mime.includes('javascript')) return true
  if (ASSET_EXT_RE.test(url)) return true
  if (IMAGE_EXT_RE.test(url) && mime !== '') return true
  return false
}

/** Classify a captured network item into a coarse media kind (or null to skip). */
export function classifyMediaKind(item) {
  const url = String(item?.url || '')
  if (!/^https?:\/\//iu.test(url) || url.startsWith('data:') || url.startsWith('blob:')) return null
  const mime = String(item.mimeType || '').toLowerCase()
  if (isNonMediaResource(url, mime)) return null
  let pathname = url
  try { pathname = new URL(url).pathname.toLowerCase() } catch { /* keep raw */ }
  const isSegment = SEGMENT_RE.test(pathname) || /[?&](?:seg|segment)=\d+/iu.test(url)
  if (mime.includes('mpegurl') || /\.m3u8(?:$|\?)/iu.test(url) || pathname.endsWith('.m3u8')) return 'hls'
  if (mime.includes('dash+xml') || pathname.endsWith('.mpd')) return 'dash'
  if (mime.startsWith('audio/') || /\.(?:mp3|m4a|aac|ogg|oga|opus|wav|flac)$/.test(pathname)) {
    return isSegment ? 'segment' : 'audio'
  }
  if (mime.startsWith('video/') || /\.(?:mp4|m4v|webm|mov|mkv|flv)$/.test(pathname)) {
    return isSegment ? 'segment' : 'video'
  }
  if (item.resourceType === 'Media' && !isSegment) return 'video'
  return null
}

/**
 * Rank candidate media streams so the most complete/highest-quality stream is
 * tried first (master/stream playlists > full video files > DASH > audio).
 * Pure function, easy to unit test.
 */
export function rankMediaCandidates(items, { audioOnly = false, limit = 6 } = {}) {
  const map = new Map()
  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw || typeof raw.url !== 'string') continue
    const cleanUrl = raw.url.split('#')[0]
    if (map.has(cleanUrl)) {
      const prev = map.get(cleanUrl)
      prev.hits += 1
      prev.contentLength = Math.max(prev.contentLength, Number(raw.contentLength) || 0)
      if (!prev.mimeType && raw.mimeType) prev.mimeType = raw.mimeType
    } else {
      map.set(cleanUrl, {
        url: cleanUrl,
        mimeType: raw.mimeType || '',
        contentLength: Number(raw.contentLength) || 0,
        resourceType: raw.resourceType || '',
        hits: 1,
      })
    }
  }

  const ranked = []
  for (const entry of map.values()) {
    const kind = classifyMediaKind(entry)
    if (kind === null || kind === 'segment') continue
    let score = 0
    const sizeBonus = Math.min(Math.log10(Math.max(entry.contentLength, 1)), 8) * 20
    if (audioOnly) {
      if (kind === 'audio') {
        score = 1000 + sizeBonus + (/\.mp3(?:$|\?)/iu.test(entry.url) ? 40 : 0)
      } else if (kind === 'hls') {
        score = 650 + sizeBonus
      } else if (kind === 'video') {
        score = 300 + sizeBonus
      } else {
        score = 200
      }
    } else if (kind === 'hls') {
      score = 1100 + sizeBonus
    } else if (kind === 'video') {
      score = 900 + sizeBonus
    } else if (kind === 'dash') {
      score = 850
    } else {
      score = 50
    }
    score += Math.min(entry.hits, 15)
    ranked.push({ url: entry.url, kind, score: Math.round(score), bytes: entry.contentLength })
  }
  ranked.sort((a, b) => b.score - a.score || b.bytes - a.bytes)
  return ranked.slice(0, Math.max(1, limit))
}

function onPath(binary) {
  const dirs = String(process.env.PATH || '').split(delimiter).filter(Boolean)
  for (const dir of dirs) {
    const candidate = join(dir, binary)
    if (existsSync(candidate)) return candidate
    if (process.platform === 'win32' && !candidate.toLowerCase().endsWith('.exe')) {
      const exe = `${candidate}.exe`
      if (existsSync(exe)) return exe
    }
  }
  return undefined
}

/** Locate an installed Edge / Chrome / Chromium executable on Windows, macOS or Linux. */
export function findBrowserExecutable(env = process.env) {
  const custom = String(env.DSH_VIDEO_MODE_BROWSER || '').trim()
  if (custom !== '' && existsSync(custom)) return custom
  const home = env.LOCALAPPDATA || ''
  const candidates = []
  if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      home !== '' ? join(home, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      home !== '' ? join(home, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    )
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    )
  } else {
    for (const name of ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'msedge']) {
      const p = onPath(name)
      if (p !== undefined) return p
    }
  }
  for (const p of candidates) {
    if (p !== '' && existsSync(p)) return p
  }
  if (process.platform === 'win32') {
    return onPath('msedge.exe') ?? onPath('chrome.exe')
  }
  return undefined
}

class CdpSession {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.handlers = new Set()
    ws.addEventListener('message', (event) => {
      let msg
      try {
        const raw = typeof event.data === 'string' ? event.data : String(event.data)
        msg = JSON.parse(raw)
      } catch {
        return
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error !== undefined) reject(new Error(msg.error.message || 'CDP error'))
        else resolve(msg.result ?? {})
      } else if (msg.method !== undefined) {
        for (const fn of this.handlers) {
          try { fn(msg.method, msg.params || {}) } catch { /* listener errors never break session */ }
        }
      }
    })
  }

  static connect(url, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      if (typeof WebSocket !== 'function') {
        reject(new Error('当前运行时不支持 WebSocket，无法使用浏览器抓流'))
        return
      }
      const ws = new WebSocket(url)
      const timer = setTimeout(() => {
        try { ws.close() } catch {}
        reject(new Error('连接浏览器调试接口超时'))
      }, timeoutMs)
      ws.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(new CdpSession(ws))
      }, { once: true })
      ws.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('浏览器调试 WebSocket 连接失败'))
      }, { once: true })
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.ws.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  on(fn) {
    this.handlers.add(fn)
  }

  close() {
    for (const { reject } of this.pending.values()) reject(new Error('CDP closed'))
    this.pending.clear()
    try { this.ws.close() } catch {}
  }
}

function parseCookiePairs(header) {
  const text = String(header ?? '').replace(/^\s*Cookie:\s*/iu, '').trim()
  if (text === '') return []
  const pairs = []
  for (const part of text.split(';')) {
    const i = part.indexOf('=')
    if (i <= 0) continue
    const name = part.slice(0, i).trim()
    const value = part.slice(i + 1).trim()
    if (name !== '' && !/[\r\n]/u.test(value)) pairs.push({ name, value })
  }
  return pairs
}

const PLAY_SCRIPT = `(() => {
  try {
    const vids = Array.from(document.querySelectorAll('video'));
    for (const v of vids) {
      try { v.muted = true; v.setAttribute('playsinline', ''); if (v.paused) v.play().catch(() => {}); } catch (e) {}
    }
    const playing = vids.some((v) => !v.paused);
    if (!playing) {
      const selectors = ['[aria-label="Play"]', '[aria-label="播放"]', 'button[class*="play"]', 'div[class*="play-icon"]', 'div[class*="btn-play"]'];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el) { try { el.click(); } catch (e) {} break; }
      }
    }
    return vids.length;
  } catch (e) { return 0; }
})()`

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function launchBrowser(profileDir, proxy, extraFlags, tempEnvDir) {
  const exe = findBrowserExecutable()
  if (exe === undefined) throw new Error('no browser found')
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--disable-gpu',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=1280,720',
    `--user-agent=${SNIFF_USER_AGENT}`,
    ...extraFlags,
    ...(proxy ? [`--proxy-server=${proxy}`] : []),
    ...(proxy === '' ? ['--no-proxy-server'] : []),
    'about:blank',
  ]
  const child = spawn(exe, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      ...(tempEnvDir ? { TMP: tempEnvDir, TEMP: tempEnvDir, TMPDIR: tempEnvDir } : {}),
    },
  })
  child.stderr.resume()

  const portFile = join(profileDir, 'DevToolsActivePort')
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break
    try {
      const text = await readFile(portFile, 'utf8')
      const lines = text.split(/\r?\n/u).map((s) => s.trim()).filter(Boolean)
      const port = Number(lines[0])
      if (Number.isInteger(port) && port > 0) return { child, port }
    } catch { /* file not written yet */ }
    await sleep(120)
  }
  await killBrowserChild(child)
  throw new Error('浏览器启动超时')
}

async function killBrowserChild(child) {
  if (!child || child.exitCode !== null) return
  const pid = child.pid
  try { child.kill('SIGKILL') } catch {}
  if (process.platform === 'win32' && Number.isInteger(pid)) {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000, windowsHide: true }) } catch {}
  } else if (pid) {
    // Ensure spawned process group / children do not linger.
    try { execFileSync('pkill', ['-TERM', '-P', String(pid)], { stdio: 'ignore', timeout: 3000 }) } catch {}
  }
}

/**
 * Open pageUrl in a temporary headless browser and return ranked media stream
 * candidates. Never returns page text, DOM content or images.
 */
export async function sniffPageMedia(pageUrl, {
  timeoutMs = 25000,
  cookieHeader,
  cookieDomains = [],
  proxy,
  audioOnly = false,
  signal,
  fallbackDir,
} = {}) {
  const startAt = Date.now()
  let profileBase = tmpdir()
  let profileDir
  const extraProfileDirs = []
  try {
    profileDir = await mkdtemp(join(profileBase, 'dsh-vm-sniff-'))
  } catch {
    profileBase = fallbackDir || process.cwd()
    await mkdir(profileBase, { recursive: true }).catch(() => {})
    profileDir = await mkdtemp(join(profileBase, '.dsh-vm-sniff-'))
  }

  let launched
  try {
    try {
      launched = await launchBrowser(profileDir, proxy, [], profileDir)
    } catch (firstLaunchErr) {
      // Some sandboxed Windows hosts need --no-sandbox or legacy --headless flag.
      const fallbackProfile = fallbackDir && fallbackDir !== ''
        ? await mkdtemp(join(fallbackDir, '.dsh-vm-sniff-'))
        : profileDir
      if (fallbackProfile !== profileDir) extraProfileDirs.push(fallbackProfile)
      try {
        launched = await launchBrowser(fallbackProfile, proxy, ['--no-sandbox', '--disable-dev-shm-usage'], fallbackProfile)
      } catch {
        throw firstLaunchErr
      }
    }

    const listRes = await fetch(`http://127.0.0.1:${launched.port}/json/list`)
    const targets = await listRes.json()
    const pageTarget = (Array.isArray(targets) ? targets : []).find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      ?? (Array.isArray(targets) ? targets[0] : undefined)
    if (!pageTarget || !pageTarget.webSocketDebuggerUrl) throw new Error('浏览器没有可用页面目标')

    const session = await CdpSession.connect(pageTarget.webSocketDebuggerUrl)
    const captured = []
    try {
      session.on((method, params) => {
        if (method === 'Network.requestWillBeSent') {
          const url = params.request?.url
          if (typeof url !== 'string') return
          captured.push({ url, resourceType: params.type || '', mimeType: '', contentLength: 0 })
        } else if (method === 'Network.responseReceived') {
          const r = params.response
          if (!r || typeof r.url !== 'string') return
          const headers = r.headers || {}
          const lenRaw = headers['content-length'] ?? headers['Content-Length'] ?? headers['CONTENT-LENGTH']
          const len = Number(Array.isArray(lenRaw) ? lenRaw[0] : lenRaw) || 0
          captured.push({ url: r.url, mimeType: r.mimeType || '', contentLength: len, resourceType: params.type || '' })
        }
      })

      await session.send('Network.enable', { maxPostDataSize: 0 })
      await session.send('Page.enable')
      await session.send('Runtime.enable')
      await session.send('Emulation.setUserAgentOverride', { userAgent: SNIFF_USER_AGENT })

      const pairs = parseCookiePairs(cookieHeader)
      if (pairs.length > 0) {
        let pageHostname = ''
        try { pageHostname = new URL(pageUrl).hostname } catch { /* ignore */ }
        const domains = cookieDomains.length > 0 ? cookieDomains : [pageHostname ? `.${pageHostname.replace(/^www\./u, '')}` : pageHostname]
        for (const domain of domains.filter(Boolean)) {
          for (const pair of pairs.slice(0, 80)) {
            try {
              await session.send('Network.setCookie', { ...pair, domain, path: '/', secure: true })
            } catch { /* ignore individual cookie failures */ }
          }
        }
      }

      await session.send('Page.navigate', { url: pageUrl })

      // Let media load; poll and trigger playback, stopping early once we have a
      // strong candidate and at least 7 seconds of network observation.
      let lastPlay = 0
      while (Date.now() - startAt < timeoutMs) {
        if (signal?.aborted) throw new Error('下载已取消')
        const elapsed = Date.now() - startAt
        if (elapsed - lastPlay >= 1800) {
          lastPlay = elapsed
          try { await session.send('Runtime.evaluate', { expression: PLAY_SCRIPT, returnByValue: true }) } catch {}
        }
        const rankedSoFar = rankMediaCandidates(captured, { audioOnly, limit: 4 })
        if (rankedSoFar.length > 0 && elapsed >= 8000) {
          const top = rankedSoFar[0]
          // A playlist or sizeable media request is usually the main stream.
          if (top.kind === 'hls' || top.kind === 'dash' || top.bytes > 200000 || elapsed >= 14000) break
        }
        await sleep(300)
      }

      let finalUrl = pageUrl
      try {
        const loc = await session.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true })
        const href = loc?.result?.value
        if (typeof href === 'string' && href.startsWith('http')) finalUrl = href
      } catch { /* fallback to original pageUrl */ }

      return {
        finalUrl,
        candidates: rankMediaCandidates(captured, { audioOnly, limit: 6 }),
      }
    } finally {
      session.close()
    }
  } finally {
    if (launched?.child) await killBrowserChild(launched.child)
    // Give Chromium a brief moment to release profile locks before removing.
    await sleep(250)
    await rm(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {})
    for (const dir of extraProfileDirs) {
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {})
    }
  }
}
