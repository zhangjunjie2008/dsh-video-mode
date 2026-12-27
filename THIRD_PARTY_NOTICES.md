# Third-party notices

This package bundles the following third-party source code.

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
