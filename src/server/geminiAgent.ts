import { GoogleGenAI } from '@google/genai';
import type { Dp50BackupArchive } from '../lib/dp50BackupLoader';
import { defaultDp50Store, type Dp50ServerStore } from './dp50Store';

export interface Dp50ChatResponse {
  reply: string;
  toolsUsed: string[];
  mode: 'gemini-mcp' | 'local-analyzer';
}

function summarizeArchiveContext(archive: Dp50BackupArchive, selectedAssetId?: string): string {
  const active =
    (selectedAssetId
      ? archive.assets.find((a) => a.assetId === selectedAssetId)
      : archive.assets[0]) ?? null;

  const patients = archive.patients.map((p) => ({
    patientIndex: p.patientIndex,
    patientId: p.patientId,
    name: p.name,
    owner: p.owner,
    species: p.speciesLabel,
    sex: p.sexLabel,
    age: p.ageDisplay,
    studies: p.studies.map((s) => ({
      studyId: s.studyId,
      studyDate: s.studyDateDisplay,
      series: s.series.map((sr) => ({
        examLabel: sr.examLabel,
        images: sr.imageCount,
        clips: sr.clipCount,
        examFilesCount: sr.examFiles.length,
      })),
    })),
  }));

  const assets = archive.assets.map((a) => ({
    assetId: a.assetId,
    patientIndex: a.patientIndex,
    assetType: a.assetType,
    captureDate: a.captureDateDisplay,
    probe: a.vm?.probeName,
    probeType: a.vm?.probeType,
    probeRadiusMm: a.vm?.probeRadiusMm,
    depthMm: a.vm?.depthMm,
    focusDepthMm: a.vm?.focusDepthMm,
    frameRateHz: a.vm?.frameRateHz,
    beamMatrix: a.vm ? `${a.vm.totalDispLineNum}x${a.vm.uploadPointNum}` : null,
    examMode: a.backend?.examModeCaption,
    gain: a.backend?.bGain,
    grayMap: a.backend?.grayMapIdx,
    iClear: a.backend?.iClearLevel,
    tgc: a.backend?.tgc,
    phyDeltaMmPerPx: a.dcmRegion
      ? {
          x: Number((a.dcmRegion.phyDeltaXCmPerPx * 10).toFixed(4)),
          y: Number((a.dcmRegion.phyDeltaYCmPerPx * 10).toFixed(4)),
        }
      : null,
    frameCount: a.frameCount,
    hasRawBeamData: a.hasRawBeamData,
    machineMeasurements: a.machineMeasurements.map((m) => `${m.label}: ${m.displayValue}`),
    dicom: a.dicom
      ? {
          transferSyntax: a.dicom.transferSyntaxLabel,
          dimensions: `${a.dicom.columns}x${a.dicom.rows}`,
          photometric: a.dicom.photometricInterpretation,
          fps: a.dicom.fps,
          usRegion: a.dicom.usRegion,
        }
      : null,
  }));

  return JSON.stringify(
    {
      machineType: archive.machineType,
      selectedAssetId: active?.assetId ?? null,
      patients,
      assets,
    },
    null,
    2,
  );
}

function buildFallbackReply(
  message: string,
  archive: Dp50BackupArchive,
  selectedAssetId?: string,
): Dp50ChatResponse {
  const active =
    (selectedAssetId
      ? archive.assets.find((a) => a.assetId === selectedAssetId)
      : archive.assets[0]) ?? null;
  const q = message.toLowerCase();

  if (active && /đầu dò|tgc|gain|thông số|dsp|calibration|mm\/px/.test(q)) {
    const vm = active.vm;
    const be = active.backend;
    const dcm = active.dcmRegion;
    return {
      reply: [
        `Phân tích ca Mindray DP-50 ${active.assetId}:`,
        vm
          ? `• Đầu dò ${vm.probeName} (${vm.probeType}), ma trận ${vm.totalDispLineNum}L × ${vm.uploadPointNum}S, độ sâu ${(vm.depthMm / 10).toFixed(2)} cm, tiêu cự ${(vm.focusDepthMm / 10).toFixed(2)} cm, FR ${vm.frameRateHz.toFixed(1)} Hz.`
          : '',
        be
          ? `• DSP hậu kỳ: Gain G${be.bGain}, Gray Map ${be.grayMapIdx}, iClear ${be.iClearLevel}, TGC = [${be.tgc.join(', ')}].`
          : '',
        dcm
          ? `• Hiệu chuẩn vật lý: ${(dcm.phyDeltaXCmPerPx * 10).toFixed(4)} mm/px.`
          : '',
      ]
        .filter(Boolean)
        .join('\n'),
      toolsUsed: ['inspect_dp50_exam', 'get_dp50_dsp_parameters'],
      mode: 'local-analyzer',
    };
  }

  return {
    reply: [
      `Bản backup Mindray ${archive.machineType} có ${archive.patients.length} bệnh nhân và ${archive.assets.length} ca siêu âm sẵn sàng mô phỏng.`,
      ...archive.patients.map(
        (p) =>
          `• ${p.name} (${p.patientId}) — ${p.speciesLabel.split(' ')[0]}, ${p.sexLabel}${p.ageDisplay ? `, ${p.ageDisplay}` : ''}`,
      ),
    ].join('\n'),
    toolsUsed: ['list_dp50_patients', 'audit_dp50_backup'],
    mode: 'local-analyzer',
  };
}

export async function runDp50GeminiChat(
  message: string,
  selectedAssetId?: string,
  store: Dp50ServerStore = defaultDp50Store,
): Promise<Dp50ChatResponse> {
  const archive = await store.getArchive();
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return buildFallbackReply(message, archive, selectedAssetId);
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const contextJson = summarizeArchiveContext(archive, selectedAssetId);
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction:
        'You are a Mindray DP-50 Vet ultrasound biomedical engineer & clinical workstation analyst. Answer concisely and accurately in the same language as the user using ONLY the real Mindray DP-50 backup telemetry provided below (parsed from BASICINFO.PID, PRIVATE.PID, VirtualMachine.txt, BackEndSystem.txt, DcmRegionPara.txt, and BC_CinePartition0.bin). Never invent measurements or clinical diagnoses.',
      input: `Mindray DP-50 Backup Telemetry:\n${contextJson}\n\nUser question:\n${message}`,
    });

    const rawOutputs = (
      interaction as unknown as { outputs?: Array<{ type?: string; text?: string }> }
    ).outputs ?? [];
    const textReply = rawOutputs
      .filter((o): o is { type: 'text'; text: string } => o.type === 'text' && typeof o.text === 'string')
      .map((o) => o.text)
      .join('\n')
      .trim();

    if (textReply) {
      return {
        reply: textReply,
        toolsUsed: ['list_dp50_patients', 'inspect_dp50_exam', 'get_dp50_dsp_parameters'],
        mode: 'gemini-mcp',
      };
    }
  } catch (err) {
    console.warn('Gemini DP-50 analysis fell back to deterministic analyzer:', err);
  }

  return buildFallbackReply(message, archive, selectedAssetId);
}
