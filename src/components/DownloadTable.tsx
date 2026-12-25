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
  onOpenAdd: () => void;
}

function categoryIcon(category: string) {
  switch (category) {
    case "Compressed":
      return <Archive className="w-4 h-4 text-amber-400" />;
    case "Documents":
      return <FileText className="w-4 h-4 text-sky-400" />;
    case "Music":
      return <Music className="w-4 h-4 text-purple-400" />;
    case "Programs":
      return <Package className="w-4 h-4 text-emerald-400" />;
    case "Video":
      return <Film className="w-4 h-4 text-rose-400" />;
    default:
      return <File className="w-4 h-4 text-slate-400" />;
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
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium capitalize border ${styles[status]}`}
    >
      {status}
    </span>
  );
}

export function DownloadTable({
  downloads,
  selectedId,
  onSelect,
  onPause,
  onResume,
  onDelete,
  onOpenFile,
  onShowInFolder,
  onOpenAdd,
}: Props) {
  if (downloads.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-16">
        <div className="w-14 h-14 rounded-2xl bg-[#141b27] border border-[#232d40] flex items-center justify-center mb-4">
          <Package className="w-7 h-7 text-sky-400/80" />
        </div>
        <h3 className="text-base font-semibold text-slate-200">No downloads here yet</h3>
        <p className="text-sm text-slate-400 mt-1 max-w-sm">
          Paste any direct HTTP/HTTPS link to download with dynamic multi-segment acceleration.
        </p>
        <button
          onClick={onOpenAdd}
          className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          Add Download URL
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto overflow-x-hidden min-w-0">
      <table className="w-full table-fixed text-left border-collapse">
        <thead className="sticky top-0 z-10 bg-[#10151f] border-b border-[#1f293b] text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          <tr>
            <th className="py-2.5 pl-4 pr-3 w-[36%]">File Name</th>
            <th className="py-2.5 px-3 w-[17%]">Progress</th>
            <th className="py-2.5 px-3 w-[13%]">Size</th>
            <th className="py-2.5 px-3 w-[9%]">Speed</th>
            <th className="py-2.5 px-3 w-[7%]">ETA</th>
            <th className="py-2.5 px-3 w-[9%]">Status</th>
            <th className="py-2.5 pl-2 pr-4 text-right w-[9%]">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#1a2232] text-[13px]">
          {downloads.map((d) => {
            const selected = d.id === selectedId;
            const pct = formatPercent(d.downloadedBytes, d.totalSize);
            const isActive = d.status === "downloading" || d.status === "probing";

            return (
              <tr
                key={d.id}
                onClick={() => onSelect(d.id)}
                onDoubleClick={() => {
                  if (d.status === "completed") onOpenFile(d.fullPath);
                }}
                className={`group transition-colors cursor-pointer ${
                  selected ? "bg-sky-500/10" : "hover:bg-[#141b28]"
                }`}
              >
                <td className="py-2.5 pl-4 pr-3 overflow-hidden">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 shrink-0 rounded-lg bg-[#161e2d] border border-[#232d40] flex items-center justify-center">
                      {categoryIcon(d.category)}
                    </div>
                    <div className="min-w-0 flex-1 overflow-hidden">
                      <p
                        className="font-medium text-slate-100 truncate"
                        title={d.fileName}
                      >
                        {d.fileName}
                      </p>
                      <p
                        className="text-[11px] text-slate-500 flex items-center gap-1.5 min-w-0 overflow-hidden"
                        title={d.url}
                      >
                        {d.isYtdlp && (
                          <span className="shrink-0 px-1 py-0 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[9px] font-bold">
                            YT
                          </span>
                        )}
                        {d.isHls && (
                          <span className="shrink-0 px-1 py-0 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[9px] font-bold">
                            HLS
                          </span>
                        )}
                        <span className="truncate min-w-0">{extractHost(d.url)}</span>
                        {d.acceptRanges && d.status !== "completed" && !d.isHls && !d.isYtdlp && (
                          <span className="shrink-0 text-sky-500/80 tabular-nums">
                            · {isActive ? d.activeConnections : d.segments.length || 1}/{d.maxConnections}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                </td>

                <td className="py-2.5 px-3">
                  <div className="space-y-1">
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
                    <div className="flex justify-between text-[11px] text-slate-400 tabular-nums">
                      <span>
                        {d.status === "completed"
                          ? "100%"
                          : d.totalSize
                            ? `${pct.toFixed(1)}%`
                            : "Streaming..."}
                      </span>
                      {d.acceptRanges && d.segments.length > 1 && (
                        <span className="text-slate-500">{d.segments.length} segs</span>
                      )}
                    </div>
                  </div>
                </td>

                <td className="py-2.5 px-3 text-slate-300 tabular-nums text-[12px]">
                  {d.totalSize ? (
                    <>
                      <span>{formatBytes(d.downloadedBytes)}</span>
                      <span className="text-slate-500"> / {formatBytes(d.totalSize)}</span>
                    </>
                  ) : (
                    <span>{formatBytes(d.downloadedBytes)}</span>
                  )}
                </td>

                <td className="py-2.5 px-3 tabular-nums text-[12px] text-sky-300 font-medium">
                  {isActive ? formatSpeed(d.speed) : <span className="text-slate-500">—</span>}
                </td>

                <td className="py-2.5 px-3 tabular-nums text-[12px] text-slate-400">
                  {isActive ? formatEta(d.etaSeconds) : "—"}
                </td>

                <td className="py-2.5 px-3">{statusBadge(d.status)}</td>

                <td
                  className="py-2.5 pl-2 pr-4 text-right"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="inline-flex items-center justify-end gap-1 opacity-80 group-hover:opacity-100">
                    {d.status === "completed" ? (
                      <>
                        <button
                          onClick={() => onOpenFile(d.fullPath)}
                          title="Open file"
                          className="p-1.5 rounded hover:bg-[#222d42] text-emerald-400 cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => onShowInFolder(d.fullPath)}
                          title="Show in folder"
                          className="p-1.5 rounded hover:bg-[#222d42] text-slate-300 cursor-pointer"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      </>
                    ) : isActive || d.status === "queued" ? (
                      <button
                        onClick={() => onPause(d.id)}
                        title="Pause"
                        className="p-1.5 rounded hover:bg-[#222d42] text-amber-400 cursor-pointer"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <button
                        onClick={() => onResume(d.id)}
                        title="Resume"
                        className="p-1.5 rounded hover:bg-[#222d42] text-sky-400 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => onDelete(d)}
                      title="Delete"
                      className="p-1.5 rounded hover:bg-red-500/15 text-slate-400 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
