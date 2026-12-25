import { useState } from "react";
import { Loader2, RefreshCw, X } from "lucide-react";
import type { DownloadItem } from "../types";
import { formatBytes } from "../format";

interface Props {
  item: DownloadItem;
  onClose: () => void;
  onConfirm: (newUrl: string, referer?: string, userAgent?: string) => Promise<void>;
}

export function RefreshUrlModal({ item, onClose, onConfirm }: Props) {
  const [newUrl, setNewUrl] = useState(item.url);
  const [referer, setReferer] = useState(item.referer ?? "");
  const [userAgent, setUserAgent] = useState(item.userAgent ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(newUrl.trim(), referer.trim() || undefined, userAgent.trim() || undefined);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-xl bg-[#111722] border border-[#253147] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1f2a3d]">
          <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <RefreshCw className="w-4 h-4 text-sky-400" />
            Refresh Download URL
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#1e293d] text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <p className="text-slate-400 leading-relaxed">
            Replace an expired link for <span className="text-slate-200 font-medium">{item.fileName}</span>.
            All <span className="text-emerald-400 font-medium">{formatBytes(item.downloadedBytes)}</span>{" "}
            already downloaded will be kept.
          </p>

          <div>
            <label className="block text-slate-400 font-medium mb-1">New URL</label>
            <input
              type="url"
              autoFocus
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100"
            />
          </div>

          <div>
            <label className="block text-slate-400 font-medium mb-1">Referer (Optional)</label>
            <input
              type="text"
              value={referer}
              onChange={(e) => setReferer(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100"
            />
          </div>

          <div>
            <label className="block text-slate-400 font-medium mb-1">User-Agent (Optional)</label>
            <input
              type="text"
              value={userAgent}
              onChange={(e) => setUserAgent(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100"
            />
          </div>

          {error && (
            <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300">
              {error}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-[#1f2a3d] bg-[#0e131d]">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-[#1a2232] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !newUrl.trim()}
            onClick={() => void handleSubmit()}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Update & Resume
          </button>
        </div>
      </div>
    </div>
  );
}
