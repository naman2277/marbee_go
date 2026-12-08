import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, MoreHorizontal, X } from 'lucide-react';
import { renderTokens, valueText } from '@/lib/push-personalization';

/*
 * How a Web Push will really look (D-037): the notification as Chrome shows it on Windows 11, macOS and Android,
 * with the message filled in for a real person from the rows reaching the Send step (same token grammar and
 * fallbacks as the send: renderTokens is the file the server uses). Without rows, columns show as ‹column›.
 * Layouts follow each OS's notification centre; exact line breaks and cropping are decided by the device.
 */

export type PushPreviewContent = {
  title: string;
  body?: string;
  url?: string;
  icon?: string;
  image?: string;
  badge?: string;
  actions?: Array<{ title?: string; url?: string }>;
  require_interaction?: boolean;
};

type Device = 'windows' | 'mac' | 'android';
const DEVICES: Array<{ id: Device; label: string }> = [
  { id: 'windows', label: 'Windows' },
  { id: 'mac', label: 'macOS' },
  { id: 'android', label: 'Android' },
];

const http = (v?: string) => (v && /^https?:\/\/\S/i.test(v) ? v : '');
const NAME_KEYS = ['first_name', 'name', 'full_name', 'email', 'customer_id', 'external_id', 'id'];

function personLabel(row: Record<string, unknown>, i: number): string {
  for (const k of NAME_KEYS) {
    const v = row[k];
    if (v != null && String(v).trim()) return String(v).slice(0, 40);
  }
  return `Person ${i + 1}`;
}

function ChromeLogo({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block shrink-0 rounded-full ${className}`}
      style={{ background: 'radial-gradient(circle, #1a73e8 0 28%, #fff 29% 36%, transparent 37%), conic-gradient(from -30deg, #ea4335 0 120deg, #fbbc04 120deg 240deg, #34a853 240deg 360deg)' }}
    />
  );
}

export function PushDevicePreview({
  content,
  tz,
  rows = [],
  compact = false,
}: {
  content: PushPreviewContent;
  tz: string;
  /** Rows reaching the Send step (people the push goes to). */
  rows?: Record<string, unknown>[];
  compact?: boolean;
}) {
  const [device, setDevice] = useState<Device>('windows');
  const [idx, setIdx] = useState(0);
  const people = rows.slice(0, 50);
  const i = people.length ? Math.min(idx, people.length - 1) : 0;
  const row = people[i];

  const r = useMemo(() => {
    const now = new Date();
    const vars: Record<string, string> = {};
    if (row) for (const [k, v] of Object.entries(row)) vars[k] = valueText(v);
    // Without a person, a column with no fallback shows as ‹column› (with one, its fallback, as when sent).
    const fill = (t: string, encode = false) => {
      if (!t) return '';
      const marked = row ? t : t.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.]{0,63})\s*\}\}/g, (all, n: string) => (n.toLowerCase().startsWith('system.') ? all : `‹${n}›`));
      return renderTokens(marked, vars, { now, tz, encode });
    };
    const url = fill(content.url ?? '', true);
    let host = 'your-site.com';
    try { if (http(url)) host = new URL(url).host.replace(/^www\./, ''); } catch { /* keep */ }
    return {
      title: fill(content.title).trim() || 'Notification',
      body: fill(content.body ?? ''),
      host,
      icon: http(content.icon),
      image: http(content.image),
      badge: http(content.badge),
      actions: (content.actions ?? []).filter((a) => (a.title ?? '').trim()).slice(0, 2),
    };
  }, [content, row, tz]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg bg-slate-100 p-0.5" role="tablist" aria-label="Device">
          {DEVICES.map((d) => (
            <button
              key={d.id}
              type="button"
              role="tab"
              aria-selected={device === d.id}
              onClick={() => setDevice(d.id)}
              className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${device === d.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
            >
              {d.label}
            </button>
          ))}
        </div>
        {people.length > 0 && (
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <span className="hidden sm:inline">As</span>
            <button type="button" aria-label="Previous person" disabled={i === 0} onClick={() => setIdx(i - 1)} className="rounded p-0.5 hover:bg-slate-100 disabled:opacity-30"><ChevronLeft className="h-3.5 w-3.5" /></button>
            <span className="max-w-[140px] truncate font-semibold text-slate-700" title={personLabel(row!, i)}>{personLabel(row!, i)}</span>
            <button type="button" aria-label="Next person" disabled={i >= people.length - 1} onClick={() => setIdx(i + 1)} className="rounded p-0.5 hover:bg-slate-100 disabled:opacity-30"><ChevronRight className="h-3.5 w-3.5" /></button>
            <span className="tabular-nums text-slate-400">{i + 1}/{people.length}</span>
          </div>
        )}
      </div>

      <div className={`overflow-hidden rounded-xl ${device === 'android' ? 'bg-slate-800' : device === 'mac' ? 'bg-gradient-to-br from-sky-200 via-indigo-200 to-violet-200' : 'bg-gradient-to-br from-sky-700 to-indigo-900'} ${compact ? 'p-3' : 'p-5'}`}>
        {device === 'windows' && <WindowsToast r={r} />}
        {device === 'mac' && <MacBanner r={r} />}
        {device === 'android' && <AndroidCard r={r} />}
      </div>

      <p className="text-[10px] leading-snug text-slate-400">
        {people.length
          ? 'Filled in for real people from the last run of the step before. '
          : 'Run the workflow to preview with real people; until then a column shows as ‹column›. '}
        {content.require_interaction ? 'Stays on screen until closed (Windows, macOS). ' : ''}
        The device decides exact line breaks and cropping.
      </p>
    </div>
  );
}

type R = { title: string; body: string; host: string; icon: string; image: string; badge: string; actions: Array<{ title?: string }> };

/** Windows 11 toast from Chrome: app header, hero image, icon + text, site, buttons. */
function WindowsToast({ r }: { r: R }) {
  return (
    <div className="ml-auto w-full max-w-[364px] overflow-hidden rounded-lg border border-black/10 bg-[#f3f3f3] text-[#1b1b1b] shadow-2xl" style={{ fontFamily: '"Segoe UI Variable", "Segoe UI", system-ui, sans-serif' }}>
      <div className="flex items-center gap-2 px-3 pt-2.5 text-[11px] text-[#5d5d5d]">
        <ChromeLogo className="h-3.5 w-3.5" /> Google Chrome
        <span className="ml-auto flex items-center gap-3"><MoreHorizontal className="h-3.5 w-3.5" /><X className="h-3.5 w-3.5" /></span>
      </div>
      {r.image && <img src={r.image} alt="" referrerPolicy="no-referrer" className="mt-2 aspect-[2/1] w-full object-cover" />}
      <div className="flex gap-3 px-3 pb-3 pt-2.5">
        {r.icon ? (
          <img src={r.icon} alt="" referrerPolicy="no-referrer" className="h-12 w-12 shrink-0 object-cover" />
        ) : (
          <div className="flex h-12 w-12 shrink-0 items-center justify-center bg-white"><ChromeLogo className="h-8 w-8" /></div>
        )}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 break-words text-[14px] font-semibold leading-snug">{r.title}</p>
          {r.body && <p className="line-clamp-4 whitespace-pre-line break-words text-[13px] leading-snug text-[#3b3b3b]">{r.body}</p>}
          <p className="mt-0.5 truncate text-[12px] text-[#6b6b6b]">{r.host}</p>
        </div>
      </div>
      {r.actions.length > 0 && (
        <div className="flex gap-2 px-3 pb-3">
          {r.actions.map((a, k) => (
            <span key={k} className="flex-1 truncate rounded bg-[#e5e5e5] px-2 py-1.5 text-center text-[12px]">{a.title}</span>
          ))}
        </div>
      )}
    </div>
  );
}

/** macOS banner from Chrome: app icon, title, site, two lines of body, the icon as a thumbnail; no large image. */
function MacBanner({ r }: { r: R }) {
  return (
    <div className="ml-auto w-full max-w-[344px] rounded-2xl border border-white/50 bg-white/75 p-3 text-[#1d1d1f] shadow-xl backdrop-blur" style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif' }}>
      <div className="flex gap-2.5">
        <ChromeLogo className="mt-0.5 h-8 w-8" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <p className="min-w-0 flex-1 truncate text-[13px] font-semibold">{r.title}</p>
            <span className="shrink-0 text-[11px] text-[#86868b]">now</span>
          </div>
          <p className="truncate text-[12px] text-[#1d1d1f]">{r.host}</p>
          {r.body && <p className="line-clamp-2 break-words text-[12px] leading-snug text-[#3a3a3c]">{r.body}</p>}
        </div>
        {r.icon && <img src={r.icon} alt="" referrerPolicy="no-referrer" className="h-10 w-10 shrink-0 self-center rounded-md object-cover" />}
      </div>
      {r.actions.length > 0 && (
        <p className="mt-2 border-t border-black/5 pt-1.5 text-center text-[11px] font-medium text-[#3a3a3c]">Options ▾ <span className="text-[#86868b]">({r.actions.map((a) => a.title).join(', ')})</span></p>
      )}
    </div>
  );
}

/** Android (expanded) from Chrome: badge + Chrome · site · now, title, body, icon on the right, big picture, buttons. */
function AndroidCard({ r }: { r: R }) {
  return (
    <div className="mx-auto w-full max-w-[360px] rounded-3xl bg-[#f4f1f8] p-4 text-[#1c1b1f] shadow-lg" style={{ fontFamily: 'Roboto, "Google Sans", system-ui, sans-serif' }}>
      <div className="flex items-center gap-1.5 text-[11px] text-[#49454f]">
        {r.badge ? (
          <img src={r.badge} alt="" referrerPolicy="no-referrer" className="h-3.5 w-3.5 object-contain grayscale" />
        ) : (
          <ChromeLogo className="h-3.5 w-3.5" />
        )}
        <span>Chrome</span><span>•</span><span className="truncate">{r.host}</span><span>•</span><span>now</span>
      </div>
      <div className="mt-1.5 flex gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium">{r.title}</p>
          {r.body && <p className="line-clamp-6 whitespace-pre-line break-words text-[13px] leading-snug text-[#49454f]">{r.body}</p>}
        </div>
        {r.icon && <img src={r.icon} alt="" referrerPolicy="no-referrer" className="h-10 w-10 shrink-0 rounded-full object-cover" />}
      </div>
      {r.image && <img src={r.image} alt="" referrerPolicy="no-referrer" className="mt-3 aspect-[2/1] w-full rounded-2xl object-cover" />}
      {r.actions.length > 0 && (
        <div className="mt-2 flex gap-5 text-[13px] font-medium text-[#6750a4]">
          {r.actions.map((a, k) => <span key={k} className="truncate">{a.title}</span>)}
        </div>
      )}
    </div>
  );
}
