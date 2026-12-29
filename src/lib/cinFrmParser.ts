export type CinFrmFormatKind =
  | 'mindray-manifest'
  | 'kodak-cineon'
  | 'mindray-binary-embedded'
  | 'raw-binary-container';

export type RecordMediaKind = 'single-frame' | 'cine-loop' | 'unknown';

export interface MindrayManifestData {
  recordTypeCode: number;
  recordTypeLabel: 'Single Frame (FRM)' | 'Cine Loop (CIN)' | 'Unknown';
  assetId: string;
  captureDateIso: string | null;
  captureDateDisplay: string | null;
  sequenceNumber: number | null;
  sequenceRaw: string | null;
  examCode: string | null;
  examName: string | null;
  lineEnding: 'CRLF' | 'LF' | 'NONE';
  filenameMatchesAssetId: boolean;
  extensionMatchesTypeCode: boolean;
}

export interface KodakCineonHeader {
  magic: string;
  endianness: 'big' | 'little';
  imageDataOffset: number;
  fileSizeHeader: number;
  version: string;
  originalFilename: string;
  creationDate: string;
  creationTime: string;
  width: number;
  height: number;
  channels: number;
  bitsPerSample: number;
  orientation: number;
}

export interface EmbeddedFrameInfo {
  index: number;
  mimeType: 'image/jpeg' | 'image/png' | 'image/bmp';
  offset: number;
  length: number;
  width: number | null;
  height: number | null;
}

export interface RasterCandidate {
  headerOffset: number;
  width: number;
  height: number;
  pixelFormat: 'gray8' | 'gray16le' | 'rgb24' | 'rgba32';
  bytesPerPixel: number;
  remainingBytes: number;
}

export interface IntegrityCheck {
  code: string;
  status: 'pass' | 'warning' | 'error';
  message: string;
}

export interface ByteFieldSpan {
  label: string;
  offset: number;
  length: number;
  value: string;
  tone: 'cyan' | 'amber' | 'emerald' | 'slate';
}

export interface ParsedCinFrmMetadata {
  filename: string;
  extension: string;
  sizeBytes: number;
  crc32Hex: string;
  entropyBitsPerByte: number;
  formatKind: CinFrmFormatKind;
  formatLabel: string;
  mediaKind: RecordMediaKind;
  hasPixelData: boolean;
  frameCount: number;
  width: number | null;
  height: number | null;
  manifest: MindrayManifestData | null;
  cineon: KodakCineonHeader | null;
  embeddedFrames: EmbeddedFrameInfo[];
  rasterCandidates: RasterCandidate[];
  extractedStrings: string[];
  byteSpans: ByteFieldSpan[];
  integrityChecks: IntegrityCheck[];
  companionFilename: string | null;
}

export interface StudySessionSummary {
  examCode: string;
  examName: string;
  fileCount: number;
  frmCount: number;
  cinCount: number;
  startIso: string | null;
  endIso: string | null;
  durationSeconds: number;
  sequenceNumbers: number[];
  missingSequences: number[];
}

export interface TimelineEntry {
  filename: string;
  extension: string;
  assetId: string | null;
  timestampIso: string | null;
  timestampDisplay: string | null;
  deltaFromPrevSeconds: number | null;
  sequenceNumber: number | null;
  examCode: string | null;
  examName: string | null;
  mediaKind: RecordMediaKind;
  formatKind: CinFrmFormatKind;
  sizeBytes: number;
  hasWarnings: boolean;
}

export interface StudyTimelineReport {
  totalFiles: number;
  frmCount: number;
  cinCount: number;
  manifestOnlyCount: number;
  pixelBearingCount: number;
  linkedCompanionCount: number;
  warningCount: number;
  sessions: StudySessionSummary[];
  timeline: TimelineEntry[];
}

export interface FileComparisonReport {
  fileA: string;
  fileB: string;
  sizeA: number;
  sizeB: number;
  sizeDeltaBytes: number;
  sameContent: boolean;
  firstDiffOffset: number | null;
  differingByteCount: number;
  timestampDeltaSeconds: number | null;
  differences: Array<{
    field: string;
    valueA: string;
    valueB: string;
  }>;
}

const EXAM_CODE_MAP: Record<string, string> = {
  SMP: 'Small Parts / Smart Planes',
  ABD: 'Abdomen',
  OB: 'Obstetrics',
  OB1: 'Obstetrics (1st Trimester)',
  OB2: 'Obstetrics (2nd/3rd Trimester)',
  GYN: 'Gynecology',
  CAR: 'Cardiology',
  VAS: 'Vascular',
  URO: 'Urology',
  PED: 'Pediatrics',
  MSK: 'Musculoskeletal',
  BRE: 'Breast',
  THY: 'Thyroid',
  NEO: 'Neonatal',
  EM: 'Emergency Medicine',
};

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32Hex(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export function computeEntropy(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < bytes.length; i++) {
    counts[bytes[i]]++;
  }
  let entropy = 0;
  const n = bytes.length;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / n;
    entropy -= p * Math.log2(p);
  }
  return Math.round(entropy * 1000) / 1000;
}

function readAsciiString(bytes: Uint8Array, offset: number, length: number): string {
  const end = Math.min(bytes.length, offset + length);
  let out = '';
  for (let i = offset; i < end; i++) {
    const b = bytes[i];
    if (b === 0) break;
    if (b >= 32 && b <= 126) {
      out += String.fromCharCode(b);
    }
  }
  return out.trim();
}

export function extractAsciiStrings(bytes: Uint8Array, minLen = 4, maxStrings = 32): string[] {
  const results: string[] = [];
  const seen = new Set<string>();
  let current = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 32 && b <= 126) {
      current += String.fromCharCode(b);
    } else {
      if (current.length >= minLen) {
        const trimmed = current.trim();
        if (trimmed.length >= minLen && !seen.has(trimmed)) {
          seen.add(trimmed);
          results.push(trimmed);
          if (results.length >= maxStrings) return results;
        }
      }
      current = '';
    }
  }
  if (current.length >= minLen) {
    const trimmed = current.trim();
    if (trimmed.length >= minLen && !seen.has(trimmed)) {
      results.push(trimmed);
    }
  }
  return results;
}

export function lookupExamName(code: string | null): string | null {
  if (!code) return null;
  const upper = code.toUpperCase();
  return EXAM_CODE_MAP[upper] ?? `Clinical Preset (${upper})`;
}

export function parseMindrayAssetId(assetId: string): {
  captureDateIso: string | null;
  captureDateDisplay: string | null;
  sequenceNumber: number | null;
  sequenceRaw: string | null;
  examCode: string | null;
  examName: string | null;
} {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{4})([A-Za-z0-9]{2,6})$/.exec(assetId);
  if (!match) {
    return {
      captureDateIso: null,
      captureDateDisplay: null,
      sequenceNumber: null,
      sequenceRaw: null,
      examCode: null,
      examName: null,
    };
  }
  const [, yyyy, mm, dd, hh, mi, ss, seqStr, examCodeRaw] = match;
  const examCode = examCodeRaw.toUpperCase();
  const captureDateIso = `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}Z`;
  const captureDateDisplay = `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
  return {
    captureDateIso,
    captureDateDisplay,
    sequenceNumber: Number.parseInt(seqStr, 10),
    sequenceRaw: seqStr,
    examCode,
    examName: lookupExamName(examCode),
  };
}

function tryParseMindrayManifest(
  filename: string,
  extension: string,
  bytes: Uint8Array,
): { manifest: MindrayManifestData; byteSpans: ByteFieldSpan[] } | null {
  if (bytes.length < 4 || bytes.length > 512) return null;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const isPrintable = b >= 32 && b <= 126;
    const isLineBreak = b === 10 || b === 13 || b === 9;
    if (!isPrintable && !isLineBreak) return null;
  }

  const text = new TextDecoder('ascii').decode(bytes);
  const lineEnding: 'CRLF' | 'LF' | 'NONE' = text.includes('\r\n')
    ? 'CRLF'
    : text.includes('\n')
      ? 'LF'
      : 'NONE';

  const rawLines = text.split(/\r?\n/).filter((l) => l.length > 0);
  if (rawLines.length < 2) return null;

  const typeCodeMatch = /^([12])$/.exec(rawLines[0].trim());
  if (!typeCodeMatch) return null;

  const recordTypeCode = Number.parseInt(typeCodeMatch[1], 10);
  const assetId = rawLines[1].trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(assetId)) return null;

  const stem = filename.replace(/\.[^.]+$/, '');
  const extUpper = extension.toUpperCase();
  const parsedId = parseMindrayAssetId(assetId);

  const recordTypeLabel =
    recordTypeCode === 1
      ? 'Single Frame (FRM)'
      : recordTypeCode === 2
        ? 'Cine Loop (CIN)'
        : 'Unknown';

  const extensionMatchesTypeCode =
    (recordTypeCode === 1 && extUpper === 'FRM') ||
    (recordTypeCode === 2 && extUpper === 'CIN');

  const manifest: MindrayManifestData = {
    recordTypeCode,
    recordTypeLabel,
    assetId,
    ...parsedId,
    lineEnding,
    filenameMatchesAssetId: stem.toUpperCase() === assetId.toUpperCase(),
    extensionMatchesTypeCode,
  };

  const sepLen = lineEnding === 'CRLF' ? 2 : lineEnding === 'LF' ? 1 : 0;
  const line1Len = rawLines[0].length;
  const assetStart = line1Len + sepLen;
  const byteSpans: ByteFieldSpan[] = [
    {
      label: 'Record Type Code',
      offset: 0,
      length: line1Len,
      value: `${recordTypeCode} (${recordTypeLabel})`,
      tone: 'cyan',
    },
  ];
  if (sepLen > 0) {
    byteSpans.push({
      label: 'Header Terminator',
      offset: line1Len,
      length: sepLen,
      value: lineEnding,
      tone: 'slate',
    });
  }

  if (parsedId.captureDateDisplay && assetId.length >= 21) {
    byteSpans.push(
      {
        label: 'Capture Timestamp (YYYYMMDDHHMMSS)',
        offset: assetStart,
        length: 14,
        value: parsedId.captureDateDisplay,
        tone: 'emerald',
      },
      {
        label: 'Acquisition Sequence',
        offset: assetStart + 14,
        length: 4,
        value: `#${parsedId.sequenceRaw}`,
        tone: 'amber',
      },
      {
        label: 'Exam Preset Code',
        offset: assetStart + 18,
        length: assetId.length - 18,
        value: `${parsedId.examCode} (${parsedId.examName})`,
        tone: 'cyan',
      },
    );
  } else {
    byteSpans.push({
      label: 'Asset Reference ID',
      offset: assetStart,
      length: assetId.length,
      value: assetId,
      tone: 'emerald',
    });
  }

  const trailingStart = assetStart + assetId.length;
  if (trailingStart < bytes.length) {
    byteSpans.push({
      label: 'Trailing Delimiter',
      offset: trailingStart,
      length: bytes.length - trailingStart,
      value: lineEnding,
      tone: 'slate',
    });
  }

  return { manifest, byteSpans };
}

function tryParseKodakCineon(
  bytes: Uint8Array,
): { cineon: KodakCineonHeader; byteSpans: ByteFieldSpan[] } | null {
  if (bytes.length < 768) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magicBE = view.getUint32(0, false);
  let littleEndian = false;
  if (magicBE === 0x802a5fd7) {
    littleEndian = false;
  } else if (magicBE === 0xd75f2a80) {
    littleEndian = true;
  } else {
    return null;
  }

  const imageDataOffset = view.getUint32(4, littleEndian);
  const fileSizeHeader = view.getUint32(20, littleEndian);
  const version = readAsciiString(bytes, 24, 8) || 'V4.5';
  const originalFilename = readAsciiString(bytes, 32, 100);
  const creationDate = readAsciiString(bytes, 132, 12);
  const creationTime = readAsciiString(bytes, 144, 12);
  const orientation = bytes[192];
  const channels = bytes[193] || 3;
  const bitsPerSample = bytes[202] || 10;
  const width = view.getUint32(204, littleEndian);
  const height = view.getUint32(208, littleEndian);

  if (width === 0 || height === 0 || width > 16384 || height > 16384) {
    return null;
  }

  const cineon: KodakCineonHeader = {
    magic: `0x${magicBE.toString(16).toUpperCase().padStart(8, '0')}`,
    endianness: littleEndian ? 'little' : 'big',
    imageDataOffset,
    fileSizeHeader,
    version,
    originalFilename,
    creationDate,
    creationTime,
    width,
    height,
    channels,
    bitsPerSample,
    orientation,
  };

  const byteSpans: ByteFieldSpan[] = [
    { label: 'Cineon Magic', offset: 0, length: 4, value: cineon.magic, tone: 'cyan' },
    { label: 'Image Data Offset', offset: 4, length: 4, value: `${imageDataOffset} bytes`, tone: 'amber' },
    { label: 'File Size Field', offset: 20, length: 4, value: `${fileSizeHeader} bytes`, tone: 'slate' },
    { label: 'Format Version', offset: 24, length: 8, value: version, tone: 'emerald' },
    { label: 'Source Filename', offset: 32, length: 100, value: originalFilename || 'N/A', tone: 'slate' },
    { label: 'Image Width', offset: 204, length: 4, value: `${width} px`, tone: 'cyan' },
    { label: 'Image Height', offset: 208, length: 4, value: `${height} px`, tone: 'cyan' },
  ];

  return { cineon, byteSpans };
}

function parseJpegDimensions(bytes: Uint8Array, start: number, end: number): { width: number | null; height: number | null } {
  let i = start + 2;
  while (i + 9 < end) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    while (i < end && bytes[i] === 0xff) i++;
    if (i >= end) break;
    const marker = bytes[i];
    i++;
    if (marker === 0xd8 || marker === 0xd9) continue;
    if (i + 2 > end) break;
    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (segLen < 2 || i + segLen > end) break;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (i + 7 <= end) {
        const height = (bytes[i + 3] << 8) | bytes[i + 4];
        const width = (bytes[i + 5] << 8) | bytes[i + 6];
        return { width, height };
      }
    }
    i += segLen;
  }
  return { width: null, height: null };
}

export function scanEmbeddedFrames(bytes: Uint8Array): EmbeddedFrameInfo[] {
  const frames: EmbeddedFrameInfo[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 0;

  while (i < bytes.length - 8 && frames.length < 256) {
    // PNG signature: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[i] === 0x89 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x4e &&
      bytes[i + 3] === 0x47 &&
      bytes[i + 4] === 0x0d &&
      bytes[i + 5] === 0x0a &&
      bytes[i + 6] === 0x1a &&
      bytes[i + 7] === 0x0a
    ) {
      let width: number | null = null;
      let height: number | null = null;
      if (i + 24 <= bytes.length) {
        width = view.getUint32(i + 16, false);
        height = view.getUint32(i + 20, false);
      }
      // Walk PNG chunks to find IEND
      let pos = i + 8;
      let foundEnd = -1;
      while (pos + 12 <= bytes.length) {
        const chunkLen = view.getUint32(pos, false);
        const isIend =
          bytes[pos + 4] === 0x49 &&
          bytes[pos + 5] === 0x45 &&
          bytes[pos + 6] === 0x4e &&
          bytes[pos + 7] === 0x44;
        pos += 12 + chunkLen;
        if (pos > bytes.length) break;
        if (isIend) {
          foundEnd = pos;
          break;
        }
      }
      if (foundEnd > i) {
        frames.push({
          index: frames.length,
          mimeType: 'image/png',
          offset: i,
          length: foundEnd - i,
          width,
          height,
        });
        i = foundEnd;
        continue;
      }
    }

    // JPEG signature: FF D8 FF (E0..FE or DB/C0)
    if (
      bytes[i] === 0xff &&
      bytes[i + 1] === 0xd8 &&
      bytes[i + 2] === 0xff &&
      (bytes[i + 3] >= 0xc0 && bytes[i + 3] <= 0xfe)
    ) {
      let end = -1;
      for (let j = i + 4; j < bytes.length - 1; j++) {
        if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) {
          end = j + 2;
          break;
        }
      }
      if (end > i + 32) {
        const dims = parseJpegDimensions(bytes, i, end);
        frames.push({
          index: frames.length,
          mimeType: 'image/jpeg',
          offset: i,
          length: end - i,
          width: dims.width,
          height: dims.height,
        });
        i = end;
        continue;
      }
    }

    // BMP signature: 42 4D + valid file size + DIB header size (40/108/124)
    if (bytes[i] === 0x42 && bytes[i + 1] === 0x4d && i + 54 <= bytes.length) {
      const bmpSize = view.getUint32(i + 2, true);
      const dibSize = view.getUint32(i + 14, true);
      if (
        bmpSize >= 54 &&
        i + bmpSize <= bytes.length &&
        (dibSize === 40 || dibSize === 108 || dibSize === 124)
      ) {
        const width = Math.abs(view.getInt32(i + 18, true));
        const height = Math.abs(view.getInt32(i + 22, true));
        if (width > 0 && width <= 8192 && height > 0 && height <= 8192) {
          frames.push({
            index: frames.length,
            mimeType: 'image/bmp',
            offset: i,
            length: bmpSize,
            width,
            height,
          });
          i += bmpSize;
          continue;
        }
      }
    }

    i++;
  }

  return frames;
}

function inferRasterCandidates(sizeBytes: number): RasterCandidate[] {
  if (sizeBytes < 64) return [];
  const candidates: RasterCandidate[] = [];
  const commonOffsets = [0, 64, 128, 256, 512, 768, 1024, 2048];
  const commonSizes: Array<[number, number]> = [
    [640, 480],
    [800, 600],
    [1024, 768],
    [512, 512],
    [320, 240],
    [256, 256],
    [128, 128],
    [64, 64],
  ];
  const formats: Array<{ fmt: RasterCandidate['pixelFormat']; bpp: number }> = [
    { fmt: 'gray8', bpp: 1 },
    { fmt: 'gray16le', bpp: 2 },
    { fmt: 'rgb24', bpp: 3 },
    { fmt: 'rgba32', bpp: 4 },
  ];

  for (const offset of commonOffsets) {
    if (offset >= sizeBytes) continue;
    const payload = sizeBytes - offset;
    for (const [w, h] of commonSizes) {
      for (const { fmt, bpp } of formats) {
        const frameBytes = w * h * bpp;
        if (frameBytes > 0 && payload >= frameBytes && payload % frameBytes === 0) {
          candidates.push({
            headerOffset: offset,
            width: w,
            height: h,
            pixelFormat: fmt,
            bytesPerPixel: bpp,
            remainingBytes: payload,
          });
          if (candidates.length >= 6) return candidates;
        }
      }
    }
  }
  return candidates;
}

export function decodeKodakCineonToRgba(
  bytes: Uint8Array,
  header: KodakCineonHeader,
): Uint8ClampedArray {
  const { width, height, imageDataOffset, bitsPerSample, channels, endianness } = header;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const littleEndian = endianness === 'little';

  if (bitsPerSample === 10 && channels >= 3) {
    let offset = imageDataOffset;
    for (let p = 0; p < width * height; p++) {
      if (offset + 4 > bytes.length) break;
      const word = view.getUint32(offset, littleEndian);
      offset += 4;
      const r10 = (word >>> 22) & 0x3ff;
      const g10 = (word >>> 12) & 0x3ff;
      const b10 = (word >>> 2) & 0x3ff;
      rgba[p * 4] = Math.round((r10 / 1023) * 255);
      rgba[p * 4 + 1] = Math.round((g10 / 1023) * 255);
      rgba[p * 4 + 2] = Math.round((b10 / 1023) * 255);
      rgba[p * 4 + 3] = 255;
    }
  } else {
    let offset = imageDataOffset;
    for (let p = 0; p < width * height; p++) {
      if (channels === 1) {
        const v = offset < bytes.length ? bytes[offset++] : 0;
        rgba[p * 4] = v;
        rgba[p * 4 + 1] = v;
        rgba[p * 4 + 2] = v;
        rgba[p * 4 + 3] = 255;
      } else {
        rgba[p * 4] = offset < bytes.length ? bytes[offset++] : 0;
        rgba[p * 4 + 1] = offset < bytes.length ? bytes[offset++] : 0;
        rgba[p * 4 + 2] = offset < bytes.length ? bytes[offset++] : 0;
        rgba[p * 4 + 3] = channels >= 4 && offset < bytes.length ? bytes[offset++] : 255;
      }
    }
  }
  return rgba;
}

export function decodeRawRasterToRgba(
  bytes: Uint8Array,
  options: {
    offset: number;
    width: number;
    height: number;
    pixelFormat: 'gray8' | 'gray16le' | 'rgb24' | 'rgba32';
  },
): Uint8ClampedArray {
  const { offset, width, height, pixelFormat } = options;
  const rgba = new Uint8ClampedArray(width * height * 4);
  let ptr = Math.max(0, offset);

  for (let p = 0; p < width * height; p++) {
    if (pixelFormat === 'gray8') {
      const v = ptr < bytes.length ? bytes[ptr++] : 0;
      rgba[p * 4] = v;
      rgba[p * 4 + 1] = v;
      rgba[p * 4 + 2] = v;
      rgba[p * 4 + 3] = 255;
    } else if (pixelFormat === 'gray16le') {
      const lo = ptr < bytes.length ? bytes[ptr++] : 0;
      const hi = ptr < bytes.length ? bytes[ptr++] : 0;
      const v = ((hi << 8) | lo) >>> 8;
      rgba[p * 4] = v;
      rgba[p * 4 + 1] = v;
      rgba[p * 4 + 2] = v;
      rgba[p * 4 + 3] = 255;
    } else if (pixelFormat === 'rgb24') {
      rgba[p * 4] = ptr < bytes.length ? bytes[ptr++] : 0;
      rgba[p * 4 + 1] = ptr < bytes.length ? bytes[ptr++] : 0;
      rgba[p * 4 + 2] = ptr < bytes.length ? bytes[ptr++] : 0;
      rgba[p * 4 + 3] = 255;
    } else {
      rgba[p * 4] = ptr < bytes.length ? bytes[ptr++] : 0;
      rgba[p * 4 + 1] = ptr < bytes.length ? bytes[ptr++] : 0;
      rgba[p * 4 + 2] = ptr < bytes.length ? bytes[ptr++] : 0;
      rgba[p * 4 + 3] = ptr < bytes.length ? bytes[ptr++] : 255;
    }
  }
  return rgba;
}

export function parseCinFrmFile(
  filename: string,
  bytes: Uint8Array,
  companionFilename: string | null = null,
): ParsedCinFrmMetadata {
  const extMatch = /\.([^.]+)$/.exec(filename);
  const extension = (extMatch ? extMatch[1] : '').toUpperCase();
  const crc32Hex = computeCrc32Hex(bytes);
  const entropyBitsPerByte = computeEntropy(bytes);
  const extractedStrings = extractAsciiStrings(bytes);
  const integrityChecks: IntegrityCheck[] = [];

  if (bytes.length === 0) {
    integrityChecks.push({
      code: 'EMPTY_FILE',
      status: 'error',
      message: 'File is 0 bytes and contains no header or media payload.',
    });
  }

  // 1. Check Mindray text manifest / pointer stub
  const mindrayManifest = tryParseMindrayManifest(filename, extension, bytes);
  if (mindrayManifest) {
    const { manifest, byteSpans } = mindrayManifest;
    integrityChecks.push({
      code: 'MINDRAY_MANIFEST_SIGNATURE',
      status: 'pass',
      message: `Valid Mindray ${manifest.recordTypeLabel} pointer manifest (${bytes.length} bytes, ${manifest.lineEnding}).`,
    });

    if (manifest.extensionMatchesTypeCode) {
      integrityChecks.push({
        code: 'EXT_TYPE_MATCH',
        status: 'pass',
        message: `Extension .${extension} matches header type code ${manifest.recordTypeCode}.`,
      });
    } else {
      integrityChecks.push({
        code: 'EXT_TYPE_MISMATCH',
        status: 'warning',
        message: `Extension .${extension} does not match internal type code ${manifest.recordTypeCode} (${manifest.recordTypeLabel}).`,
      });
    }

    if (manifest.filenameMatchesAssetId) {
      integrityChecks.push({
        code: 'ASSET_ID_MATCH',
        status: 'pass',
        message: `Filename stem matches internal asset reference "${manifest.assetId}".`,
      });
    } else {
      integrityChecks.push({
        code: 'ASSET_ID_MISMATCH',
        status: 'warning',
        message: `Filename stem differs from internal asset reference "${manifest.assetId}".`,
      });
    }

    if (companionFilename) {
      integrityChecks.push({
        code: 'COMPANION_LINKED',
        status: 'pass',
        message: `Companion media "${companionFilename}" is linked to this manifest.`,
      });
    } else {
      integrityChecks.push({
        code: 'MANIFEST_ONLY_STUB',
        status: 'warning',
        message:
          'Index/pointer stub only (no embedded ultrasound pixel raster in this 26-byte file). Upload a matching companion BMP/JPG/PNG/AVI or full binary container to render pixels.',
      });
    }

    return {
      filename,
      extension,
      sizeBytes: bytes.length,
      crc32Hex,
      entropyBitsPerByte,
      formatKind: 'mindray-manifest',
      formatLabel: 'Mindray Study Index Manifest',
      mediaKind: manifest.recordTypeCode === 2 ? 'cine-loop' : 'single-frame',
      hasPixelData: companionFilename !== null,
      frameCount: companionFilename ? 1 : 0,
      width: null,
      height: null,
      manifest,
      cineon: null,
      embeddedFrames: [],
      rasterCandidates: [],
      extractedStrings,
      byteSpans,
      integrityChecks,
      companionFilename,
    };
  }

  // 2. Check Kodak Cineon (.CIN)
  const cineonParsed = tryParseKodakCineon(bytes);
  if (cineonParsed) {
    const { cineon, byteSpans } = cineonParsed;
    integrityChecks.push({
      code: 'CINEON_MAGIC_VALID',
      status: 'pass',
      message: `Valid Kodak Cineon ${cineon.version} (${cineon.endianness}-endian, ${cineon.width}x${cineon.height}, ${cineon.bitsPerSample}-bit).`,
    });
    if (cineon.imageDataOffset >= bytes.length) {
      integrityChecks.push({
        code: 'CINEON_TRUNCATED',
        status: 'error',
        message: `Image data offset (${cineon.imageDataOffset}) exceeds file size (${bytes.length}).`,
      });
    }
    return {
      filename,
      extension,
      sizeBytes: bytes.length,
      crc32Hex,
      entropyBitsPerByte,
      formatKind: 'kodak-cineon',
      formatLabel: 'Kodak Cineon Raster (.CIN)',
      mediaKind: 'single-frame',
      hasPixelData: cineon.imageDataOffset < bytes.length,
      frameCount: 1,
      width: cineon.width,
      height: cineon.height,
      manifest: null,
      cineon,
      embeddedFrames: [],
      rasterCandidates: [],
      extractedStrings,
      byteSpans,
      integrityChecks,
      companionFilename,
    };
  }

  // 3. Check embedded JPEG / PNG / BMP frames inside Mindray binary .FRM / .CIN
  const embeddedFrames = scanEmbeddedFrames(bytes);
  if (embeddedFrames.length > 0) {
    const first = embeddedFrames[0];
    const byteSpans: ByteFieldSpan[] = [
      {
        label: 'Container Header',
        offset: 0,
        length: Math.min(first.offset, bytes.length),
        value: first.offset > 0 ? `${first.offset} bytes binary header` : 'Direct image stream',
        tone: 'slate',
      },
      ...embeddedFrames.slice(0, 8).map((f) => ({
        label: `Frame #${f.index + 1} (${f.mimeType.replace('image/', '').toUpperCase()})`,
        offset: f.offset,
        length: f.length,
        value: `${f.width ?? '?'}x${f.height ?? '?'} · ${f.length} B`,
        tone: (f.index % 2 === 0 ? 'cyan' : 'emerald') as 'cyan' | 'emerald',
      })),
    ];

    integrityChecks.push({
      code: 'EMBEDDED_FRAMES_FOUND',
      status: 'pass',
      message: `Decoded ${embeddedFrames.length} embedded ${first.mimeType.replace('image/', '').toUpperCase()} frame(s) inside binary .${extension} container.`,
    });

    return {
      filename,
      extension,
      sizeBytes: bytes.length,
      crc32Hex,
      entropyBitsPerByte,
      formatKind: 'mindray-binary-embedded',
      formatLabel:
        embeddedFrames.length > 1
          ? `Binary Cine Container (${embeddedFrames.length} Frames)`
          : 'Binary Frame Container (Embedded Image)',
      mediaKind:
        embeddedFrames.length > 1 || extension === 'CIN' ? 'cine-loop' : 'single-frame',
      hasPixelData: true,
      frameCount: embeddedFrames.length,
      width: first.width,
      height: first.height,
      manifest: null,
      cineon: null,
      embeddedFrames,
      rasterCandidates: [],
      extractedStrings,
      byteSpans,
      integrityChecks,
      companionFilename,
    };
  }

  // 4. Generic / Proprietary Raw Binary Container
  const rasterCandidates = inferRasterCandidates(bytes.length);
  integrityChecks.push({
    code: 'PROPRIETARY_BINARY',
    status: 'warning',
    message:
      rasterCandidates.length > 0
        ? `Uncompressed binary payload detected (${rasterCandidates.length} candidate raster geometries). Use Raw Raster Controls to calibrate.`
        : 'Proprietary binary container without standard magic bytes. Hex inspector and manual raw raster decoder are available.',
  });

  const best = rasterCandidates[0] ?? null;
  return {
    filename,
    extension,
    sizeBytes: bytes.length,
    crc32Hex,
    entropyBitsPerByte,
    formatKind: 'raw-binary-container',
    formatLabel: 'Raw / Proprietary Binary Container',
    mediaKind: extension === 'CIN' ? 'cine-loop' : extension === 'FRM' ? 'single-frame' : 'unknown',
    hasPixelData: bytes.length >= 64,
    frameCount: best ? Math.max(1, Math.floor(best.remainingBytes / (best.width * best.height * best.bytesPerPixel))) : 1,
    width: best?.width ?? null,
    height: best?.height ?? null,
    manifest: null,
    cineon: null,
    embeddedFrames: [],
    rasterCandidates,
    extractedStrings,
    byteSpans: [
      {
        label: 'Leading Bytes (Header Candidate)',
        offset: 0,
        length: Math.min(64, bytes.length),
        value: `Entropy ${entropyBitsPerByte} bits/byte`,
        tone: 'amber',
      },
    ],
    integrityChecks,
    companionFilename,
  };
}

export function formatHexDump(
  bytes: Uint8Array,
  offset = 0,
  length = 256,
  bytesPerRow = 16,
): {
  offset: number;
  length: number;
  totalBytes: number;
  rows: Array<{ offsetHex: string; hexBytes: string[]; ascii: string }>;
  text: string;
} {
  const safeOffset = Math.max(0, Math.min(offset, bytes.length));
  const safeLength = Math.max(0, Math.min(length, bytes.length - safeOffset));
  const rows: Array<{ offsetHex: string; hexBytes: string[]; ascii: string }> = [];
  const lines: string[] = [];

  for (let i = 0; i < safeLength; i += bytesPerRow) {
    const rowOffset = safeOffset + i;
    const offsetHex = rowOffset.toString(16).toUpperCase().padStart(8, '0');
    const hexBytes: string[] = [];
    let ascii = '';
    for (let j = 0; j < bytesPerRow; j++) {
      if (i + j < safeLength) {
        const b = bytes[rowOffset + j];
        hexBytes.push(b.toString(16).toUpperCase().padStart(2, '0'));
        ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.';
      } else {
        hexBytes.push('  ');
        ascii += ' ';
      }
    }
    rows.push({ offsetHex, hexBytes, ascii });
    lines.push(`${offsetHex}  ${hexBytes.slice(0, 8).join(' ')}  ${hexBytes.slice(8).join(' ')}  |${ascii}|`);
  }

  return {
    offset: safeOffset,
    length: safeLength,
    totalBytes: bytes.length,
    rows,
    text: lines.join('\n'),
  };
}

export function analyzeStudyCollection(files: ParsedCinFrmMetadata[]): StudyTimelineReport {
  const timelineRaw: TimelineEntry[] = files.map((f) => {
    const tsIso = f.manifest?.captureDateIso ?? null;
    const tsDisplay = f.manifest?.captureDateDisplay ?? null;
    return {
      filename: f.filename,
      extension: f.extension,
      assetId: f.manifest?.assetId ?? null,
      timestampIso: tsIso,
      timestampDisplay: tsDisplay,
      deltaFromPrevSeconds: null,
      sequenceNumber: f.manifest?.sequenceNumber ?? null,
      examCode: f.manifest?.examCode ?? null,
      examName: f.manifest?.examName ?? null,
      mediaKind: f.mediaKind,
      formatKind: f.formatKind,
      sizeBytes: f.sizeBytes,
      hasWarnings: f.integrityChecks.some((c) => c.status === 'warning' || c.status === 'error'),
    };
  });

  timelineRaw.sort((a, b) => {
    if (a.timestampIso && b.timestampIso) {
      return a.timestampIso.localeCompare(b.timestampIso);
    }
    if (a.timestampIso) return -1;
    if (b.timestampIso) return 1;
    return a.filename.localeCompare(b.filename);
  });

  let prevMs: number | null = null;
  for (const item of timelineRaw) {
    if (item.timestampIso) {
      const ms = Date.parse(item.timestampIso);
      if (prevMs !== null && Number.isFinite(ms)) {
        item.deltaFromPrevSeconds = Math.round((ms - prevMs) / 1000);
      }
      prevMs = ms;
    }
  }

  const sessionMap = new Map<string, TimelineEntry[]>();
  for (const item of timelineRaw) {
    const key = item.examCode ?? 'UNCLASSIFIED';
    const list = sessionMap.get(key) ?? [];
    list.push(item);
    sessionMap.set(key, list);
  }

  const sessions: StudySessionSummary[] = [];
  for (const [examCode, items] of sessionMap.entries()) {
    const seqNums = items
      .map((i) => i.sequenceNumber)
      .filter((n): n is number => n !== null)
      .sort((a, b) => a - b);

    const missingSequences: number[] = [];
    if (seqNums.length > 0) {
      const seqSet = new Set(seqNums);
      const start = Math.min(1, seqNums[0]);
      const maxSeq = seqNums[seqNums.length - 1];
      for (let n = start; n <= maxSeq; n++) {
        if (!seqSet.has(n)) missingSequences.push(n);
      }
    }

    const timestamps = items
      .map((i) => i.timestampIso)
      .filter((t): t is string => t !== null)
      .sort();
    const startIso = timestamps[0] ?? null;
    const endIso = timestamps[timestamps.length - 1] ?? null;
    const durationSeconds =
      startIso && endIso ? Math.round((Date.parse(endIso) - Date.parse(startIso)) / 1000) : 0;

    sessions.push({
      examCode,
      examName: examCode === 'UNCLASSIFIED' ? 'Unclassified Binary Media' : (lookupExamName(examCode) ?? examCode),
      fileCount: items.length,
      frmCount: items.filter((i) => i.extension === 'FRM').length,
      cinCount: items.filter((i) => i.extension === 'CIN').length,
      startIso,
      endIso,
      durationSeconds,
      sequenceNumbers: seqNums,
      missingSequences,
    });
  }

  return {
    totalFiles: files.length,
    frmCount: files.filter((f) => f.extension === 'FRM').length,
    cinCount: files.filter((f) => f.extension === 'CIN').length,
    manifestOnlyCount: files.filter((f) => f.formatKind === 'mindray-manifest' && !f.companionFilename).length,
    pixelBearingCount: files.filter((f) => f.hasPixelData).length,
    linkedCompanionCount: files.filter((f) => f.companionFilename !== null).length,
    warningCount: files.filter((f) => f.integrityChecks.some((c) => c.status !== 'pass')).length,
    sessions,
    timeline: timelineRaw,
  };
}

export function compareCinFrmFiles(
  metaA: ParsedCinFrmMetadata,
  bytesA: Uint8Array,
  metaB: ParsedCinFrmMetadata,
  bytesB: Uint8Array,
): FileComparisonReport {
  const maxLen = Math.max(bytesA.length, bytesB.length);
  let firstDiffOffset: number | null = null;
  let differingByteCount = 0;

  for (let i = 0; i < maxLen; i++) {
    const a = i < bytesA.length ? bytesA[i] : -1;
    const b = i < bytesB.length ? bytesB[i] : -1;
    if (a !== b) {
      if (firstDiffOffset === null) firstDiffOffset = i;
      differingByteCount++;
    }
  }

  let timestampDeltaSeconds: number | null = null;
  if (metaA.manifest?.captureDateIso && metaB.manifest?.captureDateIso) {
    timestampDeltaSeconds = Math.round(
      (Date.parse(metaB.manifest.captureDateIso) - Date.parse(metaA.manifest.captureDateIso)) / 1000,
    );
  }

  const differences: Array<{ field: string; valueA: string; valueB: string }> = [];
  const check = (field: string, valA: string, valB: string) => {
    if (valA !== valB) differences.push({ field, valueA: valA, valueB: valB });
  };

  check('Format Kind', metaA.formatKind, metaB.formatKind);
  check('Media Kind', metaA.mediaKind, metaB.mediaKind);
  check('Size (bytes)', String(metaA.sizeBytes), String(metaB.sizeBytes));
  check('CRC-32', metaA.crc32Hex, metaB.crc32Hex);
  check('Frame Count', String(metaA.frameCount), String(metaB.frameCount));
  if (metaA.manifest || metaB.manifest) {
    check('Record Type Code', String(metaA.manifest?.recordTypeCode ?? 'N/A'), String(metaB.manifest?.recordTypeCode ?? 'N/A'));
    check('Asset ID', metaA.manifest?.assetId ?? 'N/A', metaB.manifest?.assetId ?? 'N/A');
    check('Capture Timestamp', metaA.manifest?.captureDateDisplay ?? 'N/A', metaB.manifest?.captureDateDisplay ?? 'N/A');
    check('Sequence Number', metaA.manifest?.sequenceRaw ?? 'N/A', metaB.manifest?.sequenceRaw ?? 'N/A');
    check('Exam Preset', metaA.manifest?.examCode ?? 'N/A', metaB.manifest?.examCode ?? 'N/A');
  }

  return {
    fileA: metaA.filename,
    fileB: metaB.filename,
    sizeA: bytesA.length,
    sizeB: bytesB.length,
    sizeDeltaBytes: bytesB.length - bytesA.length,
    sameContent: differingByteCount === 0,
    firstDiffOffset,
    differingByteCount,
    timestampDeltaSeconds,
    differences,
  };
}
