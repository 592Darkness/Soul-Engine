import { normalizeCoreVoice } from '../constants/geminiVoices.ts';
import { normalizeTtsModel } from '../constants/modelRegistry.ts';

export const VOICE_NOTE_PRIMARY_TTS_MODEL = 'gemini-2.5-flash-preview-tts';
export const VOICE_NOTE_FALLBACK_TTS_MODEL = 'gemini-2.5-pro-preview-tts';

export const VOICE_NOTE_TTS_CANDIDATE_MODELS: readonly string[] = [
  'gemini-2.5-flash-preview-tts',
  'gemini-2.5-pro-preview-tts',
  'gemini-2.5-flash',
] as const;

let cachedWorkingTtsModel: string | null = null;

export function getCachedWorkingTtsModel(): string | null {
  return cachedWorkingTtsModel;
}

export function clearCachedWorkingTtsModelForTests(): void {
  cachedWorkingTtsModel = null;
}

export function isRateLimitOrQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return /429|503|RESOURCE_EXHAUSTED|UNAVAILABLE|quota|rate[_\s-]*limit|high demand|overloaded/i.test(
      String(err || '')
    );
  }
  const rec = err as { status?: number; code?: number; message?: string };
  if (rec.status === 429 || rec.code === 429 || rec.status === 503 || rec.code === 503) return true;
  const msg = rec.message || String(err);
  return /\b(429|503)\b|RESOURCE_EXHAUSTED|UNAVAILABLE|rate[_\s-]*limit|quota|high demand|overloaded/i.test(
    msg
  );
}

export function isModelNotFoundOrUnsupportedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return /\b404\b|NOT_FOUND|is not found|not supported for generateContent|unsupported model/i.test(
      String(err || '')
    );
  }
  const rec = err as { status?: number; statusCode?: number; code?: number | string; message?: string };
  const numericStatus = Number(rec.status ?? rec.statusCode ?? rec.code ?? 0);
  if (numericStatus === 404 || String(rec.code || '').toUpperCase() === 'NOT_FOUND') {
    return true;
  }
  const msg = rec.message || String(err);
  return /\b404\b|NOT_FOUND|is not found|not supported for generateContent|unsupported model/i.test(
    msg
  );
}

export function isFatalAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /PERMISSION_DENIED|API_KEY_INVALID|\b403\b|\b401\b/i.test(msg);
}

export interface LockedVoiceSynthInput {
  voiceName?: string;
  speechStyle?: string;
  spokenText: string;
  preferredModel?: string;
}

export interface LockedVoiceSynthResult<T> {
  modelUsed: string;
  voiceName: string;
  response: T;
}

export function buildTtsCandidateModelList(
  preferredModel?: string,
  useCache = true
): string[] {
  const rawPreferred = typeof preferredModel === 'string' && preferredModel.trim()
    ? normalizeTtsModel(preferredModel)
    : undefined;
  const workingCached = useCache ? cachedWorkingTtsModel : null;
  const ordered: string[] = [];

  if (rawPreferred && rawPreferred !== VOICE_NOTE_PRIMARY_TTS_MODEL) {
    ordered.push(rawPreferred);
    if (workingCached) ordered.push(workingCached);
  } else {
    if (workingCached) ordered.push(workingCached);
    if (rawPreferred) ordered.push(rawPreferred);
  }

  for (const candidate of VOICE_NOTE_TTS_CANDIDATE_MODELS) {
    ordered.push(candidate);
  }

  return Array.from(new Set(ordered.filter(Boolean)));
}

export function buildTtsPromptParts(
  model: string,
  spokenText: string,
  speechStyle?: string
): Array<{ text: string; speechMetadata?: { style: string } }> {
  const cleanText = spokenText.trim();
  const cleanStyle = speechStyle?.trim();
  // Gemini 2.5 TTS & Flash models do not accept the 3.8 speechMetadata Part field.
  if (/^gemini-2\.5-/i.test(model)) {
    return [
      {
        text: cleanStyle ? `[Tone: ${cleanStyle}] ${cleanText}` : cleanText,
      },
    ];
  }
  return [
    {
      text: cleanText,
      ...(cleanStyle ? { speechMetadata: { style: cleanStyle } } : {}),
    },
  ];
}

/**
 * Synthesizes a single voice-note TTS call using the cached working or ordered TTS models:
 * gemini-2.5-flash-preview-tts -> gemini-2.5-pro-preview-tts -> gemini-2.5-flash,
 * falling back automatically on 404 / NOT_FOUND / not supported / 429 / 503 while
 * keeping the locked prebuiltVoiceConfig.voiceName strictly identical on all attempts.
 */
export async function executeLockedVoiceTtsWithFallback<T>(
  input: LockedVoiceSynthInput,
  invokeModel: (args: {
    model: string;
    voiceName: string;
    speechStyle?: string;
    spokenText: string;
  }) => Promise<T>,
  hasAudioData: (res: T) => boolean,
  options?: { signal?: AbortSignal; useCache?: boolean }
): Promise<LockedVoiceSynthResult<T>> {
  const lockedVoice = normalizeCoreVoice(input.voiceName);
  const useCache = options?.useCache !== false;
  const candidateModels = buildTtsCandidateModelList(input.preferredModel, useCache);
  let lastErr: unknown = null;

  for (let i = 0; i < candidateModels.length; i += 1) {
    const model = candidateModels[i];
    if (options?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const response = await invokeModel({
        model,
        voiceName: lockedVoice,
        speechStyle: input.speechStyle,
        spokenText: input.spokenText,
      });
      if (hasAudioData(response)) {
        if (useCache) {
          cachedWorkingTtsModel = model;
        }
        return {
          modelUsed: model,
          voiceName: lockedVoice,
          response,
        };
      }
      lastErr = new Error(`Model ${model} returned empty audio payload.`);
    } catch (err) {
      lastErr = err;
      if (options?.signal?.aborted) {
        throw err;
      }
      if (isFatalAuthError(err)) {
        throw err;
      }
      if (
        cachedWorkingTtsModel === model &&
        (isModelNotFoundOrUnsupportedError(err) || isRateLimitOrQuotaError(err))
      ) {
        cachedWorkingTtsModel = null;
      }
      const isLast = i >= candidateModels.length - 1;
      if (isLast) {
        throw err;
      }
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error(String(lastErr || 'Voice synthesis failed.'));
}
