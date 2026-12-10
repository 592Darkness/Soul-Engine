import { useCallback, useEffect, useRef, useState } from 'react';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState';
import {
  DEFAULT_SOUL_PERMISSIONS,
  type AppSettings,
  type CalendarEvent,
  type ChatBranch,
  type ChatMessage,
  type CustomWebhookConfig,
  type DiaryEntry,
  type GitHubConnectorConfig,
  type GroupRoom,
  type IcsCalendarConfig,
  type JournalEntry,
  type LocalNoteFile,
  type MemoryItem,
  type PersonalContextHubState,
  type Soul,
  type SoulEngineState,
  type SoulServicePermissions,
  type UserPersona,
} from '../types/soul';
import { getSupabaseClient, type UserProfileData } from '../services/supabaseClient';
import {
  clearGroupMessagesRemote,
  clearSoulMemoriesRemote,
  clearSoulMessages,
  deleteCalendarEventRow,
  deleteCalendarEventsBatch,
  deleteChatBranchRow,
  deleteDiaryRow,
  deleteGroupCascade,
  deleteGroupMessageRow,
  deleteJournalRow,
  deleteMemoryRow,
  deleteMessageRow,
  deletePersonaRow,
  deleteSoulCascade,
  fetchPaginatedSoulMessages,
  fetchSoulBundle,
  fetchUserCloudBootState,
  fetchUserCloudState,
  hasCompletedCloudMigration,
  isMergeSoulMetadataRpcMissingError,
  markCloudMigrationCompleted,
  markMergeSoulMetadataRpcUnsupported,
  replaceGoogleCalendarEventsRemote,
  runFirstTimeLocalMigration,
  syncFullBackupSnapshotToCloud,
  updateSoulMetadataDirect,
  upsertCalendarEventsBatch,
  upsertChatBranch,
  upsertChatBranchesBatch,
  upsertDiariesBatch,
  upsertGroup,
  upsertGroupMessagesBatch,
  upsertGroupsBatch,
  upsertJournals,
  upsertMemories,
  upsertMessagesBatch,
  upsertMindMapsBatch,
  upsertPersonasBatch,
  upsertSoul,
  upsertSoulMetadataOnly,
  upsertUserProfile,
  upsertUserSettings,
} from '../services/supabaseStorageService';
import {
  deserializeMessageRow,
  hydrateBootCloudStateIntoLocal,
  hydrateCloudStateIntoLocal,
  mergeChatMessagePreservingAudio,
  sanitizeUserSettingsForCloud,
  type SupabaseMessageRow,
} from '../utils/supabaseSyncUtils';
import {
  createEmptyMindMap,
  mergeCumulativeMindMapWithOverflow,
  type MindMapPatch,
} from '../utils/mindMapEngine';
import {
  filterDurableExtractedMemories,
  graduateMemoriesToLorebook,
  isCalendarEventExpired,
  mergeMemoriesBatch,
} from '../utils/memoryEngine';
import type { PostTurnExtractionResult } from '../services/geminiClient';
import {
  SOUL_ENGINE_STORAGE_KEY,
  cleanupLegacyIndexedDbStores,
  getScopedMetaStorageKey,
  loadAndMigrateSoulEngineState,
  migrateLegacyState,
  saveSoulEngineMeta,
} from '../utils/storageMigration';
import {
  SOUL_LATEST_MESSAGES_LIMIT,
  bumpAllSoulMutationEpochs,
  bumpSoulMutationEpoch,
  getSoulCacheScope,
  getSoulMutationEpoch,
  invalidateAllCachedSoulBundles,
  invalidateCachedSoulBundle,
  mergeSoulBundleIntoState,
  readCachedSoulBundle,
  writeThroughSoulCacheFromState,
} from '../utils/soulCache';
import {
  hasLegacyBase64Portrait,
  scrubLegacyBase64Portrait,
} from '../utils/assetUpload';
import {
  CLOUD_SYNC_DEBOUNCE_MS,
  DirtySyncTracker,
} from '../utils/dirtySyncTracker';
import {
  createBootHydrationLock,
  hasLocalDataForFirstTimeMigration,
  type BootHydrationLock,
} from '../utils/bootHydrationLock';
import { areVisualAnchorsEqual } from '../utils/visualAnchor';

export { getScopedMetaStorageKey };

export interface CloudSyncState {
  status: 'idle' | 'syncing' | 'synced' | 'error';
  lastSyncedAt: number | null;
  error: string | null;
  migratedCount: number;
}

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function getScopedStorageKey(userId?: string | null): string {
  return userId ? `${SOUL_ENGINE_STORAGE_KEY}_user_${userId}` : SOUL_ENGINE_STORAGE_KEY;
}

function isExpressionOnlySoulPatch(prevSoul: Soul | undefined, patch: Partial<Soul>): boolean {
  if (!prevSoul) return false;
  const keys = Object.keys(patch) as Array<keyof Soul>;
  if (keys.length !== 1 || keys[0] !== 'avatarConfig' || !patch.avatarConfig) {
    return false;
  }
  const nextCfg = patch.avatarConfig;
  const prevCfg = prevSoul.avatarConfig;
  return (
    nextCfg.hairColor === prevCfg.hairColor &&
    nextCfg.skinTone === prevCfg.skinTone &&
    nextCfg.eyeColor === prevCfg.eyeColor &&
    nextCfg.outfit === prevCfg.outfit &&
    nextCfg.accessory === prevCfg.accessory &&
    nextCfg.room === prevCfg.room &&
    (nextCfg.portraitUrl || '') === (prevCfg.portraitUrl || '') &&
    (nextCfg.starterPortraitId || '') === (prevCfg.starterPortraitId || '') &&
    nextCfg.eyeY === prevCfg.eyeY &&
    nextCfg.mouthY === prevCfg.mouthY &&
    areVisualAnchorsEqual(nextCfg, prevCfg)
  );
}

export function useSoulEngineStore(
  userId?: string | null,
  options?: { profile?: UserProfileData | null; isSupabaseConfigured?: boolean }
) {
  const metaKey = getScopedMetaStorageKey(userId);
  const currentKey = getScopedStorageKey(userId);
  const [state, setState] = useState<SoulEngineState>(() => {
    const loaded = loadAndMigrateSoulEngineState(INITIAL_SOUL_ENGINE_STATE, currentKey, metaKey, userId);
    const targetId = loaded.activeSoulId || loaded.souls[0]?.id || '';
    if (!targetId) return loaded;
    const cached = readCachedSoulBundle(getSoulCacheScope(userId), targetId);
    return cached
      ? mergeSoulBundleIntoState(loaded, cached, { preserveAlreadyLoadedOlderMessages: true })
      : loaded;
  });
  const [hasOlderMessagesBySoul, setHasOlderMessagesBySoul] = useState<Record<string, boolean>>(() => {
    const targetId = state.activeSoulId || state.souls[0]?.id || '';
    if (!targetId) return {};
    const cached = readCachedSoulBundle(getSoulCacheScope(userId), targetId);
    return cached ? { [targetId]: cached.hasOlderMessages } : {};
  });
  const [loadingOlderSoulId, setLoadingOlderSoulId] = useState<string | null>(null);
  const [cloudSync, setCloudSync] = useState<CloudSyncState>({
    status: 'idle',
    lastSyncedAt: null,
    error: null,
    migratedCount: 0,
  });

  const stateRef = useRef<SoulEngineState>(state);
  stateRef.current = state;

  const userIdRef = useRef<string | null | undefined>(userId);
  userIdRef.current = userId;

  const profileRef = useRef<UserProfileData | null | undefined>(options?.profile);
  profileRef.current = options?.profile;

  const hasOlderMessagesBySoulRef = useRef<Record<string, boolean>>(hasOlderMessagesBySoul);
  hasOlderMessagesBySoulRef.current = hasOlderMessagesBySoul;

  const loadingOlderSoulIdRef = useRef<string | null>(loadingOlderSoulId);
  loadingOlderSoulIdRef.current = loadingOlderSoulId;

  const dirtyTrackerRef = useRef<DirtySyncTracker>(new DirtySyncTracker());
  const pendingWritesRef = useRef<number>(0);
  const syncDebounceTimerRef = useRef<number | null>(null);
  const syncRunIdRef = useRef<number>(0);
  const soulSwitchSeqRef = useRef<number>(0);
  const scrubbingSoulIdsRef = useRef<Set<string>>(new Set());
  const bootHydrationLockRef = useRef<BootHydrationLock>(createBootHydrationLock());
  const prevHydrationUserIdRef = useRef<string | null | undefined>(userId);

  const commitState = (updater: (prev: SoulEngineState) => SoulEngineState): SoulEngineState => {
    const next = updater(stateRef.current);
    stateRef.current = next;
    setState(next);
    return next;
  };

  const graduateMemories = (soulId: string, memoryIds?: string[]) => {
    const soul = stateRef.current.souls.find((s) => s.id === soulId);
    if (!soul) return null;
    const activePersona =
      stateRef.current.personas.find((p) => p.id === stateRef.current.activePersonaId) ||
      stateRef.current.personas[0];

    const result = graduateMemoriesToLorebook(stateRef.current.memories, soul, {
      targetMemoryIds: memoryIds,
      userName: activePersona?.name,
    });

    if (result.graduatedMemoryIds.length === 0) return result;

    const now = Date.now();
    const createdJournals: JournalEntry[] = result.newJournals.map((j) => ({
      ...j,
      id: uid('jour'),
      createdAt: now,
    }));

    const next = commitState((prev) => ({
      ...prev,
      memories: result.updatedMemories,
      journals: [...createdJournals, ...prev.journals],
      souls: prev.souls.map((s) =>
        s.id === soulId ? { ...s, mindMap: result.updatedMindMap, updatedAt: now } : s
      ),
    }));

    for (const memId of result.graduatedMemoryIds) {
      dirtyTrackerRef.current.markMemoryDirty(memId);
    }
    for (const jnl of createdJournals) {
      dirtyTrackerRef.current.markJournalDirty(jnl.id);
    }
    dirtyTrackerRef.current.markMindMapDirty(soulId);

    syncCacheForSoul(next, soulId);
    scheduleDebouncedCloudSync();

    return result;
  };

  const setSoulHasOlder = useCallback((soulId: string, hasOlder: boolean) => {
    if (!soulId) return;
    setHasOlderMessagesBySoul((prev) => {
      if (prev[soulId] === hasOlder) return prev;
      const next = { ...prev, [soulId]: hasOlder };
      hasOlderMessagesBySoulRef.current = next;
      return next;
    });
  }, []);

  const syncCacheForSoul = useCallback(
    (
      nextState: SoulEngineState,
      soulId: string,
      opts?: { bumpEpoch?: boolean; hasOlderMessages?: boolean }
    ) => {
      if (!soulId) return;
      const scope = getSoulCacheScope(userIdRef.current);
      const hasOlder =
        opts?.hasOlderMessages ?? hasOlderMessagesBySoulRef.current[soulId] ?? false;
      writeThroughSoulCacheFromState(scope, nextState, soulId, {
        bumpEpoch: opts?.bumpEpoch ?? true,
        hasOlderMessages: hasOlder,
      });
    },
    []
  );

  const invalidateCacheForJournalTarget = useCallback(
    (nextState: SoulEngineState, journalSoulId: string) => {
      if (journalSoulId === 'global') {
        const scope = getSoulCacheScope(userIdRef.current);
        const evictedIds = invalidateAllCachedSoulBundles(scope);
        const allSoulIds = Array.from(
          new Set([...nextState.souls.map((s) => s.id), ...evictedIds])
        );
        bumpAllSoulMutationEpochs(scope, allSoulIds);
      } else if (journalSoulId) {
        syncCacheForSoul(nextState, journalSoulId);
      }
    },
    [syncCacheForSoul]
  );

  const enqueueCloudWrite = useCallback(
    (task: (client: NonNullable<ReturnType<typeof getSupabaseClient>>, uid: string) => Promise<void>) => {
      const uidValue = userIdRef.current;
      const client = getSupabaseClient();
      if (!uidValue || !client) return;

      pendingWritesRef.current += 1;
      setCloudSync((prev) => ({
        ...prev,
        status: 'syncing',
        error: null,
      }));

      void (async () => {
        try {
          await task(client, uidValue);
          pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
          if (pendingWritesRef.current === 0 && userIdRef.current === uidValue) {
            setCloudSync((prev) => ({
              ...prev,
              status: 'synced',
              lastSyncedAt: Date.now(),
              error: null,
            }));
          }
        } catch (err) {
          pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
          if (userIdRef.current === uidValue) {
            setCloudSync((prev) => ({
              ...prev,
              status: 'error',
              error: (err as Error).message || 'Supabase cloud sync failed.',
            }));
          }
        }
      })();
    },
    []
  );

  const scrubSingleSoulLegacyPortrait = useCallback(
    async (soul: Soul): Promise<Soul> => {
      if (!hasLegacyBase64Portrait(soul)) return soul;
      if (!userIdRef.current || !getSupabaseClient()) return soul;
      if (scrubbingSoulIdsRef.current.has(soul.id)) return soul;

      scrubbingSoulIdsRef.current.add(soul.id);
      try {
        const res = await scrubLegacyBase64Portrait(soul);
        if (!res.migrated) return soul;

        const updatedState = commitState((prev) => ({
          ...prev,
          souls: prev.souls.map((s) =>
            s.id === soul.id
              ? {
                  ...s,
                  avatarUrl: res.soul.avatarUrl,
                  avatarConfig: {
                    ...s.avatarConfig,
                    portraitUrl: res.soul.avatarConfig.portraitUrl,
                    ...(res.soul.avatarConfig.anchors
                      ? { anchors: res.soul.avatarConfig.anchors }
                      : {}),
                  },
                }
              : s
          ),
        }));
        syncCacheForSoul(updatedState, soul.id);
        return updatedState.souls.find((s) => s.id === soul.id) || res.soul;
      } catch {
        return soul;
      } finally {
        scrubbingSoulIdsRef.current.delete(soul.id);
      }
    },
    [syncCacheForSoul]
  );

  const flushDirtyCloudSync = useCallback(() => {
    if (syncDebounceTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(syncDebounceTimerRef.current);
      syncDebounceTimerRef.current = null;
    }

    const uidValue = userIdRef.current;
    const client = getSupabaseClient();
    if (!uidValue || !client || options?.isSupabaseConfigured === false) return;

    const tracker = dirtyTrackerRef.current;
    if (!tracker.hasPendingDirty()) return;

    const batch = tracker.extractSyncBatch(stateRef.current);
    if (!batch.hasChanges) return;

    enqueueCloudWrite(async (supabaseClient, activeUid) => {
      try {
        // Automatic Legacy Base64 Scrub on any dirty Soul before pushing to Postgres
        const scrubbedSouls = await Promise.all(
          batch.souls.map(async (item) => {
            if (!hasLegacyBase64Portrait(item.soul)) {
              return item;
            }
            const scrubbed = await scrubSingleSoulLegacyPortrait(item.soul);
            return {
              soul: scrubbed,
              includePortrait: item.includePortrait || !hasLegacyBase64Portrait(scrubbed),
            };
          })
        );

        // Parent rows (`souls`, `groups`) first in parallel to satisfy foreign keys
        const parentTasks: Array<Promise<void>> = [];
        for (const item of scrubbedSouls) {
          if (item.includePortrait) {
            parentTasks.push(upsertSoul(supabaseClient, activeUid, item.soul));
          } else {
            parentTasks.push(
              upsertSoulMetadataOnly(supabaseClient, activeUid, item.soul).catch(async (err) => {
                if (isMergeSoulMetadataRpcMissingError(err)) {
                  markMergeSoulMetadataRpcUnsupported();
                  await updateSoulMetadataDirect(supabaseClient, activeUid, item.soul);
                  return;
                }
                throw err;
              })
            );
          }
        }
        if (batch.groups.length > 0) {
          parentTasks.push(upsertGroupsBatch(supabaseClient, activeUid, batch.groups));
        }
        if (parentTasks.length > 0) {
          await Promise.all(parentTasks);
        }

        // All independent child & preference tables in parallel
        const childTasks: Array<Promise<void>> = [];
        if (batch.mindMaps.length > 0) {
          childTasks.push(upsertMindMapsBatch(supabaseClient, activeUid, batch.mindMaps));
        }
        if (batch.messages.length > 0) {
          childTasks.push(upsertMessagesBatch(supabaseClient, activeUid, batch.messages));
        }
        if (batch.groupMessages.length > 0) {
          childTasks.push(
            upsertGroupMessagesBatch(supabaseClient, activeUid, batch.groupMessages)
          );
        }
        if (batch.memories.length > 0) {
          childTasks.push(upsertMemories(supabaseClient, activeUid, batch.memories));
        }
        if (batch.journals.length > 0) {
          childTasks.push(upsertJournals(supabaseClient, activeUid, batch.journals));
        }
        if (batch.diaries.length > 0) {
          childTasks.push(upsertDiariesBatch(supabaseClient, activeUid, batch.diaries));
        }
        if (batch.calendarEvents.length > 0) {
          childTasks.push(
            upsertCalendarEventsBatch(supabaseClient, activeUid, batch.calendarEvents)
          );
        }
        if (batch.branches.length > 0) {
          childTasks.push(upsertChatBranchesBatch(supabaseClient, activeUid, batch.branches));
        }
        if (batch.personas.length > 0) {
          childTasks.push(upsertPersonasBatch(supabaseClient, activeUid, batch.personas));
        }
        if (batch.settings) {
          childTasks.push(upsertUserSettings(supabaseClient, activeUid, batch.settings));
        }

        if (childTasks.length > 0) {
          await Promise.all(childTasks);
        }

        tracker.commitHashes(batch.pendingHashes);
      } catch (err) {
        tracker.restoreDirtyBatch(batch.dirtyBackup);
        throw err;
      }
    });
  }, [enqueueCloudWrite, options?.isSupabaseConfigured, scrubSingleSoulLegacyPortrait]);

  const scheduleDebouncedCloudSync = useCallback(() => {
    if (!userIdRef.current || !getSupabaseClient() || options?.isSupabaseConfigured === false) {
      return;
    }
    if (typeof window === 'undefined') {
      flushDirtyCloudSync();
      return;
    }
    if (syncDebounceTimerRef.current !== null) {
      window.clearTimeout(syncDebounceTimerRef.current);
    }
    syncDebounceTimerRef.current = window.setTimeout(() => {
      syncDebounceTimerRef.current = null;
      flushDirtyCloudSync();
    }, CLOUD_SYNC_DEBOUNCE_MS);
  }, [flushDirtyCloudSync, options?.isSupabaseConfigured]);

  const scheduleLegacyPortraitScrubSweep = useCallback(
    (souls: Soul[]) => {
      const legacyTargets = souls.filter((s) => hasLegacyBase64Portrait(s));
      if (!legacyTargets.length) return;
      void (async () => {
        let scrubbedAny = false;
        for (const target of legacyTargets) {
          const updated = await scrubSingleSoulLegacyPortrait(target);
          if (!hasLegacyBase64Portrait(updated)) {
            dirtyTrackerRef.current.markSoulDirty(updated.id, { portraitChanged: true });
            scrubbedAny = true;
          }
        }
        if (scrubbedAny) {
          scheduleDebouncedCloudSync();
        }
      })();
    },
    [scheduleDebouncedCloudSync, scrubSingleSoulLegacyPortrait]
  );

  useEffect(() => {
    void cleanupLegacyIndexedDbStores();
  }, []);

  // Flush pending coalesced updates if the tab/app goes to background or resumes focus
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const onVisibilityOrHide = () => {
      if (dirtyTrackerRef.current.hasPendingDirty()) {
        flushDirtyCloudSync();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityOrHide);
    window.addEventListener('pagehide', onVisibilityOrHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityOrHide);
      window.removeEventListener('pagehide', onVisibilityOrHide);
    };
  }, [flushDirtyCloudSync]);

  // When active userId changes, load user-scoped local + SWR cache immediately
  useEffect(() => {
    if (syncDebounceTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(syncDebounceTimerRef.current);
      syncDebounceTimerRef.current = null;
    }
    syncRunIdRef.current += 1;
    if (prevHydrationUserIdRef.current !== userId) {
      prevHydrationUserIdRef.current = userId;
      bootHydrationLockRef.current.reset();
    }
    dirtyTrackerRef.current.resetAll();
    const localLoaded = loadAndMigrateSoulEngineState(
      INITIAL_SOUL_ENGINE_STATE,
      currentKey,
      metaKey,
      userId
    );
    const targetId = localLoaded.activeSoulId || localLoaded.souls[0]?.id || '';
    const cached = targetId ? readCachedSoulBundle(getSoulCacheScope(userId), targetId) : null;
    const merged = cached
      ? mergeSoulBundleIntoState(localLoaded, cached, { preserveAlreadyLoadedOlderMessages: true })
      : localLoaded;
    stateRef.current = merged;
    setState(merged);
    const initialHasOlder = cached && targetId ? { [targetId]: cached.hasOlderMessages } : {};
    hasOlderMessagesBySoulRef.current = initialHasOlder;
    setHasOlderMessagesBySoul(initialHasOlder);
    loadingOlderSoulIdRef.current = null;
    setLoadingOlderSoulId(null);
  }, [currentKey, metaKey, userId]);

  // Persist compact metadata locally on state transitions (without full threads or group messages)
  useEffect(() => {
    saveSoulEngineMeta(state, metaKey);
  }, [state, metaKey]);

  const syncWithCloud = useCallback(
    async (syncOptions?: { force?: boolean }) => {
      const client = getSupabaseClient();
      const uidValue = userIdRef.current;
      if (!uidValue || !client || options?.isSupabaseConfigured === false) {
        setCloudSync({
          status: 'idle',
          lastSyncedAt: null,
          error: null,
          migratedCount: 0,
        });
        return;
      }

      await bootHydrationLockRef.current.run(
        uidValue,
        async () => {
          const runId = ++syncRunIdRef.current;
          const scope = getSoulCacheScope(uidValue);
          setCloudSync((prev) => ({
            ...prev,
            status: 'syncing',
            error: null,
          }));

          try {
            const activeProfile = profileRef.current;
            const profileCheck = activeProfile
              ? dirtyTrackerRef.current.shouldSyncProfile(activeProfile)
              : null;
            const profileSyncPromise =
              activeProfile && profileCheck?.changed
                ? upsertUserProfile(client, activeProfile, {
                    includeAvatar: profileCheck.includeAvatar,
                  }).then(() => {
                    profileCheck.commit();
                  })
                : Promise.resolve();

            let needsFirstTimeMigration = !hasCompletedCloudMigration(uidValue);
            let localSnapshotForMigration: SoulEngineState | null = null;
            if (needsFirstTimeMigration) {
              localSnapshotForMigration = loadAndMigrateSoulEngineState(
                INITIAL_SOUL_ENGINE_STATE,
                getScopedStorageKey(uidValue),
                getScopedMetaStorageKey(uidValue),
                uidValue
              );
              if (!hasLocalDataForFirstTimeMigration(localSnapshotForMigration)) {
                markCloudMigrationCompleted(uidValue);
                needsFirstTimeMigration = false;
              }
            }

            if (needsFirstTimeMigration && localSnapshotForMigration) {
              const [, remoteSnapshot] = await Promise.all([
                profileSyncPromise,
                fetchUserCloudState(client, uidValue),
              ]);

              if (syncRunIdRef.current !== runId || userIdRef.current !== uidValue) {
                return false;
              }

              const migrationRes = await runFirstTimeLocalMigration(
                client,
                uidValue,
                localSnapshotForMigration,
                remoteSnapshot
              );
              if (syncRunIdRef.current !== runId || userIdRef.current !== uidValue) {
                return false;
              }

              const pendingMsgIds = dirtyTrackerRef.current.getPendingMessageIds();
              const hydrated = hydrateCloudStateIntoLocal(migrationRes.snapshot, stateRef.current, {
                pendingMessageIds: pendingMsgIds,
              });
              stateRef.current = hydrated;
              setState(hydrated);

              const unconfirmedIds = new Set<string>(pendingMsgIds);
              for (const [sid, msgs] of Object.entries(hydrated.threads)) {
                const remoteIds = new Set(
                  (migrationRes.snapshot.threads[sid] || []).map((m) => m.id)
                );
                for (const m of msgs) {
                  if (!remoteIds.has(m.id)) {
                    unconfirmedIds.add(m.id);
                    dirtyTrackerRef.current.markMessageDirty(sid, m.id);
                  }
                }
              }
              dirtyTrackerRef.current.seedFromState(hydrated, { skipMessageIds: unconfirmedIds });
              if (dirtyTrackerRef.current.hasPendingDirty()) {
                scheduleDebouncedCloudSync();
              }

              if (hydrated.activeSoulId) {
                setSoulHasOlder(hydrated.activeSoulId, false);
                writeThroughSoulCacheFromState(scope, hydrated, hydrated.activeSoulId, {
                  bumpEpoch: false,
                  hasOlderMessages: false,
                });
              }

              scheduleLegacyPortraitScrubSweep(hydrated.souls);

              setCloudSync({
                status: 'synced',
                lastSyncedAt: Date.now(),
                error: null,
                migratedCount: migrationRes.migratedItems,
              });
              return true;
            }

            const preferredSoulId = stateRef.current.activeSoulId || undefined;
            const preEpoch = preferredSoulId
              ? getSoulMutationEpoch(scope, preferredSoulId)
              : 0;
            const [, { boot, activeBundle }] = await Promise.all([
              profileSyncPromise,
              fetchUserCloudBootState(client, uidValue, preferredSoulId),
            ]);

            if (syncRunIdRef.current !== runId || userIdRef.current !== uidValue) {
              return false;
            }

            const userSwitchedDuringBoot =
              Boolean(stateRef.current.activeSoulId) &&
              Boolean(preferredSoulId) &&
              stateRef.current.activeSoulId !== preferredSoulId;

            const targetBundleEpoch = activeBundle
              ? getSoulMutationEpoch(scope, activeBundle.soulId)
              : 0;
            const expectedEpoch = activeBundle?.soulId === preferredSoulId ? preEpoch : 0;
            const safeBundle =
              activeBundle && !userSwitchedDuringBoot && targetBundleEpoch === expectedEpoch
                ? { ...activeBundle, mutationEpoch: targetBundleEpoch }
                : null;

            const bootAdjusted = userSwitchedDuringBoot
              ? { ...boot, activeSoulId: stateRef.current.activeSoulId }
              : boot;

            const pendingMsgIds = dirtyTrackerRef.current.getPendingMessageIds();
            const hydrated = hydrateBootCloudStateIntoLocal(
              bootAdjusted,
              stateRef.current,
              safeBundle,
              { pendingMessageIds: pendingMsgIds }
            );
            stateRef.current = hydrated;
            setState(hydrated);

            const unconfirmedIds = new Set<string>(pendingMsgIds);
            if (safeBundle) {
              const bundleMsgIds = new Set(safeBundle.messages.map((m) => m.id));
              const oldestBundleTs = safeBundle.messages[0]?.createdAt ?? Number.POSITIVE_INFINITY;
              for (const m of hydrated.threads[safeBundle.soulId] || []) {
                if (
                  !bundleMsgIds.has(m.id) &&
                  (m.createdAt >= oldestBundleTs || unconfirmedIds.has(m.id))
                ) {
                  unconfirmedIds.add(m.id);
                  dirtyTrackerRef.current.markMessageDirty(safeBundle.soulId, m.id);
                }
              }
            }
            dirtyTrackerRef.current.seedFromState(hydrated, { skipMessageIds: unconfirmedIds });
            if (dirtyTrackerRef.current.hasPendingDirty()) {
              scheduleDebouncedCloudSync();
            }

            if (safeBundle) {
              setSoulHasOlder(safeBundle.soulId, safeBundle.hasOlderMessages);
              writeThroughSoulCacheFromState(scope, hydrated, safeBundle.soulId, {
                bumpEpoch: false,
                hasOlderMessages: safeBundle.hasOlderMessages,
              });
            }

            purgeExpiredLocalEventsInternal(hydrated);
            scheduleLegacyPortraitScrubSweep(hydrated.souls);

            // Ensure user's IANA timeZone & chatModel are persisted to user_settings for the 24/7 server heartbeat
            if (!boot.settingsRow?.timeZone || !boot.settingsRow?.chatModel) {
              void upsertUserSettings(
                client,
                uidValue,
                sanitizeUserSettingsForCloud(hydrated)
              ).catch(() => {});
            }

            setCloudSync({
              status: 'synced',
              lastSyncedAt: Date.now(),
              error: null,
              migratedCount: 0,
            });
            return true;
          } catch (err) {
            if (syncRunIdRef.current !== runId || userIdRef.current !== uidValue) {
              return false;
            }
            setCloudSync((prev) => ({
              ...prev,
              status: 'error',
              error: (err as Error).message || 'Failed to sync with Supabase.',
            }));
            return false;
          }
        },
        { force: syncOptions?.force }
      );
    },
    [options?.isSupabaseConfigured, scheduleLegacyPortraitScrubSweep, setSoulHasOlder]
  );

  // Trigger cloud load + one-time non-destructive migration when signed in
  useEffect(() => {
    if (!userId || options?.isSupabaseConfigured === false) {
      setCloudSync({
        status: 'idle',
        lastSyncedAt: null,
        error: null,
        migratedCount: 0,
      });
      return;
    }
    void syncWithCloud();
  }, [userId, options?.isSupabaseConfigured, syncWithCloud]);

  // Realtime listener for server-inserted autonomous Soul messages (avoids polling & duplicate outreach)
  useEffect(() => {
    const client = getSupabaseClient();
    if (!userId || !client || options?.isSupabaseConfigured === false) return;

    const channel = client
      .channel(`soul-messages-realtime-${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'messages',
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          if (payload.eventType === 'DELETE') return;
          const row = payload.new as Partial<SupabaseMessageRow> | null;
          if (!row) return;
          const soulId = String(row.soul_id || '').trim();
          const incoming = deserializeMessageRow(row);
          if (!soulId || !incoming) return;

          const next = commitState((prev) => {
            const current = prev.threads[soulId] || [];
            const existingIdx = current.findIndex((m) => m.id === incoming.id);
            if (existingIdx >= 0) {
              const reconciled = mergeChatMessagePreservingAudio(current[existingIdx], incoming);
              const updatedThread = current.map((m, i) => (i === existingIdx ? reconciled : m));
              return {
                ...prev,
                threads: {
                  ...prev.threads,
                  [soulId]: updatedThread,
                },
              };
            }
            const merged = [...current, incoming].sort((a, b) => a.createdAt - b.createdAt);
            return {
              ...prev,
              threads: {
                ...prev.threads,
                [soulId]: merged,
              },
            };
          });
          syncCacheForSoul(next, soulId, { bumpEpoch: false });
        }
      )
      .subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  }, [userId, options?.isSupabaseConfigured, syncCacheForSoul]);

  useEffect(() => {
    const root = document.documentElement;
    if (state.settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', state.settings.theme === 'dark' ? '#0E0E11' : '#F7F9FC');
    }
  }, [state.settings.theme]);

  const activeSoul: Soul | null =
    state.souls.find((s) => s.id === state.activeSoulId) || state.souls[0] || null;

  const activeGroup: GroupRoom | null = state.activeGroupId
    ? state.groups.find((g) => g.id === state.activeGroupId) || null
    : null;

  const activePersona: UserPersona =
    state.personas.find((p) => p.id === state.activePersonaId) ||
    state.personas[0] ||
    INITIAL_SOUL_ENGINE_STATE.personas[0];

  const selectSoul = (soulId: string) => {
    const scope = getSoulCacheScope(userIdRef.current);
    const cached = readCachedSoulBundle(scope, soulId);
    commitState((prev) => {
      const switched: SoulEngineState = {
        ...prev,
        activeSoulId: soulId,
        activeGroupId: null,
      };
      return cached
        ? mergeSoulBundleIntoState(switched, cached, { preserveAlreadyLoadedOlderMessages: true })
        : switched;
    });
    if (cached) {
      setSoulHasOlder(soulId, cached.hasOlderMessages);
    }
    dirtyTrackerRef.current.markSettingsDirty();
    scheduleDebouncedCloudSync();

    const uidValue = userIdRef.current;
    const client = getSupabaseClient();
    if (uidValue && client && options?.isSupabaseConfigured !== false) {
      const switchSeq = ++soulSwitchSeqRef.current;
      const startEpoch = getSoulMutationEpoch(scope, soulId);
      void (async () => {
        try {
          const fresh = await fetchSoulBundle(client, uidValue, soulId, {
            mutationEpoch: startEpoch,
          });
          if (!fresh || userIdRef.current !== uidValue) return;
          if (getSoulMutationEpoch(scope, soulId) !== startEpoch) return;

          setSoulHasOlder(soulId, fresh.hasOlderMessages);

          if (
            soulSwitchSeqRef.current === switchSeq ||
            stateRef.current.activeSoulId === soulId
          ) {
            const pendingForSoul = dirtyTrackerRef.current.getPendingMessageIds(soulId);
            const mergedState = commitState((prev) =>
              mergeSoulBundleIntoState(prev, fresh, {
                preserveAlreadyLoadedOlderMessages: true,
                pendingMessageIds: pendingForSoul,
              })
            );
            const freshIds = new Set(fresh.messages.map((m) => m.id));
            const oldestFreshTs = fresh.messages[0]?.createdAt ?? Number.POSITIVE_INFINITY;
            const unconfirmedForSoul = new Set<string>(pendingForSoul);
            for (const m of mergedState.threads[soulId] || []) {
              if (!freshIds.has(m.id) && (m.createdAt >= oldestFreshTs || unconfirmedForSoul.has(m.id))) {
                unconfirmedForSoul.add(m.id);
                dirtyTrackerRef.current.markMessageDirty(soulId, m.id);
              }
            }
            dirtyTrackerRef.current.seedFromState(mergedState, {
              skipMessageIds: unconfirmedForSoul,
            });
            if (dirtyTrackerRef.current.hasPendingDirty()) {
              scheduleDebouncedCloudSync();
            }
            writeThroughSoulCacheFromState(scope, mergedState, soulId, {
              bumpEpoch: false,
              hasOlderMessages: fresh.hasOlderMessages,
            });
            if (hasLegacyBase64Portrait(fresh.soul)) {
              scheduleLegacyPortraitScrubSweep([fresh.soul]);
            }
          } else {
            writeThroughSoulCacheFromState(scope, stateRef.current, soulId, {
              bumpEpoch: false,
              hasOlderMessages: fresh.hasOlderMessages,
            });
          }
        } catch {
          // Preserve cached / local state if background SWR refresh fails
        }
      })();
    }
  };

  const loadOlderMessages = useCallback(
    async (soulId: string) => {
      const client = getSupabaseClient();
      const uidValue = userIdRef.current;
      if (!client || !uidValue || !soulId) return;
      if (loadingOlderSoulIdRef.current === soulId) return;

      const currentThread = stateRef.current.threads[soulId] || [];
      const oldest = currentThread[0];
      if (!oldest) {
        setSoulHasOlder(soulId, false);
        return;
      }

      loadingOlderSoulIdRef.current = soulId;
      setLoadingOlderSoulId(soulId);
      const scope = getSoulCacheScope(uidValue);
      const startEpoch = getSoulMutationEpoch(scope, soulId);

      try {
        const beforeIso = new Date(oldest.createdAt).toISOString();
        const page = await fetchPaginatedSoulMessages(client, uidValue, soulId, {
          limit: SOUL_LATEST_MESSAGES_LIMIT,
          beforeCreatedAtIso: beforeIso,
        });
        if (userIdRef.current !== uidValue) return;
        setSoulHasOlder(soulId, page.hasOlderMessages);

        let updatedState = stateRef.current;
        if (page.messages.length > 0) {
          updatedState = commitState((prev) => {
            const existing = prev.threads[soulId] || [];
            const byId = new Map(existing.map((m) => [m.id, m]));
            let changed = false;
            for (const msg of page.messages) {
              const prevMsg = byId.get(msg.id);
              if (prevMsg) {
                const mergedMsg = mergeChatMessagePreservingAudio(prevMsg, msg);
                if (mergedMsg !== prevMsg) {
                  byId.set(msg.id, mergedMsg);
                  changed = true;
                }
              } else {
                byId.set(msg.id, msg);
                changed = true;
              }
            }
            if (!changed) return prev;
            return {
              ...prev,
              threads: {
                ...prev.threads,
                [soulId]: Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt),
              },
            };
          });
        }

        if (getSoulMutationEpoch(scope, soulId) === startEpoch) {
          writeThroughSoulCacheFromState(scope, updatedState, soulId, {
            bumpEpoch: false,
            hasOlderMessages: page.hasOlderMessages,
          });
        }
      } finally {
        if (loadingOlderSoulIdRef.current === soulId) {
          loadingOlderSoulIdRef.current = null;
          setLoadingOlderSoulId(null);
        }
      }
    },
    [setSoulHasOlder]
  );

  const selectGroup = (groupId: string) => {
    commitState((prev) => ({
      ...prev,
      activeGroupId: groupId,
    }));
    dirtyTrackerRef.current.markSettingsDirty();
    scheduleDebouncedCloudSync();
  };

  const saveSoul = (
    input: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): Soul => {
    const now = Date.now();
    const existing = input.id
      ? stateRef.current.souls.find((s) => s.id === input.id)
      : undefined;

    if (existing) {
      const savedSoul: Soul = { ...existing, ...input, id: existing.id, updatedAt: now };
      const portraitChanged =
        (existing.avatarUrl || '') !== (savedSoul.avatarUrl || '') ||
        (existing.avatarConfig?.portraitUrl || '') !== (savedSoul.avatarConfig?.portraitUrl || '');

      const next = commitState((prev) => ({
        ...prev,
        souls: prev.souls.map((s) => (s.id === existing.id ? savedSoul : s)),
      }));
      syncCacheForSoul(next, existing.id);

      dirtyTrackerRef.current.markSoulDirty(existing.id, { portraitChanged });
      dirtyTrackerRef.current.markMindMapDirty(existing.id);
      dirtyTrackerRef.current.markSettingsDirty();
      scheduleDebouncedCloudSync();

      if (hasLegacyBase64Portrait(savedSoul)) {
        scheduleLegacyPortraitScrubSweep([savedSoul]);
      }

      return savedSoul;
    }

    const newId = uid('soul');
    const savedSoul: Soul = {
      ...input,
      id: newId,
      createdAt: now,
      updatedAt: now,
    };
    const greetingMsg: ChatMessage[] = savedSoul.greeting.trim()
      ? [
          {
            id: uid('msg'),
            role: 'soul',
            speakerSoulId: newId,
            variants: [savedSoul.greeting.trim()],
            activeVariantIndex: 0,
            createdAt: now,
          },
        ]
      : [];

    const next = commitState((prev) => ({
      ...prev,
      souls: [savedSoul, ...prev.souls],
      activeSoulId: newId,
      activeGroupId: null,
      threads: {
        ...prev.threads,
        [newId]: greetingMsg,
      },
    }));
    setSoulHasOlder(newId, false);
    syncCacheForSoul(next, newId, { hasOlderMessages: false });

    dirtyTrackerRef.current.markSoulDirty(newId, { portraitChanged: true });
    dirtyTrackerRef.current.markMindMapDirty(newId);
    if (greetingMsg[0]) {
      dirtyTrackerRef.current.markMessageDirty(newId, greetingMsg[0].id);
    }
    dirtyTrackerRef.current.markSettingsDirty();
    flushDirtyCloudSync();

    if (hasLegacyBase64Portrait(savedSoul)) {
      scheduleLegacyPortraitScrubSweep([savedSoul]);
    }

    return savedSoul;
  };

  const updateSoulPatch = (soulId: string, patch: Partial<Soul>) => {
    const prevSoul = stateRef.current.souls.find((s) => s.id === soulId);
    const expressionOnly = isExpressionOnlySoulPatch(prevSoul, patch);

    const now = Date.now();
    const next = commitState((prev) => ({
      ...prev,
      souls: prev.souls.map((s) =>
        s.id === soulId ? { ...s, ...patch, updatedAt: now } : s
      ),
    }));
    syncCacheForSoul(next, soulId);

    // Transient expression animations stay local/cached without re-upserting the Soul row
    if (expressionOnly) {
      return;
    }

    const target = next.souls.find((s) => s.id === soulId);
    if (target) {
      const portraitChanged =
        (prevSoul?.avatarUrl || '') !== (target.avatarUrl || '') ||
        (prevSoul?.avatarConfig?.portraitUrl || '') !== (target.avatarConfig?.portraitUrl || '');

      dirtyTrackerRef.current.markSoulDirty(soulId, { portraitChanged });
      scheduleDebouncedCloudSync();

      if (hasLegacyBase64Portrait(target)) {
        scheduleLegacyPortraitScrubSweep([target]);
      }
    }
  };

  const updateSoulPermissions = (soulId: string, patch: Partial<SoulServicePermissions>) => {
    const now = Date.now();
    const next = commitState((prev) => ({
      ...prev,
      souls: prev.souls.map((s) =>
        s.id === soulId
          ? {
              ...s,
              permissions: {
                ...DEFAULT_SOUL_PERMISSIONS,
                ...(s.permissions || {}),
                ...patch,
              },
              updatedAt: now,
            }
          : s
      ),
    }));
    syncCacheForSoul(next, soulId);
    // Permissions sync cleanly via `user_settings.perSoulPermissions` without upserting full Soul row
    dirtyTrackerRef.current.markSettingsDirty();
    scheduleDebouncedCloudSync();
  };

  const deleteSoul = (soulId: string) => {
    const prevSnapshot = stateRef.current;
    const affectedGroups: GroupRoom[] = [];
    commitState((prev) => {
      const remaining = prev.souls.filter((s) => s.id !== soulId);
      const nextThreads = { ...prev.threads };
      delete nextThreads[soulId];
      const nextActiveSoulId =
        prev.activeSoulId === soulId ? remaining[0]?.id || '' : prev.activeSoulId;

      const updatedGroups = prev.groups.map((g) => {
        if (!g.soulIds.includes(soulId) && g.focusSoulId !== soulId) return g;
        const cleaned: GroupRoom = {
          ...g,
          soulIds: g.soulIds.filter((id) => id !== soulId),
          focusSoulId: g.focusSoulId === soulId ? null : g.focusSoulId,
        };
        affectedGroups.push(cleaned);
        return cleaned;
      });

      return {
        ...prev,
        souls: remaining,
        activeSoulId: nextActiveSoulId,
        threads: nextThreads,
        memories: prev.memories.filter((m) => m.soulId !== soulId),
        diaries: prev.diaries.filter((d) => d.soulId !== soulId),
        journals: prev.journals.filter((j) => j.soulId !== soulId),
        calendarEvents: prev.calendarEvents.filter((c) => c.soulId !== soulId),
        branches: prev.branches.filter((b) => b.soulId !== soulId),
        groups: updatedGroups,
      };
    });

    const tracker = dirtyTrackerRef.current;
    tracker.unmarkSoulCascade(soulId);
    tracker.unmarkSoulMemories(soulId, prevSnapshot);
    for (const j of prevSnapshot.journals) {
      if (j.soulId === soulId) tracker.unmarkJournal(j.id);
    }
    for (const d of prevSnapshot.diaries) {
      if (d.soulId === soulId) tracker.unmarkDiary(d.id);
    }
    for (const c of prevSnapshot.calendarEvents) {
      if (c.soulId === soulId) tracker.unmarkCalendarEvent(c.id);
    }
    for (const b of prevSnapshot.branches) {
      if (b.soulId === soulId) tracker.unmarkBranch(b.id);
    }

    const scope = getSoulCacheScope(userIdRef.current);
    bumpSoulMutationEpoch(scope, soulId);
    invalidateCachedSoulBundle(scope, soulId);
    setSoulHasOlder(soulId, false);

    enqueueCloudWrite(async (client, uidValue) => {
      await deleteSoulCascade(client, uidValue, soulId);
      if (affectedGroups.length > 0) {
        await upsertGroupsBatch(client, uidValue, affectedGroups);
      }
    });
    tracker.markSettingsDirty();
    scheduleDebouncedCloudSync();
  };

  const appendMessage = (
    target: { type: 'soul'; soulId: string } | { type: 'group'; groupId: string },
    message: ChatMessage
  ) => {
    const next = commitState((prev) => {
      if (target.type === 'soul') {
        const list = prev.threads[target.soulId] || [];
        return {
          ...prev,
          threads: {
            ...prev.threads,
            [target.soulId]: [...list, message],
          },
        };
      }
      return {
        ...prev,
        groups: prev.groups.map((g) =>
          g.id === target.groupId
            ? { ...g, messages: [...g.messages, message], updatedAt: Date.now() }
            : g
        ),
      };
    });

    if (target.type === 'soul') {
      syncCacheForSoul(next, target.soulId);
      dirtyTrackerRef.current.markMessageDirty(target.soulId, message.id);
      scheduleDebouncedCloudSync();
    } else {
      dirtyTrackerRef.current.markGroupDirty(target.groupId);
      dirtyTrackerRef.current.markGroupMessageDirty(target.groupId, message.id);
      scheduleDebouncedCloudSync();
    }
  };

  const updateMessageVariant = (
    target: { type: 'soul'; soulId: string } | { type: 'group'; groupId: string },
    messageId: string,
    updater: (msg: ChatMessage) => ChatMessage
  ) => {
    const next = commitState((prev) => {
      if (target.type === 'soul') {
        const list = prev.threads[target.soulId] || [];
        return {
          ...prev,
          threads: {
            ...prev.threads,
            [target.soulId]: list.map((m) => (m.id === messageId ? updater(m) : m)),
          },
        };
      }
      return {
        ...prev,
        groups: prev.groups.map((g) =>
          g.id === target.groupId
            ? {
                ...g,
                messages: g.messages.map((m) => (m.id === messageId ? updater(m) : m)),
              }
            : g
        ),
      };
    });

    if (target.type === 'soul') {
      syncCacheForSoul(next, target.soulId);
      dirtyTrackerRef.current.markMessageDirty(target.soulId, messageId);
      scheduleDebouncedCloudSync();
    } else {
      dirtyTrackerRef.current.markGroupMessageDirty(target.groupId, messageId);
      scheduleDebouncedCloudSync();
    }
  };

  const deleteMessage = (
    target: { type: 'soul'; soulId: string } | { type: 'group'; groupId: string },
    messageId: string
  ) => {
    const next = commitState((prev) => {
      if (target.type === 'soul') {
        const list = prev.threads[target.soulId] || [];
        return {
          ...prev,
          threads: {
            ...prev.threads,
            [target.soulId]: list.filter((m) => m.id !== messageId),
          },
        };
      }
      return {
        ...prev,
        groups: prev.groups.map((g) =>
          g.id === target.groupId
            ? { ...g, messages: g.messages.filter((m) => m.id !== messageId) }
            : g
        ),
      };
    });

    if (target.type === 'soul') {
      syncCacheForSoul(next, target.soulId);
      dirtyTrackerRef.current.unmarkMessage(messageId);
      enqueueCloudWrite((client, uidValue) => deleteMessageRow(client, uidValue, messageId));
    } else {
      dirtyTrackerRef.current.unmarkGroupMessage(messageId);
      enqueueCloudWrite((client, uidValue) => deleteGroupMessageRow(client, uidValue, messageId));
    }
  };

  const createBranchFromMessage = (soulId: string, messageId: string, title?: string) => {
    const list = stateRef.current.threads[soulId] || [];
    const idx = list.findIndex((m) => m.id === messageId);
    if (idx < 0) return '';

    const snapshot: ChatBranch = {
      id: uid('branch'),
      soulId,
      title: title?.trim() || `Saved thread (${list.length} msgs)`,
      messages: list,
      createdAt: Date.now(),
    };
    const truncated = list.slice(0, idx + 1);
    const next = commitState((prev) => ({
      ...prev,
      branches: [snapshot, ...prev.branches],
      threads: {
        ...prev.threads,
        [soulId]: truncated,
      },
    }));
    syncCacheForSoul(next, soulId);
    dirtyTrackerRef.current.unmarkSoulMessages(soulId);

    enqueueCloudWrite(async (client, uidValue) => {
      await Promise.all([
        clearSoulMessages(client, uidValue, soulId, truncated),
        upsertChatBranch(client, uidValue, snapshot),
      ]);
    });
    return snapshot.id;
  };

  const switchToBranch = (branchId: string) => {
    const branch = stateRef.current.branches.find((b) => b.id === branchId);
    if (!branch) return;
    const currentList = stateRef.current.threads[branch.soulId] || [];
    const swapBranch: ChatBranch = {
      id: uid('branch'),
      soulId: branch.soulId,
      title: `Previous thread (${currentList.length} msgs)`,
      messages: currentList,
      createdAt: Date.now(),
    };
    const next = commitState((prev) => ({
      ...prev,
      activeSoulId: branch.soulId,
      activeGroupId: null,
      threads: {
        ...prev.threads,
        [branch.soulId]: branch.messages,
      },
      branches: [swapBranch, ...prev.branches.filter((b) => b.id !== branchId)],
    }));
    setSoulHasOlder(branch.soulId, false);
    syncCacheForSoul(next, branch.soulId, { hasOlderMessages: false });
    dirtyTrackerRef.current.unmarkSoulMessages(branch.soulId);
    dirtyTrackerRef.current.unmarkBranch(branchId);

    enqueueCloudWrite(async (client, uidValue) => {
      await Promise.all([
        clearSoulMessages(client, uidValue, branch.soulId, branch.messages),
        upsertChatBranch(client, uidValue, swapBranch),
        deleteChatBranchRow(client, uidValue, branchId),
      ]);
    });
  };

  const deleteBranch = (branchId: string) => {
    const targetBranch = stateRef.current.branches.find((b) => b.id === branchId);
    const next = commitState((prev) => ({
      ...prev,
      branches: prev.branches.filter((b) => b.id !== branchId),
    }));
    if (targetBranch) {
      syncCacheForSoul(next, targetBranch.soulId);
    }
    dirtyTrackerRef.current.unmarkBranch(branchId);
    enqueueCloudWrite((client, uidValue) => deleteChatBranchRow(client, uidValue, branchId));
  };

  const rewindToMessage = (
    target: { type: 'soul'; soulId: string } | { type: 'group'; groupId: string },
    messageId: string
  ) => {
    if (target.type === 'soul') {
      createBranchFromMessage(target.soulId, messageId);
      return;
    }
    const prevGroup = stateRef.current.groups.find((g) => g.id === target.groupId);
    const prevIdx = prevGroup ? prevGroup.messages.findIndex((m) => m.id === messageId) : -1;
    if (prevIdx < 0) return;

    const next = commitState((prev) => ({
      ...prev,
      groups: prev.groups.map((g) => {
        if (g.id !== target.groupId) return g;
        const idx = g.messages.findIndex((m) => m.id === messageId);
        if (idx < 0) return g;
        return { ...g, messages: g.messages.slice(0, idx + 1) };
      }),
    }));

    dirtyTrackerRef.current.unmarkGroupMessages(target.groupId);
    const updatedGroup = next.groups.find((g) => g.id === target.groupId);
    if (updatedGroup) {
      enqueueCloudWrite((client, uidValue) =>
        clearGroupMessagesRemote(client, uidValue, target.groupId, updatedGroup.messages)
      );
    }
  };

  const resetThread = (soulId: string) => {
    const soul = stateRef.current.souls.find((s) => s.id === soulId);
    const greetingMsg: ChatMessage[] = soul?.greeting.trim()
      ? [
          {
            id: uid('msg'),
            role: 'soul',
            speakerSoulId: soul.id,
            variants: [soul.greeting.trim()],
            activeVariantIndex: 0,
            createdAt: Date.now(),
          },
        ]
      : [];

    const next = commitState((prev) => ({
      ...prev,
      threads: {
        ...prev.threads,
        [soulId]: greetingMsg,
      },
    }));
    setSoulHasOlder(soulId, false);
    syncCacheForSoul(next, soulId, { hasOlderMessages: false });
    dirtyTrackerRef.current.unmarkSoulMessages(soulId);

    enqueueCloudWrite((client, uidValue) =>
      clearSoulMessages(client, uidValue, soulId, greetingMsg)
    );
  };

  const clearGroupMessages = (groupId: string) => {
    const next = commitState((prev) => ({
      ...prev,
      groups: prev.groups.map((g) =>
        g.id === groupId ? { ...g, messages: [], updatedAt: Date.now() } : g
      ),
    }));

    dirtyTrackerRef.current.unmarkGroupMessages(groupId);
    const grp = next.groups.find((g) => g.id === groupId);
    enqueueCloudWrite(async (client, uidValue) => {
      await Promise.all([
        clearGroupMessagesRemote(client, uidValue, groupId, []),
        grp ? upsertGroup(client, uidValue, grp) : Promise.resolve(),
      ]);
    });
  };

  const addMemories = (items: Array<Omit<MemoryItem, 'id' | 'createdAt'>>) => {
    if (!items.length) return;
    const now = Date.now();
    let batchResult: ReturnType<typeof mergeMemoriesBatch> | null = null;
    const next = commitState((prev) => {
      batchResult = mergeMemoriesBatch(prev.memories, items, {
        now,
        createId: () => uid('mem'),
      });
      return {
        ...prev,
        memories: batchResult.nextMemories,
      };
    });
    const touched = batchResult
      ? [...(batchResult as ReturnType<typeof mergeMemoriesBatch>).inserted, ...(batchResult as ReturnType<typeof mergeMemoriesBatch>).merged]
      : [];
    for (const sid of new Set(touched.map((m) => m.soulId))) {
      syncCacheForSoul(next, sid);
    }
    if (batchResult) {
      for (const memId of (batchResult as ReturnType<typeof mergeMemoriesBatch>).affectedIds) {
        dirtyTrackerRef.current.markMemoryDirty(memId);
      }
    }
    if (touched.length > 0) {
      scheduleDebouncedCloudSync();
    }
  };

  const toggleMemoryPin = (memoryId: string) => {
    const next = commitState((prev) => ({
      ...prev,
      memories: prev.memories.map((m) =>
        m.id === memoryId ? { ...m, pinned: !m.pinned } : m
      ),
    }));
    const updated = next.memories.find((m) => m.id === memoryId);
    if (updated) {
      syncCacheForSoul(next, updated.soulId);
      dirtyTrackerRef.current.markMemoryDirty(updated.id);
      scheduleDebouncedCloudSync();
    }
  };

  const deleteMemory = (memoryId: string) => {
    const existingMem = stateRef.current.memories.find((m) => m.id === memoryId);
    const next = commitState((prev) => ({
      ...prev,
      memories: prev.memories.filter((m) => m.id !== memoryId),
    }));
    if (existingMem) {
      syncCacheForSoul(next, existingMem.soulId);
    }
    dirtyTrackerRef.current.unmarkMemory(memoryId);
    enqueueCloudWrite((client, uidValue) => deleteMemoryRow(client, uidValue, memoryId));
  };

  const clearSoulMemories = (soulId: string) => {
    dirtyTrackerRef.current.unmarkSoulMemories(soulId, stateRef.current);
    const next = commitState((prev) => ({
      ...prev,
      memories: prev.memories.filter((m) => m.soulId !== soulId),
    }));
    syncCacheForSoul(next, soulId);
    enqueueCloudWrite((client, uidValue) => clearSoulMemoriesRemote(client, uidValue, soulId));
  };

  const updateMindMap = (soulId: string, patch: MindMapPatch) => {
    const now = Date.now();
    const createdOverflowJournals: JournalEntry[] = [];
    const next = commitState((prev) => {
      const persona =
        prev.personas.find((p) => p.id === prev.activePersonaId) || prev.personas[0];
      const pinnedSummaries = prev.memories
        .filter((m) => m.soulId === soulId && m.pinned)
        .map((m) => m.summary);
      let updatedSouls = prev.souls;
      updatedSouls = prev.souls.map((s) => {
        if (s.id !== soulId) return s;
        const compressed = mergeCumulativeMindMapWithOverflow(s.mindMap, patch, {
          soulId,
          userName: persona?.name,
          pinnedSummaries,
          now,
        });
        compressed.overflowJournals.forEach((j, idx) => {
          createdOverflowJournals.push({
            ...j,
            id: uid('jour'),
            createdAt: now + idx,
          });
        });
        return {
          ...s,
          mindMap: compressed.mindMap,
          updatedAt: now,
        };
      });
      return {
        ...prev,
        souls: updatedSouls,
        journals:
          createdOverflowJournals.length > 0
            ? [...createdOverflowJournals, ...prev.journals]
            : prev.journals,
      };
    });

    syncCacheForSoul(next, soulId);
    // Sync only `mind_maps` table without re-upserting full `souls` row
    dirtyTrackerRef.current.markMindMapDirty(soulId);
    for (const jnl of createdOverflowJournals) {
      dirtyTrackerRef.current.markJournalDirty(jnl.id);
    }
    scheduleDebouncedCloudSync();
  };

  const resetMindMap = (soulId: string) => {
    const now = Date.now();
    const next = commitState((prev) => ({
      ...prev,
      souls: prev.souls.map((s) =>
        s.id === soulId
          ? {
              ...s,
              mindMap: createEmptyMindMap(now),
              updatedAt: now,
            }
          : s
      ),
    }));

    syncCacheForSoul(next, soulId);
    dirtyTrackerRef.current.markMindMapDirty(soulId);
    scheduleDebouncedCloudSync();
  };

  const addDiaryEntry = (entry: Omit<DiaryEntry, 'id' | 'createdAt'>) => {
    const created: DiaryEntry = { ...entry, id: uid('diary'), createdAt: Date.now() };
    const next = commitState((prev) => ({
      ...prev,
      diaries: [created, ...prev.diaries],
    }));
    syncCacheForSoul(next, created.soulId);
    dirtyTrackerRef.current.markDiaryDirty(created.id);
    scheduleDebouncedCloudSync();
  };

  const deleteDiaryEntry = (id: string) => {
    const existingDiary = stateRef.current.diaries.find((d) => d.id === id);
    const next = commitState((prev) => ({
      ...prev,
      diaries: prev.diaries.filter((d) => d.id !== id),
    }));
    if (existingDiary) {
      syncCacheForSoul(next, existingDiary.soulId);
    }
    dirtyTrackerRef.current.unmarkDiary(id);
    enqueueCloudWrite((client, uidValue) => deleteDiaryRow(client, uidValue, id));
  };

  const addJournal = (entry: Omit<JournalEntry, 'id' | 'createdAt'>) => {
    const created: JournalEntry = { ...entry, id: uid('jour'), createdAt: Date.now() };
    const next = commitState((prev) => ({
      ...prev,
      journals: [created, ...prev.journals],
    }));
    invalidateCacheForJournalTarget(next, created.soulId);
    dirtyTrackerRef.current.markJournalDirty(created.id);
    scheduleDebouncedCloudSync();
  };

  const toggleJournalPinned = (journalId: string) => {
    const next = commitState((prev) => ({
      ...prev,
      journals: prev.journals.map((j) =>
        j.id === journalId ? { ...j, pinnedAlways: !j.pinnedAlways } : j
      ),
    }));
    const updated = next.journals.find((j) => j.id === journalId);
    if (updated) {
      invalidateCacheForJournalTarget(next, updated.soulId);
      dirtyTrackerRef.current.markJournalDirty(updated.id);
      scheduleDebouncedCloudSync();
    }
  };

  const deleteJournal = (journalId: string) => {
    const existingJournal = stateRef.current.journals.find((j) => j.id === journalId);
    const next = commitState((prev) => ({
      ...prev,
      journals: prev.journals.filter((j) => j.id !== journalId),
    }));
    if (existingJournal) {
      invalidateCacheForJournalTarget(next, existingJournal.soulId);
    }
    dirtyTrackerRef.current.unmarkJournal(journalId);
    enqueueCloudWrite((client, uidValue) => deleteJournalRow(client, uidValue, journalId));
  };

  const addCalendarEvent = (ev: Omit<CalendarEvent, 'id'>) => {
    const created: CalendarEvent = { ...ev, id: uid('cal') };
    const next = commitState((prev) => ({
      ...prev,
      calendarEvents: [created, ...prev.calendarEvents],
    }));
    syncCacheForSoul(next, created.soulId);
    dirtyTrackerRef.current.markCalendarEventDirty(created.id);
    scheduleDebouncedCloudSync();
  };

  const deleteCalendarEvent = (id: string) => {
    const existingEv = stateRef.current.calendarEvents.find((c) => c.id === id);
    const next = commitState((prev) => ({
      ...prev,
      calendarEvents: prev.calendarEvents.filter((c) => c.id !== id),
    }));
    if (existingEv) {
      syncCacheForSoul(next, existingEv.soulId);
    }
    dirtyTrackerRef.current.unmarkCalendarEvent(id);
    enqueueCloudWrite((client, uidValue) => deleteCalendarEventRow(client, uidValue, id));
  };

  const upsertGoogleCalendarEvents = (soulId: string, googleEvents: CalendarEvent[]) => {
    const prevGoogleIds = stateRef.current.calendarEvents
      .filter((ev) => ev.soulId === soulId && ev.source === 'google')
      .map((ev) => ev.id);
    for (const id of prevGoogleIds) {
      dirtyTrackerRef.current.unmarkCalendarEvent(id);
    }
    const next = commitState((prev) => {
      const preserved = prev.calendarEvents.filter(
        (ev) => !(ev.soulId === soulId && ev.source === 'google')
      );
      return {
        ...prev,
        calendarEvents: [...googleEvents, ...preserved],
      };
    });
    syncCacheForSoul(next, soulId);
    enqueueCloudWrite((client, uidValue) =>
      replaceGoogleCalendarEventsRemote(client, uidValue, soulId, googleEvents)
    );
  };

  const purgeExpiredLocalEventsInternal = useCallback(
    (sourceState?: SoulEngineState) => {
      const nowDate = new Date();
      const targetState = sourceState || stateRef.current;
      const expiredLocalIds = targetState.calendarEvents
        .filter((ev) => ev.source !== 'google' && isCalendarEventExpired(ev, nowDate))
        .map((ev) => ev.id);

      if (expiredLocalIds.length === 0) return;

      const expiredSet = new Set(expiredLocalIds);
      const affectedSoulIds = Array.from(
        new Set(
          targetState.calendarEvents
            .filter((ev) => expiredSet.has(ev.id))
            .map((ev) => ev.soulId)
        )
      );

      const next = commitState((prev) => ({
        ...prev,
        calendarEvents: prev.calendarEvents.filter((ev) => !expiredSet.has(ev.id)),
      }));

      for (const id of expiredLocalIds) {
        dirtyTrackerRef.current.unmarkCalendarEvent(id);
      }
      for (const sid of affectedSoulIds) {
        syncCacheForSoul(next, sid);
      }
      enqueueCloudWrite((client, uidValue) =>
        deleteCalendarEventsBatch(client, uidValue, expiredLocalIds)
      );
    },
    [commitState, enqueueCloudWrite, syncCacheForSoul]
  );

  useEffect(() => {
    purgeExpiredLocalEventsInternal();
  }, [purgeExpiredLocalEventsInternal]);

  const applyPostTurnExtraction = (
    soulId: string,
    extraction: PostTurnExtractionResult,
    options?: { memoryEmbeddingsBySummary?: Record<string, number[]> }
  ) => {
    const now = Date.now();
    const nowDate = new Date(now);
    const currentSoul = stateRef.current.souls.find((s) => s.id === soulId);
    if (!currentSoul) return;

    const durableIncoming = filterDurableExtractedMemories(
      (extraction.newMemories || []).map((rawMem) => {
        const cat =
          rawMem?.category === 'fact' ||
          rawMem?.category === 'episode' ||
          rawMem?.category === 'preference' ||
          rawMem?.category === 'relationship'
            ? rawMem.category
            : ('fact' as const);
        const tier =
          rawMem?.tier === 'medium' || rawMem?.tier === 'long' ? rawMem.tier : ('medium' as const);
        const imp =
          rawMem?.importance === 1 || rawMem?.importance === 2 || rawMem?.importance === 3
            ? rawMem.importance
            : (2 as const);
        const cleanSummary = String(rawMem?.summary || '').trim();
        const vec = cleanSummary
          ? options?.memoryEmbeddingsBySummary?.[cleanSummary.toLowerCase()]
          : undefined;
        return {
          soulId,
          summary: cleanSummary,
          category: cat,
          tier,
          importance: imp,
          pinned: false,
          ...(Array.isArray(vec) && vec.length > 0 ? { embedding: vec } : {}),
        };
      })
    );

    const memBatch = mergeMemoriesBatch(stateRef.current.memories, durableIncoming, {
      now,
      createId: () => uid('mem'),
    });

    const existingEventKeys = new Set(
      stateRef.current.calendarEvents
        .filter((ev) => ev.soulId === soulId)
        .map((ev) => {
          const t = new Date(ev.dateTimeISO).getTime();
          const bucket = Number.isNaN(t) ? ev.dateTimeISO : String(Math.floor(t / 60000));
          return `${ev.title.trim().toLowerCase()}::${bucket}`;
        })
    );

    const createdEvents: CalendarEvent[] = [];
    for (const rawEv of extraction.newCalendarEvents || []) {
      const title = String(rawEv?.title || '').trim();
      const rawStart = String(rawEv?.dateTimeISO || '').trim();
      if (!title || !rawStart) continue;
      const parsedStart = new Date(rawStart);
      if (Number.isNaN(parsedStart.getTime())) continue;
      const dateTimeISO = parsedStart.toISOString();
      let endDateTimeISO: string | undefined;
      if (rawEv.endDateTimeISO) {
        const parsedEnd = new Date(rawEv.endDateTimeISO);
        if (!Number.isNaN(parsedEnd.getTime())) {
          endDateTimeISO = parsedEnd.toISOString();
        }
      }
      const candidate: CalendarEvent = {
        id: uid('cal'),
        soulId,
        title,
        dateTimeISO,
        ...(endDateTimeISO ? { endDateTimeISO } : {}),
        notes: String(rawEv?.notes || '').trim(),
        source: 'local',
      };
      if (isCalendarEventExpired(candidate, nowDate)) continue;
      const key = `${title.toLowerCase()}::${Math.floor(parsedStart.getTime() / 60000)}`;
      if (existingEventKeys.has(key)) continue;
      existingEventKeys.add(key);
      createdEvents.push(candidate);
    }

    const completedEventSet = new Set(
      (extraction.completedEventIds || []).map((id) => String(id || '').trim()).filter(Boolean)
    );
    const removedLocalEventIds = stateRef.current.calendarEvents
      .filter(
        (ev) =>
          ev.soulId === soulId &&
          ev.source !== 'google' &&
          (completedEventSet.has(ev.id) || isCalendarEventExpired(ev, nowDate))
      )
      .map((ev) => ev.id);
    const removedEventSet = new Set(removedLocalEventIds);

    const persona =
      stateRef.current.personas.find((p) => p.id === stateRef.current.activePersonaId) ||
      stateRef.current.personas[0];
    const pinnedSummaries = memBatch.nextMemories
      .filter((m) => m.soulId === soulId && m.pinned)
      .map((m) => m.summary);

    const compressedMap = mergeCumulativeMindMapWithOverflow(
      currentSoul.mindMap,
      {
        activeGoals: extraction.newGoals,
        resolvedGoals: extraction.completedGoals,
        openThreads: extraction.newThreads,
        resolvedThreads: extraction.resolvedThreads,
        learnedFacts: extraction.learnedFacts,
        ...(extraction.emotionalTrajectory
          ? { emotionalTrajectory: extraction.emotionalTrajectory }
          : {}),
        ...(extraction.relationshipDynamic
          ? { relationshipDynamic: extraction.relationshipDynamic }
          : {}),
        evolutionSummary: extraction.evolutionSummary,
      },
      {
        soulId,
        userName: persona?.name,
        pinnedSummaries,
        now,
      }
    );
    const nextMindMap = compressedMap.mindMap;
    const createdOverflowJournals: JournalEntry[] = compressedMap.overflowJournals.map((j, idx) => ({
      ...j,
      id: uid('jour'),
      createdAt: now + idx,
    }));

    const mindMapChanged =
      nextMindMap.lastUpdatedAt !== currentSoul.mindMap.lastUpdatedAt ||
      nextMindMap.evolutionLog.length !== currentSoul.mindMap.evolutionLog.length ||
      nextMindMap.activeGoals.length !== currentSoul.mindMap.activeGoals.length ||
      nextMindMap.openThreads.length !== currentSoul.mindMap.openThreads.length ||
      nextMindMap.learnedFacts.length !== currentSoul.mindMap.learnedFacts.length ||
      nextMindMap.emotionalTrajectory !== currentSoul.mindMap.emotionalTrajectory ||
      nextMindMap.relationshipDynamic !== currentSoul.mindMap.relationshipDynamic ||
      createdOverflowJournals.length > 0;

    const cleanNextSharedNotes = (extraction.updatedSharedNotes || '').trim();
    const sharedNotesChanged =
      Boolean(extraction.sharedNotesChanged) &&
      cleanNextSharedNotes !== (currentSoul.sharedNotes || '').trim();

    if (
      memBatch.affectedIds.length === 0 &&
      createdEvents.length === 0 &&
      removedLocalEventIds.length === 0 &&
      !mindMapChanged &&
      !sharedNotesChanged
    ) {
      return;
    }

    const next = commitState((prev) => ({
      ...prev,
      memories: memBatch.affectedIds.length > 0 ? memBatch.nextMemories : prev.memories,
      journals:
        createdOverflowJournals.length > 0
          ? [...createdOverflowJournals, ...prev.journals]
          : prev.journals,
      calendarEvents: [
        ...createdEvents,
        ...prev.calendarEvents.filter((ev) => !removedEventSet.has(ev.id)),
      ],
      souls: prev.souls.map((s) =>
        s.id === soulId
          ? {
              ...s,
              ...(mindMapChanged ? { mindMap: nextMindMap } : {}),
              ...(sharedNotesChanged ? { sharedNotes: cleanNextSharedNotes } : {}),
              updatedAt: now,
            }
          : s
      ),
    }));

    syncCacheForSoul(next, soulId);
    const tracker = dirtyTrackerRef.current;
    for (const memId of memBatch.affectedIds) tracker.markMemoryDirty(memId);
    for (const jnl of createdOverflowJournals) tracker.markJournalDirty(jnl.id);
    for (const ev of createdEvents) tracker.markCalendarEventDirty(ev.id);
    for (const id of removedLocalEventIds) tracker.unmarkCalendarEvent(id);
    if (mindMapChanged) tracker.markMindMapDirty(soulId);
    if (sharedNotesChanged) tracker.markSoulDirty(soulId, { portraitChanged: false });
    if (removedLocalEventIds.length > 0) {
      enqueueCloudWrite((client, uidValue) =>
        deleteCalendarEventsBatch(client, uidValue, removedLocalEventIds)
      );
    }
    scheduleDebouncedCloudSync();
  };

  const replaceEntireState = (nextState: unknown) => {
    const migrated = migrateLegacyState(nextState, INITIAL_SOUL_ENGINE_STATE);
    const scope = getSoulCacheScope(userIdRef.current);
    const evictedIds = invalidateAllCachedSoulBundles(scope);
    bumpAllSoulMutationEpochs(
      scope,
      Array.from(new Set([...migrated.souls.map((s) => s.id), ...evictedIds]))
    );
    hasOlderMessagesBySoulRef.current = {};
    setHasOlderMessagesBySoul({});
    stateRef.current = migrated;
    setState(migrated);
    dirtyTrackerRef.current.resetAll();
    if (migrated.activeSoulId) {
      syncCacheForSoul(migrated, migrated.activeSoulId, {
        bumpEpoch: false,
        hasOlderMessages: false,
      });
    }
    enqueueCloudWrite(async (client, uidValue) => {
      const scrubbedSouls = await Promise.all(
        migrated.souls.map((s) => scrubSingleSoulLegacyPortrait(s))
      );
      const cleanState: SoulEngineState = {
        ...stateRef.current,
        souls: scrubbedSouls,
      };
      await syncFullBackupSnapshotToCloud(client, uidValue, cleanState);
      dirtyTrackerRef.current.seedFromState(cleanState);
    });
  };

  const createGroupRoom = (room: Omit<GroupRoom, 'id' | 'messages' | 'updatedAt'>) => {
    const newRoom: GroupRoom = {
      ...room,
      id: uid('group'),
      messages: [],
      updatedAt: Date.now(),
    };
    commitState((prev) => ({
      ...prev,
      groups: [newRoom, ...prev.groups],
      activeGroupId: newRoom.id,
    }));
    dirtyTrackerRef.current.markGroupDirty(newRoom.id);
    dirtyTrackerRef.current.markSettingsDirty();
    scheduleDebouncedCloudSync();
    return newRoom;
  };

  const updateGroupRoom = (groupId: string, patch: Partial<GroupRoom>) => {
    commitState((prev) => ({
      ...prev,
      groups: prev.groups.map((g) => (g.id === groupId ? { ...g, ...patch } : g)),
    }));
    dirtyTrackerRef.current.markGroupDirty(groupId);
    scheduleDebouncedCloudSync();
  };

  const deleteGroupRoom = (groupId: string) => {
    dirtyTrackerRef.current.unmarkGroupCascade(groupId);
    commitState((prev) => ({
      ...prev,
      groups: prev.groups.filter((g) => g.id !== groupId),
      activeGroupId: prev.activeGroupId === groupId ? null : prev.activeGroupId,
    }));
    enqueueCloudWrite((client, uidValue) => deleteGroupCascade(client, uidValue, groupId));
    dirtyTrackerRef.current.markSettingsDirty();
    scheduleDebouncedCloudSync();
  };

  const selectPersona = (id: string) => {
    commitState((prev) => ({ ...prev, activePersonaId: id }));
    dirtyTrackerRef.current.markSettingsDirty();
    scheduleDebouncedCloudSync();
  };

  const addPersona = (p: Omit<UserPersona, 'id'>) => {
    const created: UserPersona = { ...p, id: uid('persona') };
    commitState((prev) => ({
      ...prev,
      personas: [...prev.personas, created],
      activePersonaId: created.id,
    }));
    dirtyTrackerRef.current.markPersonaDirty(created.id);
    dirtyTrackerRef.current.markSettingsDirty();
    scheduleDebouncedCloudSync();
    return created;
  };

  const updatePersona = (patch: Partial<UserPersona>, id?: string) => {
    let targetId = '';
    commitState((prev) => {
      targetId = id || prev.activePersonaId;
      return {
        ...prev,
        personas: prev.personas.map((p) => (p.id === targetId ? { ...p, ...patch } : p)),
      };
    });
    if (targetId) {
      dirtyTrackerRef.current.markPersonaDirty(targetId);
      scheduleDebouncedCloudSync();
    }
  };

  const deletePersona = (id: string) => {
    let deleted = false;
    commitState((prev) => {
      if (prev.personas.length <= 1) return prev;
      deleted = true;
      const remaining = prev.personas.filter((p) => p.id !== id);
      return {
        ...prev,
        personas: remaining,
        activePersonaId: prev.activePersonaId === id ? remaining[0].id : prev.activePersonaId,
      };
    });
    if (deleted) {
      dirtyTrackerRef.current.unmarkPersona(id);
      enqueueCloudWrite((client, uidValue) => deletePersonaRow(client, uidValue, id));
      dirtyTrackerRef.current.markSettingsDirty();
      scheduleDebouncedCloudSync();
    }
  };

  const updateSettings = (patch: Partial<AppSettings>) => {
    commitState((prev) => ({
      ...prev,
      settings: { ...prev.settings, ...patch },
    }));
    dirtyTrackerRef.current.markSettingsDirty();
    scheduleDebouncedCloudSync();
  };

  const getSafePersonalHub = (prev: SoulEngineState): PersonalContextHubState =>
    prev.personalContext || {
      icsCalendar: { url: '', label: '', cachedEvents: [] },
      github: { username: '', token: '' },
      localNotes: [],
      customWebhook: { url: '', bearerToken: '' },
    };

  const updateIcsConfig = (patch: Partial<IcsCalendarConfig>) => {
    commitState((prev) => {
      const hub = getSafePersonalHub(prev);
      return {
        ...prev,
        personalContext: {
          ...hub,
          icsCalendar: { ...hub.icsCalendar, ...patch },
        },
      };
    });
    dirtyTrackerRef.current.markSettingsDirty();
    scheduleDebouncedCloudSync();
  };

  const updateGitHubConfig = (patch: Partial<GitHubConnectorConfig>) => {
    commitState((prev) => {
      const hub = getSafePersonalHub(prev);
      return {
        ...prev,
        personalContext: {
          ...hub,
          github: { ...hub.github, ...patch },
        },
      };
    });
    // Only sync non-secret fields (username / lastSynced); token stays strictly local
    if (patch.username !== undefined || patch.lastSynced !== undefined) {
      dirtyTrackerRef.current.markSettingsDirty();
      scheduleDebouncedCloudSync();
    }
  };

  const addLocalNote = (note: LocalNoteFile) => {
    commitState((prev) => {
      const hub = getSafePersonalHub(prev);
      const filtered = hub.localNotes.filter((n) => n.name !== note.name);
      return {
        ...prev,
        personalContext: {
          ...hub,
          localNotes: [note, ...filtered].slice(0, 12),
        },
      };
    });
  };

  const deleteLocalNote = (noteId: string) => {
    commitState((prev) => {
      const hub = getSafePersonalHub(prev);
      return {
        ...prev,
        personalContext: {
          ...hub,
          localNotes: hub.localNotes.filter((n) => n.id !== noteId),
        },
      };
    });
  };

  const updateWebhookConfig = (patch: Partial<CustomWebhookConfig>) => {
    commitState((prev) => {
      const hub = getSafePersonalHub(prev);
      return {
        ...prev,
        personalContext: {
          ...hub,
          customWebhook: { ...hub.customWebhook, ...patch },
        },
      };
    });
    // Only sync non-secret URL/timestamp; bearerToken stays strictly local
    if (patch.url !== undefined || patch.lastSynced !== undefined) {
      dirtyTrackerRef.current.markSettingsDirty();
      scheduleDebouncedCloudSync();
    }
  };

  const importSoulWithExtras = (payload: {
    soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'>;
    journals?: Array<Omit<JournalEntry, 'id' | 'soulId' | 'createdAt'>>;
    memories?: Array<Omit<MemoryItem, 'id' | 'soulId' | 'createdAt'>>;
    diaries?: Array<Omit<DiaryEntry, 'id' | 'soulId' | 'createdAt'>>;
    calendarEvents?: Array<Omit<CalendarEvent, 'id' | 'soulId'>>;
  }) => {
    const created = saveSoul(payload.soul);
    const now = Date.now();
    const createdJournals: JournalEntry[] = (payload.journals || []).map((j) => ({
      ...j,
      id: uid('jour'),
      soulId: created.id,
      createdAt: now,
    }));
    const createdMemories: MemoryItem[] = (payload.memories || []).map((m) => ({
      ...m,
      id: uid('mem'),
      soulId: created.id,
      createdAt: now,
    }));
    const createdDiaries: DiaryEntry[] = (payload.diaries || []).map((d) => ({
      ...d,
      id: uid('diary'),
      soulId: created.id,
      createdAt: now,
    }));
    const createdCalendarEvents: CalendarEvent[] = (payload.calendarEvents || []).map((ev) => ({
      ...ev,
      id: uid('cal'),
      soulId: created.id,
    }));

    const next = commitState((prev) => ({
      ...prev,
      journals: [...createdJournals, ...prev.journals],
      memories: [...createdMemories, ...prev.memories],
      diaries: [...createdDiaries, ...prev.diaries],
      calendarEvents: [...createdCalendarEvents, ...prev.calendarEvents],
    }));
    syncCacheForSoul(next, created.id, { hasOlderMessages: false });

    const tracker = dirtyTrackerRef.current;
    for (const j of createdJournals) tracker.markJournalDirty(j.id);
    for (const m of createdMemories) tracker.markMemoryDirty(m.id);
    for (const d of createdDiaries) tracker.markDiaryDirty(d.id);
    for (const c of createdCalendarEvents) tracker.markCalendarEventDirty(c.id);
    scheduleDebouncedCloudSync();

    return created;
  };

  return {
    state,
    activeSoul,
    activeGroup,
    activePersona,
    cloudSync,
    hasOlderMessages: Boolean(activeSoul && hasOlderMessagesBySoul[activeSoul.id]),
    isLoadingOlderMessages: Boolean(activeSoul && loadingOlderSoulId === activeSoul.id),
    loadOlderMessages,
    retryCloudSync: () => syncWithCloud({ force: true }),
    selectSoul,
    selectGroup,
    saveSoul,
    updateSoulPatch,
    updateSoulPermissions,
    deleteSoul,
    appendMessage,
    updateMessageVariant,
    deleteMessage,
    createBranchFromMessage,
    switchToBranch,
    deleteBranch,
    rewindToMessage,
    resetThread,
    clearGroupMessages,
    addMemories,
    toggleMemoryPin,
    deleteMemory,
    clearSoulMemories,
    graduateMemories,
    updateMindMap,
    resetMindMap,
    addDiaryEntry,
    deleteDiaryEntry,
    addJournal,
    toggleJournalPinned,
    deleteJournal,
    addCalendarEvent,
    deleteCalendarEvent,
    upsertGoogleCalendarEvents,
    purgeExpiredCalendarEvents: purgeExpiredLocalEventsInternal,
    applyPostTurnExtraction,
    replaceEntireState,
    createGroupRoom,
    updateGroupRoom,
    deleteGroupRoom,
    selectPersona,
    addPersona,
    updatePersona,
    deletePersona,
    updateSettings,
    updateIcsConfig,
    updateGitHubConfig,
    addLocalNote,
    deleteLocalNote,
    updateWebhookConfig,
    importSoulWithExtras,
  };
}
