import { useEffect, useState } from 'react';
import { ArrowRightLeft, ExternalLink } from 'lucide-react';
import type { ComparisonReport, TimelineReport, WorkspaceFileItem } from '../types/api';

interface StudyTimelineViewProps {
  timeline: TimelineReport | null;
  files: WorkspaceFileItem[];
  onInspectFile: (filename: string) => void;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${s.toString().padStart(2, '0')}s`;
}

export function StudyTimelineView({
  timeline,
  files,
  onInspectFile,
}: StudyTimelineViewProps) {
  const [fileA, setFileA] = useState<string>(files[0]?.filename ?? '');
  const [fileB, setFileB] = useState<string>(files[1]?.filename ?? files[0]?.filename ?? '');
  const [comparison, setComparison] = useState<ComparisonReport | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  useEffect(() => {
    if (files.length >= 1 && !files.some((f) => f.filename === fileA)) {
      setFileA(files[0].filename);
    }
    if (files.length >= 2 && !files.some((f) => f.filename === fileB)) {
      setFileB(files[1].filename);
    }
  }, [files, fileA, fileB]);

  const handleCompare = async () => {
    if (!fileA || !fileB) return;
    setCompareLoading(true);
    setCompareError(null);
    try {
      const res = await fetch('/api/study/compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileA, fileB }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Comparison failed');
      setComparison(data);
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : 'Comparison error');
    } finally {
      setCompareLoading(false);
    }
  };

  if (!timeline) {
    return (
      <div className="p-8 text-sm text-slate-400">
        Loading study timeline data...
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-[#07090E] p-6 lg:p-8">
      <div className="max-w-7xl mx-auto space-y-8">
        <div>
          <h1 className="text-2xl font-semibold text-slate-100 tracking-tight">
            Study Acquisition Timeline &amp; Sequence Audit
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
            Cross-file chronological breakdown of all loaded CIN and FRM records, grouped by Mindray exam preset with
            automated detection of missing acquisition sequence numbers.
          </p>
        </div>

        {/* 4-Column Quantitative Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="border border-slate-800 bg-[#0D121B] rounded-md p-4">
            <div className="text-xs text-slate-400">Total Study Files</div>
            <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-100">
              {timeline.totalFiles}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-400 tabular-nums">
              {timeline.frmCount} FRM · {timeline.cinCount} CIN
            </div>
          </div>

          <div className="border border-slate-800 bg-[#0D121B] rounded-md p-4">
            <div className="text-xs text-slate-400">Exam Preset Sessions</div>
            <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-cyan-300">
              {timeline.sessions.length}
            </div>
            <div className="mt-1 text-xs font-mono text-slate-400 truncate">
              {timeline.sessions.map((s) => s.examCode).join(' · ') || 'None'}
            </div>
          </div>

          <div className="border border-slate-800 bg-[#0D121B] rounded-md p-4">
            <div className="text-xs text-slate-400">Pixel-Bearing Assets</div>
            <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-100">
              {timeline.pixelBearingCount}
              <span className="text-xs font-normal text-slate-500 ml-1.5">
                / {timeline.totalFiles}
              </span>
            </div>
            <div className="mt-1 text-xs text-slate-400">
              {timeline.manifestOnlyCount} index-only manifest stubs
            </div>
          </div>

          <div className="border border-slate-800 bg-[#0D121B] rounded-md p-4">
            <div className="text-xs text-slate-400">Missing Sequence Slots</div>
            <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-amber-300">
              {timeline.sessions.reduce((acc, s) => acc + s.missingSequences.length, 0)}
            </div>
            <div className="mt-1 text-xs text-slate-400">
              Detected across sequence ranges
            </div>
          </div>
        </div>

        {/* Exam Sessions Breakdown */}
        <div className="space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">Exam Sessions</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {timeline.sessions.map((session) => (
              <div
                key={session.examCode}
                className="border border-slate-800 bg-[#0D121B] rounded-md p-5 space-y-3"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <div>
                    <span className="font-mono text-base font-semibold text-cyan-300">
                      {session.examCode}
                    </span>
                    <span className="text-slate-600 mx-2" aria-hidden="true">·</span>
                    <span className="text-sm font-medium text-slate-200">{session.examName}</span>
                  </div>
                  <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                    {session.fileCount} files ({session.frmCount} FRM / {session.cinCount} CIN)
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-4 pt-2 border-t border-slate-800/70 text-xs font-mono tabular-nums">
                  <div>
                    <div className="text-slate-500 font-sans">Time Window</div>
                    <div className="mt-1 text-slate-300">
                      {session.startIso ? session.startIso.slice(11, 19) : 'N/A'} —{' '}
                      {session.endIso ? session.endIso.slice(11, 19) : 'N/A'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 font-sans">Session Span</div>
                    <div className="mt-1 text-slate-300">
                      {formatDuration(session.durationSeconds)}
                    </div>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-800/70 text-xs">
                  <div className="text-slate-500">
                    Present sequences:{' '}
                    <span className="font-mono text-slate-300 tabular-nums">
                      {session.sequenceNumbers.length > 0
                        ? session.sequenceNumbers
                            .map((n) => `#${String(n).padStart(4, '0')}`)
                            .join(', ')
                        : 'N/A'}
                    </span>
                  </div>
                  {session.missingSequences.length > 0 && (
                    <div className="mt-1 text-amber-300">
                      ▲ Missing sequence indices:{' '}
                      <span className="font-mono tabular-nums">
                        {session.missingSequences
                          .map((n) => `#${String(n).padStart(4, '0')}`)
                          .join(', ')}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Chronological Acquisition Table */}
        <div className="space-y-3">
          <h2 className="text-sm font-semibold text-slate-200">Chronological Capture Log</h2>
          <div className="border border-slate-800 rounded-md overflow-hidden bg-[#0D121B]">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-[#0A0E16] text-slate-400">
                    <th className="py-3 px-4 font-medium">Timestamp</th>
                    <th className="py-3 px-4 font-medium">Delta</th>
                    <th className="py-3 px-4 font-medium">Filename</th>
                    <th className="py-3 px-4 font-medium">Seq</th>
                    <th className="py-3 px-4 font-medium">Preset</th>
                    <th className="py-3 px-4 font-medium">Type</th>
                    <th className="py-3 px-4 font-medium text-right">Size</th>
                    <th className="py-3 px-4 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                  {timeline.timeline.map((row) => (
                    <tr
                      key={row.filename}
                      className="hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-2.5 px-4 text-slate-200 whitespace-nowrap">
                        {row.timestampDisplay ?? '—'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-400 whitespace-nowrap">
                        {row.deltaFromPrevSeconds !== null
                          ? `+${formatDuration(row.deltaFromPrevSeconds)}`
                          : 'T+0s'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-100 whitespace-nowrap">
                        {row.filename}
                      </td>
                      <td className="py-2.5 px-4 text-slate-300">
                        {row.sequenceNumber !== null
                          ? `#${String(row.sequenceNumber).padStart(4, '0')}`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-cyan-300">
                        {row.examCode ?? '—'}
                      </td>
                      <td className="py-2.5 px-4 font-sans text-slate-300 whitespace-nowrap">
                        {row.mediaKind === 'cine-loop' ? 'Cine Loop' : 'Single Frame'}
                      </td>
                      <td className="py-2.5 px-4 text-right text-slate-400 whitespace-nowrap">
                        {row.sizeBytes.toLocaleString()} B
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onInspectFile(row.filename)}
                          className="inline-flex items-center gap-1 font-sans text-cyan-400 hover:text-cyan-300 cursor-pointer whitespace-nowrap"
                        >
                          Inspect
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Side-by-Side Binary & Structural Diff */}
        <div className="border border-slate-800 bg-[#0D121B] rounded-md p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-200">
                Side-by-Side CIN/FRM Structural Comparator
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Compare header metadata, capture timestamps, and raw byte offsets between any two files.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={fileA}
                onChange={(e) => setFileA(e.target.value)}
                className="bg-[#070A10] border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-200"
              >
                {files.map((f) => (
                  <option key={f.filename} value={f.filename}>
                    {f.filename}
                  </option>
                ))}
              </select>
              <ArrowRightLeft className="w-3.5 h-3.5 text-slate-500" />
              <select
                value={fileB}
                onChange={(e) => setFileB(e.target.value)}
                className="bg-[#070A10] border border-slate-700 rounded px-2.5 py-1.5 text-xs font-mono text-slate-200"
              >
                {files.map((f) => (
                  <option key={f.filename} value={f.filename}>
                    {f.filename}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={handleCompare}
                disabled={compareLoading || !fileA || !fileB}
                className="px-3.5 py-1.5 text-xs font-medium bg-cyan-500 text-slate-950 rounded hover:bg-cyan-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {compareLoading ? 'Comparing...' : 'Compare Files'}
              </button>
            </div>
          </div>

          {compareError && (
            <div className="text-xs text-rose-400 font-mono">{compareError}</div>
          )}

          {comparison && (
            <div className="space-y-3 pt-3 border-t border-slate-800">
              <div className="flex flex-wrap items-center gap-6 text-xs font-mono tabular-nums text-slate-300">
                <span>
                  Differing Bytes: <strong className="text-cyan-300">{comparison.differingByteCount}</strong>
                </span>
                <span>
                  First Diff Offset:{' '}
                  <strong className="text-slate-100">
                    {comparison.firstDiffOffset !== null
                      ? `0x${comparison.firstDiffOffset.toString(16).toUpperCase().padStart(4, '0')}`
                      : 'Identical'}
                  </strong>
                </span>
                {comparison.timestampDeltaSeconds !== null && (
                  <span>
                    Timestamp Delta:{' '}
                    <strong className="text-emerald-300">
                      {comparison.timestampDeltaSeconds >= 0 ? '+' : ''}
                      {comparison.timestampDeltaSeconds}s
                    </strong>
                  </span>
                )}
              </div>

              <div className="overflow-x-auto border border-slate-800 rounded">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 bg-[#0A0E16] text-slate-400">
                      <th className="py-2 px-3 font-medium">Field</th>
                      <th className="py-2 px-3 font-mono font-medium">{comparison.fileA}</th>
                      <th className="py-2 px-3 font-mono font-medium">{comparison.fileB}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                    {comparison.differences.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="py-3 px-3 text-emerald-400">
                          Both files are byte-identical.
                        </td>
                      </tr>
                    ) : (
                      comparison.differences.map((d) => (
                        <tr key={d.field}>
                          <td className="py-2 px-3 font-sans text-slate-400">{d.field}</td>
                          <td className="py-2 px-3 text-slate-200">{d.valueA}</td>
                          <td className="py-2 px-3 text-cyan-300">{d.valueB}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
