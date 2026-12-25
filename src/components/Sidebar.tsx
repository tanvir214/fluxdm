import {
  Archive,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Film,
  FolderOpen,
  Layers,
  Music,
  Package,
  PauseCircle,
  AlertCircle,
} from "lucide-react";
import type { DownloadItem, FilterKey } from "../types";

interface Props {
  downloads: DownloadItem[];
  activeFilter: FilterKey;
  onSelectFilter: (filter: FilterKey) => void;
}

export function Sidebar({ downloads, activeFilter, onSelectFilter }: Props) {
  const count = (fn: (d: DownloadItem) => boolean) => downloads.filter(fn).length;

  const categories: { key: FilterKey; label: string; icon: React.ReactNode; total: number }[] = [
    {
      key: "all",
      label: "All Downloads",
      icon: <Layers className="w-4 h-4" />,
      total: downloads.length,
    },
    {
      key: "cat:Compressed",
      label: "Compressed",
      icon: <Archive className="w-4 h-4" />,
      total: count((d) => d.category === "Compressed"),
    },
    {
      key: "cat:Documents",
      label: "Documents",
      icon: <FileText className="w-4 h-4" />,
      total: count((d) => d.category === "Documents"),
    },
    {
      key: "cat:Music",
      label: "Music",
      icon: <Music className="w-4 h-4" />,
      total: count((d) => d.category === "Music"),
    },
    {
      key: "cat:Programs",
      label: "Programs",
      icon: <Package className="w-4 h-4" />,
      total: count((d) => d.category === "Programs"),
    },
    {
      key: "cat:Video",
      label: "Video",
      icon: <Film className="w-4 h-4" />,
      total: count((d) => d.category === "Video"),
    },
    {
      key: "cat:Other",
      label: "Other",
      icon: <FolderOpen className="w-4 h-4" />,
      total: count((d) => d.category === "Other"),
    },
  ];

  const statuses: { key: FilterKey; label: string; icon: React.ReactNode; total: number; dot?: string }[] = [
    {
      key: "status:downloading",
      label: "Downloading",
      icon: <Download className="w-4 h-4 text-sky-400" />,
      total: count((d) => d.status === "downloading" || d.status === "probing"),
    },
    {
      key: "status:queued",
      label: "Queued",
      icon: <Clock className="w-4 h-4 text-indigo-400" />,
      total: count((d) => d.status === "queued"),
    },
    {
      key: "status:paused",
      label: "Paused",
      icon: <PauseCircle className="w-4 h-4 text-amber-400" />,
      total: count((d) => d.status === "paused"),
    },
    {
      key: "status:completed",
      label: "Completed",
      icon: <CheckCircle2 className="w-4 h-4 text-emerald-400" />,
      total: count((d) => d.status === "completed"),
    },
    {
      key: "status:failed",
      label: "Failed",
      icon: <AlertCircle className="w-4 h-4 text-red-400" />,
      total: count((d) => d.status === "failed"),
    },
  ];

  const renderItem = (entry: { key: FilterKey; label: string; icon: React.ReactNode; total: number }) => {
    const active = activeFilter === entry.key;
    return (
      <button
        key={entry.key}
        onClick={() => onSelectFilter(entry.key)}
        className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
          active
            ? "bg-sky-500/15 text-sky-300 font-medium border border-sky-500/25"
            : "text-slate-300 hover:bg-[#1a2232] border border-transparent"
        }`}
      >
        <span className="flex items-center gap-2.5 truncate">
          <span className={active ? "text-sky-400" : "text-slate-400"}>{entry.icon}</span>
          <span className="truncate">{entry.label}</span>
        </span>
        {entry.total > 0 && (
          <span
            className={`text-[11px] tabular-nums px-1.5 py-0.5 rounded-full ${
              active ? "bg-sky-500/20 text-sky-200" : "bg-[#1c2536] text-slate-400"
            }`}
          >
            {entry.total}
          </span>
        )}
      </button>
    );
  };

  return (
    <aside className="w-52 shrink-0 bg-[#10151f] border-r border-[#1f293b] flex flex-col p-2.5 gap-4 overflow-y-auto">
      <div>
        <p className="px-2.5 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
          Categories
        </p>
        <div className="space-y-0.5">{categories.map(renderItem)}</div>
      </div>

      <div>
        <p className="px-2.5 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
          Status & Queue
        </p>
        <div className="space-y-0.5">{statuses.map(renderItem)}</div>
      </div>
    </aside>
  );
}
