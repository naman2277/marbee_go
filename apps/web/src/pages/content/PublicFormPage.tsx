import { useEffect, useRef } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { FormPreview } from '@/components/forms/FormPreview';
import { fetchFormByAddress, isFormId, parseFormFields, parseFormSettings, type MarbeeForm } from '@/lib/forms';
import { openForm, type FormReply } from '@/lib/form-public';

type Opened = { form?: MarbeeForm; reply: FormReply };

/** The link that visitors open: /forms/<id of the form>. Older links, /forms/<name>?tenant=…&environment=…, keep working. With preview=1 a signed-in colleague can try a draft; nothing is saved. */
export function PublicFormPage() {
  const { slug = '' } = useParams<{ slug: string }>(), [params] = useSearchParams();
  const tenantId = params.get('tenant') ?? '', environment = params.get('environment') ?? 'production', preview = params.get('preview') === '1' || params.get('test') === '1';
  const complete = isFormId(slug) || Boolean(slug && tenantId);
  const box = useRef<HTMLElement>(null), framed = window.self !== window.top;

  const { data, isLoading, refetch, isFetching } = useQuery<Opened>({
    queryKey: ['public-form', slug, tenantId, environment, preview], enabled: complete,
    // Opening again would throw away a half-filled form and its human check.
    staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false,
    queryFn: async () => {
      if (preview) { const form = await fetchFormByAddress(slug, tenantId, environment).catch(() => null); return { form: form ?? undefined, reply: { status: form ? 200 : 403, code: 'preview', error: 'Please sign in to Marbee first to try a form that is not published.' } }; }
      const reply = await openForm(slug, tenantId, environment);
      return { reply, form: reply.form ? { ...reply.form, fields: parseFormFields(reply.form.fields), schema_mapping: {}, settings: parseFormSettings(reply.form.settings) } : undefined };
    },
  });

  // The page around an embedded form can follow its height.
  useEffect(() => {
    if (!framed || !box.current) return;
    const seen = new ResizeObserver(([e]) => window.parent.postMessage({ type: 'marbee-form-height', form: slug, height: Math.ceil(e.target.getBoundingClientRect().height) }, '*'));
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [framed, slug]);
  useEffect(() => { if (data?.form) document.title = data.form.name; }, [data?.form]);

  const reply = data?.reply, again = reply?.code === 'offline' || reply?.code === 'server' || reply?.code === 'limit';
  const title = { not_found: 'Form not found', draft: 'Not published yet', closed: 'This form is closed', expired: 'This form is closed', full: 'This form is closed', not_open: 'Not open yet', sign_in: 'Please sign in', preview: 'Please sign in', offline: 'No connection', limit: 'One moment' }[reply?.code ?? ''] ?? 'This form is not available';
  return (
    <main ref={box} className={framed ? 'bg-transparent' : 'min-h-screen bg-slate-50 px-3 py-6 sm:py-10'}>
      {isLoading ? (
        <div role="status" className="mx-auto max-w-2xl animate-pulse space-y-4 rounded-2xl border border-slate-200 bg-white p-8"><span className="sr-only">Loading the form</span><div className="h-6 w-1/2 rounded bg-slate-200" />{[1, 2, 3].map((n) => <div key={n} className="h-11 rounded-lg bg-slate-100" />)}</div>
      ) : data?.form ? (
        <div className="mx-auto w-full max-w-2xl">
          {preview && <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">Test view. You can try everything; nothing is saved or sent.</p>}
          <FormPreview form={data.form} preview={preview} embedded session={preview ? undefined : { token: reply!.token!, challenge: reply!.challenge ?? null }} />
        </div>
      ) : (
        <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center">
          <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
          <p className="mt-2 text-sm text-slate-600">{complete ? reply?.error ?? 'Please try again later.' : 'This link is not complete. Please ask for the full link.'}</p>
          {reply?.opens_at && <p className="mt-2 text-sm font-medium text-slate-800">Opens on {new Date(reply.opens_at).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })}</p>}
          {again && <button type="button" onClick={() => void refetch()} disabled={isFetching} className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg bg-brand-600 px-5 text-sm font-semibold text-white hover:bg-brand-700">{isFetching && <Loader2 className="h-4 w-4 animate-spin" />} Try again</button>}
          {(reply?.code === 'sign_in' || reply?.code === 'preview') && !framed && <Link to="/login" className="mt-5 inline-flex min-h-11 items-center rounded-lg bg-brand-600 px-5 text-sm font-semibold text-white hover:bg-brand-700">Sign in</Link>}
        </div>
      )}
    </main>
  );
}
