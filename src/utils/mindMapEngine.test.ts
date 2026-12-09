import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyMindMap,
  formatMindMapPromptBlock,
  mergeCumulativeMindMap,
  normalizeMindMap,
} from './mindMapEngine';

test('normalizeMindMap converts legacy 3-field mind map into 6 structured layers', () => {
  const migrated = normalizeMindMap(
    {
      currentMood: 'Warm & inquisitive',
      currentGoal: 'Check on studio mix',
      dynamicWithUser: 'Trusted creative confidant',
      lastUpdatedAt: 12345,
    },
    99999
  );
  assert.equal(migrated.emotionalTrajectory, 'Warm & inquisitive');
  assert.deepEqual(migrated.activeGoals, ['Check on studio mix']);
  assert.equal(migrated.relationshipDynamic, 'Trusted creative confidant');
  assert.deepEqual(migrated.coreBeliefs, []);
  assert.deepEqual(migrated.openThreads, []);
  assert.deepEqual(migrated.learnedFacts, []);
  assert.equal(migrated.lastUpdatedAt, 12345);
});

test('mergeCumulativeMindMap appends and deepens without wiping existing entries', () => {
  const initial = mergeCumulativeMindMap(
    createEmptyMindMap(1000),
    {
      coreBeliefs: ['Honesty matters more than politeness'],
      emotionalTrajectory: 'Calm and curious',
      activeGoals: ['Finish mixing track 4'],
      relationshipDynamic: 'Playful best friends',
      openThreads: ['User has a Friday interview'],
      learnedFacts: ['User drinks oat cortados'],
      evolutionSummary: 'First catch-up established baseline',
    },
    2000
  );

  const evolved = mergeCumulativeMindMap(
    initial,
    {
      coreBeliefs: ['Honesty matters more than politeness', 'Music helps process stress'],
      emotionalTrajectory: 'Encouraging and protective',
      activeGoals: ['Prep interview questions'],
      resolvedGoals: ['Finish mixing track 4'],
      openThreads: ['Plan celebratory dinner'],
      resolvedThreads: ['User has a Friday interview'],
      learnedFacts: ['User prefers walking before big meetings'],
    },
    3000
  );

  assert.deepEqual(evolved.coreBeliefs, [
    'Honesty matters more than politeness',
    'Music helps process stress',
  ]);
  assert.equal(evolved.emotionalTrajectory, 'Encouraging and protective');
  assert.deepEqual(evolved.activeGoals, ['Prep interview questions']);
  assert.equal(evolved.relationshipDynamic, 'Playful best friends'); // preserved when omitted!
  assert.deepEqual(evolved.openThreads, ['Plan celebratory dinner']);
  assert.deepEqual(evolved.learnedFacts, [
    'User drinks oat cortados',
    'User prefers walking before big meetings',
  ]);
  assert.equal(evolved.evolutionLog.length, 2);
  assert.equal(evolved.evolutionLog[0].timestamp, 3000);
  assert.ok(formatMindMapPromptBlock(evolved).includes('Music helps process stress'));
});

test('mergeCumulativeMindMap prunes completed goals and resolved threads with resilient phrasing matches', () => {
  const initial = mergeCumulativeMindMap(
    createEmptyMindMap(1000),
    {
      activeGoals: ['Finish the ceiling repair upstairs', 'Launch client portfolio site'],
      openThreads: ['Waiting on portrait upload for Maya', 'Send the June invoice'],
    },
    2000
  );

  const pruned = mergeCumulativeMindMap(
    initial,
    {
      resolvedGoals: ['ceiling repair', 'client portfolio site'],
      resolvedThreads: ['portrait upload', 'June invoice'],
      evolutionSummary: 'Cleared finished ceiling repair, portrait setup, invoice, and site launch.',
    },
    3000
  );

  assert.deepEqual(pruned.activeGoals, []);
  assert.deepEqual(pruned.openThreads, []);
  assert.ok(pruned.evolutionLog[0].summary.includes('Cleared finished ceiling repair'));
});
