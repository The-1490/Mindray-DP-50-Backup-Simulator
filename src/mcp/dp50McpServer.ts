import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  createDefaultDspControls,
  scanConvertDp50Frame,
  type Dp50TintMode,
} from '../lib/dp50DscEngine';
import { encodeRgbaToPng, uint8ToBase64 } from '../lib/pngEncoder';
import { defaultDp50Store, type Dp50ServerStore } from '../server/dp50Store';

export interface Dp50McpToolCatalogItem {
  name: string;
  description: string;
  inputSchema: Record<string, string>;
}

export const DP50_MCP_TOOL_CATALOG: Dp50McpToolCatalogItem[] = [
  {
    name: 'list_dp50_patients',
    description:
      'List all Mindray DP-50 patients, studies, series, and exam assets parsed from BASICINFO.PID and PRIVATE.PID.',
    inputSchema: {},
  },
  {
    name: 'inspect_dp50_exam',
    description:
      'Inspect front-end probe parameters (VirtualMachine.txt), firmware info (app.xml), and frame index table (VirtualMachine.bin) for a specific DP-50 exam asset.',
    inputSchema: { assetId: 'string (optional, defaults to first raw beamformer asset)' },
  },
  {
    name: 'get_dp50_dsp_parameters',
    description:
      'Return BackEndSystem.txt DSP settings (Gain, 8-band TGC, Gray Map, iClear, iBeam) and DcmRegionPara.txt physical mm/px calibration.',
    inputSchema: { assetId: 'string (optional)' },
  },
  {
    name: 'render_dp50_ultrasound_frame',
    description:
      'Run real Mindray DP-50 Linear/Convex Digital Scan Conversion (DSC) on raw BC_CinePartition0.bin beam data and return a PNG ultrasound image plus projection telemetry.',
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
      'Audit Mindray DP-50 backup integrity across BASICINFO.PID, PRIVATE.PID, VirtualMachine.bin, and BC_CinePartition0.bin partitions.',
    inputSchema: {},
  },
];

export function createDp50McpServer(store: Dp50ServerStore = defaultDp50Store): McpServer {
  const server = new McpServer({
    name: 'mindray-dp50-backup-simulator',
    version: '2.0.0',
  });

  server.registerTool(
    'list_dp50_patients',
    {
      title: 'List Mindray DP-50 Patients & Studies',
      description: DP50_MCP_TOOL_CATALOG[0].description,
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
          probe: a.vm?.probeName ?? null,
          probeType: a.vm?.probeType ?? null,
          examMode: a.backend?.examModeCaption ?? null,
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

  server.registerTool(
    'inspect_dp50_exam',
    {
      title: 'Inspect DP-50 Exam Asset',
      description: DP50_MCP_TOOL_CATALOG[1].description,
      inputSchema: {
        assetId: z.string().optional().describe('DP-50 Asset ID (e.g. 202612191620270006ABD)'),
      },
    },
    async ({ assetId }) => {
      const archive = await store.getArchive();
      const asset =
        (assetId ? archive.assets.find((a) => a.assetId === assetId) : archive.assets[0]) ?? null;
      if (!asset) {
        return {
          isError: true,
          content: [{ type: 'text', text: `DP-50 asset not found: ${assetId ?? '(empty)'}` }],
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
                      patientId: patient.patientId,
                      name: patient.name,
                      species: patient.speciesLabel,
                      sex: patient.sexLabel,
                      age: patient.ageDisplay,
                    }
                  : null,
                virtualMachine: asset.vm,
                appXml: asset.appXml,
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

  server.registerTool(
    'get_dp50_dsp_parameters',
    {
      title: 'Get DP-50 DSP & Calibration Parameters',
      description: DP50_MCP_TOOL_CATALOG[2].description,
      inputSchema: {
        assetId: z.string().optional().describe('DP-50 Asset ID'),
      },
    },
    async ({ assetId }) => {
      const archive = await store.getArchive();
      const asset =
        (assetId ? archive.assets.find((a) => a.assetId === assetId) : archive.assets[0]) ?? null;
      if (!asset) {
        return {
          isError: true,
          content: [{ type: 'text', text: `DP-50 asset not found: ${assetId ?? '(empty)'}` }],
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                assetId: asset.assetId,
                backendDsp: asset.backend,
                dcmCalibration: asset.dcmRegion,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    'render_dp50_ultrasound_frame',
    {
      title: 'Render Scan-Converted DP-50 Ultrasound Frame',
      description: DP50_MCP_TOOL_CATALOG[3].description,
      inputSchema: {
        assetId: z.string().optional().describe('DP-50 Asset ID with BC_CinePartition0.bin'),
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
          : archive.assets.find((a) => a.hasRawBeamData)) ?? null;

      if (!asset || !asset.hasRawBeamData || !asset.loadRawFrameBytes) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: `No raw BC_CinePartition0.bin beam data available for asset ${assetId ?? '(default)'}.`,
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

  server.registerTool(
    'audit_dp50_backup',
    {
      title: 'Audit Mindray DP-50 Backup Integrity',
      description: DP50_MCP_TOOL_CATALOG[4].description,
      inputSchema: {},
    },
    async () => {
      const archive = await store.getArchive();
      const rawBeamAssets = archive.assets.filter((a) => a.hasRawBeamData);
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
                patientsInBasicInfoPid: archive.patients.length,
                examFilesInPrivatePids: totalExamFilesIndexed,
                assetBundlesLoaded: archive.assets.length,
                rawBeamformerBundles: rawBeamAssets.length,
                playableCineloops: rawBeamAssets.filter((a) => a.assetType === 'CIN' && a.frameCount > 1).length,
                measuredAssetsWithAppDat: archive.assets.filter((a) => a.machineMeasurements.length > 0).length,
                probeDistribution: { linear: linearCount, convex: convexCount },
                totalDecodableFrames: rawBeamAssets.reduce((acc, a) => acc + a.frameCount, 0),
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
