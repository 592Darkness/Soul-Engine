import {
  fetchWithGoogleAuth,
  getValidGoogleAccessToken,
  addDiagnosticLog,
} from '../utils/googleOAuthManager';
import { getSafeLocalStorage, readSafeStorageItem, writeSafeStorageItem } from '../utils/safeStorage';

// ============================================================================
// Types for Live Google Workspace Context & Actions
// ============================================================================
export interface GmailMessageSummary {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  date: string;
  snippet: string;
}

export interface GoogleCalendarEventItem {
  id: string;
  summary: string;
  start: string; // ISO string
  end: string; // ISO string
  location?: string;
  description?: string;
  htmlLink?: string;
}

export interface GoogleTaskItem {
  id: string;
  title: string;
  notes?: string;
  due?: string; // ISO string
  status: 'needsAction' | 'completed';
  updated: string;
}

export interface GoogleDriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  extractedText?: string;
}

export interface GoogleContactItem {
  resourceName: string;
  displayName: string;
  email?: string;
  phone?: string;
  relation?: string;
  birthday?: string;
}

export interface WorkspaceContextSnapshot {
  gmail: { items: GmailMessageSummary[]; lastSynced: number | null; error?: string };
  calendar: { items: GoogleCalendarEventItem[]; lastSynced: number | null; error?: string };
  tasks: { items: GoogleTaskItem[]; lastSynced: number | null; error?: string };
  drive: {
    items: GoogleDriveFileItem[];
    selectedIds?: string[];
    lastSynced: number | null;
    error?: string;
  };
  contacts: { items: GoogleContactItem[]; lastSynced: number | null; error?: string };
}

const CACHE_STORAGE_KEY = 'soul_engine_workspace_context_cache';

function loadCachedSnapshot(): WorkspaceContextSnapshot {
  const empty: WorkspaceContextSnapshot = {
    gmail: { items: [], lastSynced: null },
    calendar: { items: [], lastSynced: null },
    tasks: { items: [], lastSynced: null },
    drive: { items: [], selectedIds: [], lastSynced: null },
    contacts: { items: [], lastSynced: null },
  };
  const stored = readSafeStorageItem(getSafeLocalStorage(), CACHE_STORAGE_KEY);
  if (stored) {
    try {
      const parsed = JSON.parse(stored) as Partial<WorkspaceContextSnapshot>;
      return {
        gmail: { items: [], lastSynced: null, ...(parsed.gmail || {}) },
        calendar: { items: [], lastSynced: null, ...(parsed.calendar || {}) },
        tasks: { items: [], lastSynced: null, ...(parsed.tasks || {}) },
        drive: { items: [], selectedIds: [], lastSynced: null, ...(parsed.drive || {}) },
        contacts: { items: [], lastSynced: null, ...(parsed.contacts || {}) },
      };
    } catch {
      // ignore
    }
  }
  return empty;
}

let activeSnapshot: WorkspaceContextSnapshot = loadCachedSnapshot();
const snapshotListeners = new Set<(snapshot: WorkspaceContextSnapshot) => void>();

function persistSnapshot() {
  writeSafeStorageItem(getSafeLocalStorage(), CACHE_STORAGE_KEY, JSON.stringify(activeSnapshot));
  snapshotListeners.forEach((cb) => {
    try {
      cb({ ...activeSnapshot });
    } catch (e) {
      console.error('Workspace snapshot listener error:', e);
    }
  });
}

export function subscribeWorkspaceSnapshot(
  cb: (snapshot: WorkspaceContextSnapshot) => void
): () => void {
  snapshotListeners.add(cb);
  cb({ ...activeSnapshot });
  return () => {
    snapshotListeners.delete(cb);
  };
}

export function getWorkspaceSnapshot(): WorkspaceContextSnapshot {
  return { ...activeSnapshot };
}

// ============================================================================
// RFC 2822 base64url Email Encoding (UTF-8 Safe in Node & Browser)
// ============================================================================
export function base64UrlEncode(str: string): string {
  let base64 = '';
  if (typeof Buffer !== 'undefined') {
    base64 = Buffer.from(str, 'utf-8').toString('base64');
  } else {
    base64 = btoa(unescape(encodeURIComponent(str)));
  }
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAMED_EMAIL_REGEX = /^[^<>]*<\s*([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)\s*>$/;
const PLACEHOLDER_RECIPIENT_PATTERNS = [
  /^(none|n\/a|na|tbd|todo|null|undefined|unknown|blank|empty)$/i,
  /^(recipient\s*(needed|required|tbd|email|unknown|address)?|insert\s*(recipient\s*)?email(\s*address)?|enter\s*(recipient\s*)?email|email\s*(needed|tbd|here|address)|no\s*recipient(\s*yet)?|optional\s*recipient(\s*email)?)$/i,
];

export function sanitizeEmailRecipient(rawTo: unknown): string {
  if (typeof rawTo !== 'string') return '';
  const singleLine = rawTo.replace(/[\r\n]+/g, ' ').trim();
  if (!singleLine) return '';

  const hadBrackets = /\[[^\]]*\]/.test(singleLine);
  const cleaned = singleLine
    .replace(/<\s*\[[^\]]*\]\s*>/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .trim();

  const unwrapped = cleaned.replace(/^[<(]+|[>)]+$/g, '').trim();
  if (!unwrapped) return '';

  if (PLACEHOLDER_RECIPIENT_PATTERNS.some((re) => re.test(unwrapped))) {
    return '';
  }

  if (hadBrackets && !/@/.test(cleaned)) {
    return '';
  }

  return cleaned;
}

export function isValidEmailAddress(rawTo: unknown): boolean {
  const cleaned = sanitizeEmailRecipient(rawTo);
  if (!cleaned) return false;
  if (SIMPLE_EMAIL_REGEX.test(cleaned)) return true;
  const match = cleaned.match(NAMED_EMAIL_REGEX);
  return Boolean(match && SIMPLE_EMAIL_REGEX.test(match[1]));
}

function sanitizeRfc2822Header(val: string): string {
  return String(val || '').replace(/[\r\n]+/g, ' ').trim();
}

export function encodeRfc2822Message(params: {
  to?: string;
  subject: string;
  body: string;
  from?: string;
}): string {
  const lines: string[] = [];
  if (params.from) lines.push(`From: ${sanitizeRfc2822Header(params.from)}`);
  const cleanTo = sanitizeEmailRecipient(params.to);
  if (cleanTo && isValidEmailAddress(cleanTo)) {
    lines.push(`To: ${sanitizeRfc2822Header(cleanTo)}`);
  }
  lines.push(`Subject: ${sanitizeRfc2822Header(params.subject)}`);
  lines.push('MIME-Version: 1.0');
  lines.push('Content-Type: text/plain; charset="UTF-8"');
  lines.push('');
  lines.push(params.body);

  const rawMessage = lines.join('\r\n');
  return base64UrlEncode(rawMessage);
}

// ============================================================================
// 1. Gmail REST Connector (Read Inbox, Create Draft, Send Message)
// ============================================================================
const GMAIL_READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';

export async function fetchGmailInbox(maxResults = 10): Promise<GmailMessageSummary[]> {
  addDiagnosticLog({
    type: 'api_call',
    service: 'gmail',
    message: `Fetching top ${maxResults} Gmail inbox messages`,
  });

  const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}&q=in:inbox`;
  const listResp = await fetchWithGoogleAuth(listUrl, {}, [GMAIL_READ_SCOPE]);

  if (!listResp.ok) {
    const errText = await listResp.text();
    const msg = `Gmail list failed (${listResp.status}): ${errText.slice(0, 160)}`;
    activeSnapshot.gmail.error = msg;
    persistSnapshot();
    throw new Error(msg);
  }

  const listData = (await listResp.json()) as { messages?: Array<{ id: string; threadId: string }> };
  const rawList = listData.messages || [];

  if (rawList.length === 0) {
    activeSnapshot.gmail = { items: [], lastSynced: Date.now(), error: undefined };
    persistSnapshot();
    return [];
  }

  // Hydrate metadata headers (From, Subject, Date) and snippet for each message
  const items: GmailMessageSummary[] = [];
  await Promise.all(
    rawList.slice(0, maxResults).map(async (msg) => {
      try {
        const itemUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`;
        const itemResp = await fetchWithGoogleAuth(itemUrl, {}, [GMAIL_READ_SCOPE]);
        if (!itemResp.ok) return;

        const data = (await itemResp.json()) as {
          id: string;
          threadId: string;
          snippet?: string;
          payload?: {
            headers?: Array<{ name: string; value: string }>;
          };
        };

        const headers = data.payload?.headers || [];
        const fromHeader = headers.find((h) => h.name.toLowerCase() === 'from')?.value || 'Unknown Sender';
        const subjectHeader = headers.find((h) => h.name.toLowerCase() === 'subject')?.value || '(No Subject)';
        const dateHeader = headers.find((h) => h.name.toLowerCase() === 'date')?.value || '';

        items.push({
          id: data.id,
          threadId: data.threadId,
          from: fromHeader,
          subject: subjectHeader,
          date: dateHeader,
          snippet: data.snippet || '',
        });
      } catch {
        // Individual message hydration fail soft
      }
    })
  );

  activeSnapshot.gmail = {
    items,
    lastSynced: Date.now(),
    error: undefined,
  };
  persistSnapshot();

  addDiagnosticLog({
    type: 'api_call',
    service: 'gmail',
    message: `Successfully synced ${items.length} Gmail inbox messages.`,
  });

  return items;
}

/**
 * Fetches a lightweight snapshot of the top 3-5 recent unread/important Gmail messages
 * using silent auth (no popup). Returns '' if unauthenticated, offline, or empty.
 */
export async function fetchUrgentUnreadGmailSummary(maxResults = 5): Promise<string> {
  try {
    const token = await getValidGoogleAccessToken([GMAIL_READ_SCOPE], {
      allowInteractivePopup: false,
    });
    if (!token) return '';

    const cap = Math.max(1, Math.min(5, maxResults));
    const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${cap}&q=${encodeURIComponent('in:inbox is:unread')}`;
    const listResp = await fetch(listUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!listResp.ok) return '';

    const listData = (await listResp.json()) as {
      messages?: Array<{ id: string; threadId: string }>;
    };
    const rawList = listData.messages || [];
    if (rawList.length === 0) return '';

    const entries = await Promise.all(
      rawList.slice(0, cap).map(async (msg) => {
        try {
          const itemUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`;
          const itemResp = await fetch(itemUrl, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!itemResp.ok) return null;
          const data = (await itemResp.json()) as {
            snippet?: string;
            labelIds?: string[];
            payload?: { headers?: Array<{ name: string; value: string }> };
          };
          const headers = data.payload?.headers || [];
          const from = headers.find((h) => h.name.toLowerCase() === 'from')?.value || 'Unknown Sender';
          const subject = headers.find((h) => h.name.toLowerCase() === 'subject')?.value || '(No Subject)';
          const isImportant = Array.isArray(data.labelIds) && data.labelIds.includes('IMPORTANT');
          const snippet = (data.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 100);
          return `- ${isImportant ? '[IMPORTANT] ' : ''}From: ${from} | Subject: ${subject}${snippet ? ` | Preview: ${snippet}` : ''}`;
        } catch {
          return null;
        }
      })
    );

    const lines = entries.filter((line): line is string => Boolean(line));
    return lines.join('\n');
  } catch {
    return '';
  }
}

export async function createGmailDraft(params: {
  to?: string;
  subject: string;
  body: string;
}): Promise<{ draftId: string; messageId: string }> {
  const cleanTo = sanitizeEmailRecipient(params.to);
  addDiagnosticLog({
    type: 'api_call',
    service: 'gmail',
    message: `Creating Gmail draft${cleanTo ? ` for "${cleanTo}"` : ' (no recipient)'} - Subject: "${params.subject}"`,
  });

  const raw = encodeRfc2822Message({ ...params, to: cleanTo });
  const resp = await fetchWithGoogleAuth(
    'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { raw } }),
    },
    [GMAIL_COMPOSE_SCOPE]
  );

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Failed to create Gmail draft (${resp.status}): ${errText.slice(0, 160)}`);
  }

  const data = (await resp.json()) as { id: string; message?: { id: string } };
  addDiagnosticLog({
    type: 'api_call',
    service: 'gmail',
    message: `Created Gmail draft ${data.id}.`,
  });

  return { draftId: data.id, messageId: data.message?.id || '' };
}

export async function sendGmailMessage(params: {
  to: string;
  subject: string;
  body: string;
}): Promise<{ messageId: string }> {
  const cleanTo = sanitizeEmailRecipient(params.to);
  if (!cleanTo || !isValidEmailAddress(cleanTo)) {
    throw new Error('A valid recipient email address is required to send an email.');
  }

  addDiagnosticLog({
    type: 'api_call',
    service: 'gmail',
    message: `Sending real Gmail message to "${cleanTo}" - Subject: "${params.subject}"`,
  });

  const raw = encodeRfc2822Message({ ...params, to: cleanTo });
  const resp = await fetchWithGoogleAuth(
    'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
    },
    [GMAIL_COMPOSE_SCOPE]
  );

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Failed to send email (${resp.status}): ${errText.slice(0, 160)}`);
  }

  const data = (await resp.json()) as { id: string };
  addDiagnosticLog({
    type: 'api_call',
    service: 'gmail',
    message: `Email successfully sent! Message ID: ${data.id}`,
  });

  return { messageId: data.id };
}

// ============================================================================
// 2. Google Calendar REST Connector (Fetch Events, Create Event)
// ============================================================================
const CALENDAR_READ_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
const CALENDAR_WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

export async function fetchGoogleCalendarEvents(options?: {
  timeMin?: string;
  timeMax?: string;
  maxResults?: number;
}): Promise<GoogleCalendarEventItem[]> {
  addDiagnosticLog({
    type: 'api_call',
    service: 'calendar',
    message: 'Fetching upcoming Google Calendar events',
  });

  const now = new Date();
  const timeMin = options?.timeMin || new Date(now.getTime() - 3600000).toISOString();
  const timeMax = options?.timeMax || new Date(now.getTime() + 14 * 86400000).toISOString();
  const maxResults = options?.maxResults || 20;

  const params = new URLSearchParams({
    timeMin,
    timeMax,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(maxResults),
  });

  const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`;
  const resp = await fetchWithGoogleAuth(url, {}, [CALENDAR_READ_SCOPE]);

  if (!resp.ok) {
    const errText = await resp.text();
    const msg = `Calendar fetch failed (${resp.status}): ${errText.slice(0, 160)}`;
    activeSnapshot.calendar.error = msg;
    persistSnapshot();
    throw new Error(msg);
  }

  const data = (await resp.json()) as {
    items?: Array<{
      id: string;
      summary?: string;
      description?: string;
      location?: string;
      htmlLink?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
    }>;
  };

  const items: GoogleCalendarEventItem[] = (data.items || [])
    .filter((e) => e.start?.dateTime || e.start?.date)
    .map((e) => ({
      id: e.id,
      summary: e.summary || '(Untitled Event)',
      start: e.start?.dateTime || new Date(`${e.start?.date}T00:00:00`).toISOString(),
      end: e.end?.dateTime || new Date(`${e.end?.date}T23:59:59`).toISOString(),
      location: e.location,
      description: e.description,
      htmlLink: e.htmlLink,
    }));

  activeSnapshot.calendar = {
    items,
    lastSynced: Date.now(),
    error: undefined,
  };
  persistSnapshot();

  addDiagnosticLog({
    type: 'api_call',
    service: 'calendar',
    message: `Synced ${items.length} Google Calendar events.`,
  });

  return items;
}

export async function createGoogleCalendarEvent(params: {
  title: string;
  start: string;
  end?: string;
  description?: string;
  location?: string;
}): Promise<{ id: string; htmlLink?: string }> {
  addDiagnosticLog({
    type: 'api_call',
    service: 'calendar',
    message: `Scheduling Calendar event: "${params.title}" at ${params.start}`,
  });

  const startMs = new Date(params.start).getTime();
  const endISO =
    params.end ||
    new Date((Number.isNaN(startMs) ? Date.now() : startMs) + 60 * 60000).toISOString();

  const resp = await fetchWithGoogleAuth(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary: params.title,
        description: params.description,
        location: params.location,
        start: { dateTime: new Date(params.start).toISOString() },
        end: { dateTime: new Date(endISO).toISOString() },
      }),
    },
    [CALENDAR_WRITE_SCOPE]
  );

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Failed to schedule Calendar event (${resp.status}): ${errText.slice(0, 160)}`);
  }

  const created = (await resp.json()) as { id: string; htmlLink?: string };
  addDiagnosticLog({
    type: 'api_call',
    service: 'calendar',
    message: `Successfully created Calendar event ID ${created.id}.`,
  });

  // Re-sync calendar events in background
  void fetchGoogleCalendarEvents().catch(() => {});

  return created;
}

// ============================================================================
// 3. Google Tasks REST Connector (Fetch, Create, Complete)
// ============================================================================
const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';

export async function fetchGoogleTasks(showCompleted = false): Promise<GoogleTaskItem[]> {
  addDiagnosticLog({
    type: 'api_call',
    service: 'tasks',
    message: 'Fetching active Google Tasks',
  });

  const url = `https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=${showCompleted}&maxResults=30`;
  const resp = await fetchWithGoogleAuth(url, {}, [TASKS_SCOPE]);

  if (!resp.ok) {
    const errText = await resp.text();
    const msg = `Tasks fetch failed (${resp.status}): ${errText.slice(0, 160)}`;
    activeSnapshot.tasks.error = msg;
    persistSnapshot();
    throw new Error(msg);
  }

  const data = (await resp.json()) as {
    items?: Array<{
      id: string;
      title?: string;
      notes?: string;
      due?: string;
      status?: string;
      updated?: string;
    }>;
  };

  const items: GoogleTaskItem[] = (data.items || []).map((t) => ({
    id: t.id,
    title: t.title || '(Untitled Task)',
    notes: t.notes,
    due: t.due,
    status: (t.status === 'completed' ? 'completed' : 'needsAction') as 'needsAction' | 'completed',
    updated: t.updated || new Date().toISOString(),
  }));

  activeSnapshot.tasks = {
    items,
    lastSynced: Date.now(),
    error: undefined,
  };
  persistSnapshot();

  addDiagnosticLog({
    type: 'api_call',
    service: 'tasks',
    message: `Synced ${items.length} Google Tasks.`,
  });

  return items;
}

export async function createGoogleTask(params: {
  title: string;
  notes?: string;
  due?: string;
}): Promise<GoogleTaskItem> {
  addDiagnosticLog({
    type: 'api_call',
    service: 'tasks',
    message: `Creating Google Task: "${params.title}"`,
  });

  const dueISO = params.due ? new Date(params.due).toISOString() : undefined;

  const resp = await fetchWithGoogleAuth(
    'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: params.title,
        notes: params.notes,
        ...(dueISO ? { due: dueISO } : {}),
      }),
    },
    [TASKS_SCOPE]
  );

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Failed to create task (${resp.status}): ${errText.slice(0, 160)}`);
  }

  const created = (await resp.json()) as {
    id: string;
    title: string;
    notes?: string;
    due?: string;
    status: string;
    updated: string;
  };

  const item: GoogleTaskItem = {
    id: created.id,
    title: created.title,
    notes: created.notes,
    due: created.due,
    status: created.status === 'completed' ? 'completed' : 'needsAction',
    updated: created.updated,
  };

  // Add to local snapshot
  activeSnapshot.tasks.items.unshift(item);
  persistSnapshot();

  addDiagnosticLog({
    type: 'api_call',
    service: 'tasks',
    message: `Created task "${item.title}" (ID: ${item.id}).`,
  });

  return item;
}

export async function completeGoogleTask(taskId: string): Promise<GoogleTaskItem> {
  addDiagnosticLog({
    type: 'api_call',
    service: 'tasks',
    message: `Marking task ${taskId} as completed.`,
  });

  const resp = await fetchWithGoogleAuth(
    `https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/${encodeURIComponent(taskId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'completed' }),
    },
    [TASKS_SCOPE]
  );

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Failed to complete task (${resp.status}): ${errText.slice(0, 160)}`);
  }

  const updated = (await resp.json()) as GoogleTaskItem;
  activeSnapshot.tasks.items = activeSnapshot.tasks.items.map((t) =>
    t.id === taskId ? { ...t, status: 'completed' } : t
  );
  persistSnapshot();

  return updated;
}

// ============================================================================
// 4. Google Drive REST Connector (List Recent Files, Plain Text Export)
// ============================================================================
const DRIVE_READ_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

export function toggleSelectedDriveFileId(fileId: string): string[] {
  const current = new Set(activeSnapshot.drive.selectedIds || []);
  if (current.has(fileId)) {
    current.delete(fileId);
  } else {
    current.add(fileId);
  }
  const updated = Array.from(current);
  activeSnapshot.drive = {
    ...activeSnapshot.drive,
    selectedIds: updated,
  };
  persistSnapshot();
  return updated;
}

export async function fetchGoogleDriveFiles(pageSize = 10): Promise<GoogleDriveFileItem[]> {
  addDiagnosticLog({
    type: 'api_call',
    service: 'drive',
    message: 'Listing recent non-trashed Google Drive files',
  });

  const params = new URLSearchParams({
    pageSize: String(pageSize),
    fields: 'files(id,name,mimeType,modifiedTime)',
    q: 'trashed=false',
    orderBy: 'modifiedTime desc',
  });

  const url = `https://www.googleapis.com/drive/v3/files?${params.toString()}`;
  const resp = await fetchWithGoogleAuth(url, {}, [DRIVE_READ_SCOPE]);

  if (!resp.ok) {
    const errText = await resp.text();
    const msg = `Drive list failed (${resp.status}): ${errText.slice(0, 160)}`;
    activeSnapshot.drive.error = msg;
    persistSnapshot();
    throw new Error(msg);
  }

  const data = (await resp.json()) as { files?: GoogleDriveFileItem[] };
  const prevById = new Map(activeSnapshot.drive.items.map((f) => [f.id, f]));
  const items = (data.files || []).map((f) => {
    const existing = prevById.get(f.id);
    return existing?.extractedText ? { ...f, extractedText: existing.extractedText } : f;
  });

  activeSnapshot.drive = {
    items,
    selectedIds: activeSnapshot.drive.selectedIds || [],
    lastSynced: Date.now(),
    error: undefined,
  };
  persistSnapshot();

  addDiagnosticLog({
    type: 'api_call',
    service: 'drive',
    message: `Synced ${items.length} Google Drive files.`,
  });

  return items;
}

export async function exportGoogleDriveFileText(
  fileId: string,
  mimeType = 'text/plain'
): Promise<string> {
  addDiagnosticLog({
    type: 'api_call',
    service: 'drive',
    message: `Exporting text from Drive file ${fileId}`,
  });

  let url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(mimeType)}`;
  let resp = await fetchWithGoogleAuth(url, {}, [DRIVE_READ_SCOPE]);

  // If export not supported for this mimeType, try direct media download
  if (!resp.ok && (resp.status === 400 || resp.status === 403)) {
    url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
    resp = await fetchWithGoogleAuth(url, {}, [DRIVE_READ_SCOPE]);
  }

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Failed to export Drive file (${resp.status}): ${errText.slice(0, 160)}`);
  }

  const text = (await resp.text()).slice(0, 50000); // 50k char safety limit for context

  // Store in cache for this file
  activeSnapshot.drive.items = activeSnapshot.drive.items.map((f) =>
    f.id === fileId ? { ...f, extractedText: text } : f
  );
  persistSnapshot();

  addDiagnosticLog({
    type: 'api_call',
    service: 'drive',
    message: `Exported ${text.length} chars from Drive file ${fileId}.`,
  });

  return text;
}

// ============================================================================
// 5. Google Contacts (People API) REST Connector
// ============================================================================
const CONTACTS_READ_SCOPE = 'https://www.googleapis.com/auth/contacts.readonly';

export async function fetchGoogleContacts(pageSize = 100): Promise<GoogleContactItem[]> {
  addDiagnosticLog({
    type: 'api_call',
    service: 'contacts',
    message: 'Fetching connections from Google People API',
  });

  const params = new URLSearchParams({
    personFields: 'names,emailAddresses,phoneNumbers,birthdays,relations',
    pageSize: String(pageSize),
  });

  const url = `https://people.googleapis.com/v1/people/me/connections?${params.toString()}`;
  const resp = await fetchWithGoogleAuth(url, {}, [CONTACTS_READ_SCOPE]);

  if (!resp.ok) {
    const errText = await resp.text();
    const msg = `Contacts fetch failed (${resp.status}): ${errText.slice(0, 160)}`;
    activeSnapshot.contacts.error = msg;
    persistSnapshot();
    throw new Error(msg);
  }

  const data = (await resp.json()) as {
    connections?: Array<{
      resourceName?: string;
      names?: Array<{ displayName?: string }>;
      emailAddresses?: Array<{ value?: string }>;
      phoneNumbers?: Array<{ value?: string }>;
      relations?: Array<{ person?: string; type?: string }>;
      birthdays?: Array<{ date?: { year?: number; month?: number; day?: number } }>;
    }>;
  };

  const items: GoogleContactItem[] = (data.connections || []).map((c) => {
    const name = c.names?.[0]?.displayName || 'Contact';
    const email = c.emailAddresses?.[0]?.value;
    const phone = c.phoneNumbers?.[0]?.value;
    const relation = c.relations?.[0]
      ? `${c.relations[0].type || 'Relation'}: ${c.relations[0].person || ''}`
      : undefined;
    const bday = c.birthdays?.[0]?.date;
    const birthdayStr = bday && bday.month && bday.day ? `${bday.month}/${bday.day}${bday.year ? `/${bday.year}` : ''}` : undefined;

    return {
      resourceName: c.resourceName || '',
      displayName: name,
      email,
      phone,
      relation,
      birthday: birthdayStr,
    };
  });

  activeSnapshot.contacts = {
    items,
    lastSynced: Date.now(),
    error: undefined,
  };
  persistSnapshot();

  addDiagnosticLog({
    type: 'api_call',
    service: 'contacts',
    message: `Synced ${items.length} Google Contacts.`,
  });

  return items;
}

// ============================================================================
// Sync All Google Workspace Services
// ============================================================================
export async function syncAllWorkspaceContext(): Promise<WorkspaceContextSnapshot> {
  addDiagnosticLog({
    type: 'api_call',
    message: 'Starting batch sync across all connected Google Workspace services',
  });

  const results = await Promise.allSettled([
    fetchGmailInbox(10),
    fetchGoogleCalendarEvents(),
    fetchGoogleTasks(false),
    fetchGoogleDriveFiles(10),
    fetchGoogleContacts(100),
  ]);

  addDiagnosticLog({
    type: 'api_call',
    message: `Completed Workspace batch sync: ${
      results.filter((r) => r.status === 'fulfilled').length
    } succeeded, ${results.filter((r) => r.status === 'rejected').length} failed.`,
  });

  return { ...activeSnapshot };
}
