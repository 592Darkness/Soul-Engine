export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  quota: string;
  isDefault?: boolean;
}

export const DEFAULT_TEXT_MODEL = 'gemini-3.8-flash';
export const DEFAULT_FAST_TEXT_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const DEFAULT_LIVE_MODEL = 'gemini-4-live';
export const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-2';

export const CHAT_FALLBACK_CANDIDATES = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemma-4-31b-it',
  'gemma-4-26b-it',
] as const;

export const BACKGROUND_FALLBACK_CANDIDATES = [
  'gemma-4-31b-it',
  'gemma-4-26b-it',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
] as const;

export const TRANSCRIBE_FALLBACK_CANDIDATES = [
  'gemini-transcribe-1',
  'gemini-3.5-transcribe',
] as const;

export const FAST_GEMINI_FALLBACK_CANDIDATES = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
] as const;

export const LIVE_CALL_FALLBACK_CANDIDATES = [
  'gemini-4-live',
  'gemini-3.8-live',
] as const;

export const TEXT_GENERATION_MODELS: readonly ModelOption[] = [
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    description: 'Frontier default for balanced speed, long-horizon nuance, and natural prose',
    quota: '20 RPD',
    isDefault: true,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    description: 'Free-tier flagship reasoning and intricate long-form companion depth',
    quota: '20 RPD',
  },
  {
    id: 'gemini-3.6-flash',
    label: 'Gemini 3.6 Flash',
    description: 'Fast, structured multi-turn companion dialogue and vision understanding',
    quota: '20 RPD',
  },
  {
    id: 'gemini-3-flash',
    label: 'Gemini 3 Flash',
    description: 'Responsive Gemini 3 reasoning fallback for live chat turns',
    quota: '20 RPD',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    description: 'High-speed, high-throughput flash intelligence for quick turns & extraction',
    quota: '15 RPM / 500 RPD',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    description: 'Lightweight GA texting, reactions, and Mind Map synthesis',
    quota: '15 RPM / 500 RPD',
  },
  {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite',
    description: 'High-quota search grounding & lightweight fallback lane',
    quota: '20 RPD / 1.5K Search RPD',
  },
  {
    id: 'gemma-4-31b-it',
    label: 'Gemma 4 31B',
    description: 'Deep open-weights instruction-tuned reasoning model',
    quota: '30 RPM / 14.4K RPD',
  },
  {
    id: 'gemma-4-26b-it',
    label: 'Gemma 4 26B',
    description: 'Ultra-high-volume daily roleplay & background synthesis',
    quota: '30 RPM / 14.4K RPD',
  },
] as const;

export const VOICE_NOTE_TTS_MODELS: readonly ModelOption[] = [
  {
    id: 'gemini-3.8-flash-lite-tts',
    label: 'Gemini 3.8 Flash-Lite TTS',
    description: 'Primary low-latency locked voice synthesis with expressive speech metadata',
    quota: '10 RPD',
    isDefault: true,
  },
  {
    id: 'gemini-3.8-flash-tts',
    label: 'Gemini 3.8 Flash TTS',
    description: 'High-expressiveness Gemini 3.8 speech fallback',
    quota: '10 RPD',
  },
  {
    id: 'gemini-3.1-flash-tts',
    label: 'Gemini 3.1 Flash TTS',
    description: 'Dedicated Gemini 3.1 locked-voice speech fallback',
    quota: '10 RPD',
  },
  {
    id: 'gemini-2.5-flash-tts',
    label: 'Gemini 2.5 Flash TTS',
    description: 'Stable 2.5 locked-voice speech fallback',
    quota: '10 RPD',
  },
] as const;

export const REALTIME_LIVE_CALL_MODELS: readonly ModelOption[] = [
  {
    id: 'gemini-4-live',
    label: 'Gemini 4 Live',
    description: 'Real-time bidirectional audio dialogue with seamless barge-in',
    quota: 'Unlimited RPM / 80K TPM',
    isDefault: true,
  },
  {
    id: 'gemini-3.8-live',
    label: 'Gemini 3.8 Live',
    description: 'High-speed responsive conversational voice stream fallback',
    quota: 'Unlimited RPM / 65K TPM',
  },
] as const;

export const MEMORY_EMBEDDING_MODELS: readonly ModelOption[] = [
  {
    id: 'gemini-embedding-2',
    label: 'Gemini Embedding 2',
    description: 'High-dimensional semantic memory vector retrieval',
    quota: '300 RPM / 1K RPD',
    isDefault: true,
  },
] as const;

export const ALLOWED_TEXT_MODEL_IDS = new Set<string>(
  TEXT_GENERATION_MODELS.map((m) => m.id)
);

export const ALLOWED_TTS_MODEL_IDS = new Set<string>(
  VOICE_NOTE_TTS_MODELS.map((m) => m.id)
);

export const ALLOWED_LIVE_MODEL_IDS = new Set<string>(
  REALTIME_LIVE_CALL_MODELS.map((m) => m.id)
);

const GEMMA_SHORTHAND_ALIASES: Record<string, string> = {
  'gemma-4-31b': 'gemma-4-31b-it',
  'gemma-4-26b': 'gemma-4-26b-it',
  'gemma-4-26b-a4b-it': 'gemma-4-26b-it',
};

export function isExcludedLegacyModel(raw?: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const cleaned = raw.trim().replace(/^models\//i, '').toLowerCase();
  if (!cleaned) return false;
  if (ALLOWED_TEXT_MODEL_IDS.has(cleaned)) return false;

  const verMatch = cleaned.match(/^gemini-(\d+)(?:\.(\d+))?(?:-(.+))?$/);
  if (verMatch) {
    const major = Number(verMatch[1]);
    const minor = verMatch[2] !== undefined ? Number(verMatch[2]) : null;
    const suffix = verMatch[3] || '';

    if (major < 3) return true;
    if (major === 3 && minor === null && suffix.startsWith('flash')) return true;
    if (major === 3 && minor === 5 && suffix === 'flash') return true;
    if (
      major === 3 &&
      minor === 1 &&
      (suffix === 'pro-preview' || suffix.startsWith('flash-live'))
    ) {
      return true;
    }
    if (
      suffix === 'argon' ||
      suffix === 'neon' ||
      suffix === 'carbon' ||
      suffix.endsWith('-lite-preview') ||
      suffix.endsWith('-preview-tts') ||
      suffix.endsWith('-tts-preview') ||
      suffix.endsWith('-pro-preview')
    ) {
      return true;
    }
  }

  if (cleaned === 'gemini-pro') return true;
  if (cleaned.startsWith('gemini-embedding-') && cleaned !== DEFAULT_EMBEDDING_MODEL) return true;
  if (
    cleaned.includes('preview-tts') ||
    cleaned.includes('lite-preview') ||
    cleaned.includes('tts-preview')
  ) {
    return true;
  }

  return false;
}

export function normalizeTextModel(raw?: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    const cleaned = raw.trim().replace(/^models\//i, '');
    const lower = cleaned.toLowerCase();
    if (ALLOWED_TEXT_MODEL_IDS.has(lower)) {
      return lower;
    }
    if (GEMMA_SHORTHAND_ALIASES[lower]) {
      return GEMMA_SHORTHAND_ALIASES[lower];
    }
    if (isExcludedLegacyModel(lower)) {
      return DEFAULT_TEXT_MODEL;
    }
    return cleaned;
  }
  return DEFAULT_TEXT_MODEL;
}

export function normalizeTtsModel(raw?: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    const cleaned = raw.trim().replace(/^models\//i, '').toLowerCase();
    if (ALLOWED_TTS_MODEL_IDS.has(cleaned)) {
      return cleaned;
    }
    // Map legacy Pro / non-lite TTS identifiers explicitly to Gemini 3.8 Flash TTS, and all others to Flash-Lite TTS
    if (cleaned.includes('-pro-')) {
      return 'gemini-3.8-flash-tts';
    }
    if (cleaned === 'gemini-3.8-flash-tts') {
      return 'gemini-3.8-flash-tts';
    }
    return DEFAULT_TTS_MODEL;
  }
  return DEFAULT_TTS_MODEL;
}

export function normalizeLiveModel(raw?: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    const cleaned = raw.trim().replace(/^models\//i, '').toLowerCase();
    if (ALLOWED_LIVE_MODEL_IDS.has(cleaned)) {
      return cleaned;
    }
    return DEFAULT_LIVE_MODEL;
  }
  return DEFAULT_LIVE_MODEL;
}

export function normalizeEmbeddingModel(raw?: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    const cleaned = raw.trim().replace(/^models\//i, '').toLowerCase();
    if (cleaned === DEFAULT_EMBEDDING_MODEL) {
      return DEFAULT_EMBEDDING_MODEL;
    }
  }
  return DEFAULT_EMBEDDING_MODEL;
}
