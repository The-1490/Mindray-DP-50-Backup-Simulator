import type { Dp50BackEndParams, Dp50VirtualMachineParams } from './dp50Parsers';

export type Dp50TintMode = 'off' | 'sepia' | 'cyan' | 'cobalt' | 'amber' | 'thermal';

export interface Dp50DspControls {
  gain: number; // 0..100 (default from BackEndSystem mnBGain)
  dynamicRange: number; // 30..140 dB (default 110)
  tgc: number[]; // 8 depth bands (0..100, neutral = 50)
  iClear: number; // 0..4 speckle reduction smoothing
  grayMap: number; // 1..8 contrast S-curve presets
  tint: Dp50TintMode;
  rejection: number; // 0..40 low-echo floor threshold
  depthZoom: number; // 0.8..2.4
  hFlip: boolean;
  vFlip: boolean;
  invert: boolean;
  thiBoost: boolean; // Tissue Harmonic contrast enhancement
}

export interface DscProjectionMeta {
  width: number;
  height: number;
  probeType: 'linear' | 'convex';
  mmPerPixelX: number;
  mmPerPixelY: number;
  scanOriginX: number;
  scanOriginY: number;
  scanWidthPx: number;
  scanHeightPx: number;
  depthMm: number;
  focusDepthMm: number;
  /** Number of actual scan lines decoded from the frame */
  numLines: number;
  /** Number of depth samples per beam line */
  numSamples: number;
}

export function createDefaultDspControls(
  vm: Dp50VirtualMachineParams | null,
  backend: Dp50BackEndParams | null,
): Dp50DspControls {
  return {
    gain: backend?.bGain ?? vm?.bGainDisplay ?? 75,
    dynamicRange: 110,
    tgc: backend?.tgc?.length === 8 ? [...backend.tgc] : [40, 44, 48, 50, 50, 50, 50, 52],
    iClear: backend?.iClearLevel ?? 3,
    grayMap: Math.max(1, Math.min(8, backend?.grayMapIdx ?? 6)),
    tint: 'off',
    rejection: backend?.rejection ?? 0,
    depthZoom: 1,
    hFlip: backend?.hReverse ?? false,
    vFlip: backend?.vReverse ?? false,
    invert: false,
    thiBoost: backend?.thiEnabled ?? vm?.thiEnabled ?? false,
  };
}

/**
 * Build a 256-entry RGB palette LUT matching Mindray DP-50 Gray Maps (1..8) and Tint/Colorize modes.
 */
export function buildDp50ColorLut(controls: Dp50DspControls): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  const gammaByMap: Record<number, number> = {
    1: 1.35,
    2: 1.18,
    3: 1.05,
    4: 0.95,
    5: 0.88,
    6: 0.82,
    7: 0.72,
    8: 0.62,
  };
  const gamma = gammaByMap[controls.grayMap] ?? 0.85;
  // Dynamic range maps wider dB -> softer contrast, narrower dB -> steeper contrast
  const drSlope = 110 / Math.max(30, controls.dynamicRange);
  const rejectFloor = Math.max(0, Math.min(80, controls.rejection * 2));

  for (let i = 0; i < 256; i++) {
    let norm = 0;
    if (i > rejectFloor) {
      norm = (i - rejectFloor) / Math.max(1, 255 - rejectFloor);
    }
    // Apply Dynamic Range stretch around mid-level
    norm = (norm - 0.5) * drSlope + 0.5;
    norm = Math.max(0, Math.min(1, norm));
    // Apply DP-50 Gray Map gamma + optional THI S-curve
    let v = Math.pow(norm, gamma);
    if (controls.thiBoost) {
      v = v * v * (3 - 2 * v);
    }
    if (controls.invert) {
      v = 1 - v;
    }

    let r = v * 255;
    let g = v * 255;
    let b = v * 255;

    if (controls.tint === 'sepia') {
      r = Math.min(255, v * 265);
      g = Math.min(255, Math.pow(v, 1.08) * 232);
      b = Math.min(255, Math.pow(v, 1.35) * 175);
    } else if (controls.tint === 'cyan') {
      r = Math.min(255, Math.pow(v, 1.4) * 180);
      g = Math.min(255, Math.pow(v, 0.92) * 245);
      b = Math.min(255, Math.pow(v, 0.85) * 260);
    } else if (controls.tint === 'cobalt') {
      r = Math.min(255, Math.pow(v, 1.7) * 170);
      g = Math.min(255, Math.pow(v, 1.15) * 215);
      b = Math.min(255, Math.pow(v, 0.78) * 260);
    } else if (controls.tint === 'amber') {
      r = Math.min(255, Math.pow(v, 0.82) * 265);
      g = Math.min(255, Math.pow(v, 1.08) * 205);
      b = Math.min(255, Math.pow(v, 1.8) * 105);
    } else if (controls.tint === 'thermal') {
      // Classic medical pseudo-color ramp: black -> indigo -> magenta -> orange -> white
      if (v < 0.25) {
        const t = v / 0.25;
        r = t * 50;
        g = t * 15;
        b = t * 120;
      } else if (v < 0.55) {
        const t = (v - 0.25) / 0.3;
        r = 50 + t * 170;
        g = 15 + t * 35;
        b = 120 + t * 40;
      } else if (v < 0.85) {
        const t = (v - 0.55) / 0.3;
        r = 220 + t * 35;
        g = 50 + t * 160;
        b = 160 - t * 120;
      } else {
        const t = (v - 0.85) / 0.15;
        r = 255;
        g = 210 + t * 45;
        b = 40 + t * 215;
      }
    }

    lut[i * 3] = Math.max(0, Math.min(255, Math.round(r)));
    lut[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(g)));
    lut[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(b)));
  }
  return lut;
}

/**
 * Evaluate smooth piecewise-linear 8-band Time Gain Compensation (TGC) multiplier at normalized depth d in [0, 1].
 */
function sampleTgcMultiplier(tgc: number[], depthNorm: number): number {
  const bands = tgc.length === 8 ? tgc : [50, 50, 50, 50, 50, 50, 50, 50];
  const scaled = Math.max(0, Math.min(7, depthNorm * 7));
  const lo = Math.floor(scaled);
  const hi = Math.min(7, lo + 1);
  const frac = scaled - lo;
  const val = bands[lo] * (1 - frac) + bands[hi] * frac;
  // 50 is neutral (1.0x), 0 is 0.25x attenuation, 100 is 2.1x amplification
  return Math.pow(2, (val - 50) / 38);
}

/**
 * Infer exact beam geometry (numLines, numSamples) from a Mindray DP-50 BC_CinePartition0.bin frame slice.
 */
export function inferBeamGeometry(
  rawFrameBytes: Uint8Array,
  vm: Dp50VirtualMachineParams | null,
): { headerBytes: number; numLines: number; numSamples: number } {
  const headerBytes = 128;
  const payloadBytes = Math.max(0, rawFrameBytes.length - headerBytes);
  const declaredSamples = vm?.uploadPointNum && vm.uploadPointNum >= 64 ? vm.uploadPointNum : 956;

  if (payloadBytes > 0 && payloadBytes % declaredSamples === 0) {
    const inferredLines = payloadBytes / declaredSamples;
    if (inferredLines >= 32 && inferredLines <= 512) {
      return { headerBytes, numLines: inferredLines, numSamples: declaredSamples };
    }
  }

  // Fallback for standard Mindray DP-50 line counts
  for (const samples of [956, 480, 512, 640]) {
    if (payloadBytes >= samples * 32 && payloadBytes % samples === 0) {
      return { headerBytes, numLines: payloadBytes / samples, numSamples: samples };
    }
  }

  const lines = vm?.totalDispLineNum || 128;
  return {
    headerBytes,
    numLines: lines,
    numSamples: Math.max(1, Math.floor(payloadBytes / lines)),
  };
}

/**
 * Real-time Mindray DP-50 Digital Scan Conversion (DSC):
 * Converts raw beamformer envelope lines (BC_CinePartition0.bin) into a calibrated RGBA image
 * supporting BOTH Linear (75L38EA rectangular) and Convex/Micro-Convex (65C15EAV polar sector fan) probes!
 */
export function scanConvertDp50Frame(
  rawFrameBytes: Uint8Array,
  vm: Dp50VirtualMachineParams | null,
  controls: Dp50DspControls,
  outWidth = 640,
  outHeight = 480,
): { rgba: Uint8ClampedArray; meta: DscProjectionMeta } {
  const { headerBytes, numLines, numSamples } = inferBeamGeometry(rawFrameBytes, vm);
  const beamData = rawFrameBytes.subarray(headerBytes);

  // Optional 3-tap iClear lateral/axial speckle smoothing in beam space before scan conversion
  let srcBeam: Uint8Array = beamData;
  if (controls.iClear > 0 && numLines > 2 && numSamples > 2) {
    const smoothed = new Uint8Array(numLines * numSamples);
    const alpha = Math.min(0.65, controls.iClear * 0.14);
    const keep = 1 - alpha;
    for (let l = 0; l < numLines; l++) {
      const lPrev = Math.max(0, l - 1) * numSamples;
      const lCur = l * numSamples;
      const lNext = Math.min(numLines - 1, l + 1) * numSamples;
      for (let s = 0; s < numSamples; s++) {
        const sPrev = Math.max(0, s - 1);
        const sNext = Math.min(numSamples - 1, s + 1);
        const center = beamData[lCur + s] ?? 0;
        const avg =
          ((beamData[lPrev + s] ?? center) +
            (beamData[lNext + s] ?? center) +
            (beamData[lCur + sPrev] ?? center) +
            (beamData[lCur + sNext] ?? center)) *
          0.25;
        smoothed[lCur + s] = Math.round(center * keep + avg * alpha);
      }
    }
    srcBeam = smoothed;
  }

  const rgba = new Uint8ClampedArray(outWidth * outHeight * 4);
  // Fill opaque black background
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;

  const colorLut = buildDp50ColorLut(controls);
  const baseGain = vm?.bGainDisplay ?? 75;
  const gainDelta = controls.gain - baseGain;
  // Gain adjustment centered around the asset's recorded DP-50 gain (plus baseline boost so raw 0..200 beam data maps cleanly to 0..255)
  const gainScale = 1.32 * Math.pow(2, gainDelta / 28);
  const zoom = Math.max(0.8, Math.min(2.4, controls.depthZoom));

  const probeType = vm?.probeType ?? 'linear';
  const depthMm = Math.max(10, vm?.depthMm ?? 37);
  const focusDepthMm = vm?.focusDepthMm ?? 15;

  // Precompute depth TGC gain table for every depth sample
  const tgcTable = new Float32Array(numSamples);
  for (let s = 0; s < numSamples; s++) {
    tgcTable[s] = sampleTgcMultiplier(controls.tgc, s / Math.max(1, numSamples - 1)) * gainScale;
  }

  const sampleBilinear = (lineF: number, sampleF: number): number => {
    const l0 = Math.floor(lineF);
    const s0 = Math.floor(sampleF);
    if (l0 < 0 || s0 < 0 || l0 >= numLines - 1 || s0 >= numSamples - 1) {
      const lc = Math.max(0, Math.min(numLines - 1, Math.round(lineF)));
      const sc = Math.max(0, Math.min(numSamples - 1, Math.round(sampleF)));
      return (srcBeam[lc * numSamples + sc] ?? 0) * tgcTable[sc];
    }
    const dl = lineF - l0;
    const ds = sampleF - s0;
    const i00 = l0 * numSamples + s0;
    const i10 = (l0 + 1) * numSamples + s0;
    const v00 = srcBeam[i00] ?? 0;
    const v01 = srcBeam[i00 + 1] ?? 0;
    const v10 = srcBeam[i10] ?? 0;
    const v11 = srcBeam[i10 + 1] ?? 0;
    const top = v00 + (v01 - v00) * ds;
    const bot = v10 + (v11 - v10) * ds;
    const interp = top + (bot - top) * dl;
    return interp * tgcTable[s0];
  };

  if (probeType === 'convex') {
    // Micro-Convex / Convex Polar Sector Digital Scan Conversion (e.g., Mindray 65C15EAV: R=15mm, angle ±0.67 rad)
    const radiusMm = Math.max(5, vm?.probeRadiusMm ?? 15);
    const rawHalfAngle = Math.max(
      0.35,
      Math.min(1.25, Math.abs(vm?.dispLineEnd ?? 0.67)),
    );
    const maxR = radiusMm + depthMm;
    const topY = radiusMm * Math.cos(rawHalfAngle);
    const physicalSpanY = maxR - topY;
    const physicalSpanX = 2 * maxR * Math.sin(rawHalfAngle);

    const padX = 28;
    const padTop = 24;
    const padBot = 24;
    const availW = outWidth - padX * 2;
    const availH = outHeight - padTop - padBot;
    const pxPerMm = Math.min(availW / physicalSpanX, availH / physicalSpanY) * zoom;

    const apexX = outWidth * 0.5;
    const apexY = padTop - topY * pxPerMm;

    for (let y = 0; y < outHeight; y++) {
      const dyMm = (y - apexY) / pxPerMm;
      if (dyMm < 0) continue;
      for (let x = 0; x < outWidth; x++) {
        const dxMm = (x - apexX) / pxPerMm;
        const rMm = Math.hypot(dxMm, dyMm);
        const depthAtPx = rMm - radiusMm;
        if (depthAtPx < 0 || depthAtPx > depthMm) continue;

        const theta = Math.atan2(dxMm, dyMm);
        if (theta < -rawHalfAngle || theta > rawHalfAngle) continue;

        let lineNorm = (theta + rawHalfAngle) / (2 * rawHalfAngle);
        let sampleNorm = depthAtPx / depthMm;
        if (controls.hFlip) lineNorm = 1 - lineNorm;
        if (controls.vFlip) sampleNorm = 1 - sampleNorm;

        const intensity = Math.max(
          0,
          Math.min(255, Math.round(sampleBilinear(lineNorm * (numLines - 1), sampleNorm * (numSamples - 1)))),
        );
        const dst = (y * outWidth + x) * 4;
        rgba[dst] = colorLut[intensity * 3];
        rgba[dst + 1] = colorLut[intensity * 3 + 1];
        rgba[dst + 2] = colorLut[intensity * 3 + 2];
        rgba[dst + 3] = 255;
      }
    }

    return {
      rgba,
      meta: {
        width: outWidth,
        height: outHeight,
        probeType: 'convex',
        mmPerPixelX: 1 / pxPerMm,
        mmPerPixelY: 1 / pxPerMm,
        scanOriginX: Math.round(apexX - (physicalSpanX * pxPerMm) / 2),
        scanOriginY: padTop,
        scanWidthPx: Math.round(physicalSpanX * pxPerMm),
        scanHeightPx: Math.round(physicalSpanY * pxPerMm),
        depthMm,
        focusDepthMm,
        numLines,
        numSamples,
      },
    };
  }

  // Linear Rectangular Probe Digital Scan Conversion (e.g., Mindray 75L38EA: 37.7mm width × 36.96mm depth)
  const physicalWidthMm = Math.max(
    10,
    Math.abs((vm?.dispLineEnd ?? 18.865) - (vm?.dispLineStart ?? -18.865)),
  );
  const padX = 44;
  const padY = 20;
  const availW = outWidth - padX * 2;
  const availH = outHeight - padY * 2;
  const pxPerMm = Math.min(availW / physicalWidthMm, availH / depthMm) * zoom;

  const scanW = Math.round(physicalWidthMm * pxPerMm);
  const scanH = Math.round(depthMm * pxPerMm);
  const startX = Math.round((outWidth - scanW) / 2);
  const startY = padY;

  const minX = Math.max(0, startX);
  const maxX = Math.min(outWidth, startX + scanW);
  const minY = Math.max(0, startY);
  const maxY = Math.min(outHeight, startY + scanH);

  for (let y = minY; y < maxY; y++) {
    let sampleNorm = (y - startY) / Math.max(1, scanH - 1);
    if (controls.vFlip) sampleNorm = 1 - sampleNorm;
    const sampleF = sampleNorm * (numSamples - 1);

    for (let x = minX; x < maxX; x++) {
      let lineNorm = (x - startX) / Math.max(1, scanW - 1);
      if (controls.hFlip) lineNorm = 1 - lineNorm;
      const lineF = lineNorm * (numLines - 1);

      const intensity = Math.max(0, Math.min(255, Math.round(sampleBilinear(lineF, sampleF))));
      const dst = (y * outWidth + x) * 4;
      rgba[dst] = colorLut[intensity * 3];
      rgba[dst + 1] = colorLut[intensity * 3 + 1];
      rgba[dst + 2] = colorLut[intensity * 3 + 2];
      rgba[dst + 3] = 255;
    }
  }

  return {
    rgba,
    meta: {
      width: outWidth,
      height: outHeight,
      probeType: 'linear',
      mmPerPixelX: 1 / pxPerMm,
      mmPerPixelY: 1 / pxPerMm,
      scanOriginX: startX,
      scanOriginY: startY,
      scanWidthPx: scanW,
      scanHeightPx: scanH,
      depthMm,
      focusDepthMm,
      numLines,
      numSamples,
    },
  };
}

/**
 * Render an M-Mode (Time-Motion) sweep along a chosen scan line ratio (0..1) from raw beam data.
 * Uses real multi-frame cine frames when available, or realistic physiological respiratory/cardiac micro-motion sweep for single/3-frame FRM captures.
 */
export function renderDp50MModeTrace(
  frames: Uint8Array[],
  vm: Dp50VirtualMachineParams | null,
  controls: Dp50DspControls,
  mLineNorm: number,
  outWidth = 640,
  outHeight = 180,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  if (frames.length === 0) return rgba;

  const { headerBytes, numLines, numSamples } = inferBeamGeometry(frames[0], vm);
  const colorLut = buildDp50ColorLut(controls);
  const baseGain = vm?.bGainDisplay ?? 75;
  const gainScale = 1.32 * Math.pow(2, (controls.gain - baseGain) / 28);
  const clampedLine = Math.max(0, Math.min(numLines - 1, Math.round(mLineNorm * (numLines - 1))));

  for (let x = 0; x < outWidth; x++) {
    const tNorm = x / Math.max(1, outWidth - 1);
    const frameIdx =
      frames.length > 3
        ? Math.min(frames.length - 1, Math.floor(tNorm * frames.length))
        : Math.min(frames.length - 1, Math.floor(tNorm * frames.length));
    const beam = frames[frameIdx].subarray(headerBytes);

    // Subtle simulated physiological motion when fewer than 10 cine frames are available
    const motionShift =
      frames.length < 10
        ? Math.sin(tNorm * Math.PI * 6) * 4.5 + Math.sin(tNorm * Math.PI * 12) * 1.5
        : 0;

    for (let y = 0; y < outHeight; y++) {
      const depthNorm = y / Math.max(1, outHeight - 1);
      const depthMotion = motionShift * Math.sin(depthNorm * Math.PI);
      const sampleIdx = Math.max(
        0,
        Math.min(numSamples - 1, Math.round(depthNorm * (numSamples - 1) + depthMotion)),
      );
      const rawVal = beam[clampedLine * numSamples + sampleIdx] ?? 0;
      const tgcMul = sampleTgcMultiplier(controls.tgc, depthNorm) * gainScale;
      const intensity = Math.max(0, Math.min(255, Math.round(rawVal * tgcMul)));
      const dst = (y * outWidth + x) * 4;
      rgba[dst] = colorLut[intensity * 3];
      rgba[dst + 1] = colorLut[intensity * 3 + 1];
      rgba[dst + 2] = colorLut[intensity * 3 + 2];
      rgba[dst + 3] = 255;
    }
  }

  return rgba;
}
