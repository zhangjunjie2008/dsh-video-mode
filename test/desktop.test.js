import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseAgentDesktopVersion,
  resolveAgentDesktopCommand,
  resolveAgentDesktopHome,
  selectProbeWindow,
} from '../desktop.js'

test('agent-desktop command is resolved from configuration instead of a machine path', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-desktop-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const fake = join(base, process.platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop')
  await writeFile(fake, 'not executed by this test', 'utf8')
  const previous = process.env.DSH_VIDEO_MODE_AGENT_DESKTOP
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_VIDEO_MODE_AGENT_DESKTOP
    else process.env.DSH_VIDEO_MODE_AGENT_DESKTOP = previous
  })
  process.env.DSH_VIDEO_MODE_AGENT_DESKTOP = fake
  const resolved = resolveAgentDesktopCommand()
  assert.equal(resolved.available, true)
  assert.equal(resolved.command, fake)
  assert.equal(resolved.source, 'DSH_VIDEO_MODE_AGENT_DESKTOP')
})

test('agent-desktop state directory is isolated and can be overridden', (t) => {
  const previous = process.env.AGENT_DESKTOP_HOME
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_DESKTOP_HOME
    else process.env.AGENT_DESKTOP_HOME = previous
  })
  delete process.env.AGENT_DESKTOP_HOME
  assert.equal(resolveAgentDesktopHome(), join(homedir(), '.dsh-agent-desktop'))
  process.env.AGENT_DESKTOP_HOME = '  D:\\custom-agent-home  '
  assert.equal(resolveAgentDesktopHome(), 'D:\\custom-agent-home')
  process.env.AGENT_DESKTOP_HOME = '   '
  assert.equal(resolveAgentDesktopHome(), join(homedir(), '.dsh-agent-desktop'))
})

test('snapshot probe prefers a user window over the DSH host window', () => {
  const windows = [
    { id: 'host', title: 'Video mode — DeepSeek Harness', app_name: 'DeepSeek Harness.exe', pid: 42, visible: true, minimized: false, accessible: true },
    { id: 'minimized', title: 'Hidden browser', app_name: 'msedge.exe', pid: 100, visible: true, minimized: true, accessible: true },
    { id: 'browser', title: 'Docs', app_name: 'msedge.exe', pid: 101, visible: true, minimized: false, accessible: true },
    { id: 'hidden', title: 'Invisible', app_name: 'other.exe', pid: 102, visible: false, minimized: false, accessible: true },
  ]
  assert.equal(selectProbeWindow(windows, 42)?.id, 'browser')
})

test('snapshot probe skips a DSH host window even when its pid differs', () => {
  const windows = [
    { id: 'host', title: 'DeepSeek Harness', app_name: 'DeepSeek Harness.exe', pid: 7, visible: true, minimized: false, accessible: true },
    { id: 'editor', title: 'Notes', app_name: 'notepad.exe', pid: 8, visible: true, minimized: false, accessible: true },
  ]
  assert.equal(selectProbeWindow(windows, 99)?.id, 'editor')
  assert.equal(selectProbeWindow([windows[0]], 7)?.id, 'host')
})

test('agent-desktop version is parsed from the CLI output when package.json is absent', () => {
  assert.equal(parseAgentDesktopVersion('agent-desktop 1.3.1\n'), '1.3.1')
  assert.equal(parseAgentDesktopVersion('warning\nagent-desktop 1.4.1 (abc)\n'), '1.4.1')
  assert.equal(parseAgentDesktopVersion(''), '')
  assert.equal(parseAgentDesktopVersion('agent-desktop unknown'), '')
})
