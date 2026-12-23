// Public forms: open, human check, file upload, submit. The work is in handler.ts; this file connects it to Supabase.
// Settings (all optional): FORM_CHALLENGE_SECRET, a long random text. Without it the signing key is derived from the service key.
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { getServiceClient } from '../_shared/supabase.ts';
import { loadVariablePlaintext } from '../_shared/global-vars.ts';
import { encryptFieldsWithKey } from '../_shared/field-crypto.ts';
import { createFormHandler } from './handler.ts';

const db = getServiceClient();
const bucket = () => db.storage.from('form-files');

serve(createFormHandler({
  rpc: async (name, args) => await db.rpc(name, args),
  variable: (tenantId, environment, name) => loadVariablePlaintext(db, tenantId, environment, name, 'forms'),
  encrypt: encryptFieldsWithKey,
  store: {
    put: async (path, bytes, mime) => (await bucket().upload(path, bytes, { contentType: mime, upsert: false })).error?.message ?? null,
    remove: async (paths) => (await bucket().remove(paths)).error?.message ?? null,
  },
  isMember: async (req, tenantId) => {
    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!token) return false;
    const { data } = await db.auth.getUser(token);
    if (!data?.user) return false;
    const { data: row } = await db.from('tenant_users').select('user_id').eq('tenant_id', tenantId).eq('user_id', data.user.id).eq('status', 'active').maybeSingle();
    return Boolean(row);
  },
  secret: `form:${Deno.env.get('FORM_CHALLENGE_SECRET') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
  fetch: (...a) => fetch(...a),
  now: () => Date.now(),
  later: (p) => {
    const safe = p.catch((e) => console.error('form-submit later', e instanceof Error ? e.message : e));
    const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
    rt?.waitUntil?.(safe);
  },
}));
