import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  File,
  FileText,
  Film,
  FolderOpen,
  Music,
  Package,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Copy,
  Trash2,
  ExternalLink,
  Plus,
} from "lucide-react";
import type { DownloadItem, DownloadStatus } from "../types";
import { extractHost, formatBytes, formatEta, formatPercent, formatSpeed } from "../format";
import { SegmentVisualizer } from "./SegmentVisualizer";

interface Props {
  downloads: DownloadItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onDelete: (item: DownloadItem) => void;
  onOpenFile: (path: string) => void;
  onShowInFolder: (path: string) => void;
  onRefreshUrl: (item: DownloadItem) => void;
  onRestart: (id: string) => void;
  onOpenAdd: () => void;
}

type ColKey = "name" | "progress" | "size" | "speed" | "eta" | "status" | "actions";

interface ColDef {
  key: ColKey;
  label: string;
  align?: "left" | "right";
  minPct: number;
}

const COLUMNS: ColDef[] = [
  { key: "name", label: "File Name", minPct: 18 },
  { key: "progress", label: "Progress", minPct: 10 },
  { key: "size", label: "Size", minPct: 9 },
  { key: "speed", label: "Speed", minPct: 7 },
  { key: "eta", label: "ETA", minPct: 3.5 },
  { key: "status", label: "Status", minPct: 7 },
  { key: "actions", label: "Actions", align: "right", minPct: 8 },
];

const STORAGE_KEY = "fluxdm_col_weights_v3";

/** Default column percentage weights tuned responsively per container width. */
function defaultWeightsForWidth(width: number): Record<ColKey, number> {
  if (width > 0 && width < 760) {
    // Narrow window / compact laptop split
    return { name: 31, progress: 15, size: 15, speed: 14, eta: 0, status: 12, actions: 13 };
  }
  if (width >= 1200) {
    // Wide desktop monitor
    return { name: 40, progress: 15, size: 12, speed: 12, eta: 4, status: 8, actions: 9 };
  }
  // Standard laptop width
  return { name: 33, progress: 15, size: 13, speed: 13, eta: 5, status: 10, actions: 11 };
}

function loadSavedWeights(): Record<ColKey, number> | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Record<ColKey, number>>;
    const out: Record<ColKey, number> = {
      name: 33,
      progress: 15,
      size: 13,
      speed: 13,
      eta: 5,
      status: 10,
      actions: 11,
    };
    let sum = 0;
    for (const col of COLUMNS) {
      const v = parsed[col.key];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
      out[col.key] = v;
      sum += v;
    }
    if (sum < 95 || sum > 105) return null;
    return out;
  } catch {
    return null;
  }
}

function categoryIcon(category: string) {
  switch (category) {
    case "Compressed":
      return <Archive className="w-3.5 h-3.5 text-amber-400" />;
    case "Documents":
      return <FileText className="w-3.5 h-3.5 text-sky-400" />;
    case "Music":
      return <Music className="w-3.5 h-3.5 text-purple-400" />;
    case "Programs":
      return <Package className="w-3.5 h-3.5 text-emerald-400" />;
    case "Video":
      return <Film className="w-3.5 h-3.5 text-rose-400" />;
    default:
      return <File className="w-3.5 h-3.5 text-slate-400" />;
  }
}

function statusBadge(status: DownloadStatus) {
  const styles: Record<DownloadStatus, string> = {
    downloading: "bg-sky-500/15 text-sky-300 border-sky-500/30",
    probing: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
    queued: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
    paused: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    completed: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    failed: "bg-red-500/15 text-red-300 border-red-500/30",
  };
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0 rounded text-[10px] font-medium capitalize border leading-[18px] ${styles[status]}`}
    >
      {status}
    </span>
  );
}

interface RowProps {
  d: DownloadItem;
  selected: boolean;
  showEta: boolean;
  onSelect: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onDelete: (item: DownloadItem) => void;
  onOpenFile: (path: string) => void;
  onShowInFolder: (path: string) => void;
  onRefreshUrl: (item: DownloadItem) => void;
  onContextMenu: (e: React.MouseEvent, item: DownloadItem) => void;
}

const DownloadRow = memo(function DownloadRow({
  d,
  selected,
  showEta,
  onSelect,
  onPause,
  onResume,
  onDelete,
  onOpenFile,
  onShowInFolder,
  onRefreshUrl,
  onContextMenu,
}: RowProps) {
  const pct = formatPercent(d.downloadedBytes, d.totalSize);
  const isActive = d.status === "downloading" || d.status === "probing";

  return (
    <tr
      onClick={() => onSelect(d.id)}
      onContextMenu={(e) => onContextMenu(e, d)}
      onDoubleClick={() => {
        if (d.status === "completed") onOpenFile(d.fullPath);
      }}
      className={`group h-9 transition-colors cursor-pointer ${
        selected ? "bg-sky-500/12" : "hover:bg-[#141b28]"
      }`}
    >
      {/* File Name */}
      <td className="py-1 pl-3 pr-2 overflow-hidden border-r border-[#141b27]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-5 h-5 shrink-0 rounded bg-[#161e2d] border border-[#232d40] flex items-center justify-center">
            {categoryIcon(d.category)}
          </div>
          <div className="min-w-0 flex-1 flex items-center gap-1.5 overflow-hidden">
            {d.isYtdlp && (
              <span className="shrink-0 px-1 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[8.5px] font-bold leading-[14px]">
                YT
              </span>
            )}
            {d.isHls && (
              <span className="shrink-0 px-1 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[8.5px] font-bold leading-[14px]">
                HLS
              </span>
            )}
            <span
              className="font-medium text-slate-100 truncate min-w-0"
              title={`${d.fileName}\n${d.url}`}
            >
              {d.fileName}
            </span>
            <span
              className="hidden xl:inline shrink-0 text-[10px] text-slate-500 truncate max-w-[140px]"
              title={d.url}
            >
              {extractHost(d.url)}
            </span>
          </div>
        </div>
      </td>

      {/* Progress */}
      <td className="py-1 px-2 overflow-hidden border-r border-[#141b27]">
        <div className="flex items-center gap-1.5 min-w-0">
          <div className="flex-1 min-w-0">
            {d.totalSize && d.segments.length > 0 ? (
              <SegmentVisualizer segments={d.segments} totalSize={d.totalSize} compact />
            ) : (
              <div className="w-full h-1.5 rounded-sm bg-[#1a2232] overflow-hidden border border-[#243045]">
                {isActive && !d.totalSize ? (
                  <div className="h-full w-full progress-indeterminate" />
                ) : (
                  <div
                    style={{ width: `${d.status === "completed" ? 100 : pct}%` }}
                    className={`h-full transition-[width] duration-200 ${
                      d.status === "completed"
                        ? "bg-emerald-500"
                        : d.status === "failed"
                          ? "bg-red-500"
                          : "bg-sky-400"
                    }`}
                  />
                )}
              </div>
            )}
          </div>
          <span className="shrink-0 text-[10px] text-slate-400 tabular-nums w-9 text-right">
            {d.status === "completed"
              ? "100%"
              : d.totalSize
                ? `${pct.toFixed(0)}%`
                : "—"}
          </span>
        </div>
      </td>

      {/* Size */}
      <td className="py-1 px-2 text-slate-300 tabular-nums text-[11px] truncate border-r border-[#141b27]">
        {d.totalSize ? (
          <span title={`${formatBytes(d.downloadedBytes)} / ${formatBytes(d.totalSize)}`}>
            {d.status === "completed"
              ? formatBytes(d.totalSize)
              : `${formatBytes(d.downloadedBytes)} / ${formatBytes(d.totalSize)}`}
          </span>
        ) : (
          <span>{formatBytes(d.downloadedBytes)}</span>
        )}
      </td>

      {/* Speed */}
      <td className="py-1 px-2 text-slate-300 tabular-nums text-[11px] truncate border-r border-[#141b27]">
        {isActive ? (
          <span className="text-sky-300 font-medium">{formatSpeed(d.speed)}</span>
        ) : (
          <span className="text-slate-600">—</span>
        )}
      </td>

      {/* ETA (hidden automatically on narrow windows) */}
      {showEta && (
        <td className="py-1 px-1.5 tabular-nums text-[11px] text-slate-400 truncate border-r border-[#141b27]">
          {isActive ? formatEta(d.etaSeconds) : <span className="text-slate-600">—</span>}
        </td>
      )}

      {/* Status */}
      <td className="py-1 px-2 overflow-hidden border-r border-[#141b27]">
        {statusBadge(d.status)}
      </td>

      {/* Actions */}
      <td
        className="py-1 pl-1 pr-2.5 text-right overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="inline-flex items-center justify-end gap-0.5 opacity-80 group-hover:opacity-100">
          {d.status === "completed" ? (
            <>
              <button
                onClick={() => onOpenFile(d.fullPath)}
                title="Open file"
                className="p-1 rounded hover:bg-[#222d42] text-emerald-400 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onShowInFolder(d.fullPath)}
                title="Show in folder"
                className="p-1 rounded hover:bg-[#222d42] text-slate-300 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            </>
          ) : (
            <>
              {isActive || d.status === "queued" ? (
                <button
                  onClick={() => onPause(d.id)}
                  title="Pause"
                  className="p-1 rounded hover:bg-[#222d42] text-amber-400 cursor-pointer"
                >
                  <Pause className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  onClick={() => onResume(d.id)}
                  title="Resume"
                  className="p-1 rounded hover:bg-[#222d42] text-sky-400 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                onClick={() => onRefreshUrl(d)}
                title="Refresh download link (keep progress)"
                className="p-1 rounded hover:bg-[#222d42] text-slate-400 hover:text-sky-300 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            onClick={() => onDelete(d)}
            title="Delete"
            className="p-1 rounded hover:bg-red-500/15 text-slate-400 hover:text-red-400 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </td>
    </tr>
  );
});

export function DownloadTable({
  downloads,
  selectedId,
  onSelect,
  onPause,
  onResume,
  onDelete,
  onOpenFile,
  onShowInFolder,
  onRefreshUrl,
  onRestart,
  onOpenAdd,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(960);
  const [customWeights, setCustomWeights] = useState<Record<ColKey, number> | null>(
    () => loadSavedWeights(),
  );
  const [draggingKey, setDraggingKey] = useState<ColKey | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: DownloadItem;
  } | null>(null);

  // Close row context menu on outside click, scroll, resize, or Escape.
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
    };
  }, [contextMenu]);

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent, item: DownloadItem) => {
      e.preventDefault();
      e.stopPropagation();
      onSelect(item.id);
      const menuW = 228;
      const menuH = 260;
      const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
      const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
      setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), item });
    },
    [onSelect],
  );

  // Track table container width dynamically so column weights adapt smoothly to device size.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setContainerWidth(el.clientWidth || 960);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (w && w > 0) setContainerWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const showEta = containerWidth >= 760;

  // Compute normalized active column weights (summing to 100%).
  const activeCols = useMemo(
    () => COLUMNS.filter((c) => (c.key === "eta" ? showEta : true)),
    [showEta],
  );

  const weights = useMemo(() => {
    const base = customWeights ?? defaultWeightsForWidth(containerWidth);
    const total = activeCols.reduce((acc, c) => acc + (base[c.key] || 0), 0) || 100;
    const out = { ...base };
    for (const c of activeCols) {
      out[c.key] = ((base[c.key] || 0) / total) * 100;
    }
    return out;
  }, [customWeights, containerWidth, activeCols]);

  const startResize = useCallback(
    (e: React.MouseEvent, colIdx: number) => {
      e.preventDefault();
      e.stopPropagation();
      const leftCol = activeCols[colIdx];
      const rightCol = activeCols[colIdx + 1];
      if (!leftCol || !rightCol) return;

      const startX = e.clientX;
      const tableW = containerRef.current?.clientWidth || containerWidth || 960;
      const snapshot = { ...weights };
      const pairTotal = snapshot[leftCol.key] + snapshot[rightCol.key];
      setDraggingKey(leftCol.key);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (ev: MouseEvent) => {
        const deltaPct = ((ev.clientX - startX) / tableW) * 100;
        const clampedLeft = Math.max(
          leftCol.minPct,
          Math.min(pairTotal - rightCol.minPct, snapshot[leftCol.key] + deltaPct),
        );
        const clampedRight = pairTotal - clampedLeft;
        const next: Record<ColKey, number> = {
          ...snapshot,
          [leftCol.key]: clampedLeft,
          [rightCol.key]: clampedRight,
        };
        setCustomWeights(next);
      };

      const onUp = () => {
        setDraggingKey(null);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        setCustomWeights((latest) => {
          if (latest) {
            try {
              localStorage.setItem(STORAGE_KEY, JSON.stringify(latest));
            } catch {
              // ignore storage errors
            }
          }
          return latest;
        });
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [activeCols, containerWidth, weights],
  );

  const resetWeights = useCallback(() => {
    setCustomWeights(null);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  if (downloads.length === 0) {
    return (
      <div
        ref={containerRef}
        className="flex-1 flex flex-col items-center justify-center text-center px-6 py-16"
      >
        <div className="w-12 h-12 rounded-2xl bg-[#141b27] border border-[#232d40] flex items-center justify-center mb-3">
          <Package className="w-6 h-6 text-sky-400/80" />
        </div>
        <h3 className="text-sm font-semibold text-slate-200">No downloads here yet</h3>
        <p className="text-xs text-slate-400 mt-1 max-w-sm">
          Paste any direct HTTP/HTTPS, HLS, or YouTube link to start downloading with FluxDM.
        </p>
        <button
          onClick={onOpenAdd}
          className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Download URL
        </button>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex-1 overflow-y-auto overflow-x-hidden min-w-0">
      <table className="w-full table-fixed text-left border-collapse">
        <colgroup>
          {activeCols.map((c) => (
            <col key={c.key} style={{ width: `${weights[c.key]}%` }} />
          ))}
        </colgroup>
        <thead className="sticky top-0 z-10 bg-[#10151f] border-b border-[#1f293b] text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          <tr>
            {activeCols.map((col, idx) => {
              const isLast = idx === activeCols.length - 1;
              const isDragging = draggingKey === col.key;
              return (
                <th
                  key={col.key}
                  className={`relative py-1.5 select-none whitespace-nowrap overflow-hidden text-ellipsis ${
                    idx === 0
                      ? "pl-3 pr-2"
                      : isLast
                        ? "pl-2 pr-3"
                        : col.key === "eta"
                          ? "px-1.5"
                          : "px-2"
                  } ${col.align === "right" ? "text-right" : "text-left"}`}
                >
                  <span className="truncate">{col.label}</span>
                  {!isLast && (
                    <div
                      onMouseDown={(e) => startResize(e, idx)}
                      onDoubleClick={resetWeights}
                      title="Drag to resize column · Double-click to reset widths"
                      className={`absolute top-0 right-0 bottom-0 w-1.5 cursor-col-resize z-20 transition-colors ${
                        isDragging
                          ? "bg-sky-400/80"
                          : "hover:bg-sky-400/40 bg-transparent border-r border-[#1f293b]"
                      }`}
                    />
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#171f2e] text-[12px]">
          {downloads.map((d) => (
            <DownloadRow
              key={d.id}
              d={d}
              selected={d.id === selectedId}
              showEta={showEta}
              onSelect={onSelect}
              onPause={onPause}
              onResume={onResume}
              onDelete={onDelete}
              onOpenFile={onOpenFile}
              onShowInFolder={onShowInFolder}
              onRefreshUrl={onRefreshUrl}
              onContextMenu={handleRowContextMenu}
            />
          ))}
        </tbody>
      </table>

      {contextMenu && (
        <div
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-56 rounded-lg bg-[#121926] border border-[#26334a] shadow-2xl py-1 text-xs text-slate-200 select-none"
        >
          {contextMenu.item.status === "completed" ? (
            <button
              onClick={() => {
                onOpenFile(contextMenu.item.fullPath);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2.5 hover:bg-[#1e293d] text-left cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
              Open file
            </button>
          ) : contextMenu.item.status === "downloading" ||
            contextMenu.item.status === "probing" ||
            contextMenu.item.status === "queued" ? (
            <button
              onClick={() => {
                onPause(contextMenu.item.id);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2.5 hover:bg-[#1e293d] text-left cursor-pointer"
            >
              <Pause className="w-3.5 h-3.5 text-amber-400" />
              Pause download
            </button>
          ) : (
            <button
              onClick={() => {
                onResume(contextMenu.item.id);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2.5 hover:bg-[#1e293d] text-left cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 text-sky-400" />
              Resume download
            </button>
          )}

          {contextMenu.item.status !== "completed" && (
            <button
              onClick={() => {
                onRefreshUrl(contextMenu.item);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2.5 hover:bg-sky-500/15 text-sky-300 text-left cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh download link…
            </button>
          )}

          <button
            onClick={() => {
              onShowInFolder(contextMenu.item.fullPath);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2.5 hover:bg-[#1e293d] text-left cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
            Show in folder
          </button>

          <div className="my-1 border-t border-[#1f2a3d]" />

          <button
            onClick={() => {
              void navigator.clipboard.writeText(contextMenu.item.url).catch(() => {});
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2.5 hover:bg-[#1e293d] text-left cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5 text-slate-400" />
            Copy URL
          </button>
          <button
            onClick={() => {
              onRestart(contextMenu.item.id);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2.5 hover:bg-[#1e293d] text-left cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
            Restart from beginning
          </button>

          <div className="my-1 border-t border-[#1f2a3d]" />

          <button
            onClick={() => {
              onDelete(contextMenu.item);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2.5 hover:bg-red-500/15 text-red-400 text-left cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete…
          </button>
        </div>
      )}
    </div>
  );
}
