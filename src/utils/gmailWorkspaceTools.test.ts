import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { WorkspaceServerDeps } from './googleWorkspaceServer.ts';
import {
  GmailInsufficientScopeError,
  encodeBase64Url,
  executeConfirmedGmailAction,
  extractMessageBodiesAndAttachments,
  gmailBatchGetMessages,
  gmailBatchModifyThreads,
  gmailComposeEmail,
  gmailCreateDraft,
  gmailCreateLabel,
  gmailDeleteDraft,
  gmailForwardEmail,
  gmailGetThread,
  gmailListDrafts,
  gmailListLabels,
  gmailListSubscriptions,
  gmailMarkSpam,
  gmailModifyThreadLabels,
  gmailReadAttachment,
  gmailReplyEmail,
  gmailSearchThreads,
  gmailSnoozeThreads,
  gmailTrashThreads,
  gmailUnsubscribe,
  gmailUpdateDraft,
  hydrateGmailMessage,
  parseListUnsubscribeHeader,
} from './gmailWorkspaceTools.ts';
import {
  buildGmailFunctionDeclarations,
  executeGmailToolCall,
} from './gmailGeminiTools.ts';
import { buildSoulSystemInstruction } from './memoryEngine.ts';
import { SOUL_STARTER_TEMPLATES, buildSoulFromTemplate } from '../data/starterTemplates.ts';
import type { AppSettings, UserPersona } from '../types/soul.ts';
import { createSoulEngineApp } from '../../server.ts';

function createMockWorkspaceDeps(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): WorkspaceServerDeps {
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
                        'https://www.googleapis.com/auth/gmail.readonly',
                        'https://www.googleapis.com/auth/gmail.compose',
                        'https://www.googleapis.com/auth/gmail.modify',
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
    now: () => 1_700_000_000_000,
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

test('MIME body extraction prefers text/plain, strips HTML fallback cleanly, and extracts headers + attachments', () => {
  const mixed = hydrateGmailMessage({
    id: 'msg-1',
    threadId: 'thr-1',
    snippet: 'truncated snippet...',
    labelIds: ['INBOX', 'UNREAD'],
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: 'Billing Team <billing@acme.com>' },
        { name: 'To', value: 'alex@example.com' },
        { name: 'Cc', value: 'finance@example.com' },
        { name: 'Subject', value: 'Invoice #INV-902' },
        { name: 'Date', value: 'Thu, 10 Dec 2026 09:30:00 -0800' },
        { name: 'Message-ID', value: '<inv-902@acme.com>' },
        { name: 'References', value: '<prev-901@acme.com>' },
      ],
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            {
              mimeType: 'text/plain',
              body: { data: encodeBase64Url('Total Due: $149.00 on Dec 20, 2026.') },
            },
            {
              mimeType: 'text/html',
              body: { data: encodeBase64Url('<p>HTML <b>copy</b></p>') },
            },
          ],
        },
        {
          mimeType: 'text/csv',
          filename: 'invoice-902.csv',
          body: { attachmentId: 'att-csv-1', size: 2048 },
        },
      ],
    },
  });

  assert.equal(mixed.bodySource, 'text/plain');
  assert.equal(mixed.bodyText, 'Total Due: $149.00 on Dec 20, 2026.');
  assert.equal(mixed.headers['Message-ID'], '<inv-902@acme.com>');
  assert.equal(mixed.headers.References, '<prev-901@acme.com>');
  assert.equal(mixed.attachments.length, 1);
  assert.equal(mixed.attachments[0].filename, 'invoice-902.csv');
  assert.equal(mixed.attachments[0].isTextReadable, true);

  const htmlOnly = extractMessageBodiesAndAttachments({
    mimeType: 'text/html',
    body: {
      data: encodeBase64Url(
        '<html><head><style>p{color:red}</style><script>alert(1)</script></head><body><h1>Receipt</h1><p>Confirmation code: <strong>XK-774</strong></p><ul><li>Item A</li><li>Item B</li></ul></body></html>'
      ),
    },
  });
  assert.equal(htmlOnly.bodySource, 'text/html_stripped');
  assert.ok(htmlOnly.bodyText.includes('Confirmation code: XK-774'));
  assert.ok(htmlOnly.bodyText.includes('- Item A'));
  assert.ok(!htmlOnly.bodyText.includes('alert(1)'));
  assert.ok(!htmlOnly.bodyText.includes('color:red'));
});

test('gmailSearchThreads, gmailGetThread, gmailBatchGetMessages, and gmailReadAttachment hydrate full data', async () => {
  const requestedUrls: string[] = [];
  const deps = createMockWorkspaceDeps((url) => {
    requestedUrls.push(url);
    if (url.includes('/threads?')) {
      return new Response(
        JSON.stringify({
          threads: [{ id: 'thr-100' }],
          nextPageToken: 'page-2',
          resultSizeEstimate: 1,
        }),
        { status: 200 }
      );
    }
    if (url.includes('/threads/thr-100?format=metadata')) {
      return new Response(
        JSON.stringify({
          id: 'thr-100',
          messages: [
            {
              id: 'msg-100',
              threadId: 'thr-100',
              labelIds: ['INBOX', 'UNREAD'],
              snippet: 'Flight confirmation code QZ991',
              payload: {
                headers: [
                  { name: 'From', value: 'Airlines <tickets@sky.example>' },
                  { name: 'To', value: 'alex@example.com' },
                  { name: 'Subject', value: 'Flight Confirmation' },
                  { name: 'Date', value: 'Thu, 10 Dec 2026 10:00:00 +0000' },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/threads/thr-100?format=full') || url.endsWith('/messages/msg-100?format=full')) {
      const msg = {
        id: 'msg-100',
        threadId: 'thr-100',
        labelIds: ['INBOX', 'UNREAD'],
        snippet: 'Flight confirmation code QZ991',
        payload: {
          mimeType: 'multipart/mixed',
          headers: [
            { name: 'From', value: 'Airlines <tickets@sky.example>' },
            { name: 'To', value: 'alex@example.com' },
            { name: 'Subject', value: 'Flight Confirmation' },
            { name: 'Date', value: 'Thu, 10 Dec 2026 10:00:00 +0000' },
            { name: 'Message-ID', value: '<flight-100@sky.example>' },
          ],
          parts: [
            {
              mimeType: 'text/plain',
              body: { data: encodeBase64Url('PNR: QZ991, Gate B12, Departs 14:35') },
            },
            {
              mimeType: 'text/csv',
              filename: 'itinerary.csv',
              body: { attachmentId: 'att-1', size: 42 },
            },
            {
              mimeType: 'application/pdf',
              filename: 'boarding.pdf',
              body: { attachmentId: 'att-bin', size: 12000 },
            },
          ],
        },
      };
      return new Response(
        JSON.stringify(url.includes('/threads/') ? { id: 'thr-100', messages: [msg] } : msg),
        { status: 200 }
      );
    }
    if (url.endsWith('/messages/msg-100/attachments/att-1')) {
      return new Response(
        JSON.stringify({ data: encodeBase64Url('segment,gate\nSFO-JFK,B12') }),
        { status: 200 }
      );
    }
    if (url.endsWith('/messages/msg-100/attachments/att-bin')) {
      return new Response(
        JSON.stringify({ data: encodeBase64Url('PDF-BINARY-BYTES'), size: 12000 }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ error: { message: `Unhandled URL ${url}` } }), { status: 404 });
  });

  const search = await gmailSearchThreads(deps, 'user-1', {
    query: 'from:tickets@sky.example has:attachment',
    maxResults: 5,
  });
  assert.equal(search.threads.length, 1);
  assert.equal(search.nextPageToken, 'page-2');
  assert.equal(search.threads[0].subject, 'Flight Confirmation');
  assert.ok(requestedUrls[0].includes('q=from%3Atickets%40sky.example+has%3Aattachment'));

  const thread = await gmailGetThread(deps, 'user-1', { threadId: 'thr-100' });
  assert.equal(thread.messages[0].bodyText, 'PNR: QZ991, Gate B12, Departs 14:35');

  const batch = await gmailBatchGetMessages(deps, 'user-1', { messageIds: ['msg-100'] });
  assert.equal(batch.messages.length, 1);
  assert.equal(batch.messages[0].headers['Message-ID'], '<flight-100@sky.example>');

  const csvAtt = await gmailReadAttachment(deps, 'user-1', {
    messageId: 'msg-100',
    attachmentId: 'att-1',
  });
  assert.equal(csvAtt.isText, true);
  assert.equal(csvAtt.filename, 'itinerary.csv');
  assert.equal(csvAtt.content, 'segment,gate\nSFO-JFK,B12');

  const binAtt = await gmailReadAttachment(deps, 'user-1', {
    messageId: 'msg-100',
    attachmentId: 'att-bin',
  });
  assert.equal(binAtt.isText, false);
});

test('gmailComposeEmail, gmailReplyEmail, and gmailForwardEmail return compose cards and never call messages/send', async () => {
  let sendCalled = false;
  const deps = createMockWorkspaceDeps((url) => {
    if (url.includes('/messages/send')) sendCalled = true;
    if (url.endsWith('/messages/msg-orig?format=full')) {
      return new Response(
        JSON.stringify({
          id: 'msg-orig',
          threadId: 'thr-orig',
          payload: {
            mimeType: 'multipart/mixed',
            headers: [
              { name: 'From', value: 'Maya Lin <maya@studio.io>' },
              { name: 'To', value: 'alex@example.com, Sam <sam@studio.io>' },
              { name: 'Cc', value: 'ops@studio.io' },
              { name: 'Subject', value: 'Q4 Design Review' },
              { name: 'Date', value: 'Wed, 9 Dec 2026 16:00:00 -0800' },
              { name: 'Message-ID', value: '<m1@studio.io>' },
              { name: 'References', value: '<m0@studio.io>' },
            ],
            parts: [
              { mimeType: 'text/plain', body: { data: encodeBase64Url('Please review deck v3.') } },
              {
                mimeType: 'text/csv',
                filename: 'budget.csv',
                body: { attachmentId: 'att-b1', size: 1024 },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });

  const composeRes = await gmailComposeEmail({
    to: 'dana@example.com',
    cc: 'team@example.com',
    subject: 'Sync tomorrow',
    body: 'Are you free at 2pm?',
  });
  assert.equal(composeRes.uiAction.type, 'gmail_compose_card');
  assert.equal(composeRes.uiAction.mode, 'compose');
  assert.equal(composeRes.toolResult.status, 'awaiting_user_confirmation');

  const replyOne = await gmailReplyEmail(deps, 'user-1', 'alex@example.com', {
    messageId: 'msg-orig',
    body: 'Looks great!',
    replyAll: false,
  });
  assert.equal(replyOne.uiAction.mode, 'reply');
  assert.equal(replyOne.uiAction.to, 'Maya Lin <maya@studio.io>');
  assert.equal(replyOne.uiAction.cc, '');
  assert.equal(replyOne.uiAction.subject, 'Re: Q4 Design Review');
  assert.equal(replyOne.uiAction.inReplyTo, '<m1@studio.io>');
  assert.equal(replyOne.uiAction.references, '<m0@studio.io> <m1@studio.io>');
  assert.equal(replyOne.uiAction.threadId, 'thr-orig');

  const replyAll = await gmailReplyEmail(deps, 'user-1', 'alex@example.com', {
    messageId: 'msg-orig',
    body: 'Looping everyone in — approved.',
    replyAll: true,
  });
  assert.equal(replyAll.uiAction.to, 'Maya Lin <maya@studio.io>');
  assert.ok(replyAll.uiAction.cc.includes('Sam <sam@studio.io>'));
  assert.ok(replyAll.uiAction.cc.includes('ops@studio.io'));
  assert.ok(!replyAll.uiAction.cc.includes('alex@example.com'));

  const fwd = await gmailForwardEmail(deps, 'user-1', {
    messageId: 'msg-orig',
    to: 'exec@example.com',
    forwardNote: 'FYI below.',
  });
  assert.equal(fwd.uiAction.mode, 'forward');
  assert.equal(fwd.uiAction.subject, 'Fwd: Q4 Design Review');
  assert.ok(fwd.uiAction.body.includes('FYI below.'));
  assert.ok(fwd.uiAction.body.includes('---------- Forwarded message ---------'));
  assert.ok(fwd.uiAction.body.includes('Please review deck v3.'));
  assert.equal(fwd.uiAction.attachments?.length, 1);
  assert.equal(fwd.uiAction.attachments?.[0].sourceMessageId, 'msg-orig');
  assert.equal(sendCalled, false);
});

test('Draft lifecycle supports list, create, merge-semantics update, and confirmed delete', async () => {
  let deletedImmediately = false;
  let updatedRaw = '';
  const deps = createMockWorkspaceDeps(async (url, init) => {
    if (url.includes('/drafts?maxResults=')) {
      return new Response(
        JSON.stringify({ drafts: [{ id: 'dr-1', message: { id: 'm-1', threadId: 't-1' } }] }),
        { status: 200 }
      );
    }
    if (url.endsWith('/drafts/dr-1?format=metadata') || url.endsWith('/drafts/dr-1?format=full')) {
      return new Response(
        JSON.stringify({
          id: 'dr-1',
          message: {
            id: 'm-1',
            threadId: 't-1',
            snippet: 'Original draft body',
            payload: {
              mimeType: 'text/plain',
              headers: [
                { name: 'To', value: 'maya@example.com' },
                { name: 'Cc', value: 'lead@example.com' },
                { name: 'Subject', value: 'Project Alpha Update' },
              ],
              body: { data: encodeBase64Url('Original draft body') },
            },
          },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/drafts') && init?.method === 'POST') {
      return new Response(
        JSON.stringify({ id: 'dr-new', message: { id: 'm-new', threadId: '' } }),
        { status: 200 }
      );
    }
    if (url.endsWith('/drafts/dr-1') && init?.method === 'PUT') {
      const parsed = JSON.parse(String(init.body || '{}')) as { message?: { raw?: string } };
      updatedRaw = Buffer.from(
        String(parsed.message?.raw || '').replace(/-/g, '+').replace(/_/g, '/'),
        'base64'
      ).toString('utf8');
      return new Response(
        JSON.stringify({ id: 'dr-1', message: { id: 'm-1b', threadId: 't-1' } }),
        { status: 200 }
      );
    }
    if (url.endsWith('/drafts/dr-1') && init?.method === 'DELETE') {
      deletedImmediately = true;
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });

  const list = await gmailListDrafts(deps, 'user-1', {});
  assert.equal(list.drafts.length, 1);
  assert.equal(list.drafts[0].subject, 'Project Alpha Update');

  const created = await gmailCreateDraft(deps, 'user-1', 'alex@example.com', {
    to: 'dana@example.com',
    subject: 'New Draft',
    body: 'Hello Dana',
  });
  assert.equal(created.draftId, 'dr-new');

  // Omit to/cc/subject -> preserves existing draft values while updating body!
  const updated = await gmailUpdateDraft(deps, 'user-1', {
    draftId: 'dr-1',
    body: 'Revised draft body with updated metrics.',
  });
  assert.equal(updated.draftId, 'dr-1');
  assert.equal(updated.to, 'maya@example.com');
  assert.equal(updated.cc, 'lead@example.com');
  assert.equal(updated.subject, 'Project Alpha Update');
  assert.ok(updatedRaw.includes('To: maya@example.com'));
  assert.ok(updatedRaw.includes('Subject: Project Alpha Update'));
  assert.ok(updatedRaw.includes('Revised draft body with updated metrics.'));

  const delPrompt = await gmailDeleteDraft(deps, 'user-1', { draftId: 'dr-1' });
  assert.equal(delPrompt.uiAction.type, 'gmail_confirm_action');
  assert.equal(delPrompt.uiAction.action, 'delete_draft');
  assert.equal(delPrompt.uiAction.draftId, 'dr-1');
  assert.equal(deletedImmediately, false);
});

test('Labels, snooze, trash/spam confirmations, and subscriptions + RFC 8058 unsubscribe work safely', async () => {
  const modifiedPayloads: Array<{ url: string; body: unknown }> = [];
  let createdLabelName = '';

  const deps = createMockWorkspaceDeps((url, init) => {
    if (url.endsWith('/labels') && (!init?.method || init.method === 'GET')) {
      return new Response(
        JSON.stringify({
          labels: [
            { id: 'INBOX', name: 'INBOX', type: 'system' },
            { id: 'Label_1', name: 'Receipts', type: 'user' },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/labels') && init?.method === 'POST') {
      const parsed = JSON.parse(String(init.body || '{}')) as { name?: string };
      createdLabelName = parsed.name || '';
      return new Response(
        JSON.stringify({ id: 'Label_Snoozed', name: createdLabelName, type: 'user' }),
        { status: 200 }
      );
    }
    if (url.includes('/threads/batchModify') || url.includes('/modify')) {
      modifiedPayloads.push({ url, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(null, { status: 204 });
    }
    if (url.includes('/threads/thr-s1?format=metadata')) {
      return new Response(
        JSON.stringify({
          id: 'thr-s1',
          messages: [
            {
              id: 'm-s1',
              threadId: 'thr-s1',
              snippet: 'Sale ends tonight',
              payload: {
                headers: [
                  { name: 'From', value: 'Shop <deals@shop.example>' },
                  { name: 'Subject', value: 'Flash Sale' },
                  { name: 'Date', value: 'Thu, 10 Dec 2026 08:00:00 +0000' },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (
      url.includes('/messages?maxResults=') &&
      (url.includes('unsubscribe') || url.includes('news%40digest.example'))
    ) {
      return new Response(
        JSON.stringify({
          messages: [{ id: 'm-sub-1', threadId: 't-sub-1' }],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/messages/m-sub-1?format=metadata')) {
      return new Response(
        JSON.stringify({
          id: 'm-sub-1',
          threadId: 't-sub-1',
          payload: {
            headers: [
              { name: 'From', value: 'Daily Digest <news@digest.example>' },
              { name: 'Subject', value: 'Morning Edition' },
              {
                name: 'List-Unsubscribe',
                value: '<mailto:unsub@digest.example>, <https://digest.example/unsub?u=42>',
              },
              { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
            ],
          },
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });

  // Existing label returned idempotently without POST
  const existingLabel = await gmailCreateLabel(deps, 'user-1', { name: 'receipts' });
  assert.equal(existingLabel.alreadyExisted, true);
  assert.equal(existingLabel.id, 'Label_1');

  const labelsList = await gmailListLabels(deps, 'user-1');
  assert.equal(labelsList.labels.length, 2);

  await gmailModifyThreadLabels(deps, 'user-1', {
    threadId: 'thr-s1',
    addLabelIds: ['STARRED'],
    removeLabelIds: ['UNREAD'],
  });

  await gmailBatchModifyThreads(deps, 'user-1', {
    threadIds: ['thr-1', 'thr-2'],
    removeLabelIds: ['INBOX'],
  });

  const snooze = await gmailSnoozeThreads(deps, 'user-1', { threadIds: ['thr-s1'] });
  assert.equal(createdLabelName, 'Snoozed');
  assert.equal(snooze.snoozedLabelId, 'Label_Snoozed');
  assert.deepEqual(modifiedPayloads[modifiedPayloads.length - 1].body, {
    addLabelIds: ['Label_Snoozed'],
    removeLabelIds: ['INBOX'],
  });

  const trashConfirm = await gmailTrashThreads(deps, 'user-1', { threadIds: ['thr-s1'] });
  assert.equal(trashConfirm.uiAction.action, 'trash_threads');
  assert.equal(trashConfirm.uiAction.items?.[0].subject, 'Flash Sale');

  const spamConfirm = await gmailMarkSpam(deps, 'user-1', { threadIds: ['thr-s1'] });
  assert.equal(spamConfirm.uiAction.action, 'mark_spam');

  const subs = await gmailListSubscriptions(deps, 'user-1');
  assert.equal(subs.subscriptions.length, 1);
  assert.equal(subs.subscriptions[0].senderEmail, 'news@digest.example');
  assert.equal(subs.subscriptions[0].supportsOneClickPost, true);

  const unsubConfirm = await gmailUnsubscribe(deps, 'user-1', {
    senderEmail: 'news@digest.example',
  });
  assert.equal(unsubConfirm.uiAction.action, 'unsubscribe');
  assert.equal(unsubConfirm.uiAction.supportsOneClickPost, true);
  assert.equal(unsubConfirm.uiAction.unsubscribeUrl, 'https://digest.example/unsub?u=42');

  // Verify SSRF filtering inside parseListUnsubscribeHeader
  const parsedUnsafe = parseListUnsubscribeHeader(
    '<http://127.0.0.1/admin>, <https://192.168.1.1/unsub>, <mailto:u@safe.example>',
    'List-Unsubscribe=One-Click'
  );
  assert.equal(parsedUnsafe.unsubscribeUrl, '');
  assert.equal(parsedUnsafe.supportsOneClickPost, false);
  assert.equal(parsedUnsafe.unsubscribeMailto, 'mailto:u@safe.example');
});

test('executeConfirmedGmailAction handles confirmed send, delete_draft, trash_threads, mark_spam, and surfaces GmailInsufficientScopeError on 403', async () => {
  let lastSentBody: { raw?: string; threadId?: string } | null = null;
  let force403Modify = false;

  const deps = createMockWorkspaceDeps((url, init) => {
    if (url.endsWith('/messages/send') && init?.method === 'POST') {
      lastSentBody = JSON.parse(String(init.body || '{}')) as { raw?: string; threadId?: string };
      return new Response(JSON.stringify({ id: 'sent-99', threadId: 'thr-9' }), { status: 200 });
    }
    if (url.endsWith('/drafts/dr-del') && init?.method === 'DELETE') {
      if (force403Modify) {
        return new Response(
          JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'Insufficient Permission' } }),
          { status: 403 }
        );
      }
      return new Response(null, { status: 204 });
    }
    if (url.endsWith('/threads/thr-del/trash') && init?.method === 'POST') {
      return new Response(JSON.stringify({ id: 'thr-del' }), { status: 200 });
    }
    if (url.endsWith('/threads/thr-spam/modify') && init?.method === 'POST') {
      return new Response(JSON.stringify({ id: 'thr-spam' }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });

  const sent = await executeConfirmedGmailAction(deps, 'user-1', {
    action: 'send_email',
    to: 'maya@example.com',
    cc: 'ops@example.com',
    subject: 'Re: Contract',
    body: 'Signed and attached.',
    threadId: 'thr-9',
    inReplyTo: '<orig@example.com>',
    references: '<orig@example.com>',
    attachments: [{ filename: 'notes.txt', mimeType: 'text/plain', contentText: 'Contract OK' }],
  });
  assert.equal(sent.ok, true);
  const sentPayload = lastSentBody as { raw?: string; threadId?: string } | null;
  assert.equal(sentPayload?.threadId, 'thr-9');
  const decodedRaw = Buffer.from(
    String(sentPayload?.raw || '').replace(/-/g, '+').replace(/_/g, '/'),
    'base64'
  ).toString('utf8');
  assert.ok(decodedRaw.includes('To: maya@example.com'));
  assert.ok(decodedRaw.includes('Cc: ops@example.com'));
  assert.ok(decodedRaw.includes('In-Reply-To: <orig@example.com>'));
  assert.ok(decodedRaw.includes('multipart/mixed'));
  assert.ok(decodedRaw.includes('filename="notes.txt"'));

  const deleted = await executeConfirmedGmailAction(deps, 'user-1', {
    action: 'delete_draft',
    draftId: 'dr-del',
  });
  assert.equal(deleted.ok, true);

  const trashed = await executeConfirmedGmailAction(deps, 'user-1', {
    action: 'trash_threads',
    threadIds: ['thr-del'],
  });
  assert.equal(trashed.ok, true);

  const spammed = await executeConfirmedGmailAction(deps, 'user-1', {
    action: 'mark_spam',
    threadIds: ['thr-spam'],
  });
  assert.equal(spammed.ok, true);

  force403Modify = true;
  await assert.rejects(
    executeConfirmedGmailAction(deps, 'user-1', {
      action: 'delete_draft',
      draftId: 'dr-del',
    }),
    (err: unknown) => err instanceof GmailInsufficientScopeError
  );
});

test('Gemini function declarations & system instruction respect Gmail permission levels', async () => {
  assert.equal(buildGmailFunctionDeclarations('off').length, 0);
  assert.equal(buildGmailFunctionDeclarations('read').length, 7);
  assert.equal(buildGmailFunctionDeclarations('propose_actions').length, 20);

  const deps = createMockWorkspaceDeps(() => new Response('{}', { status: 200 }));
  const blockedWrite = await executeGmailToolCall({
    deps,
    userId: 'user-1',
    userEmail: 'alex@example.com',
    permission: 'read',
    toolName: 'gmail_compose_email',
    args: { to: 'a@b.com', subject: 'Hi', body: 'Hello' },
  });
  assert.ok(String(blockedWrite.responsePayload.error).includes('Read & Propose'));

  const baseSoul = buildSoulFromTemplate(SOUL_STARTER_TEMPLATES[0]);
  const soul = {
    ...baseSoul,
    id: 'soul-test-gmail',
    name: 'Assistant',
    createdAt: 1000,
    updatedAt: 1000,
  };
  const persona: UserPersona = {
    id: 'persona-alex',
    name: 'Alex',
    pronouns: 'they/them',
    bio: 'Product lead',
  };
  const settings: AppSettings = {
    model: 'gemini-3-flash-preview',
    visionModel: 'gemini-3-flash-preview',
    ttsModel: 'gemini-2.5-flash-preview-tts',
    embeddingModel: 'gemini-embedding-001',
    thinkingMode: 'MEDIUM',
    contextWindowMessages: 24,
    autoConsolidateEvery: 20,
    webSearchEnabled: false,
    notificationsEnabled: true,
    theme: 'dark',
    displayPreset: 'balanced',
    timeZone: 'America/Los_Angeles',
  };

  const instrWithGmail = buildSoulSystemInstruction({
    soul: { ...soul, permissions: { ...soul.permissions!, gmail: 'propose_actions' } },
    persona,
    settings,
    activeJournals: [],
    relevantMemories: [],
    allMemories: [],
    currentTurnText: 'Check my inbox',
    calendarEvents: [],
  });
  assert.ok(instrWithGmail.includes('[GMAIL WORKSPACE RULES]'));
  assert.ok(instrWithGmail.includes('BEFORE quoting prices, dates, order numbers, verification codes, or policy details'));
  assert.ok(instrWithGmail.includes('clean, well-structured plain text'));

  const instrWithoutGmail = buildSoulSystemInstruction({
    soul: { ...soul, permissions: { ...soul.permissions!, gmail: 'off' } },
    persona,
    settings,
    activeJournals: [],
    relevantMemories: [],
    allMemories: [],
    currentTurnText: 'Hey',
    calendarEvents: [],
  });
  assert.ok(!instrWithoutGmail.includes('[GMAIL WORKSPACE RULES]'));
});

test('Server endpoints: /api/ai/chat runs Gemini Gmail function-calling loop with thoughtSignature and /api/google/workspace/gmail/action enforces auth & 403 scope upgrade', async () => {
  const aiCalls: Array<{ contents: unknown; tools: unknown }> = [];
  let turnIndex = 0;

  const mockAiClient = {
    models: {
      generateContentStream: async (params: { contents?: unknown; config?: { tools?: unknown } }) => {
        aiCalls.push({ contents: params.contents, tools: params.config?.tools });
        const currentTurn = turnIndex++;
        async function* streamChunks() {
          if (currentTurn === 0) {
            yield {
              candidates: [
                {
                  content: {
                    parts: [
                      { thoughtSignature: 'sig-abc-123' },
                      {
                        functionCall: {
                          id: 'call-1',
                          name: 'gmail_search_threads',
                          args: { query: 'from:billing@stripe.com' },
                        },
                      },
                    ],
                  },
                },
              ],
            };
          } else if (currentTurn === 1) {
            yield {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        functionCall: {
                          id: 'call-2',
                          name: 'gmail_compose_email',
                          args: {
                            to: 'billing@stripe.com',
                            subject: 'Invoice Question',
                            body: 'Hi team, checking on invoice #104.',
                          },
                        },
                      },
                    ],
                  },
                },
              ],
            };
          } else {
            yield {
              text: 'I found your Stripe thread and prepared a compose card below.',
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
      jwt === 'valid-jwt' ? { userId: 'user-srv-1', email: 'alex@example.com' } : null,
    verifySoulOwnership: async () => true,
    aiClient: mockAiClient,
    gmailToolExecutor: async ({ toolName, permission }) => {
      assert.equal(permission, 'propose_actions');
      if (toolName === 'gmail_search_threads') {
        return {
          responsePayload: {
            threads: [
              {
                id: 'thr-stripe',
                subject: 'Invoice #104',
                sender: 'billing@stripe.com',
              },
            ],
          },
        };
      }
      if (toolName === 'gmail_compose_email') {
        return {
          responsePayload: { status: 'awaiting_user_confirmation' },
          uiAction: {
            type: 'gmail_compose_card',
            mode: 'compose',
            to: 'billing@stripe.com',
            cc: '',
            bcc: '',
            subject: 'Invoice Question',
            body: 'Hi team, checking on invoice #104.',
          },
        };
      }
      return { responsePayload: { error: 'Unexpected tool' } };
    },
    confirmedGmailActionExecutor: async (_userId, payload) => {
      if (payload.action === 'delete_draft') {
        throw new GmailInsufficientScopeError('Missing gmail.modify scope.');
      }
      return {
        ok: true,
        message: 'Email sent to billing@stripe.com',
        data: { messageId: 'msg-sent-1' },
      };
    },
  });

  const { baseUrl, close } = await startEphemeralServer(app);
  try {
    // 1. /api/ai/chat multi-turn tool loop + SSE output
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
        contents: [{ role: 'user', parts: [{ text: 'Email Stripe billing about invoice 104.' }] }],
        gmailPermission: 'propose_actions',
        stream: true,
      }),
    });
    assert.equal(chatResp.status, 200);
    const sseRaw = await chatResp.text();
    const events = sseRaw
      .split(/\r?\n\r?\n/)
      .filter((b) => b.startsWith('data: '))
      .map((b) => JSON.parse(b.slice(6)) as Record<string, unknown>);

    assert.ok(events.some((e) => e.toolStatus === 'Searching Gmail threads…'));
    assert.ok(events.some((e) => e.toolStatus === 'Preparing email draft card…'));
    const streamedText = events
      .filter((e) => typeof e.chunk === 'string')
      .map((e) => String(e.chunk))
      .join('');
    assert.equal(
      streamedText,
      'I found your Stripe thread and prepared a compose card below.'
    );
    const doneEvent = events.find((e) => e.done === true);
    assert.ok(doneEvent);
    const uiActions = doneEvent.uiActions as Array<{ type: string; to?: string }>;
    assert.equal(uiActions.length, 1);
    assert.equal(uiActions[0].type, 'gmail_compose_card');
    assert.equal(uiActions[0].to, 'billing@stripe.com');

    // Verify thoughtSignature and functionResponse were preserved on subsequent AI call
    assert.equal(aiCalls.length, 3);
    const secondCallContents = aiCalls[1].contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    const modelTurn = secondCallContents.find((t) => t.role === 'model');
    assert.ok(modelTurn?.parts.some((p) => p.thoughtSignature === 'sig-abc-123'));
    const funcRespTurn = secondCallContents[secondCallContents.length - 1];
    assert.equal(funcRespTurn.role, 'user');
    assert.ok(funcRespTurn.parts.some((p) => 'functionResponse' in p));

    // 2. /api/google/workspace/gmail/action requires auth
    const unauthActionResp = await fetch(`${baseUrl}/api/google/workspace/gmail/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'send_email', to: 'a@b.com' }),
    });
    assert.equal(unauthActionResp.status, 401);

    // 3. Confirmed send_email succeeds
    const okActionResp = await fetch(`${baseUrl}/api/google/workspace/gmail/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-jwt',
      },
      body: JSON.stringify({
        action: 'send_email',
        to: 'billing@stripe.com',
        subject: 'Invoice Question',
        body: 'Hello',
      }),
    });
    assert.equal(okActionResp.status, 200);
    const okData = (await okActionResp.json()) as { ok: boolean; message: string };
    assert.equal(okData.ok, true);

    // 4. Insufficient scope returns structured 403 payload
    const scopeResp = await fetch(`${baseUrl}/api/google/workspace/gmail/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer valid-jwt',
      },
      body: JSON.stringify({ action: 'delete_draft', draftId: 'dr-1' }),
    });
    assert.equal(scopeResp.status, 403);
    const scopeData = (await scopeResp.json()) as {
      code?: string;
      needsScopeUpgrade?: boolean;
      requiredScope?: string;
    };
    assert.equal(scopeData.code, 'insufficient_gmail_scope');
    assert.equal(scopeData.needsScopeUpgrade, true);
    assert.equal(scopeData.requiredScope, 'https://www.googleapis.com/auth/gmail.modify');
  } finally {
    await close();
  }
});
