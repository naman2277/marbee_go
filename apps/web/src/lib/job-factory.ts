/**
 * Monitoring › Job Factory addresses. Every link to the module or to a run goes through
 * these helpers so the old /data/runs and /data/schedules paths never come back.
 */
export type JobFactoryTab = 'jobs' | 'runs' | 'schedules';

export const JOB_FACTORY_TAB_LABEL: Record<JobFactoryTab, string> = {
  jobs: 'Jobs',
  runs: 'Runs',
  schedules: 'Schedules',
};

/** Reads ?tab=; unknown or old values (e.g. "workflows") fall back to Jobs. */
export function jobFactoryTab(raw: string | null): JobFactoryTab {
  return raw === 'runs' || raw === 'schedules' ? raw : 'jobs';
}

export function jobFactoryHref(tab: JobFactoryTab, extra?: Record<string, string>): string {
  return `/monitoring?${new URLSearchParams({ tab, ...(extra ?? {}) }).toString()}`;
}

export function runHref(runId: string): string {
  return `/monitoring/runs/${encodeURIComponent(runId)}`;
}

/** Router state a list passes to a detail page so its back arrow returns to the list, not the workflow editor. */
export function fromHere(path: string, label: string): { jfFrom: string; jfLabel: string } {
  return { jfFrom: path, jfLabel: label };
}

/** Back target from router state; only same-app Monitoring paths are trusted. */
export function backTarget(state: unknown): { to: string; title: string } | null {
  const s = state as { jfFrom?: unknown; jfLabel?: unknown } | null;
  if (!s || typeof s.jfFrom !== 'string' || !s.jfFrom.startsWith('/monitoring')) return null;
  return { to: s.jfFrom, title: `Back to ${typeof s.jfLabel === 'string' ? s.jfLabel : 'Job Factory'}` };
}
