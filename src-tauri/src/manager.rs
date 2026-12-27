use crate::bridge::spawn_bridge;
use crate::db::Database;
use crate::engine::{build_client, probe_url, run_download, EngineOutcome, RunContext, MIN_SPLIT_SIZE};
use crate::hls::{looks_like_hls, resolve_ffmpeg, run_hls_download};
use crate::ytdlp::{looks_like_ytdlp_url, run_ytdlp_download};
use crate::models::{
    default_bridge_token, detect_category, sanitize_filename, unique_path, AddDownloadRequest,
    AppSettings, BatchDownloadPayload, DownloadItem, DownloadProgressItem, DownloadStatus,
    ProbeResult, ProgressEventPayload, RefreshUrlRequest,
};
use crate::throttle::RateLimiter;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, watch};

pub struct DownloadManager {
    app: AppHandle,
    db: Arc<Database>,
    client: reqwest::Client,
    rate_limiter: RateLimiter,
    active: Arc<Mutex<HashMap<String, watch::Sender<bool>>>>,
    progress_tx: mpsc::UnboundedSender<DownloadProgressItem>,
    settings: Arc<Mutex<AppSettings>>,
    bridge_stop: Mutex<Option<watch::Sender<bool>>>,
}

impl DownloadManager {
    pub fn new(app: AppHandle, db: Arc<Database>) -> Result<Arc<Self>, String> {
        let settings = db.get_settings()?;
        let client = build_client(&settings.default_user_agent)?;
        let rate_limiter = RateLimiter::new(settings.speed_limit_bytes_per_sec);
        let (progress_tx, mut progress_rx) = mpsc::unbounded_channel::<DownloadProgressItem>();

        let manager = Arc::new(Self {
            app: app.clone(),
            db,
            client,
            rate_limiter,
            active: Arc::new(Mutex::new(HashMap::new())),
            progress_tx,
            settings: Arc::new(Mutex::new(settings.clone())),
            bridge_stop: Mutex::new(None),
        });

        // Start localhost browser extension bridge if enabled.
        manager.restart_bridge_if_needed(&settings);

        // Batch live progress updates ~4x per second so the React UI stays silky smooth.
        let emitter_app = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut buffer: HashMap<String, DownloadProgressItem> = HashMap::new();
            let mut interval = tokio::time::interval(Duration::from_millis(250));
            loop {
                tokio::select! {
                    maybe_item = progress_rx.recv() => {
                        match maybe_item {
                            Some(item) => { buffer.insert(item.id.clone(), item); }
                            None => break,
                        }
                    }
                    _ = interval.tick() => {
                        if !buffer.is_empty() {
                            let items: Vec<DownloadProgressItem> = buffer.drain().map(|(_, v)| v).collect();
                            let total_speed: u64 = items.iter().map(|i| i.speed).sum();
                            let active_count: u32 = items.len() as u32;
                            let _ = emitter_app.emit("downloads:progress", ProgressEventPayload {
                                items,
                                total_speed,
                                active_count,
                            });
                        }
                    }
                }
            }
        });

        Ok(manager)
    }

    fn emit_changed(&self) {
        let _ = self.app.emit("downloads:changed", ());
    }

    /// Pops up the FluxDM window and sends an intercepted download request
    /// to the UI so the user can confirm/edit filename, folder, and connections (like IDM).
    pub fn request_confirm(&self, req: AddDownloadRequest) -> Result<(), String> {
        let url = req.url.trim();
        if url.is_empty() || (!url.starts_with("http://") && !url.starts_with("https://")) {
            return Err("Please enter a valid http:// or https:// URL.".to_string());
        }
        if let Some(win) = self.app.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
        self.app
            .emit("downloads:confirm", &req)
            .map_err(|e| format!("failed to emit confirm dialog: {}", e))
    }

    pub fn request_batch(&self, payload: BatchDownloadPayload) -> Result<(), String> {
        if payload.items.is_empty() {
            return Err("No valid links were provided.".to_string());
        }
        if let Some(win) = self.app.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
        self.app
            .emit("downloads:batch", &payload)
            .map_err(|e| format!("failed to emit batch dialog: {}", e))
    }

    pub fn list_downloads(&self) -> Result<Vec<DownloadItem>, String> {
        let mut list = self.db.list_downloads()?;
        let active_map = self.active.lock().unwrap();
        for item in &mut list {
            if !active_map.contains_key(&item.id)
                && matches!(item.status, DownloadStatus::Downloading | DownloadStatus::Probing)
            {
                item.status = DownloadStatus::Paused;
            }
        }
        Ok(list)
    }

    pub fn get_settings(&self) -> AppSettings {
        self.settings.lock().unwrap().clone()
    }

    pub fn restart_bridge_if_needed(self: &Arc<Self>, s: &AppSettings) {
        let mut guard = self.bridge_stop.lock().unwrap();
        if let Some(tx) = guard.take() {
            let _ = tx.send(true);
        }
        if s.browser_bridge_enabled && s.browser_bridge_port > 0 {
            let stop = spawn_bridge(self.clone(), s.browser_bridge_port);
            *guard = Some(stop);
        }
    }

    pub fn update_settings(self: &Arc<Self>, new_settings: AppSettings) -> Result<AppSettings, String> {
        let mut sanitized = new_settings;
        sanitized.default_max_connections = sanitized.default_max_connections.clamp(1, 32);
        sanitized.max_concurrent_downloads = sanitized.max_concurrent_downloads.clamp(1, 16);
        if sanitized.browser_bridge_port < 1024 {
            sanitized.browser_bridge_port = 47291;
        }
        if sanitized.browser_bridge_token.trim().is_empty() {
            sanitized.browser_bridge_token = default_bridge_token();
        }
        let prev = self.get_settings();
        self.db.save_settings(&sanitized)?;
        self.rate_limiter
            .set_limit(sanitized.speed_limit_bytes_per_sec);
        *self.settings.lock().unwrap() = sanitized.clone();

        if prev.browser_bridge_enabled != sanitized.browser_bridge_enabled
            || prev.browser_bridge_port != sanitized.browser_bridge_port
        {
            self.restart_bridge_if_needed(&sanitized);
        }

        self.emit_changed();
        Ok(sanitized)
    }

    pub fn regenerate_bridge_token(&self) -> Result<AppSettings, String> {
        let mut s = self.get_settings();
        s.browser_bridge_token = default_bridge_token();
        self.db.save_settings(&s)?;
        *self.settings.lock().unwrap() = s.clone();
        self.emit_changed();
        Ok(s)
    }

    pub fn detect_ffmpeg(&self) -> Option<String> {
        let configured = self.get_settings().ffmpeg_path;
        resolve_ffmpeg(&configured)
    }

    pub async fn probe(
        &self,
        url: &str,
        referer: Option<&str>,
        user_agent: Option<&str>,
        cookies: Option<&str>,
    ) -> Result<ProbeResult, String> {
        let default_ua = self.get_settings().default_user_agent;
        let ua = user_agent
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&default_ua);
        probe_url(&self.client, url.trim(), referer, Some(ua), cookies).await
    }

    pub async fn add_download_fast(
        self: &Arc<Self>,
        req: AddDownloadRequest,
    ) -> Result<DownloadItem, String> {
        let url = req.url.trim().to_string();
        if url.is_empty() || (!url.starts_with("http://") && !url.starts_with("https://")) {
            return Err("Please enter a valid http:// or https:// URL.".to_string());
        }

        let settings = self.get_settings();
        let save_dir = req
            .save_dir
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| settings.default_save_dir.clone());
        std::fs::create_dir_all(&save_dir)
            .map_err(|e| format!("Cannot create save directory '{}': {}", save_dir, e))?;

        let ua = req
            .user_agent
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| settings.default_user_agent.clone());

        let is_ytdlp = req.is_ytdlp.unwrap_or(false) || looks_like_ytdlp_url(&url);
        let is_hls = !is_ytdlp && (req.is_hls.unwrap_or(false) || looks_like_hls(&url, None));

        let raw_name = req
            .file_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| crate::engine::filename_from_url(&url));
        let mut clean_name = sanitize_filename(&raw_name);
        if is_ytdlp && req.ytdlp_format.as_deref() == Some("audio:mp3") {
            let base = clean_name
                .strip_suffix(".mp4")
                .or_else(|| clean_name.strip_suffix(".MP4"))
                .unwrap_or(&clean_name);
            clean_name = sanitize_filename(&format!("{}.mp3", base));
        } else if (is_hls || is_ytdlp)
            && !clean_name.to_ascii_lowercase().ends_with(".mp4")
            && !clean_name.to_ascii_lowercase().ends_with(".mp3")
        {
            let base = clean_name
                .strip_suffix(".m3u8")
                .or_else(|| clean_name.strip_suffix(".M3U8"))
                .unwrap_or(&clean_name);
            clean_name = sanitize_filename(&format!("{}.mp4", base));
        }

        let full_path_buf = unique_path(Path::new(&save_dir), &clean_name);
        let final_file_name = full_path_buf
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&clean_name)
            .to_string();
        let full_path = full_path_buf.to_string_lossy().to_string();
        let part_path = format!("{}.fluxpart", full_path);

        let category = if is_ytdlp && req.ytdlp_format.as_deref() == Some("audio:mp3") {
            "Music".to_string()
        } else if is_hls || is_ytdlp {
            "Video".to_string()
        } else {
            req.category
                .filter(|s| !s.trim().is_empty() && s != "Auto")
                .unwrap_or_else(|| detect_category(&final_file_name, None))
        };

        let start_immediately = req.start_immediately.unwrap_or(true);
        let status = if start_immediately {
            DownloadStatus::Queued
        } else {
            DownloadStatus::Paused
        };

        let item = DownloadItem {
            id: uuid::Uuid::new_v4().to_string(),
            url,
            file_name: final_file_name,
            save_dir,
            full_path,
            part_path,
            total_size: None,
            downloaded_bytes: 0,
            speed: 0,
            eta_seconds: None,
            status,
            category,
            queue_name: req.queue_name.unwrap_or_else(|| "Main".to_string()),
            accept_ranges: is_hls || is_ytdlp,
            max_connections: req
                .max_connections
                .unwrap_or(settings.default_max_connections)
                .clamp(1, 32),
            active_connections: 0,
            etag: None,
            last_modified: None,
            content_type: None,
            referer: req.referer.filter(|s| !s.trim().is_empty()),
            user_agent: Some(ua),
            cookies: req.cookies.filter(|s| !s.trim().is_empty()),
            is_hls,
            is_ytdlp,
            ytdlp_format: req.ytdlp_format.filter(|s| !s.trim().is_empty()),
            error_message: None,
            created_at: chrono::Utc::now().to_rfc3339(),
            completed_at: None,
            segments: Vec::new(),
        };

        self.db.insert_download(&item)?;
        self.emit_changed();

        if start_immediately {
            self.start_if_slot_or_queue(&item.id);
        }

        Ok(item)
    }

    #[allow(dead_code)]
    pub async fn add_download(self: &Arc<Self>, req: AddDownloadRequest) -> Result<DownloadItem, String> {
        let url = req.url.trim().to_string();
        if url.is_empty() || (!url.starts_with("http://") && !url.starts_with("https://")) {
            return Err("Please enter a valid http:// or https:// URL.".to_string());
        }

        let settings = self.get_settings();
        let save_dir = req
            .save_dir
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| settings.default_save_dir.clone());
        std::fs::create_dir_all(&save_dir)
            .map_err(|e| format!("Cannot create save directory '{}': {}", save_dir, e))?;

        let ua = req
            .user_agent
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| settings.default_user_agent.clone());

        // Best-effort probe so filename/size/resumable/HLS are populated immediately.
        let probe = probe_url(
            &self.client,
            &url,
            req.referer.as_deref(),
            Some(&ua),
            req.cookies.as_deref(),
        )
        .await
        .ok();

        let is_ytdlp = req.is_ytdlp.unwrap_or(false)
            || probe.as_ref().map(|p| p.is_ytdlp).unwrap_or(false)
            || looks_like_ytdlp_url(&url);
        let is_hls = !is_ytdlp
            && (req.is_hls.unwrap_or(false)
                || probe.as_ref().map(|p| p.is_hls).unwrap_or(false)
                || looks_like_hls(&url, None));

        let raw_name = req
            .file_name
            .filter(|s| !s.trim().is_empty())
            .or_else(|| probe.as_ref().map(|p| p.file_name.clone()))
            .unwrap_or_else(|| crate::engine::filename_from_url(&url));
        let mut clean_name = sanitize_filename(&raw_name);
        if is_ytdlp && req.ytdlp_format.as_deref() == Some("audio:mp3") {
            let base = clean_name
                .strip_suffix(".mp4")
                .or_else(|| clean_name.strip_suffix(".MP4"))
                .unwrap_or(&clean_name);
            clean_name = sanitize_filename(&format!("{}.mp3", base));
        } else if (is_hls || is_ytdlp)
            && !clean_name.to_ascii_lowercase().ends_with(".mp4")
            && !clean_name.to_ascii_lowercase().ends_with(".mp3")
        {
            let base = clean_name
                .strip_suffix(".m3u8")
                .or_else(|| clean_name.strip_suffix(".M3U8"))
                .unwrap_or(&clean_name);
            clean_name = sanitize_filename(&format!("{}.mp4", base));
        }

        let full_path_buf = unique_path(Path::new(&save_dir), &clean_name);
        let final_file_name = full_path_buf
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&clean_name)
            .to_string();
        let full_path = full_path_buf.to_string_lossy().to_string();
        let part_path = format!("{}.fluxpart", full_path);

        let content_type = probe.as_ref().and_then(|p| p.content_type.clone());
        let category = if is_ytdlp && req.ytdlp_format.as_deref() == Some("audio:mp3") {
            "Music".to_string()
        } else if is_hls || is_ytdlp {
            "Video".to_string()
        } else {
            req.category
                .filter(|s| !s.trim().is_empty() && s != "Auto")
                .unwrap_or_else(|| detect_category(&final_file_name, content_type.as_deref()))
        };

        let start_immediately = req.start_immediately.unwrap_or(true);
        let status = if start_immediately {
            DownloadStatus::Queued
        } else {
            DownloadStatus::Paused
        };

        let item = DownloadItem {
            id: uuid::Uuid::new_v4().to_string(),
            url: probe.as_ref().map(|p| p.final_url.clone()).unwrap_or(url),
            file_name: final_file_name,
            save_dir,
            full_path,
            part_path,
            total_size: if is_hls || is_ytdlp {
                None
            } else {
                probe.as_ref().and_then(|p| p.total_size)
            },
            downloaded_bytes: 0,
            speed: 0,
            eta_seconds: None,
            status,
            category,
            queue_name: req.queue_name.unwrap_or_else(|| "Main".to_string()),
            accept_ranges: if is_hls || is_ytdlp {
                true
            } else {
                probe.as_ref().map(|p| p.accept_ranges).unwrap_or(false)
            },
            max_connections: req
                .max_connections
                .unwrap_or(settings.default_max_connections)
                .clamp(1, 32),
            active_connections: 0,
            etag: probe.as_ref().and_then(|p| p.etag.clone()),
            last_modified: probe.as_ref().and_then(|p| p.last_modified.clone()),
            content_type,
            referer: req.referer.filter(|s| !s.trim().is_empty()),
            user_agent: Some(ua),
            cookies: req.cookies.filter(|s| !s.trim().is_empty()),
            is_hls,
            is_ytdlp,
            ytdlp_format: req.ytdlp_format.filter(|s| !s.trim().is_empty()),
            error_message: None,
            created_at: chrono::Utc::now().to_rfc3339(),
            completed_at: None,
            segments: Vec::new(),
        };

        self.db.insert_download(&item)?;
        self.emit_changed();

        if start_immediately {
            self.start_if_slot_or_queue(&item.id);
        }

        Ok(item)
    }

    pub fn resume_download(self: &Arc<Self>, id: &str) -> Result<(), String> {
        let Some(item) = self.db.get_download(id)? else {
            return Err("Download not found.".to_string());
        };
        if item.status == DownloadStatus::Completed {
            return Ok(());
        }
        if self.active.lock().unwrap().contains_key(id) {
            return Ok(());
        }
        self.db.update_status(id, DownloadStatus::Queued, None)?;
        self.emit_changed();
        self.start_if_slot_or_queue(id);
        Ok(())
    }

    pub fn pause_download(&self, id: &str) -> Result<(), String> {
        if let Some(tx) = self.active.lock().unwrap().get(id) {
            let _ = tx.send(true);
        } else {
            let Some(item) = self.db.get_download(id)? else {
                return Err("Download not found.".to_string());
            };
            if matches!(
                item.status,
                DownloadStatus::Queued | DownloadStatus::Downloading | DownloadStatus::Probing
            ) {
                self.db.update_status(id, DownloadStatus::Paused, None)?;
                self.emit_changed();
            }
        }
        Ok(())
    }

    pub fn pause_all(&self) -> Result<(), String> {
        let active_txs: Vec<watch::Sender<bool>> = self
            .active
            .lock()
            .unwrap()
            .values()
            .cloned()
            .collect();
        for tx in active_txs {
            let _ = tx.send(true);
        }
        for item in self.db.list_downloads()? {
            if item.status == DownloadStatus::Queued {
                self.db
                    .update_status(&item.id, DownloadStatus::Paused, None)?;
            }
        }
        self.emit_changed();
        Ok(())
    }

    pub fn start_queue(self: &Arc<Self>) -> Result<(), String> {
        let items = self.db.list_downloads()?;
        for item in items.into_iter().rev() {
            if matches!(item.status, DownloadStatus::Paused | DownloadStatus::Failed) {
                self.db
                    .update_status(&item.id, DownloadStatus::Queued, None)?;
            }
        }
        self.emit_changed();
        self.pump_queue();
        Ok(())
    }

    pub fn restart_download(self: &Arc<Self>, id: &str) -> Result<(), String> {
        if let Some(tx) = self.active.lock().unwrap().get(id) {
            let _ = tx.send(true);
        }
        let Some(item) = self.db.get_download(id)? else {
            return Err("Download not found.".to_string());
        };
        if Path::new(&item.part_path).exists() {
            let _ = std::fs::remove_file(&item.part_path);
        }
        self.db.clear_segments(id)?;
        self.db.update_status(id, DownloadStatus::Queued, None)?;
        self.emit_changed();
        self.start_if_slot_or_queue(id);
        Ok(())
    }

    pub async fn refresh_url(self: &Arc<Self>, req: RefreshUrlRequest) -> Result<DownloadItem, String> {
        let Some(existing) = self.db.get_download(&req.id)? else {
            return Err("Download not found.".to_string());
        };
        if existing.status == DownloadStatus::Completed {
            return Err("Cannot refresh URL of a completed download.".to_string());
        }
        let new_url = req.new_url.trim();
        if !new_url.starts_with("http://") && !new_url.starts_with("https://") {
            return Err("Please enter a valid http:// or https:// URL.".to_string());
        }

        // Safely pause an active/queued download first so its exact progress is saved
        // and the exiting worker cannot overwrite the refreshed status or URL.
        let active_tx = self.active.lock().unwrap().get(&req.id).cloned();
        if let Some(tx) = active_tx {
            let _ = tx.send(true);
            for _ in 0..60 {
                if !self.active.lock().unwrap().contains_key(&req.id) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            if self.active.lock().unwrap().contains_key(&req.id) {
                return Err("Download is still pausing. Please try again in a moment.".to_string());
            }
        } else if existing.status == DownloadStatus::Queued {
            self.db.update_status(&req.id, DownloadStatus::Paused, None)?;
        }

        let ua = req
            .user_agent
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| existing.user_agent.clone())
            .unwrap_or_else(|| self.get_settings().default_user_agent);
        let referer = req
            .referer
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| existing.referer.clone());
        let cookies = req
            .cookies
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| existing.cookies.clone());

        let probe = probe_url(&self.client, new_url, referer.as_deref(), Some(&ua), cookies.as_deref()).await?;
        if !existing.is_hls && !existing.is_ytdlp {
            if let (Some(old_sz), Some(new_sz)) = (existing.total_size, probe.total_size) {
                if old_sz != new_sz {
                    return Err(format!(
                        "File size mismatch (existing: {} bytes, new URL: {} bytes). Cannot safely resume without corrupting data.",
                        old_sz, new_sz
                    ));
                }
            }
        }

        let final_url = if existing.is_ytdlp && probe.final_url.is_empty() {
            new_url.to_string()
        } else {
            probe.final_url
        };

        self.db.update_url_headers(
            &req.id,
            &final_url,
            referer.as_deref(),
            Some(&ua),
            cookies.as_deref(),
            probe.etag.as_deref(),
            probe.last_modified.as_deref(),
        )?;
        self.emit_changed();

        if req.resume_now.unwrap_or(true) {
            self.resume_download(&req.id)?;
        }

        Ok(self.db.get_download(&req.id)?.unwrap())
    }

    pub fn delete_download(&self, id: &str, delete_file: bool) -> Result<(), String> {
        if let Some(tx) = self.active.lock().unwrap().remove(id) {
            let _ = tx.send(true);
        }
        if let Some(item) = self.db.get_download(id)? {
            if Path::new(&item.part_path).exists() {
                let _ = std::fs::remove_file(&item.part_path);
            }
            let hls_dir = Path::new(&item.save_dir).join(format!(".fluxhls_{}", item.id));
            if hls_dir.exists() {
                let _ = std::fs::remove_dir_all(&hls_dir);
            }
            if delete_file && Path::new(&item.full_path).exists() {
                let _ = std::fs::remove_file(&item.full_path);
            }
        }
        self.db.delete_download(id)?;
        self.emit_changed();
        Ok(())
    }

    fn start_if_slot_or_queue(self: &Arc<Self>, _id: &str) {
        self.pump_queue();
    }

    fn pump_queue(self: &Arc<Self>) {
        let max_concurrent = self.get_settings().max_concurrent_downloads.max(1) as usize;
        let to_spawn: Vec<DownloadItem> = {
            let active_guard = self.active.lock().unwrap();
            let active_count = active_guard.len();
            if active_count >= max_concurrent {
                return;
            }
            let slots = max_concurrent - active_count;
            let items = match self.db.list_downloads() {
                Ok(l) => l,
                Err(_) => return,
            };
            // Oldest queued first (FIFO)
            items
                .into_iter()
                .rev()
                .filter(|d| d.status == DownloadStatus::Queued && !active_guard.contains_key(&d.id))
                .take(slots)
                .collect()
        };

        for item in to_spawn {
            self.spawn_worker(item);
        }
    }

    fn spawn_worker(self: &Arc<Self>, item: DownloadItem) {
        let id = item.id.clone();
        let (cancel_tx, cancel_rx) = watch::channel(false);
        {
            let mut active = self.active.lock().unwrap();
            if active.contains_key(&id) {
                return;
            }
            active.insert(id.clone(), cancel_tx);
        }

        let mgr = self.clone();
        let ctx = RunContext {
            client: self.client.clone(),
            db: self.db.clone(),
            rate_limiter: self.rate_limiter.clone(),
            cancel_rx,
            progress_tx: self.progress_tx.clone(),
            min_split_size: MIN_SPLIT_SIZE,
        };

        tauri::async_runtime::spawn(async move {
            let outcome = if item.is_ytdlp {
                let s = mgr.get_settings();
                run_ytdlp_download(item, ctx, s.speed_limit_bytes_per_sec, s.ffmpeg_path).await
            } else if item.is_hls {
                let ffmpeg_path = mgr.get_settings().ffmpeg_path;
                run_hls_download(item, ctx, ffmpeg_path).await
            } else {
                run_download(item, ctx).await
            };
            {
                let mut active = mgr.active.lock().unwrap();
                active.remove(&id);
            }
            match outcome {
                EngineOutcome::Completed { .. } => {
                    if let Ok(Some(finished)) = mgr.db.get_download(&id) {
                        if mgr.get_settings().show_complete_popup {
                            if let Some(win) = mgr.app.get_webview_window("main") {
                                let _ = win.unminimize();
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                            let _ = mgr.app.emit("downloads:completed", &finished);
                        }
                    }
                }
                EngineOutcome::Paused { .. } => {}
                EngineOutcome::Failed { message } => {
                    if let Ok(Some(mut failed)) = mgr.db.get_download(&id) {
                        if failed.error_message.is_none() && !message.is_empty() {
                            failed.error_message = Some(message);
                        }
                        let _ = mgr.app.emit("downloads:failed", &failed);
                    }
                }
            }
            mgr.emit_changed();
            if mgr.get_settings().auto_start_queued {
                mgr.pump_queue();
            }
        });
    }
}
