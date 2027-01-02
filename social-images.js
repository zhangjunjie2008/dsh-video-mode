/**
 * X (Twitter) / Instagram public image-post support for the download-only path.
 *
 * Self-contained lightweight implementation, zero new dependencies (Node
 * built-ins + the project's existing proxy detection in youtube.js):
 *
 * - X images: cdn.syndication.twimg.com/tweet-result rejects anonymous requests
 *   from this network (HTTP 403, verified 2027-01-01), so we GET the tweet page
 *   with a crawler UA (Twitterbot / WhatsApp / facebookexternalhit) and read the
 *   SSR HTML: og:image / twitter:image / preload srcset / embedded pbs URLs.
 *   Every unique pbs.twimg.com/media/<id> is then downloaded at original
 *   quality via https://pbs.twimg.com/media/<id>?format=jpg&name=orig (no
 *   Referer restriction, verified up to 7005x4669 originals).
 * - Instagram images: the legacy public endpoint /p/<code>/media/?size=l
 *   answers 302 to a scontent.cdninstagram.com direct link (anonymous, max
 *   1080px feed limit). Carousel posts only expose the FIRST image through
 *   this endpoint; that limitation is reported honestly in notes. Note that
 *   video posts also 302 here (to their cover JPEG), so classification uses
 *   the CDN's FEED/CLIPS marker and falls back to yt-dlp metadata when unsure.
 * - X/Instagram videos are handled by the bundled yt-dlp in video-download.js.
 *
 * Proxy is a precondition: X/Instagram are unreachable via direct connection
 * from mainland China. Proxy detection reuses youtube.js (DSH_VIDEO_MODE_PROXY,
 * HTTP(S)_PROXY/ALL_PROXY, Windows system proxy). Without a proxy we report
 * "network unreachable, please configure a proxy" — never "login required".
 * Public content is downloaded anonymously by default. When the user has signed
 * in via the dedicated login window, their own stored Cookie is attached so
 * restricted content they are authorized to access can be fetched (Instagram
 * also gets the x-csrftoken header). No DRM, login wall or captcha is bypassed.
 */
import { existsSync } from 'node:fs'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { basename, join } from 'node:path'

import { resolveYoutubeProxy } from './youtube.js'

/** Shown when X/IG is requested without any configured proxy. */
export const SOCIAL_PROXY_REQUIRED_MESSAGE =
  '网络不可达：X/Instagram 需要代理才能访问，请配置代理（环境变量 DSH_VIDEO_MODE_PROXY=http://127.0.0.1:端口，或启用系统代理）后重试。'

const CRAWLER_USER_AGENTS = [
  'Twitterbot/1.0',
  'WhatsApp/2.24.0.0',
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
]
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAX_IMAGE_BYTES = 64 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 30000

/**
 * Parse a raw Cookie header into a name→value object. Tolerant of a leading
 * "Cookie:" prefix and stray newlines; empty/invalid pairs are skipped. Cookie
 * values are credentials: they are only ever sent as request headers, never
 * logged or returned to the model.
 */
export function parseSocialCookieHeader(header) {
  const out = {}
  const text = String(header ?? '')
    .replace(/^\s*Cookie:\s*/iu, '')
    .replace(/[\r\n]+/gu, '')
    .trim()
  if (text === '') return out
  for (const part of text.split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const name = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (name !== '' && value !== '') out[name] = value
  }
  return out
}

/**
 * Extra request headers carrying the user's own stored login state. Instagram
 * API endpoints additionally require the x-csrftoken header, taken from the
 * csrftoken cookie. Returns {} when no cookie is configured (anonymous path).
 */
function socialAuthHeaders(cookieHeader, platform) {
  const text = String(cookieHeader ?? '')
    .replace(/^\s*Cookie:\s*/iu, '')
    .replace(/[\r\n]+/gu, '')
    .trim()
  if (text === '') return {}
  const headers = { cookie: text }
  if (platform === 'instagram') {
    const csrf = parseSocialCookieHeader(text).csrftoken
    if (typeof csrf === 'string' && csrf !== '') headers['x-csrftoken'] = csrf
  }
  return headers
}

/* -------------------------------------------------------------- URL parsing */

function parseHttpUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? '').trim())
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Recognize X (x.com / twitter.com / pic.twitter.com / t.co) and Instagram
 * (/p/ or /reel/) post links. Returns 'x' | 'instagram' | null. Shorteners
 * (t.co, pic.twitter.com) are recognized best-effort as 'x'; their final
 * target is resolved later with a crawler UA.
 */
export function detectSocialPlatform(url) {
  const parsed = parseHttpUrl(url)
  if (parsed === null) return null
  const host = parsed.hostname.toLowerCase()
  if (host === 't.co' || host === 'pic.twitter.com') {
    return /^\/[A-Za-z0-9_-]+/u.test(parsed.pathname) ? 'x' : null
  }
  if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) {
    return /^\/(?:[^/]+\/)?status\/\d+/u.test(parsed.pathname) ? 'x' : null
  }
  if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
    return /^\/(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+/u.test(parsed.pathname) ? 'instagram' : null
  }
  return null
}

function xStatusId(url) {
  return parseHttpUrl(url)?.pathname.match(/\/status\/(\d+)/u)?.[1]
}

function igShortcode(url) {
  return parseHttpUrl(url)?.pathname.match(/^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/u)?.[1]
}

/* ------------------------------------------------------------- HTML parsing */

function decodeHtmlEntities(text) {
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
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&nbsp;/gu, ' ')
    .replace(/&amp;/gu, '&')
}

/** All content="..." values of <meta property|name="key"> tags, decoded. */
function metaContents(html, key) {
  const out = []
  const tagPattern = new RegExp(`<meta\\b[^>]*?(?:property|name)=["']${key}["'][^>]*>`, 'giu')
  for (const match of String(html ?? '').matchAll(tagPattern)) {
    const content = match[0].match(/content=["']([^"']*)["']/iu)?.[1]
    if (content !== undefined) out.push(decodeHtmlEntities(content))
  }
  return out
}

/**
 * Parse a crawler-UA SSR tweet page. Pure function on HTML, unit-testable
 * with the real fixture in test/fixtures/x-image-ssr.html.
 * Returns { title, author, mediaIds, hasVideo, canonicalUrl }.
 */
export function parseXSocialPage(html) {
  const text = String(html ?? '')
  const canonicalUrl =
    text.match(/<link\b[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/iu)?.[1] ??
    text.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']canonical["']/iu)?.[1] ??
    metaContents(text, 'og:url')[0] ??
    ''

  // Every unique pbs.twimg.com/media/<id> in the whole SSR document (meta
  // tags, preload srcset, embedded JSON). Profile pictures (/profile_images/)
  // and emoji (/emoji/) are intentionally excluded. Handles JSON-escaped
  // slashes too. Order of first appearance is preserved.
  const mediaIds = []
  const seen = new Set()
  const mediaPattern = /https:(?:\/\/|\\\/\\\/)pbs\.twimg\.com\\?\/media\\?\/([A-Za-z0-9_-]+)/gu
  for (const match of text.matchAll(mediaPattern)) {
    if (!seen.has(match[1])) {
      seen.add(match[1])
      mediaIds.push(match[1])
    }
  }

  // dns-prefetch hints mention video.twimg.com on every page; only real video
  // paths or og:video meta mean the tweet actually carries a video.
  const hasVideo =
    metaContents(text, 'og:video').some((value) => value !== '') ||
    metaContents(text, 'og:video:url').some((value) => value !== '') ||
    metaContents(text, 'og:video:secure_url').some((value) => value !== '') ||
    /video\.twimg\.com\\?\/(?:ext_tw_video|tweet_video|amplify_video)\\?\//u.test(text)

  const ogTitle = metaContents(text, 'og:title')[0] ?? ''
  let title = decodeHtmlEntities(text.match(/<title[^>]*>([\s\S]*?)<\/title>/iu)?.[1] ?? '')
  title = title
    .replace(/^[\s\S]*? on X:\s*"/u, '')
    .replace(/"\s*$/u, '')
    .replace(/\s+/gu, ' ')
    .trim()
  if (title === '') title = ogTitle.replace(/\s+/gu, ' ').trim()
  if (title.length > 120) title = `${title.slice(0, 119)}…`

  let author = (metaContents(text, 'twitter:creator')[0] ?? '').replace(/^@/u, '').trim()
  if (author === '') {
    const fromOgTitle = ogTitle.match(/^[^()]*\(@([^)]+)\)/u)?.[1]
    if (fromOgTitle !== undefined) author = fromOgTitle.trim()
  }
  if (author === '') author = ogTitle.replace(/\s*\(@[^)]*\)\s*on X\s*$/u, '').trim()

  return { title, author, mediaIds, hasVideo, canonicalUrl: decodeHtmlEntities(canonicalUrl) }
}

/** Filesystem-safe base name (Windows forbidden chars, control chars, dots). */
export function sanitizeSocialFileName(name) {
  return String(name ?? '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/gu, '_')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+|[. ]+$/gu, '')
    .slice(0, 80) || 'image'
}

/* ------------------------------------------------------------ HTTP via proxy */

function proxyAuthHeader(proxy) {
  if (proxy.username === '' && proxy.password === '') return undefined
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
  return `Basic ${Buffer.from(credentials).toString('base64')}`
}

/** One CONNECT tunnel through an HTTP(S) proxy; resolves the raw socket. */
function connectViaProxy(proxyUrl, targetHost, targetPort, { signal, timeoutMs }) {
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
    const finish = (error, socket) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      if (error !== undefined) reject(error)
      else resolve(socket)
    }
    const onAbort = () => {
      request.destroy()
      finish(new Error('下载已取消'))
    }
    const timer = setTimeout(() => {
      request.destroy()
      finish(new Error('代理连接超时'))
    }, timeoutMs)
    request.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        finish(new Error(`代理 CONNECT 返回 HTTP ${response.statusCode}`))
        return
      }
      if (head !== undefined && head.length > 0) socket.unshift(head)
      finish(undefined, socket)
    })
    request.once('error', (error) => finish(error))
    request.once('timeout', () => {
      request.destroy()
      finish(new Error('代理连接超时'))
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

/** One buffered HTTP(S) request over a CONNECT tunnel (TLS when https). */
function requestViaProxy(targetUrl, proxyUrl, { method, headers, signal, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const target = new URL(targetUrl)
    const targetPort = Number(target.port) || (target.protocol === 'https:' ? 443 : 80)
    let settled = false
    let rawSocket
    let secureSocket
    let request
    const cleanup = () => {
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      try {
        request?.destroy()
      } catch {}
      try {
        secureSocket?.destroy()
      } catch {}
      try {
        rawSocket?.destroy()
      } catch {}
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const succeed = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = () => fail(new Error('下载已取消'))
    const timer = setTimeout(() => fail(new Error('代理请求超时')), timeoutMs)
    if (signal !== undefined) {
      if (signal.aborted) {
        fail(new Error('下载已取消'))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    const runRequest = (socket) => {
      const agent = new http.Agent({ keepAlive: false })
      agent.createConnection = () => socket
      request = http.request(
        {
          hostname: target.hostname,
          port: targetPort,
          path: `${target.pathname}${target.search}`,
          method,
          headers: { Host: target.host, 'Accept-Encoding': 'identity', Connection: 'close', ...headers },
          agent,
        },
        (response) => {
          const chunks = []
          let total = 0
          response.on('data', (chunk) => {
            total += chunk.length
            if (total > maxBytes) {
              response.destroy()
              fail(new Error('响应过大'))
              return
            }
            chunks.push(chunk)
          })
          response.once('error', (error) => fail(error))
          response.once('end', () => {
            succeed({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) })
          })
        },
      )
      request.once('error', (error) => fail(error))
      request.end()
    }
    connectViaProxy(proxyUrl, target.hostname, targetPort, { signal, timeoutMs })
      .then((socket) => {
        if (settled) {
          socket.destroy()
          return
        }
        rawSocket = socket
        if (target.protocol === 'https:') {
          secureSocket = tls.connect({ socket, servername: target.hostname })
          secureSocket.once('error', (error) => fail(error))
          secureSocket.once('secureConnect', () => {
            if (settled) {
              secureSocket.destroy()
              return
            }
            runRequest(secureSocket)
          })
        } else {
          runRequest(socket)
        }
      })
      .catch((error) => fail(error))
  })
}

function headersToPlainObject(headers) {
  const out = {}
  if (headers !== null && typeof headers === 'object') {
    if (typeof headers.forEach === 'function') {
      headers.forEach((value, key) => {
        out[String(key).toLowerCase()] = String(value)
      })
    } else {
      for (const [key, value] of Object.entries(headers)) out[String(key).toLowerCase()] = String(value)
    }
  }
  return out
}

/**
 * Buffered GET with redirect control and final-URL tracking. Uses the injected
 * fetchImpl when given (tests), otherwise a CONNECT tunnel through `proxy`,
 * otherwise direct fetch. Returns { status, headers, body: Buffer, url }.
 */
async function socialRequest(url, {
  proxy,
  headers = {},
  method = 'GET',
  signal,
  timeoutMs = REQUEST_TIMEOUT_MS,
  maxBytes = MAX_IMAGE_BYTES,
  redirect = 'follow',
  fetchImpl,
} = {}) {
  let current = url
  let currentMethod = method
  for (let hop = 0; hop < 6; hop += 1) {
    let result
    if (typeof fetchImpl === 'function') {
      const merged = signal === undefined ? AbortSignal.timeout(timeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      const response = await fetchImpl(current, { method: currentMethod, headers, redirect: 'manual', signal: merged })
      const body = Buffer.from(await response.arrayBuffer())
      if (body.length > maxBytes) throw new Error('响应过大')
      result = { status: response.status, headers: headersToPlainObject(response.headers), body }
    } else if (typeof proxy === 'string' && proxy !== '') {
      result = await requestViaProxy(current, proxy, { method: currentMethod, headers, signal, timeoutMs, maxBytes })
    } else {
      const merged = signal === undefined ? AbortSignal.timeout(timeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      const response = await fetch(current, {
        method: currentMethod,
        headers: { 'accept-encoding': 'identity', ...headers },
        redirect: 'manual',
        signal: merged,
      })
      const body = Buffer.from(await response.arrayBuffer())
      if (body.length > maxBytes) throw new Error('响应过大')
      result = { status: response.status, headers: headersToPlainObject(response.headers), body }
    }
    const location = result.headers.location
    if (result.status >= 300 && result.status < 400 && typeof location === 'string' && location !== '') {
      if (redirect === 'manual') return { ...result, url: current }
      current = new URL(location, current).href
      if (currentMethod !== 'HEAD' && result.status <= 303) currentMethod = 'GET'
      continue
    }
    return { ...result, url: current }
  }
  throw new Error('重定向次数过多')
}

/* --------------------------------------------------------------- X SSR fetch */

function isShortenerHost(url) {
  const host = parseHttpUrl(url)?.hostname.toLowerCase()
  return host === 't.co' || host === 'pic.twitter.com'
}

/**
 * Fetch the crawler-UA SSR page of a tweet, resolving t.co / pic.twitter.com
 * best-effort first. Returns { url, resolvedUrl, html, parsed } where url is
 * the canonical status URL and resolvedUrl keeps any /photo/N or /video/N
 * suffix the shortener pointed at.
 */
async function fetchXSocialPage(url, { proxy, fetchImpl, signal, cookieHeader }) {
  let pageUrl = url
  let resolvedUrl = url
  if (isShortenerHost(pageUrl)) {
    const resolved = await socialRequest(pageUrl, {
      proxy,
      fetchImpl,
      signal,
      headers: { 'user-agent': CRAWLER_USER_AGENTS[0], accept: 'text/html,*/*' },
      timeoutMs: 20000,
      maxBytes: 4 * 1024 * 1024,
    })
    pageUrl = resolved.url
    if (isShortenerHost(pageUrl)) {
      // Some responses are 200 HTML with a canonical/meta-refresh instead of a
      // 3xx; take the canonical target when present (best-effort).
      const html = resolved.body.toString('utf8')
      const canonical = parseXSocialPage(html).canonicalUrl
      const refresh = html.match(/content=["'][^"']*url=([^"'>\s]+)/iu)?.[1]
      const next = canonical || refresh
      if (typeof next === 'string' && next !== '' && !isShortenerHost(next)) pageUrl = new URL(next, pageUrl).href
    }
    resolvedUrl = pageUrl
  }
  const parsedUrl = parseHttpUrl(pageUrl)
  const statusId = parsedUrl === null ? undefined : xStatusId(pageUrl)
  if (parsedUrl === null || statusId === undefined) {
    throw new Error(`这个短链没有解析到 X 帖子（最终链接：${pageUrl}）`)
  }
  const user = parsedUrl.pathname.match(/^\/([^/]+)\/status\//u)?.[1] ?? 'i'
  const canonical = `https://x.com/${user}/status/${statusId}`

  const auth = socialAuthHeaders(cookieHeader, 'x')
  // With a stored login cookie, try a real browser UA + Cookie first (needed for
  // restricted tweets); then fall back to the crawler UAs that yield public SSR.
  const attempts = []
  if (Object.keys(auth).length > 0) {
    attempts.push({ 'user-agent': BROWSER_USER_AGENT, accept: 'text/html,application/xhtml+xml,*/*', ...auth })
  }
  for (const userAgent of CRAWLER_USER_AGENTS) {
    attempts.push({ 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml,*/*', ...auth })
  }
  let lastStatus = 0
  for (const headers of attempts) {
    const response = await socialRequest(canonical, {
      proxy,
      fetchImpl,
      signal,
      headers,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: 8 * 1024 * 1024,
    })
    lastStatus = response.status
    const html = response.body.toString('utf8')
    if (response.status >= 200 && response.status < 300 && /<title|og:/iu.test(html)) {
      return { url: canonical, resolvedUrl, html, parsed: parseXSocialPage(html) }
    }
    if (signal?.aborted) throw new Error('下载已取消')
  }
  throw new Error(`X 推文页请求失败（HTTP ${lastStatus}，已尝试爬虫 UA）`)
}

/* ---------------------------------------------------------- Post classification */

/**
 * Classify an IG /media/?size=l 302 target. The legacy endpoint answers 302
 * for BOTH image and video posts (video posts get their cover JPEG), so only
 * a clear FEED image marker is a confident image signal; CLIPS covers mean
 * video; anything ambiguous stays 'unknown' (yt-dlp metadata is authoritative
 * and its "There is no video in this post" error triggers the image fallback
 * in video-download.js).
 */
function classifyIgMediaLocation(location) {
  if (typeof location !== 'string' || !/cdninstagram\.com|fbcdn\.net/u.test(location)) return 'unknown'
  let tag = ''
  const efg = location.match(/[?&]efg=([^&]+)/u)?.[1]
  if (efg !== undefined) {
    try {
      tag = Buffer.from(decodeURIComponent(efg), 'base64').toString('utf8')
    } catch {
      tag = ''
    }
  }
  if (/CLIPS/u.test(tag)) return 'video'
  if (/FEED/u.test(tag)) return 'instagram-image'
  // Without the efg tag, the stp transform still distinguishes them: video
  // covers use dst-jpg_e15, feed images use dst-jpg_e35_s1080x1080. (_tt6
  // appears in BOTH, so it is not a discriminator.)
  if (/dst-jpg_e15/u.test(location)) return 'video'
  if (/dst-jpg_e35|s1080x1080/u.test(location)) return 'instagram-image'
  return 'unknown'
}

/**
 * Decide whether a social post is an image post, a video, or unknown.
 * Minimal requests: URL shape hints answer without any network round-trip;
 * X bare status links need one crawler-UA SSR fetch; IG /p/ links need one
 * /media probe. When unsure (or probing is impossible without a proxy) the
 * result is 'unknown' and the caller should try the yt-dlp video path.
 *
 * opts.proxy: undefined = auto-detect (DSH_VIDEO_MODE_PROXY / system proxy);
 * '' = force no proxy. opts.fetchImpl injects a fetch-compatible function for
 * tests. opts.signal forwards cancellation.
 */
export async function isSocialImagePost(url, { fetchImpl, proxy, signal, cookieHeader } = {}) {
  const platform = detectSocialPlatform(url)
  if (platform === null) return 'unknown'
  const activeProxy = proxy === undefined ? resolveYoutubeProxy() : proxy || undefined
  const canProbe = typeof fetchImpl === 'function' || Boolean(activeProxy)

  if (platform === 'instagram') {
    const path = parseHttpUrl(url)?.pathname ?? ''
    if (/^\/(?:reel|reels|tv)\//u.test(path)) return 'video'
    const code = igShortcode(url)
    if (code === undefined || !canProbe) return 'unknown'
    try {
      const probe = await socialRequest(`https://www.instagram.com/p/${code}/media/?size=l`, {
        proxy: activeProxy,
        fetchImpl,
        signal,
        headers: { 'user-agent': BROWSER_USER_AGENT, accept: '*/*', ...socialAuthHeaders(cookieHeader, 'instagram') },
        redirect: 'manual',
        timeoutMs: 20000,
        maxBytes: 64 * 1024,
      })
      if (probe.status >= 300 && probe.status < 400) return classifyIgMediaLocation(probe.headers.location)
      return 'unknown'
    } catch {
      return 'unknown'
    }
  }

  // X: /photo/N and /video/N suffixes are authoritative without a request.
  const path = parseHttpUrl(url)?.pathname ?? ''
  if (/\/photo\/\d+/u.test(path)) return 'x-image'
  if (/\/video\/\d+/u.test(path)) return 'video'
  if (!canProbe) return 'unknown'
  try {
    const page = await fetchXSocialPage(url, { proxy: activeProxy, fetchImpl, signal, cookieHeader })
    // A resolved shortener may already carry an authoritative suffix.
    const resolvedPath = parseHttpUrl(page.resolvedUrl)?.pathname ?? ''
    if (/\/photo\/\d+/u.test(resolvedPath)) return 'x-image'
    if (/\/video\/\d+/u.test(resolvedPath)) return 'video'
    if (page.parsed.hasVideo) return 'video'
    if (page.parsed.mediaIds.length > 0) return 'x-image'
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

/* ------------------------------------------------------------- Image download */

function imageExtension(contentType, url) {
  const mime = String(contentType ?? '').split(';')[0].trim().toLowerCase()
  if (mime === 'image/png') return '.png'
  if (mime === 'image/webp') return '.webp'
  if (mime === 'image/gif') return '.gif'
  if (mime === 'image/jpeg' || mime === 'image/jpg') return '.jpg'
  const fromUrl = parseHttpUrl(url)?.pathname.match(/\.(jpe?g|png|webp|gif)$/iu)?.[1]
  return fromUrl === undefined ? '.jpg' : `.${fromUrl.toLowerCase().replace('jpeg', 'jpg')}`
}

function looksLikeImage(buffer, contentType) {
  const mime = String(contentType ?? '').split(';')[0].trim().toLowerCase()
  if (mime.startsWith('image/')) return true
  if (mime.startsWith('text/') || mime.includes('html') || mime.includes('json')) return false
  if (buffer.length < 12) return false
  // Magic bytes: JPEG, PNG, GIF, WEBP.
  return (
    (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) ||
    (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) ||
    buffer.subarray(0, 4).toString('latin1') === 'GIF8' ||
    (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP')
  )
}

/** Write an image buffer under a unique, sanitized name; reuse same-size files. */
async function placeImageFile(buffer, directory, desiredName) {
  let target = join(directory, desiredName)
  if (existsSync(target)) {
    const existing = await stat(target)
    if (existing.size === buffer.length) return target
    const dot = desiredName.lastIndexOf('.')
    const ext = dot > 0 ? desiredName.slice(dot) : ''
    const stem = dot > 0 ? desiredName.slice(0, dot) : desiredName
    for (let index = 1; index <= 100; index += 1) {
      const alt = join(directory, `${stem}-${index}${ext}`)
      if (!existsSync(alt)) {
        target = alt
        break
      }
    }
  }
  await writeFile(target, buffer)
  return target
}

async function downloadXImages(url, { directory, proxy, fetchImpl, signal, cookieHeader }) {
  const page = await fetchXSocialPage(url, { proxy, fetchImpl, signal, cookieHeader })
  const { title, author, mediaIds, hasVideo } = page.parsed
  if (mediaIds.length === 0) {
    throw new Error(
      hasVideo
        ? '这是 X 视频帖，没有可下载的图片；请走视频下载路径。'
        : '没有在该 X 帖子的公开 SSR 页面里找到图片（可能是纯文字帖、已删除或受限内容）。',
    )
  }
  const tweetId = xStatusId(page.url) ?? 'post'
  const files = []
  const notes = []
  for (const mediaId of mediaIds) {
    if (signal?.aborted) throw new Error('下载已取消')
    // Original quality: pbs.twimg.com serves name=orig without Referer checks.
    const origUrl = `https://pbs.twimg.com/media/${mediaId}?format=jpg&name=orig`
    const response = await socialRequest(origUrl, {
      proxy,
      fetchImpl,
      signal,
      headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'image/*,*/*', ...socialAuthHeaders(cookieHeader, 'x') },
      timeoutMs: 120000,
    })
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`X 原图下载失败（HTTP ${response.status}）：${origUrl}`)
    }
    if (!looksLikeImage(response.body, response.headers['content-type'])) {
      throw new Error(`X 原图地址返回的不是图片（${response.headers['content-type'] || '未知类型'}），可能受限`)
    }
    const name = `${sanitizeSocialFileName(author || 'x')}-${tweetId}-${mediaId}.jpg`
    files.push(await placeImageFile(response.body, directory, name))
  }
  notes.push(
    `已下载 ${files.length} 张 X 原图（pbs.twimg.com ?format=jpg&name=orig，原画质、无水印、无防盗链）。`,
  )
  if (files.length > 1) notes.push(`多图推文：从 SSR 页面提取并去重得到 ${files.length} 个 pbs media URL，已全部下载。`)
  if (hasVideo) notes.push('该帖同时包含视频，本次仅下载了图片部分。')
  return {
    files,
    platform: 'x',
    title: title || `X 帖子 ${tweetId}`,
    author,
    notes,
  }
}

async function downloadInstagramImage(url, { directory, proxy, fetchImpl, signal, cookieHeader }) {
  const code = igShortcode(url)
  if (code === undefined) throw new Error('这个 Instagram 链接里没有找到帖子 shortcode')
  const auth = socialAuthHeaders(cookieHeader, 'instagram')
  const mediaUrl = `https://www.instagram.com/p/${code}/media/?size=l`
  const response = await socialRequest(mediaUrl, {
    proxy,
    fetchImpl,
    signal,
    headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'image/*,*/*', ...auth },
    timeoutMs: 120000,
  })
  if (response.status === 404 || response.status === 400) {
    throw new Error(`该 Instagram 帖子没有可匿名下载的图片（HTTP ${response.status}；可能是视频帖、私密帖或已删除）。`)
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Instagram 图片直链请求失败（HTTP ${response.status}）`)
  }
  if (!looksLikeImage(response.body, response.headers['content-type'])) {
    throw new Error(
      `Instagram /media 接口返回的不是图片（${response.headers['content-type'] || '未知类型'}）；匿名公开接口有限，未绕过登录墙。`,
    )
  }
  const ext = imageExtension(response.headers['content-type'], response.url)
  const name = `instagram-${code}${ext}`
  const file = await placeImageFile(response.body, directory, name)
  const loggedIn = Object.keys(auth).length > 0
  const notes = [
    loggedIn
      ? 'Instagram 图片经 /p/<code>/media/?size=l 直链下载（302 → scontent.cdninstagram.com），已带上你自己的登录 Cookie 与 x-csrftoken 头；最高 1080px（IG feed 上限），不是原始上传文件。'
      : 'Instagram 图片经公开直链 /p/<code>/media/?size=l 匿名下载（302 → scontent.cdninstagram.com）；最高 1080px（IG feed 上限），不是原始上传文件。',
    '若该帖是轮播（多图）帖，此接口只返回首图，本次仅下载了首图；其余图片需登录态接口才能获取，未绕过登录墙。',
  ]
  return {
    files: [file],
    platform: 'instagram',
    title: `Instagram 帖子 ${code}`,
    author: '',
    notes,
  }
}

/**
 * Download all public images of an X / Instagram image post at the best
 * anonymously available quality (X: pbs name=orig originals; IG: /media/?size=l
 * 302 direct link, first image only for carousels — noted honestly).
 *
 * opts = { downloadDir, proxy, fetchImpl?, quality?, signal? }
 * - downloadDir: absolute target directory (created when missing).
 * - proxy: 'http://host:port'; undefined = auto-detect via youtube.js
 *   (DSH_VIDEO_MODE_PROXY / HTTP(S)_PROXY / Windows system proxy); '' = force
 *   direct. Without a proxy (and without fetchImpl) X/IG requests fail fast
 *   with SOCIAL_PROXY_REQUIRED_MESSAGE — never a misleading "login required".
 * - fetchImpl: optional fetch-compatible injection for tests.
 * - quality: accepted for signature compatibility; images are always fetched
 *   at original/best available quality, so it does not change the result.
 * - cookieHeader: optional raw Cookie header from the user's stored login
 *   (dedicated-window sign-in). When present it is attached to the page/image
 *   requests so restricted content the user is authorized to see can be fetched;
 *   Instagram requests also carry the x-csrftoken header. Anonymous by default.
 *
 * Returns { files: string[], platform: 'x'|'instagram', title, author, notes: string[] }.
 */
export async function downloadSocialImages(url, opts = {}) {
  const { downloadDir, proxy, fetchImpl, signal, cookieHeader } = opts
  const platform = detectSocialPlatform(url)
  if (platform === null) throw new Error('这不是可识别的 X/Instagram 帖子链接')
  if (typeof downloadDir !== 'string' || downloadDir.trim() === '') throw new Error('下载目录不能为空')
  const activeProxy = proxy === undefined ? resolveYoutubeProxy() : proxy || undefined
  if (typeof fetchImpl !== 'function' && !activeProxy) throw new Error(SOCIAL_PROXY_REQUIRED_MESSAGE)
  const directory = downloadDir.trim()
  await mkdir(directory, { recursive: true })
  if (platform === 'x') return downloadXImages(url, { directory, proxy: activeProxy, fetchImpl, signal, cookieHeader })
  return downloadInstagramImage(url, { directory, proxy: activeProxy, fetchImpl, signal, cookieHeader })
}