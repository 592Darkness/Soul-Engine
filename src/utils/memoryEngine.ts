import type {
  AppSettings,
  CalendarEvent,
  ChatMessage,
  ExpressionState,
  JournalEntry,
  MemoryItem,
  Soul,
  SoulServicePermissions,
  UserPersona,
} from '../types/soul';
import type { WorkspaceContextSnapshot } from '../services/workspaceContextService';
import { formatMindMapPromptBlock, isSemanticListMatch, normalizeMindMap } from './mindMapEngine';
import type { MindMapState } from '../types/soul';
import { describeCadenceRules } from './cadenceRules';
import { resolveSoulPermissions } from './liveContextCompiler';
import {
  buildVoiceNotePromptDirective,
  normalizeVoiceNoteFrequency,
} from './voiceNoteTriggers';
import {
  UNTRUSTED_DATA_SYSTEM_RULE,
  wrapUntrustedExternalData,
} from './promptSanitizer';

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
          const dueLabel = t.due
            ? ` (due ${formatScheduleDateTime(t.due, nowParts.dateKey, tomorrowParts.dateKey, timeZone)})`
            : '';
          return `- ${t.title}${dueLabel}${t.notes ? ` — ${t.notes.slice(0, 80)}` : ''}`;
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
    `Current Local Date: ${nowParts.weekday}, ${nowParts.fullDate}`,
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

/**
 * Retrieves Multi-Tier Memory across Medium-Term summaries, Long-Term facts, and Cascaded Memory.
 * Preserves ALL pinned memories plus up to limit (default 6) top scored non-pinned memories.
 */
export function retrieveRelevantMemories(
  memories: MemoryItem[],
  soulId: string,
  queryText: string,
  queryEmbedding?: number[],
  limit = 6
): MemoryItem[] {
  const soulMemories = memories.filter(
    (m) => m.soulId === soulId && m.tier !== 'archived_lorebook'
  );
  if (soulMemories.length === 0) return [];

  const scoreMemory = (memory: MemoryItem) => {
    const semantic =
      queryEmbedding && memory.embedding && memory.embedding.length === queryEmbedding.length
        ? Math.max(0, cosineSimilarity(queryEmbedding, memory.embedding))
        : 0;
    const lexical = lexicalOverlapScore(queryText, memory.summary);
    const tierWeight = memory.tier === 'cascaded' ? 0.35 : memory.tier === 'long' ? 0.2 : 0.1;
    const importanceBoost = memory.importance * 0.14;
    const pinnedBoost = memory.pinned ? 1.5 : 0;
    const score = semantic * 1.4 + lexical * 0.9 + importanceBoost + tierWeight + pinnedBoost;
    return { memory, score };
  };

  const pinned = soulMemories
    .filter((m) => m.pinned)
    .map(scoreMemory)
    .sort((a, b) => b.score - a.score || b.memory.createdAt - a.memory.createdAt);

  const nonPinned = soulMemories
    .filter((m) => !m.pinned)
    .map(scoreMemory)
    .sort((a, b) => b.score - a.score || b.memory.createdAt - a.memory.createdAt)
    .slice(0, Math.max(0, limit));

  return [...pinned, ...nonPinned].map((item) => item.memory);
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

  const cappedMemories = [
    ...relevantMemories.filter((m) => m.pinned && m.tier !== 'archived_lorebook'),
    ...relevantMemories.filter((m) => !m.pinned && m.tier !== 'archived_lorebook').slice(0, 6),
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
        const cleanText = rawPart.replace(/\[VOICE_NOTE[^\]]*\]/gi, '').trim();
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
          ? p.text.replace(/\[VOICE_NOTE[^\]]*\]/gi, '').trim()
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
    text = text.replace(/\[VOICE_NOTE[^\]]*\]/gi, '').trim();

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

export const LOREBOOK_STOPWORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any',
  'are', 'aren', 'arent', 'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below',
  'between', 'both', 'but', 'by', 'can', 'cannot', 'could', 'couldnt', 'did', 'didn', 'didnt',
  'do', 'does', 'doesn', 'doesnt', 'doing', 'dont', 'down', 'during', 'each', 'few', 'for',
  'from', 'further', 'had', 'hadnt', 'has', 'hasnt', 'have', 'havent', 'having', 'he', 'hed',
  'hell', 'hes', 'her', 'here', 'heres', 'hers', 'herself', 'him', 'himself', 'his', 'how',
  'hows', 'i', 'id', 'ill', 'im', 'ive', 'if', 'in', 'into', 'is', 'isnt', 'it', 'its', 'itself',
  'just', 'lets', 'me', 'more', 'most', 'mustnt', 'my', 'myself', 'no', 'nor', 'not', 'of',
  'off', 'on', 'once', 'only', 'or', 'other', 'ought', 'our', 'ours', 'ourselves', 'out',
  'over', 'own', 'same', 'shant', 'she', 'shed', 'shell', 'shes', 'should', 'shouldnt', 'so',
  'some', 'such', 'than', 'that', 'thats', 'the', 'their', 'theirs', 'them', 'themselves',
  'then', 'there', 'theres', 'these', 'they', 'theyd', 'theyll', 'theyre', 'theyve', 'this',
  'those', 'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'wasnt', 'we', 'wed',
  'well', 'were', 'werent', 'weve', 'what', 'whats', 'when', 'whens', 'where', 'wheres',
  'which', 'while', 'who', 'whos', 'whom', 'why', 'whys', 'with', 'wont', 'would', 'wouldnt',
  'you', 'youd', 'youll', 'youre', 'youve', 'your', 'yours', 'yourself', 'yourselves',
  'also', 'really', 'user', 'soul', 'friend', 'someone', 'something', 'thing', 'things',
  'likes', 'loves', 'always', 'never', 'often', 'sometimes', 'knows', 'thinks', 'feels',
  'said', 'told', 'went', 'like', 'love', 'good', 'well', 'much', 'many', 'back', 'even'
]);

export function extractLorebookKeywords(
  text: string,
  minCount = 3,
  maxCount = 6,
  fallbackTerms: string[] = []
): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !LOREBOOK_STOPWORDS.has(w));

  const freq = new Map<string, number>();
  for (const w of words) {
    freq.set(w, (freq.get(w) || 0) + 1);
  }

  // Also collect consecutive pairs if both words are non-stopwords
  for (let i = 0; i < words.length - 1; i++) {
    const pair = `${words[i]} ${words[i + 1]}`;
    freq.set(pair, (freq.get(pair) || 0) + 1.25);
  }

  const sorted = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([w]) => w);

  const keywords: string[] = [];
  for (const w of sorted) {
    if (!keywords.includes(w)) {
      keywords.push(w);
      if (keywords.length >= maxCount) break;
    }
  }

  for (const fallback of fallbackTerms) {
    if (keywords.length >= maxCount) break;
    const clean = fallback.toLowerCase().trim();
    if (clean && clean.length >= 3 && !LOREBOOK_STOPWORDS.has(clean) && !keywords.includes(clean)) {
      keywords.push(clean);
    }
  }

  const safeFallbacks = ['lore', 'archive', 'history', 'background', 'context', 'facts'];
  for (const fb of safeFallbacks) {
    if (keywords.length >= minCount) break;
    if (!keywords.includes(fb)) {
      keywords.push(fb);
    }
  }

  return keywords.slice(0, Math.max(minCount, Math.min(maxCount, keywords.length)));
}

export function isProtectedIdentityAnchor(factText: string, userName?: string): boolean {
  const lower = factText.toLowerCase();

  // User identity protection
  if (userName && userName.trim() && lower.includes(userName.trim().toLowerCase())) return true;
  if (/\b(identity|who\s+i\s+am|core\s+belief|user('s)?\s+identity|name\s+is)\b/i.test(lower)) {
    return true;
  }

  // Family relationships protection
  if (
    /\b(mother|father|parent|parents|mom|dad|brother|sister|sibling|siblings|son|daughter|child|children|family|wife|husband|spouse|partner|married|marriage)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  return false;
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
    if (m.tier === 'archived_lorebook') return false;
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
    // Strictly preserve core identity anchors, user identity, family
    if (isProtectedIdentityAnchor(fact, options?.userName)) {
      return true;
    }
    // Strictly preserve facts matching pinned memories
    const lowerFact = fact.toLowerCase();
    if (pinnedSummaries.some((ps) => ps.includes(lowerFact) || lowerFact.includes(ps))) {
      return true;
    }
    // Check if fact matches any of the graduated candidate summaries
    const matchesCandidate = candidateSummaries.some(
      (cs) =>
        isSemanticListMatch(fact, cs) ||
        lowerFact.includes(cs.toLowerCase()) ||
        cs.toLowerCase().includes(lowerFact)
    );
    // If it matches a graduated memory, prune it from the leaf node
    return !matchesCandidate;
  });

  const prunedMindMapFactsCount = initialFactCount - filteredLearnedFacts.length;

  const updatedMindMap: MindMapState = {
    ...currentMindMap,
    coreBeliefs: [...currentMindMap.coreBeliefs], // strictly preserved
    learnedFacts: filteredLearnedFacts,
    lastUpdatedAt: now,
  };

  // 4. Mark graduated memories (tier = 'archived_lorebook')
  const updatedMemories = memories.map((m) => {
    if (candidateIdSet.has(m.id)) {
      return {
        ...m,
        tier: 'archived_lorebook' as const,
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

