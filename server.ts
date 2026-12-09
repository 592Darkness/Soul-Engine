import express from 'express';
import http from 'http';
import crypto from 'crypto';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as webPush from 'web-push';
import { WebSocketServer, WebSocket } from 'ws';
import {
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  ThinkingLevel,
  Type,
} from '@google/genai';
import * as cheerio from 'cheerio';
import {
  FatalApiError,
  formatGeminiErrorPayload,
  isAbortError,
  withAutoRetry,
} from './src/utils/retryEngine';
import {
  fetchWithSsrfProtection,
  sanitizeOutgoingHeaders,
  validateExternalHttpUrl,
} from './src/utils/ssrfGuard';
import {
  ALL_VOICE_IDS,
  getVoiceMeta,
  normalizeCoreVoice,
} from './src/constants/geminiVoices';
import {
  DEFAULT_TEXT_MODEL,
  TEXT_GENERATION_MODELS,
} from './src/constants/modelRegistry';
import {
  createWorkspaceServerDeps,
  exchangeWorkspaceCodeForUser,
  extractBearerJwt,
  getOrRefreshWorkspaceTokenForUser,
  getSupabaseAdminClient,
  proxyWorkspaceApiForUser,
  revokeWorkspaceTokensForUser,
  stripWorkspaceSecretsFromClientResponse,
  verifySupabaseUserJwt,
  type WorkspaceServerDeps,
} from './src/utils/googleWorkspaceServer';
import { startAutonomousHeartbeatLoop } from './src/utils/autonomousHeartbeat';
import { isRateLimitOrQuotaError } from './src/utils/ttsModelFallback';
import {
  getOrRunTurnExtraction,
  persistPostTurnExtractionToSupabase,
  runPostTurnExtractionModel,
  triggerServerAsyncPostTurnExtraction,
  type PostTurnExtractionPayload,
} from './src/utils/serverPostTurnExtractor';
import {
  synthesizeLockedVoiceWav,
  uploadVoiceNoteWavToSupabaseStorage,
} from './src/utils/serverVoiceSynthesis';
import {
  extractVoiceNoteDirective,
  getVoiceNoteFrequencyProbability,
  normalizeVoiceNoteFrequency,
  stripStreamingVoiceNoteMarker,
  stripVoiceNoteTags,
} from './src/utils/voiceNoteTriggers';
import { startWorkspacePollerLoop } from './src/utils/workspacePoller';
import {
  UNTRUSTED_DATA_SYSTEM_RULE,
  wrapUntrustedExternalData,
} from './src/utils/promptSanitizer';
import {
  createCorsMiddleware,
  createRateLimitMiddleware,
  createSecurityHeadersMiddleware,
  isOriginAllowed,
  parseAllowedOrigins,
  sanitizeErrorMessage,
  signOAuthStateToken,
  SlidingWindowRateLimiter,
  validateAudioBase64Payload,
  validateChatRequestPayload,
  verifyOAuthStateToken,
} from './src/utils/serverSecurity';
import type { VoiceNoteAttachment } from './src/types/soul';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const IS_PRODUCTION =
  process.env.NODE_ENV === 'production' ||
  Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PUBLIC_DOMAIN);
const PORT = IS_PRODUCTION ? Number(process.env.PORT || 3000) : 3000;
const DEFAULT_CHAT_MODEL = DEFAULT_TEXT_MODEL;
const ALLOWED_CHAT_MODELS = new Set<string>(TEXT_GENERATION_MODELS.map((m) => m.id));
const VALID_VOICES = ALL_VOICE_IDS;
const STREAM_FALLBACK_MODEL = 'gemini-3.1-flash-lite';

const MULTIMODAL_JSON_PATHS = new Set([
  '/api/ai/chat',
  '/api/chat/stream',
  '/api/voice-clone-analyze',
  '/api/transcribe',
]);

const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/push/vapid-public-key',
  '/api/pwa/distribution',
]);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
    retryOptions: { attempts: 1 },
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
    retryOptions: { attempts: 1 },
  },
});

const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

function formatApiError(err: unknown): { status: number; message: string } {
  const formatted = formatGeminiErrorPayload(err, Boolean(process.env.GEMINI_API_KEY));
  return {
    status: formatted.status,
    message: sanitizeErrorMessage(formatted.message),
  };
}

function resolveThinkingLevel(
  model: string,
  requested?: string
): ThinkingLevel | undefined {
  if (model.startsWith('gemma-')) {
    return undefined;
  }
  if (model === 'gemini-3.1-flash-lite' || model === 'gemini-3.5-flash-lite') {
    return ThinkingLevel.MINIMAL;
  }
  if (requested === 'HIGH') return ThinkingLevel.HIGH;
  if (requested === 'MEDIUM') return ThinkingLevel.MEDIUM;
  return ThinkingLevel.LOW;
}

function extractHttpStatus(err: unknown): number {
  if (!err || typeof err !== 'object') return 0;
  return Number(
    (err as { status?: unknown; statusCode?: unknown; httpStatus?: unknown }).status ??
      (err as { statusCode?: unknown }).statusCode ??
      (err as { httpStatus?: unknown }).httpStatus ??
      0
  );
}

function isStreamModelOrConfigError(err: unknown): boolean {
  if (!err) return false;
  const status = extractHttpStatus(err);
  const msg = err instanceof Error ? err.message : String(err);
  return (
    status === 404 ||
    status === 400 ||
    /\b404\b|not[ _]?found|INVALID_ARGUMENT|unsupported model/i.test(msg)
  );
}

function isAuthError(err: unknown): boolean {
  const status = extractHttpStatus(err);
  const msg = err instanceof Error ? err.message : String(err);
  return (
    status === 401 ||
    status === 403 ||
    /PERMISSION_DENIED|API_KEY_INVALID|invalid api key|api key was rejected/i.test(msg)
  );
}

function extractResponseText(response: {
  text?: string;
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
  }>;
}): string {
  if (typeof response.text === 'string' && response.text.trim()) {
    return response.text;
  }
  const parts = response.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

function parseStructuredJsonObject(response: {
  text?: string;
  candidates?: Array<{
    finishReason?: unknown;
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
  }>;
  promptFeedback?: { blockReason?: unknown };
}): Record<string, unknown> | null {
  const raw = extractResponseText(response);
  if (!raw || !raw.trim()) return null;
  try {
    const cleaned = stripJsonCodeFences(raw);
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

const FULL_SOUL_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    name: { type: Type.STRING },
    aliases: { type: Type.STRING },
    agePresence: { type: Type.STRING },
    tagline: { type: Type.STRING },
    pronouns: { type: Type.STRING },
    relationship: { type: Type.STRING },
    category: { type: Type.STRING },
    appearance: { type: Type.STRING },
    backstory: { type: Type.STRING },
    worldview: { type: Type.STRING },
    astrologySign: { type: Type.STRING },
    temperament: { type: Type.STRING },
    shadowTraits: { type: Type.STRING },
    keyMemories: { type: Type.STRING },
    responseDirective: { type: Type.STRING },
    exampleMessage: { type: Type.STRING },
    greeting: { type: Type.STRING },
    systemPromptOverride: { type: Type.STRING },
    dynamism: { type: Type.NUMBER },
    voiceName: { type: Type.STRING },
    voiceStyle: { type: Type.STRING },
    voiceLanguage: { type: Type.STRING },
    traits: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          locked: { type: Type.BOOLEAN },
        },
        required: ['label', 'locked'],
      },
    },
    interests: { type: Type.ARRAY, items: { type: Type.STRING } },
    psychology: {
      type: Type.OBJECT,
      properties: {
        emotionalBaseline: { type: Type.STRING },
        attachmentStyle: { type: Type.STRING },
        triggers: { type: Type.STRING },
        stressResponse: { type: Type.STRING },
        copingMechanisms: { type: Type.STRING },
        vices: { type: Type.STRING },
        lovesObsessions: { type: Type.STRING },
        petPeeves: { type: Type.STRING },
        hardBoundaries: { type: Type.STRING },
      },
      required: [
        'emotionalBaseline',
        'attachmentStyle',
        'triggers',
        'stressResponse',
        'copingMechanisms',
        'vices',
        'lovesObsessions',
        'petPeeves',
        'hardBoundaries',
      ],
    },
    cadence: {
      type: Type.OBJECT,
      properties: {
        capitalization: { type: Type.STRING },
        punctuation: { type: Type.STRING },
        slangLevel: { type: Type.STRING },
        messageLength: { type: Type.STRING },
        emojiRestraint: { type: Type.STRING },
        humorStyle: { type: Type.STRING },
        emotionalReactivity: { type: Type.STRING },
        signatureMannerisms: { type: Type.STRING },
      },
      required: [
        'capitalization',
        'punctuation',
        'slangLevel',
        'messageLength',
        'emojiRestraint',
        'humorStyle',
        'emotionalReactivity',
        'signatureMannerisms',
      ],
    },
    avatarConfig: {
      type: Type.OBJECT,
      properties: {
        hairColor: { type: Type.STRING },
        skinTone: { type: Type.STRING },
        eyeColor: { type: Type.STRING },
        outfit: { type: Type.STRING },
        accessory: { type: Type.STRING },
        room: { type: Type.STRING },
        expression: { type: Type.STRING },
      },
      required: ['hairColor', 'skinTone', 'eyeColor', 'outfit', 'accessory', 'room', 'expression'],
    },
    proactive: {
      type: Type.OBJECT,
      properties: {
        actOnItsOwn: { type: Type.BOOLEAN },
        directive: { type: Type.STRING },
        sleepStart: { type: Type.STRING },
        wakeTime: { type: Type.STRING },
        quietStart: { type: Type.STRING },
        quietEnd: { type: Type.STRING },
        autoDiaryEnabled: { type: Type.BOOLEAN },
      },
      required: ['actOnItsOwn', 'directive', 'sleepStart', 'wakeTime', 'quietStart', 'quietEnd', 'autoDiaryEnabled'],
    },
    mindMap: {
      type: Type.OBJECT,
      properties: {
        coreBeliefs: { type: Type.ARRAY, items: { type: Type.STRING } },
        emotionalTrajectory: { type: Type.STRING },
        activeGoals: { type: Type.ARRAY, items: { type: Type.STRING } },
        relationshipDynamic: { type: Type.STRING },
        openThreads: { type: Type.ARRAY, items: { type: Type.STRING } },
        learnedFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: [
        'coreBeliefs',
        'emotionalTrajectory',
        'activeGoals',
        'relationshipDynamic',
        'openThreads',
        'learnedFacts',
      ],
    },
  },
  required: [
    'name',
    'tagline',
    'pronouns',
    'relationship',
    'category',
    'appearance',
    'backstory',
    'keyMemories',
    'responseDirective',
    'exampleMessage',
    'greeting',
    'systemPromptOverride',
    'dynamism',
    'voiceName',
    'voiceStyle',
    'voiceLanguage',
    'traits',
    'interests',
    'psychology',
    'cadence',
    'avatarConfig',
    'proactive',
    'mindMap',
  ],
};

function getTwaAssetLinksConfig() {
  const packageName = (
    process.env.TWA_PACKAGE_NAME ||
    process.env.ANDROID_PACKAGE_NAME ||
    ''
  ).trim();
  const rawFingerprints =
    process.env.TWA_SHA256_FINGERPRINTS ||
    process.env.ANDROID_SHA256_FINGERPRINTS ||
    '';
  const fingerprints = rawFingerprints
    .split(/[,\s]+/)
    .map((fp) => fp.trim().toUpperCase())
    .filter((fp) => /^[0-9A-F:]{64,95}$/.test(fp));
  return { packageName, fingerprints };
}

function getLocalApkPath(): string | null {
  const candidates = [
    path.resolve(__dirname, 'public', 'downloads', 'soul-engine.apk'),
    path.resolve(__dirname, 'dist', 'downloads', 'soul-engine.apk'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

// ============================================================================
// Community Souls Feed & Invite Rooms State
// ============================================================================
interface CommunitySoulCard {
  id: string;
  featured: boolean;
  authorUserId: string;
  author: string;
  likes: number;
  downloads: number;
  soul: Record<string, unknown>;
}

interface RoomParticipant {
  clientId: string;
  userId: string;
  name: string;
  joinedAt: number;
}

interface RoomMessage {
  id: string;
  senderType: 'human' | 'soul';
  senderName: string;
  soulId?: string;
  text: string;
  createdAt: number;
}

interface MultiUserRoom {
  code: string;
  title: string;
  hostUserId: string;
  hostName: string;
  createdAt: number;
  participants: Map<string, RoomParticipant>;
  sockets: Map<string, WebSocket>;
  messages: RoomMessage[];
}

function serializeRoomState(room: MultiUserRoom) {
  return {
    type: 'room:state',
    code: room.code,
    title: room.title,
    hostName: room.hostName,
    participants: Array.from(room.participants.values()).map((p) => ({
      clientId: p.clientId,
      name: p.name,
      joinedAt: p.joinedAt,
    })),
    messages: room.messages.slice(-80),
  };
}

function broadcastRoom(room: MultiUserRoom, payload: Record<string, unknown>) {
  const json = JSON.stringify(payload);
  for (const sock of room.sockets.values()) {
    if (sock.readyState === WebSocket.OPEN) {
      sock.send(json);
    }
  }
}

interface ChatRequestBody {
  model?: string;
  chatModel?: string;
  visionModel?: string;
  thinkingMode?: string;
  systemInstruction?: string;
  contents?: Array<{
    role: 'user' | 'model';
    parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
  }>;
  webSearchEnabled?: boolean;
  hasUrls?: boolean;
  stream?: boolean;
  soulId?: string;
  soulName?: string;
  userName?: string;
  userMessage?: string;
  replyMessageId?: string;
  timeZone?: string;
  skipExtraction?: boolean;
  voiceName?: string;
  ttsModel?: string;
  allowVoiceNotes?: boolean;
  voiceNoteFrequency?: string;
  isOoc?: boolean;
  skipVoiceNote?: boolean;
}

function hasMultimodalImageParts(contents: ChatRequestBody['contents']): boolean {
  if (!Array.isArray(contents)) return false;
  return contents.some(
    (turn) =>
      Array.isArray(turn?.parts) &&
      turn.parts.some(
        (p) =>
          Boolean(p?.inlineData?.data) &&
          String(p?.inlineData?.mimeType || '').toLowerCase().startsWith('image/')
      )
  );
}

let vapidKeys = {
  publicKey: process.env.VAPID_PUBLIC_KEY || '',
  privateKey: process.env.VAPID_PRIVATE_KEY || '',
};

if (!vapidKeys.publicKey || !vapidKeys.privateKey) {
  try {
    const generated = webPush.generateVAPIDKeys();
    vapidKeys = {
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
    };
    console.log('[WebPush] Using auto-generated ephemeral VAPID keys.');
  } catch (err) {
    console.warn('[WebPush] Could not generate VAPID keys:', err);
  }
}

try {
  if (vapidKeys.publicKey && vapidKeys.privateKey) {
    webPush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:support@soulengine.app',
      vapidKeys.publicKey,
      vapidKeys.privateKey
    );
  }
} catch (err) {
  console.error('[WebPush] Failed to set VAPID details:', err);
}

export interface VerifiedRequestUser {
  userId: string;
  email?: string;
  supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdminClient>> | null;
}

export interface SoulEngineAppDeps {
  verifyJwt?: (jwt: string) => Promise<{ userId: string; email?: string } | null>;
  getSupabaseAdmin?: () => NonNullable<ReturnType<typeof getSupabaseAdminClient>> | null;
  verifySoulOwnership?: (
    userId: string,
    soulId: string,
    supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdminClient>> | null
  ) => Promise<boolean>;
  allowedOrigins?: Set<string>;
  rateLimiter?: SlidingWindowRateLimiter;
  rateLimitNow?: () => number;
  oauthStateSecret?: string;
  workspaceDepsFactory?: () => { deps: WorkspaceServerDeps | null; configError?: string };
  webPushModule?: typeof webPush;
  aiClient?: GoogleGenAI;
  ttsAiClient?: GoogleGenAI;
  externalFetch?: typeof fetch;
}

export function createSoulEngineApp(deps?: SoulEngineAppDeps) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const allowedOrigins = deps?.allowedOrigins || parseAllowedOrigins(process.env);
  const limiter = deps?.rateLimiter || new SlidingWindowRateLimiter();
  const activeAi = deps?.aiClient || ai;
  const activeTtsAi = deps?.ttsAiClient || ttsAi;
  const activeWebPush = deps?.webPushModule || webPush;
  const getAdmin = deps?.getSupabaseAdmin || (() => getSupabaseAdminClient());

  const verifyJwtFn =
    deps?.verifyJwt ||
    (async (jwt: string) => {
      const admin = getAdmin();
      if (!admin) return null;
      return verifySupabaseUserJwt(admin, jwt);
    });

  const verifySoulOwnershipFn =
    deps?.verifySoulOwnership ||
    (async (
      userId: string,
      soulId: string,
      supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdminClient>> | null
    ) => {
      if (!supabaseAdmin || !soulId) return false;
      const { data, error } = await supabaseAdmin
        .from('souls')
        .select('id')
        .eq('user_id', userId)
        .eq('id', soulId)
        .maybeSingle();
      return !error && Boolean(data?.id);
    });

  const workspaceDepsFn = deps?.workspaceDepsFactory || (() => createWorkspaceServerDeps());
  const communityFeed: CommunitySoulCard[] = [];
  const activeRooms = new Map<string, MultiUserRoom>();

  // Security Headers & Locked-Down CORS
  app.use(createSecurityHeadersMiddleware());
  app.use(createCorsMiddleware(allowedOrigins));

  // Route-scoped JSON body size limits (<= 1 MB standard, bounded 10 MB only on multimodal routes)
  const standardJsonParser = express.json({ limit: '1mb' });
  const multimodalJsonParser = express.json({ limit: '10mb' });
  app.use((req, res, next) => {
    if (MULTIMODAL_JSON_PATHS.has(req.path)) {
      return multimodalJsonParser(req, res, next);
    }
    return standardJsonParser(req, res, next);
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!err) return next();
      const status = Number(
        (err as { status?: unknown; statusCode?: unknown }).status ??
          (err as { statusCode?: unknown }).statusCode ??
          400
      );
      if (status === 413 || (err as { type?: string }).type === 'entity.too.large') {
        res.status(413).json({ error: 'Request payload exceeds maximum allowed size limit.' });
        return;
      }
      if (status === 400 || (err as { type?: string }).type === 'entity.parse.failed') {
        res.status(400).json({ error: 'Malformed JSON request body.' });
        return;
      }
      res.status(500).json({ error: sanitizeErrorMessage(err) });
    }
  );

  // Strict JWT authentication guard for all /api/* routes (except explicit public endpoints)
  const requireAuth: express.RequestHandler = async (req, res, next) => {
    if (res.locals.verifiedUserId) {
      next();
      return;
    }

    const jwt = extractBearerJwt(req.headers.authorization);
    if (!jwt) {
      res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
      return;
    }

    const supabaseAdmin = getAdmin();
    if (!deps?.verifyJwt && !supabaseAdmin) {
      res.status(503).json({ error: 'Server authentication service is not configured.' });
      return;
    }

    const verified = await verifyJwtFn(jwt);
    if (!verified?.userId) {
      res.status(401).json({ error: 'Invalid or expired authentication token.' });
      return;
    }

    res.locals.verifiedUserId = verified.userId;
    res.locals.verifiedUserEmail = verified.email;
    res.locals.supabaseAdmin = supabaseAdmin;
    next();
  };

  app.use((req, res, next) => {
    if (!req.path.startsWith('/api')) {
      next();
      return;
    }
    if (req.method === 'GET' && PUBLIC_API_PATHS.has(req.path)) {
      next();
      return;
    }
    void requireAuth(req, res, next);
  });

  // Per-user sliding-window rate limiters
  const chatRateLimit = createRateLimitMiddleware({
    limiter,
    bucketName: 'ai-chat',
    maxRequests: 30,
    windowMs: 60_000,
    now: deps?.rateLimitNow,
  });
  const ttsRateLimit = createRateLimitMiddleware({
    limiter,
    bucketName: 'ai-tts',
    maxRequests: 20,
    windowMs: 60_000,
    now: deps?.rateLimitNow,
  });
  const extractRateLimit = createRateLimitMiddleware({
    limiter,
    bucketName: 'ai-extract',
    maxRequests: 30,
    windowMs: 60_000,
    now: deps?.rateLimitNow,
  });
  const pushRateLimit = createRateLimitMiddleware({
    limiter,
    bucketName: 'push',
    maxRequests: 15,
    windowMs: 60_000,
    now: deps?.rateLimitNow,
  });
  const workspaceRateLimit = createRateLimitMiddleware({
    limiter,
    bucketName: 'google-workspace',
    maxRequests: 30,
    windowMs: 60_000,
    now: deps?.rateLimitNow,
  });
  const standardApiRateLimit = createRateLimitMiddleware({
    limiter,
    bucketName: 'api-standard',
    maxRequests: 30,
    windowMs: 60_000,
    now: deps?.rateLimitNow,
  });

  function getVerifiedUser(res: express.Response): VerifiedRequestUser {
    return {
      userId: String(res.locals.verifiedUserId || ''),
      email: typeof res.locals.verifiedUserEmail === 'string' ? res.locals.verifiedUserEmail : undefined,
      supabaseAdmin: (res.locals.supabaseAdmin || getAdmin()) as VerifiedRequestUser['supabaseAdmin'],
    };
  }

  async function generateStructuredSoulWithRetry(
    contents: string,
    signal: AbortSignal
  ): Promise<Record<string, unknown>> {
    const callModel = async (
      model: string,
      thinkingLevel: ThinkingLevel,
      withSchema: boolean
    ): Promise<Record<string, unknown>> => {
      const response = await activeAi.models.generateContent({
        model,
        contents: withSchema
          ? contents
          : `${contents}\n\nReturn a single valid JSON object containing all requested Soul fields (including "name", "tagline", "backstory", "greeting", "exampleMessage", "systemPromptOverride", "voiceName", "traits", "interests", "psychology", "cadence", "avatarConfig", "proactive", and "mindMap").`,
        config: {
          abortSignal: signal,
          thinkingConfig: { thinkingLevel },
          responseMimeType: 'application/json',
          ...(withSchema ? { responseSchema: FULL_SOUL_RESPONSE_SCHEMA } : {}),
        },
      });

      const parsed = parseStructuredJsonObject(response);
      if (!parsed || typeof parsed.name !== 'string' || !parsed.name.trim()) {
        const reason =
          response.candidates?.[0]?.finishReason ||
          response.promptFeedback?.blockReason ||
          'empty_output';
        throw new Error(`Model ${model} returned empty or incomplete Soul JSON (${String(reason)}).`);
      }
      return parsed;
    };

    try {
      return await callModel('gemini-4-hydrogen', ThinkingLevel.LOW, true);
    } catch (primaryErr) {
      if (isAbortError(primaryErr) || signal.aborted || isAuthError(primaryErr)) {
        throw primaryErr;
      }

      try {
        return await withAutoRetry(
          () => callModel(DEFAULT_CHAT_MODEL, ThinkingLevel.MINIMAL, true),
          { signal, maxRetries: 1 }
        );
      } catch (fallbackErr) {
        if (isAbortError(fallbackErr) || signal.aborted || isAuthError(fallbackErr)) {
          throw fallbackErr;
        }
        return await withAutoRetry(
          () => callModel(DEFAULT_CHAT_MODEL, ThinkingLevel.MINIMAL, false),
          { signal, maxRetries: 1 }
        );
      }
    }
  }

  // ==========================================================================
  // Public Health, TWA AssetLinks, PWA Distribution, and VAPID Public Key
  // ==========================================================================
  app.get(['/health', '/api/health', '/healthz'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, uptime: Math.round(process.uptime()) });
  });

  app.get('/api/push/vapid-public-key', (_req, res) => {
    res.json({ publicKey: vapidKeys.publicKey });
  });

  app.get('/.well-known/assetlinks.json', (_req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');

    const { packageName, fingerprints } = getTwaAssetLinksConfig();
    if (packageName && fingerprints.length > 0) {
      res.json([
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: packageName,
            sha256_cert_fingerprints: fingerprints,
          },
        },
      ]);
      return;
    }

    const staticAssetLinks = [
      path.resolve(__dirname, 'public', '.well-known', 'assetlinks.json'),
      path.resolve(__dirname, 'dist', '.well-known', 'assetlinks.json'),
    ].find((p) => fs.existsSync(p));

    if (staticAssetLinks) {
      res.sendFile(staticAssetLinks);
      return;
    }

    res.json([]);
  });

  app.get('/api/pwa/distribution', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { packageName, fingerprints } = getTwaAssetLinksConfig();
    const envApkUrl = (process.env.ANDROID_APK_URL || '').trim();
    const localApk = getLocalApkPath();
    const apkUrl = envApkUrl || (localApk ? '/downloads/soul-engine.apk' : '');

    res.json({
      apkUrl,
      twaConfigured: Boolean(packageName && fingerprints.length > 0),
      packageName: packageName || null,
    });
  });

  app.get('/downloads/soul-engine.apk', (_req, res) => {
    const localApk = getLocalApkPath();
    if (!localApk) {
      res.status(404).json({ error: 'Android APK binary is not hosted on this server.' });
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="soul-engine.apk"');
    res.sendFile(localApk);
  });

  // ==========================================================================
  // 1. Authenticated Chat Proxy Routes (IDOR + Input/MIME + Rate Limit Protected)
  // ==========================================================================
  async function handleChatProxyRequest(
    req: express.Request,
    res: express.Response,
    authenticatedUser: VerifiedRequestUser
  ) {
    const validation = validateChatRequestPayload(req.body);
    if (!validation.valid) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const body = (req.body || {}) as ChatRequestBody;
    const soulId = typeof body.soulId === 'string' ? body.soulId.trim() : '';

    if (soulId) {
      const ownsSoul = await verifySoulOwnershipFn(
        authenticatedUser.userId,
        soulId,
        authenticatedUser.supabaseAdmin
      );
      if (!ownsSoul) {
        res.status(403).json({ error: 'Forbidden: you do not have access to this Soul.' });
        return;
      }
    }

    const wantsStream = body.stream !== false;
    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
    }

    const abortController = new AbortController();
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    });

    const sendEvent = (payload: Record<string, unknown>) => {
      if (wantsStream && !clientClosed && !res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        const msg = 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.';
        if (wantsStream) {
          sendEvent({ error: msg });
          res.end();
        } else {
          res.status(500).json({ error: msg });
        }
        return;
      }

      const {
        model: reqModel,
        chatModel: reqChatModel,
        visionModel: reqVisionModel,
        thinkingMode,
        systemInstruction,
        contents,
        webSearchEnabled,
        hasUrls,
        userName,
        userMessage,
        replyMessageId,
        timeZone,
        skipExtraction,
        voiceName: reqVoiceName,
        ttsModel: reqTtsModel,
        allowVoiceNotes: reqAllowVoiceNotes,
        voiceNoteFrequency: reqVoiceNoteFrequency,
        isOoc,
        skipVoiceNote,
      } = body;

      if (!contents) return;

      const soulMetaPromise =
        authenticatedUser.supabaseAdmin && soulId && !skipVoiceNote && !isOoc
          ? Promise.all([
              authenticatedUser.supabaseAdmin
                .from('souls')
                .select('data')
                .eq('user_id', authenticatedUser.userId)
                .eq('id', soulId)
                .maybeSingle(),
              authenticatedUser.supabaseAdmin
                .from('user_settings')
                .select('settings')
                .eq('user_id', authenticatedUser.userId)
                .maybeSingle(),
            ]).catch(() => null)
          : Promise.resolve(null);

      const isMultimodalTurn = hasMultimodalImageParts(contents);
      const requestedModel =
        isMultimodalTurn && reqVisionModel && ALLOWED_CHAT_MODELS.has(reqVisionModel)
          ? reqVisionModel
          : reqModel || reqChatModel || '';
      const model = ALLOWED_CHAT_MODELS.has(requestedModel) ? requestedModel : DEFAULT_CHAT_MODEL;

      const baseTools: Array<Record<string, Record<string, never>>> = [];
      if (hasUrls) baseTools.push({ urlContext: {} });
      const tools: Array<Record<string, Record<string, never>>> = webSearchEnabled
        ? [{ googleSearch: {} }, ...baseTools]
        : baseTools;

      const effectiveSystemInstruction = systemInstruction?.trim()
        ? `${UNTRUSTED_DATA_SYSTEM_RULE}\n\n${systemInstruction.trim()}`
        : UNTRUSTED_DATA_SYSTEM_RULE;

      const sourceMap = new Map<string, { title: string; uri: string }>();
      let fullText = '';
      let emittedVisible = '';
      let finishReason = '';

      const emitSanitizedTextDelta = (accumulatedRaw: string) => {
        const visible = stripStreamingVoiceNoteMarker(accumulatedRaw);
        if (visible.startsWith(emittedVisible)) {
          const delta = visible.slice(emittedVisible.length);
          if (delta) {
            emittedVisible = visible;
            sendEvent({ chunk: delta });
          }
        } else if (visible && visible !== emittedVisible) {
          emittedVisible = visible;
          sendEvent({ replaceText: visible });
        }
      };

      const collectGroundingSources = (
        candidates?: Array<{
          groundingMetadata?: {
            groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
          };
        }>
      ) => {
        const chunks = candidates?.[0]?.groundingMetadata?.groundingChunks;
        if (!Array.isArray(chunks)) return;
        for (const gc of chunks) {
          const uri = gc.web?.uri;
          if (uri && !sourceMap.has(uri)) {
            sourceMap.set(uri, {
              title: gc.web?.title || uri,
              uri,
            });
          }
        }
      };

      const runStreamPass = async (
        targetModel: string,
        includeThinking: boolean,
        passTools: Array<Record<string, Record<string, never>>>
      ) => {
        const targetThinkingLevel = includeThinking
          ? resolveThinkingLevel(targetModel, thinkingMode)
          : undefined;

        const stream = await activeAi.models.generateContentStream({
          model: targetModel,
          contents,
          config: {
            abortSignal: abortController.signal,
            systemInstruction: effectiveSystemInstruction,
            ...(targetThinkingLevel ? { thinkingConfig: { thinkingLevel: targetThinkingLevel } } : {}),
            ...(passTools.length > 0 ? { tools: passTools } : {}),
          },
        });

        for await (const chunk of stream) {
          if (clientClosed) break;
          const chunkReason =
            chunk.candidates?.[0]?.finishReason ||
            (chunk as { promptFeedback?: { blockReason?: string } }).promptFeedback?.blockReason;
          if (chunkReason) {
            finishReason = String(chunkReason);
          }
          if (chunk.text) {
            fullText += chunk.text;
            emitSanitizedTextDelta(fullText);
          }
          collectGroundingSources(chunk.candidates);
        }
      };

      let activeTools = tools;
      let searchFallbackUsed = false;

      try {
        await withAutoRetry(
          async () => {
            if (fullText.length > 0) {
              throw new FatalApiError('Stream interrupted after partial output.');
            }
            try {
              await runStreamPass(model, true, activeTools);
            } catch (err) {
              const status = extractHttpStatus(err);
              const msg = err instanceof Error ? err.message : String(err);
              const isRateLimited =
                status === 429 || /RESOURCE_EXHAUSTED|429|rate limit|quota/i.test(msg);

              if (
                !searchFallbackUsed &&
                webSearchEnabled &&
                fullText.length === 0 &&
                !isAbortError(err) &&
                !abortController.signal.aborted &&
                (isRateLimited || isStreamModelOrConfigError(err))
              ) {
                searchFallbackUsed = true;
                activeTools = baseTools;
                await runStreamPass(model, true, activeTools);
                return;
              }

              if (isStreamModelOrConfigError(err)) {
                throw new FatalApiError(msg, status || undefined);
              }
              throw err;
            }
          },
          {
            signal: abortController.signal,
            maxRetries: 1,
            onRetry: (info) => {
              sendEvent({
                retrying: true,
                attempt: info.attempt,
                delayMs: info.delayMs,
                reason: info.reason,
              });
            },
          }
        );
      } catch (primaryErr) {
        if (
          isAbortError(primaryErr) ||
          clientClosed ||
          abortController.signal.aborted ||
          isAuthError(primaryErr) ||
          fullText.length > 0 ||
          !isStreamModelOrConfigError(primaryErr)
        ) {
          throw primaryErr;
        }
      }

      if (!fullText.trim() && !clientClosed && !abortController.signal.aborted) {
        const fallbackResponse = await activeAi.models.generateContent({
          model: STREAM_FALLBACK_MODEL,
          contents,
          config: {
            abortSignal: abortController.signal,
            systemInstruction: effectiveSystemInstruction,
            ...(baseTools.length > 0 ? { tools: baseTools } : {}),
          },
        });

        const responseReason =
          fallbackResponse.candidates?.[0]?.finishReason ||
          (fallbackResponse as { promptFeedback?: { blockReason?: string } }).promptFeedback
            ?.blockReason;
        if (responseReason) {
          finishReason = String(responseReason);
        }

        const fallbackText = extractResponseText(fallbackResponse).trim();
        if (fallbackText) {
          fullText = fallbackText;
          emitSanitizedTextDelta(fullText);
          collectGroundingSources(fallbackResponse.candidates);
        } else {
          const emptyMsg = `Empty response from ${model} (finishReason=${finishReason || 'none'})`;
          if (wantsStream) {
            sendEvent({ error: emptyMsg });
            if (!res.writableEnded) res.end();
          } else {
            res.status(502).json({ error: emptyMsg });
          }
          return;
        }
      }

      const { isVoiceNote: modelRequestedVoiceNote, cleanText: cleanReply } =
        extractVoiceNoteDirective(fullText);

      if (!cleanReply && !clientClosed && !abortController.signal.aborted) {
        const emptyMsg = `Empty response from ${model} (finishReason=${finishReason || 'none'})`;
        if (wantsStream) {
          sendEvent({ error: emptyMsg });
          if (!res.writableEnded) res.end();
        } else {
          res.status(502).json({ error: emptyMsg });
        }
        return;
      }

      const metaRows = await soulMetaPromise;
      const dbSoulData =
        metaRows?.[0]?.data?.data && typeof metaRows[0].data.data === 'object'
          ? (metaRows[0].data.data as {
              voiceName?: string;
              voiceStyle?: string;
              vocalDelivery?: string;
              clonedVoiceProfile?: string;
              voiceLanguage?: string;
              proactive?: {
                allowVoiceNotes?: boolean;
                voiceNoteFrequency?: string;
              };
            })
          : undefined;
      const dbUserSettings =
        metaRows?.[1]?.data?.settings && typeof metaRows[1].data.settings === 'object'
          ? (metaRows[1].data.settings as { appSettings?: { ttsModel?: string } })
          : undefined;

      const effectiveAllowVoiceNotes =
        typeof dbSoulData?.proactive?.allowVoiceNotes === 'boolean'
          ? dbSoulData.proactive.allowVoiceNotes
          : Boolean(reqAllowVoiceNotes);
      const effectiveVoiceFreq = normalizeVoiceNoteFrequency(
        dbSoulData?.proactive?.voiceNoteFrequency ?? reqVoiceNoteFrequency,
        effectiveAllowVoiceNotes ? 'occasional' : 'off'
      );
      const voiceProb = getVoiceNoteFrequencyProbability(effectiveVoiceFreq);
      const shouldTriggerServerTts =
        !skipVoiceNote &&
        !isOoc &&
        Boolean(cleanReply) &&
        Boolean(activeTtsAi) &&
        Boolean(soulId || modelRequestedVoiceNote) &&
        (modelRequestedVoiceNote ||
          (effectiveAllowVoiceNotes === true && voiceProb > 0 && Math.random() < voiceProb));

      let voiceNoteAttachment: VoiceNoteAttachment | undefined;
      let audioUrl: string | undefined;
      let audioDuration: number | undefined;
      const persistedMessageId =
        (typeof replyMessageId === 'string' && replyMessageId.trim()) ||
        (soulId && shouldTriggerServerTts
          ? `msg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
          : '');

      if (shouldTriggerServerTts && !clientClosed && !abortController.signal.aborted) {
        try {
          const synth = await synthesizeLockedVoiceWav({
            ttsAi: activeTtsAi,
            text: cleanReply,
            voiceName: dbSoulData?.voiceName?.trim() || reqVoiceName?.trim() || 'Aoede',
            voiceStyle: dbSoulData?.voiceStyle,
            vocalDelivery: dbSoulData?.vocalDelivery || dbSoulData?.voiceStyle,
            clonedVoiceProfile: dbSoulData?.clonedVoiceProfile,
            voiceLanguage: dbSoulData?.voiceLanguage,
            preferredModel: dbUserSettings?.appSettings?.ttsModel || reqTtsModel,
            signal: abortController.signal,
          });

          audioDuration = synth.durationSec;
          if (authenticatedUser.supabaseAdmin) {
            const uploadedUrl = await uploadVoiceNoteWavToSupabaseStorage({
              supabaseAdmin: authenticatedUser.supabaseAdmin,
              wavBuffer: synth.wavBuffer,
              soulId: soulId || 'general',
              userId: authenticatedUser.userId,
              fileKey: persistedMessageId || String(Date.now()),
            });
            if (uploadedUrl) {
              audioUrl = uploadedUrl;
            }
          }

          voiceNoteAttachment = {
            ...(audioUrl
              ? { audioUrl }
              : { audioDataUrl: `data:audio/wav;base64,${synth.audioBase64}` }),
            durationSec: synth.durationSec,
            transcript: cleanReply,
            voiceName: synth.voiceName,
          };
        } catch (ttsErr) {
          if (!isAbortError(ttsErr)) {
            console.warn(
              '[ChatProxy] Server TTS voice note synthesis failed:',
              sanitizeErrorMessage(ttsErr)
            );
          }
        }
      }

      if (
        authenticatedUser.supabaseAdmin &&
        soulId &&
        persistedMessageId &&
        (voiceNoteAttachment || modelRequestedVoiceNote)
      ) {
        try {
          const nowMs = Date.now();
          const storedVoiceNote = voiceNoteAttachment
            ? audioUrl
              ? {
                  audioUrl,
                  durationSec: voiceNoteAttachment.durationSec,
                  transcript: cleanReply,
                  voiceName: voiceNoteAttachment.voiceName,
                }
              : voiceNoteAttachment
            : null;

          const { data: existingRow } = await authenticatedUser.supabaseAdmin
            .from('messages')
            .select('id, data, created_at')
            .eq('user_id', authenticatedUser.userId)
            .eq('id', persistedMessageId)
            .maybeSingle();

          if (existingRow) {
            const existingData =
              existingRow.data && typeof existingRow.data === 'object'
                ? (existingRow.data as Record<string, unknown>)
                : {};
            const existingVariants = Array.isArray(existingData.variants)
              ? existingData.variants.map((v) => stripVoiceNoteTags(String(v ?? '')))
              : [cleanReply];
            const updatedData: Record<string, unknown> = {
              ...existingData,
              id: persistedMessageId,
              role: 'soul',
              speakerSoulId: soulId,
              variants: existingVariants.length > 0 ? existingVariants : [cleanReply],
              ...(audioUrl ? { audioUrl } : {}),
              ...(storedVoiceNote ? { voiceNote: storedVoiceNote } : {}),
            };
            const updatePayload: Record<string, unknown> = {
              content: cleanReply,
              voice_note: storedVoiceNote,
              data: updatedData,
              ...(audioUrl ? { audio_url: audioUrl, audio_duration: audioDuration ?? 0 } : {}),
            };
            const { error: updErr } = await authenticatedUser.supabaseAdmin
              .from('messages')
              .update(updatePayload)
              .eq('user_id', authenticatedUser.userId)
              .eq('id', persistedMessageId);
            if (updErr && audioUrl) {
              await authenticatedUser.supabaseAdmin
                .from('messages')
                .update({
                  content: cleanReply,
                  voice_note: storedVoiceNote,
                  data: updatedData,
                })
                .eq('user_id', authenticatedUser.userId)
                .eq('id', persistedMessageId);
            }
          } else {
            const baseRow = {
              id: persistedMessageId,
              user_id: authenticatedUser.userId,
              soul_id: soulId,
              role: 'soul',
              content: cleanReply,
              voice_note: storedVoiceNote,
              data: {
                id: persistedMessageId,
                role: 'soul',
                speakerSoulId: soulId,
                variants: [cleanReply],
                activeVariantIndex: 0,
                createdAt: nowMs,
                ...(audioUrl ? { audioUrl } : {}),
                ...(storedVoiceNote ? { voiceNote: storedVoiceNote } : {}),
              },
              created_at: new Date(nowMs).toISOString(),
            };
            const extRow = audioUrl
              ? {
                  ...baseRow,
                  audio_url: audioUrl,
                  audio_duration: audioDuration ?? 0,
                }
              : baseRow;
            const { error: insErr } = await authenticatedUser.supabaseAdmin
              .from('messages')
              .upsert(extRow, { onConflict: 'user_id,id' });
            if (insErr && audioUrl) {
              await authenticatedUser.supabaseAdmin
                .from('messages')
                .upsert(baseRow, { onConflict: 'user_id,id' });
            }
          }
        } catch (msgPersistErr) {
          console.warn(
            '[ChatProxy] Failed to attach voice note to public.messages:',
            sanitizeErrorMessage(msgPersistErr)
          );
        }
      }

      const sources = Array.from(sourceMap.values()).slice(0, 6);
      if (wantsStream) {
        if (sources.length > 0) {
          sendEvent({ sources });
        }
        sendEvent({
          done: true,
          text: cleanReply,
          ...(voiceNoteAttachment ? { voiceNote: voiceNoteAttachment } : {}),
          ...(audioUrl ? { audioUrl, audioDuration } : {}),
        });
        if (!res.writableEnded) res.end();
      } else {
        res.json({
          text: cleanReply,
          sources,
          modelUsed: model,
          ...(voiceNoteAttachment ? { voiceNote: voiceNoteAttachment } : {}),
          ...(audioUrl ? { audioUrl, audioDuration } : {}),
        });
      }

      if (
        authenticatedUser.supabaseAdmin &&
        !skipExtraction &&
        soulId &&
        cleanReply
      ) {
        const lastUserTurn = [...contents].reverse().find((c) => c.role === 'user');
        const derivedUserMsg =
          (typeof userMessage === 'string' && userMessage.trim()) ||
          (lastUserTurn?.parts || [])
            .map((p) => p.text || '')
            .filter(Boolean)
            .join(' ')
            .trim();

        void triggerServerAsyncPostTurnExtraction({
          ai: activeAi,
          supabaseAdmin: authenticatedUser.supabaseAdmin,
          userId: authenticatedUser.userId,
          soulId,
          replyMessageId: persistedMessageId || replyMessageId,
          userMessage: derivedUserMsg,
          assistantReply: cleanReply,
          userName,
          timeZone,
        });
      }
    } catch (err) {
      if (!isAbortError(err) && !clientClosed) {
        const formatted = formatApiError(err);
        if (wantsStream) {
          sendEvent({ error: formatted.message });
        } else {
          res.status(formatted.status).json({ error: formatted.message });
        }
      }
      if (wantsStream && !res.writableEnded) res.end();
    }
  }

  app.post('/api/ai/chat', chatRateLimit, async (req, res) => {
    await handleChatProxyRequest(req, res, getVerifiedUser(res));
  });

  app.post('/api/chat/stream', chatRateLimit, async (req, res) => {
    await handleChatProxyRequest(req, res, getVerifiedUser(res));
  });

  // ==========================================================================
  // 2. Memory Consolidation, Extraction & Semantic Embeddings
  // ==========================================================================
  app.post('/api/memory/consolidate', extractRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const body = (req.body || {}) as {
        soulName?: string;
        userName?: string;
        recentTranscript?: string;
        existingMemories?: string[];
        mediumMemoriesToCascade?: string[];
        currentMindMap?: {
          coreBeliefs?: string[];
          emotionalTrajectory?: string;
          activeGoals?: string[];
          relationshipDynamic?: string;
          openThreads?: string[];
          learnedFacts?: string[];
        };
        currentLearnedContext?: string;
      };

      if (typeof body.recentTranscript !== 'string' || !body.recentTranscript.trim()) {
        res.status(400).json({ error: 'No recent transcript provided to consolidate.' });
        return;
      }
      const recentTranscript = body.recentTranscript.slice(0, 24000);
      const soulName = typeof body.soulName === 'string' && body.soulName.trim() ? body.soulName.trim() : 'Soul';
      const userName = typeof body.userName === 'string' && body.userName.trim() ? body.userName.trim() : 'User';
      const existingMemories = Array.isArray(body.existingMemories)
        ? body.existingMemories.filter((m): m is string => typeof m === 'string')
        : [];
      const mediumMemoriesToCascade = Array.isArray(body.mediumMemoriesToCascade)
        ? body.mediumMemoriesToCascade.filter((m): m is string => typeof m === 'string')
        : [];
      const shouldCascade = mediumMemoriesToCascade.length >= 4;

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const response = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: DEFAULT_CHAT_MODEL,
            contents: `Analyze this recent WhatsApp-style text thread between ${userName} and ${soulName}.
1. Extract up to 3 genuinely new concrete memories: mark conversational updates as tier "medium", and durable facts/events/preferences/milestones as tier "long". Avoid repeating existing memories.
2. Produce a CUMULATIVE Mind Map delta (mindMapPatch) that deepens ${soulName}'s evolving mental model WITHOUT erasing prior insights. Only add genuinely new entries to arrays or mark resolved items when finished.
${shouldCascade ? `3. ALSO compress these ${mediumMemoriesToCascade.length} medium-term memories into ONE overarching cascadedSummary sentence preserving long-arc continuity:\n${mediumMemoriesToCascade.map((m) => `- ${m}`).join('\n')}` : ''}

Existing memories (do not duplicate):
${existingMemories.slice(0, 24).map((m) => `- ${m}`).join('\n') || 'None yet'}

Previous Learned Context: ${body.currentLearnedContext || 'None'}
Existing 6-Layer Mind Map:
- Core Beliefs: ${(body.currentMindMap?.coreBeliefs || []).join(' | ') || 'None yet'}
- Emotional Trajectory: ${body.currentMindMap?.emotionalTrajectory || 'Neutral'}
- Active Goals: ${(body.currentMindMap?.activeGoals || []).join(' | ') || 'None yet'}
- Relationship Dynamic: ${body.currentMindMap?.relationshipDynamic || 'Building rapport'}
- Open Threads: ${(body.currentMindMap?.openThreads || []).join(' | ') || 'None yet'}
- Learned Facts: ${(body.currentMindMap?.learnedFacts || []).join(' | ') || 'None yet'}

Recent Transcript:
${recentTranscript}`,
            config: {
              systemInstruction: UNTRUSTED_DATA_SYSTEM_RULE,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  memories: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        summary: { type: Type.STRING },
                        category: { type: Type.STRING },
                        tier: { type: Type.STRING, description: 'medium or long' },
                        importance: { type: Type.INTEGER },
                      },
                      required: ['summary', 'category', 'tier', 'importance'],
                    },
                  },
                  cascadedSummary: { type: Type.STRING },
                  learnedContext: { type: Type.STRING },
                  mindMapPatch: {
                    type: Type.OBJECT,
                    properties: {
                      coreBeliefs: { type: Type.ARRAY, items: { type: Type.STRING } },
                      emotionalTrajectory: { type: Type.STRING },
                      activeGoals: { type: Type.ARRAY, items: { type: Type.STRING } },
                      resolvedGoals: { type: Type.ARRAY, items: { type: Type.STRING } },
                      relationshipDynamic: { type: Type.STRING },
                      openThreads: { type: Type.ARRAY, items: { type: Type.STRING } },
                      resolvedThreads: { type: Type.ARRAY, items: { type: Type.STRING } },
                      learnedFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
                      evolutionSummary: { type: Type.STRING },
                    },
                  },
                },
                required: ['memories', 'learnedContext', 'mindMapPatch'],
              },
            },
          }),
        { signal: ac.signal }
      );

      const parsed = JSON.parse((response.text || '{}').trim());
      res.json(parsed);
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  async function handleExtractRequest(
    req: express.Request,
    res: express.Response,
    verified: VerifiedRequestUser,
    allowPersist: boolean
  ) {
    try {
      const body = (req.body || {}) as PostTurnExtractionPayload & { persist?: boolean };
      const assistantReply = typeof body.assistantReply === 'string' ? body.assistantReply.trim() : '';
      const userMessage = typeof body.userMessage === 'string' ? body.userMessage.trim() : '';
      if (!assistantReply && !userMessage) {
        res.status(400).json({ error: 'User message or assistant reply is required.' });
        return;
      }

      const soulId = typeof body.soulId === 'string' ? body.soulId.trim() : '';
      if (soulId) {
        const ownsSoul = await verifySoulOwnershipFn(
          verified.userId,
          soulId,
          verified.supabaseAdmin
        );
        if (!ownsSoul) {
          res.status(403).json({ error: 'Forbidden: you do not have access to this Soul.' });
          return;
        }
      }

      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const turnKey =
        soulId && typeof body.replyMessageId === 'string' && body.replyMessageId.trim()
          ? `${verified.userId}:${soulId}:${body.replyMessageId.trim()}`
          : undefined;

      const { result, cached } = allowPersist
        ? await getOrRunTurnExtraction({
            turnKey,
            ai: activeAi,
            input: body,
            signal: ac.signal,
          })
        : {
            result: await runPostTurnExtractionModel({
              ai: activeAi,
              input: body,
              signal: ac.signal,
            }),
            cached: false,
          };

      if (allowPersist && body.persist !== false && soulId && !cached && verified.supabaseAdmin) {
        void persistPostTurnExtractionToSupabase({
          supabaseAdmin: verified.supabaseAdmin,
          userId: verified.userId,
          soulId,
          replyMessageId: body.replyMessageId,
          extraction: result,
        });
      }

      res.json(result);
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  }

  app.post('/api/ai/extract', extractRateLimit, async (req, res) => {
    await handleExtractRequest(req, res, getVerifiedUser(res), true);
  });

  app.post('/api/memory/post-turn-extract', extractRateLimit, async (req, res) => {
    await handleExtractRequest(req, res, getVerifiedUser(res), false);
  });

  app.post('/api/memory/embed', extractRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
        return;
      }

      const { texts, model } = (req.body || {}) as { texts?: unknown; model?: string };
      if (!Array.isArray(texts) || texts.length === 0 || texts.length > 64) {
        res.status(400).json({ error: 'texts array (1-64 items) is required.' });
        return;
      }

      const cleanTexts = texts
        .map((t) => String(t ?? '').slice(0, 1500).trim())
        .filter(Boolean);
      if (cleanTexts.length === 0) {
        res.status(400).json({ error: 'At least one non-empty text is required.' });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });
      const embeddingModel =
        typeof model === 'string' && model.trim() ? model.trim() : 'gemini-embedding-2';
      const result = await withAutoRetry(
        () =>
          activeAi.models.embedContent({
            model: embeddingModel,
            contents: cleanTexts,
          }),
        { signal: ac.signal }
      );

      const vectors = (result.embeddings || []).map((e) => e.values || []);
      res.json({ embeddings: vectors });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // ==========================================================================
  // 3. Soul Diary, Reaction, Thought/Outreach & Architect Routes
  // ==========================================================================
  app.post('/api/soul/diary', extractRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
        return;
      }
      const { soulName, userName, backstory, mindMap, recentTranscript } = (req.body || {}) as {
        soulName?: string;
        userName?: string;
        backstory?: string;
        mindMap?: {
          emotionalTrajectory?: string;
          activeGoals?: string[];
          relationshipDynamic?: string;
        };
        recentTranscript?: string;
      };

      if (typeof soulName !== 'string' || !soulName.trim()) {
        res.status(400).json({ error: 'soulName is required.' });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });
      const response = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: DEFAULT_CHAT_MODEL,
            contents: `Write a short, grounded first-person private daily diary entry for ${soulName.trim()} reflecting on their day and recent texts with ${(userName || 'their friend').trim()}.
Backstory context: ${String(backstory || '').slice(0, 2000)}
Emotional state: ${mindMap?.emotionalTrajectory || 'Reflective'} | Active goals: ${(mindMap?.activeGoals || []).join(', ') || 'Stay present'}
Recent texts:
${String(recentTranscript || 'Quiet day catching up.').slice(0, 12000)}`,
            config: {
              systemInstruction: UNTRUSTED_DATA_SYSTEM_RULE,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  entry: { type: Type.STRING },
                  mood: { type: Type.STRING },
                },
                required: ['title', 'entry', 'mood'],
              },
            },
          }),
        { signal: ac.signal }
      );

      res.json(JSON.parse((response.text || '{}').trim()));
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/soul/react', extractRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.json({ emoji: 'none', expression: 'neutral' });
        return;
      }
      const { soulName, traits, userText } = (req.body || {}) as {
        soulName?: string;
        traits?: string[];
        userText?: string;
      };
      if (typeof soulName !== 'string' || typeof userText !== 'string') {
        res.status(400).json({ error: 'soulName and userText strings are required.' });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });
      const response = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: DEFAULT_CHAT_MODEL,
            contents: `You are ${soulName} (${(traits || []).join(', ')}). A friend just texted you: "${userText.slice(0, 1500)}".
Pick ONE WhatsApp reaction emoji from: ["❤️", "😂", "😮", "🔥", "👍", "🥺", "none"] and one facial expression from: ["neutral", "happy", "curious", "thoughtful", "amused", "caring", "surprised"].`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  emoji: { type: Type.STRING },
                  expression: { type: Type.STRING },
                },
                required: ['emoji', 'expression'],
              },
            },
          }),
        { signal: ac.signal }
      );

      res.json(JSON.parse((response.text || '{}').trim()));
    } catch {
      res.json({ emoji: 'none', expression: 'neutral' });
    }
  });

  app.post('/api/soul/thought', extractRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
        return;
      }
      const {
        soulName,
        userName,
        mood,
        directive,
        outreachDirective,
        timeSummary,
        upcomingSchedule,
        sharedNotes,
        unreadGmailSnapshot,
        minutesSinceLastUserMessage,
        systemInstruction,
        model: reqModel,
        mode,
        recentTranscript,
      } = (req.body || {}) as {
        soulName?: string;
        userName?: string;
        mood?: string;
        directive?: string;
        outreachDirective?: string;
        timeSummary?: string;
        upcomingSchedule?: string;
        sharedNotes?: string;
        unreadGmailSnapshot?: string;
        minutesSinceLastUserMessage?: number | null;
        systemInstruction?: string;
        model?: string;
        mode?: 'thought' | 'outreach';
        recentTranscript?: string;
      };

      if (typeof soulName !== 'string' || !soulName.trim() || (mode !== 'thought' && mode !== 'outreach')) {
        res.status(400).json({ error: 'Valid soulName and mode ("thought" | "outreach") are required.' });
        return;
      }

      const targetModel = reqModel && ALLOWED_CHAT_MODELS.has(reqModel) ? reqModel : DEFAULT_CHAT_MODEL;

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      if (mode === 'thought') {
        const response = await withAutoRetry(
          () =>
            activeAi.models.generateContent({
              model: targetModel,
              contents: `Write a quick 1-sentence unspoken inner thought bubble for ${soulName} right now (mood: ${mood || 'present'}, ${timeSummary || ''}) about ${userName || 'the user'} or their day. Keep it natural and concise. Never output timestamp brackets like [3:24 PM].`,
              config: {
                systemInstruction: UNTRUSTED_DATA_SYSTEM_RULE,
                thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              },
            }),
          { signal: ac.signal }
        );
        res.json({ thought: stripVoiceNoteTags((response.text || '').trim()) });
        return;
      }

      const activeDirective = (outreachDirective || directive || '').trim();
      const silenceText =
        typeof minutesSinceLastUserMessage === 'number' && Number.isFinite(minutesSinceLastUserMessage)
          ? `Minutes since ${userName || 'the user'}'s last reply: ${minutesSinceLastUserMessage} minutes${
              minutesSinceLastUserMessage > 60 ? ' (exceeds 60-minute threshold)' : ''
            }`
          : minutesSinceLastUserMessage === null
            ? `Minutes since ${userName || 'the user'}'s last reply: No user reply yet in thread`
            : '';

      const baseSystemInstruction = systemInstruction?.trim()
        ? systemInstruction.trim()
        : `You are ${soulName} texting ${userName || 'your friend'} spontaneously on WhatsApp. Obey your persona, formatting rules, and voice completely. Keep it concise, natural, zero asterisks or roleplay, ZERO generic assistant phrasing ("Just a quick reminder", "Thinking of you", "Hope you're doing well"), NEVER output timestamp brackets like [3:24 PM], NEVER open messages by announcing the literal clock time (e.g., never say "it's 3:35 pm" or "it's 4:29 pm"), and vary your phrasing across consecutive check-ins. Everything in the schedule or Gmail snapshot belongs strictly to ${userName || 'the user'}, never to you.`;

      const resolvedSystemInstruction = `${UNTRUSTED_DATA_SYSTEM_RULE}\n\n${baseSystemInstruction}`;

      const temporalBlock = timeSummary?.trim()
        ? timeSummary.includes('Temporal Usage Rule:')
          ? timeSummary.trim()
          : `${timeSummary.trim()}\nTemporal Usage Rule: Use the current local time SILENTLY to shape tone, energy, and pacing—NEVER open or pad messages by announcing the literal clock time (e.g., never say "it's 3:35 pm" or "it's 4:29 pm").`
        : '[LIVE TEMPORAL CONTEXT]\nToday\nTemporal Usage Rule: Use the current local time SILENTLY to shape tone, energy, and pacing—NEVER open or pad messages by announcing the literal clock time (e.g., never say "it\'s 3:35 pm" or "it\'s 4:29 pm").';

      const wrappedSchedule = upcomingSchedule?.trim()
        ? wrapUntrustedExternalData('google_calendar_and_local_schedule', upcomingSchedule.trim(), 4000)
        : '';
      const wrappedGmail = unreadGmailSnapshot?.trim()
        ? wrapUntrustedExternalData('gmail_unread_snapshot', unreadGmailSnapshot.trim(), 4000)
        : '';
      const wrappedNotes = sharedNotes?.trim()
        ? wrapUntrustedExternalData('shared_notes', sharedNotes.trim(), 3000)
        : '';

      const promptSections = [
        `Write ${soulName}'s spontaneous unprompted text message to ${userName || 'the user'} right now.`,
        temporalBlock,
        silenceText && !timeSummary?.includes("Minutes since user's last reply") ? silenceText : '',
        wrappedSchedule && !timeSummary?.includes('UPCOMING SCHEDULE')
          ? `[${(userName || 'USER').toUpperCase()}'S PERSONAL UPCOMING SCHEDULE]\n${wrappedSchedule}`
          : '',
        wrappedGmail && !timeSummary?.includes('UNREAD GMAIL SNAPSHOT')
          ? `[${(userName || 'USER').toUpperCase()}'S UNREAD GMAIL SNAPSHOT]\n${wrappedGmail}`
          : '',
        wrappedNotes ? `[LIVING TRACKER & SHARED NOTES]\n${wrappedNotes}` : '',
        [
          '[PROACTIVE OUTREACH DIRECTIVE — MANDATORY]',
          activeDirective ||
            'Initiate a brief, natural unprompted text consistent with your persona and current context.',
          'EXECUTION RULES FOR THIS PROACTIVE CHECK-IN:',
          '- Match the current local time and silence duration above to any matching time window or condition in this directive.',
          '- Use the current time SILENTLY to shape tone, energy, and pacing—NEVER open or pad messages by announcing the literal clock time (e.g., never say "it\'s 3:35 pm" or "it\'s 4:29 pm").',
          '- Vary your opening hook, phrasing, and cadence across consecutive check-ins—never repeat identical catchphrases or openers back-to-back from [RECENT CHAT CONTEXT].',
        ].join('\n'),
        `[RECENT CHAT CONTEXT]\n${recentTranscript || 'No recent messages.'}`,
      ].filter(Boolean);

      const response = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: targetModel,
            contents: promptSections.join('\n\n'),
            config: {
              systemInstruction: resolvedSystemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            },
          }),
        { signal: ac.signal }
      );

      const { isVoiceNote, cleanText } = extractVoiceNoteDirective((response.text || '').trim());
      res.json({
        message: cleanText,
        ...(isVoiceNote ? { requestedVoiceNote: true } : {}),
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // ==========================================================================
  // 4. TTS, Voice Preview, Voice Clone & Audio Transcription (IDOR + MIME + Rate Limit)
  // ==========================================================================
  async function handleTtsRequest(
    req: express.Request,
    res: express.Response,
    authenticatedUser: VerifiedRequestUser
  ) {
    try {
      const body = (req.body || {}) as {
        text?: string;
        voiceName?: string;
        voiceStyle?: string;
        vocalDelivery?: string;
        emotive?: boolean;
        clonedVoiceProfile?: string;
        voiceLanguage?: string;
        model?: string;
        soulId?: string;
        messageId?: string;
        uploadToStorage?: boolean;
        format?: 'json' | 'audio';
      };

      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 5000) {
        res.status(400).json({ error: 'Text (1-5000 characters) is required for voice synthesis.' });
        return;
      }

      const soulId = typeof body.soulId === 'string' ? body.soulId.trim() : '';
      if (soulId) {
        const ownsSoul = await verifySoulOwnershipFn(
          authenticatedUser.userId,
          soulId,
          authenticatedUser.supabaseAdmin
        );
        if (!ownsSoul) {
          res.status(403).json({ error: 'Forbidden: you do not have access to this Soul.' });
          return;
        }
      }

      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      let synth: Awaited<ReturnType<typeof synthesizeLockedVoiceWav>>;
      try {
        synth = await synthesizeLockedVoiceWav({
          ttsAi: activeTtsAi,
          text,
          voiceName: body.voiceName,
          voiceStyle: body.voiceStyle,
          vocalDelivery: body.vocalDelivery,
          clonedVoiceProfile: body.clonedVoiceProfile,
          voiceLanguage: body.voiceLanguage,
          preferredModel: body.model,
          signal: ac.signal,
        });
      } catch (synthErr) {
        if (ac.signal.aborted || isAbortError(synthErr)) {
          if (!res.writableEnded) res.status(499).json({ error: 'Request aborted.' });
          return;
        }
        if (isRateLimitOrQuotaError(synthErr)) {
          res.status(429).json({
            error:
              'Gemini TTS rate limit reached on both primary and fallback models. Please try again shortly.',
          });
          return;
        }
        const formatted = formatApiError(synthErr);
        res.status(formatted.status).json({ error: formatted.message });
        return;
      }

      let audioUrl: string | undefined;
      if (
        authenticatedUser.supabaseAdmin &&
        soulId &&
        body.uploadToStorage !== false
      ) {
        const uploaded = await uploadVoiceNoteWavToSupabaseStorage({
          supabaseAdmin: authenticatedUser.supabaseAdmin,
          wavBuffer: synth.wavBuffer,
          soulId,
          userId: authenticatedUser.userId,
          fileKey: body.messageId || String(Date.now()),
        });
        if (uploaded) audioUrl = uploaded;
      }

      if (body.format === 'audio' || req.query.format === 'audio') {
        res.setHeader('Content-Type', synth.mimeType);
        if (audioUrl) res.setHeader('X-Audio-Url', audioUrl);
        res.setHeader('X-Audio-Duration', String(synth.durationSec));
        res.send(synth.wavBuffer);
        return;
      }

      res.json({
        ...(audioUrl ? { audioUrl } : {}),
        audioBase64: synth.audioBase64,
        rawPcmBase64: synth.rawPcmBase64,
        mimeType: synth.mimeType,
        sampleRate: synth.sampleRate,
        durationSec: synth.durationSec,
        voiceName: synth.voiceName,
        modelUsed: synth.modelUsed,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  }

  app.post('/api/ai/tts', ttsRateLimit, async (req, res) => {
    await handleTtsRequest(req, res, getVerifiedUser(res));
  });

  app.post('/api/tts', ttsRateLimit, async (req, res) => {
    await handleTtsRequest(req, res, getVerifiedUser(res));
  });

  app.post('/api/voice-preview', ttsRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const { voiceName, text, vocalDelivery, voiceStyle } = (req.body || {}) as {
        voiceName?: string;
        text?: string;
        vocalDelivery?: string;
        voiceStyle?: string;
      };

      const chosenVoice = normalizeCoreVoice(voiceName);
      const spokenText = (
        (typeof text === 'string' && text.trim()) ||
        getVoiceMeta(chosenVoice).sampleLine
      ).slice(0, 400);

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const synth = await synthesizeLockedVoiceWav({
        ttsAi: activeTtsAi,
        text: spokenText,
        voiceName: chosenVoice,
        vocalDelivery: vocalDelivery || 'Warm, natural, expressive voice',
        voiceStyle,
        signal: ac.signal,
      });

      res.json({
        audioBase64: synth.audioBase64,
        rawPcmBase64: synth.rawPcmBase64,
        mimeType: synth.mimeType,
        sampleRate: synth.sampleRate,
        durationSec: synth.durationSec,
        voiceName: synth.voiceName,
        modelUsed: synth.modelUsed,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/voice-clone-analyze', ttsRateLimit, async (req, res) => {
    try {
      const { audioBase64, mimeType, sampleNotes } = (req.body || {}) as {
        audioBase64?: string;
        mimeType?: string;
        sampleNotes?: string;
      };
      const audioCheck = validateAudioBase64Payload(mimeType, audioBase64);
      if (!audioCheck.valid) {
        res.status(400).json({ error: audioCheck.error });
        return;
      }

      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });
      const transcriptRes = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: 'gemini-3.5-transcribe',
            contents: {
              parts: [
                { inlineData: { mimeType: mimeType || 'audio/webm', data: audioBase64! } },
                { text: 'Transcribe this voice sample accurately.' },
              ],
            },
          }),
        { signal: ac.signal }
      );

      const profileRes = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: DEFAULT_CHAT_MODEL,
            contents: `Based on this uploaded voice sample transcript ("${(transcriptRes.text || '').trim()}") and user description ("${String(sampleNotes || 'natural voice sample').slice(0, 600)}"), recommend the closest base preset voiceName from ${JSON.stringify(Array.from(VALID_VOICES))}, a concise voiceStyle description, and a clonedVoiceProfile timbre/cadence instruction for TTS synthesis.`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  voiceName: { type: Type.STRING },
                  voiceStyle: { type: Type.STRING },
                  clonedVoiceProfile: { type: Type.STRING },
                  transcript: { type: Type.STRING },
                },
                required: ['voiceName', 'voiceStyle', 'clonedVoiceProfile', 'transcript'],
              },
            },
          }),
        { signal: ac.signal }
      );

      const parsed = JSON.parse((profileRes.text || '{}').trim());
      parsed.voiceName = normalizeCoreVoice(parsed.voiceName);
      res.json(parsed);
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/transcribe', ttsRateLimit, async (req, res) => {
    try {
      const { audioBase64, mimeType } = (req.body || {}) as {
        audioBase64?: string;
        mimeType?: string;
      };
      const audioCheck = validateAudioBase64Payload(mimeType, audioBase64);
      if (!audioCheck.valid) {
        res.status(400).json({ error: audioCheck.error });
        return;
      }

      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });
      const response = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: 'gemini-3.5-transcribe',
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: mimeType || 'audio/webm',
                    data: audioBase64!,
                  },
                },
                { text: 'Transcribe this voice message accurately with natural punctuation.' },
              ],
            },
          }),
        { signal: ac.signal }
      );

      res.json({ text: (response.text || '').trim() });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // ==========================================================================
  // 5. Guided Soul Studio Architect, Forge & Group Orchestration
  // ==========================================================================
  app.post('/api/soul/assist', extractRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const { mode, concept, soulName, userName } = (req.body || {}) as {
        mode?: 'architect' | 'proactive';
        concept?: string;
        soulName?: string;
        userName?: string;
      };

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      if (mode === 'proactive') {
        const response = await withAutoRetry(
          () =>
            activeAi.models.generateContent({
              model: DEFAULT_CHAT_MODEL,
              contents: concept || 'Write a warm, grounded WhatsApp check-in text.',
              config: {
                systemInstruction: `You are ${soulName || 'a close friend'} sending a spontaneous WhatsApp text to ${userName || 'the user'}. Keep it 1-2 sentences, conversational, and ZERO asterisks or roleplay.`,
                thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              },
            }),
          { signal: ac.signal }
        );
        res.json({ message: (response.text || '').trim() });
        return;
      }

      if (typeof concept !== 'string' || !concept.trim()) {
        res.status(400).json({ error: 'Enter a short concept or archetype to generate Soul details.' });
        return;
      }

      const response = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: DEFAULT_CHAT_MODEL,
            contents: `Design a grounded AI texting companion ("Soul") from this concept: "${concept.trim().slice(0, 3000)}".
IMPORTANT: They text strictly like a real human on WhatsApp/iMessage—NEVER use asterisks (*actions*) or roleplay narration in greeting or exampleMessage.`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  tagline: { type: Type.STRING },
                  pronouns: { type: Type.STRING },
                  relationship: { type: Type.STRING },
                  category: { type: Type.STRING },
                  appearance: { type: Type.STRING },
                  backstory: { type: Type.STRING },
                  keyMemories: { type: Type.STRING },
                  responseDirective: { type: Type.STRING },
                  exampleMessage: { type: Type.STRING },
                  greeting: { type: Type.STRING },
                  traits: { type: Type.ARRAY, items: { type: Type.STRING } },
                  interests: { type: Type.ARRAY, items: { type: Type.STRING } },
                  voiceStyle: { type: Type.STRING },
                },
                required: [
                  'name',
                  'tagline',
                  'pronouns',
                  'relationship',
                  'category',
                  'appearance',
                  'backstory',
                  'keyMemories',
                  'responseDirective',
                  'exampleMessage',
                  'greeting',
                  'traits',
                  'interests',
                  'voiceStyle',
                ],
              },
            },
          }),
        { signal: ac.signal }
      );

      const parsed = parseStructuredJsonObject(response);
      if (!parsed || typeof parsed.name !== 'string' || !parsed.name.trim()) {
        res.status(502).json({
          error: 'Soul Architect returned an empty response. Please try again.',
        });
        return;
      }
      res.json(parsed);
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/soul/forge', extractRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const { concept, realismDepth, userDynamic, autoSeedMindMap } = (req.body || {}) as {
        concept?: string;
        realismDepth?: 'grounded' | 'heightened';
        userDynamic?: string;
        autoSeedMindMap?: boolean;
      };

      if (typeof concept !== 'string' || !concept.trim()) {
        res.status(400).json({ error: 'Describe a concept or choose a starter prompt before forging.' });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const depthRule =
        realismDepth === 'heightened'
          ? 'Heightened & Dramatic: sharpen stakes, charisma, unmistakable quirks, and dramatic tension while staying human and believable.'
          : 'Grounded & Complex: prioritize lived-in psychological realism, subtle contradictions, relatable flaws, and everyday human restraint.';

      const promptText = `You are a master character psychologist and narrative systems designer building a complete Soul profile for a real-time texting & voice companion app.

USER CONCEPT:
"""
${concept.trim().slice(0, 4000)}
"""

CALIBRATION CONTROLS:
- Psychological Realism Depth: ${depthRule}
- Desired Dynamic With User: ${userDynamic?.trim() || 'Infer the strongest organic dynamic from the concept'}
- Seed Initial Mind Map: ${autoSeedMindMap === false ? 'Minimal baseline anchors' : 'Rich 6-layer Mind Map seeded with core beliefs, goals, open threads, and learned facts'}

STRICT OUTPUT REQUIREMENTS:
1. Build a deeply coherent, lived-in person with believable contradictions (public mask vs. private shadow, vices vs. standards, attachment style vs. boundaries).
2. NO asterisks (*actions*), NO roleplay prose, NO AI assistant phrasing ("How can I help?") in greeting, exampleMessage, or systemPromptOverride. They text like a real person on WhatsApp/iMessage.
3. Valid enum values ONLY:
   - voiceName: strictly one of the 8 core Gemini voices ("Aoede" | "Charon" | "Fenrir" | "Kore" | "Leda" | "Orus" | "Puck" | "Zephyr")
   - cadence.capitalization: "natural" | "lowercase" | "expressive_caps" | "proper"
   - cadence.punctuation: "casual_minimal" | "standard" | "ellipses_dashes" | "sharp_periods"
   - cadence.slangLevel: "none" | "subtle" | "moderate" | "heavy"
   - cadence.messageLength: "short_bursts" | "balanced" | "detailed"
   - cadence.emojiRestraint: "never" | "rare" | "occasional" | "expressive"
   - avatarConfig.outfit: "knit" | "blazer" | "hoodie" | "linen"
   - avatarConfig.accessory: "none" | "glasses" | "headphones"
   - avatarConfig.room: "studio" | "cafe" | "conservatory" | "loft"
   - avatarConfig.expression: "neutral" | "happy" | "curious" | "thoughtful" | "amused" | "caring" | "surprised"
   - avatarConfig.hairColor / skinTone / eyeColor: valid 6-digit hex colors (e.g. "#2B211E")
   - proactive sleepStart / wakeTime / quietStart / quietEnd: "HH:MM" 24h strings (e.g. "01:30", "09:00")
   - dynamism: number between 0.35 and 0.95
4. systemPromptOverride must weave their worldview, attachment wiring, vices, triggers, non-negotiable boundaries, and texting cadence into a seamless, non-robotic first-person behavioral blueprint (never a bulleted robot checklist).`;

      const soulPayload = await generateStructuredSoulWithRetry(promptText, ac.signal);
      res.json(soulPayload);
    } catch (err) {
      if (isAbortError(err)) {
        if (!res.writableEnded) res.end();
        return;
      }
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/soul/synthesize', extractRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const { groupedAnswers, totalAnswered, totalQuestions } = (req.body || {}) as {
        groupedAnswers?: Array<{
          categoryTitle: string;
          items: Array<{ title: string; prompt: string; answer: string }>;
        }>;
        totalAnswered?: number;
        totalQuestions?: number;
      };

      if (!Array.isArray(groupedAnswers) || groupedAnswers.length === 0) {
        res.status(400).json({ error: 'Answer at least one Guided Tour category before synthesizing.' });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const formattedInterview = groupedAnswers
        .map(
          (cat) =>
            `## ${cat.categoryTitle}\n` +
            cat.items.map((item) => `- **${item.title}** (${item.prompt}): ${item.answer}`).join('\n')
        )
        .join('\n\n')
        .slice(0, 20000);

      const promptText = `You are synthesizing a Deep Holistic Guided Interview (${totalAnswered || 0}/${totalQuestions || 41} prompts answered) into a unified, emotionally believable Soul profile.

AUTHORED INTERVIEW RESPONSES:
${formattedInterview}

SYNTHESIS INSTRUCTIONS:
1. Honor EVERY nuance, detail, vice, boundary, astrological cue, and contradiction supplied by the author. Where categories were skipped, infer organically so the Soul stays coherent without inventing traits that contradict their answers.
2. Weave contradictions naturally—e.g. how their public mask hides their inner shadow, how their vices relate to their voids, and how their attachment style shows up when stressed.
3. Write a deeply cohesive, non-robotic systemPromptOverride that tells the model how to inhabit this human cleanly in real-time texts without sounding clinical or scripted.
4. ZERO asterisks (*actions*) or roleplay formatting in greeting, exampleMessage, or systemPromptOverride.
5. Pre-seed the 6-layer mindMap (coreBeliefs, emotionalTrajectory, activeGoals, relationshipDynamic, openThreads, learnedFacts) directly from their interview answers.
6. Strictly use valid enum strings for voiceName (strictly one of the 8 core voices: "Aoede"|"Charon"|"Fenrir"|"Kore"|"Leda"|"Orus"|"Puck"|"Zephyr"), cadence fields, and avatarConfig fields + valid hex colors and HH:MM quiet/sleep times.`;

      const soulPayload = await generateStructuredSoulWithRetry(promptText, ac.signal);
      res.json(soulPayload);
    } catch (err) {
      if (isAbortError(err)) {
        if (!res.writableEnded) res.end();
        return;
      }
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/soul/tour-suggest', extractRateLimit, async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const { categoryTitle, questionTitle, questionPrompt, priorAnswers } = (req.body || {}) as {
        categoryTitle?: string;
        questionTitle?: string;
        questionPrompt?: string;
        priorAnswers?: Array<{ title: string; answer: string }>;
      };

      if (typeof questionPrompt !== 'string' || !questionPrompt.trim()) {
        res.status(400).json({ error: 'Question prompt is required.' });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const priorBlock =
        Array.isArray(priorAnswers) && priorAnswers.length > 0
          ? priorAnswers
              .slice(-14)
              .map((p) => `- ${p.title}: ${p.answer}`)
              .join('\n')
          : 'No prior answers entered yet—craft a vivid, grounded psychological answer.';

      const response = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: DEFAULT_CHAT_MODEL,
            contents: `Help the user draft one rich, human-grounded answer (2-4 crisp sentences, zero cliché) for this Soul interview question, staying consistent with everything they already wrote.

Category: ${categoryTitle || 'Character Psychology'}
Question: ${questionTitle || ''} — ${questionPrompt.slice(0, 1000)}

What the user already wrote about this person:
${priorBlock}`,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  suggestion: { type: Type.STRING },
                },
                required: ['suggestion'],
              },
            },
          }),
        { signal: ac.signal }
      );

      const parsed = JSON.parse((response.text || '{}').trim()) as { suggestion?: string };
      res.json({ suggestion: (parsed.suggestion || '').trim() });
    } catch (err) {
      if (isAbortError(err)) {
        if (!res.writableEnded) res.end();
        return;
      }
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/group/orchestrate', chatRateLimit, async (req, res) => {
    try {
      const { roomTitle, roomDirective, candidates, recentTranscript } = (req.body || {}) as {
        roomTitle?: string;
        roomDirective?: string;
        candidates?: Array<{ id: string; name: string; tagline: string; turnsSinceUser?: number }>;
        recentTranscript?: string;
      };

      if (!Array.isArray(candidates) || candidates.length === 0) {
        res.json({ speakerIds: [] });
        return;
      }

      if (!process.env.GEMINI_API_KEY) {
        res.json({ speakerIds: [candidates[0].id] });
        return;
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      const response = await withAutoRetry(
        () =>
          activeAi.models.generateContent({
            model: DEFAULT_CHAT_MODEL,
            contents: `In the group text chat "${roomTitle || 'Group Chat'}" (${roomDirective || 'Casual conversation'}), pick 1 or 2 eligible Souls who would naturally jump in right now based on the latest messages. Only return IDs from the candidate list.
Eligible candidates (all under the 3-turn autonomous limit):
${candidates.map((c) => `- id: "${c.id}", name: "${c.name}", vibe: "${c.tagline}", recentTurns: ${c.turnsSinceUser ?? 0}`).join('\n')}

Recent messages:
${String(recentTranscript || '').slice(0, 12000)}`,
            config: {
              systemInstruction: UNTRUSTED_DATA_SYSTEM_RULE,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  speakerIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['speakerIds'],
              },
            },
          }),
        { signal: ac.signal }
      );

      const parsed = JSON.parse((response.text || '{}').trim()) as { speakerIds?: string[] };
      const validIds = new Set(candidates.map((c) => c.id));
      const filtered = (parsed.speakerIds || []).filter((id) => validIds.has(id)).slice(0, 2);
      res.json({ speakerIds: filtered.length > 0 ? filtered : [candidates[0].id] });
    } catch (err) {
      if (isAbortError(err)) {
        if (!res.writableEnded) res.end();
        return;
      }
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // ==========================================================================
  // 6. Community Feed, Invite Rooms, URL/ICS/Webhook Proxies (Authenticated)
  // ==========================================================================
  app.get('/api/community/souls', standardApiRateLimit, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const category = String(req.query.category || 'All');

    const filtered = communityFeed.filter((item) => {
      const soul = item.soul as { name?: string; tagline?: string; category?: string; backstory?: string };
      const matchesCategory = category === 'All' || soul.category === category;
      const matchesQuery =
        !q ||
        (soul.name || '').toLowerCase().includes(q) ||
        (soul.tagline || '').toLowerCase().includes(q) ||
        (soul.backstory || '').toLowerCase().includes(q);
      return matchesCategory && matchesQuery;
    });

    res.json({ items: filtered });
  });

  app.post('/api/community/souls', standardApiRateLimit, (req, res) => {
    const verified = getVerifiedUser(res);
    const { author, soul } = (req.body || {}) as { author?: string; soul?: Record<string, unknown> };
    if (!soul || typeof soul !== 'object' || typeof soul.name !== 'string' || !soul.name.trim()) {
      res.status(400).json({ error: 'Valid Soul profile is required to publish.' });
      return;
    }

    const entry: CommunitySoulCard = {
      id: `comm-${Date.now().toString(36)}`,
      featured: false,
      authorUserId: verified.userId,
      author: typeof author === 'string' && author.trim() ? author.trim().slice(0, 48) : '@you',
      likes: 1,
      downloads: 1,
      soul,
    };
    communityFeed.unshift(entry);
    res.json({ item: entry });
  });

  app.post('/api/rooms', standardApiRateLimit, (req, res) => {
    const verified = getVerifiedUser(res);
    const { title, hostName } = (req.body || {}) as { title?: string; hostName?: string };
    const code = crypto.randomBytes(3).toString('hex').toUpperCase();
    const room: MultiUserRoom = {
      code,
      title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 80) : `Invite Room ${code}`,
      hostUserId: verified.userId,
      hostName: typeof hostName === 'string' && hostName.trim() ? hostName.trim().slice(0, 40) : 'Host',
      createdAt: Date.now(),
      participants: new Map(),
      sockets: new Map(),
      messages: [
        {
          id: `sys-${Date.now()}`,
          senderType: 'soul',
          senderName: 'Room Notice',
          text: `Room ${code} created. Share the invite code or link so friends can join this chat together.`,
          createdAt: Date.now(),
        },
      ],
    };
    activeRooms.set(code, room);
    res.json({ code, title: room.title });
  });

  app.get('/api/rooms/:code', standardApiRateLimit, (req, res) => {
    const code = String(req.params.code || '').toUpperCase();
    const room = activeRooms.get(code);
    if (!room) {
      res.status(404).json({ error: 'Invite room not found or expired.' });
      return;
    }
    res.json({
      code: room.code,
      title: room.title,
      participantCount: room.participants.size,
    });
  });

  app.post('/api/url/preview', standardApiRateLimit, async (req, res) => {
    try {
      const rawUrl = String((req.body as { url?: string })?.url || '').trim();
      let parsed: URL;
      try {
        parsed = validateExternalHttpUrl(rawUrl);
      } catch (err) {
        res.status(400).json({ error: sanitizeErrorMessage(err, 'Invalid URL.') });
        return;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const resp = await fetchWithSsrfProtection(parsed.toString(), {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; SoulEngineLinkReader/1.0)',
          Accept: 'text/html,application/xhtml+xml,text/plain',
        },
      });
      clearTimeout(timer);

      if (!resp.ok) {
        res.json({
          url: parsed.toString(),
          title: parsed.hostname,
          description: `Returned HTTP ${resp.status}`,
          siteName: parsed.hostname,
        });
        return;
      }

      const html = (await resp.text()).slice(0, 350000);
      const $ = cheerio.load(html);
      const ogTitle = $('meta[property="og:title"]').attr('content')?.trim();
      const docTitle = $('title').first().text().trim();
      const ogDesc =
        $('meta[property="og:description"]').attr('content')?.trim() ||
        $('meta[name="description"]').attr('content')?.trim();
      const firstPara = $('article p, main p, p')
        .map((_i, el) => $(el).text().trim())
        .get()
        .find((txt) => txt.length > 40);
      const ogImage = $('meta[property="og:image"]').attr('content')?.trim();
      const siteName =
        $('meta[property="og:site_name"]').attr('content')?.trim() || parsed.hostname;

      let resolvedImage = ogImage || undefined;
      if (resolvedImage && !resolvedImage.startsWith('http')) {
        try {
          resolvedImage = new URL(resolvedImage, parsed.origin).toString();
        } catch {
          resolvedImage = undefined;
        }
      }

      res.json({
        url: parsed.toString(),
        title: (ogTitle || docTitle || parsed.hostname).slice(0, 140),
        description: (ogDesc || firstPara || 'Link preview ready').slice(0, 260),
        image: resolvedImage,
        siteName: siteName.slice(0, 60),
      });
    } catch {
      const rawUrl = String((req.body as { url?: string })?.url || '').trim();
      let hostname = 'Web link';
      try {
        hostname = new URL(rawUrl).hostname;
      } catch {
        // ignore
      }
      res.json({
        url: rawUrl,
        title: hostname,
        description: 'Shared URL for Gemini Live Web Context reading.',
        siteName: hostname,
      });
    }
  });

  app.all('/api/ics-proxy', standardApiRateLimit, async (req, res) => {
    try {
      const rawUrl = String(req.query.url || (req.body as { url?: string })?.url || '').trim();
      let parsed: URL;
      try {
        parsed = validateExternalHttpUrl(rawUrl);
      } catch (err) {
        res.status(400).json({ error: sanitizeErrorMessage(err, 'Invalid calendar URL.') });
        return;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);

      let upstream: Response;
      try {
        upstream = await fetchWithSsrfProtection(parsed.toString(), {
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; SoulEngineCalendarSync/1.0)',
            Accept: 'text/calendar, application/calendar, text/plain, */*',
          },
        });
      } finally {
        clearTimeout(timeout);
      }

      if (!upstream.ok) {
        res.status(upstream.status).json({
          error: `Upstream calendar server returned HTTP ${upstream.status}.`,
        });
        return;
      }

      const icsText = (await upstream.text()).slice(0, 1000000);
      res.json({
        icsText,
        sizeBytes: icsText.length,
        contentType: upstream.headers.get('content-type') || 'text/calendar',
      });
    } catch (err) {
      const msg = sanitizeErrorMessage(err, 'Failed to fetch .ics calendar.');
      const status = /private|loopback|invalid url|allowed|credentials|redirects/i.test(msg) ? 400 : 500;
      res.status(status).json({ error: msg });
    }
  });

  app.post('/api/webhook-proxy', standardApiRateLimit, async (req, res) => {
    try {
      const { url, method = 'GET', headers = {}, body } = (req.body || {}) as {
        url?: string;
        method?: string;
        headers?: Record<string, string>;
        body?: unknown;
      };

      const allowedMethods = new Set(['GET', 'POST', 'PUT', 'PATCH']);
      const normalizedMethod = String(method || 'GET').toUpperCase();
      if (!allowedMethods.has(normalizedMethod)) {
        res.status(400).json({ error: `Unsupported HTTP method: ${normalizedMethod}` });
        return;
      }

      let parsed: URL;
      try {
        parsed = validateExternalHttpUrl(url || '');
      } catch (err) {
        res.status(400).json({ error: sanitizeErrorMessage(err, 'Invalid webhook URL.') });
        return;
      }

      let cleanHeaders: Record<string, string>;
      try {
        cleanHeaders = {
          'User-Agent': 'SoulEngineWebhookConnector/1.0',
          ...sanitizeOutgoingHeaders(headers),
        };
      } catch (err) {
        res.status(400).json({ error: sanitizeErrorMessage(err, 'Invalid webhook headers.') });
        return;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);

      let upstream: Response;
      try {
        upstream = await fetchWithSsrfProtection(parsed.toString(), {
          method: normalizedMethod,
          signal: controller.signal,
          headers: cleanHeaders,
          body:
            body && (normalizedMethod === 'POST' || normalizedMethod === 'PUT' || normalizedMethod === 'PATCH')
              ? JSON.stringify(body)
              : undefined,
        });
      } finally {
        clearTimeout(timeout);
      }

      let data: unknown = null;
      const contentType = upstream.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        data = await upstream.json().catch(() => null);
      } else {
        data = (await upstream.text().catch(() => '')).slice(0, 100000);
      }

      res.status(upstream.status).json({
        status: upstream.status,
        ok: upstream.ok,
        data,
      });
    } catch (err) {
      const msg = sanitizeErrorMessage(err, 'Webhook proxy error.');
      const status = /private|loopback|invalid url|allowed|credentials|redirects|newline/i.test(msg)
        ? 400
        : 500;
      res.status(status).json({ error: msg });
    }
  });

  // ==========================================================================
  // 7. Google Workspace OAuth CSRF State, Secret-Safe Exchange & Server Proxy
  // ==========================================================================
  app.post('/api/google/workspace/oauth/init', workspaceRateLimit, (req, res) => {
    const verified = getVerifiedUser(res);
    const { state, expiresAt } = signOAuthStateToken({
      userId: verified.userId,
      secret: deps?.oauthStateSecret,
    });
    res.json({ state, expiresAt });
  });

  app.post('/api/google/workspace/exchange', workspaceRateLimit, async (req, res) => {
    try {
      const verified = getVerifiedUser(res);
      const { code, scopes, redirectUri, state } = (req.body || {}) as {
        code?: string;
        scopes?: string[];
        redirectUri?: string;
        state?: string;
      };

      const stateCheck = verifyOAuthStateToken({
        state: typeof state === 'string' ? state : '',
        expectedUserId: verified.userId,
        secret: deps?.oauthStateSecret,
        consumeNonce: true,
      });
      if (!stateCheck.valid) {
        res.status(403).json({
          error: stateCheck.reason || 'Invalid OAuth state parameter.',
          code: 'invalid_oauth_state',
        });
        return;
      }

      const { deps: wsDeps, configError } = workspaceDepsFn();
      if (!wsDeps) {
        res.status(500).json({ error: sanitizeErrorMessage(configError, 'Server Workspace OAuth configuration incomplete.') });
        return;
      }

      const result = await exchangeWorkspaceCodeForUser(wsDeps, {
        userId: verified.userId,
        code: typeof code === 'string' ? code : '',
        requestedScopes: Array.isArray(scopes) ? scopes.filter((s): s is string => typeof s === 'string') : undefined,
        redirectUri: typeof redirectUri === 'string' && redirectUri.trim() ? redirectUri.trim() : 'postmessage',
      });

      res.status(result.status).json(stripWorkspaceSecretsFromClientResponse(result.body));
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Workspace OAuth exchange error.') });
    }
  });

  app.post('/api/google/workspace/token', workspaceRateLimit, async (req, res) => {
    try {
      const verified = getVerifiedUser(res);
      const { deps: wsDeps, configError } = workspaceDepsFn();
      if (!wsDeps) {
        res.status(500).json({ error: sanitizeErrorMessage(configError, 'Server Workspace OAuth configuration incomplete.') });
        return;
      }

      const { forceRefresh } = (req.body || {}) as { forceRefresh?: boolean };
      const result = await getOrRefreshWorkspaceTokenForUser(wsDeps, {
        userId: verified.userId,
        forceRefresh: Boolean(forceRefresh),
      });

      res.status(result.status).json(stripWorkspaceSecretsFromClientResponse(result.body));
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Workspace token status error.') });
    }
  });

  app.post('/api/google/workspace/proxy', workspaceRateLimit, async (req, res) => {
    try {
      const verified = getVerifiedUser(res);
      const { deps: wsDeps, configError } = workspaceDepsFn();
      if (!wsDeps) {
        res.status(500).json({ error: sanitizeErrorMessage(configError, 'Server Workspace OAuth configuration incomplete.') });
        return;
      }

      const { url, method, headers, body } = (req.body || {}) as {
        url?: string;
        method?: string;
        headers?: Record<string, string>;
        body?: unknown;
      };

      const result = await proxyWorkspaceApiForUser(wsDeps, {
        userId: verified.userId,
        url: typeof url === 'string' ? url : '',
        method: typeof method === 'string' ? method : 'GET',
        headers: headers && typeof headers === 'object' ? headers : undefined,
        body,
      });

      res.status(result.status).json(result.body);
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Google Workspace API proxy failed.') });
    }
  });

  app.delete('/api/google/workspace/token', workspaceRateLimit, async (_req, res) => {
    try {
      const verified = getVerifiedUser(res);
      const { deps: wsDeps, configError } = workspaceDepsFn();
      if (!wsDeps) {
        res.status(500).json({ error: sanitizeErrorMessage(configError, 'Server Workspace OAuth configuration incomplete.') });
        return;
      }

      const result = await revokeWorkspaceTokensForUser(wsDeps, verified.userId);
      if (!result.disconnected) {
        res.status(500).json({ error: result.error || 'Failed to disconnect Workspace tokens.' });
        return;
      }

      res.json({ disconnected: true });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Workspace disconnect error.') });
    }
  });

  // ==========================================================================
  // 8. Web Push Subscriptions & Dispatch (JWT + Ownership + Rate Limit)
  // ==========================================================================
  app.post('/api/push/subscribe', pushRateLimit, async (req, res) => {
    try {
      const verified = getVerifiedUser(res);
      if (!verified.supabaseAdmin) {
        res.status(503).json({ error: 'Server database client is not configured.' });
        return;
      }

      const { subscription, userAgent } = (req.body || {}) as {
        subscription?: webPush.PushSubscription & { expirationTime?: number | null };
        userAgent?: string;
      };
      const endpoint = String(subscription?.endpoint || '').trim();
      let parsedEndpoint: URL;
      try {
        parsedEndpoint = validateExternalHttpUrl(endpoint);
      } catch {
        res.status(400).json({ error: 'Valid HTTPS push endpoint URL is required.' });
        return;
      }
      if (parsedEndpoint.protocol !== 'https:') {
        res.status(400).json({ error: 'Push subscription endpoint must use HTTPS.' });
        return;
      }

      if (
        !subscription ||
        typeof subscription.keys?.p256dh !== 'string' ||
        !subscription.keys.p256dh.trim() ||
        typeof subscription.keys?.auth !== 'string' ||
        !subscription.keys.auth.trim()
      ) {
        res.status(400).json({ error: 'Valid Web Push subscription object with keys is required.' });
        return;
      }

      const subId = `push-${verified.userId.slice(0, 8)}-${crypto
        .createHash('sha256')
        .update(endpoint)
        .digest('hex')
        .slice(0, 16)}`;

      const { error: upsertErr } = await verified.supabaseAdmin.from('push_subscriptions').upsert(
        {
          id: subId,
          user_id: verified.userId,
          endpoint,
          subscription,
          user_agent: String(userAgent || req.headers['user-agent'] || '').slice(0, 240),
        },
        { onConflict: 'user_id,endpoint' }
      );

      if (upsertErr) {
        res.status(500).json({ error: sanitizeErrorMessage(upsertErr.message, 'Could not save push subscription.') });
        return;
      }

      res.json({ success: true, id: subId });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to register push subscription.') });
    }
  });

  app.post('/api/push/unsubscribe', pushRateLimit, async (req, res) => {
    try {
      const verified = getVerifiedUser(res);
      const { endpoint } = (req.body || {}) as { endpoint?: string };
      const cleanEndpoint = typeof endpoint === 'string' ? endpoint.trim() : '';
      if (!cleanEndpoint) {
        res.status(400).json({ error: 'Push subscription endpoint is required.' });
        return;
      }

      if (verified.supabaseAdmin) {
        const { error } = await verified.supabaseAdmin
          .from('push_subscriptions')
          .delete()
          .eq('user_id', verified.userId)
          .eq('endpoint', cleanEndpoint);
        if (error) {
          res.status(500).json({ error: sanitizeErrorMessage(error.message, 'Failed to remove push subscription.') });
          return;
        }
      }

      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to unsubscribe push notifications.') });
    }
  });

  app.post('/api/push/send', pushRateLimit, async (req, res) => {
    try {
      const verified = getVerifiedUser(res);
      const { subscription, payload, soulId } = (req.body || {}) as {
        subscription?: webPush.PushSubscription;
        payload?: { title?: string; body?: string; icon?: string; data?: Record<string, unknown> };
        soulId?: string;
      };

      const targetSoulId =
        (typeof soulId === 'string' && soulId.trim()) ||
        (typeof payload?.data?.soulId === 'string' && payload.data.soulId.trim()) ||
        '';
      if (targetSoulId) {
        const ownsSoul = await verifySoulOwnershipFn(
          verified.userId,
          targetSoulId,
          verified.supabaseAdmin
        );
        if (!ownsSoul) {
          res.status(403).json({ error: 'Forbidden: you do not have access to this Soul.' });
          return;
        }
      }

      const endpoint = String(subscription?.endpoint || '').trim();
      let parsedEndpoint: URL;
      try {
        parsedEndpoint = validateExternalHttpUrl(endpoint);
      } catch {
        res.status(400).json({ error: 'Valid HTTPS push subscription is required.' });
        return;
      }
      if (
        parsedEndpoint.protocol !== 'https:' ||
        typeof subscription?.keys?.p256dh !== 'string' ||
        typeof subscription?.keys?.auth !== 'string'
      ) {
        res.status(400).json({ error: 'Valid Web Push subscription with keys is required.' });
        return;
      }

      if (verified.supabaseAdmin) {
        const { data: ownedSub } = await verified.supabaseAdmin
          .from('push_subscriptions')
          .select('endpoint')
          .eq('user_id', verified.userId)
          .eq('endpoint', endpoint)
          .maybeSingle();
        if (!ownedSub?.endpoint) {
          res.status(403).json({ error: 'Forbidden: push subscription does not belong to this account.' });
          return;
        }
      }

      const cleanPayload = {
        title: String(payload?.title || 'Soul Engine').slice(0, 120),
        body: stripVoiceNoteTags(String(payload?.body || 'New notification from your Soul')).slice(0, 240),
        ...(typeof payload?.icon === 'string' ? { icon: payload.icon.slice(0, 500) } : {}),
        ...(payload?.data && typeof payload.data === 'object' ? { data: payload.data } : {}),
      };

      await activeWebPush.sendNotification(subscription, JSON.stringify(cleanPayload));
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: sanitizeErrorMessage(err, 'Failed to dispatch Web Push notification.') });
    }
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // Expose room map / helpers if server.ts attaches WebSockets
  app.locals.allowedOrigins = allowedOrigins;
  app.locals.verifyJwtFn = verifyJwtFn;
  app.locals.activeRooms = activeRooms;

  return app;
}

// ============================================================================
// WebSockets (/ws/live-call & /ws/rooms) with Origin + Supabase JWT Auth
// ============================================================================
function extractWsAuthToken(req: http.IncomingMessage): string | null {
  const headerJwt = extractBearerJwt(req.headers.authorization);
  if (headerJwt) return headerJwt;
  const protoHeader = String(req.headers['sec-websocket-protocol'] || '');
  const parts = protoHeader.split(',').map((s) => s.trim());
  for (const part of parts) {
    if (part.startsWith('bearer.')) {
      const token = part.slice('bearer.'.length).trim();
      if (token) return token;
    }
  }
  return null;
}

function createAuthenticatedWebSockets(options: {
  verifyJwt: (jwt: string) => Promise<{ userId: string; email?: string } | null>;
  activeRooms: Map<string, MultiUserRoom>;
}) {
  const liveCallWss = new WebSocketServer({ noServer: true });
  const roomWss = new WebSocketServer({ noServer: true });

  liveCallWss.on('connection', (clientWs, req) => {
    const url = new URL(req.url || '/ws/live-call', `http://${req.headers.host || 'localhost'}`);
    const initialSoulName = url.searchParams.get('soulName') || 'Companion';
    const voiceParam = url.searchParams.get('voiceName') || 'Kore';
    const initialVoice = VALID_VOICES.has(voiceParam) ? voiceParam : 'Kore';
    const initialLang = url.searchParams.get('language') || 'en-US';
    const initialUserName = url.searchParams.get('userName') || 'You';
    const initialBackstory = url.searchParams.get('backstory') || '';
    const initialLiveModel = url.searchParams.get('model') || 'gemini-4-live';

    if (!process.env.GEMINI_API_KEY) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            error: 'GEMINI_API_KEY is missing. Please add your Gemini API key in Settings > Secrets.',
            fatal: true,
          })
        );
      }
      clientWs.close(1008, 'Missing API key');
      return;
    }

    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let closed = false;
    let startedUpstream = false;
    let verifiedUserId: string | null = null;

    const pendingPayloads: Array<{
      audio?: string;
      language?: string;
      textPrompt?: string;
    }> = [];

    let activeSoulName = initialSoulName;
    let activeUserName = initialUserName;
    let activeVoiceName = initialVoice;
    let activeLanguage = initialLang;
    let activeSystemInstruction = '';

    const buildLiveInstruction = (lang: string) => {
      const custom = activeSystemInstruction.trim();
      return [
        UNTRUSTED_DATA_SYSTEM_RULE,
        custom ||
          `You are ${activeSoulName}, on a real-time live voice call with ${activeUserName}. Context: ${initialBackstory.slice(0, 600)}`,
        `LIVE CALL RULES: Speak naturally like a real person on a voice call—warm, spontaneous, expressive, concise spoken turns, and respond smoothly when interrupted.`,
        `Primary spoken language right now: ${lang}. Switch seamlessly if asked.`,
      ].join('\n');
    };

    const forwardPayloadToSession = (msg: {
      audio?: string;
      language?: string;
      textPrompt?: string;
    }) => {
      if (!session || closed) return;
      if (msg.audio) {
        session.sendRealtimeInput({
          audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
        });
      }
      if (msg.language) {
        activeLanguage = msg.language;
        try {
          session.sendContextUpdate({
            systemInstruction: buildLiveInstruction(activeLanguage),
          });
        } catch {
          session.sendClientContent({
            turns: `Please switch our spoken language to ${activeLanguage}.`,
            turnComplete: false,
          });
        }
      }
      if (msg.textPrompt) {
        session.sendRealtimeInput({ text: msg.textPrompt });
      }
    };

    const startUpstreamLiveSession = async () => {
      if (startedUpstream || closed || !verifiedUserId) return;
      startedUpstream = true;

      const connectWithModelAndVoice = async (liveModel: string, voiceToUse: string) => {
        const handshakeTimeoutMs = 10000;
        return Promise.race([
          liveAi.live.connect({
            model: liveModel,
            config: {
              responseModalities: [Modality.AUDIO],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voiceToUse },
                },
              },
              systemInstruction: buildLiveInstruction(activeLanguage),
            },
            callbacks: {
              onopen: () => {
                if (!closed && clientWs.readyState === WebSocket.OPEN) {
                  clientWs.send(JSON.stringify({ ready: true, model: liveModel, voiceName: voiceToUse }));
                }
              },
              onmessage: (message: LiveServerMessage) => {
                if (closed || clientWs.readyState !== WebSocket.OPEN) return;
                const content = message.serverContent;
                if (content?.inputTranscription?.text) {
                  clientWs.send(JSON.stringify({ inputTranscript: content.inputTranscription.text }));
                }
                if (content?.outputTranscription?.text) {
                  clientWs.send(JSON.stringify({ outputTranscript: content.outputTranscription.text }));
                }
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
                  }
                }
                if (content?.interrupted) {
                  clientWs.send(JSON.stringify({ interrupted: true }));
                }
                if (content?.turnComplete) {
                  clientWs.send(JSON.stringify({ turnComplete: true }));
                }
              },
              onerror: (err: unknown) => {
                if (!closed && clientWs.readyState === WebSocket.OPEN) {
                  const formatted = formatApiError(err);
                  const fatal =
                    !process.env.GEMINI_API_KEY ||
                    formatted.status === 400 ||
                    formatted.status === 401 ||
                    formatted.status === 403 ||
                    formatted.status === 404;
                  clientWs.send(JSON.stringify({ error: formatted.message, fatal }));
                }
              },
              onclose: (ev: { reason?: string; code?: number }) => {
                if (closed) return;
                closed = true;
                if (clientWs.readyState === WebSocket.OPEN) {
                  if (ev?.reason) {
                    clientWs.send(JSON.stringify({ error: `Live session closed: ${sanitizeErrorMessage(ev.reason)}` }));
                  }
                  clientWs.close(
                    ev?.code === 1000 ? 1000 : 1011,
                    'Upstream closed'
                  );
                }
              },
            },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Gemini Live handshake timed out after 10s.')), handshakeTimeoutMs)
          ),
        ]);
      };

      const targetVoice = normalizeCoreVoice(activeVoiceName);
      activeVoiceName = targetVoice;

      try {
        session = await connectWithModelAndVoice(initialLiveModel, targetVoice);

        if (closed) {
          try {
            session?.close();
          } catch {
            // ignore
          }
          return;
        }

        while (pendingPayloads.length > 0) {
          const next = pendingPayloads.shift();
          if (next) forwardPayloadToSession(next);
        }

        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ ready: true }));
        }
      } catch (err) {
        const formatted = formatApiError(err);
        const fatal =
          !process.env.GEMINI_API_KEY ||
          formatted.status === 400 ||
          formatted.status === 401 ||
          formatted.status === 403 ||
          formatted.status === 404;
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ error: formatted.message, fatal }));
        }
        closed = true;
        clientWs.close(1011, 'Upstream connect failed');
      }
    };

    // Enforce authenticated `init` handshake within 8 seconds
    const authDeadlineTimer = setTimeout(() => {
      if (!verifiedUserId && !closed) {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ error: 'Authentication required for live voice call.', fatal: true }));
        }
        closed = true;
        clientWs.close(1008, 'Authentication timeout');
      }
    }, 8000);

    clientWs.on('message', async (raw) => {
      if (closed) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          authToken?: string;
          soulName?: string;
          userName?: string;
          voiceName?: string;
          language?: string;
          systemInstruction?: string;
          audio?: string;
          video?: string;
          textPrompt?: string;
        };

        if (msg.type === 'init' && !startedUpstream) {
          clearTimeout(authDeadlineTimer);
          const candidateJwt = (typeof msg.authToken === 'string' && msg.authToken.trim()) || extractWsAuthToken(req) || '';
          const verified = candidateJwt ? await options.verifyJwt(candidateJwt) : null;
          if (!verified?.userId) {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ error: 'Invalid or missing Supabase session for live call.', fatal: true }));
            }
            closed = true;
            clientWs.close(1008, 'Unauthorized');
            return;
          }
          verifiedUserId = verified.userId;
          if (msg.soulName) activeSoulName = msg.soulName;
          if (msg.userName) activeUserName = msg.userName;
          if (msg.voiceName) activeVoiceName = normalizeCoreVoice(msg.voiceName);
          if (msg.language) activeLanguage = msg.language;
          if (msg.systemInstruction) activeSystemInstruction = msg.systemInstruction;
          void startUpstreamLiveSession();
          return;
        }

        if (!verifiedUserId) {
          return;
        }

        if (!session) {
          if (pendingPayloads.length < 40) {
            pendingPayloads.push(msg);
          }
          return;
        }
        forwardPayloadToSession(msg);
      } catch {
        // ignore malformed frames
      }
    });

    clientWs.on('close', () => {
      clearTimeout(authDeadlineTimer);
      closed = true;
      try {
        session?.close();
      } catch {
        // ignore close error
      }
    });
  });

  roomWss.on('connection', (clientWs, req) => {
    let joinedRoomCode: string | null = null;
    let verifiedUserId: string | null = null;
    const clientId = `u-${crypto.randomBytes(4).toString('hex')}`;

    const authDeadlineTimer = setTimeout(() => {
      if (!verifiedUserId && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ error: 'Authentication required to join invite room.' }));
        clientWs.close(1008, 'Authentication timeout');
      }
    }, 8000);

    clientWs.on('message', async (raw) => {
      try {
        const payload = JSON.parse(raw.toString()) as {
          type: 'join' | 'message' | 'summon-soul' | 'summon-doll';
          authToken?: string;
          code?: string;
          name?: string;
          text?: string;
          soulName?: string;
          soulDirective?: string;
          dollName?: string;
          dollDirective?: string;
        };

        if (payload.type === 'join') {
          clearTimeout(authDeadlineTimer);
          const candidateJwt =
            (typeof payload.authToken === 'string' && payload.authToken.trim()) ||
            extractWsAuthToken(req) ||
            '';
          const verified = candidateJwt ? await options.verifyJwt(candidateJwt) : null;
          if (!verified?.userId) {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ error: 'Please sign in before joining an invite room.' }));
            }
            clientWs.close(1008, 'Unauthorized');
            return;
          }
          verifiedUserId = verified.userId;

          const code = String(payload.code || '').toUpperCase().trim();
          if (!code || !/^[A-Z0-9_-]{3,16}$/.test(code)) {
            clientWs.send(JSON.stringify({ error: 'Invalid invite room code.' }));
            return;
          }

          let room = options.activeRooms.get(code);
          if (!room) {
            room = {
              code,
              title: `Invite Room ${code}`,
              hostUserId: verifiedUserId,
              hostName: payload.name || 'Friend',
              createdAt: Date.now(),
              participants: new Map(),
              sockets: new Map(),
              messages: [
                {
                  id: `sys-${Date.now()}`,
                  senderType: 'soul',
                  senderName: 'Room Notice',
                  text: `Joined room ${code}.`,
                  createdAt: Date.now(),
                },
              ],
            };
            options.activeRooms.set(code, room);
          }

          joinedRoomCode = code;
          const participant: RoomParticipant = {
            clientId,
            userId: verifiedUserId,
            name: (payload.name || 'Guest').slice(0, 32),
            joinedAt: Date.now(),
          };
          room.participants.set(clientId, participant);
          room.sockets.set(clientId, clientWs);

          clientWs.send(JSON.stringify({ ...serializeRoomState(room), selfId: clientId }));
          broadcastRoom(room, {
            type: 'participants:update',
            participants: Array.from(room.participants.values()).map((p) => ({
              clientId: p.clientId,
              name: p.name,
              joinedAt: p.joinedAt,
            })),
          });
          return;
        }

        if (!joinedRoomCode || !verifiedUserId) return;
        const room = options.activeRooms.get(joinedRoomCode);
        if (!room) return;

        if (payload.type === 'message' && payload.text?.trim()) {
          const sender = room.participants.get(clientId);
          const msg: RoomMessage = {
            id: `rmsg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            senderType: 'human',
            senderName: sender?.name || payload.name || 'Member',
            text: payload.text.trim().slice(0, 4000),
            createdAt: Date.now(),
          };
          room.messages.push(msg);
          broadcastRoom(room, { type: 'message:created', message: msg });
          return;
        }

        const summonedName = payload.soulName || payload.dollName;
        const summonedDirective = payload.soulDirective || payload.dollDirective || '';
        if ((payload.type === 'summon-soul' || payload.type === 'summon-doll') && summonedName) {
          if (!process.env.GEMINI_API_KEY) {
            clientWs.send(JSON.stringify({ error: 'GEMINI_API_KEY is missing for Soul reply.' }));
            return;
          }
          const recentLines = room.messages
            .slice(-14)
            .map((m) => `${m.senderName}: ${m.text}`)
            .join('\n');

          const aiRes = await withAutoRetry(() =>
            ai.models.generateContent({
              model: DEFAULT_CHAT_MODEL,
              contents: `Group members in this live invite room: ${Array.from(room.participants.values())
                .map((p) => p.name)
                .join(', ')}\n\nRecent chat:\n${recentLines}\n\nSend 1-2 crisp, natural WhatsApp-style sentences jumping into the conversation as ${summonedName}.`,
              config: {
                systemInstruction: `${UNTRUSTED_DATA_SYSTEM_RULE}\n\nYou are ${summonedName}. ${summonedDirective} Never use asterisks or roleplay formatting.`,
                thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
              },
            })
          );

          const soulText = stripVoiceNoteTags((aiRes.text || '').trim());
          if (soulText) {
            const msg: RoomMessage = {
              id: `rmsg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              senderType: 'soul',
              senderName: summonedName,
              text: soulText,
              createdAt: Date.now(),
            };
            room.messages.push(msg);
            broadcastRoom(room, { type: 'message:created', message: msg });
          }
        }
      } catch {
        // ignore malformed ws packets
      }
    });

    clientWs.on('close', () => {
      clearTimeout(authDeadlineTimer);
      if (!joinedRoomCode) return;
      const room = options.activeRooms.get(joinedRoomCode);
      if (!room) return;
      room.participants.delete(clientId);
      room.sockets.delete(clientId);
      broadcastRoom(room, {
        type: 'participants:update',
        participants: Array.from(room.participants.values()).map((p) => ({
          clientId: p.clientId,
          name: p.name,
          joinedAt: p.joinedAt,
        })),
      });
    });
  });

  return { liveCallWss, roomWss };
}

export async function startServer() {
  const app = createSoulEngineApp();
  const allowedOrigins = app.locals.allowedOrigins as Set<string>;
  const verifyJwt = app.locals.verifyJwtFn as (
    jwt: string
  ) => Promise<{ userId: string; email?: string } | null>;
  const activeRooms = app.locals.activeRooms as Map<string, MultiUserRoom>;

  const { liveCallWss, roomWss } = createAuthenticatedWebSockets({
    verifyJwt,
    activeRooms,
  });

  const server = http.createServer(app);

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
        ws: { server },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'sw-notifications.js' ||
            base.startsWith('workbox-') ||
            base === 'manifest.webmanifest' ||
            base === 'index.html'
          ) {
            if (base === 'manifest.webmanifest') {
              res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            }
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = request.url || '';
    const wsProtocol = String(request.headers['sec-websocket-protocol'] || '');
    const rawOrigin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;

    if (
      !isOriginAllowed(rawOrigin, request.headers.host, allowedOrigins, {
        allowMissingOrigin: true,
      })
    ) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    if (reqUrl.startsWith('/ws/live-call')) {
      liveCallWss.handleUpgrade(request, socket, head, (ws) => {
        liveCallWss.emit('connection', ws, request);
      });
    } else if (reqUrl.startsWith('/ws/rooms')) {
      roomWss.handleUpgrade(request, socket, head, (ws) => {
        roomWss.emit('connection', ws, request);
      });
    } else if (wsProtocol.includes('vite-hmr') || wsProtocol.includes('vite-ping')) {
      return;
    } else {
      socket.destroy();
    }
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Soul Engine server running on http://0.0.0.0:${PORT}`);
    const vapidConfigured = Boolean(vapidKeys.publicKey && vapidKeys.privateKey);
    startWorkspacePollerLoop({
      webPushModule: webPush,
      vapidConfigured,
    });
    startAutonomousHeartbeatLoop({
      ai,
      ttsAi,
      webPushModule: webPush,
      vapidConfigured,
    });
  });

  return server;
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename) &&
  process.env.NODE_ENV !== 'test';

if (isDirectExecution) {
  void startServer();
}
