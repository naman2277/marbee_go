-- 162 · Connectors app list (D-063). Re-runnable. Run after 161.
-- Adds Gmail, Google Ads and Slack to the catalogue. Data-only change to the Marbee-wide catalogue table
-- (no tenant data touched). Rollback: UPDATE public.connector_types SET enabled = false WHERE key IN (...).
INSERT INTO public.connector_types (key, name, category, directions, phase, sort) VALUES
  ('gmail',      'Gmail',      'Google', ARRAY['pull','push'], 1, 5),
  ('google_ads', 'Google Ads', 'Google', ARRAY['pull','push'], 1, 6),
  ('slack',      'Slack',      'Team',   ARRAY['push'],        1, 7)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category, directions = EXCLUDED.directions,
  phase = EXCLUDED.phase, sort = EXCLUDED.sort;

-- WooCommerce is shown as "Coming soon" in the app (D-063); keep its row but hide it from scheduling.
UPDATE public.connector_types SET enabled = false WHERE key = 'woocommerce';
