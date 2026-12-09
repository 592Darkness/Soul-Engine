/**
 * Core 8 Official Gemini Native Voices
 *
 * Narrowed strictly to the 8 core voices (Aoede, Charon, Fenrir, Kore, Leda,
 * Orus, Puck, Zephyr) so every selected voice matches identically across chat
 * streaming TTS, voice notes, voice previews, and Gemini Live calls.
 *
 * Includes a legacy voice compatibility resolver so previously saved Souls
 * referencing extended voice names automatically resolve to their Core 8 match.
 */

export const CORE_LIVE_VOICES = [
  'Aoede',
  'Charon',
  'Fenrir',
  'Kore',
  'Leda',
  'Orus',
  'Puck',
  'Zephyr',
] as const;

export type CoreLiveVoice = (typeof CORE_LIVE_VOICES)[number];

export const CORE_LIVE_VOICE_SET = new Set<string>(CORE_LIVE_VOICES);

export type VoiceVibeCategory =
  | 'breathy_soft'
  | 'bright_casual'
  | 'deep_gravelly'
  | 'clear_grounded';

export type VoiceVibeFilter =
  | 'All (8)'
  | 'Breathy & Soft'
  | 'Bright & Casual'
  | 'Deep & Gravelly'
  | 'Clear & Grounded';

export const VIBE_FILTERS: VoiceVibeFilter[] = [
  'All (8)',
  'Breathy & Soft',
  'Bright & Casual',
  'Deep & Gravelly',
  'Clear & Grounded',
];

export const VOCAL_DELIVERY_PRESETS = [
  {
    label: 'Soft & Late-Night',
    description: 'Intimate, low-volume, relaxed midnight cadence with gentle pauses',
  },
  {
    label: 'Dry & Deadpan',
    description: 'Flat, understated inflection, crisp timing, wry intellectual coolness',
  },
  {
    label: 'Fast & Chaotic',
    description: 'Rapid-fire, animated bursts, spontaneous energy, breathless momentum',
  },
  {
    label: 'Calm & Grounded',
    description: 'Steady, reassuring, centered tempo with warm, even breath support',
  },
  {
    label: 'Playful & Teasing',
    description: 'Vibrant, melodic pitch shifts, cheeky smirk, lighthearted banter',
  },
] as const;

export interface GeminiVoiceMeta {
  id: CoreLiveVoice;
  name: CoreLiveVoice;
  category: VoiceVibeCategory;
  categoryLabel: Exclude<VoiceVibeFilter, 'All (8)'>;
  tone: string;
  tagline: string;
  coreFallback: CoreLiveVoice;
  sampleLine: string;
}

export const GEMINI_VOICES: readonly GeminiVoiceMeta[] = [
  {
    id: 'Kore',
    name: 'Kore',
    category: 'deep_gravelly',
    categoryLabel: 'Deep & Gravelly',
    tone: 'Firm & Warm',
    tagline: 'Rooted, expressive and deeply reliable alto with warm strength',
    coreFallback: 'Kore',
    sampleLine: 'Keep your focus sharp. I am right here with you through all of it.',
  },
  {
    id: 'Aoede',
    name: 'Aoede',
    category: 'breathy_soft',
    categoryLabel: 'Breathy & Soft',
    tone: 'Breezy',
    tagline: 'Melodic, light and poetic cadence with natural sweetness',
    coreFallback: 'Aoede',
    sampleLine: "Just wandering through my thoughts... tell me what you're thinking right now.",
  },
  {
    id: 'Leda',
    name: 'Leda',
    category: 'breathy_soft',
    categoryLabel: 'Breathy & Soft',
    tone: 'Youthful',
    tagline: 'Fresh, expressive and tender energy with emotional openness',
    coreFallback: 'Leda',
    sampleLine: "I was just thinking about you! How's your afternoon shaping up?",
  },
  {
    id: 'Zephyr',
    name: 'Zephyr',
    category: 'bright_casual',
    categoryLabel: 'Bright & Casual',
    tone: 'Bright',
    tagline: 'Clear, sunlit and optimistic warmth with uplifting clarity',
    coreFallback: 'Zephyr',
    sampleLine: "Good morning! Let's make something truly wonderful happen today.",
  },
  {
    id: 'Puck',
    name: 'Puck',
    category: 'bright_casual',
    categoryLabel: 'Bright & Casual',
    tone: 'Upbeat',
    tagline: 'Mischievous, crisp and high-energy tenor with witty charm',
    coreFallback: 'Puck',
    sampleLine: 'Alright, let’s shake things up! What kind of trouble are we solving today?',
  },
  {
    id: 'Fenrir',
    name: 'Fenrir',
    category: 'deep_gravelly',
    categoryLabel: 'Deep & Gravelly',
    tone: 'Excitable',
    tagline: 'Intense, powerful and fiercely driven with electric force',
    coreFallback: 'Fenrir',
    sampleLine: 'Let’s hit this problem head-on and make our mark right now.',
  },
  {
    id: 'Orus',
    name: 'Orus',
    category: 'deep_gravelly',
    categoryLabel: 'Deep & Gravelly',
    tone: 'Firm',
    tagline: 'Commanding, steady and deliberate presence with solid weight',
    coreFallback: 'Orus',
    sampleLine: "Stand firm on your principles. I've got your back through all of this.",
  },
  {
    id: 'Charon',
    name: 'Charon',
    category: 'clear_grounded',
    categoryLabel: 'Clear & Grounded',
    tone: 'Informative',
    tagline: 'Deep, calm and analytical baritone with lucid intelligence',
    coreFallback: 'Charon',
    sampleLine: "Let's review the facts cleanly and chart out our next move.",
  },
] as const;

export type GeminiVoiceId = CoreLiveVoice;
export type VoiceName = CoreLiveVoice;

export const ALL_VOICE_IDS = new Set<string>(CORE_LIVE_VOICES);

export const VOICE_BY_ID = new Map<string, GeminiVoiceMeta>(
  GEMINI_VOICES.map((v) => [v.id.toLowerCase(), v])
);

const LEGACY_VOICE_TO_CORE: Record<string, CoreLiveVoice> = {
  sulafat: 'Kore',
  algieba: 'Kore',
  despina: 'Kore',
  vindemiatrix: 'Zephyr',
  achernar: 'Zephyr',
  callirrhoe: 'Leda',
  umbriel: 'Charon',
  enceladus: 'Aoede',
  pulcherrima: 'Kore',
  sadachbia: 'Puck',
  autonoe: 'Zephyr',
  laomedeia: 'Puck',
  achird: 'Zephyr',
  zubenelgenubi: 'Puck',
  algenib: 'Fenrir',
  alnilam: 'Orus',
  gacrux: 'Charon',
  iapetus: 'Charon',
  erinome: 'Kore',
  rasalgethi: 'Charon',
  schedar: 'Charon',
  sadaltager: 'Orus',
};

/**
 * Normalizes any Core 8 voice ID (or legacy 30-voice ID) to its canonical Core 8 voice.
 */
export function normalizeCoreVoice(voiceId?: string): CoreLiveVoice {
  if (!voiceId) return 'Kore';
  const key = voiceId.trim().toLowerCase();
  const direct = VOICE_BY_ID.get(key);
  if (direct) return direct.id;
  return LEGACY_VOICE_TO_CORE[key] || 'Kore';
}

/**
 * Returns voice metadata by name/ID, case-insensitively (with legacy voice mapping),
 * falling back to Kore if not found.
 */
export function getVoiceMeta(voiceId?: string): GeminiVoiceMeta {
  const normalized = normalizeCoreVoice(voiceId);
  return VOICE_BY_ID.get(normalized.toLowerCase()) || GEMINI_VOICES[0];
}

/**
 * Checks if a voice ID is valid among the 8 Core Gemini voices.
 */
export function isValidVoiceId(voiceId?: string): boolean {
  if (!voiceId) return false;
  const key = voiceId.trim().toLowerCase();
  return VOICE_BY_ID.has(key);
}

/**
 * Checks if a voice ID is one of the 8 core Gemini voices.
 */
export function isCoreLiveVoice(voiceId?: string): boolean {
  return isValidVoiceId(voiceId);
}

/**
 * Resolves the canonical Core 8 voice for Gemini Live and TTS.
 */
export function getLiveFallbackVoice(voiceId?: string): CoreLiveVoice {
  return normalizeCoreVoice(voiceId);
}

/**
 * Filters the Core 8 voice catalog by vibe category label and search query.
 */
export function filterVoicesByVibe(
  filter: VoiceVibeFilter,
  searchQuery = ''
): GeminiVoiceMeta[] {
  let list = GEMINI_VOICES.slice();

  if (filter !== 'All (8)') {
    list = list.filter((v) => v.categoryLabel === filter);
  }

  const q = searchQuery.trim().toLowerCase();
  if (q) {
    list = list.filter(
      (v) =>
        v.name.toLowerCase().includes(q) ||
        v.tone.toLowerCase().includes(q) ||
        v.tagline.toLowerCase().includes(q) ||
        v.categoryLabel.toLowerCase().includes(q)
    );
  }

  return list;
}
