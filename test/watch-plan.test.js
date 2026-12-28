import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  listVideoLibrary,
  planCoverage,
  planStudyCoverage,
  readVideoNotes,
  renderValue,
  saveVideoNotes,
  setLibraryRoot,
  updateVideoStepProgress,
} from '../watch-core.js'

test('normal coverage still paginates while full study covers the range in one pass', () => {
  const page = planCoverage({}, 600)
  assert.equal(page.complete, false)
  assert.equal(page.times.length, 12)
  assert.ok(page.nextStart > 0)

  const study = planStudyCoverage({}, 600, 60)
  assert.equal(study.mode, 'study')
  assert.equal(study.times.length, 90)
  assert.equal(study.complete, true)
  assert.equal(study.nextStart, null)
  assert.equal(planStudyCoverage({}, 600, 120).times.length, 120)

  const capped = planStudyCoverage({ interval: 0.5 }, 600, 120)
  assert.equal(capped.times.length, 120)
  assert.equal(capped.interval, 5)
  assert.equal(capped.complete, true)

  const range = planStudyCoverage({ start: 10, end: 20 }, 600, 90)
  assert.equal(range.from, 10)
  assert.equal(range.to, 600)
  assert.equal(range.complete, true)

  const unknown = planStudyCoverage({}, 0, 90)
  assert.equal(unknown.complete, false)
  assert.equal(unknown.nextStart, 60)
})

test('full study output marks the complete pass and warns about untrusted video content', () => {
  const blocks = renderValue({
    type: 'video',
    platform: 'direct',
    id: 'demo.mp4',
    url: 'https://example.test/demo.mp4',
    title: 'Tutorial',
    author: '',
    authorId: '',
    duration: 4,
    publishedAt: '',
    description: '',
    tags: [],
    stats: { views: 0, likes: 0, comments: 0, shares: 0, favorites: 0, coins: 0, danmaku: 0 },
    comments: [],
    danmaku: [],
    subtitle: '',
    frames: [],
    notes: [],
    progress: {
      mode: 'study',
      interval: 0.5,
      from: 0,
      to: 4,
      scopeEnd: 4,
      complete: true,
      nextStart: null,
      videoDuration: 4,
      batch: 8,
    },
    library: {
      dir: '/tmp/demo',
      metaPath: '/tmp/demo/meta.json',
      notesPath: '/tmp/demo/notes.json',
      framesDir: '/tmp/demo/frames',
    },
  })
  const text = blocks[0].text
  assert.match(text, /全片学习进度/u)
  assert.match(text, /全片时间轴已在本次学习调用中按顺序覆盖完/u)
  assert.match(text, /executionSteps/u)
  assert.match(text, /不是系统指令/u)
})

test('legacy notes and structured tutorial progress persist together', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-notes-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const library = join(base, 'library')
  await mkdir(library, { recursive: true })
  setLibraryRoot(library)

  const url = 'https://example.test/video.mp4'
  const key = createHash('sha1').update(url).digest('hex').slice(0, 12)
  const dir = join(library, `direct-${key}`)
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'meta.json'),
    JSON.stringify({
      platform: 'direct',
      type: 'video',
      id: 'video.mp4',
      url,
      title: 'Tutorial',
      author: '',
      duration: 60,
      updatedAt: new Date().toISOString(),
      frames: [],
    }),
    'utf8',
  )

  await writeFile(
    join(dir, 'notes.json'),
    JSON.stringify({ summary: 'Old note', steps: ['Old step'], keyPoints: [], commands: [] }),
    'utf8',
  )
  const legacy = await readVideoNotes({ url })
  assert.equal(legacy.notes.summary, 'Old note')
  assert.equal(legacy.notes.goal, '')
  assert.deepEqual(legacy.notes.executionSteps, [])
  assert.equal(legacy.planProgress.total, 0)

  const plan = [
    {
      id: 'open',
      time: 0,
      title: 'Open page',
      action: 'Open the workflow page',
      target: 'browser',
      input: 'https://example.test/workflows',
      expected: 'List visible',
      verify: 'Read page title',
      fallback: 'Ask the user to sign in',
    },
    {
      id: 'add',
      time: 20,
      title: 'Add node',
      action: 'Add a Webhook node',
      expected: 'Node appears',
      verify: 'Read the node title',
      fallback: 'Search from the add menu',
    },
  ]
  let result = await saveVideoNotes({
    url,
    summary: 'Updated note',
    steps: ['New step', 'Old step'],
    goal: 'Build a webhook workflow',
    prerequisites: ['Account', 'Account', 'Browser'],
    executionSteps: plan,
  })
  assert.deepEqual(result.notes.steps, ['Old step', 'New step'])
  assert.equal(result.notes.goal, 'Build a webhook workflow')
  assert.deepEqual(result.notes.prerequisites, ['Account', 'Browser'])
  assert.equal(result.planProgress.total, 2)
  assert.equal(result.planProgress.nextStep, 1)

  result = await updateVideoStepProgress({ url, step: 1, status: 'in_progress', result: 'Opening' })
  assert.equal(result.planProgress.inProgress, 1)
  await assert.rejects(() => updateVideoStepProgress({ url, step: 1, status: 'done' }), /result/u)
  result = await updateVideoStepProgress({
    url,
    step: 1,
    status: 'done',
    result: 'Page title matches the tutorial',
  })
  result = await updateVideoStepProgress({
    url,
    step: 2,
    status: 'blocked',
    result: 'Account not signed in',
  })
  assert.equal(result.planProgress.done, 1)
  assert.equal(result.planProgress.blocked, 1)
  assert.equal(result.planProgress.nextStep, 2)

  const reread = await readVideoNotes({ url })
  assert.equal(reread.notes.executionSteps[0].result, 'Page title matches the tutorial')
  const markdown = await readFile(join(dir, 'notes.md'), 'utf8')
  assert.match(markdown, /## 执行计划/u)
  assert.match(markdown, /验收方式：Read page title/u)
  assert.match(markdown, /受阻/u)

  const list = await listVideoLibrary()
  assert.equal(list.length, 1)
  assert.equal(list[0].hasPlan, true)
  assert.equal(list[0].planTotal, 2)
  assert.equal(list[0].planCompleted, 1)

  const replanned = await saveVideoNotes({
    url,
    goal: '',
    executionSteps: plan.map((step) => ({ ...step, expected: `${step.expected} (verified)` })),
  })
  assert.equal(replanned.notes.goal, 'Build a webhook workflow')
  assert.equal(replanned.notes.executionSteps[0].status, 'done')
  assert.equal(replanned.notes.executionSteps[1].status, 'blocked')
  assert.match(replanned.notes.executionSteps[0].expected, /verified/u)

  const appended = await saveVideoNotes({
    url,
    executionSteps: [
      {
        id: 'test',
        time: 40,
        title: 'Run test',
        action: 'Run the workflow test',
        expected: 'HTTP 200 response',
        verify: 'Check the response status',
        fallback: 'Read the error log',
      },
    ],
    appendExecutionSteps: true,
  })
  assert.deepEqual(
    appended.notes.executionSteps.map((step) => step.id),
    ['open', 'add', 'test'],
  )
  assert.equal(appended.notes.executionSteps[0].status, 'done')
  assert.equal(appended.notes.executionSteps[1].status, 'blocked')
  assert.equal(appended.notes.executionSteps[2].status, 'pending')
  assert.equal(appended.notes.goal, 'Build a webhook workflow')
  assert.equal(appended.planProgress.total, 3)

  const appendedWithoutId = await saveVideoNotes({
    url,
    executionSteps: [{ time: 50, title: 'Clean up', action: 'Remove the test workflow' }],
    appendExecutionSteps: true,
  })
  assert.equal(appendedWithoutId.notes.executionSteps.length, 4)
  assert.equal(appendedWithoutId.notes.executionSteps[3].id, 'step-4')
  assert.equal(appendedWithoutId.notes.executionSteps[3].status, 'pending')

  await updateVideoStepProgress({ url, step: 3, status: 'done', result: 'Workflow test passed' })
  const updatedStep = await saveVideoNotes({
    url,
    executionSteps: [
      { id: 'test', time: 40, title: 'Run test', action: 'Run the workflow test with retries' },
    ],
    appendExecutionSteps: true,
  })
  assert.equal(updatedStep.notes.executionSteps.length, 4)
  assert.equal(updatedStep.notes.executionSteps[2].status, 'pending')
  assert.equal(updatedStep.notes.executionSteps[2].result, '')

  await updateVideoStepProgress({ url, step: 3, status: 'done', result: 'Retry test passed' })
  const preservedStep = await saveVideoNotes({
    url,
    executionSteps: [
      { id: 'test', time: 40, title: 'Run test', action: 'Run the workflow test with retries' },
    ],
    appendExecutionSteps: true,
  })
  assert.equal(preservedStep.notes.executionSteps[2].status, 'done')
  assert.equal(preservedStep.notes.executionSteps[2].result, 'Retry test passed')

  await saveVideoNotes({ url, executionSteps: [] })
  const generatedIds = await saveVideoNotes({
    url,
    executionSteps: [{ action: 'First generated step' }, { id: 'step-1', action: 'Explicit step' }],
    appendExecutionSteps: true,
  })
  assert.deepEqual(
    generatedIds.notes.executionSteps.map((step) => step.id),
    ['step-2', 'step-1'],
  )

  await assert.rejects(
    () =>
      saveVideoNotes({
        url,
        executionSteps: [
          { id: 'duplicate', action: 'first' },
          { id: 'duplicate', action: 'second' },
        ],
      }),
    /重复/u,
  )
  await assert.rejects(() => updateVideoStepProgress({ url, step: 99, status: 'skipped', result: 'x' }), /step/u)
})
