import type {
  CalendarEvent,
  ChatBranch,
  ChatMessage,
  DiaryEntry,
  JournalEntry,
  MemoryItem,
  Soul,
  SoulEngineState,
} from '../types/soul.ts';
import { getSafeLocalStorage } from './safeStorage.ts';
import { mergeMessageListPreservingAudio } from './messageMerge.ts';

export const SOUL_SWR_CACHE_PREFIX = 'soul_engine_swr_v1_';
export const SOUL_SWR_INDEX_PREFIX = 'soul_engine_swr_idx_v1_';
export const SOUL_LATEST_MESSAGES_LIMIT = 40;
const MAX_CACHED_SOULS_PER_SCOPE = 24;

export interface CachedSoulBundle {
  version: 1;
  soulId: string;
  soul: Soul;
  messages: ChatMessage[];
  hasOlderMessages: boolean;
  memories: MemoryItem[];
  journals: JournalEntry[];
  diaries: DiaryEntry[];
  calendarEvents: CalendarEvent[];
  branches: ChatBranch[];
  cachedAt: number;
  mutationEpoch: number;
}

export interface HydratedSoulBundle extends CachedSoulBundle {
  globalJournals?: JournalEntry[];
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

interface CacheIndexEntry {
  soulId: string;
  cachedAt: number;
}

const mutationEpochs = new Map<string, number>();

function getDefaultStorage(): StorageLike | null {
  return getSafeLocalStorage();
}

export function getSoulCacheScope(userId?: string | null): string {
  return userId && userId.trim() ? userId.trim() : 'local';
}

export function getSoulCacheKey(scope: string, soulId: string): string {
  return `${SOUL_SWR_CACHE_PREFIX}${scope}_${soulId}`;
}

export function getSoulCacheIndexKey(scope: string): string {
  return `${SOUL_SWR_INDEX_PREFIX}${scope}`;
}

export function getSoulMutationEpoch(scope: string, soulId: string): number {
  return mutationEpochs.get(`${scope}:${soulId}`) || 0;
}

export function bumpSoulMutationEpoch(scope: string, soulId: string): number {
  const key = `${scope}:${soulId}`;
  const next = (mutationEpochs.get(key) || 0) + 1;
  mutationEpochs.set(key, next);
  return next;
}

export function bumpAllSoulMutationEpochs(scope: string, soulIds: string[]): void {
  for (const soulId of soulIds) {
    bumpSoulMutationEpoch(scope, soulId);
  }
}

function readCacheIndex(scope: string, storage: StorageLike): CacheIndexEntry[] {
  try {
    const raw = storage.getItem(getSoulCacheIndexKey(scope));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is CacheIndexEntry =>
          Boolean(entry && typeof entry.soulId === 'string' && typeof entry.cachedAt === 'number')
      )
      .slice(0, MAX_CACHED_SOULS_PER_SCOPE * 2);
  } catch {
    return [];
  }
}

function writeCacheIndex(scope: string, entries: CacheIndexEntry[], storage: StorageLike): void {
  try {
    storage.setItem(getSoulCacheIndexKey(scope), JSON.stringify(entries));
  } catch {
    // ignore storage quota errors on index metadata
  }
}

export function readCachedSoulBundle(
  scope: string,
  soulId: string,
  storage: StorageLike | null = getDefaultStorage()
): CachedSoulBundle | null {
  if (!storage || !soulId) return null;
  try {
    const raw = storage.getItem(getSoulCacheKey(scope, soulId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedSoulBundle> | null;
    if (
      !parsed ||
      parsed.version !== 1 ||
      parsed.soulId !== soulId ||
      !parsed.soul ||
      typeof parsed.soul !== 'object' ||
      parsed.soul.id !== soulId
    ) {
      return null;
    }
    return {
      version: 1,
      soulId,
      soul: parsed.soul,
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      hasOlderMessages: Boolean(parsed.hasOlderMessages),
      memories: Array.isArray(parsed.memories) ? parsed.memories : [],
      journals: Array.isArray(parsed.journals) ? parsed.journals : [],
      diaries: Array.isArray(parsed.diaries) ? parsed.diaries : [],
      calendarEvents: Array.isArray(parsed.calendarEvents) ? parsed.calendarEvents : [],
      branches: Array.isArray(parsed.branches) ? parsed.branches : [],
      cachedAt: typeof parsed.cachedAt === 'number' ? parsed.cachedAt : Date.now(),
      mutationEpoch: typeof parsed.mutationEpoch === 'number' ? parsed.mutationEpoch : 0,
    };
  } catch {
    return null;
  }
}

export function writeCachedSoulBundle(
  scope: string,
  bundle: CachedSoulBundle,
  storage: StorageLike | null = getDefaultStorage()
): boolean {
  if (!storage || !bundle.soulId) return false;
  const key = getSoulCacheKey(scope, bundle.soulId);
  const payload = JSON.stringify({
    ...bundle,
    version: 1,
    messages: bundle.messages.slice(-SOUL_LATEST_MESSAGES_LIMIT),
  });

  const existingIndex = readCacheIndex(scope, storage).filter(
    (item) => item.soulId !== bundle.soulId
  );
  const updatedIndex: CacheIndexEntry[] = [
    { soulId: bundle.soulId, cachedAt: bundle.cachedAt },
    ...existingIndex,
  ];

  // Evict beyond max cached count first
  while (updatedIndex.length > MAX_CACHED_SOULS_PER_SCOPE) {
    const evicted = updatedIndex.pop();
    if (evicted && evicted.soulId !== bundle.soulId) {
      try {
        storage.removeItem(getSoulCacheKey(scope, evicted.soulId));
      } catch {
        // ignore
      }
    }
  }

  try {
    storage.setItem(key, payload);
    writeCacheIndex(scope, updatedIndex, storage);
    return true;
  } catch {
    // Evict oldest cached Soul bundles on QuotaExceededError and retry
    while (updatedIndex.length > 1) {
      const oldest = updatedIndex.pop();
      if (oldest && oldest.soulId !== bundle.soulId) {
        try {
          storage.removeItem(getSoulCacheKey(scope, oldest.soulId));
        } catch {
          // ignore
        }
      }
      try {
        storage.setItem(key, payload);
        writeCacheIndex(scope, updatedIndex, storage);
        return true;
      } catch {
        // continue evicting older entries
      }
    }
    return false;
  }
}

export function invalidateCachedSoulBundle(
  scope: string,
  soulId: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage || !soulId) return;
  try {
    storage.removeItem(getSoulCacheKey(scope, soulId));
    const filtered = readCacheIndex(scope, storage).filter((item) => item.soulId !== soulId);
    writeCacheIndex(scope, filtered, storage);
  } catch {
    // ignore
  }
}

export function invalidateAllCachedSoulBundles(
  scope: string,
  storage: StorageLike | null = getDefaultStorage()
): string[] {
  if (!storage) return [];
  const entries = readCacheIndex(scope, storage);
  const invalidatedIds = entries.map((e) => e.soulId);
  for (const entry of entries) {
    try {
      storage.removeItem(getSoulCacheKey(scope, entry.soulId));
    } catch {
      // ignore
    }
  }
  try {
    storage.removeItem(getSoulCacheIndexKey(scope));
  } catch {
    // ignore
  }
  return invalidatedIds;
}

export function extractSoulBundleFromState(
  state: SoulEngineState,
  soulId: string,
  options?: {
    hasOlderMessages?: boolean;
    cachedAt?: number;
    mutationEpoch?: number;
  }
): CachedSoulBundle | null {
  const soul = state.souls.find((s) => s.id === soulId);
  if (!soul) return null;

  const fullThread = state.threads[soulId] || [];
  const recentMessages = fullThread.slice(-SOUL_LATEST_MESSAGES_LIMIT);
  const inferredHasOlder =
    options?.hasOlderMessages ?? fullThread.length > SOUL_LATEST_MESSAGES_LIMIT;

  return {
    version: 1,
    soulId,
    soul,
    messages: recentMessages,
    hasOlderMessages: inferredHasOlder,
    memories: state.memories.filter((m) => m.soulId === soulId),
    journals: state.journals.filter((j) => j.soulId === soulId),
    diaries: state.diaries.filter((d) => d.soulId === soulId),
    calendarEvents: state.calendarEvents.filter((c) => c.soulId === soulId),
    branches: state.branches.filter((b) => b.soulId === soulId),
    cachedAt: options?.cachedAt ?? Date.now(),
    mutationEpoch: options?.mutationEpoch ?? 0,
  };
}

export function writeThroughSoulCacheFromState(
  scope: string,
  state: SoulEngineState,
  soulId: string,
  options?: {
    hasOlderMessages?: boolean;
    bumpEpoch?: boolean;
  },
  storage: StorageLike | null = getDefaultStorage()
): void {
  const epoch = options?.bumpEpoch
    ? bumpSoulMutationEpoch(scope, soulId)
    : getSoulMutationEpoch(scope, soulId);
  const bundle = extractSoulBundleFromState(state, soulId, {
    hasOlderMessages: options?.hasOlderMessages,
    mutationEpoch: epoch,
  });
  if (!bundle) {
    invalidateCachedSoulBundle(scope, soulId, storage);
    return;
  }
  writeCachedSoulBundle(scope, bundle, storage);
}

/**
 * Merges a hydrated or cached Soul bundle into the active SoulEngineState
 * without dropping other Souls, global lorebooks, or any Character Card V2 fields.
 */
export function mergeSoulBundleIntoState(
  prevState: SoulEngineState,
  bundle: HydratedSoulBundle,
  options?: {
    preserveAlreadyLoadedOlderMessages?: boolean;
    pendingMessageIds?: ReadonlySet<string>;
    retainRecentUnsaved?: boolean;
    nowMs?: number;
  }
): SoulEngineState {
  const soulExists = prevState.souls.some((s) => s.id === bundle.soulId);
  const souls = soulExists
    ? prevState.souls.map((s) => (s.id === bundle.soulId ? bundle.soul : s))
    : [bundle.soul, ...prevState.souls];

  const existingThread = prevState.threads[bundle.soulId] || [];
  let mergedMessages = mergeMessageListPreservingAudio(existingThread, bundle.messages, {
    pendingMessageIds: options?.pendingMessageIds,
    retainRecentUnsaved: options?.retainRecentUnsaved,
    nowMs: options?.nowMs,
  });

  if (options?.preserveAlreadyLoadedOlderMessages) {
    const oldestFreshTs = bundle.messages[0]?.createdAt ?? Number.POSITIVE_INFINITY;
    const mergedIds = new Set(mergedMessages.map((m) => m.id));
    const olderLoaded = existingThread.filter(
      (m) => m.createdAt < oldestFreshTs && !mergedIds.has(m.id)
    );
    if (olderLoaded.length > 0) {
      mergedMessages = [...olderLoaded, ...mergedMessages].sort(
        (a, b) => a.createdAt - b.createdAt
      );
    }
  }

  const otherMemories = prevState.memories.filter((m) => m.soulId !== bundle.soulId);
  const otherDiaries = prevState.diaries.filter((d) => d.soulId !== bundle.soulId);
  const otherCalendarEvents = prevState.calendarEvents.filter((c) => c.soulId !== bundle.soulId);
  const otherBranches = prevState.branches.filter((b) => b.soulId !== bundle.soulId);

  const otherJournals = prevState.journals.filter((j) => {
    if (j.soulId === bundle.soulId) return false;
    if (bundle.globalJournals !== undefined && j.soulId === 'global') return false;
    return true;
  });

  return {
    ...prevState,
    souls,
    threads: {
      ...prevState.threads,
      [bundle.soulId]: mergedMessages,
    },
    memories: [...bundle.memories, ...otherMemories],
    journals: [
      ...bundle.journals,
      ...(bundle.globalJournals || []),
      ...otherJournals,
    ],
    diaries: [...bundle.diaries, ...otherDiaries],
    calendarEvents: [...bundle.calendarEvents, ...otherCalendarEvents],
    branches: [...bundle.branches, ...otherBranches],
  };
}
