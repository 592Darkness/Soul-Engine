import type { AnchorAngle, AvatarConfig, SoulVisualAnchors } from '../types/soul.ts';

export const ANCHOR_ANGLES: readonly AnchorAngle[] = ['front', 'left', 'right', 'back'];

export const ANCHOR_ANGLE_LABELS: Record<AnchorAngle, string> = {
  front: 'Front',
  left: 'Left Side',
  right: 'Right Side',
  back: 'Back',
};

export const ANCHOR_LOCK_REQUIRED_ERROR =
  'Complete all 4 torso-up visual anchors before generating Soul images.';

export function deriveDeterministicVisualSeed(seedSource: string): number {
  const input = String(seedSource || '').trim() || 'soul-engine-default';
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const normalized = (hash >>> 0) % 2147483646;
  return normalized + 1;
}

export function normalizeVisualSeed(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const rounded = Math.round(raw);
  if (rounded < 0 || rounded > 2147483647) return undefined;
  return rounded;
}

export function normalizeVisualAnchors(raw: unknown): SoulVisualAnchors | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const normalized: SoulVisualAnchors = {};
  for (const angle of ANCHOR_ANGLES) {
    const val = obj[angle];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed) {
        normalized[angle] = trimmed;
      }
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export function countFilledAnchors(anchors?: SoulVisualAnchors | null): number {
  if (!anchors) return 0;
  let count = 0;
  for (const angle of ANCHOR_ANGLES) {
    if (typeof anchors[angle] === 'string' && anchors[angle]!.trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

export function hasAllFourAnchors(anchors?: SoulVisualAnchors | null): boolean {
  return countFilledAnchors(anchors) === ANCHOR_ANGLES.length;
}

export function isVisualAnchorComplete(
  cfg?: Pick<AvatarConfig, 'anchors' | 'visualAnchorSpec' | 'anchorLocked'> | null
): boolean {
  if (!cfg) return false;
  const spec = typeof cfg.visualAnchorSpec === 'string' ? cfg.visualAnchorSpec.trim() : '';
  return Boolean(cfg.anchorLocked) && spec.length > 0 && hasAllFourAnchors(cfg.anchors);
}

export function extractVisualAnchorFields(
  rawAvatar: Record<string, unknown>
): Pick<AvatarConfig, 'anchors' | 'visualAnchorSpec' | 'visualSeed' | 'anchorLocked'> {
  const anchors = normalizeVisualAnchors(rawAvatar.anchors);
  const visualAnchorSpec =
    typeof rawAvatar.visualAnchorSpec === 'string' && rawAvatar.visualAnchorSpec.trim()
      ? rawAvatar.visualAnchorSpec.trim()
      : undefined;
  const visualSeed = normalizeVisualSeed(rawAvatar.visualSeed);
  const anchorLocked =
    Boolean(rawAvatar.anchorLocked) &&
    Boolean(visualAnchorSpec) &&
    hasAllFourAnchors(anchors);

  return {
    ...(anchors ? { anchors } : {}),
    ...(visualAnchorSpec ? { visualAnchorSpec } : {}),
    ...(visualSeed !== undefined ? { visualSeed } : {}),
    ...(anchorLocked ? { anchorLocked: true } : rawAvatar.anchorLocked === false ? { anchorLocked: false } : {}),
  };
}

export function areVisualAnchorsEqual(
  a?: Pick<AvatarConfig, 'anchors' | 'visualAnchorSpec' | 'visualSeed' | 'anchorLocked'> | null,
  b?: Pick<AvatarConfig, 'anchors' | 'visualAnchorSpec' | 'visualSeed' | 'anchorLocked'> | null
): boolean {
  if ((a?.visualAnchorSpec || '') !== (b?.visualAnchorSpec || '')) return false;
  if ((a?.visualSeed ?? null) !== (b?.visualSeed ?? null)) return false;
  if (Boolean(a?.anchorLocked) !== Boolean(b?.anchorLocked)) return false;
  for (const angle of ANCHOR_ANGLES) {
    if ((a?.anchors?.[angle] || '') !== (b?.anchors?.[angle] || '')) return false;
  }
  return true;
}

export function buildAnchorFramingPrompt(
  visualAnchorSpec: string,
  angle: AnchorAngle,
  appearance?: string
): string {
  const cleanSpec = visualAnchorSpec.replace(/\s+/g, ' ').trim();
  const cleanAppearance = (appearance || '').replace(/\s+/g, ' ').trim();
  const subjectDesc = cleanSpec || cleanAppearance || 'expressive human character';

  const angleDirective: Record<AnchorAngle, string> = {
    front:
      'strictly straight-on front-facing view, looking directly at camera, symmetric shoulders, neutral studio backdrop',
    left:
      'exact 90-degree left side profile view facing left, clear ear, jawline, nose bridge, and side hair silhouette, neutral studio backdrop',
    right:
      'exact 90-degree right side profile view facing right, clear ear, jawline, nose bridge, and side hair silhouette, neutral studio backdrop',
    back:
      'strictly 180-degree back-of-head and upper-back view facing away from camera, showing full hair back, neckline, and shoulders, neutral studio backdrop',
  };

  return (
    `Character turnaround reference sheet, torso-up waist-up portrait framing, ${angleDirective[angle]}. ` +
    `Locked identity traits: ${subjectDesc}. ` +
    `Even soft diffused studio lighting, consistent outfit, realistic proportions, sharp focus, zero text or labels.`
  ).slice(0, 1800);
}

export function buildExternalTurnaroundPrompt(params: {
  soulName?: string;
  appearance?: string;
  visualAnchorSpec?: string;
  traits?: string[];
}): string {
  const name = (params.soulName || 'Character').trim();
  const spec = (params.visualAnchorSpec || '').replace(/\s+/g, ' ').trim();
  const appearance = (params.appearance || '').replace(/\s+/g, ' ').trim();
  const traits = Array.isArray(params.traits)
    ? params.traits.map((t) => t.trim()).filter(Boolean).slice(0, 4).join(', ')
    : '';

  const identityBlock = [spec, appearance && appearance !== spec ? `Style notes: ${appearance}` : '']
    .filter(Boolean)
    .join('. ');

  return [
    `Create a crisp 2x2 grid character turnaround reference sheet (4 equal square panels with no text, borders minimal) for ${name}, framed torso-up (chest and shoulders to above top of head) against a clean neutral studio background under soft even lighting:`,
    `Top-Left Panel: Straight-on FRONT view, facing directly forward.`,
    `Top-Right Panel: 90-degree LEFT SIDE profile view, facing left.`,
    `Bottom-Left Panel: 90-degree RIGHT SIDE profile view, facing right.`,
    `Bottom-Right Panel: 180-degree BACK view, showing the back of head, hair parting/length, neck, and shoulders.`,
    identityBlock
      ? `Maintain 100% identical facial anatomy, skin undertone, eyes, brows, hair color/length/parting, outfit, and markings across all 4 panels: ${identityBlock}.`
      : 'Maintain 100% identical facial anatomy, hair, eyes, skin tone, outfit, and proportions across all 4 panels matching the attached reference image.',
    traits ? `Subtle demeanor: ${traits}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function buildEnforcedScenePrompt(scenePrompt: string, visualAnchorSpec: string): string {
  const cleanScene = scenePrompt.replace(/\s+/g, ' ').trim();
  const cleanSpec = visualAnchorSpec.replace(/\s+/g, ' ').trim();
  if (!cleanSpec) return cleanScene.slice(0, 2000);
  return (
    `Locked Character Identity (strictly preserve every detail): ${cleanSpec}. Scene & Composition: ${cleanScene}`
  ).slice(0, 2000);
}

export type TurnaroundQuadrantId = 'tl' | 'tr' | 'bl' | 'br';

export const TURNAROUND_QUADRANT_ORDER: readonly TurnaroundQuadrantId[] = ['tl', 'tr', 'bl', 'br'];

export const TURNAROUND_QUADRANT_LABELS: Record<TurnaroundQuadrantId, string> = {
  tl: 'Top-Left',
  tr: 'Top-Right',
  bl: 'Bottom-Left',
  br: 'Bottom-Right',
};

export const DEFAULT_TURNAROUND_ASSIGNMENTS: Record<TurnaroundQuadrantId, AnchorAngle> = {
  tl: 'front',
  tr: 'left',
  bl: 'right',
  br: 'back',
};

export function createDefaultTurnaroundAssignments(): Record<TurnaroundQuadrantId, AnchorAngle> {
  return { ...DEFAULT_TURNAROUND_ASSIGNMENTS };
}

/**
 * Reassigns a quadrant to `nextAngle` while swapping whichever quadrant previously
 * held `nextAngle`, keeping all 4 anchor roles strictly unique.
 */
export function swapTurnaroundQuadrantAngle(
  assignments: Record<TurnaroundQuadrantId, AnchorAngle>,
  targetQuadrant: TurnaroundQuadrantId,
  nextAngle: AnchorAngle
): Record<TurnaroundQuadrantId, AnchorAngle> {
  const currentAngle = assignments[targetQuadrant];
  if (currentAngle === nextAngle) {
    return assignments;
  }

  const next = { ...assignments };
  const partnerQuadrant = TURNAROUND_QUADRANT_ORDER.find(
    (q) => q !== targetQuadrant && assignments[q] === nextAngle
  );
  next[targetQuadrant] = nextAngle;
  if (partnerQuadrant) {
    next[partnerQuadrant] = currentAngle;
  }
  return next;
}

export function resolveAnchorsFromTurnaroundMap<T>(
  cropsByQuadrant: Record<TurnaroundQuadrantId, T>,
  assignments: Record<TurnaroundQuadrantId, AnchorAngle>
): Record<AnchorAngle, T> {
  const resolved = {} as Partial<Record<AnchorAngle, T>>;
  for (const quadrant of TURNAROUND_QUADRANT_ORDER) {
    const angle = assignments[quadrant];
    resolved[angle] = cropsByQuadrant[quadrant];
  }
  return resolved as Record<AnchorAngle, T>;
}

