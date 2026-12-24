import { useEffect, useRef, useState, type ReactNode } from 'react';

type Props = {
  title: string;
  srcDoc: string;
  /** Seamless embed: no border or shadow */
  seamless?: boolean;
  className?: string;
  onSend?: (data: Record<string, unknown>) => void;
  onSelectField?: (name: string) => void;
  /** Drawn by this page above the send button of the pasted form, in a gap which that form keeps free. Its code can neither read nor skip it. */
  slot?: ReactNode;
};

/**
 * Shows pasted HTML. It is somebody's own code, so it runs shut off from the app: no "allow-same-origin", which means
 * no access to this page, its storage or the signed-in session. Only messages from this very frame are listened to.
 */
export function HtmlFormIframe({ title, srcDoc, seamless, className, onSend, onSelectField, slot }: Props) {
  const ref = useRef<HTMLIFrameElement>(null), slotBox = useRef<HTMLDivElement>(null);
  // Unknown until the form says where the gap is; until then the slot stands below the form.
  const [place, setPlace] = useState<{ top: number; left: number; width: number } | null>(null);
  const [height, setHeight] = useState(120);
  // While somebody types code, wait for a pause: each change loads the page anew.
  const [doc, setDoc] = useState(srcDoc);
  useEffect(() => { const t = setTimeout(() => setDoc(srcDoc), 350); return () => clearTimeout(t); }, [srcDoc]);
  const handlers = useRef({ onSend, onSelectField });
  useEffect(() => { handlers.current = { onSend, onSelectField }; });

  const tellHeight = useRef(() => ref.current?.contentWindow?.postMessage({ type: 'marbee-slot-height', height: slotBox.current?.offsetHeight ?? 0 }, '*'));
  useEffect(() => {
    if (!slotBox.current) return;
    const watch = new ResizeObserver(() => tellHeight.current()); watch.observe(slotBox.current);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow || !event.data) return;
      const { type } = event.data;
      if (type === 'marbee-form-resize') {
        const next = Number(event.data.height);
        if (Number.isFinite(next) && next >= 40) setHeight(Math.min(Math.ceil(next), 20000));
      } else if (type === 'marbee-slot-ready') tellHeight.current();
      else if (type === 'marbee-slot') {
        const [top, left, width] = [event.data.top, event.data.left, event.data.width].map(Number), wide = ref.current.clientWidth;
        if ([top, left, width].every(Number.isFinite) && top >= 0 && top <= 20000 && left >= 0 && width >= 120 && left + width <= wide + 1) setPlace((p) => (p && p.top === top && p.left === left && p.width === width ? p : { top, left, width }));
        else setPlace(null);
      } else if (type === 'marbee-form-submit' && event.data.data && typeof event.data.data === 'object') handlers.current.onSend?.(event.data.data);
      else if (type === 'marbee-select-field') handlers.current.onSelectField?.(String(event.data.field));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return (
    <div className="relative">
    <iframe
      ref={ref}
      title={title}
      srcDoc={doc}
      style={{ height }}
      className={className ?? `block w-full overflow-hidden bg-transparent ${seamless ? 'border-0' : 'rounded-xl border border-slate-200 bg-white shadow-sm'}`}
      sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
    />
      <div ref={slotBox} className={place ? 'absolute' : 'px-4'} style={place ? { top: place.top + (ref.current?.clientTop ?? 0), left: place.left + (ref.current?.clientLeft ?? 0), width: place.width } : undefined}
        onKeyDown={(e) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) { e.preventDefault(); ref.current?.contentWindow?.postMessage({ type: 'marbee-slot-enter' }, '*'); } }}>{slot}</div>
    </div>
  );
}
