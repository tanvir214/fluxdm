import { useState } from "react";
import { Trash2, X } from "lucide-react";
import type { DownloadItem } from "../types";

interface Props {
  item: DownloadItem;
  onClose: () => void;
  onConfirm: (deleteFile: boolean) => Promise<void>;
}

export function DeleteModal({ item, onClose, onConfirm }: Props) {
  const [deleteFile, setDeleteFile] = useState(false);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
      <div className="w-full max-w-sm rounded-xl bg-[#111722] border border-[#253147] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1f2a3d]">
          <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-red-400" />
            Remove Download
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#1e293d] text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 text-xs">
          <p className="text-slate-300 leading-relaxed">
            Remove <span className="font-semibold text-slate-100 break-all">{item.fileName}</span> from FluxDM?
          </p>
          <label className="flex items-center gap-2.5 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={deleteFile}
              onChange={(e) => setDeleteFile(e.target.checked)}
              className="accent-red-500 w-4 h-4"
            />
            Also delete downloaded file from disk
          </label>
        </div>

        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-[#1f2a3d] bg-[#0e131d]">
          <button
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-[#1a2232] cursor-pointer"
          >
            Cancel
          </button>
          <button
            onClick={() => {
              void onConfirm(deleteFile);
              onClose();
            }}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-red-500 hover:bg-red-400 text-white cursor-pointer"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}
