// RTM console → Channel Configuration: which channels can send, workspace RTM settings, and the audit trail.
// Web Push credentials are managed in Channels → Web Push (server-only key, D-023); this screen only reports.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { BellRing, CheckCircle2, Clock, MessageCircle, MessageSquare, Mail, Smartphone, XCircle } from 'lucide-react';
import { fmtNum, fmtTime, type Channel } from '@/lib/rtm-console';
import { Loading, Notice, Section, Toggle, errMsg, type ScreenProps } from './RtmUi';

const CARDS: { channel: Channel; label: string; icon: typeof Mail; note: string }[] = [
  { channel: 'web_push', label: 'Web Push', icon: BellRing, note: 'Live. Sends through Marbee’s Web Push outbox (Firebase), with exclusions and the daily cap.' },
  { channel: 'email', label: 'Email', icon: Mail, note: 'Planned — will send through Marbee Mail (SES) once its send worker ships.' },
  { channel: 'sms', label: 'SMS', icon: MessageSquare, note: 'Planned — needs an SMS provider account and DLT registration (India).' },
  { channel: 'whatsapp', label: 'WhatsApp', icon: MessageCircle, note: 'Planned — needs a WhatsApp Business account and approved templates.' },
  { channel: 'rcs', label: 'RCS', icon: Smartphone, note: 'Planned.' },
  { channel: 'app_push', label: 'App Push', icon: Smartphone, note: 'Planned.' },
];

export function RtmChannels({ api, qk, can }: ScreenProps) {
  const qc = useQueryClient();
  const st = useQuery({ queryKey: [...qk, 'channels'], queryFn: () => api.channelStatus() });
  const audit = useQuery({ queryKey: [...qk, 'audit'], queryFn: () => api.audit(100) });
  const self = useMutation({ mutationFn: (v: boolean) => api.setSelfApproval(v), onSuccess: () => qc.invalidateQueries({ queryKey: qk }) });
  if (st.isLoading) return <Loading />;
  if (st.error) return <Notice tone="error">{errMsg(st.error)}</Notice>;
  const s = st.data!;
  const wp = s.web_push;

  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {CARDS.map((c) => {
          const live = c.channel === 'web_push';
          const ok = live && wp.provider_configured;
          return (
            <div key={c.channel} className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-2 font-semibold text-slate-900"><c.icon className="h-4 w-4 text-slate-500" />{c.label}</p>
                {live ? (ok ? <span className="flex items-center gap-1 text-xs font-semibold text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" />Ready</span>
                  : <span className="flex items-center gap-1 text-xs font-semibold text-red-700"><XCircle className="h-3.5 w-3.5" />Not set up</span>)
                  : <span className="flex items-center gap-1 text-xs font-semibold text-slate-500"><Clock className="h-3.5 w-3.5" />Not live yet</span>}
              </div>
              <p className="mt-2 text-xs text-slate-600">{c.note}</p>
              {live && (
                <div className="mt-3 space-y-1 text-xs text-slate-700">
                  <p>Active subscribed devices: <b className="tabular-nums">{fmtNum(wp.active_devices)}</b></p>
                  <p>Workspace daily cap: <b className="tabular-nums">{fmtNum(wp.daily_cap)}</b> pushes</p>
                  {!ok && <p className="text-red-700">Add your Firebase project in <Link className="underline" to="/settings/channels">Channel settings → Web Push</Link>.</p>}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Section title="Template approval" subtitle="Maker–checker: by default the member who submits a template version cannot approve it.">
        <div className="flex items-start gap-3">
          <Toggle checked={s.self_approval} disabled={!can('settings.manage') || self.isPending} onChange={(v) => self.mutate(v)} label="Allow self-approval" />
          <div>
            <p className="text-sm font-medium text-slate-900">Allow members to approve their own template versions</p>
            <p className="text-xs text-slate-500">For small teams with one person. Every approval is still recorded in the audit trail below. {can('settings.manage') ? '' : 'Only admins (Manage settings) can change this.'}</p>
          </div>
        </div>
        {self.error && <div className="mt-2"><Notice tone="error">{errMsg(self.error)}</Notice></div>}
      </Section>

      <Section title="Delivery rules applied to every message" subtitle="Enforced on the server, in this order.">
        <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
          <li>The customer must exist in Marbee (matched by customerId, external id, email or mobile). Marbee never creates customers from events.</li>
          <li>Unsubscribed or excluded customers are <b>suppressed</b>.</li>
          <li>Marketing templates need the customer’s consent for the channel; transactional ones do not.</li>
          <li>Optional per-template frequency limit per customer.</li>
          <li>Web Push: workspace daily cap, then one message per active device.</li>
        </ol>
      </Section>

      <Section title="Audit trail" subtitle="Configuration, approvals, API keys and retries — last 100 actions.">
        {audit.isLoading ? <Loading /> : (audit.data ?? []).length === 0 ? <p className="text-sm text-slate-500">No actions yet.</p> : (
          <ul className="divide-y divide-slate-100 text-sm">
            {(audit.data ?? []).map((a, i) => (
              <li key={i} className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
                <span><b className="font-medium text-slate-900">{a.actor ?? 'system'}</b> <span className="text-slate-600">{a.action.replace(/_/g, ' ')} {a.entity.replace(/_/g, ' ')}</span>
                  {a.detail && Object.keys(a.detail).length > 0 && <span className="ml-1 font-mono text-[11px] text-slate-500">{Object.entries(a.detail).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${k}=${String(v)}`).join(' ')}</span>}</span>
                <span className="text-xs text-slate-500">{fmtTime(a.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
