import React, { Suspense, lazy, useState } from 'react';
import type { JournalEntry, MemoryItem, Soul } from '../../types/soul';
import {
  createEmptySoulDraft,
  normalizeSoulDraft,
  type SoulDraft,
} from '../../utils/soulCreationEngine';
import { DarkSuspenseFallback } from '../DarkSuspenseFallback';

const ManualSoulEditor = lazy(() =>
  import('./ManualSoulEditor').then((m) => ({ default: m.ManualSoulEditor }))
);

export interface SoulCreationStudioModalProps {
  initialSoul: Soul | null;
  journals: JournalEntry[];
  memories: MemoryItem[];
  onSave: (soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }) => void;
  onDelete?: (soulId: string) => void;
  onInspectRawContext?: (draftSoul: Soul) => void;
  onClose: () => void;
}

export const SoulCreationStudioModal: React.FC<SoulCreationStudioModalProps> = ({
  initialSoul,
  journals,
  memories,
  onSave,
  onDelete,
  onInspectRawContext,
  onClose,
}) => {
  const isEditingExisting = Boolean(initialSoul);
  const [manualDraft] = useState<SoulDraft>(() =>
    initialSoul ? normalizeSoulDraft({ ...initialSoul }) : createEmptySoulDraft()
  );

  const handleFinalSave = (savedDraft: SoulDraft) => {
    onSave(savedDraft);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isEditingExisting ? `Edit ${initialSoul?.name}` : 'Manual Soul Studio'}
      className="fixed inset-0 z-50 pt-safe bg-slate-900/45 dark:bg-black/80 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-6xl h-full sm:h-[90dvh] max-h-full rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#09090B] border border-[#E1E6F0] dark:border-[#27272F] flex flex-col overflow-hidden shadow-2xl text-[#111318] dark:text-[#F4F4F5]">
        <Suspense fallback={<DarkSuspenseFallback variant="panel" label="Loading Soul Studio…" />}>
          <ManualSoulEditor
            draft={manualDraft}
            isEditingExisting={isEditingExisting}
            existingSoul={initialSoul}
            journals={journals}
            memories={memories}
            onSave={handleFinalSave}
            onDelete={onDelete}
            onInspectRawContext={onInspectRawContext}
            onCancel={onClose}
          />
        </Suspense>
      </div>
    </div>
  );
};
