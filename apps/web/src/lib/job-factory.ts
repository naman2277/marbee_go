/**
 * Monitoring › Job Factory addresses. Every link to the module or to a run goes through
 * these helpers so the old /data/runs and /data/schedules paths never come back.
 */
export function jobFactoryHref(tab: 'workflows' | 'runs' | 'schedules', extra?: Record<string, string>): string {
  return `/monitoring?${new URLSearchParams({ tab, ...(extra ?? {}) }).toString()}`;
}

export function runHref(runId: string): string {
  return `/monitoring/runs/${encodeURIComponent(runId)}`;
}
