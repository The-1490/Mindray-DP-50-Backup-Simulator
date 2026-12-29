import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CloudDownload,
  FlaskConical,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { FileViewport } from './components/FileViewport';
import { GeminiAnalystView } from './components/GeminiAnalystView';
import { HexInspector } from './components/HexInspector';
import { McpConsoleView } from './components/McpConsoleView';
import { StudyTimelineView } from './components/StudyTimelineView';
import type {
  FileDetailResponse,
  FilesListResponse,
  HexDumpData,
  TimelineReport,
  WorkspaceFileItem,
} from './types/api';

type WorkspaceTab = 'inspector' | 'timeline' | 'mcp' | 'gemini';

const DEFAULT_DRIVE_FOLDER_URL =
  'https://drive.google.com/drive/folders/1jg2erEYNKtUekly6bYLn4LoVcGxxZQy_?usp=sharing';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('inspector');
  const [files, setFiles] = useState<WorkspaceFileItem[]>([]);
  const [timeline, setTimeline] = useState<TimelineReport | null>(null);
  const [selectedFilename, setSelectedFilename] = useState<string | null>(null);
  const [selectedFileDetail, setSelectedFileDetail] = useState<WorkspaceFileItem | null>(null);
  const [hexDump, setHexDump] = useState<HexDumpData | null>(null);
  const [selectedSpanIndex, setSelectedSpanIndex] = useState<number | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [extFilter, setExtFilter] = useState<'ALL' | 'FRM' | 'CIN'>('ALL');
  const [loadingList, setLoadingList] = useState(true);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Google Drive import drawer state
  const [showDriveImport, setShowDriveImport] = useState(false);
  const [driveUrl, setDriveUrl] = useState(DEFAULT_DRIVE_FOLDER_URL);
  const [pendingGeminiPrompt, setPendingGeminiPrompt] = useState<string | null>(null);

  const fileUploadRef = useRef<HTMLInputElement | null>(null);

  const loadWorkspaceFiles = useCallback(async (preferredFilename?: string) => {
    setLoadingList(true);
    try {
      const res = await fetch('/api/files');
      const data: FilesListResponse = await res.json();
      if (!res.ok) throw new Error('Failed to load workspace files.');
      setFiles(data.files);
      setTimeline(data.timeline);
      setSelectedFilename((prev) => {
        if (preferredFilename && data.files.some((f) => f.filename === preferredFilename)) {
          return preferredFilename;
        }
        if (prev && data.files.some((f) => f.filename === prev)) return prev;
        return data.files[0]?.filename ?? null;
      });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to fetch files.');
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadFileDetail = useCallback(async (filename: string) => {
    try {
      const res = await fetch(`/api/files/${encodeURIComponent(filename)}?offset=0&length=512`);
      const data: FileDetailResponse = await res.json();
      if (!res.ok) throw new Error('Could not inspect file.');
      setSelectedFileDetail(data.metadata);
      setHexDump(data.hex);
      setSelectedSpanIndex(null);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Inspection error');
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceFiles();
  }, [loadWorkspaceFiles]);

  useEffect(() => {
    if (selectedFilename) {
      void loadFileDetail(selectedFilename);
    } else {
      setSelectedFileDetail(null);
      setHexDump(null);
    }
  }, [selectedFilename, loadFileDetail]);

  const showNotice = (msg: string) => {
    setBannerError(null);
    setBannerSuccess(msg);
    window.setTimeout(() => setBannerSuccess(null), 4000);
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setBusyMessage('Uploading and parsing files...');
    setBannerError(null);
    try {
      const payload: Array<{ filename: string; base64: string }> = [];
      for (const f of Array.from(fileList)) {
        const buf = await f.arrayBuffer();
        payload.push({ filename: f.name, base64: arrayBufferToBase64(buf) });
      }
      const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: payload }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed.');
      setFiles(data.files);
      setTimeline(data.timeline);
      const firstCinFrm = payload.find((p) => /\.(cin|frm)$/i.test(p.filename));
      if (firstCinFrm) {
        setSelectedFilename(firstCinFrm.filename);
      } else if (selectedFilename) {
        await loadFileDetail(selectedFilename);
      }
      setActiveTab('inspector');
      showNotice(`Uploaded ${payload.length} file(s) into workspace.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleAttachCompanion = async (pickedFile: File, targetStem: string) => {
    const extMatch = /\.([^.]+)$/.exec(pickedFile.name);
    const ext = extMatch ? extMatch[1].toLowerCase() : 'png';
    const linkedName = `${targetStem}.${ext}`;
    setBusyMessage(`Linking companion image ${linkedName}...`);
    setBannerError(null);
    try {
      const buf = await pickedFile.arrayBuffer();
      const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: [{ filename: linkedName, base64: arrayBufferToBase64(buf) }],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to link companion image.');
      setFiles(data.files);
      setTimeline(data.timeline);
      if (selectedFilename) {
        await loadFileDetail(selectedFilename);
      }
      showNotice(`Linked companion image ${linkedName} to manifest.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Companion upload failed.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleImportDrive = async () => {
    setBusyMessage('Importing files from Google Drive...');
    setBannerError(null);
    try {
      const res = await fetch('/api/files/import-drive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: driveUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Google Drive import failed.');
      setFiles(data.files);
      setTimeline(data.timeline);
      setShowDriveImport(false);
      if (data.imported?.[0]) {
        setSelectedFilename(data.imported[0]);
      }
      showNotice(`Imported ${data.imported?.length ?? 0} file(s) from Google Drive.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Google Drive import failed.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleGenerateDemo = async () => {
    setBusyMessage('Generating binary Kodak Cineon and multi-frame ultrasound CIN specimens...');
    setBannerError(null);
    try {
      const res = await fetch('/api/files/generate-demo', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate binary demo files.');
      setFiles(data.files);
      setTimeline(data.timeline);
      setSelectedFilename('DEMO_ULTRASOUND_LOOP_SMP.CIN');
      setActiveTab('inspector');
      showNotice('Added binary Cineon (.CIN) and 6-frame ultrasound cine loop specimens.');
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Generation error');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleDeleteFile = async (filename: string) => {
    try {
      const res = await fetch(`/api/files/${encodeURIComponent(filename)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed.');
      setFiles(data.files);
      setTimeline(data.timeline);
      if (selectedFilename === filename) {
        setSelectedFilename(data.files[0]?.filename ?? null);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleResetSamples = async () => {
    setBusyMessage('Restoring 10 Google Drive sample files...');
    try {
      const res = await fetch('/api/files/reset', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error('Reset failed.');
      setFiles(data.files);
      setTimeline(data.timeline);
      setSelectedFilename(data.files[0]?.filename ?? null);
      showNotice(`Restored ${data.loaded} default sample files.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Reset failed.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleAskGeminiAboutFile = (filename: string) => {
    setSelectedFilename(filename);
    setPendingGeminiPrompt(
      `Hãy dùng MCP để phân tích chi tiết file "${filename}": kiểm tra cấu trúc header, dump hex, trích xuất khung hình (nếu có dữ liệu pixel) và đối chiếu trong timeline chung của study.`,
    );
    setActiveTab('gemini');
  };

  const filteredFiles = files.filter((f) => {
    if (extFilter !== 'ALL' && f.extension !== extFilter) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      f.filename.toLowerCase().includes(q) ||
      (f.manifest?.examCode?.toLowerCase().includes(q) ?? false) ||
      f.formatLabel.toLowerCase().includes(q)
    );
  });

  return (
    <div className="h-screen flex flex-col bg-[#07090E] text-slate-100 overflow-hidden">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="h-14 shrink-0 flex items-center justify-between gap-8 px-6 border-b border-slate-800 bg-[#0A0E16]">
        {/* Zone 1: Single-line brand wordmark */}
        <button
          type="button"
          onClick={() => setActiveTab('inspector')}
          className="text-base font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
        >
          CIN/FRM Viewer
        </button>

        {/* Zone 2: 4 single-line nav links */}
        <nav className="flex items-center gap-6 text-sm font-medium overflow-x-auto">
          {(
            [
              ['inspector', 'Inspector'],
              ['timeline', 'Study Timeline'],
              ['mcp', 'MCP Console'],
              ['gemini', 'Gemini Analyst'],
            ] as Array<[WorkspaceTab, string]>
          ).map(([tabId, label]) => {
            const active = activeTab === tabId;
            return (
              <button
                key={tabId}
                type="button"
                onClick={() => setActiveTab(tabId)}
                className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-cyan-400 text-cyan-300'
                    : 'border-transparent text-slate-400 hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary action button */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={() => fileUploadRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-cyan-500 text-slate-950 rounded-md hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload Files
          </button>
          <input
            ref={fileUploadRef}
            type="file"
            multiple
            accept=".cin,.CIN,.frm,.FRM,.png,.jpg,.jpeg,.bmp,.webp"
            onChange={(e) => {
              void handleUploadFiles(e.target.files);
              e.target.value = '';
            }}
            className="hidden"
          />
        </div>
      </header>

      {/* Transient Feedback Ribbon */}
      {(busyMessage || bannerError || bannerSuccess) && (
        <div
          className={`shrink-0 px-6 py-2 text-xs font-mono border-b flex items-center justify-between ${
            bannerError
              ? 'bg-rose-950/60 border-rose-800/70 text-rose-200'
              : bannerSuccess
                ? 'bg-emerald-950/50 border-emerald-800/60 text-emerald-200'
                : 'bg-cyan-950/50 border-cyan-800/60 text-cyan-200'
          }`}
        >
          <span>{bannerError ?? bannerSuccess ?? busyMessage}</span>
          {!busyMessage && (
            <button
              type="button"
              onClick={() => {
                setBannerError(null);
                setBannerSuccess(null);
              }}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Main Content Area */}
      {activeTab === 'inspector' && (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left File Inventory Rail */}
          <aside className="w-80 shrink-0 border-r border-slate-800 bg-[#0A0E15] flex flex-col min-h-0">
            <div className="p-4 border-b border-slate-800 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-200">Workspace Files</span>
                <span className="font-mono tabular-nums text-slate-500">
                  {filteredFiles.length} / {files.length}
                </span>
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter filename or preset..."
                  className="w-full bg-[#07090E] border border-slate-800 rounded pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                />
              </div>

              {/* Interactive segmented filter */}
              <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#07090E] border border-slate-800 rounded text-xs">
                {(['ALL', 'FRM', 'CIN'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setExtFilter(tab)}
                    className={`py-1 font-mono rounded transition-colors cursor-pointer ${
                      extFilter === tab
                        ? 'bg-slate-800 text-cyan-300 font-medium'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>

            {/* File List */}
            <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
              {loadingList ? (
                <div className="p-4 text-xs text-slate-500 font-mono">Loading workspace...</div>
              ) : filteredFiles.length === 0 ? (
                <div className="p-4 text-xs text-slate-500">
                  No matching CIN or FRM files.
                </div>
              ) : (
                filteredFiles.map((item) => {
                  const isSelected = item.filename === selectedFilename;
                  return (
                    <div
                      key={item.filename}
                      className={`group flex items-start justify-between gap-2 px-4 py-3 transition-colors ${
                        isSelected
                          ? 'bg-cyan-500/10'
                          : 'hover:bg-slate-800/30'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedFilename(item.filename)}
                        className="flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <div
                          className={`text-xs font-mono truncate ${
                            isSelected ? 'text-cyan-300 font-medium' : 'text-slate-200'
                          }`}
                        >
                          {item.filename}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-400 truncate">
                          <span>{item.extension}</span>
                          <span aria-hidden="true">·</span>
                          <span>{item.sizeBytes.toLocaleString()} B</span>
                          {item.manifest?.examCode && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-300">{item.manifest.examCode}</span>
                            </>
                          )}
                          {item.hasPixelData && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-emerald-400">
                                {item.frameCount > 1 ? `${item.frameCount}f` : 'Pixels'}
                              </span>
                            </>
                          )}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDeleteFile(item.filename)}
                        aria-label={`Remove ${item.filename}`}
                        className="opacity-0 group-hover:opacity-100 p-1 text-slate-500 hover:text-rose-400 transition-opacity cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Bottom Utility Actions */}
            <div className="p-3.5 border-t border-slate-800 bg-[#080C12] space-y-2">
              {showDriveImport ? (
                <div className="space-y-2">
                  <input
                    type="url"
                    value={driveUrl}
                    onChange={(e) => setDriveUrl(e.target.value)}
                    placeholder="https://drive.google.com/drive/folders/..."
                    className="w-full bg-[#07090E] border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-cyan-400"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleImportDrive()}
                      className="flex-1 py-1.5 text-xs font-medium bg-cyan-500 text-slate-950 rounded hover:bg-cyan-400 cursor-pointer"
                    >
                      Import
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDriveImport(false)}
                      className="px-2.5 py-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowDriveImport(true)}
                    className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-200 border border-slate-800 bg-[#0D121B] rounded hover:border-slate-700 transition-colors cursor-pointer"
                  >
                    <CloudDownload className="w-3.5 h-3.5 text-cyan-400" />
                    Import Google Drive Folder
                  </button>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleGenerateDemo()}
                      className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-300 border border-slate-800 bg-[#0D121B] rounded hover:border-slate-700 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <FlaskConical className="w-3.5 h-3.5 text-cyan-400" />
                      Binary Demo
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleResetSamples()}
                      className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-300 border border-slate-800 bg-[#0D121B] rounded hover:border-slate-700 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                      Reset Samples
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>

          {/* Main Inspection Stage + Bottom Hex Tray */}
          <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
            {selectedFileDetail ? (
              <>
                {/* Compact Identity Header Strip */}
                <div className="shrink-0 flex flex-wrap items-center justify-between gap-4 px-6 py-3 border-b border-slate-800 bg-[#0A0F18]">
                  <div className="min-w-0">
                    <h1 className="text-sm font-mono font-semibold text-slate-100 truncate">
                      {selectedFileDetail.filename}
                    </h1>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
                      <span>{selectedFileDetail.formatLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedFileDetail.sizeBytes.toLocaleString()} bytes</span>
                      <span aria-hidden="true">·</span>
                      <span>CRC32 {selectedFileDetail.crc32Hex}</span>
                      <span aria-hidden="true">·</span>
                      <span>Entropy {selectedFileDetail.entropyBitsPerByte} b/B</span>
                    </div>
                  </div>
                </div>

                {/* Primary Viewport */}
                <FileViewport
                  file={selectedFileDetail}
                  selectedSpanIndex={selectedSpanIndex}
                  onSelectSpan={setSelectedSpanIndex}
                  onAttachCompanion={handleAttachCompanion}
                  onAskGeminiAboutFile={handleAskGeminiAboutFile}
                  onGenerateBinaryDemo={handleGenerateDemo}
                />

                {/* Bottom Hex & ASCII Buffer */}
                <HexInspector
                  hex={hexDump}
                  byteSpans={selectedFileDetail.byteSpans}
                  selectedSpanIndex={selectedSpanIndex}
                  onSelectSpan={setSelectedSpanIndex}
                />
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center p-8 text-sm text-slate-400">
                Upload or select a .CIN or .FRM file from the workspace rail to inspect.
              </div>
            )}
          </main>
        </div>
      )}

      {activeTab === 'timeline' && (
        <StudyTimelineView
          timeline={timeline}
          files={files}
          onInspectFile={(filename) => {
            setSelectedFilename(filename);
            setActiveTab('inspector');
          }}
        />
      )}

      {activeTab === 'mcp' && <McpConsoleView files={files} />}

      {activeTab === 'gemini' && (
        <GeminiAnalystView
          files={files}
          focusedFilename={selectedFilename}
          pendingPrompt={pendingGeminiPrompt}
          onConsumePendingPrompt={() => setPendingGeminiPrompt(null)}
        />
      )}
    </div>
  );
}
