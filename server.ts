import 'dotenv/config';
import path from 'node:path';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer as createViteServer } from 'vite';
import { createDp50McpServer, DP50_MCP_TOOL_CATALOG } from './src/mcp/dp50McpServer';
import { defaultDp50Store, type PatientBackupInputFile } from './src/server/dp50Store';
import { runDp50GeminiChat } from './src/server/geminiAgent';

export async function createApp() {
  const app = express();
  app.use(express.json({ limit: '45mb' }));

  // Stateless CORS headers for external Gemini Connector / MCP HTTP clients (no cookies/credentials)
  app.use(['/mcp', '/mcp/*', '/api/dp50', '/api/dp50/*', '/api/health'], (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Accept, Mcp-Session-Id, Last-Event-ID, Authorization',
    );
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Health probe
  app.get('/api/health', async (_req, res) => {
    const archive = await defaultDp50Store.getArchive();
    res.json({
      status: 'ok',
      service: 'mindray-dp50-backup-simulator',
      version: '3.0.0',
      machineType: archive.machineType,
      patients: archive.patients.length,
      assets: archive.assets.length,
      dicomAssets: archive.assets.filter((a) => a.assetType === 'DCM').length,
      mcpEndpoint: '/mcp',
      mcpTools: DP50_MCP_TOOL_CATALOG.length,
    });
  });

  // Mindray DP-50 + DICOM parsed archive summary API
  app.get('/api/dp50/archive', async (_req, res) => {
    try {
      const archive = await defaultDp50Store.getArchive();
      res.json({
        sourceLabel: archive.sourceLabel,
        machineType: archive.machineType,
        totalFiles: archive.totalFiles,
        totalBytes: archive.totalBytes,
        patients: archive.patients,
        assets: archive.assets.map((a) => ({
          assetId: a.assetId,
          patientIndex: a.patientIndex,
          assetType: a.assetType,
          captureDateDisplay: a.captureDateDisplay,
          vm: a.vm,
          backend: a.backend,
          dcmRegion: a.dcmRegion,
          appXml: a.appXml,
          dicom: a.dicom
            ? (() => {
                const { frameRanges: _ignored, ...rest } = a.dicom;
                return rest;
              })()
            : null,
          machineMeasurements: a.machineMeasurements,
          frameCount: a.frameCount,
          declaredFrameCount: a.declaredFrameCount,
          hasRawBeamData: a.hasRawBeamData,
          rawBeamSizeBytes: a.rawBeamSizeBytes,
          hasThumbnail: a.hasThumbnail,
          thumbnailUrl: a.thumbnailUrl,
        })),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load archive' });
    }
  });

  // REST companion to MCP get_patient_backup: retrieve a patient's full backup bundle
  app.get('/api/dp50/patient-backup', async (req, res) => {
    try {
      const patientId = typeof req.query.patientId === 'string' ? req.query.patientId : undefined;
      const patientName =
        typeof req.query.patientName === 'string' ? req.query.patientName : undefined;
      const patientIndexRaw =
        typeof req.query.patientIndex === 'string'
          ? Number.parseInt(req.query.patientIndex, 10)
          : undefined;
      const patientIndex =
        patientIndexRaw !== undefined && Number.isFinite(patientIndexRaw)
          ? patientIndexRaw
          : undefined;

      const includeFileContent = req.query.includeFileContent !== 'false';
      const includeRawBeam = req.query.includeRawBeam === 'true';

      const exported = await defaultDp50Store.exportPatientBackup(
        { patientId, patientName, patientIndex },
        { includeFileContent, includeRawBeam },
      );

      if (!exported) {
        res.status(404).json({ error: 'Patient not found in backup store' });
        return;
      }
      res.json(exported);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to export patient backup',
      });
    }
  });

  // REST companion to MCP send_patient_backup: upload a patient's DP-50 or .DCM backup files
  app.post('/api/dp50/patient-backup', async (req, res) => {
    try {
      const bundleLabel =
        typeof req.body?.bundleLabel === 'string' ? req.body.bundleLabel : undefined;
      const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
      if (rawFiles.length === 0) {
        res.status(400).json({ error: 'files array with at least one entry is required' });
        return;
      }

      const inputFiles: PatientBackupInputFile[] = rawFiles.map(
        (item: { relativePath?: unknown; contentBase64?: unknown; contentText?: unknown }) => {
          if (typeof item?.relativePath !== 'string') {
            throw new Error('Every file entry must have a string relativePath');
          }
          if (typeof item.contentBase64 === 'string' && item.contentBase64.length > 0) {
            return {
              relativePath: item.relativePath,
              bytes: new Uint8Array(Buffer.from(item.contentBase64, 'base64')),
            };
          }
          if (typeof item.contentText === 'string' && item.contentText.length > 0) {
            return {
              relativePath: item.relativePath,
              bytes: new TextEncoder().encode(item.contentText),
            };
          }
          throw new Error(
            `File "${item.relativePath}" must provide either contentBase64 or contentText`,
          );
        },
      );

      const result = await defaultDp50Store.ingestPatientBackup(inputFiles, bundleLabel);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid patient backup payload',
      });
    }
  });

  // Server-side Gemini + DP-50 analyst route
  app.post('/api/dp50/chat', async (req, res) => {
    try {
      const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
      const selectedAssetId =
        typeof req.body?.selectedAssetId === 'string' ? req.body.selectedAssetId : undefined;
      if (!message) {
        res.status(400).json({ error: 'message is required' });
        return;
      }
      const result = await runDp50GeminiChat(message, selectedAssetId, defaultDp50Store);
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to analyze DP-50 backup',
      });
    }
  });

  // MCP tool catalog & connector discovery endpoints
  app.get('/mcp/catalog', (_req, res) => {
    res.json({
      server: 'mindray-dp50-backup-simulator',
      version: '3.0.0',
      transport: 'streamable-http',
      endpoint: '/mcp',
      tools: DP50_MCP_TOOL_CATALOG,
    });
  });

  // GET /mcp discovery response for connectors probing endpoint availability
  app.get('/mcp', (_req, res) => {
    res.json({
      name: 'mindray-dp50-backup-simulator',
      version: '3.0.0',
      protocol: 'MCP Streamable HTTP (JSON-RPC 2.0 via POST /mcp)',
      primaryConnectorTools: ['get_patient_backup', 'send_patient_backup'],
      tools: DP50_MCP_TOOL_CATALOG.map((t) => ({ name: t.name, description: t.description })),
    });
  });

  app.delete('/mcp', (_req, res) => {
    res.status(204).end();
  });

  // Stateless Streamable HTTP MCP endpoint (/mcp) for Gemini Connector & MCP clients
  app.post('/mcp', async (req, res) => {
    const server = createDp50McpServer(defaultDp50Store);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : 'Internal MCP error',
          },
          id: null,
        });
      }
    }
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else if (process.env.VITEST_NO_VITE !== 'true' && process.env.DISABLE_VITE !== 'true') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  return app;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  const port = Number(process.env.PORT ?? 3000);
  createApp()
    .then((app) => {
      app.listen(port, '0.0.0.0', () => {
        console.log(`Mindray DP-50 Backup Simulator + MCP Connector running at http://localhost:${port}`);
      });
    })
    .catch((err) => {
      console.error('Failed to boot Mindray DP-50 server:', err);
      process.exit(1);
    });
}
