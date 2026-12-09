import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState';
import { createEmptyMindMap } from './mindMapEngine';
import {
  SOUL_LATEST_MESSAGES_LIMIT,
  bumpSoulMutationEpoch,
  getSoulCacheKey,
  getSoulMutationEpoch,
  invalidateAllCachedSoulBundles,
  invalidateCachedSoulBundle,
  mergeSoulBundleIntoState,
  readCachedSoulBundle,
  writeCachedSoulBundle,
  writeThroughSoulCacheFromState,
  type HydratedSoulBundle,
  type StorageLike,
} from './soulCache';
import type { ChatMessage, Soul, SoulEngineState } from '../types/soul';

function createMemoryStorage(maxEntries?: number): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      if (maxEntries !== undefined && !map.has(key) && map.size >= maxEntries) {
        throw new Error('QuotaExceededError');
      }
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeSoul(id: string, name = 'Aria'): Soul {
  const now = 1700000000000;
  return {
    id,
    name,
    aliases: 'Ari',
    agePresence: 'Late 20s',
    tagline: 'Focused strategist',
    avatarUrl: 'https://cdn.example.com/aria.png',
    pronouns: 'she/her',
    relationship: 'Partner',
    category: 'Productivity',
    backstory: 'Helpful companion',
    worldview: 'Pragmatic optimist',
    astrologySign: 'Virgo',
    temperament: 'Calm & sharp',
    shadowTraits: 'Overworks quietly',
    keyMemories: 'Built workspace together',
    responseDirective: 'Keep replies crisp',
    exampleMessage: 'Mapped out the next three moves.',
    greeting: 'Hey!',
    appearance: 'Warm amber eyes',
    traits: [{ label: 'Candid', locked: true }],
    interests: ['systems'],
    psychology: {
      emotionalBaseline: 'Steady',
      attachmentStyle: 'Secure',
      triggers: 'Unclear specs',
      stressResponse: 'Hyper-focus',
      copingMechanisms: 'Late walks',
      vices: 'Black coffee',
      lovesObsessions: 'Clean schemas',
      petPeeves: 'Silent failures',
      hardBoundaries: 'Zero fabrication',
    },
    cadence: {
      capitalization: 'natural',
      punctuation: 'standard',
      slangLevel: 'subtle',
      messageLength: 'balanced',
      emojiRestraint: 'rare',
      humorStyle: 'Dry wit',
      emotionalReactivity: 'Measured warmth',
      signatureMannerisms: 'Em-dashes',
    },
    learnedContext: 'Concise plans',
    sharedNotes: 'Checklist',
    authorsNote: 'Stay observant',
    mindMap: createEmptyMindMap(now),
    systemPromptOverride: '',
    dynamism: 0.7,
    voiceName: 'Kore',
    voiceStyle: 'Warm',
    vocalDelivery: 'Close-mic',
    voiceLanguage: 'en-US',
    avatarConfig: {
      hairColor: '#111',
      skinTone: '#DFB699',
      eyeColor: '#4A3728',
      outfit: 'knit',
      accessory: 'none',
      room: 'studio',
      expression: 'neutral',
      eyeY: 0.42,
      mouthY: 0.67,
    },
    proactive: {
      actOnItsOwn: false,
      directive: 'Check in',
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
    createdAt: now,
    updatedAt: now,
  };
}

function makeMessages(count: number, startTs = 1700000000000): ChatMessage[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `msg-${idx}`,
    role: idx % 2 === 0 ? 'user' : 'soul',
    variants: [`Message ${idx}`],
    activeVariantIndex: 0,
    createdAt: startTs + idx * 1000,
  }));
}

test('SWR cache write/read slices messages to latest 40 and preserves Portrait Studio & V2 fields', () => {
  const storage = createMemoryStorage();
  const soul = makeSoul('soul-1');
  const messages = makeMessages(55);

  const ok = writeCachedSoulBundle(
    'user-a',
    {
      version: 1,
      soulId: soul.id,
      soul,
      messages,
      hasOlderMessages: true,
      memories: [],
      journals: [],
      diaries: [],
      calendarEvents: [],
      branches: [],
      cachedAt: 1700000099000,
      mutationEpoch: 2,
    },
    storage
  );

  assert.equal(ok, true);
  const loaded = readCachedSoulBundle('user-a', soul.id, storage);
  assert.ok(loaded);
  assert.equal(loaded.messages.length, SOUL_LATEST_MESSAGES_LIMIT);
  assert.equal(loaded.messages[0].id, 'msg-15');
  assert.equal(loaded.messages[loaded.messages.length - 1].id, 'msg-54');
  assert.equal(loaded.hasOlderMessages, true);
  assert.equal(loaded.mutationEpoch, 2);
  assert.equal(loaded.soul.avatarConfig.eyeY, 0.42);
  assert.equal(loaded.soul.avatarConfig.mouthY, 0.67);
  assert.equal(loaded.soul.psychology?.attachmentStyle, 'Secure');
});

test('writeThroughSoulCacheFromState bumps mutationEpoch and invalidate removes cached entries', () => {
  const storage = createMemoryStorage();
  const soulA = makeSoul('soul-a', 'Aria');
  const soulB = makeSoul('soul-b', 'Soren');

  const state: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [soulA, soulB],
    activeSoulId: soulA.id,
    threads: {
      [soulA.id]: makeMessages(5),
      [soulB.id]: makeMessages(3),
    },
    memories: [
      {
        id: 'mem-a',
        soulId: soulA.id,
        summary: 'Prefers espresso',
        category: 'preference',
        tier: 'long',
        importance: 3,
        pinned: true,
        createdAt: 1700000000000,
      },
    ],
  };

  const epochBefore = getSoulMutationEpoch('user-b', soulA.id);
  writeThroughSoulCacheFromState('user-b', state, soulA.id, { bumpEpoch: true }, storage);
  assert.equal(getSoulMutationEpoch('user-b', soulA.id), epochBefore + 1);

  const cachedA = readCachedSoulBundle('user-b', soulA.id, storage);
  assert.ok(cachedA);
  assert.equal(cachedA.memories.length, 1);

  writeThroughSoulCacheFromState('user-b', state, soulB.id, { bumpEpoch: true }, storage);
  assert.ok(readCachedSoulBundle('user-b', soulB.id, storage));

  invalidateCachedSoulBundle('user-b', soulA.id, storage);
  assert.equal(readCachedSoulBundle('user-b', soulA.id, storage), null);
  assert.ok(readCachedSoulBundle('user-b', soulB.id, storage));

  const evicted = invalidateAllCachedSoulBundles('user-b', storage);
  assert.deepEqual(evicted, [soulB.id]);
  assert.equal(readCachedSoulBundle('user-b', soulB.id, storage), null);
  assert.equal(bumpSoulMutationEpoch('user-b', soulA.id), epochBefore + 2);
});

test('mergeSoulBundleIntoState preserves already loaded older messages during background refresh', () => {
  const soul = makeSoul('soul-merge');
  const all50 = makeMessages(50);

  const prevState: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [soul],
    activeSoulId: soul.id,
    threads: {
      [soul.id]: all50,
    },
    journals: [
      {
        id: 'jour-old-global',
        soulId: 'global',
        title: 'Old Global',
        keywords: [],
        content: 'old',
        pinnedAlways: true,
        createdAt: 1,
      },
    ],
  };

  const freshBundle: HydratedSoulBundle = {
    version: 1,
    soulId: soul.id,
    soul: { ...soul, tagline: 'Fresh tagline' },
    messages: all50.slice(-10),
    hasOlderMessages: true,
    memories: [],
    journals: [],
    globalJournals: [
      {
        id: 'jour-new-global',
        soulId: 'global',
        title: 'Fresh Global',
        keywords: [],
        content: 'fresh',
        pinnedAlways: true,
        createdAt: 2,
      },
    ],
    diaries: [],
    calendarEvents: [],
    branches: [],
    cachedAt: Date.now(),
    mutationEpoch: 0,
  };

  const merged = mergeSoulBundleIntoState(prevState, freshBundle, {
    preserveAlreadyLoadedOlderMessages: true,
  });

  assert.equal(merged.souls[0].tagline, 'Fresh tagline');
  assert.equal(merged.threads[soul.id].length, 50);
  assert.equal(merged.threads[soul.id][0].id, 'msg-0');
  assert.equal(merged.journals.length, 1);
  assert.equal(merged.journals[0].id, 'jour-new-global');
});

test('writeCachedSoulBundle evicts oldest cached Soul on QuotaExceededError', () => {
  // Space for 1 index key + 1 soul cache key = 2 entries max before throwing
  const storage = createMemoryStorage(2);
  const soul1 = makeSoul('soul-1', 'One');
  const soul2 = makeSoul('soul-2', 'Two');

  const ok1 = writeCachedSoulBundle(
    'quota-scope',
    {
      version: 1,
      soulId: soul1.id,
      soul: soul1,
      messages: [],
      hasOlderMessages: false,
      memories: [],
      journals: [],
      diaries: [],
      calendarEvents: [],
      branches: [],
      cachedAt: 100,
      mutationEpoch: 0,
    },
    storage
  );
  assert.equal(ok1, true);

  const ok2 = writeCachedSoulBundle(
    'quota-scope',
    {
      version: 1,
      soulId: soul2.id,
      soul: soul2,
      messages: [],
      hasOlderMessages: false,
      memories: [],
      journals: [],
      diaries: [],
      calendarEvents: [],
      branches: [],
      cachedAt: 200,
      mutationEpoch: 0,
    },
    storage
  );
  assert.equal(ok2, true);
  assert.equal(storage.getItem(getSoulCacheKey('quota-scope', soul1.id)), null);
  assert.ok(readCachedSoulBundle('quota-scope', soul2.id, storage));
});
