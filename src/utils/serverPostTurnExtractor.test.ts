import test from 'node:test';
import assert from 'node:assert/strict';
import type { GoogleGenAI } from '@google/genai';
import {
  getOrRunTurnExtraction,
  normalizePostTurnExtractionResult,
  parseLooseJsonObject,
} from './serverPostTurnExtractor';

test('parseLooseJsonObject parses plain and markdown-wrapped JSON objects', () => {
  assert.deepEqual(parseLooseJsonObject('{"newGoals":["Run 5k"]}'), {
    newGoals: ['Run 5k'],
  });
  assert.deepEqual(
    parseLooseJsonObject('```json\n{"sharedNotesChanged":true,"updatedSharedNotes":"Call Bob"}\n```'),
    {
      sharedNotesChanged: true,
      updatedSharedNotes: 'Call Bob',
    }
  );
  assert.deepEqual(parseLooseJsonObject('   '), {});
});

test('normalizePostTurnExtractionResult sanitizes bounds, duplicates, and types', () => {
  const normalized = normalizePostTurnExtractionResult({
    newMemories: [
      { summary: 'User adopted a dog', category: 'episode', tier: 'long', importance: 3 },
      { summary: '  ', category: 'fact', tier: 'medium', importance: 2 },
      { summary: 'Prefers dark roast', category: 'invalid' as unknown, tier: 'weird' as unknown, importance: 99 },
    ],
    newGoals: ['Finish deck', 'Finish deck', 'Ship v2'],
    newThreads: ['Wait for reply'],
    learnedFacts: ['Lives in Georgetown'],
    newCalendarEvents: [
      { title: 'Vet visit', dateTimeISO: '2026-12-12T15:00:00Z', notes: 'Bring records' },
      { title: 'Missing time', dateTimeISO: '' },
    ],
    completedGoals: ['Buy leash'],
    resolvedThreads: [],
    completedEventIds: ['ev-123'],
    sharedNotesChanged: 1,
    updatedSharedNotes: '- Buy treats',
    evolutionSummary: 'Captured vet visit and completed leash goal.',
  });

  assert.equal(normalized.newMemories.length, 2);
  assert.equal(normalized.newMemories[1].category, 'fact');
  assert.equal(normalized.newMemories[1].tier, 'medium');
  assert.equal(normalized.newMemories[1].importance, 2);
  assert.deepEqual(normalized.newGoals, ['Finish deck', 'Ship v2']);
  assert.equal(normalized.newCalendarEvents.length, 1);
  assert.equal(normalized.newCalendarEvents[0].title, 'Vet visit');
  assert.equal(normalized.sharedNotesChanged, true);
  assert.deepEqual(normalized.completedEventIds, ['ev-123']);
});

test('getOrRunTurnExtraction deduplicates concurrent and repeated extractions for the same turnKey', async () => {
  let modelCallCount = 0;
  const fakeAi = {
    models: {
      generateContent: async () => {
        modelCallCount += 1;
        return {
          text: JSON.stringify({
            newMemories: [
              {
                summary: 'Booked flight to Toronto',
                category: 'episode',
                tier: 'long',
                importance: 3,
              },
            ],
            newGoals: ['Pack luggage'],
            newThreads: [],
            learnedFacts: [],
            newCalendarEvents: [],
            completedGoals: [],
            resolvedThreads: [],
            completedEventIds: [],
            sharedNotesChanged: false,
            updatedSharedNotes: '',
            evolutionSummary: 'Added packing goal.',
          }),
        };
      },
    },
  } as unknown as GoogleGenAI;

  const turnKey = `test-user:soul-1:msg-${Date.now()}`;
  const input = {
    soulName: 'Aria',
    userName: 'Alex',
    userMessage: 'Just booked my flight to Toronto!',
    assistantReply: 'Exciting! Make sure to pack warm.',
  };

  const [first, second] = await Promise.all([
    getOrRunTurnExtraction({ turnKey, ai: fakeAi, input }),
    getOrRunTurnExtraction({ turnKey, ai: fakeAi, input }),
  ]);

  assert.equal(modelCallCount, 1);
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.deepEqual(second.result.newGoals, ['Pack luggage']);

  const third = await getOrRunTurnExtraction({ turnKey, ai: fakeAi, input });
  assert.equal(modelCallCount, 1);
  assert.equal(third.cached, true);
});

test('normalizePostTurnExtractionResult rejects ephemeral UI debug/reaction facts and condenses Mind Map bullets', () => {
  const normalized = normalizePostTurnExtractionResult({
    newMemories: [
      {
        summary: 'User clicked the refresh button after a 500 internal error',
        category: 'fact',
        tier: 'medium',
        importance: 1,
      },
      {
        summary: 'Alex just laughed',
        category: 'episode',
        tier: 'medium',
        importance: 1,
      },
      {
        summary: 'Plays cello in a community quartet every Thursday evening',
        category: 'fact',
        tier: 'long',
        importance: 3,
      },
    ],
    learnedFacts: [
      'It has been observed that the user demonstrates a strong preference for quiet evening practice sessions with acoustic instruments inside their small sunroom studio every week.',
    ],
  });

  assert.equal(normalized.newMemories.length, 1);
  assert.equal(
    normalized.newMemories[0].summary,
    'Plays cello in a community quartet every Thursday evening'
  );
  assert.ok(normalized.learnedFacts[0].split(/\s+/).length <= 22);
});

