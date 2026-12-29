import type {
  FileComparisonReport,
  ParsedCinFrmMetadata,
  StudyTimelineReport,
} from '../lib/cinFrmParser';

export type StoredFileOrigin = 'drive-sample' | 'uploaded' | 'drive-import' | 'synthetic-demo';

export interface WorkspaceFileItem extends ParsedCinFrmMetadata {
  origin: StoredFileOrigin;
  uploadedAt: string;
}

export interface HexDumpData {
  offset: number;
  length: number;
  totalBytes: number;
  rows: Array<{
    offsetHex: string;
    hexBytes: string[];
    ascii: string;
  }>;
  text: string;
}

export interface FileDetailResponse {
  metadata: WorkspaceFileItem;
  hex: HexDumpData;
}

export interface FilesListResponse {
  files: WorkspaceFileItem[];
  timeline: StudyTimelineReport;
}

export interface McpToolTraceItem {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  durationMs: number;
  hasImage: boolean;
  resultPreview: string;
  structured: unknown;
}

export interface GeminiChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  model?: string;
  toolTrace?: McpToolTraceItem[];
  extractedImages?: Array<{
    filename: string;
    frameIndex: number;
    mimeType: string;
    dataUrl: string;
  }>;
  error?: string;
}

export type ComparisonReport = FileComparisonReport;
export type TimelineReport = StudyTimelineReport;
