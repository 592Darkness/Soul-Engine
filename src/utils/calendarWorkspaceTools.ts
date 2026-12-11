import {
  getOrRefreshWorkspaceTokenForUser,
  stripWorkspaceSecretsFromClientResponse,
  type WorkspaceServerDeps,
} from './googleWorkspaceServer.ts';

export const CALENDAR_READ_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
export const CALENDAR_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

const CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';

export class CalendarInsufficientScopeError extends Error {
  readonly requiredScope: string;
  readonly insufficientScope = true;

  constructor(
    message = 'Additional Google Calendar permission (calendar.events) is required to create, update, RSVP, or delete events.',
    requiredScope = CALENDAR_EVENTS_SCOPE
  ) {
    super(message);
    this.name = 'CalendarInsufficientScopeError';
    this.requiredScope = requiredScope;
  }
}

export interface CalendarListItem {
  id: string;
  summary: string;
  description?: string;
  timeZone: string;
  primary: boolean;
  accessRole: string;
  backgroundColor?: string;
}

export interface CalendarAttendeeSummary {
  email: string;
  displayName?: string;
  responseStatus: 'needsAction' | 'declined' | 'tentative' | 'accepted' | string;
  self?: boolean;
  organizer?: boolean;
  optional?: boolean;
  comment?: string;
}

export interface NormalizedCalendarEvent {
  id: string;
  calendarId: string;
  calendarSummary?: string;
  title: string;
  description?: string;
  location?: string;
  start: string;
  end: string;
  isAllDay: boolean;
  timeZone: string;
  formattedDate: string;
  formattedTimeRange: string;
  hangoutLink?: string;
  htmlLink?: string;
  status: string;
  recurrence?: string[];
  recurringEventId?: string;
  colorId?: string;
  attendees: CalendarAttendeeSummary[];
  selfResponseStatus?: string;
}

export interface CalendarFreeSlot {
  start: string;
  end: string;
  durationMinutes: number;
  localLabel: string;
}

export interface CalendarEventsCardAction {
  type: 'calendar_events_card';
  mode: 'list' | 'created' | 'updated' | 'rsvp' | 'detail' | 'deleted';
  title: string;
  timeZone: string;
  rangeLabel?: string;
  events: NormalizedCalendarEvent[];
}

export interface CalendarConfirmAction {
  type: 'calendar_confirm_action';
  action: 'delete_event' | 'create_event';
  title: string;
  summary: string;
  calendarId: string;
  eventId?: string;
  eventPreview?: NormalizedCalendarEvent;
  createPayload?: {
    summary: string;
    startTime: string;
    endTime?: string;
    timeZone: string;
    calendarId: string;
    description?: string;
    location?: string;
    attendees?: string[];
    isAllDay?: boolean;
    addGoogleMeet?: boolean;
    recurrenceRules?: string[];
    colorId?: string;
  };
}

export interface CalendarScopeUpgradeAction {
  type: 'workspace_scope_upgrade';
  service: 'calendar';
  requiredScope: string;
  message: string;
  needsReconnect?: boolean;
}

export type CalendarUiAction =
  | CalendarEventsCardAction
  | CalendarConfirmAction
  | CalendarScopeUpgradeAction;

interface GoogleCalendarApiEventRaw {
  id?: string;
  summary?: string;
  description?: string;
  location?: string;
  status?: string;
  htmlLink?: string;
  hangoutLink?: string;
  colorId?: string;
  recurrence?: string[];
  recurringEventId?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  conferenceData?: {
    entryPoints?: Array<{ entryPointType?: string; uri?: string }>;
  };
  attendees?: Array<{
    email?: string;
    displayName?: string;
    responseStatus?: string;
    self?: boolean;
    organizer?: boolean;
    optional?: boolean;
    comment?: string;
  }>;
}

export function isValidIanaTimeZone(tz?: string | null): boolean {
  const clean = typeof tz === 'string' ? tz.trim() : '';
  if (!clean) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: clean });
    return true;
  } catch {
    return false;
  }
}

export function getZonedParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateKey: string;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const lookup = (type: string) => {
    const found = parts.find((p) => p.type === type)?.value || '0';
    return Number.parseInt(found, 10);
  };

  const year = lookup('year');
  const month = lookup('month');
  const day = lookup('day');
  const hour = lookup('hour') % 24;
  const minute = lookup('minute');
  const second = lookup('second');
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateKey: `${year}-${pad(month)}-${pad(day)}`,
  };
}

/**
 * Computes UTC offset in minutes for an instant inside an IANA timezone (e.g. -480 for PST).
 */
export function getTimeZoneOffsetMinutes(instant: Date, timeZone: string): number {
  const p = getZonedParts(instant, timeZone);
  const zonedAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const instantSec = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((zonedAsUtc - instantSec) / 60000);
}

/**
 * Converts a wall-clock date/time in an IANA timezone to exact UTC Date + RFC 3339 string with local offset.
 */
export function resolveZonedWallClock(params: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  timeZone: string;
}): { date: Date; rfc3339: string } {
  const approxUtc = Date.UTC(
    params.year,
    params.month - 1,
    params.day,
    params.hour,
    params.minute,
    params.second
  );
  // Two-pass refinement handles DST spring-forward/fall-back boundaries cleanly.
  let offsetMin = getTimeZoneOffsetMinutes(new Date(approxUtc), params.timeZone);
  let exactUtcMs = approxUtc - offsetMin * 60000;
  const refinedOffsetMin = getTimeZoneOffsetMinutes(new Date(exactUtcMs), params.timeZone);
  if (refinedOffsetMin !== offsetMin) {
    offsetMin = refinedOffsetMin;
    exactUtcMs = approxUtc - offsetMin * 60000;
  }

  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const offH = String(Math.floor(absMin / 60)).padStart(2, '0');
  const offM = String(absMin % 60).padStart(2, '0');
  const pad = (n: number) => String(n).padStart(2, '0');

  return {
    date: new Date(exactUtcMs),
    rfc3339: `${params.year}-${pad(params.month)}-${pad(params.day)}T${pad(params.hour)}:${pad(params.minute)}:${pad(params.second)}${sign}${offH}:${offM}`,
  };
}

export function formatInstantInTimeZone(instant: Date, timeZone: string): string {
  const p = getZonedParts(instant, timeZone);
  const offsetMin = getTimeZoneOffsetMinutes(instant, timeZone);
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const offH = String(Math.floor(absMin / 60)).padStart(2, '0');
  const offM = String(absMin % 60).padStart(2, '0');
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${sign}${offH}:${offM}`;
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  const match = dateKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return dateKey;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days);
  const d = new Date(utc);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function parseDateTimeWithZone(
  raw: string,
  timeZone: string,
  boundary: 'start' | 'end' = 'start'
): { date: Date; rfc3339: string; dateOnly: boolean; dateKey: string } {
  const clean = String(raw || '').trim();
  const dateOnlyMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const resolved = resolveZonedWallClock({
      year,
      month,
      day,
      hour: boundary === 'start' ? 0 : 23,
      minute: boundary === 'start' ? 0 : 59,
      second: boundary === 'start' ? 0 : 59,
      timeZone,
    });
    return {
      date: resolved.date,
      rfc3339: resolved.rfc3339,
      dateOnly: true,
      dateKey: clean,
    };
  }

  // ISO datetime without explicit offset (e.g. "2026-12-10T09:00" or "2026-12-10T09:00:00")
  const naiveDtMatch = clean.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/
  );
  if (naiveDtMatch) {
    const year = Number(naiveDtMatch[1]);
    const month = Number(naiveDtMatch[2]);
    const day = Number(naiveDtMatch[3]);
    const hour = Number(naiveDtMatch[4]);
    const minute = Number(naiveDtMatch[5]);
    const second = Number(naiveDtMatch[6] || '0');
    const resolved = resolveZonedWallClock({
      year,
      month,
      day,
      hour,
      minute,
      second,
      timeZone,
    });
    const pad = (n: number) => String(n).padStart(2, '0');
    return {
      date: resolved.date,
      rfc3339: resolved.rfc3339,
      dateOnly: false,
      dateKey: `${year}-${pad(month)}-${pad(day)}`,
    };
  }

  const parsed = new Date(clean);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid date/time format: "${raw}". Use ISO-8601 or YYYY-MM-DD.`);
  }
  const parts = getZonedParts(parsed, timeZone);
  return {
    date: parsed,
    rfc3339: formatInstantInTimeZone(parsed, timeZone),
    dateOnly: false,
    dateKey: parts.dateKey,
  };
}

export function normalizeCalendarTimeWindow(params: {
  startTime?: string;
  endTime?: string;
  timeZone: string;
  defaultDays?: number;
  now?: Date;
}): { timeMin: string; timeMax: string; rangeLabel: string } {
  const now = params.now || new Date();
  const tz = params.timeZone;
  const defaultDays = params.defaultDays ?? 7;

  if (!params.startTime && !params.endTime) {
    const todayParts = getZonedParts(now, tz);
    const endKey = addDaysToDateKey(todayParts.dateKey, Math.max(0, defaultDays - 1));
    const start = parseDateTimeWithZone(todayParts.dateKey, tz, 'start');
    const end = parseDateTimeWithZone(endKey, tz, 'end');
    return {
      timeMin: start.rfc3339,
      timeMax: end.rfc3339,
      rangeLabel: defaultDays === 1 ? todayParts.dateKey : `${todayParts.dateKey} – ${endKey}`,
    };
  }

  if (params.startTime && !params.endTime) {
    const start = parseDateTimeWithZone(params.startTime, tz, 'start');
    const endKey = start.dateOnly ? start.dateKey : addDaysToDateKey(start.dateKey, 1);
    const end = parseDateTimeWithZone(endKey, tz, 'end');
    return {
      timeMin: start.rfc3339,
      timeMax: end.rfc3339,
      rangeLabel: start.dateOnly ? start.dateKey : `${start.dateKey} – ${endKey}`,
    };
  }

  if (!params.startTime && params.endTime) {
    const todayParts = getZonedParts(now, tz);
    const start = parseDateTimeWithZone(todayParts.dateKey, tz, 'start');
    const end = parseDateTimeWithZone(params.endTime, tz, 'end');
    return {
      timeMin: start.rfc3339,
      timeMax: end.rfc3339,
      rangeLabel: `${start.dateKey} – ${end.dateKey}`,
    };
  }

  const start = parseDateTimeWithZone(params.startTime!, tz, 'start');
  const end = parseDateTimeWithZone(params.endTime!, tz, 'end');
  return {
    timeMin: start.rfc3339,
    timeMax: end.rfc3339,
    rangeLabel: start.dateKey === end.dateKey ? start.dateKey : `${start.dateKey} – ${end.dateKey}`,
  };
}

function formatReadableEventDisplay(params: {
  startRaw: string;
  endRaw: string;
  isAllDay: boolean;
  timeZone: string;
}): { formattedDate: string; formattedTimeRange: string } {
  if (params.isAllDay) {
    const startKey = params.startRaw.slice(0, 10);
    // Google Calendar all-day end.date is exclusive
    const inclusiveEndKey = params.endRaw
      ? addDaysToDateKey(params.endRaw.slice(0, 10), -1)
      : startKey;
    const fmtDay = (dk: string) => {
      const [y, m, d] = dk.split('-').map(Number);
      if (!y || !m || !d) return dk;
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      }).format(new Date(Date.UTC(y, m - 1, d)));
    };
    const dateLabel =
      inclusiveEndKey && inclusiveEndKey !== startKey
        ? `${fmtDay(startKey)} – ${fmtDay(inclusiveEndKey)}`
        : fmtDay(startKey);
    return {
      formattedDate: dateLabel,
      formattedTimeRange: 'All day',
    };
  }

  const startDate = new Date(params.startRaw);
  const endDate = new Date(params.endRaw);
  if (Number.isNaN(startDate.getTime())) {
    return { formattedDate: params.startRaw, formattedTimeRange: params.endRaw || '' };
  }

  const dateFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: params.timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const timeFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: params.timeZone,
    hour: 'numeric',
    minute: '2-digit',
  });

  const formattedDate = dateFmt.format(startDate);
  const startLabel = timeFmt.format(startDate);
  const endLabel = !Number.isNaN(endDate.getTime()) ? timeFmt.format(endDate) : '';
  const startKey = getZonedParts(startDate, params.timeZone).dateKey;
  const endKey = !Number.isNaN(endDate.getTime())
    ? getZonedParts(endDate, params.timeZone).dateKey
    : startKey;

  return {
    formattedDate,
    formattedTimeRange:
      endLabel && endKey !== startKey
        ? `${startLabel} – ${dateFmt.format(endDate)} ${endLabel}`
        : endLabel
          ? `${startLabel} – ${endLabel}`
          : startLabel,
  };
}

function normalizeCalendarEvent(
  raw: GoogleCalendarApiEventRaw,
  calendarId: string,
  timeZone: string,
  calendarSummary?: string,
  userEmail?: string
): NormalizedCalendarEvent {
  const isAllDay = Boolean(raw.start?.date && !raw.start?.dateTime);
  const eventTz =
    (raw.start?.timeZone && isValidIanaTimeZone(raw.start.timeZone) ? raw.start.timeZone : '') ||
    timeZone;
  const startRaw = raw.start?.dateTime || raw.start?.date || '';
  const endRaw = raw.end?.dateTime || raw.end?.date || startRaw;

  const { formattedDate, formattedTimeRange } = formatReadableEventDisplay({
    startRaw,
    endRaw,
    isAllDay,
    timeZone: eventTz,
  });

  const videoEntryPoint = raw.conferenceData?.entryPoints?.find(
    (ep) => ep.entryPointType === 'video' && ep.uri
  )?.uri;
  const hangoutLink = raw.hangoutLink || videoEntryPoint;

  const attendees: CalendarAttendeeSummary[] = (raw.attendees || [])
    .filter((a) => Boolean(a.email))
    .map((a) => ({
      email: String(a.email),
      ...(a.displayName ? { displayName: a.displayName } : {}),
      responseStatus: (a.responseStatus || 'needsAction') as CalendarAttendeeSummary['responseStatus'],
      ...(a.self ? { self: true } : {}),
      ...(a.organizer ? { organizer: true } : {}),
      ...(a.optional ? { optional: true } : {}),
      ...(a.comment ? { comment: a.comment } : {}),
    }));

  const lowerUserEmail = userEmail ? userEmail.trim().toLowerCase() : '';
  const selfAttendee = attendees.find(
    (a) => a.self || (lowerUserEmail && a.email.toLowerCase() === lowerUserEmail)
  );

  return {
    id: String(raw.id || ''),
    calendarId,
    ...(calendarSummary ? { calendarSummary } : {}),
    title: raw.summary?.trim() || '(Untitled Event)',
    ...(raw.description ? { description: raw.description } : {}),
    ...(raw.location ? { location: raw.location } : {}),
    start: startRaw,
    end: endRaw,
    isAllDay,
    timeZone: eventTz,
    formattedDate,
    formattedTimeRange,
    ...(hangoutLink ? { hangoutLink } : {}),
    ...(raw.htmlLink ? { htmlLink: raw.htmlLink } : {}),
    status: raw.status || 'confirmed',
    ...(Array.isArray(raw.recurrence) ? { recurrence: raw.recurrence } : {}),
    ...(raw.recurringEventId ? { recurringEventId: raw.recurringEventId } : {}),
    ...(raw.colorId ? { colorId: raw.colorId } : {}),
    attendees,
    ...(selfAttendee ? { selfResponseStatus: selfAttendee.responseStatus } : {}),
  };
}

function isCalendarWriteEndpoint(path: string, method: string): boolean {
  if (path === '/freeBusy' && method === 'POST') return false;
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
}

async function parseGoogleCalendarApiError(
  resp: Response,
  path: string,
  method: string
): Promise<Error> {
  const rawText = await resp.text().catch(() => '');
  let parsedMessage = rawText;
  let reason = '';
  try {
    const json = JSON.parse(rawText) as {
      error?: {
        message?: string;
        errors?: Array<{ reason?: string; message?: string }>;
      };
    };
    parsedMessage = json?.error?.message || rawText;
    reason = json?.error?.errors?.[0]?.reason || '';
  } catch {
    // keep rawText
  }

  if (
    resp.status === 403 &&
    /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(
      `${reason} ${parsedMessage}`
    )
  ) {
    const requiredScope = isCalendarWriteEndpoint(path, method)
      ? CALENDAR_EVENTS_SCOPE
      : CALENDAR_READ_SCOPE;
    return new CalendarInsufficientScopeError(
      'Additional Google Calendar permission is needed. Grant access to continue.',
      requiredScope
    );
  }

  return new Error(
    `Google Calendar API error (${resp.status}): ${(parsedMessage || 'Request failed').slice(0, 240)}`
  );
}

export async function callCalendarApiForUser<T = Record<string, unknown>>(
  deps: WorkspaceServerDeps,
  userId: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const fetchFn = deps.fetchImpl || fetch;
  const method = String(init.method || 'GET').toUpperCase();
  const url = `${CALENDAR_API_BASE}${path.startsWith('/') ? path : `/${path}`}`;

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
      throw new Error(String(safe.error || 'Google Calendar authentication expired.'));
    }
    resp = await doFetch(tokenRes.body.access_token);
  }

  if (!resp.ok) {
    throw await parseGoogleCalendarApiError(resp, path, method);
  }

  if (resp.status === 204) {
    return {} as T;
  }

  const text = await resp.text().catch(() => '');
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

export async function resolveCalendarTimeZone(
  deps: WorkspaceServerDeps,
  userId: string,
  preferredTimeZone?: string
): Promise<string> {
  if (preferredTimeZone && isValidIanaTimeZone(preferredTimeZone)) {
    return preferredTimeZone.trim();
  }
  try {
    const primary = await callCalendarApiForUser<{ timeZone?: string }>(
      deps,
      userId,
      '/calendars/primary'
    );
    if (primary.timeZone && isValidIanaTimeZone(primary.timeZone)) {
      return primary.timeZone.trim();
    }
  } catch {
    // Fall through to Intl runtime fallback
  }
  const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isValidIanaTimeZone(sysTz) ? sysTz : 'UTC';
}

export async function calendarListCalendars(
  deps: WorkspaceServerDeps,
  userId: string
): Promise<{ calendars: CalendarListItem[] }> {
  const data = await callCalendarApiForUser<{
    items?: Array<{
      id?: string;
      summary?: string;
      description?: string;
      timeZone?: string;
      primary?: boolean;
      accessRole?: string;
      backgroundColor?: string;
    }>;
  }>(deps, userId, '/users/me/calendarList?maxResults=100');

  const calendars: CalendarListItem[] = (data.items || [])
    .filter((c) => Boolean(c.id))
    .map((c) => ({
      id: String(c.id),
      summary: c.summary?.trim() || String(c.id),
      ...(c.description ? { description: c.description } : {}),
      timeZone: c.timeZone || 'UTC',
      primary: Boolean(c.primary),
      accessRole: c.accessRole || 'reader',
      ...(c.backgroundColor ? { backgroundColor: c.backgroundColor } : {}),
    }));

  return { calendars };
}

export async function calendarListEvents(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  params: {
    calendarId?: string;
    startTime?: string;
    endTime?: string;
    query?: string;
    maxResults?: number;
    timeZone?: string;
  }
): Promise<{
  toolResult: {
    calendarId: string;
    timeZone: string;
    timeMin: string;
    timeMax: string;
    events: NormalizedCalendarEvent[];
    count: number;
  };
  uiAction?: CalendarUiAction;
}> {
  const calendarId = (params.calendarId || 'primary').trim() || 'primary';
  const timeZone = await resolveCalendarTimeZone(deps, userId, params.timeZone);
  const maxResults = Math.max(1, Math.min(100, Number(params.maxResults) || 25));
  const now = deps.now ? new Date(deps.now()) : new Date();

  const { timeMin, timeMax, rangeLabel } = normalizeCalendarTimeWindow({
    startTime: params.startTime,
    endTime: params.endTime,
    timeZone,
    defaultDays: 7,
    now,
  });

  const qs = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    timeMin,
    timeMax,
    timeZone,
    maxResults: String(maxResults),
  });
  if (params.query && params.query.trim()) {
    qs.set('q', params.query.trim());
  }

  const data = await callCalendarApiForUser<{
    summary?: string;
    timeZone?: string;
    items?: GoogleCalendarApiEventRaw[];
  }>(deps, userId, `/calendars/${encodeURIComponent(calendarId)}/events?${qs.toString()}`);

  const calSummary = data.summary && calendarId !== 'primary' ? data.summary : undefined;
  const events = (data.items || [])
    .filter((ev) => ev.status !== 'cancelled')
    .map((ev) => normalizeCalendarEvent(ev, calendarId, timeZone, calSummary, userEmail));

  const cardTitle = params.query?.trim()
    ? `Calendar matches for "${params.query.trim()}"`
    : 'Google Calendar Schedule';

  const uiAction: CalendarUiAction = {
    type: 'calendar_events_card',
    mode: 'list',
    title: cardTitle,
    timeZone,
    rangeLabel,
    events,
  };

  return {
    toolResult: {
      calendarId,
      timeZone,
      timeMin,
      timeMax,
      events,
      count: events.length,
    },
    uiAction,
  };
}

export async function calendarGetEvent(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  params: {
    calendarId?: string;
    eventId: string;
    timeZone?: string;
  }
): Promise<{
  toolResult: { event: NormalizedCalendarEvent };
  uiAction: CalendarUiAction;
}> {
  const calendarId = (params.calendarId || 'primary').trim() || 'primary';
  const eventId = String(params.eventId || '').trim();
  if (!eventId) {
    throw new Error('eventId is required.');
  }

  const timeZone = await resolveCalendarTimeZone(deps, userId, params.timeZone);
  const raw = await callCalendarApiForUser<GoogleCalendarApiEventRaw>(
    deps,
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`
  );

  const event = normalizeCalendarEvent(raw, calendarId, timeZone, undefined, userEmail);
  return {
    toolResult: { event },
    uiAction: {
      type: 'calendar_events_card',
      mode: 'detail',
      title: event.title,
      timeZone: event.timeZone,
      events: [event],
    },
  };
}

function parseHHMM(raw: string | undefined, fallbackH: number, fallbackM: number): [number, number] {
  const match = String(raw || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return [fallbackH, fallbackM];
  const h = Math.max(0, Math.min(23, Number(match[1])));
  const m = Math.max(0, Math.min(59, Number(match[2])));
  return [h, m];
}

export function computeFreeSlotsFromBusyIntervals(params: {
  windowStartMs: number;
  windowEndMs: number;
  busyIntervals: Array<{ startMs: number; endMs: number }>;
  durationMinutes: number;
  workHoursStart: string;
  workHoursEnd: string;
  timeZone: string;
  nowMs?: number;
}): CalendarFreeSlot[] {
  const durationMs = Math.max(5, params.durationMinutes) * 60_000;
  const [whStartH, whStartM] = parseHHMM(params.workHoursStart, 8, 0);
  const [whEndH, whEndM] = parseHHMM(params.workHoursEnd, 20, 0);

  // Merge overlapping busy intervals
  const sortedBusy = params.busyIntervals
    .filter((b) => Number.isFinite(b.startMs) && Number.isFinite(b.endMs) && b.endMs > b.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  const mergedBusy: Array<{ startMs: number; endMs: number }> = [];
  for (const interval of sortedBusy) {
    const prev = mergedBusy[mergedBusy.length - 1];
    if (prev && interval.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, interval.endMs);
    } else {
      mergedBusy.push({ ...interval });
    }
  }

  const startKey = getZonedParts(new Date(params.windowStartMs), params.timeZone).dateKey;
  const endKey = getZonedParts(new Date(params.windowEndMs), params.timeZone).dateKey;

  const dateFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: params.timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const timeFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: params.timeZone,
    hour: 'numeric',
    minute: '2-digit',
  });

  const freeSlots: CalendarFreeSlot[] = [];
  let cursorDay = startKey;
  for (let guard = 0; guard < 62; guard++) {
    const [y, m, d] = cursorDay.split('-').map(Number);
    const dayWorkStart = resolveZonedWallClock({
      year: y,
      month: m,
      day: d,
      hour: whStartH,
      minute: whStartM,
      second: 0,
      timeZone: params.timeZone,
    }).date.getTime();
    const dayWorkEnd = resolveZonedWallClock({
      year: y,
      month: m,
      day: d,
      hour: whEndH,
      minute: whEndM,
      second: 0,
      timeZone: params.timeZone,
    }).date.getTime();

    const minAllowedStart = Math.max(
      params.windowStartMs,
      dayWorkStart,
      params.nowMs !== undefined ? params.nowMs : 0
    );
    const maxAllowedEnd = Math.min(params.windowEndMs, dayWorkEnd);

    if (maxAllowedEnd - minAllowedStart >= durationMs) {
      let freeCursor = minAllowedStart;
      for (const busy of mergedBusy) {
        if (busy.endMs <= freeCursor) continue;
        if (busy.startMs >= maxAllowedEnd) break;
        if (busy.startMs > freeCursor) {
          const gapEnd = Math.min(busy.startMs, maxAllowedEnd);
          if (gapEnd - freeCursor >= durationMs) {
            const sDate = new Date(freeCursor);
            const eDate = new Date(gapEnd);
            freeSlots.push({
              start: formatInstantInTimeZone(sDate, params.timeZone),
              end: formatInstantInTimeZone(eDate, params.timeZone),
              durationMinutes: Math.floor((gapEnd - freeCursor) / 60_000),
              localLabel: `${dateFmt.format(sDate)} · ${timeFmt.format(sDate)} – ${timeFmt.format(eDate)}`,
            });
          }
        }
        freeCursor = Math.max(freeCursor, busy.endMs);
        if (freeCursor >= maxAllowedEnd) break;
      }

      if (maxAllowedEnd - freeCursor >= durationMs) {
        const sDate = new Date(freeCursor);
        const eDate = new Date(maxAllowedEnd);
        freeSlots.push({
          start: formatInstantInTimeZone(sDate, params.timeZone),
          end: formatInstantInTimeZone(eDate, params.timeZone),
          durationMinutes: Math.floor((maxAllowedEnd - freeCursor) / 60_000),
          localLabel: `${dateFmt.format(sDate)} · ${timeFmt.format(sDate)} – ${timeFmt.format(eDate)}`,
        });
      }
    }

    if (cursorDay >= endKey) break;
    cursorDay = addDaysToDateKey(cursorDay, 1);
  }

  return freeSlots;
}

export async function calendarFindFreeSlots(
  deps: WorkspaceServerDeps,
  userId: string,
  params: {
    startTime?: string;
    endTime?: string;
    durationMinutes?: number;
    attendeeEmails?: string[];
    workHoursStart?: string;
    workHoursEnd?: string;
    timeZone?: string;
  }
): Promise<{
  timeZone: string;
  timeMin: string;
  timeMax: string;
  durationMinutes: number;
  workHoursStart: string;
  workHoursEnd: string;
  slots: CalendarFreeSlot[];
  calendarErrors?: Record<string, string>;
}> {
  const timeZone = await resolveCalendarTimeZone(deps, userId, params.timeZone);
  const now = deps.now ? new Date(deps.now()) : new Date();
  const durationMinutes = Math.max(5, Math.min(720, Number(params.durationMinutes) || 30));
  const workHoursStart = (params.workHoursStart || '08:00').trim();
  const workHoursEnd = (params.workHoursEnd || '20:00').trim();

  const { timeMin, timeMax } = normalizeCalendarTimeWindow({
    startTime: params.startTime,
    endTime: params.endTime,
    timeZone,
    defaultDays: 3,
    now,
  });

  const attendeeList =
    Array.isArray(params.attendeeEmails) && params.attendeeEmails.length > 0
      ? Array.from(new Set(params.attendeeEmails.map((e) => String(e || '').trim()).filter(Boolean)))
      : ['primary'];

  const fbResp = await callCalendarApiForUser<{
    calendars?: Record<
      string,
      {
        busy?: Array<{ start?: string; end?: string }>;
        errors?: Array<{ domain?: string; reason?: string }>;
      }
    >;
  }>(deps, userId, '/freeBusy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      timeMin,
      timeMax,
      timeZone,
      items: attendeeList.map((id) => ({ id })),
    }),
  });

  const busyIntervals: Array<{ startMs: number; endMs: number }> = [];
  const calendarErrors: Record<string, string> = {};

  for (const [calId, info] of Object.entries(fbResp.calendars || {})) {
    if (Array.isArray(info.errors) && info.errors.length > 0) {
      calendarErrors[calId] = info.errors.map((e) => e.reason || 'unavailable').join(', ');
    }
    for (const block of info.busy || []) {
      const startMs = new Date(block.start || '').getTime();
      const endMs = new Date(block.end || '').getTime();
      if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
        busyIntervals.push({ startMs, endMs });
      }
    }
  }

  const slots = computeFreeSlotsFromBusyIntervals({
    windowStartMs: new Date(timeMin).getTime(),
    windowEndMs: new Date(timeMax).getTime(),
    busyIntervals,
    durationMinutes,
    workHoursStart,
    workHoursEnd,
    timeZone,
    nowMs: now.getTime(),
  });

  return {
    timeZone,
    timeMin,
    timeMax,
    durationMinutes,
    workHoursStart,
    workHoursEnd,
    slots,
    ...(Object.keys(calendarErrors).length > 0 ? { calendarErrors } : {}),
  };
}

function normalizeRRuleList(rules?: string[]): string[] | undefined {
  if (!Array.isArray(rules) || rules.length === 0) return undefined;
  const cleaned = rules
    .map((r) => String(r || '').trim())
    .filter(Boolean)
    .map((r) => (/^(RRULE|EXDATE|RDATE|EXRULE):/i.test(r) ? r : `RRULE:${r}`));
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeAttendeeEmails(attendees?: string[]): string[] {
  if (!Array.isArray(attendees)) return [];
  return Array.from(
    new Set(
      attendees
        .map((a) => String(a || '').trim())
        .filter((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a))
    )
  );
}

function buildEventTimePayload(params: {
  startTime: string;
  endTime?: string;
  timeZone: string;
  isAllDay?: boolean;
}): {
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  resolvedIsAllDay: boolean;
} {
  const startRaw = String(params.startTime || '').trim();
  const isDateOnlyStart = /^\d{4}-\d{2}-\d{2}$/.test(startRaw);
  const resolvedIsAllDay = Boolean(params.isAllDay || isDateOnlyStart);

  if (resolvedIsAllDay) {
    const startKey = startRaw.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startKey)) {
      throw new Error('All-day events require YYYY-MM-DD dates.');
    }
    let endDateExclusive: string;
    if (params.endTime && /^\d{4}-\d{2}-\d{2}/.test(params.endTime.trim())) {
      const endKey = params.endTime.trim().slice(0, 10);
      // If user passes same date for start & end all-day, Google requires exclusive next day.
      endDateExclusive = endKey <= startKey ? addDaysToDateKey(startKey, 1) : addDaysToDateKey(endKey, 1);
    } else {
      endDateExclusive = addDaysToDateKey(startKey, 1);
    }
    return {
      start: { date: startKey },
      end: { date: endDateExclusive },
      resolvedIsAllDay: true,
    };
  }

  const parsedStart = parseDateTimeWithZone(startRaw, params.timeZone, 'start');
  let parsedEndRfc3339: string;
  if (params.endTime && params.endTime.trim()) {
    parsedEndRfc3339 = parseDateTimeWithZone(params.endTime, params.timeZone, 'end').rfc3339;
  } else {
    const plus1h = new Date(parsedStart.date.getTime() + 60 * 60_000);
    parsedEndRfc3339 = formatInstantInTimeZone(plus1h, params.timeZone);
  }

  return {
    start: { dateTime: parsedStart.rfc3339, timeZone: params.timeZone },
    end: { dateTime: parsedEndRfc3339, timeZone: params.timeZone },
    resolvedIsAllDay: false,
  };
}

export async function executeDirectCalendarCreate(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  params: {
    summary: string;
    startTime: string;
    endTime?: string;
    timeZone?: string;
    calendarId?: string;
    description?: string;
    location?: string;
    attendees?: string[];
    isAllDay?: boolean;
    addGoogleMeet?: boolean;
    recurrenceRules?: string[];
    colorId?: string;
  }
): Promise<NormalizedCalendarEvent> {
  const calendarId = (params.calendarId || 'primary').trim() || 'primary';
  const summary = String(params.summary || '').trim();
  if (!summary) throw new Error('Event summary/title is required.');
  if (!params.startTime || !params.startTime.trim()) {
    throw new Error('startTime is required.');
  }

  const timeZone = await resolveCalendarTimeZone(deps, userId, params.timeZone);
  const { start, end } = buildEventTimePayload({
    startTime: params.startTime,
    endTime: params.endTime,
    timeZone,
    isAllDay: params.isAllDay,
  });

  const cleanAttendees = sanitizeAttendeeEmails(params.attendees);
  const recurrence = normalizeRRuleList(params.recurrenceRules);
  const addMeet = Boolean(params.addGoogleMeet);

  const requestBody: Record<string, unknown> = {
    summary,
    start,
    end,
    ...(params.description?.trim() ? { description: params.description.trim() } : {}),
    ...(params.location?.trim() ? { location: params.location.trim() } : {}),
    ...(params.colorId?.trim() ? { colorId: params.colorId.trim() } : {}),
    ...(recurrence ? { recurrence } : {}),
    ...(cleanAttendees.length > 0
      ? { attendees: cleanAttendees.map((email) => ({ email })) }
      : {}),
    ...(addMeet
      ? {
          conferenceData: {
            createRequest: {
              requestId: `soul-meet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
              conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
          },
        }
      : {}),
  };

  const qs = new URLSearchParams();
  if (cleanAttendees.length > 0) qs.set('sendUpdates', 'all');
  if (addMeet) qs.set('conferenceDataVersion', '1');
  const querySuffix = qs.toString() ? `?${qs.toString()}` : '';

  const created = await callCalendarApiForUser<GoogleCalendarApiEventRaw>(
    deps,
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events${querySuffix}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    }
  );

  return normalizeCalendarEvent(created, calendarId, timeZone, undefined, userEmail);
}

export async function calendarCreateEvent(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  params: {
    summary: string;
    startTime: string;
    endTime?: string;
    timeZone?: string;
    calendarId?: string;
    description?: string;
    location?: string;
    attendees?: string[];
    isAllDay?: boolean;
    addGoogleMeet?: boolean;
    recurrenceRules?: string[];
    colorId?: string;
  }
): Promise<{
  toolResult: Record<string, unknown>;
  uiAction: CalendarUiAction;
}> {
  const calendarId = (params.calendarId || 'primary').trim() || 'primary';
  const summary = String(params.summary || '').trim();
  if (!summary) throw new Error('Event summary/title is required.');
  if (!params.startTime || !params.startTime.trim()) {
    throw new Error('startTime is required.');
  }

  const timeZone = await resolveCalendarTimeZone(deps, userId, params.timeZone);
  const cleanAttendees = sanitizeAttendeeEmails(params.attendees);
  const lowerSelf = userEmail ? userEmail.trim().toLowerCase() : '';
  const externalAttendees = cleanAttendees.filter((email) => email.toLowerCase() !== lowerSelf);

  if (externalAttendees.length > 0) {
    const { start, end, resolvedIsAllDay } = buildEventTimePayload({
      startTime: params.startTime,
      endTime: params.endTime,
      timeZone,
      isAllDay: params.isAllDay,
    });
    const preview = normalizeCalendarEvent(
      {
        id: 'pending-invite',
        summary,
        description: params.description,
        location: params.location,
        start,
        end,
        recurrence: normalizeRRuleList(params.recurrenceRules),
        attendees: cleanAttendees.map((email) => ({ email, responseStatus: 'needsAction' })),
      },
      calendarId,
      timeZone,
      undefined,
      userEmail
    );

    const uiAction: CalendarUiAction = {
      type: 'calendar_confirm_action',
      action: 'create_event',
      title: `Send Calendar Invite: ${summary}`,
      summary: `Invites ${externalAttendees.join(', ')} (${preview.formattedDate} · ${preview.formattedTimeRange})`,
      calendarId,
      eventPreview: preview,
      createPayload: {
        summary,
        startTime: params.startTime,
        ...(params.endTime ? { endTime: params.endTime } : {}),
        timeZone,
        calendarId,
        ...(params.description ? { description: params.description } : {}),
        ...(params.location ? { location: params.location } : {}),
        attendees: cleanAttendees,
        isAllDay: resolvedIsAllDay,
        addGoogleMeet: Boolean(params.addGoogleMeet),
        ...(params.recurrenceRules ? { recurrenceRules: params.recurrenceRules } : {}),
        ...(params.colorId ? { colorId: params.colorId } : {}),
      },
    };

    return {
      toolResult: {
        status: 'awaiting_user_confirmation',
        reason: 'External guests are invited; confirmation card rendered in chat.',
        eventPreview: preview,
      },
      uiAction,
    };
  }

  const created = await executeDirectCalendarCreate(deps, userId, userEmail, {
    ...params,
    timeZone,
    calendarId,
    attendees: cleanAttendees,
  });

  return {
    toolResult: {
      status: 'created',
      event: created,
    },
    uiAction: {
      type: 'calendar_events_card',
      mode: 'created',
      title: 'Event Scheduled',
      timeZone: created.timeZone,
      events: [created],
    },
  };
}

export async function calendarUpdateEvent(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  params: {
    eventId: string;
    calendarId?: string;
    summary?: string;
    startTime?: string;
    endTime?: string;
    timeZone?: string;
    description?: string;
    location?: string;
    addAttendees?: string[];
    removeAttendeeEmails?: string[];
    addGoogleMeet?: boolean;
    colorId?: string;
  }
): Promise<{
  toolResult: { status: 'updated'; event: NormalizedCalendarEvent };
  uiAction: CalendarUiAction;
}> {
  const calendarId = (params.calendarId || 'primary').trim() || 'primary';
  const eventId = String(params.eventId || '').trim();
  if (!eventId) throw new Error('eventId is required.');

  const existing = await callCalendarApiForUser<GoogleCalendarApiEventRaw>(
    deps,
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`
  );

  const timeZone = await resolveCalendarTimeZone(
    deps,
    userId,
    params.timeZone || existing.start?.timeZone
  );

  const patchBody: Record<string, unknown> = {};
  if (params.summary !== undefined) patchBody.summary = params.summary;
  if (params.description !== undefined) patchBody.description = params.description;
  if (params.location !== undefined) patchBody.location = params.location;
  if (params.colorId !== undefined) patchBody.colorId = params.colorId;

  const existingIsAllDay = Boolean(existing.start?.date && !existing.start?.dateTime);

  if (params.startTime !== undefined) {
    if (existingIsAllDay || /^\d{4}-\d{2}-\d{2}$/.test(params.startTime.trim())) {
      const startKey = params.startTime.trim().slice(0, 10);
      let endKeyExclusive: string;
      if (params.endTime !== undefined) {
        const rawEndKey = params.endTime.trim().slice(0, 10);
        endKeyExclusive =
          rawEndKey <= startKey ? addDaysToDateKey(startKey, 1) : addDaysToDateKey(rawEndKey, 1);
      } else if (existing.start?.date && existing.end?.date) {
        const prevStartMs = Date.parse(`${existing.start.date}T00:00:00Z`);
        const prevEndMs = Date.parse(`${existing.end.date}T00:00:00Z`);
        const daySpan = Math.max(1, Math.round((prevEndMs - prevStartMs) / 86_400_000));
        endKeyExclusive = addDaysToDateKey(startKey, daySpan);
      } else {
        endKeyExclusive = addDaysToDateKey(startKey, 1);
      }
      patchBody.start = { date: startKey, dateTime: null, timeZone: null };
      patchBody.end = { date: endKeyExclusive, dateTime: null, timeZone: null };
    } else {
      const newStart = parseDateTimeWithZone(params.startTime, timeZone, 'start');
      let newEndRfc3339: string;
      if (params.endTime !== undefined) {
        newEndRfc3339 = parseDateTimeWithZone(params.endTime, timeZone, 'end').rfc3339;
      } else {
        // Preserve original event's exact duration when endTime is omitted
        let durationMs = 60 * 60_000;
        if (existing.start?.dateTime && existing.end?.dateTime) {
          const origStart = new Date(existing.start.dateTime).getTime();
          const origEnd = new Date(existing.end.dateTime).getTime();
          if (Number.isFinite(origStart) && Number.isFinite(origEnd) && origEnd > origStart) {
            durationMs = origEnd - origStart;
          }
        }
        newEndRfc3339 = formatInstantInTimeZone(
          new Date(newStart.date.getTime() + durationMs),
          timeZone
        );
      }
      patchBody.start = { dateTime: newStart.rfc3339, timeZone, date: null };
      patchBody.end = { dateTime: newEndRfc3339, timeZone, date: null };
    }
  } else if (params.endTime !== undefined) {
    if (existingIsAllDay || /^\d{4}-\d{2}-\d{2}$/.test(params.endTime.trim())) {
      const startKey = existing.start?.date || params.endTime.trim().slice(0, 10);
      const rawEndKey = params.endTime.trim().slice(0, 10);
      const endKeyExclusive =
        rawEndKey <= startKey ? addDaysToDateKey(startKey, 1) : addDaysToDateKey(rawEndKey, 1);
      patchBody.end = { date: endKeyExclusive };
    } else {
      patchBody.end = {
        dateTime: parseDateTimeWithZone(params.endTime, timeZone, 'end').rfc3339,
        timeZone,
      };
    }
  }

  const addEmails = sanitizeAttendeeEmails(params.addAttendees);
  const removeSet = new Set(
    (params.removeAttendeeEmails || []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean)
  );
  if (addEmails.length > 0 || removeSet.size > 0) {
    const merged = (existing.attendees || []).filter(
      (a) => a.email && !removeSet.has(a.email.toLowerCase())
    );
    const present = new Set(merged.map((a) => a.email!.toLowerCase()));
    for (const email of addEmails) {
      if (!present.has(email.toLowerCase())) {
        merged.push({ email });
        present.add(email.toLowerCase());
      }
    }
    patchBody.attendees = merged;
  }

  let addMeetQuery = false;
  if (params.addGoogleMeet && !existing.hangoutLink) {
    patchBody.conferenceData = {
      createRequest: {
        requestId: `soul-meet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    };
    addMeetQuery = true;
  }

  const finalAttendees = Array.isArray(patchBody.attendees)
    ? patchBody.attendees
    : existing.attendees || [];
  const qs = new URLSearchParams();
  if (finalAttendees.length > 0) qs.set('sendUpdates', 'all');
  if (addMeetQuery) qs.set('conferenceDataVersion', '1');
  const querySuffix = qs.toString() ? `?${qs.toString()}` : '';

  const updatedRaw = await callCalendarApiForUser<GoogleCalendarApiEventRaw>(
    deps,
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}${querySuffix}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patchBody),
    }
  );

  const event = normalizeCalendarEvent(updatedRaw, calendarId, timeZone, undefined, userEmail);
  return {
    toolResult: { status: 'updated', event },
    uiAction: {
      type: 'calendar_events_card',
      mode: 'updated',
      title: 'Event Updated',
      timeZone: event.timeZone,
      events: [event],
    },
  };
}

export async function calendarRespondToEvent(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  params: {
    eventId: string;
    responseStatus: 'accepted' | 'tentative' | 'declined';
    comment?: string;
    calendarId?: string;
  }
): Promise<{
  toolResult: { status: 'rsvp_updated'; event: NormalizedCalendarEvent };
  uiAction: CalendarUiAction;
}> {
  const calendarId = (params.calendarId || 'primary').trim() || 'primary';
  const eventId = String(params.eventId || '').trim();
  if (!eventId) throw new Error('eventId is required.');

  const status = String(params.responseStatus || '').trim() as
    | 'accepted'
    | 'tentative'
    | 'declined';
  if (!['accepted', 'tentative', 'declined'].includes(status)) {
    throw new Error('responseStatus must be accepted, tentative, or declined.');
  }

  const existing = await callCalendarApiForUser<GoogleCalendarApiEventRaw>(
    deps,
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`
  );
  const timeZone = await resolveCalendarTimeZone(deps, userId, existing.start?.timeZone);

  const attendees = [...(existing.attendees || [])];
  const lowerSelf = userEmail ? userEmail.trim().toLowerCase() : '';
  let selfIdx = attendees.findIndex(
    (a) => a.self || (lowerSelf && a.email?.toLowerCase() === lowerSelf)
  );

  if (selfIdx >= 0) {
    attendees[selfIdx] = {
      ...attendees[selfIdx],
      responseStatus: status,
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
    };
  } else if (lowerSelf) {
    attendees.push({
      email: userEmail.trim(),
      self: true,
      responseStatus: status,
      ...(params.comment !== undefined ? { comment: params.comment } : {}),
    });
    selfIdx = attendees.length - 1;
  } else {
    throw new Error('Could not find your attendee entry on this event to submit an RSVP.');
  }

  const updatedRaw = await callCalendarApiForUser<GoogleCalendarApiEventRaw>(
    deps,
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attendees }),
    }
  );

  const event = normalizeCalendarEvent(updatedRaw, calendarId, timeZone, undefined, userEmail);
  return {
    toolResult: { status: 'rsvp_updated', event },
    uiAction: {
      type: 'calendar_events_card',
      mode: 'rsvp',
      title: `RSVP: ${status === 'accepted' ? 'Accepted' : status === 'tentative' ? 'Maybe' : 'Declined'}`,
      timeZone: event.timeZone,
      events: [event],
    },
  };
}

export async function calendarDeleteEvent(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  params: {
    eventId: string;
    calendarId?: string;
    timeZone?: string;
  }
): Promise<{
  toolResult: Record<string, unknown>;
  uiAction: CalendarUiAction;
}> {
  const calendarId = (params.calendarId || 'primary').trim() || 'primary';
  const eventId = String(params.eventId || '').trim();
  if (!eventId) throw new Error('eventId is required.');

  const timeZone = await resolveCalendarTimeZone(deps, userId, params.timeZone);
  const existing = await callCalendarApiForUser<GoogleCalendarApiEventRaw>(
    deps,
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`
  );
  const preview = normalizeCalendarEvent(existing, calendarId, timeZone, undefined, userEmail);

  return {
    toolResult: {
      status: 'awaiting_user_confirmation',
      reason: 'Deletion paused for user confirmation in chat.',
      event: preview,
    },
    uiAction: {
      type: 'calendar_confirm_action',
      action: 'delete_event',
      title: `Delete Event: ${preview.title}`,
      summary: `${preview.formattedDate} · ${preview.formattedTimeRange}${
        preview.attendees.length > 0 ? ` · Notifies ${preview.attendees.length} guest(s)` : ''
      }`,
      calendarId,
      eventId,
      eventPreview: preview,
    },
  };
}

export async function executeConfirmedCalendarAction(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  payload: Record<string, unknown>
): Promise<{
  ok: boolean;
  message: string;
  data?: Record<string, unknown>;
}> {
  const action = String(payload.action || '').trim();

  switch (action) {
    case 'create_event': {
      const createPayload =
        payload.createPayload && typeof payload.createPayload === 'object'
          ? (payload.createPayload as Record<string, unknown>)
          : payload;
      const created = await executeDirectCalendarCreate(deps, userId, userEmail, {
        summary: String(createPayload.summary || ''),
        startTime: String(createPayload.startTime || ''),
        endTime: typeof createPayload.endTime === 'string' ? createPayload.endTime : undefined,
        timeZone: typeof createPayload.timeZone === 'string' ? createPayload.timeZone : undefined,
        calendarId:
          typeof createPayload.calendarId === 'string' ? createPayload.calendarId : 'primary',
        description:
          typeof createPayload.description === 'string' ? createPayload.description : undefined,
        location:
          typeof createPayload.location === 'string' ? createPayload.location : undefined,
        attendees: Array.isArray(createPayload.attendees)
          ? createPayload.attendees.map((x) => String(x))
          : undefined,
        isAllDay: Boolean(createPayload.isAllDay),
        addGoogleMeet: Boolean(createPayload.addGoogleMeet),
        recurrenceRules: Array.isArray(createPayload.recurrenceRules)
          ? createPayload.recurrenceRules.map((x) => String(x))
          : undefined,
        colorId: typeof createPayload.colorId === 'string' ? createPayload.colorId : undefined,
      });
      return {
        ok: true,
        message: `Scheduled "${created.title}" (${created.formattedDate} · ${created.formattedTimeRange})`,
        data: { event: created },
      };
    }

    case 'delete_event': {
      const calendarId = String(payload.calendarId || 'primary').trim() || 'primary';
      const eventId = String(payload.eventId || '').trim();
      if (!eventId) throw new Error('eventId is required.');

      let hasGuests = false;
      try {
        const existing = await callCalendarApiForUser<GoogleCalendarApiEventRaw>(
          deps,
          userId,
          `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`
        );
        hasGuests = Array.isArray(existing.attendees) && existing.attendees.length > 0;
      } catch {
        // Proceed with delete attempt
      }

      const qs = hasGuests ? '?sendUpdates=all' : '';
      await callCalendarApiForUser(
        deps,
        userId,
        `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}${qs}`,
        { method: 'DELETE' }
      );
      return {
        ok: true,
        message: hasGuests
          ? 'Canceled event and notified invited guests.'
          : 'Removed event from Google Calendar.',
        data: { deleted: true },
      };
    }

    case 'rsvp_event': {
      const res = await calendarRespondToEvent(deps, userId, userEmail, {
        calendarId: typeof payload.calendarId === 'string' ? payload.calendarId : 'primary',
        eventId: String(payload.eventId || ''),
        responseStatus: String(payload.responseStatus || 'accepted') as
          | 'accepted'
          | 'tentative'
          | 'declined',
        comment: typeof payload.comment === 'string' ? payload.comment : undefined,
      });
      return {
        ok: true,
        message: `Updated RSVP to ${res.toolResult.event.selfResponseStatus || 'updated'}`,
        data: { event: res.toolResult.event },
      };
    }

    default:
      throw new Error(`Unsupported Google Calendar action "${action}".`);
  }
}
