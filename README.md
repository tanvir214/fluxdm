<div align="center">
  <img src="src-tauri/icons/128x128.png" alt="FluxDM logo" width="84" height="84" />
  <h1>FluxDM</h1>
  <p><strong>A fast, lightweight multi-segment download manager for Windows.</strong></p>
  <p>
    Built with <strong>Rust</strong> · <strong>Tauri v2</strong> · <strong>React</strong> · <strong>TypeScript</strong> · <strong>SQLite</strong>
  </p>
  <p>
    <a href="https://github.com/tanvir214/fluxdm/releases/latest">
      <img src="https://img.shields.io/badge/release-v0.9.4-0ea5e9?style=flat-square" alt="Release v0.9.4" />
    </a>
    <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-1e293b?style=flat-square" alt="Platform Windows x64" />
    <img src="https://img.shields.io/badge/engine-Rust%20%2B%20Tokio-f97316?style=flat-square" alt="Rust + Tokio" />
    <img src="https://img.shields.io/badge/extension-Manifest%20V3-22c55e?style=flat-square" alt="Manifest V3 Extension" />
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/license-GPL--3.0-blue?style=flat-square" alt="License GPL-3.0" />
    </a>
  </p>
</div>

---

## Download & Install

1. Go to the [**Releases**](https://github.com/tanvir214/fluxdm/releases) page and download **`FluxDM_0.9.4_x64-setup.exe`** (~83 MB).
2. Run the installer — **FFmpeg** and standalone **yt-dlp** are already bundled inside, so no extra setup is required.
3. *(Optional)* Load the included Chrome/Edge browser extension from the [`extension/`](extension/) folder (see below).

> **Note:** On first launch Windows SmartScreen may show an *"Unknown publisher"* warning because the installer is not yet code-signed. Click **More info → Run anyway** if you trust this build.

---

## Features

- **Dynamic Multi-Segment Engine** — Splits active HTTP byte ranges on the fly (`Range` + `If-Range`) so all connections stay busy until completion. Uses zero-copy `bytes::Bytes` transfers, a dedicated disk writer thread with sequential seek-elision, and automatic retry with backoff.
- **Pause, Resume & Crash Recovery** — Persists exact byte-range segments, `ETag`, `Last-Modified`, cookies, and metadata in SQLite (`WAL` mode) so downloads resume safely even after restarting the app.
- **Refresh Expired URLs** — Replace expired or signed links without losing already-downloaded bytes.
- **Single-Stream Fallback** — Streams cleanly when a server omits `Content-Length` or does not support byte ranges.
- **HLS (`.m3u8`) Stream Downloader** — Parses master & media playlists, downloads segments in parallel with resume support, and remuxes losslessly to `.mp4` via bundled **FFmpeg** (`-c copy`). Rejects DRM-protected streams.
- **YouTube & Video Sites (`yt-dlp`)** — Supports YouTube (including Shorts), Vimeo, TikTok, X/Twitter, Instagram, Facebook, Twitch, Reddit, Dailymotion, and Bilibili with an **IDM-style quality & size picker** (4K / 1440p / 1080p / 720p / 480p / 360p / MP3 audio-only).
- **IDM-Style Confirm Dialog & Batch Links** — Pops up **Download File Info** before starting browser downloads, and supports **Download selected links** / **Download all links on page** with filter chips, search, and instant batch queueing.
- **Compact, Resizable, Responsive UI** — Dark-mode desktop interface with slim rows, **draggable columns** (saved automatically; double-click divider to reset), responsive column weights across window sizes, and a live **Dynamic Segment Map** inspector.
- **Global Speed Limiter & Queue Manager** — Lock-free fast path when unlimited, async token-bucket throttling when limited, configurable concurrent downloads, **Start Queue**, and **Pause All**.

---

## Browser Extension Setup (Chrome / Edge / Brave)

1. Open **FluxDM**.
2. Go to `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode** and click **Load unpacked**.
4. Select the [`extension/`](extension/) folder from this repository.
5. Done — the extension **auto-pairs** with FluxDM automatically (`127.0.0.1:47291`, restricted to browser extension origins).

### Extension Features
- **Auto-grab browser downloads** (pauses Chrome/Edge immediately, cancels duplicate after handoff, resumes browser download if FluxDM is offline).
- **Ask before downloading** (opens FluxDM's confirm popup, toggleable).
- **File-extension, domain-exclusion & min-size filters**.
- **Right-click menus:**
  - *Download with FluxDM* (links, video, audio, images)
  - *Download selected links with FluxDM*
  - *Download all links on page with FluxDM*
  - *Grab detected video stream with FluxDM*
- **Floating video download button** (isolated Shadow DOM) with live quality & size dropdown on YouTube.

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl + N` | Add new download URL |
| `Esc` | Close active modal |
| Double-click completed row | Open downloaded file |
| Double-click column divider | Reset column widths |

---

## Project Structure

```text
fluxdm/
├── src/                      # React + TypeScript + Tailwind UI
│   ├── App.tsx
│   ├── api.ts
│   └── components/           # Table, Sidebar, Inspector, Modals
├── src-tauri/                # Rust + Tauri v2 backend
│   ├── src/
│   │   ├── engine.rs         # Dynamic multi-segment HTTP downloader
│   │   ├── hls.rs            # HLS (.m3u8) downloader + FFmpeg muxer
│   │   ├── ytdlp.rs          # YouTube/video-site integration + quality sizes
│   │   ├── bridge.rs         # Localhost auto-pairing browser bridge API
│   │   ├── db.rs             # SQLite persistence & migrations
│   │   ├── manager.rs        # Queue & concurrency manager
│   │   ├── throttle.rs       # Lock-free fast-path token-bucket limiter
│   │   ├── commands.rs       # Tauri IPC commands
│   │   └── models.rs         # Shared data models & filename sanitizer
│   └── resources/bin/        # Stage ffmpeg.exe & yt-dlp.exe here to bundle
└── extension/                # Chrome / Edge Manifest V3 extension
```

---

## Bundled Third-Party Tools

When built with the NSIS installer:
- **[FFmpeg](https://ffmpeg.org/)** (`full_build` by gyan.dev) — licensed under **GPLv3**.
- **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** — released under the **Unlicense**.

*(If you redistribute FluxDM as a closed-source commercial product, replace the bundled FFmpeg binary with an LGPL build.)*

---

## Code Signing Policy

Windows release builds are built reproducibly on GitHub-hosted runners via [`.github/workflows/release.yml`](.github/workflows/release.yml).

- **Code Signing:** Preparing for free open-source code signing through [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/) *(application pending)*.
- **Project Roles:**
  - Committers, Reviewers, and Approvers: **Tanvir** (repository maintainer).
- **Privacy Policy:** FluxDM does **not** collect, store, or transmit telemetry or personal data to any developer-owned server. It only connects to the download URLs you explicitly add or capture, and exposes a local-only bridge (`127.0.0.1:47291`) restricted to the paired browser extension.

---

## License

FluxDM is licensed under the **[GNU General Public License v3.0](LICENSE)** (`GPL-3.0-only`).

---

## Author

Created by **Tanvir**.
