// Recommended audiences: data for the Recommended tab (D-054 increment 6, sql/144).
import { supabase } from './supabase';
import { resolveRecipes, type RecipeContext, type RecipeReady, type RecipeStat } from './audience-recipes';

export type RecommendationState = { recipe_key: string; status: 'dismissed' | 'created'; audience_id: string | null };

/** This workspace's event roles (sql/141) and whether purchase history exists. */
export async function fetchRecipeContext(tenantId: string, environment: string): Promise<RecipeContext> {
  const [{ data: roles }, { count }] = await Promise.all([
    supabase.from('audience_semantic_roles').select('role, event_type').eq('tenant_id', tenantId).eq('environment', environment),
    supabase.from('customer_metrics').select('customer_id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId).eq('environment', environment).gt('orders', 0),
  ]);
  const ctx: RecipeContext = { history: (count ?? 0) > 0 };
  for (const r of (roles ?? []) as { role: string; event_type: string }[]) {
    if (r.role === 'purchase' || r.role === 'add_to_cart' || r.role === 'product_viewed' || r.role === 'refund') ctx[r.role] = r.event_type;
  }
  return ctx;
}

export type RecipeStats = { totalProfiles: number; hasMetrics: boolean; items: RecipeStat[] };

/** Count every ready recipe in one call (with ₹ spent by those customers when purchase history exists). */
export async function fetchRecipeStats(tenantId: string, environment: string, ready: RecipeReady[]): Promise<RecipeStats> {
  const items: RecipeStat[] = [];
  let totalProfiles = 0;
  let hasMetrics = false;
  for (let i = 0; i < ready.length; i += 40) {
    const { data, error } = await supabase.rpc('audience_recommend_stats', {
      p_tenant_id: tenantId,
      p_environment: environment,
      p_defs: ready.slice(i, i + 40).map((r) => ({ key: r.recipe.key, definition: { filter: r.filter, schema_slug: 'customer' } })),
    });
    if (error) throw new Error(error.message);
    const d = data as { total_profiles: number; has_metrics: boolean; items: RecipeStat[] };
    totalProfiles = Number(d.total_profiles ?? 0);
    hasMetrics = Boolean(d.has_metrics);
    items.push(...(d.items ?? []).map((x) => ({ ...x, count: Number(x.count ?? 0), revenue: x.revenue == null ? null : Number(x.revenue) })));
  }
  return { totalProfiles, hasMetrics, items };
}

export async function fetchRecommendationState(tenantId: string, environment: string): Promise<RecommendationState[]> {
  const { data } = await supabase.from('audience_recommendation_state').select('recipe_key, status, audience_id')
    .eq('tenant_id', tenantId).eq('environment', environment);
  return (data ?? []) as RecommendationState[];
}

export async function setRecommendationState(
  tenantId: string, environment: string, recipeKey: string, status: 'dismissed' | 'created' | null, audienceId?: string,
): Promise<void> {
  const { error } = await supabase.rpc('audience_recommendation_set', {
    p_tenant_id: tenantId, p_environment: environment, p_recipe_key: recipeKey, p_status: status, p_audience_id: audienceId ?? null,
  });
  if (error) throw new Error(error.message);
}

export { resolveRecipes };
