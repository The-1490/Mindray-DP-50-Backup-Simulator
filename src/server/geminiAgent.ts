import { GoogleGenAI } from '@google/genai';
import { executeMcpTool, MCP_TOOL_CATALOG } from '../mcp/mcpServer.ts';
import type { WorkspaceFileStore } from './fileStore.ts';

export interface McpToolTraceItem {
  id: string;
  toolName: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  durationMs: number;
  hasImage: boolean;
  resultPreview: string;
  structured: unknown;
}

export interface GeminiChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface GeminiMcpChatResult {
  answer: string;
  model: string;
  toolTrace: McpToolTraceItem[];
  extractedImages: Array<{
    filename: string;
    frameIndex: number;
    mimeType: string;
    dataUrl: string;
  }>;
}

const DEFAULT_MODEL = 'gemini-helium';

const SYSTEM_INSTRUCTION = `You are a precision technical and medical-imaging analyst connected to the Project CIN/FRM Viewer MCP server.
You MUST use the provided MCP tools to read, inspect, compare, and analyze .CIN and .FRM files in the user's workspace. Never guess or fabricate file contents, timestamps, byte sequences, or image findings—always call the appropriate MCP tools first.

Domain facts you should accurately report when observed via tools:
- Mindray ultrasound consoles often export 26-byte .FRM (type code "1", Single Frame) and .CIN (type code "2", Multi-Frame Cine Loop) manifest/pointer stub files formatted as "<type>\\r\\n<YYYYMMDDHHMMSS><SEQ4><EXAM3>\\r\\n" (for example, SMP = Small Parts / Smart Planes, ABD = Abdomen). If a file is a 26-byte pointer stub without an attached companion image, state this clearly and accurately—do not invent pixel findings.
- When a file is a Kodak Cineon (.CIN), an embedded-frame binary container, a raw binary raster, or has a linked companion image, you can call extract_frame_preview to inspect pixel frames directly.

Respond in the same language the user writes in (Vietnamese or English). Be concise, structured, and cite exact filenames, timestamps, sequence numbers, hex offsets, and CRC-32 values returned by the MCP tools.`;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Set your API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function buildGeminiTools() {
  return MCP_TOOL_CATALOG.map((tool) => ({
    type: 'function' as const,
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}

export async function runGeminiMcpChat(
  store: WorkspaceFileStore,
  prompt: string,
  history: GeminiChatMessage[] = [],
  focusedFilename?: string,
): Promise<GeminiMcpChatResult> {
  const ai = getGeminiClient();
  const tools = buildGeminiTools();
  const toolTrace: McpToolTraceItem[] = [];
  const extractedImages: GeminiMcpChatResult['extractedImages'] = [];

  const contextualPrompt = focusedFilename
    ? `[Active file selected in viewer: ${focusedFilename}]\n${prompt}`
    : prompt;

  const historyContext =
    history.length > 0
      ? `Previous conversation summary:\n${history
          .slice(-6)
          .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text.slice(0, 600)}`)
          .join('\n')}\n\nCurrent request:\n${contextualPrompt}`
      : contextualPrompt;

  // Stateless multi-step tool loop (store: false so no server TTL dependency)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const conversationSteps: any[] = [
    {
      type: 'user_input',
      content: [{ type: 'text', text: historyContext }],
    },
  ];

  let finalAnswer = '';
  const maxRounds = 6;

  for (let round = 0; round < maxRounds; round++) {
    const interaction = await ai.interactions.create({
      model: DEFAULT_MODEL,
      input: conversationSteps,
      system_instruction: SYSTEM_INSTRUCTION,
      tools,
      store: false,
    });

    const steps = interaction.steps ?? [];
    conversationSteps.push(...steps);

    const functionCalls = steps.filter(
      (step): step is Extract<typeof step, { type: 'function_call' }> =>
        step.type === 'function_call',
    );

    if (functionCalls.length === 0) {
      finalAnswer = interaction.output_text?.trim() || '';
      break;
    }

    const pendingVisionBlocks: Array<{ type: 'image'; mime_type: string; data: string } | { type: 'text'; text: string }> = [];

    for (const call of functionCalls) {
      const started = performance.now();
      const argsObj =
        call.arguments && typeof call.arguments === 'object'
          ? (call.arguments as Record<string, unknown>)
          : {};
      const result = executeMcpTool(store, call.name, argsObj);
      const durationMs = Math.round((performance.now() - started) * 10) / 10;

      toolTrace.push({
        id: call.id,
        toolName: call.name,
        arguments: argsObj,
        ok: !result.isError,
        durationMs,
        hasImage: Boolean(result.image),
        resultPreview: result.text.slice(0, 800),
        structured: result.structured,
      });

      conversationSteps.push({
        type: 'function_result',
        call_id: call.id,
        name: call.name,
        result: result.text,
      });

      if (result.image) {
        const fname = String(argsObj.filename ?? 'frame');
        const fidx = typeof argsObj.frameIndex === 'number' ? argsObj.frameIndex : 0;
        extractedImages.push({
          filename: fname,
          frameIndex: fidx,
          mimeType: result.image.mimeType,
          dataUrl: `data:${result.image.mimeType};base64,${result.image.base64}`,
        });
        pendingVisionBlocks.push(
          {
            type: 'text',
            text: `Decoded visual frame #${fidx} from ${fname} returned by MCP extract_frame_preview:`,
          },
          {
            type: 'image',
            mime_type: result.image.mimeType,
            data: result.image.base64,
          },
        );
      }
    }

    if (pendingVisionBlocks.length > 0) {
      conversationSteps.push({
        type: 'user_input',
        content: pendingVisionBlocks,
      });
    }

    // If last round still returned function calls without text, request a final summary
    if (round === maxRounds - 1) {
      const wrapUp = await ai.interactions.create({
        model: DEFAULT_MODEL,
        input: conversationSteps,
        system_instruction: SYSTEM_INSTRUCTION,
        store: false,
      });
      finalAnswer = wrapUp.output_text?.trim() || 'Completed MCP inspection.';
    }
  }

  return {
    answer: finalAnswer || 'MCP inspection completed with no additional commentary.',
    model: DEFAULT_MODEL,
    toolTrace,
    extractedImages,
  };
}
