import { useMemo, useState } from 'react';
import { Button, Card, CardHeader } from '@/components/ui';
import { useAuth } from '@/contexts/AuthContext';
import { OFFER_TYPE_LABELS, type OfferType } from '@/lib/loyalty-types';
import { saveOffer } from '@/lib/offers';
import { errorText, inputClass } from './kit';

const COLUMNS = 'name,offer_type,offer_value,min_purchase,max_discount,channel,starts_at,ends_at,budget_total,description';
const SAMPLE = `${COLUMNS}\nSummer 10% off,discount_percent,10,500,300,any,2027-04-01,2027-06-30,50000,Ten percent off orders above 500\n200 bonus points,points_bonus,200,,,any,,,,Extra points after an order\n`;

function parseLine(line: string): string[] {
  const out: string[] = []; let cur = ''; let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '"' && quoted && line[i + 1] === '"') { cur += '"'; i += 1; } else if (c === '"') quoted = !quoted; else if (c === ',' && !quoted) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  return [...out, cur.trim()];
}

export function OfferImport({ onDone }: { onDone: () => void }) {
  const { tenantId, environment } = useAuth(); const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [result, setResult] = useState<{ ok: number; bad: string[] } | null>(null);
  const { rows, problems } = useMemo(() => {
    const lines = text.split(/\r?\n/).filter((l) => l.trim()); const problems: string[] = []; if (!lines.length) return { rows: [], problems };
    const head = parseLine(lines[0]).map((h) => h.toLowerCase()); const missing = ['name', 'offer_type', 'offer_value'].filter((h) => !head.includes(h));
    if (missing.length) return { rows: [], problems: [`The first line must have these columns: ${missing.join(', ')}`] };
    const rows: Array<Record<string, string>> = [];
    lines.slice(1).forEach((l, i) => {
      const v = parseLine(l); const r = Object.fromEntries(head.map((h, j) => [h, v[j] ?? ''])); const at = `Line ${i + 2}`;
      if (!r.name) problems.push(`${at}: the name is missing`); else if (!(r.offer_type in OFFER_TYPE_LABELS)) problems.push(`${at}: "${r.offer_type}" is not an offer type`);
      else if (r.offer_value === '' || Number.isNaN(Number(r.offer_value))) problems.push(`${at}: the value is not a number`); else if ([r.starts_at, r.ends_at].some((d) => d && Number.isNaN(Date.parse(d)))) problems.push(`${at}: a date is not valid (use 2027-04-01)`); else rows.push(r);
    });
    return { rows, problems };
  }, [text]);
  const num = (v?: string) => (v ? Number(v) : null); const date = (v?: string) => (v ? new Date(v).toISOString() : null);
  const run = async () => {
    setBusy(true); let ok = 0; const bad: string[] = [];
    for (const r of rows) {
      try {
        await saveOffer({ tenantId, environment, name: r.name, slug: `${r.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${crypto.randomUUID().slice(0, 4)}`, description: r.description, offerType: r.offer_type as OfferType, offerValue: Number(r.offer_value), minPurchase: num(r.min_purchase), maxDiscount: num(r.max_discount),
          channel: r.channel || 'any', placement: r.placement || 'any', status: 'draft', priority: Number(r.priority) || 50, stackingMode: 'exclusive', startsAt: date(r.starts_at), endsAt: date(r.ends_at), budgetTotal: num(r.budget_total) });
        ok += 1;
      } catch (e) { bad.push(`${r.name}: ${errorText(e)}`); }
    }
    setBusy(false); setResult({ ok, bad }); if (ok) { setText(''); onDone(); }
  };
  const download = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([SAMPLE], { type: 'text/csv' })); a.download = 'offers-example.csv'; a.click(); URL.revokeObjectURL(a.href); };
  return (
    <Card>
      <CardHeader title="Import offers from a file" subtitle="Every offer is added as a draft. You make them live yourself." action={<Button size="sm" variant="secondary" onClick={download}>Download example</Button>} />
      <div className="space-y-4 p-6">
        <input type="file" accept=".csv" aria-label="CSV file" className="text-sm text-slate-700" onChange={(e) => { const f = e.target.files?.[0]; setResult(null); if (f) void f.text().then(setText); e.target.value = ''; }} />
        <textarea aria-label="Offers as CSV" rows={8} className={`${inputClass} h-auto py-2 font-mono text-xs`} placeholder={COLUMNS} value={text} onChange={(e) => { setText(e.target.value); setResult(null); }} />
        {problems.length > 0 && <ul role="alert" className="list-disc rounded-lg bg-amber-50 p-3 pl-7 text-sm text-amber-800">{problems.slice(0, 20).map((p) => <li key={p}>{p}</li>)}</ul>}
        {result && <div role="status" className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{result.ok} {result.ok === 1 ? 'offer' : 'offers'} added as draft.{result.bad.map((b) => <p key={b} className="text-red-700">{b}</p>)}</div>}
        <Button disabled={!rows.length || busy} onClick={() => void run()}>{busy ? 'Importing…' : `Import ${rows.length || ''} ${rows.length === 1 ? 'offer' : 'offers'}`}</Button>
      </div>
    </Card>
  );
}
