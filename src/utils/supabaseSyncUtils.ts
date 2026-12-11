import {
  DEFAULT_SOUL_PERMISSIONS,
  type AppSettings,
  type CalendarEvent,
  type ChatBranch,
  type ChatMessage,
  type ChatShortcut,
  type DiaryEntry,
  type GroupRoom,
  type JournalEntry,
  type MemoryCategory,
  type MemoryItem,
  type MemoryTier,
  type MindMapState,
  type PersonalContextHubState,
  type Soul,
  type SoulEngineState,
  type SoulServicePermissions,
  type UserPersona,
  type VoiceNoteAttachment,
} from '../types/soul.ts';
import { normalizeMindMap } from './mindMapEngine.ts';
import { getActiveMessageText } from './memoryEngine.ts';
import { mergeSoulBundleIntoState, type HydratedSoulBundle } from './soulCache.ts';
import {
  mergeChatMessagePreservingAudio,
  mergeMessageListPreservingAudio,
  mergeVoiceNotePreservingAudio,
} from './messageMerge.ts';
import { normalizeVoiceNoteFrequency } from './voiceNoteTriggers.ts';
import {
  normalizeEmbeddingModel,
  normalizeLiveModel,
  normalizeTextModel,
  normalizeTtsModel,
} from '../constants/modelRegistry.ts';

export {
  mergeChatMessagePreservingAudio,
  mergeMessageListPreservingAudio,
  mergeVoiceNotePreservingAudio,
};

export interface SupabaseProfileRow {
  id: string;
  email: string;
  full_name: string;
  avatar_url: string;
  updated_at: string;
}

export interface SupabaseSoulRow {
  id: string;
  user_id: string;
  name: string;
  category?: string;
  data: Soul;
  created_at: string;
  updated_at: string;
}

export interface SupabaseMessageRow {
  id: string;
  user_id: string;
  soul_id: string;
  role: 'user' | 'soul';
  content: string;
  voice_note?: VoiceNoteAttachment | null;
  audio_url?: string | null;
  audio_duration?: number | null;
  data: ChatMessage & { voice_note?: VoiceNoteAttachment };
  created_at: string;
}

export interface SupabaseGroupRow {
  id: string;
  user_id: string;
  title: string;
  data: Omit<GroupRoom, 'messages'>;
  created_at: string;
  updated_at: string;
}

export interface SupabaseGroupMessageRow {
  id: string;
  user_id: string;
  group_id: string;
  role: 'user' | 'soul';
  speaker_soul_id: string | null;
  content: string;
  data: ChatMessage;
  created_at: string;
}

export interface SupabaseMindMapRow {
  user_id: string;
  soul_id: string;
  mind_map: MindMapState;
  updated_at: string;
}

export interface SupabaseMemoryRow {
  id: string;
  user_id: string;
  soul_id: string;
  summary: string;
  category: MemoryCategory;
  tier: MemoryTier;
  importance: 1 | 2 | 3;
  pinned: boolean;
  embedding: number[] | null;
  created_at: string;
  updated_at: string;
}

export interface SupabaseJournalRow {
  id: string;
  user_id: string;
  soul_id: string;
  title: string;
  keywords: string[];
  content: string;
  photo_url: string | null;
  pinned_always: boolean;
  created_at: string;
  updated_at: string;
}

export interface SupabaseDiaryRow {
  id: string;
  user_id: string;
  soul_id: string;
  date_str: string;
  date_key?: string | null;
  title: string;
  entry: string;
  mood: string;
  created_at: string;
  updated_at: string;
}

export interface SupabaseCalendarEventRow {
  id: string;
  user_id: string;
  soul_id: string;
  title: string;
  date_time_iso: string;
  notes: string;
  source: 'local' | 'google';
  google_event_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SupabaseChatBranchRow {
  id: string;
  user_id: string;
  soul_id: string;
  title: string;
  messages: ChatMessage[];
  created_at: string;
  updated_at: string;
}

export interface SupabasePersonaRow {
  id: string;
  user_id: string;
  name: string;
  pronouns: string;
  bio: string;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

const INLINE_BASE64_DATA_URI_RE = /^data:[^,]*;base64,/i;
const INLINE_AUDIO_DATA_URI_RE = /^data:audio\//i;
const INLINE_RASTER_IMAGE_DATA_URI_RE = /^data:image\/(?!svg\+xml;charset=)/i;

export function isInlineBase64MediaDataUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^data:/i.test(trimmed)) return false;
  return (
    INLINE_BASE64_DATA_URI_RE.test(trimmed) ||
    INLINE_AUDIO_DATA_URI_RE.test(trimmed) ||
    INLINE_RASTER_IMAGE_DATA_URI_RE.test(trimmed)
  );
}

function stripInlineBase64Deep<T>(
  value: T,
  options?: { deleteStringKey?: boolean; seen?: WeakSet<object> }
): T {
  if (typeof value === 'string') {
    return (isInlineBase64MediaDataUrl(value) ? '' : value) as unknown as T;
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const seen = options?.seen ?? new WeakSet<object>();
  if (seen.has(value as object)) return value;
  seen.add(value as object);

  if (Array.isArray(value)) {
    return value.map((item) => stripInlineBase64Deep(item, { ...options, seen })) as unknown as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') {
      if (isInlineBase64MediaDataUrl(v)) {
        if (!options?.deleteStringKey) {
          out[k] = '';
        }
      } else {
        out[k] = v;
      }
    } else if (v && typeof v === 'object') {
      out[k] = stripInlineBase64Deep(v, { ...options, seen });
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

export function sanitizeSoulForCloud(soul: Soul): Soul {
  const rec = soul as Soul & { avatar?: unknown; metadata?: unknown };
  const next: Soul & { avatar?: unknown; metadata?: unknown } = { ...soul };
  if (isInlineBase64MediaDataUrl(next.avatarUrl)) {
    next.avatarUrl = '';
  }
  if (isInlineBase64MediaDataUrl(next.avatar)) {
    next.avatar = '';
  }
  if (next.avatarConfig && typeof next.avatarConfig === 'object') {
    const ac = { ...next.avatarConfig };
    if (isInlineBase64MediaDataUrl(ac.portraitUrl)) {
      ac.portraitUrl = '';
    }
    if (ac.anchors && typeof ac.anchors === 'object') {
      const anchors = { ...ac.anchors };
      for (const [k, v] of Object.entries(anchors)) {
        if (isInlineBase64MediaDataUrl(v)) {
          anchors[k as keyof typeof anchors] = '';
        }
      }
      ac.anchors = anchors;
    }
    next.avatarConfig = ac;
  }
  if (next.metadata !== undefined) {
    next.metadata = stripInlineBase64Deep(next.metadata, { deleteStringKey: false });
  }
  return stripInlineBase64Deep(next, { deleteStringKey: false });
}

export function sanitizeMessageForCloud(msg: ChatMessage): ChatMessage {
  const raw = msg as ChatMessage & { voice_note?: unknown; metadata?: unknown };
  const next: ChatMessage & { voice_note?: unknown; metadata?: unknown } = { ...msg };
  if (next.voiceNote && typeof next.voiceNote === 'object') {
    const vn = { ...next.voiceNote };
    if (isInlineBase64MediaDataUrl(vn.audioDataUrl)) {
      delete vn.audioDataUrl;
    }
    if (isInlineBase64MediaDataUrl(vn.audioUrl)) {
      delete vn.audioUrl;
    }
    next.voiceNote = vn;
  }
  if (next.voice_note && typeof next.voice_note === 'object') {
    const vnSnake = { ...(next.voice_note as Record<string, unknown>) };
    if (isInlineBase64MediaDataUrl(vnSnake.audioDataUrl)) {
      delete vnSnake.audioDataUrl;
    }
    if (isInlineBase64MediaDataUrl(vnSnake.audioUrl)) {
      delete vnSnake.audioUrl;
    }
    if (isInlineBase64MediaDataUrl(vnSnake.audio_url)) {
      delete vnSnake.audio_url;
    }
    next.voice_note = vnSnake;
  }
  if (isInlineBase64MediaDataUrl(next.audioUrl)) {
    delete next.audioUrl;
  }
  if (isInlineBase64MediaDataUrl(next.imageUrl)) {
    delete next.imageUrl;
  }
  if (Array.isArray(next.attachments)) {
    next.attachments = next.attachments.map((att) => {
      const storageUrlStr =
        typeof att.storageUrl === 'string' ? att.storageUrl.trim() : '';
      const safeStorageUrl =
        storageUrlStr && !/^data:/i.test(storageUrlStr) ? storageUrlStr : '';
      return {
        id: String(att.id || ''),
        name: String(att.name || 'attachment'),
        mimeType: String(att.mimeType || 'application/octet-stream'),
        sizeBytes:
          typeof att.sizeBytes === 'number' && Number.isFinite(att.sizeBytes) ? att.sizeBytes : 0,
        ...(safeStorageUrl ? { storageUrl: safeStorageUrl } : {}),
      };
    });
  }
  if (next.metadata !== undefined) {
    next.metadata = stripInlineBase64Deep(next.metadata, { deleteStringKey: true });
  }
  return stripInlineBase64Deep(next, { deleteStringKey: true });
}

export function sanitizeUserSettingsPayloadForCloud(
  payload: CloudUserSettingsPayload
): CloudUserSettingsPayload {
  return stripInlineBase64Deep(payload, { deleteStringKey: false });
}

export interface SupabaseCommunitySoulRow {
  id: string;
  author_user_id: string | null;
  author_handle: string;
  soul_name: string;
  category: string;
  featured: boolean;
  likes: number;
  downloads: number;
  soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'>;
  created_at: string;
  updated_at: string;
}

/**
 * Non-secret settings JSONB persisted in `public.user_settings`.
 * Sensitive credentials (GitHub PAT, webhook Bearer token, Google OAuth tokens, Gemini API keys)
 * and local file contents are strictly excluded and kept only in local browser storage.
 * Legacy list fields remain optional for backward-compatible hydration & migration.
 */
export interface CloudUserSettingsPayload {
  appSettings: AppSettings;
  timeZone?: string;
  timezone?: string;
  chatModel?: string;
  connectors: {
    icsCalendar: {
      url: string;
      label: string;
      lastSynced?: number;
    };
    github: {
      username: string;
      lastSynced?: number;
    };
    customWebhook: {
      url: string;
      lastSynced?: number;
    };
  };
  perSoulPermissions: Record<string, SoulServicePermissions>;
  activeSoulId: string;
  activeGroupId: string | null;
  activePersonaId: string;
  // Legacy optional blobs retained only for one-time promotion into dedicated tables
  personas?: UserPersona[];
  shortcuts?: ChatShortcut[];
  memories?: MemoryItem[];
  diaries?: DiaryEntry[];
  journals?: JournalEntry[];
  calendarEvents?: CalendarEvent[];
  branches?: ChatBranch[];
}

export interface SupabaseUserSettingsRow {
  user_id: string;
  settings: CloudUserSettingsPayload;
  updated_at: string;
}

export interface CloudStateSnapshot {
  souls: Soul[];
  threads: Record<string, ChatMessage[]>;
  groups: GroupRoom[];
  mindMaps: Record<string, MindMapState>;
  memories?: MemoryItem[];
  journals?: JournalEntry[];
  diaries?: DiaryEntry[];
  calendarEvents?: CalendarEvent[];
  branches?: ChatBranch[];
  personas?: UserPersona[];
  shortcuts?: ChatShortcut[];
  settingsRow: CloudUserSettingsPayload | null;
}

export interface JoinedSupabaseSoulRow extends SupabaseSoulRow {
  mind_maps?: SupabaseMindMapRow[] | SupabaseMindMapRow | null;
  memories?: SupabaseMemoryRow[] | null;
  diaries?: SupabaseDiaryRow[] | null;
  calendar_events?: SupabaseCalendarEventRow[] | null;
  chat_branches?: SupabaseChatBranchRow[] | null;
}

export interface DeserializedSoulJoinResult {
  soul: Soul;
  memories: MemoryItem[];
  diaries: DiaryEntry[];
  calendarEvents: CalendarEvent[];
  branches: ChatBranch[];
}

export interface BootCloudSnapshot {
  souls: Soul[];
  groups: GroupRoom[];
  personas: UserPersona[];
  shortcuts: ChatShortcut[];
  settingsRow: CloudUserSettingsPayload | null;
  activeSoulId: string;
}

export interface MigrationPlan {
  soulsToUpsert: SupabaseSoulRow[];
  mindMapsToUpsert: SupabaseMindMapRow[];
  messagesToUpsert: SupabaseMessageRow[];
  groupsToUpsert: SupabaseGroupRow[];
  groupMessagesToUpsert: SupabaseGroupMessageRow[];
  memoriesToUpsert: SupabaseMemoryRow[];
  journalsToUpsert: SupabaseJournalRow[];
  diariesToUpsert: SupabaseDiaryRow[];
  calendarEventsToUpsert: SupabaseCalendarEventRow[];
  branchesToUpsert: SupabaseChatBranchRow[];
  personasToUpsert: SupabasePersonaRow[];
  mergedSettings: CloudUserSettingsPayload | null;
  totalItems: number;
}

function toIso(ms?: number): string {
  const safe = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : Date.now();
  return new Date(safe).toISOString();
}

function parseMs(iso?: string | null, fallback = Date.now()): number {
  if (!iso) return fallback;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function serializeSoulRow(userId: string, soul: Soul): SupabaseSoulRow {
  const sanitized = sanitizeSoulForCloud(soul);
  const normalized: Soul = {
    ...sanitized,
    category: sanitized.category || 'Creative',
    permissions: {
      ...DEFAULT_SOUL_PERMISSIONS,
      ...(sanitized.permissions || {}),
    },
    mindMap: normalizeMindMap(sanitized.mindMap, sanitized.updatedAt || Date.now()),
  };
  return {
    id: soul.id,
    user_id: userId,
    name: soul.name,
    category: normalized.category,
    data: normalized,
    created_at: toIso(soul.createdAt),
    updated_at: toIso(soul.updatedAt),
  };
}

export function deserializeSoulRow(row: Partial<SupabaseSoulRow>): Soul | null {
  if (!row.data || typeof row.data !== 'object') return null;
  const raw = row.data as Soul;
  const id = String(raw.id || row.id || '').trim();
  const name = String(raw.name || row.name || '').trim();
  if (!id || !name) return null;

  const createdMs =
    typeof raw.createdAt === 'number' ? raw.createdAt : parseMs(row.created_at);
  const updatedMs =
    typeof raw.updatedAt === 'number' ? raw.updatedAt : parseMs(row.updated_at, createdMs);

  return {
    ...raw,
    id,
    name,
    category: String(raw.category || row.category || 'Creative'),
    proactive: {
      actOnItsOwn: Boolean(raw.proactive?.actOnItsOwn),
      directive: String(
        raw.proactive?.directive ||
          'Send occasional brief, thoughtful check-ins based on recent topics.'
      ),
      outreachDirective: String(
        raw.proactive?.outreachDirective ||
          raw.proactive?.directive ||
          ''
      ),
      frequencyMinutes:
        typeof raw.proactive?.frequencyMinutes === 'number' &&
        Number.isFinite(raw.proactive.frequencyMinutes)
          ? raw.proactive.frequencyMinutes
          : 0,
      quietStart: String(raw.proactive?.quietStart || '23:00'),
      quietEnd: String(raw.proactive?.quietEnd || '07:30'),
      sleepStart: String(raw.proactive?.sleepStart || '23:30'),
      wakeTime: String(raw.proactive?.wakeTime || '07:30'),
      allowVoiceNotes: Boolean(raw.proactive?.allowVoiceNotes),
      voiceNoteFrequency: normalizeVoiceNoteFrequency(
        raw.proactive?.voiceNoteFrequency,
        'occasional'
      ),
      allowCalls: Boolean(raw.proactive?.allowCalls),
      autoDiaryEnabled:
        typeof raw.proactive?.autoDiaryEnabled === 'boolean'
          ? raw.proactive.autoDiaryEnabled
          : true,
      googleCalendarSync: Boolean(raw.proactive?.googleCalendarSync),
      autoTrackPrune:
        typeof raw.proactive?.autoTrackPrune === 'boolean'
          ? raw.proactive.autoTrackPrune
          : true,
    },
    mindMap: normalizeMindMap(raw.mindMap, updatedMs),
    permissions: {
      ...DEFAULT_SOUL_PERMISSIONS,
      ...(raw.permissions || {}),
    },
    createdAt: createdMs,
    updatedAt: updatedMs,
  };
}

export function deserializeJoinedSoulRow(
  row: Partial<JoinedSupabaseSoulRow>
): DeserializedSoulJoinResult | null {
  const baseSoul = deserializeSoulRow(row);
  if (!baseSoul) return null;

  const rawMindMaps = row.mind_maps;
  const mindMapRow = Array.isArray(rawMindMaps) ? rawMindMaps[0] : rawMindMaps;
  const parsedMindMap = mindMapRow ? deserializeMindMapRow(mindMapRow) : null;

  const soul: Soul = parsedMindMap
    ? {
        ...baseSoul,
        mindMap: normalizeMindMap(parsedMindMap, parsedMindMap.lastUpdatedAt),
      }
    : baseSoul;

  const memories = (Array.isArray(row.memories) ? row.memories : [])
    .map(deserializeMemoryRow)
    .filter((m): m is MemoryItem => Boolean(m))
    .sort((a, b) => b.createdAt - a.createdAt);

  const diaries = (Array.isArray(row.diaries) ? row.diaries : [])
    .map(deserializeDiaryRow)
    .filter((d): d is DiaryEntry => Boolean(d))
    .sort((a, b) => b.createdAt - a.createdAt);

  const calendarEvents = (Array.isArray(row.calendar_events) ? row.calendar_events : [])
    .map(deserializeCalendarEventRow)
    .filter((c): c is CalendarEvent => Boolean(c))
    .sort((a, b) => a.dateTimeISO.localeCompare(b.dateTimeISO));

  const branches = (Array.isArray(row.chat_branches) ? row.chat_branches : [])
    .map(deserializeChatBranchRow)
    .filter((b): b is ChatBranch => Boolean(b))
    .sort((a, b) => b.createdAt - a.createdAt);

  return {
    soul,
    memories,
    diaries,
    calendarEvents,
    branches,
  };
}

function normalizeVoiceNote(
  raw: unknown,
  options?: { preferUrlOnly?: boolean }
): VoiceNoteAttachment | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Record<string, unknown>;
  const audioUrl = typeof v.audioUrl === 'string' && v.audioUrl.trim() ? v.audioUrl.trim() : '';
  const audioDataUrl =
    typeof v.audioDataUrl === 'string' && v.audioDataUrl.trim() ? v.audioDataUrl.trim() : '';
  const transcript = typeof v.transcript === 'string' ? v.transcript : '';
  const durationSec = typeof v.durationSec === 'number' && Number.isFinite(v.durationSec) ? v.durationSec : 0;
  const voiceName = typeof v.voiceName === 'string' ? v.voiceName : '';

  if (!audioUrl && !audioDataUrl && !transcript && durationSec <= 0 && !voiceName) return undefined;

  const includeDataUrl = Boolean(audioDataUrl) && !(options?.preferUrlOnly && audioUrl);

  return {
    ...(audioUrl ? { audioUrl } : {}),
    ...(includeDataUrl ? { audioDataUrl } : {}),
    durationSec,
    transcript,
    voiceName,
  };
}

export function serializeSoulMetadataPatch(
  soul: Soul,
  options?: { includePortrait?: boolean }
): {
  name: string;
  category: string;
  metadataPatch: Record<string, unknown>;
  updatedAtIso: string;
} {
  const includePortrait = options?.includePortrait ?? false;
  const sanitized = sanitizeSoulForCloud(soul);
  const normalized: Soul = {
    ...sanitized,
    category: sanitized.category || 'Creative',
    permissions: {
      ...DEFAULT_SOUL_PERMISSIONS,
      ...(sanitized.permissions || {}),
    },
    mindMap: normalizeMindMap(sanitized.mindMap, sanitized.updatedAt || Date.now()),
  };

  const {
    avatarUrl,
    avatarConfig,
    mindMap: _ignoredMindMap,
    ...restSoul
  } = normalized;

  const {
    portraitUrl,
    ...restAvatarConfig
  } = avatarConfig;

  const metadataPatch: Record<string, unknown> = stripInlineBase64Deep(
    {
      ...restSoul,
      avatarConfig: includePortrait
        ? avatarConfig
        : restAvatarConfig,
      ...(includePortrait ? { avatarUrl } : {}),
    },
    { deleteStringKey: false }
  );

  return {
    name: normalized.name,
    category: normalized.category,
    metadataPatch,
    updatedAtIso: toIso(normalized.updatedAt),
  };
}

export function mergeMetadataPatchWithExistingSoulData(
  existingData: Record<string, unknown> | null | undefined,
  metadataPatch: Record<string, unknown>,
  fallbackSoul?: Soul
): Record<string, unknown> {
  const sanitizedFallback = fallbackSoul ? sanitizeSoulForCloud(fallbackSoul) : undefined;
  const existing = existingData && typeof existingData === 'object' ? existingData : {};
  const existingAvatarConfig =
    existing.avatarConfig && typeof existing.avatarConfig === 'object'
      ? (existing.avatarConfig as Record<string, unknown>)
      : {};
  const patchAvatarConfig =
    metadataPatch.avatarConfig && typeof metadataPatch.avatarConfig === 'object'
      ? (metadataPatch.avatarConfig as Record<string, unknown>)
      : undefined;

  const preservedAvatarUrl =
    'avatarUrl' in metadataPatch
      ? metadataPatch.avatarUrl
      : 'avatarUrl' in existing
        ? existing.avatarUrl
        : sanitizedFallback?.avatarUrl;

  const preservedPortraitUrl =
    patchAvatarConfig && 'portraitUrl' in patchAvatarConfig
      ? patchAvatarConfig.portraitUrl
      : 'portraitUrl' in existingAvatarConfig
        ? existingAvatarConfig.portraitUrl
        : sanitizedFallback?.avatarConfig?.portraitUrl;

  const preservedMindMap =
    'mindMap' in metadataPatch
      ? metadataPatch.mindMap
      : 'mindMap' in existing
        ? existing.mindMap
        : sanitizedFallback?.mindMap;

  const mergedAvatarConfig: Record<string, unknown> = {
    ...existingAvatarConfig,
    ...(patchAvatarConfig || {}),
    ...(preservedPortraitUrl !== undefined ? { portraitUrl: preservedPortraitUrl } : {}),
  };

  return stripInlineBase64Deep(
    {
      ...existing,
      ...metadataPatch,
      avatarConfig: mergedAvatarConfig,
      ...(preservedAvatarUrl !== undefined ? { avatarUrl: preservedAvatarUrl } : {}),
      ...(preservedMindMap !== undefined ? { mindMap: preservedMindMap } : {}),
    },
    { deleteStringKey: false }
  );
}

export function normalizeAudioDurationInteger(duration: unknown): number | null {
  if (duration === null || duration === undefined || duration === '') return null;
  const num = Number(duration);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num);
}

export function serializeMessageRow(
  userId: string,
  soulId: string,
  msg: ChatMessage
): SupabaseMessageRow {
  const sanitizedMsg = sanitizeMessageForCloud(msg);
  const normalizedVoiceNote = normalizeVoiceNote(sanitizedMsg.voiceNote, { preferUrlOnly: true });
  const { voiceNote: _ignoredVoiceNote, ...restMsg } = sanitizedMsg;
  const resolvedAudioUrl =
    normalizedVoiceNote?.audioUrl ||
    (typeof sanitizedMsg.audioUrl === 'string' && sanitizedMsg.audioUrl.trim() ? sanitizedMsg.audioUrl.trim() : '');
  const resolvedDuration = normalizeAudioDurationInteger(normalizedVoiceNote?.durationSec);
  const includeOptionalAudio = Boolean(resolvedAudioUrl) || resolvedDuration !== null;
  return {
    id: msg.id,
    user_id: userId,
    soul_id: soulId,
    role: msg.role === 'soul' ? 'soul' : 'user',
    content: getActiveMessageText(msg),
    voice_note: normalizedVoiceNote ?? null,
    ...(resolvedAudioUrl ? { audio_url: resolvedAudioUrl } : {}),
    ...(includeOptionalAudio ? { audio_duration: resolvedDuration } : {}),
    data: {
      ...restMsg,
      ...(normalizedVoiceNote ? { voiceNote: normalizedVoiceNote } : {}),
    },
    created_at: toIso(msg.createdAt),
  };
}

export function deserializeMessageRow(row: Partial<SupabaseMessageRow>): ChatMessage | null {
  const colAudioUrl =
    typeof row.audio_url === 'string' && row.audio_url.trim() ? row.audio_url.trim() : '';
  const colDuration =
    typeof row.audio_duration === 'number' && Number.isFinite(row.audio_duration)
      ? row.audio_duration
      : undefined;

  if (row.data && typeof row.data === 'object') {
    const raw = row.data as ChatMessage & { voice_note?: unknown };
    const id = String(raw.id || row.id || '').trim();
    if (!id) return null;
    const createdMs =
      typeof raw.createdAt === 'number' ? raw.createdAt : parseMs(row.created_at);
    const variants =
      Array.isArray(raw.variants) && raw.variants.length > 0
        ? raw.variants.map((v) => String(v ?? ''))
        : [String(row.content || '')];
    const baseVoiceNote = normalizeVoiceNote(row.voice_note ?? raw.voiceNote ?? raw.voice_note);
    const voiceNote: VoiceNoteAttachment | undefined = baseVoiceNote
      ? {
          ...baseVoiceNote,
          ...(colAudioUrl && !baseVoiceNote.audioUrl ? { audioUrl: colAudioUrl } : {}),
          ...(colDuration !== undefined && (!baseVoiceNote.durationSec || baseVoiceNote.durationSec <= 0)
            ? { durationSec: colDuration }
            : {}),
        }
      : colAudioUrl
        ? {
            audioUrl: colAudioUrl,
            durationSec: colDuration ?? 0,
            transcript: variants[0] || String(row.content || ''),
            voiceName: '',
          }
        : undefined;
    const resolvedAudioUrl =
      (typeof raw.audioUrl === 'string' && raw.audioUrl.trim()) ||
      voiceNote?.audioUrl ||
      colAudioUrl ||
      undefined;
    const { voice_note: _ignoredSnake, ...cleanRaw } = raw;
    const cleanCallTranscript =
      typeof cleanRaw.callTranscript === 'string' && cleanRaw.callTranscript.trim()
        ? cleanRaw.callTranscript.trim()
        : undefined;
    const cleanCallDurationSec =
      typeof cleanRaw.callDurationSec === 'number' && Number.isFinite(cleanRaw.callDurationSec)
        ? Math.max(0, Math.round(cleanRaw.callDurationSec))
        : undefined;
    return {
      ...cleanRaw,
      id,
      role: raw.role === 'user' || row.role === 'user' ? 'user' : 'soul',
      variants,
      activeVariantIndex:
        typeof raw.activeVariantIndex === 'number' ? raw.activeVariantIndex : 0,
      createdAt: createdMs,
      ...(resolvedAudioUrl && !cleanRaw.audioUrl && !voiceNote ? { audioUrl: resolvedAudioUrl } : {}),
      ...(voiceNote ? { voiceNote } : {}),
      ...(cleanCallTranscript ? { callTranscript: cleanCallTranscript } : {}),
      ...(cleanCallDurationSec !== undefined ? { callDurationSec: cleanCallDurationSec } : {}),
    };
  }

  if (!row.id) return null;
  const baseFallbackVoice = normalizeVoiceNote(row.voice_note);
  const fallbackVoiceNote: VoiceNoteAttachment | undefined = baseFallbackVoice
    ? baseFallbackVoice
    : colAudioUrl
      ? {
          audioUrl: colAudioUrl,
          durationSec: colDuration ?? 0,
          transcript: String(row.content || ''),
          voiceName: '',
        }
      : undefined;
  return {
    id: String(row.id),
    role: row.role === 'user' ? 'user' : 'soul',
    variants: [String(row.content || '')],
    activeVariantIndex: 0,
    createdAt: parseMs(row.created_at),
    ...(fallbackVoiceNote ? { voiceNote: fallbackVoiceNote } : {}),
  };
}

export function serializeGroupRow(userId: string, group: GroupRoom): SupabaseGroupRow {
  const { messages: _ignoredMessages, ...groupMeta } = group;
  return {
    id: group.id,
    user_id: userId,
    title: group.title,
    data: groupMeta,
    created_at: toIso(group.updatedAt),
    updated_at: toIso(group.updatedAt),
  };
}

export function deserializeGroupRow(
  row: Partial<SupabaseGroupRow>,
  messages: ChatMessage[] = []
): GroupRoom | null {
  if (!row.data || typeof row.data !== 'object') return null;
  const meta = row.data as Omit<GroupRoom, 'messages'>;
  const id = String(meta.id || row.id || '').trim();
  const title = String(meta.title || row.title || '').trim();
  if (!id || !title) return null;

  return {
    id,
    title,
    soulIds: Array.isArray(meta.soulIds) ? meta.soulIds.map(String) : [],
    backstory: String(meta.backstory || ''),
    directive: String(meta.directive || ''),
    scenario: String(meta.scenario || ''),
    turnMode:
      meta.turnMode === 'round-robin' || meta.turnMode === 'manual' ? meta.turnMode : 'auto',
    focusSoulId: meta.focusSoulId ? String(meta.focusSoulId) : null,
    messages,
    updatedAt:
      typeof meta.updatedAt === 'number' ? meta.updatedAt : parseMs(row.updated_at),
  };
}

export function serializeGroupMessageRow(
  userId: string,
  groupId: string,
  msg: ChatMessage
): SupabaseGroupMessageRow {
  const sanitizedMsg = sanitizeMessageForCloud(msg);
  return {
    id: msg.id,
    user_id: userId,
    group_id: groupId,
    role: msg.role === 'soul' ? 'soul' : 'user',
    speaker_soul_id: msg.speakerSoulId || null,
    content: getActiveMessageText(msg),
    data: sanitizedMsg,
    created_at: toIso(msg.createdAt),
  };
}

export function deserializeGroupMessageRow(
  row: Partial<SupabaseGroupMessageRow>
): ChatMessage | null {
  const msg = deserializeMessageRow(row);
  if (!msg) return null;
  if (!msg.speakerSoulId && row.speaker_soul_id) {
    return { ...msg, speakerSoulId: String(row.speaker_soul_id) };
  }
  return msg;
}

export function serializeMindMapRow(
  userId: string,
  soulId: string,
  mindMap: MindMapState
): SupabaseMindMapRow {
  const normalized = normalizeMindMap(mindMap, mindMap.lastUpdatedAt || Date.now());
  return {
    user_id: userId,
    soul_id: soulId,
    mind_map: normalized,
    updated_at: toIso(normalized.lastUpdatedAt),
  };
}

export function deserializeMindMapRow(row: Partial<SupabaseMindMapRow>): MindMapState | null {
  if (!row.mind_map || typeof row.mind_map !== 'object') return null;
  const fallbackMs = parseMs(row.updated_at);
  return normalizeMindMap(row.mind_map, fallbackMs);
}

export function serializeMemoryRow(userId: string, item: MemoryItem): SupabaseMemoryRow {
  const createdIso = toIso(item.createdAt);
  const updatedIso = toIso(item.updatedAt ?? item.createdAt);
  return {
    id: item.id,
    user_id: userId,
    soul_id: item.soulId,
    summary: String(item.summary || ''),
    category: item.category || 'fact',
    tier: item.tier || 'medium',
    importance: item.importance === 1 || item.importance === 3 ? item.importance : 2,
    pinned: Boolean(item.pinned),
    embedding: Array.isArray(item.embedding) ? item.embedding : null,
    created_at: createdIso,
    updated_at: updatedIso,
  };
}

export function deserializeMemoryRow(row: Partial<SupabaseMemoryRow>): MemoryItem | null {
  const id = String(row.id || '').trim();
  const soulId = String(row.soul_id || '').trim();
  if (!id || !soulId) return null;
  const category: MemoryCategory =
    row.category === 'episode' || row.category === 'preference' || row.category === 'relationship'
      ? row.category
      : 'fact';
  const tier: MemoryTier =
    row.tier === 'long' ||
    row.tier === 'cascaded' ||
    row.tier === 'archived_lorebook' ||
    row.tier === 'rolled_into_diary'
      ? row.tier
      : 'medium';
  const imp = row.importance === 1 || row.importance === 3 ? row.importance : 2;
  const createdAt = parseMs(row.created_at);
  const updatedAt = row.updated_at ? parseMs(row.updated_at, createdAt) : createdAt;
  return {
    id,
    soulId,
    summary: String(row.summary || ''),
    category,
    tier,
    importance: imp,
    pinned: Boolean(row.pinned),
    ...(Array.isArray(row.embedding) ? { embedding: row.embedding.map(Number) } : {}),
    createdAt,
    ...(updatedAt !== createdAt ? { updatedAt } : {}),
  };
}

export function serializeJournalRow(userId: string, entry: JournalEntry): SupabaseJournalRow {
  const iso = toIso(entry.createdAt);
  const safePhotoUrl =
    entry.photoUrl && !isInlineBase64MediaDataUrl(entry.photoUrl) ? String(entry.photoUrl) : null;
  return {
    id: entry.id,
    user_id: userId,
    soul_id: String(entry.soulId || 'global').trim() || 'global',
    title: String(entry.title || ''),
    keywords: Array.isArray(entry.keywords) ? entry.keywords.map(String) : [],
    content: String(entry.content || ''),
    photo_url: safePhotoUrl,
    pinned_always: Boolean(entry.pinnedAlways),
    created_at: iso,
    updated_at: iso,
  };
}

export function deserializeJournalRow(row: Partial<SupabaseJournalRow>): JournalEntry | null {
  const id = String(row.id || '').trim();
  const title = String(row.title || '').trim();
  if (!id || !title) return null;
  return {
    id,
    soulId: String(row.soul_id || 'global').trim() || 'global',
    title,
    keywords: Array.isArray(row.keywords) ? row.keywords.map(String) : [],
    content: String(row.content || ''),
    ...(row.photo_url ? { photoUrl: String(row.photo_url) } : {}),
    pinnedAlways: Boolean(row.pinned_always),
    createdAt: parseMs(row.created_at),
  };
}

export function serializeDiaryRow(userId: string, entry: DiaryEntry): SupabaseDiaryRow {
  const iso = toIso(entry.createdAt);
  return {
    id: entry.id,
    user_id: userId,
    soul_id: entry.soulId,
    date_str: String(entry.dateStr || ''),
    title: String(entry.title || ''),
    entry: String(entry.entry || ''),
    mood: String(entry.mood || ''),
    created_at: iso,
    updated_at: iso,
  };
}

export function deserializeDiaryRow(row: Partial<SupabaseDiaryRow>): DiaryEntry | null {
  const id = String(row.id || '').trim();
  const soulId = String(row.soul_id || '').trim();
  if (!id || !soulId) return null;
  return {
    id,
    soulId,
    dateStr: String(row.date_str || ''),
    title: String(row.title || ''),
    entry: String(row.entry || ''),
    mood: String(row.mood || ''),
    createdAt: parseMs(row.created_at),
  };
}

export function serializeCalendarEventRow(
  userId: string,
  ev: CalendarEvent
): SupabaseCalendarEventRow {
  const nowIso = new Date().toISOString();
  return {
    id: ev.id,
    user_id: userId,
    soul_id: ev.soulId,
    title: String(ev.title || ''),
    date_time_iso: String(ev.dateTimeISO || nowIso),
    notes: String(ev.notes || ''),
    source: ev.source === 'google' ? 'google' : 'local',
    google_event_id: ev.googleEventId ? String(ev.googleEventId) : null,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

export function deserializeCalendarEventRow(
  row: Partial<SupabaseCalendarEventRow>
): CalendarEvent | null {
  const id = String(row.id || '').trim();
  const soulId = String(row.soul_id || '').trim();
  if (!id || !soulId) return null;
  return {
    id,
    soulId,
    title: String(row.title || ''),
    dateTimeISO: String(row.date_time_iso || ''),
    notes: String(row.notes || ''),
    source: row.source === 'google' ? 'google' : 'local',
    ...(row.google_event_id ? { googleEventId: String(row.google_event_id) } : {}),
  };
}

export function serializeChatBranchRow(
  userId: string,
  branch: ChatBranch
): SupabaseChatBranchRow {
  const iso = toIso(branch.createdAt);
  return {
    id: branch.id,
    user_id: userId,
    soul_id: branch.soulId,
    title: String(branch.title || 'Saved thread'),
    messages: Array.isArray(branch.messages) ? branch.messages.map(sanitizeMessageForCloud) : [],
    created_at: iso,
    updated_at: iso,
  };
}

export function deserializeChatBranchRow(
  row: Partial<SupabaseChatBranchRow>
): ChatBranch | null {
  const id = String(row.id || '').trim();
  const soulId = String(row.soul_id || '').trim();
  if (!id || !soulId) return null;
  return {
    id,
    soulId,
    title: String(row.title || 'Saved thread'),
    messages: Array.isArray(row.messages) ? (row.messages as ChatMessage[]) : [],
    createdAt: parseMs(row.created_at),
  };
}

export function serializePersonaRow(userId: string, persona: UserPersona): SupabasePersonaRow {
  const nowIso = new Date().toISOString();
  const safeAvatarUrl =
    persona.avatarUrl && !isInlineBase64MediaDataUrl(persona.avatarUrl)
      ? String(persona.avatarUrl)
      : null;
  return {
    id: persona.id,
    user_id: userId,
    name: String(persona.name || 'User'),
    pronouns: String(persona.pronouns || 'they/them'),
    bio: String(persona.bio || ''),
    avatar_url: safeAvatarUrl,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

export function deserializePersonaRow(row: Partial<SupabasePersonaRow>): UserPersona | null {
  const id = String(row.id || '').trim();
  if (!id) return null;
  return {
    id,
    name: String(row.name || 'User'),
    pronouns: String(row.pronouns || 'they/them'),
    bio: String(row.bio || ''),
    ...(row.avatar_url ? { avatarUrl: String(row.avatar_url) } : {}),
  };
}

/**
 * Strips any sensitive tokens, bearer secrets, or local-only file blobs before syncing
 * user preferences and studio metadata to `public.user_settings`.
 * Lists (memories, diaries, journals, calendarEvents, branches, personas, shortcuts)
 * are stored in their dedicated Postgres tables rather than packed into `user_settings`.
 */
function normalizeAppSettingsModels(
  settings: Partial<AppSettings> | undefined,
  fallback: AppSettings
): AppSettings {
  const merged = {
    ...fallback,
    ...(settings || {}),
  };
  return {
    ...merged,
    model: normalizeTextModel(merged.model),
    ...(merged.visionModel ? { visionModel: normalizeTextModel(merged.visionModel) } : {}),
    ttsModel: normalizeTtsModel(merged.ttsModel),
    liveCallModel: normalizeLiveModel(merged.liveCallModel),
    embeddingModel: normalizeEmbeddingModel(merged.embeddingModel),
  };
}

export function sanitizeUserSettingsForCloud(state: SoulEngineState): CloudUserSettingsPayload {
  const perSoulPermissions: Record<string, SoulServicePermissions> = {};
  for (const soul of state.souls) {
    perSoulPermissions[soul.id] = {
      ...DEFAULT_SOUL_PERMISSIONS,
      ...(soul.permissions || {}),
    };
  }

  const detectedTimeZone =
    state.settings.timeZone ||
    (typeof Intl !== 'undefined' && Intl.DateTimeFormat
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : 'America/Guyana') ||
    'America/Guyana';

  const normalizedSettings = normalizeAppSettingsModels(state.settings, state.settings);
  const personal = state.personalContext;
  return sanitizeUserSettingsPayloadForCloud({
    appSettings: {
      ...normalizedSettings,
      timeZone: detectedTimeZone,
    },
    timeZone: detectedTimeZone,
    timezone: detectedTimeZone,
    chatModel: normalizedSettings.model,
    connectors: {
      icsCalendar: {
        url: String(personal?.icsCalendar?.url || '').trim(),
        label: String(personal?.icsCalendar?.label || '').trim(),
        ...(typeof personal?.icsCalendar?.lastSynced === 'number'
          ? { lastSynced: personal.icsCalendar.lastSynced }
          : {}),
      },
      github: {
        username: String(personal?.github?.username || '').trim(),
        ...(typeof personal?.github?.lastSynced === 'number'
          ? { lastSynced: personal.github.lastSynced }
          : {}),
      },
      customWebhook: {
        url: String(personal?.customWebhook?.url || '').trim(),
        ...(typeof personal?.customWebhook?.lastSynced === 'number'
          ? { lastSynced: personal.customWebhook.lastSynced }
          : {}),
      },
    },
    perSoulPermissions,
    activeSoulId: state.activeSoulId,
    activeGroupId: state.activeGroupId,
    activePersonaId: state.activePersonaId,
  });
}

function mergeById<T extends { id: string }>(remote: T[] = [], secondary: T[] = []): T[] {
  const seen = new Set(remote.map((item) => item.id));
  const extra = secondary.filter((item) => !seen.has(item.id));
  return [...remote, ...extra];
}

/**
 * Merges synced cloud state with browser-local state while preserving sensitive local tokens
 * (`github.token`, `customWebhook.bearerToken`, `localNotes`, cached connector payloads).
 * Reads dedicated normalized tables first, seamlessly folding in any legacy arrays stored
 * in `user_settings.settings` from older deployments.
 */
export function hydrateCloudStateIntoLocal(
  remote: CloudStateSnapshot,
  localState: SoulEngineState,
  options?: {
    pendingMessageIds?: ReadonlySet<string>;
    nowMs?: number;
  }
): SoulEngineState {
  const remoteSettings = remote.settingsRow;

  const souls = remote.souls.map((soul) => {
    const cloudMap = remote.mindMaps[soul.id];
    const cloudPerms = remoteSettings?.perSoulPermissions?.[soul.id];
    return {
      ...soul,
      mindMap: cloudMap ? normalizeMindMap(cloudMap, cloudMap.lastUpdatedAt) : soul.mindMap,
      permissions: {
        ...DEFAULT_SOUL_PERMISSIONS,
        ...(soul.permissions || {}),
        ...(cloudPerms || {}),
      },
    };
  });

  const localPersonal: PersonalContextHubState = localState.personalContext || {
    icsCalendar: { url: '', label: '', cachedEvents: [] },
    github: { username: '', token: '' },
    localNotes: [],
    customWebhook: { url: '', bearerToken: '' },
  };

  const personalContext: PersonalContextHubState = {
    icsCalendar: {
      ...localPersonal.icsCalendar,
      url: remoteSettings?.connectors?.icsCalendar?.url || localPersonal.icsCalendar.url,
      label: remoteSettings?.connectors?.icsCalendar?.label || localPersonal.icsCalendar.label || '',
      lastSynced:
        remoteSettings?.connectors?.icsCalendar?.lastSynced ?? localPersonal.icsCalendar.lastSynced,
    },
    github: {
      ...localPersonal.github,
      username: remoteSettings?.connectors?.github?.username || localPersonal.github.username,
      lastSynced:
        remoteSettings?.connectors?.github?.lastSynced ?? localPersonal.github.lastSynced,
      token: localPersonal.github.token || '',
    },
    localNotes: localPersonal.localNotes || [],
    customWebhook: {
      ...localPersonal.customWebhook,
      url: remoteSettings?.connectors?.customWebhook?.url || localPersonal.customWebhook.url,
      lastSynced:
        remoteSettings?.connectors?.customWebhook?.lastSynced ??
        localPersonal.customWebhook.lastSynced,
      bearerToken: localPersonal.customWebhook.bearerToken || '',
    },
  };

  const activeSoulId =
    remoteSettings?.activeSoulId && souls.some((s) => s.id === remoteSettings.activeSoulId)
      ? remoteSettings.activeSoulId
      : souls[0]?.id || '';

  const activeGroupId =
    remoteSettings?.activeGroupId &&
    remote.groups.some((g) => g.id === remoteSettings.activeGroupId)
      ? remoteSettings.activeGroupId
      : null;

  const mergedPersonas = mergeById(remote.personas || [], remoteSettings?.personas || []);
  const personas = mergedPersonas.length > 0 ? mergedPersonas : localState.personas;

  const activePersonaId =
    remoteSettings?.activePersonaId &&
    personas.some((p) => p.id === remoteSettings.activePersonaId)
      ? remoteSettings.activePersonaId
      : personas[0]?.id || localState.activePersonaId;

  const mergedShortcuts = mergeById(remote.shortcuts || [], remoteSettings?.shortcuts || []);
  const shortcuts = mergedShortcuts.length > 0 ? mergedShortcuts : localState.shortcuts;

  const memories =
    remote.memories !== undefined
      ? mergeById(remote.memories, remoteSettings?.memories || [])
      : (remoteSettings?.memories ?? localState.memories);

  const diaries =
    remote.diaries !== undefined
      ? mergeById(remote.diaries, remoteSettings?.diaries || [])
      : (remoteSettings?.diaries ?? localState.diaries);

  const journals =
    remote.journals !== undefined
      ? mergeById(remote.journals, remoteSettings?.journals || [])
      : (remoteSettings?.journals ?? localState.journals);

  const calendarEvents =
    remote.calendarEvents !== undefined
      ? mergeById(remote.calendarEvents, remoteSettings?.calendarEvents || [])
      : (remoteSettings?.calendarEvents ?? localState.calendarEvents);

  const branches =
    remote.branches !== undefined
      ? mergeById(remote.branches, remoteSettings?.branches || [])
      : (remoteSettings?.branches ?? localState.branches);

  const mergedThreads: Record<string, ChatMessage[]> = {};
  const remoteSoulIds = new Set(souls.map((s) => s.id));
  const threadSoulIds = new Set([
    ...Object.keys(remote.threads || {}),
    ...Object.keys(localState.threads || {}).filter((sid) => remoteSoulIds.has(sid)),
  ]);
  for (const soulId of threadSoulIds) {
    const remoteMsgs = remote.threads?.[soulId] || [];
    const localMsgs = localState.threads?.[soulId] || [];
    const mergedList = mergeMessageListPreservingAudio(localMsgs, remoteMsgs, {
      pendingMessageIds: options?.pendingMessageIds,
      nowMs: options?.nowMs,
    });
    if (mergedList.length > 0 || (remote.threads && soulId in remote.threads)) {
      mergedThreads[soulId] = mergedList;
    }
  }

  return {
    ...localState,
    souls,
    activeSoulId,
    threads: mergedThreads,
    groups: remote.groups,
    activeGroupId,
    personas,
    activePersonaId,
    shortcuts,
    memories,
    diaries,
    journals,
    calendarEvents,
    branches,
    settings: normalizeAppSettingsModels(remoteSettings?.appSettings, localState.settings),
    personalContext,
  };
}

/**
 * Hydrates the lightweight cloud boot snapshot (roster, groups, personas, shortcuts, settings)
 * plus optional active Soul bundle into local state while preserving other Souls' SWR caches
 * and local-only secrets.
 */
export function hydrateBootCloudStateIntoLocal(
  boot: BootCloudSnapshot,
  localState: SoulEngineState,
  activeBundle?: HydratedSoulBundle | null,
  options?: {
    pendingMessageIds?: ReadonlySet<string>;
    nowMs?: number;
  }
): SoulEngineState {
  const remoteSettings = boot.settingsRow;
  const remoteSoulIds = new Set(boot.souls.map((s) => s.id));

  const souls = boot.souls.map((soul) => {
    const cloudPerms = remoteSettings?.perSoulPermissions?.[soul.id];
    return {
      ...soul,
      permissions: {
        ...DEFAULT_SOUL_PERMISSIONS,
        ...(soul.permissions || {}),
        ...(cloudPerms || {}),
      },
    };
  });

  const localPersonal: PersonalContextHubState = localState.personalContext || {
    icsCalendar: { url: '', label: '', cachedEvents: [] },
    github: { username: '', token: '' },
    localNotes: [],
    customWebhook: { url: '', bearerToken: '' },
  };

  const personalContext: PersonalContextHubState = {
    icsCalendar: {
      ...localPersonal.icsCalendar,
      url: remoteSettings?.connectors?.icsCalendar?.url || localPersonal.icsCalendar.url,
      label: remoteSettings?.connectors?.icsCalendar?.label || localPersonal.icsCalendar.label || '',
      lastSynced:
        remoteSettings?.connectors?.icsCalendar?.lastSynced ?? localPersonal.icsCalendar.lastSynced,
    },
    github: {
      ...localPersonal.github,
      username: remoteSettings?.connectors?.github?.username || localPersonal.github.username,
      lastSynced:
        remoteSettings?.connectors?.github?.lastSynced ?? localPersonal.github.lastSynced,
      token: localPersonal.github.token || '',
    },
    localNotes: localPersonal.localNotes || [],
    customWebhook: {
      ...localPersonal.customWebhook,
      url: remoteSettings?.connectors?.customWebhook?.url || localPersonal.customWebhook.url,
      lastSynced:
        remoteSettings?.connectors?.customWebhook?.lastSynced ??
        localPersonal.customWebhook.lastSynced,
      bearerToken: localPersonal.customWebhook.bearerToken || '',
    },
  };

  const activeSoulId =
    boot.activeSoulId && souls.some((s) => s.id === boot.activeSoulId)
      ? boot.activeSoulId
      : remoteSettings?.activeSoulId && souls.some((s) => s.id === remoteSettings.activeSoulId)
        ? remoteSettings.activeSoulId
        : souls[0]?.id || '';

  const activeGroupId =
    remoteSettings?.activeGroupId &&
    boot.groups.some((g) => g.id === remoteSettings.activeGroupId)
      ? remoteSettings.activeGroupId
      : null;

  const personas = boot.personas.length > 0 ? boot.personas : localState.personas;
  const activePersonaId =
    remoteSettings?.activePersonaId &&
    personas.some((p) => p.id === remoteSettings.activePersonaId)
      ? remoteSettings.activePersonaId
      : personas[0]?.id || localState.activePersonaId;

  const shortcuts = boot.shortcuts.length > 0 ? boot.shortcuts : localState.shortcuts;

  const prunedThreads: Record<string, ChatMessage[]> = {};
  for (const [sid, list] of Object.entries(localState.threads)) {
    if (remoteSoulIds.has(sid)) {
      prunedThreads[sid] = list;
    }
  }

  let nextState: SoulEngineState = {
    ...localState,
    souls,
    activeSoulId,
    threads: prunedThreads,
    groups: boot.groups,
    activeGroupId,
    personas,
    activePersonaId,
    shortcuts,
    memories: localState.memories.filter((m) => remoteSoulIds.has(m.soulId)),
    diaries: localState.diaries.filter((d) => remoteSoulIds.has(d.soulId)),
    journals: localState.journals.filter(
      (j) => j.soulId === 'global' || remoteSoulIds.has(j.soulId)
    ),
    calendarEvents: localState.calendarEvents.filter((c) => remoteSoulIds.has(c.soulId)),
    branches: localState.branches.filter((b) => remoteSoulIds.has(b.soulId)),
    settings: normalizeAppSettingsModels(remoteSettings?.appSettings, localState.settings),
    personalContext,
  };

  if (activeBundle) {
    nextState = mergeSoulBundleIntoState(nextState, activeBundle, {
      preserveAlreadyLoadedOlderMessages: true,
      pendingMessageIds: options?.pendingMessageIds,
      nowMs: options?.nowMs,
    });
    const perms = remoteSettings?.perSoulPermissions?.[activeBundle.soulId];
    if (perms) {
      nextState = {
        ...nextState,
        souls: nextState.souls.map((s) =>
          s.id === activeBundle.soulId
            ? {
                ...s,
                permissions: {
                  ...DEFAULT_SOUL_PERMISSIONS,
                  ...(s.permissions || {}),
                  ...perms,
                },
              }
            : s
        ),
      };
    }
  }

  return nextState;
}

/**
 * Computes a non-destructive local-to-cloud migration diff:
 * uploads local Souls, messages, groups, Mind Maps, and dedicated per-feature items
 * (plus promotes any legacy items found inside remote `user_settings.settings`)
 * without ever overwriting existing rows in the dedicated tables.
 */
export function planLocalToCloudMigration(
  userId: string,
  localState: SoulEngineState,
  remote: CloudStateSnapshot
): MigrationPlan {
  const remoteSoulIds = new Set(remote.souls.map((s) => s.id));
  const knownSoulIds = new Set<string>(remoteSoulIds);
  const soulsToUpsert: SupabaseSoulRow[] = [];
  const mindMapsToUpsert: SupabaseMindMapRow[] = [];

  for (const soul of localState.souls) {
    knownSoulIds.add(soul.id);
    if (!remoteSoulIds.has(soul.id)) {
      soulsToUpsert.push(serializeSoulRow(userId, soul));
    }
    if (!remote.mindMaps[soul.id]) {
      mindMapsToUpsert.push(serializeMindMapRow(userId, soul.id, soul.mindMap));
    }
  }

  const messagesToUpsert: SupabaseMessageRow[] = [];
  for (const [soulId, msgs] of Object.entries(localState.threads)) {
    if (!knownSoulIds.has(soulId)) continue;
    const remoteMsgIds = new Set((remote.threads[soulId] || []).map((m) => m.id));
    for (const msg of msgs) {
      if (!remoteMsgIds.has(msg.id)) {
        messagesToUpsert.push(serializeMessageRow(userId, soulId, msg));
      }
    }
  }

  const remoteGroupsById = new Map(remote.groups.map((g) => [g.id, g]));
  const groupsToUpsert: SupabaseGroupRow[] = [];
  const groupMessagesToUpsert: SupabaseGroupMessageRow[] = [];

  for (const group of localState.groups) {
    const existingGroup = remoteGroupsById.get(group.id);
    if (!existingGroup) {
      groupsToUpsert.push(serializeGroupRow(userId, group));
    }
    const remoteGroupMsgIds = new Set((existingGroup?.messages || []).map((m) => m.id));
    for (const msg of group.messages) {
      if (!remoteGroupMsgIds.has(msg.id)) {
        groupMessagesToUpsert.push(serializeGroupMessageRow(userId, group.id, msg));
      }
    }
  }

  const r = remote.settingsRow;

  // Dedicated tables + legacy settings JSONB fallback promotion
  const remoteMemoryIds = new Set((remote.memories || []).map((m) => m.id));
  const combinedMemories = mergeById(localState.memories, r?.memories || []);
  const memoriesToUpsert = combinedMemories
    .filter((m) => knownSoulIds.has(m.soulId) && !remoteMemoryIds.has(m.id))
    .map((m) => serializeMemoryRow(userId, m));

  const remoteJournalIds = new Set((remote.journals || []).map((j) => j.id));
  const combinedJournals = mergeById(localState.journals, r?.journals || []);
  const journalsToUpsert = combinedJournals
    .filter(
      (j) =>
        (j.soulId === 'global' || knownSoulIds.has(j.soulId)) && !remoteJournalIds.has(j.id)
    )
    .map((j) => serializeJournalRow(userId, j));

  const remoteDiaryIds = new Set((remote.diaries || []).map((d) => d.id));
  const combinedDiaries = mergeById(localState.diaries, r?.diaries || []);
  const diariesToUpsert = combinedDiaries
    .filter((d) => knownSoulIds.has(d.soulId) && !remoteDiaryIds.has(d.id))
    .map((d) => serializeDiaryRow(userId, d));

  const remoteEventIds = new Set((remote.calendarEvents || []).map((c) => c.id));
  const combinedEvents = mergeById(localState.calendarEvents, r?.calendarEvents || []);
  const calendarEventsToUpsert = combinedEvents
    .filter((c) => knownSoulIds.has(c.soulId) && !remoteEventIds.has(c.id))
    .map((c) => serializeCalendarEventRow(userId, c));

  const remoteBranchIds = new Set((remote.branches || []).map((b) => b.id));
  const combinedBranches = mergeById(localState.branches, r?.branches || []);
  const branchesToUpsert = combinedBranches
    .filter((b) => knownSoulIds.has(b.soulId) && !remoteBranchIds.has(b.id))
    .map((b) => serializeChatBranchRow(userId, b));

  const remotePersonaIds = new Set((remote.personas || []).map((p) => p.id));
  const combinedPersonas = mergeById(localState.personas, r?.personas || []);
  const personasToUpsert = combinedPersonas
    .filter((p) => !remotePersonaIds.has(p.id))
    .map((p) => serializePersonaRow(userId, p));

  const localPayload = sanitizeUserSettingsForCloud(localState);
  let mergedSettings: CloudUserSettingsPayload | null = null;

  if (!r) {
    const hasLocalSettingsData =
      localState.souls.length > 0 ||
      localState.memories.length > 0 ||
      localState.journals.length > 0 ||
      localState.diaries.length > 0 ||
      localState.calendarEvents.length > 0 ||
      Boolean(localPayload.connectors.icsCalendar.url) ||
      Boolean(localPayload.connectors.github.username) ||
      Boolean(localPayload.connectors.customWebhook.url);
    if (hasLocalSettingsData) {
      mergedSettings = localPayload;
    }
  } else {
    const permissions = {
      ...localPayload.perSoulPermissions,
      ...(r.perSoulPermissions || {}),
    };

    const connectorsChanged =
      (!r.connectors?.icsCalendar?.url && Boolean(localPayload.connectors.icsCalendar.url)) ||
      (!r.connectors?.github?.username && Boolean(localPayload.connectors.github.username)) ||
      (!r.connectors?.customWebhook?.url && Boolean(localPayload.connectors.customWebhook.url));

    const permsChanged =
      Object.keys(permissions).length !== Object.keys(r.perSoulPermissions || {}).length;

    if (permsChanged || connectorsChanged) {
      mergedSettings = {
        appSettings: r.appSettings
          ? normalizeAppSettingsModels(r.appSettings, localPayload.appSettings)
          : localPayload.appSettings,
        activeSoulId: r.activeSoulId || localPayload.activeSoulId,
        activeGroupId: r.activeGroupId ?? localPayload.activeGroupId,
        activePersonaId: r.activePersonaId || localPayload.activePersonaId,
        perSoulPermissions: permissions,
        connectors: {
          icsCalendar: {
            url: r.connectors?.icsCalendar?.url || localPayload.connectors.icsCalendar.url,
            label: r.connectors?.icsCalendar?.label || localPayload.connectors.icsCalendar.label,
            lastSynced:
              r.connectors?.icsCalendar?.lastSynced ?? localPayload.connectors.icsCalendar.lastSynced,
          },
          github: {
            username: r.connectors?.github?.username || localPayload.connectors.github.username,
            lastSynced:
              r.connectors?.github?.lastSynced ?? localPayload.connectors.github.lastSynced,
          },
          customWebhook: {
            url: r.connectors?.customWebhook?.url || localPayload.connectors.customWebhook.url,
            lastSynced:
              r.connectors?.customWebhook?.lastSynced ??
              localPayload.connectors.customWebhook.lastSynced,
          },
        },
      };
    }
  }

  const totalItems =
    soulsToUpsert.length +
    mindMapsToUpsert.length +
    messagesToUpsert.length +
    groupsToUpsert.length +
    groupMessagesToUpsert.length +
    memoriesToUpsert.length +
    journalsToUpsert.length +
    diariesToUpsert.length +
    calendarEventsToUpsert.length +
    branchesToUpsert.length +
    personasToUpsert.length +
    (mergedSettings ? 1 : 0);

  return {
    soulsToUpsert,
    mindMapsToUpsert,
    messagesToUpsert,
    groupsToUpsert,
    groupMessagesToUpsert,
    memoriesToUpsert,
    journalsToUpsert,
    diariesToUpsert,
    calendarEventsToUpsert,
    branchesToUpsert,
    personasToUpsert,
    mergedSettings,
    totalItems,
  };
}

/**
 * Classifies Supabase / PostgREST errors so transient network failures retry cleanly
 * while auth, RLS policy, missing table, or constraint errors surface immediately.
 */
export function classifySupabaseSyncError(err: unknown): {
  retryable: boolean;
  message: string;
} {
  if (!err || typeof err !== 'object') {
    return { retryable: true, message: String(err || 'Unknown Supabase sync error') };
  }

  const rec = err as Record<string, unknown>;
  const code = String(rec.code || '');
  const status = typeof rec.status === 'number' ? rec.status : undefined;
  const message = String(rec.message || 'Supabase sync error');

  if (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    code === '42501' || // insufficient_privilege / RLS denied
    code === '42P01' || // undefined_table
    code === '42P10' || // invalid ON CONFLICT constraint
    code === '23503' || // foreign_key_violation
    code === '23505' || // unique_violation
    code.startsWith('PGRST')
  ) {
    return { retryable: false, message };
  }

  if (
    status === 408 ||
    status === 429 ||
    (status !== undefined && status >= 500) ||
    /fetch failed|failed to fetch|network|timeout|econnreset|etimedout/i.test(message)
  ) {
    return { retryable: true, message };
  }

  return { retryable: false, message };
}
