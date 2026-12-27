/**
 * Account operations for the video mode. All network calls happen on the Host;
 * cookie values are returned to the service only for durable credential storage
 * and are never part of a Client-facing result.
 */
import qrcode from './vendor/qrcode.mjs'

export const BILIBILI_CREDENTIAL = 'dsh-video-mode/bilibili'
export const DOUYIN_CREDENTIAL = 'dsh-video-mode/douyin'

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
