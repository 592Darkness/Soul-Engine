import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MIND_MAP_ANCHORS_PER_LAYER,
  MAX_MIND_MAP_WORDS_PER_ANCHOR,
  compressMindMapState,
  condenseMindMapAnchor,
  createEmptyMindMap,
  formatMindMapPromptBlock,
  mergeCumulativeMindMap,
  mergeCumulativeMindMapWithOverflow,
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

test('condenseMindMapAnchor trims verbose academic essays into <= 22 words of concrete phrasing', () => {
  const bloated =
    'It has been observed that the user demonstrates a strong preference to organize morning work sessions around quiet coffee shop corners before tackling complex architectural refactoring tasks across multiple repositories every Tuesday.';
  const condensed = condenseMindMapAnchor(bloated, MAX_MIND_MAP_WORDS_PER_ANCHOR);
  assert.ok(condensed.split(/\s+/).length <= MAX_MIND_MAP_WORDS_PER_ANCHOR);
  assert.equal(/it has been observed that/i.test(condensed), false);
});

test('Mind Map enforces <= 5 concise anchors per layer, strictly preserves core identity & family anchors, and graduates overflow to Lorebook', () => {
  const bloatedInput = {
    ...createEmptyMindMap(1000),
    coreBeliefs: [
      'Honesty beats polite avoidance',
      'Protect quiet creative mornings',
      'Family comes before work deadlines',
      'Small daily rituals sustain resilience',
      'Stay curious when plans change',
    ],
    activeGoals: [
      'Ship audio plugin beta',
      'Clean studio cables',
      'Plan sister birthday dinner in Seattle',
      'Organize analog synth patches',
      'Replace bike brake pads',
      'Audit backup drives',
      'Read two design essays',
    ],
    learnedFacts: [
      'User Zack is an industrial designer in Georgetown',
      'Mother lives near the botanical gardens',
      'Collects vintage fountain pens with fine nibs',
      'Built a cedar bookshelf for the sunroom',
      'Rides a dark green gravel bike on weekends',
      'Bakes sourdough focaccia every Sunday afternoon',
      'Prefers warm 2700K desk lamps after dusk',
    ],
  };

  const compressed = compressMindMapState(bloatedInput, {
    soulId: 'soul-aria',
    userName: 'Zack',
    now: 5000,
  });

  assert.ok(compressed.mindMap.coreBeliefs.length <= MAX_MIND_MAP_ANCHORS_PER_LAYER);
  assert.ok(compressed.mindMap.activeGoals.length <= MAX_MIND_MAP_ANCHORS_PER_LAYER);
  assert.ok(compressed.mindMap.learnedFacts.length <= MAX_MIND_MAP_ANCHORS_PER_LAYER);

  // Strictly preserves Core Beliefs, user identity ("User Zack"), and family anchors ("Mother", "sister")
  assert.equal(compressed.mindMap.coreBeliefs.length, 5);
  assert.ok(compressed.mindMap.learnedFacts.some((f) => f.includes('User Zack')));
  assert.ok(compressed.mindMap.learnedFacts.some((f) => f.includes('Mother lives')));
  assert.ok(compressed.mindMap.activeGoals.some((g) => g.includes('sister birthday dinner')));

  // Every surviving anchor stays within <= 22 words
  for (const list of [
    compressed.mindMap.coreBeliefs,
    compressed.mindMap.activeGoals,
    compressed.mindMap.openThreads,
    compressed.mindMap.learnedFacts,
  ]) {
    for (const anchor of list) {
      assert.ok(anchor.split(/\s+/).length <= MAX_MIND_MAP_WORDS_PER_ANCHOR);
    }
  }

  // Overflow non-core bullets graduate into keyword-indexed Lorebook journals instead of silent data loss
  assert.ok(compressed.graduatedCount > 0);
  assert.ok(compressed.overflowJournals.length >= 2);
  assert.ok(
    compressed.overflowJournals.some(
      (j) => j.content.includes('vintage fountain pens') && j.keywords.length >= 3
    )
  );

  // Also test mergeCumulativeMindMapWithOverflow adding another goal caps at <= 5 and emits overflow journal
  const mergedOverflow = mergeCumulativeMindMapWithOverflow(
    compressed.mindMap,
    { activeGoals: ['Record acoustic demo with Aria'] },
    { soulId: 'soul-aria', userName: 'Zack', now: 6000 }
  );
  assert.equal(mergedOverflow.mindMap.activeGoals.length, MAX_MIND_MAP_ANCHORS_PER_LAYER);
  assert.ok(
    mergedOverflow.mindMap.activeGoals.some((g) => g.includes('sister birthday dinner'))
  );
  assert.ok(mergedOverflow.graduatedCount >= 1);
});

