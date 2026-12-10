import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  CalendarEvent,
  ChatMessage,
  DiaryEntry,
  JournalEntry,
  MemoryItem,
  MindMapState,
  Soul,
  SoulEngineState,
} from '../types/soul.ts';
import {
  deserializeCalendarEventRow,
  deserializeDiaryRow,
  deserializeJournalRow,
  deserializeMemoryRow,
  deserializeMessageRow,
  deserializeMindMapRow,
  deserializeSoulRow,
  type SupabaseCalendarEventRow,
  type SupabaseDiaryRow,
  type SupabaseJournalRow,
  type SupabaseMemoryRow,
  type SupabaseMessageRow,
  type SupabaseMindMapRow,
  type SupabaseSoulRow,
} from './supabaseSyncUtils.ts';

export type ExportedVaultMemory = Omit<MemoryItem, 'embedding'>;

export interface ExportedVaultMessage extends ChatMessage {
  soulId: string;
}

export interface FullVaultExportSnapshot {
  version: 1;
  exportedAt: string;
  souls: Soul[];
  memories: ExportedVaultMemory[];
  journals: JournalEntry[];
  diaries: DiaryEntry[];
  mind_maps: Record<string, MindMapState>;
  calendar_events: CalendarEvent[];
  messages: ExportedVaultMessage[];
}

export interface BuildFullVaultInput {
  souls: Soul[];
  memories: MemoryItem[];
  journals: JournalEntry[];
  diaries: DiaryEntry[];
  calendarEvents: CalendarEvent[];
  threads: Record<string, ChatMessage[]>;
  mindMaps?: Record<string, MindMapState>;
}

export function buildVaultBackupFilename(date: Date = new Date()): string {
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  return `soul-engine-vault-${safeDate.toISOString().slice(0, 10)}.json`;
}

export function stripEmbeddingFromMemory(memory: MemoryItem): ExportedVaultMemory {
  const { embedding: _embedding, ...rest } = memory;
  return rest;
}

export function buildFullVaultExportSnapshot(
  input: BuildFullVaultInput,
  now: Date = new Date()
): FullVaultExportSnapshot {
  const mindMaps: Record<string, MindMapState> = { ...(input.mindMaps || {}) };
  for (const soul of input.souls) {
    if (!mindMaps[soul.id] && soul.mindMap) {
      mindMaps[soul.id] = soul.mindMap;
    }
  }

  const messages: ExportedVaultMessage[] = [];
  for (const [soulId, thread] of Object.entries(input.threads || {})) {
    if (!Array.isArray(thread)) continue;
    for (const msg of thread) {
      messages.push({
        ...msg,
        soulId,
      });
    }
  }
  messages.sort((a, b) => a.createdAt - b.createdAt);

  return {
    version: 1,
    exportedAt: now.toISOString(),
    souls: input.souls,
    memories: (input.memories || []).map(stripEmbeddingFromMemory),
    journals: input.journals || [],
    diaries: input.diaries || [],
    mind_maps: mindMaps,
    calendar_events: input.calendarEvents || [],
    messages,
  };
}

export async function fetchFullVaultSnapshotFromCloud(
  client: SupabaseClient,
  userId: string,
  fallbackState?: SoulEngineState
): Promise<FullVaultExportSnapshot> {
  const [
    soulsRes,
    memoriesRes,
    journalsRes,
    diariesRes,
    mindMapsRes,
    calendarRes,
    messagesRes,
  ] = await Promise.all([
    client
      .from('souls')
      .select('id, user_id, name, category, data, created_at, updated_at')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false }),
    client
      .from('memories')
      .select('id, user_id, soul_id, summary, category, tier, importance, pinned, created_at, updated_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    client
      .from('journals')
      .select('id, user_id, soul_id, title, keywords, content, photo_url, pinned_always, created_at, updated_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    client
      .from('diaries')
      .select('id, user_id, soul_id, date_str, title, entry, mood, created_at, updated_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    client
      .from('mind_maps')
      .select('user_id, soul_id, mind_map, updated_at')
      .eq('user_id', userId),
    client
      .from('calendar_events')
      .select('id, user_id, soul_id, title, date_time_iso, notes, source, google_event_id, created_at, updated_at')
      .eq('user_id', userId)
      .order('date_time_iso', { ascending: true }),
    client
      .from('messages')
      .select('id, user_id, soul_id, role, content, voice_note, data, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: true }),
  ]);

  if (soulsRes.error) throw soulsRes.error;
  if (memoriesRes.error) throw memoriesRes.error;
  if (journalsRes.error) throw journalsRes.error;
  if (diariesRes.error) throw diariesRes.error;
  if (mindMapsRes.error) throw mindMapsRes.error;
  if (calendarRes.error) throw calendarRes.error;
  if (messagesRes.error) throw messagesRes.error;

  const souls: Soul[] = ((soulsRes.data || []) as SupabaseSoulRow[])
    .map(deserializeSoulRow)
    .filter((s): s is Soul => Boolean(s));

  const memories: MemoryItem[] = ((memoriesRes.data || []) as SupabaseMemoryRow[])
    .map(deserializeMemoryRow)
    .filter((m): m is MemoryItem => Boolean(m));

  const journals: JournalEntry[] = ((journalsRes.data || []) as SupabaseJournalRow[])
    .map(deserializeJournalRow)
    .filter((j): j is JournalEntry => Boolean(j));

  const diaries: DiaryEntry[] = ((diariesRes.data || []) as SupabaseDiaryRow[])
    .map(deserializeDiaryRow)
    .filter((d): d is DiaryEntry => Boolean(d));

  const mindMaps: Record<string, MindMapState> = {};
  for (const row of (mindMapsRes.data || []) as SupabaseMindMapRow[]) {
    const parsed = deserializeMindMapRow(row);
    if (parsed && row.soul_id) {
      mindMaps[row.soul_id] = parsed;
    }
  }

  const calendarEvents: CalendarEvent[] = (
    (calendarRes.data || []) as SupabaseCalendarEventRow[]
  )
    .map(deserializeCalendarEventRow)
    .filter((c): c is CalendarEvent => Boolean(c));

  const threads: Record<string, ChatMessage[]> = {};
  for (const row of (messagesRes.data || []) as unknown as SupabaseMessageRow[]) {
    const msg = deserializeMessageRow(row);
    if (!msg || !row.soul_id) continue;
    if (!threads[row.soul_id]) {
      threads[row.soul_id] = [];
    }
    threads[row.soul_id].push(msg);
  }

  // Merge any unsynced local threads/souls if present in fallbackState
  const resolvedSouls = souls.length > 0 ? souls : fallbackState?.souls || [];
  return buildFullVaultExportSnapshot({
    souls: resolvedSouls,
    memories: memories.length > 0 ? memories : fallbackState?.memories || [],
    journals: journals.length > 0 ? journals : fallbackState?.journals || [],
    diaries: diaries.length > 0 ? diaries : fallbackState?.diaries || [],
    calendarEvents:
      calendarEvents.length > 0 ? calendarEvents : fallbackState?.calendarEvents || [],
    threads: Object.keys(threads).length > 0 ? threads : fallbackState?.threads || {},
    mindMaps,
  });
}
