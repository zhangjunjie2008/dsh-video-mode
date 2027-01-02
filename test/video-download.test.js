/**
 * Offline regression tests for video-download.js X/IG routing, focused on the
 * image-post fallback when yt-dlp reports "No video formats found!".
 *
 * Bug being locked down: an IG image post whose shortcode probe answers
 * "unknown" goes through the yt-dlp video path; yt-dlp then fails with the
 * generic "No video formats found!" (not the extractor-specific "There is no
 * video in this post"). isImageOnlyYtDlpError must recognize that variant and
 * fall back to downloadSocialImages instead of surfacing a "no video" error.
 *
 * Rework (reviewer regression): "No video formats found" is a GENERIC yt-dlp
 * error also produced by login walls / region blocks / broken extractors on
 * real videos. isImageOnlyYtDlpError(error, kind) therefore only accepts it
 * when kind !== 'video'; a post already classified as video must fail
 * honestly instead of silently downloading its cover image (ACCEPTANCE C2).
 * Deterministic image-post errors ("Media #N is not a video", "There is no
 * video in this post") still fall back for ANY kind.
 *
 * Everything runs offline: yt-dlp stages are injected spies, and the image
 * stage uses the REAL downloadSocialImages with only the network (fetchImpl)
 * mocked, so the internal routing + image download chain is exercised for real.
 * Rollback checks: removing "No video formats found" from isImageOnlyYtDlpError
 * must turn the unknown-kind fallback tests red; dropping the kind !== 'video'
 * gate must turn the classified-video honest-failure tests red.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { downloadVideoMedia } from '../video-download.js'
import { downloadSocialImages } from '../social-images.js'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const realSsrHtml = await readFile(join(FIXTURES, 'x-image-ssr.html'), 'utf8')

const IG_IMAGE_URL = 'https://www.instagram.com/p/DJ7Gw5eTuWN/'
const IG_REEL_URL = 'https://www.instagram.com/reel/DLUHNmfMksD/'
const X_STATUS_URL = 'https://x.com/NASA/status/1914819121499226586'
const IG_COOKIE = 'sessionid=sess%3A1; csrftoken=csrf789; ds_user_id=12345'

// Real 302 target shape observed for IG feed image posts (see social-images.test.js).
const IG_FEED_LOCATION =
  'https://scontent.cdninstagram.com/v/t51.75761-15/500023310_18524903224049152_8548455791130151004_n.jpg?stp=dst-jpg_e35_s1080x1080_sh2.08_tt6&_nc_cat=110&oh=abc&oe=6B3D7C77'

// The exact yt-dlp failure reported by users for IG image posts, plus variants.
const NO_FORMATS_ERROR = 'ERROR: [Instagram] DJ7Gw5eTuWN: No video formats found!'

/** Minimal but valid-looking JPEG buffer (magic + payload + EOI). */
function fakeJpeg(size = 8192) {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, 0x20), Buffer.from([0xff, 0xd9])])
}

/** fetch-compatible test double routing by URL; records every call. */
function fakeFetch(router) {
  const calls = []
  const impl = async (url, init = {}) => {
    calls.push({ url, init })
    const route = router(url, init)
    if (route === undefined) throw new Error(`unexpected fetch in test: ${url}`)
    const { status = 200, headers = {}, body = '' } = route
    const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
    return {
      status,
      headers: new Headers(headers),
      arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    }
  }
  impl.calls = calls
  return impl
}

/** IG /media/?size=l 302 → scontent JPEG (the anonymous feed-image route). */
function igImageFetch() {
  return fakeFetch((url) => {
    if (url === 'https://www.instagram.com/p/DJ7Gw5eTuWN/media/?size=l') {
      return { status: 302, headers: { location: IG_FEED_LOCATION } }
    }
    if (url.startsWith('https://scontent.cdninstagram.com/')) {
      return { headers: { 'content-type': 'image/jpeg' }, body: fakeJpeg() }
    }
    return undefined
  })
}

/** X crawler-UA SSR page + pbs originals (reuses the real SSR fixture). */
function xImageFetch() {
  return fakeFetch((url) => {
    if (url.startsWith('https://x.com/')) return { body: realSsrHtml }
    if (url.startsWith('https://pbs.twimg.com/')) return { headers: { 'content-type': 'image/jpeg' }, body: fakeJpeg() }
    return undefined
  })
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-video-download-test-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** The saved file must be a real JPEG (magic bytes), not an HTML error page. */
async function assertJpegFile(file) {
  assert.ok(existsSync(file), `expected image file on disk: ${file}`)
  const bytes = await readFile(file)
  assert.ok(bytes.length > 1000, 'image file must not be a tiny placeholder')
  assert.equal(bytes[0], 0xff, 'JPEG magic byte 0')
  assert.equal(bytes[1], 0xd8, 'JPEG magic byte 1')
  assert.equal(bytes[2], 0xff, 'JPEG magic byte 2')
}

/**
 * Deps whose yt-dlp pre-probe fails with an image-only error; the image stage
 * runs the REAL downloadSocialImages with only fetchImpl mocked.
 */
function imageFallbackDeps(dir, calls, { probeError = NO_FORMATS_ERROR, fetchImpl = igImageFetch(), classify = 'unknown' } = {}) {
  return {
    resolveYoutubeProxy: () => 'http://127.0.0.1:9',
    prepareDownloadDirectory: async () => dir,
    isSocialImagePost: async () => classify,
    ytDlpJson: async (url, opts) => {
      calls.probe.push({ url, opts })
      throw new Error(probeError)
    },
    downloadMediaWithYtDlp: async (url, opts) => {
      calls.download.push({ url, opts })
      throw new Error('video download must not run for an image-only post')
    },
    downloadSocialImages: async (url, opts) => {
      calls.images.push({ url, opts })
      return downloadSocialImages(url, { ...opts, fetchImpl })
    },
  }
}

function freshCalls() {
  return { probe: [], download: [], images: [] }
}

/* ----------------------------------------------- the fix: pre-probe fallback */

test('IG image post classified unknown: yt-dlp "No video formats found!" falls back to downloadSocialImages', async () => {
  await withTempDir(async (dir) => {
    const calls = freshCalls()
    const result = await downloadVideoMedia({
      url: IG_IMAGE_URL,
      downloadDir: dir,
      cookies: { instagram: IG_COOKIE },
      deps: imageFallbackDeps(dir, calls),
    })
    assert.equal(calls.probe.length, 1, 'the yt-dlp pre-probe runs once and reports the image-only error')
    assert.equal(calls.probe[0].opts.cookieHeader, IG_COOKIE, 'pre-probe keeps the login cookie')
    assert.equal(calls.download.length, 0, 'the video download stage must never run for an image post')
    assert.equal(calls.images.length, 1, 'the fallback must enter the image download branch exactly once')
    assert.equal(calls.images[0].url, IG_IMAGE_URL)
    assert.equal(calls.images[0].opts.cookieHeader, IG_COOKIE, 'image fallback keeps the login cookie')
    assert.equal(result.platform, 'instagram')
    assert.equal(result.id, 'DJ7Gw5eTuWN')
    assert.equal(result.imageCount, 1)
    assert.equal(result.files.length, 1)
    assert.ok(result.files[0].endsWith('instagram-DJ7Gw5eTuWN.jpg'), result.files[0])
    assert.equal(result.path, result.files[0])
    assert.ok(result.bytes > 0)
    await assertJpegFile(result.files[0])
  })
})

test('IG image post: "No video formats found!" from the download stage also falls back to images', async () => {
  await withTempDir(async (dir) => {
    const calls = freshCalls()
    const deps = imageFallbackDeps(dir, calls)
    // Pre-probe succeeds (metadata looks like a video), but the actual yt-dlp
    // download fails with the generic no-formats error.
    deps.ytDlpJson = async (url, opts) => {
      calls.probe.push({ url, opts })
      return {
        formats: [{ url: 'https://scontent.cdninstagram.com/v.mp4', width: 1080, height: 1920, vcodec: 'vp09' }],
        title: 'Looks like a reel',
        uploader: 'someuser',
      }
    }
    deps.downloadMediaWithYtDlp = async (url, opts) => {
      calls.download.push({ url, opts })
      throw new Error(NO_FORMATS_ERROR)
    }
    const result = await downloadVideoMedia({ url: IG_IMAGE_URL, downloadDir: dir, deps })
    assert.equal(calls.probe.length, 1)
    assert.equal(calls.download.length, 1)
    assert.equal(calls.images.length, 1, 'download-stage error must also trigger the image fallback')
    assert.equal(result.imageCount, 1)
    await assertJpegFile(result.files[0])
  })
})

test('"No video formats found" variants (case, trailing !, extra stderr text) all trigger the image fallback', async () => {
  const variants = [
    'No video formats found!',
    'no video formats found!',
    'No video formats found',
    'ERROR: No video formats found!; please report this issue on https://github.com/yt-dlp/yt-dlp/issues/',
    'yt-dlp.exe : ERROR: [Instagram] DJ7Gw5eTuWN: No video formats found!\n+ CategoryInfo : NotSpecified: (:) [], RemoteException',
  ]
  for (const probeError of variants) {
    await withTempDir(async (dir) => {
      const calls = freshCalls()
      const result = await downloadVideoMedia({ url: IG_IMAGE_URL, downloadDir: dir, deps: imageFallbackDeps(dir, calls, { probeError }) })
      assert.equal(calls.images.length, 1, `variant must fall back to images: ${probeError}`)
      assert.equal(calls.download.length, 0)
      assert.equal(result.imageCount, 1)
      await assertJpegFile(result.files[0])
    })
  }
})

/* ------------------- rework: generic error is gated by the classified kind */

test('classified video + generic "No video formats found!" from the pre-probe fails honestly, never downloads the cover image', async () => {
  await withTempDir(async (dir) => {
    const calls = freshCalls()
    const deps = imageFallbackDeps(dir, calls, { classify: 'video' })
    deps.downloadSocialImages = async (url, opts) => {
      calls.images.push({ url, opts })
      throw new Error('a classified video must never fall back to the cover image')
    }
    await assert.rejects(
      downloadVideoMedia({ url: IG_IMAGE_URL, downloadDir: dir, deps }),
      (error) => {
        assert.ok(error.message.includes('No video formats found'), `original error must surface: ${error.message}`)
        return true
      },
    )
    assert.equal(calls.probe.length, 1)
    assert.equal(calls.images.length, 0, 'no image fallback for a classified video')
    assert.equal(calls.download.length, 0)
  })
})

test('classified video + generic "No video formats found!" from the download stage fails honestly', async () => {
  await withTempDir(async (dir) => {
    const calls = freshCalls()
    const deps = imageFallbackDeps(dir, calls, { classify: 'video' })
    deps.ytDlpJson = async (url, opts) => {
      calls.probe.push({ url, opts })
      return {
        formats: [{ url: 'https://scontent.cdninstagram.com/v.mp4', width: 1080, height: 1920, vcodec: 'vp09' }],
        title: 'Login-walled reel',
        uploader: 'someuser',
      }
    }
    deps.downloadMediaWithYtDlp = async (url, opts) => {
      calls.download.push({ url, opts })
      throw new Error(NO_FORMATS_ERROR)
    }
    deps.downloadSocialImages = async (url, opts) => {
      calls.images.push({ url, opts })
      throw new Error('a classified video must never fall back to the cover image')
    }
    await assert.rejects(
      downloadVideoMedia({ url: IG_IMAGE_URL, downloadDir: dir, deps }),
      (error) => {
        assert.ok(error.message.includes('No video formats found'), `original error must surface: ${error.message}`)
        return true
      },
    )
    assert.equal(calls.probe.length, 1)
    assert.equal(calls.download.length, 1)
    assert.equal(calls.images.length, 0, 'no image fallback for a classified video')
  })
})

test('deterministic image-post errors still fall back to images even when classified video', async () => {
  const deterministic = [
    'ERROR: [Instagram] DJ7Gw5eTuWN: There is no video in this post',
    'ERROR: [Twitter] 1914819121499226586: Media #1 is not a video',
    'no video in this post',
  ]
  for (const probeError of deterministic) {
    await withTempDir(async (dir) => {
      const calls = freshCalls()
      const result = await downloadVideoMedia({
        url: IG_IMAGE_URL,
        downloadDir: dir,
        deps: imageFallbackDeps(dir, calls, { probeError, classify: 'video' }),
      })
      assert.equal(calls.images.length, 1, `deterministic image error must fall back for any kind: ${probeError}`)
      assert.equal(calls.download.length, 0)
      assert.equal(result.imageCount, 1)
      await assertJpegFile(result.files[0])
    })
  }
})

test('deterministic image-post error from the download stage falls back even when classified video', async () => {
  await withTempDir(async (dir) => {
    const calls = freshCalls()
    const deps = imageFallbackDeps(dir, calls, { classify: 'video' })
    deps.ytDlpJson = async (url, opts) => {
      calls.probe.push({ url, opts })
      return { formats: [], title: 'Misclassified image post', uploader: 'someuser' }
    }
    deps.downloadMediaWithYtDlp = async (url, opts) => {
      calls.download.push({ url, opts })
      throw new Error('ERROR: [Instagram] DJ7Gw5eTuWN: There is no video in this post')
    }
    const result = await downloadVideoMedia({ url: IG_IMAGE_URL, downloadDir: dir, deps })
    assert.equal(calls.images.length, 1)
    assert.equal(result.imageCount, 1)
    await assertJpegFile(result.files[0])
  })
})

/* ------------------------------------- control: unrelated errors stay honest */

test('unrelated yt-dlp errors still propagate and never trigger the image fallback', async () => {
  const unrelated = [
    'HTTP Error 403: Forbidden',
    'Sign in to confirm your age. This video may be inappropriate for some users.',
    'Video unavailable',
    'ERROR: [Instagram] DJ7Gw5eTuWN: Requested format is not available',
  ]
  for (const probeError of unrelated) {
    await withTempDir(async (dir) => {
      const calls = freshCalls()
      const deps = imageFallbackDeps(dir, calls, { probeError })
      deps.downloadSocialImages = async (url, opts) => {
        calls.images.push({ url, opts })
        throw new Error('image fallback must not run for unrelated yt-dlp errors')
      }
      await assert.rejects(
        downloadVideoMedia({ url: IG_IMAGE_URL, downloadDir: dir, deps }),
        (error) => {
          assert.ok(error.message.includes(probeError.split('\n')[0].slice(0, 40)), `original error must surface: ${error.message}`)
          return true
        },
      )
      assert.equal(calls.images.length, 0, `no image fallback for: ${probeError}`)
      assert.equal(calls.download.length, 0)
    })
  }
})

test('audioOnly on an image-only post still reports honestly instead of downloading images', async () => {
  await withTempDir(async (dir) => {
    const calls = freshCalls()
    await assert.rejects(
      downloadVideoMedia({ url: IG_IMAGE_URL, downloadDir: dir, audioOnly: true, deps: imageFallbackDeps(dir, calls) }),
      /没有音频可下载/u,
    )
    assert.equal(calls.images.length, 0)
    assert.equal(calls.download.length, 0)
  })
})

/* ------------------------------------------ regression guards: other routes */

test('X image posts still go straight to downloadSocialImages without any yt-dlp call', async () => {
  await withTempDir(async (dir) => {
    const calls = freshCalls()
    const deps = imageFallbackDeps(dir, calls, { classify: 'x-image', fetchImpl: xImageFetch() })
    deps.ytDlpJson = async () => {
      throw new Error('yt-dlp pre-probe must not run for a classified X image post')
    }
    const result = await downloadVideoMedia({ url: X_STATUS_URL, downloadDir: dir, deps })
    assert.equal(calls.probe.length, 0)
    assert.equal(calls.download.length, 0)
    assert.equal(calls.images.length, 1)
    assert.equal(result.platform, 'x')
    assert.equal(result.imageCount, 1)
    assert.equal(result.author, 'NASA')
    await assertJpegFile(result.files[0])
  })
})

test('IG video posts still use the yt-dlp video path (no image fallback)', async () => {
  await withTempDir(async (dir) => {
    const calls = freshCalls()
    const deps = imageFallbackDeps(dir, calls, { classify: 'video' })
    deps.ytDlpJson = async (url, opts) => {
      calls.probe.push({ url, opts })
      return {
        formats: [{ url: 'https://scontent.cdninstagram.com/v.mp4', width: 1080, height: 1920, vcodec: 'vp09' }],
        title: 'Real reel',
        uploader: 'someuser',
      }
    }
    deps.downloadMediaWithYtDlp = async (url, opts) => {
      calls.download.push({ url, opts })
      return { path: join(dir, 'reel.mp4'), fileName: 'reel.mp4', bytes: 123456, directory: dir, quality: opts.quality, audioOnly: false }
    }
    deps.downloadSocialImages = async () => {
      calls.images.push({})
      throw new Error('image fallback must not run for a real IG video')
    }
    const result = await downloadVideoMedia({ url: IG_REEL_URL, downloadDir: dir, deps })
    assert.equal(calls.probe.length, 1)
    assert.equal(calls.download.length, 1)
    assert.equal(calls.images.length, 0)
    assert.equal(result.platform, 'instagram')
    assert.equal(result.title, 'Real reel')
    assert.equal(result.author, 'someuser')
    assert.equal(result.imageCount, undefined, 'video results must not look like image results')
    assert.equal(result.fileName, 'reel.mp4')
  })
})
