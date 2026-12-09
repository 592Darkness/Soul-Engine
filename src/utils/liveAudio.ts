/**
 * Audio encoding/decoding utilities and AudioWorklet processor source for
 * Gemini Multimodal Live calls (16kHz mono Int16 input / 24kHz Int16 output).
 */

export const LIVE_MIC_WORKLET_PROCESSOR_SOURCE = `
class LiveMicPcmProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      // Copy chunk to detach from shared audio ring buffer
      this.port.postMessage(new Float32Array(input[0]));
    }
    return true;
  }
}
registerProcessor('live-mic-pcm-processor', LiveMicPcmProcessor);
`;

export function createLiveMicWorkletUrl(): string {
  const blob = new Blob([LIVE_MIC_WORKLET_PROCESSOR_SOURCE], {
    type: 'application/javascript',
  });
  return URL.createObjectURL(blob);
}

/**
 * Resamples Float32 mono audio from `inputSampleRate` down to `targetSampleRate` (16000Hz),
 * clamps to [-1, 1], converts to signed little-endian 16-bit PCM, and encodes as Base64.
 */
export function float32ToPcm16Base64(
  samples: Float32Array,
  inputSampleRate = 16000,
  targetSampleRate = 16000
): string {
  if (!samples.length) return '';

  let mono = samples;
  if (inputSampleRate > 0 && inputSampleRate !== targetSampleRate) {
    const ratio = inputSampleRate / targetSampleRate;
    const outLen = Math.max(1, Math.floor(samples.length / ratio));
    const resampled = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const srcIdx = i * ratio;
      const idx0 = Math.floor(srcIdx);
      const idx1 = Math.min(samples.length - 1, idx0 + 1);
      const frac = srcIdx - idx0;
      resampled[i] = samples[idx0] * (1 - frac) + samples[idx1] * frac;
    }
    mono = resampled;
  }

  const bytes = new Uint8Array(mono.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < mono.length; i++) {
    const clamped = Math.max(-1, Math.min(1, mono[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(i * 2, int16, true);
  }

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

/**
 * Decodes Base64 little-endian signed 16-bit PCM (24kHz from Gemini Live) into Float32 samples.
 */
export function base64Pcm16ToFloat32(base64: string): Float32Array {
  if (!base64) return new Float32Array(0);
  const binary = atob(base64);
  const byteLen = binary.length;
  const sampleCount = Math.floor(byteLen / 2);
  const bytes = new Uint8Array(sampleCount * 2);
  for (let i = 0; i < sampleCount * 2; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

function clamp01(val: number): number {
  return Math.max(0, Math.min(1, val));
}

function damp(current: number, target: number, lambda: number, deltaSec: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * deltaSec));
}

/**
 * Computes normalized RMS energy [0..1] from time-domain audio PCM float samples [-1..1].
 */
export function computeTimeDomainRms(samples: ArrayLike<number>): number {
  if (!samples || samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return clamp01(rms * 3.4);
}

/**
 * Tracks speech loudness RMS and syllabic peak impulses for voice-reactive portrait animation.
 */
export class SpeechCadenceAnalyzer {
  private prevRms = 0;
  private smoothedRms = 0;
  private syllableImpulse = 0;

  update(rawRms: number, deltaSec: number): {
    rms: number;
    syllable: number;
    isSpeaking: boolean;
  } {
    const clamped = clamp01(rawRms);
    const dt = Math.max(0.001, Math.min(0.1, deltaSec));

    this.smoothedRms = damp(this.smoothedRms, clamped, 14, dt);

    const deltaUp = clamped - this.prevRms;
    this.prevRms = clamped;
    if (deltaUp > 0.06 && clamped > 0.12) {
      this.syllableImpulse = Math.min(1, Math.max(this.syllableImpulse, deltaUp * 3.6 + 0.25));
    } else {
      this.syllableImpulse = damp(this.syllableImpulse, 0, 7.5, dt);
    }

    return {
      rms: this.smoothedRms,
      syllable: this.syllableImpulse,
      isSpeaking: this.smoothedRms > 0.045,
    };
  }

  reset(): void {
    this.prevRms = 0;
    this.smoothedRms = 0;
    this.syllableImpulse = 0;
  }
}

