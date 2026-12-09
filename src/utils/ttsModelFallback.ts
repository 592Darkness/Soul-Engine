import { normalizeCoreVoice } from '../constants/geminiVoices';

export const VOICE_NOTE_PRIMARY_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const VOICE_NOTE_FALLBACK_TTS_MODEL = 'gemini-2.5-flash-tts';

export const VOICE_NOTE_TTS_CANDIDATE_MODELS: readonly string[] = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.1-flash-tts',
  'gemini-2.5-flash-tts',
] as const;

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

/**
 * Synthesizes a single voice-note TTS call using the preferred or primary TTS model
 * with automatic HTTP 429 (RESOURCE_EXHAUSTED) & 503 rotation across all 4 active TTS models:
 * gemini-3.8-flash-lite-tts -> gemini-3.8-flash-tts -> gemini-3.1-flash-tts -> gemini-2.5-flash-tts,
 * keeping the locked prebuiltVoiceConfig.voiceName and vocal style strictly identical on all attempts.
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
  options?: { signal?: AbortSignal }
): Promise<LockedVoiceSynthResult<T>> {
  const lockedVoice = normalizeCoreVoice(input.voiceName);
  let lastErr: unknown = null;

  const candidateModels =
    input.preferredModel && input.preferredModel.trim()
      ? [
          input.preferredModel.trim(),
          ...VOICE_NOTE_TTS_CANDIDATE_MODELS.filter((m) => m !== input.preferredModel?.trim()),
        ]
      : VOICE_NOTE_TTS_CANDIDATE_MODELS;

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
      const isLast = i >= candidateModels.length - 1;
      if (isRateLimitOrQuotaError(err)) {
        if (!isLast) {
          continue;
        }
        throw err;
      }
      // For transient non-429 model errors on primary, also allow fallback to secondary before failing
      if (isLast) {
        throw err;
      }
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error(String(lastErr || 'Voice synthesis failed.'));
}
