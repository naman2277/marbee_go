// A page can replace the top bar's breadcrumb (e.g. a campaign's workflow shows Campaigns › Campaign › Workflow
// instead of Data › Pipelines › <id>). Keyed by pathname so a stale override never shows on another page.
import { useSyncExternalStore } from 'react';

export type Crumb = { label: string; path?: string };
type Override = { path: string; crumbs: Crumb[] } | null;

let current: Override = null;
const listeners = new Set<() => void>();

export function setBreadcrumbOverride(next: Override) {
  current = next;
  listeners.forEach((l) => l());
}

export function useBreadcrumbOverride(): Override {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => current,
    () => null,
  );
}
