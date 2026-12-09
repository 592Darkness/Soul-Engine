import React, { useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  Edit3,
  ExternalLink,
  ListTodo,
  Mail,
  Send,
  X,
} from 'lucide-react';
import type { ProposedActionPayload, ProposedActionState } from '../types/soul';
import { sanitizeEmailRecipient } from '../services/workspaceContextService';

interface ActionProposalCardProps {
  proposal: ProposedActionState;
  soulName: string;
  onApprove: (editedPayload: ProposedActionPayload) => Promise<void>;
  onDismiss: () => void;
}

const ACTION_META: Record<
  ProposedActionPayload['type'],
  { label: string; buttonLabel: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  create_task: { label: 'Create Google Task', buttonLabel: 'Approve & Create Task', Icon: ListTodo },
  complete_task: { label: 'Complete Google Task', buttonLabel: 'Approve & Complete Task', Icon: CheckCircle2 },
  create_calendar_event: { label: 'Schedule Calendar Event', buttonLabel: 'Approve & Schedule', Icon: Calendar },
  create_email_draft: { label: 'Save Gmail Draft', buttonLabel: 'Approve & Save Draft', Icon: Mail },
  send_email: { label: 'Send Gmail Message', buttonLabel: 'Approve & Send Email', Icon: Send },
};

const normalizeEmailActionDraft = (payload: ProposedActionPayload): ProposedActionPayload =>
  payload.type === 'create_email_draft' || payload.type === 'send_email'
    ? { ...payload, to: sanitizeEmailRecipient(payload.to) }
    : payload;

export const ActionProposalCard: React.FC<ActionProposalCardProps> = ({
  proposal,
  soulName,
  onApprove,
  onDismiss,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ProposedActionPayload>(() =>
    normalizeEmailActionDraft(proposal.payload)
  );

  const meta = ACTION_META[proposal.payload.type];
  const ActionIcon = meta.Icon;
  const isFinal = proposal.status === 'executed' || proposal.status === 'dismissed';
  const isBusy = proposal.status === 'executing';

  const statusColor =
    proposal.status === 'executed'
      ? 'text-emerald-700 dark:text-emerald-400'
      : proposal.status === 'failed'
        ? 'text-rose-700 dark:text-rose-400'
        : proposal.status === 'dismissed'
          ? 'text-[#5F677A] dark:text-[#71717A]'
          : proposal.status === 'executing'
            ? 'text-amber-700 dark:text-amber-400'
            : 'text-sky-700 dark:text-sky-400';

  const statusText =
    proposal.status === 'executed'
      ? 'Executed'
      : proposal.status === 'failed'
        ? 'Failed'
        : proposal.status === 'dismissed'
          ? 'Dismissed'
          : proposal.status === 'executing'
            ? 'Executing...'
            : 'Awaiting Approval';

  return (
    <div
      data-testid={`action-card-${proposal.id}`}
      className="mt-2 w-full rounded-xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] dark:text-[#F2F2F5] p-3.5 space-y-2.5 text-xs shadow-lg"
    >
      {/* Header Row */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-7 w-7 rounded-lg bg-[#F4F6FB] border border-[#E1E6F0] dark:bg-[#18181B] dark:border-[#272730] flex items-center justify-center shrink-0 text-[#D94A56]">
            <ActionIcon className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5] truncate">{meta.label}</div>
            <div className="text-[10px] text-[#5F677A] dark:text-[#9898A6] truncate">
              Proposed by {soulName} · <span className={`font-medium ${statusColor}`}>{statusText}</span>
            </div>
          </div>
        </div>

        {!isFinal && !isBusy && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() =>
                setEditing((e) => {
                  if (e) {
                    setDraft((prev) => normalizeEmailActionDraft(prev));
                  }
                  return !e;
                })
              }
              aria-label="Edit proposed action"
              className="px-2 py-1 rounded-md border border-[#E1E6F0] bg-[#F4F6FB] hover:border-[#D94A56] text-[11px] text-[#3B4252] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#D4D4D8] flex items-center gap-1"
            >
              <Edit3 className="w-3 h-3" />
              <span>{editing ? 'Preview' : 'Edit'}</span>
            </button>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss proposed action"
              className="p-1 rounded-md text-[#5F677A] hover:text-rose-600 hover:bg-[#F4F6FB] dark:text-[#71717A] dark:hover:text-rose-400 dark:hover:bg-[#18181B]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Payload Preview OR Inline Edit Form */}
      {editing && !isFinal ? (
        <div className="space-y-2 pt-1">
          {(draft.type === 'create_task' ||
            draft.type === 'complete_task' ||
            draft.type === 'create_calendar_event') && (
            <div>
              <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">Title</label>
              <input
                type="text"
                value={draft.title || ''}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 text-xs text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
              />
            </div>
          )}

          {draft.type === 'complete_task' && (
            <div>
              <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">Google Task ID</label>
              <input
                type="text"
                value={draft.taskId || ''}
                onChange={(e) => setDraft({ ...draft, taskId: e.target.value })}
                className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 font-mono text-[11px] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
              />
            </div>
          )}

          {draft.type === 'create_task' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">Due (ISO / Date)</label>
                <input
                  type="text"
                  value={draft.due || ''}
                  onChange={(e) => setDraft({ ...draft, due: e.target.value })}
                  placeholder="2026-12-10T17:00:00Z"
                  className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 font-mono text-[11px] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">Notes</label>
                <input
                  type="text"
                  value={draft.notes || ''}
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                  className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 text-xs text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                />
              </div>
            </div>
          )}

          {draft.type === 'create_calendar_event' && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">Start ISO</label>
                  <input
                    type="text"
                    value={draft.start || ''}
                    onChange={(e) => setDraft({ ...draft, start: e.target.value })}
                    className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 font-mono text-[11px] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">End ISO (optional)</label>
                  <input
                    type="text"
                    value={draft.end || ''}
                    onChange={(e) => setDraft({ ...draft, end: e.target.value })}
                    className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 font-mono text-[11px] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">Location</label>
                  <input
                    type="text"
                    value={draft.location || ''}
                    onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                    className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 text-xs text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">Description</label>
                  <input
                    type="text"
                    value={draft.description || ''}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 text-xs text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                  />
                </div>
              </div>
            </div>
          )}

          {(draft.type === 'create_email_draft' || draft.type === 'send_email') && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">To</label>
                  <input
                    type="email"
                    value={draft.to || ''}
                    onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                    onBlur={() => setDraft((prev) => normalizeEmailActionDraft(prev))}
                    placeholder={
                      draft.type === 'create_email_draft'
                        ? 'Optional recipient email...'
                        : 'recipient@example.com'
                    }
                    className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 text-xs text-[#111318] placeholder:text-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder:text-[#71717A]"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">Subject</label>
                  <input
                    type="text"
                    value={draft.subject || ''}
                    onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                    className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 text-xs text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">Message Body</label>
                <textarea
                  rows={3}
                  value={draft.body || ''}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] p-2 text-xs text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                />
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] p-2.5 space-y-1 text-[11px] text-[#3B4252] dark:text-[#D4D4D8]">
          {draft.title && (
            <div>
              <span className="text-[#5F677A] dark:text-[#71717A]">Title: </span>
              <span className="font-medium text-[#111318] dark:text-[#F2F2F5]">{draft.title}</span>
            </div>
          )}
          {draft.taskId && (
            <div className="font-mono text-[10px]">
              <span className="text-[#5F677A] dark:text-[#71717A]">Task ID: </span>
              <span>{draft.taskId}</span>
            </div>
          )}
          {draft.due && (
            <div className="font-mono-tabular">
              <span className="text-[#5F677A] dark:text-[#71717A]">Due: </span>
              <span>{draft.due}</span>
            </div>
          )}
          {draft.start && (
            <div className="font-mono-tabular">
              <span className="text-[#5F677A] dark:text-[#71717A]">When: </span>
              <span>
                {draft.start}
                {draft.end ? ` → ${draft.end}` : ''}
              </span>
            </div>
          )}
          {draft.location && (
            <div>
              <span className="text-[#5F677A] dark:text-[#71717A]">Where: </span>
              <span>{draft.location}</span>
            </div>
          )}
          {(draft.notes || draft.description) && (
            <div className="text-[#5F677A] dark:text-[#A1A1AA]">{draft.notes || draft.description}</div>
          )}
          {(draft.type === 'create_email_draft' || draft.type === 'send_email') && (
            <div>
              <span className="text-[#5F677A] dark:text-[#71717A]">To: </span>
              {sanitizeEmailRecipient(draft.to) ? (
                <span className="font-medium text-[#111318] dark:text-[#F2F2F5]">
                  {sanitizeEmailRecipient(draft.to)}
                </span>
              ) : draft.type === 'create_email_draft' ? (
                <span className="italic text-[#5F677A] dark:text-[#9898A6]">
                  No recipient yet (saves as blank draft)
                </span>
              ) : (
                <span className="italic text-amber-700 dark:text-amber-300">
                  Recipient email required before sending
                </span>
              )}
            </div>
          )}
          {draft.subject && (
            <div>
              <span className="text-[#5F677A] dark:text-[#71717A]">Subject: </span>
              <span className="font-medium text-[#111318] dark:text-[#F2F2F5]">{draft.subject}</span>
            </div>
          )}
          {draft.body && (
            <div className="text-[#5F677A] dark:text-[#A1A1AA] whitespace-pre-wrap pt-0.5 line-clamp-4">{draft.body}</div>
          )}
        </div>
      )}

      {/* Live Response / Error */}
      {proposal.resultMessage && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/25 px-2.5 py-2 text-[11px] dark:text-emerald-300 flex items-center justify-between gap-2">
          <span className="break-words">{proposal.resultMessage}</span>
          {proposal.resultMessage.includes('https://') && (
            <a
              href={proposal.resultMessage.match(/https:\/\/\S+/)?.[0]}
              target="_blank"
              rel="noreferrer"
              className="text-emerald-700 dark:text-emerald-200 underline shrink-0 flex items-center gap-1"
            >
              Open <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>
      )}

      {proposal.error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/25 px-2.5 py-2 text-[11px] dark:text-rose-300 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
          <span className="break-words">{proposal.error}</span>
        </div>
      )}

      {/* Action Buttons */}
      {!isFinal && (
        <div className="flex items-center justify-end gap-2 pt-0.5">
          <button
            type="button"
            onClick={onDismiss}
            disabled={isBusy}
            className="min-h-[32px] px-3 rounded-lg border border-[#E1E6F0] bg-white hover:text-[#111318] text-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:hover:text-white dark:text-[#A1A1AA] text-[11px] font-medium disabled:opacity-40"
          >
            Dismiss
          </button>
          <button
            type="button"
            onClick={() => {
              const normalized = normalizeEmailActionDraft(draft);
              setDraft(normalized);
              setEditing(false);
              void onApprove(normalized);
            }}
            disabled={isBusy}
            className="min-h-[32px] px-3.5 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{isBusy ? 'Executing...' : meta.buttonLabel}</span>
          </button>
        </div>
      )}
    </div>
  );
};
