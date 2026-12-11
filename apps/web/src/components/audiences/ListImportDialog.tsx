import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Link2, List, Loader2, Upload, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  KEEP_KINDS,
  LIST_LIMITS,
  MATCH_KINDS,
  columnValues,
  defaultListName,
  detectColumns,
  importAudienceList,
  readListFile,
  toCsv,
  type ListIdKind,
  type ListImportResult,
  type ParsedList,
} from '@/lib/audience-list';

type Step = 'file' | 'map' | 'importing' | 'done';

/** Build an audience from a CSV / Excel list: upload → choose match or keep → import → result. */
export function ListImportDialog({
  open,
  tenantId,
  environment,
  onClose,
  onImported,
}: {
  open: boolean;
  tenantId: string;
  environment: string;
  onClose: () => void;
  onImported: () => void;
}) {
  const [step, setStep] = useState<Step>('file');
  const [file, setFile] = useState<File | null>(null);
  const [list, setList] = useState<ParsedList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [match, setMatch] = useState(true);
  const [kind, setKind] = useState<ListIdKind>('email');
  const [column, setColumn] = useState(0);
  const [name, setName] = useState('');
  const [progress, setProgress] = useState({ sent: 0, total: 0 });
  const [outcome, setOutcome] = useState<{ audienceId: string; result: ListImportResult } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setStep('file');
    setFile(null);
    setList(null);
    setError(null);
    setOutcome(null);
    setMatch(true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && step !== 'importing' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, step, onClose]);

  const detected = useMemo(() => (list ? detectColumns(list) : {}), [list]);
  const kinds = match ? MATCH_KINDS : KEEP_KINDS;

  // Pick a sensible kind + column when the file or the mode changes.
  useEffect(() => {
    if (!list) return;
    const order = (match ? MATCH_KINDS : KEEP_KINDS).map((k) => k.key);
    const k = order.find((x) => detected[x] !== undefined) ?? order[0];
    setKind(k);
    setColumn(detected[k] ?? 0);
  }, [list, match, detected]);

  const values = useMemo(() => (list ? columnValues(list, column) : []), [list, column]);
  const tooMany = values.length > LIST_LIMITS.maxRows;

  if (!open) return null;

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    setReading(true);
    try {
      const parsed = await readListFile(f);
      if (!parsed.headers.length || !parsed.rows.length) throw new Error('The file has no rows under its header.');
      setFile(f);
      setList(parsed);
      setName(defaultListName(f.name));
      setStep('map');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the file.');
    } finally {
      setReading(false);
    }
  };

  const runImport = async () => {
    if (!file || !values.length || tooMany || !name.trim()) return;
    setStep('importing');
    setError(null);
    setProgress({ sent: 0, total: values.length });
    try {
      const out = await importAudienceList({
        tenantId,
        environment,
        name: name.trim(),
        idKind: kind,
        match,
        fileName: file.name,
        values,
        onProgress: (sent, total) => setProgress({ sent, total }),
      });
      setOutcome(out);
      setStep('done');
      onImported();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The import failed.');
      setStep('map');
    }
  };

  const downloadUnmatched = () => {
    if (!outcome) return;
    const label = kinds.find((k) => k.key === kind)?.label ?? 'Value';
    const blob = new Blob([toCsv(label, outcome.result.unmatched)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${defaultListName(file?.name ?? 'list')} - not found.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const kindLabel = kinds.find((k) => k.key === kind)?.label ?? '';
  const preview = list?.rows.slice(0, 4) ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={() => step !== 'importing' && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="list-import-title"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl bg-white shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div>
            <h2 id="list-import-title" className="text-base font-semibold text-slate-900">Build from a list</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {step === 'file' && 'Upload a CSV or Excel file. It is read in your browser and not stored.'}
              {step === 'map' && file && `${file.name} · ${list?.rows.length.toLocaleString()} rows`}
              {step === 'importing' && 'Importing…'}
              {step === 'done' && 'Done'}
            </p>
          </div>
          {step !== 'importing' && (
            <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
            </div>
          )}

          {step === 'file' && (
            <button
              type="button"
              onClick={() => input.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); void pickFile(e.dataTransfer.files[0]); }}
              className={cn(
                'flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 text-center transition',
                dragOver ? 'border-brand-400 bg-brand-50/50' : 'border-slate-200 hover:border-brand-300 hover:bg-slate-50',
              )}
            >
              {reading ? <Loader2 className="h-6 w-6 animate-spin text-brand-600" /> : <Upload className="h-6 w-6 text-brand-600" />}
              <span className="text-sm font-semibold text-slate-800">{reading ? 'Reading the file…' : 'Drop a file here or click to choose'}</span>
              <span className="text-xs text-slate-500">.csv, .xlsx or .xls · up to 10 MB and 50,000 rows · first row is the header</span>
              <input
                ref={input}
                type="file"
                accept=".csv,.txt,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                className="hidden"
                onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ''; }}
              />
            </button>
          )}

          {step === 'map' && list && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  { m: true, icon: Link2, title: 'Match to customers', body: 'Find these people among your customers by email, mobile or customer ID. Use the audience anywhere.' },
                  { m: false, icon: List, title: 'Keep as a list', body: 'No matching. Save the list as it is, e.g. push tokens or device IDs. No customer profiles are created.' },
                ].map((o) => (
                  <button
                    key={String(o.m)}
                    type="button"
                    onClick={() => setMatch(o.m)}
                    aria-pressed={match === o.m}
                    className={cn(
                      'flex items-start gap-3 rounded-xl border p-3.5 text-left transition',
                      match === o.m ? 'border-brand-400 bg-brand-50/50 ring-2 ring-brand-100' : 'border-slate-200 hover:border-slate-300',
                    )}
                  >
                    <o.icon className={cn('mt-0.5 h-4 w-4 shrink-0', match === o.m ? 'text-brand-600' : 'text-slate-400')} />
                    <span>
                      <span className="block text-sm font-semibold text-slate-900">{o.title}</span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-slate-500">{o.body}</span>
                    </span>
                  </button>
                ))}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs font-medium text-slate-600">{match ? 'Match on' : 'The list holds'}</span>
                  <select
                    value={kind}
                    onChange={(e) => {
                      const k = e.target.value as ListIdKind;
                      setKind(k);
                      if (detected[k] !== undefined) setColumn(detected[k]!);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100"
                  >
                    {kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-slate-600">From column</span>
                  <select
                    value={column}
                    onChange={(e) => setColumn(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100"
                  >
                    {list.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
                  </select>
                </label>
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      {list.headers.map((h, i) => (
                        <th key={i} className={cn('whitespace-nowrap px-3 py-2 font-medium', i === column && 'bg-brand-50 text-brand-700')}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((r, ri) => (
                      <tr key={ri} className="border-t border-slate-100">
                        {list.headers.map((_, i) => (
                          <td key={i} className={cn('max-w-[180px] truncate whitespace-nowrap px-3 py-1.5 text-slate-600', i === column && 'bg-brand-50/40 font-medium text-slate-800')}>
                            {r[i] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <label className="block">
                <span className="text-xs font-medium text-slate-600">Audience name</span>
                <input
                  value={name}
                  maxLength={120}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100"
                />
              </label>

              <p className={cn('text-xs', tooMany ? 'text-rose-600' : 'text-slate-500')}>
                {tooMany
                  ? `This column has ${values.length.toLocaleString()} different values; a list can have at most 50,000.`
                  : `${values.length.toLocaleString()} different ${kindLabel.toLowerCase()} values will be sent. Only this column leaves your browser.`}
                {match && ' Importing a list does not give consent: messages still go only to people who agreed to that channel.'}
              </p>
            </>
          )}

          {step === 'importing' && (
            <div className="space-y-3 py-6 text-center">
              <Loader2 className="mx-auto h-6 w-6 animate-spin text-brand-600" />
              <p className="text-sm font-medium text-slate-800">
                {progress.sent < progress.total
                  ? `Sending ${progress.sent.toLocaleString()} of ${progress.total.toLocaleString()}…`
                  : match ? 'Matching to your customers…' : 'Counting…'}
              </p>
              <div className="mx-auto h-1.5 w-64 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full bg-brand-500 transition-all" style={{ width: `${progress.total ? (progress.sent / progress.total) * 100 : 0}%` }} />
              </div>
            </div>
          )}

          {step === 'done' && outcome && (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                <div className="text-sm">
                  <p className="font-semibold text-slate-900">
                    {match
                      ? `${outcome.result.matched.toLocaleString()} of ${outcome.result.rows.toLocaleString()} matched to customers`
                      : `${outcome.result.rows.toLocaleString()} rows saved as a list`}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600">
                    “{name}” is ready{match ? ` with ${outcome.result.count.toLocaleString()} members` : ''}.
                    {outcome.result.invalid > 0 && ` ${outcome.result.invalid.toLocaleString()} values were not valid ${kindLabel.toLowerCase()}s and were skipped.`}
                    {match && ' Customers who join later with a listed value are added on the next refresh.'}
                  </p>
                </div>
              </div>
              {match && outcome.result.unmatched.length > 0 && (
                <button
                  type="button"
                  onClick={downloadUnmatched}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" /> Download {outcome.result.unmatched.length.toLocaleString()} not found
                </button>
              )}
            </div>
          )}
        </div>

        {(step === 'map' || step === 'done') && (
          <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-6 py-4">
            {step === 'map' ? (
              <>
                <button type="button" onClick={() => setStep('file')} className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900">
                  <FileSpreadsheet className="h-3.5 w-3.5" /> Choose another file
                </button>
                <button
                  type="button"
                  onClick={() => void runImport()}
                  disabled={!values.length || tooMany || !name.trim()}
                  className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  {match ? 'Import and match' : 'Import list'}
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={onClose} className="text-xs font-semibold text-slate-600 hover:text-slate-900">Close</button>
                <Link
                  to={`/customers/audiences/${outcome?.audienceId}`}
                  onClick={onClose}
                  className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
                >
                  Open audience
                </Link>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
