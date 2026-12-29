import {
  parseAppXml,
  parseBackEndSystemTxt,
  parseBasicInfoPid,
  parseDcmRegionParaTxt,
  parsePrivatePid,
  parseVirtualMachineBin,
  parseVirtualMachineTxt,
  type Dp50AssetBundle,
  type Dp50FrameIndexEntry,
  type Dp50MeasurementRecord,
  type Dp50PatientRecord,
} from './dp50Parsers';

export interface Dp50BackupArchive {
  sourceLabel: string;
  sourceKind: 'bundled-sample' | 'local-folder';
  machineType: string;
  patients: Dp50PatientRecord[];
  assets: Dp50AssetBundle[];
  measurementsByPatient: Record<number, Dp50MeasurementRecord[]>;
  totalFiles: number;
  totalBytes: number;
  objectUrls: string[];
}

export interface Dp50VirtualFileEntry {
  /** Normalized forward-slash relative path inside the backup */
  relativePath: string;
  size: number;
  readBytes: () => Promise<Uint8Array>;
  readText: () => Promise<string>;
  readSlice: (start: number, end: number) => Promise<Uint8Array>;
  getThumbnailUrl?: () => string | null;
}

const ASSET_MARKER_FILES = new Set([
  'virtualmachine.txt',
  'backendsystem.txt',
  'dcmregionpara.txt',
  'app.xml',
  'bc_cinepartition0.bin',
  'virtualmachine.bin',
  'thumbnail.bmp',
  'thumbnail.png',
  'thumbnail.jpg',
]);

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
}

function getFileName(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function getDirName(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx >= 0 ? p.slice(0, idx) : '';
}

function matchPatientForPath(
  path: string,
  patients: Dp50PatientRecord[],
): Dp50PatientRecord | null {
  const norm = path.toLowerCase();
  for (const p of patients) {
    const pp = normalizePath(p.patientPath).toLowerCase();
    if (!pp) continue;
    if (norm.includes(pp)) return p;
    const leaf = getFileName(pp);
    if (leaf && norm.includes(`/${leaf}/`) || norm.startsWith(`${leaf}/`) || norm.endsWith(`/${leaf}`)) {
      return p;
    }
  }
  return null;
}

function inferFrameLayout(
  frameTable: Dp50FrameIndexEntry[],
  rawBeamSizeBytes: number,
  vmLineNum: number,
  vmSampleNum: number,
): { frameCount: number; getRange: (frameIndex: number) => { offset: number; length: number } | null } {
  if (rawBeamSizeBytes <= 128) {
    return { frameCount: 0, getRange: () => null };
  }

  // Filter table entries that actually fit inside the available BC_CinePartition0.bin bytes
  const validEntries = frameTable.filter(
    (e) => e.byteOffset >= 0 && e.frameSizeBytes > 128 && e.byteOffset + e.frameSizeBytes <= rawBeamSizeBytes,
  );
  if (validEntries.length > 0) {
    return {
      frameCount: validEntries.length,
      getRange: (idx: number) => {
        const clamped = Math.max(0, Math.min(validEntries.length - 1, idx));
        const e = validEntries[clamped];
        return { offset: e.byteOffset, length: e.frameSizeBytes };
      },
    };
  }

  // Fallback: compute fixed frame stride from VM parameters or standard DP-50 strides
  const candidateStrides = [
    128 + vmLineNum * vmSampleNum,
    128 + 160 * 956, // 75L38EA Linear (153,088 B)
    128 + 128 * 956, // 65C15EAV Convex (122,496 B)
  ].filter((s) => s > 128);

  for (const stride of candidateStrides) {
    if (rawBeamSizeBytes >= stride && rawBeamSizeBytes % stride === 0) {
      const count = rawBeamSizeBytes / stride;
      return {
        frameCount: count,
        getRange: (idx: number) => {
          const clamped = Math.max(0, Math.min(count - 1, idx));
          return { offset: clamped * stride, length: stride };
        },
      };
    }
  }

  const fallbackStride = candidateStrides[0] ?? rawBeamSizeBytes;
  const count = Math.max(1, Math.floor(rawBeamSizeBytes / fallbackStride));
  return {
    frameCount: count,
    getRange: (idx: number) => {
      const clamped = Math.max(0, Math.min(count - 1, idx));
      const offset = clamped * fallbackStride;
      const length = Math.min(fallbackStride, rawBeamSizeBytes - offset);
      return length > 128 ? { offset, length } : null;
    },
  };
}

/**
 * Core unified Mindray DP-50 backup parser shared by Browser (GitHub Pages / local folders) and Node.js server.
 */
export async function buildDp50ArchiveFromEntries(
  entries: Dp50VirtualFileEntry[],
  sourceLabel: string,
  sourceKind: 'bundled-sample' | 'local-folder',
  objectUrls: string[] = [],
): Promise<Dp50BackupArchive> {
  const totalFiles = entries.length;
  const totalBytes = entries.reduce((acc, e) => acc + e.size, 0);

  let machineType = 'DP50Vet';
  let patients: Dp50PatientRecord[] = [];
  const measurementsByPatient: Record<number, Dp50MeasurementRecord[]> = {};

  // 1. Parse BASICINFO.PID if present
  const basicEntry = entries.find((e) => getFileName(e.relativePath).toLowerCase() === 'basicinfo.pid');
  if (basicEntry) {
    try {
      const bytes = await basicEntry.readBytes();
      const parsed = parseBasicInfoPid(bytes);
      machineType = parsed.machineType;
      patients = parsed.patients;
    } catch {
      // Keep fallback empty patients if corrupted
    }
  }

  // 2. Parse all PRIVATE.PID files and attach ExamFiles + HistMeasTable to matching patients
  const privateEntries = entries.filter(
    (e) => getFileName(e.relativePath).toLowerCase() === 'private.pid',
  );
  for (const priv of privateEntries) {
    try {
      const bytes = await priv.readBytes();
      const parsed = parsePrivatePid(bytes);
      const patient = matchPatientForPath(priv.relativePath, patients);
      if (patient) {
        if (parsed.measurements.length > 0) {
          measurementsByPatient[patient.patientIndex] = parsed.measurements;
        }
        // Attach examFiles to the patient's series (or first series if single series)
        const allSeries = patient.studies.flatMap((s) => s.series);
        if (allSeries.length > 0) {
          allSeries[0].examFiles = parsed.examFiles;
        }
      }
    } catch {
      // Skip unreadable private database
    }
  }

  // 3. Group asset directories containing DP-50 asset marker files
  const assetDirs = new Map<string, Map<string, Dp50VirtualFileEntry>>();
  for (const entry of entries) {
    const fileNameLower = getFileName(entry.relativePath).toLowerCase();
    if (!ASSET_MARKER_FILES.has(fileNameLower)) continue;
    const dir = getDirName(entry.relativePath) || 'ROOT_ASSET';
    let fileMap = assetDirs.get(dir);
    if (!fileMap) {
      fileMap = new Map<string, Dp50VirtualFileEntry>();
      assetDirs.set(dir, fileMap);
    }
    fileMap.set(fileNameLower, entry);
  }

  // 4. Parse every discovered asset bundle
  const assets: Dp50AssetBundle[] = [];
  for (const [dirPath, fileMap] of assetDirs.entries()) {
    const assetId = getFileName(dirPath) || 'DP50_ASSET';
    const parentDir = getDirName(dirPath);
    const seriesPath = getFileName(parentDir);
    const matchedPatient = matchPatientForPath(dirPath, patients);

    const vmEntry = fileMap.get('virtualmachine.txt');
    const beEntry = fileMap.get('backendsystem.txt');
    const dcmEntry = fileMap.get('dcmregionpara.txt');
    const xmlEntry = fileMap.get('app.xml');
    const vmBinEntry = fileMap.get('virtualmachine.bin');
    const bcEntry = fileMap.get('bc_cinepartition0.bin');
    const thumbEntry =
      fileMap.get('thumbnail.png') ?? fileMap.get('thumbnail.bmp') ?? fileMap.get('thumbnail.jpg');

    const [vmText, beText, dcmText, xmlText, vmBinBytes] = await Promise.all([
      vmEntry ? vmEntry.readText().catch(() => null) : Promise.resolve(null),
      beEntry ? beEntry.readText().catch(() => null) : Promise.resolve(null),
      dcmEntry ? dcmEntry.readText().catch(() => null) : Promise.resolve(null),
      xmlEntry ? xmlEntry.readText().catch(() => null) : Promise.resolve(null),
      vmBinEntry ? vmBinEntry.readBytes().catch(() => null) : Promise.resolve(null),
    ]);

    const vm = vmText ? parseVirtualMachineTxt(vmText) : null;
    const backend = beText ? parseBackEndSystemTxt(beText) : null;
    const dcmRegion = dcmText ? parseDcmRegionParaTxt(dcmText) : null;
    const appXml = xmlText ? parseAppXml(xmlText) : null;
    const frameTable = vmBinBytes ? parseVirtualMachineBin(vmBinBytes) : [];

    const rawBeamSizeBytes = bcEntry?.size ?? 0;
    const hasRawBeamData = Boolean(bcEntry && rawBeamSizeBytes > 128);
    const layout = inferFrameLayout(
      frameTable,
      rawBeamSizeBytes,
      vm?.totalDispLineNum ?? 160,
      vm?.uploadPointNum ?? 956,
    );

    const assetType: 'FRM' | 'CIN' =
      backend?.cineType === 'CIN' || layout.frameCount > 5 || frameTable.length > 5 ? 'CIN' : 'FRM';

    const captureDateDisplay =
      appXml?.captureDateDisplay ??
      matchedPatient?.studies[0]?.studyDateDisplay ??
      'Unknown Date';

    const thumbnailUrl = thumbEntry?.getThumbnailUrl ? thumbEntry.getThumbnailUrl() : null;

    const loadRawFrameBytes =
      bcEntry && hasRawBeamData
        ? async (frameIndex: number): Promise<Uint8Array | null> => {
            const range = layout.getRange(frameIndex);
            if (!range) return null;
            return bcEntry.readSlice(range.offset, range.offset + range.length);
          }
        : undefined;

    assets.push({
      assetId,
      patientIndex: matchedPatient?.patientIndex ?? null,
      patientPath: matchedPatient?.patientPath ?? getDirName(parentDir),
      seriesPath,
      assetType,
      captureDateDisplay,
      vm,
      backend,
      dcmRegion,
      appXml,
      frameTable,
      frameCount: hasRawBeamData ? layout.frameCount : Math.max(1, frameTable.length),
      hasRawBeamData,
      rawBeamSizeBytes,
      hasThumbnail: Boolean(thumbEntry),
      thumbnailUrl,
      loadRawFrameBytes,
    });
  }

  // If user opened a standalone DP-50 asset folder without BASICINFO.PID, synthesize a patient group
  if (patients.length === 0 && assets.length > 0) {
    const first = assets[0];
    patients = [
      {
        patientIndex: 1,
        patientId: 'LOCAL-DP50',
        patientPath: first.patientPath || 'local',
        name: 'Local DP-50 Backup',
        owner: 'Imported Folder',
        speciesCode: 0,
        speciesLabel: 'Veterinary / General',
        sexCode: 0,
        sexLabel: 'Unspecified',
        birthDate: null,
        ageDisplay: null,
        studies: [
          {
            studyIndex: 1,
            patientIndex: 1,
            studyId: 'LOCAL-STUDY',
            studyDateIso: null,
            studyDateDisplay: first.captureDateDisplay,
            ageDisplay: null,
            series: [
              {
                seriesIndex: 1,
                studyIndex: 1,
                patientIndex: 1,
                seriesPath: first.seriesPath || 'SERIES-1',
                seriesId: first.seriesPath || 'SERIES-1',
                seriesDateDisplay: first.captureDateDisplay,
                examModeRaw: first.backend?.sysExamModeId ?? 'GENERAL',
                examLabel: first.backend?.examModeCaption ?? 'Ultrasound',
                imageCount: assets.filter((a) => a.assetType === 'FRM').length,
                clipCount: assets.filter((a) => a.assetType === 'CIN').length,
                isComplete: true,
                isVerified: true,
                examFiles: [],
              },
            ],
          },
        ],
      },
    ];
    for (const a of assets) a.patientIndex = 1;
  }

  // Sort assets: raw beamformer assets first (so Live DSC Simulation opens immediately), then newest first
  assets.sort((a, b) => {
    if (a.hasRawBeamData !== b.hasRawBeamData) return a.hasRawBeamData ? -1 : 1;
    // Prefer convex + linear showcase order by assetId descending
    return b.assetId.localeCompare(a.assetId);
  });

  return {
    sourceLabel,
    sourceKind,
    machineType,
    patients,
    assets,
    measurementsByPatient,
    totalFiles,
    totalBytes,
    objectUrls,
  };
}

interface BundledSampleManifest {
  files: Array<{ path: string; size: number }>;
}

/**
 * Load the bundled real Mindray DP-50 Vet backup dataset from ./dp50-sample/ (works on static GitHub Pages & localhost).
 */
export async function loadBundledDp50Sample(): Promise<Dp50BackupArchive> {
  const res = await fetch('./dp50-sample/manifest.json');
  if (!res.ok) {
    throw new Error(`Could not load Mindray DP-50 sample manifest (${res.status})`);
  }
  const manifest = (await res.json()) as BundledSampleManifest;
  const cache = new Map<string, Promise<Uint8Array>>();

  const fetchBytesCached = (relPath: string): Promise<Uint8Array> => {
    let p = cache.get(relPath);
    if (!p) {
      const url = `./dp50-sample/${relPath}`;
      p = fetch(url).then(async (r) => {
        if (!r.ok) throw new Error(`Failed to fetch ${relPath} (${r.status})`);
        return new Uint8Array(await r.arrayBuffer());
      });
      cache.set(relPath, p);
    }
    return p;
  };

  const entries: Dp50VirtualFileEntry[] = manifest.files.map((item) => {
    const relPath = normalizePath(item.path);
    const url = `./dp50-sample/${relPath}`;
    return {
      relativePath: relPath,
      size: item.size,
      readBytes: () => fetchBytesCached(relPath),
      readText: async () => {
        const bytes = await fetchBytesCached(relPath);
        return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      },
      readSlice: async (start: number, end: number) => {
        const bytes = await fetchBytesCached(relPath);
        return bytes.subarray(Math.max(0, start), Math.min(bytes.length, end));
      },
      getThumbnailUrl: () => url,
    };
  });

  return buildDp50ArchiveFromEntries(
    entries,
    'Mindray DP-50 Vet Sample Backup (Real Clinic Data)',
    'bundled-sample',
  );
}

/**
 * Load ANY user-selected local Mindray DP-50 backup folder via <input webkitdirectory> or Drag-and-Drop.
 * Uses File.slice() lazily on BC_CinePartition0.bin so 60MB+ 500-frame cine loops play smoothly without RAM spikes.
 */
export async function loadDp50BackupFromFileList(
  fileList: FileList | File[],
): Promise<Dp50BackupArchive> {
  const files = Array.from(fileList);
  if (files.length === 0) {
    throw new Error('No files selected from the Mindray DP-50 backup folder.');
  }

  const objectUrls: string[] = [];
  const firstRel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || files[0].name;
  const rootFolderName = firstRel.includes('/') ? firstRel.split('/')[0] : 'Local DP-50 Backup';

  const entries: Dp50VirtualFileEntry[] = files.map((file) => {
    const rawPath =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const relativePath = normalizePath(rawPath);
    const lower = relativePath.toLowerCase();
    const isThumb =
      lower.endsWith('thumbnail.bmp') ||
      lower.endsWith('thumbnail.png') ||
      lower.endsWith('thumbnail.jpg');

    let createdUrl: string | null = null;
    return {
      relativePath,
      size: file.size,
      readBytes: async () => new Uint8Array(await file.arrayBuffer()),
      readText: async () => file.text(),
      readSlice: async (start: number, end: number) => {
        const slice = file.slice(Math.max(0, start), Math.min(file.size, end));
        return new Uint8Array(await slice.arrayBuffer());
      },
      getThumbnailUrl: () => {
        if (!isThumb) return null;
        if (!createdUrl) {
          createdUrl = URL.createObjectURL(file);
          objectUrls.push(createdUrl);
        }
        return createdUrl;
      },
    };
  });

  return buildDp50ArchiveFromEntries(entries, rootFolderName, 'local-folder', objectUrls);
}

/**
 * Recursively collect files from DataTransferItemList when a user drags & drops an entire DP-50 backup folder.
 */
export async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const results: File[] = [];

  type WebkitEntry = {
    isFile: boolean;
    isDirectory: boolean;
    name: string;
    fullPath: string;
    file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
    createReader?: () => {
      readEntries: (cb: (entries: WebkitEntry[]) => void, err?: (e: unknown) => void) => void;
    };
  };

  const traverse = async (entry: WebkitEntry, prefix: string): Promise<void> => {
    if (entry.isFile && entry.file) {
      const f = await new Promise<File | null>((resolve) => {
        entry.file!(
          (file) => resolve(file),
          () => resolve(null),
        );
      });
      if (f) {
        const relPath = prefix ? `${prefix}/${f.name}` : f.name;
        Object.defineProperty(f, 'webkitRelativePath', {
          value: relPath,
          configurable: true,
        });
        results.push(f);
      }
    } else if (entry.isDirectory && entry.createReader) {
      const reader = entry.createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      while (true) {
        const batch = await new Promise<WebkitEntry[]>((resolve) => {
          reader.readEntries(
            (ents) => resolve(ents),
            () => resolve([]),
          );
        });
        if (batch.length === 0) break;
        for (const child of batch) {
          await traverse(child, nextPrefix);
        }
      }
    }
  };

  let usedEntries = false;
  for (const item of items) {
    const getEntry = (item as DataTransferItem & { webkitGetAsEntry?: () => WebkitEntry | null })
      .webkitGetAsEntry;
    if (typeof getEntry === 'function') {
      const entry = getEntry.call(item);
      if (entry) {
        usedEntries = true;
        await traverse(entry, '');
      }
    }
  }

  if (!usedEntries && dataTransfer.files) {
    return Array.from(dataTransfer.files);
  }
  return results;
}

export function revokeDp50ArchiveUrls(archive: Dp50BackupArchive | null): void {
  if (!archive) return;
  for (const url of archive.objectUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore cleanup errors
    }
  }
}
