/**
 * Persistent preferences for the video mode. Secrets never belong here: they
 * are stored as DSH credential records by the host service.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, parse, posix, relative, resolve, win32 } from 'node:path'
import { DEFAULT_DOWNLOAD_DIR, DEFAULT_LIBRARY_ROOT, normalizeDownloadDir, normalizeLibraryDir } from './library-dir.js'
import {
  DEFAULT_MODEL_PRICING_PRESET,
  DEFAULT_SPEECH_PRICING_PRESET,
  MODEL_PRICING,
  SPEECH_PRICING,
} from './pricing.js'

export const SETTINGS_DIR = join(homedir(), '.dsh', 'video-mode')
export const SETTINGS_FILE = join(SETTINGS_DIR, 'settings.json')

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Derive the default persistent browser profile directory for the X /
 * Instagram login window. It lives under the user's application data folder
 * so the login survives across runs (a brand new profile on every sign-in is
 * what triggers X's "temporarily limited" risk control).
 *
 * - Windows: %LOCALAPPDATA%\dsh-video-mode\login-profile (APPDATA fallback)
 * - macOS: ~/Library/Application Support/dsh-video-mode/login-profile
 * - Linux / others: $XDG_CONFIG_HOME/dsh-video-mode/login-profile
 *   or ~/.config/dsh-video-mode/login-profile
 *
 * Exported with injectable platform/env/home so tests can cover every OS.
 */
export function defaultLoginProfileDir(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === 'win32') {
    const base =
      nonEmpty(env.LOCALAPPDATA) ??
      nonEmpty(env.APPDATA) ??
      win32.join(home, 'AppData', 'Local')
    return win32.join(base, 'dsh-video-mode', 'login-profile')
  }
  if (platform === 'darwin') {
    return posix.join(home, 'Library', 'Application Support', 'dsh-video-mode', 'login-profile')
  }
  const xdg = nonEmpty(env.XDG_CONFIG_HOME)
  const base = xdg !== undefined && posix.isAbsolute(xdg) ? xdg : posix.join(home, '.config')
  return posix.join(base, 'dsh-video-mode', 'login-profile')
}

/** Default persistent login profile directory for the current user/platform. */
export const DEFAULT_LOGIN_PROFILE_DIR = defaultLoginProfileDir()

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
  loginBrowser: 'edge',
  loginProfileDir: DEFAULT_LOGIN_PROFILE_DIR,
})

const FRAME_CHOICES = new Set([8, 12, 16])
const DENSITY_CHOICES = new Set(['auto', 'fine'])
/** Browser used for the dedicated login window (X / Instagram). */
export const LOGIN_BROWSERS = Object.freeze(['edge', 'chrome'])
const LOGIN_BROWSER_CHOICES = new Set(LOGIN_BROWSERS)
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

function comparable(path) {
  const value = resolve(path)
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function samePath(left, right) {
  return comparable(left) === comparable(right)
}

function isWithin(parent, child) {
  const rel = relative(comparable(parent), comparable(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Validate the optional persistent browser profile directory for the login
 * window. Same safety rules as the download directory: absolute path only,
 * never a drive root, the user's home (or an ancestor of it), .dsh itself,
 * a system/program directory, or an existing file.
 */
export function normalizeLoginProfileDir(value) {
  const label = '登录窗口 profile 目录'
  if (typeof value !== 'string') throw new Error(`${label}必须是文本`)
  let text = value.trim()
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1).trim()
  if (text === '') throw new Error(`${label}不能为空`)
  if (text.length > 1024) throw new Error(`${label}太长了`)
  if (!isAbsolute(text)) throw new Error(`${label}必须是完整的绝对路径，例如 D:\\DSH\\browser-profile`)
  const path = resolve(text)
  if (samePath(path, parse(path).root)) throw new Error(`不能把整个磁盘根目录设为${label}`)

  const home = resolve(homedir())
  if (isWithin(path, home)) throw new Error(`不能把用户主目录或其上级目录设为${label}`)
  if (samePath(path, join(home, '.dsh'))) throw new Error(`请使用专用子目录，不能直接用 .dsh 目录作为${label}`)

  const protectedRoots = [
    process.env.SystemRoot,
    process.env.WINDIR,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramData,
  ]
  for (const root of protectedRoots) {
    if (typeof root === 'string' && root !== '' && isWithin(root, path)) {
      throw new Error(`不能把系统目录或程序目录设为${label}`)
    }
  }
  if (existsSync(path) && !statSync(path).isDirectory()) {
    throw new Error(`${label}指向了一个文件，请填写目录`)
  }
  return path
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
  if (LOGIN_BROWSER_CHOICES.has(source.loginBrowser)) settings.loginBrowser = source.loginBrowser
  // null / undefined / blank all mean "use the default persistent directory"
  // (never a throwaway temporary profile, which X treats as a brand new device).
  if (source.loginProfileDir === null || source.loginProfileDir === undefined) {
    settings.loginProfileDir = DEFAULT_LOGIN_PROFILE_DIR
  } else if (typeof source.loginProfileDir === 'string') {
    if (source.loginProfileDir.trim() === '') {
      settings.loginProfileDir = DEFAULT_LOGIN_PROFILE_DIR
    } else {
      try {
        settings.loginProfileDir = normalizeLoginProfileDir(source.loginProfileDir)
      } catch {
        /* an unsafe or unavailable profile directory falls back to the default persistent one */
      }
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
    } else if (key === 'loginBrowser') {
      if (!LOGIN_BROWSER_CHOICES.has(value)) throw new Error('登录窗口浏览器必须是 edge 或 chrome')
      accepted[key] = value
    } else if (key === 'loginProfileDir') {
      accepted[key] =
        value === null || (typeof value === 'string' && value.trim() === '') ? null : normalizeLoginProfileDir(value)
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
