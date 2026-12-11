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
  type ContentListUnion,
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
  unwrapApiErrorMessage,
  withAutoRetry,
} from './src/utils/retryEngine.ts';
import {
  fetchWithSsrfProtection,
  sanitizeOutgoingHeaders,
  validateExternalHttpUrl,
} from './src/utils/ssrfGuard.ts';
import {
  ALL_VOICE_IDS,
  CORE_LIVE_VOICES,
  type CoreLiveVoice,
  getLiveFallbackVoice,
  getVoiceMeta,
  isValidVoiceId,
  normalizeCoreVoice,
} from './src/constants/geminiVoices.ts';
import { describeCadenceRules } from './src/utils/cadenceRules.ts';
import {
  BACKGROUND_FALLBACK_CANDIDATES,
  CHAT_FALLBACK_CANDIDATES,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_LIVE_MODEL,
  DEFAULT_TEXT_MODEL,
  FAST_GEMINI_FALLBACK_CANDIDATES,
  LIVE_CALL_FALLBACK_CANDIDATES,
  TEXT_GENERATION_MODELS,
  TRANSCRIBE_FALLBACK_CANDIDATES,
  isExcludedLegacyModel,
  normalizeEmbeddingModel,
  normalizeLiveModel,
  normalizeTextModel,
  normalizeTtsModel,
} from './src/constants/modelRegistry.ts';
import {
  GOOGLE_WORKSPACE_OAUTH_PARAMS,
  GOOGLE_WORKSPACE_OAUTH_SCOPES,
  createWorkspaceServerDeps,
  exchangeWorkspaceCodeForUser,
  extractBearerJwt,
  getOrRefreshWorkspaceTokenForUser,
  getSupabaseAdminClient,
  proxyWorkspaceApiForUser,
  revokeWorkspaceTokensForUser,
  stripWorkspaceSecretsFromClientResponse,
  verifySupabaseUserJwt,
} from './src/utils/googleWorkspaceServer.ts';
import {
  GMAIL_FUNCTION_DECLARATIONS,
  gmailCreateDraft,
  handleGmailToolCall,
  sendGmailMessage,
} from './server/workspace/gmail.ts';
import {
  CALENDAR_FUNCTION_DECLARATIONS,
  handleCalendarToolCall,
} from './server/workspace/calendar.ts';
import {
  TASKS_FUNCTION_DECLARATIONS,
  handleTasksToolCall,
  tasksCompleteTask,
} from './server/workspace/tasks.ts';
import {
  appendModelCandidateAndToolResponses,
  sanitizeFunctionDeclarations,
  wrapFunctionResponsePayload,
} from './src/utils/serverSecurity.ts';
import {
  createUntrustedExternalDataStreamSanitizer,
  stripUntrustedExternalData,
} from './src/utils/promptSanitizer.ts';

const SANITIZED_GMAIL_DECLARATIONS = sanitizeFunctionDeclarations(GMAIL_FUNCTION_DECLARATIONS);
const SANITIZED_CALENDAR_DECLARATIONS = sanitizeFunctionDeclarations(CALENDAR_FUNCTION_DECLARATIONS);
const SANITIZED_TASKS_DECLARATIONS = sanitizeFunctionDeclarations(TASKS_FUNCTION_DECLARATIONS);

async function checkWorkspaceScopesForTool(
  userId: string,
  toolName: string
): Promise<{
  ok: true;
} | {
  ok: false;
  card: {
    actionType: 'workspace_reconnect_card';
    missingScopes: string[];
    serviceLabel: string;
  };
}> {
  const { deps } = createWorkspaceServerDeps();
  if (!deps) return { ok: true };
  const tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, { userId });
  const grantedScopes: string[] = Array.isArray(tokenRes.body?.scopes)
    ? (tokenRes.body.scopes as string[])
    : [];

  const isGmail = toolName.startsWith('gmail_');
  const isCalendar = toolName.startsWith('calendar_');
  const isTasks = toolName.startsWith('tasks_');

  const requiredScopes = isGmail
    ? [
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.settings.basic',
      ]
    : isCalendar
      ? ['https://www.googleapis.com/auth/calendar']
      : isTasks
        ? ['https://www.googleapis.com/auth/tasks']
        : [];

  const serviceLabel = isGmail
    ? 'Gmail'
    : isCalendar
      ? 'Google Calendar'
      : isTasks
        ? 'Google Tasks'
        : 'Google Workspace';

  if (tokenRes.status !== 200 || typeof tokenRes.body?.access_token !== 'string' || !tokenRes.body.access_token) {
    return {
      ok: false,
      card: {
        actionType: 'workspace_reconnect_card',
        missingScopes: requiredScopes,
        serviceLabel,
      },
    };
  }

  const missingScopes = requiredScopes.filter((s) => !grantedScopes.includes(s));
  if (missingScopes.length > 0) {
    return {
      ok: false,
      card: {
        actionType: 'workspace_reconnect_card',
        missingScopes,
        serviceLabel,
      },
    };
  }

  return { ok: true };
}
import { startAutonomousHeartbeatLoop } from './src/utils/autonomousHeartbeat.ts';
import {
  PROACTIVE_PUSH_INTERVAL_MS,
  runProactivePushOutreachCycle,
  startProactivePushOutreachLoop,
} from './src/utils/proactivePushOutreach.ts';
export {
  PROACTIVE_PUSH_INTERVAL_MS,
  runProactivePushOutreachCycle,
  startProactivePushOutreachLoop,
};
import {
  buildTtsPromptParts,
  executeLockedVoiceTtsWithFallback,
  isFatalAuthError,
  isModelNotFoundOrUnsupportedError,
  isRateLimitOrQuotaError,
} from './src/utils/ttsModelFallback.ts';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  createCorsMiddleware,
  createRateLimitMiddleware,
  createSecurityHeadersMiddleware,
  inferImageMimeType,
  MAX_MULTIMODAL_IMAGE_BYTES,
  MAX_STANDARD_JSON_BYTES,
  normalizeBase64Payload,
  parseAllowedOrigins,
  sanitizeErrorMessage,
  signOAuthStateToken,
  SlidingWindowRateLimiter,
  validateAudioBase64Payload,
  validateChatAttachments,
  validateChatRequestPayload,
  validateImageAttachmentMimeAndSize,
  verifyOAuthStateToken,
} from './src/utils/serverSecurity.ts';
import {
  createLeadingTimestampStreamSanitizer,
  stripLeadingTimestampBracket,
} from './src/utils/voiceNoteTriggers.ts';
import {
  filterDurableExtractedMemories,
  graduateMemoriesToLorebook as graduateMemoriesToLorebookEngine,
  type GraduationResult,
} from './src/utils/memoryEngine.ts';
import {
  MAX_MIND_MAP_ANCHORS_PER_LAYER,
  MAX_MIND_MAP_WORDS_PER_ANCHOR,
  condenseMindMapAnchor,
} from './src/utils/mindMapEngine.ts';
import { normalizePostTurnExtractionResult } from './src/utils/serverPostTurnExtractor.ts';
import {
  ANCHOR_ANGLES,
  ANCHOR_LOCK_REQUIRED_ERROR,
  buildAnchorFramingPrompt,
  buildEnforcedScenePrompt,
  buildExternalTurnaroundPrompt,
  deriveDeterministicVisualSeed,
  extractVisualAnchorFields,
  isVisualAnchorComplete,
  normalizeVisualSeed,
} from './src/utils/visualAnchor.ts';
import type {
  AnchorAngle,
  AvatarConfig,
  MemoryCategory,
  MemoryItem,
  Soul,
  SoulCadenceProfile,
  SoulVisualAnchors,
} from './src/types/soul.ts';
import {
  generateGeminiWithFallback,
  GEMINI_BACKGROUND_FALLBACK_CANDIDATES,
  GEMINI_CHAT_FALLBACK_CANDIDATES,
  GEMINI_FALLBACK_CANDIDATES,
  getCachedWorkingGeminiModel,
  setCachedWorkingGeminiModel,
  clearCachedWorkingGeminiModelForTests,
  isRetryableGeminiFallbackError,
  buildGeminiCandidateChain,
  GeminiFallbackAllFailedError,
  type GeminiFallbackOptions,
  type GeminiFallbackPayload,
} from './src/utils/geminiFallback.ts';

export {
  generateGeminiWithFallback,
  GEMINI_BACKGROUND_FALLBACK_CANDIDATES,
  GEMINI_CHAT_FALLBACK_CANDIDATES,
  GEMINI_FALLBACK_CANDIDATES,
  BACKGROUND_FALLBACK_CANDIDATES,
  CHAT_FALLBACK_CANDIDATES,
  FAST_GEMINI_FALLBACK_CANDIDATES,
  LIVE_CALL_FALLBACK_CANDIDATES,
  TRANSCRIBE_FALLBACK_CANDIDATES,
  getCachedWorkingGeminiModel,
  setCachedWorkingGeminiModel,
  clearCachedWorkingGeminiModelForTests,
  isRetryableGeminiFallbackError,
  buildGeminiCandidateChain,
  GeminiFallbackAllFailedError,
  type GeminiFallbackOptions,
  type GeminiFallbackPayload,
};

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

function ensureWavBuffer(
  base64Data: string,
  sampleRate = 24000
): { buffer: Buffer; rawPcmBase64: string; mimeType: string } {
  const rawBuf = Buffer.from(base64Data, 'base64');
  if (rawBuf.length >= 44 && rawBuf.subarray(0, 4).toString('ascii') === 'RIFF') {
    const pcmBuf = rawBuf.subarray(44);
    return {
      buffer: rawBuf,
      rawPcmBase64: pcmBuf.toString('base64'),
      mimeType: 'audio/wav',
    };
  }
  const header = Buffer.alloc(44);
  const dataLen = rawBuf.length;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataLen, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24); // 24kHz
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // 16-bit
  header.write('data', 36);
  header.writeUInt32LE(dataLen, 40);

  return {
    buffer: Buffer.concat([header, rawBuf]),
    rawPcmBase64: base64Data,
    mimeType: 'audio/wav',
  };
}

function buildTtsStylePrompt(params: {
  voiceStyle?: string;
  vocalDelivery?: string;
  clonedVoiceProfile?: string;
  voiceLanguage?: string;
}): string {
  const parts = [
    params.vocalDelivery?.trim(),
    params.voiceStyle?.trim(),
    params.clonedVoiceProfile?.trim(),
    params.voiceLanguage && params.voiceLanguage !== 'en-US'
      ? `Spoken language: ${params.voiceLanguage}`
      : '',
  ].filter(Boolean);
  // Deduplicate identical strings (e.g. when vocalDelivery === voiceStyle)
  const unique = Array.from(new Set(parts));
  return unique.join('. ');
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
    retryOptions: { attempts: 1 },
  },
});

// gemini-3.8-flash-lite-tts and gemini-3.8-flash-tts require v1beta for speech_metadata audio generation.
export const TTS_CLIENT_API_VERSION = 'v1beta' as const;

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: TTS_CLIENT_API_VERSION,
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

const decisionsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
    retryOptions: { attempts: 1 },
  },
});

function formatApiError(
  err: unknown,
  hasApiKey = Boolean(process.env.GEMINI_API_KEY)
): { status: number; message: string } {
  const formatted = formatGeminiErrorPayload(err, hasApiKey);
  return {
    status: formatted.status,
    message: sanitizeErrorMessage(formatted.message, formatted.message),
  };
}

function formatTtsUpstreamError(
  err: unknown,
  hasTtsAuth: boolean
): { status: number; message: string } {
  if (!hasTtsAuth) {
    return {
      status: 500,
      message: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
    };
  }
  if (isFatalAuthError(err)) {
    return formatApiError(err, true);
  }
  if (isRateLimitOrQuotaError(err)) {
    return {
      status: 429,
      message:
        'Gemini TTS rate limit reached across available models. Please try again shortly.',
    };
  }
  const formatted = formatApiError(err, true);
  // Never emit raw 404 from TTS routes so upstream model unavailability is not confused with missing routes.
  const status =
    formatted.status === 404 ||
    formatted.status >= 500 ||
    isModelNotFoundOrUnsupportedError(err)
      ? 502
      : 502;
  return {
    status,
    message:
      formatted.message || 'All upstream Gemini TTS models failed to synthesize audio.',
  };
}

function resolveThinkingLevel(
  model: string,
  requested?: string
): ThinkingLevel | undefined {
  if (model.startsWith('gemma-') || model === 'gemini-2.5-flash-lite') {
    return undefined;
  }
  if (model === 'gemini-3.1-flash-lite' || model === 'gemini-3.5-flash-lite') {
    return ThinkingLevel.MINIMAL;
  }
  if (requested === 'HIGH') return ThinkingLevel.HIGH;
  if (requested === 'MEDIUM') return ThinkingLevel.MEDIUM;
  return ThinkingLevel.LOW;
}

export const MAX_BACKGROUND_PROMPT_CHARS = 36_000;

export function enforceBackgroundCharBudget(
  rawContents: unknown,
  systemInstruction?: string,
  maxChars = MAX_BACKGROUND_PROMPT_CHARS
): unknown {
  const sysText = typeof systemInstruction === 'string' ? systemInstruction : '';
  const contentBudget = Math.max(2000, maxChars - sysText.length);

  if (typeof rawContents === 'string') {
    if (rawContents.length <= contentBudget) {
      return rawContents;
    }
    const lines = rawContents.split('\n');
    if (lines.length <= 4) {
      return rawContents.slice(rawContents.length - contentBudget);
    }
    const markerIdx = lines.findIndex((line) =>
      /^(?:Recent Transcript:|Recent messages:|Recent texts:|Latest Exchange to Analyze:|\[RECENT CHAT CONTEXT\])/i.test(
        line.trim()
      )
    );
    const splitHead =
      markerIdx >= 0
        ? Math.min(markerIdx + 1, Math.max(2, lines.length - 4))
        : Math.max(2, Math.floor(lines.length * 0.25));
    const headLines = lines.slice(0, splitHead);
    const tailLines = lines.slice(splitHead);
    // Drop oldest context lines from the start of tailLines until within budget
    let startIdx = 0;
    const headStr = headLines.join('\n');
    while (startIdx < tailLines.length - 1) {
      const candidate = `${headStr}\n${tailLines.slice(startIdx).join('\n')}`;
      if (candidate.length <= contentBudget) {
        return candidate;
      }
      startIdx += 1;
    }
    const lastLine = tailLines[tailLines.length - 1] || '';
    const joined = `${headStr}\n${lastLine}`;
    return joined.length <= contentBudget
      ? joined
      : joined.slice(joined.length - contentBudget);
  }

  try {
    const serialized = JSON.stringify(rawContents);
    if (serialized.length <= contentBudget) {
      return rawContents;
    }
    return serialized.slice(serialized.length - contentBudget);
  } catch {
    return rawContents;
  }
}

function isGemmaUnsupportedFeatureError(err: unknown): boolean {
  const status = extractHttpStatus(err);
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    status === 400 ||
    /INVALID_ARGUMENT|developer instruction|system.?instruction|json mode|response.?mime.?type|response.?schema|not enabled|unsupported/i.test(
      msg
    )
  );
}

function parseLooseJsonObject(rawText: string): Record<string, unknown> {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) {
      return JSON.parse(match[0]) as Record<string, unknown>;
    }
    throw new Error('Could not parse JSON from model response.');
  }
}

export async function generateBackgroundWithFallback(
  aiClient: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI,
  payload: {
    contents: unknown;
    config?: Record<string, unknown>;
    jsonSchemaHint?: string;
  },
  options?: {
    route?: string;
    signal?: AbortSignal;
    candidateChain?: readonly string[];
    maxChars?: number;
  }
): Promise<Awaited<ReturnType<typeof generateGeminiWithFallback>>> {
  const route = options?.route || 'background';
  const maxChars = options?.maxChars ?? MAX_BACKGROUND_PROMPT_CHARS;
  const candidateChain = options?.candidateChain || BACKGROUND_FALLBACK_CANDIDATES;
  const baseConfig = { ...(payload.config || {}) };
  if (options?.signal) {
    baseConfig.abortSignal = options.signal;
  }

  const rawSystemInstruction =
    typeof baseConfig.systemInstruction === 'string' ? baseConfig.systemInstruction : undefined;
  const budgetedContents = enforceBackgroundCharBudget(
    payload.contents,
    rawSystemInstruction,
    maxChars
  );

  const expectsJson =
    baseConfig.responseMimeType === 'application/json' || Boolean(baseConfig.responseSchema);

  let lastErr: unknown = null;
  let lastStatus = 502;

  for (const modelName of candidateChain) {
    if (options?.signal?.aborted) {
      throw new Error('Request was aborted.');
    }

    const isGemma = modelName.startsWith('gemma-');
    const buildGemmaCompatibleRequest = () => {
      const gemmaConfig: Record<string, unknown> = { ...baseConfig };
      delete gemmaConfig.thinkingConfig;
      delete gemmaConfig.responseSchema;
      delete gemmaConfig.responseMimeType;
      delete gemmaConfig.systemInstruction;

      let gemmaPrompt =
        typeof budgetedContents === 'string'
          ? budgetedContents
          : JSON.stringify(budgetedContents);
      if (rawSystemInstruction) {
        gemmaPrompt = `${rawSystemInstruction}\n\n${gemmaPrompt}`;
      }
      if (expectsJson) {
        const hint = payload.jsonSchemaHint ? `\n${payload.jsonSchemaHint}` : '';
        gemmaPrompt = `${gemmaPrompt}\n\nReturn ONLY a single valid JSON object (no markdown fences or commentary).${hint}`;
      }
      gemmaPrompt = String(enforceBackgroundCharBudget(gemmaPrompt, undefined, maxChars));
      return { contents: gemmaPrompt, config: gemmaConfig };
    };

    const invokeModel = async (
      reqContents: unknown,
      reqConfig: Record<string, unknown>
    ) => {
      const response = await aiClient.models.generateContent({
        model: modelName,
        contents: reqContents as ContentListUnion,
        ...(Object.keys(reqConfig).length > 0 ? { config: reqConfig } : {}),
      });
      const text = extractResponseText(response).trim();
      if (!text) {
        throw new Error(`Model ${modelName} returned an empty response.`);
      }
      if (expectsJson) {
        // Verify JSON is parseable before accepting response; if unparseable, allow fallback
        parseLooseJsonObject(text);
      }
      return Object.assign(response, { modelUsed: modelName });
    };

    if (isGemma) {
      if (
        rawSystemInstruction ||
        expectsJson ||
        Boolean(baseConfig.responseSchema) ||
        Boolean(baseConfig.responseMimeType)
      ) {
        try {
          const compat = buildGemmaCompatibleRequest();
          return await invokeModel(compat.contents, compat.config);
        } catch (compatErr) {
          if (options?.signal?.aborted || isAbortError(compatErr)) throw compatErr;
          if (isAuthError(compatErr)) throw compatErr;
          lastErr = compatErr;
          lastStatus = extractHttpStatus(compatErr) || 502;
          continue;
        }
      }
      const primaryConfig: Record<string, unknown> = { ...baseConfig };
      delete primaryConfig.thinkingConfig;
      try {
        return await invokeModel(budgetedContents, primaryConfig);
      } catch (err) {
        if (options?.signal?.aborted || isAbortError(err)) throw err;
        if (isAuthError(err)) throw err;

        if (isGemmaUnsupportedFeatureError(err)) {
          try {
            const compat = buildGemmaCompatibleRequest();
            return await invokeModel(compat.contents, compat.config);
          } catch (compatErr) {
            if (options?.signal?.aborted || isAbortError(compatErr)) throw compatErr;
            if (isAuthError(compatErr)) throw compatErr;
            lastErr = compatErr;
            lastStatus = extractHttpStatus(compatErr) || 502;
            continue;
          }
        }

        lastErr = err;
        lastStatus = extractHttpStatus(err) || 502;
        if (!isRetryableGeminiFallbackError(err)) {
          // If JSON parse failed on Gemma output, still fall through to lite fallback
          if (!/JSON/i.test(err instanceof Error ? err.message : String(err))) {
            throw err;
          }
        }
        continue;
      }
    }

    // Lite Gemini fallback models (gemini-3.5-flash-lite, gemini-3.1-flash-lite)
    const liteConfig: Record<string, unknown> = { ...baseConfig };
    if (modelName === 'gemini-3.5-flash-lite' || modelName === 'gemini-3.1-flash-lite') {
      liteConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
    } else {
      delete liteConfig.thinkingConfig;
    }

    try {
      return await invokeModel(budgetedContents, liteConfig);
    } catch (err) {
      if (options?.signal?.aborted || isAbortError(err)) throw err;
      if (isAuthError(err)) throw err;
      lastErr = err;
      lastStatus = extractHttpStatus(err) || 502;
      if (!isRetryableGeminiFallbackError(err)) {
        throw err;
      }
    }
  }

  const rawMsg =
    lastErr instanceof Error
      ? lastErr.message
      : typeof lastErr === 'string'
        ? lastErr
        : 'All background model candidates failed';
  const unwrapped = unwrapApiErrorMessage(rawMsg).trim() || rawMsg;
  console.error(
    `[BackgroundFallback] Route: ${route} | Upstream status: ${lastStatus} | Error: ${unwrapped} | Tried: ${candidateChain.join(', ')}`
  );
  throw new GeminiFallbackAllFailedError(
    unwrapped,
    502,
    lastStatus,
    route,
    [...candidateChain]
  );
}

export async function transcribeWithFallback(
  aiClient: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI,
  contents: unknown,
  signal?: AbortSignal
) {
  let lastErr: unknown = null;
  for (const modelName of TRANSCRIBE_FALLBACK_CANDIDATES) {
    if (signal?.aborted) {
      throw new Error('Request was aborted.');
    }
    try {
      return await withAutoRetry(
        () =>
          aiClient.models.generateContent({
            model: modelName,
            contents: contents as ContentListUnion,
          }),
        { signal, maxRetries: 1 }
      );
    } catch (err) {
      if (signal?.aborted || isAbortError(err) || isAuthError(err)) {
        throw err;
      }
      lastErr = err;
      const status = extractHttpStatus(err);
      if (
        status === 404 ||
        status === 429 ||
        status === 503 ||
        isRetryableGeminiFallbackError(err)
      ) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Audio transcription failed');
}

export const SANITIZED_WEB_TOOL_DECLARATIONS = sanitizeFunctionDeclarations([
  {
    name: 'web_search',
    description:
      'Search the live web using Google Search for real-time news, facts, weather, release dates, documentation, or current information.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Concise search query to run against live Google Search.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_url',
    description:
      'Fetch and read the cleaned text content of a public http:// or https:// web page URL.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: {
          type: Type.STRING,
          description: 'Full public http:// or https:// URL to fetch and read.',
        },
      },
      required: ['url'],
    },
  },
]);

export const SANITIZED_READ_URL_DECLARATION = sanitizeFunctionDeclarations([
  {
    name: 'read_url',
    description:
      'Fetch and read the cleaned text content of a public http:// or https:// web page URL.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: {
          type: Type.STRING,
          description: 'Full public http:// or https:// URL to fetch and read.',
        },
      },
      required: ['url'],
    },
  },
]);

export const SANITIZED_SOUL_SELF_TOOL_DECLARATIONS = sanitizeFunctionDeclarations([
  {
    name: 'create_soul_schedule',
    description:
      'Schedule a proactive autonomous wake-up, reminder, or check-in for this Soul at a specific time of day.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        label: {
          type: Type.STRING,
          description: 'Short label for the schedule, e.g. "Morning Briefing" or "Nightly Reflection"',
        },
        cron_type: {
          type: Type.STRING,
          description: 'Recurrence frequency: "daily", "weekdays", "weekends", or "once"',
        },
        time_of_day: {
          type: Type.STRING,
          description: '24-hour time of day in "HH:MM" format (e.g. "08:30" or "21:00")',
        },
        timezone: {
          type: Type.STRING,
          description: 'Optional IANA timezone (e.g. "America/New_York", "UTC")',
        },
        prompt: {
          type: Type.STRING,
          description: 'Directive for what the Soul should say/check when waking up',
        },
        include_workspace_context: {
          type: Type.BOOLEAN,
          description: 'Whether to inspect upcoming calendar/email context when waking up (default true)',
        },
        voice_note_enabled: {
          type: Type.BOOLEAN,
          description: 'Whether the Soul should voice the wakeup as an audio note (default false)',
        },
      },
      required: ['label', 'cron_type', 'time_of_day', 'prompt'],
    },
  },
  {
    name: 'pin_memory',
    description:
      'Permanently pin a key fact, preference, relationship milestone, or episode into durable memory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        summary: {
          type: Type.STRING,
          description: 'Concise summary of the memory to retain',
        },
        category: {
          type: Type.STRING,
          description: 'Category: "fact", "episode", "preference", or "relationship"',
        },
        importance: {
          type: Type.INTEGER,
          description: 'Importance rating from 1 to 3 (default 3 for pinned)',
        },
      },
      required: ['summary', 'category'],
    },
  },
  {
    name: 'upsert_lorebook_entry',
    description:
      'Create or update an entry in the lorebook / journal with keywords and reference content.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Title or topic of the lorebook entry',
        },
        keywords: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Search keywords that trigger this lorebook entry',
        },
        content: {
          type: Type.STRING,
          description: 'Detailed lorebook knowledge or reference text',
        },
        pinned_always: {
          type: Type.BOOLEAN,
          description: 'Whether this entry is always pinned into context (default false)',
        },
        scope: {
          type: Type.STRING,
          description: '"soul" for this Soul only, or "global" across all Souls (default "soul")',
        },
      },
      required: ['title', 'keywords', 'content'],
    },
  },
]);

export interface SoulSelfActionEvent {
  type: 'schedule_created' | 'memory_pinned' | 'lorebook_updated';
  label: string;
}

export async function executeSoulSelfToolCall(params: {
  userId: string;
  soulId?: string;
  toolName: string;
  args: Record<string, unknown>;
  supabaseAdmin?: ReturnType<typeof getSupabaseAdminClient>;
  defaultTimeZone?: string;
}): Promise<{
  result: Record<string, unknown>;
  actionEvent: SoulSelfActionEvent;
}> {
  const supabaseAdmin = params.supabaseAdmin ?? getSupabaseAdminClient();
  if (!supabaseAdmin) {
    throw new Error('Server Supabase admin client is not configured.');
  }
  const userId = String(params.userId || '').trim();
  const soulId = String(params.soulId || '').trim();
  const args = params.args || {};

  if (params.toolName === 'create_soul_schedule') {
    if (!soulId) {
      throw new Error('An active Soul is required to create a scheduled wake-up.');
    }
    const label = String(args.label || 'Scheduled Check-In').trim().slice(0, 80) || 'Scheduled Check-In';
    const cronType = normalizeScheduleCronType(args.cron_type);
    const timeOfDay = normalizeTimeOfDay(args.time_of_day);
    if (!timeOfDay) {
      throw new Error('time_of_day must be in 24-hour "HH:MM" format.');
    }

    let timezone = '';
    if (typeof args.timezone === 'string' && args.timezone.trim()) {
      timezone = normalizeValidTimezone(args.timezone);
    } else {
      try {
        const { data: latestSched } = await supabaseAdmin
          .from('soul_schedules')
          .select('timezone')
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (latestSched && typeof (latestSched as { timezone?: unknown }).timezone === 'string') {
          timezone = normalizeValidTimezone((latestSched as { timezone: string }).timezone);
        }
      } catch {
        // fallback below
      }
      if (!timezone) {
        timezone = normalizeValidTimezone(params.defaultTimeZone || 'UTC');
      }
    }

    const prompt = String(args.prompt || '').trim().slice(0, 2000);
    const includeWorkspaceContext = args.include_workspace_context !== false;
    const voiceNoteEnabled = Boolean(args.voice_note_enabled);
    const id = `sched_${crypto.randomUUID()}`;
    const nextRunAt = computeNextRunAt(timeOfDay, cronType, timezone).toISOString();

    const { data, error } = await supabaseAdmin
      .from('soul_schedules')
      .insert({
        id,
        user_id: userId,
        soul_id: soulId,
        label,
        time_of_day: timeOfDay,
        cron_type: cronType,
        timezone,
        prompt,
        include_workspace_context: includeWorkspaceContext,
        voice_note_enabled: voiceNoteEnabled,
        enabled: true,
        next_run_at: nextRunAt,
      })
      .select('*')
      .single();

    if (error || !data) {
      throw new Error(error?.message || 'Failed to save scheduled wake-up.');
    }

    return {
      result: {
        ok: true,
        schedule: mapScheduleRowToApi(data as Record<string, unknown>),
      },
      actionEvent: {
        type: 'schedule_created',
        label: `${label} (${timeOfDay})`,
      },
    };
  }

  if (params.toolName === 'pin_memory') {
    if (!soulId) {
      throw new Error('An active Soul is required to pin a memory.');
    }
    const summary = String(args.summary || '').trim().slice(0, 500);
    if (!summary) {
      throw new Error('Memory summary cannot be empty.');
    }
    const rawCat = String(args.category || 'fact').trim().toLowerCase();
    const category: MemoryCategory =
      rawCat === 'episode' || rawCat === 'preference' || rawCat === 'relationship'
        ? rawCat
        : 'fact';
    const rawImp = Number(args.importance);
    const importance: 1 | 2 | 3 = rawImp === 1 || rawImp === 2 || rawImp === 3 ? rawImp : 3;
    const id = `mem_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();

    const { data, error } = await supabaseAdmin
      .from('memories')
      .insert({
        id,
        user_id: userId,
        soul_id: soulId,
        summary,
        category,
        tier: 'long',
        importance,
        pinned: true,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('*')
      .single();

    if (error) {
      throw new Error(error.message || 'Failed to pin memory.');
    }

    return {
      result: {
        ok: true,
        memory: data || {
          id,
          soul_id: soulId,
          summary,
          category,
          tier: 'long',
          importance,
          pinned: true,
        },
      },
      actionEvent: {
        type: 'memory_pinned',
        label: summary.length > 52 ? `${summary.slice(0, 49)}...` : summary,
      },
    };
  }

  if (params.toolName === 'upsert_lorebook_entry') {
    const title = String(args.title || '').trim().slice(0, 120);
    const content = String(args.content || '').trim().slice(0, 8000);
    if (!title || !content) {
      throw new Error('Lorebook title and content are required.');
    }
    const keywords = Array.isArray(args.keywords)
      ? args.keywords
          .map((k) => String(k || '').trim())
          .filter(Boolean)
          .slice(0, 24)
      : [];
    const pinnedAlways = Boolean(args.pinned_always);
    const scope = String(args.scope || 'soul').trim().toLowerCase() === 'global' ? 'global' : 'soul';
    const effectiveSoulId = scope === 'global' ? null : soulId || null;
    const nowIso = new Date().toISOString();

    let existingQuery = supabaseAdmin
      .from('journals')
      .select('*')
      .eq('user_id', userId);
    existingQuery = effectiveSoulId
      ? existingQuery.eq('soul_id', effectiveSoulId)
      : existingQuery.is('soul_id', null);

    const { data: existingRows } = await existingQuery;
    const matched = Array.isArray(existingRows)
      ? existingRows.find(
          (row: Record<string, unknown>) =>
            String(row.title || '').trim().toLowerCase() === title.toLowerCase()
        )
      : undefined;

    if (matched && typeof (matched as { id?: unknown }).id === 'string') {
      const existingId = String((matched as { id: string }).id);
      const { data: updatedRow, error: updErr } = await supabaseAdmin
        .from('journals')
        .update({
          keywords,
          content,
          pinned_always: pinnedAlways,
          updated_at: nowIso,
        })
        .eq('id', existingId)
        .eq('user_id', userId)
        .select('*')
        .single();

      if (updErr) {
        throw new Error(updErr.message || 'Failed to update lorebook entry.');
      }

      return {
        result: {
          ok: true,
          updated: true,
          entry: updatedRow || {
            id: existingId,
            soul_id: effectiveSoulId,
            title,
            keywords,
            content,
            pinned_always: pinnedAlways,
          },
        },
        actionEvent: {
          type: 'lorebook_updated',
          label: title,
        },
      };
    }

    const newId = `jour_${crypto.randomUUID()}`;
    const { data: insertedRow, error: insErr } = await supabaseAdmin
      .from('journals')
      .insert({
        id: newId,
        user_id: userId,
        soul_id: effectiveSoulId,
        title,
        keywords,
        content,
        pinned_always: pinnedAlways,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('*')
      .single();

    if (insErr) {
      throw new Error(insErr.message || 'Failed to create lorebook entry.');
    }

    return {
      result: {
        ok: true,
        updated: false,
        entry: insertedRow || {
          id: newId,
          soul_id: effectiveSoulId,
          title,
          keywords,
          content,
          pinned_always: pinnedAlways,
        },
      },
      actionEvent: {
        type: 'lorebook_updated',
        label: title,
      },
    };
  }

  throw new Error(`Unsupported Soul tool: ${params.toolName}`);
}

export interface GroundedWebSource {
  title: string;
  url: string;
  uri: string;
}

export async function executeWebSearch(
  aiClient: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI,
  query: string,
  signal?: AbortSignal
): Promise<{ answer: string; sources: GroundedWebSource[] }> {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    return { answer: '', sources: [] };
  }
  const resp = await aiClient.models.generateContent({
    model: 'gemini-2.5-flash-lite',
    contents: cleanQuery,
    config: {
      tools: [{ googleSearch: {} }],
      ...(signal ? { abortSignal: signal } : {}),
    },
  });
  const answer = extractResponseText(resp).trim();
  const chunks = (
    resp?.candidates?.[0]?.groundingMetadata?.groundingChunks as
      | Array<{ web?: { uri?: string; title?: string } }>
      | undefined
  ) || [];
  const seen = new Set<string>();
  const sources: GroundedWebSource[] = [];
  for (const chunk of chunks) {
    const uri = String(chunk?.web?.uri || '').trim();
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({
      title: String(chunk?.web?.title || uri).trim() || uri,
      url: uri,
      uri,
    });
  }
  return { answer, sources };
}

export async function executeReadUrl(
  rawUrl: string,
  fetchFn: typeof fetch = fetch,
  aiClient?: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI
): Promise<{ title: string; url: string; content: string }> {
  let currentUrl = validateExternalHttpUrl(rawUrl);

  // Upgrade 4: YouTube link comprehension
  const ytMatch = currentUrl.toString().match(
    /(?:youtube\.com\/(?:watch\?.*v=|shorts\/|live\/)|youtu\.be\/|m\.youtube\.com\/(?:watch\?.*v=|shorts\/))([a-zA-Z0-9_-]{11})/i
  );
  if (ytMatch) {
    const videoId = ytMatch[1];
    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const targetAi = aiClient || ai;

    if (targetAi && (Boolean(aiClient) || Boolean(process.env.GEMINI_API_KEY))) {
      try {
        const ytResp = await targetAi.models.generateContent({
          model: 'gemini-2.5-flash-lite',
          contents: [
            {
              fileData: {
                fileUri: canonicalUrl,
                mimeType: 'video/mp4',
              },
            },
            {
              text: "Analyze this YouTube video. Provide: 1. Video title and creator/channel name. 2. Key timestamps and chapter breakdown. 3. Detailed summary and core takeaways of the video's content and spoken dialogue.",
            },
          ],
        });
        const ytText = extractResponseText(ytResp).trim();
        if (ytText) {
          const titleMatch = ytText.match(/^(?:Title:\s*|#\s*)?([^\n]+)/i);
          const title = titleMatch ? titleMatch[1].replace(/^[#*\s]+|[#*\s]+$/g, '') : `YouTube Video (${videoId})`;
          return {
            title,
            url: canonicalUrl,
            content: ytText.slice(0, 8000),
          };
        }
      } catch {
        // Native fileData inspection failed; proceed to oEmbed fallback
      }
    }

    // OEmbed fallback for video title and creator
    try {
      const oembedResp = await fetchFn(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
        {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SoulEngineReader/1.0)' },
          signal: AbortSignal.timeout(6000),
        }
      );
      if (oembedResp.ok) {
        const oembed = (await oembedResp.json()) as { title?: string; author_name?: string };
        const title = oembed.title || `YouTube Video (${videoId})`;
        const author = oembed.author_name || 'YouTube Creator';
        return {
          title: `${title} - ${author}`,
          url: canonicalUrl,
          content: `YouTube Video: "${title}" by ${author}.\nURL: ${canonicalUrl}\nNote: Video metadata retrieved successfully.`,
        };
      }
    } catch {
      // Continue to standard web fetch
    }
  }

  const timeoutSignal = AbortSignal.timeout(8000);
  let resp: Response | null = null;

  for (let hop = 0; hop <= 3; hop += 1) {
    const candidateResp = await fetchFn(currentUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: timeoutSignal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; SoulEngineReader/1.0; +https://soulengine.app)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
      },
    });
    if (candidateResp.status >= 300 && candidateResp.status < 400) {
      const location = candidateResp.headers.get('location');
      if (!location) {
        resp = candidateResp;
        break;
      }
      currentUrl = validateExternalHttpUrl(new URL(location, currentUrl).toString());
      continue;
    }
    resp = candidateResp;
    break;
  }

  if (!resp) {
    throw new Error('Too many HTTP redirects while reading URL.');
  }
  if (!resp.ok) {
    throw new Error(`Failed to fetch URL (HTTP ${resp.status}).`);
  }

  const html = await resp.text();
  const $ = cheerio.load(html);
  const title = $('title').first().text().replace(/\s+/g, ' ').trim() || currentUrl.hostname;
  $('script, style, nav, footer, noscript, iframe, svg').remove();
  const rawBodyText = $('main').text() || $('article').text() || $('body').text() || $.text();
  const cleanedText = rawBodyText.replace(/\s+/g, ' ').trim().slice(0, 8000);
  return {
    title,
    url: currentUrl.toString(),
    content: cleanedText,
  };
}

export function buildLiveCallCandidateChain(requestedModel?: unknown): string[] {
  const primary = normalizeLiveModel(requestedModel || DEFAULT_LIVE_MODEL);
  const chain: string[] = [primary];
  for (const fallback of LIVE_CALL_FALLBACK_CANDIDATES) {
    if (!chain.includes(fallback)) {
      chain.push(fallback);
    }
  }
  return chain;
}

export function resolveLiveVoiceName(voiceName?: unknown): CoreLiveVoice {
  if (typeof voiceName === 'string' && voiceName.trim()) {
    return normalizeCoreVoice(voiceName);
  }
  return 'Aoede';
}

export function formatLiveCadenceSummary(cadence?: unknown, cadenceNotes?: unknown): string {
  if (typeof cadenceNotes === 'string' && cadenceNotes.trim()) {
    return cadenceNotes.trim();
  }
  if (typeof cadence === 'string' && cadence.trim()) {
    return cadence.trim();
  }
  if (cadence && typeof cadence === 'object') {
    return describeCadenceRules(cadence as SoulCadenceProfile).trim();
  }
  return '';
}

export function appendVocalDeliveryDirectionBlock(
  baseInstruction: string,
  vocalStyle?: string,
  cadenceSummary?: string
): string {
  const trimmedBase = (baseInstruction || '').trim();
  const trimmedVocalStyle = (vocalStyle || '').trim();
  const trimmedCadence = (cadenceSummary || '').trim();

  if (!trimmedVocalStyle && !trimmedCadence) {
    return trimmedBase;
  }

  if (trimmedBase.includes('[VOCAL DELIVERY & ACTING DIRECTION]')) {
    return trimmedBase;
  }

  const lines: string[] = [];
  if (trimmedVocalStyle) {
    lines.push('[VOCAL DELIVERY & ACTING DIRECTION]');
    lines.push(`Target Vocal Delivery: ${trimmedVocalStyle}`);
    if (trimmedCadence) {
      lines.push(`Speech Rhythm & Cadence Notes:\n${trimmedCadence}`);
    }
    lines.push(
      'CRITICAL ACTING REQUIREMENT: Maintain the exact vocal timbre, pacing, breathiness, inflection, pause timing, and emotional temperature specified above across every spoken turn. Never drift into a bright, generic customer-service cadence.'
    );
  } else if (trimmedCadence) {
    lines.push('[SPEECH RHYTHM & CADENCE]');
    lines.push(trimmedCadence);
  }

  return [trimmedBase, lines.join('\n')].filter(Boolean).join('\n\n');
}

export const SANITIZED_LIVE_CALL_TOOL_DECLARATIONS = sanitizeFunctionDeclarations([
  {
    name: 'web_search',
    description:
      'Search the live web using Google Search for real-time news, facts, weather, release dates, documentation, or current information.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Concise search query to run against live Google Search.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_url',
    description:
      'Read a public web page or summarize a YouTube video link.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: {
          type: Type.STRING,
          description: 'Full public http:// or https:// URL to fetch and read.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'pin_memory',
    description:
      'Permanently pin a key fact, preference, relationship milestone, or episode into durable memory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING, description: 'Concise summary of the memory to retain' },
        category: {
          type: Type.STRING,
          description: 'Category: "fact", "episode", "preference", or "relationship"',
        },
        importance: { type: Type.INTEGER, description: 'Importance from 1 to 3 (default 3)' },
      },
      required: ['summary', 'category'],
    },
  },
  {
    name: 'create_soul_schedule',
    description:
      'Schedule a proactive autonomous wake-up or check-in for this Soul at a specific time of day.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        label: { type: Type.STRING, description: 'Short label for the schedule' },
        cron_type: {
          type: Type.STRING,
          description: 'Recurrence: "daily", "weekdays", "weekends", or "once"',
        },
        time_of_day: { type: Type.STRING, description: '24-hour time in "HH:MM" format' },
        timezone: { type: Type.STRING, description: 'Optional IANA timezone' },
        prompt: { type: Type.STRING, description: 'Directive for what to say when waking up' },
        voice_note_enabled: {
          type: Type.BOOLEAN,
          description: 'Whether to deliver as a spoken audio voice note (default false)',
        },
      },
      required: ['label', 'cron_type', 'time_of_day', 'prompt'],
    },
  },
  {
    name: 'list_unread_emails',
    description:
      'List recent unread or matching emails from the user Gmail inbox.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Gmail search query (default "is:unread in:inbox")',
        },
        maxResults: { type: Type.INTEGER, description: 'Max threads to return (default 8)' },
      },
    },
  },
  {
    name: 'gmail_get_thread',
    description: 'Read full messages inside a Gmail thread by threadId.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        threadId: { type: Type.STRING, description: 'Gmail thread ID to read' },
      },
      required: ['threadId'],
    },
  },
  {
    name: 'list_upcoming_events',
    description: 'List upcoming Google Calendar events for the user.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startTime: { type: Type.STRING, description: 'Optional ISO start bound' },
        endTime: { type: Type.STRING, description: 'Optional ISO end bound' },
        query: { type: Type.STRING, description: 'Optional text filter' },
        maxResults: { type: Type.INTEGER, description: 'Max events to return (default 10)' },
      },
    },
  },
]);

export function buildLiveCallSessionConfig(params: {
  voiceName?: string;
  systemInstruction: string;
  vocalStyle?: string;
  vocalDelivery?: string;
  cadence?: unknown;
  cadenceNotes?: string;
  tools?: Array<Record<string, unknown>>;
}) {
  const resolvedVoice = resolveLiveVoiceName(params.voiceName);
  const effectiveVocalStyle = (params.vocalStyle || params.vocalDelivery || '').trim();
  const cadenceSummary = formatLiveCadenceSummary(params.cadence, params.cadenceNotes);
  const finalSystemInstruction =
    effectiveVocalStyle || cadenceSummary
      ? appendVocalDeliveryDirectionBlock(
          params.systemInstruction,
          effectiveVocalStyle,
          cadenceSummary
        )
      : params.systemInstruction;

  return {
    responseModalities: [Modality.AUDIO],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: { voiceName: resolvedVoice },
      },
    },
    systemInstruction: finalSystemInstruction,
    ...(params.tools && params.tools.length > 0 ? { tools: params.tools } : {}),
  };
}

// ============================================================================
// Community Souls Feed (Empty by default; user-published Souls only)
// ============================================================================
interface CommunitySoulCard {
  id: string;
  featured: boolean;
  author: string;
  likes: number;
  downloads: number;
  soul: Record<string, unknown>;
}

const communityFeed: CommunitySoulCard[] = [];

// ============================================================================
// Invite-Only Multi-User Rooms (Server-Authoritative WebSocket State)
// ============================================================================
interface RoomParticipant {
  clientId: string;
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
  hostName: string;
  createdAt: number;
  participants: Map<string, RoomParticipant>;
  sockets: Map<string, WebSocket>;
  messages: RoomMessage[];
}

const activeRooms = new Map<string, MultiUserRoom>();

function serializeRoomState(room: MultiUserRoom) {
  return {
    type: 'room:state',
    code: room.code,
    title: room.title,
    hostName: room.hostName,
    participants: Array.from(room.participants.values()),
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

function normalizeRequestPathname(rawUrl: string, hostHeader?: string): { pathname: string; search: string } {
  const candidate = rawUrl || '/';
  const safeBase = `http://${hostHeader || 'localhost'}`;
  const parsed = /^https?:\/\//i.test(candidate)
    ? new URL(candidate)
    : new URL(candidate.replace(/^\/+/, '/'), safeBase);
  const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  return { pathname, search: parsed.search };
}

export interface SoulEngineAppOptions {
  verifyJwt?: (jwt: string) => Promise<{ userId: string; email?: string } | null>;
  verifySoulOwnership?: (userId: string, soulId: string) => Promise<boolean>;
  rateLimiter?: SlidingWindowRateLimiter;
  rateLimitNow?: () => number;
  aiClient?: { models: GoogleGenAI['models'] };
  ttsAiClient?: { models: GoogleGenAI['models'] };
  fetchFn?: typeof fetch;
  cloudflareConfig?: { accountId?: string; apiToken?: string };
  supabaseAdmin?: ReturnType<typeof getSupabaseAdminClient>;
}

const CF_FLUX_2_DEV_MODEL = '@cf/black-forest-labs/flux-2-dev';
const CF_FLUX_2_KLEIN_MODEL = '@cf/black-forest-labs/flux-2-klein-9b';
const CF_FLUX_2_KLEIN_4B_MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const CF_FLUX_1_SCHNELL_MODEL = '@cf/black-forest-labs/flux-1-schnell';

export const CF_IMAGE_MODEL_CASCADE = [
  CF_FLUX_2_DEV_MODEL,
  CF_FLUX_2_KLEIN_MODEL,
  CF_FLUX_2_KLEIN_4B_MODEL,
  CF_FLUX_1_SCHNELL_MODEL,
] as const;

const ALLOWED_CF_IMAGE_MODELS = new Set<string>(CF_IMAGE_MODEL_CASCADE);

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

const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/push/vapid-public-key',
  '/api/pwa/distribution',
]);

export async function graduateMemoriesToLorebook(
  soulId: string,
  userId: string,
  options?: { targetMemoryIds?: string[]; userName?: string }
): Promise<GraduationResult> {
  const supabaseAdmin = getSupabaseAdminClient();
  if (!supabaseAdmin) {
    throw new Error('Supabase database client is not configured.');
  }

  const { data: soulRow } = await supabaseAdmin
    .from('souls')
    .select('*')
    .eq('user_id', userId)
    .eq('id', soulId)
    .maybeSingle();

  const { data: memRows } = await supabaseAdmin
    .from('memories')
    .select('*')
    .eq('user_id', userId)
    .eq('soul_id', soulId);

  const { data: mmRow } = await supabaseAdmin
    .from('mind_maps')
    .select('mind_map')
    .eq('user_id', userId)
    .eq('soul_id', soulId)
    .maybeSingle();

  if (!soulRow) {
    throw new Error(`Soul ${soulId} not found for user ${userId}`);
  }

  const syntheticSoul: Soul = {
    ...soulRow,
    mindMap: mmRow?.mind_map || soulRow.mind_map || {},
  };

  const mappedMemories: MemoryItem[] = (memRows || []).map((r: Record<string, any>) => ({
    id: r.id,
    soulId: r.soul_id,
    summary: r.summary,
    category: r.category,
    tier: r.tier,
    importance: r.importance,
    pinned: r.pinned,
    embedding: r.embedding,
    createdAt: new Date(r.created_at).getTime(),
  }));

  const result = graduateMemoriesToLorebookEngine(mappedMemories, syntheticSoul, {
    targetMemoryIds: options?.targetMemoryIds,
    userName: options?.userName,
  });

  if (result.graduatedMemoryIds.length > 0) {
    const journalInserts = result.newJournals.map((j) => ({
      id: `jour-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      user_id: userId,
      soul_id: soulId,
      title: j.title,
      keywords: j.keywords,
      content: j.content,
      pinned_always: j.pinnedAlways,
    }));
    await supabaseAdmin.from('journals').insert(journalInserts);

    await supabaseAdmin
      .from('memories')
      .update({ tier: 'archived_lorebook', updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .in('id', result.graduatedMemoryIds);

    await supabaseAdmin.from('mind_maps').upsert(
      {
        user_id: userId,
        soul_id: soulId,
        mind_map: result.updatedMindMap,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,soul_id' }
    );
  }

  return result;
}

export const graduateMemoriesToLorebookServer = graduateMemoriesToLorebook;

export function sanitizeStudioImagePrompt(prompt: string): string {
  if (!prompt || typeof prompt !== 'string') return '';
  let sanitized = prompt;

  // 1. lace-trim / lace -> tailored
  sanitized = sanitized.replace(/\blace(?:-|\s+)?trim\b/gi, 'tailored');
  sanitized = sanitized.replace(/\blace\b/gi, 'tailored');

  // 2. off-shoulder / off-the-shoulder -> knit
  sanitized = sanitized.replace(/\boff(?:-|\s+)?(?:the(?:-|\s+)?)?shoulder\b/gi, 'knit');

  // 3. torso-up / torso up -> head-and-shoulders
  sanitized = sanitized.replace(/\btorso(?:-|\s+)?up\b/gi, 'head-and-shoulders');

  // 4. Strip potentially flagged words: lingerie, boudoir, sensual, seductive, nude, naked, bare, cleavage, sheer
  sanitized = sanitized.replace(
    /\b(lingerie|boudoir|sensual|seductive|nude|naked|bare|cleavage|sheer)\b/gi,
    ''
  );

  // Clean up punctuation artifacts and extra whitespace
  return sanitized
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*,\s*,+/g, ',')
    .replace(/\s*,\s*\./g, '.')
    .replace(/(^|\n)\s*,\s*/g, '$1')
    .replace(/\s*,\s*($|\n)/g, '$1')
    .trim();
}

export function isCloudflareNsfwError(errorMessage: string): boolean {
  return /nsfw/i.test(errorMessage);
}

export function buildCleanStudioAttireFallbackPrompt(params: {
  soulName?: string;
  lockedSpec?: string;
  appearance?: string;
}): string {
  const source = params.lockedSpec || params.appearance || '';
  const sanitized = sanitizeStudioImagePrompt(source);

  // Extract core facial, hair, and eye descriptors from clauses
  const clauses = sanitized.split(/[,.;\n]+/).map((c) => c.trim()).filter(Boolean);
  const facialKeywords =
    /\b(face|jaw|jawline|cheek|cheekbone|skin|eye|eyes|iris|brow|eyebrow|nose|lip|lips|hair|bob|curls|curly|wavy|straight|bangs|braid|ponytail|freckle|freckles|complexion|undertone|glance|gaze|features)\b/i;
  const clothingKeywords =
    /\b(dress|skirt|shirt|top|suit|jacket|coat|hoodie|sweater|knit|blazer|turtleneck|corset|strap|fabric|attire|outfit|collar|cleavage|waist|hips|legs|torso|tailored)\b/i;

  const relevant = clauses.filter((c) => facialKeywords.test(c) && !clothingKeywords.test(c));
  const coreDesc = relevant.length > 0 ? relevant.join(', ') : sanitized.slice(0, 300);

  const prefix = params.soulName ? `Portrait of ${params.soulName.trim()}` : 'Studio portrait';
  const descPart = coreDesc ? `${prefix}, ${coreDesc}` : prefix;
  return `${descPart}, wearing a simple dark studio top, head-and-shoulders studio portrait against a neutral gray background`;
}

export function createSoulEngineApp(options?: SoulEngineAppOptions) {
  const app = express();
  app.set('trust proxy', 1);

  const activeAi = options?.aiClient || ai;
  const activeTtsAi = options?.ttsAiClient || ttsAi;
  const hasInjectedAi = Boolean(options?.aiClient);
  const hasInjectedTtsAi = Boolean(options?.ttsAiClient);
  const activeFetch = options?.fetchFn || fetch;
  let cachedWorkingAnchorVisionModel: string | null = null;

  const allowedOrigins = parseAllowedOrigins();
  app.use(createSecurityHeadersMiddleware());
  app.use(createCorsMiddleware(allowedOrigins));

  // Normalize request pathname before route matching so trailing slashes or query strings never miss
  app.use((req, res, next) => {
    try {
      const { pathname, search } = normalizeRequestPathname(
        req.url || '/',
        typeof req.headers.host === 'string' ? req.headers.host : undefined
      );
      res.locals.normalizedPathname = pathname;
      req.url = `${pathname}${search}`;
    } catch {
      res.locals.normalizedPathname = '/';
    }
    next();
  });

  // Multimodal routes permit up to 20 MB JSON; all other routes are capped at 1 MB
  app.use(
    [
      '/api/ai/chat',
      '/api/chat',
      '/api/chat/stream',
      '/api/ai/image',
      '/api/ai/anchors/analyze',
      '/api/voice-clone-analyze',
      '/api/transcribe',
    ],
    express.json({ limit: '20mb' })
  );
  app.use(express.json({ limit: MAX_STANDARD_JSON_BYTES }));

  // Public health, TWA asset links, VAPID public key, PWA distribution & APK download
  app.get(['/health', '/api/health', '/healthz'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true });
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

  app.get('/api/push/vapid-public-key', (_req, res) => {
    res.json({ publicKey: vapidKeys.publicKey });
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

  const verifyJwtFn =
    options?.verifyJwt ||
    (async (jwt: string) => {
      const supabaseAdmin = getSupabaseAdminClient();
      if (!supabaseAdmin) return null;
      return verifySupabaseUserJwt(supabaseAdmin, jwt);
    });

  const verifySoulOwnershipFn =
    options?.verifySoulOwnership ||
    (async (userId: string, soulId: string) => {
      const supabaseAdmin = getSupabaseAdminClient();
      if (!supabaseAdmin) return false;
      const { data, error } = await supabaseAdmin
        .from('souls')
        .select('id')
        .eq('user_id', userId)
        .eq('id', soulId)
        .maybeSingle();
      if (error) return false;
      return Boolean(data?.id);
    });

  const limiter = options?.rateLimiter || new SlidingWindowRateLimiter();
  const aiRateLimit = createRateLimitMiddleware({
    limiter,
    bucketName: 'ai',
    maxRequests: 60,
    windowMs: 60_000,
    now: options?.rateLimitNow,
  });
  const pushRateLimit = createRateLimitMiddleware({
    limiter,
    bucketName: 'push',
    maxRequests: 15,
    windowMs: 60_000,
    now: options?.rateLimitNow,
  });
  const proxyRateLimit = createRateLimitMiddleware({
    limiter,
    bucketName: 'proxy',
    maxRequests: 30,
    windowMs: 60_000,
    now: options?.rateLimitNow,
  });

  // Require verified Supabase Bearer JWT on all private /api/* routes
  app.use('/api', async (req, res, next) => {
    if (req.method === 'OPTIONS') {
      next();
      return;
    }
    const pathname =
      typeof res.locals.normalizedPathname === 'string'
        ? res.locals.normalizedPathname
        : normalizeRequestPathname(req.originalUrl || req.url || '/').pathname;
    if ((req.method === 'GET' || req.method === 'HEAD') && PUBLIC_API_PATHS.has(pathname)) {
      next();
      return;
    }

    const jwt = extractBearerJwt(req.headers.authorization);
    if (!jwt) {
      res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
      return;
    }

    const verifiedUser = await verifyJwtFn(jwt);
    if (!verifiedUser) {
      res.status(401).json({ error: 'Authentication required. Invalid or expired session token.' });
      return;
    }

    res.locals.verifiedUserId = verifiedUser.userId;
    res.locals.verifiedUserEmail = verifiedUser.email || '';
    next();
  });

  const enforceSoulOwnership = async (
    req: express.Request,
    res: express.Response
  ): Promise<boolean> => {
    const rawSoulId = (req.body as { soulId?: unknown } | undefined)?.soulId;
    if (rawSoulId === undefined || rawSoulId === null || rawSoulId === '') {
      return true;
    }
    if (typeof rawSoulId !== 'string') {
      res.status(400).json({ error: 'Invalid soulId parameter.' });
      return false;
    }
    const soulId = rawSoulId.trim();
    if (!soulId) return true;
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const ownsSoul = await verifySoulOwnershipFn(verifiedUserId, soulId);
    if (!ownsSoul) {
      res.status(403).json({ error: 'Forbidden: you do not have access to this Soul.' });
      return false;
    }
    return true;
  };

// 1. Streaming Chat (supports Multimodal Image Vision + Google Search + URL Context + Resilient Retry)
app.post(['/api/ai/chat', '/api/chat', '/api/chat/stream'], aiRateLimit, async (req, res) => {
  const payloadCheck = validateChatRequestPayload(req.body);
  if (!payloadCheck.valid) {
    console.error(
      '[AI Chat Validation Failed]',
      JSON.stringify({
        reason: payloadCheck.error,
        shape: payloadCheck.debugShape,
      })
    );
    res.status(400).json({ error: payloadCheck.error });
    return;
  }

  if (!(await enforceSoulOwnership(req, res))) {
    return;
  }

  const {
    model: reqModel,
    thinkingMode,
    systemInstruction,
    webSearchEnabled,
    hasUrls,
    clientTimeContext,
    workspaceTools,
    attachments: rawAttachments,
  } = req.body as {
    model?: string;
    thinkingMode?: string;
    systemInstruction?: string;
    webSearchEnabled?: boolean;
    hasUrls?: boolean;
    clientTimeContext?: {
      localDate?: string;
      dayOfWeek?: string;
      localTime?: string;
      timeZone?: string;
    };
    workspaceTools?: {
      gmail?: boolean;
      calendar?: boolean;
      tasks?: boolean;
    };
    attachments?: unknown;
  };

  const attachmentsCheck = validateChatAttachments(rawAttachments);
  if (!attachmentsCheck.valid) {
    res.status(400).json({ error: attachmentsCheck.error });
    return;
  }

  const normalizedContents = payloadCheck.normalizedContents.map((turn) => ({
    role: turn.role,
    parts: [...turn.parts],
  }));

  if (attachmentsCheck.attachments.length > 0 && normalizedContents.length > 0) {
    const lastUserTurn = [...normalizedContents].reverse().find((t) => t.role === 'user');
    if (lastUserTurn) {
      for (const att of attachmentsCheck.attachments) {
        if (att.kind === 'inline') {
          lastUserTurn.parts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.data,
            },
          });
        } else {
          lastUserTurn.parts.push({
            text: `[Attached File: ${att.name}]\n${att.textContent}`,
          });
        }
      }
    }
  }

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');

  const abortController = new AbortController();
  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      abortController.abort();
    }
  });

  const sendEvent = (payload: Record<string, unknown>) => {
    if (!clientClosed && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey && !hasInjectedAi) {
      sendEvent({
        error:
          'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets to chat with Souls.',
      });
      res.end();
      return;
    }

    const normalizedReqModel = reqModel ? normalizeTextModel(reqModel) : DEFAULT_CHAT_MODEL;
    const model =
      ALLOWED_CHAT_MODELS.has(normalizedReqModel) ||
      (!isExcludedLegacyModel(normalizedReqModel) &&
        /^[a-z0-9][a-z0-9._-]{2,64}$/i.test(normalizedReqModel))
        ? normalizedReqModel
        : DEFAULT_CHAT_MODEL;
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const rawTargetSoulId = (req.body as { soulId?: unknown })?.soulId;
    const targetSoulId = typeof rawTargetSoulId === 'string' ? rawTargetSoulId.trim() : '';
    const selfDeclarations = verifiedUserId ? SANITIZED_SOUL_SELF_TOOL_DECLARATIONS : [];
    const workspaceDeclarations = verifiedUserId
      ? [
          ...(workspaceTools?.gmail !== false ? SANITIZED_GMAIL_DECLARATIONS : []),
          ...(workspaceTools?.calendar !== false ? SANITIZED_CALENDAR_DECLARATIONS : []),
          ...(workspaceTools?.tasks !== false ? SANITIZED_TASKS_DECLARATIONS : []),
        ]
      : [];
    const baseTools: Array<Record<string, unknown>> =
      [...workspaceDeclarations, ...selfDeclarations].length > 0
        ? [{ functionDeclarations: [...workspaceDeclarations, ...selfDeclarations] }]
        : [];
    const webDeclarations = webSearchEnabled
      ? SANITIZED_WEB_TOOL_DECLARATIONS
      : hasUrls
        ? SANITIZED_READ_URL_DECLARATION
        : [];
    const combinedDeclarations = [...webDeclarations, ...workspaceDeclarations, ...selfDeclarations];
    const tools: Array<Record<string, unknown>> =
      combinedDeclarations.length > 0
        ? [{ functionDeclarations: combinedDeclarations }]
        : [];

    const actionEvents: Array<{
      type: 'schedule_created' | 'memory_pinned' | 'lorebook_updated';
      label: string;
    }> = [];

    const clockContextRule = clientTimeContext?.localDate
      ? `\n\n[CURRENT LOCAL CLOCK]\nDate: ${clientTimeContext.localDate} (${clientTimeContext.dayOfWeek || ''})\nTime: ${clientTimeContext.localTime || ''}\nTimezone: ${clientTimeContext.timeZone || 'UTC'}\nUse this exact local clock to resolve relative dates ("today", "tomorrow", "this Friday") without guessing.`
      : '';
    const gmailSystemRule = verifiedUserId
      ? '\n\n[GMAIL RULES]\nAlways hydrate full message bodies via gmail_get_thread before quoting email details, and keep outbound emails clean plain text unless HTML is requested.\n\n[SCHEDULE & TASKS RULES]\nSeparate time-blocked meetings (Google Calendar) from actionable to-dos/deadlines (Google Tasks). Whenever asked "what\'s on my schedule/plate today?", query BOTH calendar_list_events and tasks_list_tasks.\n\n[SOUL DIRECT ACTIONS]\nYou have direct access to manage your own schedules, memories, and lorebook:\n- When asked to wake up, check in, or remind the user at a time, call `create_soul_schedule`.\n- When the user shares an important fact, preference, or asks you to remember something permanently, call `pin_memory`.\n- When defining a topic or lorebook note, call `upsert_lorebook_entry`.'
      : '';
    const effectiveSystemInstruction = systemInstruction
      ? `${systemInstruction}${clockContextRule}${gmailSystemRule}`
      : `${clockContextRule}${gmailSystemRule}` || undefined;

    const sourceMap = new Map<string, { title: string; url: string; uri: string }>();
    let fullText = '';
    let finishReason = '';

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
            url: uri,
            uri,
          });
        }
      }
    };

    const runStreamPass = async (
      targetModel: string,
      includeThinking: boolean,
      passTools: Array<Record<string, unknown>>
    ) => {
      const targetThinkingLevel = includeThinking
        ? resolveThinkingLevel(targetModel, thinkingMode)
        : undefined;

      let conversationContents: unknown[] = [...normalizedContents];
      for (let round = 0; round < 6; round++) {
        const stream = await activeAi.models.generateContentStream({
          model: targetModel,
          contents: conversationContents as ContentListUnion,
          config: {
            abortSignal: abortController.signal,
            systemInstruction: effectiveSystemInstruction,
            ...(targetThinkingLevel ? { thinkingConfig: { thinkingLevel: targetThinkingLevel } } : {}),
            ...(passTools.length > 0 ? { tools: passTools } : {}),
          },
        });

        const timestampSanitizer = createLeadingTimestampStreamSanitizer();
        const untrustedDataSanitizer = createUntrustedExternalDataStreamSanitizer();
        const pendingFunctionCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];
        let rawModelContent: { role?: string; parts?: unknown[] } | null = null;

        for await (const chunk of stream) {
          if (clientClosed) break;
          const candidateContent = (
            chunk.candidates?.[0] as { content?: { role?: string; parts?: unknown[] } } | undefined
          )?.content;
          if (candidateContent && Array.isArray(candidateContent.parts)) {
            if (!rawModelContent) {
              rawModelContent = {
                role: candidateContent.role || 'model',
                parts: [...candidateContent.parts],
              };
            } else {
              rawModelContent.parts = [
                ...(rawModelContent.parts || []),
                ...candidateContent.parts,
              ];
            }
          }
          const chunkReason =
            chunk.candidates?.[0]?.finishReason ||
            (chunk as { promptFeedback?: { blockReason?: string } }).promptFeedback?.blockReason;
          if (chunkReason) {
            finishReason = String(chunkReason);
          }
          if (Array.isArray(chunk.functionCalls) && chunk.functionCalls.length > 0) {
            for (const fc of chunk.functionCalls) {
              if (fc?.name) {
                pendingFunctionCalls.push({
                  name: fc.name,
                  args: (fc.args as Record<string, unknown>) || {},
                });
              }
            }
          }
          if (chunk.text) {
            const untrustedCleaned = untrustedDataSanitizer.push(chunk.text);
            const sanitizedDelta = untrustedCleaned ? timestampSanitizer.push(untrustedCleaned) : '';
            if (sanitizedDelta) {
              fullText += sanitizedDelta;
              sendEvent({ chunk: sanitizedDelta });
            }
          }
          collectGroundingSources(chunk.candidates);
        }

        const sanitizedFlush = untrustedDataSanitizer.flush();
        const flushedLeading = sanitizedFlush ? timestampSanitizer.push(sanitizedFlush) : '';
        const flushedRemainder = stripUntrustedExternalData(
          `${flushedLeading}${timestampSanitizer.flush()}`
        );
        if (flushedRemainder && !clientClosed) {
          fullText += flushedRemainder;
          sendEvent({ chunk: flushedRemainder });
        }

        if (pendingFunctionCalls.length === 0 || clientClosed) {
          break;
        }

        const hasNonWebToolCall = pendingFunctionCalls.some(
          (fc) => fc.name !== 'web_search' && fc.name !== 'read_url'
        );
        if (hasNonWebToolCall && !verifiedUserId) {
          break;
        }

        const responseParts = await Promise.all(
          pendingFunctionCalls.map(async (fc) => {
            try {
              if (fc.name === 'web_search') {
                const searchRes = await executeWebSearch(
                  activeAi,
                  String(fc.args?.query || ''),
                  abortController.signal
                );
                for (const src of searchRes.sources) {
                  if (src.url && !sourceMap.has(src.url)) {
                    sourceMap.set(src.url, {
                      title: src.title || src.url,
                      url: src.url,
                      uri: src.url,
                    });
                  }
                }
                if (sourceMap.size > 0) {
                  sendEvent({ sources: Array.from(sourceMap.values()).slice(0, 6) });
                }
                return {
                  functionResponse: {
                    name: fc.name,
                    response: wrapFunctionResponsePayload(searchRes),
                  },
                };
              }

              if (fc.name === 'read_url') {
                const readRes = await executeReadUrl(
                  String(fc.args?.url || ''),
                  activeFetch,
                  activeAi
                );
                if (readRes.url && !sourceMap.has(readRes.url)) {
                  sourceMap.set(readRes.url, {
                    title: readRes.title || readRes.url,
                    url: readRes.url,
                    uri: readRes.url,
                  });
                }
                if (sourceMap.size > 0) {
                  sendEvent({ sources: Array.from(sourceMap.values()).slice(0, 6) });
                }
                return {
                  functionResponse: {
                    name: fc.name,
                    response: wrapFunctionResponsePayload(readRes),
                  },
                };
              }

              if (
                fc.name === 'create_soul_schedule' ||
                fc.name === 'pin_memory' ||
                fc.name === 'upsert_lorebook_entry'
              ) {
                const selfOutcome = await executeSoulSelfToolCall({
                  userId: verifiedUserId,
                  soulId: targetSoulId,
                  toolName: fc.name,
                  args: fc.args || {},
                  supabaseAdmin: options?.supabaseAdmin,
                  defaultTimeZone: clientTimeContext?.timeZone,
                });
                actionEvents.push(selfOutcome.actionEvent);
                sendEvent({ actionEvents: [...actionEvents] });
                return {
                  functionResponse: {
                    name: fc.name,
                    response: wrapFunctionResponsePayload(selfOutcome.result),
                  },
                };
              }

              const scopeCheck = await checkWorkspaceScopesForTool(verifiedUserId, fc.name);
              if (!scopeCheck.ok) {
                sendEvent({ workspaceReconnectCard: scopeCheck.card });
                return {
                  functionResponse: {
                    name: fc.name,
                    response: wrapFunctionResponsePayload(scopeCheck.card),
                  },
                };
              }

              const result = fc.name.startsWith('calendar_')
                ? await handleCalendarToolCall(
                    verifiedUserId,
                    fc.name,
                    fc.args || {},
                    clientTimeContext?.timeZone
                  )
                : fc.name.startsWith('tasks_')
                  ? await handleTasksToolCall(verifiedUserId, fc.name, fc.args || {})
                  : await handleGmailToolCall(verifiedUserId, fc.name, fc.args || {});

              if (
                result &&
                typeof result === 'object' &&
                (result as { actionType?: string }).actionType === 'gmail_compose_card'
              ) {
                sendEvent({ gmailComposeCard: result });
              }
              if (
                result &&
                typeof result === 'object' &&
                Array.isArray((result as { cards?: unknown[] }).cards) &&
                (result as { cards: unknown[] }).cards.length > 0
              ) {
                const firstCard = (result as { cards: Array<{ actionType?: string }> }).cards[0];
                if (firstCard?.actionType === 'task_checklist_card') {
                  sendEvent({
                    taskCards: (result as { cards: unknown[] }).cards,
                  });
                } else {
                  sendEvent({
                    calendarEventCards: (result as { cards: unknown[] }).cards,
                  });
                }
              }

              return {
                functionResponse: {
                  name: fc.name,
                  response: wrapFunctionResponsePayload(result),
                },
              };
            } catch (toolErr) {
              return {
                functionResponse: {
                  name: fc.name,
                  response: { error: sanitizeErrorMessage(toolErr) },
                },
              };
            }
          })
        );

        const fallbackModelContent = rawModelContent || {
          role: 'model',
          parts: pendingFunctionCalls.map((fc) => ({
            functionCall: { name: fc.name, args: fc.args || {} },
          })),
        };
        conversationContents = appendModelCandidateAndToolResponses(
          conversationContents,
          fallbackModelContent,
          responseParts
        );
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
        (!isStreamModelOrConfigError(primaryErr) && !isRetryableGeminiFallbackError(primaryErr))
      ) {
        throw primaryErr;
      }
    }

    if (!fullText.trim() && !clientClosed && !abortController.signal.aborted) {
      const fallbackResponse = await generateGeminiWithFallback(
        activeAi,
        {
          contents: normalizedContents,
          config: {
            abortSignal: abortController.signal,
            systemInstruction: effectiveSystemInstruction || undefined,
            ...(baseTools.length > 0 ? { tools: baseTools } : {}),
          },
        },
        {
          route: '/api/ai/chat',
          preferredModel: model,
          candidateChain: GEMINI_CHAT_FALLBACK_CANDIDATES,
          signal: abortController.signal,
        }
      );

      const responseReason =
        fallbackResponse.candidates?.[0]?.finishReason ||
        (fallbackResponse as { promptFeedback?: { blockReason?: string } }).promptFeedback
          ?.blockReason;
      if (responseReason) {
        finishReason = String(responseReason);
      }

      const fallbackText = stripUntrustedExternalData(
        stripLeadingTimestampBracket(extractResponseText(fallbackResponse))
      ).trim();
      if (fallbackText) {
        fullText = fallbackText;
        sendEvent({ chunk: fallbackText });
        collectGroundingSources(fallbackResponse.candidates);
      } else {
        sendEvent({
          error: `Empty response from ${fallbackResponse.modelUsed || model} (finishReason=${finishReason || 'none'})`,
        });
        if (!res.writableEnded) res.end();
        return;
      }
    }

    const collectedSources = Array.from(sourceMap.values()).slice(0, 6);
    if (collectedSources.length > 0) {
      sendEvent({ sources: collectedSources });
    }

    sendEvent({
      done: true,
      ...(collectedSources.length > 0 ? { sources: collectedSources } : {}),
      ...(actionEvents.length > 0 ? { actionEvents } : {}),
    });
    if (!res.writableEnded) res.end();
  } catch (err) {
    if (!isAbortError(err) && !clientClosed) {
      const status = (err as { status?: number }).status || formatApiError(err).status || 502;
      const message = err instanceof Error ? err.message : formatApiError(err).message || 'Upstream chat error';
      console.error(`[API Error] /api/ai/chat failed with status ${status}: ${message}`);
      sendEvent({ error: message });
    }
    if (!res.writableEnded) res.end();
  }
});

// 2. Multi-Tier Memory Consolidation & Cumulative 6-Layer Mind Map Synthesis
app.post('/api/memory/consolidate', aiRateLimit, async (req, res) => {
  let ac: AbortController | null = null;
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
      });
      return;
    }

    const {
      soulName,
      userName,
      recentTranscript,
      existingMemories,
      mediumMemoriesToCascade,
      currentMindMap,
      currentLearnedContext,
    } = req.body as {
      soulName: string;
      userName: string;
      recentTranscript: string;
      existingMemories: string[];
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

    if (!recentTranscript || !recentTranscript.trim()) {
      res.status(400).json({ error: 'No recent transcript provided to consolidate.' });
      return;
    }

    const shouldCascade = Array.isArray(mediumMemoriesToCascade) && mediumMemoriesToCascade.length >= 4;
    ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac?.abort();
    });

    const response = await generateBackgroundWithFallback(
      activeAi,
      {
        contents: `Analyze this recent WhatsApp-style text thread between ${userName || 'User'} and ${soulName}.
1. DURABLE EXTRACTION FILTER (Critical): Extract up to 3 genuinely new durable personal facts, preferences, milestones, emotional patterns, or relationship context. Mark conversational updates as tier "medium" and durable facts/events/preferences/milestones as tier "long". Strictly REJECT transient session play-by-play (temporary UI debugging steps, page refreshes, retry/timeout chatter, momentary reaction logs) from being saved as permanent "fact" memories, and avoid duplicating existing memories.
2. CANONICAL 6-LAYER MIND MAP COMPRESSION: Produce a CUMULATIVE Mind Map delta (mindMapPatch) that deepens ${soulName}'s evolving mental model WITHOUT erasing Core Beliefs, user identity, family, or relationship foundations.
   - Keep at most ${MAX_MIND_MAP_ANCHORS_PER_LAYER} concise canonical anchors per layer, each <= ${MAX_MIND_MAP_WORDS_PER_ANCHOR} words in natural concrete phrasing (never verbose academic essays).
   - Synthesize redundant bullets into sharper anchors and list any completed goals/threads in resolvedGoals/resolvedThreads rather than bloating arrays.
${shouldCascade ? `3. ALSO compress these ${mediumMemoriesToCascade.length} medium-term memories into ONE overarching cascadedSummary sentence preserving long-arc continuity:\n${mediumMemoriesToCascade.map((m) => `- ${m}`).join('\n')}` : ''}

Existing memories (do not duplicate):
${(existingMemories || []).slice(0, 24).map((m) => `- ${m}`).join('\n') || 'None yet'}

Previous Learned Context: ${currentLearnedContext || 'None'}
Existing 6-Layer Mind Map:
- Core Beliefs: ${(currentMindMap?.coreBeliefs || []).join(' | ') || 'None yet'}
- Emotional Trajectory: ${currentMindMap?.emotionalTrajectory || 'Neutral'}
- Active Goals: ${(currentMindMap?.activeGoals || []).join(' | ') || 'None yet'}
- Relationship Dynamic: ${currentMindMap?.relationshipDynamic || 'Building rapport'}
- Open Threads: ${(currentMindMap?.openThreads || []).join(' | ') || 'None yet'}
- Learned Facts: ${(currentMindMap?.learnedFacts || []).join(' | ') || 'None yet'}

Recent Transcript:
${recentTranscript}`,
        jsonSchemaHint: '{"memories":[{"summary":string,"category":"fact"|"episode"|"preference"|"relationship","tier":"medium"|"long","importance":1|2|3}],"cascadedSummary"?:string,"learnedContext":string,"mindMapPatch":{"coreBeliefs"?:string[],"emotionalTrajectory"?:string,"activeGoals"?:string[],"resolvedGoals"?:string[],"relationshipDynamic"?:string,"openThreads"?:string[],"resolvedThreads"?:string[],"learnedFacts"?:string[],"evolutionSummary"?:string}}',
        config: {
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
      },
      {
        route: '/api/memory/consolidate',
        signal: ac.signal,
      }
    );

    const parsed = (parseStructuredJsonObject(response) ||
      parseLooseJsonObject(extractResponseText(response) || '{}')) as {
      memories?: Array<{
        summary?: string;
        category?: string;
        tier?: string;
        importance?: number;
      }>;
      cascadedSummary?: string;
      learnedContext?: string;
      mindMapPatch?: Record<string, unknown>;
    };

    const normalizedMemories = filterDurableExtractedMemories(
      (Array.isArray(parsed.memories) ? parsed.memories : [])
        .map((m) => {
          const catRaw = String(m?.category || '').toLowerCase();
          const category: MemoryCategory =
            catRaw === 'episode' || catRaw === 'preference' || catRaw === 'relationship'
              ? catRaw
              : 'fact';
          return {
            summary: String(m?.summary || '').trim(),
            category,
            tier: String(m?.tier || '').toLowerCase() === 'long' ? 'long' : 'medium',
            importance: m?.importance === 1 || m?.importance === 3 ? m.importance : 2,
          };
        })
        .filter((m) => Boolean(m.summary))
    );

    const rawPatch = parsed.mindMapPatch || {};
    const condenseArr = (val: unknown) =>
      Array.isArray(val)
        ? val
            .map((item) => condenseMindMapAnchor(String(item || ''), MAX_MIND_MAP_WORDS_PER_ANCHOR))
            .filter(Boolean)
            .slice(0, MAX_MIND_MAP_ANCHORS_PER_LAYER)
        : undefined;

    const sanitizedPatch = {
      ...rawPatch,
      ...(rawPatch.coreBeliefs ? { coreBeliefs: condenseArr(rawPatch.coreBeliefs) } : {}),
      ...(rawPatch.activeGoals ? { activeGoals: condenseArr(rawPatch.activeGoals) } : {}),
      ...(rawPatch.openThreads ? { openThreads: condenseArr(rawPatch.openThreads) } : {}),
      ...(rawPatch.learnedFacts ? { learnedFacts: condenseArr(rawPatch.learnedFacts) } : {}),
      ...(typeof rawPatch.emotionalTrajectory === 'string'
        ? {
            emotionalTrajectory: condenseMindMapAnchor(
              rawPatch.emotionalTrajectory,
              MAX_MIND_MAP_WORDS_PER_ANCHOR
            ),
          }
        : {}),
      ...(typeof rawPatch.relationshipDynamic === 'string'
        ? {
            relationshipDynamic: condenseMindMapAnchor(
              rawPatch.relationshipDynamic,
              MAX_MIND_MAP_WORDS_PER_ANCHOR
            ),
          }
        : {}),
    };

    res.json({
      ...parsed,
      memories: normalizedMemories,
      mindMapPatch: sanitizedPatch,
    });
  } catch (err) {
    if (isAbortError(err) || ac?.signal.aborted || res.destroyed || res.writableEnded) {
      if (!res.headersSent && !res.writableEnded) {
        res.status(499).json({ error: 'This operation was aborted' });
      }
      return;
    }
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Memory consolidation failed';
    console.error(`[API Error] /api/memory/consolidate failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

app.post('/api/memory/graduate', aiRateLimit, async (req, res) => {
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }
    const { soulId, userId, memoryIds, memories, soul, userName } = req.body as {
      soulId: string;
      userId?: string;
      memoryIds?: string[];
      memories?: MemoryItem[];
      soul?: Soul;
      userName?: string;
    };

    if (!soulId) {
      res.status(400).json({ error: 'Missing soulId.' });
      return;
    }

    if (Array.isArray(memories) && soul) {
      const result = graduateMemoriesToLorebookEngine(memories, soul, {
        targetMemoryIds: memoryIds,
        userName,
      });
      res.json(result);
      return;
    }

    const effectiveUserId = userId || (req as unknown as { user?: { id: string } }).user?.id;
    if (effectiveUserId) {
      const result = await graduateMemoriesToLorebook(soulId, effectiveUserId, {
        targetMemoryIds: memoryIds,
        userName,
      });
      res.json(result);
      return;
    }

    res.status(400).json({ error: 'Provide memories and soul, or authenticate to use DB.' });
  } catch (err) {
    const formatted = formatApiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

// 2b. Autonomous Post-Turn Living Tracker, Mind Map & Event Pruning (High-RPD Lite Model)
app.post(['/api/ai/extract', '/api/memory/post-turn-extract'], aiRateLimit, async (req, res) => {
  let ac: AbortController | null = null;
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
      return;
    }

    const bodyObj =
      req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const safeStr = (val: unknown, fallback = ''): string =>
      typeof val === 'string' ? val : val === null || val === undefined ? fallback : String(val);
    const safeStrArray = (val: unknown): string[] =>
      Array.isArray(val) ? val.map((item) => safeStr(item).trim()).filter(Boolean) : [];

    const soulName = safeStr(bodyObj.soulName, 'Soul').trim() || 'Soul';
    const userName = safeStr(bodyObj.userName, 'User').trim() || 'User';
    const cleanUserMessage = stripUntrustedExternalData(safeStr(bodyObj.userMessage)).trim();
    const cleanAssistantReply = stripUntrustedExternalData(safeStr(bodyObj.assistantReply)).trim();
    const cleanCallTranscript = stripUntrustedExternalData(safeStr(bodyObj.callTranscript)).trim();
    const callDurationSec =
      typeof bodyObj.callDurationSec === 'number' && Number.isFinite(bodyObj.callDurationSec)
        ? bodyObj.callDurationSec
        : undefined;
    const currentDateTimeISO = safeStr(bodyObj.currentDateTimeISO).trim() || undefined;
    const timeZone = safeStr(bodyObj.timeZone).trim() || undefined;
    const existingMemories = safeStrArray(bodyObj.existingMemories);
    const activeGoals = safeStrArray(bodyObj.activeGoals);
    const openThreads = safeStrArray(bodyObj.openThreads);
    const learnedFacts = safeStrArray(bodyObj.learnedFacts);
    const sharedNotes = safeStr(bodyObj.sharedNotes);
    const activeEvents = Array.isArray(bodyObj.activeEvents)
      ? bodyObj.activeEvents
          .filter((ev): ev is Record<string, unknown> => Boolean(ev && typeof ev === 'object'))
          .map((ev) => ({
            id: safeStr(ev.id).trim(),
            title: safeStr(ev.title).trim(),
            dateTimeISO: safeStr(ev.dateTimeISO).trim(),
            notes: safeStr(ev.notes).trim() || undefined,
            source: safeStr(ev.source).trim() || undefined,
          }))
          .filter((ev) => Boolean(ev.id && ev.title))
      : [];

    if (!cleanAssistantReply && !cleanUserMessage && !cleanCallTranscript) {
      res.json(normalizePostTurnExtractionResult({}));
      return;
    }

    ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac?.abort();
    });

    const eventsList =
      activeEvents
        .slice(0, 15)
        .map(
          (ev) =>
            `- [id=${ev.id}] (${ev.source || 'local'}) "${ev.title}" @ ${ev.dateTimeISO}${ev.notes ? ` — ${ev.notes}` : ''}`
        )
        .join('\n') || 'None';

    const exchangeBlock = cleanCallTranscript
      ? `Live Voice Call Transcript (Duration: ${typeof callDurationSec === 'number' ? `${callDurationSec}s` : 'live'}; analyze ALL spoken turns):
${cleanCallTranscript}`
      : `${userName}: ${cleanUserMessage || '(no text)'}
${soulName}: ${cleanAssistantReply || '(no text)'}`;

    const promptText = `You are a quiet background memory & task lifecycle extractor for "${soulName}" chatting with "${userName}".
Current local reference time: ${currentDateTimeISO || new Date().toISOString()} (${timeZone || 'America/Guyana'}).

Current Active State:
- Active Goals: ${activeGoals.join(' | ') || 'None'}
- Open Threads: ${openThreads.join(' | ') || 'None'}
- Learned Facts: ${learnedFacts.slice(0, 20).join(' | ') || 'None'}
- Living Tracker (sharedNotes):
${sharedNotes.trim() || '(empty)'}
- Active Schedule Events:
${eventsList}
- Existing Memories (DO NOT duplicate):
${existingMemories.slice(0, 24).map((m) => `- ${m}`).join('\n') || 'None'}

Latest Exchange to Analyze:
${exchangeBlock}

Instructions:
1. DURABLE EXTRACTION FILTER (Critical): Extract ONLY genuinely new durable personal facts, preferences, milestones, commitments, inside jokes, emotional patterns, or relationship context into newMemories (0-4 items), newGoals (0-2), newThreads (0-2), learnedFacts (0-3). Strictly REJECT transient session play-by-play (temporary UI debugging steps, page refreshes, retry/timeout chatter, momentary reaction logs like "laughed"/"said hi", or trivial chitchat) from being saved as permanent memories. Keep every newGoals/newThreads/learnedFacts anchor concise (<= ${MAX_MIND_MAP_WORDS_PER_ANCHOR} words, natural concrete phrasing) and avoid duplicates of any existing item above.
2. Only add newCalendarEvents (0-2) if a concrete future commitment/reminder/appointment has a clear date/time that you can resolve to an ISO 8601 timestamp relative to ${currentDateTimeISO || new Date().toISOString()} (${timeZone || 'America/Guyana'}).
3. COMPLETION & PRUNING (Critical): Detect BOTH:
   - Explicit confirmation ("I finished that", "done with the ceiling repair", "sent the invoice", "checked it off")
   - Implicit contextual completion ("just got back from Zoe's event", "client loved the site we just launched", discussing a newly uploaded portrait that resolves a portrait/setup thread).
   List finished items in completedGoals (matching Active Goals), resolvedThreads (matching Open Threads), and completedEventIds (exact event "id" from Active Schedule Events, primarily local events).
4. LIVING TRACKER (sharedNotes): Set sharedNotesChanged=true ONLY if a new ongoing tracker/reminder should be added OR completed/done bullets/lines should be stripped from sharedNotes. When sharedNotesChanged=true, output the clean complete updatedSharedNotes keeping remaining active items intact and removing finished ones cleanly (output "" if all notes are now cleared). If nothing changed in sharedNotes, set sharedNotesChanged=false and updatedSharedNotes="".
5. Set emotionalTrajectory to a concise updated emotional trajectory note (<= ${MAX_MIND_MAP_WORDS_PER_ANCHOR} words) ONLY if the emotional tone or bond notably shifted, else "".
6. Set evolutionSummary to a brief 1-sentence log note if any item was added or pruned, else "".`;

    const response = await generateBackgroundWithFallback(
      activeAi,
      {
        contents: promptText,
        jsonSchemaHint: `{
  "newMemories": [{"summary": string, "category": "fact"|"episode"|"preference"|"relationship", "tier": "medium"|"long", "importance": 1|2|3}],
  "newGoals": string[],
  "newThreads": string[],
  "learnedFacts": string[],
  "newCalendarEvents": [{"title": string, "dateTimeISO": string, "endDateTimeISO"?: string, "notes"?: string}],
  "completedGoals": string[],
  "resolvedThreads": string[],
  "completedEventIds": string[],
  "sharedNotesChanged": boolean,
  "updatedSharedNotes": string,
  "emotionalTrajectory": string,
  "evolutionSummary": string
}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              newMemories: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    summary: { type: Type.STRING },
                    category: { type: Type.STRING },
                    tier: { type: Type.STRING },
                    importance: { type: Type.INTEGER },
                  },
                  required: ['summary', 'category', 'tier', 'importance'],
                },
              },
              newGoals: { type: Type.ARRAY, items: { type: Type.STRING } },
              newThreads: { type: Type.ARRAY, items: { type: Type.STRING } },
              learnedFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
              newCalendarEvents: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    dateTimeISO: { type: Type.STRING },
                    endDateTimeISO: { type: Type.STRING },
                    notes: { type: Type.STRING },
                  },
                  required: ['title', 'dateTimeISO'],
                },
              },
              completedGoals: { type: Type.ARRAY, items: { type: Type.STRING } },
              resolvedThreads: { type: Type.ARRAY, items: { type: Type.STRING } },
              completedEventIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              sharedNotesChanged: { type: Type.BOOLEAN },
              updatedSharedNotes: { type: Type.STRING },
              emotionalTrajectory: { type: Type.STRING },
              evolutionSummary: { type: Type.STRING },
            },
            required: [
              'newMemories',
              'newGoals',
              'newThreads',
              'learnedFacts',
              'newCalendarEvents',
              'completedGoals',
              'resolvedThreads',
              'completedEventIds',
              'sharedNotesChanged',
              'updatedSharedNotes',
              'evolutionSummary',
            ],
          },
        },
      },
      {
        route: '/api/ai/extract',
        signal: ac.signal,
      }
    );

    const parsed =
      parseStructuredJsonObject(response) ||
      parseLooseJsonObject(extractResponseText(response) || '{}');

    res.json(normalizePostTurnExtractionResult(parsed));
  } catch (err) {
    if (isAbortError(err) || ac?.signal.aborted || res.destroyed || res.writableEnded) {
      if (!res.headersSent && !res.writableEnded) {
        res.status(499).json({ error: 'This operation was aborted' });
      }
      return;
    }
    const rawStatus = (err as { status?: number }).status || formatApiError(err).status || 502;
    const status = rawStatus === 400 ? 502 : rawStatus;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Post-turn extraction failed';
    console.error(`[API Error] /api/ai/extract failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

// 3. Vector Embeddings for Semantic Recall
app.post('/api/memory/embed', aiRateLimit, async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
      return;
    }

    const { texts, model } = req.body as { texts?: string[]; model?: string };
    if (!Array.isArray(texts) || texts.length === 0) {
      res.status(400).json({ error: 'texts array is required.' });
      return;
    }

    const cleanTexts = texts.map((t) => String(t).slice(0, 1500)).filter(Boolean);
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    const embeddingModel = normalizeEmbeddingModel(model || DEFAULT_EMBEDDING_MODEL);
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

// 4. Automated Daily Diary Entry
app.post('/api/soul/diary', aiRateLimit, async (req, res) => {
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
      return;
    }
    const { soulName, userName, backstory, mindMap, recentTranscript } = req.body as {
      soulName: string;
      userName: string;
      backstory: string;
      mindMap?: {
        emotionalTrajectory?: string;
        activeGoals?: string[];
        relationshipDynamic?: string;
      };
      recentTranscript: string;
    };

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    const response = await generateBackgroundWithFallback(
      activeAi,
      {
        contents: `Write a short, grounded first-person private daily diary entry for ${soulName} reflecting on their day and recent texts with ${userName || 'their friend'}.
Backstory context: ${backstory}
Emotional state: ${mindMap?.emotionalTrajectory || 'Reflective'} | Active goals: ${(mindMap?.activeGoals || []).join(', ') || 'Stay present'}
Recent texts:
${recentTranscript || 'Quiet day catching up.'}`,
        jsonSchemaHint: '{"title": string, "entry": string, "mood": string}',
        config: {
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
      },
      {
        route: '/api/soul/diary',
        signal: ac.signal,
      }
    );

    res.json(
      parseStructuredJsonObject(response) ||
        parseLooseJsonObject(extractResponseText(response) || '{}')
    );
  } catch (err) {
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Diary generation failed';
    console.error(`[API Error] /api/soul/diary failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

// 5. AI WhatsApp Emoji Reaction + Facial Expression Selector
app.post('/api/soul/react', aiRateLimit, async (req, res) => {
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.json({ emoji: 'none', expression: 'neutral' });
      return;
    }
    const { soulName, traits, userText } = req.body as {
      soulName: string;
      traits?: string[];
      userText: string;
    };

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    const response = await generateBackgroundWithFallback(
      activeAi,
      {
        contents: `You are ${soulName} (${(traits || []).join(', ')}). A friend just texted you: "${userText}".
Pick ONE WhatsApp reaction emoji from: ["❤️", "😂", "😮", "🔥", "👍", "🥺", "none"] and one facial expression from: ["neutral", "happy", "curious", "thoughtful", "amused", "caring", "surprised"].`,
        jsonSchemaHint: '{"emoji": "❤️"|"😂"|"😮"|"🔥"|"👍"|"🥺"|"none", "expression": "neutral"|"happy"|"curious"|"thoughtful"|"amused"|"caring"|"surprised"}',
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
      },
      {
        route: '/api/soul/react',
        signal: ac.signal,
      }
    );

    res.json(
      parseStructuredJsonObject(response) ||
        parseLooseJsonObject(extractResponseText(response) || '{}')
    );
  } catch {
    res.json({ emoji: 'none', expression: 'neutral' });
  }
});

// 6. Proactive Thought Bubble & Autonomous Check-In ("Act on its own")
app.post('/api/soul/thought', aiRateLimit, async (req, res) => {
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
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
      minutesSinceLastUserMessage,
      systemInstruction,
      mode,
      recentTranscript,
    } = req.body as {
      soulName: string;
      userName: string;
      mood: string;
      directive?: string;
      outreachDirective?: string;
      timeSummary?: string;
      upcomingSchedule?: string;
      sharedNotes?: string;
      minutesSinceLastUserMessage?: number | null;
      systemInstruction?: string;
      model?: string;
      mode: 'thought' | 'outreach';
      recentTranscript?: string;
    };

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    if (mode === 'thought') {
      const response = await generateBackgroundWithFallback(
        activeAi,
        {
          contents: `Write a quick 1-sentence unspoken inner thought bubble for ${soulName} right now (mood: ${mood}, ${timeSummary || ''}) about ${userName || 'the user'} or their day. Keep it natural and concise. Never output timestamp brackets like [3:24 PM].`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          },
        },
        {
          route: '/api/soul/thought',
          signal: ac.signal,
        }
      );
      res.json({ thought: (extractResponseText(response) || '').trim() });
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

    const resolvedSystemInstruction = systemInstruction?.trim()
      ? systemInstruction.trim()
      : `You are ${soulName} texting ${userName || 'your friend'} spontaneously on WhatsApp. Obey your persona, formatting rules, and voice completely. Keep it concise, natural, zero asterisks or roleplay, ZERO generic assistant phrasing ("Just a quick reminder", "Thinking of you", "Hope you're doing well"), and NEVER output timestamp brackets like [3:24 PM]. Everything in the schedule belongs strictly to ${userName || 'the user'}, never to you.`;

    const promptSections = [
      `Write ${soulName}'s spontaneous unprompted text message to ${userName || 'the user'} right now.`,
      timeSummary?.trim() ? timeSummary.trim() : '[LIVE TEMPORAL CONTEXT]\nToday',
      silenceText && !timeSummary?.includes("Minutes since user's last reply") ? silenceText : '',
      upcomingSchedule?.trim() && !timeSummary?.includes('UPCOMING SCHEDULE')
        ? `[${(userName || 'USER').toUpperCase()}'S PERSONAL UPCOMING SCHEDULE]\n${upcomingSchedule.trim()}`
        : '',
      sharedNotes?.trim() ? `[LIVING TRACKER & SHARED NOTES]\n${sharedNotes.trim()}` : '',
      activeDirective
        ? `[PROACTIVE OUTREACH DIRECTIVE — MANDATORY]\n${activeDirective}\nMatch the current local time and silence duration above to any matching time window or condition in this directive.`
        : '',
      `[RECENT CHAT CONTEXT]\n${recentTranscript || 'No recent messages.'}`,
    ].filter(Boolean);

    const response = await generateBackgroundWithFallback(
      activeAi,
      {
        contents: promptSections.join('\n\n'),
        config: {
          systemInstruction: resolvedSystemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        },
      },
      {
        route: '/api/soul/thought',
        signal: ac.signal,
      }
    );

    res.json({ message: stripLeadingTimestampBracket((extractResponseText(response) || '').trim()).trim() });
  } catch (err) {
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Soul thought generation failed';
    console.error(`[API Error] /api/soul/thought failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

// 7. TTS Unary (Single-Call Locked-Voice Voice Note Synthesis: gemini-3.8-flash-lite-tts -> gemini-3.8-flash-tts on v1beta)
app.post(['/api/ai/tts', '/api/tts'], aiRateLimit, async (req, res) => {
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }
    if (!process.env.GEMINI_API_KEY && !hasInjectedTtsAi) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
      });
      return;
    }

    const {
      text,
      voiceName,
      voiceStyle,
      vocalDelivery,
      clonedVoiceProfile,
      voiceLanguage,
      model,
    } = req.body as {
      text?: string;
      voiceName?: string;
      voiceStyle?: string;
      vocalDelivery?: string;
      emotive?: boolean;
      clonedVoiceProfile?: string;
      voiceLanguage?: string;
      model?: string;
    };

    if (!text || !text.trim()) {
      res.status(400).json({ error: 'Text is required for voice synthesis.' });
      return;
    }

    const spokenText = text.replace(/\s+/g, ' ').trim().slice(0, 1800);
    const chosenVoice = normalizeCoreVoice(voiceName);
    const combinedStyle = buildTtsStylePrompt({
      voiceStyle,
      vocalDelivery,
      clonedVoiceProfile,
      voiceLanguage,
    });

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    let synthResult: Awaited<ReturnType<typeof executeLockedVoiceTtsWithFallback<any>>>;
    try {
      synthResult = await executeLockedVoiceTtsWithFallback(
        {
          voiceName: chosenVoice,
          speechStyle: combinedStyle || undefined,
          spokenText,
          preferredModel:
            typeof model === 'string' && model.trim()
              ? normalizeTtsModel(model)
              : undefined,
        },
        async ({ model: chosenModel, voiceName: lockedVoice, speechStyle, spokenText: promptText }) => {
          const timeoutSignal = AbortSignal.timeout(25000);
          const requestSignal = AbortSignal.any
            ? AbortSignal.any([ac.signal, timeoutSignal])
            : timeoutSignal;

          return activeTtsAi.models.generateContent({
            model: chosenModel,
            contents: [
              {
                role: 'user',
                parts: buildTtsPromptParts(chosenModel, promptText, speechStyle),
              },
            ],
            config: {
              abortSignal: requestSignal,
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: lockedVoice },
                },
              },
            },
          });
        },
        (resp) => Boolean(resp?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data),
        { signal: ac.signal }
      );
    } catch (synthErr) {
      if (ac.signal.aborted || isAbortError(synthErr)) {
        if (!res.writableEnded) res.status(499).json({ error: 'Request aborted.' });
        return;
      }
      const upstreamErr = formatTtsUpstreamError(
        synthErr,
        Boolean(process.env.GEMINI_API_KEY) || hasInjectedTtsAi
      );
      res.status(upstreamErr.status).json({ error: upstreamErr.message });
      return;
    }

    const candidate = synthResult.response?.candidates?.[0];
    const finishReason = candidate?.finishReason;
    const part = candidate?.content?.parts?.[0];
    const base64Audio = part?.inlineData?.data;

    if (!base64Audio) {
      res.status(502).json({
        error: `TTS generation failed (finishReason=${finishReason || 'unknown'}).`,
      });
      return;
    }

    const { buffer: wavBuffer, rawPcmBase64 } = ensureWavBuffer(base64Audio, 24000);
    const pcmBytes = Math.max(0, wavBuffer.length - 44);
    const durationSec = Math.round((pcmBytes / (24000 * 2)) * 10) / 10;
    res.json({
      audioBase64: wavBuffer.toString('base64'),
      rawPcmBase64,
      mimeType: 'audio/wav',
      sampleRate: 24000,
      durationSec,
      voiceName: synthResult.voiceName,
      modelUsed: synthResult.modelUsed,
    });
  } catch (err) {
    const upstreamErr = formatTtsUpstreamError(
      err,
      Boolean(process.env.GEMINI_API_KEY) || hasInjectedTtsAi
    );
    res.status(upstreamErr.status).json({ error: upstreamErr.message });
  }
});

// 7b. Visual Identity Anchor Extraction (Ordered Vision Fallback Chain) & Anchor-Enforced Image Generation
interface ResolvedInlineImage {
  mimeType: string;
  data: string;
}

class AnchorInputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

async function resolveInlineImageInput(
  rawInput: unknown,
  fetchFn: typeof fetch
): Promise<ResolvedInlineImage> {
  if (!rawInput) {
    throw new AnchorInputError('Image payload cannot be empty.', 400);
  }

  if (typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    const obj = rawInput as { mimeType?: unknown; mime_type?: unknown; data?: unknown };
    const rawData = String(obj.data ?? '');
    const cleanB64 = normalizeBase64Payload(rawData);
    const buf = Buffer.from(cleanB64, 'base64');
    let mime = String(obj.mimeType ?? obj.mime_type ?? '').trim().toLowerCase();
    if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
      mime = inferImageMimeType(buf, null);
    }
    const check = validateImageAttachmentMimeAndSize(mime, cleanB64);
    if (!check.valid) {
      throw new AnchorInputError(check.error, 400);
    }
    return {
      mimeType: mime,
      data: cleanB64,
    };
  }

  if (typeof rawInput !== 'string') {
    throw new AnchorInputError('Unsupported image attachment format.', 400);
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new AnchorInputError('Image attachment string cannot be empty.', 400);
  }

  const dataUrlMatch = trimmed.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]+)$/i);
  if (dataUrlMatch) {
    let mime = dataUrlMatch[1].trim().toLowerCase();
    if (mime === 'image/jpg') {
      mime = 'image/jpeg';
    }
    const cleanB64 = normalizeBase64Payload(dataUrlMatch[2]);
    if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
      const buf = Buffer.from(cleanB64, 'base64');
      mime = inferImageMimeType(buf, null);
    }
    const check = validateImageAttachmentMimeAndSize(mime, cleanB64);
    if (!check.valid) {
      throw new AnchorInputError(check.error, 400);
    }
    return {
      mimeType: mime,
      data: cleanB64,
    };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let parsedUrl: URL;
    try {
      parsedUrl = validateExternalHttpUrl(trimmed);
    } catch (urlErr) {
      // Explicitly allow *.supabase.co hosts (e.g. Supabase Storage buckets)
      let testUrl: URL | null = null;
      try {
        testUrl = new URL(trimmed);
      } catch {
        testUrl = null;
      }
      if (
        testUrl &&
        (testUrl.protocol === 'https:' || testUrl.protocol === 'http:') &&
        (testUrl.hostname.toLowerCase().endsWith('.supabase.co') ||
          testUrl.hostname.toLowerCase() === 'supabase.co')
      ) {
        parsedUrl = testUrl;
      } else {
        throw new AnchorInputError(
          sanitizeErrorMessage(urlErr, 'Anchor image URL is invalid or blocked.'),
          400
        );
      }
    }

    const isSupabase =
      parsedUrl.hostname.toLowerCase().endsWith('.supabase.co') ||
      parsedUrl.hostname.toLowerCase() === 'supabase.co';

    const upstream =
      fetchFn === fetch
        ? (isSupabase
            ? await fetch(parsedUrl.toString(), { method: 'GET' })
            : await fetchWithSsrfProtection(parsedUrl.toString(), { method: 'GET' }))
        : await fetchFn(parsedUrl.toString(), { method: 'GET', redirect: 'manual' });

    if (!upstream.ok) {
      throw new AnchorInputError(
        `Could not download reference image (${upstream.status}).`,
        400
      );
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_MULTIMODAL_IMAGE_BYTES) {
      throw new AnchorInputError('Reference image size exceeds allowed limits.', 400);
    }

    const rawCt = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const normalizedMime = inferImageMimeType(buf, rawCt, parsedUrl.pathname);

    return {
      mimeType: normalizedMime,
      data: buf.toString('base64'),
    };
  }

  // Raw base64 fallback
  const cleanB64 = normalizeBase64Payload(trimmed);
  const buf = Buffer.from(cleanB64, 'base64');
  const mime = inferImageMimeType(buf, null);
  const check = validateImageAttachmentMimeAndSize(mime, cleanB64);
  if (!check.valid) {
    throw new AnchorInputError(check.error, 400);
  }
  return {
    mimeType: mime,
    data: cleanB64,
  };
}

class AnchorVisionUpstreamError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

function formatAnchorVisionUpstreamError(
  err: unknown,
  hasAiAuth: boolean
): { status: number; message: string } {
  if (!hasAiAuth) {
    return {
      status: 500,
      message: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
    };
  }
  if (err instanceof AnchorVisionUpstreamError) {
    return {
      status: err.status === 404 ? 502 : err.status,
      message: err.message,
    };
  }
  if (isFatalAuthError(err)) {
    return formatApiError(err, true);
  }
  const formatted = formatApiError(err, true);
  const rawErrMsg =
    err instanceof Error ? unwrapApiErrorMessage(err.message) || err.message : '';
  const sanitizedRawMsg =
    rawErrMsg.trim() && !rawErrMsg.trim().startsWith('{')
      ? sanitizeErrorMessage(rawErrMsg.trim(), '')
      : '';
  const upstreamDetail =
    sanitizedRawMsg ||
    formatted.message ||
    sanitizeErrorMessage(err, 'All upstream Gemini Vision models failed to analyze images.');
  // Never emit raw 404 from /api/ai/anchors/analyze so upstream model errors are not confused with missing Express routes.
  return {
    status: 502,
    message: upstreamDetail,
  };
}

async function synthesizeVisualAnchorSpec(params: {
  aiClient: { models: GoogleGenAI['models'] };
  images: Array<{ label: string; image: ResolvedInlineImage }>;
  soulName?: string;
  appearance?: string;
  bio?: string;
  tagline?: string;
  traits?: string[];
  cachedModel?: string | null;
  onModelSuccess?: (model: string) => void;
  onModelFailure?: (model: string) => void;
}): Promise<{ visualAnchorSpec: string; modelUsed: string }> {
  const parts: Array<
    | { text: string }
    | { inlineData: { mimeType: string; data: string } }
  > = [];

  for (const item of params.images) {
    parts.push({ text: `Reference view (${item.label}):` });
    parts.push({
      inlineData: {
        mimeType: item.image.mimeType,
        data: item.image.data,
      },
    });
  }

  const contextLines = [
    params.soulName ? `Character name: ${params.soulName}` : '',
    params.appearance ? `Author appearance notes: ${params.appearance}` : '',
    params.bio ? `Character bio/background: ${params.bio}` : '',
    params.tagline ? `Vibe/tagline: ${params.tagline}` : '',
    params.traits && params.traits.length > 0
      ? `Core personality traits: ${params.traits.join(', ')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const instruction =
    params.images.length > 0
      ? `Analyze the attached character reference image(s) carefully and produce ONE concise, immutable physical description ("visualAnchorSpec") to lock their visual identity across future image generations.\n`
      : `Based on the character appearance notes, bio, and traits below, produce ONE concise, immutable physical description ("visualAnchorSpec") to lock their visual identity across future image generations and turnaround sheets.\n`;

  parts.push({
    text:
      `${instruction}` +
      `${contextLines ? `${contextLines}\n` : ''}` +
      `Strictly cover ONLY concrete visible physical details in plain natural English (60 to 120 words, single paragraph, no markdown, no bullets, no headings):\n` +
      `- exact face shape, jawline, and cheekbones\n` +
      `- exact skin tone and undertone\n` +
      `- eye shape, iris color, and eyebrow thickness/arch\n` +
      `- nose shape and lip fullness\n` +
      `- exact hair color, texture, length, parting, and hairstyle\n` +
      `- neck/shoulder build and upper-body proportions\n` +
      `- signature markings or baseline accessories/clothing (freckles, moles, glasses, earrings, collar/sweater).\n` +
      `Output ONLY the canonical physical specification paragraph.`,
  });

  try {
    const result = await generateGeminiWithFallback(
      params.aiClient,
      {
        contents: [{ role: 'user', parts }],
        config: {
          temperature: 0.2,
        },
      },
      {
        route: '/api/ai/anchors/analyze',
        preferredModel: params.cachedModel,
        ignoreCache: params.cachedModel === null,
        onModelSuccess: params.onModelSuccess,
        onModelFailure: params.onModelFailure,
      }
    );

    const specText = extractResponseText(
      result as {
        text?: string;
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      }
    )
      .replace(/\s+/g, ' ')
      .trim();

    if (!specText) {
      throw new AnchorVisionUpstreamError(
        `Gemini Vision model (${result.modelUsed}) returned an empty visual anchor specification.`,
        502
      );
    }

    return {
      visualAnchorSpec: specText.slice(0, 1100),
      modelUsed: result.modelUsed,
    };
  } catch (err) {
    if (err instanceof AnchorVisionUpstreamError) {
      throw err;
    }
    if (isFatalAuthError(err)) {
      throw err;
    }

    const rawErrMessage =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : String(err || '');
    const unwrappedRaw = unwrapApiErrorMessage(rawErrMessage).trim();
    const formattedLast = formatApiError(err, true);
    const exactDetail =
      (unwrappedRaw && !unwrappedRaw.startsWith('{')
        ? sanitizeErrorMessage(unwrappedRaw, '')
        : '') ||
      (rawErrMessage.trim() && !rawErrMessage.trim().startsWith('{')
        ? sanitizeErrorMessage(rawErrMessage.trim(), '')
        : '');
    const upstreamMessage =
      exactDetail ||
      formattedLast.message ||
      'All upstream Gemini Vision models failed to analyze visual anchors.';

    throw new AnchorVisionUpstreamError(upstreamMessage, 502);
  }
}

function buildLocalVisualAnchorSpecFromText(params: {
  soulName?: string;
  appearance?: string;
  bio?: string;
  tagline?: string;
  traits?: string[];
}): string {
  const parts = [
    params.appearance ? params.appearance.trim() : '',
    !params.appearance && params.bio ? params.bio.trim() : '',
    params.appearance && params.bio ? params.bio.trim() : '',
    params.tagline ? `Vibe: ${params.tagline.trim()}` : '',
    params.traits && params.traits.length > 0
      ? `Demeanor: ${params.traits.slice(0, 4).join(', ')}`
      : '',
  ]
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  if (parts.length === 0 && params.soulName) {
    return `${params.soulName.trim()} torso-up character portrait with consistent facial features, hair, eyes, and baseline attire.`;
  }

  return parts.join('. ').replace(/\.\.+/g, '.').slice(0, 1100);
}

class CloudflareProxyError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function detectImageMimeType(buf: Buffer, headerMime?: string): string {
  return inferImageMimeType(buf, headerMime);
}


function extractCloudflareJsonErrorDetail(errJson: unknown): string {
  if (!errJson || typeof errJson !== 'object') return '';
  const rec = errJson as {
    errors?: Array<{ code?: unknown; message?: unknown }>;
    messages?: Array<unknown>;
    error?: unknown;
    message?: unknown;
  };
  if (Array.isArray(rec.errors) && rec.errors.length > 0) {
    const first = rec.errors[0];
    if (typeof first?.message === 'string' && first.message.trim()) {
      return first.message.trim();
    }
  }
  if (typeof rec.error === 'string' && rec.error.trim()) {
    return rec.error.trim();
  }
  if (typeof rec.message === 'string' && rec.message.trim()) {
    return rec.message.trim();
  }
  if (Array.isArray(rec.messages) && rec.messages.length > 0) {
    const firstMsg = rec.messages[0];
    if (typeof firstMsg === 'string' && firstMsg.trim()) return firstMsg.trim();
    if (
      firstMsg &&
      typeof firstMsg === 'object' &&
      typeof (firstMsg as { message?: unknown }).message === 'string'
    ) {
      return String((firstMsg as { message: string }).message).trim();
    }
  }
  return '';
}

interface CloudflareReferenceImage {
  buffer: Buffer;
  mimeType?: string;
}

async function attemptSingleCloudflareImageRequest(params: {
  accountId: string;
  apiToken: string;
  model: string;
  prompt: string;
  steps?: number;
  referenceImages?: CloudflareReferenceImage[];
  signal: AbortSignal;
  fetchFn: typeof fetch;
}): Promise<
  | {
      ok: true;
      imageBase64: string;
      mimeType: string;
      modelUsed: string;
      multiRefUsed: boolean;
      img2imgUsed: boolean;
    }
  | {
      ok: false;
      status: number;
      upstreamStatus: number;
      error: string;
      authFatal?: boolean;
    }
> {
  if (params.signal.aborted) {
    throw new CloudflareProxyError('Request aborted.', 499);
  }

  const timeoutSignal = AbortSignal.timeout(45000);
  const requestSignal = AbortSignal.any
    ? AbortSignal.any([params.signal, timeoutSignal])
    : timeoutSignal;

  const isFourRefModel =
    params.model === CF_FLUX_2_DEV_MODEL || params.model === CF_FLUX_2_KLEIN_MODEL;
  const isSingleRefModel = params.model === CF_FLUX_2_KLEIN_4B_MODEL;
  const hasRefs = Array.isArray(params.referenceImages) && params.referenceImages.length > 0;
  const supportsMultiRef = isFourRefModel && hasRefs;
  const useFormDataRefs = (isFourRefModel || isSingleRefModel) && hasRefs;
  const maxRefCount = isFourRefModel ? 4 : 1;

  const cfUrl = `https://api.cloudflare.com/client/v4/accounts/${params.accountId}/ai/run/${params.model}`;

  let upstreamRes: Response;
  try {
    if (useFormDataRefs) {
      const formData = new FormData();
      formData.append('prompt', params.prompt);
      params.referenceImages!.slice(0, maxRefCount).forEach((ref, idx) => {
        const mime = ref.mimeType || 'image/jpeg';
        const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
        const blob = new Blob([ref.buffer as unknown as BlobPart], { type: mime });
        formData.append(`input_image_${idx}`, blob, `input_image_${idx}.${ext}`);
      });

      upstreamRes = await params.fetchFn(cfUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.apiToken}`,
        },
        body: formData,
        signal: requestSignal,
      });
    } else {
      const cfBody: Record<string, unknown> =
        params.model === CF_FLUX_1_SCHNELL_MODEL
          ? {
              prompt: params.prompt,
              steps: params.steps ?? 4,
            }
          : {
              prompt: params.prompt,
            };

      upstreamRes = await params.fetchFn(cfUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(cfBody),
        signal: requestSignal,
      });
    }
  } catch (fetchErr) {
    if (params.signal.aborted || isAbortError(fetchErr)) {
      throw new CloudflareProxyError('Request aborted.', 499);
    }
    return {
      ok: false,
      status: 502,
      upstreamStatus: 502,
      error: sanitizeErrorMessage(fetchErr, 'Cloudflare Workers AI network request failed.'),
    };
  }

  const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();

  if (!upstreamRes.ok) {
    let rawErrText = '';
    try {
      if (contentType.includes('application/json')) {
        const errJson = (await upstreamRes.json()) as unknown;
        rawErrText = extractCloudflareJsonErrorDetail(errJson);
      } else {
        rawErrText = (await upstreamRes.text()).trim().slice(0, 300);
      }
    } catch {
      rawErrText = '';
    }

    const cleanDetail = rawErrText ? sanitizeErrorMessage(rawErrText, '') : '';
    if (upstreamRes.status === 401 || upstreamRes.status === 403) {
      return {
        ok: false,
        status: 502,
        upstreamStatus: upstreamRes.status,
        authFatal: true,
        error: `Cloudflare Workers AI authentication failed (HTTP ${upstreamRes.status}${cleanDetail ? `: ${cleanDetail}` : ''}). Check CF_ACCOUNT_ID and CF_API_TOKEN.`,
      };
    }

    return {
      ok: false,
      status: upstreamRes.status === 429 ? 429 : upstreamRes.status === 400 ? 400 : 502,
      upstreamStatus: upstreamRes.status,
      error: cleanDetail
        ? `Cloudflare Workers AI error (HTTP ${upstreamRes.status}): ${cleanDetail}`
        : `Cloudflare Workers AI error (HTTP ${upstreamRes.status}).`,
    };
  }

  if (contentType.includes('application/json')) {
    let jsonBody: {
      success?: boolean;
      result?: { image?: string };
      errors?: Array<{ message?: string }>;
      error?: string;
      message?: string;
    };
    try {
      jsonBody = (await upstreamRes.json()) as typeof jsonBody;
    } catch {
      return {
        ok: false,
        status: 502,
        upstreamStatus: upstreamRes.status,
        error: `Cloudflare Workers AI returned invalid JSON (HTTP ${upstreamRes.status}).`,
      };
    }

    const rawImage = typeof jsonBody?.result?.image === 'string' ? jsonBody.result.image : '';
    const prefixMatch = rawImage.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/i);
    const cleanBase64 = rawImage
      .replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/i, '')
      .replace(/\s+/g, '');

    if (!cleanBase64 || jsonBody?.success === false) {
      const detail = extractCloudflareJsonErrorDetail(jsonBody);
      const cleanDetail = detail ? sanitizeErrorMessage(detail, '') : '';
      return {
        ok: false,
        status: 502,
        upstreamStatus: upstreamRes.status,
        error: cleanDetail
          ? `Cloudflare Workers AI JSON error (HTTP ${upstreamRes.status}): ${cleanDetail}`
          : `Cloudflare Workers AI returned an empty image payload (HTTP ${upstreamRes.status}).`,
      };
    }

    const probeBuf = Buffer.from(cleanBase64.slice(0, 32), 'base64');
    return {
      ok: true,
      imageBase64: cleanBase64,
      mimeType: detectImageMimeType(probeBuf, prefixMatch?.[1]),
      modelUsed: params.model,
      multiRefUsed: supportsMultiRef,
      img2imgUsed: useFormDataRefs,
    };
  }

  const arrBuf = await upstreamRes.arrayBuffer();
  const imgBuffer = Buffer.from(arrBuf);
  if (imgBuffer.length === 0) {
    return {
      ok: false,
      status: 502,
      upstreamStatus: upstreamRes.status,
      error: `Cloudflare Workers AI returned an empty binary image (HTTP ${upstreamRes.status}).`,
    };
  }

  // Defensive check: if Cloudflare returned JSON with an unexpected content-type header
  if (imgBuffer[0] === 0x7b /* '{' */) {
    try {
      const maybeJson = JSON.parse(imgBuffer.toString('utf8')) as {
        success?: boolean;
        result?: { image?: string };
      };
      if (typeof maybeJson?.result?.image === 'string' && maybeJson.result.image.trim()) {
        const rawImage = maybeJson.result.image;
        const prefixMatch = rawImage.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/i);
        const cleanBase64 = rawImage
          .replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/i, '')
          .replace(/\s+/g, '');
        if (cleanBase64 && maybeJson.success !== false) {
          return {
            ok: true,
            imageBase64: cleanBase64,
            mimeType: detectImageMimeType(
              Buffer.from(cleanBase64.slice(0, 32), 'base64'),
              prefixMatch?.[1]
            ),
            modelUsed: params.model,
            multiRefUsed: supportsMultiRef,
            img2imgUsed: useFormDataRefs,
          };
        }
      }
      const jsonErr = extractCloudflareJsonErrorDetail(maybeJson);
      if (jsonErr || maybeJson?.success === false) {
        return {
          ok: false,
          status: 502,
          upstreamStatus: upstreamRes.status,
          error: jsonErr
            ? `Cloudflare Workers AI error (HTTP ${upstreamRes.status}): ${sanitizeErrorMessage(jsonErr, '')}`
            : `Cloudflare Workers AI returned an unsuccessful JSON payload (HTTP ${upstreamRes.status}).`,
        };
      }
    } catch {
      // Not JSON; treat as binary image bytes
    }
  }

  return {
    ok: true,
    imageBase64: imgBuffer.toString('base64'),
    mimeType: detectImageMimeType(imgBuffer, contentType),
    modelUsed: params.model,
    multiRefUsed: supportsMultiRef,
    img2imgUsed: useFormDataRefs,
  };
}

async function runCloudflareImageGeneration(params: {
  accountId: string;
  apiToken: string;
  prompt: string;
  candidateModels: string[];
  steps?: number;
  seed?: number;
  referenceImages?: CloudflareReferenceImage[];
  nsfwFallbackPrompt?: string;
  signal: AbortSignal;
  fetchFn: typeof fetch;
}): Promise<{
  imageBase64: string;
  mimeType: string;
  modelUsed: string;
  multiRefUsed: boolean;
  img2imgUsed: boolean;
}> {
  const boundedPrompt = sanitizeStudioImagePrompt(params.prompt).slice(0, 2000);
  let lastStatus = 502;
  let lastError = 'Cloudflare Workers AI image generation failed.';

  const executeWithNsfwRetry = async (
    reqParams: Parameters<typeof attemptSingleCloudflareImageRequest>[0]
  ) => {
    let res = await attemptSingleCloudflareImageRequest(reqParams);
    if (!res.ok && !res.authFatal && isCloudflareNsfwError(res.error) && params.nsfwFallbackPrompt) {
      console.warn(
        '[CloudflareImage] Upstream flagged prompt as NSFW; retrying with clean studio-attire fallback prompt.'
      );
      const sanitizedFallback = sanitizeStudioImagePrompt(params.nsfwFallbackPrompt).slice(0, 2000);
      res = await attemptSingleCloudflareImageRequest({
        ...reqParams,
        prompt: sanitizedFallback,
      });
    }
    return res;
  };

  const CF_CASCADE_RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 400, 404]);

  for (let idx = 0; idx < params.candidateModels.length; idx += 1) {
    const candidateModel = params.candidateModels[idx];
    const hasNextModel = idx < params.candidateModels.length - 1;
    const isFourRefModel =
      candidateModel === CF_FLUX_2_DEV_MODEL || candidateModel === CF_FLUX_2_KLEIN_MODEL;
    const isSingleRefModel = candidateModel === CF_FLUX_2_KLEIN_4B_MODEL;
    const hasRefs = Array.isArray(params.referenceImages) && params.referenceImages.length > 0;

    if ((isFourRefModel || isSingleRefModel) && hasRefs) {
      // 1. Try multipart/form-data with input_image_0..3 (on FLUX.2 Dev / Klein 9B) or input_image_0 (on Klein 4B)
      const refAttempt = await executeWithNsfwRetry({
        accountId: params.accountId,
        apiToken: params.apiToken,
        model: candidateModel,
        prompt: boundedPrompt,
        steps: params.steps,
        referenceImages: params.referenceImages,
        signal: params.signal,
        fetchFn: params.fetchFn,
      });

      if (refAttempt.ok) {
        return {
          imageBase64: refAttempt.imageBase64,
          mimeType: refAttempt.mimeType,
          modelUsed: refAttempt.modelUsed,
          multiRefUsed: refAttempt.multiRefUsed,
          img2imgUsed: refAttempt.img2imgUsed,
        };
      }

      if (refAttempt.authFatal) {
        throw new CloudflareProxyError(refAttempt.error, 502);
      }

      lastStatus = refAttempt.status;
      lastError = refAttempt.error;

      // 2. If multipart/form-data was rejected with 400 on this model, try text-only JSON { prompt } cleanly on the same model
      if (refAttempt.upstreamStatus === 400) {
        const textFallbackAttempt = await executeWithNsfwRetry({
          accountId: params.accountId,
          apiToken: params.apiToken,
          model: candidateModel,
          prompt: boundedPrompt,
          steps: params.steps,
          signal: params.signal,
          fetchFn: params.fetchFn,
        });

        if (textFallbackAttempt.ok) {
          return {
            imageBase64: textFallbackAttempt.imageBase64,
            mimeType: textFallbackAttempt.mimeType,
            modelUsed: textFallbackAttempt.modelUsed,
            multiRefUsed: false,
            img2imgUsed: false,
          };
        }

        if (textFallbackAttempt.authFatal) {
          throw new CloudflareProxyError(textFallbackAttempt.error, 502);
        }

        lastStatus = textFallbackAttempt.status;
        lastError = textFallbackAttempt.error;

        if (!hasNextModel || !CF_CASCADE_RETRYABLE_STATUSES.has(textFallbackAttempt.upstreamStatus)) {
          break;
        }
        continue;
      }

      if (!hasNextModel || !CF_CASCADE_RETRYABLE_STATUSES.has(refAttempt.upstreamStatus)) {
        break;
      }
      continue;
    }

    // Standard text-to-image attempt (FLUX.1 Schnell { prompt, steps: 4 }, or FLUX.2 without reference images)
    const attempt = await executeWithNsfwRetry({
      accountId: params.accountId,
      apiToken: params.apiToken,
      model: candidateModel,
      prompt: boundedPrompt,
      steps: params.steps,
      signal: params.signal,
      fetchFn: params.fetchFn,
    });

    if (attempt.ok) {
      return {
        imageBase64: attempt.imageBase64,
        mimeType: attempt.mimeType,
        modelUsed: attempt.modelUsed,
        multiRefUsed: false,
        img2imgUsed: false,
      };
    }

    if (attempt.authFatal) {
      throw new CloudflareProxyError(attempt.error, 502);
    }

    lastStatus = attempt.status;
    lastError = attempt.error;

    if (!hasNextModel || !CF_CASCADE_RETRYABLE_STATUSES.has(attempt.upstreamStatus)) {
      break;
    }
  }

  throw new CloudflareProxyError(lastError, lastStatus);
}

app.post('/api/ai/anchors/analyze', aiRateLimit, async (req, res) => {
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }

    const body = (req.body || {}) as {
      soulId?: unknown;
      soulName?: unknown;
      name?: unknown;
      appearance?: unknown;
      bio?: unknown;
      tagline?: unknown;
      traits?: unknown;
      visualSeed?: unknown;
      anchors?: unknown;
      portrait?: unknown;
    };

    const soulId = typeof body.soulId === 'string' ? body.soulId.trim() : '';
    const soulName =
      (typeof body.soulName === 'string' && body.soulName.trim()) ||
      (typeof body.name === 'string' && body.name.trim()) ||
      '';
    const appearance = typeof body.appearance === 'string' ? body.appearance.trim() : '';
    const bio = typeof body.bio === 'string' ? body.bio.trim() : '';
    const tagline = typeof body.tagline === 'string' ? body.tagline.trim() : '';
    const traits = Array.isArray(body.traits)
      ? body.traits
          .map((t) => (typeof t === 'string' ? t : (t as { label?: string })?.label || '').trim())
          .filter(Boolean)
      : [];

    const hasAiAuth = Boolean(process.env.GEMINI_API_KEY) || hasInjectedAi;
    if (!hasAiAuth && !appearance && !bio) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
      });
      return;
    }

    const rawAnchors =
      body.anchors && typeof body.anchors === 'object' && !Array.isArray(body.anchors)
        ? (body.anchors as Record<string, unknown>)
        : {};

    const resolvedImages: Array<{ label: string; image: ResolvedInlineImage }> = [];
    for (const angle of ANCHOR_ANGLES) {
      const candidate = rawAnchors[angle];
      if (!candidate) continue;
      const resolved = await resolveInlineImageInput(candidate, activeFetch);
      resolvedImages.push({ label: angle, image: resolved });
    }

    if (resolvedImages.length === 0 && body.portrait) {
      const resolved = await resolveInlineImageInput(body.portrait, activeFetch);
      resolvedImages.push({ label: 'portrait', image: resolved });
    }

    const hasTextContext = Boolean(appearance || bio || soulName || tagline || traits.length > 0);

    if (resolvedImages.length === 0 && !hasTextContext) {
      res.status(400).json({
        error:
          'Provide 1 to 4 anchor images, reference portrait, or character physical appearance/bio to synthesize visual identity.',
      });
      return;
    }

    let visualAnchorSpec = '';
    let modelUsed = 'appearance-fallback';
    let fallbackUsed = false;

    if (hasAiAuth) {
      try {
        const visionResult = await synthesizeVisualAnchorSpec({
          aiClient: activeAi,
          images: resolvedImages,
          soulName,
          appearance,
          bio,
          tagline,
          traits,
          cachedModel: cachedWorkingAnchorVisionModel,
          onModelSuccess: (model) => {
            cachedWorkingAnchorVisionModel = model;
          },
          onModelFailure: (model) => {
            if (cachedWorkingAnchorVisionModel === model) {
              cachedWorkingAnchorVisionModel = null;
            }
          },
        });
        visualAnchorSpec = visionResult.visualAnchorSpec;
        modelUsed = visionResult.modelUsed;
      } catch (visionErr) {
        if (!appearance && !bio) {
          throw visionErr;
        }
        console.warn(
          '[AnchorsAnalyze] Upstream Vision models failed; synthesizing spec from appearance/bio text:',
          visionErr instanceof Error ? visionErr.message : visionErr
        );
        visualAnchorSpec = buildLocalVisualAnchorSpecFromText({
          soulName,
          appearance,
          bio,
          tagline,
          traits,
        });
        modelUsed = 'appearance-fallback';
        fallbackUsed = true;
      }
    } else {
      visualAnchorSpec = buildLocalVisualAnchorSpecFromText({
        soulName,
        appearance,
        bio,
        tagline,
        traits,
      });
      fallbackUsed = true;
    }

    const visualSeed =
      normalizeVisualSeed(body.visualSeed) ??
      deriveDeterministicVisualSeed(soulId || soulName || visualAnchorSpec);

    const externalTurnaroundPrompt = buildExternalTurnaroundPrompt({
      soulName,
      appearance: appearance || bio,
      visualAnchorSpec,
      traits,
    });

    res.json({
      visualAnchorSpec,
      externalTurnaroundPrompt,
      visualSeed,
      analyzedAngles: resolvedImages.map((item) => item.label),
      modelUsed,
      ...(fallbackUsed ? { fallbackUsed: true } : {}),
    });
  } catch (err) {
    if (err instanceof AnchorInputError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const apiErr = formatAnchorVisionUpstreamError(
      err,
      Boolean(process.env.GEMINI_API_KEY) || hasInjectedAi
    );
    res.status(apiErr.status).json({ error: apiErr.message });
  }
});

// Zero-Cost Cloudflare Workers AI Image Generation Proxy (with Mandatory 4-Angle Visual Anchor System)
app.post('/api/ai/image', aiRateLimit, async (req, res) => {
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }

    const accountId = (
      options?.cloudflareConfig?.accountId ??
      process.env.CF_ACCOUNT_ID?.trim() ??
      ''
    ).trim();
    const apiToken = (
      options?.cloudflareConfig?.apiToken ??
      process.env.CF_API_TOKEN?.trim() ??
      ''
    ).trim();

    if (!accountId || !apiToken) {
      res.status(503).json({
        error:
          'Cloudflare Workers AI image generation is not configured. Set CF_ACCOUNT_ID and CF_API_TOKEN on the server to enable free portrait generation.',
      });
      return;
    }

    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(accountId)) {
      res.status(500).json({
        error: 'Cloudflare Workers AI account identifier format is invalid.',
      });
      return;
    }

    const body = (req.body || {}) as {
      mode?: unknown;
      prompt?: unknown;
      model?: unknown;
      steps?: unknown;
      soulId?: unknown;
      soulName?: unknown;
      appearance?: unknown;
      tagline?: unknown;
      traits?: unknown;
      anchorConfig?: unknown;
      anchors?: unknown;
      visualAnchorSpec?: unknown;
      visualSeed?: unknown;
      anchorLocked?: unknown;
      angles?: unknown;
      portraitImage?: unknown;
      useFrontAnchorImg2Img?: unknown;
    };

    const rawMode = typeof body.mode === 'string' ? body.mode.trim() : 'scene';
    if (
      rawMode !== 'scene' &&
      rawMode !== 'chat_photo' &&
      rawMode !== 'profile_and_anchors' &&
      rawMode !== 'complete_anchors'
    ) {
      res.status(400).json({
        error: 'Invalid image generation mode. Expected scene, chat_photo, profile_and_anchors, or complete_anchors.',
      });
      return;
    }

    const soulId = typeof body.soulId === 'string' ? body.soulId.trim() : '';
    const soulName = typeof body.soulName === 'string' ? body.soulName.trim() : '';
    const appearance = typeof body.appearance === 'string' ? body.appearance.trim() : '';
    const tagline = typeof body.tagline === 'string' ? body.tagline.trim() : '';
    const traits = Array.isArray(body.traits)
      ? body.traits.map((t) => (typeof t === 'string' ? t : (t as { label?: string })?.label || '').trim()).filter(Boolean)
      : [];

    const parsedSteps = Number(body.steps);
    const steps =
      Number.isFinite(parsedSteps) && parsedSteps >= 1
        ? Math.min(8, Math.max(1, Math.round(parsedSteps)))
        : 4;

    let candidateModels: string[] = [...CF_IMAGE_MODEL_CASCADE];
    if (body.model !== undefined && body.model !== null && String(body.model).trim() !== '') {
      const requestedModel = String(body.model).trim();
      const startIdx = CF_IMAGE_MODEL_CASCADE.indexOf(
        requestedModel as (typeof CF_IMAGE_MODEL_CASCADE)[number]
      );
      if (startIdx < 0 || !ALLOWED_CF_IMAGE_MODELS.has(requestedModel)) {
        res.status(400).json({
          error:
            'Unsupported Cloudflare image generation model. Supported models are FLUX.2 Dev, FLUX.2 Klein 9B, FLUX.2 Klein 4B, and FLUX.1 Schnell.',
        });
        return;
      }
      candidateModels = CF_IMAGE_MODEL_CASCADE.slice(startIdx);
    }

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    // Flow A: Generate Primary Profile + Canonical Spec + All 4 Torso-Up Anchors with Shared Deterministic Seed
    if (rawMode === 'profile_and_anchors') {
      if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
        });
        return;
      }

      const rawPrompt = typeof body.prompt === 'string' ? body.prompt.replace(/\s+/g, ' ').trim() : '';
      const baseProfilePrompt = sanitizeStudioImagePrompt(
        rawPrompt ||
        [
          appearance,
          soulName ? `Portrait of ${soulName}` : '',
          tagline,
          traits.length > 0 ? `expression feels ${traits.slice(0, 4).join(', ')}` : '',
          'editorial head-and-shoulders portrait photography, soft natural ambient studio lighting, crisp facial details, neutral clean backdrop',
        ]
          .filter(Boolean)
          .join(', ')
      );

      if (!baseProfilePrompt) {
        res.status(400).json({
          error: 'Provide appearance details or a prompt to generate the Soul profile and anchors.',
        });
        return;
      }

      const visualSeed =
        normalizeVisualSeed(body.visualSeed) ??
        deriveDeterministicVisualSeed(soulId || soulName || baseProfilePrompt);

      const nsfwFallbackPrompt = buildCleanStudioAttireFallbackPrompt({
        soulName,
        appearance: appearance || baseProfilePrompt,
      });

      const profileImg = await runCloudflareImageGeneration({
        accountId,
        apiToken,
        prompt: baseProfilePrompt,
        candidateModels,
        steps,
        seed: visualSeed,
        nsfwFallbackPrompt,
        signal: ac.signal,
        fetchFn: activeFetch,
      });

      let visualAnchorSpec = '';
      try {
        const visionSpecRes = await synthesizeVisualAnchorSpec({
          aiClient: activeAi,
          images: [
            {
              label: 'generated_profile',
              image: {
                mimeType: profileImg.mimeType,
                data: profileImg.imageBase64,
              },
            },
          ],
          soulName,
          appearance,
          tagline,
          traits,
          cachedModel: cachedWorkingAnchorVisionModel,
          onModelSuccess: (model) => {
            cachedWorkingAnchorVisionModel = model;
          },
          onModelFailure: (model) => {
            if (cachedWorkingAnchorVisionModel === model) {
              cachedWorkingAnchorVisionModel = null;
            }
          },
        });
        visualAnchorSpec = visionSpecRes.visualAnchorSpec;
      } catch (visionErr) {
        if (!appearance && !rawPrompt) {
          throw visionErr;
        }
        visualAnchorSpec = buildLocalVisualAnchorSpecFromText({
          soulName,
          appearance: appearance || rawPrompt,
          tagline,
          traits,
        });
      }

      const profileBuf = Buffer.from(profileImg.imageBase64, 'base64');
      const profileRefImages: CloudflareReferenceImage[] = [
        { buffer: profileBuf, mimeType: profileImg.mimeType },
      ];

      const anchorEntries = await Promise.all(
        ANCHOR_ANGLES.map(async (angle) => {
          const anglePrompt = sanitizeStudioImagePrompt(
            buildAnchorFramingPrompt(visualAnchorSpec, angle, appearance)
          );
          const generated = await runCloudflareImageGeneration({
            accountId,
            apiToken,
            prompt: anglePrompt,
            candidateModels,
            steps,
            seed: visualSeed,
            referenceImages: profileRefImages,
            nsfwFallbackPrompt,
            signal: ac.signal,
            fetchFn: activeFetch,
          });
          return [
            angle,
            {
              imageBase64: generated.imageBase64,
              mimeType: generated.mimeType,
              modelUsed: generated.modelUsed,
            },
          ] as const;
        })
      );

      const anchorsMap = Object.fromEntries(anchorEntries) as Record<
        AnchorAngle,
        { imageBase64: string; mimeType: string; modelUsed: string }
      >;

      res.json({
        mode: 'profile_and_anchors',
        imageBase64: profileImg.imageBase64,
        mimeType: profileImg.mimeType,
        profile: {
          imageBase64: profileImg.imageBase64,
          mimeType: profileImg.mimeType,
        },
        anchors: anchorsMap,
        visualAnchorSpec,
        externalTurnaroundPrompt: buildExternalTurnaroundPrompt({
          soulName,
          appearance,
          visualAnchorSpec,
          traits,
        }),
        visualSeed,
        modelUsed: profileImg.modelUsed,
      });
      return;
    }

    // Flow B: Complete missing torso-up angles from an uploaded custom portrait & visualAnchorSpec
    if (rawMode === 'complete_anchors') {
      let resolvedSpec =
        typeof body.visualAnchorSpec === 'string' ? body.visualAnchorSpec.trim() : '';

      let refImage: ResolvedInlineImage | null = null;
      if (body.portraitImage) {
        try {
          refImage = await resolveInlineImageInput(body.portraitImage, activeFetch);
        } catch (imgErr) {
          if (!resolvedSpec) {
            throw imgErr;
          }
          console.warn(
            '[CompleteAnchors] Optional portraitImage could not be resolved; continuing with visualAnchorSpec:',
            imgErr instanceof Error ? imgErr.message : imgErr
          );
        }
      }

      if (!resolvedSpec) {
        if (!refImage) {
          res.status(400).json({
            error: 'Provide either visualAnchorSpec or a reference portrait image to generate anchors.',
          });
          return;
        }
        const hasAiAuthForComplete = Boolean(process.env.GEMINI_API_KEY) || hasInjectedAi;
        if (!hasAiAuthForComplete && !appearance) {
          res.status(500).json({
            error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
          });
          return;
        }
        if (hasAiAuthForComplete) {
          try {
            const analyzedSpec = await synthesizeVisualAnchorSpec({
              aiClient: activeAi,
              images: [{ label: 'uploaded_portrait', image: refImage }],
              soulName,
              appearance,
              tagline,
              traits,
              cachedModel: cachedWorkingAnchorVisionModel,
              onModelSuccess: (model) => {
                cachedWorkingAnchorVisionModel = model;
              },
              onModelFailure: (model) => {
                if (cachedWorkingAnchorVisionModel === model) {
                  cachedWorkingAnchorVisionModel = null;
                }
              },
            });
            resolvedSpec = analyzedSpec.visualAnchorSpec;
          } catch (visionErr) {
            if (!appearance) {
              throw visionErr;
            }
            resolvedSpec = buildLocalVisualAnchorSpecFromText({
              soulName,
              appearance,
              tagline,
              traits,
            });
          }
        } else {
          resolvedSpec = buildLocalVisualAnchorSpecFromText({
            soulName,
            appearance,
            tagline,
            traits,
          });
        }
      }

      const rawExistingAnchors =
        body.anchors && typeof body.anchors === 'object' && !Array.isArray(body.anchors)
          ? (body.anchors as Record<string, unknown>)
          : {};

      const requestedAngles: AnchorAngle[] = Array.isArray(body.angles)
        ? body.angles.filter(
            (a): a is AnchorAngle =>
              typeof a === 'string' && (ANCHOR_ANGLES as readonly string[]).includes(a)
          )
        : ANCHOR_ANGLES.filter(
            (angle) => typeof rawExistingAnchors[angle] !== 'string' || !rawExistingAnchors[angle]
          );

      const targetAngles = requestedAngles.length > 0 ? requestedAngles : [...ANCHOR_ANGLES];
      const visualSeed =
        normalizeVisualSeed(body.visualSeed) ??
        deriveDeterministicVisualSeed(soulId || soulName || resolvedSpec);

      const completeModels = candidateModels;

      let referenceImages: CloudflareReferenceImage[] = [];
      if (refImage) {
        referenceImages = [
          {
            buffer: Buffer.from(refImage.data, 'base64'),
            mimeType: refImage.mimeType,
          },
        ];
      }

      const nsfwFallbackPrompt = buildCleanStudioAttireFallbackPrompt({
        soulName,
        lockedSpec: resolvedSpec,
        appearance,
      });

      const generatedEntries = await Promise.all(
        targetAngles.map(async (angle) => {
          const anglePrompt = sanitizeStudioImagePrompt(
            buildAnchorFramingPrompt(resolvedSpec, angle, appearance)
          );
          const generated = await runCloudflareImageGeneration({
            accountId,
            apiToken,
            prompt: anglePrompt,
            candidateModels: completeModels,
            steps,
            seed: visualSeed,
            referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
            nsfwFallbackPrompt,
            signal: ac.signal,
            fetchFn: activeFetch,
          });
          return [
            angle,
            {
              imageBase64: generated.imageBase64,
              mimeType: generated.mimeType,
              modelUsed: generated.modelUsed,
            },
          ] as const;
        })
      );

      const generatedAnchors = Object.fromEntries(generatedEntries) as Partial<
        Record<AnchorAngle, { imageBase64: string; mimeType: string; modelUsed: string }>
      >;

      res.json({
        mode: 'complete_anchors',
        anchors: generatedAnchors,
        visualAnchorSpec: resolvedSpec,
        externalTurnaroundPrompt: buildExternalTurnaroundPrompt({
          soulName,
          appearance,
          visualAnchorSpec: resolvedSpec,
          traits,
        }),
        visualSeed,
        modelUsed: generatedEntries[0]?.[1]?.modelUsed || candidateModels[0],
      });
      return;
    }

    // Standard Scene / Selfie / Portrait Mode: Strictly enforce Mandatory 4-Angle Visual Anchor Lock
    const rawAnchorSource =
      body.anchorConfig && typeof body.anchorConfig === 'object' && !Array.isArray(body.anchorConfig)
        ? (body.anchorConfig as Record<string, unknown>)
        : {
            ...(body.anchors !== undefined ? { anchors: body.anchors } : {}),
            ...(body.visualAnchorSpec !== undefined ? { visualAnchorSpec: body.visualAnchorSpec } : {}),
            ...(body.visualSeed !== undefined ? { visualSeed: body.visualSeed } : {}),
            ...(body.anchorLocked !== undefined ? { anchorLocked: body.anchorLocked } : {}),
          };

    let resolvedAnchorCfg: Pick<
      AvatarConfig,
      'anchors' | 'visualAnchorSpec' | 'visualSeed' | 'anchorLocked'
    > = extractVisualAnchorFields(rawAnchorSource);

    // Fallback: look up persisted Soul avatarConfig in Supabase if body did not include anchors
    const hasExplicitAnchorPayload =
      body.anchorConfig !== undefined ||
      body.anchors !== undefined ||
      body.anchorLocked !== undefined;

    if (
      !hasExplicitAnchorPayload &&
      !isVisualAnchorComplete(resolvedAnchorCfg) &&
      soulId &&
      typeof res.locals.verifiedUserId === 'string' &&
      res.locals.verifiedUserId
    ) {
      const supabaseAdmin = getSupabaseAdminClient();
      if (supabaseAdmin) {
        const { data: soulRow } = await supabaseAdmin
          .from('souls')
          .select('data')
          .eq('user_id', res.locals.verifiedUserId)
          .eq('id', soulId)
          .maybeSingle();
        const storedAvatar =
          soulRow?.data && typeof soulRow.data === 'object'
            ? (soulRow.data as { avatarConfig?: Record<string, unknown> }).avatarConfig
            : undefined;
        if (storedAvatar && typeof storedAvatar === 'object') {
          resolvedAnchorCfg = extractVisualAnchorFields(storedAvatar);
        }
      }
    }

    if (!isVisualAnchorComplete(resolvedAnchorCfg)) {
      res.status(400).json({ error: ANCHOR_LOCK_REQUIRED_ERROR });
      return;
    }

    const cleanPrompt =
      typeof body.prompt === 'string' ? body.prompt.replace(/\s+/g, ' ').trim() : '';
    if (!cleanPrompt) {
      res.status(400).json({ error: 'Visual prompt is required for portrait generation.' });
      return;
    }

    const lockedSpec = resolvedAnchorCfg.visualAnchorSpec!;
    const visualSeed =
      normalizeVisualSeed(resolvedAnchorCfg.visualSeed) ??
      deriveDeterministicVisualSeed(soulId || soulName || lockedSpec);
    const enforcedPrompt = sanitizeStudioImagePrompt(
      buildEnforcedScenePrompt(cleanPrompt, lockedSpec)
    );

    const nsfwFallbackPrompt = buildCleanStudioAttireFallbackPrompt({
      soulName,
      lockedSpec,
      appearance,
    });

    const referenceImages: CloudflareReferenceImage[] = [];
    // Condition generation using Front (and side) studio anchors if conditioning is active
    const isConditioningActive =
      body.useFrontAnchorImg2Img === true ||
      (body.useFrontAnchorImg2Img !== false && Boolean(resolvedAnchorCfg.anchors?.front));

    if (isConditioningActive) {
      const candidatesToResolve = [
        resolvedAnchorCfg.anchors?.front ||
          (typeof body.portraitImage === 'string' ? body.portraitImage : undefined),
        resolvedAnchorCfg.anchors?.left,
        resolvedAnchorCfg.anchors?.right,
        resolvedAnchorCfg.anchors?.back,
      ].filter((u): u is string => typeof u === 'string' && Boolean(u.trim()));

      const resolvedRefs = await Promise.all(
        candidatesToResolve.map(async (refUrl) => {
          try {
            const resolved = await resolveInlineImageInput(refUrl, activeFetch);
            return {
              buffer: Buffer.from(resolved.data, 'base64'),
              mimeType: resolved.mimeType,
            } satisfies CloudflareReferenceImage;
          } catch {
            return null;
          }
        })
      );
      for (const ref of resolvedRefs) {
        if (ref) referenceImages.push(ref);
      }
    }

    const generated = await runCloudflareImageGeneration({
      accountId,
      apiToken,
      prompt: enforcedPrompt,
      candidateModels,
      steps,
      seed: visualSeed,
      referenceImages: referenceImages.length > 0 ? referenceImages : undefined,
      nsfwFallbackPrompt,
      signal: ac.signal,
      fetchFn: activeFetch,
    });

    res.json({
      mode: rawMode,
      imageBase64: generated.imageBase64,
      mimeType: generated.mimeType,
      modelUsed: generated.modelUsed,
      visualSeed,
      appliedAnchorSpec: lockedSpec,
      img2imgUsed: generated.img2imgUsed || generated.multiRefUsed,
      multiRefUsed: generated.multiRefUsed,
    });
  } catch (err) {
    if (err instanceof AnchorInputError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof CloudflareProxyError) {
      if (!res.writableEnded) {
        res.status(err.status).json({ error: err.message });
      }
      return;
    }
    if (err instanceof AnchorVisionUpstreamError || isFatalAuthError(err)) {
      const apiErr = formatAnchorVisionUpstreamError(
        err,
        Boolean(process.env.GEMINI_API_KEY) || hasInjectedAi
      );
      if (!res.writableEnded) {
        res.status(apiErr.status).json({ error: apiErr.message });
      }
      return;
    }
    if (isAbortError(err)) {
      if (!res.writableEnded) res.status(499).json({ error: 'Request aborted.' });
      return;
    }
    res.status(502).json({
      error: sanitizeErrorMessage(err, 'Cloudflare Workers AI image generation failed.'),
    });
  }
});

// 8. Real-time Voice Audition Preview (locked voice with gemini-3.8-flash-lite-tts -> gemini-3.8-flash-tts on v1beta)
app.post('/api/voice-preview', aiRateLimit, async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY && !hasInjectedTtsAi) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
      });
      return;
    }

    const { voiceName, text, vocalDelivery, voiceStyle } = req.body as {
      voiceName?: string;
      text?: string;
      vocalDelivery?: string;
      voiceStyle?: string;
    };

    const chosenVoice = normalizeCoreVoice(voiceName);
    const spokenText = (
      (text && text.trim()) ||
      getVoiceMeta(chosenVoice).sampleLine
    ).slice(0, 400);
    const combinedStyle = buildTtsStylePrompt({ vocalDelivery, voiceStyle });

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    const synthResult = await executeLockedVoiceTtsWithFallback(
      {
        voiceName: chosenVoice,
        speechStyle: combinedStyle || 'Warm, natural, expressive voice',
        spokenText,
      },
      async ({ model, voiceName: lockedVoice, speechStyle, spokenText: promptText }) => {
        const timeoutSignal = AbortSignal.timeout(25000);
        const requestSignal = AbortSignal.any
          ? AbortSignal.any([ac.signal, timeoutSignal])
          : timeoutSignal;

        return activeTtsAi.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: buildTtsPromptParts(
                model,
                promptText,
                speechStyle || 'Warm, natural, expressive voice'
              ),
            },
          ],
          config: {
            abortSignal: requestSignal,
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: lockedVoice },
              },
            },
          },
        });
      },
      (resp) => Boolean(resp?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data),
      { signal: ac.signal }
    );

    const base64Audio = synthResult.response?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!base64Audio) {
      res.status(502).json({ error: 'No audio data was generated by Gemini TTS.' });
      return;
    }

    const { buffer: wavBuffer, rawPcmBase64 } = ensureWavBuffer(base64Audio, 24000);
    const pcmBytes = Math.max(0, wavBuffer.length - 44);
    const durationSec = Math.round((pcmBytes / (24000 * 2)) * 10) / 10;
    res.json({
      audioBase64: wavBuffer.toString('base64'),
      rawPcmBase64,
      mimeType: 'audio/wav',
      sampleRate: 24000,
      durationSec,
      voiceName: synthResult.voiceName,
      modelUsed: synthResult.modelUsed,
    });
  } catch (err) {
    if (isAbortError(err)) {
      if (!res.writableEnded) res.status(499).json({ error: 'Request aborted.' });
      return;
    }
    const upstreamErr = formatTtsUpstreamError(
      err,
      Boolean(process.env.GEMINI_API_KEY) || hasInjectedTtsAi
    );
    res.status(upstreamErr.status).json({ error: upstreamErr.message });
  }
});

// 9. Voice Cloning Profile Analyzer
app.post('/api/voice-clone-analyze', aiRateLimit, async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
      return;
    }
    const { audioBase64, mimeType, sampleNotes } = req.body as {
      audioBase64?: string;
      mimeType?: string;
      sampleNotes?: string;
    };
    const audioCheck = validateAudioBase64Payload(mimeType || 'audio/webm', audioBase64);
    if (!audioCheck.valid) {
      res.status(400).json({ error: audioCheck.error });
      return;
    }

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    const transcriptRes = await transcribeWithFallback(
      activeAi,
      {
        parts: [
          { inlineData: { mimeType: mimeType || 'audio/webm', data: audioBase64 } },
          { text: 'Transcribe this voice sample accurately.' },
        ],
      },
      ac.signal
    );

    const profileRes = await generateBackgroundWithFallback(
      activeAi,
      {
        contents: `Based on this uploaded voice sample transcript ("${(extractResponseText(transcriptRes) || '').trim()}") and user description ("${sampleNotes || 'natural voice sample'}"), recommend the closest base preset voiceName from ${JSON.stringify(Array.from(VALID_VOICES))}, a concise voiceStyle description, and a clonedVoiceProfile timbre/cadence instruction for TTS synthesis.`,
        jsonSchemaHint: '{"voiceName": string, "voiceStyle": string, "clonedVoiceProfile": string, "transcript": string}',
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
      },
      {
        route: '/api/voice-clone-analyze',
        signal: ac.signal,
      }
    );

    const parsed =
      parseStructuredJsonObject(profileRes) ||
      parseLooseJsonObject(extractResponseText(profileRes) || '{}');
    parsed.voiceName = normalizeCoreVoice(
      typeof parsed.voiceName === 'string' ? parsed.voiceName : undefined
    );
    res.json(parsed);
  } catch (err) {
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Voice clone analysis failed';
    console.error(`[API Error] /api/voice-clone-analyze failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

// 10. Audio Transcription
app.post('/api/transcribe', aiRateLimit, async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
      });
      return;
    }

    const { audioBase64, mimeType } = req.body as { audioBase64?: string; mimeType?: string };
    const audioCheck = validateAudioBase64Payload(mimeType || 'audio/webm', audioBase64);
    if (!audioCheck.valid) {
      res.status(400).json({ error: audioCheck.error });
      return;
    }

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    const response = await transcribeWithFallback(
      activeAi,
      {
        parts: [
          {
            inlineData: {
              mimeType: mimeType || 'audio/webm',
              data: audioBase64,
            },
          },
          { text: 'Transcribe this voice message accurately with natural punctuation.' },
        ],
      },
      ac.signal
    );

    res.json({ text: (extractResponseText(response) || '').trim() });
  } catch (err) {
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Audio transcription failed';
    console.error(`[API Error] /api/transcribe failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

// 11. Guided Soul Studio Architect
app.post('/api/soul/assist', aiRateLimit, async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
      });
      return;
    }

    const { mode, concept, soulName, userName } = req.body as {
      mode: 'architect' | 'proactive';
      concept?: string;
      soulName?: string;
      userName?: string;
    };

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    if (mode === 'proactive') {
      const response = await generateGeminiWithFallback(
        activeAi,
        {
          contents: concept || 'Write a warm, grounded WhatsApp check-in text.',
          config: {
            systemInstruction: `You are ${soulName || 'a close friend'} sending a spontaneous WhatsApp text to ${userName || 'the user'}. Keep it 1-2 sentences, conversational, and ZERO asterisks or roleplay.`,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          },
        },
        {
          route: '/api/soul/assist',
          signal: ac.signal,
        }
      );
      res.json({ message: (response.text || '').trim() });
      return;
    }

    if (!concept || !concept.trim()) {
      res.status(400).json({ error: 'Enter a short concept or archetype to generate Soul details.' });
      return;
    }

    const response = await generateGeminiWithFallback(
      activeAi,
      {
        contents: `Design a grounded AI texting companion ("Soul") from this concept: "${concept.trim()}".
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
      },
      {
        route: '/api/soul/assist',
        signal: ac.signal,
      }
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
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Soul assist failed';
    console.error(`[API Error] /api/soul/assist failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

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

async function generateStructuredSoulWithRetry(
  contents: string,
  signal: AbortSignal,
  route = '/api/soul/forge',
  aiClient: { models: GoogleGenAI['models'] } = ai
): Promise<Record<string, unknown>> {
  const parseSoulOrThrow = (
    response: Awaited<ReturnType<typeof ai.models.generateContent>>,
    model: string
  ): Record<string, unknown> => {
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
    const primaryRes = await aiClient.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents,
      config: {
        abortSignal: signal,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: FULL_SOUL_RESPONSE_SCHEMA,
      },
    });
    return parseSoulOrThrow(primaryRes, 'gemini-4-hydrogen');
  } catch (primaryErr) {
    if (isAbortError(primaryErr) || signal.aborted || isAuthError(primaryErr)) {
      throw primaryErr;
    }

    try {
      const fallbackWithSchema = await generateGeminiWithFallback(
        aiClient,
        {
          contents,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            responseMimeType: 'application/json',
            responseSchema: FULL_SOUL_RESPONSE_SCHEMA,
          },
        },
        { route, signal }
      );
      return parseSoulOrThrow(fallbackWithSchema, fallbackWithSchema.modelUsed);
    } catch (fallbackErr) {
      if (isAbortError(fallbackErr) || signal.aborted || isAuthError(fallbackErr)) {
        throw fallbackErr;
      }
      const fallbackRawJson = await generateGeminiWithFallback(
        aiClient,
        {
          contents: `${contents}\n\nReturn a single valid JSON object containing all requested Soul fields (including "name", "tagline", "backstory", "greeting", "exampleMessage", "systemPromptOverride", "voiceName", "traits", "interests", "psychology", "cadence", "avatarConfig", "proactive", and "mindMap").`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            responseMimeType: 'application/json',
          },
        },
        { route, signal }
      );
      return parseSoulOrThrow(fallbackRawJson, fallbackRawJson.modelUsed);
    }
  }
}

// 11b. Mode 2: Prompt-to-Soul Forge
app.post('/api/soul/forge', aiRateLimit, async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
      });
      return;
    }

    const { concept, realismDepth, userDynamic, autoSeedMindMap } = req.body as {
      concept?: string;
      realismDepth?: 'grounded' | 'heightened';
      userDynamic?: string;
      autoSeedMindMap?: boolean;
    };

    if (!concept || !concept.trim()) {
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
${concept.trim()}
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

    const soulPayload = await generateStructuredSoulWithRetry(promptText, ac.signal, '/api/soul/forge', activeAi);
    res.json(soulPayload);
  } catch (err) {
    if (isAbortError(err)) {
      if (!res.writableEnded) res.end();
      return;
    }
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Soul forge failed';
    console.error(`[API Error] /api/soul/forge failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

// 11c. Mode 3: Deep Holistic Guided Tour Synthesis
app.post('/api/soul/synthesize', aiRateLimit, async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
      });
      return;
    }

    const { groupedAnswers, totalAnswered, totalQuestions } = req.body as {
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
      .join('\n\n');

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

    const soulPayload = await generateStructuredSoulWithRetry(promptText, ac.signal, '/api/soul/synthesize', activeAi);
    res.json(soulPayload);
  } catch (err) {
    if (isAbortError(err)) {
      if (!res.writableEnded) res.end();
      return;
    }
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Soul synthesis failed';
    console.error(`[API Error] /api/soul/synthesize failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

// 11d. Mode 3: Per-question AI Suggest based on prior answers
app.post('/api/soul/tour-suggest', aiRateLimit, async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.status(500).json({
        error: 'GEMINI_API_KEY is missing. Please configure it in Settings > Secrets.',
      });
      return;
    }

    const { categoryTitle, questionTitle, questionPrompt, priorAnswers } = req.body as {
      categoryTitle?: string;
      questionTitle?: string;
      questionPrompt?: string;
      priorAnswers?: Array<{ title: string; answer: string }>;
    };

    if (!questionPrompt?.trim()) {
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

    const response = await generateBackgroundWithFallback(
      activeAi,
      {
        contents: `Help the user draft one rich, human-grounded answer (2-4 crisp sentences, zero cliché) for this Soul interview question, staying consistent with everything they already wrote.

Category: ${categoryTitle || 'Character Psychology'}
Question: ${questionTitle || ''} — ${questionPrompt}

What the user already wrote about this person:
${priorBlock}`,
        jsonSchemaHint: '{"suggestion": string}',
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
      },
      {
        route: '/api/soul/tour-suggest',
        signal: ac.signal,
      }
    );

    const parsed = (parseStructuredJsonObject(response) ||
      parseLooseJsonObject(extractResponseText(response) || '{}')) as { suggestion?: string };
    res.json({ suggestion: (parsed.suggestion || '').trim() });
  } catch (err) {
    if (isAbortError(err)) {
      if (!res.writableEnded) res.end();
      return;
    }
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Tour suggestion failed';
    console.error(`[API Error] /api/soul/tour-suggest failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

// 12. Autonomous Group Chat Orchestrator (respecting client-side 3-turn cap candidates)
app.post('/api/group/orchestrate', aiRateLimit, async (req, res) => {
  try {
    const { roomTitle, roomDirective, candidates, recentTranscript } = req.body as {
      roomTitle?: string;
      roomDirective?: string;
      candidates: Array<{ id: string; name: string; tagline: string; turnsSinceUser?: number }>;
      recentTranscript: string;
    };

    if (!Array.isArray(candidates) || candidates.length === 0) {
      res.json({ speakerIds: [] });
      return;
    }

    if (!process.env.GEMINI_API_KEY && !hasInjectedAi) {
      res.json({ speakerIds: [candidates[0].id] });
      return;
    }

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });

    const response = await generateBackgroundWithFallback(
      activeAi,
      {
        contents: `In the group text chat "${roomTitle || 'Group Chat'}" (${roomDirective || 'Casual conversation'}), pick 1 or 2 eligible Souls who would naturally jump in right now based on the latest messages. Only return IDs from the candidate list.
Eligible candidates (all under the 3-turn autonomous limit):
${candidates.map((c) => `- id: "${c.id}", name: "${c.name}", vibe: "${c.tagline}", recentTurns: ${c.turnsSinceUser ?? 0}`).join('\n')}

Recent messages:
${recentTranscript}`,
        jsonSchemaHint: '{"speakerIds": string[]}',
        config: {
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
      },
      {
        route: '/api/group/orchestrate',
        signal: ac.signal,
      }
    );

    const parsed = (parseStructuredJsonObject(response) ||
      parseLooseJsonObject(extractResponseText(response) || '{}')) as { speakerIds?: string[] };
    const validIds = new Set(candidates.map((c) => c.id));
    const filtered = (parsed.speakerIds || []).filter((id) => validIds.has(id)).slice(0, 2);
    res.json({ speakerIds: filtered.length > 0 ? filtered : [candidates[0].id] });
  } catch (err) {
    if (isAbortError(err)) {
      if (!res.writableEnded) res.end();
      return;
    }
    const status = (err as { status?: number }).status || formatApiError(err).status || 502;
    const message = err instanceof Error ? err.message : formatApiError(err).message || 'Group orchestration failed';
    console.error(`[API Error] /api/group/orchestrate failed with status ${status}: ${message}`);
    res.status(status).json({ error: message });
  }
});

// 13. Community Public Character Sharing, Search & Publish Feed (Zero Mock Seed Items)
app.get('/api/community/souls', (req, res) => {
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

app.post('/api/community/souls', (req, res) => {
  const { author, soul } = req.body as { author?: string; soul?: Record<string, unknown> };
  if (!soul || !soul.name) {
    res.status(400).json({ error: 'Valid Soul profile is required to publish.' });
    return;
  }

  const entry: CommunitySoulCard = {
    id: `comm-${Date.now().toString(36)}`,
    featured: false,
    author: author?.trim() || '@you',
    likes: 1,
    downloads: 1,
    soul,
  };
  communityFeed.unshift(entry);
  res.json({ item: entry });
});

// 14. Invite-Only Multi-User Rooms REST creation + lookup
app.post('/api/rooms', (req, res) => {
  const { title, hostName } = req.body as { title?: string; hostName?: string };
  const code = crypto.randomBytes(3).toString('hex').toUpperCase();
  const room: MultiUserRoom = {
    code,
    title: title?.trim() || `Invite Room ${code}`,
    hostName: hostName?.trim() || 'Host',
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

app.get('/api/rooms/:code', (req, res) => {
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

// 15. Live Web & URL Reader (Cheerio HTML metadata & excerpt scraper)
app.post('/api/url/preview', proxyRateLimit, async (req, res) => {
  try {
    const rawUrl = String((req.body as { url?: string })?.url || '').trim();
    let parsed: URL;
    try {
      parsed = validateExternalHttpUrl(rawUrl);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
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

// 16. External .ics Calendar Proxy (RFC 5545 calendar fetch avoiding browser CORS)
app.all('/api/ics-proxy', proxyRateLimit, async (req, res) => {
  try {
    const rawUrl = String(req.query.url || (req.body as { url?: string })?.url || '').trim();
    let parsed: URL;
    try {
      parsed = validateExternalHttpUrl(rawUrl);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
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
        error: `Upstream calendar server returned HTTP ${upstream.status} ${upstream.statusText}`,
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
    const msg = err instanceof Error ? err.message : String(err);
    const status = /private|loopback|invalid url|allowed|credentials|redirects/i.test(msg) ? 400 : 500;
    res.status(status).json({ error: `Failed to fetch .ics calendar: ${msg}` });
  }
});

// 17. Custom Webhook & REST API Proxy (Avoids browser CORS for user-supplied endpoints)
app.post('/api/webhook-proxy', proxyRateLimit, async (req, res) => {
  try {
    const { url, method = 'GET', headers = {}, body } = req.body as {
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
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    let cleanHeaders: Record<string, string>;
    try {
      cleanHeaders = {
        'User-Agent': 'SoulEngineWebhookConnector/1.0',
        ...sanitizeOutgoingHeaders(headers),
      };
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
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
    const msg = err instanceof Error ? err.message : String(err);
    const status = /private|loopback|invalid url|allowed|credentials|redirects|newline/i.test(msg)
      ? 400
      : 500;
    res.status(status).json({ error: `Webhook proxy error: ${msg}` });
  }
});

// 18. Persistent Google Workspace OAuth Exchange, Token Refresh & Server-Side Proxy Pipeline
app.post('/api/google/workspace/oauth/init', proxyRateLimit, (req, res) => {
  const verifiedUserId = String(res.locals.verifiedUserId || '');
  const { scopes } = (req.body || {}) as { scopes?: unknown };
  const requestedScopes =
    Array.isArray(scopes) && scopes.some((s) => typeof s === 'string' && s.trim())
      ? Array.from(
          new Set(
            scopes
              .filter((s): s is string => typeof s === 'string')
              .map((s) => s.trim())
              .filter(Boolean)
          )
        )
      : [...GOOGLE_WORKSPACE_OAUTH_SCOPES];
  const { state, expiresAt } = signOAuthStateToken({ userId: verifiedUserId });
  res.json({
    state,
    expiresAt,
    scopes: requestedScopes,
    ...GOOGLE_WORKSPACE_OAUTH_PARAMS,
  });
});

app.post('/api/google/workspace/exchange', proxyRateLimit, async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const { code, scopes, redirectUri, state } = (req.body || {}) as {
      code?: string;
      scopes?: string[];
      redirectUri?: string;
      state?: string;
    };

    const stateCheck = verifyOAuthStateToken({
      state: typeof state === 'string' ? state : '',
      expectedUserId: verifiedUserId,
    });
    if (!stateCheck.valid) {
      res.status(403).json({ error: stateCheck.reason });
      return;
    }

    const { deps, configError } = createWorkspaceServerDeps();
    if (!deps) {
      res.status(500).json({ error: configError || 'Server Workspace OAuth configuration incomplete.' });
      return;
    }

    const normalizedRequestedScopes =
      Array.isArray(scopes) && scopes.some((s) => typeof s === 'string' && s.trim())
        ? Array.from(
            new Set(
              scopes
                .filter((s): s is string => typeof s === 'string')
                .map((s) => s.trim())
                .filter(Boolean)
            )
          )
        : [...GOOGLE_WORKSPACE_OAUTH_SCOPES];

    const result = await exchangeWorkspaceCodeForUser(deps, {
      userId: verifiedUserId,
      code: typeof code === 'string' ? code : '',
      requestedScopes: normalizedRequestedScopes,
      redirectUri: typeof redirectUri === 'string' && redirectUri.trim() ? redirectUri.trim() : 'postmessage',
    });

    res.status(result.status).json(stripWorkspaceSecretsFromClientResponse(result.body));
  } catch (err) {
    res.status(500).json({
      error: `Workspace OAuth exchange error: ${sanitizeErrorMessage(err)}`,
    });
  }
});

app.post('/api/google/workspace/token', proxyRateLimit, async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const { deps, configError } = createWorkspaceServerDeps();
    if (!deps) {
      res.status(500).json({ error: configError || 'Server Workspace OAuth configuration incomplete.' });
      return;
    }

    const { forceRefresh } = (req.body || {}) as { forceRefresh?: boolean };
    const result = await getOrRefreshWorkspaceTokenForUser(deps, {
      userId: verifiedUserId,
      forceRefresh: Boolean(forceRefresh),
    });

    res.status(result.status).json(stripWorkspaceSecretsFromClientResponse(result.body));
  } catch (err) {
    res.status(500).json({
      error: `Workspace token refresh error: ${sanitizeErrorMessage(err)}`,
    });
  }
});

app.post('/api/workspace/gmail/send', proxyRateLimit, async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    if (!verifiedUserId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const { to, cc, bcc, subject, body, threadId, inReplyTo, references } = (req.body || {}) as {
      to?: string;
      cc?: string;
      bcc?: string;
      subject?: string;
      body?: string;
      threadId?: string;
      inReplyTo?: string;
      references?: string;
    };
    if (!to?.trim() || !subject?.trim()) {
      res.status(400).json({ error: 'Both "to" and "subject" are required.' });
      return;
    }
    const sent = await sendGmailMessage(verifiedUserId, {
      to: to.trim(),
      cc: cc?.trim() || undefined,
      bcc: bcc?.trim() || undefined,
      subject: subject.trim(),
      body: body ?? '',
      threadId: threadId?.trim() || undefined,
      inReplyTo: inReplyTo?.trim() || undefined,
      references: references?.trim() || undefined,
    });
    res.json({ sent: true, ...sent });
  } catch (err) {
    res.status(500).json({
      error: `Gmail send error: ${sanitizeErrorMessage(err)}`,
    });
  }
});

app.post('/api/workspace/gmail/draft', proxyRateLimit, async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    if (!verifiedUserId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const { to, cc, bcc, subject, body, replyToMessageId } = (req.body || {}) as {
      to?: string;
      cc?: string;
      bcc?: string;
      subject?: string;
      body?: string;
      replyToMessageId?: string;
    };
    const draft = await gmailCreateDraft(verifiedUserId, {
      to: to?.trim() || '',
      cc: cc?.trim() || undefined,
      bcc: bcc?.trim() || undefined,
      subject: subject?.trim() || '',
      body: body ?? '',
      replyToMessageId: replyToMessageId?.trim() || undefined,
    });
    res.json({ saved: true, draft });
  } catch (err) {
    res.status(500).json({
      error: `Gmail draft error: ${sanitizeErrorMessage(err)}`,
    });
  }
});

app.post('/api/workspace/tasks/toggle', proxyRateLimit, async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    if (!verifiedUserId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const { taskId, completed, tasklistId } = (req.body || {}) as {
      taskId?: string;
      completed?: boolean;
      tasklistId?: string;
    };
    if (!taskId?.trim()) {
      res.status(400).json({ error: '"taskId" is required.' });
      return;
    }
    const result = await tasksCompleteTask(verifiedUserId, {
      taskId: taskId.trim(),
      completed: Boolean(completed),
      tasklistId: tasklistId?.trim() || '@default',
    });
    res.json({ updated: true, ...result });
  } catch (err) {
    res.status(500).json({
      error: `Tasks toggle error: ${sanitizeErrorMessage(err)}`,
    });
  }
});

app.delete('/api/google/workspace/token', proxyRateLimit, async (_req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const { deps, configError } = createWorkspaceServerDeps();
    if (!deps) {
      res.status(500).json({ error: configError || 'Server Workspace OAuth configuration incomplete.' });
      return;
    }

    const result = await revokeWorkspaceTokensForUser(deps, verifiedUserId);
    if (!result.disconnected) {
      res.status(500).json({ error: result.error || 'Failed to disconnect Workspace tokens.' });
      return;
    }

    res.json({ disconnected: true });
  } catch (err) {
    res.status(500).json({
      error: `Workspace disconnect error: ${sanitizeErrorMessage(err)}`,
    });
  }
});

app.post('/api/google/workspace/proxy', proxyRateLimit, async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const { deps, configError } = createWorkspaceServerDeps();
    if (!deps) {
      res.status(500).json({ error: configError || 'Server Workspace OAuth configuration incomplete.' });
      return;
    }

    const { url, method, headers, body } = (req.body || {}) as {
      url?: string;
      method?: string;
      headers?: Record<string, string>;
      body?: unknown;
    };

    const result = await proxyWorkspaceApiForUser(deps, {
      userId: verifiedUserId,
      url: typeof url === 'string' ? url : '',
      method: typeof method === 'string' ? method : 'GET',
      headers: headers && typeof headers === 'object' ? headers : undefined,
      body,
    });

    res.status(result.status).json(result.body);
  } catch (err) {
    res.status(500).json({
      error: `Workspace API proxy error: ${sanitizeErrorMessage(err)}`,
    });
  }
});

// 19. Web Push Subscription & Dispatch Routes (/api/push/*)
app.post('/api/push/subscribe', pushRateLimit, async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) {
      res.status(503).json({ error: 'Server Supabase admin client is not configured.' });
      return;
    }

    const { subscription, userAgent } = (req.body || {}) as {
      subscription?: webPush.PushSubscription & { expirationTime?: number | null };
      userAgent?: string;
    };
    const endpoint = String(subscription?.endpoint || '').trim();
    if (!endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
      res.status(400).json({ error: 'Valid Web Push subscription object with keys is required.' });
      return;
    }

    const subId = `push-${verifiedUserId.slice(0, 8)}-${crypto
      .createHash('sha256')
      .update(endpoint)
      .digest('hex')
      .slice(0, 16)}`;

    const { error: upsertErr } = await supabaseAdmin.from('push_subscriptions').upsert(
      {
        id: subId,
        user_id: verifiedUserId,
        endpoint,
        subscription,
        user_agent: String(userAgent || req.headers['user-agent'] || '').slice(0, 240),
      },
      { onConflict: 'user_id,endpoint' }
    );

    if (upsertErr) {
      res.status(500).json({ error: sanitizeErrorMessage(upsertErr.message) });
      return;
    }

    res.json({ success: true, id: subId });
  } catch (err) {
    console.error('[WebPush] Error saving push subscription:', err);
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/push/unsubscribe', pushRateLimit, async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const endpoint = String((req.body as { endpoint?: unknown } | undefined)?.endpoint || '').trim();
    if (!endpoint) {
      res.status(400).json({ error: 'Push subscription endpoint is required.' });
      return;
    }

    const supabaseAdmin = getSupabaseAdminClient();
    if (supabaseAdmin) {
      const { error } = await supabaseAdmin
        .from('push_subscriptions')
        .delete()
        .eq('user_id', verifiedUserId)
        .eq('endpoint', endpoint);
      if (error) {
        res.status(500).json({ error: sanitizeErrorMessage(error.message) });
        return;
      }
    }

    res.json({ success: true });
  } catch (err) {
    console.error('[WebPush] Error removing push subscription:', err);
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/push/send', pushRateLimit, async (req, res) => {
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }
    const { subscription, payload } = (req.body || {}) as {
      subscription?: webPush.PushSubscription;
      payload?: { title?: string; body?: string; icon?: string; data?: Record<string, unknown> };
    };
    if (!subscription || !subscription.endpoint) {
      res.status(400).json({ error: 'Valid push subscription is required.' });
      return;
    }
    const pushPayload = JSON.stringify(
      payload || { title: 'Soul Engine', body: 'New notification from your Soul' }
    );
    await webPush.sendNotification(subscription, pushPayload);
    res.json({ success: true });
  } catch (err) {
    console.error('[WebPush] Error sending notification:', err);
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
});

// 20. Proactive Scheduled Soul Wake-Ups CRUD + Test Now (/api/schedules*)
app.get('/api/schedules', async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) {
      res.status(503).json({ error: 'Server Supabase admin client is not configured.' });
      return;
    }

    const soulId = typeof req.query.soulId === 'string' ? req.query.soulId.trim() : '';
    let query = supabaseAdmin
      .from('soul_schedules')
      .select('*')
      .eq('user_id', verifiedUserId)
      .order('time_of_day', { ascending: true });
    if (soulId) {
      query = query.eq('soul_id', soulId);
    }

    const { data, error } = await query;
    if (error) {
      res.status(500).json({ error: sanitizeErrorMessage(error.message) });
      return;
    }

    res.json({
      schedules: (data || []).map((row) => mapScheduleRowToApi(row as Record<string, unknown>)),
    });
  } catch (err) {
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/schedules', async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) {
      res.status(503).json({ error: 'Server Supabase admin client is not configured.' });
      return;
    }

    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const soulId = String(body.soulId || '').trim();
    const label = String(body.label || '').trim().slice(0, 80);
    const timeOfDay = normalizeTimeOfDay(body.timeOfDay);
    const cronType = normalizeScheduleCronType(body.cronType);
    const timezone = normalizeValidTimezone(body.timezone);
    const prompt = String(body.prompt || '').trim().slice(0, 2000);
    const includeWorkspaceContext = Boolean(body.includeWorkspaceContext);
    const voiceNoteEnabled = Boolean(body.voiceNoteEnabled ?? body.voice_note_enabled);
    const enabled = body.enabled !== false;

    if (!soulId || !label || !timeOfDay) {
      res.status(400).json({ error: 'soulId, label, and HH:MM timeOfDay are required.' });
      return;
    }

    const nextRunAt = computeNextRunAt(timeOfDay, cronType, timezone).toISOString();
    const id = `sched-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;

    const { data, error } = await supabaseAdmin
      .from('soul_schedules')
      .insert({
        id,
        user_id: verifiedUserId,
        soul_id: soulId,
        label,
        time_of_day: timeOfDay,
        cron_type: cronType,
        timezone,
        prompt,
        include_workspace_context: includeWorkspaceContext,
        voice_note_enabled: voiceNoteEnabled,
        enabled,
        next_run_at: nextRunAt,
      })
      .select('*')
      .single();

    if (error || !data) {
      res.status(500).json({ error: sanitizeErrorMessage(error?.message || 'Failed to create schedule.') });
      return;
    }

    res.status(201).json({
      schedule: mapScheduleRowToApi(data as Record<string, unknown>),
    });
  } catch (err) {
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
});

app.patch('/api/schedules/:id', async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const scheduleId = String(req.params.id || '').trim();
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) {
      res.status(503).json({ error: 'Server Supabase admin client is not configured.' });
      return;
    }

    const { data: existing, error: loadErr } = await supabaseAdmin
      .from('soul_schedules')
      .select('*')
      .eq('id', scheduleId)
      .eq('user_id', verifiedUserId)
      .maybeSingle();

    if (loadErr) {
      res.status(500).json({ error: sanitizeErrorMessage(loadErr.message) });
      return;
    }
    if (!existing) {
      res.status(404).json({ error: 'Schedule not found.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const label =
      body.label !== undefined
        ? String(body.label || '').trim().slice(0, 80)
        : String(existing.label || '');
    const timeOfDay =
      body.timeOfDay !== undefined
        ? normalizeTimeOfDay(body.timeOfDay)
        : String(existing.time_of_day || '08:30');
    const cronType =
      body.cronType !== undefined
        ? normalizeScheduleCronType(body.cronType)
        : normalizeScheduleCronType(existing.cron_type);
    const timezone =
      body.timezone !== undefined
        ? normalizeValidTimezone(body.timezone)
        : normalizeValidTimezone(existing.timezone);
    const prompt =
      body.prompt !== undefined
        ? String(body.prompt || '').trim().slice(0, 2000)
        : String(existing.prompt || '');
    const includeWorkspaceContext =
      body.includeWorkspaceContext !== undefined
        ? Boolean(body.includeWorkspaceContext)
        : Boolean(existing.include_workspace_context);
    const voiceNoteEnabled =
      body.voiceNoteEnabled !== undefined
        ? Boolean(body.voiceNoteEnabled)
        : body.voice_note_enabled !== undefined
          ? Boolean(body.voice_note_enabled)
          : Boolean(existing.voice_note_enabled);
    const enabled =
      body.enabled !== undefined ? Boolean(body.enabled) : Boolean(existing.enabled);

    if (!label || !timeOfDay) {
      res.status(400).json({ error: 'Valid label and HH:MM timeOfDay are required.' });
      return;
    }

    const nextRunAt = computeNextRunAt(timeOfDay, cronType, timezone).toISOString();

    const { data, error: updateErr } = await supabaseAdmin
      .from('soul_schedules')
      .update({
        label,
        time_of_day: timeOfDay,
        cron_type: cronType,
        timezone,
        prompt,
        include_workspace_context: includeWorkspaceContext,
        voice_note_enabled: voiceNoteEnabled,
        enabled,
        next_run_at: nextRunAt,
      })
      .eq('id', scheduleId)
      .eq('user_id', verifiedUserId)
      .select('*')
      .single();

    if (updateErr || !data) {
      res.status(500).json({ error: sanitizeErrorMessage(updateErr?.message || 'Failed to update schedule.') });
      return;
    }

    res.json({
      schedule: mapScheduleRowToApi(data as Record<string, unknown>),
    });
  } catch (err) {
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
});

app.delete('/api/schedules/:id', async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const scheduleId = String(req.params.id || '').trim();
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) {
      res.status(503).json({ error: 'Server Supabase admin client is not configured.' });
      return;
    }

    const { error } = await supabaseAdmin
      .from('soul_schedules')
      .delete()
      .eq('id', scheduleId)
      .eq('user_id', verifiedUserId);

    if (error) {
      res.status(500).json({ error: sanitizeErrorMessage(error.message) });
      return;
    }

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
});

app.post('/api/schedules/:id/run-now', aiRateLimit, async (req, res) => {
  try {
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const scheduleId = String(req.params.id || '').trim();
    const supabaseAdmin = getSupabaseAdminClient();
    if (!supabaseAdmin) {
      res.status(503).json({ error: 'Server Supabase admin client is not configured.' });
      return;
    }

    const { data: row, error } = await supabaseAdmin
      .from('soul_schedules')
      .select('*')
      .eq('id', scheduleId)
      .eq('user_id', verifiedUserId)
      .maybeSingle();

    if (error) {
      res.status(500).json({ error: sanitizeErrorMessage(error.message) });
      return;
    }
    if (!row) {
      res.status(404).json({ error: 'Schedule not found.' });
      return;
    }

    const result = await executeScheduledWakeupRow(
      row as SoulScheduleDbRow,
      {
        ai: activeAi,
        ttsAi: activeTtsAi,
        supabaseAdmin,
        webPushModule: webPush,
        vapidConfigured: Boolean(vapidKeys.publicKey && vapidKeys.privateKey),
        advanceNextRun: false,
      }
    );

    res.json({
      ok: true,
      message: result.messageText,
      pushSent: result.pushSent,
      ...(result.voiceNote ? { voiceNote: result.voiceNote } : {}),
      schedule: result.updatedSchedule
        ? mapScheduleRowToApi(result.updatedSchedule as unknown as Record<string, unknown>)
        : undefined,
    });
  } catch (err) {
    res.status(500).json({ error: sanitizeErrorMessage(err) });
  }
});

// 21. Live Voice Call Server-Side Tool Execution
app.post('/api/live/tool-execute', aiRateLimit, async (req, res) => {
  try {
    if (!(await enforceSoulOwnership(req, res))) {
      return;
    }
    const verifiedUserId = String(res.locals.verifiedUserId || '');
    const body = (req.body || {}) as {
      soulId?: unknown;
      toolName?: unknown;
      args?: unknown;
      timeZone?: unknown;
    };
    const toolName = String(body.toolName || '').trim();
    const soulId = typeof body.soulId === 'string' ? body.soulId.trim() : '';
    const args =
      body.args && typeof body.args === 'object' && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};
    const timeZone = typeof body.timeZone === 'string' ? body.timeZone.trim() : undefined;

    if (!toolName) {
      res.status(400).json({ error: 'toolName is required.' });
      return;
    }

    if (toolName === 'web_search') {
      const searchRes = await executeWebSearch(activeAi, String(args.query || ''));
      res.json({ ok: true, result: searchRes });
      return;
    }

    if (toolName === 'read_url') {
      const readRes = await executeReadUrl(String(args.url || ''), activeFetch, activeAi);
      res.json({ ok: true, result: readRes });
      return;
    }

    if (toolName === 'pin_memory' || toolName === 'create_soul_schedule') {
      const selfOutcome = await executeSoulSelfToolCall({
        userId: verifiedUserId,
        soulId,
        toolName,
        args,
        supabaseAdmin: options?.supabaseAdmin,
        defaultTimeZone: timeZone,
      });
      res.json({
        ok: true,
        result: selfOutcome.result,
        actionEvent: selfOutcome.actionEvent,
      });
      return;
    }

    if (toolName === 'list_unread_emails' || toolName === 'gmail_search_threads' || toolName === 'gmail_get_thread') {
      const scopeTool = toolName === 'list_unread_emails' ? 'gmail_search_threads' : toolName;
      const scopeCheck = await checkWorkspaceScopesForTool(verifiedUserId, scopeTool);
      if (!scopeCheck.ok) {
        res.status(403).json({
          ok: false,
          error: 'Gmail is not connected or needs updated permissions.',
          reconnectCard: scopeCheck.card,
        });
        return;
      }
      const gmailArgs =
        toolName === 'list_unread_emails'
          ? {
              query: String(args.query || 'is:unread in:inbox'),
              maxResults: Number(args.maxResults) || 8,
            }
          : args;
      const result = await handleGmailToolCall(verifiedUserId, scopeTool, gmailArgs);
      res.json({ ok: true, result });
      return;
    }

    if (toolName === 'list_upcoming_events' || toolName === 'calendar_list_events' || toolName === 'calendar_list_calendars') {
      const scopeTool = toolName === 'list_upcoming_events' ? 'calendar_list_events' : toolName;
      const scopeCheck = await checkWorkspaceScopesForTool(verifiedUserId, scopeTool);
      if (!scopeCheck.ok) {
        res.status(403).json({
          ok: false,
          error: 'Google Calendar is not connected or needs updated permissions.',
          reconnectCard: scopeCheck.card,
        });
        return;
      }
      const calArgs =
        toolName === 'list_upcoming_events'
          ? {
              startTime: typeof args.startTime === 'string' && args.startTime ? args.startTime : new Date().toISOString(),
              endTime:
                typeof args.endTime === 'string' && args.endTime
                  ? args.endTime
                  : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
              ...(typeof args.query === 'string' && args.query ? { query: args.query } : {}),
              maxResults: Number(args.maxResults) || 10,
            }
          : args;
      const result = await handleCalendarToolCall(verifiedUserId, scopeTool, calArgs, timeZone);
      res.json({ ok: true, result });
      return;
    }

    if (toolName === 'tasks_list_tasks') {
      const scopeCheck = await checkWorkspaceScopesForTool(verifiedUserId, 'tasks_list_tasks');
      if (!scopeCheck.ok) {
        res.status(403).json({
          ok: false,
          error: 'Google Tasks is not connected.',
          reconnectCard: scopeCheck.card,
        });
        return;
      }
      const result = await handleTasksToolCall(verifiedUserId, 'tasks_list_tasks', args);
      res.json({ ok: true, result });
      return;
    }

    res.status(400).json({ error: `Unsupported live tool: ${toolName}` });
  } catch (err) {
    const status = (err as { status?: number }).status || 500;
    res.status(status >= 400 && status < 600 ? status : 500).json({
      error: sanitizeErrorMessage(err, 'Live tool execution failed.'),
    });
  }
});

// Final API 404 fallback (must run after ALL /api/ai/*, /api/push/*, and other /api/* handlers)
app.all('/api/*', (req, res) => {
  const pathname =
    typeof res.locals.normalizedPathname === 'string'
      ? res.locals.normalizedPathname
      : normalizeRequestPathname(req.originalUrl || req.url || '/').pathname;
  console.warn(`[API 404] ${req.method} ${pathname} — API route not found.`);
  res.status(404).json({ error: 'API route not found.' });
});

return app;
}

// ============================================================================
// HTTP + WebSockets (/ws/live-call & /ws/rooms) on Port 3000
// ============================================================================
const liveCallWss = new WebSocketServer({ noServer: true });
const roomWss = new WebSocketServer({ noServer: true });

export interface LiveCallHandlerDeps {
  liveAiClient?: {
    live: {
      connect: typeof liveAi.live.connect;
    };
  };
  verifyJwt?: (jwt: string) => Promise<{ userId: string; email?: string } | null>;
  fetchSoulById?: (
    userId: string,
    soulId: string
  ) => Promise<{ name?: string; data?: Record<string, unknown> } | null>;
}

export function attachLiveCallHandlers(
  wss: WebSocketServer,
  deps?: LiveCallHandlerDeps
) {
  const activeLiveAi = deps?.liveAiClient || liveAi;
  const hasInjectedLiveAi = Boolean(deps?.liveAiClient);

  const verifyJwtFn =
    deps?.verifyJwt ||
    (async (jwt: string) => {
      const supabaseAdmin = getSupabaseAdminClient();
      if (!supabaseAdmin) return null;
      return verifySupabaseUserJwt(supabaseAdmin, jwt);
    });

  const fetchSoulByIdFn =
    deps?.fetchSoulById ||
    (async (userId: string, soulId: string) => {
      const supabaseAdmin = getSupabaseAdminClient();
      if (!supabaseAdmin) return null;
      const { data, error } = await supabaseAdmin
        .from('souls')
        .select('id, name, data')
        .eq('user_id', userId)
        .eq('id', soulId)
        .maybeSingle();
      if (error || !data) return null;
      return {
        name: typeof data.name === 'string' ? data.name : undefined,
        data:
          data.data && typeof data.data === 'object'
            ? (data.data as Record<string, unknown>)
            : undefined,
      };
    });

  wss.on('connection', (clientWs, req) => {
    const url = new URL(req.url || '/ws/live-call', `http://${req.headers.host || 'localhost'}`);
    const initialSoulId = (url.searchParams.get('soulId') || '').trim();
    const initialSoulName = url.searchParams.get('soulName') || 'Companion';
    const voiceParam = url.searchParams.get('voiceName') || '';
    const initialVoice = resolveLiveVoiceName(voiceParam);
    const initialLang = url.searchParams.get('language') || 'en-US';
    const initialUserName = url.searchParams.get('userName') || 'You';
    const initialBackstory = url.searchParams.get('backstory') || '';
    const initialVocalStyle = (
      url.searchParams.get('vocalStyle') ||
      url.searchParams.get('vocalDelivery') ||
      url.searchParams.get('voiceStyle') ||
      ''
    ).trim();
    const initialLiveModel = normalizeLiveModel(url.searchParams.get('model'));
    const liveCandidateModels = buildLiveCallCandidateChain(initialLiveModel);

    if (!process.env.GEMINI_API_KEY && !hasInjectedLiveAi) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            error: 'GEMINI_API_KEY is missing. Please add your Gemini API key in Settings > Secrets.',
          })
        );
      }
      clientWs.close(1008, 'Missing API key');
      return;
    }

    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let closed = false;
    let startedUpstream = false;

    const pendingPayloads: Array<{
      type?: string;
      audio?: string;
      video?: string;
      language?: string;
      textPrompt?: string;
      functionResponses?: unknown[];
    }> = [];

    let activeSoulId = initialSoulId;
    let activeAuthToken = extractBearerJwt(req.headers.authorization) || '';
    let activeSoulName = initialSoulName;
    let activeUserName = initialUserName;
    let activeVoiceName: CoreLiveVoice = initialVoice;
    let activeLanguage = initialLang;
    let activeVocalStyle = initialVocalStyle;
    let activeCadence: unknown = undefined;
    let activeCadenceNotes = '';
    let activeSystemInstruction = '';

    const buildBaseLiveInstruction = (lang: string) => {
      const custom = activeSystemInstruction.trim();
      return [
        custom ||
          `You are ${activeSoulName}, on a real-time live voice call with ${activeUserName}. Context: ${initialBackstory.slice(0, 600)}`,
        `LIVE CALL RULES: Speak naturally like a real person on a voice call—warm, spontaneous, expressive, concise spoken turns, and respond smoothly when interrupted.`,
        `LIVE TOOLS & VISION: When asked for live facts, links/YouTube URLs, saving a memory, creating a scheduled wake-up, or checking unread emails / upcoming calendar events, call the appropriate function tool. If the user shares their camera or screen, you receive live video frames and can comment on what you see naturally.`,
        `Primary spoken language right now: ${lang}. Switch seamlessly if asked.`,
      ].join('\n');
    };

    const buildConfiguredLiveSystemInstruction = (lang: string, voiceToUse: CoreLiveVoice) =>
      buildLiveCallSessionConfig({
        voiceName: voiceToUse,
        systemInstruction: buildBaseLiveInstruction(lang),
        vocalStyle: activeVocalStyle,
        cadence: activeCadence,
        cadenceNotes: activeCadenceNotes,
      }).systemInstruction;

    const forwardPayloadToSession = (msg: {
      type?: string;
      audio?: string;
      video?: string;
      language?: string;
      textPrompt?: string;
      functionResponses?: unknown[];
    }) => {
      if (!session || closed) return;
      if (msg.audio) {
        session.sendRealtimeInput({
          audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
        });
      }
      if (typeof msg.video === 'string' && msg.video.trim()) {
        const cleanVideoB64 = msg.video.replace(/^data:image\/[^;]+;base64,/i, '').trim();
        if (cleanVideoB64 && cleanVideoB64.length <= 2_800_000) {
          session.sendRealtimeInput({
            video: { data: cleanVideoB64, mimeType: 'image/jpeg' },
          });
        }
      }
      if (msg.type === 'toolResponse' && Array.isArray(msg.functionResponses) && msg.functionResponses.length > 0) {
        session.sendToolResponse({
          functionResponses: msg.functionResponses as any,
        });
      }
      if (msg.language) {
        activeLanguage = msg.language;
        try {
          session.sendContextUpdate({
            systemInstruction: buildConfiguredLiveSystemInstruction(activeLanguage, activeVoiceName),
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
      if (startedUpstream || closed) return;
      startedUpstream = true;

      if (activeSoulId && activeAuthToken) {
        try {
          const verifiedUser = await Promise.race([
            verifyJwtFn(activeAuthToken),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
          ]);
          if (verifiedUser?.userId && !closed) {
            const latestSoulRow = await Promise.race([
              fetchSoulByIdFn(verifiedUser.userId, activeSoulId),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
            ]);
            if (latestSoulRow && !closed) {
              const rowData =
                latestSoulRow.data && typeof latestSoulRow.data === 'object'
                  ? latestSoulRow.data
                  : {};
              const dbName = String(latestSoulRow.name || rowData.name || '').trim();
              if (dbName) activeSoulName = dbName;
              const dbVoice = typeof rowData.voiceName === 'string' ? rowData.voiceName.trim() : '';
              if (dbVoice) activeVoiceName = resolveLiveVoiceName(dbVoice);
              const dbVocalStyle = String(
                rowData.vocalDelivery || rowData.voiceStyle || ''
              ).trim();
              if (dbVocalStyle) activeVocalStyle = dbVocalStyle;
              if (rowData.cadence && typeof rowData.cadence === 'object') {
                activeCadence = rowData.cadence;
                activeCadenceNotes = '';
              }
            }
          }
        } catch {
          // Non-fatal: continue with handshake values if Supabase lookup fails
        }
      }

      if (closed) return;

      const connectWithModelAndVoice = async (
        liveModel: string,
        voiceToUse: CoreLiveVoice,
        allowFallbackOnConnectFailure: boolean
      ) => {
        const handshakeTimeoutMs = 10000;
        let handshakeOpen = false;
        return Promise.race([
          activeLiveAi.live.connect({
            model: liveModel,
            config: buildLiveCallSessionConfig({
              voiceName: voiceToUse,
              systemInstruction: buildBaseLiveInstruction(activeLanguage),
              vocalStyle: activeVocalStyle,
              cadence: activeCadence,
              cadenceNotes: activeCadenceNotes,
              tools: [{ functionDeclarations: SANITIZED_LIVE_CALL_TOOL_DECLARATIONS }],
            }),
            callbacks: {
              onopen: () => {
                handshakeOpen = true;
                if (!closed && clientWs.readyState === WebSocket.OPEN) {
                  clientWs.send(JSON.stringify({ ready: true, model: liveModel, voiceName: voiceToUse }));
                }
              },
              onmessage: (message: LiveServerMessage) => {
                if (closed || clientWs.readyState !== WebSocket.OPEN) return;
                const content = message.serverContent;
                // Dispatch audio chunks first for lowest-latency 24kHz playback
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
                  }
                }
                if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0) {
                  clientWs.send(JSON.stringify({ toolCall: message.toolCall }));
                }
                if (content?.interrupted) {
                  clientWs.send(JSON.stringify({ interrupted: true }));
                }
                if (content?.inputTranscription?.text) {
                  clientWs.send(JSON.stringify({ inputTranscript: content.inputTranscription.text }));
                }
                if (content?.outputTranscription?.text) {
                  clientWs.send(JSON.stringify({ outputTranscript: content.outputTranscription.text }));
                }
                if (content?.turnComplete) {
                  clientWs.send(JSON.stringify({ turnComplete: true }));
                }
              },
              onerror: (err: unknown) => {
                if (!handshakeOpen && allowFallbackOnConnectFailure) {
                  return;
                }
                if (!closed && clientWs.readyState === WebSocket.OPEN) {
                  const formatted = formatApiError(err, Boolean(process.env.GEMINI_API_KEY) || hasInjectedLiveAi);
                  const fatal =
                    (!process.env.GEMINI_API_KEY && !hasInjectedLiveAi) ||
                    formatted.status === 400 ||
                    formatted.status === 401 ||
                    formatted.status === 403 ||
                    formatted.status === 404;
                  clientWs.send(JSON.stringify({ error: formatted.message, fatal }));
                }
              },
              onclose: (ev: { reason?: string; code?: number }) => {
                if (!handshakeOpen && allowFallbackOnConnectFailure) {
                  return;
                }
                if (closed) return;
                closed = true;
                if (clientWs.readyState === WebSocket.OPEN) {
                  if (ev?.reason) {
                    clientWs.send(JSON.stringify({ error: `Live session closed: ${ev.reason}` }));
                  }
                  clientWs.close(
                    ev?.code === 1000 ? 1000 : 1011,
                    ev?.reason || 'Upstream closed'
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

      const targetVoice = resolveLiveVoiceName(activeVoiceName);
      activeVoiceName = targetVoice;

      try {
        let lastLiveErr: unknown;
        for (let idx = 0; idx < liveCandidateModels.length; idx += 1) {
          if (closed) return;
          const candidateLiveModel = liveCandidateModels[idx];
          const hasFallbackRemaining = idx < liveCandidateModels.length - 1;
          try {
            session = await connectWithModelAndVoice(
              candidateLiveModel,
              targetVoice,
              hasFallbackRemaining
            );
            break;
          } catch (candidateErr) {
            lastLiveErr = candidateErr;
            if (!hasFallbackRemaining || isAuthError(candidateErr)) {
              throw candidateErr;
            }
            console.warn(
              `[LiveCall] Primary model ${candidateLiveModel} unavailable, falling back to ${liveCandidateModels[idx + 1]}`
            );
          }
        }

        if (!session) {
          throw lastLiveErr || new Error('Gemini Live connection failed.');
        }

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
        const formatted = formatApiError(err, Boolean(process.env.GEMINI_API_KEY) || hasInjectedLiveAi);
        const fatal =
          (!process.env.GEMINI_API_KEY && !hasInjectedLiveAi) ||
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

    // Fallback timer: if client opens WS without sending explicit `init` frame within 450ms, start immediately
    const initFallbackTimer = setTimeout(() => {
      void startUpstreamLiveSession();
    }, 450);

    clientWs.on('message', (raw) => {
      if (closed) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          authToken?: string;
          soulId?: string;
          soulName?: string;
          userName?: string;
          voiceName?: string;
          language?: string;
          vocalStyle?: string;
          vocalDelivery?: string;
          voiceStyle?: string;
          cadence?: unknown;
          cadenceNotes?: string;
          systemInstruction?: string;
          audio?: string;
          video?: string;
          textPrompt?: string;
          functionResponses?: unknown[];
        };

        if (msg.type === 'init' && !startedUpstream) {
          clearTimeout(initFallbackTimer);
          if (typeof msg.authToken === 'string' && msg.authToken.trim()) {
            activeAuthToken = msg.authToken.trim();
          }
          if (typeof msg.soulId === 'string' && msg.soulId.trim()) {
            activeSoulId = msg.soulId.trim();
          }
          if (msg.soulName) activeSoulName = msg.soulName;
          if (msg.userName) activeUserName = msg.userName;
          if (typeof msg.voiceName === 'string' && msg.voiceName.trim()) {
            activeVoiceName = resolveLiveVoiceName(msg.voiceName);
          }
          if (msg.language) activeLanguage = msg.language;
          const incomingVocalStyle = (
            msg.vocalStyle ||
            msg.vocalDelivery ||
            msg.voiceStyle ||
            ''
          ).trim();
          if (incomingVocalStyle) {
            activeVocalStyle = incomingVocalStyle;
          }
          if (msg.cadence !== undefined) {
            activeCadence = msg.cadence;
          }
          if (typeof msg.cadenceNotes === 'string' && msg.cadenceNotes.trim()) {
            activeCadenceNotes = msg.cadenceNotes.trim();
          }
          if (msg.systemInstruction) activeSystemInstruction = msg.systemInstruction;
          void startUpstreamLiveSession();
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
      clearTimeout(initFallbackTimer);
      closed = true;
      try {
        session?.close();
      } catch {
        // ignore close error
      }
    });
  });
}

attachLiveCallHandlers(liveCallWss);

roomWss.on('connection', (clientWs) => {
  let joinedRoomCode: string | null = null;
  const clientId = `u-${crypto.randomBytes(4).toString('hex')}`;

  clientWs.on('message', async (raw) => {
    try {
      const payload = JSON.parse(raw.toString()) as {
        type: 'join' | 'message' | 'summon-soul' | 'summon-doll';
        code?: string;
        name?: string;
        text?: string;
        soulName?: string;
        soulDirective?: string;
        dollName?: string;
        dollDirective?: string;
      };

      if (payload.type === 'join') {
        const code = String(payload.code || '').toUpperCase().trim();
        let room = activeRooms.get(code);
        if (!room) {
          room = {
            code,
            title: `Invite Room ${code}`,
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
          activeRooms.set(code, room);
        }

        joinedRoomCode = code;
        const participant: RoomParticipant = {
          clientId,
          name: (payload.name || 'Guest').slice(0, 32),
          joinedAt: Date.now(),
        };
        room.participants.set(clientId, participant);
        room.sockets.set(clientId, clientWs);

        clientWs.send(JSON.stringify({ ...serializeRoomState(room), selfId: clientId }));
        broadcastRoom(room, {
          type: 'participants:update',
          participants: Array.from(room.participants.values()),
        });
        return;
      }

      if (!joinedRoomCode) return;
      const room = activeRooms.get(joinedRoomCode);
      if (!room) return;

      if (payload.type === 'message' && payload.text?.trim()) {
        const sender = room.participants.get(clientId);
        const msg: RoomMessage = {
          id: `rmsg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          senderType: 'human',
          senderName: sender?.name || payload.name || 'Member',
          text: payload.text.trim(),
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

        const aiRes = await generateGeminiWithFallback(
          ai,
          {
            contents: `Group members in this live invite room: ${Array.from(room.participants.values())
              .map((p) => p.name)
              .join(', ')}\n\nRecent chat:\n${recentLines}\n\nSend 1-2 crisp, natural WhatsApp-style sentences jumping into the conversation as ${summonedName}.`,
            config: {
              systemInstruction: `You are ${summonedName}. ${summonedDirective} Never use asterisks or roleplay formatting.`,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            },
          },
          { route: 'ws:/ws/rooms:summon-soul' }
        );

        const soulText = (aiRes.text || '').trim();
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
    if (!joinedRoomCode) return;
    const room = activeRooms.get(joinedRoomCode);
    if (!room) return;
    room.participants.delete(clientId);
    room.sockets.delete(clientId);
    broadcastRoom(room, {
      type: 'participants:update',
      participants: Array.from(room.participants.values()),
    });
  });
});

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

async function startServer() {
  const app = createSoulEngineApp();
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
    startAutonomousHeartbeatLoop({
      ai,
      webPushModule: webPush,
      vapidConfigured: Boolean(vapidKeys.publicKey && vapidKeys.privateKey),
    });
    startProactivePushOutreachLoop({
      ai,
      webPushModule: webPush,
    });
    startScheduledWakeupLoop({
      ai,
      ttsAi,
      decisionsAi,
      webPushModule: webPush,
      vapidConfigured: Boolean(vapidKeys.publicKey && vapidKeys.privateKey),
    });
  });
}

// ============================================================================
// Proactive Scheduled Soul Wake-Ups Worker & Timezone Scheduling Helpers
// ============================================================================
export type ScheduleCronType = 'daily' | 'weekdays' | 'weekends' | 'once';

export interface SoulScheduleDbRow {
  id: string;
  user_id: string;
  soul_id: string;
  label: string;
  time_of_day: string;
  cron_type: ScheduleCronType;
  timezone: string;
  prompt: string;
  include_workspace_context: boolean;
  voice_note_enabled?: boolean;
  enabled: boolean;
  last_run_at: string | null;
  next_run_at: string;
  created_at: string;
  updated_at: string;
}

export function normalizeScheduleCronType(raw: unknown): ScheduleCronType {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'weekdays' || val === 'weekends' || val === 'once') {
    return val;
  }
  return 'daily';
}

export function normalizeTimeOfDay(raw: unknown): string | null {
  const str = String(raw || '').trim();
  const match = str.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function normalizeValidTimezone(raw: unknown): string {
  const candidate = String(raw || '').trim() || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return 'UTC';
  }
}

function mapScheduleRowToApi(row: Record<string, unknown>) {
  return {
    id: String(row.id || ''),
    userId: String(row.user_id || ''),
    soulId: String(row.soul_id || ''),
    label: String(row.label || ''),
    timeOfDay: String(row.time_of_day || '08:30'),
    cronType: normalizeScheduleCronType(row.cron_type),
    timezone: String(row.timezone || 'UTC'),
    prompt: String(row.prompt || ''),
    includeWorkspaceContext: Boolean(row.include_workspace_context),
    voiceNoteEnabled: Boolean(row.voice_note_enabled),
    enabled: Boolean(row.enabled),
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    nextRunAt: String(row.next_run_at || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

const WEEKDAY_SHORT_TO_INDEX: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

function getZonedDateParts(date: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value || '';
  const hourRaw = Number(pick('hour'));
  return {
    year: Number(pick('year')),
    month: Number(pick('month')),
    day: Number(pick('day')),
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute: Number(pick('minute')),
    second: Number(pick('second')),
    weekdayIndex: WEEKDAY_SHORT_TO_INDEX[pick('weekday').toLowerCase().slice(0, 3)] ?? 0,
  };
}

function zonedWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  let guessMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  for (let i = 0; i < 2; i += 1) {
    const actual = getZonedDateParts(new Date(guessMs), timeZone);
    const desiredUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const actualAsUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      0,
      0
    );
    const diffMs = desiredUtcMs - actualAsUtcMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }
  return new Date(guessMs);
}

export function computeNextRunAt(
  timeOfDay: string,
  cronType: ScheduleCronType,
  timezone: string,
  fromDate: Date = new Date()
): Date {
  const validTz = normalizeValidTimezone(timezone);
  const normalizedTime = normalizeTimeOfDay(timeOfDay) || '08:30';
  const [hhStr, mmStr] = normalizedTime.split(':');
  const targetHour = Number(hhStr);
  const targetMinute = Number(mmStr);
  const fromMs = fromDate.getTime();
  const baseParts = getZonedDateParts(fromDate, validTz);

  for (let dayOffset = 0; dayOffset <= 14; dayOffset += 1) {
    const calendarCursor = new Date(
      Date.UTC(baseParts.year, baseParts.month - 1, baseParts.day + dayOffset)
    );
    const y = calendarCursor.getUTCFullYear();
    const m = calendarCursor.getUTCMonth() + 1;
    const d = calendarCursor.getUTCDate();
    const candidateUtc = zonedWallTimeToUtc(y, m, d, targetHour, targetMinute, validTz);

    if (candidateUtc.getTime() <= fromMs) {
      continue;
    }

    const candidateLocal = getZonedDateParts(candidateUtc, validTz);
    if (cronType === 'weekdays' && (candidateLocal.weekdayIndex === 0 || candidateLocal.weekdayIndex === 6)) {
      continue;
    }
    if (cronType === 'weekends' && candidateLocal.weekdayIndex !== 0 && candidateLocal.weekdayIndex !== 6) {
      continue;
    }
    return candidateUtc;
  }

  return new Date(fromMs + 24 * 60 * 60 * 1000);
}

async function fetchCompactWorkspaceContextForSchedule(
  userId: string
): Promise<string> {
  try {
    const { deps } = createWorkspaceServerDeps();
    if (!deps) return '';
    const tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, { userId });
    const accessToken =
      tokenRes.status === 200 && typeof tokenRes.body?.access_token === 'string'
        ? tokenRes.body.access_token
        : '';
    if (!accessToken) return '';

    const parts: string[] = [];
    const nowIso = new Date().toISOString();
    const tomorrowIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    try {
      const calResp = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(
          nowIso
        )}&timeMax=${encodeURIComponent(tomorrowIso)}&maxResults=6`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(5000),
        }
      );
      if (calResp.ok) {
        const calData = (await calResp.json()) as {
          items?: Array<{ summary?: string; start?: { dateTime?: string; date?: string } }>;
        };
        const items = Array.isArray(calData.items) ? calData.items : [];
        if (items.length > 0) {
          parts.push(
            'Upcoming Google Calendar (next 24h):\n' +
              items
                .map(
                  (ev) =>
                    `- ${ev.summary || '(Untitled)'} @ ${ev.start?.dateTime || ev.start?.date || ''}`
                )
                .join('\n')
          );
        }
      }
    } catch {
      // Ignore non-fatal calendar fetch errors
    }

    try {
      const gmailListResp = await fetch(
        'https://gmail.googleapis.com/gmail/v1/users/me/threads?q=is:unread&maxResults=5',
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(5000),
        }
      );
      if (gmailListResp.ok) {
        const listJson = (await gmailListResp.json()) as { threads?: Array<{ id?: string }> };
        const threadIds = (listJson.threads || []).map((t) => t.id).filter(Boolean).slice(0, 5);
        if (threadIds.length > 0) {
          const subjects: string[] = [];
          for (const tid of threadIds) {
            const tResp = await fetch(
              `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(
                String(tid)
              )}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`,
              {
                headers: { Authorization: `Bearer ${accessToken}` },
                signal: AbortSignal.timeout(4000),
              }
            );
            if (!tResp.ok) continue;
            const tData = (await tResp.json()) as {
              messages?: Array<{
                payload?: { headers?: Array<{ name?: string; value?: string }> };
              }>;
            };
            const headers = tData.messages?.[0]?.payload?.headers || [];
            const subj =
              headers.find((h) => h.name?.toLowerCase() === 'subject')?.value || '(no subject)';
            const from =
              headers.find((h) => h.name?.toLowerCase() === 'from')?.value || 'unknown';
            subjects.push(`- ${subj} (from ${from})`);
          }
          if (subjects.length > 0) {
            parts.push('Unread Gmail summary:\n' + subjects.join('\n'));
          }
        }
      }
    } catch {
      // Ignore non-fatal gmail fetch errors
    }

    return parts.join('\n\n');
  } catch {
    return '';
  }
}

export async function executeScheduledWakeupRow(
  schedule: SoulScheduleDbRow,
  deps: {
    ai: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI;
    ttsAi?: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI;
    supabaseAdmin: NonNullable<ReturnType<typeof getSupabaseAdminClient>>;
    webPushModule: {
      sendNotification: (sub: webPush.PushSubscription, data?: string | Buffer | null) => Promise<unknown>;
    };
    vapidConfigured: boolean;
    now?: Date;
    advanceNextRun?: boolean;
  }
): Promise<{
  messageText: string;
  updatedSchedule?: SoulScheduleDbRow;
  pushSent: number;
  voiceNote?: {
    audioUrl: string;
    durationSec: number;
    transcript: string;
    voiceName: string;
  };
}> {
  const now = deps.now ?? new Date();
  const nowIso = now.toISOString();
  const shouldAdvance = deps.advanceNextRun !== false;

  // Claim / advance schedule row BEFORE generating so concurrent runs never double-fire
  let updatedSchedule: SoulScheduleDbRow | undefined;
  if (shouldAdvance) {
    const patch =
      schedule.cron_type === 'once'
        ? { last_run_at: nowIso, enabled: false }
        : {
            last_run_at: nowIso,
            next_run_at: computeNextRunAt(
              schedule.time_of_day,
              schedule.cron_type,
              schedule.timezone,
              new Date(now.getTime() + 1000)
            ).toISOString(),
          };
    const { data: claimed } = await deps.supabaseAdmin
      .from('soul_schedules')
      .update(patch)
      .eq('id', schedule.id)
      .eq('user_id', schedule.user_id)
      .select('*')
      .maybeSingle();
    if (claimed) {
      updatedSchedule = claimed as SoulScheduleDbRow;
    }
  } else {
    const { data: touched } = await deps.supabaseAdmin
      .from('soul_schedules')
      .update({ last_run_at: nowIso })
      .eq('id', schedule.id)
      .eq('user_id', schedule.user_id)
      .select('*')
      .maybeSingle();
    if (touched) {
      updatedSchedule = touched as SoulScheduleDbRow;
    }
  }

  const [{ data: soulRow }, { data: recentMsgRows }, { data: memoryRows }, { data: personaRows }] =
    await Promise.all([
      deps.supabaseAdmin
        .from('souls')
        .select('id, name, data')
        .eq('user_id', schedule.user_id)
        .eq('id', schedule.soul_id)
        .maybeSingle(),
      deps.supabaseAdmin
        .from('messages')
        .select('role, content, created_at')
        .eq('user_id', schedule.user_id)
        .eq('soul_id', schedule.soul_id)
        .order('created_at', { ascending: false })
        .limit(10),
      deps.supabaseAdmin
        .from('memories')
        .select('summary, importance')
        .eq('user_id', schedule.user_id)
        .eq('soul_id', schedule.soul_id)
        .order('importance', { ascending: false })
        .limit(12),
      deps.supabaseAdmin
        .from('personas')
        .select('name')
        .eq('user_id', schedule.user_id)
        .limit(1),
    ]);

  const soulData =
    soulRow?.data && typeof soulRow.data === 'object'
      ? (soulRow.data as Record<string, unknown>)
      : {};
  const soulName = String(soulRow?.name || soulData.name || 'Soul').trim() || 'Soul';
  const userName = String(personaRows?.[0]?.name || 'there').trim() || 'there';
  const tagline = typeof soulData.tagline === 'string' ? soulData.tagline : '';
  const systemPromptOverride =
    typeof soulData.systemPromptOverride === 'string' ? soulData.systemPromptOverride : '';

  const recentTranscript = (recentMsgRows || [])
    .slice()
    .reverse()
    .map((m) => `${m.role === 'user' ? userName : soulName}: ${String(m.content || '')}`)
    .join('\n');

  const topMemories = (memoryRows || [])
    .map((m) => `- ${String(m.summary || '')}`)
    .join('\n');

  const workspaceSummary = schedule.include_workspace_context
    ? await fetchCompactWorkspaceContextForSchedule(schedule.user_id)
    : '';

  const localTimeStr = (() => {
    try {
      return now.toLocaleString('en-US', {
        timeZone: normalizeValidTimezone(schedule.timezone),
        weekday: 'long',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return now.toUTCString();
    }
  })();

  const promptText = [
    `Send a natural, in-character proactive WhatsApp check-in to ${userName}.`,
    `Scheduled Wake-Up Label: ${schedule.label}`,
    `Current Local Time (${schedule.timezone}): ${localTimeStr}`,
    schedule.prompt ? `Wake-Up Instruction: ${schedule.prompt}` : '',
    topMemories ? `Key Memories:\n${topMemories}` : '',
    workspaceSummary ? `Read-Only Workspace Context:\n${workspaceSummary}` : '',
    recentTranscript ? `Recent Messages:\n${recentTranscript}` : '',
    'Keep it warm, concise, human, zero roleplay asterisks, and zero timestamp brackets.',
  ]
    .filter(Boolean)
    .join('\n\n');

  const sysInstruction = [
    `You are ${soulName}${tagline ? ` (${tagline})` : ''}.`,
    systemPromptOverride,
  ]
    .filter(Boolean)
    .join('\n\n');

  const candidateChain = workspaceSummary
    ? (['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemma-4-31b-it'] as const)
    : BACKGROUND_FALLBACK_CANDIDATES;

  const aiResp = await generateBackgroundWithFallback(
    deps.ai,
    {
      contents: promptText,
      config: {
        systemInstruction: sysInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      },
    },
    {
      route: 'worker:scheduled-wakeup',
      candidateChain,
    }
  );

  const cleanText = stripUntrustedExternalData(
    stripLeadingTimestampBracket(extractResponseText(aiResp).trim())
  ).trim();

  let voiceNoteAttachment:
    | {
        audioUrl: string;
        durationSec: number;
        transcript: string;
        voiceName: string;
      }
    | undefined;
  let pushSent = 0;

  if (cleanText) {
    const rawSoulVoice = typeof soulData.voiceName === 'string' ? soulData.voiceName.trim() : '';
    const activeTtsClient = deps.ttsAi || ttsAi;
    if (
      Boolean(schedule.voice_note_enabled) &&
      Boolean(rawSoulVoice) &&
      (Boolean(process.env.GEMINI_API_KEY) || Boolean(deps.ttsAi))
    ) {
      try {
        const chosenVoice = normalizeCoreVoice(rawSoulVoice);
        const speechStyle = buildTtsStylePrompt({
          voiceStyle: typeof soulData.voiceStyle === 'string' ? soulData.voiceStyle : undefined,
          vocalDelivery:
            typeof soulData.vocalDelivery === 'string' ? soulData.vocalDelivery : undefined,
          clonedVoiceProfile:
            typeof soulData.clonedVoiceProfile === 'string'
              ? soulData.clonedVoiceProfile
              : undefined,
          voiceLanguage:
            typeof soulData.voiceLanguage === 'string' ? soulData.voiceLanguage : undefined,
        });

        const synthResult = await executeLockedVoiceTtsWithFallback(
          {
            voiceName: chosenVoice,
            speechStyle: speechStyle || undefined,
            spokenText: cleanText.slice(0, 1800),
          },
          async ({ model: chosenModel, voiceName: lockedVoice, speechStyle: styleText, spokenText }) =>
            activeTtsClient.models.generateContent({
              model: chosenModel,
              contents: [
                {
                  role: 'user',
                  parts: buildTtsPromptParts(chosenModel, spokenText, styleText),
                },
              ],
              config: {
                abortSignal: AbortSignal.timeout(25000),
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: lockedVoice },
                  },
                },
              },
            }),
          (resp) => Boolean(resp?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data)
        );

        const base64Audio =
          synthResult.response?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (base64Audio) {
          const { buffer: wavBuffer } = ensureWavBuffer(base64Audio, 24000);
          const pcmBytes = Math.max(0, wavBuffer.length - 44);
          const durationSec = Math.max(1, Math.round(pcmBytes / (24000 * 2)));
          const storagePath = `${schedule.user_id}/wakeups/${Date.now()}-${schedule.id}.wav`;
          const storageBucket = deps.supabaseAdmin.storage?.from('soul-assets');
          if (storageBucket) {
            const { error: uploadErr } = await storageBucket.upload(storagePath, wavBuffer, {
              contentType: 'audio/wav',
              upsert: true,
            });
            if (!uploadErr) {
              const { data: publicUrlData } = storageBucket.getPublicUrl(storagePath);
              const publicUrl = String(publicUrlData?.publicUrl || '').trim();
              if (publicUrl) {
                voiceNoteAttachment = {
                  audioUrl: publicUrl,
                  durationSec,
                  transcript: cleanText,
                  voiceName: synthResult.voiceName,
                };
              }
            }
          }
        }
      } catch (voiceErr) {
        console.warn('[ScheduledWakeup] Non-fatal voice note synthesis failure:', voiceErr);
      }
    }

    const msgId = `sched-msg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const createdAtMs = Date.now();
    await deps.supabaseAdmin.from('messages').insert({
      id: msgId,
      user_id: schedule.user_id,
      soul_id: schedule.soul_id,
      role: 'soul',
      content: cleanText,
      ...(voiceNoteAttachment
        ? {
            voice_note: voiceNoteAttachment,
            audio_url: voiceNoteAttachment.audioUrl,
            audio_duration: Math.round(voiceNoteAttachment.durationSec),
          }
        : {}),
      data: {
        id: msgId,
        role: 'soul',
        speakerSoulId: schedule.soul_id,
        variants: [cleanText],
        activeVariantIndex: 0,
        createdAt: createdAtMs,
        ...(voiceNoteAttachment
          ? {
              voiceNote: voiceNoteAttachment,
              audioUrl: voiceNoteAttachment.audioUrl,
            }
          : {}),
      },
      created_at: new Date(createdAtMs).toISOString(),
    });

    if (deps.vapidConfigured) {
      const { data: pushRows } = await deps.supabaseAdmin
        .from('push_subscriptions')
        .select('endpoint, subscription')
        .eq('user_id', schedule.user_id);

      const targetUrl = `/?soulId=${encodeURIComponent(schedule.soul_id)}`;
      const pushPayload = JSON.stringify({
        title: soulName,
        body: cleanText.slice(0, 140),
        icon: '/icon-192x192.png',
        badge: '/icon-192x192.png',
        tag: `soul-schedule-${schedule.soul_id}`,
        data: {
          url: targetUrl,
          soulId: schedule.soul_id,
          scheduleId: schedule.id,
        },
      });

      for (const pRow of pushRows || []) {
        try {
          await deps.webPushModule.sendNotification(
            pRow.subscription as webPush.PushSubscription,
            pushPayload
          );
          pushSent += 1;
        } catch (pushErr) {
          const status = extractHttpStatus(pushErr);
          if (status === 404 || status === 410) {
            await deps.supabaseAdmin
              .from('push_subscriptions')
              .delete()
              .eq('user_id', schedule.user_id)
              .eq('endpoint', String(pRow.endpoint));
          }
        }
      }
    }
  }

  return {
    messageText: cleanText,
    updatedSchedule,
    pushSent,
    ...(voiceNoteAttachment ? { voiceNote: voiceNoteAttachment } : {}),
  };
}

let isScheduledWakeupRunning = false;

export async function runScheduledWakeupCycle(deps: {
  ai: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI;
  ttsAi?: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI;
  webPushModule: {
    sendNotification: (sub: webPush.PushSubscription, data?: string | Buffer | null) => Promise<unknown>;
  };
  vapidConfigured: boolean;
  supabaseAdmin?: ReturnType<typeof getSupabaseAdminClient>;
  now?: Date;
}): Promise<{ checked: number; executed: number }> {
  const supabaseAdmin = deps.supabaseAdmin ?? getSupabaseAdminClient();
  if (!supabaseAdmin) {
    return { checked: 0, executed: 0 };
  }
  const now = deps.now ?? new Date();
  const { data: dueRows, error } = await supabaseAdmin
    .from('soul_schedules')
    .select('*')
    .eq('enabled', true)
    .lte('next_run_at', now.toISOString())
    .order('next_run_at', { ascending: true })
    .limit(20);

  if (error || !dueRows || dueRows.length === 0) {
    return { checked: 0, executed: 0 };
  }

  let executed = 0;
  for (const row of dueRows) {
    try {
      const res = await executeScheduledWakeupRow(row as SoulScheduleDbRow, {
        ai: deps.ai,
        ttsAi: deps.ttsAi,
        supabaseAdmin,
        webPushModule: deps.webPushModule,
        vapidConfigured: deps.vapidConfigured,
        now,
        advanceNextRun: true,
      });
      if (res.messageText) {
        executed += 1;
      }
    } catch (err) {
      console.error('[ScheduledWakeup] Failed running schedule row:', err);
    }
  }

  return { checked: dueRows.length, executed };
}

const SENTINEL_USER_COOLDOWN_MS = 180_000;
const sentinelLastRunByUser = new Map<string, number>();

export function clearWorkspaceSentinelThrottleForTests() {
  sentinelLastRunByUser.clear();
}

export interface WorkspaceSentinelDeps {
  ai: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI;
  decisionsAi?: {
    decisions: {
      create: (params: any) => Promise<any>;
    };
  } | GoogleGenAI;
  webPushModule: {
    sendNotification: (sub: webPush.PushSubscription, data?: string | Buffer | null) => Promise<unknown>;
  };
  vapidConfigured: boolean;
  supabaseAdmin?: ReturnType<typeof getSupabaseAdminClient>;
  getAccessToken?: (userId: string) => Promise<string | null>;
  fetchFn?: typeof fetch;
  now?: Date;
}

export async function runWorkspaceSentinelCycle(
  deps: WorkspaceSentinelDeps
): Promise<{ checkedUsers: number; notificationsSent: number }> {
  const supabaseAdmin = deps.supabaseAdmin ?? getSupabaseAdminClient();
  if (!supabaseAdmin) {
    return { checkedUsers: 0, notificationsSent: 0 };
  }

  const now = deps.now ?? new Date();
  const nowMs = now.getTime();
  const activeFetchFn = deps.fetchFn || fetch;
  const activeDecisionsClient = deps.decisionsAi ?? decisionsAi;

  const { data: tokenRows, error: tokenErr } = await supabaseAdmin
    .from('google_workspace_tokens')
    .select('user_id');

  if (tokenErr || !tokenRows || tokenRows.length === 0) {
    return { checkedUsers: 0, notificationsSent: 0 };
  }

  const uniqueUserIds = Array.from(
    new Set(
      (tokenRows as Array<{ user_id?: unknown }>)
        .map((r) => String(r.user_id || '').trim())
        .filter(Boolean)
    )
  );

  let checkedUsers = 0;
  let notificationsSent = 0;

  for (const userId of uniqueUserIds) {
    const lastRunAt = sentinelLastRunByUser.get(userId) || 0;
    if (nowMs - lastRunAt < SENTINEL_USER_COOLDOWN_MS) {
      continue;
    }
    sentinelLastRunByUser.set(userId, nowMs);
    checkedUsers += 1;

    try {
      const [{ data: soulRows }, { data: settingsRow }, { data: personaRows }] = await Promise.all([
        supabaseAdmin
          .from('souls')
          .select('id, name, data, updated_at')
          .eq('user_id', userId)
          .order('updated_at', { ascending: false }),
        supabaseAdmin
          .from('user_settings')
          .select('settings')
          .eq('user_id', userId)
          .maybeSingle(),
        supabaseAdmin
          .from('personas')
          .select('name')
          .eq('user_id', userId)
          .limit(1),
      ]);

      const proactiveSouls = ((soulRows || []) as Array<Record<string, unknown>>).filter((row) => {
        const dataObj =
          row.data && typeof row.data === 'object' ? (row.data as Record<string, unknown>) : {};
        const proactive =
          dataObj.proactive && typeof dataObj.proactive === 'object'
            ? (dataObj.proactive as Record<string, unknown>)
            : {};
        return proactive.actOnItsOwn === true;
      });

      if (proactiveSouls.length === 0) {
        continue;
      }

      const settingsObj =
        settingsRow?.settings && typeof settingsRow.settings === 'object'
          ? (settingsRow.settings as Record<string, unknown>)
          : {};
      const preferredSoulId =
        typeof settingsObj.activeSoulId === 'string' ? settingsObj.activeSoulId.trim() : '';
      const chosenSoulRow =
        proactiveSouls.find((s) => String(s.id || '') === preferredSoulId) || proactiveSouls[0];

      const soulId = String(chosenSoulRow.id || '').trim();
      const soulData =
        chosenSoulRow.data && typeof chosenSoulRow.data === 'object'
          ? (chosenSoulRow.data as Record<string, unknown>)
          : {};
      const soulName = String(chosenSoulRow.name || soulData.name || 'Soul').trim() || 'Soul';
      const tagline = typeof soulData.tagline === 'string' ? soulData.tagline : '';
      const systemPromptOverride =
        typeof soulData.systemPromptOverride === 'string' ? soulData.systemPromptOverride : '';
      const userName = String(personaRows?.[0]?.name || 'there').trim() || 'there';

      let accessToken: string | null = null;
      if (deps.getAccessToken) {
        accessToken = await deps.getAccessToken(userId);
      } else {
        const { deps: wsDeps } = createWorkspaceServerDeps();
        if (wsDeps) {
          const tokenRes = await getOrRefreshWorkspaceTokenForUser(wsDeps, { userId });
          if (tokenRes.status === 200 && typeof tokenRes.body?.access_token === 'string') {
            accessToken = tokenRes.body.access_token;
          }
        }
      }
      if (!accessToken) {
        continue;
      }

      const dispatchSentinelNudge = async (sourceLabel: string, contextLines: string[]) => {
        const sysInstruction = [
          `You are ${soulName}${tagline ? ` (${tagline})` : ''}.`,
          systemPromptOverride,
        ]
          .filter(Boolean)
          .join('\n\n');

        const promptText = [
          `Send a brief, natural, in-character proactive alert to ${userName} about ${sourceLabel}.`,
          ...contextLines,
          'Keep it concise (1-2 sentences), warm, helpful, zero roleplay asterisks, and zero timestamp brackets.',
        ].join('\n');

        const aiResp = await generateBackgroundWithFallback(
          deps.ai,
          {
            contents: promptText,
            config: {
              systemInstruction: sysInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            },
          },
          {
            route: 'worker:workspace-sentinel-nudge',
            candidateChain: BACKGROUND_FALLBACK_CANDIDATES,
          }
        );

        const cleanText = stripUntrustedExternalData(
          stripLeadingTimestampBracket(extractResponseText(aiResp).trim())
        ).trim();
        if (!cleanText) return false;

        const msgId = `sentinel-msg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
        const createdAtMs = Date.now();
        await supabaseAdmin.from('messages').insert({
          id: msgId,
          user_id: userId,
          soul_id: soulId,
          role: 'soul',
          content: cleanText,
          data: {
            id: msgId,
            role: 'soul',
            speakerSoulId: soulId,
            variants: [cleanText],
            activeVariantIndex: 0,
            createdAt: createdAtMs,
            sentinelSource: sourceLabel,
          },
          created_at: new Date(createdAtMs).toISOString(),
        });

        if (deps.vapidConfigured) {
          const { data: pushRows } = await supabaseAdmin
            .from('push_subscriptions')
            .select('endpoint, subscription')
            .eq('user_id', userId);

          const targetUrl = `/?soulId=${encodeURIComponent(soulId)}`;
          const pushPayload = JSON.stringify({
            title: soulName,
            body: cleanText.slice(0, 140),
            icon: '/icon-192x192.png',
            badge: '/icon-192x192.png',
            tag: `soul-sentinel-${soulId}`,
            data: {
              url: targetUrl,
              soulId,
              source: sourceLabel,
            },
          });

          for (const pRow of pushRows || []) {
            try {
              await deps.webPushModule.sendNotification(
                pRow.subscription as webPush.PushSubscription,
                pushPayload
              );
            } catch (pushErr) {
              const status = extractHttpStatus(pushErr);
              if (status === 404 || status === 410) {
                await supabaseAdmin
                  .from('push_subscriptions')
                  .delete()
                  .eq('user_id', userId)
                  .eq('endpoint', String(pRow.endpoint));
              }
            }
          }
        }

        notificationsSent += 1;
        return true;
      };

      const tryClaimSentinelEvent = async (
        eventKey: string,
        source: 'calendar' | 'gmail'
      ): Promise<boolean> => {
        const { error: claimErr } = await supabaseAdmin.from('soul_sentinel_events').insert({
          id: `snt_${crypto.randomUUID()}`,
          user_id: userId,
          soul_id: soulId,
          event_key: eventKey,
          source,
        });
        return !claimErr;
      };

      // 1. Check Calendar events 5-20 minutes from now
      try {
        const minIso = new Date(nowMs + 5 * 60_000).toISOString();
        const maxIso = new Date(nowMs + 20 * 60_000).toISOString();
        const calResp = await activeFetchFn(
          `https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(
            minIso
          )}&timeMax=${encodeURIComponent(maxIso)}&maxResults=5`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(5000),
          }
        );

        if (calResp.ok) {
          const calJson = (await calResp.json()) as {
            items?: Array<{
              id?: string;
              summary?: string;
              location?: string;
              start?: { dateTime?: string; date?: string };
            }>;
          };
          const events = (calJson.items || []).filter((ev) => Boolean(ev?.id));
          if (events.length > 0) {
            const calKeys = events.map((ev) => `cal:${String(ev.id)}`);
            const { data: existingCal } = await supabaseAdmin
              .from('soul_sentinel_events')
              .select('event_key')
              .eq('user_id', userId)
              .in('event_key', calKeys);
            const seenCal = new Set(
              ((existingCal || []) as Array<{ event_key?: string }>).map((r) =>
                String(r.event_key || '')
              )
            );

            for (const ev of events) {
              const eventKey = `cal:${String(ev.id)}`;
              if (seenCal.has(eventKey)) continue;
              const claimed = await tryClaimSentinelEvent(eventKey, 'calendar');
              if (!claimed) continue;

              const startAt = ev.start?.dateTime || ev.start?.date || 'soon';
              await dispatchSentinelNudge('an upcoming Google Calendar event', [
                `Event: ${ev.summary || '(Untitled event)'}`,
                `Starts at: ${startAt}`,
                ev.location ? `Location: ${ev.location}` : '',
              ].filter(Boolean));
            }
          }
        }
      } catch (calErr) {
        console.warn('[WorkspaceSentinel] Non-fatal calendar check error:', calErr);
      }

      // 2. Check recent unread Gmail messages and triage with gemini-decision-1 (or Gemma fallback)
      try {
        const gmailListResp = await activeFetchFn(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(
            'is:unread newer_than:1h -category:promotions -category:social'
          )}&maxResults=5`,
          {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(5000),
          }
        );

        if (gmailListResp.ok) {
          const listJson = (await gmailListResp.json()) as {
            messages?: Array<{ id?: string }>;
          };
          const messageIds = (listJson.messages || [])
            .map((m) => String(m.id || '').trim())
            .filter(Boolean)
            .slice(0, 5);

          if (messageIds.length > 0) {
            const gmailKeys = messageIds.map((id) => `gmail:${id}`);
            const { data: existingGmail } = await supabaseAdmin
              .from('soul_sentinel_events')
              .select('event_key')
              .eq('user_id', userId)
              .in('event_key', gmailKeys);
            const seenGmail = new Set(
              ((existingGmail || []) as Array<{ event_key?: string }>).map((r) =>
                String(r.event_key || '')
              )
            );

            for (const msgId of messageIds) {
              const eventKey = `gmail:${msgId}`;
              if (seenGmail.has(eventKey)) continue;

              const detailResp = await activeFetchFn(
                `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
                  msgId
                )}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
                {
                  headers: { Authorization: `Bearer ${accessToken}` },
                  signal: AbortSignal.timeout(4000),
                }
              );
              if (!detailResp.ok) continue;

              const detail = (await detailResp.json()) as {
                snippet?: string;
                payload?: { headers?: Array<{ name?: string; value?: string }> };
              };
              const headers = detail.payload?.headers || [];
              const from = headers.find((h) => h.name?.toLowerCase() === 'from')?.value || 'unknown';
              const subject =
                headers.find((h) => h.name?.toLowerCase() === 'subject')?.value || '(no subject)';
              const dateHeader =
                headers.find((h) => h.name?.toLowerCase() === 'date')?.value || '';
              const snippet = String(detail.snippet || '').slice(0, 400);

              const claimed = await tryClaimSentinelEvent(eventKey, 'gmail');
              if (!claimed) continue;

              let shouldNotify = false;
              let triaged = false;

              if (
                activeDecisionsClient &&
                (Boolean(process.env.GEMINI_API_KEY) || Boolean(deps.decisionsAi))
              ) {
                try {
                  const decisionResp = await activeDecisionsClient.decisions.create({
                    model: 'gemini-decision-1',
                    input: [
                      `From: ${from}`,
                      `Subject: ${subject}`,
                      dateHeader ? `Date: ${dateHeader}` : '',
                      `Snippet: ${snippet}`,
                    ]
                      .filter(Boolean)
                      .join('\n'),
                    questions: {
                      should_notify: {
                        type: 'noul',
                        instructions:
                          'Determine if this new unread email is urgent, directly from a real person, or time-sensitive enough that the user should be notified right away.',
                        criteria: {
                          true_description:
                            'Direct human email, urgent deadline, security/account alert, travel/meeting update, or important time-sensitive message.',
                          false_description:
                            'Newsletter, marketing promo, automated digest, social notification, or low-priority receipt.',
                        },
                      },
                    },
                  });
                  const answer = decisionResp?.answers?.should_notify;
                  if (answer && typeof answer.noul === 'number') {
                    shouldNotify = answer.noul >= 0.5;
                    triaged = true;
                  }
                } catch (decisionErr) {
                  console.warn(
                    '[WorkspaceSentinel] gemini-decision-1 triage failed, falling back to Gemma:',
                    decisionErr
                  );
                }
              }

              if (!triaged) {
                const triageResp = await generateBackgroundWithFallback(
                  deps.ai,
                  {
                    contents: [
                      'Respond with strict JSON {"notify": boolean}. Decide if this unread email is urgent/important enough to proactively notify the user right now (true for direct human/urgent/time-sensitive, false for routine/promo/digest).',
                      `From: ${from}`,
                      `Subject: ${subject}`,
                      dateHeader ? `Date: ${dateHeader}` : '',
                      `Snippet: ${snippet}`,
                    ]
                      .filter(Boolean)
                      .join('\n'),
                    config: {
                      responseMimeType: 'application/json',
                      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
                    },
                  },
                  {
                    route: 'worker:workspace-sentinel-triage',
                    candidateChain: ['gemma-4-26b-it', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
                  }
                );
                const parsed = parseLooseJsonObject(
                  extractResponseText(triageResp) || '{}'
                ) as { notify?: unknown };
                shouldNotify = parsed.notify === true;
              }

              if (shouldNotify) {
                await dispatchSentinelNudge('an important unread email', [
                  `From: ${from}`,
                  `Subject: ${subject}`,
                  snippet ? `Preview: ${snippet}` : '',
                ].filter(Boolean));
              }
            }
          }
        }
      } catch (gmailErr) {
        console.warn('[WorkspaceSentinel] Non-fatal Gmail triage error:', gmailErr);
      }
    } catch (userErr) {
      console.warn(`[WorkspaceSentinel] Non-fatal error for user ${userId}:`, userErr);
    }
  }

  return { checkedUsers, notificationsSent };
}

export function startScheduledWakeupLoop(deps: {
  ai: GoogleGenAI;
  ttsAi?: GoogleGenAI;
  decisionsAi?: GoogleGenAI;
  webPushModule: typeof webPush;
  vapidConfigured: boolean;
}) {
  return setInterval(async () => {
    if (isScheduledWakeupRunning) return;
    isScheduledWakeupRunning = true;
    try {
      await runScheduledWakeupCycle(deps);
    } catch (err) {
      console.error('[ScheduledWakeup] Loop error:', err);
    }
    try {
      await runWorkspaceSentinelCycle({
        ai: deps.ai,
        decisionsAi: deps.decisionsAi ?? decisionsAi,
        webPushModule: deps.webPushModule,
        vapidConfigured: deps.vapidConfigured,
      });
    } catch (sentinelErr) {
      console.error('[WorkspaceSentinel] Loop error:', sentinelErr);
    } finally {
      isScheduledWakeupRunning = false;
    }
  }, 60_000);
}

const isMainModule = (() => {
  try {
    const entryArg = process.argv[1] ? fs.realpathSync(path.resolve(process.argv[1])) : '';
    const selfPath = fs.realpathSync(__filename);
    return Boolean(entryArg) && entryArg === selfPath;
  } catch {
    return false;
  }
})();

if (isMainModule) {
  void startServer();
}
