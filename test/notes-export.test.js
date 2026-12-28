import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportNotesFile } from '../notes-export.js'

test('exports all non-empty video notes into one Markdown file', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-vm-export-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'a'))
  await mkdir(join(root, 'b'))
  await mkdir(join(root, 'c'))
  await writeFile(join(root, 'a', 'notes.md'), '# 第一个视频\n\n要点 A', 'utf8')
  await writeFile(join(root, 'b', 'notes.md'), '# 第二个视频\n\n要点 B', 'utf8')
  await writeFile(join(root, 'c', 'notes.md'), '   \n', 'utf8')

  const result = await exportNotesFile(root)
  assert.equal(result.ok, true)
  assert.equal(result.entries, 2)
  assert.ok(result.bytes > 0)
  assert.ok(result.path.startsWith(root))
  assert.match(result.path, /notes-export-.*\.md$/u)

  const content = await readFile(result.path, 'utf8')
  assert.match(content, /# 第一个视频/u)
  assert.match(content, /# 第二个视频/u)
  assert.match(content, /要点 A/u)
  assert.match(content, /要点 B/u)
  assert.match(content, /---/u)
  assert.equal((await readdir(root)).filter((name) => name.startsWith('notes-export-')).length, 1)
})

test('reports when there are no notes to export', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-vm-export-empty-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.deepEqual(await exportNotesFile(root), { ok: false, message: '还没有可导出的笔记' })
})
