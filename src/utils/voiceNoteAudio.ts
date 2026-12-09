export type VoiceNotePlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export interface VoiceNotePlaybackSnapshot {
  activeId: string | null;
  status: VoiceNotePlaybackStatus;
  currentTime: number;
  duration: number;
  errorMessage: string | null;
}

interface CachedDecodedAudio {
  buffer: AudioBuffer;
  durationSec: number;
}

const MAX_AUDIO_CACHE_ENTRIES = 40;

function decodeDataUrlToBytes(dataUrl: string): Uint8Array | null {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return null;
  const b64 = dataUrl.slice(commaIdx + 1).trim();
  if (!b64) return null;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

class VoiceNoteAudioController {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private timeDomainBuf: Uint8Array<ArrayBuffer> | null = null;
  private activeSource: AudioBufferSourceNode | null = null;

  private cache = new Map<string, CachedDecodedAudio>();
  private inFlightDecodes = new Map<string, Promise<CachedDecodedAudio>>();

  private activeId: string | null = null;
  private activeSrc: string | null = null;
  private status: VoiceNotePlaybackStatus = 'idle';
  private errorMessage: string | null = null;
  private startedAtCtxTime = 0;
  private offsetSec = 0;
  private durationSec = 0;
  private tickTimer: number | null = null;
  private playSeq = 0;
  private listeners = new Set<(snapshot: VoiceNotePlaybackSnapshot) => void>();

  private ensureContext(): AudioContext {
    if (typeof window === 'undefined') {
      throw new Error('Audio playback is only available in a browser.');
    }
    if (!this.audioCtx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) {
        throw new Error('Web Audio API is not supported on this browser.');
      }
      this.audioCtx = new Ctx();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.65;
      this.analyser.connect(this.audioCtx.destination);
      this.timeDomainBuf = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
    }
    return this.audioCtx;
  }

  private emit() {
    const snap = this.getSnapshot();
    for (const cb of this.listeners) {
      cb(snap);
    }
  }

  public getSnapshot(): VoiceNotePlaybackSnapshot {
    return {
      activeId: this.activeId,
      status: this.status,
      currentTime: this.getCurrentTime(),
      duration: this.durationSec,
      errorMessage: this.errorMessage,
    };
  }

  public subscribe(listener: (snapshot: VoiceNotePlaybackSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getCurrentTime(): number {
    if (this.status === 'playing' && this.audioCtx) {
      const elapsed = Math.max(0, this.audioCtx.currentTime - this.startedAtCtxTime);
      return this.durationSec > 0 ? Math.min(this.durationSec, elapsed) : elapsed;
    }
    return this.offsetSec;
  }

  public getCachedDuration(src: string): number | null {
    return this.cache.get(src)?.durationSec ?? null;
  }

  /**
   * Real-time speaking RMS amplitude [0..1] read from the shared AnalyserNode
   * so the 2.5D Living Portrait Stage animates lips & jaw while a voice note plays.
   */
  public getSpeakingLevel(): number {
    if (this.status !== 'playing' || !this.analyser || !this.timeDomainBuf) {
      return 0;
    }
    this.analyser.getByteTimeDomainData(this.timeDomainBuf);
    let sumSq = 0;
    for (let i = 0; i < this.timeDomainBuf.length; i += 1) {
      const normalized = (this.timeDomainBuf[i] - 128) / 128;
      sumSq += normalized * normalized;
    }
    const rms = Math.sqrt(sumSq / this.timeDomainBuf.length);
    return Math.min(1, rms * 3.8);
  }

  private setCacheEntry(src: string, entry: CachedDecodedAudio) {
    if (this.cache.has(src)) {
      this.cache.delete(src);
    } else if (this.cache.size >= MAX_AUDIO_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(src, entry);
  }

  public async decodeAndCache(src: string): Promise<CachedDecodedAudio> {
    if (!src) throw new Error('No voice-note audio source provided.');

    const existing = this.cache.get(src);
    if (existing) {
      // Touch for LRU
      this.cache.delete(src);
      this.cache.set(src, existing);
      return existing;
    }

    const pending = this.inFlightDecodes.get(src);
    if (pending) return pending;

    const task = (async () => {
      const ctx = this.ensureContext();
      let arrayBuffer: ArrayBuffer;
      if (src.startsWith('data:')) {
        const bytes = decodeDataUrlToBytes(src);
        if (!bytes) throw new Error('Invalid voice-note audio data.');
        arrayBuffer = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer;
      } else {
        const res = await fetch(src);
        if (!res.ok) {
          throw new Error(`Could not load voice note audio (HTTP ${res.status}).`);
        }
        arrayBuffer = await res.arrayBuffer();
      }
      const buffer = await ctx.decodeAudioData(arrayBuffer);
      const entry: CachedDecodedAudio = {
        buffer,
        durationSec: buffer.duration > 0 ? buffer.duration : 0,
      };
      this.setCacheEntry(src, entry);
      return entry;
    })();

    this.inFlightDecodes.set(src, task);
    try {
      return await task;
    } finally {
      this.inFlightDecodes.delete(src);
    }
  }

  private clearTickTimer() {
    if (this.tickTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private startTickTimer() {
    this.clearTickTimer();
    if (typeof window === 'undefined') return;
    this.tickTimer = window.setInterval(() => {
      if (this.status !== 'playing') {
        this.clearTickTimer();
        return;
      }
      this.emit();
    }, 60);
  }

  private detachSource() {
    if (this.activeSource) {
      this.activeSource.onended = null;
      try {
        this.activeSource.stop();
      } catch {
        // already stopped
      }
      try {
        this.activeSource.disconnect();
      } catch {
        // already disconnected
      }
      this.activeSource = null;
    }
  }

  public async play(
    id: string,
    src: string,
    hintDurationSec?: number,
    startOffsetSec?: number
  ): Promise<void> {
    if (!src) {
      this.activeId = id;
      this.activeSrc = null;
      this.status = 'error';
      this.errorMessage = 'Voice-note audio data is missing.';
      this.emit();
      return;
    }

    const seq = ++this.playSeq;
    const isSameClip = this.activeId === id && this.activeSrc === src;
    const desiredOffset =
      typeof startOffsetSec === 'number'
        ? Math.max(0, startOffsetSec)
        : isSameClip && this.status === 'paused'
          ? this.offsetSec
          : 0;

    this.detachSource();
    this.clearTickTimer();

    this.activeId = id;
    this.activeSrc = src;
    this.errorMessage = null;
    this.offsetSec = desiredOffset;
    if (hintDurationSec && hintDurationSec > 0) {
      this.durationSec = hintDurationSec;
    }
    if (!this.cache.has(src)) {
      this.status = 'loading';
      this.emit();
    }

    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const cached = await this.decodeAndCache(src);
      if (seq !== this.playSeq) return;

      const total = cached.durationSec || hintDurationSec || 0;
      const safeOffset = total > 0 && desiredOffset >= total ? 0 : desiredOffset;

      const source = ctx.createBufferSource();
      source.buffer = cached.buffer;
      if (this.analyser) {
        source.connect(this.analyser);
      } else {
        source.connect(ctx.destination);
      }

      this.activeSource = source;
      this.durationSec = total;
      this.offsetSec = safeOffset;
      this.startedAtCtxTime = ctx.currentTime - safeOffset;
      this.status = 'playing';

      source.onended = () => {
        if (this.activeSource !== source || seq !== this.playSeq) return;
        this.activeSource = null;
        this.clearTickTimer();
        this.offsetSec = 0;
        this.status = 'idle';
        this.emit();
      };

      source.start(0, safeOffset);
      this.startTickTimer();
      this.emit();
    } catch (err) {
      if (seq !== this.playSeq) return;
      this.clearTickTimer();
      this.activeSource = null;
      this.status = 'error';
      this.errorMessage =
        err instanceof Error ? err.message : 'Unable to play this voice note.';
      this.emit();
    }
  }

  public pause(id?: string): void {
    if (id && this.activeId !== id) return;
    if (this.status !== 'playing') return;

    this.playSeq += 1;
    this.offsetSec = this.getCurrentTime();
    this.detachSource();
    this.clearTickTimer();
    this.status = 'paused';
    this.emit();
  }

  public async toggle(id: string, src: string, hintDurationSec?: number): Promise<void> {
    if (this.activeId === id && this.status === 'playing') {
      this.pause(id);
      return;
    }
    await this.play(id, src, hintDurationSec);
  }

  public async seek(
    id: string,
    src: string,
    targetTimeSec: number,
    hintDurationSec?: number
  ): Promise<void> {
    const clamped = Math.max(0, targetTimeSec);
    if (this.activeId === id && this.status === 'playing') {
      await this.play(id, src, hintDurationSec, clamped);
      return;
    }
    this.activeId = id;
    this.activeSrc = src;
    this.offsetSec = clamped;
    if (hintDurationSec && hintDurationSec > 0 && !this.durationSec) {
      this.durationSec = hintDurationSec;
    }
    if (this.status === 'idle') {
      this.status = 'paused';
    }
    this.emit();
  }

  public stop(): void {
    this.playSeq += 1;
    this.detachSource();
    this.clearTickTimer();
    this.activeId = null;
    this.activeSrc = null;
    this.offsetSec = 0;
    this.durationSec = 0;
    this.errorMessage = null;
    this.status = 'idle';
    this.emit();
  }
}

export const voiceNoteAudio = new VoiceNoteAudioController();
