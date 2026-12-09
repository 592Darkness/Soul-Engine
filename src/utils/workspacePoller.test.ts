import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyUrgentEmail,
  findCalendarEventsInReminderWindow,
  formatUrgentEmailNotification,
  formatUserEventReminderNotification,
  WORKSPACE_POLL_INTERVAL_MS,
  type PollerCalendarEvent,
  type PollerEmailItem,
} from './workspacePoller';

test('WORKSPACE_POLL_INTERVAL_MS is configured to 10 minutes', () => {
  assert.equal(WORKSPACE_POLL_INTERVAL_MS, 10 * 60_000);
});

test('classifyUrgentEmail flags IMPORTANT and urgent keyword emails while skipping promotions/routine mail', () => {
  assert.deepEqual(
    classifyUrgentEmail({
      labelIds: ['UNREAD', 'IMPORTANT'],
      from: 'client@acme.io',
      subject: 'Contract sign-off urgent before 5 PM',
      snippet: 'Please review the updated PDF ASAP.',
    }),
    { isUrgent: true, reason: 'important_and_urgent_keyword' }
  );

  assert.deepEqual(
    classifyUrgentEmail({
      labelIds: ['UNREAD', 'IMPORTANT'],
      from: 'founder@partner.org',
      subject: 'Checking in on launch plan',
      snippet: 'Wanted to share quick notes.',
    }),
    { isUrgent: true, reason: 'gmail_important' }
  );

  assert.deepEqual(
    classifyUrgentEmail({
      labelIds: ['UNREAD', 'CATEGORY_PROMOTIONS'],
      from: 'store@promo.example',
      subject: 'URGENT! 50% off sale ends tonight',
      snippet: 'Shop now',
    }),
    { isUrgent: false, reason: 'promotional_or_social' }
  );

  assert.deepEqual(
    classifyUrgentEmail({
      labelIds: ['UNREAD', 'INBOX'],
      from: 'newsletter@digest.dev',
      subject: 'Weekly engineering digest #44',
      snippet: 'Top articles from this week.',
    }),
    { isUrgent: false, reason: 'routine' }
  );
});

test('findCalendarEventsInReminderWindow matches timed events 15-30 minutes ahead and excludes all-day/outside window', () => {
  const nowMs = Date.parse('2026-12-09T18:00:00.000Z');
  const events: PollerCalendarEvent[] = [
    {
      id: 'ev-too-soon',
      summary: 'Standup',
      startISO: '2026-12-09T18:10:00.000Z', // 10 min
      endISO: '2026-12-09T18:25:00.000Z',
      isAllDay: false,
    },
    {
      id: 'ev-in-window',
      summary: 'Dentist Appointment',
      startISO: '2026-12-09T18:22:00.000Z', // 22 min
      endISO: '2026-12-09T19:00:00.000Z',
      location: 'Downtown Clinic',
      isAllDay: false,
    },
    {
      id: 'ev-too-far',
      summary: 'Dinner',
      startISO: '2026-12-09T19:30:00.000Z', // 90 min
      endISO: '2026-12-09T20:30:00.000Z',
      isAllDay: false,
    },
    {
      id: 'ev-all-day',
      summary: 'All Day Conference',
      startISO: '2026-12-09T18:20:00.000Z',
      endISO: '2026-12-10T18:20:00.000Z',
      isAllDay: true,
    },
  ];

  const matched = findCalendarEventsInReminderWindow(events, nowMs);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].event.id, 'ev-in-window');
  assert.equal(matched[0].minutesUntilStart, 22);

  const formatted = formatUserEventReminderNotification({
    event: matched[0].event,
    minutesUntilStart: matched[0].minutesUntilStart,
    timeZone: 'America/Guyana',
  });
  assert.match(formatted.title, /Your Calendar Event in 22 min/);
  assert.match(formatted.body, /Your personal schedule: "Dentist Appointment"/);
  assert.match(formatted.body, /Downtown Clinic/);
  assert.equal(formatted.tag, 'gcal-reminder-ev-in-window');
});

test('formatUrgentEmailNotification formats sender and subject cleanly', () => {
  const email: PollerEmailItem = {
    id: 'msg-99',
    from: 'Alice <alice@example.com>',
    subject: 'Action Required: Server Renewal',
    snippet: 'Please confirm billing before 4 PM today.',
    labelIds: ['UNREAD', 'IMPORTANT'],
    internalDateMs: 1700000000000,
  };
  const notif = formatUrgentEmailNotification(email);
  assert.equal(notif.title, 'Urgent Email from Alice');
  assert.match(notif.body, /Action Required: Server Renewal/);
  assert.equal(notif.tag, 'gmail-urgent-msg-99');
});
