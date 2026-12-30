import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { listHostDirectory, openDirectoryOnHost } from '../dir-browser.js'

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

test('openDirectoryOnHost opens OS file manager via backend spawn, creates missing dirs and handles headless hosts', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-open-dir-'))
  t.after(() => rm(base, { recursive: true, force: true }))

  function fakeSpawner(record, mode = 'ok') {
    return (command, args, options) => {
      record.push({ command, args, options })
      const child = new EventEmitter()
      child.unref = () => {}
      if (mode === 'ok') process.nextTick(() => child.emit('spawn'))
      else if (mode === 'error') process.nextTick(() => child.emit('error', new Error('spawn denied')))
      else process.nextTick(() => { child.exitCode = 1; child.emit('exit', 1) })
      return child
    }
  }

  const winCalls = []
  const targetWin = join(base, 'new-win-folder')
  const winRes = await openDirectoryOnHost(targetWin, { platform: 'win32', spawnImpl: fakeSpawner(winCalls) })
  assert.equal(winRes.ok, true)
  assert.equal(winRes.path, resolve(targetWin))
  assert.equal(winCalls.length, 1)
  assert.equal(winCalls[0].command, 'explorer.exe')
  assert.deepEqual(winCalls[0].args, [resolve(targetWin)])
  assert.equal(winCalls[0].options.detached, true)
  assert.equal(fs.existsSync(targetWin), true)

  // Explorer quirk: exit code 1 after spawn must not be treated as failure
  const quirkRes = await openDirectoryOnHost(targetWin, { platform: 'win32', spawnImpl: fakeSpawner([], 'quirk') })
  assert.equal(quirkRes.ok, true)

  const macCalls = []
  await openDirectoryOnHost(base, { platform: 'darwin', spawnImpl: fakeSpawner(macCalls) })
  assert.equal(macCalls[0].command, 'open')

  const linuxCalls = []
  await openDirectoryOnHost(base, { platform: 'linux', env: { DISPLAY: ':0' }, spawnImpl: fakeSpawner(linuxCalls) })
  assert.equal(linuxCalls[0].command, 'xdg-open')

  const headlessCalls = []
  const headless = await openDirectoryOnHost(base, { platform: 'linux', env: {}, spawnImpl: fakeSpawner(headlessCalls) })
  assert.equal(headless.ok, false)
  assert.match(headless.message, /无图形桌面/u)
  assert.equal(headlessCalls.length, 0)

  await assert.rejects(() => openDirectoryOnHost(base, { platform: 'win32', spawnImpl: fakeSpawner([], 'error') }), /启动文件管理器失败/u)
  await assert.rejects(() => openDirectoryOnHost('relative/dir'), /绝对路径/u)

  const filePath = join(base, 'plain-file.txt')
  fs.writeFileSync(filePath, 'x')
  const fileRes = await openDirectoryOnHost(filePath, { platform: 'win32', spawnImpl: fakeSpawner([]) })
  assert.equal(fileRes.ok, false)
  assert.match(fileRes.message, /不是文件夹/u)
})
