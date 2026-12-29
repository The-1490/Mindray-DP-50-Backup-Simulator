import { useState } from 'react';
import type { ByteFieldSpan } from '../lib/cinFrmParser';
import type { HexDumpData } from '../types/api';

interface HexInspectorProps {
  hex: HexDumpData | null;
  byteSpans: ByteFieldSpan[];
  selectedSpanIndex: number | null;
  onSelectSpan: (index: number | null) => void;
}

const SPAN_TEXT_STYLES: Record<ByteFieldSpan['tone'], string> = {
  cyan: 'text-cyan-300 bg-cyan-500/15',
  emerald: 'text-emerald-300 bg-emerald-500/15',
  amber: 'text-amber-300 bg-amber-500/15',
  slate: 'text-slate-300 bg-slate-700/40',
};

export function HexInspector({
  hex,
  byteSpans,
  selectedSpanIndex,
  onSelectSpan,
}: HexInspectorProps) {
  const [hoveredOffset, setHoveredOffset] = useState<number | null>(null);

  if (!hex) {
    return (
      <div className="p-4 text-xs text-slate-400 font-mono">
        Select a CIN or FRM file to inspect its raw byte buffer.
      </div>
    );
  }

  const findSpanAt = (absOffset: number): { span: ByteFieldSpan; index: number } | null => {
    for (let i = 0; i < byteSpans.length; i++) {
      const s = byteSpans[i];
      if (absOffset >= s.offset && absOffset < s.offset + s.length) {
        return { span: s, index: i };
      }
    }
    return null;
  };

  const activeInfo =
    hoveredOffset !== null
      ? findSpanAt(hoveredOffset)
      : selectedSpanIndex !== null && byteSpans[selectedSpanIndex]
        ? { span: byteSpans[selectedSpanIndex], index: selectedSpanIndex }
        : null;

  return (
    <div className="flex flex-col border-t border-slate-800 bg-[#0A0E15]">
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-2.5 border-b border-slate-800/80">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-medium text-slate-200">Hex &amp; ASCII Buffer</span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="font-mono tabular-nums text-slate-400">
            Showing {hex.length} of {hex.totalBytes.toLocaleString()} bytes (offset 0x
            {hex.offset.toString(16).toUpperCase().padStart(4, '0')})
          </span>
        </div>
        <div className="text-xs font-mono tabular-nums text-slate-400 truncate max-w-md">
          {activeInfo ? (
            <span className="text-cyan-300">
              {activeInfo.span.label}: {activeInfo.span.value} [0x
              {activeInfo.span.offset.toString(16).toUpperCase().padStart(2, '0')}..0x
              {(activeInfo.span.offset + activeInfo.span.length - 1)
                .toString(16)
                .toUpperCase()
                .padStart(2, '0')}
              ]
            </span>
          ) : (
            <span>Hover or click a byte field to inspect offset mapping</span>
          )}
        </div>
      </div>

      {byteSpans.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-5 py-2 border-b border-slate-800/60 bg-[#0C111A] text-xs">
          {byteSpans.map((span, idx) => {
            const isSelected = selectedSpanIndex === idx;
            return (
              <button
                key={`${span.label}-${span.offset}`}
                type="button"
                onClick={() => onSelectSpan(isSelected ? null : idx)}
                className={`inline-flex items-center gap-2 py-0.5 text-left transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isSelected
                    ? 'text-cyan-300 underline underline-offset-4'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  0x{span.offset.toString(16).toUpperCase().padStart(2, '0')}
                </span>
                <span>{span.label}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="overflow-x-auto max-h-56 px-5 py-3 font-mono text-xs leading-6 tabular-nums">
        <div className="min-w-[680px]">
          {hex.rows.map((row, rowIdx) => {
            const rowBaseOffset = hex.offset + rowIdx * 16;
            return (
              <div key={row.offsetHex} className="flex items-center gap-4 hover:bg-slate-800/30 px-1 rounded">
                <span className="text-slate-500 select-none w-20 shrink-0">{row.offsetHex}</span>

                <div className="flex items-center gap-1.5">
                  {row.hexBytes.map((hexByte, colIdx) => {
                    const absOffset = rowBaseOffset + colIdx;
                    const isPadding = hexByte.trim() === '';
                    const match = !isPadding ? findSpanAt(absOffset) : null;
                    const isExplicitlySelected =
                      match !== null && selectedSpanIndex === match.index;
                    const toneClass = match ? SPAN_TEXT_STYLES[match.span.tone] : 'text-slate-300';

                    return (
                      <span
                        key={colIdx}
                        onMouseEnter={() => !isPadding && setHoveredOffset(absOffset)}
                        onMouseLeave={() => setHoveredOffset(null)}
                        onClick={() => match && onSelectSpan(match.index)}
                        className={`w-6 text-center rounded-sm transition-colors ${
                          colIdx === 7 ? 'mr-2' : ''
                        } ${isPadding ? 'text-transparent select-none' : toneClass} ${
                          isExplicitlySelected ? 'ring-1 ring-cyan-400 font-semibold' : ''
                        } ${match ? 'cursor-pointer' : ''}`}
                      >
                        {isPadding ? '00' : hexByte}
                      </span>
                    );
                  })}
                </div>

                <span className="text-slate-600 select-none">|</span>

                <div className="flex items-center tracking-wider">
                  {row.ascii.split('').map((ch, colIdx) => {
                    const absOffset = rowBaseOffset + colIdx;
                    const isPadding = row.hexBytes[colIdx]?.trim() === '';
                    const match = !isPadding ? findSpanAt(absOffset) : null;
                    const isSelected = match !== null && selectedSpanIndex === match.index;
                    return (
                      <span
                        key={colIdx}
                        onMouseEnter={() => !isPadding && setHoveredOffset(absOffset)}
                        onMouseLeave={() => setHoveredOffset(null)}
                        className={`${
                          isSelected
                            ? 'text-cyan-300 bg-cyan-500/20'
                            : match
                              ? 'text-slate-200'
                              : 'text-slate-500'
                        }`}
                      >
                        {ch === ' ' ? '\u00A0' : ch}
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
