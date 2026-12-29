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

test('PureSqliteDatabase decodes real Mindray DP-50 BASICINFO.PID and PRIVATE.PID', async () => {
  const basicBytes = new Uint8Array(await fs.readFile(path.join(SAMPLE_ROOT, 'BASICINFO.PID')));
  const parsed = parseBasicInfoPid(basicBytes);

  assert.equal(parsed.machineType, 'DP50Vet');
  assert.equal(parsed.patients.length, 4, 'Expected all 4 patients from BASICINFO.PID');

  const names = parsed.patients.map((p) => p.name);
  assert.ok(names.includes('GO'), 'Expected patient GO');
  assert.ok(names.includes('veo'), 'Expected patient veo');

  const go = parsed.patients.find((p) => p.name === 'GO')!;
  assert.ok(go.studies.length >= 1);
  assert.ok(go.studies[0].series.length >= 1);
  assert.match(go.studies[0].studyDateDisplay, /^\d{4}-\d{2}-\d{2}/);

  // Check PRIVATE.PID for patient 4 (GO)
  const privBytes = new Uint8Array(
    await fs.readFile(
      path.join(SAMPLE_ROOT, '20261219/20261219-162907-0003-27F1/PRIVATE.PID'),
    ),
  );
  const priv = parsePrivatePid(privBytes);
  assert.ok(priv.examFiles.length >= 10, `Expected >=10 ExamFiles rows, got ${priv.examFiles.length}`);
  assert.ok(priv.examFiles.some((f) => f.assetId === '202612191620270006ABD'));
});

test('Mindray timestamp and bit-packed birth date decoders produce valid dates', () => {
  // 2026-12-19 encoded as Mindray Julian Day ms
  const decoded = decodeMindrayTimestamp(2440588 * 86400000 + Date.UTC(2026, 11, 19, 9, 30, 30));
  assert.equal(decoded.display, '2026-12-19 09:30:30');

  const birth = decodeMindrayBirthDate((2024 << 16) | (6 << 8) | 15);
  assert.equal(birth, '2024-06-15');
});

test('Dp50ServerStore & DSC Engine render both Linear (75L38EA) and Convex (65C15EAV) raw beams to PNG', async () => {
  const store = new Dp50ServerStore(SAMPLE_ROOT);
  const archive = await store.getArchive(true);

  assert.equal(archive.machineType, 'DP50Vet');
  assert.equal(archive.patients.length, 4);
  assert.equal(archive.assets.length, 4);

  const linearAsset = archive.assets.find((a) => a.assetId === '202612191620270006ABD');
  const convexAsset = archive.assets.find((a) => a.assetId === '202612190930300018ABD');
  assert.ok(linearAsset?.hasRawBeamData, 'Linear 75L38EA asset must have raw beam data');
  assert.ok(convexAsset?.hasRawBeamData, 'Micro-Convex 65C15EAV asset must have raw beam data');
  assert.equal(linearAsset!.vm?.probeType, 'linear');
  assert.equal(convexAsset!.vm?.probeType, 'convex');

  // Linear DSC + PNG encoding
  const linRaw = await linearAsset!.loadRawFrameBytes!(0);
  assert.ok(linRaw && linRaw.length === 153088, `Expected 153088 B linear frame, got ${linRaw?.length}`);
  const linControls = createDefaultDspControls(linearAsset!.vm, linearAsset!.backend);
  const linOut = scanConvertDp50Frame(linRaw!, linearAsset!.vm, linControls, 320, 240);
  assert.equal(linOut.meta.probeType, 'linear');
  assert.equal(linOut.meta.numLines, 160);
  assert.equal(linOut.meta.numSamples, 956);
  let nonZeroLin = 0;
  for (let i = 0; i < linOut.rgba.length; i += 4) {
    if (linOut.rgba[i] > 10) nonZeroLin++;
  }
  assert.ok(nonZeroLin > 5000, `Expected visible acoustic pixels in linear frame, got ${nonZeroLin}`);

  // Micro-Convex Polar DSC + M-Mode + PNG encoding
  const convRaw = await convexAsset!.loadRawFrameBytes!(0);
  assert.ok(convRaw && convRaw.length === 122496, `Expected 122496 B convex frame, got ${convRaw?.length}`);
  const convControls = createDefaultDspControls(convexAsset!.vm, convexAsset!.backend);
  const convOut = scanConvertDp50Frame(convRaw!, convexAsset!.vm, convControls, 320, 240);
  assert.equal(convOut.meta.probeType, 'convex');
  assert.equal(convOut.meta.numLines, 128);
  assert.equal(convOut.meta.numSamples, 956);

  const mTrace = renderDp50MModeTrace([convRaw!], convexAsset!.vm, convControls, 0.5, 320, 120);
  assert.equal(mTrace.length, 320 * 120 * 4);

  const png = encodeRgbaToPng(convOut.rgba, 320, 240);
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
});

test('Express HTTP API & Streamable HTTP /mcp serve Mindray DP-50 tools and rendered PNG', async () => {
  process.env.DISABLE_VITE = 'true';
  const { createApp } = await import('../server');
  const app = await createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. /api/health
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { machineType: string; patients: number };
    assert.equal(health.machineType, 'DP50Vet');
    assert.equal(health.patients, 4);

    // 2. /api/dp50/archive
    const archRes = await fetch(`${baseUrl}/api/dp50/archive`);
    assert.equal(archRes.status, 200);
    const arch = (await archRes.json()) as { assets: Array<{ assetId: string }> };
    assert.equal(arch.assets.length, 4);

    // 3. /mcp render_dp50_ultrasound_frame returns a PNG image block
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
          arguments: { assetId: '202612190930300018ABD', frameIndex: 0 },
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

test('Mindray DP-50 MCP stdio transport lists and executes tools cleanly', async () => {
  const transport = new StdioClientTransport({
    command: 'npx',
    args: ['tsx', 'src/mcp/stdio.ts'],
    cwd: process.cwd(),
  });
  const client = new Client({ name: 'dp50-test-client', version: '1.0.0' });
  await client.connect(transport);

  try {
    const listed = await client.listTools();
    const toolNames = listed.tools.map((t) => t.name);
    assert.ok(toolNames.includes('list_dp50_patients'));
    assert.ok(toolNames.includes('render_dp50_ultrasound_frame'));
    assert.ok(toolNames.includes('audit_dp50_backup'));

    const auditRes = await client.callTool({ name: 'audit_dp50_backup', arguments: {} });
    const textBlock = (auditRes.content as Array<{ type: string; text?: string }>).find(
      (c) => c.type === 'text',
    );
    assert.ok(textBlock?.text);
    const parsed = JSON.parse(textBlock!.text!);
    assert.equal(parsed.machineType, 'DP50Vet');
    assert.equal(parsed.patientsInBasicInfoPid, 4);
    assert.equal(parsed.rawBeamformerBundles, 3);
  } finally {
    await client.close();
  }
});
