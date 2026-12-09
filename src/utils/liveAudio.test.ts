import test from 'node:test';
import assert from 'node:assert/strict';
import { base64Pcm16ToFloat32, float32ToPcm16Base64 } from './liveAudio';

test('float32ToPcm16Base64 and base64Pcm16ToFloat32 round-trip mono PCM accurately', () => {
  const samples = new Float32Array([0, 0.5, -0.5, 0.99, -0.99]);
  const b64 = float32ToPcm16Base64(samples, 16000, 16000);
  assert.ok(b64.length > 0);
  const decoded = base64Pcm16ToFloat32(b64);
  assert.equal(decoded.length, samples.length);
  for (let i = 0; i < samples.length; i++) {
    assert.ok(Math.abs(decoded[i] - samples[i]) < 0.002);
  }
});

test('float32ToPcm16Base64 downsamples 48kHz audio cleanly to 16kHz', () => {
  const input48k = new Float32Array(480); // 10ms at 48kHz
  for (let i = 0; i < input48k.length; i++) {
    input48k[i] = Math.sin((i / 480) * Math.PI * 2);
  }
  const b64 = float32ToPcm16Base64(input48k, 48000, 16000);
  const decoded = base64Pcm16ToFloat32(b64);
  assert.equal(decoded.length, 160); // 10ms at 16kHz
});
