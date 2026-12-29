import {
  analyzeStudyCollection,
  compareCinFrmFiles,
  decodeKodakCineonToRgba,
  decodeRawRasterToRgba,
  formatHexDump,
  parseCinFrmFile,
  type FileComparisonReport,
  type StudyTimelineReport,
} from './cinFrmParser';
import {
  buildSampleBinaryCineContainer,
  buildSampleKodakCineonFile,
  encodeRgbaToPng,
} from './binaryMedia';
import { BUNDLED_DRIVE_SAMPLES } from './bundledSamples';
import type {
  HexDumpData,
  McpToolTraceItem,
  StoredFileOrigin,
  WorkspaceFileItem,
} from '../types/api';

interface ClientEntry {
  filename: string;
  bytes: Uint8Array;
  origin: StoredFileOrigin;
  uploadedAt: string;
  isCompanionMedia: boolean;
  mimeType: string;
}

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const CIN_FRM_EXTS = new Set(['CIN', 'FRM']);
const COMPANION_MIME_MAP: Record<string, string> = {
  PNG: 'image/png',
  JPG: 'image/jpeg',
  JPEG: 'image/jpeg',
  BMP: 'image/bmp',
  WEBP: 'image/webp',
};

function getExt(filename: string): string {
  const m = /\.([^.]+)$/.exec(filename);
  return m ? m[1].toUpperCase() : '';
}

function getStem(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').toUpperCase();
}

function sanitizeClientFilename(rawName: string): string {
  const trimmed = rawName.trim();
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.includes('\0')
  ) {
    throw new Error('Invalid filename.');
  }
  if (trimmed.length > 128 || !/^[A-Za-z0-9._ -]+$/.test(trimmed)) {
    throw new Error('Filename contains unsupported characters.');
  }
  return trimmed;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const CLIENT_MCP_TOOLS = [
  {
    name: 'list_cin_frm_files',
    description:
      'List all .CIN and .FRM files currently loaded in the browser workspace with format classification, file size, capture timestamp, exam preset, and integrity status.',
    inputSchema: {
      type: 'object',
      properties: {
        extensionFilter: { type: 'string', enum: ['ALL', 'CIN', 'FRM'] },
        examCodeFilter: { type: 'string' },
      },
    },
  },
  {
    name: 'inspect_cin_frm_file',
    description:
      'Parse and inspect a specific .CIN or .FRM file by filename, returning Mindray manifest fields, Cineon header, embedded frames, CRC-32, entropy, and integrity checks.',
    inputSchema: {
      type: 'object',
      properties: { filename: { type: 'string' } },
      required: ['filename'],
    },
  },
  {
    name: 'read_file_hex',
    description: 'Read a structured hex and ASCII byte dump at any byte offset (up to 4096 bytes).',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string' },
        offset: { type: 'integer' },
        length: { type: 'integer' },
      },
      required: ['filename'],
    },
  },
  {
    name: 'extract_frame_preview',
    description:
      'Extract a visual frame from a pixel-bearing .CIN/.FRM file or linked companion image as a PNG/JPEG/BMP MCP image block.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string' },
        frameIndex: { type: 'integer' },
        width: { type: 'integer' },
        height: { type: 'integer' },
        offset: { type: 'integer' },
        pixelFormat: { type: 'string', enum: ['gray8', 'gray16le', 'rgb24', 'rgba32'] },
      },
      required: ['filename'],
    },
  },
  {
    name: 'analyze_study_timeline',
    description:
      'Group all workspace .CIN and .FRM files by exam preset, compute capture intervals, and identify missing sequence numbers.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'compare_cin_frm_files',
    description: 'Compare two .CIN or .FRM files structurally and byte-for-byte.',
    inputSchema: {
      type: 'object',
      properties: {
        fileA: { type: 'string' },
        fileB: { type: 'string' },
      },
      required: ['fileA', 'fileB'],
    },
  },
];

export class BrowserCinFrmWorkspace {
  private entries = new Map<string, ClientEntry>();

  constructor() {
    this.resetToSamples();
  }

  public resetToSamples(): number {
    this.entries.clear();
    const enc = new TextEncoder();
    const now = new Date().toISOString();
    for (const s of BUNDLED_DRIVE_SAMPLES) {
      this.entries.set(s.filename, {
        filename: s.filename,
        bytes: enc.encode(s.rawContent),
        origin: 'drive-sample',
        uploadedAt: now,
        isCompanionMedia: false,
        mimeType: 'application/octet-stream',
      });
    }
    return this.entries.size;
  }

  public addFile(rawFilename: string, bytes: Uint8Array, origin: StoredFileOrigin = 'uploaded') {
    const filename = sanitizeClientFilename(rawFilename);
    if (bytes.byteLength > MAX_FILE_BYTES) {
      throw new Error(`File "${filename}" exceeds the 25 MB limit.`);
    }
    const ext = getExt(filename);
    const isCompanion = Boolean(COMPANION_MIME_MAP[ext]);
    if (!CIN_FRM_EXTS.has(ext) && !isCompanion) {
      throw new Error(
        `Unsupported extension ".${ext}". Open .CIN, .FRM, or companion .PNG/.JPG/.BMP files.`,
      );
    }
    this.entries.set(filename, {
      filename,
      bytes,
      origin,
      uploadedAt: new Date().toISOString(),
      isCompanionMedia: isCompanion,
      mimeType: COMPANION_MIME_MAP[ext] ?? 'application/octet-stream',
    });
  }

  public addSyntheticSpecimens(): void {
    this.addFile('DEMO_PHANTOM_CINEON.CIN', buildSampleKodakCineonFile(192, 144), 'synthetic-demo');
    this.addFile(
      'DEMO_ULTRASOUND_LOOP_SMP.CIN',
      buildSampleBinaryCineContainer(6, 192, 144),
      'synthetic-demo',
    );
  }

  public deleteFile(rawFilename: string): boolean {
    const filename = sanitizeClientFilename(rawFilename);
    return this.entries.delete(filename);
  }

  private findCompanion(filename: string): ClientEntry | null {
    const stem = getStem(filename);
    for (const entry of this.entries.values()) {
      if (entry.isCompanionMedia && getStem(entry.filename) === stem) {
        return entry;
      }
    }
    return null;
  }

  public listFiles(): WorkspaceFileItem[] {
    const out: WorkspaceFileItem[] = [];
    for (const entry of this.entries.values()) {
      if (entry.isCompanionMedia) continue;
      const companion = this.findCompanion(entry.filename);
      const parsed = parseCinFrmFile(entry.filename, entry.bytes, companion?.filename ?? null);
      out.push({
        ...parsed,
        origin: entry.origin,
        uploadedAt: entry.uploadedAt,
      });
    }
    return out.sort((a, b) => a.filename.localeCompare(b.filename));
  }

  public inspectFile(filename: string): WorkspaceFileItem | null {
    const entry = this.entries.get(filename);
    if (!entry || entry.isCompanionMedia) return null;
    const companion = this.findCompanion(filename);
    return {
      ...parseCinFrmFile(entry.filename, entry.bytes, companion?.filename ?? null),
      origin: entry.origin,
      uploadedAt: entry.uploadedAt,
    };
  }

  public readHex(filename: string, offset = 0, length = 512): HexDumpData | null {
    const entry = this.entries.get(filename);
    if (!entry) return null;
    return formatHexDump(entry.bytes, offset, Math.max(1, Math.min(length, 4096)));
  }

  public getRawBytes(filename: string): Uint8Array | null {
    return this.entries.get(filename)?.bytes ?? null;
  }

  public getTimeline(): StudyTimelineReport {
    return analyzeStudyCollection(this.listFiles());
  }

  public compareFiles(fileA: string, fileB: string): FileComparisonReport | null {
    const a = this.entries.get(fileA);
    const b = this.entries.get(fileB);
    const metaA = this.inspectFile(fileA);
    const metaB = this.inspectFile(fileB);
    if (!a || !b || !metaA || !metaB) return null;
    return compareCinFrmFiles(metaA, a.bytes, metaB, b.bytes);
  }

  public extractFrame(
    filename: string,
    frameIndex = 0,
    rawOptions?: {
      offset?: number;
      width?: number;
      height?: number;
      pixelFormat?: 'gray8' | 'gray16le' | 'rgb24' | 'rgba32';
    },
  ): {
    mimeType: string;
    bytes: Uint8Array;
    width: number | null;
    height: number | null;
    frameIndex: number;
    totalFrames: number;
    source: string;
  } | null {
    const entry = this.entries.get(filename);
    if (!entry) return null;
    const companion = this.findCompanion(filename);
    const meta = parseCinFrmFile(entry.filename, entry.bytes, companion?.filename ?? null);

    if (meta.formatKind === 'mindray-manifest') {
      if (companion) {
        return {
          mimeType: companion.mimeType,
          bytes: companion.bytes,
          width: null,
          height: null,
          frameIndex: 0,
          totalFrames: 1,
          source: `companion:${companion.filename}`,
        };
      }
      return null;
    }

    if (meta.formatKind === 'kodak-cineon' && meta.cineon) {
      const rgba = decodeKodakCineonToRgba(entry.bytes, meta.cineon);
      const png = encodeRgbaToPng(rgba, meta.cineon.width, meta.cineon.height);
      return {
        mimeType: 'image/png',
        bytes: png,
        width: meta.cineon.width,
        height: meta.cineon.height,
        frameIndex: 0,
        totalFrames: 1,
        source: 'kodak-cineon',
      };
    }

    if (meta.formatKind === 'mindray-binary-embedded' && meta.embeddedFrames.length > 0) {
      const safeIdx = Math.max(0, Math.min(frameIndex, meta.embeddedFrames.length - 1));
      const frame = meta.embeddedFrames[safeIdx];
      return {
        mimeType: frame.mimeType,
        bytes: entry.bytes.subarray(frame.offset, frame.offset + frame.length),
        width: frame.width,
        height: frame.height,
        frameIndex: safeIdx,
        totalFrames: meta.embeddedFrames.length,
        source: 'embedded-frame',
      };
    }

    const cand = meta.rasterCandidates[0];
    const width = Math.max(8, Math.min(rawOptions?.width ?? cand?.width ?? 128, 2048));
    const height = Math.max(8, Math.min(rawOptions?.height ?? cand?.height ?? 128, 2048));
    const pixelFormat = rawOptions?.pixelFormat ?? cand?.pixelFormat ?? 'gray8';
    const bpp = pixelFormat === 'gray8' ? 1 : pixelFormat === 'gray16le' ? 2 : pixelFormat === 'rgb24' ? 3 : 4;
    const baseOffset = rawOptions?.offset ?? cand?.headerOffset ?? 0;
    const frameOffset = baseOffset + Math.max(0, frameIndex) * width * height * bpp;
    if (frameOffset >= entry.bytes.length) return null;

    const rgba = decodeRawRasterToRgba(entry.bytes, {
      offset: frameOffset,
      width,
      height,
      pixelFormat,
    });
    const png = encodeRgbaToPng(rgba, width, height);
    return {
      mimeType: 'image/png',
      bytes: png,
      width,
      height,
      frameIndex,
      totalFrames: Math.max(1, Math.floor((entry.bytes.length - baseOffset) / (width * height * bpp))),
      source: `raw-raster:${pixelFormat}`,
    };
  }

  public executeMcpTool(
    toolName: string,
    args: Record<string, unknown> = {},
  ): { text: string; structured: unknown; image?: { mimeType: string; base64: string }; isError?: boolean } {
    if (toolName === 'list_cin_frm_files') {
      const extFilter = typeof args.extensionFilter === 'string' ? args.extensionFilter.toUpperCase() : 'ALL';
      const examFilter = typeof args.examCodeFilter === 'string' ? args.examCodeFilter.toUpperCase() : '';
      let files = this.listFiles();
      if (extFilter === 'CIN' || extFilter === 'FRM') {
        files = files.filter((f) => f.extension === extFilter);
      }
      if (examFilter) {
        files = files.filter((f) => f.manifest?.examCode?.toUpperCase() === examFilter);
      }
      const structured = {
        count: files.length,
        files: files.map((f) => ({
          filename: f.filename,
          extension: f.extension,
          sizeBytes: f.sizeBytes,
          formatKind: f.formatKind,
          mediaKind: f.mediaKind,
          hasPixelData: f.hasPixelData,
          frameCount: f.frameCount,
          captureTimestamp: f.manifest?.captureDateDisplay ?? f.cineon?.creationDate ?? null,
          sequenceNumber: f.manifest?.sequenceNumber ?? null,
          examCode: f.manifest?.examCode ?? null,
          examName: f.manifest?.examName ?? null,
          companionFilename: f.companionFilename,
          crc32Hex: f.crc32Hex,
        })),
      };
      return { text: JSON.stringify(structured, null, 2), structured };
    }

    if (toolName === 'inspect_cin_frm_file') {
      const filename = String(args.filename ?? '');
      const meta = this.inspectFile(filename);
      if (!meta) {
        return {
          text: JSON.stringify({ error: `File "${filename}" not found.` }),
          structured: { error: `File "${filename}" not found.` },
          isError: true,
        };
      }
      return { text: JSON.stringify(meta, null, 2), structured: meta };
    }

    if (toolName === 'read_file_hex') {
      const filename = String(args.filename ?? '');
      const offset = typeof args.offset === 'number' ? Math.max(0, Math.floor(args.offset)) : 0;
      const length = typeof args.length === 'number' ? Math.max(1, Math.min(Math.floor(args.length), 4096)) : 256;
      const dump = this.readHex(filename, offset, length);
      if (!dump) {
        return {
          text: JSON.stringify({ error: `File "${filename}" not found.` }),
          structured: { error: `File "${filename}" not found.` },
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
      const meta = this.inspectFile(filename);
      if (!meta) {
        return {
          text: JSON.stringify({ error: `File "${filename}" not found.` }),
          structured: { error: `File "${filename}" not found.` },
          isError: true,
        };
      }
      const pf =
        args.pixelFormat === 'gray8' ||
        args.pixelFormat === 'gray16le' ||
        args.pixelFormat === 'rgb24' ||
        args.pixelFormat === 'rgba32'
          ? args.pixelFormat
          : undefined;
      const frame = this.extractFrame(filename, frameIndex, {
        width: typeof args.width === 'number' ? args.width : undefined,
        height: typeof args.height === 'number' ? args.height : undefined,
        offset: typeof args.offset === 'number' ? args.offset : undefined,
        pixelFormat: pf,
      });
      if (!frame) {
        const structured = {
          filename,
          hasPixelData: false,
          formatKind: meta.formatKind,
          reason:
            meta.formatKind === 'mindray-manifest'
              ? `File "${filename}" is a 26-byte Mindray study index stub referencing "${meta.manifest?.assetId}". Attach a companion image or open a binary .CIN/.FRM file to render pixels.`
              : `No decodable pixel frame found at index ${frameIndex}.`,
        };
        return { text: JSON.stringify(structured, null, 2), structured };
      }
      const base64 = uint8ToBase64(frame.bytes);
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
      const report = this.getTimeline();
      return { text: JSON.stringify(report, null, 2), structured: report };
    }

    if (toolName === 'compare_cin_frm_files') {
      const fileA = String(args.fileA ?? '');
      const fileB = String(args.fileB ?? '');
      const diff = this.compareFiles(fileA, fileB);
      if (!diff) {
        return {
          text: JSON.stringify({ error: `Could not compare "${fileA}" and "${fileB}".` }),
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
  }

  /**
   * Handle standard MCP JSON-RPC 2.0 requests directly in the browser on GitHub Pages.
   */
  public handleJsonRpc(rpc: {
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
  }): Record<string, unknown> {
    const id = rpc.id ?? null;
    const method = rpc.method ?? '';
    const params = rpc.params ?? {};

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: {
            name: 'project-cin-frm-viewer-browser-mcp',
            version: '1.0.0',
          },
        },
      };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: CLIENT_MCP_TOOLS } };
    }

    if (method === 'tools/call') {
      const name = String(params.name ?? '');
      const args = (params.arguments && typeof params.arguments === 'object'
        ? params.arguments
        : {}) as Record<string, unknown>;
      const res = this.executeMcpTool(name, args);
      const content: Array<Record<string, unknown>> = [{ type: 'text', text: res.text }];
      if (res.image) {
        content.push({
          type: 'image',
          data: res.image.base64,
          mimeType: res.image.mimeType,
        });
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content,
          isError: Boolean(res.isError),
        },
      };
    }

    if (method === 'resources/list') {
      const files = this.listFiles();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: 'cin-frm://workspace/manifest',
              name: 'Workspace Manifest',
              mimeType: 'application/json',
            },
            ...files.map((f) => ({
              uri: `cin-frm://file/${encodeURIComponent(f.filename)}`,
              name: f.filename,
              mimeType: 'application/json',
            })),
          ],
        },
      };
    }

    if (method === 'resources/read') {
      const uri = String(params.uri ?? '');
      if (uri === 'cin-frm://workspace/manifest') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(
                  { files: this.listFiles(), timeline: this.getTimeline() },
                  null,
                  2,
                ),
              },
            ],
          },
        };
      }
      if (uri.startsWith('cin-frm://file/')) {
        const decoded = decodeURIComponent(uri.slice('cin-frm://file/'.length));
        const inspected = this.inspectFile(decoded);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(inspected ?? { error: `File "${decoded}" not found.` }, null, 2),
              },
            ],
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown resource URI: ${uri}` },
      };
    }

    if (method === 'prompts/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          prompts: [
            {
              name: 'audit_ultrasound_study',
              description:
                'Inspect all workspace CIN/FRM files, timeline intervals, missing sequences, and payload completeness.',
            },
            {
              name: 'diagnose_file_format',
              description: 'Deep binary and structural inspection of one CIN or FRM file.',
              arguments: [{ name: 'filename', required: true }],
            },
          ],
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  /**
   * Deterministic in-browser MCP audit pipeline for static GitHub Pages mode (when no Gemini backend server is connected).
   * Never hallucinates LLM output; executes real MCP tools and formats exact empirical results.
   */
  public runLocalMcpDiagnostic(
    prompt: string,
    focusedFilename?: string,
  ): {
    answer: string;
    toolTrace: McpToolTraceItem[];
    extractedImages: Array<{ filename: string; frameIndex: number; mimeType: string; dataUrl: string }>;
  } {
    const toolTrace: McpToolTraceItem[] = [];
    const extractedImages: Array<{ filename: string; frameIndex: number; mimeType: string; dataUrl: string }> = [];

    const runTool = (toolName: string, args: Record<string, unknown>) => {
      const started = performance.now();
      const res = this.executeMcpTool(toolName, args);
      const durationMs = Math.round((performance.now() - started) * 10) / 10;
      toolTrace.push({
        id: `local-${Date.now()}-${toolTrace.length}`,
        toolName,
        arguments: args,
        ok: !res.isError,
        durationMs,
        hasImage: Boolean(res.image),
        resultPreview: res.text.slice(0, 800),
        structured: res.structured,
      });
      if (res.image) {
        const fname = String(args.filename ?? 'frame');
        const fidx = typeof args.frameIndex === 'number' ? args.frameIndex : 0;
        extractedImages.push({
          filename: fname,
          frameIndex: fidx,
          mimeType: res.image.mimeType,
          dataUrl: `data:${res.image.mimeType};base64,${res.image.base64}`,
        });
      }
      return res;
    };

    const files = this.listFiles();
    const mentionedFiles = files
      .map((f) => f.filename)
      .filter((name) => prompt.toLowerCase().includes(name.toLowerCase()));

    const lower = prompt.toLowerCase();
    const sections: string[] = [
      'Running in Static GitHub Pages Mode (In-Browser MCP Engine — deterministic tool execution; connect a live backend URL or run `npm run dev` for Gemini LLM synthesis).',
    ];

    // Compare two files if user mentioned 2 files or asked to compare
    if (mentionedFiles.length >= 2 || lower.includes('so sánh') || lower.includes('compare')) {
      const fA = mentionedFiles[0] ?? files[0]?.filename;
      const fB = mentionedFiles[1] ?? files[1]?.filename;
      if (fA && fB) {
        const cmp = runTool('compare_cin_frm_files', { fileA: fA, fileB: fB });
        runTool('read_file_hex', { filename: fA, offset: 0, length: 64 });
        runTool('read_file_hex', { filename: fB, offset: 0, length: 64 });
        const d = cmp.structured as FileComparisonReport;
        sections.push(
          `Comparison: ${d.fileA} vs ${d.fileB}\n` +
            `- Differing bytes: ${d.differingByteCount} (first diff at offset ${d.firstDiffOffset !== null ? `0x${d.firstDiffOffset.toString(16).toUpperCase()}` : 'none'})\n` +
            `- Timestamp delta: ${d.timestampDeltaSeconds !== null ? `${d.timestampDeltaSeconds}s` : 'N/A'}\n` +
            d.differences.map((x) => `  · ${x.field}: ${x.valueA} -> ${x.valueB}`).join('\n'),
        );
      }
    } else if (
      mentionedFiles.length === 1 ||
      (focusedFilename && (lower.includes('file') || lower.includes('hex') || lower.includes('frame') || lower.includes('khung hình')))
    ) {
      const target = mentionedFiles[0] ?? focusedFilename ?? files[0]?.filename;
      if (target) {
        const inspected = runTool('inspect_cin_frm_file', { filename: target });
        runTool('read_file_hex', { filename: target, offset: 0, length: 64 });
        const preview = runTool('extract_frame_preview', { filename: target, frameIndex: 0 });
        const meta = inspected.structured as WorkspaceFileItem;
        sections.push(
          `File Inspection: ${meta.filename}\n` +
            `- Format: ${meta.formatLabel} (${meta.sizeBytes} bytes, CRC-32 ${meta.crc32Hex}, entropy ${meta.entropyBitsPerByte} b/B)\n` +
            (meta.manifest
              ? `- Mindray Manifest: Type ${meta.manifest.recordTypeCode} (${meta.manifest.recordTypeLabel}), Asset ID ${meta.manifest.assetId}, Timestamp ${meta.manifest.captureDateDisplay ?? 'N/A'}, Seq #${meta.manifest.sequenceRaw ?? 'N/A'}, Exam ${meta.manifest.examCode} (${meta.manifest.examName})\n`
              : '') +
            `- Pixel payload: ${preview.image ? `Extracted frame #0 (${preview.image.mimeType})` : 'No embedded pixels (index/pointer stub only)'}`,
        );
      }
    } else {
      runTool('list_cin_frm_files', { extensionFilter: 'ALL' });
      const timelineRes = runTool('analyze_study_timeline', {});
      const tl = timelineRes.structured as StudyTimelineReport;

      // Also extract first pixel-bearing file if any exists
      const pixelFile = files.find((f) => f.hasPixelData);
      if (pixelFile) {
        runTool('extract_frame_preview', { filename: pixelFile.filename, frameIndex: 0 });
      }

      const sessionLines = tl.sessions.map(
        (s) =>
          `  · ${s.examCode} (${s.examName}): ${s.fileCount} files (${s.frmCount} FRM, ${s.cinCount} CIN), span ${s.durationSeconds}s, missing sequences: ${
            s.missingSequences.length > 0
              ? s.missingSequences.map((n) => `#${String(n).padStart(4, '0')}`).join(', ')
              : 'none'
          }`,
      );
      sections.push(
        `Study Timeline Audit (${tl.totalFiles} files: ${tl.frmCount} FRM, ${tl.cinCount} CIN)\n` +
          `- Pixel-bearing files: ${tl.pixelBearingCount} / ${tl.totalFiles} (${tl.manifestOnlyCount} Mindray 26-byte manifest stubs)\n` +
          `- Exam Sessions:\n${sessionLines.join('\n')}`,
      );
    }

    return {
      answer: sections.join('\n\n'),
      toolTrace,
      extractedImages,
    };
  }
}

export const browserWorkspace = new BrowserCinFrmWorkspace();
