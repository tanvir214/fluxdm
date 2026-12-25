# FluxDM

A lightweight, high-performance multi-segment download manager built with **Rust + Tauri v2 + React + TypeScript + SQLite**.

## Features (v2)
- **Dynamic Multi-Segment Engine** — Splits active byte ranges on the fly (`Range` + `If-Range`) so all connections stay busy until completion (race-free per-segment bounds, dedicated disk writer thread for safe positional writes on Windows).
- **HLS (`.m3u8`) Video Stream Downloader** — Parses master/media playlists, shows quality options, downloads segments in parallel with resume support, and remuxes losslessly into `.mp4` using FFmpeg (`-c copy`). Refuses DRM-protected streams.
- **Chrome / Edge Browser Extension (`extension/` v0.2.1)** — Manifest V3 extension that talks to FluxDM's local token-authenticated HTTP bridge (`127.0.0.1:47291`), forwards cookies/`Referer`/`User-Agent`, auto-intercepts downloads with **file-extension, domain-exclusion & min-size filters**, adds **right-click "Download with FluxDM"** context menus, and shows a **floating Shadow DOM "Download with FluxDM" button** on hovered video players.
- **Pause, Resume & Crash Recovery** — Saves exact segment byte ranges, `ETag`, `Last-Modified`, cookies, and metadata in SQLite so downloads resume safely even after restarting the app.
- **Refresh Expired URLs** — Replace expired/signed download links while keeping all already-downloaded bytes.
- **Single-Stream Fallback** — Automatically falls back to streaming when a server doesn't support byte ranges or omits `Content-Length`.
- **Global Speed Limiter & Queue Manager** — Shared async token-bucket rate limiter, configurable max concurrent downloads, Start Queue, and Pause All.
- **Live Inspector & Segment Map** — Visual per-segment byte-range progress bar, active speeds, headers, and quick file/folder actions.

## Browser Extension Setup (Chrome / Edge / Brave)
1. Open **FluxDM → Settings** and copy the **Pairing Token** under *Browser Extension Bridge*.
2. In your browser, go to `chrome://extensions` (or `edge://extensions`).
3. Enable **Developer mode** and click **Load unpacked**.
4. Select the `extension/` folder inside this project.
5. Click the FluxDM extension icon, paste the **Pairing Token**, and click **Save**.

## Development

```powershell
# Run frontend + Tauri desktop app
npm run tauri dev

# Build frontend only
npm run build

# Run Rust download engine tests
cd src-tauri
cargo test

# Build release executable
npm run tauri build
```

## Shortcuts
- `Ctrl + N` — Add new download URL
- `Esc` — Close open modal
- Double-click a completed download — Open file

## Toolchain Note (Windows)
This workspace uses the lightweight **Rust GNU toolchain (`stable-x86_64-pc-windows-gnu`) + MinGW-w64 (WinLibs)** instead of Visual Studio Build Tools.
