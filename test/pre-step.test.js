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
const BV_URL_2 = 'https://www.bilibili.com/video/BV2222222222'
const YT_URL = 'https://www.youtube.com/watch?v=abc123xyz'
const X_STATUS_URL = 'https://x.com/someuser/status/1812345678901234567'
const X_TCO_URL = 'https://t.co/AbCdEf12'
const X_PIC_URL = 'https://pic.twitter.com/AbCdEf12'
const IG_POST_URL = 'https://www.instagram.com/p/ABC123xyz/'
const IG_REEL_URL = 'https://www.instagram.com/reel/ABC123xyz/'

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

const DEFAULT_RESULT = { path: '/tmp/v.mp4', fileName: 'v.mp4', bytes: 1048576, directory: '/tmp' }

function makeDownloadSpy(impl = DEFAULT_RESULT) {
  const calls = []
  const fn = async (options) => {
    calls.push(options)
    if (impl instanceof Error) throw impl
    if (typeof impl === 'function') return impl(options)
    return impl
  }
  fn.calls = calls
  return fn
}

function depsFor(downloadVideoMedia, overrides = {}) {
  return {
    signal: new AbortController().signal,
    downloadVideoMedia,
    ffmpegPath: 'ffmpeg',
    getSettings: () => ({ downloadDir: '/tmp' }),
    getCookies: async () => undefined,
    ...overrides,
  }
}

test('detectDownloadIntent accepts affirmative download imperatives', () => {
  for (const text of ['下载', '只下载', '帮我下载', '帮我下载这个视频', '麻烦下载这个视频', 'download this video', '下载 https://x.com/a.mp4']) {
    assert.equal(detectDownloadIntent(text), true, `should accept: ${text}`)
  }
})

test('detectDownloadIntent does not treat 非常/特别/分别 as negation', () => {
  for (const text of ['非常想下载这个视频', '特别想下载', `分别下载 ${BV_URL} 和 ${YT_URL}`]) {
    assert.equal(detectDownloadIntent(text), true, `should accept: ${text}`)
  }
})

test('detectDownloadIntent rejects negation and question forms', () => {
  for (const text of [
    '不要下载，帮我解析',
    '别下载',
    '不用下载',
    '不下载',
    '不能下载',
    '无法下载',
    '下载不了',
    '禁止下载',
    '不允许下载',
    '不许下载',
    '这个视频能下载吗',
    '能不能下载',
    '是否可以下载',
    '怎么下载',
    '如何下载',
    '下载吗？',
    "don't download",
    'do not download',
    "can't download",
    'cannot download',
    'no download',
    'never download',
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

test('describeVideoUrl classifies X/Twitter and Instagram links', () => {
  assert.deepEqual(describeVideoUrl(X_STATUS_URL), { platform: 'x', id: '1812345678901234567' })
  assert.deepEqual(describeVideoUrl('https://twitter.com/someuser/status/1812345678901234567'), { platform: 'x', id: '1812345678901234567' })
  assert.deepEqual(describeVideoUrl(X_TCO_URL), { platform: 'x', id: 'AbCdEf12', kind: 'short' })
  assert.deepEqual(describeVideoUrl(X_PIC_URL), { platform: 'x', id: 'AbCdEf12', kind: 'short' })
  assert.deepEqual(describeVideoUrl(IG_POST_URL), { platform: 'instagram', id: 'ABC123xyz' })
  assert.deepEqual(describeVideoUrl(IG_REEL_URL), { platform: 'instagram', id: 'ABC123xyz' })
  // Non-post pages stay plain text.
  assert.equal(describeVideoUrl('https://x.com/someuser'), undefined)
  assert.equal(describeVideoUrl('https://www.instagram.com/someuser/'), undefined)
  assert.equal(describeVideoUrl('https://instagram.com/explore/tags/video/'), undefined)
})

test('extractVideoUrls finds video URLs in plain text and structured reference blocks', () => {
  assert.deepEqual(
    extractVideoUrls([{ type: 'text', text: `帮我下载 ${BV_URL} 谢谢` }]),
    [BV_URL],
  )
  assert.deepEqual(
    extractVideoUrls([{ type: 'text', text: `看 https://example.com/article 和 ${YT_URL}` }]),
    [YT_URL],
  )
  assert.deepEqual(
    extractVideoUrls(referenceMessage('帮我下载', BV_URL).content),
    [BV_URL],
  )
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
  assert.equal(spy.calls[0].downloadDir, '/tmp')
  assert.ok(spy.calls[0].signal !== undefined)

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

test('runDownloadPreStep strips and downloads X and Instagram links on download intent', async () => {
  const urls = [X_STATUS_URL, X_TCO_URL, X_PIC_URL, IG_POST_URL, IG_REEL_URL]
  const spy = makeDownloadSpy()
  const decision = enterDecision([userMessage(`下载 ${urls.join(' ')}`)])
  const result = await runDownloadPreStep(decision, depsFor(spy))

  assert.equal(spy.calls.length, urls.length)
  assert.deepEqual(spy.calls.map((call) => call.url), urls)

  const text = result.messages[0].content[0].text
  for (const url of urls) {
    assert.ok(!text.includes(url), `URL must be stripped from the model message: ${url}`)
  }
  assert.match(text, /已按用户要求直接下载视频/u)
})

test('runDownloadPreStep passes through X/Instagram links with parse intent unchanged', async () => {
  const cases = [
    [`解析 ${X_STATUS_URL}`, X_STATUS_URL],
    [`帮我解析 ${IG_POST_URL}`, IG_POST_URL],
    [`这个 ${IG_REEL_URL} 讲了什么`, IG_REEL_URL],
  ]
  for (const [text, url] of cases) {
    const spy = makeDownloadSpy()
    const decision = enterDecision([userMessage(text)])
    const result = await runDownloadPreStep(decision, depsFor(spy))
    assert.equal(spy.calls.length, 0)
    assert.equal(result, decision, 'decision must be returned unchanged')
    assert.ok(result.messages[0].content[0].text.includes(url), 'parse request must keep its URL')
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

test('runDownloadPreStep never leaks the URL into the failure placeholder', async () => {
  const spy = makeDownloadSpy(new Error(`这个 B 站链接里没有找到 BV 号或 av 号（最终链接：${BV_URL}）`))
  const decision = enterDecision([userMessage(`帮我下载 ${BV_URL}`)])
  const result = await runDownloadPreStep(decision, depsFor(spy))
  assert.equal(spy.calls.length, 1)
  const text = result.messages[0].content[0].text
  assert.ok(!text.includes(BV_URL), 'error placeholder must not contain the URL')
  assert.ok(!text.includes('bilibili.com'), 'error placeholder must not contain any URL host')
  assert.match(text, /下载失败/u)
})

test('runDownloadPreStep downloads every URL in one message instead of dropping the rest', async () => {
  const spy = makeDownloadSpy((options) => ({
    path: `/tmp/${options.url.includes('bilibili') ? 'a' : 'b'}.mp4`,
    fileName: `${options.url.includes('bilibili') ? 'a' : 'b'}.mp4`,
    bytes: 1048576,
    directory: '/tmp',
  }))
  const decision = enterDecision([userMessage(`下载 ${BV_URL} 和 ${YT_URL}`)])
  const result = await runDownloadPreStep(decision, depsFor(spy))

  assert.equal(spy.calls.length, 2)
  assert.deepEqual(spy.calls.map((call) => call.url), [BV_URL, YT_URL])

  const text = result.messages[0].content[0].text
  assert.ok(!text.includes(BV_URL) && !text.includes(YT_URL), 'both URLs must be stripped')
  assert.match(text, /a\.mp4/u)
  assert.match(text, /b\.mp4/u)
})

test('runDownloadPreStep rewrites only the download message and preserves a neighbouring parse request', async () => {
  const spy = makeDownloadSpy()
  const decision = enterDecision([
    userMessage(`下载 ${BV_URL}`),
    userMessage(`解析 ${YT_URL}`),
  ])
  const result = await runDownloadPreStep(decision, depsFor(spy))

  assert.equal(spy.calls.length, 1)
  assert.equal(spy.calls[0].url, BV_URL)

  // The download message is rewritten.
  assert.ok(!result.messages[0].content[0].text.includes(BV_URL))
  // The parse request is preserved verbatim.
  assert.equal(result.messages[1].content[0].text, `解析 ${YT_URL}`)
  assert.ok(result.messages[1].content[0].text.includes(YT_URL))
})

test('runDownloadPreStep defers settings/cookies resolution until a download actually matches', async () => {
  let settingsCalls = 0
  let cookieCalls = 0

  // Non-download message: no settings/cookies read.
  const noOpSpy = makeDownloadSpy()
  await runDownloadPreStep(enterDecision([userMessage('帮我解析这个视频')]), depsFor(noOpSpy, {
    getSettings: () => {
      settingsCalls += 1
      return { downloadDir: '/tmp' }
    },
    getCookies: async () => {
      cookieCalls += 1
      return undefined
    },
  }))
  assert.equal(settingsCalls, 0)
  assert.equal(cookieCalls, 0)
  assert.equal(noOpSpy.calls.length, 0)

  // Download message: settings/cookies resolved exactly once.
  const spy = makeDownloadSpy()
  await runDownloadPreStep(enterDecision([userMessage(`下载 ${BV_URL}`)]), depsFor(spy, {
    getSettings: () => {
      settingsCalls += 1
      return { downloadDir: '/tmp' }
    },
    getCookies: async () => {
      cookieCalls += 1
      return { bilibili: 'SESSDATA=abc' }
    },
  }))
  assert.equal(settingsCalls, 1)
  assert.equal(cookieCalls, 1)
  assert.deepEqual(spy.calls[0].cookies, { bilibili: 'SESSDATA=abc' })
})

test('runDownloadPreStep preserves non-URL instructions such as a target directory', async () => {
  const spy = makeDownloadSpy()
  const decision = enterDecision([userMessage(`帮我下载 ${BV_URL} 存到 D 盘`)])
  const result = await runDownloadPreStep(decision, depsFor(spy))
  const text = result.messages[0].content[0].text
  assert.ok(!text.includes(BV_URL))
  assert.match(text, /存到 D 盘/u)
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
  apply(ctx, {})
  assert.ok(tools.length >= 3)
})
