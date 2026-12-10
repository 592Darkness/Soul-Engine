import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState';
import { createEmptyMindMap } from './mindMapEngine';
import {
  DEFAULT_SOUL_PERMISSIONS,
  type CalendarEvent,
  type ChatBranch,
  type DiaryEntry,
  type GroupRoom,
  type JournalEntry,
  type MemoryItem,
  type Soul,
  type SoulEngineState,
  type UserPersona,
} from '../types/soul';
import {
  classifySupabaseSyncError,
  deserializeCalendarEventRow,
  deserializeChatBranchRow,
  deserializeDiaryRow,
  deserializeGroupMessageRow,
  deserializeGroupRow,
  deserializeJoinedSoulRow,
  deserializeJournalRow,
  deserializeMemoryRow,
  deserializeMessageRow,
  deserializeMindMapRow,
  deserializePersonaRow,
  deserializeSoulRow,
  hydrateBootCloudStateIntoLocal,
  hydrateCloudStateIntoLocal,
  mergeChatMessagePreservingAudio,
  mergeMetadataPatchWithExistingSoulData,
  normalizeAudioDurationInteger,
  planLocalToCloudMigration,
  sanitizeMessageForCloud,
  sanitizeSoulForCloud,
  sanitizeUserSettingsForCloud,
  serializeCalendarEventRow,
  serializeChatBranchRow,
  serializeDiaryRow,
  serializeGroupMessageRow,
  serializeGroupRow,
  serializeJournalRow,
  serializeMemoryRow,
  serializeMessageRow,
  serializeMindMapRow,
  serializePersonaRow,
  serializeSoulMetadataPatch,
  serializeSoulRow,
  type BootCloudSnapshot,
  type CloudStateSnapshot,
  type JoinedSupabaseSoulRow,
} from './supabaseSyncUtils';
import { DirtySyncTracker } from './dirtySyncTracker';
import { mergeSoulBundleIntoState, SOUL_LATEST_MESSAGES_LIMIT } from './soulCache';
import {
  fetchPaginatedSoulMessages,
  fetchSoulBundle,
  fetchUserCloudBootState,
  fetchUserCloudState,
  insertMessage,
  isMergeSoulMetadataRpcMissingError,
  resetMergeSoulMetadataRpcCacheForTests,
  resetMessagesAudioColumnsCacheForTests,
  upsertGroupMessagesBatch,
  upsertMessagesBatch,
  upsertSoul,
  upsertSoulMetadataOnly,
  upsertUserSettings,
} from '../services/supabaseStorageService';
import {
  buildFullVaultExportSnapshot,
  buildVaultBackupFilename,
  fetchFullVaultSnapshotFromCloud,
} from './vaultExport';

function makeTestSoul(overrides: Partial<Soul> = {}): Soul {
  const now = 1700000000000;
  return {
    id: 'soul-alpha',
    name: 'Aria',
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
    keyMemories: 'Built the midnight workspace together',
    responseDirective: 'Keep replies grounded and crisp',
    exampleMessage: 'Already mapped out the next three moves.',
    greeting: 'Hey!',
    appearance: 'Warm amber eyes, black knitwear',
    traits: [{ label: 'Candid', locked: true }],
    interests: ['systems'],
    psychology: {
      emotionalBaseline: 'Steady',
      attachmentStyle: 'Secure',
      triggers: 'Unclear specs',
      stressResponse: 'Hyper-focus',
      copingMechanisms: 'Late-night walks',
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
      signatureMannerisms: 'Uses em-dashes when thinking',
    },
    learnedContext: 'Prefers concise architecture plans',
    sharedNotes: 'Ship checklist',
    authorsNote: 'Stay observant',
    mindMap: createEmptyMindMap(now),
    systemPromptOverride: '',
    dynamism: 0.7,
    voiceName: 'Kore',
    voiceStyle: 'Warm',
    vocalDelivery: 'Close-mic calm',
    voiceLanguage: 'en-US',
    clonedVoiceProfile: 'Measured alto cadence',
    avatarConfig: {
      hairColor: '#111111',
      skinTone: '#DFB699',
      eyeColor: '#4A3728',
      outfit: 'knit',
      accessory: 'none',
      room: 'studio',
      expression: 'neutral',
      portraitUrl: 'https://cdn.example.com/aria-portrait.webp',
      eyeY: 0.39,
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
    permissions: {
      ...DEFAULT_SOUL_PERMISSIONS,
      gmail: 'propose_actions',
      calendar: 'read',
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('serialize/deserialize round-trips Soul with full personality/settings, Messages, Groups, and MindMap', () => {
  const userId = 'user-123';
  const soul = makeTestSoul();
  const soulRow = serializeSoulRow(userId, soul);
  assert.equal(soulRow.user_id, userId);
  assert.equal(soulRow.id, 'soul-alpha');
  assert.equal(soulRow.category, 'Productivity');
  const soulBack = deserializeSoulRow(soulRow);
  assert.ok(soulBack);
  assert.equal(soulBack.permissions?.gmail, 'propose_actions');
  assert.equal(soulBack.voiceName, 'Kore');
  assert.equal(soulBack.psychology?.attachmentStyle, 'Secure');
  assert.equal(soulBack.cadence?.humorStyle, 'Dry wit');
  assert.equal(soulBack.avatarConfig.portraitUrl, 'https://cdn.example.com/aria-portrait.webp');
  assert.equal(soulBack.avatarConfig.eyeY, 0.39);
  assert.equal(soulBack.proactive.voiceNoteFrequency, 'occasional');

  const msg = {
    id: 'msg-1',
    role: 'soul' as const,
    speakerSoulId: 'soul-alpha',
    variants: ['Drafting that task now.'],
    activeVariantIndex: 0,
    createdAt: 1700000005000,
    voiceNote: {
      audioDataUrl: 'data:audio/wav;base64,UklGRg==',
      durationSec: 6.4,
      transcript: 'Drafting that task now.',
      voiceName: 'Kore',
    },
    actionProposals: [
      {
        id: 'act-1',
        status: 'pending' as const,
        payload: { actionId: 'act-1', type: 'create_task' as const, title: 'Ship Part 3' },
      },
    ],
  };
  const msgRow = serializeMessageRow(userId, soul.id, msg);
  assert.equal(msgRow.soul_id, 'soul-alpha');
  assert.equal(msgRow.content, 'Drafting that task now.');
  const msgBack = deserializeMessageRow(msgRow);
  assert.ok(msgBack);
  assert.equal(msgBack.actionProposals?.[0]?.payload.title, 'Ship Part 3');
  assert.equal(msgBack.voiceNote?.audioDataUrl, undefined);
  assert.equal(msgBack.voiceNote?.durationSec, 6.4);
  assert.equal(msgBack.voiceNote?.transcript, 'Drafting that task now.');
  assert.equal(msgBack.voiceNote?.voiceName, 'Kore');

  const group: GroupRoom = {
    id: 'group-1',
    title: 'Design Council',
    soulIds: ['soul-alpha'],
    backstory: 'Room backstory',
    directive: 'Debate crisply',
    scenario: 'Product review',
    turnMode: 'auto',
    focusSoulId: 'soul-alpha',
    messages: [msg],
    updatedAt: 1700000010000,
  };
  const groupRow = serializeGroupRow(userId, group);
  const groupMsgRow = serializeGroupMessageRow(userId, group.id, msg);
  const groupMsgBack = deserializeGroupMessageRow(groupMsgRow);
  assert.ok(groupMsgBack);
  const groupBack = deserializeGroupRow(groupRow, [groupMsgBack]);
  assert.ok(groupBack);
  assert.equal(groupBack.messages.length, 1);
  assert.equal(groupBack.focusSoulId, 'soul-alpha');

  const mindRow = serializeMindMapRow(userId, soul.id, soul.mindMap);
  const mindBack = deserializeMindMapRow(mindRow);
  assert.ok(mindBack);
  assert.equal(mindBack.relationshipDynamic, soul.mindMap.relationshipDynamic);
});

test('serialize/deserialize round-trips dedicated per-feature tables cleanly', () => {
  const userId = 'user-123';

  const mem: MemoryItem = {
    id: 'mem-1',
    soulId: 'soul-alpha',
    summary: 'Loves pour-over coffee',
    category: 'preference',
    tier: 'long',
    importance: 3,
    pinned: true,
    embedding: [0.1, 0.2, 0.3],
    createdAt: 1700000000000,
  };
  const memBack = deserializeMemoryRow(serializeMemoryRow(userId, mem));
  assert.deepEqual(memBack, mem);

  const globalJournal: JournalEntry = {
    id: 'jour-1',
    soulId: 'global',
    title: 'Midnight Studio Lore',
    keywords: ['studio', 'rain'],
    content: 'The studio overlooks a quiet alley.',
    photoUrl: 'https://cdn.example.com/studio.jpg',
    pinnedAlways: true,
    createdAt: 1700000000000,
  };
  const jourBack = deserializeJournalRow(serializeJournalRow(userId, globalJournal));
  assert.deepEqual(jourBack, globalJournal);

  const diary: DiaryEntry = {
    id: 'diary-1',
    soulId: 'soul-alpha',
    dateStr: '2026-12-07',
    title: 'Evening reflection',
    entry: 'Wrapped up the database plan calmly.',
    mood: 'grounded',
    createdAt: 1700000000000,
  };
  const diaryBack = deserializeDiaryRow(serializeDiaryRow(userId, diary));
  assert.deepEqual(diaryBack, diary);

  const cal: CalendarEvent = {
    id: 'cal-1',
    soulId: 'soul-alpha',
    title: 'Design sync',
    dateTimeISO: '2026-12-08T17:00:00Z',
    notes: 'Review schema',
    source: 'google',
    googleEventId: 'g-evt-99',
  };
  const calBack = deserializeCalendarEventRow(serializeCalendarEventRow(userId, cal));
  assert.deepEqual(calBack, cal);

  const branch: ChatBranch = {
    id: 'branch-1',
    soulId: 'soul-alpha',
    title: 'Alternate ending',
    messages: [
      {
        id: 'm1',
        role: 'user',
        variants: ['Let us rewind'],
        activeVariantIndex: 0,
        createdAt: 1700000000000,
      },
    ],
    createdAt: 1700000000000,
  };
  const branchBack = deserializeChatBranchRow(serializeChatBranchRow(userId, branch));
  assert.deepEqual(branchBack, branch);

  const persona: UserPersona = {
    id: 'persona-1',
    name: 'Alex',
    pronouns: 'they/them',
    bio: 'Systems builder',
    avatarUrl: 'https://cdn.example.com/alex.png',
  };
  const personaBack = deserializePersonaRow(serializePersonaRow(userId, persona));
  assert.deepEqual(personaBack, persona);
});

test('sanitizeUserSettingsForCloud strips secrets and omits normalized feature lists', () => {
  const soul = makeTestSoul();
  const state: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [soul],
    activeSoulId: soul.id,
    memories: [
      {
        id: 'm1',
        soulId: soul.id,
        summary: 'Stored in dedicated table',
        category: 'fact',
        tier: 'medium',
        importance: 2,
        pinned: false,
        createdAt: 1700000000000,
      },
    ],
    settings: {
      ...INITIAL_SOUL_ENGINE_STATE.settings,
      notificationsEnabled: true,
    },
    personalContext: {
      icsCalendar: {
        url: 'https://calendar.example.edu/schedule.ics',
        label: 'University',
        lastSynced: 1700000000000,
        cachedEvents: [
          {
            uid: '1',
            summary: 'Math',
            start: '2026-12-08T10:00:00Z',
            end: '2026-12-08T11:00:00Z',
          },
        ],
      },
      github: {
        username: 'octocat',
        token: 'ghp_SUPER_SECRET_TOKEN_DO_NOT_SYNC',
        lastSynced: 1700000000000,
      },
      localNotes: [
        {
          id: 'note-1',
          name: 'private.md',
          content: 'Local only note',
          sizeBytes: 15,
          lastModified: 1700000000000,
        },
      ],
      customWebhook: {
        url: 'https://api.example.com/context',
        bearerToken: 'secret-bearer-token-value',
        lastSynced: 1700000000000,
        cachedData: '{"ok":true}',
      },
    },
  };

  const payload = sanitizeUserSettingsForCloud(state);
  const json = JSON.stringify(payload);
  assert.equal(json.includes('ghp_SUPER_SECRET_TOKEN_DO_NOT_SYNC'), false);
  assert.equal(json.includes('secret-bearer-token-value'), false);
  assert.equal(json.includes('Local only note'), false);
  assert.equal(json.includes('Stored in dedicated table'), false);
  assert.equal(payload.memories, undefined);
  assert.equal(payload.connectors.icsCalendar.url, 'https://calendar.example.edu/schedule.ics');
  assert.equal(payload.connectors.github.username, 'octocat');
  assert.equal(payload.connectors.customWebhook.url, 'https://api.example.com/context');
  assert.equal(payload.perSoulPermissions[soul.id]?.gmail, 'propose_actions');
  assert.equal(payload.appSettings.notificationsEnabled, true);
  assert.equal('autoSpeak' in payload.appSettings, false);
});

test('planLocalToCloudMigration promotes missing items & legacy settings arrays with FK guard', () => {
  const userId = 'user-1';
  const localSoulNew = makeTestSoul({ id: 'soul-local', name: 'Local Nova' });
  const localSoulShared = makeTestSoul({ id: 'soul-shared', name: 'Local Version' });
  const remoteSoulShared = makeTestSoul({ id: 'soul-shared', name: 'Cloud Version' });

  const localState: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [localSoulNew, localSoulShared],
    activeSoulId: localSoulNew.id,
    memories: [
      {
        id: 'mem-valid',
        soulId: 'soul-local',
        summary: 'Valid local memory',
        category: 'fact',
        tier: 'medium',
        importance: 2,
        pinned: false,
        createdAt: 1700000000100,
      },
      {
        id: 'mem-orphan',
        soulId: 'soul-deleted-long-ago',
        summary: 'Should be skipped so FK never breaks',
        category: 'fact',
        tier: 'medium',
        importance: 1,
        pinned: false,
        createdAt: 1700000000100,
      },
    ],
    journals: [
      {
        id: 'jour-global',
        soulId: 'global',
        title: 'Global rule',
        keywords: ['world'],
        content: 'Shared across Souls',
        pinnedAlways: true,
        createdAt: 1700000000100,
      },
    ],
    threads: {
      'soul-local': [
        {
          id: 'm-local-1',
          role: 'user',
          variants: ['hi local'],
          activeVariantIndex: 0,
          createdAt: 1700000000100,
        },
      ],
      'soul-shared': [
        {
          id: 'm-remote-1',
          role: 'user',
          variants: ['already in cloud'],
          activeVariantIndex: 0,
          createdAt: 1700000000200,
        },
        {
          id: 'm-unsynced-2',
          role: 'soul',
          speakerSoulId: 'soul-shared',
          variants: ['unsynced offline reply'],
          activeVariantIndex: 0,
          createdAt: 1700000000300,
        },
      ],
    },
  };

  const remoteSnapshot: CloudStateSnapshot = {
    souls: [remoteSoulShared],
    threads: {
      'soul-shared': [
        {
          id: 'm-remote-1',
          role: 'user',
          variants: ['already in cloud'],
          activeVariantIndex: 0,
          createdAt: 1700000000200,
        },
      ],
    },
    groups: [],
    mindMaps: {
      'soul-shared': remoteSoulShared.mindMap,
    },
    memories: [],
    journals: [],
    diaries: [],
    calendarEvents: [],
    branches: [],
    personas: [],
    shortcuts: [],
    settingsRow: {
      appSettings: INITIAL_SOUL_ENGINE_STATE.settings,
      connectors: {
        icsCalendar: { url: '', label: '' },
        github: { username: '' },
        customWebhook: { url: '' },
      },
      perSoulPermissions: {},
      activeSoulId: 'soul-shared',
      activeGroupId: null,
      activePersonaId: 'persona-default',
      diaries: [
        {
          id: 'diary-legacy-promoted',
          soulId: 'soul-shared',
          dateStr: '2026-12-01',
          title: 'Legacy diary',
          entry: 'Promoted from settings jsonb',
          mood: 'calm',
          createdAt: 1700000000000,
        },
      ],
    },
  };

  const plan = planLocalToCloudMigration(userId, localState, remoteSnapshot);
  assert.equal(plan.soulsToUpsert.length, 1);
  assert.equal(plan.soulsToUpsert[0].id, 'soul-local');
  assert.equal(plan.mindMapsToUpsert.length, 1);
  assert.equal(plan.mindMapsToUpsert[0].soul_id, 'soul-local');
  assert.equal(plan.messagesToUpsert.length, 2);
  assert.deepEqual(
    plan.messagesToUpsert.map((m) => m.id).sort(),
    ['m-local-1', 'm-unsynced-2']
  );
  // FK guard kept valid memory & excluded orphan, kept global journal, and promoted legacy diary!
  assert.deepEqual(
    plan.memoriesToUpsert.map((m) => m.id),
    ['mem-valid']
  );
  assert.deepEqual(
    plan.journalsToUpsert.map((j) => j.id),
    ['jour-global']
  );
  assert.deepEqual(
    plan.diariesToUpsert.map((d) => d.id),
    ['diary-legacy-promoted']
  );

  // Hydrate merges dedicated tables + legacy settings without erasing local-only secrets
  const withSecrets: SoulEngineState = {
    ...localState,
    personalContext: {
      icsCalendar: { url: '', label: '', cachedEvents: [] },
      github: { username: '', token: 'local-pat-kept' },
      localNotes: [{ id: 'n1', name: 'notes.md', content: 'hi', sizeBytes: 2, lastModified: 1 }],
      customWebhook: { url: '', bearerToken: 'local-bearer-kept' },
    },
  };
  const hydrated = hydrateCloudStateIntoLocal(remoteSnapshot, withSecrets);
  assert.equal(hydrated.souls[0].name, 'Cloud Version');
  assert.equal(hydrated.diaries[0].id, 'diary-legacy-promoted');
  assert.equal(hydrated.personalContext?.github.token, 'local-pat-kept');
  assert.equal(hydrated.personalContext?.customWebhook.bearerToken, 'local-bearer-kept');
  assert.equal(hydrated.personalContext?.localNotes.length, 1);
  assert.equal(hydrated.settings.notificationsEnabled, false);
});

test('classifySupabaseSyncError treats network/5xx as retryable and RLS/schema errors as fatal', () => {
  assert.equal(classifySupabaseSyncError({ message: 'Failed to fetch' }).retryable, true);
  assert.equal(classifySupabaseSyncError({ status: 503, message: 'Service unavailable' }).retryable, true);
  assert.equal(classifySupabaseSyncError({ code: '42501', message: 'new row violates row-level security' }).retryable, false);
  assert.equal(classifySupabaseSyncError({ code: '42P01', message: 'relation "public.souls" does not exist' }).retryable, false);
  assert.equal(classifySupabaseSyncError({ status: 401, message: 'JWT expired' }).retryable, false);
});

test('deserializeJoinedSoulRow handles mind_maps as single object or array and preserves V2 & alignment fields', () => {
  const userId = 'user-join';
  const baseSoul = makeTestSoul({
    avatarConfig: {
      hairColor: '#111111',
      skinTone: '#DFB699',
      eyeColor: '#4A3728',
      outfit: 'knit',
      accessory: 'none',
      room: 'studio',
      expression: 'neutral',
      portraitUrl: 'https://cdn.example.com/aria-portrait.webp',
      eyeY: 0.41,
      mouthY: 0.69,
    },
  });
  const baseRow = serializeSoulRow(userId, baseSoul);
  const updatedMindMap = {
    ...createEmptyMindMap(1700000050000),
    relationshipDynamic: 'Deep creative collaborators',
  };

  const mem: MemoryItem = {
    id: 'mem-j1',
    soulId: baseSoul.id,
    summary: 'Joined memory',
    category: 'fact',
    tier: 'long',
    importance: 3,
    pinned: true,
    createdAt: 1700000010000,
  };
  const diary: DiaryEntry = {
    id: 'diary-j1',
    soulId: baseSoul.id,
    dateStr: '2026-12-08',
    title: 'Join entry',
    entry: 'Joined seamlessly.',
    mood: 'focused',
    createdAt: 1700000020000,
  };
  const cal: CalendarEvent = {
    id: 'cal-j1',
    soulId: baseSoul.id,
    title: 'Review sync',
    dateTimeISO: '2026-12-09T10:00:00Z',
    notes: 'Check speed',
    source: 'local',
  };
  const branch: ChatBranch = {
    id: 'branch-j1',
    soulId: baseSoul.id,
    title: 'Saved branch',
    messages: [],
    createdAt: 1700000030000,
  };

  // Single mind_map object (PostgREST 1:1 embedding shape)
  const joinedSingle: JoinedSupabaseSoulRow = {
    ...baseRow,
    mind_maps: serializeMindMapRow(userId, baseSoul.id, updatedMindMap),
    memories: [serializeMemoryRow(userId, mem)],
    diaries: [serializeDiaryRow(userId, diary)],
    calendar_events: [serializeCalendarEventRow(userId, cal)],
    chat_branches: [serializeChatBranchRow(userId, branch)],
  };

  const resSingle = deserializeJoinedSoulRow(joinedSingle);
  assert.ok(resSingle);
  assert.equal(resSingle.soul.mindMap.relationshipDynamic, 'Deep creative collaborators');
  assert.equal(resSingle.soul.avatarConfig.eyeY, 0.41);
  assert.equal(resSingle.soul.avatarConfig.mouthY, 0.69);
  assert.equal(resSingle.soul.psychology?.hardBoundaries, 'Zero fabrication');
  assert.equal(resSingle.memories.length, 1);
  assert.equal(resSingle.memories[0].id, 'mem-j1');
  assert.equal(resSingle.diaries[0].id, 'diary-j1');
  assert.equal(resSingle.calendarEvents[0].id, 'cal-j1');
  assert.equal(resSingle.branches[0].id, 'branch-j1');

  // Array mind_maps shape (PostgREST array embedding shape)
  const joinedArray: JoinedSupabaseSoulRow = {
    ...baseRow,
    mind_maps: [serializeMindMapRow(userId, baseSoul.id, updatedMindMap)],
  };
  const resArray = deserializeJoinedSoulRow(joinedArray);
  assert.ok(resArray);
  assert.equal(resArray.soul.mindMap.relationshipDynamic, 'Deep creative collaborators');
});

test('hydrateBootCloudStateIntoLocal prunes deleted Souls, preserves local secrets, and merges active bundle', () => {
  const soulActive = makeTestSoul({ id: 'soul-active', name: 'Aria Cloud' });
  const soulDeleted = makeTestSoul({ id: 'soul-deleted', name: 'Removed Soul' });

  const localState: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [soulActive, soulDeleted],
    activeSoulId: soulActive.id,
    threads: {
      [soulDeleted.id]: [
        {
          id: 'old-msg',
          role: 'user',
          variants: ['should be pruned'],
          activeVariantIndex: 0,
          createdAt: 1,
        },
      ],
    },
    memories: [
      {
        id: 'mem-del',
        soulId: soulDeleted.id,
        summary: 'deleted soul memory',
        category: 'fact',
        tier: 'medium',
        importance: 1,
        pinned: false,
        createdAt: 1,
      },
    ],
    personalContext: {
      icsCalendar: { url: '', label: '', cachedEvents: [] },
      github: { username: '', token: 'keep-local-gh-token' },
      localNotes: [{ id: 'n1', name: 'local.md', content: 'secret', sizeBytes: 6, lastModified: 1 }],
      customWebhook: { url: '', bearerToken: 'keep-local-webhook-bearer' },
    },
  };

  const boot: BootCloudSnapshot = {
    souls: [soulActive],
    groups: [],
    personas: [],
    shortcuts: [],
    settingsRow: {
      appSettings: { ...INITIAL_SOUL_ENGINE_STATE.settings, theme: 'light' },
      connectors: {
        icsCalendar: { url: 'https://cal.test/ics', label: 'School' },
        github: { username: 'cloud-user' },
        customWebhook: { url: 'https://hook.test' },
      },
      perSoulPermissions: {
        [soulActive.id]: { ...DEFAULT_SOUL_PERMISSIONS, calendar: 'propose_actions' },
      },
      activeSoulId: soulActive.id,
      activeGroupId: null,
      activePersonaId: 'persona-default',
    },
    activeSoulId: soulActive.id,
  };

  const hydrated = hydrateBootCloudStateIntoLocal(boot, localState, {
    version: 1,
    soulId: soulActive.id,
    soul: soulActive,
    messages: [
      {
        id: 'msg-fresh',
        role: 'soul',
        speakerSoulId: soulActive.id,
        variants: ['Latest message'],
        activeVariantIndex: 0,
        createdAt: 1700000001000,
      },
    ],
    hasOlderMessages: true,
    memories: [
      {
        id: 'mem-fresh',
        soulId: soulActive.id,
        summary: 'Active memory',
        category: 'fact',
        tier: 'long',
        importance: 3,
        pinned: true,
        createdAt: 1700000000000,
      },
    ],
    journals: [],
    globalJournals: [
      {
        id: 'jour-global',
        soulId: 'global',
        title: 'Shared lore',
        keywords: ['city'],
        content: 'Shared across Souls',
        pinnedAlways: true,
        createdAt: 1700000000000,
      },
    ],
    diaries: [],
    calendarEvents: [],
    branches: [],
    cachedAt: 1700000002000,
    mutationEpoch: 0,
  });

  assert.equal(hydrated.souls.length, 1);
  assert.equal(hydrated.threads[soulDeleted.id], undefined);
  assert.equal(hydrated.threads[soulActive.id]?.[0]?.id, 'msg-fresh');
  assert.equal(hydrated.memories.length, 1);
  assert.equal(hydrated.memories[0].id, 'mem-fresh');
  assert.equal(hydrated.journals[0].id, 'jour-global');
  assert.equal(hydrated.souls[0].permissions?.calendar, 'propose_actions');
  assert.equal(hydrated.personalContext?.github.token, 'keep-local-gh-token');
  assert.equal(hydrated.personalContext?.customWebhook.bearerToken, 'keep-local-webhook-bearer');
  assert.equal(hydrated.personalContext?.localNotes.length, 1);
  assert.equal(hydrated.settings.theme, 'light');
});

test('serializeMessageRow persists lightweight audioUrl in voice_note and omits redundant audioDataUrl while keeping legacy compatibility', () => {
  const userId = 'user-vn';
  const msgWithUrl = {
    id: 'msg-vn-url',
    role: 'soul' as const,
    speakerSoulId: 'soul-alpha',
    variants: ['Voice note via CDN'],
    activeVariantIndex: 0,
    createdAt: 1700000010000,
    voiceNote: {
      audioUrl: 'https://cdn.example.com/voice-notes/soul-alpha/msg-vn-url.wav',
      audioDataUrl: 'data:audio/wav;base64,SHOULD_BE_STRIPPED',
      durationSec: 4.2,
      transcript: 'Voice note via CDN',
      voiceName: 'Kore',
    },
  };

  const row = serializeMessageRow(userId, 'soul-alpha', msgWithUrl);
  assert.equal(
    row.voice_note?.audioUrl,
    'https://cdn.example.com/voice-notes/soul-alpha/msg-vn-url.wav'
  );
  assert.equal(row.voice_note?.audioDataUrl, undefined);
  assert.equal(row.data.voiceNote?.audioDataUrl, undefined);

  const roundTripped = deserializeMessageRow(row);
  assert.ok(roundTripped);
  assert.equal(
    roundTripped.voiceNote?.audioUrl,
    'https://cdn.example.com/voice-notes/soul-alpha/msg-vn-url.wav'
  );
  assert.equal(roundTripped.voiceNote?.audioDataUrl, undefined);
});

test('deserializeMessageRow hydrates top-level audio_url and audio_duration columns when voice_note is absent', () => {
  const row = {
    id: 'msg-server-vn',
    user_id: 'user-1',
    soul_id: 'soul-aria',
    role: 'soul' as const,
    content: 'Hey, thinking of you!',
    audio_url: 'https://cdn.example.com/soul-assets/voice-notes/soul-aria/1700000020000.wav',
    audio_duration: 6.4,
    data: {
      id: 'msg-server-vn',
      role: 'soul' as const,
      variants: ['Hey, thinking of you!'],
      activeVariantIndex: 0,
      createdAt: 1700000020000,
    },
    created_at: new Date(1700000020000).toISOString(),
  };

  const hydrated = deserializeMessageRow(row);
  assert.ok(hydrated);
  assert.equal(
    hydrated.voiceNote?.audioUrl,
    'https://cdn.example.com/soul-assets/voice-notes/soul-aria/1700000020000.wav'
  );
  assert.equal(hydrated.voiceNote?.durationSec, 6.4);
  assert.equal(hydrated.voiceNote?.transcript, 'Hey, thinking of you!');
});

test('serializeSoulMetadataPatch excludes avatarUrl, portraitUrl, and mindMap on routine updates', () => {
  const soul = makeTestSoul();
  const patch = serializeSoulMetadataPatch(soul, { includePortrait: false });
  assert.equal('avatarUrl' in patch.metadataPatch, false);
  assert.equal('mindMap' in patch.metadataPatch, false);
  const cfg = patch.metadataPatch.avatarConfig as Record<string, unknown>;
  assert.equal('portraitUrl' in cfg, false);
  assert.equal(cfg.eyeY, 0.39);

  const rowWithAudio = serializeMessageRow('user-vn', 'soul-alpha', {
    id: 'msg-vn-cols',
    role: 'soul',
    speakerSoulId: 'soul-alpha',
    variants: ['Voice audio saved'],
    activeVariantIndex: 0,
    createdAt: 1700000022000,
    voiceNote: {
      audioUrl: 'https://cdn.example.com/soul-assets/voice-notes/soul-alpha/msg-vn-cols.wav',
      durationSec: 5.2,
      transcript: 'Voice audio saved',
      voiceName: 'Aoede',
    },
  });
  assert.equal(
    rowWithAudio.audio_url,
    'https://cdn.example.com/soul-assets/voice-notes/soul-alpha/msg-vn-cols.wav'
  );
  assert.equal(rowWithAudio.audio_duration, 5);
  assert.equal((rowWithAudio.voice_note as { durationSec?: number }).durationSec, 5.2);
  assert.equal(rowWithAudio.data.voiceNote?.durationSec, 5.2);
});

test('mergeMetadataPatchWithExistingSoulData preserves avatarUrl, portraitUrl, and mindMap', () => {
  const soul = makeTestSoul({
    name: 'Aria Updated',
    avatarUrl: 'https://cdn.example.com/stale-local.png',
  });
  const patch = serializeSoulMetadataPatch(soul, { includePortrait: false });
  const merged = mergeMetadataPatchWithExistingSoulData(
    {
      avatarUrl: 'https://cdn.example.com/server-portrait.png',
      avatarConfig: { portraitUrl: 'https://cdn.example.com/server-portrait-hd.webp', eyeY: 0.35 },
      mindMap: { relationshipDynamic: 'Server MindMap Preserved' },
    },
    patch.metadataPatch,
    soul
  );

  assert.equal(merged.name, 'Aria Updated');
  assert.equal(merged.avatarUrl, 'https://cdn.example.com/server-portrait.png');
  assert.equal(
    (merged.avatarConfig as Record<string, unknown>).portraitUrl,
    'https://cdn.example.com/server-portrait-hd.webp'
  );
  assert.equal((merged.avatarConfig as Record<string, unknown>).eyeY, 0.39);
  assert.deepEqual(merged.mindMap, { relationshipDynamic: 'Server MindMap Preserved' });
});

test('upsertSoulMetadataOnly falls back to standard .update() on 404/PGRST202 and avoids repeated RPC 404 calls', async () => {
  resetMergeSoulMetadataRpcCacheForTests();
  let rpcCalls = 0;
  const updatedPayloads: Array<Record<string, unknown>> = [];

  const mockClient = {
    rpc: async () => {
      rpcCalls += 1;
      return {
        data: null,
        error: {
          code: 'PGRST202',
          status: 404,
          message: 'Could not find the function public.merge_soul_metadata in the schema cache',
        },
      };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                data: {
                  avatarUrl: 'https://cdn.example.com/aria.png',
                  avatarConfig: { portraitUrl: 'https://cdn.example.com/aria-portrait.webp' },
                  mindMap: createEmptyMindMap(1700000000000),
                },
              },
              error: null,
            }),
          }),
        }),
      }),
      update: (payload: Record<string, unknown>) => {
        updatedPayloads.push(payload);
        return {
          eq: () => ({
            eq: () => ({
              select: async () => ({ data: [{ id: 'soul-alpha' }], error: null }),
            }),
          }),
        };
      },
      upsert: async () => {
        throw new Error('Should not call upsert when .update() matched an existing row');
      },
    }),
  } as unknown as Parameters<typeof upsertSoulMetadataOnly>[0];

  assert.equal(
    isMergeSoulMetadataRpcMissingError({ code: 'PGRST202', status: 404 }),
    true
  );

  const soul = makeTestSoul({ name: 'Aria Renamed' });
  await upsertSoulMetadataOnly(mockClient, 'user-123', soul);
  assert.equal(rpcCalls, 1);
  assert.equal(updatedPayloads.length, 1);
  assert.equal(updatedPayloads[0]?.name, 'Aria Renamed');

  // Second call should go straight to .update() without emitting another 404 RPC request
  await upsertSoulMetadataOnly(mockClient, 'user-123', makeTestSoul({ name: 'Aria Second Save' }));
  assert.equal(rpcCalls, 1);
  assert.equal(updatedPayloads.length, 2);
  assert.equal(updatedPayloads[1]?.name, 'Aria Second Save');

  resetMergeSoulMetadataRpcCacheForTests();
});

test('upsertMessagesBatch and insertMessage retry without optional audio columns on 400/PGRST204 and cache session flag', async () => {
  resetMessagesAudioColumnsCacheForTests();
  const upsertAttempts: Array<Array<Record<string, unknown>>> = [];
  let failAudioColumns = true;

  const mockClient = {
    from: () => ({
      upsert: async (rowsOrRow: Array<Record<string, unknown>> | Record<string, unknown>) => {
        const list = Array.isArray(rowsOrRow) ? rowsOrRow : [rowsOrRow];
        upsertAttempts.push(list);
        const hasAudioCols = list.some((r) => 'audio_url' in r || 'audio_duration' in r);
        if (failAudioColumns && hasAudioCols) {
          return {
            error: {
              status: 400,
              code: 'PGRST204',
              message: "Could not find the 'audio_url' column of 'messages' in the schema cache",
            },
          };
        }
        return { error: null };
      },
    }),
  } as unknown as Parameters<typeof upsertMessagesBatch>[0];

  const vnMsg = {
    id: 'msg-vn-retry',
    role: 'soul' as const,
    speakerSoulId: 'soul-alpha',
    variants: ['Voice note text still saved'],
    activeVariantIndex: 0,
    createdAt: 1700000030000,
    voiceNote: {
      audioUrl: 'https://cdn.example.com/voice-notes/soul-alpha/msg-vn-retry.wav',
      durationSec: 4.8,
      transcript: 'Voice note text still saved',
      voiceName: 'Kore',
    },
  };

  await upsertMessagesBatch(mockClient, 'user-123', [{ soulId: 'soul-alpha', msg: vnMsg }]);
  assert.equal(upsertAttempts.length, 2);
  assert.equal('audio_url' in upsertAttempts[0][0], true);
  assert.equal('audio_url' in upsertAttempts[1][0], false);
  assert.equal('audio_duration' in upsertAttempts[1][0], false);
  assert.equal(upsertAttempts[1][0].content, 'Voice note text still saved');

  // Subsequent insertMessage skips optional audio columns directly using cached session flag
  await insertMessage(mockClient, 'user-123', 'soul-alpha', {
    ...vnMsg,
    id: 'msg-vn-retry-2',
  });
  assert.equal(upsertAttempts.length, 3);
  assert.equal('audio_url' in upsertAttempts[2][0], false);

  resetMessagesAudioColumnsCacheForTests();
  failAudioColumns = false;
  await insertMessage(mockClient, 'user-123', 'soul-alpha', {
    ...vnMsg,
    id: 'msg-vn-full',
  });
  assert.equal(upsertAttempts.length, 4);
  assert.equal('audio_url' in upsertAttempts[3][0], true);
  assert.equal(upsertAttempts[3][0].audio_duration, 5);
});

test('mergeChatMessagePreservingAudio, mergeSoulBundleIntoState & hydrateCloudStateIntoLocal never wipe local voice note audio', () => {
  const soul = makeTestSoul({ id: 'soul-vn-keep', name: 'Aria' });
  const localMsg = {
    id: 'msg-local-vn',
    role: 'soul' as const,
    speakerSoulId: soul.id,
    variants: ['Here is a voice note'],
    activeVariantIndex: 0,
    createdAt: 1700000040000,
    audioUrl: 'blob:https://app.test/audio-123',
    voiceNote: {
      audioUrl: 'blob:https://app.test/audio-123',
      audioDataUrl: 'data:audio/wav;base64,QUJD',
      durationSec: 6.2,
      transcript: 'Here is a voice note',
      voiceName: 'Kore',
    },
  };

  const remoteRowWithoutAudio = {
    id: 'msg-local-vn',
    role: 'soul' as const,
    speakerSoulId: soul.id,
    variants: ['Here is a voice note'],
    activeVariantIndex: 0,
    createdAt: 1700000040000,
    audioUrl: undefined,
    voiceNote: undefined,
  };

  const reconciled = mergeChatMessagePreservingAudio(localMsg, remoteRowWithoutAudio);
  assert.equal(reconciled.audioUrl, 'blob:https://app.test/audio-123');
  assert.equal(reconciled.voiceNote?.audioUrl, 'blob:https://app.test/audio-123');
  assert.equal(reconciled.voiceNote?.audioDataUrl, 'data:audio/wav;base64,QUJD');
  assert.equal(reconciled.voiceNote?.durationSec, 6.2);

  const prevState: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [soul],
    activeSoulId: soul.id,
    threads: {
      [soul.id]: [localMsg],
    },
  };

  const bundleMerged = mergeSoulBundleIntoState(prevState, {
    version: 1,
    soulId: soul.id,
    soul,
    messages: [remoteRowWithoutAudio],
    hasOlderMessages: false,
    memories: [],
    journals: [],
    diaries: [],
    calendarEvents: [],
    branches: [],
    cachedAt: 1700000045000,
    mutationEpoch: 0,
  });
  assert.equal(bundleMerged.threads[soul.id][0].voiceNote?.audioDataUrl, 'data:audio/wav;base64,QUJD');
  assert.equal(bundleMerged.threads[soul.id][0].voiceNote?.durationSec, 6.2);

  const cloudHydrated = hydrateCloudStateIntoLocal(
    {
      souls: [soul],
      threads: { [soul.id]: [remoteRowWithoutAudio] },
      groups: [],
      mindMaps: {},
      settingsRow: null,
    },
    prevState
  );
  assert.equal(cloudHydrated.threads[soul.id][0].audioUrl, 'blob:https://app.test/audio-123');
  assert.equal(cloudHydrated.threads[soul.id][0].voiceNote?.durationSec, 6.2);
});

test('normalizeAudioDurationInteger and serializeMessageRow avoid 22P02 integer errors for fractional durations', () => {
  assert.equal(normalizeAudioDurationInteger(11.3), 11);
  assert.equal(normalizeAudioDurationInteger('11.6'), 12);
  assert.equal(normalizeAudioDurationInteger(0), null);
  assert.equal(normalizeAudioDurationInteger(-3.4), null);
  assert.equal(normalizeAudioDurationInteger(Number.NaN), null);

  const rowFractional = serializeMessageRow('user-vn', 'soul-alpha', {
    id: 'msg-vn-11-3',
    role: 'soul',
    speakerSoulId: 'soul-alpha',
    variants: ['Fractional duration test'],
    activeVariantIndex: 0,
    createdAt: 1700000050000,
    voiceNote: {
      audioUrl: 'https://cdn.example.com/soul-assets/voice-notes/soul-alpha/msg-vn-11-3.wav',
      durationSec: 11.3,
      transcript: 'Fractional duration test',
      voiceName: 'Aoede',
    },
  });
  assert.equal(rowFractional.audio_duration, 11);
  assert.equal((rowFractional.voice_note as { durationSec?: number }).durationSec, 11.3);
  assert.equal(rowFractional.data.voiceNote?.durationSec, 11.3);

  const rowZeroDuration = serializeMessageRow('user-vn', 'soul-alpha', {
    id: 'msg-vn-0',
    role: 'soul',
    speakerSoulId: 'soul-alpha',
    variants: ['Zero duration audio'],
    activeVariantIndex: 0,
    createdAt: 1700000051000,
    audioUrl: 'https://cdn.example.com/soul-assets/voice-notes/soul-alpha/msg-vn-0.wav',
  });
  assert.equal(rowZeroDuration.audio_duration, null);
});

test('upsertMessagesBatch retries stripping audio_duration on 22P02 integer error while keeping voice_note JSONB and audio_url', async () => {
  resetMessagesAudioColumnsCacheForTests();
  const upsertAttempts: Array<Array<Record<string, unknown>>> = [];

  const mockClient = {
    from: () => ({
      upsert: async (rowsOrRow: Array<Record<string, unknown>> | Record<string, unknown>) => {
        const list = Array.isArray(rowsOrRow) ? rowsOrRow : [rowsOrRow];
        upsertAttempts.push(list);
        if (list.some((r) => 'audio_duration' in r)) {
          return {
            error: {
              status: 400,
              code: '22P02',
              message: 'invalid input syntax for type integer: "11.3"',
            },
          };
        }
        return { error: null };
      },
    }),
  } as unknown as Parameters<typeof upsertMessagesBatch>[0];

  await upsertMessagesBatch(mockClient, 'user-123', [
    {
      soulId: 'soul-alpha',
      msg: {
        id: 'msg-vn-22p02',
        role: 'soul',
        speakerSoulId: 'soul-alpha',
        variants: ['Saved despite 22P02'],
        activeVariantIndex: 0,
        createdAt: 1700000055000,
        voiceNote: {
          audioUrl: 'https://cdn.example.com/voice-notes/soul-alpha/msg-vn-22p02.wav',
          durationSec: 11.3,
          transcript: 'Saved despite 22P02',
          voiceName: 'Aoede',
        },
      },
    },
  ]);

  assert.equal(upsertAttempts.length, 2);
  assert.equal(upsertAttempts[0][0].audio_duration, 11);
  assert.equal('audio_duration' in upsertAttempts[1][0], false);
  assert.equal(
    upsertAttempts[1][0].audio_url,
    'https://cdn.example.com/voice-notes/soul-alpha/msg-vn-22p02.wav'
  );
  assert.equal(
    (upsertAttempts[1][0].voice_note as { durationSec?: number }).durationSec,
    11.3
  );
  resetMessagesAudioColumnsCacheForTests();
});

test('unsaved local voice-note messages survive cloud sync reconciliation and remain dirty until confirmed', () => {
  const soul = makeTestSoul({ id: 'soul-vn-unsaved', name: 'Aria' });
  const nowMs = 1700000100000;
  const confirmedTextMsg = {
    id: 'msg-confirmed-1',
    role: 'user' as const,
    variants: ['Send me a voice note'],
    activeVariantIndex: 0,
    createdAt: nowMs - 60_000,
  };
  const unsavedLocalVn = {
    id: 'msg-unsaved-vn',
    role: 'soul' as const,
    speakerSoulId: soul.id,
    variants: ['Hey, I just recorded this for you.'],
    activeVariantIndex: 0,
    createdAt: nowMs - 5_000,
    audioUrl: 'blob:https://app.test/unsaved-vn-audio',
    voiceNote: {
      audioUrl: 'blob:https://app.test/unsaved-vn-audio',
      audioDataUrl: 'data:audio/wav;base64,UklGRg==',
      durationSec: 11.3,
      transcript: 'Hey, I just recorded this for you.',
      voiceName: 'Aoede',
    },
  };

  const localState: SoulEngineState = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [soul],
    activeSoulId: soul.id,
    threads: {
      [soul.id]: [confirmedTextMsg, unsavedLocalVn],
    },
  };

  const tracker = new DirtySyncTracker();
  tracker.markMessageDirty(soul.id, unsavedLocalVn.id);
  const pendingIds = tracker.getPendingMessageIds(soul.id);
  assert.equal(pendingIds.has(unsavedLocalVn.id), true);

  // 1. mergeSoulBundleIntoState retains unsaved VN absent from incoming bundle
  const bundleMerged = mergeSoulBundleIntoState(
    localState,
    {
      version: 1,
      soulId: soul.id,
      soul,
      messages: [confirmedTextMsg],
      hasOlderMessages: false,
      memories: [],
      journals: [],
      diaries: [],
      calendarEvents: [],
      branches: [],
      cachedAt: nowMs,
      mutationEpoch: 0,
    },
    { pendingMessageIds: pendingIds, nowMs }
  );
  assert.equal(bundleMerged.threads[soul.id].length, 2);
  assert.equal(bundleMerged.threads[soul.id][1].id, unsavedLocalVn.id);

  // 2. hydrateBootCloudStateIntoLocal retains unsaved VN absent from boot cloud snapshot
  const bootSnapshot: BootCloudSnapshot = {
    souls: [soul],
    activeSoulId: soul.id,
    groups: [],
    personas: [],
    shortcuts: [],
    settingsRow: null,
  };
  const bootBundle = {
    version: 1 as const,
    soulId: soul.id,
    soul,
    messages: [confirmedTextMsg],
    hasOlderMessages: false,
    memories: [],
    journals: [],
    diaries: [],
    calendarEvents: [],
    branches: [],
    cachedAt: nowMs,
    mutationEpoch: 0,
  };
  const bootHydrated = hydrateBootCloudStateIntoLocal(bootSnapshot, localState, bootBundle, {
    pendingMessageIds: pendingIds,
    nowMs,
  });
  assert.equal(bootHydrated.threads[soul.id].length, 2);
  assert.equal(bootHydrated.threads[soul.id][1].id, unsavedLocalVn.id);

  // Also verify recent local VN survives boot hydration even without pendingMessageIds
  const bootHydratedWithoutPending = hydrateBootCloudStateIntoLocal(bootSnapshot, localState, bootBundle, {
    nowMs,
  });
  assert.equal(bootHydratedWithoutPending.threads[soul.id].length, 2);
  assert.equal(bootHydratedWithoutPending.threads[soul.id][1].id, unsavedLocalVn.id);

  // 3. hydrateCloudStateIntoLocal retains unsaved VN absent from full cloud snapshot
  const cloudSnapshot: CloudStateSnapshot = {
    souls: [soul],
    threads: { [soul.id]: [confirmedTextMsg] },
    groups: [],
    mindMaps: {},
    settingsRow: null,
  };
  const cloudHydrated = hydrateCloudStateIntoLocal(cloudSnapshot, localState, {
    pendingMessageIds: pendingIds,
    nowMs,
  });
  assert.equal(cloudHydrated.threads[soul.id].length, 2);
  assert.equal(cloudHydrated.threads[soul.id][1].id, unsavedLocalVn.id);

  // 4. Seeding tracker with skipMessageIds keeps the unsaved VN queued for upload
  tracker.seedFromState(cloudHydrated, { skipMessageIds: pendingIds });
  tracker.markMessageDirty(soul.id, unsavedLocalVn.id);
  const batch = tracker.extractSyncBatch(cloudHydrated);
  assert.equal(batch.messages.some((item) => item.msg.id === unsavedLocalVn.id), true);
  assert.equal(tracker.getPendingMessageIds(soul.id).has(unsavedLocalVn.id), true);
});

test('cloud sanitizers strip inline base64 blobs across souls, messages, group messages, and user_settings while keeping HTTPS and starter SVGs', () => {
  const starterSvg = 'data:image/svg+xml;charset=utf-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E';
  const b64Image = 'data:image/png;base64,iVBORw0KGgo=';
  const b64Audio = 'data:audio/wav;base64,UklGRg==';

  const dirtySoul = makeTestSoul({
    avatarUrl: b64Image,
    avatarConfig: {
      hairColor: '#111111',
      skinTone: '#DFB699',
      eyeColor: '#4A3728',
      outfit: 'knit',
      accessory: 'none',
      room: 'studio',
      expression: 'neutral',
      portraitUrl: b64Image,
      anchors: {
        front: b64Image,
        left: 'https://cdn.example.com/anchors/left.webp',
      },
    },
  }) as Soul & { avatar?: string; metadata?: Record<string, unknown> };
  dirtySoul.avatar = b64Image;
  dirtySoul.metadata = { preview: b64Image, note: 'keep me' };

  const cleanSoul = sanitizeSoulForCloud(dirtySoul) as Soul & {
    avatar?: string;
    metadata?: Record<string, unknown>;
  };
  assert.equal(cleanSoul.avatarUrl, '');
  assert.equal(cleanSoul.avatar, '');
  assert.equal(cleanSoul.avatarConfig.portraitUrl, '');
  assert.equal(cleanSoul.avatarConfig.anchors?.front, '');
  assert.equal(cleanSoul.avatarConfig.anchors?.left, 'https://cdn.example.com/anchors/left.webp');
  assert.equal(cleanSoul.metadata?.preview, '');
  assert.equal(cleanSoul.metadata?.note, 'keep me');

  const soulWithStarterSvg = sanitizeSoulForCloud(
    makeTestSoul({ avatarUrl: starterSvg })
  );
  assert.equal(soulWithStarterSvg.avatarUrl, starterSvg);

  const dirtyMsg = {
    id: 'msg-b64',
    role: 'soul' as const,
    speakerSoulId: 'soul-alpha',
    variants: ['Look at this'],
    activeVariantIndex: 0,
    createdAt: 1700000200000,
    imageUrl: b64Image,
    audioUrl: b64Audio,
    voiceNote: {
      audioUrl: b64Audio,
      audioDataUrl: b64Audio,
      durationSec: 4.1,
      transcript: 'Look at this',
      voiceName: 'Kore',
    },
    voice_note: {
      audioDataUrl: b64Audio,
      audioUrl: b64Audio,
      durationSec: 4.1,
    },
    metadata: { nestedBlob: b64Image, label: 'photo' },
  };

  const cleanMsg = sanitizeMessageForCloud(dirtyMsg as unknown as Parameters<typeof sanitizeMessageForCloud>[0]) as unknown as Record<string, unknown>;
  const msgJson = JSON.stringify(cleanMsg);
  assert.equal(msgJson.includes(';base64,'), false);
  assert.equal(msgJson.includes('data:audio/'), false);
  assert.equal(msgJson.includes('data:image/png'), false);

  const rowJson = JSON.stringify(serializeMessageRow('u1', 'soul-alpha', dirtyMsg as unknown as Parameters<typeof serializeMessageRow>[2]));
  assert.equal(rowJson.includes(';base64,'), false);

  const groupRowJson = JSON.stringify(serializeGroupMessageRow('u1', 'grp-1', dirtyMsg as unknown as Parameters<typeof serializeGroupMessageRow>[2]));
  assert.equal(groupRowJson.includes(';base64,'), false);

  const settingsPayload = sanitizeUserSettingsForCloud({
    ...INITIAL_SOUL_ENGINE_STATE,
    settings: {
      ...INITIAL_SOUL_ENGINE_STATE.settings,
      customAvatar: b64Image,
    } as SoulEngineState['settings'],
  });
  assert.equal(JSON.stringify(settingsPayload).includes(';base64,'), false);

  const upperSoul = makeTestSoul({
    avatarUrl: 'DATA:IMAGE/PNG;BASE64,AAAA',
    avatarConfig: {
      ...makeTestSoul().avatarConfig,
      portraitUrl: 'DATA:IMAGE/PNG;BASE64,BBBB',
    },
  });
  const patch = serializeSoulMetadataPatch(upperSoul, { includePortrait: true });
  assert.equal(JSON.stringify(patch.metadataPatch).includes('BASE64'), false);
  const merged = mergeMetadataPatchWithExistingSoulData(
    { avatarUrl: b64Image, metadata: { oldBlob: b64Image } },
    patch.metadataPatch,
    upperSoul
  );
  assert.equal(JSON.stringify(merged).toLowerCase().includes(';base64,'), false);
});

test('upsertSoul, insertMessage, upsertMessagesBatch & upsertGroupMessagesBatch offload base64 blobs to soul-assets bucket before Postgres upsert', async () => {
  resetMessagesAudioColumnsCacheForTests();
  const uploadedPaths: string[] = [];
  const upsertedRows: Array<{ table: string; rows: Array<Record<string, unknown>> }> = [];

  const mockClient = {
    storage: {
      from: (bucket: string) => {
        assert.equal(bucket, 'soul-assets');
        return {
          upload: async (objectPath: string) => {
            uploadedPaths.push(objectPath);
            return { data: { path: objectPath }, error: null };
          },
          getPublicUrl: (objectPath: string) => ({
            data: { publicUrl: `https://storage.example.com/soul-assets/${objectPath}` },
          }),
        };
      },
    },
    from: (table: string) => ({
      upsert: async (rowsOrRow: Array<Record<string, unknown>> | Record<string, unknown>) => {
        const rows = Array.isArray(rowsOrRow) ? rowsOrRow : [rowsOrRow];
        upsertedRows.push({ table, rows });
        return { error: null };
      },
    }),
  } as unknown as Parameters<typeof upsertSoul>[0];

  const b64Img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const b64Wav = 'data:audio/wav;base64,UklGRg==';

  const soulWithBlobs = makeTestSoul({
    avatarUrl: b64Img,
    avatarConfig: {
      hairColor: '#111111',
      skinTone: '#DFB699',
      eyeColor: '#4A3728',
      outfit: 'knit',
      accessory: 'none',
      room: 'studio',
      expression: 'neutral',
      portraitUrl: b64Img,
      anchors: { front: b64Img },
    },
  });

  await upsertSoul(mockClient, 'user-up', soulWithBlobs);
  const soulUpsert = upsertedRows.find((r) => r.table === 'souls');
  assert.ok(soulUpsert);
  const savedSoulData = soulUpsert.rows[0].data as Soul;
  assert.ok(savedSoulData.avatarUrl.startsWith('https://storage.example.com/soul-assets/user-up/'));
  assert.ok(savedSoulData.avatarConfig.portraitUrl?.startsWith('https://storage.example.com/soul-assets/user-up/'));
  assert.ok(savedSoulData.avatarConfig.anchors?.front?.startsWith('https://storage.example.com/soul-assets/user-up/'));
  assert.equal(JSON.stringify(soulUpsert.rows[0]).includes('data:image/'), false);

  await insertMessage(mockClient, 'user-up', 'soul-alpha', {
    id: 'msg-up-1',
    role: 'soul',
    speakerSoulId: 'soul-alpha',
    variants: ['Voice and image offloaded'],
    activeVariantIndex: 0,
    createdAt: 1700000300000,
    imageUrl: b64Img,
    voiceNote: {
      audioDataUrl: b64Wav,
      durationSec: 3,
      transcript: 'Voice and image offloaded',
      voiceName: 'Kore',
    },
  });

  const msgUpsert = upsertedRows.find((r) => r.table === 'messages');
  assert.ok(msgUpsert);
  const msgRow = msgUpsert.rows[0];
  assert.equal(JSON.stringify(msgRow).includes(';base64,'), false);
  assert.ok(String(msgRow.audio_url).startsWith('https://storage.example.com/soul-assets/user-up/'));
  assert.ok(
    String((msgRow.data as { imageUrl?: string }).imageUrl).startsWith(
      'https://storage.example.com/soul-assets/user-up/'
    )
  );

  await upsertGroupMessagesBatch(mockClient, 'user-up', [
    {
      groupId: 'grp-1',
      msg: {
        id: 'gm-up-1',
        role: 'soul',
        speakerSoulId: 'soul-alpha',
        variants: ['Group photo'],
        activeVariantIndex: 0,
        createdAt: 1700000305000,
        imageUrl: b64Img,
      },
    },
  ]);
  const grpUpsert = upsertedRows.find((r) => r.table === 'group_messages');
  assert.ok(grpUpsert);
  assert.equal(JSON.stringify(grpUpsert.rows[0]).includes(';base64,'), false);
  assert.ok(uploadedPaths.length >= 4);

  // Even when settings payload contains raw base64, upsertUserSettings strips it
  await upsertUserSettings(mockClient, 'user-up', {
    appSettings: {
      ...INITIAL_SOUL_ENGINE_STATE.settings,
      wallpaper: b64Img,
    } as SoulEngineState['settings'],
    connectors: {
      icsCalendar: { url: '', label: '' },
      github: { username: '' },
      customWebhook: { url: '' },
    },
    perSoulPermissions: {},
    activeSoulId: 'soul-alpha',
    activeGroupId: null,
    activePersonaId: 'persona-default',
  });
  const settingsUpsert = upsertedRows.find((r) => r.table === 'user_settings');
  assert.ok(settingsUpsert);
  assert.equal(JSON.stringify(settingsUpsert.rows[0]).includes(';base64,'), false);
});

test('client Supabase queries omit memories.embedding, paginate latest 60 messages DESC->ASC, and never query chat_shortcuts', async () => {
  resetMessagesAudioColumnsCacheForTests();
  const recordedQueries: Array<{
    table: string;
    selectCols: string;
    orderCol?: string;
    orderAsc?: boolean;
    limit?: number;
  }> = [];

  const mockSoulRow = serializeSoulRow('user-q', makeTestSoul());
  const newestMessagesDesc = Array.from({ length: SOUL_LATEST_MESSAGES_LIMIT + 1 }, (_, i) => {
    const idx = SOUL_LATEST_MESSAGES_LIMIT - i;
    return {
      id: `msg-${idx}`,
      user_id: 'user-q',
      soul_id: 'soul-alpha',
      role: 'soul',
      content: `Line ${idx}`,
      voice_note: null,
      audio_url: null,
      audio_duration: null,
      data: {
        id: `msg-${idx}`,
        role: 'soul',
        variants: [`Line ${idx}`],
        activeVariantIndex: 0,
        createdAt: 1700000000000 + idx * 1000,
      },
      created_at: new Date(1700000000000 + idx * 1000).toISOString(),
    };
  });

  const makeBuilder = (table: string) => {
    const entry: (typeof recordedQueries)[number] = { table, selectCols: '' };
    const builder = {
      select: (cols: string) => {
        entry.selectCols = cols;
        return builder;
      },
      eq: () => builder,
      in: () => builder,
      lt: () => builder,
      order: (col: string, opts?: { ascending?: boolean }) => {
        entry.orderCol = col;
        entry.orderAsc = opts?.ascending;
        return builder;
      },
      limit: (n: number) => {
        entry.limit = n;
        return builder;
      },
      maybeSingle: async () => {
        recordedQueries.push(entry);
        if (table === 'souls') {
          return { data: mockSoulRow, error: null };
        }
        return { data: null, error: null };
      },
      then: (resolve: (val: { data: unknown[]; error: null }) => void) => {
        recordedQueries.push(entry);
        if (table === 'souls') {
          resolve({ data: [mockSoulRow], error: null });
          return;
        }
        if (table === 'messages') {
          resolve({ data: newestMessagesDesc, error: null });
          return;
        }
        resolve({ data: [], error: null });
      },
    };
    return builder;
  };

  const mockClient = {
    from: (table: string) => makeBuilder(table),
  } as unknown as Parameters<typeof fetchUserCloudBootState>[0];

  const page = await fetchPaginatedSoulMessages(mockClient, 'user-q', 'soul-alpha');
  assert.equal(page.hasOlderMessages, true);
  assert.equal(page.messages.length, SOUL_LATEST_MESSAGES_LIMIT);
  assert.equal(page.messages[0].id, 'msg-1');
  assert.equal(page.messages[page.messages.length - 1].id, `msg-${SOUL_LATEST_MESSAGES_LIMIT}`);

  const msgQuery = recordedQueries.find((q) => q.table === 'messages');
  assert.ok(msgQuery);
  assert.equal(msgQuery.orderCol, 'created_at');
  assert.equal(msgQuery.orderAsc, false);
  assert.equal(msgQuery.limit, SOUL_LATEST_MESSAGES_LIMIT + 1);

  recordedQueries.length = 0;
  await fetchUserCloudBootState(mockClient, 'user-q', 'soul-alpha');
  assert.equal(recordedQueries.some((q) => q.table === 'chat_shortcuts'), false);

  const soulJoinQuery = recordedQueries.find(
    (q) => q.table === 'souls' && q.selectCols.includes('memories(')
  );
  assert.ok(soulJoinQuery);
  assert.equal(soulJoinQuery.selectCols.includes('memories(*)'), false);
  assert.equal(soulJoinQuery.selectCols.includes('embedding'), false);

  recordedQueries.length = 0;
  await fetchSoulBundle(mockClient, 'user-q', 'soul-alpha');
  const bundleJoinQuery = recordedQueries.find((q) => q.table === 'souls');
  assert.ok(bundleJoinQuery);
  assert.equal(bundleJoinQuery.selectCols.includes('embedding'), false);

  recordedQueries.length = 0;
  await fetchUserCloudState(mockClient, 'user-q');
  assert.equal(recordedQueries.some((q) => q.table === 'chat_shortcuts'), false);
  const memQuery = recordedQueries.find((q) => q.table === 'memories');
  assert.ok(memQuery);
  assert.equal(memQuery.selectCols.trim() === '*', false);
  assert.equal(memQuery.selectCols.includes('embedding'), false);
});

test('Full Vault JSON export bundles all core tables cleanly, excludes raw float embeddings, and formats soul-engine-vault-YYYY-MM-DD.json', async () => {
  const fixedDate = new Date('2026-07-04T12:34:56.000Z');
  assert.equal(buildVaultBackupFilename(fixedDate), 'soul-engine-vault-2026-07-04.json');

  const soul = makeTestSoul({ id: 'soul-vault-1', name: 'Lyra' });
  const memoryWithVector: MemoryItem = {
    id: 'mem-vec-1',
    soulId: soul.id,
    summary: 'Prefers espresso over pour-over in the morning',
    category: 'preference',
    tier: 'long',
    importance: 3,
    pinned: true,
    embedding: [0.123, -0.456, 0.789],
    createdAt: 1700000001000,
  };
  const journal: JournalEntry = {
    id: 'j-1',
    soulId: soul.id,
    title: 'Studio Rules',
    keywords: ['studio', 'coffee'],
    content: 'Always keep the desk lamp warm.',
    pinnedAlways: true,
    createdAt: 1700000002000,
  };
  const diary: DiaryEntry = {
    id: 'd-1',
    soulId: soul.id,
    dateStr: '2026-07-04',
    title: 'Quiet Friday',
    entry: 'Wrapped up the layout refactor cleanly.',
    mood: 'Calm',
    createdAt: 1700000003000,
  };
  const calEvent: CalendarEvent = {
    id: 'ev-1',
    soulId: soul.id,
    title: 'Gallery Opening',
    dateTimeISO: '2026-07-05T19:00:00.000Z',
    notes: 'Meet outside main entrance',
    source: 'local',
  };
  const msg = {
    id: 'm-1',
    role: 'soul' as const,
    speakerSoulId: soul.id,
    variants: ['Ready whenever you are.'],
    activeVariantIndex: 0,
    createdAt: 1700000004000,
  };

  const snapshot = buildFullVaultExportSnapshot(
    {
      souls: [soul],
      memories: [memoryWithVector],
      journals: [journal],
      diaries: [diary],
      calendarEvents: [calEvent],
      threads: { [soul.id]: [msg] },
    },
    fixedDate
  );

  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.exportedAt, fixedDate.toISOString());
  assert.equal(snapshot.souls.length, 1);
  assert.equal(snapshot.memories.length, 1);
  assert.equal('embedding' in snapshot.memories[0], false);
  assert.equal(snapshot.memories[0].summary, memoryWithVector.summary);
  assert.equal(snapshot.journals.length, 1);
  assert.equal(snapshot.diaries.length, 1);
  assert.ok(snapshot.mind_maps[soul.id]);
  assert.equal(snapshot.calendar_events.length, 1);
  assert.equal(snapshot.messages.length, 1);
  assert.equal(snapshot.messages[0].soulId, soul.id);

  // Verify cloud vault fetcher explicitly omits embedding and * on memories
  const recordedSelects: Array<{ table: string; cols: string }> = [];
  const makeVaultBuilder = (table: string) => {
    const query = {
      select: (cols: string) => {
        recordedSelects.push({ table, cols });
        return query;
      },
      eq: () => query,
      order: () => query,
      then: (resolve: (val: { data: unknown[]; error: null }) => void) => {
        if (table === 'memories') {
          resolve({
            data: [
              {
                id: 'mem-cloud-1',
                user_id: 'u-vault',
                soul_id: soul.id,
                summary: 'Cloud memory without vector',
                category: 'fact',
                tier: 'long',
                importance: 2,
                pinned: false,
                created_at: '2026-07-04T00:00:00.000Z',
                updated_at: '2026-07-04T00:00:00.000Z',
              },
            ],
            error: null,
          });
          return;
        }
        resolve({ data: [], error: null });
      },
    };
    return query;
  };

  const mockVaultClient = {
    from: (table: string) => makeVaultBuilder(table),
  } as unknown as Parameters<typeof fetchFullVaultSnapshotFromCloud>[0];

  const cloudSnapshot = await fetchFullVaultSnapshotFromCloud(mockVaultClient, 'u-vault');
  const memSelect = recordedSelects.find((s) => s.table === 'memories');
  assert.ok(memSelect);
  assert.equal(memSelect.cols.includes('embedding'), false);
  assert.equal(memSelect.cols.trim() === '*', false);
  assert.equal(cloudSnapshot.memories.length, 1);
  assert.equal('embedding' in cloudSnapshot.memories[0], false);
});



