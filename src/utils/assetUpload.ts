import { getSupabaseClient } from '../services/supabaseClient';
import { uploadSoulAssetAtPath } from '../services/supabaseStorageService';
import type { Soul } from '../types/soul';

export const MAX_LOCAL_PORTRAIT_DIM = 1024;
export const LOCAL_PORTRAIT_QUALITY = 0.85;
export const MAX_PORTRAIT_COMPRESSED_BYTES = 180 * 1024;
export const MAX_PORTRAIT_FILE_BYTES = 15 * 1024 * 1024;

const ALLOWED_PORTRAIT_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

const ALLOWED_PORTRAIT_EXT = /\.(png|jpe?g|webp)$/i;

export interface PortraitUploadResult {
  url: string;
  storage: 'supabase' | 'local';
  width?: number;
  height?: number;
  bytes?: number;
  mimeType?: string;
}

export interface CompressedPortraitBlobResult {
  blob: Blob;
  mimeType: 'image/webp' | 'image/jpeg';
  ext: 'webp' | 'jpg';
  width: number;
  height: number;
  bytes: number;
}

export function isSupportedPortraitFile(file: Pick<File, 'type' | 'name' | 'size'>): {
  valid: boolean;
  reason?: string;
} {
  if (!file) {
    return { valid: false, reason: 'No image file selected.' };
  }
  const mimeOk = file.type ? ALLOWED_PORTRAIT_MIME.has(file.type.toLowerCase()) : false;
  const extOk = file.name ? ALLOWED_PORTRAIT_EXT.test(file.name) : false;
  if (!mimeOk && !extOk) {
    return {
      valid: false,
      reason: 'Please choose a .png, .jpg, or .webp portrait image.',
    };
  }
  if (typeof file.size === 'number' && file.size > MAX_PORTRAIT_FILE_BYTES) {
    return {
      valid: false,
      reason: 'Portrait image must be under 15 MB.',
    };
  }
  return { valid: true };
}

export function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxEdge = MAX_LOCAL_PORTRAIT_DIM
): { width: number; height: number } {
  if (!srcWidth || !srcHeight || srcWidth <= 0 || srcHeight <= 0) {
    return { width: maxEdge, height: maxEdge };
  }
  const longest = Math.max(srcWidth, srcHeight);
  if (longest <= maxEdge) {
    return { width: Math.round(srcWidth), height: Math.round(srcHeight) };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  if (!dataUrl || !dataUrl.startsWith('data:')) return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return null;
  const header = dataUrl.slice(5, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const semiIdx = header.indexOf(';');
  const mimeType = (semiIdx >= 0 ? header.slice(0, semiIdx) : header).trim() || 'application/octet-stream';
  const isBase64 = header.toLowerCase().includes(';base64');

  if (isBase64) {
    const clean = body.replace(/\s+/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  }

  const decoded = decodeURIComponent(body);
  return new Blob([decoded], { type: mimeType });
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not encode image blob as data URL.'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('Failed reading compressed blob.'));
    reader.readAsDataURL(blob);
  });
}

function loadImageElementFromBlob(blob: Blob): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width || MAX_LOCAL_PORTRAIT_DIM,
        height: img.naturalHeight || img.height || MAX_LOCAL_PORTRAIT_DIM,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode portrait image.'));
    };
    img.src = objectUrl;
  });
}

function encodeCanvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(
        (blob) => {
          if (blob && blob.type === mimeType) {
            resolve(blob);
          } else {
            resolve(null);
          }
        },
        mimeType,
        quality
      );
      return;
    }

    try {
      const dataUrl = canvas.toDataURL(mimeType, quality);
      if (!dataUrl.startsWith(`data:${mimeType}`)) {
        resolve(null);
        return;
      }
      resolve(dataUrlToBlob(dataUrl));
    } catch {
      resolve(null);
    }
  });
}

/**
 * Resizes and compresses a portrait image on an offscreen HTML5 canvas to max 1024px on its
 * longest edge as WebP (with JPEG 0.85 fallback), iteratively tuning quality/dimensions so the
 * compressed file size stays under 180 KB with crisp mobile clarity.
 */
export async function compressPortraitToBlob(
  input: File | Blob | string,
  options?: {
    maxEdge?: number;
    maxBytes?: number;
    initialQuality?: number;
  }
): Promise<CompressedPortraitBlobResult> {
  const sourceBlob = typeof input === 'string' ? dataUrlToBlob(input) : input;
  if (!sourceBlob) {
    throw new Error('Unsupported or unreadable portrait image source.');
  }

  const maxEdge = options?.maxEdge ?? MAX_LOCAL_PORTRAIT_DIM;
  const maxBytes = options?.maxBytes ?? MAX_PORTRAIT_COMPRESSED_BYTES;
  const initialQuality = options?.initialQuality ?? LOCAL_PORTRAIT_QUALITY;

  const loaded = await loadImageElementFromBlob(sourceBlob);
  try {
    const edgeSteps = Array.from(
      new Set([maxEdge, Math.min(maxEdge, 896), Math.min(maxEdge, 768), Math.min(maxEdge, 640)])
    );
    const qualitySteps = Array.from(
      new Set([
        initialQuality,
        Math.min(initialQuality, 0.78),
        Math.min(initialQuality, 0.7),
        Math.min(initialQuality, 0.62),
        Math.min(initialQuality, 0.54),
      ])
    );

    let bestResult: CompressedPortraitBlobResult | null = null;

    for (const edgeLimit of edgeSteps) {
      const { width, height } = computeScaledDimensions(loaded.width, loaded.height, edgeLimit);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('2D canvas unavailable for portrait compression.');
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(loaded.source, 0, 0, width, height);

      for (const quality of qualitySteps) {
        const webpBlob = await encodeCanvasToBlob(canvas, 'image/webp', quality);
        const candidateBlob =
          webpBlob || (await encodeCanvasToBlob(canvas, 'image/jpeg', quality));
        if (!candidateBlob) continue;

        const mimeType: 'image/webp' | 'image/jpeg' =
          candidateBlob.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
        const result: CompressedPortraitBlobResult = {
          blob: candidateBlob,
          mimeType,
          ext: mimeType === 'image/webp' ? 'webp' : 'jpg',
          width,
          height,
          bytes: candidateBlob.size,
        };

        if (!bestResult || result.bytes < bestResult.bytes) {
          bestResult = result;
        }
        if (result.bytes <= maxBytes) {
          return result;
        }
      }
    }

    if (bestResult) {
      return bestResult;
    }
    throw new Error('Could not compress portrait image.');
  } finally {
    loaded.cleanup();
  }
}

/**
 * Resizes and compresses a portrait image on an offscreen canvas (max 1024px, WebP/JPEG <= 180 KB)
 * and returns a data URL for local/offline fallback persistence.
 */
export async function compressPortraitForLocalStorage(
  file: File | Blob | string,
  maxEdge = MAX_LOCAL_PORTRAIT_DIM,
  quality = LOCAL_PORTRAIT_QUALITY
): Promise<{ dataUrl: string; width: number; height: number; bytes: number }> {
  const compressed = await compressPortraitToBlob(file, {
    maxEdge,
    initialQuality: quality,
    maxBytes: MAX_PORTRAIT_COMPRESSED_BYTES,
  });
  const dataUrl = await blobToDataUrl(compressed.blob);
  return {
    dataUrl,
    width: compressed.width,
    height: compressed.height,
    bytes: compressed.bytes,
  };
}

function isStoragePolicyOrRlsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as Record<string, unknown>;
  const msg = String(rec.message || '');
  const status = Number(rec.statusCode ?? rec.status ?? 0);
  return (
    status === 403 ||
    rec.code === '42501' ||
    /row-level security|unauthorized|permission|policy/i.test(msg)
  );
}

function sanitizePathSegment(value: string, fallback: string): string {
  const clean = value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return clean || fallback;
}

async function uploadBlobToSoulAssetsWithRlsFallback(
  primaryPath: string,
  userScopedPath: string,
  blob: Blob,
  contentType: string
): Promise<string | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data } = await client.auth.getUser().catch(() => ({ data: { user: null } }));
  const uid = data?.user?.id;
  if (!uid) return null;

  try {
    return await uploadSoulAssetAtPath(client, primaryPath, blob, {
      contentType,
      cacheControl: '31536000',
    });
  } catch (err) {
    if (isStoragePolicyOrRlsError(err) && userScopedPath !== primaryPath) {
      return await uploadSoulAssetAtPath(client, `${uid}/${userScopedPath}`, blob, {
        contentType,
        cacheControl: '31536000',
      });
    }
    throw err;
  }
}

/**
 * Compresses any uploaded portrait to max 1024px WebP (< 180 KB, JPEG 0.85 fallback),
 * uploads to Supabase Storage `soul-assets` at `portraits/${soulId}_${Date.now()}.webp`,
 * and falls back cleanly to the compressed local data URL if signed out or Storage is unreachable.
 */
export async function uploadOrCompressPortrait(
  file: File,
  options?: {
    soulId?: string;
  }
): Promise<PortraitUploadResult> {
  const check = isSupportedPortraitFile(file);
  if (!check.valid) {
    throw new Error(check.reason || 'Unsupported portrait file.');
  }

  const compressed = await compressPortraitToBlob(file);
  const safeSoulId = sanitizePathSegment(options?.soulId || 'soul', 'soul');
  const relativePath = `portraits/${safeSoulId}_${Date.now()}.${compressed.ext}`;

  try {
    const publicUrl = await uploadBlobToSoulAssetsWithRlsFallback(
      relativePath,
      relativePath,
      compressed.blob,
      compressed.mimeType
    );
    if (publicUrl) {
      return {
        url: publicUrl,
        storage: 'supabase',
        width: compressed.width,
        height: compressed.height,
        bytes: compressed.bytes,
        mimeType: compressed.mimeType,
      };
    }
  } catch {
    // Storage unreachable or offline: fall back cleanly to lightweight < 180 KB local data URL
  }

  const dataUrl = await blobToDataUrl(compressed.blob);
  return {
    url: dataUrl,
    storage: 'local',
    width: compressed.width,
    height: compressed.height,
    bytes: compressed.bytes,
    mimeType: compressed.mimeType,
  };
}

/**
 * Uploads a synthesized voice note audio blob to `soul-assets` at
 * `voice-notes/${soulId}/${messageId}.wav` and returns `{ audioUrl }` on success,
 * or falls back cleanly to `{ audioDataUrl }` if signed out or Storage is unreachable.
 */
export async function uploadVoiceNoteToStorage(
  audioDataUrl: string,
  soulId: string,
  messageId: string
): Promise<{ audioUrl?: string; audioDataUrl?: string }> {
  const blob = dataUrlToBlob(audioDataUrl);
  if (!blob) {
    return { audioDataUrl };
  }

  const safeSoulId = sanitizePathSegment(soulId, 'soul');
  const safeMsgId = sanitizePathSegment(messageId, `msg_${Date.now()}`);
  const relativePath = `voice-notes/${safeSoulId}/${safeMsgId}.wav`;

  try {
    const publicUrl = await uploadBlobToSoulAssetsWithRlsFallback(
      relativePath,
      relativePath,
      blob,
      blob.type || 'audio/wav'
    );
    if (publicUrl) {
      return { audioUrl: publicUrl };
    }
  } catch {
    // Storage unreachable: preserve offline/local audioDataUrl fallback
  }

  return { audioDataUrl };
}

export function hasLegacyBase64Portrait(soul: Pick<Soul, 'avatarUrl' | 'avatarConfig'>): boolean {
  const cfgPortrait = soul.avatarConfig?.portraitUrl || '';
  const avatar = soul.avatarUrl || '';
  return cfgPortrait.startsWith('data:image/') || avatar.startsWith('data:image/');
}

/**
 * Automatically scrubs legacy inline `data:image/` portrait strings from an existing Soul record
 * by compressing on an offscreen canvas (< 180 KB WebP) and uploading to `soul-assets`,
 * returning the updated Soul with its public Storage HTTPS URL.
 */
export async function scrubLegacyBase64Portrait(
  soul: Soul
): Promise<{ soul: Soul; migrated: boolean; publicUrl?: string }> {
  const cfgPortrait = (soul.avatarConfig?.portraitUrl || '').trim();
  const rootAvatar = (soul.avatarUrl || '').trim();
  const legacySource = cfgPortrait.startsWith('data:image/')
    ? cfgPortrait
    : rootAvatar.startsWith('data:image/')
      ? rootAvatar
      : '';

  if (!legacySource) {
    return { soul, migrated: false };
  }

  const client = getSupabaseClient();
  if (!client) {
    return { soul, migrated: false };
  }
  const { data } = await client.auth.getUser().catch(() => ({ data: { user: null } }));
  if (!data?.user?.id) {
    return { soul, migrated: false };
  }

  const compressed = await compressPortraitToBlob(legacySource);
  const safeSoulId = sanitizePathSegment(soul.id, 'soul');
  const relativePath = `portraits/${safeSoulId}_${Date.now()}.${compressed.ext}`;
  const publicUrl = await uploadBlobToSoulAssetsWithRlsFallback(
    relativePath,
    relativePath,
    compressed.blob,
    compressed.mimeType
  );

  if (!publicUrl) {
    return { soul, migrated: false };
  }

  const nextSoul: Soul = {
    ...soul,
    avatarUrl:
      rootAvatar.startsWith('data:image/') || !rootAvatar ? publicUrl : soul.avatarUrl,
    avatarConfig: {
      ...soul.avatarConfig,
      portraitUrl:
        cfgPortrait.startsWith('data:image/') || !cfgPortrait
          ? publicUrl
          : soul.avatarConfig.portraitUrl,
    },
  };

  return { soul: nextSoul, migrated: true, publicUrl };
}
