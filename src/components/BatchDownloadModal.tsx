import { useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { CheckSquare, FolderOpen, Loader2, Square, X } from "lucide-react";
import type { AddDownloadRequest, AppSettings, BatchDownloadPayload } from "../types";
import { extractHost } from "../format";

interface Props {
  settings: AppSettings;
  payload: BatchDownloadPayload;
  onClose: () => void;
  onStartBatch: (requests: AddDownloadRequest[]) => Promise<void>;
}

const FILTER_CHIPS = [
  { key: "all", label: "All", exts: null },
  { key: "archives", label: "Archives", exts: ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso"] },
  { key: "video", label: "Video", exts: ["mp4", "mkv", "avi", "mov", "webm", "m4v", "m3u8"] },
  { key: "audio", label: "Audio", exts: ["mp3", "flac", "wav", "aac", "ogg", "m4a"] },
  { key: "docs", label: "Docs", exts: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "epub", "txt"] },
  { key: "programs", label: "Programs", exts: ["exe", "msi", "dmg", "deb", "rpm", "apk"] },
] as const;

function guessName(url: string, fallback?: string | null): string {
  if (fallback && fallback.trim()) return fallback.trim();
  try {
    const u = new URL(url);
    const segs = u.pathname.split("/").filter(Boolean);
    return decodeURIComponent(segs[segs.length - 1] || u.hostname);
  } catch {
    return url;
  }
}

function getExt(nameOrUrl: string): string {
  const clean = nameOrUrl.split("?")[0].split("#")[0];
  const last = clean.split(/[\\/]/).pop() || "";
  const dot = last.lastIndexOf(".");
  if (dot <= 0 || dot === last.length - 1) return "";
  return last.slice(dot + 1).toLowerCase();
}

export function BatchDownloadModal({ settings, payload, onClose, onStartBatch }: Props) {
  const normalized = useMemo(
    () =>
      payload.items.map((item, idx) => ({
        idx,
        url: item.url,
        fileName: guessName(item.url, item.fileName),
        referer: item.referer || payload.pageUrl || undefined,
        host: extractHost(item.url),
        ext: getExt(item.fileName || item.url),
      })),
    [payload],
  );

  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(normalized.map((i) => i.idx)),
  );
  const [chip, setChip] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [saveDir, setSaveDir] = useState(settings.defaultSaveDir);
  const [maxConns, setMaxConns] = useState(settings.defaultMaxConnections);
  const [busy, setBusy] = useState(false);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const activeChip = FILTER_CHIPS.find((c) => c.key === chip);
    return normalized.filter((item) => {
      if (activeChip?.exts) {
        if (!item.ext || !(activeChip.exts as readonly string[]).includes(item.ext)) {
          return false;
        }
      }
      if (q) {
        return item.fileName.toLowerCase().includes(q) || item.url.toLowerCase().includes(q);
      }
      return true;
    });
  }, [normalized, chip, search]);

  const toggleOne = (idx: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const selectVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const v of visible) next.add(v.idx);
      return next;
    });
  };

  const clearVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const v of visible) next.delete(v.idx);
      return next;
    });
  };

  const handleBrowse = async () => {
    try {
      const picked = await open({ directory: true, defaultPath: saveDir });
      if (typeof picked === "string" && picked) setSaveDir(picked);
    } catch {
      // cancelled
    }
  };

  const chosenItems = normalized.filter((i) => selected.has(i.idx));

  const submit = async (startImmediately: boolean) => {
    if (chosenItems.length === 0) return;
    setBusy(true);
    try {
      const requests: AddDownloadRequest[] = chosenItems.map((it) => ({
        url: it.url,
        fileName: it.fileName || undefined,
        saveDir: saveDir.trim() || undefined,
        maxConnections: maxConns,
        referer: it.referer,
        userAgent: payload.userAgent || undefined,
        cookies: payload.cookies || undefined,
        startImmediately,
      }));
      await onStartBatch(requests);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl max-h-[85vh] rounded-xl bg-[#111722] border border-[#253147] shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1f2a3d]">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-100">Download Selected Links</h2>
            <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[11px] font-medium tabular-nums">
              {chosenItems.length} / {normalized.length} selected
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#1e293d] text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 border-b border-[#1a2232] bg-[#0e131d] space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              {FILTER_CHIPS.map((c) => (
                <button
                  key={c.key}
                  onClick={() => setChip(c.key)}
                  className={`px-2 py-1 rounded text-[11px] border cursor-pointer ${
                    chip === c.key
                      ? "bg-sky-500/20 text-sky-300 border-sky-500/40 font-medium"
                      : "bg-[#161f2e] text-slate-400 border-[#233046] hover:text-slate-200"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={selectVisible}
                className="text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
              >
                Check all
              </button>
              <span className="text-slate-600">|</span>
              <button
                onClick={clearVisible}
                className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                Uncheck all
              </button>
            </div>
          </div>

          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter links by name or URL..."
            className="w-full px-3 py-1.5 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 placeholder:text-slate-600 text-xs"
          />
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#1a2232]">
          {visible.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No links match this filter.
            </div>
          ) : (
            visible.map((item) => {
              const checked = selected.has(item.idx);
              return (
                <div
                  key={item.idx}
                  onClick={() => toggleOne(item.idx)}
                  className={`flex items-center gap-3 px-5 py-2 cursor-pointer transition-colors ${
                    checked ? "bg-sky-500/8 hover:bg-sky-500/12" : "hover:bg-[#141b28]"
                  }`}
                >
                  {checked ? (
                    <CheckSquare className="w-4 h-4 text-sky-400 shrink-0" />
                  ) : (
                    <Square className="w-4 h-4 text-slate-500 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <p className="text-xs font-medium text-slate-100 truncate" title={item.fileName}>
                      {item.fileName}
                    </p>
                    <p className="text-[10px] text-slate-500 truncate" title={item.url}>
                      {item.host} · {item.url}
                    </p>
                  </div>
                  {item.ext && (
                    <span className="shrink-0 px-1.5 py-0.5 rounded bg-[#182132] text-slate-400 border border-[#243249] text-[10px] uppercase font-mono">
                      {item.ext}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="px-5 py-3 border-t border-[#1f2a3d] bg-[#0e131d] space-y-2.5 text-xs">
          <div className="grid grid-cols-12 gap-3 items-center">
            <div className="col-span-8 flex gap-2">
              <input
                type="text"
                value={saveDir}
                onChange={(e) => setSaveDir(e.target.value)}
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#26334a] text-slate-100"
              />
              <button
                type="button"
                onClick={() => void handleBrowse()}
                className="px-2.5 py-1.5 rounded-lg bg-[#192334] hover:bg-[#223047] border border-[#2b3952] text-slate-200 cursor-pointer shrink-0"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="col-span-4 flex items-center gap-2">
              <span className="text-slate-400 whitespace-nowrap">Conns: {maxConns}</span>
              <input
                type="range"
                min={1}
                max={16}
                value={maxConns}
                onChange={(e) => setMaxConns(Number(e.target.value))}
                className="w-full accent-sky-400"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-slate-300 hover:bg-[#1a2232] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || chosenItems.length === 0}
              onClick={() => void submit(false)}
              className="px-3.5 py-1.5 rounded-lg font-medium bg-[#1b2435] hover:bg-[#243148] text-slate-200 border border-[#2a3852] disabled:opacity-40 cursor-pointer"
            >
              Add Paused
            </button>
            <button
              type="button"
              disabled={busy || chosenItems.length === 0}
              onClick={() => void submit(true)}
              className="px-4 py-1.5 rounded-lg font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 disabled:opacity-40 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Download Selected ({chosenItems.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
