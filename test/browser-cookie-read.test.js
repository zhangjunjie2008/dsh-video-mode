/**
 * Offline tests for browser-cookie-read.js — the zero-dependency Chromium
 * cookie decryption chain (Local State → DPAPI → node:sqlite → aes-256-gcm →
 * strip SHA256(host_key) prefix). Every key and cookie value here is a
 * synthetic fixture; no real browser profile or real credential is touched.
 * The real Windows DPAPI round-trips are skipped on non-Windows CI runners.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import {
  readChromiumCookies,
  findCookiesDatabase,
  parseOsCryptKey,
  decryptCookieBlob,
  stripHostKeyPrefix,
  chromeExpiresToUnixSeconds,
  unprotectDpapi,
} from '../browser-cookie-read.js'

/** Synthetic 32-byte AES key — stands in for the DPAPI-unwrapped master key. */
const KEY = randomBytes(32)
const DPAPI_BLOB = Buffer.from('synthetic-dpapi-blob')

/** Build a Chrome 130+ v10 blob: 'v10' + nonce(12) + ciphertext + tag(16). */
function sealV10(value, hostKey, key = KEY) {
  const nonce = randomBytes(12)
  const prefix = createHash('sha256').update(hostKey, 'utf8').digest()
  const plaintext = Buffer.concat([prefix, Buffer.from(value, 'utf8')])
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return Buffer.concat([Buffer.from('v10', 'latin1'), nonce, encrypted, cipher.getAuthTag()])
}

/**
 * Construct a dedicated-profile fixture on disk: Local State with a DPAPI
 * header + blob, and Default\Network\Cookies with the given rows.
 */
async function makeProfile(t, rows, { dpapiBlob = DPAPI_BLOB, localState = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cookie-read-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'Default', 'Network'), { recursive: true })
  if (localState) {
    const raw = Buffer.concat([Buffer.from('DPAPI', 'latin1'), dpapiBlob])
    await writeFile(join(dir, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: raw.toString('base64') } }))
  }
  const db = new DatabaseSync(join(dir, 'Default', 'Network', 'Cookies'))
  db.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER)')
  const insert = db.prepare('INSERT INTO cookies (host_key, name, value, encrypted_value, path, expires_utc) VALUES (?, ?, ?, ?, ?, ?)')
  for (const row of rows) {
    insert.run(row.host_key, row.name, row.value ?? '', row.encrypted_value ?? null, row.path ?? '/', row.expires_utc ?? 0)
  }
  db.close()
  return dir
}

/** Real Windows DPAPI Protect via PowerShell (synthetic bytes only). */
function dpapiProtect(bytes) {
  return new Promise((resolve, reject) => {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "if (-not ('System.Security.Cryptography.ProtectedData' -as [type])) { Add-Type -AssemblyName System.Security }",
      '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
      '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
      '[Console]::Out.Write([Convert]::ToBase64String($enc))',
    ].join('\n')
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolve(Buffer.from(out.trim(), 'base64'))
      else reject(new Error(`DPAPI Protect 失败，退出码 ${code}`))
    })
    child.stdin.end(bytes.toString('base64'))
  })
}

/* ------------------------------------------------------- pure decryption */

test('decryptCookieBlob decrypts v10 and strips the 32-byte SHA256(host_key) prefix (Chrome 130+)', () => {
  const blob = sealV10('synthetic-token-123', '.x.com')
  assert.equal(decryptCookieBlob(blob, KEY, '.x.com'), 'synthetic-token-123')
  // The prefix really is SHA256(host_key): a wrong host_key must not decrypt cleanly.
  assert.notEqual(decryptCookieBlob(blob, KEY, '.other.com'), 'synthetic-token-123')
})

test('decryptCookieBlob keeps pre-130 plaintext that has no host-key prefix', () => {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', KEY, nonce)
  const encrypted = Buffer.concat([cipher.update(Buffer.from('legacy-value', 'utf8')), cipher.final()])
  const blob = Buffer.concat([Buffer.from('v10', 'latin1'), nonce, encrypted, cipher.getAuthTag()])
  assert.equal(decryptCookieBlob(blob, KEY, '.x.com'), 'legacy-value')
})

test('decryptCookieBlob skips v20 app-bound / unknown prefixes, truncated blobs and wrong keys without crashing', () => {
  assert.equal(decryptCookieBlob(Buffer.concat([Buffer.from('v20', 'latin1'), randomBytes(48)]), KEY, '.x.com'), undefined)
  assert.equal(decryptCookieBlob(Buffer.concat([Buffer.from('v11', 'latin1'), randomBytes(48)]), KEY, '.x.com'), undefined)
  assert.equal(decryptCookieBlob(Buffer.from('v10', 'latin1'), KEY, '.x.com'), undefined)
  const blob = sealV10('synthetic', '.x.com')
  assert.equal(decryptCookieBlob(blob, randomBytes(32), '.x.com'), undefined) // GCM auth failure
  assert.equal(decryptCookieBlob(blob, KEY.subarray(0, 16), '.x.com'), undefined) // bad key length
  assert.equal(decryptCookieBlob(blob, undefined, '.x.com'), undefined)
})

test('decryptCookieBlob maps an empty blob to an empty value and accepts Uint8Array input', () => {
  assert.equal(decryptCookieBlob(Buffer.alloc(0), KEY, '.x.com'), '')
  assert.equal(decryptCookieBlob(null, KEY, '.x.com'), '')
  const blob = sealV10('uint8-value', '.x.com')
  assert.equal(decryptCookieBlob(new Uint8Array(blob), KEY, '.x.com'), 'uint8-value')
})

test('stripHostKeyPrefix removes exactly the SHA256(host_key) prefix and leaves other bytes alone', () => {
  const prefix = createHash('sha256').update('.instagram.com', 'utf8').digest()
  assert.equal(stripHostKeyPrefix(Buffer.concat([prefix, Buffer.from('sess')]), '.instagram.com'), 'sess')
  assert.equal(stripHostKeyPrefix(Buffer.from('sess'), '.instagram.com'), 'sess')
  const other = createHash('sha256').update('.other.com', 'utf8').digest()
  const body = Buffer.concat([other, Buffer.from('sess')])
  assert.equal(stripHostKeyPrefix(body, '.instagram.com'), body.toString('utf8'))
})

/* ---------------------------------------------------------- key parsing */

test('parseOsCryptKey base64-decodes os_crypt.encrypted_key and drops the 5-byte DPAPI header', () => {
  const raw = Buffer.concat([Buffer.from('DPAPI', 'latin1'), DPAPI_BLOB])
  assert.deepEqual(parseOsCryptKey({ os_crypt: { encrypted_key: raw.toString('base64') } }), DPAPI_BLOB)
  assert.throws(() => parseOsCryptKey({}), /os_crypt/u)
  assert.throws(() => parseOsCryptKey({ os_crypt: {} }), /os_crypt/u)
  assert.throws(() => parseOsCryptKey(null), /os_crypt/u)
  assert.throws(
    () => parseOsCryptKey({ os_crypt: { encrypted_key: Buffer.from('NOTDPAPIxx').toString('base64') } }),
    /DPAPI/u,
  )
  assert.throws(() => parseOsCryptKey({ os_crypt: { encrypted_key: Buffer.from('DPAPI').toString('base64') } }), /DPAPI/u)
})

test('chromeExpiresToUnixSeconds converts the 1601 epoch and maps session cookies to -1', () => {
  assert.equal(chromeExpiresToUnixSeconds(0), -1)
  assert.equal(chromeExpiresToUnixSeconds(null), -1)
  assert.equal(chromeExpiresToUnixSeconds(0n), -1)
  // 1700000000 Unix seconds expressed in Chrome's microsecond epoch.
  const micros = (1700000000 + 11644473600) * 1e6
  assert.equal(chromeExpiresToUnixSeconds(micros), 1700000000)
  assert.equal(chromeExpiresToUnixSeconds(BigInt(micros)), 1700000000)
})

/* ------------------------------------------------- profile database hunt */

test('findCookiesDatabase prefers Default and falls back to other profile directories', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cookie-hunt-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.equal(await findCookiesDatabase(dir), undefined)
  await mkdir(join(dir, 'Profile 1', 'Network'), { recursive: true })
  await writeFile(join(dir, 'Profile 1', 'Network', 'Cookies'), '')
  assert.equal(await findCookiesDatabase(dir), join(dir, 'Profile 1', 'Network', 'Cookies'))
  await mkdir(join(dir, 'Default', 'Network'), { recursive: true })
  await writeFile(join(dir, 'Default', 'Network', 'Cookies'), '')
  assert.equal(await findCookiesDatabase(dir), join(dir, 'Default', 'Network', 'Cookies'))
})

/* ------------------------------------------------------ full read chain */

test('readChromiumCookies decrypts a constructed v10 profile end to end (injected DPAPI)', async (t) => {
  const expiresUtc = (1700000000 + 11644473600) * 1e6
  const dir = await makeProfile(t, [
    { host_key: '.x.com', name: 'auth_token', encrypted_value: sealV10('synthetic-auth', '.x.com'), expires_utc: expiresUtc },
    { host_key: '.x.com', name: 'ct0', encrypted_value: sealV10('synthetic-csrf', '.x.com') },
    { host_key: '.instagram.com', name: 'sessionid', encrypted_value: sealV10('synthetic-ig', '.instagram.com') },
    { host_key: '.x.com', name: 'plain', value: 'already-plaintext' },
    { host_key: '.x.com', name: 'appbound', encrypted_value: Buffer.concat([Buffer.from('v20', 'latin1'), randomBytes(48)]) },
    { host_key: '.x.com', name: 'empty' },
  ])
  const seen = []
  const cookies = await readChromiumCookies(dir, {
    unprotect: async (blob) => {
      seen.push(blob)
      return KEY
    },
  })
  // The DPAPI header was stripped before the unwrap call.
  assert.deepEqual(seen, [DPAPI_BLOB])
  const byName = new Map(cookies.map((entry) => [entry.name, entry]))
  assert.equal(cookies.length, 5) // v20 row skipped, everything else kept
  assert.equal(byName.get('auth_token').value, 'synthetic-auth')
  assert.equal(byName.get('auth_token').domain, '.x.com')
  assert.equal(byName.get('auth_token').path, '/')
  assert.equal(byName.get('auth_token').expires, 1700000000)
  assert.equal(byName.get('ct0').value, 'synthetic-csrf')
  assert.equal(byName.get('ct0').expires, -1)
  assert.equal(byName.get('sessionid').value, 'synthetic-ig')
  assert.equal(byName.get('plain').value, 'already-plaintext')
  assert.equal(byName.get('empty').value, '')
  assert.equal(byName.has('appbound'), false)
})

test('readChromiumCookies returns [] for a profile without a cookie database', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cookie-empty-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.deepEqual(await readChromiumCookies(dir, { unprotect: async () => KEY }), [])
})

test('readChromiumCookies rejects when Local State is missing or the unwrapped key is not 32 bytes', async (t) => {
  const rows = [{ host_key: '.x.com', name: 'auth_token', encrypted_value: sealV10('synthetic', '.x.com') }]
  const noState = await makeProfile(t, rows, { localState: false })
  await assert.rejects(readChromiumCookies(noState, { unprotect: async () => KEY }), /Local State/u)
  const dir = await makeProfile(t, rows)
  await assert.rejects(readChromiumCookies(dir, { unprotect: async () => Buffer.alloc(16) }), /32 字节/u)
  await assert.rejects(readChromiumCookies(''), /profileDir/u)
})

/* ------------------------------------------- real Windows DPAPI (skipped elsewhere) */

test('unprotectDpapi round-trips a synthetic key through real Windows DPAPI', { skip: process.platform !== 'win32' }, async () => {
  const secret = randomBytes(32)
  const blob = await dpapiProtect(secret)
  const unwrapped = await unprotectDpapi(blob)
  assert.deepEqual(unwrapped, secret)
})

test('readChromiumCookies decrypts a v10 profile with real DPAPI and no injection', { skip: process.platform !== 'win32' }, async (t) => {
  const secret = randomBytes(32)
  const blob = await dpapiProtect(secret)
  const dir = await makeProfile(
    t,
    [{ host_key: '.x.com', name: 'auth_token', encrypted_value: sealV10('real-chain-synthetic', '.x.com', secret) }],
    { dpapiBlob: blob },
  )
  const cookies = await readChromiumCookies(dir)
  assert.equal(cookies.length, 1)
  assert.equal(cookies[0].name, 'auth_token')
  assert.equal(cookies[0].value, 'real-chain-synthetic')
})

test('unprotectDpapi refuses non-Windows platforms', { skip: process.platform === 'win32' }, async () => {
  await assert.rejects(unprotectDpapi(DPAPI_BLOB), /Windows/u)
})