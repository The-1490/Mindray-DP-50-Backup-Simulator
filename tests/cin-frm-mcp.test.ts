import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  analyzeStudyCollection,
  decodeKodakCineonToRgba,
  parseCinFrmFile,
} from '../src/lib/cinFrmParser.ts';
import {
  buildSampleBinaryCineContainer,
  buildSampleKodakCineonFile,
  encodeRgbaToPng,
} from '../src/lib/binaryMedia.ts';
import { sanitizeFilename, WorkspaceFileStore } from '../src/server/fileStore.ts';
import { executeMcpTool } from '../src/mcp/mcpServer.ts';
import { createApp } from '../server.ts';

test('parses all 10 real Mindray sample files from samples/ accurately', () => {
  const store = new WorkspaceFileStore();
  const files = store.listCinFrmFiles();
  assert.equal(files.length, 10, 'Expected all 10 Drive sample files to load');

  const firstFrm = store.inspectFile('202612191037150001SMP.FRM');
  assert.ok(firstFrm, 'Expected 202612191037150001SMP.FRM to be present');
  assert.equal(firstFrm.formatKind, 'mindray-manifest');
  assert.equal(firstFrm.sizeBytes, 26);
  assert.equal(firstFrm.manifest?.recordTypeCode, 1);
  assert.equal(firstFrm.manifest?.examCode, 'SMP');
  assert.equal(firstFrm.manifest?.sequenceNumber, 1);
  assert.equal(firstFrm.manifest?.captureDateDisplay, '2026-12-19 10:37:15');
  assert.equal(firstFrm.manifest?.extensionMatchesTypeCode, true);
  assert.equal(firstFrm.manifest?.filenameMatchesAssetId, true);

  const firstCin = store.inspectFile('202612191037160002SMP.CIN');
  assert.ok(firstCin);
  assert.equal(firstCin.formatKind, 'mindray-manifest');
  assert.equal(firstCin.mediaKind, 'cine-loop');
  assert.equal(firstCin.manifest?.recordTypeCode, 2);
  assert.equal(firstCin.manifest?.sequenceNumber, 2);

  const abdFrm = store.inspectFile('202612191114230002ABD.FRM');
  assert.ok(abdFrm);
  assert.equal(abdFrm.manifest?.examCode, 'ABD');
  assert.equal(abdFrm.manifest?.examName, 'Abdomen');
  assert.equal(abdFrm.manifest?.sequenceNumber, 2);
});

test('detects exam sessions and missing sequence gaps across real study samples', () => {
  const store = new WorkspaceFileStore();
  const report = analyzeStudyCollection(store.listCinFrmFiles());

  assert.equal(report.totalFiles, 10);
  assert.equal(report.frmCount, 3);
  assert.equal(report.cinCount, 7);
  assert.equal(report.sessions.length, 2);

  const smp = report.sessions.find((s) => s.examCode === 'SMP');
  assert.ok(smp);
  assert.equal(smp.fileCount, 9);
  assert.deepEqual(smp.missingSequences, [3, 5, 11, 12]);

  const abd = report.sessions.find((s) => s.examCode === 'ABD');
  assert.ok(abd);
  assert.equal(abd.fileCount, 1);
  assert.deepEqual(abd.missingSequences, [1]);
});

test('decodes binary Kodak Cineon .CIN and multi-frame embedded-PNG .CIN containers', () => {
  const cineonBytes = buildSampleKodakCineonFile(64, 48);
  const cineonMeta = parseCinFrmFile('TEST_CINEON.CIN', cineonBytes);
  assert.equal(cineonMeta.formatKind, 'kodak-cineon');
  assert.equal(cineonMeta.width, 64);
  assert.equal(cineonMeta.height, 48);
  assert.equal(cineonMeta.hasPixelData, true);
  assert.ok(cineonMeta.cineon);

  const rgba = decodeKodakCineonToRgba(cineonBytes, cineonMeta.cineon);
  assert.equal(rgba.length, 64 * 48 * 4);
  const png = encodeRgbaToPng(rgba, 64, 48);
  assert.equal(png[0], 0x89);
  assert.equal(png[1], 0x50);
  assert.equal(png[2], 0x4e);
  assert.equal(png[3], 0x47);

  const cineLoopBytes = buildSampleBinaryCineContainer(4, 64, 48);
  const loopMeta = parseCinFrmFile('TEST_LOOP.CIN', cineLoopBytes);
  assert.equal(loopMeta.formatKind, 'mindray-binary-embedded');
  assert.equal(loopMeta.frameCount, 4);
  assert.equal(loopMeta.width, 64);
  assert.equal(loopMeta.height, 48);
});

test('enforces filename sanitization and SSRF host allowlist', async () => {
  assert.throws(() => sanitizeFilename('../secret.cin'));
  assert.throws(() => sanitizeFilename('foo/bar.frm'));
  assert.throws(() => sanitizeFilename('bad$name.cin'));
  assert.equal(sanitizeFilename('202612191037150001SMP.FRM'), '202612191037150001SMP.FRM');

  const store = new WorkspaceFileStore();
  await assert.rejects(
    () => store.importFromGoogleDriveUrl('http://127.0.0.1:3000/api/health'),
    /Only public https:\/\/drive\.google\.com/,
  );
  await assert.rejects(
    () => store.importFromGoogleDriveUrl('https://evil.example.com/folders/1234567890123'),
    /Only public https:\/\/drive\.google\.com/,
  );
});

test('links companion PNG image to 26-byte Mindray manifest and serves frame preview via MCP', () => {
  const store = new WorkspaceFileStore();
  const rgba = new Uint8ClampedArray(16 * 16 * 4).fill(180);
  const png = encodeRgbaToPng(rgba, 16, 16);

  store.addFile('202612191037150001SMP.png', png, 'uploaded');
  const meta = store.inspectFile('202612191037150001SMP.FRM');
  assert.equal(meta?.companionFilename, '202612191037150001SMP.png');
  assert.equal(meta?.hasPixelData, true);

  const preview = executeMcpTool(store, 'extract_frame_preview', {
    filename: '202612191037150001SMP.FRM',
  });
  assert.equal(preview.isError, undefined);
  assert.ok(preview.image?.base64);
  assert.equal(preview.image?.mimeType, 'image/png');
});

test('Streamable HTTP MCP endpoint (/mcp) and REST API work end-to-end', async () => {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.ok(health.fileCount >= 10);

    // 2. MCP initialize
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-runner', version: '1.0.0' },
        },
      }),
    });
    assert.equal(initRes.status, 200);
    const initBody = await initRes.json();
    assert.equal(initBody.result?.serverInfo?.name, 'project-cin-frm-viewer');

    // 3. MCP tools/list
    const toolsRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
    });
    assert.equal(toolsRes.status, 200);
    const toolsBody = await toolsRes.json();
    const toolNames = (toolsBody.result?.tools ?? []).map((t: { name: string }) => t.name);
    assert.deepEqual(
      toolNames.sort(),
      [
        'analyze_study_timeline',
        'compare_cin_frm_files',
        'extract_frame_preview',
        'inspect_cin_frm_file',
        'list_cin_frm_files',
        'read_file_hex',
      ],
    );

    // 4. MCP tools/call -> compare_cin_frm_files
    const cmpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'compare_cin_frm_files',
          arguments: {
            fileA: '202612191037150001SMP.FRM',
            fileB: '202612191037160002SMP.CIN',
          },
        },
      }),
    });
    assert.equal(cmpRes.status, 200);
    const cmpBody = await cmpRes.json();
    const cmpParsed = JSON.parse(cmpBody.result.content[0].text);
    assert.equal(cmpParsed.firstDiffOffset, 0);
    assert.equal(cmpParsed.timestampDeltaSeconds, 1);

    // 5. Generate binary demo & extract image over MCP tools/call
    const demoRes = await fetch(`${baseUrl}/api/files/generate-demo`, { method: 'POST' });
    assert.equal(demoRes.status, 200);

    const frameMcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'extract_frame_preview',
          arguments: {
            filename: 'DEMO_ULTRASOUND_LOOP_SMP.CIN',
            frameIndex: 2,
          },
        },
      }),
    });
    assert.equal(frameMcpRes.status, 200);
    const frameMcpBody = await frameMcpRes.json();
    const imageBlock = frameMcpBody.result.content.find(
      (b: { type: string }) => b.type === 'image',
    );
    assert.ok(imageBlock, 'Expected MCP image block for binary CIN frame');
    assert.equal(imageBlock.mimeType, 'image/png');

    // 6. MCP resources/read
    const resRead = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'resources/read',
        params: { uri: 'cin-frm://workspace/manifest' },
      }),
    });
    assert.equal(resRead.status, 200);
    const resBody = await resRead.json();
    assert.ok(resBody.result?.contents?.[0]?.text.includes('202612191037150001SMP.FRM'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('stdio MCP server (src/mcp/stdio.ts) responds to initialize and tools/list over stdin/stdout', async () => {
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/mcp/stdio.ts'], {
    cwd: process.cwd(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  try {
    const responses: Array<Record<string, unknown>> = [];
    let buffer = '';

    const waitForCount = (target: number) =>
      new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Timed out waiting for ${target} stdio MCP response(s). Got ${responses.length}`));
        }, 8000);

        child.stdout.on('data', (chunk: Buffer) => {
          buffer += chunk.toString('utf8');
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              responses.push(JSON.parse(trimmed));
              if (responses.length >= target) {
                clearTimeout(timeout);
                resolve();
              }
            } catch {
              // ignore non-JSON lines
            }
          }
        });
      });

    const ready = waitForCount(2);
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 101,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'stdio-test', version: '1.0.0' },
        },
      }) + '\n',
    );
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 102,
        method: 'tools/list',
        params: {},
      }) + '\n',
    );

    await ready;
    const initResp = responses.find((r) => r.id === 101) as { result?: { serverInfo?: { name?: string } } } | undefined;
    const listResp = responses.find((r) => r.id === 102) as { result?: { tools?: Array<{ name: string }> } } | undefined;

    assert.equal(initResp?.result?.serverInfo?.name, 'project-cin-frm-viewer');
    assert.equal(listResp?.result?.tools?.length, 6);
  } finally {
    child.kill();
  }
});

test('GitHub Pages static BrowserCinFrmWorkspace parses samples, binary demos, and MCP JSON-RPC offline', async () => {
  const { BrowserCinFrmWorkspace } = await import('../src/lib/clientWorkspace.ts');
  const ws = new BrowserCinFrmWorkspace();

  // 10 bundled samples load immediately without a backend
  assert.equal(ws.listFiles().length, 10);
  const tl = ws.getTimeline();
  assert.equal(tl.sessions.length, 2);

  // Binary demo generation + frame extraction work in-browser
  ws.addSyntheticSpecimens();
  const loopFrame = ws.extractFrame('DEMO_ULTRASOUND_LOOP_SMP.CIN', 1);
  assert.ok(loopFrame);
  assert.equal(loopFrame.mimeType, 'image/png');
  assert.equal(loopFrame.totalFrames, 6);

  // MCP JSON-RPC 2.0 works completely client-side
  const toolsList = ws.handleJsonRpc({ id: 1, method: 'tools/list', params: {} }) as {
    result?: { tools?: Array<{ name: string }> };
  };
  assert.equal(toolsList.result?.tools?.length, 6);

  const frameRpc = ws.handleJsonRpc({
    id: 2,
    method: 'tools/call',
    params: {
      name: 'extract_frame_preview',
      arguments: { filename: 'DEMO_PHANTOM_CINEON.CIN', frameIndex: 0 },
    },
  }) as { result?: { content?: Array<{ type: string; mimeType?: string }> } };
  const imgBlock = frameRpc.result?.content?.find((c) => c.type === 'image');
  assert.ok(imgBlock);
  assert.equal(imgBlock?.mimeType, 'image/png');

  // Local diagnostic analyst runs real MCP tools cleanly
  const diag = ws.runLocalMcpDiagnostic('Audit toàn bộ file CIN/FRM');
  assert.ok(diag.toolTrace.length >= 2);
  assert.ok(diag.answer.includes('SMP'));
});

