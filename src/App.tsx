import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CloudDownload,
  Download,
  FlaskConical,
  FolderOpen,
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
import { workspaceService, type RuntimeMode } from './lib/workspaceService';
import type { HexDumpData, TimelineReport, WorkspaceFileItem } from './types/api';

type WorkspaceTab = 'inspector' | 'timeline' | 'mcp' | 'gemini';

const DEFAULT_DRIVE_FOLDER_URL =
  'https://drive.google.com/drive/folders/1jg2erEYNKtUekly6bYLn4LoVcGxxZQy_?usp=sharing';

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('inspector');
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>('browser-static');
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
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  // Google Drive import drawer state (available when connected to Node server)
  const [showDriveImport, setShowDriveImport] = useState(false);
  const [driveUrl, setDriveUrl] = useState(DEFAULT_DRIVE_FOLDER_URL);
  const [pendingGeminiPrompt, setPendingGeminiPrompt] = useState<string | null>(null);

  const fileUploadRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const loadWorkspaceFiles = useCallback(async (preferredFilename?: string) => {
    setLoadingList(true);
    try {
      const detected = await workspaceService.detectRuntime();
      setRuntimeMode(detected);
      const data = await workspaceService.listFiles();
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
      setBannerError(err instanceof Error ? err.message : 'Unable to load workspace files.');
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadFileDetail = useCallback(async (filename: string) => {
    try {
      const data = await workspaceService.getFileDetail(filename, 0, 512);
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

  const ingestLocalFiles = async (fileList: FileList | File[] | null) => {
    if (!fileList || fileList.length === 0) return;
    setBusyMessage('Opening and parsing files...');
    setBannerError(null);
    try {
      const list = Array.from(fileList);
      const items: Array<{ filename: string; bytes: Uint8Array }> = [];
      for (const f of list) {
        const buf = await f.arrayBuffer();
        items.push({ filename: f.name, bytes: new Uint8Array(buf) });
      }
      const data = await workspaceService.uploadFiles(items);
      setFiles(data.files);
      setTimeline(data.timeline);
      const firstCinFrm = items.find((p) => /\.(cin|frm)$/i.test(p.filename));
      if (firstCinFrm) {
        setSelectedFilename(firstCinFrm.filename);
      } else if (selectedFilename) {
        await loadFileDetail(selectedFilename);
      }
      setActiveTab('inspector');
      showNotice(`Loaded ${items.length} file(s) into workspace.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Could not open file(s).');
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
      const data = await workspaceService.uploadFiles([
        { filename: linkedName, bytes: new Uint8Array(buf) },
      ]);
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
      const data = await workspaceService.importDriveFolder(driveUrl);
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
    setBusyMessage('Generating binary Kodak Cineon and 6-frame ultrasound CIN specimens...');
    setBannerError(null);
    try {
      const data = await workspaceService.generateBinaryDemo();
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
      const data = await workspaceService.deleteFile(filename);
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
    setBusyMessage('Restoring 10 Mindray sample files...');
    try {
      const data = await workspaceService.resetSamples();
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

  const handleExportReportJson = () => {
    if (!selectedFileDetail) return;
    const blob = new Blob(
      [JSON.stringify({ metadata: selectedFileDetail, hex: hexDump }, null, 2)],
      { type: 'application/json' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedFileDetail.filename}.inspection.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAskGeminiAboutFile = (filename: string) => {
    setSelectedFilename(filename);
    setPendingGeminiPrompt(
      `Hãy dùng MCP để phân tích chi tiết file "${filename}": kiểm tra cấu trúc header, dump hex, trích xuất khung hình (nếu có dữ liệu pixel) và đối chiếu trong timeline chung của study.`,
    );
    setActiveTab('gemini');
  };

  // Full-window Drag & Drop handlers for effortless file testing on GitHub Pages
  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current += 1;
    if (e.dataTransfer.types.includes('Files')) {
      setIsDraggingFiles(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void ingestLocalFiles(e.dataTransfer.files);
    }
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
    <div
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className="relative h-screen flex flex-col bg-[#07090E] text-slate-100 overflow-hidden"
    >
      {/* Full-Window Drag & Drop Overlay */}
      {isDraggingFiles && (
        <div className="fixed inset-0 z-50 bg-[#07090E]/90 flex items-center justify-center p-8 pointer-events-none">
          <div className="max-w-md w-full border border-dashed border-cyan-400 bg-[#0D131F] rounded-lg p-10 text-center space-y-3">
            <FolderOpen className="w-8 h-8 text-cyan-400 mx-auto" />
            <div className="text-base font-semibold text-slate-100">
              Drop .CIN, .FRM, or companion images to open
            </div>
            <p className="text-xs text-slate-400">
              Files are parsed locally in-browser on GitHub Pages or synced when connected to the Node server.
            </p>
          </div>
        </div>
      )}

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
            Open Files
          </button>
          <input
            ref={fileUploadRef}
            type="file"
            multiple
            accept=".cin,.CIN,.frm,.FRM,.png,.jpg,.jpeg,.bmp,.webp"
            onChange={(e) => {
              void ingestLocalFiles(e.target.files);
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
                  No matching CIN or FRM files. Drop files anywhere to open.
                </div>
              ) : (
                filteredFiles.map((item) => {
                  const isSelected = item.filename === selectedFilename;
                  return (
                    <div
                      key={item.filename}
                      className={`group flex items-start justify-between gap-2 px-4 py-3 transition-colors ${
                        isSelected ? 'bg-cyan-500/10' : 'hover:bg-slate-800/30'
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
              <div className="text-[11px] text-slate-500 font-mono">
                Drop .CIN / .FRM / images anywhere ·{' '}
                {runtimeMode === 'server' ? 'Server Engine' : 'GitHub Pages Engine'}
              </div>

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
                  {runtimeMode === 'server' && (
                    <button
                      type="button"
                      onClick={() => setShowDriveImport(true)}
                      className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-200 border border-slate-800 bg-[#0D121B] rounded hover:border-slate-700 transition-colors cursor-pointer"
                    >
                      <CloudDownload className="w-3.5 h-3.5 text-cyan-400" />
                      Import Google Drive Folder
                    </button>
                  )}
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
                  <button
                    type="button"
                    onClick={handleExportReportJson}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 border border-slate-700 rounded hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export JSON
                  </button>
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
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4">
                <FolderOpen className="w-8 h-8 text-slate-500" />
                <div className="text-sm text-slate-300">
                  Drag and drop .CIN or .FRM files here, or open files from disk.
                </div>
                <button
                  type="button"
                  onClick={() => fileUploadRef.current?.click()}
                  className="px-4 py-2 text-xs font-semibold bg-cyan-500 text-slate-950 rounded-md hover:bg-cyan-400 cursor-pointer"
                >
                  Open Local Files
                </button>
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

      {activeTab === 'mcp' && <McpConsoleView files={files} runtimeMode={runtimeMode} />}

      {activeTab === 'gemini' && (
        <GeminiAnalystView
          files={files}
          focusedFilename={selectedFilename}
          pendingPrompt={pendingGeminiPrompt}
          runtimeMode={runtimeMode}
          onConsumePendingPrompt={() => setPendingGeminiPrompt(null)}
        />
      )}
    </div>
  );
}
