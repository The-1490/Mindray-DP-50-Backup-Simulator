# Project CIN/FRM Viewer

A medical and technical `.CIN` / `.FRM` file viewer paired with a Model Context Protocol (MCP) server and Gemini analyst.

## Supported Formats

- **Mindray Ultrasound Index Manifests (`.FRM` / `.CIN`)**: Decodes 26-byte system-relevant study pointers (`1` = Single Frame `FRM`, `2` = Multi-Frame Cine Loop `CIN`), extracts capture timestamps (`YYYYMMDDHHMMSS`), acquisition sequence numbers, clinical exam presets (`SMP`, `ABD`, `OB`, `CAR`, etc.), verifies extension/asset ID integrity, and detects missing sequence slots across a study. Supports linking companion `.PNG` / `.JPG` / `.BMP` images by filename stem.
- **Kodak Cineon (`.CIN`)**: Parses big-endian and little-endian Cineon headers (`0x802A5FD7` / `0xD75F2A80`) and decodes 10-bit packed RGB or 8-bit rasters to canvas and PNG.
- **Binary Embedded-Frame Containers (`.CIN` / `.FRM`)**: Scans binary containers for embedded JPEG, PNG, and BMP frames, enabling multi-frame cine playback and frame extraction.
- **Proprietary Raw Binary Containers**: Provides entropy analysis, ASCII string extraction, hex/ASCII inspection, and manual raw raster calibration (`gray8`, `gray16le`, `rgb24`, `rgba32`).

## MCP Server

Implements the official `@modelcontextprotocol/sdk` over both **Streamable HTTP** (`POST /mcp`) and **stdio** (`npm run mcp:stdio`).

### Tools

- `list_cin_frm_files` — List workspace `.CIN`/`.FRM` files with optional extension and exam preset filters.
- `inspect_cin_frm_file` — Return parsed header fields, manifest data, embedded frames, CRC-32, entropy, and integrity checks.
- `read_file_hex` — Return bounded hex and ASCII byte dumps at any byte offset.
- `extract_frame_preview` — Extract a decoded frame as an MCP image block (PNG/JPEG/BMP) for visual inspection by Gemini.
- `analyze_study_timeline` — Group captures by exam preset, compute inter-capture intervals, and detect missing sequence indices.
- `compare_cin_frm_files` — Compare two files structurally and byte-for-byte.

### Resources & Prompts

- `cin-frm://workspace/manifest` and `cin-frm://file/{filename}`
- `audit_ultrasound_study` and `diagnose_file_format`

## Running Locally

```bash
npm install
npm run dev
```

Set `GEMINI_API_KEY` in your environment (see `.env.example`) to enable the in-app Gemini Analyst.

### Connect Gemini CLI / Cursor (stdio MCP)

```json
{
  "mcpServers": {
    "cin-frm-viewer": {
      "command": "npx",
      "args": ["tsx", "src/mcp/stdio.ts"],
      "env": {
        "CIN_FRM_DIR": "./samples"
      }
    }
  }
}
```

## GitHub Pages (Static Web Deployment)

This repository includes `.github/workflows/deploy-pages.yml` and a full in-browser parser + MCP JSON-RPC engine so the viewer runs directly on **GitHub Pages** without a Node server:

1. Push the repository to GitHub (`main` branch).
2. Open **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. Once deployed, open the GitHub Pages URL to:
   - Inspect the 10 bundled Mindray `.FRM`/`.CIN` sample files immediately.
   - Drag and drop local `.CIN`, `.FRM`, or companion `.PNG`/`.JPG`/`.BMP` files anywhere on the window.
   - Generate and play binary Kodak Cineon & 6-frame Ultrasound `.CIN` loops with crosshair pixel probing and PNG/JSON export.
   - Test Study Timeline, Side-by-Side Diff, and all 6 MCP tools via the in-browser JSON-RPC console.

## Testing

```bash
npm test
npm run lint
npm run build
```
