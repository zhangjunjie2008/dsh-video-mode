import test from 'node:test'
import assert from 'node:assert/strict'
import {
  apply,
  detectDownloadIntent,
  describeVideoUrl,
  extractVideoUrls,
  runDownloadPreStep,
} from '../index.js'

const BV_URL = 'https://www.bilibili.com/video/BV1xx411c7mD'
const YT_URL = 'https://www.youtube.com/watch?v=abc123xyz'

function userMessage(text) {
  return { source: { kind: 'user' }, content: [{ type: 'text', text }] }
}

function referenceMessage(text, url) {
  return {
    source: { kind: 'user' },
    content: [
      { type: 'text', text },
      { source: 'video-link', ref: url, label: '视频', appearance: 'file', clipboardText: url },
    ],
  }
}

function enterDecision(messages) {
  return { kind: 'enter', messages }
}

function makeDownloadSpy(result = { path: '/tmp/v.mp4', fileName: 'v.mp4', bytes: 1048576, directory: '/tmp' }) {
  const calls = []
  const fn = async (options) => {
    calls.push(options)
    if (result instanceof Error) throw result
    return result
  }
  fn.calls = calls
  return fn
}

function depsFor(downloadVideoMedia, overrides = {}) {
  return {
    signal: new AbortController().signal,
    downloadVideoMedia,
    downloadDir: '/tmp',
    ffmpegPath: 'ffmpeg',
    cookies: undefined,
    ...overrides,
  }
}

test('detectDownloadIntent accepts affirmative download imperatives', () => {
  for (const text of ['下载', '只下载', '帮我下载', '帮我下载这个视频', '麻烦下载这个视频', 'download this video', '下载 https://x.com/a.mp4']) {
    assert.equal(detectDownloadIntent(text), true, `should accept: ${text}`)
  }
})

test('detectDownloadIntent rejects negation and question forms', () => {
  for (const text of [
    '不要下载，帮我解析',
    '别下载',
    '不用下载',
    '不下载',
    '这个视频能下载吗',
    '能不能下载',
    '是否可以下载',
    '怎么下载',
    '如何下载',
    '下载吗？',
    '非下载',
  ]) {
    assert.equal(detectDownloadIntent(text), false, `should reject: ${text}`)
  }
})

test('detectDownloadIntent ignores non-download text', () => {
  for (const text of ['', '帮我解析这个视频', '看这个视频', '这个视频讲什么', undefined, null, 123]) {
    assert.equal(detectDownloadIntent(text), false)
  }
})

test('describeVideoUrl classifies video links and rejects non-video URLs', () => {
  assert.equal(describeVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=2').platform, 'bilibili')
  assert.equal(describeVideoUrl('https://v.douyin.com/iVxKNYeE1lo/').platform, 'douyin')
  assert.equal(describeVideoUrl(YT_URL).platform, 'youtube')
  assert.equal(describeVideoUrl('https://example.com/demo.mp4').platform, 'direct')
  assert.equal(describeVideoUrl('https://www.douyin.com/note/1234567890123456789'), undefined)
  assert.equal(describeVideoUrl('https://example.com/article'), undefined)
  assert.equal(describeVideoUrl('not a url'), undefined)
})

test('extractVideoUrls finds video URLs in plain text and structured reference blocks', () => {
  assert.deepEqual(
    extractVideoUrls([{ type: 'text', text: `帮我下载 ${BV_URL} 谢谢` }]),
    [BV_URL],
  )
  // Non-video URLs are ignored, video URLs are kept.
  assert.deepEqual(
    extractVideoUrls([{ type: 'text', text: `看 https://example.com/article 和 ${YT_URL}` }]),
    [YT_URL],
  )
  // Input-trigger reference shape (client.js insertReference + serialize: ref => ref).
  assert.deepEqual(
    extractVideoUrls(referenceMessage('帮我下载', BV_URL).content),
    [BV_URL],
  )
  // ACP resource_link shape.
  assert.deepEqual(
    extractVideoUrls([{ type: 'resource_link', uri: YT_URL, name: 'video' }]),
    [YT_URL],
  )
})

test('runDownloadPreStep strips a text URL and downloads it on affirmative intent', async () => {
  const spy = makeDownloadSpy()
  const decision = enterDecision([userMessage(`帮我下载 ${BV_URL}`)])
  const result = await runDownloadPreStep(decision, depsFor(spy))

  assert.equal(spy.calls.length, 1)
  assert.equal(spy.calls[0].url, BV_URL)
  assert.ok(spy.calls[0].signal !== undefined)
  assert.equal(spy.calls[0].downloadDir, '/tmp')

  const text = result.messages[0].content[0].text
  assert.ok(!text.includes(BV_URL), 'URL must be stripped from the model message')
  assert.match(text, /已按用户要求直接下载视频/u)
  assert.match(text, /v\.mp4/u)
})

test('runDownloadPreStep strips a structured reference URL and downloads it', async () => {
  const spy = makeDownloadSpy()
  const decision = enterDecision([referenceMessage('只下载', BV_URL)])
  const result = await runDownloadPreStep(decision, depsFor(spy))

  assert.equal(spy.calls.length, 1)
  assert.equal(spy.calls[0].url, BV_URL)

  const content = result.messages[0].content
  assert.equal(content.length, 1)
  assert.ok(!JSON.stringify(content).includes(BV_URL), 'reference URL must be gone from the model message')
})

test('runDownloadPreStep passes through negation and question requests unchanged', async () => {
  for (const text of [`不要下载，帮我解析 ${BV_URL}`, `这个视频能下载吗 ${BV_URL}`]) {
    const spy = makeDownloadSpy()
    const decision = enterDecision([userMessage(text)])
    const result = await runDownloadPreStep(decision, depsFor(spy))
    assert.equal(spy.calls.length, 0)
    assert.equal(result, decision, 'decision must be returned unchanged')
    assert.ok(result.messages[0].content[0].text.includes(BV_URL))
  }
})

test('runDownloadPreStep passes through when no video URL is present', async () => {
  const spy = makeDownloadSpy()
  const decision = enterDecision([userMessage('帮我下载一下这个文件')])
  const result = await runDownloadPreStep(decision, depsFor(spy))
  assert.equal(spy.calls.length, 0)
  assert.equal(result, decision)
})

test('runDownloadPreStep returns reject decisions unchanged', async () => {
  const spy = makeDownloadSpy()
  const decision = { kind: 'reject' }
  const result = await runDownloadPreStep(decision, depsFor(spy))
  assert.equal(spy.calls.length, 0)
  assert.equal(result, decision)
})

test('runDownloadPreStep ignores injected context and only processes real user messages', async () => {
  const spy = makeDownloadSpy()
  const decision = enterDecision([
    userMessage(`帮我下载 ${BV_URL}`),
    { source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: `下载 ${YT_URL}` }] },
  ])
  const result = await runDownloadPreStep(decision, depsFor(spy))
  assert.equal(spy.calls.length, 1)
  assert.equal(spy.calls[0].url, BV_URL)
  // The injected instruction message must be preserved untouched.
  assert.equal(result.messages[1].content[0].text, `下载 ${YT_URL}`)
})

test('runDownloadPreStep skips work when the signal is already aborted', async () => {
  const spy = makeDownloadSpy()
  const controller = new AbortController()
  controller.abort()
  const decision = enterDecision([userMessage(`帮我下载 ${BV_URL}`)])
  const result = await runDownloadPreStep(decision, { ...depsFor(spy), signal: controller.signal })
  assert.equal(spy.calls.length, 0)
  assert.equal(result, decision)
})

test('runDownloadPreStep turns a download failure into an error placeholder', async () => {
  const spy = makeDownloadSpy(new Error('网络错误'))
  const decision = enterDecision([userMessage(`帮我下载 ${BV_URL}`)])
  const result = await runDownloadPreStep(decision, depsFor(spy))
  assert.equal(spy.calls.length, 1)
  const text = result.messages[0].content[0].text
  assert.ok(!text.includes(BV_URL))
  assert.match(text, /下载未成功/u)
  assert.match(text, /网络错误/u)
})

test('apply registers the agent/pre-step hook without crashing other tool registration', () => {
  const tools = []
  const events = []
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
    on(event, handler) {
      events.push([event, handler])
    },
    get() {
      return undefined
    },
  }
  apply(ctx, {})
  assert.ok(tools.some((tool) => tool.name === 'watch_video'))
  assert.ok(tools.some((tool) => tool.name === 'download_video'))
  assert.ok(events.some(([event]) => event === 'agent/pre-step'))
})

test('apply does not require ctx.on when it is absent (existing minimal test ctx)', () => {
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
    get() {
      return undefined
    },
  }
  // Should not throw even though ctx.on is missing.
  apply(ctx, {})
  assert.ok(tools.length >= 3)
})
