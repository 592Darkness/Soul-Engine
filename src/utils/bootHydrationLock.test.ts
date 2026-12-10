import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_SOUL_ENGINE_STATE } from '../data/emptyState';
import {
  createBootHydrationLock,
  hasLocalDataForFirstTimeMigration,
} from './bootHydrationLock';

test('createBootHydrationLock coalesces concurrent boot calls per userId and prevents duplicate auto-boot', async () => {
  const lock = createBootHydrationLock();
  let fetchCount = 0;
  let resolveFetch!: () => void;

  const slowTask = () =>
    new Promise<boolean>((resolve) => {
      fetchCount += 1;
      resolveFetch = () => resolve(true);
    });

  // Simulate 3 concurrent triggers from AuthContext getSession / onAuthStateChange / StrictMode
  const p1 = lock.run('user-1', slowTask);
  const p2 = lock.run('user-1', slowTask);
  const p3 = lock.run('user-1', slowTask);

  assert.equal(fetchCount, 1);
  assert.equal(lock.isInFlight('user-1'), true);

  resolveFetch();
  await Promise.all([p1, p2, p3]);

  assert.equal(fetchCount, 1);
  assert.equal(lock.isInFlight('user-1'), false);
  assert.equal(lock.hasCompleted('user-1'), true);

  // Subsequent non-forced auto-boot trigger for the same userId is a no-op
  await lock.run('user-1', async () => {
    fetchCount += 1;
    return true;
  });
  assert.equal(fetchCount, 1);

  // Explicit forced retry re-runs hydration cleanly
  await lock.run(
    'user-1',
    async () => {
      fetchCount += 1;
      return true;
    },
    { force: true }
  );
  assert.equal(fetchCount, 2);

  // Different userId hydrates independently, and reset() clears completion state
  await lock.run('user-2', async () => {
    fetchCount += 1;
    return true;
  });
  assert.equal(fetchCount, 3);

  lock.reset();
  assert.equal(lock.hasCompleted('user-1'), false);
  await lock.run('user-1', async () => {
    fetchCount += 1;
    return true;
  });
  assert.equal(fetchCount, 4);
});

test('createBootHydrationLock allows retry when a boot attempt fails or aborts', async () => {
  const lock = createBootHydrationLock();
  let attempts = 0;

  await assert.rejects(
    lock.run('user-err', async () => {
      attempts += 1;
      throw new Error('Transient network failure');
    }),
    /Transient network failure/
  );
  assert.equal(lock.hasCompleted('user-err'), false);
  assert.equal(lock.isInFlight('user-err'), false);

  // Aborted run returning false also leaves completion unset
  await lock.run('user-err', async () => {
    attempts += 1;
    return false;
  });
  assert.equal(lock.hasCompleted('user-err'), false);

  await lock.run('user-err', async () => {
    attempts += 1;
    return true;
  });
  assert.equal(attempts, 3);
  assert.equal(lock.hasCompleted('user-err'), true);
});

test('hasLocalDataForFirstTimeMigration detects empty fresh state vs populated local state', () => {
  assert.equal(hasLocalDataForFirstTimeMigration(INITIAL_SOUL_ENGINE_STATE), false);

  assert.equal(
    hasLocalDataForFirstTimeMigration({
      ...INITIAL_SOUL_ENGINE_STATE,
      personalContext: {
        icsCalendar: { url: 'https://cal.example.com/feed.ics', label: 'Cal', cachedEvents: [] },
        github: { username: '', token: '' },
        localNotes: [],
        customWebhook: { url: '', bearerToken: '' },
      },
    }),
    true
  );

  assert.equal(
    hasLocalDataForFirstTimeMigration({
      ...INITIAL_SOUL_ENGINE_STATE,
      threads: {
        'soul-1': [
          {
            id: 'm1',
            role: 'user',
            variants: ['hi'],
            activeVariantIndex: 0,
            createdAt: 1,
          },
        ],
      },
    }),
    true
  );
});
