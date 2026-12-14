import { useEffect, useRef } from 'react';

/** Mounts an Observable Plot figure; `make` builds it and is called again when `deps` change. */
export function PlotFigure({ make, deps, label }: { make: () => Element; deps: unknown[]; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const figure = make();
    el.replaceChildren(figure);
    return () => figure.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return <div className="plot" role="img" aria-label={label} ref={ref} />;
}
