import type { GoogleGenAI } from '@google/genai';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeCoreVoice } from '../constants/geminiVoices';
import { executeLockedVoiceTtsWithFallback } from './ttsModelFallback';

export const SOUL_ASSETS_BUCKET = 'soul-assets';

export function ensureWavBuffer(
  base64Data: string,
  sampleRate = 24000
): { buffer: Buffer; rawPcmBase64: string; mimeType: string; durationSec: number } {
  const rawBuf = Buffer.from(base64Data, 'base64');
  let wavBuf: Buffer;
  let rawPcmBase64 = base64Data;

  if (rawBuf.length >= 44 && rawBuf.subarray(0, 4).toString('ascii') === 'RIFF') {
    wavBuf = rawBuf;
    rawPcmBase64 = rawBuf.subarray(44).toString('base64');
  } else {
    const header = Buffer.alloc(44);
    const dataLen = rawBuf.length;
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + dataLen, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(dataLen, 40);
    wavBuf = Buffer.concat([header, rawBuf]);
  }

  const pcmBytes = Math.max(0, wavBuf.length - 44);
  const durationSec = Math.round((pcmBytes / (sampleRate * 2)) * 10) / 10;

  return {
    buffer: wavBuf,
    rawPcmBase64,
    mimeType: 'audio/wav',
    durationSec,
  };
}

export function buildTtsStylePrompt(params: {
  voiceStyle?: string;
  vocalDelivery?: string;
  clonedVoiceProfile?: string;
  voiceLanguage?: string;
}): string {
  const parts = [
    params.vocalDelivery?.trim(),
    params.voiceStyle?.trim(),
    params.clonedVoiceProfile?.trim(),
    params.voiceLanguage && params.voiceLanguage !== 'en-US'
      ? `Spoken language: ${params.voiceLanguage}`
      : '',
  ].filter(Boolean);
  return Array.from(new Set(parts)).join('. ');
}

export async function synthesizeLockedVoiceWav(params: {
  ttsAi: GoogleGenAI;
  text: string;
  voiceName?: string;
  voiceStyle?: string;
  vocalDelivery?: string;
  clonedVoiceProfile?: string;
  voiceLanguage?: string;
  preferredModel?: string;
  signal?: AbortSignal;
}): Promise<{
  wavBuffer: Buffer;
  audioBase64: string;
  rawPcmBase64: string;
  mimeType: string;
  sampleRate: number;
  durationSec: number;
  voiceName: string;
  modelUsed: string;
}> {
  const spokenText = params.text.replace(/\s+/g, ' ').trim().slice(0, 1800);
  const chosenVoice = normalizeCoreVoice(params.voiceName);
  const combinedStyle = buildTtsStylePrompt({
    voiceStyle: params.voiceStyle,
    vocalDelivery: params.vocalDelivery,
    clonedVoiceProfile: params.clonedVoiceProfile,
    voiceLanguage: params.voiceLanguage,
  });

  const synthResult = await executeLockedVoiceTtsWithFallback(
    {
      voiceName: chosenVoice,
      speechStyle: combinedStyle || undefined,
      spokenText,
      preferredModel:
        typeof params.preferredModel === 'string' && params.preferredModel.trim()
          ? params.preferredModel.trim()
          : undefined,
    },
    async ({ model: chosenModel, voiceName: lockedVoice, speechStyle, spokenText: promptText }) => {
      const timeoutSignal = AbortSignal.timeout(25_000);
      const requestSignal =
        params.signal && AbortSignal.any
          ? AbortSignal.any([params.signal, timeoutSignal])
          : timeoutSignal;

      return params.ttsAi.models.generateContent({
        model: chosenModel,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: promptText,
                ...(speechStyle ? { speechMetadata: { style: speechStyle } } : {}),
              },
            ],
          },
        ],
        config: {
          abortSignal: requestSignal,
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: lockedVoice },
            },
          },
        },
      });
    },
    (resp) => Boolean(resp?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data),
    { signal: params.signal }
  );

  const candidate = synthResult.response?.candidates?.[0];
  const part = candidate?.content?.parts?.[0];
  const base64Audio = part?.inlineData?.data;
  if (!base64Audio) {
    throw new Error(
      `TTS generation failed (finishReason=${candidate?.finishReason || 'unknown'}).`
    );
  }

  const { buffer, rawPcmBase64, mimeType, durationSec } = ensureWavBuffer(base64Audio, 24000);
  return {
    wavBuffer: buffer,
    audioBase64: buffer.toString('base64'),
    rawPcmBase64,
    mimeType,
    sampleRate: 24000,
    durationSec,
    voiceName: synthResult.voiceName,
    modelUsed: synthResult.modelUsed,
  };
}

export async function uploadVoiceNoteWavToSupabaseStorage(params: {
  supabaseAdmin: SupabaseClient;
  wavBuffer: Buffer;
  soulId: string;
  userId?: string;
  fileKey?: string;
}): Promise<string | null> {
  try {
    const safeUser = params.userId ? params.userId.replace(/[^a-zA-Z0-9._-]/g, '') : '';
    const safeSoul = params.soulId.replace(/[^a-zA-Z0-9._-]/g, '') || 'soul';
    const safeKey = (params.fileKey || String(Date.now())).replace(/[^a-zA-Z0-9._-]/g, '');
    const storagePath = safeUser
      ? `${safeUser}/voice-notes/${safeSoul}/${safeKey}.wav`
      : `voice-notes/${safeSoul}/${safeKey}.wav`;

    const { error } = await params.supabaseAdmin.storage
      .from(SOUL_ASSETS_BUCKET)
      .upload(storagePath, params.wavBuffer, {
        contentType: 'audio/wav',
        upsert: true,
        cacheControl: '31536000',
      });

    if (error) {
      console.warn('[ServerVoice] Storage upload failed:', error.message);
      return null;
    }

    const { data: pub } = params.supabaseAdmin.storage
      .from(SOUL_ASSETS_BUCKET)
      .getPublicUrl(storagePath);

    return pub?.publicUrl || null;
  } catch (err) {
    console.warn(
      '[ServerVoice] Storage upload error:',
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}
