// Landing page for the "Connect with Google" pop-up (D-063): tells the setup page (same origin) how sign-in went,
// then closes. Carries no token — the server already stored it.
import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';

export default function ConnectorOAuthDonePage() {
  const [p] = useSearchParams();
  const ok = p.get('status') === 'ok';
  const message = (p.get('message') ?? '').slice(0, 160);
  useEffect(() => {
    if (window.opener) {
      window.opener.postMessage({ marbee_oauth: ok ? 'ok' : 'error', message }, window.location.origin);
      setTimeout(() => window.close(), 400);
    }
  }, [ok, message]);
  return (
    <div className="flex min-h-screen items-center justify-center p-6 text-center">
      <div>
        <p className="text-lg font-semibold text-slate-900">{ok ? 'Google account connected' : 'Google sign-in did not finish'}</p>
        <p className="mt-1 text-sm text-slate-500">{ok ? 'You can close this window.' : message || 'Close this window and try again.'}</p>
      </div>
    </div>
  );
}
