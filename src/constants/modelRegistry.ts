export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  quota: string;
  isDefault?: boolean;
}

export const DEFAULT_TEXT_MODEL = 'gemini-3.1-flash-lite';
export const DEFAULT_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const DEFAULT_LIVE_MODEL = 'gemini-4-live';
export const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-2';

export const TEXT_GENERATION_MODELS: readonly ModelOption[] = [
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash Lite',
    description: 'Fast low-latency texting, reactions & Mind Map consolidation',
    quota: '15 RPM / 500 RPD',
    isDefault: true,
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    description: 'High-speed conversational flash intelligence',
    quota: '15 RPM / 500 RPD',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    description: 'Advanced reasoning and intricate long-form roleplay',
    quota: '5 RPM / 20 RPD',
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    description: 'Balanced speed, long-horizon nuance, and creative prose',
    quota: '5 RPM / 20 RPD',
  },
  {
    id: 'gemini-3.6-flash',
    label: 'Gemini 3.6 Flash',
    description: 'Fast, structured multi-turn companion dialogue',
    quota: '5 RPM / 20 RPD',
  },
  {
    id: 'gemini-3-flash',
    label: 'Gemini 3 Flash',
    description: 'Original high-speed flash generation tier',
    quota: '5 RPM / 20 RPD',
  },
  {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash Lite',
    description: 'High request-per-minute throughput tier',
    quota: '30 RPM / 20 RPD',
  },
  {
    id: 'gemma-4-31b',
    label: 'Gemma 4 31B',
    description: 'Deep open-weights instruction-tuned reasoning model',
    quota: '30 RPM / 14.4K RPD',
  },
  {
    id: 'gemma-4-26b',
    label: 'Gemma 4 26B',
    description: 'Ultra-high-volume daily roleplay & companion banter',
    quota: '30 RPM / 14.4K RPD',
  },
] as const;

export const VOICE_NOTE_TTS_MODELS: readonly ModelOption[] = [
  {
    id: 'gemini-3.8-flash-lite-tts',
    label: 'Gemini 3.8 Flash Lite TTS',
    description: 'Default voice note synthesis engine',
    quota: '3 RPM / 10 RPD',
    isDefault: true,
  },
  {
    id: 'gemini-3.8-flash-tts',
    label: 'Gemini 3.8 Flash TTS',
    description: 'Expressive emotional delivery voice note tier',
    quota: '3 RPM / 10 RPD',
  },
  {
    id: 'gemini-3.1-flash-tts',
    label: 'Gemini 3.1 Flash TTS',
    description: 'Low-latency natural speech synthesis',
    quota: '3 RPM / 10 RPD',
  },
  {
    id: 'gemini-2.5-flash-tts',
    label: 'Gemini 2.5 Flash TTS',
    description: 'Reliable high-compatibility locked voice fallback',
    quota: '3 RPM / 10 RPD',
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
    description: 'High-speed responsive conversational voice stream',
    quota: 'Unlimited RPM / 65K TPM',
  },
  {
    id: 'gemini-3-flash-live',
    label: 'Gemini 3 Flash Live',
    description: 'Low-latency voice call engine',
    quota: 'Unlimited RPM / 65K TPM',
  },
  {
    id: 'gemini-2.5-flash-native-audio-dialog',
    label: 'Gemini 2.5 Flash Native Audio Dialog',
    description: 'Massive token throughput native audio dialogue stream',
    quota: 'Unlimited RPM / 1M TPM',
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
  {
    id: 'gemini-embedding-1',
    label: 'Gemini Embedding 1',
    description: 'Classic semantic vector embedding model',
    quota: '300 RPM / 1K RPD',
  },
] as const;

export function normalizeTextModel(raw?: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  return DEFAULT_TEXT_MODEL;
}

export function normalizeTtsModel(raw?: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  return DEFAULT_TTS_MODEL;
}

export function normalizeLiveModel(raw?: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  return DEFAULT_LIVE_MODEL;
}

export function normalizeEmbeddingModel(raw?: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  return DEFAULT_EMBEDDING_MODEL;
}
