import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { EmptyState } from '@/components/ui';
import { ErrorState } from '@/components/loyalty/kit';
import { FormStudio } from '@/components/forms/studio/FormStudio';
import type { StudioView } from '@/components/forms/studio/StudioTopBar';
import { HtmlFormMappingTab } from '@/components/forms/HtmlFormMappingTab';
import { FormSubmissionsPanel } from '@/components/forms/FormSubmissionsPanel';
import { FormEmbedPanel } from '@/components/forms/FormEmbedPanel';
import { fetchFormById, formNameProblem, saveForm, updateForm, type MarbeeForm } from '@/lib/forms';
import { DEFAULT_HTML_TEMPLATE } from '@/lib/form-templates';
import { fetchSchemasWithFields } from '@/lib/fetch-schemas';
import { useTenantScope } from '@/contexts/AuthContext';
import { usePermission } from '@/hooks/usePermission';

const VIEWS: StudioView[] = ['build', 'settings', 'share', 'responses'];

export function FormDetailPage() {
  const { id } = useParams<{ id: string }>(), [params, setParams] = useSearchParams();
  const { tenantId, environment } = useTenantScope(), client = useQueryClient(), canEdit = usePermission('content.manage');
  const { data: form, isLoading, error, refetch } = useQuery({ queryKey: ['form', id], queryFn: () => fetchFormById(id!), enabled: Boolean(id) });
  const { data: schemas } = useQuery({ queryKey: ['schemas', tenantId, environment], queryFn: () => fetchSchemasWithFields(tenantId, environment) });
  const options = schemas?.filter((s) => s.table_name && (s.is_system || s.status === 'published')).map((s) => ({ slug: s.slug, name: s.name, schema_fields: s.schema_fields as Array<{ name: string; field_type: string }> })) ?? [];
  const refresh = () => { void client.invalidateQueries({ queryKey: ['form', id] }); void client.invalidateQueries({ queryKey: ['forms', tenantId, environment] }); };

  if (isLoading) return <div role="status" className="flex h-[calc(100vh-4rem)] items-center justify-center gap-2 text-sm text-slate-600"><Loader2 className="h-5 w-5 animate-spin text-brand-600" aria-hidden />Loading the form…</div>;
  if (error) return <div className="mx-auto max-w-lg p-8"><ErrorState error={error} onRetry={() => void refetch()} /></div>;
  if (!form) return <EmptyState title="Form not found" description="It was deleted, or it belongs to another workspace." action={<Link to="/content/forms" className="text-sm font-semibold text-brand-700 hover:underline">Back to forms</Link>} />;

  const wanted = params.get('tab') as StudioView, view = VIEWS.includes(wanted) ? wanted : 'build';
  const html = (f: MarbeeForm) => f.settings.html_content ?? DEFAULT_HTML_TEMPLATE.replace('{{form_title}}', () => f.name).replace('{{form_description}}', () => f.settings.description ?? '');
  return (
    <FormStudio
      key={form.id} form={form} tenantId={form.tenant_id} environment={form.environment} fullScreen canEdit={canEdit}
      view={view} onViewChange={(v) => setParams(v === 'build' ? {} : { tab: v }, { replace: true })}
      onSave={async (draft, status, seen) => {
        const r = await saveForm(form.id, draft, status, seen);
        if (r.form) client.setQueryData(['form', id], r.form);
        if (r.conflict) void refetch(); else refresh();
        return r;
      }}
      onReload={() => void refetch()}
      onRename={async (name) => { const taken = await formNameProblem(form.tenant_id, form.environment, name, form.id); if (taken) return taken; const r = await updateForm(form.id, { name }); if (r.form) client.setQueryData(['form', id], r.form); refresh(); return r.error; }}
      mappingContent={(f) => <HtmlFormMappingTab form={{ ...f, schema_mapping: form.schema_mapping }} html={html(f)} schemas={options} isHtmlMode={f.settings.build_mode === 'html'} onSaved={refresh} />}
      embedContent={<FormEmbedPanel form={form} tenantId={form.tenant_id} environment={form.environment} />}
      responsesContent={<FormSubmissionsPanel form={form} />}
    />
  );
}
