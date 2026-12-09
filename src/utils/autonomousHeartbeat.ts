import crypto from 'crypto';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type * as webPush from 'web-push';
import {
  DEFAULT_TEXT_MODEL,
  TEXT_GENERATION_MODELS,
} from '../constants/modelRegistry';
import type {
  AppSettings,
  CalendarEvent,
  ChatMessage,
  JournalEntry,
  MemoryItem,
  MindMapState,
  Soul,
  UserPersona,
} from '../types/soul';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState';
import {
  createWorkspaceServerDeps,
  getOrRefreshWorkspaceTokenForUser,
  getSupabaseAdminClient,
  readServerWorkspaceEnv,
} from './googleWorkspaceServer';
import {
  buildSoulSystemInstruction,
  buildTimeAwarenessContext,
  computeMinutesSinceLastUserMessage,
  filterActiveCalendarEvents,
  getActiveMessageText,
  isWithinQuietHours,
  matchJournalEntries,
  retrieveRelevantMemories,
} from './memoryEngine';
import { buildSoulNotificationPayload } from './notifications';
import {
  deserializeCalendarEventRow,
  deserializeDiaryRow,
  deserializeJournalRow,
  deserializeMemoryRow,
  deserializeMessageRow,
  deserializeMindMapRow,
  deserializeSoulRow,
  type CloudUserSettingsPayload,
} from './supabaseSyncUtils';

const HEARTBEAT_INTERVAL_MS = 60_000;
const ALLOWED_CHAT_MODEL_IDS = new Set<string>(TEXT_GENERATION_MODELS.map((m) => m.id));

interface DispatchedRecord {
  windowBucket: string;
  dispatchedAt: number;
}

const lastDispatchedWindows = new Map<string, DispatchedRecord>();
let isHeartbeatRunning = false;

export interface OutreachScheduleDecision {
  due: boolean;
  reason:
    | 'disabled'
    | 'quiet_hours'
    | 'interval_not_elapsed'
    | 'already_dispatched_window'
    | 'due';
  windowBucket: string;
}

export function computeFrequencyWindowKey(nowMs: number, frequencyMinutes: number): string {
  if (!Number.isFinite(frequencyMinutes) || frequencyMinutes <= 0) return '';
  const intervalMs = Math.max(1, frequencyMinutes) * 60_000;
  return String(Math.floor(nowMs / intervalMs));
}

export function shouldTriggerAutonomousOutreach(params: {
  actOnItsOwn: boolean;
  frequencyMinutes: number;
  quietStart: string;
  quietEnd: string;
  timeZone: string;
  latestMessageAt?: number;
  lastDispatched?: DispatchedRecord;
  now?: Date;
}): OutreachScheduleDecision {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();

  if (!params.actOnItsOwn || !params.frequencyMinutes || params.frequencyMinutes <= 0) {
    return { due: false, reason: 'disabled', windowBucket: '' };
  }

  if (isWithinQuietHours(params.quietStart, params.quietEnd, now, params.timeZone)) {
    return { due: false, reason: 'quiet_hours', windowBucket: '' };
  }

  const intervalMs = Math.max(1, params.frequencyMinutes) * 60_000;
  const windowBucket = computeFrequencyWindowKey(nowMs, params.frequencyMinutes);

  if (params.lastDispatched) {
    if (
      params.lastDispatched.windowBucket === windowBucket ||
      nowMs - params.lastDispatched.dispatchedAt < intervalMs * 0.9
    ) {
      return { due: false, reason: 'already_dispatched_window', windowBucket };
    }
  }

  if (typeof params.latestMessageAt === 'number' && Number.isFinite(params.latestMessageAt)) {
    const elapsedMs = Math.max(0, nowMs - params.latestMessageAt);
    if (elapsedMs < intervalMs * 0.9) {
      return { due: false, reason: 'interval_not_elapsed', windowBucket };
    }
  }

  return { due: true, reason: 'due', windowBucket };
}

export function resolveServerUserTimeZone(
  settingsPayload?: CloudUserSettingsPayload | Record<string, unknown> | null
): string {
  const raw = settingsPayload as
    | {
        timeZone?: string;
        timezone?: string;
        appSettings?: { timeZone?: string };
      }
    | undefined
    | null;
  const candidate =
    raw?.timeZone || raw?.timezone || raw?.appSettings?.timeZone || 'America/Guyana';
  return String(candidate).trim() || 'America/Guyana';
}

export function resolveServerUserChatModel(
  settingsPayload?: CloudUserSettingsPayload | Record<string, unknown> | null
): string {
  const raw = settingsPayload as
    | {
        chatModel?: string;
        chat_model?: string;
        appSettings?: { model?: string };
      }
    | undefined
    | null;
  const candidate = String(
    raw?.chatModel || raw?.chat_model || raw?.appSettings?.model || DEFAULT_TEXT_MODEL
  ).trim();
  return ALLOWED_CHAT_MODEL_IDS.has(candidate) ? candidate : DEFAULT_TEXT_MODEL;
}

async function fetchServerUnreadGmailSnapshot(params: {
  userId: string;
}): Promise<string> {
  try {
    const { deps } = createWorkspaceServerDeps();
    if (!deps) return '';

    const tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, {
      userId: params.userId,
    });
    const accessToken =
      tokenRes.status === 200 && typeof tokenRes.body.access_token === 'string'
        ? tokenRes.body.access_token
        : '';
    if (!accessToken) return '';

    const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5&q=${encodeURIComponent(
      'in:inbox is:unread'
    )}`;
    const listResp = await fetch(listUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!listResp.ok) return '';

    const listData = (await listResp.json()) as {
      messages?: Array<{ id: string }>;
    };
    const rawList = listData.messages || [];
    if (rawList.length === 0) return '';

    const lines = await Promise.all(
      rawList.slice(0, 5).map(async (m) => {
        try {
          const msgUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`;
          const msgResp = await fetch(msgUrl, {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (!msgResp.ok) return null;
          const data = (await msgResp.json()) as {
            snippet?: string;
            labelIds?: string[];
            payload?: { headers?: Array<{ name: string; value: string }> };
          };
          const headers = data.payload?.headers || [];
          const from =
            headers.find((h) => h.name.toLowerCase() === 'from')?.value || 'Unknown Sender';
          const subject =
            headers.find((h) => h.name.toLowerCase() === 'subject')?.value || '(No Subject)';
          const isImportant = Array.isArray(data.labelIds) && data.labelIds.includes('IMPORTANT');
          const snippet = (data.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 100);
          return `- ${isImportant ? '[IMPORTANT] ' : ''}From: ${from} | Subject: ${subject}${
            snippet ? ` | Preview: ${snippet}` : ''
          }`;
        } catch {
          return null;
        }
      })
    );

    return lines.filter((line): line is string => Boolean(line)).join('\n');
  } catch {
    return '';
  }
}

export interface HeartbeatDependencies {
  ai: GoogleGenAI;
  webPushModule: typeof webPush;
  vapidConfigured: boolean;
}

export async function runAutonomousHeartbeatCycle(
  deps: HeartbeatDependencies
): Promise<{ checked: number; dispatched: number }> {
  const supabaseAdmin = getSupabaseAdminClient();
  if (!supabaseAdmin || !process.env.GEMINI_API_KEY) {
    return { checked: 0, dispatched: 0 };
  }

  const { data: soulRows, error: soulsErr } = await supabaseAdmin
    .from('souls')
    .select('id, user_id, name, category, data, created_at, updated_at')
    .eq('data->proactive->>actOnItsOwn', 'true');

  if (soulsErr || !soulRows || soulRows.length === 0) {
    return { checked: 0, dispatched: 0 };
  }

  const userIds = Array.from(
    new Set(soulRows.map((row) => String(row.user_id || '')).filter(Boolean))
  );
  if (userIds.length === 0) {
    return { checked: 0, dispatched: 0 };
  }

  const [{ data: settingsRows }, { data: personaRows }, { data: pushRows }] = await Promise.all([
    supabaseAdmin.from('user_settings').select('user_id, settings').in('user_id', userIds),
    supabaseAdmin.from('personas').select('id, user_id, name, pronouns, bio').in('user_id', userIds),
    supabaseAdmin
      .from('push_subscriptions')
      .select('id, user_id, endpoint, subscription')
      .in('user_id', userIds),
  ]);

  const settingsByUser = new Map<string, CloudUserSettingsPayload | Record<string, unknown>>();
  for (const row of settingsRows || []) {
    if (row.user_id && row.settings && typeof row.settings === 'object') {
      settingsByUser.set(String(row.user_id), row.settings as CloudUserSettingsPayload);
    }
  }

  const personasByUser = new Map<string, UserPersona[]>();
  for (const row of personaRows || []) {
    const uidKey = String(row.user_id || '');
    if (!uidKey) continue;
    const list = personasByUser.get(uidKey) || [];
    list.push({
      id: String(row.id),
      name: String(row.name || 'You'),
      pronouns: String(row.pronouns || 'they/them'),
      bio: String(row.bio || ''),
    });
    personasByUser.set(uidKey, list);
  }

  const pushByUser = new Map<
    string,
    Array<{ id: string; endpoint: string; subscription: webPush.PushSubscription }>
  >();
  for (const row of pushRows || []) {
    const uidKey = String(row.user_id || '');
    if (!uidKey || !row.endpoint || !row.subscription) continue;
    const list = pushByUser.get(uidKey) || [];
    list.push({
      id: String(row.id || ''),
      endpoint: String(row.endpoint),
      subscription: row.subscription as webPush.PushSubscription,
    });
    pushByUser.set(uidKey, list);
  }

  const gmailCacheByUser = new Map<string, Promise<string>>();
  const now = new Date();
  let checked = 0;
  let dispatched = 0;

  for (const rawSoulRow of soulRows) {
    const userId = String(rawSoulRow.user_id || '');
    if (!userId) continue;

    const baseSoul = deserializeSoulRow(rawSoulRow as Parameters<typeof deserializeSoulRow>[0]);
    if (!baseSoul) continue;

    checked += 1;
    const userSettingsPayload = settingsByUser.get(userId) || null;
    const timeZone = resolveServerUserTimeZone(userSettingsPayload);
    const chatModel = resolveServerUserChatModel(userSettingsPayload);
    const dispatchKey = `${userId}:${baseSoul.id}`;

    // Fast pre-check before querying thread history
    const preCheck = shouldTriggerAutonomousOutreach({
      actOnItsOwn: baseSoul.proactive.actOnItsOwn,
      frequencyMinutes: baseSoul.proactive.frequencyMinutes,
      quietStart: baseSoul.proactive.quietStart,
      quietEnd: baseSoul.proactive.quietEnd,
      timeZone,
      lastDispatched: lastDispatchedWindows.get(dispatchKey),
      now,
    });
    if (!preCheck.due) continue;

    try {
      const [
        { data: recentMsgRows },
        { data: mindMapRow },
        { data: calendarRows },
        { data: memoryRows },
        { data: journalRows },
        { data: diaryRows },
      ] = await Promise.all([
        supabaseAdmin
          .from('messages')
          .select('id, user_id, soul_id, role, content, voice_note, data, created_at')
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id)
          .order('created_at', { ascending: false })
          .limit(18),
        supabaseAdmin
          .from('mind_maps')
          .select('user_id, soul_id, mind_map, updated_at')
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id)
          .maybeSingle(),
        supabaseAdmin
          .from('calendar_events')
          .select('id, user_id, soul_id, title, date_time_iso, notes, source, google_event_id, created_at, updated_at')
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id),
        supabaseAdmin
          .from('memories')
          .select('id, user_id, soul_id, summary, category, tier, importance, pinned, embedding, created_at, updated_at')
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id)
          .order('created_at', { ascending: false })
          .limit(30),
        supabaseAdmin
          .from('journals')
          .select('id, user_id, soul_id, title, keywords, content, photo_url, pinned_always, created_at, updated_at')
          .eq('user_id', userId)
          .in('soul_id', [baseSoul.id, 'global']),
        supabaseAdmin
          .from('diaries')
          .select('id, user_id, soul_id, date_str, title, entry, mood, created_at, updated_at')
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id)
          .order('created_at', { ascending: false })
          .limit(5),
      ]);

      const messages: ChatMessage[] = (recentMsgRows || [])
        .map((r) => deserializeMessageRow(r as Parameters<typeof deserializeMessageRow>[0]))
        .filter((m): m is ChatMessage => Boolean(m))
        .sort((a, b) => a.createdAt - b.createdAt);

      const latestMessageAt = messages[messages.length - 1]?.createdAt;
      const decision = shouldTriggerAutonomousOutreach({
        actOnItsOwn: baseSoul.proactive.actOnItsOwn,
        frequencyMinutes: baseSoul.proactive.frequencyMinutes,
        quietStart: baseSoul.proactive.quietStart,
        quietEnd: baseSoul.proactive.quietEnd,
        timeZone,
        latestMessageAt,
        lastDispatched: lastDispatchedWindows.get(dispatchKey),
        now,
      });

      if (!decision.due) continue;

      const parsedMindMap: MindMapState | null = mindMapRow
        ? deserializeMindMapRow(mindMapRow as Parameters<typeof deserializeMindMapRow>[0])
        : null;
      const soul: Soul = parsedMindMap ? { ...baseSoul, mindMap: parsedMindMap } : baseSoul;

      const cloudPerms = (userSettingsPayload as CloudUserSettingsPayload | null)
        ?.perSoulPermissions?.[soul.id];
      const mergedPermissions = {
        ...soul.permissions,
        ...(cloudPerms || {}),
      };
      const soulWithPerms: Soul = {
        ...soul,
        permissions: mergedPermissions as Soul['permissions'],
      };

      const userPersonas = personasByUser.get(userId) || [];
      const activePersonaId = (userSettingsPayload as CloudUserSettingsPayload | null)
        ?.activePersonaId;
      const persona: UserPersona =
        userPersonas.find((p) => p.id === activePersonaId) ||
        userPersonas[0] ||
        INITIAL_SOUL_ENGINE_STATE.personas[0];

      const calendarEvents: CalendarEvent[] = filterActiveCalendarEvents(
        (calendarRows || [])
          .map((r) => deserializeCalendarEventRow(r as Parameters<typeof deserializeCalendarEventRow>[0]))
          .filter((c): c is CalendarEvent => Boolean(c)),
        now
      );

      const memories: MemoryItem[] = (memoryRows || [])
        .map((r) => deserializeMemoryRow(r as Parameters<typeof deserializeMemoryRow>[0]))
        .filter((m): m is MemoryItem => Boolean(m));

      const journals: JournalEntry[] = (journalRows || [])
        .map((r) => deserializeJournalRow(r as Parameters<typeof deserializeJournalRow>[0]))
        .filter((j): j is JournalEntry => Boolean(j));

      const recentDiaries = (diaryRows || [])
        .map((r) => deserializeDiaryRow(r as Parameters<typeof deserializeDiaryRow>[0]))
        .filter((d): d is NonNullable<typeof d> => Boolean(d));

      let unreadGmailSnapshot = '';
      if (mergedPermissions?.gmail && mergedPermissions.gmail !== 'off') {
        let gmailPromise = gmailCacheByUser.get(userId);
        if (!gmailPromise) {
          gmailPromise = fetchServerUnreadGmailSnapshot({ userId });
          gmailCacheByUser.set(userId, gmailPromise);
        }
        unreadGmailSnapshot = await gmailPromise;
      }

      const minutesSinceLastUserMessage = computeMinutesSinceLastUserMessage(messages, now);
      const recentTranscript = messages
        .slice(-8)
        .map(
          (m) =>
            `${m.role === 'user' ? persona.name || 'User' : soul.name}: ${getActiveMessageText(m)}`
        )
        .join('\n');

      const activeDirective = (
        soul.proactive.outreachDirective ||
        soul.proactive.directive ||
        ''
      ).trim();

      const matchedMemories = retrieveRelevantMemories(
        memories,
        soul.id,
        activeDirective || recentTranscript,
        undefined,
        6
      );
      const matchedJournals = matchJournalEntries(journals, recentTranscript, soul.id);

      const appSettings: AppSettings = {
        ...INITIAL_SOUL_ENGINE_STATE.settings,
        ...((userSettingsPayload as CloudUserSettingsPayload | null)?.appSettings || {}),
        timeZone,
      };

      const diarySummary = recentDiaries.length
        ? `\n[Recent Private Diary Entries]\n${recentDiaries
            .slice(0, 2)
            .map((d) => `- ${d.dateStr} (${d.mood}): ${d.entry.slice(0, 180)}`)
            .join('\n')}`
        : '';

      const systemInstruction = buildSoulSystemInstruction({
        soul: soulWithPerms,
        persona,
        settings: appSettings,
        activeJournals: matchedJournals,
        relevantMemories: matchedMemories,
        calendarEvents,
        lastMessageAt: latestMessageAt,
        minutesSinceLastUserMessage,
        unreadGmailSnapshot,
        isProactiveOutreach: true,
        timeZone,
        now,
        liveContextBlock: diarySummary || undefined,
      });

      const timeCtx = buildTimeAwarenessContext({
        lastMessageAt: latestMessageAt,
        minutesSinceLastUserMessage,
        sleepStart: soul.proactive.sleepStart,
        wakeTime: soul.proactive.wakeTime,
        calendarEvents,
        permissions: soulWithPerms.permissions,
        unreadGmailSnapshot,
        timeZone,
        now,
      });

      const userPrompt = [
        `Send ${soul.name}'s unprompted autonomous WhatsApp message to ${persona.name || 'the user'} right now.`,
        timeCtx.liveTemporalBlock,
        soul.sharedNotes?.trim()
          ? `[LIVING TRACKER & SHARED NOTES]\n${soul.sharedNotes.trim()}`
          : '',
        activeDirective
          ? `[PROACTIVE OUTREACH DIRECTIVE — MANDATORY]\n${activeDirective}\nMatch ${timeCtx.localTime24h} (${timeCtx.localTime12h}) and silence duration to the exact rule above.`
          : '',
        `[RECENT CHAT HISTORY]\n${recentTranscript || 'No recent messages.'}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const aiResp = await deps.ai.models.generateContent({
        model: chatModel,
        contents: userPrompt,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        },
      });

      const messageText = (aiResp.text || '').trim();
      if (!messageText) continue;

      // Mark window dispatched right before inserting to avoid duplicate race conditions
      lastDispatchedWindows.set(dispatchKey, {
        windowBucket: decision.windowBucket,
        dispatchedAt: now.getTime(),
      });

      const messageId = `msg-auto-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const chatMessage: ChatMessage = {
        id: messageId,
        role: 'soul',
        speakerSoulId: soul.id,
        variants: [messageText],
        activeVariantIndex: 0,
        createdAt: now.getTime(),
      };

      const { error: insertErr } = await supabaseAdmin.from('messages').insert({
        id: messageId,
        user_id: userId,
        soul_id: soul.id,
        role: 'soul',
        content: messageText,
        voice_note: null,
        data: chatMessage,
        created_at: now.toISOString(),
      });

      if (insertErr) {
        console.warn(`[Heartbeat] Failed to insert message for ${soul.name}:`, insertErr.message);
        continue;
      }

      dispatched += 1;
      console.log(
        `[Heartbeat] Autonomous outreach sent for ${soul.name} (${soul.id}) to user ${userId.slice(0, 8)} via ${chatModel}.`
      );

      const notificationsEnabled = appSettings.notificationsEnabled !== false;
      const userSubs = pushByUser.get(userId) || [];
      if (deps.vapidConfigured && notificationsEnabled && userSubs.length > 0) {
        const payload = buildSoulNotificationPayload({
          soul: { id: soul.id, name: soul.name, avatarUrl: soul.avatarUrl },
          previewText: messageText,
          messageId,
        });
        const pushPayloadJson = JSON.stringify({
          title: payload.title,
          body: payload.body,
          icon: payload.icon,
          soulId: soul.id,
          url: payload.data.url,
          messageId,
        });

        await Promise.all(
          userSubs.map(async (subRow) => {
            try {
              await deps.webPushModule.sendNotification(subRow.subscription, pushPayloadJson);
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
                console.warn('[Heartbeat] WebPush delivery failed:', statusCode || pushErr);
              }
            }
          })
        );
      }
    } catch (err) {
      console.warn(
        `[Heartbeat] Error evaluating soul ${baseSoul.id}:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  return { checked, dispatched };
}

export function startAutonomousHeartbeatLoop(deps: HeartbeatDependencies): () => void {
  const env = readServerWorkspaceEnv();
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    console.log(
      '[Heartbeat] 24/7 server heartbeat idle (SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing).'
    );
    return () => {};
  }

  console.log('[Heartbeat] 24/7 autonomous outreach scheduler active (60s polling).');

  const tick = async () => {
    if (isHeartbeatRunning) return;
    isHeartbeatRunning = true;
    try {
      await runAutonomousHeartbeatCycle(deps);
    } catch (err) {
      console.warn('[Heartbeat] Cycle error:', err instanceof Error ? err.message : String(err));
    } finally {
      isHeartbeatRunning = false;
    }
  };

  // Run an initial check 15s after server boot so server restarts recover quickly
  const initialTimer = setTimeout(() => {
    void tick();
  }, 15_000);
  const intervalTimer = setInterval(() => {
    void tick();
  }, HEARTBEAT_INTERVAL_MS);

  return () => {
    clearTimeout(initialTimer);
    clearInterval(intervalTimer);
  };
}
