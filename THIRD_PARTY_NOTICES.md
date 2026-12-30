# Third-party notices

This package bundles the following third-party source code.

## yt-dlp 2026.12.12

`vendor/yt-dlp/yt-dlp.exe` (Windows standalone executable) and
`vendor/yt-dlp/yt-dlp` (cross-platform Python zipapp) are the yt-dlp release
for YouTube metadata, format and caption extraction. yt-dlp is distributed
under the Unlicense (public domain dedication); the license text is bundled at
`vendor/yt-dlp/LICENSE`.

- Project: https://github.com/yt-dlp/yt-dlp
- Release: https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12
- SHA256 (Windows executable): `4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6`
- SHA256 (cross-platform zipapp): `64dc23fcd1838b1c085d20b4e60c63add7d8847f93348f58f28dc91ddf9a07cf`

yt-dlp is a third-party program and is not affiliated with or endorsed by
this plugin's author. You can replace it with your own copy via the
`DSH_VIDEO_MODE_YTDLP` / `YT_DLP_PATH` environment variables.

## QR Code Generator for JavaScript

`vendor/qrcode.mjs` is distributed under the MIT License.

- Copyright (c) 2009 Kazuhiko Arase
- Project: http://www.d-project.com/
- License: http://www.opensource.org/licenses/mit-license.php

The MIT License text is included in the root [`LICENSE`](LICENSE) file.
"QR Code" is a registered trademark of DENSO WAVE INCORPORATED.

## External tools

The following are **not** bundled and are installed or configured separately:

- **FFmpeg / ffprobe** provide frame extraction, audio extraction and duration probing.
- **Agent Desktop** (`agent-desktop`) is an optional external MCP server for desktop actions.
- **A speech-to-text provider** is an optional DSH service used when narration transcription is enabled. Its own license, privacy practices and billing apply.
- **A browser** (such as Microsoft Edge or Google Chrome) is used by the optional browser-assisted Douyin sign-in.
- **DSH Agent Browser** (`dsh-ego-browser`), when installed in the same DSH profile, supplies the browser automation tools referenced by the video-mode instructions. It is not a dependency of this package.

Consult each project's own license and terms before use.
