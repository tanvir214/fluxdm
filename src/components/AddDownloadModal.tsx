import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Loader2,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import type { AddDownloadRequest, AppSettings, ProbeResult } from "../types";
import { api } from "../api";
import { CATEGORIES, formatBytes } from "../format";

interface Props {
  settings: AppSettings;
  initialRequest?: AddDownloadRequest | null;
  queueRemaining?: number;
  onClose: () => void;
  onSubmit: (req: AddDownloadRequest) => Promise<void>;
}

export function AddDownloadModal({
  settings,
  initialRequest = null,
  queueRemaining = 0,
  onClose,
  onSubmit,
}: Props) {
  const [url, setUrl] = useState(initialRequest?.url ?? "");
  const [fileName, setFileName] = useState(initialRequest?.fileName ?? "");
  const [saveDir, setSaveDir] = useState(initialRequest?.saveDir || settings.defaultSaveDir);
  const [category, setCategory] = useState(initialRequest?.category || "Auto");
  const [maxConnections, setMaxConnections] = useState(
    initialRequest?.maxConnections ?? settings.defaultMaxConnections,
  );
  const [referer, setReferer] = useState(initialRequest?.referer ?? "");
  const [userAgent, setUserAgent] = useState(initialRequest?.userAgent ?? "");
  const [cookies, setCookies] = useState(initialRequest?.cookies ?? "");
  const [selectedVariantUrl, setSelectedVariantUrl] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runProbe = async (targetUrl: string) => {
    const trimmed = targetUrl.trim();
    if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) return;
    setProbing(true);
    setProbeError(null);
    try {
      const res = await api.probeUrl(
        trimmed,
        referer || undefined,
        userAgent || undefined,
        cookies || undefined,
      );
      setProbe(res);
      setFileName((prev) => prev.trim() || res.fileName);
      setCategory((prev) => (prev === "Auto" ? res.category : prev));
      if (res.isHls && res.hlsVariants.length > 0) {
        setSelectedVariantUrl(res.hlsVariants[0].url);
      } else {
        setSelectedVariantUrl("");
      }
    } catch (err) {
      setProbe(null);
      setProbeError(String(err));
    } finally {
      setProbing(false);
    }
  };

  // Auto-probe immediately for browser-intercepted links, or debounced when typing/pasting.
  useEffect(() => {
    const trimmed = url.trim();
    if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
      setProbe(null);
      setProbeError(null);
      return;
    }
    const delay = initialRequest && trimmed === initialRequest.url.trim() ? 0 : 550;
    const timer = setTimeout(() => {
      void runProbe(trimmed);
    }, delay);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  const handleBrowse = async () => {
    try {
      const selected = await open({ directory: true, defaultPath: saveDir });
      if (typeof selected === "string" && selected) {
        setSaveDir(selected);
      }
    } catch {
      // cancelled
    }
  };

  const handleAdd = async (startImmediately: boolean) => {
    const trimmed = url.trim();
    if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
      setError("Please enter a valid http:// or https:// URL.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        url: selectedVariantUrl || trimmed,
        fileName: fileName.trim() || undefined,
        saveDir: saveDir.trim() || undefined,
        category: category === "Auto" ? undefined : category,
        maxConnections,
        referer: referer.trim() || undefined,
        userAgent: userAgent.trim() || undefined,
        cookies: cookies.trim() || undefined,
        isHls: Boolean(initialRequest?.isHls) || probe?.isHls || false,
        startImmediately,
      });
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-xl bg-[#111722] border border-[#253147] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1f2a3d]">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-sm font-semibold text-slate-100">
              {initialRequest ? "Download File Info" : "Add New Download"}
            </h2>
            {initialRequest && (
              <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[10px] font-medium">
                From Browser{queueRemaining > 0 ? ` (+${queueRemaining} waiting)` : ""}
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#1e293d] text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm">
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1.5">Download URL</label>
            <div className="flex gap-2">
              <input
                type="url"
                autoFocus
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/file.zip"
                className="flex-1 px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 placeholder:text-slate-600 text-xs"
              />
              <button
                type="button"
                onClick={() => void runProbe(url)}
                disabled={probing || !url.trim()}
                className="px-3 py-2 rounded-lg bg-[#192334] hover:bg-[#223047] border border-[#2b3952] text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {probing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                Probe
              </button>
            </div>
            {probe && (
              <div className="mt-2 space-y-2">
                <div className="flex items-center gap-2 text-[11px] px-2.5 py-1.5 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-emerald-300">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  {probe.isHls ? (
                    <>
                      <span className="font-semibold text-sky-300">HLS Stream (.m3u8)</span>
                      <span className="text-emerald-400/60">·</span>
                      <span>
                        {probe.hlsVariants.length > 0
                          ? `${probe.hlsVariants.length} quality option(s) · FFmpeg MP4 mux`
                          : "Direct media playlist · FFmpeg MP4 mux"}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="font-medium">{formatBytes(probe.totalSize)}</span>
                      <span className="text-emerald-400/60">·</span>
                      <span>
                        {probe.acceptRanges ? "Resumable (Multi-segment)" : "Single-stream only"}
                      </span>
                    </>
                  )}
                </div>

                {probe.isHls && probe.hlsVariants.length > 0 && (
                  <div>
                    <label className="block text-[11px] font-medium text-slate-400 mb-1">
                      Stream Quality
                    </label>
                    <select
                      value={selectedVariantUrl}
                      onChange={(e) => setSelectedVariantUrl(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-sky-500/40 focus:border-sky-400 focus:outline-none text-slate-100 text-xs"
                    >
                      {probe.hlsVariants.map((v) => (
                        <option key={v.url} value={v.url}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}
            {probeError && (
              <p className="mt-1.5 text-[11px] text-amber-400/90">
                Probe note: {probeError} (you can still try adding it)
              </p>
            )}
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block text-xs font-medium text-slate-400 mb-1.5">File Name</label>
              <input
                type="text"
                value={fileName}
                onChange={(e) => setFileName(e.target.value)}
                placeholder="Auto-detected from server"
                className="w-full px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 placeholder:text-slate-600 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 text-xs"
              >
                <option value="Auto">Auto</option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1.5">Save Folder</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={saveDir}
                onChange={(e) => setSaveDir(e.target.value)}
                className="flex-1 px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 text-xs"
              />
              <button
                type="button"
                onClick={() => void handleBrowse()}
                className="px-3 py-2 rounded-lg bg-[#192334] hover:bg-[#223047] border border-[#2b3952] text-slate-200 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Browse
              </button>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="text-slate-400 font-medium">Max Parallel Connections</span>
              <span className="text-sky-400 font-semibold tabular-nums">{maxConnections}</span>
            </div>
            <input
              type="range"
              min={1}
              max={16}
              value={maxConnections}
              onChange={(e) => setMaxConnections(Number(e.target.value))}
              className="w-full accent-sky-400 cursor-pointer"
            />
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              {showAdvanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              Custom Headers (Optional)
            </button>
            {showAdvanced && (
              <div className="mt-2.5 grid grid-cols-1 gap-2.5 p-3 rounded-lg bg-[#0b0f17] border border-[#1f293b]">
                <input
                  type="text"
                  value={referer}
                  onChange={(e) => setReferer(e.target.value)}
                  placeholder="Referer (e.g. https://example.com/)"
                  className="w-full px-2.5 py-1.5 rounded bg-[#121926] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 placeholder:text-slate-600 text-xs"
                />
                <input
                  type="text"
                  value={userAgent}
                  onChange={(e) => setUserAgent(e.target.value)}
                  placeholder="Custom User-Agent (optional)"
                  className="w-full px-2.5 py-1.5 rounded bg-[#121926] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 placeholder:text-slate-600 text-xs"
                />
                <input
                  type="text"
                  value={cookies}
                  onChange={(e) => setCookies(e.target.value)}
                  placeholder="Cookies (optional, e.g. session=abc; token=xyz)"
                  className="w-full px-2.5 py-1.5 rounded bg-[#121926] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 placeholder:text-slate-600 text-xs"
                />
              </div>
            )}
          </div>

          {error && (
            <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-xs">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-[#1f2a3d] bg-[#0e131d]">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:bg-[#1a2232] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleAdd(false)}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[#1b2435] hover:bg-[#243148] text-slate-200 border border-[#2a3852] disabled:opacity-50 cursor-pointer"
          >
            {initialRequest ? "Download Later" : "Add Paused"}
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleAdd(true)}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Start Download
          </button>
        </div>
      </div>
    </div>
  );
}
