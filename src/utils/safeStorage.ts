export interface SafeStorageAdapter {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

const memoryFallbackMap = new Map<string, string>();

export function getSafeLocalStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage || null;
  } catch {
    return null;
  }
}

export function getSafeSessionStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage || null;
  } catch {
    return null;
  }
}

export function readSafeStorageItem(storage: Storage | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSafeStorageItem(storage: Storage | null, key: string, value: string): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeSafeStorageItem(storage: Storage | null, key: string): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Provides a Supabase-compatible Storage adapter that never throws SecurityError
 * or QuotaExceededError inside sandboxed/partitioned iframes, falling back to
 * in-memory storage when browser storage is unavailable.
 */
export function createSafeSupabaseStorage(
  storageResolver: () => Storage | null = getSafeLocalStorage
): SafeStorageAdapter {
  return {
    getItem: (key: string) => {
      const storage = storageResolver();
      if (storage) {
        try {
          const val = storage.getItem(key);
          if (val !== null) return val;
        } catch {
          // Fall back to in-memory map
        }
      }
      return memoryFallbackMap.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      memoryFallbackMap.set(key, value);
      const storage = storageResolver();
      if (storage) {
        try {
          storage.setItem(key, value);
        } catch {
          // Keep in-memory copy cleanly
        }
      }
    },
    removeItem: (key: string) => {
      memoryFallbackMap.delete(key);
      const storage = storageResolver();
      if (storage) {
        try {
          storage.removeItem(key);
        } catch {
          // ignore
        }
      }
    },
  };
}
