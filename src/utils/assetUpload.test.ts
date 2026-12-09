import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_LOCAL_PORTRAIT_DIM,
  MAX_PORTRAIT_COMPRESSED_BYTES,
  computeScaledDimensions,
  dataUrlToBlob,
  hasLegacyBase64Portrait,
  isSupportedPortraitFile,
} from './assetUpload';

test('isSupportedPortraitFile accepts png, jpg, webp and rejects invalid files', () => {
  assert.equal(
    isSupportedPortraitFile({ type: 'image/png', name: 'aria.png', size: 1024 }).valid,
    true
  );
  assert.equal(
    isSupportedPortraitFile({ type: 'image/jpeg', name: 'aria.jpg', size: 2048 }).valid,
    true
  );
  assert.equal(
    isSupportedPortraitFile({ type: 'image/webp', name: 'aria.webp', size: 4096 }).valid,
    true
  );
  assert.equal(
    isSupportedPortraitFile({ type: '', name: 'portrait.JPG', size: 512 }).valid,
    true
  );

  assert.equal(
    isSupportedPortraitFile({ type: 'image/gif', name: 'anim.gif', size: 500 }).valid,
    false
  );
  assert.equal(
    isSupportedPortraitFile({ type: 'text/plain', name: 'notes.txt', size: 100 }).valid,
    false
  );
  assert.equal(
    isSupportedPortraitFile({
      type: 'image/png',
      name: 'huge.png',
      size: 20 * 1024 * 1024,
    }).valid,
    false
  );
});

test('computeScaledDimensions preserves aspect ratio and caps longest edge to 1024px', () => {
  assert.equal(MAX_LOCAL_PORTRAIT_DIM, 1024);
  assert.equal(MAX_PORTRAIT_COMPRESSED_BYTES, 180 * 1024);
  assert.deepEqual(computeScaledDimensions(600, 750), { width: 600, height: 750 });
  assert.deepEqual(computeScaledDimensions(2048, 3072), {
    width: 683,
    height: MAX_LOCAL_PORTRAIT_DIM,
  });
  assert.deepEqual(computeScaledDimensions(4096, 2048), {
    width: MAX_LOCAL_PORTRAIT_DIM,
    height: 512,
  });
});

test('dataUrlToBlob decodes base64 media URLs and hasLegacyBase64Portrait detects inline images', () => {
  const wavBlob = dataUrlToBlob('data:audio/wav;base64,UklGRg==');
  assert.ok(wavBlob);
  assert.equal(wavBlob.type, 'audio/wav');
  assert.equal(wavBlob.size, 4);

  assert.equal(
    hasLegacyBase64Portrait({
      avatarUrl: '',
      avatarConfig: {
        hairColor: '#000',
        skinTone: '#fff',
        eyeColor: '#000',
        outfit: 'knit',
        accessory: 'none',
        room: 'studio',
        expression: 'neutral',
        portraitUrl: 'data:image/png;base64,AAAA',
      },
    }),
    true
  );

  assert.equal(
    hasLegacyBase64Portrait({
      avatarUrl: 'https://cdn.example.com/portraits/aria.webp',
      avatarConfig: {
        hairColor: '#000',
        skinTone: '#fff',
        eyeColor: '#000',
        outfit: 'knit',
        accessory: 'none',
        room: 'studio',
        expression: 'neutral',
        portraitUrl: 'https://cdn.example.com/portraits/aria.webp',
      },
    }),
    false
  );
});
