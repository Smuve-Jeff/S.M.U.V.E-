import { TestBed } from "@angular/core/testing";
import {
  StemCacheService,
  StemCacheStore,
  type StoredStemRecord,
} from "./stem-cache.service";
import { readWavInfo } from "./stem-cache.wav";

class MemoryStore extends StemCacheStore {
  readonly records = new Map<string, StoredStemRecord>();

  async put(record: StoredStemRecord): Promise<void> {
    this.records.set(record.key, record);
  }

  async get(key: string): Promise<StoredStemRecord | undefined> {
    return this.records.get(key);
  }

  async mostRecent(): Promise<StoredStemRecord | undefined> {
    return [...this.records.values()].sort(
      (left, right) => right.lastUsed - left.lastUsed,
    )[0];
  }

  async list() {
    return [...this.records.values()]
      .sort((left, right) => right.lastUsed - left.lastUsed)
      .map(({ key, fileName, bytes, lastUsed }) => ({
        key,
        fileName,
        bytes,
        lastUsed,
      }));
  }

  async clear(): Promise<void> {
    this.records.clear();
  }

  async touch(key: string, lastUsed: number): Promise<void> {
    const record = this.records.get(key);
    if (record) this.records.set(key, { ...record, lastUsed });
  }

  async delete(key: string): Promise<void> {
    this.records.delete(key);
  }

  async prune(budgetBytes: number): Promise<void> {
    const all = [...this.records.values()].sort(
      (left, right) => left.lastUsed - right.lastUsed,
    );
    let total = all.reduce((sum, record) => sum + record.bytes, 0);
    for (const record of all) {
      if (total <= budgetBytes) break;
      this.records.delete(record.key);
      total -= record.bytes;
    }
  }
}

function makeBuffer(samples: number[], sampleRate = 44100): AudioBuffer {
  const buffer = new AudioBuffer({
    length: samples.length,
    sampleRate,
    numberOfChannels: 1,
  });
  buffer.getChannelData(0).set(samples);
  return buffer;
}

function makeStems() {
  return {
    vocals: makeBuffer([0, 0.4, -0.4]),
    drums: makeBuffer([0.1, 0.1, 0.1]),
    bass: makeBuffer([-0.2, 0, 0.2]),
    instrumental: makeBuffer([0.3, 0.3, 0.3]),
    other: makeBuffer([0, 0, 0]),
  };
}

function makeSourceBytes(values: number[] = [0, 0.25, -0.25]): ArrayBuffer {
  return new Uint8Array(values).buffer as ArrayBuffer;
}

describe("StemCacheService persistence", () => {
  let store: MemoryStore;

  const service = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        StemCacheService,
        { provide: StemCacheStore, useValue: store },
      ],
    });
    return TestBed.inject(StemCacheService);
  };

  beforeEach(() => {
    store = new MemoryStore();
  });

  it("reloads a saved split in a fresh service instance", async () => {
    const first = service();
    const source = makeSourceBytes([82, 73, 70, 70, 1, 2]);
    await first.remember(
      "key",
      "song.wav",
      source,
      makeStems(),
      "audio/x-wav",
    );
    expect(store.records.size).toBe(1);

    const second = service();
    expect(second.size).toBe(0);
    const restored = await second.loadMostRecent();

    expect(restored?.fileName).toBe("song.wav");
    expect(restored?.stems.vocals.duration).toBeCloseTo(3 / 44100, 6);
    expect(restored?.stems.vocals.sampleRate).toBe(44100);
    expect(restored?.stems.vocals.channels).toBe(1);
    expect(readWavInfo(restored!.stems.vocals.wav).frames).toBe(3);
    expect((restored!.stems.vocals as any).getChannelData).toBeUndefined();
    expect(new Uint8Array(restored!.source)).toEqual(
      new Uint8Array([82, 73, 70, 70, 1, 2]),
    );
    expect(restored?.sourceMime).toBe("audio/x-wav");
    expect(second.mostRecent).toBe(restored);
  });

  it("restores five WAV blobs without decoding any stem into an AudioBuffer", async () => {
    const first = service();
    await first.remember(
      "key",
      "song.wav",
      makeSourceBytes([82, 73, 70, 70]),
      makeStems(),
      "audio/wav",
    );
    const stored = store.records.get("key")!;
    expect(readWavInfo(stored.stems.vocals).duration).toBeCloseTo(3 / 44100, 6);

    const OriginalAudioBuffer = (globalThis as any).AudioBuffer;
    const decodeSpy = jest.fn(() => {
      throw new Error("restore decoded a stem");
    });
    (globalThis as any).AudioBuffer = decodeSpy;
    try {
      const restored = await service().load("key");
      expect(restored).not.toBeNull();
      for (const key of [
        "vocals",
        "drums",
        "bass",
        "instrumental",
        "other",
      ] as const) {
        expect(restored!.stems[key].wav).toBe(stored.stems[key]);
        expect(restored!.stems[key].duration).toBeCloseTo(3 / 44100, 6);
      }
      expect(decodeSpy).not.toHaveBeenCalled();
    } finally {
      (globalThis as any).AudioBuffer = OriginalAudioBuffer;
    }
  });

  it("keeps original source bytes instead of decoding or re-encoding the source", async () => {
    const source = makeSourceBytes([82, 73, 70, 70, 9, 8, 7]);
    const cache = service();

    await cache.remember("key", "song.mp3", source, makeStems(), "audio/mpeg");

    const entry = cache.mostRecent!;
    expect(entry.source).toBe(source);
    expect(entry.sourceMime).toBe("audio/mpeg");
    const stored = store.records.get("key")!;
    // The source is raw upload bytes, not a 44-byte WAV of decoded samples.
    expect(new Uint8Array(stored.source)).toEqual(
      new Uint8Array([82, 73, 70, 70, 9, 8, 7]),
    );
    expect(stored.sourceMime).toBe("audio/mpeg");
  });

  it("keys files by content even when name, size and time match", async () => {
    const cache = service();
    const metadata = {
      type: "audio/wav",
      name: "same.wav",
      size: 4,
      lastModified: 1234,
    };
    const first = await cache.keyFor(metadata, makeSourceBytes([1, 2, 3, 4]));
    const second = await cache.keyFor(metadata, makeSourceBytes([1, 2, 3, 5]));
    const again = await cache.keyFor(metadata, makeSourceBytes([1, 2, 3, 4]));

    expect(second).not.toBe(first);
    expect(again).toBe(first);
  });

  it("drops a saved record when any stem is missing", async () => {
    const stems = service().encodeStems(makeStems());
    store.records.set("partial", {
      key: "partial",
      fileName: "partial.wav",
      bytes: 1,
      sampleRate: 44100,
      lastUsed: 1,
      source: makeSourceBytes([82, 73, 70, 70]),
      sourceMime: "audio/wav",
      stems: {
        vocals: stems.vocals.wav,
        drums: stems.drums.wav,
        bass: stems.bass.wav,
        instrumental: stems.instrumental.wav,
        other: undefined as any,
      },
    });

    const cache = service();

    expect(await cache.load("partial")).toBeNull();
    expect(store.records.has("partial")).toBe(false);
  });

  it("loads by file key and ignores an unknown key", async () => {
    await service().remember(
      "song-key",
      "song.wav",
      makeSourceBytes([0, 0.5]),
      makeStems(),
    );

    const fresh = service();
    expect(await fresh.load("missing")).toBeNull();
    expect((await fresh.load("song-key"))?.fileName).toBe("song.wav");
  });

  it("keeps the in-memory cache under its own budget", async () => {
    const cache = service();
    (cache as any).budgetBytes = 1;

    await cache.remember("a", "a.wav", makeSourceBytes([0]), makeStems());
    await cache.remember("b", "b.wav", makeSourceBytes([0]), makeStems());

    expect(cache.size).toBe(1);
    expect(cache.mostRecent?.fileName).toBe("b.wav");
  });

  it("drops a corrupt saved record instead of returning it", async () => {
    const junk = () => new Uint8Array([1, 2, 3]).buffer as ArrayBuffer;
    store.records.set("broken", {
      key: "broken",
      fileName: "broken.wav",
      bytes: 1,
      sampleRate: 44100,
      lastUsed: 1,
      source: junk(),
      sourceMime: "audio/wav",
      stems: {
        vocals: junk(),
        drums: junk(),
        bass: junk(),
        instrumental: junk(),
        other: junk(),
      },
    });

    const cache = service();

    expect(await cache.load("broken")).toBeNull();
    expect(store.records.has("broken")).toBe(false);
  });

  it("lists saved splits newest first, forgets one, and clears the rest", async () => {
    const cache = service();
    await cache.remember("a", "a.wav", makeSourceBytes([0]), makeStems());
    await cache.remember("b", "b.wav", makeSourceBytes([0]), makeStems());

    const saved = await cache.savedSplits();
    expect(saved.map((entry) => entry.fileName)).toEqual(["b.wav", "a.wav"]);
    expect(saved[0].bytes).toBeGreaterThan(0);

    await cache.forget("b");
    expect(
      (await cache.savedSplits()).map((entry) => entry.fileName),
    ).toEqual(["a.wav"]);
    expect(cache.size).toBe(1);

    await cache.clearSaved();
    expect(await cache.savedSplits()).toEqual([]);
    expect(cache.size).toBe(0);
  });



  it("cancels a scheduled clear before anything is deleted", async () => {
    const cache = service();
    await cache.remember("a", "a.wav", makeSourceBytes([0]), makeStems());

    jest.useFakeTimers();
    try {
      cache.scheduleClearSaved(1000);
      expect(cache.cancelScheduledClearSaved()).toBe(true);
      jest.advanceTimersByTime(1000);
      await Promise.resolve();

      expect(await cache.savedSplits()).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("deletes saved splits once the undo window passes", async () => {
    const cache = service();
    await cache.remember("a", "a.wav", makeSourceBytes([0]), makeStems());

    jest.useFakeTimers();
    try {
      cache.scheduleClearSaved(1000);
      await jest.advanceTimersByTimeAsync(1000);
      await Promise.resolve();

      expect(await cache.savedSplits()).toEqual([]);
      expect(cache.size).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });


});
