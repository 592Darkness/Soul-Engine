import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVoiceNotePromptDirective,
  computeWavDurationSecFromBase64,
  createLeadingTimestampStreamSanitizer,
  extractVoiceNoteDirective,
  getVoiceNoteFrequencyProbability,
  isExplicitVoiceNoteRequest,
  normalizeVoiceNoteFrequency,
  stripLeadingTimestampBracket,
  stripStreamingVoiceNoteMarker,
  stripVoiceNoteTags,
} from './voiceNoteTriggers';

test('normalizeVoiceNoteFrequency validates presets and defaults safely', () => {
  assert.equal(normalizeVoiceNoteFrequency('off'), 'off');
  assert.equal(normalizeVoiceNoteFrequency('RARE'), 'rare');
  assert.equal(normalizeVoiceNoteFrequency('occasional'), 'occasional');
  assert.equal(normalizeVoiceNoteFrequency(' frequent '), 'frequent');
  assert.equal(normalizeVoiceNoteFrequency('invalid'), 'occasional');
  assert.equal(normalizeVoiceNoteFrequency(undefined, 'rare'), 'rare');
});

test('getVoiceNoteFrequencyProbability returns calibrated cadence rates', () => {
  assert.equal(getVoiceNoteFrequencyProbability('off'), 0);
  assert.equal(getVoiceNoteFrequencyProbability('rare'), 0.1);
  assert.equal(getVoiceNoteFrequencyProbability('occasional'), 0.25);
  assert.equal(getVoiceNoteFrequencyProbability('frequent'), 0.45);
});

test('isExplicitVoiceNoteRequest matches natural user voice-note requests and avoids false positives', () => {
  assert.equal(isExplicitVoiceNoteRequest('hey can you send me a voice note?'), true);
  assert.equal(isExplicitVoiceNoteRequest('I wanna hear your voice right now'), true);
  assert.equal(isExplicitVoiceNoteRequest('say that in a voice note please'), true);
  assert.equal(isExplicitVoiceNoteRequest('drop a quick voice message for me'), true);
  assert.equal(isExplicitVoiceNoteRequest('leave me a vn'), true);
  assert.equal(isExplicitVoiceNoteRequest('vn please'), true);
  assert.equal(isExplicitVoiceNoteRequest('vn?'), true);

  assert.equal(isExplicitVoiceNoteRequest('hello how was your morning?'), false);
  assert.equal(isExplicitVoiceNoteRequest('even so I stayed up until seven'), false);
  assert.equal(isExplicitVoiceNoteRequest('let me vent for a second'), false);
  assert.equal(isExplicitVoiceNoteRequest('   '), false);
});

test('buildVoiceNotePromptDirective handles explicit, autonomous, off, and group-chat cases', () => {
  const explicit = buildVoiceNotePromptDirective({
    allowVoiceNotes: false,
    frequency: 'off',
    explicitRequest: true,
    isGroupChat: false,
  });
  assert.match(explicit, /Explicit User Request/);
  assert.match(explicit, /\[VOICE_NOTE\]/);

  const occasional = buildVoiceNotePromptDirective({
    allowVoiceNotes: true,
    frequency: 'occasional',
    explicitRequest: false,
    isGroupChat: false,
  });
  assert.match(occasional, /25%/);
  assert.match(occasional, /\[VOICE_NOTE\]/);

  const frequent = buildVoiceNotePromptDirective({
    allowVoiceNotes: true,
    frequency: 'frequent',
    explicitRequest: false,
    isGroupChat: false,
  });
  assert.match(frequent, /45%/);

  assert.equal(
    buildVoiceNotePromptDirective({
      allowVoiceNotes: true,
      frequency: 'off',
      explicitRequest: false,
      isGroupChat: false,
    }),
    ''
  );
  assert.equal(
    buildVoiceNotePromptDirective({
      allowVoiceNotes: false,
      frequency: 'frequent',
      explicitRequest: false,
      isGroupChat: false,
    }),
    ''
  );
  assert.equal(
    buildVoiceNotePromptDirective({
      allowVoiceNotes: true,
      frequency: 'frequent',
      explicitRequest: true,
      isGroupChat: true,
    }),
    ''
  );
});

test('extractVoiceNoteDirective, stripVoiceNoteTags & stripStreamingVoiceNoteMarker cleanly strip markers and partial tails', () => {
  const parsed = extractVoiceNoteDirective('Hey, just wanted to check in on you. [VOICE_NOTE]');
  assert.equal(parsed.isVoiceNote, true);
  assert.equal(parsed.cleanText, 'Hey, just wanted to check in on you.');

  const lowercaseParsed = extractVoiceNoteDirective('Miss you [voice_note]\n');
  assert.equal(lowercaseParsed.isVoiceNote, true);
  assert.equal(lowercaseParsed.cleanText, 'Miss you');

  const multiLineParsed = extractVoiceNoteDirective('First line [VOICE_NOTE]\nSecond line   [voice_note]   ');
  assert.equal(multiLineParsed.isVoiceNote, true);
  assert.equal(multiLineParsed.cleanText, 'First line\nSecond line');

  assert.equal(stripVoiceNoteTags('Historical message [VOICE_NOTE]  '), 'Historical message');
  assert.equal(stripVoiceNoteTags('[voice_note]'), '');
  assert.equal(stripVoiceNoteTags('Keep [bracketed] intact [Voice_Note] '), 'Keep [bracketed] intact');

  const regular = extractVoiceNoteDirective('Just a regular text message.');
  assert.equal(regular.isVoiceNote, false);
  assert.equal(regular.cleanText, 'Just a regular text message.');

  assert.equal(stripStreamingVoiceNoteMarker('Goodnight! [VOICE_NO'), 'Goodnight!');
  assert.equal(stripStreamingVoiceNoteMarker('Goodnight! [VOICE_NOTE]'), 'Goodnight!');
  assert.equal(stripStreamingVoiceNoteMarker('Hello [VOICE_NOTE] world'), 'Hello world');
  assert.equal(stripStreamingVoiceNoteMarker('Keep [bracketed] text intact'), 'Keep [bracketed] text intact');
});

test('computeWavDurationSecFromBase64 calculates PCM WAV length accurately', () => {
  // 24000 Hz * 2 bytes/sample = 48000 PCM bytes/sec -> 48000 PCM bytes + 44 header = 48044 bytes
  const oneSecondWav = Buffer.alloc(48044, 0).toString('base64');
  assert.equal(computeWavDurationSecFromBase64(oneSecondWav, 24000), 1);
  assert.equal(computeWavDurationSecFromBase64(''), 0);
});

test('stripLeadingTimestampBracket removes echoed leading [HH:MM AM/PM] prefixes without touching normal brackets', () => {
  assert.equal(stripLeadingTimestampBracket('[3:24 PM] Hey there!'), 'Hey there!');
  assert.equal(stripLeadingTimestampBracket('[09:05 pm]Hey there!'), 'Hey there!');
  assert.equal(stripLeadingTimestampBracket('[23:59] Still awake?'), 'Still awake?');
  assert.equal(stripLeadingTimestampBracket('[23:59:12] Still awake?'), 'Still awake?');
  assert.equal(stripLeadingTimestampBracket('  [9:05 AM]  [9:06 AM] Sorry'), 'Sorry');
  assert.equal(stripLeadingTimestampBracket('[VOICE_NOTE]'), '[VOICE_NOTE]');
  assert.equal(stripLeadingTimestampBracket('Meet me at [10:00 AM] sharp'), 'Meet me at [10:00 AM] sharp');
});

test('createLeadingTimestampStreamSanitizer strips chunked timestamp prefixes cleanly and leaves normal text unbuffered', () => {
  const echoed = createLeadingTimestampStreamSanitizer();
  const emitted: string[] = [];
  for (const delta of ['[', '3:24', ' PM]', ' ', 'Hey', ' friend!']) {
    const out = echoed.push(delta);
    if (out) emitted.push(out);
  }
  const tail = echoed.flush();
  if (tail) emitted.push(tail);
  assert.equal(emitted.join(''), 'Hey friend!');

  const immediate = createLeadingTimestampStreamSanitizer();
  assert.equal(immediate.push('Hey'), 'Hey');
  assert.equal(immediate.push(' [10:00 AM]'), ' [10:00 AM]');
  assert.equal(immediate.flush(), '');

  const bracket = createLeadingTimestampStreamSanitizer();
  assert.equal(bracket.push('['), '');
  assert.equal(bracket.push('VOICE_NOTE] hi'), '[VOICE_NOTE] hi');
  assert.equal(bracket.flush(), '');
});
