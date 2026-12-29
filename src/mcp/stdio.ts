import path from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WorkspaceFileStore } from '../server/fileStore.ts';
import { createCinFrmMcpServer } from './mcpServer.ts';

async function main() {
  const customDir = process.env.CIN_FRM_DIR
    ? path.resolve(process.env.CIN_FRM_DIR)
    : path.resolve(process.cwd(), 'samples');

  const store = new WorkspaceFileStore(customDir);
  const server = createCinFrmMcpServer(store);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('Failed to start CIN/FRM MCP stdio server:', err);
  process.exit(1);
});
