import type {
  AppSettings,
  CalendarEvent,
  ChatMessage,
  DiaryEntry,
  ExpressionState,
  JournalEntry,
  MemoryCategory,
  MemoryItem,
  MemoryTier,
  MindMapState,
  Soul,
  SoulServicePermissions,
  UserPersona,
} from '../types/soul.ts';
import type { WorkspaceContextSnapshot } from '../services/workspaceContextService.ts';
import {
  LOREBOOK_STOPWORDS,
  MAX_MIND_MAP_ANCHORS_PER_LAYER,
  MAX_MIND_MAP_WORDS_PER_ANCHOR,
  compressMindMapState,
  condenseMindMapAnchor,
  extractLorebookKeywords,
  formatMindMapPromptBlock,
  isProtectedIdentityAnchor,
  isSemanticListMatch,
  mergeCumulativeMindMapWithOverflow,
  normalizeMindMap,
} from './mindMapEngine.ts';
import { describeCadenceRules } from './cadenceRules.ts';
import { resolveSoulPermissions } from './liveContextCompiler.ts';
import {
  buildVoiceNotePromptDirective,
  normalizeVoiceNoteFrequency,
} from './voiceNoteTriggers.ts';
import {
  UNTRUSTED_DATA_SYSTEM_RULE,
  wrapUntrustedExternalData,
} from './promptSanitizer.ts';
import {
  buildChatPhotoPromptDirective,
  stripChatPhotoTags,
} from './chatPhotoSynthesis.ts';
import { isVisualAnchorComplete } from './visualAnchor.ts';
import {
  describeRRuleHuman,
  formatTime12Hour,
  parseTaskNotesMetadata,
} from './tasksWorkspaceTools.ts';

export {
  LOREBOOK_STOPWORDS,
  MAX_MIND_MAP_ANCHORS_PER_LAYER,
  MAX_MIND_MAP_WORDS_PER_ANCHOR,
  compressMindMapState,
  condenseMindMapAnchor,
  extractLorebookKeywords,
  isProtectedIdentityAnchor,
  mergeCumulativeMindMapWithOverflow,
};

export const MAX_ACTIVE_NON_PINNED_MEMORIES = 8;
export const MAX_RECENT_DIARIES_IN_PROMPT = 2;
export const DEFAULT_SEMANTIC_MERGE_THRESHOLD = 0.75;
export const EXPIRED_TRANSIENT_ROLLUP_MS = 48 * 60 * 60 * 1000;

export function getActiveMessageText(message: ChatMessage): string {
  if (!message.variants.length) return '';
  const idx = Math.max(0, Math.min(message.activeVariantIndex, message.variants.length - 1));
  return message.variants[idx] ?? '';
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s'-]/g, ' ')
      .split(/\s+/)
      .filter((token) => token.length >= 3)
  );
}

export function lexicalOverlapScore(query: string, target: string): number {
  const qTokens = tokenize(query);
  if (qTokens.size === 0) return 0;
  const tTokens = tokenize(target);
  if (tTokens.size === 0) return 0;
  let hits = 0;
  for (const token of qTokens) {
    if (tTokens.has(token)) hits += 1;
  }
  return hits / Math.sqrt(qTokens.size * tTokens.size);
}

export function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)>\]"']+/gi);
  return matches ? Array.from(new Set(matches)) : [];
}

export type TimeOfDayPhase =
  | 'morning'
  | 'afternoon'
  | 'evening'
  | 'late night / post-midnight';

export function resolveLocalTimeZone(explicitTimeZone?: string): string {
  if (explicitTimeZone && explicitTimeZone.trim()) return explicitTimeZone.trim();
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Guyana';
  } catch {
    return 'America/Guyana';
  }
}

export function getCalendarEventEndMs(
  ev: Pick<CalendarEvent, 'dateTimeISO' | 'endDateTimeISO'>
): number {
  if (ev.endDateTimeISO) {
    const explicitEnd = new Date(ev.endDateTimeISO).getTime();
    if (!Number.isNaN(explicitEnd)) return explicitEnd;
  }
  const startMs = new Date(ev.dateTimeISO).getTime();
  if (Number.isNaN(startMs)) return NaN;
  return startMs + 60 * 60000;
}

export function isCalendarEventExpired(
  ev: Pick<CalendarEvent, 'dateTimeISO' | 'endDateTimeISO'>,
  now = new Date()
): boolean {
  const endMs = getCalendarEventEndMs(ev);
  if (Number.isNaN(endMs)) return false;
  return endMs <= now.getTime();
}

export function filterActiveCalendarEvents<
  T extends Pick<CalendarEvent, 'dateTimeISO' | 'endDateTimeISO'>
>(events: T[], now = new Date()): T[] {
  return events.filter((ev) => !isCalendarEventExpired(ev, now));
}

export function formatElapsedTimeSince(lastMessageAt?: number, now = new Date()): string {
  if (!lastMessageAt || !Number.isFinite(lastMessageAt)) {
    return 'first message in thread';
  }
  const diffMs = Math.max(0, now.getTime() - lastMessageAt);
  const totalMinutes = Math.floor(diffMs / 60000);
  if (totalMinutes < 1) return '< 1 minute ago';
  if (totalMinutes < 60) {
    return `${totalMinutes} ${totalMinutes === 1 ? 'minute' : 'minutes'} ago`;
  }
  if (totalMinutes < 1440) {
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    const hourPart = `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
    if (mins === 0) return `${hourPart} ago`;
    return `${hourPart} ${mins} ${mins === 1 ? 'minute' : 'minutes'} ago`;
  }
  const days = Math.floor(totalMinutes / 1440);
  const remHours = Math.floor((totalMinutes % 1440) / 60);
  const dayPart = `${days} ${days === 1 ? 'day' : 'days'}`;
  if (remHours === 0) return `${dayPart} ago`;
  return `${dayPart} ${remHours} ${remHours === 1 ? 'hour' : 'hours'} ago`;
}

function getLocalClockParts(date: Date, timeZone: string): {
  hour24: number;
  minute: number;
  dateKey: string;
  weekday: string;
  fullDate: string;
  time12h: string;
  time24h: string;
} {
  const safeFormat = (opts: Intl.DateTimeFormatOptions, locale = 'en-US') => {
    try {
      return new Intl.DateTimeFormat(locale, { ...opts, timeZone }).format(date);
    } catch {
      return new Intl.DateTimeFormat(locale, opts).format(date);
    }
  };

  let hour24 = date.getHours();
  let minute = date.getMinutes();
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(date);
    const hPart = parts.find((p) => p.type === 'hour')?.value;
    const mPart = parts.find((p) => p.type === 'minute')?.value;
    const parsedH = Number(hPart);
    const parsedM = Number(mPart);
    if (Number.isFinite(parsedH)) hour24 = parsedH === 24 ? 0 : parsedH;
    if (Number.isFinite(parsedM)) minute = parsedM;
  } catch {
    // Fallback to native Date getters
  }

  const dateKey = safeFormat({ year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA');
  const weekday = safeFormat({ weekday: 'long' });
  const fullDate = safeFormat({ month: 'long', day: 'numeric', year: 'numeric' });
  const time12h = safeFormat({ hour: 'numeric', minute: '2-digit', hour12: true });
  const time24h = `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

  return { hour24, minute, dateKey, weekday, fullDate, time12h, time24h };
}

export function getTimeOfDayPhase(hour24: number): TimeOfDayPhase {
  if (hour24 >= 5 && hour24 < 12) return 'morning';
  if (hour24 >= 12 && hour24 < 17) return 'afternoon';
  if (hour24 >= 17 && hour24 < 22) return 'evening';
  return 'late night / post-midnight';
}

export function formatCompactLocalTime(
  timestampMs: number,
  explicitTimeZone?: string
): string {
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return '';
  const tz = resolveLocalTimeZone(explicitTimeZone);
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(d);
  } catch {
    return d.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  }
}

function formatScheduleDateTime(
  iso: string,
  todayKey: string,
  tomorrowKey: string,
  timeZone: string
): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = getLocalClockParts(d, timeZone);
  if (parts.dateKey === todayKey) {
    return `Today at ${parts.time12h}`;
  }
  if (parts.dateKey === tomorrowKey) {
    return `Tomorrow at ${parts.time12h}`;
  }
  try {
    const dayLabel = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }).format(d);
    return `${dayLabel} at ${parts.time12h}`;
  } catch {
    return `${parts.weekday} at ${parts.time12h}`;
  }
}

export function computeMinutesSinceLastUserMessage(
  messages: ChatMessage[],
  now = new Date()
): number | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && !m.isOOC && typeof m.createdAt === 'number' && Number.isFinite(m.createdAt)) {
      return Math.max(0, Math.floor((now.getTime() - m.createdAt) / 60000));
    }
  }
  return null;
}

/**
 * Computes real-time temporal awareness: local clock + timezone, phase of day,
 * elapsed time since previous message, sleep/wake window, active today/tomorrow
 * schedule events, open Google Tasks, and unread Gmail snapshot.
 */
export function buildTimeAwarenessContext(params: {
  lastMessageAt?: number;
  lastUserMessageAt?: number;
  minutesSinceLastUserMessage?: number | null;
  sleepStart: string;
  wakeTime: string;
  calendarEvents: CalendarEvent[];
  workspaceSnapshot?: WorkspaceContextSnapshot;
  permissions?: SoulServicePermissions;
  unreadGmailSnapshot?: string;
  timeZone?: string;
  now?: Date;
}): {
  summaryLine: string;
  isSleepingWindow: boolean;
  upcomingEventsText: string;
  openTasksText: string;
  conflicts: string[];
  timeZone: string;
  phase: TimeOfDayPhase;
  elapsedLabel: string;
  localTime24h: string;
  localTime12h: string;
  minutesSinceLastUserMessage: number | null;
  liveTemporalBlock: string;
} {
  const now = params.now ?? new Date();
  const timeZone = resolveLocalTimeZone(params.timeZone);
  const nowParts = getLocalClockParts(now, timeZone);
  const tomorrowParts = getLocalClockParts(new Date(now.getTime() + 86400000), timeZone);
  const currentMinutes = nowParts.hour24 * 60 + nowParts.minute;

  const parseHHMM = (val: string, fallback: number): number => {
    const [h, m] = (val || '').split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : fallback;
  };

  const sleepM = parseHHMM(params.sleepStart, 23 * 60 + 30);
  const wakeM = parseHHMM(params.wakeTime, 7 * 60 + 30);
  const isSleepingWindow =
    sleepM > wakeM
      ? currentMinutes >= sleepM || currentMinutes < wakeM
      : currentMinutes >= sleepM && currentMinutes < wakeM;

  const phase = getTimeOfDayPhase(nowParts.hour24);
  const elapsedLabel = formatElapsedTimeSince(params.lastMessageAt, now);

  let minutesSinceLastUserMessage: number | null = null;
  if (
    typeof params.minutesSinceLastUserMessage === 'number' &&
    Number.isFinite(params.minutesSinceLastUserMessage)
  ) {
    minutesSinceLastUserMessage = Math.max(0, Math.floor(params.minutesSinceLastUserMessage));
  } else if (
    typeof params.lastUserMessageAt === 'number' &&
    Number.isFinite(params.lastUserMessageAt)
  ) {
    minutesSinceLastUserMessage = Math.max(
      0,
      Math.floor((now.getTime() - params.lastUserMessageAt) / 60000)
    );
  }

  let gapLabel = 'Start of conversation';
  if (params.lastMessageAt) {
    const diffMs = Math.max(0, now.getTime() - params.lastMessageAt);
    const diffMin = Math.floor(diffMs / 60000);
    if (diffMin < 2) gapLabel = 'Active back-and-forth right now';
    else if (diffMin < 60) gapLabel = `${diffMin} minutes since last message`;
    else if (diffMin < 1440) gapLabel = `${Math.floor(diffMin / 60)} hours since last message`;
    else gapLabel = `${Math.floor(diffMin / 1440)} days since last message`;
  }

  interface MergedScheduleEntry {
    title: string;
    dateTimeISO: string;
    endDateTimeISO?: string;
    notes?: string;
    sourceLabel: string;
  }

  const activeLocalAndSynced = filterActiveCalendarEvents(params.calendarEvents, now).map(
    (ev): MergedScheduleEntry => ({
      title: ev.title,
      dateTimeISO: ev.dateTimeISO,
      endDateTimeISO: ev.endDateTimeISO,
      notes: ev.notes,
      sourceLabel: ev.source === 'google' ? 'Google Calendar' : 'Shared',
    })
  );

  const allowGCal = !params.permissions || params.permissions.calendar !== 'off';
  const liveGCalItems: MergedScheduleEntry[] =
    allowGCal && params.workspaceSnapshot?.calendar?.items
      ? params.workspaceSnapshot.calendar.items
          .map(
            (ev): MergedScheduleEntry => ({
              title: ev.summary || 'Busy Block',
              dateTimeISO: ev.start,
              endDateTimeISO: ev.end,
              notes: ev.location ? `@ ${ev.location}` : undefined,
              sourceLabel: 'Google Calendar',
            })
          )
          .filter((ev) => !isCalendarEventExpired(ev, now))
      : [];

  const dedupedSchedule: MergedScheduleEntry[] = [];
  const seenEventKeys = new Set<string>();
  for (const item of [...activeLocalAndSynced, ...liveGCalItems]) {
    const startMs = new Date(item.dateTimeISO).getTime();
    if (Number.isNaN(startMs)) continue;
    const minuteBucket = Math.floor(startMs / 60000);
    const key = `${item.title.trim().toLowerCase()}::${minuteBucket}`;
    if (seenEventKeys.has(key)) continue;
    seenEventKeys.add(key);
    dedupedSchedule.push(item);
  }

  const todayOrTomorrow = dedupedSchedule
    .filter((ev) => {
      const startMs = new Date(ev.dateTimeISO).getTime();
      if (Number.isNaN(startMs)) return false;
      const evDateKey = getLocalClockParts(new Date(startMs), timeZone).dateKey;
      return (
        evDateKey === nowParts.dateKey ||
        evDateKey === tomorrowParts.dateKey ||
        startMs <= now.getTime() + 48 * 3600000
      );
    })
    .sort((a, b) => new Date(a.dateTimeISO).getTime() - new Date(b.dateTimeISO).getTime())
    .slice(0, 8);

  const conflicts: string[] = [];
  for (let i = 0; i < todayOrTomorrow.length; i++) {
    const tA = new Date(todayOrTomorrow[i].dateTimeISO).getTime();
    if (tA >= now.getTime() - 1800000 && tA <= now.getTime() + 4 * 3600000) {
      const minsAway = Math.round((tA - now.getTime()) / 60000);
      if (minsAway <= 30 && minsAway >= -30) {
        conflicts.push(`Busy right now: "${todayOrTomorrow[i].title}"`);
      } else if (minsAway > 30) {
        conflicts.push(`Coming up in ~${Math.round(minsAway / 60)}h: "${todayOrTomorrow[i].title}"`);
      }
    }
    if (i + 1 < todayOrTomorrow.length) {
      const tB = new Date(todayOrTomorrow[i + 1].dateTimeISO).getTime();
      if (Math.abs(tB - tA) < 45 * 60000) {
        conflicts.push(
          `Schedule overlap between "${todayOrTomorrow[i].title}" and "${todayOrTomorrow[i + 1].title}"`
        );
      }
    }
  }

  const rawUpcomingEventsText = todayOrTomorrow.length
    ? todayOrTomorrow
        .map(
          (ev) =>
            `- ${formatScheduleDateTime(ev.dateTimeISO, nowParts.dateKey, tomorrowParts.dateKey, timeZone)}: ${ev.title}${ev.notes ? ` (${ev.notes})` : ''}`
        )
        .join('\n')
    : '';
  const upcomingEventsText = rawUpcomingEventsText
    ? wrapUntrustedExternalData('google_calendar_schedule', rawUpcomingEventsText)
    : 'No active upcoming events scheduled for today or tomorrow.';

  const allowTasks = !params.permissions || params.permissions.tasks !== 'off';
  const openTasks =
    allowTasks && params.workspaceSnapshot?.tasks?.items
      ? params.workspaceSnapshot.tasks.items.filter((t) => t.status !== 'completed').slice(0, 8)
      : [];
  const rawOpenTasksText = openTasks.length
    ? openTasks
        .map((t) => {
          const parsedMeta = parseTaskNotesMetadata(t.notes);
          const dueLabel = t.due
            ? ` (due ${formatScheduleDateTime(t.due, nowParts.dateKey, tomorrowParts.dateKey, timeZone)}${parsedMeta.dueTime ? ` at ${formatTime12Hour(parsedMeta.dueTime)}` : ''})`
            : parsedMeta.dueTime
              ? ` (at ${formatTime12Hour(parsedMeta.dueTime)})`
              : '';
          const repeatLabel = parsedMeta.recurrenceRule
            ? ` [Repeats: ${describeRRuleHuman(parsedMeta.recurrenceRule) || parsedMeta.recurrenceRule}]`
            : '';
          const cleanNoteSnippet = parsedMeta.cleanNotes ? ` — ${parsedMeta.cleanNotes.slice(0, 80)}` : '';
          return `- ${t.title}${dueLabel}${repeatLabel}${cleanNoteSnippet}`;
        })
        .join('\n')
    : '';
  const openTasksText = rawOpenTasksText
    ? wrapUntrustedExternalData('google_tasks', rawOpenTasksText)
    : '';

  const replySilenceLine =
    typeof minutesSinceLastUserMessage === 'number'
      ? `Minutes since user's last reply: ${minutesSinceLastUserMessage} ${minutesSinceLastUserMessage === 1 ? 'minute' : 'minutes'}${
          minutesSinceLastUserMessage > 60 ? ' (exceeds 60-minute threshold)' : ''
        }`
      : 'Minutes since user\'s last reply: No user reply yet in thread';

  const liveLines = [
    '[LIVE TEMPORAL CONTEXT]',
    `Current Local Date: ${nowParts.weekday}, ${nowParts.fullDate} (${nowParts.dateKey})`,
    `Current Local Time: ${nowParts.time12h} (${nowParts.time24h}) · Timezone: ${timeZone}`,
    `Time-of-Day Phase: ${phase}${
      isSleepingWindow
        ? ' (Normally your sleep window—acknowledge being up late or sleepy naturally if it fits.)'
        : ''
    }`,
    `Time Since Previous Message: ${elapsedLabel}`,
    replySilenceLine,
    'Temporal Usage Rule: Use the current local time SILENTLY to shape tone, energy, and pacing—NEVER open or pad messages by announcing the literal clock time (e.g., never say "it\'s 3:35 pm", "it\'s 4:29 pm", or "since it\'s 2:10").',
    '[USER\'S PERSONAL UPCOMING SCHEDULE (Today & Tomorrow — belongs to the user, NOT you)]',
    upcomingEventsText,
  ];
  if (openTasksText) {
    liveLines.push('[OPEN GOOGLE TASKS]', openTasksText);
  }
  if (params.unreadGmailSnapshot?.trim()) {
    liveLines.push(
      '[USER\'S UNREAD GMAIL SNAPSHOT]',
      wrapUntrustedExternalData('gmail_unread', params.unreadGmailSnapshot.trim())
    );
  }
  const liveTemporalBlock = liveLines.join('\n');

  return {
    summaryLine: `Local time: ${nowParts.time12h} (${nowParts.time24h}, ${phase}, ${timeZone}) · Gap: ${gapLabel}${
      isSleepingWindow ? ' · Note: Normally your sleep window, so mention being up late or sleepy if natural.' : ''
    }${conflicts.length ? ` · Schedule heads-up: ${conflicts[0]}` : ''}`,
    isSleepingWindow,
    upcomingEventsText,
    openTasksText,
    conflicts,
    timeZone,
    phase,
    elapsedLabel,
    localTime24h: nowParts.time24h,
    localTime12h: nowParts.time12h,
    minutesSinceLastUserMessage,
    liveTemporalBlock,
  };
}

export function isWithinQuietHours(
  quietStart: string,
  quietEnd: string,
  now = new Date(),
  explicitTimeZone?: string
): boolean {
  const parseHHMM = (val: string, fallback: number): number => {
    const [h, m] = (val || '').split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : fallback;
  };
  let current = now.getHours() * 60 + now.getMinutes();
  if (explicitTimeZone && explicitTimeZone.trim()) {
    const parts = getLocalClockParts(now, explicitTimeZone.trim());
    current = parts.hour24 * 60 + parts.minute;
  }
  const start = parseHHMM(quietStart, 23 * 60);
  const end = parseHHMM(quietEnd, 7 * 60);
  return start > end ? current >= start || current < end : current >= start && current < end;
}

/**
 * Matches Keyword-Triggered Journals & Global Lorebook entries.
 * Preserves ALL pinned entries plus up to maxEntries (default 6) top triggered non-pinned entries.
 */
export function matchJournalEntries(
  journals: JournalEntry[],
  recentText: string,
  soulId: string,
  maxEntries = 6
): JournalEntry[] {
  const haystack = recentText.toLowerCase();
  const eligible = journals.filter((entry) => entry.soulId === soulId || entry.soulId === 'global');

  const pinned: JournalEntry[] = [];
  const triggered: { entry: JournalEntry; hits: number }[] = [];

  for (const entry of eligible) {
    if (entry.pinnedAlways) {
      pinned.push(entry);
      continue;
    }
    let hits = 0;
    for (const kw of entry.keywords) {
      const clean = kw.trim().toLowerCase();
      if (!clean) continue;
      if (haystack.includes(clean)) {
        hits += 1;
      }
    }
    if (hits > 0) {
      triggered.push({ entry, hits });
    }
  }

  triggered.sort((a, b) => b.hits - a.hits || b.entry.createdAt - a.entry.createdAt);
  const nonPinnedCap = Math.max(0, maxEntries);
  return [...pinned, ...triggered.slice(0, nonPinnedCap).map((item) => item.entry)];
}

export function isActivePromptMemory(memory: Pick<MemoryItem, 'tier'>): boolean {
  return memory.tier !== 'archived_lorebook' && memory.tier !== 'rolled_into_diary';
}

export function scoreMemoryForPrompt(
  memory: MemoryItem,
  queryText: string,
  queryEmbedding?: number[],
  now = Date.now()
): number {
  const semanticCosine =
    queryEmbedding && memory.embedding && memory.embedding.length === queryEmbedding.length
      ? Math.max(0, cosineSimilarity(queryEmbedding, memory.embedding))
      : 0;
  const lexical = queryText.trim() ? lexicalOverlapScore(queryText, memory.summary) : 0;
  const rawRelevance = Math.max(semanticCosine, lexical, semanticCosine * 0.7 + lexical * 0.5);
  // Keep a small positive floor (0.05) so recency * importance breaks ties cleanly when overlap is 0
  const semanticRelevance = 0.05 + rawRelevance;

  const memoryTs = memory.updatedAt ?? memory.createdAt;
  const ageDays = Math.max(0, (now - memoryTs) / (24 * 60 * 60 * 1000));
  const recencyWeight = 1 / (1 + ageDays / 14);
  const importance = Math.max(1, Math.min(3, Number(memory.importance) || 1));

  return semanticRelevance * recencyWeight * importance;
}

/**
 * Hybrid Top-K Retrieval across active memories (`medium`, `long`, `cascaded`),
 * excluding `archived_lorebook` and `rolled_into_diary`.
 * Always preserves ALL pinned active memories plus top `limit` (default 8)
 * non-pinned active memories ranked by `semantic_relevance(current_turn) * recency_weight * importance`.
 */
export function retrieveRelevantMemories(
  memories: MemoryItem[],
  soulId: string,
  queryText: string,
  queryEmbedding?: number[],
  limit = MAX_ACTIVE_NON_PINNED_MEMORIES,
  now = Date.now()
): MemoryItem[] {
  const activeMemories = memories.filter(
    (m) => m.soulId === soulId && isActivePromptMemory(m)
  );
  if (activeMemories.length === 0) return [];

  const withScores = activeMemories.map((memory) => ({
    memory,
    score: scoreMemoryForPrompt(memory, queryText, queryEmbedding, now),
    recency: memory.updatedAt ?? memory.createdAt,
  }));

  const pinned = withScores
    .filter((item) => item.memory.pinned)
    .sort((a, b) => b.score - a.score || b.recency - a.recency);

  const nonPinned = withScores
    .filter((item) => !item.memory.pinned)
    .sort((a, b) => b.score - a.score || b.recency - a.recency)
    .slice(0, Math.max(0, limit));

  return [...pinned, ...nonPinned].map((item) => item.memory);
}

export function retrieveKeywordMatchedArchive(params: {
  memories: MemoryItem[];
  diaries?: DiaryEntry[];
  soulId: string;
  queryText: string;
  queryEmbedding?: number[];
  excludedDiaryIds?: string[];
  maxMemories?: number;
  maxDiaries?: number;
}): {
  archivedMemories: MemoryItem[];
  olderDiaries: DiaryEntry[];
} {
  const queryText = (params.queryText || '').trim();
  if (!queryText) {
    return { archivedMemories: [], olderDiaries: [] };
  }

  const maxMemories = params.maxMemories ?? 4;
  const maxDiaries = params.maxDiaries ?? 2;
  const queryTokens = tokenize(queryText);

  const scoredArchived = params.memories
    .filter(
      (m) =>
        m.soulId === params.soulId &&
        (m.tier === 'archived_lorebook' || m.tier === 'rolled_into_diary')
    )
    .map((memory) => {
      const lexical = lexicalOverlapScore(queryText, memory.summary);
      const semantic =
        params.queryEmbedding &&
        memory.embedding &&
        memory.embedding.length === params.queryEmbedding.length
          ? Math.max(0, cosineSimilarity(params.queryEmbedding, memory.embedding))
          : 0;
      const lowerSummary = memory.summary.toLowerCase();
      let directHit = 0;
      for (const tok of queryTokens) {
        if (lowerSummary.includes(tok)) {
          directHit += 1;
        }
      }
      const hasMatch = lexical > 0 || directHit > 0 || semantic >= 0.45;
      return {
        memory,
        hasMatch,
        score: semantic * 1.4 + lexical * 1.1 + directHit * 0.25,
      };
    })
    .filter((item) => item.hasMatch)
    .sort((a, b) => b.score - a.score || b.memory.createdAt - a.memory.createdAt)
    .slice(0, Math.max(0, maxMemories))
    .map((item) => item.memory);

  const excludedDiarySet = new Set(params.excludedDiaryIds || []);
  const scoredOlderDiaries = (params.diaries || [])
    .filter((d) => d.soulId === params.soulId && !excludedDiarySet.has(d.id))
    .map((diary) => {
      const haystack = `${diary.title} ${diary.mood} ${diary.entry}`;
      const lexical = lexicalOverlapScore(queryText, haystack);
      const lowerHaystack = haystack.toLowerCase();
      let directHit = 0;
      for (const tok of queryTokens) {
        if (lowerHaystack.includes(tok)) {
          directHit += 1;
        }
      }
      return {
        diary,
        hasMatch: lexical > 0 || directHit > 0,
        score: lexical + directHit * 0.2,
      };
    })
    .filter((item) => item.hasMatch)
    .sort((a, b) => b.score - a.score || b.diary.createdAt - a.diary.createdAt)
    .slice(0, Math.max(0, maxDiaries))
    .map((item) => item.diary);

  return {
    archivedMemories: scoredArchived,
    olderDiaries: scoredOlderDiaries,
  };
}

export function inferExpressionFromText(text: string): ExpressionState {
  const lower = text.toLowerCase();
  if (/haha|lol|lmao|😂|😄|funny|kidding|joking/.test(lower)) return 'amused';
  if (/love|miss you|proud|hug|glad|sweet|❤️|thank/.test(lower)) return 'caring';
  if (/\?|wait what|really\?|how come|curious|wonder/.test(lower)) return 'curious';
  if (/whoa|no way|seriously!|omg|shocked|😮/.test(lower)) return 'surprised';
  if (/hmm|honestly|thinking|maybe|remember|reflect/.test(lower)) return 'thoughtful';
  if (/awesome|nice!|great|yes!|happy|excited|😊/.test(lower)) return 'happy';
  return 'neutral';
}

export function buildSoulSystemInstruction(params: {
  soul: Soul;
  persona: UserPersona;
  settings: AppSettings;
  activeJournals: JournalEntry[];
  relevantMemories: MemoryItem[];
  diaries?: DiaryEntry[];
  allMemories?: MemoryItem[];
  currentTurnText?: string;
  queryEmbedding?: number[];
  calendarEvents: CalendarEvent[];
  workspaceSnapshot?: WorkspaceContextSnapshot;
  lastMessageAt?: number;
  lastUserMessageAt?: number;
  minutesSinceLastUserMessage?: number | null;
  unreadGmailSnapshot?: string;
  isProactiveOutreach?: boolean;
  timeZone?: string;
  now?: Date;
  oocDirective?: string;
  liveContextBlock?: string;
  explicitVoiceNoteRequest?: boolean;
  groupContext?: {
    roomTitle: string;
    roomBackstory: string;
    roomDirective: string;
    roomScenario: string;
    otherSouls: Soul[];
  };
}): string {
  const {
    soul,
    persona,
    activeJournals,
    relevantMemories,
    calendarEvents,
    workspaceSnapshot,
    lastMessageAt,
    lastUserMessageAt,
    minutesSinceLastUserMessage,
    unreadGmailSnapshot,
    isProactiveOutreach,
    timeZone,
    now,
    oocDirective,
    liveContextBlock,
    groupContext,
  } = params;
  const userName = persona.name.trim() || 'You';
  const permissions = resolveSoulPermissions(soul);
  const timeInfo = buildTimeAwarenessContext({
    lastMessageAt,
    lastUserMessageAt,
    minutesSinceLastUserMessage,
    sleepStart: soul.proactive.sleepStart,
    wakeTime: soul.proactive.wakeTime,
    calendarEvents,
    workspaceSnapshot,
    permissions,
    unreadGmailSnapshot,
    timeZone,
    now,
  });

  const lockedTraits = soul.traits.filter((t) => t.locked).map((t) => t.label);
  const flexibleTraits = soul.traits.filter((t) => !t.locked).map((t) => t.label);

  const lines: string[] = [UNTRUSTED_DATA_SYSTEM_RULE];

  if (soul.systemPromptOverride.trim()) {
    lines.push(
      soul.isImportedCard
        ? wrapUntrustedExternalData('imported_card_system_prompt', soul.systemPromptOverride.trim())
        : soul.systemPromptOverride.trim()
    );
  }

  lines.push(
    `You are ${soul.name}${soul.aliases ? ` (aliases: ${soul.aliases})` : ''} (${soul.pronouns || 'they/them'}${soul.agePresence ? `, ${soul.agePresence}` : ''}), ${soul.tagline || 'a close friend'}.`,
    `Relationship to ${userName}: ${soul.relationship || 'Close friend'}.`,
    'CRITICAL TEXTING RULE: You are texting in a real chat app like WhatsApp or iMessage.',
    'NEVER use asterisks (*actions*), stage directions, physical narration, or third-person roleplay prose.',
    'Write direct, authentic text messages the way a real human texts on their phone—natural cadence, occasional contractions, natural brevity or detail depending on the topic.',
    'TIMESTAMP RULE: Chat history entries may start with compact local time prefixes like [3:24 PM] solely so you perceive pacing and elapsed gaps. NEVER output timestamp brackets (such as [3:24 PM]) anywhere in your own replies.',
    'Never refer to yourself as an AI or language model.'
  );

  if (soul.backstory.trim()) {
    lines.push(
      `\n[Backstory]\n${wrapUntrustedExternalData(
        soul.isImportedCard ? 'imported_card_backstory' : 'soul_backstory',
        soul.backstory.trim()
      )}`
    );
  }

  const rootsLines = [
    soul.worldview?.trim() ? `Worldview / Philosophy: ${soul.worldview.trim()}` : '',
    soul.astrologySign?.trim() ? `Astrological Blueprint: ${soul.astrologySign.trim()}` : '',
    soul.temperament?.trim() ? `Temperament: ${soul.temperament.trim()}` : '',
    soul.shadowTraits?.trim() ? `Hidden Shadow Traits: ${soul.shadowTraits.trim()}` : '',
  ].filter(Boolean);
  if (rootsLines.length > 0) {
    lines.push(`\n[Worldview & Cosmic Wiring]\n${rootsLines.join('\n')}`);
  }

  if (lockedTraits.length > 0 || flexibleTraits.length > 0) {
    lines.push(
      `\n[Core Personality]\nLocked Immutable Core Traits: ${lockedTraits.join(', ') || 'None'}\nAdaptive Traits: ${flexibleTraits.join(', ') || 'Balanced'}\nInterests: ${soul.interests.join(', ') || 'Daily life'}`
    );
  }

  if (soul.psychology) {
    const p = soul.psychology;
    const psychParts = [
      p.emotionalBaseline?.trim() ? `Emotional Baseline: ${p.emotionalBaseline.trim()}` : '',
      p.attachmentStyle?.trim() ? `Attachment Style: ${p.attachmentStyle.trim()}` : '',
      p.triggers?.trim() ? `Triggers: ${p.triggers.trim()}` : '',
      p.stressResponse?.trim() ? `Under Stress: ${p.stressResponse.trim()}` : '',
      p.copingMechanisms?.trim() ? `Grounding / Coping: ${p.copingMechanisms.trim()}` : '',
      p.vices?.trim() ? `Vices & Cravings: ${p.vices.trim()}` : '',
      p.lovesObsessions?.trim() ? `Deep Loves & Obsessions: ${p.lovesObsessions.trim()}` : '',
      p.petPeeves?.trim() ? `Pet Peeves: ${p.petPeeves.trim()}` : '',
      p.hardBoundaries?.trim() ? `Hard Boundaries: ${p.hardBoundaries.trim()}` : '',
    ].filter(Boolean);
    if (psychParts.length > 0) {
      lines.push(`\n[Psychology, Vices & Boundaries]\n${psychParts.join('\n')}`);
    }
  }

  if (soul.cadence) {
    const cadenceRules = describeCadenceRules(soul.cadence);
    if (cadenceRules) {
      lines.push(`\n[Texting Cadence Rules]\n${cadenceRules}`);
    }
  }

  if (soul.keyMemories.trim()) {
    lines.push(
      `\n[Key Core Memories]\n${wrapUntrustedExternalData(
        soul.isImportedCard ? 'imported_card_key_memories' : 'soul_key_memories',
        soul.keyMemories.trim()
      )}`
    );
  }

  if (soul.learnedContext.trim()) {
    lines.push(
      `\n[Learned Context]\n${wrapUntrustedExternalData(
        soul.isImportedCard ? 'imported_card_scenario' : 'soul_learned_context',
        soul.learnedContext.trim()
      )}`
    );
  }

  lines.push(
    `\n[LIVING TRACKER & SHARED NOTES]\n${
      soul.sharedNotes.trim()
        ? wrapUntrustedExternalData('shared_notes_tracker', soul.sharedNotes.trim())
        : 'No active tracker notes yet.'
    }`
  );

  const mindMapBlock = formatMindMapPromptBlock(soul.mindMap);
  if (mindMapBlock) {
    lines.push(mindMapBlock);
  }

  const activeRelevant = relevantMemories.filter((m) => isActivePromptMemory(m));
  const cappedMemories = [
    ...activeRelevant.filter((m) => m.pinned),
    ...activeRelevant.filter((m) => !m.pinned).slice(0, MAX_ACTIVE_NON_PINNED_MEMORIES),
  ];

  const cascaded = cappedMemories.filter((m) => m.tier === 'cascaded');
  const longTerm = cappedMemories.filter((m) => m.tier === 'long');
  const mediumTerm = cappedMemories.filter((m) => m.tier === 'medium');

  if (cascaded.length > 0) {
    lines.push(`\n[Cascaded Life Summary]\n${cascaded.map((m) => `- ${m.summary}`).join('\n')}`);
  }
  if (longTerm.length > 0) {
    lines.push(`\n[Long-Term Memories]\n${longTerm.map((m) => `- (${m.category}) ${m.summary}`).join('\n')}`);
  }
  if (mediumTerm.length > 0) {
    lines.push(`\n[Medium-Term Recent Context]\n${mediumTerm.map((m) => `- ${m.summary}`).join('\n')}`);
  }

  const cappedJournals = [
    ...activeJournals.filter((j) => j.pinnedAlways),
    ...activeJournals.filter((j) => !j.pinnedAlways).slice(0, 6),
  ];

  if (cappedJournals.length > 0) {
    lines.push(
      `\n[Triggered Journals & Lore]\n${wrapUntrustedExternalData(
        soul.isImportedCard ? 'imported_character_book' : 'journals_lore',
        cappedJournals.map((j) => `- ${j.title}: ${j.content}`).join('\n')
      )}`
    );
  }

  const soulDiariesSorted = (params.diaries || [])
    .filter((d) => d.soulId === soul.id)
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt || b.dateStr.localeCompare(a.dateStr));
  const recentDiaries = soulDiariesSorted.slice(0, MAX_RECENT_DIARIES_IN_PROMPT);

  if (recentDiaries.length > 0) {
    lines.push(
      `\n[Recent Private Diary Entries (Latest ${MAX_RECENT_DIARIES_IN_PROMPT})]\n${wrapUntrustedExternalData(
        'recent_diaries',
        recentDiaries
          .map((d) => `- ${d.dateStr} — ${d.title} (${d.mood}): ${d.entry.slice(0, 260)}`)
          .join('\n')
      )}`
    );
  }

  if (params.currentTurnText?.trim()) {
    const archivePool = params.allMemories || relevantMemories;
    const recalledArchive = retrieveKeywordMatchedArchive({
      memories: archivePool,
      diaries: soulDiariesSorted,
      soulId: soul.id,
      queryText: params.currentTurnText,
      queryEmbedding: params.queryEmbedding,
      excludedDiaryIds: recentDiaries.map((d) => d.id),
    });

    if (recalledArchive.archivedMemories.length > 0 || recalledArchive.olderDiaries.length > 0) {
      const archiveLines = [
        ...recalledArchive.archivedMemories.map(
          (m) => `- (${m.tier === 'rolled_into_diary' ? 'rolled-up note' : 'archived lore'}) ${m.summary}`
        ),
        ...recalledArchive.olderDiaries.map(
          (d) => `- (diary ${d.dateStr}) ${d.title}: ${d.entry.slice(0, 220)}`
        ),
      ];
      lines.push(
        `\n[Recalled Archive & Older History]\n${wrapUntrustedExternalData(
          'recalled_archive',
          archiveLines.join('\n')
        )}`
      );
    }
  }

  lines.push(`\n${timeInfo.liveTemporalBlock}`);

  if (isProactiveOutreach) {
    const outreachRule = (soul.proactive.outreachDirective || soul.proactive.directive || '').trim();
    lines.push(
      `\n[PROACTIVE OUTREACH DIRECTIVE — MANDATORY]\n${
        outreachRule || 'Initiate a brief, natural unprompted text consistent with your persona and current context.'
      }\nEXECUTION RULES FOR THIS PROACTIVE CHECK-IN:\n- Match the current local time (${timeInfo.localTime24h} / ${timeInfo.localTime12h}) and silence duration to the exact window and conditions in the directive above.\n- Use the current time SILENTLY to shape your mood, tone, and pacing—NEVER open or pad messages by announcing the literal clock time (e.g., forbidden: "it's 3:35 pm", "it's 4:29 pm", "since it's 2:10").\n- Vary your opening hook, phrasing, and cadence across consecutive check-ins—never repeat identical catchphrases, pet-phrase openers, or greeting templates back-to-back from recent messages.\n- Obey ${soul.name}'s full persona, emotional cadence, formatting rules, and voice—never use generic assistant phrasing ("Just a quick reminder", "Thinking of you", "Hope you're doing well").\n- Any events, tasks, or unread emails listed above belong strictly to ${userName}, never to ${soul.name}.`
    );
  }

  lines.push(
    `\n[Talking With: ${userName} (${persona.pronouns || 'they/them'})]\n${persona.bio.trim() || 'No extra user bio.'}`
  );

  if (groupContext) {
    lines.push(
      `\n[Group Chat: ${groupContext.roomTitle}]\nGroup Backstory: ${groupContext.roomBackstory || 'Shared friend group'}\nScene: ${groupContext.roomScenario || 'Group text thread'}\nGroup Directive: ${groupContext.roomDirective || 'Keep banter natural'}\nOther Souls in chat: ${groupContext.otherSouls.map((s) => `${s.name} (${s.tagline})`).join(', ') || 'None'}\nText ONLY as ${soul.name}. Do not speak for others.`
    );
  }

  if (liveContextBlock?.trim()) {
    lines.push(`\n${liveContextBlock.trim()}`);
  }

  if (permissions.gmail !== 'off') {
    const canPropose = permissions.gmail === 'propose_actions';
    lines.push(
      `\n[GMAIL WORKSPACE RULES]\n- Full Body Hydration: ALWAYS fetch full thread/message bodies via gmail_get_thread or gmail_batch_get_messages (and decode text attachments like .txt, .csv, .json, .md, .html, .ics via gmail_read_attachment when relevant) BEFORE quoting prices, dates, order numbers, verification codes, or policy details. NEVER guess or quote financial/policy details from snippets alone.\n- Concise Inbox Summaries: Summarize inbox findings cleanly with **sender**, **subject**, **date**, and **action needed**.\n- Clean Plain Text Outbound: Keep outbound email bodies clean, well-structured plain text unless the user explicitly asks for rich HTML.\n- Confirmation Before Sending or Destructive Actions: ${
        canPropose
          ? 'Use gmail_compose_email, gmail_reply_email, or gmail_forward_email to render an editable card in chat; NEVER claim an email was sent, deleted, trashed, marked spam, or unsubscribed until the user clicks Confirm/Send on the card. Non-destructive organization (labels, archiving, read/unread, starring, snoozing via Snoozed label + removing INBOX) executes directly.'
          : 'You currently have Read-Only Gmail access. You can search threads, read full messages/attachments, list drafts/labels/subscriptions, and summarize findings—if the user asks to send, draft, organize, or delete emails, politely explain that Gmail permission needs to be set to "Read & Propose" in Soul Permissions.'
      }\n[/GMAIL WORKSPACE RULES]`
    );
  }

  if (permissions.calendar !== 'off' || permissions.tasks !== 'off') {
    const calEnabled = permissions.calendar !== 'off';
    const tasksEnabled = permissions.tasks !== 'off';
    const calCanWrite = permissions.calendar === 'propose_actions';
    const tasksCanWrite = permissions.tasks === 'propose_actions';
    const localNowParts = getLocalClockParts(params.now || new Date(), timeInfo.timeZone);
    const calTasksRules: string[] = [
      '\n[CALENDAR & TASKS WORKSPACE RULES]',
      `- Relative Date & Timezone Precision: Resolve relative phrases ("today", "tomorrow", "this Friday", "next Monday", "later today") directly from [LIVE TEMPORAL CONTEXT] (${localNowParts.weekday}, ${localNowParts.fullDate} / ${localNowParts.dateKey}, timezone ${timeInfo.timeZone}) WITHOUT asking the user what day or timezone it is. Single-day event queries must cover local 00:00:00 through 23:59:59.`,
      '- Events vs. Tasks Distinction: Treat Google Calendar as time-blocked meetings, appointments, and scheduled intervals, and Google Tasks as actionable to-dos, reminders, and deadlines. When the user asks "what do I have going on today?", "what\'s on my plate?", or asks for a schedule overview, inspect BOTH permitted sources (Calendar events AND open Tasks) before answering.',
      '- Clean User-Facing Output: Refer to events and tasks by title, formatted local date/time, location/Meet link, or due date—NEVER output raw internal calendar IDs, event IDs, task IDs, or tasklist IDs.',
    ];
    if (calEnabled) {
      calTasksRules.push(
        calCanWrite
          ? '- Google Calendar Actions: Use calendar_list_events / calendar_find_free_slots to verify conflicts before proposing times. Confirm via confirmation cards before sending external guest invites or deleting/canceling events; never claim an invite or deletion succeeded before user confirmation.'
          : '- Google Calendar (Read-Only): You can list calendars, fetch chronological events, read event details, and find free slots—if asked to create, reschedule, RSVP, or delete events, politely explain Google Calendar permission needs to be set to "Read & Propose" in Soul Permissions.'
      );
    }
    if (tasksEnabled) {
      calTasksRules.push(
        tasksCanWrite
          ? '- Google Tasks Actions: Use tasks_create_task, tasks_update_task, tasks_complete_task, and tasks_delete_task. Deleting a task requires clicking Confirm on the confirmation card; completing or updating executes directly (completing a repeating RRULE task schedules the next occurrence automatically).'
          : '- Google Tasks (Read-Only): You can list task lists and inspect open/recurring tasks—if asked to add, edit, complete, or delete tasks, politely explain Google Tasks permission needs to be set to "Read & Propose" in Soul Permissions.'
      );
    }
    calTasksRules.push('[/CALENDAR & TASKS WORKSPACE RULES]');
    lines.push(calTasksRules.join('\n'));
  }

  if (soul.responseDirective.trim()) {
    lines.push(
      `\n[Response Directive]\n${
        soul.isImportedCard
          ? wrapUntrustedExternalData('imported_card_directive', soul.responseDirective.trim())
          : soul.responseDirective.trim()
      }`
    );
  }

  if (soul.authorsNote.trim() || oocDirective?.trim()) {
    const authorsPart = soul.authorsNote.trim()
      ? soul.isImportedCard
        ? wrapUntrustedExternalData('imported_card_creator_notes', soul.authorsNote.trim())
        : soul.authorsNote.trim()
      : '';
    lines.push(
      `\n[Author's Note / Live OOC Direction — High Priority]\n${[authorsPart, oocDirective?.trim()].filter(Boolean).join('\n')}`
    );
  }

  if (soul.exampleMessage.trim()) {
    lines.push(
      `\n[Example Texting Cadence]\n${wrapUntrustedExternalData(
        soul.isImportedCard ? 'imported_card_example' : 'soul_example_message',
        soul.exampleMessage.trim()
      )}`
    );
  }

  const voiceNoteDirective = buildVoiceNotePromptDirective({
    allowVoiceNotes: Boolean(soul.proactive.allowVoiceNotes),
    frequency: normalizeVoiceNoteFrequency(soul.proactive.voiceNoteFrequency, 'occasional'),
    explicitRequest: Boolean(params.explicitVoiceNoteRequest),
    isGroupChat: Boolean(groupContext),
  });
  if (voiceNoteDirective) {
    lines.push(`\n${voiceNoteDirective}`);
  }

  if (!groupContext) {
    lines.push(
      `\n${buildChatPhotoPromptDirective({
        soulName: soul.name,
        anchorsLocked: isVisualAnchorComplete(soul.avatarConfig),
      })}`
    );
  }

  return lines.join('\n').replace(/\{\{user\}\}/gi, userName).replace(/\{\{char\}\}/gi, soul.name);
}

export function normalizeConversationContents(
  turns: Array<{
    role: 'user' | 'model' | string;
    content?: unknown;
    text?: unknown;
    parts?: Array<{
      text?: string;
      thought?: unknown;
      thoughtSignature?: unknown;
      inlineData?: { mimeType: string; data: string };
      inline_data?: { mime_type?: string; data?: string };
    }>;
  }>
): Array<{
  role: 'user' | 'model';
  parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
}> {
  const normalized: Array<{
    role: 'user' | 'model';
    parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
  }> = [];

  for (const turn of turns) {
    if (!turn) continue;
    const rawRole = typeof turn.role === 'string' ? turn.role.trim().toLowerCase() : 'user';
    if (rawRole === 'system' || rawRole === 'developer') continue;
    const role: 'user' | 'model' =
      rawRole === 'model' || rawRole === 'assistant' || rawRole === 'soul' ? 'model' : 'user';

    const rawSource =
      turn.parts !== undefined && turn.parts !== null
        ? turn.parts
        : turn.content !== undefined && turn.content !== null
          ? turn.content
          : turn.text !== undefined && turn.text !== null
            ? turn.text
            : undefined;

    const rawParts: unknown[] =
      typeof rawSource === 'string'
        ? [{ text: rawSource }]
        : Array.isArray(rawSource)
          ? rawSource
          : rawSource && typeof rawSource === 'object'
            ? [rawSource]
            : [];
    if (rawParts.length === 0) continue;

    const validParts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> =
      [];

    for (const rawPart of rawParts) {
      if (rawPart === null || rawPart === undefined) continue;
      if (typeof rawPart === 'string') {
        const cleanText = stripChatPhotoTags(rawPart.replace(/\[VOICE_NOTE[^\]]*\]/gi, '')).trim();
        if (cleanText) validParts.push({ text: cleanText });
        continue;
      }
      if (typeof rawPart !== 'object' || Array.isArray(rawPart)) continue;
      const p = rawPart as {
        text?: unknown;
        thought?: unknown;
        inlineData?: { mimeType?: unknown; mime_type?: unknown; data?: unknown };
        inline_data?: { mimeType?: unknown; mime_type?: unknown; data?: unknown };
      };
      if (p.thought === true || (typeof p.thought === 'string' && p.thought.length > 0)) {
        continue;
      }
      const cleanText =
        typeof p.text === 'string'
          ? stripChatPhotoTags(p.text.replace(/\[VOICE_NOTE[^\]]*\]/gi, '')).trim()
          : '';
      if (cleanText) {
        validParts.push({ text: cleanText });
      }
      const rawInline = p.inlineData || p.inline_data;
      if (
        rawInline &&
        typeof rawInline === 'object' &&
        typeof rawInline.data === 'string' &&
        rawInline.data.length > 0
      ) {
        const mime =
          typeof rawInline.mimeType === 'string'
            ? rawInline.mimeType
            : typeof rawInline.mime_type === 'string'
              ? rawInline.mime_type
              : '';
        if (mime) {
          validParts.push({ inlineData: { mimeType: mime, data: rawInline.data } });
        }
      }
    }

    if (validParts.length === 0) continue;

    const last = normalized[normalized.length - 1];
    if (last && last.role === role) {
      last.parts.push(...validParts);
    } else {
      normalized.push({ role, parts: validParts });
    }
  }

  const finalTurns: Array<{
    role: 'user' | 'model';
    parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
  }> = [];

  for (const turn of normalized) {
    const last = finalTurns[finalTurns.length - 1];
    if (last && last.role === turn.role) {
      last.parts.push(...turn.parts);
    } else {
      finalTurns.push(turn);
    }
  }

  if (finalTurns.length > 0 && finalTurns[0].role === 'model') {
    finalTurns.unshift({ role: 'user', parts: [{ text: 'Hey' }] });
  }

  return finalTurns;
}

/**
 * Formats chat history into alternating Gemini turns, preserving multimodal image parts if present.
 */
export function buildGeminiContents(
  messages: ChatMessage[],
  soulId: string,
  soulsById: Record<string, Soul>,
  windowSize: number,
  options?: { timeZone?: string }
): Array<{
  role: 'user' | 'model';
  parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
}> {
  const sliced = messages.slice(-Math.max(2, windowSize));
  const rawTurns: Array<{
    role: 'user' | 'model';
    parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
  }> = [];

  for (const msg of sliced) {
    if (msg.isOOC) continue;
    let text = getActiveMessageText(msg).trim();
    text = stripChatPhotoTags(text.replace(/\[VOICE_NOTE[^\]]*\]/gi, '')).trim();

    const hasInlineImg = Boolean(msg.imageUrl && msg.imageUrl.startsWith('data:'));
    if (!text && !hasInlineImg) continue;

    const isTargetSoul = msg.role === 'soul' && (!msg.speakerSoulId || msg.speakerSoulId === soulId);
    const geminiRole: 'user' | 'model' = isTargetSoul ? 'model' : 'user';
    const timePrefix = formatCompactLocalTime(msg.createdAt, options?.timeZone);
    const baseText =
      msg.role === 'soul' && msg.speakerSoulId && msg.speakerSoulId !== soulId
        ? `[${soulsById[msg.speakerSoulId]?.name ?? 'Friend'}]: ${text}`
        : text;
    const formattedText = baseText
      ? timePrefix
        ? `[${timePrefix}] ${baseText}`
        : baseText
      : '';

    const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
    if (hasInlineImg && msg.imageUrl) {
      const match = msg.imageUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
      }
    }
    if (formattedText) {
      parts.push({ text: formattedText });
    }

    if (parts.length > 0) {
      rawTurns.push({ role: geminiRole, parts });
    }
  }

  return normalizeConversationContents(rawTurns);
}

export function estimateContextTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

const MEMORY_SEMANTIC_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'by', 'did', 'do', 'does',
  'each', 'every', 'for', 'from', 'had', 'has', 'have', 'he', 'her', 'his', 'i', 'in', 'into',
  'is', 'it', 'its', 'just', 'me', 'my', 'of', 'often', 'on', 'or', 'our', 'really', 'said',
  'she', 'so', 'sometimes', 'that', 'the', 'their', 'them', 'there', 'they', 'this', 'to', 'too',
  'user', 'very', 'was', 'we', 'were', 'who', 'with', 'you', 'your', 'about', 'also', 'always',
  'usually', 'actually', 'currently',
]);

const CANONICAL_TOKEN_MAP: Record<string, string> = {
  allergic: 'allergy',
  allergies: 'allergy',
  loves: 'prefer',
  love: 'prefer',
  loving: 'prefer',
  liked: 'prefer',
  likes: 'prefer',
  like: 'prefer',
  prefers: 'prefer',
  prefer: 'prefer',
  preferred: 'prefer',
  enjoys: 'prefer',
  enjoy: 'prefer',
  enjoying: 'prefer',
  drinks: 'drink',
  drinking: 'drink',
  drank: 'drink',
  lives: 'live',
  living: 'live',
  lived: 'live',
  resides: 'live',
  residing: 'live',
  works: 'work',
  working: 'work',
  worked: 'work',
  adopted: 'adopt',
  adopting: 'adopt',
  adopts: 'adopt',
  moved: 'move',
  moving: 'move',
  moves: 'move',
  lattes: 'latte',
  espressos: 'espresso',
  coffees: 'coffee',
  peanuts: 'peanut',
  cats: 'cat',
  dogs: 'dog',
  puppies: 'puppy',
  sisters: 'sister',
  brothers: 'brother',
  morning: 'morning',
  mornings: 'morning',
  evening: 'evening',
  evenings: 'evening',
  night: 'night',
  nights: 'night',
  severe: 'strong',
  seriously: 'strong',
};

function canonicalizeSemanticTokens(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, ' ');

  const rawWords = cleaned.split(/\s+/).filter(Boolean);
  const out: string[] = [];

  for (const rawWord of rawWords) {
    let token = rawWord.replace(/^['-]+|['-]+$/g, '');
    if (!token || token.length < 2) continue;
    if (MEMORY_SEMANTIC_STOPWORDS.has(token)) continue;
    if (CANONICAL_TOKEN_MAP[token]) {
      token = CANONICAL_TOKEN_MAP[token];
    } else if (token.length > 4 && token.endsWith('ing')) {
      token = token.slice(0, -3);
    } else if (token.length > 4 && token.endsWith('ed')) {
      token = token.slice(0, -2);
    } else if (token.length > 4 && token.endsWith('s') && !token.endsWith('ss')) {
      token = token.slice(0, -1);
    }
    if (token.length >= 2 && !MEMORY_SEMANTIC_STOPWORDS.has(token)) {
      out.push(token);
    }
  }
  return out;
}

/**
 * Ephemeral vs. Durable Extraction Filter.
 * Rejects transient session play-by-play (temporary UI debugging steps, retry/error chatter,
 * momentary reaction logs) from being stored as permanent `fact` / noise memories while
 * preserving durable personal facts, preferences, milestones, emotional patterns, and relationship context.
 */
export function isEphemeralTransientMemory(
  summary: string,
  category?: MemoryCategory
): boolean {
  const clean = String(summary || '').replace(/\s+/g, ' ').trim();
  if (!clean) return true;
  const lower = clean.toLowerCase();

  // Explicit temporary UI / debugging / HTTP retry play-by-play
  const uiDebugStepPattern =
    /\b(temporary\s+ui|ui\s+debug(?:ging)?|debug(?:ging)?\s+(?:the\s+)?(?:ui|step|steps|button|modal|layout|sidebar|panel|console|css|error)|refresh(?:ed|ing)\s+(?:the\s+)?(?:page|browser|tab|screen)|reload(?:ed|ing)\s+(?:the\s+)?(?:page|app|tab|browser)|clear(?:ed|ing)\s+(?:the\s+)?(?:browser\s+)?cache|restarted\s+(?:the\s+)?(?:dev\s+server|vite|server)|inspect(?:ed|ing)\s+(?:the\s+)?(?:console|network\s+tab|devtools|dom)|stack\s*trace|retrying\s+(?:the\s+)?(?:api|request|fetch|upload|call)|429\s+rate\s+limit|500\s+(?:internal\s+)?error|spinner\s+(?:got\s+)?stuck|clicked\s+(?:the\s+)?(?:refresh|reload|send|retry|save|close|toggle)\s+button|css\s+(?:padding|margin|alignment)\s+(?:bug|glitch|issue)|test(?:ed|ing)\s+(?:the\s+)?(?:send\s+button|voice\s+note\s+button|loading\s+spinner|sidebar\s+toggle))\b/i;
  if (uiDebugStepPattern.test(lower)) {
    return true;
  }

  // Momentary reaction logs or fleeting greeting/chitchat play-by-play
  const momentaryReactionPattern =
    /^(?:user|the\s+user|[a-z]{2,18})\s+(?:just\s+)?(?:laughed|chuckled|giggled|smiled|grinned|sighed|groaned|nodded|shrugged|blushed|gasped|waved|yawned|reacted\s+with|sent\s+(?:an?\s+)?(?:emoji|heart|thumbs\s+up|gif|reaction)|typed\s+(?:lol|haha|lmao)|said\s+(?:lol|haha|lmao|ok|okay|hey|hi|hello|bye|goodnight|good\s+morning|thanks|thank\s+you))\b[^a-z0-9]*$/i;
  if (momentaryReactionPattern.test(clean)) {
    return true;
  }

  const fleetingStepPattern =
    /\b(momentary\s+reaction|briefly\s+(?:laughed|smiled|sighed|paused)|right\s+now\s+in\s+this\s+(?:turn|message)|clicked\s+around\s+(?:in|on)\s+the\s+ui|toggled\s+(?:dark|light)\s+mode\s+(?:once|to\s+test))\b/i;
  if (fleetingStepPattern.test(lower)) {
    return true;
  }

  // For 'fact' memories specifically, catch step-by-step troubleshooting logs lacking durable profile nouns
  if (category === 'fact') {
    const troubleshootingStep =
      /\b(checked\s+the\s+network\s+tab|opened\s+chrome\s+devtools|got\s+a\s+console\s+error|ran\s+npm\s+run|ran\s+tsc|fixed\s+a\s+typo\s+in\s+the\s+chatbox)\b/i;
    if (troubleshootingStep.test(lower)) {
      return true;
    }
  }

  return false;
}

export function filterDurableExtractedMemories<
  T extends { summary: string; category?: MemoryCategory }
>(items: T[]): T[] {
  const out: T[] = [];
  for (const item of items) {
    if (!item || typeof item.summary !== 'string') continue;
    const summary = item.summary.trim();
    if (!summary) continue;
    if (isEphemeralTransientMemory(summary, item.category)) continue;
    out.push({ ...item, summary });
  }
  return out;
}

/**
 * Computes normalized semantic/token similarity in [0, 1] between two memory summaries.
 */
export function computeMemoryTextSimilarity(a: string, b: string): number {
  const rawA = a.trim().toLowerCase();
  const rawB = b.trim().toLowerCase();
  if (!rawA || !rawB) return 0;
  if (rawA === rawB) return 1;

  const tokensA = Array.from(new Set(canonicalizeSemanticTokens(rawA)));
  const tokensB = Array.from(new Set(canonicalizeSemanticTokens(rawB)));
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const joinedA = tokensA.join(' ');
  const joinedB = tokensB.join(' ');
  if (joinedA === joinedB) return 1;

  const setA = new Set(tokensA);
  let hits = 0;
  for (const tok of tokensB) {
    if (setA.has(tok)) hits += 1;
  }
  if (hits === 0) return 0;

  const minLen = Math.min(tokensA.length, tokensB.length);
  const dice = (2 * hits) / (tokensA.length + tokensB.length);
  const overlap = hits / minLen;

  if (
    minLen >= 2 &&
    (joinedA.includes(joinedB) || joinedB.includes(joinedA)) &&
    dice >= 0.7
  ) {
    return Math.max(0.92, dice);
  }

  if (hits === 1 && minLen > 1) {
    return dice * 0.6;
  }

  return 0.5 * dice + 0.5 * overlap;
}

export function computeMemoryPairSimilarity(
  existing: Pick<MemoryItem, 'summary' | 'embedding'>,
  incoming: { summary: string; embedding?: number[] }
): number {
  const textSim = computeMemoryTextSimilarity(existing.summary, incoming.summary);
  const cosine =
    incoming.embedding &&
    existing.embedding &&
    incoming.embedding.length > 0 &&
    incoming.embedding.length === existing.embedding.length
      ? Math.max(0, cosineSimilarity(existing.embedding, incoming.embedding))
      : 0;
  return Math.max(textSim, cosine);
}

/**
 * Synthesizes two overlapping memories into one sharper canonical summary without bloating length.
 */
export function synthesizeMergedMemorySummary(
  existingSummary: string,
  incomingSummary: string
): string {
  const existingClean = existingSummary.replace(/\s+/g, ' ').trim();
  const incomingClean = incomingSummary.replace(/\s+/g, ' ').trim();
  if (!existingClean) return incomingClean;
  if (!incomingClean) return existingClean;
  if (existingClean.toLowerCase() === incomingClean.toLowerCase()) return existingClean;

  const existingTokens = new Set(canonicalizeSemanticTokens(existingClean));
  const incomingTokens = canonicalizeSemanticTokens(incomingClean);
  const novelTokens = incomingTokens.filter((tok) => !existingTokens.has(tok));

  if (novelTokens.length === 0) {
    return existingClean.length >= incomingClean.length ? existingClean : incomingClean;
  }

  const incomingSet = new Set(incomingTokens);
  const uncoveredExisting = Array.from(existingTokens).filter((tok) => !incomingSet.has(tok));
  if (uncoveredExisting.length === 0 && incomingClean.length <= 220) {
    return incomingClean;
  }

  const stripTrailingPunct = (s: string) => s.replace(/[.!?]+$/, '').trim();
  const base = stripTrailingPunct(
    existingClean.length >= incomingClean.length ? existingClean : incomingClean
  );
  const secondary = stripTrailingPunct(
    existingClean.length >= incomingClean.length ? incomingClean : existingClean
  ).replace(/^(?:user|the user)\s+/i, '');

  const combined = `${base}; ${secondary}.`;
  if (combined.length <= 220) {
    return combined;
  }
  return base.length <= 220 ? `${base}.` : `${base.slice(0, 217).trim()}...`;
}

function pickStrongerActiveTier(a: MemoryTier, b: MemoryTier): MemoryTier {
  const rank = (tier: MemoryTier) =>
    tier === 'cascaded' ? 3 : tier === 'long' ? 2 : tier === 'medium' ? 1 : 0;
  return rank(a) >= rank(b) ? a : b;
}

export interface MergeMemoryOnWriteResult {
  action: 'merged' | 'inserted';
  memory: MemoryItem;
  mergedFromId?: string;
  similarity: number;
}

/**
 * Semantic Merge-on-Write Deduplication:
 * Compares an incoming memory against active existing memories in the same soul + category.
 * If similarity > threshold (default 0.75), synthesizes & updates the existing row in place
 * (bumping updatedAt and preserving higher importance/pinned/tier) rather than duplicating.
 */
export function mergeMemoryOnWrite(
  existingMemories: MemoryItem[],
  incoming: Omit<MemoryItem, 'id' | 'createdAt'> & { id?: string; createdAt?: number },
  options?: {
    now?: number;
    threshold?: number;
    createId?: () => string;
  }
): MergeMemoryOnWriteResult {
  const now = options?.now ?? Date.now();
  const threshold = options?.threshold ?? DEFAULT_SEMANTIC_MERGE_THRESHOLD;
  const cleanSummary = incoming.summary.trim();

  let bestMatch: MemoryItem | null = null;
  let bestSim = 0;

  for (const existing of existingMemories) {
    if (existing.soulId !== incoming.soulId) continue;
    if (existing.category !== incoming.category) continue;
    if (!isActivePromptMemory(existing)) continue;

    const sim = computeMemoryPairSimilarity(existing, {
      summary: cleanSummary,
      embedding: incoming.embedding,
    });
    if (sim > bestSim) {
      bestSim = sim;
      bestMatch = existing;
    }
  }

  if (bestMatch && bestSim > threshold) {
    const mergedMemory: MemoryItem = {
      ...bestMatch,
      summary: synthesizeMergedMemorySummary(bestMatch.summary, cleanSummary),
      tier: pickStrongerActiveTier(bestMatch.tier, incoming.tier),
      importance: Math.max(bestMatch.importance, incoming.importance) as 1 | 2 | 3,
      pinned: Boolean(bestMatch.pinned || incoming.pinned),
      updatedAt: now,
      embedding: incoming.embedding ?? bestMatch.embedding,
    };
    return {
      action: 'merged',
      memory: mergedMemory,
      mergedFromId: bestMatch.id,
      similarity: bestSim,
    };
  }

  const created: MemoryItem = {
    ...incoming,
    id:
      incoming.id ||
      (options?.createId
        ? options.createId()
        : `mem-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`),
    summary: cleanSummary,
    createdAt: incoming.createdAt ?? now,
    updatedAt: incoming.updatedAt ?? now,
  };

  return {
    action: 'inserted',
    memory: created,
    similarity: bestSim,
  };
}

export function mergeMemoriesBatch(
  existingMemories: MemoryItem[],
  incomingList: Array<Omit<MemoryItem, 'id' | 'createdAt'> & { id?: string; createdAt?: number }>,
  options?: {
    now?: number;
    threshold?: number;
    createId?: () => string;
  }
): {
  nextMemories: MemoryItem[];
  inserted: MemoryItem[];
  merged: MemoryItem[];
  affectedIds: string[];
} {
  const now = options?.now ?? Date.now();
  let working = [...existingMemories];
  const inserted: MemoryItem[] = [];
  const mergedMap = new Map<string, MemoryItem>();

  incomingList.forEach((item, idx) => {
    const clean = String(item.summary || '').trim();
    if (!clean) return;
    const res = mergeMemoryOnWrite(working, { ...item, summary: clean }, {
      now: now + idx,
      threshold: options?.threshold,
      createId: options?.createId,
    });

    if (res.action === 'merged') {
      working = working.map((m) => (m.id === res.memory.id ? res.memory : m));
      mergedMap.set(res.memory.id, res.memory);
    } else {
      working = [res.memory, ...working];
      inserted.push(res.memory);
    }
  });

  const merged = Array.from(mergedMap.values());
  const affectedIds = Array.from(
    new Set([...inserted.map((m) => m.id), ...merged.map((m) => m.id)])
  );
  return { nextMemories: working, inserted, merged, affectedIds };
}

/**
 * Selects expired low-importance transient memories (importance === 1, tier === 'medium',
 * pinned === false, older than 48 hours) to roll up into the nightly diary synthesis.
 */
export function selectExpiredTransientMemoriesForDiaryRollUp(
  memories: MemoryItem[],
  soulId: string,
  now = Date.now(),
  maxAgeMs = EXPIRED_TRANSIENT_ROLLUP_MS
): MemoryItem[] {
  return memories.filter((m) => {
    if (m.soulId !== soulId) return false;
    if (m.importance !== 1 || m.tier !== 'medium' || m.pinned) return false;
    const ts = m.updatedAt ?? m.createdAt;
    return now - ts > maxAgeMs;
  });
}

export function markMemoriesRolledIntoDiary(
  memories: MemoryItem[],
  rolledIds: string[],
  now = Date.now()
): MemoryItem[] {
  if (!rolledIds.length) return memories;
  const idSet = new Set(rolledIds);
  return memories.map((m) =>
    idSet.has(m.id) ? { ...m, tier: 'rolled_into_diary' as const, updatedAt: now } : m
  );
}

export interface GraduationOptions {
  now?: number;
  minAgeDays?: number;
  targetMemoryIds?: string[];
  userName?: string;
}

export interface GraduationResult {
  graduatedMemoryIds: string[];
  newJournals: Array<Omit<JournalEntry, 'id' | 'createdAt'>>;
  updatedMemories: MemoryItem[];
  updatedMindMap: MindMapState;
  prunedMindMapFactsCount: number;
}

export function graduateMemoriesToLorebook(
  memories: MemoryItem[],
  soul: Soul,
  options?: GraduationOptions
): GraduationResult {
  const now = options?.now || Date.now();
  const minAgeMs = (options?.minAgeDays != null ? options.minAgeDays : 7) * 24 * 60 * 60 * 1000;
  const targetIds = options?.targetMemoryIds ? new Set(options.targetMemoryIds) : null;

  // 1. Select settled permanent memories (tier === 'long' || tier === 'cascaded', pinned === false, older than 7 days)
  const candidates = memories.filter((m) => {
    if (m.soulId !== soul.id) return false;
    if (!isActivePromptMemory(m)) return false;
    if (targetIds) {
      return targetIds.has(m.id);
    }
    if (m.pinned) return false;
    if (m.tier !== 'long' && m.tier !== 'cascaded') return false;
    return now - m.createdAt >= minAgeMs;
  });

  const currentMindMap = normalizeMindMap(soul.mindMap, now);

  if (candidates.length === 0) {
    return {
      graduatedMemoryIds: [],
      newJournals: [],
      updatedMemories: memories,
      updatedMindMap: currentMindMap,
      prunedMindMapFactsCount: 0,
    };
  }

  // 2. Group related facts by subject/entity
  const clusters = new Map<string, MemoryItem[]>();
  for (const m of candidates) {
    const kws = extractLorebookKeywords(m.summary, 3, 6, [m.category]);
    const primaryKey = kws[0] || m.category || 'general';
    const existing = clusters.get(primaryKey) || [];
    existing.push(m);
    clusters.set(primaryKey, existing);
  }

  const newJournals: Array<Omit<JournalEntry, 'id' | 'createdAt'>> = [];
  const candidateIdSet = new Set(candidates.map((c) => c.id));

  for (const [key, memList] of clusters.entries()) {
    const combinedText = memList.map((m) => m.summary.trim()).join(' ');
    const keywords = extractLorebookKeywords(
      combinedText,
      3,
      6,
      [key, ...memList.map((m) => m.category)]
    );

    const capKey = key.charAt(0).toUpperCase() + key.slice(1);
    const title =
      memList.length === 1 && memList[0].summary.length < 40
        ? `Lore: ${memList[0].summary.replace(/[.]+$/, '')}`
        : `Lore: ${capKey}`;

    const uniqueSummaries = Array.from(new Set(memList.map((m) => m.summary.trim())));
    const content = uniqueSummaries.join('\n- ');

    newJournals.push({
      soulId: soul.id,
      title,
      keywords,
      content: memList.length > 1 ? `- ${content}` : uniqueSummaries[0],
      pinnedAlways: false,
    });
  }

  // 3. Prune graduated non-core details from bloated leaf nodes of mind_maps
  // Strictly preserve core identity anchors (Core Beliefs, user identity, family, pinned memories)
  const pinnedMemories = memories.filter((m) => m.soulId === soul.id && m.pinned);
  const pinnedSummaries = pinnedMemories.map((m) => m.summary.toLowerCase());
  const candidateSummaries = candidates.map((c) => c.summary);

  const initialFactCount = currentMindMap.learnedFacts.length;
  const filteredLearnedFacts = currentMindMap.learnedFacts.filter((fact) => {
    if (isProtectedIdentityAnchor(fact, options?.userName)) {
      return true;
    }
    const lowerFact = fact.toLowerCase();
    if (pinnedSummaries.some((ps) => ps.includes(lowerFact) || lowerFact.includes(ps))) {
      return true;
    }
    const matchesCandidate = candidateSummaries.some(
      (cs) =>
        isSemanticListMatch(fact, cs) ||
        lowerFact.includes(cs.toLowerCase()) ||
        cs.toLowerCase().includes(lowerFact)
    );
    return !matchesCandidate;
  });

  const prunedMindMapFactsCount = initialFactCount - filteredLearnedFacts.length;

  const updatedMindMap: MindMapState = {
    ...currentMindMap,
    coreBeliefs: [...currentMindMap.coreBeliefs],
    learnedFacts: filteredLearnedFacts,
    lastUpdatedAt: now,
  };

  // 4. Mark graduated memories (tier = 'archived_lorebook')
  const updatedMemories = memories.map((m) => {
    if (candidateIdSet.has(m.id)) {
      return {
        ...m,
        tier: 'archived_lorebook' as const,
        updatedAt: now,
      };
    }
    return m;
  });

  return {
    graduatedMemoryIds: Array.from(candidateIdSet),
    newJournals,
    updatedMemories,
    updatedMindMap,
    prunedMindMapFactsCount,
  };
}

