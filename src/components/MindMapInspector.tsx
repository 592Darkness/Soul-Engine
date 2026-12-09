import React, { useState } from 'react';
import {
  Brain,
  Clock,
  Compass,
  HeartHandshake,
  History,
  MessageSquareDashed,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type { MindMapState } from '../types/soul';
import { ConfirmModal } from './ConfirmModal';
import { HelpTip } from './HelpTip';

interface MindMapInspectorProps {
  soulName: string;
  mindMap: MindMapState;
  isConsolidating?: boolean;
  onConsolidateNow?: () => void;
  onResetMindMap: () => void;
}

export const MindMapInspector: React.FC<MindMapInspectorProps> = ({
  soulName,
  mindMap,
  isConsolidating = false,
  onConsolidateNow,
  onResetMindMap,
}) => {
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  const layers = [
    {
      key: 'coreBeliefs',
      title: 'Core Beliefs & Identity Anchors',
      icon: Brain,
      accent: 'text-rose-600 dark:text-rose-400',
      items: mindMap.coreBeliefs,
      emptyText: 'Values and worldview anchors accumulate as conversations deepen.',
    },
    {
      key: 'emotionalTrajectory',
      title: 'Emotional Trajectory & Mood',
      icon: Sparkles,
      accent: 'text-amber-600 dark:text-amber-300',
      text: mindMap.emotionalTrajectory,
      emptyText: 'No emotional trajectory recorded yet.',
    },
    {
      key: 'activeGoals',
      title: 'Active Goals & Priorities',
      icon: Compass,
      accent: 'text-emerald-600 dark:text-emerald-400',
      items: mindMap.activeGoals,
      emptyText: 'Shared goals and personal priorities appear here automatically.',
    },
    {
      key: 'relationshipDynamic',
      title: 'Relationship Dynamic & Trust',
      icon: HeartHandshake,
      accent: 'text-pink-600 dark:text-pink-400',
      text: mindMap.relationshipDynamic,
      emptyText: 'Rapport and trust level evolve with each exchange.',
    },
    {
      key: 'openThreads',
      title: 'Open Threads & Unresolved Topics',
      icon: MessageSquareDashed,
      accent: 'text-sky-600 dark:text-sky-400',
      items: mindMap.openThreads,
      emptyText: 'Pending follow-ups and cliffhangers are tracked automatically.',
    },
    {
      key: 'learnedFacts',
      title: 'Learned Facts & Context',
      icon: Clock,
      accent: 'text-violet-600 dark:text-violet-300',
      items: mindMap.learnedFacts,
      emptyText: 'Concrete facts learned about you accumulate here without wiping older ones.',
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]">
            6-Layer Mind Map
          </h4>
          <HelpTip
            title="Cumulative 6-Layer Mind Map"
            body={`${soulName}'s Mind Map grows cumulatively after chats—adding new beliefs, goals, open threads, and facts without erasing earlier insights.`}
          />
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onConsolidateNow && (
            <button
              type="button"
              onClick={onConsolidateNow}
              disabled={isConsolidating}
              className="min-h-[30px] rounded-lg border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-transparent px-2 text-[11px] font-medium whitespace-nowrap shrink-0 hover:bg-slate-900/5 dark:hover:bg-white/5 flex items-center gap-1 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 shrink-0 ${isConsolidating ? 'animate-spin' : ''}`} />
              <span>{isConsolidating ? 'Updating...' : 'Deepen Now'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfirmResetOpen(true)}
            aria-label={`Reset ${soulName} Mind Map`}
            className="min-h-[30px] rounded-lg border border-red-200 dark:border-red-500/25 px-2 text-[11px] font-medium whitespace-nowrap shrink-0 text-red-600 dark:text-red-400 hover:bg-red-500/10 flex items-center gap-1"
          >
            <RotateCcw className="h-3 w-3 shrink-0" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      <div className="space-y-2.5">
        {layers.map((layer) => {
          const Icon = layer.icon;
          return (
            <div
              key={layer.key}
              className="rounded-xl border border-[#E1E6F0] dark:border-[#282832] bg-white dark:bg-[#17171D] p-3"
            >
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Icon className={`h-3.5 w-3.5 ${layer.accent}`} />
                <span>{layer.title}</span>
              </div>

              {layer.items ? (
                layer.items.length > 0 ? (
                  <ul className="mt-2 space-y-1 text-xs text-[#3B4252] dark:text-[#D0D0DB]">
                    {layer.items.map((item, idx) => (
                      <li key={`${layer.key}-${idx}`} className="flex items-start gap-2">
                        <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-current opacity-60" />
                        <span className="leading-relaxed">{item}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1.5 text-[11px] text-[#5F677A] dark:text-[#7A7A88]">{layer.emptyText}</p>
                )
              ) : layer.text ? (
                <p className="mt-1.5 text-xs leading-relaxed text-[#3B4252] dark:text-[#D0D0DB]">
                  {layer.text}
                </p>
              ) : (
                <p className="mt-1.5 text-[11px] text-[#5F677A] dark:text-[#7A7A88]">{layer.emptyText}</p>
              )}
            </div>
          );
        })}
      </div>

      <div className="rounded-xl border border-[#E1E6F0] dark:border-[#282832] bg-white dark:bg-[#141419] p-3">
        <div className="flex items-center justify-between text-xs font-semibold">
          <span className="flex items-center gap-1.5">
            <History className="h-3.5 w-3.5 text-[#5F677A] dark:text-[#9898A6]" />
            Mind Evolution Log
          </span>
          <span className="text-[11px] font-normal text-[#5F677A] dark:text-[#7A7A88]">
            Updated {new Date(mindMap.lastUpdatedAt).toLocaleDateString()}
          </span>
        </div>

        {mindMap.evolutionLog.length === 0 ? (
          <p className="mt-2 text-[11px] text-[#5F677A] dark:text-[#7A7A88]">
            No automated mind updates logged yet. Chat with {soulName} or tap Deepen Now.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {mindMap.evolutionLog.slice(0, 8).map((entry) => (
              <li
                key={entry.id}
                className="border-l-2 border-[#D94A56]/50 pl-2.5 text-[11px] leading-snug"
              >
                <div className="text-[#111318] dark:text-[#E5E5ED]">{entry.summary}</div>
                <div className="mt-0.5 text-[10px] text-[#5F677A] dark:text-[#7A7A88]">
                  {new Date(entry.timestamp).toLocaleString([], {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}{' '}
                  · {entry.layersChanged.join(', ')}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmModal
        open={confirmResetOpen}
        title={`Reset ${soulName}'s Mind Map?`}
        description="This clears all 6 evolved Mind Map layers and the evolution log for this Soul while keeping your chat messages intact."
        confirmLabel="Reset Mind Map"
        onConfirm={() => {
          setConfirmResetOpen(false);
          onResetMindMap();
        }}
        onCancel={() => setConfirmResetOpen(false)}
      />
    </div>
  );
};
