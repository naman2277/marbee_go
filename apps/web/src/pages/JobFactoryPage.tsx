import { Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { Activity, Clock, Workflow } from 'lucide-react';
import { PageHeader } from '@/components/ui';
import { cn } from '@/lib/utils';
import { runHref } from '@/lib/job-factory';
import { MonitoringJobsPage } from '@/pages/MonitoringJobsPage';
import { JobCenterPage } from '@/pages/JobCenterPage';
import { SchedulesPage } from '@/pages/SchedulesPage';

/**
 * Monitoring › Job Factory — one place for everything that runs:
 *  - Workflows: each workflow's run health (was Monitoring › Jobs)
 *  - Runs:      every connector / workflow run (was Data › Job Center)
 *  - Schedules: every cron-triggered workflow (was Data › Schedules)
 */
type JobFactoryTab = 'workflows' | 'runs' | 'schedules';

const TABS: { key: JobFactoryTab; label: string; icon: typeof Activity }[] = [
  { key: 'workflows', label: 'Workflows', icon: Workflow },
  { key: 'runs', label: 'Runs', icon: Activity },
  { key: 'schedules', label: 'Schedules', icon: Clock },
];

export function JobFactoryPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const tab: JobFactoryTab = raw === 'runs' || raw === 'schedules' ? raw : 'workflows';

  return (
    <div className="space-y-4">
      <PageHeader
        title="Job Factory"
        description="Everything that runs, in one place: workflow health, every run, and every schedule."
      />
      <div role="tablist" aria-label="Job Factory" className="flex gap-1 border-b border-slate-200">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              // Switching tabs drops the other tabs' filters (q/source belong to Runs only).
              onClick={() => setParams({ tab: t.key }, { replace: true })}
              className={cn(
                '-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium',
                active ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800',
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {t.label}
            </button>
          );
        })}
      </div>
      <div role="tabpanel">
        {tab === 'workflows' && <MonitoringJobsPage embedded />}
        {tab === 'runs' && <JobCenterPage embedded />}
        {tab === 'schedules' && <SchedulesPage embedded />}
      </div>
    </div>
  );
}

/** Old addresses (/data/runs, /data/schedules, /monitoring/jobs) keep working: forward with their filters. */
export function JobFactoryRedirect({ tab }: { tab: JobFactoryTab }) {
  const { search } = useLocation();
  const p = new URLSearchParams(search);
  p.set('tab', tab);
  return <Navigate to={`/monitoring?${p.toString()}`} replace />;
}

export function RunDetailRedirect() {
  const { runId } = useParams();
  return <Navigate to={runHref(runId ?? '')} replace />;
}
