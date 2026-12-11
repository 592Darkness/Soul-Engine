import type { ChatAttachment } from '../types/soul.ts';

export const ACCEPTED_CHAT_ATTACHMENT_TYPES =
  'image/png,image/jpeg,image/webp,image/gif,application/pdf,.txt,.md,.json,.csv,.ts,.tsx,.js,.jsx,.py,.sql,.html,.css,.yml,.yaml,.xml,.log';

export const MAX_PDF_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENT_CHARS = 24_000;
export const MAX_IMAGE_EDGE_PX = 1600;
export const MAX_CHAT_ATTACHMENTS_PER_MESSAGE = 5;

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'json',
  'csv',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'sql',
  'html',
  'htm',
  'css',
  'yml',
  'yaml',
  'xml',
  'log',
]);

export interface PendingChatAttachment extends ChatAttachment {
  previewDataUrl?: string;
  uploadBlob?: Blob;
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function inferAttachmentKind(file: { name: string; type?: string }): 'image' | 'pdf' | 'text' | 'unsupported' {
  const mime = (file.type || '').toLowerCase();
  const ext = (file.name.split('.').pop() || '').toLowerCase();

  if (
    mime === 'image/png' ||
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    mime === 'image/webp' ||
    mime === 'image/gif' ||
    ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)
  ) {
    return 'image';
  }

  if (mime === 'application/pdf' || ext === 'pdf') {
    return 'pdf';
  }

  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/javascript' ||
    mime === 'application/xml' ||
    TEXT_EXTENSIONS.has(ext)
  ) {
    return 'text';
  }

  return 'unsupported';
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read file contents.'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('File read failed.'));
    reader.readAsDataURL(blob);
  });
}

function stripDataUrlPrefix(dataUrl: string): string {
  const idx = dataUrl.indexOf(',');
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

async function compressRasterImageFile(file: File): Promise<{
  mimeType: string;
  sizeBytes: number;
  dataBase64: string;
  previewDataUrl: string;
  uploadBlob: Blob;
}> {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (file.type === 'image/gif' || ext === 'gif') {
    if (file.size > 6 * 1024 * 1024) {
      throw new Error(`GIF "${file.name}" exceeds the 6 MB limit.`);
    }
    const dataUrl = await readBlobAsDataUrl(file);
    return {
      mimeType: 'image/gif',
      sizeBytes: file.size,
      dataBase64: stripDataUrlPrefix(dataUrl),
      previewDataUrl: dataUrl,
      uploadBlob: file,
    };
  }

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    const dataUrl = await readBlobAsDataUrl(file);
    return {
      mimeType: file.type || 'image/jpeg',
      sizeBytes: file.size,
      dataBase64: stripDataUrlPrefix(dataUrl),
      previewDataUrl: dataUrl,
      uploadBlob: file,
    };
  }

  const rawDataUrl = await readBlobAsDataUrl(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(`Could not decode image "${file.name}".`));
    el.src = rawDataUrl;
  });

  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  const longest = Math.max(width, height, 1);
  const scale = longest > MAX_IMAGE_EDGE_PX ? MAX_IMAGE_EDGE_PX / longest : 1;
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      mimeType: file.type || 'image/jpeg',
      sizeBytes: file.size,
      dataBase64: stripDataUrlPrefix(rawDataUrl),
      previewDataUrl: rawDataUrl,
      uploadBlob: file,
    };
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  const outBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(`Failed to compress "${file.name}".`))),
      'image/jpeg',
      0.85
    );
  });

  const outDataUrl = await readBlobAsDataUrl(outBlob);
  return {
    mimeType: 'image/jpeg',
    sizeBytes: outBlob.size,
    dataBase64: stripDataUrlPrefix(outDataUrl),
    previewDataUrl: outDataUrl,
    uploadBlob: outBlob,
  };
}

export async function processSingleChatAttachment(file: File): Promise<PendingChatAttachment> {
  const id = `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const kind = inferAttachmentKind(file);

  if (kind === 'image') {
    const compressed = await compressRasterImageFile(file);
    return {
      id,
      name: file.name || 'image.jpg',
      mimeType: compressed.mimeType,
      sizeBytes: compressed.sizeBytes,
      dataBase64: compressed.dataBase64,
      previewDataUrl: compressed.previewDataUrl,
      uploadBlob: compressed.uploadBlob,
    };
  }

  if (kind === 'pdf') {
    if (file.size > MAX_PDF_ATTACHMENT_BYTES) {
      throw new Error(`PDF "${file.name}" exceeds the 8 MB size limit.`);
    }
    const dataUrl = await readBlobAsDataUrl(file);
    return {
      id,
      name: file.name || 'document.pdf',
      mimeType: 'application/pdf',
      sizeBytes: file.size,
      dataBase64: stripDataUrlPrefix(dataUrl),
      uploadBlob: file,
    };
  }

  if (kind === 'text') {
    const rawText = await file.text();
    const truncated =
      rawText.length > MAX_TEXT_ATTACHMENT_CHARS
        ? `${rawText.slice(0, MAX_TEXT_ATTACHMENT_CHARS)}\n\n[Truncated to ${MAX_TEXT_ATTACHMENT_CHARS.toLocaleString()} characters]`
        : rawText;
    return {
      id,
      name: file.name || 'document.txt',
      mimeType: file.type || 'text/plain',
      sizeBytes: file.size,
      textContent: truncated,
      uploadBlob: file,
    };
  }

  throw new Error(
    `Unsupported file type for "${file.name}". Supported: PNG, JPEG, WEBP, GIF, PDF, and text/code files.`
  );
}
