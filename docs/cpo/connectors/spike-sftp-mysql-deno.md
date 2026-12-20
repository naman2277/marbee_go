# Spike — SFTP and MySQL from Supabase Edge Functions (D-060 ruling c)

Date 2026-12-21 · Status: **NOT RUN — needs one deploy on dev** (Deno is not installed on the build machine, and
installing a runtime was not cleared). Nothing below is verified unless marked so.

## Question
Can the SFTP and Postgres/MySQL connectors run inside Supabase Edge Functions (Deno), or do they need a
non-Supabase runtime (which needs its own decision-log entry)?

## What we know
| Item | Status |
|---|---|
| Edge functions can open outbound TCP (`Deno.connect`, node:net compat) except SMTP ports 25/587 | assumption (Supabase docs, not tested by us) |
| Postgres from edge functions (`npm:postgres` / deno-postgres) | assumption, widely used pattern; the Database connector's Postgres half depends on it |
| `npm:ssh2` (SFTP) on Deno node-compat: pure-JS path works only if the server offers ciphers/KEX Deno's `node:crypto` implements (aes-ctr/gcm, curve25519/ecdh, ed25519/rsa host keys) | **unknown** — this is what the spike tests |
| `npm:mysql2` on Deno node-compat (caching_sha2_password needs RSA/TLS via node:crypto) | **unknown** — spike tests it |
| Connector logic (pattern matching, partial-file safety, host-key pinning, ledger, atomic push) is transport-independent and passes its 10-case fixture suite | **verified** (SF-01..10) |

## How to run it (founder, ~3 minutes, dev only)
1. Dashboard → Edge Functions → create `connector-spike`, paste `supabase/web-deploy/connector-spike.ts`, **Enforce JWT OFF** (the service key is checked in code).
2. Call it once with the service-role key (never share the key in chat):
   ```powershell
   $k = Read-Host "service role key"; Invoke-RestMethod -Method Post -Uri https://uqffhyaftlwetqigfenp.supabase.co/functions/v1/connector-spike -Headers @{ Authorization = "Bearer $k" } | ConvertTo-Json -Depth 5
   ```
3. Paste the JSON result (it contains only public demo-server output) to the CTO, then delete the function.

The probes only reach fixed public demo servers (test.rebex.net SFTP demo, ensembldb.ensembl.org public MySQL);
no tenant input, no secrets.

## Decision tree (recommendation)
- **Both ok** → SFTP + MySQL run in `connector-worker` with an `npm:ssh2` / `npm:mysql2` transport. ₹0.
- **SFTP fails, MySQL ok** (most likely failure: cipher/KEX support) → SFTP runs on a tiny Node worker
  (Fly.io / Render free–₹400/month) that pulls jobs from the same `connector_jobs` queue with the worker key.
  Needs a new decision-log entry before building. Until then SFTP stays "fixture-only".
- **Both fail** → same Node worker hosts both. Same entry, same cost range.
- Interim for customers either way: S3 / Google Drive connectors (HTTP, run on edge today) cover most
  "drop a file daily" needs.
