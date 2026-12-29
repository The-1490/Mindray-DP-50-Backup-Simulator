import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createCinFrmMcpServer, executeMcpTool, MCP_TOOL_CATALOG } from './src/mcp/mcpServer.ts';
import { sanitizeFilename, workspaceStore } from './src/server/fileStore.ts';
import { runGeminiMcpChat, type GeminiChatMessage } from './src/server/geminiAgent.ts';

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '35mb' }));

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    const files = workspaceStore.listCinFrmFiles();
    res.json({
      status: 'ok',
      service: 'Project CIN/FRM Viewer',
      mcpEndpoint: '/mcp',
      fileCount: files.length,
      geminiConfigured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY',
      ),
    });
  });

  // Streamable HTTP Model Context Protocol (MCP) Endpoint
  app.post('/mcp', async (req, res) => {
    try {
      const mcpServer = createCinFrmMcpServer(workspaceStore);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        transport.close().catch(() => {});
        mcpServer.close().catch(() => {});
      });
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'MCP transport error';
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message },
          id: null,
        });
      }
    }
  });

  app.get('/mcp/catalog', (_req, res) => {
    res.json({
      serverName: 'project-cin-frm-viewer',
      version: '1.0.0',
      protocol: 'Model Context Protocol (Streamable HTTP JSON-RPC 2.0 + stdio)',
      endpoint: '/mcp',
      tools: MCP_TOOL_CATALOG,
    });
  });

  // REST File Inspection API
  app.get('/api/files', (_req, res) => {
    res.json({
      files: workspaceStore.listCinFrmFiles(),
      timeline: workspaceStore.getStudyTimeline(),
    });
  });

  app.get('/api/files/:filename', (req, res) => {
    try {
      const filename = sanitizeFilename(req.params.filename);
      const meta = workspaceStore.inspectFile(filename);
      if (!meta) {
        res.status(404).json({ error: `File "${filename}" not found.` });
        return;
      }
      const hexOffset = Number.parseInt(String(req.query.offset ?? '0'), 10) || 0;
      const hexLength = Number.parseInt(String(req.query.length ?? '512'), 10) || 512;
      const hex = workspaceStore.readHex(filename, hexOffset, hexLength);
      res.json({ metadata: meta, hex });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid filename' });
    }
  });

  app.get('/api/files/:filename/frame/:index', (req, res) => {
    try {
      const filename = sanitizeFilename(req.params.filename);
      const frameIndex = Math.max(0, Number.parseInt(req.params.index, 10) || 0);
      const width = req.query.width ? Number.parseInt(String(req.query.width), 10) : undefined;
      const height = req.query.height ? Number.parseInt(String(req.query.height), 10) : undefined;
      const offset = req.query.offset ? Number.parseInt(String(req.query.offset), 10) : undefined;
      const pf = String(req.query.pixelFormat ?? '');
      const pixelFormat =
        pf === 'gray8' || pf === 'gray16le' || pf === 'rgb24' || pf === 'rgba32' ? pf : undefined;

      const frame = workspaceStore.extractFrameImage(filename, frameIndex, {
        width,
        height,
        offset,
        pixelFormat,
      });
      if (!frame) {
        res.status(404).json({ error: 'No renderable pixel frame in this file.' });
        return;
      }
      res.setHeader('Content-Type', frame.mimeType);
      res.setHeader('Cache-Control', 'no-store');
      res.send(Buffer.from(frame.bytes));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Frame extraction error' });
    }
  });

  app.post('/api/files/upload', (req, res) => {
    try {
      const items = Array.isArray(req.body?.files) ? req.body.files : [];
      if (items.length === 0 || items.length > 25) {
        res.status(400).json({ error: 'Provide between 1 and 25 files per upload.' });
        return;
      }
      const results = [];
      for (const item of items) {
        if (!item || typeof item.filename !== 'string' || typeof item.base64 !== 'string') {
          res.status(400).json({ error: 'Each file must contain filename and base64 strings.' });
          return;
        }
        const buf = Buffer.from(item.base64, 'base64');
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        results.push(workspaceStore.addFile(item.filename, bytes, 'uploaded'));
      }
      res.json({
        uploaded: results,
        files: workspaceStore.listCinFrmFiles(),
        timeline: workspaceStore.getStudyTimeline(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Upload failed' });
    }
  });

  app.post('/api/files/import-drive', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url : '';
      if (!url) {
        res.status(400).json({ error: 'Provide a public Google Drive folder or file URL.' });
        return;
      }
      const summary = await workspaceStore.importFromGoogleDriveUrl(url);
      res.json({
        ...summary,
        files: workspaceStore.listCinFrmFiles(),
        timeline: workspaceStore.getStudyTimeline(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Google Drive import failed' });
    }
  });

  app.post('/api/files/generate-demo', (_req, res) => {
    try {
      const created = workspaceStore.addSyntheticSpecimens();
      res.json({
        created,
        files: workspaceStore.listCinFrmFiles(),
        timeline: workspaceStore.getStudyTimeline(),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate demo files' });
    }
  });

  app.post('/api/files/reset', (_req, res) => {
    const loaded = workspaceStore.resetToSamples();
    res.json({
      loaded,
      files: workspaceStore.listCinFrmFiles(),
      timeline: workspaceStore.getStudyTimeline(),
    });
  });

  app.delete('/api/files/:filename', (req, res) => {
    try {
      const deleted = workspaceStore.deleteFile(req.params.filename);
      if (!deleted) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }
      res.json({
        deleted: true,
        files: workspaceStore.listCinFrmFiles(),
        timeline: workspaceStore.getStudyTimeline(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
    }
  });

  app.get('/api/study/timeline', (_req, res) => {
    res.json(workspaceStore.getStudyTimeline());
  });

  app.post('/api/study/compare', (req, res) => {
    try {
      const fileA = typeof req.body?.fileA === 'string' ? req.body.fileA : '';
      const fileB = typeof req.body?.fileB === 'string' ? req.body.fileB : '';
      const report = workspaceStore.compareFiles(fileA, fileB);
      if (!report) {
        res.status(404).json({ error: 'One or both files were not found.' });
        return;
      }
      res.json(report);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Compare failed' });
    }
  });

  // Direct MCP tool runner helper for UI debugging
  app.post('/api/mcp/call', (req, res) => {
    const toolName = typeof req.body?.name === 'string' ? req.body.name : '';
    const args = req.body?.arguments && typeof req.body.arguments === 'object' ? req.body.arguments : {};
    const started = performance.now();
    const result = executeMcpTool(workspaceStore, toolName, args);
    const durationMs = Math.round((performance.now() - started) * 10) / 10;
    res.status(result.isError ? 400 : 200).json({
      toolName,
      durationMs,
      ...result,
    });
  });

  // Gemini + MCP Analyst Endpoint
  app.post('/api/gemini/chat', async (req, res) => {
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      if (!prompt || prompt.length > 4000) {
        res.status(400).json({ error: 'Prompt must be between 1 and 4000 characters.' });
        return;
      }
      const focusedFilename =
        typeof req.body?.focusedFilename === 'string' && req.body.focusedFilename.trim()
          ? sanitizeFilename(req.body.focusedFilename)
          : undefined;
      const history: GeminiChatMessage[] = Array.isArray(req.body?.history)
        ? req.body.history
            .filter(
              (m: unknown): m is GeminiChatMessage =>
                Boolean(m) &&
                typeof m === 'object' &&
                ((m as GeminiChatMessage).role === 'user' || (m as GeminiChatMessage).role === 'assistant') &&
                typeof (m as GeminiChatMessage).text === 'string',
            )
            .slice(-10)
        : [];

      const response = await runGeminiMcpChat(workspaceStore, prompt, history, focusedFilename);
      res.json(response);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gemini request failed.';
      res.status(502).json({ error: message });
    }
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  const port = Number.parseInt(process.env.PORT || '3000', 10);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Project CIN/FRM Viewer listening on http://0.0.0.0:${port}`);
  });
}

// Only bind listener when executed directly (allows tests to import createApp without port conflicts)
const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}
