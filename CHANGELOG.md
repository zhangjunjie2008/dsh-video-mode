# Changelog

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
