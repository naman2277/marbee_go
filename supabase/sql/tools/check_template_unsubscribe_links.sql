-- Read-only. Changes nothing. Which saved emails still have another company's unsubscribe link, or none at all?
-- The ready-made "Basic" email carried a link to themyracool.com until D-103. Copies saved before that keep it until
-- somebody edits them. Looks in templates, and in campaigns and journeys, where the email step holds its own copy.
-- Run it as one piece in the SQL editor. No rows = nothing to fix.
WITH emails AS (
  SELECT 'Template' AS place, t.tenant_id, t.id, t.name, t.status::text AS status, t.updated_at,
         concat_ws(' ', t.content->>'html_body', t.content->>'amp_html') AS html,
         coalesce(t.content->>'service_message', 'false') = 'true' AS service
  FROM content_templates t WHERE t.channel = 'email'
  UNION ALL
  SELECT 'Campaign or pipeline', j.tenant_id, j.id, j.name, j.status::text, j.updated_at,
         concat_ws(' ', s->'config'->>'html_body', s->'config'->>'amp_html'), coalesce(s->'config'->>'service_message', 'false') = 'true'
  FROM data_jobs j
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(j.workflow_json->'steps') = 'array' THEN j.workflow_json->'steps' ELSE '[]'::jsonb END) s
  WHERE coalesce(s->'config'->>'html_body', '') <> ''
  UNION ALL
  SELECT 'Journey', w.tenant_id, w.id, w.name, 'version ' || v.version_number, v.created_at,
         concat_ws(' ', n->'data'->'config'->>'html_body', n->'data'->'config'->>'amp_html'), coalesce(n->'data'->'config'->>'service_message', 'false') = 'true'
  FROM journey_versions v JOIN journeys w ON w.id = v.journey_id
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.canvas_json->'nodes') = 'array' THEN v.canvas_json->'nodes' ELSE '[]'::jsonb END) n
  WHERE coalesce(n->'data'->'config'->>'html_body', '') <> ''
), checked AS (
  SELECT e.*, l.links,
         e.html ~* 'themyracool' AS sample_company,
         e.html ~* '<a\M[^>]*href\s*=\s*["'']?\s*\{\{\s*unsubscribe_url\s*\}\}' AS marbee_link
  FROM emails e
  CROSS JOIN LATERAL (
    SELECT string_agg(DISTINCT coalesce(nullif(substring(m[1] from 'href\s*=\s*["'']?([^"''\s>]*)'), ''), '(empty)'), ', ') AS links
    FROM regexp_matches(e.html, '(<a\M[^>]*>[^<]*)', 'gi') AS m
    WHERE m[1] ~* 'unsub|opt-?out' AND m[1] !~* 'href\s*=\s*["'']?\s*\{\{\s*unsubscribe_url\s*\}\}'
  ) l
)
SELECT o.name AS workspace, c.place, c.name, c.status, c.updated_at,
       CASE WHEN c.sample_company THEN 'Link of the sample company (themyracool.com)'
            WHEN c.links IS NOT NULL THEN 'Unsubscribe link that is not Marbee''s'
            ELSE 'No unsubscribe link' END AS problem,
       c.links, c.id
FROM checked c LEFT JOIN tenants o ON o.id = c.tenant_id
WHERE c.sample_company OR c.links IS NOT NULL OR (NOT c.marbee_link AND NOT c.service AND btrim(c.html) <> '')
ORDER BY c.sample_company DESC, c.links IS NULL, workspace, c.place, c.name;
