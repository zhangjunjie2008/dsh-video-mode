/**
 * Regression tests for the login-cookie metadata pre-probe fix (login-B rework).
 *
 * Blocking issue: the social video path ran an ANONYMOUS yt-dlp -J pre-probe, so
 * private / age-gated / login-walled videos were rejected there and never reached
 * the cookie-bearing download. These tests prove, fully offline (injected
 * runners / spies, no real accounts or network):
 *   1. ytDlpJson forwards a login cookie as a Netscape --cookies temp file.
 *   2. The social pre-probe receives the cookie, so a restricted video passes the
 *      probe and proceeds into the cookie-bearing download (positive case).
 *   3. Without a cookie the pre-probe is unchanged (anonymous), and restricted
 *      content still fails before download (control).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ytDlpJson, cookieHeaderToNetscape } from '../youtube.js'
import { downloadVideoMedia } from '../video-download.js'

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-social-preprobe-test-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

const X_VIDEO_URL = 'https://x.com/someuser/status/1234567890/video/1'
const IG_REEL_URL = 'https://www.instagram.com/reel/ABC123xyz/'
const X_COOKIE = 'auth_token=tok123; ct0=csrf456'
const IG_COOKIE = 'sessionid=sess%3A1; csrftoken=csrf789; ds_user_id=12345'

/* --------------------------------------------- ytDlpJson cookie pass-through */

test('ytDlpJson writes a Netscape --cookies temp file when given platform + cookieHeader', async () => {
  const captured = {}
  const runYtDlpImpl = async (runner, runnerArgs) => {
    captured.args = runnerArgs
    const index = runnerArgs.indexOf('--cookies')
    if (index >= 0) captured.cookieText = await readFile(runnerArgs[index + 1], 'utf8')
    return { stdout: JSON.stringify({ formats: [], title: 't', uploader: 'u' }), stderr: '' }
  }
  const details = await ytDlpJson(X_VIDEO_URL, {
    platform: 'x',
    cookieHeader: X_COOKIE,
    proxy: 'http://127.0.0.1:9',
    runYtDlpImpl,
  })
  assert.equal(details.title, 't')
  const index = captured.args.indexOf('--cookies')
  assert.ok(index >= 0, 'pre-probe must pass --cookies when a login cookie is present')
  assert.equal(captured.cookieText, cookieHeaderToNetscape('x', X_COOKIE))
  assert.match(captured.cookieText, /\.x\.com\tTRUE\t\/\tTRUE\t0\tauth_token\ttok123/u)
  assert.match(captured.cookieText, /\.x\.com\tTRUE\t\/\tTRUE\t0\tct0\tcsrf456/u)
})

test('ytDlpJson without a usable cookie stays anonymous (no --cookies)', async () => {
  const captured = {}
  const runYtDlpImpl = async (runner, runnerArgs) => {
    captured.args = runnerArgs
    return { stdout: '{"formats":[]}', stderr: '' }
  }
  await ytDlpJson(X_VIDEO_URL, { proxy: 'http://127.0.0.1:9', runYtDlpImpl })
  assert.equal(captured.args.includes('--cookies'), false)
  // A cookie for an unsupported platform must not produce a cookie file either.
  await ytDlpJson(X_VIDEO_URL, { platform: 'youtube', cookieHeader: 'SID=abc', runYtDlpImpl })
  assert.equal(captured.args.includes('--cookies'), false)
  // Empty cookie header is likewise anonymous.
  await ytDlpJson(X_VIDEO_URL, { platform: 'x', cookieHeader: '   ', runYtDlpImpl })
  assert.equal(captured.args.includes('--cookies'), false)
})

/* ------------------------------------------- social routing: positive case */

/** Build injected deps whose yt-dlp pre-probe models a restricted video: it is
 * rejected anonymously and only succeeds when the login cookie is attached. */
function restrictedDeps(dir, calls) {
  return {
    resolveYoutubeProxy: () => 'http://127.0.0.1:9',
    prepareDownloadDirectory: async () => dir,
    isSocialImagePost: async () => 'video',
    ytDlpJson: async (url, opts) => {
      calls.probe.push({ url, opts })
      if (!(typeof opts.cookieHeader === 'string' && opts.cookieHeader.trim() !== '')) {
        throw new Error('Sign in to confirm your age. This video may be inappropriate for some users.')
      }
      return {
        formats: [{ url: 'https://video.twimg.com/v.mp4', width: 1280, height: 720, vcodec: 'avc1' }],
        title: 'Restricted clip',
        uploader: 'someuser',
      }
    },
    downloadMediaWithYtDlp: async (url, opts) => {
      calls.download.push({ url, opts })
      return { path: join(dir, 'v.mp4'), fileName: 'v.mp4', bytes: 12345, directory: dir, quality: opts.quality, audioOnly: false }
    },
  }
}

test('restricted X video: cookie-bearing pre-probe passes, then cookie-bearing download runs', async () => {
  await withTempDir(async (dir) => {
    const calls = { probe: [], download: [] }
    const result = await downloadVideoMedia({
      url: X_VIDEO_URL,
      downloadDir: dir,
      cookies: { x: X_COOKIE },
      deps: restrictedDeps(dir, calls),
    })
    assert.equal(calls.probe.length, 1, 'pre-probe must run exactly once')
    assert.equal(calls.probe[0].opts.cookieHeader, X_COOKIE, 'pre-probe must carry the login cookie')
    assert.equal(calls.probe[0].opts.platform, 'x')
    assert.equal(calls.download.length, 1, 'restricted video must reach the download once the probe passes')
    assert.equal(calls.download[0].opts.cookieHeader, X_COOKIE)
    assert.equal(calls.download[0].opts.platform, 'x')
    assert.equal(result.platform, 'x')
    assert.ok(result.bytes > 0)
    assert.equal(result.title, 'Restricted clip')
  })
})

test('restricted Instagram video: cookies.instagram reaches pre-probe and download', async () => {
  await withTempDir(async (dir) => {
    const calls = { probe: [], download: [] }
    const result = await downloadVideoMedia({
      url: IG_REEL_URL,
      downloadDir: dir,
      cookies: { instagram: IG_COOKIE },
      deps: restrictedDeps(dir, calls),
    })
    assert.equal(calls.probe[0].opts.cookieHeader, IG_COOKIE)
    assert.equal(calls.probe[0].opts.platform, 'instagram')
    assert.equal(calls.download[0].opts.cookieHeader, IG_COOKIE)
    assert.equal(calls.download[0].opts.platform, 'instagram')
    assert.equal(result.platform, 'instagram')
  })
})

/* --------------------------------------------- social routing: control case */

test('without a cookie the pre-probe is unchanged and restricted content still fails before download', async () => {
  await withTempDir(async (dir) => {
    const calls = { probe: [], download: [] }
    await assert.rejects(
      downloadVideoMedia({ url: X_VIDEO_URL, downloadDir: dir, cookies: {}, deps: restrictedDeps(dir, calls) }),
      /Sign in to confirm your age/u,
    )
    assert.equal(calls.probe.length, 1)
    assert.equal(calls.probe[0].opts.cookieHeader, undefined, 'no cookie configured -> pre-probe gets no cookie (unchanged)')
    assert.equal(calls.download.length, 0, 'restricted content must not reach download anonymously')
  })
})

test('public X video without a cookie downloads anonymously (probe and download get no cookie)', async () => {
  await withTempDir(async (dir) => {
    const calls = { probe: [], download: [] }
    const deps = {
      resolveYoutubeProxy: () => 'http://127.0.0.1:9',
      prepareDownloadDirectory: async () => dir,
      isSocialImagePost: async () => 'video',
      ytDlpJson: async (url, opts) => {
        calls.probe.push({ url, opts })
        return { formats: [], title: 'Public clip', uploader: 'someuser' }
      },
      downloadMediaWithYtDlp: async (url, opts) => {
        calls.download.push({ url, opts })
        return { path: join(dir, 'v.mp4'), fileName: 'v.mp4', bytes: 999, directory: dir, quality: opts.quality, audioOnly: false }
      },
    }
    const result = await downloadVideoMedia({ url: X_VIDEO_URL, downloadDir: dir, deps })
    assert.equal(calls.probe[0].opts.cookieHeader, undefined)
    assert.equal(calls.download[0].opts.cookieHeader, undefined)
    assert.equal(result.platform, 'x')
    assert.equal(result.title, 'Public clip')
  })
})