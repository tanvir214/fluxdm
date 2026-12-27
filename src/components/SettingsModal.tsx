import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Check, Copy, FolderOpen, RefreshCw, X } from "lucide-react";
import type { AppSettings } from "../types";
import { api } from "../api";

interface Props {
  settings: AppSettings;
  onClose: () => void;
  onSave: (next: AppSettings) => Promise<void>;
}

const SPEED_PRESETS = [
  { label: "Unlimited", bps: 0 },
  { label: "512 KB/s", bps: 512 * 1024 },
  { label: "1 MB/s", bps: 1024 * 1024 },
  { label: "5 MB/s", bps: 5 * 1024 * 1024 },
  { label: "10 MB/s", bps: 10 * 1024 * 1024 },
];

export function SettingsModal({ settings, onClose, onSave }: Props) {
  const [saveDir, setSaveDir] = useState(settings.defaultSaveDir);
  const [maxConns, setMaxConns] = useState(settings.defaultMaxConnections);
  const [maxConcurrent, setMaxConcurrent] = useState(settings.maxConcurrentDownloads);
  const [limitKbps, setLimitKbps] = useState(
    settings.speedLimitBytesPerSec > 0
      ? Math.round(settings.speedLimitBytesPerSec / 1024)
      : 0,
  );
  const [userAgent, setUserAgent] = useState(settings.defaultUserAgent);
  const [autoStartQueued, setAutoStartQueued] = useState(settings.autoStartQueued);
  const [showCompletePopup, setShowCompletePopup] = useState(
    settings.showCompletePopup ?? true,
  );
  const [bridgeEnabled, setBridgeEnabled] = useState(settings.browserBridgeEnabled);
  const [bridgePort, setBridgePort] = useState(settings.browserBridgePort);
  const [bridgeToken, setBridgeToken] = useState(settings.browserBridgeToken);
  const [ffmpegPath, setFfmpegPath] = useState(settings.ffmpegPath);
  const [detectedFfmpeg, setDetectedFfmpeg] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void api.detectFfmpeg().then(setDetectedFfmpeg).catch(() => setDetectedFfmpeg(null));
  }, []);

  const handleCopyToken = async () => {
    try {
      await navigator.clipboard.writeText(bridgeToken);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 1500);
    } catch {
      // ignore
    }
  };

  const handleRegenToken = async () => {
    try {
      const updated = await api.regenerateBridgeToken();
      setBridgeToken(updated.browserBridgeToken);
    } catch {
      // ignore
    }
  };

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

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        defaultSaveDir: saveDir.trim() || settings.defaultSaveDir,
        defaultMaxConnections: maxConns,
        maxConcurrentDownloads: maxConcurrent,
        speedLimitBytesPerSec: Math.max(0, limitKbps) * 1024,
        defaultUserAgent: userAgent.trim() || settings.defaultUserAgent,
        autoStartQueued,
        showCompletePopup,
        browserBridgeEnabled: bridgeEnabled,
        browserBridgePort: Number(bridgePort) || 47291,
        browserBridgeToken: bridgeToken,
        ffmpegPath: ffmpegPath.trim(),
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-xl bg-[#111722] border border-[#253147] shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1f2a3d]">
          <h2 className="text-sm font-semibold text-slate-100">Settings</h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#1e293d] text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs overflow-y-auto">
          <div>
            <label className="block font-medium text-slate-400 mb-1.5">Default Save Folder</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={saveDir}
                onChange={(e) => setSaveDir(e.target.value)}
                className="flex-1 px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100"
              />
              <button
                type="button"
                onClick={() => void handleBrowse()}
                className="px-2.5 py-2 rounded-lg bg-[#192334] hover:bg-[#223047] border border-[#2b3952] text-slate-200 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <div className="flex justify-between mb-1">
                <span className="text-slate-400 font-medium">Connections / file</span>
                <span className="text-sky-400 font-semibold tabular-nums">{maxConns}</span>
              </div>
              <input
                type="range"
                min={1}
                max={32}
                value={maxConns}
                onChange={(e) => setMaxConns(Number(e.target.value))}
                className="w-full accent-sky-400 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between mb-1">
                <span className="text-slate-400 font-medium">Concurrent files</span>
                <span className="text-sky-400 font-semibold tabular-nums">{maxConcurrent}</span>
              </div>
              <input
                type="range"
                min={1}
                max={16}
                value={maxConcurrent}
                onChange={(e) => setMaxConcurrent(Number(e.target.value))}
                className="w-full accent-sky-400 cursor-pointer"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium text-slate-400 mb-1.5">
              Global Speed Limit (KB/s, 0 = Unlimited)
            </label>
            <input
              type="number"
              min={0}
              step={64}
              value={limitKbps}
              onChange={(e) => setLimitKbps(Number(e.target.value) || 0)}
              className="w-full px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 tabular-nums"
            />
            <div className="flex flex-wrap gap-1.5 mt-2">
              {SPEED_PRESETS.map((p) => {
                const kbps = Math.round(p.bps / 1024);
                const active = limitKbps === kbps;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => setLimitKbps(kbps)}
                    className={`px-2 py-1 rounded text-[11px] border cursor-pointer ${
                      active
                        ? "bg-sky-500/20 text-sky-300 border-sky-500/40"
                        : "bg-[#172030] text-slate-400 border-[#25324a] hover:text-slate-200"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block font-medium text-slate-400 mb-1.5">Default User-Agent</label>
            <input
              type="text"
              value={userAgent}
              onChange={(e) => setUserAgent(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100"
            />
          </div>

          <label className="flex items-center gap-2.5 cursor-pointer text-slate-300">
            <input
              type="checkbox"
              checked={autoStartQueued}
              onChange={(e) => setAutoStartQueued(e.target.checked)}
              className="accent-sky-400 w-4 h-4 rounded"
            />
            Automatically start next queued download when a slot opens
          </label>

          <label className="flex items-center gap-2.5 cursor-pointer text-slate-300">
            <input
              type="checkbox"
              checked={showCompletePopup}
              onChange={(e) => setShowCompletePopup(e.target.checked)}
              className="accent-sky-400 w-4 h-4 rounded"
            />
            Show "Download Complete" popup when a download finishes
          </label>

          <div className="pt-3 border-t border-[#1f2a3d] space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">Browser Extension Bridge</span>
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bridgeEnabled}
                  onChange={(e) => setBridgeEnabled(e.target.checked)}
                  className="accent-sky-400 w-3.5 h-3.5"
                />
                Enabled
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-slate-400 mb-1">Port</label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={bridgePort}
                  onChange={(e) => setBridgePort(Number(e.target.value) || 47291)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100 tabular-nums"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-slate-400 mb-1">Pairing Token</label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={bridgeToken}
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#0b0f17] border border-[#26334a] text-slate-300 font-mono text-[10px]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopyToken()}
                    title="Copy token"
                    className="px-2 rounded-lg bg-[#192334] hover:bg-[#223047] border border-[#2b3952] text-slate-200 cursor-pointer"
                  >
                    {copiedToken ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRegenToken()}
                    title="Regenerate token"
                    className="px-2 rounded-lg bg-[#192334] hover:bg-[#223047] border border-[#2b3952] text-slate-200 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
            <p className="text-[11px] text-slate-500">
              Load the <code className="text-slate-300">extension/</code> folder in Chrome/Edge → Developer Mode → Load unpacked. The extension auto-pairs with FluxDM automatically—manual token copying is optional.
            </p>
          </div>

          <div className="pt-3 border-t border-[#1f2a3d] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">FFmpeg (HLS .m3u8 muxing)</span>
              <span className={detectedFfmpeg ? "text-emerald-400 text-[11px]" : "text-amber-400 text-[11px]"}>
                {detectedFfmpeg ? "Detected" : "Not found in PATH"}
              </span>
            </div>
            <input
              type="text"
              value={ffmpegPath}
              onChange={(e) => setFfmpegPath(e.target.value)}
              placeholder="Leave blank to use ffmpeg from PATH"
              className="w-full px-3 py-1.5 rounded-lg bg-[#0b0f17] border border-[#26334a] focus:border-sky-500 focus:outline-none text-slate-100"
            />
          </div>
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
            disabled={saving}
            onClick={() => void handleSave()}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 disabled:opacity-50 cursor-pointer"
          >
            Save Settings
          </button>
        </div>
      </div>
    </div>
  );
}
