import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FatalApiError,
  RetryableError,
  classifyGeminiError,
  computeRetryDelayMs,
  formatGeminiErrorPayload,
  parseRetryAfterMs,
  unwrapApiErrorMessage,
  withAutoRetry,
} from './retryEngine';

test('classifyGeminiError treats transient 429/503/network errors as retryable and auth/400/404 as fatal', () => {
  assert.equal(classifyGeminiError({ status: 503, message: 'The model is experiencing high demand' }).retryable, true);
  assert.equal(classifyGeminiError({ status: 429, message: 'RESOURCE_EXHAUSTED quota' }).retryable, true);
  assert.equal(classifyGeminiError(new Error('fetch failed ECONNRESET')).retryable, true);
  assert.equal(classifyGeminiError(new Error('HTTP 504 Gateway Timeout')).retryable, true);

  assert.equal(classifyGeminiError(new Error('GEMINI_API_KEY is missing')).retryable, false);
  assert.equal(classifyGeminiError({ status: 403, message: 'API_KEY_INVALID' }).retryable, false);
  assert.equal(classifyGeminiError({ status: 401, message: 'UNAUTHENTICATED' }).retryable, false);
  assert.equal(classifyGeminiError({ status: 400, message: 'INVALID_ARGUMENT' }).retryable, false);
  assert.equal(classifyGeminiError({ status: 404, message: 'Requested model not found' }).retryable, false);
  assert.equal(classifyGeminiError(new FatalApiError('Bad key', 403)).retryable, false);
});

test('computeRetryDelayMs uses truncated exponential backoff 1s->2s->4s->8s->15s with ±25% jitter and Retry-After floor', () => {
  const zeroJitter = () => 0.5; // factor = 1.0
  assert.equal(computeRetryDelayMs(1, { randomFn: zeroJitter }), 1000);
  assert.equal(computeRetryDelayMs(2, { randomFn: zeroJitter }), 2000);
  assert.equal(computeRetryDelayMs(3, { randomFn: zeroJitter }), 4000);
  assert.equal(computeRetryDelayMs(4, { randomFn: zeroJitter }), 8000);
  assert.equal(computeRetryDelayMs(5, { randomFn: zeroJitter }), 15000);
  assert.equal(computeRetryDelayMs(9, { randomFn: zeroJitter }), 15000);

  // Min jitter (-25%) and max jitter (+25%)
  assert.equal(computeRetryDelayMs(1, { randomFn: () => 0 }), 750);
  assert.equal(computeRetryDelayMs(1, { randomFn: () => 1 }), 1250);

  // Retry-After floor overrides computed backoff when larger
  assert.equal(computeRetryDelayMs(1, { retryAfterMs: 4200, randomFn: zeroJitter }), 4200);
});

test('parseRetryAfterMs extracts seconds, HTTP dates, and SDK hints', () => {
  const headers = new Headers({ 'Retry-After': '6' });
  assert.equal(parseRetryAfterMs(headers), 6000);
  assert.equal(parseRetryAfterMs({ 'retry-after': '2.5' }), 2500);
  assert.equal(parseRetryAfterMs(new Error('RESOURCE_EXHAUSTED, retryDelay: "4s"')), 4000);
});

test('withAutoRetry persists across multiple transient failures until succeeding and reports attempts', async () => {
  let calls = 0;
  const reported: number[] = [];

  const result = await withAutoRetry(
    async (attempt) => {
      calls = attempt;
      if (attempt < 4) {
        throw new RetryableError('Model overloaded due to high demand', { statusCode: 503 });
      }
      return 'ok-after-retries';
    },
    {
      baseDelayMs: 5,
      maxDelayMs: 12,
      jitterRatio: 0,
      onRetry: (info) => reported.push(info.attempt),
    }
  );

  assert.equal(result, 'ok-after-retries');
  assert.equal(calls, 4);
  assert.deepEqual(reported, [1, 2, 3]);
});

test('withAutoRetry fails fast on fatal errors without retrying', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      withAutoRetry(
        async () => {
          calls += 1;
          throw new FatalApiError('API_KEY_INVALID', 403);
        },
        { baseDelayMs: 5 }
      ),
    /API_KEY_INVALID/
  );
  assert.equal(calls, 1);
});

test('withAutoRetry aborts immediately during backoff timer when AbortSignal fires', async () => {
  const controller = new AbortController();
  let calls = 0;
  const start = Date.now();

  setTimeout(() => controller.abort(), 15);

  await assert.rejects(
    () =>
      withAutoRetry(
        async () => {
          calls += 1;
          throw new RetryableError('Temporary 503', { statusCode: 503 });
        },
        {
          signal: controller.signal,
          baseDelayMs: 5000,
          maxDelayMs: 5000,
          jitterRatio: 0,
        }
      ),
    (err: unknown) => err instanceof Error && err.name === 'AbortError'
  );

  const elapsed = Date.now() - start;
  assert.equal(calls, 1);
  assert.ok(elapsed < 1000, `Expected quick abort, took ${elapsed}ms`);
});

test('withAutoRetry stops after maxRetries and throws the real upstream error', async () => {
  let calls = 0;
  const reported: number[] = [];

  await assert.rejects(
    () =>
      withAutoRetry(
        async () => {
          calls += 1;
          throw new RetryableError('429 RESOURCE_EXHAUSTED quota exceeded', { statusCode: 429 });
        },
        {
          baseDelayMs: 5,
          maxDelayMs: 5,
          jitterRatio: 0,
          maxRetries: 1,
          onRetry: (info) => reported.push(info.attempt),
        }
      ),
    /RESOURCE_EXHAUSTED/
  );

  assert.equal(calls, 2);
  assert.deepEqual(reported, [1]);
});

test('unwrapApiErrorMessage recursively unwraps nested Google SDK JSON error strings', () => {
  const inner = JSON.stringify({
    error: {
      code: 503,
      message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.',
      status: 'UNAVAILABLE',
    },
  });
  const outer = JSON.stringify({ error: { message: inner, code: 503, status: 'UNAVAILABLE' } });
  const msg = unwrapApiErrorMessage(new Error(outer));
  assert.equal(
    msg,
    'This model is currently experiencing high demand. Spikes in demand are usually temporary.'
  );
});

test('formatGeminiErrorPayload preserves HTTP status codes and clean plain-English messages', () => {
  const highDemandErr = new Error(
    JSON.stringify({
      error: {
        code: 503,
        message: 'This model is currently experiencing high demand.',
        status: 'UNAVAILABLE',
      },
    })
  );
  const formatted503 = formatGeminiErrorPayload(highDemandErr, true);
  assert.equal(formatted503.status, 503);
  assert.equal(formatted503.message, 'This model is currently experiencing high demand.');

  const missingKey = formatGeminiErrorPayload(new Error('anything'), false);
  assert.equal(missingKey.status, 500);
  assert.match(missingKey.message, /GEMINI_API_KEY is not configured/);

  const badArg = formatGeminiErrorPayload(
    { status: 400, message: '{"error":{"code":400,"message":"Invalid schema.","status":"INVALID_ARGUMENT"}}' },
    true
  );
  assert.equal(badArg.status, 400);
  assert.equal(badArg.message, 'Invalid schema.');
});


