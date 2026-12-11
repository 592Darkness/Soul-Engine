import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';
import { GeminiFallbackAllFailedError, generateGeminiWithFallback } from './geminiFallback.ts';
import type { CalendarEvent, ChatMessage, MemoryCategory, MemoryItem, MemoryTier, MindMapState, Soul } from '../types/soul.ts';
import {
  filterActiveCalendarEvents,
  filterDurableExtractedMemories,
  getActiveMessageText,
  isCalendarEventExpired,
  mergeMemoryOnWrite,
  resolveLocalTimeZone,
} from './memoryEngine.ts';
import {
  condenseMindMapAnchor,
  mergeCumulativeMindMapWithOverflow,
} from './mindMapEngine.ts';
import {
  deserializeCalendarEventRow,
  deserializeMemoryRow,
  deserializeMessageRow,
  deserializeMindMapRow,
  deserializeSoulRow,
  serializeCalendarEventRow,
  serializeJournalRow,
  serializeMemoryRow,
  serializeMindMapRow,
} from './supabaseSyncUtils.ts';
import { isRateLimitOrQuotaError } from './ttsModelFallback.ts';

export interface PostTurnExtractionPayload {
  soulId?: string;
  replyMessageId?: string;
  soulName: string;
  userName: string;
  userMessage: string;
  assistantReply: string;
  callTranscript?: string;
  callDurationSec?: number;
  currentDateTimeISO?: string;
  timeZone?: string;
  existingMemories?: string[];
  activeGoals?: string[];
  openThreads?: string[];
  learnedFacts?: string[];
  sharedNotes?: string;
  activeEvents?: Array<{
    id: string;
    title: string;
    dateTimeISO: string;
    notes?: string;
    source?: string;
  }>;
}

export interface PostTurnExtractionResult {
  newMemories: Array<{
    summary: string;
    category: MemoryCategory;
    tier: MemoryTier;
    importance: 1 | 2 | 3;
  }>;
  newGoals: string[];
  newThreads: string[];
  learnedFacts: string[];
  newCalendarEvents: Array<{
    title: string;
    dateTimeISO: string;
    endDateTimeISO?: string;
    notes?: string;
  }>;
  completedGoals: string[];
  resolvedThreads: string[];
  completedEventIds: string[];
  sharedNotesChanged: boolean;
  updatedSharedNotes: string;
  evolutionSummary: string;
  emotionalTrajectory?: string;
  relationshipDynamic?: string;
}

interface CachedTurnExtractionEntry {
  createdAt: number;
  promise: Promise<PostTurnExtractionResult>;
}

const TURN_EXTRACTION_CACHE_TTL_MS = 5 * 60_000;
const turnExtractionCache = new Map<string, CachedTurnExtractionEntry>();
let isSweepRunning = false;

export function parseLooseJsonObject(rawText: string): Record<string, unknown> {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) {
      return JSON.parse(match[0]) as Record<string, unknown>;
    }
    throw new Error('Could not parse JSON from model response.');
  }
}

export function normalizePostTurnExtractionResult(
  raw: Record<string, unknown> | null | undefined
): PostTurnExtractionResult {
  const obj = raw || {};

  const normalizeCategory = (val: unknown): MemoryCategory => {
    const str = String(val || '').toLowerCase();
    if (str === 'episode' || str === 'preference' || str === 'relationship') {
      return str;
    }
    return 'fact';
  };

  const normalizeTier = (val: unknown): MemoryTier => {
    const str = String(val || '').toLowerCase();
    if (str === 'long' || str === 'cascaded' || str === 'archived_lorebook') return str;
    return 'medium';
  };

  const normalizeImportance = (val: unknown): 1 | 2 | 3 => {
    const num = Number(val);
    if (num === 1 || num === 3) return num;
    return 2;
  };

  const rawMemories = Array.isArray(obj.newMemories)
    ? obj.newMemories
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .map((m) => ({
          summary: String(m.summary || '').trim(),
          category: normalizeCategory(m.category),
          tier: normalizeTier(m.tier),
          importance: normalizeImportance(m.importance),
        }))
        .filter((m) => Boolean(m.summary))
    : [];

  const newMemories = filterDurableExtractedMemories(rawMemories).slice(0, 4);

  const toStringList = (val: unknown, maxLen = 6, condense = false): string[] =>
    Array.isArray(val)
      ? Array.from(
          new Set(
            val
              .map((item) => {
                const text = String(item || '').trim();
                return condense && text ? condenseMindMapAnchor(text) : text;
              })
              .filter(Boolean)
          )
        ).slice(0, maxLen)
      : [];

  const newCalendarEvents = Array.isArray(obj.newCalendarEvents)
    ? obj.newCalendarEvents
        .filter((ev): ev is Record<string, unknown> => Boolean(ev && typeof ev === 'object'))
        .map((ev) => ({
          title: String(ev.title || '').trim(),
          dateTimeISO: String(ev.dateTimeISO || '').trim(),
          ...(typeof ev.endDateTimeISO === 'string' && ev.endDateTimeISO.trim()
            ? { endDateTimeISO: ev.endDateTimeISO.trim() }
            : {}),
          ...(typeof ev.notes === 'string' && ev.notes.trim() ? { notes: ev.notes.trim() } : {}),
        }))
        .filter((ev) => Boolean(ev.title && ev.dateTimeISO))
        .slice(0, 3)
    : [];

  const cleanEmotionalTrajectory =
    typeof obj.emotionalTrajectory === 'string' && obj.emotionalTrajectory.trim()
      ? condenseMindMapAnchor(obj.emotionalTrajectory.trim())
      : undefined;
  const cleanRelationshipDynamic =
    typeof obj.relationshipDynamic === 'string' && obj.relationshipDynamic.trim()
      ? condenseMindMapAnchor(obj.relationshipDynamic.trim())
      : undefined;

  return {
    newMemories,
    newGoals: toStringList(obj.newGoals, 4, true),
    newThreads: toStringList(obj.newThreads, 4, true),
    learnedFacts: toStringList(obj.learnedFacts, 5, true),
    newCalendarEvents,
    completedGoals: toStringList(obj.completedGoals, 6),
    resolvedThreads: toStringList(obj.resolvedThreads, 6),
    completedEventIds: toStringList(obj.completedEventIds, 6),
    sharedNotesChanged: Boolean(obj.sharedNotesChanged),
    updatedSharedNotes:
      typeof obj.updatedSharedNotes === 'string' ? obj.updatedSharedNotes : '',
    evolutionSummary:
      typeof obj.evolutionSummary === 'string' ? obj.evolutionSummary.trim() : '',
    ...(cleanEmotionalTrajectory ? { emotionalTrajectory: cleanEmotionalTrajectory } : {}),
    ...(cleanRelationshipDynamic ? { relationshipDynamic: cleanRelationshipDynamic } : {}),
  };
}

export async function runPostTurnExtractionModel(params: {
  ai: GoogleGenAI;
  input: PostTurnExtractionPayload;
  signal?: AbortSignal;
}): Promise<PostTurnExtractionResult> {
  const { ai, input, signal } = params;
  const nowISO = input.currentDateTimeISO || new Date().toISOString();
  const timeZone = resolveLocalTimeZone(input.timeZone);
  const eventsList =
    (input.activeEvents || [])
      .slice(0, 15)
      .map(
        (ev) =>
          `- [id=${ev.id}] (${ev.source || 'local'}) "${ev.title}" @ ${ev.dateTimeISO}${ev.notes ? ` — ${ev.notes}` : ''}`
      )
      .join('\n') || 'None';

  const exchangeBlock = input.callTranscript?.trim()
    ? `Live Voice Call Transcript (Duration: ${typeof input.callDurationSec === 'number' ? `${input.callDurationSec}s` : 'live'}; analyze ALL spoken turns):
${input.callTranscript.trim()}`
    : `${input.userName || 'User'}: ${input.userMessage || '(no text)'}
${input.soulName}: ${input.assistantReply || '(no text)'}`;

  const promptText = `You are a quiet background memory & task lifecycle extractor for "${input.soulName}" chatting with "${input.userName || 'User'}".
Current local reference time: ${nowISO} (${timeZone}).

Current Active State:
- Active Goals: ${(input.activeGoals || []).join(' | ') || 'None'}
- Open Threads: ${(input.openThreads || []).join(' | ') || 'None'}
- Learned Facts: ${(input.learnedFacts || []).slice(0, 20).join(' | ') || 'None'}
- Living Tracker (sharedNotes):
${input.sharedNotes?.trim() || '(empty)'}
- Active Schedule Events:
${eventsList}
- Existing Memories (DO NOT duplicate):
${(input.existingMemories || []).slice(0, 24).map((m) => `- ${m}`).join('\n') || 'None'}

Latest Exchange to Analyze:
${exchangeBlock}

Instructions:
1. DURABLE EXTRACTION FILTER (Critical): Extract ONLY durable personal facts, preferences, milestones, commitments, inside jokes, emotional patterns, or relationship context into newMemories (0-4 items), newGoals (0-2), newThreads (0-2), learnedFacts (0-3). Strictly REJECT transient session play-by-play (e.g., temporary UI debugging steps, page refreshes, retry/timeout chatter, momentary reaction logs like "laughed"/"said hi", or trivial chitchat) from being saved as permanent memories. Keep every newGoals/newThreads/learnedFacts anchor concise (<= 22 words, natural concrete phrasing) and avoid duplicating or slightly rewording any existing item above.
2. Only add newCalendarEvents (0-2) if a concrete future commitment/reminder/appointment has a clear date/time that you can resolve to an ISO 8601 timestamp relative to ${nowISO} (${timeZone}).
3. COMPLETION & PRUNING (Critical): Detect BOTH:
   - Explicit confirmation ("I finished that", "done with the ceiling repair", "sent the invoice", "checked it off")
   - Implicit contextual completion ("just got back from Zoe's event", "client loved the site we just launched", discussing a newly uploaded portrait that resolves a portrait/setup thread).
   List finished items in completedGoals (matching Active Goals), resolvedThreads (matching Open Threads), and completedEventIds (exact event "id" from Active Schedule Events, primarily local events).
4. LIVING TRACKER (sharedNotes): Set sharedNotesChanged=true ONLY if a new ongoing tracker/reminder should be added OR completed/done bullets/lines should be stripped from sharedNotes. When sharedNotesChanged=true, output the clean complete updatedSharedNotes keeping remaining active items intact and removing finished ones cleanly (output "" if all notes are now cleared). If nothing changed in sharedNotes, set sharedNotesChanged=false and updatedSharedNotes="".
5. Set emotionalTrajectory to a concise updated emotional trajectory note (<= 22 words) ONLY if the emotional tone/bond notably shifted, else "".
6. Set evolutionSummary to a brief 1-sentence log note if any item was added or pruned, else "".`;

  const runWithLite = async () => {
    const response = await generateGeminiWithFallback(
      ai,
      {
        contents: promptText,
        config: {
          ...(signal ? { abortSignal: signal } : {}),
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              newMemories: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    summary: { type: Type.STRING },
                    category: { type: Type.STRING },
                    tier: { type: Type.STRING },
                    importance: { type: Type.INTEGER },
                  },
                  required: ['summary', 'category', 'tier', 'importance'],
                },
              },
              newGoals: { type: Type.ARRAY, items: { type: Type.STRING } },
              newThreads: { type: Type.ARRAY, items: { type: Type.STRING } },
              learnedFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
              newCalendarEvents: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    dateTimeISO: { type: Type.STRING },
                    endDateTimeISO: { type: Type.STRING },
                    notes: { type: Type.STRING },
                  },
                  required: ['title', 'dateTimeISO'],
                },
              },
              completedGoals: { type: Type.ARRAY, items: { type: Type.STRING } },
              resolvedThreads: { type: Type.ARRAY, items: { type: Type.STRING } },
              completedEventIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              sharedNotesChanged: { type: Type.BOOLEAN },
              updatedSharedNotes: { type: Type.STRING },
              emotionalTrajectory: { type: Type.STRING },
              evolutionSummary: { type: Type.STRING },
            },
            required: [
              'newMemories',
              'newGoals',
              'newThreads',
              'learnedFacts',
              'newCalendarEvents',
              'completedGoals',
              'resolvedThreads',
              'completedEventIds',
              'sharedNotesChanged',
              'updatedSharedNotes',
              'evolutionSummary',
            ],
          },
        },
      },
      {
        route: 'background:post-turn-extract',
        signal,
      }
    );
    return normalizePostTurnExtractionResult(parseLooseJsonObject(response.text || '{}'));
  };

  const runWithGemmaFallback = async () => {
    const response = await ai.models.generateContent({
      model: 'gemma-4-31b-it',
      contents: `${promptText}

Return ONLY valid JSON with keys:
{
  "newMemories": [{"summary": string, "category": "fact"|"episode"|"preference"|"relationship", "tier": "medium"|"long", "importance": 1|2|3}],
  "newGoals": string[],
  "newThreads": string[],
  "learnedFacts": string[],
  "newCalendarEvents": [{"title": string, "dateTimeISO": string, "endDateTimeISO"?: string, "notes"?: string}],
  "completedGoals": string[],
  "resolvedThreads": string[],
  "completedEventIds": string[],
  "sharedNotesChanged": boolean,
  "updatedSharedNotes": string,
  "evolutionSummary": string
}`,
      config: {
        ...(signal ? { abortSignal: signal } : {}),
      },
    });
    return normalizePostTurnExtractionResult(parseLooseJsonObject(response.text || '{}'));
  };

  try {
    return await runWithLite();
  } catch (liteErr) {
    const isQuotaOrRate =
      isRateLimitOrQuotaError(liteErr) ||
      (liteErr instanceof GeminiFallbackAllFailedError &&
        (liteErr.upstreamStatus === 429 ||
          liteErr.upstreamStatus === 503 ||
          liteErr.upstreamStatus === 404 ||
          liteErr.upstreamStatus === 400));
    if (isQuotaOrRate && !signal?.aborted) {
      return await runWithGemmaFallback();
    }
    throw liteErr;
  }
}

function pruneExtractionCache(now = Date.now()) {
  for (const [key, entry] of turnExtractionCache.entries()) {
    if (now - entry.createdAt > TURN_EXTRACTION_CACHE_TTL_MS) {
      turnExtractionCache.delete(key);
    }
  }
}

export async function getOrRunTurnExtraction(params: {
  turnKey?: string;
  ai: GoogleGenAI;
  input: PostTurnExtractionPayload;
  signal?: AbortSignal;
}): Promise<{ result: PostTurnExtractionResult; cached: boolean }> {
  const { turnKey, ai, input, signal } = params;
  if (!turnKey) {
    const result = await runPostTurnExtractionModel({ ai, input, signal });
    return { result, cached: false };
  }

  pruneExtractionCache();
  const existing = turnExtractionCache.get(turnKey);
  if (existing) {
    const result = await existing.promise;
    return { result, cached: true };
  }

  const promise = runPostTurnExtractionModel({ ai, input, signal }).catch((err) => {
    turnExtractionCache.delete(turnKey);
    throw err;
  });

  turnExtractionCache.set(turnKey, {
    createdAt: Date.now(),
    promise,
  });

  const result = await promise;
  return { result, cached: false };
}

export async function buildServerExtractionInputForSoul(params: {
  supabaseAdmin: SupabaseClient;
  userId: string;
  soulId: string;
  userMessage: string;
  assistantReply: string;
  userName?: string;
  timeZone?: string;
  replyMessageId?: string;
}): Promise<{ input: PostTurnExtractionPayload; soul: Soul } | null> {
  const { supabaseAdmin, userId, soulId } = params;
  const [
    { data: soulRow },
    { data: mindMapRow },
    { data: memoryRows },
    { data: eventRows },
    { data: settingsRow },
  ] = await Promise.all([
    supabaseAdmin
      .from('souls')
      .select('id, user_id, name, category, data, created_at, updated_at')
      .eq('user_id', userId)
      .eq('id', soulId)
      .maybeSingle(),
    supabaseAdmin
      .from('mind_maps')
      .select('user_id, soul_id, mind_map, updated_at')
      .eq('user_id', userId)
      .eq('soul_id', soulId)
      .maybeSingle(),
    supabaseAdmin
      .from('memories')
      .select('id, user_id, soul_id, summary, category, tier, importance, pinned, embedding, created_at, updated_at')
      .eq('user_id', userId)
      .eq('soul_id', soulId)
      .order('created_at', { ascending: false })
      .limit(24),
    supabaseAdmin
      .from('calendar_events')
      .select('id, user_id, soul_id, title, date_time_iso, notes, source, google_event_id, created_at, updated_at')
      .eq('user_id', userId)
      .eq('soul_id', soulId),
    params.timeZone
      ? Promise.resolve({ data: null })
      : supabaseAdmin
          .from('user_settings')
          .select('settings')
          .eq('user_id', userId)
          .maybeSingle(),
  ]);

  const baseSoul = soulRow
    ? deserializeSoulRow(soulRow as Parameters<typeof deserializeSoulRow>[0])
    : null;
  if (!baseSoul || baseSoul.proactive.autoTrackPrune === false) {
    return null;
  }

  const parsedMap = mindMapRow
    ? deserializeMindMapRow(mindMapRow as Parameters<typeof deserializeMindMapRow>[0])
    : null;
  const soul: Soul = parsedMap ? { ...baseSoul, mindMap: parsedMap } : baseSoul;

  const memories: MemoryItem[] = (memoryRows || [])
    .map((r) => deserializeMemoryRow(r as Parameters<typeof deserializeMemoryRow>[0]))
    .filter((m): m is MemoryItem => Boolean(m));

  const activeEvents = filterActiveCalendarEvents(
    (eventRows || [])
      .map((r) => deserializeCalendarEventRow(r as Parameters<typeof deserializeCalendarEventRow>[0]))
      .filter((ev): ev is CalendarEvent => Boolean(ev))
  );

  const settingsObj = (settingsRow as { settings?: Record<string, unknown> } | null)?.settings;
  const resolvedTz = resolveLocalTimeZone(
    params.timeZone ||
      (typeof settingsObj?.timeZone === 'string' ? settingsObj.timeZone : undefined)
  );

  return {
    soul,
    input: {
      soulId,
      replyMessageId: params.replyMessageId,
      soulName: soul.name,
      userName: params.userName || 'User',
      userMessage: params.userMessage,
      assistantReply: params.assistantReply,
      currentDateTimeISO: new Date().toISOString(),
      timeZone: resolvedTz,
      existingMemories: memories.map((m) => m.summary),
      activeGoals: soul.mindMap.activeGoals,
      openThreads: soul.mindMap.openThreads,
      learnedFacts: soul.mindMap.learnedFacts,
      sharedNotes: soul.sharedNotes || '',
      activeEvents: activeEvents.map((ev) => ({
        id: ev.id,
        title: ev.title,
        dateTimeISO: ev.dateTimeISO,
        notes: ev.notes,
        source: ev.source || 'local',
      })),
    },
  };
}

export async function persistPostTurnExtractionToSupabase(params: {
  supabaseAdmin: SupabaseClient;
  userId: string;
  soulId: string;
  replyMessageId?: string;
  extraction: PostTurnExtractionResult;
}): Promise<void> {
  const { supabaseAdmin, userId, soulId, replyMessageId, extraction } = params;
  const now = Date.now();

  const [
    { data: soulRow },
    { data: mindMapRow },
    { data: memoryRows },
    { data: eventRows },
  ] = await Promise.all([
    supabaseAdmin
      .from('souls')
      .select('id, user_id, name, category, data, created_at, updated_at')
      .eq('user_id', userId)
      .eq('id', soulId)
      .maybeSingle(),
    supabaseAdmin
      .from('mind_maps')
      .select('user_id, soul_id, mind_map, updated_at')
      .eq('user_id', userId)
      .eq('soul_id', soulId)
      .maybeSingle(),
    supabaseAdmin
      .from('memories')
      .select('id, user_id, soul_id, summary, category, tier, importance, pinned, embedding, created_at, updated_at')
      .eq('user_id', userId)
      .eq('soul_id', soulId)
      .order('created_at', { ascending: false })
      .limit(80),
    supabaseAdmin
      .from('calendar_events')
      .select('id, user_id, soul_id, title, date_time_iso, notes, source, google_event_id, created_at, updated_at')
      .eq('user_id', userId)
      .eq('soul_id', soulId),
  ]);

  const baseSoul = soulRow
    ? deserializeSoulRow(soulRow as Parameters<typeof deserializeSoulRow>[0])
    : null;
  if (!baseSoul) return;

  let workingMemories: MemoryItem[] = (memoryRows || [])
    .map((r) => deserializeMemoryRow(r as Parameters<typeof deserializeMemoryRow>[0]))
    .filter((m): m is MemoryItem => Boolean(m));

  const durableIncoming = filterDurableExtractedMemories(extraction.newMemories);
  const touchedMemoriesMap = new Map<string, MemoryItem>();

  durableIncoming.forEach((m, idx) => {
    const mergeRes = mergeMemoryOnWrite(
      workingMemories,
      {
        soulId,
        summary: m.summary,
        category: m.category,
        tier: m.tier,
        importance: m.importance,
        pinned: false,
      },
      {
        now: now + idx,
        createId: () => `mem-srv-${now.toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      }
    );
    if (mergeRes.action === 'merged') {
      workingMemories = workingMemories.map((item) =>
        item.id === mergeRes.memory.id ? mergeRes.memory : item
      );
    } else {
      workingMemories = [mergeRes.memory, ...workingMemories];
    }
    touchedMemoriesMap.set(mergeRes.memory.id, mergeRes.memory);
  });

  const memoriesToUpsert = Array.from(touchedMemoriesMap.values()).map((mem) =>
    serializeMemoryRow(userId, mem)
  );

  if (memoriesToUpsert.length > 0) {
    await supabaseAdmin.from('memories').upsert(memoriesToUpsert, { onConflict: 'user_id,id' });
  }

  const parsedMap: MindMapState =
    (mindMapRow
      ? deserializeMindMapRow(mindMapRow as Parameters<typeof deserializeMindMapRow>[0])
      : null) || baseSoul.mindMap;

  const hasMapChange =
    extraction.newGoals.length > 0 ||
    extraction.newThreads.length > 0 ||
    extraction.learnedFacts.length > 0 ||
    extraction.completedGoals.length > 0 ||
    extraction.resolvedThreads.length > 0 ||
    Boolean(extraction.emotionalTrajectory) ||
    Boolean(extraction.relationshipDynamic) ||
    Boolean(extraction.evolutionSummary);

  let updatedMindMap = parsedMap;
  if (hasMapChange) {
    const pinnedSummaries = workingMemories.filter((m) => m.pinned).map((m) => m.summary);
    const compressedResult = mergeCumulativeMindMapWithOverflow(
      parsedMap,
      {
        activeGoals: extraction.newGoals,
        openThreads: extraction.newThreads,
        learnedFacts: extraction.learnedFacts,
        resolvedGoals: extraction.completedGoals,
        resolvedThreads: extraction.resolvedThreads,
        ...(extraction.emotionalTrajectory
          ? { emotionalTrajectory: extraction.emotionalTrajectory }
          : {}),
        ...(extraction.relationshipDynamic
          ? { relationshipDynamic: extraction.relationshipDynamic }
          : {}),
        evolutionSummary: extraction.evolutionSummary || undefined,
      },
      {
        soulId,
        pinnedSummaries,
        now,
      }
    );
    updatedMindMap = compressedResult.mindMap;

    const serializedMap = serializeMindMapRow(userId, soulId, updatedMindMap);
    await supabaseAdmin
      .from('mind_maps')
      .upsert(serializedMap, { onConflict: 'user_id,soul_id' });

    if (compressedResult.overflowJournals.length > 0) {
      const overflowRows = compressedResult.overflowJournals.map((j, idx) =>
        serializeJournalRow(userId, {
          ...j,
          id: `jour-mm-${now.toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          createdAt: now + idx,
        })
      );
      await supabaseAdmin.from('journals').upsert(overflowRows, { onConflict: 'user_id,id' });
    }
  }

  if (hasMapChange || extraction.sharedNotesChanged) {
    const rawSoulData = (soulRow as { data?: Record<string, unknown> } | null)?.data || {};
    const nextSoulData: Record<string, unknown> = {
      ...rawSoulData,
      ...(hasMapChange ? { mindMap: updatedMindMap } : {}),
      ...(extraction.sharedNotesChanged ? { sharedNotes: extraction.updatedSharedNotes } : {}),
      updatedAt: now,
    };
    await supabaseAdmin
      .from('souls')
      .update({
        data: nextSoulData,
        updated_at: new Date(now).toISOString(),
      })
      .eq('user_id', userId)
      .eq('id', soulId);
  }

  const existingEvents = (eventRows || [])
    .map((r) => deserializeCalendarEventRow(r as Parameters<typeof deserializeCalendarEventRow>[0]))
    .filter((ev): ev is CalendarEvent => Boolean(ev));

  const existingEventKeys = new Set(
    existingEvents.map((ev) => `${ev.title.trim().toLowerCase()}::${ev.dateTimeISO.slice(0, 16)}`)
  );

  const newEventRows = extraction.newCalendarEvents
    .filter((ev) => {
      const parsedTime = Date.parse(ev.dateTimeISO);
      if (!Number.isFinite(parsedTime)) return false;
      const key = `${ev.title.trim().toLowerCase()}::${ev.dateTimeISO.slice(0, 16)}`;
      if (existingEventKeys.has(key)) return false;
      existingEventKeys.add(key);
      return true;
    })
    .map((ev, idx) =>
      serializeCalendarEventRow(userId, {
        id: `ev-srv-${now.toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        soulId,
        title: ev.title,
        dateTimeISO: ev.dateTimeISO,
        ...(ev.endDateTimeISO ? { endDateTimeISO: ev.endDateTimeISO } : {}),
        notes: ev.notes || '',
        source: 'local',
      })
    );

  if (newEventRows.length > 0) {
    await supabaseAdmin.from('calendar_events').upsert(newEventRows, { onConflict: 'user_id,id' });
  }

  const completedIdSet = new Set(extraction.completedEventIds.map((id) => id.trim()));
  const idsToDelete = existingEvents
    .filter(
      (ev) =>
        completedIdSet.has(ev.id) ||
        (ev.source !== 'google' && isCalendarEventExpired(ev, new Date(now)))
    )
    .map((ev) => ev.id);

  if (idsToDelete.length > 0) {
    await supabaseAdmin
      .from('calendar_events')
      .delete()
      .eq('user_id', userId)
      .eq('soul_id', soulId)
      .in('id', idsToDelete);
  }

  if (replyMessageId) {
    const { data: msgRow } = await supabaseAdmin
      .from('messages')
      .select('data')
      .eq('user_id', userId)
      .eq('id', replyMessageId)
      .maybeSingle();

    if (msgRow && msgRow.data && typeof msgRow.data === 'object') {
      await supabaseAdmin
        .from('messages')
        .update({
          data: {
            ...(msgRow.data as Record<string, unknown>),
            postTurnExtracted: true,
          },
        })
        .eq('user_id', userId)
        .eq('id', replyMessageId);
    }
  }
}

export async function triggerServerAsyncPostTurnExtraction(params: {
  ai: GoogleGenAI;
  supabaseAdmin: SupabaseClient;
  userId: string;
  soulId: string;
  replyMessageId?: string;
  userMessage: string;
  assistantReply: string;
  userName?: string;
  timeZone?: string;
}): Promise<void> {
  try {
    const built = await buildServerExtractionInputForSoul({
      supabaseAdmin: params.supabaseAdmin,
      userId: params.userId,
      soulId: params.soulId,
      userMessage: params.userMessage,
      assistantReply: params.assistantReply,
      userName: params.userName,
      timeZone: params.timeZone,
      replyMessageId: params.replyMessageId,
    });
    if (!built) return;

    const turnKey = params.replyMessageId
      ? `${params.userId}:${params.soulId}:${params.replyMessageId}`
      : undefined;

    const { result } = await getOrRunTurnExtraction({
      turnKey,
      ai: params.ai,
      input: built.input,
    });

    await persistPostTurnExtractionToSupabase({
      supabaseAdmin: params.supabaseAdmin,
      userId: params.userId,
      soulId: params.soulId,
      replyMessageId: params.replyMessageId,
      extraction: result,
    });
  } catch (err) {
    console.warn(
      '[PostTurnExtractor] Async server extraction skipped:',
      err instanceof Error ? err.message : String(err)
    );
  }
}

export async function sweepUnextractedRecentTurns(params: {
  ai: GoogleGenAI;
  supabaseAdmin: SupabaseClient;
}): Promise<{ swept: number }> {
  if (isSweepRunning || !process.env.GEMINI_API_KEY) {
    return { swept: 0 };
  }

  isSweepRunning = true;
  try {
    const cutoffIso = new Date(Date.now() - 45 * 60_000).toISOString();
    const { data: recentSoulMsgs, error } = await params.supabaseAdmin
      .from('messages')
      .select('id, user_id, soul_id, role, content, data, created_at')
      .eq('role', 'soul')
      .gte('created_at', cutoffIso)
      .order('created_at', { ascending: false })
      .limit(20);

    if (error || !recentSoulMsgs || recentSoulMsgs.length === 0) {
      return { swept: 0 };
    }

    let swept = 0;
    for (const row of recentSoulMsgs) {
      if (swept >= 3) break;
      const msgId = String(row.id || '');
      const userId = String(row.user_id || '');
      const soulId = String(row.soul_id || '');
      if (!msgId || !userId || !soulId) continue;
      if (msgId.startsWith('msg-auto-')) continue;

      const rawData =
        row.data && typeof row.data === 'object'
          ? (row.data as Record<string, unknown>)
          : {};
      if (rawData.postTurnExtracted === true || rawData.isOOC === true) {
        continue;
      }

      const deserialized = deserializeMessageRow(
        row as Parameters<typeof deserializeMessageRow>[0]
      );
      const assistantReply = deserialized ? getActiveMessageText(deserialized).trim() : '';
      if (!assistantReply) continue;

      // Skip messages younger than 12 seconds so inline client/server async hook completes first
      const ageMs = Date.now() - Date.parse(String(row.created_at || ''));
      if (Number.isFinite(ageMs) && ageMs < 12_000) {
        continue;
      }

      const { data: prevUserRows } = await params.supabaseAdmin
        .from('messages')
        .select('id, role, content, data, created_at')
        .eq('user_id', userId)
        .eq('soul_id', soulId)
        .eq('role', 'user')
        .lte('created_at', String(row.created_at))
        .order('created_at', { ascending: false })
        .limit(1);

      const prevUserRow = prevUserRows?.[0];
      if (!prevUserRow) {
        await params.supabaseAdmin
          .from('messages')
          .update({ data: { ...rawData, postTurnExtracted: true } })
          .eq('user_id', userId)
          .eq('id', msgId);
        continue;
      }

      const prevMsg = deserializeMessageRow(
        prevUserRow as Parameters<typeof deserializeMessageRow>[0]
      );
      const userMessage = prevMsg ? getActiveMessageText(prevMsg).trim() : '';

      const built = await buildServerExtractionInputForSoul({
        supabaseAdmin: params.supabaseAdmin,
        userId,
        soulId,
        userMessage,
        assistantReply,
        replyMessageId: msgId,
      });

      if (!built) {
        await params.supabaseAdmin
          .from('messages')
          .update({ data: { ...rawData, postTurnExtracted: true } })
          .eq('user_id', userId)
          .eq('id', msgId);
        continue;
      }

      const turnKey = `${userId}:${soulId}:${msgId}`;
      const { result } = await getOrRunTurnExtraction({
        turnKey,
        ai: params.ai,
        input: built.input,
      });

      await persistPostTurnExtractionToSupabase({
        supabaseAdmin: params.supabaseAdmin,
        userId,
        soulId,
        replyMessageId: msgId,
        extraction: result,
      });
      swept += 1;
    }

    return { swept };
  } catch (err) {
    console.warn(
      '[PostTurnExtractor] Sweep error:',
      err instanceof Error ? err.message : String(err)
    );
    return { swept: 0 };
  } finally {
    isSweepRunning = false;
  }
}
