import type { ChatMessage, VoiceNoteAttachment } from '../types/soul';

function pickNonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function getActiveTextFallback(msg?: ChatMessage): string {
  if (!msg || !Array.isArray(msg.variants) || msg.variants.length === 0) return '';
  const idx = Math.max(0, Math.min(msg.activeVariantIndex || 0, msg.variants.length - 1));
  return typeof msg.variants[idx] === 'string' ? msg.variants[idx] : '';
}

/**
 * Merges two VoiceNoteAttachment objects without ever wiping an existing
 * playable audioUrl, local blob:/data: audioDataUrl buffer, or positive duration
 * when an incoming cloud/realtime row lacks audio metadata.
 */
export function mergeVoiceNotePreservingAudio(
  existing?: VoiceNoteAttachment,
  incoming?: VoiceNoteAttachment,
  fallbackTranscript = ''
): VoiceNoteAttachment | undefined {
  if (!existing && !incoming) return undefined;

  const incomingUrl = pickNonEmptyString(incoming?.audioUrl);
  const existingUrl = pickNonEmptyString(existing?.audioUrl);
  const audioUrl = incomingUrl || existingUrl;

  const incomingDataUrl = pickNonEmptyString(incoming?.audioDataUrl);
  const existingDataUrl = pickNonEmptyString(existing?.audioDataUrl);
  const audioDataUrl = incomingDataUrl || existingDataUrl;

  if (!audioUrl && !audioDataUrl) {
    return incoming ?? existing;
  }

  const incomingDuration =
    typeof incoming?.durationSec === 'number' && Number.isFinite(incoming.durationSec)
      ? incoming.durationSec
      : 0;
  const existingDuration =
    typeof existing?.durationSec === 'number' && Number.isFinite(existing.durationSec)
      ? existing.durationSec
      : 0;
  const durationSec = incomingDuration > 0 ? incomingDuration : existingDuration;

  const transcript =
    pickNonEmptyString(incoming?.transcript) ||
    pickNonEmptyString(existing?.transcript) ||
    fallbackTranscript;

  const voiceName =
    pickNonEmptyString(incoming?.voiceName) ||
    pickNonEmptyString(existing?.voiceName) ||
    '';

  return {
    ...(audioUrl ? { audioUrl } : {}),
    ...(audioDataUrl ? { audioDataUrl } : {}),
    durationSec,
    transcript,
    voiceName,
  };
}

/**
 * Reconciles an incoming ChatMessage against an existing local ChatMessage while
 * ensuring local audioUrl, voiceNote, durationSec, and blob:/data: audioDataUrl
 * buffers are never overwritten with null/undefined from an incomplete remote row.
 */
export function mergeChatMessagePreservingAudio(
  existing: ChatMessage | undefined,
  incoming: ChatMessage
): ChatMessage {
  if (!existing) return incoming;

  const existingTopAudio = pickNonEmptyString(existing.audioUrl);
  const incomingTopAudio = pickNonEmptyString(incoming.audioUrl);

  const fallbackTranscript =
    getActiveTextFallback(incoming) || getActiveTextFallback(existing);

  const mergedVoiceNote = mergeVoiceNotePreservingAudio(
    existing.voiceNote,
    incoming.voiceNote,
    fallbackTranscript
  );

  // If the existing message only stored top-level audioUrl (e.g. a local blob:/data: URL)
  // and incoming lacks both top-level audioUrl and voiceNote audio, keep existingTopAudio.
  const mergedAudioUrl =
    incomingTopAudio || existingTopAudio || mergedVoiceNote?.audioUrl || '';

  const mergedVariants =
    Array.isArray(incoming.variants) && incoming.variants.length > 0
      ? incoming.variants
      : existing.variants;

  const merged: ChatMessage = {
    ...existing,
    ...incoming,
    variants: mergedVariants,
  };

  if (mergedAudioUrl) {
    merged.audioUrl = mergedAudioUrl;
  } else {
    delete merged.audioUrl;
  }

  if (mergedVoiceNote) {
    merged.voiceNote = mergedVoiceNote;
  } else {
    delete merged.voiceNote;
  }

  return merged;
}

/**
 * Reconciles a cloud/bundle message list against an existing local thread by
 * preserving local voice-note audio fields on any matching message IDs.
 */
export function mergeMessageListPreservingAudio(
  existingList: ChatMessage[] = [],
  incomingList: ChatMessage[] = []
): ChatMessage[] {
  if (existingList.length === 0) {
    return [...incomingList].sort((a, b) => a.createdAt - b.createdAt);
  }
  const existingById = new Map<string, ChatMessage>();
  for (const msg of existingList) {
    if (msg?.id) {
      existingById.set(msg.id, msg);
    }
  }
  return incomingList
    .map((msg) => mergeChatMessagePreservingAudio(existingById.get(msg.id), msg))
    .sort((a, b) => a.createdAt - b.createdAt);
}
