/**
 * Local video knowledge: full-text search across the watched-video library.
 *
 * Pure Node, no dependencies, no network. Each video stays in its own folder
 * under the video library:
 *   meta.json       title / url / platform / duration / frames
 *   notes.json      summary, key points, steps, commands, executionSteps
 *   transcript.json [{from, to, text}] narration chunks
 *
 * Search ranks transcript chunks, notes and structured execution steps together
 * (BM25 over CJK bigrams and ASCII words) and returns timestamped, jumpable
 * snippets. This is what lets the agent answer follow-up questions and compare
 * several videos without re-sending frames to the model.
 */
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

export const VIDEO_KNOWLEDGE_DEFAULT_LIMIT = 8
export const VIDEO_KNOWLEDGE_MAX_LIMIT = 20
const MAX_QUERY_TERMS = 48
const TRANSCRIPT_SNIPPET = 400
const NOTE_SNIPPET = 400
const STEP_SNIPPET = 500

const STOPWORDS = [
  '怎么样',
  '为什么',
  '能不能',
  '有没有',
  '怎么',
  '如何',
  '什么',
  '哪些',
  '哪个',
  '哪里',
  '是否',
  '可以',
  '一个',
  '这个',
  '那个',
  '这些',
  '那些',
  '以及',
  '然后',
  '还是',
  '就是',
  '我们',
  '你们',
  '他们',
  '它们',
  '我的',
  '你的',
  '他的',
  '她的',
  '它的',
  '请问',
  '帮我',
  '一下',
  '关于',
  '进行',
  '使用',
  '把',
  '被',
  '的',
  '了',
  '吗',
  '呢',
  '啊',
  '吧',
  '呀',
  '哦',
  '和',
  '与',
  '及',
  '或',
  '而',
  '但',
  '就',
  '都',
  '也',
  '很',
  '是',
  '在',
  '我',
  '你',
  '他',
  '她',
  '它',
  '们',
  '这',
  '那',
  '哪',
  '请',
  '帮',
  '给',
  '让',
]

function stripStopwords(text) {
  let value = String(text ?? '').toLowerCase()
  for (const word of STOPWORDS) {
    if (value.includes(word)) value = value.split(word).join(' ')
  }
  return value
}

/** Raw token sequence: CJK runs become character bigrams, ASCII runs words. */
function tokenizeWithDuplicates(text) {
  const cleaned = stripStopwords(text)
  const tokens = []
  const cjk = /[\u4e00-\u9fff]+/gu
  const ascii = /[a-z0-9]+/gu
  for (const match of cleaned.matchAll(cjk)) {
    const run = match[0]
    if (run.length === 1) tokens.push(run)
    else for (let index = 0; index < run.length - 1; index += 1) tokens.push(run.slice(index, index + 2))
  }
  for (const match of cleaned.matchAll(ascii)) {
    const word = match[0]
    if (word.length >= 2 || /^\d+$/u.test(word)) tokens.push(word)
  }
  return tokens
}

/** Unique search terms for a user query (order preserved, bounded). */
export function tokenizeQuery(query) {
  const seen = new Set()
  const terms = []
  for (const token of tokenizeWithDuplicates(query)) {
    if (seen.has(token)) continue
    seen.add(token)
    terms.push(token)
    if (terms.length >= MAX_QUERY_TERMS) break
  }
  return terms
}

/** Human clock label: mm:ss, or h:mm:ss for videos over an hour. */
export function formatClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
}

/**
 * A timestamped link back to the source video. Bilibili, Douyin and YouTube
 * get `?t=` (Bilibili preserves params such as `p`); other links use a `#t=`
 * fragment.
 */
export function videoJumpUrl(url, time) {
  const source = String(url ?? '')
  const seconds = Number(time)
  if (source === '' || !Number.isFinite(seconds) || seconds <= 0) return source
  const whole = Math.floor(seconds)
  try {
    const parsed = new URL(source)
    if (parsed.protocol === 'file:') return source
    const host = parsed.hostname.toLowerCase()
    if (
      host === 'bilibili.com' ||
      host.endsWith('.bilibili.com') ||
      host === 'douyin.com' ||
      host.endsWith('.douyin.com') ||
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be'
    ) {
      parsed.searchParams.set('t', String(whole))
      return parsed.toString()
    }
    parsed.hash = `t=${whole}`
    return parsed.toString()
  } catch {
    return source
  }
}

/** Transcript chunks overlapping [time - radius, time + radius], in order. */
export function transcriptAround(chunks, time, radius = 30) {
  const center = Number(time)
  if (!Number.isFinite(center) || !Array.isArray(chunks)) return []
  const reach = Math.min(120, Math.max(0, Number(radius) || 0))
  const from = center - reach
  const to = center + reach
  return chunks
    .filter((chunk) => {
      if (chunk === null || typeof chunk !== 'object') return false
      if (typeof chunk.text !== 'string' || chunk.text.trim() === '') return false
      const start = Number(chunk.from)
      const end = Number(chunk.to)
      if (!Number.isFinite(start) || !Number.isFinite(end)) return false
      return start <= to && end >= from
    })
    .sort((a, b) => Number(a.from) - Number(b.from))
    .map((chunk) => ({
      from: Number(chunk.from),
      to: Number(chunk.to),
      text: chunk.text.trim(),
      label: `${formatClock(chunk.from)}–${formatClock(chunk.to)}`,
    }))
}

function clampText(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function pushNoteDocs(docs, base, field, value) {
  if (typeof value === 'string' && value.trim() !== '') {
    docs.push({ ...base, kind: 'note', field, text: clampText(value, NOTE_SNIPPET) })
  }
}

function noteDocs(meta, notes) {
  const base = { url: meta.url ?? '', title: meta.title ?? '', platform: meta.platform ?? '' }
  const docs = []
  if (notes.summary) pushNoteDocs(docs, base, 'summary', notes.summary)
  for (const point of Array.isArray(notes.keyPoints) ? notes.keyPoints : []) {
    pushNoteDocs(docs, base, 'keyPoint', point)
  }
  for (const step of Array.isArray(notes.steps) ? notes.steps : []) {
    pushNoteDocs(docs, base, 'step', step)
  }
  for (const command of Array.isArray(notes.commands) ? notes.commands : []) {
    pushNoteDocs(docs, base, 'command', command)
  }
  const plan = Array.isArray(notes.executionSteps) ? notes.executionSteps : []
  plan.forEach((step, index) => {
    if (step === null || typeof step !== 'object') return
    const parts = []
    if (step.title) parts.push(`标题：${step.title}`)
    if (step.action) parts.push(`操作：${step.action}`)
    if (step.target) parts.push(`对象：${step.target}`)
    if (step.input) parts.push(`输入：${step.input}`)
    if (step.expected) parts.push(`预期：${step.expected}`)
    if (step.verify) parts.push(`验收：${step.verify}`)
    if (step.fallback) parts.push(`失败处理：${step.fallback}`)
    if (step.result) parts.push(`执行结果：${step.result}`)
    const time = Number(step.time)
    docs.push({
      ...base,
      kind: 'step',
      text: clampText(parts.join('；'), STEP_SNIPPET),
      step: index + 1,
      ...(Number.isFinite(time) ? { time } : {}),
      ...(typeof step.status === 'string' && step.status !== '' ? { status: step.status } : {}),
    })
  })
  return docs
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

function buildSearchResult(doc, score) {
  const result = {
    url: doc.url,
    title: doc.title,
    platform: doc.platform,
    kind: doc.kind,
    text: doc.text,
    score: Math.round(score * 1000) / 1000,
    jumpUrl: doc.url,
  }
  const time = Number(doc.time)
  if (doc.kind !== 'meta' && doc.kind !== 'note' && Number.isFinite(time)) {
    result.time = time
    result.timeLabel = formatClock(time)
    result.jumpUrl = videoJumpUrl(doc.url, time)
  }
  if (Number.isInteger(doc.step)) result.step = doc.step
  if (typeof doc.status === 'string' && doc.status !== '') result.status = doc.status
  return result
}

/**
 * Search every watched video (or one folder when `onlyDir` is given).
 * Returns { query, terms, scannedVideos, matchedVideos, results }.
 */
export async function searchVideoLibrary(root, query, { onlyDir, limit } = {}) {
  const rawQuery = typeof query === 'string' ? query.trim() : ''
  const terms = tokenizeQuery(rawQuery)
  const empty = { query: rawQuery, terms, scannedVideos: 0, matchedVideos: 0, results: [] }
  if (rawQuery === '' || terms.length === 0) return empty

  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const dirs = entries
    .filter((entry) => entry.isDirectory() && (typeof onlyDir !== 'string' || onlyDir === '' || entry.name === onlyDir))
    .map((entry) => entry.name)

  const docs = []
  let scannedVideos = 0
  for (const dirName of dirs) {
    const basePath = join(root, dirName)
    const meta = await readJson(join(basePath, 'meta.json'))
    if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) continue
    scannedVideos += 1
    const video = {
      url: typeof meta.url === 'string' ? meta.url : '',
      title: typeof meta.title === 'string' ? meta.title : '',
      platform: typeof meta.platform === 'string' ? meta.platform : '',
    }
    if (video.title !== '') {
      docs.push({ ...video, kind: 'meta', text: video.title })
    } else if (video.url !== '') {
      docs.push({ ...video, kind: 'meta', text: video.url })
    }
    const transcript = await readJson(join(basePath, 'transcript.json'))
    if (Array.isArray(transcript)) {
      for (const chunk of transcript) {
        if (chunk === null || typeof chunk !== 'object') continue
        const text = typeof chunk.text === 'string' ? chunk.text.trim() : ''
        if (text === '') continue
        const from = Number(chunk.from)
        docs.push({
          ...video,
          kind: 'transcript',
          text: clampText(text, TRANSCRIPT_SNIPPET),
          ...(Number.isFinite(from) ? { time: from } : {}),
        })
      }
    }
    const notes = await readJson(join(basePath, 'notes.json'))
    if (notes !== null && typeof notes === 'object' && !Array.isArray(notes)) docs.push(...noteDocs(video, notes))
  }

  if (docs.length === 0) return { ...empty, scannedVideos }

  const prepared = docs.map((doc) => {
    const body = tokenizeWithDuplicates(doc.text)
    const counts = new Map()
    for (const token of body) counts.set(token, (counts.get(token) ?? 0) + 1)
    const titleLower = String(doc.title ?? '').toLowerCase()
    return {
      doc,
      tokens: body,
      counts,
      length: Math.max(1, body.length),
      titleLower,
      textLower: String(doc.text ?? '').toLowerCase(),
    }
  })
  const totalDocs = prepared.length
  const avgLength = prepared.reduce((sum, item) => sum + item.length, 0) / totalDocs
  const docFrequency = new Map()
  for (const item of prepared) {
    for (const token of item.counts.keys()) docFrequency.set(token, (docFrequency.get(token) ?? 0) + 1)
  }
  const k1 = 1.2
  const b = 0.75
  const idf = (term) => {
    const df = docFrequency.get(term) ?? 0
    return Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5))
  }
  const queryLower = rawQuery.toLowerCase()

  const scored = []
  for (const item of prepared) {
    let score = 0
    for (const term of terms) {
      const tf = item.counts.get(term) ?? 0
      if (tf === 0) continue
      const weight = idf(term)
      score += weight * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * item.length) / avgLength)))
      if (item.titleLower.includes(term)) score += 0.5 * weight
    }
    if (score <= 0) continue
    if (queryLower.length >= 2 && (item.titleLower.includes(queryLower) || item.textLower.includes(queryLower))) {
      score += 3
    }
    if (item.doc.kind === 'meta') score *= 0.6
    scored.push({ doc: item.doc, score })
  }

  scored.sort((a, b2) => {
    if (b2.score !== a.score) return b2.score - a.score
    const timeA = Number.isFinite(Number(a.doc.time)) ? Number(a.doc.time) : Number.POSITIVE_INFINITY
    const timeB = Number.isFinite(Number(b2.doc.time)) ? Number(b2.doc.time) : Number.POSITIVE_INFINITY
    if (timeA !== timeB) return timeA - timeB
    if (a.doc.url !== b2.doc.url) return a.doc.url < b2.doc.url ? -1 : 1
    return String(a.doc.kind).localeCompare(String(b2.doc.kind))
  })

  const max = Math.min(VIDEO_KNOWLEDGE_MAX_LIMIT, Math.max(1, Math.round(Number(limit) || VIDEO_KNOWLEDGE_DEFAULT_LIMIT)))
  const urls = new Set(scored.map((item) => item.doc.url).filter((url) => url !== ''))
  return {
    query: rawQuery,
    terms,
    scannedVideos,
    matchedVideos: urls.size,
    results: scored.slice(0, max).map((item) => buildSearchResult(item.doc, item.score)),
  }
}
