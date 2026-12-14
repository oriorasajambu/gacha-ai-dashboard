// Grey shapes in the layout of what is loading, so the page keeps its size and says what is coming.

export function Skeleton({ label, rows = 6, chart = true }: { label: string; rows?: number; chart?: boolean }) {
  return (
    <div className="skeleton" role="status" aria-busy="true" aria-live="polite">
      <span className="visually-hidden">{label}</span>
      {chart && <div className="sk-block sk-chart" />}
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="sk-block sk-row" style={{ width: `${92 - ((i * 13) % 30)}%` }} />
      ))}
      <p className="muted small" aria-hidden="true">{label}</p>
    </div>
  );
}
