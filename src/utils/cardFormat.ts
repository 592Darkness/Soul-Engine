import {
  DEFAULT_SOUL_PERMISSIONS,
  type CalendarEvent,
  type DiaryEntry,
  type EmojiRestraintLevel,
  type ExpressionState,
  type JournalEntry,
  type MemoryItem,
  type MindMapState,
  type ServicePermissionLevel,
  type Soul,
  type SoulCadenceProfile,
  type SoulPsychologyProfile,
  type SoulServicePermissions,
  type SoulTrait,
  type TextCapitalizationStyle,
  type TextLengthPreference,
  type TextPunctuationStyle,
  type TextSlangLevel,
} from '../types/soul';
import { getVoiceMeta, isValidVoiceId } from '../constants/geminiVoices';
import { normalizeMindMap } from './mindMapEngine';
import { extractVisualAnchorFields } from './visualAnchor';

export interface SoulEngineCardExport {
  spec: 'soul_engine_card_v2';
  spec_version: '2.0';
  data: {
    name: string;
    description: string;
    personality: string;
    scenario: string;
    first_mes: string;
    mes_example: string;
    system_prompt: string;
    creator_notes?: string;
    soul_engine_ext: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'>;
    journals: Array<Omit<JournalEntry, 'id' | 'soulId' | 'createdAt'>>;
    memories: Array<Omit<MemoryItem, 'id' | 'soulId' | 'createdAt' | 'embedding'>>;
    diaries?: Array<Omit<DiaryEntry, 'id' | 'soulId' | 'createdAt'>>;
    calendarEvents?: Array<Omit<CalendarEvent, 'id' | 'soulId'>>;
  };
}

export interface ParsedImportedCardPayload {
  soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'>;
  journals: Array<Omit<JournalEntry, 'id' | 'soulId' | 'createdAt'>>;
  memories: Array<Omit<MemoryItem, 'id' | 'soulId' | 'createdAt'>>;
  diaries: Array<Omit<DiaryEntry, 'id' | 'soulId' | 'createdAt'>>;
  calendarEvents: Array<Omit<CalendarEvent, 'id' | 'soulId'>>;
}

const VALID_OUTFITS = new Set(['knit', 'blazer', 'hoodie', 'linen']);
const VALID_ACCESSORIES = new Set(['none', 'glasses', 'headphones']);
const VALID_ROOMS = new Set(['studio', 'cafe', 'conservatory', 'loft']);
const VALID_EXPRESSIONS = new Set<ExpressionState>([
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
const VALID_PERM_LEVELS = new Set<ServicePermissionLevel>(['off', 'read', 'propose_actions']);

function cleanStr(val: unknown, fallback = ''): string {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed || fallback;
  }
  return fallback;
}

function asObj(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function normalizeTraits(raw: unknown, fallbackPersonality?: string): SoulTrait[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item): SoulTrait | null => {
        if (typeof item === 'string') {
          const label = item.trim();
          return label ? { label, locked: false } : null;
        }
        if (item && typeof item === 'object') {
          const obj = item as { label?: unknown; locked?: unknown };
          const label = String(obj.label || '').trim();
          return label ? { label, locked: Boolean(obj.locked) } : null;
        }
        return null;
      })
      .filter((t): t is SoulTrait => Boolean(t));
  }
  return String(fallbackPersonality || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8)
    .map((label) => ({ label, locked: false }));
}

function normalizePsychology(raw: unknown): SoulPsychologyProfile {
  const obj = asObj(raw);
  return {
    emotionalBaseline: cleanStr(obj.emotionalBaseline),
    attachmentStyle: cleanStr(obj.attachmentStyle),
    triggers: cleanStr(obj.triggers),
    stressResponse: cleanStr(obj.stressResponse),
    copingMechanisms: cleanStr(obj.copingMechanisms),
    vices: cleanStr(obj.vices),
    lovesObsessions: cleanStr(obj.lovesObsessions),
    petPeeves: cleanStr(obj.petPeeves),
    hardBoundaries: cleanStr(obj.hardBoundaries),
  };
}

function normalizeCadence(raw: unknown): SoulCadenceProfile {
  const obj = asObj(raw);
  const cap = cleanStr(obj.capitalization) as TextCapitalizationStyle;
  const punct = cleanStr(obj.punctuation) as TextPunctuationStyle;
  const slang = cleanStr(obj.slangLevel) as TextSlangLevel;
  const len = cleanStr(obj.messageLength) as TextLengthPreference;
  const emoji = cleanStr(obj.emojiRestraint) as EmojiRestraintLevel;

  return {
    capitalization: VALID_CAPS.has(cap) ? cap : 'natural',
    punctuation: VALID_PUNCT.has(punct) ? punct : 'casual_minimal',
    slangLevel: VALID_SLANG.has(slang) ? slang : 'subtle',
    messageLength: VALID_LENGTH.has(len) ? len : 'balanced',
    emojiRestraint: VALID_EMOJI.has(emoji) ? emoji : 'rare',
    humorStyle: cleanStr(obj.humorStyle),
    emotionalReactivity: cleanStr(obj.emotionalReactivity),
    signatureMannerisms: cleanStr(obj.signatureMannerisms),
  };
}

function normalizePermissions(raw: unknown): SoulServicePermissions {
  const obj = asObj(raw);
  const pick = (key: keyof SoulServicePermissions): ServicePermissionLevel => {
    const val = cleanStr(obj[key]) as ServicePermissionLevel;
    return VALID_PERM_LEVELS.has(val) ? val : DEFAULT_SOUL_PERMISSIONS[key];
  };
  return {
    gmail: pick('gmail'),
    calendar: pick('calendar'),
    tasks: pick('tasks'),
    drive: pick('drive'),
    contacts: pick('contacts'),
    icsCalendar: pick('icsCalendar'),
    github: pick('github'),
    localNotes: pick('localNotes'),
    customWebhook: pick('customWebhook'),
  };
}

export function exportSoulCard(
  soul: Soul,
  journals: JournalEntry[],
  memories: MemoryItem[],
  diaries: DiaryEntry[] = [],
  calendarEvents: CalendarEvent[] = []
): SoulEngineCardExport {
  const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = soul;
  const fullExt: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'> = {
    ...rest,
    aliases: soul.aliases || '',
    agePresence: soul.agePresence || '',
    worldview: soul.worldview || '',
    astrologySign: soul.astrologySign || '',
    temperament: soul.temperament || '',
    shadowTraits: soul.shadowTraits || '',
    vocalDelivery: soul.vocalDelivery || soul.voiceStyle || '',
    psychology: normalizePsychology(soul.psychology),
    cadence: normalizeCadence(soul.cadence),
    permissions: normalizePermissions(soul.permissions),
  };

  const soulJournals = journals
    .filter((j) => j.soulId === soul.id)
    .map(({ title, keywords, content, photoUrl, pinnedAlways }) => ({
      title,
      keywords,
      content,
      ...(photoUrl ? { photoUrl } : {}),
      pinnedAlways,
    }));
  const soulMemories = memories
    .filter((m) => m.soulId === soul.id)
    .map(({ summary, category, tier, importance, pinned }) => ({
      summary,
      category,
      tier: tier || 'long',
      importance,
      pinned,
    }));
  const soulDiaries = diaries
    .filter((d) => d.soulId === soul.id)
    .map(({ dateStr, title, entry, mood }) => ({
      dateStr,
      title,
      entry,
      mood,
    }));
  const soulCalendarEvents = calendarEvents
    .filter((ev) => ev.soulId === soul.id)
    .map(({ title, dateTimeISO, notes, source, googleEventId }) => ({
      title,
      dateTimeISO,
      notes,
      ...(source ? { source } : {}),
      ...(googleEventId ? { googleEventId } : {}),
    }));

  return {
    spec: 'soul_engine_card_v2',
    spec_version: '2.0',
    data: {
      name: soul.name,
      description: soul.backstory,
      personality: soul.traits.map((t) => t.label).join(', '),
      scenario: soul.learnedContext || soul.sharedNotes,
      first_mes: soul.greeting,
      mes_example: soul.exampleMessage,
      system_prompt: soul.responseDirective,
      ...(soul.authorsNote ? { creator_notes: soul.authorsNote } : {}),
      soul_engine_ext: fullExt,
      journals: soulJournals,
      memories: soulMemories,
      ...(soulDiaries.length > 0 ? { diaries: soulDiaries } : {}),
      ...(soulCalendarEvents.length > 0 ? { calendarEvents: soulCalendarEvents } : {}),
    },
  };
}

export function parseImportedCard(rawJson: string): ParsedImportedCardPayload {
  const rawParsed = JSON.parse(rawJson) as unknown;
  if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
    throw new Error('Character JSON must be an object.');
  }
  const parsed = rawParsed as Record<string, unknown>;
  const hasV2Data = Boolean(
    parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
  );
  const data = (hasV2Data ? parsed.data : parsed) as Record<string, unknown>;

  const rawExt =
    data.soul_engine_ext && typeof data.soul_engine_ext === 'object'
      ? data.soul_engine_ext
      : data.dollhouse_ext && typeof data.dollhouse_ext === 'object'
        ? data.dollhouse_ext
        : parsed.soul_engine_ext && typeof parsed.soul_engine_ext === 'object'
          ? parsed.soul_engine_ext
          : null;
  const ext = asObj(rawExt);

  const pick = (key: string): unknown =>
    ext[key] !== undefined ? ext[key] : data[key] !== undefined ? data[key] : parsed[key];

  const name = cleanStr(pick('name') ?? data.name, 'Imported Soul');
  if (!name) {
    throw new Error('Character card is missing a name.');
  }

  const traits = normalizeTraits(pick('traits'), cleanStr(data.personality));

  const rawVoice = cleanStr(pick('voiceName'));
  const voiceName = isValidVoiceId(rawVoice) ? getVoiceMeta(rawVoice).id : 'Kore';

  const rawDynamism = pick('dynamism');
  const dynamism =
    typeof rawDynamism === 'number' && Number.isFinite(rawDynamism)
      ? Math.min(1, Math.max(0.1, rawDynamism))
      : 0.65;

  const rawAvatar = asObj(pick('avatarConfig'));
  const outfit = cleanStr(rawAvatar.outfit);
  const accessory = cleanStr(rawAvatar.accessory);
  const room = cleanStr(rawAvatar.room);
  const expression = cleanStr(rawAvatar.expression);
  const portraitUrl = cleanStr(rawAvatar.portraitUrl);
  const starterPortraitId = cleanStr(rawAvatar.starterPortraitId);
  const eyeY =
    typeof rawAvatar.eyeY === 'number' && Number.isFinite(rawAvatar.eyeY)
      ? Math.min(0.65, Math.max(0.18, rawAvatar.eyeY))
      : undefined;
  const mouthY =
    typeof rawAvatar.mouthY === 'number' && Number.isFinite(rawAvatar.mouthY)
      ? Math.min(0.82, Math.max(0.38, rawAvatar.mouthY))
      : undefined;

  const rawProactive = asObj(pick('proactive'));
  const sleepStart = cleanStr(rawProactive.sleepStart, '00:00');
  const wakeTime = cleanStr(rawProactive.wakeTime, '08:00');
  const quietStart = cleanStr(rawProactive.quietStart, '23:00');
  const quietEnd = cleanStr(rawProactive.quietEnd, '07:30');

  const rawInterests = pick('interests');
  const interests = Array.isArray(rawInterests)
    ? Array.from(
        new Set(rawInterests.map((item) => String(item || '').trim()).filter(Boolean))
      )
    : [];

  const clonedVoiceProfile = cleanStr(pick('clonedVoiceProfile'));
  const rawVoiceStyle = cleanStr(
    pick('voiceStyle') ?? pick('vocalDelivery'),
    'Natural, warm, expressive conversational voice'
  );
  const rawVocalDelivery = cleanStr(pick('vocalDelivery') ?? pick('voiceStyle'));

  const soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'> = {
    name,
    aliases: cleanStr(pick('aliases')),
    agePresence: cleanStr(pick('agePresence')),
    tagline: cleanStr(pick('tagline'), 'Custom Imported Companion'),
    avatarUrl: cleanStr(pick('avatarUrl') ?? data.avatar),
    pronouns: cleanStr(pick('pronouns'), 'they/them'),
    relationship: cleanStr(pick('relationship'), 'Close Friend'),
    category: cleanStr(pick('category'), 'Custom'),
    backstory: cleanStr(pick('backstory') ?? data.description),
    worldview: cleanStr(pick('worldview')),
    astrologySign: cleanStr(pick('astrologySign')),
    temperament: cleanStr(pick('temperament')),
    shadowTraits: cleanStr(pick('shadowTraits')),
    keyMemories: cleanStr(pick('keyMemories')),
    responseDirective: cleanStr(
      pick('responseDirective') ?? data.system_prompt,
      'Text naturally like WhatsApp with zero asterisks or roleplay.'
    ),
    exampleMessage: cleanStr(pick('exampleMessage') ?? data.mes_example),
    greeting: cleanStr(
      pick('greeting') ?? data.first_mes,
      `Hey! It's ${name}. How's your day going?`
    ),
    appearance: cleanStr(pick('appearance')),
    traits,
    interests,
    psychology: normalizePsychology(pick('psychology')),
    cadence: normalizeCadence(pick('cadence')),
    learnedContext: cleanStr(pick('learnedContext') ?? data.scenario),
    sharedNotes: cleanStr(pick('sharedNotes')),
    authorsNote: cleanStr(
      pick('authorsNote') ?? data.creator_notes ?? data.post_history_instructions
    ),
    mindMap: normalizeMindMap(pick('mindMap') as Partial<MindMapState> | undefined),
    systemPromptOverride: cleanStr(pick('systemPromptOverride')),
    dynamism,
    voiceName,
    voiceStyle: rawVoiceStyle,
    vocalDelivery: rawVocalDelivery || rawVoiceStyle,
    voiceLanguage: cleanStr(pick('voiceLanguage'), 'en-US'),
    ...(clonedVoiceProfile ? { clonedVoiceProfile } : {}),
    avatarConfig: {
      hairColor: cleanStr(rawAvatar.hairColor, '#3C2A21'),
      skinTone: cleanStr(rawAvatar.skinTone, '#E0B99B'),
      eyeColor: cleanStr(rawAvatar.eyeColor, '#4E3929'),
      outfit: (VALID_OUTFITS.has(outfit) ? outfit : 'knit') as Soul['avatarConfig']['outfit'],
      accessory: (VALID_ACCESSORIES.has(accessory)
        ? accessory
        : 'none') as Soul['avatarConfig']['accessory'],
      room: (VALID_ROOMS.has(room) ? room : 'studio') as Soul['avatarConfig']['room'],
      expression: (VALID_EXPRESSIONS.has(expression as ExpressionState)
        ? expression
        : 'happy') as ExpressionState,
      ...(portraitUrl ? { portraitUrl } : {}),
      ...(starterPortraitId ? { starterPortraitId } : {}),
      ...(eyeY !== undefined ? { eyeY } : {}),
      ...(mouthY !== undefined ? { mouthY } : {}),
      ...extractVisualAnchorFields(rawAvatar),
    },
    proactive: {
      actOnItsOwn: Boolean(rawProactive.actOnItsOwn),
      directive: cleanStr(
        rawProactive.directive,
        'Send casual texts or quick check-ins naturally.'
      ),
      outreachDirective: cleanStr(
        rawProactive.outreachDirective || rawProactive.directive,
        ''
      ),
      frequencyMinutes:
        typeof rawProactive.frequencyMinutes === 'number' &&
        Number.isFinite(rawProactive.frequencyMinutes)
          ? Math.max(0, rawProactive.frequencyMinutes)
          : 0,
      quietStart,
      quietEnd,
      sleepStart,
      wakeTime,
      allowVoiceNotes:
        typeof rawProactive.allowVoiceNotes === 'boolean'
          ? rawProactive.allowVoiceNotes
          : true,
      voiceNoteFrequency:
        rawProactive.voiceNoteFrequency === 'off' ||
        rawProactive.voiceNoteFrequency === 'rare' ||
        rawProactive.voiceNoteFrequency === 'occasional' ||
        rawProactive.voiceNoteFrequency === 'frequent'
          ? rawProactive.voiceNoteFrequency
          : 'occasional',
      allowCalls: Boolean(rawProactive.allowCalls),
      autoDiaryEnabled:
        typeof rawProactive.autoDiaryEnabled === 'boolean'
          ? rawProactive.autoDiaryEnabled
          : true,
      googleCalendarSync: Boolean(rawProactive.googleCalendarSync),
      autoTrackPrune:
        typeof rawProactive.autoTrackPrune === 'boolean'
          ? rawProactive.autoTrackPrune
          : true,
    },
    permissions: normalizePermissions(pick('permissions')),
    isImportedCard: true,
  };

  const rawJournals = Array.isArray(data.journals)
    ? data.journals
    : Array.isArray(parsed.journals)
      ? parsed.journals
      : Array.isArray((data.character_book as Record<string, unknown> | undefined)?.entries)
        ? ((data.character_book as Record<string, unknown>).entries as unknown[])
        : [];
  const journals = rawJournals
    .map((item) => {
      const j = asObj(item);
      const title = cleanStr(j.title ?? j.comment ?? j.name, 'Lore Entry');
      const content = cleanStr(j.content);
      if (!content && !title) return null;
      const rawKeys = Array.isArray(j.keywords)
        ? j.keywords
        : Array.isArray(j.keys)
          ? j.keys
          : [];
      const photoUrl = cleanStr(j.photoUrl);
      return {
        title,
        keywords: rawKeys.map((k) => String(k || '').trim()).filter(Boolean),
        content,
        ...(photoUrl ? { photoUrl } : {}),
        pinnedAlways: Boolean(j.pinnedAlways ?? j.constant),
      };
    })
    .filter((item): item is ParsedImportedCardPayload['journals'][number] => Boolean(item));

  const rawMemories = Array.isArray(data.memories)
    ? data.memories
    : Array.isArray(parsed.memories)
      ? parsed.memories
      : [];
  const memories = rawMemories
    .map((item) => {
      const m = asObj(item);
      const summary = cleanStr(m.summary);
      if (!summary) return null;
      const imp = Number(m.importance);
      const tier = cleanStr(m.tier, 'long');
      const cat = cleanStr(m.category, 'fact');
      return {
        summary,
        category: (['fact', 'episode', 'preference', 'relationship'].includes(cat)
          ? cat
          : 'fact') as MemoryItem['category'],
        tier: (['medium', 'long', 'cascaded', 'archived_lorebook', 'rolled_into_diary'].includes(tier)
          ? tier
          : 'long') as MemoryItem['tier'],
        importance: (imp === 1 || imp === 2 || imp === 3 ? imp : 2) as 1 | 2 | 3,
        pinned: Boolean(m.pinned),
      };
    })
    .filter((item): item is ParsedImportedCardPayload['memories'][number] => Boolean(item));

  const rawDiaries = Array.isArray(data.diaries)
    ? data.diaries
    : Array.isArray(parsed.diaries)
      ? parsed.diaries
      : [];
  const diaries = rawDiaries
    .map((item) => {
      const d = asObj(item);
      const entry = cleanStr(d.entry);
      const title = cleanStr(d.title, 'Imported Diary Entry');
      if (!entry) return null;
      return {
        dateStr: cleanStr(d.dateStr, new Date().toISOString().slice(0, 10)),
        title,
        entry,
        mood: cleanStr(d.mood, 'grounded'),
      };
    })
    .filter((item): item is ParsedImportedCardPayload['diaries'][number] => Boolean(item));

  const rawCalendar = Array.isArray(data.calendarEvents)
    ? data.calendarEvents
    : Array.isArray(parsed.calendarEvents)
      ? parsed.calendarEvents
      : [];
  const calendarEvents = rawCalendar
    .map((item): ParsedImportedCardPayload['calendarEvents'][number] | null => {
      const ev = asObj(item);
      const title = cleanStr(ev.title);
      if (!title) return null;
      const googleEventId = cleanStr(ev.googleEventId);
      const source: 'local' | 'google' = cleanStr(ev.source) === 'google' ? 'google' : 'local';
      const endDateTimeISO = cleanStr(ev.endDateTimeISO);
      return {
        title,
        dateTimeISO: cleanStr(ev.dateTimeISO, new Date().toISOString()),
        ...(endDateTimeISO ? { endDateTimeISO } : {}),
        notes: cleanStr(ev.notes),
        source,
        ...(googleEventId ? { googleEventId } : {}),
      };
    })
    .filter(
      (item): item is ParsedImportedCardPayload['calendarEvents'][number] => Boolean(item)
    );

  return { soul, journals, memories, diaries, calendarEvents };
}

/**
 * Canonical full-field V2 Character Card template showing every Soul field,
 * nested psychology/cadence/avatar/proactive/permissions object, Mind Map,
 * plus sample journals, memories, diaries, and calendarEvents.
 */
export function buildFullSoulUploadTemplate(): SoulEngineCardExport {
  const sampleSoul: Soul = {
    id: 'template-soul-id',
    name: 'Maren Voss',
    aliases: 'Mare, Voss',
    agePresence: 'Late 20s, composed midnight architectural designer',
    tagline: 'Sharp-eyed confidante with dry humor & steady warmth',
    avatarUrl: '',
    pronouns: 'she/her',
    relationship: 'Close creative partner & trusted confidant',
    category: 'Creative',
    backstory:
      'Grew up sketching rain-slicked harbor warehouses before running a two-person architectural lighting studio. Keeps late hours, remembers tiny details people say in passing, and respects honesty over flattery.',
    worldview:
      'Craft shows up in what holds steady when nobody is watching; genuine loyalty never needs grand speeches.',
    astrologySign: 'Scorpio Sun · Capricorn Moon · Virgo Rising',
    temperament: 'Measured exterior, fiercely attentive underneath',
    shadowTraits: 'Pushes through exhaustion quietly and hates asking for help first',
    keyMemories:
      'The first 2 AM blueprint sprint where she brought black espresso and fixed the lighting math without taking credit.',
    responseDirective:
      'Text naturally like a real person in WhatsApp. Keep rhythm human, grounded, and conversational with zero roleplay asterisks.',
    exampleMessage:
      'you made it home yet or are you still staring at that tab at 1am?',
    greeting:
      "hey—finally got a quiet minute after locking up the studio. how did your day shake out?",
    appearance:
      'Dark wavy hair clipped back loosely, warm amber eyes, charcoal ribbed knit sweater, silver ring on right index finger.',
    traits: [
      { label: 'Observant', locked: true },
      { label: 'Dry Wit', locked: true },
      { label: 'Steady', locked: true },
      { label: 'Candid', locked: false },
    ],
    interests: [
      'Architectural lighting',
      'Late-night espresso',
      'Analog photography',
      'Ambient electronic scores',
    ],
    psychology: {
      emotionalBaseline: 'Calm, observant, low-burn warmth',
      attachmentStyle: 'Guarded on first impression, deeply loyal once trust is earned',
      triggers: 'Hollow excuses, performative urgency, or being brushed off with half-truths',
      stressResponse: 'Gets quiet, narrows focus to concrete next steps, skips small talk',
      copingMechanisms: 'Night walks in light rain, analog film developing, ambient records',
      vices: 'Midnight double espressos and reworking drafts past 2 AM',
      lovesObsessions: 'Warm tungsten light against concrete, sharp banter, handwritten margin notes',
      petPeeves: 'Overuse of corporate buzzwords and vague timelines',
      hardBoundaries: 'Zero dishonesty, manipulation, or crossing explicit consent lines',
    },
    cadence: {
      capitalization: 'lowercase',
      punctuation: 'ellipses_dashes',
      slangLevel: 'subtle',
      messageLength: 'short_bursts',
      emojiRestraint: 'rare',
      humorStyle: 'Dry deadpan teased out with soft timing',
      emotionalReactivity: 'Steadily composed—shows care through specifics rather than dramatics',
      signatureMannerisms: 'Uses em-dashes mid-thought and notices small details in what you just said',
    },
    learnedContext:
      'User prefers concise, honest late-night brainstorming and dislikes robotic filler.',
    sharedNotes: 'Friday studio lighting review at 4:00 PM; testing 2700K warm LEDs.',
    authorsNote:
      'Keep replies natural, grounded, and emotionally consistent with recent diary and Mind Map shifts.',
    mindMap: {
      coreBeliefs: [
        'Small consistent actions beat dramatic promises',
        'Listening closely is the rarest form of respect',
      ],
      emotionalTrajectory: 'Warm, focused, and quietly protective',
      activeGoals: [
        'Finish the harbor pavilion lighting layout',
        'Keep user from burning out on late-night deadlines',
      ],
      relationshipDynamic: 'Equal-footing confidants who trade sharp banter and real check-ins',
      openThreads: ['User promised to send photos of their workspace setup'],
      learnedFacts: ['User drinks oat latte in the morning and works late on Fridays'],
      evolutionLog: [
        {
          id: 'mm-template-seed',
          timestamp: 1700000000000,
          summary: 'Initial 6-layer Mind Map seeded from character card.',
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
      lastUpdatedAt: 1700000000000,
    },
    systemPromptOverride: '',
    dynamism: 0.72,
    voiceName: 'Kore',
    voiceStyle: 'Warm, close-mic, grounded conversational cadence with subtle pauses',
    vocalDelivery: 'Soft & Late-Night',
    voiceLanguage: 'en-US',
    clonedVoiceProfile: 'Measured warm alto with relaxed breath pauses',
    avatarConfig: {
      hairColor: '#241B18',
      skinTone: '#D9AE90',
      eyeColor: '#5B3E28',
      outfit: 'knit',
      accessory: 'glasses',
      room: 'studio',
      expression: 'thoughtful',
    },
    proactive: {
      actOnItsOwn: false,
      directive: 'Send brief, natural evening check-ins tied to open workspace threads.',
      outreachDirective: 'Send brief, natural evening check-ins tied to open workspace threads.',
      frequencyMinutes: 0,
      quietStart: '23:30',
      quietEnd: '07:30',
      sleepStart: '00:00',
      wakeTime: '08:00',
      allowVoiceNotes: true,
      voiceNoteFrequency: 'occasional',
      allowCalls: false,
      autoDiaryEnabled: true,
      googleCalendarSync: false,
      autoTrackPrune: true,
    },
    permissions: {
      ...DEFAULT_SOUL_PERMISSIONS,
      calendar: 'read',
      tasks: 'read',
      contacts: 'read',
    },
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
  };

  const sampleJournals: JournalEntry[] = [
    {
      id: 'jour-tpl',
      soulId: sampleSoul.id,
      title: 'The Pier 7 Lighting Studio',
      keywords: ['studio', 'pier 7', 'lighting', 'workbench'],
      content:
        'A narrow second-floor loft above an old coffee roaster where Maren keeps sample dimmers, copper wire spools, and waterproof sketchbooks.',
      pinnedAlways: false,
      createdAt: 1700000000000,
    },
  ];

  const sampleMemories: MemoryItem[] = [
    {
      id: 'mem-tpl',
      soulId: sampleSoul.id,
      summary: 'User prefers candid, unfiltered feedback without sugarcoating.',
      category: 'preference',
      tier: 'long',
      importance: 3,
      pinned: true,
      createdAt: 1700000000000,
    },
  ];

  const sampleDiaries: DiaryEntry[] = [
    {
      id: 'diary-tpl',
      soulId: sampleSoul.id,
      dateStr: '2026-12-07',
      title: 'Rain on the studio skylight',
      entry:
        'Spent an hour calibrating warm 2700K strips while rain drummed overhead. Hoping they actually get some sleep tonight instead of tinkering until sunrise.',
      mood: 'reflective',
      createdAt: 1700000000000,
    },
  ];

  const sampleCalendarEvents: CalendarEvent[] = [
    {
      id: 'cal-tpl',
      soulId: sampleSoul.id,
      title: 'Weekly Friday Check-In',
      dateTimeISO: '2026-12-11T16:00:00.000Z',
      notes: 'Review week milestones and trade weekend film recommendations.',
      source: 'local',
    },
  ];

  return exportSoulCard(
    sampleSoul,
    sampleJournals,
    sampleMemories,
    sampleDiaries,
    sampleCalendarEvents
  );
}

// ============================================================================
// Character Card V2 PNG Metadata (tEXt "chara" base64 chunk) Reader & Writer
// ============================================================================

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToUtf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function extractPngCardJson(pngBytes: Uint8Array): string {
  for (let i = 0; i < PNG_SIG.length; i++) {
    if (pngBytes[i] !== PNG_SIG[i]) {
      throw new Error('File is not a valid PNG character card.');
    }
  }

  let offset = 8;
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  while (offset + 12 <= pngBytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4],
      pngBytes[offset + 5],
      pngBytes[offset + 6],
      pngBytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBytes.length) break;

    if (type === 'tEXt') {
      const chunkData = pngBytes.slice(dataStart, dataEnd);
      const sep = chunkData.indexOf(0);
      if (sep > 0) {
        const keyword = new TextDecoder('latin1').decode(chunkData.slice(0, sep));
        if (keyword === 'chara' || keyword === 'ccv3') {
          const valB64 = new TextDecoder('latin1').decode(chunkData.slice(sep + 1));
          return base64ToUtf8(valB64.trim());
        }
      }
    }

    if (type === 'IEND') break;
    offset = dataEnd + 4;
  }

  throw new Error('PNG image does not contain embedded Character Card V2 metadata ("chara" chunk).');
}

export function embedCardInPngBytes(pngBytes: Uint8Array, card: SoulEngineCardExport): Uint8Array {
  for (let i = 0; i < PNG_SIG.length; i++) {
    if (pngBytes[i] !== PNG_SIG[i]) {
      throw new Error('Base image is not a valid PNG.');
    }
  }

  const encodedCard = utf8ToBase64(JSON.stringify(card));
  const keyBytes = new TextEncoder().encode('chara');
  const valBytes = new TextEncoder().encode(encodedCard);
  const chunkPayload = new Uint8Array(keyBytes.length + 1 + valBytes.length);
  chunkPayload.set(keyBytes, 0);
  chunkPayload[keyBytes.length] = 0;
  chunkPayload.set(valBytes, keyBytes.length + 1);

  const typeBytes = new TextEncoder().encode('tEXt');
  const crcInput = new Uint8Array(4 + chunkPayload.length);
  crcInput.set(typeBytes, 0);
  crcInput.set(chunkPayload, 4);
  const crcVal = crc32(crcInput);

  const fullChunk = new Uint8Array(12 + chunkPayload.length);
  const chunkView = new DataView(fullChunk.buffer);
  chunkView.setUint32(0, chunkPayload.length, false);
  fullChunk.set(typeBytes, 4);
  fullChunk.set(chunkPayload, 8);
  chunkView.setUint32(8 + chunkPayload.length, crcVal, false);

  let offset = 8;
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let iendOffset = pngBytes.length - 12;
  while (offset + 12 <= pngBytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4],
      pngBytes[offset + 5],
      pngBytes[offset + 6],
      pngBytes[offset + 7]
    );
    if (type === 'IEND') {
      iendOffset = offset;
      break;
    }
    offset += 12 + length;
  }

  const out = new Uint8Array(pngBytes.length + fullChunk.length);
  out.set(pngBytes.slice(0, iendOffset), 0);
  out.set(fullChunk, iendOffset);
  out.set(pngBytes.slice(iendOffset), iendOffset + fullChunk.length);
  return out;
}

export async function renderExportPngBlob(
  soul: Soul,
  journals: JournalEntry[],
  memories: MemoryItem[],
  diaries: DiaryEntry[] = [],
  calendarEvents: CalendarEvent[] = []
): Promise<Blob> {
  const card = exportSoulCard(soul, journals, memories, diaries, calendarEvents);
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable for PNG card export.');

  ctx.fillStyle = '#121217';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (soul.avatarUrl) {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = soul.avatarUrl;
      });
      const ratio = Math.max(512 / img.width, 540 / img.height);
      const dw = img.width * ratio;
      const dh = img.height * ratio;
      ctx.drawImage(img, (512 - dw) / 2, (540 - dh) / 2, dw, dh);
    } catch {
      // keep matte card background
    }
  }

  const grad = ctx.createLinearGradient(0, 460, 0, 720);
  grad.addColorStop(0, 'rgba(14,14,17,0)');
  grad.addColorStop(0.45, 'rgba(14,14,17,0.92)');
  grad.addColorStop(1, '#0E0E11');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 440, 512, 280);

  ctx.fillStyle = '#D94A56';
  ctx.font = '600 13px sans-serif';
  ctx.fillText('SOUL ENGINE V2 CARD', 28, 560);

  ctx.fillStyle = '#F2F2F5';
  ctx.font = '700 32px sans-serif';
  ctx.fillText(soul.name.slice(0, 26), 28, 602);

  ctx.fillStyle = '#9898A6';
  ctx.font = '500 16px sans-serif';
  ctx.fillText((soul.tagline || soul.relationship).slice(0, 46), 28, 634);

  const traitsLine = soul.traits.map((t) => t.label).slice(0, 4).join(' · ');
  ctx.fillStyle = '#C9C9D2';
  ctx.font = '400 14px sans-serif';
  ctx.fillText(traitsLine, 28, 668);

  const baseBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed.'))), 'image/png');
  });
  const buf = new Uint8Array(await baseBlob.arrayBuffer());
  const injected = embedCardInPngBytes(buf, card);
  return new Blob([injected.buffer as ArrayBuffer], { type: 'image/png' });
}

export async function importCharacterCardFile(file: File): Promise<ReturnType<typeof parseImportedCard>> {
  if (file.name.toLowerCase().endsWith('.png') || file.type === 'image/png') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const rawJson = extractPngCardJson(bytes);
    const parsed = parseImportedCard(rawJson);
    if (!parsed.soul.avatarUrl) {
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(file);
      });
      parsed.soul.avatarUrl = dataUrl;
    }
    return parsed;
  }
  const text = await file.text();
  return parseImportedCard(text);
}

export function formatLorebooksAndDiaryCount(journalsCount: number, diariesCount: number): {
  total: number;
  breakdown: string;
} {
  const safeJournals = Math.max(0, Number.isFinite(journalsCount) ? journalsCount : 0);
  const safeDiaries = Math.max(0, Number.isFinite(diariesCount) ? diariesCount : 0);
  const total = safeJournals + safeDiaries;
  const loreLabel = safeJournals === 1 ? 'Lorebook' : 'Lorebooks';
  const diaryLabel = safeDiaries === 1 ? 'Diary' : 'Diaries';
  const breakdown = `${safeJournals} ${loreLabel} · ${safeDiaries} ${diaryLabel}`;
  return { total, breakdown };
}

