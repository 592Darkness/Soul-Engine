import crypto from 'crypto';
import type express from 'express';

// Explicit multimodal image & audio MIME allowlists
export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/webp',
  'image/jpeg',
  'image/png',
  'image/gif',
]);

export const ALLOWED_DOCUMENT_MIME_TYPES = new Set([
  'application/pdf',
]);

export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/wav',
  'audio/x-wav',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/ogg',
  'audio/aac',
  'audio/flac',
]);

export const MAX_STANDARD_JSON_BYTES = 1024 * 1024; // 1 MB
export const MAX_MULTIMODAL_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB decoded per image
export const MAX_DOCUMENT_ATTACHMENT_BYTES = 8 * 1024 * 1024; // 8 MB decoded per PDF
export const MAX_MULTIMODAL_TOTAL_IMAGE_BYTES = 16 * 1024 * 1024; // 16 MB decoded total per turn (images + PDFs)
export const MAX_MULTIMODAL_IMAGES_PER_REQUEST = 6;
export const MAX_TEXT_ATTACHMENT_CHARS = 24_000;
export const MAX_AUDIO_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB decoded audio

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const ephemeralOAuthSigningSecret = crypto.randomBytes(32).toString('hex');

const DEV_LOCAL_ORIGINS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

export function normalizeOrigin(rawOrigin: string): string | null {
  const trimmed = String(rawOrigin || '').trim();
  if (!trimmed || trimmed === 'null' || /\s/.test(trimmed)) return null;
  try {
    const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return `${parsed.protocol}//${parsed.host}`.toLowerCase();
  } catch {
    return null;
  }
}

export function parseAllowedOrigins(env: Record<string, string | undefined> = process.env): Set<string> {
  const origins = new Set<string>(DEV_LOCAL_ORIGINS);

  const envList = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => normalizeOrigin(entry))
    .filter((entry): entry is string => Boolean(entry));
  for (const origin of envList) {
    origins.add(origin);
  }

  const singleCandidates = [
    env.APP_URL,
    env.PUBLIC_URL,
    env.SITE_URL,
    env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : undefined,
    env.RAILWAY_STATIC_URL,
  ];
  for (const candidate of singleCandidates) {
    if (!candidate) continue;
    const normalized = normalizeOrigin(candidate);
    if (normalized) {
      origins.add(normalized);
    }
  }

  return origins;
}

function normalizeHostHeader(hostHeader?: string | string[]): string {
  const raw = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  return String(raw || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
}

export function isOriginAllowed(
  rawOrigin: string | undefined,
  hostHeader: string | string[] | undefined,
  allowedOrigins: Set<string>,
  options?: { allowMissingOrigin?: boolean }
): boolean {
  const allowMissing = options?.allowMissingOrigin !== false;
  if (!rawOrigin) {
    return allowMissing;
  }
  const normalized = normalizeOrigin(rawOrigin);
  if (!normalized) {
    return false;
  }
  if (allowedOrigins.has(normalized)) {
    return true;
  }
  const normalizedHost = normalizeHostHeader(hostHeader);
  if (normalizedHost) {
    try {
      const originHost = new URL(normalized).host.toLowerCase();
      if (originHost === normalizedHost) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export function createCorsMiddleware(allowedOrigins: Set<string>) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const isApiRoute = req.path.startsWith('/api');

    res.setHeader('Vary', 'Origin');

    if (rawOrigin) {
      const allowed = isOriginAllowed(rawOrigin, req.headers.host, allowedOrigins, {
        allowMissingOrigin: true,
      });
      if (!allowed) {
        if (isApiRoute || req.method === 'OPTIONS') {
          res.status(403).json({ error: 'Cross-origin request blocked by CORS policy.' });
          return;
        }
      } else {
        res.setHeader('Access-Control-Allow-Origin', rawOrigin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type, X-Requested-With'
        );
        res.setHeader('Access-Control-Max-Age', '600');
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}

function extractSafeSupabaseConnectOrigins(
  env: Record<string, string | undefined> = process.env
): string[] {
  const out = new Set<string>(['https://*.supabase.co', 'wss://*.supabase.co']);
  const candidates = [
    env.SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.VITE_SUPABASE_URL,
  ];
  for (const candidate of candidates) {
    const normalized = normalizeOrigin(candidate || '');
    if (!normalized) continue;
    out.add(normalized);
    if (normalized.startsWith('https://')) {
      out.add(`wss://${normalized.slice('https://'.length)}`);
    } else if (normalized.startsWith('http://')) {
      out.add(`ws://${normalized.slice('http://'.length)}`);
    }
  }
  return Array.from(out);
}

export function buildContentSecurityPolicy(options?: {
  hostHeader?: string | string[];
  env?: Record<string, string | undefined>;
}): string {
  const env = options?.env || process.env;
  const supabaseOrigins = extractSafeSupabaseConnectOrigins(env);
  const host = normalizeHostHeader(options?.hostHeader);

  const wsSelfOrigins = new Set<string>([
    'ws://localhost:*',
    'wss://localhost:*',
    'ws://127.0.0.1:*',
    'wss://127.0.0.1:*',
  ]);
  if (host && /^[a-z0-9.-]+(?::\d+)?$/i.test(host)) {
    wsSelfOrigins.add(`wss://${host}`);
    if (host.startsWith('localhost') || host.startsWith('127.0.0.1')) {
      wsSelfOrigins.add(`ws://${host}`);
    }
  }

  const frameAncestors = env.CSP_HEADER_VALUE
    ? env.CSP_HEADER_VALUE.trim().replace(/;$/, '')
    : "frame-ancestors 'none'";

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    frameAncestors,
    "script-src 'self' 'unsafe-inline' https://accounts.google.com https://apis.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https://*.supabase.co https://*.googleusercontent.com https:",
    `media-src 'self' blob: data: ${supabaseOrigins.filter((o) => o.startsWith('http')).join(' ')}`,
    "worker-src 'self' blob:",
    "child-src 'self' blob:",
    "frame-src 'self' https://accounts.google.com",
    "form-action 'self' https://accounts.google.com",
    `connect-src 'self' ${supabaseOrigins.join(' ')} ${Array.from(wsSelfOrigins).join(' ')} https://accounts.google.com https://oauth2.googleapis.com https://*.googleapis.com https://fonts.googleapis.com https://fonts.gstatic.com https://api.github.com`,
  ];

  return directives.join('; ');
}

export function createSecurityHeadersMiddleware(
  env: Record<string, string | undefined> = process.env
) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (!env.CSP_HEADER_VALUE) {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=()');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader(
      'Content-Security-Policy',
      buildContentSecurityPolicy({
        hostHeader: req.headers['x-forwarded-host'] || req.headers.host,
        env,
      })
    );
    next();
  };
}

export interface RateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private opsSinceSweep = 0;

  check(
    key: string,
    maxRequests: number,
    windowMs: number,
    nowMs = Date.now()
  ): RateLimitCheckResult {
    const windowStart = nowMs - windowMs;
    const existing = this.buckets.get(key) || [];
    const active = existing.filter((ts) => ts > windowStart);

    this.opsSinceSweep += 1;
    if (this.opsSinceSweep >= 200) {
      this.opsSinceSweep = 0;
      this.sweep(windowMs, nowMs);
    }

    if (active.length >= maxRequests) {
      this.buckets.set(key, active);
      const oldestInWindow = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1000, oldestInWindow + windowMs - nowMs);
      return {
        allowed: false,
        limit: maxRequests,
        remaining: 0,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
      };
    }

    active.push(nowMs);
    this.buckets.set(key, active);

    return {
      allowed: true,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - active.length),
      retryAfterSec: 0,
    };
  }

  private sweep(windowMs: number, nowMs: number) {
    const cutoff = nowMs - Math.max(windowMs, 120_000);
    for (const [k, timestamps] of this.buckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        this.buckets.delete(k);
      } else {
        this.buckets.set(k, fresh);
      }
    }
  }

  reset() {
    this.buckets.clear();
  }
}

export function extractClientIp(req: express.Request): string {
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[0] : xff;
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createRateLimitMiddleware(options: {
  limiter: SlidingWindowRateLimiter;
  bucketName: string;
  maxRequests: number;
  windowMs?: number;
  now?: () => number;
}) {
  const windowMs = options.windowMs ?? 60_000;
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const verifiedUserId =
      typeof res.locals.verifiedUserId === 'string' && res.locals.verifiedUserId
        ? res.locals.verifiedUserId
        : '';
    const principalKey = verifiedUserId
      ? `user:${verifiedUserId}`
      : `ip:${extractClientIp(req)}`;
    const bucketKey = `${options.bucketName}:${principalKey}`;
    const result = options.limiter.check(
      bucketKey,
      options.maxRequests,
      windowMs,
      options.now ? options.now() : Date.now()
    );

    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait briefly before sending more requests.',
      });
      return;
    }

    next();
  };
}

export function estimateBase64DecodedBytes(base64Data: string): number {
  const clean = String(base64Data || '').replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export function normalizeBase64Payload(raw: string): string {
  const trimmed = String(raw || '').trim();
  const dataUrlPrefix = trimmed.match(/^data:[^;]+;base64,(.+)$/i);
  return (dataUrlPrefix ? dataUrlPrefix[1] : trimmed).replace(/\s+/g, '');
}

/**
 * Normalizes content-type headers, magic bytes, and URL extensions to valid Gemini image MIME types.
 * Specifically transforms application/octet-stream and missing headers to image/webp, image/png, or image/jpeg.
 */
export function inferImageMimeType(
  buf: Buffer,
  headerMime?: string | null,
  pathname?: string
): string {
  const cleanHeader = (headerMime || '').split(';')[0].trim().toLowerCase();
  if (
    cleanHeader &&
    cleanHeader !== 'application/octet-stream' &&
    cleanHeader !== 'binary/octet-stream' &&
    (cleanHeader === 'image/webp' ||
      cleanHeader === 'image/jpeg' ||
      cleanHeader === 'image/png' ||
      cleanHeader === 'image/gif')
  ) {
    return cleanHeader;
  }

  // 1. Magic bytes detection
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF: GIF87a or GIF89a
  if (buf.length >= 6 && buf.subarray(0, 3).toString('ascii') === 'GIF') {
    return 'image/gif';
  }

  // 2. URL extension inference
  const pathLower = (pathname || '').toLowerCase();
  if (pathLower.endsWith('.webp')) {
    return 'image/webp';
  }
  if (pathLower.endsWith('.jpg') || pathLower.endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  if (pathLower.endsWith('.png')) {
    return 'image/png';
  }
  if (pathLower.endsWith('.gif')) {
    return 'image/gif';
  }

  return 'image/webp';
}

export function validateImageAttachmentMimeAndSize(
  rawMimeType: unknown,
  rawBase64Data: unknown
): { valid: true; decodedBytes: number } | { valid: false; error: string } {
  const mime = String(rawMimeType || '').trim().toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mime)) {
    return {
      valid: false,
      error: `Unsupported image MIME type "${mime || 'unknown'}". Allowed formats: image/webp, image/jpeg, image/png, image/gif.`,
    };
  }
  if (typeof rawBase64Data !== 'string' || !rawBase64Data.trim()) {
    return { valid: false, error: 'Image attachment data must be a non-empty base64 string.' };
  }
  const cleanB64 = normalizeBase64Payload(rawBase64Data);
  if (!/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    return { valid: false, error: 'Image attachment contains invalid base64 characters.' };
  }
  const decodedBytes = estimateBase64DecodedBytes(cleanB64);
  if (decodedBytes <= 0 || decodedBytes > MAX_MULTIMODAL_IMAGE_BYTES) {
    return {
      valid: false,
      error: `Image attachment exceeds maximum allowed size (${Math.round(MAX_MULTIMODAL_IMAGE_BYTES / (1024 * 1024))} MB).`,
    };
  }
  return { valid: true, decodedBytes };
}

export function validateInlineAttachmentMimeAndSize(
  rawMimeType: unknown,
  rawBase64Data: unknown
): { valid: true; decodedBytes: number } | { valid: false; error: string } {
  const mime = String(rawMimeType || '').trim().toLowerCase();
  if (ALLOWED_IMAGE_MIME_TYPES.has(mime)) {
    return validateImageAttachmentMimeAndSize(mime, rawBase64Data);
  }
  if (!ALLOWED_DOCUMENT_MIME_TYPES.has(mime)) {
    return {
      valid: false,
      error: `Unsupported attachment MIME type "${mime || 'unknown'}". Allowed formats: PNG, JPEG, WebP, GIF, and PDF.`,
    };
  }
  if (typeof rawBase64Data !== 'string' || !rawBase64Data.trim()) {
    return { valid: false, error: 'PDF attachment data must be a non-empty base64 string.' };
  }
  const cleanB64 = normalizeBase64Payload(rawBase64Data);
  if (!/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    return { valid: false, error: 'PDF attachment contains invalid base64 characters.' };
  }
  const decodedBytes = estimateBase64DecodedBytes(cleanB64);
  if (decodedBytes <= 0 || decodedBytes > MAX_DOCUMENT_ATTACHMENT_BYTES) {
    return {
      valid: false,
      error: `PDF attachment exceeds maximum allowed size (${Math.round(MAX_DOCUMENT_ATTACHMENT_BYTES / (1024 * 1024))} MB).`,
    };
  }
  return { valid: true, decodedBytes };
}

export type NormalizedChatAttachmentPayload =
  | {
      kind: 'inline';
      name: string;
      mimeType: string;
      data: string;
      decodedBytes: number;
    }
  | {
      kind: 'text';
      name: string;
      mimeType: string;
      textContent: string;
    };

export function validateChatAttachments(
  rawAttachments: unknown
):
  | { valid: true; attachments: NormalizedChatAttachmentPayload[] }
  | { valid: false; error: string } {
  if (rawAttachments === undefined || rawAttachments === null) {
    return { valid: true, attachments: [] };
  }
  if (!Array.isArray(rawAttachments)) {
    return { valid: false, error: 'attachments must be an array.' };
  }
  if (rawAttachments.length > MAX_MULTIMODAL_IMAGES_PER_REQUEST) {
    return {
      valid: false,
      error: `Too many attachments in a single request (max ${MAX_MULTIMODAL_IMAGES_PER_REQUEST}).`,
    };
  }

  const normalized: NormalizedChatAttachmentPayload[] = [];
  let totalBinaryBytes = 0;

  for (const item of rawAttachments) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { valid: false, error: 'Each attachment must be a valid object.' };
    }
    const rec = item as Record<string, unknown>;
    const name = String(rec.name || 'attachment').trim().slice(0, 180) || 'attachment';
    const mimeType = String(rec.mimeType || '').trim().toLowerCase() || 'text/plain';

    if (typeof rec.textContent === 'string') {
      const textContent = rec.textContent.slice(0, MAX_TEXT_ATTACHMENT_CHARS);
      if (textContent.trim().length > 0) {
        normalized.push({
          kind: 'text',
          name,
          mimeType,
          textContent,
        });
      }
      continue;
    }

    if (typeof rec.dataBase64 === 'string' && rec.dataBase64.trim()) {
      const check = validateInlineAttachmentMimeAndSize(mimeType, rec.dataBase64);
      if (!check.valid) {
        return { valid: false, error: check.error };
      }
      totalBinaryBytes += check.decodedBytes;
      if (totalBinaryBytes > MAX_MULTIMODAL_TOTAL_IMAGE_BYTES) {
        return {
          valid: false,
          error: `Total binary attachments exceed ${Math.round(MAX_MULTIMODAL_TOTAL_IMAGE_BYTES / (1024 * 1024))} MB.`,
        };
      }
      normalized.push({
        kind: 'inline',
        name,
        mimeType,
        data: normalizeBase64Payload(rec.dataBase64),
        decodedBytes: check.decodedBytes,
      });
    }
  }

  return { valid: true, attachments: normalized };
}

export interface NormalizedChatPartText {
  text: string;
}

export interface NormalizedChatPartInlineData {
  inlineData: {
    mimeType: string;
    data: string;
  };
}

export type NormalizedChatPart = NormalizedChatPartText | NormalizedChatPartInlineData;

export interface NormalizedChatTurn {
  role: 'user' | 'model';
  parts: NormalizedChatPart[];
}

export interface ChatPayloadDebugShape {
  bodyType: string;
  hasContents: boolean;
  hasHistory: boolean;
  hasMessage: boolean;
  turnCount: number;
  turns: Array<{
    index: number;
    role: string;
    rawPartsType: string;
    rawPartsLength: number;
    partShapes: Array<Record<string, string>>;
  }>;
}

export type ChatRequestValidationResult =
  | {
      valid: true;
      normalizedContents: NormalizedChatTurn[];
    }
  | {
      valid: false;
      error: string;
      debugShape: ChatPayloadDebugShape;
    };

function describeValueType(val: unknown): string {
  if (val === null) return 'null';
  if (Array.isArray(val)) return 'array';
  return typeof val;
}

function describePartShape(part: unknown): Record<string, string> {
  if (!part || typeof part !== 'object' || Array.isArray(part)) {
    return { _valueType: describeValueType(part) };
  }
  const shape: Record<string, string> = {};
  for (const [key, val] of Object.entries(part as Record<string, unknown>)) {
    if (key === 'inlineData' || key === 'inline_data') {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const inlineObj = val as Record<string, unknown>;
        shape[key] = `object(${Object.keys(inlineObj).join(',')})`;
      } else {
        shape[key] = describeValueType(val);
      }
    } else {
      shape[key] = describeValueType(val);
    }
  }
  return shape;
}

function buildChatPayloadDebugShape(body: unknown, rawTurns?: unknown[]): ChatPayloadDebugShape {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      bodyType: describeValueType(body),
      hasContents: false,
      hasHistory: false,
      hasMessage: false,
      turnCount: 0,
      turns: [],
    };
  }
  const record = body as Record<string, unknown>;
  const turnsSource = Array.isArray(rawTurns)
    ? rawTurns
    : Array.isArray(record.contents)
      ? record.contents
      : [];

  return {
    bodyType: 'object',
    hasContents: record.contents !== undefined,
    hasHistory: record.history !== undefined,
    hasMessage: record.message !== undefined,
    turnCount: turnsSource.length,
    turns: turnsSource.slice(0, 20).map((turn, index) => {
      if (!turn || typeof turn !== 'object' || Array.isArray(turn)) {
        return {
          index,
          role: describeValueType(turn),
          rawPartsType: 'none',
          rawPartsLength: 0,
          partShapes: [],
        };
      }
      const turnRec = turn as Record<string, unknown>;
      const rawParts = turnRec.parts;
      const partsArr = Array.isArray(rawParts)
        ? rawParts
        : rawParts !== undefined && rawParts !== null
          ? [rawParts]
          : [];
      return {
        index,
        role: typeof turnRec.role === 'string' ? turnRec.role : describeValueType(turnRec.role),
        rawPartsType: describeValueType(rawParts),
        rawPartsLength: Array.isArray(rawParts) ? rawParts.length : partsArr.length,
        partShapes: partsArr.slice(0, 16).map(describePartShape),
      };
    }),
  };
}

function collectTurnPartKeys(turn: unknown): string[] {
  if (!turn || typeof turn !== 'object' || Array.isArray(turn)) return [];
  const turnRec = turn as Record<string, unknown>;
  const rawSource =
    turnRec.parts !== undefined && turnRec.parts !== null
      ? turnRec.parts
      : turnRec.content !== undefined && turnRec.content !== null
        ? turnRec.content
        : turnRec.text;
  const partsArr = Array.isArray(rawSource)
    ? rawSource
    : rawSource !== undefined && rawSource !== null
      ? [rawSource]
      : [];
  const keys = new Set<string>();
  for (const part of partsArr.slice(0, 16)) {
    if (part && typeof part === 'object' && !Array.isArray(part)) {
      for (const k of Object.keys(part as Record<string, unknown>)) {
        keys.add(k);
      }
    } else if (part !== undefined) {
      keys.add(`_${describeValueType(part)}`);
    }
  }
  return Array.from(keys);
}

function formatTurnDiagnostic(params: {
  totalTurns: number;
  lastRole: string;
  partKeys: string[];
}): string {
  const keysLabel = params.partKeys.length > 0 ? params.partKeys.join(',') : 'none';
  return `(totalTurns=${params.totalTurns}, lastRole=${params.lastRole || 'none'}, partKeys=${keysLabel})`;
}

function extractRawConversationTurns(
  record: Record<string, unknown>
): { ok: true; rawTurns: unknown[] } | { ok: false; error: string } {
  const hasNonEmptyContents =
    record.contents !== undefined &&
    record.contents !== null &&
    !(
      Array.isArray(record.contents) &&
      record.contents.length === 0 &&
      (record.messages !== undefined ||
        record.history !== undefined ||
        record.message !== undefined)
    );

  if (hasNonEmptyContents) {
    if (typeof record.contents === 'string') {
      return {
        ok: true,
        rawTurns: [{ role: 'user', parts: [{ text: record.contents }] }],
      };
    }
    if (Array.isArray(record.contents)) {
      return { ok: true, rawTurns: record.contents };
    }
    if (typeof record.contents === 'object') {
      return { ok: true, rawTurns: [record.contents] };
    }
    return {
      ok: false,
      error: `Invalid conversation turn parts: unsupported contents type ${describeValueType(record.contents)} (totalTurns=0, lastRole=none, partKeys=none)`,
    };
  }

  if (record.messages !== undefined && record.messages !== null) {
    const turns: unknown[] = [];
    if (typeof record.messages === 'string') {
      turns.push({ role: 'user', parts: [{ text: record.messages }] });
    } else if (Array.isArray(record.messages)) {
      turns.push(...record.messages);
    } else if (typeof record.messages === 'object') {
      turns.push(record.messages);
    } else {
      return {
        ok: false,
        error: `Invalid conversation turn parts: unsupported messages type ${describeValueType(record.messages)} (totalTurns=0, lastRole=none, partKeys=none)`,
      };
    }
    if (record.message !== undefined && record.message !== null) {
      turns.push(
        typeof record.message === 'string'
          ? { role: 'user', parts: [{ text: record.message }] }
          : record.message
      );
    }
    return { ok: true, rawTurns: turns };
  }

  if (record.history !== undefined || record.message !== undefined) {
    const turns: unknown[] = [];
    if (record.history !== undefined && record.history !== null) {
      if (!Array.isArray(record.history)) {
        return {
          ok: false,
          error: `Invalid conversation turn parts: history must be an array (totalTurns=0, lastRole=none, partKeys=none)`,
        };
      }
      turns.push(...record.history);
    }
    if (record.message !== undefined && record.message !== null) {
      if (typeof record.message === 'string') {
        turns.push({ role: 'user', parts: [{ text: record.message }] });
      } else if (Array.isArray(record.message)) {
        turns.push({ role: 'user', parts: record.message });
      } else if (typeof record.message === 'object') {
        const msgRec = record.message as Record<string, unknown>;
        if ('parts' in msgRec || 'content' in msgRec || 'role' in msgRec || 'text' in msgRec) {
          turns.push({
            role: msgRec.role ?? 'user',
            ...(msgRec.parts !== undefined ? { parts: msgRec.parts } : {}),
            ...(msgRec.content !== undefined ? { content: msgRec.content } : {}),
            ...(msgRec.text !== undefined ? { text: msgRec.text } : {}),
          });
        } else {
          turns.push({ role: 'user', parts: [msgRec] });
        }
      } else {
        return {
          ok: false,
          error: `Invalid conversation turn parts: unsupported message type ${describeValueType(record.message)} (totalTurns=${turns.length}, lastRole=user, partKeys=none)`,
        };
      }
    }
    return { ok: true, rawTurns: turns };
  }

  return {
    ok: false,
    error:
      'Invalid conversation turn parts: missing contents, messages, or history (totalTurns=0, lastRole=none, partKeys=none)',
  };
}

function normalizeTurnRole(
  rawRole: unknown
): { action: 'keep'; role: 'user' | 'model' } | { action: 'drop' } | { action: 'invalid'; label: string } {
  if (rawRole === undefined || rawRole === null) {
    return { action: 'invalid', label: describeValueType(rawRole) };
  }
  if (typeof rawRole !== 'string') {
    return { action: 'invalid', label: describeValueType(rawRole) };
  }
  const lowered = rawRole.trim().toLowerCase();
  if (lowered === 'system' || lowered === 'developer') {
    return { action: 'drop' };
  }
  if (lowered === 'user' || lowered === 'human') {
    return { action: 'keep', role: 'user' };
  }
  if (lowered === 'model' || lowered === 'assistant' || lowered === 'soul') {
    return { action: 'keep', role: 'model' };
  }
  return { action: 'invalid', label: lowered || 'empty' };
}

export function validateChatRequestPayload(body: unknown): ChatRequestValidationResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      valid: false,
      error: `Request body must be a JSON object (bodyType=${describeValueType(body)}).`,
      debugShape: buildChatPayloadDebugShape(body),
    };
  }

  const record = body as Record<string, unknown>;

  if (
    record.systemInstruction !== undefined &&
    record.systemInstruction !== null &&
    (typeof record.systemInstruction !== 'string' || record.systemInstruction.length > 60000)
  ) {
    return {
      valid: false,
      error: 'Invalid systemInstruction field.',
      debugShape: buildChatPayloadDebugShape(body),
    };
  }

  if (record.soulId !== undefined && record.soulId !== null && typeof record.soulId !== 'string') {
    return {
      valid: false,
      error: 'Invalid soulId parameter.',
      debugShape: buildChatPayloadDebugShape(body),
    };
  }

  const extracted = extractRawConversationTurns(record);
  if (!extracted.ok) {
    return {
      valid: false,
      error: extracted.error,
      debugShape: buildChatPayloadDebugShape(body),
    };
  }

  const rawTurns = extracted.rawTurns;
  const debugShape = buildChatPayloadDebugShape(body, rawTurns);
  const lastRawTurn = rawTurns[rawTurns.length - 1];
  const lastRawRole =
    lastRawTurn && typeof lastRawTurn === 'object' && !Array.isArray(lastRawTurn)
      ? String((lastRawTurn as Record<string, unknown>).role ?? 'none')
      : describeValueType(lastRawTurn);
  const lastRawPartKeys = collectTurnPartKeys(lastRawTurn);

  if (rawTurns.length === 0) {
    return {
      valid: false,
      error: `Invalid conversation turn parts: empty turn list ${formatTurnDiagnostic({
        totalTurns: 0,
        lastRole: 'none',
        partKeys: [],
      })}`,
      debugShape,
    };
  }
  if (rawTurns.length > 120) {
    return {
      valid: false,
      error: 'Conversation history exceeds maximum supported turn count.',
      debugShape,
    };
  }

  let imageCount = 0;
  let totalImageBytes = 0;
  const preMergedTurns: NormalizedChatTurn[] = [];
  let explicitFinalEmptyUser = false;

  for (let turnIdx = 0; turnIdx < rawTurns.length; turnIdx += 1) {
    const turn = rawTurns[turnIdx];
    const isFinalRawTurn = turnIdx === rawTurns.length - 1;

    if (typeof turn === 'string') {
      const cleanText = turn
        .replace(/\[VOICE_NOTE[^\]]*\]/gi, '')
        .replace(/\[?\[SEND_PHOTO(?:\s*:[^\]]*)?\]?\]/gi, '')
        .trim();
      if (cleanText.length > 0) {
        preMergedTurns.push({ role: 'user', parts: [{ text: cleanText }] });
      } else if (isFinalRawTurn) {
        explicitFinalEmptyUser = true;
      }
      continue;
    }

    if (!turn || typeof turn !== 'object' || Array.isArray(turn)) {
      return {
        valid: false,
        error: `Invalid conversation turn parts: turn ${turnIdx} is ${describeValueType(turn)} ${formatTurnDiagnostic({
          totalTurns: rawTurns.length,
          lastRole: lastRawRole,
          partKeys: lastRawPartKeys,
        })}`,
        debugShape,
      };
    }

    const turnRec = turn as Record<string, unknown>;
    const roleResult = normalizeTurnRole(turnRec.role);
    if (roleResult.action === 'drop') {
      continue;
    }
    if (roleResult.action === 'invalid') {
      return {
        valid: false,
        error: `Invalid conversation turn role: unsupported role "${roleResult.label}" at turn ${turnIdx} ${formatTurnDiagnostic({
          totalTurns: rawTurns.length,
          lastRole: lastRawRole,
          partKeys: collectTurnPartKeys(turnRec),
        })}`,
        debugShape,
      };
    }

    const normalizedRole = roleResult.role;
    const turnPartKeys = collectTurnPartKeys(turnRec);
    const rawSource =
      turnRec.parts !== undefined && turnRec.parts !== null
        ? turnRec.parts
        : turnRec.content !== undefined && turnRec.content !== null
          ? turnRec.content
          : turnRec.text !== undefined && turnRec.text !== null
            ? turnRec.text
            : undefined;

    let rawParts: unknown[];
    if (rawSource === undefined) {
      rawParts = [];
    } else if (typeof rawSource === 'string') {
      rawParts = [{ text: rawSource }];
    } else if (Array.isArray(rawSource)) {
      rawParts = rawSource;
    } else if (typeof rawSource === 'object') {
      rawParts = [rawSource];
    } else {
      return {
        valid: false,
        error: `Invalid conversation turn parts: unsupported parts type ${describeValueType(rawSource)} at turn ${turnIdx} ${formatTurnDiagnostic({
          totalTurns: rawTurns.length,
          lastRole: normalizedRole,
          partKeys: turnPartKeys,
        })}`,
        debugShape,
      };
    }

    if (rawParts.length > 256) {
      return {
        valid: false,
        error: `Invalid conversation turn parts: raw parts count ${rawParts.length} exceeds limit at turn ${turnIdx} ${formatTurnDiagnostic({
          totalTurns: rawTurns.length,
          lastRole: normalizedRole,
          partKeys: turnPartKeys,
        })}`,
        debugShape,
      };
    }

    const validParts: NormalizedChatPart[] = [];

    for (const part of rawParts) {
      if (part === null || part === undefined) {
        continue;
      }

      if (typeof part === 'string') {
        const cleanText = part
          .replace(/\[VOICE_NOTE[^\]]*\]/gi, '')
          .replace(/\[?\[SEND_PHOTO(?:\s*:[^\]]*)?\]?\]/gi, '')
          .trim();
        if (cleanText.length > 0) {
          validParts.push({ text: cleanText });
        }
        continue;
      }

      if (typeof part !== 'object' || Array.isArray(part)) {
        return {
          valid: false,
          error: `Invalid conversation turn parts: part must be an object or string (got ${describeValueType(part)}) at turn ${turnIdx} ${formatTurnDiagnostic({
            totalTurns: rawTurns.length,
            lastRole: normalizedRole,
            partKeys: turnPartKeys,
          })}`,
          debugShape,
        };
      }

      const partRec = part as Record<string, unknown>;

      // Strip Gemini thinking/thought metadata parts rather than rejecting or leaking them
      if (
        partRec.thought === true ||
        (typeof partRec.thought === 'string' && partRec.thought.length > 0)
      ) {
        continue;
      }

      if (partRec.text !== undefined && partRec.text !== null) {
        if (typeof partRec.text !== 'string') {
          return {
            valid: false,
            error: `Invalid conversation turn parts: text field is ${describeValueType(partRec.text)} at turn ${turnIdx} ${formatTurnDiagnostic({
              totalTurns: rawTurns.length,
              lastRole: normalizedRole,
              partKeys: turnPartKeys,
            })}`,
            debugShape,
          };
        }
        const cleanText = partRec.text
          .replace(/\[VOICE_NOTE[^\]]*\]/gi, '')
          .replace(/\[?\[SEND_PHOTO(?:\s*:[^\]]*)?\]?\]/gi, '')
          .trim();
        if (cleanText.length > 0) {
          validParts.push({ text: cleanText });
        }
      }

      const rawInline =
        partRec.inlineData !== undefined && partRec.inlineData !== null
          ? partRec.inlineData
          : partRec.inline_data !== undefined && partRec.inline_data !== null
            ? partRec.inline_data
            : undefined;
      if (rawInline !== undefined) {
        if (typeof rawInline !== 'object' || Array.isArray(rawInline)) {
          return {
            valid: false,
            error: `Invalid inlineData attachment at turn ${turnIdx} ${formatTurnDiagnostic({
              totalTurns: rawTurns.length,
              lastRole: normalizedRole,
              partKeys: turnPartKeys,
            })}`,
            debugShape,
          };
        }
        const inline = rawInline as Record<string, unknown>;
        const rawMime = inline.mimeType !== undefined ? inline.mimeType : inline.mime_type;
        const check = validateInlineAttachmentMimeAndSize(rawMime, inline.data);
        if (!check.valid) {
          return {
            valid: false,
            error: check.error,
            debugShape,
          };
        }
        imageCount += 1;
        totalImageBytes += check.decodedBytes;
        if (imageCount > MAX_MULTIMODAL_IMAGES_PER_REQUEST) {
          return {
            valid: false,
            error: `Too many image attachments in a single request (max ${MAX_MULTIMODAL_IMAGES_PER_REQUEST}).`,
            debugShape,
          };
        }
        if (totalImageBytes > MAX_MULTIMODAL_TOTAL_IMAGE_BYTES) {
          return {
            valid: false,
            error: `Total image attachment payload exceeds ${Math.round(MAX_MULTIMODAL_TOTAL_IMAGE_BYTES / (1024 * 1024))} MB.`,
            debugShape,
          };
        }
        validParts.push({
          inlineData: {
            mimeType: String(rawMime || '').trim().toLowerCase(),
            data: normalizeBase64Payload(String(inline.data)),
          },
        });
      }
    }

    if (validParts.length > 120) {
      return {
        valid: false,
        error: `Invalid conversation turn parts: cleaned parts count ${validParts.length} exceeds limit at turn ${turnIdx} ${formatTurnDiagnostic({
          totalTurns: rawTurns.length,
          lastRole: normalizedRole,
          partKeys: turnPartKeys,
        })}`,
        debugShape,
      };
    }

    if (validParts.length === 0) {
      if (isFinalRawTurn && normalizedRole === 'user') {
        explicitFinalEmptyUser = true;
      }
      continue;
    }

    preMergedTurns.push({
      role: normalizedRole,
      parts: validParts,
    });
  }

  if (explicitFinalEmptyUser) {
    return {
      valid: false,
      error: `Invalid conversation turn parts: empty active user parts ${formatTurnDiagnostic({
        totalTurns: rawTurns.length,
        lastRole: lastRawRole,
        partKeys: lastRawPartKeys,
      })}`,
      debugShape,
    };
  }

  const mergedTurns: NormalizedChatTurn[] = [];
  for (const turn of preMergedTurns) {
    const last = mergedTurns[mergedTurns.length - 1];
    if (last && last.role === turn.role) {
      last.parts.push(...turn.parts);
    } else {
      mergedTurns.push({
        role: turn.role,
        parts: [...turn.parts],
      });
    }
  }

  if (mergedTurns.length === 0) {
    return {
      valid: false,
      error: `Invalid conversation turn parts: all turns emptied after sanitization ${formatTurnDiagnostic({
        totalTurns: rawTurns.length,
        lastRole: lastRawRole,
        partKeys: lastRawPartKeys,
      })}`,
      debugShape,
    };
  }

  if (mergedTurns[0].role === 'model') {
    mergedTurns.unshift({ role: 'user', parts: [{ text: 'Hey' }] });
  }

  if (mergedTurns[mergedTurns.length - 1].role !== 'user') {
    const fallbackUserMsg =
      typeof record.userMessage === 'string'
        ? record.userMessage
            .replace(/\[VOICE_NOTE[^\]]*\]/gi, '')
            .replace(/\[?\[SEND_PHOTO(?:\s*:[^\]]*)?\]?\]/gi, '')
            .trim()
        : '';
    if (fallbackUserMsg) {
      mergedTurns.push({ role: 'user', parts: [{ text: fallbackUserMsg }] });
    } else {
      return {
        valid: false,
        error: `Invalid conversation turn parts: conversation must end with a non-empty user turn ${formatTurnDiagnostic({
          totalTurns: rawTurns.length,
          lastRole: mergedTurns[mergedTurns.length - 1].role,
          partKeys: lastRawPartKeys,
        })}`,
        debugShape,
      };
    }
  }

  return {
    valid: true,
    normalizedContents: mergedTurns,
  };
}

export function validateAudioBase64Payload(
  rawMimeType: unknown,
  rawBase64Data: unknown
): { valid: true } | { valid: false; error: string } {
  const mime = String(rawMimeType || 'audio/webm').trim().toLowerCase().split(';')[0];
  if (!ALLOWED_AUDIO_MIME_TYPES.has(mime)) {
    return { valid: false, error: `Unsupported audio MIME type "${mime}".` };
  }
  if (typeof rawBase64Data !== 'string' || !rawBase64Data.trim()) {
    return { valid: false, error: 'Audio payload must be a non-empty base64 string.' };
  }
  const clean = normalizeBase64Payload(rawBase64Data);
  const decodedBytes = estimateBase64DecodedBytes(clean);
  if (decodedBytes <= 0 || decodedBytes > MAX_AUDIO_UPLOAD_BYTES) {
    return {
      valid: false,
      error: `Audio payload exceeds maximum allowed size (${Math.round(MAX_AUDIO_UPLOAD_BYTES / (1024 * 1024))} MB).`,
    };
  }
  return { valid: true };
}

export function sanitizeErrorMessage(
  errOrMessage: unknown,
  fallback = 'An unexpected server error occurred. Please try again.'
): string {
  const raw =
    errOrMessage instanceof Error
      ? errOrMessage.message
      : typeof errOrMessage === 'string'
        ? errOrMessage
        : '';

  if (!raw.trim()) return fallback;

  // Strip stack traces, local file paths, database schema internals, and potential secret tokens
  let cleaned = raw.split(/\r?\n\s+at\s+/)[0] || raw;
  cleaned = cleaned
    .replace(/(?:\/[a-zA-Z0-9._-]+){2,}/g, '[internal-path]')
    .replace(/[A-Za-z]:\\(?:[^\\\r\n]+\\)+[^\\\r\n]*/g, '[internal-path]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:AIza[0-9A-Za-z_-]{10,}|ya29\.[0-9A-Za-z_-]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|1\/\/[0-9A-Za-z_-]+)\b/g, '[redacted]')
    .replace(/(?:key|token|secret|password|apikey)=[^\s&;,]+/gi, '$1=[redacted]')
    .replace(/\b(?:SUPABASE_SERVICE_ROLE_KEY|GOOGLE_CLIENT_SECRET|VAPID_PRIVATE_KEY|GEMINI_API_KEY|OAUTH_STATE_SECRET|CF_API_TOKEN|CF_ACCOUNT_ID)\b/g, '[secret]');

  if (
    /PGRST\d+|relation\s+"|column\s+"|constraint\s+"|syntax error at or near|select\s+.*\s+from|insert\s+into|update\s+.*\s+set|delete\s+from|ECONNREFUSED|ENOTFOUND|stack/i.test(
      cleaned
    )
  ) {
    return fallback;
  }

  return cleaned.trim().slice(0, 240) || fallback;
}

export interface SignedOAuthStatePayload {
  u: string;
  n: string;
  iat: number;
  exp: number;
}

const issuedOAuthStateNonces = new Map<string, number>();

export function resolveOAuthStateSecret(overrideSecret?: string): string {
  const candidate = (overrideSecret ?? process.env.OAUTH_STATE_SECRET ?? '').trim();
  return candidate || ephemeralOAuthSigningSecret;
}

function pruneExpiredOAuthNonces(nowMs: number) {
  if (issuedOAuthStateNonces.size < 200) return;
  for (const [nonce, exp] of issuedOAuthStateNonces.entries()) {
    if (exp <= nowMs) {
      issuedOAuthStateNonces.delete(nonce);
    }
  }
}

export function signOAuthStateToken(params: {
  userId: string;
  ttlMs?: number;
  now?: number;
  secret?: string;
}): { state: string; expiresAt: number } {
  const nowMs = params.now ?? Date.now();
  const ttlMs = params.ttlMs ?? OAUTH_STATE_TTL_MS;
  const exp = nowMs + ttlMs;
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload: SignedOAuthStatePayload = {
    u: params.userId,
    n: nonce,
    iat: nowMs,
    exp,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', resolveOAuthStateSecret(params.secret))
    .update(payloadB64)
    .digest('base64url');

  pruneExpiredOAuthNonces(nowMs);
  issuedOAuthStateNonces.set(nonce, exp);

  return {
    state: `${payloadB64}.${sig}`,
    expiresAt: exp,
  };
}

export function verifyOAuthStateToken(params: {
  state: string;
  expectedUserId: string;
  now?: number;
  secret?: string;
  consumeNonce?: boolean;
}): { valid: true; payload: SignedOAuthStatePayload } | { valid: false; reason: string } {
  const rawState = String(params.state || '').trim();
  if (!rawState) {
    return { valid: false, reason: 'Missing OAuth state parameter.' };
  }
  const parts = rawState.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reason: 'Malformed OAuth state parameter.' };
  }

  const [payloadB64, receivedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', resolveOAuthStateSecret(params.secret))
    .update(payloadB64)
    .digest('base64url');

  const receivedBuf = Buffer.from(receivedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    receivedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(receivedBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'Invalid OAuth state signature.' };
  }

  let parsed: SignedOAuthStatePayload;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SignedOAuthStatePayload;
  } catch {
    return { valid: false, reason: 'Corrupted OAuth state payload.' };
  }

  if (
    !parsed ||
    typeof parsed.u !== 'string' ||
    typeof parsed.n !== 'string' ||
    typeof parsed.exp !== 'number'
  ) {
    return { valid: false, reason: 'Incomplete OAuth state payload.' };
  }

  if (parsed.u !== params.expectedUserId) {
    return { valid: false, reason: 'OAuth state user binding mismatch.' };
  }

  const nowMs = params.now ?? Date.now();
  if (nowMs > parsed.exp) {
    issuedOAuthStateNonces.delete(parsed.n);
    return { valid: false, reason: 'OAuth state parameter has expired.' };
  }

  const shouldConsume = params.consumeNonce !== false;
  if (shouldConsume) {
    if (!issuedOAuthStateNonces.has(parsed.n)) {
      return { valid: false, reason: 'OAuth state parameter is unknown or already consumed.' };
    }
    issuedOAuthStateNonces.delete(parsed.n);
  }

  return { valid: true, payload: parsed };
}

export function resetIssuedOAuthNoncesForTest() {
  issuedOAuthStateNonces.clear();
}

const ALLOWED_GOOGLE_WORKSPACE_HOST_PREFIXES: Array<{
  host: string;
  pathPrefix: string;
}> = [
  { host: 'gmail.googleapis.com', pathPrefix: '/gmail/' },
  { host: 'www.googleapis.com', pathPrefix: '/calendar/' },
  { host: 'www.googleapis.com', pathPrefix: '/drive/' },
  { host: 'www.googleapis.com', pathPrefix: '/oauth2/' },
  { host: 'tasks.googleapis.com', pathPrefix: '/tasks/' },
  { host: 'people.googleapis.com', pathPrefix: '/v1/' },
];

export function validateGoogleWorkspaceProxyUrl(
  rawUrl: string
): { valid: true; url: URL } | { valid: false; error: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Google API URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Invalid Google API URL.' };
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return { valid: false, error: 'Only HTTPS Google Workspace API URLs without credentials are allowed.' };
  }

  if (parsed.pathname.includes('..')) {
    return { valid: false, error: 'Invalid path traversal in Google API URL.' };
  }

  const host = parsed.hostname.toLowerCase();
  const matched = ALLOWED_GOOGLE_WORKSPACE_HOST_PREFIXES.some(
    (rule) => host === rule.host && parsed.pathname.startsWith(rule.pathPrefix)
  );
  if (!matched) {
    return {
      valid: false,
      error: `Host or endpoint "${host}${parsed.pathname}" is not in the Google Workspace API allowlist.`,
    };
  }

  return { valid: true, url: parsed };
}

const FORBIDDEN_GEMINI_SCHEMA_KEYS = new Set([
  'default',
  'additionalProperties',
  '$schema',
]);

/**
 * Recursively strips forbidden JSON-Schema keys (`default`, `additionalProperties`, `$schema`)
 * from Gemini function declaration parameter schemas so the Gemini REST API never rejects them
 * with 400 INVALID_ARGUMENT.
 */
export function sanitizeGeminiSchema<T>(node: T): T {
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeGeminiSchema(item)) as unknown as T;
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_GEMINI_SCHEMA_KEYS.has(key)) continue;
      out[key] = sanitizeGeminiSchema(val);
    }
    return out as T;
  }
  return node;
}

export function sanitizeFunctionDeclarations<T extends readonly Record<string, unknown>[]>(
  declarations: T
): T {
  return declarations.map((decl) => sanitizeGeminiSchema(decl)) as unknown as T;
}

/**
 * Wraps any tool return value into a plain non-null JSON object for `functionResponse.response`.
 */
export function wrapFunctionResponsePayload(out: unknown): Record<string, unknown> {
  if (typeof out === 'object' && out !== null && !Array.isArray(out)) {
    return out as Record<string, unknown>;
  }
  return { result: out };
}

/**
 * Appends the exact raw `candidate.content` object (preserving `role`, `thought`,
 * `thoughtSignature` / `thought_signature`, and `functionCall` parts verbatim) followed by
 * a single `user` turn containing all parallel `functionResponse` parts.
 */
export function appendModelCandidateAndToolResponses(
  conversationContents: unknown[],
  rawModelContent: unknown,
  responseParts: Array<{
    functionResponse: { name: string; response: Record<string, unknown> };
  }>
): unknown[] {
  return [
    ...conversationContents,
    rawModelContent,
    { role: 'user', parts: responseParts },
  ];
}
