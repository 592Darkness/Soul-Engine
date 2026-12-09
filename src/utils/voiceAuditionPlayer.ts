import { base64Pcm16ToFloat32 } from './liveAudio';
import { previewVoiceSample, type VoicePreviewResult } from '../services/geminiClient';
import { getVoiceMeta, normalizeCoreVoice } from '../constants/geminiVoices';

export interface VoiceAuditionState {
  playingVoiceId: string | null;
  loadingVoiceId: string | null;
  error: string | null;
}

export type AuditionStateListener = (state: VoiceAuditionState) => void;

class VoiceAuditionPlayer {
  private audioCtx: AudioContext | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  private activeAbortController: AbortController | null = null;
  private currentVoiceId: string | null = null;
  private isLoading = false;
  private lastError: string | null = null;
  private listeners = new Set<AuditionStateListener>();
  private previewCache = new Map<string, VoicePreviewResult>();

  private getAudioContext(): AudioContext {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      const AudioContextClass =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AudioContextClass();
    }
    return this.audioCtx;
  }

  public subscribe(listener: AuditionStateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    const state = this.getState();
    for (const l of this.listeners) {
      try {
        l(state);
      } catch {
        // ignore listener errors
      }
    }
  }

  public getState(): VoiceAuditionState {
    return {
      playingVoiceId: !this.isLoading ? this.currentVoiceId : null,
      loadingVoiceId: this.isLoading ? this.currentVoiceId : null,
      error: this.lastError,
    };
  }

  public stop(): void {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    if (this.currentSource) {
      try {
        this.currentSource.stop();
        this.currentSource.disconnect();
      } catch {
        // already stopped
      }
      this.currentSource = null;
    }
    this.currentVoiceId = null;
    this.isLoading = false;
    this.notify();
  }

  public clearError(): void {
    this.lastError = null;
    this.notify();
  }

  public async play(
    voiceId: string,
    options?: {
      text?: string;
      vocalDelivery?: string;
      voiceStyle?: string;
    }
  ): Promise<void> {
    const normalizedId = normalizeCoreVoice(voiceId);

    // If the same voice is already playing or loading, stop it (toggle off)
    if (this.currentVoiceId === normalizedId) {
      this.stop();
      return;
    }

    // Stop any other active voice preview
    this.stop();

    const voiceMeta = getVoiceMeta(normalizedId);
    const textToSpeak = options?.text?.trim() || voiceMeta.sampleLine;
    const vocalDelivery = options?.vocalDelivery || options?.voiceStyle || '';
    const cacheKey = `${normalizedId}|${vocalDelivery.trim().toLowerCase()}|${(options?.voiceStyle || '').trim().toLowerCase()}|${textToSpeak}`;

    this.currentVoiceId = normalizedId;
    this.isLoading = true;
    this.lastError = null;
    this.notify();

    const controller = new AbortController();
    this.activeAbortController = controller;

    try {
      const ctx = this.getAudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      let res = this.previewCache.get(cacheKey);
      if (!res) {
        res = await previewVoiceSample({
          voiceName: normalizedId,
          text: textToSpeak,
          vocalDelivery,
          voiceStyle: options?.voiceStyle,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          if (this.previewCache.size >= 24) {
            const oldest = this.previewCache.keys().next().value;
            if (oldest) this.previewCache.delete(oldest);
          }
          this.previewCache.set(cacheKey, res);
        }
      }

      if (controller.signal.aborted) return;

      let audioBuffer: AudioBuffer;

      if (res.rawPcmBase64) {
        const float32 = base64Pcm16ToFloat32(res.rawPcmBase64);
        audioBuffer = ctx.createBuffer(1, float32.length, res.sampleRate || 24000);
        audioBuffer.getChannelData(0).set(float32);
      } else {
        const binary = atob(res.audioBase64);
        const len = binary.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
      }

      if (controller.signal.aborted) return;

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);

      source.onended = () => {
        if (this.currentSource === source) {
          this.currentSource = null;
          this.currentVoiceId = null;
          this.isLoading = false;
          this.notify();
        }
      };

      this.currentSource = source;
      this.isLoading = false;
      this.notify();

      source.start(0);
    } catch (err) {
      if (!controller.signal.aborted) {
        this.lastError = (err as Error).message || 'Failed to play voice preview.';
        this.currentVoiceId = null;
        this.isLoading = false;
        this.notify();
      }
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }
}

// Module-level singleton instance for persistent playback across components
export const voiceAuditionPlayer = new VoiceAuditionPlayer();
