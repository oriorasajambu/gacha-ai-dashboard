import { useEffect, useState } from 'react';

/** The main column's width, so charts fill it and redraw when the window changes. */
export function useWidth(max = 1100): number {
  const measure = () =>
    typeof document === 'undefined' ? max : Math.min(max, Math.max(360, document.querySelector('main')?.clientWidth ?? innerWidth) - 8);
  const [width, setWidth] = useState(measure);
  useEffect(() => {
    const onResize = () => setWidth(measure());
    addEventListener('resize', onResize);
    return () => removeEventListener('resize', onResize);
  });
  return width;
}
