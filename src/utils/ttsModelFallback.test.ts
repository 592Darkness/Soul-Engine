import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VOICE_NOTE_FALLBACK_TTS_MODEL,
  VOICE_NOTE_PRIMARY_TTS_MODEL,
  VOICE_NOTE_TTS_CANDIDATE_MODELS,
  buildTtsPromptParts,
  clearCachedWorkingTtsModelForTests,
  executeLockedVoiceTtsWithFallback,
  getCachedWorkingTtsModel,
  isFatalAuthError,
  isModelNotFoundOrUnsupportedError,
  isRateLimitOrQuotaError,
} from './ttsModelFallback';

test('executeLockedVoiceTtsWithFallback uses primary gemini-3.8-flash-lite-tts with locked voice', async () => {
  clearCachedWorkingTtsModelForTests();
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
  assert.equal(calls[0].model, 'gemini-3.8-flash-lite-tts');
  assert.equal(calls[0].voiceName, 'Aoede');
  assert.equal(calls[0].speechStyle, 'Warm, relaxed late-night voice note');
  assert.equal(result.modelUsed, 'gemini-3.8-flash-lite-tts');
  assert.equal(result.voiceName, 'Aoede');
  assert.equal(getCachedWorkingTtsModel(), 'gemini-3.8-flash-lite-tts');
});

test('executeLockedVoiceTtsWithFallback migrates legacy TTS and falls back on 404/NOT_FOUND & 429', async () => {
  clearCachedWorkingTtsModelForTests();
  const calls: Array<{ model: string; voiceName: string; speechStyle?: string }> = [];

  const result = await executeLockedVoiceTtsWithFallback(
    {
      voiceName: 'Aoede',
      speechStyle: 'Close-mic intimate cadence',
      spokenText: 'Just wanted to leave you a quick note.',
      preferredModel: 'gemini-2.5-flash-preview-tts',
    },
    async (args) => {
      calls.push({
        model: args.model,
        voiceName: args.voiceName,
        speechStyle: args.speechStyle,
      });
      if (args.model === 'gemini-3.8-flash-lite-tts') {
        const err = new Error(
          '404 NOT_FOUND: models/gemini-3.8-flash-lite-tts is not found for API version v1beta'
        );
        (err as { status?: number }).status = 404;
        throw err;
      }
      return { audioBase64: 'UklGRg==' };
    },
    (res) => Boolean(res.audioBase64)
  );

  assert.deepEqual(
    calls.map((c) => c.model),
    ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts']
  );
  assert.equal(result.modelUsed, 'gemini-3.8-flash-tts');
  assert.equal(getCachedWorkingTtsModel(), 'gemini-3.8-flash-tts');

  // Next call should immediately use the cached working model
  calls.length = 0;
  const cachedResult = await executeLockedVoiceTtsWithFallback(
    {
      voiceName: 'Aoede',
      spokenText: 'Follow-up voice note.',
      preferredModel: 'gemini-3.8-flash-lite-tts',
    },
    async (args) => {
      calls.push({ model: args.model, voiceName: args.voiceName, speechStyle: args.speechStyle });
      return { audioBase64: 'UklGRg==' };
    },
    (res) => Boolean(res.audioBase64)
  );
  assert.deepEqual(
    calls.map((c) => c.model),
    ['gemini-3.8-flash-tts']
  );
  assert.equal(cachedResult.modelUsed, 'gemini-3.8-flash-tts');
  clearCachedWorkingTtsModelForTests();
});

test('executeLockedVoiceTtsWithFallback fails fast on 403/auth error without fallback', async () => {
  clearCachedWorkingTtsModelForTests();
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

test('error classifiers and candidate constants handle 404/NOT_FOUND and 429 cleanly', () => {
  assert.deepEqual([...VOICE_NOTE_TTS_CANDIDATE_MODELS], [
    'gemini-3.8-flash-lite-tts',
    'gemini-3.8-flash-tts',
    'gemini-3.1-flash-tts',
    'gemini-2.5-flash-tts',
  ]);
  assert.equal(VOICE_NOTE_FALLBACK_TTS_MODEL, 'gemini-3.8-flash-tts');

  assert.equal(isRateLimitOrQuotaError({ status: 429, message: 'Too many requests' }), true);
  assert.equal(isRateLimitOrQuotaError(new Error('RESOURCE_EXHAUSTED')), true);
  assert.equal(isRateLimitOrQuotaError(new Error('403 PERMISSION_DENIED')), false);

  assert.equal(isModelNotFoundOrUnsupportedError({ status: 404, message: 'NOT_FOUND' }), true);
  assert.equal(
    isModelNotFoundOrUnsupportedError(new Error('Model is not supported for generateContent')),
    true
  );
  assert.equal(isModelNotFoundOrUnsupportedError(new Error('403 PERMISSION_DENIED')), false);

  assert.equal(isFatalAuthError(new Error('API_KEY_INVALID')), true);
  assert.equal(isFatalAuthError(new Error('429 RESOURCE_EXHAUSTED')), false);

  const parts = buildTtsPromptParts('gemini-3.8-flash-lite-tts', 'Hello there', 'Warm');
  assert.deepEqual(parts, [{ text: 'Hello there', speechMetadata: { style: 'Warm' } }]);
});
