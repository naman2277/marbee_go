// The Connectors catalogue the user sees (D-063): 12 apps, each with a simple setup recipe.
// Every app resolves to a server connector type (supabase/functions/_shared/connectors/registry.ts); secrets are
// sent to the `connectors` function (sealed server-side), never stored in `config`.

export type AppField = {
  key: string;
  label: string;
  kind: 'text' | 'password' | 'select' | 'textarea' | 'number';
  placeholder?: string;
  help?: string;
  options?: Array<{ value: string; label: string }>;
  required?: boolean;
  /** Shown only when this other field has one of these values. */
  showIf?: { key: string; in: string[] };
};

export type AppMode = {
  id: string;
  label: string;
  hint: string;
  type: string;                       // server connector type
  direction: 'inbound' | 'outbound';
};

export type OAuthProvider = 'google' | 'slack' | 'meta' | 'shopify';
export const OAUTH_LABEL: Record<OAuthProvider, string> = { google: 'Connect with Google', slack: 'Add to Slack', meta: 'Continue with Facebook', shopify: 'Install on Shopify' };

export type ConnectorApp = {
  id: string;
  name: string;
  group: 'Google' | 'Ads & commerce' | 'Team' | 'Files & developer';
  blurb: string;
  color: string;                      // brand colour for the tile
  initials: string;
  status: 'ready' | 'coming_soon';
  note?: string;                      // shown on the tile (e.g. a limitation)
  modes: AppMode[];
  /** One-click sign-in through Marbee's own app with that vendor (connector-oauth). Password fields stay available
   *  under "Use a token instead". Meta also picks a Page and lead forms after sign-in. */
  oauth?: OAuthProvider;
  auth: AppField[];                   // credentials (secrets: kind 'password')
  data: AppField[];                   // what to read / send
  docs?: string;                      // where the user finds the credential
};

const RES = (opts: string[]) => opts.map((o) => ({ value: o, label: o[0].toUpperCase() + o.slice(1) }));

export const CONNECTOR_APPS: ConnectorApp[] = [
  {
    id: 'gmail', name: 'Gmail', group: 'Google', color: '#ea4335', initials: 'Gm', status: 'ready', oauth: 'google',
    blurb: 'Send emails from your Gmail, or bring in emails that match a search as leads.',
    modes: [
      { id: 'read', label: 'Bring emails in', hint: 'Emails matching a search become rows', type: 'gmail', direction: 'inbound' },
      { id: 'send', label: 'Send emails', hint: 'Send to customers from your Gmail address', type: 'gmail', direction: 'outbound' },
    ],
    auth: [],
    data: [
      { key: 'query', label: 'Gmail search', kind: 'text', placeholder: 'label:leads newer_than:30d', help: 'Same syntax as the Gmail search box.', showIf: { key: '__mode', in: ['read'] } },
      { key: 'from_name', label: 'Sender name', kind: 'text', placeholder: 'Your brand', showIf: { key: '__mode', in: ['send'] } },
    ],
  },
  {
    id: 'google_sheets', name: 'Google Sheets', group: 'Google', color: '#0f9d58', initials: 'Sh', status: 'ready', oauth: 'google',
    blurb: 'Read rows from a sheet, or add a row for every new record.',
    modes: [
      { id: 'read', label: 'Read rows', hint: 'Import rows from a sheet tab', type: 'google_sheets', direction: 'inbound' },
      { id: 'append', label: 'Add rows', hint: 'Append a row for each record', type: 'google_sheets', direction: 'outbound' },
    ],
    auth: [],
    data: [
      { key: 'spreadsheet_url', label: 'Sheet link', kind: 'text', placeholder: 'https://docs.google.com/spreadsheets/d/…', required: true },
      { key: 'sheet', label: 'Tab name', kind: 'text', placeholder: 'Sheet1' },
    ],
  },
  {
    id: 'google_ads', name: 'Google Ads', group: 'Google', color: '#4285f4', initials: 'Ad', status: 'ready', oauth: 'google',
    blurb: 'Import campaign performance, or send customer lists as Customer Match audiences.',
    modes: [
      { id: 'report', label: 'Campaign performance', hint: 'Daily spend, clicks and conversions per campaign', type: 'google_ads', direction: 'inbound' },
      { id: 'audience', label: 'Customer Match audience', hint: 'Upload hashed emails and phones to an audience', type: 'google_ads', direction: 'outbound' },
    ],
    auth: [],
    data: [
      { key: 'customer_id', label: 'Ads account ID', kind: 'text', placeholder: '123-456-7890', required: true },
      { key: 'login_customer_id', label: 'Manager account ID (if you use one)', kind: 'text', placeholder: '111-222-3333' },
      { key: 'user_list_id', label: 'Audience (user list) ID', kind: 'text', placeholder: '1234567890', showIf: { key: '__mode', in: ['audience'] } },
      { key: 'lookback_days', label: 'Days of history', kind: 'number', placeholder: '30', showIf: { key: '__mode', in: ['report'] } },
    ],
  },
  {
    id: 'google_drive', name: 'Google Drive', group: 'Google', color: '#1fa463', initials: 'Dr', status: 'ready', oauth: 'google',
    blurb: 'Import CSV or Excel files dropped into a Drive folder.',
    modes: [{ id: 'read', label: 'Import files', hint: 'New files in a folder become rows', type: 'google_drive', direction: 'inbound' }],
    auth: [],
    data: [
      { key: 'folder_url', label: 'Folder link', kind: 'text', placeholder: 'https://drive.google.com/drive/folders/…', required: true },
      { key: 'file_pattern', label: 'Which files', kind: 'text', placeholder: '*.csv' },
    ],
  },
  {
    id: 'meta_leads', name: 'Meta Lead Ads', group: 'Ads & commerce', color: '#0866ff', initials: 'Me', status: 'ready', oauth: 'meta',
    blurb: 'Leads from Facebook and Instagram lead forms, as they arrive.',
    modes: [{ id: 'read', label: 'Import leads', hint: 'New leads from your forms', type: 'meta_leads', direction: 'inbound' }],
    auth: [
      { key: 'page_access_token', label: 'Page access token', kind: 'password', required: true, help: 'Meta Business Suite → Settings → System users → Generate token (leads_retrieval).' },
      { key: 'signing_secret', label: 'App secret', kind: 'password', help: 'Needed for instant delivery (webhooks).' },
    ],
    data: [{ key: 'form_ids', label: 'Lead form IDs', kind: 'text', placeholder: '1234567890123, 9876543210987', required: true }],
  },
  {
    id: 'shopify', name: 'Shopify', group: 'Ads & commerce', color: '#5e8e3e', initials: 'Sp', status: 'ready', oauth: 'shopify',
    blurb: 'Customers, orders and products from your store.',
    modes: [
      { id: 'read', label: 'Import store data', hint: 'Customers, orders or products', type: 'shopify', direction: 'inbound' },
      { id: 'tag', label: 'Tag customers', hint: 'Add tags to Shopify customers', type: 'shopify', direction: 'outbound' },
    ],
    auth: [
      { key: 'shop_domain', label: 'Store address', kind: 'text', placeholder: 'your-store.myshopify.com', required: true },
      { key: 'access_token', label: 'Admin API access token', kind: 'password', required: true, help: 'Shopify admin → Settings → Apps → Develop apps → your app → API credentials.' },
    ],
    data: [{ key: 'resource', label: 'Data', kind: 'select', options: RES(['customers', 'orders', 'products']), showIf: { key: '__mode', in: ['read'] } }],
  },
  {
    id: 'woocommerce', name: 'WooCommerce', group: 'Ads & commerce', color: '#7f54b3', initials: 'Wo', status: 'coming_soon',
    blurb: 'Customers and orders from your WooCommerce store.', modes: [], auth: [], data: [],
  },
  {
    id: 'slack', name: 'Slack', group: 'Team', color: '#4a154b', initials: 'Sl', status: 'ready', oauth: 'slack',
    blurb: 'Post a message to a channel for every new record, such as a new lead.',
    modes: [{ id: 'post', label: 'Post messages', hint: 'One message per record', type: 'slack', direction: 'outbound' }],
    auth: [{ key: 'bot_token', label: 'Bot token', kind: 'password', placeholder: 'xoxb-…', required: true, help: 'api.slack.com/apps → your app → OAuth & Permissions → Bot User OAuth Token (scope chat:write).' }],
    data: [
      { key: 'channel', label: 'Channel', kind: 'text', placeholder: '#leads', required: true, help: 'Invite the app to the channel first (/invite @your-app).' },
      { key: 'message', label: 'Message', kind: 'textarea', placeholder: 'New lead: {{name}} ({{email}})', help: 'Use {{field}} to insert a value.' },
    ],
  },
  {
    id: 'sftp', name: 'SFTP', group: 'Files & developer', color: '#475569', initials: 'Ft', status: 'ready',
    note: 'Server driver check pending',
    blurb: 'Import files from an SFTP server, or drop export files there.',
    modes: [
      { id: 'read', label: 'Import files', hint: 'Files matching a pattern', type: 'sftp', direction: 'inbound' },
      { id: 'write', label: 'Export files', hint: 'Write a CSV per run', type: 'sftp', direction: 'outbound' },
    ],
    auth: [
      { key: 'host', label: 'Host', kind: 'text', placeholder: 'sftp.example.com', required: true },
      { key: 'port', label: 'Port', kind: 'number', placeholder: '22' },
      { key: 'username', label: 'Username', kind: 'text', required: true },
      { key: 'password', label: 'Password', kind: 'password', help: 'Or use a private key below.' },
      { key: 'private_key', label: 'Private key (optional)', kind: 'password' },
      { key: 'host_key_fingerprint', label: 'Server fingerprint (SHA256)', kind: 'text', placeholder: 'SHA256:…', help: 'Protects against a fake server. Ask your provider.' },
    ],
    data: [
      { key: 'remote_path', label: 'Folder', kind: 'text', placeholder: '/exports', required: true },
      { key: 'file_pattern', label: 'Which files', kind: 'text', placeholder: 'customers_{today:YYYYMMDD}.csv' },
    ],
  },
  {
    id: 'webhook', name: 'Webhook', group: 'Files & developer', color: '#0891b2', initials: 'Wh', status: 'ready',
    blurb: 'Receive data on a secure URL, or send each record to your URL.',
    modes: [
      { id: 'receive', label: 'Receive data', hint: 'We give you a signed URL to post to', type: 'webhook_in', direction: 'inbound' },
      { id: 'send', label: 'Send data', hint: 'We post each record to your URL, signed', type: 'webhook_out', direction: 'outbound' },
    ],
    auth: [],
    data: [
      { key: 'url', label: 'Your URL', kind: 'text', placeholder: 'https://example.com/hooks/marbee', required: true, showIf: { key: '__mode', in: ['send'] } },
      { key: 'records_path', label: 'Where the records are in the payload (optional)', kind: 'text', placeholder: 'data.items', showIf: { key: '__mode', in: ['receive'] } },
    ],
  },
  {
    id: 'rest', name: 'REST API', group: 'Files & developer', color: '#6366f1', initials: 'API', status: 'ready',
    blurb: 'Pull records from any JSON API, or push records to one.',
    modes: [
      { id: 'pull', label: 'Pull records', hint: 'GET a JSON list, with paging', type: 'rest_pull', direction: 'inbound' },
      { id: 'push', label: 'Push records', hint: 'POST each record to an API', type: 'rest_push', direction: 'outbound' },
    ],
    auth: [
      { key: 'auth', label: 'Authentication', kind: 'select', options: [{ value: 'none', label: 'None' }, { value: 'bearer', label: 'Bearer token' }, { value: 'api_key', label: 'API key header' }, { value: 'basic', label: 'Username + password' }] },
      { key: 'api_key_name', label: 'Header name', kind: 'text', placeholder: 'X-API-Key', showIf: { key: 'auth', in: ['api_key'] } },
      { key: 'username', label: 'Username', kind: 'text', showIf: { key: 'auth', in: ['basic'] } },
      { key: 'auth_token', label: 'Token / key / password', kind: 'password', showIf: { key: 'auth', in: ['bearer', 'api_key', 'basic'] } },
    ],
    data: [
      { key: 'url', label: 'URL', kind: 'text', placeholder: 'https://api.example.com/v1/customers', required: true },
      { key: 'records_path', label: 'Where the list is in the response', kind: 'text', placeholder: 'data', showIf: { key: '__mode', in: ['pull'] } },
      { key: 'pagination', label: 'Paging', kind: 'select', options: [{ value: 'none', label: 'None' }, { value: 'page', label: 'Page number' }, { value: 'offset', label: 'Offset / limit' }, { value: 'cursor', label: 'Cursor' }, { value: 'link', label: 'Link header' }], showIf: { key: '__mode', in: ['pull'] } },
      { key: 'method', label: 'Method', kind: 'select', options: [{ value: 'POST', label: 'POST' }, { value: 'PUT', label: 'PUT' }, { value: 'PATCH', label: 'PATCH' }], showIf: { key: '__mode', in: ['push'] } },
    ],
  },
  {
    id: 'csv', name: 'CSV / Excel upload', group: 'Files & developer', color: '#d97706', initials: 'CSV', status: 'ready',
    blurb: 'Upload a CSV or Excel file and map its columns.',
    modes: [{ id: 'upload', label: 'Upload a file', hint: 'CSV, TSV, XLSX up to 20 MB', type: 'csv_upload', direction: 'inbound' }],
    auth: [], data: [],
  },
];

export const appById = (id: string | null | undefined) => CONNECTOR_APPS.find((a) => a.id === id);

/** Which app a saved connector belongs to (older rows use legacy type names). */
export function appForType(type: string): ConnectorApp | undefined {
  const t = ({ webhook: 'webhook_in', rest_api: 'rest_pull', api_push: 'rest_push', csv_excel: 'csv_upload', file_upload: 'csv_upload', csv: 'csv_upload' } as Record<string, string>)[type] ?? type;
  return CONNECTOR_APPS.find((a) => a.modes.some((m) => m.type === t));
}

export const visible = (f: AppField, values: Record<string, string>) => !f.showIf || f.showIf.in.includes(values[f.showIf.key] ?? '');

/** Lower-case, strip punctuation: "E-mail Address" → "emailaddress". */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const SYNONYMS: Record<string, string[]> = {
  email: ['email', 'emailaddress', 'mail', 'eid'],
  phone: ['phone', 'mobile', 'phonenumber', 'mobilenumber', 'contact', 'whatsapp'],
  first_name: ['firstname', 'fname', 'givenname'],
  last_name: ['lastname', 'lname', 'surname', 'familyname'],
  name: ['name', 'fullname', 'customername'],
  city: ['city', 'town'],
};

/** Suggest a target per source column. Exact names win first, then synonyms, then "contains"; a target is used once. */
export function suggestMapping(sources: string[], targets: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const taken = new Set<string>();
  const passes: Array<(s: string, t: string) => boolean> = [
    (s, t) => norm(t) === s,
    (s, t) => Object.entries(SYNONYMS).some(([k, g]) => { const all = [norm(k), ...g]; return all.includes(s) && all.includes(norm(t)); }),
    (s, t) => norm(t).length > 3 && (s.includes(norm(t)) || norm(t).includes(s)),
  ];
  for (const match of passes) {
    for (const src of sources) {
      if (out[src]) continue;
      const t = targets.find((x) => !taken.has(x) && match(norm(src), x));
      if (t) { out[src] = t; taken.add(t); }
    }
  }
  return out;
}

export const SCHEDULES = [
  { value: '', label: 'Only when I run it' },
  { value: '15', label: 'Every 15 minutes' },
  { value: '60', label: 'Every hour' },
  { value: '360', label: 'Every 6 hours' },
  { value: '1440', label: 'Once a day' },
];
