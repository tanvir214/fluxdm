mod bridge;
mod commands;
mod db;
mod engine;
mod hls;
mod manager;
mod models;
mod throttle;
mod ytdlp;

use db::Database;
use manager::DownloadManager;
use std::sync::Arc;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::current_dir().unwrap_or_default().join("fluxdm_data"));
            let db_path = app_data_dir.join("fluxdm.db");
            let db = Arc::new(Database::open(&db_path).expect("failed to initialize SQLite database"));
            let manager = DownloadManager::new(app.handle().clone(), db)
                .expect("failed to initialize download manager");
            app.manage(manager);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_downloads,
            commands::probe_download_url,
            commands::add_download,
            commands::add_downloads_batch,
            commands::pause_download,
            commands::resume_download,
            commands::restart_download,
            commands::pause_all,
            commands::start_queue,
            commands::refresh_download_url,
            commands::delete_download,
            commands::get_settings,
            commands::update_settings,
            commands::regenerate_bridge_token,
            commands::detect_ffmpeg,
            commands::open_file,
            commands::show_in_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running FluxDM");
}
