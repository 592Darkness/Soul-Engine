/**
 * Sanitizes text for TTS synthesis by stripping emojis, markdown, URLs,
 * and unspoken roleplay actions, and splits text into clean spoken sentences.
 */

export const MIN_STREAM_TTS_SENTENCE_CHARS = 24;

// Regex matching Unicode emojis and pictographs
const EMOJI_REGEX =
  /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F900}-\u{1F9FF}\u{1F018}-\u{1F270}\u{238C}-\u{2454}\u{20D0}-\u{20FF}\u{FE0F}]/gu;

// Common roleplay verbs inside parentheses to strip
const ACTION_PARENS_REGEX =
  /\((?:smiles?|laughs?|chuckles?|giggles?|sighs?|nods?|winks?|pauses?|whispers?|coughs?|looks?|gasps?|shrugs?)[^)]*\)/gi;

/**
 * Returns true if the text ending right after a '.' is a common abbreviation
 * or numeric/version marker (e.g. "Dr.", "e.g.", "v2.", "1.") rather than a true sentence stop.
 */
export function isAbbreviationPeriod(textUpToAndIncludingDot: string): boolean {
  const trimmed = textUpToAndIncludingDot.trimEnd();
  if (!trimmed.endsWith('.')) return false;
  const withoutTrailingDot = trimmed.slice(0, -1);
  if (
    /(?:^|[\s(])(?:Dr|Mr|Mrs|Ms|Mx|Prof|Rev|Hon|Pres|Gov|Gen|Col|Maj|Capt|Lt|Sgt|Cpl|Pvt|Sr|Jr|St|Mt|Ft|Dept|Fig|No|Nos|Vol|Ch|Sec|App|Est|Approx|vs|etc|al|e\.g|i\.e|a\.m|p\.m)$/i.test(
      withoutTrailingDot
    )
  ) {
    return true;
  }
  // Single initial like "J. R. R." or "U.S."
  if (/(?:^|[\s(])[A-Z]$/i.test(withoutTrailingDot)) {
    return true;
  }
  // Version or list/ordinal number before dot, e.g. "v2." or "3."
  if (/(?:^|[\s(])v?\d+(?:\.\d+)*$/i.test(withoutTrailingDot)) {
    return true;
  }
  return false;
}

/**
 * Strips non-spoken syntax (markdown, URLs, emojis, roleplay actions)
 * so Gemini TTS only receives crisp, natural conversational prose.
 */
export function sanitizeSpokenText(raw: string): string {
  if (!raw) return '';

  let text = raw;

  // 0. Convert bilingual gloss patterns like みず (*mizu* — water) or Kana (romaji — meaning) to speakable text (mizu)
  text = text.replace(
    /(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+\s*)?\(\s*\*?([a-zA-Z0-9\s'-]+)\*?(?:\s*[—–-]\s*[^)]*)?\)/gu,
    '$1'
  );
  // Strip remaining non-ASCII CJK characters
  text = text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ');

  // 1. Strip URLs
  text = text.replace(/https?:\/\/\S+/gi, '');

  // 2. Strip code blocks and inline code
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/`[^`]+`/g, ' ');

  // 3. Strip proposed action brackets [[PROPOSED_ACTION ...]]
  text = text.replace(/\[\[PROPOSED_ACTION[\s\S]*?\]\]/g, ' ');

  // 4. Strip asterisks and roleplay actions (e.g. *smiles warmly*, *sighs*)
  text = text.replace(/\*[^*]+\*/g, ' ');
  text = text.replace(ACTION_PARENS_REGEX, ' ');

  // 5. Strip markdown headers, blockquotes, bullets, horizontal rules
  text = text.replace(/^[ \t]*[#>-]+[ \t]*/gm, ' ');
  text = text.replace(/^[ \t]*\d+\.[ \t]+/gm, ' ');

  // 6. Strip remaining markdown bold/italic tags and strikethroughs
  text = text.replace(/[*_~]{1,3}/g, '');

  // 7. Strip emojis
  text = text.replace(EMOJI_REGEX, '');

  // 8. Collapse repeated whitespace and clean up
  text = text.replace(/\s+/g, ' ').trim();

  return text;
}

/**
 * Finds the earliest index inside `rawSlice` where an unclosed markdown/action delimiter
 * starts so streaming chunk extraction waits for the closing token before cutting.
 */
function findUnclosedStreamDelimiterIndex(rawSlice: string): number {
  let limit = rawSlice.length;

  // Unclosed [[PROPOSED_ACTION tag
  const openAction = rawSlice.lastIndexOf('[[');
  if (openAction >= 0 && rawSlice.indexOf(']]', openAction) === -1) {
    limit = Math.min(limit, openAction);
  }

  // Unclosed fenced code block ```
  let fenceIdx = 0;
  let fenceOpen = -1;
  while ((fenceIdx = rawSlice.indexOf('```', fenceIdx)) !== -1) {
    if (fenceOpen === -1) {
      fenceOpen = fenceIdx;
    } else {
      fenceOpen = -1;
    }
    fenceIdx += 3;
  }
  if (fenceOpen !== -1) {
    limit = Math.min(limit, fenceOpen);
  }

  // Unclosed inline code `
  const beforeFence = rawSlice.slice(0, limit);
  const backtickPositions: number[] = [];
  for (let i = 0; i < beforeFence.length; i++) {
    if (beforeFence[i] === '`') {
      if (beforeFence.slice(i, i + 3) === '```') {
        i += 2;
        continue;
      }
      backtickPositions.push(i);
    }
  }
  if (backtickPositions.length % 2 === 1) {
    limit = Math.min(limit, backtickPositions[backtickPositions.length - 1]);
  }

  // Unclosed inline roleplay *action* (only hold back recent trailing <= 160 chars)
  const beforeBacktick = rawSlice.slice(0, limit);
  let lastUnpairedStar = -1;
  let inStar = false;
  for (let i = 0; i < beforeBacktick.length; i++) {
    if (beforeBacktick[i] !== '*') continue;
    // Ignore markdown bullet at line start: "* item"
    const lineStart = i === 0 || beforeBacktick[i - 1] === '\n';
    if (lineStart && (beforeBacktick[i + 1] === ' ' || beforeBacktick[i + 1] === '\t')) {
      continue;
    }
    if (!inStar) {
      inStar = true;
      lastUnpairedStar = i;
    } else {
      inStar = false;
      lastUnpairedStar = -1;
    }
  }
  if (inStar && lastUnpairedStar >= 0 && rawSlice.length - lastUnpairedStar <= 160) {
    limit = Math.min(limit, lastUnpairedStar);
  }

  // Unclosed roleplay action paren like "(smiles..."
  const beforeStar = rawSlice.slice(0, limit);
  const lastOpenParen = beforeStar.lastIndexOf('(');
  if (
    lastOpenParen >= 0 &&
    beforeStar.indexOf(')', lastOpenParen) === -1 &&
    rawSlice.length - lastOpenParen <= 120
  ) {
    limit = Math.min(limit, lastOpenParen);
  }

  return limit;
}

export interface IncrementalSentenceExtraction {
  sentences: string[];
  nextRawOffset: number;
}

/**
 * Incrementally extracts completed spoken sentences from an append-only streaming
 * LLM response buffer without shifting processed character offsets if earlier text
 * contained markdown/roleplay syntax.
 *
 * - Splits only at sentence-ending `.`, `!`, or `?` followed by whitespace/newline (or `\n+`).
 * - Enforces a minimum character threshold (default 24 chars) and skips abbreviations
 *   (e.g. "Dr.", "Mr.", "e.g.") and versions (e.g. "v2.5") so short/partial phrases do not
 *   split prematurely.
 * - When `flush` is true (stream completed), emits any remaining sanitized sentences.
 */
export function extractCompletedSpokenSentences(
  rawStreamBuffer: string,
  processedRawOffset: number,
  options?: {
    minChunkChars?: number;
    flush?: boolean;
  }
): IncrementalSentenceExtraction {
  const minChunkChars = options?.minChunkChars ?? MIN_STREAM_TTS_SENTENCE_CHARS;
  const flush = Boolean(options?.flush);
  const safeOffset = Math.max(0, Math.min(processedRawOffset, rawStreamBuffer.length));

  if (safeOffset >= rawStreamBuffer.length) {
    return { sentences: [], nextRawOffset: safeOffset };
  }

  const tail = rawStreamBuffer.slice(safeOffset);
  const safeLimit = flush ? tail.length : findUnclosedStreamDelimiterIndex(tail);
  const scannable = tail.slice(0, safeLimit);

  const emitted: string[] = [];
  let localCursor = 0;

  if (scannable.length > 0) {
    // Sentence-ending punctuation (. ! ?) followed by whitespace/newline, or explicit newline breaks
    const boundaryRegex = /([.!?])(?:\s+)|\n+/g;
    let match: RegExpExecArray | null;

    while ((match = boundaryRegex.exec(scannable)) !== null) {
      const punct = match[1];
      const cutEnd = match.index + match[0].length;
      const rawCandidate = scannable.slice(localCursor, cutEnd);

      // Skip abbreviations like "Dr.", "e.g.", "v2."
      if (punct === '.' && isAbbreviationPeriod(scannable.slice(localCursor, match.index + 1))) {
        continue;
      }

      const cleanCandidate = sanitizeSpokenText(rawCandidate);
      if (cleanCandidate.length < minChunkChars) {
        continue;
      }

      emitted.push(cleanCandidate);
      localCursor = cutEnd;
    }
  }

  if (flush) {
    const remainingRaw = tail.slice(localCursor);
    if (remainingRaw.trim()) {
      const remainingSentences = splitIntoSpokenSentences(remainingRaw, minChunkChars);
      for (const sent of remainingSentences) {
        emitted.push(sent);
      }
    }
    return {
      sentences: emitted,
      nextRawOffset: rawStreamBuffer.length,
    };
  }

  return {
    sentences: emitted,
    nextRawOffset: safeOffset + localCursor,
  };
}

/**
 * Splits text into clean sentences along terminal punctuation (`.`, `!`, `?`, line breaks),
 * merging small fragments below `minChunkChars` (default 24) and avoiding abbreviation splits.
 */
export function splitIntoSpokenSentences(
  raw: string,
  minChunkChars = MIN_STREAM_TTS_SENTENCE_CHARS
): string[] {
  const clean = sanitizeSpokenText(raw);
  if (!clean) return [];

  const sentences: string[] = [];
  const boundaryRegex = /([.!?])(?:\s+)|\n+/g;
  let start = 0;
  let match: RegExpExecArray | null;

  while ((match = boundaryRegex.exec(clean)) !== null) {
    const punct = match[1];
    const punctEnd = match.index + (punct ? 1 : 0);
    const nextStart = match.index + match[0].length;

    if (punct === '.' && isAbbreviationPeriod(clean.slice(start, punctEnd))) {
      continue;
    }

    const candidate = clean.slice(start, nextStart).trim();
    if (candidate.length < minChunkChars) {
      continue;
    }

    sentences.push(candidate);
    start = nextStart;
  }

  const trailing = clean.slice(start).trim();
  if (trailing) {
    if (sentences.length > 0 && trailing.length < minChunkChars) {
      sentences[sentences.length - 1] = `${sentences[sentences.length - 1]} ${trailing}`;
    } else {
      sentences.push(trailing);
    }
  }

  return sentences.filter((s) => s.trim().length > 0);
}
