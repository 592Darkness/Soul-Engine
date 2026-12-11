import {
  createWorkspaceServerDeps,
  getOrRefreshWorkspaceTokenForUser,
} from '../../src/utils/googleWorkspaceServer.ts';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export interface GmailComposeCardPayload {
  actionType: 'gmail_compose_card';
  mode: 'compose' | 'reply' | 'reply_all' | 'forward';
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
}

interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailMessagePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: {
    attachmentId?: string;
    size?: number;
    data?: string;
  };
  parts?: GmailMessagePart[];
}

interface GmailMessageRaw {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
}

interface GmailThreadRaw {
  id: string;
  historyId?: string;
  messages?: GmailMessageRaw[];
}

function decodeBase64Url(data?: string): string {
  if (!data) return '';
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function encodeBase64Url(input: string): string {
  return Buffer.from(input, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function getHeader(headers: GmailHeader[] | undefined, name: string): string {
  if (!Array.isArray(headers)) return '';
  const lower = name.toLowerCase();
  const found = headers.find((h) => (h.name || '').toLowerCase() === lower);
  return found?.value || '';
}

function extractBodyAndAttachments(part: GmailMessagePart | undefined): {
  textBody: string;
  htmlBody: string;
  attachments: Array<{
    attachmentId: string;
    filename: string;
    mimeType: string;
    size: number;
  }>;
} {
  let textBody = '';
  let htmlBody = '';
  const attachments: Array<{
    attachmentId: string;
    filename: string;
    mimeType: string;
    size: number;
  }> = [];

  const walk = (node: GmailMessagePart | undefined) => {
    if (!node) return;
    const mime = (node.mimeType || '').toLowerCase();
    const filename = node.filename || '';

    if (node.body?.attachmentId && filename) {
      attachments.push({
        attachmentId: node.body.attachmentId,
        filename,
        mimeType: node.mimeType || 'application/octet-stream',
        size: node.body.size || 0,
      });
    } else if (mime === 'text/plain' && node.body?.data && !textBody) {
      textBody = decodeBase64Url(node.body.data);
    } else if (mime === 'text/html' && node.body?.data && !htmlBody) {
      htmlBody = decodeBase64Url(node.body.data);
    }

    if (Array.isArray(node.parts)) {
      for (const child of node.parts) {
        walk(child);
      }
    }
  };

  walk(part);
  return {
    textBody: textBody || (htmlBody ? stripHtmlTags(htmlBody) : ''),
    htmlBody,
    attachments,
  };
}

function formatMessageFull(msg: GmailMessageRaw) {
  const headers = msg.payload?.headers;
  const { textBody, attachments } = extractBodyAndAttachments(msg.payload);
  return {
    id: msg.id,
    threadId: msg.threadId || '',
    labelIds: msg.labelIds || [],
    snippet: msg.snippet || '',
    headers: {
      from: getHeader(headers, 'From'),
      to: getHeader(headers, 'To'),
      cc: getHeader(headers, 'Cc'),
      bcc: getHeader(headers, 'Bcc'),
      subject: getHeader(headers, 'Subject'),
      date: getHeader(headers, 'Date'),
      messageId: getHeader(headers, 'Message-ID'),
      references: getHeader(headers, 'References'),
      listUnsubscribe: getHeader(headers, 'List-Unsubscribe'),
      listUnsubscribePost: getHeader(headers, 'List-Unsubscribe-Post'),
    },
    body: textBody,
    attachments,
  };
}

async function getValidGmailAccessToken(userId: string): Promise<string> {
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

async function gmailFetch<T>(
  userId: string,
  path: string,
  init?: RequestInit,
  deps?: { accessToken?: string; fetchImpl?: typeof fetch }
): Promise<T> {
  const accessToken = deps?.accessToken || (await getValidGmailAccessToken(userId));
  const fetchFn = deps?.fetchImpl || fetch;
  const res = await fetchFn(`${GMAIL_API_BASE}${path}`, {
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
      `Gmail API error (${res.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}

export async function gmailSearchThreads(
  userId: string,
  params: { query?: string; maxResults?: number; pageToken?: string },
  deps?: { accessToken?: string; fetchImpl?: typeof fetch }
) {
  const query = typeof params.query === 'string' ? params.query.trim() : '';
  const maxResults = Math.min(Math.max(Number(params.maxResults) || 15, 1), 50);
  if (!query) {
    return {
      threads: [],
      count: 0,
    };
  }

  const pageTokenParam = params.pageToken?.trim()
    ? `&pageToken=${encodeURIComponent(params.pageToken.trim())}`
    : '';
  const searchPath = `/threads?q=${encodeURIComponent(query)}&maxResults=${maxResults}${pageTokenParam}`;

  const list = await gmailFetch<{
    threads?: Array<{ id: string; snippet?: string }>;
    nextPageToken?: string;
    resultSizeEstimate?: number;
  }>(userId, searchPath, undefined, deps);

  const rawThreads = Array.isArray(list.threads) ? list.threads : [];
  if (rawThreads.length === 0) {
    return {
      threads: [],
      count: 0,
    };
  }

  const hydrated = await Promise.all(
    rawThreads.map(async (t) => {
      const thread = await gmailFetch<GmailThreadRaw>(
        userId,
        `/threads/${encodeURIComponent(t.id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
        undefined,
        deps
      );
      const messages = thread.messages || [];
      const lastMsg = messages[messages.length - 1];
      const firstMsg = messages[0];
      const headers = lastMsg?.payload?.headers || firstMsg?.payload?.headers;
      const labelSet = new Set<string>();
      for (const m of messages) {
        for (const l of m.labelIds || []) labelSet.add(l);
      }
      return {
        id: thread.id,
        messageCount: messages.length,
        subject: getHeader(headers, 'Subject') || '(No Subject)',
        sender: getHeader(headers, 'From'),
        recipients: getHeader(headers, 'To'),
        date: getHeader(headers, 'Date'),
        labelIds: Array.from(labelSet),
        snippet: lastMsg?.snippet || t.snippet || '',
      };
    })
  );

  return {
    threads: hydrated,
    count: hydrated.length,
    ...(list.nextPageToken ? { nextPageToken: list.nextPageToken } : {}),
    ...(typeof list.resultSizeEstimate === 'number'
      ? { resultSizeEstimate: list.resultSizeEstimate }
      : {}),
  };
}

export async function gmailGetThread(userId: string, params: { threadId: string }) {
  const thread = await gmailFetch<GmailThreadRaw>(
    userId,
    `/threads/${encodeURIComponent(params.threadId)}?format=full`
  );
  return {
    id: thread.id,
    messages: (thread.messages || []).map(formatMessageFull),
  };
}

export async function gmailBatchGetMessages(
  userId: string,
  params: { messageIds: string[] }
) {
  const ids = (params.messageIds || []).slice(0, 25);
  const messages = await Promise.all(
    ids.map(async (id) => {
      const msg = await gmailFetch<GmailMessageRaw>(
        userId,
        `/messages/${encodeURIComponent(id)}?format=full`
      );
      return formatMessageFull(msg);
    })
  );
  return { messages };
}

export async function gmailReadAttachment(
  userId: string,
  params: { messageId: string; attachmentId: string }
) {
  const att = await gmailFetch<{ size?: number; data?: string }>(
    userId,
    `/messages/${encodeURIComponent(params.messageId)}/attachments/${encodeURIComponent(
      params.attachmentId
    )}`
  );
  return {
    messageId: params.messageId,
    attachmentId: params.attachmentId,
    size: att.size || 0,
    content: decodeBase64Url(att.data),
  };
}

export function gmailComposeEmail(params: {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
}): GmailComposeCardPayload {
  return {
    actionType: 'gmail_compose_card',
    mode: 'compose',
    to: params.to || '',
    cc: params.cc || '',
    bcc: params.bcc || '',
    subject: params.subject || '',
    body: params.body || '',
  };
}

export async function gmailReplyEmail(
  userId: string,
  params: {
    messageId: string;
    threadId?: string;
    body: string;
    replyAll?: boolean;
  }
): Promise<GmailComposeCardPayload> {
  const msg = await gmailFetch<GmailMessageRaw>(
    userId,
    `/messages/${encodeURIComponent(params.messageId)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=References&metadataHeaders=Reply-To`
  );
  const headers = msg.payload?.headers;
  const replyTo = getHeader(headers, 'Reply-To') || getHeader(headers, 'From');
  const origTo = getHeader(headers, 'To');
  const origCc = getHeader(headers, 'Cc');
  const origSubject = getHeader(headers, 'Subject');
  const msgIdHeader = getHeader(headers, 'Message-ID');
  const origRefs = getHeader(headers, 'References');

  const subject = /^re:/i.test(origSubject) ? origSubject : `Re: ${origSubject}`;
  const references = [origRefs, msgIdHeader].filter(Boolean).join(' ').trim();

  let cc = '';
  if (params.replyAll) {
    cc = [origTo, origCc].filter(Boolean).join(', ');
  }

  return {
    actionType: 'gmail_compose_card',
    mode: params.replyAll ? 'reply_all' : 'reply',
    threadId: params.threadId || msg.threadId || '',
    inReplyTo: msgIdHeader,
    references,
    to: replyTo,
    cc,
    bcc: '',
    subject,
    body: params.body || '',
  };
}

export async function gmailForwardEmail(
  userId: string,
  params: {
    messageId: string;
    to: string;
    cc?: string;
    bcc?: string;
    forwardNote?: string;
  }
): Promise<GmailComposeCardPayload> {
  const msg = await gmailFetch<GmailMessageRaw>(
    userId,
    `/messages/${encodeURIComponent(params.messageId)}?format=full`
  );
  const formatted = formatMessageFull(msg);
  const origSubject = formatted.headers.subject;
  const subject = /^fwd?:/i.test(origSubject) ? origSubject : `Fwd: ${origSubject}`;
  const note = params.forwardNote ? `${params.forwardNote}\n\n` : '';
  const quoted = [
    '---------- Forwarded message ---------',
    `From: ${formatted.headers.from}`,
    `Date: ${formatted.headers.date}`,
    `Subject: ${formatted.headers.subject}`,
    `To: ${formatted.headers.to}`,
    '',
    formatted.body,
  ].join('\n');

  return {
    actionType: 'gmail_compose_card',
    mode: 'forward',
    threadId: msg.threadId || '',
    to: params.to || '',
    cc: params.cc || '',
    bcc: params.bcc || '',
    subject,
    body: `${note}${quoted}`,
  };
}

function buildMimeRaw(params: {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}): string {
  const lines = [
    `To: ${params.to}`,
    ...(params.cc ? [`Cc: ${params.cc}`] : []),
    ...(params.bcc ? [`Bcc: ${params.bcc}`] : []),
    `Subject: ${params.subject}`,
    ...(params.inReplyTo ? [`In-Reply-To: ${params.inReplyTo}`] : []),
    ...(params.references ? [`References: ${params.references}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    params.body,
  ];
  return encodeBase64Url(lines.join('\r\n'));
}

export async function sendGmailMessage(
  userId: string,
  params: {
    to: string;
    cc?: string;
    bcc?: string;
    subject: string;
    body: string;
    threadId?: string;
    inReplyTo?: string;
    references?: string;
  }
) {
  const raw = buildMimeRaw(params);
  return gmailFetch<{ id: string; threadId: string; labelIds?: string[] }>(
    userId,
    '/messages/send',
    {
      method: 'POST',
      body: JSON.stringify({
        raw,
        ...(params.threadId ? { threadId: params.threadId } : {}),
      }),
    }
  );
}

export async function gmailListDrafts(
  userId: string,
  params: { query?: string; maxResults?: number }
) {
  const maxResults = Math.min(Math.max(Number(params.maxResults) || 15, 1), 50);
  const qs = new URLSearchParams({ maxResults: String(maxResults) });
  if (params.query?.trim()) qs.set('q', params.query.trim());

  const list = await gmailFetch<{
    drafts?: Array<{ id: string; message?: { id: string; threadId?: string } }>;
  }>(userId, `/drafts?${qs.toString()}`);

  const drafts = await Promise.all(
    (list.drafts || []).map(async (d) => {
      const detail = await gmailFetch<{
        id: string;
        message: GmailMessageRaw;
      }>(userId, `/drafts/${encodeURIComponent(d.id)}?format=full`);
      return {
        draftId: detail.id,
        ...formatMessageFull(detail.message),
      };
    })
  );

  return { drafts };
}

export async function gmailCreateDraft(
  userId: string,
  params: {
    to: string;
    cc?: string;
    bcc?: string;
    subject: string;
    body: string;
    replyToMessageId?: string;
  }
) {
  let threadId: string | undefined;
  let inReplyTo: string | undefined;
  let references: string | undefined;

  if (params.replyToMessageId) {
    const orig = await gmailFetch<GmailMessageRaw>(
      userId,
      `/messages/${encodeURIComponent(params.replyToMessageId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`
    );
    threadId = orig.threadId;
    inReplyTo = getHeader(orig.payload?.headers, 'Message-ID');
    const origRefs = getHeader(orig.payload?.headers, 'References');
    references = [origRefs, inReplyTo].filter(Boolean).join(' ').trim() || undefined;
  }

  const raw = buildMimeRaw({
    to: params.to || '',
    cc: params.cc,
    bcc: params.bcc,
    subject: params.subject || '',
    body: params.body || '',
    inReplyTo,
    references,
  });

  return gmailFetch<{ id: string; message: { id: string; threadId?: string } }>(
    userId,
    '/drafts',
    {
      method: 'POST',
      body: JSON.stringify({
        message: {
          raw,
          ...(threadId ? { threadId } : {}),
        },
      }),
    }
  );
}

export async function gmailUpdateDraft(
  userId: string,
  params: {
    draftId: string;
    to?: string;
    cc?: string;
    bcc?: string;
    subject?: string;
    body?: string;
  }
) {
  const existing = await gmailFetch<{ id: string; message: GmailMessageRaw }>(
    userId,
    `/drafts/${encodeURIComponent(params.draftId)}?format=full`
  );
  const formatted = formatMessageFull(existing.message);

  const raw = buildMimeRaw({
    to: params.to ?? formatted.headers.to,
    cc: params.cc ?? formatted.headers.cc,
    bcc: params.bcc ?? formatted.headers.bcc,
    subject: params.subject ?? formatted.headers.subject,
    body: params.body ?? formatted.body,
    references: formatted.headers.references || undefined,
  });

  return gmailFetch<{ id: string; message: { id: string; threadId?: string } }>(
    userId,
    `/drafts/${encodeURIComponent(params.draftId)}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        message: {
          raw,
          ...(formatted.threadId ? { threadId: formatted.threadId } : {}),
        },
      }),
    }
  );
}

export async function gmailDeleteDraft(userId: string, params: { draftId: string }) {
  await gmailFetch(userId, `/drafts/${encodeURIComponent(params.draftId)}`, {
    method: 'DELETE',
  });
  return { deleted: true, draftId: params.draftId };
}

export async function gmailListLabels(userId: string) {
  return gmailFetch<{ labels: Array<{ id: string; name: string; type?: string }> }>(
    userId,
    '/labels'
  );
}

export async function gmailCreateLabel(userId: string, params: { name: string }) {
  return gmailFetch<{ id: string; name: string }>(userId, '/labels', {
    method: 'POST',
    body: JSON.stringify({
      name: params.name,
      labelListVisibility: 'labelShow',
      messageListVisibility: 'show',
    }),
  });
}

export async function gmailModifyThreadLabels(
  userId: string,
  params: {
    threadId: string;
    addLabelIds?: string[];
    removeLabelIds?: string[];
  }
) {
  return gmailFetch(
    userId,
    `/threads/${encodeURIComponent(params.threadId)}/modify`,
    {
      method: 'POST',
      body: JSON.stringify({
        addLabelIds: params.addLabelIds || [],
        removeLabelIds: params.removeLabelIds || [],
      }),
    }
  );
}

export async function gmailBatchModifyThreads(
  userId: string,
  params: {
    threadIds: string[];
    addLabelIds?: string[];
    removeLabelIds?: string[];
  }
) {
  const results = await Promise.all(
    (params.threadIds || []).map((threadId) =>
      gmailModifyThreadLabels(userId, {
        threadId,
        addLabelIds: params.addLabelIds,
        removeLabelIds: params.removeLabelIds,
      })
    )
  );
  return { modifiedCount: results.length };
}

export async function gmailTrashThreads(userId: string, params: { threadIds: string[] }) {
  const results = await Promise.all(
    (params.threadIds || []).map((threadId) =>
      gmailFetch(userId, `/threads/${encodeURIComponent(threadId)}/trash`, {
        method: 'POST',
      })
    )
  );
  return { trashedCount: results.length };
}

export async function gmailMarkSpam(userId: string, params: { threadIds: string[] }) {
  return gmailBatchModifyThreads(userId, {
    threadIds: params.threadIds,
    addLabelIds: ['SPAM'],
    removeLabelIds: ['INBOX'],
  });
}

export async function gmailListSubscriptions(userId: string) {
  const search = await gmailSearchThreads(userId, {
    query: 'unsubscribe',
    maxResults: 20,
  });

  const bySender = new Map<
    string,
    {
      sender: string;
      subject: string;
      listUnsubscribe: string;
      listUnsubscribePost: string;
      oneClickSupported: boolean;
    }
  >();

  await Promise.all(
    search.threads.map(async (t) => {
      const thread = await gmailFetch<GmailThreadRaw>(
        userId,
        `/threads/${encodeURIComponent(t.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post`
      );
      const msg = thread.messages?.[0];
      if (!msg) return;
      const headers = msg.payload?.headers;
      const listUnsubscribe = getHeader(headers, 'List-Unsubscribe');
      if (!listUnsubscribe) return;
      const listUnsubscribePost = getHeader(headers, 'List-Unsubscribe-Post');
      const sender = getHeader(headers, 'From') || t.sender;
      if (!bySender.has(sender)) {
        bySender.set(sender, {
          sender,
          subject: getHeader(headers, 'Subject') || t.subject,
          listUnsubscribe,
          listUnsubscribePost,
          oneClickSupported: /List-Unsubscribe=One-Click/i.test(listUnsubscribePost),
        });
      }
    })
  );

  return { subscriptions: Array.from(bySender.values()) };
}

export async function gmailUnsubscribe(
  userId: string,
  params: { senderEmail: string }
) {
  const search = await gmailSearchThreads(userId, {
    query: `from:${params.senderEmail}`,
    maxResults: 5,
  });

  for (const t of search.threads) {
    const thread = await gmailFetch<GmailThreadRaw>(
      userId,
      `/threads/${encodeURIComponent(t.id)}?format=metadata&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post`
    );
    for (const msg of thread.messages || []) {
      const listUnsub = getHeader(msg.payload?.headers, 'List-Unsubscribe');
      const listUnsubPost = getHeader(msg.payload?.headers, 'List-Unsubscribe-Post');
      if (!listUnsub) continue;

      const httpMatch = listUnsub.match(/<(https?:\/\/[^>]+)>/i);
      const url = httpMatch?.[1];
      if (url && /List-Unsubscribe=One-Click/i.test(listUnsubPost)) {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'List-Unsubscribe=One-Click',
        });
        return {
          unsubscribed: resp.ok,
          method: 'rfc8058_one_click_post',
          status: resp.status,
          url,
        };
      }
      if (url) {
        return {
          unsubscribed: false,
          method: 'manual_url',
          unsubscribeUrl: url,
        };
      }
    }
  }

  return {
    unsubscribed: false,
    error: `No List-Unsubscribe header found for ${params.senderEmail}`,
  };
}

export async function handleGmailToolCall(
  userId: string,
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  switch (name) {
    case 'gmail_search_threads':
      return gmailSearchThreads(userId, args as { query?: string; maxResults?: number; pageToken?: string });
    case 'gmail_get_thread':
      return gmailGetThread(userId, args as { threadId: string });
    case 'gmail_batch_get_messages':
      return gmailBatchGetMessages(userId, args as { messageIds: string[] });
    case 'gmail_read_attachment':
      return gmailReadAttachment(userId, args as { messageId: string; attachmentId: string });
    case 'gmail_compose_email':
      return gmailComposeEmail(
        args as { to: string; cc?: string; bcc?: string; subject: string; body: string }
      );
    case 'gmail_reply_email':
      return gmailReplyEmail(
        userId,
        args as { messageId: string; threadId?: string; body: string; replyAll?: boolean }
      );
    case 'gmail_forward_email':
      return gmailForwardEmail(
        userId,
        args as { messageId: string; to: string; cc?: string; bcc?: string; forwardNote?: string }
      );
    case 'gmail_list_drafts':
      return gmailListDrafts(userId, args as { query?: string; maxResults?: number });
    case 'gmail_create_draft':
      return gmailCreateDraft(
        userId,
        args as {
          to: string;
          cc?: string;
          bcc?: string;
          subject: string;
          body: string;
          replyToMessageId?: string;
        }
      );
    case 'gmail_update_draft':
      return gmailUpdateDraft(
        userId,
        args as {
          draftId: string;
          to?: string;
          cc?: string;
          bcc?: string;
          subject?: string;
          body?: string;
        }
      );
    case 'gmail_delete_draft':
      return gmailDeleteDraft(userId, args as { draftId: string });
    case 'gmail_list_labels':
      return gmailListLabels(userId);
    case 'gmail_create_label':
      return gmailCreateLabel(userId, args as { name: string });
    case 'gmail_modify_thread_labels':
      return gmailModifyThreadLabels(
        userId,
        args as { threadId: string; addLabelIds?: string[]; removeLabelIds?: string[] }
      );
    case 'gmail_batch_modify_threads':
      return gmailBatchModifyThreads(
        userId,
        args as { threadIds: string[]; addLabelIds?: string[]; removeLabelIds?: string[] }
      );
    case 'gmail_trash_threads':
      return gmailTrashThreads(userId, args as { threadIds: string[] });
    case 'gmail_mark_spam':
      return gmailMarkSpam(userId, args as { threadIds: string[] });
    case 'gmail_list_subscriptions':
      return gmailListSubscriptions(userId);
    case 'gmail_unsubscribe':
      return gmailUnsubscribe(userId, args as { senderEmail: string });
    default:
      throw new Error(`Unknown Gmail tool: ${name}`);
  }
}

export const GMAIL_FUNCTION_DECLARATIONS = [
  {
    name: 'gmail_search_threads',
    description:
      'Search Gmail threads using standard Gmail query syntax (from:, to:, subject:, is:unread, in:inbox, category:, after:, before:, has:attachment).',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Gmail search query string.' },
        maxResults: { type: 'INTEGER', description: 'Max threads to return (1-50).' },
        pageToken: { type: 'STRING', description: 'Pagination token.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'gmail_get_thread',
    description: 'Fetch a full Gmail thread with decoded message bodies, headers, and attachment metadata.',
    parameters: {
      type: 'OBJECT',
      properties: {
        threadId: { type: 'STRING', description: 'Gmail thread ID.' },
      },
      required: ['threadId'],
    },
  },
  {
    name: 'gmail_batch_get_messages',
    description: 'Fetch multiple Gmail messages by ID with full decoded bodies and headers.',
    parameters: {
      type: 'OBJECT',
      properties: {
        messageIds: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'List of Gmail message IDs.',
        },
      },
      required: ['messageIds'],
    },
  },
  {
    name: 'gmail_read_attachment',
    description: 'Fetch and decode a text-based email attachment (.txt, .csv, .json, .md, .html, .ics).',
    parameters: {
      type: 'OBJECT',
      properties: {
        messageId: { type: 'STRING', description: 'Gmail message ID.' },
        attachmentId: { type: 'STRING', description: 'Attachment ID from message metadata.' },
      },
      required: ['messageId', 'attachmentId'],
    },
  },
  {
    name: 'gmail_compose_email',
    description: 'Open an editable compose email card in chat instead of sending immediately.',
    parameters: {
      type: 'OBJECT',
      properties: {
        to: { type: 'STRING', description: 'Recipient email address(es).' },
        cc: { type: 'STRING', description: 'CC email address(es).' },
        bcc: { type: 'STRING', description: 'BCC email address(es).' },
        subject: { type: 'STRING', description: 'Email subject.' },
        body: { type: 'STRING', description: 'Plain-text email body.' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'gmail_reply_email',
    description: 'Prepare an editable reply email card in chat for an existing message.',
    parameters: {
      type: 'OBJECT',
      properties: {
        messageId: { type: 'STRING', description: 'Target Gmail message ID to reply to.' },
        threadId: { type: 'STRING', description: 'Optional thread ID.' },
        body: { type: 'STRING', description: 'Plain-text reply body.' },
        replyAll: { type: 'BOOLEAN', description: 'Whether to reply all.' },
      },
      required: ['messageId', 'body'],
    },
  },
  {
    name: 'gmail_forward_email',
    description: 'Prepare an editable forward email card in chat for an existing message.',
    parameters: {
      type: 'OBJECT',
      properties: {
        messageId: { type: 'STRING', description: 'Target Gmail message ID to forward.' },
        to: { type: 'STRING', description: 'Recipient email address(es).' },
        cc: { type: 'STRING', description: 'CC email address(es).' },
        bcc: { type: 'STRING', description: 'BCC email address(es).' },
        forwardNote: { type: 'STRING', description: 'Optional note above forwarded message.' },
      },
      required: ['messageId', 'to'],
    },
  },
  {
    name: 'gmail_list_drafts',
    description: 'List Gmail drafts.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Optional search query.' },
        maxResults: { type: 'INTEGER', description: 'Max drafts to return.' },
      },
    },
  },
  {
    name: 'gmail_create_draft',
    description: 'Create a Gmail draft.',
    parameters: {
      type: 'OBJECT',
      properties: {
        to: { type: 'STRING', description: 'Recipient email address(es).' },
        cc: { type: 'STRING', description: 'CC email address(es).' },
        bcc: { type: 'STRING', description: 'BCC email address(es).' },
        subject: { type: 'STRING', description: 'Email subject.' },
        body: { type: 'STRING', description: 'Plain-text email body.' },
        replyToMessageId: { type: 'STRING', description: 'Optional message ID to reply to.' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'gmail_update_draft',
    description: 'Update an existing Gmail draft, merging omitted fields.',
    parameters: {
      type: 'OBJECT',
      properties: {
        draftId: { type: 'STRING', description: 'Draft ID.' },
        to: { type: 'STRING', description: 'Recipient email address(es).' },
        cc: { type: 'STRING', description: 'CC email address(es).' },
        bcc: { type: 'STRING', description: 'BCC email address(es).' },
        subject: { type: 'STRING', description: 'Email subject.' },
        body: { type: 'STRING', description: 'Plain-text email body.' },
      },
      required: ['draftId'],
    },
  },
  {
    name: 'gmail_delete_draft',
    description: 'Delete a Gmail draft by ID.',
    parameters: {
      type: 'OBJECT',
      properties: {
        draftId: { type: 'STRING', description: 'Draft ID.' },
      },
      required: ['draftId'],
    },
  },
  {
    name: 'gmail_list_labels',
    description: 'List all Gmail labels.',
    parameters: {
      type: 'OBJECT',
      properties: {
        includeSystemLabels: {
          type: 'BOOLEAN',
          description: 'Whether to include system labels.',
        },
      },
    },
  },
  {
    name: 'gmail_create_label',
    description: 'Create a new Gmail label.',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: 'Label name.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'gmail_modify_thread_labels',
    description: 'Add or remove labels on a Gmail thread.',
    parameters: {
      type: 'OBJECT',
      properties: {
        threadId: { type: 'STRING', description: 'Thread ID.' },
        addLabelIds: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Label IDs to add.',
        },
        removeLabelIds: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Label IDs to remove.',
        },
      },
      required: ['threadId'],
    },
  },
  {
    name: 'gmail_batch_modify_threads',
    description: 'Add or remove labels on multiple Gmail threads.',
    parameters: {
      type: 'OBJECT',
      properties: {
        threadIds: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Thread IDs to modify.',
        },
        addLabelIds: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Label IDs to add.',
        },
        removeLabelIds: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Label IDs to remove.',
        },
      },
      required: ['threadIds'],
    },
  },
  {
    name: 'gmail_trash_threads',
    description: 'Move Gmail threads to Trash.',
    parameters: {
      type: 'OBJECT',
      properties: {
        threadIds: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Thread IDs to trash.',
        },
      },
      required: ['threadIds'],
    },
  },
  {
    name: 'gmail_mark_spam',
    description: 'Mark Gmail threads as Spam.',
    parameters: {
      type: 'OBJECT',
      properties: {
        threadIds: {
          type: 'ARRAY',
          items: { type: 'STRING' },
          description: 'Thread IDs to mark as spam.',
        },
      },
      required: ['threadIds'],
    },
  },
  {
    name: 'gmail_list_subscriptions',
    description: 'List email subscriptions detected via List-Unsubscribe headers.',
    parameters: {
      type: 'OBJECT',
      properties: {
        maxResults: {
          type: 'INTEGER',
          description: 'Optional max threads to scan.',
        },
      },
    },
  },
  {
    name: 'gmail_unsubscribe',
    description: 'Unsubscribe from a sender using RFC 8058 one-click POST or return the unsubscribe URL.',
    parameters: {
      type: 'OBJECT',
      properties: {
        senderEmail: { type: 'STRING', description: 'Sender email address.' },
      },
      required: ['senderEmail'],
    },
  },
] as const;
