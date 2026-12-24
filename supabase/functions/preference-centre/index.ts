// Unsubscribe page, preference centre and one-click unsubscribe. The work is in handler.ts; this file connects it to Supabase.
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { getServiceClient } from '../_shared/supabase.ts';
import { authenticateUser } from '../_shared/auth.ts';
import { createPreferenceHandler } from './handler.ts';

const db = getServiceClient();

serve(createPreferenceHandler({
  rpc: async (name, args) => await db.rpc(name, args),
  asUser: async (req) => {
    try {
      const user = await authenticateUser(req);
      return async (name, args) => await user.db.rpc(name, args);
    } catch { return null; }
  },
  now: () => Date.now(),
}));
