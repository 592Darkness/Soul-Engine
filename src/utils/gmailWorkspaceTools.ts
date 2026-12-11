import * as cheerio from 'cheerio';
import {
  getOrRefreshWorkspaceTokenForUser,
  stripWorkspaceSecretsFromClientResponse,
  type WorkspaceServerDeps,
} from './googleWorkspaceServer.ts';
import { fetchWithSsrfProtection, validateExternalHttpUrl } from './ssrfGuard.ts';

export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
export const GMAIL_MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const MAX_ATTACHMENT_TEXT_CHARS = 50_000;

export interface GmailHeaderEntry {
  name?: string;
  value?: string;
}

export interface GmailMessagePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeaderEntry[];
  body?: {
    attachmentId?: string;
    size?: number;
    data?: string;
  };
  parts?: GmailMessagePart[];
}

export interface GmailRawMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  historyId?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
}

export interface GmailAttachmentMeta {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
  isTextReadable: boolean;
  isInline?: boolean;
  sourceMessageId?: string;
}

export interface GmailAttachmentInput {
  filename: string;
  mimeType?: string;
  contentText?: string;
  contentBase64?: string;
  attachmentId?: string;
  sourceMessageId?: string;
  size?: number;
}

export interface HydratedGmailMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  snippet: string;
  headers: {
    From: string;
    To: string;
    Cc: string;
    Bcc: string;
    Subject: string;
    Date: string;
    'Message-ID': string;
    References: string;
    'In-Reply-To': string;
    'Reply-To': string;
    'List-Unsubscribe': string;
    'List-Unsubscribe-Post': string;
  };
  bodyText: string;
  bodySource: 'text/plain' | 'text/html_stripped' | 'empty';
  attachments: GmailAttachmentMeta[];
}

export interface GmailComposeCardAction {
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
  attachments?: GmailAttachmentInput[];
}

export interface GmailConfirmItemSummary {
  id: string;
  subject?: string;
  sender?: string;
  to?: string;
  date?: string;
  snippet?: string;
}

export interface GmailConfirmAction {
  type: 'gmail_confirm_action';
  action: 'delete_draft' | 'trash_threads' | 'mark_spam' | 'unsubscribe';
  title: string;
  summary: string;
  draftId?: string;
  threadIds?: string[];
  items?: GmailConfirmItemSummary[];
  senderEmail?: string;
  senderName?: string;
  latestSubject?: string;
  supportsOneClickPost?: boolean;
  unsubscribeUrl?: string;
  unsubscribeMailto?: string;
}

export interface GmailScopeUpgradeAction {
  type: 'gmail_scope_upgrade' | 'workspace_scope_upgrade';
  service?: 'gmail';
  requiredScope: string;
  message: string;
  needsReconnect?: boolean;
}

export type GmailUiAction =
  | GmailComposeCardAction
  | GmailConfirmAction
  | GmailScopeUpgradeAction;

export interface GmailInsufficientScopeErrorPayload {
  insufficientScope: true;
  requiredScope: string;
  message: string;
}

export class GmailInsufficientScopeError extends Error {
  readonly requiredScope: string;
  readonly insufficientScope = true;

  constructor(
    message = 'Additional Gmail permission (gmail.modify) is required for inbox organization, trash, spam, or draft deletion.',
    requiredScope = GMAIL_MODIFY_SCOPE
  ) {
    super(message);
    this.name = 'GmailInsufficientScopeError';
    this.requiredScope = requiredScope;
  }
}

export function decodeBase64UrlToBuffer(data?: string | null): Buffer {
  if (!data || typeof data !== 'string') return Buffer.alloc(0);
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = normalized.length % 4;
  const padded = padLen === 0 ? normalized : normalized + '='.repeat(4 - padLen);
  return Buffer.from(padded, 'base64');
}

export function decodeBase64UrlToUtf8(data?: string | null): string {
  const buf = decodeBase64UrlToBuffer(data);
  if (buf.length === 0) return '';
  return buf.toString('utf8');
}

export function encodeBase64Url(input: string | Buffer): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function stripHtmlToPlainText(html: string): string {
  if (!html || typeof html !== 'string') return '';
  try {
    const $ = cheerio.load(html);
    $('script, style, head, noscript, svg, meta, link').remove();
    $('br').replaceWith('\n');
    $('hr').replaceWith('\n---\n');
    $('p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote, section, article').each((_i, el) => {
      const node = $(el);
      const tag = (el as { tagName?: string }).tagName?.toLowerCase();
      if (tag === 'li') {
        node.prepend('\n- ');
      } else {
        node.prepend('\n');
        node.append('\n');
      }
    });
    const rawText = $.root().text();
    return rawText
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.csv',
  '.json',
  '.md',
  '.markdown',
  '.html',
  '.htm',
  '.ics',
  '.log',
  '.xml',
  '.yaml',
  '.yml',
  '.tsv',
]);

const TEXT_MIME_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'application/csv',
  'text/csv',
  'text/calendar',
  'application/ics',
  'application/xml',
  'text/xml',
  'application/javascript',
  'application/x-yaml',
  'text/markdown',
]);

export function isTextAttachmentSupported(filename: string, mimeType: string): boolean {
  const lowerMime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (lowerMime.startsWith('text/') || TEXT_MIME_TYPES.has(lowerMime)) {
    return true;
  }
  const lowerName = String(filename || '').toLowerCase().trim();
  const dotIdx = lowerName.lastIndexOf('.');
  if (dotIdx >= 0) {
    return TEXT_EXTENSIONS.has(lowerName.slice(dotIdx));
  }
  return false;
}

export function getHeaderValue(headers: GmailHeaderEntry[] | undefined, targetName: string): string {
  if (!Array.isArray(headers)) return '';
  const lower = targetName.toLowerCase();
  const found = headers.find((h) => String(h?.name || '').toLowerCase() === lower);
  return typeof found?.value === 'string' ? found.value.trim() : '';
}

export function extractMessageBodiesAndAttachments(
  payload?: GmailMessagePart,
  sourceMessageId?: string
): {
  plainTextBody: string;
  htmlFallbackBody: string;
  bodyText: string;
  bodySource: 'text/plain' | 'text/html_stripped' | 'empty';
  attachments: GmailAttachmentMeta[];
} {
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: GmailAttachmentMeta[] = [];

  const walk = (part?: GmailMessagePart) => {
    if (!part) return;
    const mimeType = String(part.mimeType || '').toLowerCase().split(';')[0].trim();
    const filename = String(part.filename || '').trim();
    const attachmentId = String(part.body?.attachmentId || '').trim();
    const disposition = getHeaderValue(part.headers, 'Content-Disposition').toLowerCase();
    const isAttachment = Boolean(filename || attachmentId || disposition.startsWith('attachment'));

    if (isAttachment && attachmentId) {
      attachments.push({
        attachmentId,
        filename: filename || `attachment-${attachments.length + 1}`,
        mimeType: mimeType || 'application/octet-stream',
        size: Number(part.body?.size) || 0,
        isTextReadable: isTextAttachmentSupported(filename, mimeType),
        isInline: disposition.startsWith('inline'),
        ...(sourceMessageId ? { sourceMessageId } : {}),
      });
    } else if (mimeType === 'text/plain' && part.body?.data && !filename) {
      const decoded = decodeBase64UrlToUtf8(part.body.data).trim();
      if (decoded) plainParts.push(decoded);
    } else if (mimeType === 'text/html' && part.body?.data && !filename) {
      const decoded = decodeBase64UrlToUtf8(part.body.data).trim();
      if (decoded) htmlParts.push(decoded);
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        walk(child);
      }
    }
  };

  walk(payload);

  const plainTextBody = plainParts.join('\n\n').trim();
  const htmlFallbackBody = htmlParts.length > 0 ? stripHtmlToPlainText(htmlParts.join('\n\n')) : '';

  if (plainTextBody) {
    return {
      plainTextBody,
      htmlFallbackBody,
      bodyText: plainTextBody,
      bodySource: 'text/plain',
      attachments,
    };
  }
  if (htmlFallbackBody) {
    return {
      plainTextBody: '',
      htmlFallbackBody,
      bodyText: htmlFallbackBody,
      bodySource: 'text/html_stripped',
      attachments,
    };
  }
  return {
    plainTextBody: '',
    htmlFallbackBody: '',
    bodyText: '',
    bodySource: 'empty',
    attachments,
  };
}

export function hydrateGmailMessage(raw: GmailRawMessage): HydratedGmailMessage {
  const headers = raw.payload?.headers;
  const extracted = extractMessageBodiesAndAttachments(raw.payload, raw.id);
  const bodyText = extracted.bodyText || String(raw.snippet || '').trim();

  return {
    id: raw.id,
    threadId: raw.threadId,
    labelIds: Array.isArray(raw.labelIds) ? raw.labelIds : [],
    snippet: String(raw.snippet || ''),
    headers: {
      From: getHeaderValue(headers, 'From'),
      To: getHeaderValue(headers, 'To'),
      Cc: getHeaderValue(headers, 'Cc'),
      Bcc: getHeaderValue(headers, 'Bcc'),
      Subject: getHeaderValue(headers, 'Subject') || '(No Subject)',
      Date: getHeaderValue(headers, 'Date'),
      'Message-ID': getHeaderValue(headers, 'Message-ID'),
      References: getHeaderValue(headers, 'References'),
      'In-Reply-To': getHeaderValue(headers, 'In-Reply-To'),
      'Reply-To': getHeaderValue(headers, 'Reply-To'),
      'List-Unsubscribe': getHeaderValue(headers, 'List-Unsubscribe'),
      'List-Unsubscribe-Post': getHeaderValue(headers, 'List-Unsubscribe-Post'),
    },
    bodyText,
    bodySource: extracted.bodySource,
    attachments: extracted.attachments,
  };
}

const SIMPLE_EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const ANGLE_EMAIL_RE = /<\s*([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)\s*>/;
const PLACEHOLDER_TO_PATTERNS = [
  /^(none|n\/a|na|tbd|todo|null|undefined|unknown|blank|empty)$/i,
  /^(recipient\s*(needed|required|tbd|email|unknown|address)?|insert\s*(recipient\s*)?email(\s*address)?|enter\s*(recipient\s*)?email|email\s*(needed|tbd|here|address)|no\s*recipient(\s*yet)?|optional\s*recipient(\s*email)?)$/i,
];

export function sanitizeHeaderSingleLine(val: unknown): string {
  return String(val ?? '').replace(/[\r\n]+/g, ' ').trim();
}

export function sanitizeRecipientList(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const single = sanitizeHeaderSingleLine(raw)
    .replace(/<\s*\[[^\]]*\]\s*>/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .trim();
  if (!single) return '';
  const unwrapped = single.replace(/^[<(]+|[>)]+$/g, '').trim();
  if (!unwrapped || PLACEHOLDER_TO_PATTERNS.some((re) => re.test(unwrapped))) {
    return '';
  }
  return single;
}

export function extractEmailOnly(addressEntry: string): string {
  const clean = sanitizeHeaderSingleLine(addressEntry);
  if (!clean) return '';
  const angle = clean.match(ANGLE_EMAIL_RE);
  if (angle?.[1]) return angle[1].toLowerCase();
  if (SIMPLE_EMAIL_RE.test(clean)) return clean.toLowerCase();
  return '';
}

export function splitAddressList(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const entries: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === ',' && !inQuotes) {
      if (current.trim()) entries.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) entries.push(current.trim());
  return entries;
}

export function hasValidEmailInList(raw: string): boolean {
  const list = splitAddressList(sanitizeRecipientList(raw));
  return list.length > 0 && list.every((item) => Boolean(extractEmailOnly(item)));
}

function encodeRfc2047Subject(subject: string): string {
  const clean = sanitizeHeaderSingleLine(subject);
  if (!clean) return '';
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

export function buildRfc2822MessageRaw(params: {
  from?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
  isHtml?: boolean;
  attachments?: Array<{
    filename: string;
    mimeType: string;
    contentBase64: string;
  }>;
}): string {
  const headerLines: string[] = [];
  const cleanFrom = sanitizeHeaderSingleLine(params.from);
  if (cleanFrom) headerLines.push(`From: ${cleanFrom}`);

  const cleanTo = sanitizeRecipientList(params.to);
  if (cleanTo) headerLines.push(`To: ${cleanTo}`);

  const cleanCc = sanitizeRecipientList(params.cc);
  if (cleanCc) headerLines.push(`Cc: ${cleanCc}`);

  const cleanBcc = sanitizeRecipientList(params.bcc);
  if (cleanBcc) headerLines.push(`Bcc: ${cleanBcc}`);

  headerLines.push(`Subject: ${encodeRfc2047Subject(params.subject || '')}`);

  const cleanInReplyTo = sanitizeHeaderSingleLine(params.inReplyTo);
  if (cleanInReplyTo) headerLines.push(`In-Reply-To: ${cleanInReplyTo}`);

  const cleanReferences = sanitizeHeaderSingleLine(params.references);
  if (cleanReferences) headerLines.push(`References: ${cleanReferences}`);

  headerLines.push('MIME-Version: 1.0');

  const validAttachments = (params.attachments || []).filter(
    (att) => att && att.filename && att.contentBase64
  );

  if (validAttachments.length === 0) {
    headerLines.push(
      params.isHtml
        ? 'Content-Type: text/html; charset="UTF-8"'
        : 'Content-Type: text/plain; charset="UTF-8"'
    );
    headerLines.push('Content-Transfer-Encoding: 8bit');
    headerLines.push('');
    headerLines.push(params.body || '');
    return encodeBase64Url(headerLines.join('\r\n'));
  }

  const boundary = `soul_engine_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  headerLines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  headerLines.push('');

  const bodyParts: string[] = [];
  bodyParts.push(`--${boundary}`);
  bodyParts.push(
    params.isHtml
      ? 'Content-Type: text/html; charset="UTF-8"'
      : 'Content-Type: text/plain; charset="UTF-8"'
  );
  bodyParts.push('Content-Transfer-Encoding: 8bit');
  bodyParts.push('');
  bodyParts.push(params.body || '');

  for (const att of validAttachments) {
    const safeName = sanitizeHeaderSingleLine(att.filename).replace(/["\\]/g, '_');
    const safeMime = sanitizeHeaderSingleLine(att.mimeType || 'application/octet-stream');
    const wrappedB64 = att.contentBase64.replace(/(.{76})/g, '$1\r\n');
    bodyParts.push(`--${boundary}`);
    bodyParts.push(`Content-Type: ${safeMime}; name="${safeName}"`);
    bodyParts.push('Content-Transfer-Encoding: base64');
    bodyParts.push(`Content-Disposition: attachment; filename="${safeName}"`);
    bodyParts.push('');
    bodyParts.push(wrappedB64);
  }
  bodyParts.push(`--${boundary}--`);

  return encodeBase64Url([...headerLines, ...bodyParts].join('\r\n'));
}

export function computeReplyHeadersAndRecipients(params: {
  targetMessage: HydratedGmailMessage;
  replyAll?: boolean;
  userEmail?: string;
}): {
  to: string;
  cc: string;
  subject: string;
  threadId: string;
  inReplyTo: string;
  references: string;
} {
  const { targetMessage, replyAll = false, userEmail = '' } = params;
  const selfLower = userEmail.trim().toLowerCase();
  const h = targetMessage.headers;

  const rawReplyTarget = h['Reply-To'] || h.From || h.To;
  const primaryTo = sanitizeRecipientList(rawReplyTarget);
  const primaryToEmail = extractEmailOnly(primaryTo);

  let cc = '';
  if (replyAll) {
    const seen = new Set<string>();
    if (primaryToEmail) seen.add(primaryToEmail);
    if (selfLower) seen.add(selfLower);

    const ccCandidates = [
      ...splitAddressList(h.To),
      ...splitAddressList(h.Cc),
    ];
    const kept: string[] = [];
    for (const entry of ccCandidates) {
      const email = extractEmailOnly(entry);
      if (email && !seen.has(email)) {
        seen.add(email);
        kept.push(entry);
      }
    }
    cc = kept.join(', ');
  }

  const baseSubject = (h.Subject || '').trim();
  const subject = /^re:/i.test(baseSubject) ? baseSubject : `Re: ${baseSubject || '(No Subject)'}`;

  const msgId = h['Message-ID'];
  const existingRefs = h.References ? h.References.split(/\s+/).filter(Boolean) : [];
  if (msgId && !existingRefs.includes(msgId)) {
    existingRefs.push(msgId);
  }

  return {
    to: primaryTo,
    cc,
    subject,
    threadId: targetMessage.threadId,
    inReplyTo: msgId,
    references: existingRefs.join(' '),
  };
}

export function computeForwardPayload(params: {
  targetMessage: HydratedGmailMessage;
  forwardNote?: string;
}): {
  subject: string;
  body: string;
} {
  const { targetMessage, forwardNote } = params;
  const h = targetMessage.headers;
  const baseSubject = (h.Subject || '').trim();
  const subject = /^fwd?:/i.test(baseSubject) ? baseSubject : `Fwd: ${baseSubject || '(No Subject)'}`;

  const headerBlock = [
    '---------- Forwarded message ---------',
    `From: ${h.From || 'Unknown'}`,
    h.Date ? `Date: ${h.Date}` : '',
    `Subject: ${h.Subject || '(No Subject)'}`,
    h.To ? `To: ${h.To}` : '',
    h.Cc ? `Cc: ${h.Cc}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const note = String(forwardNote || '').trim();
  const body = [note, `${headerBlock}\n\n${targetMessage.bodyText}`].filter(Boolean).join('\n\n');

  return { subject, body };
}

export function parseListUnsubscribeHeader(
  listUnsubscribe: string,
  listUnsubscribePost: string
): {
  unsubscribeUrl: string;
  unsubscribeMailto: string;
  supportsOneClickPost: boolean;
} {
  const matches = Array.from(String(listUnsubscribe || '').matchAll(/<([^>]+)>/g)).map((m) =>
    m[1].trim()
  );

  let unsubscribeUrl = '';
  let unsubscribeMailto = '';

  for (const candidate of matches) {
    if (!unsubscribeUrl && /^https?:\/\//i.test(candidate)) {
      try {
        const validated = validateExternalHttpUrl(candidate);
        unsubscribeUrl = validated.toString();
      } catch {
        // Skip unsafe or private URL
      }
    } else if (!unsubscribeMailto && /^mailto:/i.test(candidate)) {
      unsubscribeMailto = candidate;
    }
  }

  const supportsOneClickPost =
    Boolean(unsubscribeUrl) &&
    /list-unsubscribe\s*=\s*one-click/i.test(String(listUnsubscribePost || ''));

  return {
    unsubscribeUrl,
    unsubscribeMailto,
    supportsOneClickPost,
  };
}

function isInsufficientScopeResponse(status: number, bodyTextOrJson: unknown): boolean {
  if (status !== 403) return false;
  const text =
    typeof bodyTextOrJson === 'string' ? bodyTextOrJson : JSON.stringify(bodyTextOrJson || '');
  return /insufficient.*permission|insufficient.*scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT|Request had insufficient authentication scopes/i.test(
    text
  );
}

export async function callGmailApiForUser<T = unknown>(
  deps: WorkspaceServerDeps,
  userId: string,
  pathAndQuery: string,
  init: RequestInit = {}
): Promise<T> {
  const fetchFn = deps.fetchImpl || fetch;
  const targetUrl = pathAndQuery.startsWith('https://')
    ? pathAndQuery
    : `${GMAIL_API_BASE}${pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`}`;

  let tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, {
    userId,
    forceRefresh: false,
  });
  if (tokenRes.status !== 200 || typeof tokenRes.body.access_token !== 'string') {
    const clean = stripWorkspaceSecretsFromClientResponse(tokenRes.body);
    throw new Error(String(clean.error || 'Google Workspace is not connected for Gmail.'));
  }

  const execute = (accessToken: string) =>
    fetchFn(targetUrl, {
      ...init,
      headers: {
        ...(init.headers || {}),
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: init.signal || AbortSignal.timeout(15_000),
    });

  let resp = await execute(tokenRes.body.access_token);
  if (resp.status === 401) {
    tokenRes = await getOrRefreshWorkspaceTokenForUser(deps, {
      userId,
      forceRefresh: true,
    });
    if (tokenRes.status !== 200 || typeof tokenRes.body.access_token !== 'string') {
      const clean = stripWorkspaceSecretsFromClientResponse(tokenRes.body);
      throw new Error(String(clean.error || 'Google Workspace token refresh failed.'));
    }
    resp = await execute(tokenRes.body.access_token);
  }

  if (resp.status === 204) {
    return {} as T;
  }

  const rawText = await resp.text().catch(() => '');
  let parsed: unknown = null;
  try {
    parsed = rawText ? JSON.parse(rawText) : {};
  } catch {
    parsed = rawText;
  }

  if (!resp.ok) {
    if (isInsufficientScopeResponse(resp.status, parsed)) {
      throw new GmailInsufficientScopeError();
    }
    const errMsg =
      (parsed as { error?: { message?: string } })?.error?.message ||
      (typeof parsed === 'string' ? parsed : `Gmail API failed (HTTP ${resp.status})`);
    throw new Error(errMsg);
  }

  return parsed as T;
}

// ============================================================================
// Gmail Tool Implementations
// ============================================================================

export async function gmailSearchThreads(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { query?: string; maxResults?: number; pageToken?: string }
) {
  const maxResults = Math.max(1, Math.min(25, Number(args.maxResults) || 10));
  const params = new URLSearchParams({ maxResults: String(maxResults) });
  if (args.query && args.query.trim()) {
    params.set('q', args.query.trim());
  }
  if (args.pageToken && args.pageToken.trim()) {
    params.set('pageToken', args.pageToken.trim());
  }

  const listData = await callGmailApiForUser<{
    threads?: Array<{ id: string; snippet?: string; historyId?: string }>;
    nextPageToken?: string;
    resultSizeEstimate?: number;
  }>(deps, userId, `/threads?${params.toString()}`);

  const rawThreads = listData.threads || [];
  if (rawThreads.length === 0) {
    return {
      threads: [],
      nextPageToken: listData.nextPageToken || null,
      resultSizeEstimate: listData.resultSizeEstimate || 0,
    };
  }

  const hydrated = await Promise.all(
    rawThreads.map(async (t) => {
      try {
        const threadMeta = await callGmailApiForUser<{
          id: string;
          messages?: GmailRawMessage[];
        }>(
          deps,
          userId,
          `/threads/${encodeURIComponent(t.id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Date`
        );
        const msgs = threadMeta.messages || [];
        const firstMsg = msgs[0];
        const latestMsg = msgs[msgs.length - 1] || firstMsg;
        const headers = latestMsg?.payload?.headers || firstMsg?.payload?.headers;

        const labelSet = new Set<string>();
        for (const m of msgs) {
          for (const lid of m.labelIds || []) labelSet.add(lid);
        }

        const toVal = getHeaderValue(headers, 'To');
        const ccVal = getHeaderValue(headers, 'Cc');
        const recipients = [toVal, ccVal].filter(Boolean).join(', ');

        return {
          id: threadMeta.id,
          messageCount: msgs.length,
          subject:
            getHeaderValue(firstMsg?.payload?.headers, 'Subject') ||
            getHeaderValue(headers, 'Subject') ||
            '(No Subject)',
          sender: getHeaderValue(headers, 'From') || 'Unknown Sender',
          recipients,
          date: getHeaderValue(headers, 'Date'),
          labelIds: Array.from(labelSet),
          snippet: latestMsg?.snippet || t.snippet || '',
        };
      } catch {
        return {
          id: t.id,
          messageCount: 1,
          subject: '(Unavailable)',
          sender: 'Unknown',
          recipients: '',
          date: '',
          labelIds: [],
          snippet: t.snippet || '',
        };
      }
    })
  );

  return {
    threads: hydrated,
    nextPageToken: listData.nextPageToken || null,
    resultSizeEstimate: listData.resultSizeEstimate ?? hydrated.length,
  };
}

export async function gmailGetThread(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { threadId: string }
) {
  const threadId = String(args.threadId || '').trim();
  if (!threadId) throw new Error('threadId is required.');

  const data = await callGmailApiForUser<{
    id: string;
    historyId?: string;
    messages?: GmailRawMessage[];
  }>(deps, userId, `/threads/${encodeURIComponent(threadId)}?format=full`);

  const messages = (data.messages || []).map(hydrateGmailMessage);
  return {
    id: data.id,
    historyId: data.historyId || '',
    messageCount: messages.length,
    messages,
  };
}

export async function gmailBatchGetMessages(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { messageIds: string[] }
) {
  const ids = Array.isArray(args.messageIds)
    ? args.messageIds.map((id) => String(id || '').trim()).filter(Boolean).slice(0, 15)
    : [];
  if (ids.length === 0) throw new Error('At least one messageId is required.');

  const messages = await Promise.all(
    ids.map(async (id) => {
      const raw = await callGmailApiForUser<GmailRawMessage>(
        deps,
        userId,
        `/messages/${encodeURIComponent(id)}?format=full`
      );
      return hydrateGmailMessage(raw);
    })
  );

  return { messages };
}

export async function gmailReadAttachment(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { messageId: string; attachmentId: string }
) {
  const messageId = String(args.messageId || '').trim();
  const attachmentId = String(args.attachmentId || '').trim();
  if (!messageId || !attachmentId) {
    throw new Error('messageId and attachmentId are required.');
  }

  const msg = await callGmailApiForUser<GmailRawMessage>(
    deps,
    userId,
    `/messages/${encodeURIComponent(messageId)}?format=full`
  );
  const hydrated = hydrateGmailMessage(msg);
  const meta = hydrated.attachments.find((a) => a.attachmentId === attachmentId);
  const filename = meta?.filename || 'attachment';
  const mimeType = meta?.mimeType || 'application/octet-stream';

  const attData = await callGmailApiForUser<{ data?: string; size?: number }>(
    deps,
    userId,
    `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`
  );

  const isText = isTextAttachmentSupported(filename, mimeType);
  if (!isText) {
    return {
      messageId,
      attachmentId,
      filename,
      mimeType,
      size: attData.size ?? meta?.size ?? 0,
      isText: false,
      content: '',
      note: `Binary attachment (${mimeType}). Only text-based attachments (.txt, .csv, .json, .md, .html, .ics) can be decoded directly.`,
    };
  }

  const rawText = decodeBase64UrlToUtf8(attData.data || '');
  const lower = filename.toLowerCase();
  const finalContent =
    lower.endsWith('.html') || lower.endsWith('.htm') || mimeType === 'text/html'
      ? stripHtmlToPlainText(rawText)
      : rawText;

  const truncated = finalContent.length > MAX_ATTACHMENT_TEXT_CHARS;
  return {
    messageId,
    attachmentId,
    filename,
    mimeType,
    size: attData.size ?? meta?.size ?? rawText.length,
    isText: true,
    truncated,
    content: finalContent.slice(0, MAX_ATTACHMENT_TEXT_CHARS),
  };
}

export async function gmailComposeEmail(args: {
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  attachments?: GmailAttachmentInput[];
}): Promise<{ toolResult: Record<string, unknown>; uiAction: GmailComposeCardAction }> {
  const uiAction: GmailComposeCardAction = {
    type: 'gmail_compose_card',
    mode: 'compose',
    to: sanitizeRecipientList(args.to),
    cc: sanitizeRecipientList(args.cc),
    bcc: sanitizeRecipientList(args.bcc),
    subject: sanitizeHeaderSingleLine(args.subject),
    body: String(args.body || ''),
    ...(Array.isArray(args.attachments) && args.attachments.length > 0
      ? { attachments: args.attachments }
      : {}),
  };

  return {
    toolResult: {
      status: 'awaiting_user_confirmation',
      cardRenderedInChat: true,
      type: 'gmail_compose_card',
      mode: 'compose',
      to: uiAction.to,
      cc: uiAction.cc,
      subject: uiAction.subject,
      instruction:
        'An editable email compose card is now displayed to the user. Wait for the user to review and click Send, Save as Draft, or Discard. Never claim the email has already been sent.',
    },
    uiAction,
  };
}

export async function gmailReplyEmail(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  args: {
    messageId?: string;
    threadId?: string;
    body?: string;
    replyAll?: boolean;
    attachments?: GmailAttachmentInput[];
  }
): Promise<{ toolResult: Record<string, unknown>; uiAction: GmailComposeCardAction }> {
  let targetMessage: HydratedGmailMessage | null = null;
  const reqMsgId = String(args.messageId || '').trim();
  const reqThreadId = String(args.threadId || '').trim();

  if (reqMsgId) {
    const raw = await callGmailApiForUser<GmailRawMessage>(
      deps,
      userId,
      `/messages/${encodeURIComponent(reqMsgId)}?format=full`
    );
    targetMessage = hydrateGmailMessage(raw);
  } else if (reqThreadId) {
    const thread = await gmailGetThread(deps, userId, { threadId: reqThreadId });
    targetMessage = thread.messages[thread.messages.length - 1] || null;
  }

  if (!targetMessage) {
    throw new Error('Could not resolve target message or thread for reply.');
  }

  const replyMeta = computeReplyHeadersAndRecipients({
    targetMessage,
    replyAll: Boolean(args.replyAll),
    userEmail,
  });

  const uiAction: GmailComposeCardAction = {
    type: 'gmail_compose_card',
    mode: 'reply',
    replyToMessageId: targetMessage.id,
    threadId: replyMeta.threadId,
    inReplyTo: replyMeta.inReplyTo,
    references: replyMeta.references,
    replyAll: Boolean(args.replyAll),
    to: replyMeta.to,
    cc: replyMeta.cc,
    bcc: '',
    subject: replyMeta.subject,
    body: String(args.body || ''),
    originalSender: targetMessage.headers.From,
    originalDate: targetMessage.headers.Date,
    ...(Array.isArray(args.attachments) && args.attachments.length > 0
      ? { attachments: args.attachments }
      : {}),
  };

  return {
    toolResult: {
      status: 'awaiting_user_confirmation',
      cardRenderedInChat: true,
      type: 'gmail_compose_card',
      mode: 'reply',
      to: uiAction.to,
      cc: uiAction.cc,
      subject: uiAction.subject,
      threadId: uiAction.threadId,
      inReplyTo: uiAction.inReplyTo,
      instruction:
        'An editable reply card with resolved threading headers is now displayed to the user. Wait for the user to click Send, Save as Draft, or Discard.',
    },
    uiAction,
  };
}

export async function gmailForwardEmail(
  deps: WorkspaceServerDeps,
  userId: string,
  args: {
    messageId: string;
    to?: string;
    cc?: string;
    bcc?: string;
    forwardNote?: string;
    attachments?: GmailAttachmentInput[];
  }
): Promise<{ toolResult: Record<string, unknown>; uiAction: GmailComposeCardAction }> {
  const messageId = String(args.messageId || '').trim();
  if (!messageId) throw new Error('messageId is required to forward an email.');

  const raw = await callGmailApiForUser<GmailRawMessage>(
    deps,
    userId,
    `/messages/${encodeURIComponent(messageId)}?format=full`
  );
  const targetMessage = hydrateGmailMessage(raw);
  const fwd = computeForwardPayload({
    targetMessage,
    forwardNote: args.forwardNote,
  });

  const resolvedAttachments: GmailAttachmentInput[] =
    Array.isArray(args.attachments) && args.attachments.length > 0
      ? args.attachments
      : targetMessage.attachments.map((att) => ({
          filename: att.filename,
          mimeType: att.mimeType,
          attachmentId: att.attachmentId,
          sourceMessageId: targetMessage.id,
          size: att.size,
        }));

  const uiAction: GmailComposeCardAction = {
    type: 'gmail_compose_card',
    mode: 'forward',
    sourceMessageId: targetMessage.id,
    to: sanitizeRecipientList(args.to),
    cc: sanitizeRecipientList(args.cc),
    bcc: sanitizeRecipientList(args.bcc),
    subject: fwd.subject,
    body: fwd.body,
    originalSender: targetMessage.headers.From,
    originalDate: targetMessage.headers.Date,
    ...(resolvedAttachments.length > 0 ? { attachments: resolvedAttachments } : {}),
  };

  return {
    toolResult: {
      status: 'awaiting_user_confirmation',
      cardRenderedInChat: true,
      type: 'gmail_compose_card',
      mode: 'forward',
      to: uiAction.to,
      cc: uiAction.cc,
      subject: uiAction.subject,
      attachmentCount: resolvedAttachments.length,
      instruction:
        'An editable forward card is now displayed to the user. Wait for the user to click Send, Save as Draft, or Discard.',
    },
    uiAction,
  };
}

export async function gmailListDrafts(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { query?: string; maxResults?: number }
) {
  const maxResults = Math.max(1, Math.min(25, Number(args.maxResults) || 10));
  const params = new URLSearchParams({ maxResults: String(maxResults) });
  if (args.query && args.query.trim()) {
    params.set('q', args.query.trim());
  }

  const listData = await callGmailApiForUser<{
    drafts?: Array<{ id: string; message?: { id: string; threadId?: string } }>;
  }>(deps, userId, `/drafts?${params.toString()}`);

  const rawDrafts = listData.drafts || [];
  const drafts = await Promise.all(
    rawDrafts.map(async (d) => {
      try {
        const detail = await callGmailApiForUser<{ id: string; message: GmailRawMessage }>(
          deps,
          userId,
          `/drafts/${encodeURIComponent(d.id)}?format=metadata`
        );
        const headers = detail.message?.payload?.headers;
        return {
          draftId: detail.id,
          messageId: detail.message?.id || '',
          threadId: detail.message?.threadId || '',
          to: getHeaderValue(headers, 'To'),
          cc: getHeaderValue(headers, 'Cc'),
          bcc: getHeaderValue(headers, 'Bcc'),
          subject: getHeaderValue(headers, 'Subject') || '(No Subject)',
          date: getHeaderValue(headers, 'Date'),
          snippet: detail.message?.snippet || '',
        };
      } catch {
        return {
          draftId: d.id,
          messageId: d.message?.id || '',
          threadId: d.message?.threadId || '',
          to: '',
          cc: '',
          bcc: '',
          subject: '(Draft)',
          date: '',
          snippet: '',
        };
      }
    })
  );

  return { drafts };
}

export async function gmailCreateDraft(
  deps: WorkspaceServerDeps,
  userId: string,
  userEmail: string,
  args: {
    to?: string;
    cc?: string;
    bcc?: string;
    subject?: string;
    body?: string;
    replyToMessageId?: string;
  }
) {
  let threadId: string | undefined;
  let inReplyTo = '';
  let references = '';
  let resolvedTo = sanitizeRecipientList(args.to);
  let resolvedCc = sanitizeRecipientList(args.cc);
  let resolvedSubject = sanitizeHeaderSingleLine(args.subject);

  if (args.replyToMessageId && args.replyToMessageId.trim()) {
    const rawTarget = await callGmailApiForUser<GmailRawMessage>(
      deps,
      userId,
      `/messages/${encodeURIComponent(args.replyToMessageId.trim())}?format=metadata`
    );
    const hydrated = hydrateGmailMessage(rawTarget);
    const replyMeta = computeReplyHeadersAndRecipients({
      targetMessage: hydrated,
      replyAll: false,
      userEmail,
    });
    threadId = replyMeta.threadId;
    inReplyTo = replyMeta.inReplyTo;
    references = replyMeta.references;
    if (!resolvedTo) resolvedTo = replyMeta.to;
    if (!resolvedSubject) resolvedSubject = replyMeta.subject;
  }

  const raw = buildRfc2822MessageRaw({
    to: resolvedTo,
    cc: resolvedCc,
    bcc: sanitizeRecipientList(args.bcc),
    subject: resolvedSubject,
    body: String(args.body || ''),
    inReplyTo,
    references,
  });

  const created = await callGmailApiForUser<{
    id: string;
    message?: { id?: string; threadId?: string };
  }>(deps, userId, '/drafts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        raw,
        ...(threadId ? { threadId } : {}),
      },
    }),
  });

  return {
    draftId: created.id,
    messageId: created.message?.id || '',
    threadId: created.message?.threadId || threadId || '',
    to: resolvedTo,
    cc: resolvedCc,
    subject: resolvedSubject,
  };
}

export async function gmailUpdateDraft(
  deps: WorkspaceServerDeps,
  userId: string,
  args: {
    draftId: string;
    to?: string;
    cc?: string;
    bcc?: string;
    subject?: string;
    body?: string;
  }
) {
  const draftId = String(args.draftId || '').trim();
  if (!draftId) throw new Error('draftId is required.');

  const existing = await callGmailApiForUser<{ id: string; message: GmailRawMessage }>(
    deps,
    userId,
    `/drafts/${encodeURIComponent(draftId)}?format=full`
  );
  const hydrated = hydrateGmailMessage(existing.message);

  const mergedTo = args.to !== undefined ? sanitizeRecipientList(args.to) : hydrated.headers.To;
  const mergedCc = args.cc !== undefined ? sanitizeRecipientList(args.cc) : hydrated.headers.Cc;
  const mergedBcc = args.bcc !== undefined ? sanitizeRecipientList(args.bcc) : hydrated.headers.Bcc;
  const mergedSubject =
    args.subject !== undefined
      ? sanitizeHeaderSingleLine(args.subject)
      : hydrated.headers.Subject === '(No Subject)'
        ? ''
        : hydrated.headers.Subject;
  const mergedBody = args.body !== undefined ? String(args.body) : hydrated.bodyText;

  const raw = buildRfc2822MessageRaw({
    to: mergedTo,
    cc: mergedCc,
    bcc: mergedBcc,
    subject: mergedSubject,
    body: mergedBody,
    inReplyTo: hydrated.headers['In-Reply-To'],
    references: hydrated.headers.References,
  });

  const updated = await callGmailApiForUser<{
    id: string;
    message?: { id?: string; threadId?: string };
  }>(deps, userId, `/drafts/${encodeURIComponent(draftId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        raw,
        ...(hydrated.threadId ? { threadId: hydrated.threadId } : {}),
      },
    }),
  });

  return {
    draftId: updated.id,
    messageId: updated.message?.id || '',
    threadId: updated.message?.threadId || hydrated.threadId || '',
    to: mergedTo,
    cc: mergedCc,
    bcc: mergedBcc,
    subject: mergedSubject,
  };
}

export async function gmailDeleteDraft(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { draftId: string }
): Promise<{ toolResult: Record<string, unknown>; uiAction: GmailConfirmAction }> {
  const draftId = String(args.draftId || '').trim();
  if (!draftId) throw new Error('draftId is required.');

  let subject = '(Draft)';
  let to = '';
  let snippet = '';
  try {
    const existing = await callGmailApiForUser<{ id: string; message: GmailRawMessage }>(
      deps,
      userId,
      `/drafts/${encodeURIComponent(draftId)}?format=metadata`
    );
    const headers = existing.message?.payload?.headers;
    subject = getHeaderValue(headers, 'Subject') || '(No Subject)';
    to = getHeaderValue(headers, 'To');
    snippet = existing.message?.snippet || '';
  } catch {
    // Still surface confirmation if metadata fetch fails softly
  }

  const uiAction: GmailConfirmAction = {
    type: 'gmail_confirm_action',
    action: 'delete_draft',
    title: 'Delete Gmail Draft',
    summary: `Permanently delete draft "${subject}"${to ? ` to ${to}` : ''}?`,
    draftId,
    items: [{ id: draftId, subject, to, snippet }],
  };

  return {
    toolResult: {
      status: 'awaiting_user_confirmation',
      cardRenderedInChat: true,
      action: 'delete_draft',
      draftId,
      instruction:
        'A confirmation card for deleting this draft is now displayed to the user. Wait for them to confirm or cancel.',
    },
    uiAction,
  };
}

export async function gmailListLabels(deps: WorkspaceServerDeps, userId: string) {
  const data = await callGmailApiForUser<{
    labels?: Array<{
      id: string;
      name: string;
      type?: string;
      messagesTotal?: number;
      messagesUnread?: number;
      threadsTotal?: number;
      threadsUnread?: number;
    }>;
  }>(deps, userId, '/labels');

  return {
    labels: (data.labels || []).map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type || 'user',
      ...(l.messagesTotal !== undefined ? { messagesTotal: l.messagesTotal } : {}),
      ...(l.messagesUnread !== undefined ? { messagesUnread: l.messagesUnread } : {}),
      ...(l.threadsTotal !== undefined ? { threadsTotal: l.threadsTotal } : {}),
      ...(l.threadsUnread !== undefined ? { threadsUnread: l.threadsUnread } : {}),
    })),
  };
}

export async function gmailCreateLabel(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { name: string }
) {
  const name = sanitizeHeaderSingleLine(args.name);
  if (!name) throw new Error('Label name is required.');

  const { labels } = await gmailListLabels(deps, userId);
  const existing = labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    return { ...existing, alreadyExisted: true };
  }

  const created = await callGmailApiForUser<{ id: string; name: string; type?: string }>(
    deps,
    userId,
    '/labels',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        labelListVisibility: 'labelShow',
        messageListVisibility: 'show',
      }),
    }
  );

  return { id: created.id, name: created.name, type: created.type || 'user', alreadyExisted: false };
}

async function resolveLabelIdsInput(
  deps: WorkspaceServerDeps,
  userId: string,
  rawIds?: string[]
): Promise<string[]> {
  if (!Array.isArray(rawIds) || rawIds.length === 0) return [];
  const cleaned = rawIds.map((s) => String(s || '').trim()).filter(Boolean);
  const systemOrDirect = new Set([
    'INBOX',
    'UNREAD',
    'STARRED',
    'IMPORTANT',
    'SENT',
    'DRAFT',
    'SPAM',
    'TRASH',
    'CATEGORY_PERSONAL',
    'CATEGORY_SOCIAL',
    'CATEGORY_PROMOTIONS',
    'CATEGORY_UPDATES',
    'CATEGORY_FORUMS',
  ]);
  const needsLookup = cleaned.some((id) => !systemOrDirect.has(id) && !id.startsWith('Label_'));
  if (!needsLookup) return cleaned;

  const { labels } = await gmailListLabels(deps, userId);
  const byLowerName = new Map(labels.map((l) => [l.name.toLowerCase(), l.id]));
  const byId = new Set(labels.map((l) => l.id));

  return cleaned.map((token) => {
    if (byId.has(token)) return token;
    return byLowerName.get(token.toLowerCase()) || token;
  });
}

export async function gmailModifyThreadLabels(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { threadId: string; addLabelIds?: string[]; removeLabelIds?: string[] }
) {
  const threadId = String(args.threadId || '').trim();
  if (!threadId) throw new Error('threadId is required.');

  const [addLabelIds, removeLabelIds] = await Promise.all([
    resolveLabelIdsInput(deps, userId, args.addLabelIds),
    resolveLabelIdsInput(deps, userId, args.removeLabelIds),
  ]);

  const modified = await callGmailApiForUser<{ id: string; messages?: Array<{ labelIds?: string[] }> }>(
    deps,
    userId,
    `/threads/${encodeURIComponent(threadId)}/modify`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addLabelIds, removeLabelIds }),
    }
  );

  const labelSet = new Set<string>();
  for (const m of modified.messages || []) {
    for (const lid of m.labelIds || []) labelSet.add(lid);
  }

  return {
    threadId: modified.id || threadId,
    added: addLabelIds,
    removed: removeLabelIds,
    labelIds: Array.from(labelSet),
  };
}

export async function gmailBatchModifyThreads(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { threadIds: string[]; addLabelIds?: string[]; removeLabelIds?: string[] }
) {
  const threadIds = Array.isArray(args.threadIds)
    ? args.threadIds.map((id) => String(id || '').trim()).filter(Boolean).slice(0, 50)
    : [];
  if (threadIds.length === 0) throw new Error('At least one threadId is required.');

  const [addLabelIds, removeLabelIds] = await Promise.all([
    resolveLabelIdsInput(deps, userId, args.addLabelIds),
    resolveLabelIdsInput(deps, userId, args.removeLabelIds),
  ]);

  const results = await Promise.all(
    threadIds.map((threadId) =>
      callGmailApiForUser<{ id: string }>(
        deps,
        userId,
        `/threads/${encodeURIComponent(threadId)}/modify`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ addLabelIds, removeLabelIds }),
        }
      )
    )
  );

  return {
    modifiedCount: results.length,
    threadIds,
    added: addLabelIds,
    removed: removeLabelIds,
  };
}

export async function gmailSnoozeThreads(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { threadIds: string[] }
) {
  const threadIds = Array.isArray(args.threadIds)
    ? args.threadIds.map((id) => String(id || '').trim()).filter(Boolean).slice(0, 50)
    : [];
  if (threadIds.length === 0) throw new Error('At least one threadId is required to snooze.');

  const snoozedLabel = await gmailCreateLabel(deps, userId, { name: 'Snoozed' });
  const batchRes = await gmailBatchModifyThreads(deps, userId, {
    threadIds,
    addLabelIds: [snoozedLabel.id],
    removeLabelIds: ['INBOX'],
  });

  return {
    ...batchRes,
    snoozedLabelId: snoozedLabel.id,
    snoozedLabelName: snoozedLabel.name,
  };
}

async function hydrateThreadBriefSummaries(
  deps: WorkspaceServerDeps,
  userId: string,
  threadIds: string[]
): Promise<GmailConfirmItemSummary[]> {
  return Promise.all(
    threadIds.slice(0, 20).map(async (tid) => {
      try {
        const meta = await callGmailApiForUser<{ id: string; messages?: GmailRawMessage[] }>(
          deps,
          userId,
          `/threads/${encodeURIComponent(tid)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`
        );
        const msgs = meta.messages || [];
        const latest = msgs[msgs.length - 1] || msgs[0];
        return {
          id: tid,
          subject: getHeaderValue(latest?.payload?.headers, 'Subject') || '(No Subject)',
          sender: getHeaderValue(latest?.payload?.headers, 'From') || 'Unknown',
          date: getHeaderValue(latest?.payload?.headers, 'Date'),
          snippet: latest?.snippet || '',
        };
      } catch {
        return { id: tid };
      }
    })
  );
}

export async function gmailTrashThreads(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { threadIds: string[] }
): Promise<{ toolResult: Record<string, unknown>; uiAction: GmailConfirmAction }> {
  const threadIds = Array.isArray(args.threadIds)
    ? args.threadIds.map((id) => String(id || '').trim()).filter(Boolean).slice(0, 50)
    : [];
  if (threadIds.length === 0) throw new Error('At least one threadId is required.');

  const items = await hydrateThreadBriefSummaries(deps, userId, threadIds);
  const uiAction: GmailConfirmAction = {
    type: 'gmail_confirm_action',
    action: 'trash_threads',
    title: `Move ${threadIds.length} Thread${threadIds.length === 1 ? '' : 's'} to Trash`,
    summary: `Move ${threadIds.length} email thread${threadIds.length === 1 ? '' : 's'} to Gmail Trash?`,
    threadIds,
    items,
  };

  return {
    toolResult: {
      status: 'awaiting_user_confirmation',
      cardRenderedInChat: true,
      action: 'trash_threads',
      threadCount: threadIds.length,
      instruction:
        'A confirmation card to move these threads to Trash is now displayed to the user. Wait for user confirmation.',
    },
    uiAction,
  };
}

export async function gmailMarkSpam(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { threadIds: string[] }
): Promise<{ toolResult: Record<string, unknown>; uiAction: GmailConfirmAction }> {
  const threadIds = Array.isArray(args.threadIds)
    ? args.threadIds.map((id) => String(id || '').trim()).filter(Boolean).slice(0, 50)
    : [];
  if (threadIds.length === 0) throw new Error('At least one threadId is required.');

  const items = await hydrateThreadBriefSummaries(deps, userId, threadIds);
  const uiAction: GmailConfirmAction = {
    type: 'gmail_confirm_action',
    action: 'mark_spam',
    title: `Report ${threadIds.length} Thread${threadIds.length === 1 ? '' : 's'} as Spam`,
    summary: `Mark ${threadIds.length} thread${threadIds.length === 1 ? '' : 's'} as Spam and remove from Inbox?`,
    threadIds,
    items,
  };

  return {
    toolResult: {
      status: 'awaiting_user_confirmation',
      cardRenderedInChat: true,
      action: 'mark_spam',
      threadCount: threadIds.length,
      instruction:
        'A confirmation card to report these threads as Spam is now displayed to the user. Wait for user confirmation.',
    },
    uiAction,
  };
}

export async function gmailListSubscriptions(deps: WorkspaceServerDeps, userId: string) {
  const params = new URLSearchParams({
    maxResults: '40',
    q: 'unsubscribe OR category:promotions OR category:updates',
  });
  const listData = await callGmailApiForUser<{
    messages?: Array<{ id: string; threadId: string }>;
  }>(deps, userId, `/messages?${params.toString()}`);

  const rawMsgs = listData.messages || [];
  if (rawMsgs.length === 0) return { subscriptions: [] };

  const hydrated = await Promise.all(
    rawMsgs.slice(0, 35).map(async (m) => {
      try {
        return await callGmailApiForUser<GmailRawMessage>(
          deps,
          userId,
          `/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post`
        );
      } catch {
        return null;
      }
    })
  );

  const bySender = new Map<
    string,
    {
      senderName: string;
      senderEmail: string;
      latestSubject: string;
      latestDate: string;
      messageCount: number;
      supportsOneClickPost: boolean;
      unsubscribeUrl: string;
      unsubscribeMailto: string;
    }
  >();

  for (const msg of hydrated) {
    if (!msg) continue;
    const headers = msg.payload?.headers;
    const listUnsub = getHeaderValue(headers, 'List-Unsubscribe');
    if (!listUnsub) continue;

    const listUnsubPost = getHeaderValue(headers, 'List-Unsubscribe-Post');
    const parsedUnsub = parseListUnsubscribeHeader(listUnsub, listUnsubPost);
    if (!parsedUnsub.unsubscribeUrl && !parsedUnsub.unsubscribeMailto) continue;

    const fromRaw = getHeaderValue(headers, 'From');
    const senderEmail = extractEmailOnly(fromRaw);
    if (!senderEmail) continue;
    const senderName = fromRaw.replace(/<[^>]+>/, '').replace(/"/g, '').trim() || senderEmail;

    const existing = bySender.get(senderEmail);
    if (existing) {
      existing.messageCount += 1;
      if (!existing.supportsOneClickPost && parsedUnsub.supportsOneClickPost) {
        existing.supportsOneClickPost = true;
        existing.unsubscribeUrl = parsedUnsub.unsubscribeUrl;
      }
    } else {
      bySender.set(senderEmail, {
        senderName,
        senderEmail,
        latestSubject: getHeaderValue(headers, 'Subject') || '(No Subject)',
        latestDate: getHeaderValue(headers, 'Date'),
        messageCount: 1,
        supportsOneClickPost: parsedUnsub.supportsOneClickPost,
        unsubscribeUrl: parsedUnsub.unsubscribeUrl,
        unsubscribeMailto: parsedUnsub.unsubscribeMailto,
      });
    }
  }

  return {
    subscriptions: Array.from(bySender.values()),
  };
}

export async function gmailUnsubscribe(
  deps: WorkspaceServerDeps,
  userId: string,
  args: { senderEmail: string }
): Promise<{ toolResult: Record<string, unknown>; uiAction: GmailConfirmAction }> {
  const senderEmail = extractEmailOnly(args.senderEmail || '');
  if (!senderEmail) throw new Error('A valid senderEmail is required to unsubscribe.');

  const params = new URLSearchParams({
    maxResults: '10',
    q: `from:${senderEmail}`,
  });
  const listData = await callGmailApiForUser<{ messages?: Array<{ id: string }> }>(
    deps,
    userId,
    `/messages?${params.toString()}`
  );

  let foundInfo: {
    senderName: string;
    latestSubject: string;
    supportsOneClickPost: boolean;
    unsubscribeUrl: string;
    unsubscribeMailto: string;
  } | null = null;

  for (const m of listData.messages || []) {
    const msg = await callGmailApiForUser<GmailRawMessage>(
      deps,
      userId,
      `/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post`
    );
    const headers = msg.payload?.headers;
    const listUnsub = getHeaderValue(headers, 'List-Unsubscribe');
    if (!listUnsub) continue;
    const parsed = parseListUnsubscribeHeader(
      listUnsub,
      getHeaderValue(headers, 'List-Unsubscribe-Post')
    );
    if (parsed.unsubscribeUrl || parsed.unsubscribeMailto) {
      const fromRaw = getHeaderValue(headers, 'From');
      foundInfo = {
        senderName: fromRaw.replace(/<[^>]+>/, '').replace(/"/g, '').trim() || senderEmail,
        latestSubject: getHeaderValue(headers, 'Subject') || '(No Subject)',
        ...parsed,
      };
      break;
    }
  }

  if (!foundInfo) {
    throw new Error(`No List-Unsubscribe header found on recent emails from ${senderEmail}.`);
  }

  const uiAction: GmailConfirmAction = {
    type: 'gmail_confirm_action',
    action: 'unsubscribe',
    title: `Unsubscribe from ${foundInfo.senderName}`,
    summary: foundInfo.supportsOneClickPost
      ? `Send an RFC 8058 one-click unsubscribe POST request to ${foundInfo.senderName} (${senderEmail})?`
      : `This sender requires manual confirmation on their unsubscribe page (${foundInfo.senderName}).`,
    senderEmail,
    senderName: foundInfo.senderName,
    latestSubject: foundInfo.latestSubject,
    supportsOneClickPost: foundInfo.supportsOneClickPost,
    unsubscribeUrl: foundInfo.unsubscribeUrl,
    unsubscribeMailto: foundInfo.unsubscribeMailto,
  };

  return {
    toolResult: {
      status: 'awaiting_user_confirmation',
      cardRenderedInChat: true,
      action: 'unsubscribe',
      senderEmail,
      supportsOneClickPost: foundInfo.supportsOneClickPost,
      unsubscribeUrl: foundInfo.unsubscribeUrl || null,
      unsubscribeMailto: foundInfo.unsubscribeMailto || null,
      instruction: foundInfo.supportsOneClickPost
        ? 'An unsubscribe confirmation card with one-click POST support is now displayed to the user.'
        : 'An unsubscribe card with the verified web unsubscribe link is now displayed to the user for manual confirmation.',
    },
    uiAction,
  };
}

// ============================================================================
// Confirmed UI Card Execution (Called Only on Explicit User Click)
// ============================================================================

async function resolveAttachmentsForSend(
  deps: WorkspaceServerDeps,
  userId: string,
  attachments?: GmailAttachmentInput[]
): Promise<Array<{ filename: string; mimeType: string; contentBase64: string }>> {
  if (!Array.isArray(attachments) || attachments.length === 0) return [];
  const resolved: Array<{ filename: string; mimeType: string; contentBase64: string }> = [];

  for (const att of attachments.slice(0, 10)) {
    if (!att || !att.filename) continue;
    const mimeType = att.mimeType || 'application/octet-stream';
    if (att.contentBase64) {
      resolved.push({
        filename: att.filename,
        mimeType,
        contentBase64: att.contentBase64,
      });
    } else if (typeof att.contentText === 'string') {
      resolved.push({
        filename: att.filename,
        mimeType: att.mimeType || 'text/plain; charset="UTF-8"',
        contentBase64: Buffer.from(att.contentText, 'utf8').toString('base64'),
      });
    } else if (att.sourceMessageId && att.attachmentId) {
      const attResp = await callGmailApiForUser<{ data?: string }>(
        deps,
        userId,
        `/messages/${encodeURIComponent(att.sourceMessageId)}/attachments/${encodeURIComponent(att.attachmentId)}`
      );
      if (attResp.data) {
        const stdB64 = decodeBase64UrlToBuffer(attResp.data).toString('base64');
        resolved.push({
          filename: att.filename,
          mimeType,
          contentBase64: stdB64,
        });
      }
    }
  }
  return resolved;
}

export async function executeConfirmedGmailAction(
  deps: WorkspaceServerDeps,
  userId: string,
  payload: Record<string, unknown>
): Promise<{
  ok: boolean;
  message: string;
  data?: Record<string, unknown>;
}> {
  const action = String(payload.action || '').trim();

  switch (action) {
    case 'send_email': {
      const to = sanitizeRecipientList(payload.to);
      if (!to || !hasValidEmailInList(to)) {
        throw new Error('A valid recipient email address is required before sending.');
      }
      const cc = sanitizeRecipientList(payload.cc);
      const bcc = sanitizeRecipientList(payload.bcc);
      if (cc && !hasValidEmailInList(cc)) {
        throw new Error('One or more Cc email addresses are invalid.');
      }
      if (bcc && !hasValidEmailInList(bcc)) {
        throw new Error('One or more Bcc email addresses are invalid.');
      }

      const attachments = await resolveAttachmentsForSend(
        deps,
        userId,
        Array.isArray(payload.attachments) ? (payload.attachments as GmailAttachmentInput[]) : undefined
      );

      const raw = buildRfc2822MessageRaw({
        to,
        cc,
        bcc,
        subject: String(payload.subject || ''),
        body: String(payload.body || ''),
        inReplyTo: typeof payload.inReplyTo === 'string' ? payload.inReplyTo : undefined,
        references: typeof payload.references === 'string' ? payload.references : undefined,
        isHtml: Boolean(payload.isHtml),
        attachments,
      });

      const threadId = typeof payload.threadId === 'string' ? payload.threadId.trim() : '';
      const sent = await callGmailApiForUser<{ id: string; threadId?: string }>(
        deps,
        userId,
        '/messages/send',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            raw,
            ...(threadId ? { threadId } : {}),
          }),
        }
      );

      return {
        ok: true,
        message: `Email sent to ${to} (Message ID: ${sent.id})`,
        data: { messageId: sent.id, threadId: sent.threadId || threadId },
      };
    }

    case 'save_draft': {
      const to = sanitizeRecipientList(payload.to);
      const cc = sanitizeRecipientList(payload.cc);
      const bcc = sanitizeRecipientList(payload.bcc);
      const attachments = await resolveAttachmentsForSend(
        deps,
        userId,
        Array.isArray(payload.attachments) ? (payload.attachments as GmailAttachmentInput[]) : undefined
      );
      const raw = buildRfc2822MessageRaw({
        to,
        cc,
        bcc,
        subject: String(payload.subject || ''),
        body: String(payload.body || ''),
        inReplyTo: typeof payload.inReplyTo === 'string' ? payload.inReplyTo : undefined,
        references: typeof payload.references === 'string' ? payload.references : undefined,
        isHtml: Boolean(payload.isHtml),
        attachments,
      });
      const threadId = typeof payload.threadId === 'string' ? payload.threadId.trim() : '';
      const draftId = typeof payload.draftId === 'string' ? payload.draftId.trim() : '';

      const saved = await callGmailApiForUser<{ id: string; message?: { id?: string } }>(
        deps,
        userId,
        draftId ? `/drafts/${encodeURIComponent(draftId)}` : '/drafts',
        {
          method: draftId ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: {
              raw,
              ...(threadId ? { threadId } : {}),
            },
          }),
        }
      );

      return {
        ok: true,
        message: `Saved Gmail Draft (ID: ${saved.id})`,
        data: { draftId: saved.id, messageId: saved.message?.id || '' },
      };
    }

    case 'delete_draft': {
      const draftId = String(payload.draftId || '').trim();
      if (!draftId) throw new Error('draftId is required.');
      await callGmailApiForUser(deps, userId, `/drafts/${encodeURIComponent(draftId)}`, {
        method: 'DELETE',
      });
      return {
        ok: true,
        message: `Deleted Gmail Draft (${draftId})`,
        data: { draftId },
      };
    }

    case 'trash_threads': {
      const threadIds = Array.isArray(payload.threadIds)
        ? payload.threadIds.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      if (threadIds.length === 0) throw new Error('At least one threadId is required.');
      await Promise.all(
        threadIds.map((tid) =>
          callGmailApiForUser(deps, userId, `/threads/${encodeURIComponent(tid)}/trash`, {
            method: 'POST',
          })
        )
      );
      return {
        ok: true,
        message: `Moved ${threadIds.length} thread${threadIds.length === 1 ? '' : 's'} to Trash`,
        data: { threadIds },
      };
    }

    case 'mark_spam': {
      const threadIds = Array.isArray(payload.threadIds)
        ? payload.threadIds.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      if (threadIds.length === 0) throw new Error('At least one threadId is required.');
      await Promise.all(
        threadIds.map((tid) =>
          callGmailApiForUser(deps, userId, `/threads/${encodeURIComponent(tid)}/modify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ addLabelIds: ['SPAM'], removeLabelIds: ['INBOX'] }),
          })
        )
      );
      return {
        ok: true,
        message: `Marked ${threadIds.length} thread${threadIds.length === 1 ? '' : 's'} as Spam`,
        data: { threadIds },
      };
    }

    case 'unsubscribe': {
      const rawUrl = String(payload.unsubscribeUrl || '').trim();
      const supportsOneClick = Boolean(payload.supportsOneClickPost);
      if (!rawUrl) {
        throw new Error('No HTTPS unsubscribe URL available for this sender.');
      }
      const validated = validateExternalHttpUrl(rawUrl);
      if (!supportsOneClick) {
        return {
          ok: true,
          message: `Open the unsubscribe page to confirm manually: ${validated.toString()}`,
          data: { method: 'manual_url', unsubscribeUrl: validated.toString() },
        };
      }
      const resp = await fetchWithSsrfProtection(validated.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'SoulEngine-Workspace/1.0',
        },
        body: 'List-Unsubscribe=One-Click',
        signal: AbortSignal.timeout(10_000),
      });
      if (!resp.ok) {
        return {
          ok: false,
          message: `One-click unsubscribe returned HTTP ${resp.status}. You can open the unsubscribe link manually: ${validated.toString()}`,
          data: { status: resp.status, unsubscribeUrl: validated.toString() },
        };
      }
      return {
        ok: true,
        message: `Successfully sent one-click unsubscribe request for ${String(payload.senderEmail || 'sender')}`,
        data: { method: 'one_click_post', status: resp.status },
      };
    }

    default:
      throw new Error(`Unsupported Gmail action "${action}".`);
  }
}
