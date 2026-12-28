import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

function createContext(libraryDir) {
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
    get(name) {
      return name === 'videoMode' ? { getSettings: () => ({ libraryDir }) } : undefined
    },
  }
  return { ctx, tools }
}

test('video_notes export produces a Markdown deliverable and asks the agent to present it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-vm-notes-tool-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'record-a'))
  await writeFile(join(root, 'record-a', 'notes.md'), '# 视频笔记\n\n导出测试', 'utf8')

  const { ctx, tools } = createContext(root)
  apply(ctx, {})
  const tool = tools.find((item) => item.name === 'video_notes')
  assert.ok(tool)

  const result = await tool.execute({ action: 'export' }, { signal: new AbortController().signal })
  assert.equal(result.action, 'export')
  assert.equal(result.entries, 1)
  assert.ok(result.path.startsWith(root))
  assert.ok(result.bytes > 0)

  const rendered = tool.output.render({ action: 'export' }, result)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /已导出全部笔记/u)
  assert.match(rendered[0].text, /present/u)
  assert.match(rendered[0].text, /视频模式笔记导出（1 条）/u)
})
