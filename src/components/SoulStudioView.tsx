import React, { Suspense, lazy, useState } from 'react';
import {
  ArrowLeft,
  Plus,
  Sparkles,
} from 'lucide-react';
import type { JournalEntry, MemoryItem, Soul, UserPersona } from '../types/soul';
import {
  createEmptySoulDraft,
  normalizeSoulDraft,
} from '../utils/soulCreationEngine';
import { DarkSuspenseFallback } from './DarkSuspenseFallback';

const ManualSoulEditor = lazy(() =>
  import('./soulStudio/ManualSoulEditor').then((m) => ({ default: m.ManualSoulEditor }))
);

export interface SoulStudioViewProps {
  souls: Soul[];
  activeSoul: Soul | null;
  journals: JournalEntry[];
  memories: MemoryItem[];
  personas?: UserPersona[];
  activePersona?: UserPersona;
  onSelectSoul: (soulId: string) => void;
  onSaveSoul: (soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }) => void;
  onDeleteSoul?: (soulId: string) => void;
  onInspectRawContext?: (draftSoul: Soul) => void;
  onSwitchToChat: () => void;
}

export const SoulStudioView: React.FC<SoulStudioViewProps> = ({
  souls,
  activeSoul,
  journals,
  memories,
  onSelectSoul,
  onSaveSoul,
  onDeleteSoul,
  onInspectRawContext,
  onSwitchToChat,
}) => {
  const [isCreatingNew, setIsCreatingNew] = useState(false);

  // Selected Soul for tuning
  const selectedSoul = isCreatingNew ? null : activeSoul || souls[0] || null;

  const handleStartNewSoul = () => {
    setIsCreatingNew(true);
  };

  const handleSelectExisting = (soulId: string) => {
    setIsCreatingNew(false);
    onSelectSoul(soulId);
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-[#F7F9FC] dark:bg-[#0E0E11] text-[#111318] dark:text-[#F2F2F5]">
      {/* Studio Header */}
      <div className="shrink-0 border-b border-[#E1E6F0] dark:border-[#272730] bg-white/95 dark:bg-[#16161B]/95 backdrop-blur px-3 sm:px-6 py-2.5 sm:py-3.5 space-y-2 sm:space-y-3">
        {/* Compact Single-Row Mobile Header */}
        <div className="flex sm:hidden items-center gap-1.5">
          <button
            type="button"
            onClick={onSwitchToChat}
            aria-label="Back to Chat"
            className="min-h-[38px] min-w-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] flex items-center justify-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-white shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <select
            value={isCreatingNew ? '__new__' : selectedSoul?.id || ''}
            onChange={(e) => {
              if (e.target.value === '__new__' || !e.target.value) {
                handleStartNewSoul();
              } else {
                handleSelectExisting(e.target.value);
              }
            }}
            aria-label="Select Soul to customize"
            className="flex-1 min-w-0 min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] px-2.5 text-xs font-semibold truncate"
          >
            {souls.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <option value="__new__">+ New Soul</option>
          </select>

          <button
            type="button"
            onClick={handleStartNewSoul}
            aria-label="Create new Soul"
            className="min-h-[38px] px-2.5 rounded-xl border border-dashed border-[#D94A56]/60 bg-[#D94A56]/10 text-[#D94A56] text-xs font-semibold flex items-center gap-1 shrink-0 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>

          <button
            type="submit"
            form="manual-soul-editor-form"
            className="min-h-[38px] px-3 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold shrink-0 whitespace-nowrap"
          >
            Save
          </button>
        </div>

        {/* Desktop Studio Header */}
        <div className="hidden sm:flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-lg font-bold tracking-tight text-[#111318] dark:text-[#F2F2F5] flex items-center gap-2">
                Soul Studio
                <span className="text-xs font-normal text-[#5F677A] dark:text-[#9898A6]">
                  Unified Creation &amp; Visuals
                </span>
              </h1>
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                Soul Editor, Voice &amp; Cadence Tuning, and 4-Angle Visual Anchors in one place
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {souls.length > 0 && (
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-[#5F677A] dark:text-[#9898A6] font-medium">
                  Tuning Soul:
                </span>
                <select
                  value={isCreatingNew ? '__new__' : selectedSoul?.id || ''}
                  onChange={(e) => {
                    if (e.target.value === '__new__') {
                      handleStartNewSoul();
                    } else {
                      handleSelectExisting(e.target.value);
                    }
                  }}
                  aria-label="Select Soul to customize"
                  className="min-h-[36px] rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] px-3 text-xs font-semibold"
                >
                  {souls.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} {s.tagline ? `— ${s.tagline.slice(0, 24)}` : ''}
                    </option>
                  ))}
                  <option value="__new__">+ Create New Soul…</option>
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={handleStartNewSoul}
              className="min-h-[36px] px-3 rounded-xl border border-dashed border-[#D94A56]/60 bg-[#D94A56]/10 text-[#D94A56] hover:bg-[#D94A56]/20 text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Soul</span>
            </button>

            <button
              type="button"
              onClick={onSwitchToChat}
              className="min-h-[36px] px-3.5 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <span>Back to Chat</span>
            </button>
          </div>
        </div>
      </div>

      {/* Soul Editor Content */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="h-full flex flex-col p-2.5 sm:p-5">
          <Suspense fallback={<DarkSuspenseFallback variant="panel" label="Loading Soul Editor…" />}>
            <ManualSoulEditor
              key={isCreatingNew ? 'new-soul-draft' : selectedSoul?.id || 'none'}
              embedded
              draft={
                isCreatingNew
                  ? createEmptySoulDraft()
                  : selectedSoul
                    ? normalizeSoulDraft({ ...selectedSoul })
                    : createEmptySoulDraft()
              }
              isEditingExisting={!isCreatingNew && Boolean(selectedSoul)}
              existingSoul={isCreatingNew ? null : selectedSoul}
              journals={journals}
              memories={memories}
              onSave={(draft) => {
                onSaveSoul(draft);
                setIsCreatingNew(false);
              }}
              onDelete={onDeleteSoul}
              onInspectRawContext={onInspectRawContext}
              onCancel={() => {
                if (isCreatingNew) {
                  setIsCreatingNew(false);
                } else {
                  onSwitchToChat();
                }
              }}
            />
          </Suspense>
        </div>
      </div>
    </div>
  );
};

export default SoulStudioView;
