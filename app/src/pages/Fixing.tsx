import type { NeedsFixingIndex } from '../../../ingest/core.ts';
import { DATA_DIR, fixingItems } from '../model/fixing.ts';

export function FixingPage({ fixing }: { fixing: NeedsFixingIndex | null }) {
  const items = fixingItems(fixing);
  if (items.length === 0) return <p>Nothing needs fixing: every dropped file was accepted.</p>;
  return (
    <>
      <p>
        {items.length} group{items.length === 1 ? ' was' : 's were'} turned away at ingest. Nothing in them was stored. Fix the files under
        {' '}<code>{DATA_DIR}/needs_fixing/</code> in a checkout of the <code>data</code> branch, then run the command from the
        dashboard repository. A group that is accepted whole is removed from this list.
      </p>
      {items.map((item) => (
        <section key={item.dir} className="fixing">
          <h2>{item.group}</h2>
          <p className="muted">
            Turned away {new Date(item.rejected_at).toLocaleString()} · {item.files.length} file{item.files.length === 1 ? '' : 's'}: {item.files.join(', ')}
          </p>
          <ul>
            {item.problems.map((p, i) => (
              <li key={i}>
                <span className="tag">{p.check}</span>
                {p.run_id && <code>{p.run_id}</code>} {p.path && <code>{p.path}</code>} {p.message}
              </li>
            ))}
          </ul>
          <div className="command">
            <pre>{item.command}</pre>
            <button type="button" onClick={() => void navigator.clipboard.writeText(item.command)}>Copy</button>
          </div>
          {item.replace && <p className="note">This group repeats runs already stored, so the command replaces them on purpose.</p>}
        </section>
      ))}
    </>
  );
}
