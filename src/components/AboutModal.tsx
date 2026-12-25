import { Cpu, Download, Globe, Layers, X, Zap } from "lucide-react";

interface Props {
  onClose: () => void;
}

const FEATURES = [
  {
    icon: <Download className="w-3.5 h-3.5 text-sky-400" />,
    title: "Dynamic Multi-Segment",
    desc: "Splits byte ranges on the fly across parallel connections with pause/resume.",
  },
  {
    icon: <Layers className="w-3.5 h-3.5 text-emerald-400" />,
    title: "HLS & YouTube Support",
    desc: "Lossless FFmpeg MP4 muxing and yt-dlp quality picker with file sizes.",
  },
  {
    icon: <Globe className="w-3.5 h-3.5 text-indigo-400" />,
    title: "Browser Integration",
    desc: "Auto-paired extension with IDM-style confirm dialog & batch link grab.",
  },
  {
    icon: <Cpu className="w-3.5 h-3.5 text-amber-400" />,
    title: "Lightweight & Native",
    desc: "Tiny ~6 MB portable Windows binary with SQLite crash-safe persistence.",
  },
];

const STACK = ["Rust", "Tauri v2", "React", "TypeScript", "SQLite", "FFmpeg", "yt-dlp"];

export function AboutModal({ onClose }: Props) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-xl bg-[#111722] border border-[#253147] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1f2a3d]">
          <h2 className="text-sm font-semibold text-slate-100">About FluxDM</h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#1e293d] text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {/* App Brand */}
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 shrink-0 rounded-xl bg-gradient-to-br from-sky-400 to-blue-600 flex items-center justify-center shadow-[0_0_20px_rgba(56,189,248,0.35)]">
              <Zap className="w-6 h-6 text-slate-950 fill-slate-950" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-slate-100 tracking-tight">FluxDM</h3>
                <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[10px] font-semibold tabular-nums">
                  v0.6.1
                </span>
              </div>
              <p className="text-slate-400 mt-0.5">
                Fast, lightweight multi-segment download manager for Windows.
              </p>
            </div>
          </div>

          {/* Software Summary */}
          <p className="text-slate-300 leading-relaxed">
            FluxDM accelerates file downloads by dynamically splitting HTTP byte ranges across
            multiple connections, saving progress safely in SQLite for reliable pause and resume,
            and pairing directly with your browser to capture links, playlists, and videos.
          </p>

          {/* Feature Highlights */}
          <div className="grid grid-cols-2 gap-2">
            {FEATURES.map((f) => (
              <div
                key={f.title}
                className="p-2.5 rounded-lg bg-[#0b0f17] border border-[#1f293b] space-y-1"
              >
                <div className="flex items-center gap-1.5 font-semibold text-slate-200 text-[11px]">
                  {f.icon}
                  <span>{f.title}</span>
                </div>
                <p className="text-[10.5px] text-slate-400 leading-snug">{f.desc}</p>
              </div>
            ))}
          </div>

          {/* Tech Stack */}
          <div className="flex flex-wrap gap-1.5">
            {STACK.map((tech) => (
              <span
                key={tech}
                className="px-2 py-0.5 rounded-full bg-[#172030] border border-[#24324a] text-slate-300 text-[10px] font-medium"
              >
                {tech}
              </span>
            ))}
          </div>

          {/* Developer / About Me */}
          <div className="pt-3 border-t border-[#1f2a3d] flex items-center justify-between">
            <div>
              <p className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                Created by
              </p>
              <p className="text-sm font-semibold text-slate-100 mt-0.5">Tanvir</p>
            </div>
            <span className="text-[10px] text-slate-500">FluxDM Desktop</span>
          </div>
        </div>

        <div className="flex justify-end px-5 py-3 border-t border-[#1f2a3d] bg-[#0e131d]">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
