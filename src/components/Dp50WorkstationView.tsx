import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Circle,
  Download,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Ruler,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { Dp50BackupArchive } from '../lib/dp50BackupLoader';
import {
  buildDp50ColorLut,
  createDefaultDspControls,
  renderDp50MModeTrace,
  scanConvertDp50Frame,
  type Dp50DspControls,
  type Dp50TintMode,
  type DscProjectionMeta,
} from '../lib/dp50DscEngine';
import type { Dp50AssetBundle, Dp50PatientRecord } from '../lib/dp50Parsers';

interface Point2D {
  x: number;
  y: number;
}

interface CaliperMeasurement {
  id: number;
  kind: 'distance' | 'ellipse';
  p1: Point2D;
  p2: Point2D;
}

type ToolMode = 'pointer' | 'distance' | 'ellipse';

interface Dp50WorkstationViewProps {
  archive: Dp50BackupArchive;
  selectedAssetId: string;
  onSelectAsset: (assetId: string) => void;
  dspControls: Dp50DspControls;
  onChangeDspControls: (next: Dp50DspControls) => void;
  onResetDspControls: () => void;
}

const CANVAS_W = 640;
const CANVAS_H = 480;
const MMODE_H = 160;

const TINT_OPTIONS: Array<{ id: Dp50TintMode; label: string }> = [
  { id: 'off', label: 'B/W' },
  { id: 'sepia', label: 'Sepia' },
  { id: 'cyan', label: 'Cyan' },
  { id: 'cobalt', label: 'Cobalt' },
  { id: 'amber', label: 'Amber' },
  { id: 'thermal', label: 'Thermal' },
];

export const Dp50WorkstationView: React.FC<Dp50WorkstationViewProps> = ({
  archive,
  selectedAssetId,
  onSelectAsset,
  dspControls,
  onChangeDspControls,
  onResetDspControls,
}) => {
  const [patientFilter, setPatientFilter] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'dsc' | 'screen'>('dsc');
  const [scanMode, setScanMode] = useState<'B' | 'BM'>('B');
  const [toolMode, setToolMode] = useState<ToolMode>('pointer');
  const [showHud, setShowHud] = useState(true);

  const [frameIndex, setFrameIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [fps, setFps] = useState<number>(12);
  const [mLineNorm, setMLineNorm] = useState<number>(0.5);

  const [rawFrameBytes, setRawFrameBytes] = useState<Uint8Array | null>(null);
  const [mModeFrames, setMModeFrames] = useState<Uint8Array[]>([]);
  const [loadingFrame, setLoadingFrame] = useState(false);
  const [projectionMeta, setProjectionMeta] = useState<DscProjectionMeta | null>(null);

  const [calipers, setCalipers] = useState<CaliperMeasurement[]>([]);
  const [draftCaliper, setDraftCaliper] = useState<{ kind: 'distance' | 'ellipse'; p1: Point2D; p2: Point2D } | null>(null);
  const [draggingMLine, setDraggingMLine] = useState(false);

  const bCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const monitorRef = useRef<HTMLDivElement | null>(null);

  const patientMap = useMemo(() => {
    const map = new Map<number, Dp50PatientRecord>();
    for (const p of archive.patients) map.set(p.patientIndex, p);
    return map;
  }, [archive.patients]);

  const activeAsset: Dp50AssetBundle | null = useMemo(
    () => archive.assets.find((a) => a.assetId === selectedAssetId) ?? archive.assets[0] ?? null,
    [archive.assets, selectedAssetId],
  );

  const activePatient: Dp50PatientRecord | null = useMemo(() => {
    if (!activeAsset || activeAsset.patientIndex === null) return archive.patients[0] ?? null;
    return patientMap.get(activeAsset.patientIndex) ?? null;
  }, [activeAsset, archive.patients, patientMap]);

  const filteredAssets = useMemo(() => {
    if (patientFilter === 'all') return archive.assets;
    const idx = Number.parseInt(patientFilter, 10);
    return archive.assets.filter((a) => a.patientIndex === idx);
  }, [archive.assets, patientFilter]);

  // Reset frame, calipers, and optimal view mode whenever the active asset changes
  useEffect(() => {
    setFrameIndex(0);
    setIsPlaying(false);
    setCalipers([]);
    setDraftCaliper(null);
    setMModeFrames([]);
    if (activeAsset) {
      setViewMode(activeAsset.hasRawBeamData ? 'dsc' : 'screen');
    }
  }, [activeAsset?.assetId]);

  // Load current raw frame lazily from File.slice() or cached sample buffer
  useEffect(() => {
    let cancelled = false;
    if (!activeAsset || !activeAsset.hasRawBeamData || !activeAsset.loadRawFrameBytes) {
      setRawFrameBytes(null);
      return;
    }
    setLoadingFrame(true);
    activeAsset
      .loadRawFrameBytes(frameIndex)
      .then((bytes) => {
        if (!cancelled) {
          setRawFrameBytes(bytes);
          setLoadingFrame(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRawFrameBytes(null);
          setLoadingFrame(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeAsset, frameIndex]);

  // Load up to 24 evenly-spaced frames for B+M Mode Time-Motion sweep when BM is active
  useEffect(() => {
    let cancelled = false;
    if (scanMode !== 'BM' || !activeAsset?.hasRawBeamData || !activeAsset.loadRawFrameBytes) {
      return;
    }
    const loader = activeAsset.loadRawFrameBytes;
    const total = Math.max(1, activeAsset.frameCount);
    const sampleCount = Math.min(total, 24);
    const indices: number[] = [];
    for (let i = 0; i < sampleCount; i++) {
      indices.push(Math.min(total - 1, Math.floor((i * total) / sampleCount)));
    }
    Promise.all(indices.map((idx) => loader(idx)))
      .then((arr) => {
        if (!cancelled) {
          setMModeFrames(arr.filter((b): b is Uint8Array => Boolean(b)));
        }
      })
      .catch(() => {
        if (!cancelled) setMModeFrames([]);
      });
    return () => {
      cancelled = true;
    };
  }, [scanMode, activeAsset]);

  // Cine loop playback timer
  useEffect(() => {
    if (!isPlaying || !activeAsset || activeAsset.frameCount <= 1) return;
    const delayMs = Math.max(20, Math.round(1000 / Math.max(1, fps)));
    const id = window.setInterval(() => {
      setFrameIndex((prev) => (prev + 1) % activeAsset.frameCount);
    }, delayMs);
    return () => window.clearInterval(id);
  }, [isPlaying, fps, activeAsset]);

  // Render real-time Mindray DP-50 Digital Scan Conversion (DSC) to B-mode canvas
  useEffect(() => {
    if (viewMode !== 'dsc' || !rawFrameBytes || !bCanvasRef.current) return;
    const canvas = bCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { rgba, meta } = scanConvertDp50Frame(
      rawFrameBytes,
      activeAsset?.vm ?? null,
      dspControls,
      CANVAS_W,
      CANVAS_H,
    );
    const imgData = new ImageData(new Uint8ClampedArray(rgba), CANVAS_W, CANVAS_H);
    ctx.putImageData(imgData, 0, 0);
    setProjectionMeta(meta);
  }, [viewMode, rawFrameBytes, activeAsset?.vm, dspControls]);

  // Render B+M Mode sweep canvas
  useEffect(() => {
    if (viewMode !== 'dsc' || scanMode !== 'BM' || !mCanvasRef.current) return;
    const framesToUse = mModeFrames.length > 0 ? mModeFrames : rawFrameBytes ? [rawFrameBytes] : [];
    if (framesToUse.length === 0) return;

    const canvas = mCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rgba = renderDp50MModeTrace(
      framesToUse,
      activeAsset?.vm ?? null,
      dspControls,
      mLineNorm,
      CANVAS_W,
      MMODE_H,
    );
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), CANVAS_W, MMODE_H), 0, 0);
  }, [viewMode, scanMode, mModeFrames, rawFrameBytes, activeAsset?.vm, dspControls, mLineNorm]);

  // Build CSS linear-gradient for the vertical DP-50 Grayscale Ramp bar
  const lutGradientCss = useMemo(() => {
    const lut = buildDp50ColorLut(dspControls);
    const stops: string[] = [];
    for (let step = 0; step <= 16; step++) {
      const idx = Math.min(255, Math.round(((16 - step) / 16) * 255));
      const r = lut[idx * 3];
      const g = lut[idx * 3 + 1];
      const b = lut[idx * 3 + 2];
      stops.push(`rgb(${r},${g},${b}) ${((step / 16) * 100).toFixed(1)}%`);
    }
    return `linear-gradient(to bottom, ${stops.join(', ')})`;
  }, [dspControls]);

  // Compute physical millimeter scaling factor for calipers
  const physicalScale = useMemo(() => {
    if (viewMode === 'dsc' && projectionMeta) {
      return { mmPerPxX: projectionMeta.mmPerPixelX, mmPerPxY: projectionMeta.mmPerPixelY };
    }
    // Original DP-50 800x600 screen capture scaled into 640x480 logical viewport
    if (activeAsset?.dcmRegion) {
      const scaleFactor = 800 / CANVAS_W;
      return {
        mmPerPxX: activeAsset.dcmRegion.phyDeltaXCmPerPx * 10 * scaleFactor,
        mmPerPxY: activeAsset.dcmRegion.phyDeltaYCmPerPx * 10 * scaleFactor,
      };
    }
    const depthMm = activeAsset?.vm?.depthMm ?? 40;
    const fallback = depthMm / (CANVAS_H - 40);
    return { mmPerPxX: fallback, mmPerPxY: fallback };
  }, [viewMode, projectionMeta, activeAsset]);

  const toLogicalPoint = useCallback((e: React.MouseEvent<SVGSVGElement>): Point2D => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * CANVAS_W;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * CANVAS_H;
    return {
      x: Math.max(0, Math.min(CANVAS_W, x)),
      y: Math.max(0, Math.min(CANVAS_H, y)),
    };
  }, []);

  const handleSvgMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    const pt = toLogicalPoint(e);
    if (toolMode === 'pointer') {
      if (scanMode === 'BM' && viewMode === 'dsc') {
        setDraggingMLine(true);
        const minX = projectionMeta?.scanOriginX ?? 44;
        const span = Math.max(40, projectionMeta?.scanWidthPx ?? CANVAS_W - 88);
        setMLineNorm(Math.max(0, Math.min(1, (pt.x - minX) / span)));
      }
      return;
    }
    setDraftCaliper({ kind: toolMode, p1: pt, p2: pt });
  };

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const pt = toLogicalPoint(e);
    if (draggingMLine && scanMode === 'BM' && viewMode === 'dsc') {
      const minX = projectionMeta?.scanOriginX ?? 44;
      const span = Math.max(40, projectionMeta?.scanWidthPx ?? CANVAS_W - 88);
      setMLineNorm(Math.max(0, Math.min(1, (pt.x - minX) / span)));
      return;
    }
    if (draftCaliper) {
      setDraftCaliper({ ...draftCaliper, p2: pt });
    }
  };

  const handleSvgMouseUp = () => {
    if (draggingMLine) {
      setDraggingMLine(false);
    }
    if (draftCaliper) {
      const distPx = Math.hypot(
        draftCaliper.p2.x - draftCaliper.p1.x,
        draftCaliper.p2.y - draftCaliper.p1.y,
      );
      if (distPx >= 4) {
        setCalipers((prev) => [
          ...prev,
          { id: Date.now() + prev.length, kind: draftCaliper.kind, p1: draftCaliper.p1, p2: draftCaliper.p2 },
        ]);
      }
      setDraftCaliper(null);
    }
  };

  const computeMeasurementText = (m: { kind: 'distance' | 'ellipse'; p1: Point2D; p2: Point2D }) => {
    const dxMm = Math.abs(m.p2.x - m.p1.x) * physicalScale.mmPerPxX;
    const dyMm = Math.abs(m.p2.y - m.p1.y) * physicalScale.mmPerPxY;
    if (m.kind === 'distance') {
      const distMm = Math.hypot(dxMm, dyMm);
      return distMm >= 10 ? `${(distMm / 10).toFixed(2)} cm` : `${distMm.toFixed(1)} mm`;
    }
    const rx = dxMm / 2;
    const ry = dyMm / 2;
    const areaCm2 = (Math.PI * rx * ry) / 100;
    const circCm = (Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)))) / 10;
    return `${areaCm2.toFixed(2)} cm² (C ${circCm.toFixed(2)} cm)`;
  };

  const handleExportPng = () => {
    if (!bCanvasRef.current) return;
    const link = document.createElement('a');
    link.download = `${activeAsset?.assetId ?? 'dp50-frame'}-f${frameIndex + 1}.png`;
    link.href = bCanvasRef.current.toDataURL('image/png');
    link.click();
  };

  const updateTgcBand = (index: number, value: number) => {
    const next = [...dspControls.tgc];
    next[index] = value;
    onChangeDspControls({ ...dspControls, tgc: next });
  };

  const depthCm = (activeAsset?.vm?.depthMm ?? 37) / 10;
  const focusCm = (activeAsset?.vm?.focusDepthMm ?? 15) / 10;
  const depthTicks = useMemo(() => {
    const stepCm = depthCm <= 4.5 ? 0.5 : depthCm <= 10 ? 1 : 2;
    const ticks: number[] = [];
    for (let d = 0; d <= depthCm + 0.01; d += stepCm) {
      ticks.push(Number(d.toFixed(1)));
    }
    return ticks;
  }, [depthCm]);

  const mLineX = useMemo(() => {
    if (!projectionMeta) return CANVAS_W * mLineNorm;
    return projectionMeta.scanOriginX + projectionMeta.scanWidthPx * mLineNorm;
  }, [projectionMeta, mLineNorm]);

  const activeDefaults = useMemo(
    () => createDefaultDspControls(activeAsset?.vm ?? null, activeAsset?.backend ?? null),
    [activeAsset?.vm, activeAsset?.backend],
  );

  return (
    <div className="flex h-[calc(100vh-3.5rem)] w-full overflow-hidden bg-[#07090E] text-slate-100">
      {/* LEFT RAIL: Patient & Exam Asset Filmstrip */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800 bg-[#0D121B] xl:w-72">
        <div className="border-b border-slate-800 px-3.5 py-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              Exam Filmstrip
            </span>
            <span className="font-mono text-[11px] tabular-nums text-cyan-400">
              {filteredAssets.length} / {archive.assets.length}
            </span>
          </div>
          <select
            aria-label="Filter by patient"
            value={patientFilter}
            onChange={(e) => setPatientFilter(e.target.value)}
            className="mt-2 w-full rounded border border-slate-700 bg-[#07090E] px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
          >
            <option value="all">All Patients ({archive.patients.length})</option>
            {archive.patients.map((p) => (
              <option key={p.patientIndex} value={String(p.patientIndex)}>
                {p.name} — {p.speciesLabel.split(' ')[0]} ({p.patientId})
              </option>
            ))}
          </select>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
          {filteredAssets.map((asset) => {
            const selected = asset.assetId === activeAsset?.assetId;
            const p = asset.patientIndex !== null ? patientMap.get(asset.patientIndex) : null;
            const probe = asset.vm?.probeName ?? asset.dcmRegion?.probeName ?? 'DP-50';
            const exam = asset.backend?.examModeCaption ?? asset.dcmRegion?.examName ?? 'Ultrasound';
            const probeGeom = asset.vm?.probeType === 'convex' ? 'Convex' : 'Linear';
            return (
              <button
                key={asset.assetId}
                type="button"
                onClick={() => onSelectAsset(asset.assetId)}
                className={`group w-full rounded border text-left transition-colors ${
                  selected
                    ? 'border-cyan-500 bg-[#121D2D]'
                    : 'border-slate-800 bg-[#0A0F17] hover:border-slate-700 hover:bg-[#101826]'
                }`}
              >
                <div className="relative aspect-[4/3] w-full overflow-hidden rounded-t bg-black">
                  {asset.thumbnailUrl ? (
                    <img
                      src={asset.thumbnailUrl}
                      alt={`${probe} ${exam} capture`}
                      className="h-full w-full object-cover opacity-90 transition-opacity group-hover:opacity-100"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center font-mono text-xs text-slate-500">
                      RAW BEAM DATA
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/90 via-black/60 to-transparent px-2 py-1.5 font-mono text-[10px] tabular-nums">
                    <span className="font-medium text-cyan-300">{probe}</span>
                    <span className="text-slate-300">
                      {asset.hasRawBeamData ? `${asset.frameCount}F DSC` : 'SCREEN'}
                    </span>
                  </div>
                </div>
                <div className="px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-slate-100">
                      {p ? p.name : 'DP-50 Study'} · {exam}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-slate-400">
                      {probeGeom}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-slate-500">
                    <span className="truncate">{asset.assetId}</span>
                    <span>
                      {asset.vm ? `${(asset.vm.depthMm / 10).toFixed(1)}cm` : ''}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* CENTER: Authentic Mindray DP-50 Monitor + Caliper Overlay + Cine Transport */}
      <section className="flex min-w-0 flex-1 flex-col bg-[#07090E]">
        {/* Single-row clinical instrument bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#0D121B] px-3.5 py-2">
          <div className="flex items-center gap-1.5">
            <div className="flex rounded border border-slate-700 bg-[#07090E] p-0.5 text-xs">
              <button
                type="button"
                disabled={!activeAsset?.hasRawBeamData}
                onClick={() => setViewMode('dsc')}
                className={`rounded-sm px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'dsc'
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40'
                }`}
              >
                Live DSP
              </button>
              <button
                type="button"
                disabled={!activeAsset?.thumbnailUrl}
                onClick={() => setViewMode('screen')}
                className={`rounded-sm px-2.5 py-1 font-medium transition-colors ${
                  viewMode === 'screen'
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40'
                }`}
              >
                Original DP-50 Screen
              </button>
            </div>

            {viewMode === 'dsc' && activeAsset?.hasRawBeamData && (
              <div className="flex rounded border border-slate-700 bg-[#07090E] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setScanMode('B')}
                  className={`rounded-sm px-2 py-1 font-mono text-[11px] font-medium ${
                    scanMode === 'B'
                      ? 'bg-slate-700 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  B
                </button>
                <button
                  type="button"
                  onClick={() => setScanMode('BM')}
                  className={`flex items-center gap-1 rounded-sm px-2 py-1 font-mono text-[11px] font-medium ${
                    scanMode === 'BM'
                      ? 'bg-slate-700 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Activity className="h-3 w-3" />
                  B+M
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setToolMode(toolMode === 'distance' ? 'pointer' : 'distance')}
              title="Calibrated Distance Caliper (mm/cm)"
              className={`flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium transition-colors ${
                toolMode === 'distance'
                  ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-700 bg-[#07090E] text-slate-300 hover:border-slate-600'
              }`}
            >
              <Ruler className="h-3.5 w-3.5" />
              Dist
            </button>
            <button
              type="button"
              onClick={() => setToolMode(toolMode === 'ellipse' ? 'pointer' : 'ellipse')}
              title="Calibrated Ellipse Area Caliper (cm²)"
              className={`flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium transition-colors ${
                toolMode === 'ellipse'
                  ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-700 bg-[#07090E] text-slate-300 hover:border-slate-600'
              }`}
            >
              <Circle className="h-3.5 w-3.5" />
              Area
            </button>
            {calipers.length > 0 && (
              <button
                type="button"
                onClick={() => setCalipers([])}
                title="Clear all calipers"
                className="flex items-center gap-1 rounded border border-slate-700 bg-[#07090E] px-2 py-1 text-xs text-slate-400 hover:border-rose-500/50 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowHud((v) => !v)}
              title="Toggle DP-50 Clinical HUD"
              className="flex items-center gap-1 rounded border border-slate-700 bg-[#07090E] px-2 py-1 text-xs text-slate-300 hover:border-slate-600"
            >
              {showHud ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              HUD
            </button>
            {viewMode === 'dsc' && activeAsset?.hasRawBeamData && (
              <button
                type="button"
                onClick={handleExportPng}
                title="Export scan-converted frame as PNG"
                className="flex items-center gap-1 rounded border border-slate-700 bg-[#07090E] px-2 py-1 text-xs text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300"
              >
                <Download className="h-3.5 w-3.5" />
                PNG
              </button>
            )}
          </div>
        </div>

        {/* Ultrasound Monitor Stage */}
        <div
          ref={monitorRef}
          className="relative flex flex-1 flex-col items-center justify-center overflow-hidden p-3"
        >
          <div className="relative flex w-full max-w-[780px] flex-col overflow-hidden rounded border border-slate-800 bg-black shadow-2xl">
            {/* B-Mode / Original DP-50 Monitor Viewport */}
            <div className="relative aspect-[4/3] w-full bg-black select-none">
              {viewMode === 'dsc' && activeAsset?.hasRawBeamData ? (
                <canvas
                  ref={bCanvasRef}
                  width={CANVAS_W}
                  height={CANVAS_H}
                  className="h-full w-full object-contain"
                />
              ) : activeAsset?.thumbnailUrl ? (
                <img
                  src={activeAsset.thumbnailUrl}
                  alt="Original Mindray DP-50 Screen Capture"
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center font-mono text-sm text-slate-500">
                  Select a Mindray DP-50 exam asset to begin simulation.
                </div>
              )}

              {/* Authentic Mindray DP-50 Clinical HUD Overlay (shown on Live DSP view) */}
              {showHud && viewMode === 'dsc' && activeAsset && (
                <>
                  {/* Top clinical header strip */}
                  <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between bg-gradient-to-b from-black/85 via-black/45 to-transparent px-3.5 py-2 font-mono text-[11px] leading-tight">
                    <div>
                      <div className="flex items-center gap-2 text-cyan-300">
                        <span className="font-semibold tracking-wide">MINDRAY</span>
                        <span className="text-slate-300">{archive.machineType}</span>
                        <span className="text-slate-500">
                          {activeAsset.appXml?.sysSoftBuild ?? '5.4.1'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-slate-200">
                        {activePatient
                          ? `${activePatient.name} · ${activePatient.patientId} · ${activePatient.sexLabel} · ${activePatient.ageDisplay ?? activePatient.speciesLabel.split(' ')[0]}`
                          : activeAsset.assetId}
                      </div>
                    </div>
                    <div className="text-right tabular-nums text-slate-300">
                      <div>{activeAsset.captureDateDisplay}</div>
                      <div className="mt-0.5 text-cyan-300/90">
                        AP {(activeAsset.vm?.acousticPowerPct ?? 95.8).toFixed(1)}% ·{' '}
                        {activeAsset.vm?.mitiLabel ?? 'MI 0.7 TIS 0.1'}
                      </div>
                    </div>
                  </div>

                  {/* Left DP-50 Acoustic Parameter Readout Column */}
                  <div className="pointer-events-none absolute top-14 left-3 font-mono text-[10px] leading-4 tabular-nums text-slate-300/90">
                    <div className="font-semibold text-cyan-300">
                      {activeAsset.vm?.probeName ?? '75L38EA'}
                    </div>
                    <div className="text-slate-400">
                      {activeAsset.backend?.examModeCaption ?? 'Abdomen'}
                    </div>
                    <div className="mt-1.5 space-y-0.5">
                      <div>B G{dspControls.gain}</div>
                      <div>FR {Math.round(activeAsset.vm?.frameRateHz ?? 55)}</div>
                      <div>D {depthCm.toFixed(1)}cm</div>
                      <div>DR {dspControls.dynamicRange}</div>
                      <div>iClear {dspControls.iClear}</div>
                      <div>Map {dspControls.grayMap}</div>
                      {dspControls.thiBoost && <div className="text-amber-300">THI ON</div>}
                      {activeAsset.backend?.spaceCompSwitch && <div>iBeam</div>}
                    </div>
                  </div>

                  {/* Right Grayscale Ramp + Calibrated Depth Ruler + Focus Marker */}
                  <div className="pointer-events-none absolute inset-y-12 right-2.5 flex items-stretch gap-2">
                    {/* Vertical Grayscale / Tint Ramp LUT */}
                    <div className="flex flex-col items-center justify-between">
                      <span className="font-mono text-[9px] text-slate-400">255</span>
                      <div
                        className="my-1 w-2.5 flex-1 border border-slate-700"
                        style={{ background: lutGradientCss }}
                      />
                      <span className="font-mono text-[9px] text-slate-400">0</span>
                    </div>

                    {/* Depth Scale Ruler */}
                    <div className="relative w-10 border-l border-slate-700/80 font-mono text-[9px] tabular-nums text-slate-400">
                      {depthTicks.map((cm) => {
                        const pct = Math.min(100, (cm / Math.max(0.1, depthCm)) * 100);
                        return (
                          <div
                            key={cm}
                            style={{ top: `${pct}%` }}
                            className="absolute left-0 flex -translate-y-1/2 items-center gap-1"
                          >
                            <span className="h-px w-1.5 bg-slate-500" />
                            <span>{cm}</span>
                          </div>
                        );
                      })}
                      {/* Focus depth marker triangle */}
                      <div
                        style={{
                          top: `${Math.max(4, Math.min(96, (focusCm / Math.max(0.1, depthCm)) * 100))}%`,
                        }}
                        className="absolute -left-2 -translate-y-1/2 text-[11px] font-bold text-cyan-400"
                      >
                        ◂
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Interactive SVG Caliper & M-Line Overlay */}
              <svg
                viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
                onMouseDown={handleSvgMouseDown}
                onMouseMove={handleSvgMouseMove}
                onMouseUp={handleSvgMouseUp}
                onMouseLeave={handleSvgMouseUp}
                className={`absolute inset-0 h-full w-full ${
                  toolMode !== 'pointer'
                    ? 'cursor-crosshair'
                    : scanMode === 'BM' && viewMode === 'dsc'
                      ? 'cursor-ew-resize'
                      : 'cursor-default'
                }`}
              >
                {/* M-Mode Sampling Line when B+M Mode is active */}
                {viewMode === 'dsc' && scanMode === 'BM' && (
                  <g>
                    <line
                      x1={mLineX}
                      y1={16}
                      x2={mLineX}
                      y2={CANVAS_H - 12}
                      stroke="#06B6D4"
                      strokeWidth="1.5"
                      strokeDasharray="5 4"
                    />
                    <polygon
                      points={`${mLineX - 5},12 ${mLineX + 5},12 ${mLineX},20`}
                      fill="#06B6D4"
                    />
                  </g>
                )}

                {/* Existing & Draft Measurements */}
                {[...calipers, ...(draftCaliper ? [{ id: -1, ...draftCaliper }] : [])].map(
                  (m, idx) => {
                    const color = m.id === -1 ? '#38BDF8' : '#22D3EE';
                    const label = computeMeasurementText(m);
                    if (m.kind === 'distance') {
                      const midX = (m.p1.x + m.p2.x) / 2;
                      const midY = (m.p1.y + m.p2.y) / 2 - 8;
                      return (
                        <g key={m.id}>
                          <line
                            x1={m.p1.x}
                            y1={m.p1.y}
                            x2={m.p2.x}
                            y2={m.p2.y}
                            stroke={color}
                            strokeWidth="1.5"
                            strokeDasharray="4 3"
                          />
                          {[m.p1, m.p2].map((pt, i) => (
                            <g key={i}>
                              <line
                                x1={pt.x - 5}
                                y1={pt.y}
                                x2={pt.x + 5}
                                y2={pt.y}
                                stroke="#FACC15"
                                strokeWidth="1.5"
                              />
                              <line
                                x1={pt.x}
                                y1={pt.y - 5}
                                x2={pt.x}
                                y2={pt.y + 5}
                                stroke="#FACC15"
                                strokeWidth="1.5"
                              />
                            </g>
                          ))}
                          <text
                            x={midX}
                            y={midY}
                            fill="#FACC15"
                            fontSize="11"
                            fontFamily="IBM Plex Mono, monospace"
                            textAnchor="middle"
                          >
                            {m.id === -1 ? label : `${idx + 1}: ${label}`}
                          </text>
                        </g>
                      );
                    }
                    const cx = (m.p1.x + m.p2.x) / 2;
                    const cy = (m.p1.y + m.p2.y) / 2;
                    const rx = Math.abs(m.p2.x - m.p1.x) / 2;
                    const ry = Math.abs(m.p2.y - m.p1.y) / 2;
                    return (
                      <g key={m.id}>
                        <ellipse
                          cx={cx}
                          cy={cy}
                          rx={rx}
                          ry={ry}
                          fill="rgba(6, 182, 212, 0.12)"
                          stroke={color}
                          strokeWidth="1.5"
                          strokeDasharray="4 3"
                        />
                        <text
                          x={cx}
                          y={Math.max(14, cy - ry - 6)}
                          fill="#FACC15"
                          fontSize="11"
                          fontFamily="IBM Plex Mono, monospace"
                          textAnchor="middle"
                        >
                          {m.id === -1 ? label : `${idx + 1}: ${label}`}
                        </text>
                      </g>
                    );
                  },
                )}
              </svg>

              {/* Caliper Summary Readout Box (authentic Mindray bottom-left clinical box) */}
              {calipers.length > 0 && (
                <div className="pointer-events-none absolute bottom-2.5 left-3 rounded border border-slate-700/80 bg-black/80 px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-amber-300">
                  {calipers.map((m, idx) => (
                    <div key={m.id}>
                      {idx + 1} {m.kind === 'distance' ? 'Dist' : 'Area'} {computeMeasurementText(m)}
                    </div>
                  ))}
                </div>
              )}

              {loadingFrame && (
                <div className="pointer-events-none absolute right-3 bottom-2.5 rounded bg-black/80 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
                  Decoding beam frame...
                </div>
              )}
            </div>

            {/* B+M Mode Lower Time-Motion Sweep Panel */}
            {viewMode === 'dsc' && scanMode === 'BM' && activeAsset?.hasRawBeamData && (
              <div className="relative border-t border-slate-800 bg-black">
                <div className="flex items-center justify-between border-b border-slate-900 px-3 py-1 font-mono text-[10px] text-slate-400">
                  <span className="text-cyan-400">
                    M-MODE SWEEP · BEAM LINE {Math.round(mLineNorm * (projectionMeta?.numLines ?? 128))} /{' '}
                    {projectionMeta?.numLines ?? 128}
                  </span>
                  <span>Drag across B-mode image to reposition M-line</span>
                </div>
                <canvas
                  ref={mCanvasRef}
                  width={CANVAS_W}
                  height={MMODE_H}
                  className="h-36 w-full object-fill"
                />
              </div>
            )}
          </div>
        </div>

        {/* Bottom Cine Playback & Beam Telemetry Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-[#0D121B] px-4 py-2.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!activeAsset || activeAsset.frameCount <= 1}
              onClick={() => setIsPlaying((p) => !p)}
              className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-[#07090E] text-cyan-300 hover:border-cyan-500 disabled:opacity-40"
              title={isPlaying ? 'Pause cine loop' : 'Play cine loop'}
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              disabled={!activeAsset || activeAsset.frameCount <= 1}
              onClick={() =>
                setFrameIndex((prev) =>
                  activeAsset ? (prev - 1 + activeAsset.frameCount) % activeAsset.frameCount : 0,
                )
              }
              className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-[#07090E] text-slate-300 hover:border-slate-500 disabled:opacity-40"
              title="Previous frame"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={!activeAsset || activeAsset.frameCount <= 1}
              onClick={() =>
                setFrameIndex((prev) => (activeAsset ? (prev + 1) % activeAsset.frameCount : 0))
              }
              className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-[#07090E] text-slate-300 hover:border-slate-500 disabled:opacity-40"
              title="Next frame"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <span className="ml-1.5 font-mono text-xs tabular-nums text-slate-200">
              Frame {Math.min(frameIndex + 1, activeAsset?.frameCount ?? 1)} /{' '}
              {activeAsset?.frameCount ?? 1}
            </span>
          </div>

          <div className="flex flex-1 items-center gap-3 min-w-[160px] max-w-md">
            <input
              type="range"
              min={0}
              max={Math.max(0, (activeAsset?.frameCount ?? 1) - 1)}
              value={frameIndex}
              disabled={!activeAsset || activeAsset.frameCount <= 1}
              onChange={(e) => setFrameIndex(Number(e.target.value))}
              aria-label="Cine frame scrubber"
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded bg-slate-800 accent-cyan-400"
            />
            <select
              aria-label="Playback speed"
              value={fps}
              onChange={(e) => setFps(Number(e.target.value))}
              className="rounded border border-slate-700 bg-[#07090E] px-2 py-1 font-mono text-[11px] text-slate-300 focus:border-cyan-500 focus:outline-none"
            >
              <option value={6}>6 FPS</option>
              <option value={12}>12 FPS</option>
              <option value={24}>24 FPS</option>
              <option value={30}>30 FPS</option>
            </select>
          </div>

          <div className="hidden items-center gap-3 font-mono text-[11px] tabular-nums text-slate-400 lg:flex">
            {projectionMeta && viewMode === 'dsc' ? (
              <>
                <span>
                  {projectionMeta.numLines}L × {projectionMeta.numSamples}S
                </span>
                <span>{projectionMeta.mmPerPixelX.toFixed(3)} mm/px</span>
              </>
            ) : (
              <span>{activeAsset?.assetType ?? 'FRM'}</span>
            )}
          </div>
        </div>
      </section>

      {/* RIGHT CONSOLE: Mindray DP-50 Hardware DSP & 8-Band TGC Deck */}
      <aside className="flex w-72 shrink-0 flex-col border-l border-slate-800 bg-[#0D121B] xl:w-80">
        <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-3">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-3.5 w-3.5 text-cyan-400" />
            <span className="text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
              DP-50 DSP Console
            </span>
          </div>
          <button
            type="button"
            onClick={onResetDspControls}
            title="Restore parameters from BackEndSystem.txt"
            className="flex items-center gap-1 rounded border border-slate-700 bg-[#07090E] px-2 py-0.5 text-[11px] text-slate-300 hover:border-cyan-500 hover:text-cyan-300"
          >
            <RotateCcw className="h-3 w-3" />
            Preset
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-4">
          {/* 8-Band TGC Physical Slide Potentiometer Bank */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                8-Band TGC (Near → Far)
              </span>
              <button
                type="button"
                onClick={() =>
                  onChangeDspControls({ ...dspControls, tgc: [...activeDefaults.tgc] })
                }
                className="font-mono text-[10px] text-cyan-400 hover:underline"
              >
                Backup TGC
              </button>
            </div>
            <div className="space-y-1.5 rounded border border-slate-800 bg-[#07090E] p-2.5">
              {dspControls.tgc.map((val, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <span className="w-6 font-mono text-[10px] tabular-nums text-slate-500">
                    T{idx + 1}
                  </span>
                  <div className="relative flex flex-1 items-center">
                    <div className="pointer-events-none absolute left-1/2 h-2.5 w-px -translate-x-1/2 bg-slate-700" />
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={val}
                      onChange={(e) => updateTgcBand(idx, Number(e.target.value))}
                      aria-label={`TGC depth band ${idx + 1}`}
                      className="relative z-10 h-1.5 w-full cursor-pointer appearance-none rounded bg-slate-800 accent-cyan-400"
                    />
                  </div>
                  <span className="w-7 text-right font-mono text-[10px] tabular-nums text-slate-300">
                    {val}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Core Acoustic Sliders: Gain, Dynamic Range, Zoom, Rejection */}
          <div className="space-y-3 border-t border-slate-800 pt-3">
            <div>
              <div className="mb-1 flex justify-between text-xs">
                <span className="text-slate-400">B-Mode Gain</span>
                <span className="font-mono tabular-nums text-cyan-300">G{dspControls.gain}</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={dspControls.gain}
                onChange={(e) =>
                  onChangeDspControls({ ...dspControls, gain: Number(e.target.value) })
                }
                className="h-1.5 w-full cursor-pointer appearance-none rounded bg-slate-800 accent-cyan-400"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs">
                <span className="text-slate-400">Dynamic Range</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {dspControls.dynamicRange} dB
                </span>
              </div>
              <input
                type="range"
                min={30}
                max={140}
                step={5}
                value={dspControls.dynamicRange}
                onChange={(e) =>
                  onChangeDspControls({ ...dspControls, dynamicRange: Number(e.target.value) })
                }
                className="h-1.5 w-full cursor-pointer appearance-none rounded bg-slate-800 accent-cyan-400"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs">
                <span className="text-slate-400">Depth Zoom</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {dspControls.depthZoom.toFixed(2)}×
                </span>
              </div>
              <input
                type="range"
                min={0.8}
                max={2.4}
                step={0.05}
                value={dspControls.depthZoom}
                onChange={(e) =>
                  onChangeDspControls({ ...dspControls, depthZoom: Number(e.target.value) })
                }
                className="h-1.5 w-full cursor-pointer appearance-none rounded bg-slate-800 accent-cyan-400"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs">
                <span className="text-slate-400">Echo Rejection</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {dspControls.rejection}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={40}
                value={dspControls.rejection}
                onChange={(e) =>
                  onChangeDspControls({ ...dspControls, rejection: Number(e.target.value) })
                }
                className="h-1.5 w-full cursor-pointer appearance-none rounded bg-slate-800 accent-cyan-400"
              />
            </div>
          </div>

          {/* Mindray iClear & Gray Map Controls */}
          <div className="space-y-3 border-t border-slate-800 pt-3">
            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="text-slate-400">iClear Speckle Reduction</span>
                <span className="font-mono text-cyan-300">Lv {dspControls.iClear}</span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {[0, 1, 2, 3, 4].map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => onChangeDspControls({ ...dspControls, iClear: lvl })}
                    className={`rounded border py-1 font-mono text-xs transition-colors ${
                      dspControls.iClear === lvl
                        ? 'border-cyan-500 bg-cyan-500/20 text-cyan-300'
                        : 'border-slate-800 bg-[#07090E] text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    {lvl === 0 ? 'OFF' : lvl}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="text-slate-400">Gray Map</span>
                <span className="font-mono text-slate-200">Map {dspControls.grayMap}</span>
              </div>
              <div className="grid grid-cols-8 gap-1">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onChangeDspControls({ ...dspControls, grayMap: m })}
                    className={`rounded border py-1 font-mono text-[11px] transition-colors ${
                      dspControls.grayMap === m
                        ? 'border-cyan-500 bg-cyan-500/20 text-cyan-300'
                        : 'border-slate-800 bg-[#07090E] text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-xs text-slate-400">Tint / Colorize LUT</div>
              <div className="grid grid-cols-3 gap-1">
                {TINT_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeDspControls({ ...dspControls, tint: opt.id })}
                    className={`rounded border py-1 text-xs transition-colors ${
                      dspControls.tint === opt.id
                        ? 'border-cyan-500 bg-cyan-500/20 text-cyan-300'
                        : 'border-slate-800 bg-[#07090E] text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Hardware Switches: THI, H-Flip, V-Flip, Invert */}
          <div className="grid grid-cols-2 gap-1.5 border-t border-slate-800 pt-3">
            <button
              type="button"
              onClick={() =>
                onChangeDspControls({ ...dspControls, thiBoost: !dspControls.thiBoost })
              }
              className={`flex items-center justify-center gap-1.5 rounded border py-1.5 text-xs font-medium ${
                dspControls.thiBoost
                  ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-800 bg-[#07090E] text-slate-400 hover:border-slate-700'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              THI
            </button>
            <button
              type="button"
              onClick={() => onChangeDspControls({ ...dspControls, invert: !dspControls.invert })}
              className={`rounded border py-1.5 text-xs font-medium ${
                dspControls.invert
                  ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-800 bg-[#07090E] text-slate-400 hover:border-slate-700'
              }`}
            >
              Invert
            </button>
            <button
              type="button"
              onClick={() => onChangeDspControls({ ...dspControls, hFlip: !dspControls.hFlip })}
              className={`flex items-center justify-center gap-1.5 rounded border py-1.5 text-xs font-medium ${
                dspControls.hFlip
                  ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-800 bg-[#07090E] text-slate-400 hover:border-slate-700'
              }`}
            >
              <FlipHorizontal2 className="h-3.5 w-3.5" />
              L/R Flip
            </button>
            <button
              type="button"
              onClick={() => onChangeDspControls({ ...dspControls, vFlip: !dspControls.vFlip })}
              className={`flex items-center justify-center gap-1.5 rounded border py-1.5 text-xs font-medium ${
                dspControls.vFlip
                  ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                  : 'border-slate-800 bg-[#07090E] text-slate-400 hover:border-slate-700'
              }`}
            >
              <FlipVertical2 className="h-3.5 w-3.5" />
              U/D Flip
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
