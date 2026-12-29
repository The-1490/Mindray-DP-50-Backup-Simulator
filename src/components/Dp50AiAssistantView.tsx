import React, { useMemo, useState } from 'react';
import { Bot, Play, Send, Terminal } from 'lucide-react';
import type { Dp50BackupArchive } from '../lib/dp50BackupLoader';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  toolsUsed?: string[];
  mode?: 'gemini-mcp' | 'local-analyzer';
}

interface Dp50AiAssistantViewProps {
  archive: Dp50BackupArchive;
  selectedAssetId: string;
}

const SUGGESTED_PROMPTS = [
  'Tóm tắt toàn bộ bệnh nhân và ca siêu âm trong bản backup Mindray DP-50 này',
  'Phân tích thông số đầu dò, độ sâu, Gain, TGC và hiệu chuẩn mm/px của ca đang chọn',
  'Kiểm tra tính toàn vẹn cấu trúc backup (BASICINFO.PID, PRIVATE.PID, BC_CinePartition0.bin)',
  'So sánh cấu hình đầu dò Linear 75L38EA và Micro-Convex 65C15EAV trong dữ liệu mẫu',
];

const MCP_TOOLS = [
  {
    name: 'list_dp50_patients',
    description: 'List patients, studies, and series parsed from BASICINFO.PID & PRIVATE.PID.',
    sampleArgs: {},
  },
  {
    name: 'inspect_dp50_exam',
    description: 'Inspect VirtualMachine.txt, BackEndSystem.txt, DcmRegionPara.txt, and app.xml.',
    sampleArgs: { assetId: '' },
  },
  {
    name: 'get_dp50_dsp_parameters',
    description: 'Extract 8-band TGC, Gain, iClear, Gray Map, and physical mm/px calibration.',
    sampleArgs: { assetId: '' },
  },
  {
    name: 'render_dp50_ultrasound_frame',
    description: 'Run Mindray DP-50 Linear/Convex DSC and return a scan-converted PNG frame.',
    sampleArgs: { assetId: '', frameIndex: 0 },
  },
  {
    name: 'audit_dp50_backup',
    description: 'Audit backup completeness, SQLite databases, and raw beamformer partitions.',
    sampleArgs: {},
  },
];

/**
 * Deterministic in-browser DP-50 backup analyzer used automatically on static GitHub Pages
 * or whenever the server-side Gemini backend is unavailable.
 */
function runLocalDp50Analysis(
  question: string,
  archive: Dp50BackupArchive,
  selectedAssetId: string,
): { text: string; toolsUsed: string[] } {
  const q = question.toLowerCase();
  const active =
    archive.assets.find((a) => a.assetId === selectedAssetId) ?? archive.assets[0] ?? null;

  if (/so sánh|compare|75l38|65c15|convex|linear/.test(q)) {
    const linear = archive.assets.find((a) => a.vm?.probeType === 'linear');
    const convex = archive.assets.find((a) => a.vm?.probeType === 'convex');
    const lines = [
      `So sánh đầu dò Mindray DP-50 trong bản backup (${archive.machineType}):`,
      linear?.vm
        ? `• Linear ${linear.vm.probeName} (${linear.assetId}): ${linear.vm.totalDispLineNum} đường quét × ${linear.vm.uploadPointNum} mẫu/đường, độ sâu ${(linear.vm.depthMm / 10).toFixed(2)} cm, tiêu cự ${(linear.vm.focusDepthMm / 10).toFixed(2)} cm, FR ${linear.vm.frameRateHz.toFixed(1)} Hz, Gain G${linear.backend?.bGain ?? linear.vm.bGainDisplay}, iClear ${linear.backend?.iClearLevel ?? 3}.`
        : '• Không tìm thấy asset Linear trong bản backup hiện tại.',
      convex?.vm
        ? `• Micro-Convex ${convex.vm.probeName} (${convex.assetId}): bán kính cong ${convex.vm.probeRadiusMm.toFixed(1)} mm, ${convex.vm.totalDispLineNum} đường quét cực × ${convex.vm.uploadPointNum} mẫu/đường, độ sâu ${(convex.vm.depthMm / 10).toFixed(2)} cm, tiêu cự ${(convex.vm.focusDepthMm / 10).toFixed(2)} cm, FR ${convex.vm.frameRateHz.toFixed(1)} Hz, Gain G${convex.backend?.bGain ?? convex.vm.bGainDisplay}, iClear ${convex.backend?.iClearLevel ?? 4}.`
        : '• Không tìm thấy asset Convex trong bản backup hiện tại.',
    ];
    return {
      text: lines.join('\n'),
      toolsUsed: ['inspect_dp50_exam', 'get_dp50_dsp_parameters'],
    };
  }

  if (/kiểm tra|toàn vẹn|audit|integrity|cấu trúc/.test(q)) {
    const rawCount = archive.assets.filter((a) => a.hasRawBeamData).length;
    const thumbCount = archive.assets.filter((a) => a.hasThumbnail).length;
    const totalFrames = archive.assets.reduce((acc, a) => acc + a.frameCount, 0);
    const lines = [
      `Báo cáo kiểm tra toàn vẹn bản backup Mindray ${archive.machineType}:`,
      `• Nguồn dữ liệu: ${archive.sourceLabel} (${archive.totalFiles} tệp, ${(archive.totalBytes / 1024).toFixed(1)} KB).`,
      `• Cơ sở dữ liệu BASICINFO.PID: Đã giải mã ${archive.patients.length} hồ sơ bệnh nhân.`,
      `• Các gói tài nguyên siêu âm: ${archive.assets.length} asset (${rawCount} có dữ liệu chùm tia gốc BC_CinePartition0.bin với tổng ${totalFrames} khung hình; ${thumbCount} có ảnh màn hình DP-50 gốc).`,
      `• Trạng thái mô phỏng DSC: Sẵn sàng xử lý thời gian thực cho cả chế độ B-Mode và B+M Mode.`,
    ];
    return { text: lines.join('\n'), toolsUsed: ['audit_dp50_backup'] };
  }

  if (/đầu dò|tgc|gain|thông số|hiệu chuẩn|mm\/px|dsp|đang chọn/.test(q) && active) {
    const vm = active.vm;
    const be = active.backend;
    const dcm = active.dcmRegion;
    const lines = [
      `Thông số kỹ thuật ca siêu âm ${active.assetId} (${active.captureDateDisplay}):`,
      `• Hệ thống: ${active.appXml?.productType ?? 'DP50'} Firmware ${active.appXml?.sysSoftBuild ?? '5.4.1'} · Chế độ khám: ${be?.examModeCaption ?? dcm?.examName ?? 'Ultrasound'}.`,
      vm
        ? `• Đầu dò: ${vm.probeName} (${vm.probeType === 'convex' ? `Convex R=${vm.probeRadiusMm}mm` : 'Linear Array'}), ma trận chùm tia ${vm.totalDispLineNum}L × ${vm.uploadPointNum}S, độ sâu ${(vm.depthMm / 10).toFixed(2)} cm, tiêu cự ${(vm.focusDepthMm / 10).toFixed(2)} cm, FR ${vm.frameRateHz.toFixed(1)} Hz, ${vm.mitiLabel}.`
        : '• Không có VirtualMachine.txt.',
      be
        ? `• Bộ xử lý hậu kỳ DSP: Gain G${be.bGain}, Gray Map ${be.grayMapIdx}, iClear ${be.iClearLevel}, iBeam ${be.spaceCompSwitch ? 'Bật' : 'Tắt'}, TGC 8 băng = [${be.tgc.join(', ')}].`
        : '• Không có BackEndSystem.txt.',
      dcm
        ? `• Hiệu chuẩn đo đạc (DcmRegionPara.txt): ${(dcm.phyDeltaXCmPerPx * 10).toFixed(4)} mm/px (X) × ${(dcm.phyDeltaYCmPerPx * 10).toFixed(4)} mm/px (Y), vùng ROI (${dcm.x0}..${dcm.x1}, ${dcm.y0}..${dcm.y1}).`
        : '',
    ].filter(Boolean);
    return {
      text: lines.join('\n'),
      toolsUsed: ['inspect_dp50_exam', 'get_dp50_dsp_parameters'],
    };
  }

  // Default comprehensive backup overview
  const patientLines = archive.patients.map((p) => {
    const studyDate = p.studies[0]?.studyDateDisplay ?? 'N/A';
    const frms = p.studies.reduce(
      (acc, s) => acc + s.series.reduce((a2, sr) => a2 + sr.imageCount, 0),
      0,
    );
    const cins = p.studies.reduce(
      (acc, s) => acc + s.series.reduce((a2, sr) => a2 + sr.clipCount, 0),
      0,
    );
    return `• ${p.name} (${p.patientId}) — ${p.speciesLabel.split(' ')[0]}, ${p.sexLabel}${p.ageDisplay ? `, ${p.ageDisplay}` : ''} | Ngày khám: ${studyDate} | ${frms} FRM, ${cins} CIN`;
  });

  return {
    text: [
      `Tổng quan bản backup Mindray ${archive.machineType} (${archive.patients.length} bệnh nhân, ${archive.assets.length} ca sẵn sàng mô phỏng):`,
      ...patientLines,
      active
        ? `\nCa đang mở trong Workstation: ${active.assetId} (${active.vm?.probeName ?? 'DP-50'}, ${active.backend?.examModeCaption ?? 'Ultrasound'}, ${active.frameCount} khung hình).`
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
    toolsUsed: ['list_dp50_patients', 'audit_dp50_backup'],
  };
}

export const Dp50AiAssistantView: React.FC<Dp50AiAssistantViewProps> = ({
  archive,
  selectedAssetId,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: `Đã kết nối dữ liệu backup Mindray ${archive.machineType} (${archive.patients.length} bệnh nhân, ${archive.assets.length} gói dữ liệu siêu âm). Bạn có thể hỏi về hồ sơ iStation, thông số đầu dò/DSP, hoặc chạy trực tiếp các công cụ MCP ở bảng bên phải.`,
      mode: 'local-analyzer',
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);

  // MCP tool tester state
  const [selectedTool, setSelectedTool] = useState(MCP_TOOLS[0].name);
  const [toolOutput, setToolOutput] = useState<string>('');
  const [toolImageUrl, setToolImageUrl] = useState<string | null>(null);
  const [toolBusy, setToolBusy] = useState(false);

  const activeAsset = useMemo(
    () => archive.assets.find((a) => a.assetId === selectedAssetId) ?? archive.assets[0] ?? null,
    [archive.assets, selectedAssetId],
  );

  const sendPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || busy) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: trimmed,
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setBusy(true);

    try {
      // Attempt server-side Gemini + MCP endpoint first; gracefully fall back to in-browser DP-50 engine on GitHub Pages
      const res = await fetch('/api/dp50/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: trimmed,
          selectedAssetId,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          reply?: string;
          toolsUsed?: string[];
          mode?: 'gemini-mcp' | 'local-analyzer';
        };
        if (data.reply) {
          setMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              text: data.reply!,
              toolsUsed: data.toolsUsed,
              mode: data.mode ?? 'gemini-mcp',
            },
          ]);
          setBusy(false);
          return;
        }
      }
    } catch {
      // Expected on static GitHub Pages host — fall through to client-side DP-50 analyzer
    }

    const local = runLocalDp50Analysis(trimmed, archive, selectedAssetId);
    setMessages((prev) => [
      ...prev,
      {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: local.text,
        toolsUsed: local.toolsUsed,
        mode: 'local-analyzer',
      },
    ]);
    setBusy(false);
  };

  const handleRunMcpTool = async () => {
    setToolBusy(true);
    setToolImageUrl(null);
    const args: Record<string, unknown> =
      selectedTool === 'inspect_dp50_exam' ||
      selectedTool === 'get_dp50_dsp_parameters' ||
      selectedTool === 'render_dp50_ultrasound_frame'
        ? { assetId: activeAsset?.assetId ?? '' }
        : {};
    if (selectedTool === 'render_dp50_ultrasound_frame') {
      args.frameIndex = 0;
    }

    try {
      const res = await fetch('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: selectedTool, arguments: args },
        }),
      });
      if (res.ok) {
        const text = await res.text();
        // Parse either direct JSON or SSE data: line
        const jsonLine = text
          .split('\n')
          .find((l) => l.startsWith('data: '))
          ?.slice(6);
        const parsed = JSON.parse(jsonLine ?? text);
        const content = parsed?.result?.content ?? [];
        const imgBlock = content.find((c: { type?: string }) => c.type === 'image');
        if (imgBlock?.data) {
          setToolImageUrl(`data:${imgBlock.mimeType || 'image/png'};base64,${imgBlock.data}`);
        }
        const textBlocks = content
          .filter((c: { type?: string }) => c.type === 'text')
          .map((c: { text?: string }) => c.text)
          .join('\n');
        setToolOutput(textBlocks || JSON.stringify(parsed, null, 2));
        setToolBusy(false);
        return;
      }
    } catch {
      // Static GitHub Pages fallback
    }

    // Client-side deterministic preview of the MCP payload on GitHub Pages
    const localResult =
      selectedTool === 'list_dp50_patients'
        ? {
            machineType: archive.machineType,
            patients: archive.patients.map((p) => ({
              patientIndex: p.patientIndex,
              patientId: p.patientId,
              name: p.name,
              species: p.speciesLabel,
              sex: p.sexLabel,
              age: p.ageDisplay,
              studyCount: p.studies.length,
            })),
          }
        : selectedTool === 'inspect_dp50_exam' && activeAsset
          ? {
              assetId: activeAsset.assetId,
              assetType: activeAsset.assetType,
              captureDate: activeAsset.captureDateDisplay,
              vm: activeAsset.vm,
              appXml: activeAsset.appXml,
            }
          : selectedTool === 'get_dp50_dsp_parameters' && activeAsset
            ? {
                assetId: activeAsset.assetId,
                backend: activeAsset.backend,
                dcmRegion: activeAsset.dcmRegion,
              }
            : {
                machineType: archive.machineType,
                source: archive.sourceLabel,
                patients: archive.patients.length,
                assets: archive.assets.length,
                rawBeamAssets: archive.assets.filter((a) => a.hasRawBeamData).length,
              };

    if (selectedTool === 'render_dp50_ultrasound_frame' && activeAsset?.thumbnailUrl) {
      setToolImageUrl(activeAsset.thumbnailUrl);
    }
    setToolOutput(JSON.stringify(localResult, null, 2));
    setToolBusy(false);
  };

  return (
    <div className="flex h-[calc(100vh-3.5rem)] w-full overflow-hidden bg-[#07090E] text-slate-100">
      {/* Left: Clinical & Technical AI Chat */}
      <div className="flex min-w-0 flex-1 flex-col border-r border-slate-800">
        <div className="flex items-center justify-between border-b border-slate-800 bg-[#0D121B] px-4 py-3">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-white">
              Mindray DP-50 Clinical & Technical Analyst
            </h2>
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            Active: {activeAsset?.assetId ?? 'None'}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {messages.map((m) => (
            <div
              key={m.id}
              className={`max-w-3xl rounded border p-3.5 text-sm leading-relaxed ${
                m.role === 'user'
                  ? 'ml-auto border-cyan-500/40 bg-[#112132] text-slate-100'
                  : 'border-slate-800 bg-[#0D121B] text-slate-200'
              }`}
            >
              <div className="whitespace-pre-wrap">{m.text}</div>
              {m.toolsUsed && m.toolsUsed.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-slate-800/80 pt-2 font-mono text-[10px] text-cyan-400">
                  {m.toolsUsed.map((t) => (
                    <span
                      key={t}
                      className="rounded border border-slate-700 bg-[#07090E] px-1.5 py-0.5"
                    >
                      {t}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          {busy && (
            <div className="max-w-md rounded border border-slate-800 bg-[#0D121B] px-3.5 py-2.5 font-mono text-xs text-cyan-400">
              Analyzing Mindray DP-50 backup telemetry...
            </div>
          )}
        </div>

        {/* Suggested prompts + Input form */}
        <div className="border-t border-slate-800 bg-[#0D121B] p-3.5 space-y-2.5">
          <div className="flex flex-wrap gap-1.5">
            {SUGGESTED_PROMPTS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => sendPrompt(p)}
                className="rounded border border-slate-700 bg-[#07090E] px-2.5 py-1 text-left text-[11px] text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300"
              >
                {p}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendPrompt(input);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Hỏi về bệnh nhân iStation, thông số đầu dò, TGC, hiệu chuẩn mm/px..."
              className="flex-1 rounded border border-slate-700 bg-[#07090E] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded bg-cyan-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-cyan-500 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              Send
            </button>
          </form>
        </div>
      </div>

      {/* Right: Direct DP-50 MCP Tool Inspector */}
      <aside className="hidden w-96 shrink-0 flex-col bg-[#0D121B] lg:flex">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-cyan-400" />
            <span className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
              DP-50 MCP Tools
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-500">/mcp · stdio</span>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
          <div className="space-y-1.5">
            {MCP_TOOLS.map((t) => (
              <button
                key={t.name}
                type="button"
                onClick={() => setSelectedTool(t.name)}
                className={`w-full rounded border px-3 py-2 text-left transition-colors ${
                  selectedTool === t.name
                    ? 'border-cyan-500 bg-[#121D2D]'
                    : 'border-slate-800 bg-[#07090E] hover:border-slate-700'
                }`}
              >
                <div className="font-mono text-xs font-medium text-cyan-300">{t.name}</div>
                <div className="mt-0.5 text-[11px] text-slate-400">{t.description}</div>
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={toolBusy}
            onClick={handleRunMcpTool}
            className="flex w-full items-center justify-center gap-1.5 rounded border border-cyan-500/60 bg-cyan-500/15 py-2 text-xs font-medium text-cyan-300 hover:bg-cyan-500/25 disabled:opacity-40"
          >
            <Play className="h-3.5 w-3.5" />
            {toolBusy ? 'Executing MCP tool...' : `Invoke ${selectedTool}`}
          </button>

          {toolImageUrl && (
            <div className="overflow-hidden rounded border border-slate-800 bg-black">
              <img
                src={toolImageUrl}
                alt="MCP scan-converted DP-50 ultrasound frame"
                className="w-full object-contain"
              />
            </div>
          )}

          {toolOutput && (
            <pre className="max-h-72 overflow-auto rounded border border-slate-800 bg-[#07090E] p-3 font-mono text-[11px] leading-relaxed text-slate-300">
              {toolOutput}
            </pre>
          )}
        </div>
      </aside>
    </div>
  );
};
