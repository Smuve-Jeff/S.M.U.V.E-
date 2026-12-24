/**
 * Test helper: a valid 16-bit PCM WAV blob stand-in with the slice and
 * arrayBuffer readers the recorder and streamer paths use. A plain jsdom Blob
 * has no `arrayBuffer()` in this test setup, so a stand-in keeps the fixture
 * usable.
 */
function wavBlobFromBytes(bytes: Uint8Array): Blob {
  return {
    size: bytes.byteLength,
    slice(start = 0, end = bytes.byteLength) {
      const from = Math.max(0, Math.min(bytes.byteLength, start));
      const to = Math.max(from, Math.min(bytes.byteLength, end));
      const part = bytes.slice(from, to);
      return {
        size: part.byteLength,
        arrayBuffer: async () =>
          part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength),
      };
    },
    arrayBuffer: async () => bytes.slice().buffer,
  } as unknown as Blob;
}

/** Build a 16-bit PCM WAV blob from explicit channel arrays. */
export function makeWavBlobFromChannels(
  channels: number[][],
  sampleRate = 8000,
): Blob {
  const frames = channels[0]?.length ?? 0;
  const channelCount = channels.length;
  const blockAlign = channelCount * 2;
  const dataBytes = frames * blockAlign;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };
  tag(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channelCount; channel++) {
      const sample = Math.max(-1, Math.min(1, channels[channel][frame] ?? 0));
      const value = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(offset, value, true);
      offset += 2;
    }
  }
  return wavBlobFromBytes(bytes);
}

export function makeWavBlob(
  seconds = 1,
  sampleRate = 8000,
  channels = 2,
): Blob {
  const frames = Math.max(1, Math.round(seconds * sampleRate));
  const left: number[] = [];
  const right: number[] = [];
  for (let frame = 0; frame < frames; frame++) {
    const value =
      Math.sin((frame / sampleRate) * Math.PI * 2 * 220) * 0.3;
    left.push(value);
    if (channels > 1) right.push(value * 0.8);
  }
  return makeWavBlobFromChannels(
    channels > 1 ? [left, right] : [left],
    sampleRate,
  );
}
