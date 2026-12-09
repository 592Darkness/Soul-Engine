import { getSupabaseClient } from './supabaseClient';
import type { LocalNoteFile, ParsedIcsEvent } from '../types/soul';
import { addDiagnosticLog } from '../utils/googleOAuthManager';
import { parseIcsEvents } from '../utils/icsParser';

async function getRequiredAccessToken(): Promise<string> {
  const supabase = getSupabaseClient();
  const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
  const token = data?.session?.access_token;
  if (!token) {
    throw new Error('Sign in to your Soul Engine account first to sync external connectors.');
  }
  return token;
}

// ============================================================================
// 1. External .ics Calendar URL (via backend /api/ics-proxy + RFC 5545 parser)
// ============================================================================
export async function fetchIcsCalendar(url: string): Promise<{
  events: ParsedIcsEvent[];
  syncedAt: number;
}> {
  const cleanUrl = url.trim();
  if (!cleanUrl) {
    throw new Error('Calendar .ics URL is required.');
  }

  addDiagnosticLog({
    type: 'api_call',
    message: `Fetching external .ics feed via /api/ics-proxy: ${cleanUrl}`,
  });

  const jwt = await getRequiredAccessToken();
  const resp = await fetch(`/api/ics-proxy?url=${encodeURIComponent(cleanUrl)}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  });
  const payload = (await resp.json().catch(() => ({}))) as {
    icsText?: string;
    error?: string;
    sizeBytes?: number;
  };

  if (!resp.ok || !payload.icsText) {
    const errMsg = payload.error || `Calendar proxy failed (HTTP ${resp.status}).`;
    addDiagnosticLog({
      type: 'api_error',
      statusCode: resp.status,
      message: errMsg,
      payload,
    });
    throw new Error(errMsg);
  }

  const events = parseIcsEvents(payload.icsText, 30);
  addDiagnosticLog({
    type: 'api_call',
    statusCode: 200,
    message: `Parsed ${events.length} events from .ics calendar feed (${payload.sizeBytes || 0} bytes).`,
  });

  return {
    events,
    syncedAt: Date.now(),
  };
}

// ============================================================================
// 2. GitHub Live Activity (Repos + Public Events with optional PAT)
// ============================================================================
export async function fetchGitHubActivity(
  username: string,
  personalAccessToken?: string
): Promise<{
  repos: Array<{
    name: string;
    description?: string;
    language?: string;
    pushed_at: string;
    html_url: string;
  }>;
  recentEvents: Array<{
    type: string;
    repo: string;
    created_at: string;
  }>;
  syncedAt: number;
}> {
  const cleanUser = username.trim();
  if (!cleanUser) {
    throw new Error('GitHub username is required.');
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  if (personalAccessToken?.trim()) {
    headers.Authorization = `Bearer ${personalAccessToken.trim()}`;
  }

  addDiagnosticLog({
    type: 'api_call',
    message: `Fetching GitHub repositories & activity for @${cleanUser}`,
  });

  const [reposResp, eventsResp] = await Promise.all([
    fetch(`https://api.github.com/users/${encodeURIComponent(cleanUser)}/repos?sort=pushed&per_page=5`, {
      headers,
    }),
    fetch(`https://api.github.com/users/${encodeURIComponent(cleanUser)}/events/public?per_page=10`, {
      headers,
    }),
  ]);

  if (!reposResp.ok) {
    const errBody = await reposResp.json().catch(() => ({ message: reposResp.statusText }));
    const errMsg = `GitHub repos request failed (HTTP ${reposResp.status}): ${
      (errBody as { message?: string }).message || reposResp.statusText
    }`;
    addDiagnosticLog({
      type: 'api_error',
      statusCode: reposResp.status,
      message: errMsg,
      payload: errBody,
    });
    throw new Error(errMsg);
  }

  const rawRepos = (await reposResp.json()) as Array<{
    name: string;
    description?: string | null;
    language?: string | null;
    pushed_at: string;
    html_url: string;
  }>;

  let rawEvents: Array<{
    type?: string;
    repo?: { name?: string };
    created_at?: string;
  }> = [];
  if (eventsResp.ok) {
    rawEvents = (await eventsResp.json().catch(() => [])) as typeof rawEvents;
  } else {
    const evErr = await eventsResp.text().catch(() => '');
    addDiagnosticLog({
      type: 'api_error',
      statusCode: eventsResp.status,
      message: `GitHub public events returned HTTP ${eventsResp.status}`,
      payload: evErr.slice(0, 300),
    });
  }

  const repos = rawRepos.slice(0, 5).map((r) => ({
    name: r.name,
    description: r.description || undefined,
    language: r.language || undefined,
    pushed_at: r.pushed_at,
    html_url: r.html_url,
  }));

  const recentEvents = rawEvents.slice(0, 10).map((e) => ({
    type: e.type || 'Activity',
    repo: e.repo?.name || cleanUser,
    created_at: e.created_at || new Date().toISOString(),
  }));

  addDiagnosticLog({
    type: 'api_call',
    statusCode: 200,
    message: `Synced ${repos.length} GitHub repos and ${recentEvents.length} recent events for @${cleanUser}.`,
  });

  return {
    repos,
    recentEvents,
    syncedAt: Date.now(),
  };
}

// ============================================================================
// 3. Local Notes (.md / .txt via browser FileReader)
// ============================================================================
export function readLocalNoteFile(file: File): Promise<LocalNoteFile> {
  return new Promise((resolve, reject) => {
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.md') && !lowerName.endsWith('.txt') && !lowerName.endsWith('.markdown')) {
      reject(new Error(`Unsupported file "${file.name}". Upload .md or .txt files.`));
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result.slice(0, 40000) : '';
      resolve({
        id: `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        content,
        sizeBytes: file.size,
        lastModified: file.lastModified || Date.now(),
      });
    };
    reader.onerror = () => {
      reject(new Error(`Failed to read local file "${file.name}".`));
    };
    reader.readAsText(file);
  });
}

// ============================================================================
// 4. Custom REST Webhook Connector (via /api/webhook-proxy with optional Bearer)
// ============================================================================
export async function fetchCustomWebhook(
  url: string,
  bearerToken?: string
): Promise<{
  status: number;
  rawText: string;
  syncedAt: number;
}> {
  const cleanUrl = url.trim();
  if (!cleanUrl) {
    throw new Error('Webhook REST URL is required.');
  }

  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
  };
  if (bearerToken?.trim()) {
    headers.Authorization = `Bearer ${bearerToken.trim()}`;
  }

  addDiagnosticLog({
    type: 'api_call',
    message: `Calling custom webhook endpoint via /api/webhook-proxy: ${cleanUrl}`,
  });

  const jwt = await getRequiredAccessToken();
  const resp = await fetch('/api/webhook-proxy', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${jwt}`,
    },
    body: JSON.stringify({
      url: cleanUrl,
      method: 'GET',
      headers,
    }),
  });

  const payload = (await resp.json().catch(() => ({}))) as {
    status?: number;
    ok?: boolean;
    data?: unknown;
    error?: string;
  };

  if (!resp.ok || payload.error) {
    const errMsg = payload.error || `Webhook returned HTTP ${payload.status || resp.status}.`;
    addDiagnosticLog({
      type: 'api_error',
      statusCode: payload.status || resp.status,
      message: errMsg,
      payload,
    });
    throw new Error(errMsg);
  }

  const rawText =
    typeof payload.data === 'string'
      ? payload.data
      : JSON.stringify(payload.data ?? {}, null, 2);

  addDiagnosticLog({
    type: 'api_call',
    statusCode: payload.status || resp.status,
    message: `Custom webhook synced (${rawText.length} chars).`,
  });

  return {
    status: payload.status || resp.status,
    rawText: rawText.slice(0, 20000),
    syncedAt: Date.now(),
  };
}
