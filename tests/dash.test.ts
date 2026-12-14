import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOST, safePath, startDash } from '../scripts/dash.ts';

let dir: string;
let server: Server;
let port: number;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bench-dash-'));
  await mkdir(join(dir, 'dist'));
  await mkdir(join(dir, '.data', 'runs'), { recursive: true });
  await writeFile(join(dir, 'dist', 'index.html'), '<!doctype html>app');
  await writeFile(join(dir, '.data', 'runs', 'index.json'), '{"runs":[]}');
  await writeFile(join(dir, '.data', 'runs', '.ledger.json'), '{}');
  await writeFile(join(dir, '.data', 'runs', 'a.parquet'), '0123456789');
  await writeFile(join(dir, 'secret.txt'), 'outside');
  server = await startDash({ data: join(dir, '.data'), dist: join(dir, 'dist'), port: 0 });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise((ok) => server.close(ok));
  await rm(dir, { recursive: true, force: true });
});

/** A raw request, so a path like /runs/../x reaches the server as written. */
function get(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  return new Promise((ok, no) => {
    const req = request({ host: HOST, port, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => ok({ status: res.statusCode!, body, headers: res.headers }));
    });
    req.on('error', no);
    req.end();
  });
}

describe('local mode', () => {
  it('listens on 127.0.0.1 only', () => {
    expect((server.address() as AddressInfo).address).toBe('127.0.0.1');
  });

  it('serves the app, the data and the local marker', async () => {
    expect((await get('/')).body).toBe('<!doctype html>app');
    expect((await get('/runs/index.json')).body).toBe('{"runs":[]}');
    expect(JSON.parse((await get('/local.json')).body)).toEqual({ mode: 'local', data_dir: '.data' });
  });

  it('answers byte ranges, as DuckDB reads Parquet', async () => {
    const r = await get('/runs/a.parquet', { range: 'bytes=2-5' });
    expect(r.status).toBe(206);
    expect(r.body).toBe('2345');
    expect(r.headers['content-range']).toBe('bytes 2-5/10');
    expect((await get('/runs/a.parquet', { range: 'bytes=-3' })).body).toBe('789');
  });

  it('refuses paths that leave its folders, and dot files', async () => {
    expect((await get('/runs/../../secret.txt')).status).toBe(403);
    expect((await get('/runs/%2e%2e/%2e%2e/secret.txt')).status).toBe(403);
    expect((await get('/..%2fsecret.txt')).status).toBe(403);
    expect((await get('/runs/.ledger.json')).status).toBe(403);
    expect((await get('/runs/missing.json')).status).toBe(404);
    expect(safePath('/srv/x', '/a/%00b')).toBeNull();
  });
});
