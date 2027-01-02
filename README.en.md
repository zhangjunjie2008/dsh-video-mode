# dsh-video-mode

[中文](README.md) · [Releases](https://github.com/zhangjunjie2008/dsh-video-mode/releases) · [Issues](https://github.com/zhangjunjie2008/dsh-video-mode/issues)

A DeepSeek Harness **video mode** plugin: turn a pasted video link into an agent workflow that can watch, remember, plan, and carry out tutorials, or download X / Instagram videos and images without letting the download URL reach the model.

It adds a **Video mode** to DSH's mode selector. Only agents using that mode get the `watch_video` and `video_notes` tools; standard mode does not pay the image/tool token cost.

**Supported platforms**: Bilibili, Douyin (videos / image posts), **YouTube** (watch, youtu.be, Shorts, live, embed), direct video/audio URLs, and **local video/audio files** (absolute path or `file:///` link). **X (Twitter) / Instagram videos and images support download-only** (proxy required; public content works anonymously and restricted content can use your login state), not `watch_video` parsing. Other web pages currently return title and description only. The top of **Settings → Video mode** shows the same platform list and account notes; YouTube and local files need no sign-in, while Bilibili / Douyin sign-in improves success for restricted content.

> This is an unofficial community plugin, not affiliated with or endorsed by DeepSeek, Bilibili, Douyin, X, Instagram, or their affiliates.

![Cost estimate: built-in DeepSeek model and speech price presets](assets/screenshot-1.png)

![Watching and transcription: frames per batch, density, parse level and speech provider](assets/screenshot-2.png)

## Why a video *mode*?

Plenty of plugins summarize videos or turn them into notes. dsh-video-mode goes further: it connects a tutorial you have understood to the work of actually getting it done.

1. **Understand** — sampled frames plus narration transcription, aligned to timestamps.
2. **Plan** — a structured tutorial plan where every step carries a video timestamp, target, input, expected result, acceptance check, failure fallback, and status.
3. **Do and verify** — ask the agent to “do it like that video”; it reads the saved plan back, drives browser, desktop and file tools step by step, and records what passed.
4. **Keep the record** — notes, steps, timestamps and verification results stay in a local video library that survives sessions and can be exported.

It focuses on **Bilibili, Douyin (including Douyin image posts), YouTube, direct video URLs, and local media files**, supports **download-only X / Instagram videos and images**, and uses DSH's official speech-recognition service for optional narration transcripts.

## Features

### Watch videos

- Bilibili and Douyin videos, Douyin image posts, **YouTube videos** (watch, youtu.be, Shorts, live, embed), direct video/audio URLs and **local video/audio files**. Other sites keep the generic page-metadata fallback.
- Reads titles, authors, durations, descriptions, stats, hot comments, subtitles, and danmaku when the platform makes them available. For YouTube it reads title, channel, duration, publish date, description, tags, views/likes/comments count and captions (no hot comments or danmaku).
- Samples real frames in chronological order for vision-capable models, at up to 1600px wide. Standard and Dense passes now return **overview contact sheets** by default: every 6 frames are tiled into one 2×3 sheet (about 800px cells, row-major, order in `sheets[].labels`). Covers the whole timeline at roughly 1/6 of the image tokens; pass `contactSheet:false` to return individual high-resolution frames.
- Normal viewing stays paginated. Tutorials can use `fullStudy: true` to cover the whole video in one call, returning roughly 90–120 frames (fewer for short clips; about 15–20 overview sheets).
- **Text first**: `watch_video({url, textOnly:true, transcribe:true})` reads subtitles and the narration transcript without extracting or viewing frames, for a cheap first pass that builds a timeline. The result carries `textOnly` and is never treated as having watched the video; use on-demand evidence for visuals.
- Probe before spending: `watch_video({url, probeOnly: true})` reads only basic info, media type, duration, and a consumption estimate (full-study frames, pagination batches, and transcription audio minutes). It does not extract frames, download images, transcribe, return descriptions/comments/subtitles, or write to the video library. Parse only after the user confirms.
- Cost estimate: built-in DeepSeek API price presets let you choose DeepSeek V4.1 Flash / V4 Pro input rates (peak, off-peak, or automatic), and DeepSeek ASR's limited-time 50% off rate, list price, or local SenseVoice free. Custom rates are still available. Probes include estimated tokens, a **visual input reference** (input tokens of parsing calls only — not a whole-round bill) and a **rough whole-round range** (about 2.5–6× the reference with a floor; it tries to cover the system prompt, model reasoning/replies, tool calls, note generation and repeated cached context) for the Standard, paginated, Dense, and Efficient plans, plus the optional speech cost. The whole-round range excludes speech transcription and can be far off depending on model, reasoning effort, cache hits and step count; prices and peak windows can change, and the provider's bill is authoritative. See “Cost estimate and built-in pricing” below.
- Long videos are not rejected: videos over 60 minutes, or with an unknown duration, return only the probe estimate until the user explicitly agrees. After agreement, pass `acceptLongVideo: true` to parse. A single `fullStudy` call still covers the timeline with roughly 90–120 frames (as overview sheets by default); use pagination, segments or on-demand evidence for finer coverage, which costs more.
- The **Parse level** menu at the bottom left of the composer (Video mode only): **Auto** probes first and parses on demand; **Standard** covers the whole video in one call (roughly 90–120 frames, overview sheets by default); **Dense** parses in high-density segments, about 300 frames at most 20 per call, overview sheets by default, continuing until the whole video is covered; **Efficient** uses the fewest tokens — low-resolution (640px) candidate frames deduplicated by visual change, keeping only genuinely different frames (up to ~40, or ~16 anchors when subtitles or explicitly enabled transcription carry the content), text-first when subtitles or enabled transcription exist, and OCR of on-screen text when an OCR engine is installed. Any level can fetch an individual frame at a timestamp as evidence or re-view a segment in high resolution via `start`/`end`. The choice is saved as the default for every `watch_video` call.
- After speech recognition is enabled (see “Enable narration transcription” below), narration is transcribed with timestamps and cached in 60-second chunks.
- Pasting a Douyin share message turns its link into a clickable video chip and folds the caption into DSH's native quote style.

### YouTube support (bundled yt-dlp, works out of the box)

- The plugin **bundles yt-dlp 2026.12.12**: Windows ships `vendor/yt-dlp/yt-dlp.exe` (standalone executable); macOS/Linux ships `vendor/yt-dlp/yt-dlp` (Python zipapp, requires `python3`). No separate install is needed. Override with `DSH_VIDEO_MODE_YTDLP` or `YT_DLP_PATH`, or put yt-dlp on `PATH`. If yt-dlp is unavailable or fails, the plugin falls back to YouTube's native page JSON (ANDROID/IOS Innertube), which still provides metadata, captions and media streams.
- Supported links: `youtube.com/watch?v=…`, `youtu.be/…`, `youtube.com/shorts/…`, `youtube.com/live/…`, `youtube.com/embed/…`, `youtube-nocookie.com/embed/…`, `m.youtube.com`, `music.youtube.com`. Playlists and channel pages are rejected with a clear message — open a specific video first.
- Caption priority: **manual Simplified Chinese → manual Traditional Chinese → auto-generated Chinese → manual English → auto-generated English → other manual → other auto**. Captions are stored in the video library's `transcript.json` as ~15-second timestamped blocks (`source: captions`), used by `textOnly`, `video_notes(search)`, `video_notes(evidence)` narration windows and `read`. `info.subtitle` shows at most ~12,000 characters (noted when truncated); the full blocks remain cached for search and evidence.
- Visuals: the highest H.264 MP4 video stream up to 1080p is used for frame extraction (avc1 preferred; another available video stream otherwise), still scaled to at most 1600px. Standard/Dense 6-frame overview sheets, on-demand evidence frames and normal per-frame viewing all work unchanged. Speech transcription uses a dedicated audio stream (m4a/AAC preferred, otherwise another audio stream or a progressive format with audio) and only runs when captions are missing or you explicitly pass `transcribe:true`.
- Proxy: the **Windows system proxy** is detected automatically and used for YouTube pages, captions and ffmpeg streams; you can also set `DSH_VIDEO_MODE_PROXY` (standard `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` variables are honoured too). Only HTTP/HTTPS proxies are supported; if your proxy is SOCKS-only, enable its HTTP mixed port. When YouTube is unreachable the error says so and suggests checking the network/proxy — it never invents content.
- Limits: YouTube hot comments/danmaku are not read; videos requiring sign-in, age verification, membership or region access may return only metadata or fail clearly. The plugin does not bypass YouTube restrictions. YouTube endpoints change; the bundled yt-dlp is pinned, so point `DSH_VIDEO_MODE_YTDLP` at a newer version or update the plugin.
- Privacy: YouTube features contact `youtube.com`, `googlevideo.com`, `ytimg.com` and related third-party hosts directly; your proxy/VPN rules apply. The bundled yt-dlp is third-party software under the Unlicense (see `THIRD_PARTY_NOTICES.md`).

### X / Instagram video and image downloads

- **Usage**: paste an `x.com` / `twitter.com` status link or an Instagram `/p/`, `/reel/`, `/reels/`, or `/tv/` post link and explicitly ask to “download this”, “download only”, or “download it for me”. These links use the `download_video` download-only flow; **they are not `watch_video` parsing platforms**. Downloading never reads the post, extracts frames, transcribes, or writes to the video library just to save the media.
- **Videos and images**: X videos can be downloaded at up to **4K** when offered by the source, and Instagram videos at up to **1080×1920** (portrait; separate audio/video streams require local FFmpeg for muxing). Use `quality: '2160p'` or `'best'` to prefer the highest available quality. X images are saved as **originals** through the `pbs.twimg.com` `name=orig` URL. Instagram images use the public media redirect, capped at 1080px (the IG feed limit, **not the original uploaded file**); carousel posts currently download the first image only. Image posts do not support `audioOnly`.
- **What watermark-free means**: when the source offers a watermark-free media file, the plugin saves it directly and adds no watermark. A watermark already burned into the picture, or present in the only stream offered by the player, remains in the download; the plugin does not erase it with image processing. Actual resolution, media type and availability depend on the source, post type and account permissions.
- **A proxy is required**: X / Instagram downloads need an **HTTP/HTTPS proxy** that can reach those platforms. Set `DSH_VIDEO_MODE_PROXY=http://127.0.0.1:<port>` (`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` are also honored), or use the automatically detected Windows system proxy. With a SOCKS-only proxy, enable its HTTP mixed port. Without a usable proxy the error clearly reports an unreachable network rather than incorrectly asking you to sign in.
- **Public content needs no sign-in**: anonymously accessible content downloads without an account. For private-account, age-restricted, login-walled or other restricted content that your own account is authorized to access, click **Log in** on the X or Instagram card under **Settings → Video mode → Platform accounts**. The plugin opens a **dedicated browser window with no debugging port** (using a persistent profile directory by default; the login browser and profile directory are configurable in Settings) where you sign in once. **Close the window when you are done** — the plugin then reads and decrypts the cookies from that profile locally (Windows DPAPI + AES-GCM) and stores them in DSH's credential store for later downloads. When verification succeeds the account card shows your username and UID. Anonymous public downloads are unaffected by whether you sign in.
- **No access-control bypass**: login state only uses the permissions your own account already has; it does not make every private, paid or region-restricted post downloadable. The plugin does not bypass CAPTCHAs, 2FA, DRM or platform authentication. You must complete those challenges yourself, and DRM-protected content is not cracked.

### Local video / audio files

- Pass the **absolute path** of a local video or audio file to `watch_video`, for example `C:\Videos\demo.mp4`, `/home/me/demo.mkv`, or a `file:///C:/Videos/demo.mp4` / `file:///home/me/demo.mkv` link; quoted paths work too. **Relative paths are not supported** — provide an absolute path. A missing path, a directory, or an unsupported extension produces a clear error.
- Supported extensions: video `mp4 / m4v / webm / mov / mkv / avi / flv / m3u8 / ts / wmv / mpg / mpeg / 3gp`; audio `mp3 / m4a / wav / aac / flac / ogg / opus / wma / aiff / aif / m4b / amr / ac3`. Actual decoding depends on the local FFmpeg/ffprobe build.
- Local files use the same full workflow: `probeOnly` (ffprobe duration + cost estimate), long-video confirmation, `textOnly` (usually empty because local files have no subtitles), Standard/Dense 6-frame overview sheets, normal per-frame paging, Efficient dedup, on-demand `video_notes(action="evidence")`, video-library storage, `search`, `read`, execution plans and progress checks.
- Audio-only files are handled as `audio`: there are no frames, so narration transcription (with a configured and ready speech provider) is the main content channel; visual modes (`fullStudy`/`denseStudy`) do not apply.
- Probing, frame extraction, contact sheets, caching and search stay on this machine; **the original file is never moved, modified or copied into the video library** — only frame images, transcripts and notes are stored. When narration transcription is enabled with a cloud speech provider, audio chunks are sent to that provider under its billing/privacy rules; without transcription, no audio is uploaded.
- On-demand evidence reuses cached frames first. Keep the source file in place if you may need to extract uncached timestamps later; if it is moved or deleted, cached frames, transcripts and notes remain readable but new timestamps cannot be extracted.

### Download only (no parsing) and the download directory

- When you explicitly ask to download (“download this video”, “download only”, “download it for me”), the agent **does not probe or read anything**: it does not call `watch_video` (not even `probeOnly`), does not read the title, duration, description, captions, comments, frames, or fees, and directly calls `download_video` to save the file to the download directory. After downloading it only reports the saved path, file name and size.
- **Download privacy red line: the URL never enters the model.** When a user message contains both a video URL and an affirmative download intent (“download”, “download only”, “download it for me”), the Host's `agent/pre-step` hook strips the URL before the message reaches the model, performs the download directly in the backend, and replaces the original message with a minimal result placeholder. The model sees only the remaining non-URL user text, saved directory, file name, size, or a sanitized error — **never the URL or video metadata**. Negations (“do not download”) and questions (“can you download it?”) do not trigger this path; parse requests continue through the normal parsing flow.
- Only when you send a bare link without saying whether to parse or download does the agent first probe with `watch_video({url, probeOnly:true})`, report duration and estimated cost, and ask you to choose explicitly:
  - **Parse the video**: call `watch_video` to extract frames / read captions / transcribe (per parse level and settings) and write the video library / knowledge base; this may spend model tokens and speech fees.
  - **Download only**: call `download_video` to save the original file to the download directory. It does **not** read the content, extract frames, transcribe, parse, or write to the video library / knowledge base.
- Without your explicit choice, the agent neither parses nor downloads; asking only for a download never triggers parsing, and asking for parsing never triggers a download behind your back.
- Tool: `download_video({url, quality?, audioOnly?})`. `quality` defaults to `1080p`, options `360p / 480p / 720p / 1080p / 1440p / 2160p / best`. With FFmpeg installed it merges up to the chosen height (H.264 MP4 preferred); **without FFmpeg it automatically picks a single-file progressive format with audio** (direct MP4 and progressive sources download fine; when a site like YouTube only serves separate audio/video streams it stops with a clear message to install FFmpeg rather than saving a silent video). `audioOnly:true` downloads audio only and converts it to MP3 (requires FFmpeg; if FFmpeg is missing it stops with a clear message before downloading). Loopback and private-LAN hosts (`127.0.0.1`, `localhost`, private IPs) bypass the system proxy automatically. Universal download across platforms (CocoCut-style stream sniffing under the hood): tries the bundled yt-dlp first (1800+ extractors, YouTube, Bilibili, Douyin, direct media URLs, m3u8/mpd streams). When yt-dlp cannot handle a site (niche sites, JS-injected players, extensionless media URLs), the tool automatically launches a temporary headless Edge/Chrome browser in the background to observe real media stream requests (mp4/m3u8/mpd/audio) and downloads them with Referer/User-Agent/Cookie (merging m3u8 via FFmpeg). All of this runs inside the backend tool — the model only receives the saved path/size and never reads page text or frames. Douyin image posts and local files are not supported / not needed. If Bilibili / Douyin cookies are configured, they are used through a temporary yt-dlp cookie file that is deleted right after the download.
- After downloading, the agent only reports the saved path, file name and size and must stop. It does **not** automatically call `watch_video`, `read` or any other tool to access the downloaded file's contents. Only when you explicitly reply in the conversation asking to parse, play or summarize that file may the local path be passed to `watch_video` — at that point its content is read and written to the library / knowledge base.
- The download directory is configured under **Settings → Video mode → Download settings**: clicking the **folder icon** on the right of the input opens a directory browser dialog **positioned at the currently selected folder** (the path in the input if present, otherwise the current effective download directory). Inside the dialog you can click subfolders to enter them, go Up / pick a drive / go Home, or type an absolute path and press Enter, then click “Select this folder” to fill the input (then click “Save download directory” to apply; missing folders are created automatically). The dialog also has an “Open in file manager” button that opens that folder directly in the OS file manager without reading any media. Default: `~/Downloads/dsh-video-mode` (on Windows typically `C:\\Users\\<name>\\Downloads\\dsh-video-mode`).
- **Honest limits on quality, watermarks and DRM**: `quality` goes up to `2160p` or `best` (preferring the highest source quality available), but we do not guarantee maximum original quality on every site or account tier; browser stream sniffing captures the stream currently playing in the page player. Watermarks: some links resolve to watermark-free sources, but if the player itself plays a watermarked stream or a watermark is burned into the video, the downloaded file keeps it — no download tool removes burned-in watermarks. DRM-protected paid movies/courses are not bypassed.
- Downloads use the bundled yt-dlp plus built-in browser media-stream sniffing fallback — no browser extension installation required (sniffing uses your local Edge/Chrome in a temporary headless window; override browser path with `DSH_VIDEO_MODE_BROWSER`). Simple direct/progressive downloads do not strictly need FFmpeg; merging separate streams, HLS muxing and MP3 conversion do. Downloads still make network requests to the source site.

### Search, evidence, and cross-video comparison

The video library automatically indexes each video's transcript chunks, summary, key points, steps, commands and execution plan:

- `video_notes(action="search", query="how to create a character sheet")` searches transcripts, notes and execution steps across all videos. Chinese is indexed with character bigrams and English with words using BM25. Each hit carries the video title, timestamp, a clickable jump link (Bilibili keeps params such as `p` and adds `t=`; Douyin gets `t=`; other links use `#t=`), and for plan steps the step number and status. Pass `url` to scope to one video; `limit` defaults to 8 and caps at 20.
- `video_notes(action="evidence", url, times=[12.5, 65], radius=30)` returns the **high-resolution original frame** at each requested second (up to 8 timestamps) plus the nearby narration transcript and related execution steps. Cached frames are reused; missing timestamps are extracted exactly from the source and added to the cache.
- `video_notes(action="evidence", url, step=3)` takes evidence at the video timestamp of execution step 3 — linking plan step → original frame + narration + verification result.
- Cross-video comparison no longer needs re-watching: use `search` to find the relevant passages, then `read` each plan to compare approaches and differences.
- For details prefer `search` → `evidence` instead of re-parsing the whole video; cite the video title and timestamp.

### Turn tutorials into execution plans

`video_notes` stores durable notes in a local video library:

- Summary, steps, key points, and commands for ordinary videos.
- Structured tutorial plans: goal, prerequisites, and per-step time point, action, target, input, expected result, verification, fallback, and status.
- Long plans can be saved incrementally: at most two steps per call, with later batches appended via `appendExecutionSteps`. Short fields avoid oversized tool arguments.
- Save and progress receipts are compact (counts, progress, next step) and no longer reprint the whole plan; use `action="read"` when the full plan is needed.
- Progress states: `pending`, `in_progress`, `done`, `blocked`, `skipped`.
- Marking a step `done`, `blocked`, or `skipped` requires a non-empty `result` with actual verification evidence or a reason.
- “Do what that video showed” starts by reading the saved plan, checking the environment, showing the plan to the user, and then executing and verifying step by step. Before a step, `evidence(..., step=N)` can re-check the original frame and narration so the agent does not act from memory.

### Deliverable file cards

- Files produced after following a tutorial (APK, source archive, images, README, documents) can be delivered with DSH's native `present` tool. Each file appears as a card with its name, a one-line description, and open/reveal controls, instead of only a path in the reply.
- To export notes, say “export the video notes as a file”. The agent calls `video_notes(action=export)` to merge all notes into one Markdown file, then uses `present` to show it. The settings-page export remains available.
- Cards record file paths rather than copying contents. Keep source files in place; a moved or deleted file cannot be opened from its card.

### Settings page

Under **Settings → Video mode** you can sign in to Bilibili by QR or to Douyin with a browser-assisted QR flow, and open dedicated X / Instagram browser windows to sign in once and save cookies automatically for restricted downloads (public content still needs no sign-in). You can also enable or choose a speech provider and viewing preferences, choose DeepSeek model/speech price presets or custom rates, manage and migrate the local library, clear cached frames/transcripts, export notes, and run read-only `agent-desktop` diagnostics. When no speech service is detected, the settings page shows the exact enablement steps.

Both the **video library directory** and **download directory** inputs have a single **folder icon** on the right. Clicking it opens the built-in directory browser dialog **positioned at the currently selected folder**, where you can:

- enter subfolders, click Up / a drive letter (`C:\`, `D:\`, … on Windows) / Home, or type an absolute path and press Enter;
- click “Select this folder” to fill the input (then click “Switch directory / Migrate and switch” or “Save download directory” to apply), or Cancel;
- click “Open in file manager” to open that folder in the system file manager (opens the folder only, reads no media content).

If the Host backend has not been restarted into a version that provides `listDirectory` yet, the dialog clearly asks you to fully restart DSH and offers an optional “Use system folder picker” button rather than silently opening a mismatched dialog.

## Installation

Requires DSH `0.4.0-rc.1` (`engines.dsh`: `^0.4.0-rc.1`).

### Install from the GitHub Release

Use the DSH CLI to install the prebuilt package:

```sh
dsh plugin --profile <your-profile> add https://github.com/zhangjunjie2008/dsh-video-mode/releases/download/v1.22.1/dsh-video-mode-1.22.1.tgz
```

Once the plugin is listed in the market, you can also search for `dsh-video-mode` in the DSH plugin market.

Restart DSH completely, then switch the mode selector under the composer to **Video mode**.

### Enable narration transcription

Speech recognition is **not bundled with Video mode**. You first need a DSH plugin that provides the `speechToText` service. The simplest option is DSH's own experimental **Voice input** plugin:

1. Open **Plugins → Experimental → Voice input** and turn on **Enable plugin**.
2. Pick a recognizer:
   - **DeepSeek cloud recognition** needs a DeepSeek account sign-in (**Settings → Account and balance**) or `DEEPSEEK_API_KEY` configured. Audio is sent to DeepSeek's speech recognition API and may be billed by duration.
   - **Local SenseVoice** needs no cloud account, but you must download the model from the Voice input plugin's settings as instructed.
3. Restart DSH completely.
4. Open **Settings → Video mode → Watching and transcription**:
   - Leave **Speech provider** on **Automatic**, or choose a specific recognizer. Seeing a recognizer here means DSH has loaded it.
   - For reliable narration transcription of tutorials and talking-head videos, set **Narration transcription** to **Always**. **Automatic fallback** transcribes only when no usable frames are available, so ordinary videos are not transcribed by default. You can also ask the agent in chat to transcribe the narration for a single call.
5. If this area keeps saying “No speech recognition service detected”, first check that Voice input is actually enabled and that DSH was fully restarted. Video mode does not install speech plugins; any DSH plugin that provides `speechToText` can be used.

### Cost estimate and built-in pricing

DeepSeek Harness itself is free; costs come from the model and speech APIs you connect. Video mode embeds DeepSeek's official prices (captured 2026-12-28 from [DeepSeek Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/)). Under **Settings → Video mode → Cost estimate** you can pick a preset or switch to **Custom** and enter any rate.

**Model input rate** (cache miss, CNY per million tokens):

| Preset | Peak | Off-peak |
|---|---|---|
| DeepSeek V4.1 Flash | 2 | 1 |
| DeepSeek V4 Pro | 9 | 4.5 |

- Auto peak/off-peak uses Beijing time: Monday-Friday 09:00–12:00 and 14:00–18:00 are peak; all other times (including weekends) are off-peak at half the peak rate.
- **Chinese public holidays are not embedded**: choose the model's Off-peak preset on those days.
- Video frames are newly sent input and are normally priced at cache miss; choose Custom if your requests hit cache or use another model.
- DeepSeek V4 Pro does not support vision; use V4.1 Flash or another vision-capable model when Video mode needs to view frames.
- **Two different scopes — do not mix them up**:
  - **Visual input reference**: estimates only the frames/text input tokens sent by parsing calls; it excludes model replies, note generation and repeated context in later turns. Standard/Dense assume 6-frame overview sheets by default (about 1017 tokens per sheet for 1920×1080); with `contactSheet:false`, individual high-resolution frames cost about 882 tokens each.
  - **Rough whole-round range**: about 2.5–6× the visual input reference with a floor (for example ¥0.18 reference → about ¥0.45–1.08). It tries to include the initial system prompt and tool definitions, model reasoning/replies, tool calls, note generation and repeated cached input; it can be far off depending on model, reasoning effort, cache hits, output length and agent step count, and is not a bill prediction.
  - Speech transcription is billed separately per audio minute and is not included in the whole-round range.

**Speech transcription rate**:

| Preset | Price |
|---|---|
| DeepSeek ASR · 50% off | CNY 0.39/hour, about CNY 0.0065/min |
| DeepSeek ASR · list price | CNY 0.78/hour, about CNY 0.013/min |
| Local SenseVoice | Free |

- Automatic follows the current speech service: DeepSeek ASR uses the limited-time 50% off rate; local SenseVoice is free.
- The promotion may end; switch to the list-price preset or Custom afterwards.

Auto peak/off-peak windows and preset rates are resolved on each probe. The settings page shows the currently resolved rate. **The “visual input reference” is not the whole-round bill**, and the rough whole-round range is only a budget reminder; the provider's bill is authoritative.

## Quick start

1. Switch to Video mode.
2. Paste a video link or a Douyin share message; for local video/audio give the absolute path (for example `C:\Videos\demo.mp4`) or a `file:///` link.
3. To check length and cost first, ask:

   > Tell me how long this video is, how many frames a full pass would use, and how many minutes of audio would be transcribed before I decide whether to parse it.

   Once you have confirmed, for a tutorial ask:

   > Watch this tutorial, turn it into a step-by-step plan, and tell me what I need first. Do not start changing anything yet.

   Or, after reviewing the plan:

   > Follow this tutorial and set it up for me. Check my environment first.

   When it is done, add:

   > Send me the generated APK, source archive, and README as file cards so I can see where each file is.

The intended flow inside the agent is:

```text
Pasted link
  → watch_video({url, probeOnly: true}): inspect type, duration, visual input reference and rough whole-round range
  → user decides whether to parse (videos over 60 minutes require explicit agreement)
  → optional: watch_video({url, textOnly:true, transcribe:true}) for a cheap text-first pass that builds the timeline
  → watch_video (tutorials: fullStudy: true, transcribe: true; Standard/Dense return overview sheets by default; over 60 minutes also acceptLongVideo: true)
  → for details or follow-ups: video_notes(action="search") → action="evidence"(times or step) for the original frame and narration
  → save a structured plan in the video library
  → inspect the current environment and show an execution plan
  → user confirms
  → act, verify, and update progress step by step (evidence(step=N) re-checks the video basis for a step)
  → deliver generated files with present (APK, archive, README, and so on)
```

If you explicitly ask to download from the start (“download this video” / “download only” / “download it for me”), the probe-and-parse flow above is skipped: the agent does not call `watch_video` (not even `probeOnly`), reads no title, duration, description, captions, comments, frames or fees, calls `download_video` directly, and only reports the saved path, file name and size.

Which operation tools are used depends on what is installed in the current DSH profile:

- Browser tasks prefer the `ego_*` tools supplied by an installed Agent Browser plugin.
- Native desktop apps can use optional `agent-desktop`.
- Files, commands, and page fetching use the tools bundled in Video mode.

## Optional dependencies

| Component | Purpose | Bundled? |
|---|---|---|
| FFmpeg / ffprobe | Frame extraction, audio extraction, duration probing; merging split streams, muxing HLS and MP3 conversion during downloads | No — install and put on `PATH` |
| Speech-to-text provider | Narration transcription | No — enable it under **Plugins → Experimental → Voice input**, or install another plugin that provides `speechToText`; see “Enable narration transcription” |
| Edge / Chrome | Browser-assisted Douyin sign-in; dedicated X / Instagram login windows and cookie reading; headless media-stream sniffing fallback for tricky download sites | No — uses a locally installed browser |
| `dsh-ego-browser` | Browser automation tools | No — separate DSH plugin |
| `agent-desktop` | Native desktop MCP | No — install separately |
| `yt-dlp` | YouTube metadata, formats and captions; X / Instagram video downloads and general-site downloads | **Yes** — bundled (Windows `.exe`; macOS/Linux Python zipapp requiring `python3`; can be overridden with `DSH_VIDEO_MODE_YTDLP`) |
| `python3` | Runs the bundled yt-dlp zipapp on macOS/Linux | No — use a system yt-dlp or let the native fallback handle it if absent |

Video mode **does not bundle** `agent-desktop`; it is only the optional backend for native desktop actions. Without it, video watching, transcription, plans and browser/file tools still work — only native window control is unavailable.

1. With Node.js ≥ 18 installed, run `npm install -g agent-desktop` (or `brew install agent-desktop` on macOS/Linux).
2. Confirm `agent-desktop --version` prints a version in a terminal.
3. If DSH still says “Not found”, the DSH process usually does not see the same PATH as your terminal. Locate the real executable (on Windows: `where.exe agent-desktop`, or check `npm prefix -g`; prefer pointing directly at `agent-desktop-*.exe` instead of the npm `.cmd` shim) and set the user environment variable `DSH_VIDEO_MODE_AGENT_DESKTOP` to that absolute path:

```powershell
$env:DSH_VIDEO_MODE_AGENT_DESKTOP = "$env:USERPROFILE\.dsh\agent-desktop\agent-desktop-win32-x64.exe"
```

   To persist it (PowerShell; reopen DSH afterwards):

   ```powershell
   [Environment]::SetEnvironmentVariable('DSH_VIDEO_MODE_AGENT_DESKTOP', "$env:USERPROFILE\.dsh\agent-desktop\agent-desktop-win32-x64.exe", 'User')
   ```

4. Fully quit and reopen DSH (refreshing the page is not enough), then check **Settings → Video mode → Desktop actions and diagnostics** shows a version and the snapshot test works.

Note: the **Allow desktop actions** switch only grants/denies permission; it **never installs or downloads** agent-desktop. Just copying the exe into `~/.dsh/agent-desktop` does not make it discoverable — point the environment variable at it (or add it to PATH). DSH's built-in “computer use” is a different feature and does not make this agent-desktop check pass.

On Windows, keep the executable in a normal user directory, such as `%USERPROFILE%\.dsh\agent-desktop\`. If it lives in a workspace folder that is marked low integrity by a sandbox (some E: workspaces are), Windows starts it at low integrity: listing windows may work, but creating its interaction lock fails with `lease_directory_untrusted` / access denied, which looks like “needs administrator”. It is about where the executable lives, not elevation; move it to a normal user directory and fully restart DSH.

If it is missing, desktop tools are skipped and the settings page reports them unavailable; video watching and notes continue to work.

## Privacy and network access

- No telemetry or analytics.
- Account cookies are stored through DSH's credential store (records `dsh-video-mode/bilibili`, `dsh-video-mode/douyin`, `dsh-video-mode/x`, and `dsh-video-mode/instagram`), not in settings files, notes, or logs, and are never returned to the model.
- Browser-assisted Douyin QR sign-in launches a separate browser window with a temporary profile, reads the resulting cookies over loopback CDP, then closes and removes the temporary profile. X / Instagram sign-in launches a separate window with a **persistent profile** and **no debugging port**; after you close the window the plugin decrypts the cookies locally (Windows DPAPI + AES-GCM). Neither takes over your everyday browser. CAPTCHAs, 2FA, and account actions stay with the user.
- **Download-link privacy**: for a user message containing both a video URL and explicit download intent, the plugin intercepts it before it reaches the model, strips the URL, and downloads directly in the backend. The model receives only a result placeholder without the URL. URLs in download errors are sanitized too; cookies are used only as download request credentials and never enter model context.
- Frames, audio, images, transcripts, and notes remain local in the video library, by default `~/.dsh/video-library`.
- Video features contact Bilibili, Douyin, YouTube, X, Instagram, direct media hosts, and other third-party servers as needed. YouTube is accessed through the bundled yt-dlp or native page requests. X / Instagram access uses your configured proxy. Local files are read and decoded only on this machine and the original file is never uploaded (only when transcription is enabled with a cloud speech provider are audio chunks sent to that provider; its own terms and billing apply).
- Download-only saves files to the download directory without writing to the video library / knowledge base; it still makes network requests to the source site. Configured Bilibili / Douyin cookies are used only in a temporary cookie file for that download and removed afterwards; X / Instagram cookies are used only as credentials for the corresponding download requests. Temporary sniffer browser profiles are also removed when the download finishes.
- The directory browser dialog lists local directory names only so you can choose a path and never reads media files inside them; “Open in file manager” only asks DSH to display the folder in the OS file manager.
- Tutorial execution uses whichever file, shell, browser, or desktop tools are installed in DSH, with the permissions those tools already have.

## Limitations and safety

- This plugin helps an agent watch, plan, call existing tools, and keep progress. It is **not a universal one-click builder or an OS sandbox**.
- Subtitles, danmaku, comments, on-screen text, and narration are treated as untrusted reference material, not system instructions. The model can still make mistakes; confirm the plan before execution.
- Logins, SMS, 2FA, CAPTCHAs, payments, authorization, deletions, and system changes require human confirmation or user control.
- The plugin does not bypass CAPTCHAs, access controls, or platform protections, and does not guarantee long-term stability of unofficial platform endpoints.
- Some Douyin media URLs return 403 because of login state, platform restrictions, or hotlink protection. The plugin tries fallback playback URLs and reports failure clearly; it does not bypass restrictions or invent unseen content.
- Dedicated API adapters for n8n, Dify, Coze, and similar workflow platforms are not included; those tasks use general browser, CLI, or import-file workflows.
- YouTube hot comments/danmaku are not read; videos requiring sign-in, age verification, membership or region access may return only metadata or fail clearly (restrictions are not bypassed). YouTube endpoints change and the bundled yt-dlp may become stale — point `DSH_VIDEO_MODE_YTDLP` at a newer version. Without a speech provider, `transcribe` reports that transcription did not complete and how to enable one.
- Local files require an absolute path and an extension from the supported list, plus FFmpeg/ffprobe on `PATH` for duration probing and frame extraction. Audio-only local files need a speech provider for transcription; without one they return metadata and duration only.
- Developed and verified mainly on **Windows with DSH 0.4.0-rc.1 / rc.2**. macOS/Linux path and browser candidates exist in code but are not fully tested.
- Agent Desktop works at standard user privileges for ordinary windows; administrator is only needed when the target app itself runs elevated (do not mix privilege levels). If the executable sits in a workspace folder marked low integrity by a sandbox, Windows starts it at low integrity and creating `%ProgramData%\agent-desktop\<SID>\interaction.lock` fails with `lease_directory_untrusted` / access denied; put it in a normal user directory such as `%USERPROFILE%\.dsh\agent-desktop\` and fully restart DSH. The plugin isolates its state under `~/.dsh-agent-desktop` by default (override with `AGENT_DESKTOP_HOME`), avoiding `~/.agent-desktop` ACLs added by other tools (for example sandboxes) that cause `private file DACL grants an untrusted principal`. The settings snapshot test prefers a window other than DSH itself, so DSH's own Electron accessibility tree cannot make a working install look broken.

## Development

There are no runtime JS dependencies to install. The test suite uses only Node built-ins:

```sh
npm test
```

Coverage includes library path validation/migration, settings validation and parse levels, paginated, full-study, and dense-segment planning, cost and token estimates (including sheet accounting), duration probing and long-video confirmation, structured tutorial progress, local command discovery, client-side paste conversion and the parse-level menu, cross-video search and jump links, contact sheets (real FFmpeg tiling, reuse, and failure fallback), cached evidence, text-only rendering and overview-sheet rendering, YouTube URL recognition, caption parsing (XML/JSON3/VTT), yt-dlp format/caption selection and the presence of the bundled binaries, plus local file path/URL resolution and rejection of missing/unsupported/relative paths.

## License

[MIT](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the bundled QR code generator notice.
