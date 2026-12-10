// Draws an email the way a mail app does: laid out at a fixed width (640 px desktop / 375 px phone) and scaled
// down to fit the space, with the frame as tall as the email, so a narrow preview panel never squashes or cuts it.
//
// Security: no allow-scripts, so nothing in the template's HTML runs. allow-same-origin only lets this page read
// the rendered height; without scripts the document cannot use that origin itself.
import { useEffect, useRef, useState } from 'react';

export function EmailFrame({ html, width = 640, title = 'Email preview', minHeight = 200 }: { html: string; width?: number; title?: string; minHeight?: number }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [boxW, setBoxW] = useState(width);
  const [contentH, setContentH] = useState(minHeight);

  useEffect(() => {
    const el = boxRef.current; if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setBoxW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const measure = () => {
    const d = frameRef.current?.contentDocument;
    if (!d?.documentElement) return;
    setContentH(Math.max(minHeight, d.documentElement.scrollHeight));
  };
  const onLoad = () => {
    measure();
    const d = frameRef.current?.contentDocument;
    d?.querySelectorAll('img').forEach((img) => img.addEventListener('load', measure, { once: true }));
  };
  // srcDoc changes re-fire onLoad; this catches fonts/layout settling after it.
  useEffect(() => { const t = window.setTimeout(measure, 150); return () => window.clearTimeout(t); }, [html]); // eslint-disable-line react-hooks/exhaustive-deps

  const scale = Math.min(1, boxW / width);
  return (
    <div ref={boxRef} className="w-full overflow-hidden" style={{ height: Math.ceil(contentH * scale) }}>
      <iframe ref={frameRef} title={title} sandbox="allow-same-origin" onLoad={onLoad} scrolling="no"
        style={{ width, height: contentH, transform: `scale(${scale})`, transformOrigin: 'top left', border: 0, display: 'block' }}
        srcDoc={`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${width}"><style>html,body{margin:0;background:#fff}body{font:15px/1.6 Arial,Helvetica,sans-serif;color:#0f172a;overflow:hidden}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`} />
    </div>
  );
}
