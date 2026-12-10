import type * as webPush from 'web-push';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createWorkspaceServerDeps,
  getOrRefreshWorkspaceTokenForUser,
  getSupabaseAdminClient,
  readServerWorkspaceEnv,
  type WorkspaceServerDeps,
} from './googleWorkspaceServer.ts';
import type { CloudUserSettingsPayload } from './supabaseSyncUtils.ts';

export const WORKSPACE_POLL_INTERVAL_MS = 10 * 60_000;
const SNAPSHOT_MAX_AGE_MS = 15 * 60_000;
const PROACTIVE_REFRESH_BUFFER_MS = 12 * 60_000;
const REMINDER_MIN_MINUTES = 15;
const REMINDER_MAX_MINUTES = 30;
const GMAIL_READONLY_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
];
const CALENDAR_READONLY_SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];

export interface PollerEmailItem {
  id: string;
  threadId?: string;
  from: string;
  subject: string;
  snippet: string;
  labelIds: string[];
  internalDateMs: number;
}

export interface PollerCalendarEvent {
  id: string;
  summary: string;
  startISO: string;
  endISO: string;
  location?: string;
  isAllDay: boolean;
}

export interface WorkspacePollerSnapshot {
  userId: string;
  unreadGmailSnapshot: string;
  unreadEmails: PollerEmailItem[];
  upcomingCalendarEvents: PollerCalendarEvent[];
  fetchedAt: number;
}

const snapshotCacheByUser = new Map<string, WorkspacePollerSnapshot>();
const seededEmailUsers = new Set<string>();
const notifiedUrgentEmailIds = new Set<string>();
const notifiedCalendarReminders = new Set<string>();
let isWorkspacePollerRunning = false;

function rememberBounded(set: Set<string>, key: string, maxSize = 600) {
  if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest) set.delete(oldest);
  }
  set.add(key);
}

export function classifyUrgentEmail(email: Pick<PollerEmailItem, 'labelIds' | 'subject' | 'snippet' | 'from'>): {
  isUrgent: boolean;
  reason: string;
} {
  const labels = Array.isArray(email.labelIds) ? email.labelIds : [];
  if (labels.includes('CATEGORY_PROMOTIONS') || labels.includes('CATEGORY_SOCIAL')) {
    return { isUrgent: false, reason: 'promotional_or_social' };
  }

  const isImportantLabel = labels.includes('IMPORTANT');
  const combined = `${email.subject || ''} ${email.snippet || ''}`.toLowerCase();
  const hasUrgentKeywords =
    /\b(urgent|asap|action required|immediate|security alert|suspicious|unauthorized|password reset|2fa|verification code|payment failed|invoice due|overdue|flight|boarding|canceled|cancelled|rescheduled|deadline today)\b/i.test(
      combined
    );

  if (isImportantLabel && hasUrgentKeywords) {
    return { isUrgent: true, reason: 'important_and_urgent_keyword' };
  }
  if (isImportantLabel) {
    return { isUrgent: true, reason: 'gmail_important' };
  }
  if (hasUrgentKeywords) {
    return { isUrgent: true, reason: 'urgent_keyword' };
  }
  return { isUrgent: false, reason: 'routine' };
}

export function findCalendarEventsInReminderWindow(
  events: PollerCalendarEvent[],
  nowMs = Date.now()
): Array<{ event: PollerCalendarEvent; minutesUntilStart: number }> {
  const results: Array<{ event: PollerCalendarEvent; minutesUntilStart: number }> = [];
  for (const ev of events) {
    if (ev.isAllDay) continue;
    const startMs = Date.parse(ev.startISO);
    if (!Number.isFinite(startMs)) continue;
    const diffMinutes = (startMs - nowMs) / 60_000;
    if (diffMinutes >= REMINDER_MIN_MINUTES && diffMinutes <= REMINDER_MAX_MINUTES) {
      results.push({
        event: ev,
        minutesUntilStart: Math.round(diffMinutes),
      });
    }
  }
  return results;
}

export function formatUserEventReminderNotification(params: {
  event: PollerCalendarEvent;
  minutesUntilStart: number;
  timeZone: string;
}): {
  title: string;
  body: string;
  tag: string;
} {
  const { event, minutesUntilStart, timeZone } = params;
  let localTime = '';
  try {
    localTime = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(event.startISO));
  } catch {
    localTime = event.startISO;
  }

  const locationSuffix = event.location ? ` @ ${event.location}` : '';
  return {
    title: `Your Calendar Event in ${minutesUntilStart} min`,
    body: `Your personal schedule: "${event.summary}" starts at ${localTime}${locationSuffix}.`,
    tag: `gcal-reminder-${event.id}`,
  };
}

export function formatUrgentEmailNotification(email: PollerEmailItem): {
  title: string;
  body: string;
  tag: string;
} {
  const sender = email.from.replace(/<[^>]+>/g, '').trim() || email.from || 'Inbox';
  const subject = email.subject || '(No Subject)';
  const preview = email.snippet ? ` — ${email.snippet.slice(0, 90)}` : '';
  return {
    title: `Urgent Email from ${sender}`,
    body: `${subject}${preview}`.slice(0, 180),
    tag: `gmail-urgent-${email.id}`,
  };
}

export function getCachedWorkspaceSnapshotForUser(
  userId: string,
  nowMs = Date.now()
): WorkspacePollerSnapshot | null {
  const snap = snapshotCacheByUser.get(userId);
  if (!snap) return null;
  if (nowMs - snap.fetchedAt > SNAPSHOT_MAX_AGE_MS) {
    return null;
  }
  return snap;
}

async function fetchUserUnreadGmailMessages(
  accessToken: string
): Promise<{ emails: PollerEmailItem[]; snapshotText: string }> {
  const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=6&q=${encodeURIComponent(
    'in:inbox is:unread'
  )}`;
  const listResp = await fetch(listUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!listResp.ok) {
    return { emails: [], snapshotText: '' };
  }

  const listData = (await listResp.json()) as {
    messages?: Array<{ id: string; threadId?: string }>;
  };
  const rawList = listData.messages || [];
  if (rawList.length === 0) {
    return { emails: [], snapshotText: '' };
  }

  const fetched = await Promise.all(
    rawList.slice(0, 6).map(async (item): Promise<PollerEmailItem | null> => {
      try {
        const msgUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${item.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`;
        const msgResp = await fetch(msgUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(8000),
        });
        if (!msgResp.ok) return null;
        const data = (await msgResp.json()) as {
          id?: string;
          threadId?: string;
          snippet?: string;
          labelIds?: string[];
          internalDate?: string;
          payload?: { headers?: Array<{ name: string; value: string }> };
        };
        const headers = data.payload?.headers || [];
        const from =
          headers.find((h) => h.name.toLowerCase() === 'from')?.value || 'Unknown Sender';
        const subject =
          headers.find((h) => h.name.toLowerCase() === 'subject')?.value || '(No Subject)';
        const internalDateMs = Number(data.internalDate) || 0;
        const snippet = (data.snippet || '').replace(/\s+/g, ' ').trim();
        return {
          id: data.id || item.id,
          threadId: data.threadId || item.threadId,
          from,
          subject,
          snippet,
          labelIds: Array.isArray(data.labelIds) ? data.labelIds : [],
          internalDateMs,
        };
      } catch {
        return null;
      }
    })
  );

  const emails = fetched.filter((e): e is PollerEmailItem => Boolean(e));
  const snapshotText = emails
    .slice(0, 5)
    .map((e) => {
      const isImp = e.labelIds.includes('IMPORTANT');
      const shortSnippet = e.snippet.slice(0, 100);
      return `- ${isImp ? '[IMPORTANT] ' : ''}From: ${e.from} | Subject: ${e.subject}${
        shortSnippet ? ` | Preview: ${shortSnippet}` : ''
      }`;
    })
    .join('\n');

  return { emails, snapshotText };
}

async function fetchUserUpcomingCalendarEvents(
  accessToken: string,
  nowMs: number
): Promise<PollerCalendarEvent[]> {
  const timeMin = new Date(nowMs - 5 * 60_000).toISOString();
  // Fetch next 24h so heartbeats also see upcoming today/tomorrow user events, while poller alerts on 15-30m
  const timeMax = new Date(nowMs + 24 * 3600_000).toISOString();
  const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=12&timeMin=${encodeURIComponent(
    timeMin
  )}&timeMax=${encodeURIComponent(timeMax)}`;

  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!resp.ok) return [];

  const data = (await resp.json()) as {
    items?: Array<{
      id?: string;
      summary?: string;
      status?: string;
      location?: string;
      start?: { dateTime?: string; date?: string };
      end?: { dateTime?: string; date?: string };
    }>;
  };

  return (data.items || [])
    .filter((item) => item.status !== 'cancelled' && (item.start?.dateTime || item.start?.date))
    .map((item, idx): PollerCalendarEvent => {
      const isAllDay = Boolean(!item.start?.dateTime && item.start?.date);
      const startISO = item.start?.dateTime || item.start?.date || '';
      const endISO = item.end?.dateTime || item.end?.date || '';
      return {
        id: item.id || `gcal-${idx}`,
        summary: (item.summary || 'Busy Block').trim(),
        startISO,
        endISO,
        ...(item.location ? { location: item.location.trim() } : {}),
        isAllDay,
      };
    });
}

async function sendUserWorkspacePushNotification(params: {
  supabaseAdmin: SupabaseClient;
  webPushModule: typeof webPush;
  userId: string;
  userSubs: Array<{ endpoint: string; subscription: webPush.PushSubscription }>;
  payload: {
    title: string;
    body: string;
    tag: string;
    url: string;
  };
}): Promise<number> {
  if (params.userSubs.length === 0) return 0;
  const payloadJson = JSON.stringify({
    title: params.payload.title,
    body: params.payload.body,
    icon: '/pwa-192x192.png',
    tag: params.payload.tag,
    url: params.payload.url,
  });

  let delivered = 0;
  await Promise.all(
    params.userSubs.map(async (subRow) => {
      try {
        await params.webPushModule.sendNotification(subRow.subscription, payloadJson);
        delivered += 1;
      } catch (pushErr) {
        const statusCode =
          typeof pushErr === 'object' && pushErr !== null && 'statusCode' in pushErr
            ? Number((pushErr as { statusCode?: unknown }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          await params.supabaseAdmin
            .from('push_subscriptions')
            .delete()
            .eq('user_id', params.userId)
            .eq('endpoint', subRow.endpoint);
        } else {
          console.warn('[WorkspacePoller] WebPush delivery failed:', statusCode || pushErr);
        }
      }
    })
  );
  return delivered;
}

export interface WorkspacePollerDependencies {
  webPushModule: typeof webPush;
  vapidConfigured: boolean;
}

export async function runWorkspacePollerCycle(
  deps: WorkspacePollerDependencies
): Promise<{ polled: number; refreshed: number; alertsSent: number }> {
  const supabaseAdmin = getSupabaseAdminClient();
  const { deps: workspaceDeps } = createWorkspaceServerDeps();
  if (!supabaseAdmin || !workspaceDeps) {
    return { polled: 0, refreshed: 0, alertsSent: 0 };
  }

  const { data: tokenRows, error: tokErr } = await supabaseAdmin
    .from('google_workspace_tokens')
    .select('user_id, access_token, expires_at, scopes');

  if (tokErr || !tokenRows || tokenRows.length === 0) {
    return { polled: 0, refreshed: 0, alertsSent: 0 };
  }

  const userIds = Array.from(
    new Set(tokenRows.map((r) => String(r.user_id || '')).filter(Boolean))
  );
  if (userIds.length === 0) {
    return { polled: 0, refreshed: 0, alertsSent: 0 };
  }

  const [{ data: settingsRows }, { data: pushRows }] = await Promise.all([
    supabaseAdmin.from('user_settings').select('user_id, settings').in('user_id', userIds),
    supabaseAdmin
      .from('push_subscriptions')
      .select('user_id, endpoint, subscription')
      .in('user_id', userIds),
  ]);

  const settingsByUser = new Map<string, CloudUserSettingsPayload | Record<string, unknown>>();
  for (const row of settingsRows || []) {
    if (row.user_id && row.settings && typeof row.settings === 'object') {
      settingsByUser.set(String(row.user_id), row.settings as CloudUserSettingsPayload);
    }
  }

  const pushByUser = new Map<
    string,
    Array<{ endpoint: string; subscription: webPush.PushSubscription }>
  >();
  for (const row of pushRows || []) {
    const uid = String(row.user_id || '');
    if (!uid || !row.endpoint || !row.subscription) continue;
    const list = pushByUser.get(uid) || [];
    list.push({
      endpoint: String(row.endpoint),
      subscription: row.subscription as webPush.PushSubscription,
    });
    pushByUser.set(uid, list);
  }

  const nowMs = Date.now();
  let polled = 0;
  let refreshed = 0;
  let alertsSent = 0;

  for (const row of tokenRows) {
    const userId = String(row.user_id || '');
    if (!userId) continue;

    try {
      const expiresAtMs = Date.parse(String(row.expires_at || ''));
      const remainingMs = Number.isFinite(expiresAtMs) ? expiresAtMs - nowMs : -1;
      const shouldForceRefresh = remainingMs < PROACTIVE_REFRESH_BUFFER_MS;

      const tokenResult = await getOrRefreshWorkspaceTokenForUser(
        workspaceDeps as WorkspaceServerDeps,
        {
          userId,
          forceRefresh: shouldForceRefresh,
        }
      );

      if (tokenResult.status !== 200 || typeof tokenResult.body.access_token !== 'string') {
        continue;
      }

      if (tokenResult.body.refreshed) {
        refreshed += 1;
      }

      const accessToken = tokenResult.body.access_token;
      const scopes = Array.isArray(tokenResult.body.scopes)
        ? (tokenResult.body.scopes as string[])
        : Array.isArray(row.scopes)
          ? (row.scopes as string[])
          : [];

      const hasGmailScope =
        scopes.length === 0 || GMAIL_READONLY_SCOPES.some((s) => scopes.includes(s));
      const hasCalendarScope =
        scopes.length === 0 || CALENDAR_READONLY_SCOPES.some((s) => scopes.includes(s));

      const [gmailRes, calendarEvents] = await Promise.all([
        hasGmailScope
          ? fetchUserUnreadGmailMessages(accessToken).catch(() => ({
              emails: [] as PollerEmailItem[],
              snapshotText: '',
            }))
          : Promise.resolve({ emails: [] as PollerEmailItem[], snapshotText: '' }),
        hasCalendarScope
          ? fetchUserUpcomingCalendarEvents(accessToken, nowMs).catch(
              () => [] as PollerCalendarEvent[]
            )
          : Promise.resolve([] as PollerCalendarEvent[]),
      ]);

      const snapshot: WorkspacePollerSnapshot = {
        userId,
        unreadGmailSnapshot: gmailRes.snapshotText,
        unreadEmails: gmailRes.emails,
        upcomingCalendarEvents: calendarEvents.filter((ev) => {
          const startMs = Date.parse(ev.startISO);
          return !Number.isFinite(startMs) || startMs <= nowMs + 60 * 60_000;
        }),
        fetchedAt: nowMs,
      };
      snapshotCacheByUser.set(userId, snapshot);
      polled += 1;

      const userSettings = settingsByUser.get(userId) as CloudUserSettingsPayload | undefined;
      const notificationsEnabled = userSettings?.appSettings?.notificationsEnabled !== false;
      const timeZone =
        String(
          userSettings?.timeZone ||
            userSettings?.timezone ||
            userSettings?.appSettings?.timeZone ||
            'America/Guyana'
        ).trim() || 'America/Guyana';
      const userSubs = pushByUser.get(userId) || [];

      const isUserSeeded = seededEmailUsers.has(userId);
      if (!isUserSeeded) {
        seededEmailUsers.add(userId);
        // Seed older unread messages silently on boot so existing backlog doesn't flood lock-screen
        for (const email of gmailRes.emails) {
          const ageMs = email.internalDateMs > 0 ? nowMs - email.internalDateMs : Infinity;
          if (ageMs > WORKSPACE_POLL_INTERVAL_MS * 1.2) {
            rememberBounded(notifiedUrgentEmailIds, `${userId}:${email.id}`);
          }
        }
      }

      if (!deps.vapidConfigured || !notificationsEnabled || userSubs.length === 0) {
        // Still mark seen so we don't alert later on old messages if notifications are toggled on
        for (const email of gmailRes.emails) {
          rememberBounded(notifiedUrgentEmailIds, `${userId}:${email.id}`);
        }
        continue;
      }

      // 1. Alert on brand-new urgent / important emails
      for (const email of gmailRes.emails) {
        const dedupeKey = `${userId}:${email.id}`;
        if (notifiedUrgentEmailIds.has(dedupeKey)) continue;

        const urgency = classifyUrgentEmail(email);
        rememberBounded(notifiedUrgentEmailIds, dedupeKey);
        if (!urgency.isUrgent) continue;

        const pushNotif = formatUrgentEmailNotification(email);
        const sent = await sendUserWorkspacePushNotification({
          supabaseAdmin,
          webPushModule: deps.webPushModule,
          userId,
          userSubs,
          payload: {
            ...pushNotif,
            url: '/',
          },
        });
        if (sent > 0) alertsSent += 1;
      }

      // 2. Alert on user's personal calendar events 15-30 minutes away
      const upcomingReminders = findCalendarEventsInReminderWindow(calendarEvents, nowMs);
      for (const { event, minutesUntilStart } of upcomingReminders) {
        const dedupeKey = `${userId}:${event.id}:${event.startISO}`;
        if (notifiedCalendarReminders.has(dedupeKey)) continue;
        rememberBounded(notifiedCalendarReminders, dedupeKey);

        const pushNotif = formatUserEventReminderNotification({
          event,
          minutesUntilStart,
          timeZone,
        });
        const sent = await sendUserWorkspacePushNotification({
          supabaseAdmin,
          webPushModule: deps.webPushModule,
          userId,
          userSubs,
          payload: {
            ...pushNotif,
            url: '/',
          },
        });
        if (sent > 0) alertsSent += 1;
      }
    } catch (err) {
      console.warn(
        `[WorkspacePoller] Poll error for user ${userId.slice(0, 8)}:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  return { polled, refreshed, alertsSent };
}

export function startWorkspacePollerLoop(deps: WorkspacePollerDependencies): () => void {
  const env = readServerWorkspaceEnv();
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey || !env.googleClientId || !env.googleClientSecret) {
    console.log(
      '[WorkspacePoller] 24/7 Google Workspace poller idle (missing Supabase Admin or Google OAuth credentials).'
    );
    return () => {};
  }

  console.log(
    '[WorkspacePoller] 24/7 Google Workspace token refresher & inbox/calendar watcher active (10m interval).'
  );

  const tick = async () => {
    if (isWorkspacePollerRunning) return;
    isWorkspacePollerRunning = true;
    try {
      await runWorkspacePollerCycle(deps);
    } catch (err) {
      console.warn(
        '[WorkspacePoller] Cycle error:',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      isWorkspacePollerRunning = false;
    }
  };

  const initialTimer = setTimeout(() => {
    void tick();
  }, 25_000);

  const intervalTimer = setInterval(() => {
    void tick();
  }, WORKSPACE_POLL_INTERVAL_MS);

  return () => {
    clearTimeout(initialTimer);
    clearInterval(intervalTimer);
  };
}
