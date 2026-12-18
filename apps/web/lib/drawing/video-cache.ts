/**
 * Videos made on this page, newest last, each held by an object URL. A video can be many
 * megabytes, so only the last few are kept: an older one's URL is revoked (its memory freed)
 * when it drops out. Reading an entry makes it the newest, so the one on screen stays.
 */
export class VideoCache<T extends { url: string }> {
  private readonly entries = new Map<string, T>();
  private readonly max: number;
  private readonly revoke: (url: string) => void;

  constructor(max: number, revoke: (url: string) => void = (url) => URL.revokeObjectURL(url)) {
    this.max = max;
    this.revoke = revoke;
  }

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry;
  }

  /** Stores `entry` as the newest; a replaced or dropped entry's URL is revoked. */
  set(key: string, entry: T): void {
    const previous = this.entries.get(key);
    if (previous && previous.url !== entry.url) this.revoke(previous.url);
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.max) {
      const [oldKey, old] = this.entries.entries().next().value!;
      this.entries.delete(oldKey);
      this.revoke(old.url);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
