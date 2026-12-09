import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSoulNotificationPayload,
  shouldDispatchOutreachNotification,
} from './notifications';

test('buildSoulNotificationPayload formats Soul title, body truncation, avatar icon fallback, and deep-link URL', () => {
  const payload = buildSoulNotificationPayload({
    soul: { id: 'soul-42', name: 'Sora', avatarUrl: 'https://example.com/sora.png' },
    previewText: 'Hey! Just walked past that espresso spot you mentioned and thought of you.',
    messageId: 'msg-9',
  });

  assert.equal(payload.title, 'Sora');
  assert.equal(payload.icon, 'https://example.com/sora.png');
  assert.equal(payload.data.soulId, 'soul-42');
  assert.equal(payload.data.url, '/?soulId=soul-42');
  assert.equal(payload.tag, 'soul-msg-soul-42');

  const videoAvatarFallback = buildSoulNotificationPayload({
    soul: { id: 'soul-43', name: 'Milo', avatarUrl: 'data:video/webm;base64,AAA' },
    previewText: 'x'.repeat(200),
  });
  assert.equal(videoAvatarFallback.icon, '/pwa-192x192.png');
  assert.equal(videoAvatarFallback.body.length, 140);
});

test('shouldDispatchOutreachNotification respects permission, setting toggle, and quiet hours', () => {
  assert.equal(
    shouldDispatchOutreachNotification({
      notificationsEnabled: true,
      permission: 'granted',
      quietStart: '23:00',
      quietEnd: '07:30',
      now: new Date('2026-12-06T14:00:00'),
    }),
    true
  );

  // Blocked during quiet hours
  assert.equal(
    shouldDispatchOutreachNotification({
      notificationsEnabled: true,
      permission: 'granted',
      quietStart: '23:00',
      quietEnd: '07:30',
      now: new Date('2026-12-06T01:30:00'),
    }),
    false
  );

  // Test notification bypasses quiet hours when permission granted
  assert.equal(
    shouldDispatchOutreachNotification({
      notificationsEnabled: false,
      permission: 'granted',
      quietStart: '23:00',
      quietEnd: '07:30',
      forceTest: true,
      now: new Date('2026-12-06T01:30:00'),
    }),
    true
  );
});
