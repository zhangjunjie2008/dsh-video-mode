/**
 * Account operations for the video mode. All network calls happen on the Host;
 * cookie values are returned to the service only for durable credential storage
 * and are never part of a Client-facing result.
 */
import { randomBytes } from 'node:crypto'
import qrcode from './vendor/qrcode.mjs'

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

/**
 * Verify an X cookie by calling verify_credentials with the user's own
 * session. Returns { ok: true, account: { uid, name } } or { ok: false, message }.
 * Cookie values are never echoed in the result.
 */
export async function fetchXAccount(cookie) {
  if (typeof cookie !== 'string' || cookie.trim() === '') return { ok: false, message: '还没有配置 X Cookie' }
  try {
    const value = normalizeCookieText(cookie)
    const pairs = parseCookiePairs(value)
    if (!pairs.has('auth_token') || pairs.get('auth_token') === '') {
      return { ok: false, message: 'X Cookie 缺少必需字段：auth_token' }
    }
    const response = await fetch(X_VERIFY_URL, {
      headers: buildXHeaders(value),
      signal: timeout(15000),
    })
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: 'X 登录已失效，请重新登录' }
    }
    if (response.status === 429) return { ok: false, message: 'X 接口限流，请稍后再试' }
    if (!response.ok) return { ok: false, message: `X 账号接口返回 HTTP ${response.status}` }
    const json = await readJson(response)
    const account = extractXAccount(json)
    if (account !== undefined) return { ok: true, account }
    const apiMessage = Array.isArray(json?.errors) ? json.errors.find((item) => typeof item?.message === 'string')?.message : undefined
    return { ok: false, message: apiMessage ?? 'X 账号接口没有返回登录信息，Cookie 可能已失效' }
  } catch (error) {
    return { ok: false, message: String(error?.message ?? error) }
  }
}

/**
 * Verify an Instagram cookie through i.instagram.com current_user.
 * Returns { ok: true, account: { uid, name } } or { ok: false, message }.
 * Cookie values are never echoed in the result.
 */
export async function fetchInstagramAccount(cookie) {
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
    const response = await fetch(INSTAGRAM_CURRENT_USER_URL, {
      headers,
      signal: timeout(15000),
    })
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: 'Instagram 登录已失效，请重新登录' }
    }
    if (response.status === 429) return { ok: false, message: 'Instagram 接口限流，请稍后再试' }
    if (!response.ok) return { ok: false, message: `Instagram 账号接口返回 HTTP ${response.status}` }
    const json = await readJson(response)
    if (json?.status === 'fail' || json?.message === 'login_required' || json?.require_login === true) {
      return { ok: false, message: 'Instagram 登录已失效，请重新登录' }
    }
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
  } catch (error) {
    return { ok: false, message: String(error?.message ?? error) }
  }
}
