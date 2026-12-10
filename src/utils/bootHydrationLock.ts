import type { SoulEngineState } from '../types/soul.ts';

export interface BootHydrationLock {
  run: (
    userId: string,
    task: () => Promise<boolean | void>,
    options?: { force?: boolean }
  ) => Promise<void>;
  hasCompleted: (userId: string) => boolean;
  isInFlight: (userId?: string) => boolean;
  invalidateUser: (userId: string) => void;
  reset: () => void;
}

/**
 * Single-flight coordinator for authenticated cloud boot hydration.
 * - Concurrent calls for the same `userId` coalesce onto the active Promise so startup
 *   queries (`souls`, `user_settings`, `personas`, `journals`, `diaries`, `messages`)
 *   fire once instead of duplicating across AuthContext/StrictMode re-renders.
 * - Automatic boot triggers after a completed hydration for the same `userId` are skipped
 *   unless `force: true` is passed (e.g., manual retry).
 */
export function createBootHydrationLock(): BootHydrationLock {
  const inFlightByUser = new Map<string, Promise<void>>();
  const completedUsers = new Set<string>();

  const run: BootHydrationLock['run'] = async (userId, task, options) => {
    const cleanUid = String(userId || '').trim();
    if (!cleanUid) return;

    const existing = inFlightByUser.get(cleanUid);
    if (existing) {
      return existing;
    }

    if (!options?.force && completedUsers.has(cleanUid)) {
      return;
    }

    const promise = (async () => {
      const outcome = await task();
      if (outcome !== false) {
        completedUsers.add(cleanUid);
      }
    })().finally(() => {
      if (inFlightByUser.get(cleanUid) === promise) {
        inFlightByUser.delete(cleanUid);
      }
    });

    inFlightByUser.set(cleanUid, promise);
    return promise;
  };

  return {
    run,
    hasCompleted: (userId: string) => completedUsers.has(String(userId || '').trim()),
    isInFlight: (userId?: string) =>
      userId ? inFlightByUser.has(String(userId).trim()) : inFlightByUser.size > 0,
    invalidateUser: (userId: string) => {
      const cleanUid = String(userId || '').trim();
      completedUsers.delete(cleanUid);
      inFlightByUser.delete(cleanUid);
    },
    reset: () => {
      completedUsers.clear();
      inFlightByUser.clear();
    },
  };
}

/**
 * Returns true only when the browser has local user-created records or connector URLs
 * worth diffing against a full cloud snapshot on first login.
 * Fresh devices/cleared caches can skip the full `messages` table dump and use paginated boot.
 */
export function hasLocalDataForFirstTimeMigration(
  localState: Pick<
    SoulEngineState,
    | 'souls'
    | 'threads'
    | 'groups'
    | 'memories'
    | 'journals'
    | 'diaries'
    | 'calendarEvents'
    | 'branches'
    | 'personalContext'
  >
): boolean {
  if (localState.souls.length > 0) return true;
  if (localState.groups.length > 0) return true;
  if (localState.memories.length > 0) return true;
  if (localState.journals.length > 0) return true;
  if (localState.diaries.length > 0) return true;
  if (localState.calendarEvents.length > 0) return true;
  if (localState.branches.length > 0) return true;

  for (const msgs of Object.values(localState.threads || {})) {
    if (Array.isArray(msgs) && msgs.length > 0) return true;
  }

  const connectors = localState.personalContext;
  if (connectors) {
    if (connectors.icsCalendar?.url?.trim()) return true;
    if (connectors.github?.username?.trim()) return true;
    if (connectors.customWebhook?.url?.trim()) return true;
  }

  return false;
}
