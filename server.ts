import 'dotenv/config';
import path from 'node:path';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer as createViteServer } from 'vite';
import { createDp50McpServer, DP50_MCP_TOOL_CATALOG } from './src/mcp/dp50McpServer';
import { defaultDp50Store } from './src/server/dp50Store';
import { runDp50GeminiChat } from './src/server/geminiAgent';

export async function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Health probe
  app.get('/api/health', async (_req, res) => {
    const archive = await defaultDp50Store.getArchive();
    res.json({
      status: 'ok',
      service: 'mindray-dp50-backup-simulator',
      machineType: archive.machineType,
      patients: archive.patients.length,
      assets: archive.assets.length,
      mcpTools: DP50_MCP_TOOL_CATALOG.length,
    });
  });

  // Mindray DP-50 parsed archive summary API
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
          frameCount: a.frameCount,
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

  // MCP tool catalog endpoint
  app.get('/mcp/catalog', (_req, res) => {
    res.json({
      server: 'mindray-dp50-backup-simulator',
      version: '2.0.0',
      tools: DP50_MCP_TOOL_CATALOG,
    });
  });

  // Stateless Streamable HTTP MCP endpoint (/mcp)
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
        console.log(`Mindray DP-50 Backup Simulator running at http://localhost:${port}`);
      });
    })
    .catch((err) => {
      console.error('Failed to boot Mindray DP-50 server:', err);
      process.exit(1);
    });
}
