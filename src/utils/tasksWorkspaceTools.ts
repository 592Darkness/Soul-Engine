import {
  getOrRefreshWorkspaceTokenForUser,
  stripWorkspaceSecretsFromClientResponse,
  type WorkspaceServerDeps,
} from './googleWorkspaceServer.ts';

export const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';

const TASKS_API_BASE = 'https://tasks.googleapis.com/tasks/v1';

const METADATA_HEADER = '[Soul Schedule]';

export class TasksInsufficientScopeError extends Error {
  readonly requiredScope: string;
  readonly insufficientScope = true;

  constructor(
    message = 'Google Tasks permission (tasks) is required to read or update your task lists.',
    requiredScope = TASKS_SCOPE
  ) {
    super(message);
    this.name = 'TasksInsufficientScopeError';
    this.requiredScope = requiredScope;
  }
}

export interface GoogleTaskListSummary {
  id: string;
  title: string;
  updated?: string;
}

export interface NormalizedGoogleTask {
  id: string;
  tasklistId: string;
  title: string;
  notes?: string;
  status: 'needsAction' | 'completed';
  dueDate?: string; // YYYY-MM-DD
  dueTime?: string; // HH:MM
  due?: string; // raw RFC 3339 from API
  completed?: string;
  parent?: string;
  position?: string;
  updated?: string;
  recurrenceRule?: string;
  recurrenceSummary?: string;
  matchedOccurrenceDate?: string;
}

export interface TasksChecklistCardAction {
  type: 'tasks_checklist_card';
  mode: 'list' | 'created' | 'updated';
  title: string;
  tasklistId: string;
  tasks: NormalizedGoogleTask[];
}

export interface TasksConfirmAction {
  type: 'tasks_confirm_action';
  action: 'delete_task';
  title: string;
  summary: string;
  tasklistId: string;
  taskId: string;
  taskPreview?: NormalizedGoogleTask;
}

export interface TasksScopeUpgradeAction {
  type: 'workspace_scope_upgrade';
  service: 'tasks';
  requiredScope: string;
  message: string;
  needsReconnect?: boolean;
}

export type TasksUiAction =
  | TasksChecklistCardAction
  | TasksConfirmAction
  | TasksScopeUpgradeAction;

interface RawGoogleTask {
  id?: string;
  title?: string;
  notes?: string;
  status?: string;
  due?: string;
  completed?: string;
  parent?: string;
  position?: string;
  updated?: string;
}

const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
const WEEKDAY_NAMES: Record<string, string> = {
  SU: 'Sun',
  MO: 'Mon',
  TU: 'Tue',
  WE: 'Wed',
  TH: 'Thu',
  FR: 'Fri',
  SA: 'Sat',
};

export function normalizeRRuleString(raw?: string): string | undefined {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return undefined;
  return /^RRULE:/i.test(trimmed) ? trimmed.toUpperCase() : `RRULE:${trimmed.toUpperCase()}`;
}

export function normalizeDueTimeString(raw?: string): string | undefined {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return undefined;
  const match = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(am|pm))?$/i);
  if (!match) return undefined;
  let hour = Number(match[1]);
  const minute = Math.max(0, Math.min(59, Number(match[2])));
  const ampm = match[3]?.toLowerCase();
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  hour = Math.max(0, Math.min(23, hour));
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function formatTime12Hour(hhmm: string): string {
  const normalized = normalizeDueTimeString(hhmm);
  if (!normalized) return hhmm;
  const [hStr, mStr] = normalized.split(':');
  const h = Number(hStr);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mStr} ${suffix}`;
}

export function describeRRuleHuman(rrule?: string): string | undefined {
  const normalized = normalizeRRuleString(rrule);
  if (!normalized) return undefined;
  const body = normalized.replace(/^RRULE:/i, '');
  const kv = new Map<string, string>();
  for (const part of body.split(';')) {
    const [k, v] = part.split('=');
    if (k && v) kv.set(k.trim().toUpperCase(), v.trim().toUpperCase());
  }
  const freq = kv.get('FREQ');
  const interval = Math.max(1, Number(kv.get('INTERVAL') || '1') || 1);
  const byDay = kv.get('BYDAY');

  const unitMap: Record<string, string> = {
    DAILY: interval === 1 ? 'day' : 'days',
    WEEKLY: interval === 1 ? 'week' : 'weeks',
    MONTHLY: interval === 1 ? 'month' : 'months',
    YEARLY: interval === 1 ? 'year' : 'years',
  };
  if (!freq || !unitMap[freq]) return body;

  const base = interval === 1 ? `Every ${unitMap[freq]}` : `Every ${interval} ${unitMap[freq]}`;
  if (byDay) {
    const dayLabels = byDay
      .split(',')
      .map((d) => WEEKDAY_NAMES[d.slice(-2)] || d)
      .join(', ');
    return `${base} on ${dayLabels}`;
  }
  return base;
}

export function parseTaskNotesMetadata(rawNotes?: string): {
  cleanNotes: string;
  dueTime?: string;
  recurrenceRule?: string;
} {
  const text = typeof rawNotes === 'string' ? rawNotes : '';
  const markerIdx = text.lastIndexOf(METADATA_HEADER);
  if (markerIdx === -1) {
    return { cleanNotes: text.trim() };
  }

  const head = text.slice(0, markerIdx).trim();
  const tail = text.slice(markerIdx + METADATA_HEADER.length);
  let dueTime: string | undefined;
  let recurrenceRule: string | undefined;

  for (const line of tail.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^Time:/i.test(trimmed)) {
      dueTime = normalizeDueTimeString(trimmed.replace(/^Time:/i, '').trim());
    } else if (/^Repeat:/i.test(trimmed)) {
      recurrenceRule = normalizeRRuleString(trimmed.replace(/^Repeat:/i, '').trim());
    }
  }

  return {
    cleanNotes: head,
    ...(dueTime ? { dueTime } : {}),
    ...(recurrenceRule ? { recurrenceRule } : {}),
  };
}

export function serializeTaskNotesMetadata(params: {
  notes?: string;
  dueTime?: string;
  recurrenceRule?: string;
}): string | undefined {
  const cleanNotes = (params.notes || '').trim();
  const dueTime = normalizeDueTimeString(params.dueTime);
  const recurrenceRule = normalizeRRuleString(params.recurrenceRule);

  const metaLines: string[] = [];
  if (dueTime) metaLines.push(`Time: ${dueTime}`);
  if (recurrenceRule) metaLines.push(`Repeat: ${recurrenceRule}`);

  if (metaLines.length === 0) {
    return cleanNotes || undefined;
  }

  const metaBlock = `${METADATA_HEADER}\n${metaLines.join('\n')}`;
  return cleanNotes ? `${cleanNotes}\n\n${metaBlock}` : metaBlock;
}

function parseDateKeyToUtcDate(dateKey: string): Date | null {
  const match = String(dateKey || '').trim().slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function formatUtcDateKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function parseRRuleFields(rrule: string): {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY' | null;
  interval: number;
  byDay: string[];
  byMonthDay: number[];
  untilDateKey?: string;
  count?: number;
} {
  const body = rrule.replace(/^RRULE:/i, '');
  const map = new Map<string, string>();
  for (const seg of body.split(';')) {
    const [k, v] = seg.split('=');
    if (k && v) map.set(k.trim().toUpperCase(), v.trim().toUpperCase());
  }
  const freqRaw = map.get('FREQ');
  const freq =
    freqRaw === 'DAILY' || freqRaw === 'WEEKLY' || freqRaw === 'MONTHLY' || freqRaw === 'YEARLY'
      ? freqRaw
      : null;
  const interval = Math.max(1, Number(map.get('INTERVAL') || '1') || 1);
  const byDay = (map.get('BYDAY') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const byMonthDay = (map.get('BYMONTHDAY') || '')
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 31);
  const untilRaw = map.get('UNTIL');
  let untilDateKey: string | undefined;
  if (untilRaw && /^(\d{4})(\d{2})(\d{2})/.test(untilRaw)) {
    untilDateKey = `${untilRaw.slice(0, 4)}-${untilRaw.slice(4, 6)}-${untilRaw.slice(6, 8)}`;
  } else if (untilRaw && /^\d{4}-\d{2}-\d{2}/.test(untilRaw)) {
    untilDateKey = untilRaw.slice(0, 10);
  }
  const countRaw = Number(map.get('COUNT'));
  const count = Number.isFinite(countRaw) && countRaw > 0 ? countRaw : undefined;
  return { freq, interval, byDay, byMonthDay, untilDateKey, count };
}

function dayMatchesRRuleCandidate(
  candidate: Date,
  anchor: Date,
  parsed: ReturnType<typeof parseRRuleFields>
): boolean {
  if (!parsed.freq) return false;
  if (candidate.getTime() < anchor.getTime()) return false;
  const candidateKey = formatUtcDateKey(candidate);
  if (parsed.untilDateKey && candidateKey > parsed.untilDateKey) return false;

  const daysDiff = Math.round((candidate.getTime() - anchor.getTime()) / 86_400_000);
  const weekday = WEEKDAY_CODES[candidate.getUTCDay()];

  if (parsed.freq === 'DAILY') {
    if (daysDiff % parsed.interval !== 0) return false;
    if (parsed.byDay.length > 0 && !parsed.byDay.some((d) => d.endsWith(weekday))) return false;
    return true;
  }

  if (parsed.freq === 'WEEKLY') {
    const anchorSunday = new Date(anchor.getTime() - anchor.getUTCDay() * 86_400_000);
    const candSunday = new Date(candidate.getTime() - candidate.getUTCDay() * 86_400_000);
    const weeksDiff = Math.round((candSunday.getTime() - anchorSunday.getTime()) / (7 * 86_400_000));
    if (weeksDiff % parsed.interval !== 0) return false;
    if (parsed.byDay.length > 0) {
      return parsed.byDay.some((d) => d.endsWith(weekday));
    }
    return candidate.getUTCDay() === anchor.getUTCDay();
  }

  if (parsed.freq === 'MONTHLY') {
    const monthsDiff =
      (candidate.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
      (candidate.getUTCMonth() - anchor.getUTCMonth());
    if (monthsDiff < 0 || monthsDiff % parsed.interval !== 0) return false;
    if (parsed.byMonthDay.length > 0) {
      return parsed.byMonthDay.includes(candidate.getUTCDate());
    }
    return candidate.getUTCDate() === anchor.getUTCDate();
  }

  if (parsed.freq === 'YEARLY') {
    const yearsDiff = candidate.getUTCFullYear() - anchor.getUTCFullYear();
    if (yearsDiff < 0 || yearsDiff % parsed.interval !== 0) return false;
    return (
      candidate.getUTCMonth() === anchor.getUTCMonth() &&
      candidate.getUTCDate() === anchor.getUTCDate()
    );
  }

  return false;
}

export function findRRuleMatchInWindow(params: {
  rrule: string;
  anchorDateKey: string;
  minDateKey: string;
  maxDateKey: string;
}): string | null {
  const parsed = parseRRuleFields(params.rrule);
  const anchor = parseDateKeyToUtcDate(params.anchorDateKey);
  const minD = parseDateKeyToUtcDate(params.minDateKey);
  const maxD = parseDateKeyToUtcDate(params.maxDateKey);
  if (!parsed.freq || !anchor || !minD || !maxD) return null;

  const startScan = minD.getTime() > anchor.getTime() ? minD : anchor;
  let occurrencesCount = 0;

  if (parsed.count) {
    // Count occurrences accurately from anchor if bounded by COUNT
    for (let i = 0; i < 1100; i++) {
      const d = new Date(anchor.getTime() + i * 86_400_000);
      if (d.getTime() > maxD.getTime()) break;
      if (dayMatchesRRuleCandidate(d, anchor, parsed)) {
        occurrencesCount++;
        if (occurrencesCount > parsed.count) break;
        if (d.getTime() >= startScan.getTime()) {
          return formatUtcDateKey(d);
        }
      }
    }
    return null;
  }

  for (let i = 0; i < 400; i++) {
    const d = new Date(startScan.getTime() + i * 86_400_000);
    if (d.getTime() > maxD.getTime()) break;
    if (dayMatchesRRuleCandidate(d, anchor, parsed)) {
      return formatUtcDateKey(d);
    }
  }
  return null;
}

export function computeNextRRuleOccurrence(rrule: string, afterDateKey: string): string | null {
  const parsed = parseRRuleFields(rrule);
  const anchor = parseDateKeyToUtcDate(afterDateKey);
  if (!parsed.freq || !anchor) return null;

  for (let i = 1; i <= 400; i++) {
    const candidate = new Date(anchor.getTime() + i * 86_400_000);
    if (dayMatchesRRuleCandidate(candidate, anchor, parsed)) {
      return formatUtcDateKey(candidate);
    }
  }
  return null;
}

function normalizeDueDateToRfc3339(dueDate?: string): string | undefined {
  const clean = String(dueDate || '').trim();
  if (!clean) return undefined;
  const match = clean.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) {
    return `${match[1]}T00:00:00.000Z`;
  }
  const d = new Date(clean);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid dueDate "${dueDate}". Use YYYY-MM-DD.`);
  }
  return `${d.toISOString().slice(0, 10)}T00:00:00.000Z`;
}

function normalizeTaskItem(raw: RawGoogleTask, tasklistId: string): NormalizedGoogleTask {
  const parsedMeta = parseTaskNotesMetadata(raw.notes);
  const dueDate = raw.due ? raw.due.slice(0, 10) : undefined;
  const recurrenceSummary = describeRRuleHuman(parsedMeta.recurrenceRule);
  return {
    id: String(raw.id || ''),
    tasklistId,
    title: raw.title?.trim() || '(Untitled Task)',
    ...(parsedMeta.cleanNotes ? { notes: parsedMeta.cleanNotes } : {}),
    status: raw.status === 'completed' ? 'completed' : 'needsAction',
    ...(dueDate ? { dueDate } : {}),
    ...(parsedMeta.dueTime ? { dueTime: parsedMeta.dueTime } : {}),
    ...(raw.due ? { due: raw.due } : {}),
    ...(raw.completed ? { completed: raw.completed } : {}),
    ...(raw.parent ? { parent: raw.parent } : {}),
    ...(raw.position ? { position: raw.position } : {}),
    ...(raw.updated ? { updated: raw.updated } : {}),
    ...(parsedMeta.recurrenceRule ? { recurrenceRule: parsedMeta.recurrenceRule } : {}),
    ...(recurrenceSummary ? { recurrenceSummary } : {}),
  };
}

async function parseGoogleTasksApiError(resp: Response): Promise<Error> {
  const rawText = await resp.text().catch(() => '');
  let parsedMessage = rawText;
  let reason = '';
  try {
    const json = JSON.parse(rawText) as {
      error?: { message?: string; errors?: Array<{ reason?: string }> };
    };
    parsedMessage = json?.error?.message || rawText;
    reason = json?.error?.errors?.[0]?.reason || '';
  } catch {
    // ignore
  }

  if (
    resp.status === 403 &&
    /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(
      `${reason} ${parsedMessage}`
    )
  ) {
    return new TasksInsufficientScopeError(
      'Google Tasks permission is needed to access or update your tasks.',
      TASKS_SCOPE
    );
  }

  return new Error(
    `Google Tasks API error (${resp.status}): ${(parsedMessage || 'Request failed').slice(0, 240)}`
  );
}

export async function callTasksApiForUser<T = Record<string, unknown>>(
  deps: WorkspaceServerDeps,
  userId: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const fetchFn = deps.fetchImpl || fetch;
  const url = `${TASKS_API_BASE}${path.startsWith('/') ? path : `/${path}`}`;

  let tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, { userId, forceRefresh: false });
  if (tokenRes.status !== 200 || typeof tokenRes.body.access_token !== 'string') {
    const safe = stripWorkspaceSecretsFromClientResponse(tokenRes.body);
    throw new Error(String(safe.error || 'Google Workspace is not connected.'));
  }

  const doFetch = (token: string) =>
    fetchFn(url, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });

  let resp = await doFetch(tokenRes.body.access_token);
  if (resp.status === 401) {
    tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, { userId, forceRefresh: true });
    if (tokenRes.status !== 200 || typeof tokenRes.body.access_token !== 'string') {
      const safe = stripWorkspaceSecretsFromClientResponse(tokenRes.body);
      throw new Error(String(safe.error || 'Google Tasks authentication expired.'));
    }
    resp = await doFetch(tokenRes.body.access_token);
  }

  if (!resp.ok) {
    throw await parseGoogleTasksApiError(resp);
  }

  if (resp.status === 204) return {} as T;
  const text = await resp.text().catch(() => '');
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

export async function tasksListTasklists(
  deps: WorkspaceServerDeps,
  userId: string
): Promise<{ tasklists: GoogleTaskListSummary[] }> {
  const data = await callTasksApiForUser<{
    items?: Array<{ id?: string; title?: string; updated?: string }>;
  }>(deps, userId, '/users/@me/lists?maxResults=100');

  const tasklists: GoogleTaskListSummary[] = (data.items || [])
    .filter((l) => Boolean(l.id))
    .map((l) => ({
      id: String(l.id),
      title: l.title?.trim() || 'My Tasks',
      ...(l.updated ? { updated: l.updated } : {}),
    }));

  return { tasklists };
}

export async function tasksListTasks(
  deps: WorkspaceServerDeps,
  userId: string,
  params: {
    tasklistId?: string;
    includeCompleted?: boolean;
    dueMin?: string;
    dueMax?: string;
    maxResults?: number;
  }
): Promise<{
  toolResult: {
    tasklistId: string;
    tasks: NormalizedGoogleTask[];
    count: number;
  };
  uiAction: TasksUiAction;
}> {
  const tasklistId = (params.tasklistId || '@default').trim() || '@default';
  const includeCompleted = Boolean(params.includeCompleted);
  const maxResults = Math.max(1, Math.min(300, Number(params.maxResults) || 100));

  const collected: NormalizedGoogleTask[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 6; page++) {
    const qs = new URLSearchParams({
      maxResults: String(Math.min(100, maxResults - collected.length)),
      showCompleted: String(includeCompleted),
      showHidden: String(includeCompleted),
    });
    if (pageToken) qs.set('pageToken', pageToken);

    const resp = await callTasksApiForUser<{
      items?: RawGoogleTask[];
      nextPageToken?: string;
    }>(deps, userId, `/lists/${encodeURIComponent(tasklistId)}/tasks?${qs.toString()}`);

    const batch = (resp.items || [])
      .filter((t) => Boolean(t.id))
      .map((t) => normalizeTaskItem(t, tasklistId))
      .filter((t) => includeCompleted || t.status !== 'completed');

    collected.push(...batch);
    if (!resp.nextPageToken || collected.length >= maxResults) {
      break;
    }
    pageToken = resp.nextPageToken;
  }

  const dueMinKey = params.dueMin ? params.dueMin.trim().slice(0, 10) : undefined;
  const dueMaxKey = params.dueMax ? params.dueMax.trim().slice(0, 10) : undefined;

  let filteredTasks = collected;
  if (dueMinKey || dueMaxKey) {
    const minWindow = dueMinKey || '0000-01-01';
    const maxWindow = dueMaxKey || '9999-12-31';
    filteredTasks = [];

    for (const task of collected) {
      const literalInWindow =
        Boolean(task.dueDate) && task.dueDate! >= minWindow && task.dueDate! <= maxWindow;
      if (literalInWindow) {
        filteredTasks.push(task);
        continue;
      }
      if (task.recurrenceRule && task.dueDate && task.status !== 'completed') {
        const matched = findRRuleMatchInWindow({
          rrule: task.recurrenceRule,
          anchorDateKey: task.dueDate,
          minDateKey: minWindow,
          maxDateKey: maxWindow,
        });
        if (matched) {
          filteredTasks.push({
            ...task,
            matchedOccurrenceDate: matched,
          });
        }
      }
    }
  }

  return {
    toolResult: {
      tasklistId,
      tasks: filteredTasks,
      count: filteredTasks.length,
    },
    uiAction: {
      type: 'tasks_checklist_card',
      mode: 'list',
      title: includeCompleted ? 'Google Tasks' : 'Open Google Tasks',
      tasklistId,
      tasks: filteredTasks,
    },
  };
}

export async function tasksCreateTask(
  deps: WorkspaceServerDeps,
  userId: string,
  params: {
    title: string;
    notes?: string;
    dueDate?: string;
    dueTime?: string;
    recurrenceRule?: string;
    tasklistId?: string;
  }
): Promise<{
  toolResult: { status: 'created'; task: NormalizedGoogleTask };
  uiAction: TasksUiAction;
}> {
  const tasklistId = (params.tasklistId || '@default').trim() || '@default';
  const title = String(params.title || '').trim();
  if (!title) throw new Error('Task title is required.');

  const due = normalizeDueDateToRfc3339(params.dueDate);
  const encodedNotes = serializeTaskNotesMetadata({
    notes: params.notes,
    dueTime: params.dueTime,
    recurrenceRule: params.recurrenceRule,
  });

  const created = await callTasksApiForUser<RawGoogleTask>(
    deps,
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        ...(encodedNotes !== undefined ? { notes: encodedNotes } : {}),
        ...(due ? { due } : {}),
      }),
    }
  );

  const task = normalizeTaskItem(created, tasklistId);
  return {
    toolResult: { status: 'created', task },
    uiAction: {
      type: 'tasks_checklist_card',
      mode: 'created',
      title: 'Task Added',
      tasklistId,
      tasks: [task],
    },
  };
}

export async function tasksUpdateTask(
  deps: WorkspaceServerDeps,
  userId: string,
  params: {
    taskId: string;
    title?: string;
    notes?: string;
    dueDate?: string;
    dueTime?: string;
    recurrenceRule?: string;
    status?: 'needsAction' | 'completed';
    tasklistId?: string;
  }
): Promise<{
  toolResult: { status: 'updated'; task: NormalizedGoogleTask };
  uiAction: TasksUiAction;
}> {
  const tasklistId = (params.tasklistId || '@default').trim() || '@default';
  const taskId = String(params.taskId || '').trim();
  if (!taskId) throw new Error('taskId is required.');

  // Fetch existing task first so partial updates never wipe existing notes, dueTime, or RRULE
  const existing = await callTasksApiForUser<RawGoogleTask>(
    deps,
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(taskId)}`
  );
  const existingMeta = parseTaskNotesMetadata(existing.notes);

  const nextNotes = serializeTaskNotesMetadata({
    notes: params.notes !== undefined ? params.notes : existingMeta.cleanNotes,
    dueTime: params.dueTime !== undefined ? params.dueTime : existingMeta.dueTime,
    recurrenceRule:
      params.recurrenceRule !== undefined ? params.recurrenceRule : existingMeta.recurrenceRule,
  });

  const patchBody: Record<string, unknown> = {};
  if (params.title !== undefined) patchBody.title = params.title.trim() || existing.title;
  if (
    params.notes !== undefined ||
    params.dueTime !== undefined ||
    params.recurrenceRule !== undefined
  ) {
    patchBody.notes = nextNotes ?? '';
  }
  if (params.dueDate !== undefined) {
    patchBody.due = params.dueDate.trim() ? normalizeDueDateToRfc3339(params.dueDate) : null;
  }
  if (params.status !== undefined) {
    patchBody.status = params.status;
    if (params.status === 'needsAction') {
      patchBody.completed = null;
    }
  }

  const updated = await callTasksApiForUser<RawGoogleTask>(
    deps,
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(taskId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patchBody),
    }
  );

  const task = normalizeTaskItem(updated, tasklistId);
  return {
    toolResult: { status: 'updated', task },
    uiAction: {
      type: 'tasks_checklist_card',
      mode: 'updated',
      title: 'Task Updated',
      tasklistId,
      tasks: [task],
    },
  };
}

export async function tasksCompleteTask(
  deps: WorkspaceServerDeps,
  userId: string,
  params: {
    taskId: string;
    completed?: boolean;
    tasklistId?: string;
  }
): Promise<{
  toolResult: {
    status: 'completed' | 'needsAction';
    task: NormalizedGoogleTask;
    nextOccurrenceTask?: NormalizedGoogleTask;
  };
  uiAction: TasksUiAction;
}> {
  const tasklistId = (params.tasklistId || '@default').trim() || '@default';
  const taskId = String(params.taskId || '').trim();
  if (!taskId) throw new Error('taskId is required.');

  const completed = params.completed !== false;
  const nextStatus: 'completed' | 'needsAction' = completed ? 'completed' : 'needsAction';

  const existing = await callTasksApiForUser<RawGoogleTask>(
    deps,
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(taskId)}`
  );
  const prevNormalized = normalizeTaskItem(existing, tasklistId);

  const updatedRaw = await callTasksApiForUser<RawGoogleTask>(
    deps,
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(taskId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        completed
          ? { status: 'completed' }
          : { status: 'needsAction', completed: null }
      ),
    }
  );

  const updatedTask = normalizeTaskItem(updatedRaw, tasklistId);
  let nextOccurrenceTask: NormalizedGoogleTask | undefined;

  // Recommended Decision 2: Spawn the next occurrence when completing an active recurring task
  if (completed && prevNormalized.status !== 'completed' && prevNormalized.recurrenceRule) {
    const now = deps.now ? new Date(deps.now()) : new Date();
    const todayKey = now.toISOString().slice(0, 10);
    const baseDateKey = prevNormalized.dueDate || todayKey;
    const nextDueKey = computeNextRRuleOccurrence(prevNormalized.recurrenceRule, baseDateKey);
    if (nextDueKey) {
      const createdNext = await tasksCreateTask(deps, userId, {
        title: prevNormalized.title,
        notes: prevNormalized.notes,
        dueDate: nextDueKey,
        dueTime: prevNormalized.dueTime,
        recurrenceRule: prevNormalized.recurrenceRule,
        tasklistId,
      });
      nextOccurrenceTask = createdNext.toolResult.task;
    }
  }

  const cardTasks = nextOccurrenceTask ? [updatedTask, nextOccurrenceTask] : [updatedTask];
  return {
    toolResult: {
      status: nextStatus,
      task: updatedTask,
      ...(nextOccurrenceTask ? { nextOccurrenceTask } : {}),
    },
    uiAction: {
      type: 'tasks_checklist_card',
      mode: 'updated',
      title: completed ? 'Task Completed' : 'Task Reopened',
      tasklistId,
      tasks: cardTasks,
    },
  };
}

export async function tasksDeleteTask(
  deps: WorkspaceServerDeps,
  userId: string,
  params: {
    taskId: string;
    tasklistId?: string;
  }
): Promise<{
  toolResult: Record<string, unknown>;
  uiAction: TasksUiAction;
}> {
  const tasklistId = (params.tasklistId || '@default').trim() || '@default';
  const taskId = String(params.taskId || '').trim();
  if (!taskId) throw new Error('taskId is required.');

  const existing = await callTasksApiForUser<RawGoogleTask>(
    deps,
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(taskId)}`
  );
  const preview = normalizeTaskItem(existing, tasklistId);

  return {
    toolResult: {
      status: 'awaiting_user_confirmation',
      reason: 'Task deletion paused for user confirmation in chat.',
      task: preview,
    },
    uiAction: {
      type: 'tasks_confirm_action',
      action: 'delete_task',
      title: `Delete Task: ${preview.title}`,
      summary: `${preview.dueDate ? `Due ${preview.dueDate}` : 'No due date'}${
        preview.recurrenceSummary ? ` · ${preview.recurrenceSummary}` : ''
      }`,
      tasklistId,
      taskId,
      taskPreview: preview,
    },
  };
}

export async function executeConfirmedTasksAction(
  deps: WorkspaceServerDeps,
  userId: string,
  payload: Record<string, unknown>
): Promise<{
  ok: boolean;
  message: string;
  data?: Record<string, unknown>;
}> {
  const action = String(payload.action || '').trim();

  switch (action) {
    case 'toggle_task': {
      const taskId = String(payload.taskId || '').trim();
      const tasklistId = String(payload.tasklistId || '@default').trim() || '@default';
      const completed = Boolean(payload.completed);
      const res = await tasksCompleteTask(deps, userId, {
        taskId,
        completed,
        tasklistId,
      });
      return {
        ok: true,
        message: completed
          ? `Completed "${res.toolResult.task.title}"${
              res.toolResult.nextOccurrenceTask
                ? ` · Scheduled next for ${res.toolResult.nextOccurrenceTask.dueDate}`
                : ''
            }`
          : `Reopened "${res.toolResult.task.title}"`,
        data: {
          task: res.toolResult.task,
          ...(res.toolResult.nextOccurrenceTask
            ? { nextOccurrenceTask: res.toolResult.nextOccurrenceTask }
            : {}),
        },
      };
    }

    case 'delete_task': {
      const taskId = String(payload.taskId || '').trim();
      const tasklistId = String(payload.tasklistId || '@default').trim() || '@default';
      if (!taskId) throw new Error('taskId is required.');
      await callTasksApiForUser(
        deps,
        userId,
        `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(taskId)}`,
        { method: 'DELETE' }
      );
      return {
        ok: true,
        message: 'Deleted task from Google Tasks.',
        data: { deleted: true, taskId },
      };
    }

    default:
      throw new Error(`Unsupported Google Tasks action "${action}".`);
  }
}
