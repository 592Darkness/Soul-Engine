import React from 'react';
import { Sparkles, X } from 'lucide-react';
import type { Soul } from '../types/soul';
import { PortraitStudioPanel } from './PortraitStudioPanel';

export const AvatarStudioModal: React.FC<{
  open: boolean;
  soul: Soul | null;
  onUpdateSoulPatch: (soulId: string, patch: Partial<Soul>) => void;
  onClose: () => void;
}> = ({ open, soul, onUpdateSoulPatch, onClose }) => {
  if (!open || !soul) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Portrait Studio"
      className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-2xl max-h-[90dvh] rounded-t-3xl sm:rounded-2xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#16161B] dark:text-[#F2F2F5] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-4 border-b border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#121217] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#D94A56]/12 dark:bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold">
                Profile Portrait &amp; Visuals · {soul.name}
              </h2>
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                Upload photos, pick starter presets, or generate free AI portraits
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Portrait Studio"
            className="p-2 rounded-xl text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          <PortraitStudioPanel
            soul={soul}
            onUpdateSoulPatch={onUpdateSoulPatch}
            compact
          />
        </div>

        <div className="px-5 py-3.5 border-t border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#0E0E11] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

export const PortraitStudio = AvatarStudioModal;
export default AvatarStudioModal;
