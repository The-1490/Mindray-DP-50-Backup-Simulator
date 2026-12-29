import { useEffect, useRef, useState } from 'react';
import {
  Download,
  ImagePlus,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { workspaceService } from '../lib/workspaceService';
import type { WorkspaceFileItem } from '../types/api';

interface FileViewportProps {
  file: WorkspaceFileItem;
  selectedSpanIndex: number | null;
  onSelectSpan: (index: number | null) => void;
  onAttachCompanion: (file: File, targetStem: string) => Promise<void>;
  onAskGeminiAboutFile: (filename: string) => void;
  onGenerateBinaryDemo: () => Promise<void>;
}

interface ProbeState {
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
}

export function FileViewport({
  file,
  selectedSpanIndex,
  onSelectSpan,
  onAttachCompanion,
  onAskGeminiAboutFile,
  onGenerateBinaryDemo,
}: FileViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const companionInputRef = useRef<HTMLInputElement | null>(null);

  const [frameIndex, setFrameIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [fps, setFps] = useState(6);
  const [zoom, setZoom] = useState(1);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [probe, setProbe] = useState<ProbeState | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageDims, setImageDims] = useState<{ w: number; h: number } | null>(null);

  // Raw raster manual calibration controls
  const defaultCandidate = file.rasterCandidates[0];
  const [rawWidth, setRawWidth] = useState(defaultCandidate?.width ?? 128);
  const [rawHeight, setRawHeight] = useState(defaultCandidate?.height ?? 128);
  const [rawOffset, setRawOffset] = useState(defaultCandidate?.headerOffset ?? 0);
  const [rawPixelFormat, setRawPixelFormat] = useState<'gray8' | 'gray16le' | 'rgb24' | 'rgba32'>(
    defaultCandidate?.pixelFormat ?? 'gray8',
  );

  // Reset controls when file changes
  useEffect(() => {
    setFrameIndex(0);
    setIsPlaying(false);
    setZoom(1);
    setBrightness(100);
    setContrast(100);
    setProbe(null);
    setImageError(null);
    const cand = file.rasterCandidates[0];
    setRawWidth(cand?.width ?? 128);
    setRawHeight(cand?.height ?? 128);
    setRawOffset(cand?.headerOffset ?? 0);
    setRawPixelFormat(cand?.pixelFormat ?? 'gray8');
  }, [file.filename, file.companionFilename]);

  // Cine loop playback timer
  useEffect(() => {
    if (!isPlaying || file.frameCount <= 1) return;
    const timer = window.setInterval(() => {
      setFrameIndex((prev) => (prev + 1) % Math.max(1, file.frameCount));
    }, Math.round(1000 / fps));
    return () => window.clearInterval(timer);
  }, [isPlaying, file.frameCount, fps]);

  // Load current frame into canvas (supports both live server and static GitHub Pages browser decoding)
  useEffect(() => {
    if (!file.hasPixelData) return;
    let cancelled = false;
    setImageError(null);

    const frameSource = workspaceService.getFrameSource(
      file.filename,
      frameIndex,
      file.formatKind === 'raw-binary-container'
        ? {
            width: rawWidth,
            height: rawHeight,
            offset: rawOffset,
            pixelFormat: rawPixelFormat,
          }
        : undefined,
    );

    if (!frameSource) {
      setImageError('Frame payload could not be decoded with current parameters.');
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled || !canvasRef.current) return;
      const canvas = canvasRef.current;
      canvas.width = img.naturalWidth || 256;
      canvas.height = img.naturalHeight || 256;
      setImageDims({ w: canvas.width, h: canvas.height });
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.filter = `brightness(${brightness}%) contrast(${contrast}%)`;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      ctx.filter = 'none';
    };
    img.onerror = () => {
      if (!cancelled) {
        setImageError('Frame payload could not be decoded with current parameters.');
      }
    };
    img.src = frameSource.url;

    return () => {
      cancelled = true;
      frameSource.revoke();
    };
  }, [
    file.filename,
    file.hasPixelData,
    file.formatKind,
    file.companionFilename,
    frameIndex,
    brightness,
    contrast,
    rawWidth,
    rawHeight,
    rawOffset,
    rawPixelFormat,
  ]);

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = Math.max(0, Math.min(canvas.width - 1, Math.floor((e.clientX - rect.left) * scaleX)));
    const y = Math.max(0, Math.min(canvas.height - 1, Math.floor((e.clientY - rect.top) * scaleY)));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pixel = ctx.getImageData(x, y, 1, 1).data;
    setProbe({ x, y, r: pixel[0], g: pixel[1], b: pixel[2] });
  };

  const handleExportPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = `${file.filename.replace(/\.[^.]+$/, '')}_frame_${frameIndex}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
  };

  const handleCompanionChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    if (!picked) return;
    const stem = file.filename.replace(/\.[^.]+$/, '');
    await onAttachCompanion(picked, stem);
    e.target.value = '';
  };

  // View 1: Mindray 26-byte Manifest Schematic (no pixel raster yet)
  if (file.formatKind === 'mindray-manifest' && !file.hasPixelData && file.manifest) {
    const m = file.manifest;
    return (
      <div className="flex-1 flex flex-col justify-between p-6 bg-[#080C13] overflow-y-auto">
        <div className="space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Mindray Study Index Manifest Schematic
              </h2>
              <p className="mt-1 text-sm text-slate-400 max-w-2xl leading-relaxed">
                This {file.sizeBytes}-byte <span className="font-mono text-slate-200">.{file.extension}</span> file is a
                Mindray ultrasound pointer manifest. It encodes the acquisition modality, timestamp, sequence index, and
                clinical preset rather than raw ultrasound pixels.
              </p>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => onAskGeminiAboutFile(file.filename)}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-cyan-500 text-slate-950 rounded-md hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Analyze with Gemini MCP
              </button>
              <button
                type="button"
                onClick={() => companionInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-800 border border-slate-700 rounded-md hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                Attach Companion Image
              </button>
              <input
                ref={companionInputRef}
                type="file"
                accept=".png,.jpg,.jpeg,.bmp,.webp"
                onChange={handleCompanionChange}
                className="hidden"
              />
            </div>
          </div>

          {/* Interactive Byte-Field Layout Map */}
          <div className="border border-slate-800 bg-[#0D121B] rounded-md p-5">
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs font-medium text-slate-300">
                Decoded 26-Byte Structure Map
              </span>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                Click any segment to highlight bytes in the Hex Buffer below
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
              {file.byteSpans.map((span, idx) => {
                const isSelected = selectedSpanIndex === idx;
                return (
                  <button
                    key={`${span.label}-${span.offset}`}
                    type="button"
                    onClick={() => onSelectSpan(isSelected ? null : idx)}
                    className={`text-left p-3 rounded border transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-cyan-400 bg-cyan-500/10'
                        : 'border-slate-800 bg-[#080B11] hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 tabular-nums">
                      <span>
                        0x{span.offset.toString(16).toUpperCase().padStart(2, '0')}
                      </span>
                      <span>{span.length} B</span>
                    </div>
                    <div className="mt-1.5 text-xs font-medium text-slate-200 truncate">
                      {span.label}
                    </div>
                    <div className="mt-1 text-xs font-mono text-cyan-300 truncate tabular-nums">
                      {span.value}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Structured Key-Value Calibration Readout */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="border border-slate-800 bg-[#0D121B] rounded-md p-4">
              <div className="text-xs text-slate-400">Record Modality</div>
              <div className="mt-1.5 text-lg font-semibold font-mono text-slate-100 tabular-nums">
                Type {m.recordTypeCode}
              </div>
              <div className="mt-1 text-xs text-slate-400">{m.recordTypeLabel}</div>
            </div>

            <div className="border border-slate-800 bg-[#0D121B] rounded-md p-4">
              <div className="text-xs text-slate-400">Capture Timestamp</div>
              <div className="mt-1.5 text-lg font-semibold font-mono text-slate-100 tabular-nums">
                {m.captureDateDisplay ? m.captureDateDisplay.split(' ')[1] : 'Unknown'}
              </div>
              <div className="mt-1 text-xs font-mono text-slate-400 tabular-nums">
                {m.captureDateDisplay ? m.captureDateDisplay.split(' ')[0] : 'N/A'}
              </div>
            </div>

            <div className="border border-slate-800 bg-[#0D121B] rounded-md p-4">
              <div className="text-xs text-slate-400">Acquisition Sequence</div>
              <div className="mt-1.5 text-lg font-semibold font-mono text-slate-100 tabular-nums">
                #{m.sequenceRaw ?? '----'}
              </div>
              <div className="mt-1 text-xs text-slate-400">
                Asset stem {m.filenameMatchesAssetId ? 'verified' : 'mismatch'}
              </div>
            </div>

            <div className="border border-slate-800 bg-[#0D121B] rounded-md p-4">
              <div className="text-xs text-slate-400">Clinical Exam Preset</div>
              <div className="mt-1.5 text-lg font-semibold font-mono text-cyan-300">
                {m.examCode ?? 'N/A'}
              </div>
              <div className="mt-1 text-xs text-slate-400 truncate">
                {m.examName ?? 'Unclassified'}
              </div>
            </div>
          </div>

          {/* Integrity Audit Checklist */}
          <div className="border border-slate-800 bg-[#0D121B] rounded-md p-4">
            <div className="text-xs font-medium text-slate-300 mb-3">
              Structural Integrity Verification
            </div>
            <div className="divide-y divide-slate-800/70">
              {file.integrityChecks.map((chk) => {
                const statusTone =
                  chk.status === 'pass'
                    ? 'text-emerald-400'
                    : chk.status === 'warning'
                      ? 'text-amber-400'
                      : 'text-rose-400';
                const statusGlyph =
                  chk.status === 'pass' ? '● Pass' : chk.status === 'warning' ? '▲ Notice' : '✖ Error';
                return (
                  <div key={chk.code} className="py-2.5 flex items-start gap-4 text-xs">
                    <span className={`font-mono shrink-0 w-20 ${statusTone}`}>{statusGlyph}</span>
                    <span className="text-slate-300 leading-relaxed">{chk.message}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Helpful action strip for testing pixel-bearing CIN/FRM containers */}
        <div className="mt-6 pt-4 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
          <span>
            Want to test live Cine-Loop playback, crosshair probing, and Gemini Vision on binary pixel containers?
          </span>
          <button
            type="button"
            onClick={onGenerateBinaryDemo}
            className="px-3 py-1.5 font-medium text-cyan-300 border border-cyan-500/40 rounded hover:bg-cyan-500/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Load Binary Cineon &amp; Multi-Frame CIN Specimens
          </button>
        </div>
      </div>
    );
  }

  // View 2: Interactive Pixel / Cine-Loop Canvas Viewport
  return (
    <div className="flex-1 flex flex-col bg-[#06090F] overflow-hidden">
      {/* Canvas Control Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-2.5 border-b border-slate-800 bg-[#0B1018]">
        <div className="flex items-center gap-3 text-xs">
          {file.frameCount > 1 && (
            <div className="flex items-center gap-1 border border-slate-800 rounded p-0.5 bg-[#070A10]">
              <button
                type="button"
                onClick={() => setFrameIndex((f) => (f - 1 + file.frameCount) % file.frameCount)}
                className="p-1.5 text-slate-300 hover:text-white cursor-pointer"
                aria-label="Previous frame"
              >
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setIsPlaying((p) => !p)}
                className="p-1.5 text-cyan-400 hover:text-cyan-300 cursor-pointer"
                aria-label={isPlaying ? 'Pause cine loop' : 'Play cine loop'}
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => setFrameIndex((f) => (f + 1) % file.frameCount)}
                className="p-1.5 text-slate-300 hover:text-white cursor-pointer"
                aria-label="Next frame"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {file.frameCount > 1 && (
            <div className="flex items-center gap-2 font-mono tabular-nums text-slate-300">
              <span>
                Frame {frameIndex + 1} / {file.frameCount}
              </span>
              <input
                type="range"
                min={0}
                max={file.frameCount - 1}
                value={frameIndex}
                onChange={(e) => {
                  setIsPlaying(false);
                  setFrameIndex(Number(e.target.value));
                }}
                className="w-24 accent-cyan-400 cursor-pointer"
              />
              <select
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                className="bg-[#070A10] border border-slate-800 rounded px-1.5 py-1 text-xs text-slate-300"
              >
                <option value={3}>3 FPS</option>
                <option value={6}>6 FPS</option>
                <option value={12}>12 FPS</option>
                <option value={24}>24 FPS</option>
              </select>
            </div>
          )}

          <div className="flex items-center gap-2 text-slate-400">
            <label className="flex items-center gap-1.5">
              <span>Brightness</span>
              <input
                type="range"
                min={40}
                max={200}
                value={brightness}
                onChange={(e) => setBrightness(Number(e.target.value))}
                className="w-16 accent-cyan-400 cursor-pointer"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span>Contrast</span>
              <input
                type="range"
                min={40}
                max={220}
                value={contrast}
                onChange={(e) => setContrast(Number(e.target.value))}
                className="w-16 accent-cyan-400 cursor-pointer"
              />
            </label>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
            className="p-1.5 text-slate-300 hover:text-white border border-slate-800 rounded cursor-pointer"
            aria-label="Zoom out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-xs font-mono tabular-nums text-slate-300 w-10 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100))}
            className="p-1.5 text-slate-300 hover:text-white border border-slate-800 rounded cursor-pointer"
            aria-label="Zoom in"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setBrightness(100);
              setContrast(100);
            }}
            className="p-1.5 text-slate-300 hover:text-white border border-slate-800 rounded cursor-pointer"
            aria-label="Reset view"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleExportPng}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-200 border border-slate-700 rounded hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export PNG
          </button>
          <button
            type="button"
            onClick={() => onAskGeminiAboutFile(file.filename)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-cyan-500 text-slate-950 rounded hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Analyze Frame
          </button>
        </div>
      </div>

      {/* Raw Binary Raster Calibration Bar */}
      {file.formatKind === 'raw-binary-container' && (
        <div className="flex flex-wrap items-center gap-4 px-5 py-2 border-b border-slate-800 bg-[#0D131D] text-xs font-mono">
          <span className="text-amber-300">Raw Raster Calibration:</span>
          <label className="flex items-center gap-1.5 text-slate-300">
            Offset
            <input
              type="number"
              min={0}
              value={rawOffset}
              onChange={(e) => setRawOffset(Math.max(0, Number(e.target.value) || 0))}
              className="w-20 bg-[#070A10] border border-slate-700 rounded px-2 py-0.5 text-slate-100"
            />
          </label>
          <label className="flex items-center gap-1.5 text-slate-300">
            W
            <input
              type="number"
              min={8}
              max={2048}
              value={rawWidth}
              onChange={(e) => setRawWidth(Math.max(8, Number(e.target.value) || 128))}
              className="w-16 bg-[#070A10] border border-slate-700 rounded px-2 py-0.5 text-slate-100"
            />
          </label>
          <label className="flex items-center gap-1.5 text-slate-300">
            H
            <input
              type="number"
              min={8}
              max={2048}
              value={rawHeight}
              onChange={(e) => setRawHeight(Math.max(8, Number(e.target.value) || 128))}
              className="w-16 bg-[#070A10] border border-slate-700 rounded px-2 py-0.5 text-slate-100"
            />
          </label>
          <select
            value={rawPixelFormat}
            onChange={(e) =>
              setRawPixelFormat(e.target.value as 'gray8' | 'gray16le' | 'rgb24' | 'rgba32')
            }
            className="bg-[#070A10] border border-slate-700 rounded px-2 py-0.5 text-slate-100"
          >
            <option value="gray8">8-bit Grayscale</option>
            <option value="gray16le">16-bit Grayscale LE</option>
            <option value="rgb24">RGB 24-bit</option>
            <option value="rgba32">RGBA 32-bit</option>
          </select>
        </div>
      )}

      {/* Main Canvas Stage */}
      <div className="relative flex-1 flex items-center justify-center overflow-auto p-6">
        {imageError ? (
          <div className="text-xs text-rose-400 font-mono border border-rose-500/30 bg-rose-500/5 px-4 py-3 rounded">
            {imageError}
          </div>
        ) : (
          <div
            className="relative inline-block border border-slate-800 bg-black"
            style={{
              transform: `scale(${zoom})`,
              transformOrigin: 'center center',
            }}
          >
            <canvas
              ref={canvasRef}
              onMouseMove={handleCanvasMouseMove}
              onMouseLeave={() => setProbe(null)}
              className="block cursor-crosshair max-w-full"
            />
          </div>
        )}

        {/* Precision Coordinate HUD */}
        <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 pointer-events-none">
          <div className="bg-[#07090E]/90 border border-slate-800 px-2.5 py-1 rounded">
            {imageDims ? `${imageDims.w} × ${imageDims.h} px` : 'Decoding...'}
            {file.cineon ? ` · ${file.cineon.bitsPerSample}-bit ${file.cineon.version}` : ''}
            {file.companionFilename ? ` · Companion: ${file.companionFilename}` : ''}
          </div>
          {probe && (
            <div className="bg-[#07090E]/90 border border-slate-800 px-2.5 py-1 rounded text-cyan-300">
              X:{probe.x} Y:{probe.y} · RGB({probe.r}, {probe.g}, {probe.b})
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
