/**
 * Overview contact sheets: tile sampled keyframes into a 2×3 grid so a whole
 * timeline can be covered with a fraction of the image tokens of individual
 * frames. Detail is deliberately not stored here — the agent asks for a
 * specific timestamp later (video_notes action=evidence) instead of keeping
 * every frame in the conversation.
 *
 * FFmpeg is the only dependency and is already required by watch_video.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const DEFAULT_SHEET_FRAMES = 6
export const DEFAULT_SHEET_COLUMNS = 2
export const DEFAULT_SHEET_CELL_WIDTH = 800
const PADDING = 4
const MARGIN = 4
const SHEET_BACKGROUND = '0x101216'
const FFMPEG_TIMEOUT_MS = 60000

function clampInt(value, fallback, min, max) {
  const number = Math.round(Number(value))
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

/** Group frames in timeline order. Pure; no file access. */
export function planContactSheets(frames, options = {}) {
  const perSheet = clampInt(options.framesPerSheet, DEFAULT_SHEET_FRAMES, 1, 24)
  let columns = clampInt(options.columns, DEFAULT_SHEET_COLUMNS, 1, 6)
  columns = Math.min(columns, perSheet)
  const cellWidth = clampInt(options.cellWidth, DEFAULT_SHEET_CELL_WIDTH, 160, 1600)
  const usable = (Array.isArray(frames) ? frames : []).filter(
    (frame) => frame !== null && typeof frame === 'object' && typeof frame.path === 'string' && frame.path !== '',
  )
  const groups = []
  for (let start = 0; start < usable.length; start += perSheet) {
    const members = usable.slice(start, start + perSheet)
    groups.push({
      index: groups.length,
      frames: members,
      times: members.map((frame) => Number(frame.time)),
      labels: members.map((frame) => String(frame.label ?? '')),
      columns,
      rows: Math.ceil(members.length / columns),
      cells: members.length,
      cellWidth,
    })
  }
  return groups
}

function runFfmpeg(command, args, { signal, timeoutMs }) {
  return new Promise((resolve) => {
    let stderr = ''
    let settled = false
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      resolve({ code, stderr })
    }
    const onAbort = () => {
      child.kill()
      finish(-1)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(-1)
    }, timeoutMs)
    child.stderr?.on('data', (chunk) => {
      stderr += chunk
      if (stderr.length > 4000) stderr = stderr.slice(-4000)
    })
    child.on('error', (error) => {
      stderr = String(error)
      finish(-1)
    })
    child.on('close', (code) => finish(code ?? -1))
    if (signal !== undefined) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

async function fingerprint(group) {
  const parts = []
  for (const frame of group.frames) {
    let tag = ''
    try {
      const info = await stat(frame.path)
      tag = `${info.size}:${Math.round(info.mtimeMs)}`
    } catch {
      tag = 'missing'
    }
    parts.push(`${frame.time}|${frame.path}|${tag}`)
  }
  return createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 12)
}

/**
 * Build one overview JPEG per group. Individual group failures never throw:
 * the group comes back with `error` while the rest continue.
 */
export async function buildContactSheets(frames, options = {}) {
  const {
    dir,
    framesPerSheet = DEFAULT_SHEET_FRAMES,
    columns = DEFAULT_SHEET_COLUMNS,
    cellWidth = DEFAULT_SHEET_CELL_WIDTH,
    saveImage,
    ffmpegPath = 'ffmpeg',
    signal,
  } = options
  const groups = planContactSheets(frames, { framesPerSheet, columns, cellWidth })
  if (groups.length === 0) return []
  if (typeof dir !== 'string' || dir === '') throw new Error('buildContactSheets 需要输出目录 dir')
  await mkdir(dir, { recursive: true })
  const results = []
  for (const group of groups) {
    const base = {
      index: group.index,
      times: group.times,
      labels: group.labels,
      columns: group.columns,
      rows: group.rows,
      cells: group.cells,
    }
    try {
      const hash = await fingerprint(group)
      const out = join(dir, `sheet-${hash}.jpg`)
      let reusable = false
      try {
        reusable = (await stat(out)).size > 0
      } catch {
        reusable = false
      }
      if (!reusable) {
        const tempDir = await mkdtemp(join(tmpdir(), 'dsh-vm-sheet-'))
        try {
          await Promise.all(
            group.frames.map((frame, index) =>
              copyFile(frame.path, join(tempDir, `seq-${String(index).padStart(3, '0')}.jpg`)),
            ),
          )
          const run = await runFfmpeg(
            ffmpegPath,
            [
              '-y',
              '-nostdin',
              '-hide_banner',
              '-v',
              'error',
              '-framerate',
              '1',
              '-i',
              join(tempDir, 'seq-%03d.jpg'),
              '-vf',
              `scale=${group.cellWidth}:-2:flags=lanczos,tile=${group.columns}x${group.rows}:padding=${PADDING}:margin=${MARGIN}:color=${SHEET_BACKGROUND}`,
              '-frames:v',
              '1',
              '-q:v',
              '2',
              out,
            ],
            { signal, timeoutMs: FFMPEG_TIMEOUT_MS },
          )
          if (run.code !== 0) {
            throw new Error(
              signal !== undefined && signal.aborted
                ? '已取消'
                : run.stderr.trim().split(/\r?\n/u).at(-1) || 'ffmpeg 生成总览图失败',
            )
          }
          const size = (await stat(out)).size
          if (size === 0) throw new Error('总览图为空')
        } finally {
          await rm(tempDir, { recursive: true, force: true }).catch(() => {})
        }
      }
      const result = { ...base, path: out }
      if (saveImage !== undefined) {
        try {
          const data = await readFile(out)
          const ref = await saveImage(data, `contact-sheet-${hash}.jpg`, 'image/jpeg')
          if (ref !== null && ref !== undefined) result.image = ref
        } catch (error) {
          result.saveError = String(error?.message ?? error).replace(/\s+/g, ' ').trim().slice(0, 160)
        }
      }
      results.push(result)
    } catch (error) {
      results.push({
        ...base,
        error: String(error?.message ?? error).replace(/\s+/g, ' ').trim().slice(0, 200),
      })
    }
  }
  return results
}
