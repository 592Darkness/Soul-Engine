import React, { useEffect, useState } from 'react';
import { Check, Code2, Copy, Link2, RefreshCw, X } from 'lucide-react';
import {
  subscribeWorkspaceSnapshot,
  syncAllWorkspaceContext,
  type WorkspaceContextSnapshot,
} from '../services/workspaceContextService';
import type { PersonalContextHubState, Soul } from '../types/soul';
import { compileLiveSoulContext } from '../utils/liveContextCompiler';

interface InspectRawContextModalProps {
  open: boolean;
  soul: Soul | null;
  personalContext?: PersonalContextHubState;
  onClose: () => void;
  onOpenConnectedAccounts?: () => void;
}

export const InspectRawContextModal: React.FC<InspectRawContextModalProps> = ({
  open,
  soul,
  personalContext,
  onClose,
  onOpenConnectedAccounts,
}) => {
  const [snapshot, setSnapshot] = useState<WorkspaceContextSnapshot>(() =>
    // Initial empty until subscription fires immediately
    ({
      gmail: { items: [], lastSynced: null },
      calendar: { items: [], lastSynced: null },
      tasks: { items: [], lastSynced: null },
      drive: { items: [], selectedIds: [], lastSynced: null },
      contacts: { items: [], lastSynced: null },
    })
  );
  const [copied, setCopied] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSyncError(null);
    return subscribeWorkspaceSnapshot(setSnapshot);
  }, [open]);

  if (!open || !soul) return null;

  const compiled = compileLiveSoulContext({
    soul,
    workspace: snapshot,
    personalContext,
    selectedDriveIds: snapshot.drive.selectedIds,
  });

  const handleCopy = () => {
    const textToCopy =
      compiled.promptBlock || '[LIVE_USER_CONTEXT]\n(No active context blocks permitted/synced)\n[/LIVE_USER_CONTEXT]';
    void navigator.clipboard.writeText(textToCopy);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleRefreshWorkspace = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      await syncAllWorkspaceContext();
    } catch (err) {
      setSyncError((err as Error).message || 'Workspace sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Inspect Raw Context for ${soul.name}`}
      className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/85 flex items-end sm:items-center justify-center p-0 sm:p-4 backdrop-blur-sm"
    >
      <div className="w-full sm:max-w-2xl max-h-[90dvh] rounded-t-3xl sm:rounded-2xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] dark:text-[#F2F2F5] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#121217] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-[#D94A56]/12 dark:bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center shrink-0">
              <Code2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold truncate">
                Inspect Raw Context · {soul.name}
              </h2>
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6] font-mono-tabular truncate">
                {compiled.charCount} chars · ~{compiled.estimatedTokens} tokens injected into Gemini system prompt
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close raw context inspector"
            className="p-2 rounded-lg text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {syncError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/25 p-3 dark:text-rose-300">
              {syncError}
            </div>
          )}

          {/* Source Coverage List */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#3B4252] dark:text-[#D4D4D8]">Permitted Sources Breakdown</span>
              <span className="text-[11px] text-[#5F677A] dark:text-[#71717A]">
                Only sources allowed for {soul.name} appear below
              </span>
            </div>

            <div className="rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] divide-y divide-[#E1E6F0] dark:border-[#272730] dark:bg-[#121217] dark:divide-[#272730]">
              {compiled.sources.map((src) => (
                <div key={src.key} className="px-3.5 py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-medium text-[#111318] dark:text-[#F2F2F5]">{src.label}</span>
                    <span className="text-[#5F677A] dark:text-[#71717A] ml-2">
                      · {src.permission === 'off' ? 'Off' : src.permission === 'propose_actions' ? 'Read & Propose' : 'Read Context'}
                    </span>
                  </div>
                  <div className="font-mono-tabular text-[11px] shrink-0">
                    {src.status === 'included' ? (
                      <span className="text-emerald-700 dark:text-emerald-400">
                        Included ({src.itemCount})
                      </span>
                    ) : src.status === 'empty' ? (
                      <span className="text-amber-700 dark:text-amber-400">0 items synced</span>
                    ) : (
                      <span className="text-slate-400 dark:text-[#52525B]">Blocked</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Exact Prompt Payload */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#3B4252] dark:text-[#D4D4D8]">
                Compiled [LIVE_USER_CONTEXT] Payload
              </span>
              <button
                type="button"
                onClick={handleCopy}
                className="text-[11px] text-[#C33B47] dark:text-[#D94A56] hover:underline flex items-center gap-1 font-medium"
              >
                {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? 'Copied' : 'Copy Payload'}</span>
              </button>
            </div>

            <pre className="rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] text-[#1E293B] dark:border-[#272730] dark:bg-[#000000] p-3.5 font-mono text-[11px] dark:text-[#D4D4D8] whitespace-pre-wrap break-words max-h-72 overflow-y-auto leading-relaxed">
              {compiled.promptBlock ||
                '(No [LIVE_USER_CONTEXT] block will be injected because permitted sources are either Off or have 0 synced records.)'}
            </pre>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#121217] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {onOpenConnectedAccounts && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenConnectedAccounts();
                }}
                className="min-h-[34px] px-3 rounded-lg border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] hover:border-[#D94A56] text-xs font-medium flex items-center gap-1.5"
              >
                <Link2 className="w-3.5 h-3.5 text-[#D94A56]" />
                <span>Connected Accounts</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleRefreshWorkspace}
              disabled={syncing}
              className="min-h-[34px] px-3 rounded-lg border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] hover:border-[#D94A56] text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#D94A56] ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Syncing...' : 'Sync Google Workspace'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[34px] px-4 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
