import { PureSqliteDatabase, type SqliteRow } from './sqliteReader';
import type { Dp50DicomDecodedFrame, Dp50DicomMeta } from './dicomParser';

export interface MindrayDataTreeNode {
  name: string;
  props: Record<string, string>;
  children: Record<string, MindrayDataTreeNode>;
}

export interface Dp50VirtualMachineParams {
  probeName: string;
  probeType: 'linear' | 'convex';
  probeTypeRaw: number;
  probeRadiusMm: number;
  probeElementCount: number;
  probeElementGapMm: number;
  scanAngleRad: number;
  depthMm: number;
  topDepthMm: number;
  focusDepthMm: number;
  focusNum: number;
  frameRateHz: number;
  acousticPowerPct: number;
  bGainDisplay: number;
  mitiLabel: string;
  dispLineStart: number;
  dispLineEnd: number;
  dispPointEnd: number;
  totalDispLineNum: number;
  uploadPointNum: number;
  dotPerLine: number;
  frameCountDeclared: number;
  scanDensity: number;
  spatialCompoundAngles: number;
  thiEnabled: boolean;
}

export interface Dp50BackEndParams {
  cineType: 'FRM' | 'CIN' | string;
  saveMode: string;
  examModeCaption: string;
  sysExamModeId: string;
  bGain: number;
  grayMapIdx: number;
  smoothIdx: number;
  iClearLevel: number;
  scanDensity: number;
  spaceCompSwitch: boolean;
  thiEnabled: boolean;
  tgc: number[]; // 8 sliders (0..100)
  lgc: number[]; // 8 sliders (0..100)
  colorize: boolean;
  colorizeMapIdx: number;
  gamma: number;
  rejection: number;
  hReverse: boolean;
  vReverse: boolean;
  userZoomScale: number;
  grayCurveOffset: number | null;
  tintCurveOffset: number | null;
}

export interface Dp50DcmRegionParams {
  phyDeltaXCmPerPx: number;
  phyDeltaYCmPerPx: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  virX: number;
  virY: number;
  examName: string;
  probeName: string;
}

export interface Dp50AppXmlInfo {
  productType: string;
  sysSoftVer: number;
  sysSoftBuild: string;
  captureDateDisplay: string | null;
  imageRect: { left: number; top: number; right: number; bottom: number } | null;
  measurementControllerCount: number;
}

export interface Dp50FrameIndexEntry {
  index: number;
  frameSizeBytes: number;
  byteOffset: number;
  flags: number;
}

export interface Dp50PatientRecord {
  patientIndex: number;
  patientId: string;
  patientPath: string;
  name: string;
  owner: string;
  speciesCode: number;
  speciesLabel: string;
  sexCode: number;
  sexLabel: string;
  birthDate: string | null;
  ageDisplay: string | null;
  studies: Dp50StudyRecord[];
}

export interface Dp50StudyRecord {
  studyIndex: number;
  patientIndex: number;
  studyId: string;
  studyDateIso: string | null;
  studyDateDisplay: string;
  ageDisplay: string | null;
  series: Dp50SeriesRecord[];
}

export interface Dp50SeriesRecord {
  seriesIndex: number;
  studyIndex: number;
  patientIndex: number;
  seriesPath: string;
  seriesId: string;
  seriesDateDisplay: string;
  examModeRaw: string;
  examLabel: string;
  imageCount: number;
  clipCount: number;
  isComplete: boolean;
  isVerified: boolean;
  examFiles: Dp50PrivateExamFile[];
}

export interface Dp50PrivateExamFile {
  examFileIndex: number;
  seriesIndex: number;
  filename: string;
  assetId: string;
  imgType: 'FRM' | 'CIN' | 'BMP' | 'DCM';
  savedDateDisplay: string;
  fileLengthBytes: number;
  instanceNumber: number;
  sopInstanceUid: string;
  isKeyImage: boolean;
}

export interface Dp50MeasurementRecord {
  seriesIndex: number;
  category: number;
  qualifier: string;
  label: string;
  dataId: number;
  value: string;
  numericValue: number | null;
  unitCode: number;
  unitLabel: string;
  displayValue: string;
  valid: number;
}

export interface Dp50MachineMeasurement {
  channel: number;
  label: string;
  shape: 'line';
  /** Original Mindray DP-50 1024x768 display coordinates */
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  valueMm: number;
  unitCode: number;
  displayValue: string;
}

export interface Dp50AssetBundle {
  assetId: string;
  patientIndex: number | null;
  patientPath: string;
  seriesPath: string;
  assetType: 'FRM' | 'CIN' | 'BMP' | 'DCM';
  captureDateDisplay: string;
  vm: Dp50VirtualMachineParams | null;
  backend: Dp50BackEndParams | null;
  dcmRegion: Dp50DcmRegionParams | null;
  appXml: Dp50AppXmlInfo | null;
  dicom: Dp50DicomMeta | null;
  machineMeasurements: Dp50MachineMeasurement[];
  frameTable: Dp50FrameIndexEntry[];
  /** Number of playable raw beam or DICOM frames actually available */
  frameCount: number;
  /** Number of frames declared in VirtualMachine.bin / DICOM header */
  declaredFrameCount: number;
  hasRawBeamData: boolean;
  rawBeamSizeBytes: number;
  hasThumbnail: boolean;
  thumbnailUrl: string | null;
  /** Lazily loads one raw frame (header + beam lines) from File.slice() or fetched URL */
  loadRawFrameBytes?: (frameIndex: number) => Promise<Uint8Array | null>;
  /** Lazily loads one DICOM frame (uncompressed RGBA or encapsulated JPEG bytes) */
  loadDicomFrame?: (frameIndex: number) => Promise<Dp50DicomDecodedFrame | null>;
}

const UNIX_EPOCH_MINDRAY_MS = 2440588 * 86400000;

export function decodeMindrayTimestamp(rawMs: unknown): { iso: string | null; display: string } {
  if (typeof rawMs !== 'number' || !Number.isFinite(rawMs) || rawMs <= 0) {
    return { iso: null, display: 'N/A' };
  }
  const unixMs = rawMs - UNIX_EPOCH_MINDRAY_MS;
  const d = new Date(unixMs);
  if (Number.isNaN(d.getTime())) return { iso: null, display: 'N/A' };
  const iso = d.toISOString();
  const display = iso.replace('T', ' ').slice(0, 19);
  return { iso, display };
}

export function decodeMindrayBirthDate(raw: unknown): string | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  const year = raw >>> 16;
  const month = (raw >>> 8) & 0xff;
  const day = raw & 0xff;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function decodeAnimalSpecies(code: unknown): string {
  switch (code) {
    case 1:
      return 'Canine (Dog)';
    case 2:
      return 'Feline (Cat)';
    case 3:
      return 'Equine (Horse)';
    case 4:
      return 'Bovine (Cow)';
    case 5:
      return 'Ovine (Sheep)';
    default:
      return 'Veterinary / General';
  }
}

export function decodePatientSex(code: unknown): string {
  switch (code) {
    case 1:
      return 'Male';
    case 2:
      return 'Female';
    case 3:
      return 'Neutered / Other';
    default:
      return 'Unspecified';
  }
}

export function decodeAgeUnit(unit: unknown): string {
  switch (unit) {
    case 21001:
      return 'Days';
    case 21002:
      return 'Months';
    case 21003:
      return 'Years';
    default:
      return 'Y';
  }
}

export function decodeMindrayGuidExamLabel(raw: string): string {
  // Mindray stores ASCII exam IDs in reversed/grouped hex GUIDs like 5F444241-5F54-4143-0000-00004D415845 -> CAT_ABD_EXAM
  if (!raw) return 'General Ultrasound';
  if (/CAT_ABD|ABD/i.test(raw)) return 'Abdomen (CAT_ABD)';
  if (/CAT_MSK|MSK/i.test(raw)) return 'MSK / Small Parts';
  if (raw.toUpperCase().startsWith('5F444241-5F54-4143')) return 'Feline Abdomen (CAT_ABD_EXAM)';
  return raw.slice(0, 28);
}

/**
 * Parse Mindray DP-50 DATA_TREE_BEGIN=... / DATA_TREE_END=... key-value text trees.
 */
export function parseMindrayDataTree(text: string): MindrayDataTreeNode {
  const root: MindrayDataTreeNode = { name: 'ROOT', props: {}, children: {} };
  const stack: MindrayDataTreeNode[] = [root];

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();

    if (key === 'DATA_TREE_BEGIN') {
      const node: MindrayDataTreeNode = { name: val, props: {}, children: {} };
      const parent = stack[stack.length - 1];
      parent.children[val] = node;
      stack.push(node);
    } else if (key === 'DATA_TREE_END') {
      if (stack.length > 1) stack.pop();
    } else {
      stack[stack.length - 1].props[key] = val;
    }
  }
  return root;
}

function parseNumberArray(raw: string | undefined): number[] {
  if (!raw) return [];
  const match = /\{([^}]*)\}/.exec(raw);
  const inner = match ? match[1] : raw;
  return inner
    .split(',')
    .map((s) => Number.parseFloat(s.trim()))
    .filter((n) => Number.isFinite(n));
}

function findFirstProp(node: MindrayDataTreeNode, key: string): string | undefined {
  if (key in node.props) return node.props[key];
  for (const child of Object.values(node.children)) {
    const found = findFirstProp(child, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function findFirstNode(node: MindrayDataTreeNode, name: string): MindrayDataTreeNode | null {
  if (node.name === name) return node;
  for (const child of Object.values(node.children)) {
    const found = findFirstNode(child, name);
    if (found) return found;
  }
  return null;
}

export function parseVirtualMachineTxt(text: string): Dp50VirtualMachineParams {
  const tree = parseMindrayDataTree(text);
  const num = (k: string, fallback = 0) => {
    const v = Number.parseFloat(findFirstProp(tree, k) ?? '');
    return Number.isFinite(v) ? v : fallback;
  };
  const int = (k: string, fallback = 0) => {
    const v = Number.parseInt(findFirstProp(tree, k) ?? '', 10);
    return Number.isFinite(v) ? v : fallback;
  };

  const probeTypeRaw = int('nProbeType', 0);
  const lineStartArr = parseNumberArray(findFirstProp(tree, 'fBDispLineStart'));
  const lineEndArr = parseNumberArray(findFirstProp(tree, 'fBDispLineEnd'));
  const focusArr = parseNumberArray(findFirstProp(tree, 'fBFocusDepth'));

  return {
    probeName: findFirstProp(tree, 'sProbeName') || 'DP50-Probe',
    probeType: probeTypeRaw === 1 ? 'convex' : 'linear',
    probeTypeRaw,
    probeRadiusMm: num('fProbeRadius', probeTypeRaw === 1 ? 15 : 0.1),
    probeElementCount: int('nProbeElementNum', 80),
    probeElementGapMm: num('fProbeElementGap', 0.48),
    scanAngleRad: num('fBScanAngle', 0),
    depthMm: num('fDepth', 37),
    topDepthMm: num('fTopDepth', 0),
    focusDepthMm: focusArr[0] ?? 15,
    focusNum: int('nFocusNum', 1),
    frameRateHz: num('fFrameRate', 55),
    acousticPowerPct: num('fAPowerDisplay', 95.8),
    bGainDisplay: int('nBGainDisp', 75),
    mitiLabel: findFirstProp(tree, 'sMiti') || 'MI 0.7 TIS 0.1',
    dispLineStart: lineStartArr[0] ?? (probeTypeRaw === 1 ? -0.67 : -18.86),
    dispLineEnd: lineEndArr[0] ?? (probeTypeRaw === 1 ? 0.67 : 18.86),
    dispPointEnd: num('fBDispPointEnd', 36.96),
    totalDispLineNum: int('nBTotalDispLineNum', 160),
    uploadPointNum: int('nBUploadPointNum', 956),
    dotPerLine: int('nDotPerLine', 480),
    frameCountDeclared: int('mFrameCount', 1),
    scanDensity: int('nBFrameCorreLevel', 1),
    spatialCompoundAngles: int('nIBeamAngleNum', 3),
    thiEnabled: int('bTHI', 0) === 1,
  };
}

export function parseBackEndSystemTxt(text: string): Dp50BackEndParams {
  const tree = parseMindrayDataTree(text);
  const int = (k: string, fallback = 0) => {
    const v = Number.parseInt(findFirstProp(tree, k) ?? '', 10);
    return Number.isFinite(v) ? v : fallback;
  };
  const num = (k: string, fallback = 0) => {
    const v = Number.parseFloat(findFirstProp(tree, k) ?? '');
    return Number.isFinite(v) ? v : fallback;
  };

  const tgcRaw = parseNumberArray(findFirstProp(tree, 'nTGC'));
  const lgcRaw = parseNumberArray(findFirstProp(tree, 'nLGC'));
  const grayNode = findFirstNode(tree, 'gray_curve');
  const tintNode = findFirstNode(tree, 'tint_curve');

  return {
    cineType: findFirstProp(tree, 'CineType') || 'FRM',
    saveMode: findFirstProp(tree, 'SaveMode') || 'FROZEN_FRM',
    examModeCaption: findFirstProp(tree, 'mExamModeCaption') || 'Abdomen',
    sysExamModeId: findFirstProp(tree, 'mSysExamModeId') || 'CAT_ABD_EXAM',
    bGain: int('mnBGain', 75),
    grayMapIdx: int('mnBGrayMapIdx', 6),
    smoothIdx: int('mnBSmoothIdx', 0),
    iClearLevel: int('mniClear', 3),
    scanDensity: int('mnScanDensity', 2),
    spaceCompSwitch: int('mnSpaceCompSwitch', 1) === 1,
    thiEnabled: int('mbIsTHI', 0) === 1,
    tgc: tgcRaw.length === 8 ? tgcRaw : [42, 46, 50, 50, 50, 50, 50, 52],
    lgc: lgcRaw.length === 8 ? lgcRaw : [50, 50, 50, 50, 50, 50, 50, 50],
    colorize: int('colorize', 0) === 1,
    colorizeMapIdx: int('colorizemap', 0),
    gamma: int('gamma', 1),
    rejection: int('rejection', 0),
    hReverse: int('mbHReverse', 0) === 1,
    vReverse: int('mbVReverse', 0) === 1,
    userZoomScale: num('mfUserZoomScale', 1),
    grayCurveOffset: grayNode ? Number.parseInt(grayNode.props.OFFSET ?? '', 10) : null,
    tintCurveOffset: tintNode ? Number.parseInt(tintNode.props.OFFSET ?? '', 10) : null,
  };
}

export function parseDcmRegionParaTxt(text: string): Dp50DcmRegionParams {
  const tree = parseMindrayDataTree(text);
  const num = (k: string, fallback = 0) => {
    const v = Number.parseFloat(findFirstProp(tree, k) ?? '');
    return Number.isFinite(v) ? v : fallback;
  };
  const int = (k: string, fallback = 0) => {
    const v = Number.parseInt(findFirstProp(tree, k) ?? '', 10);
    return Number.isFinite(v) ? v : fallback;
  };

  return {
    phyDeltaXCmPerPx: num('PhyDeltaX', 0.0096),
    phyDeltaYCmPerPx: num('PhyDeltaY', 0.0096),
    x0: int('X0', 224),
    x1: int('X1', 864),
    y0: int('Y0', 69),
    y1: int('Y1', 551),
    virX: int('VirX', 320),
    virY: int('VirY', 48),
    examName: findFirstProp(tree, 'strExamName') || 'Abdomen',
    probeName: findFirstProp(tree, 'strProbeName') || 'DP50',
  };
}

export function parseAppXml(xml: string): Dp50AppXmlInfo {
  const attrVal = (tag: string): string => {
    const re = new RegExp(`<${tag}[^>]*\\bvalue="([^"]*)"`, 'i');
    return re.exec(xml)?.[1] ?? '';
  };

  const year = attrVal('Year');
  const month = attrVal('Month');
  const day = attrVal('Day');
  const hour = attrVal('Hour');
  const minute = attrVal('Minute');
  const second = attrVal('Second');
  const captureDateDisplay =
    year && month && day
      ? `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')} ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}:${second.padStart(2, '0')}`
      : null;

  const left = Number.parseInt(attrVal('LEFT'), 10);
  const top = Number.parseInt(attrVal('TOP'), 10);
  const right = Number.parseInt(attrVal('RIGHT'), 10);
  const bottom = Number.parseInt(attrVal('BOTTOM'), 10);
  const imageRect =
    Number.isFinite(left) && Number.isFinite(top) && Number.isFinite(right) && Number.isFinite(bottom)
      ? { left, top, right, bottom }
      : null;

  return {
    productType: attrVal('ProductType') || 'DP50',
    sysSoftVer: Number.parseInt(attrVal('SysSoftVer'), 10) || 504,
    sysSoftBuild: attrVal('SysSoftBuild') || '5.4.1',
    captureDateDisplay,
    imageRect,
    measurementControllerCount: Number.parseInt(attrVal('Measurement_Controller_Size'), 10) || 0,
  };
}

function readBinRef(block: string, tagName: string): { offset: number; length: number } | null {
  const re = new RegExp(
    `<${tagName}[^>]*format="bin"[^>]*>.*?<offset[^>]*value="(\\d+)"[^>]*/>.*?<length[^>]*value="(\\d+)"[^>]*/>.*?</${tagName}>`,
    'i',
  );
  const m = re.exec(block);
  if (!m) return null;
  return {
    offset: Number.parseInt(m[1], 10),
    length: Number.parseInt(m[2], 10),
  };
}

/**
 * Decode Mindray DP-50 saved machine calipers from app.xml + app.dat binary offsets.
 * Coordinates (startX, startY, endX, endY) are in the native 1024x768 DP-50 screen space
 * anchored by appXml.imageRect (LEFT/TOP/RIGHT/BOTTOM) and DcmRegionPara.txt (VirX/VirY/PhyDelta).
 */
export function parseAppMeasurements(
  appXml: string,
  appDatBytes: Uint8Array | null,
): Dp50MachineMeasurement[] {
  if (!appXml || !appDatBytes || appDatBytes.length < 16) return [];

  const view = new DataView(appDatBytes.buffer, appDatBytes.byteOffset, appDatBytes.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const results: Dp50MachineMeasurement[] = [];

  const ctrlRe = /<Measurement_Single_Controller(\d+)>([\s\S]*?)<\/Measurement_Single_Controller\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = ctrlRe.exec(appXml)) !== null) {
    const idx = Number.parseInt(match[1], 10);
    const block = match[2];

    const chanMatch = /<Measurement_Controller_Channel[^>]*value="(\d+)"/i.exec(block);
    const channel = chanMatch ? Number.parseInt(chanMatch[1], 10) : idx + 1;

    const startRef = readBinRef(block, 'start');
    const endRef = readBinRef(block, 'end');
    if (!startRef || !endRef) continue;
    if (startRef.offset + 4 > appDatBytes.length || endRef.offset + 4 > appDatBytes.length) continue;

    const startX = view.getInt16(startRef.offset, true);
    const startY = view.getInt16(startRef.offset + 2, true);
    const endX = view.getInt16(endRef.offset, true);
    const endY = view.getInt16(endRef.offset + 2, true);

    const nameRef = readBinRef(block, 'name');
    let label = 'Dist';
    if (nameRef && nameRef.offset + nameRef.length <= appDatBytes.length) {
      const rawName = decoder
        .decode(appDatBytes.subarray(nameRef.offset, nameRef.offset + nameRef.length))
        .replace(/\0+$/g, '')
        .trim();
      if (rawName) label = rawName;
    }

    const unitMatch = /<unit[^>]*value="(\d+)"/i.exec(block);
    const unitCode = unitMatch ? Number.parseInt(unitMatch[1], 10) : 3002;

    const dataRef = readBinRef(block, 'data');
    let valueMm = 0;
    if (dataRef && dataRef.length >= 4 && dataRef.offset + 4 <= appDatBytes.length) {
      const f = view.getFloat32(dataRef.offset, true);
      if (Number.isFinite(f)) valueMm = f;
    }

    const displayValue =
      unitCode === 3002
        ? valueMm >= 10
          ? `${(valueMm / 10).toFixed(2)} cm`
          : `${valueMm.toFixed(1)} mm`
        : `${valueMm.toFixed(2)}`;

    results.push({
      channel,
      label,
      shape: 'line',
      startX,
      startY,
      endX,
      endY,
      valueMm,
      unitCode,
      displayValue,
    });
  }

  return results.sort((a, b) => a.channel - b.channel);
}

export function parseVirtualMachineBin(bytes: Uint8Array): Dp50FrameIndexEntry[] {
  const entries: Dp50FrameIndexEntry[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor(bytes.length / 16);
  for (let i = 0; i < count; i++) {
    const off = i * 16;
    const index = view.getUint32(off, true);
    const frameSizeBytes = view.getUint32(off + 4, true);
    const byteOffset = view.getUint32(off + 8, true);
    const flags = view.getUint32(off + 12, true);
    if (frameSizeBytes > 128 && frameSizeBytes < 10_000_000) {
      entries.push({ index, frameSizeBytes, byteOffset, flags });
    }
  }
  return entries;
}

export function parseBasicInfoPid(bytes: Uint8Array): {
  machineType: string;
  patients: Dp50PatientRecord[];
} {
  const db = new PureSqliteDatabase(bytes);
  const versionRows = db.readTable('FileDBVersion');
  const machineType =
    (typeof versionRows[0]?.MachineType === 'string' && versionRows[0].MachineType) || 'DP50Vet';

  const patientRows = db.readTable('PatientBasicInfo');
  const studyRows = db.readTable('PatientStudyInfo');
  const seriesRows = db.readTable('PatientSeriesInfo');

  const str = (r: SqliteRow, k: string) => (typeof r[k] === 'string' ? (r[k] as string).trim() : '');
  const num = (r: SqliteRow, k: string, fb = 0) =>
    typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : fb;

  const seriesByStudy = new Map<number, Dp50SeriesRecord[]>();
  for (const r of seriesRows) {
    const studyIdx = num(r, 'TAG_StudyIndex');
    const examModeRaw = str(r, 'TAG_ExamMode');
    const rec: Dp50SeriesRecord = {
      seriesIndex: num(r, 'TAG_SeriesIndex'),
      studyIndex: studyIdx,
      patientIndex: num(r, 'TAG_PatientIndex'),
      seriesPath: str(r, 'TAG_SeriesPath'),
      seriesId: str(r, 'TAG_SeriesID'),
      seriesDateDisplay: decodeMindrayTimestamp(r.TAG_SeriesDateTime).display,
      examModeRaw,
      examLabel: decodeMindrayGuidExamLabel(examModeRaw),
      imageCount: num(r, 'TAG_ImageNumber'),
      clipCount: num(r, 'TAG_ClipNumber'),
      isComplete: num(r, 'TAG_IsComplete') === 1,
      isVerified: num(r, 'TAG_IsVerified') === 1,
      examFiles: [],
    };
    const arr = seriesByStudy.get(studyIdx) ?? [];
    arr.push(rec);
    seriesByStudy.set(studyIdx, arr);
  }

  const studiesByPatient = new Map<number, Dp50StudyRecord[]>();
  for (const r of studyRows) {
    const pIdx = num(r, 'TAG_PatientIndex');
    const sIdx = num(r, 'TAG_StudyIndex');
    const ts = decodeMindrayTimestamp(r.TAG_StudyDateTime);
    const ageVal = num(r, 'TAG_PatientsAgeValue', -1);
    const ageDisplay = ageVal > 0 ? `${ageVal} ${decodeAgeUnit(r.TAG_PatientsAgeUnit)}` : null;

    const study: Dp50StudyRecord = {
      studyIndex: sIdx,
      patientIndex: pIdx,
      studyId: str(r, 'TAG_StudyID'),
      studyDateIso: ts.iso,
      studyDateDisplay: ts.display,
      ageDisplay,
      series: seriesByStudy.get(sIdx) ?? [],
    };
    const arr = studiesByPatient.get(pIdx) ?? [];
    arr.push(study);
    studiesByPatient.set(pIdx, arr);
  }

  const patients: Dp50PatientRecord[] = patientRows.map((r) => {
    const pIdx = num(r, 'TAG_PatientIndex');
    const lastName = str(r, 'TAG_PatientsLastName');
    const firstName = str(r, 'TAG_PatientsFirstName');
    const owner = str(r, 'TAG_AnimalHost') || firstName || 'Unassigned';
    const name = lastName || firstName || `Patient #${pIdx}`;
    const studies = studiesByPatient.get(pIdx) ?? [];
    const ageDisplay = studies.find((s) => s.ageDisplay)?.ageDisplay ?? null;

    return {
      patientIndex: pIdx,
      patientId: str(r, 'TAG_PatientID') || `DP50-${pIdx}`,
      patientPath: str(r, 'TAG_PatientPath').replace(/\\/g, '/'),
      name,
      owner,
      speciesCode: num(r, 'TAG_AnimalSpecies'),
      speciesLabel: decodeAnimalSpecies(r.TAG_AnimalSpecies),
      sexCode: num(r, 'TAG_PatientsSex'),
      sexLabel: decodePatientSex(r.TAG_PatientsSex),
      birthDate: decodeMindrayBirthDate(r.TAG_Birth),
      ageDisplay,
      studies,
    };
  });

  return { machineType, patients };
}

export function parsePrivatePid(bytes: Uint8Array): {
  examFiles: Dp50PrivateExamFile[];
  measurements: Dp50MeasurementRecord[];
} {
  const db = new PureSqliteDatabase(bytes);
  const str = (r: SqliteRow, k: string) => (typeof r[k] === 'string' ? (r[k] as string).trim() : '');
  const num = (r: SqliteRow, k: string, fb = 0) =>
    typeof r[k] === 'number' && Number.isFinite(r[k]) ? (r[k] as number) : fb;

  const examFiles: Dp50PrivateExamFile[] = db.readTable('ExamFiles').map((r) => {
    const filename = str(r, 'TAG_ExamFiles');
    const assetId = filename.replace(/\.[^.]+$/, '');
    const imgTypeNum = num(r, 'TAG_ImgType', 1);
    const imgType: 'FRM' | 'CIN' | 'BMP' =
      imgTypeNum === 0 || /\.(BMP|PNG|JPG)$/i.test(filename)
        ? 'BMP'
        : imgTypeNum === 2 || /\.CIN$/i.test(filename)
          ? 'CIN'
          : 'FRM';
    return {
      examFileIndex: num(r, 'TAG_ExamFileIndex'),
      seriesIndex: num(r, 'TAG_SeriesIndex'),
      filename,
      assetId,
      imgType,
      savedDateDisplay: decodeMindrayTimestamp(r.TAG_ImgSavedDateTime).display,
      fileLengthBytes: num(r, 'TAG_ExamFileLength'),
      instanceNumber: num(r, 'TAG_InstanceNumber'),
      sopInstanceUid: str(r, 'TAG_SOPInstanceUID'),
      isKeyImage: num(r, 'TAG_IsKeyImg') === 1,
    };
  });

  const measurements: Dp50MeasurementRecord[] = db
    .readTable('HistMeasTable')
    .filter((r) => {
      const cat = num(r, 'Category', 0);
      const unit = num(r, 'Unit', 0);
      const dataType = num(r, 'DataType', 0);
      const val = str(r, 'Value');
      // Exclude Mindray's 225 built-in OB template rows (Category=11 / Unit=13000 / DataType=12)
      return val !== '' && cat !== 11 && unit !== 13000 && dataType !== 12;
    })
    .map((r) => {
      const dataId = num(r, 'DataId');
      const unitCode = num(r, 'Unit');
      const rawVal = str(r, 'Value');
      const numericValue = Number.parseFloat(rawVal);
      const validNum = Number.isFinite(numericValue) ? numericValue : null;
      const resultNo = num(r, 'ResultNo', 0);
      const baseLabel = dataId === 100069 ? 'Dist' : `Meas #${dataId}`;
      const label = resultNo === -1 ? `${baseLabel} (Avg)` : `${baseLabel} #${resultNo + 1}`;
      const unitLabel = unitCode === 3002 ? 'mm' : `u${unitCode}`;
      const displayValue =
        validNum !== null && unitCode === 3002
          ? validNum >= 10
            ? `${(validNum / 10).toFixed(2)} cm`
            : `${validNum.toFixed(2)} mm`
          : rawVal;

      return {
        seriesIndex: num(r, 'TAG_SeriesIndex'),
        category: num(r, 'Category'),
        qualifier: str(r, 'Qualifier'),
        label,
        dataId,
        value: rawVal,
        numericValue: validNum,
        unitCode,
        unitLabel,
        displayValue,
        valid: num(r, 'Valid'),
      };
    });

  return { examFiles, measurements };
}
