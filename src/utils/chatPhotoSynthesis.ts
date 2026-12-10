import type { ChatMessage, Soul } from '../types/soul.ts';
import { buildEnforcedScenePrompt, isVisualAnchorComplete } from './visualAnchor.ts';

const SEND_PHOTO_TAG_REGEX = /\[{1,2}\s*SEND_PHOTO(?:\s*:\s*([^\]]*))?\s*\]{1,2}/gi;
const PARTIAL_SEND_PHOTO_MARKER_REGEX = /\[{1,2}\s*S(?:E(?:N(?:D(?:_(?:P(?:H(?:O(?:T(?:O(?:\s*:[^\]]*)?)?)?)?)?)?)?)?)?)?$/i;

const NEGATIVE_PHOTO_REQUEST_PATTERN =
  /\b(?:don'?t|do\s+not|stop|never|quit|without)\s+(?:send(?:ing)?|tak(?:e|ing)|shar(?:e|ing)|show(?:ing)?)\s+(?:me\s+)?(?:a\s+|any\s+|more\s+)?(?:pic(?:ture)?s?|photo(?:graph)?s?|selfies?|snap(?:shot)?s?|images?)\b|\bno\s+(?:pics?|photos?|selfies?|snapshots?)\b/i;

const POSITIVE_PHOTO_REQUEST_PATTERN =
  /\b(?:send|show|share|snap|take|shoot|drop|let\s+me\s+see|can\s+i\s+see|wanna\s+see|want\s+to\s+see|gimme|give\s+me)\s+(?:me\s+)?(?:a\s+|another\s+|one\s+|your\s+)?(?:quick\s+|cute\s+|live\s+|candid\s+|new\s+|right\s+now\s+)?(?:pic(?:ture)?|photo(?:graph)?|selfie|snap(?:shot)?|fit\s*check|outfit)\b|\b(?:show\s+me\s+(?:what\s+you(?:'re|\s+are)\s+(?:doing|wearing)|where\s+you\s+are|your\s+(?:view|fit|outfit|setup|desk|coffee|room|look|face)))\b|\b(?:got\s+a\s+(?:pic|photo|selfie)|pic\s+of\s+(?:you|yourself)|photo\s+of\s+(?:you|yourself)|selfie\s+time|send\s+a\s+selfie|send\s+selfie|send\s+pic|send\s+a\s+pic)\b/i;

export function stripChatPhotoTags(text: string): string {
  return String(text || '')
    .replace(SEND_PHOTO_TAG_REGEX, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function stripStreamingChatPhotoMarker(partialText: string): string {
  if (!partialText) return '';
  return partialText
    .replace(SEND_PHOTO_TAG_REGEX, '')
    .replace(PARTIAL_SEND_PHOTO_MARKER_REGEX, '')
    .trimEnd();
}

export function extractChatPhotoDirective(text: string): {
  hasPhotoDirective: boolean;
  sceneHint: string;
  cleanText: string;
} {
  const source = String(text || '');
  let hasPhotoDirective = false;
  const hints: string[] = [];

  for (const match of source.matchAll(/\[{1,2}\s*SEND_PHOTO(?:\s*:\s*([^\]]*))?\s*\]{1,2}/gi)) {
    hasPhotoDirective = true;
    const rawHint = (match[1] || '').replace(/\s+/g, ' ').trim();
    if (rawHint) {
      hints.push(rawHint);
    }
  }

  return {
    hasPhotoDirective,
    sceneHint: hints.join(', '),
    cleanText: stripChatPhotoTags(source),
  };
}

/**
 * Detects genuine natural-language user requests asking the Soul to send a photo, selfie,
 * fit check, or live glimpse of what they are doing right now (while ignoring explicit negations).
 */
export function detectUserPhotoRequest(userText: string): boolean {
  const clean = String(userText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (NEGATIVE_PHOTO_REQUEST_PATTERN.test(clean)) {
    return false;
  }
  return POSITIVE_PHOTO_REQUEST_PATTERN.test(clean);
}

/**
 * Builds the 1-on-1 chat system directive governing contextual photo sharing.
 * Strictly prohibits faking/triggering photos unless all 4 torso-up visual anchors are locked.
 */
export function buildChatPhotoPromptDirective(options: {
  soulName: string;
  anchorsLocked: boolean;
}): string {
  const name = options.soulName.trim() || 'You';
  if (!options.anchorsLocked) {
    return [
      `[Live In-Chat Photo Sharing — Locked]`,
      `${name}'s 4 torso-up Visual Identity Anchors are NOT complete/locked yet.`,
      `- NEVER output [[SEND_PHOTO]] tags and NEVER pretend to attach, send, or have just sent a photo/selfie.`,
      `- If the user asks for a selfie, pic, or photo right now, respond warmly in-character and naturally let them know you cannot snap and send a real photo yet until your 4 Visual Identity Anchors (Front, Left Side, Right Side, Back) are locked inside Soul Studio.`,
    ].join('\n');
  }

  return [
    `[Live In-Chat Photo Sharing — Anchor-Locked]`,
    `Your 4 Visual Identity Anchors are locked, so in 1-on-1 texts you can send a real, anchor-consistent photo or selfie synthesized from the live scene when appropriate:`,
    `- When the user asks for a pic/photo/selfie, asks to see your outfit/mood/view/what you are doing, or at a rare spontaneous candid moment that genuinely invites a visual, append [[SEND_PHOTO: <concise setting, lighting, expression, pose, camera framing>]] at the very end of your message.`,
    `- Keep your caption short, natural, and in-character—never claim "attached image" unless appending [[SEND_PHOTO: ...]].`,
    `- Keep every [[SEND_PHOTO: ...]] framing tasteful, candid, realistic, and consistent with your appearance.`,
  ].join('\n');
}

export function buildUnanchoredPhotoExcuse(soul: Pick<Soul, 'name'>): string {
  const soulName = soul.name?.trim() || 'I';
  return `${soulName === 'I' ? 'I' : `I`} can't snap a real photo for you just yet—my 4 Visual Identity Anchors (Front, Left Side, Right Side, Back) aren't locked in Soul Studio yet.`;
}

function resolveAmbientLightingCue(phase?: string, now: Date = new Date()): string {
  const normalized = (phase || '').toLowerCase();
  if (normalized.includes('morning')) {
    return 'soft natural morning sunlight filtering nearby, fresh candid daylight exposure';
  }
  if (normalized.includes('afternoon')) {
    return 'natural crisp afternoon daylight, authentic ambient indoor/outdoor balance';
  }
  if (normalized.includes('evening')) {
    return 'warm golden-hour dusk transitioning to cozy tungsten evening lamp glow';
  }
  if (normalized.includes('night')) {
    return 'intimate late-night moody ambient lamp and soft screen light, realistic low-light grain';
  }

  const hour = now.getHours();
  if (hour >= 5 && hour < 12) {
    return 'soft natural morning window light, candid morning atmosphere';
  }
  if (hour >= 12 && hour < 17) {
    return 'clean natural afternoon daylight, soft shadows';
  }
  if (hour >= 17 && hour < 21) {
    return 'warm golden evening indoor ambient lamp glow';
  }
  return 'moody late-night warm lamp light with natural low-light smartphone depth';
}

function deriveMoodExpressionCue(emotionalTrajectory?: string): string {
  const raw = (emotionalTrajectory || '').replace(/\s+/g, ' ').trim();
  if (!raw) return 'relaxed genuine candid expression';
  const lower = raw.toLowerCase();
  if (/(warm|affection|fond|happy|bright|playful|flirt|cheer)/.test(lower)) {
    return `warm slight genuine smile, soft expressive eyes reflecting mood: ${raw}`;
  }
  if (/(tired|sleep|exhaust|drain|quiet|calm|mellow|late)/.test(lower)) {
    return `soft sleepy relaxed gaze, understated calm mood: ${raw}`;
  }
  if (/(sad|melanchol|anxious|stressed|overwhelm|tense|hurt)/.test(lower)) {
    return `vulnerable thoughtful quiet expression, candid unguarded emotion: ${raw}`;
  }
  if (/(curious|focus|focused|driven|analytic|sharp|intense)/.test(lower)) {
    return `attentive candid glance toward the camera, engaged mood: ${raw}`;
  }
  return `candid natural expression matching emotional trajectory (${raw})`;
}

function summarizeConversationMoment(
  recentMessages: ChatMessage[] = [],
  userMessage?: string,
  assistantCaption?: string
): string {
  const recentTexts = recentMessages
    .slice(-4)
    .map((m) => {
      const t = Array.isArray(m.variants) ? m.variants[m.activeVariantIndex] || '' : '';
      return stripChatPhotoTags(t).replace(/\[VOICE_NOTE[^\]]*\]/gi, '').trim();
    })
    .filter(Boolean);

  const pieces = [
    assistantCaption ? stripChatPhotoTags(assistantCaption) : '',
    userMessage ? stripChatPhotoTags(userMessage) : '',
    ...recentTexts.slice(-2),
  ]
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  if (pieces.length === 0) return '';
  return pieces.join(' | ').slice(0, 260);
}

/**
 * Synthesizes an anchor-locked contextual photography prompt for in-chat image generation
 * using the Soul's locked physical identity spec, live emotional trajectory, time-of-day lighting,
 * relationship dynamic, model scene hint, and recent chat context.
 */
export function buildContextualChatPhotoPrompt(params: {
  soul: Soul;
  userMessage?: string;
  assistantCaption?: string;
  sceneHint?: string;
  recentMessages?: ChatMessage[];
  timeOfDayPhase?: string;
  timeContext?: string;
  now?: Date;
}): string {
  const { soul, userMessage, assistantCaption, sceneHint, recentMessages, timeOfDayPhase, now } =
    params;

  const anchorSpec = (soul.avatarConfig?.visualAnchorSpec || '').trim() || soul.appearance?.trim() || '';
  const lightingCue = resolveAmbientLightingCue(timeOfDayPhase, now);
  const moodCue = deriveMoodExpressionCue(soul.mindMap?.emotionalTrajectory);
  const relDynamic =
    (soul.mindMap?.relationshipDynamic || '').trim() ||
    (soul.relationship || '').trim() ||
    'close natural personal dynamic';
  const contextSnippet = summarizeConversationMoment(recentMessages, userMessage, assistantCaption);
  const cleanHint = (sceneHint || '').replace(/\s+/g, ' ').trim();

  const isSelfieAsk = /\bselfie|fit|outfit|face|looking|see you\b/i.test(
    `${cleanHint} ${userMessage || ''}`
  );
  const cameraFraming = isSelfieAsk
    ? 'authentic candid smartphone front-camera selfie framing, slight natural angle, crisp eye catchlight'
    : 'candid real-life handheld smartphone photography framing, natural depth of field, unposed authenticity';

  const sceneParts = [
    cleanHint || 'natural everyday slice-of-life candid moment',
    cameraFraming,
    moodCue,
    lightingCue,
    `relationship warmth: ${relDynamic.slice(0, 120)}`,
    contextSnippet ? `moment context: ${contextSnippet}` : '',
    'realistic natural skin texture, filmic photographic realism, tasteful attire',
  ].filter(Boolean);

  const sceneBody = sceneParts.join(', ').slice(0, 820);
  if (anchorSpec && isVisualAnchorComplete(soul.avatarConfig)) {
    return buildEnforcedScenePrompt(sceneBody, anchorSpec);
  }
  return buildEnforcedScenePrompt(sceneBody, anchorSpec);
}
