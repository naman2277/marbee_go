import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, Lock, Plus, Sparkles, Users, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui';
import { formatAudienceCount } from '@/lib/audiences';
import {
  CHANNEL_LABEL, formatInr, rankRecipes, resolveRecipes, writtenRows,
  type AudienceRecipe, type RecipeGoal,
} from '@/lib/audience-recipes';
import {
  fetchRecipeContext, fetchRecipeStats, fetchRecommendationState, setRecommendationState,
} from '@/lib/audience-recommend';
import type { FilterRoot } from '@/lib/schema-filters';
import { cn } from '@/lib/utils';

export type RecommendedPick = { key: string; name: string; description: string; filter: FilterRoot };

const GOAL_STYLE: Record<RecipeGoal, string> = {
  'Win back': 'bg-amber-50 text-amber-700 border-amber-200',
  Retain: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Grow: 'bg-sky-50 text-sky-700 border-sky-200',
  Convert: 'bg-violet-50 text-violet-700 border-violet-200',
  Reach: 'bg-slate-50 text-slate-600 border-slate-200',
};

/**
 * Recommended tab: ready audiences for this brand, filled in with its own events, counted on the server
 * (with ₹ spent by those customers when purchase history exists). One click creates the audience.
 */
export function AudienceRecommendedTab({
  tenantId,
  environment,
  onCreate,
  creatingName,
}: {
  tenantId: string;
  environment: string;
  onCreate: (pick: RecommendedPick) => void;
  creatingName?: string | null;
}) {
  const qc = useQueryClient();
  const ctxQ = useQuery({
    queryKey: ['audience-recipe-context', tenantId, environment],
    queryFn: () => fetchRecipeContext(tenantId, environment),
    enabled: Boolean(tenantId),
    staleTime: 5 * 60_000,
  });
  const resolved = useMemo(() => (ctxQ.data ? resolveRecipes(ctxQ.data) : null), [ctxQ.data]);
  const statsQ = useQuery({
    queryKey: ['audience-recipe-stats', tenantId, environment, resolved?.ready.map((r) => r.recipe.key).join(',')],
    queryFn: () => fetchRecipeStats(tenantId, environment, resolved!.ready),
    enabled: Boolean(resolved?.ready.length),
    staleTime: 5 * 60_000,
  });
  const stateQ = useQuery({
    queryKey: ['audience-recommendation-state', tenantId, environment],
    queryFn: () => fetchRecommendationState(tenantId, environment),
    enabled: Boolean(tenantId),
  });
  const dismiss = useMutation({
    mutationFn: (key: string) => setRecommendationState(tenantId, environment, key, 'dismissed'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['audience-recommendation-state', tenantId, environment] }),
  });
  const restore = useMutation({
    mutationFn: async () => {
      for (const s of stateQ.data ?? []) {
        if (s.status === 'dismissed') await setRecommendationState(tenantId, environment, s.recipe_key, null);
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['audience-recommendation-state', tenantId, environment] }),
  });

  const state = useMemo(() => new Map((stateQ.data ?? []).map((s) => [s.recipe_key, s])), [stateQ.data]);
  const cards = useMemo(
    () => (resolved && statsQ.data ? rankRecipes(resolved.ready, statsQ.data.items, statsQ.data.totalProfiles) : []),
    [resolved, statsQ.data],
  );
  const visible = cards.filter((c) => state.get(c.recipe.key)?.status !== 'dismissed');
  const dismissedCount = cards.length - visible.length;
  const quiet = resolved && statsQ.data ? resolved.ready.length - cards.length : 0;
  const lockedNeeds = useMemo(() => {
    const words = new Set<string>();
    for (const l of resolved?.locked ?? []) l.missing.forEach((m) => words.add(m));
    return [...words];
  }, [resolved]);

  const loading = ctxQ.isLoading || (Boolean(resolved?.ready.length) && statsQ.isLoading);

  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500">
        Ready audiences picked for your store from your own events and purchase history. Sizes are counted on all
        your profiles; the ₹ figure is what those customers have spent with you. Create one in a click.
      </p>

      {loading && (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking your data…
        </div>
      )}
      {statsQ.isError && (
        <p className="text-xs text-amber-700">Could not count the recommendations: {(statsQ.error as Error).message}</p>
      )}

      {!loading && (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map(({ recipe, filter, stat }) => {
            const created = state.get(recipe.key);
            return (
              <RecipeCard
                key={recipe.key}
                recipe={recipe}
                lines={writtenRows(filter)}
                size={formatAudienceCount(stat.count ?? 0, stat.exact ?? true)}
                value={stat.revenue ? formatInr(stat.revenue) : null}
                createdAudienceId={created?.status === 'created' ? created.audience_id : null}
                creating={creatingName === recipe.name}
                busy={Boolean(creatingName)}
                onCreate={() => onCreate({ key: recipe.key, name: recipe.name, description: recipe.description, filter })}
                onDismiss={() => dismiss.mutate(recipe.key)}
              />
            );
          })}
        </div>
      )}

      {!loading && resolved && statsQ.data && !visible.length && (
        <p className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500">
          No recommendations match anyone yet. They appear as your customer and event data grows.
        </p>
      )}

      {!loading && (lockedNeeds.length > 0 || quiet > 0 || dismissedCount > 0) && (
        <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs text-slate-600">
          {lockedNeeds.length > 0 && (
            <p className="flex items-start gap-1.5">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>
                {resolved!.locked.length} more recommendation{resolved!.locked.length === 1 ? '' : 's'} unlock when
                Marbee sees {lockedNeeds.join(', ')}.{' '}
                <Link to="/data/connectors" className="font-medium text-brand-600 hover:underline">Connect your store</Link>
              </span>
            </p>
          )}
          {quiet > 0 && (
            <p>{quiet} other recipe{quiet === 1 ? '' : 's'} match nobody (or nearly everyone) right now, so they are hidden.</p>
          )}
          {dismissedCount > 0 && (
            <p>
              {dismissedCount} dismissed.{' '}
              <button type="button" onClick={() => restore.mutate()} className="font-medium text-brand-600 hover:underline">
                Show them again
              </button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function RecipeCard({
  recipe, lines, size, value, createdAudienceId, creating, busy, onCreate, onDismiss,
}: {
  recipe: AudienceRecipe;
  lines: string[];
  size: string;
  value: string | null;
  createdAudienceId: string | null;
  creating: boolean;
  busy: boolean;
  onCreate: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs space-y-4">
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
              <Sparkles className="h-4 w-4" />
            </div>
            <span className={cn('rounded-full border px-2 py-0.5 text-[10px] font-semibold', GOAL_STYLE[recipe.goal])}>
              {recipe.goal}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-50 border border-slate-200 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-slate-700">
              <Users className="h-3.5 w-3.5 text-slate-400" />
              {size}
            </span>
            <button
              type="button"
              onClick={onDismiss}
              title="Dismiss"
              aria-label={`Dismiss ${recipe.name}`}
              className="rounded-md p-1 text-slate-300 hover:bg-slate-100 hover:text-slate-500"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{recipe.name}</h3>
          <p className="mt-1 text-xs text-slate-500">{recipe.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {value && (
            <span className="rounded-full bg-emerald-50 border border-emerald-100 px-2 py-0.5 font-semibold text-emerald-700">
              {value} spent
            </span>
          )}
          <span className="rounded-full bg-slate-50 border border-slate-200 px-2 py-0.5 text-slate-600">
            Suggested: {CHANNEL_LABEL[recipe.channel]}
          </span>
        </div>
        <div className="rounded-xl bg-slate-50/80 border border-slate-100 p-3">
          <p className="text-[11px] font-semibold text-slate-500">Conditions</p>
          <ol className="mt-1.5 space-y-1 text-xs text-slate-700">
            {lines.map((line, j) => (
              <li key={j}>{line}</li>
            ))}
          </ol>
        </div>
      </div>
      {createdAudienceId ? (
        <Link
          to={`/customers/audiences/${createdAudienceId}`}
          className="inline-flex w-full items-center justify-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <ExternalLink className="mr-1.5 h-3.5 w-3.5" /> Created · Open audience
        </Link>
      ) : (
        <Button onClick={onCreate} disabled={busy} className="w-full bg-brand-600 hover:bg-brand-700 text-white text-xs">
          {creating ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}
          Create audience
        </Button>
      )}
    </div>
  );
}
