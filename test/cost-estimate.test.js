import test from 'node:test'
import assert from 'node:assert/strict'
import {
  COST_OVERHEAD_TOKENS_PER_CALL,
  COST_TEXT_TOKENS_PER_AUDIO_MINUTE,
  deepSeekImageTokens,
  estimateProbeCost,
  formatYuan,
  scaledFrameDimensions,
} from '../cost-estimate.js'
import { buildVideoProbe, renderValue } from '../watch-core.js'

test('DeepSeek vision token accounting matches common frame sizes', () => {
  assert.equal(deepSeekImageTokens(1600, 900), 882)
  assert.equal(deepSeekImageTokens(640, 360), 192)
  assert.equal(deepSeekImageTokens(1600, 1200), 1001)
  for (const [width, height] of [[1, 1], [1080, 1920], [3840, 2160]]) {
    const tokens = deepSeekImageTokens(width, height)
    assert.ok(Number.isInteger(tokens) && tokens > 0 && tokens <= 1024)
  }
})

test('scaled frame dimensions follow the fixed-width scale and fall back to 16:9', () => {
  assert.deepEqual(scaledFrameDimensions(1920, 1080, 1600), { width: 1600, height: 900, assumed: false })
  assert.deepEqual(scaledFrameDimensions(1920, 1080, 640), { width: 640, height: 360, assumed: false })
  assert.deepEqual(scaledFrameDimensions(1080, 1920, 640), { width: 640, height: 1138, assumed: false })
  assert.deepEqual(scaledFrameDimensions(0, 0, 1600), { width: 1600, height: 900, assumed: true })
  assert.deepEqual(scaledFrameDimensions(0, 0, 640), { width: 640, height: 360, assumed: true })
})

function videoProbe(overrides = {}) {
  const info = {
    type: 'video',
    duration: 3600,
    subtitle: '',
    frameWidth: 1920,
    frameHeight: 1080,
    ...overrides.info,
  }
  const input = {
    targetFrames: 60,
    speechAvailable: true,
    transcribeMode: 'always',
    pricing: { inputPricePerMillion: 2, speechPricePerMinute: 0.1 },
    ...overrides.input,
  }
  return buildVideoProbe(input, info)
}

test('probe cost estimates tokens and money for every parse plan', () => {
  const probe = videoProbe()
  assert.equal(probe.durationSeconds, 3600)
  assert.equal(probe.channel, 'transcript')
  const cost = probe.cost
  assert.ok(cost)
  assert.equal(cost.currency, 'CNY')
  assert.equal(cost.configured, true)
  assert.equal(cost.inputPricePerMillion, 2)
  assert.equal(cost.speechPricePerMinute, 0.1)
  assert.equal(cost.assumptions.aspect, '1920×1080')
  assert.equal(cost.assumptions.fullFrameTokens, 882)
  assert.equal(cost.assumptions.overviewFrameTokens, 192)
  assert.equal(cost.assumptions.sheetFrameTokens, 1017)
  assert.equal(cost.assumptions.framesPerSheet, 6)
  assert.equal(cost.assumptions.sheetColumns, 2)
  assert.equal(cost.assumptions.sheetCellWidth, 800)
  assert.equal(cost.assumptions.textTokensPerAudioMinute, COST_TEXT_TOKENS_PER_AUDIO_MINUTE)
  assert.equal(cost.assumptions.overheadTokensPerCall, COST_OVERHEAD_TOKENS_PER_CALL)
  assert.equal(probe.audioMinutes, 60)

  // 3600s, 16:9, transcribe=always, speech price set.
  assert.deepEqual(cost.plans.standard, {
    frames: 90,
    sheets: 15,
    calls: 1,
    imageTokens: 15255,
    textTokens: 12400,
    totalTokens: 27655,
    modelCost: 0.0553,
  })
  assert.deepEqual(cost.plans.dense, {
    frames: 300,
    sheets: 60,
    calls: 15,
    imageTokens: 61020,
    textTokens: 18000,
    totalTokens: 79020,
    modelCost: 0.158,
  })
  assert.equal(cost.plans.efficient.frames, 16)
  assert.equal(cost.plans.efficient.sheets, 0)
  assert.equal(cost.plans.efficient.imageTokens, 16 * 192)
  assert.equal(cost.plans.paged.frames, 60)
  assert.equal(cost.plans.paged.sheets, 0)
  assert.equal(cost.plans.paged.calls, 5)
  assert.deepEqual(cost.speech, { minutes: 60, pricePerMinute: 0.1, cost: 6 })
})

test('missing prices keep token estimates and leave money fields null', () => {
  const probe = videoProbe({ input: { pricing: {} } })
  assert.equal(probe.cost.configured, false)
  assert.equal(probe.cost.inputPricePerMillion, null)
  assert.equal(probe.cost.speechPricePerMinute, null)
  assert.equal(probe.cost.plans.standard.totalTokens, 27655)
  assert.equal(probe.cost.plans.standard.modelCost, null)
  assert.equal(probe.cost.speech.cost, null)
  assert.equal(formatYuan(null), '未设置单价')
  assert.equal(formatYuan(0), '¥0（免费）')
  assert.equal(formatYuan(0.1836), '¥0.18')
  assert.equal(formatYuan(0.0042), '¥0.0042')
})

test('unknown frame dimensions assume 16:9 and visual channels add no narration tokens', () => {
  const probe = videoProbe({
    info: { frameWidth: 0, frameHeight: 0 },
    input: { speechAvailable: false, transcribeMode: 'off', pricing: { inputPricePerMillion: 1 } },
  })
  assert.equal(probe.channel, 'visual')
  assert.equal(probe.cost.assumptions.aspect, '16:9')
  assert.equal(probe.cost.assumptions.fullFrameTokens, 882)
  assert.equal(probe.cost.assumptions.overviewFrameTokens, 192)
  assert.equal(probe.cost.plans.efficient.frames, 40)
  assert.equal(probe.cost.plans.efficient.textTokens, 400)
  assert.equal(probe.cost.speech.pricePerMinute, null)
  assert.equal(probe.cost.speech.cost, null)
})

test('automatic fallback transcription does not count as an active text channel', () => {
  const probe = videoProbe({
    input: { speechAvailable: true, transcribeMode: 'auto' },
  })
  assert.equal(probe.channel, 'visual')
  assert.equal(probe.efficientMaxFrames, 40)
  assert.equal(probe.cost.plans.efficient.frames, 40)
  assert.equal(probe.cost.plans.efficient.textTokens, 400)
  // Speech is still priced separately as an optional add-on.
  assert.equal(probe.cost.speech.cost, 6)
})

test('probe rendering includes plan costs, transcription cost and scope notes', () => {
  const probe = videoProbe()
  const blocks = renderValue({
    type: 'video',
    platform: 'direct',
    id: 'long.mp4',
    url: 'https://example.test/long.mp4',
    title: 'Long tutorial',
    author: '',
    authorId: '',
    duration: 3600,
    publishedAt: '',
    description: '',
    tags: [],
    stats: { views: 0, likes: 0, comments: 0, shares: 0, favorites: 0, coins: 0, danmaku: 0 },
    comments: [],
    danmaku: [],
    subtitle: '',
    frames: [],
    notes: [],
    probe,
  })
  const text = blocks[0].text
  assert.match(text, /费用估算/u)
  assert.match(text, /模型输入单价 ¥2\/百万 token/u)
  assert.match(text, /标准方案/u)
  assert.match(text, /总览拼图/u)
  assert.match(text, /画面输入参考/u)
  assert.match(text, /整轮粗估/u)
  assert.match(text, /¥0\.06/u)
  assert.match(text, /精细方案/u)
  assert.match(text, /¥0\.16/u)
  assert.match(text, /语音转写另计：约 60 分钟 ≈ ¥6\.00/u)
  assert.match(text, /不要把「画面输入参考」当成整轮预估/u)
  assert.match(text, /实际以所用模型和平台账单为准/u)
})

test('cost estimates also work directly for audio probes', () => {
  const cost = estimateProbeCost(
    { kind: 'audio', audioMinutes: 30, channel: 'transcript' },
    { speechPricePerMinute: 0.2 },
  )
  assert.equal(cost.plans, undefined)
  assert.deepEqual(cost.speech, { minutes: 30, pricePerMinute: 0.2, cost: 6 })
  assert.equal(estimateProbeCost({ kind: 'note' }), undefined)
})
