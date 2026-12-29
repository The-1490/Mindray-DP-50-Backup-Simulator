import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  buildDp50ArchiveFromEntries,
  type Dp50BackupArchive,
  type Dp50VirtualFileEntry,
} from '../lib/dp50BackupLoader';
import type { Dp50AssetBundle, Dp50PatientRecord } from '../lib/dp50Parsers';

export interface PatientBackupInputFile {
  relativePath: string;
  bytes: Uint8Array;
}

export interface ExportedBackupFile {
  relativePath: string;
  sizeBytes: number;
  mimeType: string;
  encoding: 'base64' | 'omitted';
  contentBase64?: string;
  omittedReason?: string;
}

export interface PatientBackupExportResult {
  machineType: string;
  patient: Dp50PatientRecord;
  assetCount: number;
  assets: Array<{
    assetId: string;
    assetType: Dp50AssetBundle['assetType'];
    captureDateDisplay: string;
    frameCount: number;
    declaredFrameCount: number;
    hasRawBeamData: boolean;
    probeName: string | null;
    examMode: string | null;
    machineMeasurements: Dp50AssetBundle['machineMeasurements'];
    dicom: Omit<NonNullable<Dp50AssetBundle['dicom']>, 'frameRanges'> | null;
  }>;
  histMeasurements: Dp50BackupArchive['measurementsByPatient'][number];
  totalFilesMatched: number;
  totalBytesMatched: number;
  files: ExportedBackupFile[];
}

export interface PatientBackupIngestResult {
  bundleId: string;
  ingestedFileCount: number;
  ingestedBytes: number;
  totalPatientsInStore: number;
  totalAssetsInStore: number;
  matchedPatients: Array<{
    patientIndex: number;
    patientId: string;
    name: string;
    species: string;
    sex: string;
  }>;
  matchedAssetIds: string[];
}

const MAX_UPLOAD_FILES = 200;
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_UPLOAD_BYTES = 45 * 1024 * 1024;

/**
 * Strictly validate and normalize a backup relative path so MCP / API uploads cannot perform
 * path traversal, absolute path escapes, or null-byte injection.
 */
export function sanitizeBackupRelativePath(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new Error('Invalid relativePath: must be a non-empty string');
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 240) {
    throw new Error('Invalid relativePath: length must be between 1 and 240 characters');
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error('Invalid relativePath: control characters are not allowed');
  }
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw new Error(`Invalid relativePath "${trimmed}": absolute paths are not allowed`);
  }
  const normalized = trimmed.replace(/\\/g, '/').replace(/\/+/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error('Invalid relativePath: empty after normalization');
  }
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new Error(`Invalid relativePath "${trimmed}": path traversal segments are not allowed`);
    }
  }
  return segments.join('/');
}

function guessMimeType(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.dcm') || lower.endsWith('.dicom')) return 'application/dicom';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.xml')) return 'application/xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.pid')) return 'application/x-sqlite3';
  return 'application/octet-stream';
}

function getFileName(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx >= 0 ? p.slice(idx + 1) : p;
}

export class Dp50ServerStore {
  private readonly rootDir: string;
  private archivePromise: Promise<Dp50BackupArchive> | null = null;
  private readonly uploadedFiles = new Map<string, Uint8Array>();
  private lastEntries: Dp50VirtualFileEntry[] = [];

  constructor(rootDir = path.resolve(process.cwd(), 'public/dp50-sample')) {
    this.rootDir = rootDir;
  }

  private async collectDiskEntries(dir: string, prefix = ''): Promise<Dp50VirtualFileEntry[]> {
    const dirents = await fsp.readdir(dir, { withFileTypes: true });
    const entries: Dp50VirtualFileEntry[] = [];

    for (const d of dirents) {
      if (d.name === 'manifest.json') continue;
      const abs = path.join(dir, d.name);
      const rel = prefix ? `${prefix}/${d.name}` : d.name;

      if (d.isDirectory()) {
        const sub = await this.collectDiskEntries(abs, rel);
        entries.push(...sub);
      } else if (d.isFile()) {
        const stat = await fsp.stat(abs);
        entries.push({
          relativePath: rel,
          size: stat.size,
          readBytes: async () => new Uint8Array(await fsp.readFile(abs)),
          readText: async () => fsp.readFile(abs, 'utf-8'),
          readSlice: async (start: number, end: number) => {
            const clampedStart = Math.max(0, Math.min(stat.size, start));
            const clampedEnd = Math.max(clampedStart, Math.min(stat.size, end));
            const length = clampedEnd - clampedStart;
            if (length === 0) return new Uint8Array(0);
            const fh = await fsp.open(abs, 'r');
            try {
              const buf = Buffer.allocUnsafe(length);
              const { bytesRead } = await fh.read(buf, 0, length, clampedStart);
              return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
            } finally {
              await fh.close();
            }
          },
          getThumbnailUrl: () => `./dp50-sample/${rel}`,
        });
      }
    }
    return entries;
  }

  private buildUploadedEntries(): Dp50VirtualFileEntry[] {
    const entries: Dp50VirtualFileEntry[] = [];
    for (const [relPath, bytes] of this.uploadedFiles.entries()) {
      entries.push({
        relativePath: relPath,
        size: bytes.byteLength,
        readBytes: async () => bytes,
        readText: async () => new TextDecoder('utf-8', { fatal: false }).decode(bytes),
        readSlice: async (start: number, end: number) =>
          bytes.subarray(Math.max(0, start), Math.min(bytes.byteLength, end)),
        getThumbnailUrl: () => null,
      });
    }
    return entries;
  }

  getUploadedFileCount(): number {
    return this.uploadedFiles.size;
  }

  async getArchive(forceReload = false): Promise<Dp50BackupArchive> {
    if (!this.archivePromise || forceReload) {
      this.archivePromise = (async () => {
        const diskEntries = fs.existsSync(this.rootDir)
          ? await this.collectDiskEntries(this.rootDir)
          : [];
        const uploadedEntries = this.buildUploadedEntries();
        const combined = [...diskEntries, ...uploadedEntries];
        this.lastEntries = combined;

        const label =
          uploadedEntries.length > 0
            ? `Mindray DP-50 Sample + ${uploadedEntries.length} Connector Files`
            : 'Mindray DP-50 Vet Sample + DICOM (Server Store)';

        return buildDp50ArchiveFromEntries(combined, label, 'bundled-sample');
      })();
    }
    return this.archivePromise;
  }

  /**
   * Ingest a patient backup bundle (Mindray DP-50 folder files and/or .DCM files) into the live in-memory store,
   * equivalent to uploading files on the website.
   */
  async ingestPatientBackup(
    files: PatientBackupInputFile[],
    bundleLabel?: string,
  ): Promise<PatientBackupIngestResult> {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('At least one backup file is required.');
    }
    if (files.length > MAX_UPLOAD_FILES) {
      throw new Error(`Too many files (${files.length}). Maximum allowed per upload is ${MAX_UPLOAD_FILES}.`);
    }

    let totalBytes = 0;
    const sanitized: Array<{ rel: string; bytes: Uint8Array }> = [];

    for (const f of files) {
      const cleanRel = sanitizeBackupRelativePath(f.relativePath);
      if (!(f.bytes instanceof Uint8Array) || f.bytes.byteLength === 0) {
        throw new Error(`File "${cleanRel}" is empty or unreadable.`);
      }
      if (f.bytes.byteLength > MAX_SINGLE_FILE_BYTES) {
        throw new Error(
          `File "${cleanRel}" exceeds the ${Math.round(MAX_SINGLE_FILE_BYTES / (1024 * 1024))} MB per-file limit.`,
        );
      }
      totalBytes += f.bytes.byteLength;
      if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
        throw new Error(
          `Total upload payload exceeds the ${Math.round(MAX_TOTAL_UPLOAD_BYTES / (1024 * 1024))} MB limit.`,
        );
      }
      sanitized.push({ rel: cleanRel, bytes: f.bytes });
    }

    const safeSlug = (bundleLabel || `connector_${Date.now()}`)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 48);
    const bundlePrefix = `connector_uploads/${safeSlug}`;

    for (const item of sanitized) {
      this.uploadedFiles.set(`${bundlePrefix}/${item.rel}`, item.bytes);
    }

    // Parse the uploaded bundle standalone first to identify its exact patients & assets
    const standaloneEntries: Dp50VirtualFileEntry[] = sanitized.map((item) => ({
      relativePath: item.rel,
      size: item.bytes.byteLength,
      readBytes: async () => item.bytes,
      readText: async () => new TextDecoder('utf-8', { fatal: false }).decode(item.bytes),
      readSlice: async (start: number, end: number) =>
        item.bytes.subarray(Math.max(0, start), Math.min(item.bytes.byteLength, end)),
      getThumbnailUrl: () => null,
    }));
    const parsedUpload = await buildDp50ArchiveFromEntries(
      standaloneEntries,
      safeSlug,
      'local-folder',
    );

    // Reload combined store archive so the workstation & all MCP tools see the new patient backup immediately
    const combinedArchive = await this.getArchive(true);

    return {
      bundleId: safeSlug,
      ingestedFileCount: sanitized.length,
      ingestedBytes: totalBytes,
      totalPatientsInStore: combinedArchive.patients.length,
      totalAssetsInStore: combinedArchive.assets.length,
      matchedPatients: parsedUpload.patients.map((p) => ({
        patientIndex: p.patientIndex,
        patientId: p.patientId,
        name: p.name,
        species: p.speciesLabel,
        sex: p.sexLabel,
      })),
      matchedAssetIds: parsedUpload.assets.map((a) => a.assetId),
    };
  }

  /**
   * Export a specific patient's complete backup bundle (structured metadata + raw backup files in base64)
   * equivalent to the files uploaded on the website.
   */
  async exportPatientBackup(
    query: { patientId?: string; patientName?: string; patientIndex?: number },
    options?: {
      includeFileContent?: boolean;
      includeRawBeam?: boolean;
      maxBytesPerFile?: number;
      maxFiles?: number;
    },
  ): Promise<PatientBackupExportResult | null> {
    const archive = await this.getArchive();
    const includeFileContent = options?.includeFileContent ?? true;
    const includeRawBeam = options?.includeRawBeam ?? false;
    const maxBytesPerFile = Math.min(
      MAX_SINGLE_FILE_BYTES,
      Math.max(1024, options?.maxBytesPerFile ?? 2_500_000),
    );
    const maxFiles = Math.min(600, Math.max(1, options?.maxFiles ?? 400));

    let patient: Dp50PatientRecord | undefined;
    if (typeof query.patientIndex === 'number') {
      patient = archive.patients.find((p) => p.patientIndex === query.patientIndex);
    }
    if (!patient && query.patientId) {
      const qId = query.patientId.trim().toLowerCase();
      patient = archive.patients.find(
        (p) =>
          p.patientId.toLowerCase() === qId ||
          p.patientId.toLowerCase().includes(qId),
      );
    }
    if (!patient && query.patientName) {
      const qName = query.patientName.trim().toLowerCase();
      patient = archive.patients.find(
        (p) =>
          p.name.toLowerCase() === qName ||
          p.name.toLowerCase().includes(qName),
      );
    }
    if (!patient) return null;

    const patientAssets = archive.assets.filter((a) => a.patientIndex === patient!.patientIndex);
    const patientAssetIdSet = new Set(patientAssets.map((a) => a.assetId.toLowerCase()));
    const patientPathLower = patient.patientPath.replace(/\\/g, '/').toLowerCase();
    const patientPathLeaf = getFileName(patientPathLower);

    // Match every raw file in the store belonging to this patient (DP-50 folders, PRIVATE.PID, and/or .DCM files)
    const matchedEntries = this.lastEntries.filter((entry) => {
      const relLower = entry.relativePath.toLowerCase();
      const fnameLower = getFileName(relLower);
      const baseNoExt = fnameLower.replace(/\.[^.]+$/, '');

      // Always include root BASICINFO.PID for DP-50 SQLite patients so the exported backup is self-contained
      if (fnameLower === 'basicinfo.pid' && patient!.owner !== 'DICOM Export') {
        return true;
      }
      // Match DICOM files belonging to this patient's assetIds
      if ((fnameLower.endsWith('.dcm') || fnameLower.endsWith('.dicom')) && patientAssetIdSet.has(baseNoExt)) {
        return true;
      }
      // Match DP-50 patient folder tree (e.g. DATA/20261219161649/...)
      if (patientPathLower && patientPathLower !== 'dicom' && relLower.includes(patientPathLower)) {
        return true;
      }
      if (
        patientPathLeaf &&
        patientPathLeaf !== 'dicom' &&
        (relLower.includes(`/${patientPathLeaf}/`) || relLower.startsWith(`${patientPathLeaf}/`))
      ) {
        return true;
      }
      // Match by any assetId directory name
      for (const aid of patientAssetIdSet) {
        if (relLower.includes(`/${aid}/`) || relLower.startsWith(`${aid}/`)) {
          return true;
        }
      }
      return false;
    });

    const selectedEntries = matchedEntries.slice(0, maxFiles);
    const exportedFiles: ExportedBackupFile[] = [];

    for (const entry of selectedEntries) {
      const fnameLower = getFileName(entry.relativePath).toLowerCase();
      const mimeType = guessMimeType(entry.relativePath);
      const isRawBeam = fnameLower === 'bc_cinepartition0.bin';

      if (!includeFileContent) {
        exportedFiles.push({
          relativePath: entry.relativePath,
          sizeBytes: entry.size,
          mimeType,
          encoding: 'omitted',
          omittedReason: 'includeFileContent=false',
        });
        continue;
      }

      if (isRawBeam && !includeRawBeam) {
        exportedFiles.push({
          relativePath: entry.relativePath,
          sizeBytes: entry.size,
          mimeType,
          encoding: 'omitted',
          omittedReason: 'raw beam file omitted by default (set includeRawBeam=true to include)',
        });
        continue;
      }

      if (entry.size > maxBytesPerFile) {
        exportedFiles.push({
          relativePath: entry.relativePath,
          sizeBytes: entry.size,
          mimeType,
          encoding: 'omitted',
          omittedReason: `exceeds maxBytesPerFile (${maxBytesPerFile} B)`,
        });
        continue;
      }

      const bytes = await entry.readBytes();
      exportedFiles.push({
        relativePath: entry.relativePath,
        sizeBytes: bytes.byteLength,
        mimeType,
        encoding: 'base64',
        contentBase64: Buffer.from(bytes).toString('base64'),
      });
    }

    return {
      machineType: archive.machineType,
      patient,
      assetCount: patientAssets.length,
      assets: patientAssets.map((a) => ({
        assetId: a.assetId,
        assetType: a.assetType,
        captureDateDisplay: a.captureDateDisplay,
        frameCount: a.frameCount,
        declaredFrameCount: a.declaredFrameCount,
        hasRawBeamData: a.hasRawBeamData,
        probeName: a.vm?.probeName ?? a.dicom?.modelName ?? null,
        examMode: a.backend?.examModeCaption ?? a.dicom?.modality ?? null,
        machineMeasurements: a.machineMeasurements,
        dicom: a.dicom
          ? (() => {
              const { frameRanges: _ignored, ...rest } = a.dicom;
              return rest;
            })()
          : null,
      })),
      histMeasurements: archive.measurementsByPatient[patient.patientIndex] ?? [],
      totalFilesMatched: matchedEntries.length,
      totalBytesMatched: matchedEntries.reduce((acc, e) => acc + e.size, 0),
      files: exportedFiles,
    };
  }
}

export const defaultDp50Store = new Dp50ServerStore();
