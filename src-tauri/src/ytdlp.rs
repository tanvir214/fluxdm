use crate::engine::EngineOutcome;
use crate::models::{sanitize_filename, DownloadItem, DownloadProgressItem, DownloadStatus, HlsVariant, ProbeResult, SegmentRecord, SegmentState};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Checks whether a URL belongs to a popular video site supported by yt-dlp
/// where MSE/blob players don't expose direct `.mp4` or `.m3u8` URLs.
pub fn looks_like_ytdlp_url(url: &str) -> bool {
    let low = url.to_ascii_lowercase();
    let hosts = [
        "youtube.com/watch",
        "youtube.com/shorts/",
        "youtube.com/live/",
        "music.youtube.com/watch",
        "youtu.be/",
        "vimeo.com/",
        "tiktok.com/",
        "twitter.com/",
        "x.com/",
        "instagram.com/reel",
        "instagram.com/p/",
        "facebook.com/watch",
        "facebook.com/reel",
        "fb.watch/",
        "twitch.tv/",
        "dailymotion.com/video",
        "bilibili.com/video",
        "reddit.com/r/",
    ];
    hosts.iter().any(|h| low.contains(h))
}

fn bundled_ytdlp_candidates() -> Vec<String> {
    let mut out = Vec::new();
    let exe_name = if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            out.push(dir.join("resources").join("bin").join(exe_name).to_string_lossy().to_string());
            out.push(dir.join("bin").join(exe_name).to_string_lossy().to_string());
            out.push(dir.join(exe_name).to_string_lossy().to_string());
        }
    }
    out.push("yt-dlp".to_string());
    out
}

pub fn resolve_ytdlp() -> Option<String> {
    for cand in bundled_ytdlp_candidates() {
        let mut cmd = std::process::Command::new(&cand);
        cmd.arg("--version")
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

fn default_quality_options() -> Vec<HlsVariant> {
    vec![
        HlsVariant {
            url: "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b".to_string(),
            resolution: None,
            bandwidth: 10_000,
            label: "Best Quality (MP4)".to_string(),
        },
        HlsVariant {
            url: "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/bv*[height<=1080]+ba/b".to_string(),
            resolution: Some("1080p".to_string()),
            bandwidth: 1080,
            label: "1080p Full HD (MP4)".to_string(),
        },
        HlsVariant {
            url: "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b".to_string(),
            resolution: Some("720p".to_string()),
            bandwidth: 720,
            label: "720p HD (MP4)".to_string(),
        },
        HlsVariant {
            url: "bv*[height<=480][ext=mp4]+ba[ext=m4a]/b[height<=480][ext=mp4]/bv*[height<=480]+ba/b".to_string(),
            resolution: Some("480p".to_string()),
            bandwidth: 480,
            label: "480p SD (MP4)".to_string(),
        },
        HlsVariant {
            url: "bv*[height<=360][ext=mp4]+ba[ext=m4a]/b[height<=360][ext=mp4]/b".to_string(),
            resolution: Some("360p".to_string()),
            bandwidth: 360,
            label: "360p (MP4)".to_string(),
        },
        HlsVariant {
            url: "audio:mp3".to_string(),
            resolution: None,
            bandwidth: 1,
            label: "Audio Only (MP3)".to_string(),
        },
    ]
}

fn format_approx_size(bytes: u64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("~{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else if bytes >= 1024 * 1024 {
        format!("~{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("~{:.0} KB", bytes as f64 / 1024.0)
    } else {
        format!("~{} B", bytes)
    }
}

fn estimate_format_bytes(f: &serde_json::Value, duration_secs: f64) -> Option<u64> {
    if let Some(sz) = f.get("filesize").and_then(|v| v.as_u64()) {
        if sz > 0 {
            return Some(sz);
        }
    }
    if let Some(sz) = f.get("filesize_approx").and_then(|v| v.as_u64()) {
        if sz > 0 {
            return Some(sz);
        }
    }
    if duration_secs > 0.0 {
        if let Some(tbr) = f.get("tbr").and_then(|v| v.as_f64()) {
            if tbr > 0.0 {
                // tbr is in kilobits per second.
                return Some(((tbr * 1000.0 / 8.0) * duration_secs) as u64);
            }
        }
    }
    None
}

fn build_quality_options_from_json(json: &serde_json::Value) -> Vec<HlsVariant> {
    let duration_secs = json.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let mut best_audio_bytes: u64 = 0;
    let mut per_height: std::collections::BTreeMap<u64, (u64, u64)> =
        std::collections::BTreeMap::new(); // height -> (best_size_bytes, max_fps)

    if let Some(formats) = json.get("formats").and_then(|v| v.as_array()) {
        for f in formats {
            let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
            let acodec = f.get("acodec").and_then(|v| v.as_str()).unwrap_or("none");
            let est = estimate_format_bytes(f, duration_secs).unwrap_or(0);

            if vcodec == "none" && acodec != "none" {
                if est > best_audio_bytes {
                    best_audio_bytes = est;
                }
                continue;
            }
            if vcodec == "none" {
                continue;
            }
            if let Some(h) = f.get("height").and_then(|v| v.as_u64()) {
                if h >= 144 {
                    let fps = f.get("fps").and_then(|v| v.as_f64()).unwrap_or(0.0) as u64;
                    let ext = f.get("ext").and_then(|v| v.as_str()).unwrap_or("");
                    let entry = per_height.entry(h).or_insert((0, 0));
                    // Prefer mp4/reasonable size estimate.
                    if est > 0 && (entry.0 == 0 || ext == "mp4" || est > entry.0) {
                        entry.0 = est;
                    }
                    if fps > entry.1 {
                        entry.1 = fps;
                    }
                }
            }
        }
    }

    if per_height.is_empty() {
        return default_quality_options();
    }

    let mut opts = Vec::new();
    let heights_desc: Vec<(u64, (u64, u64))> = per_height.into_iter().rev().collect();

    for (h, (v_bytes, fps)) in &heights_desc {
        if !matches!(*h, 2160 | 1440 | 1080 | 720 | 480 | 360 | 240 | 144) && opts.len() >= 6 {
            continue;
        }
        let fps_tag = if *fps >= 50 { format!("{}", fps) } else { String::new() };
        let res_name = match *h {
            2160 => format!("2160p{} 4K", fps_tag),
            1440 => format!("1440p{} 2K", fps_tag),
            1080 => format!("1080p{} HD", fps_tag),
            720 => format!("720p{} HD", fps_tag),
            _ => format!("{}p{}", h, fps_tag),
        };
        let total_est = if *v_bytes > 0 {
            *v_bytes + best_audio_bytes
        } else {
            0
        };
        let label = if total_est > 0 {
            format!("{} · MP4 · {}", res_name, format_approx_size(total_est))
        } else {
            format!("{} · MP4", res_name)
        };
        opts.push(HlsVariant {
            url: format!(
                "bv*[height<={h}][ext=mp4]+ba[ext=m4a]/b[height<={h}][ext=mp4]/bv*[height<={h}]+ba/b",
                h = h
            ),
            resolution: Some(format!("{}p", h)),
            bandwidth: *h,
            label,
        });
    }

    let audio_label = if best_audio_bytes > 0 {
        format!("Audio Only · MP3 · {}", format_approx_size(best_audio_bytes))
    } else {
        "Audio Only · MP3".to_string()
    };
    opts.push(HlsVariant {
        url: "audio:mp3".to_string(),
        resolution: None,
        bandwidth: 1,
        label: audio_label,
    });
    opts
}

struct TempCookieFile(std::path::PathBuf);

impl Drop for TempCookieFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Writes Netscape-format cookies (supplied by the browser extension) to a
/// short-lived temp file that is automatically deleted when dropped.
fn write_temp_cookies_file(cookies: Option<&str>) -> Option<TempCookieFile> {
    let raw = cookies?.trim();
    if !raw.starts_with("# Netscape") || raw.len() < 30 {
        return None;
    }
    let path = std::env::temp_dir().join(format!("fluxdm_ck_{}.txt", uuid::Uuid::new_v4()));
    std::fs::write(&path, raw).ok()?;
    Some(TempCookieFile(path))
}

pub async fn probe_ytdlp(url: &str, cookies: Option<&str>) -> Result<ProbeResult, String> {
    let Some(ytdlp_bin) = resolve_ytdlp() else {
        return Err("yt-dlp was not found in PATH or bundled tools. Reinstall FluxDM or install yt-dlp.".to_string());
    };

    let cookie_file = write_temp_cookies_file(cookies);
    let mut cmd = Command::new(&ytdlp_bin);
    cmd.args(["--no-playlist", "--no-warnings", "-J"]);
    if let Some(ref cf) = cookie_file {
        cmd.args(["--cookies", &cf.0.to_string_lossy()]);
    }
    cmd.arg(url)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = tokio::time::timeout(std::time::Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| "yt-dlp probe timed out.".to_string())?
        .map_err(|e| format!("failed to run yt-dlp: {}", e))?;

    drop(cookie_file);

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let msg = stderr.lines().last().unwrap_or("yt-dlp could not read this URL");
        if msg.to_ascii_lowercase().contains("sign in to confirm")
            || msg.to_ascii_lowercase().contains("not a bot")
        {
            return Err("YouTube requested sign-in verification. Open YouTube while signed in, reload the FluxDM extension, and click Download with FluxDM on the video.".to_string());
        }
        return Err(msg.to_string());
    }

    let json: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("failed to parse yt-dlp metadata: {}", e))?;

    let title = json
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("video")
        .trim();
    let file_name = sanitize_filename(&format!("{}.mp4", title));
    let total_size = json
        .get("filesize")
        .or_else(|| json.get("filesize_approx"))
        .and_then(|v| v.as_u64());
    let variants = build_quality_options_from_json(&json);

    Ok(ProbeResult {
        final_url: url.to_string(),
        file_name,
        total_size,
        accept_ranges: true,
        etag: None,
        last_modified: None,
        content_type: Some("video/mp4".to_string()),
        category: "Video".to_string(),
        is_hls: false,
        is_ytdlp: true,
        hls_variants: variants,
    })
}

fn parse_size_unit(val: f64, unit: &str) -> u64 {
    let u = unit.trim();
    let mult: f64 = match u {
        "B" => 1.0,
        "KiB" => 1024.0,
        "MiB" => 1024.0 * 1024.0,
        "GiB" => 1024.0 * 1024.0 * 1024.0,
        "KB" | "kB" => 1000.0,
        "MB" => 1_000_000.0,
        "GB" => 1_000_000_000.0,
        _ => 1.0,
    };
    (val * mult).max(0.0) as u64
}

fn parse_human_size(tok: &str) -> Option<u64> {
    let t = tok.trim().trim_start_matches('~');
    let split = t.find(|c: char| !c.is_ascii_digit() && c != '.')?;
    let num: f64 = t[..split].parse().ok()?;
    let unit = &t[split..];
    Some(parse_size_unit(num, unit))
}

fn parse_eta(tok: &str) -> Option<u64> {
    let parts: Vec<u64> = tok
        .trim()
        .split(':')
        .map(|p| p.parse::<u64>().ok())
        .collect::<Option<Vec<_>>>()?;
    match parts.as_slice() {
        [m, s] => Some(m * 60 + s),
        [h, m, s] => Some(h * 3600 + m * 60 + s),
        _ => None,
    }
}

/// Parses a single yt-dlp `--newline` stdout progress line such as:
/// `[download]  42.3% of  125.40MiB at    4.21MiB/s ETA 00:18`
pub fn parse_ytdlp_progress_line(line: &str) -> Option<(f64, Option<u64>, u64, Option<u64>)> {
    let rest = line.trim().strip_prefix("[download]")?.trim();
    let pct_end = rest.find('%')?;
    let pct: f64 = rest[..pct_end].trim().parse().ok()?;
    let after_pct = &rest[pct_end + 1..];

    let total = after_pct
        .split(" of ")
        .nth(1)
        .and_then(|s| s.split_whitespace().next())
        .and_then(parse_human_size);

    let speed = after_pct
        .split(" at ")
        .nth(1)
        .and_then(|s| s.split_whitespace().next())
        .and_then(|s| s.strip_suffix("/s"))
        .and_then(parse_human_size)
        .unwrap_or(0);

    let eta = after_pct
        .split(" ETA ")
        .nth(1)
        .and_then(|s| s.split_whitespace().next())
        .and_then(parse_eta);

    Some((pct.clamp(0.0, 100.0), total, speed, eta))
}

pub async fn run_ytdlp_download(
    item: DownloadItem,
    ctx: crate::engine::RunContext,
    speed_limit_bps: u64,
    ffmpeg_path: String,
) -> EngineOutcome {
    let _ = ctx
        .db
        .update_status(&item.id, DownloadStatus::Probing, None);

    let Some(ytdlp_bin) = resolve_ytdlp() else {
        let msg = "yt-dlp was not found in PATH or bundled tools. Reinstall FluxDM or install yt-dlp.".to_string();
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    };

    let format_spec = item
        .ytdlp_format
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b".to_string());
    let audio_only = format_spec == "audio:mp3";

    let full_path = Path::new(&item.full_path);
    if let Some(parent) = full_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let stem = full_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("video");
    let out_template = Path::new(&item.save_dir)
        .join(format!("{}.%(ext)s", stem))
        .to_string_lossy()
        .to_string();

    let mut cmd = Command::new(&ytdlp_bin);
    cmd.args(["--newline", "--no-playlist", "--no-warnings", "--continue"]);

    if audio_only {
        cmd.args(["-x", "--audio-format", "mp3", "-f", "bestaudio/best"]);
    } else {
        cmd.args(["-f", &format_spec, "--merge-output-format", "mp4"]);
    }

    // Always prefer configured or bundled FFmpeg so merging works with zero system PATH setup!
    if let Some(ff) = crate::hls::resolve_ffmpeg(&ffmpeg_path) {
        if ff != "ffmpeg" {
            let ff_loc = Path::new(&ff)
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or(ff);
            cmd.args(["--ffmpeg-location", &ff_loc]);
        }
    }
    if speed_limit_bps > 0 {
        let kbps = (speed_limit_bps / 1024).max(16);
        cmd.args(["--limit-rate", &format!("{}K", kbps)]);
    }
    if let Some(ref r) = item.referer {
        if !r.trim().is_empty() {
            cmd.args(["--referer", r.trim()]);
        }
    }
    if let Some(ref ua) = item.user_agent {
        if !ua.trim().is_empty() {
            cmd.args(["--user-agent", ua.trim()]);
        }
    }

    // Pass Netscape cookies via short-lived temp file (auto-deleted when download finishes).
    let cookie_file = write_temp_cookies_file(item.cookies.as_deref());
    if let Some(ref cf) = cookie_file {
        cmd.args(["--cookies", &cf.0.to_string_lossy()]);
    }

    cmd.args(["-o", &out_template, &item.url])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("failed to launch yt-dlp: {}", e);
            let _ = ctx
                .db
                .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
            return EngineOutcome::Failed { message: msg };
        }
    };

    let _ = ctx
        .db
        .update_status(&item.id, DownloadStatus::Downloading, None);

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let cancelled = Arc::new(AtomicBool::new(false));
    let last_err = Arc::new(tokio::sync::Mutex::new(String::new()));

    let err_slot = last_err.clone();
    let stderr_task = tokio::spawn(async move {
        if let Some(se) = stderr {
            let mut lines = BufReader::new(se).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    *err_slot.lock().await = line;
                }
            }
        }
    });

    let mut latest_downloaded = item.downloaded_bytes;
    let mut latest_total = item.total_size;
    let mut cancel_rx = ctx.cancel_rx.clone();
    let progress_tx = ctx.progress_tx.clone();
    let item_id = item.id.clone();

    if let Some(so) = stdout {
        let mut lines = BufReader::new(so).lines();
        loop {
            tokio::select! {
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        cancelled.store(true, Ordering::Relaxed);
                        let _ = child.kill().await;
                        break;
                    }
                }
                line_res = lines.next_line() => {
                    match line_res {
                        Ok(Some(line)) => {
                            if let Some((pct, tot_opt, speed, eta)) = parse_ytdlp_progress_line(&line) {
                                let total_for_pct = tot_opt.or(latest_total);
                                if let Some(t) = total_for_pct {
                                    latest_total = Some(t);
                                    latest_downloaded = ((pct / 100.0) * t as f64) as u64;
                                }
                                let seg_end = latest_total.unwrap_or(100).max(1);
                                let seg_cur = if latest_total.is_some() {
                                    latest_downloaded
                                } else {
                                    pct as u64
                                };
                                let _ = progress_tx.send(DownloadProgressItem {
                                    id: item_id.clone(),
                                    downloaded_bytes: latest_downloaded,
                                    total_size: latest_total,
                                    speed,
                                    eta_seconds: eta,
                                    active_connections: 1,
                                    status: DownloadStatus::Downloading,
                                    segments: vec![SegmentRecord {
                                        id: 0,
                                        start: 0,
                                        current: seg_cur,
                                        end: seg_end.saturating_sub(1),
                                        state: SegmentState::Active,
                                        speed,
                                    }],
                                });
                            }
                        }
                        Ok(None) | Err(_) => break,
                    }
                }
            }
        }
    }

    let status = child.wait().await;
    drop(cookie_file);
    let _ = stderr_task.await;

    if cancelled.load(Ordering::Relaxed) || *cancel_rx.borrow() {
        let _ = ctx
            .db
            .save_progress_and_segments(&item.id, latest_downloaded, latest_total, &[]);
        let _ = ctx.db.update_status(&item.id, DownloadStatus::Paused, None);
        return EngineOutcome::Paused {
            downloaded_bytes: latest_downloaded,
        };
    }

    match status {
        Ok(s) if s.success() => {
            let final_size = std::fs::metadata(full_path)
                .map(|m| m.len())
                .unwrap_or(latest_downloaded);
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
        _ => {
            let e_text = last_err.lock().await.clone();
            let msg = if e_text.to_ascii_lowercase().contains("sign in to confirm")
                || e_text.to_ascii_lowercase().contains("not a bot")
            {
                "YouTube requested sign-in verification. Grab the video using the FluxDM browser extension while signed into YouTube.".to_string()
            } else if e_text.is_empty() {
                "yt-dlp download failed".to_string()
            } else {
                e_text
            };
            let _ = ctx
                .db
                .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
            EngineOutcome::Failed { message: msg }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_ytdlp_urls() {
        assert!(looks_like_ytdlp_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ"));
        assert!(looks_like_ytdlp_url("https://youtu.be/dQw4w9WgXcQ"));
        assert!(looks_like_ytdlp_url("https://www.youtube.com/shorts/abc123"));
        assert!(!looks_like_ytdlp_url("https://example.com/archive.zip"));
    }

    #[test]
    fn parses_ytdlp_progress_output() {
        let line = "[download]  42.3% of  125.40MiB at    4.21MiB/s ETA 00:18";
        let (pct, total, speed, eta) = parse_ytdlp_progress_line(line).unwrap();
        assert!((pct - 42.3).abs() < 0.01);
        assert!(total.unwrap() > 120_000_000);
        assert!(speed > 4_000_000);
        assert_eq!(eta, Some(18));
    }
}
