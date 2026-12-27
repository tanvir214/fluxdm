use crate::manager::DownloadManager;
use crate::models::{AddDownloadRequest, BatchDownloadPayload, ProbeResult};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

fn probe_cache() -> &'static Mutex<HashMap<String, (Instant, ProbeResult)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, ProbeResult)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Starts a lightweight localhost HTTP bridge (`127.0.0.1:<port>`)
/// so the FluxDM Chrome/Edge extension can send downloads and `.m3u8` streams
/// with cookies, Referer, and User-Agent without registry/native-host setup.
pub fn spawn_bridge(manager: Arc<DownloadManager>, port: u16) -> watch::Sender<bool> {
    let (stop_tx, mut stop_rx) = watch::channel(false);

    tauri::async_runtime::spawn(async move {
        let addr = format!("127.0.0.1:{}", port);
        let listener = match TcpListener::bind(&addr).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("[FluxDM bridge] failed to bind {}: {}", addr, e);
                return;
            }
        };

        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((stream, _)) => {
                            let mgr = manager.clone();
                            tokio::spawn(async move {
                                let _ = handle_connection(stream, mgr).await;
                            });
                        }
                        Err(_) => {
                            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                        }
                    }
                }
            }
        }
    });

    stop_tx
}

fn is_extension_origin(origin: Option<&str>) -> bool {
    match origin {
        Some(o) => {
            let low = o.to_ascii_lowercase();
            low.starts_with("chrome-extension://")
                || low.starts_with("moz-extension://")
                || low.starts_with("extension://")
        }
        None => false,
    }
}

fn origin_allowed(origin: Option<&str>) -> bool {
    match origin {
        None => true, // Non-browser local client (still requires token for mutations).
        Some(o) => {
            let low = o.to_ascii_lowercase();
            is_extension_origin(Some(&low))
                || low.starts_with("http://localhost")
                || low.starts_with("http://127.0.0.1")
        }
    }
}

async fn send_json(
    stream: &mut TcpStream,
    status: &str,
    origin: Option<&str>,
    body: &str,
) -> std::io::Result<()> {
    let allow_origin = origin.unwrap_or("*");
    let resp = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: {}\r\nAccess-Control-Allow-Headers: Content-Type, X-FluxDM-Token\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status,
        allow_origin,
        body.len(),
        body
    );
    stream.write_all(resp.as_bytes()).await
}

async fn handle_connection(mut stream: TcpStream, manager: Arc<DownloadManager>) -> std::io::Result<()> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];

    let header_end = loop {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        if buf.len() > 64 * 1024 {
            return send_json(&mut stream, "431 Request Header Fields Too Large", None, r#"{"error":"headers too large"}"#).await;
        }
    };

    let header_text = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = header_text.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    let mut content_length = 0usize;
    let mut origin: Option<String> = None;
    let mut token: Option<String> = None;

    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            match key.as_str() {
                "content-length" => content_length = val.parse().unwrap_or(0),
                "origin" => origin = Some(val.to_string()),
                "x-fluxdm-token" => token = Some(val.to_string()),
                _ => {}
            }
        }
    }

    if !origin_allowed(origin.as_deref()) {
        return send_json(&mut stream, "403 Forbidden", None, r#"{"error":"origin not allowed"}"#).await;
    }

    if method == "OPTIONS" {
        return send_json(&mut stream, "204 No Content", origin.as_deref(), "").await;
    }

    // Read remaining body bytes if needed.
    if content_length > 1024 * 1024 {
        return send_json(&mut stream, "413 Payload Too Large", origin.as_deref(), r#"{"error":"body too large"}"#).await;
    }
    while buf.len() < header_end + content_length {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let body_bytes = if buf.len() >= header_end + content_length {
        &buf[header_end..header_end + content_length]
    } else {
        &buf[header_end..]
    };

    if method == "GET" && path == "/api/ping" {
        let payload = serde_json::json!({
            "ok": true,
            "app": "FluxDM",
            "version": env!("CARGO_PKG_VERSION")
        })
        .to_string();
        return send_json(&mut stream, "200 OK", origin.as_deref(), &payload).await;
    }

    // Auto-pairing endpoint: ONLY trusted browser extension origins may retrieve the token.
    // Regular websites (https://...) and localhost web pages are strictly rejected.
    if method == "POST" && path == "/api/pair" {
        if !is_extension_origin(origin.as_deref()) {
            return send_json(
                &mut stream,
                "403 Forbidden",
                origin.as_deref(),
                r#"{"error":"Auto-pair is only allowed from a browser extension origin."}"#,
            )
            .await;
        }
        let s = manager.get_settings();
        let payload = serde_json::json!({
            "ok": true,
            "token": s.browser_bridge_token,
            "port": s.browser_bridge_port,
            "version": env!("CARGO_PKG_VERSION")
        })
        .to_string();
        return send_json(&mut stream, "200 OK", origin.as_deref(), &payload).await;
    }

    // All other endpoints require the local pairing token.
    let expected = manager.get_settings().browser_bridge_token;
    if token.as_deref() != Some(expected.as_str()) {
        return send_json(
            &mut stream,
            "401 Unauthorized",
            origin.as_deref(),
            r#"{"error":"Invalid or missing FluxDM pairing token. Copy it from FluxDM Settings."}"#,
        )
        .await;
    }

    if method == "GET" && path == "/api/status" {
        let count = manager.list_downloads().map(|l| l.len()).unwrap_or(0);
        let payload = serde_json::json!({ "ok": true, "downloads": count }).to_string();
        return send_json(&mut stream, "200 OK", origin.as_deref(), &payload).await;
    }

    // Cached probe endpoint so the browser extension can show IDM-style YouTube quality options directly!
    if method == "POST" && path == "/api/probe" {
        let req_val: serde_json::Value = match serde_json::from_slice(body_bytes) {
            Ok(v) => v,
            Err(e) => {
                let payload = serde_json::json!({ "error": format!("invalid JSON: {}", e) }).to_string();
                return send_json(&mut stream, "400 Bad Request", origin.as_deref(), &payload).await;
            }
        };
        let url = req_val
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if url.is_empty() {
            return send_json(&mut stream, "400 Bad Request", origin.as_deref(), r#"{"error":"missing url"}"#).await;
        }
        let referer = req_val.get("referer").and_then(|v| v.as_str());
        let ua = req_val.get("userAgent").and_then(|v| v.as_str());
        let cookies = req_val.get("cookies").and_then(|v| v.as_str());

        let cached_opt = probe_cache().lock().unwrap().get(&url).cloned();
        if let Some((ts, cached)) = cached_opt {
            if ts.elapsed() < Duration::from_secs(300) {
                let payload = serde_json::to_string(&cached).unwrap_or_else(|_| "{}".to_string());
                return send_json(&mut stream, "200 OK", origin.as_deref(), &payload).await;
            }
        }

        match manager.probe(&url, referer, ua, cookies).await {
            Ok(res) => {
                probe_cache()
                    .lock()
                    .unwrap()
                    .insert(url, (Instant::now(), res.clone()));
                let payload = serde_json::to_string(&res).unwrap_or_else(|_| "{}".to_string());
                return send_json(&mut stream, "200 OK", origin.as_deref(), &payload).await;
            }
            Err(e) => {
                let payload = serde_json::json!({ "error": e }).to_string();
                return send_json(&mut stream, "400 Bad Request", origin.as_deref(), &payload).await;
            }
        }
    }

    // Batch links endpoint for "Download selected links with FluxDM" & "Download all links".
    if method == "POST" && path == "/api/add-batch" {
        let payload: BatchDownloadPayload = match serde_json::from_slice(body_bytes) {
            Ok(p) => p,
            Err(e) => {
                let err = serde_json::json!({ "error": format!("invalid JSON: {}", e) }).to_string();
                return send_json(&mut stream, "400 Bad Request", origin.as_deref(), &err).await;
            }
        };
        let count = payload.items.len();
        match manager.request_batch(payload) {
            Ok(()) => {
                let resp = serde_json::json!({ "ok": true, "count": count }).to_string();
                return send_json(&mut stream, "200 OK", origin.as_deref(), &resp).await;
            }
            Err(e) => {
                let err = serde_json::json!({ "error": e }).to_string();
                return send_json(&mut stream, "400 Bad Request", origin.as_deref(), &err).await;
            }
        }
    }

    if method == "POST" && (path == "/api/add" || path == "/api/add-hls") {
        let mut req: AddDownloadRequest = match serde_json::from_slice(body_bytes) {
            Ok(r) => r,
            Err(e) => {
                let payload = serde_json::json!({ "error": format!("invalid JSON: {}", e) }).to_string();
                return send_json(&mut stream, "400 Bad Request", origin.as_deref(), &payload).await;
            }
        };
        if path == "/api/add-hls" {
            req.is_hls = Some(true);
        }

        // If extension requests confirmation, pop up FluxDM's Download File Info dialog
        // immediately and return 200 OK so Chrome cancels its duplicate download right away.
        if req.confirm.unwrap_or(false) {
            let file_name = req.file_name.clone().unwrap_or_default();
            match manager.request_confirm(req) {
                Ok(()) => {
                    let payload = serde_json::json!({
                        "ok": true,
                        "pendingConfirm": true,
                        "fileName": file_name
                    })
                    .to_string();
                    return send_json(&mut stream, "200 OK", origin.as_deref(), &payload).await;
                }
                Err(e) => {
                    let payload = serde_json::json!({ "error": e }).to_string();
                    return send_json(&mut stream, "400 Bad Request", origin.as_deref(), &payload)
                        .await;
                }
            }
        }

        // Fast enqueue returns in milliseconds so the browser cancels its duplicate download immediately;
        // network probing happens asynchronously inside the download worker.
        match manager.add_download_fast(req).await {
            Ok(item) => {
                let payload = serde_json::json!({
                    "ok": true,
                    "id": item.id,
                    "fileName": item.file_name
                })
                .to_string();
                return send_json(&mut stream, "200 OK", origin.as_deref(), &payload).await;
            }
            Err(e) => {
                let payload = serde_json::json!({ "error": e }).to_string();
                return send_json(&mut stream, "400 Bad Request", origin.as_deref(), &payload).await;
            }
        }
    }

    send_json(&mut stream, "404 Not Found", origin.as_deref(), r#"{"error":"not found"}"#).await
}
