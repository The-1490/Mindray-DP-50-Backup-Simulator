import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Send, Trash2 } from 'lucide-react';
import type { GeminiChatTurn, McpToolTraceItem, WorkspaceFileItem } from '../types/api';

interface GeminiAnalystViewProps {
  files: WorkspaceFileItem[];
  focusedFilename: string | null;
  pendingPrompt: string | null;
  onConsumePendingPrompt: () => void;
}

const STARTER_PROMPTS = [
  {
    label: 'Audit toàn bộ file CIN/FRM',
    prompt:
      'Hãy dùng MCP để đọc toàn bộ các file CIN và FRM trong workspace, phân loại định dạng thực tế, tóm tắt timeline siêu âm, chỉ rõ các số thứ tự sequence bị thiếu và kiểm tra tính toàn vẹn của từng file.',
  },
  {
    label: 'So sánh FRM và CIN đầu tiên',
    prompt:
      'Dùng MCP để inspect và so sánh chi tiết ở mức byte giữa 202612191037150001SMP.FRM và 202612191037160002SMP.CIN, giải thích rõ cấu trúc 26 byte của từng file.',
  },
  {
    label: 'Phân tích khung hình ảnh (Vision)',
    prompt:
      'Kiểm tra xem trong workspace có file CIN/FRM nào chứa dữ liệu pixel hình ảnh không; nếu có hãy dùng extract_frame_preview để xem và mô tả chi tiết hình ảnh siêu âm/Cineon đó.',
  },
];

function ToolTraceRow({ item }: { item: McpToolTraceItem }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="border border-slate-800/90 bg-[#080C13] rounded text-xs">
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        className="w-full flex items-center justify-between gap-3 px-3 py-2 text-left hover:bg-slate-800/30 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          )}
          <span className="font-mono text-cyan-300 truncate">{item.toolName}</span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="font-mono text-slate-400 truncate">
            {JSON.stringify(item.arguments)}
          </span>
        </div>
        <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
          {item.hasImage && <span className="text-emerald-400">Image</span>}
          <span className={item.ok ? 'text-emerald-400' : 'text-rose-400'}>
            {item.ok ? '● OK' : '✖ Error'}
          </span>
          <span className="text-slate-500">{item.durationMs} ms</span>
        </div>
      </button>

      {expanded && (
        <div className="px-3 pb-3 pt-1 border-t border-slate-800/70">
          <pre className="max-h-56 overflow-auto bg-[#05080D] p-2.5 rounded text-[11px] font-mono text-slate-300 leading-relaxed">
            {JSON.stringify(item.structured, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

export function GeminiAnalystView({
  files,
  focusedFilename,
  pendingPrompt,
  onConsumePendingPrompt,
}: GeminiAnalystViewProps) {
  const [turns, setTurns] = useState<GeminiChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const sendPrompt = async (promptText: string) => {
    const clean = promptText.trim();
    if (!clean || loading) return;

    const userTurn: GeminiChatTurn = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: clean,
    };

    const nextHistory = turns.map((t) => ({ role: t.role, text: t.text }));
    setTurns((prev) => [...prev, userTurn]);
    setInput('');
    setLoading(true);

    try {
      const res = await fetch('/api/gemini/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: clean,
          focusedFilename: focusedFilename ?? undefined,
          history: nextHistory,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Request failed with HTTP ${res.status}`);
      }

      const assistantTurn: GeminiChatTurn = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: data.answer,
        model: data.model,
        toolTrace: data.toolTrace ?? [],
        extractedImages: data.extractedImages ?? [],
      };
      setTurns((prev) => [...prev, assistantTurn]);
    } catch (err) {
      const errorTurn: GeminiChatTurn = {
        id: `e-${Date.now()}`,
        role: 'assistant',
        text: '',
        error: err instanceof Error ? err.message : 'Unexpected Gemini API error',
      };
      setTurns((prev) => [...prev, errorTurn]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (pendingPrompt) {
      const p = pendingPrompt;
      onConsumePendingPrompt();
      void sendPrompt(p);
    }
  }, [pendingPrompt]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, loading]);

  return (
    <div className="flex-1 flex flex-col bg-[#07090E] overflow-hidden">
      {/* Sub-header */}
      <div className="flex items-center justify-between gap-4 px-6 py-3 border-b border-slate-800 bg-[#0A0E16]">
        <div className="flex items-center gap-3 text-xs">
          <span className="font-semibold text-slate-100">Gemini + MCP Analyst</span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="text-slate-400 font-mono tabular-nums">
            {files.length} files indexed · 6 MCP tools active
            {focusedFilename ? ` · Active: ${focusedFilename}` : ''}
          </span>
        </div>
        {turns.length > 0 && (
          <button
            type="button"
            onClick={() => setTurns([])}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Session
          </button>
        )}
      </div>

      {/* Transcript Stage */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="max-w-4xl mx-auto space-y-6">
          {turns.length === 0 && (
            <div className="py-10 space-y-6">
              <div>
                <h1 className="text-2xl font-semibold text-slate-100 tracking-tight">
                  Inspect CIN and FRM files through Gemini MCP
                </h1>
                <p className="mt-2 text-sm text-slate-400 max-w-2xl leading-relaxed">
                  Ask Gemini in Vietnamese or English to read headers, dump hex bytes, check sequence gaps, compare two
                  files, or decode pixel frames. Every response executes real calls against this workspace&apos;s MCP tools.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => void sendPrompt(item.prompt)}
                    className="text-left p-4 border border-slate-800 bg-[#0D121B] rounded-md hover:border-cyan-500/60 transition-colors cursor-pointer space-y-1.5"
                  >
                    <div className="text-xs font-semibold text-cyan-300">{item.label}</div>
                    <div className="text-xs text-slate-400 line-clamp-3 leading-relaxed">
                      {item.prompt}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {turns.map((turn) => (
            <div key={turn.id} className="space-y-3">
              {turn.role === 'user' ? (
                <div className="flex justify-end">
                  <div className="max-w-2xl bg-slate-800/90 border border-slate-700 text-slate-100 text-sm px-4 py-3 rounded-md whitespace-pre-wrap leading-relaxed">
                    {turn.text}
                  </div>
                </div>
              ) : (
                <div className="border border-slate-800 bg-[#0D121B] rounded-md p-5 space-y-4">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span className="font-semibold text-slate-200">Gemini MCP Analyst</span>
                    <span className="font-mono tabular-nums">
                      {turn.toolTrace ? `${turn.toolTrace.length} MCP tool calls` : 'Response'}
                    </span>
                  </div>

                  {turn.toolTrace && turn.toolTrace.length > 0 && (
                    <div className="space-y-1.5">
                      {turn.toolTrace.map((trace) => (
                        <ToolTraceRow key={trace.id} item={trace} />
                      ))}
                    </div>
                  )}

                  {turn.extractedImages && turn.extractedImages.length > 0 && (
                    <div className="flex flex-wrap gap-3 pt-1">
                      {turn.extractedImages.map((img, i) => (
                        <figure
                          key={`${img.filename}-${i}`}
                          className="border border-slate-800 bg-black p-2 rounded"
                        >
                          <img
                            src={img.dataUrl}
                            alt={`${img.filename} frame ${img.frameIndex}`}
                            referrerPolicy="no-referrer"
                            className="max-h-40 block"
                          />
                          <figcaption className="mt-1.5 text-[11px] font-mono text-slate-400">
                            {img.filename} · Frame #{img.frameIndex}
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                  )}

                  {turn.error ? (
                    <div className="text-xs font-mono text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded p-3">
                      ✖ {turn.error}
                    </div>
                  ) : (
                    <div className="text-sm text-slate-200 whitespace-pre-wrap leading-7">
                      {turn.text}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}

          {loading && (
            <div className="border border-slate-800 bg-[#0D121B] rounded-md p-5 text-xs font-mono text-cyan-300">
              Gemini is invoking MCP tools and reading CIN/FRM files...
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendPrompt(input);
        }}
        className="border-t border-slate-800 bg-[#0A0E16] px-6 py-4"
      >
        <div className="max-w-4xl mx-auto flex items-center gap-3">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Gemini to read, inspect, or compare CIN/FRM files via MCP..."
            disabled={loading}
            className="flex-1 bg-[#07090E] border border-slate-700 rounded-md px-4 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-400"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold bg-cyan-500 text-slate-950 rounded-md hover:bg-cyan-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            Ask Gemini
          </button>
        </div>
      </form>
    </div>
  );
}
