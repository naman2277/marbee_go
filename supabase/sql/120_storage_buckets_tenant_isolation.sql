-- =============================================================================
-- MARBEE — 120 · Storage buckets isolated per workspace (TD-40, D-051)
-- SECURITY FIX. Run after 119. Safe to run more than once. Needs the app change from the same PR
-- (workflow sample files and avatars now upload into the workspace folder) — deploy the app first or
-- together, otherwise those two uploads fail until it is deployed.
--
-- Problem (verified in sql/04, sql/15, sql/16): the policies on four buckets checked ONLY the bucket id,
-- so any signed-in user of ANY workspace could:
--   • assets        (private) read, upload and delete every workspace's library files (drafts included);
--   • form-uploads  (private) read, overwrite and delete every workspace's uploaded files (FOR ALL);
--   • cdn-public    (public)  upload and delete every workspace's published images; anyone, even signed
--                             out, could LIST every workspace's files through the storage API;
--   • landing-pages (public)  upload into any workspace's folder; anyone could list every object.
--
-- Fix (same rule as data-artifacts in sql/116 and files in sql/119): a signed-in user can only read,
-- upload, overwrite or delete objects whose FIRST folder is one of their workspaces:
--   (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t)
-- Every browser upload path starts with the tenant id (checked for this change: lib/assets.ts library
-- upload + publish copy, lib/form-ai.ts and lib/form-design.ts banners, and — fixed in this PR —
-- DataJobDetailPage sample files and lib/profile.ts avatars). Edge functions use the service role,
-- which ignores these policies.
--
-- Public reads that stay, and why:
--   • cdn-public and landing-pages stay PUBLIC buckets. Published asset images, form banners, avatars and
--     landing-page media are served from their /storage/v1/object/public/... URL. Supabase serves public
--     bucket objects by URL without checking storage.objects policies, so those links keep working for
--     everyone (customers' browsers, emails, published landing pages).
--   • What goes away is the blanket SELECT policy for everyone. It was not needed for public URLs; it only
--     let anyone LIST or search every workspace's object names through the storage API.
--   • assets and form-uploads stay private (no public read at all).
--
-- Existing objects:
--   • assets / cdn-public library files and banners already live under <tenant_id>/... — no change.
--   • form-uploads objects under workflow-samples/<job>/... (old trigger-tester sample files) become
--     unreachable from the browser. They were only used for the tester's preview; re-upload to test again.
--   • cdn-public avatars under avatars/<user>/... keep displaying (public URL); the browser can no longer
--     overwrite or delete them (it never did). New avatars go to <tenant_id>/avatars/<user>/....
--   • The check below counts objects outside any workspace folder, so you can see how many there are.
--
-- Also: cdn-public, form-uploads and landing-pages get a workspace-scoped UPDATE policy. Uploads with
-- upsert (publishing an asset again, avatars, sample files) need it to replace an existing object.
--
-- Rollback (re-opens the hole — only if something breaks and you need time to fix it):
--   DROP POLICY IF EXISTS "assets_tenant_read"          ON storage.objects;
--   DROP POLICY IF EXISTS "assets_tenant_insert"        ON storage.objects;
--   DROP POLICY IF EXISTS "assets_tenant_update"        ON storage.objects;
--   DROP POLICY IF EXISTS "assets_tenant_delete"        ON storage.objects;
--   DROP POLICY IF EXISTS "form_uploads_tenant_read"    ON storage.objects;
--   DROP POLICY IF EXISTS "form_uploads_tenant_insert"  ON storage.objects;
--   DROP POLICY IF EXISTS "form_uploads_tenant_update"  ON storage.objects;
--   DROP POLICY IF EXISTS "form_uploads_tenant_delete"  ON storage.objects;
--   DROP POLICY IF EXISTS "cdn_public_tenant_read"      ON storage.objects;
--   DROP POLICY IF EXISTS "cdn_public_tenant_insert"    ON storage.objects;
--   DROP POLICY IF EXISTS "cdn_public_tenant_update"    ON storage.objects;
--   DROP POLICY IF EXISTS "cdn_public_tenant_delete"    ON storage.objects;
--   DROP POLICY IF EXISTS "landing_pages_tenant_read"   ON storage.objects;
--   DROP POLICY IF EXISTS "landing_pages_tenant_insert" ON storage.objects;
--   DROP POLICY IF EXISTS "landing_pages_tenant_update" ON storage.objects;
--   DROP POLICY IF EXISTS "landing_pages_tenant_delete" ON storage.objects;
--   CREATE POLICY "assets_tenant_upload" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'assets');
--   CREATE POLICY "assets_auth_read"     ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'assets');
--   CREATE POLICY "assets_tenant_delete" ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'assets');
--   CREATE POLICY "form_uploads_auth"    ON storage.objects FOR ALL    TO authenticated USING (bucket_id = 'form-uploads');
--   CREATE POLICY "cdn_public_read"        ON storage.objects FOR SELECT USING (bucket_id = 'cdn-public');
--   CREATE POLICY "cdn_public_auth_upload" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'cdn-public');
--   CREATE POLICY "cdn_public_auth_delete" ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'cdn-public');
--   CREATE POLICY "landing_pages_public_read" ON storage.objects FOR SELECT USING (bucket_id = 'landing-pages');
--   CREATE POLICY "landing_pages_auth_write"  ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'landing-pages');
-- The app change (tenant-prefixed sample/avatar paths) works with the old policies too; no need to revert it.
-- =============================================================================

-- ---- Drop the bucket-id-only policies (sql/04, sql/15, sql/16) and any earlier run of this script ----
DROP POLICY IF EXISTS "assets_tenant_upload"        ON storage.objects;
DROP POLICY IF EXISTS "assets_public_read"          ON storage.objects;
DROP POLICY IF EXISTS "assets_auth_read"            ON storage.objects;
DROP POLICY IF EXISTS "assets_tenant_delete"        ON storage.objects;
DROP POLICY IF EXISTS "assets_tenant_read"          ON storage.objects;
DROP POLICY IF EXISTS "assets_tenant_insert"        ON storage.objects;
DROP POLICY IF EXISTS "assets_tenant_update"        ON storage.objects;

DROP POLICY IF EXISTS "form_uploads_auth"           ON storage.objects;
DROP POLICY IF EXISTS "form_uploads_tenant_read"    ON storage.objects;
DROP POLICY IF EXISTS "form_uploads_tenant_insert"  ON storage.objects;
DROP POLICY IF EXISTS "form_uploads_tenant_update"  ON storage.objects;
DROP POLICY IF EXISTS "form_uploads_tenant_delete"  ON storage.objects;

DROP POLICY IF EXISTS "cdn_public_read"             ON storage.objects;
DROP POLICY IF EXISTS "cdn_public_auth_upload"      ON storage.objects;
DROP POLICY IF EXISTS "cdn_public_auth_delete"      ON storage.objects;
DROP POLICY IF EXISTS "cdn_public_tenant_read"      ON storage.objects;
DROP POLICY IF EXISTS "cdn_public_tenant_insert"    ON storage.objects;
DROP POLICY IF EXISTS "cdn_public_tenant_update"    ON storage.objects;
DROP POLICY IF EXISTS "cdn_public_tenant_delete"    ON storage.objects;

DROP POLICY IF EXISTS "landing_pages_public_read"   ON storage.objects;
DROP POLICY IF EXISTS "landing_pages_auth_write"    ON storage.objects;
DROP POLICY IF EXISTS "landing_pages_tenant_read"   ON storage.objects;
DROP POLICY IF EXISTS "landing_pages_tenant_insert" ON storage.objects;
DROP POLICY IF EXISTS "landing_pages_tenant_update" ON storage.objects;
DROP POLICY IF EXISTS "landing_pages_tenant_delete" ON storage.objects;

-- ---- assets (private asset library) -------------------------------------------------------------
CREATE POLICY "assets_tenant_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'assets'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "assets_tenant_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'assets'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "assets_tenant_update" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'assets'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t))
  WITH CHECK (bucket_id = 'assets'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "assets_tenant_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'assets'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));

-- ---- form-uploads (private) ---------------------------------------------------------------------
CREATE POLICY "form_uploads_tenant_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'form-uploads'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "form_uploads_tenant_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'form-uploads'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "form_uploads_tenant_update" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'form-uploads'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t))
  WITH CHECK (bucket_id = 'form-uploads'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "form_uploads_tenant_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'form-uploads'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));

-- ---- cdn-public (public bucket: served by URL; only signed-in management is policed) ------------
CREATE POLICY "cdn_public_tenant_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'cdn-public'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "cdn_public_tenant_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'cdn-public'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "cdn_public_tenant_update" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'cdn-public'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t))
  WITH CHECK (bucket_id = 'cdn-public'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "cdn_public_tenant_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'cdn-public'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));

-- ---- landing-pages (public bucket: served by URL; no app code writes here today) ----------------
CREATE POLICY "landing_pages_tenant_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'landing-pages'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "landing_pages_tenant_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'landing-pages'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "landing_pages_tenant_update" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'landing-pages'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t))
  WITH CHECK (bucket_id = 'landing-pages'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "landing_pages_tenant_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'landing-pages'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));

-- ---- Check (one row) ------------------------------------------------------------------------------
SELECT
  (SELECT count(*) FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND (coalesce(qual, '') || coalesce(with_check, '')) ~ '''(assets|form-uploads|cdn-public|landing-pages)''')
                                                                                   AS bucket_policies,     -- 16
  (SELECT count(*) FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND (coalesce(qual, '') || coalesce(with_check, '')) ~ '''(assets|form-uploads|cdn-public|landing-pages)'''
      AND (coalesce(qual, '') || coalesce(with_check, '')) NOT LIKE '%user_tenant_ids%')
                                                                                   AS unscoped_policies,   -- 0
  (SELECT count(*) FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND (coalesce(qual, '') || coalesce(with_check, '')) ~ '''(assets|form-uploads|cdn-public|landing-pages)'''
      AND NOT roles @> ARRAY['authenticated']::name[])
                                                                                   AS anon_policies,       -- 0
  (SELECT jsonb_object_agg(bucket_id, n) FROM (
     SELECT o.bucket_id, count(*) AS n FROM storage.objects o
      WHERE o.bucket_id IN ('assets', 'form-uploads', 'cdn-public', 'landing-pages')
        AND NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id::text = (storage.foldername(o.name))[1])
      GROUP BY o.bucket_id) x)                                                     AS objects_outside_workspaces; -- info only: old sample files / avatars (null = none)
