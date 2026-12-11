import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  MAX_BACKGROUND_PROMPT_CHARS,
  clearCachedWorkingGeminiModelForTests,
  computeNextRunAt,
  createSoulEngineApp,
  enforceBackgroundCharBudget,
  executeReadUrl,
  executeWebSearch,
  generateBackgroundWithFallback,
  transcribeWithFallback,
} from '../../server.ts';
import {
  BACKGROUND_FALLBACK_CANDIDATES,
  CHAT_FALLBACK_CANDIDATES,
  TRANSCRIBE_FALLBACK_CANDIDATES,
  VOICE_NOTE_TTS_MODELS,
} from '../constants/modelRegistry.ts';
import { validateChatAttachments } from './serverSecurity.ts';
import { sanitizeMessageForCloud } from './supabaseSyncUtils.ts';
import type { ChatMessage } from '../types/soul.ts';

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

test('Model registry exports quota-optimized chains across chat, background, transcribe, and TTS', () => {
  assert.deepEqual([...BACKGROUND_FALLBACK_CANDIDATES], [
    'gemma-4-31b-it',
    'gemma-4-26b-it',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ]);
  assert.deepEqual([...CHAT_FALLBACK_CANDIDATES], [
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3-flash',
    'gemini-3.5-flash-lite',
    'gemini-2.5-flash-lite',
    'gemma-4-31b-it',
    'gemma-4-26b-it',
  ]);
  assert.deepEqual([...TRANSCRIBE_FALLBACK_CANDIDATES], [
    'gemini-transcribe-1',
    'gemini-3.5-transcribe',
  ]);
  assert.deepEqual(
    VOICE_NOTE_TTS_MODELS.map((m) => m.id),
    [
      'gemini-3.8-flash-lite-tts',
      'gemini-3.8-flash-tts',
      'gemini-3.1-flash-tts',
      'gemini-2.5-flash-tts',
    ]
  );
});

test('enforceBackgroundCharBudget caps prompts at 36,000 chars by dropping oldest context lines', () => {
  const oldLines = Array.from({ length: 600 }, (_, i) => `OLD_LINE_${i}: ${'x'.repeat(80)}`).join('\n');
  const recentTail = 'RECENT_TURN_KEEP_ME: user asked about Seattle trip.';
  const oversized = `${oldLines}\n${recentTail}`;
  assert.ok(oversized.length > MAX_BACKGROUND_PROMPT_CHARS);

  const bounded = enforceBackgroundCharBudget(oversized, 'System rules');
  assert.equal(typeof bounded, 'string');
  assert.ok(String(bounded).length <= MAX_BACKGROUND_PROMPT_CHARS);
  assert.ok(String(bounded).includes('RECENT_TURN_KEEP_ME'));
});

test('generateBackgroundWithFallback retries Gemma without systemInstruction/jsonMode on 400 and falls back cleanly', async () => {
  const seenCalls: Array<{
    model: string;
    hasSystemInstruction: boolean;
    hasResponseMimeType: boolean;
    promptText: string;
  }> = [];

  const mockAi = {
    models: {
      generateContent: async (req: {
        model: string;
        contents: unknown;
        config?: Record<string, unknown>;
      }) => {
        seenCalls.push({
          model: req.model,
          hasSystemInstruction: Boolean(req.config && 'systemInstruction' in req.config),
          hasResponseMimeType: Boolean(req.config && 'responseMimeType' in req.config),
          promptText: typeof req.contents === 'string' ? req.contents : JSON.stringify(req.contents),
        });
        // Reject systemInstruction/jsonMode on first Gemma attempt with 400 INVALID_ARGUMENT
        if (
          req.model === 'gemma-4-31b-it' &&
          req.config &&
          ('systemInstruction' in req.config || 'responseMimeType' in req.config)
        ) {
          const err = new Error('Developer instruction is not enabled for this model');
          (err as { status?: number }).status = 400;
          throw err;
        }
        return { text: '```json\n{"emoji":"🔥","expression":"playful"}\n```' };
      },
    },
  };

  const res = await generateBackgroundWithFallback(
    mockAi,
    {
      contents: 'User said: We launched the rocket!',
      config: {
        systemInstruction: 'Return JSON reaction.',
        responseMimeType: 'application/json',
        thinkingConfig: { thinkingLevel: 'MINIMAL' },
      },
    },
    { route: '/api/soul/react' }
  );

  assert.equal(res.modelUsed, 'gemma-4-31b-it');
  assert.equal(seenCalls.length, 2);
  assert.equal(seenCalls[0].hasSystemInstruction, true);
  assert.equal(seenCalls[1].hasSystemInstruction, false);
  assert.equal(seenCalls[1].hasResponseMimeType, false);
  assert.ok(seenCalls[1].promptText.includes('Return JSON reaction.'));
});

test('transcribeWithFallback uses gemini-transcribe-1 first and falls back to gemini-3.5-transcribe on 429/404', async () => {
  const tried: string[] = [];
  const mockAi = {
    models: {
      generateContent: async (req: { model: string }) => {
        tried.push(req.model);
        if (req.model === 'gemini-transcribe-1') {
          const err = new Error('404 NOT_FOUND');
          (err as { status?: number }).status = 404;
          throw err;
        }
        return { text: 'Hello from fallback transcriber' };
      },
    },
  };

  const result = await transcribeWithFallback(
    mockAi,
    { parts: [{ inlineData: { mimeType: 'audio/webm', data: 'AAAA' } }, { text: 'Transcribe.' }] }
  );

  assert.equal(result.text, 'Hello from fallback transcriber');
  assert.equal(tried[0], 'gemini-transcribe-1');
  assert.deepEqual(Array.from(new Set(tried)), ['gemini-transcribe-1', 'gemini-3.5-transcribe']);
});

test('executeWebSearch calls gemini-2.5-flash-lite with googleSearch tool and returns normalized sources', async () => {
  const seen: Array<{ model: string; tools?: unknown }> = [];
  const mockAi = {
    models: {
      generateContent: async (req: { model: string; config?: { tools?: unknown } }) => {
        seen.push({ model: req.model, tools: req.config?.tools });
        return {
          text: 'Latest stable Node.js LTS is 22.',
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: 'https://nodejs.org/en/download', title: 'Node.js Downloads' } },
                ],
              },
            },
          ],
        };
      },
    },
  };

  const out = await executeWebSearch(mockAi, 'latest nodejs lts');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].model, 'gemini-2.5-flash-lite');
  assert.deepEqual(seen[0].tools, [{ googleSearch: {} }]);
  assert.match(out.answer, /Node\.js/);
  assert.equal(out.sources[0].url, 'https://nodejs.org/en/download');
});

test('executeReadUrl blocks private/loopback/metadata SSRF hosts and extracts clean HTML text', async () => {
  for (const blocked of [
    'http://127.0.0.1:3000/secret',
    'http://localhost/admin',
    'http://192.168.1.10/',
    'http://169.254.169.254/latest/meta-data/',
    'file:///etc/passwd',
  ]) {
    await assert.rejects(
      () => executeReadUrl(blocked),
      (err: unknown) => err instanceof Error && err.message.length > 0,
      `Expected SSRF block for ${blocked}`
    );
  }

  // Test clean HTML boilerplate stripping with mocked fetch
  const fakeFetch = (async () =>
    new Response(
      '<html><head><title>Article Title</title></head><body><nav>Skip Nav</nav><main><h1>Heading</h1><p>Useful paragraph text.</p><script>alert(1)</script></main><footer>Copyright</footer></body></html>',
      { status: 200, headers: { 'content-type': 'text/html' } }
    )) as unknown as typeof fetch;

  const ok = await executeReadUrl('https://example.com/article', fakeFetch);
  assert.equal(ok.title, 'Article Title');
  assert.ok(ok.content.includes('Useful paragraph text.'));
  assert.ok(!ok.content.includes('Skip Nav'));
  assert.ok(!ok.content.includes('alert(1)'));
});

test('POST /api/ai/chat uses web_search/read_url tools cleanly without attaching { googleSearch: {} } directly to Gemini 3/4', async () => {
  clearCachedWorkingGeminiModelForTests();
  const seenChatConfigs: Array<{ model: string; tools?: unknown }> = [];
  let webSearchInvoked = false;

  const mockAi = {
    models: {
      generateContentStream: async (req: { model: string; config?: { tools?: unknown } }) => {
        seenChatConfigs.push({ model: req.model, tools: req.config?.tools });
        if (seenChatConfigs.length === 1) {
          return (async function* () {
            yield {
              functionCalls: [
                {
                  name: 'web_search',
                  args: { query: 'weather Tokyo' },
                },
              ],
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        functionCall: {
                          name: 'web_search',
                          args: { query: 'weather Tokyo' },
                        },
                      },
                    ],
                  },
                },
              ],
            };
          })();
        }
        return (async function* () {
          yield { text: 'Tokyo looks clear today.' };
        })();
      },
      generateContent: async (req: { model: string; config?: { tools?: unknown } }) => {
        if (req.model === 'gemini-2.5-flash-lite') {
          webSearchInvoked = true;
          return {
            text: 'Tokyo weather is sunny, 20C.',
            candidates: [
              {
                groundingMetadata: {
                  groundingChunks: [
                    { web: { uri: 'https://weather.example/tokyo', title: 'Tokyo Weather' } },
                  ],
                },
              },
            ],
          };
        }
        return { text: 'Tokyo looks clear today.' };
      },
    },
  };

  const app = createSoulEngineApp({
    verifyJwt: async (jwt: string) => (jwt === 'chat-jwt' ? { userId: 'u-chat' } : null),
    verifySoulOwnership: async () => true,
    aiClient: mockAi as unknown as NonNullable<Parameters<typeof createSoulEngineApp>[0]>['aiClient'],
  });
  const { baseUrl, close } = await startEphemeralServer(app);

  try {
    const resp = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer chat-jwt',
      },
      body: JSON.stringify({
        webSearchEnabled: true,
        contents: [{ role: 'user', parts: [{ text: 'What is the weather in Tokyo?' }] }],
      }),
    });
    assert.equal(resp.status, 200);
    const body = await resp.text();
    assert.equal(webSearchInvoked, true);
    assert.ok(body.includes('https://weather.example/tokyo'));
    assert.ok(body.includes('Tokyo looks clear today.'));

    // Ensure none of the Gemini 3/4 streaming tool arrays contain native { googleSearch: {} }
    for (const cfg of seenChatConfigs) {
      const serialized = JSON.stringify(cfg.tools || []);
      assert.equal(serialized.includes('"googleSearch"'), false);
      assert.ok(serialized.includes('"web_search"'));
      assert.ok(serialized.includes('"read_url"'));
    }
  } finally {
    clearCachedWorkingGeminiModelForTests();
    await close();
  }
});

test('validateChatAttachments validates PDF size caps, images, and text attachments cleanly', () => {
  const smallPdf = Buffer.from('%PDF-1.4\n%test', 'utf8').toString('base64');
  const valid = validateChatAttachments([
    {
      name: 'notes.pdf',
      mimeType: 'application/pdf',
      dataBase64: smallPdf,
    },
    {
      name: 'readme.md',
      mimeType: 'text/markdown',
      textContent: '# Hello\nWorld',
    },
  ]);
  assert.equal(valid.valid, true);
  if (valid.valid) {
    assert.equal(valid.attachments.length, 2);
    assert.equal(valid.attachments[0].kind, 'inline');
    assert.equal(valid.attachments[1].kind, 'text');
  }

  // Oversized > 8 MB PDF fails cleanly
  const oversizedBase64 = Buffer.alloc(8 * 1024 * 1024 + 512, 65).toString('base64');
  const invalid = validateChatAttachments([
    {
      name: 'huge.pdf',
      mimeType: 'application/pdf',
      dataBase64: oversizedBase64,
    },
  ]);
  assert.equal(invalid.valid, false);
});

test('sanitizeMessageForCloud strips inline dataBase64 while retaining storageUrl and attachment metadata', () => {
  const msg: ChatMessage = {
    id: 'm1',
    role: 'user',
    variants: ['Check this PDF'],
    activeVariantIndex: 0,
    createdAt: Date.now(),
    attachments: [
      {
        id: 'att-1',
        name: 'spec.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2048,
        dataBase64: 'JVBERi0xLjQ=',
        storageUrl: 'https://supabase.example/storage/v1/object/public/soul-assets/u1/chat-attachments/spec.pdf',
      },
      {
        id: 'att-2',
        name: 'notes.txt',
        mimeType: 'text/plain',
        sizeBytes: 120,
        textContent: 'Secret temporary buffer text',
      },
    ],
  };

  const sanitized = sanitizeMessageForCloud(msg);
  assert.equal(sanitized.attachments?.length, 2);
  assert.equal(sanitized.attachments?.[0].dataBase64, undefined);
  assert.equal(
    sanitized.attachments?.[0].storageUrl,
    'https://supabase.example/storage/v1/object/public/soul-assets/u1/chat-attachments/spec.pdf'
  );
  assert.equal(sanitized.attachments?.[1].textContent, undefined);
  assert.equal(sanitized.attachments?.[1].name, 'notes.txt');
});

test('computeNextRunAt calculates accurate next timestamps for daily, weekdays, weekends, and once in target timezone', () => {
  // Friday Dec 11, 2026 at 09:00 UTC
  const fridayMorningUtc = new Date('2026-12-11T09:00:00Z');

  // Daily 08:30 UTC -> already passed today -> Saturday Dec 12 08:30 UTC
  const nextDaily = computeNextRunAt('08:30', 'daily', 'UTC', fridayMorningUtc);
  assert.equal(nextDaily.toISOString(), '2026-12-12T08:30:00.000Z');

  // Weekdays 08:30 UTC -> Friday already passed -> skips Sat/Sun -> Monday Dec 14 08:30 UTC
  const nextWeekday = computeNextRunAt('08:30', 'weekdays', 'UTC', fridayMorningUtc);
  assert.equal(nextWeekday.toISOString(), '2026-12-14T08:30:00.000Z');

  // Weekends 10:00 UTC -> Saturday Dec 12 10:00 UTC
  const nextWeekend = computeNextRunAt('10:00', 'weekends', 'UTC', fridayMorningUtc);
  assert.equal(nextWeekend.toISOString(), '2026-12-12T10:00:00.000Z');

  // Same-day future time (15:00 UTC) -> today Dec 11 15:00 UTC
  const nextOnceLaterToday = computeNextRunAt('15:00', 'once', 'UTC', fridayMorningUtc);
  assert.equal(nextOnceLaterToday.toISOString(), '2026-12-11T15:00:00.000Z');
});
