/**
 * Offline tests for the generalized dedicated-window login (douyin-login.js).
 * Covers the pure cookie collectors, the settings-key reader, and the login
 * classes' construction / idle-state contract. The live CDP start/poll flow
 * needs a real browser + the user's own login and is verified manually, not here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
  findBrowserExecutable,
  DedicatedWindowLogin,
  DouyinBrowserLogin,
  SocialBrowserLogin,
  createSocialBrowserLogin,
} from '../douyin-login.js'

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

test('persistent profileDir is normalized; empty/whitespace falls back to a temp profile', () => {
  assert.equal(new SocialBrowserLogin('x', { profileDir: '  ' }).profileDir, undefined)
  assert.equal(new SocialBrowserLogin('x', {}).profileDir, undefined)
  assert.equal(new SocialBrowserLogin('instagram', { profileDir: 'C:\\login\\ig' }).profileDir, 'C:\\login\\ig')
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