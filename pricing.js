/**
 * Built-in DeepSeek API pricing used by the video-mode probe.
 *
 * Source: DeepSeek official "Models & Pricing" page, captured 2026-12-28:
 * https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
 *
 * Model presets use cache-miss input prices, because video frames are newly
 * sent input on each request. Auto peak/off-peak follows Beijing time on
 * weekdays (09:00-12:00 and 14:00-18:00 are peak; all other times are off-peak).
 * Chinese public holidays are not embedded; users can choose the off-peak
 * preset on those days.
 */
export const PRICING_AS_OF = '2026-12-28'
export const DEFAULT_MODEL_PRICING_PRESET = 'deepseek-flash-auto'
export const DEFAULT_SPEECH_PRICING_PRESET = 'auto'

export const MODEL_PRICING = Object.freeze({
  'deepseek-flash-auto': Object.freeze({ model: 'deepseek-flash', mode: 'auto', peak: 2, offPeak: 1 }),
  'deepseek-flash-peak': Object.freeze({ model: 'deepseek-flash', mode: 'peak', peak: 2, offPeak: 1 }),
  'deepseek-flash-offpeak': Object.freeze({ model: 'deepseek-flash', mode: 'offpeak', peak: 2, offPeak: 1 }),
  'deepseek-v4-pro-auto': Object.freeze({ model: 'deepseek-v4-pro', mode: 'auto', peak: 9, offPeak: 4.5 }),
  'deepseek-v4-pro-peak': Object.freeze({ model: 'deepseek-v4-pro', mode: 'peak', peak: 9, offPeak: 4.5 }),
  'deepseek-v4-pro-offpeak': Object.freeze({ model: 'deepseek-v4-pro', mode: 'offpeak', peak: 9, offPeak: 4.5 }),
  custom: Object.freeze({ model: 'custom', mode: 'custom' }),
  none: Object.freeze({ model: 'none', mode: 'none' }),
})

export const SPEECH_PRICING = Object.freeze({
  auto: Object.freeze({ mode: 'auto' }),
  'deepseek-asr-promo': Object.freeze({ mode: 'fixed', pricePerMinute: 0.0065 }),
  'deepseek-asr-list': Object.freeze({ mode: 'fixed', pricePerMinute: 0.013 }),
  'local-free': Object.freeze({ mode: 'fixed', pricePerMinute: 0 }),
  custom: Object.freeze({ mode: 'custom' }),
  none: Object.freeze({ mode: 'none' }),
})

export const MODEL_PRICING_PRESET_IDS = Object.freeze(Object.keys(MODEL_PRICING))
export const SPEECH_PRICING_PRESET_IDS = Object.freeze(Object.keys(SPEECH_PRICING))

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const PEAK_WINDOWS = [[9 * 60, 12 * 60], [14 * 60, 18 * 60]]

function normalizePrice(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

/** Whether `now` falls in a DeepSeek peak window (Beijing time, Mon-Fri). */
export function isPeakTime(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(date.getTime())) return false
  const beijing = new Date(date.getTime() + BEIJING_OFFSET_MS)
  const weekday = beijing.getUTCDay()
  if (weekday === 0 || weekday === 6) return false
  const minutes = beijing.getUTCHours() * 60 + beijing.getUTCMinutes()
  return PEAK_WINDOWS.some(([start, end]) => minutes >= start && minutes < end)
}

/**
 * Resolve the effective model input price for the selected preset.
 * Unknown preset ids fall back to the default preset.
 */
export function resolveModelPricing(presetId, customPrice, now = new Date()) {
  const id = Object.hasOwn(MODEL_PRICING, presetId) ? presetId : DEFAULT_MODEL_PRICING_PRESET
  const preset = MODEL_PRICING[id]
  if (preset.mode === 'custom') {
    return { presetId: id, pricePerMillion: normalizePrice(customPrice), peak: null, period: 'custom' }
  }
  if (preset.mode === 'none') {
    return { presetId: id, pricePerMillion: null, peak: null, period: 'none' }
  }
  const peak = preset.mode === 'auto' ? isPeakTime(now) : preset.mode === 'peak'
  return {
    presetId: id,
    pricePerMillion: peak ? preset.peak : preset.offPeak,
    peak,
    period: peak ? 'peak' : 'offpeak',
  }
}

function providerKind(providerId, speechSnapshot) {
  const id = String(providerId ?? '')
  if (/deepseek/i.test(id)) return 'deepseek'
  if (/sensevoice/i.test(id)) return 'local'
  const provider = (Array.isArray(speechSnapshot?.providers) ? speechSnapshot.providers : [])
    .find((item) => item?.id === id)
  if (provider?.location === 'host-local') return 'local'
  if (provider?.location === 'cloud') return 'cloud'
  return 'unknown'
}

/**
 * Resolve the effective speech price. `auto` follows the provider that the
 * speech service reports as selected (DeepSeek ASR uses the current 50%-off
 * rate; local SenseVoice is free).
 */
export function resolveSpeechPricing(presetId, customPrice, speechSnapshot) {
  const id = Object.hasOwn(SPEECH_PRICING, presetId) ? presetId : DEFAULT_SPEECH_PRICING_PRESET
  const preset = SPEECH_PRICING[id]
  if (preset.mode === 'custom') {
    return {
      presetId: id,
      resolvedPresetId: null,
      pricePerMinute: normalizePrice(customPrice),
      providerId: null,
      providerKind: null,
      basis: 'custom',
    }
  }
  if (preset.mode === 'none') {
    return {
      presetId: id,
      resolvedPresetId: null,
      pricePerMinute: null,
      providerId: null,
      providerKind: null,
      basis: 'none',
    }
  }
  if (preset.mode === 'fixed') {
    return {
      presetId: id,
      resolvedPresetId: id,
      pricePerMinute: preset.pricePerMinute,
      providerId: null,
      providerKind: null,
      basis: 'preset',
    }
  }
  const providerId = String(speechSnapshot?.selection?.providerId ?? '')
  const kind = providerKind(providerId, speechSnapshot)
  if (kind === 'deepseek') {
    return {
      presetId: id,
      resolvedPresetId: 'deepseek-asr-promo',
      pricePerMinute: SPEECH_PRICING['deepseek-asr-promo'].pricePerMinute,
      providerId,
      providerKind: kind,
      basis: 'auto',
    }
  }
  if (kind === 'local') {
    return {
      presetId: id,
      resolvedPresetId: 'local-free',
      pricePerMinute: 0,
      providerId,
      providerKind: kind,
      basis: 'auto',
    }
  }
  return {
    presetId: id,
    resolvedPresetId: null,
    pricePerMinute: null,
    providerId,
    providerKind: kind,
    basis: 'auto',
  }
}

/** Resolve both rates for the probe from normalized settings and a speech snapshot. */
export function resolvePricing(settings, speechSnapshot, now = new Date()) {
  const source = settings !== null && typeof settings === 'object' ? settings : {}
  const model = resolveModelPricing(source.modelPricingPreset, source.inputPricePerMillion, now)
  const speech = resolveSpeechPricing(source.speechPricingPreset, source.speechPricePerMinute, speechSnapshot)
  return {
    inputPricePerMillion: model.pricePerMillion,
    speechPricePerMinute: speech.pricePerMinute,
    model,
    speech,
  }
}
