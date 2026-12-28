import test from 'node:test'
import assert from 'node:assert/strict'
import { douyinPlaybackUrls } from '../watch-core.js'

test('Douyin playback URLs prefer H.264 and deduplicate fallback mirrors', () => {
  const urls = douyinPlaybackUrls({
    play_addr_h264: {
      url_list: ['https://cdn.example/h264-a.mp4', 'https://cdn.example/h264-a.mp4', 'https://cdn.example/h264-b.mp4'],
    },
    play_addr: {
      url_list: ['https://cdn.example/play-a.mp4', 'javascript:alert(1)', 'https://cdn.example/h264-a.mp4'],
    },
    download_addr: { url_list: ['https://cdn.example/download-a.mp4'] },
    bit_rate: [
      { play_addr: { url_list: ['https://cdn.example/rate-a.mp4'] } },
      { play_addr: { url_list: ['https://cdn.example/rate-a.mp4', 'data:video/mp4;base64,AAAA'] } },
    ],
  })
  assert.deepEqual(urls, [
    'https://cdn.example/h264-a.mp4',
    'https://cdn.example/h264-b.mp4',
    'https://cdn.example/play-a.mp4',
    'https://cdn.example/download-a.mp4',
    'https://cdn.example/rate-a.mp4',
  ])
  assert.deepEqual(douyinPlaybackUrls(null), [])
  assert.deepEqual(douyinPlaybackUrls({}), [])
})
