import React, { useMemo, useState } from 'react';
import { Database, ExternalLink, FileImage, Film, Search } from 'lucide-react';
import type { Dp50BackupArchive } from '../lib/dp50BackupLoader';
import type { Dp50PatientRecord } from '../lib/dp50Parsers';

interface Dp50IStationViewProps {
  archive: Dp50BackupArchive;
  onOpenAssetInWorkstation: (assetId: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export const Dp50IStationView: React.FC<Dp50IStationViewProps> = ({
  archive,
  onOpenAssetInWorkstation,
}) => {
  const [query, setQuery] = useState('');
  const [selectedPatientIndex, setSelectedPatientIndex] = useState<number>(
    archive.patients[0]?.patientIndex ?? 1,
  );

  const filteredPatients = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return archive.patients;
    return archive.patients.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.patientId.toLowerCase().includes(q) ||
        p.owner.toLowerCase().includes(q) ||
        p.speciesLabel.toLowerCase().includes(q),
    );
  }, [archive.patients, query]);

  const activePatient: Dp50PatientRecord | null = useMemo(() => {
    return (
      archive.patients.find((p) => p.patientIndex === selectedPatientIndex) ??
      filteredPatients[0] ??
      null
    );
  }, [archive.patients, filteredPatients, selectedPatientIndex]);

  const patientAssets = useMemo(() => {
    if (!activePatient) return [];
    return archive.assets.filter((a) => a.patientIndex === activePatient.patientIndex);
  }, [archive.assets, activePatient]);

  const patientAssetIds = useMemo(
    () => new Set(patientAssets.map((a) => a.assetId)),
    [patientAssets],
  );

  const patientMeasurements = activePatient
    ? archive.measurementsByPatient[activePatient.patientIndex] ?? []
    : [];

  return (
    <div className="flex h-[calc(100vh-3.5rem)] w-full overflow-hidden bg-[#07090E] text-slate-100">
      {/* Left Patient Directory Table (parsed from BASICINFO.PID) */}
      <div className="flex w-[44%] min-w-[360px] flex-col border-r border-slate-800 bg-[#0D121B]">
        <div className="border-b border-slate-800 px-4 py-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-slate-100">
                Mindray iStation Database
              </h2>
            </div>
            <span className="font-mono text-xs tabular-nums text-slate-400">
              {archive.machineType} · {archive.patients.length} Patients
            </span>
          </div>

          <div className="relative mt-2.5">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search patient name, ID, owner, or species..."
              className="w-full rounded border border-slate-700 bg-[#07090E] py-1.5 pr-3 pl-8 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 bg-[#0A0F17] font-mono text-[11px] text-slate-400 uppercase">
              <tr className="border-b border-slate-800">
                <th className="px-3.5 py-2.5 font-medium">Patient</th>
                <th className="px-2.5 py-2.5 font-medium">Species / Sex</th>
                <th className="px-2.5 py-2.5 font-medium">Study Date</th>
                <th className="px-3.5 py-2.5 text-right font-medium">FRM / CIN</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredPatients.map((p) => {
                const isSelected = p.patientIndex === activePatient?.patientIndex;
                const totalFrm = p.studies.reduce(
                  (acc, s) => acc + s.series.reduce((a2, sr) => a2 + sr.imageCount, 0),
                  0,
                );
                const totalCin = p.studies.reduce(
                  (acc, s) => acc + s.series.reduce((a2, sr) => a2 + sr.clipCount, 0),
                  0,
                );
                const latestStudy = p.studies[0]?.studyDateDisplay ?? 'N/A';

                return (
                  <tr
                    key={p.patientIndex}
                    onClick={() => setSelectedPatientIndex(p.patientIndex)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-[#132033]' : 'hover:bg-[#101724]'
                    }`}
                  >
                    <td className="px-3.5 py-2.5">
                      <div className="font-medium text-slate-100">{p.name}</div>
                      <div className="font-mono text-[10px] text-slate-400">{p.patientId}</div>
                    </td>
                    <td className="px-2.5 py-2.5">
                      <div className="text-slate-200">{p.speciesLabel.split(' ')[0]}</div>
                      <div className="text-[11px] text-slate-400">
                        {p.sexLabel}
                        {p.ageDisplay ? ` · ${p.ageDisplay}` : ''}
                      </div>
                    </td>
                    <td className="px-2.5 py-2.5 font-mono text-[11px] tabular-nums text-slate-300">
                      {latestStudy.slice(0, 10)}
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-mono text-[11px] tabular-nums text-cyan-300">
                      {totalFrm} / {totalCin}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-slate-800 bg-[#0A0F17] px-4 py-2 font-mono text-[11px] tabular-nums text-slate-400">
          <span>Source: {archive.sourceLabel}</span>
          <span>
            {archive.totalFiles} files · {formatBytes(archive.totalBytes)}
          </span>
        </div>
      </div>

      {/* Right Detail Pane: Studies, Series, ExamFiles (PRIVATE.PID), Loaded Assets */}
      <div className="flex flex-1 flex-col overflow-y-auto p-5 space-y-5">
        {activePatient ? (
          <>
            {/* Patient Header Summary */}
            <div className="rounded border border-slate-800 bg-[#0D121B] p-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="font-mono text-[11px] text-cyan-400">
                    PATIENT INDEX #{activePatient.patientIndex} · {activePatient.patientId}
                  </div>
                  <h3 className="mt-1 text-lg font-semibold text-white">{activePatient.name}</h3>
                  <div className="mt-1 text-xs text-slate-400">
                    Owner / Host: <span className="text-slate-200">{activePatient.owner}</span> ·
                    Backup Path:{' '}
                    <span className="font-mono text-slate-300">
                      {activePatient.patientPath || 'local'}
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-4 border-l border-slate-800 pl-4 font-mono text-xs tabular-nums">
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">Species</div>
                    <div className="mt-0.5 text-slate-200">
                      {activePatient.speciesLabel.split(' ')[0]}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">Sex / Age</div>
                    <div className="mt-0.5 text-slate-200">
                      {activePatient.sexLabel}
                      {activePatient.ageDisplay ? `, ${activePatient.ageDisplay}` : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500 uppercase">Birth Date</div>
                    <div className="mt-0.5 text-slate-200">{activePatient.birthDate ?? 'N/A'}</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Available Loaded Exam Assets for this Patient */}
            <div>
              <div className="mb-2.5 flex items-center justify-between">
                <h4 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                  Simulatable Backup Assets ({patientAssets.length})
                </h4>
              </div>
              {patientAssets.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {patientAssets.map((asset) => (
                    <div
                      key={asset.assetId}
                      className="flex gap-3 rounded border border-slate-800 bg-[#0D121B] p-3"
                    >
                      <div className="h-20 w-24 shrink-0 overflow-hidden rounded border border-slate-800 bg-black">
                        {asset.thumbnailUrl ? (
                          <img
                            src={asset.thumbnailUrl}
                            alt={asset.assetId}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center font-mono text-[10px] text-slate-500">
                            RAW DSC
                          </div>
                        )}
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col justify-between">
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-xs font-semibold text-cyan-300">
                              {asset.dicom
                                ? `${asset.dicom.modelName} DICOM`
                                : asset.vm?.probeName ?? (asset.assetType === 'BMP' ? 'DP-50 OS' : 'DP-50')}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400">
                              {asset.assetType === 'DCM'
                                ? asset.frameCount > 1
                                  ? `DCM ${asset.frameCount}F CINE`
                                  : 'DCM STILL'
                                : asset.assetType === 'CIN' && asset.hasRawBeamData && asset.frameCount > 1
                                  ? `CIN ${asset.frameCount}F LIVE`
                                  : asset.assetType === 'CIN'
                                    ? `CIN (${asset.declaredFrameCount}F)`
                                    : asset.hasRawBeamData
                                      ? 'FRM DSP'
                                      : 'BMP Screen'}
                            </span>
                          </div>
                          <div className="mt-0.5 text-xs text-slate-200">
                            {asset.dicom
                              ? `${asset.dicom.columns}×${asset.dicom.rows} · ${asset.dicom.isJpeg ? 'JPEG Cine' : asset.dicom.photometricInterpretation}`
                              : asset.backend?.examModeCaption ?? (asset.assetType === 'BMP' ? 'Screen Capture' : 'Ultrasound')}
                            {asset.machineMeasurements.length > 0 && (
                              <span className="ml-2 font-mono text-[10px] text-amber-300">
                                · {asset.machineMeasurements.length} Saved Meas
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                            {asset.assetId}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenAssetInWorkstation(asset.assetId)}
                          className="mt-2 inline-flex w-fit items-center gap-1.5 rounded border border-cyan-500/50 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/20"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Open in Workstation
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded border border-slate-800 bg-[#0D121B] px-4 py-3 text-xs text-slate-400">
                  No raw asset folders are bundled for this patient. Open your local Mindray DP-50
                  backup folder to inspect all studies and cine loops.
                </div>
              )}
            </div>

            {/* Studies, Series & PRIVATE.PID ExamFiles Table */}
            <div className="space-y-3">
              <h4 className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                Studies & PRIVATE.PID ExamFile Manifest
              </h4>
              {activePatient.studies.map((study) => (
                <div
                  key={study.studyIndex}
                  className="rounded border border-slate-800 bg-[#0D121B] overflow-hidden"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#0A0F17] px-4 py-2.5 font-mono text-xs">
                    <span className="font-semibold text-slate-200">
                      Study #{study.studyIndex} · {study.studyId}
                    </span>
                    <span className="tabular-nums text-slate-400">{study.studyDateDisplay}</span>
                  </div>

                  {study.series.map((ser) => (
                    <div key={ser.seriesIndex} className="p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-medium text-slate-200">{ser.examLabel}</span>
                          <span className="ml-2 font-mono text-[11px] text-slate-500">
                            Series #{ser.seriesIndex} · {ser.seriesPath}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] tabular-nums text-cyan-400">
                          {ser.imageCount} FRM · {ser.clipCount} CIN ({ser.examFiles.length} files)
                        </span>
                      </div>

                      {ser.examFiles.length > 0 && (
                        <div className="overflow-x-auto rounded border border-slate-800">
                          <table className="w-full border-collapse text-left font-mono text-[11px]">
                            <thead className="bg-[#07090E] text-slate-400">
                              <tr className="border-b border-slate-800">
                                <th className="px-2.5 py-1.5 font-medium">#</th>
                                <th className="px-2.5 py-1.5 font-medium">Exam File</th>
                                <th className="px-2.5 py-1.5 font-medium">Type</th>
                                <th className="px-2.5 py-1.5 font-medium">Saved Timestamp</th>
                                <th className="px-2.5 py-1.5 text-right font-medium">Size</th>
                                <th className="px-2.5 py-1.5 text-right font-medium">Action</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60 tabular-nums">
                              {ser.examFiles.map((ef) => {
                                const isLoaded = patientAssetIds.has(ef.assetId);
                                return (
                                  <tr key={ef.examFileIndex} className="hover:bg-[#101826]">
                                    <td className="px-2.5 py-1.5 text-slate-500">
                                      {ef.instanceNumber}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-slate-200">{ef.filename}</td>
                                    <td className="px-2.5 py-1.5">
                                      <span className="inline-flex items-center gap-1 text-cyan-300">
                                        {ef.imgType === 'CIN' ? (
                                          <Film className="h-3 w-3" />
                                        ) : (
                                          <FileImage className="h-3 w-3" />
                                        )}
                                        {ef.imgType}
                                      </span>
                                    </td>
                                    <td className="px-2.5 py-1.5 text-slate-400">
                                      {ef.savedDateDisplay}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-right text-slate-300">
                                      {formatBytes(ef.fileLengthBytes)}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-right">
                                      {isLoaded ? (
                                        <button
                                          type="button"
                                          onClick={() => onOpenAssetInWorkstation(ef.assetId)}
                                          className="text-cyan-400 hover:underline"
                                        >
                                          Open
                                        </button>
                                      ) : (
                                        <span className="text-slate-600">Index only</span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>

            {/* Saved Machine Distance Measurements (app.xml + app.dat) */}
            {patientAssets.some((a) => a.machineMeasurements.length > 0) && (
              <div className="rounded border border-slate-800 bg-[#0D121B] p-4 space-y-3">
                <h4 className="text-xs font-semibold tracking-wider text-amber-300 uppercase">
                  Saved Machine Distance Measurements (app.dat)
                </h4>
                <div className="overflow-x-auto rounded border border-slate-800">
                  <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
                    <thead className="border-b border-slate-800 bg-[#07090E] text-[11px] text-slate-400">
                      <tr>
                        <th className="px-3 py-2 font-medium">Exam Asset</th>
                        <th className="px-2.5 py-2 font-medium">Probe</th>
                        <th className="px-2.5 py-2 font-medium">Measurements</th>
                        <th className="px-3 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {patientAssets
                        .filter((a) => a.machineMeasurements.length > 0)
                        .map((a) => (
                          <tr key={`meas-${a.assetId}`} className="hover:bg-[#101826]">
                            <td className="px-3 py-2 text-slate-200">{a.assetId}</td>
                            <td className="px-2.5 py-2 text-cyan-300">
                              {a.vm?.probeName ?? 'DP-50'}
                            </td>
                            <td className="px-2.5 py-2 text-amber-300">
                              {a.machineMeasurements
                                .map((m) => `${m.channel} ${m.label}: ${m.displayValue}`)
                                .join('  ·  ')}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <button
                                type="button"
                                onClick={() => onOpenAssetInWorkstation(a.assetId)}
                                className="text-cyan-400 hover:underline"
                              >
                                View
                              </button>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Recorded HistMeasTable Clinical Measurements */}
            {patientMeasurements.length > 0 && (
              <div className="rounded border border-slate-800 bg-[#0D121B] p-4">
                <h4 className="mb-2 text-xs font-semibold tracking-wider text-slate-400 uppercase">
                  Recorded Measurements (PRIVATE.PID · HistMeasTable)
                </h4>
                <div className="grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
                  {patientMeasurements.map((m, i) => (
                    <div key={i} className="rounded border border-slate-800 bg-[#07090E] p-2">
                      <div className="text-[10px] text-slate-500">{m.label}</div>
                      <div className="mt-0.5 text-amber-300 tabular-nums">{m.displayValue}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-slate-500">
            No patient records found in this backup archive.
          </div>
        )}
      </div>
    </div>
  );
};
