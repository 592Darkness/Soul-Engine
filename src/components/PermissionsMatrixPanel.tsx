import React from 'react';
import { Code2, Eye, Lock, ShieldCheck, ShieldOff } from 'lucide-react';
import type { ServicePermissionLevel, SoulServicePermissions } from '../types/soul';
import {
  CONTEXT_SOURCE_META,
  type ContextSourceKey,
} from '../utils/liveContextCompiler';

interface PermissionsMatrixPanelProps {
  soulName: string;
  permissions: SoulServicePermissions;
  onChange: (key: ContextSourceKey, level: ServicePermissionLevel) => void;
  onBatchChange?: (updates: Partial<Record<ContextSourceKey, ServicePermissionLevel>>) => void;
  onInspectRawContext?: () => void;
  compact?: boolean;
}

const LEVELS: Array<{
  value: ServicePermissionLevel;
  label: string;
  shortLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'off', label: 'Off', shortLabel: 'Off', Icon: ShieldOff },
  { value: 'read', label: 'Read Context', shortLabel: 'Read', Icon: Eye },
  { value: 'propose_actions', label: 'Full Workspace', shortLabel: 'Full Workspace', Icon: ShieldCheck },
];

export const PermissionsMatrixPanel: React.FC<PermissionsMatrixPanelProps> = ({
  soulName,
  permissions,
  onChange,
  onBatchChange,
  onInspectRawContext,
  compact = false,
}) => {
  const googleSources = CONTEXT_SOURCE_META.filter((m) => m.group === 'google');
  const personalSources = CONTEXT_SOURCE_META.filter((m) => m.group === 'personal');

  const isAllFull =
    permissions.gmail === 'propose_actions' &&
    permissions.calendar === 'propose_actions' &&
    permissions.tasks === 'propose_actions';
  const isAllRead =
    permissions.gmail === 'read' &&
    permissions.calendar === 'read' &&
    permissions.tasks === 'read';
  const isAllOff =
    (permissions.gmail || 'off') === 'off' &&
    (permissions.calendar || 'off') === 'off' &&
    (permissions.tasks || 'off') === 'off';

  const applyWorkspacePreset = (level: ServicePermissionLevel) => {
    const updates: Partial<Record<ContextSourceKey, ServicePermissionLevel>> = {
      gmail: level,
      calendar: level,
      tasks: level,
    };
    if (onBatchChange) {
      onBatchChange(updates);
    } else {
      onChange('gmail', level);
      onChange('calendar', level);
      onChange('tasks', level);
    }
  };

  const renderRow = (meta: (typeof CONTEXT_SOURCE_META)[number]) => {
    const rawLevel = permissions[meta.key] || 'off';
    const activeLevel: ServicePermissionLevel =
      !meta.supportsActions && rawLevel === 'propose_actions' ? 'read' : rawLevel;
    const availableLevels = meta.supportsActions
      ? LEVELS
      : LEVELS.filter((l) => l.value !== 'propose_actions');

    return (
      <div
        key={meta.key}
        className={`rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] ${
          compact ? 'p-2.5 space-y-2' : 'p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5'
        }`}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-[#111318] dark:text-[#F2F2F5] truncate">
              {meta.label}
            </span>
            {!meta.supportsActions && (
              <span className="text-[10px] text-[#5F677A] dark:text-[#71717A] whitespace-nowrap">
                · Context only
              </span>
            )}
          </div>
          {!compact && (
            <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate">
              {meta.description}
            </p>
          )}
        </div>

        <div
          role="group"
          aria-label={`${meta.label} permission for ${soulName}`}
          className="inline-flex rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] p-0.5 shrink-0"
        >
          {availableLevels.map(({ value, label, shortLabel, Icon }) => {
            const isSelected = activeLevel === value;
            return (
              <button
                key={value}
                type="button"
                onClick={() => onChange(meta.key, value)}
                aria-pressed={isSelected}
                className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ${
                  isSelected
                    ? value === 'off'
                      ? 'bg-[#111318] text-white dark:bg-[#272730] dark:text-[#F2F2F5]'
                      : value === 'read'
                        ? 'bg-sky-500/15 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300'
                        : 'bg-[#D94A56] text-white'
                    : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5]'
                }`}
              >
                <Icon className="w-3 h-3 shrink-0" />
                <span>{compact ? shortLabel : label}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <Lock className="w-3.5 h-3.5 text-[#D94A56]" />
          <span>Context &amp; Action Access ({soulName || 'Soul'})</span>
        </div>
        {onInspectRawContext && (
          <button
            type="button"
            onClick={onInspectRawContext}
            className="px-2.5 py-1.5 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#18181B] hover:border-[#D94A56] text-[#111318] dark:text-[#F2F2F5] text-[11px] font-semibold flex items-center gap-1.5 whitespace-nowrap"
          >
            <Code2 className="w-3.5 h-3.5 text-[#D94A56]" />
            <span>Inspect Raw Context</span>
          </button>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-0.5">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#71717A]">
            Google Workspace Connectors
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => applyWorkspacePreset('propose_actions')}
              className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
                isAllFull
                  ? 'bg-[#D94A56] text-white'
                  : 'border border-[#E1E6F0] bg-white text-[#5F677A] hover:text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#A1A1AA] dark:hover:text-[#F2F2F5]'
              }`}
            >
              ⚡ Full Assistant
            </button>
            <button
              type="button"
              onClick={() => applyWorkspacePreset('read')}
              className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
                isAllRead
                  ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300 border border-sky-500/30'
                  : 'border border-[#E1E6F0] bg-white text-[#5F677A] hover:text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#A1A1AA] dark:hover:text-[#F2F2F5]'
              }`}
            >
              📖 Read-Only
            </button>
            <button
              type="button"
              onClick={() => applyWorkspacePreset('off')}
              className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
                isAllOff
                  ? 'bg-[#111318] text-white dark:bg-[#272730] dark:text-[#F2F2F5]'
                  : 'border border-[#E1E6F0] bg-white text-[#5F677A] hover:text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#A1A1AA] dark:hover:text-[#F2F2F5]'
              }`}
            >
              🎭 Fiction Only
            </button>
          </div>
        </div>
        {googleSources.map(renderRow)}
      </div>

      <div className="space-y-1.5 pt-1">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#71717A]">
          Personal Context Sources
        </div>
        {personalSources.map(renderRow)}
      </div>
    </div>
  );
};
