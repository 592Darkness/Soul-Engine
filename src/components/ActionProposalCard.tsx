import React, { useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  Forward,
  KeyRound,
  ListTodo,
  Loader2,
  Mail,
  MailMinus,
  MapPin,
  Paperclip,
  Repeat,
  Reply,
  Send,
  ShieldAlert,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import type {
  CalendarCardEventMeta,
  ProposedActionPayload,
  ProposedActionState,
  TasksCardItemMeta,
} from '../types/soul';
import { sanitizeEmailRecipient } from '../services/workspaceContextService';

export type ActionApprovalIntent = 'default' | 'send_email' | 'save_draft' | 'grant_scope';

interface ActionProposalCardProps {
  proposal: ProposedActionState;
  soulName: string;
  onApprove: (editedPayload: ProposedActionPayload, intent?: ActionApprovalIntent) => Promise<void>;
  onDismiss: () => void;
  onToggleTaskItem?: (task: TasksCardItemMeta, nextCompleted: boolean) => Promise<void>;
  onRsvpEvent?: (
    event: CalendarCardEventMeta,
    responseStatus: 'accepted' | 'tentative' | 'declined'
  ) => Promise<void>;
  onRetryWorkspaceAction?: (promptText: string) => void;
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
  gmail_compose_card: { label: 'Email Draft', buttonLabel: 'Send', Icon: Mail },
  gmail_confirm_action: { label: 'Confirm Gmail Action', buttonLabel: 'Confirm', Icon: ShieldAlert },
  gmail_scope_upgrade: { label: 'Gmail Permission Upgrade', buttonLabel: 'Reconnect / Grant Google Workspace Permission', Icon: KeyRound },
  calendar_events_card: { label: 'Google Calendar', buttonLabel: 'Done', Icon: Calendar },
  calendar_confirm_action: { label: 'Confirm Calendar Action', buttonLabel: 'Confirm', Icon: Calendar },
  tasks_checklist_card: { label: 'Google Tasks', buttonLabel: 'Done', Icon: ListTodo },
  tasks_confirm_action: { label: 'Delete Google Task', buttonLabel: 'Delete Task', Icon: Trash2 },
  workspace_scope_upgrade: { label: 'Workspace Permission Needed', buttonLabel: 'Reconnect / Grant Google Workspace Permission', Icon: KeyRound },
};

const normalizeEmailActionDraft = (payload: ProposedActionPayload): ProposedActionPayload =>
  payload.type === 'create_email_draft' ||
  payload.type === 'send_email' ||
  payload.type === 'gmail_compose_card'
    ? {
        ...payload,
        to: sanitizeEmailRecipient(payload.to),
        ...(payload.cc !== undefined ? { cc: sanitizeEmailRecipient(payload.cc) } : {}),
        ...(payload.bcc !== undefined ? { bcc: sanitizeEmailRecipient(payload.bcc) } : {}),
      }
    : payload;

function getComposeHeaderMeta(payload: ProposedActionPayload) {
  if (payload.mode === 'reply') {
    return {
      label: payload.replyAll ? 'Reply All' : 'Reply',
      Icon: Reply,
    };
  }
  if (payload.mode === 'forward') {
    return { label: 'Forward Email', Icon: Forward };
  }
  return { label: 'Compose Email', Icon: Mail };
}

function getConfirmActionMeta(payload: ProposedActionPayload) {
  switch (payload.gmailAction) {
    case 'delete_draft':
      return {
        label: payload.title || 'Delete Gmail Draft',
        confirmLabel: 'Delete Draft',
        Icon: Trash2,
      };
    case 'trash_threads':
      return {
        label: payload.title || 'Move to Trash',
        confirmLabel: 'Move to Trash',
        Icon: Trash2,
      };
    case 'mark_spam':
      return {
        label: payload.title || 'Report Spam',
        confirmLabel: 'Report Spam',
        Icon: ShieldAlert,
      };
    case 'unsubscribe':
      return {
        label: payload.title || 'Unsubscribe',
        confirmLabel: payload.supportsOneClickPost ? 'Unsubscribe' : 'Mark Confirmed',
        Icon: MailMinus,
      };
    default:
      return {
        label: payload.title || 'Confirm Gmail Action',
        confirmLabel: 'Confirm',
        Icon: ShieldAlert,
      };
  }
}

function formatTaskDueTimeDisplay(dueTime?: string): string {
  if (!dueTime) return '';
  const match = dueTime.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return dueTime;
  const h = Number(match[1]);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${match[2]} ${suffix}`;
}

function formatTaskDueDateDisplay(dateStr?: string): string {
  if (!dateStr) return '';
  const clean = dateStr.slice(0, 10);
  const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return clean;
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(d);
}

function formatRsvpLabel(status?: string): string {
  switch (status) {
    case 'accepted':
      return 'Accepted';
    case 'tentative':
      return 'Maybe';
    case 'declined':
      return 'Declined';
    default:
      return 'Invited';
  }
}

export const ActionProposalCard: React.FC<ActionProposalCardProps> = ({
  proposal,
  soulName,
  onApprove,
  onDismiss,
  onToggleTaskItem,
  onRsvpEvent,
  onRetryWorkspaceAction,
}) => {
  const [editing, setEditing] = useState(false);
  const [showBcc, setShowBcc] = useState(() => Boolean(proposal.payload.bcc?.trim()));
  const [draft, setDraft] = useState<ProposedActionPayload>(() =>
    normalizeEmailActionDraft(proposal.payload)
  );
  const [togglingTaskIds, setTogglingTaskIds] = useState<Record<string, boolean>>({});
  const [rsvpingEventId, setRsvpingEventId] = useState<string | null>(null);
  const [inlineCardError, setInlineCardError] = useState<string | null>(null);

  const isGmailComposeCard = proposal.payload.type === 'gmail_compose_card';
  const isGmailConfirmCard = proposal.payload.type === 'gmail_confirm_action';
  const isScopeUpgradeCard =
    proposal.payload.type === 'gmail_scope_upgrade' ||
    proposal.payload.type === 'workspace_scope_upgrade';
  const isCalendarEventsCard = proposal.payload.type === 'calendar_events_card';
  const isCalendarConfirmCard = proposal.payload.type === 'calendar_confirm_action';
  const isTasksChecklistCard = proposal.payload.type === 'tasks_checklist_card';
  const isTasksConfirmCard = proposal.payload.type === 'tasks_confirm_action';
  const isLiveDisplayCard = isCalendarEventsCard || isTasksChecklistCard;

  const baseMeta = ACTION_META[proposal.payload.type];
  const composeMeta = isGmailComposeCard ? getComposeHeaderMeta(proposal.payload) : null;
  const confirmMeta = isGmailConfirmCard ? getConfirmActionMeta(proposal.payload) : null;
  const calendarConfirmMeta = isCalendarConfirmCard
    ? {
        label: proposal.payload.title || 'Confirm Calendar Action',
        confirmLabel:
          proposal.payload.calendarAction === 'delete_event'
            ? 'Cancel Event'
            : 'Send Invites & Schedule',
        Icon: proposal.payload.calendarAction === 'delete_event' ? Trash2 : Calendar,
      }
    : null;
  const headerLabel =
    isScopeUpgradeCard
      ? draft.needsReconnect
        ? 'Reconnect Google Workspace'
        : proposal.payload.type === 'gmail_scope_upgrade'
          ? 'Gmail Permission Upgrade'
          : 'Google Workspace Permission'
      : composeMeta?.label ||
        confirmMeta?.label ||
        calendarConfirmMeta?.label ||
        (isCalendarEventsCard || isTasksChecklistCard || isTasksConfirmCard
          ? proposal.payload.title || baseMeta.label
          : baseMeta.label);
  const ActionIcon = composeMeta?.Icon || confirmMeta?.Icon || calendarConfirmMeta?.Icon || baseMeta.Icon;

  const isFinal = proposal.status === 'executed' || proposal.status === 'dismissed';
  const isBusy = proposal.status === 'executing';
  const needsScopeUpgradeInError =
    Boolean(proposal.error) &&
    /gmail\.modify|calendar\.events|tasks|insufficient.*scope|permission/i.test(proposal.error || '');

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
      ? isGmailComposeCard
        ? 'Completed'
        : isCalendarEventsCard
          ? 'Synced'
          : isTasksChecklistCard
            ? 'Interactive Checklist'
            : 'Executed'
      : proposal.status === 'failed'
        ? 'Failed'
        : proposal.status === 'dismissed'
          ? isGmailComposeCard
            ? 'Discarded'
            : 'Dismissed'
          : proposal.status === 'executing'
            ? 'Processing…'
            : isGmailComposeCard
              ? 'Ready to review'
              : 'Awaiting Confirmation';

  const liveTasks = proposal.payload.tasks || [];
  const openTasksCount = liveTasks.filter((t) => t.status !== 'completed').length;
  const doneTasksCount = liveTasks.filter((t) => t.status === 'completed').length;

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
            <div className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5] truncate">
              {headerLabel}
            </div>
            <div className="text-[10px] text-[#5F677A] dark:text-[#9898A6] truncate font-mono-tabular">
              {isCalendarEventsCard ? (
                <>
                  {(proposal.payload.events || []).length} event
                  {(proposal.payload.events || []).length === 1 ? '' : 's'}
                  {proposal.payload.rangeLabel ? ` · ${proposal.payload.rangeLabel}` : ''}
                  {proposal.payload.timeZone ? ` · ${proposal.payload.timeZone}` : ''}
                </>
              ) : isTasksChecklistCard ? (
                <>
                  {openTasksCount} open · {doneTasksCount} done
                </>
              ) : (
                <>
                  Prepared by {soulName} · <span className={`font-medium ${statusColor}`}>{statusText}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {!isFinal && !isBusy && (
          <div className="flex items-center gap-1 shrink-0">
            {!isGmailComposeCard &&
              !isGmailConfirmCard &&
              !isScopeUpgradeCard &&
              !isCalendarConfirmCard &&
              !isTasksConfirmCard &&
              !isLiveDisplayCard && (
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
              )}
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Discard action card"
              className="p-1 rounded-md text-[#5F677A] hover:text-rose-600 hover:bg-[#F4F6FB] dark:text-[#71717A] dark:hover:text-rose-400 dark:hover:bg-[#18181B]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Rich Gmail Compose / Reply / Forward Editable Card */}
      {isGmailComposeCard && (
        <div className="space-y-2 pt-0.5">
          {(draft.originalSender || draft.originalDate) && (
            <div className="text-[10px] text-[#5F677A] dark:text-[#9898A6] truncate">
              {draft.mode === 'forward' ? 'Forwarding from ' : 'Replying to '}
              <span className="font-medium text-[#3B4252] dark:text-[#D4D4D8]">
                {draft.originalSender || 'sender'}
              </span>
              {draft.originalDate ? ` · ${draft.originalDate}` : ''}
            </div>
          )}

          {!isFinal ? (
            <div className="space-y-2 rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] p-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                    To
                  </label>
                  <input
                    type="text"
                    value={draft.to || ''}
                    onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                    onBlur={() => setDraft((prev) => normalizeEmailActionDraft(prev))}
                    placeholder="recipient@example.com"
                    className="w-full rounded-lg border border-[#E1E6F0] bg-white px-2.5 py-1.5 text-xs text-[#111318] placeholder:text-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder:text-[#71717A]"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-0.5">
                    <label className="text-[10px] text-[#5F677A] dark:text-[#9898A6]">Cc</label>
                    {!showBcc && (
                      <button
                        type="button"
                        onClick={() => setShowBcc(true)}
                        className="text-[10px] text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5]"
                      >
                        + Bcc
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={draft.cc || ''}
                    onChange={(e) => setDraft({ ...draft, cc: e.target.value })}
                    placeholder="Optional Cc recipients"
                    className="w-full rounded-lg border border-[#E1E6F0] bg-white px-2.5 py-1.5 text-xs text-[#111318] placeholder:text-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder:text-[#71717A]"
                  />
                </div>
              </div>

              {showBcc && (
                <div>
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                    Bcc
                  </label>
                  <input
                    type="text"
                    value={draft.bcc || ''}
                    onChange={(e) => setDraft({ ...draft, bcc: e.target.value })}
                    placeholder="Optional Bcc recipients"
                    className="w-full rounded-lg border border-[#E1E6F0] bg-white px-2.5 py-1.5 text-xs text-[#111318] placeholder:text-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder:text-[#71717A]"
                  />
                </div>
              )}

              <div>
                <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                  Subject
                </label>
                <input
                  type="text"
                  value={draft.subject || ''}
                  onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                  placeholder="Email subject"
                  className="w-full rounded-lg border border-[#E1E6F0] bg-white px-2.5 py-1.5 text-xs text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                />
              </div>

              <div>
                <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                  Body
                </label>
                <textarea
                  rows={5}
                  value={draft.body || ''}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  className="w-full rounded-lg border border-[#E1E6F0] bg-white p-2.5 text-xs leading-relaxed text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                />
              </div>

              {draft.attachments && draft.attachments.length > 0 && (
                <div className="pt-1 border-t border-[#E1E6F0] dark:border-[#272730] space-y-1">
                  {draft.attachments.map((att, idx) => (
                    <div
                      key={`${att.filename}-${idx}`}
                      className="flex items-center justify-between gap-2 text-[11px] text-[#3B4252] dark:text-[#D4D4D8]"
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <Paperclip className="w-3 h-3 shrink-0 text-[#5F677A] dark:text-[#9898A6]" />
                        <span className="truncate">{att.filename}</span>
                      </span>
                      {typeof att.size === 'number' && att.size > 0 && (
                        <span className="text-[10px] font-mono-tabular text-[#5F677A] dark:text-[#9898A6] shrink-0">
                          {Math.max(1, Math.ceil(att.size / 1024))} KB
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] p-2.5 space-y-1 text-[11px] text-[#3B4252] dark:text-[#D4D4D8]">
              {draft.to && (
                <div>
                  <span className="text-[#5F677A] dark:text-[#71717A]">To: </span>
                  <span className="font-medium text-[#111318] dark:text-[#F2F2F5]">{draft.to}</span>
                </div>
              )}
              {draft.cc && (
                <div>
                  <span className="text-[#5F677A] dark:text-[#71717A]">Cc: </span>
                  <span>{draft.cc}</span>
                </div>
              )}
              {draft.subject && (
                <div>
                  <span className="text-[#5F677A] dark:text-[#71717A]">Subject: </span>
                  <span className="font-medium text-[#111318] dark:text-[#F2F2F5]">
                    {draft.subject}
                  </span>
                </div>
              )}
              {draft.body && (
                <div className="text-[#5F677A] dark:text-[#A1A1AA] whitespace-pre-wrap pt-0.5 line-clamp-4">
                  {draft.body}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Destructive Gmail Confirmation Card */}
      {isGmailConfirmCard && (
        <div className="rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] p-2.5 space-y-2 text-[11px] text-[#3B4252] dark:text-[#D4D4D8]">
          {draft.summary && (
            <div className="font-medium text-[#111318] dark:text-[#F2F2F5]">{draft.summary}</div>
          )}
          {draft.senderEmail && (
            <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
              Sender: <span className="text-[#111318] dark:text-[#F2F2F5]">{draft.senderEmail}</span>
              {draft.latestSubject ? ` · ${draft.latestSubject}` : ''}
            </div>
          )}
          {draft.items && draft.items.length > 0 && (
            <div className="divide-y divide-[#E1E6F0] dark:divide-[#272730] max-h-40 overflow-y-auto">
              {draft.items.map((item) => (
                <div key={item.id} className="py-1.5 first:pt-0 last:pb-0 space-y-0.5">
                  <div className="font-medium text-[#111318] dark:text-[#F2F2F5] truncate">
                    {item.subject || '(No Subject)'}
                  </div>
                  {(item.sender || item.to || item.date) && (
                    <div className="text-[10px] text-[#5F677A] dark:text-[#9898A6] truncate font-mono-tabular">
                      {[item.sender || item.to, item.date].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Obsidian Google Calendar Event Card(s) */}
      {isCalendarEventsCard && (
        <div className="rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] divide-y divide-[#E1E6F0] dark:divide-[#272730]">
          {(proposal.payload.events || []).length === 0 ? (
            <div className="p-2.5 text-[11px] text-[#5F677A] dark:text-[#9898A6]">
              No calendar events in this window.
            </div>
          ) : (
            (proposal.payload.events || []).map((ev, idx) => (
              <div key={`${ev.title}-${ev.start}-${idx}`} className="p-2.5 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5] truncate">
                      {ev.title}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#5F677A] dark:text-[#9898A6] font-mono-tabular">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3 shrink-0" />
                        <span>
                          {ev.formattedDate} · {ev.formattedTimeRange}
                        </span>
                      </span>
                      {ev.calendarSummary && <span>· {ev.calendarSummary}</span>}
                    </div>
                  </div>
                  {ev.htmlLink && (
                    <a
                      href={ev.htmlLink}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${ev.title} in Google Calendar`}
                      className="text-[11px] text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5] shrink-0 p-1"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                {(ev.location || ev.hangoutLink) && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#3B4252] dark:text-[#D4D4D8]">
                    {ev.location && (
                      <span className="inline-flex items-center gap-1 min-w-0 truncate">
                        <MapPin className="w-3 h-3 shrink-0 text-[#5F677A] dark:text-[#9898A6]" />
                        <span className="truncate">{ev.location}</span>
                      </span>
                    )}
                    {ev.hangoutLink && (
                      <a
                        href={ev.hangoutLink}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[#D94A56] hover:underline font-medium"
                      >
                        <Video className="w-3 h-3 shrink-0" />
                        <span>Join Google Meet</span>
                      </a>
                    )}
                  </div>
                )}

                {ev.attendees && ev.attendees.length > 0 && (
                  <div className="pt-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[#5F677A] dark:text-[#9898A6]">
                      <Users className="w-3 h-3 shrink-0" />
                      {ev.attendees.slice(0, 6).map((att, aIdx) => (
                        <span key={`${att.email}-${aIdx}`} className="inline-flex items-center gap-1">
                          {aIdx > 0 && <span className="opacity-50">·</span>}
                          <span className="text-[#3B4252] dark:text-[#D4D4D8]">
                            {att.displayName || att.email}
                          </span>
                          <span className="opacity-75">({formatRsvpLabel(att.responseStatus)})</span>
                        </span>
                      ))}
                      {ev.attendees.length > 6 && (
                        <span>+{ev.attendees.length - 6} more</span>
                      )}
                    </div>

                    {onRsvpEvent && ev.selfResponseStatus && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {(['accepted', 'tentative', 'declined'] as const).map((respOpt) => {
                          const active = ev.selfResponseStatus === respOpt;
                          const label =
                            respOpt === 'accepted'
                              ? 'Accept'
                              : respOpt === 'tentative'
                                ? 'Maybe'
                                : 'Decline';
                          return (
                            <button
                              key={respOpt}
                              type="button"
                              disabled={rsvpingEventId === ev.id}
                              onClick={async () => {
                                setInlineCardError(null);
                                setRsvpingEventId(ev.id);
                                try {
                                  await onRsvpEvent(ev, respOpt);
                                } catch (err) {
                                  setInlineCardError(
                                    (err as Error).message || 'Could not update RSVP.'
                                  );
                                } finally {
                                  setRsvpingEventId(null);
                                }
                              }}
                              className={`min-h-[26px] px-2.5 rounded-md border text-[10px] font-medium transition-colors ${
                                active
                                  ? 'border-[#D94A56] bg-[#D94A56]/10 text-[#D94A56]'
                                  : 'border-[#E1E6F0] bg-white text-[#5F677A] hover:text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#A1A1AA] dark:hover:text-[#F2F2F5]'
                              }`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Calendar Destructive / External-Guest Confirmation Card */}
      {isCalendarConfirmCard && (
        <div className="rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] p-2.5 space-y-1.5 text-[11px] text-[#3B4252] dark:text-[#D4D4D8]">
          {proposal.payload.summary && (
            <div className="font-medium text-[#111318] dark:text-[#F2F2F5]">
              {proposal.payload.summary}
            </div>
          )}
          {proposal.payload.eventPreview && (
            <div className="space-y-1 text-[11px] text-[#5F677A] dark:text-[#9898A6]">
              <div className="font-mono-tabular text-[#111318] dark:text-[#F2F2F5]">
                {proposal.payload.eventPreview.formattedDate} ·{' '}
                {proposal.payload.eventPreview.formattedTimeRange}
              </div>
              {proposal.payload.eventPreview.location && (
                <div className="inline-flex items-center gap-1">
                  <MapPin className="w-3 h-3 shrink-0" />
                  <span>{proposal.payload.eventPreview.location}</span>
                </div>
              )}
              {proposal.payload.eventPreview.attendees.length > 0 && (
                <div className="inline-flex items-center gap-1">
                  <Users className="w-3 h-3 shrink-0" />
                  <span>
                    {proposal.payload.eventPreview.attendees.map((a) => a.email).join(', ')}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Interactive Obsidian Google Tasks Checklist Card */}
      {isTasksChecklistCard && (
        <div className="rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] divide-y divide-[#E1E6F0] dark:divide-[#272730]">
          {liveTasks.length === 0 ? (
            <div className="p-2.5 text-[11px] text-[#5F677A] dark:text-[#9898A6]">
              No matching tasks in this list.
            </div>
          ) : (
            liveTasks.map((task) => {
              const isCompleted = task.status === 'completed';
              const isToggling = Boolean(togglingTaskIds[task.id]);
              const displayDueDate = formatTaskDueDateDisplay(
                task.matchedOccurrenceDate || task.dueDate
              );
              const displayDueTime = formatTaskDueTimeDisplay(task.dueTime);
              return (
                <div
                  key={`${task.tasklistId}-${task.id}`}
                  className="p-2.5 flex items-start gap-2.5"
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={isCompleted}
                    aria-label={
                      isCompleted
                        ? `Reopen task ${task.title}`
                        : `Complete task ${task.title}`
                    }
                    disabled={isToggling || !onToggleTaskItem}
                    onClick={async () => {
                      if (!onToggleTaskItem) return;
                      setInlineCardError(null);
                      setTogglingTaskIds((prev) => ({ ...prev, [task.id]: true }));
                      try {
                        await onToggleTaskItem(task, !isCompleted);
                      } catch (err) {
                        setInlineCardError((err as Error).message || 'Could not update task.');
                      } finally {
                        setTogglingTaskIds((prev) => {
                          const next = { ...prev };
                          delete next[task.id];
                          return next;
                        });
                      }
                    }}
                    className={`mt-0.5 h-4 w-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                      isCompleted
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-[#9AA3B8] bg-white hover:border-[#D94A56] dark:border-[#3F3F4C] dark:bg-[#18181B]'
                    } disabled:opacity-60`}
                  >
                    {isToggling ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    ) : isCompleted ? (
                      <Check className="w-2.5 h-2.5" />
                    ) : null}
                  </button>

                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div
                      className={`text-xs font-medium break-words ${
                        isCompleted
                          ? 'line-through text-[#5F677A] dark:text-[#71717A]'
                          : 'text-[#111318] dark:text-[#F2F2F5]'
                      }`}
                    >
                      {task.title}
                    </div>
                    {(displayDueDate || displayDueTime || task.recurrenceSummary) && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[#5F677A] dark:text-[#9898A6] font-mono-tabular">
                        {displayDueDate && (
                          <span>
                            Due {displayDueDate}
                            {displayDueTime ? ` · ${displayDueTime}` : ''}
                          </span>
                        )}
                        {!displayDueDate && displayDueTime && <span>At {displayDueTime}</span>}
                        {task.recurrenceSummary && (
                          <span className="inline-flex items-center gap-1">
                            <Repeat className="w-2.5 h-2.5 shrink-0" />
                            <span>{task.recurrenceSummary}</span>
                          </span>
                        )}
                      </div>
                    )}
                    {task.notes && (
                      <div className="text-[11px] text-[#5F677A] dark:text-[#A1A1AA] line-clamp-2 break-words">
                        {task.notes}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Task Deletion Confirmation Card */}
      {isTasksConfirmCard && (
        <div className="rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] p-2.5 space-y-1 text-[11px] text-[#3B4252] dark:text-[#D4D4D8]">
          <div className="font-medium text-[#111318] dark:text-[#F2F2F5]">
            {proposal.payload.taskPreview?.title || proposal.payload.title}
          </div>
          {proposal.payload.summary && (
            <div className="font-mono-tabular text-[10px] text-[#5F677A] dark:text-[#9898A6]">
              {proposal.payload.summary}
            </div>
          )}
        </div>
      )}

      {/* Workspace Scope Upgrade Prompt Card */}
      {isScopeUpgradeCard && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/25 p-2.5 text-[11px] text-amber-900 dark:text-amber-200 space-y-1">
          <div>
            {draft.message ||
              'Granting additional Google Workspace permissions lets your Soul manage these items smoothly.'}
          </div>
          <div className="font-mono text-[10px] opacity-80">{draft.requiredScope}</div>
        </div>
      )}

      {inlineCardError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/25 px-2.5 py-2 text-[11px] dark:text-rose-300 flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
          <span className="break-words">{inlineCardError}</span>
        </div>
      )}

      {/* Legacy Action Payloads (Tasks, Calendar, Legacy Email) */}
      {!isGmailComposeCard &&
        !isGmailConfirmCard &&
        !isScopeUpgradeCard &&
        !isCalendarEventsCard &&
        !isCalendarConfirmCard &&
        !isTasksChecklistCard &&
        !isTasksConfirmCard && (
        <>
          {editing && !isFinal ? (
            <div className="space-y-2 pt-1">
              {(draft.type === 'create_task' ||
                draft.type === 'complete_task' ||
                draft.type === 'create_calendar_event') && (
                <div>
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                    Title
                  </label>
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
                  <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                    Google Task ID
                  </label>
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
                    <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                      Due (ISO / Date)
                    </label>
                    <input
                      type="text"
                      value={draft.due || ''}
                      onChange={(e) => setDraft({ ...draft, due: e.target.value })}
                      placeholder="2026-12-10T17:00:00Z"
                      className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 font-mono text-[11px] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                      Notes
                    </label>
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
                      <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                        Start ISO
                      </label>
                      <input
                        type="text"
                        value={draft.start || ''}
                        onChange={(e) => setDraft({ ...draft, start: e.target.value })}
                        className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 font-mono text-[11px] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                        End ISO (optional)
                      </label>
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
                      <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                        Location
                      </label>
                      <input
                        type="text"
                        value={draft.location || ''}
                        onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                        className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 text-xs text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                        Description
                      </label>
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
                      <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                        To
                      </label>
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
                      <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                        Subject
                      </label>
                      <input
                        type="text"
                        value={draft.subject || ''}
                        onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                        className="w-full rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] px-2.5 py-1.5 text-xs text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5]"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#5F677A] dark:text-[#9898A6] mb-0.5">
                      Message Body
                    </label>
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
                <div className="text-[#5F677A] dark:text-[#A1A1AA]">
                  {draft.notes || draft.description}
                </div>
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
                  <span className="font-medium text-[#111318] dark:text-[#F2F2F5]">
                    {draft.subject}
                  </span>
                </div>
              )}
              {draft.body && (
                <div className="text-[#5F677A] dark:text-[#A1A1AA] whitespace-pre-wrap pt-0.5 line-clamp-4">
                  {draft.body}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Live Response / Error */}
      {proposal.resultMessage && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/25 px-2.5 py-2 text-[11px] dark:text-emerald-300 flex flex-wrap items-center justify-between gap-2">
          <span className="break-words">{proposal.resultMessage}</span>
          <div className="flex items-center gap-2 shrink-0">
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
            {isScopeUpgradeCard && onRetryWorkspaceAction && (
              <button
                type="button"
                onClick={() =>
                  onRetryWorkspaceAction(
                    'Please proceed with the previous Workspace action now that permission is granted.'
                  )
                }
                className="min-h-[24px] px-2 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[10px] font-semibold flex items-center gap-1"
              >
                Retry Action Now
              </button>
            )}
          </div>
        </div>
      )}

      {proposal.error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/25 px-2.5 py-2 text-[11px] dark:text-rose-300 flex items-center justify-between gap-2">
          <div className="flex items-start gap-1.5 min-w-0">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
            <span className="break-words">{proposal.error}</span>
          </div>
          {needsScopeUpgradeInError && !isBusy && (
            <button
              type="button"
              onClick={() => void onApprove(draft, 'grant_scope')}
              className="min-h-[28px] px-2.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold shrink-0"
            >
              Reconnect / Grant Google Workspace Permission
            </button>
          )}
        </div>
      )}

      {/* Action Buttons */}
      {!isFinal && !isLiveDisplayCard && (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
          {isGmailComposeCard ? (
            <>
              <button
                type="button"
                onClick={onDismiss}
                disabled={isBusy}
                className="min-h-[32px] px-3 rounded-lg border border-[#E1E6F0] bg-white hover:text-[#111318] text-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:hover:text-white dark:text-[#A1A1AA] text-[11px] font-medium disabled:opacity-40"
              >
                Discard
              </button>
              <button
                type="button"
                onClick={() => {
                  const normalized = normalizeEmailActionDraft(draft);
                  setDraft(normalized);
                  void onApprove(normalized, 'save_draft');
                }}
                disabled={isBusy}
                className="min-h-[32px] px-3 rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Bookmark className="w-3.5 h-3.5" />
                <span>{isBusy ? 'Saving…' : 'Save as Draft'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const normalized = normalizeEmailActionDraft(draft);
                  setDraft(normalized);
                  void onApprove(normalized, 'send_email');
                }}
                disabled={isBusy}
                className="min-h-[32px] px-3.5 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isBusy ? 'Sending…' : 'Send'}</span>
              </button>
            </>
          ) : isGmailConfirmCard &&
            draft.gmailAction === 'unsubscribe' &&
            !draft.supportsOneClickPost &&
            draft.unsubscribeUrl ? (
            <>
              <button
                type="button"
                onClick={onDismiss}
                disabled={isBusy}
                className="min-h-[32px] px-3 rounded-lg border border-[#E1E6F0] bg-white hover:text-[#111318] text-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:hover:text-white dark:text-[#A1A1AA] text-[11px] font-medium disabled:opacity-40"
              >
                Cancel
              </button>
              <a
                href={draft.unsubscribeUrl}
                target="_blank"
                rel="noreferrer"
                onClick={() => {
                  void onApprove(draft, 'default');
                }}
                className="min-h-[32px] px-3.5 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-[11px] font-semibold flex items-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open Unsubscribe Page</span>
              </a>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onDismiss}
                disabled={isBusy}
                className="min-h-[32px] px-3 rounded-lg border border-[#E1E6F0] bg-white hover:text-[#111318] text-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:hover:text-white dark:text-[#A1A1AA] text-[11px] font-medium disabled:opacity-40"
              >
                {isGmailConfirmCard || isCalendarConfirmCard || isTasksConfirmCard
                  ? 'Cancel'
                  : 'Dismiss'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const normalized = normalizeEmailActionDraft(draft);
                  setDraft(normalized);
                  setEditing(false);
                  void onApprove(normalized, isScopeUpgradeCard ? 'grant_scope' : 'default');
                }}
                disabled={isBusy}
                className="min-h-[32px] px-3.5 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-[11px] font-semibold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" />
                <span>
                  {isBusy
                    ? 'Executing...'
                    : confirmMeta?.confirmLabel ||
                      calendarConfirmMeta?.confirmLabel ||
                      (isScopeUpgradeCard
                        ? 'Reconnect / Grant Google Workspace Permission'
                        : baseMeta.buttonLabel)}
                </span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
