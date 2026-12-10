import crypto from 'crypto';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';
import type * as webPush from 'web-push';
import { generateGeminiWithFallback } from './geminiFallback.ts';
import {
  DEFAULT_TEXT_MODEL,
  TEXT_GENERATION_MODELS,
  normalizeTextModel,
  normalizeTtsModel,
} from '../constants/modelRegistry.ts';
import type {
  AppSettings,
  CalendarEvent,
  ChatMessage,
  JournalEntry,
  MemoryItem,
  MindMapState,
  Soul,
  UserPersona,
  VoiceNoteAttachment,
  VoiceNoteFrequency,
} from '../types/soul.ts';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState.ts';
import {
  createWorkspaceServerDeps,
  getOrRefreshWorkspaceTokenForUser,
  getSupabaseAdminClient,
  readServerWorkspaceEnv,
} from './googleWorkspaceServer.ts';
import {
  MAX_ACTIVE_NON_PINNED_MEMORIES,
  buildSoulSystemInstruction,
  buildTimeAwarenessContext,
  computeMinutesSinceLastUserMessage,
  filterActiveCalendarEvents,
  getActiveMessageText,
  graduateMemoriesToLorebook,
  isCalendarEventExpired,
  isWithinQuietHours,
  matchJournalEntries,
  retrieveRelevantMemories,
  selectExpiredTransientMemoriesForDiaryRollUp,
} from './memoryEngine.ts';
import { mergeCumulativeMindMapWithOverflow } from './mindMapEngine.ts';
import { buildSoulNotificationPayload } from './notifications.ts';
import {
  parseLooseJsonObject,
  sweepUnextractedRecentTurns,
} from './serverPostTurnExtractor.ts';
import {
  synthesizeLockedVoiceWav,
  uploadVoiceNoteWavToSupabaseStorage,
} from './serverVoiceSynthesis.ts';
import {
  deserializeCalendarEventRow,
  deserializeDiaryRow,
  deserializeJournalRow,
  deserializeMemoryRow,
  deserializeMessageRow,
  deserializeMindMapRow,
  deserializeSoulRow,
  serializeJournalRow,
  serializeMindMapRow,
  type CloudUserSettingsPayload,
} from './supabaseSyncUtils.ts';
import {
  extractVoiceNoteDirective,
  normalizeVoiceNoteFrequency,
  stripLeadingTimestampBracket,
} from './voiceNoteTriggers.ts';
import { getCachedWorkspaceSnapshotForUser } from './workspacePoller.ts';
import {
  UNTRUSTED_DATA_SYSTEM_RULE,
  wrapUntrustedExternalData,
} from './promptSanitizer.ts';

const HEARTBEAT_INTERVAL_MS = 60_000;
const NIGHTLY_CHECK_INTERVAL_MS = 5 * 60_000;
const ALLOWED_CHAT_MODEL_IDS = new Set<string>(TEXT_GENERATION_MODELS.map((m) => m.id));

interface DispatchedRecord {
  windowBucket: string;
  dispatchedAt: number;
}

const lastDispatchedWindows = new Map<string, DispatchedRecord>();
const consolidatedNightlyKeys = new Set<string>();
let lastNightlySweepAt = 0;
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

export function getAutonomousVoiceNoteProbability(
  freq?: VoiceNoteFrequency | string | null
): number {
  const normalized = normalizeVoiceNoteFrequency(freq, 'off');
  switch (normalized) {
    case 'rare':
      return 0.15;
    case 'occasional':
      return 0.3;
    case 'frequent':
      return 0.45;
    case 'off':
    default:
      return 0;
  }
}

export function resolveAutonomousOutreachTextAndVoiceTrigger(params: {
  rawText: string;
  allowVoiceNotes?: boolean;
  voiceNoteFrequency?: VoiceNoteFrequency | string | null;
  randomRoll?: number;
}): {
  cleanText: string;
  hasVoiceNoteTag: boolean;
  shouldSynthesizeVoiceNote: boolean;
} {
  const { isVoiceNote: hasVoiceNoteTag, cleanText: rawCleanText } = extractVoiceNoteDirective(
    (params.rawText || '').trim()
  );
  const cleanText = stripLeadingTimestampBracket(rawCleanText).trim();
  const voiceProb = getAutonomousVoiceNoteProbability(params.voiceNoteFrequency);
  const roll = typeof params.randomRoll === 'number' ? params.randomRoll : Math.random();
  const shouldSynthesizeVoiceNote =
    Boolean(cleanText) &&
    (hasVoiceNoteTag ||
      (Boolean(params.allowVoiceNotes) && voiceProb > 0 && roll < voiceProb));

  return {
    cleanText,
    hasVoiceNoteTag,
    shouldSynthesizeVoiceNote,
  };
}

export function getLocalDateKeyInTimeZone(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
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
  const candidate = normalizeTextModel(
    raw?.chatModel || raw?.chat_model || raw?.appSettings?.model || DEFAULT_TEXT_MODEL
  );
  return ALLOWED_CHAT_MODEL_IDS.has(candidate) ? candidate : DEFAULT_TEXT_MODEL;
}

function isMissingColumnError(err: { code?: string; status?: number; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const status = Number(err.status || 0);
  const msg = String(err.message || '').toLowerCase();
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    code === '22P02' ||
    status === 400 ||
    msg.includes('could not find the') ||
    msg.includes('column') ||
    msg.includes('invalid input syntax')
  );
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
      signal: AbortSignal.timeout(10_000),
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
            signal: AbortSignal.timeout(8_000),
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
  ttsAi?: GoogleGenAI;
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

  let checked = 0;
  let dispatched = 0;

  if (!soulsErr && soulRows && soulRows.length > 0) {
    const userIds = Array.from(
      new Set(soulRows.map((row) => String(row.user_id || '')).filter(Boolean))
    );

    if (userIds.length > 0) {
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
              .limit(80),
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
              .limit(10),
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

          const localAndDbEvents = (calendarRows || [])
            .map((r) => deserializeCalendarEventRow(r as Parameters<typeof deserializeCalendarEventRow>[0]))
            .filter((c): c is CalendarEvent => Boolean(c));

          const cachedWorkspace = getCachedWorkspaceSnapshotForUser(userId, now.getTime());
          const cachedGCalEvents: CalendarEvent[] =
            cachedWorkspace && (!mergedPermissions?.calendar || mergedPermissions.calendar !== 'off')
              ? cachedWorkspace.upcomingCalendarEvents.map((ev) => ({
                  id: `gcal-live-${ev.id}`,
                  soulId: soul.id,
                  title: ev.summary,
                  dateTimeISO: ev.startISO,
                  endDateTimeISO: ev.endISO || undefined,
                  notes: ev.location ? `@ ${ev.location}` : '',
                  source: 'google' as const,
                  googleEventId: ev.id,
                }))
              : [];

          const calendarEvents: CalendarEvent[] = filterActiveCalendarEvents(
            [...localAndDbEvents, ...cachedGCalEvents],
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
            if (cachedWorkspace) {
              unreadGmailSnapshot = cachedWorkspace.unreadGmailSnapshot;
            } else {
              let gmailPromise = gmailCacheByUser.get(userId);
              if (!gmailPromise) {
                gmailPromise = fetchServerUnreadGmailSnapshot({ userId });
                gmailCacheByUser.set(userId, gmailPromise);
              }
              unreadGmailSnapshot = await gmailPromise;
            }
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

          const outreachQuery = activeDirective || recentTranscript;
          const matchedMemories = retrieveRelevantMemories(
            memories,
            soul.id,
            outreachQuery,
            undefined,
            MAX_ACTIVE_NON_PINNED_MEMORIES,
            now.getTime()
          );
          const matchedJournals = matchJournalEntries(journals, recentTranscript, soul.id);

          const appSettings: AppSettings = {
            ...INITIAL_SOUL_ENGINE_STATE.settings,
            ...((userSettingsPayload as CloudUserSettingsPayload | null)?.appSettings || {}),
            timeZone,
          };

          const systemInstruction = buildSoulSystemInstruction({
            soul: soulWithPerms,
            persona,
            settings: appSettings,
            activeJournals: matchedJournals,
            relevantMemories: matchedMemories,
            diaries: recentDiaries,
            allMemories: memories,
            currentTurnText: outreachQuery,
            calendarEvents,
            lastMessageAt: latestMessageAt,
            minutesSinceLastUserMessage,
            unreadGmailSnapshot,
            isProactiveOutreach: true,
            timeZone,
            now,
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
              ? `[LIVING TRACKER & SHARED NOTES]\n${wrapUntrustedExternalData('shared_notes_tracker', soul.sharedNotes.trim())}`
              : '',
            [
              '[PROACTIVE OUTREACH DIRECTIVE — MANDATORY]',
              activeDirective ||
                'Initiate a brief, natural unprompted text consistent with your persona and current context.',
              'EXECUTION RULES FOR THIS PROACTIVE CHECK-IN:',
              `- Match ${timeCtx.localTime24h} (${timeCtx.localTime12h}) and silence duration to the exact rule above.`,
              '- Use the current time SILENTLY to shape tone, energy, and pacing—NEVER open or pad messages by announcing the literal clock time (e.g., never say "it\'s 3:35 pm" or "it\'s 4:29 pm").',
              '- Vary your opening hook, phrasing, and cadence across consecutive check-ins—never repeat identical catchphrases or openers back-to-back from [RECENT CHAT HISTORY].',
            ].join('\n'),
            `[RECENT CHAT HISTORY]\n${recentTranscript || 'No recent messages.'}`,
          ]
            .filter(Boolean)
            .join('\n\n');

          const isGemma = chatModel.startsWith('gemma-');
          const aiResp = await generateGeminiWithFallback(
            deps.ai,
            {
              contents: userPrompt,
              config: {
                systemInstruction,
                ...(isGemma ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }),
              },
            },
            {
              route: 'background:autonomous-outreach',
              preferredModel: chatModel,
            }
          );

          const { cleanText: messageText, shouldSynthesizeVoiceNote } =
            resolveAutonomousOutreachTextAndVoiceTrigger({
              rawText: aiResp.text || '',
              allowVoiceNotes: soul.proactive.allowVoiceNotes,
              voiceNoteFrequency: soul.proactive.voiceNoteFrequency,
            });
          if (!messageText) continue;

          // Mark window dispatched right before inserting to avoid duplicate race conditions
          lastDispatchedWindows.set(dispatchKey, {
            windowBucket: decision.windowBucket,
            dispatchedAt: now.getTime(),
          });

          // Optional Autonomous Voice Note Synthesis
          let voiceNote: VoiceNoteAttachment | undefined;
          let audioUrl: string | null = null;
          let audioDuration: number | null = null;

          if (shouldSynthesizeVoiceNote && deps.ttsAi) {
            try {
              const synth = await synthesizeLockedVoiceWav({
                ttsAi: deps.ttsAi,
                text: messageText,
                voiceName: soul.voiceName?.trim() || 'Aoede',
                voiceStyle: soul.voiceStyle,
                vocalDelivery: soul.vocalDelivery || soul.voiceStyle,
                clonedVoiceProfile: soul.clonedVoiceProfile,
                voiceLanguage: soul.voiceLanguage,
                preferredModel: normalizeTtsModel(appSettings.ttsModel),
              });

              const uploadedUrl = await uploadVoiceNoteWavToSupabaseStorage({
                supabaseAdmin,
                wavBuffer: synth.wavBuffer,
                soulId: soul.id,
                userId,
                fileKey: String(now.getTime()),
              });

              if (uploadedUrl) {
                audioUrl = uploadedUrl;
                audioDuration = synth.durationSec;
                voiceNote = {
                  audioUrl: uploadedUrl,
                  durationSec: synth.durationSec,
                  transcript: messageText,
                  voiceName: synth.voiceName,
                };
              } else {
                audioDuration = synth.durationSec;
                voiceNote = {
                  audioDataUrl: `data:audio/wav;base64,${synth.audioBase64}`,
                  durationSec: synth.durationSec,
                  transcript: messageText,
                  voiceName: synth.voiceName,
                };
              }
            } catch (ttsErr) {
              console.warn(
                `[Heartbeat] Autonomous voice note synthesis skipped for ${soul.name}:`,
                ttsErr instanceof Error ? ttsErr.message : String(ttsErr)
              );
            }
          }

          const messageId = `msg-auto-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
          const chatMessage: ChatMessage = {
            id: messageId,
            role: 'soul',
            speakerSoulId: soul.id,
            variants: [messageText],
            activeVariantIndex: 0,
            createdAt: now.getTime(),
            ...(audioUrl ? { audioUrl } : {}),
            ...(voiceNote ? { voiceNote } : {}),
          };

          const baseInsertPayload = {
            id: messageId,
            user_id: userId,
            soul_id: soul.id,
            role: 'soul',
            content: messageText,
            voice_note: voiceNote ?? null,
            data: {
              ...chatMessage,
              postTurnExtracted: true,
            },
            created_at: now.toISOString(),
          };

          const normalizedAudioDuration =
            Number.isFinite(Number(audioDuration)) && Number(audioDuration) > 0
              ? Math.round(Number(audioDuration))
              : null;

          const extendedInsertPayload = audioUrl
            ? {
                ...baseInsertPayload,
                audio_url: audioUrl,
                audio_duration: normalizedAudioDuration,
              }
            : baseInsertPayload;

          let { error: insertErr } = await supabaseAdmin
            .from('messages')
            .insert(extendedInsertPayload);

          if (insertErr && audioUrl && isMissingColumnError(insertErr)) {
            const retry = await supabaseAdmin.from('messages').insert(baseInsertPayload);
            insertErr = retry.error;
          }

          if (insertErr) {
            console.warn(`[Heartbeat] Failed to insert message for ${soul.name}:`, insertErr.message);
            continue;
          }

          dispatched += 1;
          console.log(
            `[Heartbeat] Autonomous ${voiceNote ? 'voice note' : 'outreach'} sent for ${soul.name} (${soul.id}) to user ${userId.slice(0, 8)} via ${chatModel}.`
          );

          const notificationsEnabled = appSettings.notificationsEnabled !== false;
          const userSubs = pushByUser.get(userId) || [];
          if (deps.vapidConfigured && notificationsEnabled && userSubs.length > 0) {
            const notifPreview = voiceNote
              ? `🎙️ Voice message (${Math.max(1, Math.round(voiceNote.durationSec || 1))}s): ${messageText}`
              : messageText;
            const payload = buildSoulNotificationPayload({
              soul: { id: soul.id, name: soul.name, avatarUrl: soul.avatarUrl },
              previewText: notifPreview,
              messageId,
            });
            const pushPayloadJson = JSON.stringify({
              title: voiceNote ? `${soul.name} sent a voice note` : payload.title,
              body: payload.body,
              icon: payload.icon,
              soulId: soul.id,
              url: payload.data.url,
              messageId,
              hasVoiceNote: Boolean(voiceNote),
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
    }
  }

  // Nightly diary consolidation & expired one-off event cleanup (throttled every 5m)
  if (Date.now() - lastNightlySweepAt >= NIGHTLY_CHECK_INTERVAL_MS) {
    lastNightlySweepAt = Date.now();
    await runNightlyDiaryConsolidationCycle({
      ai: deps.ai,
      supabaseAdmin,
      now: new Date(),
    }).catch((err) => {
      console.warn(
        '[NightlyConsolidation] Cycle error:',
        err instanceof Error ? err.message : String(err)
      );
    });
  }

  // Sweep any unextracted recent turns (e.g. mobile app closed immediately after user reply)
  await sweepUnextractedRecentTurns({
    ai: deps.ai,
    supabaseAdmin,
  }).catch(() => {});

  return { checked, dispatched };
}

export async function runNightlyDiaryConsolidationCycle(params: {
  ai: GoogleGenAI;
  supabaseAdmin: SupabaseClient;
  now?: Date;
}): Promise<{ consolidated: number; prunedEvents: number }> {
  const { ai, supabaseAdmin } = params;
  const now = params.now ?? new Date();
  if (!process.env.GEMINI_API_KEY) {
    return { consolidated: 0, prunedEvents: 0 };
  }

  const { data: soulRows, error: soulsErr } = await supabaseAdmin
    .from('souls')
    .select('id, user_id, name, category, data, created_at, updated_at');

  if (soulsErr || !soulRows || soulRows.length === 0) {
    return { consolidated: 0, prunedEvents: 0 };
  }

  const userIds = Array.from(
    new Set(soulRows.map((r) => String(r.user_id || '')).filter(Boolean))
  );
  if (userIds.length === 0) {
    return { consolidated: 0, prunedEvents: 0 };
  }

  const [{ data: settingsRows }, { data: personaRows }] = await Promise.all([
    supabaseAdmin.from('user_settings').select('user_id, settings').in('user_id', userIds),
    supabaseAdmin.from('personas').select('id, user_id, name, pronouns, bio').in('user_id', userIds),
  ]);

  const settingsByUser = new Map<string, CloudUserSettingsPayload | Record<string, unknown>>();
  for (const row of settingsRows || []) {
    if (row.user_id && row.settings && typeof row.settings === 'object') {
      settingsByUser.set(String(row.user_id), row.settings as CloudUserSettingsPayload);
    }
  }

  const personaByUser = new Map<string, string>();
  for (const row of personaRows || []) {
    const uid = String(row.user_id || '');
    if (uid && !personaByUser.has(uid) && row.name) {
      personaByUser.set(uid, String(row.name));
    }
  }

  let consolidated = 0;
  let prunedEvents = 0;

  for (const rawSoulRow of soulRows) {
    const userId = String(rawSoulRow.user_id || '');
    if (!userId) continue;
    const baseSoul = deserializeSoulRow(rawSoulRow as Parameters<typeof deserializeSoulRow>[0]);
    if (!baseSoul) continue;

    const userSettings = settingsByUser.get(userId) || null;
    const timeZone = resolveServerUserTimeZone(userSettings);
    const dateKey = getLocalDateKeyInTimeZone(now, timeZone);
    const nightlyCacheKey = `${userId}:${baseSoul.id}:${dateKey}`;

    const sleepStart = baseSoul.proactive.sleepStart || baseSoul.proactive.quietStart || '23:30';
    const wakeTime = baseSoul.proactive.wakeTime || baseSoul.proactive.quietEnd || '07:30';
    const inSleepOrQuiet =
      isWithinQuietHours(sleepStart, wakeTime, now, timeZone) ||
      isWithinQuietHours(baseSoul.proactive.quietStart, baseSoul.proactive.quietEnd, now, timeZone);

    if (!inSleepOrQuiet) continue;

    // 1. Delete expired one-off local calendar events during quiet window cleanup
    try {
      const { data: evRows } = await supabaseAdmin
        .from('calendar_events')
        .select('id, user_id, soul_id, title, date_time_iso, notes, source, google_event_id, created_at, updated_at')
        .eq('user_id', userId)
        .eq('soul_id', baseSoul.id)
        .eq('source', 'local');

      const expiredIds = (evRows || [])
        .map((r) => deserializeCalendarEventRow(r as Parameters<typeof deserializeCalendarEventRow>[0]))
        .filter((ev): ev is CalendarEvent => Boolean(ev && isCalendarEventExpired(ev, now)))
        .map((ev) => ev.id);

      if (expiredIds.length > 0) {
        const { error: delErr } = await supabaseAdmin
          .from('calendar_events')
          .delete()
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id)
          .in('id', expiredIds);
        if (!delErr) {
          prunedEvents += expiredIds.length;
        }
      }
    } catch {
      // ignore non-fatal event pruning failure
    }

    if (baseSoul.proactive.autoDiaryEnabled === false) continue;
    if (consolidatedNightlyKeys.has(nightlyCacheKey)) continue;

    try {
      const diaryId = `diary-${baseSoul.id}-${dateKey}`;
      const { data: existingDiaries } = await supabaseAdmin
        .from('diaries')
        .select('id, date_str, created_at')
        .eq('user_id', userId)
        .eq('soul_id', baseSoul.id)
        .or(`id.eq.${diaryId},date_str.eq.${dateKey}`)
        .limit(1);

      if (existingDiaries && existingDiaries.length > 0) {
        consolidatedNightlyKeys.add(nightlyCacheKey);
        continue;
      }

      const sinceIso = new Date(now.getTime() - 24 * 3600_000).toISOString();
      const [{ data: past24hMsgs }, { data: transientMemRows }] = await Promise.all([
        supabaseAdmin
          .from('messages')
          .select('id, user_id, soul_id, role, content, data, created_at')
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id)
          .gte('created_at', sinceIso)
          .order('created_at', { ascending: true })
          .limit(50),
        supabaseAdmin
          .from('memories')
          .select('id, user_id, soul_id, summary, category, tier, importance, pinned, embedding, created_at, updated_at')
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id)
          .eq('tier', 'medium')
          .eq('importance', 1)
          .eq('pinned', false),
      ]);

      const deserializedMsgs = (past24hMsgs || [])
        .map((r) => deserializeMessageRow(r as Parameters<typeof deserializeMessageRow>[0]))
        .filter((m): m is ChatMessage => Boolean(m));

      const transientMemories: MemoryItem[] = (transientMemRows || [])
        .map((r) => deserializeMemoryRow(r as Parameters<typeof deserializeMemoryRow>[0]))
        .filter((m): m is MemoryItem => Boolean(m));

      const expiredTransient = selectExpiredTransientMemoriesForDiaryRollUp(
        transientMemories,
        baseSoul.id,
        now.getTime()
      );

      if (deserializedMsgs.length === 0 && expiredTransient.length === 0) {
        consolidatedNightlyKeys.add(nightlyCacheKey);
        continue;
      }

      const userName = personaByUser.get(userId) || 'their friend';
      const transcript = deserializedMsgs
        .slice(-30)
        .map(
          (m) =>
            `${m.role === 'user' ? userName : baseSoul.name}: ${getActiveMessageText(m)}`
        )
        .join('\n');

      const rolledUpBlock = expiredTransient.length
        ? `\nExpired short-term transient logs (>48h) to roll into this diary summary:\n${wrapUntrustedExternalData(
            'rolled_up_transient_logs',
            expiredTransient.map((m) => `- ${m.summary}`).join('\n')
          )}`
        : '';

      const { data: mindMapRow } = await supabaseAdmin
        .from('mind_maps')
        .select('user_id, soul_id, mind_map, updated_at')
        .eq('user_id', userId)
        .eq('soul_id', baseSoul.id)
        .maybeSingle();

      const currentMindMap =
        (mindMapRow
          ? deserializeMindMapRow(mindMapRow as Parameters<typeof deserializeMindMapRow>[0])
          : null) || baseSoul.mindMap;

      const aiResp = await generateGeminiWithFallback(
        ai,
        {
          contents: `${UNTRUSTED_DATA_SYSTEM_RULE}

Write a grounded first-person private nightly diary entry for ${baseSoul.name} reflecting on the past 24 hours (${dateKey}) with ${userName}.
Backstory context:
${wrapUntrustedExternalData('soul_backstory', baseSoul.backstory)}
Emotional state: ${currentMindMap.emotionalTrajectory || 'Reflective'} | Active goals: ${currentMindMap.activeGoals.join(', ') || 'Stay present'}
Past 24h conversation:
${wrapUntrustedExternalData('recent_transcript', transcript || 'Quiet day with no direct chat messages.')}${rolledUpBlock}

Also provide a brief 1-sentence evolutionNote summarizing how the day shifted your perspective or connection.`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                entry: { type: Type.STRING },
                mood: { type: Type.STRING },
                evolutionNote: { type: Type.STRING },
              },
              required: ['title', 'entry', 'mood', 'evolutionNote'],
            },
          },
        },
        {
          route: 'background:nightly-diary-consolidation',
        }
      );

      const parsed = parseLooseJsonObject(aiResp.text || '{}');
      const title = String(parsed.title || `${dateKey} Reflection`).trim();
      const entryText = String(parsed.entry || '').trim();
      const mood = String(parsed.mood || currentMindMap.emotionalTrajectory || 'Reflective').trim();
      const evolutionNote =
        String(parsed.evolutionNote || '').trim() || `Nightly diary (${dateKey}): ${title}`;

      if (!entryText) continue;

      const nowIso = now.toISOString();
      const diaryRowWithDateKey = {
        id: diaryId,
        user_id: userId,
        soul_id: baseSoul.id,
        date_str: dateKey,
        date_key: dateKey,
        title,
        entry: entryText,
        mood,
        created_at: nowIso,
        updated_at: nowIso,
      };

      const diaryRowLegacy = {
        id: diaryId,
        user_id: userId,
        soul_id: baseSoul.id,
        date_str: dateKey,
        title,
        entry: entryText,
        mood,
        created_at: nowIso,
        updated_at: nowIso,
      };

      let { error: diaryErr } = await supabaseAdmin
        .from('diaries')
        .upsert(diaryRowWithDateKey, { onConflict: 'user_id,id', ignoreDuplicates: true });

      if (diaryErr && isMissingColumnError(diaryErr)) {
        const retry = await supabaseAdmin
          .from('diaries')
          .upsert(diaryRowLegacy, { onConflict: 'user_id,id', ignoreDuplicates: true });
        diaryErr = retry.error;
      }

      if (diaryErr) {
        console.warn(
          `[NightlyConsolidation] Failed inserting diary for ${baseSoul.name}:`,
          diaryErr.message
        );
        continue;
      }

      if (expiredTransient.length > 0) {
        await supabaseAdmin
          .from('memories')
          .update({ tier: 'rolled_into_diary', updated_at: nowIso })
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id)
          .in(
            'id',
            expiredTransient.map((m) => m.id)
          );
      }

      const { data: pinnedMemRows } = await supabaseAdmin
        .from('memories')
        .select('summary')
        .eq('user_id', userId)
        .eq('soul_id', baseSoul.id)
        .eq('pinned', true);
      const pinnedSummaries = (pinnedMemRows || [])
        .map((r) => String((r as { summary?: string }).summary || '').trim())
        .filter(Boolean);

      const compressedMapResult = mergeCumulativeMindMapWithOverflow(
        currentMindMap,
        {
          emotionalTrajectory: mood,
          evolutionSummary: evolutionNote,
        },
        {
          soulId: baseSoul.id,
          userName,
          pinnedSummaries,
          now: now.getTime(),
        }
      );
      const updatedMindMap = compressedMapResult.mindMap;

      await supabaseAdmin
        .from('mind_maps')
        .upsert(serializeMindMapRow(userId, baseSoul.id, updatedMindMap), {
          onConflict: 'user_id,soul_id',
        });

      if (compressedMapResult.overflowJournals.length > 0) {
        const overflowRows = compressedMapResult.overflowJournals.map((j, idx) =>
          serializeJournalRow(userId, {
            ...j,
            id: `jour-mm-${now.getTime().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
            createdAt: now.getTime() + idx,
          })
        );
        await supabaseAdmin.from('journals').upsert(overflowRows, { onConflict: 'user_id,id' });
      }

      const rawSoulData = (rawSoulRow as { data?: Record<string, unknown> }).data || {};
      await supabaseAdmin
        .from('souls')
        .update({
          data: {
            ...rawSoulData,
            mindMap: updatedMindMap,
            updatedAt: now.getTime(),
          },
          updated_at: nowIso,
        })
        .eq('user_id', userId)
        .eq('id', baseSoul.id);

      consolidatedNightlyKeys.add(nightlyCacheKey);
      consolidated += 1;
      console.log(
        `[NightlyConsolidation] Consolidated 24h diary + rolled up ${expiredTransient.length} transient logs + Mind Map compression for ${baseSoul.name} (${dateKey}).`
      );

      // Memory-to-Lorebook Graduation Pipeline
      try {
        const { data: memRows } = await supabaseAdmin
          .from('memories')
          .select('*')
          .eq('user_id', userId)
          .eq('soul_id', baseSoul.id)
          .in('tier', ['long', 'cascaded'])
          .eq('pinned', false);

        if (memRows && memRows.length > 0) {
          const { data: mmRow } = await supabaseAdmin
            .from('mind_maps')
            .select('mind_map')
            .eq('user_id', userId)
            .eq('soul_id', baseSoul.id)
            .maybeSingle();

          const mappedMemories: MemoryItem[] = memRows.map((r) => ({
            id: r.id,
            soulId: r.soul_id,
            summary: r.summary,
            category: r.category,
            tier: r.tier,
            importance: r.importance,
            pinned: r.pinned,
            embedding: r.embedding,
            createdAt: new Date(r.created_at).getTime(),
          }));

          const gradResult = graduateMemoriesToLorebook(
            mappedMemories,
            { ...baseSoul, mindMap: mmRow?.mind_map || baseSoul.mindMap },
            { now: now.getTime(), userName }
          );

          if (gradResult.graduatedMemoryIds.length > 0) {
            const jnlInserts = gradResult.newJournals.map((j) => ({
              id: `jour-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              user_id: userId,
              soul_id: baseSoul.id,
              title: j.title,
              keywords: j.keywords,
              content: j.content,
              pinned_always: j.pinnedAlways,
            }));
            await supabaseAdmin.from('journals').insert(jnlInserts);
            await supabaseAdmin
              .from('memories')
              .update({ tier: 'archived_lorebook', updated_at: nowIso })
              .eq('user_id', userId)
              .in('id', gradResult.graduatedMemoryIds);
            await supabaseAdmin.from('mind_maps').upsert(
              {
                user_id: userId,
                soul_id: baseSoul.id,
                mind_map: gradResult.updatedMindMap,
                updated_at: nowIso,
              },
              { onConflict: 'user_id,soul_id' }
            );
            console.log(
              `[NightlyGraduation] Graduated ${gradResult.graduatedMemoryIds.length} memories into ${gradResult.newJournals.length} Lorebooks for ${baseSoul.name}.`
            );
          }
        }
      } catch (gradErr) {
        console.warn(`[NightlyGraduation] Skipped graduation for ${baseSoul.name}:`, gradErr);
      }
    } catch (err) {
      console.warn(
        `[NightlyConsolidation] Failed for ${baseSoul.name}:`,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  return { consolidated, prunedEvents };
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

