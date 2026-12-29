import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildContactSheets, planContactSheets } from '../contact-sheet.js'

function frames(count) {
  return Array.from({ length: count }, (_, index) => ({
    time: index * 10,
    label: `0:${String(index * 10).padStart(2, '0')}`,
    path: `/tmp/f${index}.jpg`,
  }))
}

test('planContactSheets groups frames in order and computes the grid', () => {
  const groups = planContactSheets(frames(13))
  assert.deepEqual(
    groups.map((group) => group.cells),
    [6, 6, 1],
  )
  assert.deepEqual(
    groups.map((group) => group.rows),
    [3, 3, 1],
  )
  assert.equal(groups[0].columns, 2)
  assert.equal(groups[0].cellWidth, 800)
  assert.deepEqual(groups[0].times, [0, 10, 20, 30, 40, 50])
  assert.equal(groups[1].index, 1)
  assert.equal(groups[1].times[0], 60)
})

test('planContactSheets drops frames without files and clamps options', () => {
  const input = [
    { time: 0, label: '0:00', path: 'a.jpg' },
    { time: 1, label: '0:01', path: '' },
    { time: 2, label: '0:02', path: 'b.jpg' },
    null,
    { time: 3, label: '0:03' },
  ]
  const groups = planContactSheets(input)
  assert.equal(groups.length, 1)
  assert.equal(groups[0].cells, 2)
  assert.deepEqual(groups[0].times, [0, 2])
  const clamped = planContactSheets(frames(30), { framesPerSheet: 100, columns: 99 })
  assert.equal(clamped[0].cells, 24)
  assert.equal(clamped[0].columns, 6)
  const narrow = planContactSheets(frames(3), { framesPerSheet: 1, columns: 6 })
  assert.equal(narrow[0].columns, 1)
  assert.equal(narrow[0].rows, 1)
  assert.deepEqual(planContactSheets([]), [])
})

test('buildContactSheets reports a group failure instead of throwing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-vm-sheet-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const result = await buildContactSheets(
    [{ time: 0, label: '0:00', path: join(dir, 'missing.jpg') }],
    { dir: join(dir, 'out'), ffmpegPath: 'ffmpeg-that-does-not-exist' },
  )
  assert.equal(result.length, 1)
  assert.equal(result[0].index, 0)
  assert.match(result[0].error, /missing|ffmpeg|ENOENT/iu)
})

const ffmpegReady = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0

test('buildContactSheets tiles real frames and attaches one overview image', { skip: !ffmpegReady }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-vm-sheet-real-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const colors = ['red', 'green', 'blue', 'yellow', 'purple']
  const input = []
  for (let index = 0; index < colors.length; index += 1) {
    const file = join(root, `frame-${index}.jpg`)
    const made = spawnSync(
      'ffmpeg',
      ['-y', '-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${colors[index]}:s=320x180`, '-frames:v', '1', file],
      { windowsHide: true },
    )
    assert.equal(made.status, 0)
    input.push({ time: index * 5, label: `0:${String(index * 5).padStart(2, '0')}`, path: file })
  }
  const attachments = []
  const sheets = await buildContactSheets(input, {
    dir: join(root, 'sheets'),
    saveImage: async (data, name, mediaType) => {
      const ref = { attachmentId: `att-${attachments.length}`, mediaType, bytes: data.length, width: 1, height: 1, name }
      attachments.push(ref)
      return ref
    },
  })
  assert.equal(sheets.length, 1)
  const sheet = sheets[0]
  assert.equal(sheet.error, undefined)
  assert.equal(sheet.cells, 5)
  assert.equal(sheet.columns, 2)
  assert.equal(sheet.rows, 3)
  assert.deepEqual(sheet.labels, ['0:00', '0:05', '0:10', '0:15', '0:20'])
  const bytes = await readFile(sheet.path)
  assert.ok(bytes.length > 1000)
  assert.equal(bytes[0], 0xff)
  assert.equal(bytes[1], 0xd8)
  assert.equal(attachments.length, 1)
  assert.equal(sheet.image.attachmentId, 'att-0')
  assert.equal(sheet.image.mediaType, 'image/jpeg')
})

test('existing overview files are reused without running ffmpeg again', { skip: !ffmpegReady }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-vm-sheet-reuse-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const framePath = join(root, 'frame.jpg')
  const made = spawnSync(
    'ffmpeg',
    ['-y', '-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180', '-frames:v', '1', framePath],
    { windowsHide: true },
  )
  assert.equal(made.status, 0)
  const frames = [{ time: 1, label: '0:01', path: framePath }]
  const first = await buildContactSheets(frames, { dir: join(root, 'out') })
  assert.equal(first[0].error, undefined)
  assert.ok(first[0].path)
  const second = await buildContactSheets(frames, { dir: join(root, 'out'), ffmpegPath: 'ffmpeg-that-does-not-exist' })
  assert.equal(second[0].error, undefined)
  assert.equal(second[0].path, first[0].path)
})
