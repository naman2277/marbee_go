import { useCallback, useEffect, useState } from 'react';

const MIN = 70;
const MAX = 900;
export const DEFAULT_COL_WIDTH = 180;

/**
 * Column widths a user can drag, kept per table in the browser (localStorage).
 * Use with a `table-fixed` table and one <col> per column.
 */
export function useColumnWidths(storageKey: string | null) {
  const [widths, setWidths] = useState<Record<string, number>>(() => {
    if (!storageKey) return {};
    try {
      const v = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      return v && typeof v === 'object' ? (v as Record<string, number>) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    if (storageKey) localStorage.setItem(storageKey, JSON.stringify(widths));
  }, [storageKey, widths]);

  const widthOf = useCallback((col: string, fallback = DEFAULT_COL_WIDTH) => widths[col] ?? fallback, [widths]);

  const startResize = useCallback(
    (col: string, e: React.PointerEvent, fallback = DEFAULT_COL_WIDTH) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = widths[col] ?? fallback;
      const move = (ev: PointerEvent) => {
        const w = Math.min(MAX, Math.max(MIN, Math.round(startW + ev.clientX - startX)));
        setWidths((prev) => ({ ...prev, [col]: w }));
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        document.body.style.cursor = '';
      };
      document.body.style.cursor = 'col-resize';
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [widths],
  );

  const reset = useCallback((col: string) => setWidths(({ [col]: _drop, ...rest }) => rest), []);

  return { widthOf, startResize, reset };
}

/** The drag handle on a header's right edge (double-click resets the column). */
export function ResizeHandle({ onPointerDown, onDoubleClick, label }: {
  onPointerDown: (e: React.PointerEvent) => void;
  onDoubleClick?: () => void;
  label: string;
}) {
  return (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      onClick={(e) => e.stopPropagation()}
      className="absolute right-0 top-0 z-10 h-full w-2 cursor-col-resize select-none after:absolute after:right-0.5 after:top-1/4 after:h-1/2 after:w-px after:bg-slate-200 hover:after:w-0.5 hover:after:bg-brand-500"
    />
  );
}
