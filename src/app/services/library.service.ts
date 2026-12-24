import { LoggingService } from './logging.service';
import { Injectable, computed, signal, inject } from '@angular/core';
import { AiService } from './ai.service';
import { AuxAudioContextService } from './aux-audio-context.service';

export interface LibraryItem {
  id: string;
  name: string;
  url?: string; // remote
  size?: number;
  addedAt: number;
  /** Explicit ownership metadata used by first-party broadcast surfaces. */
  artist?: string;
  /** Only items explicitly approved by the catalogue owner enter artist radio. */
  official?: boolean;
  mediaType?: 'audio' | 'video' | 'other';
  /** Offline DJ library analysis, persisted with the item metadata. */
  bpm?: number;
  musicalKey?: string;
  durationSec?: number;
  analysedAt?: number;
  source?: 'deck' | 'library';
  // offline
  blob?: Blob;
}

const LIBRARY_METADATA_KEY = 'smuve-deck-library-v1';

@Injectable({ providedIn: 'root' })
export class LibraryService {
  private logger = inject(LoggingService);
  private aiService = inject(AiService);
  private auxAudio = inject(AuxAudioContextService);
  items = signal<LibraryItem[]>([]);
  /** Tracks analysed in the DJ booth, newest first, restored across sessions. */
  deckItems = computed<LibraryItem[]>(() =>
    this.items()
      .filter(
        (item) =>
          item.source === 'deck' ||
          item.bpm !== undefined ||
          item.musicalKey !== undefined,
      )
      .slice()
      .sort(
        (a, b) =>
          (b.analysedAt ?? b.addedAt ?? 0) -
          (a.analysedAt ?? a.addedAt ?? 0),
      ),
  );

  constructor() {
    this.restoreDeckMetadata();
  }

  private dbPromise: Promise<IDBDatabase> | null = null;

  private getDB(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('dj-library', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('tracks')) {
          db.createObjectStore('tracks');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbPromise;
  }

  private async writeOfflineBlob(id: string, blob: Blob): Promise<void> {
    const db = await this.getDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('tracks', 'readwrite');
      tx.objectStore('tracks').put(blob, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async putOffline(id: string, blob: Blob) {
    await this.writeOfflineBlob(id, blob);

    // WAV, AIFF/AIFF-C and compressed tracks are studied in bounded slices.
    // Unsupported formats fall back to one decode on the shared analysis
    // graph; opening a fresh AudioContext here left an interactive output
    // stream open on every save.
    const item = this.items().find((i) => i.id === id);
    if (!item) return;
    try {
      const studied = await this.aiService.studyTrackFromBlob(blob, item.name);
      if (studied) return;
      const buffer = await blob.arrayBuffer();
      const audioContext = this.auxAudio.analysisContext();
      const audioBuffer = await audioContext.decodeAudioData(buffer);
      await this.aiService.studyTrack(audioBuffer, item.name);
    } catch (error) {
      this.logger.warn('LibraryService: Failed to trigger AI study', error);
    }
  }

  async getOffline(id: string): Promise<Blob | undefined> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('tracks', 'readonly');
      const req = tx.objectStore('tracks').get(id);
      req.onsuccess = () => resolve(req.result || undefined);
      req.onerror = () => reject(req.error);
    });
  }

  addOrUpdate(item: LibraryItem) {
    const arr = this.items();
    const idx = arr.findIndex((i) => i.id === item.id);
    if (idx >= 0) arr[idx] = { ...arr[idx], ...item };
    else arr.push(item);
    this.items.set([...arr]);
  }

  /** Persist a deck track's audio and analysis so it survives a reload. */
  async saveDeckTrack(input: {
    id: string;
    name: string;
    blob: Blob;
    bpm?: number | null;
    musicalKey?: string | null;
    durationSec?: number;
    analysedAt?: number;
  }): Promise<LibraryItem> {
    const existing = this.items().find((item) => item.id === input.id);
    const now = input.analysedAt ?? Date.now();
    const item: LibraryItem = {
      ...existing,
      id: input.id,
      name: input.name,
      source: 'deck',
      addedAt: existing?.addedAt ?? now,
      durationSec: input.durationSec ?? existing?.durationSec,
      bpm:
        input.bpm !== null && input.bpm !== undefined && input.bpm > 0
          ? Math.round(input.bpm)
          : existing?.bpm,
      musicalKey: input.musicalKey || existing?.musicalKey,
      analysedAt: now,
    };
    this.addOrUpdate(item);
    this.persistDeckMetadata();
    try {
      await this.writeOfflineBlob(input.id, input.blob);
    } catch (error) {
      this.logger.warn('LibraryService: Could not store deck audio', error);
    }
    return item;
  }

  /** Update BPM/key after a manual tap-tempo pass or re-analysis. */
  updateDeckAnalysis(
    identifier: string,
    analysis: { bpm?: number | null; musicalKey?: string | null },
  ): boolean {
    const needle = identifier.trim().toLowerCase();
    const index = this.items().findIndex(
      (item) =>
        item.id === identifier || item.name.trim().toLowerCase() === needle,
    );
    if (index < 0) return false;
    this.items.update((list) =>
      list.map((item, itemIndex) => {
        if (itemIndex !== index) return item;
        const bpm =
          analysis.bpm !== null &&
          analysis.bpm !== undefined &&
          analysis.bpm > 0
            ? Math.round(analysis.bpm)
            : item.bpm;
        const musicalKey = analysis.musicalKey || item.musicalKey;
        return {
          ...item,
          ...(bpm !== undefined ? { bpm } : {}),
          ...(musicalKey ? { musicalKey } : {}),
          analysedAt: Date.now(),
        };
      }),
    );
    this.persistDeckMetadata();
    return true;
  }

  private restoreDeckMetadata(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(LIBRARY_METADATA_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const restored = parsed.filter(
        (entry): entry is LibraryItem =>
          !!entry &&
          typeof entry.id === 'string' &&
          typeof entry.name === 'string',
      );
      if (restored.length === 0) return;
      this.items.update((list) => {
        const merged = new Map(list.map((item) => [item.id, item]));
        for (const item of restored) {
          if (!merged.has(item.id)) merged.set(item.id, item);
        }
        return Array.from(merged.values());
      });
    } catch (error) {
      this.logger.warn('LibraryService: Could not restore deck metadata', error);
    }
  }

  private persistDeckMetadata(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const payload = this.deckItems().map((item) => ({
        id: item.id,
        name: item.name,
        bpm: item.bpm,
        musicalKey: item.musicalKey,
        durationSec: item.durationSec,
        analysedAt: item.analysedAt,
        addedAt: item.addedAt,
        source: item.source,
      }));
      localStorage.setItem(LIBRARY_METADATA_KEY, JSON.stringify(payload));
    } catch (error) {
      this.logger.warn('LibraryService: Could not persist deck metadata', error);
    }
  }

  remove(id: string) {
    const arr = this.items().filter((i) => i.id !== id);
    this.items.set(arr);
    this.persistDeckMetadata();
    this.getDB()
      .then((db) => {
        const tx = db.transaction('tracks', 'readwrite');
        tx.objectStore('tracks').delete(id);
      })
      .catch((error) =>
        this.logger.warn('LibraryService: Could not delete offline audio', error),
      );
  }
}
