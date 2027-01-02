/**
 * Offline tests for the generalized dedicated-window login (douyin-login.js).
 * Covers the pure cookie collectors, the settings-key reader, the login
 * classes' construction / idle-state contract, and — with an injectable fake
 * spawn — the X/IG quiet-login flow (no CDP debugging flags; cookies are read
 * from the persistent profile after the user closes the window) plus the
 * unchanged Douyin CDP flow. The live browser login itself needs a real
 * browser + the user's own account and is verified manually, not here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import {
  DOUYIN_LOGIN_URL,
  X_LOGIN_URL,
  INSTAGRAM_LOGIN_URL,
  LOGIN_PROFILE_DIR_SETTING,
  LOGIN_BROWSER_SETTING,
  collectDouyinCookies,
  collectSocialCookies,
  collectXCookies,
  collectInstagramCookies,
  readLoginWindowSettings,
  defaultLoginProfileDir,
  findBrowserExecutable,
  DedicatedWindowLogin,
  DouyinBrowserLogin,
  SocialBrowserLogin,
  createSocialBrowserLogin,
} from '../douyin-login.js'
import { readChromiumCookies } from '../browser-cookie-read.js'

const NOW = 1_700_000_000_000
const cookie = (overrides) => ({ name: 'x', value: 'v', domain: '.x.com', path: '/', expires: -1, ...overrides })

/* --------------------------------------------------------------- login URLs */

test('login target URLs are the platforms\' own sign-in pages', () => {
  assert.equal(X_LOGIN_URL, 'https://x.com/login')
  assert.equal(INSTAGRAM_LOGIN_URL, 'https://www.instagram.com/accounts/login/')
  assert.equal(DOUYIN_LOGIN_URL, 'https://www.douyin.com/jingxuan')
})

/* ------------------------------------------------------------- X collector */

test('collectXCookies keeps x.com/twitter.com cookies and flags auth_token as the session', () => {
  const collected = collectXCookies(
    [
      cookie({ name: 'auth_token', value: 'tok', domain: '.x.com' }),
      cookie({ name: 'ct0', value: 'csrf', domain: '.x.com' }),
      cookie({ name: 'guest_id', value: 'v1%3A1', domain: '.twitter.com' }),
      cookie({ name: 'sessionid', value: 'ig', domain: '.instagram.com' }),
      cookie({ name: 'NID', value: 'google', domain: '.google.com' }),
    ],
    NOW,
  )
  assert.equal(collected.hasSession, true)
  assert.ok(collected.cookieNames.includes('auth_token'))
  assert.ok(collected.cookieNames.includes('ct0'))
  assert.ok(collected.cookieNames.includes('guest_id'))
  assert.ok(!collected.cookieNames.includes('sessionid'), 'IG cookie must not leak into X')
  assert.ok(!collected.cookieNames.includes('NID'))
  assert.match(collected.cookie, /auth_token=tok/u)
  assert.match(collected.cookie, /ct0=csrf/u)
})

test('collectXCookies requires a live auth_token; expired or missing means no session', () => {
  assert.equal(collectXCookies([cookie({ name: 'ct0', value: 'csrf' })], NOW).hasSession, false)
  const expired = collectXCookies([cookie({ name: 'auth_token', value: 'tok', expires: NOW / 1000 - 10 })], NOW)
  assert.equal(expired.hasSession, false)
  assert.equal(expired.cookie, '')
  assert.equal(collectXCookies([], NOW).hasSession, false)
  assert.equal(collectXCookies(undefined, NOW).hasSession, false)
})

/* ------------------------------------------------------ Instagram collector */

test('collectInstagramCookies keeps instagram.com cookies and flags sessionid as the session', () => {
  const collected = collectInstagramCookies(
    [
      cookie({ name: 'sessionid', value: 'sess%3A1', domain: '.instagram.com' }),
      cookie({ name: 'csrftoken', value: 'csrf', domain: '.instagram.com' }),
      cookie({ name: 'ds_user_id', value: '12345', domain: '.instagram.com' }),
      cookie({ name: 'auth_token', value: 'tok', domain: '.x.com' }),
    ],
    NOW,
  )
  assert.equal(collected.hasSession, true)
  assert.deepEqual([...collected.cookieNames].sort(), ['csrftoken', 'ds_user_id', 'sessionid'])
  assert.match(collected.cookie, /sessionid=sess%3A1/u)
  assert.match(collected.cookie, /csrftoken=csrf/u)
})

test('collectInstagramCookies without sessionid is not a login', () => {
  const collected = collectInstagramCookies([cookie({ name: 'csrftoken', value: 'csrf', domain: '.instagram.com' })], NOW)
  assert.equal(collected.hasSession, false)
  assert.ok(collected.cookieNames.includes('csrftoken'))
})

/* ------------------------------------------------------- generic collector */

test('collectSocialCookies dedupes by name (longest path wins) and drops expired cookies', () => {
  const collected = collectSocialCookies(
    [
      cookie({ name: 'auth_token', value: 'short', domain: '.x.com', path: '/' }),
      cookie({ name: 'auth_token', value: 'long', domain: '.x.com', path: '/deep' }),
      cookie({ name: 'gone', value: 'x', domain: '.x.com', expires: NOW / 1000 - 1 }),
      cookie({ name: 'bad', value: 123, domain: '.x.com' }),
    ],
    { domains: ['x.com'], sessionNames: ['auth_token'], now: NOW },
  )
  assert.equal(collected.hasSession, true)
  assert.match(collected.cookie, /auth_token=long/u)
  assert.doesNotMatch(collected.cookie, /auth_token=short/u)
  assert.doesNotMatch(collected.cookie, /gone=/u)
  assert.doesNotMatch(collected.cookie, /bad=/u)
})

test('Douyin collector behavior is unchanged (sessionid / sessionid_ss marker)', () => {
  const collected = collectDouyinCookies(
    [
      cookie({ name: 'sessionid', value: 's', domain: '.douyin.com' }),
      cookie({ name: 'ttwid', value: 't', domain: '.douyin.com' }),
      cookie({ name: 'other', value: 'o', domain: '.example.com' }),
    ],
    NOW,
  )
  assert.equal(collected.hasSession, true)
  assert.ok(collected.cookieNames.includes('sessionid'))
  assert.ok(!collected.cookieNames.includes('other'))
})

/* ---------------------------------------------------------- settings reader */

test('readLoginWindowSettings reads the convention keys and defaults safely', () => {
  assert.deepEqual(readLoginWindowSettings({}), { profileDir: undefined, browser: 'auto' })
  assert.deepEqual(readLoginWindowSettings(undefined), { profileDir: undefined, browser: 'auto' })
  assert.deepEqual(readLoginWindowSettings(null), { profileDir: undefined, browser: 'auto' })
  const custom = readLoginWindowSettings({
    [LOGIN_PROFILE_DIR_SETTING]: '  C:\\profiles\\x-login  ',
    [LOGIN_BROWSER_SETTING]: 'chrome',
  })
  assert.equal(custom.profileDir, 'C:\\profiles\\x-login')
  assert.equal(custom.browser, 'chrome')
  assert.equal(readLoginWindowSettings({ [LOGIN_BROWSER_SETTING]: 'edge' }).browser, 'edge')
  assert.equal(readLoginWindowSettings({ [LOGIN_BROWSER_SETTING]: 'safari' }).browser, 'auto')
  assert.equal(readLoginWindowSettings({ [LOGIN_PROFILE_DIR_SETTING]: '   ' }).profileDir, undefined)
  assert.equal(readLoginWindowSettings({ [LOGIN_PROFILE_DIR_SETTING]: 42 }).profileDir, undefined)
})

/* ----------------------------------------------------------- class contract */

test('SocialBrowserLogin accepts x/instagram and rejects other platforms', () => {
  for (const platform of ['x', 'instagram']) {
    const login = new SocialBrowserLogin(platform)
    assert.equal(login.target.platform, platform)
    assert.equal(login.isActive(), false)
  }
  assert.throws(() => new SocialBrowserLogin('douyin'), /x 或 instagram/u)
  assert.throws(() => new SocialBrowserLogin('bilibili'), /x 或 instagram/u)
  assert.throws(() => new DedicatedWindowLogin('nope'), /不支持的登录平台/u)
  const factory = createSocialBrowserLogin('x', { profileDir: 'C:\\p', browser: 'edge' })
  assert.ok(factory instanceof SocialBrowserLogin)
  assert.equal(factory.profileDir, 'C:\\p')
  assert.equal(factory.browserPrefer, 'edge')
})

test('login classes expose the start/poll/cancel/complete contract and idle safely', async () => {
  const login = new SocialBrowserLogin('x')
  assert.equal(typeof login.start, 'function')
  assert.equal(typeof login.poll, 'function')
  assert.equal(typeof login.cancel, 'function')
  assert.equal(typeof login.complete, 'function')
  const idle = await login.poll()
  assert.equal(idle.ok, false)
  assert.equal(idle.status, 'idle')
  const cancel = await login.cancel()
  assert.equal(cancel.ok, true)
  assert.equal(cancel.status, 'cancelled')
  await login.complete() // no session → no-op, must not throw
  // Douyin keeps its original public surface.
  const douyin = new DouyinBrowserLogin()
  assert.equal(douyin.target.platform, 'douyin')
  assert.equal(typeof douyin.start, 'function')
  assert.equal((await douyin.poll()).status, 'idle')
})

test('profileDir normalization: X/IG fall back to a persistent default, Douyin stays temporary', () => {
  const fallback = defaultLoginProfileDir()
  assert.match(fallback, /dsh-video-mode[\\/]login-profile$/u)
  assert.equal(new SocialBrowserLogin('x', { profileDir: '  ' }).profileDir, fallback)
  assert.equal(new SocialBrowserLogin('x', {}).profileDir, fallback)
  assert.equal(new SocialBrowserLogin('instagram', { profileDir: 'C:\\login\\ig' }).profileDir, 'C:\\login\\ig')
  assert.equal(new DouyinBrowserLogin().profileDir, undefined)
  assert.equal(new DedicatedWindowLogin('douyin', {}).profileDir, undefined)
})

/* --------------------------------------------------------- browser override */

test('findBrowserExecutable honors an explicit existing browserPath override', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-browser-override-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fake = join(dir, 'fake-browser.exe')
  await writeFile(fake, 'stub')
  const found = findBrowserExecutable({ browserPath: fake })
  assert.equal(found.path, fake)
  // A non-existent override is ignored (falls through to detection / undefined).
  const missing = findBrowserExecutable({ browserPath: join(dir, 'does-not-exist.exe') })
  assert.ok(missing === undefined || typeof missing.path === 'string')
})

/* --------------------------------------------- quiet login (X/IG, no CDP) */

/** Injectable fake spawn: records calls, returns EventEmitter "processes". */
function makeFakeSpawn() {
  const calls = []
  const browsers = []
  const impl = (command, args, options) => {
    calls.push({ command, args, options })
    if (/taskkill/iu.test(command)) {
      return { unref() {}, once() {}, kill() {}, exitCode: 0, killed: true, pid: 0 }
    }
    const child = new EventEmitter()
    child.pid = 999999
    child.exitCode = null
    child.killed = false
    child.kill = () => {
      child.killed = true
      child.exitCode = 1
      child.emit('exit', 1, null)
    }
    browsers.push(child)
    return child
  }
  return { impl, calls, browsers }
}

/** A stub "browser executable" (existsSync must pass) in a scratch directory. */
async function makeStubBrowser(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-quiet-login-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const exe = join(dir, 'stub-browser.exe')
  await writeFile(exe, 'stub')
  return { dir, exe }
}

/** Simulate the user closing the login window. */
function closeWindow(fake) {
  fake.browsers[0].exitCode = 0
  fake.browsers[0].emit('exit', 0, null)
}

test('X/IG quiet start() launches without any CDP debugging flags and returns waiting immediately', async (t) => {
  for (const platform of ['x', 'instagram']) {
    const { dir, exe } = await makeStubBrowser(t)
    const fake = makeFakeSpawn()
    const profileDir = join(dir, 'profile')
    const login = new SocialBrowserLogin(platform, { profileDir, browserPath: exe, spawn: fake.impl })
    const started = await login.start()
    assert.equal(started.ok, true)
    assert.equal(started.status, 'waiting')
    assert.equal(started.dialogOpened, true)
    assert.equal(fake.browsers.length, 1)
    const args = fake.calls[0].args
    assert.ok(
      args.every(
        (arg) =>
          !arg.startsWith('--remote-debugging-port') &&
          !arg.startsWith('--remote-debugging-address') &&
          !arg.startsWith('--remote-allow-origins'),
      ),
      'quiet login must not expose a CDP debugging endpoint',
    )
    assert.ok(args.every((arg) => !arg.startsWith('--app=')), 'a normal window is used instead of --app')
    assert.ok(args.includes(`--user-data-dir=${resolve(profileDir)}`))
    assert.ok(args.includes(platform === 'x' ? X_LOGIN_URL : INSTAGRAM_LOGIN_URL))
    assert.match(started.message, /关闭窗口/u)
    // No DevToolsActivePort / CDP handshake: while the window lives, poll waits.
    const waiting = await login.poll()
    assert.equal(waiting.ok, true)
    assert.equal(waiting.status, 'waiting')
    assert.equal(login.isActive(), true)
    await login.cancel()
  }
})

test('Douyin keeps the CDP flow: debugging flags, --app window and a temporary profile', async (t) => {
  const { exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  const login = new DedicatedWindowLogin('douyin', { browserPath: exe, spawn: fake.impl })
  assert.equal(login.profileDir, undefined)
  const pending = login.start()
  const until = Date.now() + 5000
  while (fake.browsers.length === 0 && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 20))
  }
  assert.equal(fake.browsers.length, 1)
  const args = fake.calls[0].args
  assert.ok(args.includes('--remote-debugging-port=0'))
  assert.ok(args.includes('--remote-debugging-address=127.0.0.1'))
  assert.ok(args.includes('--remote-allow-origins=*'))
  assert.ok(args.includes(`--app=${DOUYIN_LOGIN_URL}`))
  const userDataArg = args.find((arg) => arg.startsWith('--user-data-dir='))
  assert.match(userDataArg, /dsh-douyin-login-/u)
  await login.cancel()
  const result = await pending
  assert.equal(result.status, 'cancelled')
})

test('quiet poll(): window close + session cookie in profile → candidate; without → expired re-login', async (t) => {
  const cases = [
    {
      platform: 'x',
      sessionCookie: cookie({ name: 'auth_token', value: 'synthetic-tok', domain: '.x.com' }),
      extra: cookie({ name: 'ct0', value: 'synthetic-csrf', domain: '.x.com' }),
    },
    {
      platform: 'instagram',
      sessionCookie: cookie({ name: 'sessionid', value: 'synthetic-sess', domain: '.instagram.com' }),
      extra: cookie({ name: 'csrftoken', value: 'synthetic-ig-csrf', domain: '.instagram.com' }),
    },
  ]
  for (const { platform, sessionCookie, extra } of cases) {
    // Session cookie present in the profile → candidate with cookie/cookieNames.
    {
      const { dir, exe } = await makeStubBrowser(t)
      const fake = makeFakeSpawn()
      const profileDir = join(dir, 'profile')
      let readDir
      const login = new SocialBrowserLogin(platform, {
        profileDir,
        browserPath: exe,
        spawn: fake.impl,
        cookieReader: async (target) => {
          readDir = target
          return [sessionCookie, extra]
        },
      })
      await login.start()
      assert.equal((await login.poll()).status, 'waiting')
      closeWindow(fake)
      const result = await login.poll()
      assert.equal(readDir, resolve(profileDir), 'cookies must be read from the login profile')
      assert.equal(result.ok, true)
      assert.equal(result.status, 'candidate')
      assert.ok(result.cookieNames.includes(sessionCookie.name))
      assert.ok(result.cookieNames.includes(extra.name))
      assert.match(result.cookie, new RegExp(`${sessionCookie.name}=${sessionCookie.value}`, 'u'))
      await login.complete() // closes the session that still holds the candidate
      assert.equal((await login.poll()).status, 'idle')
    }
    // No session cookie → expired with the re-login hint.
    {
      const { dir, exe } = await makeStubBrowser(t)
      const fake = makeFakeSpawn()
      const login = new SocialBrowserLogin(platform, {
        profileDir: join(dir, 'profile'),
        browserPath: exe,
        spawn: fake.impl,
        cookieReader: async () => [extra],
      })
      await login.start()
      closeWindow(fake)
      const result = await login.poll()
      assert.equal(result.ok, false)
      assert.equal(result.status, 'expired')
      assert.equal(result.message, '未检测到登录态，请重新登录')
    }
  }
})

test('quiet poll(): an unreadable profile degrades to expired, never throws', async (t) => {
  const { dir, exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  const login = new SocialBrowserLogin('x', {
    profileDir: join(dir, 'profile'),
    browserPath: exe,
    spawn: fake.impl,
    cookieReader: async () => {
      throw new Error('EBUSY: cookie database locked')
    },
  })
  await login.start()
  closeWindow(fake)
  const result = await login.poll()
  assert.equal(result.ok, false)
  assert.equal(result.status, 'expired')
  assert.equal(result.message, '未检测到登录态，请重新登录')
})

test('quiet login keeps the loginTimeoutMs budget while the window is open', async (t) => {
  const { dir, exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  const login = new SocialBrowserLogin('x', {
    profileDir: join(dir, 'profile'),
    browserPath: exe,
    spawn: fake.impl,
    loginTimeoutMs: 40,
  })
  await login.start()
  await new Promise((done) => setTimeout(done, 60))
  const result = await login.poll()
  assert.equal(result.ok, false)
  assert.equal(result.status, 'expired')
  assert.match(result.message, /超时/u)
  // The window is torn down on timeout (taskkill on Windows, kill elsewhere).
  assert.ok(fake.calls.some((call) => /taskkill/iu.test(call.command)) || fake.browsers[0].killed)
  assert.equal((await login.poll()).status, 'idle')
})

test('quiet poll(): a browser that failed to spawn reports the launch failure', async (t) => {
  const { dir, exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  const login = new SocialBrowserLogin('instagram', {
    profileDir: join(dir, 'profile'),
    browserPath: exe,
    spawn: fake.impl,
  })
  await login.start()
  fake.browsers[0].emit('error', new Error('spawn ENOENT'))
  const result = await login.poll()
  assert.equal(result.ok, false)
  assert.equal(result.status, 'expired')
  assert.match(result.message, /打开登录浏览器失败/u)
})

test('quiet cancel() closes the window but keeps the persistent profile directory', async (t) => {
  const { dir, exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  const profileDir = join(dir, 'profile')
  const login = new SocialBrowserLogin('x', { profileDir, browserPath: exe, spawn: fake.impl })
  await login.start()
  await writeFile(join(profileDir, 'marker.txt'), 'keep')
  const cancelled = await login.cancel()
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(existsSync(profileDir), true)
  assert.equal(existsSync(join(profileDir, 'marker.txt')), true)
  assert.equal((await login.poll()).status, 'idle')
})

test('quiet poll() reads a real v10 profile from disk after the window closes (full decryption chain)', async (t) => {
  const { dir, exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  const profileDir = join(dir, 'profile')
  // Construct the dedicated-profile layout: Local State + Default\Network\Cookies.
  await mkdir(join(profileDir, 'Default', 'Network'), { recursive: true })
  const key = randomBytes(32)
  const dpapiBlob = Buffer.from('fixture-dpapi-blob')
  const raw = Buffer.concat([Buffer.from('DPAPI', 'latin1'), dpapiBlob])
  await writeFile(join(profileDir, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: raw.toString('base64') } }))
  const seal = (value, hostKey) => {
    const nonce = randomBytes(12)
    const prefix = createHash('sha256').update(hostKey, 'utf8').digest()
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    const encrypted = Buffer.concat([cipher.update(Buffer.concat([prefix, Buffer.from(value, 'utf8')])), cipher.final()])
    return Buffer.concat([Buffer.from('v10', 'latin1'), nonce, encrypted, cipher.getAuthTag()])
  }
  const db = new DatabaseSync(join(profileDir, 'Default', 'Network', 'Cookies'))
  db.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER)')
  const insert = db.prepare('INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc) VALUES (?, ?, ?, ?, ?, ?)')
  insert.run('.x.com', 'auth_token', '', seal('disk-synthetic-token', '.x.com'), '/', 0)
  insert.run('.x.com', 'ct0', '', seal('disk-synthetic-csrf', '.x.com'), '/', 0)
  insert.run('.instagram.com', 'sessionid', '', seal('disk-synthetic-ig', '.instagram.com'), '/', 0)
  db.close()
  const login = new SocialBrowserLogin('x', {
    profileDir,
    browserPath: exe,
    spawn: fake.impl,
    cookieReader: (target) =>
      readChromiumCookies(target, {
        unprotect: async (blob) => {
          assert.deepEqual(blob, dpapiBlob)
          return key
        },
      }),
  })
  await login.start()
  closeWindow(fake)
  const result = await login.poll()
  assert.equal(result.ok, true)
  assert.equal(result.status, 'candidate')
  assert.match(result.cookie, /auth_token=disk-synthetic-token/u)
  assert.match(result.cookie, /ct0=disk-synthetic-csrf/u)
  assert.ok(!result.cookieNames.includes('sessionid'), 'IG cookies must not leak into the X candidate')
})

/* --------------------------- quiet candidate survives re-verification polls */

test('quiet poll(): the candidate stays pollable with the same cookie until complete()', async (t) => {
  for (const platform of ['x', 'instagram']) {
    const { dir, exe } = await makeStubBrowser(t)
    const fake = makeFakeSpawn()
    const profileDir = join(dir, 'profile')
    const sessionCookie =
      platform === 'x'
        ? cookie({ name: 'auth_token', value: 'synthetic-tok', domain: '.x.com' })
        : cookie({ name: 'sessionid', value: 'synthetic-sess', domain: '.instagram.com' })
    let reads = 0
    const login = new SocialBrowserLogin(platform, {
      profileDir,
      browserPath: exe,
      spawn: fake.impl,
      cookieReader: async () => {
        reads += 1
        return [sessionCookie]
      },
    })
    await login.start()
    closeWindow(fake)
    const first = await login.poll()
    assert.equal(first.ok, true)
    assert.equal(first.status, 'candidate')
    assert.match(first.cookie, new RegExp(`${sessionCookie.name}=${sessionCookie.value}`, 'u'))
    // anchor.js re-verifies the account and polls again while "verifying":
    // the second poll must yield the very same candidate, not idle/expired.
    const second = await login.poll()
    assert.equal(second.ok, true, 'second poll must not drop to idle/expired')
    assert.equal(second.status, 'candidate')
    assert.equal(second.cookie, first.cookie)
    assert.deepEqual(second.cookieNames, first.cookieNames)
    assert.equal(reads, 1, 'the cached candidate must not re-decrypt the cookie database')
    assert.notEqual(login.session, undefined, 'session must stay alive until complete()/cancel()')
    await login.complete()
    assert.equal((await login.poll()).status, 'idle')
    assert.equal(existsSync(profileDir), true, 'complete() must keep the persistent profile')
  }
})

test('quiet poll(): cancel() discards a cached candidate and keeps the persistent profile', async (t) => {
  const { dir, exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  const profileDir = join(dir, 'profile')
  const login = new SocialBrowserLogin('instagram', {
    profileDir,
    browserPath: exe,
    spawn: fake.impl,
    cookieReader: async () => [cookie({ name: 'sessionid', value: 'synthetic-sess', domain: '.instagram.com' })],
  })
  await login.start()
  closeWindow(fake)
  assert.equal((await login.poll()).status, 'candidate')
  const cancelled = await login.cancel()
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal((await login.poll()).status, 'idle')
  assert.equal(existsSync(profileDir), true)
})

test('quiet poll(): close without a session cookie expires once, then the session is gone', async (t) => {
  for (const platform of ['x', 'instagram']) {
    const { dir, exe } = await makeStubBrowser(t)
    const fake = makeFakeSpawn()
    const extra =
      platform === 'x'
        ? cookie({ name: 'ct0', value: 'csrf', domain: '.x.com' })
        : cookie({ name: 'csrftoken', value: 'csrf', domain: '.instagram.com' })
    const login = new SocialBrowserLogin(platform, {
      profileDir: join(dir, 'profile'),
      browserPath: exe,
      spawn: fake.impl,
      cookieReader: async () => [extra],
    })
    await login.start()
    closeWindow(fake)
    const first = await login.poll()
    assert.equal(first.ok, false)
    assert.equal(first.status, 'expired')
    assert.equal(first.message, '未检测到登录态，请重新登录')
    assert.equal((await login.poll()).status, 'idle', 'the expired session must be cleaned up')
  }
})

test('quiet poll(): while the window is open poll stays waiting and never reads cookies', async (t) => {
  const { dir, exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  let reads = 0
  const login = new SocialBrowserLogin('x', {
    profileDir: join(dir, 'profile'),
    browserPath: exe,
    spawn: fake.impl,
    cookieReader: async () => {
      reads += 1
      return [cookie({ name: 'auth_token', value: 'tok', domain: '.x.com' })]
    },
  })
  await login.start()
  for (let i = 0; i < 3; i += 1) {
    const state = await login.poll()
    assert.equal(state.ok, true)
    assert.equal(state.status, 'waiting')
  }
  assert.equal(reads, 0, 'cookies must only be read after the user closes the window')
  await login.cancel()
})

test('quiet poll(): a produced candidate is not destroyed by the loginTimeoutMs budget', async (t) => {
  const { dir, exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  const login = new SocialBrowserLogin('instagram', {
    profileDir: join(dir, 'profile'),
    browserPath: exe,
    spawn: fake.impl,
    loginTimeoutMs: 40,
    cookieReader: async () => [cookie({ name: 'sessionid', value: 'synthetic-sess', domain: '.instagram.com' })],
  })
  await login.start()
  closeWindow(fake)
  await new Promise((done) => setTimeout(done, 60))
  const first = await login.poll()
  assert.equal(first.ok, true)
  assert.equal(first.status, 'candidate')
  const second = await login.poll()
  assert.equal(second.status, 'candidate')
  assert.equal(second.cookie, first.cookie)
  await login.complete()
  assert.equal((await login.poll()).status, 'idle')
})

test('quiet start(): a new login replaces a session that still holds a cached candidate', async (t) => {
  const { dir, exe } = await makeStubBrowser(t)
  const fake = makeFakeSpawn()
  const profileDir = join(dir, 'profile')
  const login = new SocialBrowserLogin('x', {
    profileDir,
    browserPath: exe,
    spawn: fake.impl,
    cookieReader: async () => [cookie({ name: 'auth_token', value: 'tok', domain: '.x.com' })],
  })
  await login.start()
  closeWindow(fake)
  assert.equal((await login.poll()).status, 'candidate')
  const restarted = await login.start()
  assert.equal(restarted.ok, true)
  assert.equal(restarted.status, 'waiting')
  assert.equal(fake.browsers.length, 2, 'start() must close the old session and open a fresh window')
  assert.equal((await login.poll()).status, 'waiting')
  assert.equal(existsSync(profileDir), true, 'the persistent profile survives a restart')
  await login.cancel()
})
