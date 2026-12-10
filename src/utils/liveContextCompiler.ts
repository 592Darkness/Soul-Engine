import {
  sanitizeEmailRecipient,
  type WorkspaceContextSnapshot,
} from '../services/workspaceContextService.ts';
import {
  DEFAULT_SOUL_PERMISSIONS,
  type PersonalContextHubState,
  type ProposedActionPayload,
  type ProposedActionState,
  type ProposedActionType,
  type ServicePermissionLevel,
  type Soul,
  type SoulServicePermissions,
} from '../types/soul.ts';
import { wrapUntrustedExternalData } from './promptSanitizer.ts';
import {
  describeRRuleHuman,
  formatTime12Hour,
  parseTaskNotesMetadata,
} from './tasksWorkspaceTools.ts';

export type ContextSourceKey = keyof SoulServicePermissions;

export interface CompiledContextSourceReport {
  key: ContextSourceKey;
  label: string;
  permission: ServicePermissionLevel;
  itemCount: number;
  lastSynced: number | null;
  status: 'included' | 'empty' | 'off';
  excerpt: string;
}

export interface CompiledLiveContextResult {
  promptBlock: string;
  estimatedTokens: number;
  charCount: number;
  hasAnyContext: boolean;
  proposeServices: ContextSourceKey[];
  sources: CompiledContextSourceReport[];
}

export const CONTEXT_SOURCE_META: Array<{
  key: ContextSourceKey;
  label: string;
  group: 'google' | 'personal';
  supportsActions: boolean;
  description: string;
}> = [
  {
    key: 'gmail',
    label: 'Gmail',
    group: 'google',
    supportsActions: true,
    description: 'Recent inbox summaries & composing drafts/emails',
  },
  {
    key: 'calendar',
    label: 'Google Calendar',
    group: 'google',
    supportsActions: true,
    description: 'Upcoming events & scheduling new calendar entries',
  },
  {
    key: 'tasks',
    label: 'Google Tasks',
    group: 'google',
    supportsActions: true,
    description: 'Active to-do items & creating/completing tasks',
  },
  {
    key: 'drive',
    label: 'Google Drive',
    group: 'google',
    supportsActions: false,
    description: 'Selected reference documents & exported plain text',
  },
  {
    key: 'contacts',
    label: 'Google Contacts',
    group: 'google',
    supportsActions: false,
    description: 'Names, emails, birthdays & relationships',
  },
  {
    key: 'icsCalendar',
    label: '.ics Calendar Feed',
    group: 'personal',
    supportsActions: false,
    description: 'Upcoming events from external iCalendar URL',
  },
  {
    key: 'github',
    label: 'GitHub Activity',
    group: 'personal',
    supportsActions: false,
    description: 'Recent pushed repositories & public activity events',
  },
  {
    key: 'localNotes',
    label: 'Local Notes (.md/.txt)',
    group: 'personal',
    supportsActions: false,
    description: 'Uploaded personal markdown or plain text notes',
  },
  {
    key: 'customWebhook',
    label: 'Custom REST Webhook',
    group: 'personal',
    supportsActions: false,
    description: 'Latest JSON or text payload returned by custom endpoint',
  },
];

export function resolveSoulPermissions(soul?: Pick<Soul, 'permissions'> | null): SoulServicePermissions {
  return {
    ...DEFAULT_SOUL_PERMISSIONS,
    ...(soul?.permissions || {}),
  };
}

function fmtShortTime(isoOrDate: string): string {
  if (!isoOrDate) return 'TBD';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return isoOrDate.slice(0, 32);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isLiveEventExpired(startIso: string, endIso: string | undefined, nowMs: number): boolean {
  if (endIso) {
    const endMs = new Date(endIso).getTime();
    if (!Number.isNaN(endMs)) return endMs <= nowMs;
  }
  const startMs = new Date(startIso).getTime();
  if (Number.isNaN(startMs)) return false;
  return startMs + 60 * 60000 <= nowMs;
}

export function compileLiveSoulContext(params: {
  soul: Pick<Soul, 'id' | 'name' | 'permissions'>;
  workspace?: WorkspaceContextSnapshot;
  personalContext?: PersonalContextHubState;
  selectedDriveIds?: string[];
}): CompiledLiveContextResult {
  const permissions = resolveSoulPermissions(params.soul);
  const workspace = params.workspace;
  const personal = params.personalContext;

  const sections: string[] = [];
  const reports: CompiledContextSourceReport[] = [];
  const proposeServices: ContextSourceKey[] = [];

  for (const meta of CONTEXT_SOURCE_META) {
    const level = permissions[meta.key] || 'off';
    if (level === 'propose_actions') {
      proposeServices.push(meta.key);
    }

    if (level === 'off') {
      reports.push({
        key: meta.key,
        label: meta.label,
        permission: 'off',
        itemCount: 0,
        lastSynced: null,
        status: 'off',
        excerpt: 'Disabled for this Soul',
      });
      continue;
    }

    let sectionBody = '';
    let itemCount = 0;
    let lastSynced: number | null = null;

    if (meta.key === 'gmail' && workspace) {
      const items = workspace.gmail.items.slice(0, 6);
      itemCount = items.length;
      lastSynced = workspace.gmail.lastSynced;
      if (items.length > 0) {
        sectionBody = items
          .map(
            (m) =>
              `- From: ${m.from} | Subject: "${m.subject}" | Snippet: ${m.snippet.slice(0, 140)}`
          )
          .join('\n');
      }
    } else if (meta.key === 'calendar' && workspace) {
      const nowMs = Date.now();
      const items = workspace.calendar.items
        .filter((e) => !isLiveEventExpired(e.start, e.end, nowMs))
        .slice(0, 8);
      itemCount = items.length;
      lastSynced = workspace.calendar.lastSynced;
      if (items.length > 0) {
        sectionBody = items
          .map(
            (e) =>
              `- ${fmtShortTime(e.start)}: ${e.summary}${e.location ? ` @ ${e.location}` : ''}`
          )
          .join('\n');
      }
    } else if (meta.key === 'tasks' && workspace) {
      const items = workspace.tasks.items.filter((t) => t.status !== 'completed').slice(0, 10);
      itemCount = items.length;
      lastSynced = workspace.tasks.lastSynced;
      if (items.length > 0) {
        sectionBody = items
          .map((t) => {
            const parsedMeta = parseTaskNotesMetadata(t.notes);
            const timeBit = parsedMeta.dueTime ? ` at ${formatTime12Hour(parsedMeta.dueTime)}` : '';
            const repeatBit = parsedMeta.recurrenceRule
              ? ` [${describeRRuleHuman(parsedMeta.recurrenceRule) || parsedMeta.recurrenceRule}]`
              : '';
            const noteBit = parsedMeta.cleanNotes ? ` — ${parsedMeta.cleanNotes.slice(0, 80)}` : '';
            return `- [id=${t.id}] ${t.title}${t.due ? ` (due ${fmtShortTime(t.due)}${timeBit})` : timeBit ? ` (${timeBit.trim()})` : ''}${repeatBit}${noteBit}`;
          })
          .join('\n');
      }
    } else if (meta.key === 'drive' && workspace) {
      const selectedSet = params.selectedDriveIds ? new Set(params.selectedDriveIds) : null;
      const items = workspace.drive.items.filter((f) =>
        selectedSet ? selectedSet.has(f.id) : Boolean(f.extractedText)
      );
      itemCount = items.length;
      lastSynced = workspace.drive.lastSynced;
      if (items.length > 0) {
        sectionBody = items
          .slice(0, 4)
          .map((f) => {
            const text = f.extractedText
              ? f.extractedText.slice(0, 1200).replace(/\s+/g, ' ')
              : '(Selected file; click Export Plain Text in Connected Accounts to load full content)';
            return `- Doc "${f.name}": ${text}`;
          })
          .join('\n');
      }
    } else if (meta.key === 'contacts' && workspace) {
      const items = workspace.contacts.items.slice(0, 15);
      itemCount = items.length;
      lastSynced = workspace.contacts.lastSynced;
      if (items.length > 0) {
        sectionBody = items
          .map((c) => {
            const bits = [c.displayName];
            if (c.email) bits.push(`<${c.email}>`);
            if (c.relation) bits.push(`(${c.relation})`);
            if (c.birthday) bits.push(`Bday: ${c.birthday}`);
            return `- ${bits.join(' ')}`;
          })
          .join('\n');
      }
    } else if (meta.key === 'icsCalendar' && personal?.icsCalendar) {
      const nowMs = Date.now();
      const items = (personal.icsCalendar.cachedEvents || [])
        .filter((ev) => !isLiveEventExpired(ev.start, ev.end, nowMs))
        .slice(0, 8);
      itemCount = items.length;
      lastSynced = personal.icsCalendar.lastSynced || null;
      if (items.length > 0) {
        const label = personal.icsCalendar.label || 'External Calendar';
        sectionBody = `Feed: ${label}\n` + items
          .map(
            (ev) =>
              `- ${fmtShortTime(ev.start)}: ${ev.summary}${ev.location ? ` @ ${ev.location}` : ''}`
          )
          .join('\n');
      }
    } else if (meta.key === 'github' && personal?.github?.cachedData) {
      const repos = personal.github.cachedData.repos.slice(0, 5);
      const evs = personal.github.cachedData.recentEvents.slice(0, 5);
      itemCount = repos.length + evs.length;
      lastSynced = personal.github.lastSynced || null;
      if (itemCount > 0) {
        const repoLines = repos.map(
          (r) =>
            `- Repo ${r.name}${r.language ? ` [${r.language}]` : ''} (pushed ${fmtShortTime(r.pushed_at)}): ${r.description || 'No description'}`
        );
        const evLines = evs.map(
          (e) => `- Event ${e.type} on ${e.repo} (${fmtShortTime(e.created_at)})`
        );
        sectionBody = [...repoLines, ...evLines].join('\n');
      }
    } else if (meta.key === 'localNotes' && personal?.localNotes) {
      const notes = personal.localNotes.slice(0, 5);
      itemCount = notes.length;
      lastSynced = notes.length > 0 ? Math.max(...notes.map((n) => n.lastModified)) : null;
      if (notes.length > 0) {
        sectionBody = notes
          .map((n) => `- Note "${n.name}": ${n.content.slice(0, 900).replace(/\s+/g, ' ')}`)
          .join('\n');
      }
    } else if (meta.key === 'customWebhook' && personal?.customWebhook) {
      const data = personal.customWebhook.cachedData?.trim() || '';
      lastSynced = personal.customWebhook.lastSynced || null;
      if (data) {
        itemCount = 1;
        sectionBody = data.slice(0, 1500);
      }
    }

    if (sectionBody) {
      sections.push(
        `### ${meta.label} (${level === 'propose_actions' ? 'Read & Propose Actions' : 'Read Only'})\n${wrapUntrustedExternalData(meta.key, sectionBody)}`
      );
      reports.push({
        key: meta.key,
        label: meta.label,
        permission: level,
        itemCount,
        lastSynced,
        status: 'included',
        excerpt: sectionBody.slice(0, 180),
      });
    } else {
      reports.push({
        key: meta.key,
        label: meta.label,
        permission: level,
        itemCount: 0,
        lastSynced,
        status: 'empty',
        excerpt: 'Permitted, waiting for live sync data',
      });
    }
  }

  const actionTypesAllowed: string[] = [];
  if (permissions.tasks === 'propose_actions') {
    actionTypesAllowed.push(
      'create_task (fields: type, title, notes?, due?)',
      'complete_task (fields: type, taskId, title?)'
    );
  }
  if (permissions.calendar === 'propose_actions') {
    actionTypesAllowed.push(
      'create_calendar_event (fields: type, title, start, end?, location?, description?)'
    );
  }
  if (permissions.gmail === 'propose_actions') {
    actionTypesAllowed.push(
      'gmail tools (preferred when available: gmail_compose_email, gmail_reply_email, gmail_forward_email — or legacy create_email_draft / send_email only if tools are unavailable)'
    );
  }

  const lines: string[] = [];
  if (sections.length > 0 || actionTypesAllowed.length > 0) {
    lines.push('[LIVE_USER_CONTEXT]');
    lines.push(
      'Verified live personal context scoped to this Soul. Reference naturally only when relevant to the conversation.'
    );
    if (sections.length > 0) {
      lines.push(sections.join('\n\n'));
    } else {
      lines.push('No live records currently synced in permitted sources.');
    }

    if (actionTypesAllowed.length > 0) {
      lines.push(
        `\n[ACTION_PROPOSAL_PROTOCOL]\nWhen native Workspace function-calling tools are available (gmail_*, calendar_*, tasks_*), ALWAYS call the native tool directly and NEVER duplicate it with a [[PROPOSED_ACTION]] block.\nOnly fall back to appending a [[PROPOSED_ACTION {"actionId":"act-1","type":"create_task","title":"...","due":"2026-12-08T17:00:00Z"}]] block at the VERY END of your message when native Workspace tools are unavailable.\nAllowed legacy fallback types for ${params.soul.name}:\n- ${actionTypesAllowed.join('\n- ')}\nNever fabricate action blocks if the user did not ask for an action.`
      );
    }
    lines.push('[/LIVE_USER_CONTEXT]');
  }

  const promptBlock = lines.join('\n');
  return {
    promptBlock,
    estimatedTokens: Math.ceil(promptBlock.length / 4),
    charCount: promptBlock.length,
    hasAnyContext: sections.length > 0,
    proposeServices,
    sources: reports,
  };
}

const ACTION_REQUIRED_SERVICE: Record<ProposedActionType, ContextSourceKey> = {
  create_task: 'tasks',
  complete_task: 'tasks',
  create_calendar_event: 'calendar',
  create_email_draft: 'gmail',
  send_email: 'gmail',
  gmail_compose_card: 'gmail',
  gmail_confirm_action: 'gmail',
  gmail_scope_upgrade: 'gmail',
  calendar_events_card: 'calendar',
  calendar_confirm_action: 'calendar',
  tasks_checklist_card: 'tasks',
  tasks_confirm_action: 'tasks',
  workspace_scope_upgrade: 'gmail',
};

function isValidActionPayload(raw: unknown): raw is ProposedActionPayload {
  if (!raw || typeof raw !== 'object') return false;
  const p = raw as Record<string, unknown>;
  if (typeof p.type !== 'string' || !(p.type in ACTION_REQUIRED_SERVICE)) {
    return false;
  }

  switch (p.type as ProposedActionType) {
    case 'create_task':
      return typeof p.title === 'string' && p.title.trim().length > 0;
    case 'complete_task':
      return typeof p.taskId === 'string' && p.taskId.trim().length > 0;
    case 'create_calendar_event':
      return (
        typeof p.title === 'string' &&
        p.title.trim().length > 0 &&
        typeof p.start === 'string' &&
        p.start.trim().length > 0
      );
    case 'create_email_draft':
    case 'send_email':
    case 'gmail_compose_card':
      return (
        (p.to === undefined || typeof p.to === 'string') &&
        typeof p.subject === 'string' &&
        typeof p.body === 'string'
      );
    case 'gmail_confirm_action':
      return typeof p.gmailAction === 'string' && typeof p.summary === 'string';
    case 'gmail_scope_upgrade':
      return typeof p.requiredScope === 'string';
    default:
      return false;
  }
}

export function parseActionProposalsFromReply(
  rawText: string,
  permissions?: SoulServicePermissions
): { cleanText: string; proposals: ProposedActionState[] } {
  const effectivePerms = permissions || DEFAULT_SOUL_PERMISSIONS;
  const proposals: ProposedActionState[] = [];
  const tagRegex = /\[\[PROPOSED_ACTION\s+(\{[\s\S]*?\})\s*\]\]/g;

  const cleanText = rawText
    .replace(tagRegex, (_fullMatch, jsonStr: string) => {
      try {
        const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && parsed.type === 'gmail_draft') {
          parsed.type = 'create_email_draft';
        }
        if (!isValidActionPayload(parsed)) return '';

        const requiredService = ACTION_REQUIRED_SERVICE[parsed.type];
        if (effectivePerms[requiredService] !== 'propose_actions') {
          return '';
        }

        const id =
          typeof parsed.actionId === 'string' && parsed.actionId.trim()
            ? parsed.actionId.trim()
            : `act-${Date.now().toString(36)}-${proposals.length + 1}`;

        const normalizedPayload: ProposedActionPayload = {
          ...parsed,
          actionId: id,
          ...(parsed.type === 'create_email_draft' || parsed.type === 'send_email'
            ? { to: sanitizeEmailRecipient(parsed.to) }
            : {}),
        };

        proposals.push({
          id,
          payload: normalizedPayload,
          status: 'pending',
        });
      } catch {
        // Malformed JSON block stripped silently
      }
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { cleanText, proposals };
}
