import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A side panel on a modal <dialog>: the browser moves focus into it, keeps Tab inside, and closes it on
 * Escape, and the page behind stays where it was instead of scrolling to a panel below the table.
 */
export function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    const back = document.activeElement as HTMLElement | null;
    return () => {
      if (d.open) d.close();
      back?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="drawer"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the dialog itself.
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="drawer-body">{children}</div>
    </dialog>
  );
}
