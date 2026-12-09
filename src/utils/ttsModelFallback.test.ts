import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VOICE_NOTE_FALLBACK_TTS_MODEL,
  VOICE_NOTE_PRIMARY_TTS_MODEL,
  executeLockedVoiceTtsWithFallback,
  isFatalAuthError,
  isRateLimitOrQuotaError,
} from './ttsModelFallback';

test('executeLockedVoiceTtsWithFallback uses primary gemini-3.8-flash-lite-tts with locked voice', async () => {
  const calls: Array<{ model: string; voiceName: string; speechStyle?: string }> = [];

  const result = await executeLockedVoiceTtsWithFallback(
    {
      voiceName: 'Aoede',
      speechStyle: 'Warm, relaxed late-night voice note',
      spokenText: 'Hey, thinking of you.',
    },
    async (args) => {
      calls.push({
        model: args.model,
        voiceName: args.voiceName,
        speechStyle: args.speechStyle,
      });
      return { audioBase64: 'UklGRg==' };
    },
    (res) => Boolean(res.audioBase64)
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, VOICE_NOTE_PRIMARY_TTS_MODEL);
  assert.equal(calls[0].voiceName, 'Aoede');
  assert.equal(calls[0].speechStyle, 'Warm, relaxed late-night voice note');
  assert.equal(result.modelUsed, 'gemini-3.8-flash-lite-tts');
  assert.equal(result.voiceName, 'Aoede');
});

test('executeLockedVoiceTtsWithFallback automatically falls back on 429 RESOURCE_EXHAUSTED with identical locked voice', async () => {
  const calls: Array<{ model: string; voiceName: string; speechStyle?: string }> = [];

  const result = await executeLockedVoiceTtsWithFallback(
    {
      voiceName: 'Aoede',
      speechStyle: 'Close-mic intimate cadence',
      spokenText: 'Just wanted to leave you a quick note.',
    },
    async (args) => {
      calls.push({
        model: args.model,
        voiceName: args.voiceName,
        speechStyle: args.speechStyle,
      });
      if (args.model === VOICE_NOTE_PRIMARY_TTS_MODEL) {
        const err = new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for gemini-3.8-flash-lite-tts');
        (err as { status?: number }).status = 429;
        throw err;
      }
      return { audioBase64: 'UklGRg==' };
    },
    (res) => Boolean(res.audioBase64)
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, 'gemini-3.8-flash-lite-tts');
  assert.equal(calls[1].model, 'gemini-3.8-flash-tts');
  assert.equal(calls[1].voiceName, calls[0].voiceName);
  assert.equal(calls[1].speechStyle, calls[0].speechStyle);
  assert.equal(result.modelUsed, 'gemini-3.8-flash-tts');
  assert.equal(result.voiceName, 'Aoede');
});

test('executeLockedVoiceTtsWithFallback fails fast on 403/auth error without fallback', async () => {
  const calls: string[] = [];

  await assert.rejects(
    () =>
      executeLockedVoiceTtsWithFallback(
        { voiceName: 'Kore', spokenText: 'Hello' },
        async (args) => {
          calls.push(args.model);
          throw new Error('403 PERMISSION_DENIED: invalid API key');
        },
        (res: { audioBase64?: string }) => Boolean(res.audioBase64)
      ),
    /PERMISSION_DENIED/
  );

  assert.deepEqual(calls, ['gemini-3.8-flash-lite-tts']);
});

test('error classifiers distinguish rate limits from fatal auth errors', () => {
  assert.equal(isRateLimitOrQuotaError({ status: 429, message: 'Too many requests' }), true);
  assert.equal(isRateLimitOrQuotaError(new Error('RESOURCE_EXHAUSTED')), true);
  assert.equal(isRateLimitOrQuotaError(new Error('403 PERMISSION_DENIED')), false);

  assert.equal(isFatalAuthError(new Error('API_KEY_INVALID')), true);
  assert.equal(isFatalAuthError(new Error('429 RESOURCE_EXHAUSTED')), false);
});
