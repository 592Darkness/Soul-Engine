import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { WorkspaceServerDeps } from './googleWorkspaceServer.ts';
import {
  CALENDAR_EVENTS_SCOPE,
  CalendarInsufficientScopeError,
  calendarCreateEvent,
  calendarDeleteEvent,
  calendarFindFreeSlots,
  calendarGetEvent,
  calendarListCalendars,
  calendarListEvents,
  calendarRespondToEvent,
  calendarUpdateEvent,
  computeFreeSlotsFromBusyIntervals,
  executeConfirmedCalendarAction,
  normalizeCalendarTimeWindow,
  resolveZonedWallClock,
} from './calendarWorkspaceTools.ts';
import {
  TASKS_SCOPE,
  TasksInsufficientScopeError,
  describeRRuleHuman,
  executeConfirmedTasksAction,
  parseTaskNotesMetadata,
  serializeTaskNotesMetadata,
  tasksCompleteTask,
  tasksCreateTask,
  tasksDeleteTask,
  tasksListTasklists,
  tasksListTasks,
  tasksUpdateTask,
} from './tasksWorkspaceTools.ts';
import {
  buildCalendarFunctionDeclarations,
  buildTasksFunctionDeclarations,
  executeCalendarToolCall,
  executeTasksToolCall,
} from './calendarTasksGeminiTools.ts';
import { buildSoulSystemInstruction } from './memoryEngine.ts';
import { compileLiveSoulContext } from './liveContextCompiler.ts';
import { SOUL_STARTER_TEMPLATES, buildSoulFromTemplate } from '../data/starterTemplates.ts';
import type { AppSettings, UserPersona } from '../types/soul.ts';
import { createSoulEngineApp } from '../../server.ts';

function createMockWorkspaceDeps(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>
): WorkspaceServerDeps {
  const supabaseAdmin = {
    from(table: string) {
      assert.equal(table, 'google_workspace_tokens');
      return {
        select() {
          return {
            eq(_col: string, val: string) {
              return {
                async maybeSingle() {
                  return {
                    data: {
                      user_id: val,
                      refresh_token: '1//mock-refresh',
                      access_token: 'ya29.mock-access-token',
                      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
                      scopes: [
                        'https://www.googleapis.com/auth/calendar.readonly',
                        'https://www.googleapis.com/auth/calendar.events',
                        'https://www.googleapis.com/auth/tasks',
                      ],
                    },
                    error: null,
                  };
                },
              };
            },
          };
        },
        update() {
          return { eq: async () => ({ error: null }) };
        },
        delete() {
          return { eq: async () => ({ error: null }) };
        },
      };
    },
  } as unknown as SupabaseClient;

  return {
    supabaseAdmin,
    googleClientId: 'test-client-id.apps.googleusercontent.com',
    googleClientSecret: 'test-client-secret',
    now: () => new Date('2026-12-10T16:00:00.000Z').getTime(), // 8:00 AM America/Los_Angeles
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      return handler(url, init);
    }) as typeof fetch,
  };
}

function startEphemeralServer(app: ReturnType<typeof createSoulEngineApp>) {
  const server = http.createServer(app);
  return new Promise<{ server: http.Server; baseUrl: string; close: () => Promise<void> }>(
    (resolve, reject) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        resolve({
          server,
          baseUrl: `http://127.0.0.1:${addr.port}`,
          close: () =>
            new Promise<void>((resClose) => {
              server.close(() => resClose());
            }),
        });
      });
      server.on('error', reject);
    }
  );
}

test('Timezone window normalization & DST resolution span full local day 00:00:00 to 23:59:59', () => {
  // Winter PST (-08:00)
  const winterWin = normalizeCalendarTimeWindow({
    startTime: '2026-12-10',
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(winterWin.timeMin, '2026-12-10T00:00:00-08:00');
  assert.equal(winterWin.timeMax, '2026-12-10T23:59:59-08:00');
  assert.equal(winterWin.rangeLabel, '2026-12-10');

  // Early morning 12:30 AM PST falls strictly inside [timeMin, timeMax]
  const earlyMorningUtc = new Date('2026-12-10T08:30:00.000Z').getTime();
  assert.ok(earlyMorningUtc >= Date.parse(winterWin.timeMin));
  assert.ok(earlyMorningUtc <= Date.parse(winterWin.timeMax));

  // Summer PDT (-07:00) DST boundary check
  const summerResolved = resolveZonedWallClock({
    year: 2026,
    month: 7,
    day: 15,
    hour: 9,
    minute: 0,
    second: 0,
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(summerResolved.rfc3339, '2026-07-15T09:00:00-07:00');
});

test('calendarListCalendars, calendarListEvents (singleEvents+orderBy), calendarGetEvent, and calendarFindFreeSlots', async () => {
  const seenUrls: string[] = [];
  const deps = createMockWorkspaceDeps((url, init) => {
    seenUrls.push(url);
    if (url.includes('/users/me/calendarList')) {
      return new Response(
        JSON.stringify({
          items: [
            { id: 'primary', summary: 'Alex Personal', timeZone: 'America/Los_Angeles', primary: true, accessRole: 'owner' },
            { id: 'work@group.calendar.google.com', summary: 'Studio Team', timeZone: 'America/New_York', accessRole: 'writer' },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/calendars/primary')) {
      return new Response(JSON.stringify({ timeZone: 'America/Los_Angeles' }), { status: 200 });
    }
    if (url.includes('/calendars/primary/events?')) {
      assert.ok(url.includes('singleEvents=true'));
      assert.ok(url.includes('orderBy=startTime'));
      assert.ok(url.includes('timeZone=America%2FLos_Angeles'));
      return new Response(
        JSON.stringify({
          summary: 'Alex Personal',
          items: [
            {
              id: 'ev-early',
              summary: 'Morning Standup',
              start: { dateTime: '2026-12-10T08:30:00-08:00', timeZone: 'America/Los_Angeles' },
              end: { dateTime: '2026-12-10T09:00:00-08:00', timeZone: 'America/Los_Angeles' },
              hangoutLink: 'https://meet.google.com/abc-defg-hij',
              attendees: [
                { email: 'alex@example.com', self: true, responseStatus: 'accepted' },
                { email: 'dana@example.com', displayName: 'Dana', responseStatus: 'tentative' },
              ],
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/calendars/primary/events/ev-early')) {
      return new Response(
        JSON.stringify({
          id: 'ev-early',
          summary: 'Morning Standup',
          location: 'Studio A',
          description: 'Daily sync',
          recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,TH'],
          start: { dateTime: '2026-12-10T08:30:00-08:00', timeZone: 'America/Los_Angeles' },
          end: { dateTime: '2026-12-10T09:00:00-08:00', timeZone: 'America/Los_Angeles' },
          hangoutLink: 'https://meet.google.com/abc-defg-hij',
          attendees: [
            { email: 'alex@example.com', self: true, responseStatus: 'accepted' },
            { email: 'dana@example.com', responseStatus: 'needsAction' },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/freeBusy') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}')) as { items?: Array<{ id: string }> };
      assert.deepEqual(body.items, [{ id: 'primary' }, { id: 'dana@example.com' }]);
      return new Response(
        JSON.stringify({
          calendars: {
            primary: {
              busy: [
                { start: '2026-12-10T09:00:00-08:00', end: '2026-12-10T10:30:00-08:00' },
              ],
            },
            'dana@example.com': {
              busy: [
                { start: '2026-12-10T14:00:00-08:00', end: '2026-12-10T15:00:00-08:00' },
              ],
            },
          },
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  });

  const cals = await calendarListCalendars(deps, 'u1');
  assert.equal(cals.calendars.length, 2);
  assert.equal(cals.calendars[0].primary, true);

  const listRes = await calendarListEvents(deps, 'u1', 'alex@example.com', {
    startTime: '2026-12-10',
  });
  assert.equal(listRes.toolResult.count, 1);
  assert.equal(listRes.toolResult.events[0].hangoutLink, 'https://meet.google.com/abc-defg-hij');
  assert.equal(listRes.uiAction?.type, 'calendar_events_card');

  const getRes = await calendarGetEvent(deps, 'u1', 'alex@example.com', { eventId: 'ev-early' });
  assert.equal(getRes.toolResult.event.location, 'Studio A');
  assert.equal(getRes.toolResult.event.selfResponseStatus, 'accepted');

  // Busy: 09:00-10:30 and 14:00-15:00 inside workHours 09:00-17:00
  const fbRes = await calendarFindFreeSlots(deps, 'u1', {
    startTime: '2026-12-10',
    endTime: '2026-12-10',
    durationMinutes: 45,
    attendeeEmails: ['primary', 'dana@example.com'],
    workHoursStart: '09:00',
    workHoursEnd: '17:00',
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(fbRes.slots.length, 2);
  assert.equal(fbRes.slots[0].start, '2026-12-10T10:30:00-08:00');
  assert.equal(fbRes.slots[0].end, '2026-12-10T14:00:00-08:00');
  assert.equal(fbRes.slots[0].durationMinutes, 210);
  assert.equal(fbRes.slots[1].start, '2026-12-10T15:00:00-08:00');
  assert.equal(fbRes.slots[1].end, '2026-12-10T17:00:00-08:00');
  assert.ok(seenUrls.some((u) => u.includes('/freeBusy')));
});

test('computeFreeSlotsFromBusyIntervals merges overlapping busy windows cleanly', () => {
  const slots = computeFreeSlotsFromBusyIntervals({
    windowStartMs: Date.parse('2026-12-11T08:00:00-08:00'),
    windowEndMs: Date.parse('2026-12-11T12:00:00-08:00'),
    busyIntervals: [
      { startMs: Date.parse('2026-12-11T08:30:00-08:00'), endMs: Date.parse('2026-12-11T09:30:00-08:00') },
      { startMs: Date.parse('2026-12-11T09:15:00-08:00'), endMs: Date.parse('2026-12-11T10:15:00-08:00') },
    ],
    durationMinutes: 30,
    workHoursStart: '08:00',
    workHoursEnd: '12:00',
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(slots.length, 2);
  assert.equal(slots[0].durationMinutes, 30); // 8:00 - 8:30
  assert.equal(slots[1].durationMinutes, 105); // 10:15 - 12:00
});

test('calendarCreateEvent supports immediate solo creation (All-Day + Meet + RRULE) and confirmation-gated external guest invites', async () => {
  let postCount = 0;
  let lastPostedUrl = '';
  let lastPostedBody: Record<string, unknown> = {};

  const deps = createMockWorkspaceDeps((url, init) => {
    if (url.endsWith('/calendars/primary')) {
      return new Response(JSON.stringify({ timeZone: 'America/Los_Angeles' }), { status: 200 });
    }
    if (url.includes('/calendars/primary/events') && init?.method === 'POST') {
      postCount++;
      lastPostedUrl = url;
      lastPostedBody = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: `created-${postCount}`,
          ...lastPostedBody,
          hangoutLink: lastPostedBody.conferenceData ? 'https://meet.google.com/new-meet-link' : undefined,
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  });

  // 1. Solo all-day multi-day event schedules immediately with exclusive end.date
  const allDayRes = await calendarCreateEvent(deps, 'u1', 'alex@example.com', {
    summary: 'Winter Retreat',
    startTime: '2026-12-20',
    endTime: '2026-12-22',
    isAllDay: true,
    recurrenceRules: ['FREQ=YEARLY'],
  });
  assert.equal(postCount, 1);
  assert.deepEqual(lastPostedBody.start, { date: '2026-12-20' });
  assert.deepEqual(lastPostedBody.end, { date: '2026-12-23' }); // exclusive!
  assert.deepEqual(lastPostedBody.recurrence, ['RRULE:FREQ=YEARLY']);
  assert.equal(allDayRes.uiAction.type, 'calendar_events_card');
  if (allDayRes.uiAction.type === 'calendar_events_card') {
    assert.equal(allDayRes.uiAction.events[0].formattedTimeRange, 'All day');
  }

  // 2. External attendee pauses and returns confirmation card WITHOUT calling POST yet
  const inviteRes = await calendarCreateEvent(deps, 'u1', 'alex@example.com', {
    summary: 'Partner Architecture Sync',
    startTime: '2026-12-12T10:00:00',
    endTime: '2026-12-12T11:00:00',
    attendees: ['partner@vendor.com'],
    addGoogleMeet: true,
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(postCount, 1);
  assert.equal(inviteRes.toolResult.status, 'awaiting_user_confirmation');
  assert.equal(inviteRes.uiAction.type, 'calendar_confirm_action');

  // 3. Confirming create_event executes POST with sendUpdates=all & conferenceDataVersion=1
  if (inviteRes.uiAction.type === 'calendar_confirm_action') {
    const execRes = await executeConfirmedCalendarAction(deps, 'u1', 'alex@example.com', {
      action: 'create_event',
      createPayload: inviteRes.uiAction.createPayload,
    });
    assert.equal(execRes.ok, true);
    assert.equal(postCount, 2);
    assert.ok(lastPostedUrl.includes('sendUpdates=all'));
    assert.ok(lastPostedUrl.includes('conferenceDataVersion=1'));
  }
});

test('calendarUpdateEvent preserves original duration when startTime changes without endTime, merges attendees, and handles RSVP + Delete', async () => {
  let patchedBody: Record<string, unknown> = {};
  let patchedUrl = '';
  let deletedUrl = '';

  const deps = createMockWorkspaceDeps((url, init) => {
    if (url.endsWith('/calendars/primary')) {
      return new Response(JSON.stringify({ timeZone: 'America/Los_Angeles' }), { status: 200 });
    }
    if (url.endsWith('/calendars/primary/events/ev-90m') && (!init?.method || init.method === 'GET')) {
      return new Response(
        JSON.stringify({
          id: 'ev-90m',
          summary: 'Design Crit',
          start: { dateTime: '2026-12-10T10:00:00-08:00', timeZone: 'America/Los_Angeles' },
          end: { dateTime: '2026-12-10T11:30:00-08:00', timeZone: 'America/Los_Angeles' }, // 90 mins!
          attendees: [
            { email: 'alex@example.com', self: true, responseStatus: 'needsAction' },
            { email: 'remove-me@example.com', responseStatus: 'accepted' },
            { email: 'keep-me@example.com', responseStatus: 'accepted' },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/calendars/primary/events/ev-90m') && init?.method === 'PATCH') {
      patchedUrl = url;
      patchedBody = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: 'ev-90m',
          summary: 'Design Crit',
          start: patchedBody.start || { dateTime: '2026-12-10T14:00:00-08:00', timeZone: 'America/Los_Angeles' },
          end: patchedBody.end || { dateTime: '2026-12-10T15:30:00-08:00', timeZone: 'America/Los_Angeles' },
          attendees: patchedBody.attendees || [],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/calendars/primary/events/ev-90m') && init?.method === 'DELETE') {
      deletedUrl = url;
      return new Response(null, { status: 204 });
    }
    return new Response('{}', { status: 404 });
  });

  // Shift startTime to 14:00 without endTime -> endTime automatically becomes 15:30 (preserves 90 min)
  const updRes = await calendarUpdateEvent(deps, 'u1', 'alex@example.com', {
    eventId: 'ev-90m',
    startTime: '2026-12-10T14:00:00',
    addAttendees: ['new-guest@example.com'],
    removeAttendeeEmails: ['remove-me@example.com'],
    timeZone: 'America/Los_Angeles',
  });
  assert.deepEqual(patchedBody.start, {
    dateTime: '2026-12-10T14:00:00-08:00',
    timeZone: 'America/Los_Angeles',
    date: null,
  });
  assert.deepEqual(patchedBody.end, {
    dateTime: '2026-12-10T15:30:00-08:00',
    timeZone: 'America/Los_Angeles',
    date: null,
  });
  const emails = (patchedBody.attendees as Array<{ email: string }>).map((a) => a.email);
  assert.deepEqual(emails, ['alex@example.com', 'keep-me@example.com', 'new-guest@example.com']);
  assert.ok(patchedUrl.includes('sendUpdates=all'));
  assert.equal(updRes.toolResult.status, 'updated');

  // RSVP updates authenticated user's responseStatus
  const rsvpRes = await calendarRespondToEvent(deps, 'u1', 'alex@example.com', {
    eventId: 'ev-90m',
    responseStatus: 'accepted',
    comment: 'See you there!',
  });
  const rsvpAttendees = patchedBody.attendees as Array<{ email: string; responseStatus: string; comment?: string }>;
  const selfAtt = rsvpAttendees.find((a) => a.email === 'alex@example.com');
  assert.equal(selfAtt?.responseStatus, 'accepted');
  assert.equal(selfAtt?.comment, 'See you there!');
  assert.equal(rsvpRes.uiAction.type, 'calendar_events_card');

  // Delete is confirmation-gated first, then confirmed execution passes sendUpdates=all
  const delProposal = await calendarDeleteEvent(deps, 'u1', 'alex@example.com', {
    eventId: 'ev-90m',
  });
  assert.equal(deletedUrl, '');
  assert.equal(delProposal.uiAction.type, 'calendar_confirm_action');

  const delConfirm = await executeConfirmedCalendarAction(deps, 'u1', 'alex@example.com', {
    action: 'delete_event',
    calendarId: 'primary',
    eventId: 'ev-90m',
  });
  assert.equal(delConfirm.ok, true);
  assert.ok(deletedUrl.includes('/calendars/primary/events/ev-90m?sendUpdates=all'));
});

test('Google Tasks: metadata codec, pagination, RRULE filtering, non-destructive PATCH, recurring completion, and confirmation-gated delete', async () => {
  const encoded = serializeTaskNotesMetadata({
    notes: 'Bring receipts to accounting',
    dueTime: '14:30',
    recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO,FR',
  });
  assert.ok(encoded?.includes('[Soul Schedule]'));
  const parsed = parseTaskNotesMetadata(encoded);
  assert.equal(parsed.cleanNotes, 'Bring receipts to accounting');
  assert.equal(parsed.dueTime, '14:30');
  assert.equal(parsed.recurrenceRule, 'RRULE:FREQ=WEEKLY;BYDAY=MO,FR');
  assert.equal(describeRRuleHuman(parsed.recurrenceRule), 'Every week on Mon, Fri');

  let patchPayload: Record<string, unknown> = {};
  let createdPostBodies: Array<Record<string, unknown>> = [];
  let deletedTask = false;

  const deps = createMockWorkspaceDeps((url, init) => {
    if (url.includes('/users/@me/lists')) {
      return new Response(
        JSON.stringify({ items: [{ id: '@default', title: 'My Tasks' }, { id: 'list-errands', title: 'Errands' }] }),
        { status: 200 }
      );
    }
    if (url.includes('/lists/%40default/tasks?') && !url.includes('pageToken=')) {
      return new Response(
        JSON.stringify({
          nextPageToken: 'pg-2',
          items: [
            {
              id: 't-1',
              title: 'Submit weekly standup',
              status: 'needsAction',
              due: '2026-12-07T00:00:00.000Z', // Monday
              notes: serializeTaskNotesMetadata({
                notes: 'Post summary in Slack',
                dueTime: '09:30',
                recurrenceRule: 'RRULE:FREQ=WEEKLY;BYDAY=MO,FR',
              }),
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/lists/%40default/tasks?') && url.includes('pageToken=pg-2')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 't-2',
              title: 'Pay electric bill',
              status: 'needsAction',
              due: '2026-12-20T00:00:00.000Z',
              notes: 'Autopay check',
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/lists/%40default/tasks/t-1') && (!init?.method || init.method === 'GET')) {
      return new Response(
        JSON.stringify({
          id: 't-1',
          title: 'Submit weekly standup',
          status: 'needsAction',
          due: '2026-12-07T00:00:00.000Z',
          notes: serializeTaskNotesMetadata({
            notes: 'Post summary in Slack',
            dueTime: '09:30',
            recurrenceRule: 'RRULE:FREQ=WEEKLY;BYDAY=MO,FR',
          }),
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/lists/%40default/tasks/t-1') && init?.method === 'PATCH') {
      patchPayload = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: 't-1',
          title: (patchPayload.title as string) || 'Submit weekly standup',
          status: (patchPayload.status as string) || 'needsAction',
          due: (patchPayload.due as string) || '2026-12-07T00:00:00.000Z',
          notes:
            (patchPayload.notes as string) ||
            serializeTaskNotesMetadata({
              notes: 'Post summary in Slack',
              dueTime: '09:30',
              recurrenceRule: 'RRULE:FREQ=WEEKLY;BYDAY=MO,FR',
            }),
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/lists/%40default/tasks') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
      createdPostBodies.push(body);
      return new Response(
        JSON.stringify({
          id: `t-created-${createdPostBodies.length}`,
          status: 'needsAction',
          ...body,
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/lists/%40default/tasks/t-1') && init?.method === 'DELETE') {
      deletedTask = true;
      return new Response(null, { status: 204 });
    }
    return new Response('{}', { status: 404 });
  });

  // 1. Tasklists
  const listsRes = await tasksListTasklists(deps, 'u1');
  assert.equal(listsRes.tasklists.length, 2);

  // 2. Paginated list + RRULE occurrence surfacing on Friday Dec 11, 2026!
  const listFri = await tasksListTasks(deps, 'u1', {
    dueMin: '2026-12-11',
    dueMax: '2026-12-11',
  });
  assert.equal(listFri.toolResult.count, 1);
  assert.equal(listFri.toolResult.tasks[0].id, 't-1');
  assert.equal(listFri.toolResult.tasks[0].matchedOccurrenceDate, '2026-12-11');
  assert.equal(listFri.toolResult.tasks[0].dueTime, '09:30');
  assert.equal(listFri.uiAction.type, 'tasks_checklist_card');

  // 3. Create task with time + recurrence
  const createdRes = await tasksCreateTask(deps, 'u1', {
    title: 'Water studio plants',
    dueDate: '2026-12-12',
    dueTime: '18:00',
    recurrenceRule: 'FREQ=DAILY',
  });
  assert.equal(createdRes.toolResult.task.dueDate, '2026-12-12');
  assert.equal(createdRes.toolResult.task.dueTime, '18:00');
  assert.equal(createdRes.toolResult.task.recurrenceRule, 'RRULE:FREQ=DAILY');

  // 4. Update title only preserves existing notes, dueTime, and RRULE
  const updatedRes = await tasksUpdateTask(deps, 'u1', {
    taskId: 't-1',
    title: 'Submit standup notes',
  });
  assert.equal(patchPayload.title, 'Submit standup notes');
  assert.equal(updatedRes.toolResult.task.dueTime, '09:30');
  assert.equal(updatedRes.toolResult.task.notes, 'Post summary in Slack');

  // 5. Completing recurring task (due Mon Dec 7 -> BYDAY=MO,FR) spawns next occurrence on Fri Dec 11!
  createdPostBodies = [];
  const completeRes = await tasksCompleteTask(deps, 'u1', {
    taskId: 't-1',
    completed: true,
  });
  assert.equal(completeRes.toolResult.status, 'completed');
  assert.equal(completeRes.toolResult.nextOccurrenceTask?.dueDate, '2026-12-11');
  assert.equal(createdPostBodies.length, 1);

  // 6. Delete is confirmation-gated, then executes on confirm
  const delPrompt = await tasksDeleteTask(deps, 'u1', { taskId: 't-1' });
  assert.equal(deletedTask, false);
  assert.equal(delPrompt.uiAction.type, 'tasks_confirm_action');

  const delConfirmed = await executeConfirmedTasksAction(deps, 'u1', {
    action: 'delete_task',
    taskId: 't-1',
    tasklistId: '@default',
  });
  assert.equal(delConfirmed.ok, true);
  assert.equal(deletedTask, true);
});

test('Gemini declaration permission gating and 403 scope upgrade UI action handling', async () => {
  assert.equal(buildCalendarFunctionDeclarations('off').length, 0);
  assert.equal(buildCalendarFunctionDeclarations('read').length, 4);
  assert.equal(buildCalendarFunctionDeclarations('propose_actions').length, 8);

  assert.equal(buildTasksFunctionDeclarations('off').length, 0);
  assert.equal(buildTasksFunctionDeclarations('read').length, 2);
  assert.equal(buildTasksFunctionDeclarations('propose_actions').length, 6);

  const deps403 = createMockWorkspaceDeps(() =>
    new Response(
      JSON.stringify({
        error: {
          message: 'Request had insufficient authentication scopes.',
          errors: [{ reason: 'insufficientPermissions' }],
        },
      }),
      { status: 403 }
    )
  );

  // Read-only permission blocks write tools
  const blockedWrite = await executeCalendarToolCall({
    deps: deps403,
    userId: 'u1',
    userEmail: 'alex@example.com',
    permission: 'read',
    toolName: 'calendar_create_event',
    args: { summary: 'Test', startTime: '2026-12-10T10:00:00' },
  });
  assert.match(String(blockedWrite.responsePayload.error), /Read & Propose/i);

  // 403 insufficient scope yields structured workspace_scope_upgrade action
  const calUpgrade = await executeCalendarToolCall({
    deps: deps403,
    userId: 'u1',
    userEmail: 'alex@example.com',
    permission: 'propose_actions',
    toolName: 'calendar_create_event',
    args: { summary: 'Test', startTime: '2026-12-10T10:00:00' },
  });
  assert.equal(calUpgrade.uiAction?.type, 'workspace_scope_upgrade');
  if (calUpgrade.uiAction?.type === 'workspace_scope_upgrade') {
    assert.equal(calUpgrade.uiAction.service, 'calendar');
    assert.equal(calUpgrade.uiAction.requiredScope, CALENDAR_EVENTS_SCOPE);
  }

  const tasksUpgrade = await executeTasksToolCall({
    deps: deps403,
    userId: 'u1',
    permission: 'propose_actions',
    toolName: 'tasks_list_tasks',
    args: {},
  });
  assert.equal(tasksUpgrade.uiAction?.type, 'workspace_scope_upgrade');
  if (tasksUpgrade.uiAction?.type === 'workspace_scope_upgrade') {
    assert.equal(tasksUpgrade.uiAction.service, 'tasks');
    assert.equal(tasksUpgrade.uiAction.requiredScope, TASKS_SCOPE);
  }
});

test('Soul system prompts include Calendar & Tasks rules, YYYY-MM-DD local date, and stripped task schedule notes', () => {
  const soul = {
    ...buildSoulFromTemplate(SOUL_STARTER_TEMPLATES[0]),
    id: 'soul-test-cal-tasks',
    createdAt: 1000,
    updatedAt: 1000,
  };
  const persona: UserPersona = {
    id: 'p1',
    name: 'Alex',
    pronouns: 'they/them',
    bio: '',
  };
  const settings: AppSettings = {
    model: 'gemini-3-flash-preview',
    visionModel: 'gemini-3-flash-preview',
    ttsModel: 'gemini-2.5-flash-preview-tts',
    embeddingModel: 'gemini-embedding-001',
    thinkingMode: 'MEDIUM',
    webSearchEnabled: false,
    notificationsEnabled: true,
    contextWindowMessages: 20,
    autoConsolidateEvery: 20,
    theme: 'dark',
    displayPreset: 'balanced',
    timeZone: 'America/Los_Angeles',
  };

  const now = new Date('2026-12-10T17:00:00.000Z'); // Thu Dec 10, 2026 9:00 AM PST
  const prompt = buildSoulSystemInstruction({
    soul: {
      ...soul,
      permissions: { ...soul.permissions!, calendar: 'propose_actions', tasks: 'propose_actions' },
    },
    persona,
    settings,
    activeJournals: [],
    relevantMemories: [],
    allMemories: [],
    calendarEvents: [],
    workspaceSnapshot: {
      gmail: { items: [], lastSynced: null },
      calendar: { items: [], lastSynced: null },
      tasks: {
        lastSynced: now.getTime(),
        items: [
          {
            id: 't-note',
            title: 'Renew license',
            status: 'needsAction',
            due: '2026-12-10T00:00:00.000Z',
            notes: serializeTaskNotesMetadata({
              notes: 'Bring passport',
              dueTime: '15:00',
              recurrenceRule: 'RRULE:FREQ=YEARLY',
            }),
            updated: now.toISOString(),
          },
        ],
      },
      drive: { items: [], selectedIds: [], lastSynced: null },
      contacts: { items: [], lastSynced: null },
    },
    timeZone: 'America/Los_Angeles',
    now,
  });

  assert.ok(prompt.includes('Thursday, December 10, 2026 (2026-12-10)'));
  assert.ok(prompt.includes('[CALENDAR & TASKS WORKSPACE RULES]'));
  assert.ok(prompt.includes('time-blocked meetings'));
  assert.ok(prompt.includes('actionable to-dos'));
  assert.ok(prompt.includes('Bring passport'));
  assert.equal(prompt.includes('[Soul Schedule]'), false);

  const live = compileLiveSoulContext({
    soul: { id: soul.id, name: soul.name, permissions: { ...soul.permissions!, calendar: 'propose_actions', tasks: 'propose_actions' } },
    workspace: {
      gmail: { items: [], lastSynced: null },
      calendar: { items: [], lastSynced: null },
      tasks: {
        lastSynced: now.getTime(),
        items: [
          {
            id: 't-note',
            title: 'Renew license',
            status: 'needsAction',
            due: '2026-12-10T00:00:00.000Z',
            notes: serializeTaskNotesMetadata({
              notes: 'Bring passport',
              dueTime: '15:00',
              recurrenceRule: 'RRULE:FREQ=YEARLY',
            }),
            updated: now.toISOString(),
          },
        ],
      },
      drive: { items: [], selectedIds: [], lastSynced: null },
      contacts: { items: [], lastSynced: null },
    },
  });
  assert.ok(live.promptBlock.includes('Bring passport'));
  assert.equal(live.promptBlock.includes('[Soul Schedule]'), false);
  assert.ok(live.promptBlock.includes('calendar_*'));
});

test('Server endpoints: /api/ai/chat runs Calendar + Tasks multi-turn tools and action routes enforce auth & 403 scope upgrade', async () => {
  let turnIndex = 0;

  const mockAiClient = {
    models: {
      generateContentStream: async () => {
        const currentTurn = turnIndex++;
        async function* streamChunks() {
          if (currentTurn === 0) {
            yield {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        functionCall: {
                          id: 'cal-1',
                          name: 'calendar_list_events',
                          args: { startTime: '2026-12-10', endTime: '2026-12-10' },
                        },
                      },
                      {
                        functionCall: {
                          id: 'tsk-1',
                          name: 'tasks_list_tasks',
                          args: { dueMin: '2026-12-10', dueMax: '2026-12-10' },
                        },
                      },
                    ],
                  },
                },
              ],
            };
          } else {
            yield {
              text: 'You have Morning Standup at 8:30 AM and 1 open task today.',
              candidates: [{ finishReason: 'STOP' }],
            };
          }
        }
        return streamChunks();
      },
      generateContent: async () => ({
        text: 'ok',
        candidates: [{ finishReason: 'STOP' }],
      }),
    },
  } as unknown as NonNullable<Parameters<typeof createSoulEngineApp>[0]>['aiClient'];

  const app = createSoulEngineApp({
    verifyJwt: async (jwt: string) =>
      jwt === 'valid-jwt' ? { userId: 'u-srv-2', email: 'alex@example.com' } : null,
    verifySoulOwnership: async () => true,
    aiClient: mockAiClient,
    calendarToolExecutor: async ({ toolName, timeZone }) => {
      assert.equal(toolName, 'calendar_list_events');
      assert.equal(timeZone, 'America/Los_Angeles');
      return {
        responsePayload: { count: 1 },
        uiAction: {
          type: 'calendar_events_card',
          mode: 'list',
          title: 'Google Calendar Schedule',
          timeZone: 'America/Los_Angeles',
          events: [
            {
              id: 'ev-1',
              calendarId: 'primary',
              title: 'Morning Standup',
              start: '2026-12-10T08:30:00-08:00',
              end: '2026-12-10T09:00:00-08:00',
              isAllDay: false,
              timeZone: 'America/Los_Angeles',
              formattedDate: 'Thu, Dec 10',
              formattedTimeRange: '8:30 AM – 9:00 AM',
              status: 'confirmed',
              attendees: [],
            },
          ],
        },
      };
    },
    tasksToolExecutor: async ({ toolName }) => {
      assert.equal(toolName, 'tasks_list_tasks');
      return {
        responsePayload: { count: 1 },
        uiAction: {
          type: 'tasks_checklist_card',
          mode: 'list',
          title: 'Open Google Tasks',
          tasklistId: '@default',
          tasks: [
            {
              id: 't-1',
              tasklistId: '@default',
              title: 'Send invoice',
              status: 'needsAction',
              dueDate: '2026-12-10',
            },
          ],
        },
      };
    },
    confirmedCalendarActionExecutor: async (_userId, _email, payload) => {
      if (payload.action === 'delete_event') {
        throw new CalendarInsufficientScopeError('Need calendar.events scope.');
      }
      return { ok: true, message: 'RSVP updated to accepted' };
    },
    confirmedTasksActionExecutor: async (_userId, payload) => {
      if (payload.action === 'delete_task') {
        throw new TasksInsufficientScopeError('Need tasks scope.');
      }
      return { ok: true, message: 'Completed "Send invoice"' };
    },
  });

  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    // 1. /api/ai/chat streams tool statuses + both Calendar and Tasks UI cards
    const chatResp = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-jwt',
      },
      body: JSON.stringify({
        model: 'gemini-3-flash-preview',
        thinkingMode: 'MEDIUM',
        systemInstruction: 'You are Aria.',
        contents: [{ role: 'user', parts: [{ text: 'What do I have going on today?' }] }],
        calendarPermission: 'propose_actions',
        tasksPermission: 'propose_actions',
        timeZone: 'America/Los_Angeles',
        stream: true,
      }),
    });
    assert.equal(chatResp.status, 200);
    const sseRaw = await chatResp.text();
    const events = sseRaw
      .split(/\r?\n\r?\n/)
      .filter((b) => b.startsWith('data: '))
      .map((b) => JSON.parse(b.slice(6)) as Record<string, unknown>);

    assert.ok(events.some((e) => e.toolStatus === 'Reading Google Calendar schedule…'));
    assert.ok(events.some((e) => e.toolStatus === 'Loading Google Tasks…'));
    const doneEvent = events.find((e) => e.done === true);
    assert.ok(doneEvent);
    const uiActions = doneEvent.uiActions as Array<{ type: string }>;
    assert.deepEqual(
      uiActions.map((a) => a.type),
      ['calendar_events_card', 'tasks_checklist_card']
    );

    // 2. Unauthenticated calendar & tasks actions rejected
    assert.equal(
      (
        await fetch(`${baseUrl}/api/google/workspace/calendar/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rsvp_event', eventId: 'e1' }),
        })
      ).status,
      401
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/google/workspace/tasks/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'toggle_task', taskId: 't1', completed: true }),
        })
      ).status,
      401
    );

    // 3. Valid RSVP & task toggle succeed
    const rsvpOk = await fetch(`${baseUrl}/api/google/workspace/calendar/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-jwt',
      },
      body: JSON.stringify({ action: 'rsvp_event', eventId: 'e1', responseStatus: 'accepted' }),
    });
    assert.equal(rsvpOk.status, 200);

    const taskOk = await fetch(`${baseUrl}/api/google/workspace/tasks/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-jwt',
      },
      body: JSON.stringify({ action: 'toggle_task', taskId: 't1', completed: true }),
    });
    assert.equal(taskOk.status, 200);

    // 4. 403 Insufficient scope returns structured needsScopeUpgrade JSON
    const cal403 = await fetch(`${baseUrl}/api/google/workspace/calendar/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-jwt',
      },
      body: JSON.stringify({ action: 'delete_event', eventId: 'e1' }),
    });
    assert.equal(cal403.status, 403);
    const cal403Body = (await cal403.json()) as {
      code?: string;
      service?: string;
      needsScopeUpgrade?: boolean;
      requiredScope?: string;
    };
    assert.equal(cal403Body.code, 'insufficient_calendar_scope');
    assert.equal(cal403Body.service, 'calendar');
    assert.equal(cal403Body.needsScopeUpgrade, true);
    assert.equal(cal403Body.requiredScope, CALENDAR_EVENTS_SCOPE);

    const tasks403 = await fetch(`${baseUrl}/api/google/workspace/tasks/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-jwt',
      },
      body: JSON.stringify({ action: 'delete_task', taskId: 't1' }),
    });
    assert.equal(tasks403.status, 403);
    const tasks403Body = (await tasks403.json()) as {
      code?: string;
      service?: string;
      needsScopeUpgrade?: boolean;
      requiredScope?: string;
    };
    assert.equal(tasks403Body.code, 'insufficient_tasks_scope');
    assert.equal(tasks403Body.service, 'tasks');
    assert.equal(tasks403Body.needsScopeUpgrade, true);
    assert.equal(tasks403Body.requiredScope, TASKS_SCOPE);
  } finally {
    await close();
  }
});
