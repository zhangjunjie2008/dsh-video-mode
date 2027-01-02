import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import {
  ACCOUNT_NETWORK_UNREACHABLE_MESSAGE,
  accountFetch,
  fetchInstagramAccount as fetchInstagramAccountRaw,
  fetchXAccount as fetchXAccountRaw,
  proxyTunnelRequest,
  resolveAccountProxy,
  validateInstagramCookie,
  validateXCookie,
} from '../accounts.js'

// Existing tests exercise the direct-connection path explicitly so they stay
// deterministic regardless of any proxy configured on the test machine.
const fetchXAccount = (cookie, options = {}) => fetchXAccountRaw(cookie, { proxy: '', ...options })
const fetchInstagramAccount = (cookie, options = {}) => fetchInstagramAccountRaw(cookie, { proxy: '', ...options })

const PROXY_ENV_NAMES = [
  'DSH_VIDEO_MODE_PROXY',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
]

/** Save, clear and restore every proxy environment variable for one test. */
function isolateProxyEnv(t) {
  const saved = {}
  for (const name of PROXY_ENV_NAMES) {
    saved[name] = process.env[name]
    delete process.env[name]
  }
  t.after(() => {
    for (const name of PROXY_ENV_NAMES) {
      if (saved[name] === undefined) delete process.env[name]
      else process.env[name] = saved[name]
    }
  })
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** Stub global fetch for one test, restoring the original when the test ends. */
function createFetchMock(t) {
  const original = globalThis.fetch
  const calls = []
  const mock = {
    calls,
    handler: () => jsonResponse({}),
    respond(responder) {
      calls.length = 0
      mock.handler = responder
      return calls
    },
  }
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return mock.handler(String(url), init)
  }
  t.after(() => {
    globalThis.fetch = original
  })
  return mock
}

test('validateXCookie requires auth_token and normalizes the cookie text', () => {
  const valid = validateXCookie('  Cookie: auth_token=fake-x-token; ct0=fake-csrf  ')
  assert.equal(valid.cookie, 'auth_token=fake-x-token; ct0=fake-csrf')
  assert.deepEqual(valid.cookieNames, ['auth_token', 'ct0'])
  assert.deepEqual(validateXCookie('auth_token=only-token').cookieNames, ['auth_token'])

  assert.throws(() => validateXCookie(123), /Cookie 必须是文本/u)
  assert.throws(() => validateXCookie(''), /Cookie 不能为空/u)
  assert.throws(() => validateXCookie('auth_token=a\nct0=b'), /换行/u)
  assert.throws(() => validateXCookie('x'.repeat(16385)), /太长/u)
  assert.throws(() => validateXCookie('ct0=fake-csrf'), /auth_token/u)
  assert.throws(() => validateXCookie('auth_token='), /auth_token/u)
})

test('validateInstagramCookie requires sessionid, csrftoken and ds_user_id', () => {
  const valid = validateInstagramCookie('  sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42; mid=m  ')
  assert.equal(valid.cookie, 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42; mid=m')
  assert.deepEqual(valid.cookieNames, ['sessionid', 'csrftoken', 'ds_user_id', 'mid'])

  assert.throws(() => validateInstagramCookie('sessionid=fake-session'), /csrftoken、ds_user_id/u)
  assert.throws(() => validateInstagramCookie('sessionid=s; ds_user_id=42'), /csrftoken/u)
  assert.throws(() => validateInstagramCookie('sessionid=s; csrftoken=c'), /ds_user_id/u)
  assert.throws(() => validateInstagramCookie('sessionid=; csrftoken=c; ds_user_id=42'), /sessionid/u)
  assert.throws(() => validateInstagramCookie('csrftoken=c; ds_user_id=42'), /sessionid/u)
  assert.throws(() => validateInstagramCookie(null), /Cookie 必须是文本/u)
})

test('fetchXAccount verifies a cookie through verify_credentials', async (t) => {
  const net = createFetchMock(t)
  const calls = net.respond(() => jsonResponse({ id_str: '12', screen_name: 'jack', name: 'Jack' }))
  const result = await fetchXAccount('auth_token=fake-x-token; ct0=fake-ct0')
  assert.deepEqual(result, { ok: true, account: { uid: '12', name: 'Jack' } })
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /^https:\/\/api\.x\.com\/1\.1\/account\/verify_credentials\.json/u)
  const headers = calls[0].init.headers
  assert.equal(headers.cookie, 'auth_token=fake-x-token; ct0=fake-ct0')
  assert.equal(headers['x-csrf-token'], 'fake-ct0')
  assert.match(headers.authorization, /^Bearer /u)
  assert.equal(headers['x-twitter-active-user'], 'yes')
  assert.ok(calls[0].init.signal instanceof AbortSignal)
})

test('fetchXAccount understands GraphQL Viewer responses', async (t) => {
  const net = createFetchMock(t)
  net.respond(() =>
    jsonResponse({
      data: {
        viewer: {
          user_results: {
            result: { __typename: 'User', rest_id: '99', legacy: { screen_name: 'viewer', name: 'Viewer Name' } },
          },
        },
      },
    }),
  )
  const result = await fetchXAccount('auth_token=fake-x-token; ct0=fake-ct0')
  assert.deepEqual(result, { ok: true, account: { uid: '99', name: 'Viewer Name' } })
})

test('fetchXAccount pairs a fresh CSRF nonce when ct0 is absent', async (t) => {
  const net = createFetchMock(t)
  const calls = net.respond(() => jsonResponse({ id_str: '7', screen_name: 'noct0', name: 'No CT0' }))
  const result = await fetchXAccount('auth_token=fake-x-token')
  assert.deepEqual(result, { ok: true, account: { uid: '7', name: 'No CT0' } })
  const headers = calls[0].init.headers
  assert.match(headers['x-csrf-token'], /^[0-9a-f]{32}$/u)
  assert.equal(headers.cookie, `auth_token=fake-x-token; ct0=${headers['x-csrf-token']}`)
})

test('fetchXAccount rejects invalid or expired cookies without echoing cookie values', async (t) => {
  const net = createFetchMock(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const messages = []

  net.respond(() => jsonResponse({ errors: [{ code: 32, message: 'Could not authenticate you.' }] }, 401))
  let result = await fetchXAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /失效/u)
  messages.push(result.message)

  net.respond(() => jsonResponse({}, 403))
  result = await fetchXAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /失效/u)
  messages.push(result.message)

  net.respond(() => jsonResponse({ errors: [{ code: 32, message: 'Could not authenticate you.' }] }, 200))
  result = await fetchXAccount(cookie)
  assert.equal(result.ok, false)
  assert.equal(result.message, 'Could not authenticate you.')
  messages.push(result.message)

  net.respond(() => jsonResponse({}, 500))
  result = await fetchXAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /HTTP 500/u)
  messages.push(result.message)

  net.respond(() => new Response('<html>not json</html>', { status: 200 }))
  result = await fetchXAccount(cookie)
  assert.equal(result.ok, false)
  // Non-JSON API responses now trigger the x.com/home fallback; the mocked
  // HTML page has no viewer user, so the login is reported as expired.
  assert.match(result.message, /失效/u)
  messages.push(result.message)

  const calls = net.respond(() => {
    throw new Error('network down')
  })
  result = await fetchXAccount(cookie)
  assert.deepEqual(result, { ok: false, message: ACCOUNT_NETWORK_UNREACHABLE_MESSAGE })
  assert.equal(calls.length, 1)
  messages.push(result.message)

  for (const message of messages) {
    assert.equal(String(message).includes('secret-x-token'), false)
    assert.equal(String(message).includes('secret-ct0'), false)
  }
})

test('fetchXAccount validates input before making a request', async (t) => {
  const net = createFetchMock(t)
  const calls = net.respond(() => jsonResponse({}))
  assert.deepEqual(await fetchXAccount(''), { ok: false, message: '还没有配置 X Cookie' })
  assert.deepEqual(await fetchXAccount('   '), { ok: false, message: '还没有配置 X Cookie' })
  assert.equal((await fetchXAccount(undefined)).ok, false)
  assert.match((await fetchXAccount('ct0=fake-ct0')).message, /auth_token/u)
  assert.equal(calls.length, 0)
})

test('fetchInstagramAccount verifies a cookie through current_user', async (t) => {
  const net = createFetchMock(t)
  const calls = net.respond(() =>
    jsonResponse({ status: 'ok', user: { pk: 4321, username: 'insta_user', full_name: 'Insta User' } }),
  )
  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42'
  const result = await fetchInstagramAccount(cookie)
  assert.deepEqual(result, { ok: true, account: { uid: '4321', name: 'insta_user' } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://i.instagram.com/api/v1/accounts/current_user/?edit=true')
  const headers = calls[0].init.headers
  assert.equal(headers.cookie, cookie)
  assert.equal(headers['x-csrftoken'], 'fake-csrf')
  assert.equal(headers['x-ig-app-id'], '936619743392459')
  assert.ok(calls[0].init.signal instanceof AbortSignal)
})

test('fetchInstagramAccount falls back to ds_user_id when pk is missing', async (t) => {
  const net = createFetchMock(t)
  net.respond(() => jsonResponse({ status: 'ok', user: { username: 'onlyname' } }))
  const result = await fetchInstagramAccount('sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=555')
  assert.deepEqual(result, { ok: true, account: { uid: '555', name: 'onlyname' } })
})

test('fetchInstagramAccount reports expired sessions and errors without echoing cookie values', async (t) => {
  const net = createFetchMock(t)
  const cookie = 'sessionid=secret-session; csrftoken=secret-csrf; ds_user_id=42'
  const messages = []

  net.respond(() => jsonResponse({ message: 'login_required' }, 401))
  let result = await fetchInstagramAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /失效/u)
  messages.push(result.message)

  net.respond(() => jsonResponse({}, 403))
  result = await fetchInstagramAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /失效/u)
  messages.push(result.message)

  net.respond(() => jsonResponse({ message: 'Please wait a few minutes' }, 429))
  result = await fetchInstagramAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /限流/u)
  messages.push(result.message)

  net.respond(() => jsonResponse({ message: 'login_required', require_login: true }, 200))
  result = await fetchInstagramAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /失效/u)
  messages.push(result.message)

  net.respond(() => jsonResponse({ status: 'fail' }, 200))
  result = await fetchInstagramAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /失效/u)
  messages.push(result.message)

  net.respond(() => jsonResponse({ status: 'ok' }, 200))
  result = await fetchInstagramAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /没有返回登录信息/u)
  messages.push(result.message)

  net.respond(() => jsonResponse({}, 400))
  result = await fetchInstagramAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /HTTP 400/u)
  messages.push(result.message)

  net.respond(() => new Response('<html>checkpoint</html>', { status: 200 }))
  result = await fetchInstagramAccount(cookie)
  assert.equal(result.ok, false)
  assert.match(result.message, /JSON/u)
  messages.push(result.message)

  net.respond(() => {
    throw new Error('network down')
  })
  result = await fetchInstagramAccount(cookie)
  assert.deepEqual(result, { ok: false, message: ACCOUNT_NETWORK_UNREACHABLE_MESSAGE })
  messages.push(result.message)

  for (const message of messages) {
    assert.equal(String(message).includes('secret-session'), false)
    assert.equal(String(message).includes('secret-csrf'), false)
  }

  const calls = net.respond(() => jsonResponse({}))
  assert.deepEqual(await fetchInstagramAccount(''), { ok: false, message: '还没有配置 Instagram Cookie' })
  assert.equal((await fetchInstagramAccount(undefined)).ok, false)
  assert.match((await fetchInstagramAccount('csrftoken=c; ds_user_id=42')).message, /sessionid/u)
  assert.equal(calls.length, 0)
})

/* --------------------------------------------------- proxy-aware account fetch */

function proxyRecorder() {
  const calls = []
  const recorder = {
    calls,
    handler: () => jsonResponse({}),
    async request(url, proxyUrl, init) {
      calls.push({ url: String(url), proxyUrl, init })
      return recorder.handler(String(url), init)
    },
    respond(responder) {
      calls.length = 0
      recorder.handler = responder
      return calls
    },
  }
  return recorder
}

test('fetchXAccount verifies through an HTTP proxy CONNECT tunnel when a proxy is configured', async (t) => {
  isolateProxyEnv(t)
  const netMock = createFetchMock(t)
  const directCalls = netMock.respond(() => {
    throw new Error('direct fetch must not be used when the proxy tunnel works')
  })
  const proxy = proxyRecorder()
  const proxyCalls = proxy.respond(() => jsonResponse({ id_str: '12', screen_name: 'jack', name: 'Jack' }))

  const cookie = 'auth_token=fake-x-token; ct0=fake-ct0'
  const result = await fetchXAccountRaw(cookie, {
    proxy: 'http://user:pass@127.0.0.1:7890',
    proxyRequest: proxy.request,
  })

  assert.deepEqual(result, { ok: true, account: { uid: '12', name: 'Jack' } })
  assert.equal(proxyCalls.length, 1)
  assert.match(proxyCalls[0].url, /^https:\/\/api\.x\.com\/1\.1\/account\/verify_credentials\.json/u)
  assert.equal(proxyCalls[0].proxyUrl, 'http://user:pass@127.0.0.1:7890')
  assert.equal(proxyCalls[0].init.headers.cookie, cookie)
  assert.equal(proxyCalls[0].init.headers['x-csrf-token'], 'fake-ct0')
  assert.ok(proxyCalls[0].init.signal instanceof AbortSignal)
  assert.equal(directCalls.length, 0)
})

test('fetchInstagramAccount verifies through an HTTP proxy CONNECT tunnel when a proxy is configured', async (t) => {
  isolateProxyEnv(t)
  const netMock = createFetchMock(t)
  const directCalls = netMock.respond(() => {
    throw new Error('direct fetch must not be used when the proxy tunnel works')
  })
  const proxy = proxyRecorder()
  const proxyCalls = proxy.respond(() =>
    jsonResponse({ status: 'ok', user: { pk: 4321, username: 'insta_user', full_name: 'Insta User' } }),
  )

  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42'
  const result = await fetchInstagramAccountRaw(cookie, {
    proxy: 'http://127.0.0.1:7890',
    proxyRequest: proxy.request,
  })

  assert.deepEqual(result, { ok: true, account: { uid: '4321', name: 'insta_user' } })
  assert.equal(proxyCalls.length, 1)
  assert.equal(proxyCalls[0].url, 'https://i.instagram.com/api/v1/accounts/current_user/?edit=true')
  assert.equal(proxyCalls[0].proxyUrl, 'http://127.0.0.1:7890')
  assert.equal(proxyCalls[0].init.headers.cookie, cookie)
  assert.equal(proxyCalls[0].init.headers['x-csrftoken'], 'fake-csrf')
  assert.equal(directCalls.length, 0)
})

test('X/IG account verification auto-detects DSH_VIDEO_MODE_PROXY when no proxy option is given', async (t) => {
  isolateProxyEnv(t)
  process.env.DSH_VIDEO_MODE_PROXY = 'http://127.0.0.1:7890'
  assert.deepEqual(resolveAccountProxy(), { kind: 'http', url: 'http://127.0.0.1:7890' })

  const netMock = createFetchMock(t)
  const directCalls = netMock.respond(() => {
    throw new Error('direct fetch must not be used when the proxy tunnel works')
  })
  const proxy = proxyRecorder()
  const proxyCalls = proxy.respond((url) => {
    if (url.includes('api.x.com')) return jsonResponse({ id_str: '77', screen_name: 'envproxied', name: 'Env Proxied' })
    return jsonResponse({ status: 'ok', user: { pk: 88, username: 'env_ig', full_name: 'Env IG' } })
  })

  const x = await fetchXAccountRaw('auth_token=fake-x-token; ct0=fake-ct0', { proxyRequest: proxy.request })
  assert.deepEqual(x, { ok: true, account: { uid: '77', name: 'Env Proxied' } })
  const ig = await fetchInstagramAccountRaw('sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42', {
    proxyRequest: proxy.request,
  })
  assert.deepEqual(ig, { ok: true, account: { uid: '88', name: 'env_ig' } })

  assert.equal(proxyCalls.length, 2)
  assert.equal(proxyCalls[0].proxyUrl, 'http://127.0.0.1:7890')
  assert.equal(proxyCalls[1].proxyUrl, 'http://127.0.0.1:7890')
  assert.equal(directCalls.length, 0)
})

test('X/IG account verification reports network unreachable instead of expired login when no proxy times out', async (t) => {
  isolateProxyEnv(t)
  const netMock = createFetchMock(t)
  const calls = netMock.respond(() => {
    const error = new Error('The operation was aborted due to timeout')
    error.name = 'TimeoutError'
    throw error
  })

  const x = await fetchXAccountRaw('auth_token=fake-x-token; ct0=fake-ct0', { proxy: '' })
  assert.deepEqual(x, { ok: false, message: ACCOUNT_NETWORK_UNREACHABLE_MESSAGE })
  assert.match(x.message, /网络不可达/u)
  assert.match(x.message, /代理/u)
  assert.doesNotMatch(x.message, /失效|登录/u)

  const ig = await fetchInstagramAccountRaw('sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42', { proxy: '' })
  assert.deepEqual(ig, { ok: false, message: ACCOUNT_NETWORK_UNREACHABLE_MESSAGE })
  assert.match(ig.message, /网络不可达/u)
  assert.doesNotMatch(ig.message, /失效|登录/u)
  assert.equal(calls.length, 2)
})

test('X/IG account verification reports connection refused without a proxy as network unreachable', async (t) => {
  isolateProxyEnv(t)
  const netMock = createFetchMock(t)
  netMock.respond(() => {
    throw Object.assign(new Error('connect ECONNREFUSED 104.18.0.1:443'), { code: 'ECONNREFUSED' })
  })

  const x = await fetchXAccountRaw('auth_token=fake-x-token; ct0=fake-ct0', { proxy: '' })
  assert.deepEqual(x, { ok: false, message: ACCOUNT_NETWORK_UNREACHABLE_MESSAGE })
  assert.doesNotMatch(x.message, /失效|登录/u)

  const ig = await fetchInstagramAccountRaw('sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42', { proxy: '' })
  assert.deepEqual(ig, { ok: false, message: ACCOUNT_NETWORK_UNREACHABLE_MESSAGE })
  assert.doesNotMatch(ig.message, /失效|登录/u)
})

test('X/IG account verification falls back to direct when a SOCKS proxy cannot be tunneled and says so', async (t) => {
  isolateProxyEnv(t)
  const netMock = createFetchMock(t)
  const directCalls = netMock.respond(() => {
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  })
  let proxyCalled = false
  const proxyRequest = async () => {
    proxyCalled = true
    return jsonResponse({})
  }

  const x = await fetchXAccountRaw('auth_token=fake-x-token; ct0=fake-ct0', {
    proxy: 'socks5://user:secretpass@127.0.0.1:1080',
    proxyRequest,
  })
  assert.equal(proxyCalled, false)
  assert.equal(directCalls.length, 1)
  assert.equal(x.ok, false)
  assert.match(x.message, /SOCKS/u)
  assert.match(x.message, /网络不可达/u)
  assert.doesNotMatch(x.message, /失效|登录/u)
  assert.equal(x.message.includes('secretpass'), false)

  const ig = await fetchInstagramAccountRaw('sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42', {
    proxy: 'socks5://127.0.0.1:1080',
    proxyRequest,
  })
  assert.equal(proxyCalled, false)
  assert.equal(directCalls.length, 2)
  assert.equal(ig.ok, false)
  assert.match(ig.message, /SOCKS/u)
  assert.match(ig.message, /网络不可达/u)
  assert.doesNotMatch(ig.message, /失效|登录/u)
})

test('X/IG account verification falls back to direct when the proxy tunnel fails and reports both failures', async (t) => {
  isolateProxyEnv(t)
  const netMock = createFetchMock(t)
  const proxyRequest = async () => {
    throw new Error('代理 CONNECT 返回 HTTP 407')
  }

  // Tunnel failure but direct works: use the direct result.
  const directCalls = netMock.respond(() => jsonResponse({ id_str: '5', screen_name: 'fallback', name: 'Fallback' }))
  const ok = await fetchXAccountRaw('auth_token=fake-x-token; ct0=fake-ct0', {
    proxy: 'http://127.0.0.1:7890',
    proxyRequest,
  })
  assert.deepEqual(ok, { ok: true, account: { uid: '5', name: 'Fallback' } })
  assert.equal(directCalls.length, 1)

  // Tunnel failure and direct failure: report both honestly.
  netMock.respond(() => {
    throw Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })
  })
  const failed = await fetchInstagramAccountRaw('sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42', {
    proxy: 'http://127.0.0.1:7890',
    proxyRequest,
  })
  assert.equal(failed.ok, false)
  assert.match(failed.message, /代理连接失败/u)
  assert.match(failed.message, /代理 CONNECT 返回 HTTP 407/u)
  assert.match(failed.message, /网络不可达/u)
  assert.doesNotMatch(failed.message, /失效|登录/u)
})

test('accountFetch returns a usable Response from an injected proxy transport', async (t) => {
  isolateProxyEnv(t)
  const response = await accountFetch('https://api.x.com/test', {
    proxy: '127.0.0.1:7890',
    headers: { cookie: 'auth_token=x' },
    proxyRequest: async () => jsonResponse({ id_str: '1', screen_name: 'ok', name: 'OK' }),
  })
  assert.equal(response.ok, true)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { id_str: '1', screen_name: 'ok', name: 'OK' })
})

/* ------------------------------------------- Instagram SSR fallback (www edit page) */

const IG_EDIT_URL = 'https://www.instagram.com/accounts/edit/'
const IG_API_URL = 'https://i.instagram.com/api/v1/accounts/current_user/?edit=true'

function htmlResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
}

test('fetchInstagramAccount falls back to the www edit page SSR when the API returns 403', async (t) => {
  isolateProxyEnv(t)
  const calls = []
  const cookie = 'sessionid=secret-session; csrftoken=secret-csrf; ds_user_id=75864335752'
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url) === IG_API_URL) {
      return jsonResponse(
        { message: "We're sorry, but something went wrong. Please try again.", status_code: '403', status: 'fail' },
        403,
      )
    }
    assert.equal(String(url), IG_EDIT_URL)
    return htmlResponse(
      '<html><body><script type="application/json">{"require":[],"user":{"username":"yuyu00427","id":"75864335752"}}</script></body></html>',
    )
  }

  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: true, account: { uid: '75864335752', name: 'yuyu00427' } })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, IG_API_URL)
  assert.equal(calls[0].init.redirect, undefined)
  assert.equal(calls[1].url, IG_EDIT_URL)
  assert.equal(calls[1].init.redirect, 'manual')
  assert.equal(calls[1].init.headers.cookie, cookie)
  assert.equal(calls[1].init.headers['x-requested-with'], undefined)
  assert.match(calls[1].init.headers.accept, /text\/html/u)
  assert.ok(calls[1].init.signal instanceof AbortSignal)
})

test('fetchInstagramAccount SSR fallback uses the same proxy transport and understands escaped SSR JSON', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=secret-session; csrftoken=secret-csrf; ds_user_id=75864335752'
  const proxy = proxyRecorder()
  const proxyCalls = proxy.respond((url) => {
    if (url === IG_API_URL) return jsonResponse({ message: 'blocked', status_code: '403', status: 'fail' }, 403)
    assert.equal(url, IG_EDIT_URL)
    return htmlResponse(
      '<html><script>window.__data = "{\\"user\\":{\\"username\\":\\"yuyu00427\\",\\"id\\":\\"75864335752\\"}}";</script></html>',
    )
  })

  const result = await fetchInstagramAccountRaw(cookie, {
    proxy: 'http://127.0.0.1:7890',
    proxyRequest: proxy.request,
  })
  assert.deepEqual(result, { ok: true, account: { uid: '75864335752', name: 'yuyu00427' } })
  assert.equal(proxyCalls.length, 2)
  assert.equal(proxyCalls[0].init.redirect, undefined)
  assert.equal(proxyCalls[1].url, IG_EDIT_URL)
  assert.equal(proxyCalls[1].proxyUrl, 'http://127.0.0.1:7890')
  assert.equal(proxyCalls[1].init.redirect, 'manual')
  assert.equal(proxyCalls[1].init.headers.cookie, cookie)
})

test('fetchInstagramAccount SSR fallback prefers the candidate matching ds_user_id over suggested users', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=75864335752'
  const fetchImpl = async (url) => {
    if (String(url) === IG_API_URL) return jsonResponse({ message: 'login_required' }, 403)
    return htmlResponse(
      '<html><script>window.__x = {"suggested":{"username":"someone_else","id":"999"},"viewer":{"username":"yuyu00427","id":"75864335752"}}</script></html>',
    )
  }
  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: true, account: { uid: '75864335752', name: 'yuyu00427' } })
})

test('fetchInstagramAccount SSR fallback falls back to the ds_user_id cookie when no nearby id exists', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=555'
  const fetchImpl = async (url) => {
    if (String(url) === IG_API_URL) return jsonResponse({}, 403)
    return htmlResponse(
      '<html><script>window._sharedData = {"config":{"viewer":{"username":"onlyname"}}};</script></html>',
    )
  }
  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: true, account: { uid: '555', name: 'onlyname' } })
})

test('fetchInstagramAccount SSR fallback handles 404, 429, 5xx and non-JSON API responses', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=42'
  const variants = [
    () => jsonResponse({}, 404),
    () => jsonResponse({ message: 'Please wait a few minutes' }, 429),
    () => jsonResponse({}, 500),
    () => jsonResponse({}, 503),
    () => htmlResponse('<html>not json</html>', 200),
  ]
  for (const apiResponse of variants) {
    const fetchImpl = async (url) => {
      if (String(url) === IG_API_URL) return apiResponse()
      return htmlResponse('<html><script>{"user":{"username":"ig_user","id":"42"}}</script></html>')
    }
    const result = await fetchInstagramAccount(cookie, { fetchImpl })
    assert.deepEqual(result, { ok: true, account: { uid: '42', name: 'ig_user' } })
  }
})

test('fetchInstagramAccount SSR fallback follows redirects up to three hops', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=75864335752'
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url) === IG_API_URL) return jsonResponse({}, 403)
    if (String(url) === IG_EDIT_URL) {
      return new Response(null, { status: 302, headers: { location: 'https://www.instagram.com/accounts/edit/?locale=zh_CN' } })
    }
    if (String(url) === 'https://www.instagram.com/accounts/edit/?locale=zh_CN') {
      return new Response(null, { status: 302, headers: { location: '/accounts/edit/?next=1' } })
    }
    assert.equal(String(url), 'https://www.instagram.com/accounts/edit/?next=1')
    return htmlResponse('<html>"username":"yuyu00427","id":"75864335752"</html>')
  }

  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: true, account: { uid: '75864335752', name: 'yuyu00427' } })
  assert.equal(calls.length, 4)
  assert.deepEqual(calls.map((call) => call.url), [
    IG_API_URL,
    IG_EDIT_URL,
    'https://www.instagram.com/accounts/edit/?locale=zh_CN',
    'https://www.instagram.com/accounts/edit/?next=1',
  ])
  for (const call of calls.slice(1)) assert.equal(call.init.redirect, 'manual')
})

test('fetchInstagramAccount SSR fallback accepts exactly three instagram.com redirects', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=75864335752'
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url) === IG_API_URL) return jsonResponse({ message: 'blocked' }, 403)
    if (String(url) === IG_EDIT_URL) {
      return new Response(null, { status: 302, headers: { location: 'https://www.instagram.com/accounts/edit/?hop=1' } })
    }
    if (String(url) === 'https://www.instagram.com/accounts/edit/?hop=1') {
      return new Response(null, { status: 302, headers: { location: 'https://www.instagram.com/accounts/edit/?hop=2' } })
    }
    if (String(url) === 'https://www.instagram.com/accounts/edit/?hop=2') {
      return new Response(null, { status: 302, headers: { location: '/accounts/edit/?hop=3' } })
    }
    assert.equal(String(url), 'https://www.instagram.com/accounts/edit/?hop=3')
    return htmlResponse('<html>"username":"yuyu00427","id":"75864335752"</html>')
  }
  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: true, account: { uid: '75864335752', name: 'yuyu00427' } })
  assert.equal(calls.length, 5)
  for (const call of calls.slice(1)) assert.equal(call.init.redirect, 'manual')
})

test('fetchInstagramAccount SSR fallback rejects more than three redirects', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=secret-session; csrftoken=secret-csrf; ds_user_id=75864335752'
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url) === IG_API_URL) return jsonResponse({ message: 'blocked' }, 403)
    if (String(url) === IG_EDIT_URL) {
      return new Response(null, { status: 302, headers: { location: 'https://www.instagram.com/accounts/edit/?hop=1' } })
    }
    if (String(url) === 'https://www.instagram.com/accounts/edit/?hop=1') {
      return new Response(null, { status: 302, headers: { location: 'https://www.instagram.com/accounts/edit/?hop=2' } })
    }
    if (String(url) === 'https://www.instagram.com/accounts/edit/?hop=2') {
      return new Response(null, { status: 302, headers: { location: '/accounts/edit/?hop=3' } })
    }
    if (String(url) === 'https://www.instagram.com/accounts/edit/?hop=3') {
      return new Response(null, { status: 302, headers: { location: '/accounts/edit/?hop=4' } })
    }
    throw new Error(`unexpected fourth redirect target ${String(url)}`)
  }
  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: false, message: 'Instagram 登录已失效，请重新登录' })
  assert.equal(calls.length, 5)
  assert.equal(calls.some((call) => call.url.includes('hop=4')), false)
  for (const call of calls.slice(1)) assert.equal(call.init.redirect, 'manual')
  assert.equal(JSON.stringify(result).includes('secret-session'), false)
})

test('fetchInstagramAccount SSR fallback never forwards cookies to a foreign redirect host', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=secret-session; csrftoken=secret-csrf; ds_user_id=42'
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (String(url) === IG_API_URL) return jsonResponse({}, 403)
    return new Response(null, { status: 302, headers: { location: 'https://evil.example.com/steal' } })
  }
  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: false, message: 'Instagram 登录已失效，请重新登录' })
  assert.deepEqual(calls, [IG_API_URL, IG_EDIT_URL])
})

test('fetchInstagramAccount SSR fallback rejects http and lookalike-host redirects', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=75864335752'
  const locations = [
    'https://instagram.com.evil.com/accounts/edit/',
    'https://evilinstagram.com/accounts/edit/',
    'http://www.instagram.com/accounts/edit/',
    'https://evil.com/accounts/edit/',
  ]
  for (const location of locations) {
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push(String(url))
      if (String(url) === IG_API_URL) return jsonResponse({}, 403)
      assert.equal(init.redirect, 'manual')
      if (String(url) === IG_EDIT_URL) {
        return new Response(null, { status: 302, headers: { location } })
      }
      throw new Error(`unexpected request to ${String(url)}`)
    }
    const result = await fetchInstagramAccount(cookie, { fetchImpl })
    assert.deepEqual(result, { ok: false, message: 'Instagram 登录已失效，请重新登录' })
    assert.deepEqual(calls, [IG_API_URL, IG_EDIT_URL])
  }
})

test('fetchInstagramAccount SSR fallback rejects a final 200 response whose URL is outside instagram.com', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=75864335752'
  const body = '<html>"username":"yuyu00427","id":"75864335752"</html>'
  const fetchImplWithUrl = (finalUrl) => async (url, init) => {
    if (String(url) === IG_API_URL) return jsonResponse({}, 403)
    assert.equal(init.redirect, 'manual')
    const response = htmlResponse(body)
    Object.defineProperty(response, 'url', { value: finalUrl })
    return response
  }

  const rejected = await fetchInstagramAccount(cookie, {
    fetchImpl: fetchImplWithUrl('https://evil.example/accounts/edit/'),
  })
  assert.deepEqual(rejected, { ok: false, message: 'Instagram 登录已失效，请重新登录' })
  assert.equal(JSON.stringify(rejected).includes('yuyu00427'), false)

  const accepted = await fetchInstagramAccount(cookie, { fetchImpl: fetchImplWithUrl(IG_EDIT_URL) })
  assert.deepEqual(accepted, { ok: true, account: { uid: '75864335752', name: 'yuyu00427' } })
})

test('fetchInstagramAccount reports expired login when API 403 and the SSR fallback is a login page', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=secret-session; csrftoken=secret-csrf; ds_user_id=42'
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (String(url) === IG_API_URL) return jsonResponse({ message: 'login_required', status: 'fail' }, 403)
    return htmlResponse(
      '<html><body><form><input name="username" autocomplete="username"></form><script>{"username":""}</script></body></html>',
    )
  }
  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: false, message: 'Instagram 登录已失效，请重新登录' })
  assert.equal(calls.length, 2)
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('secret-session'), false)
  assert.equal(serialized.includes('secret-csrf'), false)
})

test('fetchInstagramAccount treats a redirect to the login page as an expired login', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=secret-session; csrftoken=secret-csrf; ds_user_id=42'
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (String(url) === IG_API_URL) return jsonResponse({}, 403)
    if (String(url) === IG_EDIT_URL) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://www.instagram.com/accounts/login/?next=%2Faccounts%2Fedit%2F' },
      })
    }
    // Even a decoy username on the login page must not be trusted.
    return htmlResponse('<html>"username":"decoy_login","id":"42"</html>')
  }
  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: false, message: 'Instagram 登录已失效，请重新登录' })
  assert.equal(calls.length, 3)
})

test('fetchInstagramAccount reports network unreachable when the SSR fallback cannot reach the network', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=secret-session; csrftoken=secret-csrf; ds_user_id=42'
  let apiCalls = 0
  const fetchImpl = async (url) => {
    if (String(url) === IG_API_URL) {
      apiCalls += 1
      return jsonResponse({}, 403)
    }
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  }
  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: false, message: ACCOUNT_NETWORK_UNREACHABLE_MESSAGE })
  assert.equal(apiCalls, 1)
  assert.doesNotMatch(result.message, /失效|登录/u)
  assert.equal(JSON.stringify(result).includes('secret-session'), false)
})

test('fetchInstagramAccount SSR fallback does not pick another user when ds_user_id matches none of several candidates', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'sessionid=fake-session; csrftoken=fake-csrf; ds_user_id=555'
  const fetchImpl = async (url) => {
    if (String(url) === IG_API_URL) return jsonResponse({}, 403)
    return htmlResponse(
      '<html><script>{"users":[{"username":"suggested_a","id":"111"},{"username":"suggested_b","id":"222"}]}</script></html>',
    )
  }
  const result = await fetchInstagramAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: false, message: 'Instagram 登录已失效，请重新登录' })

  const mismatchFetch = async (url) => {
    if (String(url) === IG_API_URL) return jsonResponse({}, 403)
    return htmlResponse('<html>"username":"someone_else","id":"999"</html>')
  }
  const mismatch = await fetchInstagramAccount(cookie, { fetchImpl: mismatchFetch })
  assert.deepEqual(mismatch, { ok: false, message: 'Instagram 登录已失效，请重新登录' })
})

/* ------------------------------------------------- X SSR fallback (x.com/home) */

const X_API_URL =
  'https://api.x.com/1.1/account/verify_credentials.json?include_entities=false&skip_status=true&include_email=false'
const X_HOME = 'https://x.com/home'
const X_VERIFY_404 = () =>
  jsonResponse({ errors: [{ message: 'Sorry, that page does not exist', code: 34 }] }, 404)

function utf8HtmlResponse(body, status = 200) {
  // Build the body from explicit UTF-8 bytes so Chinese display names are
  // decoded exactly like a real network response.
  return new Response(Buffer.from(body, 'utf8'), {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
}

const X_HOME_VIEWER_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="react-root"></div><script type="application/json" id="__NEXT_DATA__">${JSON.stringify(
  {
    props: {
      pageProps: {
        initialState: {
          entities: {
            viewer: {
              user_results: {
                id: 'VXNlclJlc3VsdHM6MTk0MjAxOTE3NzIzOTQ5NDY1Nw==',
                result: {
                  __typename: 'User',
                  core: { created_at_ms: 1234567890, name: '小杰', screen_name: 'TTKX_xiaojie' },
                  id: 'VXNlcjoxOTQyMDE5MTc3MjM5NDk0NjU3',
                  rest_id: '1942019177239494657',
                },
              },
            },
            suggested: {
              user_results: {
                result: {
                  __typename: 'User',
                  core: { name: '推荐账号', screen_name: 'suggested_user' },
                  rest_id: '999',
                },
              },
            },
          },
        },
      },
    },
  },
)}</script></body></html>`

const X_HOME_ANONYMOUS_HTML =
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>X</title></head><body><div id="react-root"></div><script>window.__INITIAL_STATE__={}</script></body></html>'

test('fetchXAccount falls back to x.com/home SSR viewer when the verify API returns 404', async (t) => {
  isolateProxyEnv(t)
  const calls = []
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url) === X_API_URL) return X_VERIFY_404()
    assert.equal(String(url), X_HOME)
    return utf8HtmlResponse(X_HOME_VIEWER_HTML)
  }

  const result = await fetchXAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: true, account: { uid: '1942019177239494657', name: '小杰' } })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, X_API_URL)
  assert.equal(calls[0].init.redirect, undefined)
  assert.equal(calls[1].url, X_HOME)
  assert.equal(calls[1].init.redirect, 'manual')
  assert.equal(calls[1].init.headers.cookie, cookie)
  assert.match(calls[1].init.headers['user-agent'], /Mozilla/u)
  assert.match(calls[1].init.headers.accept, /text\/html/u)
  assert.equal(calls[1].init.headers.authorization, undefined)
  assert.equal(calls[1].init.headers['x-csrf-token'], undefined)
  assert.ok(calls[1].init.signal instanceof AbortSignal)
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('secret-x-token'), false)
  assert.equal(serialized.includes('secret-ct0'), false)
})

test('fetchXAccount SSR fallback uses the same proxy transport as the API call', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const proxy = proxyRecorder()
  const proxyCalls = proxy.respond((url) => {
    if (url === X_API_URL) return X_VERIFY_404()
    assert.equal(url, X_HOME)
    return utf8HtmlResponse(X_HOME_VIEWER_HTML)
  })

  const result = await fetchXAccountRaw(cookie, {
    proxy: 'http://127.0.0.1:7890',
    proxyRequest: proxy.request,
  })
  assert.deepEqual(result, { ok: true, account: { uid: '1942019177239494657', name: '小杰' } })
  assert.equal(proxyCalls.length, 2)
  assert.equal(proxyCalls[0].url, X_API_URL)
  assert.equal(proxyCalls[1].url, X_HOME)
  assert.equal(proxyCalls[1].proxyUrl, 'http://127.0.0.1:7890')
  assert.equal(proxyCalls[1].init.redirect, 'manual')
  assert.equal(proxyCalls[1].init.headers.cookie, cookie)
})

test('fetchXAccount SSR fallback understands escaped viewer JSON and decodes a base64 uid', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const escapedHtml =
    '<!DOCTYPE html><html><body><script>self.__next_f.push([1,"{\\"viewer\\":{\\"user_results\\":{\\"result\\":{\\"__typename\\":\\"User\\",\\"core\\":{\\"name\\":\\"小杰\\",\\"screen_name\\":\\"TTKX_xiaojie\\"},\\"id\\":\\"VXNlcjoxOTQyMDE5MTc3MjM5NDk0NjU3\\"}}}}}"])</script></body></html>'
  const fetchImpl = async (url) => {
    if (String(url) === X_API_URL) return X_VERIFY_404()
    return utf8HtmlResponse(escapedHtml)
  }
  const result = await fetchXAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: true, account: { uid: '1942019177239494657', name: '小杰' } })
})

test('fetchXAccount SSR fallback ignores suggested users and falls back to screen_name when display name is empty', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const html = `<!DOCTYPE html><html><body><script type="application/json">${JSON.stringify({
    entities: {
      suggested: {
        user_results: {
          result: { __typename: 'User', core: { name: '推荐账号', screen_name: 'suggested_user' }, rest_id: '999' },
        },
      },
      other: {
        viewer: {
          user_results: {
            result: {
              __typename: 'User',
              core: { name: '', screen_name: 'TTKX_xiaojie' },
              rest_id: '1942019177239494657',
            },
          },
        },
      },
    },
  })}</script></body></html>`
  const fetchImpl = async (url) => {
    if (String(url) === X_API_URL) return X_VERIFY_404()
    return utf8HtmlResponse(html)
  }
  const result = await fetchXAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: true, account: { uid: '1942019177239494657', name: 'TTKX_xiaojie' } })
})

test('fetchXAccount SSR fallback handles 401/403/404/429/5xx, non-JSON and missing-account API responses', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const variants = [
    () => jsonResponse({ errors: [{ code: 32, message: 'Could not authenticate you.' }] }, 401),
    () => jsonResponse({}, 403),
    () => jsonResponse({ errors: [{ code: 34, message: 'Sorry, that page does not exist' }] }, 404),
    () => jsonResponse({ message: 'Please wait a few minutes' }, 429),
    () => jsonResponse({}, 500),
    () => jsonResponse({}, 503),
    () => htmlResponse('<html>not json</html>', 200),
    () => jsonResponse({ errors: [{ code: 32, message: 'Could not authenticate you.' }] }, 200),
  ]
  for (const apiResponse of variants) {
    const fetchImpl = async (url) => {
      if (String(url) === X_API_URL) return apiResponse()
      assert.equal(String(url), X_HOME)
      return utf8HtmlResponse(X_HOME_VIEWER_HTML)
    }
    const result = await fetchXAccount(cookie, { fetchImpl })
    assert.deepEqual(result, { ok: true, account: { uid: '1942019177239494657', name: '小杰' } })
  }
})

test('fetchXAccount reports expired login when API 404 and the x.com/home fallback is an anonymous page', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url) === X_API_URL) return X_VERIFY_404()
    assert.equal(String(url), X_HOME)
    return utf8HtmlResponse(X_HOME_ANONYMOUS_HTML)
  }
  const result = await fetchXAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: false, message: 'X 登录已失效，请重新登录' })
  assert.equal(calls.length, 2)
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('secret-x-token'), false)
  assert.equal(serialized.includes('secret-ct0'), false)
})

test('fetchXAccount reports network unreachable when the x.com/home fallback cannot reach the network', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  let apiCalls = 0
  const fetchImpl = async (url) => {
    if (String(url) === X_API_URL) {
      apiCalls += 1
      return X_VERIFY_404()
    }
    throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  }
  const result = await fetchXAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: false, message: ACCOUNT_NETWORK_UNREACHABLE_MESSAGE })
  assert.equal(apiCalls, 1)
  assert.doesNotMatch(result.message, /失效|登录/u)
  assert.equal(JSON.stringify(result).includes('secret-x-token'), false)
})

test('fetchXAccount SSR fallback rejects redirects to foreign, lookalike and http hosts', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const locations = [
    'https://evil.com/home',
    'https://x.com.evil.com/home',
    'https://evilx.com/home',
    'http://x.com/home',
    'https://evil.com/x.com/home',
  ]
  for (const location of locations) {
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push(String(url))
      if (String(url) === X_API_URL) return X_VERIFY_404()
      assert.equal(String(url), X_HOME)
      assert.equal(init.redirect, 'manual')
      return new Response(null, { status: 302, headers: { location } })
    }
    const result = await fetchXAccount(cookie, { fetchImpl })
    assert.equal(result.ok, false)
    assert.deepEqual(calls, [X_API_URL, X_HOME])
    assert.equal(JSON.stringify(result).includes('secret-x-token'), false)
    assert.equal(JSON.stringify(result).includes('secret-ct0'), false)
  }
})

test('fetchXAccount SSR fallback rejects a final 200 response whose URL is outside x.com/twitter.com', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const fetchImplWithUrl = (finalUrl) => async (url) => {
    if (String(url) === X_API_URL) return X_VERIFY_404()
    const response = utf8HtmlResponse(X_HOME_VIEWER_HTML)
    Object.defineProperty(response, 'url', { value: finalUrl })
    return response
  }

  const rejected = await fetchXAccount(cookie, { fetchImpl: fetchImplWithUrl('https://evil.example/home') })
  assert.equal(rejected.ok, false)
  assert.equal(JSON.stringify(rejected).includes('TTKX_xiaojie'), false)
  assert.equal(JSON.stringify(rejected).includes('secret-x-token'), false)

  const accepted = await fetchXAccount(cookie, { fetchImpl: fetchImplWithUrl(X_HOME) })
  assert.deepEqual(accepted, { ok: true, account: { uid: '1942019177239494657', name: '小杰' } })

  const twitterAccepted = await fetchXAccount(cookie, {
    fetchImpl: fetchImplWithUrl('https://mobile.twitter.com/home'),
  })
  assert.deepEqual(twitterAccepted, { ok: true, account: { uid: '1942019177239494657', name: '小杰' } })
})

test('fetchXAccount SSR fallback follows up to three x.com/twitter.com redirects', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url) === X_API_URL) return X_VERIFY_404()
    assert.equal(init.redirect, 'manual')
    if (String(url) === X_HOME) {
      return new Response(null, { status: 302, headers: { location: 'https://twitter.com/home?hop=1' } })
    }
    if (String(url) === 'https://twitter.com/home?hop=1') {
      return new Response(null, { status: 302, headers: { location: 'https://x.com/home?hop=2' } })
    }
    if (String(url) === 'https://x.com/home?hop=2') {
      return new Response(null, { status: 302, headers: { location: '/home?hop=3' } })
    }
    assert.equal(String(url), 'https://x.com/home?hop=3')
    return utf8HtmlResponse(X_HOME_VIEWER_HTML)
  }
  const result = await fetchXAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: true, account: { uid: '1942019177239494657', name: '小杰' } })
  assert.equal(calls.length, 5)
  assert.deepEqual(calls.map((call) => call.url), [
    X_API_URL,
    X_HOME,
    'https://twitter.com/home?hop=1',
    'https://x.com/home?hop=2',
    'https://x.com/home?hop=3',
  ])
  for (const call of calls.slice(1)) assert.equal(call.init.redirect, 'manual')
})

test('fetchXAccount SSR fallback rejects more than three redirects', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push(String(url))
    if (String(url) === X_API_URL) return X_VERIFY_404()
    assert.equal(init.redirect, 'manual')
    if (String(url) === X_HOME) {
      return new Response(null, { status: 302, headers: { location: 'https://x.com/home?hop=1' } })
    }
    if (String(url) === 'https://x.com/home?hop=1') {
      return new Response(null, { status: 302, headers: { location: 'https://x.com/home?hop=2' } })
    }
    if (String(url) === 'https://x.com/home?hop=2') {
      return new Response(null, { status: 302, headers: { location: 'https://x.com/home?hop=3' } })
    }
    if (String(url) === 'https://x.com/home?hop=3') {
      return new Response(null, { status: 302, headers: { location: 'https://x.com/home?hop=4' } })
    }
    throw new Error(`unexpected fourth redirect target ${String(url)}`)
  }
  const result = await fetchXAccount(cookie, { fetchImpl })
  assert.equal(result.ok, false)
  assert.equal(calls.length, 5)
  assert.equal(calls.some((url) => url.includes('hop=4')), false)
  for (const url of calls.slice(1)) assert.equal(url.startsWith('https://x.com/'), true)
  assert.equal(JSON.stringify(result).includes('secret-x-token'), false)
})

test('fetchXAccount treats a redirect to the X login page as an expired login', async (t) => {
  isolateProxyEnv(t)
  const cookie = 'auth_token=secret-x-token; ct0=secret-ct0'
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    if (String(url) === X_API_URL) return X_VERIFY_404()
    return new Response(null, {
      status: 302,
      headers: { location: 'https://x.com/i/flow/login?redirect_after_login=%2Fhome' },
    })
  }
  const result = await fetchXAccount(cookie, { fetchImpl })
  assert.deepEqual(result, { ok: false, message: 'X 登录已失效，请重新登录' })
  assert.deepEqual(calls, [X_API_URL, X_HOME])
})

/* ---------------------------------------------- real tunnel (local sockets) */

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

test('proxyTunnelRequest establishes a real CONNECT tunnel (with proxy auth) to a local HTTP target', async (t) => {
  const target = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true, path: request.url, cookie: request.headers.cookie }))
  })
  const targetPort = await listen(target)
  t.after(() => target.close())

  const seenAuth = []
  const proxy = http.createServer()
  proxy.on('connect', (request, clientSocket, head) => {
    seenAuth.push(request.headers['proxy-authorization'])
    const [host, port] = String(request.url).split(':')
    const upstream = net.connect(Number(port), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head !== undefined && head.length > 0) upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
  })
  const proxyPort = await listen(proxy)
  t.after(() => proxy.close())

  const response = await proxyTunnelRequest(
    `http://127.0.0.1:${targetPort}/verify?x=1`,
    `http://alice:s3cret@127.0.0.1:${proxyPort}`,
    { headers: { cookie: 'auth_token=abc' }, timeoutMs: 3000 },
  )
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true, path: '/verify?x=1', cookie: 'auth_token=abc' })
  assert.equal(seenAuth.length, 1)
  assert.equal(seenAuth[0], `Basic ${Buffer.from('alice:s3cret').toString('base64')}`)
})

test('proxyTunnelRequest rejects honestly when the proxy denies CONNECT', async (t) => {
  const denyingProxy = http.createServer()
  denyingProxy.on('connect', (_request, socket) => {
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
  })
  const proxyPort = await listen(denyingProxy)
  t.after(() => denyingProxy.close())

  await assert.rejects(
    () => proxyTunnelRequest(`http://127.0.0.1:1/verify`, `http://127.0.0.1:${proxyPort}`, { timeoutMs: 3000 }),
    /代理 CONNECT 返回 HTTP 407/u,
  )
})
