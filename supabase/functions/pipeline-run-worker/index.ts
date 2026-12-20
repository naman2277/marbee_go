// Pipeline run worker (Phase B) — turns a queued data_job_run into a real
// execution: validate -> topological plan -> per-node executors -> node runs,
// structured logs, checkpoints, final status + stats.
//
//   POST /functions/v1/pipeline-run-worker  { "run_id": "<uuid>" }
//
// Auth: the service role key, or a Supabase user JWT whose account belongs to
// the run's tenant. Claims the run with a compare-and-set on status='queued'
// so concurrent invocations are idempotent.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { buildPlan, parseGraph, unreachedNodes, heldPaths, type GNode } from './graph.ts';
import { assertSafeUrl, getExecutor, gzip, profileRows, WaitError, type Dataset, type ExecContext } from './executors.ts';
import { queueDownstreamRuns } from './workflow-chain.ts';
import { GateError, SkipError } from './campaign-send.ts';
import { cronNext, scheduleNext, scheduleToCron } from './cron.ts';

/** Shown in every run's log so a deploy can be checked (bump with each worker change). */
const WORKER_BUILD = '2026-12-20.join-2';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const ROW_CAP = 50_000;
const MAX_NODES = 200;
const LEASE_SECONDS = 900;
const MAX_RUN_MS = 15 * 60 * 1000;
const NODE_TIMEOUT_MS = 3 * 60 * 1000;

function service(): SupabaseClient {
  return createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The cron sweep calls with the service_role JWT stored in Vault. On some projects the function's own
 * SUPABASE_SERVICE_ROLE_KEY is a different string (e.g. new-style API keys), so an exact match fails.
 * Fallback: the token must claim role=service_role AND the database must accept it for a function only
 * service_role may execute (PostgREST verifies the signature, so a forged token fails).
 */
async function isVerifiedServiceToken(token: string): Promise<boolean> {
  try {
    const part = token.split('.')[1] ?? '';
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const claims = JSON.parse(atob(b64)) as { role?: string };
    if (claims.role !== 'service_role') return false;
    const probe = createClient(Deno.env.get('SUPABASE_URL') ?? '', token, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    // tenant_is_active is EXECUTE-granted to service_role only (sql/91).
    const { error } = await probe.rpc('tenant_is_active', { p_tenant_id: '00000000-0000-0000-0000-000000000000' });
    return !error;
  } catch {
    return false;
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabase = service();
  const auth = (req.headers.get('authorization') ?? '').replace('Bearer ', '').trim();
  const isService = Boolean(auth) &&
    (auth === (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '__none__') || await isVerifiedServiceToken(auth));

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Body must be valid JSON' }, 400);
  }
  const runId = String(body.run_id ?? '');
  if (!runId) return json({ error: 'run_id is required' }, 422);

  // Load the run + parent job. '*' so optional columns (send_authorization: sql/101, paused_node_id: sql/106)
  // are simply absent when their script has not been run yet.
  const { data: run } = await supabase.from('data_job_runs').select('*').eq('id', runId).maybeSingle();
  if (!run) return json({ error: 'run not found' }, 404);

  if (!isService) {
    const { data: user } = await supabase.auth.getUser(auth);
    const uid = user?.user?.id;
    if (!uid) return json({ error: 'Unauthorized' }, 401);
    const { data: member } = await supabase
      .from('tenant_users')
      .select('tenant_id')
      .eq('user_id', uid)
      .eq('tenant_id', run.tenant_id)
      .eq('status', 'active')   // disabled members must not start runs
      .maybeSingle();
    if (!member) return json({ error: 'Forbidden' }, 403);
  }

  // TD-12: a suspended workspace's runs are held (left queued, not claimed) and continue
  // automatically if it is reactivated. Fails closed if the check itself errors.
  const { data: tenantActive, error: tenantErr } = await supabase.rpc('tenant_is_active', { p_tenant_id: run.tenant_id });
  if (tenantErr || tenantActive !== true) {
    if (tenantErr) console.error('pipeline-run-worker: tenant check failed', tenantErr.message);
    return json({ skipped: true, reason: tenantErr ? 'workspace check unavailable' : 'workspace suspended' }, tenantErr ? 503 : 409);
  }

  // Claim a queued run, or recover one whose worker lease has expired.
  const { data: claimedRows, error: claimError } = await supabase.rpc('claim_pipeline_run', {
    p_run_id: runId,
    p_lease_seconds: LEASE_SECONDS,
  });
  if (claimError) return json({ error: `Unable to claim run: ${claimError.message}` }, 503);
  const claimed = Array.isArray(claimedRows) ? claimedRows[0] : claimedRows;
  if (!claimed) {
    return json({ skipped: true, reason: `run is '${run.status}', not 'queued'` });
  }

  const startedAt = Date.now();
  const startedIso = new Date(startedAt).toISOString();
  const workerToken = String(claimed.worker_token);
  const deadlineAt = new Date(Math.min(
    Date.now() + MAX_RUN_MS,
    new Date(claimed.deadline_at ?? Date.now() + LEASE_SECONDS * 1000).getTime(),
  ));
  const touch = async (progress?: Record<string, unknown>) => {
    if (Date.now() >= deadlineAt.getTime()) throw new Error('Pipeline run exceeded its execution deadline');
    const { data, error } = await supabase.rpc('touch_pipeline_run', {
      p_run_id: runId,
      p_worker_token: workerToken,
      p_progress: progress ?? null,
    });
    if (error || data !== true) throw new Error('Pipeline worker lease is no longer active');
  };
  const log = (level: 'debug' | 'info' | 'warn' | 'error', message: string, nodeId?: string, context?: unknown) =>
    supabase
      .from('data_job_run_logs')
      .insert({ run_id: runId, node_id: nodeId ?? null, level, message, context: context ?? null })
      .then(() => {});

  // Recurring schedules (TD-37 / D-043): enqueue_due_pipeline_runs clears next_run_at and the database cannot
  // parse cron, so the worker sets the next fire time as soon as a scheduled run starts; a failed run never
  // stops the schedule. An enabled Schedule step is the source of truth (timezone, start/end date, once);
  // otherwise the job's own schedule_cron + schedule_tz. cron.ts is an exact copy of apps/web/src/lib/cron.ts.
  if (run.trigger_source === 'schedule') {
    const { data: sched } = await supabase.from('data_jobs').select('schedule_cron, schedule_enabled, schedule_tz, workflow_json').eq('id', run.job_id).maybeSingle();
    let next: Date | null = null;
    if (sched && sched.schedule_enabled !== false) {
      const step = parseGraph(sched.workflow_json).nodes.find((n) => n.type === 'trigger_schedule' && !n.disabled);
      if (step) {
        try { next = scheduleNext(scheduleToCron(step.config), new Date(), new Date()); }
        catch (e) { await log('warn', `Schedule not renewed: ${e instanceof Error ? e.message : e}`, step.id); }
      } else if (sched.schedule_cron) {
        next = cronNext(String(sched.schedule_cron), new Date(), String(sched.schedule_tz || 'UTC'));
      }
    }
    if (next) await supabase.from('data_jobs').update({ next_run_at: next.toISOString() }).eq('id', run.job_id).is('next_run_at', null);
    else await log('info', 'No further scheduled runs');
  }

  try {
  // Resolve the graph — pinned version snapshot, else the live job.
  let graphSource: unknown = null;
  if (run.version_id) {
    const { data: version } = await supabase
      .from('data_job_versions')
      .select('snapshot')
      .eq('id', run.version_id)
      .maybeSingle();
    graphSource = (version?.snapshot as { graph?: unknown } | null)?.graph ?? null;
  }
  if (!graphSource) {
    const { data: job } = await supabase.from('data_jobs').select('workflow_json').eq('id', run.job_id).maybeSingle();
    graphSource = job?.workflow_json ?? null;
  }

  const graph = parseGraph(graphSource);
  const plan = buildPlan(graph);

  // run-until-node: drop everything after the chosen node from the plan.
  if (run.until_node_id) {
    const idx = plan.order.indexOf(String(run.until_node_id));
    if (idx >= 0) plan.order = plan.order.slice(0, idx + 1);
  }

  await supabase
    .from('data_job_runs')
    .update({
      plan: {
        order: plan.order,
        node_count: graph.nodes.length,
        errors: plan.errors,
        until_node_id: run.until_node_id ?? null,
      },
    })
    .eq('id', runId)
    .eq('status', 'running')
    .eq('worker_token', workerToken);

  if (plan.errors.length || graph.nodes.length > MAX_NODES) {
    const errors = graph.nodes.length > MAX_NODES ? [`Too many nodes (${graph.nodes.length} > ${MAX_NODES})`] : plan.errors;
    await log('error', `Validation failed: ${errors.join('; ')}`);
    await supabase
      .from('data_job_runs')
      .update({
        status: 'failed',
        completed_at: new Date().toISOString(),
        error_log: errors.map((e) => ({ reason: 'validation', message: e })),
      })
      .eq('id', runId)
      .eq('status', 'running')
      .eq('worker_token', workerToken);
    return json({ status: 'failed', errors });
  }

  for (const w of plan.warnings) await log('warn', w);

  // Resume after Pause (sql/106): continue from the step the run paused at, with what earlier steps produced.
  const pausedAt = run.paused_node_id ? String(run.paused_node_id) : '';
  const statePath = `${run.tenant_id}/${runId}/pause-state.json`;   // derived here, never read from the row
  type PauseState = {
    outputs: Record<string, { default: Dataset; branches: Record<string, Dataset> }>;
    done: string[];
    per_node: Array<Record<string, unknown>>;
    processed: number;
    total_failed: number;
    /** Steps set to pause that held their path; Resume runs all of them. */
    held?: string[];
  };
  let restored: PauseState | null = null;
  if (pausedAt) {
    const { data: blob, error: dlErr } = await supabase.storage.from('data-artifacts').download(statePath);
    if (dlErr || !blob) throw new Error(`Cannot resume: the saved state of this run is missing (${dlErr?.message ?? 'not found'})`);
    restored = JSON.parse(await blob.text()) as PauseState;
    await supabase.from('data_job_runs').update({ paused_node_id: null, paused_at: null, pause_reason: null })
      .eq('id', runId).eq('worker_token', workerToken);
    await log('info', `Resumed at '${graph.nodes.find((n) => n.id === pausedAt)?.label ?? pausedAt}' · ${restored.done.length} step(s) already done`, pausedAt);
  }

  // Resume support: if this run was previously waiting, skip nodes before the waiting node.
  const isResume = Boolean(body.resume);
  const resumeFromNodeId = isResume ? (run.stats as Record<string, unknown>)?.waiting_node_id as string | undefined : undefined;

  if (resumeFromNodeId) {
    const idx = plan.order.indexOf(resumeFromNodeId);
    if (idx > 0) plan.order = plan.order.slice(idx);
    await log('info', `Resuming run from node '${resumeFromNodeId}' · ${plan.order.length} node(s) remaining`);
  } else if (!restored) {
    await log('info', `Run started · ${graph.nodes.length} node(s) · mode ${run.run_mode} · worker ${WORKER_BUILD}`);
  }

  const noWrites = run.run_mode === 'dry_run' || run.run_mode === 'preview';
  const ctx: ExecContext = {
    supabase,
    tenantId: run.tenant_id,
    environment: run.environment,
    runId,
    runStartedAt: startedIso,
    rowCap: run.run_mode === 'preview' ? 500 : ROW_CAP,
    triggerPayload: run.trigger_payload ? run.trigger_payload as Record<string, unknown> : undefined,
    graph,
    run: {
      jobId: String(run.job_id),
      runMode: String(run.run_mode),
      sendAuthorization: ((run as Record<string, unknown>).send_authorization ?? null) as { kind?: string } | null,
    },
    log,
  };

  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  /** Stored outputs keep rows only: the per-link `streams` are rebuilt for each step and would double the pause state. */
  const bare = (d: Dataset): Dataset => ({ rows: d.rows, truncated: d.truncated });
  const outputs = new Map<string, { default: Dataset; branches: Record<string, Dataset> }>();
  const perNode: Array<Record<string, unknown>> = [];

  // Show data (D-037): after each step succeeds, keep the first SAMPLE_ROWS rows it produced so the builder can
  // show them, also while a later step waits or is paused. One file per step of the workflow, overwritten by
  // the next run, so storage stays bounded. Reading is limited to the tenant's own folder by sql/116.
  // Best effort: a failed upload never fails the run.
  const SAMPLE_ROWS = 200;
  const saveStepSample = async (nodeId: string, out: Dataset, branches: Record<string, Dataset>) => {
    if (run.run_mode === 'dry_run') return;
    try {
      const sample = {
        run_id: runId,
        node_id: nodeId,
        captured_at: new Date().toISOString(),
        default: { rows: out.rows.slice(0, SAMPLE_ROWS), total: out.rows.length },
        branches: Object.fromEntries(Object.entries(branches).map(([k, d]) => [k, { rows: d.rows.slice(0, SAMPLE_ROWS), total: d.rows.length }])),
      };
      const safeNode = nodeId.replace(/[^A-Za-z0-9_-]/g, '_');
      const folder = `${run.tenant_id}/samples/${run.job_id}`;
      // All rows (Show Data "Load all"): only when the step produced more than the sample holds. One gzip file per
      // step, overwritten by the next run, so storage stays bounded (rows are already capped by the steps).
      const more = out.rows.length > SAMPLE_ROWS || Object.values(branches).some((d) => d.rows.length > SAMPLE_ROWS);
      if (more) {
        const all = {
          run_id: runId,
          node_id: nodeId,
          default: { rows: out.rows },
          branches: Object.fromEntries(Object.entries(branches).map(([k, d]) => [k, { rows: d.rows }])),
        };
        await supabase.storage
          .from('data-artifacts')
          .upload(`${folder}/${safeNode}.all.gz`, new Blob([await gzip(JSON.stringify(all))], { type: 'application/gzip' }), { upsert: true, contentType: 'application/gzip' });
      }
      await supabase.storage
        .from('data-artifacts')
        .upload(`${folder}/${safeNode}.json`, new Blob([JSON.stringify({ ...sample, has_all: more })], { type: 'application/json' }), { upsert: true, contentType: 'application/json' });
    } catch { /* best effort */ }
  };

  let runFailed = false;
  // Why the run failed (shown as the run's reason): one entry per failed step.
  const runErrors: Array<{ reason: string; message: string; node_id: string }> = [];
  let canceled = false;
  let totalFailed = 0;
  let processed = 0;
  const done = new Set<string>();
  if (restored) {
    for (const [k, v] of Object.entries(restored.outputs ?? {})) outputs.set(k, v);
    restored.done.forEach((d) => done.add(d));
    perNode.push(...(restored.per_node ?? []));
    processed = Number(restored.processed ?? 0);
    totalFailed = Number(restored.total_failed ?? 0);
  }

  // Disabled steps end their branch: they and the steps only they lead to are not run.
  const unreached = unreachedNodes(graph, plan.order);
  // A step set to pause holds only its own path: the steps after it wait with it (a merge waits for all its
  // inputs), every other path keeps running. The run parks once nothing else can run. Resume runs the held steps.
  const released = new Set<string>(restored?.held ?? (pausedAt ? [pausedAt] : []));
  const { held, waiting } = heldPaths(graph, plan.order, released, unreached);
  const endedSteps = new Map<string, string>();

  /** Save what the run has produced so far and park it before `nodeId`. */
  const park = async (nodeId: string, reason: 'requested' | 'step', heldSteps: string[] = []) => {
    const pending = new Set(plan.order.filter((id) => !done.has(id)));
    const keep: PauseState['outputs'] = {};
    for (const [src, val] of outputs) {
      if ((plan.bySource.get(src) ?? []).some((e) => pending.has(e.target))) keep[src] = val;
    }
    const heldAll = [...new Set([nodeId, ...heldSteps])];
    const state: PauseState = { outputs: keep, done: [...done], per_node: perNode, processed, total_failed: totalFailed, held: heldAll };
    const { error: upErr } = await supabase.storage
      .from('data-artifacts')
      .upload(statePath, new Blob([JSON.stringify(state)], { type: 'application/json' }), { upsert: true, contentType: 'application/json' });
    if (upErr) throw new Error(`Could not save the run state to pause it: ${upErr.message}`);
    const label = nodeById.get(nodeId)?.label ?? nodeId;
    const { data: parked } = await supabase.rpc('park_pipeline_run', {
      p_run_id: runId,
      p_worker_token: workerToken,
      p_node_id: nodeId,
      p_reason: reason,
      p_stats: { per_node: perNode, paused_before: label, paused_nodes: heldAll, duration_ms: Date.now() - startedAt },
    });
    if (parked !== true) throw new Error('Pipeline worker lease is no longer active');
    await supabase.from('data_job_node_runs').upsert(
      heldAll.map((id) => ({ run_id: runId, node_id: id, node_type: nodeById.get(id)?.type ?? '', node_label: nodeById.get(id)?.label ?? id, worker_token: workerToken, state: 'queued', attempt: 0 })),
      { onConflict: 'run_id,node_id' },
    );
    const names = heldAll.map((id) => `'${nodeById.get(id)?.label ?? id}'`).join(', ');
    await log('info', reason === 'requested' ? `Paused before '${label}'. Press Resume to continue.`
      : heldAll.length > 1 ? `Paused: ${heldAll.length} paths wait at ${names} (set to pause). Every other path ran. Press Resume to run them.`
      : `Paused before '${label}' (this step is set to pause). Every other path ran. Press Resume to run it.`, nodeId);
    return json({ status: 'paused', paused_node: nodeId });
  };

  for (const nodeId of plan.order) {
    const node = nodeById.get(nodeId) as GNode;
    if (done.has(nodeId)) continue;   // finished before a pause

    // Stop / Pause are checked between steps (a running step always finishes first).
    const { data: cur } = await supabase
      .from('data_job_runs')
      .select('*')
      .eq('id', runId)
      .maybeSingle();
    if (cur?.status === 'canceled') {
      canceled = true;
      await log('warn', `Stopped before '${node.label}'`, nodeId);
      await supabase
        .from('data_job_runs')
        .update({
          completed_at: new Date().toISOString(),
          records_processed: processed,
          records_failed: totalFailed,
          stats: { duration_ms: Date.now() - startedAt, nodes: plan.order.length, per_node: perNode, stopped_before: node.label },
        })
        .eq('id', runId)
        .eq('status', 'canceled');
      break;
    }
    if (!unreached.has(nodeId)) {
      if ((cur as Record<string, unknown> | null)?.pause_requested_at) return await park(nodeId, 'requested', held);
      // A held step and the steps after it wait; the other paths keep running.
      if (waiting.has(nodeId)) {
        if (held.includes(nodeId)) await log('info', `'${node.label}' is set to pause: this path waits here, the other paths keep running`, nodeId);
        continue;
      }
    }
    await touch({ current_node_id: nodeId, current_node_index: plan.order.indexOf(nodeId) });

    // Gather inputs from incoming edges.
    const incoming = plan.byTarget.get(nodeId) ?? [];
    const inRows: Dataset['rows'] = [];
    const streams: Dataset['rows'][] = [];
    const streamSources: string[] = [];
    let truncated = false;
    for (const e of incoming) {
      const prod = outputs.get(e.source);
      if (!prod) continue;
      const ds = e.sourceHandle ? prod.branches[e.sourceHandle] ?? prod.default : prod.default;
      inRows.push(...ds.rows);
      streams.push(ds.rows);
      streamSources.push(`${e.source}:${e.sourceHandle ?? ''}`);
      truncated = truncated || ds.truncated;
    }
    const input: Dataset = { rows: inRows, truncated, streams, streamSources };

    const startNode = Date.now();
    await supabase.from('data_job_node_runs').upsert(
      {
        run_id: runId,
        node_id: nodeId,
        node_type: node.type,
        node_label: node.label,
        worker_token: workerToken,
        state: 'running',
        attempt: 1,
        records_in: input.rows.length,
        started_at: new Date().toISOString(),
      },
      { onConflict: 'run_id,node_id' },
    );

    if (unreached.has(nodeId)) {
      await supabase
        .from('data_job_node_runs')
        .update({ state: 'skipped', records_out: 0, completed_at: new Date().toISOString() })
        .eq('run_id', runId)
        .eq('node_id', nodeId)
        .eq('worker_token', workerToken);
      const cut = unreached.get(nodeId) ?? '';
      await log('info', node.disabled ? `'${node.label}' is disabled: the workflow ends here on this path`
        : cut.startsWith('ended:') ? `'${node.label}' not run: '${cut.slice(6)}' found no records and is set to end the workflow`
        : `'${node.label}' not run: it comes after the disabled step '${cut}'`, nodeId);
      perNode.push({ node_id: nodeId, type: node.type, state: 'skipped', ms: 0 });
      done.add(nodeId);
      continue;
    }

    const executor = getExecutor(node.type);

    if (!executor) {
      outputs.set(nodeId, { default: bare(input), branches: {} });
      await supabase
        .from('data_job_node_runs')
        .update({ state: 'skipped', records_out: input.rows.length, completed_at: new Date().toISOString() })
        .eq('run_id', runId)
        .eq('node_id', nodeId)
        .eq('worker_token', workerToken);
      await log('warn', `No executor for '${node.type}' — input passed through`, nodeId);
      perNode.push({ node_id: nodeId, type: node.type, state: 'skipped', ms: 0 });
      done.add(nodeId);
      continue;
    }

    // dry_run / preview: don't touch destinations.
    // Send steps (action_*) and webhooks never fire in a dry run: those runs only count the audience.
    if (noWrites && (node.type === 'target' || node.type === 'target_export' || node.type === 'target_webhook' || node.type.startsWith('action_'))) {
      outputs.set(nodeId, { default: bare(input), branches: {} });
      await supabase
        .from('data_job_node_runs')
        .update({ state: 'skipped', records_out: input.rows.length, completed_at: new Date().toISOString() })
        .eq('run_id', runId)
        .eq('node_id', nodeId);
      await log('info', `${run.run_mode} — skipped write node '${node.label}'`, nodeId);
      perNode.push({ node_id: nodeId, type: node.type, state: 'skipped', ms: 0 });
      done.add(nodeId);
      continue;
    }

    let attempt = 0;
    let ok = false;
    let lastErr = '';
    while (attempt < 3 && !ok) {
      attempt++;
      try {
        const res = await Promise.race([
          executor(ctx, node, input),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Node '${node.label}' timed out after ${NODE_TIMEOUT_MS}ms`)), NODE_TIMEOUT_MS)),
        ]);
        outputs.set(nodeId, { default: bare(res.out), branches: res.branches ?? {} });
        await saveStepSample(nodeId, res.out, res.branches ?? {});
        if (node.type.startsWith('target') || node.type.startsWith('action_')) processed += res.recordsOut;
        totalFailed += res.recordsFailed;
        await supabase
          .from('data_job_node_runs')
          .update({
            state: 'succeeded',
            attempt,
            records_in: res.recordsIn,
            records_out: res.recordsOut,
            records_failed: res.recordsFailed,
            // branch_counts: rows on each named output (e.g. unique / duplicates), shown on the canvas links (D-037).
            checkpoint: {
              done: true,
              ...(res.checkpoint ?? {}),
              ...(res.branches && Object.keys(res.branches).length
                ? { branch_counts: Object.fromEntries(Object.entries(res.branches).map(([k, d]) => [k, d.rows.length])) }
                : {}),
            },
            completed_at: new Date().toISOString(),
          })
          .eq('run_id', runId)
          .eq('node_id', nodeId)
          .eq('worker_token', workerToken);
        perNode.push({ node_id: nodeId, type: node.type, state: 'succeeded', ms: Date.now() - startNode, out: res.recordsOut });
        ok = true;
        // A step that ends its path (Read Schema: no records + End workflow) cuts off what only it leads to.
        if (res.checkpoint?.end_path === true) {
          endedSteps.set(nodeId, node.label);
          for (const [k, v] of unreachedNodes(graph, plan.order, endedSteps)) if (!unreached.has(k)) unreached.set(k, v);
        }
      } catch (e) {
        if (e instanceof WaitError) {
          await log('info', `Node '${node.label}' is waiting: ${e.message}`, nodeId);
          perNode.push({ node_id: nodeId, type: node.type, state: 'waiting', ms: Date.now() - startNode });
          // Run transitions to 'waiting' — the resume sweep will re-invoke the worker later.
          const durationMs = Date.now() - startedAt;
          await supabase
            .from('data_job_runs')
            .update({
              status: 'waiting',
              stats: { duration_ms: durationMs, nodes: plan.order.length, per_node: perNode, waiting_node_id: nodeId },
            })
            .eq('id', runId)
            .eq('status', 'running')
            .eq('worker_token', workerToken);
          return json({ status: 'waiting', waiting_node: nodeId, duration_ms: durationMs });
        }
        if (e instanceof SkipError) {
          // Not sent, by rule (no authorisation, campaign paused…). The run carries on; nothing counts as sent.
          outputs.set(nodeId, { default: bare(input), branches: {} });
          await supabase
            .from('data_job_node_runs')
            .update({ state: 'skipped', records_out: 0, error: { message: e.message }, completed_at: new Date().toISOString() })
            .eq('run_id', runId)
            .eq('node_id', nodeId)
            .eq('worker_token', workerToken);
          await log('warn', e.message, nodeId);
          perNode.push({ node_id: nodeId, type: node.type, state: 'skipped', ms: Date.now() - startNode });
          ok = true;
          break;
        }
        lastErr = e instanceof Error ? e.message : String(e);
        if (e instanceof GateError) break; // retrying cannot fix a missing approval
        if (attempt < 3) {
          await supabase.from('data_job_node_runs').update({ state: 'retrying', attempt }).eq('run_id', runId).eq('node_id', nodeId).eq('worker_token', workerToken);
          await log('warn', `Node '${node.label}' failed (attempt ${attempt}): ${lastErr} — retrying`, nodeId);
          await sleep(500 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
        }
      }
    }

    if (!ok) {
      runFailed = true;
      runErrors.push({ reason: 'step', message: `${node.label}: ${lastErr}`, node_id: nodeId });
      await supabase
        .from('data_job_node_runs')
        .update({ state: 'failed', error: { message: lastErr }, completed_at: new Date().toISOString() })
        .eq('run_id', runId)
        .eq('node_id', nodeId)
        .eq('worker_token', workerToken);
      await log('error', `Node '${node.label}' failed: ${lastErr}`, nodeId);
      perNode.push({ node_id: nodeId, type: node.type, state: 'failed', ms: Date.now() - startNode });
      break;
    }
    done.add(nodeId);
  }

  // Steps set to pause held their paths and everything else has run: park the run before them.
  if (held.length && !runFailed && !canceled) return await park(held[0], 'step', held);

  // Preview mode: snapshot the last executed node's rows + column profile so
  // the UI can show real sample data for that node.
  if (run.run_mode === 'preview' && !runFailed && !canceled) {
    const lastId = plan.order[plan.order.length - 1];
    const prod = lastId ? outputs.get(lastId) : undefined;
    const sample = (prod?.default.rows ?? []).slice(0, 200);
    if (sample.length || lastId) {
      const path = `${run.tenant_id}/${runId}/preview.json`;
      await supabase.storage
        .from('data-artifacts')
        .upload(path, new Blob([JSON.stringify(sample)]), { upsert: true, contentType: 'application/json' })
        .catch(() => {});
      await supabase.from('data_job_run_artifacts').upsert({
        run_id: runId,
        node_id: lastId ?? null,
        kind: 'preview',
        storage_bucket: 'data-artifacts',
        storage_path: path,
        content_type: 'application/json',
        byte_size: JSON.stringify(sample).length,
        row_count: sample.length,
        idempotency_key: `${runId}:${lastId ?? 'none'}:preview`,
        meta: { profile: profileRows(sample), node_label: nodeById.get(lastId ?? '')?.label ?? null },
        expires_at: new Date(Date.now() + 864e5).toISOString(),
      }, { onConflict: 'idempotency_key' });
      await log('info', `Preview captured — ${sample.length} sample row(s) from '${nodeById.get(lastId ?? '')?.label ?? lastId}'`, lastId);
    }
  }

  const status = canceled ? 'canceled' : runFailed ? 'failed' : totalFailed > 0 ? 'partial' : 'succeeded';
  const durationMs = Date.now() - startedAt;
  await supabase
    .from('data_job_runs')
    .update({
      status,
      completed_at: new Date().toISOString(),
      records_processed: processed,
      records_failed: totalFailed,
      stats: { duration_ms: durationMs, nodes: plan.order.length, per_node: perNode },
      ...(runErrors.length ? { error_log: runErrors } : {}),
    })
    .eq('id', runId)
    .eq('status', 'running')
    .eq('worker_token', workerToken);
  await log(status === 'succeeded' ? 'info' : status === 'failed' ? 'error' : 'warn', `Run ${status} · ${processed} written · ${totalFailed} failed · ${durationMs}ms`);

  const { data: jobRow } = await supabase.from('data_jobs').select('name, alert_config').eq('id', run.job_id).maybeSingle();

  // Workflow Finished triggers (D-048): start the workflows that follow this one. Never changes this run's result.
  await queueDownstreamRuns(supabase, {
    jobId: String(run.job_id), jobName: String(jobRow?.name ?? ''), runId, tenantId: String(run.tenant_id),
    environment: String(run.environment), status, runMode: String(run.run_mode), recordsProcessed: processed,
    recordsFailed: totalFailed, triggerPayload: run.trigger_payload,
  }, (level, msg) => log(level, msg), async (id) => {
    await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/pipeline-run-worker`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}` },
      body: JSON.stringify({ run_id: id }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => {}); // the queue sweep starts it within ~2 minutes if this kick doesn't land
  });

  // Alerting hooks (D13): POST to the pipeline's webhook when the outcome matches.
  try {
    const ac = (jobRow?.alert_config ?? {}) as { on?: string[]; webhook?: string };
    if (ac.webhook && Array.isArray(ac.on) && ac.on.includes(status)) {
      // SSRF guard (D-048): this URL is workspace-supplied too.
      await assertSafeUrl(ac.webhook);
      await fetch(ac.webhook, {
        redirect: 'manual',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pipeline: jobRow?.name,
          run_id: runId,
          status,
          records_processed: processed,
          records_failed: totalFailed,
          duration_ms: durationMs,
          at: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => {});
    }
  } catch (e) {
    // Best-effort, but say why it wasn't sent (e.g. the URL is internal).
    await log('warn', `Run alert not sent: ${e instanceof Error ? e.message : e}`);
  }

  return json({ status, records_processed: processed, records_failed: totalFailed, duration_ms: durationMs });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await supabase
      .from('data_job_runs')
      .update({
        status: 'failed',
        completed_at: new Date().toISOString(),
        error_log: [{ reason: 'worker', message }],
      })
      .eq('id', runId)
      .eq('status', 'running')
      .eq('worker_token', workerToken);
    await supabase.from('data_job_run_logs').insert({
      run_id: runId,
      level: 'error',
      message: `Worker failed: ${message}`,
      context: { worker_attempt: claimed.worker_attempt ?? null },
    });
    return json({ status: 'failed', error: message }, 500);
  }
});
