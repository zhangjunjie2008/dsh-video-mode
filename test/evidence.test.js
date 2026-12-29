import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readVideoEvidence, renderValue, setLibraryRoot } from '../watch-core.js'
import { apply } from '../index.js'

const URL = 'https://example.test/evidence.mp4'

function baseInfo(overrides = {}) {
  return {
    type: 'video',
    platform: 'direct',
    id: 'evidence.mp4',
    url: URL,
    title: '证据测试',
    author: '',
    authorId: '',
    duration: 120,
    publishedAt: '',
    description: '',
    tags: [],
    stats: { views: 0, likes: 0, comments: 0, shares: 0, favorites: 0, coins: 0, danmaku: 0 },
    comments: [],
    danmaku: [],
    subtitle: '',
    frames: [],
    notes: [],
    ...overrides,
  }
}

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-evidence-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const library = join(base, 'library')
  await mkdir(library, { recursive: true })
  const key = createHash('sha1').update(URL).digest('hex').slice(0, 12)
  const dir = join(library, `direct-${key}`)
  await mkdir(join(dir, 'frames'), { recursive: true })
  const framePath = join(dir, 'frames', 'frame-10.jpg')
  await writeFile(framePath, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(96, 1)]))
  await writeFile(
    join(dir, 'meta.json'),
    JSON.stringify({
      platform: 'direct',
      type: 'video',
      id: 'evidence.mp4',
      url: URL,
      title: '证据测试',
      author: '',
      duration: 120,
      updatedAt: new Date().toISOString(),
      frames: [{ time: 10, label: '0:10', file: framePath }],
    }),
  )
  await writeFile(
    join(dir, 'transcript.json'),
    JSON.stringify([
      { from: 0, to: 60, text: '把角色设定图上传到 TapNow' },
      { from: 60, to: 120, text: '然后输入提示词' },
    ]),
  )
  await writeFile(
    join(dir, 'notes.json'),
    JSON.stringify({
      summary: '角色设定图教程',
      executionSteps: [{ id: 's1', time: 10, title: '上传', action: '上传角色设定图', status: 'pending' }],
    }),
  )
  return { base, library, dir, framePath }
}

test('readVideoEvidence reuses a cached frame, nearby transcript and related step', async (t) => {
  const { library } = await fixture(t)
  setLibraryRoot(library)
  const attachments = []
  const result = await readVideoEvidence(
    { url: URL, times: [10], radius: 30 },
    {
      saveImage: async (data, name, mediaType) => {
        attachments.push({ name, mediaType, bytes: data.length })
        return { attachmentId: 'att-1', mediaType, bytes: data.length, width: 1, height: 1, name }
      },
    },
  )
  assert.equal(result.evidence.length, 1)
  const item = result.evidence[0]
  assert.equal(item.time, 10)
  assert.equal(item.timeLabel, '0:10')
  assert.equal(item.jumpUrl, 'https://example.test/evidence.mp4#t=10')
  assert.match(item.transcript, /角色设定图/u)
  assert.equal(item.steps.length, 1)
  assert.equal(item.steps[0].step, 1)
  assert.equal(item.steps[0].status, 'pending')
  assert.equal(item.frame.image.attachmentId, 'att-1')
  assert.equal(attachments.length, 1)
  assert.equal(attachments[0].mediaType, 'image/jpeg')

  const byStep = await readVideoEvidence({ url: URL, step: 1 }, {})
  assert.equal(byStep.evidence[0].time, 10)
  assert.equal(byStep.evidence[0].frame.image, undefined)

  await assert.rejects(() => readVideoEvidence({ url: URL, times: [500] }, {}), /超出/u)
  await assert.rejects(() => readVideoEvidence({ url: URL }, {}), /times|step/u)
  await assert.rejects(() => readVideoEvidence({ url: URL, step: 9 }, {}), /step/u)
})

test('video_notes tool routes search and evidence end to end', async (t) => {
  const { library } = await fixture(t)
  const tools = []
  const ctx = {
    tools: {
      register(tool) {
        tools.push(tool)
      },
      guard() {
        return () => {}
      },
      restrict() {
        return () => {}
      },
    },
    effect(callback) {
      callback()
      return () => {}
    },
    get(name) {
      if (name === 'videoMode') return { getSettings: () => ({ libraryDir: library }), getCookieHeaders: async () => undefined }
      return undefined
    },
  }
  apply(ctx, {})
  const tool = tools.find((item) => item.name === 'video_notes')
  const signal = new AbortController().signal

  const search = await tool.execute({ action: 'search', query: '角色设定图' }, { signal })
  assert.equal(search.action, 'search')
  assert.ok(search.results.length > 0)
  assert.ok(search.results.some((item) => item.kind === 'step'))
  const searchBlocks = tool.output.render({ action: 'search' }, search)
  assert.match(searchBlocks[0].text, /本地视频库检索/u)
  assert.match(searchBlocks[0].text, /跳转：https:\/\/example\.test\/evidence\.mp4#t=10/u)
  assert.match(searchBlocks[0].text, /action=evidence/u)

  const evidence = await tool.execute({ action: 'evidence', url: URL, times: [10], radius: 30 }, { signal })
  assert.equal(evidence.action, 'evidence')
  assert.equal(evidence.title, '证据测试')
  assert.equal(evidence.evidence.length, 1)
  assert.match(evidence.evidence[0].transcript, /角色设定图/u)
  const evidenceBlocks = tool.output.render({ action: 'evidence' }, evidence)
  assert.match(evidenceBlocks[0].text, /视频证据/u)
  assert.ok(evidenceBlocks.some((block) => block.type === 'text' && /附近旁白/u.test(block.text)))

  await assert.rejects(() => tool.execute({ action: 'search' }, { signal }), /query/u)
})

test('renderValue marks textOnly and never claims visual coverage', () => {
  const blocks = renderValue(
    baseInfo({
      textOnly: true,
      transcript: '[00:00–01:00] 旁白内容',
      notes: ['本次是文本通读（textOnly）：只读取了字幕/旁白转写，没有抽帧、也没有观看画面。'],
    }),
  )
  const text = blocks[0].text
  assert.match(text, /【文本通读】/u)
  assert.match(text, /没有观看画面/u)
  assert.match(text, /以上是文本通读/u)
  assert.doesNotMatch(text, /以下是按时间顺序抽取的画面/u)
  assert.doesNotMatch(text, /请把它们当作你亲眼看到的视频内容/u)
  assert.equal(
    blocks.filter((block) => block.type === 'image').length,
    0,
  )
})

test('renderValue shows overview sheets instead of every frame', () => {
  const frames = [0, 1, 2].map((index) => ({ time: index, label: `0:0${index}`, path: `/tmp/f${index}.jpg` }))
  const sheets = [
    {
      index: 0,
      path: '/tmp/sheets/sheet-a.jpg',
      times: [0, 1, 2],
      labels: ['00:00', '00:01', '00:02'],
      columns: 2,
      rows: 2,
      cells: 3,
      image: { attachmentId: 'sheet-att', mediaType: 'image/jpeg', bytes: 10, width: 10, height: 10 },
    },
  ]
  const blocks = renderValue(
    baseInfo({
      frames,
      sheets,
      progress: {
        mode: 'study',
        interval: 0.5,
        from: 0,
        to: 120,
        scopeEnd: 120,
        complete: true,
        nextStart: null,
        videoDuration: 120,
        batch: 3,
      },
    }),
  )
  const allText = blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
  assert.match(allText, /已拼成 1 张总览图/u)
  assert.match(allText, /总览拼图 1\/1 · 2 列×2 行/u)
  assert.match(allText, /00:00 \/ 00:01 \/ 00:02/u)
  assert.match(allText, /action=evidence/u)
  const images = blocks.filter((block) => block.type === 'image')
  assert.equal(images.length, 1)
  assert.equal(images[0].attachment.attachmentId, 'sheet-att')
  assert.doesNotMatch(allText, /—— 关键画面 1\/3/u)
})
