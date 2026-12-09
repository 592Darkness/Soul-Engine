import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MIN_STREAM_TTS_SENTENCE_CHARS,
  extractCompletedSpokenSentences,
  isAbbreviationPeriod,
  sanitizeSpokenText,
  splitIntoSpokenSentences,
} from './spokenTextSanitizer';

test('isAbbreviationPeriod detects common titles and version numbers', () => {
  assert.equal(isAbbreviationPeriod('Hello Dr.'), true);
  assert.equal(isAbbreviationPeriod('Update v2.'), true);
  assert.equal(isAbbreviationPeriod('See section 3.'), true);
  assert.equal(isAbbreviationPeriod('Hello world.'), false);
  assert.equal(isAbbreviationPeriod('Done now.'), false);
});

test('extractCompletedSpokenSentences enforces 24-char minimum threshold and abbreviation safety', () => {
  assert.equal(MIN_STREAM_TTS_SENTENCE_CHARS, 24);

  // Short "Dr. " fragment (< 24 chars) and mid-token "Dr." should NOT split prematurely
  let buf = 'Dr. ';
  let res = extractCompletedSpokenSentences(buf, 0);
  assert.deepEqual(res.sentences, []);
  assert.equal(res.nextRawOffset, 0);

  // Complete first sentence >= 24 chars followed by space emits immediately
  buf = 'Dr. Patel arrived at noon. Then ';
  res = extractCompletedSpokenSentences(buf, 0);
  assert.deepEqual(res.sentences, ['Dr. Patel arrived at noon.']);
  assert.ok(res.nextRawOffset > 0);

  // Version "v2.5" has no whitespace after dot and should never split mid-version
  buf += 'he tested v2.5 on the server! Wait ';
  res = extractCompletedSpokenSentences(buf, res.nextRawOffset);
  assert.deepEqual(res.sentences, ['Then he tested v2.5 on the server!']);

  // Final flush emits remaining text cleanly
  buf += 'for the summary.';
  res = extractCompletedSpokenSentences(buf, res.nextRawOffset, { flush: true });
  assert.deepEqual(res.sentences, ['Wait for the summary.']);
  assert.equal(res.nextRawOffset, buf.length);
});

test('extractCompletedSpokenSentences holds short exclamation until combined chunk hits 24 chars', () => {
  const step1 = extractCompletedSpokenSentences('Hey! ', 0);
  assert.deepEqual(step1.sentences, []);
  assert.equal(step1.nextRawOffset, 0);

  const step2 = extractCompletedSpokenSentences('Hey! Are you free tonight? Yes', step1.nextRawOffset);
  assert.deepEqual(step2.sentences, ['Hey! Are you free tonight?']);
});

test('extractCompletedSpokenSentences defers cutting past unclosed roleplay actions or proposed actions', () => {
  const partial = 'That sounds great! Wait *smiles warm';
  const step1 = extractCompletedSpokenSentences(partial, 0);
  assert.deepEqual(step1.sentences, []);

  const closed = 'That sounds great! Wait *smiles warmly* until tomorrow. ';
  const step2 = extractCompletedSpokenSentences(closed, step1.nextRawOffset);
  assert.deepEqual(step2.sentences, ['That sounds great! Wait until tomorrow.']);
});

test('splitIntoSpokenSentences merges short fragments under 24 chars and strips markdown/emojis', () => {
  const raw = 'Hi! 😊 *waves* Running v2.5 with Dr. Patel right now. Ready?';
  const sentences = splitIntoSpokenSentences(raw);
  assert.equal(sentences.length, 1);
  assert.equal(sanitizeSpokenText(raw), 'Hi! Running v2.5 with Dr. Patel right now. Ready?');
  assert.equal(sentences[0], 'Hi! Running v2.5 with Dr. Patel right now. Ready?');
});
