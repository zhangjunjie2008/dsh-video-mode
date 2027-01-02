/**
 * YouTube support for video mode.
 *
 * Primary backend: a bundled yt-dlp binary (vendor/yt-dlp/yt-dlp.exe on
 * Windows; vendor/yt-dlp/yt-dlp on macOS/Linux when Python 3 is available).
 * It resolves signatures, formats, captions and metadata in one `-J` call.
 * Fallback backend: YouTube's own web/Innertube JSON (ANDROID/IOS clients),
 * used when yt-dlp is unavailable or fails.
 *
 * Network helper: when a proxy is configured through DSH_VIDEO_MODE_PROXY or
 * standard HTTP(S)_PROXY/ALL_PROXY variables, or (on Windows) the system proxy,
 * requests go through a small CONNECT tunnel. ffmpeg/ffprobe receive the same
 * proxy as `-http_proxy` by watch-core. This keeps YouTube usable behind local
 * proxies without changing the host process environment.
 */
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, delimiter, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAX_SUBTITLE_CHARS = 12000
const MAX_DESCRIPTION_CHARS = 1600
const YTDLP_TIMEOUT_MS = 90000
const YTDLP_MAX_BUFFER = 64 * 1024 * 1024

function truncate(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function formatClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
    : `${minutes}:${String(rest).padStart(2, '0')}`
}

function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&#x([0-9a-f]+);/giu, (_m, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16))
      } catch {
        return ''
      }
    })
    .replace(/&#(\d+);/gu, (_m, dec) => {
      try {
        return String.fromCodePoint(Number(dec))
      } catch {
        return ''
      }
    })
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&#39;/gu, "'")
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&nbsp;/gu, ' ')
    .replace(/&amp;/gu, '&')
}

/* -------------------------------------------------------------- URL parsing */

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/u

/**
 * Recognize a YouTube video URL (watch, youtu.be, shorts, live, embed, v,
 * youtube-nocookie) and normalize it to a canonical watch URL. Returns
 * undefined when the URL is not a single-video YouTube link.
 */
export function parseYoutubeUrl(rawUrl) {
  let url
  try {
    url = new URL(String(rawUrl ?? '').trim())
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  const host = url.hostname.toLowerCase()
  const isYoutube =
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtu.be' ||
    host === 'youtube-nocookie.com' ||
    host.endsWith('.youtube-nocookie.com')
  if (!isYoutube) return undefined
  let id
  if (host === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0]
  } else if (url.pathname === '/watch' || url.pathname === '/watch/') {
    id = url.searchParams.get('v') ?? undefined
  } else {
    const match = url.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/?#]+)/u)
    id = match?.[1]
  }
  if (typeof id !== 'string' || !VIDEO_ID.test(id)) return undefined
  return { videoId: id, canonicalUrl: `https://www.youtube.com/watch?v=${id}` }
}

/* --------------------------------------------------------------- Proxy/fetch */

let systemProxyCache

function envProxy() {
  for (const name of ['DSH_VIDEO_MODE_PROXY', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    const raw = String(process.env[name] ?? '').trim()
    if (raw === '') continue
    const value = /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `http://${raw}`
    try {
      const parsed = new URL(value)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href.replace(/\/$/u, '')
    } catch {
      /* ignore malformed proxy variables */
    }
  }
  return undefined
}

function windowsSystemProxy() {
  if (process.platform !== 'win32') return undefined
  if (systemProxyCache !== undefined && Date.now() - systemProxyCache.at < 60_000) return systemProxyCache.value
  let value
  try {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
    const query = (name) => {
      const out = execFileSync('reg', ['query', key, '/v', name], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
      const match = out.match(new RegExp(`\\b${name}\\s+REG_(?:DWORD|SZ)\\s+(\\S+)`, 'u'))
      return match?.[1] ?? ''
    }
    const enabled = query('ProxyEnable')
    if (enabled !== '' && Number(enabled) === 1) {
      const server = query('ProxyServer')
      if (server !== '') {
        let candidate = server
        if (server.includes('=')) {
          const parts = Object.fromEntries(
            server
              .split(';')
              .map((part) => part.split('='))
              .filter((pair) => pair.length === 2),
          )
          candidate = parts.https ?? parts.http ?? ''
        }
        if (candidate !== '') {
          candidate = candidate.includes('://') ? candidate : `http://${candidate}`
          try {
            const parsed = new URL(candidate)
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') value = parsed.href.replace(/\/$/u, '')
          } catch {
            /* ignore malformed system proxy */
          }
        }
      }
    }
  } catch {
    /* registry unavailable: behave as if no system proxy */
  }
  systemProxyCache = { at: Date.now(), value }
  return value
}

/** The HTTP(S) proxy to use for YouTube media and metadata, if any. */
export function resolveYoutubeProxy() {
  return envProxy() ?? windowsSystemProxy()
}

function proxyAuthHeader(proxy) {
  if (proxy.username === '' && proxy.password === '') return undefined
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
  return `Basic ${Buffer.from(credentials).toString('base64')}`
}

function connectTunnel(proxyUrl, targetHost, targetPort, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(proxyUrl)
    const mod = proxy.protocol === 'https:' ? https : http
    const headers = { Host: `${targetHost}:${targetPort}` }
    const auth = proxyAuthHeader(proxy)
    if (auth !== undefined) headers['Proxy-Authorization'] = auth
    const request = mod.request({
      hostname: proxy.hostname,
      port: Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
      timeout: timeoutMs,
    })
    let settled = false
    const done = (error, socket) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      if (error !== undefined) reject(error)
      else resolve(socket)
    }
    const onAbort = () => {
      request.destroy(new Error('已取消'))
      done(new Error('已取消'))
    }
    const timer = setTimeout(() => {
      request.destroy(new Error('代理连接超时'))
    }, timeoutMs)
    request.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        done(new Error(`代理 CONNECT 返回 HTTP ${response.statusCode}`))
        return
      }
      if (head !== undefined && head.length > 0) socket.unshift(head)
      done(undefined, socket)
    })
    request.once('error', (error) => done(error))
    request.once('timeout', () => {
      request.destroy(new Error('代理连接超时'))
    })
    if (signal !== undefined) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    request.end()
  })
}

function requestViaHttpsProxy(targetUrl, proxyUrl, { method = 'GET', headers = {}, body, signal, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const target = new URL(targetUrl)
    const targetPort = Number(target.port) || 443
    let settled = false
    let socket
    let request
    let timer
    const onAbort = () => fail(new Error('已取消'))
    const fail = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      try {
        request?.destroy()
      } catch {}
      try {
        socket?.destroy()
      } catch {}
      reject(error)
    }
    const succeed = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      resolve(value)
    }
    timer = setTimeout(() => fail(new Error('代理请求超时')), timeoutMs)
    if (signal !== undefined) {
      if (signal.aborted) {
        fail(new Error('已取消'))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    connectTunnel(proxyUrl, target.hostname, targetPort, signal, timeoutMs)
      .then((rawSocket) => {
        if (settled) {
          rawSocket.destroy()
          return
        }
        socket = rawSocket
        const tlsSocket = tls.connect({ socket, servername: target.hostname })
        tlsSocket.once('error', (error) => fail(error))
        tlsSocket.once('secureConnect', () => {
          if (settled) {
            tlsSocket.destroy()
            return
          }
          const requestHeaders = {
            Host: target.host,
            'Accept-Encoding': 'identity',
            Connection: 'close',
            ...headers,
          }
          let payload
          if (body !== undefined) {
            payload = typeof body === 'string' ? Buffer.from(body, 'utf8') : body
            requestHeaders['Content-Length'] = String(payload.length)
          }
          const agent = new http.Agent({ keepAlive: false })
          agent.createConnection = () => tlsSocket
          request = http.request(
            {
              hostname: target.hostname,
              port: targetPort,
              path: `${target.pathname}${target.search}`,
              method,
              headers: requestHeaders,
              agent,
            },
            (response) => {
              const chunks = []
              let total = 0
              response.on('data', (chunk) => {
                total += chunk.length
                if (total > maxBytes) {
                  response.destroy(new Error('响应过大'))
                  fail(new Error('响应过大'))
                  return
                }
                chunks.push(chunk)
              })
              response.once('error', (error) => fail(error))
              response.once('end', () => {
                succeed({
                  status: response.statusCode ?? 0,
                  headers: response.headers,
                  body: Buffer.concat(chunks).toString('utf8'),
                })
              })
            },
          )
          request.once('error', (error) => fail(error))
          request.end(payload)
        })
      })
      .catch((error) => fail(error))
  })
}

async function requestDirect(targetUrl, { method = 'GET', headers = {}, body, signal, timeoutMs, maxBytes }) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const merged = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
  const response = await fetch(targetUrl, {
    method,
    headers: { 'accept-encoding': 'identity', ...headers },
    ...(body === undefined ? {} : { body }),
    redirect: 'follow',
    signal: merged,
  })
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length > maxBytes) throw new Error('响应过大')
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers.entries()),
    body: buffer.toString('utf8'),
  }
}

/**
 * Fetch a URL as text, through the configured proxy when one exists.
 * Follows a small number of redirects and returns { status, headers, body }.
 */
export async function fetchYoutubeText(url, options = {}) {
  const { method = 'GET', headers = {}, body, signal, timeoutMs = 30000, maxBytes = 24 * 1024 * 1024, proxy } = options
  const activeProxy = proxy === undefined ? resolveYoutubeProxy() : proxy
  let target = url
  let currentMethod = method
  let currentBody = body
  for (let hop = 0; hop < 5; hop += 1) {
    const result =
      activeProxy === undefined
        ? await requestDirect(target, { method: currentMethod, headers, body: currentBody, signal, timeoutMs, maxBytes })
        : await requestViaHttpsProxy(target, activeProxy, {
            method: currentMethod,
            headers,
            body: currentBody,
            signal,
            timeoutMs,
            maxBytes,
          })
    const location = result.headers?.location ?? result.headers?.Location
    if (result.status >= 300 && result.status < 400 && typeof location === 'string' && location !== '') {
      target = new URL(location, target).href
      if (currentMethod !== 'HEAD' && result.status >= 301 && result.status <= 303) {
        currentMethod = 'GET'
        currentBody = undefined
      }
      continue
    }
    return result
  }
  throw new Error('重定向次数过多')
}

/* ------------------------------------------------------------- yt-dlp runner */

function onPathCommand(command) {
  const directories = String(process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const names =
    process.platform === 'win32' && !/\.[A-Za-z0-9]+$/u.test(command)
      ? [`${command}.exe`, `${command}.cmd`, `${command}.bat`]
      : [command]
  for (const directory of directories) {
    for (const name of names) {
      const candidate = join(directory, name)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * Locate yt-dlp: explicit env override first, then the copy bundled in this
 * package, then PATH. Bundled path is per-platform.
 */
export function resolveYtDlp() {
  for (const name of ['DSH_VIDEO_MODE_YTDLP', 'YT_DLP_PATH']) {
    const raw = String(process.env[name] ?? '').trim().replace(/^"(.*)"$/u, '$1')
    if (raw === '') continue
    if (isAbsolute(raw)) {
      if (existsSync(raw)) return { available: true, command: raw, source: name, bundled: false }
      continue
    }
    const found = onPathCommand(raw)
    if (found !== undefined) return { available: true, command: found, source: name, bundled: false }
  }
  const bundledName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
  const bundled = join(MODULE_DIR, 'vendor', 'yt-dlp', bundledName)
  if (existsSync(bundled)) {
    return {
      available: true,
      command: bundled,
      source: 'bundled',
      bundled: true,
      // Windows ships a standalone executable; elsewhere we ship the Python
      // zipapp, which needs python3 on PATH.
      pythonLauncher: process.platform === 'win32' ? undefined : 'python3',
    }
  }
  const found = onPathCommand('yt-dlp')
  if (found !== undefined) return { available: true, command: found, source: 'PATH', bundled: false }
  return { available: false, command: 'yt-dlp', source: 'configuration', bundled: false }
}

/**
 * Shared yt-dlp process runner with:
 * - UTF-8 stdio env + managed per-run temp dirs (PyInstaller unpacks reliably);
 * - one automatic retry inside a writable fallback directory when PyInstaller
 *   reports `Could not create temporary directory` (sandbox / AV policies);
 * - deterministic cleanup of temporary directories afterwards.
 */
async function runYtDlpManaged(runner, runnerArgs, {
  timeoutMs,
  signal,
  maxBuffer,
  fallbackDir,
  extraEnv,
  formatError,
}) {
  const tempDirs = []
  try {
    const runOnce = (tempDir) =>
      new Promise((resolvePromise, rejectPromise) => {
        execFile(
          runner,
          runnerArgs,
          {
            encoding: 'buffer',
            maxBuffer,
            timeout: timeoutMs,
            windowsHide: true,
            signal,
            env: {
              ...process.env,
              TMP: tempDir,
              TEMP: tempDir,
              TMPDIR: tempDir,
              PYTHONUTF8: '1',
              PYTHONIOENCODING: 'utf-8',
              NO_COLOR: '1',
              ...(extraEnv ?? {}),
            },
          },
          (error, out, err) => {
            const stdout = Buffer.isBuffer(out) ? out.toString('utf8') : String(out ?? '')
            const stderr = Buffer.isBuffer(err) ? err.toString('utf8') : String(err ?? '')
            if (error !== null) {
              rejectPromise(formatError(error, stderr))
              return
            }
            resolvePromise({ stdout, stderr })
          },
        )
      })
    const firstTempDir = await mkdtemp(join(tmpdir(), 'dsh-ytdlp-tmp-'))
    tempDirs.push(firstTempDir)
    try {
      return await runOnce(firstTempDir)
    } catch (firstError) {
      if (!/Could not create temporary directory/iu.test(String(firstError?.message ?? firstError))) throw firstError
      const dir = fallbackDir && fallbackDir !== '' ? fallbackDir : process.cwd()
      const fallbackTempDir = await mkdtemp(join(dir, '.dsh-ytdlp-tmp-'))
      tempDirs.push(fallbackTempDir)
      return await runOnce(fallbackTempDir)
    }
  } finally {
    for (const dir of tempDirs) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Run `yt-dlp -J` for one video and parse its JSON.
 *
 * When a login cookie is supplied (platform + cookieHeader), it is written to a
 * Netscape temp file and passed via --cookies — the same mechanism the download
 * path uses — so metadata pre-probes of restricted (private / age-gated /
 * login-walled) videos succeed with the user's own login state instead of being
 * rejected anonymously. Without a cookie the call is unchanged (anonymous).
 * `runYtDlpImpl` is an optional injected runner for offline tests.
 */
export async function ytDlpJson(url, {
  proxy,
  signal,
  timeoutMs = YTDLP_TIMEOUT_MS,
  platform,
  cookieHeader,
  runYtDlpImpl,
} = {}) {
  const ytdlp = resolveYtDlp()
  if (!ytdlp.available) throw new Error('没有找到 yt-dlp')
  let cookieDir
  try {
    let cookieFile
    const cookieText = cookieHeaderToNetscape(platform, cookieHeader)
    if (cookieText !== undefined) {
      cookieDir = await mkdtemp(join(tmpdir(), 'dsh-vm-cookie-'))
      cookieFile = join(cookieDir, 'cookies.txt')
      await writeFile(cookieFile, cookieText, { encoding: 'utf8', mode: 0o600 })
    }
    const args = [
      '-J',
      '--ignore-config',
      '--encoding',
      'utf-8',
      '--no-playlist',
      '--no-warnings',
      '--no-progress',
      '--skip-download',
      '--socket-timeout',
      '20',
      ...(proxy === undefined || proxy === '' ? [] : ['--proxy', proxy]),
      ...(cookieFile === undefined ? [] : ['--cookies', cookieFile]),
      '--',
      url,
    ]
    const runner = ytdlp.pythonLauncher ?? ytdlp.command
    const runnerArgs = ytdlp.pythonLauncher === undefined ? args : [ytdlp.command, ...args]
    const run = typeof runYtDlpImpl === 'function' ? runYtDlpImpl : runYtDlpManaged
    const { stdout, stderr } = await run(runner, runnerArgs, {
      timeoutMs,
      signal,
      maxBuffer: YTDLP_MAX_BUFFER,
      formatError: (error, errText) => {
        const lastLine = errText
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean)
          .at(-1)
        const message =
          error.name === 'AbortError' || error.killed
            ? error.code === 'ETIMEDOUT' || /timed? ?out/iu.test(error.message ?? '')
              ? `yt-dlp 运行超时（${Math.round(timeoutMs / 1000)} 秒）`
              : 'yt-dlp 已取消'
            : lastLine || truncate(error.message, 200)
        return new Error(mapYtDlpCookieError(message))
      },
    })
    const errText = String(stderr ?? '')
    const text = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout ?? '')
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      const start = text.indexOf('{')
      if (start < 0) throw new Error(`yt-dlp 没有输出可解析的 JSON：${truncate(text || errText, 200)}`)
      try {
        parsed = JSON.parse(text.slice(start))
      } catch (parseError) {
        throw new Error(`yt-dlp JSON 解析失败：${parseError.message}`)
      }
    }
    return parsed
  } finally {
    if (cookieDir !== undefined) await rm(cookieDir, { recursive: true, force: true }).catch(() => {})
  }
}

/* -------------------------------------------------------------- yt-dlp shape */

function formatUploadDate(raw) {
  const text = String(raw ?? '')
  const match = text.match(/^(\d{4})(\d{2})(\d{2})$/u)
  return match === null ? '' : `${match[1]}/${match[2]}/${match[3]}`
}

function preferCodec(vcodec) {
  const codec = String(vcodec ?? '').toLowerCase()
  if (codec.startsWith('avc1') || codec.startsWith('h264')) return 0
  if (codec.startsWith('vp9') || codec.startsWith('vp09')) return 1
  if (codec.startsWith('av01')) return 2
  return 3
}

/**
 * Pick the format used for frame extraction: an https/http video-capable
 * format at the highest height up to 1080p (preferring H.264 MP4), falling
 * back to any usable video format. Pure function on yt-dlp format objects.
 */
export function pickYtDlpVideoFormat(formats) {
  const usable = (Array.isArray(formats) ? formats : []).filter(
    (format) =>
      format !== null &&
      typeof format === 'object' &&
      typeof format.url === 'string' &&
      format.url !== '' &&
      typeof format.vcodec === 'string' &&
      format.vcodec !== 'none' &&
      /^https?(?:\+|$)/u.test(String(format.protocol ?? 'https')),
  )
  if (usable.length === 0) return undefined
  const score = (format) => {
    const height = Number(format.height) || 0
    const heightScore =
      height <= 1080 ? Math.min(height || 1080, 1080) : 1080 - Math.min(600, (height - 1080) * 0.1)
    const audioOnlyPart = format.acodec === 'none' || format.acodec === undefined ? 40 : 0
    return audioOnlyPart + heightScore + (preferCodec(format.vcodec) === 0 ? 12 : 0) + Math.min(6, Math.log10(Number(format.vbr || format.tbr || 1) + 1))
  }
  return [...usable].sort((a, b) => score(b) - score(a))[0]
}

/** Pick the audio-only format for narration transcription (m4a preferred). */
export function pickYtDlpAudioFormat(formats) {
  const usable = (Array.isArray(formats) ? formats : []).filter(
    (format) =>
      format !== null &&
      typeof format === 'object' &&
      typeof format.url === 'string' &&
      format.url !== '' &&
      typeof format.acodec === 'string' &&
      format.acodec !== 'none' &&
      (format.vcodec === 'none' || format.vcodec === undefined) &&
      /^https?(?:\+|$)/u.test(String(format.protocol ?? 'https')),
  )
  if (usable.length === 0) return undefined
  const score = (format) => {
    const abr = Number(format.abr) || Number(format.tbr) || 0
    // AAC-in-MP4 is the most interoperable stream for the 16 kHz speech
    // extractor; prefer it unless an opus stream is clearly higher quality.
    const containerBonus = format.ext === 'm4a' || String(format.mime_type ?? '').startsWith('audio/mp4') ? 60 : 0
    return containerBonus + Math.min(160, abr)
  }
  return [...usable].sort((a, b) => score(b) - score(a))[0]
}

/** A progressive format (video + audio) used when no audio-only stream exists. */
export function pickYtDlpProgressiveFormat(formats) {
  const usable = (Array.isArray(formats) ? formats : []).filter(
    (format) =>
      format !== null &&
      typeof format === 'object' &&
      typeof format.url === 'string' &&
      format.url !== '' &&
      typeof format.vcodec === 'string' &&
      format.vcodec !== 'none' &&
      typeof format.acodec === 'string' &&
      format.acodec !== 'none',
  )
  if (usable.length === 0) return undefined
  return [...usable].sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0))[0]
}

function languageScore(code, auto) {
  const lang = String(code ?? '').toLowerCase()
  const zh =
    lang === 'zh-hans' || lang === 'zh-cn' || lang === 'zh' || lang.startsWith('zh-hans')
      ? 0
      : lang === 'zh-hant' || lang === 'zh-tw' || lang === 'zh-hk' || lang.startsWith('zh-hant')
        ? 1
        : -1
  const en = lang === 'en' || lang.startsWith('en-')
  // Order: manual Chinese, automatic Chinese, manual English, automatic
  // English, manual other, automatic other. Chinese speakers get Chinese
  // captions even when only auto-generated ones exist, rather than an
  // unrelated manual track or English-only manual captions.
  if (zh >= 0) return zh + (auto ? 10 : 0)
  if (en) return 20 + (auto ? 1 : 0)
  return 30 + (auto ? 1 : 0)
}

/**
 * Choose a caption language from yt-dlp's `subtitles` (manual) and
 * `automatic_captions` maps. Returns { lang, auto, entries }.
 */
export function pickYtDlpSubtitle(subtitles, automaticCaptions) {
  const candidates = []
  for (const [lang, entries] of Object.entries(subtitles ?? {})) {
    if (Array.isArray(entries) && entries.length > 0) candidates.push({ lang, auto: false, entries, score: languageScore(lang, false) })
  }
  for (const [lang, entries] of Object.entries(automaticCaptions ?? {})) {
    if (Array.isArray(entries) && entries.length > 0) candidates.push({ lang, auto: true, entries, score: languageScore(lang, true) })
  }
  candidates.sort((a, b) => a.score - b.score || a.lang.localeCompare(b.lang))
  return candidates[0]
}

/** Pick the caption entry format we can parse best: json3 > vtt > srv3 > srv1 > xml. */
export function pickCaptionEntry(entries) {
  const order = ['json3', 'vtt', 'srv3', 'srv1', 'srv2', 'xml', 'ttml']
  const usable = (Array.isArray(entries) ? entries : []).filter(
    (entry) => entry !== null && typeof entry === 'object' && typeof entry.url === 'string' && entry.url !== '',
  )
  if (usable.length === 0) return undefined
  return [...usable].sort((a, b) => {
    const rank = (entry) => {
      const index = order.indexOf(String(entry.ext ?? '').toLowerCase())
      return index < 0 ? order.length : index
    }
    return rank(a) - rank(b)
  })[0]
}

/* ------------------------------------------------------------ Caption parsing */

function parseTimeToken(value) {
  const text = String(value ?? '').trim().replace(',', '.')
  if (/^\d+(?:\.\d+)?$/u.test(text)) return Number(text)
  const parts = text.split(':').map(Number)
  if (parts.some((part) => !Number.isFinite(part))) return undefined
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return undefined
}

function cleanCueText(text) {
  return decodeEntities(String(text ?? '').replace(/<[^>]+>/gu, ' '))
    .replace(/\s+/gu, ' ')
    .trim()
}

/**
 * Parse a YouTube timedtext payload (XML format 1/3, JSON3) or WebVTT/SRT into
 * [{ from, to, text }] chunks in seconds. Unknown or empty payloads return [].
 */
export function parseCaptionBody(body) {
  const text = String(body ?? '').replace(/^\uFEFF/u, '').trim()
  if (text === '') return []
  if (text.startsWith('{')) {
    try {
      const data = JSON.parse(text)
      const events = Array.isArray(data.events) ? data.events : []
      const chunks = []
      for (const event of events) {
        if (event === null || typeof event !== 'object') continue
        const start = Number(event.tStartMs) / 1000
        const duration = Number(event.dDurationMs) / 1000
        const segments = Array.isArray(event.segs) ? event.segs : []
        const content = segments
          .map((segment) => (segment === null || typeof segment !== 'object' ? '' : String(segment.utf8 ?? '')))
          .join('')
        const cleaned = cleanCueText(content)
        if (cleaned === '' || !Number.isFinite(start)) continue
        const end = Number.isFinite(duration) && duration > 0 ? start + duration : start + 2
        chunks.push({ from: Math.max(0, start), to: Math.max(start + 0.1, end), text: cleaned })
      }
      return mergeChunks(chunks)
    } catch {
      return []
    }
  }
  if (/^WEBVTT|^\d+\s*$/u.test(text) || /-->/u.test(text)) {
    // WebVTT or SRT: cue timing line followed by text lines until a blank line.
    const lines = text.split(/\r?\n/u)
    const chunks = []
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      if (!line.includes('-->')) continue
      const [startPart, rest] = line.split('-->')
      const from = parseTimeToken(startPart)
      const to = parseTimeToken(String(rest ?? '').trim().split(/\s+/u)[0])
      if (from === undefined) continue
      const contentLines = []
      let cursor = index + 1
      while (cursor < lines.length && lines[cursor].trim() !== '' && !lines[cursor].includes('-->')) {
        contentLines.push(lines[cursor])
        cursor += 1
      }
      index = cursor
      const cleaned = cleanCueText(contentLines.join(' '))
      if (cleaned === '') continue
      chunks.push({ from: Math.max(0, from), to: Math.max(from + 0.1, to ?? from + 2), text: cleaned })
    }
    return mergeChunks(chunks)
  }
  // XML timedtext format 3 (`<p t d>`) and format 1 (`<text start dur>`).
  const chunks = []
  const pPattern = /<p\b([^>]*)>([\s\S]*?)<\/p>/gu
  let match
  while ((match = pPattern.exec(text)) !== null) {
    const attrs = match[1]
    const t = attrs.match(/\bt="(\d+)"/u)?.[1]
    const d = attrs.match(/\bd="(\d+)"/u)?.[1]
    if (t === undefined) continue
    const from = Number(t) / 1000
    const to = Number.isFinite(Number(d)) && Number(d) > 0 ? from + Number(d) / 1000 : from + 2
    const cleaned = cleanCueText(match[2])
    if (cleaned === '') continue
    chunks.push({ from, to, text: cleaned })
  }
  if (chunks.length === 0) {
    const textPattern = /<text\b([^>]*)>([\s\S]*?)<\/text>/gu
    while ((match = textPattern.exec(text)) !== null) {
      const attrs = match[1]
      const start = attrs.match(/\bstart="([\d.]+)"/u)?.[1]
      const dur = attrs.match(/\bdur="([\d.]+)"/u)?.[1]
      if (start === undefined) continue
      const from = Number(start)
      const to = Number.isFinite(Number(dur)) && Number(dur) > 0 ? from + Number(dur) : from + 2
      const cleaned = cleanCueText(match[2])
      if (cleaned === '') continue
      chunks.push({ from, to, text: cleaned })
    }
  }
  return mergeChunks(chunks)
}

/** Sort, normalise and, if needed, coalesce identical consecutive cues. */
function mergeChunks(chunks) {
  const sorted = (Array.isArray(chunks) ? chunks : [])
    .filter((chunk) => chunk !== null && typeof chunk === 'object' && typeof chunk.text === 'string' && chunk.text.trim() !== '')
    .map((chunk) => ({
      from: Number(Number(chunk.from).toFixed(2)),
      to: Number(Number(chunk.to).toFixed(2)),
      text: chunk.text.trim(),
    }))
    .filter((chunk) => Number.isFinite(chunk.from) && Number.isFinite(chunk.to) && chunk.to > chunk.from)
    .sort((a, b) => a.from - b.from)
  const merged = []
  for (const chunk of sorted) {
    const last = merged.at(-1)
    if (last !== undefined && last.text === chunk.text && chunk.from <= last.to + 0.5) {
      last.to = Math.max(last.to, chunk.to)
      continue
    }
    merged.push(chunk)
  }
  return merged
}

/**
 * Coalesce caption cues into readable ~15 second blocks for storage/search.
 * Each block keeps from/to and joined text.
 */
export function mergeCaptionChunks(chunks, { maxSeconds = 15, maxChars = 240 } = {}) {
  const list = Array.isArray(chunks) ? chunks : []
  const out = []
  let current
  for (const chunk of list) {
    if (chunk === null || typeof chunk !== 'object' || typeof chunk.text !== 'string' || chunk.text.trim() === '') continue
    const from = Number(chunk.from)
    const to = Number(chunk.to)
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue
    if (
      current !== undefined &&
      from - current.from <= maxSeconds &&
      current.to - current.from < maxSeconds &&
      (current.text.length + chunk.text.length + 1) <= maxChars
    ) {
      current.to = Math.max(current.to, to)
      current.text = `${current.text} ${chunk.text.trim()}`.trim()
      continue
    }
    if (current !== undefined) out.push(current)
    current = { from, to, text: chunk.text.trim() }
  }
  if (current !== undefined) out.push(current)
  return out
}

function formatSubtitleText(chunks) {
  const lines = chunks.map((chunk) => `[${formatClock(chunk.from)}] ${chunk.text.replace(/\s+/gu, ' ').trim()}`)
  let text = ''
  let truncated = false
  for (const line of lines) {
    if (text.length + line.length + 1 > MAX_SUBTITLE_CHARS) {
      truncated = true
      break
    }
    text += (text === '' ? '' : '\n') + line
  }
  return { text, truncated }
}

/**
 * Fetch one caption URL and parse it. YouTube rate-limits caption downloads
 * (HTTP 429) when several are requested in quick succession, so a 429 is
 * retried once after a pause and then reported instead of hammering more
 * formats.
 */
async function fetchCaptionChunks(url, { signal, proxy, referer }) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal?.aborted) return { rateLimited: false }
    try {
      const caption = await fetchYoutubeText(url, {
        headers: { 'user-agent': DESKTOP_UA, referer, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.6' },
        signal,
        timeoutMs: 30000,
        proxy,
      })
      if (caption.status === 429) {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 1500))
          continue
        }
        return { rateLimited: true }
      }
      if (caption.status >= 200 && caption.status < 300) {
        const cues = parseCaptionBody(caption.body)
        if (cues.length > 0) return { rateLimited: false, cues }
      }
      return { rateLimited: false }
    } catch {
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 600))
        continue
      }
      return { rateLimited: false }
    }
  }
  return { rateLimited: false }
}

/** Reuse caption chunks already cached in the video library instead of refetching. */
function applyCachedCaptionChunks(info, options, notes) {
  const cached = Array.isArray(options.cachedCaptions)
    ? options.cachedCaptions.filter((chunk) => chunk !== null && typeof chunk === 'object' && typeof chunk.text === 'string' && chunk.text.trim() !== '')
    : []
  if (cached.length === 0) return false
  const chunks = cached.map((chunk) => ({ from: Number(chunk.from), to: Number(chunk.to), text: chunk.text.trim() }))
  const formatted = formatSubtitleText(chunks)
  info.captionChunks = chunks
  info.subtitle = formatted.text
  notes.push(`已使用视频库中缓存的 YouTube 字幕（${chunks.length} 段，按时间排列）。`)
  if (formatted.truncated) {
    notes.push(`字幕较长，仅显示了前约 ${MAX_SUBTITLE_CHARS} 字符；完整字幕已缓存，供检索和时间点取证使用。`)
  }
  return true
}

/* ------------------------------------------------------------ Native fallback */

function extractJsonAfter(html, marker) {
  const match = String(html ?? '').match(marker)
  if (match === null) return undefined
  const start = match.index + match[0].length
  let depth = 0
  let end = -1
  let inString = false
  let escaped = false
  for (let index = start; index < html.length; index += 1) {
    const char = html[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        end = index + 1
        break
      }
    }
  }
  if (end < 0) return undefined
  try {
    return JSON.parse(html.slice(start, end))
  } catch {
    return undefined
  }
}

function selectInnertubeFormats(playerResponse) {
  const streaming = playerResponse?.streamingData ?? {}
  const formats = [...(streaming.formats ?? []), ...(streaming.adaptiveFormats ?? [])]
  const withUrl = formats.filter((format) => typeof format?.url === 'string' && format.url !== '')
  const videoOnly = withUrl.filter(
    (format) =>
      String(format.mimeType ?? '').startsWith('video/') &&
      Number(format.height || format.width || 0) > 0,
  )
  const withHeight = withUrl.filter((format) => String(format.mimeType ?? '').startsWith('video/'))
  const pool = videoOnly.length > 0 ? videoOnly : withHeight
  const usableVideo = pool.filter((format) => format.height === undefined || format.height <= 1080)
  const candidates = usableVideo.length > 0 ? usableVideo : pool
  const video = [...candidates].sort((a, b) => {
    if (Number(b.height || 0) !== Number(a.height || 0)) return Number(b.height || 0) - Number(a.height || 0)
    return Number(b.bitrate || 0) - Number(a.bitrate || 0)
  })[0]
  const audioPool = withUrl.filter((format) => String(format.mimeType ?? '').startsWith('audio/'))
  const audio = [...audioPool].sort((a, b) => {
    const bonus = (format) => (String(format.mimeType ?? '').startsWith('audio/mp4') ? 20 : 0)
    const abr = (format) => Math.min(160, Number(format.bitrate || 0) / 1000)
    return bonus(b) + abr(b) - (bonus(a) + abr(a))
  })[0]
  return { video, audio }
}

async function loadYoutubeNative(target, options, signal, notes, proxy) {
  const id = target.id
  const watchUrl = `https://www.youtube.com/watch?v=${id}&hl=zh-CN&gl=US`
  const page = await fetchYoutubeText(watchUrl, {
    headers: { 'user-agent': DESKTOP_UA, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.6', accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    signal,
    timeoutMs: 30000,
    proxy,
  })
  if (page.status < 200 || page.status >= 300) {
    throw new Error(
      `YouTube 页面返回 HTTP ${page.status}` +
        (proxy === undefined ? '（没有检测到代理：请在 DSH 或系统中设置代理，或设置环境变量 DSH_VIDEO_MODE_PROXY）' : ''),
    )
  }
  const html = page.body
  if (/consent\.youtube\.com|Before you continue to YouTube/iu.test(html) && !html.includes('ytInitialPlayerResponse')) {
    throw new Error('YouTube 返回了同意/地区确认页，没有拿到视频数据（可以换用 yt-dlp 或在浏览器中接受 cookie）')
  }
  const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/u)?.[1]
  const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/u)?.[1] ?? '2.20261222.00.00'
  const visitorData = html.match(/"VISITOR_DATA":"([^"]+)"/u)?.[1]
  const pagePlayer = extractJsonAfter(html, /ytInitialPlayerResponse\s*=\s*/u)
  if (apiKey === undefined) {
    throw new Error('没有从 YouTube 页面中拿到播放数据（可能触发了机器人/登录验证）')
  }
  const baseContext = { hl: 'zh-CN', gl: 'US', ...(visitorData === undefined ? {} : { visitorData }) }
  const clients = [
    { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 30, ...baseContext },
    { clientName: 'IOS', clientVersion: '20.10.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.1.22D72', ...baseContext },
  ]
  let player = pagePlayer
  let playability
  for (const client of clients) {
    let response
    try {
      response = await fetchYoutubeText(`https://www.youtube.com/youtubei/v1/player?key=${apiKey}&prettyPrint=false`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': DESKTOP_UA, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.6' },
        body: JSON.stringify({ context: { client }, videoId: id, contentCheckOk: true, racyCheckOk: true }),
        signal,
        timeoutMs: 30000,
        proxy,
      })
    } catch {
      continue
    }
    if (response.status < 200 || response.status >= 300) continue
    try {
      const candidate = JSON.parse(response.body)
      if (candidate?.videoDetails !== undefined) {
        player = candidate
        playability = candidate.playabilityStatus
        if ((candidate.streamingData?.formats?.length ?? 0) + (candidate.streamingData?.adaptiveFormats?.length ?? 0) > 0) break
      }
    } catch {
      /* try the next client */
    }
  }
  if (player?.videoDetails === undefined) throw new Error('YouTube 播放接口没有返回视频详情')
  const details = player.videoDetails
  const micro = player.microformat?.playerMicroformatRenderer ?? pagePlayer?.microformat?.playerMicroformatRenderer ?? {}
  const published = String(micro.publishDate ?? micro.uploadDate ?? '')
  const publishedAt = published === '' ? '' : (() => {
    const date = new Date(published)
    return Number.isNaN(date.getTime())
      ? ''
      : `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
  })()
  const statistics = player.microformat ?? {}
  const info = {
    platform: 'youtube',
    type: 'video',
    id,
    url: `https://www.youtube.com/watch?v=${id}`,
    title: truncate(details.title || target.title || '', 200) || `YouTube 视频 ${id}`,
    author: truncate(details.author ?? '', 80),
    authorId: truncate(details.channelId ?? '', 100),
    duration: Number(details.lengthSeconds ?? 0),
    publishedAt,
    description: truncate(details.shortDescription ?? '', MAX_DESCRIPTION_CHARS),
    tags: (Array.isArray(details.keywords) ? details.keywords : []).slice(0, 20).map((tag) => truncate(String(tag), 40)),
    stats: {
      views: Number(details.viewCount ?? 0) || 0,
      likes: 0,
      comments: 0,
      shares: 0,
      favorites: 0,
      coins: 0,
      danmaku: 0,
    },
    comments: [],
    danmaku: [],
    subtitle: '',
    frames: [],
    notes: [],
    music: '',
  }
  if (playability !== undefined && playability.status !== 'OK') {
    notes.push(
      `YouTube 播放状态：${playability.status ?? '未知'}${playability.reason ? `（${playability.reason}）` : ''}；本次没有取到可播放的媒体流（可能需要登录、年龄验证或地区限制）。`,
    )
  }
  const { video, audio } = selectInnertubeFormats(player)
  if (video !== undefined) {
    info.videoUrl = video.url
    info.videoHeaders = { 'user-agent': DESKTOP_UA, referer: 'https://www.youtube.com/' }
    if (audio !== undefined) {
      info.audioUrl = audio.url
    } else {
      const progressive = (player.streamingData?.formats ?? []).find((format) => typeof format?.url === 'string' && format.url !== '')
      if (progressive !== undefined) info.audioUrl = progressive.url
      else info.audioUrl = info.videoUrl
    }
  }
  const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? pagePlayer?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []
  if (options.subtitles !== false && !applyCachedCaptionChunks(info, options, notes) && Array.isArray(tracks) && tracks.length > 0) {
    const ranked = tracks
      .filter((track) => typeof track?.baseUrl === 'string' && track.baseUrl !== '')
      .map((track) => ({
        track,
        score: languageScore(track.languageCode, String(track.vssId ?? '').startsWith('a.') || track.kind === 'asr'),
      }))
      .sort((a, b) => a.score - b.score)
    let loaded = false
    let rateLimited = false
    for (const { track } of ranked.slice(0, 2)) {
      const fetched = await fetchCaptionChunks(track.baseUrl, { signal, proxy, referer: info.url })
      if (fetched.rateLimited) {
        rateLimited = true
        break
      }
      if (fetched.cues === undefined) continue
      const chunks = mergeCaptionChunks(fetched.cues)
      const formatted = formatSubtitleText(chunks)
      info.subtitle = formatted.text
      info.captionChunks = chunks
      info.captionLanguage = `${track.languageCode ?? ''}${track.kind === 'asr' ? '（自动生成）' : ''}`
      notes.push(`已读取 YouTube 字幕（${info.captionLanguage}，${chunks.length} 段，按时间排列）。`)
      if (formatted.truncated) notes.push(`字幕较长，仅显示了前约 ${MAX_SUBTITLE_CHARS} 字符；完整字幕已缓存，供检索和时间点取证使用。`)
      loaded = true
      break
    }
    if (!loaded) {
      notes.push(
        rateLimited
          ? 'YouTube 字幕接口暂时限制了请求（HTTP 429，常见于短时间内多次抓取字幕）。可稍后重试（视频库里的字幕会被再次使用时直接复用），或在有语音服务时传 transcribe=true 用语音转写旁白。'
          : 'YouTube 提供了字幕轨道，但本次没有读取到字幕内容（可能需要登录或字幕接口受限）。',
      )
    }
  }
  return info
}

/* ---------------------------------------------------------------- yt-dlp load */

function ytdlpHeaders(format, infoUrl) {
  const base = {
    'user-agent': DESKTOP_UA,
    referer: 'https://www.youtube.com/',
    ...(format?.http_headers && typeof format.http_headers === 'object' ? format.http_headers : {}),
  }
  // Keep only string header names/values and use lower-case keys consistently.
  const out = {}
  for (const [key, value] of Object.entries(base)) {
    if (typeof value === 'string' && value !== '') out[key.toLowerCase()] = value
  }
  // yt-dlp sometimes returns capitalised keys; normalise them too.
  for (const [key, value] of Object.entries(format?.http_headers ?? {})) {
    if (typeof value === 'string' && value !== '') out[key.toLowerCase()] = value
  }
  if (out['user-agent'] === undefined) out['user-agent'] = DESKTOP_UA
  if (out.referer === undefined) out.referer = 'https://www.youtube.com/'
  return out
}

async function loadYoutubeViaYtDlp(target, options, signal, notes, proxy) {
  const id = target.id
  const url = `https://www.youtube.com/watch?v=${id}`
  const details = await ytDlpJson(url, { proxy, signal })
  if (details === null || typeof details !== 'object') throw new Error('yt-dlp 没有返回视频信息')
  if (details._type === 'playlist' && Array.isArray(details.entries) && details.entries.length > 0) {
    throw new Error('这个链接是 YouTube 播放列表；请打开一个具体视频后再试')
  }
  const formats = Array.isArray(details.formats) ? details.formats : []
  const videoFormat = pickYtDlpVideoFormat(formats)
  const audioFormat = pickYtDlpAudioFormat(formats)
  const progressive = pickYtDlpProgressiveFormat(formats)
  const video = videoFormat ?? progressive
  if (video === undefined) {
    notes.push('yt-dlp 没有返回可直接取流的格式（可能需要登录、年龄验证或视频受限）。本次只能读取元数据。')
  }
  const duration = Number(details.duration ?? 0) || 0
  const info = {
    platform: 'youtube',
    type: 'video',
    id: String(details.id ?? id),
    url,
    title: truncate(details.title ?? '', 200) || `YouTube 视频 ${id}`,
    author: truncate(details.channel ?? details.uploader ?? '', 80),
    authorId: truncate(details.channel_id ?? details.uploader_id ?? '', 100),
    duration,
    publishedAt: formatUploadDate(details.upload_date ?? details.release_date),
    description: truncate(details.description ?? '', MAX_DESCRIPTION_CHARS),
    tags: (Array.isArray(details.tags) ? details.tags : []).slice(0, 20).map((tag) => truncate(String(tag), 40)),
    stats: {
      views: Number(details.view_count ?? 0) || 0,
      likes: Number(details.like_count ?? 0) || 0,
      comments: Number(details.comment_count ?? 0) || 0,
      shares: 0,
      favorites: 0,
      coins: 0,
      danmaku: 0,
    },
    comments: [],
    danmaku: [],
    subtitle: '',
    frames: [],
    notes: [],
    music: '',
  }
  if (video !== undefined) {
    info.videoUrl = video.url
    info.videoHeaders = ytdlpHeaders(video, info.url)
    // Prefer a dedicated audio stream for speech transcription; fall back to
    // a progressive format (with audio) when no audio-only format exists.
    if (audioFormat !== undefined) {
      info.audioUrl = audioFormat.url
      info.audioHeaders = ytdlpHeaders(audioFormat, info.url)
    } else if (progressive !== undefined && progressive !== video) {
      info.audioUrl = progressive.url
      info.audioHeaders = ytdlpHeaders(progressive, info.url)
    } else if (video.acodec !== undefined && video.acodec !== 'none') {
      info.audioUrl = video.url
      info.audioHeaders = info.videoHeaders
    }
  }
  if (details.was_live === true || details.is_live === true) {
    notes.push('这是 YouTube 直播或直播回放；抽帧/时长可能按当前可获取的媒体流处理。')
  }
  if (options.subtitles !== false && !applyCachedCaptionChunks(info, options, notes)) {
    const chosen = pickYtDlpSubtitle(details.subtitles, details.automatic_captions)
    if (chosen !== undefined) {
      const ordered = [...chosen.entries]
        .filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.url === 'string' && entry.url !== '')
        .sort((a, b) => {
          const rank = (entry) => {
            const order = ['json3', 'vtt', 'srv3', 'srv1', 'srv2', 'xml', 'ttml']
            const index = order.indexOf(String(entry.ext ?? '').toLowerCase())
            return index < 0 ? order.length : index
          }
          return rank(a) - rank(b)
        })
      let loaded = false
      let rateLimited = false
      for (const entry of ordered.slice(0, 3)) {
        const fetched = await fetchCaptionChunks(entry.url, { signal, proxy, referer: info.url })
        if (fetched.rateLimited) {
          rateLimited = true
          break
        }
        if (fetched.cues === undefined) continue
        const chunks = mergeCaptionChunks(fetched.cues)
        const formatted = formatSubtitleText(chunks)
        info.subtitle = formatted.text
        info.captionChunks = chunks
        info.captionLanguage = `${chosen.lang}${chosen.auto ? '（自动生成）' : ''}`
        notes.push(`已读取 YouTube 字幕（${info.captionLanguage}，${chunks.length} 段，按时间排列）。`)
        if (formatted.truncated) {
          notes.push(`字幕较长，仅显示了前约 ${MAX_SUBTITLE_CHARS} 字符；完整字幕已缓存，供检索和时间点取证使用。`)
        }
        loaded = true
        break
      }
      if (!loaded) {
        notes.push(
          rateLimited
            ? 'YouTube 字幕接口暂时限制了请求（HTTP 429，常见于短时间内多次抓取字幕）。可稍后重试（视频库里的字幕会被再次使用时直接复用），或在有语音服务时传 transcribe=true 用语音转写旁白。'
            : 'YouTube 提供了字幕轨道，但本次没有读取到字幕内容（可能需要登录或字幕接口受限）。',
        )
      }
    } else if (details.subtitles !== undefined || details.automatic_captions !== undefined) {
      // no captions
    } else {
      notes.push('yt-dlp 没有返回字幕轨道（这个视频可能没有字幕）。')
    }
  }
  return info
}

/* ------------------------------------------------------------------ Entry */

/**
 * Load YouTube metadata, stream URLs and optional captions for watch_video.
 * Tries the bundled yt-dlp first, then YouTube's own player JSON.
 */
export async function loadYoutubeInfo(target, options = {}, signal, notes = []) {
  const id = target.id
  if (typeof id !== 'string' || !VIDEO_ID.test(id)) {
    throw new Error('YouTube 链接里没有找到视频 ID')
  }
  const proxy = resolveYoutubeProxy()
  const ytdlp = resolveYtDlp()
  let ytdlpError
  if (ytdlp.available) {
    try {
      const info = await loadYoutubeViaYtDlp(target, options, signal, notes, proxy)
      info.httpProxy = proxy
      info.youtubeBackend = 'yt-dlp'
      return info
    } catch (error) {
      ytdlpError = error
      // Access-control/cancellation errors should not be retried natively.
      if (signal?.aborted) throw error
    }
  }
  try {
    const info = await loadYoutubeNative(target, options, signal, notes, proxy)
    info.httpProxy = proxy
    info.youtubeBackend = 'native'
    if (ytdlpError !== undefined) {
      notes.push(`内置 yt-dlp 本次不可用（${truncate(ytdlpError.message ?? ytdlpError, 160)}），已改用原生页面解析。`)
    }
    return info
  } catch (error) {
    const nativeMessage = truncate(error?.message ?? String(error), 200)
    const prefix =
      ytdlpError !== undefined
        ? `YouTube 解析失败：内置 yt-dlp：${truncate(ytdlpError.message ?? ytdlpError, 200)}；原生解析：${nativeMessage}。`
        : `YouTube 解析失败：${nativeMessage}。`
    const hint =
      proxy === undefined
        ? '如果本机需要代理才能访问 YouTube，请设置环境变量 DSH_VIDEO_MODE_PROXY=http://127.0.0.1:端口，或在 Windows 系统代理中启用后再试。'
        : '请检查代理是否可用、视频是否需要登录/年龄验证，或稍后重试。'
    throw new Error(`${prefix}${hint}`)
  }
}

/* ------------------------------------------------------------- Download only */

const DOWNLOAD_QUALITIES = Object.freeze({
  '360p': 360,
  '480p': 480,
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2160p': 2160,
  best: 0,
})

/** Normalize a download quality choice; defaults to 1080p. */
export function normalizeDownloadQuality(quality) {
  const value = String(quality ?? '').trim().toLowerCase()
  const normalized = value === '' ? '1080p' : value
  if (!Object.hasOwn(DOWNLOAD_QUALITIES, normalized)) {
    throw new Error('下载画质必须是 ' + Object.keys(DOWNLOAD_QUALITIES).join(' / '))
  }
  return normalized
}

/**
 * yt-dlp format selector for a download. Video downloads prefer H.264 MP4
 * up to the requested height (or any height for 'best'), then merge with AAC
 * audio into MP4; audio-only downloads take the best audio and extract MP3.
 */
export function buildDownloadFormatSelector(quality, audioOnly = false) {
  if (audioOnly) return 'ba[ext=m4a]/ba/b'
  const normalized = normalizeDownloadQuality(quality)
  const height = DOWNLOAD_QUALITIES[normalized]
  if (height === 0) {
    return 'bv*[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b'
  }
  const h = `[height<=${height}]`
  return (
    `bv*${h}[ext=mp4][vcodec^=avc1]+ba[ext=m4a]/` +
    `bv*${h}[ext=mp4]+ba[ext=m4a]/` +
    `bv*${h}+ba/b${h}/b`
  )
}

/**
 * Progressive (single-file, video+audio) selector that needs NO FFmpeg merge.
 * Used when FFmpeg is missing on the user's machine so downloads still succeed.
 */
export function buildProgressiveDownloadFormatSelector(quality) {
  const normalized = normalizeDownloadQuality(quality)
  const height = DOWNLOAD_QUALITIES[normalized]
  if (height === 0) return 'b[ext=mp4]/b'
  const h = `[height<=${height}]`
  return `b${h}[ext=mp4]/b${h}/b[ext=mp4]/b`
}

/** Check whether FFmpeg can be executed on this machine. */
export function hasFfmpeg(ffmpegPath = 'ffmpeg', signal) {
  const command =
    typeof ffmpegPath === 'string' && ffmpegPath.trim() !== '' ? ffmpegPath.trim() : 'ffmpeg'
  return new Promise((resolve) => {
    let child
    try {
      child = execFile(
        command,
        ['-version'],
        { timeout: 5000, windowsHide: true, ...(signal === undefined ? {} : { signal }) },
        (error) => resolve(error === null),
      )
    } catch {
      resolve(false)
      return
    }
    child.on?.('error', () => resolve(false))
  })
}

/** Loopback and private-LAN hosts should never be routed through an HTTP proxy. */
export function isLocalNetworkUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? ''))
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '')
    if (host === 'localhost' || host.endsWith('.local') || host === '::1') return true
    const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/u)
    if (m !== null) {
      const [a, b] = m.slice(1).map(Number)
      return (
        a === 10 ||
        a === 127 ||
        a === 0 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168)
      )
    }
    return false
  } catch {
    return false
  }
}

/**
 * Registrable cookie domains per platform for the Netscape cookie file. X and
 * Instagram session cookies (auth_token / sessionid) are Secure, so the Secure
 * column is TRUE and the expiry column is 0 (session cookie), matching the
 * Bilibili / Douyin convention already in production.
 */
const NETSCAPE_COOKIE_DOMAINS = Object.freeze({
  bilibili: '.bilibili.com',
  douyin: '.douyin.com',
  x: '.x.com',
  instagram: '.instagram.com',
})

/**
 * Convert a raw Cookie header into Netscape cookie-file format for yt-dlp.
 * Supports bilibili / douyin / x / instagram. Returns undefined for unsupported
 * platforms or empty headers.
 */
export function cookieHeaderToNetscape(platform, header) {
  const domain = NETSCAPE_COOKIE_DOMAINS[platform]
  if (domain === undefined) return undefined
  const text = String(header ?? '')
    .replace(/^\s*Cookie:\s*/iu, '')
    .trim()
  if (text === '') return undefined
  const lines = ['# Netscape HTTP Cookie File', '# Generated by dsh-video-mode for a single download']
  for (const part of text.split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const name = part.slice(0, index).trim()
    let value = part.slice(index + 1).trim()
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(name)) continue
    if (value === '' || /[\r\n\t]/u.test(value)) continue
    lines.push(`${domain}\tTRUE\t/\tTRUE\t0\t${name}\t${value}`)
  }
  return lines.length > 2 ? `${lines.join('\n')}\n` : undefined
}

/**
 * Translate yt-dlp browser-cookie extraction failures into actionable Chinese
 * guidance. Two known walls on Windows (see cookie-preflight report):
 * - the running browser locks its Cookies database ("Could not copy ... cookie
 *   database") → close the browser or use the plugin's dedicated login window;
 * - app-bound encryption (v20) on default Chrome/Edge 127+ profiles ("Failed to
 *   decrypt with DPAPI") → use the plugin login window or Firefox instead.
 * Returns the original message when it is not a recognized cookie error.
 */
export function mapYtDlpCookieError(message) {
  const text = String(message ?? '')
  if (/could not copy .*cookie database|could not copy .*cookies|cookie database.*(?:locked|busy)|error .*copying.*cookie/iu.test(text)) {
    return '无法读取浏览器 Cookie：浏览器正开着，Cookie 数据库被独占锁定。请关闭该浏览器后重试，或改用插件的专用登录窗口登录一次后再下载。'
  }
  if (/failed to decrypt with dpapi|app[- ]bound|could not decrypt .*cookie|cookie.*\bv20\b/iu.test(text)) {
    return '无法读取浏览器 Cookie：该浏览器默认目录启用了 app-bound 加密（Chrome/Edge 127+），第三方无法解密。请改用插件的专用登录窗口登录，或使用 Firefox 的 Cookie。'
  }
  return text
}

/**
 * Download a video/audio file with yt-dlp WITHOUT parsing its contents or
 * writing to the video library. Used by the download-only tool. Returns the
 * saved file's absolute path and size; never opens/reads the media itself.
 */
export async function downloadMediaWithYtDlp(
  url,
  {
    downloadDir,
    quality = '1080p',
    audioOnly = false,
    platform,
    cookieHeader,
    proxy,
    referer,
    userAgent,
    extraCookieHeader,
    ffmpegPath = 'ffmpeg',
    signal,
    timeoutMs = 30 * 60 * 1000,
  } = {},
) {
  if (typeof downloadDir !== 'string' || downloadDir.trim() === '') throw new Error('下载目录不能为空')
  const directory = downloadDir
  await mkdir(directory, { recursive: true })
  const ytdlp = resolveYtDlp()
  if (!ytdlp.available) throw new Error('没有找到可用的 yt-dlp，无法下载（请检查插件安装或 DSH_VIDEO_MODE_YTDLP）')
  const normalizedQuality = normalizeDownloadQuality(quality)
  const activeProxy = proxy === undefined ? resolveYoutubeProxy() : proxy
  const ffmpegReady = await hasFfmpeg(ffmpegPath, signal)
  if (audioOnly && !ffmpegReady) {
    throw new Error(
      '只下载音频并转成 MP3 需要本机安装 FFmpeg（未检测到 FFmpeg 可执行文件）。请安装 FFmpeg 并加入 PATH 后重试，或改用普通视频下载（audioOnly:false）。',
    )
  }
  let cookieDir
  try {
    let cookieFile
    const cookieText = cookieHeaderToNetscape(platform, cookieHeader)
    if (cookieText !== undefined) {
      cookieDir = await mkdtemp(join(tmpdir(), 'dsh-vm-cookie-'))
      cookieFile = join(cookieDir, 'cookies.txt')
      await writeFile(cookieFile, cookieText, { encoding: 'utf8', mode: 0o600 })
    }
    const ffmpegLocation =
      typeof ffmpegPath === 'string' && ffmpegPath !== '' && ffmpegPath !== 'ffmpeg' && ffmpegPath !== 'ffmpeg.exe'
        ? ffmpegPath
        : undefined
    const localTarget = isLocalNetworkUrl(url)
    // Domestic platforms (Bilibili / Douyin) connect directly by default unless
    // the user explicitly sets DSH_VIDEO_MODE_PROXY (avoids foreign proxy geo-blocks
    // and wasting proxy bandwidth on large domestic video files).
    const explicitProxyEnv = String(process.env.DSH_VIDEO_MODE_PROXY ?? '').trim() !== ''
    const domesticDirect =
      !localTarget && (platform === 'bilibili' || platform === 'douyin') && !explicitProxyEnv
    const startedAt = Date.now()
    const existingBefore = new Set(await readdir(directory).catch(() => []))
    const args = [
      '--ignore-config',
      '--encoding',
      'utf-8',
      '--no-playlist',
      '--no-warnings',
      '--no-progress',
      '--windows-filenames',
      '-P',
      directory,
      '-o',
      '%(title).100B [%(id)s].%(ext)s',
      '--print',
      'after_move:filepath',
      '--print',
      'filename',
      ...(audioOnly
        ? ['-x', '--audio-format', 'mp3', '--audio-quality', '0']
        : ffmpegReady
          ? ['--merge-output-format', 'mp4']
          : []),
      '-f',
      audioOnly || ffmpegReady
        ? buildDownloadFormatSelector(normalizedQuality, audioOnly === true)
        : buildProgressiveDownloadFormatSelector(normalizedQuality),
      '--socket-timeout',
      '30',
      '--retries',
      '3',
      '--fragment-retries',
      '3',
      ...(proxy === '' || localTarget || domesticDirect
        ? ['--proxy', '']
        : typeof activeProxy === 'string' && activeProxy !== ''
          ? ['--proxy', activeProxy]
          : []),
      ...(typeof referer === 'string' && referer !== '' ? ['--referer', referer] : []),
      ...(typeof userAgent === 'string' && userAgent !== '' ? ['--user-agent', userAgent] : []),
      ...(cookieFile === undefined && typeof extraCookieHeader === 'string' && extraCookieHeader.trim() !== ''
        ? ['--add-headers', 'Cookie: ' + extraCookieHeader.replace(/[\r\n]+/gu, '').trim()]
        : []),
      ...(cookieFile === undefined ? [] : ['--cookies', cookieFile]),
      ...(ffmpegLocation === undefined ? [] : ['--ffmpeg-location', ffmpegLocation]),
      '--',
      url,
    ]
    const runner = ytdlp.pythonLauncher ?? ytdlp.command
    const runnerArgs = ytdlp.pythonLauncher === undefined ? args : [ytdlp.command, ...args]
    const extraEnv = localTarget
      ? (() => {
          const noProxyValue = [process.env.NO_PROXY, process.env.no_proxy, 'localhost,127.0.0.1,::1'].filter(Boolean).join(',')
          return { NO_PROXY: noProxyValue, no_proxy: noProxyValue }
        })()
      : undefined
    const formatError = (error, err) => {
      const errText = String(err ?? '')
      const lines = errText
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line !== '' && !/^Deprecated Feature:/iu.test(line) && !/^Please remove them/iu.test(line) && !/^See\s+https:\/\/github\.com\/yt-dlp/iu.test(line))
      const message = signal?.aborted
        ? '下载已取消'
        : error.killed
          ? 'yt-dlp 下载超时或已被终止（可重试或降低画质）'
          : lines.at(-1) || truncate(error.message, 200)
      return new Error(mapYtDlpCookieError(message))
    }
    let stdout
    try {
      stdout = (await runYtDlpManaged(runner, runnerArgs, {
        timeoutMs,
        signal,
        maxBuffer: 16 * 1024 * 1024,
        fallbackDir: directory,
        extraEnv,
        formatError,
      })).stdout
    } catch (runError) {
      const msg = String(runError?.message ?? runError)
      if (!ffmpegReady && !audioOnly && /Requested format is not available/iu.test(msg)) {
        throw new Error(
          '这个视频源只提供分离的视频流和音频流，合并成带声音的视频需要本机安装 FFmpeg（未检测到 FFmpeg）。请先安装 FFmpeg（Windows 可运行 winget install Gyan.FFmpeg）并完整重启 DSH 后重试，或改用直链 MP4 下载。',
        )
      }
      throw runError
    }
    const lines = stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '')
    let finalPath
    for (const line of [...lines].reverse()) {
      if (line.includes('\n') || line.includes('\r')) continue
      try {
        const candidate = resolve(line)
        if (existsSync(candidate)) {
          const info = await stat(candidate)
          if (info.isFile()) {
            finalPath = candidate
            break
          }
        }
      } catch {
        /* keep looking for an existing output file */
      }
    }
    if (finalPath === undefined) {
      // Fallback: locate newly created / freshly updated media file on disk.
      // Protects against any stdout formatting or console-encoding surprises.
      const names = await readdir(directory).catch(() => [])
      const candidates = []
      for (const name of names) {
        if (name.startsWith('.') || /\.(?:part|ytdl|tmp|aria2)$/iu.test(name)) continue
        const full = join(directory, name)
        try {
          const info = await stat(full)
          if (!info.isFile() || info.size === 0) continue
          if (!existingBefore.has(name) || info.mtimeMs >= startedAt - 5000) {
            candidates.push({ full, mtime: info.mtimeMs })
          }
        } catch {
          /* ignore files removed concurrently */
        }
      }
      candidates.sort((a, b) => b.mtime - a.mtime)
      if (candidates.length > 0) finalPath = candidates[0].full
    }
    if (finalPath === undefined) {
      throw new Error(`yt-dlp 已结束，但没有找到下载生成的文件（输出：${truncate(lines.at(-1) ?? '(无)', 160)}）`)
    }
    const saved = await stat(finalPath)
    return {
      path: finalPath,
      fileName: basename(finalPath),
      bytes: saved.size,
      directory,
      quality: normalizedQuality,
      audioOnly: audioOnly === true,
    }
  } finally {
    if (cookieDir !== undefined) await rm(cookieDir, { recursive: true, force: true }).catch(() => {})
  }
}
