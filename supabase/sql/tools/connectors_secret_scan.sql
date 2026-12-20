-- Read-only: how many connectors still have secret-looking keys (password, token, api_key, secret, private_key,
-- connection_string…) with a non-empty value in config. Shows counts only, never values. Safe before or after 160.
SELECT count(*) AS rows_with_secret_keys,
       count(DISTINCT tenant_id) AS workspaces,
       coalesce(string_agg(DISTINCT connector_type, ', '), '') AS connector_types
  FROM public.connectors
 WHERE jsonb_path_exists(config,
   'strict $.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "(password|passwd|pwd|secret|token|api_?key|apikey|private_?key|passphrase|connection_?string|conn_?str|access_?key|credential|dsn|bearer|signing_?key)" flag "i" && !(@.key like_regex "(_method|_type|_url|_uri|_header|_name|_hint|_last4|_location|_in|_set|_expires_at|_field)$" flag "i") && @.key != "__wizard" && @.value.type() == "string" && @.value != "")');
