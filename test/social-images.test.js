/**
 * Offline tests for social-images.js (X / Instagram image downloads).
 *
 * All network is injected through fetchImpl; nothing here touches the real
 * network. Real probe samples (2027-01-01, proxy 127.0.0.1:7897, anonymous)
 * live in test/fixtures/ — see fixtures/REPORT-proxy.md for provenance:
 * - x-image-ssr.html: real crawler-UA SSR page of x.com/NASA/status/1914819121499226586
 * - x-video-dump.json: real yt-dlp --dump-json of an X video tweet
 * - ig-formats.txt / x-photo-error.txt / ig-image-error.txt: real yt-dlp logs
 * The one optional live test at the bottom only runs when a proxy is detected
 * AND DSH_VIDEO_MODE_LIVE_TEST=1; otherwise it is skipped.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  detectSocialPlatform,
  isSocialImagePost,
  downloadSocialImages,
  parseXSocialPage,
  parseSocialCookieHeader,
  sanitizeSocialFileName,
  SOCIAL_PROXY_REQUIRED_MESSAGE,
} from '../social-images.js'
import { mapSocialQualityForOrientation } from '../video-download.js'
import { resolveYoutubeProxy } from '../youtube.js'

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures')
const realSsrHtml = await readFile(join(FIXTURES, 'x-image-ssr.html'), 'utf8')
const realVideoDump = JSON.parse((await readFile(join(FIXTURES, 'x-video-dump.json'), 'utf8')).replace(/^\uFEFF/u, ''))

const NASA_STATUS = 'https://x.com/NASA/status/1914819121499226586'
const NASA_MEDIA_ID = 'GpLN1ScXQAAL-FG'

// Real 302 targets observed through the proxy on 2027-01-01: feed image posts
// get a FEED/e35 transform, video reels get a CLIPS/e15 cover transform.
const IG_FEED_LOCATION =
  'https://scontent.cdninstagram.com/v/t51.75761-15/500023310_18524903224049152_8548455791130151004_n.jpg?stp=dst-jpg_e35_s1080x1080_sh2.08_tt6&_nc_cat=110&efg=eyJlZmdfdGFnIjoiRkVFRC5iZXN0X2ltYWdlX3VybGdlbi5DMyJ9&oh=abc&oe=6B3D7C77'
const IG_CLIPS_LOCATION =
  'https://scontent.cdninstagram.com/v/t51.75761-15/509910917_18506276947027871_8927624786347382890_n.jpg?stp=dst-jpg_e15_tt6&_nc_cat=105&efg=eyJlZmdfdGFnIjoiQ0xJUFMuYmVzdF9pbWFnZV91cmxnZW4uQzMifQ%3D%3D&oh=def&oe=6B3D8DDD'

/** Minimal but valid-looking JPEG buffer (magic + payload + EOI). */
function fakeJpeg(size = 4096) {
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

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-social-images-test-'))
  try {
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/* ------------------------------------------------------------ platform detect */

test('detectSocialPlatform recognizes X status/shortener and Instagram p/reel links', () => {
  assert.equal(detectSocialPlatform(NASA_STATUS), 'x')
  assert.equal(detectSocialPlatform(`${NASA_STATUS}/photo/1`), 'x')
  assert.equal(detectSocialPlatform('https://twitter.com/astro_Pettit/status/1876154709519806543/video/1'), 'x')
  assert.equal(detectSocialPlatform('https://mobile.twitter.com/NASA/status/1914819121499226586'), 'x')
  assert.equal(detectSocialPlatform('https://x.com/i/status/1914819121499226586'), 'x')
  assert.equal(detectSocialPlatform('https://pic.twitter.com/leUufKFnBB'), 'x')
  assert.equal(detectSocialPlatform('https://t.co/3HXJGt51DE'), 'x')
  assert.equal(detectSocialPlatform('https://www.instagram.com/p/DJ7Gw5eTuWN/'), 'instagram')
  assert.equal(detectSocialPlatform('https://www.instagram.com/reel/DLUHNmfMksD/'), 'instagram')
  assert.equal(detectSocialPlatform('https://instagram.com/reels/DRclQBeieFN'), 'instagram')
})

test('detectSocialPlatform rejects profiles, other platforms and malformed input', () => {
  assert.equal(detectSocialPlatform('https://x.com/NASA'), null)
  assert.equal(detectSocialPlatform('https://www.instagram.com/nasa/'), null)
  assert.equal(detectSocialPlatform('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), null)
  assert.equal(detectSocialPlatform('https://www.bilibili.com/video/BV1xx411c7mD'), null)
  assert.equal(detectSocialPlatform('https://pbs.twimg.com/media/GpLN1ScXQAAL-FG?format=jpg&name=orig'), null)
  assert.equal(detectSocialPlatform('https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/a.mp4'), null)
  assert.equal(detectSocialPlatform('not a url'), null)
  assert.equal(detectSocialPlatform(''), null)
  assert.equal(detectSocialPlatform(null), null)
  assert.equal(detectSocialPlatform('file:///C:/video.mp4'), null)
})

/* ---------------------------------------------------------------- X SSR parse */

test('parseXSocialPage extracts og:image/pbs media, author, title and canonical from the real fixture', () => {
  const parsed = parseXSocialPage(realSsrHtml)
  assert.deepEqual(parsed.mediaIds, [NASA_MEDIA_ID])
  assert.equal(parsed.hasVideo, false, 'dns-prefetch of video.twimg.com must not count as a video')
  assert.equal(parsed.author, 'NASA')
  assert.ok(parsed.title.includes('EZIE does it!'), `title was: ${parsed.title}`)
  assert.ok(parsed.title.includes("Earth's"), 'HTML entities (&#x27;) must be decoded')
  assert.equal(parsed.canonicalUrl, NASA_STATUS)
})

test('parseXSocialPage dedupes multi-image pbs URLs and keeps first-appearance order', () => {
  // Derived from the real sample: repeat the first media id and add a second
  // one the way multi-photo SSR pages carry additional og:image/srcset URLs.
  const multiHtml = realSsrHtml.replace(
    '</head>',
    `<meta property="og:image" content="https://pbs.twimg.com/media/${NASA_MEDIA_ID}?format=jpg&amp;name=orig"/>` +
      '<meta property="og:image" content="https://pbs.twimg.com/media/SecondMediaId00?format=jpg&amp;name=large"/>' +
      `<link rel="preload" as="image" imageSrcSet="https://pbs.twimg.com/media/${NASA_MEDIA_ID}?format=jpg&amp;name=small 680w, https://pbs.twimg.com/media/SecondMediaId00?format=jpg&amp;name=medium 1200w"/>` +
      '</head>',
  )
  const parsed = parseXSocialPage(multiHtml)
  assert.deepEqual(parsed.mediaIds, [NASA_MEDIA_ID, 'SecondMediaId00'])
})

test('parseXSocialPage detects real video paths and og:video, ignores profile pictures', () => {
  const videoHtml = realSsrHtml.replace(
    '</head>',
    '<meta property="og:video" content="https://video.twimg.com/ext_tw_video/1876154035683606528/pu/vid/avc1/980x720/a.mp4"/>' +
      '<meta property="og:image" content="https://pbs.twimg.com/profile_images/123/avatar.jpg"/>' +
      '</head>',
  )
  const parsed = parseXSocialPage(videoHtml)
  assert.equal(parsed.hasVideo, true)
  assert.deepEqual(parsed.mediaIds, [NASA_MEDIA_ID], 'profile_images must not be collected as tweet media')
})

/* ------------------------------------------------------------- classification */

test('isSocialImagePost answers from URL shape without any request', async () => {
  const fetchImpl = fakeFetch(() => {
    throw new Error('no request expected')
  })
  assert.equal(await isSocialImagePost(`${NASA_STATUS}/photo/1`, { fetchImpl, proxy: '' }), 'x-image')
  assert.equal(await isSocialImagePost('https://x.com/NASA/status/123/video/1', { fetchImpl, proxy: '' }), 'video')
  assert.equal(await isSocialImagePost('https://www.instagram.com/reel/DLUHNmfMksD/', { fetchImpl, proxy: '' }), 'video')
  assert.equal(await isSocialImagePost('https://www.youtube.com/watch?v=x', { fetchImpl, proxy: '' }), 'unknown')
  assert.equal(fetchImpl.calls.length, 0)
})

test('isSocialImagePost classifies a bare X status via one crawler-UA SSR fetch', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.startsWith('https://x.com/NASA/status/')) return { body: realSsrHtml }
    return undefined
  })
  assert.equal(await isSocialImagePost(NASA_STATUS, { fetchImpl, proxy: 'http://127.0.0.1:9' }), 'x-image')
  assert.equal(fetchImpl.calls.length, 1)
  assert.equal(fetchImpl.calls[0].init.headers['user-agent'], 'Twitterbot/1.0')
})

test('isSocialImagePost classifies X video SSR and t.co shorteners', async () => {
  const videoHtml = realSsrHtml.replace(
    '</head>',
    '<meta property="og:video" content="https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x1280/a.mp4"/></head>',
  )
  const videoFetch = fakeFetch((url) => (url.startsWith('https://x.com/') ? { body: videoHtml } : undefined))
  assert.equal(await isSocialImagePost('https://x.com/astro_Pettit/status/1876154709519806543', { fetchImpl: videoFetch, proxy: 'http://127.0.0.1:9' }), 'video')

  const shortFetch = fakeFetch((url) => {
    if (url.startsWith('https://t.co/')) return { status: 301, headers: { location: `${NASA_STATUS}/photo/1` } }
    if (url.startsWith('https://x.com/NASA/status/')) return { body: realSsrHtml }
    return undefined
  })
  assert.equal(await isSocialImagePost('https://t.co/mWHTK7MNn6', { fetchImpl: shortFetch, proxy: 'http://127.0.0.1:9' }), 'x-image')
  assert.equal(shortFetch.calls[0].init.headers['user-agent'], 'Twitterbot/1.0')
})

test('isSocialImagePost distinguishes IG feed images from video covers via the /media 302', async () => {
  const route = (location) =>
    fakeFetch((url) => {
      if (url.includes('/media/?size=l')) return { status: 302, headers: { location } }
      return undefined
    })
  assert.equal(
    await isSocialImagePost('https://www.instagram.com/p/DJ7Gw5eTuWN/', { fetchImpl: route(IG_FEED_LOCATION), proxy: 'http://127.0.0.1:9' }),
    'instagram-image',
  )
  assert.equal(
    await isSocialImagePost('https://www.instagram.com/p/DLUHNmfMksD/', { fetchImpl: route(IG_CLIPS_LOCATION), proxy: 'http://127.0.0.1:9' }),
    'video',
  )
  // Without the efg tag the stp transform still discriminates (e15 vs e35).
  const noEfgFeed = IG_FEED_LOCATION.replace(/&efg=[^&]+/u, '')
  const noEfgClips = IG_CLIPS_LOCATION.replace(/&efg=[^&]+/u, '')
  assert.equal(
    await isSocialImagePost('https://www.instagram.com/p/DJ7Gw5eTuWN/', { fetchImpl: route(noEfgFeed), proxy: 'http://127.0.0.1:9' }),
    'instagram-image',
  )
  assert.equal(
    await isSocialImagePost('https://www.instagram.com/p/DLUHNmfMksD/', { fetchImpl: route(noEfgClips), proxy: 'http://127.0.0.1:9' }),
    'video',
  )
  const notFound = fakeFetch((url) => (url.includes('/media/') ? { status: 404 } : undefined))
  assert.equal(
    await isSocialImagePost('https://www.instagram.com/p/DJ7Gw5eTuWN/', { fetchImpl: notFound, proxy: 'http://127.0.0.1:9' }),
    'unknown',
  )
})

test('isSocialImagePost stays unknown without a proxy instead of probing the network', async () => {
  assert.equal(await isSocialImagePost(NASA_STATUS, { proxy: '' }), 'unknown')
  assert.equal(await isSocialImagePost('https://www.instagram.com/p/DJ7Gw5eTuWN/', { proxy: '' }), 'unknown')
  assert.equal(await isSocialImagePost('https://www.instagram.com/reel/DLUHNmfMksD/', { proxy: '' }), 'video')
})

/* --------------------------------------------------------------- X downloads */

test('downloadSocialImages downloads every unique X media at name=orig without Referer', async () => {
  await withTempDir(async (dir) => {
    const multiHtml = realSsrHtml.replace(
      '</head>',
      `<meta property="og:image" content="https://pbs.twimg.com/media/${NASA_MEDIA_ID}?format=jpg&amp;name=orig"/>` +
        '<meta property="og:image" content="https://pbs.twimg.com/media/SecondMediaId00?format=jpg&amp;name=large"/></head>',
    )
    const fetchImpl = fakeFetch((url) => {
      if (url.startsWith('https://x.com/NASA/status/')) return { body: multiHtml }
      if (url.startsWith('https://pbs.twimg.com/media/')) {
        return { headers: { 'content-type': 'image/jpeg' }, body: fakeJpeg() }
      }
      return undefined
    })
    const result = await downloadSocialImages(NASA_STATUS, {
      downloadDir: dir,
      proxy: 'http://127.0.0.1:9',
      fetchImpl,
      quality: '360p', // images are always original quality regardless of tier
    })
    assert.equal(result.platform, 'x')
    assert.equal(result.author, 'NASA')
    assert.ok(result.title.includes('EZIE does it!'))
    assert.equal(result.files.length, 2)
    assert.ok(result.notes.some((note) => note.includes('orig')))
    assert.ok(result.notes.some((note) => note.includes('多图')))

    const pageCall = fetchImpl.calls.find((call) => call.url.startsWith('https://x.com/'))
    assert.equal(pageCall.init.headers['user-agent'], 'Twitterbot/1.0')
    const pbsCalls = fetchImpl.calls.filter((call) => call.url.startsWith('https://pbs.twimg.com/'))
    assert.deepEqual(
      pbsCalls.map((call) => call.url),
      [
        `https://pbs.twimg.com/media/${NASA_MEDIA_ID}?format=jpg&name=orig`,
        'https://pbs.twimg.com/media/SecondMediaId00?format=jpg&name=orig',
      ],
    )
    for (const call of pbsCalls) {
      assert.equal(call.init.headers.referer, undefined, 'pbs originals need no Referer')
    }
    for (const file of result.files) {
      assert.ok(existsSync(file))
      const info = await stat(file)
      assert.ok(info.size > 1000)
      assert.ok(file.endsWith('.jpg'))
    }
    assert.ok(result.files[0].includes(`NASA-1914819121499226586-${NASA_MEDIA_ID}`))
  })
})

test('downloadSocialImages X: single image, idempotent re-download and collision suffix', async () => {
  await withTempDir(async (dir) => {
    const fetchImpl = fakeFetch((url) => {
      if (url.startsWith('https://x.com/')) return { body: realSsrHtml }
      if (url.startsWith('https://pbs.twimg.com/')) return { headers: { 'content-type': 'image/jpeg' }, body: fakeJpeg() }
      return undefined
    })
    const first = await downloadSocialImages(NASA_STATUS, { downloadDir: dir, proxy: 'http://127.0.0.1:9', fetchImpl })
    assert.equal(first.files.length, 1)
    assert.equal(first.files[0], join(dir, `NASA-1914819121499226586-${NASA_MEDIA_ID}.jpg`))

    // Same content already on disk → reused, not duplicated.
    const again = await downloadSocialImages(NASA_STATUS, { downloadDir: dir, proxy: 'http://127.0.0.1:9', fetchImpl })
    assert.equal(again.files[0], first.files[0])

    // A different file already owns the name → suffix -1.
    await writeFile(first.files[0], Buffer.alloc(32, 1))
    const third = await downloadSocialImages(NASA_STATUS, { downloadDir: dir, proxy: 'http://127.0.0.1:9', fetchImpl })
    assert.ok(third.files[0].endsWith(`${NASA_MEDIA_ID}-1.jpg`), third.files[0])
  })
})

test('downloadSocialImages X: text-only post and non-image responses fail honestly', async () => {
  await withTempDir(async (dir) => {
    const textOnly = '<html><head><title>NASA on X: "just words"</title><meta property="og:title" content="NASA (@NASA) on X"/></head><body></body></html>'
    const noMedia = fakeFetch((url) => (url.startsWith('https://x.com/') ? { body: textOnly } : undefined))
    await assert.rejects(
      downloadSocialImages(NASA_STATUS, { downloadDir: dir, proxy: 'http://127.0.0.1:9', fetchImpl: noMedia }),
      /没有在该 X 帖子/,
    )
    const htmlInsteadOfImage = fakeFetch((url) => {
      if (url.startsWith('https://x.com/')) return { body: realSsrHtml }
      return { headers: { 'content-type': 'text/html' }, body: '<html>blocked</html>' }
    })
    await assert.rejects(
      downloadSocialImages(NASA_STATUS, { downloadDir: dir, proxy: 'http://127.0.0.1:9', fetchImpl: htmlInsteadOfImage }),
      /不是图片/,
    )
  })
})

/* -------------------------------------------------------------- IG downloads */

test('downloadSocialImages Instagram follows the /media 302 and notes the carousel limit', async () => {
  await withTempDir(async (dir) => {
    const fetchImpl = fakeFetch((url) => {
      if (url === 'https://www.instagram.com/p/DJ7Gw5eTuWN/media/?size=l') {
        return { status: 302, headers: { location: IG_FEED_LOCATION } }
      }
      if (url.startsWith('https://scontent.cdninstagram.com/')) {
        return { headers: { 'content-type': 'image/jpeg' }, body: fakeJpeg(8192) }
      }
      return undefined
    })
    const result = await downloadSocialImages('https://www.instagram.com/p/DJ7Gw5eTuWN/', {
      downloadDir: dir,
      proxy: 'http://127.0.0.1:9',
      fetchImpl,
    })
    assert.equal(result.platform, 'instagram')
    assert.deepEqual(result.files, [join(dir, 'instagram-DJ7Gw5eTuWN.jpg')])
    assert.ok(existsSync(result.files[0]))
    assert.ok(result.title.includes('DJ7Gw5eTuWN'))
    assert.ok(result.notes.some((note) => note.includes('轮播') && note.includes('首图')))
    assert.ok(result.notes.some((note) => note.includes('1080')))
    assert.equal(fetchImpl.calls.length, 2)
  })
})

test('downloadSocialImages Instagram: png extension, 404 and login-shell responses', async () => {
  await withTempDir(async (dir) => {
    const pngFetch = fakeFetch((url) => {
      if (url.includes('/media/?size=l')) return { status: 302, headers: { location: IG_FEED_LOCATION.replace(/\.jpg/u, '.png') } }
      return { headers: { 'content-type': 'image/png' }, body: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(2048)]) }
    })
    const png = await downloadSocialImages('https://www.instagram.com/p/DJ7Gw5eTuWN/', { downloadDir: dir, proxy: 'http://127.0.0.1:9', fetchImpl: pngFetch })
    assert.ok(png.files[0].endsWith('instagram-DJ7Gw5eTuWN.png'))

    const missing = fakeFetch(() => ({ status: 404 }))
    await assert.rejects(
      downloadSocialImages('https://www.instagram.com/p/DJ7Gw5eTuWN/', { downloadDir: dir, proxy: 'http://127.0.0.1:9', fetchImpl: missing }),
      /HTTP 404/,
    )
    const loginShell = fakeFetch(() => ({ headers: { 'content-type': 'text/html; charset=utf-8' }, body: '<html>login</html>' }))
    await assert.rejects(
      downloadSocialImages('https://www.instagram.com/p/DJ7Gw5eTuWN/', { downloadDir: dir, proxy: 'http://127.0.0.1:9', fetchImpl: loginShell }),
      /不是图片/,
    )
  })
})

/* ------------------------------------------------------- no-proxy error branch */

test('without a proxy X/IG downloads fail fast with the network-unreachable message, never login-required', async () => {
  await withTempDir(async (dir) => {
    for (const url of [NASA_STATUS, 'https://www.instagram.com/p/DJ7Gw5eTuWN/']) {
      await assert.rejects(
        downloadSocialImages(url, { downloadDir: dir, proxy: '' }),
        (error) => {
          assert.ok(error.message.includes('网络不可达'))
          assert.ok(error.message.includes('DSH_VIDEO_MODE_PROXY'))
          assert.ok(error.message.includes('系统代理'))
          assert.ok(!/需登录|需要登录/u.test(error.message), 'must not misreport a login requirement')
          return true
        },
      )
    }
    assert.ok(SOCIAL_PROXY_REQUIRED_MESSAGE.includes('网络不可达'))
  })
})

/* ----------------------------------------------------------- filename safety */

test('sanitizeSocialFileName strips forbidden characters, control chars and edge dots', () => {
  assert.equal(sanitizeSocialFileName('a<b>c:d"e/f\\g|h?i*j'), 'a_b_c_d_e_f_g_h_i_j')
  assert.equal(sanitizeSocialFileName('bad\u0000name\u001Fhere'), 'bad_name_here')
  assert.equal(sanitizeSocialFileName('  many   spaces  '), 'many spaces')
  assert.equal(sanitizeSocialFileName('...leading'), 'leading')
  assert.equal(sanitizeSocialFileName('trailing dots...'), 'trailing dots')
  assert.equal(sanitizeSocialFileName(''), 'image')
  assert.equal(sanitizeSocialFileName(null), 'image')
  assert.equal(sanitizeSocialFileName('x'.repeat(200)).length, 80)
  assert.equal(sanitizeSocialFileName('中文文件名 原图'), '中文文件名 原图')
})

/* ------------------------------------------- portrait-aware quality mapping */

test('mapSocialQualityForOrientation keeps landscape tiers and remaps portrait X/IG heights', () => {
  // Real X dump: landscape 980x720 max → tiers pass through unchanged.
  assert.equal(mapSocialQualityForOrientation(realVideoDump.formats, '1080p'), '1080p')
  assert.equal(mapSocialQualityForOrientation(realVideoDump.formats, '720p'), '720p')
  assert.equal(mapSocialQualityForOrientation(realVideoDump.formats, 'best'), 'best')

  // Portrait X ladder up to 4K (2160x3840), as measured in the probe.
  const portraitX = [320, 480, 720, 1080, 2160].map((w) => ({
    url: 'https://video.twimg.com/x.mp4',
    width: w,
    height: Math.round((w * 16) / 9),
    vcodec: 'avc1',
  }))
  assert.equal(mapSocialQualityForOrientation(portraitX, '360p'), '720p')
  assert.equal(mapSocialQualityForOrientation(portraitX, '720p'), '1440p')
  assert.equal(mapSocialQualityForOrientation(portraitX, '1080p'), '2160p')
  assert.equal(mapSocialQualityForOrientation(portraitX, '2160p'), 'best')
  assert.equal(mapSocialQualityForOrientation(portraitX, 'best'), 'best')

  // Portrait IG reel maxing at 1080x1920 (DASH vp9 + m4a, merged by yt-dlp).
  const portraitIg = [360, 480, 720, 1080].map((w) => ({
    url: 'https://scontent.cdninstagram.com/v.mp4',
    width: w,
    height: Math.round((w * 16) / 9),
    vcodec: 'vp09',
  }))
  assert.equal(mapSocialQualityForOrientation(portraitIg, '1080p'), 'best')
  assert.equal(mapSocialQualityForOrientation(portraitIg, '720p'), '1440p')
  assert.equal(mapSocialQualityForOrientation(portraitIg, '2160p'), 'best')

  // Landscape 1920x1080 and square content keep the naive height mapping.
  const landscape = [{ url: 'https://x.com/v.mp4', width: 1920, height: 1080, vcodec: 'avc1' }]
  assert.equal(mapSocialQualityForOrientation(landscape, '1080p'), '1080p')
  assert.equal(mapSocialQualityForOrientation([], '1080p'), '1080p')
  assert.equal(mapSocialQualityForOrientation(undefined, '720p'), '720p')
})

/* ------------------------------------------------- login-state (Cookie) path */

test('parseSocialCookieHeader parses pairs, strips the Cookie: prefix and skips invalid ones', () => {
  assert.deepEqual(parseSocialCookieHeader('Cookie: a=1; b=2'), { a: '1', b: '2' })
  assert.deepEqual(parseSocialCookieHeader('a=1; bad; =nope; c=3'), { a: '1', c: '3' })
  assert.deepEqual(parseSocialCookieHeader(''), {})
  assert.deepEqual(parseSocialCookieHeader(null), {})
  const collapsed = parseSocialCookieHeader('a=1\nb=2')
  assert.ok(!JSON.stringify(collapsed).includes('\n'), 'newlines must be stripped (header-injection safety)')
})

test('downloadSocialImages X attaches the stored Cookie to the page and original-image requests', async () => {
  await withTempDir(async (dir) => {
    const fetchImpl = fakeFetch((url) => {
      if (url.startsWith('https://x.com/')) return { body: realSsrHtml }
      if (url.startsWith('https://pbs.twimg.com/')) return { headers: { 'content-type': 'image/jpeg' }, body: fakeJpeg() }
      return undefined
    })
    const cookieHeader = 'auth_token=tok123; ct0=csrf456'
    const result = await downloadSocialImages(NASA_STATUS, {
      downloadDir: dir,
      proxy: 'http://127.0.0.1:9',
      fetchImpl,
      cookieHeader,
    })
    assert.equal(result.files.length, 1)
    // With a cookie, a real browser-UA attempt goes first and every request carries it.
    assert.equal(fetchImpl.calls[0].init.headers['user-agent'].startsWith('Mozilla/5.0'), true)
    for (const call of fetchImpl.calls) {
      assert.equal(call.init.headers.cookie, cookieHeader)
    }
    const pbsCall = fetchImpl.calls.find((call) => call.url.startsWith('https://pbs.twimg.com/'))
    assert.ok(pbsCall, 'original image must be fetched')
    assert.equal(pbsCall.init.headers.cookie, cookieHeader)
  })
})

test('downloadSocialImages X without a cookie stays anonymous (no Cookie header)', async () => {
  await withTempDir(async (dir) => {
    const fetchImpl = fakeFetch((url) => {
      if (url.startsWith('https://x.com/')) return { body: realSsrHtml }
      if (url.startsWith('https://pbs.twimg.com/')) return { headers: { 'content-type': 'image/jpeg' }, body: fakeJpeg() }
      return undefined
    })
    await downloadSocialImages(NASA_STATUS, { downloadDir: dir, proxy: 'http://127.0.0.1:9', fetchImpl })
    for (const call of fetchImpl.calls) {
      assert.equal(call.init.headers.cookie, undefined)
    }
    assert.equal(fetchImpl.calls[0].init.headers['user-agent'], 'Twitterbot/1.0')
  })
})

test('downloadSocialImages Instagram attaches Cookie and the x-csrftoken header from csrftoken', async () => {
  await withTempDir(async (dir) => {
    const fetchImpl = fakeFetch((url) => {
      if (url === 'https://www.instagram.com/p/DJ7Gw5eTuWN/media/?size=l') {
        return { status: 302, headers: { location: IG_FEED_LOCATION } }
      }
      if (url.startsWith('https://scontent.cdninstagram.com/')) {
        return { headers: { 'content-type': 'image/jpeg' }, body: fakeJpeg(8192) }
      }
      return undefined
    })
    const cookieHeader = 'sessionid=sess%3A1; csrftoken=csrf789; ds_user_id=12345'
    const result = await downloadSocialImages('https://www.instagram.com/p/DJ7Gw5eTuWN/', {
      downloadDir: dir,
      proxy: 'http://127.0.0.1:9',
      fetchImpl,
      cookieHeader,
    })
    assert.equal(result.files.length, 1)
    const mediaCall = fetchImpl.calls.find((call) => call.url.includes('/media/?size=l'))
    assert.equal(mediaCall.init.headers.cookie, cookieHeader)
    assert.equal(mediaCall.init.headers['x-csrftoken'], 'csrf789')
    assert.ok(result.notes.some((note) => note.includes('x-csrftoken')))
  })
})

test('isSocialImagePost IG probe carries the login cookie and x-csrftoken', async () => {
  const fetchImpl = fakeFetch((url) => {
    if (url.includes('/media/?size=l')) return { status: 302, headers: { location: IG_FEED_LOCATION } }
    return undefined
  })
  const kind = await isSocialImagePost('https://www.instagram.com/p/DJ7Gw5eTuWN/', {
    fetchImpl,
    proxy: 'http://127.0.0.1:9',
    cookieHeader: 'sessionid=s; csrftoken=csrfX',
  })
  assert.equal(kind, 'instagram-image')
  assert.equal(fetchImpl.calls[0].init.headers.cookie, 'sessionid=s; csrftoken=csrfX')
  assert.equal(fetchImpl.calls[0].init.headers['x-csrftoken'], 'csrfX')
})

/* ----------------------------------------------------------------- optional live */

const liveProxy = resolveYoutubeProxy()
const liveEnabled = process.env.DSH_VIDEO_MODE_LIVE_TEST === '1' && Boolean(liveProxy)
test(
  'live (optional): download the NASA X image original through the detected proxy',
  { skip: !liveEnabled ? 'set DSH_VIDEO_MODE_LIVE_TEST=1 with a working proxy to run' : false },
  async () => {
    await withTempDir(async (dir) => {
      const result = await downloadSocialImages(NASA_STATUS, { downloadDir: dir })
      assert.equal(result.platform, 'x')
      assert.ok(result.files.length >= 1)
      const head = await readFile(result.files[0])
      assert.equal(head[0], 0xff)
      assert.equal(head[1], 0xd8, 'must be a real JPEG original')
    })
  },
)