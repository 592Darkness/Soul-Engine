import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSafeSupabaseStorage,
  getSafeLocalStorage,
  getSafeSessionStorage,
  readSafeStorageItem,
  removeSafeStorageItem,
  writeSafeStorageItem,
} from './safeStorage';

test('getSafeLocalStorage and getSafeSessionStorage survive iframe SecurityError getters', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    const blockedWindow = {};
    Object.defineProperty(blockedWindow, 'localStorage', {
      get() {
        throw new DOMException('Blocked by third-party storage policy', 'SecurityError');
      },
    });
    Object.defineProperty(blockedWindow, 'sessionStorage', {
      get() {
        throw new DOMException('Blocked by third-party storage policy', 'SecurityError');
      },
    });
    (globalThis as { window?: unknown }).window = blockedWindow;

    assert.equal(getSafeLocalStorage(), null);
    assert.equal(getSafeSessionStorage(), null);
    assert.equal(readSafeStorageItem(getSafeLocalStorage(), 'k'), null);
    assert.equal(writeSafeStorageItem(getSafeLocalStorage(), 'k', 'v'), false);
    assert.equal(removeSafeStorageItem(getSafeLocalStorage(), 'k'), false);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test('createSafeSupabaseStorage falls back cleanly to memory when storage throws SecurityError or QuotaExceededError', () => {
  const throwingStorage = {
    getItem() {
      throw new Error('QuotaExceededError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {
      throw new Error('QuotaExceededError');
    },
  } as unknown as Storage;

  const adapter = createSafeSupabaseStorage(() => throwingStorage);
  adapter.setItem('sb-test-token', 'jwt-123');
  assert.equal(adapter.getItem('sb-test-token'), 'jwt-123');
  adapter.removeItem('sb-test-token');
  assert.equal(adapter.getItem('sb-test-token'), null);
});
