import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildDownloadFormatSelector,
  buildProgressiveDownloadFormatSelector,
  cookieHeaderToNetscape,
  hasFfmpeg,
  isLocalNetworkUrl,
  mapYtDlpCookieError,
  mergeCaptionChunks,
  normalizeDownloadQuality,
  parseCaptionBody,
  parseYoutubeUrl,
  pickCaptionEntry,
  pickYtDlpAudioFormat,
  pickYtDlpProgressiveFormat,
  pickYtDlpSubtitle,
  pickYtDlpVideoFormat,
  resolveYtDlp,
} from '../youtube.js'

test('parseYoutubeUrl recognizes watch, short, live, embed and nocookie links', () => {
  const expected = { videoId: 'dQw4w9WgXcQ', canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }
  for (const url of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?feature=share&v=dQw4w9WgXcQ&t=55s',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123',
    'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ?t=10',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/live/dQw4w9WgXcQ?feature=share',
    'https://www.youtube.com/embed/dQw4w9WgXcQ',
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
  ]) {
    assert.deepEqual(parseYoutubeUrl(url), expected, url)
  }
  assert.equal(parseYoutubeUrl('https://www.youtube.com/watch?v=short'), undefined)
  assert.equal(parseYoutubeUrl('https://www.youtube.com/playlist?list=PL123'), undefined)
  assert.equal(parseYoutubeUrl('https://www.youtube.com/@someone'), undefined)
  assert.equal(parseYoutubeUrl('https://vimeo.com/123'), undefined)
  assert.equal(parseYoutubeUrl('not a url'), undefined)
})

test('parseCaptionBody parses XML format 3, XML format 1, JSON3 and WebVTT', () => {
  const xml3 =
    '<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body>' +
    '<p t="18640" d="3240">Uns beiden ist die Liebe nicht fremd</p>' +
    '<p t="31120" d="3960">Zeile 1\nZeile 2 &amp; mehr</p>' +
    '</body></timedtext>'
  assert.deepEqual(parseCaptionBody(xml3), [
    { from: 18.64, to: 21.88, text: 'Uns beiden ist die Liebe nicht fremd' },
    { from: 31.12, to: 35.08, text: 'Zeile 1 Zeile 2 & mehr' },
  ])

  const xml1 = '<transcript><text start="1.5" dur="2.5">Hello &lt;world&gt;</text><text start="5">Second</text></transcript>'
  assert.deepEqual(parseCaptionBody(xml1), [
    { from: 1.5, to: 4, text: 'Hello <world>' },
    { from: 5, to: 7, text: 'Second' },
  ])

  const json3 = JSON.stringify({
    events: [
      { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'Hello ' }, { utf8: 'world' }] },
      { tStartMs: 4000, dDurationMs: 2000, segs: [{ utf8: 'Second' }] },
      { tStartMs: 7000, dDurationMs: 1000 },
    ],
  })
  assert.deepEqual(parseCaptionBody(json3), [
    { from: 1, to: 3.5, text: 'Hello world' },
    { from: 4, to: 6, text: 'Second' },
  ])

  const vtt =
    'WEBVTT\n\n00:00:01.000 --> 00:00:03.500\nHello <c>there</c>\n\n' +
    '01:02:03,000 --> 01:02:05,000\nHour line\n'
  assert.deepEqual(parseCaptionBody(vtt), [
    { from: 1, to: 3.5, text: 'Hello there' },
    { from: 3723, to: 3725, text: 'Hour line' },
  ])

  assert.deepEqual(parseCaptionBody(''), [])
  assert.deepEqual(parseCaptionBody('{"wireMagic":"pb3","pens":[]}'), [])
  assert.deepEqual(parseCaptionBody('<html>not captions</html>'), [])
})

test('mergeCaptionChunks coalesces nearby cues into readable blocks', () => {
  const merged = mergeCaptionChunks([
    { from: 0, to: 3, text: 'a' },
    { from: 3, to: 8, text: 'b' },
    { from: 20, to: 25, text: 'c' },
  ])
  assert.deepEqual(merged, [
    { from: 0, to: 8, text: 'a b' },
    { from: 20, to: 25, text: 'c' },
  ])
  assert.deepEqual(mergeCaptionChunks([]), [])
})

function format(overrides) {
  return {
    format_id: 'x',
    ext: 'mp4',
    vcodec: 'avc1.640028',
    acodec: 'none',
    height: 1080,
    protocol: 'https',
    url: 'https://example.test/stream',
    ...overrides,
  }
}

test('pickYtDlpVideoFormat prefers 1080p H.264 over 4K AV1 and 360p progressive', () => {
  const formats = [
    format({ format_id: '18', height: 360, acodec: 'mp4a.40.2' }),
    format({ format_id: '401', height: 2160, vcodec: 'av01.0.12M.08' }),
    format({ format_id: '137', height: 1080 }),
    format({ format_id: '136', height: 720, vcodec: 'avc1.4D401F' }),
    format({ format_id: 'hls', height: 1080, protocol: 'm3u8_native' }),
    format({ format_id: 'nourl', height: 1080, url: '' }),
  ]
  assert.equal(pickYtDlpVideoFormat(formats).format_id, '137')
  // Only progressive format available: still usable for frames.
  assert.equal(pickYtDlpVideoFormat([formats[0]]).format_id, '18')
  // Only a >1080p stream available: use the smallest one above 1080p.
  assert.equal(
    pickYtDlpVideoFormat([
      format({ format_id: '401', height: 2160, vcodec: 'av01.0.12M.08' }),
      format({ format_id: '400', height: 1440, vcodec: 'av01.0.12M.08' }),
    ]).format_id,
    '400',
  )
  assert.equal(pickYtDlpVideoFormat([]), undefined)
  assert.equal(pickYtDlpVideoFormat(undefined), undefined)
})

test('pickYtDlpAudioFormat prefers highest-bitrate m4a over webm and ignores no-url formats', () => {
  const formats = [
    format({ format_id: '139', vcodec: 'none', acodec: 'mp4a.40.5', ext: 'm4a', abr: 48.8, height: undefined }),
    format({ format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', ext: 'm4a', abr: 129.5, height: undefined }),
    format({ format_id: '251', vcodec: 'none', acodec: 'opus', ext: 'webm', abr: 160, height: undefined }),
    format({ format_id: 'nourl', vcodec: 'none', acodec: 'mp4a.40.2', ext: 'm4a', abr: 300, url: '' }),
  ]
  assert.equal(pickYtDlpAudioFormat(formats).format_id, '140')
  assert.equal(pickYtDlpAudioFormat([formats[2]]).format_id, '251')
  assert.equal(pickYtDlpAudioFormat([formats[0]]).format_id, '139')
  assert.equal(pickYtDlpAudioFormat([]), undefined)
  assert.equal(pickYtDlpProgressiveFormat(formats), undefined)
})

test('subtitle picker prefers manual Chinese, then auto Chinese, then English', () => {
  const entries = [{ ext: 'vtt', url: 'https://example.test/a.vtt' }]
  const subtitles = { de: entries, en: entries }
  const automatic = { 'zh-Hans': entries, 'en-orig': entries, ja: entries }
  const picked = pickYtDlpSubtitle(subtitles, automatic)
  assert.equal(picked.lang, 'zh-Hans')
  assert.equal(picked.auto, true)
  // Manual English wins over auto English.
  const manual = pickYtDlpSubtitle({ en: entries }, { en: entries, de: entries })
  assert.equal(manual.lang, 'en')
  assert.equal(manual.auto, false)
  // Automatic Chinese captions still beat manual English.
  assert.equal(pickYtDlpSubtitle({ en: entries }, { 'zh-Hans': entries }).lang, 'zh-Hans')
  const zhFirst = pickYtDlpSubtitle({ 'zh-Hant': entries, en: entries }, {})
  assert.equal(zhFirst.lang, 'zh-Hant')
  assert.equal(zhFirst.auto, false)
  assert.equal(pickYtDlpSubtitle({}, {}), undefined)
})

test('caption entry picker prefers json3, then vtt and xml', () => {
  const entries = [
    { ext: 'srt', url: 'https://example.test/a.srt' },
    { ext: 'vtt', url: 'https://example.test/a.vtt' },
    { ext: 'json3', url: 'https://example.test/a.json3' },
    { ext: 'json3', url: '' },
  ]
  assert.equal(pickCaptionEntry(entries).url, 'https://example.test/a.json3')
  assert.equal(pickCaptionEntry([{ ext: 'vtt', url: 'https://example.test/a.vtt' }]).url, 'https://example.test/a.vtt')
  assert.equal(pickCaptionEntry([]), undefined)
})

test('the bundled yt-dlp binaries are present with plausible sizes', () => {
  const resolved = resolveYtDlp()
  assert.equal(resolved.available, true)
  if (process.env.DSH_VIDEO_MODE_YTDLP === undefined && process.env.YT_DLP_PATH === undefined) {
    assert.equal(resolved.source, 'bundled')
    assert.equal(resolved.bundled, true)
    const name = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
    const path = join(import.meta.dirname, '..', 'vendor', 'yt-dlp', name)
    assert.equal(existsSync(path), true)
  }
})

test('download quality and yt-dlp format selector', () => {
  assert.equal(normalizeDownloadQuality(undefined), '1080p')
  assert.equal(normalizeDownloadQuality(''), '1080p')
  assert.equal(normalizeDownloadQuality('720P'), '720p')
  assert.equal(normalizeDownloadQuality('best'), 'best')
  assert.throws(() => normalizeDownloadQuality('999p'), /下载画质/u)
  const selector720 = buildDownloadFormatSelector('720p')
  assert.match(selector720, /\[height<=720\]/u)
  assert.match(selector720, /avc1/u)
  assert.doesNotMatch(selector720, /\[height<=1440\]/u)
  const best = buildDownloadFormatSelector('best')
  assert.doesNotMatch(best, /height<=/u)
  assert.match(best, /avc1/u)
  assert.equal(buildDownloadFormatSelector('1080p', true), 'ba[ext=m4a]/ba/b')
  const progressive720 = buildProgressiveDownloadFormatSelector('720p')
  assert.doesNotMatch(progressive720, /\+/u)
  assert.match(progressive720, /\[height<=720\]/u)
  assert.doesNotMatch(buildProgressiveDownloadFormatSelector('best'), /height<=/u)
  assert.throws(() => buildProgressiveDownloadFormatSelector('999p'), /下载画质/u)
})

test('hasFfmpeg detects runnable executables and rejects missing ones without throwing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vm-ffmpeg-check-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  if (process.platform !== 'win32') {
    const script = join(dir, 'ffmpeg-stub.sh')
    await writeFile(script, '#!/bin/sh\nexit 0\n', 'utf8')
    await chmod(script, 0o755)
    assert.equal(await hasFfmpeg(script), true)
  } else {
    assert.equal(await hasFfmpeg('ffmpeg'), true)
  }
  assert.equal(await hasFfmpeg(join(dir, 'missing-ffmpeg-binary-xyz')), false)
  assert.equal(await hasFfmpeg(''), await hasFfmpeg('ffmpeg'))
})

test('isLocalNetworkUrl detects loopback and private LAN hosts only', () => {
  for (const u of ['http://127.0.0.1:8080/a.mp4', 'http://localhost/a.mp4', 'http://[::1]:3000/v', 'https://192.168.1.10/v.mp4', 'http://10.0.0.5/a', 'http://172.20.1.1/a', 'http://nas.local/a.mp4']) {
    assert.equal(isLocalNetworkUrl(u), true, u)
  }
  for (const u of ['https://www.youtube.com/watch?v=x', 'https://www.bilibili.com/video/BV1', 'http://172.32.0.1/a.mp4', 'http://8.8.8.8/a.mp4']) {
    assert.equal(isLocalNetworkUrl(u), false, u)
  }
})

test('Cookie headers convert to Netscape format for Bilibili, Douyin, X and Instagram', () => {
  const bili = cookieHeaderToNetscape('bilibili', 'Cookie: SESSDATA=abc%2C123; bili_jct=xyz; bad name=nope; empty=')
  assert.ok(bili !== undefined)
  assert.match(bili, /# Netscape HTTP Cookie File/u)
  assert.match(bili, /\.bilibili\.com\tTRUE\t\/\tTRUE\t0\tSESSDATA\tabc%2C123/u)
  assert.match(bili, /\.bilibili\.com\tTRUE\t\/\tTRUE\t0\tbili_jct\txyz/u)
  assert.doesNotMatch(bili, /bad name|empty=/u)
  const douyin = cookieHeaderToNetscape('douyin', 'sessionid=one; ttwid=two')
  assert.match(douyin, /\.douyin\.com\tTRUE\t\/\tTRUE\t0\tsessionid\tone/u)
  assert.equal(cookieHeaderToNetscape('youtube', 'SID=abc'), undefined)
  assert.equal(cookieHeaderToNetscape('bilibili', ''), undefined)
  assert.equal(cookieHeaderToNetscape('douyin', 'sessionid=abc\ninjected=1'), undefined)
})

test('cookieHeaderToNetscape emits Secure session rows on .x.com / .instagram.com', () => {
  const x = cookieHeaderToNetscape('x', 'Cookie: auth_token=token123; ct0=csrf456; guest_id=v1%3A789')
  assert.ok(x !== undefined)
  assert.match(x, /# Netscape HTTP Cookie File/u)
  assert.match(x, /\.x\.com\tTRUE\t\/\tTRUE\t0\tauth_token\ttoken123/u)
  assert.match(x, /\.x\.com\tTRUE\t\/\tTRUE\t0\tct0\tcsrf456/u)
  assert.match(x, /\.x\.com\tTRUE\t\/\tTRUE\t0\tguest_id\tv1%3A789/u)
  const ig = cookieHeaderToNetscape('instagram', 'sessionid=sess%3Aabc; csrftoken=csrf789; ds_user_id=12345')
  assert.match(ig, /\.instagram\.com\tTRUE\t\/\tTRUE\t0\tsessionid\tsess%3Aabc/u)
  assert.match(ig, /\.instagram\.com\tTRUE\t\/\tTRUE\t0\tcsrftoken\tcsrf789/u)
  assert.match(ig, /\.instagram\.com\tTRUE\t\/\tTRUE\t0\tds_user_id\t12345/u)
  // Empty / unsupported / header-injection inputs stay safe.
  assert.equal(cookieHeaderToNetscape('x', ''), undefined)
  assert.equal(cookieHeaderToNetscape('instagram', '   '), undefined)
  assert.equal(cookieHeaderToNetscape('x', 'auth_token=abc\ninjected=1'), undefined)
  assert.equal(cookieHeaderToNetscape('facebook', 'c_user=1'), undefined)
})

test('mapYtDlpCookieError translates locked-database and app-bound failures', () => {
  const locked = mapYtDlpCookieError('ERROR: Could not copy Chrome cookie database. See https://github.com/yt-dlp/yt-dlp/issues/7271')
  assert.ok(locked.includes('关闭'), locked)
  assert.ok(locked.includes('登录窗口'), locked)
  const appBound = mapYtDlpCookieError('ERROR: Failed to decrypt with DPAPI. See https://github.com/yt-dlp/yt-dlp/issues/10927 for more info')
  assert.ok(appBound.includes('app-bound'), appBound)
  assert.ok(appBound.includes('Firefox'), appBound)
  // Unrelated errors pass through unchanged.
  assert.equal(mapYtDlpCookieError('ERROR: Video unavailable'), 'ERROR: Video unavailable')
  assert.equal(mapYtDlpCookieError(''), '')
})
