import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { WorkspaceFileStore } from '../server/fileStore.ts';

export interface McpToolExecutionResult {
  text: string;
  structured: unknown;
  image?: {
    mimeType: string;
    base64: string;
  };
  isError?: boolean;
}

export const MCP_TOOL_CATALOG = [
  {
    name: 'list_cin_frm_files',
    description:
      'List all .CIN and .FRM files currently loaded in the workspace with format classification, file size, capture timestamp, exam preset, frame count, and integrity status.',
    parameters: {
      type: 'object' as const,
      properties: {
        extensionFilter: {
          type: 'string',
          description: 'Optional filter: "CIN", "FRM", or "ALL".',
        },
        examCodeFilter: {
          type: 'string',
          description: 'Optional Mindray exam preset filter such as "SMP" or "ABD".',
        },
      },
    },
  },
  {
    name: 'inspect_cin_frm_file',
    description:
      'Parse and inspect a specific .CIN or .FRM file by filename, returning decoded Mindray manifest fields, Kodak Cineon header, embedded image frames, ASCII strings, CRC-32 checksum, entropy, and integrity diagnostics.',
    parameters: {
      type: 'object' as const,
      properties: {
        filename: {
          type: 'string',
          description: 'Exact filename in the workspace (e.g., "202612191037150001SMP.FRM").',
        },
      },
      required: ['filename'],
    },
  },
  {
    name: 'read_file_hex',
    description:
      'Read a structured hex and ASCII byte dump of a .CIN or .FRM file starting at a byte offset (up to 4096 bytes per call).',
    parameters: {
      type: 'object' as const,
      properties: {
        filename: {
          type: 'string',
          description: 'Exact filename in the workspace.',
        },
        offset: {
          type: 'integer',
          description: 'Starting byte offset (default 0).',
        },
        length: {
          type: 'integer',
          description: 'Number of bytes to dump (default 256, max 4096).',
        },
      },
      required: ['filename'],
    },
  },
  {
    name: 'extract_frame_preview',
    description:
      'Extract a visual frame from a pixel-bearing .CIN/.FRM file (Kodak Cineon, embedded JPEG/PNG/BMP container, linked companion image, or raw binary raster) as an image preview for visual inspection.',
    parameters: {
      type: 'object' as const,
      properties: {
        filename: {
          type: 'string',
          description: 'Exact filename in the workspace.',
        },
        frameIndex: {
          type: 'integer',
          description: 'Zero-based frame index for multi-frame .CIN cine loops (default 0).',
        },
        width: {
          type: 'integer',
          description: 'Optional width override for raw binary raster decoding.',
        },
        height: {
          type: 'integer',
          description: 'Optional height override for raw binary raster decoding.',
        },
        offset: {
          type: 'integer',
          description: 'Optional header byte offset override for raw binary raster decoding.',
        },
        pixelFormat: {
          type: 'string',
          description: 'Optional pixel format for raw raster decoding: gray8, gray16le, rgb24, or rgba32.',
        },
      },
      required: ['filename'],
    },
  },
  {
    name: 'analyze_study_timeline',
    description:
      'Analyze all loaded .CIN and .FRM files together as a clinical/acquisition study: groups by exam preset (e.g., SMP vs ABD), builds chronological timeline, computes capture intervals, and flags missing sequence numbers.',
    parameters: {
      type: 'object' as const,
      properties: {},
    },
  },
  {
    name: 'compare_cin_frm_files',
    description:
      'Compare two .CIN or .FRM files structurally and byte-for-byte, reporting header differences, timestamp delta, differing byte count, and first differing offset.',
    parameters: {
      type: 'object' as const,
      properties: {
        fileA: {
          type: 'string',
          description: 'First filename to compare.',
        },
        fileB: {
          type: 'string',
          description: 'Second filename to compare.',
        },
      },
      required: ['fileA', 'fileB'],
    },
  },
];

export function executeMcpTool(
  store: WorkspaceFileStore,
  toolName: string,
  args: Record<string, unknown> = {},
): McpToolExecutionResult {
  try {
    if (toolName === 'list_cin_frm_files') {
      const extFilter = typeof args.extensionFilter === 'string' ? args.extensionFilter.toUpperCase() : 'ALL';
      const examFilter = typeof args.examCodeFilter === 'string' ? args.examCodeFilter.toUpperCase() : '';
      let files = store.listCinFrmFiles();
      if (extFilter === 'CIN' || extFilter === 'FRM') {
        files = files.filter((f) => f.extension === extFilter);
      }
      if (examFilter) {
        files = files.filter((f) => f.manifest?.examCode?.toUpperCase() === examFilter);
      }
      const summary = files.map((f) => ({
        filename: f.filename,
        extension: f.extension,
        sizeBytes: f.sizeBytes,
        formatKind: f.formatKind,
        formatLabel: f.formatLabel,
        mediaKind: f.mediaKind,
        hasPixelData: f.hasPixelData,
        frameCount: f.frameCount,
        captureTimestamp: f.manifest?.captureDateDisplay ?? f.cineon?.creationDate ?? null,
        sequenceNumber: f.manifest?.sequenceNumber ?? null,
        examCode: f.manifest?.examCode ?? null,
        examName: f.manifest?.examName ?? null,
        companionFilename: f.companionFilename,
        crc32Hex: f.crc32Hex,
        origin: f.origin,
      }));
      const structured = { count: summary.length, files: summary };
      return { text: JSON.stringify(structured, null, 2), structured };
    }

    if (toolName === 'inspect_cin_frm_file') {
      const filename = String(args.filename ?? '');
      const meta = store.inspectFile(filename);
      if (!meta) {
        return {
          text: JSON.stringify({ error: `File "${filename}" was not found in the workspace.` }),
          structured: { error: `File "${filename}" was not found.` },
          isError: true,
        };
      }
      return { text: JSON.stringify(meta, null, 2), structured: meta };
    }

    if (toolName === 'read_file_hex') {
      const filename = String(args.filename ?? '');
      const offset = typeof args.offset === 'number' ? Math.max(0, Math.floor(args.offset)) : 0;
      const length = typeof args.length === 'number' ? Math.max(1, Math.min(Math.floor(args.length), 4096)) : 256;
      const dump = store.readHex(filename, offset, length);
      if (!dump) {
        return {
          text: JSON.stringify({ error: `File "${filename}" was not found in the workspace.` }),
          structured: { error: `File "${filename}" was not found.` },
          isError: true,
        };
      }
      return {
        text: `Hex dump for ${filename} (offset=${dump.offset}, length=${dump.length}, total=${dump.totalBytes} bytes):\n\n${dump.text}`,
        structured: dump,
      };
    }

    if (toolName === 'extract_frame_preview') {
      const filename = String(args.filename ?? '');
      const frameIndex = typeof args.frameIndex === 'number' ? Math.max(0, Math.floor(args.frameIndex)) : 0;
      const meta = store.inspectFile(filename);
      if (!meta) {
        return {
          text: JSON.stringify({ error: `File "${filename}" was not found.` }),
          structured: { error: `File "${filename}" was not found.` },
          isError: true,
        };
      }

      const pixelFormatArg =
        args.pixelFormat === 'gray8' ||
        args.pixelFormat === 'gray16le' ||
        args.pixelFormat === 'rgb24' ||
        args.pixelFormat === 'rgba32'
          ? args.pixelFormat
          : undefined;

      const frame = store.extractFrameImage(filename, frameIndex, {
        width: typeof args.width === 'number' ? args.width : undefined,
        height: typeof args.height === 'number' ? args.height : undefined,
        offset: typeof args.offset === 'number' ? args.offset : undefined,
        pixelFormat: pixelFormatArg,
      });

      if (!frame) {
        const structured = {
          filename,
          hasPixelData: false,
          formatKind: meta.formatKind,
          reason:
            meta.formatKind === 'mindray-manifest'
              ? `File "${filename}" is a 26-byte Mindray study index/pointer stub referencing asset "${meta.manifest?.assetId}". It stores metadata only and contains no embedded ultrasound pixels unless a companion image is uploaded.`
              : `No decodable pixel frame found at index ${frameIndex}.`,
        };
        return { text: JSON.stringify(structured, null, 2), structured };
      }

      const base64 = Buffer.from(frame.bytes).toString('base64');
      const structured = {
        filename,
        hasPixelData: true,
        mimeType: frame.mimeType,
        width: frame.width,
        height: frame.height,
        frameIndex: frame.frameIndex,
        totalFrames: frame.totalFrames,
        source: frame.source,
        encodedByteLength: frame.bytes.byteLength,
      };
      return {
        text: JSON.stringify(structured, null, 2),
        structured,
        image: { mimeType: frame.mimeType, base64 },
      };
    }

    if (toolName === 'analyze_study_timeline') {
      const report = store.getStudyTimeline();
      return { text: JSON.stringify(report, null, 2), structured: report };
    }

    if (toolName === 'compare_cin_frm_files') {
      const fileA = String(args.fileA ?? '');
      const fileB = String(args.fileB ?? '');
      const diff = store.compareFiles(fileA, fileB);
      if (!diff) {
        return {
          text: JSON.stringify({ error: `Could not compare "${fileA}" and "${fileB}". Ensure both files exist.` }),
          structured: { error: 'One or both files were not found.' },
          isError: true,
        };
      }
      return { text: JSON.stringify(diff, null, 2), structured: diff };
    }

    return {
      text: JSON.stringify({ error: `Unknown MCP tool: ${toolName}` }),
      structured: { error: `Unknown MCP tool: ${toolName}` },
      isError: true,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unexpected MCP tool error';
    return {
      text: JSON.stringify({ error: msg }),
      structured: { error: msg },
      isError: true,
    };
  }
}

function toMcpResponse(result: McpToolExecutionResult) {
  const content: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; data: string; mimeType: string }
  > = [{ type: 'text', text: result.text }];

  if (result.image) {
    content.push({
      type: 'image',
      data: result.image.base64,
      mimeType: result.image.mimeType,
    });
  }

  return {
    content,
    isError: Boolean(result.isError),
  };
}

export function createCinFrmMcpServer(store: WorkspaceFileStore): McpServer {
  const server = new McpServer({
    name: 'project-cin-frm-viewer',
    version: '1.0.0',
  });

  server.registerTool(
    'list_cin_frm_files',
    {
      title: 'List CIN/FRM Files',
      description: MCP_TOOL_CATALOG[0].description,
      inputSchema: {
        extensionFilter: z.enum(['ALL', 'CIN', 'FRM']).optional(),
        examCodeFilter: z.string().max(16).optional(),
      },
    },
    async (args) => toMcpResponse(executeMcpTool(store, 'list_cin_frm_files', args)),
  );

  server.registerTool(
    'inspect_cin_frm_file',
    {
      title: 'Inspect CIN/FRM File',
      description: MCP_TOOL_CATALOG[1].description,
      inputSchema: {
        filename: z.string().min(1).max(128),
      },
    },
    async (args) => toMcpResponse(executeMcpTool(store, 'inspect_cin_frm_file', args)),
  );

  server.registerTool(
    'read_file_hex',
    {
      title: 'Read File Hex Dump',
      description: MCP_TOOL_CATALOG[2].description,
      inputSchema: {
        filename: z.string().min(1).max(128),
        offset: z.number().int().min(0).optional(),
        length: z.number().int().min(1).max(4096).optional(),
      },
    },
    async (args) => toMcpResponse(executeMcpTool(store, 'read_file_hex', args)),
  );

  server.registerTool(
    'extract_frame_preview',
    {
      title: 'Extract Frame Preview',
      description: MCP_TOOL_CATALOG[3].description,
      inputSchema: {
        filename: z.string().min(1).max(128),
        frameIndex: z.number().int().min(0).optional(),
        width: z.number().int().min(8).max(2048).optional(),
        height: z.number().int().min(8).max(2048).optional(),
        offset: z.number().int().min(0).optional(),
        pixelFormat: z.enum(['gray8', 'gray16le', 'rgb24', 'rgba32']).optional(),
      },
    },
    async (args) => toMcpResponse(executeMcpTool(store, 'extract_frame_preview', args)),
  );

  server.registerTool(
    'analyze_study_timeline',
    {
      title: 'Analyze Study Timeline',
      description: MCP_TOOL_CATALOG[4].description,
      inputSchema: {},
    },
    async () => toMcpResponse(executeMcpTool(store, 'analyze_study_timeline', {})),
  );

  server.registerTool(
    'compare_cin_frm_files',
    {
      title: 'Compare CIN/FRM Files',
      description: MCP_TOOL_CATALOG[5].description,
      inputSchema: {
        fileA: z.string().min(1).max(128),
        fileB: z.string().min(1).max(128),
      },
    },
    async (args) => toMcpResponse(executeMcpTool(store, 'compare_cin_frm_files', args)),
  );

  // MCP Resources
  server.registerResource(
    'workspace-manifest',
    'cin-frm://workspace/manifest',
    {
      title: 'Workspace CIN/FRM Manifest',
      description: 'JSON inventory and study timeline of all loaded CIN and FRM files.',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              files: store.listCinFrmFiles(),
              timeline: store.getStudyTimeline(),
            },
            null,
            2,
          ),
        },
      ],
    }),
  );

  server.registerResource(
    'cin-frm-file',
    new ResourceTemplate('cin-frm://file/{filename}', {
      list: async () => ({
        resources: store.listCinFrmFiles().map((f) => ({
          uri: `cin-frm://file/${encodeURIComponent(f.filename)}`,
          name: f.filename,
          description: `${f.formatLabel} (${f.sizeBytes} bytes)`,
          mimeType: 'application/json',
        })),
      }),
    }),
    {
      title: 'CIN/FRM File Inspection Resource',
      description: 'Parsed metadata and integrity audit for a single CIN or FRM file.',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const rawName = Array.isArray(variables.filename) ? variables.filename[0] : String(variables.filename ?? '');
      const decoded = decodeURIComponent(rawName);
      const inspected = store.inspectFile(decoded);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(inspected ?? { error: `File "${decoded}" not found` }, null, 2),
          },
        ],
      };
    },
  );

  // MCP Prompts
  server.registerPrompt(
    'audit_ultrasound_study',
    {
      title: 'Audit Ultrasound CIN/FRM Study',
      description: 'Inspect all workspace CIN/FRM files, timeline intervals, missing sequences, and payload completeness.',
    },
    async () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: 'Use list_cin_frm_files and analyze_study_timeline to audit all CIN and FRM files in the workspace. Report exam presets, acquisition timeline, missing sequence indices, and whether files are pointer stubs or pixel-bearing containers.',
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    'diagnose_file_format',
    {
      title: 'Diagnose Single CIN/FRM File',
      description: 'Deep binary and structural inspection of one CIN or FRM file.',
      argsSchema: {
        filename: z.string().min(1).max(128),
      },
    },
    async ({ filename }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Inspect "${filename}" using inspect_cin_frm_file, read_file_hex, and extract_frame_preview. Explain its exact byte structure, header fields, and pixel availability.`,
          },
        },
      ],
    }),
  );

  return server;
}
