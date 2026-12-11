export interface RetryClassification {
  retryable: boolean;
  statusCode?: number;
  reason: string;
}

export interface RetryEventInfo {
  attempt: number;
  delayMs: number;
  reason: string;
  error: unknown;
}

export interface AutoRetryOptions {
  signal?: AbortSignal;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  maxRetries?: number;
  onRetry?: (info: RetryEventInfo) => void;
  randomFn?: () => number;
}

export class RetryableError extends Error {
  statusCode?: number;
  retryAfterMs?: number;

  constructor(message: string, opts?: { statusCode?: number; retryAfterMs?: number }) {
    super(message);
    this.name = 'RetryableError';
    this.statusCode = opts?.statusCode;
    this.retryAfterMs = opts?.retryAfterMs;
  }
}

export class FatalApiError extends Error {
  statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'FatalApiError';
    this.statusCode = statusCode;
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error) {
    if (err.name === 'AbortError') return true;
    if (/aborted|the operation was aborted/i.test(err.message)) return true;
  }
  return false;
}

function extractStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const rec = err as Record<string, unknown>;
  for (const key of ['status', 'statusCode', 'httpStatus']) {
    const val = rec[key];
    if (typeof val === 'number' && val >= 100 && val < 600) {
      return val;
    }
  }
  const msg = rec.message ? String(rec.message) : '';
  const match = msg.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

function unwrapJsonMessageString(raw: string, depth = 0): string {
  const trimmed = raw.trim();
  if (!trimmed || depth > 5) return trimmed;
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return trimmed;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === 'string') {
      return unwrapJsonMessageString(parsed, depth + 1);
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      if (rec.error && typeof rec.error === 'object') {
        const errObj = rec.error as Record<string, unknown>;
        if (typeof errObj.message === 'string' && errObj.message.trim()) {
          return unwrapJsonMessageString(errObj.message, depth + 1);
        }
      }
      if (typeof rec.error === 'string' && rec.error.trim()) {
        return unwrapJsonMessageString(rec.error, depth + 1);
      }
      if (typeof rec.message === 'string' && rec.message.trim()) {
        return unwrapJsonMessageString(rec.message, depth + 1);
      }
    }
  } catch {
    // Non-JSON or truncated JSON string: fall back to raw regex extraction if possible
    const match = trimmed.match(/"message"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/);
    if (match?.[1]) {
      return match[1].replace(/\\"/g, '"').replace(/\\n/g, ' ').trim();
    }
  }
  return trimmed;
}

export function unwrapApiErrorMessage(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return unwrapJsonMessageString(err);
  if (err instanceof Error) return unwrapJsonMessageString(err.message);
  if (typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === 'string') return unwrapJsonMessageString(rec.message);
    if (rec.error && typeof rec.error === 'object') {
      const nested = (rec.error as Record<string, unknown>).message;
      if (typeof nested === 'string') return unwrapJsonMessageString(nested);
    }
    if (typeof rec.error === 'string') return unwrapJsonMessageString(rec.error);
    if (typeof rec.statusText === 'string') return unwrapJsonMessageString(rec.statusText);
  }
  return unwrapJsonMessageString(String(err));
}

function extractErrorMessage(err: unknown): string {
  return unwrapApiErrorMessage(err);
}

export function formatGeminiErrorPayload(
  err: unknown,
  hasApiKey = true
): { status: number; message: string } {
  if (!hasApiKey) {
    return {
      status: 500,
      message:
        'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.',
    };
  }

  const rawMsg =
    err instanceof Error ? err.message : typeof err === 'string' ? err : String(err || '');
  const cleanMsg = unwrapApiErrorMessage(err);
  const combined = `${rawMsg} ${cleanMsg}`;
  const statusCode = extractStatusCode(err) ?? extractStatusCode({ message: rawMsg });

  if (isAbortError(err) || /aborted|the operation was aborted/i.test(combined)) {
    return {
      status: 499,
      message: 'This operation was aborted.',
    };
  }

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /PERMISSION_DENIED|API_KEY_INVALID|invalid api key|api key was rejected/i.test(combined)
  ) {
    return {
      status: 403,
      message:
        'Gemini API key was rejected or lacks permission. Please verify your key in Settings > Secrets.',
    };
  }

  if (statusCode === 429 || /RESOURCE_EXHAUSTED|rate limit|quota/i.test(combined)) {
    return {
      status: 429,
      message: 'Gemini API rate limit reached. Wait a moment and try again.',
    };
  }

  if (
    statusCode === 503 ||
    /UNAVAILABLE|high demand|overloaded|capacity/i.test(combined)
  ) {
    return {
      status: 503,
      message:
        cleanMsg && !cleanMsg.startsWith('{')
          ? cleanMsg
          : 'Gemini model is temporarily experiencing high demand. Wait a moment and try again.',
    };
  }

  if (statusCode === 504 || /DEADLINE_EXCEEDED|timed out|timeout/i.test(combined)) {
    return {
      status: 504,
      message: 'Upstream Gemini request timed out. Please try again.',
    };
  }

  if (statusCode === 404 || /NOT_FOUND|unsupported model|entity was not found/i.test(combined)) {
    return {
      status: 404,
      message:
        cleanMsg && !cleanMsg.startsWith('{')
          ? cleanMsg
          : 'Requested Gemini model or endpoint was not found.',
    };
  }

  if (statusCode === 400 || /INVALID_ARGUMENT/i.test(combined)) {
    return {
      status: 400,
      message:
        cleanMsg && !cleanMsg.startsWith('{')
          ? cleanMsg
          : 'Invalid request parameters sent to Gemini.',
    };
  }

  return {
    status: statusCode && statusCode >= 400 ? statusCode : 500,
    message:
      cleanMsg && !cleanMsg.startsWith('{')
        ? cleanMsg
        : 'Upstream Gemini request failed.',
  };
}

/**
 * Parses `Retry-After` HTTP headers or SDK retry delay hints into milliseconds.
 */
export function parseRetryAfterMs(
  source: unknown,
  nowMs = Date.now()
): number | undefined {
  if (!source) return undefined;

  // 1. Fetch Headers or plain headers object
  let rawHeader: string | null = null;
  if (typeof (source as Headers).get === 'function') {
    rawHeader = (source as Headers).get('retry-after');
  } else if (typeof source === 'object') {
    const rec = source as Record<string, unknown>;
    if (typeof rec.retryAfterMs === 'number' && Number.isFinite(rec.retryAfterMs)) {
      return Math.max(0, Math.min(60000, rec.retryAfterMs));
    }
    if (typeof rec['retry-after'] === 'string') {
      rawHeader = rec['retry-after'];
    } else if (typeof rec['Retry-After'] === 'string') {
      rawHeader = rec['Retry-After'];
    } else if (rec.headers) {
      return parseRetryAfterMs(rec.headers, nowMs);
    }
  }

  if (rawHeader) {
    const trimmed = rawHeader.trim();
    const sec = Number(trimmed);
    if (Number.isFinite(sec) && sec >= 0) {
      return Math.min(60000, Math.round(sec * 1000));
    }
    const parsedDate = Date.parse(trimmed);
    if (!Number.isNaN(parsedDate)) {
      return Math.max(0, Math.min(60000, parsedDate - nowMs));
    }
  }

  // 2. SDK error message hints like "retryDelay":"6s" or "retry in 4.5s"
  const msg = extractErrorMessage(source);
  const hintMatch = msg.match(/retry(?:Delay| in| after)?["':\s]+(\d+(?:\.\d+)?)\s*s\b/i);
  if (hintMatch) {
    const sec = Number(hintMatch[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(60000, Math.round(sec * 1000));
    }
  }

  return undefined;
}

/**
 * Classifies Gemini API & network errors into transient (retry indefinitely) vs fatal (fail fast).
 */
export function classifyGeminiError(err: unknown): RetryClassification {
  if (isAbortError(err)) {
    return { retryable: false, reason: 'Request cancelled.' };
  }
  if (err instanceof FatalApiError) {
    return { retryable: false, statusCode: err.statusCode, reason: err.message };
  }

  const msg = extractErrorMessage(err);
  const lower = msg.toLowerCase();
  const statusCode = extractStatusCode(err);

  // Fatal configuration / auth / permission / malformed argument errors
  if (
    lower.includes('gemini_api_key is missing') ||
    lower.includes('gemini_api_key is not configured') ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('api key was rejected') ||
    lower.includes('lacks permission') ||
    lower.includes('api key expired') ||
    lower.includes('microphone permission denied') ||
    lower.includes('notallowederror') ||
    lower.includes('permissiondeniederror')
  ) {
    return {
      retryable: false,
      statusCode: statusCode || 403,
      reason: msg || 'Authentication or permission error.',
    };
  }

  if (statusCode === 401 || statusCode === 403) {
    return {
      retryable: false,
      statusCode,
      reason: msg || 'API authentication rejected.',
    };
  }

  if (
    statusCode === 400 ||
    lower.includes('invalid_argument') ||
    lower.includes('conversation contents are required') ||
    lower.includes('invalid json')
  ) {
    return {
      retryable: false,
      statusCode: statusCode || 400,
      reason: msg || 'Invalid request payload.',
    };
  }

  if (
    (statusCode === 404 || lower.includes('not_found')) &&
    (lower.includes('model') || lower.includes('unsupported') || lower.includes('entity was not found'))
  ) {
    return {
      retryable: false,
      statusCode: 404,
      reason: msg || 'Requested model was not found.',
    };
  }

  // Transient rate limit / high demand / server overload / network drop
  if (statusCode === 429 || lower.includes('resource_exhausted') || lower.includes('rate limit') || lower.includes('quota')) {
    return {
      retryable: true,
      statusCode: 429,
      reason: 'Rate limited',
    };
  }

  if (
    statusCode === 503 ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('capacity')
  ) {
    return {
      retryable: true,
      statusCode: 503,
      reason: 'High demand',
    };
  }

  if (
    statusCode === 408 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 504 ||
    lower.includes('deadline_exceeded') ||
    lower.includes('internal') ||
    lower.includes('fetch failed') ||
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('socket') ||
    lower.includes('empty reply') ||
    lower.includes('upstream')
  ) {
    return {
      retryable: true,
      statusCode: statusCode || 503,
      reason: statusCode === 504 || lower.includes('timeout') ? 'Server timeout' : 'Temporary server error',
    };
  }

  // Default upstream failures to retryable unless explicitly fatal
  return {
    retryable: true,
    statusCode,
    reason: 'Temporary connection issue',
  };
}

/**
 * Computes truncated exponential backoff (1s -> 2s -> 4s -> 8s -> 15s cap) with ±25% jitter,
 * honoring any server-supplied Retry-After floor.
 */
export function computeRetryDelayMs(
  attempt: number,
  options?: {
    baseDelayMs?: number;
    maxDelayMs?: number;
    jitterRatio?: number;
    retryAfterMs?: number;
    randomFn?: () => number;
  }
): number {
  const base = options?.baseDelayMs ?? 1000;
  const max = options?.maxDelayMs ?? 15000;
  const jitterRatio = options?.jitterRatio ?? 0.25;
  const rand = options?.randomFn ?? Math.random;

  const exp = Math.min(max, base * Math.pow(2, Math.max(0, attempt - 1)));
  const factor = 1 + (rand() * 2 - 1) * jitterRatio;
  const jittered = Math.round(exp * factor);
  const floor = options?.retryAfterMs ?? 0;
  return Math.max(floor, Math.max(50, jittered));
}

export function createAbortError(message = 'Aborted'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(createAbortError());
    };

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Retries transient Gemini API / network failures until success or AbortSignal cancellation.
 * Fatal configuration, permission, or 400/401/403 errors fail immediately.
 */
export async function withAutoRetry<T>(
  fn: (attempt: number, signal?: AbortSignal) => Promise<T>,
  options: AutoRetryOptions = {}
): Promise<T> {
  let attempt = 0;

  while (true) {
    if (options.signal?.aborted) {
      throw createAbortError();
    }
    attempt += 1;

    try {
      return await fn(attempt, options.signal);
    } catch (err) {
      if (isAbortError(err) || options.signal?.aborted) {
        throw createAbortError();
      }

      const classified = classifyGeminiError(err);
      if (!classified.retryable) {
        throw err;
      }

      if (options.maxRetries !== undefined && attempt > options.maxRetries) {
        throw err;
      }

      const retryAfterMs =
        err instanceof RetryableError
          ? err.retryAfterMs ?? parseRetryAfterMs(err)
          : parseRetryAfterMs(err);

      const delayMs = computeRetryDelayMs(attempt, {
        baseDelayMs: options.baseDelayMs,
        maxDelayMs: options.maxDelayMs,
        jitterRatio: options.jitterRatio,
        retryAfterMs,
        randomFn: options.randomFn,
      });

      options.onRetry?.({
        attempt,
        delayMs,
        reason: classified.reason,
        error: err,
      });

      await sleepWithAbort(delayMs, options.signal);
    }
  }
}
