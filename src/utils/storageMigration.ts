import {
  DEFAULT_SOUL_PERMISSIONS,
  type AppSettings,
  type CalendarEvent,
  type ChatBranch,
  type ChatMessage,
  type DiaryEntry,
  type GeminiModelId,
  type GroupRoom,
  type JournalEntry,
  type MemoryItem,
  type PersonalContextHubState,
  type ProposedActionState,
  type Soul,
  type SoulEngineMetaState,
  type SoulEngineState,
  type SoulServicePermissions,
} from '../types/soul';
import { normalizeMindMap } from './mindMapEngine';
import { normalizeCoreVoice } from '../constants/geminiVoices';
import {
  normalizeEmbeddingModel,
  normalizeLiveModel,
  normalizeTextModel,
  normalizeTtsModel,
} from '../constants/modelRegistry';
import { getSafeLocalStorage } from './safeStorage';
import { normalizeVoiceNoteFrequency } from './voiceNoteTriggers';
import { extractVisualAnchorFields } from './visualAnchor';
import {
  extractSoulBundleFromState,
  getSoulCacheScope,
  readCachedSoulBundle,
  writeCachedSoulBundle,
  type StorageLike,
} from './soulCache';

export const SOUL_ENGINE_STORAGE_KEY = 'soul_engine_state_v1';
export const SOUL_ENGINE_META_KEY = 'soul_engine_meta_v1';
export const LEGACY_DOLLHOUSE_STORAGE_KEYS = ['dollhouse_studio_v2', 'dollhouse_state_v1'];

export function getScopedMetaStorageKey(userId?: string | null): string {
  return userId ? `${SOUL_ENGINE_META_KEY}_user_${userId}` : SOUL_ENGINE_META_KEY;
}

export function sanitizeGroupsForMeta(groups: GroupRoom[]): GroupRoom[] {
  return groups.map((g) => ({
    ...g,
    messages: [],
  }));
}

export function saveSoulEngineMeta(
  state: SoulEngineState,
  metaKey: string = SOUL_ENGINE_META_KEY,
  storage: StorageLike | null = getSafeLocalStorage()
): boolean {
  if (!storage) return false;
  try {
    const meta: SoulEngineMetaState = {
      version: 1,
      activeSoulId: state.activeSoulId,
      activeGroupId: state.activeGroupId,
      activePersonaId: state.activePersonaId,
      settings: state.settings,
      personas: state.personas,
      shortcuts: state.shortcuts,
      groups: sanitizeGroupsForMeta(state.groups),
      personalContext: state.personalContext,
      souls: state.souls,
    };
    storage.setItem(metaKey, JSON.stringify(meta));
    return true;
  } catch {
    return false;
  }
}

export function loadSoulEngineMeta(
  metaKey: string = SOUL_ENGINE_META_KEY,
  fallback: SoulEngineState,
  storage: StorageLike | null = getSafeLocalStorage()
): SoulEngineMetaState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(metaKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SoulEngineMetaState> | null;
    if (!parsed || parsed.version !== 1) return null;
    return {
      version: 1,
      activeSoulId:
        typeof parsed.activeSoulId === 'string' ? parsed.activeSoulId : fallback.activeSoulId,
      activeGroupId:
        typeof parsed.activeGroupId === 'string' || parsed.activeGroupId === null
          ? parsed.activeGroupId
          : fallback.activeGroupId,
      activePersonaId:
        typeof parsed.activePersonaId === 'string'
          ? parsed.activePersonaId
          : fallback.activePersonaId,
      settings: parsed.settings
        ? {
            ...fallback.settings,
            ...parsed.settings,
            model: normalizeTextModel(parsed.settings.model ?? fallback.settings.model),
            visionModel: parsed.settings.visionModel
              ? normalizeTextModel(parsed.settings.visionModel)
              : undefined,
            ttsModel: normalizeTtsModel(parsed.settings.ttsModel ?? fallback.settings.ttsModel),
            liveCallModel: normalizeLiveModel(
              parsed.settings.liveCallModel ?? fallback.settings.liveCallModel
            ),
            embeddingModel: normalizeEmbeddingModel(
              parsed.settings.embeddingModel ?? fallback.settings.embeddingModel
            ),
          }
        : fallback.settings,
      personas: Array.isArray(parsed.personas) ? parsed.personas : fallback.personas,
      shortcuts: Array.isArray(parsed.shortcuts) ? parsed.shortcuts : fallback.shortcuts,
      groups: Array.isArray(parsed.groups) ? sanitizeGroupsForMeta(parsed.groups) : fallback.groups,
      personalContext: parsed.personalContext || fallback.personalContext,
      souls: Array.isArray(parsed.souls) ? parsed.souls : fallback.souls,
    };
  } catch {
    return null;
  }
}

export function deriveMetaKey(storageOrMetaKey: string): string {
  if (storageOrMetaKey.startsWith(SOUL_ENGINE_META_KEY)) {
    return storageOrMetaKey;
  }
  return storageOrMetaKey.replace(SOUL_ENGINE_STORAGE_KEY, SOUL_ENGINE_META_KEY);
}

export function deriveLegacyKey(storageOrMetaKey: string): string {
  if (storageOrMetaKey.startsWith(SOUL_ENGINE_STORAGE_KEY)) {
    return storageOrMetaKey;
  }
  return storageOrMetaKey.replace(SOUL_ENGINE_META_KEY, SOUL_ENGINE_STORAGE_KEY);
}

export function deriveScope(key: string, explicitUserId?: string | null): string {
  if (explicitUserId && explicitUserId.trim()) {
    return explicitUserId.trim();
  }
  const match = key.match(/_user_(.+)$/);
  return match && match[1] ? match[1].trim() : 'local';
}

function migrateMessage(raw: unknown): ChatMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const role = m.role === 'doll' || m.role === 'soul' ? 'soul' : 'user';
  const variants = Array.isArray(m.variants)
    ? m.variants.map((v) => String(v ?? ''))
    : [String((m as { text?: unknown }).text || '')];
  const speakerSoulId =
    typeof m.speakerSoulId === 'string'
      ? m.speakerSoulId
      : typeof m.speakerDollId === 'string'
        ? m.speakerDollId
        : undefined;

  return {
    id: String(m.id || `msg-${Date.now()}`),
    role,
    ...(speakerSoulId ? { speakerSoulId } : {}),
    variants: variants.length > 0 ? variants : [''],
    activeVariantIndex: typeof m.activeVariantIndex === 'number' ? m.activeVariantIndex : 0,
    createdAt: typeof m.createdAt === 'number' ? m.createdAt : Date.now(),
    ...(typeof m.imageUrl === 'string' ? { imageUrl: m.imageUrl } : {}),
    ...(typeof m.videoUrl === 'string' ? { videoUrl: m.videoUrl } : {}),
    ...(typeof m.audioUrl === 'string' ? { audioUrl: m.audioUrl } : {}),
    ...(m.voiceNote &&
    typeof m.voiceNote === 'object' &&
    (typeof (m.voiceNote as { audioUrl?: unknown }).audioUrl === 'string' ||
      typeof (m.voiceNote as { audioDataUrl?: unknown }).audioDataUrl === 'string')
      ? {
          voiceNote: {
            ...(typeof (m.voiceNote as { audioUrl?: unknown }).audioUrl === 'string' &&
            (m.voiceNote as { audioUrl: string }).audioUrl
              ? { audioUrl: String((m.voiceNote as { audioUrl: string }).audioUrl) }
              : {}),
            ...(typeof (m.voiceNote as { audioDataUrl?: unknown }).audioDataUrl === 'string' &&
            (m.voiceNote as { audioDataUrl: string }).audioDataUrl
              ? { audioDataUrl: String((m.voiceNote as { audioDataUrl: string }).audioDataUrl) }
              : {}),
            durationSec: Number((m.voiceNote as { durationSec?: unknown }).durationSec) || 0,
            transcript: String((m.voiceNote as { transcript?: unknown }).transcript || ''),
            voiceName: String((m.voiceNote as { voiceName?: unknown }).voiceName || ''),
          },
        }
      : {}),
    ...(Array.isArray(m.reactions) ? { reactions: m.reactions.map(String) } : {}),
    ...(typeof m.replyToId === 'string' ? { replyToId: m.replyToId } : {}),
    ...(typeof m.isOOC === 'boolean' ? { isOOC: m.isOOC } : {}),
    ...(Array.isArray(m.sources)
      ? { sources: m.sources as Array<{ title: string; uri: string }> }
      : {}),
    ...(Array.isArray(m.urlPreviews)
      ? { urlPreviews: m.urlPreviews as ChatMessage['urlPreviews'] }
      : {}),
    ...(typeof m.thoughtBubble === 'string' ? { thoughtBubble: m.thoughtBubble } : {}),
    ...(Array.isArray(m.actionProposals)
      ? { actionProposals: m.actionProposals as ProposedActionState[] }
      : {}),
    ...(typeof m.callTranscript === 'string' && m.callTranscript.trim()
      ? { callTranscript: m.callTranscript.trim() }
      : {}),
    ...(typeof m.callDurationSec === 'number' && Number.isFinite(m.callDurationSec)
      ? { callDurationSec: Math.max(0, Math.round(m.callDurationSec)) }
      : {}),
  };
}

function migrateSoul(raw: unknown, now: number): Soul | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const id = String(s.id || '').trim();
  const name = String(s.name || '').trim();
  if (!id || !name) return null;

  return {
    id,
    name,
    ...(typeof s.aliases === 'string' && s.aliases ? { aliases: s.aliases } : {}),
    ...(typeof s.agePresence === 'string' && s.agePresence
      ? { agePresence: s.agePresence }
      : {}),
    tagline: String(s.tagline || ''),
    avatarUrl: String(s.avatarUrl || ''),
    pronouns: String(s.pronouns || 'they/them'),
    relationship: String(s.relationship || 'Close Friend'),
    category: String(s.category || 'Custom'),
    backstory: String(s.backstory || ''),
    ...(typeof s.worldview === 'string' && s.worldview ? { worldview: s.worldview } : {}),
    ...(typeof s.astrologySign === 'string' && s.astrologySign
      ? { astrologySign: s.astrologySign }
      : {}),
    ...(typeof s.temperament === 'string' && s.temperament
      ? { temperament: s.temperament }
      : {}),
    ...(typeof s.shadowTraits === 'string' && s.shadowTraits
      ? { shadowTraits: s.shadowTraits }
      : {}),
    keyMemories: String(s.keyMemories || ''),
    responseDirective: String(s.responseDirective || ''),
    exampleMessage: String(s.exampleMessage || ''),
    greeting: String(s.greeting || ''),
    appearance: String(s.appearance || ''),
    traits: Array.isArray(s.traits)
      ? (s.traits as Soul['traits'])
      : [],
    interests: Array.isArray(s.interests) ? s.interests.map(String) : [],
    ...(s.psychology && typeof s.psychology === 'object'
      ? { psychology: s.psychology as Soul['psychology'] }
      : {}),
    ...(s.cadence && typeof s.cadence === 'object'
      ? { cadence: s.cadence as Soul['cadence'] }
      : {}),
    learnedContext: String(s.learnedContext || ''),
    sharedNotes: String(s.sharedNotes || ''),
    authorsNote: String(s.authorsNote || ''),
    mindMap: normalizeMindMap(s.mindMap, now),
    systemPromptOverride: String(s.systemPromptOverride || ''),
    dynamism: typeof s.dynamism === 'number' ? s.dynamism : 0.65,
    voiceName: normalizeCoreVoice(typeof s.voiceName === 'string' ? s.voiceName : undefined),
    voiceStyle: String(s.voiceStyle || 'Warm, natural conversational voice'),
    voiceLanguage: String(s.voiceLanguage || 'en-US'),
    ...(typeof s.clonedVoiceProfile === 'string'
      ? { clonedVoiceProfile: s.clonedVoiceProfile }
      : {}),
    avatarConfig: (() => {
      const rawCfg =
        s.avatarConfig && typeof s.avatarConfig === 'object'
          ? (s.avatarConfig as Record<string, unknown>)
          : {};
      const eyeY =
        typeof rawCfg.eyeY === 'number' && Number.isFinite(rawCfg.eyeY)
          ? Math.min(0.65, Math.max(0.18, rawCfg.eyeY))
          : undefined;
      const mouthY =
        typeof rawCfg.mouthY === 'number' && Number.isFinite(rawCfg.mouthY)
          ? Math.min(0.82, Math.max(0.38, rawCfg.mouthY))
          : undefined;
      return {
        hairColor: typeof rawCfg.hairColor === 'string' ? rawCfg.hairColor : '#3A2821',
        skinTone: typeof rawCfg.skinTone === 'string' ? rawCfg.skinTone : '#DFB699',
        eyeColor: typeof rawCfg.eyeColor === 'string' ? rawCfg.eyeColor : '#4A3728',
        outfit: (typeof rawCfg.outfit === 'string' ? rawCfg.outfit : 'knit') as Soul['avatarConfig']['outfit'],
        accessory: (typeof rawCfg.accessory === 'string' ? rawCfg.accessory : 'none') as Soul['avatarConfig']['accessory'],
        room: (typeof rawCfg.room === 'string' ? rawCfg.room : 'studio') as Soul['avatarConfig']['room'],
        expression: (typeof rawCfg.expression === 'string' ? rawCfg.expression : 'neutral') as Soul['avatarConfig']['expression'],
        ...(typeof rawCfg.portraitUrl === 'string' && rawCfg.portraitUrl
          ? { portraitUrl: rawCfg.portraitUrl }
          : {}),
        ...(typeof rawCfg.starterPortraitId === 'string' && rawCfg.starterPortraitId
          ? { starterPortraitId: rawCfg.starterPortraitId }
          : {}),
        ...(eyeY !== undefined ? { eyeY } : {}),
        ...(mouthY !== undefined ? { mouthY } : {}),
        ...extractVisualAnchorFields(rawCfg),
      };
    })(),
    proactive: (() => {
      const rawPro =
        s.proactive && typeof s.proactive === 'object'
          ? (s.proactive as Record<string, unknown>)
          : {};
      return {
        actOnItsOwn: Boolean(rawPro.actOnItsOwn),
        directive:
          typeof rawPro.directive === 'string' && rawPro.directive
            ? rawPro.directive
            : 'Send occasional brief, thoughtful check-ins based on recent topics.',
        frequencyMinutes:
          typeof rawPro.frequencyMinutes === 'number' && Number.isFinite(rawPro.frequencyMinutes)
            ? rawPro.frequencyMinutes
            : 0,
        quietStart: typeof rawPro.quietStart === 'string' ? rawPro.quietStart : '23:00',
        quietEnd: typeof rawPro.quietEnd === 'string' ? rawPro.quietEnd : '07:30',
        sleepStart: typeof rawPro.sleepStart === 'string' ? rawPro.sleepStart : '23:30',
        wakeTime: typeof rawPro.wakeTime === 'string' ? rawPro.wakeTime : '07:30',
        allowVoiceNotes: Boolean(rawPro.allowVoiceNotes),
        voiceNoteFrequency: normalizeVoiceNoteFrequency(rawPro.voiceNoteFrequency, 'occasional'),
        allowCalls: Boolean(rawPro.allowCalls),
        autoDiaryEnabled:
          typeof rawPro.autoDiaryEnabled === 'boolean' ? rawPro.autoDiaryEnabled : true,
        googleCalendarSync: Boolean(rawPro.googleCalendarSync),
        autoTrackPrune:
          typeof rawPro.autoTrackPrune === 'boolean' ? rawPro.autoTrackPrune : true,
      };
    })(),
    permissions: {
      ...DEFAULT_SOUL_PERMISSIONS,
      ...(s.permissions && typeof s.permissions === 'object'
        ? (s.permissions as Partial<SoulServicePermissions>)
        : {}),
    },
    createdAt: typeof s.createdAt === 'number' ? s.createdAt : now,
    updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : now,
  };
}

function normalizeModelId(rawModel: unknown): GeminiModelId {
  return normalizeTextModel(rawModel);
}

/**
 * Pure deterministic migration from legacy `dollhouse_studio_v2` (or partial `soul_engine_state_v1`)
 * into the canonical `SoulEngineState` schema. Zero dummy records are ever injected.
 */
export function migrateLegacyState(
  raw: unknown,
  fallback: SoulEngineState,
  now = Date.now()
): SoulEngineState {
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Record<string, unknown>;

  const rawSouls = Array.isArray(obj.souls)
    ? obj.souls
    : Array.isArray(obj.dolls)
      ? obj.dolls
      : [];
  const souls = rawSouls
    .map((item) => migrateSoul(item, now))
    .filter((s): s is Soul => Boolean(s));

  const rawActiveSoulId =
    typeof obj.activeSoulId === 'string'
      ? obj.activeSoulId
      : typeof obj.activeDollId === 'string'
        ? obj.activeDollId
        : '';
  const activeSoulId = souls.some((s) => s.id === rawActiveSoulId)
    ? rawActiveSoulId
    : souls[0]?.id || '';

  const threads: Record<string, ChatMessage[]> = {};
  if (obj.threads && typeof obj.threads === 'object') {
    for (const [k, list] of Object.entries(obj.threads as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      threads[k] = list
        .map(migrateMessage)
        .filter((m): m is ChatMessage => Boolean(m));
    }
  }

  const memories: MemoryItem[] = Array.isArray(obj.memories)
    ? obj.memories
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .map((m) => ({
          id: String(m.id || `mem-${now}`),
          soulId: String(m.soulId || m.dollId || ''),
          summary: String(m.summary || ''),
          category: (m.category as MemoryItem['category']) || 'fact',
          tier: (m.tier as MemoryItem['tier']) || 'long',
          importance: (m.importance === 1 || m.importance === 2 || m.importance === 3
            ? m.importance
            : 2) as 1 | 2 | 3,
          pinned: Boolean(m.pinned),
          ...(Array.isArray(m.embedding) ? { embedding: m.embedding as number[] } : {}),
          createdAt: typeof m.createdAt === 'number' ? m.createdAt : now,
        }))
        .filter((m) => m.soulId && m.summary)
    : [];

  const diaries: DiaryEntry[] = Array.isArray(obj.diaries)
    ? obj.diaries
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        .map((d) => ({
          id: String(d.id || `diary-${now}`),
          soulId: String(d.soulId || d.dollId || ''),
          dateStr: String(d.dateStr || ''),
          title: String(d.title || ''),
          entry: String(d.entry || ''),
          mood: String(d.mood || ''),
          createdAt: typeof d.createdAt === 'number' ? d.createdAt : now,
        }))
        .filter((d) => d.soulId && d.entry)
    : [];

  const journals: JournalEntry[] = Array.isArray(obj.journals)
    ? obj.journals
        .filter((j): j is Record<string, unknown> => Boolean(j && typeof j === 'object'))
        .map((j) => ({
          id: String(j.id || `jour-${now}`),
          soulId: String(j.soulId || j.dollId || 'global'),
          title: String(j.title || ''),
          keywords: Array.isArray(j.keywords) ? j.keywords.map(String) : [],
          content: String(j.content || ''),
          ...(typeof j.photoUrl === 'string' && j.photoUrl ? { photoUrl: j.photoUrl } : {}),
          pinnedAlways: Boolean(j.pinnedAlways),
          createdAt: typeof j.createdAt === 'number' ? j.createdAt : now,
        }))
        .filter((j) => j.title || j.content)
    : [];

  const calendarEvents: CalendarEvent[] = Array.isArray(obj.calendarEvents)
    ? obj.calendarEvents
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((c) => ({
          id: String(c.id || `cal-${now}`),
          soulId: String(c.soulId || c.dollId || ''),
          title: String(c.title || ''),
          dateTimeISO: String(c.dateTimeISO || ''),
          notes: String(c.notes || ''),
          ...(c.source === 'google'
            ? { source: 'google' as const }
            : c.source === 'local'
              ? { source: 'local' as const }
              : {}),
          ...(typeof c.googleEventId === 'string' ? { googleEventId: c.googleEventId } : {}),
        }))
        .filter((c) => c.title)
    : [];

  const branches: ChatBranch[] = Array.isArray(obj.branches)
    ? obj.branches
        .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
        .map((b) => ({
          id: String(b.id || `branch-${now}`),
          soulId: String(b.soulId || b.dollId || ''),
          title: String(b.title || 'Saved thread'),
          messages: Array.isArray(b.messages)
            ? b.messages.map(migrateMessage).filter((m): m is ChatMessage => Boolean(m))
            : [],
          createdAt: typeof b.createdAt === 'number' ? b.createdAt : now,
        }))
        .filter((b) => b.soulId)
    : [];

  const groups: GroupRoom[] = Array.isArray(obj.groups)
    ? obj.groups
        .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object'))
        .map((g) => {
          const soulIds = Array.isArray(g.soulIds)
            ? g.soulIds.map(String)
            : Array.isArray(g.dollIds)
              ? g.dollIds.map(String)
              : [];
          const focusSoulId =
            typeof g.focusSoulId === 'string'
              ? g.focusSoulId
              : typeof g.focusDollId === 'string'
                ? g.focusDollId
                : null;
          return {
            id: String(g.id || `group-${now}`),
            title: String(g.title || 'Group Chat'),
            soulIds,
            backstory: String(g.backstory || ''),
            directive: String(g.directive || ''),
            scenario: String(g.scenario || ''),
            turnMode:
              g.turnMode === 'round-robin' || g.turnMode === 'manual' ? g.turnMode : 'auto',
            focusSoulId: focusSoulId && soulIds.includes(focusSoulId) ? focusSoulId : null,
            messages: Array.isArray(g.messages)
              ? g.messages.map(migrateMessage).filter((m): m is ChatMessage => Boolean(m))
              : [],
            updatedAt: typeof g.updatedAt === 'number' ? g.updatedAt : now,
          };
        })
    : [];

  const rawSettings =
    obj.settings && typeof obj.settings === 'object'
      ? (obj.settings as Record<string, unknown>)
      : {};
  const { autoSpeak: _ignoredLegacyAutoSpeak, ...restSettings } = rawSettings;
  const settings: AppSettings = {
    ...fallback.settings,
    ...(restSettings as Partial<AppSettings>),
    model: normalizeModelId(rawSettings.model),
    ...(rawSettings.visionModel
      ? { visionModel: normalizeModelId(rawSettings.visionModel) }
      : { visionModel: undefined }),
    ttsModel: normalizeTtsModel(rawSettings.ttsModel ?? fallback.settings.ttsModel),
    liveCallModel: normalizeLiveModel(
      rawSettings.liveCallModel ?? fallback.settings.liveCallModel
    ),
    embeddingModel: normalizeEmbeddingModel(
      rawSettings.embeddingModel ?? fallback.settings.embeddingModel
    ),
    notificationsEnabled: Boolean(
      rawSettings.notificationsEnabled ?? fallback.settings.notificationsEnabled
    ),
  };

  const personas =
    Array.isArray(obj.personas) && obj.personas.length > 0
      ? (obj.personas as SoulEngineState['personas'])
      : fallback.personas;
  const activePersonaId =
    typeof obj.activePersonaId === 'string' &&
    personas.some((p) => p.id === obj.activePersonaId)
      ? obj.activePersonaId
      : personas[0]?.id || fallback.activePersonaId;

  const shortcuts =
    Array.isArray(obj.shortcuts) && obj.shortcuts.length > 0
      ? (obj.shortcuts as SoulEngineState['shortcuts'])
      : fallback.shortcuts;

  const activeGroupId =
    typeof obj.activeGroupId === 'string' && groups.some((g) => g.id === obj.activeGroupId)
      ? obj.activeGroupId
      : null;

  const rawPersonal =
    obj.personalContext && typeof obj.personalContext === 'object'
      ? (obj.personalContext as Partial<PersonalContextHubState>)
      : {};
  const fallbackPersonal = fallback.personalContext || {
    icsCalendar: { url: '', label: '', cachedEvents: [] },
    github: { username: '', token: '' },
    localNotes: [],
    customWebhook: { url: '', bearerToken: '' },
  };

  const personalContext: PersonalContextHubState = {
    icsCalendar: {
      url: String(rawPersonal.icsCalendar?.url || ''),
      label: String(rawPersonal.icsCalendar?.label || ''),
      ...(typeof rawPersonal.icsCalendar?.lastSynced === 'number'
        ? { lastSynced: rawPersonal.icsCalendar.lastSynced }
        : {}),
      cachedEvents: Array.isArray(rawPersonal.icsCalendar?.cachedEvents)
        ? rawPersonal.icsCalendar.cachedEvents
        : [],
    },
    github: {
      username: String(rawPersonal.github?.username || ''),
      token: String(rawPersonal.github?.token || ''),
      ...(typeof rawPersonal.github?.lastSynced === 'number'
        ? { lastSynced: rawPersonal.github.lastSynced }
        : {}),
      ...(rawPersonal.github?.cachedData ? { cachedData: rawPersonal.github.cachedData } : {}),
    },
    localNotes: Array.isArray(rawPersonal.localNotes) ? rawPersonal.localNotes : fallbackPersonal.localNotes,
    customWebhook: {
      url: String(rawPersonal.customWebhook?.url || ''),
      bearerToken: String(rawPersonal.customWebhook?.bearerToken || ''),
      ...(typeof rawPersonal.customWebhook?.lastSynced === 'number'
        ? { lastSynced: rawPersonal.customWebhook.lastSynced }
        : {}),
      ...(typeof rawPersonal.customWebhook?.cachedData === 'string'
        ? { cachedData: rawPersonal.customWebhook.cachedData }
        : {}),
    },
  };

  return {
    souls,
    activeSoulId,
    threads,
    branches,
    memories,
    diaries,
    journals,
    calendarEvents,
    groups,
    activeGroupId,
    personas,
    activePersonaId,
    shortcuts,
    settings,
    personalContext,
  };
}

/**
 * Loads `soul_engine_meta_v1` (or user-scoped meta key) along with per-Soul SWR cache entries,
 * or transparently migrates legacy monolithic `soul_engine_state_v1` / `dollhouse_studio_v2`
 * blobs into the keyed per-Soul SWR cache + compact metadata, cleanly deleting the legacy monolithic
 * storage blobs to eliminate double serialization and mobile quota issues.
 */
export function loadAndMigrateSoulEngineState(
  fallback: SoulEngineState,
  storageKey: string = SOUL_ENGINE_STORAGE_KEY,
  metaKeyOverride?: string,
  userId?: string | null,
  storageOverride?: StorageLike | null
): SoulEngineState {
  const storage = storageOverride !== undefined ? storageOverride : getSafeLocalStorage();
  if (!storage) return fallback;

  const targetMetaKey = metaKeyOverride || deriveMetaKey(storageKey);
  const targetLegacyKey = deriveLegacyKey(storageKey);
  const scope = deriveScope(targetMetaKey, userId);

  try {
    // 1. Check if compact metadata exists
    const meta = loadSoulEngineMeta(targetMetaKey, fallback, storage);
    if (meta) {
      const state: SoulEngineState = {
        souls: meta.souls,
        activeSoulId: meta.activeSoulId,
        threads: {},
        branches: [],
        memories: [],
        diaries: [],
        journals: [],
        calendarEvents: [],
        groups: sanitizeGroupsForMeta(meta.groups),
        activeGroupId: meta.activeGroupId,
        personas: meta.personas,
        activePersonaId: meta.activePersonaId,
        shortcuts: meta.shortcuts,
        settings: meta.settings,
        personalContext: meta.personalContext,
      };

      // Hydrate from per-soul SWR cache for all souls present in metadata
      for (const soul of state.souls) {
        const cached = readCachedSoulBundle(scope, soul.id, storage);
        if (cached) {
          state.threads[soul.id] = cached.messages;
          state.memories.push(...cached.memories);
          state.diaries.push(...cached.diaries);
          state.journals.push(...cached.journals);
          state.calendarEvents.push(...cached.calendarEvents);
          state.branches.push(...cached.branches);
        }
      }

      // Clean up any stale legacy monolithic blob now that compact meta is active
      try {
        storage.removeItem(targetLegacyKey);
        if (targetLegacyKey !== SOUL_ENGINE_STORAGE_KEY) {
          storage.removeItem(SOUL_ENGINE_STORAGE_KEY);
        }
      } catch {
        // ignore
      }

      return state;
    }

    // 2. No compact meta yet: check if target legacy monolithic key exists to migrate
    const currentLegacyRaw = storage.getItem(targetLegacyKey);
    if (currentLegacyRaw) {
      const migrated = migrateLegacyState(JSON.parse(currentLegacyRaw), fallback);
      // Migrate each Soul into the per-Soul SWR cache
      for (const soul of migrated.souls) {
        const bundle = extractSoulBundleFromState(migrated, soul.id);
        if (bundle) {
          writeCachedSoulBundle(scope, bundle, storage);
        }
      }
      // Save compact metadata
      saveSoulEngineMeta(migrated, targetMetaKey, storage);
      // Cleanly remove legacy monolithic storage blob
      storage.removeItem(targetLegacyKey);
      return migrated;
    }

    // 3. If reading user-scoped storage for the first time, check default meta or legacy state to inherit
    if (targetMetaKey !== SOUL_ENGINE_META_KEY) {
      const defaultMeta = loadSoulEngineMeta(SOUL_ENGINE_META_KEY, fallback, storage);
      if (defaultMeta) {
        saveSoulEngineMeta(
          {
            ...fallback,
            ...defaultMeta,
            threads: {},
            branches: [],
            memories: [],
            diaries: [],
            journals: [],
            calendarEvents: [],
          },
          targetMetaKey,
          storage
        );
        for (const soul of defaultMeta.souls) {
          const defaultBundle = readCachedSoulBundle('local', soul.id, storage);
          if (defaultBundle) {
            writeCachedSoulBundle(scope, defaultBundle, storage);
          }
        }
        return loadAndMigrateSoulEngineState(
          fallback,
          targetLegacyKey,
          targetMetaKey,
          userId,
          storage
        );
      }

      const defaultLegacyRaw = storage.getItem(SOUL_ENGINE_STORAGE_KEY);
      if (defaultLegacyRaw) {
        const inherited = migrateLegacyState(JSON.parse(defaultLegacyRaw), fallback);
        for (const soul of inherited.souls) {
          const bundle = extractSoulBundleFromState(inherited, soul.id);
          if (bundle) {
            writeCachedSoulBundle(scope, bundle, storage);
          }
        }
        saveSoulEngineMeta(inherited, targetMetaKey, storage);
        storage.removeItem(SOUL_ENGINE_STORAGE_KEY);
        return inherited;
      }
    }

    // 4. Check very old Dollhouse legacy keys (e.g. dollhouse_studio_v2)
    for (const legacyKey of LEGACY_DOLLHOUSE_STORAGE_KEYS) {
      const legacyRaw = storage.getItem(legacyKey);
      if (!legacyRaw) continue;
      const migrated = migrateLegacyState(JSON.parse(legacyRaw), fallback);
      for (const soul of migrated.souls) {
        const bundle = extractSoulBundleFromState(migrated, soul.id);
        if (bundle) {
          writeCachedSoulBundle(scope, bundle, storage);
        }
      }
      saveSoulEngineMeta(migrated, targetMetaKey, storage);
      storage.removeItem(legacyKey);
      return migrated;
    }

    return fallback;
  } catch {
    return fallback;
  }
}

export async function cleanupLegacyIndexedDbStores(): Promise<void> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return;
  try {
    const idb = window.indexedDB as IDBFactory & {
      databases?: () => Promise<Array<{ name?: string }>>;
    };
    if (typeof idb.databases !== 'function') return;
    const dbs = await idb.databases();
    for (const db of dbs) {
      if (db.name && /dollhouse/i.test(db.name)) {
        idb.deleteDatabase(db.name);
      }
    }
  } catch {
    // ignore browser restrictions on indexedDB.databases()
  }
}
