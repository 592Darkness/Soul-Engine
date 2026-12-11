import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  MAX_BACKGROUND_PROMPT_CHARS,
  buildLiveCallSessionConfig,
  clearCachedWorkingGeminiModelForTests,
  clearWorkspaceSentinelThrottleForTests,
  computeNextRunAt,
  createSoulEngineApp,
  enforceBackgroundCharBudget,
  executeReadUrl,
  executeScheduledWakeupRow,
  executeSoulSelfToolCall,
  executeWebSearch,
  generateBackgroundWithFallback,
  runWorkspaceSentinelCycle,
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

test('generateBackgroundWithFallback proactively adapts Gemma prompts without systemInstruction/jsonMode and falls back cleanly', async () => {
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
        if (req.model === 'gemma-4-31b-it') {
          return { text: '```json\n{"emoji":"🔥","expression":"playful"}\n```' };
        }
        return { text: '{"emoji":"✨","expression":"warm"}' };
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
  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0].hasSystemInstruction, false);
  assert.equal(seenCalls[0].hasResponseMimeType, false);
  assert.ok(seenCalls[0].promptText.includes('Return JSON reaction.'));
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

function createMockSupabaseTableStore(initialTables: Record<string, Array<Record<string, any>>> = {}) {
  const tables: Record<string, Array<Record<string, any>>> = {
    soul_schedules: [],
    memories: [],
    journals: [],
    souls: [],
    messages: [],
    personas: [],
    user_settings: [],
    push_subscriptions: [],
    google_workspace_tokens: [],
    soul_sentinel_events: [],
    ...initialTables,
  };
  const uploadedFiles: Array<{ bucket: string; path: string; bytes: number; contentType?: string }> = [];

  class MockQuery {
    private tableName: string;
    private filters: Array<(row: Record<string, any>) => boolean> = [];
    private orderKey: string | null = null;
    private orderAsc = true;
    private rowLimit: number | null = null;
    private pendingOp: 'select' | 'insert' | 'update' | 'delete' = 'select';
    private payload: any = null;
    private returnRows = false;

    constructor(tableName: string) {
      this.tableName = tableName;
    }

    select(_cols?: string) {
      if (this.pendingOp === 'select') {
        this.pendingOp = 'select';
      } else {
        this.returnRows = true;
      }
      return this;
    }

    insert(rows: any) {
      this.pendingOp = 'insert';
      this.payload = Array.isArray(rows) ? rows : [rows];
      return this;
    }

    update(patch: Record<string, any>) {
      this.pendingOp = 'update';
      this.payload = patch;
      return this;
    }

    delete() {
      this.pendingOp = 'delete';
      return this;
    }

    eq(col: string, val: any) {
      this.filters.push((r) => r[col] === val);
      return this;
    }

    is(col: string, val: any) {
      this.filters.push((r) => (val === null ? r[col] == null : r[col] === val));
      return this;
    }

    in(col: string, vals: any[]) {
      const set = new Set(vals);
      this.filters.push((r) => set.has(r[col]));
      return this;
    }

    lte(col: string, val: any) {
      this.filters.push((r) => String(r[col] || '') <= String(val));
      return this;
    }

    order(col: string, opts?: { ascending?: boolean }) {
      this.orderKey = col;
      this.orderAsc = opts?.ascending !== false;
      return this;
    }

    limit(n: number) {
      this.rowLimit = n;
      return this;
    }

    private execute(): { data: any; error: any } {
      const rows = (tables[this.tableName] ||= []);

      if (this.pendingOp === 'insert') {
        const inserted: Array<Record<string, any>> = [];
        for (const item of this.payload as Array<Record<string, any>>) {
          if (this.tableName === 'soul_sentinel_events') {
            const dup = rows.some(
              (r) => r.user_id === item.user_id && r.event_key === item.event_key
            );
            if (dup) {
              return { data: null, error: { code: '23505', message: 'duplicate key value' } };
            }
          }
          const copy = { ...item };
          rows.push(copy);
          inserted.push(copy);
        }
        return { data: this.returnRows ? inserted : inserted, error: null };
      }

      if (this.pendingOp === 'update') {
        const matched = rows.filter((r) => this.filters.every((fn) => fn(r)));
        for (const r of matched) {
          Object.assign(r, this.payload);
        }
        return { data: matched.map((r) => ({ ...r })), error: null };
      }

      if (this.pendingOp === 'delete') {
        const remaining = rows.filter((r) => !this.filters.every((fn) => fn(r)));
        tables[this.tableName] = remaining;
        return { data: null, error: null };
      }

      let res = rows.filter((r) => this.filters.every((fn) => fn(r)));
      if (this.orderKey) {
        const key = this.orderKey;
        res = res.slice().sort((a, b) => {
          const av = String(a[key] ?? '');
          const bv = String(b[key] ?? '');
          return this.orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (this.rowLimit !== null) {
        res = res.slice(0, this.rowLimit);
      }
      return { data: res.map((r) => ({ ...r })), error: null };
    }

    async maybeSingle() {
      const out = this.execute();
      if (out.error) return out;
      const first = Array.isArray(out.data) ? (out.data[0] ?? null) : out.data;
      return { data: first, error: null };
    }

    async single() {
      return this.maybeSingle();
    }

    then<TResult1 = { data: any; error: any }, TResult2 = never>(
      onfulfilled?: ((value: { data: any; error: any }) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
    ) {
      return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
    }
  }

  const client = {
    from: (tableName: string) => new MockQuery(tableName),
    storage: {
      from: (bucket: string) => ({
        upload: async (filePath: string, buf: Buffer, opts?: { contentType?: string }) => {
          uploadedFiles.push({
            bucket,
            path: filePath,
            bytes: buf.length,
            contentType: opts?.contentType,
          });
          return { data: { path: filePath }, error: null };
        },
        getPublicUrl: (filePath: string) => ({
          data: {
            publicUrl: `https://storage.example/${bucket}/${filePath}`,
          },
        }),
      }),
    },
  };

  return {
    supabaseAdmin: client as unknown as NonNullable<Parameters<typeof executeSoulSelfToolCall>[0]['supabaseAdmin']>,
    tables,
    uploadedFiles,
  };
}

test('executeSoulSelfToolCall persists schedule, memory, and lorebook upsert cleanly', async () => {
  const mock = createMockSupabaseTableStore({
    soul_schedules: [
      {
        id: 'sched_prev',
        user_id: 'u1',
        soul_id: 'soul-1',
        timezone: 'America/New_York',
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    journals: [
      {
        id: 'jour_existing',
        user_id: 'u1',
        soul_id: 'soul-1',
        title: 'Coffee Ritual',
        keywords: ['coffee'],
        content: 'Likes oat latte.',
        pinned_always: false,
      },
    ],
  });

  const schedOutcome = await executeSoulSelfToolCall({
    userId: 'u1',
    soulId: 'soul-1',
    toolName: 'create_soul_schedule',
    args: {
      label: 'Morning Hydration',
      cron_type: 'daily',
      time_of_day: '09:00',
      prompt: 'Remind me to drink water.',
      voice_note_enabled: true,
    },
    supabaseAdmin: mock.supabaseAdmin,
  });
  assert.equal(schedOutcome.actionEvent.type, 'schedule_created');
  assert.equal(mock.tables.soul_schedules.length, 2);
  assert.equal(mock.tables.soul_schedules[1].timezone, 'America/New_York');
  assert.equal(mock.tables.soul_schedules[1].voice_note_enabled, true);

  const memOutcome = await executeSoulSelfToolCall({
    userId: 'u1',
    soulId: 'soul-1',
    toolName: 'pin_memory',
    args: {
      summary: 'Runs a 5k every Sunday morning',
      category: 'preference',
      importance: 3,
    },
    supabaseAdmin: mock.supabaseAdmin,
  });
  assert.equal(memOutcome.actionEvent.type, 'memory_pinned');
  assert.equal(mock.tables.memories.length, 1);
  assert.equal(mock.tables.memories[0].pinned, true);
  assert.equal(mock.tables.memories[0].tier, 'long');

  // Case-insensitive update of existing lorebook entry
  const loreUpdate = await executeSoulSelfToolCall({
    userId: 'u1',
    soulId: 'soul-1',
    toolName: 'upsert_lorebook_entry',
    args: {
      title: 'coffee ritual',
      keywords: ['coffee', 'espresso'],
      content: 'Switched to double espresso in the morning.',
      pinned_always: true,
    },
    supabaseAdmin: mock.supabaseAdmin,
  });
  assert.equal(loreUpdate.actionEvent.type, 'lorebook_updated');
  assert.equal(mock.tables.journals.length, 1);
  assert.equal(mock.tables.journals[0].id, 'jour_existing');
  assert.equal(mock.tables.journals[0].pinned_always, true);

  // New global lorebook entry
  await executeSoulSelfToolCall({
    userId: 'u1',
    soulId: 'soul-1',
    toolName: 'upsert_lorebook_entry',
    args: {
      title: 'Home Studio',
      keywords: ['studio', 'desk'],
      content: 'Obsidian desk setup with warm key light.',
      scope: 'global',
    },
    supabaseAdmin: mock.supabaseAdmin,
  });
  assert.equal(mock.tables.journals.length, 2);
  assert.equal(mock.tables.journals[1].soul_id, null);
});

test('POST /api/ai/chat executes self-directed soul tools and emits actionEvents in SSE', async () => {
  clearCachedWorkingGeminiModelForTests();
  const mockDb = createMockSupabaseTableStore();
  let turn = 0;

  const mockAi = {
    models: {
      generateContentStream: async () => {
        turn += 1;
        if (turn === 1) {
          return (async function* () {
            yield {
              functionCalls: [
                {
                  name: 'pin_memory',
                  args: { summary: 'Allergic to peanuts', category: 'fact', importance: 3 },
                },
              ],
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        functionCall: {
                          name: 'pin_memory',
                          args: { summary: 'Allergic to peanuts', category: 'fact', importance: 3 },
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
          yield { text: 'Got it, pinned your peanut allergy so I always remember.' };
        })();
      },
      generateContent: async () => ({ text: 'ok' }),
    },
  };

  const app = createSoulEngineApp({
    verifyJwt: async (jwt: string) => (jwt === 'chat-self-jwt' ? { userId: 'u-self' } : null),
    verifySoulOwnership: async () => true,
    aiClient: mockAi as unknown as NonNullable<Parameters<typeof createSoulEngineApp>[0]>['aiClient'],
    supabaseAdmin: mockDb.supabaseAdmin,
  });
  const { baseUrl, close } = await startEphemeralServer(app);

  try {
    const resp = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer chat-self-jwt',
      },
      body: JSON.stringify({
        soulId: 'soul-self',
        contents: [{ role: 'user', parts: [{ text: 'Remember that I am allergic to peanuts.' }] }],
      }),
    });
    assert.equal(resp.status, 200);
    const sseText = await resp.text();
    assert.ok(sseText.includes('"memory_pinned"'));
    assert.ok(sseText.includes('Got it, pinned your peanut allergy'));
    assert.equal(mockDb.tables.memories.length, 1);
    assert.equal(mockDb.tables.memories[0].summary, 'Allergic to peanuts');
  } finally {
    clearCachedWorkingGeminiModelForTests();
    await close();
  }
});

test('executeReadUrl analyzes YouTube URLs with gemini-2.5-flash-lite fileData and falls back to oEmbed', async () => {
  const seenCalls: Array<{ model: string; fileUri?: string }> = [];
  const mockAi = {
    models: {
      generateContent: async (req: {
        model: string;
        contents: Array<{ fileData?: { fileUri?: string; mimeType?: string } }>;
      }) => {
        seenCalls.push({
          model: req.model,
          fileUri: req.contents?.[0]?.fileData?.fileUri,
        });
        return {
          text: 'Title: Building a Spaceship\n00:00 Intro\nTakeaway: Modular propulsion wins.',
        };
      },
    },
  };

  const analyzed = await executeReadUrl(
    'https://youtu.be/dQw4w9WgXcQ?t=12',
    fetch,
    mockAi
  );
  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0].model, 'gemini-2.5-flash-lite');
  assert.equal(seenCalls[0].fileUri, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(analyzed.title, 'Building a Spaceship');
  assert.ok(analyzed.content.includes('Modular propulsion'));

  // OEmbed fallback when Gemini YouTube fileData rejects
  const failingAi = {
    models: {
      generateContent: async () => {
        throw new Error('Cannot access private video');
      },
    },
  };
  const fakeFetch = (async () =>
    new Response(
      JSON.stringify({ title: 'Fallback Clip', author_name: 'Studio Channel' }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )) as unknown as typeof fetch;

  const fallbackOut = await executeReadUrl(
    'https://www.youtube.com/shorts/abcDEF12345',
    fakeFetch,
    failingAi
  );
  assert.equal(fallbackOut.title, 'Fallback Clip - Studio Channel');
  assert.ok(fallbackOut.content.includes('Studio Channel'));
});

test('POST /api/live/tool-execute runs web_search and pin_memory, and live session config omits thinkingConfig', async () => {
  const cfg = buildLiveCallSessionConfig({
    voiceName: 'Aoede',
    systemInstruction: 'Speak warmly.',
    tools: [{ functionDeclarations: [{ name: 'web_search', description: 'search' }] }],
  }) as unknown as Record<string, unknown>;
  assert.equal('thinkingConfig' in cfg, false);
  assert.ok(Array.isArray(cfg.tools));

  const mockDb = createMockSupabaseTableStore();
  const mockAi = {
    models: {
      generateContent: async () => ({
        text: 'Live result: coffee helps.',
        candidates: [
          {
            groundingMetadata: {
              groundingChunks: [{ web: { uri: 'https://coffee.example', title: 'Coffee Guide' } }],
            },
          },
        ],
      }),
    },
  };

  const app = createSoulEngineApp({
    verifyJwt: async (jwt: string) => (jwt === 'live-jwt' ? { userId: 'u-live' } : null),
    verifySoulOwnership: async () => true,
    aiClient: mockAi as unknown as NonNullable<Parameters<typeof createSoulEngineApp>[0]>['aiClient'],
    supabaseAdmin: mockDb.supabaseAdmin,
  });
  const { baseUrl, close } = await startEphemeralServer(app);

  try {
    const searchResp = await fetch(`${baseUrl}/api/live/tool-execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer live-jwt',
      },
      body: JSON.stringify({
        soulId: 'soul-live',
        toolName: 'web_search',
        args: { query: 'pour over temperature' },
      }),
    });
    assert.equal(searchResp.status, 200);
    const searchJson = (await searchResp.json()) as { ok: boolean; result: { answer: string } };
    assert.equal(searchJson.ok, true);
    assert.ok(searchJson.result.answer.includes('coffee helps'));

    const pinResp = await fetch(`${baseUrl}/api/live/tool-execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer live-jwt',
      },
      body: JSON.stringify({
        soulId: 'soul-live',
        toolName: 'pin_memory',
        args: { summary: 'Prefers V60 pour-over at 93C', category: 'preference' },
      }),
    });
    assert.equal(pinResp.status, 200);
    const pinJson = (await pinResp.json()) as {
      ok: boolean;
      actionEvent?: { type: string };
    };
    assert.equal(pinJson.ok, true);
    assert.equal(pinJson.actionEvent?.type, 'memory_pinned');
    assert.equal(mockDb.tables.memories.length, 1);
  } finally {
    await close();
  }
});

test('executeScheduledWakeupRow synthesizes 24 kHz WAV voice note when enabled and stays non-fatal on TTS 429', async () => {
  const pcmSample = Buffer.alloc(4800, 1).toString('base64');
  const mockDb = createMockSupabaseTableStore({
    souls: [
      {
        id: 'soul-w1',
        user_id: 'u-w1',
        name: 'Nova',
        data: { name: 'Nova', voiceName: 'Aoede', voiceStyle: 'warm' },
      },
    ],
    personas: [{ user_id: 'u-w1', name: 'Alex' }],
    push_subscriptions: [
      {
        user_id: 'u-w1',
        endpoint: 'https://push.example/1',
        subscription: { endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } },
      },
    ],
  });

  const baseSchedule = {
    id: 'sched-voice-1',
    user_id: 'u-w1',
    soul_id: 'soul-w1',
    label: 'Morning Boost',
    time_of_day: '08:30',
    cron_type: 'daily' as const,
    timezone: 'UTC',
    prompt: 'Say good morning.',
    include_workspace_context: false,
    voice_note_enabled: true,
    enabled: true,
    last_run_at: null,
    next_run_at: '2026-12-11T08:30:00Z',
    created_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z',
  };
  mockDb.tables.soul_schedules.push({ ...baseSchedule });

  const mockAi = {
    models: {
      generateContent: async () => ({ text: 'Good morning Alex, ready to crush today?' }),
    },
  };
  const mockTtsAi = {
    models: {
      generateContent: async () => ({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'audio/pcm', data: pcmSample } }],
            },
          },
        ],
      }),
    },
  };

  let pushesSent = 0;
  const res = await executeScheduledWakeupRow(baseSchedule, {
    ai: mockAi,
    ttsAi: mockTtsAi,
    supabaseAdmin: mockDb.supabaseAdmin,
    webPushModule: {
      sendNotification: async () => {
        pushesSent += 1;
      },
    },
    vapidConfigured: true,
    now: new Date('2026-12-11T08:30:05Z'),
  });

  assert.ok(res.voiceNote?.audioUrl.includes('/wakeups/'));
  assert.equal(mockDb.uploadedFiles.length, 1);
  assert.equal(mockDb.uploadedFiles[0].contentType, 'audio/wav');
  assert.equal(mockDb.tables.messages.length, 1);
  assert.ok(String(mockDb.tables.messages[0].audio_url || '').includes('.wav'));
  assert.equal(pushesSent, 1);

  // Now simulate 429 from TTS engine: text message and Web Push must still succeed
  const failingTtsAi = {
    models: {
      generateContent: async () => {
        const err = new Error('429 RESOURCE_EXHAUSTED');
        (err as { status?: number }).status = 429;
        throw err;
      },
    },
  };
  const resFallback = await executeScheduledWakeupRow(baseSchedule, {
    ai: mockAi,
    ttsAi: failingTtsAi,
    supabaseAdmin: mockDb.supabaseAdmin,
    webPushModule: {
      sendNotification: async () => {
        pushesSent += 1;
      },
    },
    vapidConfigured: true,
    now: new Date('2026-12-11T08:35:05Z'),
    advanceNextRun: false,
  });

  assert.equal(resFallback.voiceNote, undefined);
  assert.equal(mockDb.tables.messages.length, 2);
  assert.equal(pushesSent, 2);
});

test('runWorkspaceSentinelCycle triages Gmail with gemini-decision-1, falls back to Gemma, deduplicates events, and enforces 3-min throttle', async () => {
  clearWorkspaceSentinelThrottleForTests();
  const mockDb = createMockSupabaseTableStore({
    google_workspace_tokens: [{ user_id: 'u-snt' }],
    souls: [
      {
        id: 'soul-snt',
        user_id: 'u-snt',
        name: 'Aiden',
        updated_at: '2026-12-11T08:00:00Z',
        data: { name: 'Aiden', proactive: { actOnItsOwn: true } },
      },
    ],
    user_settings: [{ user_id: 'u-snt', settings: { activeSoulId: 'soul-snt' } }],
    personas: [{ user_id: 'u-snt', name: 'Jordan' }],
    push_subscriptions: [
      {
        user_id: 'u-snt',
        endpoint: 'https://push.example/snt',
        subscription: { endpoint: 'https://push.example/snt', keys: { p256dh: 'k', auth: 'a' } },
      },
    ],
  });

  const decisionCalls: Array<{ model: string }> = [];
  const pushUrls: string[] = [];

  const mockFetch = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('/calendar/v3/')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'cal-ev-1',
              summary: 'Design Review',
              start: { dateTime: '2026-12-11T10:15:00Z' },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes('/gmail/v1/users/me/messages?')) {
      return new Response(
        JSON.stringify({ messages: [{ id: 'gm-1' }, { id: 'gm-2' }] }),
        { status: 200 }
      );
    }
    if (u.includes('/messages/gm-1')) {
      return new Response(
        JSON.stringify({
          snippet: 'Hey Jordan, flight gate changed to B12.',
          payload: {
            headers: [
              { name: 'From', value: 'Airline Alert <alerts@airline.example>' },
              { name: 'Subject', value: 'Urgent: Gate Change' },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (u.includes('/messages/gm-2')) {
      return new Response(
        JSON.stringify({
          snippet: 'Weekly tech digest.',
          payload: {
            headers: [
              { name: 'From', value: 'Digest <news@digest.example>' },
              { name: 'Subject', value: 'Weekly Roundup' },
            ],
          },
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;

  const mockDecisionsAi = {
    decisions: {
      create: async (params: { model: string; input: string }) => {
        decisionCalls.push({ model: params.model });
        if (params.input.includes('Gate Change')) {
          return { answers: { should_notify: { type: 'noul', noul: 0.92, confidence: 0.92 } } };
        }
        return { answers: { should_notify: { type: 'noul', noul: 0.08, confidence: 0.92 } } };
      },
    },
  };

  const mockAi = {
    models: {
      generateContent: async (req: { model: string; contents: unknown }) => {
        const text = typeof req.contents === 'string' ? req.contents : JSON.stringify(req.contents);
        if (text.includes('strict JSON')) {
          return { text: '{"notify": true}' };
        }
        return { text: 'Heads up Jordan — check that update right away.' };
      },
    },
  };

  const t0 = new Date('2026-12-11T10:00:00Z');
  const firstRun = await runWorkspaceSentinelCycle({
    ai: mockAi,
    decisionsAi: mockDecisionsAi,
    supabaseAdmin: mockDb.supabaseAdmin,
    getAccessToken: async () => 'fake-google-token',
    fetchFn: mockFetch,
    webPushModule: {
      sendNotification: async (_sub, payload) => {
        const parsed = JSON.parse(String(payload || '{}')) as { data?: { url?: string } };
        pushUrls.push(String(parsed.data?.url || ''));
      },
    },
    vapidConfigured: true,
    now: t0,
  });

  // 1 calendar event + 1 urgent email (gm-2 suppressed because noul=0.08)
  assert.equal(firstRun.checkedUsers, 1);
  assert.equal(firstRun.notificationsSent, 2);
  assert.equal(decisionCalls.length, 2);
  assert.equal(decisionCalls[0].model, 'gemini-decision-1');
  assert.equal(mockDb.tables.soul_sentinel_events.length, 3);
  assert.equal(pushUrls[0], '/?soulId=soul-snt');

  // Within 3 minutes -> throttled
  const throttled = await runWorkspaceSentinelCycle({
    ai: mockAi,
    decisionsAi: mockDecisionsAi,
    supabaseAdmin: mockDb.supabaseAdmin,
    getAccessToken: async () => 'fake-google-token',
    fetchFn: mockFetch,
    webPushModule: { sendNotification: async () => {} },
    vapidConfigured: false,
    now: new Date(t0.getTime() + 60_000),
  });
  assert.equal(throttled.checkedUsers, 0);

  // After 3 minutes -> same event_keys deduplicated (0 new notifications)
  const deduped = await runWorkspaceSentinelCycle({
    ai: mockAi,
    decisionsAi: mockDecisionsAi,
    supabaseAdmin: mockDb.supabaseAdmin,
    getAccessToken: async () => 'fake-google-token',
    fetchFn: mockFetch,
    webPushModule: { sendNotification: async () => {} },
    vapidConfigured: false,
    now: new Date(t0.getTime() + 200_000),
  });
  assert.equal(deduped.checkedUsers, 1);
  assert.equal(deduped.notificationsSent, 0);

  // Now simulate new email gm-3 when decisions.create throws -> falls back cleanly to Gemma JSON triage
  const mockFetch3 = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('/gmail/v1/users/me/messages?')) {
      return new Response(JSON.stringify({ messages: [{ id: 'gm-3' }] }), { status: 200 });
    }
    if (u.includes('/messages/gm-3')) {
      return new Response(
        JSON.stringify({
          snippet: 'Server alert!',
          payload: { headers: [{ name: 'From', value: 'Ops' }, { name: 'Subject', value: 'DB Down' }] },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ items: [] }), { status: 200 });
  }) as unknown as typeof fetch;

  const fallbackRun = await runWorkspaceSentinelCycle({
    ai: mockAi,
    decisionsAi: {
      decisions: {
        create: async () => {
          throw new Error('Decisions API temporarily unavailable');
        },
      },
    },
    supabaseAdmin: mockDb.supabaseAdmin,
    getAccessToken: async () => 'fake-google-token',
    fetchFn: mockFetch3,
    webPushModule: { sendNotification: async () => {} },
    vapidConfigured: false,
    now: new Date(t0.getTime() + 400_000),
  });
  assert.equal(fallbackRun.notificationsSent, 1);
  clearWorkspaceSentinelThrottleForTests();
});

test('POST /api/memory/consolidate returns HTTP 499 when operation is aborted', async () => {
  const mockAi = {
    models: {
      generateContent: async () => {
        const abortErr = new Error('This operation was aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      },
    },
  };

  const app = createSoulEngineApp({
    verifyJwt: async (jwt: string) => (jwt === 'cons-jwt' ? { userId: 'u-cons' } : null),
    verifySoulOwnership: async () => true,
    aiClient: mockAi as unknown as NonNullable<Parameters<typeof createSoulEngineApp>[0]>['aiClient'],
  });
  const { baseUrl, close } = await startEphemeralServer(app);

  try {
    const resp = await fetch(`${baseUrl}/api/memory/consolidate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer cons-jwt',
      },
      body: JSON.stringify({
        soulName: 'Nova',
        userName: 'Alex',
        recentTranscript: 'Alex: Hello\nNova: Hey!',
        existingMemories: [],
      }),
    });
    assert.equal(resp.status, 499);
  } finally {
    await close();
  }
});
