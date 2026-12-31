import { Injectable, signal } from '@angular/core';

export interface CacheMetadata {
  key: string;
  size: number;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt?: number;
}

/**
 * Why persistence is, or is not, usable.
 *
 * `blocked` is the one that must never be folded into the others. The browser is
 * perfectly capable of storing data — another open tab is holding the old schema
 * version and has to be closed first. Telling that operator their browser
 * "cannot store projects" sends them somewhere no fix exists.
 */
export type PersistenceState = 'ready' | 'unsupported' | 'blocked' | 'failed';

/**
 * What the browser has promised about keeping this origin's data.
 *
 * IndexedDB is best-effort storage: under disk pressure the browser may evict
 * a whole origin's databases. A production tool whose saved sets can vanish
 * has to ask for durable storage and report the answer instead of assuming it.
 */
export type StorageDurability =
  | 'unknown'
  | 'granted'
  | 'denied'
  | 'unsupported';

@Injectable({
  providedIn: 'root',
})
export class LocalStorageService {
  private dbName = 'SMUVE_OFFLINE_DB';
  private dbVersion = 13;
  private db: IDBDatabase | null = null;
  /** Why persistence is unavailable, when it is. Null while everything works. */
  private unavailableReason: Exclude<PersistenceState, 'ready'> | null = null;
  private dbReady: Promise<void>;
  private resolveDbReady!: () => void;

  private readonly MAX_CACHE_SIZE_MB = 100;
  private readonly CACHE_CLEANUP_THRESHOLD = 0.9;

  /** What the browser promised about eviction; read by the Studio status strip. */
  readonly durability = signal<StorageDurability>('unknown');
  private durabilityRequest: Promise<StorageDurability> | null = null;

  constructor() {
    this.dbReady = new Promise((resolve) => {
      this.resolveDbReady = resolve;
    });
    this.initDB();
    // Installing is the clearest signal of intent a browser has, and it is
    // when Chromium starts granting durable storage. Re-ask once so an early
    // refusal does not leave a permanent warning on a now-protected install.
    if (typeof window !== 'undefined') {
      window.addEventListener('appinstalled', () => {
        this.durabilityRequest = null;
        void this.requestDurableStorage();
      });
    }
  }

  private initDB() {
    if (typeof window === 'undefined' || !(window as any).indexedDB) {
      this.unavailableReason = 'unsupported';
      this.resolveDbReady();
      return;
    }

    const request = indexedDB.open(this.dbName, this.dbVersion);

    request.onupgradeneeded = (event: any) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('projects')) {
        db.createObjectStore('projects', { keyPath: 'id' });
      }
      // CinemaEngine edits live in their own store on purpose. `projects` is read
      // back whole by ProjectService as `Project[]` (bpm, key, mixer tracks), so
      // a video timeline parked there would appear in the Studio project list as
      // a malformed audio project. Added in v6 — earlier DBs get it on upgrade.
      if (!db.objectStoreNames.contains('cinema_projects')) {
        db.createObjectStore('cinema_projects', { keyPath: 'id' });
      }
      // Stored footage, kept apart from the project record on purpose: listing
      // projects must not drag every take in the library into memory. Added in
      // v7 — earlier DBs get it on upgrade.
      if (!db.objectStoreNames.contains('cinema_media')) {
        db.createObjectStore('cinema_media', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('audio_blobs')) {
        db.createObjectStore('audio_blobs', { keyPath: 'id' });
      }
      // Spilled capture chunks for the recording engine's bounded buffer. They
      // live apart from `audio_blobs` because they are working data for one
      // in-progress take and are unlinked as soon as its WAV is encoded —
      // parking them with the finished takes would make every take listing
      // drag a session's worth of raw PCM into memory. Added in v8 — earlier
      // DBs get it on upgrade.
      if (!db.objectStoreNames.contains('recording_chunks')) {
        db.createObjectStore('recording_chunks', { keyPath: 'id' });
      }
      // Media uploaded for one set (a guide track the artist sings against).
      // It lives beside the project rather than inside the JSON bundle because
      // a decoded instrumental is far too large to serialise on every save.
      // Added in v9 — earlier DBs get it on upgrade.
      if (!db.objectStoreNames.contains('project_media')) {
        db.createObjectStore('project_media', { keyPath: 'id' });
      }
      // Imported GLB performers for the Visual Stage. The model binaries live
      // here rather than in localStorage because one rigged character is far
      // past the 5 MB string quota. Added in v10 — earlier DBs get it on
      // upgrade.
      if (!db.objectStoreNames.contains('character_models')) {
        db.createObjectStore('character_models', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('performance_takes')) {
        // PerformanceRecordingService persists takes here (audio blobs are
        // structured-cloneable). Added in v5 — earlier DBs get it on upgrade.
        db.createObjectStore('performance_takes', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('audio_cache')) {
        db.createObjectStore('audio_cache', { keyPath: 'url' });
      }
      if (!db.objectStoreNames.contains('sync_queue')) {
        db.createObjectStore('sync_queue', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('sync_dead_letter')) {
        db.createObjectStore('sync_dead_letter', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('cache_metadata')) {
        const metaStore = db.createObjectStore('cache_metadata', {
          keyPath: 'key',
        });
        metaStore.createIndex('expiresAt', 'expiresAt', { unique: false });
        metaStore.createIndex('lastAccessedAt', 'lastAccessedAt', {
          unique: false,
        });
      }
      if (!db.objectStoreNames.contains('offline_assets')) {
        db.createObjectStore('offline_assets', { keyPath: 'url' });
      }
      if (!db.objectStoreNames.contains('offline_local_cache')) {
        db.createObjectStore('offline_local_cache', { keyPath: 'id' });
      }
      // Durable per-set cloud state. It sits apart from the project record so
      // the Sets browser can show "local only" / "queued" / "too large"
      // without reading a multi-megabyte audio bundle just to decorate a row.
      // Added in v11 — earlier DBs get it on upgrade.
      if (!db.objectStoreNames.contains('project_sync_status')) {
        db.createObjectStore('project_sync_status', { keyPath: 'id' });
      }
      // One recovery copy of the Cinema timeline while it has unsaved edits.
      // Kept apart from `cinema_projects` so a crash draft never appears in the
      // project list. Added in v12 — earlier DBs get it on upgrade.
      if (!db.objectStoreNames.contains('cinema_drafts')) {
        db.createObjectStore('cinema_drafts', { keyPath: 'id' });
      }
      // Bounded PCM blocks for saved streamed clips. Long takes are written
      // here one block at a time so a durable save never builds one full-take
      // channel buffer in memory. Added in v13 — earlier DBs get it on upgrade.
      if (!db.objectStoreNames.contains('project_audio_blocks')) {
        db.createObjectStore('project_audio_blocks', { keyPath: 'id' });
      }
    };

    /**
     * Another tab is holding this database open at an older version, so the
     * upgrade cannot start. Without this handler the request never settles:
     * `dbReady` never resolves, every caller awaiting it hangs, and a project
     * save sits on its in-flight flag forever showing neither success nor
     * failure.
     */
    request.onblocked = () => {
      this.unavailableReason = 'blocked';
      console.error(
        'IndexedDB upgrade blocked by another open tab. Close the other tabs of this app and reload.'
      );
      this.resolveDbReady();
    };

    request.onsuccess = (event: any) => {
      const db: IDBDatabase = event.target.result;
      this.db = db;
      this.unavailableReason = null;
      // Yield to a newer version instead of blocking it. A tab that keeps its
      // connection open is what makes the *next* upgrade hang for whoever
      // triggers it, so closing here is what stops the block propagating.
      db.onversionchange = () => {
        db.close();
        if (this.db === db) this.db = null;
        this.unavailableReason = 'blocked';
      };
      this.resolveDbReady();
      void this.runCacheCleanup();
      // Ask once, after the database is genuinely open, so the answer
      // describes the store this session is about to write into.
      void this.requestDurableStorage();
    };

    request.onerror = (event: any) => {
      this.unavailableReason = 'failed';
      console.error('IndexedDB error:', event.target.error);
      this.resolveDbReady();
    };
  }

  private async ensureReady(): Promise<boolean> {
    return (await this.persistenceStatus()) === 'ready';
  }

  /**
   * Whether persistence works, and if not, why.
   *
   * Every read and write below silently becomes a no-op when IndexedDB is
   * missing, blocked by another tab, or failed to open, so a caller that wants
   * to tell the operator the truth (a save that did not happen, a project list
   * that is empty because it could not be read) has to ask first rather than
   * infer it from a resolved promise — and has to be able to say *which* of
   * those happened, because the remedy differs.
   */
  async persistenceStatus(): Promise<PersistenceState> {
    await this.dbReady;
    if (this.db !== null) return 'ready';
    return this.unavailableReason ?? 'failed';
  }

  /**
   * Ask the browser to protect this origin's data from eviction.
   *
   * Idempotent: the first call performs the request and every later caller
   * shares its promise. Browsers decide on their own heuristics (installed
   * apps and frequently-used sites are granted automatically), so a refusal is
   * reported to the artist, never retried in a loop.
   */
  requestDurableStorage(): Promise<StorageDurability> {
    if (this.durabilityRequest) return this.durabilityRequest;
    this.durabilityRequest = (async (): Promise<StorageDurability> => {
      const storage =
        typeof navigator !== 'undefined' ? navigator.storage : undefined;
      if (!storage?.persisted || !storage.persist) {
        this.durability.set('unsupported');
        return 'unsupported';
      }
      try {
        if (await storage.persisted()) {
          this.durability.set('granted');
          return 'granted';
        }
        const granted = await storage.persist();
        const state: StorageDurability = granted ? 'granted' : 'denied';
        this.durability.set(state);
        return state;
      } catch {
        this.durability.set('denied');
        return 'denied';
      }
    })();
    return this.durabilityRequest;
  }

  async saveItem(
    storeName: string,
    item: any,
    expiresInMs?: number
  ): Promise<void> {
    const ready = await this.ensureReady();
    if (!ready || !this.db) return;

    return new Promise((resolve, reject) => {
      try {
        const transaction = this.db!.transaction([storeName], 'readwrite');
        const store = transaction.objectStore(storeName);
        const request = store.put(item);

        // A successful put request can still be rolled back. Only report a
        // durable save after the enclosing transaction commits.
        transaction.oncomplete = () => {
          if (expiresInMs) void this.updateCacheMetadata(storeName, item, expiresInMs);
          resolve();
        };
        transaction.onerror = () => reject(transaction.error || new Error('Local save failed.'));
        transaction.onabort = () => reject(transaction.error || new Error('Local save was aborted.'));
        request.onerror = (event: any) => reject(event.target.error);
      } catch (e) {
        reject(e);
      }
    });
  }

  async getItem(storeName: string, id: string): Promise<any> {
    const ready = await this.ensureReady();
    if (!ready || !this.db) return null;

    return new Promise((resolve, reject) => {
      try {
        const transaction = this.db!.transaction([storeName], 'readonly');
        const store = transaction.objectStore(storeName);
        const request = store.get(id);

        request.onsuccess = (event: any) => {
          const result = event.target.result;
          if (result) {
            void this.touchCacheMetadata(storeName, id);
          }
          resolve(result);
        };
        request.onerror = (event: any) => reject(event.target.error);
      } catch (e) {
        reject(e);
      }
    });
  }

  /**
   * Just the keys of a store, without reading a single record.
   *
   * Pruning stored footage needs to know which entries belong to a project and
   * which of those are still referenced — reading the records back to find out
   * would pull every stored take into memory to answer a question about names.
   */
  async getAllKeys(storeName: string): Promise<IDBValidKey[]> {
    const ready = await this.ensureReady();
    if (!ready || !this.db) return [];

    return new Promise((resolve, reject) => {
      try {
        const transaction = this.db!.transaction([storeName], 'readonly');
        const store = transaction.objectStore(storeName);
        const request = store.getAllKeys();

        request.onsuccess = (event: any) => resolve(event.target.result ?? []);
        request.onerror = (event: any) => reject(event.target.error);
      } catch (e) {
        reject(e);
      }
    });
  }

  async getAllItems(storeName: string): Promise<any[]> {
    const ready = await this.ensureReady();
    if (!ready || !this.db) return [];

    return new Promise((resolve, reject) => {
      try {
        const transaction = this.db!.transaction([storeName], 'readonly');
        const store = transaction.objectStore(storeName);
        const request = store.getAll();

        request.onsuccess = (event: any) => resolve(event.target.result);
        request.onerror = (event: any) => reject(event.target.error);
      } catch (e) {
        reject(e);
      }
    });
  }

  /** Atomic project/version deletion, resolved only after the transaction commits. */
  async deleteItems(storeName: string, ids: string[]): Promise<void> {
    if (!(await this.ensureReady()) || !this.db) {
      throw new Error('Local storage is unavailable. Nothing was deleted.');
    }
    return new Promise((resolve, reject) => {
      const transaction = this.db!.transaction([storeName], 'readwrite');
      const store = transaction.objectStore(storeName);
      ids.forEach((id) => store.delete(id));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('Deletion failed.'));
      transaction.onabort = () => reject(transaction.error || new Error('Deletion was aborted.'));
    });
  }

  async deleteItem(storeName: string, id: string): Promise<void> {
    const ready = await this.ensureReady();
    if (!ready || !this.db) return;

    return new Promise((resolve, reject) => {
      try {
        const transaction = this.db!.transaction([storeName], 'readwrite');
        const store = transaction.objectStore(storeName);
        const request = store.delete(id);

        request.onsuccess = () => {
          void this.deleteCacheMetadata(`${storeName}:${id}`);
          resolve();
        };
        request.onerror = (event: any) => reject(event.target.error);
      } catch (e) {
        reject(e);
      }
    });
  }

  private async updateCacheMetadata(
    storeName: string,
    item: any,
    expiresInMs: number
  ): Promise<void> {
    if (!this.db) return;

    const key = `${storeName}:${item.id || item.url || 'unknown'}`;
    const size = JSON.stringify(item).length;
    const now = Date.now();

    const metadata: CacheMetadata = {
      key,
      size,
      createdAt: now,
      lastAccessedAt: now,
      expiresAt: now + expiresInMs,
    };

    try {
      const transaction = this.db.transaction(['cache_metadata'], 'readwrite');
      const store = transaction.objectStore('cache_metadata');
      store.put(metadata);
    } catch {
      // Silent fail for metadata
    }
  }

  private async touchCacheMetadata(
    storeName: string,
    id: string
  ): Promise<void> {
    if (!this.db) return;

    const key = `${storeName}:${id}`;

    try {
      const transaction = this.db.transaction(['cache_metadata'], 'readwrite');
      const store = transaction.objectStore('cache_metadata');
      const getRequest = store.get(key);

      getRequest.onsuccess = () => {
        const metadata = getRequest.result as CacheMetadata;
        if (metadata) {
          metadata.lastAccessedAt = Date.now();
          store.put(metadata);
        }
      };
    } catch {
      // Silent fail for metadata
    }
  }

  private async deleteCacheMetadata(key: string): Promise<void> {
    if (!this.db) return;

    try {
      const transaction = this.db.transaction(['cache_metadata'], 'readwrite');
      const store = transaction.objectStore('cache_metadata');
      store.delete(key);
    } catch {
      // Silent fail for metadata
    }
  }

  private async runCacheCleanup(): Promise<void> {
    if (!this.db) return;

    try {
      // Clean expired items
      const transaction = this.db.transaction(['cache_metadata'], 'readonly');
      const store = transaction.objectStore('cache_metadata');
      const now = Date.now();

      const request = store.getAll();
      request.onsuccess = async () => {
        const items = request.result as CacheMetadata[];
        const expiredKeys = items
          .filter((m) => m.expiresAt && m.expiresAt < now)
          .map((m) => m.key);

        for (const key of expiredKeys) {
          const [storeName, id] = key.split(':');
          if (storeName && id) {
            await this.deleteItem(storeName, id);
          }
        }
      };
    } catch {
      // Silent fail for cleanup
    }
  }

  /**
   * Gets storage usage statistics.
   */
  async getStorageStats(): Promise<{
    usedBytes: number;
    totalBytes: number;
    percentUsed: number;
  }> {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
      return { usedBytes: 0, totalBytes: 0, percentUsed: 0 };
    }

    try {
      const estimate = await navigator.storage.estimate();
      const usedBytes = estimate.usage || 0;
      const totalBytes = estimate.quota || 0;
      const percentUsed = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;

      return { usedBytes, totalBytes, percentUsed };
    } catch {
      return { usedBytes: 0, totalBytes: 0, percentUsed: 0 };
    }
  }

  /**
   * Clears all cached data (use with caution).
   */
  async clearAllCache(): Promise<void> {
    if (!this.db) return;

    const storeNames = [
      'audio_cache',
      'offline_assets',
      'offline_local_cache',
      'cache_metadata',
    ];

    for (const storeName of storeNames) {
      try {
        const transaction = this.db.transaction([storeName], 'readwrite');
        const store = transaction.objectStore(storeName);
        store.clear();
      } catch {
        // Silent fail for individual stores
      }
    }
  }

  async saveAdvancedProductionState(
    projectId: string,
    state: {
      automation?: unknown;
      macros?: unknown;
      routing?: unknown;
      patternVariants?: unknown;
    }
  ): Promise<void> {
    await this.saveItem('projects', {
      id: `advanced-production:${projectId}`,
      ...state,
      updatedAt: Date.now(),
    });
  }

  async getAdvancedProductionState(projectId: string): Promise<{
    automation?: unknown;
    macros?: unknown;
    routing?: unknown;
    patternVariants?: unknown;
    updatedAt?: number;
  } | null> {
    return this.getItem('projects', `advanced-production:${projectId}`);
  }
}
