import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Gauge,
  Info,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Square,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { api } from "./api";
import type {
  AddDownloadRequest,
  AppSettings,
  BatchDownloadPayload,
  DownloadItem,
  FilterKey,
} from "./types";
import { formatBytes, formatSpeed } from "./format";
import { Sidebar } from "./components/Sidebar";
import { DownloadTable } from "./components/DownloadTable";
import { DetailDrawer } from "./components/DetailDrawer";
import { AddDownloadModal } from "./components/AddDownloadModal";
import { BatchDownloadModal } from "./components/BatchDownloadModal";
import { DownloadCompleteModal } from "./components/DownloadCompleteModal";
import { SettingsModal } from "./components/SettingsModal";
import { AboutModal } from "./components/AboutModal";
import { RefreshUrlModal } from "./components/RefreshUrlModal";
import { DeleteModal } from "./components/DeleteModal";

const DEFAULT_SETTINGS: AppSettings = {
  defaultSaveDir: "",
  defaultMaxConnections: 8,
  maxConcurrentDownloads: 3,
  speedLimitBytesPerSec: 0,
  defaultUserAgent: "FluxDM/0.9",
  autoStartQueued: true,
  browserBridgeEnabled: true,
  browserBridgePort: 47291,
  browserBridgeToken: "",
  ffmpegPath: "",
  showCompletePopup: true,
};

export default function App() {
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [totalSpeed, setTotalSpeed] = useState(0);

  const [showAddModal, setShowAddModal] = useState(false);
  const [confirmQueue, setConfirmQueue] = useState<AddDownloadRequest[]>([]);
  const [completedQueue, setCompletedQueue] = useState<DownloadItem[]>([]);
  const [failedAlerts, setFailedAlerts] = useState<DownloadItem[]>([]);
  const [batchPayload, setBatchPayload] = useState<BatchDownloadPayload | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [refreshTarget, setRefreshTarget] = useState<DownloadItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DownloadItem | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 3000);
  }, []);

  const refreshList = useCallback(async () => {
    try {
      const list = await api.listDownloads();
      setDownloads(list);
    } catch (err) {
      showToast(String(err));
    }
  }, [showToast]);

  useEffect(() => {
    void refreshList();
    void api.getSettings().then(setSettings).catch(() => {});

    let unlistenProgress: (() => void) | undefined;
    let unlistenChanged: (() => void) | undefined;
    let unlistenCompleted: (() => void) | undefined;
    let unlistenFailed: (() => void) | undefined;
    let unlistenConfirm: (() => void) | undefined;
    let unlistenBatch: (() => void) | undefined;
    let unlistenOpenAdd: (() => void) | undefined;

    void api.onProgress((payload) => {
      setTotalSpeed(payload.totalSpeed);
      setDownloads((prev) => {
        const map = new Map(payload.items.map((i) => [i.id, i]));
        return prev.map((d) => {
          const upd = map.get(d.id);
          if (!upd) return d;
          return {
            ...d,
            downloadedBytes: upd.downloadedBytes,
            totalSize: upd.totalSize ?? d.totalSize,
            speed: upd.speed,
            etaSeconds: upd.etaSeconds,
            activeConnections: upd.activeConnections,
            status: upd.status,
            segments: upd.segments.length > 0 ? upd.segments : d.segments,
          };
        });
      });
    }).then((fn) => {
      unlistenProgress = fn;
    });

    void api.onChanged(() => {
      void refreshList();
    }).then((fn) => {
      unlistenChanged = fn;
    });

    void api.onCompleted((item) => {
      setTotalSpeed(0);
      setCompletedQueue((prev) => [...prev, item]);
      setFailedAlerts((prev) => prev.filter((f) => f.id !== item.id));
      showToast(`Completed: ${item.fileName}`);
    }).then((fn) => {
      unlistenCompleted = fn;
    });

    void api.onFailed((item) => {
      setFailedAlerts((prev) => {
        const rest = prev.filter((f) => f.id !== item.id);
        return [...rest.slice(-2), item];
      });
    }).then((fn) => {
      unlistenFailed = fn;
    });

    void api.onConfirmRequest((req) => {
      setConfirmQueue((prev) => [...prev, req]);
    }).then((fn) => {
      unlistenConfirm = fn;
    });

    void api.onBatchRequest((payload) => {
      setBatchPayload(payload);
    }).then((fn) => {
      unlistenBatch = fn;
    });

    void api.onOpenAdd(() => {
      setShowAddModal(true);
    }).then((fn) => {
      unlistenOpenAdd = fn;
    });

    return () => {
      unlistenProgress?.();
      unlistenChanged?.();
      unlistenCompleted?.();
      unlistenFailed?.();
      unlistenConfirm?.();
      unlistenBatch?.();
      unlistenOpenAdd?.();
    };
  }, [refreshList, showToast]);

  // Keyboard shortcut: Ctrl+N to add download
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setShowAddModal(true);
      }
      if (e.key === "Escape") {
        setShowAddModal(false);
        setConfirmQueue((prev) => prev.slice(1));
        setCompletedQueue((prev) => prev.slice(1));
        setBatchPayload(null);
        setShowSettings(false);
        setShowAbout(false);
        setRefreshTarget(null);
        setDeleteTarget(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const filteredDownloads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return downloads.filter((d) => {
      if (filter.startsWith("cat:")) {
        if (d.category !== filter.slice(4)) return false;
      } else if (filter.startsWith("status:")) {
        const st = filter.slice(7);
        if (st === "downloading") {
          if (d.status !== "downloading" && d.status !== "probing") return false;
        } else if (d.status !== st) {
          return false;
        }
      }
      if (q) {
        return (
          d.fileName.toLowerCase().includes(q) ||
          d.url.toLowerCase().includes(q) ||
          d.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [downloads, filter, search]);

  const selectedItem = useMemo(
    () => downloads.find((d) => d.id === selectedId) ?? null,
    [downloads, selectedId],
  );

  const activeCount = downloads.filter(
    (d) => d.status === "downloading" || d.status === "probing",
  ).length;
  const completedCount = downloads.filter((d) => d.status === "completed").length;

  useEffect(() => {
    if (activeCount === 0) setTotalSpeed(0);
  }, [activeCount]);

  const handleAdd = async (req: AddDownloadRequest) => {
    const created = await api.addDownload(req);
    setSelectedId(created.id);
    await refreshList();
    showToast(
      req.startImmediately === false
        ? `Added ${created.fileName} (paused)`
        : `Started ${created.fileName} — probing in background`,
    );
  };

  const handlePauseRow = useCallback(
    (id: string) => void api.pauseDownload(id).catch((e) => showToast(String(e))),
    [showToast],
  );
  const handleResumeRow = useCallback(
    (id: string) => void api.resumeDownload(id).catch((e) => showToast(String(e))),
    [showToast],
  );
  const handleOpenFileRow = useCallback(
    (p: string) => void api.openFile(p).catch((e) => showToast(String(e))),
    [showToast],
  );
  const handleShowFolderRow = useCallback(
    (p: string) => void api.showInFolder(p).catch((e) => showToast(String(e))),
    [showToast],
  );
  const handleRestartRow = useCallback(
    (id: string) => void api.restartDownload(id).catch((e) => showToast(String(e))),
    [showToast],
  );
  const handleOpenAdd = useCallback(() => setShowAddModal(true), []);

  const handleSaveSettings = async (next: AppSettings) => {
    const saved = await api.updateSettings(next);
    setSettings(saved);
    showToast("Settings saved");
  };

  const canResumeSelected =
    selectedItem &&
    (selectedItem.status === "paused" || selectedItem.status === "failed");
  const canPauseSelected =
    selectedItem &&
    (selectedItem.status === "downloading" ||
      selectedItem.status === "probing" ||
      selectedItem.status === "queued");
  const canRefreshSelected = selectedItem && selectedItem.status !== "completed";

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0b0e14] text-slate-100 overflow-hidden">
      {/* Top Toolbar */}
      <header className="h-14 shrink-0 px-4 bg-[#10151f] border-b border-[#1f293b] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 pr-3 border-r border-[#232d40]">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-400 to-blue-600 flex items-center justify-center shadow-[0_0_12px_rgba(56,189,248,0.35)]">
              <Zap className="w-4 h-4 text-slate-950 fill-slate-950" />
            </div>
            <span className="font-bold tracking-tight text-sm text-slate-100">FluxDM</span>
          </div>

          <button
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add URL
          </button>

          <div className="flex items-center gap-1 pl-1">
            <button
              disabled={!canResumeSelected}
              onClick={() => selectedItem && void api.resumeDownload(selectedItem.id)}
              title="Resume selected"
              className="p-2 rounded-lg text-slate-300 hover:bg-[#1b2435] disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer"
            >
              <Play className="w-4 h-4" />
            </button>
            <button
              disabled={!canPauseSelected}
              onClick={() => selectedItem && void api.pauseDownload(selectedItem.id)}
              title="Pause selected"
              className="p-2 rounded-lg text-slate-300 hover:bg-[#1b2435] disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer"
            >
              <Pause className="w-4 h-4" />
            </button>
            <button
              disabled={!canRefreshSelected}
              onClick={() => selectedItem && setRefreshTarget(selectedItem)}
              title="Refresh download link (keep progress)"
              className="p-2 rounded-lg text-slate-300 hover:bg-[#1b2435] hover:text-sky-300 disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              disabled={!selectedItem}
              onClick={() => selectedItem && setDeleteTarget(selectedItem)}
              title="Delete selected"
              className="p-2 rounded-lg text-slate-300 hover:bg-red-500/15 hover:text-red-400 disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>

          <div className="h-5 w-px bg-[#232d40]" />

          <button
            onClick={() => void api.startQueue()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:bg-[#1b2435] cursor-pointer"
            title="Resume all paused/failed downloads in queue"
          >
            <Play className="w-3.5 h-3.5 text-emerald-400" />
            Start Queue
          </button>
          <button
            onClick={() => void api.pauseAll()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:bg-[#1b2435] cursor-pointer"
            title="Pause all active downloads"
          >
            <Square className="w-3.5 h-3.5 text-amber-400" />
            Pause All
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search downloads..."
              className="w-48 lg:w-56 pl-8 pr-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232d40] focus:border-sky-500 focus:outline-none text-xs text-slate-200 placeholder:text-slate-500"
            />
          </div>

          <button
            onClick={() => setShowSettings(true)}
            className="p-2 rounded-lg text-slate-300 hover:bg-[#1b2435] cursor-pointer"
            title="Settings"
          >
            <Settings className="w-4 h-4" />
          </button>

          <button
            onClick={() => setShowAbout(true)}
            className="p-2 rounded-lg text-slate-300 hover:bg-[#1b2435] cursor-pointer"
            title="About FluxDM"
          >
            <Info className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Split Body */}
      <div className="flex-1 flex min-h-0">
        <Sidebar
          downloads={downloads}
          activeFilter={filter}
          onSelectFilter={setFilter}
        />

        <main className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#0b0e14]">
          <DownloadTable
            downloads={filteredDownloads}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onPause={handlePauseRow}
            onResume={handleResumeRow}
            onDelete={setDeleteTarget}
            onOpenFile={handleOpenFileRow}
            onShowInFolder={handleShowFolderRow}
            onRefreshUrl={setRefreshTarget}
            onRestart={handleRestartRow}
            onOpenAdd={handleOpenAdd}
          />

          {selectedItem && (
            <DetailDrawer
              item={selectedItem}
              onClose={() => setSelectedId(null)}
              onOpenFile={(p) => void api.openFile(p).catch((e) => showToast(String(e)))}
              onShowInFolder={(p) => void api.showInFolder(p).catch((e) => showToast(String(e)))}
              onRestart={(id) => void api.restartDownload(id).catch((e) => showToast(String(e)))}
              onOpenRefreshUrl={(item) => setRefreshTarget(item)}
            />
          )}
        </main>
      </div>

      {/* Bottom Status Bar */}
      <footer className="h-8 shrink-0 px-4 bg-[#10151f] border-t border-[#1f293b] flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
        <div className="flex items-center gap-4">
          <span>
            Active: <strong className="text-slate-200">{activeCount}</strong>
          </span>
          <span>
            Completed: <strong className="text-emerald-400">{completedCount}</strong>
          </span>
          <span>
            Total: <strong className="text-slate-200">{downloads.length}</strong>
          </span>
          <button
            onClick={() => setShowSettings(true)}
            className="inline-flex items-center gap-1.5 hover:text-slate-200 cursor-pointer"
            title="Browser extension bridge status"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                settings.browserBridgeEnabled ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]" : "bg-slate-600"
              }`}
            />
            <span>
              Bridge {settings.browserBridgeEnabled ? `:${settings.browserBridgePort}` : "Off"}
            </span>
          </button>
          <button
            onClick={() => setShowAbout(true)}
            className="inline-flex items-center gap-1 hover:text-sky-300 cursor-pointer"
            title="About FluxDM"
          >
            <span>v0.9.5</span>
          </button>
        </div>

        <div className="flex items-center gap-4">
          <button
            onClick={() => setShowSettings(true)}
            className="inline-flex items-center gap-1.5 hover:text-sky-300 cursor-pointer"
            title="Click to adjust speed limit"
          >
            <Gauge className="w-3.5 h-3.5" />
            <span>
              Limit:{" "}
              {settings.speedLimitBytesPerSec > 0
                ? `${formatBytes(settings.speedLimitBytesPerSec)}/s`
                : "Unlimited"}
            </span>
          </button>
          <span className="text-sky-300 font-semibold min-w-[90px] text-right">
            {totalSpeed > 0 ? formatSpeed(totalSpeed) : "0 B/s"}
          </span>
        </div>
      </footer>

      {/* Modals */}
      {batchPayload && (
        <BatchDownloadModal
          settings={settings}
          payload={batchPayload}
          onClose={() => setBatchPayload(null)}
          onStartBatch={async (requests) => {
            const added = await api.addDownloadsBatch(requests);
            await refreshList();
            showToast(`Added ${added} download(s)`);
          }}
        />
      )}
      {confirmQueue.length > 0 && (
        <AddDownloadModal
          key={`confirm-${confirmQueue[0].url}-${confirmQueue.length}`}
          settings={settings}
          initialRequest={confirmQueue[0]}
          queueRemaining={Math.max(0, confirmQueue.length - 1)}
          onClose={() => setConfirmQueue((prev) => prev.slice(1))}
          onSubmit={handleAdd}
        />
      )}
      {confirmQueue.length === 0 && showAddModal && (
        <AddDownloadModal
          settings={settings}
          onClose={() => setShowAddModal(false)}
          onSubmit={handleAdd}
        />
      )}
      {showSettings && (
        <SettingsModal
          settings={settings}
          onClose={() => setShowSettings(false)}
          onSave={handleSaveSettings}
        />
      )}
      {showAbout && <AboutModal onClose={() => setShowAbout(false)} />}
      {completedQueue.length > 0 && confirmQueue.length === 0 && !showAddModal && (
        <DownloadCompleteModal
          key={`done-${completedQueue[0].id}`}
          item={completedQueue[0]}
          queueRemaining={Math.max(0, completedQueue.length - 1)}
          onClose={() => setCompletedQueue((prev) => prev.slice(1))}
          onOpenFile={handleOpenFileRow}
          onShowInFolder={handleShowFolderRow}
        />
      )}
      {refreshTarget && (
        <RefreshUrlModal
          item={refreshTarget}
          onClose={() => setRefreshTarget(null)}
          onConfirm={async (newUrl, referer, userAgent, resumeNow = true) => {
            await api.refreshUrl({
              id: refreshTarget.id,
              newUrl,
              referer,
              userAgent,
              resumeNow,
            });
            await refreshList();
            showToast(
              resumeNow
                ? "Link updated — resuming without losing progress"
                : "Download link updated — progress preserved",
            );
          }}
        />
      )}
      {deleteTarget && (
        <DeleteModal
          item={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onConfirm={async (deleteFile) => {
            await api.deleteDownload(deleteTarget.id, deleteFile);
            if (selectedId === deleteTarget.id) setSelectedId(null);
            setFailedAlerts((prev) => prev.filter((f) => f.id !== deleteTarget.id));
            await refreshList();
          }}
        />
      )}

      {/* Bottom-Right Notifications (Failed Alerts + Subtle Toast) */}
      {(toast || failedAlerts.length > 0) && (
        <div className="fixed bottom-11 right-4 z-50 flex flex-col items-end gap-2 max-w-sm w-full pointer-events-none">
          {toast && (
            <div className="pointer-events-auto px-3.5 py-2 rounded-lg bg-[#172030] border border-sky-500/30 text-xs text-slate-100 shadow-xl">
              {toast}
            </div>
          )}

          {failedAlerts.map((item) => (
            <div
              key={item.id}
              className="pointer-events-auto w-full rounded-xl bg-[#16141a] border border-red-500/40 shadow-2xl overflow-hidden"
            >
              <div className="flex items-start gap-2.5 p-3">
                <div className="w-7 h-7 shrink-0 rounded-lg bg-red-500/15 border border-red-500/30 flex items-center justify-center mt-0.5">
                  <AlertTriangle className="w-4 h-4 text-red-400" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-red-300">Download Failed</span>
                    <button
                      onClick={() =>
                        setFailedAlerts((prev) => prev.filter((f) => f.id !== item.id))
                      }
                      title="Dismiss"
                      className="p-0.5 rounded hover:bg-[#2a2230] text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p
                    className="text-[11px] font-medium text-slate-200 truncate mt-0.5"
                    title={item.fileName}
                  >
                    {item.fileName}
                  </p>
                  <p className="text-[11px] text-red-200/85 mt-1 leading-snug break-words line-clamp-3">
                    {item.errorMessage || "Failed to probe or download this URL."}
                  </p>
                  <div className="flex items-center gap-1.5 mt-2.5">
                    <button
                      onClick={() => {
                        setSelectedId(item.id);
                        setRefreshTarget(item);
                        setFailedAlerts((prev) => prev.filter((f) => f.id !== item.id));
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 border border-sky-500/30 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Refresh Link
                    </button>
                    <button
                      onClick={() => {
                        setFailedAlerts((prev) => prev.filter((f) => f.id !== item.id));
                        void api.resumeDownload(item.id).catch((e) => showToast(String(e)));
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[#221f2a] text-slate-200 hover:bg-[#2e2938] border border-[#363142] cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Retry
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
