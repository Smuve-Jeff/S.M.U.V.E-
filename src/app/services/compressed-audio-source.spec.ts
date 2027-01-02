import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  mp3TrailingTrimSamples,
  oggLastGranule,
  oggOpusPreSkip,
} from "./compressed-audio-source";

describe("compressed audio trailing trim metadata", () => {
  it("reads LAME trailing padding from the MP3 Xing header", () => {
    const cases: Array<[string, number]> = [
      ["src/assets/samples/factory/audio-casio-a1.mp3", 57],
      ["src/assets/samples/factory/audio-salamander-a2.mp3", 1178],
      ["src/assets/samples/factory/audio-salamander-a1.mp3", 1037],
    ];
    for (const [path, expected] of cases) {
      const bytes = readFileSync(resolve(process.cwd(), path));
      expect(mp3TrailingTrimSamples(new Uint8Array(bytes))).toBe(expected);
    }
  });

  it("reads the final Ogg granule position instead of the packet end", () => {
    const bytes = readFileSync(
      resolve(process.cwd(), "tests/e2e/fixtures/long-stem.ogg"),
    );
    expect(oggLastGranule(new Uint8Array(bytes))).toBe(702_741);
  });

  it("reads the Ogg Opus pre-skip and final granule", () => {
    const bytes = readFileSync(
      resolve(process.cwd(), "tests/e2e/fixtures/long-stem.opus"),
    );
    expect(oggOpusPreSkip(new Uint8Array(bytes))).toBe(312);
    expect(oggLastGranule(new Uint8Array(bytes))).toBe(765_201);
  });

  it("returns no trim for bytes without the expected metadata", () => {
    expect(mp3TrailingTrimSamples(new Uint8Array([1, 2, 3, 4]))).toBe(0);
    expect(oggLastGranule(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(oggOpusPreSkip(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });
});
