import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

type Detector = { detect: (v: HTMLVideoElement) => Promise<Array<{ rawValue: string }>> };
type DetectorClass = { new (o: { formats: string[] }): Detector; getSupportedFormats: () => Promise<string[]> };

/** The phone's own scanner where it has one (also reads bar codes), else jsQR (QR codes only). */
async function reader(): Promise<(v: HTMLVideoElement) => Promise<string | null>> {
  const Native = (window as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
  const formats = (await Native?.getSupportedFormats().catch(() => [])) ?? [];
  if (Native && formats.includes('qr_code')) {
    const d = new Native({ formats: formats.filter((f) => ['qr_code', 'code_128', 'code_39', 'data_matrix'].includes(f)) });
    return async (v) => (await d.detect(v))[0]?.rawValue ?? null;
  }
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return async (v) => {
    const k = Math.min(1, 640 / v.videoWidth); canvas.width = v.videoWidth * k; canvas.height = v.videoHeight * k;
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    return jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data || null;
  };
}

export function QrScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null); const [problem, setProblem] = useState(''); const found = useRef(onCode);
  useEffect(() => { found.current = onCode; }, [onCode]);
  useEffect(() => {
    let stopped = false; let stream: MediaStream | null = null; let timer = 0;
    void (async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setProblem('The camera works only on a secure address (https). Type the code instead.'); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } });
        const read = await reader(); const v = video.current;
        if (stopped || !v) { stream.getTracks().forEach((t) => t.stop()); return; }
        v.srcObject = stream; await v.play();
        const look = async () => {
          if (stopped) return;
          const code = v.videoWidth ? await read(v).catch(() => null) : null;
          if (stopped) return;
          if (code) { navigator.vibrate?.(80); found.current(code.trim()); return; }
          timer = window.setTimeout(() => void look(), 150);
        };
        void look();
      } catch (e) {
        if (stopped) return;
        const n = (e as { name?: string }).name;
        setProblem(n === 'NotAllowedError' ? 'The camera is blocked. Allow it in the browser, or type the code.' : n === 'NotFoundError' ? 'No camera found. Type the code instead.' : 'The camera could not start. Type the code instead.');
      }
    })();
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return (
    <div role="dialog" aria-modal="true" aria-label="Scan the voucher" className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <div className="flex items-center justify-between px-4 py-3"><p className="font-semibold">Point the camera at the code</p><button type="button" autoFocus aria-label="Close the camera" onClick={onClose} className="flex h-12 w-12 items-center justify-center rounded-xl hover:bg-white/10"><X className="h-7 w-7" /></button></div>
      {problem ? <p role="alert" className="m-auto max-w-xs px-6 text-center text-lg">{problem}</p> : (
        <div className="relative min-h-0 flex-1"><video ref={video} muted playsInline className="h-full w-full object-cover" /><span aria-hidden className="absolute left-1/2 top-1/2 h-60 w-60 -translate-x-1/2 -translate-y-1/2 rounded-3xl border-4 border-white shadow-[0_0_0_100vmax_rgba(0,0,0,0.45)]" /></div>)}
    </div>
  );
}
