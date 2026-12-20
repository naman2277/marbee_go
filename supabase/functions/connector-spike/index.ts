// D-060 ruling (c) spike — DEV ONLY, delete after the result is recorded. Proves (or disproves) that the Supabase
// edge runtime can open outbound SSH/SFTP and MySQL connections with npm packages, before SFTP/MySQL connectors ship.
// Service-role callers only. Targets are fixed public demo servers (no tenant input, no secrets):
//   SFTP  test.rebex.net:22  demo / password  (public read-only demo)
//   MySQL ensembldb.ensembl.org:3306  anonymous  (public read-only genome DB)
//   Postgres: not needed — the project already connects to Postgres from edge functions.
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { isServiceCaller } from '../_shared/tenant-guard.ts';

async function timed<T>(label: string, fn: () => Promise<T>): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  try {
    const detail = await Promise.race([fn(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout 20s')), 20_000))]);
    return { label, ok: true, ms: Date.now() - t0, detail };
  } catch (e) {
    return { label, ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
  }
}

async function sftpProbe(): Promise<unknown> {
  const { Client } = await import('npm:ssh2@1.16.0');
  return await new Promise((resolve, reject) => {
    const conn = new Client();
    conn.on('ready', () => {
      conn.sftp((err: Error | undefined, sftp: { readdir: (p: string, cb: (e: Error | undefined, l: Array<{ filename: string }>) => void) => void }) => {
        if (err) { conn.end(); return reject(err); }
        sftp.readdir('/', (e, list) => { conn.end(); if (e) reject(e); else resolve({ files: list.slice(0, 5).map((f) => f.filename) }); });
      });
    }).on('error', reject).connect({ host: 'test.rebex.net', port: 22, username: 'demo', password: 'password', readyTimeout: 15_000 });
  });
}

async function mysqlProbe(): Promise<unknown> {
  const mysql = await import('npm:mysql2@3.11.0/promise');
  const c = await mysql.createConnection({ host: 'ensembldb.ensembl.org', port: 3306, user: 'anonymous', connectTimeout: 15_000 });
  try {
    const [rows] = await c.query('SELECT VERSION() AS v');
    return rows;
  } finally { await c.end(); }
}

serve(async (req) => {
  if (!isServiceCaller(req)) return new Response('Unauthorized', { status: 401 });
  const results = [await timed('sftp (npm:ssh2)', sftpProbe), await timed('mysql (npm:mysql2)', mysqlProbe)];
  return new Response(JSON.stringify({ results }, null, 2), { headers: { 'content-type': 'application/json' } });
});
