/**
 * Test helper: a valid 16-bit PCM AIFF blob stand-in with the slice and
 * arrayBuffer readers the streamer, import and track-study paths use.
 */
function aiffBlobFromBytes(bytes: Uint8Array): Blob {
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

function extended80(value: number): Uint8Array {
  const out = new Uint8Array(10);
  const exponent = Math.floor(Math.log2(value));
  const exp = exponent + 16383;
  let mantissa = BigInt(value) << BigInt(63 - exponent);
  out[0] = (exp >> 8) & 0x7f;
  out[1] = exp & 0xff;
  for (let i = 9; i >= 2; i--) {
    out[i] = Number(mantissa & 0xffn);
    mantissa >>= 8n;
  }
  return out;
}

/** Build a big-endian 16-bit PCM AIFF blob from explicit channel arrays. */
export function makeAiffBlobFromChannels(
  channels: number[][],
  sampleRate = 8000,
): Blob {
  const frames = channels[0]?.length ?? 0;
  const channelCount = channels.length;
  const blockAlign = channelCount * 2;
  const dataBytes = frames * blockAlign;
  const total = 12 + 26 + 16 + dataBytes;
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };
  tag(0, "FORM");
  view.setUint32(4, total - 8, false);
  tag(8, "AIFF");
  tag(12, "COMM");
  view.setUint32(16, 18, false);
  view.setUint16(20, channelCount, false);
  view.setUint32(22, frames, false);
  view.setUint16(26, 16, false);
  bytes.set(extended80(sampleRate), 28);
  tag(38, "SSND");
  view.setUint32(42, 8 + dataBytes, false);
  view.setUint32(46, 0, false);
  view.setUint32(50, 0, false);
  let offset = 54;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channelCount; channel++) {
      const sample = Math.max(-1, Math.min(1, channels[channel][frame] ?? 0));
      const value = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(offset, value, false);
      offset += 2;
    }
  }
  return aiffBlobFromBytes(bytes);
}
