/** Parsed AIFF / AIFF-C PCM layout used for bounded, windowed playback. */
export interface AiffFormatInfo {
  dataOffset: number;
  blockAlign: number;
  bitsPerSample: number;
  channels: number;
  sampleRate: number;
  frameCount: number;
  format: "int" | "float";
  littleEndian: boolean;
}

export interface AiffHeaderOptions {
  /**
   * Accept a header slice whose SSND body is cut off (duration estimates read
   * only the first 64 KiB). COMM and the SSND offset must still be present.
   */
  allowTruncated?: boolean;
}

export interface AiffPcmFrames {
  left: Float32Array;
  right: Float32Array;
}

export interface AiffPcmReader {
  sampleRate: number;
  channels: number;
  totalFrames: number;
  /** Read a frame range; returns null when the Blob cannot supply it. */
  readFrames(
    startFrame: number,
    frameCount: number,
  ): Promise<AiffPcmFrames | null>;
}

const INTEGER_BITS = [8, 16, 24, 32];
const FLOAT_BITS = [32, 64];

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

/** Decode the 80-bit IEEE extended sample rate stored in COMM. */
function readExtended80(view: DataView, offset: number): number {
  const rawExponent =
    ((view.getUint8(offset) & 0x7f) << 8) | view.getUint8(offset + 1);
  const negative = (view.getUint8(offset) & 0x80) !== 0;
  const hi = view.getUint32(offset + 2, false);
  const lo = view.getUint32(offset + 6, false);
  if (rawExponent === 0 && hi === 0 && lo === 0) return 0;
  if (rawExponent === 0x7fff) return NaN;
  const mantissa = hi * 4294967296 + lo;
  const value = mantissa * Math.pow(2, rawExponent - 16383 - 63);
  return negative ? -value : value;
}

/**
 * Parse a complete AIFF/AIFF-C file (or its leading header slice for a
 * duration read). Supports integer PCM (AIFF/twos big-endian and AIFF-C sowt
 * little-endian, 8/16/24/32-bit) plus AIFF-C float32/float64. Compressed
 * AIFF-C codecs and malformed files return null so callers fall back to full
 * decode.
 */
/** Decode one sample from an AIFF/AIFF-C PCM frame. */
export function readAiffSample(
  view: DataView,
  offset: number,
  info: Pick<AiffFormatInfo, "format" | "littleEndian" | "bitsPerSample">,
): number {
  const little = info.littleEndian;
  let sample: number;
  if (info.format === "float") {
    sample =
      info.bitsPerSample === 64
        ? view.getFloat64(offset, little)
        : view.getFloat32(offset, little);
  } else if (info.bitsPerSample === 8) {
    // AIFF 8-bit PCM is signed, unlike WAV's unsigned bytes.
    sample = view.getInt8(offset) / 128;
  } else if (info.bitsPerSample === 16) {
    sample = view.getInt16(offset, little) / 32768;
  } else if (info.bitsPerSample === 24) {
    let value = little
      ? view.getUint8(offset) |
        (view.getUint8(offset + 1) << 8) |
        (view.getUint8(offset + 2) << 16)
      : (view.getUint8(offset) << 16) |
        (view.getUint8(offset + 1) << 8) |
        view.getUint8(offset + 2);
    if (value & 0x800000) value |= 0xff000000;
    sample = value / 8388608;
  } else {
    sample = view.getInt32(offset, little) / 2147483648;
  }
  return Number.isFinite(sample) ? sample : 0;
}

export function parseAiffHeader(
  buffer: ArrayBuffer,
  options: AiffHeaderOptions = {},
): AiffFormatInfo | null {
  if (buffer.byteLength < 12) return null;
  const view = new DataView(buffer);
  if (readTag(view, 0) !== "FORM") return null;
  const formType = readTag(view, 8);
  if (formType !== "AIFF" && formType !== "AIFC") return null;

  let channels = 0;
  let bitsPerSample = 0;
  let sampleRate = 0;
  let declaredFrames = 0;
  let format: "int" | "float" = "int";
  let littleEndian = false;
  let ssndOffset = -1;
  let ssndSize = 0;
  let ssndBody = -1;
  let ssndTruncated = false;
  const isAifc = formType === "AIFC";

  for (let offset = 12; offset + 8 <= buffer.byteLength;) {
    const tag = readTag(view, offset);
    const size = view.getUint32(offset + 4, false);
    const body = offset + 8;
    const available = buffer.byteLength - body;
    const truncated = size > available;
    if (truncated && tag !== "SSND") break;

    if (tag === "COMM" && !truncated && size >= 18) {
      channels = view.getUint16(body, false);
      declaredFrames = view.getUint32(body + 2, false);
      bitsPerSample = view.getUint16(body + 6, false);
      sampleRate = readExtended80(view, body + 8);
      if (isAifc) {
        if (size < 22) return null;
        const compression = readTag(view, body + 18).toLowerCase();
        if (compression === "none" || compression === "twos") {
          format = "int";
          littleEndian = false;
        } else if (compression === "sowt") {
          format = "int";
          littleEndian = true;
        } else if (compression === "fl32") {
          format = "float";
          bitsPerSample = 32;
        } else if (compression === "fl64") {
          format = "float";
          bitsPerSample = 64;
        } else {
          return null;
        }
      }
    } else if (tag === "SSND") {
      if (size < 8 || available < 8) break;
      ssndBody = body;
      ssndSize = size;
      ssndOffset = view.getUint32(body, false);
      ssndTruncated = truncated;
      if (truncated) break;
    }

    const next = body + size + (size & 1);
    if (next <= offset) break;
    offset = next;
  }

  if (
    !channels ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    ssndOffset < 0 ||
    ssndBody < 0
  ) {
    return null;
  }
  const allowedBits = format === "float" ? FLOAT_BITS : INTEGER_BITS;
  if (!allowedBits.includes(bitsPerSample)) return null;

  const blockAlign = channels * (bitsPerSample / 8);
  const dataStart = ssndBody + 8 + ssndOffset;
  if (!Number.isFinite(dataStart) || dataStart < 0 || dataStart > buffer.byteLength) {
    return null;
  }
  const declaredData = Math.max(0, ssndSize - 8 - ssndOffset);
  const availableData = buffer.byteLength - dataStart;
  if (ssndTruncated && !options.allowTruncated) return null;
  const dataBytes = Math.min(declaredData, availableData);
  const maxDataFrames = Math.floor(dataBytes / blockAlign);
  const frameCount = Math.max(
    0,
    ssndTruncated
      ? declaredFrames || maxDataFrames
      : declaredFrames > 0
        ? Math.min(declaredFrames, maxDataFrames)
        : maxDataFrames,
  );
  if (!frameCount) return null;

  return {
    dataOffset: dataStart,
    blockAlign,
    bitsPerSample,
    channels,
    sampleRate,
    frameCount,
    format,
    littleEndian,
  };
}

/**
 * Open an uncompressed AIFF/AIFF-C Blob for on-demand frame reads. Header and
 * PCM reads use bounded Blob slices, so import and playback never copy the
 * whole file into an ArrayBuffer. Returns null for compressed AIFF-C codecs,
 * malformed files, or non-AIFF Blobs so callers keep the full-byte fallback.
 */
export async function openAiffPcmReader(
  blob: Blob | null | undefined,
  options?: { chunkBytes?: number },
): Promise<AiffPcmReader | null> {
  if (
    !blob ||
    blob.size < 12 ||
    typeof (blob as { slice?: unknown }).slice !== "function"
  ) {
    return null;
  }
  try {
    const headSize = Math.min(blob.size, 1024 * 1024);
    const head = new Uint8Array(await blob.slice(0, headSize).arrayBuffer());
    const headBuffer = head.buffer.slice(
      head.byteOffset,
      head.byteOffset + head.byteLength,
    ) as ArrayBuffer;
    const info = parseAiffHeader(headBuffer, { allowTruncated: true });
    if (!info) return null;
    const availableFrames = Math.floor(
      Math.max(0, blob.size - info.dataOffset) / info.blockAlign,
    );
    const totalFrames = Math.min(info.frameCount, availableFrames);
    if (!(totalFrames > 0)) return null;

    const bytesPerSample = info.bitsPerSample / 8;
    const requested = Math.max(
      1,
      Math.floor(options?.chunkBytes ?? 1024 * 1024),
    );
    const sliceFrames = Math.max(1, Math.floor(requested / info.blockAlign));
    const sourceBlob = blob;

    return {
      sampleRate: info.sampleRate,
      channels: info.channels,
      totalFrames,
      async readFrames(startFrame, frameCount) {
        const start = Math.max(0, Math.floor(startFrame));
        const frames = Math.max(
          0,
          Math.min(totalFrames, start + Math.floor(frameCount)) - start,
        );
        if (frames <= 0) {
          return { left: new Float32Array(0), right: new Float32Array(0) };
        }
        const left = new Float32Array(frames);
        const right = info.channels > 1 ? new Float32Array(frames) : null;
        try {
          for (let read = 0; read < frames; read += sliceFrames) {
            const count = Math.min(sliceFrames, frames - read);
            const byteStart =
              info.dataOffset + (start + read) * info.blockAlign;
            const part = new Uint8Array(
              await sourceBlob
                .slice(byteStart, byteStart + count * info.blockAlign)
                .arrayBuffer(),
            );
            const present = Math.floor(part.byteLength / info.blockAlign);
            if (present <= 0) return null;
            const view = new DataView(
              part.buffer,
              part.byteOffset,
              present * info.blockAlign,
            );
            for (let frame = 0; frame < present; frame++) {
              const base = frame * info.blockAlign;
              left[read + frame] = readAiffSample(view, base, info);
              if (right) {
                right[read + frame] = readAiffSample(
                  view,
                  base + bytesPerSample,
                  info,
                );
              }
            }
            if (present < count) return null;
          }
        } catch {
          return null;
        }
        return { left, right: right ?? left };
      },
    };
  } catch {
    return null;
  }
}
