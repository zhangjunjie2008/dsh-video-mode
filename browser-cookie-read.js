/**
 * Zero-dependency read of Chromium (Chrome / Edge) cookies from a dedicated
 * `--user-data-dir` profile AFTER the login window has been closed.
 *
 * Verified recipe (see cookie-preflight-report.md §3.4, Windows):
 *   1. `Local State` → os_crypt.encrypted_key (base64, 5-byte "DPAPI" header)
 *   2. PowerShell [System.Security.Cryptography.ProtectedData]::Unprotect
 *      (CurrentUser scope) → 32-byte AES key. The blob travels over stdin and
 *      only the base64 result returns on stdout, so no key material appears in
 *      command lines. Windows PowerShell 5.1 ships the type; no installs.
 *   3. Copy `Default\Network\Cookies` (+ WAL/SHM when present) and open the copy
 *      read-only with the built-in `node:sqlite` (lazy import: the module loads
 *      fine on Node builds without sqlite).
 *   4. v10 blobs: 'v10'(3B) + nonce(12B) + ciphertext + tag(16B), aes-256-gcm.
 *      Chrome 130+ prefixes the plaintext with SHA256(host_key) (32 bytes) —
 *      that prefix MUST be stripped. Older builds store the bare value.
 *   5. v20 (app-bound encryption, default browser profiles) and any unknown
 *      prefix are skipped explicitly, never crashed on.
 *
 * Custom --user-data-dir profiles do not enable app-bound encryption, so the
 * plugin's dedicated login profile stays v10 and fully readable here.
 *
 * Cookie values are credentials: they are returned to the caller for durable
 * storage only and are never logged or echoed by this module.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { createDecipheriv, createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const DPAPI_HEADER = 'DPAPI'
const V10_PREFIX = 'v10'
const HOST_KEY_PREFIX_LENGTH = 32
/** Seconds between the Windows/Chrome epoch (1601-01-01) and Unix epoch. */
const CHROME_EPOCH_OFFSET_SECONDS = 11644473600

const DPAPI_UNPROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "if (-not ('System.Security.Cryptography.ProtectedData' -as [type])) { Add-Type -AssemblyName System.Security }",
  '$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
  '$key = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($key))',
].join('\n')

/**
 * Locate the Cookies SQLite database inside a Chromium user-data-dir.
 * `Default\Network\Cookies` is the dedicated-login layout; other profile
 * subdirectories (Profile 1, Guest Profile, ...) are accepted as a fallback.
 * Returns undefined when the profile has no cookie database (yet).
 */
export async function findCookiesDatabase(profileDir) {
  const preferred = join(profileDir, 'Default', 'Network', 'Cookies')
  if (existsSync(preferred)) return preferred
  let entries = []
  try {
    entries = await readdir(profileDir, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'Default') continue
    const candidate = join(profileDir, entry.name, 'Network', 'Cookies')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/**
 * Extract the DPAPI-protected key blob from a parsed `Local State` object:
 * base64-decode os_crypt.encrypted_key and drop the 5-byte "DPAPI" header.
 * Pure function; throws a descriptive error when the key is missing/invalid.
 */
export function parseOsCryptKey(localState) {
  const encoded = localState?.os_crypt?.encrypted_key
  if (typeof encoded !== 'string' || encoded.trim() === '') {
    throw new Error('Local State 缺少 os_crypt.encrypted_key，无法解密 Cookie')
  }
  const raw = Buffer.from(encoded, 'base64')
  if (raw.length <= DPAPI_HEADER.length || raw.subarray(0, DPAPI_HEADER.length).toString('latin1') !== DPAPI_HEADER) {
    throw new Error('os_crypt.encrypted_key 不是 DPAPI 格式，无法解密 Cookie')
  }
  return raw.subarray(DPAPI_HEADER.length)
}

/**
 * Chrome 130+ prepends SHA256(host_key) (32 bytes) to the decrypted cookie
 * value; strip it when present. Pre-130 builds stored the bare value, which is
 * returned unchanged. Pure function on the decrypted plaintext buffer.
 */
export function stripHostKeyPrefix(plaintext, hostKey) {
  const expected = createHash('sha256').update(String(hostKey ?? ''), 'utf8').digest()
  if (plaintext.length >= HOST_KEY_PREFIX_LENGTH && plaintext.subarray(0, HOST_KEY_PREFIX_LENGTH).equals(expected)) {
    return plaintext.subarray(HOST_KEY_PREFIX_LENGTH).toString('utf8')
  }
  return plaintext.toString('utf8')
}

/**
 * Decrypt one Chromium `encrypted_value` blob with the 32-byte AES key.
 * Returns the cookie value string, '' for an empty blob, or undefined when the
 * row must be skipped: v20 app-bound / unknown prefixes, truncated blobs, a
 * wrong key or a tampered ciphertext (GCM auth failure). Never throws on
 * unsupported encryption — skipping is the contract.
 */
export function decryptCookieBlob(encryptedValue, key, hostKey) {
  const blob = Buffer.isBuffer(encryptedValue)
    ? encryptedValue
    : encryptedValue instanceof Uint8Array
      ? Buffer.from(encryptedValue)
      : Buffer.alloc(0)
  if (blob.length === 0) return ''
  if (blob.subarray(0, 3).toString('latin1') !== V10_PREFIX) return undefined
  if (blob.length < 3 + 12 + 16) return undefined
  if (!Buffer.isBuffer(key) || key.length !== 32) return undefined
  const nonce = blob.subarray(3, 15)
  const tag = blob.subarray(blob.length - 16)
  const ciphertext = blob.subarray(15, blob.length - 16)
  let plaintext
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce)
    decipher.setAuthTag(tag)
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    /* wrong key or corrupted blob: skip this cookie instead of crashing */
    return undefined
  }
  return stripHostKeyPrefix(plaintext, hostKey)
}

/**
 * Convert Chrome's expires_utc (microseconds since 1601-01-01) to Unix seconds.
 * Session cookies (expires_utc = 0) map to -1, matching the CDP convention the
 * platform collectors already understand. Accepts number or BigInt (sqlite
 * integers beyond Number.MAX_SAFE_INTEGER).
 */
export function chromeExpiresToUnixSeconds(expiresUtc) {
  if (typeof expiresUtc === 'bigint') {
    if (expiresUtc <= 0n) return -1
    return Number(expiresUtc / 1000000n) - CHROME_EPOCH_OFFSET_SECONDS
  }
  const micros = Number(expiresUtc)
  if (!Number.isFinite(micros) || micros <= 0) return -1
  return micros / 1e6 - CHROME_EPOCH_OFFSET_SECONDS
}

/**
 * Unwrap a DPAPI blob with Windows' own ProtectedData via PowerShell.
 * Zero npm dependencies; the blob is fed over stdin, the base64 key returns on
 * stdout. Must run as the same (non-elevated) Windows user that owns the
 * browser profile. Error messages stay generic: no key material is echoed.
 */
export function unprotectDpapi(blob, { spawn = nodeSpawn, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      reject(new Error('DPAPI 解密仅支持 Windows；其他平台请用登录窗口读取 Cookie'))
      return
    }
    if (!Buffer.isBuffer(blob) || blob.length === 0) {
      reject(new Error('DPAPI 数据为空，无法解密'))
      return
    }
    let child
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DPAPI_UNPROTECT_SCRIPT], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      reject(new Error(`无法启动 PowerShell 解密：${String(error?.message ?? error)}`))
      return
    }
    let stdout = ''
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error !== undefined) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* already exited */
      }
      finish(new Error('DPAPI 解密超时'))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.once('error', (error) => {
      finish(new Error(`无法启动 PowerShell 解密：${String(error?.message ?? error)}`))
    })
    child.once('close', (code) => {
      if (code !== 0) {
        finish(new Error('DPAPI 解密失败：请确认插件与登录浏览器运行在同一个 Windows 用户会话'))
        return
      }
      const text = stdout.trim()
      if (text === '') {
        finish(new Error('DPAPI 解密失败：PowerShell 没有返回密钥'))
        return
      }
      finish(undefined, Buffer.from(text, 'base64'))
    })
    child.stdin.on('error', () => {
      /* the close/error handlers report the failure */
    })
    child.stdin.end(blob.toString('base64'))
  })
}

/**
 * Read every cookie from a (closed) dedicated Chromium profile directory.
 * Resolves to Array<{ name, value, domain, path, expires }> where `expires` is
 * Unix seconds (-1 for session cookies) and `domain` is the raw host_key.
 * Rows whose `value` column is already plaintext are used directly; v10 rows
 * are decrypted; v20/unknown rows are skipped. An absent cookie database
 * yields []. `options.unprotect` can be injected for offline tests.
 */
export async function readChromiumCookies(profileDir, { unprotect = unprotectDpapi } = {}) {
  if (typeof profileDir !== 'string' || profileDir.trim() === '') {
    throw new Error('profileDir 不能为空')
  }
  const dir = resolve(profileDir)
  const dbPath = await findCookiesDatabase(dir)
  if (dbPath === undefined) return []
  let localState
  try {
    localState = JSON.parse(await readFile(join(dir, 'Local State'), 'utf8'))
  } catch {
    throw new Error('无法读取 profile 的 Local State，不能解密 Cookie')
  }
  const dpapiBlob = parseOsCryptKey(localState)
  const key = await unprotect(dpapiBlob)
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('DPAPI 解出的密钥不是 32 字节，无法解密 Cookie')
  }
  // Work on a copy so a lingering lock or WAL sidecar cannot corrupt the read.
  const workDir = await mkdtemp(join(tmpdir(), 'dsh-cookie-read-'))
  try {
    const copyPath = join(workDir, 'Cookies')
    await copyFile(dbPath, copyPath)
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(`${dbPath}${suffix}`)) {
        await copyFile(`${dbPath}${suffix}`, `${copyPath}${suffix}`).catch(() => {})
      }
    }
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(copyPath, { readOnly: true })
    try {
      // expires_utc (~1.3e16 µs) exceeds Number.MAX_SAFE_INTEGER; without
      // readBigInts node:sqlite throws ERR_OUT_OF_RANGE on real Chrome rows.
      const statement = db.prepare('SELECT host_key, name, value, encrypted_value, path, expires_utc FROM cookies')
      statement.setReadBigInts(true)
      const rows = statement.all()
      const cookies = []
      for (const row of rows) {
        let value = typeof row.value === 'string' ? row.value : ''
        if (value === '') {
          const decrypted = decryptCookieBlob(row.encrypted_value, key, row.host_key)
          if (decrypted === undefined) continue // v20 app-bound / unsupported: skip
          value = decrypted
        }
        cookies.push({
          name: String(row.name ?? ''),
          value,
          domain: String(row.host_key ?? ''),
          path: typeof row.path === 'string' && row.path !== '' ? row.path : '/',
          expires: chromeExpiresToUnixSeconds(row.expires_utc),
        })
      }
      return cookies
    } finally {
      db.close()
    }
  } finally {
    await rm(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }).catch(() => {})
  }
}