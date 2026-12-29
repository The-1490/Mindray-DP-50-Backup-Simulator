import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  createDefaultDspControls,
  scanConvertDp50Frame,
  type Dp50TintMode,
} from '../lib/dp50DscEngine';
import { encodeRgbaToPng, uint8ToBase64 } from '../lib/pngEncoder';
import {
  defaultDp50Store,
  type Dp50ServerStore,
  type PatientBackupInputFile,
} from '../server/dp50Store';

export interface Dp50McpToolCatalogItem {
  name: string;
  description: string;
  inputSchema: Record<string, string>;
}

export const DP50_MCP_TOOL_CATALOG: Dp50McpToolCatalogItem[] = [
  {
    name: 'get_patient_backup',
    description:
      'Retrieve a specific patient backup bundle (structured metadata, measurements, and raw Mindray DP-50 / DICOM files in base64 — equivalent to the files uploaded on the website).',
    inputSchema: {
      patientId: 'string (optional — match by Patient ID)',
      patientName: 'string (optional — match by Patient Name, e.g. "Duoi dai" or "MIU SUA")',
      patientIndex: 'number (optional — match by iStation patientIndex)',
      includeFileContent: 'boolean (default true — return base64 file payloads)',
      includeRawBeam: 'boolean (default false — include large BC_CinePartition0.bin files)',
      maxBytesPerFile: 'number (default 2500000 bytes)',
    },
  },
  {
    name: 'send_patient_backup',
    description:
      'Upload / send a patient backup bundle (Mindray DP-50 backup files and/or .DCM files) directly to the server store — equivalent to uploading a backup folder or .DCM files on the website.',
    inputSchema: {
      bundleLabel: 'string (optional label for this patient backup upload)',
      files: 'Array<{ relativePath: string, contentBase64?: string, contentText?: string }>',
    },
  },
  {
    name: 'list_dp50_patients',
    description:
      'List all Mindray DP-50 and DICOM patients, studies, series, and exam assets currently loaded in the workstation store.',
    inputSchema: {},
  },
  {
    name: 'inspect_dp50_exam',
    description:
      'Inspect front-end probe parameters (VirtualMachine.txt), firmware info (app.xml), saved calipers (app.dat), or DICOM Part 10 tags (0018,6011) for a specific exam asset.',
    inputSchema: { assetId: 'string (optional, defaults to first asset)' },
  },
  {
    name: 'get_dp50_dsp_parameters',
    description:
      'Return BackEndSystem.txt DSP settings (Gain, 8-band TGC, Gray Map, iClear, iBeam) and DcmRegionPara.txt / DICOM 0018,6011 physical mm/px calibration.',
    inputSchema: { assetId: 'string (optional)' },
  },
  {
    name: 'render_dp50_ultrasound_frame',
    description:
      'Render a Mindray DP-50 raw beamformer frame (via Linear/Convex DSC to PNG) OR decode a Mindray DICOM (.DCM) frame (JPEG or PNG) and return the ultrasound image plus projection telemetry.',
    inputSchema: {
      assetId: 'string (optional)',
      frameIndex: 'number (default 0)',
      gain: 'number 0..100 (optional)',
      dynamicRange: 'number 30..140 (optional)',
      iClear: 'number 0..4 (optional)',
      grayMap: 'number 1..8 (optional)',
      tint: 'off|sepia|cyan|cobalt|amber|thermal (optional)',
    },
  },
  {
    name: 'audit_dp50_backup',
    description:
      'Audit Mindray DP-50 & DICOM backup integrity across BASICINFO.PID, PRIVATE.PID, VirtualMachine.bin, BC_CinePartition0.bin, .DCM files, and connector uploads.',
    inputSchema: {},
  },
];

export function createDp50McpServer(store: Dp50ServerStore = defaultDp50Store): McpServer {
  const server = new McpServer({
    name: 'mindray-dp50-backup-simulator',
    version: '3.0.0',
  });

  // 1. Primary Gemini Connector Tool: Return a specific patient's backup data
  server.registerTool(
    'get_patient_backup',
    {
      title: 'Get Patient Backup Bundle (DP-50 / DICOM)',
      description: DP50_MCP_TOOL_CATALOG[0].description,
      inputSchema: {
        patientId: z.string().optional().describe('Patient ID (e.g. 20261220-111341-27F1)'),
        patientName: z.string().optional().describe('Patient Name (e.g. Duoi dai, Milo, MIU SUA)'),
        patientIndex: z.number().int().positive().optional().describe('iStation Patient Index'),
        includeFileContent: z
          .boolean()
          .optional()
          .default(true)
          .describe('Include base64 file contents equivalent to website upload'),
        includeRawBeam: z
          .boolean()
          .optional()
          .default(false)
          .describe('Include BC_CinePartition0.bin raw beamformer files'),
        maxBytesPerFile: z
          .number()
          .int()
          .min(1024)
          .max(25_000_000)
          .optional()
          .default(2_500_000)
          .describe('Maximum per-file payload size in bytes'),
      },
    },
    async ({
      patientId,
      patientName,
      patientIndex,
      includeFileContent,
      includeRawBeam,
      maxBytesPerFile,
    }) => {
      if (!patientId && !patientName && patientIndex === undefined) {
        const archive = await store.getArchive();
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  error: 'Specify at least one of patientId, patientName, or patientIndex.',
                  availablePatients: archive.patients.map((p) => ({
                    patientIndex: p.patientIndex,
                    patientId: p.patientId,
                    name: p.name,
                  })),
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      const exported = await store.exportPatientBackup(
        { patientId, patientName, patientIndex },
        { includeFileContent, includeRawBeam, maxBytesPerFile },
      );

      if (!exported) {
        const archive = await store.getArchive();
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  error: 'No matching patient found in backup store.',
                  availablePatients: archive.patients.map((p) => ({
                    patientIndex: p.patientIndex,
                    patientId: p.patientId,
                    name: p.name,
                  })),
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      return {
        content: [{ type: 'text', text: JSON.stringify(exported, null, 2) }],
      };
    },
  );

  // 2. Primary Gemini Connector Tool: Send / upload a patient's backup files (DP-50 + DICOM)
  server.registerTool(
    'send_patient_backup',
    {
      title: 'Send / Upload Patient Backup Bundle',
      description: DP50_MCP_TOOL_CATALOG[1].description,
      inputSchema: {
        bundleLabel: z.string().max(80).optional().describe('Optional patient or upload batch label'),
        files: z
          .array(
            z.object({
              relativePath: z
                .string()
                .min(1)
                .max(240)
                .describe('Relative file path inside patient backup (e.g. DICOM/scan1.DCM or patient/VirtualMachine.txt)'),
              contentBase64: z
                .string()
                .optional()
                .describe('Base64-encoded binary file payload (required for .DCM, .PID, .bin, .bmp, .dat)'),
              contentText: z
                .string()
                .optional()
                .describe('UTF-8 text file payload (for VirtualMachine.txt, BackEndSystem.txt, app.xml)'),
            }),
          )
          .min(1)
          .max(200)
          .describe('Array of patient backup files equivalent to website folder / .DCM upload'),
      },
    },
    async ({ bundleLabel, files }) => {
      try {
        const inputFiles: PatientBackupInputFile[] = files.map((f) => {
          let bytes: Uint8Array;
          if (typeof f.contentBase64 === 'string' && f.contentBase64.length > 0) {
            bytes = new Uint8Array(Buffer.from(f.contentBase64, 'base64'));
          } else if (typeof f.contentText === 'string' && f.contentText.length > 0) {
            bytes = new TextEncoder().encode(f.contentText);
          } else {
            throw new Error(
              `File "${f.relativePath}" must include either non-empty contentBase64 or contentText.`,
            );
          }
          return { relativePath: f.relativePath, bytes };
        });

        const result = await store.ingestPatientBackup(inputFiles, bundleLabel);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: err instanceof Error ? err.message : 'Failed to ingest patient backup bundle',
            },
          ],
        };
      }
    },
  );

  // 3. List all patients (DP-50 + DICOM + connector uploads)
  server.registerTool(
    'list_dp50_patients',
    {
      title: 'List Mindray DP-50 & DICOM Patients',
      description: DP50_MCP_TOOL_CATALOG[2].description,
      inputSchema: {},
    },
    async () => {
      const archive = await store.getArchive();
      const payload = {
        machineType: archive.machineType,
        sourceLabel: archive.sourceLabel,
        patientCount: archive.patients.length,
        assetCount: archive.assets.length,
        patients: archive.patients.map((p) => ({
          patientIndex: p.patientIndex,
          patientId: p.patientId,
          name: p.name,
          owner: p.owner,
          species: p.speciesLabel,
          sex: p.sexLabel,
          age: p.ageDisplay,
          birthDate: p.birthDate,
          studies: p.studies.map((s) => ({
            studyId: s.studyId,
            studyDate: s.studyDateDisplay,
            seriesCount: s.series.length,
            examFileCount: s.series.reduce((acc, sr) => acc + sr.examFiles.length, 0),
          })),
        })),
        assets: archive.assets.map((a) => ({
          assetId: a.assetId,
          patientIndex: a.patientIndex,
          assetType: a.assetType,
          probe: a.vm?.probeName ?? a.dicom?.modelName ?? null,
          probeType: a.vm?.probeType ?? (a.dicom ? 'dicom' : null),
          examMode: a.backend?.examModeCaption ?? a.dicom?.modality ?? null,
          frameCount: a.frameCount,
          declaredFrameCount: a.declaredFrameCount,
          hasRawBeamData: a.hasRawBeamData,
          machineMeasurementCount: a.machineMeasurements.length,
        })),
      };

      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    },
  );

  // 4. Inspect exam asset (DP-50 or DICOM)
  server.registerTool(
    'inspect_dp50_exam',
    {
      title: 'Inspect DP-50 / DICOM Exam Asset',
      description: DP50_MCP_TOOL_CATALOG[3].description,
      inputSchema: {
        assetId: z.string().optional().describe('Asset ID (e.g. 202612191620270006ABD or 202612201150170026ABD)'),
      },
    },
    async ({ assetId }) => {
      const archive = await store.getArchive();
      const asset =
        (assetId ? archive.assets.find((a) => a.assetId === assetId) : archive.assets[0]) ?? null;
      if (!asset) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Exam asset not found: ${assetId ?? '(empty)'}` }],
        };
      }
      const patient =
        archive.patients.find((p) => p.patientIndex === asset.patientIndex) ?? null;

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                assetId: asset.assetId,
                assetType: asset.assetType,
                captureDateDisplay: asset.captureDateDisplay,
                patient: patient
                  ? {
                      patientIndex: patient.patientIndex,
                      patientId: patient.patientId,
                      name: patient.name,
                      species: patient.speciesLabel,
                      sex: patient.sexLabel,
                      age: patient.ageDisplay,
                    }
                  : null,
                virtualMachine: asset.vm,
                appXml: asset.appXml,
                dicom: asset.dicom
                  ? (() => {
                      const { frameRanges: _ignored, ...rest } = asset.dicom;
                      return rest;
                    })()
                  : null,
                machineMeasurements: asset.machineMeasurements,
                frameCount: asset.frameCount,
                declaredFrameCount: asset.declaredFrameCount,
                hasRawBeamData: asset.hasRawBeamData,
                rawBeamSizeBytes: asset.rawBeamSizeBytes,
                frameTablePreview: asset.frameTable.slice(0, 8),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // 5. Get DSP & physical calibration parameters
  server.registerTool(
    'get_dp50_dsp_parameters',
    {
      title: 'Get DP-50 DSP & Calibration Parameters',
      description: DP50_MCP_TOOL_CATALOG[4].description,
      inputSchema: {
        assetId: z.string().optional().describe('DP-50 or DICOM Asset ID'),
      },
    },
    async ({ assetId }) => {
      const archive = await store.getArchive();
      const asset =
        (assetId ? archive.assets.find((a) => a.assetId === assetId) : archive.assets[0]) ?? null;
      if (!asset) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Asset not found: ${assetId ?? '(empty)'}` }],
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                assetId: asset.assetId,
                assetType: asset.assetType,
                backendDsp: asset.backend,
                dcmCalibration: asset.dcmRegion,
                dicomUsRegion: asset.dicom?.usRegion ?? null,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // 6. Render ultrasound frame (supports BOTH Mindray raw beamformer AND DICOM .DCM frames!)
  server.registerTool(
    'render_dp50_ultrasound_frame',
    {
      title: 'Render DP-50 or DICOM Ultrasound Frame',
      description: DP50_MCP_TOOL_CATALOG[5].description,
      inputSchema: {
        assetId: z.string().optional().describe('DP-50 or DICOM Asset ID'),
        frameIndex: z.number().int().min(0).default(0),
        gain: z.number().min(0).max(100).optional(),
        dynamicRange: z.number().min(30).max(140).optional(),
        iClear: z.number().int().min(0).max(4).optional(),
        grayMap: z.number().int().min(1).max(8).optional(),
        tint: z.enum(['off', 'sepia', 'cyan', 'cobalt', 'amber', 'thermal']).optional(),
      },
    },
    async ({ assetId, frameIndex, gain, dynamicRange, iClear, grayMap, tint }) => {
      const archive = await store.getArchive();
      const asset =
        (assetId
          ? archive.assets.find((a) => a.assetId === assetId)
          : archive.assets.find((a) => a.hasRawBeamData || a.assetType === 'DCM')) ?? null;

      if (!asset) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Asset not found: ${assetId ?? '(default)'}` }],
        };
      }

      // Path A: Native DICOM (.DCM) frame (JPEG Baseline or Uncompressed RGB/Mono)
      if (asset.assetType === 'DCM' && asset.loadDicomFrame && asset.dicom) {
        const decoded = await asset.loadDicomFrame(frameIndex);
        if (!decoded) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Unable to decode DICOM frame ${frameIndex} from ${asset.assetId}.` }],
          };
        }
        if (decoded.kind === 'jpeg') {
          return {
            content: [
              {
                type: 'image',
                data: uint8ToBase64(decoded.bytes),
                mimeType: 'image/jpeg',
              },
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    assetId: asset.assetId,
                    assetType: 'DCM',
                    frameIndex,
                    totalFrames: asset.frameCount,
                    dimensions: `${decoded.width}x${decoded.height}`,
                    transferSyntax: asset.dicom.transferSyntaxLabel,
                    usRegion: asset.dicom.usRegion,
                    imageSizeBytes: decoded.bytes.byteLength,
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        }

        const pngBytes = encodeRgbaToPng(decoded.rgba, decoded.width, decoded.height);
        return {
          content: [
            {
              type: 'image',
              data: uint8ToBase64(pngBytes),
              mimeType: 'image/png',
            },
            {
              type: 'text',
              text: JSON.stringify(
                {
                  assetId: asset.assetId,
                  assetType: 'DCM',
                  frameIndex,
                  totalFrames: asset.frameCount,
                  dimensions: `${decoded.width}x${decoded.height}`,
                  transferSyntax: asset.dicom.transferSyntaxLabel,
                  usRegion: asset.dicom.usRegion,
                  imageSizeBytes: pngBytes.byteLength,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      // Path B: Mindray DP-50 raw beamformer Digital Scan Conversion (DSC)
      if (!asset.hasRawBeamData || !asset.loadRawFrameBytes) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `No raw BC_CinePartition0.bin or DICOM pixel data available for asset ${asset.assetId}.`,
            },
          ],
        };
      }

      const raw = await asset.loadRawFrameBytes(frameIndex);
      if (!raw) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Unable to read frame ${frameIndex} from ${asset.assetId}.` }],
        };
      }

      const controls = createDefaultDspControls(asset.vm, asset.backend);
      if (gain !== undefined) controls.gain = gain;
      if (dynamicRange !== undefined) controls.dynamicRange = dynamicRange;
      if (iClear !== undefined) controls.iClear = iClear;
      if (grayMap !== undefined) controls.grayMap = grayMap;
      if (tint !== undefined) controls.tint = tint as Dp50TintMode;

      const { rgba, meta } = scanConvertDp50Frame(raw, asset.vm, controls, 480, 360);
      const pngBytes = encodeRgbaToPng(rgba, 480, 360);
      const pngBase64 = uint8ToBase64(pngBytes);

      return {
        content: [
          {
            type: 'image',
            data: pngBase64,
            mimeType: 'image/png',
          },
          {
            type: 'text',
            text: JSON.stringify(
              {
                assetId: asset.assetId,
                frameIndex,
                probeName: asset.vm?.probeName ?? 'DP-50',
                projection: meta,
                appliedControls: controls,
                pngSizeBytes: pngBytes.length,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // 7. Backup integrity audit
  server.registerTool(
    'audit_dp50_backup',
    {
      title: 'Audit Mindray DP-50 & DICOM Backup Integrity',
      description: DP50_MCP_TOOL_CATALOG[6].description,
      inputSchema: {},
    },
    async () => {
      const archive = await store.getArchive();
      const rawBeamAssets = archive.assets.filter((a) => a.hasRawBeamData);
      const dicomAssets = archive.assets.filter((a) => a.assetType === 'DCM');
      const linearCount = archive.assets.filter((a) => a.vm?.probeType === 'linear').length;
      const convexCount = archive.assets.filter((a) => a.vm?.probeType === 'convex').length;
      const totalExamFilesIndexed = archive.patients.reduce(
        (acc, p) =>
          acc +
          p.studies.reduce(
            (sAcc, s) => sAcc + s.series.reduce((srAcc, sr) => srAcc + sr.examFiles.length, 0),
            0,
          ),
        0,
      );

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                machineType: archive.machineType,
                sourceLabel: archive.sourceLabel,
                totalFiles: archive.totalFiles,
                totalBytes: archive.totalBytes,
                connectorUploadedFiles: store.getUploadedFileCount(),
                patientsLoaded: archive.patients.length,
                examFilesIndexed: totalExamFilesIndexed,
                assetBundlesLoaded: archive.assets.length,
                rawBeamformerBundles: rawBeamAssets.length,
                dicomAssetsLoaded: dicomAssets.length,
                playableCineloops:
                  rawBeamAssets.filter((a) => a.assetType === 'CIN' && a.frameCount > 1).length +
                  dicomAssets.filter((a) => a.frameCount > 1).length,
                measuredAssetsWithAppDat: archive.assets.filter((a) => a.machineMeasurements.length > 0).length,
                probeDistribution: { linear: linearCount, convex: convexCount, dicom: dicomAssets.length },
                totalDecodableFrames:
                  rawBeamAssets.reduce((acc, a) => acc + a.frameCount, 0) +
                  dicomAssets.reduce((acc, a) => acc + a.frameCount, 0),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  return server;
}
