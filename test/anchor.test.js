import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../anchor.js'

const X_KEY = 'dsh-video-mode/x'
const IG_KEY = 'dsh-video-mode/instagram'

const X_SECRET = 'SECRET_X_TOKEN'
const IG_SECRET = 'SECRET_IG_SESSION'

function xRecord() {
  return {
    kind: 'grant',
    payload: {
      cookie: `auth_token=${X_SECRET}; ct0=SECRET_X_CSRF`,
      cookieNames: ['auth_token', 'ct0'],
      account: { uid: '111', name: 'Alice' },
      updatedAt: '2027-01-02T00:00:00.000Z',
    },
  }
}

function igRecord() {
  return {
    kind: 'grant',
    payload: {
      cookie: `sessionid=${IG_SECRET}; csrftoken=SECRET_IG_CSRF; ds_user_id=222`,
      cookieNames: ['sessionid', 'csrftoken', 'ds_user_id'],
      account: { uid: '222', name: 'Bob' },
      updatedAt: '2027-01-02T01:00:00.000Z',
    },
  }
}

function makeCredentials(seed = {}) {
  const records = new Map(Object.entries(seed))
  return {
    records,
    async readRecord(key) {
      return records.get(key)
    },
    async modifyRecord(key, updater) {
      const current = records.get(key)
      const next = await updater(current)
      if (next === undefined) records.delete(key)
      else records.set(key, next)
      return next
    },
    async deleteRecord(key) {
      return records.delete(key)
    },
  }
}

function makeContext(credentials, options = {}) {
  let service
  const ctx = {
    credentials,
    effect() {},
    get() {
      return undefined
    },
    provide(_name, svc) {
      service = svc
    },
  }
  apply(ctx, options)
  return { service }
}

test('snapshot exposes X and Instagram account state', async () => {
  const { service } = makeContext(makeCredentials({ [X_KEY]: xRecord(), [IG_KEY]: igRecord() }))
  const snapshot = await service.snapshot()
  assert.deepEqual(snapshot.accounts.x, {
    configured: true,
    account: { name: 'Alice', uid: '111' },
    cookieFields: 2,
    updatedAt: '2027-01-02T00:00:00.000Z',
  })
  assert.deepEqual(snapshot.accounts.instagram, {
    configured: true,
    account: { name: 'Bob', uid: '222' },
    cookieFields: 3,
    updatedAt: '2027-01-02T01:00:00.000Z',
  })
})

test('snapshot reports unconfigured X/Instagram when credentials are missing', async () => {
  const { service } = makeContext(makeCredentials({}))
  const snapshot = await service.snapshot()
  assert.deepEqual(snapshot.accounts.x, {
    configured: false,
    account: { name: '', uid: '' },
    cookieFields: 0,
    updatedAt: '',
  })
  assert.deepEqual(snapshot.accounts.instagram, {
    configured: false,
    account: { name: '', uid: '' },
    cookieFields: 0,
    updatedAt: '',
  })
})

test('snapshot never echoes cookie plaintext', async () => {
  const { service } = makeContext(makeCredentials({ [X_KEY]: xRecord(), [IG_KEY]: igRecord() }))
  const snapshot = await service.snapshot()
  const text = JSON.stringify(snapshot.accounts)
  assert.ok(!text.includes(X_SECRET))
  assert.ok(!text.includes(IG_SECRET))
  assert.ok(!text.includes('SECRET_X_CSRF'))
  assert.ok(!text.includes('SECRET_IG_CSRF'))
  assert.equal('cookie' in snapshot.accounts.x, false)
  assert.equal('cookie' in snapshot.accounts.instagram, false)
})

test('the service mounts all ten X/Instagram login RPC methods', () => {
  const { service } = makeContext(makeCredentials({}))
  const methods = [
    'xLoginStart', 'xLoginPoll', 'xLoginCancel', 'xTest', 'xLogout',
    'igLoginStart', 'igLoginPoll', 'igLoginCancel', 'igTest', 'igLogout',
  ]
  for (const name of methods) {
    assert.equal(typeof service[name], 'function', `${name} should be a function`)
  }
})

test('xTest and igTest explain when no credential is stored', async () => {
  const { service } = makeContext(makeCredentials({}))
  assert.deepEqual(await service.xTest(), { ok: false, message: '还没有配置 X Cookie' })
  assert.deepEqual(await service.igTest(), { ok: false, message: '还没有配置 Instagram Cookie' })
})

test('xLoginPoll and igLoginPoll report idle before any login starts', async () => {
  const { service } = makeContext(makeCredentials({}))
  assert.deepEqual(await service.xLoginPoll(), { ok: false, status: 'idle', message: '当前没有正在进行的 X 登录' })
  assert.deepEqual(await service.igLoginPoll(), { ok: false, status: 'idle', message: '当前没有正在进行的 Instagram 登录' })
})

test('xLoginCancel and igLoginCancel report nothing in progress when idle', async () => {
  const { service } = makeContext(makeCredentials({}))
  assert.deepEqual(await service.xLoginCancel(), { ok: true, status: 'cancelled', message: '没有正在进行的 X 登录' })
  assert.deepEqual(await service.igLoginCancel(), { ok: true, status: 'cancelled', message: '没有正在进行的 Instagram 登录' })
})

test('xLogout and igLogout delete the stored credential', async () => {
  const credentials = makeCredentials({ [X_KEY]: xRecord(), [IG_KEY]: igRecord() })
  const { service } = makeContext(credentials)
  assert.equal((await service.xLogout()).ok, true)
  assert.equal(credentials.records.has(X_KEY), false)
  assert.equal((await service.igLogout()).ok, true)
  assert.equal(credentials.records.has(IG_KEY), false)
})

test('xLoginStart and igLoginStart surface a browser-unavailable error from the engine', async () => {
  const calls = []
  const engine = {
    async start() {
      return { ok: false, message: '没有找到 Microsoft Edge 或 Google Chrome，请安装后再试' }
    },
  }
  const factory = (platform, options) => {
    calls.push({ platform, options })
    return engine
  }
  const { service } = makeContext(makeCredentials({}), { createSocialBrowserLogin: factory })

  assert.deepEqual(await service.xLoginStart(), { ok: false, message: '没有找到 Microsoft Edge 或 Google Chrome，请安装后再试' })
  assert.deepEqual(await service.igLoginStart(), { ok: false, message: '没有找到 Microsoft Edge 或 Google Chrome，请安装后再试' })

  assert.equal(calls.length, 2)
  assert.deepEqual(calls.map((call) => call.platform), ['x', 'instagram'])
  for (const call of calls) {
    assert.ok(call.options !== null && typeof call.options === 'object')
    assert.ok('browser' in call.options)
    assert.ok('profileDir' in call.options)
  }
})

test('xLoginPoll forwards a waiting state from the login engine', async () => {
  const engine = {
    async start() {
      return { ok: true, status: 'waiting', browser: 'Edge' }
    },
    async poll() {
      return { ok: true, status: 'waiting', browser: 'Edge' }
    },
  }
  const { service } = makeContext(makeCredentials({}), { createSocialBrowserLogin: () => engine })
  assert.deepEqual(await service.xLoginStart(), { ok: true, status: 'waiting', browser: 'Edge' })
  assert.deepEqual(await service.xLoginPoll(), { ok: true, status: 'waiting', browser: 'Edge' })
})
