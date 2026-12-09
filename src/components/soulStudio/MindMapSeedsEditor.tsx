import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { MindMapState } from '../../types/soul';
import { HelpTip } from '../HelpTip';

interface MindMapSeedsEditorProps {
  mindMap: MindMapState;
  onChange: (next: MindMapState) => void;
}

interface ArrayLayerConfig {
  key: 'coreBeliefs' | 'activeGoals' | 'openThreads' | 'learnedFacts';
  label: string;
  helpTitle: string;
  helpBody: string;
  placeholder: string;
}

const ARRAY_LAYERS: ArrayLayerConfig[] = [
  {
    key: 'coreBeliefs',
    label: 'Core Beliefs & Anchor Values',
    helpTitle: 'Core Beliefs Anchor Nodes',
    helpBody:
      'Foundational convictions that persist across conversations and guide how this Soul judges choices and loyalty.',
    placeholder: 'e.g. Loyalty is proven by action, not hype',
  },
  {
    key: 'activeGoals',
    label: 'Active Goals & Current Pursuits',
    helpTitle: 'Active Goals',
    helpBody:
      'What this Soul is actively building, protecting, or working toward in their own life and alongside you.',
    placeholder: 'e.g. Finish mastering the midnight EP',
  },
  {
    key: 'openThreads',
    label: 'Open Threads & Unresolved Hooks',
    helpTitle: 'Open Threads',
    helpBody:
      'Ongoing topics or unresolved questions this Soul naturally follows up on over future conversations.',
    placeholder: 'e.g. Whether you finally took a day off',
  },
  {
    key: 'learnedFacts',
    label: 'Initial Seeded Facts',
    helpTitle: 'Learned Facts Seeds',
    helpBody:
      'Concrete anchors about their daily habits, routines, or shared history pre-loaded into the Mind Map.',
    placeholder: 'e.g. Runs on black espresso past midnight',
  },
];

export const MindMapSeedsEditor: React.FC<MindMapSeedsEditorProps> = ({ mindMap, onChange }) => {
  const [draftInputs, setDraftInputs] = useState<Record<string, string>>({});

  const addItem = (key: ArrayLayerConfig['key']) => {
    const val = (draftInputs[key] || '').trim();
    if (!val) return;
    const current = mindMap[key] || [];
    if (current.some((item) => item.toLowerCase() === val.toLowerCase())) {
      setDraftInputs((p) => ({ ...p, [key]: '' }));
      return;
    }
    onChange({
      ...mindMap,
      [key]: [...current, val],
      lastUpdatedAt: Date.now(),
    });
    setDraftInputs((p) => ({ ...p, [key]: '' }));
  };

  const removeItem = (key: ArrayLayerConfig['key'], index: number) => {
    onChange({
      ...mindMap,
      [key]: (mindMap[key] || []).filter((_, idx) => idx !== index),
      lastUpdatedAt: Date.now(),
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <label htmlFor="mm-emotional-trajectory" className="text-xs font-medium text-[#111318] dark:text-[#E4E4EC]">
              Initial Emotional Trajectory
            </label>
            <HelpTip
              title="Emotional Trajectory"
              body="Describes the starting emotional current this Soul enters conversations with before future sessions shift it."
            />
          </div>
          <input
            id="mm-emotional-trajectory"
            type="text"
            value={mindMap.emotionalTrajectory}
            onChange={(e) =>
              onChange({
                ...mindMap,
                emotionalTrajectory: e.target.value,
                lastUpdatedAt: Date.now(),
              })
            }
            placeholder="e.g. Focused, slightly guarded, quietly attentive"
            className="w-full min-h-[40px] rounded-xl border border-[#D9E0EC] bg-white text-[#111318] placeholder:text-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] px-3 text-xs dark:text-[#F4F4F5] dark:placeholder:text-[#52525B] focus:outline-none focus:border-[#D94A56]"
          />
        </div>

        <div>
          <div className="flex items-center gap-1.5 mb-1">
            <label htmlFor="mm-relationship-dynamic" className="text-xs font-medium text-[#111318] dark:text-[#E4E4EC]">
              Initial Relationship Dynamic
            </label>
            <HelpTip
              title="Relationship Dynamic Node"
              body="Captures the relational balance between the Soul and user inside the Cumulative Mind Map."
            />
          </div>
          <input
            id="mm-relationship-dynamic"
            type="text"
            value={mindMap.relationshipDynamic}
            onChange={(e) =>
              onChange({
                ...mindMap,
                relationshipDynamic: e.target.value,
                lastUpdatedAt: Date.now(),
              })
            }
            placeholder="e.g. Equal-footing midnight confidant and co-pilot"
            className="w-full min-h-[40px] rounded-xl border border-[#D9E0EC] bg-white text-[#111318] placeholder:text-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] px-3 text-xs dark:text-[#F4F4F5] dark:placeholder:text-[#52525B] focus:outline-none focus:border-[#D94A56]"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {ARRAY_LAYERS.map((layer) => {
          const items = mindMap[layer.key] || [];
          return (
            <div
              key={layer.key}
              className="rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#27272F] dark:bg-[#111114] p-3 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-xs font-semibold text-[#111318] dark:text-[#F4F4F5] truncate">
                    {layer.label}
                  </span>
                  <HelpTip title={layer.helpTitle} body={layer.helpBody} />
                </div>
                <span className="text-[11px] font-mono tabular-nums text-[#5F677A] dark:text-[#71717A] shrink-0">
                  {items.length}
                </span>
              </div>

              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={draftInputs[layer.key] || ''}
                  onChange={(e) =>
                    setDraftInputs((p) => ({ ...p, [layer.key]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addItem(layer.key);
                    }
                  }}
                  placeholder={layer.placeholder}
                  aria-label={`Add to ${layer.label}`}
                  className="flex-1 min-w-0 min-h-[36px] rounded-lg border border-[#D9E0EC] bg-white text-[#111318] placeholder:text-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] px-2.5 text-xs dark:text-[#F4F4F5] dark:placeholder:text-[#52525B] focus:outline-none focus:border-[#D94A56]"
                />
                <button
                  type="button"
                  onClick={() => addItem(layer.key)}
                  aria-label={`Add ${layer.label} node`}
                  className="min-h-[36px] px-2.5 rounded-lg border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#27272F] dark:bg-[#18181B] hover:border-[#D94A56] text-xs font-medium dark:text-[#E4E4EC] flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
              </div>

              {items.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {items.map((item, idx) => (
                    <span
                      key={`${layer.key}-${idx}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#E1E6F0] bg-white text-[#3B4252] dark:border-[#27272F] dark:bg-[#09090B] px-2.5 py-1 text-[11px] dark:text-[#D4D4D8]"
                    >
                      <span className="max-w-[220px] truncate">{item}</span>
                      <button
                        type="button"
                        onClick={() => removeItem(layer.key, idx)}
                        aria-label={`Remove ${item}`}
                        className="text-[#5F677A] hover:text-[#111318] dark:text-[#71717A] dark:hover:text-white"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
