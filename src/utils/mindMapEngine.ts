import type {
  JournalEntry,
  MindMapEvolutionEntry,
  MindMapLayerKey,
  MindMapState,
} from '../types/soul.ts';

export const MAX_MIND_MAP_ANCHORS_PER_LAYER = 5;
export const MAX_MIND_MAP_WORDS_PER_ANCHOR = 22;

export interface MindMapPatch {
  coreBeliefs?: string[];
  emotionalTrajectory?: string;
  activeGoals?: string[];
  resolvedGoals?: string[];
  relationshipDynamic?: string;
  openThreads?: string[];
  resolvedThreads?: string[];
  learnedFacts?: string[];
  evolutionSummary?: string;
}

export const LOREBOOK_STOPWORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any',
  'are', 'aren', 'arent', 'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below',
  'between', 'both', 'but', 'by', 'can', 'cannot', 'could', 'couldnt', 'did', 'didn', 'didnt',
  'do', 'does', 'doesn', 'doesnt', 'doing', 'dont', 'down', 'during', 'each', 'few', 'for',
  'from', 'further', 'had', 'hadnt', 'has', 'hasnt', 'have', 'havent', 'having', 'he', 'hed',
  'hell', 'hes', 'her', 'here', 'heres', 'hers', 'herself', 'him', 'himself', 'his', 'how',
  'hows', 'i', 'id', 'ill', 'im', 'ive', 'if', 'in', 'into', 'is', 'isnt', 'it', 'its', 'itself',
  'just', 'lets', 'me', 'more', 'most', 'mustnt', 'my', 'myself', 'no', 'nor', 'not', 'of',
  'off', 'on', 'once', 'only', 'or', 'other', 'ought', 'our', 'ours', 'ourselves', 'out',
  'over', 'own', 'same', 'shant', 'she', 'shed', 'shell', 'shes', 'should', 'shouldnt', 'so',
  'some', 'such', 'than', 'that', 'thats', 'the', 'their', 'theirs', 'them', 'themselves',
  'then', 'there', 'theres', 'these', 'they', 'theyd', 'theyll', 'theyre', 'theyve', 'this',
  'those', 'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'wasnt', 'we', 'wed',
  'well', 'were', 'werent', 'weve', 'what', 'whats', 'when', 'whens', 'where', 'wheres',
  'which', 'while', 'who', 'whos', 'whom', 'why', 'whys', 'with', 'wont', 'would', 'wouldnt',
  'you', 'youd', 'youll', 'youre', 'youve', 'your', 'yours', 'yourself', 'yourselves',
  'also', 'really', 'user', 'soul', 'friend', 'someone', 'something', 'thing', 'things',
  'likes', 'loves', 'always', 'never', 'often', 'sometimes', 'knows', 'thinks', 'feels',
  'said', 'told', 'went', 'like', 'love', 'good', 'well', 'much', 'many', 'back', 'even',
]);

export function extractLorebookKeywords(
  text: string,
  minCount = 3,
  maxCount = 6,
  fallbackTerms: string[] = []
): string[] {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !LOREBOOK_STOPWORDS.has(w));

  const freq = new Map<string, number>();
  for (const w of words) {
    freq.set(w, (freq.get(w) || 0) + 1);
  }

  for (let i = 0; i < words.length - 1; i++) {
    const pair = `${words[i]} ${words[i + 1]}`;
    freq.set(pair, (freq.get(pair) || 0) + 1.25);
  }

  const sorted = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([w]) => w);

  const keywords: string[] = [];
  for (const w of sorted) {
    if (!keywords.includes(w)) {
      keywords.push(w);
      if (keywords.length >= maxCount) break;
    }
  }

  for (const fallback of fallbackTerms) {
    if (keywords.length >= maxCount) break;
    const clean = fallback.toLowerCase().trim();
    if (clean && clean.length >= 3 && !LOREBOOK_STOPWORDS.has(clean) && !keywords.includes(clean)) {
      keywords.push(clean);
    }
  }

  const safeFallbacks = ['lore', 'archive', 'history', 'background', 'context', 'facts'];
  for (const fb of safeFallbacks) {
    if (keywords.length >= minCount) break;
    if (!keywords.includes(fb)) {
      keywords.push(fb);
    }
  }

  return keywords.slice(0, Math.max(minCount, Math.min(maxCount, keywords.length)));
}

export function isProtectedIdentityAnchor(factText: string, userName?: string): boolean {
  const lower = factText.toLowerCase();

  if (userName && userName.trim() && lower.includes(userName.trim().toLowerCase())) return true;
  if (/\b(identity|who\s+i\s+am|core\s+belief|user('s)?\s+identity|name\s+is)\b/i.test(lower)) {
    return true;
  }

  if (
    /\b(mother|father|parent|parents|mom|dad|brother|sister|sibling|siblings|son|daughter|child|children|family|wife|husband|spouse|partner|married|marriage)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  if (
    /\b(relationship\s+foundation|foundational|soulmate|trust\s+each\s+other|unconditional|deeply\s+bonded|core\s+value|core\s+anchor)\b/i.test(
      lower
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Strips verbose academic framing and condenses an anchor into natural concrete phrasing
 * within maxWords (default 22 words).
 */
export function condenseMindMapAnchor(
  rawText: string,
  maxWords = MAX_MIND_MAP_WORDS_PER_ANCHOR
): string {
  let cleaned = String(rawText || '')
    .replace(/\s+/g, ' ')
    .replace(/^[-•*]\s+/, '')
    .replace(
      /^(it (?:has been|is) (?:noted|observed|evident|clear) that|there is an? (?:ongoing|persistent|recurring) (?:pattern|tendency|dynamic) (?:of|where)|the user (?:consistently )?(?:demonstrates|exhibits|displays) (?:a )?(?:strong )?(?:tendency|preference|commitment) to)\s+/i,
      ''
    )
    .trim();

  if (!cleaned) return '';

  const words = cleaned.split(/\s+/);
  if (words.length <= maxWords) {
    return cleaned;
  }

  const sliced = words.slice(0, maxWords);
  // Prefer ending on a natural clause boundary if near the end
  let joined = sliced.join(' ');
  const lastPunct = Math.max(
    joined.lastIndexOf('.'),
    joined.lastIndexOf(';'),
    joined.lastIndexOf(',')
  );
  if (lastPunct >= Math.floor(joined.length * 0.65)) {
    joined = joined.slice(0, lastPunct).trim();
  } else {
    joined = joined.replace(/[,;:\-—]+$/, '').trim();
  }

  if (joined && !/[.!?]$/.test(joined)) {
    joined = `${joined}.`;
  }
  return joined;
}

function cleanUniqueList(
  items: unknown,
  maxLen: number,
  maxWords = MAX_MIND_MAP_WORDS_PER_ANCHOR
): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const val = condenseMindMapAnchor(String(raw || ''), maxWords);
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    if (out.some((existing) => isSemanticListMatch(existing, val))) continue;
    seen.add(key);
    out.push(val);
    if (out.length >= maxLen) break;
  }
  return out;
}

export function createEmptyMindMap(now = Date.now()): MindMapState {
  return {
    coreBeliefs: [],
    emotionalTrajectory: '',
    activeGoals: [],
    relationshipDynamic: '',
    openThreads: [],
    learnedFacts: [],
    evolutionLog: [],
    lastUpdatedAt: now,
  };
}

/**
 * Normalizes either a legacy 3-field mind map or a partial 6-layer mind map into
 * the full cumulative MindMapState capped at <= 5 concise anchors per layer.
 */
export function normalizeMindMap(raw: unknown, now = Date.now()): MindMapState {
  const base = createEmptyMindMap(now);
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;

  const coreBeliefs = cleanUniqueList(obj.coreBeliefs, MAX_MIND_MAP_ANCHORS_PER_LAYER);
  const activeGoals = cleanUniqueList(
    Array.isArray(obj.activeGoals)
      ? obj.activeGoals
      : typeof obj.currentGoal === 'string' && obj.currentGoal.trim()
        ? [obj.currentGoal.trim()]
        : [],
    MAX_MIND_MAP_ANCHORS_PER_LAYER
  );
  const openThreads = cleanUniqueList(obj.openThreads, MAX_MIND_MAP_ANCHORS_PER_LAYER);
  const learnedFacts = cleanUniqueList(obj.learnedFacts, MAX_MIND_MAP_ANCHORS_PER_LAYER);

  const rawMood =
    typeof obj.emotionalTrajectory === 'string' && obj.emotionalTrajectory.trim()
      ? obj.emotionalTrajectory.trim()
      : typeof obj.currentMood === 'string'
        ? obj.currentMood.trim()
        : '';
  const emotionalTrajectory = rawMood ? condenseMindMapAnchor(rawMood, MAX_MIND_MAP_WORDS_PER_ANCHOR) : '';

  const rawDynamic =
    typeof obj.relationshipDynamic === 'string' && obj.relationshipDynamic.trim()
      ? obj.relationshipDynamic.trim()
      : typeof obj.dynamicWithUser === 'string'
        ? obj.dynamicWithUser.trim()
        : '';
  const relationshipDynamic = rawDynamic
    ? condenseMindMapAnchor(rawDynamic, MAX_MIND_MAP_WORDS_PER_ANCHOR)
    : '';

  const evolutionLog: MindMapEvolutionEntry[] = Array.isArray(obj.evolutionLog)
    ? obj.evolutionLog
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .map((e, idx) => ({
          id: typeof e.id === 'string' && e.id ? e.id : `mm-${now}-${idx}`,
          timestamp: typeof e.timestamp === 'number' ? e.timestamp : now,
          summary: String(e.summary || '').trim(),
          layersChanged: Array.isArray(e.layersChanged)
            ? (e.layersChanged.filter((k) => typeof k === 'string') as MindMapLayerKey[])
            : [],
        }))
        .filter((e) => e.summary)
        .slice(0, 30)
    : [];

  return {
    coreBeliefs,
    emotionalTrajectory,
    activeGoals,
    relationshipDynamic,
    openThreads,
    learnedFacts,
    evolutionLog,
    lastUpdatedAt: typeof obj.lastUpdatedAt === 'number' ? obj.lastUpdatedAt : now,
  };
}

function normalizeMatchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/['"`’“”.,!?;:()\[\]{}\-—–/]+/g, ' ')
    .replace(/\b(the|a|an|to|for|of|with|on|in|at|my|our|their|user)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeMeaningful(text: string): string[] {
  return normalizeMatchText(text)
    .split(' ')
    .filter((token) => token.length >= 2);
}

export function isSemanticListMatch(existingItem: string, candidateItem: string): boolean {
  const rawExisting = existingItem.trim().toLowerCase();
  const rawCandidate = candidateItem.trim().toLowerCase();
  if (!rawExisting || !rawCandidate) return false;
  if (rawExisting === rawCandidate) return true;

  const normExisting = normalizeMatchText(existingItem);
  const normCandidate = normalizeMatchText(candidateItem);
  if (!normExisting || !normCandidate) return false;
  if (normExisting === normCandidate) return true;

  if (normCandidate.length >= 4 && normExisting.includes(normCandidate)) return true;
  if (normExisting.length >= 4 && normCandidate.includes(normExisting)) return true;

  const eTokens = tokenizeMeaningful(existingItem);
  const cTokens = tokenizeMeaningful(candidateItem);
  if (eTokens.length >= 2 && cTokens.length >= 2) {
    const eSet = new Set(eTokens);
    let hits = 0;
    for (const tok of cTokens) {
      if (eSet.has(tok)) hits += 1;
    }
    const minLen = Math.min(eTokens.length, cTokens.length);
    if (hits >= 2 && hits / minLen >= 0.75) return true;
  }

  return false;
}

function mergeListsWithOverflow(
  existing: string[],
  additions: string[] | undefined,
  removals: string[] | undefined,
  maxItems: number,
  options?: { userName?: string; pinnedSummaries?: string[]; protectAll?: boolean }
): {
  merged: string[];
  overflow: string[];
  changed: boolean;
  addedCount: number;
  removedCount: number;
} {
  const cleanRemovals = (removals || []).map((r) => String(r || '').trim()).filter(Boolean);
  const shouldRemove = (item: string) =>
    cleanRemovals.some((rem) => isSemanticListMatch(item, rem));

  const seen = new Set<string>();
  const next: string[] = [];
  let removedCount = 0;

  for (const item of existing) {
    const clean = condenseMindMapAnchor(item);
    if (!clean) continue;
    if (shouldRemove(clean)) {
      removedCount += 1;
      continue;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    if (next.some((existingItem) => isSemanticListMatch(existingItem, clean))) continue;
    seen.add(key);
    next.push(clean);
  }

  let addedCount = 0;
  for (const raw of additions || []) {
    const clean = condenseMindMapAnchor(String(raw || ''));
    if (!clean) continue;
    if (shouldRemove(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    const matchIdx = next.findIndex((existingItem) => isSemanticListMatch(existingItem, clean));
    if (matchIdx >= 0) {
      // Synthesize into the sharper/more informative anchor when within 22 words
      if (clean.length > next[matchIdx].length && clean.split(/\s+/).length <= MAX_MIND_MAP_WORDS_PER_ANCHOR) {
        next[matchIdx] = clean;
      }
      continue;
    }
    seen.add(key);
    next.push(clean);
    addedCount += 1;
  }

  let kept = next;
  let overflow: string[] = [];

  if (next.length > maxItems) {
    const pinnedLower = (options?.pinnedSummaries || []).map((s) => s.toLowerCase());
    const isProtected = (item: string) => {
      if (options?.protectAll) return true;
      if (isProtectedIdentityAnchor(item, options?.userName)) return true;
      const lower = item.toLowerCase();
      return pinnedLower.some((ps) => ps.includes(lower) || lower.includes(ps));
    };

    const protectedItems = next.filter((item) => isProtected(item));
    const nonProtectedItems = next.filter((item) => !isProtected(item));

    if (protectedItems.length >= maxItems) {
      // Keep the core protected items up to maxItems (most recent protected if > maxItems)
      kept = protectedItems.slice(-maxItems);
      overflow = [...protectedItems.slice(0, Math.max(0, protectedItems.length - maxItems)), ...nonProtectedItems];
    } else {
      const remainingSlots = maxItems - protectedItems.length;
      const keptNonProtected = nonProtectedItems.slice(-remainingSlots);
      const overflowNonProtected = nonProtectedItems.slice(0, Math.max(0, nonProtectedItems.length - remainingSlots));
      const keptSet = new Set(keptNonProtected);
      kept = next.filter((item) => isProtected(item) || keptSet.has(item));
      overflow = overflowNonProtected;
    }
  }

  const changed =
    addedCount > 0 ||
    removedCount > 0 ||
    overflow.length > 0 ||
    kept.length !== existing.length ||
    kept.some((v, i) => v !== existing[i]);

  return { merged: kept, overflow, changed, addedCount, removedCount };
}

export function buildOverflowLorebookJournals(params: {
  soulId: string;
  layerLabel: string;
  items: string[];
}): Array<Omit<JournalEntry, 'id' | 'createdAt'>> {
  const cleanItems = params.items.map((i) => i.trim()).filter(Boolean);
  if (cleanItems.length === 0) return [];

  const combinedText = cleanItems.join(' ');
  const keywords = extractLorebookKeywords(combinedText, 3, 6, [params.layerLabel.toLowerCase()]);
  return [
    {
      soulId: params.soulId,
      title: `Mind Archive: ${params.layerLabel}`,
      keywords,
      content: cleanItems.length === 1 ? cleanItems[0] : `- ${cleanItems.join('\n- ')}`,
      pinnedAlways: false,
    },
  ];
}

export interface CompressMindMapResult {
  mindMap: MindMapState;
  overflowJournals: Array<Omit<JournalEntry, 'id' | 'createdAt'>>;
  graduatedCount: number;
}

/**
 * Compresses an existing MindMapState to <= 5 concise anchors (<= 22 words each) per layer,
 * strictly preserving Core Beliefs, user identity, family, and relationship foundations,
 * while graduating excess non-core details into keyword-indexed Lorebook entries.
 */
export function compressMindMapState(
  rawMindMap: MindMapState | unknown,
  options?: {
    soulId?: string;
    userName?: string;
    pinnedSummaries?: string[];
    now?: number;
  }
): CompressMindMapResult {
  const now = options?.now ?? Date.now();
  const obj = rawMindMap && typeof rawMindMap === 'object' ? (rawMindMap as Record<string, unknown>) : {};
  const rawList = (val: unknown): string[] =>
    Array.isArray(val) ? val.map((v) => String(v || '').trim()).filter(Boolean) : [];

  const beliefsRes = mergeListsWithOverflow(
    rawList(obj.coreBeliefs),
    undefined,
    undefined,
    MAX_MIND_MAP_ANCHORS_PER_LAYER,
    { userName: options?.userName, pinnedSummaries: options?.pinnedSummaries, protectAll: true }
  );
  const goalsRes = mergeListsWithOverflow(
    rawList(obj.activeGoals),
    undefined,
    undefined,
    MAX_MIND_MAP_ANCHORS_PER_LAYER,
    { userName: options?.userName, pinnedSummaries: options?.pinnedSummaries }
  );
  const threadsRes = mergeListsWithOverflow(
    rawList(obj.openThreads),
    undefined,
    undefined,
    MAX_MIND_MAP_ANCHORS_PER_LAYER,
    { userName: options?.userName, pinnedSummaries: options?.pinnedSummaries }
  );
  const factsRes = mergeListsWithOverflow(
    rawList(obj.learnedFacts),
    undefined,
    undefined,
    MAX_MIND_MAP_ANCHORS_PER_LAYER,
    { userName: options?.userName, pinnedSummaries: options?.pinnedSummaries }
  );

  const soulId = options?.soulId || 'global';
  const overflowJournals: Array<Omit<JournalEntry, 'id' | 'createdAt'>> = [
    ...buildOverflowLorebookJournals({
      soulId,
      layerLabel: 'Goals',
      items: goalsRes.overflow,
    }),
    ...buildOverflowLorebookJournals({
      soulId,
      layerLabel: 'Open Threads',
      items: threadsRes.overflow,
    }),
    ...buildOverflowLorebookJournals({
      soulId,
      layerLabel: 'Learned Context',
      items: factsRes.overflow,
    }),
  ];

  const base = normalizeMindMap(rawMindMap, now);
  const graduatedCount =
    goalsRes.overflow.length + threadsRes.overflow.length + factsRes.overflow.length;

  return {
    mindMap: {
      ...base,
      coreBeliefs: beliefsRes.merged,
      activeGoals: goalsRes.merged,
      openThreads: threadsRes.merged,
      learnedFacts: factsRes.merged,
      lastUpdatedAt:
        beliefsRes.changed || goalsRes.changed || threadsRes.changed || factsRes.changed
          ? now
          : base.lastUpdatedAt,
    },
    overflowJournals,
    graduatedCount,
  };
}

/**
 * Cumulatively merges new conversation insights into the Soul's 6-layer Mind Map
 * with canonical <= 5 anchors per layer (<= 22 words), returning overflow Lorebook entries
 * for any excess non-core items.
 */
export function mergeCumulativeMindMapWithOverflow(
  prevInput: MindMapState | unknown,
  patch: MindMapPatch,
  options?: {
    soulId?: string;
    userName?: string;
    pinnedSummaries?: string[];
    now?: number;
  }
): CompressMindMapResult {
  const now = options?.now ?? Date.now();
  const prevObj = prevInput && typeof prevInput === 'object' ? (prevInput as Record<string, unknown>) : {};
  const rawList = (val: unknown): string[] =>
    Array.isArray(val) ? val.map((v) => String(v || '').trim()).filter(Boolean) : [];
  const prev = normalizeMindMap(prevInput, now);
  const layersChanged: MindMapLayerKey[] = [];

  const beliefsRes = mergeListsWithOverflow(
    rawList(prevObj.coreBeliefs).length > prev.coreBeliefs.length
      ? rawList(prevObj.coreBeliefs)
      : prev.coreBeliefs,
    patch.coreBeliefs,
    undefined,
    MAX_MIND_MAP_ANCHORS_PER_LAYER,
    { userName: options?.userName, pinnedSummaries: options?.pinnedSummaries, protectAll: true }
  );
  if (beliefsRes.changed) layersChanged.push('coreBeliefs');

  const goalsRes = mergeListsWithOverflow(
    rawList(prevObj.activeGoals).length > prev.activeGoals.length
      ? rawList(prevObj.activeGoals)
      : prev.activeGoals,
    patch.activeGoals,
    patch.resolvedGoals,
    MAX_MIND_MAP_ANCHORS_PER_LAYER,
    { userName: options?.userName, pinnedSummaries: options?.pinnedSummaries }
  );
  if (goalsRes.changed) layersChanged.push('activeGoals');

  const threadsRes = mergeListsWithOverflow(
    rawList(prevObj.openThreads).length > prev.openThreads.length
      ? rawList(prevObj.openThreads)
      : prev.openThreads,
    patch.openThreads,
    patch.resolvedThreads,
    MAX_MIND_MAP_ANCHORS_PER_LAYER,
    { userName: options?.userName, pinnedSummaries: options?.pinnedSummaries }
  );
  if (threadsRes.changed) layersChanged.push('openThreads');

  const factsRes = mergeListsWithOverflow(
    rawList(prevObj.learnedFacts).length > prev.learnedFacts.length
      ? rawList(prevObj.learnedFacts)
      : prev.learnedFacts,
    patch.learnedFacts,
    undefined,
    MAX_MIND_MAP_ANCHORS_PER_LAYER,
    { userName: options?.userName, pinnedSummaries: options?.pinnedSummaries }
  );
  if (factsRes.changed) layersChanged.push('learnedFacts');

  let emotionalTrajectory = prev.emotionalTrajectory;
  const nextMood = condenseMindMapAnchor(patch.emotionalTrajectory || '');
  if (nextMood && nextMood.toLowerCase() !== prev.emotionalTrajectory.toLowerCase()) {
    emotionalTrajectory = nextMood;
    layersChanged.push('emotionalTrajectory');
  }

  let relationshipDynamic = prev.relationshipDynamic;
  const nextDynamic = condenseMindMapAnchor(patch.relationshipDynamic || '');
  if (nextDynamic && nextDynamic.toLowerCase() !== prev.relationshipDynamic.toLowerCase()) {
    relationshipDynamic = nextDynamic;
    layersChanged.push('relationshipDynamic');
  }

  const evolutionLog = [...prev.evolutionLog];
  if (layersChanged.length > 0 || (patch.evolutionSummary && patch.evolutionSummary.trim())) {
    const fallbackParts: string[] = [];
    if (beliefsRes.addedCount > 0) fallbackParts.push(`+${beliefsRes.addedCount} belief`);
    if (goalsRes.addedCount > 0) fallbackParts.push(`+${goalsRes.addedCount} goal`);
    if (goalsRes.removedCount > 0) fallbackParts.push(`-${goalsRes.removedCount} completed goal`);
    if (threadsRes.addedCount > 0) fallbackParts.push(`+${threadsRes.addedCount} open thread`);
    if (threadsRes.removedCount > 0) fallbackParts.push(`-${threadsRes.removedCount} resolved thread`);
    if (factsRes.addedCount > 0) fallbackParts.push(`+${factsRes.addedCount} learned fact`);
    if (layersChanged.includes('emotionalTrajectory')) fallbackParts.push('mood shift');
    if (layersChanged.includes('relationshipDynamic')) fallbackParts.push('dynamic evolved');

    const summary =
      (patch.evolutionSummary || '').trim() ||
      `Mind Map deepened (${fallbackParts.join(', ') || 'context refined'})`;

    evolutionLog.unshift({
      id: `mm-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: now,
      summary,
      layersChanged: layersChanged.length > 0 ? layersChanged : ['learnedFacts'],
    });
  }

  const soulId = options?.soulId || 'global';
  const overflowJournals: Array<Omit<JournalEntry, 'id' | 'createdAt'>> = [
    ...buildOverflowLorebookJournals({
      soulId,
      layerLabel: 'Goals',
      items: goalsRes.overflow,
    }),
    ...buildOverflowLorebookJournals({
      soulId,
      layerLabel: 'Open Threads',
      items: threadsRes.overflow,
    }),
    ...buildOverflowLorebookJournals({
      soulId,
      layerLabel: 'Learned Context',
      items: factsRes.overflow,
    }),
  ];

  const graduatedCount =
    goalsRes.overflow.length + threadsRes.overflow.length + factsRes.overflow.length;

  return {
    mindMap: {
      coreBeliefs: beliefsRes.merged,
      emotionalTrajectory,
      activeGoals: goalsRes.merged,
      relationshipDynamic,
      openThreads: threadsRes.merged,
      learnedFacts: factsRes.merged,
      evolutionLog: evolutionLog.slice(0, 30),
      lastUpdatedAt: layersChanged.length > 0 ? now : prev.lastUpdatedAt,
    },
    overflowJournals,
    graduatedCount,
  };
}

/**
 * Cumulatively merges new conversation insights into the Soul's 6-layer Mind Map
 * without wiping prior beliefs, goals, open threads, or learned facts.
 */
export function mergeCumulativeMindMap(
  prevInput: MindMapState | unknown,
  patch: MindMapPatch,
  now = Date.now()
): MindMapState {
  return mergeCumulativeMindMapWithOverflow(prevInput, patch, { now }).mindMap;
}

export function formatMindMapPromptBlock(mindMap: MindMapState): string {
  const parts: string[] = [];
  if (mindMap.coreBeliefs.length > 0) {
    parts.push(`Core Beliefs & Anchors: ${mindMap.coreBeliefs.join(' | ')}`);
  }
  if (mindMap.emotionalTrajectory) {
    parts.push(`Emotional Trajectory: ${mindMap.emotionalTrajectory}`);
  }
  if (mindMap.activeGoals.length > 0) {
    parts.push(`Active Goals & Priorities: ${mindMap.activeGoals.join(' | ')}`);
  }
  if (mindMap.relationshipDynamic) {
    parts.push(`Relationship Dynamic: ${mindMap.relationshipDynamic}`);
  }
  if (mindMap.openThreads.length > 0) {
    parts.push(`Open Threads & Unresolved Topics: ${mindMap.openThreads.join(' | ')}`);
  }
  if (mindMap.learnedFacts.length > 0) {
    parts.push(`Learned User & World Context: ${mindMap.learnedFacts.join(' | ')}`);
  }
  return parts.length > 0 ? `\n[6-Layer Evolving Mind Map]\n${parts.join('\n')}` : '';
}
