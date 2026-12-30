/**
 * Persistent preferences for the video mode. Secrets never belong here: they
 * are stored as DSH credential records by the host service.
 */
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_DOWNLOAD_DIR, DEFAULT_LIBRARY_ROOT, normalizeDownloadDir, normalizeLibraryDir } from './library-dir.js'
import {
  DEFAULT_MODEL_PRICING_PRESET,
  DEFAULT_SPEECH_PRICING_PRESET,
  MODEL_PRICING,
  SPEECH_PRICING,
} from './pricing.js'

export const SETTINGS_DIR = join(homedir(), '.dsh', 'video-mode')
export const SETTINGS_FILE = join(SETTINGS_DIR, 'settings.json')

export const DEFAULT_SETTINGS = Object.freeze({
  framesPerBatch: 12,
  density: 'auto',
  parseLevel: 'auto',
  transcribeMode: 'auto',
  modelPricingPreset: DEFAULT_MODEL_PRICING_PRESET,
  inputPricePerMillion: null,
  speechPricingPreset: DEFAULT_SPEECH_PRICING_PRESET,
  speechPricePerMinute: null,
  comments: true,
  danmaku: false,
  subtitles: true,
  desktopEnabled: true,
  libraryDir: DEFAULT_LIBRARY_ROOT,
  downloadDir: DEFAULT_DOWNLOAD_DIR,
})

const FRAME_CHOICES = new Set([8, 12, 16])
const DENSITY_CHOICES = new Set(['auto', 'fine'])
/** How thoroughly a video is parsed by default; chosen by the user in the composer. */
export const PARSE_LEVELS = Object.freeze(['auto', 'standard', 'dense', 'efficient'])
const TRANSCRIBE_CHOICES = new Set(['off', 'auto', 'always'])
const BOOLEAN_FIELDS = ['comments', 'danmaku', 'subtitles', 'desktopEnabled']
const PRICE_FIELDS = ['inputPricePerMillion', 'speechPricePerMinute']

function normalizePrice(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

export function normalizeSettings(value) {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const settings = { ...DEFAULT_SETTINGS }
  if (FRAME_CHOICES.has(Number(source.framesPerBatch))) settings.framesPerBatch = Number(source.framesPerBatch)
  if (DENSITY_CHOICES.has(source.density)) settings.density = source.density
  if (PARSE_LEVELS.includes(source.parseLevel)) settings.parseLevel = source.parseLevel
  if (TRANSCRIBE_CHOICES.has(source.transcribeMode)) settings.transcribeMode = source.transcribeMode
  if (typeof source.libraryDir === 'string') {
    try {
      settings.libraryDir = normalizeLibraryDir(source.libraryDir)
    } catch {
      /* an unavailable custom directory falls back to the default */
    }
  }
  if (typeof source.downloadDir === 'string') {
    try {
      settings.downloadDir = normalizeDownloadDir(source.downloadDir)
    } catch {
      /* an unavailable custom download directory falls back to the default */
    }
  }
  for (const field of BOOLEAN_FIELDS) {
    if (typeof source[field] === 'boolean') settings[field] = source[field]
  }
  for (const field of PRICE_FIELDS) settings[field] = normalizePrice(source[field])
  // Existing profiles stored only the numeric prices. Preserve those as custom
  // rates; profiles without prices switch to the built-in DeepSeek presets.
  if (Object.hasOwn(MODEL_PRICING, source.modelPricingPreset)) {
    settings.modelPricingPreset = source.modelPricingPreset
  } else if (source.modelPricingPreset === undefined && settings.inputPricePerMillion !== null) {
    settings.modelPricingPreset = 'custom'
  }
  if (Object.hasOwn(SPEECH_PRICING, source.speechPricingPreset)) {
    settings.speechPricingPreset = source.speechPricingPreset
  } else if (source.speechPricingPreset === undefined && settings.speechPricePerMinute !== null) {
    settings.speechPricingPreset = 'custom'
  }
  return settings
}

export function validateSettingsPatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('设置更新必须是一个对象')
  }
  const accepted = {}
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(DEFAULT_SETTINGS, key)) throw new Error(`未知的视频模式设置项：${key}`)
    if (key === 'framesPerBatch') {
      const number = Number(value)
      if (!FRAME_CHOICES.has(number)) throw new Error('每批画面数必须是 8、12 或 16')
      accepted[key] = number
    } else if (key === 'density') {
      if (!DENSITY_CHOICES.has(value)) throw new Error('看片密度必须是 auto 或 fine')
      accepted[key] = value
    } else if (key === 'parseLevel') {
      if (!PARSE_LEVELS.includes(value)) throw new Error('解析等级必须是 auto、standard、dense 或 efficient')
      accepted[key] = value
    } else if (key === 'transcribeMode') {
      if (!TRANSCRIBE_CHOICES.has(value)) throw new Error('旁白转写必须是 off、auto 或 always')
      accepted[key] = value
    } else if (key === 'libraryDir') {
      accepted[key] = normalizeLibraryDir(value)
    } else if (key === 'downloadDir') {
      accepted[key] = normalizeDownloadDir(value)
    } else if (key === 'modelPricingPreset') {
      if (!Object.hasOwn(MODEL_PRICING, value)) throw new Error('模型价格预设无效')
      accepted[key] = value
    } else if (key === 'speechPricingPreset') {
      if (!Object.hasOwn(SPEECH_PRICING, value)) throw new Error('语音价格预设无效')
      accepted[key] = value
    } else if (key === 'inputPricePerMillion' || key === 'speechPricePerMinute') {
      const number = value === null || value === '' ? null : Number(value)
      if (number !== null && (!Number.isFinite(number) || number < 0)) {
        throw new Error(`${key === 'inputPricePerMillion' ? '模型输入单价' : '语音转写单价'}必须是非负数字，或留空`)
      }
      accepted[key] = number
    } else if (typeof value !== 'boolean') {
      throw new Error(`${key} 必须是布尔值`)
    } else {
      accepted[key] = value
    }
  }
  return accepted
}

export function readSettingsSync() {
  try {
    if (!existsSync(SETTINGS_FILE)) return { ...DEFAULT_SETTINGS }
    return normalizeSettings(JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')))
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export async function writeSettings(settings) {
  await mkdir(SETTINGS_DIR, { recursive: true })
  await writeFile(SETTINGS_FILE, `${JSON.stringify(normalizeSettings(settings), null, 2)}\n`, 'utf8')
}

export class VideoSettingsStore {
  constructor() {
    this.settings = readSettingsSync()
    this.listeners = new Set()
  }

  get() {
    return { ...this.settings }
  }

  async update(patch) {
    const accepted = validateSettingsPatch(patch)
    this.settings = normalizeSettings({ ...this.settings, ...accepted })
    await writeSettings(this.settings)
    const snapshot = this.get()
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot)
      } catch {
        /* a settings observer must not break the save */
      }
    }
    return snapshot
  }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
