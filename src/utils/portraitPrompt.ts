import type { Soul } from '../types/soul';

export function buildSmartPortraitPrompt(
  soul: Pick<
    Soul,
    'name' | 'pronouns' | 'tagline' | 'category' | 'appearance' | 'traits' | 'mindMap'
  >
): string {
  const parts: string[] = [];

  const appearance = (soul.appearance || '').trim();
  const pronouns = (soul.pronouns || '').trim();
  const tagline = (soul.tagline || '').trim();
  const category = (soul.category || '').trim();
  const traits = Array.isArray(soul.traits)
    ? soul.traits
        .map((t) => (typeof t === 'string' ? t : t?.label || '').trim())
        .filter(Boolean)
        .slice(0, 4)
    : [];

  if (appearance) {
    parts.push(appearance.replace(/[.]+$/, ''));
  } else if (tagline) {
    parts.push(tagline.replace(/[.]+$/, ''));
  } else {
    parts.push(`Candid portrait of ${soul.name || 'a warm, expressive companion'}`);
  }

  const identityBits = [
    pronouns && !appearance.toLowerCase().includes(pronouns.toLowerCase())
      ? `${pronouns} subject`
      : '',
    category && category !== 'Custom' ? `${category.toLowerCase()} vibe` : '',
    traits.length > 0 ? `expression feels ${traits.join(', ').toLowerCase()}` : '',
  ].filter(Boolean);

  if (identityBits.length > 0) {
    parts.push(identityBits.join(', '));
  }

  parts.push(
    'editorial close-up portrait photography, soft natural ambient lighting, authentic gaze, shallow depth of field, 35mm film color'
  );

  return parts.join(', ').slice(0, 1200);
}
