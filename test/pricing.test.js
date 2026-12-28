import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isPeakTime,
  resolveModelPricing,
  resolvePricing,
  resolveSpeechPricing,
} from '../pricing.js'
import { normalizeSettings } from '../settings-store.js'

// 2026-12-28 is a Monday in Beijing time.
const PEAK = new Date('2026-12-28T02:00:00Z') // 10:00 Beijing
const OFFPEAK = new Date('2026-12-28T12:00:00Z') // 20:00 Beijing

test('auto peak detection follows Beijing weekday windows', () => {
  assert.equal(isPeakTime(new Date('2026-12-28T00:59:00Z')), false) // 08:59
  assert.equal(isPeakTime(new Date('2026-12-28T01:00:00Z')), true) // 09:00
  assert.equal(isPeakTime(new Date('2026-12-28T03:59:00Z')), true) // 11:59
  assert.equal(isPeakTime(new Date('2026-12-28T04:00:00Z')), false) // 12:00
  assert.equal(isPeakTime(new Date('2026-12-28T06:00:00Z')), true) // 14:00
  assert.equal(isPeakTime(new Date('2026-12-28T09:59:00Z')), true) // 17:59
  assert.equal(isPeakTime(new Date('2026-12-28T10:00:00Z')), false) // 18:00
  assert.equal(isPeakTime(new Date('2026-12-27T02:00:00Z')), false) // Sunday
  assert.equal(isPeakTime(new Date('2026-12-26T02:00:00Z')), false) // Saturday
})

test('model presets resolve official cache-miss input rates', () => {
  assert.deepEqual(resolveModelPricing('deepseek-flash-auto', null, PEAK), {
    presetId: 'deepseek-flash-auto', pricePerMillion: 2, peak: true, period: 'peak',
  })
  assert.deepEqual(resolveModelPricing('deepseek-flash-auto', null, OFFPEAK), {
    presetId: 'deepseek-flash-auto', pricePerMillion: 1, peak: false, period: 'offpeak',
  })
  assert.equal(resolveModelPricing('deepseek-flash-peak', null, OFFPEAK).pricePerMillion, 2)
  assert.equal(resolveModelPricing('deepseek-flash-offpeak', null, PEAK).pricePerMillion, 1)
  assert.equal(resolveModelPricing('deepseek-v4-pro-auto', null, PEAK).pricePerMillion, 9)
  assert.equal(resolveModelPricing('deepseek-v4-pro-auto', null, OFFPEAK).pricePerMillion, 4.5)
  assert.equal(resolveModelPricing('custom', 3.3, PEAK).pricePerMillion, 3.3)
  assert.equal(resolveModelPricing('custom', 3.3, PEAK).peak, null)
  assert.equal(resolveModelPricing('custom', -1, PEAK).pricePerMillion, null)
  assert.equal(resolveModelPricing('none', 3.3, PEAK).pricePerMillion, null)
  assert.equal(resolveModelPricing('unknown', null, PEAK).presetId, 'deepseek-flash-auto')
})

test('speech presets cover DeepSeek promotional/list rates and local free', () => {
  const deepseek = { selection: { providerId: 'deepseek-asr' }, providers: [] }
  const local = { selection: { providerId: 'sensevoice-local' }, providers: [] }
  assert.equal(resolveSpeechPricing('auto', null, deepseek).pricePerMinute, 0.0065)
  assert.equal(resolveSpeechPricing('auto', null, local).pricePerMinute, 0)
  assert.equal(resolveSpeechPricing('auto', null, undefined).pricePerMinute, null)
  assert.equal(resolveSpeechPricing('auto', null, { selection: { providerId: 'other-cloud' }, providers: [] }).pricePerMinute, null)
  assert.equal(resolveSpeechPricing('deepseek-asr-promo', null, local).pricePerMinute, 0.0065)
  assert.equal(resolveSpeechPricing('deepseek-asr-list', null, deepseek).pricePerMinute, 0.013)
  assert.equal(resolveSpeechPricing('local-free', null, deepseek).pricePerMinute, 0)
  assert.equal(resolveSpeechPricing('custom', 0.02, undefined).pricePerMinute, 0.02)
  assert.equal(resolveSpeechPricing('none', 0.02, deepseek).pricePerMinute, null)
})

test('resolved pricing combines presets and preserves legacy custom prices', () => {
  const deepseek = { selection: { providerId: 'deepseek-asr' }, providers: [] }
  const presetSettings = normalizeSettings({
    modelPricingPreset: 'deepseek-flash-auto',
    speechPricingPreset: 'auto',
  })
  const peak = resolvePricing(presetSettings, deepseek, PEAK)
  assert.equal(peak.inputPricePerMillion, 2)
  assert.equal(peak.speechPricePerMinute, 0.0065)
  const offpeak = resolvePricing(presetSettings, deepseek, OFFPEAK)
  assert.equal(offpeak.inputPricePerMillion, 1)

  const legacy = normalizeSettings({ inputPricePerMillion: 1.25, speechPricePerMinute: 0.02 })
  assert.equal(legacy.modelPricingPreset, 'custom')
  assert.equal(legacy.speechPricingPreset, 'custom')
  const custom = resolvePricing(legacy, deepseek, PEAK)
  assert.equal(custom.inputPricePerMillion, 1.25)
  assert.equal(custom.speechPricePerMinute, 0.02)
})
