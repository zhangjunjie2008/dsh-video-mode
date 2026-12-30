import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { classifyMediaKind, findBrowserExecutable, rankMediaCandidates } from '../media-sniffer.js'

test('classifyMediaKind recognizes playlists, media files and skips segments/images/scripts', () => {
  assert.equal(classifyMediaKind({ url: 'https://cdn.example.com/master.m3u8?token=abc', mimeType: 'application/vnd.apple.mpegurl' }), 'hls')
  assert.equal(classifyMediaKind({ url: 'https://cdn.example.com/playlist?id=1', mimeType: 'application/x-mpegURL' }), 'hls')
  assert.equal(classifyMediaKind({ url: 'https://cdn.example.com/manifest.mpd', mimeType: '' }), 'dash')
  assert.equal(classifyMediaKind({ url: 'https://cdn.example.com/video.mp4', mimeType: 'video/mp4' }), 'video')
  assert.equal(classifyMediaKind({ url: 'https://cdn.example.com/sound.mp3', mimeType: '' }), 'audio')
  assert.equal(classifyMediaKind({ url: 'https://cdn.example.com/seg-001.ts' }), null)
  assert.equal(classifyMediaKind({ url: 'https://cdn.example.com/chunk-0.m4s' }), null)
  assert.equal(classifyMediaKind({ url: 'https://cdn.example.com/poster.jpg', mimeType: 'image/jpeg' }), null)
  assert.equal(classifyMediaKind({ url: 'https://cdn.example.com/app.js', mimeType: 'application/javascript' }), null)
  assert.equal(classifyMediaKind({ url: 'blob:https://example.com/1234' }), null)
})

test('rankMediaCandidates prefers HLS playlists and larger videos for video mode, audio streams for audioOnly', () => {
  const items = [
    { url: 'https://cdn.example.com/poster.jpg', mimeType: 'image/jpeg' },
    { url: 'https://cdn.example.com/seg-1.ts', mimeType: 'video/mp2t' },
    { url: 'https://cdn.example.com/low.mp4', mimeType: 'video/mp4', contentLength: 300000 },
    { url: 'https://cdn.example.com/high.mp4', mimeType: 'video/mp4', contentLength: 9000000 },
    { url: 'https://cdn.example.com/master.m3u8', mimeType: 'application/vnd.apple.mpegurl', contentLength: 1200 },
    { url: 'https://cdn.example.com/track.mp3', mimeType: 'audio/mpeg', contentLength: 500000 },
  ]
  const videoRank = rankMediaCandidates(items, { audioOnly: false })
  assert.equal(videoRank[0].kind, 'hls')
  assert.ok(videoRank.every((x) => x.kind !== 'segment'))
  assert.ok(!videoRank.some((x) => x.url.includes('poster.jpg')))
  const highIdx = videoRank.findIndex((x) => x.url.endsWith('high.mp4'))
  const lowIdx = videoRank.findIndex((x) => x.url.endsWith('low.mp4'))
  assert.ok(highIdx > -1 && lowIdx > -1 && highIdx < lowIdx, 'larger video should rank higher than smaller one')

  const audioRank = rankMediaCandidates(items, { audioOnly: true })
  assert.equal(audioRank[0].url, 'https://cdn.example.com/track.mp3')
})

test('findBrowserExecutable locates a real browser or returns undefined cleanly', () => {
  const found = findBrowserExecutable({ PATH: process.env.PATH || '' })
  assert.ok(found === undefined || existsSync(found), 'returned browser path must exist')
})
