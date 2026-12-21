// Connector type registry + row mapping (D-060). Only types listed here can be tested or run.
import { csvUploadType } from './files.ts';
import { restPullType, restPushType } from './rest.ts';
import { webhookIn, webhookOut } from './webhooks.ts';
import { googleSheetsType } from './google-sheets.ts';
import { shopifyType } from './shopify.ts';
import { wooType } from './woocommerce.ts';
import { razorpayType } from './razorpay.ts';
import { zohoType } from './zoho-crm.ts';
import { metaLeadsType } from './meta-leads.ts';
import { s3Type } from './s3.ts';
import { googleDriveType } from './google-drive.ts';
import { gmailType } from './gmail.ts';
import { googleAdsType } from './google-ads.ts';
import { slackType } from './slack.ts';
import { str } from './core.ts';
import type { ConnectorType, Row } from './core.ts';

export const CONNECTOR_TYPES: Record<string, ConnectorType> = {
  webhook_in: webhookIn,
  webhook_out: webhookOut,
  rest_pull: restPullType,
  rest_push: restPushType,
  csv_upload: csvUploadType,
  google_sheets: googleSheetsType(),
  shopify: shopifyType(),
  woocommerce: wooType(),
  razorpay: razorpayType(),
  zoho_crm: zohoType(),
  meta_leads: metaLeadsType(),
  s3: s3Type(),
  google_drive: googleDriveType(),
  gmail: gmailType(),
  google_ads: googleAdsType(),
  slack: slackType(),
  // database: needs a network driver on the edge runtime (same spike)
  // sftp: needs an SSH transport on the edge runtime — see docs/cpo/connectors/spike-sftp-mysql-deno.md
};

/** Legacy connector_type values from the old module → SDK keys. */
const ALIASES: Record<string, string> = {
  webhook: 'webhook_in', rest_api: 'rest_pull', api_push: 'rest_push', file_upload: 'csv_upload', csv: 'csv_upload', csv_excel: 'csv_upload',
};

export function connectorType(key: string): ConnectorType | null {
  return CONNECTOR_TYPES[key] ?? CONNECTOR_TYPES[ALIASES[key] ?? ''] ?? null;
}

export type MappingRow = { source_field: string; target_field: string; transform?: string };

const TRANSFORMS: Record<string, (v: unknown) => unknown> = {
  none: (v) => v,
  trim: (v) => (typeof v === 'string' ? v.trim() : v),
  lowercase: (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
  uppercase: (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
  number: (v) => { const n = Number(String(v ?? '').replace(/[, ₹]/g, '')); return v === '' || v === null || v === undefined || !Number.isFinite(n) ? null : n; },
  phone_in: (v) => { const d = String(v ?? '').replace(/\D/g, ''); return d.length === 10 ? `+91${d}` : d.length === 12 && d.startsWith('91') ? `+${d}` : d ? `+${d}` : null; },
  date: (v) => { const t = Date.parse(String(v ?? '')); return Number.isFinite(t) ? new Date(t).toISOString() : null; },
};

/** Apply the saved mapping. With no mapping, rows pass through unchanged (columns must match the schema). */
export function applyMapping(rows: Row[], mapping: MappingRow[] | null | undefined): Row[] {
  const m = (mapping ?? []).filter((x) => x && str(x.source_field) && str(x.target_field));
  if (!m.length) return rows;
  return rows.map((r) => {
    const out: Row = {};
    for (const x of m) out[x.target_field] = (TRANSFORMS[str(x.transform) || 'none'] ?? TRANSFORMS.none)(r[x.source_field]);
    return out;
  });
}
