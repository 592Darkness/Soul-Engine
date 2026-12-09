import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { GroupRoom, Soul } from '../types/soul';
import { HelpTip } from './HelpTip';
import { SoulAvatar } from './SoulAvatar';

interface GroupCreateModalProps {
  souls: Soul[];
  onCreate: (room: Omit<GroupRoom, 'id' | 'messages' | 'updatedAt'>) => void;
  onClose: () => void;
}

export const GroupCreateModal: React.FC<GroupCreateModalProps> = ({
  souls,
  onCreate,
  onClose,
}) => {
  const [title, setTitle] = useState('');
  const [backstory, setBackstory] = useState('');
  const [directive, setDirective] = useState(
    'Keep texts casual, witty, and concise like a real WhatsApp group chat.'
  );
  const [scenario, setScenario] = useState('');
  const [turnMode, setTurnMode] = useState<'auto' | 'round-robin' | 'manual'>('auto');
  const [focusSoulId, setFocusSoulId] = useState<string>('');
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    souls.slice(0, Math.min(2, souls.length)).map((s) => s.id)
  );

  const toggleSoul = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || selectedIds.length === 0) return;
    onCreate({
      title: title.trim(),
      soulIds: selectedIds,
      backstory: backstory.trim() || 'A shared group thread among friends.',
      directive: directive.trim(),
      scenario: scenario.trim() || 'Catching up over text.',
      turnMode,
      focusSoulId: focusSoulId && selectedIds.includes(focusSoulId) ? focusSoulId : null,
    });
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Create Group Chat"
      className="fixed inset-0 z-50 pt-safe bg-slate-900/45 dark:bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-lg max-h-full sm:max-h-[92dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] border border-[#E1E6F0] dark:border-[#272730] p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <h2 className="font-display text-lg font-semibold">New Multi-Soul Group Chat</h2>
            <HelpTip
              title="Autonomous Group Orchestration"
              body="Souls organically jump in when relevant or @mentioned, with a strict 3-message consecutive turn cap per Soul until you chime in."
            />
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close group room creator"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-white/5"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label htmlFor="group-title" className="block text-xs font-medium mb-1">
              Group Name *
            </label>
            <input
              id="group-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Weekend Plans Chat"
              className="w-full min-h-[42px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-sm"
            />
          </div>

          <div>
            <label htmlFor="group-backstory" className="block text-xs font-medium mb-1">
              Group Backstory
            </label>
            <textarea
              id="group-backstory"
              rows={2}
              value={backstory}
              onChange={(e) => setBackstory(e.target.value)}
              placeholder="How do these Souls know each other?"
              className="w-full rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] p-2.5 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="group-directive" className="block text-xs font-medium mb-1">
                Group Directive
              </label>
              <input
                id="group-directive"
                type="text"
                value={directive}
                onChange={(e) => setDirective(e.target.value)}
                className="w-full min-h-[40px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
              />
            </div>
            <div>
              <label htmlFor="group-turn-mode" className="block text-xs font-medium mb-1">
                Turn Control
              </label>
              <select
                id="group-turn-mode"
                value={turnMode}
                onChange={(e) =>
                  setTurnMode(e.target.value as 'auto' | 'round-robin' | 'manual')
                }
                className="w-full min-h-[40px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
              >
                <option value="auto">Smart Auto-Orchestrator</option>
                <option value="round-robin">Round-Robin Rotation</option>
                <option value="manual">Manual Cue Only</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="group-scenario" className="block text-xs font-medium mb-1">
              Shared Context / Topic
            </label>
            <input
              id="group-scenario"
              type="text"
              value={scenario}
              onChange={(e) => setScenario(e.target.value)}
              placeholder="What are you all texting about right now?"
              className="w-full min-h-[40px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
            />
          </div>

          <div>
            <span className="block text-xs font-medium mb-1.5">
              Select Souls ({selectedIds.length} selected)
            </span>
            {souls.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#E1E6F0] dark:border-[#272730] p-4 text-center text-xs text-[#5F677A] dark:text-[#9898A6]">
                Create at least one Soul in Guided Soul Studio before starting a group chat.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto">
                {souls.map((s) => {
                  const active = selectedIds.includes(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => toggleSoul(s.id)}
                      className={`p-2 rounded-xl border flex items-center gap-2.5 text-left transition-colors ${
                        active
                          ? 'border-[#D94A56] bg-[#D94A56]/10'
                          : 'border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11]'
                      }`}
                    >
                      <SoulAvatar name={s.name} src={s.avatarUrl} size="xs" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{s.name}</div>
                        <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate">
                          {s.tagline}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <label htmlFor="group-focus" className="block text-xs font-medium mb-1">
              Focus Mode (Optional — Spotlight One Soul First)
            </label>
            <select
              id="group-focus"
              value={focusSoulId}
              onChange={(e) => setFocusSoulId(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
            >
              <option value="">None (Balanced Group)</option>
              {souls
                .filter((s) => selectedIds.includes(s.id))
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    Focus on {s.name}
                  </option>
                ))}
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl text-xs font-medium border border-[#E1E6F0] bg-[#F4F6FB] hover:bg-slate-900/5 dark:bg-transparent dark:border-[#272730] dark:hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!title.trim() || selectedIds.length === 0}
              className="px-5 py-2.5 rounded-xl text-xs font-semibold bg-[#D94A56] hover:bg-[#C33B47] text-white disabled:opacity-40"
            >
              Create Group
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
