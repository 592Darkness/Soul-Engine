import type {
  CalendarEvent,
  ChatMessage,
  MemoryItem,
  Soul,
} from '../types/soul.ts';
import type { PostTurnExtractionResult } from '../services/geminiClient.ts';
import { filterActiveCalendarEvents, resolveLocalTimeZone } from './memoryEngine.ts';

export type LiveCallSpeakerRole = 'user' | 'soul';

export interface LiveCallTranscriptTurn {
  speaker: LiveCallSpeakerRole;
  speakerName: string;
  text: string;
  timestampMs: number;
}

export interface LiveCallSessionSummary {
  soulId: string;
  soulName: string;
  userName: string;
  turns: LiveCallTranscriptTurn[];
  transcript: string;
  durationSec: number;
  startedAt: number;
  endedAt: number;
}

/**
 * Merges an incoming Live API transcription delta or cumulative snapshot into the active
 * utterance buffer without adding extra network latency or duplicating prefixes.
 */
export function appendTranscriptChunk(currentText: string, incomingChunk: string): string {
  const chunk = String(incomingChunk || '');
  if (!chunk) return currentText;

  if (!currentText) {
    return chunk.trimStart();
  }

  // Handle cumulative transcription snapshots from providers that resend prefixes
  if (chunk.length >= currentText.length && chunk.startsWith(currentText)) {
    return chunk.trimStart();
  }

  return `${currentText}${chunk}`;
}

export function formatCallDuration(durationSec: number): string {
  const cleanSec = Math.max(0, Math.round(durationSec));
  if (cleanSec < 60) {
    return `${cleanSec}s`;
  }
  const mins = Math.floor(cleanSec / 60);
  const secs = cleanSec % 60;
  if (mins < 60) {
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

export function formatTurnClockTimestamp(timestampMs: number, timeZone?: string): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      ...(timeZone ? { timeZone } : {}),
    });
    return formatter.format(new Date(timestampMs));
  } catch {
    return new Date(timestampMs).toISOString().slice(11, 19);
  }
}

export function formatLiveCallTranscript(
  turns: LiveCallTranscriptTurn[],
  options?: { timeZone?: string }
): string {
  return turns
    .filter((t) => t.text.trim().length > 0)
    .map(
      (t) =>
        `[${formatTurnClockTimestamp(t.timestampMs, options?.timeZone)}] ${t.speakerName}: ${t.text.trim()}`
    )
    .join('\n');
}

/**
 * Accumulates timestamped bidirectional turns (`User` vs `{soul.name}`) across a live voice call
 * without blocking WebAudio playback scheduling.
 */
export class LiveCallTranscriptAccumulator {
  readonly soulId: string;
  readonly soulName: string;
  readonly userLabel: string;
  readonly startedAt: number;
  private readonly timeZone?: string;
  private turns: LiveCallTranscriptTurn[] = [];
  private activeTurn: LiveCallTranscriptTurn | null = null;

  constructor(params: {
    soulId: string;
    soulName: string;
    userName?: string;
    startedAt?: number;
    timeZone?: string;
  }) {
    this.soulId = params.soulId;
    this.soulName = params.soulName.trim() || 'Companion';
    const rawUser = (params.userName || '').trim();
    this.userLabel = rawUser && rawUser.toLowerCase() !== 'you' ? rawUser : 'User';
    this.startedAt = params.startedAt ?? Date.now();
    this.timeZone = params.timeZone;
  }

  private flushActiveTurn(): void {
    if (!this.activeTurn) return;
    const cleanText = this.activeTurn.text.replace(/\s+/g, ' ').trim();
    if (cleanText) {
      this.turns.push({
        ...this.activeTurn,
        text: cleanText,
      });
    }
    this.activeTurn = null;
  }

  private addTranscript(
    speaker: LiveCallSpeakerRole,
    rawChunk: string,
    timestampMs = Date.now()
  ): string {
    const chunk = String(rawChunk || '');
    if (!chunk) {
      return this.activeTurn?.speaker === speaker ? this.activeTurn.text : '';
    }

    if (this.activeTurn && this.activeTurn.speaker !== speaker) {
      this.flushActiveTurn();
    }

    if (!this.activeTurn) {
      if (!chunk.trim()) return '';
      this.activeTurn = {
        speaker,
        speakerName: speaker === 'user' ? this.userLabel : this.soulName,
        text: chunk.trimStart(),
        timestampMs,
      };
      return this.activeTurn.text.trim();
    }

    this.activeTurn = {
      ...this.activeTurn,
      text: appendTranscriptChunk(this.activeTurn.text, chunk),
    };
    return this.activeTurn.text.trim();
  }

  addInputTranscript(rawChunk: string, timestampMs = Date.now()): string {
    return this.addTranscript('user', rawChunk, timestampMs);
  }

  addOutputTranscript(rawChunk: string, timestampMs = Date.now()): string {
    return this.addTranscript('soul', rawChunk, timestampMs);
  }

  handleInterrupted(_timestampMs = Date.now()): void {
    this.flushActiveTurn();
  }

  handleTurnComplete(_timestampMs = Date.now()): void {
    this.flushActiveTurn();
  }

  hasSpokenTurns(): boolean {
    if (this.turns.length > 0) return true;
    return Boolean(this.activeTurn && this.activeTurn.text.trim().length > 0);
  }

  getTurnsSnapshot(): LiveCallTranscriptTurn[] {
    const pending =
      this.activeTurn && this.activeTurn.text.trim()
        ? [
            {
              ...this.activeTurn,
              text: this.activeTurn.text.replace(/\s+/g, ' ').trim(),
            },
          ]
        : [];
    return [...this.turns, ...pending];
  }

  finalize(endedAtMs = Date.now()): LiveCallSessionSummary {
    this.flushActiveTurn();
    const cleanEndedAt = Math.max(this.startedAt, endedAtMs);
    const spokenTurns = [...this.turns];
    const durationSec =
      spokenTurns.length > 0
        ? Math.max(1, Math.round((cleanEndedAt - this.startedAt) / 1000))
        : 0;

    return {
      soulId: this.soulId,
      soulName: this.soulName,
      userName: this.userLabel,
      turns: spokenTurns,
      transcript: formatLiveCallTranscript(spokenTurns, { timeZone: this.timeZone }),
      durationSec,
      startedAt: this.startedAt,
      endedAt: cleanEndedAt,
    };
  }
}

export function buildCallRecapMessage(
  summary: LiveCallSessionSummary,
  createId: () => string = () =>
    `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
): ChatMessage {
  const durationLabel = formatCallDuration(summary.durationSec);
  const turnCount = summary.turns.length;
  const recapText = `Voice Call · ${durationLabel} · ${turnCount} ${
    turnCount === 1 ? 'spoken turn' : 'spoken turns'
  }`;

  return {
    id: createId(),
    role: 'soul',
    speakerSoulId: summary.soulId,
    variants: [recapText],
    activeVariantIndex: 0,
    createdAt: summary.endedAt,
    callTranscript: summary.transcript,
    callDurationSec: summary.durationSec,
  };
}

export interface ProcessLiveCallCompletionParams {
  summary: LiveCallSessionSummary;
  soul: Soul;
  userName: string;
  timeZone?: string;
  embeddingModel?: string;
  existingMemories: MemoryItem[];
  calendarEvents: CalendarEvent[];
  appendMessage: (
    target: { type: 'soul'; soulId: string },
    message: ChatMessage
  ) => void;
  extractTracking: (params: {
    soulId?: string;
    replyMessageId?: string;
    persist?: boolean;
    soulName: string;
    userName: string;
    userMessage: string;
    assistantReply: string;
    callTranscript?: string;
    callDurationSec?: number;
    currentDateTimeISO: string;
    timeZone: string;
    existingMemories: string[];
    activeGoals: string[];
    openThreads: string[];
    learnedFacts: string[];
    sharedNotes: string;
    activeEvents: Array<{
      id: string;
      title: string;
      dateTimeISO: string;
      notes?: string;
      source?: string;
    }>;
  }) => Promise<PostTurnExtractionResult>;
  embedTexts?: (texts: string[], signal?: AbortSignal, model?: string) => Promise<number[][]>;
  applyExtraction: (
    soulId: string,
    extraction: PostTurnExtractionResult,
    options?: { memoryEmbeddingsBySummary?: Record<string, number[]> }
  ) => void;
  createId?: () => string;
}

export interface ProcessLiveCallCompletionResult {
  persisted: boolean;
  extracted: boolean;
  embeddedCount: number;
  recapMessage?: ChatMessage;
}

/**
 * Handles Live Call hang-up: skips empty/unanswered calls cleanly; otherwise persists a
 * compact call recap message to the chat timeline (`public.messages`) and dispatches
 * background memory & 6-layer Mind Map extraction + vector embedding.
 */
export async function processLiveCallCompletion(
  params: ProcessLiveCallCompletionParams
): Promise<ProcessLiveCallCompletionResult> {
  const { summary, soul } = params;
  if (!summary || summary.turns.length === 0 || !summary.transcript.trim()) {
    return { persisted: false, extracted: false, embeddedCount: 0 };
  }

  const recapMessage = buildCallRecapMessage(summary, params.createId);
  params.appendMessage({ type: 'soul', soulId: soul.id }, recapMessage);

  if (soul.proactive.autoTrackPrune === false) {
    return { persisted: true, extracted: false, embeddedCount: 0, recapMessage };
  }

  const userTurnsText = summary.turns
    .filter((t) => t.speaker === 'user')
    .map((t) => t.text)
    .join('\n')
    .trim();
  const soulTurnsText = summary.turns
    .filter((t) => t.speaker === 'soul')
    .map((t) => t.text)
    .join('\n')
    .trim();

  const currentTimeZone = resolveLocalTimeZone(params.timeZone);
  const activeEvents = filterActiveCalendarEvents(
    params.calendarEvents.filter((c) => c.soulId === soul.id)
  ).map((ev) => ({
    id: ev.id,
    title: ev.title,
    dateTimeISO: ev.dateTimeISO,
    notes: ev.notes,
    source: ev.source || 'local',
  }));

  try {
    const extraction = await params.extractTracking({
      soulId: soul.id,
      replyMessageId: recapMessage.id,
      persist: true,
      soulName: soul.name,
      userName: params.userName.trim() || summary.userName || 'User',
      userMessage: userTurnsText || '(Spoke on live voice call)',
      assistantReply: soulTurnsText || '(Replied on live voice call)',
      callTranscript: summary.transcript,
      callDurationSec: summary.durationSec,
      currentDateTimeISO: new Date(summary.endedAt).toISOString(),
      timeZone: currentTimeZone,
      existingMemories: params.existingMemories
        .filter((m) => m.soulId === soul.id)
        .slice(0, 24)
        .map((m) => m.summary),
      activeGoals: soul.mindMap.activeGoals,
      openThreads: soul.mindMap.openThreads,
      learnedFacts: soul.mindMap.learnedFacts,
      sharedNotes: soul.sharedNotes || '',
      activeEvents,
    });

    let memoryEmbeddingsBySummary: Record<string, number[]> | undefined;
    let embeddedCount = 0;
    const summariesToEmbed = (extraction.newMemories || [])
      .map((m) => m.summary?.trim())
      .filter(Boolean);

    if (summariesToEmbed.length > 0 && params.embedTexts) {
      try {
        const vectors = await params.embedTexts(
          summariesToEmbed,
          undefined,
          params.embeddingModel
        );
        if (Array.isArray(vectors) && vectors.length > 0) {
          const map: Record<string, number[]> = {};
          summariesToEmbed.forEach((summaryText, idx) => {
            const vec = vectors[idx];
            if (Array.isArray(vec) && vec.length > 0) {
              map[summaryText.toLowerCase()] = vec;
              embeddedCount += 1;
            }
          });
          if (embeddedCount > 0) {
            memoryEmbeddingsBySummary = map;
          }
        }
      } catch {
        // Embedding failure stays non-fatal; lexical memory & Mind Map still save
      }
    }

    params.applyExtraction(
      soul.id,
      extraction,
      memoryEmbeddingsBySummary ? { memoryEmbeddingsBySummary } : undefined
    );
    return {
      persisted: true,
      extracted: true,
      embeddedCount,
      recapMessage,
    };
  } catch {
    // Non-blocking background failure; the call recap message remains saved in timeline
    return {
      persisted: true,
      extracted: false,
      embeddedCount: 0,
      recapMessage,
    };
  }
}
