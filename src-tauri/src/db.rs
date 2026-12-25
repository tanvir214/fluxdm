use crate::models::{AppSettings, DownloadItem, DownloadStatus, SegmentRecord, SegmentState};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use std::sync::Mutex;

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("create db dir failed: {}", e))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("open sqlite failed: {}", e))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -4000;",
        )
        .map_err(|e| format!("pragma setup failed: {}", e))?;

        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        db.normalize_stale_statuses()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn =
            Connection::open_in_memory().map_err(|e| format!("open memory sqlite failed: {}", e))?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|e| format!("pragma setup failed: {}", e))?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS downloads (
                id TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                file_name TEXT NOT NULL,
                save_dir TEXT NOT NULL,
                full_path TEXT NOT NULL,
                part_path TEXT NOT NULL,
                total_size INTEGER,
                downloaded_bytes INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL,
                category TEXT NOT NULL,
                queue_name TEXT NOT NULL DEFAULT 'Main',
                accept_ranges INTEGER NOT NULL DEFAULT 0,
                max_connections INTEGER NOT NULL DEFAULT 8,
                etag TEXT,
                last_modified TEXT,
                content_type TEXT,
                referer TEXT,
                user_agent TEXT,
                cookies TEXT,
                is_hls INTEGER NOT NULL DEFAULT 0,
                is_ytdlp INTEGER NOT NULL DEFAULT 0,
                ytdlp_format TEXT,
                error_message TEXT,
                created_at TEXT NOT NULL,
                completed_at TEXT
            );

            CREATE TABLE IF NOT EXISTS segments (
                download_id TEXT NOT NULL,
                id INTEGER NOT NULL,
                start_byte INTEGER NOT NULL,
                current_byte INTEGER NOT NULL,
                end_byte INTEGER NOT NULL,
                state TEXT NOT NULL,
                PRIMARY KEY (download_id, id),
                FOREIGN KEY (download_id) REFERENCES downloads(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );",
        )
        .map_err(|e| format!("init schema failed: {}", e))?;
        // Idempotent v2 schema migrations for existing databases.
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN cookies TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE downloads ADD COLUMN is_hls INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE downloads ADD COLUMN is_ytdlp INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE downloads ADD COLUMN ytdlp_format TEXT", []);
        Ok(())
    }

    /// On restart, any download previously left in 'downloading' or 'probing'
    /// becomes 'paused' so the user or queue can safely resume it.
    fn normalize_stale_statuses(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE downloads SET status = 'paused' WHERE status IN ('downloading', 'probing')",
            [],
        )
        .map_err(|e| format!("normalize statuses failed: {}", e))?;
        conn.execute(
            "UPDATE segments SET state = 'pending' WHERE state = 'active'",
            [],
        )
        .map_err(|e| format!("normalize segments failed: {}", e))?;
        Ok(())
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let conn = self.conn.lock().unwrap();
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'app_settings'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("read settings failed: {}", e))?;

        match raw {
            Some(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string(settings)
            .map_err(|e| format!("serialize settings failed: {}", e))?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('app_settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![json],
        )
        .map_err(|e| format!("save settings failed: {}", e))?;
        Ok(())
    }

    pub fn insert_download(&self, item: &DownloadItem) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO downloads (
                id, url, file_name, save_dir, full_path, part_path, total_size,
                downloaded_bytes, status, category, queue_name, accept_ranges,
                max_connections, etag, last_modified, content_type, referer,
                user_agent, cookies, is_hls, is_ytdlp, ytdlp_format, error_message, created_at, completed_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                ?8, ?9, ?10, ?11, ?12,
                ?13, ?14, ?15, ?16, ?17,
                ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25
            )",
            params![
                item.id,
                item.url,
                item.file_name,
                item.save_dir,
                item.full_path,
                item.part_path,
                item.total_size.map(|v| v as i64),
                item.downloaded_bytes as i64,
                item.status.as_str(),
                item.category,
                item.queue_name,
                item.accept_ranges as i32,
                item.max_connections as i64,
                item.etag,
                item.last_modified,
                item.content_type,
                item.referer,
                item.user_agent,
                item.cookies,
                item.is_hls as i32,
                item.is_ytdlp as i32,
                item.ytdlp_format,
                item.error_message,
                item.created_at,
                item.completed_at,
            ],
        )
        .map_err(|e| format!("insert download failed: {}", e))?;
        Ok(())
    }

    pub fn list_downloads(&self) -> Result<Vec<DownloadItem>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, url, file_name, save_dir, full_path, part_path, total_size,
                        downloaded_bytes, status, category, queue_name, accept_ranges,
                        max_connections, etag, last_modified, content_type, referer,
                        user_agent, cookies, is_hls, is_ytdlp, ytdlp_format, error_message, created_at, completed_at
                 FROM downloads
                 ORDER BY created_at DESC",
            )
            .map_err(|e| format!("prepare list failed: {}", e))?;

        let rows = stmt
            .query_map([], |row| {
                let status_str: String = row.get(8)?;
                Ok(DownloadItem {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    file_name: row.get(2)?,
                    save_dir: row.get(3)?,
                    full_path: row.get(4)?,
                    part_path: row.get(5)?,
                    total_size: row.get::<_, Option<i64>>(6)?.map(|v| v as u64),
                    downloaded_bytes: row.get::<_, i64>(7)? as u64,
                    speed: 0,
                    eta_seconds: None,
                    status: DownloadStatus::from_str(&status_str),
                    category: row.get(9)?,
                    queue_name: row.get(10)?,
                    accept_ranges: row.get::<_, i32>(11)? != 0,
                    max_connections: row.get::<_, i64>(12)? as u32,
                    active_connections: 0,
                    etag: row.get(13)?,
                    last_modified: row.get(14)?,
                    content_type: row.get(15)?,
                    referer: row.get(16)?,
                    user_agent: row.get(17)?,
                    cookies: row.get(18)?,
                    is_hls: row.get::<_, i32>(19)? != 0,
                    is_ytdlp: row.get::<_, i32>(20)? != 0,
                    ytdlp_format: row.get(21)?,
                    error_message: row.get(22)?,
                    created_at: row.get(23)?,
                    completed_at: row.get(24)?,
                    segments: Vec::new(),
                })
            })
            .map_err(|e| format!("query list failed: {}", e))?;

        let mut items = Vec::new();
        for r in rows {
            items.push(r.map_err(|e| format!("row parse failed: {}", e))?);
        }

        drop(stmt);

        for item in &mut items {
            item.segments = Self::load_segments_locked(&conn, &item.id)?;
        }

        Ok(items)
    }

    pub fn get_download(&self, id: &str) -> Result<Option<DownloadItem>, String> {
        let conn = self.conn.lock().unwrap();
        let mut item = conn
            .query_row(
                "SELECT id, url, file_name, save_dir, full_path, part_path, total_size,
                        downloaded_bytes, status, category, queue_name, accept_ranges,
                        max_connections, etag, last_modified, content_type, referer,
                        user_agent, cookies, is_hls, is_ytdlp, ytdlp_format, error_message, created_at, completed_at
                 FROM downloads WHERE id = ?1",
                params![id],
                |row| {
                    let status_str: String = row.get(8)?;
                    Ok(DownloadItem {
                        id: row.get(0)?,
                        url: row.get(1)?,
                        file_name: row.get(2)?,
                        save_dir: row.get(3)?,
                        full_path: row.get(4)?,
                        part_path: row.get(5)?,
                        total_size: row.get::<_, Option<i64>>(6)?.map(|v| v as u64),
                        downloaded_bytes: row.get::<_, i64>(7)? as u64,
                        speed: 0,
                        eta_seconds: None,
                        status: DownloadStatus::from_str(&status_str),
                        category: row.get(9)?,
                        queue_name: row.get(10)?,
                        accept_ranges: row.get::<_, i32>(11)? != 0,
                        max_connections: row.get::<_, i64>(12)? as u32,
                        active_connections: 0,
                        etag: row.get(13)?,
                        last_modified: row.get(14)?,
                        content_type: row.get(15)?,
                        referer: row.get(16)?,
                        user_agent: row.get(17)?,
                        cookies: row.get(18)?,
                        is_hls: row.get::<_, i32>(19)? != 0,
                        is_ytdlp: row.get::<_, i32>(20)? != 0,
                        ytdlp_format: row.get(21)?,
                        error_message: row.get(22)?,
                        created_at: row.get(23)?,
                        completed_at: row.get(24)?,
                        segments: Vec::new(),
                    })
                },
            )
            .optional()
            .map_err(|e| format!("get download failed: {}", e))?;

        if let Some(ref mut d) = item {
            d.segments = Self::load_segments_locked(&conn, &d.id)?;
        }

        Ok(item)
    }

    fn load_segments_locked(conn: &Connection, download_id: &str) -> Result<Vec<SegmentRecord>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT id, start_byte, current_byte, end_byte, state
                 FROM segments
                 WHERE download_id = ?1
                 ORDER BY start_byte ASC",
            )
            .map_err(|e| format!("prepare segments failed: {}", e))?;

        let rows = stmt
            .query_map(params![download_id], |row| {
                let st: String = row.get(4)?;
                Ok(SegmentRecord {
                    id: row.get::<_, i64>(0)? as u32,
                    start: row.get::<_, i64>(1)? as u64,
                    current: row.get::<_, i64>(2)? as u64,
                    end: row.get::<_, i64>(3)? as u64,
                    state: SegmentState::from_str(&st),
                    speed: 0,
                })
            })
            .map_err(|e| format!("query segments failed: {}", e))?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| format!("segment row parse failed: {}", e))?);
        }
        Ok(list)
    }

    pub fn update_status(
        &self,
        id: &str,
        status: DownloadStatus,
        error_message: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let completed_at = if status == DownloadStatus::Completed {
            Some(chrono::Utc::now().to_rfc3339())
        } else {
            None
        };
        if completed_at.is_some() {
            conn.execute(
                "UPDATE downloads SET status = ?1, error_message = ?2, completed_at = ?3 WHERE id = ?4",
                params![status.as_str(), error_message, completed_at, id],
            )
            .map_err(|e| format!("update status failed: {}", e))?;
        } else {
            conn.execute(
                "UPDATE downloads SET status = ?1, error_message = ?2 WHERE id = ?3",
                params![status.as_str(), error_message, id],
            )
            .map_err(|e| format!("update status failed: {}", e))?;
        }
        Ok(())
    }

    pub fn update_probe_metadata(
        &self,
        id: &str,
        url: &str,
        total_size: Option<u64>,
        accept_ranges: bool,
        etag: Option<&str>,
        last_modified: Option<&str>,
        content_type: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE downloads
             SET url = ?1, total_size = ?2, accept_ranges = ?3,
                 etag = ?4, last_modified = ?5, content_type = ?6
             WHERE id = ?7",
            params![
                url,
                total_size.map(|v| v as i64),
                accept_ranges as i32,
                etag,
                last_modified,
                content_type,
                id
            ],
        )
        .map_err(|e| format!("update metadata failed: {}", e))?;
        Ok(())
    }

    pub fn update_url_headers(
        &self,
        id: &str,
        new_url: &str,
        referer: Option<&str>,
        user_agent: Option<&str>,
        cookies: Option<&str>,
        etag: Option<&str>,
        last_modified: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE downloads
             SET url = ?1, referer = ?2, user_agent = ?3, cookies = ?4, etag = ?5, last_modified = ?6, error_message = NULL
             WHERE id = ?7",
            params![new_url, referer, user_agent, cookies, etag, last_modified, id],
        )
        .map_err(|e| format!("update url failed: {}", e))?;
        Ok(())
    }

    pub fn save_progress_and_segments(
        &self,
        id: &str,
        downloaded_bytes: u64,
        total_size: Option<u64>,
        segments: &[SegmentRecord],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction()
            .map_err(|e| format!("begin tx failed: {}", e))?;

        tx.execute(
            "UPDATE downloads SET downloaded_bytes = ?1, total_size = COALESCE(?2, total_size) WHERE id = ?3",
            params![downloaded_bytes as i64, total_size.map(|v| v as i64), id],
        )
        .map_err(|e| format!("update progress failed: {}", e))?;

        tx.execute("DELETE FROM segments WHERE download_id = ?1", params![id])
            .map_err(|e| format!("clear segments failed: {}", e))?;

        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO segments (download_id, id, start_byte, current_byte, end_byte, state)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )
                .map_err(|e| format!("prepare insert segment failed: {}", e))?;

            for s in segments {
                stmt.execute(params![
                    id,
                    s.id as i64,
                    s.start as i64,
                    s.current as i64,
                    s.end as i64,
                    s.state.as_str()
                ])
                .map_err(|e| format!("insert segment failed: {}", e))?;
            }
        }

        tx.commit().map_err(|e| format!("commit tx failed: {}", e))?;
        Ok(())
    }

    pub fn delete_download(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM downloads WHERE id = ?1", params![id])
            .map_err(|e| format!("delete download failed: {}", e))?;
        Ok(())
    }

    pub fn clear_segments(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM segments WHERE download_id = ?1", params![id])
            .map_err(|e| format!("clear segments failed: {}", e))?;
        conn.execute(
            "UPDATE downloads SET downloaded_bytes = 0 WHERE id = ?1",
            params![id],
        )
        .map_err(|e| format!("reset bytes failed: {}", e))?;
        Ok(())
    }
}
