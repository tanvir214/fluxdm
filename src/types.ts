export type DownloadStatus =
  | "queued"
  | "probing"
  | "downloading"
  | "paused"
  | "completed"
  | "failed";

export type SegmentState = "pending" | "active" | "done" | "failed";

export interface SegmentRecord {
  id: number;
  start: number;
  current: number;
  end: number;
  state: SegmentState;
  speed: number;
}

export interface HlsVariant {
  url: string;
  resolution: string | null;
  bandwidth: number;
  label: string;
}

export interface DownloadItem {
  id: string;
  url: string;
  fileName: string;
  saveDir: string;
  fullPath: string;
  partPath: string;
  totalSize: number | null;
  downloadedBytes: number;
  speed: number;
  etaSeconds: number | null;
  status: DownloadStatus;
  category: string;
  queueName: string;
  acceptRanges: boolean;
  maxConnections: number;
  activeConnections: number;
  etag: string | null;
  lastModified: string | null;
  contentType: string | null;
  referer: string | null;
  userAgent: string | null;
  cookies: string | null;
  isHls: boolean;
  isYtdlp?: boolean;
  ytdlpFormat?: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
  segments: SegmentRecord[];
}

export interface AppSettings {
  defaultSaveDir: string;
  defaultMaxConnections: number;
  maxConcurrentDownloads: number;
  speedLimitBytesPerSec: number;
  defaultUserAgent: string;
  autoStartQueued: boolean;
  browserBridgeEnabled: boolean;
  browserBridgePort: number;
  browserBridgeToken: string;
  ffmpegPath: string;
  showCompletePopup: boolean;
}

export interface ProbeResult {
  finalUrl: string;
  fileName: string;
  totalSize: number | null;
  acceptRanges: boolean;
  etag: string | null;
  lastModified: string | null;
  contentType: string | null;
  category: string;
  isHls: boolean;
  isYtdlp?: boolean;
  hlsVariants: HlsVariant[];
}

export interface AddDownloadRequest {
  url: string;
  fileName?: string;
  saveDir?: string;
  category?: string;
  queueName?: string;
  maxConnections?: number;
  referer?: string;
  userAgent?: string;
  cookies?: string;
  isHls?: boolean;
  isYtdlp?: boolean;
  ytdlpFormat?: string;
  startImmediately?: boolean;
  confirm?: boolean;
}

export interface RefreshUrlRequest {
  id: string;
  newUrl: string;
  referer?: string;
  userAgent?: string;
  cookies?: string;
  resumeNow?: boolean;
}

export interface DownloadProgressItem {
  id: string;
  downloadedBytes: number;
  totalSize: number | null;
  speed: number;
  etaSeconds: number | null;
  activeConnections: number;
  status: DownloadStatus;
  segments: SegmentRecord[];
}

export interface ProgressEventPayload {
  items: DownloadProgressItem[];
  totalSpeed: number;
  activeCount: number;
}

export interface BatchLinkItem {
  url: string;
  fileName?: string | null;
  referer?: string | null;
}

export interface BatchDownloadPayload {
  items: BatchLinkItem[];
  pageUrl?: string | null;
  cookies?: string | null;
  userAgent?: string | null;
}

export type FilterKey =
  | "all"
  | "cat:Compressed"
  | "cat:Documents"
  | "cat:Music"
  | "cat:Programs"
  | "cat:Video"
  | "cat:Other"
  | "status:downloading"
  | "status:queued"
  | "status:paused"
  | "status:completed"
  | "status:failed";
