// RTM console → source editor → "Allowed IPs / ranges" (sql/135). An extra check on top of the API key, never instead
// of it. Empty = not restricted. Shows the IPs this source actually called from (24 h) with "Add this IP", warns
// before a save that would lock those out, and asks for confirmation for very wide ranges.
import { useState } from 'react';
import { Plus, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react';
import { cidrWidth, isIpAllowed, maskIp, normalizeCidr, normalizeIp } from '@rtm-engine/ip.ts';
import type { SourceNetwork } from '@/lib/rtm-console';
import { cn } from '@/lib/utils';
import { fmtTime } from '@/lib/rtm-console';
import { Notice, inputCls } from './RtmUi';

export type RuleDraft = { cidr: string; label: string };

/** Client-side mirror of the server checks, so problems show while typing (the server still decides). */
export function ruleProblems(rules: RuleDraft[], recent: SourceNetwork['recent_ips']) {
  const invalid = rules.filter((r) => cidrWidth(r.cidr) === 'invalid' || cidrWidth(r.cidr) === 'everything');
  const wide = rules.filter((r) => cidrWidth(r.cidr) === 'wide').map((r) => normalizeCidr(r.cidr)!);
  const cidrs = rules.map((r) => normalizeCidr(r.cidr)).filter((x): x is string => Boolean(x));
  const blocked = cidrs.length ? recent.filter((x) => normalizeIp(x.ip) && !isIpAllowed(x.ip, cidrs)) : [];
  return { invalid, wide, blocked, tooMany: rules.length > 50 };
}

export function IpAllowlist({ rules, onChange, network, readOnly }: {
  rules: RuleDraft[]; onChange: (r: RuleDraft[]) => void; network: SourceNetwork | null; readOnly: boolean;
}) {
  const [entry, setEntry] = useState('');
  const recent = network?.recent_ips ?? [];
  const p = ruleProblems(rules, recent);
  const cidrs = rules.map((r) => normalizeCidr(r.cidr)).filter((x): x is string => Boolean(x));
  const add = (text: string, label = '') => {
    const items = text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    const next = [...rules];
    for (const it of items) if (!next.some((r) => normalizeCidr(r.cidr) === normalizeCidr(it))) next.push({ cidr: it, label });
    onChange(next);
  };
  const rejected = (network?.rejected ?? []).reduce((a, r) => a + r.count, 0);

  return (
    <div className="space-y-3">
      {rules.length === 0 ? (
        <div className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <ShieldOff className="mt-0.5 h-4 w-4 shrink-0" />
          <div><p className="font-semibold">Not restricted</p><p>Any IP address with a valid API key can send events. Add your servers’ IP addresses to allow only them.</p></div>
        </div>
      ) : (
        <div className="flex gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <div><p className="font-semibold">Restricted to {rules.length} address{rules.length === 1 ? '' : 'es / ranges'}</p>
            <p>Calls from anywhere else get <code>403 IP_NOT_ALLOWED</code>, even with a valid key. Changes apply within a minute.</p></div>
        </div>
      )}

      {rules.length > 0 && (
        <ul className="space-y-1.5">
          {rules.map((r, i) => {
            const w = cidrWidth(r.cidr);
            const norm = normalizeCidr(r.cidr);
            return (
              <li key={i} className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <input className={cn(inputCls, 'h-8 py-1 font-mono text-xs', (w === 'invalid' || w === 'everything') && 'border-red-300')} value={r.cidr} disabled={readOnly}
                    aria-label="IP address or range" onChange={(e) => onChange(rules.map((x, j) => (j === i ? { ...x, cidr: e.target.value } : x)))} />
                  {w === 'invalid' && <p className="mt-0.5 text-[11px] text-red-600">Not a valid IP address or range (e.g. 203.0.113.10 or 203.0.113.0/24)</p>}
                  {w === 'everything' && <p className="mt-0.5 text-[11px] text-red-600">This allows every IP — leave the list empty instead.</p>}
                  {w === 'wide' && <p className="mt-0.5 text-[11px] text-amber-700">Very wide range ({norm}) — you will be asked to confirm.</p>}
                  {w === 'ok' && norm && norm !== r.cidr.trim() && !(norm === `${r.cidr.trim()}/32` || norm === `${r.cidr.trim()}/128`) && <p className="mt-0.5 text-[11px] text-slate-500">Saved as {norm}</p>}
                </div>
                <input className={cn(inputCls, 'h-8 w-40 flex-none py-1 text-xs')} value={r.label} placeholder="Label (optional)" disabled={readOnly} maxLength={80}
                  aria-label="Label" onChange={(e) => onChange(rules.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                {!readOnly && <button type="button" aria-label={`Remove ${r.cidr}`} onClick={() => onChange(rules.filter((_, j) => j !== i))}
                  className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>}
              </li>
            );
          })}
        </ul>
      )}

      {!readOnly && (
        <div className="flex gap-2">
          <input className={`${inputCls} h-8 py-1 font-mono text-xs`} value={entry} placeholder="203.0.113.10, 198.51.100.0/24 or 2001:db8::/48"
            aria-label="Add IP addresses or ranges" onChange={(e) => setEntry(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && entry.trim()) { e.preventDefault(); add(entry); setEntry(''); } }} />
          <button type="button" disabled={!entry.trim()} onClick={() => { add(entry); setEntry(''); }}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"><Plus className="h-3.5 w-3.5" />Add</button>
        </div>
      )}
      {p.tooMany && <Notice tone="error">At most 50 addresses or ranges per source.</Notice>}
      {p.blocked.length > 0 && (
        <Notice tone="warn"><p className="font-semibold">This would block {p.blocked.length} address{p.blocked.length === 1 ? '' : 'es'} this source used in the last 24 hours</p>
          <p className="text-xs">{p.blocked.map((b) => maskIp(b.ip)).join(', ')} — their events would be refused. Add them, or confirm when saving if that is intended.</p></Notice>
      )}

      <div className="rounded-xl border border-slate-200">
        <p className="border-b border-slate-100 px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">Called from (last 24 hours)</p>
        {recent.length === 0 ? <p className="px-3 py-3 text-xs text-slate-500">No API calls from this source in the last 24 hours.</p> : (
          <table className="w-full text-xs">
            <tbody className="divide-y divide-slate-100">
              {recent.map((x) => {
                const ok = normalizeIp(x.ip) ? isIpAllowed(x.ip, cidrs) : x.allowed; // masked for non-admins → trust the server
                return (
                  <tr key={x.ip}>
                    <td className="px-3 py-1.5 font-mono text-slate-800">{x.ip}</td>
                    <td className="px-2 py-1.5 text-slate-600">{x.events.toLocaleString('en-IN')} event{x.events === 1 ? '' : 's'}</td>
                    <td className="px-2 py-1.5 text-slate-500">{fmtTime(x.last_seen)}</td>
                    <td className="px-2 py-1.5">{cidrs.length === 0 ? <span className="text-slate-400">—</span> : ok
                      ? <span className="text-emerald-700">allowed</span> : <span className="font-semibold text-red-700">would be blocked</span>}</td>
                    <td className="px-3 py-1.5 text-right">{!readOnly && network?.can_manage && !(cidrs.length && ok) &&
                      <button type="button" onClick={() => add(x.ip)} className="font-semibold text-brand-700 hover:underline">Add this IP</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {rejected > 0 && <p className="border-t border-slate-100 px-3 py-2 text-xs text-red-700">{rejected.toLocaleString('en-IN')} call{rejected === 1 ? '' : 's'} refused in the last 24 hours (IP not allowed).</p>}
      </div>
      {readOnly && <p className="text-[11px] text-slate-500">Only workspace admins (permission “Manage API keys”) can change this list.</p>}
    </div>
  );
}
