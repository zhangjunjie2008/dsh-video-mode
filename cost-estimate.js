/**
 * Pure usage/cost estimates for the read-only video probe.
 *
 * Money is only computed from rates the user configured in video-mode
 * settings; the plugin never queries account balances or provider bills.
 * Image token counts follow the DeepSeek vision accounting published with
 * DSH (14px patches, 3:1 downsampling, at most 1024 tokens per image).
 */

export const COST_CURRENCY = 'CNY'
export const COST_TEXT_TOKENS_PER_AUDIO_MINUTE = 200
export const COST_OVERHEAD_TOKENS_PER_CALL = 400
/** Visual study passes return overview contact sheets instead of every frame. */
export const COST_SHEET_FRAMES = 6
export const COST_SHEET_COLUMNS = 2
export const COST_SHEET_CELL_WIDTH = 800
const DEFAULT_ASPECT_WIDTH = 16
const DEFAULT_ASPECT_HEIGHT = 9
const PATCH_SIZE = 14
const DOWNSAMPLE_RATIO = 3
const MAX_IMAGE_TOKENS = 1024
const MIN_IMAGE_PIXELS = 544 * 544
const CELL_SIZE = PATCH_SIZE * DOWNSAMPLE_RATIO

const intDiv = (value, divisor) => Math.floor(value / divisor)
const ceilDiv = (value, divisor) => Math.floor((value + divisor - 1) / divisor)
const gridTokens = (gridHeight, gridWidth) => gridHeight * (gridWidth + 1) + 2
const gridCells = (paddedLength) => ceilDiv(intDiv(paddedLength, PATCH_SIZE), DOWNSAMPLE_RATIO)

function solveResizeRatio(height, width, budget) {
  const aspect = height / width
  const idealGridWidth = Math.sqrt((budget - 2) / aspect + 0.25) - 0.5
  const idealGridHeight = idealGridWidth * aspect
  let bestHeight
  let bestWidth
  if (idealGridWidth < 1) {
    const solvedGridWidth = 1
    const solvedGridHeight = intDiv(budget - 2, solvedGridWidth + 1)
    bestWidth = solvedGridWidth * CELL_SIZE
    bestHeight = solvedGridHeight * CELL_SIZE
  } else if (idealGridHeight < 1) {
    const solvedGridHeight = 1
    const solvedGridWidth = intDiv(budget - 2, solvedGridHeight) - 1
    bestWidth = solvedGridWidth * CELL_SIZE
    bestHeight = solvedGridHeight * CELL_SIZE
  } else {
    const solvedGridWidth = Math.trunc(idealGridWidth)
    const solvedGridHeight = Math.trunc(idealGridHeight)
    const scale = Math.min((solvedGridWidth * CELL_SIZE) / width, (solvedGridHeight * CELL_SIZE) / height)
    bestWidth = Math.trunc((width * scale) / PATCH_SIZE) * PATCH_SIZE
    bestHeight = Math.trunc((height * scale) / PATCH_SIZE) * PATCH_SIZE
  }
  return {
    gridHeight: gridCells(bestHeight),
    gridWidth: gridCells(bestWidth),
    bestHeight,
    bestWidth,
    numTokens: gridTokens(gridCells(bestHeight), gridCells(bestWidth)),
  }
}

function safeResize(height, width, paddedHeight, paddedWidth) {
  const gridHeight = gridCells(paddedHeight)
  const gridWidth = gridCells(paddedWidth)
  const direct = {
    gridHeight,
    gridWidth,
    bestHeight: paddedHeight,
    bestWidth: paddedWidth,
    numTokens: gridTokens(gridHeight, gridWidth),
  }
  if (direct.numTokens <= MAX_IMAGE_TOKENS) return direct
  return solveResizeRatio(height, width, MAX_IMAGE_TOKENS)
}

function resizeOnce(width, height) {
  let scaledWidth = width
  let scaledHeight = height
  const pixels = scaledWidth * scaledHeight
  if (pixels < MIN_IMAGE_PIXELS && pixels > 0) {
    const scale = Math.sqrt(MIN_IMAGE_PIXELS / pixels)
    scaledWidth = Math.trunc(scaledWidth * scale)
    scaledHeight = Math.trunc(scaledHeight * scale)
  }
  const paddedWidth = ceilDiv(scaledWidth, PATCH_SIZE) * PATCH_SIZE
  const paddedHeight = ceilDiv(scaledHeight, PATCH_SIZE) * PATCH_SIZE
  return safeResize(scaledHeight, scaledWidth, paddedHeight, paddedWidth)
}

/** DeepSeek vision tokens for one request image of the given pixel size. */
export function deepSeekImageTokens(width, height) {
  let result = resizeOnce(width, height)
  for (let iteration = 1; iteration < 10; iteration += 1) {
    const next = resizeOnce(result.bestWidth, result.bestHeight)
    if (
      next.gridHeight === result.gridHeight &&
      next.gridWidth === result.gridWidth &&
      next.bestHeight === result.bestHeight &&
      next.bestWidth === result.bestWidth &&
      next.numTokens === result.numTokens
    ) {
      return result.numTokens
    }
    result = next
  }
  return result.numTokens
}

function even(value) {
  return Math.max(2, Math.round(value / 2) * 2)
}

/** Dimensions after the plugin's fixed-width FFmpeg scale (`scale='min(W,iw)':-2`). */
export function scaledFrameDimensions(width, height, targetWidth) {
  const actual = Number(width) > 0 && Number(height) > 0
  const sourceWidth = actual ? Number(width) : DEFAULT_ASPECT_WIDTH
  const sourceHeight = actual ? Number(height) : DEFAULT_ASPECT_HEIGHT
  const outWidth = Math.max(1, Math.round(actual ? Math.min(targetWidth, sourceWidth) : targetWidth))
  const outHeight = even((outWidth * sourceHeight) / sourceWidth)
  return { width: outWidth, height: outHeight, assumed: !actual }
}

function normalizePrice(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

function roundMoney(value) {
  return Math.round(value * 10000) / 10000
}

/**
 * Build the cost block attached to a probe. `plans` appears for videos;
 * `speech` appears whenever an audio duration is known. Missing rates leave
 * money fields null while token estimates stay available.
 */
export function estimateProbeCost(probe, options = {}) {
  if (probe === null || typeof probe !== 'object') return undefined
  const kind = probe.kind
  if (kind !== 'video' && kind !== 'audio') return undefined
  const frameWidth = Number(options.frameWidth) || 0
  const frameHeight = Number(options.frameHeight) || 0
  const inputPricePerMillion = normalizePrice(options.inputPricePerMillion)
  const speechPricePerMinute = normalizePrice(options.speechPricePerMinute)
  const full = scaledFrameDimensions(frameWidth, frameHeight, 1600)
  const overview = scaledFrameDimensions(frameWidth, frameHeight, 640)
  const sheetCell = scaledFrameDimensions(frameWidth, frameHeight, COST_SHEET_CELL_WIDTH)
  const sheetWidth = sheetCell.width * COST_SHEET_COLUMNS + 4 * (COST_SHEET_COLUMNS + 1)
  const sheetHeight = sheetCell.height * 3 + 4 * 4
  const fullFrameTokens = deepSeekImageTokens(full.width, full.height)
  const overviewFrameTokens = deepSeekImageTokens(overview.width, overview.height)
  const sheetFrameTokens = deepSeekImageTokens(sheetWidth, sheetHeight)
  const audioMinutes = Number(probe.audioMinutes) > 0 ? Number(probe.audioMinutes) : 0
  const audioTextTokens = Math.round(audioMinutes * COST_TEXT_TOKENS_PER_AUDIO_MINUTE)
  const hasTextChannel = probe.channel === 'subtitle' || probe.channel === 'transcript'

  const cost = {
    currency: COST_CURRENCY,
    configured: inputPricePerMillion !== null || speechPricePerMinute !== null,
    inputPricePerMillion,
    speechPricePerMinute,
    assumptions: {
      aspect: full.assumed ? '16:9' : `${frameWidth}×${frameHeight}`,
      fullFrameTokens,
      overviewFrameTokens,
      sheetFrameTokens,
      framesPerSheet: COST_SHEET_FRAMES,
      sheetColumns: COST_SHEET_COLUMNS,
      sheetCellWidth: COST_SHEET_CELL_WIDTH,
      textTokensPerAudioMinute: COST_TEXT_TOKENS_PER_AUDIO_MINUTE,
      overheadTokensPerCall: COST_OVERHEAD_TOKENS_PER_CALL,
    },
  }
  if (kind === 'video') {
    const plan = (frames, calls, frameTokens, sheets = 0) => {
      const safeFrames = Math.max(0, Math.round(Number(frames) || 0))
      const safeCalls = Math.max(1, Math.round(Number(calls) || 1))
      const safeSheets = Math.max(0, Math.round(Number(sheets) || 0))
      const imageTokens = safeSheets > 0 ? safeSheets * sheetFrameTokens : safeFrames * frameTokens
      const textTokens = Math.round((hasTextChannel ? audioTextTokens : 0) + safeCalls * COST_OVERHEAD_TOKENS_PER_CALL)
      const totalTokens = imageTokens + textTokens
      return {
        frames: safeFrames,
        sheets: safeSheets,
        calls: safeCalls,
        imageTokens,
        textTokens,
        totalTokens,
        modelCost: inputPricePerMillion === null ? null : roundMoney((totalTokens * inputPricePerMillion) / 1_000_000),
      }
    }
    const standardFrames = Math.max(0, Math.round(Number(probe.fullStudyFrames) || 0))
    const denseFrames = Math.max(0, Math.round(Number(probe.denseFramesTotal) || 0))
    const denseCalls = Math.max(1, Math.round(Number(probe.denseCalls) || 1))
    const densePerCall = Math.min(
      denseFrames,
      Math.max(1, Math.round(Number(probe.denseFramesPerCall) || COST_SHEET_FRAMES)),
    )
    cost.plans = {
      standard: plan(probe.fullStudyFrames, 1, fullFrameTokens, Math.ceil(standardFrames / COST_SHEET_FRAMES)),
      dense: plan(
        probe.denseFramesTotal,
        probe.denseCalls,
        fullFrameTokens,
        denseCalls * Math.ceil(densePerCall / COST_SHEET_FRAMES),
      ),
      efficient: plan(probe.efficientMaxFrames, 1, overviewFrameTokens),
      paged: plan(probe.pagedFramesTotal, probe.pagedCalls, fullFrameTokens),
    }
  }
  if (audioMinutes > 0) {
    cost.speech = {
      minutes: audioMinutes,
      pricePerMinute: speechPricePerMinute,
      cost: speechPricePerMinute === null ? null : roundMoney(audioMinutes * speechPricePerMinute),
    }
  }
  return cost
}

/** Human-friendly yuan amount; null means no rate was configured. */
export function formatYuan(value) {
  if (value === null || value === undefined) return '未设置单价'
  const number = Number(value)
  if (!Number.isFinite(number)) return '未设置单价'
  if (number === 0) return '¥0（免费）'
  if (number < 0.01) return `¥${number.toFixed(4)}`
  return `¥${number.toFixed(2)}`
}
