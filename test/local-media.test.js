import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  readVideoEvidence,
  renderValue,
  resolveTarget,
  setLibraryRoot,
  watchVideo,
} from '../watch-core.js'
import { videoJumpUrl } from '../video-knowledge.js'
import { downloadVideoMedia } from '../video-download.js'

test('download-only refuses local files (they are already on this machine)', async (t) => {
  const { base, clip } = await fixture(t)
  await assert.rejects(
    () => downloadVideoMedia({ url: clip, downloadDir: join(base, 'downloads') }),
    /不需要再下载/u,
  )
})

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-local-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const clip = join(base, 'my clip.mp4')
  const voice = join(base, 'voice.m4a')
  const text = join(base, 'notes.txt')
  const dirMedia = join(base, 'folder.mp4')
  await writeFile(clip, Buffer.alloc(256, 1))
  await writeFile(voice, Buffer.alloc(128, 2))
  await writeFile(text, 'not media')
  await mkdir(dirMedia)
  return { base, clip, voice, text, dirMedia }
}

test('resolveTarget recognizes local video/audio paths and file URLs', async (t) => {
  const { clip, voice } = await fixture(t)
  const video = await resolveTarget(clip)
  assert.equal(video.platform, 'local')
  assert.equal(video.type, 'video')
  assert.equal(video.id, 'my clip.mp4')
  assert.equal(video.url, pathToFileURL(clip).href)
  assert.equal(video.resolvedUrl, video.url)
  assert.equal(video.localPath, clip)

  const audio = await resolveTarget(`"${voice}"`)
  assert.equal(audio.platform, 'local')
  assert.equal(audio.type, 'audio')
  assert.equal(audio.url, pathToFileURL(voice).href)

  const fromUrl = await resolveTarget(pathToFileURL(voice).href)
  assert.equal(fromUrl.platform, 'local')
  assert.equal(fromUrl.type, 'audio')
  assert.equal(fromUrl.url, pathToFileURL(voice).href)
  assert.equal(fromUrl.localPath, voice)

  const videoFromUrl = await resolveTarget(pathToFileURL(clip).href)
  assert.equal(videoFromUrl.id, 'my clip.mp4')
  assert.equal(videoFromUrl.url, video.url)
})

test('resolveTarget rejects bad local paths and unsupported types clearly', async (t) => {
  const { base, text, dirMedia } = await fixture(t)
  await assert.rejects(() => resolveTarget(join(base, 'missing.mp4')), /找不到本地文件/u)
  await assert.rejects(() => resolveTarget(dirMedia), /不是一个文件/u)
  await assert.rejects(() => resolveTarget(text), /不支持的本地媒体类型/u)
  await assert.rejects(() => resolveTarget('relative-clip.mp4'), /绝对路径/u)
  await assert.rejects(async () => resolveTarget(pathToFileURL(join(base, 'missing-file.mp3')).href), /找不到本地文件/u)
  await assert.rejects(() => resolveTarget('   '), /请提供一个视频链接/u)
})

test('local file jump links are left unchanged', () => {
  const url = 'file:///C:/Videos/demo.mp4'
  assert.equal(videoJumpUrl(url, 42), url)
})

const ffmpegReady = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0
const ffprobeReady = spawnSync('ffprobe', ['-version'], { windowsHide: true }).status === 0

function makeMedia(ffmpeg, args) {
  const made = spawnSync(ffmpeg, args, { windowsHide: true })
  assert.equal(made.status, 0, `ffmpeg failed: ${made.stderr}`)
}

test('local video: probeOnly, fullStudy contact sheets, cached evidence and notes', { skip: !ffmpegReady || !ffprobeReady }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-local-video-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const clip = join(base, '本地演示.mp4')
  makeMedia('ffmpeg', ['-y', '-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15', '-t', '4', '-pix_fmt', 'yuv420p', clip])
  const library = join(base, 'library')
  setLibraryRoot(library)

  // probeOnly must not create a library entry.
  const probe = await watchVideo({ url: clip, probeOnly: true, acceptLongVideo: true }, { signal: AbortSignal.timeout(60000), ffmpegPath: 'ffmpeg' })
  assert.equal(probe.platform, 'local')
  assert.equal(probe.type, 'video')
  assert.ok(probe.duration > 3.5 && probe.duration < 4.5)
  assert.equal(probe.title, '本地演示.mp4')
  assert.equal(probe.probe.kind, 'video')
  assert.ok(probe.probe.fullStudyFrames > 0)
  assert.deepEqual(await readdir(library).catch(() => []), [])

  const attached = []
  const saveImage = async (data, name, mediaType = 'image/jpeg') => {
    const ref = { attachmentId: `att-${attached.length + 1}`, mediaType, bytes: data.length, width: 800, height: 450, name }
    attached.push(ref)
    return ref
  }
  const info = await watchVideo(
    { url: clip, fullStudy: true, transcribe: false, acceptLongVideo: true },
    { signal: AbortSignal.timeout(120000), ffmpegPath: 'ffmpeg', saveImage },
  )
  assert.equal(info.platform, 'local')
  assert.ok(info.frames.length >= 6)
  assert.ok(info.sheets.length >= 1)
  assert.equal(info.sheets[0].cells, Math.min(6, info.frames.length))
  assert.equal(info.frames[0].image, undefined, 'individual frame attachments are dropped when sheets are used')
  const blocks = renderValue(info)
  assert.match(blocks[0].text, /【本地】本地演示\.mp4/u)
  const images = blocks.filter((block) => block.type === 'image')
  assert.equal(images.length, info.sheets.length)
  assert.ok(images.every((block) => block.attachment.mediaType === 'image/jpeg'))

  const evidence = await readVideoEvidence(
    { url: clip, times: [1], radius: 5 },
    { signal: AbortSignal.timeout(60000), ffmpegPath: 'ffmpeg', saveImage },
  )
  assert.equal(evidence.evidence.length, 1)
  assert.equal(evidence.evidence[0].error, undefined)
  assert.ok(evidence.evidence[0].frame.image !== undefined)
  assert.equal(evidence.evidence[0].jumpUrl, pathToFileURL(clip).href)
  // The source file must still exist and be untouched.
  const source = await readdir(base)
  assert.ok(source.includes('本地演示.mp4'))
})

test('local audio: duration probing and speech transcription pipeline', { skip: !ffmpegReady || !ffprobeReady }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'dsh-vm-local-audio-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const audio = join(base, 'narration.wav')
  makeMedia('ffmpeg', ['-y', '-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'pcm_s16le', audio])
  const library = join(base, 'library')
  setLibraryRoot(library)

  let resolveCalls = 0
  let transcribeCalls = 0
  const speech = {
    snapshot: () => ({ providers: [{ id: 'fake-provider', preparation: { phase: 'ready' } }] }),
    resolve: (input) => {
      resolveCalls += 1
      assert.ok(input.audio instanceof Uint8Array && input.audio.length > 100)
      return { provider: { info: { id: 'fake-provider' } } }
    },
    transcribe: async () => {
      transcribeCalls += 1
      return { text: 'fake transcript from local audio' }
    },
  }
  const info = await watchVideo(
    { url: audio, transcribe: true, acceptLongVideo: true },
    { signal: AbortSignal.timeout(60000), ffmpegPath: 'ffmpeg', speech },
  )
  assert.equal(info.platform, 'local')
  assert.equal(info.type, 'audio')
  assert.ok(info.duration > 2.5 && info.duration < 3.5)
  assert.equal(info.frames.length, 0)
  assert.ok(info.progress !== undefined)
  assert.equal(transcribeCalls, 1)
  assert.ok(resolveCalls === 1)
  assert.match(info.transcript, /fake transcript from local audio/u)
  assert.equal(info.speech.transcribed, 1)
  const blocks = renderValue(info)
  assert.match(blocks[0].text, /【本地 · 纯音频】narration\.wav/u)
  assert.match(blocks[0].text, /fake transcript from local audio/u)
})
