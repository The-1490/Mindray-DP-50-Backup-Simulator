import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createDp50McpServer } from './dp50McpServer';

async function main() {
  const server = createDp50McpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('Failed to start Mindray DP-50 MCP stdio server:', err);
  process.exit(1);
});
