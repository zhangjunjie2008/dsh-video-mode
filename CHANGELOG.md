# Changelog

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
