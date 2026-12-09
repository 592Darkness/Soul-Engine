import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFrequencyWindowKey,
  getAutonomousVoiceNoteProbability,
  getLocalDateKeyInTimeZone,
  resolveAutonomousOutreachTextAndVoiceTrigger,
  resolveServerUserChatModel,
  resolveServerUserTimeZone,
  shouldTriggerAutonomousOutreach,
} from './autonomousHeartbeat';
import { deserializeMessageRow, deserializeSoulRow, sanitizeUserSettingsForCloud } from './supabaseSyncUtils';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState';
import { buildSoulFromTemplate, SOUL_STARTER_TEMPLATES } from '../data/starterTemplates';

test('shouldTriggerAutonomousOutreach respects enabled state, timezone quiet hours, intervals, and deduplication windows', () => {
  // 2026-12-09T19:00:00Z is 15:00 (3:00 PM) in America/Guyana (UTC-4)
  const afternoonUtc = new Date('2026-12-09T19:00:00.000Z');
  // 2026-12-09T03:30:00Z is 23:30 (11:30 PM) in America/Guyana (UTC-4)
  const lateNightUtc = new Date('2026-12-09T03:30:00.000Z');

  assert.equal(
    shouldTriggerAutonomousOutreach({
      actOnItsOwn: false,
      frequencyMinutes: 60,
      quietStart: '23:00',
      quietEnd: '07:30',
      timeZone: 'America/Guyana',
      now: afternoonUtc,
    }).reason,
    'disabled'
  );

  assert.equal(
    shouldTriggerAutonomousOutreach({
      actOnItsOwn: true,
      frequencyMinutes: 60,
      quietStart: '23:00',
      quietEnd: '07:30',
      timeZone: 'America/Guyana',
      now: lateNightUtc,
    }).reason,
    'quiet_hours'
  );

  assert.equal(
    shouldTriggerAutonomousOutreach({
      actOnItsOwn: true,
      frequencyMinutes: 60,
      quietStart: '23:00',
      quietEnd: '07:30',
      timeZone: 'America/Guyana',
      latestMessageAt: afternoonUtc.getTime() - 20 * 60_000,
      now: afternoonUtc,
    }).reason,
    'interval_not_elapsed'
  );

  const due = shouldTriggerAutonomousOutreach({
    actOnItsOwn: true,
    frequencyMinutes: 60,
    quietStart: '23:00',
    quietEnd: '07:30',
    timeZone: 'America/Guyana',
    latestMessageAt: afternoonUtc.getTime() - 75 * 60_000,
    now: afternoonUtc,
  });
  assert.equal(due.due, true);
  assert.equal(due.reason, 'due');

  const duplicateWindow = shouldTriggerAutonomousOutreach({
    actOnItsOwn: true,
    frequencyMinutes: 60,
    quietStart: '23:00',
    quietEnd: '07:30',
    timeZone: 'America/Guyana',
    latestMessageAt: afternoonUtc.getTime() - 75 * 60_000,
    lastDispatched: {
      windowBucket: computeFrequencyWindowKey(afternoonUtc.getTime(), 60),
      dispatchedAt: afternoonUtc.getTime() - 2 * 60_000,
    },
    now: afternoonUtc,
  });
  assert.equal(duplicateWindow.due, false);
  assert.equal(duplicateWindow.reason, 'already_dispatched_window');
});

test('resolveServerUserTimeZone, resolveServerUserChatModel, and sync serialization preserve timezone, model, outreachDirective, and assistant roles', () => {
  const soul = {
    ...buildSoulFromTemplate(SOUL_STARTER_TEMPLATES[0]),
    id: 'soul-test',
    name: 'Aria',
    createdAt: 1000,
    updatedAt: 1000,
  };
  soul.proactive.outreachDirective = 'Morning coffee check-in at 09:00';

  const state = {
    ...INITIAL_SOUL_ENGINE_STATE,
    souls: [soul],
    activeSoulId: soul.id,
    settings: {
      ...INITIAL_SOUL_ENGINE_STATE.settings,
      model: 'gemini-4-hydrogen' as const,
      timeZone: 'America/New_York',
    },
  };

  const payload = sanitizeUserSettingsForCloud(state);
  assert.equal(payload.timeZone, 'America/New_York');
  assert.equal(payload.chatModel, 'gemini-4-hydrogen');
  assert.equal(resolveServerUserTimeZone(payload), 'America/New_York');
  assert.equal(resolveServerUserChatModel(payload), 'gemini-4-hydrogen');
  assert.equal(resolveServerUserChatModel({ chatModel: 'invalid-model' }), 'gemini-3.1-flash-lite');

  const deserializedSoul = deserializeSoulRow({
    id: soul.id,
    name: soul.name,
    data: soul,
  });
  assert.equal(deserializedSoul?.proactive.outreachDirective, 'Morning coffee check-in at 09:00');

  const msg = deserializeMessageRow({
    id: 'msg-1',
    role: 'assistant' as 'soul',
    content: 'Hey there',
    created_at: new Date().toISOString(),
  });
  assert.equal(msg?.role, 'soul');
});

test('getAutonomousVoiceNoteProbability maps rare/occasional/frequent/off and getLocalDateKeyInTimeZone formats local YYYY-MM-DD', () => {
  assert.equal(getAutonomousVoiceNoteProbability('rare'), 0.15);
  assert.equal(getAutonomousVoiceNoteProbability('occasional'), 0.3);
  assert.equal(getAutonomousVoiceNoteProbability('frequent'), 0.45);
  assert.equal(getAutonomousVoiceNoteProbability('off'), 0);
  assert.equal(getAutonomousVoiceNoteProbability(undefined), 0);

  // 2026-12-10T02:00:00Z is still 2026-12-09 22:00 in America/Guyana (UTC-4)
  const utcEarlyMorning = new Date('2026-12-10T02:00:00.000Z');
  assert.equal(getLocalDateKeyInTimeZone(utcEarlyMorning, 'America/Guyana'), '2026-12-09');
  assert.equal(getLocalDateKeyInTimeZone(utcEarlyMorning, 'UTC'), '2026-12-10');
});

test('resolveAutonomousOutreachTextAndVoiceTrigger strips [VOICE_NOTE] and triggers TTS on tag or positive roll', () => {
  const tagged = resolveAutonomousOutreachTextAndVoiceTrigger({
    rawText: 'Hey, just checking how your afternoon is going! [VOICE_NOTE]  ',
    allowVoiceNotes: false,
    voiceNoteFrequency: 'off',
    randomRoll: 0.99,
  });
  assert.equal(tagged.hasVoiceNoteTag, true);
  assert.equal(tagged.cleanText, 'Hey, just checking how your afternoon is going!');
  assert.equal(tagged.shouldSynthesizeVoiceNote, true);

  const lowercaseTagged = resolveAutonomousOutreachTextAndVoiceTrigger({
    rawText: 'Quick voice note for you [voice_note]\n',
    allowVoiceNotes: true,
    voiceNoteFrequency: 'rare',
    randomRoll: 0.95,
  });
  assert.equal(lowercaseTagged.hasVoiceNoteTag, true);
  assert.equal(lowercaseTagged.cleanText, 'Quick voice note for you');
  assert.equal(lowercaseTagged.shouldSynthesizeVoiceNote, true);

  const rolledHit = resolveAutonomousOutreachTextAndVoiceTrigger({
    rawText: 'Thinking about our studio plan earlier.',
    allowVoiceNotes: true,
    voiceNoteFrequency: 'occasional',
    randomRoll: 0.2,
  });
  assert.equal(rolledHit.hasVoiceNoteTag, false);
  assert.equal(rolledHit.shouldSynthesizeVoiceNote, true);

  const rolledMiss = resolveAutonomousOutreachTextAndVoiceTrigger({
    rawText: 'Thinking about our studio plan earlier.',
    allowVoiceNotes: true,
    voiceNoteFrequency: 'occasional',
    randomRoll: 0.9,
  });
  assert.equal(rolledMiss.shouldSynthesizeVoiceNote, false);

  const tagOnly = resolveAutonomousOutreachTextAndVoiceTrigger({
    rawText: ' [VOICE_NOTE] ',
    allowVoiceNotes: true,
    voiceNoteFrequency: 'frequent',
    randomRoll: 0.01,
  });
  assert.equal(tagOnly.cleanText, '');
  assert.equal(tagOnly.shouldSynthesizeVoiceNote, false);
});
