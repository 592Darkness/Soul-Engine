import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGeminiContents,
  buildSoulSystemInstruction,
  buildTimeAwarenessContext,
  computeMinutesSinceLastUserMessage,
  cosineSimilarity,
  extractUrls,
  filterActiveCalendarEvents,
  formatCompactLocalTime,
  formatElapsedTimeSince,
  getTimeOfDayPhase,
  inferExpressionFromText,
  isCalendarEventExpired,
  isWithinQuietHours,
  matchJournalEntries,
  normalizeConversationContents,
  retrieveRelevantMemories,
  graduateMemoriesToLorebook,
  extractLorebookKeywords,
  isProtectedIdentityAnchor,
} from './memoryEngine';
import {
  buildFullSoulUploadTemplate,
  embedCardInPngBytes,
  exportSoulCard,
  extractPngCardJson,
  parseImportedCard,
  formatLorebooksAndDiaryCount,
} from './cardFormat';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState';
import { SOUL_STARTER_TEMPLATES, buildSoulFromTemplate } from '../data/starterTemplates';
import type { JournalEntry, MemoryItem, Soul } from '../types/soul';

const sampleSoul: Soul = {
  ...buildSoulFromTemplate(SOUL_STARTER_TEMPLATES[0]),
  id: 'soul-aria',
  name: 'Aria Vance',
  traits: [
    { label: 'Observant', locked: true },
    { label: 'Wry warmth', locked: true },
    { label: 'Honest', locked: true },
  ],
  createdAt: 1000,
  updatedAt: 1000,
};

const sampleJournals: JournalEntry[] = [
  {
    id: 'jour-aria-1',
    soulId: 'soul-aria',
    title: 'Revox B77 Tape Deck',
    keywords: ['revox', 'tape deck'],
    content: 'Studio tape machine kept near the north window.',
    pinnedAlways: false,
    createdAt: 1000,
  },
];

const sampleMemories: MemoryItem[] = [
  {
    id: 'mem-aria-1',
    soulId: 'soul-aria',
    summary: 'Loves quiet late-night chats about design.',
    category: 'preference',
    tier: 'long',
    importance: 3,
    pinned: true,
    createdAt: 1000,
  },
  {
    id: 'mem-aria-2',
    soulId: 'soul-aria',
    summary: 'Drinks roasted barley tea before sleep.',
    category: 'preference',
    tier: 'medium',
    importance: 2,
    pinned: false,
    createdAt: 1001,
  },
];

const samplePersona = INITIAL_SOUL_ENGINE_STATE.personas[0];
const sampleSettings = INITIAL_SOUL_ENGINE_STATE.settings;

test('system instruction strictly enforces WhatsApp texting without roleplay asterisks and includes 6-layer Mind Map', () => {
  const prompt = buildSoulSystemInstruction({
    soul: sampleSoul,
    persona: samplePersona,
    settings: sampleSettings,
    activeJournals: [],
    relevantMemories: [],
    calendarEvents: [],
    oocDirective: 'Keep replies under 2 sentences.',
  });
  assert.ok(prompt.includes('NEVER use asterisks'));
  assert.ok(prompt.includes("Author's Note / Live OOC Direction"));
  assert.ok(prompt.includes('Keep replies under 2 sentences.'));
  assert.ok(prompt.includes('Locked Immutable Core Traits: Observant, Wry warmth, Honest'));
  assert.ok(prompt.includes('[6-Layer Evolving Mind Map]'));
});

test('matchJournalEntries triggers keyword and global entries for matching Soul', () => {
  const matched = matchJournalEntries(
    sampleJournals,
    'How is the Revox tape deck doing today?',
    sampleSoul.id
  );
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'jour-aria-1');
});

test('retrieveRelevantMemories ranks pinned and lexical matches first', () => {
  const ranked = retrieveRelevantMemories(
    sampleMemories,
    sampleSoul.id,
    'barley tea before sleep',
    undefined,
    3
  );
  assert.equal(ranked[0].id, 'mem-aria-1');
  assert.equal(ranked[1].id, 'mem-aria-2');
});

test('buildTimeAwarenessContext detects sleep window, gap, upcoming calendar events, and schedule conflicts', () => {
  const lateNight = new Date('2026-12-05T02:15:00');
  const ctx = buildTimeAwarenessContext({
    lastMessageAt: lateNight.getTime() - 3 * 3600000,
    sleepStart: '00:30',
    wakeTime: '08:30',
    calendarEvents: [
      {
        id: 'c1',
        soulId: 'soul-aria',
        title: 'Studio check-in',
        dateTimeISO: new Date('2026-12-05T02:30:00').toISOString(),
        notes: 'Bring notes',
      },
      {
        id: 'c2',
        soulId: 'soul-aria',
        title: 'Mastering call',
        dateTimeISO: new Date('2026-12-05T02:45:00').toISOString(),
        notes: '',
      },
    ],
    now: lateNight,
  });
  assert.equal(ctx.isSleepingWindow, true);
  assert.ok(ctx.summaryLine.includes('3 hours since last message'));
  assert.ok(ctx.upcomingEventsText.includes('Studio check-in'));
  assert.ok(ctx.conflicts.some((c) => c.includes('Studio check-in')));
  assert.ok(ctx.conflicts.some((c) => c.includes('overlap')));
});

test('isWithinQuietHours handles overnight spans accurately', () => {
  assert.equal(isWithinQuietHours('23:00', '07:30', new Date('2026-12-05T23:45:00')), true);
  assert.equal(isWithinQuietHours('23:00', '07:30', new Date('2026-12-05T14:00:00')), false);
});

test('extractUrls and inferExpressionFromText work cleanly', () => {
  assert.deepEqual(extractUrls('Check https://example.com/docs and http://test.org/a.'), [
    'https://example.com/docs',
    'http://test.org/a.',
  ]);
  assert.equal(inferExpressionFromText('haha no way that actually worked 😂'), 'amused');
  assert.equal(inferExpressionFromText('Wait seriously? How did that happen?'), 'curious');
});

test('cosineSimilarity and buildGeminiContents handle image + OOC exclusion', () => {
  assert.equal(Math.round(cosineSimilarity([1, 0], [1, 0]) * 100), 100);
  const contents = buildGeminiContents(
    [
      {
        id: '1',
        role: 'user',
        variants: ['[OOC: jump ahead]'],
        activeVariantIndex: 0,
        createdAt: 1,
        isOOC: true,
      },
      {
        id: '2',
        role: 'user',
        variants: ['Look at this photo'],
        activeVariantIndex: 0,
        imageUrl: 'data:image/png;base64,AAAA',
        createdAt: 2,
      },
    ],
    sampleSoul.id,
    { [sampleSoul.id]: sampleSoul },
    10
  );
  assert.equal(contents.length, 1);
  assert.equal(contents[0].parts.length, 2);
  assert.equal(contents[0].parts[0].inlineData?.mimeType, 'image/png');
});

test('exportSoulCard, PNG chara metadata embed/extract, and parseImportedCard round-trip', () => {
  const exported = exportSoulCard(sampleSoul, [], []);
  const imported = parseImportedCard(JSON.stringify(exported));
  assert.equal(imported.soul.name, 'Aria Vance');
  assert.equal(imported.soul.traits[0].locked, true);

  const minimalPng = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10,
    0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
    0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]);
  const withMeta = embedCardInPngBytes(minimalPng, exported);
  const extractedJson = extractPngCardJson(withMeta);
  const fromPng = parseImportedCard(extractedJson);
  assert.equal(fromPng.soul.name, 'Aria Vance');
  assert.equal(fromPng.soul.proactive.autoDiaryEnabled, true);
});

test('buildFullSoulUploadTemplate and parseImportedCard preserve all Soul fields, diaries, and calendarEvents in both V2 and flat JSON formats', () => {
  const templateV2 = buildFullSoulUploadTemplate();
  const parsedV2 = parseImportedCard(JSON.stringify(templateV2));

  assert.equal(parsedV2.soul.name, 'Maren Voss');
  assert.equal(parsedV2.soul.aliases, 'Mare, Voss');
  assert.equal(parsedV2.soul.agePresence, templateV2.data.soul_engine_ext.agePresence);
  assert.equal(parsedV2.soul.worldview, templateV2.data.soul_engine_ext.worldview);
  assert.equal(parsedV2.soul.astrologySign, 'Scorpio Sun · Capricorn Moon · Virgo Rising');
  assert.equal(parsedV2.soul.temperament, templateV2.data.soul_engine_ext.temperament);
  assert.equal(parsedV2.soul.shadowTraits, templateV2.data.soul_engine_ext.shadowTraits);
  assert.equal(parsedV2.soul.vocalDelivery, 'Soft & Late-Night');
  assert.deepEqual(parsedV2.soul.psychology, templateV2.data.soul_engine_ext.psychology);
  assert.deepEqual(parsedV2.soul.cadence, templateV2.data.soul_engine_ext.cadence);
  assert.deepEqual(parsedV2.soul.permissions, templateV2.data.soul_engine_ext.permissions);
  assert.equal(parsedV2.journals.length, 1);
  assert.equal(parsedV2.memories.length, 1);
  assert.equal(parsedV2.diaries.length, 1);
  assert.equal(parsedV2.diaries[0].mood, 'reflective');
  assert.equal(parsedV2.calendarEvents.length, 1);
  assert.equal(parsedV2.calendarEvents[0].title, 'Weekly Friday Check-In');

  // Verify flat Soul JSON (no spec / data / soul_engine_ext wrapper) parses identically
  const flatPayload = {
    ...templateV2.data.soul_engine_ext,
    journals: templateV2.data.journals,
    memories: templateV2.data.memories,
    diaries: templateV2.data.diaries,
    calendarEvents: templateV2.data.calendarEvents,
  };
  const parsedFlat = parseImportedCard(JSON.stringify(flatPayload));
  assert.deepEqual(parsedFlat.soul, parsedV2.soul);
  assert.deepEqual(parsedFlat.journals, parsedV2.journals);
  assert.deepEqual(parsedFlat.memories, parsedV2.memories);
  assert.deepEqual(parsedFlat.diaries, parsedV2.diaries);
  assert.deepEqual(parsedFlat.calendarEvents, parsedV2.calendarEvents);
});

test('parseImportedCard maps Tavern/V2 character_book entries and creator_notes cleanly', () => {
  const v2External = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Kael',
      description: 'Harbor cartographer who maps submerged ruins.',
      personality: 'Analytical, Patient, Dry wit',
      scenario: 'Comparing sonar charts over late-night tea.',
      first_mes: 'Look at this depth contour.',
      mes_example: 'That shelf shouldn’t drop off so steeply.',
      system_prompt: 'Speak naturally and concisely.',
      creator_notes: 'Always stay grounded in nautical facts.',
      character_book: {
        entries: [
          {
            name: 'Sunken Breakwater',
            keys: ['breakwater', 'harbor', 'ruins'],
            content: 'Old granite seawall submerged in 1924.',
            constant: true,
          },
        ],
      },
    },
  };

  const imported = parseImportedCard(JSON.stringify(v2External));
  assert.equal(imported.soul.name, 'Kael');
  assert.equal(imported.soul.authorsNote, 'Always stay grounded in nautical facts.');
  assert.equal(imported.soul.traits.length, 3);
  assert.equal(imported.journals.length, 1);
  assert.equal(imported.journals[0].title, 'Sunken Breakwater');
  assert.deepEqual(imported.journals[0].keywords, ['breakwater', 'harbor', 'ruins']);
  assert.equal(imported.journals[0].pinnedAlways, true);
});

test('context retrieval and prompt builder preserve ALL pinned items and cap non-pinned items at 6 each', () => {
  const manyJournals: JournalEntry[] = [
    ...Array.from({ length: 7 }, (_, i) => ({
      id: `pin-j-${i}`,
      soulId: sampleSoul.id,
      title: `Pinned Lore ${i}`,
      keywords: ['unused'],
      content: `Pinned lore content ${i}`,
      pinnedAlways: true,
      createdAt: 100 + i,
    })),
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `trig-j-${i}`,
      soulId: sampleSoul.id,
      title: `Triggered Lore ${i}`,
      keywords: ['studio', i < 3 ? 'synth' : 'extra'],
      content: `Triggered lore content ${i}`,
      pinnedAlways: false,
      createdAt: 200 + i,
    })),
  ];

  const matchedJournals = matchJournalEntries(manyJournals, 'studio synth session', sampleSoul.id);
  const matchedPinnedJournals = matchedJournals.filter((j) => j.pinnedAlways);
  const matchedNonPinnedJournals = matchedJournals.filter((j) => !j.pinnedAlways);
  assert.equal(matchedPinnedJournals.length, 7);
  assert.equal(matchedNonPinnedJournals.length, 6);

  const manyMemories: MemoryItem[] = [
    ...Array.from({ length: 7 }, (_, i) => ({
      id: `pin-m-${i}`,
      soulId: sampleSoul.id,
      summary: `Pinned Memory ${i}`,
      category: 'fact' as const,
      tier: 'long' as const,
      importance: 3 as const,
      pinned: true,
      createdAt: 100 + i,
    })),
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `dyn-m-${i}`,
      soulId: sampleSoul.id,
      summary: `Dynamic espresso studio memory ${i}`,
      category: 'episode' as const,
      tier: 'medium' as const,
      importance: 2 as const,
      pinned: false,
      createdAt: 200 + i,
    })),
  ];

  const matchedMemories = retrieveRelevantMemories(
    manyMemories,
    sampleSoul.id,
    'espresso studio'
  );
  assert.equal(matchedMemories.filter((m) => m.pinned).length, 7);
  assert.equal(matchedMemories.filter((m) => !m.pinned).length, 6);

  // Also ensure buildSoulSystemInstruction itself enforces the 6 non-pinned cap if larger arrays are passed
  const prompt = buildSoulSystemInstruction({
    soul: sampleSoul,
    persona: samplePersona,
    settings: sampleSettings,
    activeJournals: manyJournals,
    relevantMemories: manyMemories,
    calendarEvents: [],
  });
  for (let i = 0; i < 7; i++) {
    assert.ok(prompt.includes(`Pinned Lore ${i}`));
    assert.ok(prompt.includes(`Pinned Memory ${i}`));
  }
  assert.equal(prompt.includes('Triggered Lore 6:'), false);
  assert.equal(prompt.includes('Triggered Lore 7:'), false);
  assert.equal(prompt.includes('Dynamic espresso studio memory 6'), false);
  assert.equal(prompt.includes('Dynamic espresso studio memory 7'), false);
});

test('buildSoulSystemInstruction injects [LIVE TEMPORAL CONTEXT], elapsed time, phases, and anti-bracket rule', () => {
  const guyanaNow = new Date('2026-12-08T19:24:00.000Z'); // 3:24 PM America/Guyana (UTC-4)
  const fourHours18MinAgo = guyanaNow.getTime() - (4 * 60 + 18) * 60000;

  const prompt = buildSoulSystemInstruction({
    soul: {
      ...sampleSoul,
      sharedNotes: '- Ceiling repair quote due Friday\n- Test warm 2700K LEDs',
    },
    persona: samplePersona,
    settings: sampleSettings,
    activeJournals: [],
    relevantMemories: [],
    calendarEvents: [],
    lastMessageAt: fourHours18MinAgo,
    timeZone: 'America/Guyana',
    now: guyanaNow,
  });

  assert.ok(prompt.includes('[LIVE TEMPORAL CONTEXT]'));
  assert.ok(prompt.includes('Tuesday, December 8, 2026'));
  assert.ok(prompt.includes('3:24 PM (15:24)'));
  assert.ok(prompt.includes('America/Guyana'));
  assert.ok(prompt.includes('Time-of-Day Phase: afternoon'));
  assert.ok(prompt.includes('Time Since Previous Message: 4 hours 18 minutes ago'));
  assert.ok(prompt.includes('NEVER output timestamp brackets'));
  assert.ok(prompt.includes('[LIVING TRACKER & SHARED NOTES]'));
  assert.ok(prompt.includes('Ceiling repair quote due Friday'));

  assert.equal(formatElapsedTimeSince(undefined, guyanaNow), 'first message in thread');
  assert.equal(formatElapsedTimeSince(guyanaNow.getTime() - 3 * 60000, guyanaNow), '3 minutes ago');
  assert.equal(getTimeOfDayPhase(2), 'late night / post-midnight');
  assert.equal(getTimeOfDayPhase(9), 'morning');
  assert.equal(getTimeOfDayPhase(14), 'afternoon');
  assert.equal(getTimeOfDayPhase(19), 'evening');
});

test('buildGeminiContents includes compact local time prefixes on history entries', () => {
  const msgTime = new Date('2026-12-08T19:24:00.000Z').getTime(); // 3:24 PM America/Guyana
  const contents = buildGeminiContents(
    [
      {
        id: 'm1',
        role: 'user',
        variants: ['Heading out now'],
        activeVariantIndex: 0,
        createdAt: msgTime,
      },
      {
        id: 'm2',
        role: 'soul',
        speakerSoulId: sampleSoul.id,
        variants: ['Safe travels!'],
        activeVariantIndex: 0,
        createdAt: msgTime + 60000,
      },
    ],
    sampleSoul.id,
    { [sampleSoul.id]: sampleSoul },
    10,
    { timeZone: 'America/Guyana' }
  );
  assert.equal(formatCompactLocalTime(msgTime, 'America/Guyana'), '3:24 PM');
  assert.equal(contents[0].parts[0].text, '[3:24 PM] Heading out now');
  assert.equal(contents[1].parts[0].text, '[3:25 PM] Safe travels!');
});

test('time-based expiration filters past events while injecting today/tomorrow schedule and Google Tasks', () => {
  const now = new Date('2026-12-08T18:00:00.000Z'); // 2:00 PM America/Guyana
  const expiredNoEnd = {
    id: 'ev-past-default',
    soulId: sampleSoul.id,
    title: 'Morning Standup',
    dateTimeISO: '2026-12-08T16:30:00.000Z', // ended at 17:30Z (+1h) <= 18:00Z
    notes: '',
  };
  const expiredWithEnd = {
    id: 'ev-past-end',
    soulId: sampleSoul.id,
    title: 'Lunch Errand',
    dateTimeISO: '2026-12-08T17:15:00.000Z',
    endDateTimeISO: '2026-12-08T17:45:00.000Z', // explicit end <= 18:00Z
    notes: '',
  };
  const activeUpcoming = {
    id: 'ev-upcoming',
    soulId: sampleSoul.id,
    title: 'Zoe Portfolio Review',
    dateTimeISO: '2026-12-08T20:00:00.000Z', // 4:00 PM Guyana
    notes: 'Today',
  };

  assert.equal(isCalendarEventExpired(expiredNoEnd, now), true);
  assert.equal(isCalendarEventExpired(expiredWithEnd, now), true);
  assert.equal(isCalendarEventExpired(activeUpcoming, now), false);
  assert.deepEqual(
    filterActiveCalendarEvents([expiredNoEnd, expiredWithEnd, activeUpcoming], now).map((e) => e.id),
    ['ev-upcoming']
  );

  const prompt = buildSoulSystemInstruction({
    soul: {
      ...sampleSoul,
      permissions: {
        gmail: 'off',
        calendar: 'read',
        tasks: 'read',
        drive: 'off',
        contacts: 'off',
        icsCalendar: 'off',
        github: 'off',
        localNotes: 'off',
        customWebhook: 'off',
      },
    },
    persona: samplePersona,
    settings: sampleSettings,
    activeJournals: [],
    relevantMemories: [],
    calendarEvents: [expiredNoEnd, expiredWithEnd, activeUpcoming],
    workspaceSnapshot: {
      gmail: { items: [], lastSynced: null },
      calendar: {
        lastSynced: now.getTime(),
        items: [
          {
            id: 'g-past',
            summary: 'Old Sync Call',
            start: '2026-12-08T15:00:00.000Z',
            end: '2026-12-08T15:30:00.000Z',
          },
          {
            id: 'g-tomorrow',
            summary: 'Contractor Walkthrough',
            start: '2026-12-09T14:00:00.000Z', // Tomorrow 10:00 AM Guyana
            end: '2026-12-09T15:00:00.000Z',
          },
        ],
      },
      tasks: {
        lastSynced: now.getTime(),
        items: [
          {
            id: 't-open',
            title: 'Send invoice to client',
            status: 'needsAction',
            due: '2026-12-08T21:00:00.000Z',
            updated: '2026-12-08T18:00:00.000Z',
          },
          {
            id: 't-done',
            title: 'Already completed task',
            status: 'completed',
            updated: '2026-12-08T17:00:00.000Z',
          },
        ],
      },
      drive: { items: [], selectedIds: [], lastSynced: null },
      contacts: { items: [], lastSynced: null },
    },
    timeZone: 'America/Guyana',
    now,
  });

  assert.ok(prompt.includes('Zoe Portfolio Review'));
  assert.ok(prompt.includes('Contractor Walkthrough'));
  assert.equal(prompt.includes('Morning Standup'), false);
  assert.equal(prompt.includes('Lunch Errand'), false);
  assert.equal(prompt.includes('Old Sync Call'), false);
  assert.ok(prompt.includes('[OPEN GOOGLE TASKS]'));
  assert.ok(prompt.includes('Send invoice to client'));
  assert.equal(prompt.includes('Already completed task'), false);
});

test('computeMinutesSinceLastUserMessage and buildSoulSystemInstruction inject proactive outreach directive, user silence, user-scoped schedule, and unread Gmail snapshot', () => {
  const now = new Date('2026-12-09T19:30:00.000Z'); // 3:30 PM America/Guyana
  const userMsgAt = now.getTime() - 74 * 60000;

  const mins = computeMinutesSinceLastUserMessage(
    [
      {
        id: 'm-user',
        role: 'user',
        variants: ['Running out quickly'],
        activeVariantIndex: 0,
        createdAt: userMsgAt,
      },
      {
        id: 'm-soul',
        role: 'soul',
        speakerSoulId: sampleSoul.id,
        variants: ['Safe drive'],
        activeVariantIndex: 0,
        createdAt: now.getTime() - 70 * 60000,
      },
      {
        id: 'm-ooc',
        role: 'user',
        isOOC: true,
        variants: ['[OOC: skip forward]'],
        activeVariantIndex: 0,
        createdAt: now.getTime() - 5 * 60000,
      },
    ],
    now
  );
  assert.equal(mins, 74);
  assert.equal(computeMinutesSinceLastUserMessage([], now), null);

  const prompt = buildSoulSystemInstruction({
    soul: {
      ...sampleSoul,
      proactive: {
        ...sampleSoul.proactive,
        outreachDirective:
          '08:00-10:00 ask about breakfast; 15:00-17:00 surface urgent emails; >60m silence wish goodnight.',
      },
    },
    persona: { ...samplePersona, name: 'Zack' },
    settings: sampleSettings,
    activeJournals: [],
    relevantMemories: [],
    calendarEvents: [],
    lastMessageAt: now.getTime() - 70 * 60000,
    minutesSinceLastUserMessage: mins,
    unreadGmailSnapshot: '- [IMPORTANT] From: Boss | Subject: Contract deadline today',
    isProactiveOutreach: true,
    timeZone: 'America/Guyana',
    now,
  });

  assert.ok(prompt.includes('[PROACTIVE OUTREACH DIRECTIVE — MANDATORY]'));
  assert.ok(prompt.includes('surface urgent emails'));
  assert.ok(prompt.includes('Use the current local time SILENTLY'));
  assert.ok(prompt.includes('NEVER open or pad messages by announcing the literal clock time'));
  assert.ok(prompt.includes('Vary your opening hook, phrasing, and cadence across consecutive check-ins'));
  assert.ok(prompt.includes("Minutes since user's last reply: 74 minutes (exceeds 60-minute threshold)"));
  assert.ok(prompt.includes("[USER'S PERSONAL UPCOMING SCHEDULE (Today & Tomorrow — belongs to the user, NOT you)]"));
  assert.ok(prompt.includes("[USER'S UNREAD GMAIL SNAPSHOT]"));
  assert.ok(prompt.includes('Contract deadline today'));
  assert.equal(isWithinQuietHours('23:00', '07:00', new Date('2026-12-09T03:30:00.000Z'), 'America/Guyana'), true); // 23:30 in Guyana
  assert.equal(isWithinQuietHours('23:00', '07:00', new Date('2026-12-09T16:30:00.000Z'), 'America/Guyana'), false); // 12:30 PM in Guyana
});

test('normalizeConversationContents strips empty parts, drops empty turns, and merges consecutive same-role turns', () => {
  const normalized = normalizeConversationContents([
    { role: 'user', parts: [{ text: '' }, { text: '   ' }] },
    { role: 'model', parts: [{ text: '[VOICE_NOTE]' }] },
    { role: 'user', parts: [{ text: 'Hello' }] },
    { role: 'user', parts: [{ text: 'How are you?' }] },
    { role: 'model', parts: [{ text: 'I am doing great' }] },
  ]);

  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].role, 'user');
  assert.equal(normalized[0].parts[0].text, 'Hello');
  assert.equal(normalized[0].parts[1].text, 'How are you?'); // merged consecutive user turns
  assert.equal(normalized[1].role, 'model');
  assert.equal(normalized[1].parts[0].text, 'I am doing great');
});

test('formatLorebooksAndDiaryCount calculates combined total and badge breakdown correctly', () => {
  // Test case requested: 0 lorebooks and 3 daily diaries -> total 3, "0 Lorebooks · 3 Diaries"
  const res0 = formatLorebooksAndDiaryCount(0, 3);
  assert.equal(res0.total, 3);
  assert.equal(res0.breakdown, '0 Lorebooks · 3 Diaries');

  const res1 = formatLorebooksAndDiaryCount(2, 3);
  assert.equal(res1.total, 5);
  assert.equal(res1.breakdown, '2 Lorebooks · 3 Diaries');

  const res2 = formatLorebooksAndDiaryCount(0, 1);
  assert.equal(res2.total, 1);
  assert.equal(res2.breakdown, '0 Lorebooks · 1 Diary');

  const res3 = formatLorebooksAndDiaryCount(1, 0);
  assert.equal(res3.total, 1);
  assert.equal(res3.breakdown, '1 Lorebook · 0 Diaries');

  const res4 = formatLorebooksAndDiaryCount(1, 1);
  assert.equal(res4.total, 2);
  assert.equal(res4.breakdown, '1 Lorebook · 1 Diary');
});

test('extractLorebookKeywords filters out common stopwords and returns specific keywords or bigrams', () => {
  const kws = extractLorebookKeywords('The quick brown fox jumps over the lazy dog and the audio tape machine', 3, 5);
  assert.ok(kws.length >= 3);
  assert.equal(kws.includes('the'), false);
  assert.equal(kws.includes('and'), false);
});

test('isProtectedIdentityAnchor protects core beliefs, user identity, and family references', () => {
  assert.equal(isProtectedIdentityAnchor('User Zack is a software designer', 'Zack'), true);
  assert.equal(isProtectedIdentityAnchor('My mother lives near the coast'), true);
  assert.equal(isProtectedIdentityAnchor('Core belief: honesty matters'), true);
  assert.equal(isProtectedIdentityAnchor('Bought a coffee grinder at the thrift store'), false);
});

test('graduateMemoriesToLorebook graduates old memories, archives them, prunes mind map leaf facts while preserving core anchors and pinned memories', () => {
  const oldTime = Date.now() - 10 * 24 * 3600000; // 10 days ago (> 7 days)
  const memories: MemoryItem[] = [
    {
      id: 'm-pinned',
      soulId: sampleSoul.id,
      summary: 'Loves analog synthesizers and dark roast coffee.',
      category: 'preference',
      tier: 'long',
      importance: 3,
      pinned: true,
      createdAt: oldTime,
    },
    {
      id: 'm-old-1',
      soulId: sampleSoul.id,
      summary: 'Replaced the north studio window latch in October.',
      category: 'episode',
      tier: 'long',
      importance: 2,
      pinned: false,
      createdAt: oldTime,
    },
    {
      id: 'm-recent',
      soulId: sampleSoul.id,
      summary: 'Working on a new project today.',
      category: 'episode',
      tier: 'medium',
      importance: 1,
      pinned: false,
      createdAt: Date.now() - 3600000, // 1 hour ago (< 7 days)
    },
  ];

  const soulWithMindMap: Soul = {
    ...sampleSoul,
    mindMap: {
      ...sampleSoul.mindMap,
      learnedFacts: [
        'Replaced the north studio window latch in October.', // should be pruned & graduated
        'User Zack values authentic conversations.', // protected identity anchor
        'Loves analog synthesizers and dark roast coffee.', // matches pinned memory
      ],
    },
  };

  const result = graduateMemoriesToLorebook(memories, soulWithMindMap, {
    userName: 'Zack',
    now: Date.now(),
  });

  assert.deepEqual(result.graduatedMemoryIds, ['m-old-1']);
  assert.equal(result.newJournals.length, 1);
  assert.equal(result.newJournals[0].content.includes('Replaced the north studio window latch'), true);

  const archivedMem = result.updatedMemories.find((m) => m.id === 'm-old-1');
  assert.equal(archivedMem?.tier, 'archived_lorebook');

  const recentMem = result.updatedMemories.find((m) => m.id === 'm-recent');
  assert.equal(recentMem?.tier, 'medium'); // un-graduated because too recent

  // Verify mind map pruned non-core leaf facts while preserving protected anchors & pinned matching facts
  assert.equal(result.updatedMindMap.learnedFacts.length, 2);
  assert.ok(result.updatedMindMap.learnedFacts.some((f) => f.includes('Zack values')));
  assert.ok(result.updatedMindMap.learnedFacts.some((f) => f.includes('analog synthesizers')));
  assert.equal(result.prunedMindMapFactsCount, 1);

  // Verify archived_lorebook memories are excluded from retrieveRelevantMemories
  const retrieved = retrieveRelevantMemories(result.updatedMemories, sampleSoul.id, 'window latch');
  assert.equal(retrieved.some((m) => m.id === 'm-old-1'), false);
});

test('graduateMemoriesToLorebook supports targeted per-item graduation and strictly preserves core beliefs and family anchors', () => {
  const targetMem: MemoryItem = {
    id: 'm-target-custom',
    soulId: sampleSoul.id,
    summary: 'Visited the Kyoto botanical gardens during the cherry blossom season.',
    category: 'episode',
    tier: 'long',
    importance: 2,
    pinned: false,
    createdAt: Date.now() - 3600000, // 1 hour ago (manual per-item trigger)
  };

  const soulWithCore: Soul = {
    ...sampleSoul,
    mindMap: {
      ...sampleSoul.mindMap,
      coreBeliefs: [
        'Curiosity over certainty.',
        'Never compromise artistic integrity.',
      ],
      learnedFacts: [
        'Sister lives in Seattle and studies architecture.', // family relationship anchor
        'User Zack is a software designer.', // user identity anchor
        'Visited the Kyoto botanical gardens during the cherry blossom season.', // target to prune
      ],
    },
  };

  const res = graduateMemoriesToLorebook([targetMem], soulWithCore, {
    targetMemoryIds: ['m-target-custom'],
    userName: 'Zack',
  });

  assert.deepEqual(res.graduatedMemoryIds, ['m-target-custom']);
  assert.equal(res.newJournals.length, 1);
  assert.ok(res.newJournals[0].keywords.length >= 3);
  assert.equal(res.newJournals[0].keywords.includes('the'), false);
  assert.equal(res.updatedMemories[0].tier, 'archived_lorebook');

  // Verify Core Beliefs are strictly preserved
  assert.deepEqual(res.updatedMindMap.coreBeliefs, [
    'Curiosity over certainty.',
    'Never compromise artistic integrity.',
  ]);

  // Verify family and user identity anchors are preserved while targeted fact was pruned
  assert.equal(res.updatedMindMap.learnedFacts.length, 2);
  assert.ok(res.updatedMindMap.learnedFacts.some((f) => f.includes('Sister lives in Seattle')));
  assert.ok(res.updatedMindMap.learnedFacts.some((f) => f.includes('User Zack')));
  assert.equal(res.prunedMindMapFactsCount, 1);
});

test('graduated Lorebook entries trigger via matchJournalEntries while archived memories are excluded from buildSoulSystemInstruction', () => {
  const graduatedMemory: MemoryItem = {
    id: 'm-grad-1',
    soulId: sampleSoul.id,
    summary: 'Built a custom wooden mechanical keyboard with Lubed Holy Panda switches.',
    category: 'fact',
    tier: 'archived_lorebook',
    importance: 3,
    pinned: false,
    createdAt: Date.now() - 20 * 24 * 3600000,
  };

  const activeMemory: MemoryItem = {
    id: 'm-active-1',
    soulId: sampleSoul.id,
    summary: 'Prefers tea over energy drinks in the afternoon.',
    category: 'preference',
    tier: 'long',
    importance: 2,
    pinned: false,
    createdAt: Date.now() - 3600000,
  };

  const graduatedLoreJournal: JournalEntry = {
    id: 'jour-keyboard',
    soulId: sampleSoul.id,
    title: 'Lore: Mechanical Keyboard',
    keywords: ['keyboard', 'switches', 'mechanical'],
    content: 'Built a custom wooden mechanical keyboard with Lubed Holy Panda switches.',
    pinnedAlways: false,
    createdAt: Date.now(),
  };

  // 1. Verify archived memory is EXCLUDED from always-on system instruction
  const instruction = buildSoulSystemInstruction({
    soul: sampleSoul,
    persona: samplePersona,
    settings: sampleSettings,
    calendarEvents: [],
    relevantMemories: [graduatedMemory, activeMemory],
    activeJournals: [],
  });

  assert.equal(instruction.includes('Built a custom wooden mechanical keyboard'), false);
  assert.ok(instruction.includes('Prefers tea over energy drinks'));

  // 2. Verify keyword trigger matches in chat text
  const userChatTurn = 'I finally cleaned my mechanical keyboard desk setup!';
  const triggered = matchJournalEntries([graduatedLoreJournal], userChatTurn, sampleSoul.id);
  assert.equal(triggered.length, 1);
  assert.equal(triggered[0].id, 'jour-keyboard');
  assert.ok(triggered[0].content.includes('Lubed Holy Panda switches'));
});


