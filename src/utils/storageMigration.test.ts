import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateLegacyState } from './storageMigration';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState';

test('migrateLegacyState preserves legacy Dollhouse dolls, threads, memories, diaries, groups and converts to Soul Engine schema', () => {
  const legacyPayload = {
    dolls: [
      {
        id: 'doll-1',
        name: 'Aria',
        tagline: 'Sound designer',
        pronouns: 'she/her',
        relationship: 'Close friend',
        category: 'Creative',
        backstory: 'Mixes indie records',
        mindMap: {
          currentMood: 'Focused',
          currentGoal: 'Finish mix',
          dynamicWithUser: 'Warm',
          lastUpdatedAt: 5000,
        },
        traits: [{ label: 'Honest', locked: true }],
        interests: ['Vinyl'],
      },
    ],
    activeDollId: 'doll-1',
    threads: {
      'doll-1': [
        {
          id: 'm1',
          role: 'doll',
          speakerDollId: 'doll-1',
          variants: ['hey how was rehearsal?'],
          activeVariantIndex: 0,
          createdAt: 5000,
        },
      ],
    },
    memories: [
      {
        id: 'mem1',
        dollId: 'doll-1',
        summary: 'Prefers decaf after 4pm',
        category: 'preference',
        tier: 'long',
        importance: 2,
        pinned: false,
        createdAt: 5000,
      },
    ],
    groups: [
      {
        id: 'g1',
        title: 'Studio',
        dollIds: ['doll-1'],
        focusDollId: 'doll-1',
        turnMode: 'auto',
        messages: [
          {
            id: 'gm1',
            role: 'doll',
            speakerDollId: 'doll-1',
            variants: ['ping'],
            activeVariantIndex: 0,
            createdAt: 5000,
          },
        ],
      },
    ],
    settings: {
      model: 'gemini-4-hydrogen',
      theme: 'dark',
    },
  };

  const migrated = migrateLegacyState(legacyPayload, INITIAL_SOUL_ENGINE_STATE, 9999);

  assert.equal(migrated.souls.length, 1);
  assert.equal(migrated.souls[0].id, 'doll-1');
  assert.equal(migrated.activeSoulId, 'doll-1');
  assert.equal(migrated.souls[0].mindMap.emotionalTrajectory, 'Focused');
  assert.deepEqual(migrated.souls[0].mindMap.activeGoals, ['Finish mix']);
  assert.equal(migrated.threads['doll-1'][0].role, 'soul');
  assert.equal(migrated.threads['doll-1'][0].speakerSoulId, 'doll-1');
  assert.equal(migrated.memories[0].soulId, 'doll-1');
  assert.deepEqual(migrated.groups[0].soulIds, ['doll-1']);
  assert.equal(migrated.groups[0].focusSoulId, 'doll-1');
  assert.equal(migrated.groups[0].messages[0].role, 'soul');
  assert.equal(migrated.settings.model, 'gemini-4-hydrogen');
});

test('migrateLegacyState keeps empty souls array without injecting fake characters', () => {
  const migrated = migrateLegacyState({ dolls: [], threads: {} }, INITIAL_SOUL_ENGINE_STATE, 9999);
  assert.equal(migrated.souls.length, 0);
  assert.equal(migrated.activeSoulId, '');
  assert.equal(migrated.settings.model, 'gemini-3.1-flash-lite');
  assert.equal('autoSpeak' in migrated.settings, false);
});

test('migrateLegacyState safely strips deprecated autoSpeak flag from legacy settings', () => {
  const migrated = migrateLegacyState(
    { souls: [], threads: {}, settings: { autoSpeak: true } },
    INITIAL_SOUL_ENGINE_STATE,
    9999
  );
  assert.equal('autoSpeak' in migrated.settings, false);
});

import {
  SOUL_ENGINE_META_KEY,
  SOUL_ENGINE_STORAGE_KEY,
  getScopedMetaStorageKey,
  loadAndMigrateSoulEngineState,
  loadSoulEngineMeta,
  sanitizeGroupsForMeta,
  saveSoulEngineMeta,
} from './storageMigration';
import { getSoulCacheKey, type StorageLike } from './soulCache';
import type { GroupRoom, SoulEngineState } from '../types/soul';

function createMockStorage(initialData: Record<string, string> = {}): StorageLike {
  const store = new Map<string, string>(Object.entries(initialData));
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

test('sanitizeGroupsForMeta strips group messages to empty array to keep metadata key tiny', () => {
  const groups: GroupRoom[] = [
    {
      id: 'grp-1',
      title: 'Studio Room',
      soulIds: ['soul-1', 'soul-2'],
      backstory: 'A creative mixing session',
      directive: 'Stay in character',
      scenario: 'Late night jam',
      turnMode: 'auto',
      focusSoulId: 'soul-1',
      messages: [
        {
          id: 'gm-1',
          role: 'soul',
          speakerSoulId: 'soul-1',
          variants: ['hey team'],
          activeVariantIndex: 0,
          createdAt: 1000,
        },
        {
          id: 'gm-2',
          role: 'user',
          variants: ['yo'],
          activeVariantIndex: 0,
          createdAt: 2000,
        },
      ],
      updatedAt: 3000,
    },
  ];

  const sanitized = sanitizeGroupsForMeta(groups);
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].id, 'grp-1');
  assert.equal(sanitized[0].title, 'Studio Room');
  assert.deepEqual(sanitized[0].messages, []);
  assert.equal(groups[0].messages.length, 2); // original unmodified
});

test('saveSoulEngineMeta and loadSoulEngineMeta persist compact metadata without thread blobs', () => {
  const mockStorage = createMockStorage();
  const state: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    activeSoulId: 'soul-abc',
    threads: {
      'soul-abc': [
        {
          id: 'msg-1',
          role: 'soul',
          variants: ['hello!'],
          activeVariantIndex: 0,
          createdAt: 1000,
        },
      ],
    },
    groups: [
      {
        id: 'grp-test',
        title: 'Collab Group',
        soulIds: ['soul-abc'],
        backstory: '',
        directive: '',
        scenario: '',
        turnMode: 'auto',
        focusSoulId: null,
        messages: [
          {
            id: 'gm-test-1',
            role: 'soul',
            variants: ['test message'],
            activeVariantIndex: 0,
            createdAt: 1000,
          },
        ],
        updatedAt: 1000,
      },
    ],
  };

  const saved = saveSoulEngineMeta(state, SOUL_ENGINE_META_KEY, mockStorage);
  assert.equal(saved, true);

  const rawJson = mockStorage.getItem(SOUL_ENGINE_META_KEY);
  assert.ok(rawJson);
  const parsed = JSON.parse(rawJson);
  // Threads must NOT be in the compact metadata key
  assert.equal(parsed.threads, undefined);
  // Groups in compact metadata must have empty messages array
  assert.deepEqual(parsed.groups[0].messages, []);

  const loaded = loadSoulEngineMeta(SOUL_ENGINE_META_KEY, INITIAL_SOUL_ENGINE_STATE, mockStorage);
  assert.ok(loaded);
  assert.equal(loaded.activeSoulId, 'soul-abc');
  assert.deepEqual(loaded.groups[0].messages, []);
});

test('loadAndMigrateSoulEngineState migrates legacy monolithic blob to per-Soul SWR cache and deletes legacy key', () => {
  const legacyMonolithicPayload = {
    souls: [
      {
        id: 'soul-aria',
        name: 'Aria',
        tagline: 'Sound designer',
        pronouns: 'she/her',
        relationship: 'Close friend',
        category: 'Creative',
        backstory: 'Mixes records',
        avatarConfig: {
          hairColor: '#3A2821',
          skinTone: '#DFB699',
          eyeColor: '#4A3728',
          outfit: 'knit',
          accessory: 'none',
          room: 'studio',
          expression: 'neutral',
        },
        mindMap: {
          emotionalTrajectory: 'Focused',
          activeGoals: ['Mix demo'],
          topicAffinities: {},
          relationalMilestones: [],
          lastSignificantEvent: 'Session started',
          lastUpdatedAt: 1000,
        },
        traits: [],
        interests: ['Audio'],
        keyMemories: '',
        responseDirective: '',
        exampleMessage: '',
        greeting: 'Hey there!',
        appearance: '',
        learnedContext: '',
        sharedNotes: '',
        authorsNote: '',
        systemPromptOverride: '',
        dynamism: 0.65,
        voiceName: 'Puck',
        voiceStyle: '',
        voiceLanguage: 'en-US',
        proactive: {
          actOnItsOwn: false,
          directive: '',
          frequencyMinutes: 0,
          quietStart: '23:00',
          quietEnd: '07:30',
          sleepStart: '23:30',
          wakeTime: '07:30',
          allowVoiceNotes: false,
          voiceNoteFrequency: 'occasional',
          allowCalls: false,
          autoDiaryEnabled: true,
          googleCalendarSync: false,
        },
        permissions: {},
        createdAt: 1000,
        updatedAt: 1000,
      },
    ],
    activeSoulId: 'soul-aria',
    threads: {
      'soul-aria': [
        {
          id: 'msg-1',
          role: 'soul',
          variants: ['First track done'],
          activeVariantIndex: 0,
          createdAt: 1000,
          voiceNote: {
            audioDataUrl: 'data:audio/wav;base64,UklGRg==',
            durationSec: 3.4,
            transcript: 'First track done',
            voiceName: 'Puck',
          },
        },
        {
          id: 'msg-2',
          role: 'user',
          variants: ['Sounds awesome'],
          activeVariantIndex: 0,
          createdAt: 2000,
        },
      ],
    },
    memories: [
      {
        id: 'mem-1',
        soulId: 'soul-aria',
        summary: 'Loves analog synthesizers',
        category: 'preference',
        tier: 'long',
        importance: 2,
        pinned: true,
        createdAt: 1000,
      },
    ],
    diaries: [],
    journals: [],
    calendarEvents: [],
    branches: [],
    groups: [
      {
        id: 'grp-1',
        title: 'Studio Room',
        soulIds: ['soul-aria'],
        backstory: '',
        directive: '',
        scenario: '',
        turnMode: 'auto',
        focusSoulId: 'soul-aria',
        messages: [
          {
            id: 'gm-1',
            role: 'soul',
            speakerSoulId: 'soul-aria',
            variants: ['group ping'],
            activeVariantIndex: 0,
            createdAt: 1500,
          },
        ],
        updatedAt: 1500,
      },
    ],
    activeGroupId: null,
    personas: [],
    activePersonaId: '',
    shortcuts: [],
    settings: {
      model: 'gemini-3.1-flash-lite',
      notificationsEnabled: false,
      theme: 'dark',
    },
  };

  const mockStorage = createMockStorage({
    [SOUL_ENGINE_STORAGE_KEY]: JSON.stringify(legacyMonolithicPayload),
  });

  // Execute migration
  const migrated = loadAndMigrateSoulEngineState(
    INITIAL_SOUL_ENGINE_STATE,
    SOUL_ENGINE_STORAGE_KEY,
    undefined,
    null,
    mockStorage
  );

  // 1. Verify returned state has everything intact
  assert.equal(migrated.souls.length, 1);
  assert.equal(migrated.souls[0].id, 'soul-aria');
  assert.equal(migrated.activeSoulId, 'soul-aria');
  assert.equal(migrated.threads['soul-aria'].length, 2);
  assert.equal(migrated.memories.length, 1);
  assert.equal(migrated.memories[0].summary, 'Loves analog synthesizers');

  // 2. CRITICAL: Legacy monolithic blob MUST be deleted from storage
  assert.equal(mockStorage.getItem(SOUL_ENGINE_STORAGE_KEY), null);

  // 3. Compact metadata key MUST exist and have empty group messages
  const metaRaw = mockStorage.getItem(SOUL_ENGINE_META_KEY);
  assert.ok(metaRaw);
  const parsedMeta = JSON.parse(metaRaw);
  assert.equal(parsedMeta.version, 1);
  assert.equal(parsedMeta.activeSoulId, 'soul-aria');
  assert.deepEqual(parsedMeta.groups[0].messages, []);
  assert.equal(parsedMeta.threads, undefined);

  // 4. Per-Soul SWR cache key MUST exist and contain the messages
  const swrCacheKey = getSoulCacheKey('local', 'soul-aria');
  const swrRaw = mockStorage.getItem(swrCacheKey);
  assert.ok(swrRaw);
  const parsedSwr = JSON.parse(swrRaw);
  assert.equal(parsedSwr.soulId, 'soul-aria');
  assert.equal(parsedSwr.messages.length, 2);
  assert.equal(parsedSwr.memories.length, 1);

  // 5. Subsequent load reads from compact metadata + SWR cache without recreating legacy key
  const reloaded = loadAndMigrateSoulEngineState(
    INITIAL_SOUL_ENGINE_STATE,
    SOUL_ENGINE_STORAGE_KEY,
    undefined,
    null,
    mockStorage
  );
  assert.equal(reloaded.activeSoulId, 'soul-aria');
  assert.equal(reloaded.threads['soul-aria'].length, 2);
  assert.equal(reloaded.threads['soul-aria'][0].voiceNote?.durationSec, 3.4);
  assert.equal(reloaded.threads['soul-aria'][0].voiceNote?.voiceName, 'Puck');
  assert.equal(reloaded.souls[0].proactive.voiceNoteFrequency, 'occasional');
  assert.equal(mockStorage.getItem(SOUL_ENGINE_STORAGE_KEY), null);
});

test('getScopedMetaStorageKey handles null and authenticated user IDs', () => {
  assert.equal(getScopedMetaStorageKey(null), SOUL_ENGINE_META_KEY);
  assert.equal(getScopedMetaStorageKey(undefined), SOUL_ENGINE_META_KEY);
  assert.equal(getScopedMetaStorageKey('usr-789'), `${SOUL_ENGINE_META_KEY}_user_usr-789`);
});

