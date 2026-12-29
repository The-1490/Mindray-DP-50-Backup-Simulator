/**
 * Minimal pure-TypeScript BMP and Kodak Cineon binary builders + PNG encoder (uncompressed zlib store)
 * Used for:
 *  1. Encoding decoded Cineon/Raw raster frames to valid PNGs for MCP image blocks & Gemini Vision
 *  2. Generating real binary .CIN (Kodak Cineon) and multi-frame .CIN / .FRM (Mindray embedded BMP) test fixtures
 */

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(buf: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crcVal = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crcVal, false);
  return chunk;
}

/** Encode an RGBA buffer (width * height * 4) into a valid standard PNG byte array. */
export function encodeRgbaToPng(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // IHDR
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Raw scanlines (filter byte 0 + RGBA bytes per row)
  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
  }

  // Zlib wrapper using uncompressed DEFLATE stored blocks (max 65535 bytes/block)
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
  const zlibBuf = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  zlibBuf[0] = 0x78;
  zlibBuf[1] = 0x01;
  let zPos = 2;
  let rPos = 0;
  for (let b = 0; b < blockCount; b++) {
    const remaining = raw.length - rPos;
    const len = Math.min(maxBlock, remaining);
    const isFinal = b === blockCount - 1 ? 1 : 0;
    zlibBuf[zPos++] = isFinal;
    zlibBuf[zPos++] = len & 0xff;
    zlibBuf[zPos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    zlibBuf[zPos++] = nlen & 0xff;
    zlibBuf[zPos++] = (nlen >>> 8) & 0xff;
    zlibBuf.set(raw.subarray(rPos, rPos + len), zPos);
    zPos += len;
    rPos += len;
  }
  const adler = adler32(raw);
  const zView = new DataView(zlibBuf.buffer);
  zView.setUint32(zPos, adler, false);

  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', zlibBuf);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length);
  let pos = 0;
  out.set(sig, pos); pos += sig.length;
  out.set(ihdrChunk, pos); pos += ihdrChunk.length;
  out.set(idatChunk, pos); pos += idatChunk.length;
  out.set(iendChunk, pos);
  return out;
}

/** Synthesize a realistic B-mode ultrasound sector phantom frame as RGBA */
function renderUltrasoundPhantomRgba(width: number, height: number, phase: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.08;
  const maxR = height * 0.86;
  const minR = height * 0.12;
  const halfAngle = 0.62;

  // Deterministic pseudo-random speckle
  let seed = 1337 + Math.round(phase * 100);
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  // Animated phantom lesion center (simulating respiratory/probe motion in cine loop)
  const lesionX = cx + Math.sin(phase) * width * 0.06;
  const lesionY = height * 0.48 + Math.cos(phase) * height * 0.025;
  const lesionR = width * 0.095;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);
      const angle = Math.atan2(dx, dy);

      let lum = 6;
      if (dy > 0 && r >= minR && r <= maxR && Math.abs(angle) <= halfAngle) {
        const depthNorm = (r - minR) / (maxR - minR);
        // Base tissue echogenicity + attenuation + speckle
        const speckle = 0.55 + nextRand() * 0.9;
        const tissueBands = 0.8 + 0.25 * Math.sin(r * 0.22 + Math.cos(angle * 7) * 1.2);
        let val = (128 - depthNorm * 45) * tissueBands * speckle;

        // Hypoechoic cyst / target structure with bright posterior acoustic enhancement
        const ld = Math.hypot(x - lesionX, y - lesionY);
        if (ld < lesionR) {
          val = 14 + nextRand() * 14;
        } else if (ld < lesionR + 3.5) {
          val += 65; // bright capsule rim
        } else if (y > lesionY && Math.abs(x - lesionX) < lesionR * 0.85) {
          val += 28 * (1 - depthNorm * 0.4); // posterior enhancement
        }

        // Depth scale tick marks along right sector edge
        if (Math.abs(angle - halfAngle) < 0.025 && Math.round(r) % 24 < 2) {
          val = 235;
        }

        lum = Math.max(0, Math.min(255, Math.round(val)));
      }

      rgba[idx] = lum;
      rgba[idx + 1] = lum;
      rgba[idx + 2] = Math.min(255, Math.round(lum * 1.03));
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

/** Build a valid Kodak Cineon 10-bit RGB .CIN binary file */
export function buildSampleKodakCineonFile(width = 192, height = 144): Uint8Array {
  const headerSize = 768;
  const pixelBytes = width * height * 4;
  const totalSize = headerSize + pixelBytes;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  view.setUint32(0, 0x802a5fd7, false); // Big-endian Cineon magic
  view.setUint32(4, headerSize, false);
  view.setUint32(20, totalSize, false);

  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) out[off + i] = str.charCodeAt(i);
  };
  writeStr(24, 'V4.5');
  writeStr(32, 'DEMO_PHANTOM_SMP.CIN');
  writeStr(132, '2026:12:19');
  writeStr(144, '10:37:16');

  out[192] = 0; // orientation
  out[193] = 3; // 3 channels RGB
  out[202] = 10; // 10 bits/sample
  view.setUint32(204, width, false);
  view.setUint32(208, height, false);

  const rgba = renderUltrasoundPhantomRgba(width, height, 0.3);
  let ptr = headerSize;
  for (let p = 0; p < width * height; p++) {
    const r10 = Math.round((rgba[p * 4] / 255) * 1023);
    const g10 = Math.round((rgba[p * 4 + 1] / 255) * 1023);
    const b10 = Math.round((rgba[p * 4 + 2] / 255) * 1023);
    const word = ((r10 & 0x3ff) << 22) | ((g10 & 0x3ff) << 12) | ((b10 & 0x3ff) << 2);
    view.setUint32(ptr, word >>> 0, false);
    ptr += 4;
  }

  return out;
}

/** Build a binary Mindray-style .CIN cine loop container with embedded PNG frames */
export function buildSampleBinaryCineContainer(frameCount = 6, width = 192, height = 144): Uint8Array {
  const headerStr = `MINDRAY_CINE_DEMO\0PRESET=SMP\0PROBE=L12-4\0FRAMES=${frameCount}\0`;
  const headerBuf = new Uint8Array(128);
  for (let i = 0; i < headerStr.length && i < 128; i++) {
    headerBuf[i] = headerStr.charCodeAt(i);
  }

  const frames: Uint8Array[] = [];
  let totalLen = headerBuf.length;
  for (let f = 0; f < frameCount; f++) {
    const phase = (f / frameCount) * Math.PI * 2;
    const rgba = renderUltrasoundPhantomRgba(width, height, phase);
    const png = encodeRgbaToPng(rgba, width, height);
    frames.push(png);
    totalLen += 16 + png.length;
  }

  const out = new Uint8Array(totalLen);
  out.set(headerBuf, 0);
  let ptr = headerBuf.length;
  const view = new DataView(out.buffer);
  for (let f = 0; f < frames.length; f++) {
    view.setUint32(ptr, 0x46524d30 + f, false); // FRM0..
    view.setUint32(ptr + 4, frames[f].length, true);
    view.setUint32(ptr + 8, width, true);
    view.setUint32(ptr + 12, height, true);
    ptr += 16;
    out.set(frames[f], ptr);
    ptr += frames[f].length;
  }
  return out;
}
