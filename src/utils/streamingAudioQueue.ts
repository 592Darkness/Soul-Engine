/**
 * Streaming PCM audio queue powered by Gemini 3.8 TTS SSE chunk streaming and
 * Web Audio gapless AudioBufferSourceNode scheduling.
 *
 * - Plays incoming 24kHz PCM chunks immediately as they generate (zero full-sentence buffering wait).
 * - Preserves exact selected Soul voiceName, voiceStyle, vocalDelivery, emotive/cloned profile, and language.
 * - Zero Chrome / Web Speech API fallback: errors surface directly via status callback for inline Retry.
 */

import { streamSoulVoice } from '../services/geminiClient';
import { base64Pcm16ToFloat32 } from './liveAudio';
import { sanitizeSpokenText, splitIntoSpokenSentences } from './spokenTextSanitizer';

export type StreamingQueueState = 'idle' | 'synthesizing' | 'buffering' | 'playing' | 'error';

export interface StreamingQueueVoiceConfig {
  voiceName: string;
  voiceStyle: string;
  vocalDelivery?: string;
  emotive?: boolean;
  clonedVoiceProfile?: string;
  voiceLanguage?: string;
}

export interface StreamingQueueStatusInfo {
  state: StreamingQueueState;
  currentSentenceIndex: number;
  totalSentences: number;
  currentSentenceText?: string;
  errorMessage?: string;
}

interface CachedSentencePcm {
  samples: Float32Array;
  sampleRate: number;
}

class PcmLruCache {
  private readonly maxEntries = 60;
  private readonly map = new Map<string, CachedSentencePcm>();

  public buildKey(cfg: StreamingQueueVoiceConfig, cleanText: string): string {
    return [
      cfg.voiceName.trim().toLowerCase(),
      (cfg.vocalDelivery || cfg.voiceStyle || '').trim().toLowerCase(),
      (cfg.clonedVoiceProfile || '').trim().toLowerCase(),
      (cfg.voiceLanguage || 'en-US').trim().toLowerCase(),
      cleanText.trim(),
    ].join('|');
  }

  public get(key: string): CachedSentencePcm | undefined {
    const val = this.map.get(key);
    if (!val) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  public set(key: string, val: CachedSentencePcm): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest) this.map.delete(oldest);
    }
    this.map.set(key, val);
  }
}

const pcmLruCache = new PcmLruCache();

function concatFloat32Arrays(chunks: Float32Array[]): Float32Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

export class StreamingAudioQueue {
  private voiceConfig: StreamingQueueVoiceConfig | null = null;
  private state: StreamingQueueState = 'idle';

  private sentences: string[] = [];
  private nextSentenceToStream = 0;
  private currentPlayIndex = 0;

  private rawStreamBuffer = '';
  private lastProcessedCleanPos = 0;
  private isStreamFinalized = false;

  private audioCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private analyserTimeData: Uint8Array<ArrayBuffer> | null = null;
  private smoothedSpeakingRms = 0;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();

  private pumpRunning = false;
  private streamFailed = false;
  private sessionAbortController: AbortController = new AbortController();
  private onStatusChangeCallback: ((info: StreamingQueueStatusInfo) => void) | null = null;

  constructor(onStatusChange?: (info: StreamingQueueStatusInfo) => void) {
    if (onStatusChange) {
      this.onStatusChangeCallback = onStatusChange;
    }
  }

  public setStatusCallback(cb: (info: StreamingQueueStatusInfo) => void): void {
    this.onStatusChangeCallback = cb;
  }

  private getAudioContext(): AudioContext {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      const AudioContextClass =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      try {
        this.audioCtx = new AudioContextClass({ sampleRate: 24000 });
      } catch {
        this.audioCtx = new AudioContextClass();
      }
      this.masterGain = null;
      this.analyserNode = null;
      this.analyserTimeData = null;
    }
    return this.audioCtx;
  }

  private getOutputChain(ctx: AudioContext): GainNode {
    if (!this.masterGain || !this.analyserNode || this.masterGain.context !== ctx) {
      const gain = ctx.createGain();
      gain.gain.value = 1;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      gain.connect(analyser);
      analyser.connect(ctx.destination);
      this.masterGain = gain;
      this.analyserNode = analyser;
      this.analyserTimeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    }
    return this.masterGain;
  }

  /**
   * Returns real-time smoothed RMS amplitude (0..1) from the 24 kHz Web Audio TTS pipeline.
   */
  public getSpeakingLevel(): number {
    if (
      !this.analyserNode ||
      !this.analyserTimeData ||
      !this.audioCtx ||
      this.audioCtx.state !== 'running' ||
      (this.state !== 'playing' && this.activeSources.size === 0)
    ) {
      this.smoothedSpeakingRms *= 0.72;
      if (this.smoothedSpeakingRms < 0.005) this.smoothedSpeakingRms = 0;
      return this.smoothedSpeakingRms;
    }

    this.analyserNode.getByteTimeDomainData(this.analyserTimeData);
    let sumSq = 0;
    const len = this.analyserTimeData.length;
    for (let i = 0; i < len; i += 1) {
      const centered = (this.analyserTimeData[i] - 128) / 128;
      sumSq += centered * centered;
    }
    const rawRms = Math.sqrt(sumSq / len);
    const normalized = Math.min(1, Math.max(0, (rawRms - 0.012) * 5.4));
    const coeff = normalized > this.smoothedSpeakingRms ? 0.42 : 0.2;
    this.smoothedSpeakingRms += (normalized - this.smoothedSpeakingRms) * coeff;
    return this.smoothedSpeakingRms;
  }

  /**
   * Synchronously unlocks Web Audio on a user gesture (tap/click) so mobile & desktop
   * browsers permit gapless PCM playback as soon as the first stream chunk arrives.
   */
  public unlockAudio(): void {
    if (typeof window === 'undefined') return;
    try {
      const ctx = this.getAudioContext();
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      const silent = ctx.createBuffer(1, 1, 24000);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore unlock errors when AudioContext isn't available (e.g. tests)
    }
  }

  private notifyStatus(extraError?: string): void {
    if (!this.onStatusChangeCallback) return;
    this.onStatusChangeCallback({
      state: this.state,
      currentSentenceIndex: this.currentPlayIndex,
      totalSentences: this.sentences.length,
      currentSentenceText: this.sentences[this.currentPlayIndex] || '',
      errorMessage: extraError,
    });
  }

  public startSession(voiceConfig: StreamingQueueVoiceConfig): void {
    this.stop();
    this.voiceConfig = voiceConfig;
    this.sessionAbortController = new AbortController();
    this.state = 'synthesizing';
    this.sentences = [];
    this.nextSentenceToStream = 0;
    this.currentPlayIndex = 0;
    this.rawStreamBuffer = '';
    this.lastProcessedCleanPos = 0;
    this.isStreamFinalized = false;
    this.streamFailed = false;
    this.notifyStatus();
  }

  public onStreamChunk(partialText: string): void {
    if (this.sessionAbortController.signal.aborted || this.streamFailed) return;
    this.rawStreamBuffer = partialText;

    const cleanBuffer = sanitizeSpokenText(this.rawStreamBuffer);
    const boundaryRegex = /[.!?]\s+|\n+/g;
    boundaryRegex.lastIndex = this.lastProcessedCleanPos;

    let match: RegExpExecArray | null;
    let cutPos = -1;

    while ((match = boundaryRegex.exec(cleanBuffer)) !== null) {
      cutPos = match.index + match[0].length;
    }

    if (cutPos > this.lastProcessedCleanPos) {
      const newChunk = cleanBuffer.slice(this.lastProcessedCleanPos, cutPos);
      this.lastProcessedCleanPos = cutPos;

      const newSentences = splitIntoSpokenSentences(newChunk);
      for (const sent of newSentences) {
        this.addSentence(sent);
      }
    }
  }

  public onStreamEnd(finalText?: string): void {
    if (this.sessionAbortController.signal.aborted || this.streamFailed) return;
    this.isStreamFinalized = true;

    const fullText = finalText !== undefined ? finalText : this.rawStreamBuffer;
    const cleanFull = sanitizeSpokenText(fullText);

    if (cleanFull.length > this.lastProcessedCleanPos) {
      const remainder = cleanFull.slice(this.lastProcessedCleanPos);
      this.lastProcessedCleanPos = cleanFull.length;
      const remainingSentences = splitIntoSpokenSentences(remainder);
      for (const sent of remainingSentences) {
        this.addSentence(sent);
      }
    }

    if (this.sentences.length === 0) {
      this.stop();
    } else {
      void this.ensurePumpRunning();
    }
  }

  public playFullText(text: string, voiceConfig: StreamingQueueVoiceConfig): void {
    this.unlockAudio();
    this.startSession(voiceConfig);
    const parsedSentences = splitIntoSpokenSentences(text);
    if (parsedSentences.length === 0) {
      this.stop();
      return;
    }

    for (const sent of parsedSentences) {
      const clean = sanitizeSpokenText(sent);
      if (clean && clean.length >= 2) {
        this.sentences.push(clean);
      }
    }
    this.isStreamFinalized = true;

    if (this.sentences.length === 0) {
      this.stop();
      return;
    }

    void this.ensurePumpRunning();
  }

  private addSentence(rawSentence: string): void {
    const clean = sanitizeSpokenText(rawSentence);
    if (!clean || clean.length < 2) return;
    this.sentences.push(clean);
    void this.ensurePumpRunning();
  }

  private schedulePcmSamples(
    samples: Float32Array,
    sampleRate: number,
    sentenceIndex: number
  ): void {
    if (this.sessionAbortController.signal.aborted || samples.length === 0) return;

    const ctx = this.getAudioContext();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.getOutputChain(ctx));

    const now = ctx.currentTime;
    if (this.nextStartTime < now + 0.015) {
      this.nextStartTime = now + 0.025;
    }
    const scheduledAt = this.nextStartTime;
    this.nextStartTime += buffer.duration;

    this.activeSources.add(source);

    source.onended = () => {
      this.activeSources.delete(source);
      if (this.sessionAbortController.signal.aborted || this.streamFailed) return;

      if (
        this.activeSources.size === 0 &&
        !this.pumpRunning &&
        this.isStreamFinalized &&
        this.nextSentenceToStream >= this.sentences.length
      ) {
        this.state = 'idle';
        this.notifyStatus();
      }
    };

    this.currentPlayIndex = sentenceIndex;
    if (this.state !== 'playing') {
      this.state = 'playing';
      this.notifyStatus();
    }

    source.start(scheduledAt);
  }

  private async ensurePumpRunning(): Promise<void> {
    if (this.pumpRunning || this.sessionAbortController.signal.aborted || this.streamFailed) {
      return;
    }
    if (!this.voiceConfig) return;

    this.pumpRunning = true;
    const signal = this.sessionAbortController.signal;

    try {
      while (!signal.aborted && !this.streamFailed && this.nextSentenceToStream < this.sentences.length) {
        const idx = this.nextSentenceToStream;
        const text = this.sentences[idx];
        this.currentPlayIndex = idx;

        const cacheKey = pcmLruCache.buildKey(this.voiceConfig, text);
        const cached = pcmLruCache.get(cacheKey);

        if (cached) {
          this.schedulePcmSamples(cached.samples, cached.sampleRate, idx);
          this.nextSentenceToStream += 1;
          continue;
        }

        if (this.activeSources.size === 0 && this.state !== 'playing') {
          this.state = idx === 0 ? 'synthesizing' : 'buffering';
          this.notifyStatus();
        }

        const collectedChunks: Float32Array[] = [];
        let lastRate = 24000;

        await streamSoulVoice({
          text,
          voiceName: this.voiceConfig.voiceName,
          voiceStyle: this.voiceConfig.voiceStyle,
          vocalDelivery: this.voiceConfig.vocalDelivery,
          emotive: this.voiceConfig.emotive,
          clonedVoiceProfile: this.voiceConfig.clonedVoiceProfile,
          voiceLanguage: this.voiceConfig.voiceLanguage,
          signal,
          onChunk: (pcmBase64: string, sampleRate: number) => {
            if (signal.aborted) return;
            const float32 = base64Pcm16ToFloat32(pcmBase64);
            if (float32.length > 0) {
              lastRate = sampleRate || 24000;
              collectedChunks.push(float32);
              this.schedulePcmSamples(float32, lastRate, idx);
            }
          },
        });

        if (signal.aborted) break;

        if (collectedChunks.length > 0) {
          pcmLruCache.set(cacheKey, {
            samples: concatFloat32Arrays(collectedChunks),
            sampleRate: lastRate,
          });
        }

        this.nextSentenceToStream += 1;
      }
    } catch (err) {
      if (!signal.aborted) {
        this.streamFailed = true;
        this.clearActiveAudioNodes();
        this.state = 'error';
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Gemini TTS voice streaming failed.';
        this.notifyStatus(message);
      }
    } finally {
      this.pumpRunning = false;
      if (
        !signal.aborted &&
        !this.streamFailed &&
        this.activeSources.size === 0 &&
        this.isStreamFinalized &&
        this.nextSentenceToStream >= this.sentences.length
      ) {
        this.state = 'idle';
        this.notifyStatus();
      }
    }
  }

  private clearActiveAudioNodes(): void {
    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore already stopped
      }
    }
    this.activeSources.clear();
    if (this.audioCtx) {
      this.nextStartTime = this.audioCtx.currentTime;
    } else {
      this.nextStartTime = 0;
    }
  }

  /**
   * Instantly stops playback and cancels all in-flight TTS streams.
   */
  public stop(): void {
    this.sessionAbortController.abort();
    this.clearActiveAudioNodes();

    this.sentences = [];
    this.nextSentenceToStream = 0;
    this.currentPlayIndex = 0;
    this.lastProcessedCleanPos = 0;
    this.rawStreamBuffer = '';
    this.isStreamFinalized = false;
    this.streamFailed = false;
    this.pumpRunning = false;
    this.smoothedSpeakingRms = 0;
    this.state = 'idle';
    this.notifyStatus();
  }

  public get isPlaying(): boolean {
    return this.state === 'playing';
  }

  public get currentState(): StreamingQueueState {
    return this.state;
  }
}

// Global instance for chat playback
export const streamingAudioQueue = new StreamingAudioQueue();
