// Connection status tick + Certified badge (D-060). Both only display server-computed state.
import { Check, AlertTriangle, X, Minus, ShieldCheck, RefreshCw } from 'lucide-react';
import { certState, effectiveHealth, type ConnectorTypeRow, type Health } from '@/lib/connectors-api';

const HEALTH: Record<Health, { label: string; circle: string; text: string; Icon: typeof Check }> = {
  connected: { label: 'Connected', circle: 'bg-emerald-500 text-white', text: 'text-emerald-700', Icon: Check },
  attention: { label: 'Needs attention', circle: 'bg-amber-400 text-white', text: 'text-amber-700', Icon: AlertTriangle },
  failing: { label: 'Failing', circle: 'bg-rose-500 text-white', text: 'text-rose-700', Icon: X },
  not_tested: { label: 'Not tested', circle: 'bg-slate-200 text-slate-500', text: 'text-slate-500', Icon: Minus },
};

export function ConnectionStatus({ connector, size = 'sm', showLabel = true }: {
  connector: { health?: string | null; health_reason?: string | null; last_test_at?: string | null };
  size?: 'sm' | 'md';
  showLabel?: boolean;
}) {
  const h = effectiveHealth(connector);
  const m = HEALTH[h];
  const reason = h === 'attention' && connector.health === 'connected' ? 'Last successful test is over 30 days old — test again' : connector.health_reason ?? '';
  const dim = size === 'md' ? 'h-6 w-6' : 'h-4 w-4';
  const icon = size === 'md' ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5';
  return (
    <span className="inline-flex items-center gap-1.5" title={reason || m.label} role="status" aria-label={`${m.label}${reason ? `: ${reason}` : ''}`}>
      <span className={`inline-flex ${dim} items-center justify-center rounded-full ${m.circle}`}>
        <m.Icon className={icon} strokeWidth={3} aria-hidden />
      </span>
      {showLabel && <span className={`text-[11px] font-semibold ${m.text}`}>{m.label}</span>}
    </span>
  );
}

export function CertifiedBadge({ type }: { type: ConnectorTypeRow }) {
  const s = certState(type);
  if (s === 'certified') {
    const d = new Date(type.certified_at!).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800" title={`Passed the full ${type.certified_suite_version} test suite; re-checked by the CTO`}>
        <ShieldCheck className="h-3 w-3" aria-hidden /> Certified · {d}
      </span>
    );
  }
  if (s === 'recertifying') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800" title="The latest test-suite run did not pass or the suite changed; certification is being renewed">
        <RefreshCw className="h-3 w-3" aria-hidden /> Re-certifying
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-500" title="Not yet certified: manual runs only, no schedules">
      <ShieldCheck className="h-3 w-3" aria-hidden /> Not certified
    </span>
  );
}
