import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Circle,
  Crosshair,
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
import {
  applyDspControlsToRgba,
  type Dp50DicomDecodedFrame,
} from '../lib/dicomParser';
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
import type {
  Dp50AssetBundle,
  Dp50MachineMeasurement,
  Dp50PatientRecord,
} from '../lib/dp50Parsers';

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
type AssetKindFilter = 'all' | 'cin' | 'frm' | 'dcm' | 'measured';

const dicomThumbCache = new Map<string, string>();

const DicomFilmstripThumb: React.FC<{ asset: Dp50AssetBundle }> = ({ asset }) => {
  const [url, setUrl] = useState<string | null>(() => dicomThumbCache.get(asset.assetId) ?? null);

  useEffect(() => {
    if (url || !asset.loadDicomFrame) return;
    let cancelled = false;
    asset
      .loadDicomFrame(0)
      .then((frame) => {
        if (cancelled || !frame) return;
        if (frame.kind === 'jpeg') {
          const blob = new Blob([new Uint8Array(frame.bytes)], { type: 'image/jpeg' });
          const nextUrl = URL.createObjectURL(blob);
          dicomThumbCache.set(asset.assetId, nextUrl);
          setUrl(nextUrl);
        } else {
          const c = document.createElement('canvas');
          c.width = frame.width;
          c.height = frame.height;
          const ctx = c.getContext('2d');
          if (!ctx) return;
          ctx.putImageData(
            new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height),
            0,
            0,
          );
          const nextUrl = c.toDataURL('image/jpeg', 0.78);
          dicomThumbCache.set(asset.assetId, nextUrl);
          setUrl(nextUrl);
        }
      })
      .catch(() => {
        // Keep placeholder if unreadable
      });
    return () => {
      cancelled = true;
    };
  }, [asset, url]);

  if (url) {
    return (
      <img
        src={url}
        alt={`${asset.assetId} DICOM preview`}
        loading="lazy"
        className="h-full w-full object-cover opacity-90 transition-opacity group-hover:opacity-100"
      />
    );
  }
  return (
    <div className="flex h-full w-full items-center justify-center font-mono text-[11px] text-cyan-400/80">
      DICOM {asset.dicom ? `${asset.dicom.columns}×${asset.dicom.rows}` : ''}
    </div>
  );
};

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

/**
 * Project a saved Mindray DP-50 1024x768 machine caliper point (app.dat) onto our Live DSP 640x480 canvas
 * using DcmRegionPara.txt (VirX, VirY, PhyDeltaX/Y) + active DSC projection metadata & flips.
 */
function projectMachinePointToCanvas(
  rawX: number,
  rawY: number,
  asset: Dp50AssetBundle,
  meta: DscProjectionMeta | null,
  controls: Dp50DspControls,
): Point2D {
  const rect = asset.appXml?.imageRect ?? {
    left: asset.dcmRegion?.x0 ?? 224,
    top: asset.dcmRegion?.y0 ?? 69,
    right: asset.dcmRegion?.x1 ?? 864,
    bottom: asset.dcmRegion?.y1 ?? 551,
  };
  const roiX = rawX - rect.left;
  const roiY = rawY - rect.top;

  if (meta && asset.dcmRegion) {
    const physXmm = (roiX - asset.dcmRegion.virX) * (asset.dcmRegion.phyDeltaXCmPerPx * 10);
    const physYmm = (roiY - asset.dcmRegion.virY) * (asset.dcmRegion.phyDeltaYCmPerPx * 10);

    const xSigned = controls.hFlip ? -physXmm : physXmm;
    const ySigned = controls.vFlip ? meta.depthMm - physYmm : physYmm;

    const centerX =
      meta.probeType === 'convex' ? CANVAS_W * 0.5 : meta.scanOriginX + meta.scanWidthPx * 0.5;
    const topOriginY = meta.scanOriginY;

    return {
      x: Math.max(4, Math.min(CANVAS_W - 4, centerX + xSigned / meta.mmPerPixelX)),
      y: Math.max(4, Math.min(CANVAS_H - 4, topOriginY + ySigned / meta.mmPerPixelY)),
    };
  }

  // Fallback linear normalization within imageRect
  const normX = roiX / Math.max(1, rect.right - rect.left);
  const normY = roiY / Math.max(1, rect.bottom - rect.top);
  return {
    x: Math.max(4, Math.min(CANVAS_W - 4, (controls.hFlip ? 1 - normX : normX) * CANVAS_W)),
    y: Math.max(4, Math.min(CANVAS_H - 4, (controls.vFlip ? 1 - normY : normY) * CANVAS_H)),
  };
}

export const Dp50WorkstationView: React.FC<Dp50WorkstationViewProps> = ({
  archive,
  selectedAssetId,
  onSelectAsset,
  dspControls,
  onChangeDspControls,
  onResetDspControls,
}) => {
  const [patientFilter, setPatientFilter] = useState<string>('all');
  const [kindFilter, setKindFilter] = useState<AssetKindFilter>('all');
  const [viewMode, setViewMode] = useState<'dsc' | 'screen'>('dsc');
  const [scanMode, setScanMode] = useState<'B' | 'BM'>('B');
  const [toolMode, setToolMode] = useState<ToolMode>('pointer');
  const [showHud, setShowHud] = useState(true);
  const [showMachineCalipers, setShowMachineCalipers] = useState(true);

  const [frameIndex, setFrameIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [fps, setFps] = useState<number>(10);
  const [mLineNorm, setMLineNorm] = useState<number>(0.5);

  const [rawFrameBytes, setRawFrameBytes] = useState<Uint8Array | null>(null);
  const [dicomFrame, setDicomFrame] = useState<Dp50DicomDecodedFrame | null>(null);
  const [mModeFrames, setMModeFrames] = useState<Uint8Array[]>([]);
  const [loadingFrame, setLoadingFrame] = useState(false);
  const [projectionMeta, setProjectionMeta] = useState<DscProjectionMeta | null>(null);

  const [calipers, setCalipers] = useState<CaliperMeasurement[]>([]);
  const [draftCaliper, setDraftCaliper] = useState<{
    kind: 'distance' | 'ellipse';
    p1: Point2D;
    p2: Point2D;
  } | null>(null);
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

  const patientScopedAssets = useMemo(() => {
    if (patientFilter === 'all') return archive.assets;
    const idx = Number.parseInt(patientFilter, 10);
    return archive.assets.filter((a) => a.patientIndex === idx);
  }, [archive.assets, patientFilter]);

  const filterCounts = useMemo(
    () => ({
      all: patientScopedAssets.length,
      cin: patientScopedAssets.filter((a) => a.assetType === 'CIN').length,
      frm: patientScopedAssets.filter((a) => a.assetType === 'FRM' || a.assetType === 'BMP').length,
      dcm: patientScopedAssets.filter((a) => a.assetType === 'DCM').length,
      measured: patientScopedAssets.filter((a) => a.machineMeasurements.length > 0).length,
    }),
    [patientScopedAssets],
  );

  const filteredAssets = useMemo(() => {
    if (kindFilter === 'cin') return patientScopedAssets.filter((a) => a.assetType === 'CIN');
    if (kindFilter === 'frm')
      return patientScopedAssets.filter((a) => a.assetType === 'FRM' || a.assetType === 'BMP');
    if (kindFilter === 'dcm') return patientScopedAssets.filter((a) => a.assetType === 'DCM');
    if (kindFilter === 'measured')
      return patientScopedAssets.filter((a) => a.machineMeasurements.length > 0);
    return patientScopedAssets;
  }, [patientScopedAssets, kindFilter]);

  const isDicomAsset = activeAsset?.assetType === 'DCM' && Boolean(activeAsset.loadDicomFrame);

  // Reset frame, calipers, view mode, and auto-play playable multi-frame cineloops on asset switch
  useEffect(() => {
    setFrameIndex(0);
    setCalipers([]);
    setDraftCaliper(null);
    setMModeFrames([]);
    setDicomFrame(null);
    if (activeAsset) {
      if (activeAsset.assetType === 'DCM' && activeAsset.loadDicomFrame) {
        setViewMode('dsc');
        setScanMode('B');
        setIsPlaying(activeAsset.frameCount > 1);
        if (activeAsset.dicom?.fps) {
          const snapped = activeAsset.dicom.fps >= 25 ? 24 : activeAsset.dicom.fps >= 18 ? 15 : 10;
          setFps(snapped);
        }
      } else {
        setViewMode(activeAsset.hasRawBeamData ? 'dsc' : 'screen');
        setIsPlaying(
          activeAsset.assetType === 'CIN' && activeAsset.hasRawBeamData && activeAsset.frameCount > 1,
        );
      }
    } else {
      setIsPlaying(false);
    }
  }, [activeAsset?.assetId]);

  // Load current raw beam OR DICOM frame lazily from File.slice() or cached sample buffer
  useEffect(() => {
    let cancelled = false;
    if (!activeAsset) {
      setRawFrameBytes(null);
      setDicomFrame(null);
      return;
    }

    if (activeAsset.assetType === 'DCM' && activeAsset.loadDicomFrame) {
      setRawFrameBytes(null);
      setLoadingFrame(true);
      activeAsset
        .loadDicomFrame(frameIndex)
        .then((decoded) => {
          if (!cancelled) {
            setDicomFrame(decoded);
            setLoadingFrame(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setDicomFrame(null);
            setLoadingFrame(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }

    setDicomFrame(null);
    if (!activeAsset.hasRawBeamData || !activeAsset.loadRawFrameBytes) {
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

  // Cine loop playback timer (supports BOTH raw beam CIN loops and multi-frame DICOM cine loops)
  useEffect(() => {
    const hasPlayableFrames = Boolean(
      activeAsset &&
        activeAsset.frameCount > 1 &&
        (activeAsset.hasRawBeamData || activeAsset.assetType === 'DCM'),
    );
    if (!isPlaying || !hasPlayableFrames || !activeAsset) {
      return;
    }
    const delayMs = Math.max(25, Math.round(1000 / Math.max(1, fps)));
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

  // Render native Mindray DICOM (.DCM) frame (uncompressed RGB/Mono or encapsulated JPEG) to B-mode canvas
  useEffect(() => {
    if (!isDicomAsset || !dicomFrame || !bCanvasRef.current) return;
    let cancelled = false;
    const canvas = bCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawRgbaFrame = (rgba: Uint8ClampedArray, srcW: number, srcH: number) => {
      const processed = applyDspControlsToRgba(rgba, srcW, srcH, dspControls, false);
      const off = document.createElement('canvas');
      off.width = srcW;
      off.height = srcH;
      const offCtx = off.getContext('2d');
      if (!offCtx) return;
      offCtx.putImageData(new ImageData(new Uint8ClampedArray(processed), srcW, srcH), 0, 0);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      ctx.drawImage(off, 0, 0, CANVAS_W, CANVAS_H);
      setProjectionMeta(null);
    };

    if (dicomFrame.kind === 'rgba') {
      drawRgbaFrame(dicomFrame.rgba, dicomFrame.width, dicomFrame.height);
      return;
    }

    // Encapsulated JPEG Baseline frame: hardware-accelerated browser decode via createImageBitmap
    const blob = new Blob([new Uint8Array(dicomFrame.bytes)], { type: 'image/jpeg' });
    createImageBitmap(blob)
      .then((bmp) => {
        if (cancelled) {
          bmp.close();
          return;
        }
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
        ctx.drawImage(bmp, 0, 0, CANVAS_W, CANVAS_H);
        bmp.close();

        const isAdjusted =
          dspControls.gain !== 75 ||
          dspControls.dynamicRange !== 90 ||
          dspControls.rejection !== 0 ||
          dspControls.grayMap !== 6 ||
          dspControls.invert ||
          dspControls.tint !== 'off' ||
          dspControls.hFlip ||
          dspControls.vFlip ||
          Math.abs(dspControls.depthZoom - 1) > 0.01;
        if (isAdjusted) {
          const img = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H);
          const processed = applyDspControlsToRgba(img.data, CANVAS_W, CANVAS_H, dspControls, false);
          ctx.putImageData(new ImageData(new Uint8ClampedArray(processed), CANVAS_W, CANVAS_H), 0, 0);
        }
        setProjectionMeta(null);
      })
      .catch(() => {
        // Ignore transient aborted frame decodes while scrubbing rapidly
      });

    return () => {
      cancelled = true;
    };
  }, [isDicomAsset, dicomFrame, dspControls]);

  // Render B+M Mode sweep canvas
  useEffect(() => {
    if (viewMode !== 'dsc' || scanMode !== 'BM' || !mCanvasRef.current) return;
    const framesToUse =
      mModeFrames.length > 0 ? mModeFrames : rawFrameBytes ? [rawFrameBytes] : [];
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

  // Project saved machine calipers (app.dat) onto current Live DSP canvas coordinates
  const projectedMachineCalipers = useMemo(() => {
    if (!activeAsset || viewMode !== 'dsc' || !showMachineCalipers) return [];
    return activeAsset.machineMeasurements.map((m: Dp50MachineMeasurement) => ({
      ...m,
      p1: projectMachinePointToCanvas(m.startX, m.startY, activeAsset, projectionMeta, dspControls),
      p2: projectMachinePointToCanvas(m.endX, m.endY, activeAsset, projectionMeta, dspControls),
    }));
  }, [activeAsset, viewMode, showMachineCalipers, projectionMeta, dspControls]);

  // Compute physical millimeter scaling factor for user-drawn calipers (DSC + DICOM 0018,6011)
  const physicalScale = useMemo(() => {
    if (viewMode === 'dsc' && projectionMeta) {
      return { mmPerPxX: projectionMeta.mmPerPixelX, mmPerPxY: projectionMeta.mmPerPixelY };
    }
    if (activeAsset?.dicom?.usRegion) {
      const scaleX = activeAsset.dicom.columns / CANVAS_W;
      const scaleY = activeAsset.dicom.rows / CANVAS_H;
      return {
        mmPerPxX: activeAsset.dicom.usRegion.phyDeltaXCmPerPx * 10 * scaleX,
        mmPerPxY: activeAsset.dicom.usRegion.phyDeltaYCmPerPx * 10 * scaleY,
      };
    }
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
    if (draggingMLine) setDraggingMLine(false);
    if (draftCaliper) {
      const distPx = Math.hypot(
        draftCaliper.p2.x - draftCaliper.p1.x,
        draftCaliper.p2.y - draftCaliper.p1.y,
      );
      if (distPx >= 4) {
        setCalipers((prev) => [
          ...prev,
          {
            id: Date.now() + prev.length,
            kind: draftCaliper.kind,
            p1: draftCaliper.p1,
            p2: draftCaliper.p2,
          },
        ]);
      }
      setDraftCaliper(null);
    }
  };

  const computeMeasurementText = (m: {
    kind: 'distance' | 'ellipse';
    p1: Point2D;
    p2: Point2D;
  }) => {
    const dxMm = Math.abs(m.p2.x - m.p1.x) * physicalScale.mmPerPxX;
    const dyMm = Math.abs(m.p2.y - m.p1.y) * physicalScale.mmPerPxY;
    if (m.kind === 'distance') {
      const distMm = Math.hypot(dxMm, dyMm);
      return distMm >= 10 ? `${(distMm / 10).toFixed(2)} cm` : `${distMm.toFixed(1)} mm`;
    }
    const rx = dxMm / 2;
    const ry = dyMm / 2;
    const areaCm2 = (Math.PI * rx * ry) / 100;
    const circCm =
      (Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)))) / 10;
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

  const canPlayCine = Boolean(
    activeAsset &&
      activeAsset.frameCount > 1 &&
      ((activeAsset.hasRawBeamData && viewMode === 'dsc') || isDicomAsset),
  );

  return (
    <div className="flex h-[calc(100vh-3.5rem)] w-full overflow-hidden bg-[#07090E] text-slate-100">
      {/* LEFT RAIL: Patient & Exam Asset Filmstrip with CIN / FRM / Measured filters */}
      <aside className="flex w-68 shrink-0 flex-col border-r border-slate-800 bg-[#0D121B] xl:w-76">
        <div className="border-b border-slate-800 px-3 py-2.5 space-y-2">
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
            onChange={(e) => {
              setPatientFilter(e.target.value);
              setKindFilter('all');
            }}
            className="w-full rounded border border-slate-700 bg-[#07090E] px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
          >
            <option value="all">All Patients ({archive.patients.length})</option>
            {archive.patients.map((p) => {
              const cnt = archive.assets.filter((a) => a.patientIndex === p.patientIndex).length;
              return (
                <option key={p.patientIndex} value={String(p.patientIndex)}>
                  {p.name} ({cnt}) — {p.speciesLabel.split(' ')[0]}
                </option>
              );
            })}
          </select>

          {/* Asset Kind Segmented Filter: All | CIN | FRM | DCM | Meas */}
          <div className="grid grid-cols-5 gap-1 text-[10px] font-mono">
            {(
              [
                ['all', `All ${filterCounts.all}`],
                ['cin', `CIN ${filterCounts.cin}`],
                ['frm', `FRM ${filterCounts.frm}`],
                ['dcm', `DCM ${filterCounts.dcm}`],
                ['measured', `Meas ${filterCounts.measured}`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setKindFilter(key)}
                className={`rounded border py-1 text-center tabular-nums transition-colors ${
                  kindFilter === key
                    ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                    : 'border-slate-800 bg-[#07090E] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
          {filteredAssets.map((asset) => {
            const selected = asset.assetId === activeAsset?.assetId;
            const p = asset.patientIndex !== null ? patientMap.get(asset.patientIndex) : null;
            const probe = asset.dicom
              ? 'DICOM US'
              : asset.vm?.probeName ??
                asset.dcmRegion?.probeName ??
                (asset.assetType === 'BMP' ? 'DP-50 OS' : 'DP-50');
            const exam = asset.dicom
              ? asset.frameCount > 1
                ? `Cine ${asset.dicom.columns}×${asset.dicom.rows}`
                : `Still ${asset.dicom.columns}×${asset.dicom.rows}`
              : asset.backend?.examModeCaption ??
                asset.dcmRegion?.examName ??
                (asset.assetType === 'BMP' ? 'Screen BMP' : 'Ultrasound');
            const hasPlayableCine =
              (asset.assetType === 'CIN' && asset.hasRawBeamData && asset.frameCount > 1) ||
              (asset.assetType === 'DCM' && asset.frameCount > 1);
            const statusText =
              asset.assetType === 'DCM'
                ? asset.frameCount > 1
                  ? `DCM ${asset.frameCount}F CINE`
                  : 'DCM RGB'
                : hasPlayableCine
                  ? `CIN ${asset.frameCount}F LIVE`
                  : asset.assetType === 'CIN'
                    ? `CIN Preview (${asset.declaredFrameCount}F)`
                    : asset.hasRawBeamData
                      ? 'FRM DSP'
                      : 'BMP Screen';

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
                  {asset.assetType === 'DCM' ? (
                    <DicomFilmstripThumb asset={asset} />
                  ) : asset.thumbnailUrl ? (
                    <img
                      src={asset.thumbnailUrl}
                      alt={`${probe} ${exam} capture`}
                      loading="lazy"
                      className="h-full w-full object-cover opacity-90 transition-opacity group-hover:opacity-100"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center font-mono text-xs text-slate-500">
                      RAW BEAM DATA
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/95 via-black/65 to-transparent px-2 py-1.5 font-mono text-[10px] tabular-nums">
                    <span className="font-medium text-cyan-300">{probe}</span>
                    <span
                      className={
                        hasPlayableCine
                          ? 'font-semibold text-emerald-400'
                          : asset.assetType === 'DCM'
                            ? 'font-semibold text-sky-300'
                            : asset.hasRawBeamData
                              ? 'text-slate-200'
                              : 'text-slate-400'
                      }
                    >
                      {statusText}
                    </span>
                  </div>
                </div>
                <div className="px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-slate-100">
                      {p ? p.name : 'DP-50 Study'} · {exam}
                    </span>
                    {asset.machineMeasurements.length > 0 && (
                      <span className="shrink-0 font-mono text-[10px] font-medium text-amber-300">
                        {asset.machineMeasurements.length} Dist
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-slate-500">
                    <span className="truncate">{asset.assetId}</span>
                    <span>
                      {asset.dicom
                        ? asset.dicom.isJpeg
                          ? `${asset.dicom.fps}fps`
                          : 'RGB'
                        : asset.vm
                          ? `${(asset.vm.depthMm / 10).toFixed(1)}cm`
                          : asset.assetType}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
          {filteredAssets.length === 0 && (
            <div className="rounded border border-slate-800 bg-[#07090E] p-4 text-center text-xs text-slate-500">
              No matching captures for this filter.
            </div>
          )}
        </div>
      </aside>

      {/* CENTER: Authentic Mindray DP-50 Monitor + Machine/Manual Calipers + Cine Transport */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#07090E]">
        {/* Single-row clinical instrument bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#0D121B] px-3.5 py-2">
          <div className="flex items-center gap-1.5">
            {isDicomAsset && activeAsset?.dicom ? (
              <div className="flex items-center gap-2 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 font-mono text-[11px] text-cyan-300">
                <span>DICOM {activeAsset.dicom.isJpeg ? 'JPEG CINE' : activeAsset.dicom.photometricInterpretation}</span>
                <span className="text-slate-400">
                  {activeAsset.dicom.columns}×{activeAsset.dicom.rows}
                </span>
              </div>
            ) : (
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
            )}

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
            {activeAsset && activeAsset.machineMeasurements.length > 0 && viewMode === 'dsc' && (
              <button
                type="button"
                onClick={() => setShowMachineCalipers((v) => !v)}
                title="Toggle saved Mindray DP-50 machine calipers (app.dat)"
                className={`flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium transition-colors ${
                  showMachineCalipers
                    ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                    : 'border-slate-700 bg-[#07090E] text-slate-400 hover:border-slate-600'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
                Saved ({activeAsset.machineMeasurements.length})
              </button>
            )}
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
                title="Clear user calipers"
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
            {((viewMode === 'dsc' && activeAsset?.hasRawBeamData) || isDicomAsset) && (
              <button
                type="button"
                onClick={handleExportPng}
                title="Export current ultrasound frame as PNG"
                className="flex items-center gap-1 rounded border border-slate-700 bg-[#07090E] px-2 py-1 text-xs text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300"
              >
                <Download className="h-3.5 w-3.5" />
                PNG
              </button>
            )}
          </div>
        </div>

        {/* Ultrasound Monitor Stage — strictly fits both width and viewport height so bottom distance tables never clip */}
        <div
          ref={monitorRef}
          className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto p-2.5"
        >
          <div
            className={`relative flex flex-col overflow-hidden rounded border border-slate-800 bg-black shadow-2xl ${
              viewMode === 'dsc' && scanMode === 'BM' && activeAsset?.hasRawBeamData
                ? 'w-[min(100%,780px,calc((100vh-21rem)*4/3))]'
                : 'w-[min(100%,780px,calc((100vh-11.25rem)*4/3))]'
            }`}
          >
            <div className="relative aspect-[4/3] w-full bg-black select-none">
              {(viewMode === 'dsc' && activeAsset?.hasRawBeamData) || isDicomAsset ? (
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

              {/* Compact DICOM Overlay Chip (Mindray DICOM pixels already include the native top banner) */}
              {showHud && isDicomAsset && activeAsset?.dicom && (
                <div className="pointer-events-none absolute right-2.5 bottom-2.5 rounded border border-slate-700/80 bg-black/80 px-2.5 py-1 font-mono text-[10px] tabular-nums text-cyan-300">
                  {activeAsset.dicom.transferSyntaxLabel} · {activeAsset.dicom.columns}×
                  {activeAsset.dicom.rows}
                  {activeAsset.dicom.usRegion
                    ? ` · ${(activeAsset.dicom.usRegion.phyDeltaXCmPerPx * 10).toFixed(4)} mm/px`
                    : ''}
                </div>
              )}

              {/* Authentic Mindray DP-50 Clinical HUD Overlay (shown on Live DSP beamformer view) */}
              {showHud && viewMode === 'dsc' && activeAsset && !isDicomAsset && (
                <>
                  <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between bg-gradient-to-b from-black/85 via-black/45 to-transparent px-3.5 py-2 font-mono text-[11px] leading-tight">
                    <div>
                      <div className="flex items-center gap-2 text-cyan-300">
                        <span className="font-semibold tracking-wide">MINDRAY</span>
                        <span className="text-slate-300">{archive.machineType}</span>
                        <span className="text-slate-500">
                          {activeAsset.appXml?.sysSoftBuild?.split(' ')[0] ?? '5.4.1'}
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
                    <div className="flex flex-col items-center justify-between">
                      <span className="font-mono text-[9px] text-slate-400">255</span>
                      <div
                        className="my-1 w-2.5 flex-1 border border-slate-700"
                        style={{ background: lutGradientCss }}
                      />
                      <span className="font-mono text-[9px] text-slate-400">0</span>
                    </div>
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

              {/* Interactive SVG Overlay: M-Line + Saved DP-50 Machine Calipers + User Calipers */}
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
                {/* M-Mode Sampling Line */}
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

                {/* Saved Mindray DP-50 Machine Calipers (decoded from app.xml + app.dat) */}
                {projectedMachineCalipers.map((mc) => (
                  <g key={`mc-${mc.channel}`}>
                    <line
                      x1={mc.p1.x}
                      y1={mc.p1.y}
                      x2={mc.p2.x}
                      y2={mc.p2.y}
                      stroke="#F8FAFC"
                      strokeWidth="1.2"
                      strokeDasharray="2 4"
                      opacity="0.9"
                    />
                    {[mc.p1, mc.p2].map((pt, i) => (
                      <g key={i}>
                        <line
                          x1={pt.x - 5}
                          y1={pt.y}
                          x2={pt.x + 5}
                          y2={pt.y}
                          stroke="#F8FAFC"
                          strokeWidth="1.5"
                        />
                        <line
                          x1={pt.x}
                          y1={pt.y - 5}
                          x2={pt.x}
                          y2={pt.y + 5}
                          stroke="#F8FAFC"
                          strokeWidth="1.5"
                        />
                      </g>
                    ))}
                    <text
                      x={mc.p1.x - 10}
                      y={mc.p1.y + 4}
                      fill="#F8FAFC"
                      fontSize="11"
                      fontWeight="600"
                      fontFamily="IBM Plex Mono, monospace"
                      textAnchor="end"
                    >
                      {mc.channel}
                    </text>
                  </g>
                ))}

                {/* Interactive User Calipers */}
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
                            {m.id === -1 ? label : `U${idx + 1}: ${label}`}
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
                          {m.id === -1 ? label : `U${idx + 1}: ${label}`}
                        </text>
                      </g>
                    );
                  },
                )}
              </svg>

              {/* Authentic Mindray Bottom-Right Saved Machine Measurement Box (on Live DSP) */}
              {projectedMachineCalipers.length > 0 && (
                <div className="pointer-events-auto absolute right-14 bottom-2 max-h-[45%] overflow-y-auto rounded border border-slate-600/80 bg-black/90 font-mono text-[10px] leading-tight tabular-nums">
                  <div className="sticky top-0 bg-sky-700/90 px-2 py-0.5 text-[10px] font-semibold text-white">
                    DP-50 Saved Meas ({projectedMachineCalipers.length})
                  </div>
                  <div className="divide-y divide-slate-800 px-2 py-0.5 text-slate-100">
                    {projectedMachineCalipers.map((mc) => (
                      <div key={mc.channel} className="flex items-center justify-between gap-3 py-0.5">
                        <span className="text-slate-400">
                          {mc.channel} {mc.label}
                        </span>
                        <span className="font-semibold text-white">{mc.displayValue}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* User-drawn Caliper Readout Box (bottom-left) */}
              {calipers.length > 0 && (
                <div className="pointer-events-none absolute bottom-2.5 left-3 rounded border border-slate-700/80 bg-black/85 px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-amber-300">
                  {calipers.map((m, idx) => (
                    <div key={m.id}>
                      U{idx + 1} {m.kind === 'distance' ? 'Dist' : 'Area'} {computeMeasurementText(m)}
                    </div>
                  ))}
                </div>
              )}

              {/* Helpful indicator for preview-only CINs when viewing bundled sample */}
              {activeAsset && activeAsset.assetType === 'CIN' && !activeAsset.hasRawBeamData && (
                <div className="pointer-events-none absolute bottom-2.5 left-3 rounded border border-slate-700 bg-black/85 px-2.5 py-1 font-mono text-[10px] text-slate-300">
                  Cineloop Preview ({activeAsset.declaredFrameCount}F in full backup) · Open local DP-50 folder or pick a <span className="text-emerald-400">CIN LIVE</span> clip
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
                    M-MODE SWEEP · BEAM LINE{' '}
                    {Math.round(mLineNorm * (projectionMeta?.numLines ?? 128))} /{' '}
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
              disabled={!canPlayCine}
              onClick={() => setIsPlaying((p) => !p)}
              className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-[#07090E] text-cyan-300 hover:border-cyan-500 disabled:opacity-40"
              title={isPlaying ? 'Pause cine loop' : 'Play cine loop'}
            >
              {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              disabled={!canPlayCine}
              onClick={() =>
                setFrameIndex((prev) =>
                  activeAsset && activeAsset.frameCount > 0
                    ? (prev - 1 + activeAsset.frameCount) % activeAsset.frameCount
                    : 0,
                )
              }
              className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-[#07090E] text-slate-300 hover:border-slate-500 disabled:opacity-40"
              title="Previous frame"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={!canPlayCine}
              onClick={() =>
                setFrameIndex((prev) =>
                  activeAsset && activeAsset.frameCount > 0
                    ? (prev + 1) % activeAsset.frameCount
                    : 0,
                )
              }
              className="flex h-7 w-7 items-center justify-center rounded border border-slate-700 bg-[#07090E] text-slate-300 hover:border-slate-500 disabled:opacity-40"
              title="Next frame"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <span className="ml-1.5 font-mono text-xs tabular-nums text-slate-200">
              {activeAsset?.hasRawBeamData || isDicomAsset
                ? `Frame ${Math.min(frameIndex + 1, Math.max(1, activeAsset?.frameCount ?? 1))} / ${Math.max(1, activeAsset?.frameCount ?? 1)}`
                : activeAsset?.assetType === 'CIN'
                  ? `Preview (${activeAsset.declaredFrameCount}F)`
                  : 'Still Screen'}
            </span>
          </div>

          <div className="flex flex-1 items-center gap-3 min-w-[160px] max-w-md">
            <input
              type="range"
              min={0}
              max={Math.max(0, (activeAsset?.frameCount ?? 1) - 1)}
              value={frameIndex}
              disabled={!canPlayCine}
              onChange={(e) => setFrameIndex(Number(e.target.value))}
              aria-label="Cine frame scrubber"
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded bg-slate-800 accent-cyan-400 disabled:opacity-40"
            />
            <select
              aria-label="Playback speed"
              value={fps}
              onChange={(e) => setFps(Number(e.target.value))}
              className="rounded border border-slate-700 bg-[#07090E] px-2 py-1 font-mono text-[11px] text-slate-300 focus:border-cyan-500 focus:outline-none"
            >
              <option value={6}>6 FPS</option>
              <option value={10}>10 FPS</option>
              <option value={15}>15 FPS</option>
              <option value={24}>24 FPS</option>
              <option value={30}>30 FPS</option>
            </select>
          </div>

          <div className="hidden items-center gap-3 font-mono text-[11px] tabular-nums text-slate-400 lg:flex">
            {isDicomAsset && activeAsset?.dicom ? (
              <>
                <span>
                  {activeAsset.dicom.columns}×{activeAsset.dicom.rows}
                </span>
                <span>
                  {activeAsset.dicom.usRegion
                    ? `${(activeAsset.dicom.usRegion.phyDeltaXCmPerPx * 10).toFixed(3)} mm/px`
                    : activeAsset.dicom.photometricInterpretation}
                </span>
              </>
            ) : projectionMeta && viewMode === 'dsc' ? (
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
          {/* Complete Saved Machine & User Distance Table (always unclipped and scrollable) */}
          {((activeAsset?.machineMeasurements.length ?? 0) > 0 || calipers.length > 0) && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-wider text-amber-300 uppercase">
                  Distance Table
                </span>
                <span className="font-mono text-[10px] tabular-nums text-slate-400">
                  {(activeAsset?.machineMeasurements.length ?? 0) + calipers.length} items
                </span>
              </div>
              <div className="overflow-hidden rounded border border-slate-800 bg-[#07090E] font-mono text-[11px] tabular-nums">
                <table className="w-full border-collapse text-left">
                  <thead className="border-b border-slate-800 bg-[#0A0F17] text-[10px] text-slate-400">
                    <tr>
                      <th className="px-2.5 py-1 font-medium">#</th>
                      <th className="px-2 py-1 font-medium">Type</th>
                      <th className="px-2.5 py-1 text-right font-medium">Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {activeAsset?.machineMeasurements.map((mc) => (
                      <tr key={`tbl-mc-${mc.channel}`}>
                        <td className="px-2.5 py-1 text-slate-400">{mc.channel}</td>
                        <td className="px-2 py-1 text-slate-200">{mc.label}</td>
                        <td className="px-2.5 py-1 text-right font-semibold text-amber-300">
                          {mc.displayValue}
                        </td>
                      </tr>
                    ))}
                    {calipers.map((m, idx) => (
                      <tr key={`tbl-u-${m.id}`}>
                        <td className="px-2.5 py-1 text-cyan-400">U{idx + 1}</td>
                        <td className="px-2 py-1 text-slate-200">
                          {m.kind === 'distance' ? 'Dist' : 'Area'}
                        </td>
                        <td className="px-2.5 py-1 text-right font-semibold text-cyan-300">
                          {computeMeasurementText(m)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {activeAsset && activeAsset.machineMeasurements.length > 1 && (
                  <div className="flex items-center justify-between border-t border-slate-800 bg-[#0A0F17] px-2.5 py-1 text-[10px] text-slate-400">
                    <span>Mean (DP-50 Saved)</span>
                    <span className="font-semibold text-slate-200">
                      {(
                        activeAsset.machineMeasurements.reduce((s, m) => s + m.valueMm, 0) /
                        activeAsset.machineMeasurements.length /
                        10
                      ).toFixed(2)}{' '}
                      cm
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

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

          {/* Core Acoustic Sliders */}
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

          {/* Hardware Switches */}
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
