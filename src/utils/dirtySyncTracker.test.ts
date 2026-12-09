import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState';
import { createEmptyMindMap } from './mindMapEngine';
import { CLOUD_SYNC_DEBOUNCE_MS, DirtySyncTracker } from './dirtySyncTracker';
import type { ChatMessage, MemoryItem, Soul, SoulEngineState } from '../types/soul';

function makeTestSoul(overrides: Partial<Soul> = {}): Soul {
  const now = 1700000000000;
  return {
    id: 'soul-alpha',
    name: 'Aria',
    tagline: 'Focused strategist',
    avatarUrl: 'https://cdn.example.com/portraits/soul-alpha_1.webp',
    pronouns: 'she/her',
    relationship: 'Partner',
    category: 'Productivity',
    backstory: 'Helpful companion',
    keyMemories: 'Built workspace together',
    responseDirective: 'Keep replies grounded',
    exampleMessage: 'Mapped it out.',
    greeting: 'Hey!',
    appearance: 'Black knitwear',
    traits: [{ label: 'Candid', locked: true }],
    interests: ['systems'],
    learnedContext: 'Prefers concise notes',
    sharedNotes: '',
    authorsNote: '',
    mindMap: createEmptyMindMap(now),
    systemPromptOverride: '',
    dynamism: 0.7,
    voiceName: 'Kore',
    voiceStyle: 'Warm',
    voiceLanguage: 'en-US',
    avatarConfig: {
      hairColor: '#111111',
      skinTone: '#DFB699',
      eyeColor: '#4A3728',
      outfit: 'knit',
      accessory: 'none',
      room: 'studio',
      expression: 'neutral',
      portraitUrl: 'https://cdn.example.com/portraits/soul-alpha_1.webp',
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
    ...overrides,
  };
}

test('DirtySyncTracker uses 1500ms debounce and only emits modified chat messages without touching souls or memories', () => {
  assert.equal(CLOUD_SYNC_DEBOUNCE_MS, 1500);

  const soul = makeTestSoul();
  const existingMem: MemoryItem = {
    id: 'mem-1',
    soulId: soul.id,
    summary: 'Drinks black coffee',
    category: 'preference',
    tier: 'long',
    importance: 2,
    pinned: false,
    createdAt: 1700000000000,
  };
  const initialMsg: ChatMessage = {
    id: 'msg-1',
    role: 'soul',
    speakerSoulId: soul.id,
    variants: ['Hello!'],
    activeVariantIndex: 0,
    createdAt: 1700000001000,
  };

  const baseState: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [soul],
    activeSoulId: soul.id,
    threads: { [soul.id]: [initialMsg] },
    memories: [existingMem],
  };

  const tracker = new DirtySyncTracker();
  tracker.seedFromState(baseState);

  const newMsg: ChatMessage = {
    id: 'msg-2',
    role: 'user',
    variants: ['New message'],
    activeVariantIndex: 0,
    createdAt: 1700000002000,
  };
  const nextState: SoulEngineState = {
    ...baseState,
    threads: { [soul.id]: [initialMsg, newMsg] },
  };
  tracker.markMessageDirty(soul.id, newMsg.id);

  const batch = tracker.extractSyncBatch(nextState);
  assert.equal(batch.hasChanges, true);
  assert.equal(batch.messages.length, 1);
  assert.equal(batch.messages[0].msg.id, 'msg-2');
  assert.equal(batch.souls.length, 0);
  assert.equal(batch.memories.length, 0);
  assert.equal(batch.journals.length, 0);
  assert.equal(batch.diaries.length, 0);
  assert.equal(batch.settings, null);
});

test('DirtySyncTracker excludes portrait from routine Soul metadata updates unless portrait actually changed', () => {
  const soul = makeTestSoul();
  const baseState: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [soul],
    activeSoulId: soul.id,
  };

  const tracker = new DirtySyncTracker();
  tracker.seedFromState(baseState);

  // Routine metadata change (backstory) without changing portrait
  const metadataUpdatedState: SoulEngineState = {
    ...baseState,
    souls: [{ ...soul, backstory: 'Updated backstory', updatedAt: Date.now() }],
  };
  tracker.markSoulDirty(soul.id);

  const metaBatch = tracker.extractSyncBatch(metadataUpdatedState);
  assert.equal(metaBatch.souls.length, 1);
  assert.equal(metaBatch.souls[0].includePortrait, false);
  tracker.commitHashes(metaBatch.pendingHashes);

  // Re-marking same Soul with no actual content change should produce zero network work
  tracker.markSoulDirty(soul.id);
  const noopBatch = tracker.extractSyncBatch(metadataUpdatedState);
  assert.equal(noopBatch.hasChanges, false);

  // Updating portraitUrl marks includePortrait = true
  const portraitUpdatedState: SoulEngineState = {
    ...metadataUpdatedState,
    souls: [
      {
        ...metadataUpdatedState.souls[0],
        avatarUrl: 'https://cdn.example.com/portraits/soul-alpha_2.webp',
        avatarConfig: {
          ...metadataUpdatedState.souls[0].avatarConfig,
          portraitUrl: 'https://cdn.example.com/portraits/soul-alpha_2.webp',
        },
      },
    ],
  };
  tracker.markSoulDirty(soul.id, { portraitChanged: true });
  const portraitBatch = tracker.extractSyncBatch(portraitUpdatedState);
  assert.equal(portraitBatch.souls.length, 1);
  assert.equal(portraitBatch.souls[0].includePortrait, true);
});
