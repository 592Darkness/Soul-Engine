import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  exchangeWorkspaceCodeForUser,
  extractBearerJwt,
  getOrRefreshWorkspaceTokenForUser,
  parseGoogleScopes,
  type GoogleWorkspaceTokenRow,
  type WorkspaceServerDeps,
} from './googleWorkspaceServer';

function createFakeSupabaseAdmin(initialRows: Record<string, GoogleWorkspaceTokenRow> = {}) {
  const store = new Map<string, GoogleWorkspaceTokenRow>(Object.entries(initialRows));
  const operations: string[] = [];

  const supabaseAdmin = {
    from(table: string) {
      assert.equal(table, 'google_workspace_tokens');
      return {
        select(_cols: string) {
          return {
            eq(col: string, val: string) {
              assert.equal(col, 'user_id');
              return {
                async maybeSingle() {
                  operations.push(`select:${val}`);
                  return { data: store.get(val) ?? null, error: null };
                },
              };
            },
          };
        },
        async upsert(row: GoogleWorkspaceTokenRow) {
          operations.push(`upsert:${row.user_id}`);
          store.set(row.user_id, { ...row });
          return { error: null };
        },
        update(patch: Partial<GoogleWorkspaceTokenRow>) {
          return {
            async eq(col: string, val: string) {
              assert.equal(col, 'user_id');
              operations.push(`update:${val}`);
              const existing = store.get(val);
              if (existing) {
                store.set(val, { ...existing, ...patch });
              }
              return { error: null };
            },
          };
        },
        delete() {
          return {
            async eq(col: string, val: string) {
              assert.equal(col, 'user_id');
              operations.push(`delete:${val}`);
              store.delete(val);
              return { error: null };
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;

  return { supabaseAdmin, store, operations };
}

test('extractBearerJwt and parseGoogleScopes parse valid headers and scope strings', () => {
  assert.equal(extractBearerJwt('Bearer eyJ.abc.123'), 'eyJ.abc.123');
  assert.equal(extractBearerJwt('bearer token-xyz'), 'token-xyz');
  assert.equal(extractBearerJwt('Basic abc'), null);
  assert.equal(extractBearerJwt(undefined), null);

  assert.deepEqual(
    parseGoogleScopes('https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/tasks'),
    [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/tasks',
    ]
  );
  assert.deepEqual(parseGoogleScopes(undefined, ['scope-a', 'scope-a', 'scope-b']), [
    'scope-a',
    'scope-b',
  ]);
});

test('exchangeWorkspaceCodeForUser exchanges GIS auth code with postmessage redirect_uri and upserts tokens', async () => {
  const { supabaseAdmin, store } = createFakeSupabaseAdmin();
  let capturedBody = '';

  const deps: WorkspaceServerDeps = {
    supabaseAdmin,
    googleClientId: 'test-client.apps.googleusercontent.com',
    googleClientSecret: 'test-client-secret',
    now: () => 1_700_000_000_000,
    fetchImpl: (async (_url, init) => {
      capturedBody = String(init?.body || '');
      return new Response(
        JSON.stringify({
          access_token: 'ya29.fresh-access',
          refresh_token: '1//offline-refresh-token',
          expires_in: 3600,
          scope:
            'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events',
          token_type: 'Bearer',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  };

  const result = await exchangeWorkspaceCodeForUser(deps, {
    userId: 'user-1',
    code: '4/0AcvDMr-code',
    requestedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.connected, true);
  assert.equal(result.body.access_token, 'ya29.fresh-access');

  const form = new URLSearchParams(capturedBody);
  assert.equal(form.get('code'), '4/0AcvDMr-code');
  assert.equal(form.get('redirect_uri'), 'postmessage');
  assert.equal(form.get('grant_type'), 'authorization_code');
  assert.equal(form.get('client_id'), 'test-client.apps.googleusercontent.com');
  assert.equal(form.get('client_secret'), 'test-client-secret');

  const stored = store.get('user-1');
  assert.ok(stored);
  assert.equal(stored.refresh_token, '1//offline-refresh-token');
  assert.equal(stored.access_token, 'ya29.fresh-access');
  assert.equal(stored.expires_at, new Date(1_700_000_000_000 + 3600_000).toISOString());
  assert.deepEqual(stored.scopes, [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/calendar.events',
  ]);
});

test('exchangeWorkspaceCodeForUser preserves existing refresh_token and merges scopes if Google omits refresh_token on incremental consent', async () => {
  const { supabaseAdmin, store } = createFakeSupabaseAdmin({
    'user-2': {
      user_id: 'user-2',
      refresh_token: '1//existing-refresh',
      access_token: 'ya29.old',
      expires_at: new Date(1_700_000_000_000).toISOString(),
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    },
  });

  const deps: WorkspaceServerDeps = {
    supabaseAdmin,
    googleClientId: 'test-client.apps.googleusercontent.com',
    googleClientSecret: 'test-client-secret',
    now: () => 1_700_000_500_000,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          access_token: 'ya29.incremental',
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/tasks',
        }),
        { status: 200 }
      )) as typeof fetch,
  };

  const result = await exchangeWorkspaceCodeForUser(deps, {
    userId: 'user-2',
    code: '4/incremental-code',
  });

  assert.equal(result.status, 200);
  const stored = store.get('user-2');
  assert.equal(stored?.refresh_token, '1//existing-refresh');
  assert.deepEqual(stored?.scopes, [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/tasks',
  ]);
});

test('getOrRefreshWorkspaceTokenForUser returns cached access_token when expires_at is >60s away', async () => {
  const now = 1_700_000_000_000;
  const { supabaseAdmin } = createFakeSupabaseAdmin({
    'user-cached': {
      user_id: 'user-cached',
      refresh_token: '1//refresh',
      access_token: 'ya29.cached-valid',
      expires_at: new Date(now + 120_000).toISOString(),
      scopes: ['https://www.googleapis.com/auth/drive.readonly'],
    },
  });

  let googleCalls = 0;
  const deps: WorkspaceServerDeps = {
    supabaseAdmin,
    googleClientId: 'test-client.apps.googleusercontent.com',
    googleClientSecret: 'test-client-secret',
    now: () => now,
    fetchImpl: (async () => {
      googleCalls += 1;
      return new Response('{}', { status: 200 });
    }) as typeof fetch,
  };

  const result = await getOrRefreshWorkspaceTokenForUser(deps, { userId: 'user-cached' });
  assert.equal(result.status, 200);
  assert.equal(result.body.refreshed, false);
  assert.equal(result.body.access_token, 'ya29.cached-valid');
  assert.equal(googleCalls, 0);
});

test('getOrRefreshWorkspaceTokenForUser refreshes when <=60s away and updates Supabase expiry', async () => {
  const now = 1_700_000_000_000;
  const { supabaseAdmin, store } = createFakeSupabaseAdmin({
    'user-expiring': {
      user_id: 'user-expiring',
      refresh_token: '1//refresh-xyz',
      access_token: 'ya29.almost-expired',
      expires_at: new Date(now + 30_000).toISOString(),
      scopes: ['https://www.googleapis.com/auth/contacts.readonly'],
    },
  });

  let googleCalls = 0;
  const deps: WorkspaceServerDeps = {
    supabaseAdmin,
    googleClientId: 'test-client.apps.googleusercontent.com',
    googleClientSecret: 'test-client-secret',
    now: () => now,
    fetchImpl: (async () => {
      googleCalls += 1;
      return new Response(
        JSON.stringify({
          access_token: 'ya29.brand-new',
          expires_in: 3599,
          token_type: 'Bearer',
        }),
        { status: 200 }
      );
    }) as typeof fetch,
  };

  const [r1, r2] = await Promise.all([
    getOrRefreshWorkspaceTokenForUser(deps, { userId: 'user-expiring' }),
    getOrRefreshWorkspaceTokenForUser(deps, { userId: 'user-expiring' }),
  ]);

  assert.equal(googleCalls, 1); // Coalesced concurrent refreshes
  assert.equal(r1.status, 200);
  assert.equal(r1.body.refreshed, true);
  assert.equal(r1.body.access_token, 'ya29.brand-new');
  assert.equal(r2.body.access_token, 'ya29.brand-new');

  const stored = store.get('user-expiring');
  assert.equal(stored?.access_token, 'ya29.brand-new');
  assert.equal(stored?.expires_at, new Date(now + 3599_000).toISOString());
});

test('getOrRefreshWorkspaceTokenForUser deletes row and marks disconnected on invalid_grant', async () => {
  const now = 1_700_000_000_000;
  const { supabaseAdmin, store, operations } = createFakeSupabaseAdmin({
    'user-revoked': {
      user_id: 'user-revoked',
      refresh_token: '1//revoked-token',
      access_token: 'ya29.stale',
      expires_at: new Date(now - 5_000).toISOString(),
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    },
  });

  const deps: WorkspaceServerDeps = {
    supabaseAdmin,
    googleClientId: 'test-client.apps.googleusercontent.com',
    googleClientSecret: 'test-client-secret',
    now: () => now,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: 'Token has been expired or revoked.',
        }),
        { status: 400 }
      )) as typeof fetch,
  };

  const result = await getOrRefreshWorkspaceTokenForUser(deps, { userId: 'user-revoked' });
  assert.equal(result.status, 401);
  assert.equal(result.body.connected, false);
  assert.equal(result.body.disconnected, true);
  assert.equal(result.body.needsReconnect, true);
  assert.equal(result.body.code, 'invalid_grant');
  assert.equal(store.has('user-revoked'), false);
  assert.ok(operations.includes('delete:user-revoked'));
});
