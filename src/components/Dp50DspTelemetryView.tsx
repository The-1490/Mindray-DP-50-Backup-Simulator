import React, { useMemo } from 'react';
import { Cpu, Gauge, Radio, Ruler } from 'lucide-react';
import type { Dp50BackupArchive } from '../lib/dp50BackupLoader';
import { buildDp50ColorLut, type Dp50DspControls } from '../lib/dp50DscEngine';
import type { Dp50AssetBundle } from '../lib/dp50Parsers';

interface Dp50DspTelemetryViewProps {
  archive: Dp50BackupArchive;
  selectedAssetId: string;
  onSelectAsset: (assetId: string) => void;
  dspControls: Dp50DspControls;
}

export const Dp50DspTelemetryView: React.FC<Dp50DspTelemetryViewProps> = ({
  archive,
  selectedAssetId,
  onSelectAsset,
  dspControls,
}) => {
  const asset: Dp50AssetBundle | null = useMemo(
    () => archive.assets.find((a) => a.assetId === selectedAssetId) ?? archive.assets[0] ?? null,
    [archive.assets, selectedAssetId],
  );

  // Build polyline points for active Gray Map / Dynamic Range transfer curve
  const lutCurvePoints = useMemo(() => {
    const lut = buildDp50ColorLut({ ...dspControls, tint: 'off' });
    const pts: string[] = [];
    for (let i = 0; i < 256; i += 4) {
      const x = 24 + (i / 255) * 236;
      const y = 148 - (lut[i * 3] / 255) * 124;
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(' ');
  }, [dspControls]);

  // Build polyline points for 8-Band TGC depth curve
  const tgcCurvePoints = useMemo(() => {
    return dspControls.tgc
      .map((v, i) => {
        const x = 24 + (i / 7) * 236;
        const y = 148 - (v / 100) * 124;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [dspControls.tgc]);

  if (!asset) {
    return (
      <div className="flex h-[calc(100vh-3.5rem)] items-center justify-center bg-[#07090E] text-sm text-slate-500">
        No Mindray DP-50 exam asset loaded.
      </div>
    );
  }

  const vm = asset.vm;
  const be = asset.backend;
  const dcm = asset.dcmRegion;
  const xml = asset.appXml;
  const isConvex = vm?.probeType === 'convex';

  return (
    <div className="h-[calc(100vh-3.5rem)] overflow-y-auto bg-[#07090E] px-6 py-5 text-slate-100">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Header Bar + Asset Selector */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              DSP Pipeline, Transducer Geometry & Calibration
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Live hardware telemetry parsed from VirtualMachine.txt, BackEndSystem.txt,
              DcmRegionPara.txt, and app.xml
            </p>
          </div>
          <select
            aria-label="Select DP-50 asset for telemetry"
            value={asset.assetId}
            onChange={(e) => onSelectAsset(e.target.value)}
            className="rounded border border-slate-700 bg-[#0D121B] px-3 py-1.5 font-mono text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
          >
            {archive.assets.map((a) => (
              <option key={a.assetId} value={a.assetId}>
                {a.assetId} — {a.dicom ? `DICOM ${a.dicom.columns}×${a.dicom.rows} (${a.frameCount}F)` : `${a.vm?.probeName ?? 'DP-50'} (${a.backend?.examModeCaption ?? 'Exam'})`}
              </option>
            ))}
          </select>
        </div>

        {/* Visual Schematics Row: Probe Geometry + Transfer Function + TGC Curve */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Transducer Acoustic Fan Schematic */}
          <div className="rounded border border-slate-800 bg-[#0D121B] p-4">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Radio className="h-3.5 w-3.5 text-cyan-400" />
                Transducer Geometry
              </div>
              <span className="font-mono text-[11px] text-cyan-300">
                {vm?.probeName ?? 'Unknown'}
              </span>
            </div>
            <svg viewBox="0 0 280 170" className="w-full rounded border border-slate-800/80 bg-[#07090E]">
              {isConvex ? (
                <g>
                  {/* Micro-convex polar sector schematic */}
                  <path
                    d="M 108 38 A 46 46 0 0 1 172 38 L 230 144 A 145 145 0 0 1 50 144 Z"
                    fill="rgba(6, 182, 212, 0.12)"
                    stroke="#06B6D4"
                    strokeWidth="1.5"
                  />
                  <path
                    d="M 108 38 A 46 46 0 0 1 172 38"
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth="3"
                  />
                  <line
                    x1="65"
                    y1="95"
                    x2="215"
                    y2="95"
                    stroke="#FACC15"
                    strokeWidth="1"
                    strokeDasharray="4 3"
                  />
                  <text x="140" y="22" textAnchor="middle" fill="#94A3B8" fontSize="10" fontFamily="IBM Plex Mono">
                    R = {(vm?.probeRadiusMm ?? 15).toFixed(1)} mm · {vm?.totalDispLineNum ?? 128} beams
                  </text>
                  <text x="140" y="160" textAnchor="middle" fill="#38BDF8" fontSize="10" fontFamily="IBM Plex Mono">
                    Depth {(vm?.depthMm ?? 45).toFixed(1)} mm · Focus {(vm?.focusDepthMm ?? 20).toFixed(1)} mm
                  </text>
                </g>
              ) : (
                <g>
                  {/* Linear array rectangular footprint schematic */}
                  <rect
                    x="62"
                    y="30"
                    width="156"
                    height="112"
                    fill="rgba(6, 182, 212, 0.12)"
                    stroke="#06B6D4"
                    strokeWidth="1.5"
                  />
                  <line x1="62" y1="30" x2="218" y2="30" stroke="#38BDF8" strokeWidth="3.5" />
                  <line
                    x1="62"
                    y1={30 + Math.min(100, ((vm?.focusDepthMm ?? 15) / Math.max(10, vm?.depthMm ?? 37)) * 112)}
                    x2="218"
                    y2={30 + Math.min(100, ((vm?.focusDepthMm ?? 15) / Math.max(10, vm?.depthMm ?? 37)) * 112)}
                    stroke="#FACC15"
                    strokeWidth="1"
                    strokeDasharray="4 3"
                  />
                  <text x="140" y="20" textAnchor="middle" fill="#94A3B8" fontSize="10" fontFamily="IBM Plex Mono">
                    Linear Aperture {Math.abs((vm?.dispLineEnd ?? 18.86) - (vm?.dispLineStart ?? -18.86)).toFixed(1)} mm · {vm?.totalDispLineNum ?? 160} lines
                  </text>
                  <text x="140" y="158" textAnchor="middle" fill="#38BDF8" fontSize="10" fontFamily="IBM Plex Mono">
                    Depth {(vm?.depthMm ?? 37).toFixed(1)} mm · Focus {(vm?.focusDepthMm ?? 15).toFixed(1)} mm
                  </text>
                </g>
              )}
            </svg>
          </div>

          {/* Active Gray Map + Dynamic Range Transfer Curve */}
          <div className="rounded border border-slate-800 bg-[#0D121B] p-4">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Gauge className="h-3.5 w-3.5 text-cyan-400" />
                Grayscale Transfer LUT
              </div>
              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                Map {dspControls.grayMap} · DR {dspControls.dynamicRange} dB
              </span>
            </div>
            <svg viewBox="0 0 280 170" className="w-full rounded border border-slate-800/80 bg-[#07090E]">
              <line x1="24" y1="24" x2="24" y2="148" stroke="#1E293B" strokeWidth="1" />
              <line x1="24" y1="148" x2="260" y2="148" stroke="#1E293B" strokeWidth="1" />
              <line x1="24" y1="148" x2="260" y2="24" stroke="#1E293B" strokeDasharray="3 3" />
              <polyline fill="none" stroke="#06B6D4" strokeWidth="2" points={lutCurvePoints} />
              <text x="142" y="164" textAnchor="middle" fill="#64748B" fontSize="9" fontFamily="IBM Plex Mono">
                Beam Envelope Input (0..255) → Display Luminance
              </text>
            </svg>
          </div>

          {/* Live 8-Band TGC Gain Curve */}
          <div className="rounded border border-slate-800 bg-[#0D121B] p-4">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Cpu className="h-3.5 w-3.5 text-cyan-400" />
                8-Band TGC Depth Profile
              </div>
              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                Gain G{dspControls.gain}
              </span>
            </div>
            <svg viewBox="0 0 280 170" className="w-full rounded border border-slate-800/80 bg-[#07090E]">
              <line x1="24" y1="24" x2="24" y2="148" stroke="#1E293B" strokeWidth="1" />
              <line x1="24" y1="86" x2="260" y2="86" stroke="#334155" strokeDasharray="3 3" />
              <line x1="24" y1="148" x2="260" y2="148" stroke="#1E293B" strokeWidth="1" />
              <polyline fill="none" stroke="#38BDF8" strokeWidth="2" points={tgcCurvePoints} />
              {dspControls.tgc.map((v, i) => {
                const cx = 24 + (i / 7) * 236;
                const cy = 148 - (v / 100) * 124;
                return <circle key={i} cx={cx} cy={cy} r="3" fill="#06B6D4" />;
              })}
              <text x="142" y="164" textAnchor="middle" fill="#64748B" fontSize="9" fontFamily="IBM Plex Mono">
                T1 (Near Field) ────────→ T8 (Far Field)
              </text>
            </svg>
          </div>
        </div>

        {/* DICOM Part 10 Tag & Ultrasound Region Calibration Inspector */}
        {asset.dicom && (
          <div className="rounded border border-cyan-500/30 bg-[#0D121B] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold tracking-wider text-cyan-300 uppercase">
                DICOM Part 10 Header &amp; Ultrasound Region Calibration (0018,6011)
              </h3>
              <span className="font-mono text-[11px] text-slate-400">
                {asset.dicom.transferSyntaxLabel} ({asset.dicom.transferSyntaxUid})
              </span>
            </div>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 font-mono text-xs tabular-nums sm:grid-cols-2 lg:grid-cols-3">
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Patient</dt>
                <dd className="text-cyan-300">{asset.dicom.patientName}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Patient ID</dt>
                <dd className="text-slate-200">{asset.dicom.patientId}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Manufacturer / Model</dt>
                <dd className="text-slate-200">{asset.dicom.modelName}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Matrix / Photometric</dt>
                <dd className="text-slate-200">
                  {asset.dicom.columns}×{asset.dicom.rows} · {asset.dicom.photometricInterpretation}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Frames / Frame Rate</dt>
                <dd className="text-emerald-300">
                  {asset.frameCount}F · {asset.dicom.frameTimeMs ? `${asset.dicom.fps} FPS (${asset.dicom.frameTimeMs.toFixed(2)} ms)` : 'Still'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Bits / Samples</dt>
                <dd className="text-slate-200">
                  {asset.dicom.bitsAllocated}-bit · {asset.dicom.samplesPerPixel}ch
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">PhysicalDeltaX/Y</dt>
                <dd className="text-amber-300">
                  {asset.dicom.usRegion
                    ? `${(asset.dicom.usRegion.phyDeltaXCmPerPx * 10).toFixed(4)} mm/px`
                    : 'Uncalibrated'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">US Region Bounds</dt>
                <dd className="text-slate-200">
                  {asset.dicom.usRegion
                    ? `(${asset.dicom.usRegion.x0},${asset.dicom.usRegion.y0})→(${asset.dicom.usRegion.x1},${asset.dicom.usRegion.y1})`
                    : 'Full Frame'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">SOP Instance UID</dt>
                <dd className="truncate pl-2 text-slate-400" title={asset.dicom.sopInstanceUid}>
                  {asset.dicom.sopInstanceUid || 'N/A'}
                </dd>
              </div>
            </dl>
          </div>
        )}

        {/* Structured DP-50 Telemetry Tables */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* VirtualMachine.txt Acoustic Beamformer Table */}
          <div className="rounded border border-slate-800 bg-[#0D121B] p-4">
            <h3 className="mb-3 text-xs font-semibold tracking-wider text-slate-400 uppercase">
              VirtualMachine.txt · Front-End Beamformer
            </h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 font-mono text-xs tabular-nums">
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Probe</dt>
                <dd className="text-cyan-300">{vm?.probeName ?? 'N/A'}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Array Type</dt>
                <dd className="text-slate-200">{vm?.probeType ?? 'N/A'}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Elements</dt>
                <dd className="text-slate-200">{vm?.probeElementCount ?? 'N/A'}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Pitch Gap</dt>
                <dd className="text-slate-200">
                  {vm ? `${vm.probeElementGapMm.toFixed(3)} mm` : 'N/A'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Scan Depth</dt>
                <dd className="text-slate-200">{vm ? `${vm.depthMm.toFixed(2)} mm` : 'N/A'}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Focus Depth</dt>
                <dd className="text-slate-200">
                  {vm ? `${vm.focusDepthMm.toFixed(2)} mm` : 'N/A'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Frame Rate</dt>
                <dd className="text-slate-200">
                  {vm ? `${vm.frameRateHz.toFixed(1)} Hz` : 'N/A'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Acoustic Power</dt>
                <dd className="text-slate-200">
                  {vm ? `${vm.acousticPowerPct.toFixed(1)}%` : 'N/A'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Beam Matrix</dt>
                <dd className="text-slate-200">
                  {vm ? `${vm.totalDispLineNum}L × ${vm.uploadPointNum}S` : 'N/A'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">MI / TIS</dt>
                <dd className="text-amber-300">{vm?.mitiLabel ?? 'N/A'}</dd>
              </div>
            </dl>
          </div>

          {/* BackEndSystem.txt + DcmRegionPara.txt + app.xml */}
          <div className="rounded border border-slate-800 bg-[#0D121B] p-4">
            <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-400 uppercase">
              <Ruler className="h-3.5 w-3.5 text-cyan-400" />
              BackEndSystem · DcmRegionPara · Firmware
            </h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 font-mono text-xs tabular-nums">
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">System Build</dt>
                <dd className="text-cyan-300">
                  {xml ? `${xml.productType} ${xml.sysSoftBuild}` : 'DP50'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Exam Preset</dt>
                <dd className="text-slate-200">{be?.examModeCaption ?? 'N/A'}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Saved Gain</dt>
                <dd className="text-slate-200">{be ? `G${be.bGain}` : 'N/A'}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">iClear / Map</dt>
                <dd className="text-slate-200">
                  {be ? `Lv${be.iClearLevel} / Map ${be.grayMapIdx}` : 'N/A'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">PhyDeltaX</dt>
                <dd className="text-slate-200">
                  {dcm ? `${(dcm.phyDeltaXCmPerPx * 10).toFixed(4)} mm/px` : 'N/A'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">PhyDeltaY</dt>
                <dd className="text-slate-200">
                  {dcm ? `${(dcm.phyDeltaYCmPerPx * 10).toFixed(4)} mm/px` : 'N/A'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">DICOM ROI</dt>
                <dd className="text-slate-200">
                  {dcm ? `${dcm.x0}..${dcm.x1} × ${dcm.y0}..${dcm.y1}` : 'N/A'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Raw Cine Size</dt>
                <dd className="text-slate-200">
                  {asset.hasRawBeamData
                    ? `${(asset.rawBeamSizeBytes / 1024).toFixed(1)} KB (${asset.frameCount}F)`
                    : 'Thumbnail only'}
                </dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">iBeam Compound</dt>
                <dd className="text-slate-200">{be?.spaceCompSwitch ? 'Enabled' : 'Off'}</dd>
              </div>
              <div className="flex justify-between border-b border-slate-800/70 pb-1">
                <dt className="text-slate-500">Saved Calipers</dt>
                <dd className="text-slate-200">{xml?.measurementControllerCount ?? 0}</dd>
              </div>
            </dl>
          </div>
        </div>

        {/* VirtualMachine.bin Frame Index Table */}
        {asset.frameTable.length > 0 && (
          <div className="rounded border border-slate-800 bg-[#0D121B] p-4">
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                VirtualMachine.bin · Cine Frame Partition Index ({asset.frameTable.length} entries)
              </h3>
              <span className="font-mono text-[11px] text-slate-500">
                Showing first {Math.min(12, asset.frameTable.length)} records
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                <thead className="border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="py-1.5 pr-4 font-medium">Frame #</th>
                    <th className="py-1.5 pr-4 font-medium">Byte Offset</th>
                    <th className="py-1.5 pr-4 font-medium">Frame Stride</th>
                    <th className="py-1.5 pr-4 font-medium">Beam Payload</th>
                    <th className="py-1.5 font-medium">Flags</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {asset.frameTable.slice(0, 12).map((entry) => (
                    <tr key={`${entry.index}-${entry.byteOffset}`}>
                      <td className="py-1.5 pr-4 text-cyan-300">#{entry.index}</td>
                      <td className="py-1.5 pr-4 text-slate-300">
                        0x{entry.byteOffset.toString(16).toUpperCase().padStart(8, '0')} (
                        {entry.byteOffset.toLocaleString()} B)
                      </td>
                      <td className="py-1.5 pr-4 text-slate-300">
                        {entry.frameSizeBytes.toLocaleString()} B
                      </td>
                      <td className="py-1.5 pr-4 text-slate-400">
                        {(entry.frameSizeBytes - 128).toLocaleString()} B + 128 B hdr
                      </td>
                      <td className="py-1.5 text-slate-500">0x{entry.flags.toString(16)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
