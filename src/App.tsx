import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, FileImage, FolderOpen, RotateCcw, Upload } from 'lucide-react';
import { Dp50AiAssistantView } from './components/Dp50AiAssistantView';
import { Dp50DspTelemetryView } from './components/Dp50DspTelemetryView';
import { Dp50IStationView } from './components/Dp50IStationView';
import { Dp50WorkstationView } from './components/Dp50WorkstationView';
import {
  collectDroppedFiles,
  loadBundledDp50Sample,
  loadDp50BackupFromFileList,
  revokeDp50ArchiveUrls,
  type Dp50BackupArchive,
} from './lib/dp50BackupLoader';
import { createDefaultDspControls, type Dp50DspControls } from './lib/dp50DscEngine';

type WorkspaceTab = 'workstation' | 'istation' | 'telemetry' | 'assistant';

const NAV_TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'workstation', label: 'Workstation' },
  { id: 'istation', label: 'iStation Patients' },
  { id: 'telemetry', label: 'DSP & Probe' },
  { id: 'assistant', label: 'AI & MCP' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('workstation');
  const [archive, setArchive] = useState<Dp50BackupArchive | null>(null);
  const [selectedAssetId, setSelectedAssetId] = useState<string>('');
  const [dspControls, setDspControls] = useState<Dp50DspControls>(() =>
    createDefaultDspControls(null, null),
  );
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const dcmInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const applyArchive = useCallback((next: Dp50BackupArchive) => {
    setArchive((prev) => {
      revokeDp50ArchiveUrls(prev);
      return next;
    });
    const first = next.assets[0] ?? null;
    setSelectedAssetId(first?.assetId ?? '');
    setDspControls(createDefaultDspControls(first?.vm ?? null, first?.backend ?? null));
    setErrorMsg(null);
  }, []);

  const loadSampleArchive = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const sample = await loadBundledDp50Sample();
      applyArchive(sample);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to load the bundled Mindray DP-50 sample backup.',
      );
    } finally {
      setLoading(false);
    }
  }, [applyArchive]);

  useEffect(() => {
    void loadSampleArchive();
  }, [loadSampleArchive]);

  const handleSelectAsset = useCallback(
    (assetId: string) => {
      setSelectedAssetId(assetId);
      const found = archive?.assets.find((a) => a.assetId === assetId) ?? null;
      if (found) {
        setDspControls(createDefaultDspControls(found.vm, found.backend));
      }
    },
    [archive],
  );

  const handleResetDsp = useCallback(() => {
    const found = archive?.assets.find((a) => a.assetId === selectedAssetId) ?? null;
    setDspControls(createDefaultDspControls(found?.vm ?? null, found?.backend ?? null));
  }, [archive, selectedAssetId]);

  const handleFolderPicked = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const loaded = await loadDp50BackupFromFileList(files);
      if (loaded.patients.length === 0 && loaded.assets.length === 0) {
        setErrorMsg(
          'No Mindray DP-50 backup files (BASICINFO.PID, VirtualMachine.txt, BC_CinePartition0.bin) or DICOM (.DCM) files were detected.',
        );
      } else {
        applyArchive(loaded);
        setActiveTab('workstation');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to parse the Mindray DP-50 backup or DICOM files.',
      );
    } finally {
      setLoading(false);
      if (folderInputRef.current) folderInputRef.current.value = '';
      if (dcmInputRef.current) dcmInputRef.current.value = '';
    }
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const files = await collectDroppedFiles(e.dataTransfer);
    if (files.length > 0) {
      await handleFolderPicked(files);
    }
  };

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className="relative flex min-h-screen flex-col bg-[#07090E] text-slate-100"
    >
      {/* Hidden webkitdirectory input for opening full Mindray DP-50 backup folders */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        onChange={(e) => void handleFolderPicked(e.target.files)}
        className="hidden"
      />
      {/* Hidden file input for opening one or more standalone .DCM / .DICOM files */}
      <input
        ref={dcmInputRef}
        type="file"
        multiple
        accept=".dcm,.dicom,application/dicom"
        onChange={(e) => void handleFolderPicked(e.target.files)}
        className="hidden"
      />

      {/* Strict 3-Zone Clinical Workstation Top Bar (h-14) */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-800 bg-[#0D121B] px-4">
        {/* Zone 1: Brand Identity */}
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-400">
            <Activity className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight text-white">
              Mindray DP-50 Simulator
            </div>
            <div className="font-mono text-[10px] text-slate-400">
              {archive ? `${archive.machineType} · ${archive.patients.length} Patients` : 'Ultrasound Console'}
            </div>
          </div>
        </div>

        {/* Zone 2: Primary Navigation Tabs */}
        <nav aria-label="Primary workspace navigation" className="flex items-center gap-1">
          {NAV_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === tab.id
                  ? 'bg-cyan-500/15 text-cyan-300'
                  : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        {/* Zone 3: Open .DCM + Open DP-50 Backup (+ Sample restore when viewing local files) */}
        <div className="flex items-center gap-2">
          {archive?.sourceKind === 'local-folder' && (
            <button
              type="button"
              onClick={() => void loadSampleArchive()}
              title="Reload bundled Mindray DP-50 Vet + DICOM sample backup"
              className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-[#07090E] px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-500 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Sample
            </button>
          )}
          <button
            type="button"
            onClick={() => dcmInputRef.current?.click()}
            title="Open one or more Mindray DICOM (.DCM) images or multi-frame cine loops"
            className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-[#07090E] px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-500/60 hover:text-cyan-300"
          >
            <FileImage className="h-3.5 w-3.5" />
            Open .DCM
          </button>
          <button
            type="button"
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-cyan-500"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Open DP-50 Backup
          </button>
        </div>
      </header>

      {/* Main Content Stage */}
      <main className="flex-1">
        {errorMsg && (
          <div className="flex items-center justify-between border-b border-rose-500/40 bg-rose-950/50 px-4 py-2 text-xs text-rose-200">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="font-mono text-[11px] text-rose-300 hover:underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {loading && !archive ? (
          <div className="flex h-[calc(100vh-3.5rem)] items-center justify-center font-mono text-xs text-cyan-400">
            Decoding Mindray DP-50 SQLite PID databases & beamformer partitions...
          </div>
        ) : archive ? (
          <>
            {activeTab === 'workstation' && (
              <Dp50WorkstationView
                archive={archive}
                selectedAssetId={selectedAssetId}
                onSelectAsset={handleSelectAsset}
                dspControls={dspControls}
                onChangeDspControls={setDspControls}
                onResetDspControls={handleResetDsp}
              />
            )}
            {activeTab === 'istation' && (
              <Dp50IStationView
                archive={archive}
                onOpenAssetInWorkstation={(id) => {
                  handleSelectAsset(id);
                  setActiveTab('workstation');
                }}
              />
            )}
            {activeTab === 'telemetry' && (
              <Dp50DspTelemetryView
                archive={archive}
                selectedAssetId={selectedAssetId}
                onSelectAsset={handleSelectAsset}
                dspControls={dspControls}
              />
            )}
            {activeTab === 'assistant' && (
              <Dp50AiAssistantView archive={archive} selectedAssetId={selectedAssetId} />
            )}
          </>
        ) : null}
      </main>

      {/* Full-Window Drag & Drop Overlay for Mindray DP-50 Backup Folders */}
      {isDragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[#07090E]/90 backdrop-blur-xs">
          <div className="flex flex-col items-center rounded border-2 border-dashed border-cyan-400 bg-[#0D121B] px-10 py-8 text-center">
            <Upload className="h-8 w-8 text-cyan-400" />
            <div className="mt-3 text-base font-semibold text-white">
              Drop Mindray DP-50 Backup Folder or .DCM Files
            </div>
            <div className="mt-1 font-mono text-xs text-slate-400">
              Reads BASICINFO.PID, PRIVATE.PID, BC_CinePartition0.bin &amp; Mindray .DCM still/cine locally
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
