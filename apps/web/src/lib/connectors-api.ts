// Connectors module data layer (D-060). Health and certification are computed on the server (sql/161); the
// browser only reads and displays them — it never decides a connection is green.
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { invokeFunction } from '@/lib/functions';

export type Health = 'not_tested' | 'connected' | 'attention' | 'failing';
export type CertState = 'certified' | 'recertifying' | 'not_certified';

export type ConnectorTypeRow = {
  key: string;
  name: string;
  category: string;
  directions: string[];
  phase: number;
  enabled: boolean;
  suite_version: string;
  certified_at: string | null;
  certified_suite_version: string | null;
  last_suite_run_at: string | null;
  last_suite_passed: boolean | null;
  last_suite_counts: { automated?: number; passed?: number; failed?: number; pending?: number } | null;
  sort: number;
};

/** Same rule as public.connector_certification_state (sql/161). */
export function certState(t: Pick<ConnectorTypeRow, 'certified_at' | 'last_suite_passed' | 'certified_suite_version' | 'suite_version'>): CertState {
  if (!t.certified_at) return 'not_certified';
  if (t.last_suite_passed === false || t.certified_suite_version !== t.suite_version) return 'recertifying';
  return 'certified';
}

/** Same rule as public.connector_effective_health: green older than 30 days shows amber. */
export function effectiveHealth(c: { health?: string | null; last_test_at?: string | null }): Health {
  const h = (c.health ?? 'not_tested') as Health;
  if (h === 'connected' && (!c.last_test_at || Date.now() - Date.parse(c.last_test_at) > 30 * 86_400_000)) return 'attention';
  return h;
}

export function useConnectorTypes() {
  return useQuery({
    queryKey: ['connector-types'],
    queryFn: async () => {
      const { data, error } = await supabase.from('connector_types').select('*').order('sort');
      if (error) throw error;
      return (data ?? []) as ConnectorTypeRow[];
    },
    staleTime: 60_000,
  });
}

export type TestResponse = { ok: boolean; message: string; checks: Array<{ label: string; ok: boolean; detail?: string }>; health: Health };

export async function connectorsCall<T>(action: string, connectorId: string, extra: Record<string, unknown> = {}) {
  return invokeFunction<T>('connectors', { action, connector_id: connectorId, ...extra });
}

/** Legacy connector_type values → catalogue keys (matches _shared/connectors/registry.ts). */
export const TYPE_ALIASES: Record<string, string> = {
  webhook: 'webhook_in', rest_api: 'rest_pull', api_push: 'rest_push', file_upload: 'csv_upload', csv: 'csv_upload', csv_excel: 'csv_upload',
};
export const catalogueKey = (t: string) => TYPE_ALIASES[t] ?? t;

/** Settings keys that are secrets: never stored in `config`, saved through the `connectors` function only. */
export const SECRET_KEY_RE = /(password|passwd|pwd|secret|token|api_?key|apikey|private_?key|passphrase|connection_?string|conn_?str|access_?key|credential|dsn|bearer|signing_?key)/i;
export const NOT_SECRET_RE = /(_method|_type|_url|_uri|_header|_header_name|_name|_hint|_hints|_last4|_location|_in|_set|_expires_at|_field)$/i;
export const isSecretKey = (k: string) => SECRET_KEY_RE.test(k) && !NOT_SECRET_RE.test(k) && k !== '__wizard';
