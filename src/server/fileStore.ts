import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeStudyCollection,
  compareCinFrmFiles,
  decodeKodakCineonToRgba,
  decodeRawRasterToRgba,
  formatHexDump,
  parseCinFrmFile,
  type FileComparisonReport,
  type ParsedCinFrmMetadata,
  type StudyTimelineReport,
} from '../lib/cinFrmParser.ts';
import {
  buildSampleBinaryCineContainer,
  buildSampleKodakCineonFile,
  encodeRgbaToPng,
} from '../lib/binaryMedia.ts';
import { BUNDLED_DRIVE_SAMPLES } from '../lib/bundledSamples.ts';

export type StoredFileOrigin = 'drive-sample' | 'uploaded' | 'drive-import' | 'synthetic-demo';

export interface StoredFileEntry {
  filename: string;
  bytes: Uint8Array;
  origin: StoredFileOrigin;
  uploadedAt: string;
  isCompanionMedia: boolean;
  mimeType: string;
}

const MAX_FILES = 100;
const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
const CIN_FRM_EXTS = new Set(['CIN', 'FRM']);
const COMPANION_MIME_MAP: Record<string, string> = {
  PNG: 'image/png',
  JPG: 'image/jpeg',
  JPEG: 'image/jpeg',
  BMP: 'image/bmp',
  WEBP: 'image/webp',
};

export function sanitizeFilename(rawName: string): string {
  const trimmed = rawName.trim();
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0')
  ) {
    throw new Error('Invalid filename: path separators and traversal sequences are not allowed.');
  }
  const base = path.basename(trimmed);
  if (!base || base === '.' || base === '..') {
    throw new Error('Invalid filename.');
  }
  if (base.length > 128) {
    throw new Error('Filename exceeds 128 characters.');
  }
  if (!/^[A-Za-z0-9._ -]+$/.test(base)) {
    throw new Error('Filename contains unsupported characters.');
  }
  return base;
}

function getExtension(filename: string): string {
  const m = /\.([^.]+)$/.exec(filename);
  return m ? m[1].toUpperCase() : '';
}

function getStem(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').toUpperCase();
}

export class WorkspaceFileStore {
  private files = new Map<string, StoredFileEntry>();
  private samplesDir: string;

  constructor(samplesDir = path.resolve(process.cwd(), 'samples')) {
    this.samplesDir = samplesDir;
    this.loadDefaultSamples();
  }

  public loadDefaultSamples(): number {
    let loaded = 0;
    if (fs.existsSync(this.samplesDir)) {
      const entries = fs.readdirSync(this.samplesDir).sort();
      for (const name of entries) {
        const resolved = path.resolve(this.samplesDir, name);
        if (!resolved.startsWith(this.samplesDir + path.sep)) continue;
        const stat = fs.statSync(resolved);
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
        const ext = getExtension(name);
        if (!CIN_FRM_EXTS.has(ext) && !COMPANION_MIME_MAP[ext]) continue;
        const buf = fs.readFileSync(resolved);
        this.files.set(name, {
          filename: name,
          bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
          origin: 'drive-sample',
          uploadedAt: stat.mtime.toISOString(),
          isCompanionMedia: Boolean(COMPANION_MIME_MAP[ext]),
          mimeType: COMPANION_MIME_MAP[ext] ?? 'application/octet-stream',
        });
        loaded++;
      }
    }
    if (loaded === 0) {
      const enc = new TextEncoder();
      const now = new Date().toISOString();
      for (const s of BUNDLED_DRIVE_SAMPLES) {
        this.files.set(s.filename, {
          filename: s.filename,
          bytes: enc.encode(s.rawContent),
          origin: 'drive-sample',
          uploadedAt: now,
          isCompanionMedia: false,
          mimeType: 'application/octet-stream',
        });
        loaded++;
      }
    }
    return loaded;
  }

  public addFile(
    rawFilename: string,
    bytes: Uint8Array,
    origin: StoredFileOrigin = 'uploaded',
  ): ParsedCinFrmMetadata | { filename: string; linkedTo: string | null; mimeType: string; sizeBytes: number } {
    const filename = sanitizeFilename(rawFilename);
    if (bytes.byteLength > MAX_FILE_BYTES) {
      throw new Error(`File "${filename}" exceeds the 25 MB limit.`);
    }
    if (!this.files.has(filename) && this.files.size >= MAX_FILES) {
      throw new Error(`Workspace file limit (${MAX_FILES}) reached.`);
    }
    const ext = getExtension(filename);
    const isCompanion = Boolean(COMPANION_MIME_MAP[ext]);
    if (!CIN_FRM_EXTS.has(ext) && !isCompanion) {
      throw new Error(
        `Unsupported extension ".${ext}". Upload .CIN, .FRM, or companion .PNG/.JPG/.BMP files.`,
      );
    }

    this.files.set(filename, {
      filename,
      bytes,
      origin,
      uploadedAt: new Date().toISOString(),
      isCompanionMedia: isCompanion,
      mimeType: COMPANION_MIME_MAP[ext] ?? 'application/octet-stream',
    });

    if (isCompanion) {
      const stem = getStem(filename);
      const linked = Array.from(this.files.values()).find(
        (f) => !f.isCompanionMedia && getStem(f.filename) === stem,
      );
      return {
        filename,
        linkedTo: linked?.filename ?? null,
        mimeType: COMPANION_MIME_MAP[ext],
        sizeBytes: bytes.byteLength,
      };
    }

    return this.inspectFile(filename)!;
  }

  public addSyntheticSpecimens(): ParsedCinFrmMetadata[] {
    const cineonBytes = buildSampleKodakCineonFile(192, 144);
    const cineLoopBytes = buildSampleBinaryCineContainer(6, 192, 144);
    const a = this.addFile('DEMO_PHANTOM_CINEON.CIN', cineonBytes, 'synthetic-demo') as ParsedCinFrmMetadata;
    const b = this.addFile('DEMO_ULTRASOUND_LOOP_SMP.CIN', cineLoopBytes, 'synthetic-demo') as ParsedCinFrmMetadata;
    return [a, b];
  }

  public deleteFile(rawFilename: string): boolean {
    const filename = sanitizeFilename(rawFilename);
    return this.files.delete(filename);
  }

  public resetToSamples(): number {
    this.files.clear();
    return this.loadDefaultSamples();
  }

  private findCompanionFor(filename: string): StoredFileEntry | null {
    const stem = getStem(filename);
    for (const entry of this.files.values()) {
      if (entry.isCompanionMedia && getStem(entry.filename) === stem) {
        return entry;
      }
    }
    return null;
  }

  public getRawEntry(rawFilename: string): StoredFileEntry | null {
    const filename = sanitizeFilename(rawFilename);
    return this.files.get(filename) ?? null;
  }

  public listCinFrmFiles(): Array<ParsedCinFrmMetadata & { origin: StoredFileOrigin; uploadedAt: string }> {
    const list: Array<ParsedCinFrmMetadata & { origin: StoredFileOrigin; uploadedAt: string }> = [];
    for (const entry of this.files.values()) {
      if (entry.isCompanionMedia) continue;
      const companion = this.findCompanionFor(entry.filename);
      const parsed = parseCinFrmFile(entry.filename, entry.bytes, companion?.filename ?? null);
      list.push({
        ...parsed,
        origin: entry.origin,
        uploadedAt: entry.uploadedAt,
      });
    }
    return list.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  public inspectFile(
    rawFilename: string,
  ): (ParsedCinFrmMetadata & { origin: StoredFileOrigin; uploadedAt: string }) | null {
    const entry = this.getRawEntry(rawFilename);
    if (!entry || entry.isCompanionMedia) return null;
    const companion = this.findCompanionFor(entry.filename);
    const parsed = parseCinFrmFile(entry.filename, entry.bytes, companion?.filename ?? null);
    return {
      ...parsed,
      origin: entry.origin,
      uploadedAt: entry.uploadedAt,
    };
  }

  public readHex(rawFilename: string, offset = 0, length = 256) {
    const entry = this.getRawEntry(rawFilename);
    if (!entry) return null;
    const clampedLen = Math.max(1, Math.min(length, 4096));
    return formatHexDump(entry.bytes, offset, clampedLen);
  }

  public extractFrameImage(
    rawFilename: string,
    frameIndex = 0,
    rawOptions?: {
      offset?: number;
      width?: number;
      height?: number;
      pixelFormat?: 'gray8' | 'gray16le' | 'rgb24' | 'rgba32';
    },
  ): {
    mimeType: string;
    bytes: Uint8Array;
    width: number | null;
    height: number | null;
    frameIndex: number;
    totalFrames: number;
    source: string;
  } | null {
    const entry = this.getRawEntry(rawFilename);
    if (!entry) return null;
    const companion = this.findCompanionFor(entry.filename);
    const meta = parseCinFrmFile(entry.filename, entry.bytes, companion?.filename ?? null);

    if (meta.formatKind === 'mindray-manifest') {
      if (companion) {
        return {
          mimeType: companion.mimeType,
          bytes: companion.bytes,
          width: null,
          height: null,
          frameIndex: 0,
          totalFrames: 1,
          source: `companion:${companion.filename}`,
        };
      }
      return null;
    }

    if (meta.formatKind === 'kodak-cineon' && meta.cineon) {
      const rgba = decodeKodakCineonToRgba(entry.bytes, meta.cineon);
      const png = encodeRgbaToPng(rgba, meta.cineon.width, meta.cineon.height);
      return {
        mimeType: 'image/png',
        bytes: png,
        width: meta.cineon.width,
        height: meta.cineon.height,
        frameIndex: 0,
        totalFrames: 1,
        source: 'kodak-cineon',
      };
    }

    if (meta.formatKind === 'mindray-binary-embedded' && meta.embeddedFrames.length > 0) {
      const safeIdx = Math.max(0, Math.min(frameIndex, meta.embeddedFrames.length - 1));
      const frame = meta.embeddedFrames[safeIdx];
      return {
        mimeType: frame.mimeType,
        bytes: entry.bytes.subarray(frame.offset, frame.offset + frame.length),
        width: frame.width,
        height: frame.height,
        frameIndex: safeIdx,
        totalFrames: meta.embeddedFrames.length,
        source: 'embedded-frame',
      };
    }

    // Raw binary raster decode
    const candidate = meta.rasterCandidates[0];
    const width = Math.max(8, Math.min(rawOptions?.width ?? candidate?.width ?? 128, 2048));
    const height = Math.max(8, Math.min(rawOptions?.height ?? candidate?.height ?? 128, 2048));
    const pixelFormat = rawOptions?.pixelFormat ?? candidate?.pixelFormat ?? 'gray8';
    const bpp = pixelFormat === 'gray8' ? 1 : pixelFormat === 'gray16le' ? 2 : pixelFormat === 'rgb24' ? 3 : 4;
    const baseOffset = rawOptions?.offset ?? candidate?.headerOffset ?? 0;
    const frameOffset = baseOffset + Math.max(0, frameIndex) * width * height * bpp;
    if (frameOffset >= entry.bytes.length) return null;

    const rgba = decodeRawRasterToRgba(entry.bytes, {
      offset: frameOffset,
      width,
      height,
      pixelFormat,
    });
    const png = encodeRgbaToPng(rgba, width, height);
    return {
      mimeType: 'image/png',
      bytes: png,
      width,
      height,
      frameIndex,
      totalFrames: Math.max(1, Math.floor((entry.bytes.length - baseOffset) / (width * height * bpp))),
      source: `raw-raster:${pixelFormat}`,
    };
  }

  public getStudyTimeline(): StudyTimelineReport {
    return analyzeStudyCollection(this.listCinFrmFiles());
  }

  public compareFiles(rawFileA: string, rawFileB: string): FileComparisonReport | null {
    const entryA = this.getRawEntry(rawFileA);
    const entryB = this.getRawEntry(rawFileB);
    if (!entryA || !entryB) return null;
    const metaA = this.inspectFile(entryA.filename);
    const metaB = this.inspectFile(entryB.filename);
    if (!metaA || !metaB) return null;
    return compareCinFrmFiles(metaA, entryA.bytes, metaB, entryB.bytes);
  }

  /**
   * Import public CIN/FRM files from a Google Drive folder URL (SSRF-hardened allowlist).
   */
  public async importFromGoogleDriveUrl(driveUrl: string): Promise<{
    imported: string[];
    skipped: string[];
  }> {
    let parsed: URL;
    try {
      parsed = new URL(driveUrl.trim());
    } catch {
      throw new Error('Invalid URL format.');
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'drive.google.com') {
      throw new Error('Only public https://drive.google.com folder or file URLs are permitted.');
    }

    const folderMatch = /\/folders\/([A-Za-z0-9_-]{10,64})/.exec(parsed.pathname);
    const fileMatch = /\/file\/d\/([A-Za-z0-9_-]{10,64})/.exec(parsed.pathname);

    const targets: Array<{ id: string; name: string }> = [];

    if (folderMatch) {
      const folderId = folderMatch[1];
      const safeFolderUrl = `https://drive.google.com/drive/folders/${folderId}?usp=sharing`;
      const res = await fetch(safeFolderUrl, {
        signal: AbortSignal.timeout(12000),
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (!res.ok) {
        throw new Error(`Failed to fetch Google Drive folder (HTTP ${res.status}).`);
      }
      const html = await res.text();
      const re = /aria-label="([A-Za-z0-9._ -]+\.(?:FRM|CIN|PNG|JPG|JPEG|BMP))[^"]*"[^>]*ssk='[^']*:([A-Za-z0-9_-]{20,64})-/gi;
      const seen = new Set<string>();
      let m: RegExpExecArray | null;
      while ((m = re.exec(html)) !== null && targets.length < 25) {
        const name = m[1];
        const id = m[2].replace(/-\d+$/, '');
        if (!seen.has(name)) {
          seen.add(name);
          targets.push({ id, name });
        }
      }
    } else if (fileMatch) {
      const id = fileMatch[1];
      targets.push({ id, name: `drive_${id.slice(0, 8)}.CIN` });
    } else {
      throw new Error('Could not locate a Google Drive folder ID or file ID in the provided URL.');
    }

    if (targets.length === 0) {
      throw new Error('No public .CIN, .FRM, or companion image files found in the Google Drive folder.');
    }

    const imported: string[] = [];
    const skipped: string[] = [];

    for (const target of targets) {
      if (!/^[A-Za-z0-9_-]{10,64}$/.test(target.id)) {
        skipped.push(target.name);
        continue;
      }
      try {
        const dlUrl = `https://drive.usercontent.google.com/download?id=${target.id}&export=download&confirm=t`;
        const dlRes = await fetch(dlUrl, { signal: AbortSignal.timeout(15000) });
        if (!dlRes.ok) {
          skipped.push(target.name);
          continue;
        }
        const arrayBuf = await dlRes.arrayBuffer();
        if (arrayBuf.byteLength > MAX_FILE_BYTES) {
          skipped.push(target.name);
          continue;
        }
        this.addFile(target.name, new Uint8Array(arrayBuf), 'drive-import');
        imported.push(target.name);
      } catch {
        skipped.push(target.name);
      }
    }

    return { imported, skipped };
  }
}

export const workspaceStore = new WorkspaceFileStore();
