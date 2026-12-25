use crate::engine::{apply_request_headers, EngineOutcome, RunContext};
use crate::models::{DownloadItem, DownloadProgressItem, DownloadStatus, HlsVariant, SegmentRecord, SegmentState};
use reqwest::{Client, Url};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn looks_like_hls(url: &str, content_type: Option<&str>) -> bool {
    if let Some(ct) = content_type {
        let low = ct.to_ascii_lowercase();
        if low.contains("mpegurl") || low.contains("x-mpegurl") {
            return true;
        }
    }
    if let Ok(parsed) = Url::parse(url) {
        let path_low = parsed.path().to_ascii_lowercase();
        if path_low.ends_with(".m3u8") || path_low.ends_with(".m3u") {
            return true;
        }
    } else if url.to_ascii_lowercase().contains(".m3u8") {
        return true;
    }
    false
}

fn bundled_binary_candidates(name: &str) -> Vec<String> {
    let mut out = Vec::new();
    let exe_name = if cfg!(target_os = "windows") {
        format!("{}.exe", name)
    } else {
        name.to_string()
    };
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            out.push(dir.join("resources").join("bin").join(&exe_name).to_string_lossy().to_string());
            out.push(dir.join("bin").join(&exe_name).to_string_lossy().to_string());
            out.push(dir.join(&exe_name).to_string_lossy().to_string());
        }
    }
    out
}

pub fn resolve_ffmpeg(configured: &str) -> Option<String> {
    let mut candidates: Vec<String> = Vec::new();
    if !configured.trim().is_empty() {
        candidates.push(configured.trim().to_string());
    }
    candidates.extend(bundled_binary_candidates("ffmpeg"));
    candidates.push("ffmpeg".to_string());

    for cand in candidates {
        let mut cmd = std::process::Command::new(&cand);
        cmd.arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        if cmd.status().map(|s| s.success()).unwrap_or(false) {
            return Some(cand);
        }
    }
    None
}

fn format_bandwidth(bw: u64) -> String {
    if bw >= 1_000_000 {
        format!("{:.1} Mbps", bw as f64 / 1_000_000.0)
    } else if bw >= 1_000 {
        format!("{} Kbps", bw / 1_000)
    } else {
        format!("{} bps", bw)
    }
}

fn parse_attr(line: &str, key: &str) -> Option<String> {
    let prefix = format!("{}=", key);
    let idx = line.find(&prefix)?;
    let rest = &line[idx + prefix.len()..];
    if let Some(stripped) = rest.strip_prefix('"') {
        let end = stripped.find('"')?;
        Some(stripped[..end].to_string())
    } else {
        let end = rest.find(',').unwrap_or(rest.len());
        Some(rest[..end].trim().to_string())
    }
}

pub fn parse_master_playlist(text: &str, base_url: &str) -> Vec<HlsVariant> {
    let base = Url::parse(base_url).ok();
    let lines: Vec<&str> = text.lines().map(|l| l.trim()).collect();
    let mut variants = Vec::new();

    for i in 0..lines.len() {
        let line = lines[i];
        if !line.starts_with("#EXT-X-STREAM-INF:") {
            continue;
        }
        let bw = parse_attr(line, "BANDWIDTH")
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        let resolution = parse_attr(line, "RESOLUTION");

        // Find next non-empty, non-comment line as the variant URI.
        let mut target_uri = None;
        for j in (i + 1)..lines.len() {
            let next = lines[j];
            if !next.is_empty() && !next.starts_with('#') {
                target_uri = Some(next);
                break;
            }
        }
        let Some(uri) = target_uri else { continue };
        let resolved = base
            .as_ref()
            .and_then(|b| b.join(uri).ok())
            .map(|u| u.to_string())
            .unwrap_or_else(|| uri.to_string());

        let label = match &resolution {
            Some(res) => format!("{} · {}", res.replace('x', "×"), format_bandwidth(bw)),
            None => format_bandwidth(bw),
        };
        variants.push(HlsVariant {
            url: resolved,
            resolution,
            bandwidth: bw,
            label,
        });
    }

    variants.sort_by(|a, b| b.bandwidth.cmp(&a.bandwidth));
    variants
}

pub struct ParsedMediaPlaylist {
    pub init_url: Option<String>,
    pub segments: Vec<String>,
    pub key_method: Option<String>,
    pub has_drm_key: bool,
}

pub fn parse_media_playlist(text: &str, base_url: &str) -> ParsedMediaPlaylist {
    let base = Url::parse(base_url).ok();
    let resolve = |uri: &str| -> String {
        base.as_ref()
            .and_then(|b| b.join(uri).ok())
            .map(|u| u.to_string())
            .unwrap_or_else(|| uri.to_string())
    };

    let mut init_url = None;
    let mut segments = Vec::new();
    let mut key_method = None;
    let mut has_drm_key = false;

    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("#EXT-X-KEY:") {
            let method = parse_attr(line, "METHOD").unwrap_or_default().to_ascii_uppercase();
            if method == "SAMPLE-AES" || method == "SAMPLE-AES-CTR" || method == "SAMPLE-AES-CENC" {
                has_drm_key = true;
            }
            if let Some(kf) = parse_attr(line, "KEYFORMAT") {
                let kf_low = kf.to_ascii_lowercase();
                if kf_low.contains("widevine")
                    || kf_low.contains("playready")
                    || kf_low.contains("fairplay")
                    || kf_low.contains("edef8ba9")
                {
                    has_drm_key = true;
                }
            }
            if method != "NONE" && !method.is_empty() {
                key_method = Some(method);
            }
            continue;
        }
        if line.starts_with("#EXT-X-MAP:") {
            if let Some(uri) = parse_attr(line, "URI") {
                init_url = Some(resolve(&uri));
            }
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        segments.push(resolve(line));
    }

    ParsedMediaPlaylist {
        init_url,
        segments,
        key_method,
        has_drm_key,
    }
}

async fn fetch_text(
    client: &Client,
    url: &str,
    referer: Option<&str>,
    user_agent: Option<&str>,
    cookies: Option<&str>,
) -> Result<String, String> {
    let resp = apply_request_headers(client.get(url), referer, user_agent, cookies)
        .send()
        .await
        .map_err(|e| format!("failed to fetch playlist: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("playlist returned HTTP {}", resp.status()));
    }
    resp.text()
        .await
        .map_err(|e| format!("failed to read playlist body: {}", e))
}

pub async fn probe_hls_variants(
    client: &Client,
    url: &str,
    referer: Option<&str>,
    user_agent: Option<&str>,
    cookies: Option<&str>,
) -> Result<Vec<HlsVariant>, String> {
    let text = fetch_text(client, url, referer, user_agent, cookies).await?;
    Ok(parse_master_playlist(&text, url))
}

pub async fn run_hls_download(
    item: DownloadItem,
    ctx: RunContext,
    configured_ffmpeg: String,
) -> EngineOutcome {
    let _ = ctx
        .db
        .update_status(&item.id, DownloadStatus::Probing, None);

    let Some(ffmpeg_bin) = resolve_ffmpeg(&configured_ffmpeg) else {
        let msg = "FFmpeg was not found in PATH. Install FFmpeg or set its path in Settings to download HLS (.m3u8) streams.".to_string();
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    };

    // 1. Fetch playlist (and auto-select highest bandwidth variant if master).
    let mut active_url = item.url.clone();
    let mut playlist_text = match fetch_text(
        &ctx.client,
        &active_url,
        item.referer.as_deref(),
        item.user_agent.as_deref(),
        item.cookies.as_deref(),
    )
    .await
    {
        Ok(t) => t,
        Err(e) => {
            let _ = ctx
                .db
                .update_status(&item.id, DownloadStatus::Failed, Some(&e));
            return EngineOutcome::Failed { message: e };
        }
    };

    let variants = parse_master_playlist(&playlist_text, &active_url);
    if let Some(best) = variants.first() {
        active_url = best.url.clone();
        playlist_text = match fetch_text(
            &ctx.client,
            &active_url,
            item.referer.as_deref(),
            item.user_agent.as_deref(),
            item.cookies.as_deref(),
        )
        .await
        {
            Ok(t) => t,
            Err(e) => {
                let _ = ctx
                    .db
                    .update_status(&item.id, DownloadStatus::Failed, Some(&e));
                return EngineOutcome::Failed { message: e };
            }
        };
    }

    let media = parse_media_playlist(&playlist_text, &active_url);
    if media.has_drm_key {
        let msg = "This HLS stream uses DRM encryption and cannot be downloaded.".to_string();
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }
    if media.segments.is_empty() {
        let msg = "No media segments found in HLS playlist.".to_string();
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }

    let _ = ctx
        .db
        .update_status(&item.id, DownloadStatus::Downloading, None);

    // 2. For standard AES-128 encrypted (non-DRM) streams, delegate directly to FFmpeg.
    if media.key_method.is_some() {
        return run_ffmpeg_direct(&item, &active_url, &ffmpeg_bin, &ctx).await;
    }

    // 3. Parallel segment download with resume support!
    let temp_dir = PathBuf::from(&item.save_dir).join(format!(".fluxhls_{}", item.id));
    if let Err(e) = std::fs::create_dir_all(&temp_dir) {
        let msg = format!("failed to create HLS temp dir: {}", e);
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }

    let is_fmp4 = media.init_url.is_some();
    let seg_ext = if is_fmp4 { "m4s" } else { "ts" };
    let total_count = media.segments.len();

    // Download optional fMP4 init segment first.
    let init_path = if let Some(ref init_url) = media.init_url {
        let p = temp_dir.join("init.mp4");
        if !p.exists() {
            let resp = apply_request_headers(
                ctx.client.get(init_url),
                item.referer.as_deref(),
                item.user_agent.as_deref(),
                item.cookies.as_deref(),
            )
            .send()
            .await;
            match resp {
                Ok(r) if r.status().is_success() => match r.bytes().await {
                    Ok(b) => {
                        if let Err(e) = std::fs::write(&p, &b) {
                            let msg = format!("failed to write init segment: {}", e);
                            let _ = ctx
                                .db
                                .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
                            return EngineOutcome::Failed { message: msg };
                        }
                    }
                    Err(e) => {
                        let msg = format!("failed to read init segment: {}", e);
                        let _ = ctx
                            .db
                            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
                        return EngineOutcome::Failed { message: msg };
                    }
                },
                _ => {
                    let msg = "failed to download fMP4 init segment".to_string();
                    let _ = ctx
                        .db
                        .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
                    return EngineOutcome::Failed { message: msg };
                }
            }
        }
        Some(p)
    } else {
        None
    };

    let next_idx = Arc::new(AtomicUsize::new(0));
    let completed_count = Arc::new(AtomicUsize::new(0));
    let total_bytes = Arc::new(AtomicU64::new(0));
    let bytes_since_tick = Arc::new(AtomicU64::new(0));
    let active_workers = Arc::new(AtomicUsize::new(0));
    let fatal_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let done_flag = Arc::new(AtomicBool::new(false));
    let seg_urls = Arc::new(media.segments);
    let worker_count = item.max_connections.clamp(1, 16) as usize;

    // Pre-account for already-downloaded segments on resume.
    for i in 0..total_count {
        let p = temp_dir.join(format!("seg_{:05}.{}", i, seg_ext));
        if let Ok(meta) = std::fs::metadata(&p) {
            if meta.len() > 0 {
                completed_count.fetch_add(1, Ordering::Relaxed);
                total_bytes.fetch_add(meta.len(), Ordering::Relaxed);
            }
        }
    }

    // Progress ticker task.
    let t_done = done_flag.clone();
    let t_completed = completed_count.clone();
    let t_bytes = total_bytes.clone();
    let t_delta = bytes_since_tick.clone();
    let t_active = active_workers.clone();
    let t_tx = ctx.progress_tx.clone();
    let t_id = item.id.clone();
    let ticker = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(250));
        let mut last = Instant::now();
        let mut ema = 0.0f64;
        loop {
            interval.tick().await;
            if t_done.load(Ordering::Relaxed) {
                break;
            }
            let now = Instant::now();
            let dt = now.duration_since(last).as_secs_f64().max(0.05);
            last = now;
            let delta = t_delta.swap(0, Ordering::Relaxed);
            let inst = delta as f64 / dt;
            ema = if ema == 0.0 { inst } else { ema * 0.65 + inst * 0.35 };
            let speed = ema as u64;

            let done_segs = t_completed.load(Ordering::Relaxed) as u64;
            let bytes = t_bytes.load(Ordering::Relaxed);
            let est_total = if done_segs > 0 {
                Some(((bytes as f64 / done_segs as f64) * total_count as f64) as u64)
            } else {
                None
            };
            let eta = est_total.and_then(|tot| {
                if speed > 0 && bytes < tot {
                    Some((tot - bytes) / speed)
                } else {
                    None
                }
            });

            let seg_rec = SegmentRecord {
                id: 0,
                start: 0,
                current: done_segs,
                end: (total_count.saturating_sub(1)) as u64,
                state: SegmentState::Active,
                speed,
            };
            let _ = t_tx.send(DownloadProgressItem {
                id: t_id.clone(),
                downloaded_bytes: bytes,
                total_size: est_total,
                speed,
                eta_seconds: eta,
                active_connections: t_active.load(Ordering::Relaxed) as u32,
                status: DownloadStatus::Downloading,
                segments: vec![seg_rec],
            });
        }
    });

    let referer = Arc::new(item.referer.clone());
    let user_agent = Arc::new(item.user_agent.clone());
    let cookies = Arc::new(item.cookies.clone());
    let temp_dir_arc = Arc::new(temp_dir.clone());

    let mut handles = Vec::with_capacity(worker_count);
    for _ in 0..worker_count {
        let next_idx = next_idx.clone();
        let completed_count = completed_count.clone();
        let total_bytes = total_bytes.clone();
        let bytes_since_tick = bytes_since_tick.clone();
        let active_workers = active_workers.clone();
        let fatal_error = fatal_error.clone();
        let seg_urls = seg_urls.clone();
        let client = ctx.client.clone();
        let rate_limiter = ctx.rate_limiter.clone();
        let cancel_rx = ctx.cancel_rx.clone();
        let referer = referer.clone();
        let user_agent = user_agent.clone();
        let cookies = cookies.clone();
        let temp_dir_arc = temp_dir_arc.clone();

        handles.push(tokio::spawn(async move {
            active_workers.fetch_add(1, Ordering::Relaxed);
            loop {
                if *cancel_rx.borrow() || fatal_error.lock().unwrap().is_some() {
                    break;
                }
                let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                if idx >= seg_urls.len() {
                    break;
                }
                let out_path = temp_dir_arc.join(format!("seg_{:05}.{}", idx, seg_ext));
                if let Ok(meta) = std::fs::metadata(&out_path) {
                    if meta.len() > 0 {
                        continue; // Already downloaded on previous attempt!
                    }
                }

                let seg_url = &seg_urls[idx];
                let mut ok = false;
                let mut last_err = String::new();
                for attempt in 0..4u32 {
                    if *cancel_rx.borrow() {
                        break;
                    }
                    let resp = apply_request_headers(
                        client.get(seg_url),
                        referer.as_deref(),
                        user_agent.as_deref(),
                        cookies.as_deref(),
                    )
                    .send()
                    .await;
                    match resp {
                        Ok(r) if r.status().is_success() => match r.bytes().await {
                            Ok(bytes) => {
                                let c_rx = cancel_rx.clone();
                                rate_limiter.acquire(bytes.len(), || *c_rx.borrow()).await;
                                if *cancel_rx.borrow() {
                                    break;
                                }
                                let tmp_file =
                                    temp_dir_arc.join(format!("seg_{:05}.tmp", idx));
                                if let Err(e) = std::fs::write(&tmp_file, &bytes)
                                    .and_then(|_| std::fs::rename(&tmp_file, &out_path))
                                {
                                    last_err = format!("disk write failed: {}", e);
                                    break;
                                }
                                total_bytes.fetch_add(bytes.len() as u64, Ordering::Relaxed);
                                bytes_since_tick
                                    .fetch_add(bytes.len() as u64, Ordering::Relaxed);
                                completed_count.fetch_add(1, Ordering::Relaxed);
                                ok = true;
                                break;
                            }
                            Err(e) => last_err = e.to_string(),
                        },
                        Ok(r) => last_err = format!("HTTP {}", r.status()),
                        Err(e) => last_err = e.to_string(),
                    }
                    tokio::time::sleep(Duration::from_millis(500 * (1u64 << attempt.min(3)))).await;
                }

                if !ok && !*cancel_rx.borrow() {
                    let mut fe = fatal_error.lock().unwrap();
                    if fe.is_none() {
                        *fe = Some(format!("HLS segment {} failed: {}", idx + 1, last_err));
                    }
                    break;
                }
            }
            active_workers.fetch_sub(1, Ordering::Relaxed);
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    done_flag.store(true, Ordering::Relaxed);
    let _ = ticker.await;

    let bytes_now = total_bytes.load(Ordering::Relaxed);
    let done_now = completed_count.load(Ordering::Relaxed);

    if *ctx.cancel_rx.borrow() {
        let _ = ctx.db.save_progress_and_segments(&item.id, bytes_now, None, &[]);
        let _ = ctx.db.update_status(&item.id, DownloadStatus::Paused, None);
        return EngineOutcome::Paused {
            downloaded_bytes: bytes_now,
        };
    }

    if let Some(err) = fatal_error.lock().unwrap().clone() {
        let _ = ctx.db.save_progress_and_segments(&item.id, bytes_now, None, &[]);
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&err));
        return EngineOutcome::Failed { message: err };
    }

    if done_now < total_count {
        let msg = format!("HLS download incomplete ({}/{} segments)", done_now, total_count);
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }

    // 4. Mux all segments cleanly into MP4 using FFmpeg (-c copy, lossless & instant).
    let full_path = Path::new(&item.full_path);
    if let Some(parent) = full_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let mux_res = if let Some(init_p) = init_path {
        // fMP4: concatenate init + media segments sequentially into a raw file, then remux.
        let joined = temp_dir.join("joined.mp4");
        let join_res = (|| -> std::io::Result<()> {
            use std::io::Write;
            let mut out = std::fs::File::create(&joined)?;
            out.write_all(&std::fs::read(&init_p)?)?;
            for i in 0..total_count {
                let p = temp_dir.join(format!("seg_{:05}.{}", i, seg_ext));
                out.write_all(&std::fs::read(&p)?)?;
            }
            out.flush()
        })();
        if let Err(e) = join_res {
            Err(format!("failed to join fMP4 segments: {}", e))
        } else {
            run_ffmpeg_cmd(
                &ffmpeg_bin,
                &[
                    "-y",
                    "-i",
                    &joined.to_string_lossy(),
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    &full_path.to_string_lossy(),
                ],
            )
            .await
        }
    } else {
        // MPEG-TS: use FFmpeg concat demuxer.
        let list_path = temp_dir.join("concat.txt");
        let mut list_body = String::new();
        for i in 0..total_count {
            let p = temp_dir.join(format!("seg_{:05}.{}", i, seg_ext));
            let norm = p.to_string_lossy().replace('\\', "/").replace('\'', "'\\''");
            list_body.push_str(&format!("file '{}'\n", norm));
        }
        if let Err(e) = std::fs::write(&list_path, list_body) {
            Err(format!("failed to write concat list: {}", e))
        } else {
            run_ffmpeg_cmd(
                &ffmpeg_bin,
                &[
                    "-y",
                    "-f",
                    "concat",
                    "-safe",
                    "0",
                    "-i",
                    &list_path.to_string_lossy(),
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    &full_path.to_string_lossy(),
                ],
            )
            .await
        }
    };

    if let Err(e) = mux_res {
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&e));
        return EngineOutcome::Failed { message: e };
    }

    // Clean up temporary HLS segment directory.
    let _ = std::fs::remove_dir_all(&temp_dir);

    let final_size = std::fs::metadata(full_path).map(|m| m.len()).unwrap_or(bytes_now);
    let _ = ctx
        .db
        .save_progress_and_segments(&item.id, final_size, Some(final_size), &[]);
    let _ = ctx
        .db
        .update_status(&item.id, DownloadStatus::Completed, None);

    EngineOutcome::Completed {
        downloaded_bytes: final_size,
        total_size: Some(final_size),
    }
}

async fn run_ffmpeg_direct(
    item: &DownloadItem,
    playlist_url: &str,
    ffmpeg_bin: &str,
    ctx: &RunContext,
) -> EngineOutcome {
    let mut header_lines = String::new();
    if let Some(ref ua) = item.user_agent {
        if !ua.trim().is_empty() {
            header_lines.push_str(&format!("User-Agent: {}\r\n", ua.trim()));
        }
    }
    if let Some(ref r) = item.referer {
        if !r.trim().is_empty() {
            header_lines.push_str(&format!("Referer: {}\r\n", r.trim()));
        }
    }
    if let Some(ref ck) = item.cookies {
        if !ck.trim().is_empty() {
            header_lines.push_str(&format!("Cookie: {}\r\n", ck.trim()));
        }
    }

    let mut args = vec!["-y".to_string()];
    if !header_lines.is_empty() {
        args.push("-headers".to_string());
        args.push(header_lines);
    }
    args.extend([
        "-i".to_string(),
        playlist_url.to_string(),
        "-c".to_string(),
        "copy".to_string(),
        "-movflags".to_string(),
        "+faststart".to_string(),
        item.full_path.clone(),
    ]);
    let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    match run_ffmpeg_cmd(ffmpeg_bin, &arg_refs).await {
        Ok(()) => {
            let sz = std::fs::metadata(&item.full_path).map(|m| m.len()).unwrap_or(0);
            let _ = ctx.db.save_progress_and_segments(&item.id, sz, Some(sz), &[]);
            let _ = ctx
                .db
                .update_status(&item.id, DownloadStatus::Completed, None);
            EngineOutcome::Completed {
                downloaded_bytes: sz,
                total_size: Some(sz),
            }
        }
        Err(e) => {
            let _ = ctx
                .db
                .update_status(&item.id, DownloadStatus::Failed, Some(&e));
            EngineOutcome::Failed { message: e }
        }
    }
}

async fn run_ffmpeg_cmd(ffmpeg_bin: &str, args: &[&str]) -> Result<(), String> {
    let bin = ffmpeg_bin.to_string();
    let owned: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    tokio::task::spawn_blocking(move || {
        let mut cmd = std::process::Command::new(&bin);
        cmd.args(&owned)
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let output = cmd
            .output()
            .map_err(|e| format!("failed to start FFmpeg: {}", e))?;
        if output.status.success() {
            Ok(())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let tail: String = stderr
                .lines()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join(" | ");
            Err(format!("FFmpeg mux failed: {}", tail))
        }
    })
    .await
    .map_err(|e| format!("FFmpeg task error: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_master_playlist_sorted_by_bandwidth() {
        let m3u8 = r#"#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080
hd/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720
https://cdn.example.com/720p.m3u8
"#;
        let variants = parse_master_playlist(m3u8, "https://example.com/video/master.m3u8");
        assert_eq!(variants.len(), 3);
        assert_eq!(variants[0].resolution.as_deref(), Some("1920x1080"));
        assert_eq!(variants[0].url, "https://example.com/video/hd/index.m3u8");
        assert_eq!(variants[1].url, "https://cdn.example.com/720p.m3u8");
        assert_eq!(variants[2].url, "https://example.com/video/low/index.m3u8");
    }

    #[test]
    fn parses_media_playlist_and_detects_drm() {
        let m3u8 = r#"#EXTM3U
#EXT-X-MAP:URI="init.mp4"
#EXTINF:6.0,
seg1.m4s
#EXTINF:6.0,
seg2.m4s
"#;
        let parsed = parse_media_playlist(m3u8, "https://cdn.example.com/hls/stream.m3u8");
        assert!(!parsed.has_drm_key);
        assert_eq!(parsed.init_url.as_deref(), Some("https://cdn.example.com/hls/init.mp4"));
        assert_eq!(parsed.segments.len(), 2);

        let drm_m3u8 = r#"#EXTM3U
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://test"
#EXTINF:6.0,
seg1.ts
"#;
        let drm = parse_media_playlist(drm_m3u8, "https://cdn.example.com/drm.m3u8");
        assert!(drm.has_drm_key);
    }
}
