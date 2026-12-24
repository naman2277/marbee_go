import { useEffect, useRef, useState } from 'react';

type Props = {
  title: string;
  srcDoc: string;
  /** Seamless embed: no border or shadow */
  seamless?: boolean;
  className?: string;
  onSend?: (data: Record<string, unknown>) => void;
  onSelectField?: (name: string) => void;
};

/**
 * Shows pasted HTML. It is somebody's own code, so it runs shut off from the app: no "allow-same-origin", which means
 * no access to this page, its storage or the signed-in session. Only messages from this very frame are listened to.
 */
export function HtmlFormIframe({ title, srcDoc, seamless, className, onSend, onSelectField }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  // While somebody types code, wait for a pause: each change loads the page anew.
  const [doc, setDoc] = useState(srcDoc);
  useEffect(() => { const t = setTimeout(() => setDoc(srcDoc), 350); return () => clearTimeout(t); }, [srcDoc]);
  const handlers = useRef({ onSend, onSelectField });
  useEffect(() => { handlers.current = { onSend, onSelectField }; });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow || !event.data) return;
      const { type } = event.data;
      if (type === 'marbee-form-resize') {
        const next = Number(event.data.height);
        if (Number.isFinite(next) && next >= 40) setHeight(Math.min(Math.ceil(next), 20000));
      } else if (type === 'marbee-form-submit' && event.data.data && typeof event.data.data === 'object') handlers.current.onSend?.(event.data.data);
      else if (type === 'marbee-select-field') handlers.current.onSelectField?.(String(event.data.field));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return (
    <iframe
      ref={ref}
      title={title}
      srcDoc={doc}
      style={{ height }}
      className={className ?? `block w-full overflow-hidden bg-transparent ${seamless ? 'border-0' : 'rounded-xl border border-slate-200 bg-white shadow-sm'}`}
      sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
    />
  );
}
