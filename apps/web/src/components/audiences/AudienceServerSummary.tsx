import { Mail, MessageCircle, MessageSquare, Bell, AlertTriangle } from 'lucide-react';
import type { AudienceChannel, ServerAudiencePreview } from '@/lib/audiences';

const CHANNELS: { key: AudienceChannel; label: string; icon: typeof Mail }[] = [
  { key: 'email', label: 'Email', icon: Mail },
  { key: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
  { key: 'sms', label: 'SMS', icon: MessageSquare },
  { key: 'web_push', label: 'Push', icon: Bell },
];

/**
 * One line under an audience size: how many members each channel can reach, and whether
 * the size is exact (server engine, every profile) or a sample. Fits inside the existing
 * preview cards without changing their look.
 */
export function AudienceServerSummary({ server }: { server?: ServerAudiencePreview | null }) {
  if (server === undefined) return null;

  if (!server) {
    return (
      <p className="mt-2 text-[11px] text-slate-500">
        Counted in the browser on up to 5,000 profiles.
      </p>
    );
  }

  if (!server.ok) {
    return (
      <p className="mt-2 flex items-start gap-1.5 text-[11px] text-amber-700">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          {server.error.message}. Showing the browser count on up to 5,000 profiles.
        </span>
      </p>
    );
  }

  return (
    <div className="mt-2 space-y-1.5">
      <p className="text-[11px] text-slate-500">
        {server.exact
          ? `Exact · all ${server.total_profiles.toLocaleString()} profiles`
          : `Estimate ± ${server.margin.toLocaleString()} · ${server.total_profiles.toLocaleString()} profiles`}
      </p>
      <div className="flex flex-wrap gap-1.5" aria-label="Reachable by channel">
        {CHANNELS.map(({ key, label, icon: Icon }) => (
          <span
            key={key}
            title={`Reachable on ${label}: consent, contact and not excluded`}
            className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600"
          >
            <Icon className="h-3 w-3 text-slate-400" />
            {label} {(server.reachable[key] ?? 0).toLocaleString()}
          </span>
        ))}
      </div>
    </div>
  );
}
