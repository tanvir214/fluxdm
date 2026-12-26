use crate::db::Database;
use crate::models::{
    detect_category, sanitize_filename, DownloadItem, DownloadProgressItem, DownloadStatus,
    ProbeResult, SegmentRecord, SegmentState,
};
use crate::throttle::RateLimiter;
use bytes::Bytes;
use futures_util::StreamExt;
use reqwest::header::{
    HeaderMap, HeaderValue, ACCEPT_RANGES, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_RANGE,
    CONTENT_TYPE, COOKIE, ETAG, IF_RANGE, LAST_MODIFIED, RANGE, REFERER, USER_AGENT,
};
use reqwest::{Client, StatusCode};
use std::fs::{File, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot, watch};

/// Minimum remaining bytes required before an active segment can be split in half.
pub const MIN_SPLIT_SIZE: u64 = 256 * 1024;
/// Maximum retry attempts for a transient segment failure.
const MAX_SEGMENT_RETRIES: u32 = 5;

pub fn build_client(default_user_agent: &str) -> Result<Client, String> {
    let mut headers = HeaderMap::new();
    if let Ok(ua) = HeaderValue::from_str(default_user_agent) {
        headers.insert(USER_AGENT, ua);
    }
    Client::builder()
        .default_headers(headers)
        .redirect(reqwest::redirect::Policy::limited(10))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(30))
        .pool_max_idle_per_host(16)
        .build()
        .map_err(|e| format!("failed to build HTTP client: {}", e))
}

pub fn apply_request_headers(
    mut req: reqwest::RequestBuilder,
    referer: Option<&str>,
    user_agent: Option<&str>,
    cookies: Option<&str>,
) -> reqwest::RequestBuilder {
    if let Some(r) = referer.filter(|s| !s.trim().is_empty()) {
        if let Ok(v) = HeaderValue::from_str(r.trim()) {
            req = req.header(REFERER, v);
        }
    }
    if let Some(ua) = user_agent.filter(|s| !s.trim().is_empty()) {
        if let Ok(v) = HeaderValue::from_str(ua.trim()) {
            req = req.header(USER_AGENT, v);
        }
    }
    if let Some(ck) = cookies.filter(|s| !s.trim().is_empty() && !s.trim_start().starts_with("# Netscape")) {
        if let Ok(v) = HeaderValue::from_str(ck.trim()) {
            req = req.header(COOKIE, v);
        }
    }
    req
}

pub fn parse_content_disposition_filename(header_val: &str) -> Option<String> {
    // Support RFC 5987: filename*=UTF-8''encoded%20name.ext
    for part in header_val.split(';') {
        let trimmed = part.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("filename*=") {
            let value = trimmed["filename*=".len()..].trim().trim_matches('"');
            let encoded = if let Some(idx) = value.find("''") {
                &value[idx + 2..]
            } else {
                value
            };
            if let Ok(decoded) = urlencoding::decode(encoded) {
                let name = decoded.trim();
                if !name.is_empty() {
                    return Some(sanitize_filename(name));
                }
            }
        }
    }
    // Standard: filename="name.ext" or filename=name.ext
    for part in header_val.split(';') {
        let trimmed = part.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("filename=") {
            let value = trimmed["filename=".len()..]
                .trim()
                .trim_matches('"')
                .trim_matches('\'');
            if !value.is_empty() {
                let decoded = urlencoding::decode(value)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| value.to_string());
                return Some(sanitize_filename(&decoded));
            }
        }
    }
    None
}

pub fn filename_from_url(url_str: &str) -> String {
    let parsed = reqwest::Url::parse(url_str).ok();
    let last_seg = parsed
        .as_ref()
        .and_then(|u| u.path_segments())
        .and_then(|segs| segs.rev().find(|s| !s.is_empty()));

    if let Some(seg) = last_seg {
        let decoded = urlencoding::decode(seg)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| seg.to_string());
        let name = sanitize_filename(&decoded);
        if !name.is_empty() && name != "_" {
            return name;
        }
    }
    "download.bin".to_string()
}

fn parse_total_from_content_range(val: &str) -> Option<u64> {
    // e.g. "bytes 0-0/12345" or "bytes 0-0/*"
    let slash = val.rfind('/')?;
    let total = val[slash + 1..].trim();
    if total == "*" {
        None
    } else {
        total.parse::<u64>().ok()
    }
}

/// Probes a URL using HEAD (with a Range GET 0-0 fallback) to determine size, filename,
/// byte-range support, ETag, Last-Modified, and Content-Type.
pub async fn probe_url(
    client: &Client,
    url: &str,
    referer: Option<&str>,
    user_agent: Option<&str>,
    cookies: Option<&str>,
) -> Result<ProbeResult, String> {
    let mut final_url = url.to_string();
    let mut file_name: Option<String> = None;
    let mut total_size: Option<u64> = None;
    let mut accept_ranges = false;
    let mut etag: Option<String> = None;
    let mut last_modified: Option<String> = None;
    let mut content_type: Option<String> = None;

    // Fast path for YouTube and other yt-dlp supported video sites.
    if crate::ytdlp::looks_like_ytdlp_url(url) {
        return crate::ytdlp::probe_ytdlp(url, cookies).await;
    }

    // Fast path for obvious HLS (.m3u8) URLs.
    if crate::hls::looks_like_hls(url, None) {
        let variants = crate::hls::probe_hls_variants(client, url, referer, user_agent, cookies)
            .await
            .unwrap_or_default();
        let raw_name = filename_from_url(url);
        let base = raw_name
            .strip_suffix(".m3u8")
            .or_else(|| raw_name.strip_suffix(".M3U8"))
            .unwrap_or(&raw_name);
        let mp4_name = sanitize_filename(&format!("{}.mp4", base));
        return Ok(ProbeResult {
            final_url: url.to_string(),
            file_name: mp4_name,
            total_size: None,
            accept_ranges: true,
            etag: None,
            last_modified: None,
            content_type: Some("application/vnd.apple.mpegurl".to_string()),
            category: "Video".to_string(),
            is_hls: true,
            is_ytdlp: false,
            hls_variants: variants,
        });
    }

    let head_resp = apply_request_headers(client.head(url), referer, user_agent, cookies)
        .send()
        .await;

    let mut need_range_probe = true;
    if let Ok(resp) = head_resp {
        if resp.status().is_success() {
            final_url = resp.url().to_string();
            let h = resp.headers();
            if let Some(cd) = h.get(CONTENT_DISPOSITION).and_then(|v| v.to_str().ok()) {
                file_name = parse_content_disposition_filename(cd);
            }
            if let Some(cl) = h
                .get(CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok())
            {
                total_size = Some(cl);
            }
            if let Some(ar) = h.get(ACCEPT_RANGES).and_then(|v| v.to_str().ok()) {
                if ar.to_ascii_lowercase().contains("bytes") {
                    accept_ranges = true;
                }
            }
            etag = h.get(ETAG).and_then(|v| v.to_str().ok()).map(|s| s.to_string());
            last_modified = h
                .get(LAST_MODIFIED)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            content_type = h
                .get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.split(';').next().unwrap_or(s).trim().to_string());

            if total_size.is_some() && accept_ranges {
                need_range_probe = false;
            }
        }
    }

    if need_range_probe {
        let get_req = apply_request_headers(client.get(&final_url), referer, user_agent, cookies)
            .header(RANGE, "bytes=0-0");
        match get_req.send().await {
            Ok(resp) => {
                let status = resp.status();
                if !status.is_success() && status != StatusCode::PARTIAL_CONTENT {
                    return Err(format!("server returned HTTP {}", status));
                }
                final_url = resp.url().to_string();
                let h = resp.headers();
                if file_name.is_none() {
                    if let Some(cd) = h.get(CONTENT_DISPOSITION).and_then(|v| v.to_str().ok()) {
                        file_name = parse_content_disposition_filename(cd);
                    }
                }
                if status == StatusCode::PARTIAL_CONTENT {
                    accept_ranges = true;
                    if let Some(cr) = h.get(CONTENT_RANGE).and_then(|v| v.to_str().ok()) {
                        if let Some(t) = parse_total_from_content_range(cr) {
                            total_size = Some(t);
                        }
                    }
                } else {
                    if let Some(ar) = h.get(ACCEPT_RANGES).and_then(|v| v.to_str().ok()) {
                        if ar.to_ascii_lowercase().contains("bytes") {
                            accept_ranges = true;
                        }
                    }
                    if total_size.is_none() {
                        if let Some(cl) = h
                            .get(CONTENT_LENGTH)
                            .and_then(|v| v.to_str().ok())
                            .and_then(|s| s.parse::<u64>().ok())
                        {
                            total_size = Some(cl);
                        }
                    }
                }
                if etag.is_none() {
                    etag = h.get(ETAG).and_then(|v| v.to_str().ok()).map(|s| s.to_string());
                }
                if last_modified.is_none() {
                    last_modified = h
                        .get(LAST_MODIFIED)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.to_string());
                }
                if content_type.is_none() {
                    content_type = h
                        .get(CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .map(|s| s.split(';').next().unwrap_or(s).trim().to_string());
                }
                // Drop resp immediately without reading body.
            }
            Err(e) => {
                if total_size.is_none() {
                    return Err(format!("probe failed: {}", e));
                }
            }
        }
    }

    let is_hls = crate::hls::looks_like_hls(&final_url, content_type.as_deref());
    let hls_variants = if is_hls {
        crate::hls::probe_hls_variants(client, &final_url, referer, user_agent, cookies)
            .await
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let resolved_name = if is_hls {
        let raw = file_name.unwrap_or_else(|| filename_from_url(&final_url));
        let base = raw
            .strip_suffix(".m3u8")
            .or_else(|| raw.strip_suffix(".M3U8"))
            .unwrap_or(&raw);
        sanitize_filename(&format!("{}.mp4", base))
    } else {
        file_name.unwrap_or_else(|| filename_from_url(&final_url))
    };
    let category = if is_hls {
        "Video".to_string()
    } else {
        detect_category(&resolved_name, content_type.as_deref())
    };

    Ok(ProbeResult {
        final_url,
        file_name: resolved_name,
        total_size: if is_hls { None } else { total_size },
        accept_ranges: if is_hls { true } else { accept_ranges },
        etag,
        last_modified,
        content_type,
        category,
        is_hls,
        is_ytdlp: false,
        hls_variants,
    })
}

enum WriteCmd {
    Write { offset: u64, data: Bytes },
    Flush(oneshot::Sender<Result<(), String>>),
    Shutdown,
}

struct DiskWriterHandle {
    tx: mpsc::Sender<WriteCmd>,
    join: Option<std::thread::JoinHandle<()>>,
    error: Arc<Mutex<Option<String>>>,
}

impl DiskWriterHandle {
    fn open(part_path: &Path, prealloc_size: Option<u64>) -> Result<Self, String> {
        if let Some(parent) = part_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create save directory: {}", e))?;
        }
        let mut file: File = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(part_path)
            .map_err(|e| format!("failed to open temp file '{}': {}", part_path.display(), e))?;

        if let Some(sz) = prealloc_size {
            let current_len = file.metadata().map(|m| m.len()).unwrap_or(0);
            if current_len < sz {
                file.set_len(sz)
                    .map_err(|e| format!("failed to pre-allocate file: {}", e))?;
            }
        }

        let (tx, mut rx) = mpsc::channel::<WriteCmd>(128);
        let err_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let err_thread = err_slot.clone();

        let join = std::thread::Builder::new()
            .name("fluxdm-disk-writer".to_string())
            .spawn(move || {
                // Track cursor position to skip redundant seek() syscalls on sequential writes.
                let mut cursor_pos: Option<u64> = None;
                while let Some(cmd) = rx.blocking_recv() {
                    match cmd {
                        WriteCmd::Write { offset, data } => {
                            let res = if cursor_pos == Some(offset) {
                                file.write_all(&data)
                            } else {
                                file.seek(SeekFrom::Start(offset))
                                    .and_then(|_| file.write_all(&data))
                            };
                            match res {
                                Ok(()) => {
                                    cursor_pos = Some(offset + data.len() as u64);
                                }
                                Err(e) => {
                                    cursor_pos = None;
                                    let mut slot = err_thread.lock().unwrap();
                                    if slot.is_none() {
                                        *slot = Some(format!("disk write error: {}", e));
                                    }
                                }
                            }
                        }
                        WriteCmd::Flush(reply) => {
                            let res = file
                                .flush()
                                .and_then(|_| file.sync_data())
                                .map_err(|e| format!("disk flush error: {}", e));
                            let _ = reply.send(res);
                        }
                        WriteCmd::Shutdown => {
                            let _ = file.flush();
                            let _ = file.sync_data();
                            break;
                        }
                    }
                }
            })
            .map_err(|e| format!("failed to spawn disk writer thread: {}", e))?;

        Ok(Self {
            tx,
            join: Some(join),
            error: err_slot,
        })
    }

    fn take_error(&self) -> Option<String> {
        self.error.lock().unwrap().clone()
    }

    async fn flush(&self) -> Result<(), String> {
        if let Some(err) = self.take_error() {
            return Err(err);
        }
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(WriteCmd::Flush(reply_tx))
            .await
            .map_err(|_| "disk writer closed unexpectedly".to_string())?;
        reply_rx
            .await
            .map_err(|_| "disk writer flush cancelled".to_string())?
    }

    fn shutdown(mut self) {
        let _ = self.tx.try_send(WriteCmd::Shutdown);
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

/// Race-free mutable range bounds for a single segment.
/// Because both `claim_chunk` and `try_split` lock this tiny mutex,
/// two workers can NEVER overlap or leave a gap when splitting mid-chunk.
struct SegmentBounds {
    current: u64,
    end: u64,
    state: SegmentState,
}

struct LiveSegment {
    id: u32,
    start: u64,
    bounds: Mutex<SegmentBounds>,
    bytes_since_tick: AtomicU64,
    speed: AtomicU64,
}

impl LiveSegment {
    fn new(id: u32, start: u64, current: u64, end: u64, state: SegmentState) -> Self {
        Self {
            id,
            start,
            bounds: Mutex::new(SegmentBounds {
                current,
                end,
                state,
            }),
            bytes_since_tick: AtomicU64::new(0),
            speed: AtomicU64::new(0),
        }
    }

    fn snapshot(&self) -> SegmentRecord {
        let b = self.bounds.lock().unwrap();
        SegmentRecord {
            id: self.id,
            start: self.start,
            current: b.current,
            end: b.end,
            state: b.state,
            speed: self.speed.load(Ordering::Relaxed),
        }
    }

    fn downloaded(&self) -> u64 {
        let b = self.bounds.lock().unwrap();
        let max_len = (b.end + 1).saturating_sub(self.start);
        b.current.saturating_sub(self.start).min(max_len)
    }
}

struct SegmentScheduler {
    segments: Vec<Arc<LiveSegment>>,
    next_id: u32,
    allow_split: bool,
    min_split_size: u64,
}

impl SegmentScheduler {
    fn new(initial: Vec<SegmentRecord>, allow_split: bool, min_split_size: u64) -> Self {
        let mut max_id = 0u32;
        let segments: Vec<Arc<LiveSegment>> = initial
            .into_iter()
            .map(|r| {
                max_id = max_id.max(r.id + 1);
                let st = if r.current > r.end {
                    SegmentState::Done
                } else if r.state == SegmentState::Active {
                    SegmentState::Pending
                } else {
                    r.state
                };
                Arc::new(LiveSegment::new(r.id, r.start, r.current, r.end, st))
            })
            .collect();
        Self {
            segments,
            next_id: max_id,
            allow_split,
            min_split_size,
        }
    }

    /// Assigns the next Pending segment, or dynamically splits the largest Active segment
    /// in half (IDM's signature dynamic file segmentation).
    fn acquire_work(&mut self) -> Option<Arc<LiveSegment>> {
        // 1. Pick any pending or retryable segment first.
        for seg in &self.segments {
            let mut b = seg.bounds.lock().unwrap();
            if b.state == SegmentState::Pending && b.current <= b.end {
                b.state = SegmentState::Active;
                return Some(seg.clone());
            }
        }

        if !self.allow_split {
            return None;
        }

        // 2. Find the Active segment with the largest remaining byte range.
        let mut best_seg: Option<(Arc<LiveSegment>, u64)> = None;
        for seg in &self.segments {
            let b = seg.bounds.lock().unwrap();
            if b.state == SegmentState::Active {
                let remaining = (b.end + 1).saturating_sub(b.current);
                if remaining >= self.min_split_size {
                    match &best_seg {
                        Some((_, best_rem)) if remaining <= *best_rem => {}
                        _ => best_seg = Some((seg.clone(), remaining)),
                    }
                }
            }
        }

        // 3. Split the winning segment cleanly in half.
        if let Some((target, _)) = best_seg {
            let new_range = {
                let mut b = target.bounds.lock().unwrap();
                let remaining = (b.end + 1).saturating_sub(b.current);
                if b.state != SegmentState::Active || remaining < self.min_split_size {
                    return None;
                }
                let mid = b.current + remaining / 2;
                let old_end = b.end;
                b.end = mid - 1;
                (mid, old_end)
            };

            let id = self.next_id;
            self.next_id += 1;
            let new_seg = Arc::new(LiveSegment::new(
                id,
                new_range.0,
                new_range.0,
                new_range.1,
                SegmentState::Active,
            ));
            self.segments.push(new_seg.clone());
            return Some(new_seg);
        }

        None
    }

    fn all_done(&self) -> bool {
        self.segments.iter().all(|seg| {
            let b = seg.bounds.lock().unwrap();
            b.state == SegmentState::Done || b.current > b.end
        })
    }

    fn snapshot_all(&self) -> (u64, u32, Vec<SegmentRecord>) {
        let mut recs: Vec<SegmentRecord> = self.segments.iter().map(|s| s.snapshot()).collect();
        recs.sort_by_key(|r| r.start);
        let downloaded: u64 = self.segments.iter().map(|s| s.downloaded()).sum();
        let active_count = recs
            .iter()
            .filter(|r| r.state == SegmentState::Active)
            .count() as u32;
        (downloaded, active_count, recs)
    }

    fn has_active_or_pending(&self) -> bool {
        self.segments.iter().any(|seg| {
            let b = seg.bounds.lock().unwrap();
            matches!(b.state, SegmentState::Active | SegmentState::Pending) && b.current <= b.end
        })
    }
}

#[allow(dead_code)]
pub enum EngineOutcome {
    Completed {
        downloaded_bytes: u64,
        total_size: Option<u64>,
    },
    Paused {
        downloaded_bytes: u64,
    },
    Failed {
        message: String,
    },
}

pub struct RunContext {
    pub client: Client,
    pub db: Arc<Database>,
    pub rate_limiter: RateLimiter,
    pub cancel_rx: watch::Receiver<bool>,
    pub progress_tx: mpsc::UnboundedSender<DownloadProgressItem>,
    pub min_split_size: u64,
}

pub async fn run_download(mut item: DownloadItem, ctx: RunContext) -> EngineOutcome {
    let part_path = Path::new(&item.part_path).to_path_buf();
    let full_path = Path::new(&item.full_path).to_path_buf();

    // 1. Probe if we don't have metadata yet (fresh download) or want to confirm ranges.
    if item.total_size.is_none() && item.downloaded_bytes == 0 {
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Probing, None);
        let _ = ctx.progress_tx.send(DownloadProgressItem {
            id: item.id.clone(),
            downloaded_bytes: 0,
            total_size: None,
            speed: 0,
            eta_seconds: None,
            active_connections: 0,
            status: DownloadStatus::Probing,
            segments: Vec::new(),
        });

        match probe_url(
            &ctx.client,
            &item.url,
            item.referer.as_deref(),
            item.user_agent.as_deref(),
            item.cookies.as_deref(),
        )
        .await
        {
            Ok(probe) => {
                item.url = probe.final_url;
                item.total_size = probe.total_size;
                item.accept_ranges = probe.accept_ranges;
                item.etag = probe.etag;
                item.last_modified = probe.last_modified;
                item.content_type = probe.content_type;
                let _ = ctx.db.update_probe_metadata(
                    &item.id,
                    &item.url,
                    item.total_size,
                    item.accept_ranges,
                    item.etag.as_deref(),
                    item.last_modified.as_deref(),
                    item.content_type.as_deref(),
                );
            }
            Err(err) => {
                if *ctx.cancel_rx.borrow() {
                    let _ = ctx.db.update_status(&item.id, DownloadStatus::Paused, None);
                    return EngineOutcome::Paused {
                        downloaded_bytes: 0,
                    };
                }
                let _ = ctx
                    .db
                    .update_status(&item.id, DownloadStatus::Failed, Some(&err));
                return EngineOutcome::Failed { message: err };
            }
        }
    }

    if *ctx.cancel_rx.borrow() {
        let _ = ctx.db.update_status(&item.id, DownloadStatus::Paused, None);
        return EngineOutcome::Paused {
            downloaded_bytes: item.downloaded_bytes,
        };
    }

    // Zero-byte file edge case.
    if item.total_size == Some(0) {
        if let Some(parent) = full_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Err(e) = File::create(&full_path) {
            let msg = format!("failed to create empty file: {}", e);
            let _ = ctx
                .db
                .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
            return EngineOutcome::Failed { message: msg };
        }
        let _ = ctx.db.save_progress_and_segments(&item.id, 0, Some(0), &[]);
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Completed, None);
        return EngineOutcome::Completed {
            downloaded_bytes: 0,
            total_size: Some(0),
        };
    }

    let _ = ctx
        .db
        .update_status(&item.id, DownloadStatus::Downloading, None);

    // 2. Fallback to single-stream download when server doesn't support byte ranges or size is unknown.
    if !item.accept_ranges || item.total_size.is_none() {
        return run_single_stream(item, ctx).await;
    }

    let total_size = item.total_size.unwrap();
    let initial_segments = if item.segments.is_empty() {
        vec![SegmentRecord {
            id: 0,
            start: 0,
            current: 0,
            end: total_size - 1,
            state: SegmentState::Pending,
            speed: 0,
        }]
    } else {
        item.segments.clone()
    };

    // 3. Open dedicated disk writer thread with pre-allocation.
    let writer = match DiskWriterHandle::open(&part_path, Some(total_size)) {
        Ok(w) => w,
        Err(msg) => {
            let _ = ctx
                .db
                .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
            return EngineOutcome::Failed { message: msg };
        }
    };

    let write_tx = writer.tx.clone();
    let writer_err = writer.error.clone();

    let scheduler = Arc::new(Mutex::new(SegmentScheduler::new(
        initial_segments,
        true,
        ctx.min_split_size,
    )));

    let fatal_error: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let done_flag = Arc::new(AtomicBool::new(false));
    let worker_count = item.max_connections.clamp(1, 32) as usize;

    // 4. Spawn progress / speed / checkpoint ticker task.
    let ticker_sched = scheduler.clone();
    let ticker_db = ctx.db.clone();
    let ticker_tx = ctx.progress_tx.clone();
    let ticker_id = item.id.clone();
    let ticker_done = done_flag.clone();
    let ticker_handle = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(250));
        let mut last_tick = Instant::now();
        let mut tick_count: u64 = 0;
        let mut ema_speed: f64 = 0.0;

        loop {
            interval.tick().await;
            if ticker_done.load(Ordering::Relaxed) {
                break;
            }
            let now = Instant::now();
            let dt = now.duration_since(last_tick).as_secs_f64().max(0.05);
            last_tick = now;
            tick_count += 1;

            let instant_total: u64 = {
                let s = ticker_sched.lock().unwrap();
                let mut sum = 0u64;
                for seg in &s.segments {
                    let b = seg.bytes_since_tick.swap(0, Ordering::Relaxed);
                    let seg_spd = (b as f64 / dt) as u64;
                    let prev = seg.speed.load(Ordering::Relaxed);
                    let smooth = if prev == 0 {
                        seg_spd
                    } else {
                        ((prev as f64) * 0.55 + (seg_spd as f64) * 0.45) as u64
                    };
                    seg.speed.store(smooth, Ordering::Relaxed);
                    sum += seg_spd;
                }
                sum
            };

            ema_speed = if ema_speed == 0.0 {
                instant_total as f64
            } else {
                ema_speed * 0.65 + (instant_total as f64) * 0.35
            };
            let speed_u64 = ema_speed as u64;

            let (downloaded, active_connections, segs) = {
                let s = ticker_sched.lock().unwrap();
                s.snapshot_all()
            };

            let eta_seconds = if speed_u64 > 0 && downloaded < total_size {
                Some((total_size - downloaded) / speed_u64)
            } else {
                None
            };

            let _ = ticker_tx.send(DownloadProgressItem {
                id: ticker_id.clone(),
                downloaded_bytes: downloaded,
                total_size: Some(total_size),
                speed: speed_u64,
                eta_seconds,
                active_connections,
                status: DownloadStatus::Downloading,
                segments: segs.clone(),
            });

            // Persist segment checkpoints to SQLite every ~1.25s.
            if tick_count % 5 == 0 {
                let _ = ticker_db.save_progress_and_segments(
                    &ticker_id,
                    downloaded,
                    Some(total_size),
                    &segs,
                );
            }
        }
    });

    // 5. Spawn parallel worker tasks with dynamic work stealing / splitting.
    let mut workers = Vec::with_capacity(worker_count);
    let url = Arc::new(item.url.clone());
    let referer = Arc::new(item.referer.clone());
    let user_agent = Arc::new(item.user_agent.clone());
    let cookies = Arc::new(item.cookies.clone());
    let if_range = Arc::new(item.etag.clone().or_else(|| item.last_modified.clone()));

    for worker_idx in 0..worker_count {
        let sched = scheduler.clone();
        let client = ctx.client.clone();
        let rate_limiter = ctx.rate_limiter.clone();
        let cancel_rx = ctx.cancel_rx.clone();
        let write_tx = write_tx.clone();
        let writer_err = writer_err.clone();
        let fatal_error = fatal_error.clone();
        let url = url.clone();
        let referer = referer.clone();
        let user_agent = user_agent.clone();
        let cookies = cookies.clone();
        let if_range = if_range.clone();

        workers.push(tokio::spawn(async move {
            // Slight stagger for additional connections so small files finish cleanly with 1 conn.
            if worker_idx > 0 {
                tokio::time::sleep(Duration::from_millis((worker_idx as u64) * 35)).await;
            }

            loop {
                if *cancel_rx.borrow() || fatal_error.lock().unwrap().is_some() {
                    break;
                }
                if let Some(err) = writer_err.lock().unwrap().clone() {
                    let mut fe = fatal_error.lock().unwrap();
                    if fe.is_none() {
                        *fe = Some(err);
                    }
                    break;
                }

                let seg = {
                    let mut s = sched.lock().unwrap();
                    s.acquire_work()
                };

                let Some(seg) = seg else {
                    // Check if anything is still active/pending that might become splittable soon.
                    let keep_waiting = {
                        let s = sched.lock().unwrap();
                        s.has_active_or_pending()
                    };
                    if !keep_waiting {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(80)).await;
                    continue;
                };

                let mut retries = 0u32;
                loop {
                    if *cancel_rx.borrow() || fatal_error.lock().unwrap().is_some() {
                        let mut b = seg.bounds.lock().unwrap();
                        if b.state == SegmentState::Active {
                            b.state = if b.current > b.end {
                                SegmentState::Done
                            } else {
                                SegmentState::Pending
                            };
                        }
                        seg.speed.store(0, Ordering::Relaxed);
                        break;
                    }

                    let (range_start, range_end) = {
                        let b = seg.bounds.lock().unwrap();
                        if b.current > b.end {
                            (b.current, b.end)
                        } else {
                            (b.current, b.end)
                        }
                    };
                    if range_start > range_end {
                        let mut b = seg.bounds.lock().unwrap();
                        b.state = SegmentState::Done;
                        seg.speed.store(0, Ordering::Relaxed);
                        break;
                    }

                    let mut req = apply_request_headers(
                        client.get(url.as_str()),
                        referer.as_deref(),
                        user_agent.as_deref(),
                        cookies.as_deref(),
                    )
                    .header(RANGE, format!("bytes={}-{}", range_start, range_end));

                    if let Some(ir) = if_range.as_ref() {
                        if !ir.is_empty() {
                            if let Ok(v) = HeaderValue::from_str(ir) {
                                req = req.header(IF_RANGE, v);
                            }
                        }
                    }

                    let resp = match req.send().await {
                        Ok(r) => r,
                        Err(e) => {
                            retries += 1;
                            if retries > MAX_SEGMENT_RETRIES {
                                let mut b = seg.bounds.lock().unwrap();
                                b.state = SegmentState::Failed;
                                let mut fe = fatal_error.lock().unwrap();
                                if fe.is_none() {
                                    *fe = Some(format!(
                                        "segment {} failed after {} retries: {}",
                                        seg.id, MAX_SEGMENT_RETRIES, e
                                    ));
                                }
                                break;
                            }
                            let backoff = Duration::from_secs(1u64 << (retries - 1).min(4));
                            tokio::time::sleep(backoff).await;
                            continue;
                        }
                    };

                    let status = resp.status();
                    if status == StatusCode::OK {
                        // Server ignored Range or If-Range detected file modification!
                        let msg = if range_start > 0 {
                            "Remote file changed or server rejected byte-range resume. Use 'Refresh URL' or restart.".to_string()
                        } else {
                            // If we're at byte 0 and requested a range, only safe if no other segment exists.
                            let only_one = { sched.lock().unwrap().segments.len() == 1 };
                            if !only_one {
                                "Server stopped supporting byte-range requests mid-download.".to_string()
                            } else {
                                // Allowed: stream from 0 to end in this single segment.
                                String::new()
                            }
                        };
                        if !msg.is_empty() {
                            let mut b = seg.bounds.lock().unwrap();
                            b.state = SegmentState::Failed;
                            let mut fe = fatal_error.lock().unwrap();
                            if fe.is_none() {
                                *fe = Some(msg);
                            }
                            break;
                        }
                    } else if status != StatusCode::PARTIAL_CONTENT {
                        retries += 1;
                        let is_fatal_http = matches!(
                            status,
                            StatusCode::NOT_FOUND | StatusCode::FORBIDDEN | StatusCode::GONE | StatusCode::UNAUTHORIZED
                        );
                        if is_fatal_http || retries > MAX_SEGMENT_RETRIES {
                            let mut b = seg.bounds.lock().unwrap();
                            b.state = SegmentState::Failed;
                            let mut fe = fatal_error.lock().unwrap();
                            if fe.is_none() {
                                *fe = Some(format!(
                                    "Server returned HTTP {} (link may have expired)",
                                    status
                                ));
                            }
                            break;
                        }
                        let backoff = Duration::from_secs(1u64 << (retries - 1).min(4));
                        tokio::time::sleep(backoff).await;
                        continue;
                    }

                    // Stream body chunks into disk writer.
                    let mut stream = resp.bytes_stream();
                    let mut stream_err: Option<String> = None;
                    let mut finished_seg = false;

                    while let Some(chunk_res) = stream.next().await {
                        if *cancel_rx.borrow() || fatal_error.lock().unwrap().is_some() {
                            break;
                        }
                        let chunk = match chunk_res {
                            Ok(c) => c,
                            Err(e) => {
                                stream_err = Some(e.to_string());
                                break;
                            }
                        };
                        if chunk.is_empty() {
                            continue;
                        }

                        // Atomically claim strictly valid bytes inside [current, end].
                        let (offset, take) = {
                            let mut b = seg.bounds.lock().unwrap();
                            if b.current > b.end {
                                finished_seg = true;
                                b.state = SegmentState::Done;
                                break;
                            }
                            let remaining = (b.end + 1) - b.current;
                            let take = (chunk.len() as u64).min(remaining) as usize;
                            let offset = b.current;
                            b.current += take as u64;
                            if b.current > b.end {
                                finished_seg = true;
                                b.state = SegmentState::Done;
                            }
                            (offset, take)
                        };

                        if take > 0 {
                            // Zero-copy slice (refcount bump only, no heap allocation per chunk!).
                            let data = if take == chunk.len() {
                                chunk
                            } else {
                                chunk.slice(..take)
                            };
                            let c_rx = cancel_rx.clone();
                            rate_limiter.acquire(take, || *c_rx.borrow()).await;
                            if write_tx.send(WriteCmd::Write { offset, data }).await.is_err() {
                                stream_err = Some("disk writer closed".to_string());
                                // Roll back un-written range so resume can re-fetch it.
                                let mut b = seg.bounds.lock().unwrap();
                                b.current = offset;
                                b.state = SegmentState::Failed;
                                break;
                            }
                            seg.bytes_since_tick
                                .fetch_add(take as u64, Ordering::Relaxed);
                            retries = 0; // Reset retry count on forward progress.
                        }

                        if finished_seg {
                            break;
                        }
                    }

                    // Check completion / pause / retry.
                    if *cancel_rx.borrow() || fatal_error.lock().unwrap().is_some() {
                        let mut b = seg.bounds.lock().unwrap();
                        if b.state == SegmentState::Active {
                            b.state = if b.current > b.end {
                                SegmentState::Done
                            } else {
                                SegmentState::Pending
                            };
                        }
                        seg.speed.store(0, Ordering::Relaxed);
                        break;
                    }

                    if finished_seg {
                        seg.speed.store(0, Ordering::Relaxed);
                        break;
                    }

                    // Did another worker shrink `end` so we're already done?
                    let remaining_now = {
                        let b = seg.bounds.lock().unwrap();
                        if b.current > b.end {
                            0
                        } else {
                            (b.end + 1) - b.current
                        }
                    };
                    if remaining_now == 0 {
                        let mut b = seg.bounds.lock().unwrap();
                        b.state = SegmentState::Done;
                        seg.speed.store(0, Ordering::Relaxed);
                        break;
                    }

                    // Stream ended early or dropped — retry remaining bytes!
                    retries += 1;
                    if retries > MAX_SEGMENT_RETRIES {
                        let mut b = seg.bounds.lock().unwrap();
                        b.state = SegmentState::Failed;
                        let mut fe = fatal_error.lock().unwrap();
                        if fe.is_none() {
                            *fe = Some(
                                stream_err
                                    .unwrap_or_else(|| "connection dropped repeatedly".to_string()),
                            );
                        }
                        break;
                    }
                    let backoff = Duration::from_secs(1u64 << (retries - 1).min(4));
                    tokio::time::sleep(backoff).await;
                }
            }
        }));
    }

    for w in workers {
        let _ = w.await;
    }

    done_flag.store(true, Ordering::Relaxed);
    let _ = ticker_handle.await;

    // 6. Flush & shut down disk writer cleanly before saving final state or renaming.
    let flush_res = writer.flush().await;
    writer.shutdown();

    if let Err(e) = flush_res {
        let mut fe = fatal_error.lock().unwrap();
        if fe.is_none() {
            *fe = Some(e);
        }
    }

    let (downloaded, _, mut final_segs) = {
        let s = scheduler.lock().unwrap();
        s.snapshot_all()
    };
    for s in &mut final_segs {
        s.speed = 0;
        if s.state == SegmentState::Active {
            s.state = if s.current > s.end {
                SegmentState::Done
            } else {
                SegmentState::Pending
            };
        }
    }

    let all_done = {
        let s = scheduler.lock().unwrap();
        s.all_done()
    };

    let err_opt = fatal_error.lock().unwrap().clone();
    if *ctx.cancel_rx.borrow() && !all_done {
        let _ = ctx.db.save_progress_and_segments(
            &item.id,
            downloaded,
            Some(total_size),
            &final_segs,
        );
        let _ = ctx.db.update_status(&item.id, DownloadStatus::Paused, None);
        return EngineOutcome::Paused {
            downloaded_bytes: downloaded,
        };
    }

    if let Some(msg) = err_opt {
        let _ = ctx.db.save_progress_and_segments(
            &item.id,
            downloaded,
            Some(total_size),
            &final_segs,
        );
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }

    if !all_done || downloaded < total_size {
        let msg = format!(
            "download incomplete ({} / {} bytes)",
            downloaded, total_size
        );
        let _ = ctx.db.save_progress_and_segments(
            &item.id,
            downloaded,
            Some(total_size),
            &final_segs,
        );
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }

    // 7. Atomically move temp .fluxpart file into its final destination path.
    if let Some(parent) = full_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if full_path.exists() {
        let _ = std::fs::remove_file(&full_path);
    }
    if let Err(e) = std::fs::rename(&part_path, &full_path) {
        let msg = format!("failed to finalize file: {}", e);
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }

    let _ = ctx.db.save_progress_and_segments(
        &item.id,
        total_size,
        Some(total_size),
        &final_segs,
    );
    let _ = ctx
        .db
        .update_status(&item.id, DownloadStatus::Completed, None);

    EngineOutcome::Completed {
        downloaded_bytes: total_size,
        total_size: Some(total_size),
    }
}

async fn run_single_stream(item: DownloadItem, ctx: RunContext) -> EngineOutcome {
    let part_path = Path::new(&item.part_path).to_path_buf();
    let full_path = Path::new(&item.full_path).to_path_buf();

    // Non-range downloads always restart from 0 cleanly.
    let _ = ctx.db.clear_segments(&item.id);
    if part_path.exists() {
        let _ = std::fs::remove_file(&part_path);
    }

    let writer = match DiskWriterHandle::open(&part_path, None) {
        Ok(w) => w,
        Err(msg) => {
            let _ = ctx
                .db
                .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
            return EngineOutcome::Failed { message: msg };
        }
    };

    let req = apply_request_headers(
        ctx.client.get(&item.url),
        item.referer.as_deref(),
        item.user_agent.as_deref(),
        item.cookies.as_deref(),
    );
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            writer.shutdown();
            let msg = format!("request failed: {}", e);
            let _ = ctx
                .db
                .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
            return EngineOutcome::Failed { message: msg };
        }
    };

    if !resp.status().is_success() {
        let msg = format!("server returned HTTP {}", resp.status());
        writer.shutdown();
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }

    let total_size = resp.content_length().or(item.total_size);
    let mut stream = resp.bytes_stream();
    let mut downloaded = 0u64;
    let mut last_emit = Instant::now();
    let mut bytes_since = 0u64;
    let mut cancelled = false;
    let mut error_msg: Option<String> = None;

    while let Some(chunk_res) = stream.next().await {
        if *ctx.cancel_rx.borrow() {
            cancelled = true;
            break;
        }
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                error_msg = Some(format!("stream error: {}", e));
                break;
            }
        };
        if chunk.is_empty() {
            continue;
        }

        let len = chunk.len();
        let c_rx = ctx.cancel_rx.clone();
        ctx.rate_limiter.acquire(len, || *c_rx.borrow()).await;
        if *ctx.cancel_rx.borrow() {
            cancelled = true;
            break;
        }

        if writer
            .tx
            .send(WriteCmd::Write {
                offset: downloaded,
                data: chunk,
            })
            .await
            .is_err()
        {
            error_msg = Some("disk writer closed".to_string());
            break;
        }

        downloaded += len as u64;
        bytes_since += len as u64;

        let now = Instant::now();
        if now.duration_since(last_emit) >= Duration::from_millis(250) {
            let dt = now.duration_since(last_emit).as_secs_f64().max(0.05);
            let speed = (bytes_since as f64 / dt) as u64;
            bytes_since = 0;
            last_emit = now;
            let eta = total_size.and_then(|t| {
                if speed > 0 && downloaded < t {
                    Some((t - downloaded) / speed)
                } else {
                    None
                }
            });
            let _ = ctx.progress_tx.send(DownloadProgressItem {
                id: item.id.clone(),
                downloaded_bytes: downloaded,
                total_size,
                speed,
                eta_seconds: eta,
                active_connections: 1,
                status: DownloadStatus::Downloading,
                segments: vec![SegmentRecord {
                    id: 0,
                    start: 0,
                    current: downloaded,
                    end: total_size.map(|t| t.saturating_sub(1)).unwrap_or(downloaded),
                    state: SegmentState::Active,
                    speed,
                }],
            });
        }
    }

    let flush_res = writer.flush().await;
    writer.shutdown();

    if let Err(e) = flush_res {
        error_msg.get_or_insert(e);
    }

    if cancelled {
        let _ = ctx.db.save_progress_and_segments(&item.id, 0, total_size, &[]);
        let _ = ctx.db.update_status(&item.id, DownloadStatus::Paused, None);
        return EngineOutcome::Paused {
            downloaded_bytes: 0,
        };
    }

    if let Some(msg) = error_msg {
        let _ = ctx.db.save_progress_and_segments(&item.id, 0, total_size, &[]);
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }

    if let Some(parent) = full_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if full_path.exists() {
        let _ = std::fs::remove_file(&full_path);
    }
    if let Err(e) = std::fs::rename(&part_path, &full_path) {
        let msg = format!("failed to finalize file: {}", e);
        let _ = ctx
            .db
            .update_status(&item.id, DownloadStatus::Failed, Some(&msg));
        return EngineOutcome::Failed { message: msg };
    }

    let _ = ctx
        .db
        .save_progress_and_segments(&item.id, downloaded, Some(downloaded), &[]);
    let _ = ctx
        .db
        .update_status(&item.id, DownloadStatus::Completed, None);

    EngineOutcome::Completed {
        downloaded_bytes: downloaded,
        total_size: Some(downloaded),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_mock_range_server(
        payload: Vec<u8>,
        support_ranges: bool,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let url = format!("http://{}/testfile.bin", addr);
        let data = Arc::new(payload);

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let data = data.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = match socket.read(&mut buf).await {
                        Ok(n) if n > 0 => n,
                        _ => return,
                    };
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let method = first_line.split_whitespace().next().unwrap_or("GET");
                    let range_hdr = req
                        .lines()
                        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
                        .map(|l| l.split_once(':').unwrap().1.trim().to_string());

                    if method == "HEAD" {
                        let ar = if support_ranges { "bytes" } else { "none" };
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nAccept-Ranges: {}\r\nETag: \"v1\"\r\nContent-Disposition: attachment; filename=\"sample.bin\"\r\nConnection: close\r\n\r\n",
                            data.len(),
                            ar
                        );
                        let _ = socket.write_all(resp.as_bytes()).await;
                        return;
                    }

                    if support_ranges {
                        if let Some(rh) = range_hdr {
                            if let Some(spec) = rh.strip_prefix("bytes=") {
                                let (s, e) = spec.split_once('-').unwrap_or(("0", ""));
                                let start: usize = s.parse().unwrap_or(0);
                                let end: usize = if e.is_empty() {
                                    data.len() - 1
                                } else {
                                    e.parse::<usize>().unwrap_or(data.len() - 1).min(data.len() - 1)
                                };
                                let slice = &data[start..=end];
                                let header = format!(
                                    "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n",
                                    slice.len(),
                                    start,
                                    end,
                                    data.len()
                                );
                                let _ = socket.write_all(header.as_bytes()).await;
                                let _ = socket.write_all(slice).await;
                                return;
                            }
                        }
                    }

                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nAccept-Ranges: none\r\nConnection: close\r\n\r\n",
                        data.len()
                    );
                    let _ = socket.write_all(header.as_bytes()).await;
                    let _ = socket.write_all(&data).await;
                });
            }
        });

        (url, handle)
    }

    #[test]
    fn parses_content_disposition_variants() {
        assert_eq!(
            parse_content_disposition_filename("attachment; filename=\"my report.pdf\""),
            Some("my report.pdf".to_string())
        );
        assert_eq!(
            parse_content_disposition_filename("attachment; filename*=UTF-8''hello%20world.zip"),
            Some("hello world.zip".to_string())
        );
    }

    #[tokio::test]
    async fn dynamic_multi_segment_download_matches_byte_for_byte() {
        let size = 1024 * 1024 + 137; // ~1 MB + odd bytes
        let payload: Vec<u8> = (0..size).map(|i| ((i * 31 + 7) % 251) as u8).collect();
        let (url, srv) = spawn_mock_range_server(payload.clone(), true).await;

        let tmp = std::env::temp_dir().join(format!("fluxdm_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let full_path = tmp.join("sample.bin");
        let part_path = tmp.join("sample.bin.fluxpart");

        let db = Arc::new(Database::open_in_memory().unwrap());
        let item = DownloadItem {
            id: "t1".into(),
            url,
            file_name: "sample.bin".into(),
            save_dir: tmp.to_string_lossy().into(),
            full_path: full_path.to_string_lossy().into(),
            part_path: part_path.to_string_lossy().into(),
            total_size: None,
            downloaded_bytes: 0,
            speed: 0,
            eta_seconds: None,
            status: DownloadStatus::Queued,
            category: "Other".into(),
            queue_name: "Main".into(),
            accept_ranges: false,
            max_connections: 8,
            active_connections: 0,
            etag: None,
            last_modified: None,
            content_type: None,
            referer: None,
            user_agent: None,
            cookies: None,
            is_hls: false,
            is_ytdlp: false,
            ytdlp_format: None,
            error_message: None,
            created_at: chrono::Utc::now().to_rfc3339(),
            completed_at: None,
            segments: Vec::new(),
        };
        db.insert_download(&item).unwrap();

        let (_cancel_tx, cancel_rx) = watch::channel(false);
        let (prog_tx, _prog_rx) = mpsc::unbounded_channel();
        let ctx = RunContext {
            client: build_client("FluxDM-Test").unwrap(),
            db: db.clone(),
            rate_limiter: RateLimiter::new(0),
            cancel_rx,
            progress_tx: prog_tx,
            min_split_size: 64 * 1024,
        };

        let outcome = run_download(item, ctx).await;
        assert!(matches!(outcome, EngineOutcome::Completed { .. }));

        let downloaded = std::fs::read(&full_path).unwrap();
        assert_eq!(downloaded.len(), payload.len());
        assert_eq!(downloaded, payload);

        let saved = db.get_download("t1").unwrap().unwrap();
        assert_eq!(saved.status, DownloadStatus::Completed);
        assert_eq!(saved.downloaded_bytes, payload.len() as u64);

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn single_stream_fallback_matches_byte_for_byte() {
        let size = 300_000;
        let payload: Vec<u8> = (0..size).map(|i| ((i * 17 + 3) % 256) as u8).collect();
        let (url, srv) = spawn_mock_range_server(payload.clone(), false).await;

        let tmp = std::env::temp_dir().join(format!("fluxdm_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let full_path = tmp.join("fallback.bin");
        let part_path = tmp.join("fallback.bin.fluxpart");

        let db = Arc::new(Database::open_in_memory().unwrap());
        let item = DownloadItem {
            id: "t2".into(),
            url,
            file_name: "fallback.bin".into(),
            save_dir: tmp.to_string_lossy().into(),
            full_path: full_path.to_string_lossy().into(),
            part_path: part_path.to_string_lossy().into(),
            total_size: None,
            downloaded_bytes: 0,
            speed: 0,
            eta_seconds: None,
            status: DownloadStatus::Queued,
            category: "Other".into(),
            queue_name: "Main".into(),
            accept_ranges: false,
            max_connections: 8,
            active_connections: 0,
            etag: None,
            last_modified: None,
            content_type: None,
            referer: None,
            user_agent: None,
            cookies: None,
            is_hls: false,
            is_ytdlp: false,
            ytdlp_format: None,
            error_message: None,
            created_at: chrono::Utc::now().to_rfc3339(),
            completed_at: None,
            segments: Vec::new(),
        };
        db.insert_download(&item).unwrap();

        let (_cancel_tx, cancel_rx) = watch::channel(false);
        let (prog_tx, _prog_rx) = mpsc::unbounded_channel();
        let ctx = RunContext {
            client: build_client("FluxDM-Test").unwrap(),
            db: db.clone(),
            rate_limiter: RateLimiter::new(0),
            cancel_rx,
            progress_tx: prog_tx,
            min_split_size: 64 * 1024,
        };

        let outcome = run_download(item, ctx).await;
        assert!(matches!(outcome, EngineOutcome::Completed { .. }));

        let downloaded = std::fs::read(&full_path).unwrap();
        assert_eq!(downloaded, payload);

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn resume_from_saved_partial_segments_completes_accurately() {
        let size = 512 * 1024;
        let payload: Vec<u8> = (0..size).map(|i| ((i * 53 + 11) % 241) as u8).collect();
        let (url, srv) = spawn_mock_range_server(payload.clone(), true).await;

        let tmp = std::env::temp_dir().join(format!("fluxdm_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let full_path = tmp.join("resumed.bin");
        let part_path = tmp.join("resumed.bin.fluxpart");

        // Pre-populate first 100 KB of segment 0 and 50 KB of segment 1.
        let mut pre = vec![0u8; size];
        pre[0..100_000].copy_from_slice(&payload[0..100_000]);
        pre[256_000..306_000].copy_from_slice(&payload[256_000..306_000]);
        std::fs::write(&part_path, &pre).unwrap();

        let segs = vec![
            SegmentRecord {
                id: 0,
                start: 0,
                current: 100_000,
                end: 255_999,
                state: SegmentState::Pending,
                speed: 0,
            },
            SegmentRecord {
                id: 1,
                start: 256_000,
                current: 306_000,
                end: (size - 1) as u64,
                state: SegmentState::Pending,
                speed: 0,
            },
        ];

        let db = Arc::new(Database::open_in_memory().unwrap());
        let item = DownloadItem {
            id: "t3".into(),
            url,
            file_name: "resumed.bin".into(),
            save_dir: tmp.to_string_lossy().into(),
            full_path: full_path.to_string_lossy().into(),
            part_path: part_path.to_string_lossy().into(),
            total_size: Some(size as u64),
            downloaded_bytes: 150_000,
            speed: 0,
            eta_seconds: None,
            status: DownloadStatus::Paused,
            category: "Other".into(),
            queue_name: "Main".into(),
            accept_ranges: true,
            max_connections: 4,
            active_connections: 0,
            etag: Some("\"v1\"".into()),
            last_modified: None,
            content_type: None,
            referer: None,
            user_agent: None,
            cookies: None,
            is_hls: false,
            is_ytdlp: false,
            ytdlp_format: None,
            error_message: None,
            created_at: chrono::Utc::now().to_rfc3339(),
            completed_at: None,
            segments: segs.clone(),
        };
        db.insert_download(&item).unwrap();
        db.save_progress_and_segments("t3", 150_000, Some(size as u64), &segs)
            .unwrap();

        let (_cancel_tx, cancel_rx) = watch::channel(false);
        let (prog_tx, _prog_rx) = mpsc::unbounded_channel();
        let ctx = RunContext {
            client: build_client("FluxDM-Test").unwrap(),
            db: db.clone(),
            rate_limiter: RateLimiter::new(0),
            cancel_rx,
            progress_tx: prog_tx,
            min_split_size: 64 * 1024,
        };

        let outcome = run_download(item, ctx).await;
        assert!(matches!(outcome, EngineOutcome::Completed { .. }));

        let downloaded = std::fs::read(&full_path).unwrap();
        assert_eq!(downloaded, payload);

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
