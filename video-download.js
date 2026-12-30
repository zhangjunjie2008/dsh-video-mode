/**
 * Download-only path: save a remote video/audio file to the user's download
 * directory without extracting frames, transcribing, reading its content or
 * writing anything into the video library / knowledge base.
 *
 * The agent only calls this when the user asks to download (for example at
 * the first parse-confirmation step). After it returns, the agent must stop
 * and wait for the user's explicit reply before accessing the downloaded file
 * through watch_video or any other content-reading tool.
 */
import { prepareDownloadDirectory } from './library-dir.js'
import { resolveTarget } from './watch-core.js'
import { downloadMediaWithYtDlp, normalizeDownloadQuality } from './youtube.js'

export async function downloadVideoMedia({
  url,
  downloadDir,
  quality = '1080p',
  audioOnly = false,
  signal,
  ffmpegPath = 'ffmpeg',
  cookies,
  timeoutMs,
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
  const directory = await prepareDownloadDirectory(downloadDir)
  const cookieHeader =
    target.platform === 'bilibili' ? cookies?.bilibili : target.platform === 'douyin' ? cookies?.douyin : undefined
  const result = await downloadMediaWithYtDlp(target.url, {
    downloadDir: directory,
    quality: normalizedQuality,
    audioOnly: audioOnly === true,
    platform: target.platform,
    cookieHeader,
    ffmpegPath,
    signal,
    timeoutMs,
  })
  return {
    ...result,
    platform: target.platform,
    url: target.url,
    requestedUrl: url.trim(),
    id: target.id ?? '',
  }
}
