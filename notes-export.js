/**
 * Merge every video's saved notes into one timestamped Markdown file under the
 * video library. The settings page and the video_notes tool share this helper so
 * the exported file has one format wherever it is produced.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * @param {string} libraryRoot absolute video-library directory (LIBRARY_ROOT)
 * @returns {Promise<{ok: true, path: string, bytes: number, entries: number} | {ok: false, message: string}>}
 */
export async function exportNotesFile(libraryRoot) {
  const entries = await readdir(libraryRoot, { withFileTypes: true }).catch(() => [])
  const sections = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory()) continue
    try {
      const text = (await readFile(join(libraryRoot, entry.name, 'notes.md'), 'utf8')).trim()
      if (text !== '') sections.push(text)
    } catch {
      /* this video has no notes yet */
    }
  }
  if (sections.length === 0) return { ok: false, message: '还没有可导出的笔记' }
  await mkdir(libraryRoot, { recursive: true })
  const timestamp = new Date().toISOString().replace(/[:.]/gu, '-')
  const path = join(libraryRoot, `notes-export-${timestamp}.md`)
  const content = `# 视频模式笔记导出\n\n生成时间：${new Date().toLocaleString('zh-CN')}\n\n${sections.join('\n\n---\n\n')}\n`
  await writeFile(path, content, 'utf8')
  return { ok: true, path, bytes: Buffer.byteLength(content), entries: sections.length }
}
