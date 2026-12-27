import { CheckCircle2, ExternalLink, FolderOpen, X } from "lucide-react";
import type { DownloadItem } from "../types";
import { formatBytes } from "../format";

interface Props {
  item: DownloadItem;
  queueRemaining?: number;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  onShowInFolder: (path: string) => void;
}

export function DownloadCompleteModal({
  item,
  queueRemaining = 0,
  onClose,
  onOpenFile,
  onShowInFolder,
}: Props) {
  const size = item.totalSize ?? item.downloadedBytes;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-xl bg-[#111722] border border-[#253147] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1f2a3d]">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-100">Download Complete</h2>
            {queueRemaining > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-medium">
                +{queueRemaining} more
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#1e293d] text-slate-400 hover:text-slate-200 cursor-pointer"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <div className="p-3 rounded-lg bg-[#0b0f17] border border-[#1f293b] space-y-1.5">
            <p className="text-sm font-semibold text-slate-100 truncate" title={item.fileName}>
              {item.fileName}
            </p>
            <div className="flex items-center gap-2 text-[11px] text-slate-400 tabular-nums">
              <span className="text-emerald-400 font-medium">{formatBytes(size)}</span>
              <span>·</span>
              <span>{item.category}</span>
            </div>
          </div>

          <div className="flex gap-2 min-w-0">
            <span className="text-slate-500 w-16 shrink-0">Saved to</span>
            <span className="text-slate-300 truncate flex-1 min-w-0" title={item.fullPath}>
              {item.fullPath}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-[#1f2a3d] bg-[#0e131d]">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:bg-[#1a2232] cursor-pointer"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => {
              onShowInFolder(item.fullPath);
              onClose();
            }}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[#1b2435] hover:bg-[#243148] text-slate-200 border border-[#2a3852] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Open Folder
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => {
              onOpenFile(item.fullPath);
              onClose();
            }}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Open File
          </button>
        </div>
      </div>
    </div>
  );
}
