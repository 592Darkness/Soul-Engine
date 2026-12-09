/**
 * Fast in-memory LRU Audio Cache for synthesized TTS speech blobs.
 * Capped at 50 entries to keep browser memory lightweight while enabling
 * 0ms instant replay for common greetings and replayed sentences.
 */

export class AudioLruCache {
  private readonly maxEntries: number;
  private readonly cache = new Map<string, string>();

  constructor(maxEntries = 50) {
    this.maxEntries = maxEntries;
  }

  /**
   * Generates a deterministic cache key based on voice name, delivery style, and clean text.
   */
  public buildKey(voiceName: string, vocalDelivery: string | undefined, cleanText: string): string {
    return `${voiceName.toLowerCase()}|${(vocalDelivery || '').trim().toLowerCase()}|${cleanText.trim()}`;
  }

  public get(key: string): string | undefined {
    if (!this.cache.has(key)) return undefined;
    // Refresh access order (delete and re-insert)
    const value = this.cache.get(key)!;
    this.cache.delete(key);
    this.cache.set(key, value);
    return value;
  }

  public set(key: string, value: string): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxEntries) {
      // Evict oldest entry (first item in Map iterator)
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, value);
  }

  public has(key: string): boolean {
    return this.cache.has(key);
  }

  public clear(): void {
    this.cache.clear();
  }

  public get size(): number {
    return this.cache.size;
  }
}

// Global singleton instance
export const audioLruCache = new AudioLruCache(50);
