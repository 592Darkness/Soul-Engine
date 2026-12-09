import type { CalendarEvent } from '../types/soul';
import {
  fetchWithGoogleAuth,
  getGoogleOAuthState,
  getServiceConnectionStatus,
  getValidGoogleAccessToken,
  revokeGoogleAccessToken,
  subscribeOAuthState,
} from '../utils/googleOAuthManager';

const CALENDAR_READ_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
const CALENDAR_WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

export function getCalendarAccessToken(): string | null {
  const gisState = getGoogleOAuthState();
  if (gisState.accessToken && (!gisState.expiresAt || gisState.expiresAt > Date.now())) {
    return gisState.accessToken;
  }
  return null;
}

export function subscribeCalendarAuth(cb: (user: { email?: string | null } | null) => void): () => void {
  return subscribeOAuthState(() => {
    const status = getServiceConnectionStatus('calendar');
    if (status === 'connected' || status === 'partial') {
      cb({ email: 'Google Workspace Calendar' });
    } else {
      cb(null);
    }
  });
}

export async function signInGoogleCalendar(): Promise<{
  user: { email?: string | null };
  token: string | null;
}> {
  const gisToken = await getValidGoogleAccessToken([CALENDAR_READ_SCOPE, CALENDAR_WRITE_SCOPE]);
  return { user: { email: 'Google Workspace Calendar' }, token: gisToken };
}

export async function signOutGoogleCalendar(): Promise<void> {
  await revokeGoogleAccessToken();
}

export async function fetchGoogleCalendarEvents(soulId: string): Promise<CalendarEvent[]> {
  const timeMin = new Date(Date.now() - 3600000).toISOString();
  const timeMax = new Date(Date.now() + 14 * 86400000).toISOString();
  const params = new URLSearchParams({
    timeMin,
    timeMax,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '15',
  });

  const resp = await fetchWithGoogleAuth(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`,
    {},
    [CALENDAR_READ_SCOPE]
  );

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Calendar sync error (${resp.status}): ${errText.slice(0, 140)}`);
  }

  const data = (await resp.json()) as {
    items?: Array<{
      id: string;
      summary?: string;
      description?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
    }>;
  };

  return (data.items || [])
    .filter((item) => item.start?.dateTime || item.start?.date)
    .map((item) => {
      const endISO =
        item.end?.dateTime ||
        (item.end?.date ? new Date(`${item.end.date}T00:00:00`).toISOString() : undefined);
      return {
        id: `gcal-${item.id}`,
        soulId,
        title: item.summary || 'Busy Block',
        dateTimeISO: item.start?.dateTime || new Date(`${item.start?.date}T09:00:00`).toISOString(),
        ...(endISO ? { endDateTimeISO: endISO } : {}),
        notes: item.description ? item.description.slice(0, 140) : 'Synced from Google Calendar',
        source: 'google' as const,
        googleEventId: item.id,
      };
    });
}

export async function createGoogleCalendarEvent(params: {
  title: string;
  dateTimeISO: string;
  notes: string;
}): Promise<{ id: string }> {
  const startMs = new Date(params.dateTimeISO).getTime();
  const endISO = new Date((Number.isNaN(startMs) ? Date.now() : startMs) + 30 * 60000).toISOString();

  const resp = await fetchWithGoogleAuth(
    'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        summary: params.title,
        description: params.notes,
        start: { dateTime: new Date(params.dateTimeISO).toISOString() },
        end: { dateTime: endISO },
      }),
    },
    [CALENDAR_WRITE_SCOPE]
  );

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Failed to create event (${resp.status}): ${errText.slice(0, 140)}`);
  }
  const created = (await resp.json()) as { id: string };
  return { id: created.id };
}

export async function deleteGoogleCalendarEvent(googleEventId: string): Promise<void> {
  const resp = await fetchWithGoogleAuth(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(googleEventId)}`,
    {
      method: 'DELETE',
    },
    [CALENDAR_WRITE_SCOPE]
  );
  if (!resp.ok && resp.status !== 404 && resp.status !== 410) {
    throw new Error(`Failed to remove Google Calendar event (${resp.status}).`);
  }
}
