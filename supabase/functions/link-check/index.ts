// "Check links" of the Email Studio. The work is in handler.ts.
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { authenticateUser } from '../_shared/auth.ts';
import { assertPublicHttpUrl } from '../_shared/net-guard.ts';
import { createLinkHandler } from './handler.ts';

serve(createLinkHandler({
  signedIn: async (req) => { try { await authenticateUser(req); return true; } catch { return false; } },
  allowed: assertPublicHttpUrl,
  fetch: (...a) => fetch(...a),
  now: () => Date.now(),
}));
