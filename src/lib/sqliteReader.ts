/**
 * Pure-TypeScript zero-dependency read-only SQLite 3 B-tree reader.
 * Works identically in browsers (GitHub Pages static mode) and Node.js without WASM.
 * Designed specifically to read Mindray DP-50 BASICINFO.PID and PRIVATE.PID SQLite 3 databases.
 */

export type SqliteValue = null | number | string | Uint8Array;
export type SqliteRow = Record<string, SqliteValue>;

export interface SqliteTableInfo {
  name: string;
  rootPage: number;
  sql: string;
  columns: string[];
}

const SQLITE_MAGIC = 'SQLite format 3\0';
const textDecoder = new TextDecoder('utf-8');

function readVarint(bytes: Uint8Array, offset: number): { value: number; bytesRead: number } {
  let result = 0n;
  for (let i = 0; i < 8; i++) {
    const b = bytes[offset + i];
    result = (result << 7n) | BigInt(b & 0x7f);
    if ((b & 0x80) === 0) {
      return { value: Number(result), bytesRead: i + 1 };
    }
  }
  const b8 = bytes[offset + 8];
  result = (result << 8n) | BigInt(b8);
  return { value: Number(result), bytesRead: 9 };
}

function readSignedIntBE(bytes: Uint8Array, offset: number, length: number): number {
  if (length === 0) return 0;
  let val = BigInt(bytes[offset] & 0x80 ? bytes[offset] - 256 : bytes[offset]);
  for (let i = 1; i < length; i++) {
    val = (val << 8n) | BigInt(bytes[offset + i]);
  }
  return Number(val);
}

function parseCreateTableColumns(sql: string): string[] {
  const openIdx = sql.indexOf('(');
  const closeIdx = sql.lastIndexOf(')');
  if (openIdx < 0 || closeIdx <= openIdx) return [];
  const inner = sql.slice(openIdx + 1, closeIdx);

  const parts: string[] = [];
  let depth = 0;
  let current = '';
  let inQuote: string | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inQuote) {
      current += ch;
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inQuote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());

  const cols: string[] = [];
  for (const part of parts) {
    if (/^(PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT)\b/i.test(part)) continue;
    const match = /^(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))/.exec(part);
    if (match) {
      cols.push(match[1] ?? match[2] ?? match[3] ?? match[4]);
    }
  }
  return cols;
}

export class PureSqliteDatabase {
  private bytes: Uint8Array;
  private view: DataView;
  private pageSize: number;
  private usableSize: number;
  private tables = new Map<string, SqliteTableInfo>();

  constructor(bytes: Uint8Array) {
    if (bytes.length < 100) {
      throw new Error('File is too small to be a SQLite 3 database.');
    }
    const magic = textDecoder.decode(bytes.subarray(0, 16));
    if (magic !== SQLITE_MAGIC) {
      throw new Error('Invalid SQLite 3 header magic (not a Mindray .PID SQLite file).');
    }

    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const rawPageSize = this.view.getUint16(16, false);
    this.pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
    const reservedSpace = bytes[20];
    this.usableSize = this.pageSize - reservedSpace;

    this.loadSchema();
  }

  private getPageOffset(pageNumber: number): number {
    return (pageNumber - 1) * this.pageSize;
  }

  private assembleCellPayload(
    pageOffset: number,
    payloadStart: number,
    totalPayloadSize: number,
  ): Uint8Array {
    const u = this.usableSize;
    const x = u - 35;
    if (totalPayloadSize <= x) {
      return this.bytes.subarray(payloadStart, payloadStart + totalPayloadSize);
    }

    const m = Math.floor(((u - 12) * 32) / 255) - 23;
    const k = m + ((totalPayloadSize - m) % (u - 4));
    const localSize = k <= x ? k : m;

    const out = new Uint8Array(totalPayloadSize);
    out.set(this.bytes.subarray(payloadStart, payloadStart + localSize), 0);

    let copied = localSize;
    let overflowPage = this.view.getUint32(payloadStart + localSize, false);
    let guard = 0;
    while (overflowPage !== 0 && copied < totalPayloadSize && guard < 1024) {
      guard++;
      const ovOff = this.getPageOffset(overflowPage);
      if (ovOff + this.pageSize > this.bytes.length) break;
      const nextOverflow = this.view.getUint32(ovOff, false);
      const chunkLen = Math.min(u - 4, totalPayloadSize - copied);
      out.set(this.bytes.subarray(ovOff + 4, ovOff + 4 + chunkLen), copied);
      copied += chunkLen;
      overflowPage = nextOverflow;
    }

    return out;
  }

  private decodeRecord(payload: Uint8Array): SqliteValue[] {
    const { value: headerSize, bytesRead: hsLen } = readVarint(payload, 0);
    const serialTypes: number[] = [];
    let hdrPos = hsLen;
    while (hdrPos < headerSize && hdrPos < payload.length) {
      const { value: st, bytesRead } = readVarint(payload, hdrPos);
      serialTypes.push(st);
      hdrPos += bytesRead;
    }

    const values: SqliteValue[] = [];
    let valPos = headerSize;
    const payloadView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

    for (const st of serialTypes) {
      if (st === 0) {
        values.push(null);
      } else if (st === 1) {
        values.push(readSignedIntBE(payload, valPos, 1));
        valPos += 1;
      } else if (st === 2) {
        values.push(readSignedIntBE(payload, valPos, 2));
        valPos += 2;
      } else if (st === 3) {
        values.push(readSignedIntBE(payload, valPos, 3));
        valPos += 3;
      } else if (st === 4) {
        values.push(readSignedIntBE(payload, valPos, 4));
        valPos += 4;
      } else if (st === 5) {
        values.push(readSignedIntBE(payload, valPos, 6));
        valPos += 6;
      } else if (st === 6) {
        values.push(readSignedIntBE(payload, valPos, 8));
        valPos += 8;
      } else if (st === 7) {
        values.push(payloadView.getFloat64(valPos, false));
        valPos += 8;
      } else if (st === 8) {
        values.push(0);
      } else if (st === 9) {
        values.push(1);
      } else if (st >= 12 && st % 2 === 0) {
        const len = (st - 12) / 2;
        values.push(payload.slice(valPos, valPos + len));
        valPos += len;
      } else if (st >= 13 && st % 2 === 1) {
        const len = (st - 13) / 2;
        values.push(textDecoder.decode(payload.subarray(valPos, valPos + len)));
        valPos += len;
      } else {
        values.push(null);
      }
    }

    return values;
  }

  private walkTableBTree(
    pageNumber: number,
    outRecords: Array<{ rowid: number; values: SqliteValue[] }>,
    visited = new Set<number>(),
  ): void {
    if (pageNumber <= 0 || visited.has(pageNumber)) return;
    visited.add(pageNumber);

    const pageStart = this.getPageOffset(pageNumber);
    if (pageStart + 12 > this.bytes.length) return;
    const headerStart = pageNumber === 1 ? pageStart + 100 : pageStart;
    const pageType = this.bytes[headerStart];
    const cellCount = this.view.getUint16(headerStart + 3, false);

    if (pageType === 0x05) {
      // Interior table B-tree page
      const rightMostChild = this.view.getUint32(headerStart + 8, false);
      const cellPtrStart = headerStart + 12;
      for (let i = 0; i < cellCount; i++) {
        const cellOffset = pageStart + this.view.getUint16(cellPtrStart + i * 2, false);
        const leftChild = this.view.getUint32(cellOffset, false);
        this.walkTableBTree(leftChild, outRecords, visited);
      }
      this.walkTableBTree(rightMostChild, outRecords, visited);
    } else if (pageType === 0x0d) {
      // Leaf table B-tree page
      const cellPtrStart = headerStart + 8;
      for (let i = 0; i < cellCount; i++) {
        const cellOffset = pageStart + this.view.getUint16(cellPtrStart + i * 2, false);
        const pSize = readVarint(this.bytes, cellOffset);
        const rowId = readVarint(this.bytes, cellOffset + pSize.bytesRead);
        const payloadStart = cellOffset + pSize.bytesRead + rowId.bytesRead;
        const payload = this.assembleCellPayload(pageStart, payloadStart, pSize.value);
        outRecords.push({
          rowid: rowId.value,
          values: this.decodeRecord(payload),
        });
      }
    }
  }

  private loadSchema(): void {
    const masterRows: Array<{ rowid: number; values: SqliteValue[] }> = [];
    this.walkTableBTree(1, masterRows);
    for (const rec of masterRows) {
      const [type, name, _tblName, rootPage, sql] = rec.values;
      if (type === 'table' && typeof name === 'string' && typeof rootPage === 'number' && typeof sql === 'string') {
        this.tables.set(name, {
          name,
          rootPage,
          sql,
          columns: parseCreateTableColumns(sql),
        });
      }
    }
  }

  public getTableNames(): string[] {
    return Array.from(this.tables.keys());
  }

  public readTable(tableName: string): SqliteRow[] {
    const info = this.tables.get(tableName);
    if (!info) return [];
    const records: Array<{ rowid: number; values: SqliteValue[] }> = [];
    this.walkTableBTree(info.rootPage, records);

    const pkColIndex = info.columns.findIndex((col) => {
      const escaped = col.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b\\s+INTEGER\\s+PRIMARY\\s+KEY`, 'i').test(info.sql);
    });

    return records.map(({ rowid, values }) => {
      const row: SqliteRow = {};
      for (let i = 0; i < info.columns.length; i++) {
        const col = info.columns[i];
        let val: SqliteValue = i < values.length ? values[i] : null;
        if (i === pkColIndex && val === null) {
          val = rowid;
        }
        row[col] = val;
      }
      return row;
    });
  }
}

export function isSqliteBuffer(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  return textDecoder.decode(bytes.subarray(0, 16)) === SQLITE_MAGIC;
}
