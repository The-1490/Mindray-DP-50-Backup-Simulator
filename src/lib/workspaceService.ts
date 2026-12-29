import { browserWorkspace, uint8ToBase64 } from './clientWorkspace';
import type {
  ComparisonReport,
  FileDetailResponse,
  FilesListResponse,
  McpToolTraceItem,
  TimelineReport,
} from '../types/api';

export type RuntimeMode = 'server' | 'browser-static';

export interface FrameLoadResult {
  url: string;
  revoke: () => void;
}

class WorkspaceService {
  private mode: RuntimeMode = 'browser-static';
  private detected = false;
  private customBackendUrl = '';

  public getMode(): RuntimeMode {
    return this.mode;
  }

  public getCustomBackendUrl(): string {
    return this.customBackendUrl;
  }

  public setCustomBackendUrl(rawUrl: string): void {
    const trimmed = rawUrl.trim().replace(/\/+$/, '');
    if (!trimmed) {
      this.customBackendUrl = '';
      return;
    }
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Backend URL must start with http:// or https://');
    }
    this.customBackendUrl = parsed.origin;
  }

  private apiUrl(path: string): string {
    return this.customBackendUrl ? `${this.customBackendUrl}${path}` : path;
  }

  public async detectRuntime(): Promise<RuntimeMode> {
    if (this.detected && !this.customBackendUrl) return this.mode;
    try {
      const res = await fetch(this.apiUrl('/api/health'), {
        signal: AbortSignal.timeout(2500),
      });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        if (data?.status === 'ok') {
          this.mode = 'server';
          this.detected = true;
          return this.mode;
        }
      }
    } catch {
      // Static hosting (GitHub Pages) or unreachable backend -> browser-local engine
    }
    this.mode = 'browser-static';
    this.detected = true;
    return this.mode;
  }

  public async listFiles(): Promise<FilesListResponse> {
    await this.detectRuntime();
    if (this.mode === 'server') {
      const res = await fetch(this.apiUrl('/api/files'));
      if (!res.ok) throw new Error('Failed to load workspace files.');
      return res.json();
    }
    return {
      files: browserWorkspace.listFiles(),
      timeline: browserWorkspace.getTimeline(),
    };
  }

  public async getFileDetail(filename: string, offset = 0, length = 512): Promise<FileDetailResponse> {
    await this.detectRuntime();
    if (this.mode === 'server') {
      const res = await fetch(
        this.apiUrl(`/api/files/${encodeURIComponent(filename)}?offset=${offset}&length=${length}`),
      );
      if (!res.ok) throw new Error('Could not inspect file.');
      return res.json();
    }
    const metadata = browserWorkspace.inspectFile(filename);
    const hex = browserWorkspace.readHex(filename, offset, length);
    if (!metadata || !hex) throw new Error(`File "${filename}" not found.`);
    return { metadata, hex };
  }

  public async uploadFiles(
    items: Array<{ filename: string; bytes: Uint8Array }>,
  ): Promise<FilesListResponse> {
    await this.detectRuntime();
    if (this.mode === 'server') {
      const payload = items.map((item) => ({
        filename: item.filename,
        base64: uint8ToBase64(item.bytes),
      }));
      const res = await fetch(this.apiUrl('/api/files/upload'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: payload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed.');
      return { files: data.files, timeline: data.timeline };
    }
    for (const item of items) {
      browserWorkspace.addFile(item.filename, item.bytes, 'uploaded');
    }
    return {
      files: browserWorkspace.listFiles(),
      timeline: browserWorkspace.getTimeline(),
    };
  }

  public async generateBinaryDemo(): Promise<FilesListResponse> {
    await this.detectRuntime();
    if (this.mode === 'server') {
      const res = await fetch(this.apiUrl('/api/files/generate-demo'), { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate demo files.');
      return { files: data.files, timeline: data.timeline };
    }
    browserWorkspace.addSyntheticSpecimens();
    return {
      files: browserWorkspace.listFiles(),
      timeline: browserWorkspace.getTimeline(),
    };
  }

  public async resetSamples(): Promise<FilesListResponse & { loaded: number }> {
    await this.detectRuntime();
    if (this.mode === 'server') {
      const res = await fetch(this.apiUrl('/api/files/reset'), { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Reset failed.');
      return data;
    }
    const loaded = browserWorkspace.resetToSamples();
    return {
      loaded,
      files: browserWorkspace.listFiles(),
      timeline: browserWorkspace.getTimeline(),
    };
  }

  public async deleteFile(filename: string): Promise<FilesListResponse> {
    await this.detectRuntime();
    if (this.mode === 'server') {
      const res = await fetch(this.apiUrl(`/api/files/${encodeURIComponent(filename)}`), {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed.');
      return { files: data.files, timeline: data.timeline };
    }
    browserWorkspace.deleteFile(filename);
    return {
      files: browserWorkspace.listFiles(),
      timeline: browserWorkspace.getTimeline(),
    };
  }

  public async importDriveFolder(
    driveUrl: string,
  ): Promise<FilesListResponse & { imported: string[] }> {
    await this.detectRuntime();
    if (this.mode !== 'server') {
      throw new Error(
        'Direct Google Drive folder fetch requires the Node backend because of browser CORS. All 10 sample files are already bundled locally—or drag & drop local .CIN/.FRM files directly into the window.',
      );
    }
    const res = await fetch(this.apiUrl('/api/files/import-drive'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: driveUrl }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Google Drive import failed.');
    return data;
  }

  public async compareFiles(fileA: string, fileB: string): Promise<ComparisonReport> {
    await this.detectRuntime();
    if (this.mode === 'server') {
      const res = await fetch(this.apiUrl('/api/study/compare'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileA, fileB }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Comparison failed.');
      return data;
    }
    const diff = browserWorkspace.compareFiles(fileA, fileB);
    if (!diff) throw new Error('One or both files were not found.');
    return diff;
  }

  public async getTimeline(): Promise<TimelineReport> {
    await this.detectRuntime();
    if (this.mode === 'server') {
      const res = await fetch(this.apiUrl('/api/study/timeline'));
      if (!res.ok) throw new Error('Failed to load timeline.');
      return res.json();
    }
    return browserWorkspace.getTimeline();
  }

  public getFrameSource(
    filename: string,
    frameIndex: number,
    rawOptions?: {
      width?: number;
      height?: number;
      offset?: number;
      pixelFormat?: 'gray8' | 'gray16le' | 'rgb24' | 'rgba32';
    },
  ): FrameLoadResult | null {
    if (this.mode === 'server') {
      const params = new URLSearchParams();
      if (rawOptions?.width) params.set('width', String(rawOptions.width));
      if (rawOptions?.height) params.set('height', String(rawOptions.height));
      if (rawOptions?.offset !== undefined) params.set('offset', String(rawOptions.offset));
      if (rawOptions?.pixelFormat) params.set('pixelFormat', rawOptions.pixelFormat);
      const qs = params.toString();
      return {
        url: this.apiUrl(
          `/api/files/${encodeURIComponent(filename)}/frame/${frameIndex}${qs ? `?${qs}` : ''}`,
        ),
        revoke: () => {},
      };
    }

    const extracted = browserWorkspace.extractFrame(filename, frameIndex, rawOptions);
    if (!extracted) return null;
    const copy = new Uint8Array(extracted.bytes.byteLength);
    copy.set(extracted.bytes);
    const blob = new Blob([copy], { type: extracted.mimeType });
    const url = URL.createObjectURL(blob);
    return {
      url,
      revoke: () => URL.revokeObjectURL(url),
    };
  }

  public async sendMcpJsonRpc(
    rpcPayload: {
      jsonrpc: '2.0';
      id: number | string;
      method: string;
      params: Record<string, unknown>;
    },
    overrideMcpUrl?: string,
  ): Promise<{ httpStatus: number; latencyMs: number; body: Record<string, unknown>; transport: string }> {
    await this.detectRuntime();
    const targetUrl = overrideMcpUrl?.trim() || (this.mode === 'server' ? this.apiUrl('/mcp') : '');

    if (targetUrl) {
      const started = performance.now();
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(rpcPayload),
      });
      const latencyMs = Math.round((performance.now() - started) * 10) / 10;
      const body = await res.json();
      return { httpStatus: res.status, latencyMs, body, transport: `HTTP (${targetUrl})` };
    }

    const started = performance.now();
    const body = browserWorkspace.handleJsonRpc(rpcPayload);
    const latencyMs = Math.round((performance.now() - started) * 10) / 10;
    return {
      httpStatus: body.error ? 400 : 200,
      latencyMs,
      body,
      transport: 'In-Browser MCP Engine (GitHub Pages)',
    };
  }

  public async runGeminiOrLocalMcp(
    prompt: string,
    history: Array<{ role: 'user' | 'assistant'; text: string }>,
    focusedFilename?: string,
  ): Promise<{
    answer: string;
    model: string;
    toolTrace: McpToolTraceItem[];
    extractedImages: Array<{ filename: string; frameIndex: number; mimeType: string; dataUrl: string }>;
  }> {
    await this.detectRuntime();
    if (this.mode === 'server') {
      const res = await fetch(this.apiUrl('/api/gemini/chat'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, focusedFilename, history }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Request failed with HTTP ${res.status}`);
      }
      return data;
    }

    const local = browserWorkspace.runLocalMcpDiagnostic(prompt, focusedFilename);
    return {
      ...local,
      model: 'browser-mcp-engine',
    };
  }
}

export const workspaceService = new WorkspaceService();
