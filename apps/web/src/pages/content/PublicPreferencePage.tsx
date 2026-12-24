import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { CentreView, PreferenceFrame, UnsubscribeView } from '@/components/preferences/PreferenceView';
import { openPreferencePage, sendPreference } from '@/lib/preference-pages-api';
import { pagesOf, type PageKind, type PublicPage } from '@/lib/preference-pages';

/** /u/<link> and /preferences/<link>: opened from a message, without signing in. Opening changes nothing. */
export function PublicPreferencePage({ kind }: { kind: PageKind }) {
  const { token = '' } = useParams<{ token: string }>();
  const [page, setPage] = useState<PublicPage | null>(null);
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);

  useEffect(() => {
    let live = true;
    setPage(null); setError('');
    void openPreferencePage(kind, token).then((r) => { if (!live) return; if (r.ok) { setPage(r); document.title = pagesOf(r)[kind].heading; } else setError(r.error); });
    return () => { live = false; };
  }, [kind, token, round]);

  // The link is personal: search engines and the websites we link to must not get it.
  useEffect(() => {
    const tags = [['robots', 'noindex, nofollow'], ['referrer', 'no-referrer']].map(([name, content]) => { const m = document.createElement('meta'); m.name = name; m.content = content; document.head.append(m); return m; });
    return () => tags.forEach((m) => m.remove());
  }, []);

  if (error) return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6"><div role="alert" className="max-w-md text-center"><h1 className="text-xl font-bold text-slate-900">This page did not open</h1><p className="mt-2 text-slate-600">{error}</p>
      <button type="button" onClick={() => setRound((n) => n + 1)} className="mt-4 min-h-11 rounded-lg border border-slate-300 bg-white px-4 font-medium">Try again</button></div></div>
  );
  if (!page) return <div className="flex min-h-screen items-center justify-center bg-slate-50" role="status" aria-label="Loading"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div>;
  const View = kind === 'centre' ? CentreView : UnsubscribeView;
  return <div className="h-screen overflow-y-auto"><PreferenceFrame page={page}><View key={token} page={page} send={(action, more) => sendPreference(action, kind, token, more)} centreHref={kind === 'unsubscribe' ? `/preferences/${token}` : undefined} /></PreferenceFrame></div>;
}
