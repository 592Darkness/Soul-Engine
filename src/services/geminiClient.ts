import type {
  AnchorAngle,
  AvatarConfig,
  CalendarCardEventMeta,
  ExpressionState,
  GeminiModelId,
  GmailActionAttachmentMeta,
  GmailConfirmItemMeta,
  MemoryCategory,
  MemoryTier,
  MindMapState,
  ServicePermissionLevel,
  Soul,
  SoulVisualAnchors,
  TasksCardItemMeta,
  ThinkingMode,
  VoiceName,
  VoiceNoteAttachment,
} from '../types/soul';
import type { MindMapPatch } from '../utils/mindMapEngine';
import {
  FatalApiError,
  RetryableError,
  classifyGeminiError,
  parseRetryAfterMs,
  unwrapApiErrorMessage,
  withAutoRetry,
} from '../utils/retryEngine';
import {
  computeWavDurationSecFromBase64,
  stripVoiceNoteTags,
} from '../utils/voiceNoteTriggers';
import {
  normalizeEmbeddingModel,
  normalizeTextModel,
  normalizeTtsModel,
} from '../constants/modelRegistry';
import { getSupabaseClient } from './supabaseClient';
import {
  fetchCommunitySoulsFromSupabase,
  publishCommunitySoulToSupabase,
  trackCommunityDownloadInSupabase,
  trackCommunityLikeInSupabase,
} from './supabaseStorageService';

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface RetryStatusInfo {
  attempt: number;
  delayMs: number;
  reason: string;
}

export type GmailUiActionPayload =
  | {
      type: 'gmail_compose_card';
      mode: 'compose' | 'reply' | 'forward';
      to: string;
      cc: string;
      bcc: string;
      subject: string;
      body: string;
      threadId?: string;
      replyToMessageId?: string;
      sourceMessageId?: string;
      inReplyTo?: string;
      references?: string;
      replyAll?: boolean;
      draftId?: string;
      originalSender?: string;
      originalDate?: string;
      attachments?: GmailActionAttachmentMeta[];
    }
  | {
      type: 'gmail_confirm_action';
      action: 'delete_draft' | 'trash_threads' | 'mark_spam' | 'unsubscribe';
      title: string;
      summary: string;
      draftId?: string;
      threadIds?: string[];
      items?: GmailConfirmItemMeta[];
      senderEmail?: string;
      senderName?: string;
      latestSubject?: string;
      supportsOneClickPost?: boolean;
      unsubscribeUrl?: string;
      unsubscribeMailto?: string;
    }
  | {
      type: 'gmail_scope_upgrade';
      requiredScope: string;
      message: string;
      needsReconnect?: boolean;
    }
  | {
      type: 'calendar_events_card';
      mode: 'list' | 'created' | 'updated' | 'rsvp' | 'detail' | 'deleted';
      title: string;
      timeZone: string;
      rangeLabel?: string;
      events: CalendarCardEventMeta[];
    }
  | {
      type: 'calendar_confirm_action';
      action: 'delete_event' | 'create_event';
      title: string;
      summary: string;
      calendarId: string;
      eventId?: string;
      eventPreview?: CalendarCardEventMeta;
      createPayload?: Record<string, unknown>;
    }
  | {
      type: 'tasks_checklist_card';
      mode: 'list' | 'created' | 'updated';
      title: string;
      tasklistId: string;
      tasks: TasksCardItemMeta[];
    }
  | {
      type: 'tasks_confirm_action';
      action: 'delete_task';
      title: string;
      summary: string;
      tasklistId: string;
      taskId: string;
      taskPreview?: TasksCardItemMeta;
    }
  | {
      type: 'workspace_scope_upgrade';
      service: 'gmail' | 'calendar' | 'tasks';
      requiredScope: string;
      message: string;
      needsReconnect?: boolean;
    };

export type WorkspaceUiActionPayload = GmailUiActionPayload;

export class GmailScopeUpgradeNeededError extends Error {
  readonly code = 'insufficient_gmail_scope';
  readonly requiredScope: string;
  readonly service?: 'gmail' | 'calendar' | 'tasks';

  constructor(message: string, requiredScope: string, service?: 'gmail' | 'calendar' | 'tasks') {
    super(message);
    this.name = 'GmailScopeUpgradeNeededError';
    this.requiredScope = requiredScope;
    this.service = service;
  }
}

export async function executeConfirmedGmailActionClient(
  payload: Record<string, unknown>
): Promise<{ ok: boolean; message: string; data?: Record<string, unknown> }> {
  const token = await getSupabaseAccessToken();
  if (!token) {
    throw new FatalApiError('Please sign in to your Soul Engine account first.', 401);
  }
  const resp = await fetch('/api/google/workspace/gmail/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    data?: Record<string, unknown>;
    code?: string;
    needsScopeUpgrade?: boolean;
    requiredScope?: string;
    error?: string;
  };
  if (resp.status === 403 && (data.code === 'insufficient_gmail_scope' || data.needsScopeUpgrade)) {
    throw new GmailScopeUpgradeNeededError(
      data.error || 'Additional Gmail permission (gmail.modify) is required.',
      data.requiredScope || 'https://www.googleapis.com/auth/gmail.modify',
      'gmail'
    );
  }
  if (!resp.ok) {
    throw new Error(data.error || `Gmail action failed (${resp.status}).`);
  }
  return {
    ok: data.ok !== false,
    message: data.message || 'Gmail action completed.',
    ...(data.data ? { data: data.data } : {}),
  };
}

export async function executeConfirmedCalendarActionClient(
  payload: Record<string, unknown>
): Promise<{ ok: boolean; message: string; data?: Record<string, unknown> }> {
  const token = await getSupabaseAccessToken();
  if (!token) {
    throw new FatalApiError('Please sign in to your Soul Engine account first.', 401);
  }
  const resp = await fetch('/api/google/workspace/calendar/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    data?: Record<string, unknown>;
    code?: string;
    needsScopeUpgrade?: boolean;
    requiredScope?: string;
    error?: string;
  };
  if (
    resp.status === 403 &&
    (data.code === 'insufficient_calendar_scope' || data.needsScopeUpgrade)
  ) {
    throw new GmailScopeUpgradeNeededError(
      data.error || 'Additional Google Calendar permission is required.',
      data.requiredScope || 'https://www.googleapis.com/auth/calendar.events',
      'calendar'
    );
  }
  if (!resp.ok) {
    throw new Error(data.error || `Google Calendar action failed (${resp.status}).`);
  }
  return {
    ok: data.ok !== false,
    message: data.message || 'Google Calendar updated.',
    ...(data.data ? { data: data.data } : {}),
  };
}

export async function executeConfirmedTasksActionClient(
  payload: Record<string, unknown>
): Promise<{ ok: boolean; message: string; data?: Record<string, unknown> }> {
  const token = await getSupabaseAccessToken();
  if (!token) {
    throw new FatalApiError('Please sign in to your Soul Engine account first.', 401);
  }
  const resp = await fetch('/api/google/workspace/tasks/action', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
    data?: Record<string, unknown>;
    code?: string;
    needsScopeUpgrade?: boolean;
    requiredScope?: string;
    error?: string;
  };
  if (resp.status === 403 && (data.code === 'insufficient_tasks_scope' || data.needsScopeUpgrade)) {
    throw new GmailScopeUpgradeNeededError(
      data.error || 'Google Tasks permission is required.',
      data.requiredScope || 'https://www.googleapis.com/auth/tasks',
      'tasks'
    );
  }
  if (!resp.ok) {
    throw new Error(data.error || `Google Tasks action failed (${resp.status}).`);
  }
  return {
    ok: data.ok !== false,
    message: data.message || 'Google Tasks updated.',
    ...(data.data ? { data: data.data } : {}),
  };
}

async function getSupabaseAccessToken(): Promise<string | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    return typeof token === 'string' && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

function throwClassifiedHttpError(res: Response, fallbackMsg: string, payloadError?: string): never {
  const msg = payloadError || fallbackMsg || `Server error (${res.status})`;
  if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
    throw new FatalApiError(msg, res.status);
  }
  const retryAfterMs = parseRetryAfterMs(res.headers);
  throw new RetryableError(msg, { statusCode: res.status, retryAfterMs });
}

async function fetchJsonWithRetry<T>(
  url: string,
  init: RequestInit,
  fallbackError: string,
  options?: {
    signal?: AbortSignal;
    onRetryStatus?: (status: RetryStatusInfo | null) => void;
    accessToken?: string;
    maxRetries?: number;
  }
): Promise<T> {
  return withAutoRetry(
    async () => {
      const headers = new Headers(init.headers || {});
      if (url.startsWith('/api/') && !headers.has('Authorization')) {
        const token = options?.accessToken || (await getSupabaseAccessToken());
        if (!token) {
          throw new FatalApiError('Please sign in to your Soul Engine account first.', 401);
        }
        headers.set('Authorization', `Bearer ${token}`);
      }

      const res = await fetch(url, {
        ...init,
        headers,
        signal: options?.signal,
      });

      let data: Record<string, unknown> = {};
      try {
        data = (await res.json()) as Record<string, unknown>;
      } catch {
        // non-json response body
      }

      if (!res.ok) {
        const cleanPayloadError =
          typeof data.error === 'string' ? unwrapApiErrorMessage(data.error) : undefined;
        throwClassifiedHttpError(
          res,
          `${fallbackError} (${res.status})`,
          cleanPayloadError
        );
      }

      options?.onRetryStatus?.(null);
      return data as T;
    },
    {
      signal: options?.signal,
      maxRetries: options?.maxRetries ?? 2,
      onRetry: (info) => {
        options?.onRetryStatus?.({
          attempt: info.attempt,
          delayMs: info.delayMs,
          reason: info.reason,
        });
      },
    }
  );
}

export type CleanGeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export interface CleanGeminiTurn {
  role: 'user' | 'model';
  parts: CleanGeminiPart[];
}

export function serializeChatContentsForApi(
  rawContents: Array<{
    role?: string;
    content?: unknown;
    text?: unknown;
    parts?:
      | string
      | Record<string, unknown>
      | Array<
          | string
          | null
          | undefined
          | {
              text?: string;
              thought?: unknown;
              thoughtSignature?: unknown;
              inlineData?: { mimeType?: string; data?: string };
              inline_data?: { mime_type?: string; data?: string };
            }
        >;
  }>,
  fallbackUserMessage?: string
): CleanGeminiTurn[] {
  const cleaned: CleanGeminiTurn[] = [];

  if (Array.isArray(rawContents)) {
    for (const turn of rawContents) {
      if (!turn) continue;
      if (typeof turn === 'string') {
        const cleanText = String(turn)
          .replace(/\[VOICE_NOTE[^\]]*\]/gi, '')
          .replace(/\[?\[SEND_PHOTO(?:\s*:[^\]]*)?\]?\]/gi, '')
          .trim();
        if (cleanText) {
          const last = cleaned[cleaned.length - 1];
          if (last && last.role === 'user') {
            last.parts.push({ text: cleanText });
          } else {
            cleaned.push({ role: 'user', parts: [{ text: cleanText }] });
          }
        }
        continue;
      }

      const rawRole = typeof turn.role === 'string' ? turn.role.trim().toLowerCase() : 'user';
      if (rawRole === 'system' || rawRole === 'developer') {
        continue;
      }
      const role: 'user' | 'model' =
        rawRole === 'model' || rawRole === 'assistant' || rawRole === 'soul' ? 'model' : 'user';

      const rawSource =
        turn.parts !== undefined && turn.parts !== null
          ? turn.parts
          : turn.content !== undefined && turn.content !== null
            ? turn.content
            : turn.text !== undefined && turn.text !== null
              ? turn.text
              : undefined;

      const rawParts =
        rawSource === undefined
          ? []
          : typeof rawSource === 'string'
            ? [{ text: rawSource }]
            : Array.isArray(rawSource)
              ? rawSource
              : typeof rawSource === 'object'
                ? [rawSource]
                : [];

      const validParts: CleanGeminiPart[] = [];

      for (const rawPart of rawParts) {
        if (rawPart === null || rawPart === undefined) continue;
        if (typeof rawPart === 'string') {
          const cleanText = rawPart
            .replace(/\[VOICE_NOTE[^\]]*\]/gi, '')
            .replace(/\[?\[SEND_PHOTO(?:\s*:[^\]]*)?\]?\]/gi, '')
            .trim();
          if (cleanText) {
            validParts.push({ text: cleanText });
          }
          continue;
        }
        if (typeof rawPart !== 'object' || Array.isArray(rawPart)) continue;
        const p = rawPart as Record<string, unknown>;
        if (p.thought === true || (typeof p.thought === 'string' && p.thought.length > 0)) {
          continue;
        }
        if (typeof p.text === 'string') {
          const cleanText = p.text
            .replace(/\[VOICE_NOTE[^\]]*\]/gi, '')
            .replace(/\[?\[SEND_PHOTO(?:\s*:[^\]]*)?\]?\]/gi, '')
            .trim();
          if (cleanText) {
            validParts.push({ text: cleanText });
          }
        }
        const rawInline = p.inlineData ?? p.inline_data;
        if (rawInline && typeof rawInline === 'object' && !Array.isArray(rawInline)) {
          const inlineRec = rawInline as Record<string, unknown>;
          const mimeType = String(inlineRec.mimeType ?? inlineRec.mime_type ?? '').trim();
          const data = String(inlineRec.data ?? '').trim();
          if (mimeType && data) {
            validParts.push({ inlineData: { mimeType, data } });
          }
        }
      }

      if (validParts.length === 0) continue;

      const last = cleaned[cleaned.length - 1];
      if (last && last.role === role) {
        last.parts.push(...validParts);
      } else {
        cleaned.push({ role, parts: validParts });
      }
    }
  }

  if (cleaned.length > 0 && cleaned[0].role === 'model') {
    cleaned.unshift({ role: 'user', parts: [{ text: 'Hey' }] });
  }

  const cleanFallback =
    typeof fallbackUserMessage === 'string'
      ? fallbackUserMessage
          .replace(/\[VOICE_NOTE[^\]]*\]/gi, '')
          .replace(/\[?\[SEND_PHOTO(?:\s*:[^\]]*)?\]?\]/gi, '')
          .trim()
      : '';

  if (cleaned.length === 0 && cleanFallback) {
    cleaned.push({ role: 'user', parts: [{ text: cleanFallback }] });
  } else if (cleaned.length > 0 && cleaned[cleaned.length - 1].role !== 'user' && cleanFallback) {
    cleaned.push({ role: 'user', parts: [{ text: cleanFallback }] });
  }

  return cleaned;
}

export async function streamSoulReply(params: {
  model: GeminiModelId;
  visionModel?: GeminiModelId;
  thinkingMode: ThinkingMode;
  systemInstruction: string;
  contents: Array<{
    role: 'user' | 'model';
    parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
  }>;
  webSearchEnabled?: boolean;
  hasUrls?: boolean;
  soulId?: string;
  soulName?: string;
  userName?: string;
  userMessage?: string;
  replyMessageId?: string;
  timeZone?: string;
  skipExtraction?: boolean;
  voiceName?: string;
  ttsModel?: string;
  allowVoiceNotes?: boolean;
  voiceNoteFrequency?: string;
  isOoc?: boolean;
  skipVoiceNote?: boolean;
  gmailPermission?: ServicePermissionLevel;
  calendarPermission?: ServicePermissionLevel;
  tasksPermission?: ServicePermissionLevel;
  signal?: AbortSignal;
  onChunk: (chunk: string) => void;
  onSources?: (sources: GroundingSource[]) => void;
  onRetryStatus?: (status: RetryStatusInfo | null) => void;
  onToolStatus?: (status: string | null) => void;
}): Promise<{
  text: string;
  sources: GroundingSource[];
  uiActions?: GmailUiActionPayload[];
  voiceNote?: VoiceNoteAttachment;
  audioUrl?: string;
  audioDuration?: number;
}> {
  let receivedAnyText = false;

  return withAutoRetry(
    async () => {
      if (receivedAnyText) {
        throw new FatalApiError('Connection interrupted mid-reply.');
      }

      const cleanContents = serializeChatContentsForApi(params.contents, params.userMessage);
      if (cleanContents.length === 0) {
        throw new FatalApiError('Please enter a message before sending.', 400);
      }

      const accessToken = await getSupabaseAccessToken();
      if (!accessToken) {
        throw new FatalApiError('Please sign in to your Soul Engine account first.', 401);
      }
      const endpoint = '/api/ai/chat';
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      };

      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: params.signal,
        body: JSON.stringify({
          model: normalizeTextModel(params.model),
          ...(params.visionModel ? { visionModel: normalizeTextModel(params.visionModel) } : {}),
          thinkingMode: params.thinkingMode,
          systemInstruction: params.systemInstruction,
          contents: cleanContents,
          webSearchEnabled: params.webSearchEnabled,
          hasUrls: params.hasUrls,
          stream: true,
          ...(params.soulId ? { soulId: params.soulId } : {}),
          ...(params.soulName ? { soulName: params.soulName } : {}),
          ...(params.userName ? { userName: params.userName } : {}),
          ...(params.userMessage ? { userMessage: params.userMessage } : {}),
          ...(params.replyMessageId ? { replyMessageId: params.replyMessageId } : {}),
          ...(params.timeZone ? { timeZone: params.timeZone } : {}),
          ...(params.skipExtraction ? { skipExtraction: true } : {}),
          ...(params.voiceName ? { voiceName: params.voiceName } : {}),
          ...(params.ttsModel ? { ttsModel: normalizeTtsModel(params.ttsModel) } : {}),
          ...(typeof params.allowVoiceNotes === 'boolean'
            ? { allowVoiceNotes: params.allowVoiceNotes }
            : {}),
          ...(params.voiceNoteFrequency ? { voiceNoteFrequency: params.voiceNoteFrequency } : {}),
          ...(params.isOoc ? { isOoc: true } : {}),
          ...(params.skipVoiceNote ? { skipVoiceNote: true } : {}),
          ...(params.gmailPermission ? { gmailPermission: params.gmailPermission } : {}),
          ...(params.calendarPermission ? { calendarPermission: params.calendarPermission } : {}),
          ...(params.tasksPermission ? { tasksPermission: params.tasksPermission } : {}),
        }),
      });

      if (!response.ok || !response.body) {
        let errText = `Server error (${response.status})`;
        try {
          const json = (await response.json()) as { error?: string };
          if (json.error) errText = unwrapApiErrorMessage(json.error);
        } catch {
          // ignore parse failure
        }
        throwClassifiedHttpError(response, errText, errText);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let sources: GroundingSource[] = [];
      let uiActions: GmailUiActionPayload[] = [];
      let serverVoiceNote: VoiceNoteAttachment | undefined;
      let serverAudioUrl: string | undefined;
      let serverAudioDuration: number | undefined;

      const processBlock = (block: string) => {
        const dataLine = block
          .split(/\r?\n/)
          .find((line) => line.startsWith('data: '));
        if (!dataLine) return;

        const payload = JSON.parse(dataLine.slice(6)) as {
          chunk?: string;
          replaceText?: string;
          text?: string;
          toolStatus?: string | null;
          uiActions?: GmailUiActionPayload[];
          sources?: GroundingSource[];
          voiceNote?: VoiceNoteAttachment;
          audioUrl?: string;
          audioDuration?: number;
          done?: boolean;
          error?: string;
          retrying?: boolean;
          attempt?: number;
          delayMs?: number;
          reason?: string;
        };

        if (payload.retrying) {
          params.onRetryStatus?.({
            attempt: payload.attempt || 1,
            delayMs: payload.delayMs || 1000,
            reason: payload.reason || 'High demand',
          });
          return;
        }

        if (payload.error) {
          params.onToolStatus?.(null);
          const cleanError = unwrapApiErrorMessage(payload.error) || payload.error;
          const classified = classifyGeminiError(new Error(cleanError));
          if (!receivedAnyText && classified.retryable) {
            throw new RetryableError(cleanError, { statusCode: classified.statusCode });
          }
          throw new FatalApiError(cleanError, classified.statusCode);
        }

        if (typeof payload.toolStatus === 'string') {
          params.onToolStatus?.(payload.toolStatus);
        }

        if (Array.isArray(payload.uiActions) && payload.uiActions.length > 0) {
          uiActions = payload.uiActions;
        }

        if (typeof payload.replaceText === 'string') {
          if (!receivedAnyText && payload.replaceText.length > 0) {
            receivedAnyText = true;
            params.onRetryStatus?.(null);
            params.onToolStatus?.(null);
          }
          fullText = payload.replaceText;
          params.onChunk(fullText);
        } else if (payload.chunk) {
          if (!receivedAnyText) {
            receivedAnyText = true;
            params.onRetryStatus?.(null);
            params.onToolStatus?.(null);
          }
          fullText += payload.chunk;
          params.onChunk(fullText);
        }
        if (payload.sources && payload.sources.length > 0) {
          sources = payload.sources;
          params.onSources?.(sources);
        }
        if (payload.done) {
          params.onToolStatus?.(null);
          if (Array.isArray(payload.uiActions) && payload.uiActions.length > 0) {
            uiActions = payload.uiActions;
          }
          if (typeof payload.text === 'string' && payload.text.trim()) {
            fullText = stripVoiceNoteTags(payload.text).replace(
              /\[?\[SEND_PHOTO(?:\s*:[^\]]*)?\]?\]/gi,
              ''
            ).trim();
          }
          if (payload.voiceNote) {
            serverVoiceNote = payload.voiceNote;
          }
          if (typeof payload.audioUrl === 'string' && payload.audioUrl.trim()) {
            serverAudioUrl = payload.audioUrl.trim();
          }
          if (typeof payload.audioDuration === 'number' && Number.isFinite(payload.audioDuration)) {
            serverAudioDuration = payload.audioDuration;
          }
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          if (buffer.trim()) {
            const trailingBlocks = buffer.split(/\r?\n\r?\n/);
            for (const block of trailingBlocks) {
              if (block.trim()) processBlock(block);
            }
          }
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split(/\r?\n\r?\n/);
        buffer = lines.pop() ?? '';

        for (const block of lines) {
          processBlock(block);
        }
      }

      const finalCleanText = stripVoiceNoteTags(fullText);
      if (!finalCleanText && uiActions.length === 0) {
        throw new RetryableError('Upstream stream ended before generating text.');
      }

      params.onRetryStatus?.(null);
      params.onToolStatus?.(null);
      return {
        text: finalCleanText,
        sources,
        ...(uiActions.length > 0 ? { uiActions } : {}),
        ...(serverVoiceNote ? { voiceNote: serverVoiceNote } : {}),
        ...(serverAudioUrl ? { audioUrl: serverAudioUrl } : {}),
        ...(serverAudioDuration !== undefined ? { audioDuration: serverAudioDuration } : {}),
      };
    },
    {
      signal: params.signal,
      maxRetries: 1,
      onRetry: (info) => {
        params.onRetryStatus?.({
          attempt: info.attempt,
          delayMs: info.delayMs,
          reason: info.reason,
        });
      },
    }
  );
}

export async function consolidateSoulMemories(params: {
  soulName: string;
  userName: string;
  recentTranscript: string;
  existingMemories: string[];
  mediumMemoriesToCascade?: string[];
  currentMindMap: MindMapState;
  currentLearnedContext?: string;
  signal?: AbortSignal;
}): Promise<{
  memories: Array<{
    summary: string;
    category: MemoryCategory;
    tier: MemoryTier;
    importance: 1 | 2 | 3;
  }>;
  cascadedSummary?: string;
  learnedContext: string;
  mindMapPatch: MindMapPatch;
}> {
  const { signal, ...body } = params;
  return fetchJsonWithRetry(
    '/api/memory/consolidate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Memory consolidation failed.',
    { signal }
  );
}

export interface PostTurnExtractionResult {
  newMemories: Array<{
    summary: string;
    category: MemoryCategory;
    tier: MemoryTier;
    importance: 1 | 2 | 3;
  }>;
  newGoals: string[];
  newThreads: string[];
  learnedFacts: string[];
  newCalendarEvents: Array<{
    title: string;
    dateTimeISO: string;
    endDateTimeISO?: string;
    notes?: string;
  }>;
  completedGoals: string[];
  resolvedThreads: string[];
  completedEventIds: string[];
  sharedNotesChanged: boolean;
  updatedSharedNotes: string;
  evolutionSummary: string;
  emotionalTrajectory?: string;
  relationshipDynamic?: string;
}

export async function extractPostTurnTracking(params: {
  soulId?: string;
  replyMessageId?: string;
  persist?: boolean;
  soulName: string;
  userName: string;
  userMessage: string;
  assistantReply: string;
  callTranscript?: string;
  callDurationSec?: number;
  currentDateTimeISO: string;
  timeZone: string;
  existingMemories: string[];
  activeGoals: string[];
  openThreads: string[];
  learnedFacts: string[];
  sharedNotes: string;
  activeEvents: Array<{
    id: string;
    title: string;
    dateTimeISO: string;
    notes?: string;
    source?: string;
  }>;
  signal?: AbortSignal;
}): Promise<PostTurnExtractionResult> {
  const { signal, ...body } = params;
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken) {
    throw new FatalApiError('Please sign in to your Soul Engine account first.', 401);
  }
  const endpoint = '/api/ai/extract';
  const res = await fetchJsonWithRetry<Partial<PostTurnExtractionResult>>(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    },
    'Post-turn tracking failed.',
    { signal, accessToken }
  );
  return {
    newMemories: Array.isArray(res.newMemories) ? res.newMemories : [],
    newGoals: Array.isArray(res.newGoals) ? res.newGoals : [],
    newThreads: Array.isArray(res.newThreads) ? res.newThreads : [],
    learnedFacts: Array.isArray(res.learnedFacts) ? res.learnedFacts : [],
    newCalendarEvents: Array.isArray(res.newCalendarEvents) ? res.newCalendarEvents : [],
    completedGoals: Array.isArray(res.completedGoals) ? res.completedGoals : [],
    resolvedThreads: Array.isArray(res.resolvedThreads) ? res.resolvedThreads : [],
    completedEventIds: Array.isArray(res.completedEventIds) ? res.completedEventIds : [],
    sharedNotesChanged: Boolean(res.sharedNotesChanged),
    updatedSharedNotes: typeof res.updatedSharedNotes === 'string' ? res.updatedSharedNotes : '',
    evolutionSummary: typeof res.evolutionSummary === 'string' ? res.evolutionSummary : '',
    ...(typeof res.emotionalTrajectory === 'string' && res.emotionalTrajectory.trim()
      ? { emotionalTrajectory: res.emotionalTrajectory.trim() }
      : {}),
    ...(typeof res.relationshipDynamic === 'string' && res.relationshipDynamic.trim()
      ? { relationshipDynamic: res.relationshipDynamic.trim() }
      : {}),
  };
}

export async function embedTexts(
  texts: string[],
  signal?: AbortSignal,
  model?: string
): Promise<number[][]> {
  if (!texts.length) return [];
  const data = await fetchJsonWithRetry<{ embeddings?: number[][] }>(
    '/api/memory/embed',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        texts,
        ...(model ? { model: normalizeEmbeddingModel(model) } : {}),
      }),
    },
    'Embedding failed.',
    { signal }
  );
  return data.embeddings || [];
}

export async function generateDailyDiary(params: {
  soulName: string;
  userName: string;
  backstory: string;
  mindMap: MindMapState;
  recentTranscript: string;
  signal?: AbortSignal;
}): Promise<{ title: string; entry: string; mood: string }> {
  const { signal, ...body } = params;
  return fetchJsonWithRetry(
    '/api/soul/diary',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Diary generation failed.',
    { signal }
  );
}

export async function fetchSoulReaction(params: {
  soulName: string;
  traits: string[];
  userText: string;
  signal?: AbortSignal;
}): Promise<{ emoji: string; expression: ExpressionState }> {
  const { signal, ...body } = params;
  return fetchJsonWithRetry(
    '/api/soul/react',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Reaction lookup failed.',
    { signal }
  );
}

export async function fetchProactiveThoughtOrOutreach(params: {
  soulName: string;
  userName: string;
  mood: string;
  directive?: string;
  outreachDirective?: string;
  timeSummary?: string;
  upcomingSchedule?: string;
  sharedNotes?: string;
  unreadGmailSnapshot?: string;
  minutesSinceLastUserMessage?: number | null;
  systemInstruction?: string;
  model?: string;
  mode: 'thought' | 'outreach';
  recentTranscript?: string;
  signal?: AbortSignal;
  onRetryStatus?: (status: RetryStatusInfo | null) => void;
}): Promise<{ thought?: string; message?: string; requestedVoiceNote?: boolean }> {
  const { signal, onRetryStatus, ...rawBody } = params;
  const body = {
    ...rawBody,
    ...(rawBody.model ? { model: normalizeTextModel(rawBody.model) } : {}),
  };
  return fetchJsonWithRetry(
    '/api/soul/thought',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Proactive check-in failed.',
    { signal, onRetryStatus }
  );
}

export interface SynthesizeVoiceNoteResult {
  audioUrl?: string;
  audioDataUrl: string;
  durationSec: number;
  voiceName: string;
  modelUsed?: string;
}

export async function synthesizeVoiceNote(params: {
  text: string;
  voiceName: string;
  voiceStyle: string;
  vocalDelivery?: string;
  clonedVoiceProfile?: string;
  voiceLanguage?: string;
  model?: string;
  soulId?: string;
  messageId?: string;
  uploadToStorage?: boolean;
  signal?: AbortSignal;
}): Promise<SynthesizeVoiceNoteResult> {
  const { signal, ...rawBody } = params;
  const body = {
    ...rawBody,
    ...(rawBody.model ? { model: normalizeTtsModel(rawBody.model) } : {}),
  };
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken) {
    throw new FatalApiError('Please sign in to your Soul Engine account first.', 401);
  }
  const endpoint = '/api/ai/tts';
  const data = await fetchJsonWithRetry<{
    audioUrl?: string;
    mimeType?: string;
    audioBase64: string;
    sampleRate?: number;
    durationSec?: number;
    voiceName?: string;
    modelUsed?: string;
  }>(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    },
    'Voice note generation failed.',
    { signal, accessToken }
  );
  const mime = data.mimeType || 'audio/wav';
  const durationSec =
    typeof data.durationSec === 'number' && Number.isFinite(data.durationSec) && data.durationSec > 0
      ? data.durationSec
      : computeWavDurationSecFromBase64(data.audioBase64, data.sampleRate || 24000);
  return {
    ...(typeof data.audioUrl === 'string' && data.audioUrl.trim()
      ? { audioUrl: data.audioUrl.trim() }
      : {}),
    audioDataUrl: `data:${mime};base64,${data.audioBase64}`,
    durationSec,
    voiceName: data.voiceName || params.voiceName,
    modelUsed: data.modelUsed,
  };
}

export async function synthesizeSoulVoice(params: {
  text: string;
  voiceName: string;
  voiceStyle: string;
  vocalDelivery?: string;
  emotive?: boolean;
  clonedVoiceProfile?: string;
  voiceLanguage?: string;
  signal?: AbortSignal;
}): Promise<string> {
  const result = await synthesizeVoiceNote(params);
  return result.audioDataUrl;
}

export interface VoicePreviewResult {
  audioBase64: string;
  rawPcmBase64: string;
  mimeType: string;
  sampleRate: number;
  voiceName: string;
}

export async function previewVoiceSample(params: {
  voiceName: string;
  text?: string;
  vocalDelivery?: string;
  voiceStyle?: string;
  signal?: AbortSignal;
}): Promise<VoicePreviewResult> {
  const { signal, ...body } = params;
  return fetchJsonWithRetry<VoicePreviewResult>(
    '/api/voice-preview',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Voice preview generation failed.',
    { signal }
  );
}

export interface FreeAiPortraitResult {
  imageBase64: string;
  mimeType: string;
  dataUrl: string;
  modelUsed?: string;
  visualSeed?: number;
  appliedAnchorSpec?: string;
  img2imgUsed?: boolean;
}

export interface AnalyzeVisualAnchorsResult {
  visualAnchorSpec: string;
  externalTurnaroundPrompt: string;
  visualSeed: number;
  analyzedAngles: string[];
  modelUsed?: string;
  fallbackUsed?: boolean;
}

export interface GeneratedAnchorViewPayload {
  imageBase64: string;
  mimeType: string;
  dataUrl: string;
  modelUsed?: string;
}

export interface ProfileAndAnchorsResult {
  profile: GeneratedAnchorViewPayload;
  anchors: Record<AnchorAngle, GeneratedAnchorViewPayload>;
  visualAnchorSpec: string;
  externalTurnaroundPrompt: string;
  visualSeed: number;
  modelUsed: string;
}

export interface CompleteAnchorsResult {
  anchors: Partial<Record<AnchorAngle, GeneratedAnchorViewPayload>>;
  visualAnchorSpec: string;
  externalTurnaroundPrompt: string;
  visualSeed: number;
  modelUsed: string;
}

export async function analyzeSoulVisualAnchors(params: {
  soulId?: string;
  soulName?: string;
  appearance?: string;
  bio?: string;
  tagline?: string;
  traits?: string[];
  visualSeed?: number;
  anchors?: SoulVisualAnchors;
  portrait?: string;
  signal?: AbortSignal;
}): Promise<AnalyzeVisualAnchorsResult> {
  const { signal, ...body } = params;
  return fetchJsonWithRetry<AnalyzeVisualAnchorsResult>(
    '/api/ai/anchors/analyze',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Visual anchor identity analysis failed.',
    { signal, maxRetries: 0 }
  );
}

export async function generateProfileAndAnchors(params: {
  soulId?: string;
  soulName?: string;
  appearance?: string;
  tagline?: string;
  traits?: string[];
  prompt?: string;
  model?: string;
  steps?: number;
  visualSeed?: number;
  signal?: AbortSignal;
}): Promise<ProfileAndAnchorsResult> {
  const { signal, ...rest } = params;
  const raw = await fetchJsonWithRetry<{
    profile: { imageBase64: string; mimeType: string };
    anchors: Record<AnchorAngle, { imageBase64: string; mimeType: string; modelUsed?: string }>;
    visualAnchorSpec: string;
    externalTurnaroundPrompt: string;
    visualSeed: number;
    modelUsed: string;
  }>(
    '/api/ai/image',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'profile_and_anchors',
        ...rest,
      }),
    },
    'Profile and 4-angle anchor generation failed.',
    { signal, maxRetries: 1 }
  );

  const toPayload = (item: { imageBase64: string; mimeType: string; modelUsed?: string }): GeneratedAnchorViewPayload => {
    const mimeType = item.mimeType || 'image/png';
    return {
      imageBase64: item.imageBase64,
      mimeType,
      dataUrl: `data:${mimeType};base64,${item.imageBase64}`,
      modelUsed: item.modelUsed,
    };
  };

  return {
    profile: toPayload(raw.profile),
    anchors: {
      front: toPayload(raw.anchors.front),
      left: toPayload(raw.anchors.left),
      right: toPayload(raw.anchors.right),
      back: toPayload(raw.anchors.back),
    },
    visualAnchorSpec: raw.visualAnchorSpec,
    externalTurnaroundPrompt: raw.externalTurnaroundPrompt,
    visualSeed: raw.visualSeed,
    modelUsed: raw.modelUsed,
  };
}

export async function completeSoulVisualAnchors(params: {
  soulId?: string;
  soulName?: string;
  appearance?: string;
  tagline?: string;
  traits?: string[];
  visualAnchorSpec?: string;
  visualSeed?: number;
  anchors?: SoulVisualAnchors;
  angles?: AnchorAngle[];
  portraitImage?: string;
  model?: string;
  steps?: number;
  signal?: AbortSignal;
}): Promise<CompleteAnchorsResult> {
  const { signal, ...rest } = params;
  const raw = await fetchJsonWithRetry<{
    anchors: Partial<Record<AnchorAngle, { imageBase64: string; mimeType: string; modelUsed?: string }>>;
    visualAnchorSpec: string;
    externalTurnaroundPrompt: string;
    visualSeed: number;
    modelUsed: string;
  }>(
    '/api/ai/image',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'complete_anchors',
        ...rest,
      }),
    },
    'Could not generate missing torso-up anchors.',
    { signal, maxRetries: 1 }
  );

  const mapped: Partial<Record<AnchorAngle, GeneratedAnchorViewPayload>> = {};
  for (const angle of ['front', 'left', 'right', 'back'] as const) {
    const item = raw.anchors?.[angle];
    if (item?.imageBase64) {
      const mimeType = item.mimeType || 'image/png';
      mapped[angle] = {
        imageBase64: item.imageBase64,
        mimeType,
        dataUrl: `data:${mimeType};base64,${item.imageBase64}`,
        modelUsed: item.modelUsed,
      };
    }
  }

  return {
    anchors: mapped,
    visualAnchorSpec: raw.visualAnchorSpec,
    externalTurnaroundPrompt: raw.externalTurnaroundPrompt,
    visualSeed: raw.visualSeed,
    modelUsed: raw.modelUsed,
  };
}

export async function generateFreeAiPortrait(params: {
  prompt: string;
  mode?: 'scene' | 'chat_photo';
  soulId?: string;
  soulName?: string;
  model?: string;
  steps?: number;
  anchorConfig?: Pick<AvatarConfig, 'anchors' | 'visualAnchorSpec' | 'visualSeed' | 'anchorLocked'>;
  useFrontAnchorImg2Img?: boolean;
  signal?: AbortSignal;
  onRetryStatus?: (status: RetryStatusInfo | null) => void;
}): Promise<FreeAiPortraitResult> {
  const cleanPrompt = params.prompt.trim();
  if (!cleanPrompt) {
    throw new FatalApiError('Please enter a visual prompt first.', 400);
  }

  return withAutoRetry(
    async () => {
      const token = await getSupabaseAccessToken();
      if (!token) {
        throw new FatalApiError('Please sign in to your Soul Engine account first.', 401);
      }

      const res = await fetch('/api/ai/image', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          mode: params.mode || 'chat_photo',
          prompt: cleanPrompt,
          ...(params.soulId ? { soulId: params.soulId } : {}),
          ...(params.soulName ? { soulName: params.soulName } : {}),
          ...(params.model ? { model: params.model } : {}),
          ...(typeof params.steps === 'number' ? { steps: params.steps } : {}),
          ...(params.anchorConfig ? { anchorConfig: params.anchorConfig } : {}),
          ...(params.useFrontAnchorImg2Img ? { useFrontAnchorImg2Img: true } : {}),
        }),
        signal: params.signal,
      });

      let data: {
        imageBase64?: string;
        mimeType?: string;
        modelUsed?: string;
        visualSeed?: number;
        appliedAnchorSpec?: string;
        img2imgUsed?: boolean;
        error?: string;
      } = {};
      try {
        data = (await res.json()) as typeof data;
      } catch {
        // non-json response body
      }

      if (!res.ok) {
        const cleanErr = data.error ? unwrapApiErrorMessage(data.error) : undefined;
        if (res.status === 503) {
          throw new FatalApiError(
            cleanErr || 'Free AI portrait generation is not configured on this server yet.',
            503
          );
        }
        throwClassifiedHttpError(
          res,
          `Portrait generation failed (${res.status})`,
          cleanErr
        );
      }

      if (!data.imageBase64) {
        throw new FatalApiError('Image generator returned an empty image.', 502);
      }

      params.onRetryStatus?.(null);
      const mimeType = data.mimeType || 'image/png';
      return {
        imageBase64: data.imageBase64,
        mimeType,
        dataUrl: `data:${mimeType};base64,${data.imageBase64}`,
        modelUsed: data.modelUsed,
        visualSeed: data.visualSeed,
        appliedAnchorSpec: data.appliedAnchorSpec,
        img2imgUsed: data.img2imgUsed,
      };
    },
    {
      signal: params.signal,
      maxRetries: 1,
      onRetry: (info) => {
        params.onRetryStatus?.({
          attempt: info.attempt,
          delayMs: info.delayMs,
          reason: info.reason,
        });
      },
    }
  );
}

export async function analyzeVoiceCloneSample(params: {
  audioBase64: string;
  mimeType: string;
  sampleNotes?: string;
  signal?: AbortSignal;
}): Promise<{
  voiceName: VoiceName;
  voiceStyle: string;
  clonedVoiceProfile: string;
  transcript: string;
}> {
  const { signal, ...body } = params;
  return fetchJsonWithRetry(
    '/api/voice-clone-analyze',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Voice sample analysis failed.',
    { signal }
  );
}

export async function transcribeVoiceNote(
  audioBase64: string,
  mimeType: string,
  signal?: AbortSignal
): Promise<string> {
  const data = await fetchJsonWithRetry<{ text?: string }>(
    '/api/transcribe',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64, mimeType }),
    },
    'Transcription failed.',
    { signal }
  );
  return data.text || '';
}

export interface SoulArchitectResult {
  name?: string;
  tagline?: string;
  pronouns?: string;
  relationship?: string;
  category?: string;
  appearance?: string;
  backstory?: string;
  keyMemories?: string;
  responseDirective?: string;
  exampleMessage?: string;
  greeting?: string;
  traits?: string[];
  interests?: string[];
  voiceStyle?: string;
}

export async function assistSoulArchitect(
  concept: string,
  options?: {
    signal?: AbortSignal;
    onRetryStatus?: (status: RetryStatusInfo | null) => void;
  }
): Promise<SoulArchitectResult> {
  return fetchJsonWithRetry<SoulArchitectResult>(
    '/api/soul/assist',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'architect', concept }),
    },
    'Could not generate Soul profile.',
    options
  );
}

export async function forgeSoulFromPrompt(params: {
  concept: string;
  realismDepth: 'grounded' | 'heightened';
  userDynamic?: string;
  autoSeedMindMap?: boolean;
  signal?: AbortSignal;
  onRetryStatus?: (status: RetryStatusInfo | null) => void;
}): Promise<Record<string, unknown>> {
  const { signal, onRetryStatus, ...body } = params;
  return fetchJsonWithRetry<Record<string, unknown>>(
    '/api/soul/forge',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Could not forge Soul from concept.',
    { signal, onRetryStatus }
  );
}

export async function synthesizeGuidedTourSoul(params: {
  groupedAnswers: Array<{
    categoryTitle: string;
    items: Array<{ questionId: string; title: string; prompt: string; answer: string }>;
  }>;
  totalAnswered: number;
  totalQuestions: number;
  signal?: AbortSignal;
  onRetryStatus?: (status: RetryStatusInfo | null) => void;
}): Promise<Record<string, unknown>> {
  const { signal, onRetryStatus, ...body } = params;
  return fetchJsonWithRetry<Record<string, unknown>>(
    '/api/soul/synthesize',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Could not synthesize Guided Tour into Soul.',
    { signal, onRetryStatus }
  );
}

export async function suggestTourQuestionAnswer(params: {
  categoryTitle: string;
  questionTitle: string;
  questionPrompt: string;
  priorAnswers: Array<{ title: string; answer: string }>;
  signal?: AbortSignal;
  onRetryStatus?: (status: RetryStatusInfo | null) => void;
}): Promise<string> {
  const { signal, onRetryStatus, ...body } = params;
  const res = await fetchJsonWithRetry<{ suggestion?: string }>(
    '/api/soul/tour-suggest',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Could not suggest an answer right now.',
    { signal, onRetryStatus }
  );
  return res.suggestion || '';
}

export async function orchestrateGroupTurn(params: {
  roomTitle: string;
  roomDirective: string;
  candidates: Array<{ id: string; name: string; tagline: string; turnsSinceUser: number }>;
  recentTranscript: string;
  signal?: AbortSignal;
  onRetryStatus?: (status: RetryStatusInfo | null) => void;
}): Promise<{ speakerIds: string[] }> {
  const { signal, onRetryStatus, ...body } = params;
  const data = await fetchJsonWithRetry<{ speakerIds?: string[] }>(
    '/api/group/orchestrate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    'Group orchestration failed.',
    { signal, onRetryStatus }
  );
  return {
    speakerIds: Array.isArray(data.speakerIds) ? data.speakerIds : [],
  };
}

export interface CommunityFeedItem {
  id: string;
  featured: boolean;
  author: string;
  likes: number;
  downloads: number;
  soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'>;
}

export async function fetchCommunitySouls(q = '', category = 'All'): Promise<CommunityFeedItem[]> {
  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      return await fetchCommunitySoulsFromSupabase(supabase, q, category);
    } catch {
      // Fall back cleanly if table hasn't been created yet or offline
    }
  }
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken) return [];
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (category && category !== 'All') params.set('category', category);
  const res = await fetch(`/api/community/souls?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return [];
  const data = await res.json();
  return data.items || [];
}

export async function publishSoulToCommunity(
  author: string,
  soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'>
): Promise<CommunityFeedItem> {
  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      const { data: userData } = await supabase.auth.getUser();
      if (userData?.user?.id) {
        return await publishCommunitySoulToSupabase(supabase, userData.user.id, author, soul);
      }
    } catch (err) {
      const msg = (err as Error)?.message || '';
      if (!/does not exist|42P01|schema cache/i.test(msg)) {
        throw err;
      }
    }
  }
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken) {
    throw new FatalApiError('Please sign in to publish a Soul.', 401);
  }
  const res = await fetch('/api/community/souls', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ author, soul }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to publish Soul.');
  return data.item;
}

export async function trackCommunityDownload(id: string): Promise<void> {
  const supabase = getSupabaseClient();
  if (!supabase) return;
  try {
    await trackCommunityDownloadInSupabase(supabase, id);
  } catch {
    // ignore non-critical counter errors
  }
}

export async function likeCommunitySoul(id: string): Promise<number | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;
  try {
    return await trackCommunityLikeInSupabase(supabase, id);
  } catch {
    return null;
  }
}

export async function createInviteRoom(
  title: string,
  hostName: string
): Promise<{ code: string; title: string }> {
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken) {
    throw new FatalApiError('Please sign in to create an invite room.', 401);
  }
  const res = await fetch('/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ title, hostName }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Could not create invite room.');
  return data;
}

export async function fetchUrlPreview(url: string): Promise<{
  url: string;
  title: string;
  description: string;
  image?: string;
  siteName?: string;
}> {
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken) {
    throw new FatalApiError('Please sign in to preview URLs.', 401);
  }
  const res = await fetch('/api/url/preview', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ url }),
  });
  return res.json();
}

export async function streamSoulVoice(params: {
  text: string;
  voiceName: string;
  voiceStyle: string;
  vocalDelivery?: string;
  emotive?: boolean;
  clonedVoiceProfile?: string;
  voiceLanguage?: string;
  signal?: AbortSignal;
  onChunk: (pcmBase64: string, sampleRate: number) => void;
}): Promise<void> {
  const audioDataUrl = await synthesizeSoulVoice(params);
  const base64 = audioDataUrl.startsWith('data:') ? audioDataUrl.split(',')[1] : audioDataUrl;
  params.onChunk(base64, 24000);
}
