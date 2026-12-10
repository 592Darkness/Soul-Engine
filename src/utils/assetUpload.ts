import { getSupabaseClient } from '../services/supabaseClient';
import { uploadSoulAssetAtPath } from '../services/supabaseStorageService';
import type { AnchorAngle, Soul } from '../types/soul';
import {
  DEFAULT_TURNAROUND_ASSIGNMENTS,
  resolveAnchorsFromTurnaroundMap,
  type TurnaroundQuadrantId,
} from './visualAnchor';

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

function extractSupabaseStorageTarget(
  rawUrl: string
): { bucket: string; path: string } | null {
  try {
    const parsed = new URL(rawUrl);
    const match = parsed.pathname.match(
      /\/storage\/v1\/object\/(?:public|authenticated|sign)\/([^/]+)\/(.+)$/
    );
    if (!match) return null;
    const bucket = decodeURIComponent(match[1]);
    const path = decodeURIComponent(match[2]);
    if (!bucket || !path) return null;
    return { bucket, path };
  } catch {
    return null;
  }
}

async function encodeImageSourceToJpegDataUrl(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxEdge: number,
  quality: number
): Promise<string | null> {
  if (typeof document === 'undefined') return null;
  const { width, height } = computeScaledDimensions(srcWidth, srcHeight, maxEdge);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return dataUrl.startsWith('data:image/jpeg;base64,') ? dataUrl : null;
}

async function encodeBlobToJpegDataUrl(
  blob: Blob,
  maxEdge: number,
  quality: number
): Promise<string | null> {
  try {
    const loaded = await loadImageElementFromBlob(blob);
    try {
      const encoded = await encodeImageSourceToJpegDataUrl(
        loaded.source,
        loaded.width,
        loaded.height,
        maxEdge,
        quality
      );
      if (encoded) return encoded;
    } finally {
      loaded.cleanup();
    }
  } catch {
    // Fall through to FileReader data URL below if canvas decode is unavailable
  }

  try {
    const rawDataUrl = await blobToDataUrl(blob);
    return rawDataUrl.startsWith('data:image/') ? rawDataUrl : null;
  } catch {
    return null;
  }
}

function loadCrossOriginImageToJpegDataUrl(
  url: string,
  maxEdge: number,
  quality: number
): Promise<string | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = async () => {
      try {
        const dataUrl = await encodeImageSourceToJpegDataUrl(
          img,
          img.naturalWidth || img.width || maxEdge,
          img.naturalHeight || img.height || maxEdge,
          maxEdge,
          quality
        );
        resolve(dataUrl);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Converts a portrait URL (Supabase Storage URL, HTTPS URL, blob URL, or data URL)
 * into a client-side `data:image/jpeg;base64,...` payload via authenticated Supabase
 * Storage download / browser fetch and offscreen `<canvas>` `toDataURL('image/jpeg', 0.9)`.
 */
export async function convertPortraitToJpegDataUrl(
  source: string | null | undefined,
  options?: {
    maxEdge?: number;
    quality?: number;
  }
): Promise<string | null> {
  const trimmed = String(source || '').trim();
  if (!trimmed) return null;

  const maxEdge = options?.maxEdge ?? MAX_LOCAL_PORTRAIT_DIM;
  const quality = options?.quality ?? 0.9;

  if (trimmed.startsWith('data:image/')) {
    const blob = dataUrlToBlob(trimmed);
    if (blob) {
      const converted = await encodeBlobToJpegDataUrl(blob, maxEdge, quality);
      if (converted) return converted;
    }
    return trimmed;
  }

  const supabaseTarget = extractSupabaseStorageTarget(trimmed);
  const client = getSupabaseClient();

  if (supabaseTarget && client) {
    try {
      const { data, error } = await client.storage
        .from(supabaseTarget.bucket)
        .download(supabaseTarget.path);
      if (!error && data) {
        const converted = await encodeBlobToJpegDataUrl(data, maxEdge, quality);
        if (converted) return converted;
      }
    } catch {
      // Fall back to authenticated/public fetch below
    }
  }

  try {
    let res = await fetch(trimmed);
    if (!res.ok && supabaseTarget && client) {
      const { data: sessionData } = await client.auth
        .getSession()
        .catch(() => ({ data: { session: null } }));
      const token = sessionData?.session?.access_token;
      if (token) {
        res = await fetch(trimmed, {
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    }
    if (res.ok) {
      const blob = await res.blob();
      if (blob.size > 0) {
        const converted = await encodeBlobToJpegDataUrl(blob, maxEdge, quality);
        if (converted) return converted;
      }
    }
  } catch {
    // Fall back to CORS Image + canvas below
  }

  return await loadCrossOriginImageToJpegDataUrl(trimmed, maxEdge, quality);
}

function sanitizePathSegment(value: string, fallback: string): string {
  const clean = value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return clean || fallback;
}

async function uploadBlobToUserSoulAssets(
  relativePath: string,
  blob: Blob,
  contentType: string
): Promise<string | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data } = await client.auth.getUser().catch(() => ({ data: { user: null } }));
  const uid = data?.user?.id;
  if (!uid) return null;

  const cleanRel = relativePath.replace(/^\/+/, '');
  const userScopedPath = cleanRel.startsWith(`${uid}/`) ? cleanRel : `${uid}/${cleanRel}`;
  return await uploadSoulAssetAtPath(client, userScopedPath, blob, {
    contentType,
    cacheControl: '31536000',
  });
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
    const publicUrl = await uploadBlobToUserSoulAssets(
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
 * Compresses a contextual chat photo data-URL to lightweight WebP (< 180 KB, max 1024px)
 * and uploads it into `soul-assets/{userId}/{soulId}/chat/`, falling back locally when signed out.
 */
export async function uploadChatPhotoToStorage(
  dataUrl: string,
  soulId: string,
  messageId?: string
): Promise<PortraitUploadResult> {
  const safeSoulId = sanitizePathSegment(soulId || 'soul', 'soul');
  const safeMsgId = sanitizePathSegment(messageId || 'msg', 'msg');

  let blob: Blob | null = null;
  let mimeType: string = 'image/png';
  let ext = 'png';
  let width: number | undefined;
  let height: number | undefined;

  try {
    const compressed = await compressPortraitToBlob(dataUrl);
    blob = compressed.blob;
    mimeType = compressed.mimeType;
    ext = compressed.ext;
    width = compressed.width;
    height = compressed.height;
  } catch {
    blob = dataUrlToBlob(dataUrl);
    if (blob?.type) {
      mimeType = blob.type;
      ext = mimeType.includes('jpeg') ? 'jpg' : mimeType.includes('webp') ? 'webp' : 'png';
    }
  }

  if (!blob) {
    throw new Error('Could not decode generated chat photo.');
  }

  const relativePath = `${safeSoulId}/chat/${safeMsgId}_${Date.now()}.${ext}`;
  try {
    const publicUrl = await uploadBlobToUserSoulAssets(relativePath, blob, mimeType);
    if (publicUrl) {
      return {
        url: publicUrl,
        storage: 'supabase',
        width,
        height,
        bytes: blob.size,
        mimeType,
      };
    }
  } catch {
    // Fall back cleanly to compressed local data URL
  }

  const fallbackUrl = await blobToDataUrl(blob);
  return {
    url: fallbackUrl,
    storage: 'local',
    width,
    height,
    bytes: blob.size,
    mimeType,
  };
}

/**
 * Compresses a generated base64/data-URL portrait (e.g. from Cloudflare Workers AI) to lightweight
 * WebP (< 180 KB, max 1024px) and uploads it directly into the user's `soul-assets` Supabase Storage folder.
 */
export async function uploadPortraitDataUrl(
  dataUrl: string,
  options?: {
    soulId?: string;
  }
): Promise<PortraitUploadResult> {
  const safeSoulId = sanitizePathSegment(options?.soulId || 'soul', 'soul');

  let blob: Blob | null = null;
  let mimeType: string = 'image/png';
  let ext = 'png';
  let width: number | undefined;
  let height: number | undefined;

  try {
    const compressed = await compressPortraitToBlob(dataUrl);
    blob = compressed.blob;
    mimeType = compressed.mimeType;
    ext = compressed.ext;
    width = compressed.width;
    height = compressed.height;
  } catch {
    blob = dataUrlToBlob(dataUrl);
    if (blob?.type) {
      mimeType = blob.type;
      ext = mimeType.includes('jpeg') ? 'jpg' : mimeType.includes('webp') ? 'webp' : 'png';
    }
  }

  if (!blob) {
    throw new Error('Could not decode generated portrait image.');
  }

  const relativePath = `portraits/${safeSoulId}_${Date.now()}.${ext}`;
  try {
    const publicUrl = await uploadBlobToUserSoulAssets(relativePath, blob, mimeType);
    if (publicUrl) {
      return {
        url: publicUrl,
        storage: 'supabase',
        width,
        height,
        bytes: blob.size,
        mimeType,
      };
    }
  } catch {
    // Storage unreachable or signed out: fall back cleanly to local compressed data URL
  }

  const fallbackUrl = await blobToDataUrl(blob);
  return {
    url: fallbackUrl,
    storage: 'local',
    width,
    height,
    bytes: blob.size,
    mimeType,
  };
}

export interface QuadrantCropRect {
  angle: AnchorAngle;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export function compute2x2QuadrantRects(width: number, height: number): QuadrantCropRect[] {
  const safeW = Math.max(2, Math.round(width));
  const safeH = Math.max(2, Math.round(height));
  const halfW = Math.floor(safeW / 2);
  const halfH = Math.floor(safeH / 2);

  return [
    { angle: 'front', sx: 0, sy: 0, sw: halfW, sh: halfH },
    { angle: 'left', sx: halfW, sy: 0, sw: safeW - halfW, sh: halfH },
    { angle: 'right', sx: 0, sy: halfH, sw: halfW, sh: safeH - halfH },
    { angle: 'back', sx: halfW, sy: halfH, sw: safeW - halfW, sh: safeH - halfH },
  ];
}

export interface TurnaroundQuadrantCrop {
  blob: Blob;
  dataUrl: string;
  mimeType: string;
}

const RECT_TO_QUADRANT: Record<AnchorAngle, TurnaroundQuadrantId> = {
  front: 'tl',
  left: 'tr',
  right: 'bl',
  back: 'br',
};

/**
 * Slices a 2x2 turnaround image into 4 quadrant crops keyed by canvas position (`tl`, `tr`, `bl`, `br`).
 */
export async function extract2x2TurnaroundQuadrants(
  fileOrSource: File | Blob | string
): Promise<Record<TurnaroundQuadrantId, TurnaroundQuadrantCrop>> {
  if (fileOrSource instanceof File) {
    const check = isSupportedPortraitFile(fileOrSource);
    if (!check.valid) {
      throw new Error(check.reason || 'Unsupported turnaround sheet file.');
    }
  }

  const sourceBlob =
    typeof fileOrSource === 'string' ? dataUrlToBlob(fileOrSource) : fileOrSource;
  if (!sourceBlob) {
    throw new Error('Could not read 2x2 turnaround sheet image.');
  }

  const loaded = await loadImageElementFromBlob(sourceBlob);
  try {
    if (loaded.width < 64 || loaded.height < 64) {
      throw new Error('Turnaround sheet image is too small (minimum 64x64 pixels).');
    }

    const rects = compute2x2QuadrantRects(loaded.width, loaded.height);
    const out = {} as Record<TurnaroundQuadrantId, TurnaroundQuadrantCrop>;

    for (const rect of rects) {
      const target = computeScaledDimensions(rect.sw, rect.sh, MAX_LOCAL_PORTRAIT_DIM);
      const canvas = document.createElement('canvas');
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('2D canvas unavailable for cropping turnaround sheet.');
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        loaded.source,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        0,
        0,
        target.width,
        target.height
      );

      const encoded =
        (await encodeCanvasToBlob(canvas, 'image/webp', LOCAL_PORTRAIT_QUALITY)) ||
        (await encodeCanvasToBlob(canvas, 'image/jpeg', LOCAL_PORTRAIT_QUALITY));
      if (!encoded) {
        throw new Error(`Could not encode ${rect.angle} anchor quadrant.`);
      }
      const compressed = await compressPortraitToBlob(encoded);
      const dataUrl = await blobToDataUrl(compressed.blob);
      const quadrantId = RECT_TO_QUADRANT[rect.angle];
      out[quadrantId] = {
        blob: compressed.blob,
        dataUrl,
        mimeType: compressed.mimeType,
      };
    }

    return out;
  } finally {
    loaded.cleanup();
  }
}

/**
 * Auto-crops a 2x2 character turnaround sheet into 4 quadrants:
 * Top-Left -> front, Top-Right -> left, Bottom-Left -> right, Bottom-Right -> back.
 */
export async function split2x2TurnaroundSheet(
  fileOrSource: File | Blob | string
): Promise<Record<AnchorAngle, TurnaroundQuadrantCrop>> {
  const byQuadrant = await extract2x2TurnaroundQuadrants(fileOrSource);
  return resolveAnchorsFromTurnaroundMap(byQuadrant, DEFAULT_TURNAROUND_ASSIGNMENTS);
}

/**
 * Compresses and uploads a torso-up visual anchor view to
 * `soul-assets/{userId}/{soulId}/anchors/{angle}_{timestamp}.{ext}`,
 * falling back cleanly to a local compressed data URL when signed out or offline.
 */
export async function uploadSoulAnchorImage(
  input: File | Blob | string,
  options: {
    soulId: string;
    angle: AnchorAngle;
  }
): Promise<PortraitUploadResult> {
  if (input instanceof File) {
    const check = isSupportedPortraitFile(input);
    if (!check.valid) {
      throw new Error(check.reason || 'Unsupported anchor image file.');
    }
  }

  const safeSoulId = sanitizePathSegment(options.soulId || 'soul', 'soul');
  let blob: Blob | null = null;
  let mimeType = 'image/webp';
  let ext = 'webp';
  let width: number | undefined;
  let height: number | undefined;

  try {
    const compressed = await compressPortraitToBlob(input);
    blob = compressed.blob;
    mimeType = compressed.mimeType;
    ext = compressed.ext;
    width = compressed.width;
    height = compressed.height;
  } catch {
    blob = typeof input === 'string' ? dataUrlToBlob(input) : input;
    if (blob?.type) {
      mimeType = blob.type;
      ext = mimeType.includes('jpeg') ? 'jpg' : mimeType.includes('webp') ? 'webp' : 'png';
    }
  }

  if (!blob) {
    throw new Error('Could not process anchor image.');
  }

  const relativePath = `${safeSoulId}/anchors/${options.angle}_${Date.now()}.${ext}`;
  try {
    const publicUrl = await uploadBlobToUserSoulAssets(relativePath, blob, mimeType);
    if (publicUrl) {
      return {
        url: publicUrl,
        storage: 'supabase',
        width,
        height,
        bytes: blob.size,
        mimeType,
      };
    }
  } catch {
    // Storage unreachable or offline: preserve local compressed fallback
  }

  const fallbackUrl = await blobToDataUrl(blob);
  return {
    url: fallbackUrl,
    storage: 'local',
    width,
    height,
    bytes: blob.size,
    mimeType,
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
    const publicUrl = await uploadBlobToUserSoulAssets(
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
  if (cfgPortrait.startsWith('data:image/') || avatar.startsWith('data:image/')) {
    return true;
  }
  const anchors = soul.avatarConfig?.anchors;
  if (anchors && typeof anchors === 'object') {
    for (const val of Object.values(anchors)) {
      if (typeof val === 'string' && val.startsWith('data:image/')) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Automatically scrubs legacy inline `data:image/` portrait and anchor strings from an existing Soul record
 * by compressing on an offscreen canvas (< 180 KB WebP) and uploading to `soul-assets`,
 * returning the updated Soul with its public Storage HTTPS URLs.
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

  const legacyAnchors = soul.avatarConfig?.anchors;
  const hasLegacyAnchor = Boolean(
    legacyAnchors &&
      Object.values(legacyAnchors).some(
        (v) => typeof v === 'string' && v.trim().startsWith('data:image/')
      )
  );

  if (!legacySource && !hasLegacyAnchor) {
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

  let migrated = false;
  let nextAvatarUrl = soul.avatarUrl;
  let nextPortraitUrl = soul.avatarConfig.portraitUrl;
  let publicUrl: string | undefined;

  if (legacySource) {
    const compressed = await compressPortraitToBlob(legacySource);
    const safeSoulId = sanitizePathSegment(soul.id, 'soul');
    const relativePath = `portraits/${safeSoulId}_${Date.now()}.${compressed.ext}`;
    const uploaded = await uploadBlobToUserSoulAssets(
      relativePath,
      compressed.blob,
      compressed.mimeType
    );
    if (uploaded) {
      publicUrl = uploaded;
      nextAvatarUrl = rootAvatar.startsWith('data:image/') || !rootAvatar ? uploaded : soul.avatarUrl;
      nextPortraitUrl =
        cfgPortrait.startsWith('data:image/') || !cfgPortrait
          ? uploaded
          : soul.avatarConfig.portraitUrl;
      migrated = true;
    }
  }

  let nextAnchors = soul.avatarConfig.anchors ? { ...soul.avatarConfig.anchors } : undefined;
  if (hasLegacyAnchor && nextAnchors) {
    for (const angle of ['front', 'left', 'right', 'back'] as const) {
      const val = nextAnchors[angle];
      if (typeof val === 'string' && val.trim().startsWith('data:image/')) {
        try {
          const uploadedAnchor = await uploadSoulAnchorImage(val, { soulId: soul.id, angle });
          if (uploadedAnchor.storage === 'supabase' && uploadedAnchor.url) {
            nextAnchors[angle] = uploadedAnchor.url;
            migrated = true;
          }
        } catch {
          // keep best-effort per anchor
        }
      }
    }
  }

  if (!migrated) {
    return { soul, migrated: false };
  }

  const nextSoul: Soul = {
    ...soul,
    avatarUrl: nextAvatarUrl,
    avatarConfig: {
      ...soul.avatarConfig,
      portraitUrl: nextPortraitUrl,
      ...(nextAnchors ? { anchors: nextAnchors } : {}),
    },
  };

  return { soul: nextSoul, migrated: true, publicUrl };
}
