import { Type, type FunctionDeclaration } from '@google/genai';
import type { WorkspaceServerDeps } from './googleWorkspaceServer.ts';
import type { ServicePermissionLevel } from '../types/soul.ts';
import type { GmailUiAction } from './gmailWorkspaceTools.ts';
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
  type CalendarUiAction,
} from './calendarWorkspaceTools.ts';
import {
  TASKS_SCOPE,
  TasksInsufficientScopeError,
  tasksCompleteTask,
  tasksCreateTask,
  tasksDeleteTask,
  tasksListTasklists,
  tasksListTasks,
  tasksUpdateTask,
  type TasksUiAction,
} from './tasksWorkspaceTools.ts';

export type WorkspaceUiAction = GmailUiAction | CalendarUiAction | TasksUiAction;

const READ_CALENDAR_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'calendar_list_calendars',
    description:
      'List all Google Calendars on the user account including id, summary, timeZone, primary status, and accessRole.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'calendar_list_events',
    description:
      'Retrieve chronological Google Calendar events within a local date/time window (always expands recurring instances with singleEvents=true and orderBy=startTime). Pass YYYY-MM-DD for full local-day bounds or ISO timestamps with timezone offset.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        calendarId: {
          type: Type.STRING,
          description: 'Calendar ID (defaults to "primary").',
        },
        startTime: {
          type: Type.STRING,
          description:
            'Start of query window (YYYY-MM-DD or ISO-8601 datetime). Single-day YYYY-MM-DD automatically spans 00:00:00 to 23:59:59 in the user local timezone.',
        },
        endTime: {
          type: Type.STRING,
          description:
            'End of query window (YYYY-MM-DD or ISO-8601 datetime). Defaults to end of startTime day when startTime is date-only.',
        },
        query: {
          type: Type.STRING,
          description: 'Optional free-text search filter across event summary, description, and location.',
        },
        maxResults: {
          type: Type.INTEGER,
          description: 'Maximum events to return (1-100, default 25).',
        },
      },
    },
  },
  {
    name: 'calendar_get_event',
    description:
      'Fetch full details for a specific calendar event including attendees and RSVP statuses, location, description, recurrence rules, and Google Meet hangoutLink.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        calendarId: {
          type: Type.STRING,
          description: 'Calendar ID (defaults to "primary").',
        },
        eventId: {
          type: Type.STRING,
          description: 'The Google Calendar event ID.',
        },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'calendar_find_free_slots',
    description:
      'Query Google Calendar Free/Busy across one or more calendars/attendees and return contiguous available time windows of at least durationMinutes within local working hours.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startTime: {
          type: Type.STRING,
          description: 'Start of availability search window (YYYY-MM-DD or ISO-8601).',
        },
        endTime: {
          type: Type.STRING,
          description: 'End of availability search window (YYYY-MM-DD or ISO-8601).',
        },
        durationMinutes: {
          type: Type.INTEGER,
          description: 'Minimum required slot length in minutes (default 30).',
        },
        attendeeEmails: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Calendar IDs or attendee email addresses to check (default ["primary"]).',
        },
        workHoursStart: {
          type: Type.STRING,
          description: 'Daily start bound in HH:MM 24h local time (default "08:00").',
        },
        workHoursEnd: {
          type: Type.STRING,
          description: 'Daily end bound in HH:MM 24h local time (default "20:00").',
        },
        timeZone: {
          type: Type.STRING,
          description: 'IANA timezone identifier (defaults to user primary/local timezone).',
        },
      },
    },
  },
];

const PROPOSE_CALENDAR_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'calendar_create_event',
    description:
      'Create a Google Calendar event (timed, all-day/multi-day, recurring RRULE, optional Google Meet video link, and attendees with notifications). Solo events are scheduled immediately; events inviting external guests render an interactive confirmation card first.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING, description: 'Event title.' },
        startTime: {
          type: Type.STRING,
          description: 'Start date (YYYY-MM-DD for all-day) or ISO-8601 datetime.',
        },
        endTime: {
          type: Type.STRING,
          description: 'End date or ISO-8601 datetime. Defaults to +1 hour (or +1 day for all-day).',
        },
        timeZone: { type: Type.STRING, description: 'IANA timezone (defaults to user local timezone).' },
        calendarId: { type: Type.STRING, description: 'Target calendar ID (default "primary").' },
        description: { type: Type.STRING, description: 'Optional event notes or agenda.' },
        location: { type: Type.STRING, description: 'Optional address or room.' },
        attendees: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional attendee email addresses.',
        },
        isAllDay: {
          type: Type.BOOLEAN,
          description: 'Set true for all-day or multi-day date events.',
        },
        addGoogleMeet: {
          type: Type.BOOLEAN,
          description: 'Set true to attach a Google Meet video conferencing link.',
        },
        recurrenceRules: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional RFC 5545 recurrence rules (e.g. ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE"]).',
        },
        colorId: { type: Type.STRING, description: 'Optional Google Calendar colorId ("1"-"11").' },
      },
      required: ['summary', 'startTime'],
    },
  },
  {
    name: 'calendar_update_event',
    description:
      'Update or reschedule an existing Google Calendar event. Automatically preserves the original event duration when startTime changes without endTime.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        eventId: { type: Type.STRING, description: 'Google Calendar event ID to update.' },
        calendarId: { type: Type.STRING, description: 'Calendar ID (default "primary").' },
        summary: { type: Type.STRING, description: 'New title.' },
        startTime: { type: Type.STRING, description: 'New start time or YYYY-MM-DD.' },
        endTime: { type: Type.STRING, description: 'New end time or YYYY-MM-DD (optional; preserves duration if omitted).' },
        timeZone: { type: Type.STRING, description: 'IANA timezone.' },
        description: { type: Type.STRING },
        location: { type: Type.STRING },
        addAttendees: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Attendee emails to add without dropping existing guests.',
        },
        removeAttendeeEmails: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Attendee emails to remove.',
        },
        addGoogleMeet: { type: Type.BOOLEAN, description: 'Attach a Google Meet link if missing.' },
        colorId: { type: Type.STRING },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'calendar_respond_to_event',
    description:
      'Respond (RSVP) to a calendar invitation on behalf of the user (accepted, tentative, or declined) with an optional note.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        eventId: { type: Type.STRING, description: 'Event ID to RSVP to.' },
        responseStatus: {
          type: Type.STRING,
          enum: ['accepted', 'tentative', 'declined'],
          description: 'RSVP response status.',
        },
        comment: { type: Type.STRING, description: 'Optional response comment.' },
        calendarId: { type: Type.STRING, description: 'Calendar ID (default "primary").' },
      },
      required: ['eventId', 'responseStatus'],
    },
  },
  {
    name: 'calendar_delete_event',
    description:
      'Request user confirmation in chat to delete or cancel a Google Calendar event (notifies invited guests when attendees exist).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        eventId: { type: Type.STRING, description: 'Google Calendar event ID to delete.' },
        calendarId: { type: Type.STRING, description: 'Calendar ID (default "primary").' },
      },
      required: ['eventId'],
    },
  },
];

const READ_TASKS_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'tasks_list_tasklists',
    description: 'List all Google Tasks lists on the user account (id and title).',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'tasks_list_tasks',
    description:
      'Fetch tasks from Google Tasks with pagination, returning id, title, notes, status, due date, dueTime, and RRULE recurrence metadata. Also renders an interactive checklist card in chat.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        tasklistId: {
          type: Type.STRING,
          description: 'Google Task list ID (default "@default").',
        },
        includeCompleted: {
          type: Type.BOOLEAN,
          description: 'Whether to include completed tasks (default false).',
        },
        dueMin: {
          type: Type.STRING,
          description: 'Optional inclusive minimum due date (YYYY-MM-DD). Recurring tasks matching this window also appear.',
        },
        dueMax: {
          type: Type.STRING,
          description: 'Optional inclusive maximum due date (YYYY-MM-DD).',
        },
        maxResults: {
          type: Type.INTEGER,
          description: 'Maximum tasks to return (1-300, default 100).',
        },
      },
    },
  },
];

const PROPOSE_TASKS_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'tasks_create_task',
    description:
      'Create a new Google Task with optional notes, YYYY-MM-DD dueDate, optional HH:MM scheduled dueTime, and optional RFC 5545 RRULE recurrence.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Task title.' },
        notes: { type: Type.STRING, description: 'Optional detailed notes.' },
        dueDate: { type: Type.STRING, description: 'Optional due date in YYYY-MM-DD.' },
        dueTime: { type: Type.STRING, description: 'Optional scheduled local time (HH:MM 24h).' },
        recurrenceRule: {
          type: Type.STRING,
          description: 'Optional RFC 5545 recurrence string (e.g. "RRULE:FREQ=WEEKLY;BYDAY=MO,FR").',
        },
        tasklistId: { type: Type.STRING, description: 'Target list ID (default "@default").' },
      },
      required: ['title'],
    },
  },
  {
    name: 'tasks_update_task',
    description:
      'Update specific fields of an existing Google Task without wiping existing notes, due dates, or recurrence metadata.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskId: { type: Type.STRING, description: 'Google Task ID to update.' },
        title: { type: Type.STRING },
        notes: { type: Type.STRING },
        dueDate: { type: Type.STRING, description: 'Updated due date (YYYY-MM-DD), or empty string to clear.' },
        dueTime: { type: Type.STRING, description: 'Updated scheduled time (HH:MM), or empty string to clear.' },
        recurrenceRule: { type: Type.STRING, description: 'Updated RRULE, or empty string to clear.' },
        status: { type: Type.STRING, enum: ['needsAction', 'completed'] },
        tasklistId: { type: Type.STRING, description: 'Task list ID (default "@default").' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'tasks_complete_task',
    description:
      'Mark a Google Task as completed (completed=true) or reopen it (completed=false). Completing a recurring task automatically creates the next scheduled occurrence.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskId: { type: Type.STRING, description: 'Google Task ID.' },
        completed: { type: Type.BOOLEAN, description: 'True to complete, false to reopen (default true).' },
        tasklistId: { type: Type.STRING, description: 'Task list ID (default "@default").' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'tasks_delete_task',
    description:
      'Request user confirmation in chat before deleting a Google Task permanently.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskId: { type: Type.STRING, description: 'Google Task ID to delete.' },
        tasklistId: { type: Type.STRING, description: 'Task list ID (default "@default").' },
      },
      required: ['taskId'],
    },
  },
];

const READ_CALENDAR_NAMES = new Set(READ_CALENDAR_DECLARATIONS.map((d) => d.name!));
const ALL_CALENDAR_NAMES = new Set([
  ...READ_CALENDAR_NAMES,
  ...PROPOSE_CALENDAR_DECLARATIONS.map((d) => d.name!),
]);

const READ_TASKS_NAMES = new Set(READ_TASKS_DECLARATIONS.map((d) => d.name!));
const ALL_TASKS_NAMES = new Set([
  ...READ_TASKS_NAMES,
  ...PROPOSE_TASKS_DECLARATIONS.map((d) => d.name!),
]);

export function buildCalendarFunctionDeclarations(
  permission: ServicePermissionLevel
): FunctionDeclaration[] {
  if (permission === 'read') return READ_CALENDAR_DECLARATIONS;
  if (permission === 'propose_actions') {
    return [...READ_CALENDAR_DECLARATIONS, ...PROPOSE_CALENDAR_DECLARATIONS];
  }
  return [];
}

export function buildTasksFunctionDeclarations(
  permission: ServicePermissionLevel
): FunctionDeclaration[] {
  if (permission === 'read') return READ_TASKS_DECLARATIONS;
  if (permission === 'propose_actions') {
    return [...READ_TASKS_DECLARATIONS, ...PROPOSE_TASKS_DECLARATIONS];
  }
  return [];
}

export function isCalendarToolName(name: string): boolean {
  return ALL_CALENDAR_NAMES.has(name);
}

export function isTasksToolName(name: string): boolean {
  return ALL_TASKS_NAMES.has(name);
}

export function getCalendarToolStatusLabel(name: string): string {
  switch (name) {
    case 'calendar_list_calendars':
      return 'Checking your calendars…';
    case 'calendar_list_events':
      return 'Reading Google Calendar schedule…';
    case 'calendar_get_event':
      return 'Loading event details…';
    case 'calendar_find_free_slots':
      return 'Checking availability across calendars…';
    case 'calendar_create_event':
      return 'Scheduling calendar event…';
    case 'calendar_update_event':
      return 'Updating calendar event…';
    case 'calendar_respond_to_event':
      return 'Updating event RSVP…';
    case 'calendar_delete_event':
      return 'Preparing event deletion confirmation…';
    default:
      return 'Working with Google Calendar…';
  }
}

export function getTasksToolStatusLabel(name: string): string {
  switch (name) {
    case 'tasks_list_tasklists':
      return 'Checking Google Task lists…';
    case 'tasks_list_tasks':
      return 'Loading Google Tasks…';
    case 'tasks_create_task':
      return 'Adding Google Task…';
    case 'tasks_update_task':
      return 'Updating Google Task…';
    case 'tasks_complete_task':
      return 'Updating task completion…';
    case 'tasks_delete_task':
      return 'Preparing task deletion confirmation…';
    default:
      return 'Working with Google Tasks…';
  }
}

export async function executeCalendarToolCall(params: {
  deps: WorkspaceServerDeps;
  userId: string;
  userEmail: string;
  permission: ServicePermissionLevel;
  timeZone?: string;
  toolName: string;
  args: Record<string, unknown>;
}): Promise<{
  responsePayload: Record<string, unknown>;
  uiAction?: CalendarUiAction;
}> {
  const { deps, userId, userEmail, permission, timeZone, toolName, args } = params;

  if (permission === 'off') {
    return { responsePayload: { error: 'Google Calendar permission is disabled for this Soul.' } };
  }
  if (permission === 'read' && !READ_CALENDAR_NAMES.has(toolName)) {
    return {
      responsePayload: {
        error: `Tool "${toolName}" requires "Read & Propose" Google Calendar permission for this Soul.`,
      },
    };
  }

  try {
    switch (toolName) {
      case 'calendar_list_calendars':
        return { responsePayload: await calendarListCalendars(deps, userId) };

      case 'calendar_list_events': {
        const res = await calendarListEvents(deps, userId, userEmail, {
          calendarId: typeof args.calendarId === 'string' ? args.calendarId : undefined,
          startTime: typeof args.startTime === 'string' ? args.startTime : undefined,
          endTime: typeof args.endTime === 'string' ? args.endTime : undefined,
          query: typeof args.query === 'string' ? args.query : undefined,
          maxResults: typeof args.maxResults === 'number' ? args.maxResults : undefined,
          timeZone,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'calendar_get_event': {
        const res = await calendarGetEvent(deps, userId, userEmail, {
          calendarId: typeof args.calendarId === 'string' ? args.calendarId : undefined,
          eventId: String(args.eventId || ''),
          timeZone,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'calendar_find_free_slots':
        return {
          responsePayload: await calendarFindFreeSlots(deps, userId, {
            startTime: typeof args.startTime === 'string' ? args.startTime : undefined,
            endTime: typeof args.endTime === 'string' ? args.endTime : undefined,
            durationMinutes:
              typeof args.durationMinutes === 'number' ? args.durationMinutes : undefined,
            attendeeEmails: Array.isArray(args.attendeeEmails)
              ? args.attendeeEmails.map((x) => String(x))
              : undefined,
            workHoursStart:
              typeof args.workHoursStart === 'string' ? args.workHoursStart : undefined,
            workHoursEnd: typeof args.workHoursEnd === 'string' ? args.workHoursEnd : undefined,
            timeZone: typeof args.timeZone === 'string' ? args.timeZone : timeZone,
          }),
        };

      case 'calendar_create_event': {
        const res = await calendarCreateEvent(deps, userId, userEmail, {
          summary: String(args.summary || ''),
          startTime: String(args.startTime || ''),
          endTime: typeof args.endTime === 'string' ? args.endTime : undefined,
          timeZone: typeof args.timeZone === 'string' ? args.timeZone : timeZone,
          calendarId: typeof args.calendarId === 'string' ? args.calendarId : undefined,
          description: typeof args.description === 'string' ? args.description : undefined,
          location: typeof args.location === 'string' ? args.location : undefined,
          attendees: Array.isArray(args.attendees)
            ? args.attendees.map((x) => String(x))
            : undefined,
          isAllDay: typeof args.isAllDay === 'boolean' ? args.isAllDay : undefined,
          addGoogleMeet:
            typeof args.addGoogleMeet === 'boolean' ? args.addGoogleMeet : undefined,
          recurrenceRules: Array.isArray(args.recurrenceRules)
            ? args.recurrenceRules.map((x) => String(x))
            : undefined,
          colorId: typeof args.colorId === 'string' ? args.colorId : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'calendar_update_event': {
        const res = await calendarUpdateEvent(deps, userId, userEmail, {
          eventId: String(args.eventId || ''),
          calendarId: typeof args.calendarId === 'string' ? args.calendarId : undefined,
          summary: typeof args.summary === 'string' ? args.summary : undefined,
          startTime: typeof args.startTime === 'string' ? args.startTime : undefined,
          endTime: typeof args.endTime === 'string' ? args.endTime : undefined,
          timeZone: typeof args.timeZone === 'string' ? args.timeZone : timeZone,
          description: typeof args.description === 'string' ? args.description : undefined,
          location: typeof args.location === 'string' ? args.location : undefined,
          addAttendees: Array.isArray(args.addAttendees)
            ? args.addAttendees.map((x) => String(x))
            : undefined,
          removeAttendeeEmails: Array.isArray(args.removeAttendeeEmails)
            ? args.removeAttendeeEmails.map((x) => String(x))
            : undefined,
          addGoogleMeet:
            typeof args.addGoogleMeet === 'boolean' ? args.addGoogleMeet : undefined,
          colorId: typeof args.colorId === 'string' ? args.colorId : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'calendar_respond_to_event': {
        const res = await calendarRespondToEvent(deps, userId, userEmail, {
          eventId: String(args.eventId || ''),
          responseStatus: String(args.responseStatus || 'accepted') as
            | 'accepted'
            | 'tentative'
            | 'declined',
          comment: typeof args.comment === 'string' ? args.comment : undefined,
          calendarId: typeof args.calendarId === 'string' ? args.calendarId : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'calendar_delete_event': {
        const res = await calendarDeleteEvent(deps, userId, userEmail, {
          eventId: String(args.eventId || ''),
          calendarId: typeof args.calendarId === 'string' ? args.calendarId : undefined,
          timeZone,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      default:
        return { responsePayload: { error: `Unknown Calendar tool "${toolName}".` } };
    }
  } catch (err) {
    if (err instanceof CalendarInsufficientScopeError) {
      return {
        responsePayload: {
          error: 'INSUFFICIENT_CALENDAR_SCOPE',
          requiredScope: err.requiredScope || CALENDAR_EVENTS_SCOPE,
          message: err.message,
        },
        uiAction: {
          type: 'workspace_scope_upgrade',
          service: 'calendar',
          requiredScope: err.requiredScope || CALENDAR_EVENTS_SCOPE,
          message: err.message,
        },
      };
    }
    return {
      responsePayload: {
        error: err instanceof Error ? err.message : 'Google Calendar tool execution failed.',
      },
    };
  }
}

export async function executeTasksToolCall(params: {
  deps: WorkspaceServerDeps;
  userId: string;
  permission: ServicePermissionLevel;
  toolName: string;
  args: Record<string, unknown>;
}): Promise<{
  responsePayload: Record<string, unknown>;
  uiAction?: TasksUiAction;
}> {
  const { deps, userId, permission, toolName, args } = params;

  if (permission === 'off') {
    return { responsePayload: { error: 'Google Tasks permission is disabled for this Soul.' } };
  }
  if (permission === 'read' && !READ_TASKS_NAMES.has(toolName)) {
    return {
      responsePayload: {
        error: `Tool "${toolName}" requires "Read & Propose" Google Tasks permission for this Soul.`,
      },
    };
  }

  try {
    switch (toolName) {
      case 'tasks_list_tasklists':
        return { responsePayload: await tasksListTasklists(deps, userId) };

      case 'tasks_list_tasks': {
        const res = await tasksListTasks(deps, userId, {
          tasklistId: typeof args.tasklistId === 'string' ? args.tasklistId : undefined,
          includeCompleted:
            typeof args.includeCompleted === 'boolean' ? args.includeCompleted : undefined,
          dueMin: typeof args.dueMin === 'string' ? args.dueMin : undefined,
          dueMax: typeof args.dueMax === 'string' ? args.dueMax : undefined,
          maxResults: typeof args.maxResults === 'number' ? args.maxResults : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'tasks_create_task': {
        const res = await tasksCreateTask(deps, userId, {
          title: String(args.title || ''),
          notes: typeof args.notes === 'string' ? args.notes : undefined,
          dueDate: typeof args.dueDate === 'string' ? args.dueDate : undefined,
          dueTime: typeof args.dueTime === 'string' ? args.dueTime : undefined,
          recurrenceRule:
            typeof args.recurrenceRule === 'string' ? args.recurrenceRule : undefined,
          tasklistId: typeof args.tasklistId === 'string' ? args.tasklistId : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'tasks_update_task': {
        const res = await tasksUpdateTask(deps, userId, {
          taskId: String(args.taskId || ''),
          title: typeof args.title === 'string' ? args.title : undefined,
          notes: typeof args.notes === 'string' ? args.notes : undefined,
          dueDate: typeof args.dueDate === 'string' ? args.dueDate : undefined,
          dueTime: typeof args.dueTime === 'string' ? args.dueTime : undefined,
          recurrenceRule:
            typeof args.recurrenceRule === 'string' ? args.recurrenceRule : undefined,
          status:
            args.status === 'completed' || args.status === 'needsAction'
              ? args.status
              : undefined,
          tasklistId: typeof args.tasklistId === 'string' ? args.tasklistId : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'tasks_complete_task': {
        const res = await tasksCompleteTask(deps, userId, {
          taskId: String(args.taskId || ''),
          completed: typeof args.completed === 'boolean' ? args.completed : true,
          tasklistId: typeof args.tasklistId === 'string' ? args.tasklistId : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      case 'tasks_delete_task': {
        const res = await tasksDeleteTask(deps, userId, {
          taskId: String(args.taskId || ''),
          tasklistId: typeof args.tasklistId === 'string' ? args.tasklistId : undefined,
        });
        return { responsePayload: res.toolResult, uiAction: res.uiAction };
      }

      default:
        return { responsePayload: { error: `Unknown Google Tasks tool "${toolName}".` } };
    }
  } catch (err) {
    if (err instanceof TasksInsufficientScopeError) {
      return {
        responsePayload: {
          error: 'INSUFFICIENT_TASKS_SCOPE',
          requiredScope: err.requiredScope || TASKS_SCOPE,
          message: err.message,
        },
        uiAction: {
          type: 'workspace_scope_upgrade',
          service: 'tasks',
          requiredScope: err.requiredScope || TASKS_SCOPE,
          message: err.message,
        },
      };
    }
    return {
      responsePayload: {
        error: err instanceof Error ? err.message : 'Google Tasks tool execution failed.',
      },
    };
  }
}
