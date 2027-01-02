import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchInstagramAccount, fetchXAccount, validateInstagramCookie, validateXCookie } from '../accounts.js'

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
  assert.match(result.message, /JSON/u)
  messages.push(result.message)

  const calls = net.respond(() => {
    throw new Error('network down')
  })
  result = await fetchXAccount(cookie)
  assert.deepEqual(result, { ok: false, message: 'network down' })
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
  assert.deepEqual(result, { ok: false, message: 'network down' })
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
