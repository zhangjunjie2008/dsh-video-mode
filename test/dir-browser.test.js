import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { listHostDirectory } from '../dir-browser.js'

test('listHostDirectory lists only subfolders at the requested path and reports parent and drives', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-video-dirbrowser-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  await mkdir(join(base, 'beta'))
  await mkdir(join(base, 'Alpha'))
  await writeFile(join(base, 'not-a-folder.txt'), 'ignore me', 'utf8')

  const result = await listHostDirectory(base)
  assert.equal(result.ok, true)
  assert.equal(result.path, resolve(base))
  assert.equal(result.parent, dirname(resolve(base)))
  assert.equal(result.missing, false)
  assert.deepEqual(result.directories.map((item) => item.name), ['Alpha', 'beta'])
  assert.ok(result.directories.every((item) => isAbsolute(item.path) && item.path.startsWith(result.path)))
  assert.ok(Array.isArray(result.roots) && result.roots.length >= 1)
  assert.equal(result.home, resolve(homedir()))
})

test('listHostDirectory falls back to the nearest existing parent for a missing target and handles empty/home input', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-video-dirbrowser-missing-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  await mkdir(join(base, 'child'))

  const missing = await listHostDirectory(join(base, 'not-created-yet', 'deep'))
  assert.equal(missing.ok, true)
  assert.equal(missing.path, resolve(base))
  assert.equal(missing.missing, true)
  assert.deepEqual(missing.directories.map((item) => item.name), ['child'])

  const home = await listHostDirectory('')
  assert.equal(home.ok, true)
  assert.equal(home.path, resolve(homedir()))

  const tilde = await listHostDirectory('~')
  assert.equal(tilde.path, resolve(homedir()))

  await assert.rejects(() => listHostDirectory('relative/not-absolute'), /绝对路径/u)
})
