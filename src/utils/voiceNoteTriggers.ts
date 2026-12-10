import type { VoiceNoteFrequency } from '../types/soul.ts';

export const VALID_VOICE_NOTE_FREQUENCIES: readonly VoiceNoteFrequency[] = [
  'off',
  'rare',
  'occasional',
  'frequent',
] as const;

export function normalizeVoiceNoteFrequency(
  raw: unknown,
  fallback: VoiceNoteFrequency = 'occasional'
): VoiceNoteFrequency {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'off' || clean === 'rare' || clean === 'occasional' || clean === 'frequent') {
      return clean;
    }
  }
  return fallback;
}

export function getVoiceNoteFrequencyProbability(freq: VoiceNoteFrequency): number {
  switch (freq) {
    case 'off':
      return 0;
    case 'rare':
      return 0.1;
    case 'frequent':
      return 0.45;
    case 'occasional':
    default:
      return 0.25;
  }
}

const EXPLICIT_VOICE_NOTE_PATTERNS: RegExp[] = [
  /\b(send|leave|record|give|make|drop)\s+(me\s+)?(a\s+|another\s+)?(quick\s+|short\s+)?voice\s*(note|notes|message|messages|memo|clip)\b/i,
  /\b(in|as|via|over)\s+(a\s+)?voice\s*(note|message|memo)\b/i,
  /\bsay\s+(that|this|it|something)\s+(out\s+loud|aloud|in\s+a\s+voice\s*(note|message)|as\s+a\s+voice\s*(note|message))\b/i,
  /\b(wanna|want\s+to|would\s+love\s+to|love\s+to|let\s+me|can\s+i|could\s+i)\s+hear\s+(your\s+voice|you\s+say|you\s+talk|you\s+speak)\b/i,
  /\bhear\s+your\s+voice\b/i,
  /\b(send|drop|leave|record|give)\s+(me\s+)?(a\s+)?vn\b/i,
  /\b(vn\s+please|please\s+vn|pls\s+vn|voice\s*note\s+please|voice\s*message\s+please)\b/i,
  /^\s*vn\s*[?!.]*\s*$/i,
];

export function isExplicitVoiceNoteRequest(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return EXPLICIT_VOICE_NOTE_PATTERNS.some((pattern) => pattern.test(clean));
}

export function buildVoiceNotePromptDirective(params: {
  allowVoiceNotes: boolean;
  frequency: VoiceNoteFrequency;
  explicitRequest: boolean;
  isGroupChat: boolean;
}): string {
  if (params.isGroupChat) return '';

  if (params.explicitRequest) {
    return [
      '[Voice Note Directive — Explicit User Request]',
      'The user asked to hear your voice in a voice note.',
      'Write a natural, effortless spoken-cadence reply meant to be heard aloud (warm WhatsApp/iMessage voice-note pacing, contractions, no markdown formatting, no bullet lists, no asterisks, no raw URLs).',
      'End your response with the exact marker [VOICE_NOTE].',
    ].join('\n');
  }

  if (!params.allowVoiceNotes || params.frequency === 'off') {
    return '';
  }

  const pct = Math.round(getVoiceNoteFrequencyProbability(params.frequency) * 100);
  return [
    `[Voice Note Directive — Autonomous Cadence (~${pct}%)]`,
    `When a reply feels emotionally warm, greeting/reconnecting, playfully teasing, comforting, or late-night, you may organically send a voice note roughly ${pct}% of the time (${params.frequency} cadence).`,
    'When you decide to send a voice note, write it in natural spoken cadence (no markdown, no lists, no asterisks, no raw URLs) and append the exact marker [VOICE_NOTE] at the very end.',
    'For regular text replies, omit [VOICE_NOTE] completely.',
  ].join('\n');
}

export function stripVoiceNoteTags(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .replace(/[ \t]*\[VOICE_NOTE\][ \t]*/gi, ' ')
    .replace(/[ \t]+(\r?\n)/g, '$1')
    .replace(/(\r?\n)[ \t]+/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function extractVoiceNoteDirective(rawText: string): {
  isVoiceNote: boolean;
  cleanText: string;
} {
  const hasMarker = /\[VOICE_NOTE\]/i.test(rawText);
  if (!hasMarker) {
    return { isVoiceNote: false, cleanText: rawText };
  }
  return {
    isVoiceNote: true,
    cleanText: stripVoiceNoteTags(rawText),
  };
}

export function stripStreamingVoiceNoteMarker(partialText: string): string {
  if (!partialText) return '';
  let cleaned = partialText
    .replace(/[ \t]*\[VOICE_NOTE\][ \t]*/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ');
  // Hide partial trailing tag while streaming (e.g. "[VOICE_NO")
  const bracketIdx = cleaned.lastIndexOf('[');
  if (bracketIdx >= 0) {
    const tail = cleaned.slice(bracketIdx).toUpperCase();
    if ('[VOICE_NOTE]'.startsWith(tail)) {
      cleaned = cleaned.slice(0, bracketIdx);
    }
  }
  return cleaned.trimEnd();
}

export function computeWavDurationSecFromBase64(base64Audio: string, sampleRate = 24000): number {
  if (!base64Audio) return 0;
  try {
    const padding = base64Audio.endsWith('==') ? 2 : base64Audio.endsWith('=') ? 1 : 0;
    const totalBytes = Math.max(0, Math.floor((base64Audio.length * 3) / 4) - padding);
    const pcmBytes = totalBytes > 44 ? totalBytes - 44 : totalBytes;
    const bytesPerSecond = sampleRate * 2; // 16-bit mono PCM
    return bytesPerSecond > 0 ? Math.round((pcmBytes / bytesPerSecond) * 10) / 10 : 0;
  } catch {
    return 0;
  }
}

const LEADING_TIMESTAMP_BRACKET_RE =
  /^\s*(?:\[\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?\]\s*)+/i;
const PARTIAL_LEADING_TIMESTAMP_RE =
  /^\[\d{0,2}(?::\d{0,2}(?::\d{0,2})?)?(?:\s*(?:A|P|AM|PM)?)?$/i;

/**
 * Removes echoed leading `[HH:MM AM/PM]` or `[HH:MM]` bracketed timestamp
 * prefixes injected from conversation history before saving or displaying.
 */
export function stripLeadingTimestampBracket(rawText: string): string {
  if (!rawText) return '';
  if (!LEADING_TIMESTAMP_BRACKET_RE.test(rawText)) {
    return rawText;
  }
  return rawText.replace(LEADING_TIMESTAMP_BRACKET_RE, '');
}

/**
 * Buffers only the first few characters of a streamed reply when it begins with
 * `[` so an echoed `[HH:MM AM/PM] ` prefix can be stripped before streaming to UI.
 * Normal replies flush with zero buffering delay.
 */
export function createLeadingTimestampStreamSanitizer(): {
  push: (delta: string) => string;
  flush: () => string;
} {
  let resolved = false;
  let buffer = '';

  return {
    push(delta: string): string {
      if (!delta) return '';
      if (resolved) return delta;

      buffer += delta;
      const trimmedStart = buffer.replace(/^\s+/, '');
      if (!trimmedStart) {
        if (buffer.length >= 8) {
          resolved = true;
          const out = buffer;
          buffer = '';
          return out;
        }
        return '';
      }

      if (!trimmedStart.startsWith('[')) {
        resolved = true;
        const out = buffer;
        buffer = '';
        return out;
      }

      if (LEADING_TIMESTAMP_BRACKET_RE.test(buffer)) {
        const after = stripLeadingTimestampBracket(buffer);
        // If only the timestamp + spaces arrived so far (or another bracket is starting), wait briefly up to 36 chars
        if (after.length > 0 && !after.startsWith('[')) {
          resolved = true;
          buffer = '';
          return after;
        }
        if (buffer.length >= 36) {
          resolved = true;
          buffer = '';
          return after;
        }
        return '';
      }

      // If no closing bracket yet, keep buffering ONLY while it could still be `[HH:MM(:SS) AM/PM]`
      if (!trimmedStart.includes(']') && PARTIAL_LEADING_TIMESTAMP_RE.test(trimmedStart) && buffer.length < 24) {
        return '';
      }

      resolved = true;
      const out = buffer;
      buffer = '';
      return out;
    },
    flush(): string {
      if (resolved || !buffer) return '';
      resolved = true;
      const out = stripLeadingTimestampBracket(buffer);
      buffer = '';
      return out;
    },
  };
}
