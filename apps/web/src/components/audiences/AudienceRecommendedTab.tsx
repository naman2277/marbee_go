import { useQueries } from '@tanstack/react-query';
import { Loader2, Plus, Sparkles, Users } from 'lucide-react';
import { Button } from '@/components/ui';
import {
  AUDIENCE_TEMPLATES,
  filterRootFromRules,
  formatAudienceCount,
  previewAudienceOnServer,
} from '@/lib/audiences';

type Template = (typeof AUDIENCE_TEMPLATES)[number];

const OPERATOR_WORDS: Record<string, string> = {
  contains: 'contains',
  not_contains: 'does not contain',
  equals: 'is',
  not_equals: 'is not',
  starts_with: 'starts with',
  ends_with: 'ends with',
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
};

function fieldWords(field: string): string {
  return field.replace(/^is_/, '').replace(/_/g, ' ').replace(/\b7d\b/, '(7 days)').replace(/\b30d\b/, '(30 days)');
}

/** The template's rules as plain sentences: "Country is IN", "and Status is active". */
function writtenConditions(t: Template): string[] {
  return t.rules.map((r, i) => {
    const join = i === 0 ? '' : `${(r as { join?: string }).join === 'or' ? 'or' : 'and'} `;
    const op = OPERATOR_WORDS[r.operator] ?? r.operator;
    const value = r.operator === 'is_empty' || r.operator === 'is_not_empty' ? '' : ` ${r.value === 'true' ? 'yes' : r.value === 'false' ? 'no' : r.value}`;
    const text = `${join}${fieldWords(r.field)} ${op}${value}`;
    return text.charAt(0).toUpperCase() + text.slice(1);
  });
}

/**
 * Recommended tab: ready audiences with their conditions written out and their real size
 * from the server engine. One click creates the audience.
 */
export function AudienceRecommendedTab({
  tenantId,
  environment,
  onCreate,
  creatingName,
}: {
  tenantId: string;
  environment: string;
  onCreate: (template: Template) => void;
  creatingName?: string | null;
}) {
  const sizes = useQueries({
    queries: AUDIENCE_TEMPLATES.map((t) => ({
      queryKey: ['audience-template-size', tenantId, environment, t.name],
      queryFn: () =>
        previewAudienceOnServer(
          tenantId,
          environment,
          { filter: filterRootFromRules(t.rules), schema_slug: t.schema_slug },
          { sampleSize: 0, includeReach: false },
        ),
      staleTime: 5 * 60_000,
      enabled: Boolean(tenantId),
    })),
  });

  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500">
        Ready audiences built from your customer data. Sizes are counted on all your profiles. Review the
        conditions and create one in a click.
      </p>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {AUDIENCE_TEMPLATES.map((t, i) => {
          const q = sizes[i];
          const res = q?.data;
          const creating = creatingName === t.name;
          return (
            <div
              key={t.name}
              className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs space-y-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                    <Sparkles className="h-4 w-4" />
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-50 border border-slate-200 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-slate-700">
                    <Users className="h-3.5 w-3.5 text-slate-400" />
                    {q?.isLoading
                      ? '…'
                      : res?.ok
                        ? formatAudienceCount(res.count, res.exact)
                        : '—'}
                  </span>
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">{t.name}</h3>
                  <p className="mt-1 text-xs text-slate-500">{t.description}</p>
                </div>
                <div className="rounded-xl bg-slate-50/80 border border-slate-100 p-3">
                  <p className="text-[11px] font-semibold text-slate-500">Conditions</p>
                  <ol className="mt-1.5 space-y-1 text-xs text-slate-700">
                    {writtenConditions(t).map((line, j) => (
                      <li key={j}>{line}</li>
                    ))}
                  </ol>
                </div>
                {res && !res.ok && (
                  <p className="text-[11px] text-amber-700">{res.error.message}</p>
                )}
              </div>
              <Button
                onClick={() => onCreate(t)}
                disabled={Boolean(creatingName)}
                className="w-full bg-brand-600 hover:bg-brand-700 text-white text-xs"
              >
                {creating ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}
                Create audience
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
