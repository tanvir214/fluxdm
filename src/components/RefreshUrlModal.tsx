import { useState } from "react";
import { ChevronDown, ChevronRight, ClipboardPaste, Loader2, RefreshCw, ShieldCheck, X } from "lucide-react";
import type { DownloadItem } from "../types";
import { formatBytes, formatPercent } from "../format";

interface Props {
  item: DownloadItem;
  onClose: () => void;
  onConfirm: (
    newUrl: string,
    referer?: string,
    userAgent?: string,
    resumeNow?: boolean,
  ) => Promise<void>;
}

export function RefreshUrlModal({ item, onClose, onConfirm }: Props) {
  const [newUrl, setNewUrl] = useState(item.url);
  const [referer, setReferer] = useState(item.referer ?? "");
  const [userAgent, setUserAgent] = useState(item.userAgent ?? "");
  const [resumeNow, setResumeNow] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isActive = item.status === "downloading" || item.status === "probing";
  const pct = item.totalSize ? formatPercent(item.downloadedBytes, item.totalSize) : null;

  const handlePaste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) {
        setNewUrl(text);
        setError(null);
      }
    } catch {
      setError("Could not read clipboard. Paste directly into the URL field.");
    }
  };

  const handleSubmit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(
        newUrl.trim(),
        referer.trim() || undefined,
        userAgent.trim() || undefined,
        resumeNow,
      );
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
            Refresh Download Link
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#1e293d] text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-lg bg-emerald-500/8 border border-emerald-500/25 text-slate-300 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              Replace an expired or broken link for{" "}
              <span className="text-slate-100 font-medium break-all">{item.fileName}</span>.
              All{" "}
              <span className="text-emerald-400 font-semibold">
                {formatBytes(item.downloadedBytes)}
                {pct !== null ? ` (${pct.toFixed(0)}%)` : ""}
              </span>{" "}
              already downloaded will be kept safely.
              {isActive && (
                <span className="block mt-1 text-amber-300/90">
                  The active download will be paused safely before updating.
                </span>
              )}
            </div>
          </div>

          <div>
            <label className="block text-slate-400 font-medium mb-1">New Download URL</label>
            <div className="flex items-center gap-1.5">
              <input
                type="url"
                autoFocus
                placeholder="https://..."
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !busy && newUrl.trim()) {
                    void handleSubmit();
                  }
                }}
                className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100"
              />
              <button
                type="button"
                onClick={() => void handlePaste()}
                title="Paste link from clipboard"
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-[#182132] hover:bg-[#222f46] border border-[#26344c] text-slate-300 cursor-pointer"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Paste
              </button>
            </div>
          </div>

          <label className="flex items-center gap-2 text-slate-300 cursor-pointer select-none pt-0.5">
            <input
              type="checkbox"
              checked={resumeNow}
              onChange={(e) => setResumeNow(e.target.checked)}
              className="rounded border-[#2a3852] bg-[#0b0f17] text-sky-500 focus:ring-sky-500/40"
            />
            <span>Resume download immediately after verifying link</span>
          </label>

          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              {showAdvanced ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
              Advanced headers (Optional)
            </button>

            {showAdvanced && (
              <div className="mt-2.5 space-y-2.5 pl-1">
                <div>
                  <label className="block text-slate-400 font-medium mb-1">Referer</label>
                  <input
                    type="text"
                    value={referer}
                    onChange={(e) => setReferer(e.target.value)}
                    placeholder="Optional referer URL"
                    className="w-full px-3 py-1.5 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100"
                  />
                </div>

                <div>
                  <label className="block text-slate-400 font-medium mb-1">User-Agent</label>
                  <input
                    type="text"
                    value={userAgent}
                    onChange={(e) => setUserAgent(e.target.value)}
                    placeholder="Optional custom User-Agent"
                    className="w-full px-3 py-1.5 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100"
                  />
                </div>
              </div>
            )}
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
            {resumeNow ? "Update & Resume" : "Update Link"}
          </button>
        </div>
      </div>
    </div>
  );
}
