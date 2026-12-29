import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  buildDp50ArchiveFromEntries,
  type Dp50BackupArchive,
  type Dp50VirtualFileEntry,
} from '../lib/dp50BackupLoader';

export class Dp50ServerStore {
  private readonly rootDir: string;
  private archivePromise: Promise<Dp50BackupArchive> | null = null;

  constructor(rootDir = path.resolve(process.cwd(), 'public/dp50-sample')) {
    this.rootDir = rootDir;
  }

  private async collectEntries(dir: string, prefix = ''): Promise<Dp50VirtualFileEntry[]> {
    const dirents = await fsp.readdir(dir, { withFileTypes: true });
    const entries: Dp50VirtualFileEntry[] = [];

    for (const d of dirents) {
      if (d.name === 'manifest.json') continue;
      const abs = path.join(dir, d.name);
      const rel = prefix ? `${prefix}/${d.name}` : d.name;

      if (d.isDirectory()) {
        const sub = await this.collectEntries(abs, rel);
        entries.push(...sub);
      } else if (d.isFile()) {
        const stat = await fsp.stat(abs);
        entries.push({
          relativePath: rel,
          size: stat.size,
          readBytes: async () => new Uint8Array(await fsp.readFile(abs)),
          readText: async () => fsp.readFile(abs, 'utf-8'),
          readSlice: async (start: number, end: number) => {
            const clampedStart = Math.max(0, Math.min(stat.size, start));
            const clampedEnd = Math.max(clampedStart, Math.min(stat.size, end));
            const length = clampedEnd - clampedStart;
            if (length === 0) return new Uint8Array(0);
            const fh = await fsp.open(abs, 'r');
            try {
              const buf = Buffer.allocUnsafe(length);
              const { bytesRead } = await fh.read(buf, 0, length, clampedStart);
              return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
            } finally {
              await fh.close();
            }
          },
          getThumbnailUrl: () => `./dp50-sample/${rel}`,
        });
      }
    }
    return entries;
  }

  async getArchive(forceReload = false): Promise<Dp50BackupArchive> {
    if (!this.archivePromise || forceReload) {
      this.archivePromise = (async () => {
        if (!fs.existsSync(this.rootDir)) {
          return buildDp50ArchiveFromEntries(
            [],
            'Mindray DP-50 Sample (Empty)',
            'bundled-sample',
          );
        }
        const entries = await this.collectEntries(this.rootDir);
        return buildDp50ArchiveFromEntries(
          entries,
          'Mindray DP-50 Vet Sample Backup (Server Store)',
          'bundled-sample',
        );
      })();
    }
    return this.archivePromise;
  }
}

export const defaultDp50Store = new Dp50ServerStore();
