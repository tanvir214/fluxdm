import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AddDownloadRequest,
  AppSettings,
  BatchDownloadPayload,
  DownloadItem,
  ProbeResult,
  ProgressEventPayload,
  RefreshUrlRequest,
} from "./types";

export const api = {
  listDownloads: () => invoke<DownloadItem[]>("list_downloads"),

  probeUrl: (url: string, referer?: string, userAgent?: string, cookies?: string) =>
    invoke<ProbeResult>("probe_download_url", {
      url,
      referer: referer || null,
      userAgent: userAgent || null,
      cookies: cookies || null,
    }),

  addDownload: (request: AddDownloadRequest) =>
    invoke<DownloadItem>("add_download", { request }),

  addDownloadsBatch: (requests: AddDownloadRequest[]) =>
    invoke<number>("add_downloads_batch", { requests }),

  pauseDownload: (id: string) => invoke<void>("pause_download", { id }),

  resumeDownload: (id: string) => invoke<void>("resume_download", { id }),

  restartDownload: (id: string) => invoke<void>("restart_download", { id }),

  pauseAll: () => invoke<void>("pause_all"),

  startQueue: () => invoke<void>("start_queue"),

  refreshUrl: (request: RefreshUrlRequest) =>
    invoke<DownloadItem>("refresh_download_url", { request }),

  deleteDownload: (id: string, deleteFile: boolean) =>
    invoke<void>("delete_download", { id, deleteFile }),

  getSettings: () => invoke<AppSettings>("get_settings"),

  updateSettings: (settings: AppSettings) =>
    invoke<AppSettings>("update_settings", { settings }),

  regenerateBridgeToken: () => invoke<AppSettings>("regenerate_bridge_token"),

  detectFfmpeg: () => invoke<string | null>("detect_ffmpeg"),

  openFile: (path: string) => invoke<void>("open_file", { path }),

  showInFolder: (path: string) => invoke<void>("show_in_folder", { path }),

  onProgress: (handler: (payload: ProgressEventPayload) => void): Promise<UnlistenFn> =>
    listen<ProgressEventPayload>("downloads:progress", (e) => handler(e.payload)),

  onChanged: (handler: () => void): Promise<UnlistenFn> =>
    listen("downloads:changed", () => handler()),

  onCompleted: (handler: (item: DownloadItem) => void): Promise<UnlistenFn> =>
    listen<DownloadItem>("downloads:completed", (e) => handler(e.payload)),

  onFailed: (handler: (item: DownloadItem) => void): Promise<UnlistenFn> =>
    listen<DownloadItem>("downloads:failed", (e) => handler(e.payload)),

  onConfirmRequest: (handler: (req: AddDownloadRequest) => void): Promise<UnlistenFn> =>
    listen<AddDownloadRequest>("downloads:confirm", (e) => handler(e.payload)),

  onBatchRequest: (handler: (payload: BatchDownloadPayload) => void): Promise<UnlistenFn> =>
    listen<BatchDownloadPayload>("downloads:batch", (e) => handler(e.payload)),

  onOpenAdd: (handler: () => void): Promise<UnlistenFn> =>
    listen("ui:open-add", () => handler()),
};
