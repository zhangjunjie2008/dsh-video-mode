import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, normalizeSettings, validateSettingsPatch } from '../settings-store.js'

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
