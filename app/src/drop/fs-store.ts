// The DataStore on a folder the user picked in the browser: the same local checkout of the data branch
// that `npm run dash` serves. Ingest runs unchanged on it, so a dropped file is checked exactly as a
// CI file is, and lands in the same files.

import type { Table } from '../../../ingest/columns.ts';
import type { DataStore } from '../../../ingest/core.ts';

export class FsStore implements DataStore {
  private readonly root: FileSystemDirectoryHandle;
  private readonly parquet: (table: Table) => Promise<Uint8Array>;
  private readonly rows: (bytes: Uint8Array) => Promise<Record<string, unknown>[]>;

  constructor(
    root: FileSystemDirectoryHandle,
    parquet: (table: Table) => Promise<Uint8Array>,
    rows: (bytes: Uint8Array) => Promise<Record<string, unknown>[]>,
  ) {
    this.root = root;
    this.parquet = parquet;
    this.rows = rows;
  }

  /** Splits a store path, refusing anything that could leave the picked folder. */
  private parts(path: string): string[] {
    const parts = path.split('/').filter((p) => p !== '');
    if (parts.length === 0 || parts.some((p) => p === '.' || p === '..' || p.includes('\\'))) {
      throw new Error(`${path} is outside the data folder`);
    }
    return parts;
  }

  private async dir(parts: string[], create: boolean): Promise<FileSystemDirectoryHandle | undefined> {
    let dir = this.root;
    for (const name of parts) {
      try {
        dir = await dir.getDirectoryHandle(name, { create });
      } catch (e) {
        if (!create && (e as DOMException).name === 'NotFoundError') return undefined;
        throw e;
      }
    }
    return dir;
  }

  async readText(path: string): Promise<string | undefined> {
    const parts = this.parts(path);
    const dir = await this.dir(parts.slice(0, -1), false);
    if (!dir) return undefined;
    try {
      return await (await (await dir.getFileHandle(parts.at(-1)!)).getFile()).text();
    } catch (e) {
      if ((e as DOMException).name === 'NotFoundError') return undefined;
      throw e;
    }
  }

  async readRows(path: string): Promise<Record<string, unknown>[]> {
    const parts = this.parts(path);
    const dir = await this.dir(parts.slice(0, -1), false);
    if (!dir) throw new Error(`${path} is not in the data folder`);
    const file = await (await dir.getFileHandle(parts.at(-1)!)).getFile();
    return this.rows(new Uint8Array(await file.arrayBuffer()));
  }

  private async write(path: string, data: string | Uint8Array): Promise<void> {
    const parts = this.parts(path);
    const dir = (await this.dir(parts.slice(0, -1), true))!;
    const writable = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
    await writable.write(data as FileSystemWriteChunkType);
    await writable.close();
  }

  writeText(path: string, text: string): Promise<void> {
    return this.write(path, text);
  }

  async writeTable(path: string, table: Table): Promise<void> {
    await this.write(path, await this.parquet(table));
  }

  async remove(path: string): Promise<void> {
    const parts = this.parts(path);
    const dir = await this.dir(parts.slice(0, -1), false);
    try {
      await dir?.removeEntry(parts.at(-1)!);
    } catch (e) {
      if ((e as DOMException).name !== 'NotFoundError') throw e;
    }
  }

  async list(path: string): Promise<string[]> {
    const parts = this.parts(path);
    const start = await this.dir(parts, false);
    if (!start) return [];
    const out: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'file') out.push(`${prefix}/${name}`);
        else await walk(handle as FileSystemDirectoryHandle, `${prefix}/${name}`);
      }
    };
    await walk(start, parts.join('/'));
    return out.sort();
  }
}
