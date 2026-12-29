import { useState } from 'react';
import { Check, Copy, Play } from 'lucide-react';
import { workspaceService, type RuntimeMode } from '../lib/workspaceService';
import type { WorkspaceFileItem } from '../types/api';

interface McpConsoleViewProps {
  files: WorkspaceFileItem[];
  runtimeMode: RuntimeMode;
}

type RpcMethod =
  | 'initialize'
  | 'tools/list'
  | 'tools/call'
  | 'resources/list'
  | 'resources/read'
  | 'prompts/list';

interface McpResponseEnvelope {
  httpStatus: number;
  latencyMs: number;
  transport: string;
  requestPayload: unknown;
  responseBody: unknown;
  imageBlocks: Array<{ mimeType: string; data: string }>;
}

const TOOL_DEFAULTS: Record<string, (firstFile: string, secondFile: string) => Record<string, unknown>> = {
  list_cin_frm_files: () => ({ extensionFilter: 'ALL' }),
  inspect_cin_frm_file: (f1) => ({ filename: f1 }),
  read_file_hex: (f1) => ({ filename: f1, offset: 0, length: 64 }),
  extract_frame_preview: (f1) => ({ filename: f1, frameIndex: 0 }),
  analyze_study_timeline: () => ({}),
  compare_cin_frm_files: (f1, f2) => ({ fileA: f1, fileB: f2 }),
};

export function McpConsoleView({ files, runtimeMode }: McpConsoleViewProps) {
  const firstFile = files[0]?.filename ?? '202612191037150001SMP.FRM';
  const secondFile = files[1]?.filename ?? '202612191037160002SMP.CIN';

  const [method, setMethod] = useState<RpcMethod>('tools/call');
  const [toolName, setToolName] = useState<string>('analyze_study_timeline');
  const [resourceUri, setResourceUri] = useState<string>('cin-frm://workspace/manifest');
  const [argsJson, setArgsJson] = useState<string>('{}');
  const [customMcpUrl, setCustomMcpUrl] = useState<string>('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<McpResponseEnvelope | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';

  const geminiCliConfig = JSON.stringify(
    {
      mcpServers: {
        'cin-frm-viewer': {
          command: 'npx',
          args: ['tsx', 'src/mcp/stdio.ts'],
          env: {
            CIN_FRM_DIR: './samples',
          },
        },
      },
    },
    null,
    2,
  );

  const httpMcpConfig = JSON.stringify(
    {
      mcpServers: {
        'cin-frm-viewer-http': {
          httpUrl: `${originUrl}/mcp`,
        },
      },
    },
    null,
    2,
  );

  const handleSelectTool = (nextTool: string) => {
    setToolName(nextTool);
    const builder = TOOL_DEFAULTS[nextTool];
    setArgsJson(JSON.stringify(builder ? builder(firstFile, secondFile) : {}, null, 2));
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore clipboard denial in sandboxed iframes
    }
  };

  const handleExecute = async () => {
    setRunning(true);
    setError(null);

    try {
      let params: Record<string, unknown> = {};
      if (method === 'initialize') {
        params = {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'cin-frm-inspector-ui', version: '1.0.0' },
        };
      } else if (method === 'tools/call') {
        let parsedArgs: Record<string, unknown> = {};
        if (argsJson.trim()) {
          parsedArgs = JSON.parse(argsJson);
        }
        params = { name: toolName, arguments: parsedArgs };
      } else if (method === 'resources/read') {
        params = { uri: resourceUri };
      }

      const rpcPayload = {
        jsonrpc: '2.0' as const,
        id: Date.now(),
        method,
        params,
      };

      const res = await workspaceService.sendMcpJsonRpc(rpcPayload, customMcpUrl);

      const imageBlocks: Array<{ mimeType: string; data: string }> = [];
      const contentArr = (res.body?.result as { content?: unknown[] } | undefined)?.content;
      if (Array.isArray(contentArr)) {
        for (const blk of contentArr) {
          const b = blk as { type?: string; data?: string; mimeType?: string };
          if (b?.type === 'image' && typeof b.data === 'string' && typeof b.mimeType === 'string') {
            imageBlocks.push({ mimeType: b.mimeType, data: b.data });
          }
        }
      }

      setResult({
        httpStatus: res.httpStatus,
        latencyMs: res.latencyMs,
        transport: res.transport,
        requestPayload: rpcPayload,
        responseBody: res.body,
        imageBlocks,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MCP JSON-RPC call failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#07090E] p-6 lg:p-8">
      <div className="max-w-7xl mx-auto space-y-8">
        <div>
          <h1 className="text-2xl font-semibold text-slate-100 tracking-tight">
            Model Context Protocol (MCP) Live Console
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-3xl">
            {runtimeMode === 'server' ? (
              <>
                Send live JSON-RPC 2.0 requests directly to this server&apos;s{' '}
                <span className="font-mono text-cyan-300">POST /mcp</span> Streamable HTTP endpoint or copy the
                configuration to connect Gemini CLI, Cursor, or any external MCP host.
              </>
            ) : (
              <>
                Running statically on GitHub Pages with the built-in{' '}
                <span className="font-mono text-cyan-300">In-Browser MCP JSON-RPC Engine</span>. Test all 6 tools,
                resources, and prompts directly in the browser, or enter a remote{' '}
                <span className="font-mono text-slate-200">/mcp</span> URL below.
              </>
            )}
          </p>
        </div>

        {/* Interactive MCP Runner Split */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Request Builder */}
          <div className="lg:col-span-5 border border-slate-800 bg-[#0D121B] rounded-md p-5 flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              <div className="text-xs font-medium text-slate-300">JSON-RPC Request Builder</div>

              <div className="space-y-1.5">
                <label className="block text-xs text-slate-400">
                  Target MCP Endpoint (optional override)
                </label>
                <input
                  type="url"
                  value={customMcpUrl}
                  onChange={(e) => setCustomMcpUrl(e.target.value)}
                  placeholder={
                    runtimeMode === 'server'
                      ? 'Default: /mcp (local Express server)'
                      : 'Default: In-Browser MCP Engine (or http://localhost:3000/mcp)'
                  }
                  className="w-full bg-[#070A10] border border-slate-700 rounded px-3 py-2 text-xs font-mono text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs text-slate-400">MCP Method</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      'initialize',
                      'tools/list',
                      'tools/call',
                      'resources/list',
                      'resources/read',
                      'prompts/list',
                    ] as RpcMethod[]
                  ).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMethod(m)}
                      className={`px-2.5 py-2 text-xs font-mono rounded border transition-colors whitespace-nowrap truncate cursor-pointer ${
                        method === m
                          ? 'border-cyan-400 bg-cyan-500/15 text-cyan-200'
                          : 'border-slate-800 bg-[#080B11] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              {method === 'tools/call' && (
                <>
                  <div className="space-y-1.5">
                    <label className="block text-xs text-slate-400">MCP Tool</label>
                    <select
                      value={toolName}
                      onChange={(e) => handleSelectTool(e.target.value)}
                      className="w-full bg-[#070A10] border border-slate-700 rounded px-3 py-2 text-xs font-mono text-slate-100"
                    >
                      {Object.keys(TOOL_DEFAULTS).map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs text-slate-400">Tool Arguments (JSON)</label>
                    <textarea
                      rows={6}
                      value={argsJson}
                      onChange={(e) => setArgsJson(e.target.value)}
                      spellCheck={false}
                      className="w-full bg-[#070A10] border border-slate-700 rounded p-3 text-xs font-mono text-cyan-200 focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                </>
              )}

              {method === 'resources/read' && (
                <div className="space-y-1.5">
                  <label className="block text-xs text-slate-400">Resource URI</label>
                  <select
                    value={resourceUri}
                    onChange={(e) => setResourceUri(e.target.value)}
                    className="w-full bg-[#070A10] border border-slate-700 rounded px-3 py-2 text-xs font-mono text-slate-100"
                  >
                    <option value="cin-frm://workspace/manifest">cin-frm://workspace/manifest</option>
                    {files.map((f) => (
                      <option key={f.filename} value={`cin-frm://file/${encodeURIComponent(f.filename)}`}>
                        cin-frm://file/{f.filename}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="pt-2">
              {error && <div className="mb-3 text-xs text-rose-400 font-mono">{error}</div>}
              <button
                type="button"
                onClick={handleExecute}
                disabled={running}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-cyan-500 text-slate-950 rounded-md hover:bg-cyan-400 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                {running ? 'Sending JSON-RPC...' : 'Send MCP Request'}
              </button>
            </div>
          </div>

          {/* Live Response Output */}
          <div className="lg:col-span-7 border border-slate-800 bg-[#0D121B] rounded-md p-5 flex flex-col">
            <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-800">
              <span className="text-xs font-medium text-slate-300">JSON-RPC 2.0 Response</span>
              {result && (
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  {result.transport} · HTTP {result.httpStatus} · {result.latencyMs} ms
                </span>
              )}
            </div>

            {!result ? (
              <div className="flex-1 flex items-center justify-center py-16 text-xs font-mono text-slate-500">
                Execute any MCP method on the left to inspect the live JSON-RPC protocol response.
              </div>
            ) : (
              <div className="mt-3 space-y-4 flex-1 flex flex-col">
                {result.imageBlocks.length > 0 && (
                  <div className="border border-slate-800 bg-black p-3 rounded flex items-center gap-4">
                    {result.imageBlocks.map((img, i) => (
                      <img
                        key={i}
                        src={`data:${img.mimeType};base64,${img.data}`}
                        alt="MCP extracted CIN/FRM frame"
                        referrerPolicy="no-referrer"
                        className="max-h-40 border border-slate-800"
                      />
                    ))}
                  </div>
                )}

                <pre className="flex-1 max-h-[420px] overflow-auto bg-[#070A10] border border-slate-800 rounded p-4 text-xs font-mono text-slate-200 leading-relaxed">
                  {JSON.stringify(result.responseBody, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </div>

        {/* Client Integration Snippets */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="border border-slate-800 bg-[#0D121B] rounded-md p-5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-200">
                  Gemini CLI / Cursor (stdio MCP)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Add to <span className="font-mono">~/.gemini/settings.json</span> or{' '}
                  <span className="font-mono">.cursor/mcp.json</span> after cloning the repository.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('stdio', geminiCliConfig)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-300 border border-slate-700 rounded hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedKey === 'stdio' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'stdio' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="bg-[#070A10] border border-slate-800 rounded p-3.5 text-xs font-mono text-slate-300 overflow-x-auto">
              {geminiCliConfig}
            </pre>
          </div>

          <div className="border border-slate-800 bg-[#0D121B] rounded-md p-5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-200">
                  Streamable HTTP MCP Endpoint
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Connect remote MCP hosts directly to this running instance over HTTP JSON-RPC.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('http', httpMcpConfig)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-300 border border-slate-700 rounded hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedKey === 'http' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'http' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="bg-[#070A10] border border-slate-800 rounded p-3.5 text-xs font-mono text-slate-300 overflow-x-auto">
              {httpMcpConfig}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
