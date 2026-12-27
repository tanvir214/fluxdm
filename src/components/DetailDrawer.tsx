import {
  Copy,
  ExternalLink,
  FolderOpen,
  Link2,
  RefreshCw,
  RotateCcw,
  X,
  Check,
  AlertTriangle,
} from "lucide-react";
import { useState } from "react";
import type { DownloadItem } from "../types";
import { formatBytes, formatRelativeDate, formatSpeed } from "../format";
import { SegmentVisualizer } from "./SegmentVisualizer";

interface Props {
  item: DownloadItem;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  onShowInFolder: (path: string) => void;
  onRestart: (id: string) => void;
  onOpenRefreshUrl: (item: DownloadItem) => void;
}

export function DetailDrawer({
  item,
  onClose,
  onOpenFile,
  onShowInFolder,
  onRestart,
  onOpenRefreshUrl,
}: Props) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(item.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="h-56 shrink-0 bg-[#0e131d] border-t border-[#1f293b] flex flex-col">
      <div className="flex items-center justify-between px-4 py-2 border-b border-[#1a2232] bg-[#101622] gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden">
          <span className="shrink-0 text-xs font-semibold uppercase tracking-wider text-sky-400">
            Inspector
          </span>
          <span className="text-xs text-slate-300 truncate font-medium min-w-0" title={item.fileName}>
            {item.fileName}
          </span>
          <span className="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-[#182132] text-slate-400 border border-[#233047]">
            {item.isYtdlp ? "Video Site (yt-dlp)" : item.isHls ? "HLS Stream" : item.acceptRanges ? "Multi-segment Resumable" : "Single-stream"}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {item.status === "completed" && (
            <button
              onClick={() => onOpenFile(item.fullPath)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 border border-emerald-500/30 cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" /> Open File
            </button>
          )}
          <button
            onClick={() => onShowInFolder(item.fullPath)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#182132] text-slate-300 hover:bg-[#222f46] border border-[#26344c] cursor-pointer"
          >
            <FolderOpen className="w-3 h-3" /> Folder
          </button>
          {item.status !== "completed" && (
            <button
              onClick={() => onOpenRefreshUrl(item)}
              title="Replace expired download link without losing downloaded data"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 border border-sky-500/30 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" /> Refresh URL
            </button>
          )}
          <button
            onClick={() => onRestart(item.id)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#182132] text-slate-300 hover:bg-[#222f46] border border-[#26344c] cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Restart
          </button>
          <button
            onClick={onClose}
            className="p-1 rounded text-slate-400 hover:text-slate-200 hover:bg-[#1e293d] cursor-pointer ml-1"
            title="Close inspector"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-4 grid grid-cols-12 gap-4">
        <div className="col-span-7 flex flex-col gap-2.5 min-w-0">
          {item.errorMessage && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-md bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="break-all">{item.errorMessage}</span>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
              <span>
                Dynamic Segment Map ({item.segments.length || (item.status === "completed" ? 1 : 0)}{" "}
                segment{item.segments.length === 1 ? "" : "s"})
              </span>
              <span className="flex items-center gap-3">
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" /> Done
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-sky-400" /> Active
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-slate-600" /> Remaining
                </span>
              </span>
            </div>
            <SegmentVisualizer segments={item.segments} totalSize={item.totalSize} />
          </div>

          <div className="border border-[#1d2738] rounded-md overflow-hidden bg-[#0b0f17] max-h-24 overflow-y-auto">
            {item.segments.length === 0 ? (
              <div className="px-3 py-2 text-xs text-slate-500">
                No active segments recorded yet.
              </div>
            ) : (
              <table className="w-full text-[11px] tabular-nums">
                <thead className="bg-[#121926] text-slate-400 border-b border-[#1d2738]">
                  <tr>
                    <th className="py-1 px-2 text-left">#</th>
                    <th className="py-1 px-2 text-left">Range</th>
                    <th className="py-1 px-2 text-right">Downloaded</th>
                    <th className="py-1 px-2 text-right">Speed</th>
                    <th className="py-1 px-2 text-right">State</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#172030]">
                  {item.segments.map((seg) => {
                    const len = Math.max(0, seg.end + 1 - seg.start);
                    const done = Math.min(len, Math.max(0, seg.current - seg.start));
                    return (
                      <tr key={seg.id} className="text-slate-300">
                        <td className="py-1 px-2 text-slate-500">{seg.id + 1}</td>
                        <td className="py-1 px-2">
                          {formatBytes(seg.start)} – {formatBytes(seg.end)}
                        </td>
                        <td className="py-1 px-2 text-right">
                          {formatBytes(done)} / {formatBytes(len)}
                        </td>
                        <td className="py-1 px-2 text-right text-sky-300">
                          {seg.speed > 0 ? formatSpeed(seg.speed) : "—"}
                        </td>
                        <td className="py-1 px-2 text-right capitalize text-slate-400">
                          {seg.state}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div className="col-span-5 text-xs space-y-2 min-w-0 overflow-hidden">
          <div className="flex items-start gap-2 min-w-0">
            <span className="text-slate-500 w-16 shrink-0 flex items-center gap-1">
              <Link2 className="w-3 h-3" /> URL
            </span>
            <span className="text-slate-300 truncate flex-1 min-w-0" title={item.url}>
              {item.url}
            </span>
            <button
              onClick={handleCopy}
              className="p-1 rounded hover:bg-[#1e293d] text-slate-400 hover:text-sky-300 cursor-pointer shrink-0"
              title="Copy URL"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
          <div className="flex gap-2 min-w-0">
            <span className="text-slate-500 w-16 shrink-0">Save To</span>
            <span className="text-slate-300 truncate flex-1 min-w-0" title={item.fullPath}>
              {item.fullPath}
            </span>
          </div>
          <div className="flex gap-2">
            <span className="text-slate-500 w-16 shrink-0">Category</span>
            <span className="text-slate-300">{item.category}</span>
          </div>
          <div className="flex gap-2">
            <span className="text-slate-500 w-16 shrink-0">Created</span>
            <span className="text-slate-300">{formatRelativeDate(item.createdAt)}</span>
          </div>
          {item.etag && (
            <div className="flex gap-2">
              <span className="text-slate-500 w-16 shrink-0">ETag</span>
              <span className="text-slate-400 truncate font-mono text-[11px]">{item.etag}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
