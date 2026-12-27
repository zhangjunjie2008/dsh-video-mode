import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { migrateLibraryData, normalizeLibraryDir } from '../library-dir.js'

test('normalizeLibraryDir rejects unsafe targets and accepts quoted absolute paths', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-library-'))
  t.after(() => rm(base, { recursive: true, force: true }))

  for (const value of ['relative/path', parse(base).root, homedir(), join(homedir(), '.dsh')]) {
    assert.throws(() => normalizeLibraryDir(value))
  }
  const quoted = join(base, 'D drive', 'video library')
  assert.equal(normalizeLibraryDir(`"${quoted}"`), quoted)

  const file = join(base, 'not-a-directory.txt')
  await writeFile(file, 'x', 'utf8')
  assert.throws(() => normalizeLibraryDir(file), /指向了一个文件/u)
})

test('migrateLibraryData copies the library, rebases frame paths and preserves the source', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-migration-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const source = join(base, 'old-library')
  const target = join(base, 'new-library')
  const video = join(source, 'demo')
  const frames = join(video, 'frames')
  await mkdir(frames, { recursive: true })
  const oldFrame = join(frames, 'frame-w1600q2-0000001.jpg')
  await writeFile(oldFrame, Buffer.from('frame'))
  await writeFile(
    join(video, 'meta.json'),
    JSON.stringify({ title: 'Demo', frames: [{ time: 0.1, file: oldFrame }] }),
    'utf8',
  )
  await writeFile(join(video, 'notes.md'), '# Demo\n', 'utf8')

  const result = await migrateLibraryData(source, target)
  assert.equal(result.entries, 1)
  assert.equal(result.files, 3)
  const migrated = JSON.parse(await readFile(join(target, 'demo', 'meta.json'), 'utf8'))
  assert.equal(migrated.frames[0].file, join(target, 'demo', 'frames', 'frame-w1600q2-0000001.jpg'))
  assert.equal(existsSync(migrated.frames[0].file), true)
  assert.equal(existsSync(oldFrame), true)
  assert.equal(existsSync(join(target, 'demo', 'notes.md')), true)

  await assert.rejects(() => migrateLibraryData(source, target), /已有同名内容/u)
})
