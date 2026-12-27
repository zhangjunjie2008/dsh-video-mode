import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveAgentDesktopCommand } from '../desktop.js'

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
