import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { getServiceClient, corsHeaders, jsonResponse, errorResponse } from '../_shared/supabase.ts';
import { clientIp, rateLimited, tooLarge } from '../_shared/ingest-auth.ts';

// The web app at a store's counter (D-079). Staff are not signed in: the secret key of the store's link is the credential.
// The workspace is found from the key inside the database (sql/205, only its hash is stored), never from the request.
// A key can do two things: read the store's name, and use a voucher that is allowed in stores.
const text = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : '');

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  if (tooLarge(req, 4 * 1024)) return errorResponse('Payload too large', 413);
  if (rateLimited(`store-redeem:${clientIp(req)}`, 60)) return errorResponse('Too many requests. Wait a minute.', 429);

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const key = text(body?.key, 100);
  if (!body || !/^[0-9a-f]{64}$/.test(key)) return errorResponse('This link does not work', 401);

  const db = getServiceClient();
  if (body.action === 'open') {
    const { data, error } = await db.rpc('store_open', { p_key: key });
    if (error) { console.error('store_open failed', error.message); return errorResponse('Something went wrong. Try again.', 500); }
    return data ? jsonResponse(data) : errorResponse('This link does not work', 401);
  }
  if (body.action === 'redeem') {
    const amount = body.amount === null || body.amount === undefined || body.amount === '' ? null : Number(body.amount);
    if (amount !== null && !Number.isFinite(amount)) return errorResponse('The order amount is not a number', 400);
    const { data, error } = await db.rpc('store_redeem', { p_key: key, p_code: text(body.code, 64), p_order_ref: text(body.order, 100), p_cart_value: amount });
    if (error) { console.error('store_redeem failed', error.message); return errorResponse('Something went wrong. Try again.', 500); }
    return jsonResponse(data);
  }
  return errorResponse('Unknown action', 400);
});
