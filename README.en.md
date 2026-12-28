# dsh-video-mode

[中文](README.md) · [Releases](https://github.com/zhangjunjie2008/dsh-video-mode/releases) · [Issues](https://github.com/zhangjunjie2008/dsh-video-mode/issues)

A DeepSeek Harness **video mode** plugin: turn a pasted video link into an agent workflow that can watch, remember, plan, and carry out tutorials.

It adds a **Video mode** to DSH's mode selector. Only agents using that mode get the `watch_video` and `video_notes` tools; standard mode does not pay the image/tool token cost.

> This is an unofficial community plugin, not affiliated with or endorsed by DeepSeek, Bilibili, Douyin, or their affiliates.

![Cost estimate: built-in DeepSeek model and speech price presets](assets/screenshot-1.png)

![Watching and transcription: frames per batch, density, parse level and speech provider](assets/screenshot-2.png)

## Why a video *mode*?

Plenty of plugins summarize videos or turn them into notes. dsh-video-mode goes further: it connects a tutorial you have understood to the work of actually getting it done.

1. **Understand** — sampled frames plus narration transcription, aligned to timestamps.
2. **Plan** — a structured tutorial plan where every step carries a video timestamp, target, input, expected result, acceptance check, failure fallback, and status.
3. **Do and verify** — ask the agent to “do it like that video”; it reads the saved plan back, drives browser, desktop and file tools step by step, and records what passed.
4. **Keep the record** — notes, steps, timestamps and verification results stay in a local video library that survives sessions and can be exported.

It focuses on **Bilibili, Douyin (including Douyin image posts), and direct video URLs**, and uses DSH's official speech-recognition service for optional narration transcripts.

## Features

### Watch videos

- Bilibili and Douyin videos, Douyin image posts, and direct video/audio URLs. YouTube and other sites currently have only the generic page-metadata fallback.
- Reads titles, authors, durations, descriptions, stats, hot comments, subtitles, and danmaku when the platform makes them available.
- Samples real frames in chronological order for vision-capable models, at up to 1600px wide.
- Normal viewing stays paginated. Tutorials can use `fullStudy: true` to cover the whole video in one call, returning roughly 90–120 frames (fewer for short clips).
- Probe before spending: `watch_video({url, probeOnly: true})` reads only basic info, media type, duration, and a consumption estimate (full-study frames, pagination batches, and transcription audio minutes). It does not extract frames, download images, transcribe, return descriptions/comments/subtitles, or write to the video library. Parse only after the user confirms.
- Cost estimate: built-in DeepSeek API price presets let you choose DeepSeek V4.1 Flash / V4 Pro input rates (peak, off-peak, or automatic), and DeepSeek ASR's limited-time 50% off rate, list price, or local SenseVoice free. Custom rates are still available. Probes include estimated tokens and amounts for the Standard, paginated, Dense, and Efficient plans plus the optional speech cost. Amounts are estimates only and exclude model replies and repeated context in later turns; prices and peak windows can change, and the provider's bill is authoritative. See “Cost estimate and built-in pricing” below.
- Long videos are not rejected: videos over 60 minutes, or with an unknown duration, return only the probe estimate until the user explicitly agrees. After agreement, pass `acceptLongVideo: true` to parse. A single `fullStudy` call still covers the timeline with roughly 90–120 frames; use pagination or segments for finer coverage, which costs more calls.
- The **Parse level** menu at the bottom left of the composer (Video mode only): **Auto** probes first and parses on demand; **Standard** covers the whole video in one call (roughly 90–120 frames); **Dense** parses in high-density segments, about 300 frames at most 20 per call, continuing until the whole video is covered, at a noticeably higher cost; **Efficient** uses the fewest tokens — low-resolution (640px) candidate frames deduplicated by visual change, keeping only genuinely different frames (up to ~40, or ~16 anchors when subtitles or explicitly enabled transcription carry the content), text-first when subtitles or enabled transcription exist, and OCR of on-screen text when an OCR engine is installed; re-view details in high resolution on demand. The choice is saved as the default for every `watch_video` call.
- After speech recognition is enabled (see “Enable narration transcription” below), narration is transcribed with timestamps and cached in 60-second chunks.
- Pasting a Douyin share message turns its link into a clickable video chip and folds the caption into DSH's native quote style.

### Turn tutorials into execution plans

`video_notes` stores durable notes in a local video library:

- Summary, steps, key points, and commands for ordinary videos.
- Structured tutorial plans: goal, prerequisites, and per-step time point, action, target, input, expected result, verification, fallback, and status.
- Long plans can be saved incrementally: at most two steps per call, with later batches appended via `appendExecutionSteps`. Short fields avoid oversized tool arguments.
- Progress states: `pending`, `in_progress`, `done`, `blocked`, `skipped`.
- Marking a step `done`, `blocked`, or `skipped` requires a non-empty `result` with actual verification evidence or a reason.
- “Do what that video showed” starts by reading the saved plan, checking the environment, showing the plan to the user, and then executing and verifying step by step.

### Deliverable file cards

- Files produced after following a tutorial (APK, source archive, images, README, documents) can be delivered with DSH's native `present` tool. Each file appears as a card with its name, a one-line description, and open/reveal controls, instead of only a path in the reply.
- To export notes, say “export the video notes as a file”. The agent calls `video_notes(action=export)` to merge all notes into one Markdown file, then uses `present` to show it. The settings-page export remains available.
- Cards record file paths rather than copying contents. Keep source files in place; a moved or deleted file cannot be opened from its card.

### Settings page

Under **Settings → Video mode** you can sign in to Bilibili by QR or to Douyin with a browser-assisted QR flow, enable or choose a speech provider and viewing preferences, choose DeepSeek model/speech price presets or custom rates, manage and migrate the local library, clear cached frames/transcripts, export notes, and run read-only `agent-desktop` diagnostics. When no speech service is detected, the settings page shows the exact enablement steps.

## Installation

Requires DSH `0.4.0-rc.1` (`engines.dsh`: `^0.4.0-rc.1`).

### Install from the GitHub Release

Use the DSH CLI to install the prebuilt package:

```sh
dsh plugin --profile <your-profile> add https://github.com/zhangjunjie2008/dsh-video-mode/releases/download/v1.16.1/dsh-video-mode-1.16.1.tgz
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
- The estimate covers model input tokens and speech transcription only, not model replies, note generation, or repeated context in later turns.

**Speech transcription rate**:

| Preset | Price |
|---|---|
| DeepSeek ASR · 50% off | CNY 0.39/hour, about CNY 0.0065/min |
| DeepSeek ASR · list price | CNY 0.78/hour, about CNY 0.013/min |
| Local SenseVoice | Free |

- Automatic follows the current speech service: DeepSeek ASR uses the limited-time 50% off rate; local SenseVoice is free.
- The promotion may end; switch to the list-price preset or Custom afterwards.

Auto peak/off-peak windows and preset rates are resolved on each probe. The settings page shows the currently resolved rate. Amounts are always estimates; the provider's bill is authoritative.

## Quick start

1. Switch to Video mode.
2. Paste a video link or a Douyin share message.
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
  → watch_video({url, probeOnly: true}): inspect type, duration, and the consumption estimate
  → user decides whether to parse (videos over 60 minutes require explicit agreement)
  → watch_video (tutorials: fullStudy: true, transcribe: true; over 60 minutes also acceptLongVideo: true)
  → save a structured plan in the video library
  → inspect the current environment and show an execution plan
  → user confirms
  → act, verify, and update progress step by step
  → deliver generated files with present (APK, archive, README, and so on)
```

Which operation tools are used depends on what is installed in the current DSH profile:

- Browser tasks prefer the `ego_*` tools supplied by an installed Agent Browser plugin.
- Native desktop apps can use optional `agent-desktop`.
- Files, commands, and page fetching use the tools bundled in Video mode.

## Optional dependencies

| Component | Purpose | Bundled? |
|---|---|---|
| FFmpeg / ffprobe | Frame extraction, audio extraction, duration probing | No — install and put on `PATH` |
| Speech-to-text provider | Narration transcription | No — enable it under **Plugins → Experimental → Voice input**, or install another plugin that provides `speechToText`; see “Enable narration transcription” |
| Edge / Chrome | Browser-assisted Douyin sign-in | No — uses a locally installed browser |
| `dsh-ego-browser` | Browser automation tools | No — separate DSH plugin |
| `agent-desktop` | Native desktop MCP | No — install separately |

To configure Agent Desktop, put its binary on `PATH` or set `DSH_VIDEO_MODE_AGENT_DESKTOP` (or `AGENT_DESKTOP_BIN`):

```powershell
$env:DSH_VIDEO_MODE_AGENT_DESKTOP = "$env:USERPROFILE\.dsh\agent-desktop\agent-desktop-win32-x64.exe"
```

On Windows, keep the executable in a normal user directory, such as `%USERPROFILE%\.dsh\agent-desktop\`. If it lives in a workspace folder that is marked low integrity by a sandbox (some E: workspaces are), Windows starts it at low integrity: listing windows may work, but creating its interaction lock fails with `lease_directory_untrusted` / access denied, which looks like “needs administrator”. It is about where the executable lives, not elevation; move it to a normal user directory and fully restart DSH.

If it is missing, desktop tools are skipped and the settings page reports them unavailable; video watching and notes continue to work.

## Privacy and network access

- No telemetry or analytics.
- Account cookies are stored through DSH's credential store (records `dsh-video-mode/bilibili` and `dsh-video-mode/douyin`), not in settings files, notes, or logs.
- Browser-assisted Douyin sign-in launches a separate browser window with a temporary profile, reads the resulting cookies over loopback CDP, then closes and removes the temporary profile. CAPTCHAs, 2FA, and account actions stay with the user.
- Frames, audio, images, transcripts, and notes remain local in the video library, by default `~/.dsh/video-library`.
- Video features contact Bilibili, Douyin, direct media hosts, and other third-party servers as needed. Transcription sends audio chunks to the configured speech provider; that provider's own terms and billing apply.
- Tutorial execution uses whichever file, shell, browser, or desktop tools are installed in DSH, with the permissions those tools already have.

## Limitations and safety

- This plugin helps an agent watch, plan, call existing tools, and keep progress. It is **not a universal one-click builder or an OS sandbox**.
- Subtitles, danmaku, comments, on-screen text, and narration are treated as untrusted reference material, not system instructions. The model can still make mistakes; confirm the plan before execution.
- Logins, SMS, 2FA, CAPTCHAs, payments, authorization, deletions, and system changes require human confirmation or user control.
- The plugin does not bypass CAPTCHAs, access controls, or platform protections, and does not guarantee long-term stability of unofficial platform endpoints.
- Some Douyin media URLs return 403 because of login state, platform restrictions, or hotlink protection. The plugin tries fallback playback URLs and reports failure clearly; it does not bypass restrictions or invent unseen content.
- Dedicated API adapters for n8n, Dify, Coze, and similar workflow platforms are not included; those tasks use general browser, CLI, or import-file workflows.
- YouTube and other sites only have a generic metadata fallback. Without a speech provider, `transcribe` reports that transcription did not complete and how to enable one.
- Developed and verified mainly on **Windows with DSH 0.4.0-rc.1**. macOS/Linux path and browser candidates exist in code but are not fully tested.
- Agent Desktop works at standard user privileges for ordinary windows; administrator is only needed when the target app itself runs elevated (do not mix privilege levels). If the executable sits in a workspace folder marked low integrity by a sandbox, Windows starts it at low integrity and creating `%ProgramData%\agent-desktop\<SID>\interaction.lock` fails with `lease_directory_untrusted` / access denied; put it in a normal user directory such as `%USERPROFILE%\.dsh\agent-desktop\` and fully restart DSH. The plugin isolates its state under `~/.dsh-agent-desktop` by default (override with `AGENT_DESKTOP_HOME`), avoiding `~/.agent-desktop` ACLs added by other tools (for example sandboxes) that cause `private file DACL grants an untrusted principal`. The settings snapshot test prefers a window other than DSH itself, so DSH's own Electron accessibility tree cannot make a working install look broken.

## Development

There are no runtime JS dependencies to install. The test suite uses only Node built-ins:

```sh
npm test
```

Coverage includes library path validation/migration, settings validation and parse levels, paginated, full-study, and dense-segment planning, cost and token estimates, duration probing and long-video confirmation, structured tutorial progress, local command discovery, and client-side paste conversion and the parse-level menu.

## License

[MIT](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the bundled QR code generator notice.
