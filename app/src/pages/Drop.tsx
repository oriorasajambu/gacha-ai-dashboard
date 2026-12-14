import { useRef, useState, type DragEvent } from 'react';
import type { IngestResult, InputFile } from '../../../ingest/core.ts';
import type { LocalInfo } from '../data/site.ts';
import type { IngestReply, IngestRequest } from '../drop/ingest.worker.ts';

const supported = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

/** Every file under a dropped folder, with its path from the folder's parent; dot files are skipped. */
async function readHandle(handle: FileSystemHandle, prefix: string, out: InputFile[]): Promise<void> {
  if (handle.name.startsWith('.')) return;
  const path = prefix ? `${prefix}/${handle.name}` : handle.name;
  if (handle.kind === 'file') {
    out.push({ path, text: await (await (handle as FileSystemFileHandle).getFile()).text() });
    return;
  }
  for await (const child of (handle as FileSystemDirectoryHandle).values()) await readHandle(child, path, out);
}

function runIngest(request: IngestRequest): Promise<IngestReply> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('../drop/ingest.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<IngestReply>) => {
      resolve(e.data);
      worker.terminate();
    };
    worker.onerror = (e) => {
      resolve({ ok: false, error: e.message || 'the ingest worker failed to start' });
      worker.terminate();
    };
    worker.postMessage(request);
  });
}

export function DropPage({ local, onIngested }: { local: LocalInfo; onIngested: () => void }) {
  const [dir, setDir] = useState<FileSystemDirectoryHandle | null>(null);
  const [files, setFiles] = useState<InputFile[]>([]);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<IngestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  if (!supported) {
    return <p className="warning">The drop zone writes into your data folder with the File System Access API, which only Chrome and Edge have. Use one of them, or run <code>npm run ingest</code>.</p>;
  }

  const chooseDir = async () => {
    setError(null);
    try {
      const handle = await window.showDirectoryPicker!({ id: 'bench-data', mode: 'readwrite' });
      setDir(handle);
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') setError((e as Error).message);
    }
  };

  const add = (more: InputFile[]) => {
    setResult(null);
    setFiles((old) => {
      const byPath = new Map(old.map((f) => [f.path, f]));
      for (const f of more) byPath.set(f.path, f);
      return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
    });
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const out: InputFile[] = [];
    const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
    // Handles must be taken before the first await, while the drop event is still live.
    const handles = await Promise.all(items.map((i) => i.getAsFileSystemHandle?.() ?? Promise.resolve(null)));
    for (const h of handles) if (h) await readHandle(h, '', out);
    if (handles.every((h) => h === null)) {
      for (const f of e.dataTransfer.files) out.push({ path: f.name, text: await f.text() });
    }
    add(out);
  };

  const onPick = async (list: FileList | null) => {
    const out: InputFile[] = [];
    for (const f of list ?? []) {
      const path = f.webkitRelativePath || f.name;
      if (path.split('/').some((p) => p.startsWith('.'))) continue;
      out.push({ path, text: await f.text() });
    }
    add(out);
  };

  const go = async () => {
    if (!dir) return;
    setBusy(true);
    setError(null);
    const answer = await runIngest({ files, dir, replace, base: location.href });
    setBusy(false);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    setResult(answer.result);
    setFiles([]);
    onIngested();
  };

  return (
    <>
      <p>
        Drop balance-cli output with its <code>.bench.json</code> stamp, or schema v1 run files. They go through the same checks as
        in CI and are written into your local checkout of the <code>data</code> branch; anything that fails goes to Needs fixing.
      </p>
      <ol className="steps">
        <li>
          <button type="button" onClick={chooseDir}>{dir ? 'Change data folder' : 'Choose your data folder'}</button>{' '}
          {dir ? (
            <span>
              Writing into <code>{dir.name}</code>.
              {dir.name !== local.data_dir && (
                <span className="warning-inline"> This server reads <code>{local.data_dir}</code>; pick that folder so the site shows what you add.</span>
              )}
            </span>
          ) : (
            <span className="muted">Pick <code>{local.data_dir}</code>, the folder <code>npm run dash</code> serves.</span>
          )}
        </li>
        <li>
          <div
            className={`drop-zone${over ? ' over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => void onDrop(e)}
          >
            Drop files or folders here, or{' '}
            <button type="button" className="link" onClick={() => picker.current?.click()}>choose files</button>.
            <input ref={picker} type="file" multiple hidden onChange={(e) => void onPick(e.target.files)} />
          </div>
          {files.length > 0 && (
            <ul className="file-list">
              {files.map((f) => (
                <li key={f.path}><code>{f.path}</code> <span className="muted">({f.text.length.toLocaleString()} characters)</span></li>
              ))}
            </ul>
          )}
        </li>
        <li>
          <label className="check">
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace runs already stored
            <span className="muted"> (otherwise a repeated run is turned away)</span>
          </label>{' '}
          <button type="button" className="primary" disabled={!dir || files.length === 0 || busy} onClick={() => void go()}>
            {busy ? 'Checking…' : `Check and store ${files.length} file${files.length === 1 ? '' : 's'}`}
          </button>
          {files.length > 0 && <button type="button" onClick={() => setFiles([])}>Clear</button>}
        </li>
      </ol>
      {error && <p className="error">Nothing was stored: {error}</p>}
      {result && (
        <section className="result">
          <p>
            Stored {result.accepted.length} run{result.accepted.length === 1 ? '' : 's'}
            {result.replaced.length ? `, ${result.replaced.length} of them replacing stored runs` : ''}.
            {result.rejected.length ? ` ${result.rejected.length} group${result.rejected.length === 1 ? ' was' : 's were'} turned away:` : ''}
          </p>
          {result.rejected.map((r) => (
            <div key={r.group} className="fixing">
              <strong>{r.group}</strong>
              <ul>
                {r.problems.map((p, i) => (
                  <li key={i}><span className="tag">{p.check}</span> {p.message}</li>
                ))}
              </ul>
            </div>
          ))}
          <p className="muted">
            The site here shows them now. To publish them, run <code>scripts/publish-data.sh {dir?.name ?? local.data_dir} "what changed"</code> from the dashboard repository.
          </p>
        </section>
      )}
    </>
  );
}
