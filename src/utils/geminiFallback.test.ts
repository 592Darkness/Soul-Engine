import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  GEMINI_FALLBACK_CANDIDATES,
  GeminiFallbackAllFailedError,
  clearCachedWorkingGeminiModelForTests,
  createSoulEngineApp,
  generateGeminiWithFallback,
  getCachedWorkingGeminiModel,
} from '../../server.ts';

function startEphemeralServer(app: ReturnType<typeof createSoulEngineApp>) {
  const server = http.createServer(app);
  return new Promise<{ server: http.Server; baseUrl: string; close: () => Promise<void> }>(
    (resolve, reject) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        resolve({
          server,
          baseUrl: `http://127.0.0.1:${addr.port}`,
          close: () => new Promise<void>((resClose) => server.close(() => resClose())),
        });
      });
      server.on('error', reject);
    }
  );
}

function makeStatusError(message: string, status: number): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

test('generateGeminiWithFallback uses ordered chain, retries on 404/429/500/503, caches working model, and strips gemini-2.5-flash', async () => {
  clearCachedWorkingGeminiModelForTests();
  assert.deepEqual(GEMINI_FALLBACK_CANDIDATES, [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.6-flash',
    'gemini-3.8-flash',
    'gemini-4-hydrogen',
  ]);

  const tried: string[] = [];
  const mockAi = {
    models: {
      generateContent: async (req: { model: string }) => {
        tried.push(req.model);
        if (req.model === 'gemini-3.5-flash-lite') {
          throw makeStatusError('models/gemini-3.5-flash-lite is not found', 404);
        }
        if (req.model === 'gemini-3.1-flash-lite') {
          throw makeStatusError('Service unavailable', 503);
        }
        return { text: 'Recovered from lite model' };
      },
    },
  };

  // Even if preferredModel is legacy/excluded, it must never be attempted
  const first = await generateGeminiWithFallback(
    mockAi,
    { contents: 'Hello!' },
    { route: '/api/test', preferredModel: 'gemini-2.5-flash' }
  );

  assert.equal(first.text, 'Recovered from lite model');
  assert.equal(first.modelUsed, 'gemini-3.6-flash');
  assert.deepEqual(tried, [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.6-flash',
  ]);
  assert.equal(tried.includes('gemini-2.5-flash'), false);
  assert.equal(getCachedWorkingGeminiModel(), 'gemini-3.6-flash');

  // Second call starts immediately from cached working model
  tried.length = 0;
  const second = await generateGeminiWithFallback(
    mockAi,
    { contents: 'Second request' },
    { route: '/api/test' }
  );
  assert.equal(second.modelUsed, 'gemini-3.6-flash');
  assert.deepEqual(tried, ['gemini-3.6-flash']);
});

test('generateGeminiWithFallback retries on 429 and 500, logs route + status, and throws GeminiFallbackAllFailedError (502) when all fail', async () => {
  clearCachedWorkingGeminiModelForTests();

  const tried: string[] = [];
  const loggedErrors: string[] = [];
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args.map(String).join(' '));
  };

  try {
    const mockAi = {
      models: {
        generateContent: async (req: { model: string }) => {
          tried.push(req.model);
          if (req.model === 'gemini-3.5-flash-lite') {
            throw makeStatusError('Rate limit exceeded', 429);
          }
          if (req.model === 'gemini-2.5-flash-lite') {
            throw makeStatusError('Internal server failure', 500);
          }
          throw makeStatusError('Upstream 503 overloaded', 503);
        },
      },
    };

    await assert.rejects(
      () =>
        generateGeminiWithFallback(
          mockAi,
          { contents: 'Trigger all failures' },
          { route: '/api/soul/thought' }
        ),
      (err: unknown) => {
        assert.ok(err instanceof GeminiFallbackAllFailedError);
        assert.equal(err.status, 502);
        assert.equal(err.upstreamStatus, 503);
        assert.equal(err.route, '/api/soul/thought');
        assert.match(err.message, /Upstream 503 overloaded/);
        return true;
      }
    );

    assert.deepEqual(tried, [
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-3.6-flash',
      'gemini-3.8-flash',
      'gemini-4-hydrogen',
    ]);
    assert.ok(
      loggedErrors.some(
        (line) =>
          line.includes('Route: /api/soul/thought') &&
          line.includes('Upstream status: 503')
      )
    );
  } finally {
    console.error = origConsoleError;
  }
});

test('generateGeminiWithFallback fails fast on 403 auth errors without retrying remaining models', async () => {
  clearCachedWorkingGeminiModelForTests();
  const tried: string[] = [];

  const mockAi = {
    models: {
      generateContent: async (req: { model: string }) => {
        tried.push(req.model);
        throw makeStatusError('API_KEY_INVALID 403 Permission Denied', 403);
      },
    },
  };

  await assert.rejects(
    () =>
      generateGeminiWithFallback(
        mockAi,
        { contents: 'Auth test' },
        { route: '/api/soul/diary' }
      ),
    /API_KEY_INVALID/
  );
  assert.deepEqual(tried, ['gemini-3.5-flash-lite']);
});

test('GET /api/health returns 200 { ok: true } immediately without external API keys', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const app = createSoulEngineApp();
  const { baseUrl, close } = await startEphemeralServer(app);

  try {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { ok: boolean };
    assert.deepEqual(json, { ok: true });
  } finally {
    await close();
    if (prevKey !== undefined) {
      process.env.GEMINI_API_KEY = prevKey;
    }
  }
});

test('POST /api/soul/thought, /api/soul/diary, and /api/memory/consolidate use fallback chain and return structured 502 JSON on total failure', async () => {
  clearCachedWorkingGeminiModelForTests();
  let failAll = false;
  const triedModels: string[] = [];

  const mockAiClient = {
    models: {
      generateContent: async (req: { model: string }) => {
        triedModels.push(req.model);
        if (failAll || req.model === 'gemini-3.5-flash-lite') {
          throw makeStatusError(`Upstream failure on ${req.model}`, 503);
        }
        return {
          text: JSON.stringify({
            title: 'Late Night',
            entry: 'Thought about the rain.',
            mood: 'Calm',
            memories: [],
            mindMapPatch: {},
          }),
        };
      },
    },
  };

  const app = createSoulEngineApp({
    verifyJwt: async (jwt: string) =>
      jwt === 'valid-jwt' ? { userId: 'u1', email: 'u1@example.com' } : null,
    verifySoulOwnership: async () => true,
    aiClient: mockAiClient as unknown as NonNullable<
      Parameters<typeof createSoulEngineApp>[0]
    >['aiClient'],
  });

  const { baseUrl, close } = await startEphemeralServer(app);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer valid-jwt',
  };

  try {
    // 1. /api/soul/thought falls back cleanly on 503
    const thoughtRes = await fetch(`${baseUrl}/api/soul/thought`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        soulName: 'Nadia',
        userName: 'Alex',
        mood: 'Warm',
        mode: 'thought',
      }),
    });
    assert.equal(thoughtRes.status, 200);
    const thoughtJson = (await thoughtRes.json()) as { thought?: string };
    assert.ok(thoughtJson.thought && thoughtJson.thought.length > 0);
    assert.deepEqual(triedModels, ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']);

    // 2. When all models fail, /api/soul/thought returns 502 with structured JSON { error }
    failAll = true;
    clearCachedWorkingGeminiModelForTests();
    const thoughtFailRes = await fetch(`${baseUrl}/api/soul/thought`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        soulName: 'Nadia',
        userName: 'Alex',
        mood: 'Warm',
        mode: 'outreach',
      }),
    });
    assert.equal(thoughtFailRes.status, 502);
    const thoughtFailJson = (await thoughtFailRes.json()) as { error?: string };
    assert.ok(thoughtFailJson.error && thoughtFailJson.error.includes('Upstream failure'));

    // 3. /api/soul/diary returns 502 JSON { error }
    const diaryFailRes = await fetch(`${baseUrl}/api/soul/diary`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        soulName: 'Nadia',
        userName: 'Alex',
        backstory: 'Architect',
        recentTranscript: 'Alex: Hey',
      }),
    });
    assert.equal(diaryFailRes.status, 502);
    const diaryFailJson = (await diaryFailRes.json()) as { error?: string };
    assert.ok(diaryFailJson.error && diaryFailJson.error.includes('Upstream failure'));

    // 4. /api/memory/consolidate returns 502 JSON { error }
    const memFailRes = await fetch(`${baseUrl}/api/memory/consolidate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        soulName: 'Nadia',
        userName: 'Alex',
        recentTranscript: 'Alex: Moving to Seattle next week',
      }),
    });
    assert.equal(memFailRes.status, 502);
    const memFailJson = (await memFailRes.json()) as { error?: string };
    assert.ok(memFailJson.error && memFailJson.error.includes('Upstream failure'));
  } finally {
    await close();
  }
});

test('generateGeminiWithFallback strips thinkingConfig for non-Gemini 3/4 models while keeping it for Gemini 3/4 models', async () => {
  clearCachedWorkingGeminiModelForTests();
  const seenConfigs: Array<{ model: string; hasThinkingConfig: boolean }> = [];

  const mockAi = {
    models: {
      generateContent: async (req: {
        model: string;
        config?: { thinkingConfig?: unknown };
      }) => {
        seenConfigs.push({
          model: req.model,
          hasThinkingConfig: Boolean(req.config && 'thinkingConfig' in req.config),
        });
        if (req.model === 'gemini-3.5-flash-lite') {
          throw makeStatusError('Overloaded', 503);
        }
        return { text: 'OK' };
      },
    },
  };

  const res = await generateGeminiWithFallback(
    mockAi,
    {
      contents: 'Hello',
      config: { thinkingConfig: { thinkingLevel: 'MINIMAL' } },
    },
    { route: '/api/test-thinking', candidateChain: ['gemini-3.5-flash-lite', 'gemma-4-31b-it'] }
  );

  assert.equal(res.modelUsed, 'gemma-4-31b-it');
  assert.deepEqual(seenConfigs, [
    { model: 'gemini-3.5-flash-lite', hasThinkingConfig: true },
    { model: 'gemma-4-31b-it', hasThinkingConfig: false },
  ]);
});

test('POST /api/ai/chat falls back via generateGeminiWithFallback when streaming fails with 404/503', async () => {
  clearCachedWorkingGeminiModelForTests();
  const streamModels: string[] = [];
  const unaryModels: string[] = [];

  const mockAiClient = {
    models: {
      generateContentStream: async (req: { model: string }) => {
        streamModels.push(req.model);
        throw makeStatusError(`Stream model ${req.model} unavailable`, 503);
      },
      generateContent: async (req: { model: string }) => {
        unaryModels.push(req.model);
        if (req.model === 'gemini-3.5-flash-lite') {
          throw makeStatusError('models/gemini-3.5-flash-lite not found', 404);
        }
        return { text: 'Stream recovered via lite fallback.' };
      },
    },
  };

  const app = createSoulEngineApp({
    verifyJwt: async (jwt: string) =>
      jwt === 'valid-jwt' ? { userId: 'u1', email: 'u1@example.com' } : null,
    verifySoulOwnership: async () => true,
    aiClient: mockAiClient as unknown as NonNullable<
      Parameters<typeof createSoulEngineApp>[0]
    >['aiClient'],
  });

  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    const res = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-jwt',
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: 'Hello Nadia!' }] }],
      }),
    });
    assert.equal(res.status, 200);
    const sseBody = await res.text();
    assert.match(sseBody, /Stream recovered via lite fallback\./);
    assert.match(sseBody, /"done":true/);
    assert.ok(streamModels.length >= 1);
    assert.deepEqual(unaryModels, ['gemini-3.8-flash']);
  } finally {
    await close();
  }
});
