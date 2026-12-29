import {
  decodeUncompressedDicomFrameToRgba,
  parseDicomMetadataLazy,
  type Dp50DicomDecodedFrame,
} from './dicomParser';
import {
  parseAppMeasurements,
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
  type Dp50PrivateExamFile,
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
  'app.dat',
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
    if (
      leaf &&
      (norm.includes(`/${leaf}/`) || norm.startsWith(`${leaf}/`) || norm.endsWith(`/${leaf}`))
    ) {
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

  const validEntries = frameTable.filter(
    (e) =>
      e.byteOffset >= 0 &&
      e.frameSizeBytes > 128 &&
      e.byteOffset + e.frameSizeBytes <= rawBeamSizeBytes,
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
 * Supports BASICINFO.PID, multi-series PRIVATE.PID, app.xml + app.dat saved calipers,
 * multi-frame CIN loops (BC_CinePartition0.bin), FRM still frames, and standalone series .BMP/.PNG captures.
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
  const examFileMetaByAssetId = new Map<string, Dp50PrivateExamFile>();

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

  // 2. Parse all PRIVATE.PID files and attach ExamFiles to exact matching seriesIndex + HistMeasTable
  const privateEntries = entries.filter(
    (e) => getFileName(e.relativePath).toLowerCase() === 'private.pid',
  );
  for (const priv of privateEntries) {
    try {
      const bytes = await priv.readBytes();
      const parsed = parsePrivatePid(bytes);
      for (const ef of parsed.examFiles) {
        if (ef.assetId) examFileMetaByAssetId.set(ef.assetId, ef);
      }
      const patient = matchPatientForPath(priv.relativePath, patients);
      if (patient) {
        if (parsed.measurements.length > 0) {
          measurementsByPatient[patient.patientIndex] = parsed.measurements;
        }
        const allSeries = patient.studies.flatMap((s) => s.series);
        if (allSeries.length === 1) {
          allSeries[0].examFiles = parsed.examFiles;
        } else if (allSeries.length > 1) {
          const bySeriesIdx = new Map<number, Dp50PrivateExamFile[]>();
          for (const ef of parsed.examFiles) {
            const arr = bySeriesIdx.get(ef.seriesIndex) ?? [];
            arr.push(ef);
            bySeriesIdx.set(ef.seriesIndex, arr);
          }
          for (const ser of allSeries) {
            ser.examFiles = bySeriesIdx.get(ser.seriesIndex) ?? [];
          }
        }
      }
    } catch {
      // Skip unreadable private database
    }
  }

  // 3. Group asset directories containing DP-50 marker files, standalone BMP/PNGs, AND native DICOM (.DCM) files
  const assetDirs = new Map<string, Map<string, Dp50VirtualFileEntry>>();
  const standaloneImages: Dp50VirtualFileEntry[] = [];
  const dicomEntries: Dp50VirtualFileEntry[] = [];

  for (const entry of entries) {
    const fileName = getFileName(entry.relativePath);
    const fileNameLower = fileName.toLowerCase();
    if (fileNameLower.endsWith('.dcm') || fileNameLower.endsWith('.dicom')) {
      dicomEntries.push(entry);
    } else if (ASSET_MARKER_FILES.has(fileNameLower)) {
      const dir = getDirName(entry.relativePath) || 'ROOT_ASSET';
      let fileMap = assetDirs.get(dir);
      if (!fileMap) {
        fileMap = new Map<string, Dp50VirtualFileEntry>();
        assetDirs.set(dir, fileMap);
      }
      fileMap.set(fileNameLower, entry);
    } else if (
      /\.(bmp|png|jpg|jpeg)$/i.test(fileName) &&
      !fileNameLower.startsWith('thumbnail.')
    ) {
      standaloneImages.push(entry);
    }
  }

  // 4. Parse every discovered asset bundle concurrently in batches for fast HTTP/2 startup
  const parseAssetDir = async (
    dirPath: string,
    fileMap: Map<string, Dp50VirtualFileEntry>,
  ): Promise<Dp50AssetBundle> => {
    const assetId = getFileName(dirPath) || 'DP50_ASSET';
    const parentDir = getDirName(dirPath);
    const seriesPath = getFileName(parentDir);
    const matchedPatient = matchPatientForPath(dirPath, patients);
    const indexedMeta = examFileMetaByAssetId.get(assetId);

    const vmEntry = fileMap.get('virtualmachine.txt');
    const beEntry = fileMap.get('backendsystem.txt');
    const dcmEntry = fileMap.get('dcmregionpara.txt');
    const xmlEntry = fileMap.get('app.xml');
    const datEntry = fileMap.get('app.dat');
    const vmBinEntry = fileMap.get('virtualmachine.bin');
    const bcEntry = fileMap.get('bc_cinepartition0.bin');
    const thumbEntry =
      fileMap.get('thumbnail.png') ?? fileMap.get('thumbnail.bmp') ?? fileMap.get('thumbnail.jpg');

    const [vmText, beText, dcmText, xmlText, datBytes, vmBinBytes] = await Promise.all([
      vmEntry ? vmEntry.readText().catch(() => null) : Promise.resolve(null),
      beEntry ? beEntry.readText().catch(() => null) : Promise.resolve(null),
      dcmEntry ? dcmEntry.readText().catch(() => null) : Promise.resolve(null),
      xmlEntry ? xmlEntry.readText().catch(() => null) : Promise.resolve(null),
      datEntry ? datEntry.readBytes().catch(() => null) : Promise.resolve(null),
      vmBinEntry ? vmBinEntry.readBytes().catch(() => null) : Promise.resolve(null),
    ]);

    const vm = vmText ? parseVirtualMachineTxt(vmText) : null;
    const backend = beText ? parseBackEndSystemTxt(beText) : null;
    const dcmRegion = dcmText ? parseDcmRegionParaTxt(dcmText) : null;
    const appXml = xmlText ? parseAppXml(xmlText) : null;
    const machineMeasurements = xmlText ? parseAppMeasurements(xmlText, datBytes) : [];
    const frameTable = vmBinBytes ? parseVirtualMachineBin(vmBinBytes) : [];

    const rawBeamSizeBytes = bcEntry?.size ?? 0;
    const hasRawBeamData = Boolean(bcEntry && rawBeamSizeBytes > 128);
    const layout = inferFrameLayout(
      frameTable,
      rawBeamSizeBytes,
      vm?.totalDispLineNum ?? 160,
      vm?.uploadPointNum ?? 956,
    );

    const declaredFrameCount = Math.max(
      layout.frameCount,
      frameTable.length,
      vm?.frameCountDeclared ?? 1,
    );

    const assetType: 'FRM' | 'CIN' =
      indexedMeta?.imgType === 'CIN' ||
      backend?.cineType === 'CIN' ||
      layout.frameCount > 3 ||
      declaredFrameCount > 5
        ? 'CIN'
        : 'FRM';

    const captureDateDisplay =
      appXml?.captureDateDisplay ??
      indexedMeta?.savedDateDisplay ??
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

    return {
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
      dicom: null,
      machineMeasurements,
      frameTable,
      frameCount: hasRawBeamData ? layout.frameCount : 0,
      declaredFrameCount,
      hasRawBeamData,
      rawBeamSizeBytes,
      hasThumbnail: Boolean(thumbEntry),
      thumbnailUrl,
      loadRawFrameBytes,
    };
  };

  const assets: Dp50AssetBundle[] = [];
  const dirPairs = Array.from(assetDirs.entries());
  const BATCH_SIZE = 12;
  for (let i = 0; i < dirPairs.length; i += BATCH_SIZE) {
    const batch = dirPairs.slice(i, i + BATCH_SIZE);
    const parsedBatch = await Promise.all(batch.map(([d, fm]) => parseAssetDir(d, fm)));
    assets.push(...parsedBatch);
  }

  // 5. Register standalone series .BMP/.PNG captures (e.g., Milo's 202612191117400005ABD.BMP)
  const existingAssetIds = new Set(assets.map((a) => a.assetId));
  for (const imgEntry of standaloneImages) {
    const fname = getFileName(imgEntry.relativePath);
    const assetId = fname.replace(/\.[^.]+$/, '');
    if (existingAssetIds.has(assetId)) continue;
    existingAssetIds.add(assetId);

    const parentDir = getDirName(imgEntry.relativePath);
    const seriesPath = getFileName(parentDir);
    const matchedPatient = matchPatientForPath(imgEntry.relativePath, patients);
    const indexedMeta = examFileMetaByAssetId.get(assetId);

    assets.push({
      assetId,
      patientIndex: matchedPatient?.patientIndex ?? null,
      patientPath: matchedPatient?.patientPath ?? getDirName(parentDir),
      seriesPath,
      assetType: 'BMP',
      captureDateDisplay:
        indexedMeta?.savedDateDisplay ??
        matchedPatient?.studies[0]?.studyDateDisplay ??
        'Screen Capture',
      vm: null,
      backend: null,
      dcmRegion: null,
      appXml: null,
      dicom: null,
      machineMeasurements: [],
      frameTable: [],
      frameCount: 0,
      declaredFrameCount: 1,
      hasRawBeamData: false,
      rawBeamSizeBytes: 0,
      hasThumbnail: true,
      thumbnailUrl: imgEntry.getThumbnailUrl ? imgEntry.getThumbnailUrl() : null,
    });
  }

  // 6. Parse all native DICOM (.DCM) files (uncompressed RGB/Mono stills & encapsulated multi-frame JPEG cines)
  if (dicomEntries.length > 0) {
    let nextPatientIndex =
      patients.reduce((max, p) => Math.max(max, p.patientIndex), 0) + 1;
    let nextStudyIndex =
      patients.reduce(
        (max, p) => Math.max(max, ...p.studies.map((s) => s.studyIndex), 0),
        0,
      ) + 1;
    let nextSeriesIndex =
      patients.reduce(
        (max, p) =>
          Math.max(
            max,
            ...p.studies.flatMap((s) => s.series.map((sr) => sr.seriesIndex)),
            0,
          ),
        0,
      ) + 1;

    const findOrCreateDicomPatient = (
      patientId: string,
      patientName: string,
      patientSex: string,
      birthDate: string | null,
      studyDateDisplay: string,
      studyId: string,
      seriesPath: string,
    ): { patient: Dp50PatientRecord; seriesIndex: number } => {
      const normId = patientId.trim().toLowerCase();
      const normName = patientName.trim().toLowerCase();
      let found = patients.find(
        (p) =>
          (normId && p.patientId.trim().toLowerCase() === normId) ||
          (normName && p.name.trim().toLowerCase() === normName),
      );
      if (!found) {
        const pIdx = nextPatientIndex++;
        const stIdx = nextStudyIndex++;
        const srIdx = nextSeriesIndex++;
        found = {
          patientIndex: pIdx,
          patientId: patientId || `DCM-${pIdx}`,
          patientPath: seriesPath || 'DICOM',
          name: patientName || `DICOM Patient #${pIdx}`,
          owner: 'DICOM Export',
          speciesCode: 0,
          speciesLabel: 'Veterinary / DICOM',
          sexCode: patientSex === 'Male' ? 1 : patientSex === 'Female' ? 2 : 0,
          sexLabel: patientSex || 'Unspecified',
          birthDate,
          ageDisplay: null,
          studies: [
            {
              studyIndex: stIdx,
              patientIndex: pIdx,
              studyId: studyId || `DCM-STUDY-${stIdx}`,
              studyDateIso: null,
              studyDateDisplay,
              ageDisplay: null,
              series: [
                {
                  seriesIndex: srIdx,
                  studyIndex: stIdx,
                  patientIndex: pIdx,
                  seriesPath: seriesPath || 'DICOM',
                  seriesId: `DCM-SERIES-${srIdx}`,
                  seriesDateDisplay: studyDateDisplay,
                  examModeRaw: 'DICOM_US',
                  examLabel: 'Mindray DICOM Ultrasound',
                  imageCount: 0,
                  clipCount: 0,
                  isComplete: true,
                  isVerified: true,
                  examFiles: [],
                },
              ],
            },
          ],
        };
        patients.push(found);
      }
      const firstSeries = found.studies[0]?.series[0];
      return { patient: found, seriesIndex: firstSeries?.seriesIndex ?? 1 };
    };

    const parsedDicoms = await Promise.all(
      dicomEntries.map(async (dcmEntry) => {
        try {
          const meta = await parseDicomMetadataLazy(dcmEntry.size, dcmEntry.readSlice);
          return { entry: dcmEntry, meta };
        } catch {
          return null;
        }
      }),
    );

    let dcmInstanceCounter = 1;
    for (const item of parsedDicoms) {
      if (!item) continue;
      const { entry: dcmEntry, meta } = item;
      const fname = getFileName(dcmEntry.relativePath);
      const baseAssetId = fname.replace(/\.[^.]+$/, '');
      const assetId = existingAssetIds.has(baseAssetId) ? `${baseAssetId}_DCM` : baseAssetId;
      existingAssetIds.add(assetId);

      const dirName = getDirName(dcmEntry.relativePath) || 'DICOM';
      const { patient, seriesIndex } = findOrCreateDicomPatient(
        meta.patientId,
        meta.patientName,
        meta.patientSex,
        meta.patientBirthDate,
        meta.studyDateDisplay,
        meta.studyInstanceUid.slice(-14) || meta.studyDate || 'DICOM',
        dirName,
      );

      const isMultiFrame = meta.frameRanges.length > 1 || meta.numberOfFrames > 1;
      const targetSeries = patient.studies[0]?.series[0];
      if (targetSeries) {
        if (isMultiFrame) targetSeries.clipCount += 1;
        else targetSeries.imageCount += 1;
        targetSeries.examFiles.push({
          examFileIndex: 10000 + dcmInstanceCounter,
          seriesIndex,
          filename: fname,
          assetId,
          imgType: 'DCM',
          savedDateDisplay: meta.studyDateDisplay,
          fileLengthBytes: dcmEntry.size,
          instanceNumber: dcmInstanceCounter++,
          sopInstanceUid: meta.sopInstanceUid,
          isKeyImage: false,
        });
      }

      const dcmRegion = meta.usRegion
        ? {
            phyDeltaXCmPerPx: meta.usRegion.phyDeltaXCmPerPx,
            phyDeltaYCmPerPx: meta.usRegion.phyDeltaYCmPerPx,
            x0: meta.usRegion.x0,
            x1: meta.usRegion.x1,
            y0: meta.usRegion.y0,
            y1: meta.usRegion.y1,
            virX: Math.round((meta.usRegion.x0 + meta.usRegion.x1) / 2),
            virY: meta.usRegion.y0,
            examName: meta.studyDescription || 'DICOM US',
            probeName: meta.modelName || 'DP-50 DICOM',
          }
        : null;

      const loadDicomFrame = async (frameIndex: number): Promise<Dp50DicomDecodedFrame | null> => {
        if (meta.frameRanges.length === 0) return null;
        const clamped = Math.max(0, Math.min(meta.frameRanges.length - 1, frameIndex));
        const range = meta.frameRanges[clamped];
        const rawSlice = await dcmEntry.readSlice(range.offset, range.offset + range.length);
        if (rawSlice.length === 0) return null;
        if (meta.isJpeg) {
          return {
            kind: 'jpeg',
            width: meta.columns,
            height: meta.rows,
            bytes: rawSlice,
          };
        }
        const rgba = decodeUncompressedDicomFrameToRgba(rawSlice, meta);
        return {
          kind: 'rgba',
          width: meta.columns,
          height: meta.rows,
          rgba,
        };
      };

      assets.push({
        assetId,
        patientIndex: patient.patientIndex,
        patientPath: patient.patientPath,
        seriesPath: dirName,
        assetType: 'DCM',
        captureDateDisplay: meta.studyDateDisplay,
        vm: null,
        backend: null,
        dcmRegion,
        appXml: null,
        dicom: meta,
        machineMeasurements: [],
        frameTable: meta.frameRanges.map((r) => ({
          index: r.index,
          frameSizeBytes: r.length,
          byteOffset: r.offset,
          flags: meta.isJpeg ? 0x4a50 : 0x5247,
        })),
        frameCount: meta.frameRanges.length,
        declaredFrameCount: Math.max(meta.numberOfFrames, meta.frameRanges.length),
        hasRawBeamData: false,
        rawBeamSizeBytes: dcmEntry.size,
        hasThumbnail: false,
        thumbnailUrl: null,
        loadDicomFrame,
      });
    }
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
                imageCount: assets.filter((a) => a.assetType === 'FRM' || a.assetType === 'DCM').length,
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

  // Sort assets: prioritize playable multi-frame CIN/DCM & measured FRM first, then still DCM & raw FRM, then preview CIN / BMP
  assets.sort((a, b) => {
    const score = (x: Dp50AssetBundle) => {
      if (x.assetType === 'DCM' && x.frameCount > 1) return 5;
      if (x.assetType === 'CIN' && x.hasRawBeamData && x.frameCount > 1) return 4;
      if (x.hasRawBeamData && x.machineMeasurements.length > 0) return 3;
      if (x.assetType === 'DCM') return 3;
      if (x.hasRawBeamData) return 2;
      if (x.assetType === 'BMP') return 1;
      return 0;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return a.assetId.localeCompare(b.assetId);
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
 * Uses lazy per-asset fetching for BC_CinePartition0.bin so startup stays fast even with 83 real assets!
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
    'Mindray DP-50 Vet Clinic Sample + DICOM (5 Patients · 87 Captures)',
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
  const firstRel =
    (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath || files[0].name;
  const rootFolderName = firstRel.includes('/') ? firstRel.split('/')[0] : 'Local DP-50 Backup';

  const entries: Dp50VirtualFileEntry[] = files.map((file) => {
    const rawPath =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const relativePath = normalizePath(rawPath);
    const lower = relativePath.toLowerCase();
    const isImage =
      lower.endsWith('.bmp') ||
      lower.endsWith('.png') ||
      lower.endsWith('.jpg') ||
      lower.endsWith('.jpeg');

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
        if (!isImage) return null;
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
