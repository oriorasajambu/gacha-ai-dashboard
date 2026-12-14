import { useEffect, useRef, useState, type RefObject } from 'react';

/** The main column's width, so charts fill it and redraw when the window changes. */
export function useWidth(max = 1100): number {
  const measure = () =>
    typeof document === 'undefined' ? max : Math.min(max, Math.max(320, document.querySelector('main')?.clientWidth ?? innerWidth) - 8);
  const [width, setWidth] = useState(measure);
  useEffect(() => {
    const onResize = () => setWidth(measure());
    addEventListener('resize', onResize);
    return () => removeEventListener('resize', onResize);
  });
  return width;
}

/** The width of one element, for a chart that lives in a panel rather than the main column. */
export function useElementWidth<T extends HTMLElement>(fallback = 520): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}
