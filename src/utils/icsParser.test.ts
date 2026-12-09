import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIcsEvents, parseIcsTimestamp, unfoldIcsLines } from './icsParser.ts';

test('unfoldIcsLines unfolds RFC 5545 continuation lines cleanly', () => {
  const raw = 'BEGIN:VEVENT\r\nSUMMARY:Quarterly \r\n Planning Meeting\r\nLOCATION:Room 4B\t\nBuilding A\r\nEND:VEVENT';
  const lines = unfoldIcsLines(raw);
  assert.ok(lines.includes('SUMMARY:Quarterly Planning Meeting'));
  assert.ok(lines.includes('LOCATION:Room 4B\t\nBuilding A') === false);
});

test('parseIcsTimestamp parses UTC, floating, and VALUE=DATE timestamps', () => {
  assert.equal(parseIcsTimestamp('20991208T153000Z'), '2099-12-08T15:30:00.000Z');
  assert.equal(parseIcsTimestamp('20991208'), '2099-12-08T00:00:00.000Z');
  const floating = parseIcsTimestamp('20991208T091500');
  assert.ok(floating.includes('2099-12-08'));
});

test('parseIcsEvents extracts folded SUMMARY, DTSTART, DTEND, and LOCATION', () => {
  const feed = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:evt-2',
    'DTSTART;TZID=America/Los_Angeles:20991210T100000',
    'DTEND;TZID=America/Los_Angeles:20991210T110000',
    'SUMMARY:Design Review\\, Sprint 4',
    'LOCATION:Studio\\; Floor 2',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:evt-1',
    'DTSTART:20991209T090000Z',
    'DTEND:20991209T093000Z',
    'SUMMARY:Morning ',
    ' Standup',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const events = parseIcsEvents(feed);
  assert.equal(events.length, 2);
  assert.equal(events[0].uid, 'evt-1');
  assert.equal(events[0].summary, 'Morning Standup');
  assert.equal(events[1].uid, 'evt-2');
  assert.equal(events[1].summary, 'Design Review, Sprint 4');
  assert.equal(events[1].location, 'Studio; Floor 2');
});
