import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, posix, win32 } from 'node:path'
import {
  DEFAULT_LOGIN_PROFILE_DIR,
  DEFAULT_SETTINGS,
  defaultLoginProfileDir,
  normalizeLoginProfileDir,
  normalizeSettings,
  validateSettingsPatch,
} from '../settings-store.js'

test('settings normalization keeps only supported values', () => {
  assert.deepEqual(normalizeSettings({}), { ...DEFAULT_SETTINGS })
  const normalized = normalizeSettings({
    framesPerBatch: 16,
    density: 'fine',
    parseLevel: 'dense',
    inputPricePerMillion: 2.5,
    speechPricePerMinute: 0.12,
    transcribeMode: 'always',
    comments: false,
    danmaku: true,
    subtitles: false,
    desktopEnabled: false,
    libraryDir: 'relative/path',
  })
  assert.equal(normalized.framesPerBatch, 16)
  assert.equal(normalized.density, 'fine')
  assert.equal(normalized.parseLevel, 'dense')
  assert.equal(normalized.inputPricePerMillion, 2.5)
  assert.equal(normalized.speechPricePerMinute, 0.12)
  assert.equal(normalized.modelPricingPreset, 'custom')
  assert.equal(normalized.speechPricingPreset, 'custom')
  assert.equal(normalized.transcribeMode, 'always')
  assert.equal(normalized.comments, false)
  assert.equal(normalized.danmaku, true)
  assert.equal(normalized.subtitles, false)
  assert.equal(normalized.desktopEnabled, false)
  assert.equal(normalized.libraryDir, DEFAULT_SETTINGS.libraryDir)
  assert.equal(normalizeSettings({ downloadDir: 'relative/path' }).downloadDir, DEFAULT_SETTINGS.downloadDir)
  assert.equal(normalizeSettings({ downloadDir: join(homedir(), 'Downloads', 'custom-video-dir') }).downloadDir, join(homedir(), 'Downloads', 'custom-video-dir'))
  assert.equal(normalizeSettings({ framesPerBatch: 99 }).framesPerBatch, DEFAULT_SETTINGS.framesPerBatch)
  assert.equal(normalizeSettings({ parseLevel: 'ultra' }).parseLevel, 'auto')
  assert.equal(normalizeSettings({ inputPricePerMillion: -1 }).inputPricePerMillion, null)
  assert.equal(normalizeSettings({ speechPricePerMinute: 'abc' }).speechPricePerMinute, null)
  assert.equal(DEFAULT_SETTINGS.inputPricePerMillion, null)
  assert.equal(DEFAULT_SETTINGS.speechPricePerMinute, null)
  assert.equal(DEFAULT_SETTINGS.modelPricingPreset, 'deepseek-flash-auto')
  assert.equal(DEFAULT_SETTINGS.speechPricingPreset, 'auto')
  assert.equal(DEFAULT_SETTINGS.parseLevel, 'auto')
  assert.equal(normalizeSettings({ modelPricingPreset: 'deepseek-v4-pro-auto' }).modelPricingPreset, 'deepseek-v4-pro-auto')
  assert.equal(normalizeSettings({ speechPricingPreset: 'local-free' }).speechPricingPreset, 'local-free')
  assert.equal(normalizeSettings({ modelPricingPreset: 'bogus' }).modelPricingPreset, 'deepseek-flash-auto')
  assert.equal(normalizeSettings({ inputPricePerMillion: 2.5 }).modelPricingPreset, 'custom')
  assert.equal(normalizeSettings({ speechPricePerMinute: 0 }).speechPricingPreset, 'custom')
})

test('settings patches validate known fields and the library path', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-settings-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const accepted = validateSettingsPatch({
    framesPerBatch: '8',
    density: 'auto',
    parseLevel: 'standard',
    modelPricingPreset: 'deepseek-flash-peak',
    speechPricingPreset: 'deepseek-asr-list',
    inputPricePerMillion: 2,
    speechPricePerMinute: 0,
    transcribeMode: 'auto',
    comments: true,
    danmaku: false,
    subtitles: true,
    desktopEnabled: true,
    libraryDir: join(base, 'video-library'),
    downloadDir: join(base, 'downloads'),
  })
  assert.equal(accepted.framesPerBatch, 8)
  assert.equal(accepted.libraryDir, join(base, 'video-library'))
  assert.equal(accepted.downloadDir, join(base, 'downloads'))
  assert.throws(() => validateSettingsPatch({ downloadDir: 'relative/download' }), /下载目录/u)
  assert.equal(accepted.parseLevel, 'standard')
  assert.equal(accepted.modelPricingPreset, 'deepseek-flash-peak')
  assert.equal(accepted.speechPricingPreset, 'deepseek-asr-list')
  assert.equal(accepted.inputPricePerMillion, 2)
  assert.equal(accepted.speechPricePerMinute, 0)
  assert.equal(validateSettingsPatch({ inputPricePerMillion: null }).inputPricePerMillion, null)
  assert.throws(() => validateSettingsPatch({ inputPricePerMillion: -2 }), /非负数字/u)
  assert.throws(() => validateSettingsPatch({ speechPricePerMinute: 'abc' }), /非负数字/u)
  assert.throws(() => validateSettingsPatch({ modelPricingPreset: 'bogus' }), /模型价格预设无效/u)
  assert.throws(() => validateSettingsPatch({ speechPricingPreset: 'bogus' }), /语音价格预设无效/u)

  assert.throws(() => validateSettingsPatch({ unknown: true }), /未知/u)
  assert.throws(() => validateSettingsPatch({ framesPerBatch: 7 }), /8、12/u)
  assert.throws(() => validateSettingsPatch({ density: 'max' }), /auto 或 fine/u)
  assert.throws(() => validateSettingsPatch({ parseLevel: 'ultra' }), /auto、standard、dense 或 efficient/u)
  assert.equal(validateSettingsPatch({ parseLevel: 'efficient' }).parseLevel, 'efficient')
  assert.throws(() => validateSettingsPatch({ transcribeMode: 'sometimes' }), /off、auto 或 always/u)
  assert.throws(() => validateSettingsPatch({ comments: 'yes' }), /布尔值/u)
  assert.throws(() => validateSettingsPatch(null), /对象/u)
})

test('login window browser defaults to edge and accepts edge or chrome', () => {
  assert.equal(DEFAULT_SETTINGS.loginBrowser, 'edge')
  assert.equal(normalizeSettings({}).loginBrowser, 'edge')
  assert.equal(normalizeSettings({ loginBrowser: 'chrome' }).loginBrowser, 'chrome')
  assert.equal(normalizeSettings({ loginBrowser: 'edge' }).loginBrowser, 'edge')
  assert.equal(normalizeSettings({ loginBrowser: 'firefox' }).loginBrowser, 'edge')

  assert.equal(validateSettingsPatch({ loginBrowser: 'chrome' }).loginBrowser, 'chrome')
  assert.equal(validateSettingsPatch({ loginBrowser: 'edge' }).loginBrowser, 'edge')
  assert.throws(() => validateSettingsPatch({ loginBrowser: 'firefox' }), /edge 或 chrome/u)
  assert.throws(() => validateSettingsPatch({ loginBrowser: '' }), /edge 或 chrome/u)
  assert.throws(() => validateSettingsPatch({ loginBrowser: null }), /edge 或 chrome/u)
})

test('login profile directory defaults to a persistent directory and follows directory safety rules', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-settings-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const profileDir = join(base, 'browser-profile')

  // The default is a real persistent directory, never null / a temporary profile.
  assert.equal(DEFAULT_SETTINGS.loginProfileDir, DEFAULT_LOGIN_PROFILE_DIR)
  assert.notEqual(DEFAULT_LOGIN_PROFILE_DIR, null)
  assert.equal(isAbsolute(DEFAULT_LOGIN_PROFILE_DIR), true)
  assert.match(DEFAULT_LOGIN_PROFILE_DIR, /dsh-video-mode[\\/]login-profile$/u)
  assert.equal(normalizeLoginProfileDir(DEFAULT_LOGIN_PROFILE_DIR), DEFAULT_LOGIN_PROFILE_DIR)
  assert.equal(normalizeSettings({}).loginProfileDir, DEFAULT_LOGIN_PROFILE_DIR)
  assert.equal(normalizeSettings({ loginProfileDir: profileDir }).loginProfileDir, profileDir)
  assert.equal(normalizeSettings({ loginProfileDir: `"${profileDir}"` }).loginProfileDir, profileDir)
  assert.equal(normalizeSettings({ loginProfileDir: null }).loginProfileDir, DEFAULT_LOGIN_PROFILE_DIR)
  assert.equal(normalizeSettings({ loginProfileDir: undefined }).loginProfileDir, DEFAULT_LOGIN_PROFILE_DIR)
  assert.equal(normalizeSettings({ loginProfileDir: '' }).loginProfileDir, DEFAULT_LOGIN_PROFILE_DIR)
  assert.equal(normalizeSettings({ loginProfileDir: '   ' }).loginProfileDir, DEFAULT_LOGIN_PROFILE_DIR)
  assert.equal(normalizeSettings({ loginProfileDir: 'relative/profile' }).loginProfileDir, DEFAULT_LOGIN_PROFILE_DIR)
  assert.equal(normalizeSettings({ loginProfileDir: parse(homedir()).root }).loginProfileDir, DEFAULT_LOGIN_PROFILE_DIR)
  assert.equal(normalizeSettings({ loginProfileDir: 123 }).loginProfileDir, DEFAULT_LOGIN_PROFILE_DIR)
  assert.equal(normalizeLoginProfileDir(` "${profileDir}" `), profileDir)

  assert.equal(validateSettingsPatch({ loginProfileDir: profileDir }).loginProfileDir, profileDir)
  assert.equal(validateSettingsPatch({ loginProfileDir: null }).loginProfileDir, null)
  assert.equal(validateSettingsPatch({ loginProfileDir: '' }).loginProfileDir, null)
  assert.equal(validateSettingsPatch({ loginProfileDir: '   ' }).loginProfileDir, null)
  assert.equal(validateSettingsPatch({ loginProfileDir: `"${profileDir}"` }).loginProfileDir, profileDir)
  // Clearing the patch value falls back to the default persistent directory once normalized.
  assert.equal(
    normalizeSettings({ ...DEFAULT_SETTINGS, ...validateSettingsPatch({ loginProfileDir: '' }) }).loginProfileDir,
    DEFAULT_LOGIN_PROFILE_DIR,
  )
  assert.equal(
    normalizeSettings({ ...DEFAULT_SETTINGS, ...validateSettingsPatch({ loginProfileDir: null }) }).loginProfileDir,
    DEFAULT_LOGIN_PROFILE_DIR,
  )

  assert.throws(() => validateSettingsPatch({ loginProfileDir: 'relative/profile' }), /绝对路径/u)
  assert.throws(() => validateSettingsPatch({ loginProfileDir: parse(homedir()).root }), /磁盘根目录/u)
  assert.throws(() => validateSettingsPatch({ loginProfileDir: homedir() }), /主目录/u)
  assert.throws(() => validateSettingsPatch({ loginProfileDir: dirname(homedir()) }), /主目录/u)
  assert.throws(() => validateSettingsPatch({ loginProfileDir: join(homedir(), '.dsh') }), /\.dsh/u)
  assert.throws(() => validateSettingsPatch({ loginProfileDir: 123 }), /必须是文本/u)
  assert.throws(() => validateSettingsPatch({ loginProfileDir: 'x'.repeat(1025) }), /太长/u)

  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR
  if (typeof systemRoot === 'string' && systemRoot !== '') {
    assert.throws(() => validateSettingsPatch({ loginProfileDir: join(systemRoot, 'dsh-browser-profile') }), /系统目录/u)
  }

  const filePath = join(base, 'not-a-directory')
  await writeFile(filePath, 'x', 'utf8')
  assert.throws(() => validateSettingsPatch({ loginProfileDir: filePath }), /指向了一个文件/u)
})

test('default login profile directory follows the user application data folder on every platform', () => {
  assert.equal(
    defaultLoginProfileDir('win32', { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local' }, 'C:\\Users\\demo'),
    win32.join('C:\\Users\\demo\\AppData\\Local', 'dsh-video-mode', 'login-profile'),
  )
  assert.equal(
    defaultLoginProfileDir('win32', { LOCALAPPDATA: '', APPDATA: 'C:\\Users\\demo\\AppData\\Roaming' }, 'C:\\Users\\demo'),
    win32.join('C:\\Users\\demo\\AppData\\Roaming', 'dsh-video-mode', 'login-profile'),
  )
  assert.equal(
    defaultLoginProfileDir('win32', {}, 'C:\\Users\\demo'),
    win32.join('C:\\Users\\demo', 'AppData', 'Local', 'dsh-video-mode', 'login-profile'),
  )
  assert.equal(
    defaultLoginProfileDir('darwin', {}, '/Users/demo'),
    posix.join('/Users/demo', 'Library', 'Application Support', 'dsh-video-mode', 'login-profile'),
  )
  assert.equal(
    defaultLoginProfileDir('linux', { XDG_CONFIG_HOME: '/home/demo/.xdg' }, '/home/demo'),
    posix.join('/home/demo/.xdg', 'dsh-video-mode', 'login-profile'),
  )
  assert.equal(
    defaultLoginProfileDir('linux', { XDG_CONFIG_HOME: 'relative/xdg' }, '/home/demo'),
    posix.join('/home/demo', '.config', 'dsh-video-mode', 'login-profile'),
  )
  assert.equal(
    defaultLoginProfileDir('linux', {}, '/home/demo'),
    posix.join('/home/demo', '.config', 'dsh-video-mode', 'login-profile'),
  )
  // The platform path chosen for the current process matches the exported default.
  assert.equal(defaultLoginProfileDir(), DEFAULT_LOGIN_PROFILE_DIR)
})
