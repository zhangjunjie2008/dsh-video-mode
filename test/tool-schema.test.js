import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

test('video_notes bounds inline plans and exposes incremental appends', () => {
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
  const tool = tools.find((item) => item.name === 'video_notes')
  assert.ok(tool)
  const parameters = tool.parameters.properties
  assert.equal(parameters.appendExecutionSteps.type, 'boolean')
  assert.equal(parameters.executionSteps.maxItems, 2)
  assert.equal(parameters.summary.maxLength, 1500)
  assert.equal(parameters.goal.maxLength, 500)
  assert.ok(parameters.action.enum.includes('export'))
  assert.ok(parameters.action.enum.includes('search'))
  assert.ok(parameters.action.enum.includes('evidence'))
  assert.equal(parameters.query.maxLength, 500)
  assert.equal(parameters.times.maxItems, 8)
  assert.equal(parameters.limit.maximum, 20)
  assert.equal(parameters.radius.maximum, 120)
  assert.ok(tool.output.schema.properties.results)
  assert.ok(tool.output.schema.properties.evidence)
  assert.ok(tool.description.includes('action=search'))
  assert.ok(tool.description.includes('action=evidence'))
  assert.ok(tool.output.schema.properties.path)
  assert.ok(tool.output.schema.properties.entries)
  assert.match(tool.description, /action=export/u)
  assert.match(tool.description, /present/u)
  assert.match(parameters.action.description, /present/u)
  const watch = tools.find((item) => item.name === 'watch_video')
  assert.ok(watch)
  assert.equal(watch.parameters.properties.probeOnly.type, 'boolean')
  assert.equal(watch.parameters.properties.acceptLongVideo.type, 'boolean')
  assert.equal(watch.parameters.properties.denseStudy.type, 'boolean')
  assert.equal(watch.parameters.properties.efficientStudy.type, 'boolean')
  assert.equal(watch.parameters.properties.textOnly.type, 'boolean')
  assert.equal(watch.parameters.properties.contactSheet.type, 'boolean')
  assert.ok(watch.output.schema.properties.sheets)
  assert.ok(watch.output.schema.properties.textOnly)
  assert.match(watch.parameters.properties.textOnly.description, /不抽帧/u)
  assert.match(watch.parameters.properties.contactSheet.description, /总览拼图/u)
  assert.deepEqual(watch.output.schema.properties.parseLevel.enum, ['auto', 'standard', 'dense', 'efficient'])
  assert.ok(watch.output.schema.properties.probe.properties.denseCalls)
  assert.ok(watch.output.schema.properties.probe.properties.efficientMaxFrames)
  assert.ok(watch.output.schema.properties.probe.properties.channel)
  assert.ok(watch.output.schema.properties.probe.properties.cost)
  assert.ok(watch.output.schema.properties.probe.properties.cost.properties.plans.properties.standard)
  assert.ok(watch.output.schema.properties.efficient)
  assert.ok(watch.output.schema.properties.frames.items.properties.ocrText)
  assert.match(watch.description, /denseStudy/u)
  assert.match(watch.description, /efficientStudy/u)
  assert.match(watch.description, /费用/u)
  assert.match(watch.parameters.properties.probeOnly.description, /画面输入参考/u)
  assert.match(watch.parameters.properties.probeOnly.description, /整轮粗估/u)
  assert.ok(watch.parameters.properties.probeOnly.description.includes('不会抽帧'))
  assert.match(watch.description, /probeOnly/u)
  assert.ok(watch.output.schema.properties.probe)
  assert.match(parameters.executionSteps.description, /appendExecutionSteps/u)
  assert.match(parameters.executionSteps.description, /半角双引号/u)
  assert.equal(tool.parameters.properties.step.minimum, 1)

  const download = tools.find((item) => item.name === 'download_video')
  assert.ok(download)
  assert.match(download.description, /仅下载/u)
  assert.match(download.description, /不写入视频库或知识库/u)
  assert.match(download.description, /等用户在对话里再次明确回复要求解析/u)
  assert.match(download.description, /立即直接调用本工具，不要先调用 watch_video 或 probeOnly/u)
  assert.match(watch.description, /连 probeOnly 也不要/u)
  assert.deepEqual(download.parameters.required, ['url'])
  assert.ok(download.parameters.properties.quality.enum.includes('1080p'))
  assert.equal(download.parameters.properties.audioOnly.type, 'boolean')
  assert.ok(download.output.schema.properties.path)
  assert.ok(download.output.schema.properties.bytes)
  assert.ok(download.output.schema.properties.directory)
  assert.match(download.output.render({}, { ok: true, path: '/tmp/a.mp4', fileName: 'a.mp4', bytes: 1048576, directory: '/tmp', audioOnly: false })[0].text, /仅下载，未解析/u)
  assert.match(download.output.render({}, { ok: true, path: '/tmp/a.mp4', fileName: 'a.mp4', bytes: 1048576, directory: '/tmp', audioOnly: false })[0].text, /明确回复要求解析/u)
  assert.match(download.output.render({}, { ok: true, path: '/tmp/a.mp4', fileName: 'a.mp4', bytes: 1048576, directory: '/tmp', audioOnly: false })[0].text, /打开当前目录|当前选择的目录/u)
})
