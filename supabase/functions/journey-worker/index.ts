// journey-worker — runs the journey steps that call the internet: webhook, AI Generate, AI Classify, Best offer
// (sql/181, D-072). Everything else in a journey happens inside the database.
//
// Called ONLY by journey__kick_worker() (pg_cron, every minute) with the service key kept in Vault as
// pipeline_worker_key: the same key and address as pipeline-run-worker, so there is no new secret.
// Tasks are claimed with a 5-minute lease (SKIP LOCKED): several calls at once never take the same task.
//
// Deploy with "Enforce JWT Verification" OFF (the key is checked in code).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { getServiceClient, jsonResponse, errorResponse } from '../_shared/supabase.ts';
import { isServiceCaller } from '../_shared/tenant-guard.ts';
import { getExecutor } from '../pipeline-run-worker/executors.ts';
import { runTask, type Task } from './run-task.ts';

const BATCH = 10;
const MAX_TASKS = 80;
const BUDGET_MS = 45_000;

/** The key in Vault can be a service_role JWT while this function's own key is a new-style one. The token must claim
 *  service_role AND the database must accept it for a function only service_role may run (a forged token fails). */
async function isServiceToken(req: Request): Promise<boolean> {
  if (isServiceCaller(req)) return true;
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  try {
    const part = (token.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/');
    if (JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '='))).role !== 'service_role') return false;
    const probe = createClient(Deno.env.get('SUPABASE_URL') ?? '', token, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
    const { error } = await probe.rpc('tenant_is_active', { p_tenant_id: '00000000-0000-0000-0000-000000000000' });
    return !error;
  } catch {
    return false;
  }
}

serve(async (req) => {
  if (req.method !== 'POST') return errorResponse('Use POST', 405);
  if (!(await isServiceToken(req))) return errorResponse('Unauthorized', 401);

  const db = getServiceClient();
  const started = Date.now();
  let done = 0, failed = 0, again = 0;
  while (done + failed + again < MAX_TASKS && Date.now() - started < BUDGET_MS) {
    const { data, error } = await db.rpc('journey_tasks_claim', { p_limit: BATCH, p_lease_seconds: 300 });
    if (error) {
      console.error('journey_tasks_claim failed', error.message);
      return errorResponse('Could not read journey tasks', 500);
    }
    const tasks = (data ?? []) as Task[];
    if (!tasks.length) break;
    await Promise.all(tasks.map(async (task) => {
      const r = await runTask(task, db, getExecutor as never);
      const { error: saveError } = await db.rpc('journey_task_complete', {
        p_id: task.id, p_token: task.token, p_out: r.out, p_vars: r.vars, p_error: r.error, p_retry: r.retry,
      });
      // Not saved: the lease runs out and the task is tried again with the same Idempotency-Key.
      if (saveError) console.error('journey_task_complete failed', task.id, saveError.message);
      if (r.retry) again++; else if (r.out === 'failed') failed++; else done++;
    }));
  }
  return jsonResponse({ done, failed, retry: again });
});
