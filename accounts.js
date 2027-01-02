/**
 * Account operations for the video mode. All network calls happen on the Host;
 * cookie values are returned to the service only for durable credential storage
 * and are never part of a Client-facing result.
 */
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import qrcode from './vendor/qrcode.mjs'
import { resolveYoutubeProxy } from './youtube.js'

export const BILIBILI_CREDENTIAL = 'dsh-video-mode/bilibili'
export const DOUYIN_CREDENTIAL = 'dsh-video-mode/douyin'
export const X_CREDENTIAL = 'dsh-video-mode/x'
export const INSTAGRAM_CREDENTIAL = 'dsh-video-mode/instagram'

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const BILIBILI_HEADERS = {
  'user-agent': BROWSER_UA,
  referer: 'https://www.bilibili.com/',
  origin: 'https://www.bilibili.com',
  accept: 'application/json, text/plain, */*',
}

const DOUYIN_HEADERS = {
  'user-agent': BROWSER_UA,
  referer: 'https://www.douyin.com/',
  origin: 'https://www.douyin.com',
  accept: 'application/json, text/plain, */*',
}

const X_HEADERS = {
  'user-agent': BROWSER_UA,
  referer: 'https://x.com/',
  origin: 'https://x.com',
  accept: 'application/json, text/plain, */*',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
}

/**
 * Bearer token of the public x.com web client. It is a shared client
 * identifier, not a user credential; the login state always comes from the
 * user's own auth_token cookie.
 */
const X_WEB_BEARER =
  'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA'
const X_VERIFY_URL =
  'https://api.x.com/1.1/account/verify_credentials.json?include_entities=false&skip_status=true&include_email=false'
const X_HOME_URL = 'https://x.com/home'
const X_EXPIRED_MESSAGE = 'X 登录已失效，请重新登录'

/**
 * Browser navigation headers for the x.com/home SSR fallback. The document
 * request only needs the user's own cookie plus regular navigation headers; it
 * must not send the API-only Authorization/XHR headers.
 */
const X_WEB_HEADERS = {
  'user-agent': BROWSER_UA,
  referer: 'https://x.com/',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'upgrade-insecure-requests': '1',
}
const X_WEB_MAX_REDIRECTS = 3

const INSTAGRAM_HEADERS = {
  'user-agent': BROWSER_UA,
  referer: 'https://www.instagram.com/',
  origin: 'https://www.instagram.com',
  accept: '*/*',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'x-ig-app-id': '936619743392459',
  'x-asbd-id': '359341',
  'x-requested-with': 'XMLHttpRequest',
}
const INSTAGRAM_CURRENT_USER_URL = 'https://i.instagram.com/api/v1/accounts/current_user/?edit=true'
const INSTAGRAM_EXPIRED_MESSAGE = 'Instagram 登录已失效，请重新登录'

/**
 * Browser page headers for the web SSR fallback. The document request must not
 * carry XHR-only headers (x-requested-with / x-asbd-id); it only needs the
 * user's own cookie plus regular navigation headers.
 */
const INSTAGRAM_WEB_HEADERS = {
  'user-agent': BROWSER_UA,
  referer: 'https://www.instagram.com/',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'upgrade-insecure-requests': '1',
}
const INSTAGRAM_WEB_EDIT_URL = 'https://www.instagram.com/accounts/edit/'
const INSTAGRAM_WEB_MAX_REDIRECTS = 3

/**
 * Shown when X/Instagram account verification cannot reach the network.
 * Mirrors SOCIAL_PROXY_REQUIRED_MESSAGE in social-images.js: without a proxy
 * these hosts are unreachable from mainland China, so a connection failure must
 * never be reported as an expired login.
 */
export const ACCOUNT_NETWORK_UNREACHABLE_MESSAGE =
  '网络不可达：X/Instagram 需要代理才能访问，请配置代理（环境变量 DSH_VIDEO_MODE_PROXY=http://127.0.0.1:端口，或启用系统代理）后重试。'

const ACCOUNT_REQUEST_TIMEOUT_MS = 15000
const ACCOUNT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const PROXY_ENV_NAMES = [
  'DSH_VIDEO_MODE_PROXY',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
]
const NETWORK_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
])

function timeout(ms) {
  return AbortSignal.timeout(ms)
}

async function readJson(response) {
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`接口返回的不是 JSON（HTTP ${response.status}）`)
  }
}

export function makeQrDataUrl(text) {
  const qr = qrcode(0, 'L')
  qr.addData(text)
  qr.make()
  const svg = qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true })
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}

function cookieValues(headers) {
  const values = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : undefined
  if (Array.isArray(values) && values.length > 0) return values
  const single = headers.get('set-cookie')
  return single === null ? [] : [single]
}

function collectCookies(headers) {
  const cookies = {}
  for (const line of cookieValues(headers)) {
    const first = String(line).split(';')[0]
    const equals = first.indexOf('=')
    if (equals <= 0) continue
    const name = first.slice(0, equals).trim()
    const value = first.slice(equals + 1).trim()
    if (name !== '' && value !== '') cookies[name] = value
  }
  return cookies
}

/* ------------------------------------------------------- HTTP via proxy */

function proxyAuthHeader(proxy) {
  if (proxy.username === '' && proxy.password === '') return undefined
  const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
  return `Basic ${Buffer.from(credentials).toString('base64')}`
}

/**
 * One CONNECT tunnel through an HTTP(S) proxy; resolves the raw socket.
 * Adapted from social-images.js so accounts.js stays self-contained.
 */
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
      finish(new Error('账号验证请求已取消'))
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

function toResponse(status, headers, body) {
  const responseHeaders = new Headers()
  if (headers !== null && typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers)) {
      if (value === undefined) continue
      if (Array.isArray(value)) {
        for (const item of value) responseHeaders.append(key, String(item))
      } else {
        responseHeaders.set(key, String(value))
      }
    }
  }
  const safeStatus = Number.isInteger(status) && status >= 200 && status <= 599 ? status : 502
  const emptyBody = safeStatus === 204 || safeStatus === 205 || safeStatus === 304
  return new Response(emptyBody ? null : body, { status: safeStatus, headers: responseHeaders })
}

/**
 * One buffered HTTP(S) request over a CONNECT tunnel (TLS when https).
 * Exported so tests can exercise the real tunnel against a local proxy.
 */
export function proxyTunnelRequest(
  targetUrl,
  proxyUrl,
  { method = 'GET', headers = {}, signal, timeoutMs = ACCOUNT_REQUEST_TIMEOUT_MS, maxBytes = ACCOUNT_MAX_RESPONSE_BYTES } = {},
) {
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
    const onAbort = () => fail(new Error('账号验证请求已取消'))
    const timer = setTimeout(() => fail(new Error('代理请求超时')), timeoutMs)
    if (signal !== undefined) {
      if (signal.aborted) {
        fail(new Error('账号验证请求已取消'))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    const runRequest = (socket) => {
      const requestHeaders = {}
      for (const [key, value] of Object.entries(headers)) {
        const lower = String(key).toLowerCase()
        if (lower === 'host' || lower === 'connection' || lower === 'accept-encoding') continue
        requestHeaders[key] = value
      }
      requestHeaders.Host = target.host
      requestHeaders['Accept-Encoding'] = 'identity'
      requestHeaders.Connection = 'close'
      const agent = new http.Agent({ keepAlive: false })
      agent.createConnection = () => socket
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
              response.destroy()
              fail(new Error('账号接口响应过大'))
              return
            }
            chunks.push(chunk)
          })
          response.once('error', (error) => fail(error))
          response.once('end', () => {
            succeed(toResponse(response.statusCode ?? 0, response.headers, Buffer.concat(chunks)))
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

function displayProxy(url) {
  const value = String(url ?? '')
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(value) ? value : `http://${value}`)
    parsed.username = ''
    parsed.password = ''
    return parsed.href.replace(/\/$/u, '')
  } catch {
    return '（地址无效）'
  }
}

/**
 * Resolve the proxy for X/IG account requests. Reuses youtube.js detection
 * (DSH_VIDEO_MODE_PROXY, HTTP(S)_PROXY/ALL_PROXY, Windows system proxy).
 * Returns undefined for a direct connection, { kind: 'http', url } for an
 * HTTP(S) proxy we can CONNECT through, or { kind: 'unsupported', url, reason }
 * for a SOCKS (or other untunnelable) proxy.
 */
export function resolveAccountProxy() {
  const detected = resolveYoutubeProxy()
  if (typeof detected === 'string' && detected !== '') {
    try {
      const parsed = new URL(detected)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { kind: 'http', url: parsed.href.replace(/\/$/u, '') }
      }
    } catch {
      /* fall through to the unsupported-proxy report */
    }
    return { kind: 'unsupported', url: detected, reason: '代理地址无法解析或不支持' }
  }
  for (const name of PROXY_ENV_NAMES) {
    const raw = String(process.env[name] ?? '').trim()
    if (raw === '') continue
    if (/^socks[0-9a-z+.-]*:\/\//iu.test(raw)) {
      return { kind: 'unsupported', url: raw, reason: 'SOCKS 代理' }
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(raw)) {
      return { kind: 'unsupported', url: raw, reason: `不支持的代理协议 ${raw.split('://')[0]}` }
    }
  }
  return undefined
}

function normalizeProxyOption(proxy) {
  if (proxy === undefined) return resolveAccountProxy()
  if (proxy === null) return undefined
  const raw = String(proxy).trim()
  if (raw === '') return undefined
  if (/^socks[0-9a-z+.-]*:\/\//iu.test(raw)) {
    return { kind: 'unsupported', url: raw, reason: 'SOCKS 代理' }
  }
  const value = /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `http://${raw}`
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return { kind: 'http', url: parsed.href.replace(/\/$/u, '') }
    }
    return { kind: 'unsupported', url: raw, reason: `不支持的代理协议 ${parsed.protocol.replace(/:$/u, '')}` }
  } catch {
    return { kind: 'unsupported', url: raw, reason: '代理地址无法解析' }
  }
}

function messageOf(error) {
  return String(error?.message ?? error)
}

function isNetworkError(error) {
  const name = String(error?.name ?? '')
  if (name === 'TimeoutError' || name === 'AbortError') return true
  const code = String(error?.code ?? error?.cause?.code ?? '')
  if (NETWORK_ERROR_CODES.has(code)) return true
  const message = messageOf(error)
  return /timeout|timed out|fetch failed|network|ECONN|ENOTFOUND|EAI_AGAIN|socket hang up|connection|超时|不可达/iu.test(
    message,
  )
}

function directFailureMessage(error) {
  return isNetworkError(error) ? ACCOUNT_NETWORK_UNREACHABLE_MESSAGE : messageOf(error)
}

/**
 * Fetch an X/IG account API through an HTTP(S) proxy CONNECT tunnel when one
 * is configured, otherwise directly. SOCKS or untunnelable proxies fall back
 * to a direct connection and the returned error says so honestly instead of
 * pretending the login expired.
 *
 * options:
 * - proxy: undefined = auto-detect; '' = force direct; string = explicit proxy
 * - redirect: optional fetch redirect mode; the SSR fallback passes 'manual' so
 *   each hop is validated against x.com/twitter.com or instagram.com before it
 *   is requested
 * - fetchImpl / proxyRequest: injected transports for tests
 */
export async function accountFetch(url, options = {}) {
  const {
    headers = {},
    signal,
    timeoutMs = ACCOUNT_REQUEST_TIMEOUT_MS,
    proxy,
    redirect,
    fetchImpl = globalThis.fetch,
    proxyRequest = proxyTunnelRequest,
  } = options
  const effectiveSignal = signal === undefined ? timeout(timeoutMs) : signal
  const redirectOption = redirect === undefined ? {} : { redirect }
  const direct = () => fetchImpl(url, { headers, signal: effectiveSignal, ...redirectOption })
  const resolved = normalizeProxyOption(proxy)
  if (resolved !== undefined && resolved.kind === 'http') {
    try {
      return await proxyRequest(url, resolved.url, { headers, signal: effectiveSignal, timeoutMs, ...redirectOption })
    } catch (proxyError) {
      try {
        return await direct()
      } catch (directError) {
        throw new Error(`代理连接失败（${messageOf(proxyError)}）；直连也失败：${directFailureMessage(directError)}`)
      }
    }
  }
  if (resolved !== undefined && resolved.kind === 'unsupported') {
    try {
      return await direct()
    } catch (directError) {
      throw new Error(
        `检测到不支持的代理（${resolved.reason}：${displayProxy(resolved.url)}），无法建立 HTTP CONNECT 隧道；${directFailureMessage(directError)}`,
      )
    }
  }
  try {
    return await direct()
  } catch (error) {
    throw new Error(directFailureMessage(error))
  }
}

/** Pick the supported per-request options without letting callers override headers. */
function requestOptions(options) {
  if (options === null || typeof options !== 'object') return {}
  const picked = {}
  for (const key of ['proxy', 'fetchImpl', 'proxyRequest', 'signal', 'timeoutMs']) {
    if (options[key] !== undefined) picked[key] = options[key]
  }
  return picked
}

export function cookieHeaderFrom(cookies) {
  if (cookies === null || typeof cookies !== 'object') return ''
  return Object.entries(cookies)
    .filter(([name, value]) => typeof name === 'string' && typeof value === 'string' && name !== '' && value !== '')
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
}

export async function bilibiliQrStart() {
  try {
    const response = await fetch(
      'https://passport.bilibili.com/x/passport-login/web/qrcode/generate?source=main-fe-header&go_url=https%3A%2F%2Fwww.bilibili.com%2F',
      { headers: BILIBILI_HEADERS, signal: timeout(15000) },
    )
    const json = await readJson(response)
    if (!response.ok || json.code !== 0 || typeof json.data?.url !== 'string' || typeof json.data?.qrcode_key !== 'string') {
      throw new Error(`B站登录接口错误 ${json?.code ?? response.status}：${json?.message ?? '未知错误'}`)
    }
    return {
      ok: true,
      qrcodeKey: json.data.qrcode_key,
      url: json.data.url,
      qrImage: makeQrDataUrl(json.data.url),
    }
  } catch (error) {
    return { ok: false, message: String(error?.message ?? error) }
  }
}

export async function bilibiliQrPoll(qrcodeKey) {
  if (typeof qrcodeKey !== 'string' || qrcodeKey === '') return { ok: false, message: '二维码 key 无效' }
  try {
    const response = await fetch(
      `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(qrcodeKey)}&source=main-fe-header`,
      { headers: BILIBILI_HEADERS, signal: timeout(15000) },
    )
    const json = await readJson(response)
    if (!response.ok || json.code !== 0) {
      return { ok: false, message: `B站登录接口错误 ${json?.code ?? response.status}：${json?.message ?? '未知错误'}` }
    }
    const code = Number(json.data?.code)
    if (code === 86101) return { ok: true, status: 'waiting', message: json.data?.message ?? '未扫码' }
    if (code === 86090) return { ok: true, status: 'scanned', message: json.data?.message ?? '已扫码，请在手机上确认' }
    if (code === 86038) return { ok: true, status: 'expired', message: json.data?.message ?? '二维码已失效' }
    if (code !== 0) {
      return { ok: false, message: json.data?.message ?? `B站登录状态码：${String(code)}` }
    }
    const cookies = collectCookies(response.headers)
    if (cookies.SESSDATA === undefined) {
      return { ok: false, message: 'B站返回登录成功，但没有收到 SESSDATA Cookie' }
    }
    let account
    try {
      const check = await fetchBilibiliAccount(cookieHeaderFrom(cookies))
      if (check.ok) account = check.account
    } catch {
      /* The poll result is authoritative; the next status refresh retries the profile. */
    }
    return { ok: true, status: 'confirmed', message: '登录成功', cookies, account }
  } catch (error) {
    return { ok: false, message: String(error?.message ?? error) }
  }
}

export async function fetchBilibiliAccount(cookie) {
  if (typeof cookie !== 'string' || cookie === '') return { ok: false, message: '还没有登录 B 站' }
  try {
    const response = await fetch('https://api.bilibili.com/x/web-interface/nav', {
      headers: { ...BILIBILI_HEADERS, referer: 'https://www.bilibili.com/', cookie },
      signal: timeout(15000),
    })
    const json = await readJson(response)
    if (json.code !== 0 || json.data?.isLogin !== true) {
      return { ok: false, message: json?.message ?? 'B站登录已失效' }
    }
    return {
      ok: true,
      account: {
        uid: String(json.data.mid ?? ''),
        name: String(json.data.uname ?? ''),
      },
    }
  } catch (error) {
    return { ok: false, message: String(error?.message ?? error) }
  }
}

export function validateDouyinCookie(raw) {
  if (typeof raw !== 'string') throw new Error('Cookie 必须是文本')
  let value = raw.trim()
  if (value === '') throw new Error('Cookie 不能为空')
  value = value.replace(/^cookie\s*:\s*/iu, '').trim()
  if (/[\r\n]/u.test(value)) throw new Error('Cookie 必须是单行文本，不能包含换行')
  if (value.length > 16384) throw new Error('Cookie 太长了')
  const names = []
  for (const part of value.split(';')) {
    const trimmed = part.trim()
    const equals = trimmed.indexOf('=')
    if (equals <= 0) continue
    names.push(trimmed.slice(0, equals).trim())
  }
  if (!names.includes('sessionid') && !names.includes('sessionid_ss')) {
    throw new Error('Cookie 里没有 sessionid，可能没有复制完整')
  }
  return { cookie: value, cookieNames: [...new Set(names)].slice(0, 40) }
}

export async function fetchDouyinAccount(cookie, userAgent) {
  if (typeof cookie !== 'string' || cookie === '') return { ok: false, message: '还没有配置抖音 Cookie' }
  try {
    const response = await fetch(
      'https://www.douyin.com/aweme/v1/web/user/profile/self/?device_platform=webapp&aid=6383&channel=channel_pc_web',
      {
      headers: {
        ...DOUYIN_HEADERS,
        referer: 'https://www.douyin.com/jingxuan',
        ...(typeof userAgent === 'string' && userAgent !== '' ? { 'user-agent': userAgent } : {}),
        cookie,
      },
      signal: timeout(15000),
      },
    )
    const json = await readJson(response)
    if (!response.ok) return { ok: false, message: `抖音账号接口返回 HTTP ${response.status}` }
    if (json?.status_code !== undefined && Number(json.status_code) !== 0) {
      return { ok: false, message: json.status_msg ?? '抖音登录已失效' }
    }
    const user = json?.user ?? json?.data?.user
    if (user === null || typeof user !== 'object') {
      return { ok: false, message: '抖音账号接口没有返回登录信息，Cookie 可能已失效' }
    }
    const name = user.nickname ?? user.nick_name ?? user.screen_name ?? ''
    const uid = user.uid ?? user.user_id ?? user.sec_uid ?? ''
    if (name === '' && uid === '') return { ok: false, message: '抖音账号接口没有返回登录信息，Cookie 可能已失效' }
    return { ok: true, account: { uid: String(uid ?? ''), name: String(name ?? '') } }
  } catch (error) {
    return { ok: false, message: String(error?.message ?? error) }
  }
}

function normalizeCookieText(raw) {
  if (typeof raw !== 'string') throw new Error('Cookie 必须是文本')
  let value = raw.trim()
  if (value === '') throw new Error('Cookie 不能为空')
  value = value.replace(/^cookie\s*:\s*/iu, '').trim()
  if (/[\r\n]/u.test(value)) throw new Error('Cookie 必须是单行文本，不能包含换行')
  if (value.length > 16384) throw new Error('Cookie 太长了')
  return value
}

function parseCookiePairs(value) {
  const pairs = new Map()
  for (const part of value.split(';')) {
    const trimmed = part.trim()
    const equals = trimmed.indexOf('=')
    if (equals <= 0) continue
    const name = trimmed.slice(0, equals).trim()
    const cookieValue = trimmed.slice(equals + 1).trim()
    if (name !== '' && !pairs.has(name)) pairs.set(name, cookieValue)
  }
  return pairs
}

function validateRequiredCookie(raw, required, label) {
  const value = normalizeCookieText(raw)
  const pairs = parseCookiePairs(value)
  const missing = required.filter((name) => !pairs.has(name) || pairs.get(name) === '')
  if (missing.length > 0) {
    throw new Error(`${label} Cookie 缺少必需字段：${missing.join('、')}，可能没有复制完整`)
  }
  return { cookie: value, cookieNames: [...pairs.keys()].slice(0, 40) }
}

/** Validate the cookies needed for an X web session (auth_token). */
export function validateXCookie(raw) {
  return validateRequiredCookie(raw, ['auth_token'], 'X')
}

/** Validate the cookies needed for an Instagram web session. */
export function validateInstagramCookie(raw) {
  return validateRequiredCookie(raw, ['sessionid', 'csrftoken', 'ds_user_id'], 'Instagram')
}

function buildXHeaders(cookie) {
  const pairs = parseCookiePairs(cookie)
  let csrf = pairs.get('ct0')
  let requestCookie = cookie
  if (csrf === undefined || csrf === '') {
    // X enforces a double-submit CSRF check: the x-csrf-token header must match
    // a ct0 cookie. When only auth_token is present we pair a fresh nonce with
    // the request; the account identity still comes solely from auth_token.
    csrf = randomBytes(16).toString('hex')
    requestCookie = `${cookie}; ct0=${csrf}`
  }
  return {
    ...X_HEADERS,
    authorization: `Bearer ${X_WEB_BEARER}`,
    'x-csrf-token': csrf,
    'x-twitter-active-user': 'yes',
    'x-twitter-auth-type': 'OAuth2Session',
    'x-twitter-client-language': 'zh-cn',
    cookie: requestCookie,
  }
}

function extractXAccount(json) {
  if (json === null || typeof json !== 'object') return undefined
  if (typeof json.id_str === 'string' || typeof json.screen_name === 'string') {
    const uid = String(json.id_str ?? json.id ?? '')
    const name = String(json.name ?? json.screen_name ?? '')
    if (uid !== '' || name !== '') return { uid, name }
  }
  // GraphQL "Viewer" queries wrap the user in data.viewer.user_results.result.
  const viewer = json?.data?.viewer?.user_results?.result
  if (viewer !== null && typeof viewer === 'object') {
    const legacy = viewer.legacy !== null && typeof viewer.legacy === 'object' ? viewer.legacy : viewer
    const uid = String(viewer.rest_id ?? legacy.id_str ?? '')
    const name = String(legacy.name ?? legacy.screen_name ?? '')
    if (uid !== '' || name !== '') return { uid, name }
  }
  return undefined
}

const INSTAGRAM_USERNAME_PATTERN = /^[A-Za-z0-9._]{1,30}$/u
const INSTAGRAM_USER_ID_PATTERN = /^[0-9]{1,30}$/u

function normalizeInstagramUsername(value) {
  if (typeof value !== 'string') return undefined
  const name = value.trim()
  return INSTAGRAM_USERNAME_PATTERN.test(name) ? name : undefined
}

function normalizeInstagramUserId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const id = String(value).trim()
  return INSTAGRAM_USER_ID_PATTERN.test(id) ? id : undefined
}

function isInstagramHost(hostname) {
  const host = String(hostname ?? '').toLowerCase()
  return host === 'instagram.com' || host.endsWith('.instagram.com')
}

/**
 * Only https://instagram.com and https://*.instagram.com are accepted for the
 * web fallback. Parsing with URL rejects lookalike hosts such as
 * instagram.com.evil.com, evilinstagram.com, and plain HTTP downgrades.
 */
function isAllowedInstagramUrl(value) {
  try {
    const parsed = new URL(String(value))
    return parsed.protocol === 'https:' && isInstagramHost(parsed.hostname)
  } catch {
    return false
  }
}

function isInstagramLoginUrl(url) {
  try {
    const pathname = new URL(url).pathname
    return /^\/(accounts\/login|login|challenge)(\/|$)/iu.test(pathname)
  } catch {
    return false
  }
}

function buildInstagramWebHeaders(cookie, csrf) {
  const headers = { ...INSTAGRAM_WEB_HEADERS, cookie }
  if (typeof csrf === 'string' && csrf !== '') headers['x-csrftoken'] = csrf
  return headers
}

/**
 * Walk a parsed SSR JSON value and collect username-bearing user objects.
 * Bounded so a hostile or huge JSON blob cannot stall verification.
 */
function collectInstagramUsersFromJson(value, accounts, budget, depth = 0) {
  if (value === null || typeof value !== 'object') return
  if (budget.count >= 20000 || depth > 16) return
  budget.count += 1
  if (!Array.isArray(value)) {
    const name = normalizeInstagramUsername(value.username)
    if (name !== undefined) {
      const uid =
        normalizeInstagramUserId(value.id) ??
        normalizeInstagramUserId(value.pk) ??
        normalizeInstagramUserId(value.pk_id) ??
        normalizeInstagramUserId(value.user_id)
      accounts.push({ name, uid })
    }
  }
  const children = Array.isArray(value) ? value : Object.values(value)
  for (const child of children) {
    if (child !== null && typeof child === 'object') {
      collectInstagramUsersFromJson(child, accounts, budget, depth + 1)
    }
  }
}

/** Extract the balanced `{...}` JSON object that starts at or after startIndex. */
function extractBalancedJsonObject(text, startIndex) {
  const start = text.indexOf('{', startIndex)
  if (start === -1) return undefined
  const limit = Math.min(text.length, start + 4 * 1024 * 1024)
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < limit; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return undefined
}

function parseInstagramSsrJson(candidate, accounts, budget) {
  if (typeof candidate !== 'string') return
  const text = candidate.trim()
  if (text === '' || text.length > 4 * 1024 * 1024) return
  if (!text.startsWith('{') && !text.startsWith('[')) return
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return
  }
  collectInstagramUsersFromJson(data, accounts, budget)
}

/** Parse JSON blobs embedded in <script> tags and window._sharedData. */
function findInstagramAccountsInSsr(html) {
  const accounts = []
  const budget = { count: 0 }
  let scriptCount = 0
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/giu)) {
    if (scriptCount >= 64) break
    scriptCount += 1
    parseInstagramSsrJson(match[1], accounts, budget)
  }
  const sharedIndex = html.search(/window\._sharedData\s*=\s*/u)
  if (sharedIndex !== -1) {
    const equals = html.indexOf('=', sharedIndex)
    if (equals !== -1) {
      parseInstagramSsrJson(extractBalancedJsonObject(html, equals + 1), accounts, budget)
    }
  }
  return accounts
}

function firstInstagramId(text) {
  let best
  for (const pattern of [/"id"\s*:\s*"([0-9]{1,30})"/gu, /\\"id\\"\s*:\s*\\"([0-9]{1,30})\\"/gu]) {
    const match = pattern.exec(text)
    if (match !== null && (best === undefined || match.index < best.index)) {
      best = { index: match.index, uid: match[1] }
    }
  }
  return best?.uid
}

function lastInstagramId(text) {
  let best
  for (const pattern of [/"id"\s*:\s*"([0-9]{1,30})"/gu, /\\"id\\"\s*:\s*\\"([0-9]{1,30})\\"/gu]) {
    for (const match of text.matchAll(pattern)) {
      if (best === undefined || match.index > best.index) {
        best = { index: match.index, uid: match[1] }
      }
    }
  }
  return best?.uid
}

/**
 * Regex scan of the rendered HTML, used when the SSR payload is escaped inside
 * a JS string (`\"username\":\"...\"`) or not a standalone JSON blob.
 */
function findInstagramAccountsInHtml(html) {
  const accounts = []
  const patterns = [
    /"username"\s*:\s*"([^"\\]{1,64})"/gu,
    /\\"username\\"\s*:\s*\\"([^"\\]{1,64})\\"/gu,
  ]
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) {
      const name = normalizeInstagramUsername(match[1])
      if (name === undefined) continue
      const end = match.index + match[0].length
      // Prefer the id that follows the username in the same SSR object.
      let uid = firstInstagramId(html.slice(end, end + 1500))
      if (uid === undefined) {
        const start = Math.max(0, match.index - 400)
        uid = lastInstagramId(html.slice(start, match.index))
      }
      accounts.push({ name, uid })
    }
  }
  return accounts
}

/**
 * Pick the logged-in account from the rendered edit page. Prefer a candidate
 * whose id equals the ds_user_id cookie so unrelated suggested users embedded
 * in the same page are not mistaken for the viewer. When ds_user_id is known
 * but no candidate matches it, only a single unambiguous username is accepted.
 */
function pickInstagramWebAccount(html, pairs) {
  const byName = new Map()
  for (const account of [...findInstagramAccountsInSsr(html), ...findInstagramAccountsInHtml(html)]) {
    const existing = byName.get(account.name)
    if (existing === undefined || (existing.uid === undefined && account.uid !== undefined)) {
      byName.set(account.name, account)
    }
  }
  const candidates = [...byName.values()]
  if (candidates.length === 0) return undefined
  const cookieUid = normalizeInstagramUserId(pairs.get('ds_user_id'))
  if (cookieUid !== undefined) {
    const matched = candidates.find((account) => account.uid === cookieUid)
    if (matched !== undefined) return { name: matched.name, uid: matched.uid }
    if (candidates.length > 1) return undefined
    const only = candidates[0]
    if (only.uid !== undefined && only.uid !== cookieUid) return undefined
    return { name: only.name, uid: only.uid ?? cookieUid }
  }
  const withId = candidates.find((account) => account.uid !== undefined)
  const chosen = withId ?? candidates[0]
  return { name: chosen.name, uid: chosen.uid ?? '' }
}

/**
 * Fallback verification: load the logged-in web edit page with the same cookie
 * through accountFetch (same proxy/fetch transport as the API call). Redirects
 * are followed manually (`redirect: 'manual'`) at most 3 times and only to
 * https://instagram.com or https://*.instagram.com; the final response URL is
 * validated against the same rule before any HTML is parsed. Returns the
 * account or undefined when the page has no logged-in username. Network/proxy
 * failures propagate so callers report them as unreachable instead of an
 * expired login.
 */
async function fetchInstagramWebAccount(cookie, pairs, options) {
  const headers = buildInstagramWebHeaders(cookie, pairs.get('csrftoken'))
  const shared = requestOptions(options)
  let url = INSTAGRAM_WEB_EDIT_URL
  for (let redirects = 0; redirects <= INSTAGRAM_WEB_MAX_REDIRECTS; redirects += 1) {
    const response = await accountFetch(url, { headers, ...shared, redirect: 'manual' })
    const status = response.status
    const responseUrl = typeof response.url === 'string' && response.url !== '' ? response.url : undefined
    // Never trust or parse a response whose effective URL left instagram.com.
    if (responseUrl !== undefined && !isAllowedInstagramUrl(responseUrl)) return undefined
    if (status >= 300 && status < 400) {
      if (redirects >= INSTAGRAM_WEB_MAX_REDIRECTS) return undefined
      const location = response.headers.get('location')
      if (location === null || location === '') return undefined
      let next
      try {
        next = new URL(location, url)
      } catch {
        return undefined
      }
      // Never forward the user's cookie outside https://instagram.com.
      if (!isAllowedInstagramUrl(next.href)) return undefined
      url = next.href
      continue
    }
    if (!response.ok) return undefined
    const finalUrl = responseUrl ?? url
    if (!isAllowedInstagramUrl(finalUrl)) return undefined
    if (isInstagramLoginUrl(finalUrl) || isInstagramLoginUrl(url)) return undefined
    const html = await response.text()
    return pickInstagramWebAccount(html, pairs)
  }
  return undefined
}

function normalizeXScreenName(value) {
  if (typeof value !== 'string') return undefined
  const name = value.trim()
  return /^[A-Za-z0-9_]{1,30}$/u.test(name) ? name : undefined
}

function normalizeXUserId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const id = String(value).trim()
  return /^[0-9]{1,30}$/u.test(id) ? id : undefined
}

/**
 * X often only exposes a base64 GraphQL id (`VXNlcjo...` -> `User:<digits>`)
 * alongside or instead of a numeric rest_id. Decode it when needed.
 */
function decodeXUserId(value) {
  const numeric = normalizeXUserId(value)
  if (numeric !== undefined) return numeric
  if (typeof value !== 'string' || value.length < 4 || value.length > 256) return undefined
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/u.test(value)) return undefined
  let decoded
  try {
    decoded = Buffer.from(value, 'base64').toString('utf8')
  } catch {
    return undefined
  }
  const match = /^(?:User|UserResults):([0-9]{1,30})$/u.exec(decoded)
  return match === null ? undefined : match[1]
}

/**
 * Extract { uid, name } from an SSR user result. `name` follows the existing
 * X convention: display name when non-empty, otherwise the screen_name.
 */
function extractXUserFromSsrResult(user) {
  if (user === null || typeof user !== 'object' || Array.isArray(user)) return undefined
  const core = user.core !== null && typeof user.core === 'object' ? user.core : undefined
  const legacy = user.legacy !== null && typeof user.legacy === 'object' ? user.legacy : undefined
  const screenName = normalizeXScreenName(core?.screen_name ?? legacy?.screen_name ?? user.screen_name)
  const rawDisplayName = core?.name ?? legacy?.name ?? user.name
  const displayName = typeof rawDisplayName === 'string' ? rawDisplayName.trim() : ''
  const uid =
    normalizeXUserId(user.rest_id) ??
    normalizeXUserId(core?.rest_id) ??
    normalizeXUserId(legacy?.id_str) ??
    decodeXUserId(user.id)
  if (screenName === undefined && displayName === '' && uid === undefined) return undefined
  const name = displayName !== '' ? displayName : (screenName ?? '')
  if (name === '' && uid === undefined) return undefined
  return { uid: uid ?? '', name }
}

/** Walk parsed SSR JSON looking specifically for the logged-in `viewer` user. */
function findXViewerAccountInJson(value, budget, depth = 0) {
  if (value === null || typeof value !== 'object') return undefined
  if (budget.count >= 20000 || depth > 16) return undefined
  budget.count += 1
  if (!Array.isArray(value) && Object.prototype.hasOwnProperty.call(value, 'viewer')) {
    const viewer = value.viewer
    if (viewer !== null && typeof viewer === 'object' && !Array.isArray(viewer)) {
      const account = extractXUserFromSsrResult(viewer.user_results?.result)
      if (account !== undefined) return account
    }
  }
  const children = Array.isArray(value) ? value : Object.values(value)
  for (const child of children) {
    if (child !== null && typeof child === 'object') {
      const found = findXViewerAccountInJson(child, budget, depth + 1)
      if (found !== undefined) return found
    }
  }
  return undefined
}

function parseXJsonText(text) {
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  if (trimmed === '' || trimmed.length > 8 * 1024 * 1024) return undefined
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

/** Parse JSON blobs embedded in <script> tags (standalone or `window.X = {...}`). */
function findXViewerInSsrScripts(html) {
  const budget = { count: 0 }
  let scriptCount = 0
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/giu)) {
    if (scriptCount >= 64) break
    scriptCount += 1
    const content = match[1]
    const direct = parseXJsonText(content)
    if (direct !== undefined) {
      const account = findXViewerAccountInJson(direct, budget)
      if (account !== undefined) return account
      continue
    }
    let assignments = 0
    for (const assignment of content.matchAll(/=\s*\{/gu)) {
      if (assignments >= 8) break
      assignments += 1
      const braceIndex = assignment.index + assignment[0].length - 1
      const blob = extractBalancedJsonObject(content, braceIndex)
      if (blob === undefined) continue
      const parsed = parseXJsonText(blob)
      if (parsed === undefined) continue
      const account = findXViewerAccountInJson(parsed, budget)
      if (account !== undefined) return account
    }
  }
  return undefined
}

function decodeXJsonStringValue(raw) {
  try {
    const decoded = JSON.parse(`"${raw}"`)
    if (typeof decoded === 'string') return decoded
  } catch {
    /* fall through to the raw value */
  }
  return raw
}

function readXJsonStringField(text, key) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const pattern = new RegExp(`"${escapedKey}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'u')
  const match = pattern.exec(text)
  return match === null ? undefined : decodeXJsonStringValue(match[1])
}

/**
 * Regex fallback for SSR payloads escaped inside a JS string (`\"viewer\"...`)
 * or otherwise not parseable as standalone JSON. Only looks inside the first
 * `viewer` object so suggested/recommended accounts elsewhere are ignored.
 */
function findXViewerInHtmlPatterns(html) {
  for (const match of html.matchAll(/\\?"viewer\\?"\s*:\s*\\?\{/gu)) {
    const rawWindow = html.slice(match.index, match.index + 12000)
    const text = rawWindow.replace(/\\"/gu, '"')
    const viewerMatch = /"viewer"\s*:\s*\{/u.exec(text)
    if (viewerMatch === null) continue
    const viewerObject = extractBalancedJsonObject(text, viewerMatch.index + viewerMatch[0].length - 1)
    if (viewerObject === undefined) continue
    const resultsIndex = viewerObject.indexOf('"user_results"')
    const scope = resultsIndex === -1 ? viewerObject : viewerObject.slice(resultsIndex)
    const screenName = normalizeXScreenName(readXJsonStringField(scope, 'screen_name'))
    const rawName = readXJsonStringField(scope, 'name')
    const displayName = typeof rawName === 'string' ? rawName.trim() : ''
    const uid =
      normalizeXUserId(readXJsonStringField(scope, 'rest_id')) ??
      decodeXUserId(readXJsonStringField(scope, 'id'))
    if (screenName === undefined && uid === undefined) continue
    const name = displayName !== '' ? displayName : (screenName ?? '')
    if (name === '' && uid === undefined) continue
    return { uid: uid ?? '', name }
  }
  return undefined
}

function pickXWebAccount(html) {
  return findXViewerInSsrScripts(html) ?? findXViewerInHtmlPatterns(html)
}

function isXHost(hostname) {
  const host = String(hostname ?? '').toLowerCase()
  return (
    host === 'x.com' ||
    host.endsWith('.x.com') ||
    host === 'twitter.com' ||
    host.endsWith('.twitter.com')
  )
}

/**
 * Only https://x.com, https://*.x.com, https://twitter.com and
 * https://*.twitter.com are accepted for the home page fallback. Using URL
 * parsing rejects lookalike hosts (x.com.evil.com, evilx.com), foreign hosts
 * and plain HTTP downgrades.
 */
function isAllowedXUrl(value) {
  try {
    const parsed = new URL(String(value))
    return parsed.protocol === 'https:' && isXHost(parsed.hostname)
  } catch {
    return false
  }
}

const X_LOGIN_PATH_PATTERN = /^\/(?:login|i\/flow\/login|i\/flow\/signup|account\/access|sessions?|logout)(?:\/|$)/iu

function isXLoginUrl(url) {
  try {
    return X_LOGIN_PATH_PATTERN.test(new URL(url).pathname)
  } catch {
    return false
  }
}

function looksLikeHtmlDocument(contentType, text) {
  if (/text\/html|application\/xhtml/iu.test(contentType)) return true
  return /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<script\b)/iu.test(text)
}

/** Decode a response body explicitly as UTF-8 so Chinese display names stay intact. */
async function readResponseTextUtf8(response) {
  if (typeof response.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer()
    return new TextDecoder('utf-8').decode(buffer)
  }
  return response.text()
}

/**
 * Fallback verification: load the logged-in x.com/home page with the same
 * cookie through accountFetch (same proxy/fetch transport as the API call).
 * Redirects are followed manually (`redirect: 'manual'`) at most 3 times and
 * only to https://x.com / https://*.x.com / https://twitter.com /
 * https://*.twitter.com; the final response URL is validated against the same
 * rule before any HTML is parsed.
 *
 * Returns { kind: 'account', account } when the SSR viewer user is found,
 * { kind: 'anonymous' } when the page has no logged-in user (or bounced to the
 * login page), and { kind: 'blocked' | 'http-error' | 'unusable' } otherwise so
 * the caller can keep the original API failure message. Network/proxy failures
 * propagate so callers report them as unreachable instead of an expired login.
 */
async function fetchXWebAccount(cookie, options) {
  const headers = { ...X_WEB_HEADERS, cookie }
  const shared = requestOptions(options)
  let url = X_HOME_URL
  for (let redirects = 0; redirects <= X_WEB_MAX_REDIRECTS; redirects += 1) {
    const response = await accountFetch(url, { headers, ...shared, redirect: 'manual' })
    const status = response.status
    const responseUrl = typeof response.url === 'string' && response.url !== '' ? response.url : undefined
    // Never trust or parse a response whose effective URL left x.com/twitter.com.
    if (responseUrl !== undefined && !isAllowedXUrl(responseUrl)) return { kind: 'blocked' }
    if (status >= 300 && status < 400) {
      if (redirects >= X_WEB_MAX_REDIRECTS) return { kind: 'blocked' }
      const location = response.headers.get('location')
      if (location === null || location === '') return { kind: 'blocked' }
      let next
      try {
        next = new URL(location, url)
      } catch {
        return { kind: 'blocked' }
      }
      // Never forward the user's cookie outside x.com/twitter.com or over http.
      if (!isAllowedXUrl(next.href)) return { kind: 'blocked' }
      if (isXLoginUrl(next.href)) return { kind: 'anonymous' }
      url = next.href
      continue
    }
    if (!response.ok) return { kind: 'http-error', status }
    const finalUrl = responseUrl ?? url
    if (!isAllowedXUrl(finalUrl)) return { kind: 'blocked' }
    if (isXLoginUrl(finalUrl) || isXLoginUrl(url)) return { kind: 'anonymous' }
    const contentType = String(response.headers?.get?.('content-type') ?? '')
    const html = await readResponseTextUtf8(response)
    if (!looksLikeHtmlDocument(contentType, html)) return { kind: 'unusable' }
    const account = pickXWebAccount(html)
    if (account !== undefined) return { kind: 'account', account }
    return { kind: 'anonymous' }
  }
  return { kind: 'blocked' }
}

/**
 * Verify an X cookie by calling verify_credentials with the user's own
 * session. When that API is retired/blocked (401/403/404/429/5xx), returns
 * non-JSON or does not yield an account, fall back to the x.com/home SSR
 * `viewer` user so a genuinely logged-in session is still recognized; only a
 * fallback page without a viewer user is reported as an expired login.
 * Returns { ok: true, account: { uid, name } } or { ok: false, message }.
 * Cookie values are never echoed in the result.
 */
export async function fetchXAccount(cookie, options) {
  if (typeof cookie !== 'string' || cookie.trim() === '') return { ok: false, message: '还没有配置 X Cookie' }
  try {
    const value = normalizeCookieText(cookie)
    const pairs = parseCookiePairs(value)
    if (!pairs.has('auth_token') || pairs.get('auth_token') === '') {
      return { ok: false, message: 'X Cookie 缺少必需字段：auth_token' }
    }
    let failure
    let response
    try {
      response = await accountFetch(X_VERIFY_URL, {
        headers: buildXHeaders(value),
        ...requestOptions(options),
      })
    } catch (error) {
      // Network/proxy failure stays network-unreachable; retrying another host
      // would only repeat the same failure and muddy the message.
      return { ok: false, message: String(error?.message ?? error) }
    }
    const status = response.status
    if (status === 401 || status === 403) {
      failure = { message: X_EXPIRED_MESSAGE }
    } else if (status === 429) {
      failure = { message: 'X 接口限流，请稍后再试' }
    } else if (!response.ok) {
      failure = { message: `X 账号接口返回 HTTP ${status}` }
    } else {
      let json
      let parsed = false
      try {
        json = await readJson(response)
        parsed = true
      } catch (error) {
        failure = { message: String(error?.message ?? error) }
      }
      if (parsed) {
        const account = extractXAccount(json)
        if (account !== undefined) return { ok: true, account }
        const apiMessage = Array.isArray(json?.errors)
          ? json.errors.find((item) => typeof item?.message === 'string')?.message
          : undefined
        failure = { message: apiMessage ?? 'X 账号接口没有返回登录信息，Cookie 可能已失效' }
      }
    }
    const fallback = await fetchXWebAccount(value, options)
    if (fallback.kind === 'account') return { ok: true, account: fallback.account }
    if (fallback.kind === 'anonymous') return { ok: false, message: X_EXPIRED_MESSAGE }
    return { ok: false, message: failure?.message ?? 'X 账号接口没有返回登录信息，Cookie 可能已失效' }
  } catch (error) {
    return { ok: false, message: String(error?.message ?? error) }
  }
}

/**
 * Verify an Instagram cookie through i.instagram.com current_user.
 * When the API is blocked (403/429/404/5xx), rate limited, returns non-JSON or
 * reports login_required, fall back to the www.instagram.com edit page SSR so a
 * genuinely logged-in session is still recognized; only a fallback page without
 * any logged-in username is reported as an expired login.
 * Returns { ok: true, account: { uid, name } } or { ok: false, message }.
 * Cookie values are never echoed in the result.
 */
export async function fetchInstagramAccount(cookie, options) {
  if (typeof cookie !== 'string' || cookie.trim() === '') return { ok: false, message: '还没有配置 Instagram Cookie' }
  try {
    const value = normalizeCookieText(cookie)
    const pairs = parseCookiePairs(value)
    if (!pairs.has('sessionid') || pairs.get('sessionid') === '') {
      return { ok: false, message: 'Instagram Cookie 缺少必需字段：sessionid' }
    }
    const headers = { ...INSTAGRAM_HEADERS, cookie: value }
    const csrf = pairs.get('csrftoken')
    if (csrf !== undefined && csrf !== '') headers['x-csrftoken'] = csrf
    const response = await accountFetch(INSTAGRAM_CURRENT_USER_URL, {
      headers,
      ...requestOptions(options),
    })
    const status = response.status
    const text = await response.text()
    let failure
    if (status === 401 || status === 403) {
      failure = { message: INSTAGRAM_EXPIRED_MESSAGE, fallback: true }
    } else if (status === 429) {
      failure = { message: 'Instagram 接口限流，请稍后再试', fallback: true }
    } else if (status === 404 || status >= 500 || (status >= 300 && status < 400)) {
      failure = { message: INSTAGRAM_EXPIRED_MESSAGE, fallback: true }
    } else if (!response.ok) {
      return { ok: false, message: `Instagram 账号接口返回 HTTP ${status}` }
    } else {
      let json
      let parsed = false
      try {
        json = JSON.parse(text)
        parsed = true
      } catch {
        failure = {
          message: `接口返回的不是 JSON（HTTP ${status}）；${INSTAGRAM_EXPIRED_MESSAGE}`,
          fallback: true,
        }
      }
      if (parsed) {
        if (json?.status === 'fail' || json?.message === 'login_required' || json?.require_login === true) {
          failure = { message: INSTAGRAM_EXPIRED_MESSAGE, fallback: true }
        } else {
          const user = json?.user ?? json?.logged_in_user
          if (user === null || typeof user !== 'object') {
            return { ok: false, message: 'Instagram 账号接口没有返回登录信息，Cookie 可能已失效' }
          }
          const name = String(user.username ?? user.full_name ?? '')
          const uid = String(user.pk ?? user.pk_id ?? user.id ?? pairs.get('ds_user_id') ?? '')
          if (name === '' && uid === '') {
            return { ok: false, message: 'Instagram 账号接口没有返回登录信息，Cookie 可能已失效' }
          }
          return { ok: true, account: { uid, name } }
        }
      }
    }
    if (failure === undefined || failure.fallback !== true) {
      return { ok: false, message: failure?.message ?? 'Instagram 账号接口没有返回登录信息，Cookie 可能已失效' }
    }
    const fallback = await fetchInstagramWebAccount(value, pairs, options)
    if (fallback !== undefined) return { ok: true, account: fallback }
    return { ok: false, message: failure.message }
  } catch (error) {
    return { ok: false, message: String(error?.message ?? error) }
  }
}
