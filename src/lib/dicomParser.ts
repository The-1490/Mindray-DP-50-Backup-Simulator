import { buildDp50ColorLut, type Dp50DspControls } from './dp50DscEngine';

export interface Dp50DicomUsRegion {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  phyDeltaXCmPerPx: number;
  phyDeltaYCmPerPx: number;
}

export interface Dp50DicomFrameRange {
  index: number;
  offset: number;
  length: number;
}

export interface Dp50DicomMeta {
  transferSyntaxUid: string;
  transferSyntaxLabel: string;
  isEncapsulated: boolean;
  isJpeg: boolean;
  patientName: string;
  patientId: string;
  patientSex: string;
  patientBirthDate: string | null;
  studyDate: string;
  studyTime: string;
  studyDateDisplay: string;
  studyDescription: string;
  modality: string;
  manufacturer: string;
  modelName: string;
  softwareVersions: string;
  studyInstanceUid: string;
  seriesInstanceUid: string;
  sopInstanceUid: string;
  rows: number;
  columns: number;
  samplesPerPixel: number;
  photometricInterpretation: string;
  planarConfiguration: number;
  bitsAllocated: number;
  bitsStored: number;
  pixelRepresentation: number;
  numberOfFrames: number;
  frameTimeMs: number | null;
  fps: number;
  windowCenter: number | null;
  windowWidth: number | null;
  pixelDataOffset: number;
  pixelDataLength: number;
  usRegion: Dp50DicomUsRegion | null;
  frameRanges: Dp50DicomFrameRange[];
}

export type Dp50DicomDecodedFrame =
  | { kind: 'rgba'; width: number; height: number; rgba: Uint8ClampedArray }
  | { kind: 'jpeg'; width: number; height: number; bytes: Uint8Array };

const LONG_EXPLICIT_VRS = new Set([
  'OB',
  'OD',
  'OF',
  'OL',
  'OV',
  'OW',
  'SQ',
  'SV',
  'UC',
  'UN',
  'UR',
  'UT',
  'UV',
]);

const TRANSFER_SYNTAX_LABELS: Record<string, string> = {
  '1.2.840.10008.1.2': 'Implicit VR Little Endian',
  '1.2.840.10008.1.2.1': 'Explicit VR Little Endian',
  '1.2.840.10008.1.2.2': 'Explicit VR Big Endian',
  '1.2.840.10008.1.2.4.50': 'JPEG Baseline (Process 1)',
  '1.2.840.10008.1.2.4.51': 'JPEG Extended (Process 2 & 4)',
  '1.2.840.10008.1.2.4.57': 'JPEG Lossless',
  '1.2.840.10008.1.2.4.70': 'JPEG Lossless SV1',
  '1.2.840.10008.1.2.4.90': 'JPEG 2000 Lossless',
  '1.2.840.10008.1.2.4.91': 'JPEG 2000',
  '1.2.840.10008.1.2.5': 'RLE Lossless',
};

const asciiDecoder = new TextDecoder('utf-8', { fatal: false });

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  if (len <= 0 || start >= bytes.length) return '';
  const end = Math.min(bytes.length, start + len);
  return asciiDecoder.decode(bytes.subarray(start, end)).replace(/\0+$/g, '').trim();
}

function formatDicomDateTime(da: string, tm: string): string {
  const cleanDa = da.replace(/\D/g, '');
  const cleanTm = tm.replace(/\D/g, '');
  if (cleanDa.length < 8) return da || 'Unknown Date';
  const y = cleanDa.slice(0, 4);
  const m = cleanDa.slice(4, 6);
  const d = cleanDa.slice(6, 8);
  if (cleanTm.length >= 6) {
    return `${y}-${m}-${d} ${cleanTm.slice(0, 2)}:${cleanTm.slice(2, 4)}:${cleanTm.slice(4, 6)}`;
  }
  return `${y}-${m}-${d}`;
}

function formatDicomSex(raw: string): string {
  const s = raw.trim().toUpperCase();
  if (s === 'M') return 'Male';
  if (s === 'F') return 'Female';
  if (s === 'O') return 'Other';
  return raw || 'Unspecified';
}

function isEncapsulatedTransferSyntax(uid: string): boolean {
  return (
    uid.startsWith('1.2.840.10008.1.2.4.') ||
    uid === '1.2.840.10008.1.2.5'
  );
}

function isJpegTransferSyntax(uid: string): boolean {
  return (
    uid === '1.2.840.10008.1.2.4.50' ||
    uid === '1.2.840.10008.1.2.4.51' ||
    uid === '1.2.840.10008.1.2.4.57' ||
    uid === '1.2.840.10008.1.2.4.70'
  );
}

interface ParsedHeaderResult {
  meta: Omit<Dp50DicomMeta, 'frameRanges'>;
  pixelValueStart: number;
  pixelLengthField: number;
}

/**
 * Parse DICOM Part 10 header (including undefined-length SQ sequences and 0018,6011 US Region Calibration)
 * from a header buffer (typically the first 64 KB of the file, or the entire buffer).
 */
function parseDicomHeaderBuffer(bytes: Uint8Array, totalFileSize: number): ParsedHeaderResult {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let pos = 0;
  if (
    bytes.length >= 132 &&
    bytes[128] === 0x44 && // D
    bytes[129] === 0x49 && // I
    bytes[130] === 0x43 && // C
    bytes[131] === 0x4d // M
  ) {
    pos = 132;
  }

  let transferSyntaxUid = '1.2.840.10008.1.2.1';
  let patientName = '';
  let patientId = '';
  let patientSex = '';
  let patientBirthDate: string | null = null;
  let studyDate = '';
  let studyTime = '';
  let studyDescription = '';
  let modality = 'US';
  let manufacturer = 'Mindray';
  let modelName = 'DP-50';
  let softwareVersions = '';
  let studyInstanceUid = '';
  let seriesInstanceUid = '';
  let sopInstanceUid = '';
  let rows = 600;
  let columns = 800;
  let samplesPerPixel = 3;
  let photometricInterpretation = 'RGB';
  let planarConfiguration = 0;
  let bitsAllocated = 8;
  let bitsStored = 8;
  let pixelRepresentation = 0;
  let numberOfFrames = 1;
  let frameTimeMs: number | null = null;
  let windowCenter: number | null = null;
  let windowWidth: number | null = null;

  let usX0: number | null = null;
  let usY0: number | null = null;
  let usX1: number | null = null;
  let usY1: number | null = null;
  let usDeltaX: number | null = null;
  let usDeltaY: number | null = null;

  let pixelDataOffset = -1;
  let pixelValueStart = -1;
  let pixelLengthField = 0;

  const isExplicitDataset = () => transferSyntaxUid !== '1.2.840.10008.1.2';

  const readUint16Val = (off: number, len: number): number | null => {
    if (len < 2 || off + 2 > bytes.length) return null;
    return view.getUint16(off, true);
  };

  const readUint32Val = (off: number, len: number): number | null => {
    if (len < 4 || off + 4 > bytes.length) return null;
    return view.getUint32(off, true);
  };

  const readFloat64Val = (off: number, len: number): number | null => {
    if (len < 8 || off + 8 > bytes.length) return null;
    const v = view.getFloat64(off, true);
    return Number.isFinite(v) ? v : null;
  };

  const handleTag = (
    group: number,
    elem: number,
    valOff: number,
    valLen: number,
    inUsRegion: boolean,
  ) => {
    if (inUsRegion && group === 0x0018) {
      if (elem === 0x6018 && usX0 === null) usX0 = readUint32Val(valOff, valLen);
      else if (elem === 0x601a && usY0 === null) usY0 = readUint32Val(valOff, valLen);
      else if (elem === 0x601c && usX1 === null) usX1 = readUint32Val(valOff, valLen);
      else if (elem === 0x601e && usY1 === null) usY1 = readUint32Val(valOff, valLen);
      else if (elem === 0x602c && usDeltaX === null) usDeltaX = readFloat64Val(valOff, valLen);
      else if (elem === 0x602e && usDeltaY === null) usDeltaY = readFloat64Val(valOff, valLen);
      return;
    }

    if (group === 0x0002 && elem === 0x0010) {
      const uid = readAscii(bytes, valOff, valLen);
      if (uid) transferSyntaxUid = uid;
    } else if (group === 0x0008) {
      if (elem === 0x0018) sopInstanceUid = readAscii(bytes, valOff, valLen);
      else if (elem === 0x0020) studyDate = readAscii(bytes, valOff, valLen);
      else if (elem === 0x0030) studyTime = readAscii(bytes, valOff, valLen);
      else if (elem === 0x0060) modality = readAscii(bytes, valOff, valLen) || 'US';
      else if (elem === 0x0070) manufacturer = readAscii(bytes, valOff, valLen) || manufacturer;
      else if (elem === 0x1030) studyDescription = readAscii(bytes, valOff, valLen);
      else if (elem === 0x1090) modelName = readAscii(bytes, valOff, valLen) || modelName;
    } else if (group === 0x0010) {
      if (elem === 0x0010) patientName = readAscii(bytes, valOff, valLen);
      else if (elem === 0x0020) patientId = readAscii(bytes, valOff, valLen);
      else if (elem === 0x0030) {
        const bd = readAscii(bytes, valOff, valLen);
        if (bd.length === 8) {
          patientBirthDate = `${bd.slice(0, 4)}-${bd.slice(4, 6)}-${bd.slice(6, 8)}`;
        }
      } else if (elem === 0x0040) patientSex = readAscii(bytes, valOff, valLen);
    } else if (group === 0x0018) {
      if (elem === 0x1020) softwareVersions = readAscii(bytes, valOff, valLen);
      else if (elem === 0x1063) {
        const ft = Number.parseFloat(readAscii(bytes, valOff, valLen));
        if (Number.isFinite(ft) && ft > 0) frameTimeMs = ft;
      }
    } else if (group === 0x0020) {
      if (elem === 0x000d) studyInstanceUid = readAscii(bytes, valOff, valLen);
      else if (elem === 0x000e) seriesInstanceUid = readAscii(bytes, valOff, valLen);
    } else if (group === 0x0028) {
      if (elem === 0x0002) samplesPerPixel = readUint16Val(valOff, valLen) ?? samplesPerPixel;
      else if (elem === 0x0004)
        photometricInterpretation = readAscii(bytes, valOff, valLen) || photometricInterpretation;
      else if (elem === 0x0006)
        planarConfiguration = readUint16Val(valOff, valLen) ?? planarConfiguration;
      else if (elem === 0x0008) {
        const nf = Number.parseInt(readAscii(bytes, valOff, valLen), 10);
        if (Number.isFinite(nf) && nf >= 1) numberOfFrames = nf;
      } else if (elem === 0x0010) rows = readUint16Val(valOff, valLen) ?? rows;
      else if (elem === 0x0011) columns = readUint16Val(valOff, valLen) ?? columns;
      else if (elem === 0x0100) bitsAllocated = readUint16Val(valOff, valLen) ?? bitsAllocated;
      else if (elem === 0x0101) bitsStored = readUint16Val(valOff, valLen) ?? bitsStored;
      else if (elem === 0x0103)
        pixelRepresentation = readUint16Val(valOff, valLen) ?? pixelRepresentation;
      else if (elem === 0x1050) {
        const wc = Number.parseFloat(readAscii(bytes, valOff, valLen).split('\\')[0] ?? '');
        if (Number.isFinite(wc)) windowCenter = wc;
      } else if (elem === 0x1051) {
        const ww = Number.parseFloat(readAscii(bytes, valOff, valLen).split('\\')[0] ?? '');
        if (Number.isFinite(ww) && ww > 0) windowWidth = ww;
      }
    }
  };

  const parseSequence = (start: number, limit: number, inUsRegion: boolean): number => {
    let p = start;
    while (p + 8 <= limit) {
      const g = view.getUint16(p, true);
      const e = view.getUint16(p + 2, true);
      p += 4;
      if (g === 0xfffe && e === 0xe0dd) {
        return p + 4;
      }
      if (g === 0xfffe && e === 0xe000) {
        const itemLen = view.getUint32(p, true);
        p += 4;
        if (itemLen === 0xffffffff) {
          p = parseDataset(p, limit, true, inUsRegion);
        } else {
          const itemEnd = Math.min(limit, p + itemLen);
          parseDataset(p, itemEnd, false, inUsRegion);
          p = itemEnd;
        }
      } else {
        break;
      }
    }
    return p;
  };

  const parseDataset = (
    start: number,
    limit: number,
    stopOnItemDelim: boolean,
    inUsRegion: boolean,
  ): number => {
    let p = start;
    while (p + 8 <= limit) {
      const g = view.getUint16(p, true);
      const e = view.getUint16(p + 2, true);

      if (g === 0xfffe && e === 0xe00d) {
        return p + 8;
      }
      if (g === 0xfffe && e === 0xe0dd) {
        return p + 8;
      }

      const tagStart = p;
      p += 4;

      const explicit = g === 0x0002 || isExplicitDataset();
      let vr = 'UN';
      let length = 0;

      if (explicit) {
        const c0 = bytes[p];
        const c1 = bytes[p + 1];
        const looksLikeVr = c0 >= 0x41 && c0 <= 0x5a && c1 >= 0x41 && c1 <= 0x5a;
        if (looksLikeVr) {
          vr = String.fromCharCode(c0, c1);
          if (LONG_EXPLICIT_VRS.has(vr)) {
            if (p + 8 > limit) break;
            length = view.getUint32(p + 4, true);
            p += 8;
          } else {
            length = view.getUint16(p + 2, true);
            p += 4;
          }
        } else {
          // Fallback to implicit VR length if tag lacked explicit VR
          length = view.getUint32(p, true);
          p += 4;
        }
      } else {
        length = view.getUint32(p, true);
        p += 4;
      }

      if (g === 0x7fe0 && e === 0x0010 && !stopOnItemDelim) {
        pixelDataOffset = tagStart;
        pixelValueStart = p;
        pixelLengthField = length;
        return p;
      }

      const isUsSq = g === 0x0018 && e === 0x6011;
      if (vr === 'SQ' || length === 0xffffffff) {
        if (length === 0xffffffff) {
          p = parseSequence(p, limit, inUsRegion || isUsSq);
        } else {
          const seqEnd = Math.min(limit, p + length);
          parseSequence(p, seqEnd, inUsRegion || isUsSq);
          p = seqEnd;
        }
      } else {
        const valEnd = Math.min(limit, p + length);
        handleTag(g, e, p, valEnd - p, inUsRegion);
        p = valEnd;
      }
    }
    return p;
  };

  parseDataset(pos, bytes.length, false, false);

  const isEncapsulated =
    isEncapsulatedTransferSyntax(transferSyntaxUid) || pixelLengthField === 0xffffffff;
  const isJpeg = isJpegTransferSyntax(transferSyntaxUid);
  const fps =
    frameTimeMs && frameTimeMs > 0
      ? Math.max(1, Math.min(60, Math.round(1000 / frameTimeMs)))
      : 25;

  const usRegion: Dp50DicomUsRegion | null =
    usDeltaX && usDeltaY && usDeltaX > 0 && usDeltaY > 0
      ? {
          x0: usX0 ?? 0,
          y0: usY0 ?? 0,
          x1: usX1 ?? columns,
          y1: usY1 ?? rows,
          phyDeltaXCmPerPx: usDeltaX,
          phyDeltaYCmPerPx: usDeltaY,
        }
      : null;

  const pixelDataLength =
    pixelLengthField === 0xffffffff
      ? Math.max(0, totalFileSize - Math.max(0, pixelValueStart))
      : pixelLengthField;

  return {
    meta: {
      transferSyntaxUid,
      transferSyntaxLabel: TRANSFER_SYNTAX_LABELS[transferSyntaxUid] ?? transferSyntaxUid,
      isEncapsulated,
      isJpeg,
      patientName: patientName || 'DICOM Patient',
      patientId: patientId || 'DICOM-UNKNOWN',
      patientSex: formatDicomSex(patientSex),
      patientBirthDate,
      studyDate,
      studyTime,
      studyDateDisplay: formatDicomDateTime(studyDate, studyTime),
      studyDescription,
      modality,
      manufacturer,
      modelName,
      softwareVersions,
      studyInstanceUid,
      seriesInstanceUid,
      sopInstanceUid,
      rows,
      columns,
      samplesPerPixel,
      photometricInterpretation,
      planarConfiguration,
      bitsAllocated,
      bitsStored,
      pixelRepresentation,
      numberOfFrames,
      frameTimeMs,
      fps,
      windowCenter,
      windowWidth,
      pixelDataOffset,
      pixelDataLength,
      usRegion,
    },
    pixelValueStart,
    pixelLengthField,
  };
}

/**
 * Parse DICOM metadata + build lazy per-frame byte index using only a small header slice
 * (works effortlessly on 33MB+ 346-frame Mindray multi-frame JPEG DICOM files without loading the whole file!).
 */
export async function parseDicomMetadataLazy(
  fileSize: number,
  readSlice: (start: number, end: number) => Promise<Uint8Array>,
): Promise<Dp50DicomMeta> {
  const headerChunkSize = Math.min(fileSize, 65536);
  const headBytes = await readSlice(0, headerChunkSize);
  const { meta, pixelValueStart } = parseDicomHeaderBuffer(headBytes, fileSize);
  const frameRanges: Dp50DicomFrameRange[] = [];

  if (pixelValueStart < 0 || pixelValueStart >= fileSize) {
    return { ...meta, frameRanges };
  }

  if (!meta.isEncapsulated) {
    const bytesPerSample = Math.max(1, Math.ceil(meta.bitsAllocated / 8));
    const frameBytes = meta.rows * meta.columns * meta.samplesPerPixel * bytesPerSample;
    const availBytes = Math.max(0, fileSize - pixelValueStart);
    const maxFrames = frameBytes > 0 ? Math.floor(availBytes / frameBytes) : 0;
    const count = Math.max(0, Math.min(meta.numberOfFrames, maxFrames || meta.numberOfFrames));
    for (let i = 0; i < count; i++) {
      const off = pixelValueStart + i * frameBytes;
      if (off + frameBytes <= fileSize) {
        frameRanges.push({ index: i, offset: off, length: frameBytes });
      }
    }
    return {
      ...meta,
      numberOfFrames: Math.max(meta.numberOfFrames, frameRanges.length),
      frameRanges,
    };
  }

  // Encapsulated Pixel Data (e.g. Mindray DP-50 JPEG Baseline 1.2.840.10008.1.2.4.50)
  // Item 0 is the Basic Offset Table (fffe,e000 + botLen)
  const ensureBytes = async (start: number, length: number): Promise<Uint8Array> => {
    if (start + length <= headBytes.length) {
      return headBytes.subarray(start, start + length);
    }
    return readSlice(start, Math.min(fileSize, start + length));
  };

  const botHdr = await ensureBytes(pixelValueStart, 8);
  if (botHdr.length < 8) return { ...meta, frameRanges };
  const botView = new DataView(botHdr.buffer, botHdr.byteOffset, botHdr.byteLength);
  const g0 = botView.getUint16(0, true);
  const e0 = botView.getUint16(2, true);
  const botLen = botView.getUint32(4, true);

  if (g0 !== 0xfffe || e0 !== 0xe000) {
    return { ...meta, frameRanges };
  }

  const firstItemOffset = pixelValueStart + 8 + botLen;

  // Fast path: Basic Offset Table populated (Mindray always writes exact 4-byte offsets for every frame!)
  if (botLen >= 4 && botLen % 4 === 0) {
    const botData = await ensureBytes(pixelValueStart + 8, botLen);
    const dv = new DataView(botData.buffer, botData.byteOffset, botData.byteLength);
    const numOffsets = botLen / 4;
    const offsets: number[] = [];
    for (let i = 0; i < numOffsets; i++) {
      offsets.push(dv.getUint32(i * 4, true));
    }

    for (let i = 0; i < offsets.length; i++) {
      const itemStart = firstItemOffset + offsets[i];
      const nextBoundary =
        i + 1 < offsets.length ? firstItemOffset + offsets[i + 1] : fileSize - 8;
      // Read 8-byte item header if within headBytes, otherwise derive from boundary directly
      if (itemStart + 8 <= headBytes.length) {
        const iv = new DataView(headBytes.buffer, headBytes.byteOffset + itemStart, 8);
        const ilen = iv.getUint32(4, true);
        if (itemStart + 8 + ilen <= fileSize) {
          frameRanges.push({ index: i, offset: itemStart + 8, length: ilen });
          continue;
        }
      }
      const approxLen = Math.max(0, nextBoundary - (itemStart + 8));
      if (approxLen > 16) {
        frameRanges.push({ index: i, offset: itemStart + 8, length: approxLen });
      }
    }
  } else {
    // Empty Basic Offset Table fallback: walk encapsulated item headers using tiny 8-byte slices
    let cursor = firstItemOffset;
    let idx = 0;
    const MAX_SCAN_ITEMS = Math.max(512, meta.numberOfFrames + 8);
    while (cursor + 8 <= fileSize && idx < MAX_SCAN_ITEMS) {
      const hdr = await ensureBytes(cursor, 8);
      if (hdr.length < 8) break;
      const dv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
      const ig = dv.getUint16(0, true);
      const ie = dv.getUint16(2, true);
      const ilen = dv.getUint32(4, true);
      if (ig === 0xfffe && ie === 0xe0dd) break;
      if (ig !== 0xfffe || ie !== 0xe000 || ilen === 0 || cursor + 8 + ilen > fileSize) break;
      frameRanges.push({ index: idx, offset: cursor + 8, length: ilen });
      cursor += 8 + ilen;
      idx += 1;
    }
  }

  return {
    ...meta,
    numberOfFrames: frameRanges.length > 0 ? frameRanges.length : meta.numberOfFrames,
    frameRanges,
  };
}

/**
 * Synchronous convenience helper when full DICOM bytes are already in memory.
 */
export async function parseDicomBytes(bytes: Uint8Array): Promise<Dp50DicomMeta> {
  return parseDicomMetadataLazy(bytes.length, async (s, e) =>
    bytes.subarray(Math.max(0, s), Math.min(bytes.length, e)),
  );
}

/**
 * Apply interactive Mindray DP-50 DSP controls (Gain, Dynamic Range, Rejection, Tint LUT, Invert, Flips)
 * directly to an RGBA pixel buffer (from either uncompressed DICOM or browser-decoded JPEG DICOM frame).
 */
export function applyDspControlsToRgba(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  controls: Dp50DspControls,
  isNeutralPreset = false,
): Uint8ClampedArray {
  const needsLut =
    !isNeutralPreset &&
    (controls.gain !== 75 ||
      controls.dynamicRange !== 90 ||
      controls.rejection !== 0 ||
      controls.grayMap !== 6 ||
      controls.invert ||
      controls.tint !== 'off');

  const needsFlip = controls.hFlip || controls.vFlip;
  const needsZoom = Math.abs(controls.depthZoom - 1) > 0.01;

  if (!needsLut && !needsFlip && !needsZoom) {
    return srcRgba;
  }

  const out = new Uint8ClampedArray(width * height * 4);
  const lut = needsLut ? buildDp50ColorLut(controls) : null;
  const gainShift = (controls.gain - 75) * 1.4;
  const contrastScale = 90 / Math.max(30, controls.dynamicRange);
  const zoom = Math.max(0.8, Math.min(2.4, controls.depthZoom));

  for (let y = 0; y < height; y++) {
    const syBase = controls.vFlip ? height - 1 - y : y;
    const sy = needsZoom
      ? Math.round((syBase - height * 0.5) / zoom + height * 0.5)
      : syBase;

    for (let x = 0; x < width; x++) {
      const dstOff = (y * width + x) * 4;
      const sxBase = controls.hFlip ? width - 1 - x : x;
      const sx = needsZoom
        ? Math.round((sxBase - width * 0.5) / zoom + width * 0.5)
        : sxBase;

      if (sy < 0 || sy >= height || sx < 0 || sx >= width) {
        out[dstOff] = 0;
        out[dstOff + 1] = 0;
        out[dstOff + 2] = 0;
        out[dstOff + 3] = 255;
        continue;
      }

      const srcOff = (sy * width + sx) * 4;
      let r = srcRgba[srcOff];
      let g = srcRgba[srcOff + 1];
      let b = srcRgba[srcOff + 2];

      if (needsLut && lut) {
        const isColorPixel = Math.abs(r - g) > 14 || Math.abs(g - b) > 14;
        if (!isColorPixel || controls.tint !== 'off') {
          const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
          const adjusted = Math.max(
            0,
            Math.min(255, Math.round((lum - 128) * contrastScale + 128 + gainShift)),
          );
          if (controls.tint !== 'off') {
            r = lut[adjusted * 3];
            g = lut[adjusted * 3 + 1];
            b = lut[adjusted * 3 + 2];
          } else {
            const mapped = controls.invert ? 255 - adjusted : adjusted;
            r = mapped;
            g = mapped;
            b = mapped;
          }
        } else if (controls.invert) {
          r = 255 - r;
          g = 255 - g;
          b = 255 - b;
        }
      }

      out[dstOff] = r;
      out[dstOff + 1] = g;
      out[dstOff + 2] = b;
      out[dstOff + 3] = 255;
    }
  }

  return out;
}

/**
 * Decode an uncompressed DICOM pixel frame (RGB, YBR_FULL, MONOCHROME1, MONOCHROME2 8/16-bit) into RGBA.
 */
export function decodeUncompressedDicomFrameToRgba(
  frameBytes: Uint8Array,
  meta: Dp50DicomMeta,
): Uint8ClampedArray {
  const { rows: height, columns: width, samplesPerPixel, photometricInterpretation } = meta;
  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);

  if (samplesPerPixel === 3) {
    const isYbr = photometricInterpretation.startsWith('YBR');
    if (meta.planarConfiguration === 1) {
      const planeSize = pixelCount;
      for (let i = 0; i < pixelCount; i++) {
        const c0 = frameBytes[i] ?? 0;
        const c1 = frameBytes[planeSize + i] ?? 128;
        const c2 = frameBytes[planeSize * 2 + i] ?? 128;
        const off = i * 4;
        if (isYbr) {
          const cb = c1 - 128;
          const cr = c2 - 128;
          rgba[off] = Math.max(0, Math.min(255, Math.round(c0 + 1.402 * cr)));
          rgba[off + 1] = Math.max(0, Math.min(255, Math.round(c0 - 0.344136 * cb - 0.714136 * cr)));
          rgba[off + 2] = Math.max(0, Math.min(255, Math.round(c0 + 1.772 * cb)));
        } else {
          rgba[off] = c0;
          rgba[off + 1] = c1;
          rgba[off + 2] = c2;
        }
        rgba[off + 3] = 255;
      }
    } else {
      for (let i = 0; i < pixelCount; i++) {
        const s = i * 3;
        const c0 = frameBytes[s] ?? 0;
        const c1 = frameBytes[s + 1] ?? 0;
        const c2 = frameBytes[s + 2] ?? 0;
        const off = i * 4;
        if (isYbr) {
          const cb = c1 - 128;
          const cr = c2 - 128;
          rgba[off] = Math.max(0, Math.min(255, Math.round(c0 + 1.402 * cr)));
          rgba[off + 1] = Math.max(0, Math.min(255, Math.round(c0 - 0.344136 * cb - 0.714136 * cr)));
          rgba[off + 2] = Math.max(0, Math.min(255, Math.round(c0 + 1.772 * cb)));
        } else {
          rgba[off] = c0;
          rgba[off + 1] = c1;
          rgba[off + 2] = c2;
        }
        rgba[off + 3] = 255;
      }
    }
    return rgba;
  }

  // Monochrome 8-bit or 16-bit
  const invertMono1 = photometricInterpretation === 'MONOCHROME1';
  if (meta.bitsAllocated > 8) {
    const dv = new DataView(frameBytes.buffer, frameBytes.byteOffset, frameBytes.byteLength);
    let minVal = Infinity;
    let maxVal = -Infinity;
    const vals = new Float32Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      const off = i * 2;
      if (off + 2 > frameBytes.length) break;
      const v = meta.pixelRepresentation === 1 ? dv.getInt16(off, true) : dv.getUint16(off, true);
      vals[i] = v;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
    const low =
      meta.windowCenter !== null && meta.windowWidth !== null
        ? meta.windowCenter - meta.windowWidth / 2
        : minVal;
    const high =
      meta.windowCenter !== null && meta.windowWidth !== null
        ? meta.windowCenter + meta.windowWidth / 2
        : maxVal;
    const span = Math.max(1, high - low);
    for (let i = 0; i < pixelCount; i++) {
      let n = Math.max(0, Math.min(255, Math.round(((vals[i] - low) / span) * 255)));
      if (invertMono1) n = 255 - n;
      const off = i * 4;
      rgba[off] = n;
      rgba[off + 1] = n;
      rgba[off + 2] = n;
      rgba[off + 3] = 255;
    }
  } else {
    for (let i = 0; i < pixelCount; i++) {
      let n = frameBytes[i] ?? 0;
      if (invertMono1) n = 255 - n;
      const off = i * 4;
      rgba[off] = n;
      rgba[off + 1] = n;
      rgba[off + 2] = n;
      rgba[off + 3] = 255;
    }
  }

  return rgba;
}
