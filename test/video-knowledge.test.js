import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  searchVideoLibrary,
  tokenizeQuery,
  transcriptAround,
  videoJumpUrl,
} from '../video-knowledge.js'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-vm-knowledge-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const a = join(root, 'bilibili-BV1test')
  await mkdir(a, { recursive: true })
  await writeFile(
    join(a, 'meta.json'),
    JSON.stringify({
      platform: 'bilibili',
      type: 'video',
      id: 'BV1test',
      url: 'https://www.bilibili.com/video/BV1test?p=2',
      title: 'TapNow 角色一致性教程',
      duration: 600,
      frames: [],
    }),
  )
  await writeFile(
    join(a, 'transcript.json'),
    JSON.stringify([
      { from: 10, to: 70, text: '先准备参考图，然后在角色设定图里上传人物的三视图' },
      { from: 70, to: 130, text: '接着给角色写一段结构化提示词' },
    ]),
  )
  await writeFile(
    join(a, 'notes.json'),
    JSON.stringify({
      summary: '用 TapNow 做 AI 短片',
      keyPoints: ['角色设定图要三视图'],
      steps: ['打开 TapNow'],
      commands: ['Seedance 全能参考'],
      executionSteps: [
        {
          id: 's1',
          time: 120,
          title: '上传参考图',
          action: '在角色设定图上传三视图',
          target: 'TapNow',
          expected: '角色保持一致',
          verify: '检查首帧',
          status: 'done',
          result: '首帧与参考一致',
        },
      ],
    }),
  )

  const b = join(root, 'direct-webbook')
  await mkdir(b, { recursive: true })
  await writeFile(
    join(b, 'meta.json'),
    JSON.stringify({
      platform: 'direct',
      type: 'video',
      id: 'webhook.mp4',
      url: 'https://example.test/webhook.mp4',
      title: 'Webhook 自动化入门',
      duration: 180,
      frames: [],
    }),
  )
  await writeFile(
    join(b, 'transcript.json'),
    JSON.stringify([{ from: 5, to: 65, text: '在 Webhook 节点里填入角色数据并发送请求' }]),
  )

  const broken = join(root, 'broken')
  await mkdir(broken, { recursive: true })
  await writeFile(join(broken, 'meta.json'), JSON.stringify({ platform: 'direct', url: 'u', title: '损坏的笔记' }))
  await writeFile(join(broken, 'notes.json'), '{ not json')
  return root
}

test('Chinese queries find transcript, notes and structured steps across videos', async (t) => {
  const root = await fixture(t)
  const found = await searchVideoLibrary(root, '角色设定图')
  assert.ok(found.results.length >= 2)
  assert.ok(found.matchedVideos >= 2)
  assert.ok(found.terms.includes('角色'))
  assert.ok(found.terms.includes('设定'))
  const kinds = new Set(found.results.map((item) => item.kind))
  assert.ok(kinds.has('transcript'))
  assert.ok(kinds.has('step'))
  assert.ok(kinds.has('note'))
  const top = found.results[0]
  assert.equal(top.url, 'https://www.bilibili.com/video/BV1test?p=2')
  assert.equal(top.title, 'TapNow 角色一致性教程')
  const step = found.results.find((item) => item.kind === 'step')
  assert.equal(step.step, 1)
  assert.equal(step.status, 'done')
  assert.equal(step.time, 120)
  assert.equal(step.timeLabel, '02:00')
  assert.equal(step.jumpUrl, 'https://www.bilibili.com/video/BV1test?p=2&t=120')
  const transcript = found.results.find((item) => item.kind === 'transcript')
  assert.match(transcript.text, /三视图/u)
  assert.equal(transcript.jumpUrl, 'https://www.bilibili.com/video/BV1test?p=2&t=10')
})

test('search can be limited to one video or a result count', async (t) => {
  const root = await fixture(t)
  const scoped = await searchVideoLibrary(root, '角色', { onlyDir: 'bilibili-BV1test' })
  assert.equal(scoped.scannedVideos, 1)
  assert.ok(scoped.results.length > 0)
  assert.ok(scoped.results.every((item) => item.title === 'TapNow 角色一致性教程'))
  const limited = await searchVideoLibrary(root, '角色', { limit: 1 })
  assert.equal(limited.results.length, 1)
  const none = await searchVideoLibrary(root, '角色', { onlyDir: 'does-not-exist' })
  assert.deepEqual(none.results, [])
})

test('empty queries, missing libraries and corrupt files are safe', async (t) => {
  const root = await fixture(t)
  const empty = await searchVideoLibrary(root, '   ')
  assert.deepEqual(empty.results, [])
  assert.deepEqual(empty.terms, [])
  const missing = await searchVideoLibrary(join(root, 'nope'), '角色')
  assert.equal(missing.scannedVideos, 0)
  assert.deepEqual(missing.results, [])
  const broken = await searchVideoLibrary(root, '损坏')
  assert.ok(Array.isArray(broken.results))
})

test('results are deterministic for identical input', async (t) => {
  const root = await fixture(t)
  const first = await searchVideoLibrary(root, '角色 设定图 Webhook')
  const second = await searchVideoLibrary(root, '角色 设定图 Webhook')
  assert.deepEqual(first, second)
  assert.ok(first.results.length > 0)
})

test('query tokenizer handles CJK bigrams, ASCII and question words', () => {
  const terms = tokenizeQuery('TapNow 角色设定图怎么生成？')
  assert.ok(terms.includes('tapnow'))
  assert.ok(terms.includes('角色'))
  assert.ok(terms.includes('生成'))
  assert.ok(!terms.includes('怎么'))
  assert.ok(tokenizeQuery('').length === 0)
})

test('timestamp jump links preserve Bilibili part params and use fragments elsewhere', () => {
  assert.equal(
    videoJumpUrl('https://www.bilibili.com/video/BV1test?p=2', 65.9),
    'https://www.bilibili.com/video/BV1test?p=2&t=65',
  )
  assert.equal(videoJumpUrl('https://www.douyin.com/video/123', 8), 'https://www.douyin.com/video/123?t=8')
  assert.equal(
    videoJumpUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 85),
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=85',
  )
  assert.equal(videoJumpUrl('https://youtu.be/dQw4w9WgXcQ', 85), 'https://youtu.be/dQw4w9WgXcQ?t=85')
  assert.equal(videoJumpUrl('https://example.test/a.mp4', 12), 'https://example.test/a.mp4#t=12')
  assert.equal(videoJumpUrl('https://example.test/a.mp4', 0), 'https://example.test/a.mp4')
  assert.equal(videoJumpUrl('not a url', 5), 'not a url')
})

test('transcriptAround returns overlapping chunks in order with range labels', () => {
  const chunks = [
    { from: 0, to: 60, text: '第一段' },
    { from: 60, to: 120, text: '第二段' },
    { from: 120, to: 180, text: '' },
    { from: 200, to: 260, text: '很远' },
  ]
  const around = transcriptAround(chunks, 70, 10)
  assert.deepEqual(
    around.map((item) => item.text),
    ['第一段', '第二段'],
  )
  assert.equal(around[0].label, '00:00–01:00')
  assert.deepEqual(
    transcriptAround(chunks, 70, 0).map((item) => item.text),
    ['第二段'],
  )
  assert.deepEqual(transcriptAround(null, 10, 30), [])
})
