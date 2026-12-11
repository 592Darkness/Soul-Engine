import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { sanitizeOutgoingHeaders } from './ssrfGuard.ts';
import {
  sanitizeErrorMessage,
  validateGoogleWorkspaceProxyUrl,
} from './serverSecurity.ts';

export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const TOKEN_REFRESH_BUFFER_MS = 60_000;

export interface GoogleWorkspaceTokenRow {
  user_id: string;
  refresh_token: string;
  access_token: string | null;
  expires_at: string;
  scopes: string[];
  updated_at?: string;
}

export interface ServerWorkspaceEnv {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  googleClientId: string;
  googleClientSecret: string;
}

export interface GoogleTokenEndpointResponse {
  access_token?: string;
  expires_in?: number | string;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

export interface WorkspaceRouteResult {
  status: number;
  body: Record<string, unknown>;
}

export interface WorkspaceServerDeps {
  supabaseAdmin: SupabaseClient;
  googleClientId: string;
  googleClientSecret: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const inFlightUserRefreshes = new Map<string, Promise<WorkspaceRouteResult>>();

export function readServerWorkspaceEnv(): ServerWorkspaceEnv {
  const supabaseUrl = String(
    process.env.SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.VITE_SUPABASE_URL ||
      ''
  ).trim();

  const supabaseServiceRoleKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const googleClientId = String(
    process.env.GOOGLE_CLIENT_ID ||
      process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
      process.env.VITE_GOOGLE_CLIENT_ID ||
      ''
  ).trim();

  const googleClientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();

  return {
    supabaseUrl,
    supabaseServiceRoleKey,
    googleClientId,
    googleClientSecret,
  };
}

export function isValidHttpOrigin(rawUrl: string): boolean {
  if (!rawUrl || /\s/.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function extractBearerJwt(authorizationHeader?: string | string[]): string | null {
  const raw = Array.isArray(authorizationHeader)
    ? authorizationHeader[0]
    : authorizationHeader;
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.trim().match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function parseGoogleScopes(rawScope?: string | null, fallbackScopes?: unknown): string[] {
  if (typeof rawScope === 'string' && rawScope.trim()) {
    return Array.from(
      new Set(
        rawScope
          .split(/\s+/)
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
  }
  if (Array.isArray(fallbackScopes)) {
    return Array.from(
      new Set(
        fallbackScopes
          .filter((s): s is string => typeof s === 'string')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
  }
  return [];
}

export function isInvalidGrantError(status: number, data: GoogleTokenEndpointResponse | null): boolean {
  const errCode = String(data?.error || '').toLowerCase();
  const errDesc = String(data?.error_description || '').toLowerCase();
  if (errCode === 'invalid_grant') return true;
  if ((status === 400 || status === 401) && errDesc.includes('invalid_grant')) return true;
  if ((status === 400 || status === 401) && errDesc.includes('token has been expired or revoked')) {
    return true;
  }
  return false;
}

let cachedAdminKey = '';
let cachedAdminUrl = '';
let cachedAdminClient: SupabaseClient | null = null;

export function getSupabaseAdminClient(env = readServerWorkspaceEnv()): SupabaseClient | null {
  if (!isValidHttpOrigin(env.supabaseUrl) || !env.supabaseServiceRoleKey) {
    return null;
  }
  if (
    cachedAdminClient &&
    cachedAdminUrl === env.supabaseUrl &&
    cachedAdminKey === env.supabaseServiceRoleKey
  ) {
    return cachedAdminClient;
  }
  cachedAdminUrl = env.supabaseUrl;
  cachedAdminKey = env.supabaseServiceRoleKey;
  cachedAdminClient = createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return cachedAdminClient;
}

export async function verifySupabaseUserJwt(
  supabaseAdmin: SupabaseClient,
  jwt: string
): Promise<{ userId: string; email?: string } | null> {
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(jwt);
    if (error || !data?.user?.id) {
      return null;
    }
    return { userId: data.user.id, email: data.user.email };
  } catch {
    return null;
  }
}

export function createWorkspaceServerDeps(env = readServerWorkspaceEnv()): {
  deps: WorkspaceServerDeps | null;
  configError?: string;
} {
  if (!isValidHttpOrigin(env.supabaseUrl)) {
    return {
      deps: null,
      configError: 'SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) is not configured on the server.',
    };
  }
  if (!env.supabaseServiceRoleKey) {
    return {
      deps: null,
      configError: 'SUPABASE_SERVICE_ROLE_KEY is not configured on the server.',
    };
  }
  if (!env.googleClientId || !env.googleClientSecret) {
    return {
      deps: null,
      configError:
        'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured on the server.',
    };
  }

  const supabaseAdmin = getSupabaseAdminClient(env);
  if (!supabaseAdmin) {
    return {
      deps: null,
      configError: 'Failed to initialize Supabase server client.',
    };
  }

  return {
    deps: {
      supabaseAdmin,
      googleClientId: env.googleClientId,
      googleClientSecret: env.googleClientSecret,
    },
  };
}

export async function exchangeWorkspaceCodeForUser(
  deps: WorkspaceServerDeps,
  params: {
    userId: string;
    code: string;
    requestedScopes?: string[];
    redirectUri?: string;
  }
): Promise<WorkspaceRouteResult> {
  const fetchFn = deps.fetchImpl || fetch;
  const nowMs = deps.now ? deps.now() : Date.now();
  const trimmedCode = String(params.code || '').trim();

  if (!trimmedCode) {
    return {
      status: 400,
      body: { error: 'Authorization code is required.' },
    };
  }

  const formBody = new URLSearchParams({
    code: trimmedCode,
    client_id: deps.googleClientId,
    client_secret: deps.googleClientSecret,
    redirect_uri: params.redirectUri || 'postmessage',
    grant_type: 'authorization_code',
  });

  let tokenResp: Response;
  try {
    tokenResp = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody.toString(),
      signal: AbortSignal.timeout(12000),
    });
  } catch (err) {
    return {
      status: 502,
      body: {
        error: `Failed to reach Google OAuth token endpoint: ${(err as Error).message}`,
      },
    };
  }

  let tokenData: GoogleTokenEndpointResponse | null = null;
  try {
    tokenData = (await tokenResp.json()) as GoogleTokenEndpointResponse;
  } catch {
    tokenData = null;
  }

  if (!tokenResp.ok || !tokenData || tokenData.error || !tokenData.access_token) {
    const invalidGrant = isInvalidGrantError(tokenResp.status, tokenData);
    return {
      status: invalidGrant ? 401 : 400,
      body: {
        code: tokenData?.error || 'token_exchange_failed',
        error:
          tokenData?.error_description ||
          tokenData?.error ||
          `Google token exchange failed (HTTP ${tokenResp.status}).`,
      },
    };
  }

  let existingRow: GoogleWorkspaceTokenRow | null = null;
  if (!tokenData.refresh_token) {
    const { data: existingData } = await deps.supabaseAdmin
      .from('google_workspace_tokens')
      .select('user_id, refresh_token, access_token, expires_at, scopes, updated_at')
      .eq('user_id', params.userId)
      .maybeSingle();
    existingRow = (existingData as GoogleWorkspaceTokenRow | null) || null;
  }

  const finalRefreshToken = tokenData.refresh_token || existingRow?.refresh_token || '';
  if (!finalRefreshToken) {
    return {
      status: 400,
      body: {
        code: 'missing_refresh_token',
        error:
          'Google did not return a refresh_token. Please re-authorize with consent enabled.',
      },
    };
  }

  const parsedExpiresIn = Number(tokenData.expires_in);
  const expiresInSec = Number.isFinite(parsedExpiresIn) && parsedExpiresIn > 0 ? parsedExpiresIn : 3600;
  const expiresAtIso = new Date(nowMs + expiresInSec * 1000).toISOString();
  const updatedAtIso = new Date(nowMs).toISOString();

  const scopesFromResponse = parseGoogleScopes(tokenData.scope, params.requestedScopes);
  const mergedScopes =
    existingRow && !tokenData.refresh_token
      ? Array.from(new Set([...(existingRow.scopes || []), ...scopesFromResponse]))
      : scopesFromResponse;

  const { error: upsertErr } = await deps.supabaseAdmin
    .from('google_workspace_tokens')
    .upsert(
      {
        user_id: params.userId,
        refresh_token: finalRefreshToken,
        access_token: tokenData.access_token,
        expires_at: expiresAtIso,
        scopes: mergedScopes,
        updated_at: updatedAtIso,
      },
      { onConflict: 'user_id' }
    );

  if (upsertErr) {
    return {
      status: 500,
      body: {
        error: `Failed to store Google Workspace token in Supabase: ${upsertErr.message}`,
      },
    };
  }

  return {
    status: 200,
    body: {
      connected: true,
      access_token: tokenData.access_token,
      expires_at: expiresAtIso,
      expires_in: expiresInSec,
      scopes: mergedScopes,
    },
  };
}

export async function getOrRefreshWorkspaceTokenForUser(
  deps: WorkspaceServerDeps,
  params: {
    userId: string;
    forceRefresh?: boolean;
  }
): Promise<WorkspaceRouteResult> {
  const existingFlight = inFlightUserRefreshes.get(params.userId);
  if (existingFlight) {
    return existingFlight;
  }

  const run = (async (): Promise<WorkspaceRouteResult> => {
    const fetchFn = deps.fetchImpl || fetch;
    const nowMs = deps.now ? deps.now() : Date.now();

    const { data: rowData, error: readErr } = await deps.supabaseAdmin
      .from('google_workspace_tokens')
      .select('user_id, refresh_token, access_token, expires_at, scopes, updated_at')
      .eq('user_id', params.userId)
      .maybeSingle();

    if (readErr) {
      return {
        status: 500,
        body: { error: `Failed to read Google Workspace token: ${readErr.message}` },
      };
    }

    const row = rowData as GoogleWorkspaceTokenRow | null;
    if (!row || !row.refresh_token) {
      return {
        status: 404,
        body: {
          connected: false,
          disconnected: true,
          code: 'not_connected',
          error: 'No stored Google Workspace connection found for this user.',
        },
      };
    }

    const expiresAtMs = new Date(row.expires_at).getTime();
    const remainingMs = Number.isFinite(expiresAtMs) ? expiresAtMs - nowMs : -1;

    if (!params.forceRefresh && row.access_token && remainingMs > TOKEN_REFRESH_BUFFER_MS) {
      return {
        status: 200,
        body: {
          connected: true,
          refreshed: false,
          access_token: row.access_token,
          expires_at: row.expires_at,
          expires_in: Math.max(1, Math.floor(remainingMs / 1000)),
          scopes: Array.isArray(row.scopes) ? row.scopes : [],
        },
      };
    }

    const formBody = new URLSearchParams({
      client_id: deps.googleClientId,
      client_secret: deps.googleClientSecret,
      refresh_token: row.refresh_token,
      grant_type: 'refresh_token',
    });

    let refreshResp: Response;
    try {
      refreshResp = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formBody.toString(),
        signal: AbortSignal.timeout(12000),
      });
    } catch (err) {
      return {
        status: 502,
        body: {
          connected: true,
          error: `Network error refreshing Google Workspace token: ${(err as Error).message}`,
        },
      };
    }

    let refreshData: GoogleTokenEndpointResponse | null = null;
    try {
      refreshData = (await refreshResp.json()) as GoogleTokenEndpointResponse;
    } catch {
      refreshData = null;
    }

    if (isInvalidGrantError(refreshResp.status, refreshData)) {
      await deps.supabaseAdmin
        .from('google_workspace_tokens')
        .delete()
        .eq('user_id', params.userId);

      return {
        status: 401,
        body: {
          connected: false,
          disconnected: true,
          needsReconnect: true,
          code: 'invalid_grant',
          error:
            'Google Workspace access was revoked or expired. Reconnect your Google account with one click.',
        },
      };
    }

    if (!refreshResp.ok || !refreshData?.access_token) {
      return {
        status: 502,
        body: {
          connected: true,
          code: refreshData?.error || 'refresh_failed',
          error:
            refreshData?.error_description ||
            refreshData?.error ||
            `Failed to refresh Google Workspace token (HTTP ${refreshResp.status}).`,
        },
      };
    }

    const parsedExpiresIn = Number(refreshData.expires_in);
    const expiresInSec =
      Number.isFinite(parsedExpiresIn) && parsedExpiresIn > 0 ? parsedExpiresIn : 3600;
    const newExpiresAtIso = new Date(nowMs + expiresInSec * 1000).toISOString();
    const updatedScopes =
      typeof refreshData.scope === 'string' && refreshData.scope.trim()
        ? parseGoogleScopes(refreshData.scope)
        : Array.isArray(row.scopes)
          ? row.scopes
          : [];
    const nextRefreshToken = refreshData.refresh_token || row.refresh_token;

    const { error: updateErr } = await deps.supabaseAdmin
      .from('google_workspace_tokens')
      .update({
        access_token: refreshData.access_token,
        refresh_token: nextRefreshToken,
        expires_at: newExpiresAtIso,
        scopes: updatedScopes,
        updated_at: new Date(nowMs).toISOString(),
      })
      .eq('user_id', params.userId);

    if (updateErr) {
      return {
        status: 500,
        body: {
          error: `Refreshed token but failed to persist updated expiry: ${updateErr.message}`,
        },
      };
    }

    return {
      status: 200,
      body: {
        connected: true,
        refreshed: true,
        access_token: refreshData.access_token,
        expires_at: newExpiresAtIso,
        expires_in: expiresInSec,
        scopes: updatedScopes,
      },
    };
  })();

  inFlightUserRefreshes.set(params.userId, run);
  try {
    return await run;
  } finally {
    inFlightUserRefreshes.delete(params.userId);
  }
}

export function stripWorkspaceSecretsFromClientResponse(
  body: Record<string, unknown>
): Record<string, unknown> {
  const sanitized = { ...body };
  delete sanitized.access_token;
  delete sanitized.refresh_token;
  if (typeof sanitized.error === 'string') {
    sanitized.error = sanitizeErrorMessage(sanitized.error);
  }
  return sanitized;
}

export async function revokeWorkspaceTokensForUser(
  deps: WorkspaceServerDeps,
  userId: string
): Promise<{ disconnected: boolean; error?: string }> {
  const fetchFn = deps.fetchImpl || fetch;

  const { data: rowData } = await deps.supabaseAdmin
    .from('google_workspace_tokens')
    .select('refresh_token, access_token')
    .eq('user_id', userId)
    .maybeSingle();

  const row = rowData as Pick<GoogleWorkspaceTokenRow, 'refresh_token' | 'access_token'> | null;
  const tokenToRevoke = row?.refresh_token || row?.access_token;

  if (tokenToRevoke) {
    try {
      await fetchFn('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tokenToRevoke }).toString(),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // Best-effort upstream revocation; still delete local row
    }
  }

  const { error } = await deps.supabaseAdmin
    .from('google_workspace_tokens')
    .delete()
    .eq('user_id', userId);

  if (error) {
    return {
      disconnected: false,
      error: sanitizeErrorMessage(error.message, 'Failed to disconnect Workspace tokens.'),
    };
  }

  return { disconnected: true };
}

export async function proxyWorkspaceApiForUser(
  deps: WorkspaceServerDeps,
  params: {
    userId: string;
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): Promise<WorkspaceRouteResult> {
  const urlCheck = validateGoogleWorkspaceProxyUrl(params.url);
  if (!urlCheck.valid) {
    return { status: 400, body: { error: urlCheck.error } };
  }

  const allowedMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  const normalizedMethod = String(params.method || 'GET').trim().toUpperCase();
  if (!allowedMethods.has(normalizedMethod)) {
    return { status: 400, body: { error: `Unsupported HTTP method: ${normalizedMethod}` } };
  }

  let cleanHeaders: Record<string, string>;
  try {
    cleanHeaders = sanitizeOutgoingHeaders(params.headers || {});
  } catch (err) {
    return { status: 400, body: { error: sanitizeErrorMessage(err, 'Invalid request headers.') } };
  }
  delete cleanHeaders.Authorization;
  delete cleanHeaders.authorization;

  const fetchFn = deps.fetchImpl || fetch;

  const performUpstreamCall = async (accessToken: string) => {
    const requestInit: RequestInit = {
      method: normalizedMethod,
      headers: {
        ...cleanHeaders,
        Authorization: `Bearer ${accessToken}`,
        Accept: cleanHeaders.Accept || 'application/json',
      },
      signal: AbortSignal.timeout(15000),
    };

    if (params.body !== undefined && ['POST', 'PUT', 'PATCH'].includes(normalizedMethod)) {
      if (typeof params.body === 'string') {
        requestInit.body = params.body;
      } else {
        requestInit.body = JSON.stringify(params.body);
        if (!cleanHeaders['Content-Type'] && !cleanHeaders['content-type']) {
          (requestInit.headers as Record<string, string>)['Content-Type'] = 'application/json';
        }
      }
    }

    return fetchFn(urlCheck.url.toString(), requestInit);
  };

  let tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, {
    userId: params.userId,
    forceRefresh: false,
  });
  if (tokenRes.status !== 200 || typeof tokenRes.body.access_token !== 'string') {
    return {
      status: tokenRes.status,
      body: stripWorkspaceSecretsFromClientResponse(tokenRes.body),
    };
  }

  let upstreamResp: Response;
  try {
    upstreamResp = await performUpstreamCall(tokenRes.body.access_token);
  } catch (err) {
    return {
      status: 502,
      body: { error: sanitizeErrorMessage(err, 'Failed to contact Google Workspace API.') },
    };
  }

  if (upstreamResp.status === 401) {
    tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, {
      userId: params.userId,
      forceRefresh: true,
    });
    if (tokenRes.status !== 200 || typeof tokenRes.body.access_token !== 'string') {
      return {
        status: tokenRes.status,
        body: stripWorkspaceSecretsFromClientResponse(tokenRes.body),
      };
    }
    try {
      upstreamResp = await performUpstreamCall(tokenRes.body.access_token);
    } catch (err) {
      return {
        status: 502,
        body: { error: sanitizeErrorMessage(err, 'Failed to contact Google Workspace API.') },
      };
    }
  }

  const contentType = upstreamResp.headers.get('content-type') || '';
  let data: unknown = null;
  if (contentType.includes('application/json')) {
    data = await upstreamResp.json().catch(() => null);
  } else {
    data = (await upstreamResp.text().catch(() => '')).slice(0, 200000);
  }

  return {
    status: upstreamResp.status,
    body: {
      status: upstreamResp.status,
      ok: upstreamResp.ok,
      data,
    },
  };
}

export type WorkspaceServiceName = 'gmail' | 'calendar' | 'tasks';

export interface RequiredScopeInfo {
  service: WorkspaceServiceName;
  requiredScope: string;
  acceptableScopes: string[];
  displayName: string;
}

export function getRequiredScopeForWorkspaceTool(toolName: string): RequiredScopeInfo | null {
  // Gmail tools
  if (
    toolName === 'gmail_search_threads' ||
    toolName === 'gmail_get_thread' ||
    toolName === 'gmail_batch_get_messages' ||
    toolName === 'gmail_read_attachment' ||
    toolName === 'gmail_list_drafts' ||
    toolName === 'gmail_list_labels' ||
    toolName === 'gmail_list_subscriptions'
  ) {
    return {
      service: 'gmail',
      requiredScope: 'https://www.googleapis.com/auth/gmail.readonly',
      acceptableScopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://mail.google.com/',
      ],
      displayName: 'Gmail Read',
    };
  }

  if (
    toolName === 'gmail_compose_email' ||
    toolName === 'gmail_reply_email' ||
    toolName === 'gmail_forward_email' ||
    toolName === 'gmail_create_draft' ||
    toolName === 'gmail_update_draft'
  ) {
    return {
      service: 'gmail',
      requiredScope: 'https://www.googleapis.com/auth/gmail.compose',
      acceptableScopes: [
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://mail.google.com/',
      ],
      displayName: 'Gmail Compose',
    };
  }

  if (
    toolName === 'gmail_modify_thread_labels' ||
    toolName === 'gmail_batch_modify_threads' ||
    toolName === 'gmail_trash_threads' ||
    toolName === 'gmail_mark_spam' ||
    toolName === 'gmail_snooze_threads' ||
    toolName === 'gmail_create_label' ||
    toolName === 'gmail_delete_draft' ||
    toolName === 'gmail_unsubscribe'
  ) {
    return {
      service: 'gmail',
      requiredScope: 'https://www.googleapis.com/auth/gmail.modify',
      acceptableScopes: [
        'https://www.googleapis.com/auth/gmail.modify',
        'https://mail.google.com/',
      ],
      displayName: 'Gmail Modify',
    };
  }

  // Calendar tools
  if (
    toolName === 'calendar_list_calendars' ||
    toolName === 'calendar_list_events' ||
    toolName === 'calendar_get_event' ||
    toolName === 'calendar_find_free_slots'
  ) {
    return {
      service: 'calendar',
      requiredScope: 'https://www.googleapis.com/auth/calendar.readonly',
      acceptableScopes: [
        'https://www.googleapis.com/auth/calendar.readonly',
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/calendar',
      ],
      displayName: 'Google Calendar Read',
    };
  }

  if (
    toolName === 'calendar_create_event' ||
    toolName === 'calendar_update_event' ||
    toolName === 'calendar_respond_to_event' ||
    toolName === 'calendar_delete_event'
  ) {
    return {
      service: 'calendar',
      requiredScope: 'https://www.googleapis.com/auth/calendar.events',
      acceptableScopes: [
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/calendar',
      ],
      displayName: 'Google Calendar Events',
    };
  }

  // Tasks tools
  if (
    toolName === 'tasks_list_tasklists' ||
    toolName === 'tasks_list_tasks' ||
    toolName === 'tasks_create_task' ||
    toolName === 'tasks_update_task' ||
    toolName === 'tasks_complete_task' ||
    toolName === 'tasks_delete_task'
  ) {
    return {
      service: 'tasks',
      requiredScope: 'https://www.googleapis.com/auth/tasks',
      acceptableScopes: [
        'https://www.googleapis.com/auth/tasks',
        'https://www.googleapis.com/auth/tasks.readonly',
      ],
      displayName: 'Google Tasks',
    };
  }

  return null;
}

export async function checkPreflightToolScope(
  deps: WorkspaceServerDeps,
  userId: string,
  toolName: string
): Promise<{
  allowed: boolean;
  needsReconnect?: boolean;
  service?: WorkspaceServiceName;
  requiredScope?: string;
  message?: string;
}> {
  const scopeInfo = getRequiredScopeForWorkspaceTool(toolName);
  if (!scopeInfo) return { allowed: true };

  const tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, {
    userId,
    forceRefresh: false,
  });

  const svcName = scopeInfo.service.charAt(0).toUpperCase() + scopeInfo.service.slice(1);

  if (tokenRes.status === 404) {
    return {
      allowed: false,
      needsReconnect: true,
      service: scopeInfo.service,
      requiredScope: scopeInfo.requiredScope,
      message: `Google Workspace is not connected. Reconnect Google ${svcName} to continue.`,
    };
  }

  if (tokenRes.status === 401 || tokenRes.body?.needsReconnect) {
    return {
      allowed: false,
      needsReconnect: true,
      service: scopeInfo.service,
      requiredScope: scopeInfo.requiredScope,
      message: `Google Workspace access has expired or was revoked. Reconnect Google ${svcName} with one click.`,
    };
  }

  if (tokenRes.status !== 200 || !Array.isArray(tokenRes.body?.scopes)) {
    return {
      allowed: false,
      needsReconnect: true,
      service: scopeInfo.service,
      requiredScope: scopeInfo.requiredScope,
      message: `Could not verify Google Workspace permissions. Please reconnect your account.`,
    };
  }

  const userScopes = (tokenRes.body.scopes as string[]).map((s) => s.trim().toLowerCase());
  const hasScope = scopeInfo.acceptableScopes.some((req) =>
    userScopes.includes(req.toLowerCase())
  );

  if (!hasScope) {
    return {
      allowed: false,
      needsReconnect: false,
      service: scopeInfo.service,
      requiredScope: scopeInfo.requiredScope,
      message: `Additional Google ${svcName} permission (${scopeInfo.displayName}) is required to run this action.`,
    };
  }

  return { allowed: true };
}

