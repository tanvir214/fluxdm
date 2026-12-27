use crate::manager::DownloadManager;
use crate::models::{
    AddDownloadRequest, AppSettings, DownloadItem, ProbeResult, RefreshUrlRequest,
};
use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn list_downloads(
    manager: State<'_, Arc<DownloadManager>>,
) -> Result<Vec<DownloadItem>, String> {
    manager.list_downloads()
}

#[tauri::command]
pub async fn probe_download_url(
    manager: State<'_, Arc<DownloadManager>>,
    url: String,
    referer: Option<String>,
    user_agent: Option<String>,
    cookies: Option<String>,
) -> Result<ProbeResult, String> {
    manager
        .probe(
            &url,
            referer.as_deref(),
            user_agent.as_deref(),
            cookies.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn add_download(
    manager: State<'_, Arc<DownloadManager>>,
    request: AddDownloadRequest,
) -> Result<DownloadItem, String> {
    // Enqueue immediately and perform all probing in the background worker (IDM-style).
    manager.add_download_fast(request).await
}

#[tauri::command]
pub async fn add_downloads_batch(
    manager: State<'_, Arc<DownloadManager>>,
    requests: Vec<AddDownloadRequest>,
) -> Result<u32, String> {
    let mut added = 0u32;
    for req in requests {
        if manager.add_download_fast(req).await.is_ok() {
            added += 1;
        }
    }
    Ok(added)
}

#[tauri::command]
pub async fn pause_download(
    manager: State<'_, Arc<DownloadManager>>,
    id: String,
) -> Result<(), String> {
    manager.pause_download(&id)
}

#[tauri::command]
pub async fn resume_download(
    manager: State<'_, Arc<DownloadManager>>,
    id: String,
) -> Result<(), String> {
    manager.resume_download(&id)
}

#[tauri::command]
pub async fn restart_download(
    manager: State<'_, Arc<DownloadManager>>,
    id: String,
) -> Result<(), String> {
    manager.restart_download(&id)
}

#[tauri::command]
pub async fn pause_all(manager: State<'_, Arc<DownloadManager>>) -> Result<(), String> {
    manager.pause_all()
}

#[tauri::command]
pub async fn start_queue(manager: State<'_, Arc<DownloadManager>>) -> Result<(), String> {
    manager.start_queue()
}

#[tauri::command]
pub async fn refresh_download_url(
    manager: State<'_, Arc<DownloadManager>>,
    request: RefreshUrlRequest,
) -> Result<DownloadItem, String> {
    manager.refresh_url(request).await
}

#[tauri::command]
pub async fn delete_download(
    manager: State<'_, Arc<DownloadManager>>,
    id: String,
    delete_file: bool,
) -> Result<(), String> {
    manager.delete_download(&id, delete_file)
}

#[tauri::command]
pub async fn get_settings(manager: State<'_, Arc<DownloadManager>>) -> Result<AppSettings, String> {
    Ok(manager.get_settings())
}

#[tauri::command]
pub async fn update_settings(
    manager: State<'_, Arc<DownloadManager>>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    manager.inner().clone().update_settings(settings)
}

#[tauri::command]
pub async fn regenerate_bridge_token(
    manager: State<'_, Arc<DownloadManager>>,
) -> Result<AppSettings, String> {
    manager.regenerate_bridge_token()
}

#[tauri::command]
pub async fn detect_ffmpeg(
    manager: State<'_, Arc<DownloadManager>>,
) -> Result<Option<String>, String> {
    Ok(manager.detect_ffmpeg())
}

#[tauri::command]
pub async fn open_file(path: String) -> Result<(), String> {
    if !Path::new(&path).exists() {
        return Err("File no longer exists on disk.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to open file: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn show_in_folder(path: String) -> Result<(), String> {
    let normalized = path.replace('/', "\\");
    let target = Path::new(&normalized);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        // Resolve actual output file (handles yt-dlp merging to .mkv/.webm/.mp3).
        let resolved = if target.exists() {
            Some(normalized.clone())
        } else if let (Some(parent), Some(stem)) = (target.parent(), target.file_stem()) {
            let stem_s = stem.to_string_lossy();
            ["mp4", "mkv", "webm", "mp3", "m4a", "opus"]
                .iter()
                .map(|ext| parent.join(format!("{}.{}", stem_s, ext)))
                .find(|p| p.exists())
                .map(|p| p.to_string_lossy().replace('/', "\\"))
        } else {
            None
        };

        if let Some(file_path) = resolved {
            // explorer.exe requires quotes around the path only, NOT around `/select,`.
            let arg = format!("/select,\"{}\"", file_path);
            Command::new("explorer.exe")
                .raw_arg(arg)
                .spawn()
                .map_err(|e| format!("Failed to open Explorer: {}", e))?;
        } else if let Some(parent) = target.parent() {
            let dir_path = parent.to_string_lossy().replace('/', "\\");
            let arg = format!("\"{}\"", dir_path);
            Command::new("explorer.exe")
                .raw_arg(arg)
                .spawn()
                .map_err(|e| format!("Failed to open folder: {}", e))?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(|e| format!("Failed to reveal file: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        let dir = target.parent().unwrap_or(Path::new("."));
        Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }
    Ok(())
}
