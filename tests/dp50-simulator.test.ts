import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  decodeUncompressedDicomFrameToRgba,
  parseDicomBytes,
} from '../src/lib/dicomParser';
import {
  createDefaultDspControls,
  renderDp50MModeTrace,
  scanConvertDp50Frame,
} from '../src/lib/dp50DscEngine';
import {
  decodeMindrayBirthDate,
  decodeMindrayTimestamp,
  parseBasicInfoPid,
  parsePrivatePid,
} from '../src/lib/dp50Parsers';
import { encodeRgbaToPng } from '../src/lib/pngEncoder';
import { Dp50ServerStore, sanitizeBackupRelativePath } from '../src/server/dp50Store';

const SAMPLE_ROOT = path.resolve(process.cwd(), 'public/dp50-sample');

function parseMcpSseOrJson(bodyText: string) {
  const dataLine = bodyText
    .split('\n')
    .find((l) => l.startsWith('data: '))
    ?.slice(6);
  return JSON.parse(dataLine ?? bodyText);
}

test('PureSqliteDatabase decodes real Mindray DP-50 BASICINFO.PID and all 4 PRIVATE.PID files', async () => {
  const basicBytes = new Uint8Array(await fs.readFile(path.join(SAMPLE_ROOT, 'BASICINFO.PID')));
  const parsed = parseBasicInfoPid(basicBytes);

  assert.equal(parsed.machineType, 'DP50Vet');
  assert.equal(parsed.patients.length, 4, 'Expected all 4 patients from BASICINFO.PID');

  const names = parsed.patients.map((p) => p.name);
  assert.ok(names.includes('Duoi dai'), 'Expected patient Duoi dai');
  assert.ok(names.includes('veo'), 'Expected patient veo');
  assert.ok(names.includes('Milo'), 'Expected patient Milo');
  assert.ok(names.includes('GO'), 'Expected patient GO');

  const miloPriv = parsePrivatePid(
    new Uint8Array(
      await fs.readFile(
        path.join(SAMPLE_ROOT, '20261219/20261219-162047-0002-27F1/PRIVATE.PID'),
      ),
    ),
  );
  assert.equal(miloPriv.examFiles.length, 44, 'Expected all 44 ExamFiles for Milo');
  assert.ok(miloPriv.examFiles.some((f) => f.seriesIndex === 3));
  assert.ok(miloPriv.examFiles.some((f) => f.seriesIndex === 4));
  assert.ok(miloPriv.examFiles.some((f) => f.imgType === 'BMP'));

  const veoPriv = parsePrivatePid(
    new Uint8Array(
      await fs.readFile(
        path.join(SAMPLE_ROOT, '20261219/20261219-162007-0001-27F1/PRIVATE.PID'),
      ),
    ),
  );
  assert.equal(veoPriv.measurements.length, 4);
  assert.match(veoPriv.measurements[0].displayValue, /cm$/);
});

test('Mindray timestamp and bit-packed birth date decoders produce valid dates', () => {
  const decoded = decodeMindrayTimestamp(2440588 * 86400000 + Date.UTC(2026, 11, 19, 9, 30, 30));
  assert.equal(decoded.display, '2026-12-19 09:30:30');

  const birth = decodeMindrayBirthDate((2024 << 16) | (6 << 8) | 15);
  assert.equal(birth, '2024-06-15');
});

test('Pure-TS DICOM parser decodes real Mindray uncompressed RGB still .DCM and multi-frame JPEG cine .DCM', async () => {
  // 1. Uncompressed 800x600 RGB still DICOM
  const stillPath = path.join(SAMPLE_ROOT, 'DICOM/202612201150170026ABD.DCM');
  const stillBytes = new Uint8Array(await fs.readFile(stillPath));
  const stillMeta = await parseDicomBytes(stillBytes);

  assert.equal(stillMeta.transferSyntaxUid, '1.2.840.10008.1.2.1');
  assert.equal(stillMeta.isEncapsulated, false);
  assert.equal(stillMeta.patientName, 'MIU SUA, XUAN NHI');
  assert.equal(stillMeta.patientId, '20261220-111341-27F1');
  assert.equal(stillMeta.columns, 800);
  assert.equal(stillMeta.rows, 600);
  assert.equal(stillMeta.photometricInterpretation, 'RGB');
  assert.equal(stillMeta.frameRanges.length, 1);
  assert.ok(stillMeta.usRegion, 'Expected (0018,6011) US Region Calibration');
  assert.ok(Math.abs(stillMeta.usRegion!.phyDeltaXCmPerPx - 0.0161141) < 0.0001);

  const f0Range = stillMeta.frameRanges[0];
  const rgba = decodeUncompressedDicomFrameToRgba(
    stillBytes.subarray(f0Range.offset, f0Range.offset + f0Range.length),
    stillMeta,
  );
  assert.equal(rgba.length, 800 * 600 * 4);
  const nonZeroPixels = rgba.reduce((acc, v, idx) => (idx % 4 !== 3 && v > 10 ? acc + 1 : acc), 0);
  assert.ok(nonZeroPixels > 10000, 'Expected visible ultrasound pixels in RGB DICOM frame');

  // 2. Encapsulated Multi-Frame JPEG Baseline cine DICOM (12 frames)
  const cinePath = path.join(SAMPLE_ROOT, 'DICOM/202612201144590019SMP.DCM');
  const cineBytes = new Uint8Array(await fs.readFile(cinePath));
  const cineMeta = await parseDicomBytes(cineBytes);

  assert.equal(cineMeta.transferSyntaxUid, '1.2.840.10008.1.2.4.50');
  assert.equal(cineMeta.isEncapsulated, true);
  assert.equal(cineMeta.isJpeg, true);
  assert.equal(cineMeta.columns, 800);
  assert.equal(cineMeta.rows, 600);
  assert.equal(cineMeta.frameRanges.length, 12);
  assert.equal(cineMeta.fps, 35);
  assert.ok(cineMeta.usRegion && Math.abs(cineMeta.usRegion.phyDeltaXCmPerPx - 0.009605) < 0.0001);

  const jpg0 = cineBytes.subarray(
    cineMeta.frameRanges[0].offset,
    cineMeta.frameRanges[0].offset + cineMeta.frameRanges[0].length,
  );
  const jpg6 = cineBytes.subarray(
    cineMeta.frameRanges[6].offset,
    cineMeta.frameRanges[6].offset + cineMeta.frameRanges[6].length,
  );
  assert.equal(jpg0[0], 0xff);
  assert.equal(jpg0[1], 0xd8, 'Expected valid JPEG SOI magic bytes on DICOM cine frame 0');
  assert.equal(jpg6[0], 0xff);
  assert.equal(jpg6[1], 0xd8, 'Expected valid JPEG SOI magic bytes on DICOM cine frame 6');
  assert.notDeepEqual(jpg0, jpg6, 'DICOM cine frames 0 and 6 must be distinct');
});

test('All 5 patients (4 DP-50 + 1 DICOM) load cleanly with 87 total captures, playable cines, and app.dat calipers', async () => {
  const store = new Dp50ServerStore(SAMPLE_ROOT);
  const archive = await store.getArchive(true);

  assert.equal(archive.machineType, 'DP50Vet');
  assert.equal(archive.patients.length, 5, 'Expected 4 DP-50 patients + 1 DICOM patient (MIU SUA, XUAN NHI)');
  assert.equal(archive.assets.length, 87, 'Expected 83 DP-50 assets + 4 real DICOM files = 87');

  const dcmAssets = archive.assets.filter((a) => a.assetType === 'DCM');
  assert.equal(dcmAssets.length, 4);
  assert.equal(dcmAssets.filter((a) => a.frameCount === 12).length, 2);

  // Verify Duoi dai cineloop & app.dat measurements
  const duoiDaiCin = archive.assets.find((a) => a.assetId === '202612191448220004SMP');
  assert.ok(duoiDaiCin && duoiDaiCin.frameCount === 12);
  const f0 = await duoiDaiCin!.loadRawFrameBytes!(0);
  const f6 = await duoiDaiCin!.loadRawFrameBytes!(6);
  assert.ok(f0 && f6 && f0.length === 153088);
  assert.notDeepEqual(f0, f6);

  const duoiDaiMeas = archive.assets.find((a) => a.assetId === '202612191609020004ABD');
  assert.ok(duoiDaiMeas && duoiDaiMeas.machineMeasurements.length === 4);
  assert.equal(duoiDaiMeas!.machineMeasurements[0].displayValue, '1.58 cm');
});

test('DSC Engine renders both Linear (75L38EA) and Convex (65C15EAV) raw beams to valid PNG', async () => {
  const store = new Dp50ServerStore(SAMPLE_ROOT);
  const archive = await store.getArchive();

  const linearAsset = archive.assets.find((a) => a.assetId === '202612191620270006ABD')!;
  const convexAsset = archive.assets.find((a) => a.assetId === '202612190930300018ABD')!;

  const linRaw = (await linearAsset.loadRawFrameBytes!(0))!;
  const linOut = scanConvertDp50Frame(
    linRaw,
    linearAsset.vm,
    createDefaultDspControls(linearAsset.vm, linearAsset.backend),
    320,
    240,
  );
  assert.equal(linOut.meta.numLines, 160);

  const convRaw = (await convexAsset.loadRawFrameBytes!(0))!;
  const convControls = createDefaultDspControls(convexAsset.vm, convexAsset.backend);
  const convOut = scanConvertDp50Frame(convRaw, convexAsset.vm, convControls, 320, 240);
  assert.equal(convOut.meta.probeType, 'convex');

  const mTrace = renderDp50MModeTrace([convRaw], convexAsset.vm, convControls, 0.5, 320, 120);
  assert.equal(mTrace.length, 320 * 120 * 4);

  const png = encodeRgbaToPng(convOut.rgba, 320, 240);
  assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
});

test('Path sanitization blocks traversal and absolute paths on backup ingestion', () => {
  assert.equal(sanitizeBackupRelativePath('DICOM\\scan1.DCM'), 'DICOM/scan1.DCM');
  assert.throws(() => sanitizeBackupRelativePath('../etc/passwd'));
  assert.throws(() => sanitizeBackupRelativePath('/etc/passwd'));
  assert.throws(() => sanitizeBackupRelativePath('patient/../../secret.txt'));
  assert.throws(() => sanitizeBackupRelativePath('C:\\Windows\\win.ini'));
});

test('Gemini Connector MCP over Streamable HTTP supports CORS, get_patient_backup, send_patient_backup, and DICOM rendering', async () => {
  process.env.DISABLE_VITE = 'true';
  const { createApp } = await import('../server');
  const app = await createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. CORS Preflight OPTIONS /mcp & GET /mcp discovery
    const optRes = await fetch(`${baseUrl}/mcp`, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

    const getRes = await fetch(`${baseUrl}/mcp`);
    assert.equal(getRes.status, 200);
    const discovery = (await getRes.json()) as { primaryConnectorTools: string[] };
    assert.ok(discovery.primaryConnectorTools.includes('get_patient_backup'));
    assert.ok(discovery.primaryConnectorTools.includes('send_patient_backup'));

    const callMcp = async (name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      assert.equal(res.status, 200);
      return parseMcpSseOrJson(await res.text());
    };

    // 2. get_patient_backup for DICOM patient "MIU SUA" returns actual base64 .DCM backup files
    const dcmBackupRpc = await callMcp('get_patient_backup', {
      patientName: 'MIU SUA',
      includeFileContent: true,
    });
    const dcmBackup = JSON.parse(dcmBackupRpc.result.content[0].text);
    assert.equal(dcmBackup.patient.patientId, '20261220-111341-27F1');
    assert.equal(dcmBackup.assetCount, 4);
    assert.equal(dcmBackup.files.length, 4);
    assert.ok(
      dcmBackup.files.every((f: { encoding: string; contentBase64?: string }) => f.encoding === 'base64' && (f.contentBase64?.length ?? 0) > 1000),
      'Expected all 4 DICOM files returned as base64 payloads',
    );

    // 3. get_patient_backup for DP-50 patient "Duoi dai" returns BASICINFO.PID, PRIVATE.PID, VirtualMachine.txt, app.dat
    const dp50BackupRpc = await callMcp('get_patient_backup', {
      patientName: 'Duoi dai',
      includeFileContent: true,
      includeRawBeam: false,
    });
    const dp50Backup = JSON.parse(dp50BackupRpc.result.content[0].text);
    assert.equal(dp50Backup.patient.name, 'Duoi dai');
    assert.ok(
      dp50Backup.files.some((f: { relativePath: string }) => f.relativePath.endsWith('PRIVATE.PID')),
    );
    assert.ok(
      dp50Backup.files.some((f: { relativePath: string }) => f.relativePath.endsWith('app.dat')),
    );

    // 4. send_patient_backup rejects path traversal cleanly
    const badUploadRpc = await callMcp('send_patient_backup', {
      bundleLabel: 'evil_test',
      files: [{ relativePath: '../evil.txt', contentText: 'nope' }],
    });
    assert.equal(badUploadRpc.result.isError, true);

    // 5. send_patient_backup uploads a real patient backup bundle via MCP (round-tripping from get_patient_backup) and verifies it appears in the store!
    const exportedVmFile = dp50Backup.files.find(
      (f: { relativePath: string; encoding: string }) =>
        f.relativePath.endsWith('VirtualMachine.txt') && f.encoding === 'base64',
    );
    assert.ok(exportedVmFile?.contentBase64, 'Expected exported VirtualMachine.txt base64');
    const sendRpc = await callMcp('send_patient_backup', {
      bundleLabel: 'connector_patient_case',
      files: [
        {
          relativePath: 'CONNECTOR_CASE_01/VirtualMachine.txt',
          contentBase64: exportedVmFile.contentBase64,
        },
        {
          relativePath: 'CONNECTOR_CASE_01/BackEndSystem.txt',
          contentText: 'CineType=FRM\nmExamModeCaption=Connector Abdomen\nmnBGain=78\n',
        },
      ],
    });
    assert.notEqual(sendRpc.result.isError, true);
    const ingestResult = JSON.parse(sendRpc.result.content[0].text);
    assert.equal(ingestResult.ingestedFileCount, 2);
    assert.ok(ingestResult.matchedAssetIds.includes('CONNECTOR_CASE_01'));

    // Verify the uploaded asset is immediately inspectable via inspect_dp50_exam
    const inspectUploadedRpc = await callMcp('inspect_dp50_exam', {
      assetId: 'CONNECTOR_CASE_01',
    });
    const inspected = JSON.parse(inspectUploadedRpc.result.content[0].text);
    assert.equal(inspected.assetId, 'CONNECTOR_CASE_01');
    assert.equal(inspected.virtualMachine.probeName, '75L38EA');

    // 6. render_dp50_ultrasound_frame works for BOTH a DICOM JPEG cine frame AND a DP-50 raw beam frame
    const renderDcmRpc = await callMcp('render_dp50_ultrasound_frame', {
      assetId: '202612201144590019SMP',
      frameIndex: 2,
    });
    const dcmImg = renderDcmRpc.result.content.find((c: { type?: string }) => c.type === 'image');
    assert.ok(dcmImg && dcmImg.mimeType === 'image/jpeg' && dcmImg.data.length > 5000);

    const renderDp50Rpc = await callMcp('render_dp50_ultrasound_frame', {
      assetId: '202612191448220004SMP',
      frameIndex: 3,
    });
    const dp50Img = renderDp50Rpc.result.content.find((c: { type?: string }) => c.type === 'image');
    assert.ok(dp50Img && dp50Img.mimeType === 'image/png' && dp50Img.data.length > 5000);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Mindray DP-50 MCP stdio transport audits all 87 assets (83 DP-50 + 4 DICOM) and exposes get_patient_backup & send_patient_backup', async () => {
  const transport = new StdioClientTransport({
    command: 'npx',
    args: ['tsx', 'src/mcp/stdio.ts'],
    cwd: process.cwd(),
  });
  const client = new Client({ name: 'dp50-test-client', version: '3.0.0' });
  await client.connect(transport);

  try {
    const toolList = await client.listTools();
    const names = toolList.tools.map((t) => t.name);
    assert.ok(names.includes('get_patient_backup'));
    assert.ok(names.includes('send_patient_backup'));

    const auditRes = await client.callTool({ name: 'audit_dp50_backup', arguments: {} });
    const textBlock = (auditRes.content as Array<{ type: string; text?: string }>).find(
      (c) => c.type === 'text',
    );
    assert.ok(textBlock?.text);
    const parsed = JSON.parse(textBlock!.text!);
    assert.equal(parsed.machineType, 'DP50Vet');
    assert.equal(parsed.patientsLoaded, 5);
    assert.equal(parsed.assetBundlesLoaded, 87);
    assert.equal(parsed.dicomAssetsLoaded, 4);
    assert.equal(parsed.playableCineloops, 10);
    assert.equal(parsed.measuredAssetsWithAppDat, 9);
  } finally {
    await client.close();
  }
});
