import React from 'react';
import type { JournalEntry, MemoryItem, Soul } from '../types/soul';
import { SoulCreationStudioModal } from './soulStudio/SoulCreationStudioModal';

interface SoulEditorModalProps {
  initialSoul: Soul | null;
  journals: JournalEntry[];
  memories: MemoryItem[];
  onSave: (soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }) => void;
  onDelete?: (soulId: string) => void;
  onInspectRawContext?: (draftSoul: Soul) => void;
  onClose: () => void;
}

export const SoulEditorModal: React.FC<SoulEditorModalProps> = (props) => {
  return <SoulCreationStudioModal {...props} />;
};
