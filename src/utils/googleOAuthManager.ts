import { getSupabaseClient, loadAuthConfig } from '../services/supabaseClient.ts';
import { getSafeSessionStorage, removeSafeStorageItem } from './safeStorage.ts';

export type GoogleWorkspaceServiceId = 'gmail' | 'calendar' | 'tasks' | 'drive' | 'contacts';

export interface ServiceScopeDefinition {
  id: GoogleWorkspaceServiceId;
  name: string;
  category: 'Communication' | 'Productivity' | 'Storage' | 'People';
  description: string;
  scopes: string[];
}

export const GMAIL_MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

export const GOOGLE_WORKSPACE_SERVICES: Record<GoogleWorkspaceServiceId, ServiceScopeDefinition> = {
  gmail: {
    id: 'gmail',
    name: 'Gmail',
    category: 'Communication',
    description:
      'Read full email threads, compose replies/forwards, manage drafts, organize labels, snooze, and unsubscribe.',
    scopes: [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/gmail.modify',
    ],
  },
  calendar: {
    id: 'calendar',
    name: 'Google Calendar',
    category: 'Productivity',
    description: 'Sync scheduled events, sleep routines, study blocks, and reminders.',
    scopes: [
      'https://www.googleapis.com/auth/calendar.readonly',
      'https://www.googleapis.com/auth/calendar.events',
    ],
  },
  tasks: {
    id: 'tasks',
    name: 'Google Tasks',
    category: 'Productivity',
    description: 'Track daily user to-dos, priorities, and companion-assigned quests.',
    scopes: ['https://www.googleapis.com/auth/tasks'],
  },
  drive: {
    id: 'drive',
    name: 'Google Drive',
    category: 'Storage',
    description: 'Access read-only context documents, mind map notes, and lorebooks.',
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  },
  contacts: {
    id: 'contacts',
    name: 'Google Contacts',
    category: 'People',
    description: 'Identify real-world friends and colleagues mentioned in conversations.',
    scopes: ['https://www.googleapis.com/auth/contacts.readonly'],
  },
};

export const ALL_GOOGLE_WORKSPACE_SCOPES: string[] = Object.values(GOOGLE_WORKSPACE_SERVICES).flatMap(
  (s) => s.scopes
);

export const TOKEN_REFRESH_BUFFER_MS = 60_000;

export class WorkspaceReconnectRequiredError extends Error {
  readonly code = 'invalid_grant';
  readonly needsReconnect = true;

  constructor(
    message = 'Google Workspace access was revoked or expired. Reconnect your Google account with one click.'
  ) {
    super(message);
    this.name = 'WorkspaceReconnectRequiredError';
  }
}

// Diagnostic log entry
export interface OAuthDiagnosticEntry {
  id: string;
  timestamp: string;
  type: 'oauth_init' | 'oauth_success' | 'oauth_error' | 'token_revoke' | 'api_call' | 'api_error';
  service?: GoogleWorkspaceServiceId | 'batch';
  message: string;
  statusCode?: number;
  scopes?: string[];
  payload?: unknown;
}

export interface GoogleOAuthState {
  accessToken: string | null;
  expiresAt: number | null; // epoch ms
  grantedScopes: string[];
  isRequesting: boolean;
  isHydrating: boolean;
  hasStoredConnection: boolean;
  needsReconnect: boolean;
  lastError: string | null;
}

export interface GoogleTokenResponse {
  access_token: string;
  expires_in: number | string;
  scope: string;
  token_type: string;
  error?: string;
  error_description?: string;
  error_uri?: string;
}

export interface GoogleCodeResponse {
  code?: string;
  scope?: string;
  state?: string;
  error?: string;
  error_description?: string;
  error_uri?: string;
}

interface ServerWorkspaceExchangeResponse {
  connected?: boolean;
  refreshed?: boolean;
  disconnected?: boolean;
  needsReconnect?: boolean;
  code?: string;
  error?: string;
  expires_at?: string;
  expires_in?: number;
  scopes?: string[];
}

// Clean up any legacy sessionStorage token cache on load
const LEGACY_GIS_STORAGE_KEY = 'soul_engine_gis_session';
removeSafeStorageItem(getSafeSessionStorage(), LEGACY_GIS_STORAGE_KEY);

function createInitialOAuthState(): GoogleOAuthState {
  return {
    accessToken: null,
    expiresAt: null,
    grantedScopes: [],
    isRequesting: false,
    isHydrating: false,
    hasStoredConnection: false,
    needsReconnect: false,
    lastError: null,
  };
}

let oauthState: GoogleOAuthState = createInitialOAuthState();
const diagnosticLogs: OAuthDiagnosticEntry[] = [];
const stateListeners = new Set<(state: GoogleOAuthState) => void>();
const logListeners = new Set<(logs: OAuthDiagnosticEntry[]) => void>();

let inFlightTokenPromise: Promise<GoogleTokenResponse> | null = null;
let inFlightForceRefresh = false;
let inFlightHydrationPromise: Promise<boolean> | null = null;
let inFlightHydrationUserId: string | null = null;

function notifyState() {
  stateListeners.forEach((cb) => {
    try {
      cb({ ...oauthState });
    } catch (e) {
      console.error('OAuth state listener error:', e);
    }
  });
}

function notifyLogs() {
  logListeners.forEach((cb) => {
    try {
      cb([...diagnosticLogs]);
    } catch (e) {
      console.error('OAuth log listener error:', e);
    }
  });
}

export function addDiagnosticLog(entry: Omit<OAuthDiagnosticEntry, 'id' | 'timestamp'>) {
  const newEntry: OAuthDiagnosticEntry = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toLocaleTimeString(),
    ...entry,
  };
  diagnosticLogs.unshift(newEntry);
  if (diagnosticLogs.length > 50) {
    diagnosticLogs.length = 50;
  }
  notifyLogs();
}

export function getDiagnosticLogs(): OAuthDiagnosticEntry[] {
  return [...diagnosticLogs];
}

export function clearDiagnosticLogs(): void {
  diagnosticLogs.length = 0;
  notifyLogs();
}

export function subscribeOAuthState(cb: (state: GoogleOAuthState) => void): () => void {
  stateListeners.add(cb);
  cb({ ...oauthState });
  return () => {
    stateListeners.delete(cb);
  };
}

export function subscribeOAuthLogs(cb: (logs: OAuthDiagnosticEntry[]) => void): () => void {
  logListeners.add(cb);
  cb([...diagnosticLogs]);
  return () => {
    logListeners.delete(cb);
  };
}

export function getGoogleOAuthState(): GoogleOAuthState {
  return { ...oauthState };
}

// Official GIS Script Loader
let gisScriptPromise: Promise<void> | null = null;

export function loadGoogleIdentityServicesScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();

  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }

  if (gisScriptPromise) {
    return gisScriptPromise;
  }

  gisScriptPromise = new Promise((resolve, reject) => {
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );

    if (existingScript) {
      if (window.google?.accounts?.oauth2) {
        resolve();
        return;
      }
      existingScript.addEventListener('load', () => resolve());
      existingScript.addEventListener('error', () => {
        gisScriptPromise = null;
        reject(new Error('Failed to load Google Identity Services SDK.'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      addDiagnosticLog({
        type: 'oauth_init',
        message: 'Google Identity Services (GSI) script loaded successfully.',
      });
      resolve();
    };
    script.onerror = () => {
      gisScriptPromise = null;
      const err = new Error('Failed to load Google Identity Services SDK from accounts.google.com.');
      addDiagnosticLog({
        type: 'oauth_error',
        statusCode: 0,
        message: 'Google Identity Services script network error.',
        payload: err.message,
      });
      reject(err);
    };
    document.head.appendChild(script);
  });

  return gisScriptPromise;
}

// Verification helper
export function checkHasGrantedScopes(
  tokenResponse: GoogleTokenResponse | null,
  scopesToCheck: string[]
): boolean {
  if (!tokenResponse) {
    return scopesToCheck.every((s) => oauthState.grantedScopes.includes(s));
  }

  if (
    tokenResponse.access_token &&
    typeof window !== 'undefined' &&
    window.google?.accounts?.oauth2?.hasGrantedAllScopes
  ) {
    try {
      const [first, ...rest] = scopesToCheck;
      if (!first) return true;
      return window.google.accounts.oauth2.hasGrantedAllScopes(tokenResponse, first, ...rest);
    } catch {
      // fallback to manual string check
    }
  }

  const responseScopes = (tokenResponse.scope || '').split(/\s+/).filter(Boolean);
  return scopesToCheck.every((s) => responseScopes.includes(s));
}

export function getServiceConnectionStatus(
  serviceId: GoogleWorkspaceServiceId
): 'connected' | 'partial' | 'disconnected' {
  const service = GOOGLE_WORKSPACE_SERVICES[serviceId];
  if (!service) return 'disconnected';

  const hasActiveStoredSession = oauthState.hasStoredConnection && !oauthState.needsReconnect;
  if (!hasActiveStoredSession) {
    return 'disconnected';
  }

  const granted = new Set(oauthState.grantedScopes);
  const matching = service.scopes.filter((s) => granted.has(s));

  if (matching.length === service.scopes.length) {
    return 'connected';
  }
  if (matching.length > 0) {
    return 'partial';
  }
  return 'disconnected';
}

export function getAllServicesConnectionStatus(): Record<
  GoogleWorkspaceServiceId,
  'connected' | 'partial' | 'disconnected'
> {
  return {
    gmail: getServiceConnectionStatus('gmail'),
    calendar: getServiceConnectionStatus('calendar'),
    tasks: getServiceConnectionStatus('tasks'),
    drive: getServiceConnectionStatus('drive'),
    contacts: getServiceConnectionStatus('contacts'),
  };
}

async function getActiveSupabaseSession(
  overrideUserId?: string,
  overrideJwt?: string
): Promise<{ userId: string; jwt: string } | null> {
  if (overrideUserId && overrideJwt) {
    return { userId: overrideUserId, jwt: overrideJwt };
  }

  const client = getSupabaseClient();
  if (!client) {
    return null;
  }

  try {
    const { data, error } = await client.auth.getSession();
    if (error || !data?.session?.access_token || !data.session.user?.id) {
      return null;
    }
    return {
      userId: data.session.user.id,
      jwt: data.session.access_token,
    };
  } catch {
    return null;
  }
}

async function checkStoredWorkspaceRow(userId: string): Promise<{
  exists: boolean;
  scopes: string[];
  expiresAt: string | null;
  tableMissing?: boolean;
} | null> {
  const client = getSupabaseClient();
  if (!client) return null;

  try {
    const { data, error } = await client
      .from('google_workspace_tokens')
      .select('user_id, expires_at, scopes, updated_at')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      const code = String((error as { code?: string }).code || '');
      const msg = String(error.message || '').toLowerCase();
      if (
        code === '42P01' ||
        code === 'PGRST205' ||
        msg.includes('could not find the table') ||
        msg.includes('does not exist')
      ) {
        return { exists: false, scopes: [], expiresAt: null, tableMissing: true };
      }
      return null;
    }

    if (!data) {
      return { exists: false, scopes: [], expiresAt: null };
    }

    const row = data as {
      user_id?: string;
      expires_at?: string;
      scopes?: string[];
    };

    return {
      exists: Boolean(row.user_id),
      scopes: Array.isArray(row.scopes) ? row.scopes : [],
      expiresAt: typeof row.expires_at === 'string' ? row.expires_at : null,
    };
  } catch {
    return null;
  }
}

// Fetch or refresh cached server-side Workspace access token
export async function fetchWorkspaceTokenFromServer(options?: {
  forceRefresh?: boolean;
  jwt?: string;
}): Promise<GoogleTokenResponse> {
  const forceRefresh = Boolean(options?.forceRefresh);

  if (inFlightTokenPromise && (!forceRefresh || inFlightForceRefresh)) {
    return inFlightTokenPromise;
  }

  const run = (async (): Promise<GoogleTokenResponse> => {
    const jwt =
      options?.jwt || (await getActiveSupabaseSession())?.jwt || '';

    if (!jwt) {
      throw new Error(
        'Sign in to your Soul Engine account to retrieve your persisted Google Workspace token.'
      );
    }

    const resp = await fetch('/api/google/workspace/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify({ forceRefresh }),
    });

    let data: ServerWorkspaceExchangeResponse = {};
    try {
      data = (await resp.json()) as ServerWorkspaceExchangeResponse;
    } catch {
      data = {};
    }

    if (
      resp.status === 401 &&
      (data.code === 'invalid_grant' || data.needsReconnect || data.disconnected)
    ) {
      const reconnectMsg =
        data.error ||
        'Google Workspace access was revoked or expired. Reconnect your Google account with one click.';
      oauthState = {
        ...oauthState,
        accessToken: null,
        expiresAt: null,
        grantedScopes: [],
        hasStoredConnection: false,
        needsReconnect: true,
        lastError: reconnectMsg,
      };
      notifyState();

      addDiagnosticLog({
        type: 'oauth_error',
        service: 'batch',
        statusCode: 401,
        message: reconnectMsg,
        payload: data,
      });

      throw new WorkspaceReconnectRequiredError(reconnectMsg);
    }

    if (resp.status === 404 || data.code === 'not_connected') {
      const notConnectedMsg =
        data.error || 'No stored Google Workspace connection found for this account.';
      oauthState = {
        ...oauthState,
        accessToken: null,
        expiresAt: null,
        grantedScopes: [],
        hasStoredConnection: false,
        needsReconnect: false,
        lastError: null,
      };
      notifyState();
      throw new Error(notConnectedMsg);
    }

    if (!resp.ok || !data.connected) {
      const errMsg =
        data.error || `Failed to refresh Google Workspace token (HTTP ${resp.status}).`;
      oauthState = {
        ...oauthState,
        accessToken: null,
        lastError: errMsg,
      };
      notifyState();

      addDiagnosticLog({
        type: 'oauth_error',
        service: 'batch',
        statusCode: resp.status,
        message: errMsg,
        payload: data,
      });

      throw new Error(errMsg);
    }

    const expiresAtMs = data.expires_at
      ? new Date(data.expires_at).getTime()
      : Date.now() + (Number(data.expires_in) || 3600) * 1000;
    const validExpiresAt = Number.isFinite(expiresAtMs) ? expiresAtMs : Date.now() + 3600 * 1000;
    const expiresInSec = Math.max(1, Math.floor((validExpiresAt - Date.now()) / 1000));
    const scopes =
      Array.isArray(data.scopes) && data.scopes.length > 0
        ? Array.from(new Set(data.scopes))
        : oauthState.grantedScopes;

    oauthState = {
      ...oauthState,
      accessToken: null,
      expiresAt: validExpiresAt,
      grantedScopes: scopes,
      hasStoredConnection: true,
      needsReconnect: false,
      lastError: null,
    };
    notifyState();

    addDiagnosticLog({
      type: 'oauth_success',
      service: 'batch',
      statusCode: 200,
      message: data.refreshed
        ? `Silently refreshed Google Workspace token on server. Expires in ${expiresInSec}s.`
        : `Verified active Google Workspace session via server vault. Expires in ${expiresInSec}s.`,
      scopes,
      payload: {
        refreshed: Boolean(data.refreshed),
        expiresAt: new Date(validExpiresAt).toISOString(),
      },
    });

    return {
      access_token: '',
      expires_in: expiresInSec,
      scope: scopes.join(' '),
      token_type: 'Bearer',
    };
  })();

  inFlightTokenPromise = run;
  inFlightForceRefresh = forceRefresh;
  try {
    return await run;
  } finally {
    if (inFlightTokenPromise === run) {
      inFlightTokenPromise = null;
      inFlightForceRefresh = false;
    }
  }
}

// Silent boot / session restore check: calls /api/google/workspace/token when a stored row exists
export async function hydrateGoogleWorkspaceConnection(
  userId?: string,
  supabaseJwt?: string
): Promise<boolean> {
  const session = await getActiveSupabaseSession(userId, supabaseJwt);
  if (!session) {
    return false;
  }

  if (inFlightHydrationPromise && inFlightHydrationUserId === session.userId) {
    return inFlightHydrationPromise;
  }

  const run = (async (): Promise<boolean> => {
    oauthState = {
      ...oauthState,
      isHydrating: true,
    };
    notifyState();

    try {
      const client = getSupabaseClient();
      if (client) {
        const storedRow = await checkStoredWorkspaceRow(session.userId);
        if (storedRow && !storedRow.exists) {
          oauthState = {
            ...oauthState,
            accessToken: null,
            expiresAt: null,
            grantedScopes: [],
            hasStoredConnection: false,
            needsReconnect: false,
          };
          notifyState();
          return false;
        }

        if (storedRow?.exists) {
          oauthState = {
            ...oauthState,
            hasStoredConnection: true,
            grantedScopes:
              oauthState.grantedScopes.length > 0 ? oauthState.grantedScopes : storedRow.scopes,
          };
          notifyState();
        }
      }

      await fetchWorkspaceTokenFromServer({ jwt: session.jwt });
      return true;
    } catch (err) {
      if (err instanceof WorkspaceReconnectRequiredError) {
        return false;
      }
      const msg = (err as Error).message || '';
      if (!msg.toLowerCase().includes('not connected')) {
        addDiagnosticLog({
          type: 'oauth_error',
          service: 'batch',
          message: `Background Workspace hydration check did not restore token: ${msg}`,
        });
      }
      return false;
    } finally {
      oauthState = {
        ...oauthState,
        isHydrating: false,
      };
      notifyState();
    }
  })();

  inFlightHydrationPromise = run;
  inFlightHydrationUserId = session.userId;
  try {
    return await run;
  } finally {
    if (inFlightHydrationPromise === run) {
      inFlightHydrationPromise = null;
      inFlightHydrationUserId = null;
    }
  }
}

// Request Google Authorization Code using GIS initCodeClient (popup + offline consent)
// and exchange it server-side at POST /api/google/workspace/exchange
export async function requestGoogleAccessToken(options: {
  scopes: string[];
  serviceId?: GoogleWorkspaceServiceId | 'batch';
  prompt?: string;
}): Promise<GoogleTokenResponse> {
  const session = await getActiveSupabaseSession();
  if (!session) {
    const errorMsg =
      'Please sign in to your Soul Engine account first so Google Workspace refresh tokens can be saved securely.';
    oauthState = {
      ...oauthState,
      lastError: errorMsg,
    };
    notifyState();
    addDiagnosticLog({
      type: 'oauth_error',
      service: options.serviceId,
      statusCode: 401,
      message: errorMsg,
    });
    throw new Error(errorMsg);
  }

  await loadGoogleIdentityServicesScript();

  const authConfig = loadAuthConfig();
  const clientId = authConfig.googleClientId;

  if (!clientId || clientId.includes('YOUR_CLIENT_ID')) {
    const errorMsg = 'Google Client ID is missing. Please configure it in API & OAuth Settings.';
    addDiagnosticLog({
      type: 'oauth_error',
      service: options.serviceId,
      message: errorMsg,
      statusCode: 400,
    });
    throw new Error(errorMsg);
  }

  const scopesToRequest = Array.from(
    new Set([...oauthState.grantedScopes, ...options.scopes].filter(Boolean))
  );

  oauthState = {
    ...oauthState,
    isRequesting: true,
    lastError: null,
  };
  notifyState();

  let oauthInitState = '';
  try {
    const initResp = await fetch('/api/google/workspace/oauth/init', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.jwt}`,
      },
      body: JSON.stringify({}),
    });
    const initData = (await initResp.json().catch(() => ({}))) as {
      state?: string;
      error?: string;
    };
    if (!initResp.ok || !initData.state) {
      throw new Error(initData.error || 'Could not initiate secure Google OAuth session.');
    }
    oauthInitState = initData.state;
  } catch (initErr) {
    const errMsg = (initErr as Error).message || 'Could not initiate secure Google OAuth session.';
    oauthState = {
      ...oauthState,
      isRequesting: false,
      lastError: errMsg,
    };
    notifyState();
    addDiagnosticLog({
      type: 'oauth_error',
      service: options.serviceId,
      message: errMsg,
    });
    throw new Error(errMsg);
  }

  addDiagnosticLog({
    type: 'oauth_init',
    service: options.serviceId,
    message: `Initiating Google Authorization Code flow (offline) for ${options.serviceId || 'scopes'}.`,
    scopes: scopesToRequest,
    payload: {
      clientId,
      ux_mode: 'popup',
      access_type: 'offline',
      prompt: options.prompt || 'consent',
      origin: typeof window !== 'undefined' ? window.location.origin : '',
    },
  });

  return new Promise((resolve, reject) => {
    try {
      if (typeof window === 'undefined' || !window.google?.accounts?.oauth2) {
        throw new Error('Google Identity Services SDK is not loaded.');
      }

      if (typeof window.google.accounts.oauth2.initCodeClient !== 'function') {
        throw new Error('Google Identity Services initCodeClient API is unavailable.');
      }

      const codeClient = window.google.accounts.oauth2.initCodeClient({
        client_id: clientId,
        scope: scopesToRequest.join(' '),
        ux_mode: 'popup',
        access_type: 'offline',
        prompt: options.prompt ?? 'consent',
        include_granted_scopes: true,
        state: oauthInitState,
        callback: async (codeResp: GoogleCodeResponse) => {
          if (codeResp.error || !codeResp.code) {
            oauthState = {
              ...oauthState,
              isRequesting: false,
            };
            const err = new Error(
              `Google OAuth Error [${codeResp.error || 'missing_code'}]: ${
                codeResp.error_description || 'Consent refused or popup closed before code return'
              }`
            );
            oauthState.lastError = err.message;
            notifyState();

            addDiagnosticLog({
              type: 'oauth_error',
              service: options.serviceId,
              message: err.message,
              payload: codeResp,
            });
            reject(err);
            return;
          }

          try {
            const exchangeResp = await fetch('/api/google/workspace/exchange', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${session.jwt}`,
              },
              body: JSON.stringify({
                code: codeResp.code,
                scopes: scopesToRequest,
                redirectUri: 'postmessage',
                state: codeResp.state || oauthInitState,
              }),
            });

            let exchangeData: ServerWorkspaceExchangeResponse = {};
            try {
              exchangeData = (await exchangeResp.json()) as ServerWorkspaceExchangeResponse;
            } catch {
              exchangeData = {};
            }

            if (!exchangeResp.ok || !exchangeData.connected) {
              const errMsg =
                exchangeData.error ||
                `Backend Google code exchange failed (HTTP ${exchangeResp.status}).`;
              oauthState = {
                ...oauthState,
                isRequesting: false,
                lastError: errMsg,
              };
              notifyState();

              addDiagnosticLog({
                type: 'oauth_error',
                service: options.serviceId,
                statusCode: exchangeResp.status,
                message: errMsg,
                payload: exchangeData,
              });
              reject(new Error(errMsg));
              return;
            }

            const expiresAtMs = exchangeData.expires_at
              ? new Date(exchangeData.expires_at).getTime()
              : Date.now() + (Number(exchangeData.expires_in) || 3600) * 1000;
            const validExpiresAt = Number.isFinite(expiresAtMs)
              ? expiresAtMs
              : Date.now() + 3600 * 1000;
            const expiresInSec = Math.max(1, Math.floor((validExpiresAt - Date.now()) / 1000));
            const verifiedScopes =
              Array.isArray(exchangeData.scopes) && exchangeData.scopes.length > 0
                ? Array.from(new Set(exchangeData.scopes))
                : scopesToRequest;

            oauthState = {
              ...oauthState,
              accessToken: null,
              expiresAt: validExpiresAt,
              grantedScopes: verifiedScopes,
              isRequesting: false,
              hasStoredConnection: true,
              needsReconnect: false,
              lastError: null,
            };
            notifyState();

            addDiagnosticLog({
              type: 'oauth_success',
              service: options.serviceId,
              statusCode: 200,
              message: `Offline Workspace authorization saved on server. Session active for ${expiresInSec}s.`,
              scopes: verifiedScopes,
              payload: {
                expiresAt: new Date(validExpiresAt).toISOString(),
                allGrantedCount: verifiedScopes.length,
              },
            });

            resolve({
              access_token: '',
              expires_in: expiresInSec,
              scope: verifiedScopes.join(' '),
              token_type: 'Bearer',
            });
          } catch (exchangeErr) {
            const err = exchangeErr as Error;
            oauthState = {
              ...oauthState,
              isRequesting: false,
              lastError: err.message,
            };
            notifyState();

            addDiagnosticLog({
              type: 'oauth_error',
              service: options.serviceId,
              message: `Server code exchange network error: ${err.message}`,
            });
            reject(err);
          }
        },
        error_callback: (error: unknown) => {
          const err = new Error(
            typeof error === 'object' && error && 'message' in error
              ? String((error as { message: string }).message)
              : 'Google OAuth initialization failed.'
          );
          oauthState = {
            ...oauthState,
            isRequesting: false,
            lastError: err.message,
          };
          notifyState();

          addDiagnosticLog({
            type: 'oauth_error',
            service: options.serviceId,
            message: err.message,
            payload: error,
          });
          reject(err);
        },
      });

      codeClient.requestCode();
    } catch (err) {
      const error = err as Error;
      oauthState = {
        ...oauthState,
        isRequesting: false,
        lastError: error.message,
      };
      notifyState();

      addDiagnosticLog({
        type: 'oauth_error',
        service: options.serviceId,
        message: error.message,
      });
      reject(error);
    }
  });
}

// Authorize individual service
export async function authorizeGoogleService(serviceId: GoogleWorkspaceServiceId): Promise<boolean> {
  const service = GOOGLE_WORKSPACE_SERVICES[serviceId];
  if (!service) throw new Error(`Unknown Google Workspace service: ${serviceId}`);

  const tokenResp = await requestGoogleAccessToken({
    scopes: service.scopes,
    serviceId,
    prompt: 'consent',
  });

  return checkHasGrantedScopes(tokenResp, service.scopes);
}

// Incremental scope upgrade for Gmail modify operations (triggered only when needed)
export async function grantAdditionalGmailScopes(
  extraScopes: string[] = [GMAIL_MODIFY_SCOPE]
): Promise<boolean> {
  return grantAdditionalWorkspaceScopes('gmail', extraScopes);
}

export async function grantAdditionalWorkspaceScopes(
  serviceId: GoogleWorkspaceServiceId,
  extraScopes: string[]
): Promise<boolean> {
  const baseScopes = GOOGLE_WORKSPACE_SERVICES[serviceId]?.scopes || [];
  const requested = Array.from(new Set([...baseScopes, ...extraScopes].filter(Boolean)));
  const tokenResp = await requestGoogleAccessToken({
    scopes: requested,
    serviceId,
    prompt: 'consent',
  });
  return checkHasGrantedScopes(tokenResp, extraScopes);
}

// Authorize all Google Workspace services in batch
export async function authorizeAllGoogleWorkspace(): Promise<Record<GoogleWorkspaceServiceId, boolean>> {
  const tokenResp = await requestGoogleAccessToken({
    scopes: ALL_GOOGLE_WORKSPACE_SCOPES,
    serviceId: 'batch',
    prompt: 'consent',
  });

  const results: Record<string, boolean> = {};
  for (const [id, s] of Object.entries(GOOGLE_WORKSPACE_SERVICES)) {
    results[id] = checkHasGrantedScopes(tokenResp, s.scopes);
  }

  return results as Record<GoogleWorkspaceServiceId, boolean>;
}

// Disconnect / Revoke stored Google OAuth tokens on server and clear local metadata
export async function revokeGoogleAccessToken(token?: string): Promise<void> {
  if (token) {
    try {
      await loadGoogleIdentityServicesScript();
      if (typeof window !== 'undefined' && window.google?.accounts?.oauth2?.revoke) {
        await new Promise<void>((resolve) => {
          try {
            window.google!.accounts.oauth2.revoke(token, () => {
              resolve();
            });
          } catch {
            resolve();
          }
        });
      }
    } catch {
      // ignore script failure during revoke
    }
  }

  const session = await getActiveSupabaseSession();
  if (session) {
    try {
      const resp = await fetch('/api/google/workspace/token', {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${session.jwt}`,
        },
      });
      if (!resp.ok) {
        const client = getSupabaseClient();
        await client?.from('google_workspace_tokens').delete().eq('user_id', session.userId);
      }
    } catch {
      const client = getSupabaseClient();
      await client?.from('google_workspace_tokens').delete().eq('user_id', session.userId);
    }
  }

  addDiagnosticLog({
    type: 'token_revoke',
    message: 'Disconnected Google Workspace and revoked stored server tokens.',
  });

  clearGoogleTokens();
}

export function clearGoogleTokens(): void {
  oauthState = createInitialOAuthState();
  inFlightTokenPromise = null;
  inFlightForceRefresh = false;
  inFlightHydrationPromise = null;
  inFlightHydrationUserId = null;

  removeSafeStorageItem(getSafeSessionStorage(), LEGACY_GIS_STORAGE_KEY);
  notifyState();
}

// Ensure active server-side Workspace session & required scopes (no raw tokens in client memory)
export async function ensureGoogleWorkspaceConnection(
  requiredScopes?: string[],
  options?: { allowInteractivePopup?: boolean }
): Promise<boolean> {
  const allowInteractivePopup = options?.allowInteractivePopup !== false;
  const session = await getActiveSupabaseSession();
  if (!session) {
    throw new Error('Sign in to your Soul Engine account to use Google Workspace integrations.');
  }

  const isExpiringSoon =
    !oauthState.expiresAt || oauthState.expiresAt - Date.now() <= TOKEN_REFRESH_BUFFER_MS;
  const missingScopes = requiredScopes
    ? requiredScopes.filter((s) => !oauthState.grantedScopes.includes(s))
    : [];

  if (
    oauthState.hasStoredConnection &&
    !oauthState.needsReconnect &&
    !isExpiringSoon &&
    missingScopes.length === 0
  ) {
    return true;
  }

  let hasStored = oauthState.hasStoredConnection;
  if (!hasStored && !oauthState.needsReconnect) {
    const storedRow = await checkStoredWorkspaceRow(session.userId);
    if (storedRow?.exists) {
      hasStored = true;
      oauthState = {
        ...oauthState,
        hasStoredConnection: true,
        grantedScopes:
          oauthState.grantedScopes.length > 0 ? oauthState.grantedScopes : storedRow.scopes,
      };
      notifyState();
    }
  }

  if (hasStored && !oauthState.needsReconnect) {
    const serverStatus = await fetchWorkspaceTokenFromServer({ jwt: session.jwt });
    const serverScopes = (serverStatus.scope || '').split(/\s+/).filter(Boolean);
    const stillMissing = requiredScopes
      ? requiredScopes.filter((s) => !serverScopes.includes(s))
      : [];

    if (stillMissing.length === 0) {
      return true;
    }

    if (!allowInteractivePopup) {
      throw new Error(
        `Google Workspace is connected, but missing required permission(s): ${stillMissing.join(', ')}`
      );
    }
  }

  if (oauthState.needsReconnect && !allowInteractivePopup) {
    throw new WorkspaceReconnectRequiredError(
      oauthState.lastError ||
        'Google Workspace access was revoked or expired. Reconnect your Google account with one click.'
    );
  }

  if (!allowInteractivePopup) {
    throw new Error(
      'No active Google Workspace connection. Connect Google Workspace in Connected Accounts.'
    );
  }

  const scopesToRequest = Array.from(
    new Set([
      ...oauthState.grantedScopes,
      ...(requiredScopes && requiredScopes.length > 0 ? requiredScopes : ALL_GOOGLE_WORKSPACE_SCOPES),
    ])
  );

  await requestGoogleAccessToken({
    scopes: scopesToRequest,
    prompt: 'consent',
  });
  return true;
}

// Legacy alias retained for callers that trigger interactive consent; never returns raw OAuth tokens
export async function getValidGoogleAccessToken(
  requiredScopes?: string[],
  options?: { allowInteractivePopup?: boolean }
): Promise<string | null> {
  await ensureGoogleWorkspaceConnection(requiredScopes, options);
  return null;
}

// Safe Google API proxy wrapper: executes Workspace requests server-side using stored tokens
// and handles automatic refresh on the backend without exposing raw Google tokens to browser JS.
export async function fetchWithGoogleAuth(
  url: string,
  options: RequestInit = {},
  requiredScopes?: string[],
  authOptions?: { allowInteractivePopup?: boolean }
): Promise<Response> {
  const allowInteractivePopup =
    authOptions?.allowInteractivePopup ?? !oauthState.needsReconnect;
  const session = await getActiveSupabaseSession();
  if (!session) {
    throw new Error('Sign in to your Soul Engine account to use Google Workspace integrations.');
  }

  await ensureGoogleWorkspaceConnection(requiredScopes, { allowInteractivePopup });

  const forwardHeaders: Record<string, string> = {};
  new Headers(options.headers || {}).forEach((value, key) => {
    if (key.toLowerCase() !== 'authorization') {
      forwardHeaders[key] = value;
    }
  });

  let parsedBody: unknown;
  if (typeof options.body === 'string') {
    try {
      parsedBody = JSON.parse(options.body);
    } catch {
      parsedBody = options.body;
    }
  } else if (options.body !== undefined) {
    parsedBody = options.body;
  }

  let proxyResp: Response;
  try {
    proxyResp = await fetch('/api/google/workspace/proxy', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.jwt}`,
      },
      signal: options.signal,
      body: JSON.stringify({
        url,
        method: options.method || 'GET',
        headers: forwardHeaders,
        ...(parsedBody !== undefined ? { body: parsedBody } : {}),
      }),
    });
  } catch (err) {
    addDiagnosticLog({
      type: 'api_error',
      message: `Network error calling Google Workspace proxy for ${url}: ${(err as Error).message}`,
    });
    throw err;
  }

  const payload = (await proxyResp.json().catch(() => ({}))) as {
    status?: number;
    ok?: boolean;
    data?: unknown;
    error?: string;
    code?: string;
    needsReconnect?: boolean;
    disconnected?: boolean;
  };

  if (
    proxyResp.status === 401 &&
    (payload.code === 'invalid_grant' || payload.needsReconnect || payload.disconnected)
  ) {
    const reconnectMsg =
      payload.error ||
      'Google Workspace access was revoked or expired. Reconnect your Google account with one click.';
    oauthState = {
      ...oauthState,
      accessToken: null,
      expiresAt: null,
      grantedScopes: [],
      hasStoredConnection: false,
      needsReconnect: true,
      lastError: reconnectMsg,
    };
    notifyState();
    addDiagnosticLog({
      type: 'oauth_error',
      statusCode: 401,
      message: reconnectMsg,
      payload,
    });
    throw new WorkspaceReconnectRequiredError(reconnectMsg);
  }

  const upstreamStatus = typeof payload.status === 'number' ? payload.status : proxyResp.status;
  const serializedBody =
    payload.data !== undefined
      ? typeof payload.data === 'string'
        ? payload.data
        : JSON.stringify(payload.data)
      : JSON.stringify(payload.error ? { error: payload.error } : {});

  const wrappedResponse = new Response(serializedBody, {
    status: upstreamStatus,
    headers: {
      'Content-Type':
        typeof payload.data === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
    },
  });

  if (!wrappedResponse.ok) {
    addDiagnosticLog({
      type: 'api_error',
      statusCode: wrappedResponse.status,
      message: `Google API HTTP ${wrappedResponse.status} on ${url}.`,
      payload: payload.data ?? payload,
    });
  }

  return wrappedResponse;
}

// Global window type declarations for Google Identity Services
declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initCodeClient: (config: {
            client_id: string;
            scope: string;
            ux_mode?: 'popup' | 'redirect';
            redirect_uri?: string;
            access_type?: 'offline' | 'online';
            prompt?: string;
            include_granted_scopes?: boolean;
            state?: string;
            callback: (response: GoogleCodeResponse) => void;
            error_callback?: (error: unknown) => void;
          }) => {
            requestCode: () => void;
          };
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            include_granted_scopes?: boolean;
            prompt?: string;
            callback: (response: GoogleTokenResponse) => void;
            error_callback?: (error: unknown) => void;
          }) => {
            requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
          };
          hasGrantedAllScopes: (
            tokenResponse: GoogleTokenResponse,
            firstScope: string,
            ...restScopes: string[]
          ) => boolean;
          hasGrantedAnyScope: (
            tokenResponse: GoogleTokenResponse,
            firstScope: string,
            ...restScopes: string[]
          ) => boolean;
          revoke: (accessToken: string, done?: () => void) => void;
        };
      };
    };
  }
}
