# Changelog

## 1.23.1 — 2027-01-02

- **Fix X account verification failing with HTTP 404**: X retired the v1.1 `verify_credentials` endpoint (`api.x.com/1.1/account/verify_credentials.json` returns 404 code 34; `api.twitter.com` times out and `x.com/i/api/1.1/account/settings.json` is 404 too), so the X account card and «Test connection» reported «X 账号接口返回 HTTP 404». `fetchXAccount` keeps the API as the first choice and now falls back — through the same configured HTTP(S) proxy CONNECT tunnel — to `https://x.com/home` web SSR: it reads the logged-in viewer user from the embedded SSR data (`screen_name`, display name, `rest_id`; base64 `VXNlcjo...` id decoded when `rest_id` is absent) and returns `{uid, name}`. Redirects are followed manually (at most 3 hops, strictly `https://x.com` / `twitter.com` and their subdomains; lookalike hosts, http downgrade and cross-domain hops are rejected without forwarding cookies), an anonymous page reports «X 登录已失效，请重新登录», and network/proxy failures still report an unreachable network rather than an expired login. Cookies are never echoed in results or errors. No new dependencies.
- Tests: **260 tests** (258 passing, 0 failing, 2 conditionally skipped), including 12 new X web-fallback cases (404/401/403/429/5xx/non-JSON, anonymous page, lookalike/redirect rejection, hop limit, UTF-8 and escaped SSR parsing) with rollback-must-fail verification.

## 1.23.0 — 2027-01-02

- **X / Instagram watermark-free downloads**: `download_video` now downloads X (Twitter) videos (up to 4K) and original images, and Instagram videos (up to 1080x1920, DASH streams muxed via FFmpeg) and images (`/p/<code>/media/?size=l` direct, first image for carousels). Videos go through the bundled yt-dlp; images use a self-contained lightweight extractor (`social-images.js`) with zero new dependencies. X images use a crawler UA + `pbs.twimg.com?format=jpg&name=orig` (the syndication endpoint is deprecated/403). Image-only Instagram posts whose yt-dlp probe fails with `No video formats found!` fall back to the image path only when the post is not already classified as a video — a video-kind reel blocked by a login wall or region lock still fails honestly instead of silently downloading its cover image.
- **Download privacy red line (URL never enters the model)**: a new `agent/pre-step` host hook intercepts messages before they reach the model — when the user pastes a video URL with an explicit download intent («下载/只下载/帮我下载»), the plugin strips the URL and triggers `downloadVideoMedia` directly, so the model only sees a minimal "downloaded to <path>" placeholder and never the URL or video metadata. Negation («不要下载/不能下载») and questions («能下载吗») are excluded; parse intent passes the URL through normally. X/Instagram URLs are recognised by the same host-side classifier as the client.
- **X / Instagram sign-in for restricted content (optional, independent of anonymous)**: Settings → Video mode now has X and Instagram account cards. «登录» opens a dedicated browser window with **no remote-debugging/CDP port** and a **persistent profile** (default `%LOCALAPPDATA%\dsh-video-mode\login-profile`; the login browser and profile directory are configurable in Settings). After you finish signing in, **close the window** — the plugin then reads and decrypts the cookies from the profile locally (Windows DPAPI-protected key → AES-256-GCM `v10` blobs with the SHA-256 host-key prefix stripped, `browser-cookie-read.js`, zero npm dependencies; `v20`/unknown blobs skipped), stores them in the DSH credential store and reuses them for private/age-restricted/login-walled downloads. Douyin QR sign-in keeps its temporary profile + loopback CDP flow. The quiet-login candidate is cached on the session, so account-verification retries after closing the window keep using the same candidate until `complete()`/`cancel()` (fixes the false «当前没有正在进行的登录» error after closing the window). Account verification goes through the configured HTTP(S) proxy (CONNECT tunnel), so the account card shows the username/UID; Instagram falls back to the `www.instagram.com/accounts/edit/` web SSR (manual redirects, ≤3 hops, `instagram.com`-only) when the `i.instagram.com` current_user API is blocked instead of wrongly reporting an expired login. 10 new no-arg host RPCs (x/ig login start/poll/cancel/test/logout). Cookies are never logged or shown in the UI. No new npm dependencies.
- **Settings UI improvements**: error/warning/notice banners now render directly under the **Platform accounts** heading, right above the account cards (no scrolling to the top; load errors before the snapshot still show at the top). Signing-in X/Instagram/Douyin cards show a compact note instead of repeating the long instructions; account metadata labels no longer wrap; the new login-window browser dropdown and profile-directory input keep bilingual copy in sync. Also aligned: the account sections now use the same wording across the settings UI and READMEs.
- Tests: **248 tests** (246 passing, 0 failing, 2 conditionally skipped), including quiet-login candidate polling, cookie DB decryption round-trips (real Windows DPAPI), proxy-tunnel account verification, Instagram SSR fallback redirect/domain checks, IG image-only fallback gating, and rollback-must-fail checks.

## 1.22.1 — 2026-12-30

- **Fix “在文件管理器中打开” failing in the directory dialog**: the previous implementation tried to call DSH's `desktopFiles.open` remote from the client plugin context, where the `remote:desktopFiles` namespace is not injected for third-party plugins, so the click failed with a misleading message. Added our own Host remote `videoMode/openInFileManager` (remote count 19 → 20) backed by `openDirectoryOnHost` in `dir-browser.js` which runs directly on the Host: auto-creates missing directories, opens Explorer (`explorer.exe`) on Windows, `open` on macOS and `xdg-open` on desktop Linux, cleanly reports headless Linux servers and non-directory paths, tolerates Explorer's delegated exit-code quirk, and **shows the real error message** in the dialog when opening fails.
- **Honest download expectations for quality / watermarks / DRM**: added explicit guidance to `download_video` description, persona rule 14 and both READMEs — `quality: 'best'`/`'2160p'` tries for highest source quality but cannot be guaranteed everywhere (sniffer fallback captures the stream currently playing); watermark-free sources work only where a watermark-free stream exists (burned-in or player-watermark streams remain watermarked); DRM-protected content is not bypassed. Prevents the model from overpromising “100% 原画质、100% 无水印”.
- Tests: **84 passing** (including `openDirectoryOnHost` unit tests covering Windows/macOS/Linux/headless/spawn-error/quirk-exit/non-directory), plus real Explorer window open & close verification on an isolated DSH Host instance.

## 1.22.0 — 2026-12-30

- **Universal “CocoCut-style” download inside `download_video` (zero model reading)**: beyond bundled yt-dlp (1800+ sites, YouTube, Bilibili, Douyin, direct URLs, HLS `.m3u8` / DASH `.mpd`), `download_video` now has an automatic backend fallback for sites yt-dlp cannot parse (niche platforms, JS-injected players, extensionless token media URLs). It launches a temporary headless Edge/Chrome via CDP (zero npm dependencies — uses Node's built-in `WebSocket`), observes network media requests (`Media` type, `video/*`/`audio/*`, `mpegurl`/`mpd`), and ranks real playlists/stream URLs in the backend (`media-sniffer.js`). It then downloads them with `Referer` / `User-Agent` / `Cookie` via yt-dlp, FFmpeg HLS muxing (for extensionless m3u8 URLs), or direct HTTP stream remuxing. The model still only calls `download_video` and only receives path/name/size — no page text, titles or frames ever reach the model. Temporary browser profiles and processes are always cleaned up; `DSH_VIDEO_MODE_BROWSER` overrides browser path.
- **`mpd`** added to direct video extensions so DASH links are typed as video directly.
- **Tests**: 84 unit tests passing; 5/5 live browser-sniffing E2E checks passing (dynamic extensionless MP4 page rejected by yt-dlp then downloaded via sniffer with video+audio verified, extensionless m3u8 `fetch()` page sniffed & downloaded into an 8s playable MP4, empty-page clear Chinese error with zero profile leftovers, YouTube fast-path regression). Also verified no model-level reading and zero library writes.

## 1.21.0 — 2026-12-30

- **Pure download (“下载这个视频 / 只下载 / 帮我下载”) — zero reading**: saying to download explicitly now skips `watch_video` (not even `probeOnly`) and reads no title, duration, description, captions, comments, frames or fees — the agent directly calls `download_video({url})` and afterwards only reports the saved path, file name and size, stopping until you explicitly ask to parse. Only a bare link with no stated intent triggers a `probeOnly` + choice between parse and download. Updated persona rules 1, 12 and 14, both tool descriptions, download result guidance and both READMEs.
- **Single folder icon: opens at the currently selected directory AND lets you choose**:
  - Clicking the folder icon on the video library or download directory row in Settings → Video mode opens an in-app directory browser dialog positioned at the currently selected directory (input path if present, otherwise the effective current folder).
  - Navigate subfolders, Up / drive letters / Home, or type an absolute path and press Enter; click “选择此目录” to fill the input (then Save / Switch / Migrate), or click “在文件管理器中打开” to open that folder directly in the OS file manager (opens folder only, reads no media).
  - Backed by a new Host remote `listDirectory` (`dir-browser.js`) that works in both native and browse picker modes, supports `~`, and walks up to the nearest existing parent when the target folder does not exist yet. New remote count: 19.
  - If DSH has not been restarted yet (old backend lacks `listDirectory`), the dialog shows a clear restart prompt with an optional “使用系统文件夹选择器” button instead of silently opening a mismatched dialog.
- **Download robustness for other users' machines (found in full E2E testing)**:
  - **Chinese filename encoding**: pass `--encoding utf-8` and `PYTHONUTF8=1` so Chinese-titled Bilibili/Douyin filenames and yt-dlp JSON titles are read as UTF-8 instead of GBK mojibake (previously a downloaded Chinese-titled file could be misreported as missing). Also added a disk fallback scan for the newly created media file.
  - **PyInstaller temp extraction resilience**: yt-dlp runs with a managed temporary directory and automatically retries once inside a writable folder (download dir / working dir) if extraction fails with `Could not create temporary directory` (sandbox/antivirus restrictions); all temp dirs and cookie files are cleaned up afterwards.
  - **No-FFmpeg fallback & clear errors**: without FFmpeg, video downloads automatically use a progressive single-file selector (direct MP4 etc. work out of the box). When a source (such as YouTube) only offers separate audio/video streams or `audioOnly` MP3 needs FFmpeg, the tool reports a clear Chinese instruction to install FFmpeg instead of saving a silent video or raw format error.
  - **Proxy handling**: loopback/private-LAN URLs (`127.0.0.1`, `localhost`, LAN IPs) always connect directly; Bilibili and Douyin downloads default to direct connection unless `DSH_VIDEO_MODE_PROXY` is explicitly set.
- **Settings & safety**: saving a download directory validates and creates it on disk (`prepareDownloadDirectory` in `updateSettings`), same safety rules as the library directory.
- **Verification**: 81 unit tests passing (`npm test`), plus 23 end-to-end tool checks (real YouTube MP4/MP3 downloads, local HTTP MP4 download, no-FFmpeg branches, local video/audio probe & fullStudy, notes/execution steps/progress/search/evidence/export, settings safety, zero library writes during download, zero temp leftovers), real Bilibili Chinese-title download and `ytDlpJson` encoding checks, and isolated real DSH Host UI verification.

## 1.20.1 — 2026-12-30

- Settings → Video mode: the **video library directory** and **download directory** inputs now have a folder-icon button on the right that opens DSH's built-in directory chooser, using the same capability as “New workspace”. In the desktop app it uses the preload `__DSH_DIRECTORY_PICKER__.pick()` bridge; ordinary web sessions fall back to `uiWorkspace.pickDirectory()` (Host directory chooser/browse backend). If the folder chooser is unavailable (for example a remote session without picker access), a hint asks the user to type the absolute path manually. Cancelling leaves the draft unchanged; a picked path fills the input, and the existing Save / Switch / Migrate buttons apply it.
- The client plugin now injects the `uiWorkspace` service; a new test covers the desktop bridge, uiWorkspace fallback and the unavailable case. Guidance text in both settings hints and READMEs mentions the folder button.
- Tests: **76 passing**.

## 1.20.0 — 2026-12-30

- **Download-only mode (no parsing, no knowledge-base writes)**: new tool `download_video({url, quality?, audioOnly?})`. It downloads a video/audio file with the bundled yt-dlp into the configured download directory and returns path/file name/size. It does not read the content, extract frames, transcribe, parse, or write to the video library / knowledge base. Local files are rejected (already on this machine); Douyin image posts are not supported. `quality` defaults to 1080p (options 360p/480p/720p/1080p/1440p/2160p/best); `audioOnly:true` extracts MP3 (requires FFmpeg). Bilibili/Douyin cookies are used via a temporary Netscape cookie file passed to yt-dlp and deleted immediately afterwards.
- **Parse vs download choice at first confirmation**: the probe output and the video-mode persona now require asking the user to choose between “解析视频” (spends tokens, writes library/knowledge base) and “只下载” (saves the file only, no parsing, no library). The agent calls `watch_video` only after the user chooses parsing, and `download_video` only after the user chooses download. After a download it must stop and only report the saved path/name/size; it may not call watch_video/read/ffprobe on the file until the user explicitly replies asking to parse it (then the local path goes to watch_video).
- **Download directory setting**: `downloadDir` added to settings (default `~/Downloads/dsh-video-mode`), validated with the same safety rules as the library directory (absolute path, no drive root, no home/ancestor, no system dirs). Settings → Video mode gets a new “下载设置 / Download settings” section with a path field and save button; the directory is created automatically on first download.
- Settings UI, persona, tool descriptions, READMEs (both languages) and the download section document the two-option confirmation, the no-auto-parse boundary and the download directory. This is the same capability as a video-downloader browser extension implemented inside the plugin with yt-dlp; no third-party extension is bundled.
- Tests: 3 new tests (download quality/format selector, Netscape cookie conversion, download-only rejects local files) plus schema/settings assertions; total **75 tests** passing.

## 1.19.0 — 2026-12-30

- **Local video / audio files**: `watch_video` now accepts an absolute path or `file:///` link to a local media file (quoted paths and `~` are supported). Adds platform `local`, with video and audio types; supported video extensions include mp4 / m4v / webm / mov / mkv / avi / flv / m3u8 / ts / wmv / mpg / mpeg / 3gp, and audio extensions include mp3 / m4a / wav / aac / flac / ogg / opus / wma / aiff / aif / m4b / amr / ac3. Relative paths, missing paths, directories and unsupported extensions produce clear errors.
- Local files use the existing full pipeline: ffprobe duration probing and `probeOnly` cost estimates, long-video confirmation, `textOnly`, Standard/Dense 6-frame overview sheets, paged/efficient framing, on-demand `video_notes(evidence)`, local library storage, `video_notes(search)`, `read`, execution plans and progress. Audio-only files are handled as `audio` (no frames; narration transcription uses the configured speech provider).
- Local probing, frame extraction and contact sheets run fully on this machine; network-only ffmpeg options/headers/proxy are skipped for local inputs, and ffprobe likewise. Audio-only speech extraction uses the same local pipeline and works with the configured speech provider. Original files are not moved, modified or copied into the library; service-backed narration transcription still sends audio chunks to that provider when enabled. Local file `jumpUrl` values stay as the file URL (no timestamp fragment).
- Settings → Video mode: the Supported platforms card now lists “本地视频 / 音频文件”, notes absolute paths and local-only processing, and the account description says local files (like YouTube) need no login.
- READMEs gained a local video/audio section (usage, supported extensions, privacy, limitations), quick-start lines, and test-coverage notes.
- Tests: new `test/local-media.test.js` (5 tests) covers local path/file URL resolution, quoted paths, rejection of missing/directory/unsupported/relative paths, unchanged local jump URLs, and (with FFmpeg) video probeOnly/fullStudy sheets/cached evidence plus local audio duration + fake speech transcription pipeline. Total: **72 tests** passing.

## 1.18.2 — 2026-12-30

- Settings → Video mode: the Bilibili and Douyin sign-in cards are now aligned and predictable. Cards stretch to equal height, descriptions reserve a consistent 3-line block so account metadata rows line up, and each card shares the same vertical order: header → description → account info → primary sign-in button → extra body (QR/manual cookie) → bottom actions pinned to the card footer. Bilibili's test/logout buttons and Douyin's update/test/clear buttons now sit on the same baseline; account buttons have a consistent minimum width.
- Bilibili account card now shows a short local-credential hint under the primary sign-in button so its body matches the Douyin card's structure and the card no longer looks empty while the bottom actions stay aligned.
- Settings → Video mode: added a **Supported platforms** card at the top listing Bilibili, Douyin (videos / image posts), YouTube, and direct video/audio, with notes that YouTube needs no sign-in and is handled by the bundled yt-dlp, and that other web pages currently return title/description only. The Platform accounts description now clarifies that only Bilibili and Douyin need login.
- READMEs now state supported platforms near the top (including YouTube) and no longer say the focus excludes YouTube.
- No functional or API changes; 67 tests still pass.

## 1.18.0 — 2026-12-30

- **YouTube support (full platform)**: `watch_video` now recognizes YouTube watch links, `youtu.be`, `/shorts/`, `/live/`, `/embed/`, `youtube-nocookie.com`, `m.youtube.com` and `music.youtube.com`. It reads title, channel, duration, publish date, description, tags, views, likes and comment count, captions, a ≤1080p H.264 video stream and a dedicated audio stream. Probe/cost estimates, `textOnly`, `fullStudy`/`denseStudy` overview sheets, per-frame viewing, `video_notes(search)` jump links, `video_notes(evidence)` frames, `video_notes(read)` transcripts and long-video consent all work for YouTube.
- **yt-dlp is bundled in the plugin** (v2026.12.12, Unlicense): `vendor/yt-dlp/yt-dlp.exe` for Windows (23.7 MB) and `vendor/yt-dlp/yt-dlp` for macOS/Linux (3.1 MB Python zipapp; needs `python3`). No separate yt-dlp install is required. Override with `DSH_VIDEO_MODE_YTDLP` / `YT_DLP_PATH` or PATH. If yt-dlp is unavailable or fails, YouTube falls back to native page/Innertube JSON parsing (ANDROID/IOS clients).
- **Captions**: picks manual Chinese → auto Chinese → manual English → auto English → other, fetches YouTube timedtext (XML format 3/1, JSON3 or WebVTT), coalesces into ~15 s blocks and stores them in the library `transcript.json` with `source: 'captions'`. This feeds text-only reading, cross-video search, evidence narration windows and `read`, while keeping speech-recognition chunks separate so re-transcription never collides with captions. `info.subtitle` shows up to ~12,000 characters and notes when truncated.
- **Proxy support for YouTube**: detects the Windows system proxy automatically and honours `DSH_VIDEO_MODE_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` (HTTP/HTTPS proxies). The proxy is used for metadata/caption requests (CONNECT tunnel) and passed to ffmpeg/ffprobe as `-http_proxy` for frame and audio extraction. Clear error messages when YouTube is unreachable.
- **Audio/video separation**: frames are extracted from a video-only high-quality stream; speech transcription (when captions are missing or `transcribe:true`) reads a dedicated audio stream (m4a/AAC preferred) via `audioUrl`/`audioHeaders`. This avoids losing audio on video-only adaptive streams.
- **Jump links**: `videoJumpUrl` now adds `?t=` for YouTube links as well (e.g. `watch?v=…&t=85`, `youtu.be/…?t=85`).
- Descriptions, persona prompt, settings docs and READMEs updated: YouTube no longer “metadata only”; guidance to avoid unnecessary speech transcription when captions exist. YouTube does not read hot comments/danmaku and does not bypass sign-in/age/region restrictions.
- Tests: new `test/youtube.test.js` covers URL parsing, XML/JSON3/VTT caption parsing, caption coalescing, yt-dlp video/audio format selection, subtitle language/format priority and bundled binary presence; knowledge test covers YouTube jump links. Total test count 67.

## 1.17.2 — 2026-12-29

- Settings → Video mode → **Desktop actions and diagnostics** now explains a “Not found” agent-desktop status: agent-desktop is an optional external program and is **not bundled**; the “Allow desktop actions” switch only grants permission and never installs or downloads it. The new hint lists the install command (`npm install -g agent-desktop`), explains that DSH may not inherit the terminal PATH, recommends pointing `DSH_VIDEO_MODE_AGENT_DESKTOP` at the real executable (on Windows preferably `agent-desktop-*.exe`, not the `.cmd` shim), and asks for a full DSH restart. It also notes that copying the exe into `~/.dsh/agent-desktop` alone is not auto-discovered, and that DSH's built-in computer use is a separate feature.
- READMEs gained step-by-step agent-desktop install, persistent environment-variable setup and troubleshooting; the low-integrity workspace note remains.
- No behavior or API changes; 59 tests.

## 1.17.1 — 2026-12-29

- Fixed metadata write-back after on-demand evidence extraction. For direct media links, `loadDirect()` carries no duration, so extracting a missing evidence frame could overwrite the previously recorded duration with 0. Evidence now keeps the existing duration (and falls back to the existing title/author) when the fresh metadata has none. This preserves video-list durations, evidence bounds checks and later reads after the first on-demand extraction.
- No API or behavior changes otherwise (still 59 tests). The 1.17.0 release asset remains available; use 1.17.1 for the fix.

## 1.17.0 — 2026-12-29

- **Integration release: borrow the best of the video plugins, keep the execution loop.** The core is now "text first, look closer on demand" instead of "send every frame and hope".
- Added `video_notes(action="search")`: full-text search across every watched video's transcript chunks, notes (summary, key points, steps, commands) and structured execution steps. Chinese is indexed with character bigrams and English with words using BM25 plus phrase/title boosts. Each hit carries the video title, timestamp, a jump link back to the source (Bilibili `?t=`, Douyin `?t=`, other links `#t=`), and for plan steps the step number and status. Supports `url` to scope to one video, `limit` (default 8, max 20). This makes cross-video questions and multi-video comparisons possible without re-watching anything.
- Added `video_notes(action="evidence")`: return high-resolution frame evidence at exact timestamps (`times=[...]`, max 8) or at a plan step's video timestamp (`step=N`), plus the nearby narration window (`radius`, default 30 s) and related execution steps. Cached frames are reused; missing timestamps are extracted on demand from the source video and added to the cache. This is now the cheap "look closer" path; it links every execution step back to the video moment and its transcript.
- Standard (`fullStudy`) and Dense (`denseStudy`) passes now return **overview contact sheets** by default: every 6 frames are tiled into one 2×3 sheet (800px cells, row-major, labels in `sheets[].labels`). Image token usage drops by roughly 6× while timeline coverage is unchanged. Pass `contactSheet:false` for individual high-resolution frames. When sheets are built, the per-frame image attachments are no longer sent to the model; the library keeps them for evidence.
- Added `watch_video({textOnly:true})`: read subtitles and (with `transcribe:true`) the narration transcript without extracting or viewing a single frame. Results carry `textOnly:true` and the render explicitly refuses to claim visual coverage; use evidence frames for details. This gives cheap first-pass study of long tutorials.
- `video_notes(action="save")` and `action="progress"` receipts are now compact (counts, plan progress, next step) and no longer reprint the entire execution plan. Use `action="read"` when the full plan is needed — this removes a large repeated-context cost from long tutorials.
- Cost estimates now match the new default: standard/dense plans assume 6-frame overview sheets; `probe.cost.assumptions` reports the sheet token rule and each plan has a `sheets` count. Probe output and UI distinguish the **visual input reference** (input tokens of parsing calls only) from a **rough whole-round range** (about 2.5–6× the reference with a floor), and state clearly that speech transcription is extra and the provider bill is authoritative.
- Prompt/persona, settings copy, READMEs and the changelog now teach the new workflow: text-first study → search the library → evidence frames → plan → execute and verify. The unique focus remains Bilibili / Douyin (including image posts) and direct URLs; YouTube stays metadata-only.
- Added CI (syntax check, tests, `npm pack --dry-run`), PNG storefront icons and two screenshots; earlier packaging commit. Added tests for search, jump links, contact-sheet grouping/FFmpeg tiling/reuse, cached evidence, tool routing and textOnly/sheet rendering (59 tests before this entry).

## 1.16.1 — 2026-12-28

- Fixed the agent-desktop **Version** row showing “—”. Status now runs `agent-desktop --version` and parses the reported version, falling back to the neighbouring `package.json` only when the command output has no version. This makes a binary installed in a normal user directory (for example `%USERPROFILE%\.dsh\agent-desktop`) report its version even though it has no npm package metadata beside it.
- Added a parser test for the version output.

## 1.16.0 — 2026-12-28

- Added built-in DeepSeek API pricing presets for the video probe. Model presets cover DeepSeek V4.1 Flash and V4 Pro, each with automatic or explicit peak/off-peak input rates (cache miss: Flash ¥2/¥1, Pro ¥9/¥4.5 per million tokens). Speech presets cover DeepSeek ASR's limited-time 50% off rate (¥0.0065/min), list price (¥0.013/min), local SenseVoice (free), and an automatic option that follows the selected speech service. Custom rates and "No estimate" remain available.
- Peak/off-peak auto logic uses Beijing time on weekdays (09:00–12:00 and 14:00–18:00 are peak). Chinese public holidays are not embedded; choose the off-peak preset on those days.
- The probe resolves presets at call time, so its cost block uses the active peak/off-peak rate and speech provider. The settings page shows the currently resolved rate and prefills a custom rate from the active preset. Existing numeric prices remain preserved as Custom.
- Added pricing tests and README documentation citing DeepSeek's official pricing page (captured 2026-12-28).

## 1.15.0 — 2026-12-28

- Added native deliverable file cards for tutorial output. The video persona now calls DSH's `present` tool after execution and for generated files (APK, source archive, images, README, documents), so users see cards with the file name, a short description, and open/reveal controls instead of only a path in the reply.
- Added `video_notes(action="export")` so the video agent can merge all saved notes into one timestamped Markdown file and then present it as a deliverable. The export implementation moved to `notes-export.js` and is shared by the settings page and the tool.
- Added README guidance and examples for exporting notes and delivering generated files, and added tests for the export helper.

## 1.14.0 — 2026-12-28

- Isolated agent-desktop's state root for every plugin-spawned process: the MCP client row and the snapshot diagnostic now set `AGENT_DESKTOP_HOME` to a dedicated `~/.dsh-agent-desktop` directory (or the user's existing `AGENT_DESKTOP_HOME`). This avoids inheriting ACLs other tools (such as a Codex sandbox) may add to the shared `~/.agent-desktop`. It does not relocate the `%ProgramData%` interaction lock used by agent-desktop 1.3.1/1.4.1.
- Corrected the permission troubleshooting: standard privileges are enough for ordinary windows. The observed `lease_directory_untrusted` / access denied came from launching agent-desktop from a workspace folder marked Low integrity (for example an E: workspace with sandbox labels); Windows then starts the executable at Low integrity, which cannot write the `%ProgramData%` lock. Install agent-desktop in a normal user directory (such as `%USERPROFILE%\.dsh\agent-desktop`) and restart DSH instead of running DSH as administrator. Updated the settings hint, persona and READMEs, and added tests for the dedicated state-root resolution and override.
- The snapshot diagnostic no longer targets DSH's own Electron window: it prefers another visible window and allows 12 s for its accessibility tree. DSH's host window can take a minute and still return a thin Chromium tree, which made a working install look broken. Added a regression test for the selection.
- Added clear speech setup guidance. When no `speechToText` service is exposed, Settings → Video mode now explains how to enable DSH's experimental **Voice input** plugin (or another provider), sign in to DeepSeek / set `DEEPSEEK_API_KEY` or download the local SenseVoice model, and set **Narration transcription** to **Always** for tutorials. The transcription description now clarifies that **Automatic fallback** only transcribes when no usable frames exist. READMEs gained a step-by-step “开启语音转写 / Enable narration transcription” section, and the video agent persona can answer “how do I turn on voice?” accurately.

## 1.13.1 — 2026-12-28

- Added money estimates to the read-only probe. Fill in Settings → Video mode → Cost estimate with the current model's input price (CNY per million tokens) and the speech transcription price (CNY per minute), and `probe.cost` reports estimated tokens and costs for the Standard, paginated, Dense, and Efficient plans plus optional transcription cost. With no prices set, tokens are still shown and money fields stay null.
- Image token estimates follow DeepSeek vision accounting at the real video dimensions when known (16:9 fallback), with about 200 text tokens per narration minute and a small per-call overhead. Amounts exclude model replies, note generation, and repeated context in later turns; the provider bill is authoritative.
- Fixed the composer **Parse level** menu by switching it to DSH's host `Menu` primitive (same theme colors, portal positioning above the trigger, keyboard and focus behavior as the built-in mode picker). The previous hand-rolled popup could be positioned over the conversation or clipped, with mismatched colors.
- The probe's transcript channel now counts only when transcription is actually requested (`transcribe: true` or transcribe mode “always”); “automatic fallback” no longer causes Efficient mode to reserve transcript anchors it would never receive.

## 1.12.0 — 2026-12-28

- Added an **Efficient** parse level (composer menu + `efficientStudy`): the lowest-token way to read a video. It extracts cheap 640px overview candidates and keeps only frames that actually change (8×8 gray fingerprint dedup), so frame count follows visual change rather than duration — up to ~40 distinct frames, or ~16 anchors when a text channel carries the content.
- Adaptive text-first channel selection: platform subtitles first, then narration transcript when a speech provider is configured, otherwise frames alone. The probe reports which channel applies (`subtitle` / `transcript` / `visual`) and the efficient frame bounds before the user agrees.
- Optional on-screen OCR: when a `tesseract` engine is on PATH, text-heavy frames are also returned as text; absent engines are skipped gracefully.
- On-demand detail: efficient overview frames are low-res; re-view a specific segment with `start`/`end` at Standard/Auto level to return to 1600px high resolution. Pure continuously-changing visuals honestly report that they cannot be compressed by an order of magnitude.

## 1.11.0 — 2026-12-28

- Added a **Parse level** menu to the composer (Video mode only): Auto, Standard, and Dense. The choice is persisted in video-mode settings and becomes the default for every `watch_video` call.
- Dense level adds `denseStudy`: fixed-interval, high-density parsing in resumable segments (about 300 frames, at most 20 per call) that continues until the whole video is covered, so long videos no longer stretch the sampling gap to fit a single call. Long videos still ask for consent before parsing.
- The duration probe now reports the active parse level and the dense plan's frame count, interval, and number of calls, so the cost is visible before the user agrees.

## 1.10.0 — 2026-12-28

- Added a read-only duration and cost probe to `watch_video` (`probeOnly: true`). It reports media type, duration, estimated full-study/paginated frames, and audio minutes without extracting frames, transcribing, downloading images, returning bulky metadata, or writing to the library.
- Videos longer than 60 minutes, or with an unknown duration, now return the probe result instead of parsing until the user explicitly agrees. After agreement, `acceptLongVideo: true` allows parsing, including full-study runs over one hour.
- Added cost-aware workflow guidance so agents ask before spending on parsing. A single full-study pass still covers the timeline with roughly 90–120 frames; finer coverage can use paginated or segmented passes with additional cost.

## 1.9.2 — 2026-12-28

- `video_notes` now supports bounded, incremental plan saves (`appendExecutionSteps`), with at most two execution steps per call. Plans with many steps no longer need a single oversized tool-argument JSON object.
- Added clearer short-field and Chinese-quotation guidance to reduce malformed tool arguments from long video summaries.
- Douyin frame extraction now prefers H.264 playback URLs and checks available mirrors for a readable stream before extraction.
- Douyin failures caused by expired login or restricted media now produce an actionable message; unavailable speech recognition explains which service must be configured.

## 1.9.1 — 2026-12-27

- Douyin share messages now use DSH's native quote style for the caption while keeping the video link as a reference chip.
- Prepared the package for public distribution: renamed it to `dsh-video-mode`, removed machine-specific paths, added a configurable Agent Desktop lookup, declared DSH compatibility, and added documentation and tests.
- Speech-provider descriptions are now provider-neutral; the optional provider and its billing are called out explicitly.

## 1.9.0 — 2026-12-27

- Added single-call full-video study (`fullStudy: true`), with bounded 90–120 frame coverage and full narration transcript.
- Raised sampled frame width to 1600px with improved JPEG quality and versioned frame caching.
- Added structured tutorial plans (`goal`, `prerequisites`, `executionSteps`) with persistent per-step status, verification evidence and `video_notes(action: "progress")`.
- Added browser-first guidance and stronger confirmation/verification rules to the video-mode instructions.

## 1.8.0 — 2026-12-27

- Added configurable local video-library directories with “switch only” and “migrate and switch” flows.
- Migration copies frames, images, transcripts and notes, rebases frame paths and preserves the old directory.

## 1.7.1

- Corrected credential record keys and fixed Douyin account verification using the current web endpoint.
- Added the browser-assisted Douyin QR sign-in flow.
