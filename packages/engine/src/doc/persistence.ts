import { IndexeddbPersistence, storeState } from "y-indexeddb";
import type * as Y from "yjs";

/**
 * Local save and crash recovery (doc §7, Phase 3): the Yjs document persists with y-indexeddb
 * in the database `dt-doc:<projectId>` on THIS device only. Nothing here talks to a server.
 *
 * Honest status: y-indexeddb writes each update in its own IndexedDB transaction but does not
 * report when (or whether) it committed. So "saved" is only reported after `flush()` proves it:
 *  - a read-only transaction on the same store cannot start until every earlier read-write
 *    transaction on it has finished (IndexedDB ordering rule), so its `complete` event means
 *    the earlier writes have committed or aborted;
 *  - aborts (quota exceeded, storage cleared…) bubble to the IDBDatabase, where they are
 *    recorded. An abort turns the status to "error" and triggers a full-state rewrite, which
 *    re-saves anything the failed write lost.
 */

export type LocalSaveStatus =
  | "loading" // opening the local database and reading the saved document
  | "saving" // changes not yet confirmed on disk
  | "saved" // every change so far is confirmed in IndexedDB on this device
  | "memory-only" // IndexedDB unavailable (e.g. some private modes): nothing is saved
  | "error"; // a write failed and could not be repaired yet

export type LoadResult = "restored" | "empty" | "memory-only";

export const docDbName = (projectId: string) => `dt-doc:${projectId}`;
/** Empty database used only to check that IndexedDB works (removed with the other dt-* data). */
export const IDB_CHECK_DB = "dt-idb-check";

type Listener<T> = (v: T) => void;

export type LocalPersistenceOptions = {
  /**
   * The IndexedDB factory used to check availability; defaults to the global `indexedDB`.
   * null = unavailable. (y-indexeddb itself always uses the global factory.)
   */
  indexedDB?: IDBFactory | null;
  /** Give up waiting for the database to open after this long (blocked or hung). */
  openTimeoutMs?: number;
};

export class LocalPersistence {
  readonly dbName: string;
  private _status: LocalSaveStatus = "loading";
  private provider: IndexeddbPersistence | null = null;
  private writeError: unknown = null;
  private pending = false;
  private flushing: Promise<boolean> | null = null;
  private destroyed = false;
  private readonly statusListeners = new Set<Listener<LocalSaveStatus>>();
  private readonly savedListeners = new Set<Listener<void>>();
  readonly loaded: Promise<LoadResult>;

  constructor(
    private readonly doc: Y.Doc,
    projectId: string,
    opts: LocalPersistenceOptions = {},
  ) {
    this.dbName = docDbName(projectId);
    const factory =
      "indexedDB" in opts ? opts.indexedDB : (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (!factory) {
      this._status = "memory-only";
      this.loaded = Promise.resolve("memory-only");
      return;
    }
    this.loaded = this.open(factory, opts.openTimeoutMs ?? 10_000);
  }

  /**
   * Checks that IndexedDB can actually open a database before handing over to y-indexeddb.
   * y-indexeddb leaves an unhandled rejection behind when opening fails (private modes,
   * disabled storage), so failures are detected here first. Uses its own tiny database so
   * the document database is never created without its object stores.
   */
  private probe(factory: IDBFactory, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
      };
      try {
        const req = factory.open(IDB_CHECK_DB);
        req.onsuccess = () => {
          req.result.close();
          finish(true);
        };
        req.onerror = (e) => {
          (e as Event).preventDefault?.();
          finish(false);
        };
        req.onblocked = () => finish(false);
      } catch {
        finish(false);
      }
    });
  }

  private async open(factory: IDBFactory, timeoutMs: number): Promise<LoadResult> {
    if (!(await this.probe(factory, timeoutMs)) || this.destroyed) {
      if (!this.destroyed) this.setStatus("memory-only");
      return "memory-only";
    }
    // Each Y.Doc instance writes under its own random client id, so any client id present
    // after loading that wasn't present before came from disk: the document was restored.
    const clientsBefore = new Set(this.doc.store.clients.keys());
    let provider: IndexeddbPersistence;
    try {
      provider = new IndexeddbPersistence(this.dbName, this.doc);
    } catch {
      this.setStatus("memory-only");
      return "memory-only";
    }
    this.provider = provider;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      provider.whenSynced.then(() => "synced" as const),
      // Opening can fail (private mode, disabled storage) without y-indexeddb ever syncing.
      provider._db.then(
        () => new Promise<never>(() => {}),
        () => "failed" as const,
      ),
      new Promise<"timeout">((r) => (timer = setTimeout(() => r("timeout"), timeoutMs))),
    ]);
    clearTimeout(timer);
    if (outcome !== "synced" || this.destroyed) {
      void provider.destroy().catch(() => {});
      this.provider = null;
      if (!this.destroyed) this.setStatus("memory-only");
      return "memory-only";
    }
    const db = provider.db!;
    const onAbort = (e: Event) => {
      this.writeError =
        (e.target as IDBTransaction | null)?.error ?? new Error("IndexedDB transaction aborted");
    };
    db.addEventListener("abort", onAbort);
    db.addEventListener("close", () => {
      this.writeError = new Error("IndexedDB connection closed");
      this.setStatus("error");
    });
    const restored = [...this.doc.store.clients.keys()].some((c) => !clientsBefore.has(c));
    this.doc.on("update", this.onUpdate);
    await this.flush();
    return restored ? "restored" : "empty";
  }

  private onUpdate = (_update: Uint8Array, origin: unknown) => {
    if (origin === this.provider || this.destroyed) return;
    this.pending = true;
    this.setStatus("saving");
    // y-indexeddb queued its write synchronously in its own update handler (registered first);
    // our confirming read transaction is created afterwards, so it is ordered after that write.
    queueMicrotask(() => void this.flush());
  };

  get status(): LocalSaveStatus {
    return this._status;
  }

  private setStatus(s: LocalSaveStatus) {
    if (s === this._status) return;
    this._status = s;
    for (const cb of this.statusListeners) cb(s);
  }

  onStatus(cb: Listener<LocalSaveStatus>): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  /** Called after each confirmed durable save (every change up to that point is on disk). */
  onSaved(cb: Listener<void>): () => void {
    this.savedListeners.add(cb);
    return () => this.savedListeners.delete(cb);
  }

  /**
   * Resolves true once every change made so far is confirmed in IndexedDB, false when it isn't
   * (memory-only, write failure that could not be repaired, or destroyed).
   */
  flush(): Promise<boolean> {
    if (this.flushing) {
      // Chain: a flush already running may predate the latest change.
      return this.flushing.then(() => this.flush());
    }
    this.flushing = this.doFlush().finally(() => (this.flushing = null));
    return this.flushing;
  }

  private async doFlush(): Promise<boolean> {
    const provider = this.provider;
    if (!provider || this.destroyed || !provider.db) return false;
    this.pending = false;
    try {
      await this.barrier(provider.db);
      if (this.writeError) {
        // Repair: rewrite the full current state, which includes whatever the failed write lost.
        this.writeError = null;
        await storeState(provider, true);
        await this.barrier(provider.db);
        if (this.writeError) throw this.writeError;
      }
    } catch {
      this.setStatus("error");
      return false;
    }
    if (this.pending) return this.doFlush(); // more changes arrived while confirming
    this.setStatus("saved");
    for (const cb of this.savedListeners) cb();
    return true;
  }

  /** Completes after every earlier read-write transaction on the updates store has finished. */
  private barrier(db: IDBDatabase) {
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["updates"], "readonly");
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("IndexedDB read failed"));
      tx.objectStore("updates").count();
    });
  }

  /** Stops persisting (the local copy stays on disk). */
  async destroy() {
    this.destroyed = true;
    this.doc.off("update", this.onUpdate);
    this.statusListeners.clear();
    this.savedListeners.clear();
    await this.provider?.destroy();
    this.provider = null;
  }
}
