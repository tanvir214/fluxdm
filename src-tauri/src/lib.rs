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
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WindowEvent};

struct ExitFlag(AtomicBool);

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered first so a second launch focuses the existing window
        // (even when hidden in the tray) and exits before touching SQLite or port 47291.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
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
            app.manage(manager.clone());
            app.manage(ExitFlag(AtomicBool::new(false)));

            // Build IDM-style system tray menu (app keeps running in tray until Exit is clicked).
            let show_item = MenuItem::with_id(app, "show", "Show FluxDM", true, None::<&str>)?;
            let add_item = MenuItem::with_id(app, "add", "Add Download...", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let start_q_item =
                MenuItem::with_id(app, "start_queue", "Start Queue", true, None::<&str>)?;
            let pause_all_item =
                MenuItem::with_id(app, "pause_all", "Pause All", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let exit_item = MenuItem::with_id(app, "exit", "Exit FluxDM", true, None::<&str>)?;

            let tray_menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &add_item,
                    &sep1,
                    &start_q_item,
                    &pause_all_item,
                    &sep2,
                    &exit_item,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&tray_menu)
                .tooltip("FluxDM — Download Manager")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "add" => {
                        show_main_window(app);
                        let _ = app.emit("ui:open-add", ());
                    }
                    "start_queue" => {
                        if let Some(mgr) = app.try_state::<Arc<DownloadManager>>() {
                            let _ = mgr.inner().clone().start_queue();
                        }
                    }
                    "pause_all" => {
                        if let Some(mgr) = app.try_state::<Arc<DownloadManager>>() {
                            let _ = mgr.pause_all();
                        }
                    }
                    "exit" => {
                        if let Some(flag) = app.try_state::<ExitFlag>() {
                            flag.0.store(true, Ordering::SeqCst);
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _ = tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // Clicking X hides FluxDM to the system tray instead of exiting,
            // keeping active downloads and the browser extension bridge alive.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let should_exit = window
                    .app_handle()
                    .try_state::<ExitFlag>()
                    .map(|f| f.0.load(Ordering::SeqCst))
                    .unwrap_or(false);
                if !should_exit {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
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
