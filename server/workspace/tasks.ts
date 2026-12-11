import {
  createWorkspaceServerDeps,
  getOrRefreshWorkspaceTokenForUser,
} from '../../src/utils/googleWorkspaceServer.ts';

const TASKS_API_BASE = 'https://tasks.googleapis.com/tasks/v1';

export interface TaskCardItem {
  id: string;
  tasklistId: string;
  title: string;
  notes?: string;
  status: 'needsAction' | 'completed';
  due?: string;
  dueTime?: string;
  recurrenceRule?: string;
  completed?: string;
}

export interface TaskCardPayload {
  actionType: 'task_checklist_card';
  operation: 'listed' | 'created' | 'updated' | 'completed';
  tasklistId: string;
  tasks: TaskCardItem[];
}

interface GoogleTaskRaw {
  id: string;
  title?: string;
  notes?: string;
  status?: 'needsAction' | 'completed';
  due?: string;
  completed?: string;
  parent?: string;
  updated?: string;
}

async function getValidTasksAccessToken(userId: string): Promise<string> {
  const { deps, configError } = createWorkspaceServerDeps();
  if (!deps) {
    throw new Error(configError || 'Server Workspace OAuth configuration incomplete.');
  }
  const result = await getOrRefreshWorkspaceTokenForUser(deps, { userId });
  if (result.status !== 200 || typeof result.body?.access_token !== 'string' || !result.body.access_token) {
    throw new Error(
      (result.body as { error?: string } | undefined)?.error ||
        'Google Workspace is not connected or token refresh failed.'
    );
  }
  return result.body.access_token;
}

async function tasksFetch<T>(
  userId: string,
  path: string,
  init?: RequestInit
): Promise<T> {
  const accessToken = await getValidTasksAccessToken(userId);
  const res = await fetch(`${TASKS_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  if (res.status === 204) {
    return {} as T;
  }

  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (!res.ok) {
    const errMsg =
      (data as { error?: { message?: string } })?.error?.message ||
      `Google Tasks API error (${res.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}

function parseTaskMetadata(notes?: string): {
  cleanNotes: string;
  recurrenceRule?: string;
  dueTime?: string;
} {
  if (!notes) return { cleanNotes: '' };
  let recurrenceRule: string | undefined;
  let dueTime: string | undefined;
  const lines = notes.split('\n');
  const kept: string[] = [];

  for (const line of lines) {
    const rruleMatch = line.match(/^\[RRULE:([^\]]+)\]$/i);
    const timeMatch = line.match(/^\[TIME:([^\]]+)\]$/i);
    if (rruleMatch) {
      recurrenceRule = rruleMatch[1].trim();
    } else if (timeMatch) {
      dueTime = timeMatch[1].trim();
    } else {
      kept.push(line);
    }
  }

  return {
    cleanNotes: kept.join('\n').trim(),
    recurrenceRule,
    dueTime,
  };
}

function buildTaskNotes(
  notes: string | undefined,
  dueTime?: string,
  recurrenceRule?: string
): string | undefined {
  const parts: string[] = [];
  if (notes?.trim()) parts.push(notes.trim());
  if (dueTime?.trim()) parts.push(`[TIME:${dueTime.trim()}]`);
  if (recurrenceRule?.trim()) parts.push(`[RRULE:${recurrenceRule.trim()}]`);
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function toRfc3339Due(dueDate?: string): string | undefined {
  if (!dueDate?.trim()) return undefined;
  const trimmed = dueDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00.000Z`;
  }
  return trimmed;
}

function formatTask(raw: GoogleTaskRaw, tasklistId: string): TaskCardItem {
  const { cleanNotes, recurrenceRule, dueTime } = parseTaskMetadata(raw.notes);
  return {
    id: raw.id,
    tasklistId,
    title: raw.title || '(Untitled Task)',
    ...(cleanNotes ? { notes: cleanNotes } : {}),
    status: raw.status === 'completed' ? 'completed' : 'needsAction',
    ...(raw.due ? { due: raw.due } : {}),
    ...(dueTime ? { dueTime } : {}),
    ...(recurrenceRule ? { recurrenceRule } : {}),
    ...(raw.completed ? { completed: raw.completed } : {}),
  };
}

export async function tasksListTasklists(userId: string) {
  const data = await tasksFetch<{
    items?: Array<{ id: string; title?: string; updated?: string }>;
  }>(userId, '/users/@me/lists');

  return {
    tasklists: (data.items || []).map((l) => ({
      id: l.id,
      title: l.title || l.id,
    })),
  };
}

export async function tasksListTasks(
  userId: string,
  params: {
    tasklistId?: string;
    includeCompleted?: boolean;
    dueMin?: string;
    dueMax?: string;
    maxResults?: number;
  }
) {
  const tasklistId = params.tasklistId?.trim() || '@default';
  const includeCompleted = Boolean(params.includeCompleted);
  const maxResults = Math.min(Math.max(Number(params.maxResults) || 100, 1), 100);

  const allItems: GoogleTaskRaw[] = [];
  let pageToken: string | undefined;

  do {
    const qs = new URLSearchParams({
      maxResults: String(maxResults),
      showCompleted: String(includeCompleted),
      showHidden: String(includeCompleted),
    });
    if (params.dueMin?.trim()) {
      qs.set('dueMin', toRfc3339Due(params.dueMin) || params.dueMin.trim());
    }
    if (params.dueMax?.trim()) {
      qs.set('dueMax', toRfc3339Due(params.dueMax) || params.dueMax.trim());
    }
    if (pageToken) qs.set('pageToken', pageToken);

    const page = await tasksFetch<{
      items?: GoogleTaskRaw[];
      nextPageToken?: string;
    }>(userId, `/lists/${encodeURIComponent(tasklistId)}/tasks?${qs.toString()}`);

    if (Array.isArray(page.items)) {
      allItems.push(...page.items);
    }
    pageToken = page.nextPageToken;
  } while (pageToken && allItems.length < maxResults);

  const tasks = allItems.slice(0, maxResults).map((t) => formatTask(t, tasklistId));
  return {
    tasklistId,
    tasks,
    cards: [
      {
        actionType: 'task_checklist_card' as const,
        operation: 'listed' as const,
        tasklistId,
        tasks,
      },
    ],
  };
}

export async function tasksCreateTask(
  userId: string,
  params: {
    title: string;
    notes?: string;
    dueDate?: string;
    dueTime?: string;
    recurrenceRule?: string;
    tasklistId?: string;
  }
) {
  const tasklistId = params.tasklistId?.trim() || '@default';
  const body: Record<string, unknown> = {
    title: params.title,
  };
  const combinedNotes = buildTaskNotes(
    params.notes,
    params.dueTime,
    params.recurrenceRule
  );
  if (combinedNotes) body.notes = combinedNotes;
  const due = toRfc3339Due(params.dueDate);
  if (due) body.due = due;

  const created = await tasksFetch<GoogleTaskRaw>(
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    }
  );

  const formatted = formatTask(created, tasklistId);
  return {
    task: formatted,
    cards: [
      {
        actionType: 'task_checklist_card' as const,
        operation: 'created' as const,
        tasklistId,
        tasks: [formatted],
      },
    ],
  };
}

export async function tasksUpdateTask(
  userId: string,
  params: {
    taskId: string;
    title?: string;
    notes?: string;
    dueDate?: string;
    dueTime?: string;
    status?: 'needsAction' | 'completed';
    tasklistId?: string;
  }
) {
  const tasklistId = params.tasklistId?.trim() || '@default';
  const patch: Record<string, unknown> = {};

  if (params.title !== undefined) patch.title = params.title;
  if (params.dueDate !== undefined) {
    patch.due = toRfc3339Due(params.dueDate);
  }
  if (params.status !== undefined) {
    patch.status = params.status;
    if (params.status === 'needsAction') {
      patch.completed = null;
    }
  }

  if (params.notes !== undefined || params.dueTime !== undefined) {
    const existing = await tasksFetch<GoogleTaskRaw>(
      userId,
      `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(params.taskId)}`
    );
    const parsed = parseTaskMetadata(existing.notes);
    patch.notes =
      buildTaskNotes(
        params.notes !== undefined ? params.notes : parsed.cleanNotes,
        params.dueTime !== undefined ? params.dueTime : parsed.dueTime,
        parsed.recurrenceRule
      ) || '';
  }

  const updated = await tasksFetch<GoogleTaskRaw>(
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(params.taskId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }
  );

  const formatted = formatTask(updated, tasklistId);
  return {
    task: formatted,
    cards: [
      {
        actionType: 'task_checklist_card' as const,
        operation: 'updated' as const,
        tasklistId,
        tasks: [formatted],
      },
    ],
  };
}

export async function tasksCompleteTask(
  userId: string,
  params: { taskId: string; completed?: boolean; tasklistId?: string }
) {
  const tasklistId = params.tasklistId?.trim() || '@default';
  const markCompleted = params.completed !== false;

  const updated = await tasksFetch<GoogleTaskRaw>(
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(params.taskId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(
        markCompleted
          ? { status: 'completed' }
          : { status: 'needsAction', completed: null }
      ),
    }
  );

  const formatted = formatTask(updated, tasklistId);
  return {
    task: formatted,
    cards: [
      {
        actionType: 'task_checklist_card' as const,
        operation: 'completed' as const,
        tasklistId,
        tasks: [formatted],
      },
    ],
  };
}

export async function tasksDeleteTask(
  userId: string,
  params: { taskId: string; tasklistId?: string }
) {
  const tasklistId = params.tasklistId?.trim() || '@default';
  await tasksFetch(
    userId,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(params.taskId)}`,
    { method: 'DELETE' }
  );
  return { deleted: true, taskId: params.taskId, tasklistId };
}

export async function handleTasksToolCall(
  userId: string,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  switch (name) {
    case 'tasks_list_tasklists':
      return tasksListTasklists(userId);
    case 'tasks_list_tasks':
      return tasksListTasks(
        userId,
        args as {
          tasklistId?: string;
          includeCompleted?: boolean;
          dueMin?: string;
          dueMax?: string;
          maxResults?: number;
        }
      );
    case 'tasks_create_task':
      return tasksCreateTask(
        userId,
        args as {
          title: string;
          notes?: string;
          dueDate?: string;
          dueTime?: string;
          recurrenceRule?: string;
          tasklistId?: string;
        }
      );
    case 'tasks_update_task':
      return tasksUpdateTask(
        userId,
        args as {
          taskId: string;
          title?: string;
          notes?: string;
          dueDate?: string;
          dueTime?: string;
          status?: 'needsAction' | 'completed';
          tasklistId?: string;
        }
      );
    case 'tasks_complete_task':
      return tasksCompleteTask(
        userId,
        args as { taskId: string; completed?: boolean; tasklistId?: string }
      );
    case 'tasks_delete_task':
      return tasksDeleteTask(
        userId,
        args as { taskId: string; tasklistId?: string }
      );
    default:
      throw new Error(`Unknown Tasks tool: ${name}`);
  }
}

export const TASKS_FUNCTION_DECLARATIONS = [
  {
    name: 'tasks_list_tasklists',
    description: 'List all Google Tasks lists.',
    parameters: {
      type: 'OBJECT',
      properties: {
        includeDefault: {
          type: 'BOOLEAN',
          description: 'Optional flag to include the default list.',
        },
      },
    },
  },
  {
    name: 'tasks_list_tasks',
    description: 'List tasks from a Google Tasks list with optional due date filtering.',
    parameters: {
      type: 'OBJECT',
      properties: {
        tasklistId: { type: 'STRING', description: 'Task list ID (defaults to @default).' },
        includeCompleted: { type: 'BOOLEAN', description: 'Include completed tasks.' },
        dueMin: { type: 'STRING', description: 'Minimum due date (YYYY-MM-DD or RFC 3339).' },
        dueMax: { type: 'STRING', description: 'Maximum due date (YYYY-MM-DD or RFC 3339).' },
        maxResults: { type: 'INTEGER', description: 'Max tasks to return.' },
      },
    },
  },
  {
    name: 'tasks_create_task',
    description: 'Create a new Google Task.',
    parameters: {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING', description: 'Task title.' },
        notes: { type: 'STRING', description: 'Task notes.' },
        dueDate: { type: 'STRING', description: 'Due date (YYYY-MM-DD or RFC 3339).' },
        dueTime: { type: 'STRING', description: 'Optional scheduled time (HH:MM).' },
        recurrenceRule: { type: 'STRING', description: 'Optional RFC 5545 RRULE.' },
        tasklistId: { type: 'STRING', description: 'Task list ID (defaults to @default).' },
      },
      required: ['title'],
    },
  },
  {
    name: 'tasks_update_task',
    description: 'Update an existing Google Task without overwriting omitted fields.',
    parameters: {
      type: 'OBJECT',
      properties: {
        taskId: { type: 'STRING', description: 'Task ID.' },
        title: { type: 'STRING', description: 'Task title.' },
        notes: { type: 'STRING', description: 'Task notes.' },
        dueDate: { type: 'STRING', description: 'Due date (YYYY-MM-DD or RFC 3339).' },
        dueTime: { type: 'STRING', description: 'Optional scheduled time (HH:MM).' },
        status: { type: 'STRING', description: 'needsAction or completed.' },
        tasklistId: { type: 'STRING', description: 'Task list ID (defaults to @default).' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'tasks_complete_task',
    description: 'Mark a Google Task as completed or needsAction.',
    parameters: {
      type: 'OBJECT',
      properties: {
        taskId: { type: 'STRING', description: 'Task ID.' },
        completed: { type: 'BOOLEAN', description: 'True to complete, false to uncomplete.' },
        tasklistId: { type: 'STRING', description: 'Task list ID (defaults to @default).' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'tasks_delete_task',
    description: 'Delete a Google Task.',
    parameters: {
      type: 'OBJECT',
      properties: {
        taskId: { type: 'STRING', description: 'Task ID.' },
        tasklistId: { type: 'STRING', description: 'Task list ID (defaults to @default).' },
      },
      required: ['taskId'],
    },
  },
] as const;
