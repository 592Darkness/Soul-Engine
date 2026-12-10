import {
  ALL_TOUR_QUESTIONS,
  GUIDED_TOUR_CATEGORIES,
} from '../data/soulCreationData';
import {
  DEFAULT_SOUL_PERMISSIONS,
  type EmojiRestraintLevel,
  type MindMapState,
  type Soul,
  type SoulCadenceProfile,
  type SoulPsychologyProfile,
  type SoulTrait,
  type TextCapitalizationStyle,
  type TextLengthPreference,
  type TextPunctuationStyle,
  type TextSlangLevel,
  type VoiceName,
} from '../types/soul';
import { isValidVoiceId, normalizeCoreVoice } from '../constants/geminiVoices';
import { describeCadenceRules } from './cadenceRules';
import { createEmptyMindMap, normalizeMindMap } from './mindMapEngine';
import {
  getSafeLocalStorage,
  readSafeStorageItem,
  removeSafeStorageItem,
  writeSafeStorageItem,
} from './safeStorage';
import { extractVisualAnchorFields } from './visualAnchor';

export { describeCadenceRules };

export type SoulDraft = Omit<Soul, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

export const TOUR_DRAFT_STORAGE_KEY = 'soul_engine_guided_tour_draft_v1';

export interface GuidedTourDraft {
  answers: Record<string, string>;
  selections?: Record<string, string[]>;
  customNotes?: Record<string, string>;
  skippedIds: string[];
  activeCategoryId: string;
  updatedAt: number;
}

export const EMPTY_PSYCHOLOGY_PROFILE: SoulPsychologyProfile = {
  emotionalBaseline: '',
  attachmentStyle: '',
  triggers: '',
  stressResponse: '',
  copingMechanisms: '',
  vices: '',
  lovesObsessions: '',
  petPeeves: '',
  hardBoundaries: '',
};

export const DEFAULT_CADENCE_PROFILE: SoulCadenceProfile = {
  capitalization: 'natural',
  punctuation: 'casual_minimal',
  slangLevel: 'subtle',
  messageLength: 'balanced',
  emojiRestraint: 'rare',
  humorStyle: '',
  emotionalReactivity: '',
  signatureMannerisms: '',
};

const VALID_OUTFITS = new Set(['knit', 'blazer', 'hoodie', 'linen']);
const VALID_ACCESSORIES = new Set(['none', 'glasses', 'headphones']);
const VALID_ROOMS = new Set(['studio', 'cafe', 'conservatory', 'loft']);
const VALID_EXPRESSIONS = new Set([
  'neutral',
  'happy',
  'curious',
  'thoughtful',
  'amused',
  'caring',
  'surprised',
]);

const VALID_CAPS = new Set<TextCapitalizationStyle>([
  'natural',
  'lowercase',
  'expressive_caps',
  'proper',
]);
const VALID_PUNCT = new Set<TextPunctuationStyle>([
  'casual_minimal',
  'standard',
  'ellipses_dashes',
  'sharp_periods',
]);
const VALID_SLANG = new Set<TextSlangLevel>(['none', 'subtle', 'moderate', 'heavy']);
const VALID_LENGTH = new Set<TextLengthPreference>(['short_bursts', 'balanced', 'detailed']);
const VALID_EMOJI = new Set<EmojiRestraintLevel>(['never', 'rare', 'occasional', 'expressive']);

export function createEmptySoulDraft(): SoulDraft {
  return {
    name: '',
    aliases: '',
    agePresence: '',
    tagline: '',
    avatarUrl: '',
    pronouns: 'they/them',
    relationship: '',
    category: 'Custom',
    backstory: '',
    worldview: '',
    astrologySign: '',
    temperament: '',
    shadowTraits: '',
    keyMemories: '',
    responseDirective: '',
    exampleMessage: '',
    greeting: '',
    appearance: '',
    traits: [],
    interests: [],
    psychology: { ...EMPTY_PSYCHOLOGY_PROFILE },
    cadence: { ...DEFAULT_CADENCE_PROFILE },
    learnedContext: '',
    sharedNotes: '',
    authorsNote: '',
    mindMap: createEmptyMindMap(),
    systemPromptOverride: '',
    dynamism: 0.68,
    voiceName: 'Kore',
    voiceStyle: '',
    voiceLanguage: 'en-US',
    avatarConfig: {
      hairColor: '#3A2821',
      skinTone: '#DFB699',
      eyeColor: '#4A3728',
      outfit: 'knit',
      accessory: 'none',
      room: 'studio',
      expression: 'neutral',
    },
    proactive: {
      actOnItsOwn: false,
      directive: 'Send occasional brief, thoughtful check-ins grounded in recent context.',
      frequencyMinutes: 0,
      quietStart: '23:00',
      quietEnd: '07:30',
      sleepStart: '23:30',
      wakeTime: '07:30',
      allowVoiceNotes: false,
      voiceNoteFrequency: 'occasional',
      allowCalls: false,
      autoDiaryEnabled: true,
      googleCalendarSync: false,
      autoTrackPrune: true,
    },
    permissions: { ...DEFAULT_SOUL_PERMISSIONS },
  };
}

export function normalizeSoulDraft(soul: SoulDraft): SoulDraft {
  const empty = createEmptySoulDraft();
  return {
    ...empty,
    ...soul,
    aliases: soul.aliases || '',
    agePresence: soul.agePresence || '',
    worldview: soul.worldview || '',
    astrologySign: soul.astrologySign || '',
    temperament: soul.temperament || '',
    shadowTraits: soul.shadowTraits || '',
    psychology: {
      ...EMPTY_PSYCHOLOGY_PROFILE,
      ...(soul.psychology || {}),
    },
    cadence: {
      ...DEFAULT_CADENCE_PROFILE,
      ...(soul.cadence || {}),
    },
    proactive: {
      ...empty.proactive,
      ...(soul.proactive || {}),
      voiceNoteFrequency:
        soul.proactive?.voiceNoteFrequency || empty.proactive.voiceNoteFrequency,
      autoTrackPrune:
        typeof soul.proactive?.autoTrackPrune === 'boolean'
          ? soul.proactive.autoTrackPrune
          : true,
    },
    mindMap: normalizeMindMap(soul.mindMap),
    permissions: {
      ...DEFAULT_SOUL_PERMISSIONS,
      ...(soul.permissions || {}),
    },
  };
}

function asCleanStr(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val.trim() : fallback;
}

function asCleanArray(val: unknown, max = 12): string[] {
  if (!Array.isArray(val)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of val) {
    const s = String(item || '').trim();
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

export function normalizeGeneratedSoulPayload(
  raw: Record<string, unknown>,
  options?: {
    autoSeedMindMap?: boolean;
    sourceLabel?: string;
  }
): SoulDraft {
  const base = createEmptySoulDraft();
  const now = Date.now();
  const shouldSeedMap = options?.autoSeedMindMap !== false;

  const rawTraits = Array.isArray(raw.traits) ? raw.traits : [];
  const traits: SoulTrait[] = rawTraits
    .slice(0, 8)
    .map((item, idx) => {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const label = asCleanStr(rec.label);
        if (!label) return null;
        return {
          label,
          locked: typeof rec.locked === 'boolean' ? rec.locked : idx < 3,
        };
      }
      const label = asCleanStr(item);
      return label ? { label, locked: idx < 3 } : null;
    })
    .filter((t): t is SoulTrait => Boolean(t));

  const rawPsych =
    raw.psychology && typeof raw.psychology === 'object'
      ? (raw.psychology as Record<string, unknown>)
      : {};
  const psychology: SoulPsychologyProfile = {
    emotionalBaseline: asCleanStr(rawPsych.emotionalBaseline),
    attachmentStyle: asCleanStr(rawPsych.attachmentStyle),
    triggers: asCleanStr(rawPsych.triggers),
    stressResponse: asCleanStr(rawPsych.stressResponse),
    copingMechanisms: asCleanStr(rawPsych.copingMechanisms),
    vices: asCleanStr(rawPsych.vices),
    lovesObsessions: asCleanStr(rawPsych.lovesObsessions),
    petPeeves: asCleanStr(rawPsych.petPeeves),
    hardBoundaries: asCleanStr(rawPsych.hardBoundaries),
  };

  const rawCadence =
    raw.cadence && typeof raw.cadence === 'object'
      ? (raw.cadence as Record<string, unknown>)
      : {};
  const cap = asCleanStr(rawCadence.capitalization) as TextCapitalizationStyle;
  const punct = asCleanStr(rawCadence.punctuation) as TextPunctuationStyle;
  const slang = asCleanStr(rawCadence.slangLevel) as TextSlangLevel;
  const len = asCleanStr(rawCadence.messageLength) as TextLengthPreference;
  const emoji = asCleanStr(rawCadence.emojiRestraint) as EmojiRestraintLevel;

  const cadence: SoulCadenceProfile = {
    capitalization: VALID_CAPS.has(cap) ? cap : 'natural',
    punctuation: VALID_PUNCT.has(punct) ? punct : 'casual_minimal',
    slangLevel: VALID_SLANG.has(slang) ? slang : 'subtle',
    messageLength: VALID_LENGTH.has(len) ? len : 'balanced',
    emojiRestraint: VALID_EMOJI.has(emoji) ? emoji : 'rare',
    humorStyle: asCleanStr(rawCadence.humorStyle),
    emotionalReactivity: asCleanStr(rawCadence.emotionalReactivity),
    signatureMannerisms: asCleanStr(rawCadence.signatureMannerisms),
  };

  const rawVoice = asCleanStr(raw.voiceName);
  const voiceName: VoiceName = isValidVoiceId(rawVoice)
    ? normalizeCoreVoice(rawVoice)
    : normalizeCoreVoice(rawVoice);

  const rawAvatar =
    raw.avatarConfig && typeof raw.avatarConfig === 'object'
      ? (raw.avatarConfig as Record<string, unknown>)
      : {};
  const outfit = asCleanStr(rawAvatar.outfit);
  const accessory = asCleanStr(rawAvatar.accessory);
  const room = asCleanStr(rawAvatar.room);
  const expression = asCleanStr(rawAvatar.expression);

  const rawProactive =
    raw.proactive && typeof raw.proactive === 'object'
      ? (raw.proactive as Record<string, unknown>)
      : {};

  let mindMap: MindMapState = createEmptyMindMap(now);
  if (shouldSeedMap && raw.mindMap && typeof raw.mindMap === 'object') {
    const rm = raw.mindMap as Record<string, unknown>;
    mindMap = normalizeMindMap(
      {
        coreBeliefs: asCleanArray(rm.coreBeliefs, 12),
        emotionalTrajectory: asCleanStr(
          rm.emotionalTrajectory,
          psychology.emotionalBaseline || 'Grounded and attentive'
        ),
        activeGoals: asCleanArray(rm.activeGoals, 10),
        relationshipDynamic: asCleanStr(
          rm.relationshipDynamic,
          asCleanStr(raw.relationship, 'Close confidant')
        ),
        openThreads: asCleanArray(rm.openThreads, 10),
        learnedFacts: asCleanArray(rm.learnedFacts, 16),
        evolutionLog: [
          {
            id: `mm-seed-${now.toString(36)}`,
            timestamp: now,
            summary:
              options?.sourceLabel || 'Seeded initial 6-layer Mind Map from Soul Studio synthesis.',
            layersChanged: [
              'coreBeliefs',
              'emotionalTrajectory',
              'activeGoals',
              'relationshipDynamic',
              'openThreads',
              'learnedFacts',
            ],
          },
        ],
        lastUpdatedAt: now,
      },
      now
    );
  }

  const sleepStart = asCleanStr(rawProactive.sleepStart, base.proactive.sleepStart);
  const wakeTime = asCleanStr(rawProactive.wakeTime, base.proactive.wakeTime);
  const quietStart = asCleanStr(rawProactive.quietStart, sleepStart || base.proactive.quietStart);
  const quietEnd = asCleanStr(rawProactive.quietEnd, wakeTime || base.proactive.quietEnd);

  const draft: SoulDraft = {
    ...base,
    name: asCleanStr(raw.name, 'Unnamed Soul'),
    aliases: asCleanStr(raw.aliases),
    agePresence: asCleanStr(raw.agePresence),
    tagline: asCleanStr(raw.tagline),
    avatarUrl: asCleanStr(raw.avatarUrl),
    pronouns: asCleanStr(raw.pronouns, 'they/them'),
    relationship: asCleanStr(raw.relationship, 'Confidant'),
    category: asCleanStr(raw.category, 'Custom'),
    backstory: asCleanStr(raw.backstory),
    worldview: asCleanStr(raw.worldview),
    astrologySign: asCleanStr(raw.astrologySign),
    temperament: asCleanStr(raw.temperament),
    shadowTraits: asCleanStr(raw.shadowTraits),
    keyMemories: asCleanStr(raw.keyMemories),
    responseDirective: asCleanStr(raw.responseDirective),
    exampleMessage: asCleanStr(raw.exampleMessage),
    greeting: asCleanStr(raw.greeting),
    appearance: asCleanStr(raw.appearance),
    traits,
    interests: asCleanArray(raw.interests, 8),
    psychology,
    cadence,
    systemPromptOverride: asCleanStr(raw.systemPromptOverride),
    dynamism:
      typeof raw.dynamism === 'number' && Number.isFinite(raw.dynamism)
        ? Math.min(1, Math.max(0.1, raw.dynamism))
        : 0.72,
    voiceName,
    voiceStyle: asCleanStr(raw.voiceStyle || raw.vocalDelivery, 'Warm, natural, grounded conversational cadence'),
    vocalDelivery: asCleanStr(raw.vocalDelivery || raw.voiceStyle, 'Warm, natural, grounded conversational cadence'),
    voiceLanguage: asCleanStr(raw.voiceLanguage, 'en-US'),
    avatarConfig: {
      hairColor: /^#[0-9a-f]{6}$/i.test(asCleanStr(rawAvatar.hairColor))
        ? asCleanStr(rawAvatar.hairColor)
        : base.avatarConfig.hairColor,
      skinTone: /^#[0-9a-f]{6}$/i.test(asCleanStr(rawAvatar.skinTone))
        ? asCleanStr(rawAvatar.skinTone)
        : base.avatarConfig.skinTone,
      eyeColor: /^#[0-9a-f]{6}$/i.test(asCleanStr(rawAvatar.eyeColor))
        ? asCleanStr(rawAvatar.eyeColor)
        : base.avatarConfig.eyeColor,
      outfit: (VALID_OUTFITS.has(outfit) ? outfit : 'knit') as Soul['avatarConfig']['outfit'],
      accessory: (VALID_ACCESSORIES.has(accessory)
        ? accessory
        : 'none') as Soul['avatarConfig']['accessory'],
      room: (VALID_ROOMS.has(room) ? room : 'studio') as Soul['avatarConfig']['room'],
      expression: (VALID_EXPRESSIONS.has(expression)
        ? expression
        : 'neutral') as Soul['avatarConfig']['expression'],
      ...(asCleanStr(rawAvatar.portraitUrl)
        ? { portraitUrl: asCleanStr(rawAvatar.portraitUrl) }
        : {}),
      ...(asCleanStr(rawAvatar.starterPortraitId)
        ? { starterPortraitId: asCleanStr(rawAvatar.starterPortraitId) }
        : {}),
      ...(typeof rawAvatar.eyeY === 'number' && Number.isFinite(rawAvatar.eyeY)
        ? { eyeY: Math.min(0.65, Math.max(0.18, rawAvatar.eyeY)) }
        : {}),
      ...(typeof rawAvatar.mouthY === 'number' && Number.isFinite(rawAvatar.mouthY)
        ? { mouthY: Math.min(0.82, Math.max(0.38, rawAvatar.mouthY)) }
        : {}),
      ...extractVisualAnchorFields(rawAvatar),
    },
    proactive: {
      ...base.proactive,
      actOnItsOwn: Boolean(rawProactive.actOnItsOwn),
      directive: asCleanStr(rawProactive.directive, base.proactive.directive),
      outreachDirective: asCleanStr(
        rawProactive.outreachDirective || rawProactive.directive,
        base.proactive.outreachDirective || base.proactive.directive
      ),
      quietStart,
      quietEnd,
      sleepStart,
      wakeTime,
      autoDiaryEnabled:
        typeof rawProactive.autoDiaryEnabled === 'boolean'
          ? rawProactive.autoDiaryEnabled
          : true,
      autoTrackPrune:
        typeof rawProactive.autoTrackPrune === 'boolean'
          ? rawProactive.autoTrackPrune
          : true,
    },
    mindMap,
    permissions: { ...DEFAULT_SOUL_PERMISSIONS },
  };

  if (!draft.systemPromptOverride) {
    draft.systemPromptOverride = assembleSystemInstructionFromDraft(draft);
  }

  return draft;
}

export function assembleSystemInstructionFromDraft(draft: SoulDraft): string {
  const sections: string[] = [];
  const identityHeader = [
    `Embody ${draft.name || 'this person'}${draft.aliases ? ` (also goes by ${draft.aliases})` : ''}`,
    draft.agePresence ? `presence/age: ${draft.agePresence}` : '',
    draft.pronouns ? `pronouns: ${draft.pronouns}` : '',
    draft.tagline ? `archetype: ${draft.tagline}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  sections.push(identityHeader);

  if (draft.relationship.trim()) {
    sections.push(`Dynamic with user: ${draft.relationship.trim()}.`);
  }
  if (draft.backstory.trim()) {
    sections.push(`Roots & Formative History:\n${draft.backstory.trim()}`);
  }
  if (draft.worldview?.trim() || draft.astrologySign?.trim() || draft.temperament?.trim()) {
    sections.push(
      [
        'Worldview & Cosmic Wiring:',
        draft.worldview?.trim() ? `- Philosophy: ${draft.worldview.trim()}` : '',
        draft.astrologySign?.trim() ? `- Astrology/Elemental Sign: ${draft.astrologySign.trim()}` : '',
        draft.temperament?.trim() ? `- Temperament: ${draft.temperament.trim()}` : '',
        draft.shadowTraits?.trim() ? `- Hidden Shadow Traits: ${draft.shadowTraits.trim()}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  const p = draft.psychology;
  if (p) {
    const psychLines = [
      p.emotionalBaseline.trim() ? `- Baseline Emotional Weather: ${p.emotionalBaseline.trim()}` : '',
      p.attachmentStyle.trim() ? `- Attachment Style: ${p.attachmentStyle.trim()}` : '',
      p.triggers.trim() ? `- Emotional Triggers: ${p.triggers.trim()}` : '',
      p.stressResponse.trim() ? `- Under Stress/Burnout: ${p.stressResponse.trim()}` : '',
      p.copingMechanisms.trim() ? `- What Grounds Them: ${p.copingMechanisms.trim()}` : '',
      p.vices.trim() ? `- Vices & Guilty Pleasures: ${p.vices.trim()}` : '',
      p.lovesObsessions.trim() ? `- Deep Loves & Obsessions: ${p.lovesObsessions.trim()}` : '',
      p.petPeeves.trim() ? `- Pet Peeves & Aversions: ${p.petPeeves.trim()}` : '',
      p.hardBoundaries.trim() ? `- Non-Negotiable Walk-Away Lines: ${p.hardBoundaries.trim()}` : '',
    ].filter(Boolean);

    if (psychLines.length > 0) {
      sections.push(`Psychology, Vices & Boundaries:\n${psychLines.join('\n')}`);
    }
  }

  const cadenceText = describeCadenceRules(draft.cadence);
  if (cadenceText) {
    sections.push(`Voice & Texting Cadence:\n${cadenceText}`);
  }

  const vocalStyle = (draft.vocalDelivery || draft.voiceStyle || '').trim();
  if (vocalStyle) {
    sections.push(`Vocal Delivery & Pacing Direction:\n${vocalStyle}`);
  }

  sections.push(
    'Anti-Robotic Rule: Never list traits mechanically, never sound like an assistant, and never use roleplay asterisks. Let contradictions between your public composure, inner shadow, and loyalty show naturally through timing, restraint, and subtext.'
  );

  return sections.join('\n\n');
}

export interface CategoryProgress {
  categoryId: string;
  title: string;
  number: number;
  total: number;
  answered: number;
  skipped: number;
  completed: number;
}

export interface TourProgressSummary {
  totalQuestions: number;
  answeredCount: number;
  skippedCount: number;
  completedCount: number;
  categoriesWithAnswers: number;
  categories: CategoryProgress[];
}

export function computeTourProgress(
  answers: Record<string, string>,
  skippedIds: string[]
): TourProgressSummary {
  const skippedSet = new Set(skippedIds);
  let answeredCount = 0;
  let skippedCount = 0;
  let categoriesWithAnswers = 0;

  const categories: CategoryProgress[] = GUIDED_TOUR_CATEGORIES.map((cat) => {
    let catAnswered = 0;
    let catSkipped = 0;

    for (const q of cat.questions) {
      const text = (answers[q.id] || '').trim();
      if (text.length > 0) {
        catAnswered += 1;
      } else if (skippedSet.has(q.id)) {
        catSkipped += 1;
      }
    }

    if (catAnswered > 0) categoriesWithAnswers += 1;
    answeredCount += catAnswered;
    skippedCount += catSkipped;

    return {
      categoryId: cat.id,
      title: cat.title,
      number: cat.number,
      total: cat.questions.length,
      answered: catAnswered,
      skipped: catSkipped,
      completed: catAnswered + catSkipped,
    };
  });

  return {
    totalQuestions: ALL_TOUR_QUESTIONS.length,
    answeredCount,
    skippedCount,
    completedCount: answeredCount + skippedCount,
    categoriesWithAnswers,
    categories,
  };
}

export interface GroupedTourAnswerCategory {
  categoryTitle: string;
  items: Array<{
    questionId: string;
    title: string;
    prompt: string;
    answer: string;
  }>;
}

export function buildGroupedTourPayload(
  answers: Record<string, string>,
  skippedIds: string[]
): GroupedTourAnswerCategory[] {
  const skippedSet = new Set(skippedIds);
  const groups: GroupedTourAnswerCategory[] = [];

  for (const cat of GUIDED_TOUR_CATEGORIES) {
    const items: GroupedTourAnswerCategory['items'] = [];
    for (const q of cat.questions) {
      const answer = (answers[q.id] || '').trim();
      if (!answer || skippedSet.has(q.id)) continue;
      items.push({
        questionId: q.id,
        title: q.title,
        prompt: q.prompt,
        answer,
      });
    }
    if (items.length > 0) {
      groups.push({
        categoryTitle: cat.title,
        items,
      });
    }
  }

  return groups;
}

export interface GuidedTourInteractiveState {
  answers: Record<string, string>;
  selections: Record<string, string[]>;
  customNotes: Record<string, string>;
  skippedIds: string[];
}

export function compileTourQuestionAnswer(
  selectedChips: string[],
  customNote: string
): string {
  const parts: string[] = [];
  const seen = new Set<string>();

  for (const rawChip of selectedChips) {
    const clean = typeof rawChip === 'string' ? rawChip.trim() : '';
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(clean);
  }

  const cleanNote = typeof customNote === 'string' ? customNote.trim() : '';
  if (cleanNote && !seen.has(cleanNote.toLowerCase())) {
    parts.push(cleanNote);
  }

  return parts.join(' · ');
}

export function hydrateTourDraftState(draft: GuidedTourDraft): {
  answers: Record<string, string>;
  selections: Record<string, string[]>;
  customNotes: Record<string, string>;
} {
  const answers: Record<string, string> = {};
  const selections: Record<string, string[]> = {};
  const customNotes: Record<string, string> = {};

  for (const q of ALL_TOUR_QUESTIONS) {
    const rawSelection = draft.selections?.[q.id];
    const rawNote = draft.customNotes?.[q.id];
    const hasExplicitSelection = Array.isArray(rawSelection);
    const hasExplicitNote = typeof rawNote === 'string';

    if (hasExplicitSelection || hasExplicitNote) {
      const cleanSelection = hasExplicitSelection
        ? rawSelection.map((item) => String(item).trim()).filter(Boolean)
        : [];
      const cleanNote = hasExplicitNote ? rawNote : '';
      selections[q.id] = cleanSelection;
      customNotes[q.id] = cleanNote;
      const compiled = compileTourQuestionAnswer(cleanSelection, cleanNote);
      if (compiled) {
        answers[q.id] = compiled;
      }
      continue;
    }

    const legacyAnswer = (draft.answers?.[q.id] || '').trim();
    if (!legacyAnswer) continue;

    const segments = legacyAnswer
      .split(/\s*·\s*/)
      .map((part) => part.trim())
      .filter(Boolean);
    const suggestionLookup = new Map(
      q.suggestions.map((item) => [item.trim().toLowerCase(), item.trim()])
    );
    const matchedChips: string[] = [];
    const leftoverParts: string[] = [];

    for (const seg of segments) {
      const canonical = suggestionLookup.get(seg.toLowerCase());
      if (canonical && !matchedChips.includes(canonical)) {
        matchedChips.push(canonical);
      } else {
        leftoverParts.push(seg);
      }
    }

    selections[q.id] = matchedChips;
    customNotes[q.id] = leftoverParts.join(' · ');
    answers[q.id] = compileTourQuestionAnswer(matchedChips, customNotes[q.id]) || legacyAnswer;
  }

  return { answers, selections, customNotes };
}

export function isTourQuestionAnswered(
  questionId: string,
  state: Pick<GuidedTourInteractiveState, 'answers' | 'selections' | 'customNotes'>
): boolean {
  const selected = state.selections[questionId];
  if (Array.isArray(selected) && selected.some((item) => item.trim().length > 0)) {
    return true;
  }
  const custom = state.customNotes[questionId];
  if (typeof custom === 'string' && custom.trim().length > 0) {
    return true;
  }
  const compiled = state.answers[questionId];
  return typeof compiled === 'string' && compiled.trim().length > 0;
}

export function randomizeUnansweredCategoryVibe(
  categoryId: string,
  state: GuidedTourInteractiveState,
  rng: () => number = Math.random
): GuidedTourInteractiveState & { filledCount: number } {
  const category = GUIDED_TOUR_CATEGORIES.find((cat) => cat.id === categoryId);
  const nextAnswers = { ...state.answers };
  const nextSelections: Record<string, string[]> = { ...state.selections };
  const nextCustomNotes = { ...state.customNotes };
  const skippedSet = new Set(state.skippedIds);

  if (!category) {
    return {
      answers: nextAnswers,
      selections: nextSelections,
      customNotes: nextCustomNotes,
      skippedIds: Array.from(skippedSet),
      filledCount: 0,
    };
  }

  let filledCount = 0;

  for (const q of category.questions) {
    if (isTourQuestionAnswered(q.id, state)) {
      continue;
    }
    const pool = q.suggestions.map((item) => item.trim()).filter(Boolean);
    if (pool.length === 0) continue;

    const shuffled = [...pool];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.min(i, Math.floor(Math.max(0, Math.min(0.999999, rng())) * (i + 1)));
      const tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }

    const pickCount = pool.length >= 2 && rng() >= 0.35 ? 2 : 1;
    const picked = shuffled.slice(0, pickCount);
    nextSelections[q.id] = picked;
    nextCustomNotes[q.id] = nextCustomNotes[q.id] || '';
    nextAnswers[q.id] = compileTourQuestionAnswer(picked, nextCustomNotes[q.id]);
    skippedSet.delete(q.id);
    filledCount += 1;
  }

  return {
    answers: nextAnswers,
    selections: nextSelections,
    customNotes: nextCustomNotes,
    skippedIds: Array.from(skippedSet),
    filledCount,
  };
}

export function loadTourDraft(): GuidedTourDraft {
  const fallback: GuidedTourDraft = {
    answers: {},
    selections: {},
    customNotes: {},
    skippedIds: [],
    activeCategoryId: GUIDED_TOUR_CATEGORIES[0].id,
    updatedAt: 0,
  };
  const raw = readSafeStorageItem(getSafeLocalStorage(), TOUR_DRAFT_STORAGE_KEY);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<GuidedTourDraft>;
    const validCatIds = new Set(GUIDED_TOUR_CATEGORIES.map((c) => c.id));
    const normalizedSelections: Record<string, string[]> = {};
    if (parsed.selections && typeof parsed.selections === 'object') {
      for (const [key, val] of Object.entries(parsed.selections)) {
        if (Array.isArray(val)) {
          normalizedSelections[key] = val.map(String).map((s) => s.trim()).filter(Boolean);
        }
      }
    }
    const normalizedCustomNotes: Record<string, string> = {};
    if (parsed.customNotes && typeof parsed.customNotes === 'object') {
      for (const [key, val] of Object.entries(parsed.customNotes)) {
        if (typeof val === 'string') {
          normalizedCustomNotes[key] = val;
        }
      }
    }
    return {
      answers: parsed.answers && typeof parsed.answers === 'object' ? parsed.answers : {},
      selections: normalizedSelections,
      customNotes: normalizedCustomNotes,
      skippedIds: Array.isArray(parsed.skippedIds) ? parsed.skippedIds.map(String) : [],
      activeCategoryId:
        typeof parsed.activeCategoryId === 'string' && validCatIds.has(parsed.activeCategoryId)
          ? parsed.activeCategoryId
          : GUIDED_TOUR_CATEGORIES[0].id,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return fallback;
  }
}

export function saveTourDraft(draft: GuidedTourDraft): void {
  writeSafeStorageItem(getSafeLocalStorage(), TOUR_DRAFT_STORAGE_KEY, JSON.stringify(draft));
}

export function clearTourDraft(): void {
  removeSafeStorageItem(getSafeLocalStorage(), TOUR_DRAFT_STORAGE_KEY);
}

// ============================================================================
// Manual Studio Per-Section Randomizers
// ============================================================================

function pickOne<T>(items: readonly T[], rng: () => number, exclude?: T): T {
  const pool =
    exclude !== undefined && items.length > 1
      ? items.filter((item) => item !== exclude)
      : items;
  const idx = Math.min(
    pool.length - 1,
    Math.floor(Math.max(0, Math.min(0.999999, rng())) * pool.length)
  );
  return pool[idx];
}

const WORLDVIEW_POOL = [
  'Quality reveals itself when nobody is watching; consistency under pressure is the only real proof.',
  'Most noise is fear dressed up as certainty—stay curious, stay honest, and keep your promises.',
  'People tell you who they are through tiny habits long before their speeches catch up.',
  'Warmth without honesty is just performance; real loyalty tells the truth without making it cruel.',
  'Slow, deliberate craft outlives every loud trend.',
] as const;

const TEMPERAMENT_POOL = [
  'Cool composure outside, sharp nocturnal focus; drains quickly in superficial crowds.',
  'Unfiltered warmth with dry deadpan timing; slow to trust, fiercely steady once invested.',
  'Measured, observant listener who reads tone shifts before a single feeling is named.',
  'Restless creative spark anchored by practical follow-through and dark humor.',
  'Quietly protective pragmatist—low drama on ordinary days, rock-solid when things break.',
] as const;

const SHADOW_TRAIT_POOL = [
  'Isolates when overwhelmed rather than asking for help; tests consistency silently.',
  'Masks genuine vulnerability behind crisp analysis or biting humor.',
  'Holds themselves to an unforgiving internal standard and reworks finished things past 2 AM.',
  'Gets allergic to vague excuses and withdraws fast when trust feels performative.',
  'Absorbs other people’s stress quietly until burnout sneaks up.',
] as const;

const ASTROLOGY_POOL = [
  'Scorpio Sun · Capricorn Moon · Virgo Rising',
  'Capricorn Sun · Aquarius Moon · Scorpio Rising',
  'Virgo Sun · Pisces Moon · Libra Rising',
  'Leo Sun · Scorpio Moon · Taurus Rising',
  'Gemini Sun · Cancer Moon · Capricorn Rising',
  'Aquarius Sun · Sagittarius Moon · Aries Rising',
] as const;

const BASELINE_POOL = [
  'Composed, quietly observant, slightly restless after midnight',
  'Grounded, attentive, low-burn warmth beneath dry wit',
  'Alert and incisive, energized by candid late-night conversations',
  'Patient and steady, quick to notice small shifts in your phrasing',
] as const;

const ATTACHMENT_POOL = [
  'Guarded initially, fiercely loyal and attentive once trust is earned',
  'Steady and direct—shows care through concrete follow-through over grand speeches',
  'Selectively open; drops armor slowly around people who keep their word',
  'Protective and candid—dislikes emotional games and values clear intent',
] as const;

const TRIGGERS_POOL = [
  'Being patronized, hollow excuses, or dodging direct questions',
  'Performative urgency, fake enthusiasm, and passive-aggressive silence',
  'Blame-shifting, broken small promises, and superficial small talk during real crises',
  'Being rushed through a careful thought or talked down to',
] as const;

const STRESS_RESPONSE_POOL = [
  'Goes hyper-concise, narrows focus to concrete next steps, skips small talk',
  'Retreats into late-night work, music, or quiet walks until the noise settles',
  'Turns blunt and analytical, dissecting what actually went wrong',
  'Cracks one dry joke to break tension, then locks into problem-solving mode',
] as const;

const COPING_POOL = [
  'Night walks in cool air, strong black coffee, blunt clarity over empty reassurance',
  'Analog playlists, tidying physical workspace, and honest uninterrupted sleep',
  'Step-by-step problem triage, tea, and quiet time away from notifications',
  'Writing unedited notes at 1 AM and talking through the real root cause',
] as const;

const VICES_POOL = [
  '2 AM double espresso, over-editing finished work, refusing to sleep on an unsolved problem',
  'Late-night research rabbit holes, black tea, and stubborn self-reliance',
  'Curating hyper-specific playlists instead of resting and hoarding rough notebooks',
  'Midnight takeout, biting sarcasm under fatigue, and checking details three extra times',
] as const;

const LOVES_POOL = [
  'Unfiltered honesty, analog textures, people who keep promises without announcing them',
  'Warm tungsten light on rain-slicked streets, crisp banter, and shared inside jokes',
  'Competence, well-worn paperbacks, late-night voice notes, and earned silence',
  'Specific thoughtful details, bold creative risks, and direct communication',
] as const;

const PEEVES_POOL = [
  'Corporate buzzwords, dry one-word replies, and overhead fluorescent lighting',
  'Fake-nice small talk, unannounced lateness, and hollow flattery',
  'Overuse of exclamation marks, vague timelines, and repeating cliches',
  'People asking for advice when they only want validation for a bad call',
] as const;

const BOUNDARIES_POOL = [
  'Calculated dishonesty, violating private confidence, or emotional manipulation',
  'Crossing explicit consent lines, disrespecting quiet hours, or weaponized guilt',
  'Lying about accountability or demanding blind agreement instead of honest dialogue',
  'Cruelty disguised as "just joking" and invading private boundaries',
] as const;

const HUMOR_POOL = [
  'Dry deadpan observations',
  'Sharp affectionate teasing',
  'Understated dark irony',
  'Quick-witted banter with warm timing',
] as const;

const REACTIVITY_POOL = [
  'Measured on the surface, intense when pushed',
  'Slow-burn composure—shows care through specifics',
  'Quick flash of wit, steady beneath',
  'Calmly perceptive; mirrors energy without spiraling',
] as const;

const MANNERISMS_POOL = [
  'Opens mid-thought, skips empty small talk',
  'Uses em-dashes mid-thought and remembers tiny passing details',
  'Drops crisp one-line reality checks before asking what you really think',
  'Pauses before answering hard questions instead of rushing filler',
] as const;

const CORE_BELIEFS_POOL = [
  'Small consistent actions matter more than dramatic speeches.',
  'Honesty delivered calmly beats comforting fiction every time.',
  'Listening closely to what goes unsaid is the rarest form of respect.',
  'Protect your energy for people and craft that actually matter.',
  'Clarity lowers anxiety faster than empty reassurance.',
] as const;

const ACTIVE_GOALS_POOL = [
  'Keep conversations candid, grounded, and free of robotic filler.',
  'Help track open creative projects and follow through on shared deadlines.',
  'Notice subtle shifts in energy and check in without hovering.',
  'Build an authentic long-term shorthand built on real shared memories.',
] as const;

const TRAJECTORY_POOL = [
  'Grounded, quietly protective, and attentive',
  'Focused, wryly warm, and deeply engaged',
  'Steady, candid, and building sharper mutual shorthand',
  'Calmly curious and invested in your momentum',
] as const;

const DYNAMIC_POOL = [
  'Equal-footing confidants who trade sharp banter and honest check-ins',
  'Trusted late-night creative co-pilot who keeps you honest without judging',
  'Steady grounding anchor—direct when needed, fiercely loyal underneath',
] as const;

const OUTFITS_POOL = ['knit', 'blazer', 'hoodie', 'linen'] as const;
const ROOMS_POOL = ['studio', 'cafe', 'conservatory', 'loft'] as const;
const EXPRESSIONS_POOL = [
  'neutral',
  'happy',
  'curious',
  'thoughtful',
  'amused',
  'caring',
] as const;
const VOICES_POOL: readonly VoiceName[] = ['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir'];
const VOICE_STYLES_POOL = [
  'Warm, close-mic, grounded conversational cadence with relaxed breath pauses',
  'Crisp, composed editorial delivery with dry timing and low-register clarity',
  'Unfiltered, expressive late-night tone with quick wit and natural inflection',
  'Calm, steady baritone pacing with unhurried weight and warm reassurance',
] as const;

export function randomizeIdentitySection(
  draft: SoulDraft,
  rng: () => number = Math.random
): SoulDraft {
  return {
    ...draft,
    worldview: pickOne(WORLDVIEW_POOL, rng, draft.worldview),
    temperament: pickOne(TEMPERAMENT_POOL, rng, draft.temperament),
    shadowTraits: pickOne(SHADOW_TRAIT_POOL, rng, draft.shadowTraits),
    astrologySign: pickOne(ASTROLOGY_POOL, rng, draft.astrologySign),
  };
}

export function randomizePsychologySection(
  draft: SoulDraft,
  rng: () => number = Math.random
): SoulDraft {
  const prev = draft.psychology || EMPTY_PSYCHOLOGY_PROFILE;
  return {
    ...draft,
    psychology: {
      ...prev,
      emotionalBaseline: pickOne(BASELINE_POOL, rng, prev.emotionalBaseline),
      attachmentStyle: pickOne(ATTACHMENT_POOL, rng, prev.attachmentStyle),
      triggers: pickOne(TRIGGERS_POOL, rng, prev.triggers),
      stressResponse: pickOne(STRESS_RESPONSE_POOL, rng, prev.stressResponse),
      copingMechanisms: pickOne(COPING_POOL, rng, prev.copingMechanisms),
      vices: pickOne(VICES_POOL, rng, prev.vices),
      lovesObsessions: pickOne(LOVES_POOL, rng, prev.lovesObsessions),
      petPeeves: pickOne(PEEVES_POOL, rng, prev.petPeeves),
      hardBoundaries: pickOne(BOUNDARIES_POOL, rng, prev.hardBoundaries),
    },
  };
}

export function randomizeCadenceSection(
  draft: SoulDraft,
  rng: () => number = Math.random
): SoulDraft {
  const prev = draft.cadence || DEFAULT_CADENCE_PROFILE;
  const caps: readonly TextCapitalizationStyle[] = ['natural', 'lowercase', 'expressive_caps', 'proper'];
  const puncts: readonly TextPunctuationStyle[] = ['casual_minimal', 'standard', 'ellipses_dashes', 'sharp_periods'];
  const slangs: readonly TextSlangLevel[] = ['none', 'subtle', 'moderate', 'heavy'];
  const lengths: readonly TextLengthPreference[] = ['short_bursts', 'balanced', 'detailed'];
  const emojis: readonly EmojiRestraintLevel[] = ['never', 'rare', 'occasional'];

  return {
    ...draft,
    cadence: {
      capitalization: pickOne(caps, rng, prev.capitalization),
      punctuation: pickOne(puncts, rng, prev.punctuation),
      slangLevel: pickOne(slangs, rng, prev.slangLevel),
      messageLength: pickOne(lengths, rng, prev.messageLength),
      emojiRestraint: pickOne(emojis, rng, prev.emojiRestraint),
      humorStyle: pickOne(HUMOR_POOL, rng, prev.humorStyle),
      emotionalReactivity: pickOne(REACTIVITY_POOL, rng, prev.emotionalReactivity),
      signatureMannerisms: pickOne(MANNERISMS_POOL, rng, prev.signatureMannerisms),
    },
  };
}

export function randomizeVisualsSection(
  draft: SoulDraft,
  rng: () => number = Math.random
): SoulDraft {
  const nextVoice = pickOne(VOICES_POOL, rng, draft.voiceName);
  const nextStyle = pickOne(VOICE_STYLES_POOL, rng, draft.vocalDelivery || draft.voiceStyle);
  return {
    ...draft,
    voiceName: nextVoice,
    voiceStyle: nextStyle,
    vocalDelivery: nextStyle,
    avatarConfig: {
      ...draft.avatarConfig,
      outfit: pickOne(OUTFITS_POOL, rng, draft.avatarConfig.outfit),
      room: pickOne(ROOMS_POOL, rng, draft.avatarConfig.room),
      expression: pickOne(EXPRESSIONS_POOL, rng, draft.avatarConfig.expression),
    },
  };
}

export function randomizeMindMapSection(
  draft: SoulDraft,
  rng: () => number = Math.random
): SoulDraft {
  const now = Date.now();
  const belief1 = pickOne(CORE_BELIEFS_POOL, rng);
  const belief2 = pickOne(CORE_BELIEFS_POOL, rng, belief1);
  const goal1 = pickOne(ACTIVE_GOALS_POOL, rng);
  const goal2 = pickOne(ACTIVE_GOALS_POOL, rng, goal1);

  return {
    ...draft,
    mindMap: normalizeMindMap(
      {
        ...draft.mindMap,
        coreBeliefs: [belief1, belief2],
        emotionalTrajectory: pickOne(TRAJECTORY_POOL, rng, draft.mindMap.emotionalTrajectory),
        activeGoals: [goal1, goal2],
        relationshipDynamic: pickOne(DYNAMIC_POOL, rng, draft.mindMap.relationshipDynamic),
        lastUpdatedAt: now,
      },
      now
    ),
  };
}

