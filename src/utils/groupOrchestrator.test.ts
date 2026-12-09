import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canSoulSpeakAutonomously,
  countAutonomousTurnsSinceUser,
  extractMentionedSoulIds,
  getEligibleAutonomousSouls,
  pickNextRoundRobinSoul,
  resolveDirectTargetSouls,
} from './groupOrchestrator';
import { SOUL_STARTER_TEMPLATES, buildSoulFromTemplate } from '../data/starterTemplates';
import type { ChatMessage, GroupRoom, Soul } from '../types/soul';

const makeSoul = (id: string, name: string): Soul => ({
  ...buildSoulFromTemplate(SOUL_STARTER_TEMPLATES[0]),
  id,
  name,
  createdAt: 1,
  updatedAt: 1,
});

const nova = makeSoul('s-nova', 'Nova');
const kai = makeSoul('s-kai', 'Kai Mercer');
const mira = makeSoul('s-mira', 'Mira');

const msg = (
  id: string,
  role: 'user' | 'soul',
  text: string,
  speakerSoulId?: string
): ChatMessage => ({
  id,
  role,
  speakerSoulId,
  variants: [text],
  activeVariantIndex: 0,
  createdAt: 1,
});

test('extractMentionedSoulIds matches multi-word and single-word @mentions accurately', () => {
  const ids = extractMentionedSoulIds('Hey @Kai Mercer and @nova, thoughts on dinner? test@mira.com', [
    nova,
    kai,
    mira,
  ]);
  assert.deepEqual(ids, ['s-kai', 's-nova']);
});

test('3-message consecutive autonomous turn cap blocks a Soul at 3 replies until user speaks', () => {
  const messages: ChatMessage[] = [
    msg('1', 'user', 'Anyone free tonight?'),
    msg('2', 'soul', 'I might be!', 's-nova'),
    msg('3', 'soul', 'Same here', 's-kai'),
    msg('4', 'soul', 'Where are we thinking?', 's-nova'),
    msg('5', 'soul', 'Tacos downtown?', 's-nova'),
  ];

  assert.equal(countAutonomousTurnsSinceUser(messages, 's-nova'), 3);
  assert.equal(countAutonomousTurnsSinceUser(messages, 's-kai'), 1);
  assert.equal(canSoulSpeakAutonomously(messages, 's-nova'), false);
  assert.equal(canSoulSpeakAutonomously(messages, 's-kai'), true);

  // New user interaction resets counts
  const afterUser = [...messages, msg('6', 'user', 'Tacos sounds great!')];
  assert.equal(countAutonomousTurnsSinceUser(afterUser, 's-nova'), 0);
  assert.equal(canSoulSpeakAutonomously(afterUser, 's-nova'), true);
});

test('resolveDirectTargetSouls honors @mentions, quoted replies, and focusSoulId', () => {
  const room: GroupRoom = {
    id: 'g1',
    title: 'Weekend',
    soulIds: ['s-nova', 's-kai', 's-mira'],
    backstory: '',
    directive: '',
    scenario: '',
    turnMode: 'auto',
    focusSoulId: 's-mira',
    messages: [msg('m1', 'soul', 'I brought film cameras', 's-kai')],
    updatedAt: 1,
  };

  // Explicit @mention wins
  assert.deepEqual(
    resolveDirectTargetSouls({
      text: '@Nova what time?',
      room,
      members: [nova, kai, mira],
    }).map((s) => s.id),
    ['s-nova']
  );

  // Quoted reply selects the quoted Soul
  assert.deepEqual(
    resolveDirectTargetSouls({
      text: 'Which lens did you bring?',
      replyToId: 'm1',
      room,
      members: [nova, kai, mira],
    }).map((s) => s.id),
    ['s-kai']
  );

  // Fallback to focusSoulId when no @mention or quote
  assert.deepEqual(
    resolveDirectTargetSouls({
      text: 'Hello?',
      room,
      members: [nova, kai, mira],
    }).map((s) => s.id),
    ['s-mira']
  );

  const eligible = getEligibleAutonomousSouls(room, [nova, kai, mira]);
  assert.equal(eligible.length, 3);
  assert.equal(pickNextRoundRobinSoul(room.messages, eligible)?.id, 's-mira');
});
