import type { SegmentRecord } from "../types";
import { formatBytes, formatSpeed } from "../format";

interface Props {
  segments: SegmentRecord[];
  totalSize: number | null;
  compact?: boolean;
}

export function SegmentVisualizer({ segments, totalSize, compact = false }: Props) {
  if (!totalSize || totalSize <= 0 || segments.length === 0) {
    return (
      <div
        className={`w-full rounded-sm bg-[#1a2232] overflow-hidden border border-[#243045] ${
          compact ? "h-1.5" : "h-5"
        }`}
      />
    );
  }

  return (
    <div
      className={`relative w-full rounded-sm bg-[#121824] overflow-hidden border border-[#243045] ${
        compact ? "h-1.5" : "h-5"
      }`}
      title={compact ? `${segments.length} segment(s)` : undefined}
    >
      {segments.map((seg) => {
        const len = Math.max(0, seg.end + 1 - seg.start);
        const doneLen = Math.min(len, Math.max(0, seg.current - seg.start));
        const leftPct = (seg.start / totalSize) * 100;
        const widthPct = Math.max(0.25, (len / totalSize) * 100);
        const fillPct = len > 0 ? (doneLen / len) * 100 : 0;

        const barColor =
          seg.state === "done"
            ? "bg-emerald-500"
            : seg.state === "failed"
              ? "bg-red-500"
              : seg.state === "active"
                ? "bg-sky-400"
                : "bg-sky-600/70";

        return (
          <div
            key={seg.id}
            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
            className="absolute top-0 bottom-0 border-r border-[#0b0e14]/80 last:border-r-0 overflow-hidden"
            title={
              compact
                ? undefined
                : `Segment #${seg.id + 1} · ${formatBytes(seg.start)}–${formatBytes(seg.end)} · ${fillPct.toFixed(1)}% · ${seg.state.toUpperCase()}${seg.speed > 0 ? ` (${formatSpeed(seg.speed)})` : ""}`
            }
          >
            <div
              style={{ width: `${fillPct}%` }}
              className={`h-full transition-[width] duration-200 ${barColor} ${
                !compact && seg.state === "active" ? "shadow-[0_0_8px_rgba(56,189,248,0.65)]" : ""
              }`}
            />
          </div>
        );
      })}
    </div>
  );
}
