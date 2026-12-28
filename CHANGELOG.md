# Changelog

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
