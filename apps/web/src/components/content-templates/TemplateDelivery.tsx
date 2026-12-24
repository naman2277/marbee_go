// Sending account, suppression rules and approval of a template: the same in the Email Studio and the channel studios.
import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Check, CheckCircle2, ChevronDown, ExternalLink, Lock, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui';
import type { ContentChannel, ContentTemplateSettings, TemplateStatus } from '@/lib/content-templates';
import { TEMPLATE_STATUS_FLOW, channelLabel } from '@/lib/content-templates';
import { describeRule, fetchEligibilityMode, fetchSuppressionRules } from '@/lib/preferences';
import {
  APPROVAL_NOTE_MAX, approvalNoteOk, fetchSendingAccounts, fetchTemplateRulesReady, rulesForChannel,
  type SendingAccount, type TemplateApproval,
} from '@/lib/template-sending';

type Scope = { tenantId: string; environment: string; channel: ContentChannel };
const linkCls = 'inline-flex items-center gap-1 text-[11px] font-semibold text-brand-600 hover:underline';

export function useSendingAccounts({ tenantId, environment, channel }: Scope) {
  return useQuery({
    queryKey: ['sending-accounts', tenantId, environment, channel],
    queryFn: () => fetchSendingAccounts(tenantId, environment, channel),
    enabled: Boolean(tenantId),
    staleTime: 60_000,
  });
}

/** Dropdown of the configured accounts of a channel. */
export function SendingAccountField({
  scope, value, disabled, onPick,
}: {
  scope: Scope;
  value: string | undefined;
  disabled?: boolean;
  /** The chosen account, or null for the workspace default. */
  onPick: (next: SendingAccount | null, before: SendingAccount | undefined) => void;
}) {
  const id = useId();
  const { data: accounts, error, isLoading } = useSendingAccounts(scope);
  const list = accounts ?? [];
  const label = channelLabel(scope.channel);
  const chosen = list.find((a) => a.id === value);
  const standard = list.find((a) => a.isDefault);
  const gone = Boolean(value) && accounts !== undefined && !chosen;
  const inUse = chosen ?? (value ? undefined : standard);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-semibold text-slate-700">Sending account</label>
        <Link to="/settings/channels" target="_blank" rel="noopener" className={linkCls}>Manage <ExternalLink className="h-3 w-3" /></Link>
      </div>
      <select
        id={id}
        value={value ?? ''}
        disabled={disabled || isLoading || (!list.length && !gone)}
        onChange={(e) => onPick(list.find((a) => a.id === e.target.value) ?? null, chosen ?? (value ? undefined : standard))}
        className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800 focus:border-brand-500 focus:outline-hidden disabled:bg-slate-50 disabled:text-slate-500"
      >
        <option value="">
          {isLoading ? 'Loading accounts…' : !list.length ? `No ${label} account connected` : standard ? `Workspace default (${standard.name})` : 'Choose an account'}
        </option>
        {gone && <option value={value}>Account no longer available</option>}
        {list.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}{scope.channel !== 'web_push' && (a.sender.from_email || a.sender.sender_id) ? ` · ${a.sender.from_email ?? a.sender.sender_id}` : ''}
          </option>
        ))}
      </select>
      {error ? (
        <p role="alert" className="text-[11px] text-red-600">The accounts could not be loaded.</p>
      ) : gone ? (
        <p role="alert" className="text-[11px] text-amber-700">The chosen account was removed or switched off. Choose another one.</p>
      ) : !isLoading && !list.length ? (
        <p className="text-[11px] text-slate-500">Connect an account in Settings → Channels and it appears here.</p>
      ) : null}
      {inUse && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold text-slate-800" title={inUse.name}>{inUse.name}</span>
            <span className="block truncate text-[11px] text-slate-600">
              {chosen ? 'Selected for this template' : 'Workspace default, used by this template'}
            </span>
          </span>
          {/* "Live" only where Marbee can really send. */}
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> {scope.channel === 'web_push' ? 'Live' : 'Configured'}
          </span>
        </div>
      )}
      {scope.channel !== 'web_push' && (
        <p className="text-[11px] text-slate-500">{label} sending is not switched on in Marbee yet. Your choice is saved for when it is.</p>
      )}
    </div>
  );
}

/** Sender details come from the account and are locked; switching editing on asks first. */
export function SenderLock({ unlocked, disabled, onChange }: { unlocked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  const [ask, setAsk] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
      <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      <span className="min-w-0 flex-1 text-[11px] leading-snug text-slate-600">
        <span className="block text-xs font-semibold text-slate-800">Edit sender details</span>
        {unlocked ? 'Editing is on. Wrong details can stop delivery.' : 'Locked. Choosing a sending account fills these in.'}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={unlocked}
        aria-label="Edit sender details"
        disabled={disabled}
        onClick={() => (unlocked ? onChange(false) : setAsk(true))}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${unlocked ? 'bg-brand-600' : 'bg-slate-300'}`}
      >
        <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${unlocked ? 'translate-x-4' : ''}`} />
      </button>
      {ask && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm" onKeyDown={(e) => { if (e.key === 'Escape') setAsk(false); }}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="sender-title" aria-describedby="sender-text" className="w-full max-w-md whitespace-normal rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 id="sender-title" className="flex items-center gap-2 text-lg font-bold text-slate-900">
              <TriangleAlert className="h-5 w-5 shrink-0 text-amber-500" /> Changing the sender is not recommended
            </h3>
            <p id="sender-text" className="mt-2 text-sm text-slate-600">
              These details come from your sending account. A sender that does not match the account can be rejected, land in spam or
              confuse your customers.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="secondary" autoFocus onClick={() => setAsk(false)}>Keep locked</Button>
              <Button onClick={() => { setAsk(false); onChange(true); }}>Edit anyway</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const STATUS_LOOK: Record<TemplateStatus, { desc: string; dot: string; button: string; active: string }> = {
  draft: { desc: 'Editing in progress, not ready for production', dot: 'bg-slate-400', button: 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50', active: 'bg-slate-50 border-slate-200' },
  in_review: { desc: 'Waiting for someone to check and approve it', dot: 'bg-amber-500', button: 'bg-amber-50 text-amber-700 border-amber-300 hover:bg-amber-100/80', active: 'bg-amber-50 border-amber-200' },
  approved: { desc: 'Signed off, ready to publish', dot: 'bg-sky-500', button: 'bg-sky-50 text-sky-700 border-sky-300 hover:bg-sky-100/80', active: 'bg-sky-50 border-sky-200' },
  published: { desc: 'Live for campaign & journey sends', dot: 'bg-emerald-500', button: 'bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100/80', active: 'bg-emerald-50 border-emerald-200' },
};

/** The status button and its menu, the same in every studio. */
export function StatusMenu({ status, approval, disabled, onPick }: {
  status: TemplateStatus;
  approval?: TemplateApproval;
  disabled?: boolean;
  onPick: (next: TemplateStatus, label: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const look = STATUS_LOOK[status];
  const pick = (id: TemplateStatus, label: string) => {
    setOpen(false);
    if (id !== status) onPick(id, label);
  };
  return (
    <div className="relative" onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        disabled={disabled}
        aria-expanded={open}
        title="Change status"
        className={`h-8 px-3 rounded-lg border font-medium text-xs flex items-center gap-2 whitespace-nowrap transition-colors cursor-pointer disabled:cursor-not-allowed ${look.button}`}
      >
        <div className={`w-2 h-2 rounded-full ${look.dot} ${status === 'published' ? 'animate-pulse' : ''}`} />
        <span>{TEMPLATE_STATUS_FLOW.find((s) => s.id === status)?.label}</span>
        <ChevronDown className="h-3.5 w-3.5 opacity-70" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-[60]" onClick={() => setOpen(false)} />
          <div className="fixed inset-x-3 mt-1 whitespace-normal sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:mt-0 sm:w-72 rounded-xl bg-white border border-slate-200 shadow-2xl p-1.5 z-[70] animate-in fade-in zoom-in-95">
            <div className="px-2.5 py-1.5 text-[11px] font-semibold text-slate-500">Template status</div>
            {TEMPLATE_STATUS_FLOW.map((s) => (
              <div
                key={s.id}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter') pick(s.id, s.label); }}
                onClick={() => pick(s.id, s.label)}
                className={`flex items-start gap-2.5 p-2.5 rounded-lg cursor-pointer transition border ${status === s.id ? STATUS_LOOK[s.id].active : 'border-transparent hover:bg-slate-50'}`}
              >
                <div className={`w-2.5 h-2.5 rounded-full mt-1 shrink-0 ${STATUS_LOOK[s.id].dot}`} />
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-semibold text-slate-900 flex items-center justify-between">
                    <span>{s.label}</span>
                    {status === s.id && <Check className="h-3.5 w-3.5 text-brand-600" />}
                  </div>
                  <div className="text-[11px] text-slate-500 leading-snug mt-0.5">{STATUS_LOOK[s.id].desc}</div>
                </div>
              </div>
            ))}
            {(status === 'approved' || status === 'published') && <ApprovedBy approval={approval} className="m-1" />}
          </div>
        </>
      )}
    </div>
  );
}

function RuleRow({ checked, locked, disabled, title, detail, onChange }: {
  checked: boolean; locked?: string; disabled?: boolean; title: string; detail: string; onChange?: (on: boolean) => void;
}) {
  return (
    <label className={`flex items-start gap-2.5 rounded-lg border border-slate-200 px-3 py-2 ${locked ? 'bg-slate-50' : 'cursor-pointer bg-white hover:border-slate-300'}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={Boolean(locked) || disabled}
        onChange={(e) => onChange?.(e.target.checked)}
        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-brand-600"
      />
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold text-slate-800">{title}</span>
        <span className="block text-[11px] leading-snug text-slate-500">{detail}</span>
      </span>
      {locked && <span className="flex shrink-0 items-center gap-1 text-[11px] text-slate-500"><Lock className="h-3 w-3" /> {locked}</span>}
    </label>
  );
}

/** Which suppression rules this template applies on top of what is always applied. */
export function SuppressionRules({ scope, settings, disabled, onChange }: {
  scope: Scope;
  settings: ContentTemplateSettings;
  disabled?: boolean;
  onChange: (suppression: ContentTemplateSettings['suppression']) => void;
}) {
  const { tenantId, environment, channel } = scope;
  const rules = useQuery({
    queryKey: ['suppression-rules', tenantId, environment],
    queryFn: () => fetchSuppressionRules(tenantId, environment),
    enabled: Boolean(tenantId),
  });
  const mode = useQuery({ queryKey: ['eligibility-mode', tenantId], queryFn: () => fetchEligibilityMode(tenantId), enabled: Boolean(tenantId), retry: false });
  const ready = useQuery({ queryKey: ['template-rules-ready'], queryFn: fetchTemplateRulesReady, enabled: Boolean(tenantId), staleTime: 5 * 60_000 });
  const chosen = settings.suppression?.rule_ids ?? [];
  const usable = rulesForChannel(rules.data ?? [], channel);

  return (
    <div className="space-y-1.5">
      <RuleRow checked locked="Always on" title="Once per person" detail={channel === 'web_push' ? 'A person is in a delivery once. If they have several devices, each device shows it.' : 'Nobody gets this message twice in the same delivery.'} />
      <RuleRow checked locked="Always on" title="Exclusion list" detail={channel === 'web_push' ? 'People on the list and browsers that unsubscribed are never messaged.' : 'People on the list are never messaged.'} />
      {usable.map((r) => {
        const forAll = r.enabled && mode.data === 'enforce';
        return (
          <RuleRow
            key={r.id}
            checked={chosen.includes(r.id)}
            disabled={disabled}
            title={r.name}
            detail={`${describeRule(r)}${forAll ? ' · already on for all campaigns and journeys' : ''}`}
            onChange={(on) => onChange({ ...settings.suppression, rule_ids: on ? [...chosen, r.id] : chosen.filter((x) => x !== r.id) })}
          />
        );
      })}
      {rules.error ? (
        <p role="alert" className="text-[11px] text-red-600">The suppression rules could not be loaded.</p>
      ) : rules.data && !usable.length ? (
        <p className="text-[11px] text-slate-500">No {channelLabel(channel)} suppression rules in this workspace yet, or your role cannot see them.</p>
      ) : null}
      {channel === 'web_push' && ready.data === false && (
        <p role="alert" className="text-[11px] text-amber-700">These choices are saved but not applied yet: SQL 231 has not been run on this database.</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <p className="text-[11px] text-slate-500">
          {channel === 'web_push' ? 'Applied to every campaign and broadcast that uses this template.' : `Applied once ${channelLabel(channel)} sending is switched on.`}
        </p>
        <Link to="/subscriptions?tab=rules" target="_blank" rel="noopener" className={linkCls}>Create or edit rules <ExternalLink className="h-3 w-3" /></Link>
      </div>
    </div>
  );
}

/** Asks for the note that is needed to approve. */
export function ApprovalDialog({ who, onApprove, onClose }: {
  who?: string;
  /** False when it was not saved; the dialog stays open with the note. */
  onApprove: (note: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  const submit = async () => {
    if (busy || !approvalNoteOk(note)) return;
    setBusy(true);
    setFailed(false);
    const ok = await onApprove(note.trim());
    setBusy(false);
    if (ok) onClose();
    else setFailed(true);
  };
  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm" onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="approve-title" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <h3 id="approve-title" className="text-lg font-bold text-slate-900">Approve this template</h3>
        <p className="mt-1 text-sm text-slate-600">{who ? `You approve as ${who}. ` : ''}Your name, the time and this note are saved with the template. Changing the content later cancels the approval.</p>
        <label className="mt-4 block text-xs font-semibold text-slate-700">
          Approval note <span className="text-red-600">*</span>
          <textarea
            ref={box}
            value={note}
            maxLength={APPROVAL_NOTE_MAX}
            rows={3}
            aria-required="true"
            onChange={(e) => setNote(e.target.value)}
            placeholder="What did you check? For example: offer dates and links are correct."
            className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-hidden"
          />
        </label>
        {failed && <p role="alert" className="mt-2 text-xs text-red-600">Not approved: it could not be saved. Your note is still here; try again.</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !approvalNoteOk(note)} onClick={() => void submit()}>{busy ? 'Saving…' : 'Approve'}</Button>
        </div>
      </div>
    </div>
  );
}

export function ApprovedBy({ approval, className = '' }: { approval: TemplateApproval | undefined; className?: string }) {
  if (!approval?.note) return null;
  return (
    <div className={`rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] leading-snug text-slate-600 ${className}`}>
      <p className="flex items-center gap-1 font-semibold text-sky-800">
        <Check className="h-3 w-3 shrink-0" /> Approved by {approval.by_name || 'a team member'}
      </p>
      {approval.at && <p>{new Date(approval.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</p>}
      <p className="mt-0.5 break-words text-slate-700">“{approval.note}”</p>
    </div>
  );
}
