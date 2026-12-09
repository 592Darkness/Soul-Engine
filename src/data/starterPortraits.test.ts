import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EYE_Y,
  DEFAULT_MOUTH_Y,
  STARTER_PORTRAITS,
  matchStarterPortraitForSoul,
  resolveSoulPortraitStage,
} from './starterPortraits';
import type { Soul } from '../types/soul';

const EXPECTED_LABELS = [
  'Obsidian Gothic',
  'Midnight Noir',
  'Warm Editorial',
  'Velvet Crimson',
  'Soft Daylight',
  'Cyber Neon',
  'Golden Hour',
  'Studio Minimal',
];

function makeSoul(overrides: Partial<Soul> = {}): Soul {
  return {
    id: 'soul-1',
    name: 'Test Soul',
    tagline: 'Thoughtful companion',
    avatarUrl: '',
    pronouns: 'they/them',
    relationship: 'Close Friend',
    category: 'Creative',
    backstory: '',
    keyMemories: '',
    responseDirective: '',
    exampleMessage: '',
    greeting: '',
    appearance: '',
    traits: [],
    interests: [],
    learnedContext: '',
    sharedNotes: '',
    authorsNote: '',
    mindMap: {
      coreBeliefs: [],
      emotionalTrajectory: 'Calm',
      activeGoals: [],
      relationshipDynamic: 'Close',
      openThreads: [],
      learnedFacts: [],
      evolutionLog: [],
      lastUpdatedAt: 0,
    },
    systemPromptOverride: '',
    dynamism: 0.7,
    voiceName: 'Kore',
    voiceStyle: 'Warm',
    voiceLanguage: 'en-US',
    avatarConfig: {
      hairColor: '#221C1A',
      skinTone: '#DFB699',
      eyeColor: '#4A3728',
      outfit: 'knit',
      accessory: 'none',
      room: 'studio',
      expression: 'neutral',
    },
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
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

test('STARTER_PORTRAITS contains 8 self-contained editorial portraits with valid coordinates', () => {
  assert.equal(STARTER_PORTRAITS.length, 8);
  assert.deepEqual(
    STARTER_PORTRAITS.map((p) => p.label),
    EXPECTED_LABELS
  );

  for (const preset of STARTER_PORTRAITS) {
    assert.ok(preset.id.length > 0);
    assert.ok(preset.vibe.length > 0);
    assert.match(preset.accentColor, /^#[0-9a-f]{6}$/i);
    assert.ok(preset.eyeY >= 0.25 && preset.eyeY <= 0.5);
    assert.ok(preset.mouthY >= 0.45 && preset.mouthY <= 0.7);
    assert.ok(
      preset.imageSrc.startsWith('data:image/svg+xml;'),
      `Expected self-contained data URI for ${preset.id}`
    );
  }
});

test('matchStarterPortraitForSoul maps Souls deterministically by category, tagline, and avatarConfig', () => {
  const cyber = matchStarterPortraitForSoul({
    category: 'Sci-Fi',
    tagline: 'Late-night cyber hacker and synth producer',
    appearance: '',
    avatarConfig: {
      hairColor: '#111',
      skinTone: '#ddd',
      eyeColor: '#0ff',
      outfit: 'hoodie',
      accessory: 'headphones',
      room: 'loft',
      expression: 'curious',
    },
  });
  assert.equal(cyber.id, 'cyber-neon');

  const gothic = matchStarterPortraitForSoul({
    category: 'Fantasy',
    tagline: 'Obsidian midnight occult archivist',
    appearance: 'Velvet collar',
    avatarConfig: {
      hairColor: '#111',
      skinTone: '#eee',
      eyeColor: '#8844aa',
      outfit: 'blazer',
      accessory: 'none',
      room: 'studio',
      expression: 'thoughtful',
    },
  });
  assert.equal(gothic.id, 'obsidian-gothic');

  const daylight = matchStarterPortraitForSoul({
    category: 'Friends',
    tagline: 'Cozy morning coffee buddy',
    appearance: 'Cream linen',
    avatarConfig: {
      hairColor: '#432',
      skinTone: '#edc',
      eyeColor: '#364',
      outfit: 'linen',
      accessory: 'none',
      room: 'conservatory',
      expression: 'happy',
    },
  });
  assert.equal(daylight.id, 'soft-daylight');
});

test('resolveSoulPortraitStage prefers custom portraitUrl/avatarUrl and preserves alignment defaults', () => {
  const starterSoul = makeSoul();
  const starterResolved = resolveSoulPortraitStage(starterSoul);
  assert.equal(starterResolved.isCustomPortrait, false);
  assert.equal(starterResolved.eyeY, DEFAULT_EYE_Y);
  assert.equal(starterResolved.mouthY, DEFAULT_MOUTH_Y);
  assert.ok(starterResolved.portraitSrc.startsWith('data:image/svg+xml;'));

  const customSoul = makeSoul({
    avatarUrl: 'https://cdn.example.com/uid/portraits/hero.webp',
    avatarConfig: {
      ...starterSoul.avatarConfig,
      portraitUrl: 'https://cdn.example.com/uid/portraits/hero.webp',
      eyeY: 0.41,
      mouthY: 0.61,
    },
  });
  const customResolved = resolveSoulPortraitStage(customSoul);
  assert.equal(customResolved.isCustomPortrait, true);
  assert.equal(
    customResolved.portraitSrc,
    'https://cdn.example.com/uid/portraits/hero.webp'
  );
  assert.equal(customResolved.eyeY, 0.41);
  assert.equal(customResolved.mouthY, 0.61);
});
