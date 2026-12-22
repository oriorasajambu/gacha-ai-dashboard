// npm run dash -- [--data DIR] [--port N]
//
// Local mode: serves the built site (dist/) with a local checkout of the data branch (DIR, .data by
// default) on 127.0.0.1 only, never on another address, so the data and the drop zone stay on this
// machine. It also serves local.json, which turns the drop zone on; the drop zone writes into DIR
// itself, through the browser, and this server only ever reads.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { fail, isMain, parseArgs, ROOT, str } from './cli.ts';

export const HOST = '127.0.0.1';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.parquet': 'application/vnd.apache.parquet',
  '.svg': 'image/svg+xml',
};

/** The two data folders the site reads; everything else comes from the build. */
const DATA_ROOTS = ['runs', 'needs_fixing', 'engines'];

export interface DashOptions {
  data: string;
  dist?: string;
  port?: number;
}

/** Maps a URL path to a file under root, or null when it would leave root or names a dot file. */
export function safePath(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const parts = decoded.split('/').filter((p) => p !== '');
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const full = resolve(root, ...parts);
  const rel = relative(root, full);
  if (rel.startsWith('..') || rel.split(sep).includes('..')) return null;
  return full;
}

export function startDash(options: DashOptions): Promise<Server> {
  const data = resolve(options.data);
  const dist = resolve(options.dist ?? join(ROOT, 'dist'));
  const local = JSON.stringify({ mode: 'local', data_dir: basename(data) });

  const server = createServer(async (req, res) => {
    const send = (status: number, body: string) => {
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Only GET and HEAD are served.\n');
    // The raw path, not a parsed URL: parsing would quietly fold "/runs/../x" into "/x".
    const path = (req.url ?? '/').split(/[?#]/)[0]!;
    if (!path.startsWith('/')) return send(400, 'Bad request.\n');
    if (path === '/local.json') {
      res.writeHead(200, { 'content-type': TYPES['.json']!, 'cache-control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : local);
    }
    const top = safePath('/', path) === null ? '' : (decodeURIComponent(path).split('/').filter(Boolean)[0] ?? '');
    const fromData = DATA_ROOTS.includes(top);
    const root = fromData ? data : dist;
    const file = safePath(root, path === '/' ? '/index.html' : path);
    if (!file) return send(403, 'Forbidden.\n');
    let size: number;
    try {
      const s = await stat(file);
      if (!s.isFile()) return send(404, 'Not found.\n');
      size = s.size;
    } catch {
      return send(404, 'Not found.\n');
    }
    const headers: Record<string, string | number> = {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'accept-ranges': 'bytes',
      // The data changes under the server when files are dropped, so it is never cached.
      'cache-control': fromData ? 'no-store' : 'no-cache',
    };
    // DuckDB reads Parquet by byte ranges.
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      let end = range[1] && range[2] ? Number(range[2]) : size - 1;
      end = Math.min(end, size - 1);
      if (start > end || start >= size) {
        res.writeHead(416, { 'content-range': `bytes */${size}` });
        return res.end();
      }
      start = Math.max(0, start);
      res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
      if (req.method === 'HEAD') return res.end();
      return createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'content-length': size });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  });

  return new Promise((ok, no) => {
    server.once('error', no);
    server.listen(options.port ?? 4173, HOST, () => ok(server));
  });
}

async function main(): Promise<void> {
  const { options } = parseArgs(process.argv.slice(2).filter((a) => a !== '--'), []);
  const data = str(options, 'data') ?? '.data';
  const port = Number(str(options, 'port') ?? 4173);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail('--port must be a port number');
  try {
    await stat(join(ROOT, 'dist', 'index.html'));
  } catch {
    fail('dist/ has no build yet: run npm run build first (npm run dash does).');
  }
  try {
    await stat(data);
  } catch {
    fail(`${data} does not exist: check the data branch out there first (see README).`);
  }
  const server = await startDash({ data, port });
  const addr = server.address();
  const actual = typeof addr === 'object' && addr ? addr.port : port;
  process.stdout.write(`Serving ${resolve(data)} at http://${HOST}:${actual}/ (local only). Ctrl-C stops it.\n`);
}

if (isMain(import.meta.url)) await main();
