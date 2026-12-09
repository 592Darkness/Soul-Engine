import type { ParsedIcsEvent } from '../types/soul';

/**
 * Unfold RFC 5545 folded lines (CRLF/LF followed by single space or tab).
 */
export function unfoldIcsLines(rawText: string): string[] {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const unfolded = normalized.replace(/\n[ \t]/g, '');
  return unfolded.split('\n');
}

function unescapeIcsValue(value: string): string {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

/**
 * Parse iCalendar DTSTART / DTEND values into ISO-8601 strings where possible.
 * Supports:
 * - UTC: 20261208T153000Z
 * - Floating / TZID local: 20261208T153000
 * - All-day date: 20261208
 */
export function parseIcsTimestamp(rawVal: string): string {
  const clean = rawVal.trim();
  const utcMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (utcMatch) {
    const [, y, m, d, hh, mm, ss] = utcMatch;
    return `${y}-${m}-${d}T${hh}:${mm}:${ss}.000Z`;
  }

  const localMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
  if (localMatch) {
    const [, y, m, d, hh, mm, ss] = localMatch;
    const dt = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));
    return Number.isNaN(dt.getTime()) ? `${y}-${m}-${d}T${hh}:${mm}:${ss}` : dt.toISOString();
  }

  const dateMatch = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateMatch) {
    const [, y, m, d] = dateMatch;
    return `${y}-${m}-${d}T00:00:00.000Z`;
  }

  const fallback = new Date(clean);
  return Number.isNaN(fallback.getTime()) ? clean : fallback.toISOString();
}

/**
 * Pure RFC 5545 VEVENT parser for `.ics` calendar feeds.
 */
export function parseIcsEvents(icsText: string, maxEvents = 30): ParsedIcsEvent[] {
  if (!icsText || !icsText.includes('BEGIN:VEVENT')) {
    return [];
  }

  const lines = unfoldIcsLines(icsText);
  const events: ParsedIcsEvent[] = [];
  let inEvent = false;
  let current: Partial<ParsedIcsEvent> | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed === 'BEGIN:VEVENT') {
      inEvent = true;
      current = {};
      continue;
    }

    if (trimmed === 'END:VEVENT') {
      if (inEvent && current && (current.summary || current.start)) {
        const start = current.start || '';
        const end = current.end || start;
        events.push({
          uid: current.uid || `ics-${events.length}-${start}`,
          summary: current.summary || '(Untitled Event)',
          start,
          end,
          ...(current.location ? { location: current.location } : {}),
          ...(current.description ? { description: current.description } : {}),
        });
      }
      inEvent = false;
      current = null;
      continue;
    }

    if (!inEvent || !current) continue;

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;

    const propPart = trimmed.slice(0, colonIdx).toUpperCase();
    const propName = propPart.split(';')[0];
    const valuePart = trimmed.slice(colonIdx + 1);

    switch (propName) {
      case 'UID':
        current.uid = unescapeIcsValue(valuePart);
        break;
      case 'SUMMARY':
        current.summary = unescapeIcsValue(valuePart);
        break;
      case 'DTSTART':
        current.start = parseIcsTimestamp(valuePart);
        break;
      case 'DTEND':
        current.end = parseIcsTimestamp(valuePart);
        break;
      case 'LOCATION':
        current.location = unescapeIcsValue(valuePart);
        break;
      case 'DESCRIPTION':
        current.description = unescapeIcsValue(valuePart).slice(0, 280);
        break;
      default:
        break;
    }
  }

  // Prioritize upcoming/recent events first, falling back to chronological sort
  const nowMs = Date.now() - 12 * 3600000;
  const upcoming = events.filter((ev) => {
    const ms = new Date(ev.start).getTime();
    return Number.isNaN(ms) || ms >= nowMs;
  });

  const pool = upcoming.length > 0 ? upcoming : events;
  pool.sort((a, b) => {
    const ta = new Date(a.start).getTime();
    const tb = new Date(b.start).getTime();
    if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
    if (Number.isNaN(ta)) return 1;
    if (Number.isNaN(tb)) return -1;
    return ta - tb;
  });

  return pool.slice(0, maxEvents);
}
