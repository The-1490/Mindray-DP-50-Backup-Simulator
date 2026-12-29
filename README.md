# Mindray DP-50 Backup Simulator & Ultrasound Workstation

A browser-native **Mindray DP-50 Vet** backup archive reader, real-time ultrasound Digital Scan Conversion (DSC) console simulator, and Model Context Protocol (MCP) server. Designed to run both as a static **GitHub Pages** web application (zero backend required) and as a full-stack Express + MCP + Gemini workstation.

## Capabilities

- **Zero-Dependency SQLite 3 PID Parser**: Decodes Mindray `BASICINFO.PID` (`PatientBasicInfo`, `PatientStudyInfo`, `PatientSeriesInfo`) and per-patient `PRIVATE.PID` (`ExamFiles`, `HistMeasTable`) directly in the browser or Node.js.
- **Real-Time Digital Scan Conversion (DSC)**: Reconstructs raw 8-bit beamformer data (`BC_CinePartition0.bin` indexed by `VirtualMachine.bin`) for both **Linear (`75L38EA`)** and **Micro-Convex (`65C15EAV`)** probes.
- **Mindray DP-50 Hardware Console Controls**: 8-Band TGC sliders (`T1`–`T8`), Gain, Dynamic Range (`30–140 dB`), iClear speckle reduction (`0–4`), Gray Map (`1–8`), Tint/Colorize LUTs, Rejection, THI, H/V Flip, Zoom, and one-click restore to `BackEndSystem.txt` presets.
- **B-Mode & B+M Mode Sweep**: Drag the M-line cursor across the live B-mode scan to inspect the real-time Time-Motion trace.
- **Calibrated Clinical Calipers**: Distance (`mm` / `cm`) and Ellipse Area (`cm²`) calibrated from `VirtualMachine.txt` geometry and `DcmRegionPara.txt` (`PhyDeltaX` / `PhyDeltaY`).
- **Local Backup Folder & Large Cine Loop Support**: Open any local Mindray DP-50 backup folder via **Open DP-50 Backup** or drag-and-drop. Uses lazy `File.slice()` frame streaming so 60 MB+ multi-hundred-frame cine loops scrub smoothly.
- **Mindray DP-50 MCP Server**: Exposes `list_dp50_patients`, `inspect_dp50_exam`, `get_dp50_dsp_parameters`, `render_dp50_ultrasound_frame` (returns PNG image blocks), and `audit_dp50_backup` over Streamable HTTP (`/mcp`) and `stdio` (`npm run mcp:stdio`).

## Scripts

```bash
npm install
npm run dev        # Start Express + Vite dev server on port 3000
npm run build      # Build static GitHub Pages bundle into dist/
npm test           # Run full DP-50 parser, DSC engine, and MCP integration test suite
npm run mcp:stdio  # Launch Mindray DP-50 MCP server over stdio
```
