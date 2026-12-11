import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_GOOGLE_WORKSPACE_SCOPES,
  GOOGLE_WORKSPACE_SERVICES,
  addDiagnosticLog,
  checkHasGrantedScopes,
  clearDiagnosticLogs,
  clearGoogleTokens,
  fetchWithGoogleAuth,
  getDiagnosticLogs,
  getGoogleOAuthState,
  getServiceConnectionStatus,
  hydrateGoogleWorkspaceConnection,
  requestGoogleAccessToken,
  type GoogleCodeResponse,
  type GoogleTokenResponse,
} from './googleOAuthManager';
import {
  extractUserProfile,
  getAuthConfigWarnings,
  getSupabaseClient,
  isSupabaseConfigured,
  loadAuthConfig,
} from '../services/supabaseClient';
import { getScopedStorageKey } from '../hooks/useSoulEngineStore';

function setupMockSupabaseSession(userId: string, jwt: string, hasStoredRow = true) {
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://unit-test-proj.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test.sig';

  const client = getSupabaseClient() as unknown as {
    auth: { getSession: () => Promise<{ data: { session: { user: { id: string }; access_token: string } }; error: null }> };
    from: (table: string) => {
      select: (cols: string) => {
        eq: (col: string, val: string) => {
          maybeSingle: () => Promise<{
            data: { user_id: string; expires_at: string; scopes: string[]; updated_at: string } | null;
            error: null;
          }>;
        };
      };
      delete: () => {
        eq: (col: string, val: string) => Promise<{ error: null }>;
      };
    };
  };

  const origGetSession = client.auth.getSession.bind(client.auth);
  const origFrom = client.from.bind(client);

  client.auth.getSession = async () => ({
    data: { session: { user: { id: userId }, access_token: jwt } },
    error: null,
  });

  client.from = (table: string) => {
    assert.equal(table, 'google_workspace_tokens');
    return {
      select: (cols: string) => {
        // Must never select '*' or secret columns from the browser client
        assert.ok(!cols.includes('*'));
        assert.ok(!cols.includes('refresh_token'));
        assert.ok(!cols.includes('access_token'));
        return {
          eq: (_col: string, val: string) => ({
            maybeSingle: async () => ({
              data: hasStoredRow
                ? {
                    user_id: val,
                    expires_at: new Date(Date.now() + 3600_000).toISOString(),
                    scopes: ['https://www.googleapis.com/auth/tasks'],
                    updated_at: new Date().toISOString(),
                  }
                : null,
              error: null,
            }),
          }),
        };
      },
      delete: () => ({
        eq: async () => ({ error: null }),
      }),
    };
  };

  return () => {
    client.auth.getSession = origGetSession;
    client.from = origFrom;
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
  };
}

test('Google Workspace service scopes match exact requirements', () => {
  assert.ok(GOOGLE_WORKSPACE_SERVICES.gmail.scopes.includes('https://www.googleapis.com/auth/gmail.modify'));
  assert.ok(GOOGLE_WORKSPACE_SERVICES.gmail.scopes.includes('https://www.googleapis.com/auth/gmail.compose'));
  assert.ok(GOOGLE_WORKSPACE_SERVICES.gmail.scopes.includes('https://www.googleapis.com/auth/gmail.settings.basic'));
  assert.equal(GOOGLE_WORKSPACE_SERVICES.gmail.scopes.includes('https://www.googleapis.com/auth/gmail.readonly'), false);
  assert.deepEqual(GOOGLE_WORKSPACE_SERVICES.calendar.scopes, ['https://www.googleapis.com/auth/calendar']);
  assert.ok(GOOGLE_WORKSPACE_SERVICES.tasks.scopes.includes('https://www.googleapis.com/auth/tasks'));
  assert.ok(GOOGLE_WORKSPACE_SERVICES.drive.scopes.includes('https://www.googleapis.com/auth/drive.readonly'));
  assert.ok(GOOGLE_WORKSPACE_SERVICES.contacts.scopes.includes('https://www.googleapis.com/auth/contacts.readonly'));
  assert.equal(ALL_GOOGLE_WORKSPACE_SCOPES.length, 7);
});

test('checkHasGrantedScopes verifies all required scopes accurately', () => {
  const tokenResp: GoogleTokenResponse = {
    access_token: 'test-access-token',
    expires_in: 3600,
    scope: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar',
    token_type: 'Bearer',
  };

  assert.equal(
    checkHasGrantedScopes(tokenResp, ['https://www.googleapis.com/auth/gmail.modify']),
    true
  );
  assert.equal(
    checkHasGrantedScopes(tokenResp, [
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/gmail.compose',
    ]),
    false
  );
  assert.equal(checkHasGrantedScopes(tokenResp, []), true);
});

test('GIS Authorization Code flow obtains signed state from /api/google/workspace/oauth/init and exchanges via /api/google/workspace/exchange', async () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalFetch = globalThis.fetch;
  const originalClientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';

  const restoreSupabase = setupMockSupabaseSession('user-oauth-1', 'supabase-jwt-123');
  const capturedConfigs: Array<Record<string, unknown>> = [];
  let exchangePayload: Record<string, unknown> = {};
  let exchangeAuthHeader = '';

  (globalThis as Record<string, unknown>).window = {
    location: { origin: 'https://soul-engine.example' },
    google: {
      accounts: {
        oauth2: {
          initCodeClient: (cfg: {
            ux_mode?: string;
            access_type?: string;
            prompt?: string;
            include_granted_scopes?: boolean;
            state?: string;
            callback: (resp: GoogleCodeResponse) => void;
          }) => {
            capturedConfigs.push(cfg as unknown as Record<string, unknown>);
            return {
              requestCode: () => {
                cfg.callback({
                  code: '4/0AcvDMr-auth-code',
                  scope: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/tasks',
                  state: cfg.state,
                });
              },
            };
          },
          initTokenClient: () => {
            throw new Error('Should not use implicit initTokenClient');
          },
          hasGrantedAllScopes: (resp: GoogleTokenResponse, first: string, ...rest: string[]) => {
            const set = new Set(resp.scope.split(/\s+/).filter(Boolean));
            return [first, ...rest].every((s) => set.has(s));
          },
          hasGrantedAnyScope: () => true,
          revoke: (_t: string, done?: () => void) => done?.(),
        },
      },
    },
  };

  let initPayload: Record<string, unknown> = {};
  globalThis.fetch = (async (url, init) => {
    if (url === '/api/google/workspace/oauth/init') {
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer supabase-jwt-123');
      initPayload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          state: 'signed-state-1',
          expiresAt: Date.now() + 600_000,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    assert.equal(url, '/api/google/workspace/exchange');
    exchangeAuthHeader = new Headers(init?.headers).get('Authorization') || '';
    exchangePayload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        connected: true,
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        expires_in: 3600,
        scopes: [
          'https://www.googleapis.com/auth/gmail.modify',
          'https://www.googleapis.com/auth/tasks',
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    clearGoogleTokens();
    const resp = await requestGoogleAccessToken({
      scopes: [
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.settings.basic',
        'https://www.googleapis.com/auth/tasks',
      ],
      serviceId: 'batch',
    });

    assert.equal(initPayload.access_type, 'offline');
    assert.equal(initPayload.prompt, 'consent');
    assert.equal(initPayload.include_granted_scopes, true);
    assert.ok(Array.isArray(initPayload.scopes));
    assert.equal(capturedConfigs[0]?.ux_mode, 'popup');
    assert.equal(capturedConfigs[0]?.access_type, 'offline');
    assert.equal(capturedConfigs[0]?.prompt, 'consent');
    assert.equal(capturedConfigs[0]?.include_granted_scopes, true);
    assert.equal(capturedConfigs[0]?.state, 'signed-state-1');
    assert.equal(exchangeAuthHeader, 'Bearer supabase-jwt-123');
    assert.equal(exchangePayload.code, '4/0AcvDMr-auth-code');
    assert.equal(exchangePayload.redirectUri, 'postmessage');
    assert.equal(exchangePayload.state, 'signed-state-1');

    assert.equal(checkHasGrantedScopes(resp, GOOGLE_WORKSPACE_SERVICES.tasks.scopes), true);
    assert.equal(checkHasGrantedScopes(resp, GOOGLE_WORKSPACE_SERVICES.gmail.scopes), false);

    assert.equal(getServiceConnectionStatus('tasks'), 'connected');
    assert.equal(getServiceConnectionStatus('gmail'), 'partial');
    assert.equal(getServiceConnectionStatus('drive'), 'disconnected');
    assert.equal(getGoogleOAuthState().accessToken, null);
    assert.equal(getGoogleOAuthState().hasStoredConnection, true);
    assert.equal(getGoogleOAuthState().needsReconnect, false);
  } finally {
    restoreSupabase();
    clearGoogleTokens();
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    if (originalClientId === undefined) {
      delete process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    } else {
      process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = originalClientId;
    }
  }
});

test('hydrateGoogleWorkspaceConnection silently restores session metadata on boot and marks disconnected cleanly on invalid_grant', async () => {
  const originalFetch = globalThis.fetch;
  const restoreSupabase = setupMockSupabaseSession('user-boot-1', 'supabase-jwt-boot', true);

  let tokenEndpointMode: 'ok' | 'invalid_grant' = 'ok';
  let tokenCalls = 0;

  globalThis.fetch = (async (url, init) => {
    assert.equal(url, '/api/google/workspace/token');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer supabase-jwt-boot');
    tokenCalls += 1;
    if (tokenEndpointMode === 'ok') {
      return new Response(
        JSON.stringify({
          connected: true,
          refreshed: true,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          expires_in: 3600,
          scopes: ['https://www.googleapis.com/auth/tasks'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        connected: false,
        disconnected: true,
        needsReconnect: true,
        code: 'invalid_grant',
        error: 'Google Workspace access was revoked or expired.',
      }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    clearGoogleTokens();
    const ok = await hydrateGoogleWorkspaceConnection('user-boot-1', 'supabase-jwt-boot');
    assert.equal(ok, true);
    assert.equal(tokenCalls, 1);
    assert.equal(getGoogleOAuthState().accessToken, null);
    assert.equal(getGoogleOAuthState().hasStoredConnection, true);
    assert.equal(getGoogleOAuthState().needsReconnect, false);
    assert.equal(getServiceConnectionStatus('tasks'), 'connected');

    clearGoogleTokens();
    tokenEndpointMode = 'invalid_grant';
    const revokedOk = await hydrateGoogleWorkspaceConnection('user-boot-1', 'supabase-jwt-boot');
    assert.equal(revokedOk, false);
    assert.equal(getGoogleOAuthState().accessToken, null);
    assert.equal(getGoogleOAuthState().hasStoredConnection, false);
    assert.equal(getGoogleOAuthState().needsReconnect, true);
    assert.equal(getServiceConnectionStatus('tasks'), 'disconnected');
  } finally {
    restoreSupabase();
    clearGoogleTokens();
    globalThis.fetch = originalFetch;
  }
});

test('fetchWithGoogleAuth routes Workspace requests through /api/google/workspace/proxy without exposing raw Google tokens', async () => {
  const originalFetch = globalThis.fetch;
  const restoreSupabase = setupMockSupabaseSession('user-fetch-1', 'supabase-jwt-fetch', true);

  let backendTokenCalls = 0;
  let proxyCalls = 0;

  globalThis.fetch = (async (url, init) => {
    if (url === '/api/google/workspace/token') {
      backendTokenCalls += 1;
      const body = JSON.parse(String(init?.body || '{}')) as { forceRefresh?: boolean };
      assert.equal(body.forceRefresh, false);
      return new Response(
        JSON.stringify({
          connected: true,
          refreshed: false,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          expires_in: 3600,
          scopes: ['https://www.googleapis.com/auth/tasks'],
        }),
        { status: 200 }
      );
    }

    assert.equal(url, '/api/google/workspace/proxy');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer supabase-jwt-fetch');
    const proxyPayload = JSON.parse(String(init?.body || '{}')) as { url?: string; method?: string };
    assert.equal(proxyPayload.url, 'https://tasks.googleapis.com/tasks/v1/users/@me/lists');
    assert.equal(proxyPayload.method, 'GET');
    proxyCalls += 1;

    return new Response(
      JSON.stringify({
        status: 200,
        ok: true,
        data: { items: [] },
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }) as typeof fetch;

  try {
    clearDiagnosticLogs();
    clearGoogleTokens();
    const res = await fetchWithGoogleAuth(
      'https://tasks.googleapis.com/tasks/v1/users/@me/lists',
      {},
      ['https://www.googleapis.com/auth/tasks']
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { items?: unknown[] };
    assert.deepEqual(body.items, []);
    assert.equal(backendTokenCalls, 1);
    assert.equal(proxyCalls, 1);
    assert.equal(getGoogleOAuthState().accessToken, null);
  } finally {
    restoreSupabase();
    clearGoogleTokens();
    clearDiagnosticLogs();
    globalThis.fetch = originalFetch;
  }
});

test('Diagnostic event logging records entries and supports clearing', () => {
  clearDiagnosticLogs();
  addDiagnosticLog({
    type: 'oauth_init',
    service: 'gmail',
    message: 'Test init log',
    scopes: ['test-scope'],
  });

  const logs = getDiagnosticLogs();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].type, 'oauth_init');
  assert.equal(logs[0].message, 'Test init log');

  clearDiagnosticLogs();
  assert.equal(getDiagnosticLogs().length, 0);
});

test('extractUserProfile extracts user fields cleanly without external placeholder avatar URLs', () => {
  const googleUser = {
    id: 'user-xyz-123',
    email: 'voyager@example.com',
    app_metadata: { provider: 'google' },
    user_metadata: {
      full_name: 'Alex Rivera',
      avatar_url: 'https://lh3.googleusercontent.com/a/avatar.png',
    },
    created_at: new Date().toISOString(),
  } as any;

  const profile = extractUserProfile(googleUser);
  assert.ok(profile);
  assert.equal(profile.id, 'user-xyz-123');
  assert.equal(profile.email, 'voyager@example.com');
  assert.equal(profile.fullName, 'Alex Rivera');
  assert.equal(profile.avatarUrl, 'https://lh3.googleusercontent.com/a/avatar.png');
  assert.equal(profile.provider, 'google');

  const emailUser = {
    id: 'user-email-999',
    email: 'maya@example.com',
    app_metadata: { provider: 'email' },
    user_metadata: { display_name: 'Maya' },
    created_at: new Date().toISOString(),
  } as any;
  const emailProfile = extractUserProfile(emailUser);
  assert.ok(emailProfile);
  assert.equal(emailProfile.fullName, 'Maya');
  assert.equal(emailProfile.avatarUrl, '');

  assert.equal(extractUserProfile(null), null);
});

test('loadAuthConfig defaults to configured Web Client ID, ignores GOCSPX secrets, and allows NEXT_PUBLIC_ override', () => {
  const prevId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  delete process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  try {
    const defaultCfg = loadAuthConfig();
    assert.equal(
      defaultCfg.googleClientId,
      '293904017249-7bh2ivufv88gb5lcu3f34bt0tmm6re3e.apps.googleusercontent.com'
    );

    process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = 'GOCSPX-wrong-secret-value';
    const sanitizedCfg = loadAuthConfig();
    assert.equal(
      sanitizedCfg.googleClientId,
      '293904017249-7bh2ivufv88gb5lcu3f34bt0tmm6re3e.apps.googleusercontent.com'
    );

    process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = 'env-client-123.apps.googleusercontent.com';
    const envCfg = loadAuthConfig();
    assert.equal(envCfg.googleClientId, 'env-client-123.apps.googleusercontent.com');
  } finally {
    if (prevId === undefined) {
      delete process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    } else {
      process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID = prevId;
    }
  }
});

test('getScopedStorageKey prefixes user ID when authenticated and defaults when unauthenticated', () => {
  const defaultKey = getScopedStorageKey(null);
  assert.equal(defaultKey, 'soul_engine_state_v1');

  const scopedKey = getScopedStorageKey('usr-abc-456');
  assert.equal(scopedKey, 'soul_engine_state_v1_user_usr-abc-456');
});

test('isSupabaseConfigured rejects whitespace-polluted URLs and getAuthConfigWarnings flags GOCSPX secrets', () => {
  assert.equal(
    isSupabaseConfigured({
      supabaseUrl: 'https://proj.supabase.co NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=abc',
      supabaseAnonKey: 'eyJ.test.key',
      googleClientId: '',
    }),
    false
  );
  assert.equal(
    isSupabaseConfigured({
      supabaseUrl: 'https://proj.supabase.co',
      supabaseAnonKey: 'eyJ.test.key',
      googleClientId: '',
    }),
    true
  );

  const warnings = getAuthConfigWarnings({
    supabaseUrl: 'https://proj.supabase.co EXTRA=1',
    supabaseAnonKey: 'eyJ.test.key',
    googleClientId: 'GOCSPX-secret-not-client-id',
  });
  assert.equal(warnings.length, 2);
  assert.ok(warnings[0].includes('whitespace'));
  assert.ok(warnings[1].includes('GOCSPX-'));
});
