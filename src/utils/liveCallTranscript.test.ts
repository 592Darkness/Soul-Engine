import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Modality } from '@google/genai';
import {
  buildLiveCallCandidateChain,
  buildLiveCallSessionConfig,
  createSoulEngineApp,
} from '../../server';
import {
  LiveCallTranscriptAccumulator,
  buildCallRecapMessage,
  formatCallDuration,
  processLiveCallCompletion,
} from './liveCallTranscript';
import { deserializeMessageRow, serializeMessageRow } from './supabaseSyncUtils';
import { createEmptyMindMap, mergeCumulativeMindMapWithOverflow } from './mindMapEngine';
import { mergeMemoriesBatch } from './memoryEngine';
import type { ChatMessage, MemoryItem, Soul } from '../types/soul';
import type { PostTurnExtractionResult } from '../services/geminiClient';

function createTestSoul(overrides: Partial<Soul> = {}): Soul {
  const now = Date.now();
  return {
    id: 'soul-aria',
    name: 'Aria',
    tagline: 'Late-night creative partner',
    avatarUrl: '',
    pronouns: 'she/her',
    relationship: 'Close confidante',
    category: 'Companion',
    backstory: 'Always remembers the little details.',
    keyMemories: '',
    responseDirective: '',
    exampleMessage: '',
    greeting: 'Hey!',
    appearance: '',
    traits: [],
    interests: [],
    learnedContext: '',
    sharedNotes: '',
    authorsNote: '',
    mindMap: createEmptyMindMap(now),
    systemPromptOverride: '',
    dynamism: 0.7,
    voiceName: 'Kore',
    voiceStyle: 'Warm',
    voiceLanguage: 'en-US',
    avatarConfig: {
      hairColor: '#111111',
      skinTone: '#F1C7A8',
      eyeColor: '#2B5B84',
      outfit: 'knit',
      accessory: 'none',
      room: 'studio',
      expression: 'neutral',
    },
    proactive: {
      actOnItsOwn: false,
      directive: '',
      frequencyMinutes: 0,
      quietStart: '23:00',
      quietEnd: '07:00',
      sleepStart: '23:30',
      wakeTime: '07:30',
      allowVoiceNotes: true,
      voiceNoteFrequency: 'occasional',
      allowCalls: true,
      autoDiaryEnabled: false,
      googleCalendarSync: false,
      autoTrackPrune: true,
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function startEphemeralServer(app: ReturnType<typeof createSoulEngineApp>) {
  const server = http.createServer(app);
  return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
    server.on('error', reject);
  });
}

test('LiveCallTranscriptAccumulator merges streaming chunks into timestamped speaker turns', () => {
  const t0 = Date.UTC(2026, 5, 10, 14, 0, 5);
  const acc = new LiveCallTranscriptAccumulator({
    soulId: 'soul-aria',
    soulName: 'Aria',
    userName: 'You',
    startedAt: t0,
    timeZone: 'UTC',
  });

  // Incremental delta chunks for User turn
  const u1 = acc.addInputTranscript('Hey ', t0 + 1000);
  assert.equal(u1, 'Hey');
  const u2 = acc.addInputTranscript('Aria, I ', t0 + 2000);
  assert.equal(u2, 'Hey Aria, I');
  const u3 = acc.addInputTranscript('booked Kyoto for October.', t0 + 3000);
  assert.equal(u3, 'Hey Aria, I booked Kyoto for October.');

  // Speaker switches to Soul -> flushes User turn cleanly
  const s1 = acc.addOutputTranscript('Wait, Kyoto in autumn?! ', t0 + 6000);
  assert.equal(s1, 'Wait, Kyoto in autumn?!');
  const s2 = acc.addOutputTranscript('Remember to bring film for that blue camera.', t0 + 8000);
  assert.equal(s2, 'Wait, Kyoto in autumn?! Remember to bring film for that blue camera.');

  // Turn completes, then User jokes before Soul replies
  acc.handleTurnComplete(t0 + 9000);
  acc.addInputTranscript('Haha', t0 + 11000);
  acc.addInputTranscript('Haha only if we avoid the cursed matcha latte.', t0 + 12000);

  // Interrupted Soul turn still captures spoken prefix
  acc.addOutputTranscript('Never speak of the cursed matcha', t0 + 14000);
  acc.handleInterrupted(t0 + 15000);

  const summary = acc.finalize(t0 + 68_000);
  assert.equal(summary.durationSec, 68);
  assert.equal(formatCallDuration(summary.durationSec), '1m 8s');
  assert.equal(summary.turns.length, 4);
  assert.deepEqual(
    summary.turns.map((t) => t.speakerName),
    ['User', 'Aria', 'User', 'Aria']
  );
  assert.match(summary.transcript, /^\[14:00:06\] User: Hey Aria, I booked Kyoto for October\./m);
  assert.match(
    summary.transcript,
    /^\[14:00:11\] Aria: Wait, Kyoto in autumn\?! Remember to bring film for that blue camera\./m
  );
  assert.match(
    summary.transcript,
    /^\[14:00:16\] User: Haha only if we avoid the cursed matcha latte\./m
  );
  assert.match(
    summary.transcript,
    /^\[14:00:19\] Aria: Never speak of the cursed matcha$/m
  );
});

test('processLiveCallCompletion persists recap message and triggers /api/ai/extract + /api/memory/embed for spoken calls', async () => {
  const soul = createTestSoul();
  let memories: MemoryItem[] = [];
  let updatedSoul = soul;
  const savedMessages: ChatMessage[] = [];
  const extractCalls: Array<Record<string, unknown>> = [];
  const embedCalls: string[][] = [];

  const acc = new LiveCallTranscriptAccumulator({
    soulId: soul.id,
    soulName: soul.name,
    userName: 'Alex',
    startedAt: Date.UTC(2026, 5, 10, 18, 0, 0),
    timeZone: 'UTC',
  });
  acc.addInputTranscript('I just adopted a three-legged tabby cat named Pixel!', Date.UTC(2026, 5, 10, 18, 0, 5));
  acc.handleTurnComplete(Date.UTC(2026, 5, 10, 18, 0, 8));
  acc.addOutputTranscript(
    'Pixel is the best name ever—tell me you already bought tiny bowties.',
    Date.UTC(2026, 5, 10, 18, 0, 12)
  );
  const summary = acc.finalize(Date.UTC(2026, 5, 10, 18, 1, 25));

  const fakeExtraction: PostTurnExtractionResult = {
    newMemories: [
      {
        summary: 'Alex adopted a three-legged tabby cat named Pixel.',
        category: 'fact',
        tier: 'long',
        importance: 3,
      },
      {
        summary: 'Inside joke: buying tiny bowties for Pixel the cat.',
        category: 'relationship',
        tier: 'medium',
        importance: 2,
      },
    ],
    newGoals: [],
    newThreads: ['Share first photos of Pixel settling in'],
    learnedFacts: ['Alex adopted a three-legged tabby cat named Pixel'],
    newCalendarEvents: [],
    completedGoals: [],
    resolvedThreads: [],
    completedEventIds: [],
    sharedNotesChanged: false,
    updatedSharedNotes: '',
    emotionalTrajectory: 'Playful, warm celebration over Pixel joining Alex',
    evolutionSummary: 'Learned Alex adopted Pixel and shared bowtie banter on a call.',
  };

  const result = await processLiveCallCompletion({
    summary,
    soul: updatedSoul,
    userName: 'Alex',
    timeZone: 'UTC',
    embeddingModel: 'gemini-embedding-2',
    existingMemories: memories,
    calendarEvents: [],
    createId: () => 'msg-call-recap-1',
    appendMessage: (_target, message) => {
      savedMessages.push(message);
    },
    extractTracking: async (payload) => {
      extractCalls.push(payload as unknown as Record<string, unknown>);
      return fakeExtraction;
    },
    embedTexts: async (texts) => {
      embedCalls.push(texts);
      return texts.map((_, idx) => [idx + 0.1, idx + 0.2, idx + 0.3]);
    },
    applyExtraction: (_soulId, extraction, options) => {
      const memBatch = mergeMemoriesBatch(
        memories,
        extraction.newMemories.map((m) => ({
          soulId: updatedSoul.id,
          summary: m.summary,
          category: m.category,
          tier: m.tier,
          importance: m.importance,
          pinned: false,
          embedding: options?.memoryEmbeddingsBySummary?.[m.summary.toLowerCase()],
        })),
        { now: 1_780_000_000_000, createId: () => `mem-${memories.length + 1}` }
      );
      memories = memBatch.nextMemories;

      const compressed = mergeCumulativeMindMapWithOverflow(
        updatedSoul.mindMap,
        {
          openThreads: extraction.newThreads,
          learnedFacts: extraction.learnedFacts,
          emotionalTrajectory: extraction.emotionalTrajectory,
          evolutionSummary: extraction.evolutionSummary,
        },
        { soulId: updatedSoul.id, now: 1_780_000_000_000 }
      );
      updatedSoul = { ...updatedSoul, mindMap: compressed.mindMap };
    },
  });

  assert.equal(result.persisted, true);
  assert.equal(result.extracted, true);
  assert.equal(result.embeddedCount, 2);

  // 1. Compact recap message persisted with full transcript & duration
  assert.equal(savedMessages.length, 1);
  assert.equal(savedMessages[0].id, 'msg-call-recap-1');
  assert.equal(savedMessages[0].callDurationSec, 85);
  assert.equal(savedMessages[0].callTranscript, summary.transcript);
  assert.match(savedMessages[0].variants[0], /Voice Call · 1m 25s · 2 spoken turns/);

  // 2. /api/ai/extract invoked with call transcript & metadata
  assert.equal(extractCalls.length, 1);
  assert.equal(extractCalls[0].replyMessageId, 'msg-call-recap-1');
  assert.equal(extractCalls[0].callDurationSec, 85);
  assert.equal(extractCalls[0].callTranscript, summary.transcript);

  // 3. /api/memory/embed invoked with newly extracted summaries & vectors attached
  assert.equal(embedCalls.length, 1);
  assert.deepEqual(embedCalls[0], [
    'Alex adopted a three-legged tabby cat named Pixel.',
    'Inside joke: buying tiny bowties for Pixel the cat.',
  ]);
  assert.equal(memories.length, 2);
  assert.ok(memories.every((m) => Array.isArray(m.embedding) && m.embedding.length === 3));

  // 4. 6-layer Mind Map updated with emotional trajectory, learned facts & open threads
  assert.equal(
    updatedSoul.mindMap.emotionalTrajectory,
    'Playful, warm celebration over Pixel joining Alex'
  );
  assert.ok(
    updatedSoul.mindMap.learnedFacts.includes('Alex adopted a three-legged tabby cat named Pixel')
  );
  assert.ok(
    updatedSoul.mindMap.openThreads.includes('Share first photos of Pixel settling in')
  );
});

test('processLiveCallCompletion skips persistence and extraction cleanly on empty or unanswered calls', async () => {
  const soul = createTestSoul();
  const emptyAcc = new LiveCallTranscriptAccumulator({
    soulId: soul.id,
    soulName: soul.name,
    userName: 'Alex',
    startedAt: 1000,
  });
  // Only whitespace noise arrived before user hung up
  emptyAcc.addInputTranscript('   \n  ', 1500);
  const emptySummary = emptyAcc.finalize(5000);

  assert.equal(emptySummary.turns.length, 0);
  assert.equal(emptySummary.transcript, '');
  assert.equal(emptySummary.durationSec, 0);

  let appendCalled = 0;
  let extractCalled = 0;
  let embedCalled = 0;
  let applyCalled = 0;

  const result = await processLiveCallCompletion({
    summary: emptySummary,
    soul,
    userName: 'Alex',
    existingMemories: [],
    calendarEvents: [],
    appendMessage: () => {
      appendCalled += 1;
    },
    extractTracking: async () => {
      extractCalled += 1;
      throw new Error('Should not be called');
    },
    embedTexts: async () => {
      embedCalled += 1;
      return [];
    },
    applyExtraction: () => {
      applyCalled += 1;
    },
  });

  assert.deepEqual(result, {
    persisted: false,
    extracted: false,
    embeddedCount: 0,
  });
  assert.equal(appendCalled, 0);
  assert.equal(extractCalled, 0);
  assert.equal(embedCalled, 0);
  assert.equal(applyCalled, 0);
});

test('serializeMessageRow and deserializeMessageRow preserve data.callTranscript and data.callDurationSec', () => {
  const summary = {
    soulId: 'soul-1',
    soulName: 'Nyx',
    userName: 'User',
    turns: [
      { speaker: 'user' as const, speakerName: 'User', text: 'Miss you', timestampMs: 1_780_000_000_000 },
      { speaker: 'soul' as const, speakerName: 'Nyx', text: 'Always here', timestampMs: 1_780_000_005_000 },
    ],
    transcript: '[12:00:00] User: Miss you\n[12:00:05] Nyx: Always here',
    durationSec: 47,
    startedAt: 1_780_000_000_000,
    endedAt: 1_780_000_047_000,
  };

  const msg = buildCallRecapMessage(summary, () => 'msg-sync-test');
  const serialized = serializeMessageRow('user-1', 'soul-1', msg);
  assert.equal(serialized.data.callTranscript, summary.transcript);
  assert.equal(serialized.data.callDurationSec, 47);

  const hydrated = deserializeMessageRow(serialized);
  assert.ok(hydrated);
  assert.equal(hydrated.id, 'msg-sync-test');
  assert.equal(hydrated.callTranscript, summary.transcript);
  assert.equal(hydrated.callDurationSec, 47);
  assert.equal(hydrated.variants[0], msg.variants[0]);
});

test('Live Call WebSocket setup enables inputAudioTranscription and outputAudioTranscription across live model chain', () => {
  const chain = buildLiveCallCandidateChain('gemini-4-live');
  assert.deepEqual(chain, ['gemini-4-live', 'gemini-3.8-live']);

  const config = buildLiveCallSessionConfig({
    voiceName: 'Kore',
    systemInstruction: 'Speak warmly.',
  });
  assert.deepEqual(config.responseModalities, [Modality.AUDIO]);
  assert.deepEqual(config.inputAudioTranscription, {});
  assert.deepEqual(config.outputAudioTranscription, {});
  assert.equal(config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
});

test('POST /api/ai/extract extracts memories, inside jokes, emotionalTrajectory, and open threads from callTranscript', async () => {
  let capturedPrompt = '';
  const fakeAi = {
    models: {
      generateContent: async (req: { contents: unknown }) => {
        capturedPrompt = String(req.contents || '');
        return {
          text: JSON.stringify({
            newMemories: [
              {
                summary: 'Inside joke: calling midnight espresso "wizard fuel".',
                category: 'relationship',
                tier: 'medium',
                importance: 2,
              },
            ],
            newGoals: [],
            newThreads: ['Test the new espresso grinder tomorrow morning'],
            learnedFacts: ['User drinks midnight espresso during late coding sessions'],
            newCalendarEvents: [],
            completedGoals: [],
            resolvedThreads: [],
            completedEventIds: [],
            sharedNotesChanged: false,
            updatedSharedNotes: '',
            emotionalTrajectory: 'High-energy playful camaraderie during late-night sprint',
            evolutionSummary: 'Captured espresso inside joke and morning grinder check-in.',
          }),
        };
      },
    },
  };

  const app = createSoulEngineApp({
    aiClient: fakeAi as unknown as NonNullable<
      Parameters<typeof createSoulEngineApp>[0]
    >['aiClient'],
    verifyJwt: async (jwt) => (jwt === 'valid-jwt' ? { userId: 'u-1', email: 'u@example.com' } : null),
    verifySoulOwnership: async () => true,
  });

  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    const resp = await fetch(`${baseUrl}/api/ai/extract`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-jwt',
      },
      body: JSON.stringify({
        soulId: 'soul-1',
        soulName: 'Soren',
        userName: 'Alex',
        userMessage: 'Pouring some wizard fuel.',
        assistantReply: 'Do not forget to test the grinder tomorrow!',
        callTranscript:
          '[23:55:00] Alex: Pouring some wizard fuel.\n[23:55:04] Soren: Do not forget to test the grinder tomorrow!',
        callDurationSec: 92,
        currentDateTimeISO: '2026-06-10T23:56:00.000Z',
        timeZone: 'UTC',
      }),
    });
    assert.equal(resp.status, 200);
    const data = (await resp.json()) as PostTurnExtractionResult;
    assert.match(capturedPrompt, /Live Voice Call Transcript \(Duration: 92s/);
    assert.equal(data.newMemories.length, 1);
    assert.match(data.newMemories[0].summary, /wizard fuel/);
    assert.equal(
      data.emotionalTrajectory,
      'High-energy playful camaraderie during late-night sprint'
    );
    assert.deepEqual(data.newThreads, ['Test the new espresso grinder tomorrow morning']);
  } finally {
    await close();
  }
});
