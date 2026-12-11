import type { ContentListUnion, GenerateContentConfig, GenerateContentResponse, GoogleGenAI } from '@google/genai';
import {
  BACKGROUND_FALLBACK_CANDIDATES,
  CHAT_FALLBACK_CANDIDATES,
  FAST_GEMINI_FALLBACK_CANDIDATES,
  isExcludedLegacyModel,
} from '../constants/modelRegistry.ts';
import { unwrapApiErrorMessage } from './retryEngine.ts';
import { isFatalAuthError } from './ttsModelFallback.ts';

export const GEMINI_FALLBACK_CANDIDATES = FAST_GEMINI_FALLBACK_CANDIDATES;
export const GEMINI_CHAT_FALLBACK_CANDIDATES = CHAT_FALLBACK_CANDIDATES;
export const GEMINI_BACKGROUND_FALLBACK_CANDIDATES = BACKGROUND_FALLBACK_CANDIDATES;

export type GeminiFallbackCandidate = (typeof GEMINI_FALLBACK_CANDIDATES)[number];

let cachedWorkingGeminiModel: string | null = null;

export function getCachedWorkingGeminiModel(): string | null {
  return cachedWorkingGeminiModel;
}

export function setCachedWorkingGeminiModel(model: string | null): void {
  cachedWorkingGeminiModel =
    model && !isExcludedLegacyModel(model) ? model : null;
}

export function clearCachedWorkingGeminiModelForTests(): void {
  cachedWorkingGeminiModel = null;
}

export interface GeminiFallbackOptions {
  route?: string;
  preferredModel?: string | null;
  candidateChain?: readonly string[];
  signal?: AbortSignal;
  temperature?: number;
  onModelSuccess?: (model: string) => void;
  onModelFailure?: (model: string, err?: unknown) => void;
  ignoreCache?: boolean;
}

export interface GeminiFallbackPayload {
  contents: ContentListUnion | unknown;
  config?: GenerateContentConfig | Record<string, unknown>;
  model?: string;
  [key: string]: unknown;
}

export class GeminiFallbackAllFailedError extends Error {
  status: number;
  upstreamStatus: number;
  route: string;
  modelChain: string[];

  constructor(
    message: string,
    status = 502,
    upstreamStatus = 502,
    route = 'unknown',
    modelChain: string[] = []
  ) {
    super(message);
    this.name = 'GeminiFallbackAllFailedError';
    this.status = status;
    this.upstreamStatus = upstreamStatus;
    this.route = route;
    this.modelChain = modelChain;
  }
}

export function extractHttpStatus(err: unknown): number {
  if (!err || typeof err !== 'object') return 0;
  return Number(
    (err as { status?: unknown; statusCode?: unknown; httpStatus?: unknown; code?: unknown }).status ??
      (err as { statusCode?: unknown }).statusCode ??
      (err as { httpStatus?: unknown }).httpStatus ??
      (typeof (err as { code?: unknown }).code === 'number' ? (err as { code?: number }).code : 0) ??
      0
  );
}

export function isRetryableGeminiFallbackError(err: unknown): boolean {
  if (!err) return false;
  if (isFatalAuthError(err)) return false;

  const status = extractHttpStatus(err);
  if (
    status === 404 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  ) {
    return true;
  }

  const msg = err instanceof Error ? err.message : String(err);
  return /\b(404|429|500|502|503|504)\b|NOT_FOUND|RESOURCE_EXHAUSTED|UNAVAILABLE|INTERNAL|DEADLINE_EXCEEDED|not[ _]?found|rate[ _-]?limit|quota|high demand|overloaded/i.test(
    msg
  );
}

export function buildGeminiCandidateChain(
  preferredModel?: string | null,
  useCache = true,
  candidateChain: readonly string[] = GEMINI_FALLBACK_CANDIDATES
): string[] {
  const workingCached = useCache ? cachedWorkingGeminiModel : null;
  const rawPreferred =
    typeof preferredModel === 'string' && preferredModel.trim() ? preferredModel.trim() : null;

  const cleanPreferred =
    rawPreferred && !isExcludedLegacyModel(rawPreferred) ? rawPreferred : null;

  const ordered: string[] = [];

  if (workingCached && candidateChain.includes(workingCached)) {
    ordered.push(workingCached);
    if (cleanPreferred && cleanPreferred !== workingCached) {
      ordered.push(cleanPreferred);
    }
  } else if (cleanPreferred) {
    ordered.push(cleanPreferred);
  }

  for (const candidate of candidateChain) {
    if (!ordered.includes(candidate)) {
      ordered.push(candidate);
    }
  }

  return ordered.filter((m) => !isExcludedLegacyModel(m));
}

export async function generateGeminiWithFallback(
  ai: { models: { generateContent: (params: any) => Promise<any> } } | GoogleGenAI,
  payload: GeminiFallbackPayload | Record<string, unknown> | string,
  options?: GeminiFallbackOptions
): Promise<GenerateContentResponse & { modelUsed: string }> {
  const route = options?.route || 'unknown';
  const preferredModel =
    options?.preferredModel ||
    (typeof payload === 'object' && payload !== null && 'model' in payload
      ? (payload as { model?: string }).model
      : undefined);

  const modelsToTry = buildGeminiCandidateChain(
    preferredModel,
    !options?.ignoreCache,
    options?.candidateChain || GEMINI_FALLBACK_CANDIDATES
  );

  let contents: unknown;
  let baseConfig: Record<string, unknown> = {};

  if (typeof payload === 'string') {
    contents = payload;
  } else if (typeof payload === 'object' && payload !== null) {
    contents = (payload as { contents?: unknown }).contents ?? payload;
    if (
      'config' in payload &&
      typeof (payload as { config?: unknown }).config === 'object' &&
      (payload as { config?: unknown }).config !== null
    ) {
      baseConfig = { ...(payload as { config: Record<string, unknown> }).config };
    }
  }

  if (typeof options?.temperature === 'number') {
    baseConfig.temperature = options.temperature;
  }
  if (options?.signal) {
    baseConfig.abortSignal = options.signal;
  }

  let lastErr: unknown = null;
  let lastStatus = 0;

  for (const modelName of modelsToTry) {
    if (options?.signal?.aborted) {
      throw new Error('Request was aborted.');
    }

    const supportsThinkingLevel =
      modelName.startsWith('gemini-3') || modelName.startsWith('gemini-4');
    const supportsMinimalThinking =
      modelName === 'gemini-3.5-flash-lite' ||
      modelName === 'gemini-3.1-flash-lite' ||
      modelName === 'gemini-3-flash' ||
      modelName === 'gemini-3-flash-preview';
    const modelConfig: Record<string, unknown> = { ...baseConfig };
    if (!supportsThinkingLevel && 'thinkingConfig' in modelConfig) {
      delete modelConfig.thinkingConfig;
    } else if (
      supportsThinkingLevel &&
      !supportsMinimalThinking &&
      modelConfig.thinkingConfig &&
      typeof modelConfig.thinkingConfig === 'object' &&
      (modelConfig.thinkingConfig as { thinkingLevel?: unknown }).thinkingLevel === 'MINIMAL'
    ) {
      if (modelName.startsWith('gemini-4')) {
        delete modelConfig.thinkingConfig;
      } else {
        modelConfig.thinkingConfig = {
          ...(modelConfig.thinkingConfig as Record<string, unknown>),
          thinkingLevel: 'LOW',
        };
      }
    }

    try {
      const response = await ai.models.generateContent({
        model: modelName,
        contents: contents as ContentListUnion,
        ...(Object.keys(modelConfig).length > 0
          ? { config: modelConfig as GenerateContentConfig }
          : {}),
      });

      const extractedText = (response?.text ?? '').trim();
      const parts = response?.candidates?.[0]?.content?.parts;
      const hasUsablePartData =
        Array.isArray(parts) &&
        parts.some(
          (p: { text?: string; thought?: boolean; inlineData?: unknown }) =>
            (!p?.thought && typeof p?.text === 'string' && p.text.trim().length > 0) ||
            Boolean(p?.inlineData)
        );

      if (!extractedText && !hasUsablePartData) {
        throw new Error(`Gemini model (${modelName}) returned an empty response.`);
      }

      cachedWorkingGeminiModel = modelName;
      options?.onModelSuccess?.(modelName);

      return Object.assign(response, { modelUsed: modelName });
    } catch (err) {
      if (options?.signal?.aborted) {
        throw err;
      }
      if (isFatalAuthError(err)) {
        throw err;
      }

      lastErr = err;
      lastStatus = extractHttpStatus(err) || 502;
      options?.onModelFailure?.(modelName, err);

      if (cachedWorkingGeminiModel === modelName) {
        cachedWorkingGeminiModel = null;
      }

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
        : String(lastErr || 'All Gemini model candidates failed');
  const unwrapped = unwrapApiErrorMessage(rawMsg).trim();
  const errorMessage = unwrapped || rawMsg.trim() || 'All Gemini model candidates failed';

  console.error(
    `[GeminiFallback] Route: ${route} | Upstream status: ${lastStatus} | Error: ${errorMessage} | Tried candidates: ${modelsToTry.join(', ')}`
  );

  throw new GeminiFallbackAllFailedError(
    errorMessage,
    502,
    lastStatus,
    route,
    modelsToTry
  );
}
