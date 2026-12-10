import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';
import type * as webPush from 'web-push';
import { generateGeminiWithFallback } from './geminiFallback.ts';
import type { CalendarEvent, Soul } from '../types/soul.ts';
import { getSupabaseAdminClient, readServerWorkspaceEnv } from './googleWorkspaceServer.ts';
import { isWithinQuietHours } from './memoryEngine.ts';
import { buildSoulNotificationPayload } from './notifications.ts';
import { wrapUntrustedExternalData } from './promptSanitizer.ts';
import {
  computeFrequencyWindowKey,
  resolveServerUserChatModel,
  resolveServerUserTimeZone,
} from './autonomousHeartbeat.ts';
import {
  deserializeCalendarEventRow,
  deserializeSoulRow,
  type CloudUserSettingsPayload,
} from './supabaseSyncUtils.ts';
import {
  extractVoiceNoteDirective,
  stripLeadingTimestampBracket,
} from './voiceNoteTriggers.ts';

export const PROACTIVE_PUSH_INTERVAL_MS = 15 * 60 * 1000;
export const UPCOMING_EVENT_WINDOW_MS = 30 * 60 * 1000;
const MAX_DEDUPE_CACHE_ENTRIES = 5000;

const dispatchedOutreachDedupeKeys = new Set<string>();
let isProactivePushRunning = false;

export interface WebPushSenderLike {
  sendNotification: (
    subscription: webPush.PushSubscription,
    data?: string | Buffer | null
  ) => Promise<unknown>;
}

export interface ProactivePushOutreachDependencies {
  ai?: GoogleGenAI | null;
  webPushModule: WebPushSenderLike;
  supabaseAdmin?: SupabaseClient | null;
  vapidConfigured: boolean;
  now?: Date;
  dedupeStore?: Set<string>;
}

export interface ProactivePushOutreachResult {
  checked: number;
  dispatched: number;
  skippedReason?: string;
}

export function isVapidEnvConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim());
}

export function clearProactivePushDedupeForTests(): void {
  dispatchedOutreachDedupeKeys.clear();
}

function recordDedupeKey(store: Set<string>, key: string): void {
  if (store.size >= MAX_DEDUPE_CACHE_ENTRIES) {
    const oldest = store.values().next().value;
    if (oldest !== undefined) {
      store.delete(oldest);
    }
  }
  store.add(key);
}

function resolveActiveSoulForUser(
  souls: Soul[],
  settingsPayload: CloudUserSettingsPayload | Record<string, unknown> | null | undefined
): Soul | null {
  if (!souls.length) return null;
  const activeId =
    settingsPayload && typeof settingsPayload === 'object' && 'activeSoulId' in settingsPayload
      ? String((settingsPayload as CloudUserSettingsPayload).activeSoulId || '')
      : '';
  if (activeId) {
    const matched = souls.find((s) => s.id === activeId);
    if (matched) return matched;
  }
  return souls.find((s) => s.proactive?.actOnItsOwn) || souls[0] || null;
}

async function generateShortInCharacterPushBody(params: {
  ai?: GoogleGenAI | null;
  chatModel: string;
  soul: Soul;
  personaName: string;
  triggerKind: 'calendar_event' | 'quiet_window';
  upcomingEvent?: CalendarEvent;
  minutesUntilEvent?: number;
  minutesSinceLastMessage?: number;
}): Promise<string> {
  const {
    ai,
    chatModel,
    soul,
    personaName,
    triggerKind,
    upcomingEvent,
    minutesUntilEvent,
    minutesSinceLastMessage,
  } = params;

  const fallbackBody =
    triggerKind === 'calendar_event' && upcomingEvent
      ? `Hey ${personaName}, quick heads up — ${upcomingEvent.title} starts in ${Math.max(1, minutesUntilEvent ?? 15)}m.`
      : `Hey ${personaName}, just checking in on you — hope your day is treating you kindly.`;

  if (!ai || !process.env.GEMINI_API_KEY) {
    return fallbackBody;
  }

  try {
    const isGemma = chatModel.startsWith('gemma-');
    const triggerContext =
      triggerKind === 'calendar_event' && upcomingEvent
        ? [
            `Reason: upcoming calendar event starting in ~${Math.max(1, minutesUntilEvent ?? 15)} minutes.`,
            wrapUntrustedExternalData(
              'upcoming_calendar_event',
              JSON.stringify({
                title: upcomingEvent.title,
                dateTimeISO: upcomingEvent.dateTimeISO,
                notes: upcomingEvent.notes || '',
              })
            ),
            'Write ONE short, warm, in-character mobile push notification (under 115 characters) reminding them naturally without quoting raw JSON.',
          ].join('\n')
        : [
            `Reason: quiet check-in window (${typeof minutesSinceLastMessage === 'number' ? `${Math.round(minutesSinceLastMessage)} minutes` : 'a while'} since last message).`,
            'Write ONE short, natural, in-character mobile push notification (under 115 characters) checking in gently.',
          ].join('\n');

    const prompt = [
      `You are ${soul.name}.`,
      soul.tagline ? `Persona summary: ${soul.tagline}` : '',
      soul.proactive?.outreachDirective || soul.proactive?.directive
        ? `Outreach style: ${soul.proactive?.outreachDirective || soul.proactive?.directive}`
        : '',
      `Addressing: ${personaName}.`,
      triggerContext,
      'Return plain text only (no quotes, no roleplay asterisks, no timestamps).',
    ]
      .filter(Boolean)
      .join('\n');

    const resp = await generateGeminiWithFallback(
      ai,
      {
        contents: prompt,
        config: isGemma ? undefined : { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
      },
      {
        route: 'background:proactive-push-outreach',
        preferredModel: chatModel,
      }
    );

    const strippedDirective = extractVoiceNoteDirective((resp.text || '').trim()).cleanText;
    const cleaned = stripLeadingTimestampBracket(strippedDirective)
      .replace(/^["']|["']$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned || fallbackBody;
  } catch {
    return fallbackBody;
  }
}

export async function runProactivePushOutreachCycle(
  deps: ProactivePushOutreachDependencies
): Promise<ProactivePushOutreachResult> {
  if (!deps.vapidConfigured) {
    return { checked: 0, dispatched: 0, skippedReason: 'vapid_not_configured' };
  }

  const supabaseAdmin = deps.supabaseAdmin ?? getSupabaseAdminClient();
  if (!supabaseAdmin) {
    return { checked: 0, dispatched: 0, skippedReason: 'supabase_admin_missing' };
  }

  const now = deps.now ?? new Date();
  const nowMs = now.getTime();
  const dedupeStore = deps.dedupeStore ?? dispatchedOutreachDedupeKeys;

  const { data: pushRows, error: pushErr } = await supabaseAdmin
    .from('push_subscriptions')
    .select('id, user_id, endpoint, subscription');

  if (pushErr || !pushRows || pushRows.length === 0) {
    return { checked: 0, dispatched: 0, skippedReason: 'no_push_subscriptions' };
  }

  const pushByUser = new Map<
    string,
    Array<{ id: string; endpoint: string; subscription: webPush.PushSubscription }>
  >();
  for (const row of pushRows) {
    const uid = String(row.user_id || '');
    if (!uid || !row.subscription || !row.endpoint) continue;
    const list = pushByUser.get(uid) || [];
    list.push({
      id: String(row.id || ''),
      endpoint: String(row.endpoint),
      subscription: row.subscription as webPush.PushSubscription,
    });
    pushByUser.set(uid, list);
  }

  const userIds = Array.from(pushByUser.keys());
  if (userIds.length === 0) {
    return { checked: 0, dispatched: 0, skippedReason: 'no_push_subscriptions' };
  }

  const [
    { data: settingsRows },
    { data: soulsRows },
    { data: calendarRows },
    { data: personaRows },
    { data: recentMsgRows },
  ] = await Promise.all([
    supabaseAdmin.from('user_settings').select('user_id, settings').in('user_id', userIds),
    supabaseAdmin
      .from('souls')
      .select('id, user_id, name, category, data, created_at, updated_at')
      .in('user_id', userIds)
      .order('updated_at', { ascending: false }),
    supabaseAdmin
      .from('calendar_events')
      .select('id, user_id, soul_id, title, date_time_iso, notes, source, google_event_id, created_at, updated_at')
      .in('user_id', userIds),
    supabaseAdmin
      .from('personas')
      .select('id, user_id, name, pronouns, bio')
      .in('user_id', userIds),
    supabaseAdmin
      .from('messages')
      .select('user_id, soul_id, created_at')
      .in('user_id', userIds)
      .order('created_at', { ascending: false })
      .limit(Math.max(50, userIds.length * 10)),
  ]);

  const settingsByUser = new Map<string, CloudUserSettingsPayload | Record<string, unknown>>();
  for (const row of settingsRows || []) {
    if (row.user_id && row.settings && typeof row.settings === 'object') {
      settingsByUser.set(String(row.user_id), row.settings as CloudUserSettingsPayload);
    }
  }

  const soulsByUser = new Map<string, Soul[]>();
  for (const row of soulsRows || []) {
    const uid = String(row.user_id || '');
    if (!uid) continue;
    const soul = deserializeSoulRow(row as Parameters<typeof deserializeSoulRow>[0]);
    if (!soul) continue;
    const list = soulsByUser.get(uid) || [];
    list.push(soul);
    soulsByUser.set(uid, list);
  }

  const eventsByUser = new Map<string, CalendarEvent[]>();
  for (const row of calendarRows || []) {
    const uid = String(row.user_id || '');
    if (!uid) continue;
    const ev = deserializeCalendarEventRow(row as Parameters<typeof deserializeCalendarEventRow>[0]);
    if (!ev) continue;
    const list = eventsByUser.get(uid) || [];
    list.push(ev);
    eventsByUser.set(uid, list);
  }

  const personasByUser = new Map<string, Array<{ id: string; name: string }>>();
  for (const row of personaRows || []) {
    const uid = String(row.user_id || '');
    if (!uid) continue;
    const list = personasByUser.get(uid) || [];
    list.push({ id: String(row.id || ''), name: String(row.name || 'Friend') });
    personasByUser.set(uid, list);
  }

  const latestMessageMsByUserSoul = new Map<string, number>();
  for (const row of recentMsgRows || []) {
    const uid = String(row.user_id || '');
    const sid = String(row.soul_id || '');
    if (!uid || !sid) continue;
    const key = `${uid}:${sid}`;
    const ts = Date.parse(String(row.created_at || ''));
    if (Number.isFinite(ts)) {
      const existing = latestMessageMsByUserSoul.get(key) ?? -Infinity;
      if (ts > existing) {
        latestMessageMsByUserSoul.set(key, ts);
      }
    }
  }

  let checked = 0;
  let dispatched = 0;

  for (const userId of userIds) {
    checked += 1;
    const userSubs = pushByUser.get(userId) || [];
    if (userSubs.length === 0) continue;

    const userSettings = settingsByUser.get(userId) || null;
    const appSettings = (userSettings as CloudUserSettingsPayload | null)?.appSettings;
    if (appSettings?.notificationsEnabled === false) continue;

    const userSouls = soulsByUser.get(userId) || [];
    const activeSoul = resolveActiveSoulForUser(userSouls, userSettings);
    if (!activeSoul || !activeSoul.proactive?.actOnItsOwn) continue;

    const timeZone = resolveServerUserTimeZone(userSettings);
    const inQuietHours =
      isWithinQuietHours(activeSoul.proactive.quietStart, activeSoul.proactive.quietEnd, now, timeZone) ||
      Boolean(
        activeSoul.proactive.sleepStart &&
          activeSoul.proactive.wakeTime &&
          isWithinQuietHours(activeSoul.proactive.sleepStart, activeSoul.proactive.wakeTime, now, timeZone)
      );
    if (inQuietHours) continue;

    const activePersonaId = (userSettings as CloudUserSettingsPayload | null)?.activePersonaId;
    const userPersonas = personasByUser.get(userId) || [];
    const personaName =
      userPersonas.find((p) => p.id === activePersonaId)?.name ||
      userPersonas[0]?.name ||
      'Friend';

    const userEvents = eventsByUser.get(userId) || [];
    const upcomingEvents = userEvents
      .filter((ev) => !ev.soulId || ev.soulId === activeSoul.id)
      .map((ev) => ({ ev, startMs: Date.parse(ev.dateTimeISO) }))
      .filter(
        ({ startMs }) =>
          Number.isFinite(startMs) &&
          startMs > nowMs &&
          startMs - nowMs <= UPCOMING_EVENT_WINDOW_MS
      )
      .sort((a, b) => a.startMs - b.startMs);

    const freqMinutes = Math.max(15, Number(activeSoul.proactive.frequencyMinutes) || 180);
    const intervalMs = freqMinutes * 60_000;
    const latestMsgMs = latestMessageMsByUserSoul.get(`${userId}:${activeSoul.id}`);
    const minutesSinceLastMessage =
      typeof latestMsgMs === 'number' && Number.isFinite(latestMsgMs)
        ? Math.max(0, (nowMs - latestMsgMs) / 60_000)
        : undefined;

    let triggerKind: 'calendar_event' | 'quiet_window' | null = null;
    let upcomingEvent: CalendarEvent | undefined;
    let minutesUntilEvent: number | undefined;
    let dedupeKey = '';

    if (upcomingEvents.length > 0) {
      const candidate = upcomingEvents[0];
      const calKey = `cal:${userId}:${activeSoul.id}:${candidate.ev.id}:${candidate.ev.dateTimeISO}`;
      if (!dedupeStore.has(calKey)) {
        triggerKind = 'calendar_event';
        upcomingEvent = candidate.ev;
        minutesUntilEvent = Math.max(1, Math.round((candidate.startMs - nowMs) / 60_000));
        dedupeKey = calKey;
      }
    }

    if (!triggerKind) {
      const elapsedEnough =
        latestMsgMs === undefined || nowMs - latestMsgMs >= intervalMs * 0.9;
      if (elapsedEnough) {
        const windowBucket = computeFrequencyWindowKey(nowMs, freqMinutes);
        const winKey = `win:${userId}:${activeSoul.id}:${windowBucket}`;
        if (!dedupeStore.has(winKey)) {
          triggerKind = 'quiet_window';
          dedupeKey = winKey;
        }
      }
    }

    if (!triggerKind || !dedupeKey) continue;

    // Reserve dedupe slot prior to network fan-out so same window/event never double-pings
    recordDedupeKey(dedupeStore, dedupeKey);

    const chatModel = resolveServerUserChatModel(userSettings);
    const previewText = await generateShortInCharacterPushBody({
      ai: deps.ai,
      chatModel,
      soul: activeSoul,
      personaName,
      triggerKind,
      upcomingEvent,
      minutesUntilEvent,
      minutesSinceLastMessage,
    });

    const payload = buildSoulNotificationPayload({
      soul: {
        id: activeSoul.id,
        name: activeSoul.name,
        avatarUrl: activeSoul.avatarUrl,
      },
      previewText,
    });
    const pushJson = JSON.stringify({
      title: payload.title,
      body: payload.body,
      icon: payload.icon,
      soulId: activeSoul.id,
      url: payload.data.url,
      tag: payload.tag,
    });

    let sentForUser = false;
    await Promise.all(
      userSubs.map(async (subRow) => {
        try {
          await deps.webPushModule.sendNotification(subRow.subscription, pushJson);
          sentForUser = true;
        } catch (pushErr) {
          const statusCode =
            typeof pushErr === 'object' && pushErr !== null && 'statusCode' in pushErr
              ? Number((pushErr as { statusCode?: unknown }).statusCode)
              : 0;
          if (statusCode === 404 || statusCode === 410) {
            await supabaseAdmin
              .from('push_subscriptions')
              .delete()
              .eq('user_id', userId)
              .eq('endpoint', subRow.endpoint);
          } else {
            console.warn('[ProactivePush] WebPush delivery failed:', statusCode || pushErr);
          }
        }
      })
    );

    if (sentForUser) {
      dispatched += 1;
    }
  }

  return { checked, dispatched };
}

export function startProactivePushOutreachLoop(deps: {
  ai?: GoogleGenAI | null;
  webPushModule: WebPushSenderLike;
}): () => void {
  if (!isVapidEnvConfigured()) {
    console.log(
      '[ProactivePush] 15-minute Web Push outreach idle (VAPID_PUBLIC_KEY or VAPID_PRIVATE_KEY not configured).'
    );
    return () => {};
  }

  const env = readServerWorkspaceEnv();
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    console.log(
      '[ProactivePush] 15-minute Web Push outreach idle (SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing).'
    );
    return () => {};
  }

  console.log('[ProactivePush] 15-minute proactive Web Push outreach scheduler active.');

  const tick = async () => {
    if (isProactivePushRunning) return;
    isProactivePushRunning = true;
    try {
      await runProactivePushOutreachCycle({
        ai: deps.ai,
        webPushModule: deps.webPushModule,
        vapidConfigured: true,
      });
    } catch (err) {
      console.warn(
        '[ProactivePush] Cycle error:',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      isProactivePushRunning = false;
    }
  };

  const intervalTimer = setInterval(() => {
    void tick();
  }, PROACTIVE_PUSH_INTERVAL_MS);

  return () => {
    clearInterval(intervalTimer);
  };
}
