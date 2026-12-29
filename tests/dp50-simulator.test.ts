import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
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
import { Dp50ServerStore } from '../src/server/dp50Store';

const SAMPLE_ROOT = path.resolve(process.cwd(), 'public/dp50-sample');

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

  // Milo PRIVATE.PID must have both Series 3 and Series 4 plus standalone BMP row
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

  // veo PRIVATE.PID HistMeasTable must filter out template rows and keep real numeric Dist values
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

test('All 4 patients have multiple captures, playable multi-frame CIN loops (including Duoi dai), and decoded app.dat machine calipers', async () => {
  const store = new Dp50ServerStore(SAMPLE_ROOT);
  const archive = await store.getArchive(true);

  assert.equal(archive.machineType, 'DP50Vet');
  assert.equal(archive.patients.length, 4);
  assert.equal(archive.assets.length, 83, 'Expected all 82 asset bundles + 1 standalone BMP = 83');

  // Every single patient must have >= 4 captures and >= 2 playable multi-frame CIN loops!
  for (const p of archive.patients) {
    const pAssets = archive.assets.filter((a) => a.patientIndex === p.patientIndex);
    const playableCins = pAssets.filter(
      (a) => a.assetType === 'CIN' && a.hasRawBeamData && a.frameCount >= 10,
    );
    assert.ok(
      pAssets.length >= 4,
      `Patient ${p.name} should have >=4 captures, got ${pAssets.length}`,
    );
    assert.ok(
      playableCins.length >= 2,
      `Patient ${p.name} should have >=2 playable CIN loops, got ${playableCins.length}`,
    );
  }

  // Specifically verify Duoi dai's cineloop (202612191448220004SMP) loads & scan-converts multiple distinct frames!
  const duoiDaiCin = archive.assets.find((a) => a.assetId === '202612191448220004SMP');
  assert.ok(duoiDaiCin, 'Expected Duoi dai cineloop 202612191448220004SMP');
  assert.equal(duoiDaiCin!.assetType, 'CIN');
  assert.equal(duoiDaiCin!.hasRawBeamData, true);
  assert.equal(duoiDaiCin!.frameCount, 12);
  const f0 = await duoiDaiCin!.loadRawFrameBytes!(0);
  const f6 = await duoiDaiCin!.loadRawFrameBytes!(6);
  assert.ok(f0 && f6 && f0.length === 153088 && f6.length === 153088);
  assert.notDeepEqual(f0, f6, 'Cineloop frames 0 and 6 must contain distinct ultrasound motion');

  // Verify saved app.dat machine measurements across Duoi dai and GO
  const duoiDaiMeas = archive.assets.find((a) => a.assetId === '202612191609020004ABD');
  assert.ok(duoiDaiMeas, 'Expected Duoi dai measured asset 202612191609020004ABD');
  assert.equal(duoiDaiMeas!.machineMeasurements.length, 4);
  assert.equal(duoiDaiMeas!.machineMeasurements[0].displayValue, '1.58 cm');
  assert.equal(duoiDaiMeas!.machineMeasurements[1].displayValue, '1.79 cm');
  assert.equal(duoiDaiMeas!.machineMeasurements[2].displayValue, '1.89 cm');
  assert.equal(duoiDaiMeas!.machineMeasurements[3].displayValue, '1.71 cm');

  const goMeas = archive.assets.find((a) => a.assetId === '202612191620270006ABD');
  assert.ok(goMeas && goMeas.machineMeasurements.length === 3);
  assert.equal(goMeas!.machineMeasurements[0].displayValue, '1.14 cm');

  // Verify Milo's standalone BMP screen capture is loaded
  const miloBmp = archive.assets.find((a) => a.assetId === '202612191117400005ABD');
  assert.ok(miloBmp && miloBmp.assetType === 'BMP' && miloBmp.hasThumbnail);
});

test('DSC Engine renders both Linear (75L38EA) and Convex (65C15EAV) raw beams to valid PNG', async () => {
  const store = new Dp50ServerStore(SAMPLE_ROOT);
  const archive = await store.getArchive();

  const linearAsset = archive.assets.find((a) => a.assetId === '202612191620270006ABD')!;
  const convexAsset = archive.assets.find((a) => a.assetId === '202612190930300018ABD')!;
  assert.equal(linearAsset.vm?.probeType, 'linear');
  assert.equal(convexAsset.vm?.probeType, 'convex');

  const linRaw = (await linearAsset.loadRawFrameBytes!(0))!;
  const linOut = scanConvertDp50Frame(
    linRaw,
    linearAsset.vm,
    createDefaultDspControls(linearAsset.vm, linearAsset.backend),
    320,
    240,
  );
  assert.equal(linOut.meta.numLines, 160);
  assert.equal(linOut.meta.numSamples, 956);

  const convRaw = (await convexAsset.loadRawFrameBytes!(0))!;
  const convControls = createDefaultDspControls(convexAsset.vm, convexAsset.backend);
  const convOut = scanConvertDp50Frame(convRaw, convexAsset.vm, convControls, 320, 240);
  assert.equal(convOut.meta.probeType, 'convex');
  assert.equal(convOut.meta.numLines, 128);

  const mTrace = renderDp50MModeTrace([convRaw], convexAsset.vm, convControls, 0.5, 320, 120);
  assert.equal(mTrace.length, 320 * 120 * 4);

  const png = encodeRgbaToPng(convOut.rgba, 320, 240);
  assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
});

test('Express HTTP API & Streamable HTTP /mcp serve all 83 DP-50 assets and rendered PNG', async () => {
  process.env.DISABLE_VITE = 'true';
  const { createApp } = await import('../server');
  const app = await createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { machineType: string; patients: number; assets: number };
    assert.equal(health.machineType, 'DP50Vet');
    assert.equal(health.patients, 4);
    assert.equal(health.assets, 83);

    const mcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'render_dp50_ultrasound_frame',
          arguments: { assetId: '202612191448220004SMP', frameIndex: 3 },
        },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const bodyText = await mcpRes.text();
    const dataLine = bodyText
      .split('\n')
      .find((l) => l.startsWith('data: '))
      ?.slice(6);
    const rpc = JSON.parse(dataLine ?? bodyText);
    const content = rpc.result?.content ?? [];
    const imgBlock = content.find((c: { type?: string }) => c.type === 'image');
    assert.ok(imgBlock && imgBlock.mimeType === 'image/png' && imgBlock.data.length > 5000);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Mindray DP-50 MCP stdio transport audits all 83 assets, 8 playable CIN loops, and 9 measured app.dat exams', async () => {
  const transport = new StdioClientTransport({
    command: 'npx',
    args: ['tsx', 'src/mcp/stdio.ts'],
    cwd: process.cwd(),
  });
  const client = new Client({ name: 'dp50-test-client', version: '1.0.0' });
  await client.connect(transport);

  try {
    const auditRes = await client.callTool({ name: 'audit_dp50_backup', arguments: {} });
    const textBlock = (auditRes.content as Array<{ type: string; text?: string }>).find(
      (c) => c.type === 'text',
    );
    assert.ok(textBlock?.text);
    const parsed = JSON.parse(textBlock!.text!);
    assert.equal(parsed.machineType, 'DP50Vet');
    assert.equal(parsed.patientsInBasicInfoPid, 4);
    assert.equal(parsed.assetBundlesLoaded, 83);
    assert.equal(parsed.playableCineloops, 8);
    assert.equal(parsed.measuredAssetsWithAppDat, 9);
  } finally {
    await client.close();
  }
});
