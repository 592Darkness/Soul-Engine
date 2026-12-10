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

test('executeLockedVoiceTtsWithFallback uses primary gemini-2.5-flash-preview-tts with locked voice', async () => {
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
  assert.equal(calls[0].model, 'gemini-2.5-flash-preview-tts');
  assert.equal(calls[0].voiceName, 'Aoede');
  assert.equal(calls[0].speechStyle, 'Warm, relaxed late-night voice note');
  assert.equal(result.modelUsed, 'gemini-2.5-flash-preview-tts');
  assert.equal(result.voiceName, 'Aoede');
  assert.equal(getCachedWorkingTtsModel(), 'gemini-2.5-flash-preview-tts');
});

test('executeLockedVoiceTtsWithFallback migrates legacy gemini-2.5-flash-tts and falls back on 404/NOT_FOUND & 429', async () => {
  clearCachedWorkingTtsModelForTests();
  const calls: Array<{ model: string; voiceName: string; speechStyle?: string }> = [];

  const result = await executeLockedVoiceTtsWithFallback(
    {
      voiceName: 'Aoede',
      speechStyle: 'Close-mic intimate cadence',
      spokenText: 'Just wanted to leave you a quick note.',
      preferredModel: 'gemini-2.5-flash-tts',
    },
    async (args) => {
      calls.push({
        model: args.model,
        voiceName: args.voiceName,
        speechStyle: args.speechStyle,
      });
      if (args.model === 'gemini-2.5-flash-preview-tts') {
        const err = new Error(
          '404 NOT_FOUND: models/gemini-2.5-flash-preview-tts is not found for API version v1beta'
        );
        (err as { status?: number }).status = 404;
        throw err;
      }
      if (args.model === 'gemini-2.5-pro-preview-tts') {
        const err = new Error('429 RESOURCE_EXHAUSTED: Quota exceeded');
        (err as { status?: number }).status = 429;
        throw err;
      }
      return { audioBase64: 'UklGRg==' };
    },
    (res) => Boolean(res.audioBase64)
  );

  assert.deepEqual(
    calls.map((c) => c.model),
    ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts', 'gemini-2.5-flash']
  );
  assert.equal(calls.some((c) => c.model === 'gemini-2.5-flash-tts'), false);
  assert.equal(calls[1].voiceName, 'Aoede');
  assert.equal(calls[2].voiceName, 'Aoede');
  assert.equal(result.modelUsed, 'gemini-2.5-flash');
  assert.equal(getCachedWorkingTtsModel(), 'gemini-2.5-flash');

  // Next call should immediately use the cached working model
  calls.length = 0;
  const cachedResult = await executeLockedVoiceTtsWithFallback(
    {
      voiceName: 'Aoede',
      spokenText: 'Follow-up voice note.',
      preferredModel: 'gemini-2.5-flash-preview-tts',
    },
    async (args) => {
      calls.push({ model: args.model, voiceName: args.voiceName, speechStyle: args.speechStyle });
      return { audioBase64: 'UklGRg==' };
    },
    (res) => Boolean(res.audioBase64)
  );
  assert.deepEqual(
    calls.map((c) => c.model),
    ['gemini-2.5-flash']
  );
  assert.equal(cachedResult.modelUsed, 'gemini-2.5-flash');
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

  assert.deepEqual(calls, ['gemini-2.5-flash-preview-tts']);
});

test('error classifiers and candidate constants handle 404/NOT_FOUND, 429, and 2.5 parts cleanly', () => {
  assert.deepEqual([...VOICE_NOTE_TTS_CANDIDATE_MODELS], [
    'gemini-2.5-flash-preview-tts',
    'gemini-2.5-pro-preview-tts',
    'gemini-2.5-flash',
  ]);
  assert.equal(VOICE_NOTE_FALLBACK_TTS_MODEL, 'gemini-2.5-pro-preview-tts');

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

  const parts25 = buildTtsPromptParts('gemini-2.5-flash-preview-tts', 'Hello there', 'Warm');
  assert.deepEqual(parts25, [{ text: '[Tone: Warm] Hello there' }]);
  assert.equal('speechMetadata' in parts25[0], false);
});
