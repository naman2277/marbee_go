import { useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui';
import { Confirm } from '@/components/loyalty/kit';
import { usePermission } from '@/hooks/usePermission';
import { downloadTextFile } from '@/lib/schema-export';
import { erasePersonFormData, exportPersonFormData } from '@/lib/forms';

/** Somebody asks "what do you have about me?" or "delete it": all forms and leads of the workspace, by email or phone. */
export function PersonDataTool({ tenantId, environment }: { tenantId: string; environment: string }) {
  const [who, setWho] = useState(''), [busy, setBusy] = useState(false), [ask, setAsk] = useState(false), [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const mayRead = usePermission('customers.read'), mayWrite = usePermission('customers.write');
  const text = who.trim(), isMail = text.includes('@'), ok = isMail ? /^\S+@\S+\.\S+$/.test(text) : text.replace(/\D/g, '').length >= 7, ref = isMail ? { email: text } : { mobile: text };
  const run = async (job: () => Promise<string>) => { setBusy(true); setNote(null); try { setNote({ text: await job() }); } catch (e) { setNote({ bad: true, text: e instanceof Error ? e.message : (e as { message?: string }).message ?? 'It did not work. Please try again.' }); } finally { setBusy(false); setAsk(false); } };
  if (!mayRead) return null;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="text-sm font-semibold text-slate-900">Somebody asks for their data</h3>
      <p className="mt-1 text-xs text-slate-600">Finds all responses, files and leads of one person, in all forms of this workspace. Please make sure first that the request really comes from this person.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <input aria-label="Email or phone number" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Email or phone number" className="min-w-52 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20" />
        <Button variant="secondary" disabled={!ok || busy} onClick={() => void run(async () => {
          const d = await exportPersonFormData(tenantId, environment, ref), n = (d.responses as unknown[]).length, l = (d.leads as unknown[]).length;
          if (!n && !l) return 'Nothing found for this person.';
          downloadTextFile(JSON.stringify(d, null, 2), 'person-data.json', 'application/json'); return `Downloaded: ${n} response${n === 1 ? '' : 's'}, ${l} lead${l === 1 ? '' : 's'}.`;
        })}><Download className="mr-1.5 h-4 w-4" /> Export</Button>
        {mayWrite && <Button variant="secondary" disabled={!ok || busy} className="text-red-700" onClick={() => setAsk(true)}><Trash2 className="mr-1.5 h-4 w-4" /> Delete</Button>}
      </div>
      {note && <p role={note.bad ? 'alert' : 'status'} className={`mt-3 text-sm ${note.bad ? 'text-red-700' : 'text-emerald-800'}`}>{note.text}</p>}
      {ask && <Confirm title="Delete this person's data?" text={`All form responses, files and leads of ${text} in this workspace are deleted for good, also the rows these responses made in your own tables. Rows made before 25 December 2026 are not linked, so please check your own tables for them. The customer profile is not deleted here, and the record of given consents stays as proof.`} action="Delete for good" busy={busy} onClose={() => setAsk(false)} onConfirm={() => void run(async () => { const r = await erasePersonFormData(tenantId, environment, ref); return `Deleted: ${r.responses} responses, ${r.files} files, ${r.leads} leads, ${r.own_rows ?? 0} rows in own tables.`; })} />}
    </section>
  );
}
