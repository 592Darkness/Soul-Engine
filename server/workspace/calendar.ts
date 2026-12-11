import {
  createWorkspaceServerDeps,
  getOrRefreshWorkspaceTokenForUser,
} from '../../src/utils/googleWorkspaceServer.ts';

const CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';

export interface CalendarEventCardPayload {
  actionType: 'calendar_event_card';
  operation: 'listed' | 'created' | 'updated' | 'deleted';
  title: string;
  startTime: string;
  endTime: string;
  isAllDay?: boolean;
  timeZone?: string;
  location?: string;
  meetLink?: string;
  attendees?: Array<{ email: string; responseStatus?: string }>;
}

interface GoogleCalendarEventRaw {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  colorId?: string;
  status?: string;
  hangoutLink?: string;
  recurrence?: string[];
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  attendees?: Array<{ email?: string; displayName?: string; responseStatus?: string; self?: boolean }>;
  conferenceData?: {
    entryPoints?: Array<{ entryPointType?: string; uri?: string }>;
  };
}

async function getValidCalendarAccessToken(userId: string): Promise<string> {
  const { deps, configError } = createWorkspaceServerDeps();
  if (!deps) {
    throw new Error(configError || 'Server Workspace OAuth configuration incomplete.');
  }
  const result = await getOrRefreshWorkspaceTokenForUser(deps, { userId });
  if (result.status !== 200 || typeof result.body?.access_token !== 'string' || !result.body.access_token) {
    throw new Error(
      (result.body as { error?: string } | undefined)?.error ||
        'Google Workspace is not connected or token refresh failed.'
    );
  }
  return result.body.access_token;
}

async function calendarFetch<T>(
  userId: string,
  path: string,
  init?: RequestInit
): Promise<T> {
  const accessToken = await getValidCalendarAccessToken(userId);
  const res = await fetch(`${CALENDAR_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  if (res.status === 204) {
    return {} as T;
  }

  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (!res.ok) {
    const errMsg =
      (data as { error?: { message?: string } })?.error?.message ||
      `Google Calendar API error (${res.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}

async function resolveUserTimeZone(userId: string, explicitTz?: string): Promise<string> {
  if (explicitTz?.trim()) return explicitTz.trim();
  try {
    const primary = await calendarFetch<{ timeZone?: string }>(userId, '/calendars/primary');
    if (primary.timeZone) return primary.timeZone;
  } catch {
    // fallback below
  }
  return 'UTC';
}

function getTzOffsetString(date: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    }).formatToParts(date);
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT+00:00';
    const match = tzPart.match(/GMT([+-]\d{2}:\d{2})/);
    return match ? match[1] : 'Z';
  } catch {
    return 'Z';
  }
}

function expandDateOnlyBoundary(
  raw: string | undefined,
  isEnd: boolean,
  timeZone: string
): string | undefined {
  if (!raw?.trim()) return undefined;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const timePart = isEnd ? '23:59:59' : '00:00:00';
    const probe = new Date(`${trimmed}T${timePart}Z`);
    const offset = getTzOffsetString(probe, timeZone);
    return `${trimmed}T${timePart}${offset}`;
  }
  return trimmed;
}

function toEventCard(
  ev: GoogleCalendarEventRaw,
  operation: CalendarEventCardPayload['operation'],
  fallbackTz?: string
): CalendarEventCardPayload {
  const isAllDay = Boolean(ev.start?.date && !ev.start?.dateTime);
  const meetEntry = ev.conferenceData?.entryPoints?.find(
    (e) => e.entryPointType === 'video' && e.uri
  );
  return {
    actionType: 'calendar_event_card',
    operation,
    title: ev.summary || '(Untitled Event)',
    startTime: ev.start?.dateTime || ev.start?.date || '',
    endTime: ev.end?.dateTime || ev.end?.date || '',
    isAllDay,
    timeZone: ev.start?.timeZone || fallbackTz,
    location: ev.location || undefined,
    meetLink: ev.hangoutLink || meetEntry?.uri || undefined,
    attendees: (ev.attendees || [])
      .filter((a) => a.email)
      .map((a) => ({
        email: a.email as string,
        responseStatus: a.responseStatus,
      })),
  };
}

export async function calendarListCalendars(userId: string) {
  const data = await calendarFetch<{
    items?: Array<{
      id: string;
      summary?: string;
      timeZone?: string;
      primary?: boolean;
      accessRole?: string;
    }>;
  }>(userId, '/users/me/calendarList');

  return {
    calendars: (data.items || []).map((c) => ({
      id: c.id,
      summary: c.summary || c.id,
      timeZone: c.timeZone || 'UTC',
      primary: Boolean(c.primary),
      accessRole: c.accessRole || 'reader',
    })),
  };
}

export async function calendarListEvents(
  userId: string,
  params: {
    calendarId?: string;
    startTime?: string;
    endTime?: string;
    query?: string;
    maxResults?: number;
    timeZone?: string;
  },
  defaultTimeZone?: string
) {
  const calendarId = params.calendarId?.trim() || 'primary';
  const tz = await resolveUserTimeZone(userId, params.timeZone || defaultTimeZone);
  const maxResults = Math.min(Math.max(Number(params.maxResults) || 25, 1), 100);

  const qs = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(maxResults),
    timeZone: tz,
  });

  const timeMin = expandDateOnlyBoundary(params.startTime, false, tz);
  const timeMax = expandDateOnlyBoundary(params.endTime, true, tz);
  if (timeMin) qs.set('timeMin', timeMin);
  if (timeMax) qs.set('timeMax', timeMax);
  if (params.query?.trim()) qs.set('q', params.query.trim());

  const data = await calendarFetch<{ items?: GoogleCalendarEventRaw[] }>(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events?${qs.toString()}`
  );

  const items = data.items || [];
  return {
    timeZone: tz,
    events: items.map((ev) => ({
      id: ev.id,
      summary: ev.summary || '(Untitled Event)',
      start: ev.start,
      end: ev.end,
      location: ev.location || '',
      hangoutLink: ev.hangoutLink || '',
      attendees: (ev.attendees || []).map((a) => ({
        email: a.email || '',
        responseStatus: a.responseStatus || 'needsAction',
      })),
    })),
    cards: items.map((ev) => toEventCard(ev, 'listed', tz)),
  };
}

export async function calendarGetEvent(
  userId: string,
  params: { calendarId?: string; eventId: string }
) {
  const calendarId = params.calendarId?.trim() || 'primary';
  const ev = await calendarFetch<GoogleCalendarEventRaw>(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(params.eventId)}`
  );
  return {
    id: ev.id,
    summary: ev.summary || '(Untitled Event)',
    description: ev.description || '',
    location: ev.location || '',
    start: ev.start,
    end: ev.end,
    recurrence: ev.recurrence || [],
    hangoutLink: ev.hangoutLink || '',
    attendees: (ev.attendees || []).map((a) => ({
      email: a.email || '',
      displayName: a.displayName || '',
      responseStatus: a.responseStatus || 'needsAction',
    })),
  };
}

export async function calendarFindFreeSlots(
  userId: string,
  params: {
    startTime: string;
    endTime: string;
    durationMinutes?: number;
    attendeeEmails?: string[];
    workHoursStart?: string;
    workHoursEnd?: string;
    timeZone?: string;
  },
  defaultTimeZone?: string
) {
  const tz = await resolveUserTimeZone(userId, params.timeZone || defaultTimeZone);
  const durationMinutes = Math.max(Number(params.durationMinutes) || 30, 5);
  const durationMs = durationMinutes * 60_000;
  const attendees =
    Array.isArray(params.attendeeEmails) && params.attendeeEmails.length > 0
      ? params.attendeeEmails
      : ['primary'];

  const timeMin = expandDateOnlyBoundary(params.startTime, false, tz) || params.startTime;
  const timeMax = expandDateOnlyBoundary(params.endTime, true, tz) || params.endTime;

  const fb = await calendarFetch<{
    calendars?: Record<string, { busy?: Array<{ start: string; end: string }> }>;
  }>(userId, '/freeBusy', {
    method: 'POST',
    body: JSON.stringify({
      timeMin,
      timeMax,
      timeZone: tz,
      items: attendees.map((id) => ({ id })),
    }),
  });

  const busyIntervals: Array<{ start: number; end: number }> = [];
  for (const cal of Object.values(fb.calendars || {})) {
    for (const b of cal.busy || []) {
      const s = Date.parse(b.start);
      const e = Date.parse(b.end);
      if (!Number.isNaN(s) && !Number.isNaN(e) && e > s) {
        busyIntervals.push({ start: s, end: e });
      }
    }
  }
  busyIntervals.sort((a, b) => a.start - b.start);

  const mergedBusy: Array<{ start: number; end: number }> = [];
  for (const interval of busyIntervals) {
    const last = mergedBusy[mergedBusy.length - 1];
    if (!last || interval.start > last.end) {
      mergedBusy.push({ ...interval });
    } else {
      last.end = Math.max(last.end, interval.end);
    }
  }

  const windowStart = Date.parse(timeMin);
  const windowEnd = Date.parse(timeMax);
  const freeSlots: Array<{ start: string; end: string; durationMinutes: number }> = [];

  let cursor = windowStart;
  for (const busy of mergedBusy) {
    if (busy.start > cursor && busy.start - cursor >= durationMs) {
      freeSlots.push({
        start: new Date(cursor).toISOString(),
        end: new Date(busy.start).toISOString(),
        durationMinutes: Math.floor((busy.start - cursor) / 60_000),
      });
    }
    cursor = Math.max(cursor, busy.end);
  }
  if (windowEnd > cursor && windowEnd - cursor >= durationMs) {
    freeSlots.push({
      start: new Date(cursor).toISOString(),
      end: new Date(windowEnd).toISOString(),
      durationMinutes: Math.floor((windowEnd - cursor) / 60_000),
    });
  }

  return {
    timeZone: tz,
    durationMinutes,
    workHoursStart: params.workHoursStart || '08:00',
    workHoursEnd: params.workHoursEnd || '20:00',
    freeSlots,
  };
}

export async function calendarCreateEvent(
  userId: string,
  params: {
    summary: string;
    startTime: string;
    endTime: string;
    timeZone?: string;
    calendarId?: string;
    description?: string;
    location?: string;
    attendees?: string[];
    isAllDay?: boolean;
    addGoogleMeet?: boolean;
    recurrenceRules?: string[];
    colorId?: string;
  },
  defaultTimeZone?: string
) {
  const calendarId = params.calendarId?.trim() || 'primary';
  const tz = await resolveUserTimeZone(userId, params.timeZone || defaultTimeZone);
  const hasAttendees = Array.isArray(params.attendees) && params.attendees.length > 0;

  const qs = new URLSearchParams();
  if (params.addGoogleMeet) qs.set('conferenceDataVersion', '1');
  if (hasAttendees) qs.set('sendUpdates', 'all');

  const body: Record<string, unknown> = {
    summary: params.summary,
    ...(params.description ? { description: params.description } : {}),
    ...(params.location ? { location: params.location } : {}),
    ...(params.colorId ? { colorId: params.colorId } : {}),
    ...(Array.isArray(params.recurrenceRules) && params.recurrenceRules.length > 0
      ? { recurrence: params.recurrenceRules }
      : {}),
    ...(hasAttendees
      ? { attendees: params.attendees!.map((email) => ({ email })) }
      : {}),
    ...(params.isAllDay
      ? {
          start: { date: params.startTime.slice(0, 10) },
          end: { date: params.endTime.slice(0, 10) },
        }
      : {
          start: { dateTime: params.startTime, timeZone: tz },
          end: { dateTime: params.endTime, timeZone: tz },
        }),
    ...(params.addGoogleMeet
      ? {
          conferenceData: {
            createRequest: {
              requestId: `soul-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
          },
        }
      : {}),
  };

  const created = await calendarFetch<GoogleCalendarEventRaw>(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events${qs.toString() ? `?${qs.toString()}` : ''}`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    }
  );

  return {
    event: created,
    cards: [toEventCard(created, 'created', tz)],
  };
}

export async function calendarUpdateEvent(
  userId: string,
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
  },
  defaultTimeZone?: string
) {
  const calendarId = params.calendarId?.trim() || 'primary';
  const existing = await calendarFetch<GoogleCalendarEventRaw>(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(params.eventId)}`
  );

  const tz = await resolveUserTimeZone(
    userId,
    params.timeZone || existing.start?.timeZone || defaultTimeZone
  );

  const patch: Record<string, unknown> = {};
  if (params.summary !== undefined) patch.summary = params.summary;
  if (params.description !== undefined) patch.description = params.description;
  if (params.location !== undefined) patch.location = params.location;
  if (params.colorId !== undefined) patch.colorId = params.colorId;

  if (params.startTime !== undefined) {
    const isAllDay = /^\d{4}-\d{2}-\d{2}$/.test(params.startTime.trim());
    if (isAllDay) {
      patch.start = { date: params.startTime.trim() };
      if (params.endTime !== undefined) {
        patch.end = { date: params.endTime.trim() };
      }
    } else {
      patch.start = { dateTime: params.startTime, timeZone: tz };
      if (params.endTime !== undefined) {
        patch.end = { dateTime: params.endTime, timeZone: tz };
      } else if (existing.start?.dateTime && existing.end?.dateTime) {
        const durationMs =
          Date.parse(existing.end.dateTime) - Date.parse(existing.start.dateTime);
        if (!Number.isNaN(durationMs) && durationMs > 0) {
          const newEnd = new Date(Date.parse(params.startTime) + durationMs).toISOString();
          patch.end = { dateTime: newEnd, timeZone: tz };
        }
      }
    }
  } else if (params.endTime !== undefined) {
    const isAllDay = /^\d{4}-\d{2}-\d{2}$/.test(params.endTime.trim());
    patch.end = isAllDay
      ? { date: params.endTime.trim() }
      : { dateTime: params.endTime, timeZone: tz };
  }

  if (params.addAttendees?.length || params.removeAttendeeEmails?.length) {
    const removeSet = new Set(
      (params.removeAttendeeEmails || []).map((e) => e.toLowerCase())
    );
    const current = (existing.attendees || []).filter(
      (a) => a.email && !removeSet.has(a.email.toLowerCase())
    );
    const existingSet = new Set(current.map((a) => (a.email || '').toLowerCase()));
    for (const email of params.addAttendees || []) {
      if (!existingSet.has(email.toLowerCase())) {
        current.push({ email });
      }
    }
    patch.attendees = current;
  }

  const qs = new URLSearchParams();
  if (params.addGoogleMeet) {
    qs.set('conferenceDataVersion', '1');
    patch.conferenceData = {
      createRequest: {
        requestId: `soul-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    };
  }

  const updated = await calendarFetch<GoogleCalendarEventRaw>(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(
      params.eventId
    )}${qs.toString() ? `?${qs.toString()}` : ''}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }
  );

  return {
    event: updated,
    cards: [toEventCard(updated, 'updated', tz)],
  };
}

export async function calendarRespondToEvent(
  userId: string,
  params: {
    eventId: string;
    responseStatus: 'accepted' | 'tentative' | 'declined';
    comment?: string;
    calendarId?: string;
  }
) {
  const calendarId = params.calendarId?.trim() || 'primary';
  const existing = await calendarFetch<GoogleCalendarEventRaw>(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(params.eventId)}`
  );

  const attendees = (existing.attendees || []).map((a) =>
    a.self
      ? {
          ...a,
          responseStatus: params.responseStatus,
          ...(params.comment ? { comment: params.comment } : {}),
        }
      : a
  );

  const updated = await calendarFetch<GoogleCalendarEventRaw>(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(params.eventId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ attendees }),
    }
  );

  return {
    responded: true,
    responseStatus: params.responseStatus,
    cards: [toEventCard(updated, 'updated')],
  };
}

export async function calendarDeleteEvent(
  userId: string,
  params: { eventId: string; calendarId?: string }
) {
  const calendarId = params.calendarId?.trim() || 'primary';
  const existing = await calendarFetch<GoogleCalendarEventRaw>(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(params.eventId)}`
  );
  const hasGuests = Array.isArray(existing.attendees) && existing.attendees.length > 0;
  const qs = hasGuests ? '?sendUpdates=all' : '';

  await calendarFetch(
    userId,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(
      params.eventId
    )}${qs}`,
    { method: 'DELETE' }
  );

  return {
    deleted: true,
    cards: [toEventCard(existing, 'deleted')],
  };
}

export async function handleCalendarToolCall(
  userId: string,
  name: string,
  args: Record<string, unknown>,
  defaultTimeZone?: string
): Promise<unknown> {
  switch (name) {
    case 'calendar_list_calendars':
      return calendarListCalendars(userId);
    case 'calendar_list_events':
      return calendarListEvents(
        userId,
        args as {
          calendarId?: string;
          startTime?: string;
          endTime?: string;
          query?: string;
          maxResults?: number;
          timeZone?: string;
        },
        defaultTimeZone
      );
    case 'calendar_get_event':
      return calendarGetEvent(
        userId,
        args as { calendarId?: string; eventId: string }
      );
    case 'calendar_find_free_slots':
      return calendarFindFreeSlots(
        userId,
        args as {
          startTime: string;
          endTime: string;
          durationMinutes?: number;
          attendeeEmails?: string[];
          workHoursStart?: string;
          workHoursEnd?: string;
          timeZone?: string;
        },
        defaultTimeZone
      );
    case 'calendar_create_event':
      return calendarCreateEvent(
        userId,
        args as {
          summary: string;
          startTime: string;
          endTime: string;
          timeZone?: string;
          calendarId?: string;
          description?: string;
          location?: string;
          attendees?: string[];
          isAllDay?: boolean;
          addGoogleMeet?: boolean;
          recurrenceRules?: string[];
          colorId?: string;
        },
        defaultTimeZone
      );
    case 'calendar_update_event':
      return calendarUpdateEvent(
        userId,
        args as {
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
        },
        defaultTimeZone
      );
    case 'calendar_respond_to_event':
      return calendarRespondToEvent(
        userId,
        args as {
          eventId: string;
          responseStatus: 'accepted' | 'tentative' | 'declined';
          comment?: string;
          calendarId?: string;
        }
      );
    case 'calendar_delete_event':
      return calendarDeleteEvent(
        userId,
        args as { eventId: string; calendarId?: string }
      );
    default:
      throw new Error(`Unknown Calendar tool: ${name}`);
  }
}

export const CALENDAR_FUNCTION_DECLARATIONS = [
  {
    name: 'calendar_list_calendars',
    description: 'List all Google Calendars accessible to the user.',
    parameters: {
      type: 'OBJECT',
      properties: {
        includeHidden: {
          type: 'BOOLEAN',
          description: 'Optional flag to include hidden calendars.',
        },
      },
    },
  },
  {
    name: 'calendar_list_events',
    description:
      'List Google Calendar events in a date/time range with singleEvents=true and orderBy=startTime.',
    parameters: {
      type: 'OBJECT',
      properties: {
        calendarId: { type: 'STRING', description: 'Calendar ID (defaults to primary).' },
        startTime: { type: 'STRING', description: 'Start ISO datetime or YYYY-MM-DD.' },
        endTime: { type: 'STRING', description: 'End ISO datetime or YYYY-MM-DD.' },
        query: { type: 'STRING', description: 'Free-text search query.' },
        maxResults: { type: 'INTEGER', description: 'Max events to return.' },
        timeZone: { type: 'STRING', description: 'IANA timezone.' },
      },
    },
  },
  {
    name: 'calendar_get_event',
    description: 'Get full details of a Google Calendar event.',
    parameters: {
      type: 'OBJECT',
      properties: {
        calendarId: { type: 'STRING', description: 'Calendar ID (defaults to primary).' },
        eventId: { type: 'STRING', description: 'Event ID.' },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'calendar_find_free_slots',
    description: 'Find contiguous free time slots across one or more calendars.',
    parameters: {
      type: 'OBJECT',
      properties: {
        startTime: { type: 'STRING', description: 'Range start ISO datetime or YYYY-MM-DD.' },
        endTime: { type: 'STRING', description: 'Range end ISO datetime or YYYY-MM-DD.' },
        durationMinutes: { type: 'INTEGER', description: 'Minimum slot duration in minutes.' },
        attendeeEmails: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Attendee emails or "primary".',
        },
        workHoursStart: { type: 'STRING', description: 'Work hours start HH:MM.' },
        workHoursEnd: { type: 'STRING', description: 'Work hours end HH:MM.' },
        timeZone: { type: 'STRING', description: 'IANA timezone.' },
      },
      required: ['startTime', 'endTime'],
    },
  },
  {
    name: 'calendar_create_event',
    description: 'Create a Google Calendar event (timed, all-day, recurring, or with Google Meet).',
    parameters: {
      type: 'OBJECT',
      properties: {
        summary: { type: 'STRING', description: 'Event title.' },
        startTime: { type: 'STRING', description: 'Start ISO datetime or YYYY-MM-DD.' },
        endTime: { type: 'STRING', description: 'End ISO datetime or YYYY-MM-DD.' },
        timeZone: { type: 'STRING', description: 'IANA timezone.' },
        calendarId: { type: 'STRING', description: 'Calendar ID (defaults to primary).' },
        description: { type: 'STRING', description: 'Event description.' },
        location: { type: 'STRING', description: 'Event location.' },
        attendees: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Attendee email addresses.',
        },
        isAllDay: { type: 'BOOLEAN', description: 'True for all-day date events.' },
        addGoogleMeet: { type: 'BOOLEAN', description: 'True to attach a Google Meet link.' },
        recurrenceRules: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'RFC 5545 RRULE strings.',
        },
        colorId: { type: 'STRING', description: 'Google Calendar colorId.' },
      },
      required: ['summary', 'startTime', 'endTime'],
    },
  },
  {
    name: 'calendar_update_event',
    description: 'Update an existing Google Calendar event, preserving duration if only startTime changes.',
    parameters: {
      type: 'OBJECT',
      properties: {
        eventId: { type: 'STRING', description: 'Event ID.' },
        calendarId: { type: 'STRING', description: 'Calendar ID (defaults to primary).' },
        summary: { type: 'STRING', description: 'Event title.' },
        startTime: { type: 'STRING', description: 'New start ISO datetime or YYYY-MM-DD.' },
        endTime: { type: 'STRING', description: 'New end ISO datetime or YYYY-MM-DD.' },
        timeZone: { type: 'STRING', description: 'IANA timezone.' },
        description: { type: 'STRING', description: 'Event description.' },
        location: { type: 'STRING', description: 'Event location.' },
        addAttendees: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Attendee emails to add.',
        },
        removeAttendeeEmails: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Attendee emails to remove.',
        },
        addGoogleMeet: { type: 'BOOLEAN', description: 'True to attach a Google Meet link.' },
        colorId: { type: 'STRING', description: 'Google Calendar colorId.' },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'calendar_respond_to_event',
    description: 'Respond to a Google Calendar event invitation (accepted, tentative, declined).',
    parameters: {
      type: 'OBJECT',
      properties: {
        eventId: { type: 'STRING', description: 'Event ID.' },
        responseStatus: {
          type: 'STRING',
          description: 'One of: accepted, tentative, declined.',
        },
        comment: { type: 'STRING', description: 'Optional response comment.' },
        calendarId: { type: 'STRING', description: 'Calendar ID (defaults to primary).' },
      },
      required: ['eventId', 'responseStatus'],
    },
  },
  {
    name: 'calendar_delete_event',
    description: 'Delete a Google Calendar event (notifying guests if present).',
    parameters: {
      type: 'OBJECT',
      properties: {
        eventId: { type: 'STRING', description: 'Event ID.' },
        calendarId: { type: 'STRING', description: 'Calendar ID (defaults to primary).' },
      },
      required: ['eventId'],
    },
  },
] as const;
