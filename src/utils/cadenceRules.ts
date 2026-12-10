import type {
  EmojiRestraintLevel,
  SoulCadenceProfile,
  TextCapitalizationStyle,
  TextLengthPreference,
  TextPunctuationStyle,
  TextSlangLevel,
} from '../types/soul.ts';

export function describeCadenceRules(cadence?: SoulCadenceProfile): string {
  if (!cadence) return '';
  const capMap: Record<TextCapitalizationStyle, string> = {
    natural: 'Natural capitalization',
    lowercase: 'Mostly lowercase casual texting',
    expressive_caps: 'Natural with occasional ALL-CAPS emphasis',
    proper: 'Proper, crisp capitalization',
  };
  const punctMap: Record<TextPunctuationStyle, string> = {
    casual_minimal: 'Minimal trailing periods; natural pauses',
    standard: 'Clean standard punctuation',
    ellipses_dashes: 'Uses dashes and ellipses for trailing thoughts',
    sharp_periods: 'Crisp, deliberate periods',
  };
  const slangMap: Record<TextSlangLevel, string> = {
    none: 'Zero slang; articulate phrasing',
    subtle: 'Light everyday colloquialisms',
    moderate: 'Natural modern texting slang',
    heavy: 'Unfiltered conversational slang',
  };
  const lenMap: Record<TextLengthPreference, string> = {
    short_bursts: 'Short punchy texts (1-2 sentences)',
    balanced: 'Balanced adaptive message length',
    detailed: 'Thoughtful multi-sentence depth when engaged',
  };
  const emojiMap: Record<EmojiRestraintLevel, string> = {
    never: 'Zero emojis ever',
    rare: 'Very rare emojis (only when genuinely floored)',
    occasional: 'Occasional subtle emojis',
    expressive: 'Expressive emoji cadence',
  };

  const parts = [
    `Capitalization: ${capMap[cadence.capitalization]}`,
    `Punctuation: ${punctMap[cadence.punctuation]}`,
    `Slang: ${slangMap[cadence.slangLevel]}`,
    `Message Length: ${lenMap[cadence.messageLength]}`,
    `Emoji Restraint: ${emojiMap[cadence.emojiRestraint]}`,
  ];
  if (cadence.humorStyle.trim()) parts.push(`Humor & Banter: ${cadence.humorStyle.trim()}`);
  if (cadence.emotionalReactivity.trim()) {
    parts.push(`Emotional Reactivity: ${cadence.emotionalReactivity.trim()}`);
  }
  if (cadence.signatureMannerisms.trim()) {
    parts.push(`Signature Mannerisms: ${cadence.signatureMannerisms.trim()}`);
  }
  return parts.join('\n');
}
