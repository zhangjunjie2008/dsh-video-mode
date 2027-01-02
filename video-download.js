/**
 * Download-only path: save a remote video/audio file to the user's download
 * directory without extracting frames, transcribing, reading its content or
 * writing anything into the video library / knowledge base.
 *
 * Three backend download stages (all invisible to the model, which only receives
 * the saved file path/name/size):
 * 1. Bundled yt-dlp (1800+ site extractors, direct URLs, HLS m3u8 / DASH mpd).
 * 2. If yt-dlp cannot fetch it: CocoCut-style headless browser network-media
 *    sniffing to find real media stream URLs, then download each candidate
 *    with Referer/User-Agent/Cookie (yt-dlp on the stream URL, then direct
 *    HTTP streaming to disk as a fallback).
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { copyFile, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { prepareDownloadDirectory } from './library-dir.js'
import { resolveTarget } from './watch-core.js'
import { downloadMediaWithYtDlp, isLocalNetworkUrl, normalizeDownloadQuality, resolveYoutubeProxy, ytDlpJson } from './youtube.js'
import { SNIFF_USER_AGENT, sniffPageMedia } from './media-sniffer.js'
import { detectSocialPlatform, isSocialImagePost, downloadSocialImages, SOCIAL_PROXY_REQUIRED_MESSAGE } from './social-images.js'

function shortMessage(error, max = 160) {
  const text = String(error?.message ?? error ?? '').replace(/\s+/gu, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function safeStreamBaseName(name) {
  return String(name || 'video')
    .replace(/[<>:"/\\|?*\x00-\x1F]/gu, '_')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+|[. ]+$/gu, '')
    .slice(0, 80) || 'video'
}

function filenameFromDisposition(header) {
  if (typeof header !== 'string' || header === '') return ''
  const star = header.match(/filename\*=UTF-8''([^;]+)/iu)
  if (star !== null) {
    try { return decodeURIComponent(star[1].trim().replace(/^"|"$/gu, '')) } catch { /* fall through */ }
  }
  const plain = header.match(/filename="?([^";]+)"?/iu)
  return plain ? plain[1].trim() : ''
}

function fetchStreamResponse(rawUrl, { headers, signal, timeoutMs, redirects = 5 }) {
  return new Promise((resolve, reject) => {
    let parsed
    try { parsed = new URL(rawUrl) } catch { reject(new Error('无效的媒体流地址')); return }
    const mod = parsed.protocol === 'https:' ? https : parsed.protocol === 'http:' ? http : null
    if (mod === null) { reject(new Error('媒体流只支持 http/https 协议')); return }

    const req = mod.request(parsed, { method: 'GET', headers }, (res) => {
      const status = res.statusCode || 0
      if (status >= 300 && status < 400 && typeof res.headers.location === 'string' && redirects > 0) {
        res.resume()
        const nextUrl = new URL(res.headers.location, parsed.href).href
        resolve(fetchStreamResponse(nextUrl, { headers, signal, timeoutMs, redirects: redirects - 1 }))
        return
      }
      resolve({ res, req })
    })
    const timer = setTimeout(() => { req.destroy(new Error('媒体流下载超时')) }, timeoutMs)
    req.on('response', (res) => {
      res.on('close', () => clearTimeout(timer))
      res.on('end', () => clearTimeout(timer))
    })
    if (signal !== undefined) {
      const onAbort = () => req.destroy(new Error('下载已取消'))
      if (signal.aborted) { clearTimeout(timer); req.destroy(new Error('下载已取消')); return }
      signal.addEventListener('abort', onAbort, { once: true })
      req.on('close', () => signal.removeEventListener('abort', onAbort))
    }
    req.on('error', (err) => { clearTimeout(timer); reject(signal?.aborted ? new Error('下载已取消') : err) })
    req.end()
  })
}

function runFfmpegConvert(ffmpegPath, args, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath, args, { timeout: timeoutMs, windowsHide: true, signal }, (error, _stdout, stderr) => {
      if (error !== null) {
        const last = String(stderr ?? '').trim().split(/\r?\n/u).at(-1) || error.message
        reject(new Error(signal?.aborted ? '下载已取消' : `FFmpeg 处理失败：${last.slice(0, 120)}`))
        return
      }
      resolve()
    })
  })
}

async function placeUniqueFile(sourcePath, directory, desiredName) {
  const target = join(directory, desiredName)
  if (!existsSync(target)) {
    await rename(sourcePath, target).catch(() => copyFile(sourcePath, target))
    return target
  }
  // Same content hash in filename and same size → already downloaded earlier.
  const [srcStat, dstStat] = await Promise.all([stat(sourcePath), stat(target)])
  if (srcStat.size === dstStat.size) {
    await rm(sourcePath, { force: true }).catch(() => {})
    return target
  }
  const ext = target.slice(target.lastIndexOf('.'))
  const stem = target.slice(0, target.length - ext.length)
  const alt = `${stem}-${Date.now().toString(36)}${ext}`
  const altPath = join(directory, alt)
  await rename(sourcePath, altPath).catch(() => copyFile(sourcePath, altPath))
  return altPath
}

function cleanHeaderLine(value) {
  return String(value ?? '').replace(/[\r\n]+/gu, '').trim()
}

/**
 * Download an HLS (.m3u8) stream URL (even extensionless API URLs) directly via
 * FFmpeg stream-copy into MP4, or MP3 when audioOnly. Content stays local; never
 * read into model context.
 */
async function downloadHlsViaFfmpeg(
  m3u8Url,
  { directory, referer, userAgent, cookieHeader, quality, audioOnly, ffmpegPath = 'ffmpeg', signal, timeoutMs = 1800000 },
) {
  const tmpDir = await mkdtemp(join(tmpdir(), 'dsh-vm-hls-'))
  const hash = createHash('sha1').update(m3u8Url).digest('hex').slice(0, 8)
  const outExt = audioOnly ? '.mp3' : '.mp4'
  const outLocal = join(tmpDir, `hls-${hash}${outExt}`)
  const headerLines = [
    `User-Agent: ${cleanHeaderLine(userAgent || SNIFF_USER_AGENT)}`,
    ...(referer ? [`Referer: ${cleanHeaderLine(referer)}`] : []),
    ...(cookieHeader ? [`Cookie: ${cleanHeaderLine(cookieHeader)}`] : []),
  ]
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    ...(headerLines.length > 0 ? ['-headers', headerLines.join('\r\n') + '\r\n'] : []),
    '-i',
    m3u8Url,
    ...(audioOnly
      ? ['-vn', '-codec:a', 'libmp3lame', '-q:a', '2']
      : ['-c', 'copy', '-movflags', '+faststart']),
    outLocal,
  ]
  try {
    await runFfmpegConvert(ffmpegPath, args, signal, Math.min(timeoutMs, 15 * 60 * 1000))
    const st = await stat(outLocal)
    if (st.size < 4096) throw new Error('HLS 合并后文件过小')
    const base = `${audioOnly ? 'audio' : 'video'}-${hash}${outExt}`
    const finalPath = await placeUniqueFile(outLocal, directory, base)
    const info = await stat(finalPath)
    return { path: finalPath, fileName: basename(finalPath), bytes: info.size, directory, quality, audioOnly: audioOnly === true }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Direct downloader for a sniffed binary media stream URL (works even for
 * extensionless/token URLs where yt-dlp's generic extractor declines).
 * Uses http/https without proxy (only called for direct/no-proxy candidates).
 */
async function downloadDirectStreamToFile(
  mediaUrl,
  { directory, referer, userAgent, cookieHeader, quality, audioOnly, ffmpegPath = 'ffmpeg', signal, timeoutMs = 1800000 },
) {
  if (typeof mediaUrl !== 'string' || !/^https?:\/\//iu.test(mediaUrl)) throw new Error('媒体流地址无效')
  const headers = { 'User-Agent': userAgent || SNIFF_USER_AGENT, Accept: '*/*' }
  if (referer) headers.Referer = referer
  if (typeof cookieHeader === 'string' && cookieHeader.trim() !== '') {
    headers.Cookie = cookieHeader.replace(/[\r\n]+/gu, '').trim()
  }
  const { res } = await fetchStreamResponse(mediaUrl, { headers, signal, timeoutMs })
  const status = res.statusCode || 0
  if (status < 200 || status >= 300) {
    res.resume()
    throw new Error(`媒体流请求返回 HTTP ${status}`)
  }
  const mime = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (mime.startsWith('text/html') || mime.includes('xml') || mime.includes('mpegurl')) {
    res.resume()
    throw new Error(`该媒体流不是直接文件流（${mime || '未知类型'}）`)
  }

  const hash = createHash('sha1').update(mediaUrl).digest('hex').slice(0, 8)
  const dispName = filenameFromDisposition(res.headers['content-disposition'])
  const tmpDir = await mkdtemp(join(tmpdir(), 'dsh-vm-stream-'))
  const rawPath = join(tmpDir, `stream-${hash}.bin`)
  try {
    await pipeline(Readable.from(res), createWriteStream(rawPath), signal === undefined ? undefined : { signal })
    const st = await stat(rawPath)
    if (st.size < 4096) throw new Error('媒体流内容过小，可能不是完整媒体文件')

    let finalPath
    if (audioOnly === true) {
      const baseName = `${safeStreamBaseName(dispName ? dispName.replace(/\.[a-z0-9]+$/iu, '') : 'audio')}-${hash}.mp3`
      const mp3Path = join(directory, baseName)
      try {
        await runFfmpegConvert(ffmpegPath, ['-y', '-i', rawPath, '-vn', '-codec:a', 'libmp3lame', '-q:a', '2', mp3Path], signal, timeoutMs)
      } catch {
        if (mime === 'audio/mpeg' || /\.mp3$/iu.test(dispName)) {
          await placeUniqueFile(rawPath, directory, baseName)
        } else {
          throw new Error('音频转 MP3 失败（请确认 FFmpeg 可用）')
        }
      }
      finalPath = join(directory, baseName)
      const info = await stat(finalPath)
      return { path: finalPath, fileName: basename(finalPath), bytes: info.size, directory, quality, audioOnly: true }
    }

    const stem = safeStreamBaseName(dispName ? dispName.replace(/\.[a-z0-9]+$/iu, '') : 'video')
    let desiredName = `${stem}-${hash}.mp4`
    try {
      await runFfmpegConvert(ffmpegPath, ['-y', '-i', rawPath, '-c', 'copy', '-movflags', '+faststart', join(tmpDir, 'out.mp4')], signal, timeoutMs)
    } catch {
      // WebM or codecs MP4 cannot hold → keep lossless MKV without re-encoding.
      desiredName = `${stem}-${hash}.mkv`
      try {
        await runFfmpegConvert(ffmpegPath, ['-y', '-i', rawPath, '-c', 'copy', join(tmpDir, 'out.mkv')], signal, timeoutMs)
      } catch {
        // Last resort: keep raw bytes with detected extension.
        const rawExt = mime.includes('webm') ? '.webm' : '.mp4'
        desiredName = `${stem}-${hash}${rawExt}`
        await copyFile(rawPath, join(tmpDir, `raw${rawExt}`))
      }
    }
    const containerPath = join(tmpDir, desiredName.endsWith('.mkv') ? 'out.mkv' : desiredName.endsWith('.mp4') && existsSync(join(tmpDir, 'out.mp4')) ? 'out.mp4' : `raw${mime.includes('webm') ? '.webm' : '.mp4'}`)
    finalPath = await placeUniqueFile(containerPath, directory, desiredName)
    const info = await stat(finalPath)
    return { path: finalPath, fileName: basename(finalPath), bytes: info.size, directory, quality, audioOnly: false }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

/* ------------------------------------------- X / Instagram (social) downloads */

// Same public tiers as youtube.js's download quality contract. X/IG portrait
// videos (e.g. 1080x1920) report the LONG side as yt-dlp "height", so a naive
// [height<=1080] filter would silently downgrade them to ~480p. We inspect the
// real formats once via yt-dlp -J and remap the requested tier to the standard
// tier whose height cap covers the portrait long side (approximate mapping).
const SOCIAL_QUALITY_HEIGHTS = Object.freeze({
  '360p': 360,
  '480p': 480,
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2160p': 2160,
  best: 0,
})
const SOCIAL_QUALITY_TIERS = ['360p', '480p', '720p', '1080p', '1440p', '2160p']

/**
 * Map a download quality tier for X/IG formats. Pure function on yt-dlp format
 * objects. Landscape/square content keeps the tier unchanged (height cap is
 * already right); portrait content gets the smallest standard tier whose
 * height cap covers requested * (height/width); requests at or above the
 * source maximum use 'best'.
 */
export function mapSocialQualityForOrientation(formats, quality) {
  if (quality === 'best') return quality
  const requested = SOCIAL_QUALITY_HEIGHTS[quality]
  if (requested === undefined) return quality
  let maxEffective = 0
  let portraitRatio = 1
  for (const format of Array.isArray(formats) ? formats : []) {
    if (format === null || typeof format !== 'object') continue
    if (typeof format.url !== 'string' || format.url === '') continue
    if (format.vcodec === 'none') continue
    const width = Number(format.width) || 0
    const height = Number(format.height) || 0
    if (width === 0 && height === 0) continue
    // The "p" tier of a portrait video is its SHORT side.
    const effective = width > 0 && height > 0 ? Math.min(width, height) : height || width
    if (effective > maxEffective) {
      maxEffective = effective
      portraitRatio = height > width && width > 0 ? height / width : 1
    }
  }
  if (portraitRatio <= 1 || maxEffective === 0) return quality
  if (requested >= maxEffective) return 'best'
  const neededCap = Math.ceil(requested * portraitRatio)
  for (const tier of SOCIAL_QUALITY_TIERS) {
    if (SOCIAL_QUALITY_HEIGHTS[tier] >= neededCap) return tier
  }
  return 'best'
}

/**
 * Whether a yt-dlp failure means "this post is images, not video" (X and IG).
 *
 * Two tiers, gated by the classification kind from isSocialImagePost:
 * - Deterministic extractor errors ("Media #N is not a video", "There is no
 *   video in this post") explicitly describe an image post, so they trigger
 *   the social-images fallback for ANY kind.
 * - The generic "No video formats found" is also what login walls, region
 *   blocks and broken extractors report for real videos. It is only trusted
 *   as an image-post signal when the post was NOT classified as video
 *   (kind 'unknown' or an image kind); a confirmed video post must fail
 *   honestly instead of silently downloading its cover image (ACCEPTANCE C2).
 *
 * Patterns are unanchored and case-insensitive so trailing "!" / extra
 * stderr text variants still match.
 */
function isImageOnlyYtDlpError(error, kind) {
  const message = String(error?.message ?? error ?? '')
  if (/Media #\d+ is not a video|There is no video in this post|no video in this post/iu.test(message)) return true
  return kind !== 'video' && /No video formats found/iu.test(message)
}

/** Shape an image-post result like the single-file download result contract. */
async function socialImageDownloadResult(images, directory, quality) {
  let bytes = 0
  for (const file of images.files) {
    const info = await stat(file).catch(() => undefined)
    bytes += info?.size ?? 0
  }
  return {
    path: images.files[0],
    fileName: basename(images.files[0]),
    bytes,
    directory,
    quality,
    audioOnly: false,
    files: images.files,
    imageCount: images.files.length,
    title: images.title,
    author: images.author,
    notes: images.notes,
  }
}

async function downloadSocialMedia({
  target,
  requestedUrl,
  socialPlatform,
  downloadDir,
  quality,
  audioOnly,
  signal,
  ffmpegPath,
  timeoutMs,
  cookieHeader,
  deps = {},
}) {
  // Optional injected implementations for offline tests (same pattern as
  // social-images' fetchImpl); production uses the real imported functions.
  const resolveProxyFn = deps.resolveYoutubeProxy ?? resolveYoutubeProxy
  const prepareDirFn = deps.prepareDownloadDirectory ?? prepareDownloadDirectory
  const classifyFn = deps.isSocialImagePost ?? isSocialImagePost
  const downloadImagesFn = deps.downloadSocialImages ?? downloadSocialImages
  const ytDlpJsonFn = deps.ytDlpJson ?? ytDlpJson
  const downloadMediaFn = deps.downloadMediaWithYtDlp ?? downloadMediaWithYtDlp

  const proxy = resolveProxyFn()
  if (!proxy) throw new Error(SOCIAL_PROXY_REQUIRED_MESSAGE)
  const directory = await prepareDirFn(downloadDir)
  const wrap = (result) => ({
    ...result,
    platform: socialPlatform,
    url: target.url,
    requestedUrl: requestedUrl.trim(),
    id: target.id ?? xOrIgId(target.url) ?? '',
  })
  const downloadImages = async () => {
    if (audioOnly) throw new Error('这是 X/Instagram 图片帖，没有音频可下载；请改用普通下载获取图片。')
    const images = await downloadImagesFn(target.url, { downloadDir: directory, proxy, quality, signal, cookieHeader })
    return wrap(await socialImageDownloadResult(images, directory, quality))
  }

  const kind = await classifyFn(target.url, { proxy, signal, cookieHeader })
  if (kind === 'x-image' || kind === 'instagram-image') return downloadImages()

  // Video (or unknown): let the bundled yt-dlp extract. One -J call gives
  // formats for the portrait-aware quality mapping, title/uploader metadata,
  // and a definitive "images only" signal for the fallback. The stored login
  // cookie (when present) is attached to this pre-probe too, so restricted
  // (private / age-gated / login-walled) videos are not rejected here before
  // ever reaching the cookie-bearing download below.
  let details
  try {
    details = await ytDlpJsonFn(target.url, { proxy, signal, platform: socialPlatform, cookieHeader })
  } catch (error) {
    if (isImageOnlyYtDlpError(error, kind)) return downloadImages()
    throw error
  }
  const mappedQuality = audioOnly ? quality : mapSocialQualityForOrientation(details?.formats, quality)
  let result
  try {
    result = await downloadMediaFn(target.url, {
      downloadDir: directory,
      quality: mappedQuality,
      audioOnly,
      platform: socialPlatform,
      cookieHeader,
      proxy,
      ffmpegPath,
      signal,
      timeoutMs,
    })
  } catch (error) {
    if (isImageOnlyYtDlpError(error, kind)) return downloadImages()
    throw error
  }
  const notes = []
  if (mappedQuality !== quality) {
    notes.push(`竖屏视频：请求画质 ${quality} 已按短边近似映射到 ${mappedQuality} 高度档（yt-dlp 高度过滤按长边计算）。`)
  }
  return wrap({
    ...result,
    title: typeof details?.title === 'string' ? details.title : '',
    author: typeof details?.uploader === 'string' ? details.uploader : '',
    notes,
  })
}

function xOrIgId(url) {
  return String(url ?? '').match(/\/status\/(\d+)/u)?.[1] ?? String(url ?? '').match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/u)?.[1]
}

export async function downloadVideoMedia({
  url,
  downloadDir,
  quality = '1080p',
  audioOnly = false,
  signal,
  ffmpegPath = 'ffmpeg',
  cookies,
  timeoutMs,
  enableSniffFallback = true,
  sniffTimeoutMs = 25000,
  deps = {},
} = {}) {
  if (typeof url !== 'string' || url.trim() === '') throw new Error('请提供要下载的视频或音频链接')
  const target = await resolveTarget(url, signal)
  if (target.platform === 'local') {
    throw new Error(
      '这是本地文件，已经在你的电脑上，不需要再下载；如要查看内容，请等用户在对话里明确要求后再用 watch_video 解析该文件。',
    )
  }
  if (target.type === 'note' || target.type === 'image') {
    throw new Error('图文笔记暂不支持只下载；如果用户确认要查看内容，请直接用 watch_video。')
  }
  const normalizedQuality = normalizeDownloadQuality(quality)

  // X (Twitter) / Instagram: public downloads, enhanced by a stored login cookie
  // when the user has signed in via the dedicated window. Images go to the
  // lightweight social-images module; videos reuse the bundled yt-dlp + FFmpeg
  // merge pipeline. Proxy is a precondition (both platforms are unreachable via
  // direct connection from mainland China).
  const socialPlatform = detectSocialPlatform(target.url)
  if (socialPlatform !== null) {
    const socialCookieHeader = socialPlatform === 'x' ? cookies?.x : cookies?.instagram
    return downloadSocialMedia({
      target,
      requestedUrl: url,
      socialPlatform,
      downloadDir,
      quality: normalizedQuality,
      audioOnly: audioOnly === true,
      signal,
      ffmpegPath,
      timeoutMs,
      cookieHeader: typeof socialCookieHeader === 'string' && socialCookieHeader.trim() !== '' ? socialCookieHeader : undefined,
      deps,
    })
  }

  const directory = await prepareDownloadDirectory(downloadDir)
  const cookieHeader =
    target.platform === 'bilibili'
      ? cookies?.bilibili
      : target.platform === 'douyin'
        ? cookies?.douyin
        : target.platform === 'x'
          ? cookies?.x
          : target.platform === 'instagram'
            ? cookies?.instagram
            : undefined
  const explicitProxyEnv = String(process.env.DSH_VIDEO_MODE_PROXY ?? '').trim() !== ''
  const domesticDirect =
    isLocalNetworkUrl(target.url) || ((target.platform === 'bilibili' || target.platform === 'douyin') && !explicitProxyEnv)

  const wrap = (result) => ({
    ...result,
    platform: target.platform,
    url: target.url,
    requestedUrl: url.trim(),
    id: target.id ?? '',
  })

  try {
    const result = await downloadMediaWithYtDlp(target.url, {
      downloadDir: directory,
      quality: normalizedQuality,
      audioOnly: audioOnly === true,
      platform: target.platform,
      cookieHeader,
      proxy: domesticDirect ? '' : undefined,
      ffmpegPath,
      signal,
      timeoutMs,
    })
    return wrap(result)
  } catch (ytdlpError) {
    const ytdlpMessage = String(ytdlpError?.message ?? ytdlpError)
    if (
      signal?.aborted ||
      enableSniffFallback === false ||
      ytdlpMessage.includes('下载已取消') ||
      ytdlpMessage.startsWith('只下载音频并转成 MP3 需要本机安装 FFmpeg')
    ) {
      throw ytdlpError
    }

    // Stage 2: CocoCut-style browser network-media sniffing (backend only).
    let sniffed
    try {
      sniffed = await sniffPageMedia(target.url, {
        timeoutMs: sniffTimeoutMs,
        cookieHeader,
        cookieDomains:
          target.platform === 'bilibili'
            ? ['.bilibili.com']
            : target.platform === 'douyin'
              ? ['.douyin.com']
              : target.platform === 'x'
                ? ['.x.com', '.twitter.com']
                : target.platform === 'instagram'
                  ? ['.instagram.com']
                  : [],
        proxy: domesticDirect ? '' : undefined,
        audioOnly: audioOnly === true,
        signal,
        fallbackDir: directory,
      })
    } catch (sniffError) {
      throw new Error(
        `直接下载未能成功（${shortMessage(ytdlpError)}），浏览器抓流也没启动成功（${shortMessage(sniffError, 120)}）。请确认链接能在浏览器里正常播放，或检查网络/代理后重试。`,
      )
    }

    const candidates = Array.isArray(sniffed?.candidates) ? sniffed.candidates : []
    if (candidates.length === 0) {
      throw new Error(
        `没能在该页面找到可直接下载的视频/音频流（原解析错误：${shortMessage(ytdlpError)}）。可能页面需要登录、视频加密或当前无法播放；若需要登录的平台（如 B 站/抖音），可在设置页先扫码登录后再试。`,
      )
    }

    const failureReasons = []
    for (const candidate of candidates.slice(0, 4)) {
      if (signal?.aborted) throw new Error('下载已取消')
      const candDirect = domesticDirect || isLocalNetworkUrl(candidate.url)
      const cProxy = candDirect ? '' : undefined
      try {
        const result = await downloadMediaWithYtDlp(candidate.url, {
          downloadDir: directory,
          quality: normalizedQuality,
          audioOnly: audioOnly === true,
          platform: target.platform,
          cookieHeader,
          extraCookieHeader: cookieHeader,
          proxy: cProxy,
          referer: sniffed.finalUrl || target.url,
          userAgent: SNIFF_USER_AGENT,
          ffmpegPath,
          signal,
          timeoutMs,
        })
        return wrap(result)
      } catch (candidateError) {
        failureReasons.push(shortMessage(candidateError, 110))
      }
      if (!candDirect) continue
      if (candidate.kind === 'hls') {
        // Extensionless / API m3u8 URLs need FFmpeg's HLS demuxer directly.
        try {
          const result = await downloadHlsViaFfmpeg(candidate.url, {
            directory,
            referer: sniffed.finalUrl || target.url,
            userAgent: SNIFF_USER_AGENT,
            cookieHeader,
            quality: normalizedQuality,
            audioOnly: audioOnly === true,
            ffmpegPath,
            signal,
            timeoutMs,
          })
          return wrap(result)
        } catch (hlsError) {
          failureReasons.push(shortMessage(hlsError, 110))
          continue
        }
      }
      // Direct HTTP stream download fallback (handles extensionless / token URLs).
      try {
        const result = await downloadDirectStreamToFile(candidate.url, {
          directory,
          referer: sniffed.finalUrl || target.url,
          userAgent: SNIFF_USER_AGENT,
          cookieHeader,
          quality: normalizedQuality,
          audioOnly: audioOnly === true,
          ffmpegPath,
          signal,
          timeoutMs,
        })
        return wrap(result)
      } catch (streamError) {
        failureReasons.push(shortMessage(streamError, 110))
      }
    }

    throw new Error(
      `已抓到页面媒体流但下载未完成（${shortMessage(failureReasons.slice(0, 3).join('；'), 280)}；最初解析错误：${shortMessage(ytdlpError, 100)}）。`,
    )
  }
}
