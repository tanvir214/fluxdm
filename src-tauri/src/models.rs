use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DownloadStatus {
    Queued,
    Probing,
    Downloading,
    Paused,
    Completed,
    Failed,
}

impl DownloadStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            DownloadStatus::Queued => "queued",
            DownloadStatus::Probing => "probing",
            DownloadStatus::Downloading => "downloading",
            DownloadStatus::Paused => "paused",
            DownloadStatus::Completed => "completed",
            DownloadStatus::Failed => "failed",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "queued" => DownloadStatus::Queued,
            "probing" => DownloadStatus::Probing,
            "downloading" => DownloadStatus::Downloading,
            "paused" => DownloadStatus::Paused,
            "completed" => DownloadStatus::Completed,
            "failed" => DownloadStatus::Failed,
            _ => DownloadStatus::Paused,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SegmentState {
    Pending,
    Active,
    Done,
    Failed,
}

impl SegmentState {
    pub fn as_str(&self) -> &'static str {
        match self {
            SegmentState::Pending => "pending",
            SegmentState::Active => "active",
            SegmentState::Done => "done",
            SegmentState::Failed => "failed",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "pending" => SegmentState::Pending,
            "active" => SegmentState::Active,
            "done" => SegmentState::Done,
            "failed" => SegmentState::Failed,
            _ => SegmentState::Pending,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SegmentRecord {
    pub id: u32,
    pub start: u64,
    pub current: u64,
    pub end: u64,
    pub state: SegmentState,
    #[serde(default)]
    pub speed: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    pub id: String,
    pub url: String,
    pub file_name: String,
    pub save_dir: String,
    pub full_path: String,
    pub part_path: String,
    pub total_size: Option<u64>,
    pub downloaded_bytes: u64,
    pub speed: u64,
    pub eta_seconds: Option<u64>,
    pub status: DownloadStatus,
    pub category: String,
    pub queue_name: String,
    pub accept_ranges: bool,
    pub max_connections: u32,
    pub active_connections: u32,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub content_type: Option<String>,
    pub referer: Option<String>,
    pub user_agent: Option<String>,
    pub cookies: Option<String>,
    pub is_hls: bool,
    #[serde(default)]
    pub is_ytdlp: bool,
    #[serde(default)]
    pub ytdlp_format: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub completed_at: Option<String>,
    pub segments: Vec<SegmentRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HlsVariant {
    pub url: String,
    pub resolution: Option<String>,
    pub bandwidth: u64,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub default_save_dir: String,
    pub default_max_connections: u32,
    pub max_concurrent_downloads: u32,
    /// Global download speed limit in bytes per second (0 = unlimited).
    pub speed_limit_bytes_per_sec: u64,
    pub default_user_agent: String,
    pub auto_start_queued: bool,
    #[serde(default = "default_true")]
    pub browser_bridge_enabled: bool,
    #[serde(default = "default_bridge_port")]
    pub browser_bridge_port: u16,
    #[serde(default = "default_bridge_token")]
    pub browser_bridge_token: String,
    #[serde(default)]
    pub ffmpeg_path: String,
    #[serde(default = "default_true")]
    pub show_complete_popup: bool,
}

fn default_true() -> bool {
    true
}

fn default_bridge_port() -> u16 {
    47291
}

pub fn default_bridge_token() -> String {
    uuid::Uuid::new_v4().to_string().replace('-', "")
}

impl Default for AppSettings {
    fn default() -> Self {
        let default_dir = dirs::download_dir()
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."))
            .to_string_lossy()
            .to_string();
        Self {
            default_save_dir: default_dir,
            default_max_connections: 8,
            max_concurrent_downloads: 3,
            speed_limit_bytes_per_sec: 0,
            default_user_agent: "FluxDM/0.2 (Windows NT 10.0; Win64; x64)".to_string(),
            auto_start_queued: true,
            browser_bridge_enabled: true,
            browser_bridge_port: default_bridge_port(),
            browser_bridge_token: default_bridge_token(),
            ffmpeg_path: String::new(),
            show_complete_popup: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub final_url: String,
    pub file_name: String,
    pub total_size: Option<u64>,
    pub accept_ranges: bool,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub content_type: Option<String>,
    pub category: String,
    pub is_hls: bool,
    #[serde(default)]
    pub is_ytdlp: bool,
    pub hls_variants: Vec<HlsVariant>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddDownloadRequest {
    pub url: String,
    pub file_name: Option<String>,
    pub save_dir: Option<String>,
    pub category: Option<String>,
    pub queue_name: Option<String>,
    pub max_connections: Option<u32>,
    pub referer: Option<String>,
    pub user_agent: Option<String>,
    pub cookies: Option<String>,
    pub is_hls: Option<bool>,
    pub is_ytdlp: Option<bool>,
    pub ytdlp_format: Option<String>,
    pub start_immediately: Option<bool>,
    pub confirm: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchLinkItem {
    pub url: String,
    pub file_name: Option<String>,
    pub referer: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDownloadPayload {
    pub items: Vec<BatchLinkItem>,
    pub page_url: Option<String>,
    pub cookies: Option<String>,
    pub user_agent: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshUrlRequest {
    pub id: String,
    pub new_url: String,
    pub referer: Option<String>,
    pub user_agent: Option<String>,
    pub cookies: Option<String>,
    pub resume_now: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEventPayload {
    pub items: Vec<DownloadProgressItem>,
    pub total_speed: u64,
    pub active_count: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressItem {
    pub id: String,
    pub downloaded_bytes: u64,
    pub total_size: Option<u64>,
    pub speed: u64,
    pub eta_seconds: Option<u64>,
    pub active_connections: u32,
    pub status: DownloadStatus,
    pub segments: Vec<SegmentRecord>,
}

pub fn detect_category(file_name: &str, content_type: Option<&str>) -> String {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let by_ext = match ext.as_str() {
        "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "zst" | "iso" | "cab" => {
            Some("Compressed")
        }
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "csv" | "epub"
        | "md" | "rtf" | "odt" => Some("Documents"),
        "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "wma" | "opus" => Some("Music"),
        "exe" | "msi" | "msix" | "dmg" | "pkg" | "deb" | "rpm" | "appimage" | "apk" | "bat"
        | "cmd" | "ps1" => Some("Programs"),
        "mp4" | "mkv" | "avi" | "mov" | "wmv" | "flv" | "webm" | "m4v" | "ts" => Some("Video"),
        _ => None,
    };

    if let Some(cat) = by_ext {
        return cat.to_string();
    }

    if let Some(ct) = content_type {
        let ct_low = ct.to_ascii_lowercase();
        if ct_low.starts_with("video/") {
            return "Video".to_string();
        }
        if ct_low.starts_with("audio/") {
            return "Music".to_string();
        }
        if ct_low.contains("zip") || ct_low.contains("compressed") || ct_low.contains("x-tar") {
            return "Compressed".to_string();
        }
        if ct_low.contains("pdf") || ct_low.contains("document") || ct_low.starts_with("text/") {
            return "Documents".to_string();
        }
        if ct_low.contains("x-msdownload") || ct_low.contains("android.package") {
            return "Programs".to_string();
        }
    }

    "Other".to_string()
}

pub fn sanitize_filename(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    let mut cleaned: String = trimmed
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0'..='\x1f' => '_',
            _ => c,
        })
        .collect();

    cleaned = cleaned.trim().trim_end_matches('.').to_string();

    if cleaned.is_empty() {
        return "download.bin".to_string();
    }

    // Guard Windows reserved device names
    let upper_stem = Path::new(&cleaned)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_uppercase())
        .unwrap_or_default();
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if reserved.contains(&upper_stem.as_str()) {
        cleaned = format!("_{}", cleaned);
    }

    // Keep readable length while preserving file extension
    if cleaned.chars().count() > 120 {
        let ext = Path::new(&cleaned)
            .extension()
            .and_then(|e| e.to_str())
            .filter(|e| e.len() <= 12)
            .map(|e| format!(".{}", e))
            .unwrap_or_default();
        let max_stem = 120usize.saturating_sub(ext.chars().count());
        let stem: String = cleaned
            .chars()
            .take(max_stem)
            .collect::<String>()
            .trim_end_matches('.')
            .trim_end()
            .to_string();
        cleaned = format!("{}{}", stem, ext);
    }

    cleaned
}

pub fn unique_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() && !PathBuf::from(format!("{}.fluxpart", candidate.display())).exists() {
        return candidate;
    }

    let p = Path::new(file_name);
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let ext = p.extension().and_then(|e| e.to_str());

    for n in 1..10_000 {
        let name = match ext {
            Some(e) if !e.is_empty() => format!("{} ({}).{}", stem, n, e),
            _ => format!("{} ({})", stem, n),
        };
        let next = dir.join(&name);
        if !next.exists() && !PathBuf::from(format!("{}.fluxpart", next.display())).exists() {
            return next;
        }
    }

    dir.join(format!("{}_{}", uuid::Uuid::new_v4(), file_name))
}
