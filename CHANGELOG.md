# Changelog

## v0.9.5 — 2026-12-28
- **Fix (YouTube):** Fixed *"Requested format is not available"* on Windows PCs without Deno/Node. FluxDM now auto-detects `deno` / `node` / `bun` for `yt-dlp`'s EJS solver; when none is installed, it tries cookie-free extraction first (so YouTube's `visionos` client returns all MP4 formats) and retries with cookies only on bot/auth walls.
- **Fix (YouTube):** Added automatic fallback to `bv*+ba/b/best` on format-unavailable errors, improved stderr `ERROR:` extraction, and broadened extension fallback format selectors (`extension/content.js`).
- **Project:** Added `GPL-3.0` `LICENSE`, SignPath Foundation Code Signing Policy & Privacy Policy, `publisher: "Tanvir"` metadata, and GitHub Actions release workflow (`.github/workflows/release.yml`).

## v0.9.4 — 2026-12-27
- **Feature (Single Instance):** Enforced single-instance mode via `tauri-plugin-single-instance` — launching FluxDM again restores and focuses the existing window (even from the system tray) instead of opening a second copy.
- **Feature (Background Probing & Failure Alerts):** Clicking **Start Download** in the download popup now enqueues immediately and runs all HTTP/HLS/`yt-dlp` probing in the background (IDM-style). Failed probes/downloads emit `downloads:failed` and show a bottom-right **Download Failed** alert card with **Refresh Link**, **Retry**, and **Dismiss**.
- **Feature (Refresh Download Link):** Added **Refresh URL** to the top toolbar, row actions column, and a new IDM-style right-click context menu on rows. Now safely pauses active/queued downloads first, skips HTTP byte-size mismatch checks for `yt-dlp` streams, and adds one-click **Paste**, saved-data banner, collapsible advanced headers, and a **Resume immediately** checkbox in **RefreshUrlModal**.
- **UI:** Reduced default **ETA** column width (`7% → 5%` standard, `6% → 4%` wide, min `3.5%`, tighter padding) with `fluxdm_col_weights_v3`.

## v0.9.3 — 2026-12-27
- **Feature:** Added IDM-style **Download Complete** popup window showing filename, size, category, and save path with **Open File**, **Open Folder**, and **Close** buttons (restores FluxDM from system tray automatically when a download finishes).
- **Settings:** Added toggle for **Show "Download Complete" popup when a download finishes** (ON by default).

## v0.9.2 — 2026-12-26
- **Fix (YouTube):** Extension now exports YouTube session cookies in Netscape `cookies.txt` format automatically (`chrome.cookies`) and FluxDM passes them to `yt-dlp --cookies` via a short-lived RAII temp file (auto-deleted immediately after exit). Fixes YouTube's *"Sign in to confirm you're not a bot"* error without manual cookie exporting.
- **Fix (Engine):** `apply_request_headers` skips Netscape cookie payloads on standard HTTP requests.
- **Fix (UX):** Clearer error message when YouTube requests bot verification from a standalone desktop link.

## v0.9.1 — 2026-12-26
- **Fix (Extension):** Prevented stuck *"Loading quality options..."* on YouTube with `try/catch`, `chrome.runtime.lastError` handling, 10s safety timeout, clean video URL extraction, and 5-minute probe caching.

## v0.9.0 — 2026-12-26
- **System Tray (IDM-style):** Clicking the close (`×`) button hides FluxDM to the Windows system tray instead of exiting, keeping active downloads and the browser extension bridge running in the background.
- **Tray Menu:** Left-click restores FluxDM; right-click offers **Show FluxDM**, **Add Download...**, **Start Queue**, **Pause All**, and **Exit FluxDM**.
- **Extension:** Updated popup UI (`v0.8.1`).

## v0.8.0 — 2026-12-25
- **Performance:** Zero-copy `bytes::Bytes` disk writer pipeline (eliminates per-chunk heap copies).
- **Performance:** Sequential seek-elision in the dedicated disk writer thread.
- **Performance:** Lock-free atomic fast path in the rate limiter when speed is unlimited.
- **Performance:** SQLite in-memory temp store and 4 MB cache cap.
- **Performance:** Instant `add_downloads_batch` enqueue command for selected links.
- **UI:** Memoized table rows (`React.memo`), stable callbacks, and memoized sidebar counts.
- **Extension:** Throttled `mousemove` handler using live `getElementsByTagName("video")`.

## v0.7.0 — 2026-12-25
- **Installer:** Added Windows NSIS setup installer (`FluxDM_0.7.0_x64-setup.exe`) bundling FFmpeg and standalone `yt-dlp.exe`.
- **Engine:** Auto-detects bundled `resources\bin\ffmpeg.exe` and `yt-dlp.exe` next to the executable.
- **UI:** Balanced `Speed` column width and styling to match `Size`.

## v0.6.2 — 2026-12-25
- **UI:** Compact IDM-style `36px` download rows with subtle dividers.
- **UI:** Draggable resizable columns persisted to `localStorage` (double-click divider to reset).
- **UI:** Responsive percentage column weights across narrow, laptop, and desktop windows.

## v0.6.1 — 2026-12-25
- **UI:** Added **About FluxDM** modal (created by Tanvir) accessible from the toolbar info icon and status bar version button.

## v0.6.0 — 2026-12-25
- **Fix:** Windows **Show in Folder** now quotes only the path for `explorer.exe /select,"..."` and finds merged `yt-dlp` sibling outputs.
- **Feature:** Right-click **Download selected links with FluxDM** & **Download all links on page with FluxDM** with the new **BatchDownloadModal**.
- **Feature:** Cached `POST /api/probe` bridge endpoint enabling an **IDM-style YouTube quality & size dropdown** directly on the video player.

## v0.5.0 — 2026-12-25
- **Feature:** Integrated `yt-dlp` for YouTube, Shorts, Vimeo, TikTok, X/Twitter, Instagram, Facebook, Twitch, Reddit, Dailymotion, and Bilibili with live progress, speed, ETA, pause/resume, and quality picker (including MP3 audio-only).
- **UI:** Removed Custom Headers from the Add Download modal (browser headers remain preserved silently).

## v0.4.0 — 2026-12-25
- **Feature:** IDM-style **Download File Info** confirmation popup when grabbing links from the browser (with confirm queue and window focus).

## v0.3.0 — 2026-12-25
- **Feature:** Automatic extension pairing (`POST /api/pair`, restricted to browser extension origins).
- **Fix:** Fast bridge enqueue + `onDeterminingFilename` immediate pause/cancel prevents duplicate browser downloads.
- **Fix:** Fixed table overflow/lag on long filenames with `table-fixed`, truncation tooltips, and filename length capping.

## v0.2.1 — 2026-12-25
- **Extension:** Right-click context menus, floating Shadow DOM video download button, and file-extension / domain / min-size interception filters.

## v0.2.0 — 2026-12-25
- Initial core release: dynamic multi-segment HTTP engine, SQLite crash-safe pause/resume, global speed limiter, queue manager, HLS (`.m3u8`) downloader with FFmpeg muxing, localhost browser bridge, and Manifest V3 extension.
