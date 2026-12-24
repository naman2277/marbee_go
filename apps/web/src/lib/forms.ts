import { supabase } from './supabase';
import { toSchemaSlug } from './schema-slug';
import { freeFormName, sameName } from './form-draft';
import { logAudit, diffChanges } from './audit';
import { decryptFormRecords } from './global-variables';
import type { FormBanner, FormTheme } from './form-design';
import type { FormSecurityConfig } from './form-security';

export type FormFieldType =
  | 'text'
  | 'email'
  | 'phone'
  | 'number'
  | 'url'
  | 'textarea'
  | 'select'
  | 'radio'
  | 'multiselect'
  | 'checkbox'
  | 'consent'
  | 'rating'
  | 'date'
  | 'file'
  | 'hidden'
  | 'heading'
  | 'divider'
  | 'page_break';

/** Field types that are visual/structural only — never collect a value. */
export const NON_INPUT_FIELD_TYPES: FormFieldType[] = ['heading', 'divider', 'page_break'];

export type FormBuildMode = 'template' | 'builder' | 'html' | 'ai';

export type FormFieldWidth = 'full' | 'half';

export type FormConditionOperator = 'equals' | 'not_equals' | 'contains' | 'is_empty' | 'is_not_empty';

export type FormFieldCondition = {
  /** name of the controlling field */
  field: string;
  operator: FormConditionOperator;
  value?: string;
};

export type FormField = {
  id: string;
  name: string;
  label: string;
  field_type: FormFieldType;
  required?: boolean;
  placeholder?: string;
  help_text?: string;
  options?: string[];
  sort_order: number;
  width?: FormFieldWidth;
  section?: string;
  /** Body copy for layout-only types (heading subtext). */
  content?: string;
  /** Prefilled/default value (also used as the fixed value for hidden fields). */
  default_value?: string;
  // --- Validation ---
  min_length?: number;
  max_length?: number;
  min_value?: number;
  max_value?: number;
  /** Regex source (no slashes/flags) checked against the submitted value. */
  pattern?: string;
  pattern_error?: string;
  // --- Conditional visibility ---
  condition?: FormFieldCondition | null;
  // --- File upload ---
  /** Kinds of files: image, pdf, document, spreadsheet. */
  accept?: string[];
  max_files?: number;
  max_size_mb?: number;
  // --- Consent (what the tick allows; empty purpose = agreement to terms only) ---
  consent_purpose?: 'marketing' | 'transactional';
  consent_channels?: string[];
  consent_service_id?: string;
  /** Goes up when the wording changes, so the ledger shows which text somebody agreed to. */
  consent_version?: number;
};

export type CustomerMatchKey = 'email' | 'mobile' | 'email_or_mobile';

export type FormFieldTransform = 'none' | 'trim' | 'lowercase' | 'uppercase';
export type FormFieldTypeCast = 'none' | 'string' | 'number' | 'boolean' | 'date';

export type FormFieldMapping = {
  form_field: string;
  schema_field: string;
  transform?: FormFieldTransform;
  type_cast?: FormFieldTypeCast;
};

export type FormSchemaMapping = {
  /** Where mapped fields are written: Customer 360 or a custom schema table */
  storage_target?: 'customer' | 'schema';
  target_schema_slug?: string;
  field_mappings?: FormFieldMapping[];
  /** Customer 360 direct storage, or link when using a custom schema */
  upsert_customer?: boolean;
  customer_match_key?: CustomerMatchKey;
  customer_email_field?: string;
  customer_mobile_field?: string;
};

export type FormSubmitAction = 'thank_you' | 'redirect';

export type FormSettings = {
  submit_label?: string;
  success_message?: string;
  redirect_url?: string;
  /** What happens after a successful submit */
  submit_action?: FormSubmitAction;
  /** Message shown when submit fails validation or server error */
  error_message?: string;
  description?: string;
  build_mode?: FormBuildMode;
  template_id?: string;
  html_content?: string;
  published_at?: string;
  live_version?: number;
  theme?: FormTheme;
  banner?: FormBanner;
  ai_generated?: boolean;
  ai_prompt?: string;
  ai_provider?: string;
  captcha_enabled?: boolean;
  captcha_type?: 'smart_math' | 'turnstile';
  captcha_align?: 'left' | 'center' | 'right' | 'full';
  captcha_label?: string;

  // --- Availability & submission limits ---
  /** Stop accepting responses without unpublishing the form. */
  accepting_responses?: boolean;
  /** ISO timestamps bounding when the form accepts responses. */
  opens_at?: string;
  closes_at?: string;
  /** Message shown once the form is closed or a limit is reached. */
  closed_message?: string;
  /** Hard cap on total submissions; unset means unlimited. */
  max_submissions?: number;
  /** Allow the same respondent to submit more than once. */
  allow_multiple_submissions?: boolean;

  // --- Respondent experience ---
  /** Show a progress bar for multi-section forms. */
  show_progress_bar?: boolean;
  /** Persist partial answers in the browser so a respondent can resume. */
  save_and_resume?: boolean;
  /** Warn before navigating away with unsaved answers. */
  confirm_before_leaving?: boolean;

  // --- Notifications ---
  notify_emails?: string[];
  notify_on_submission?: boolean;
  /** Send a confirmation email back to the respondent. */
  autoresponder_enabled?: boolean;
  autoresponder_subject?: string;
  autoresponder_body?: string;
  /** Field key holding the respondent's email address. */
  autoresponder_to_field?: string;

  // --- Security ---
  /**
   * CAPTCHA, bot protection and input hardening. Enforced server-side in the
   * `form-submit` edge function — see `lib/form-security.ts` for the threat model.
   */
  security?: FormSecurityConfig;
  /** Only accept embedded submissions from these origins. */
  allowed_domains?: string[];
  /** Require an authenticated session to submit. */
  require_auth?: boolean;

  // --- Encryption at rest (AES-256-GCM) ---
  encryption?: FormEncryptionSettings;

  // --- Data retention ---
  /** Delete submissions older than this many days; unset means keep forever. */
  retention_days?: number;
  /** Old switch. IP address and browser are never stored with a response now. */
  anonymize_metadata?: boolean;

  /** Link to the privacy notice and a short text, shown above the send button. */
  privacy?: { notice_url?: string; notice_text?: string; /** Only on a form opened by a visitor. */ brand?: string; policy?: string };
  /** The box above the button that asks for permission to send messages. Unset: on when the form asks for an email or phone number. */
  consent_box?: { enabled?: boolean; channels?: string[]; text?: string; service_ids?: string[] };
  /** Fixed audiences that people of this form are put on. */
  audiences?: { ids?: string[]; only_consented?: boolean };
  /** Make a lead from each response. Unset: when it has an email or phone number. */
  lead?: { enabled?: boolean };
};

export type FormEncryptionSettings = {
  enabled?: boolean;
  /** Name of the `encryption_key` global variable used to seal values. */
  key_variable?: string;
  /** Field keys to encrypt. Empty with `encrypt_all` set means every input field. */
  fields?: string[];
  encrypt_all?: boolean;
};

export type MarbeeForm = {
  id: string;
  tenant_id: string;
  environment: string;
  name: string;
  slug: string;
  fields: FormField[];
  schema_mapping: FormSchemaMapping;
  settings: FormSettings;
  status: 'draft' | 'published' | string;
  created_at: string;
  updated_at: string;
};

export type FormSubmission = {
  id: string;
  form_id: string;
  tenant_id: string;
  environment: string;
  customer_id: string | null;
  data: Record<string, unknown>;
  created_at: string;
  form_version?: number | null;
  consents?: Array<{ field: string; purpose: string | null; channels: string[]; text: string; version: number; given: boolean }> | null;
  meta?: Record<string, string> | null;
  /** Follow-up steps and how they went: 'done', 'skipped' or an error. */
  steps?: Record<string, unknown> | null;
  files?: Array<{ id: string; field: string; name: string; mime: string; size: number; path: string }> | null;
};

export const FORM_FIELD_TYPES: Array<{ value: FormFieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'url', label: 'URL / Link' },
  { value: 'number', label: 'Number' },
  { value: 'textarea', label: 'Long text' },
  { value: 'select', label: 'Dropdown' },
  { value: 'radio', label: 'Multiple choice' },
  { value: 'multiselect', label: 'Checkbox group' },
  { value: 'checkbox', label: 'Checkbox' },
  { value: 'consent', label: 'Consent / Terms' },
  { value: 'rating', label: 'Star rating' },
  { value: 'date', label: 'Date' },
  { value: 'file', label: 'File upload' },
  { value: 'hidden', label: 'Hidden field' },
  { value: 'heading', label: 'Section heading' },
  { value: 'divider', label: 'Divider' },
  { value: 'page_break', label: 'New page (step)' },
];

export function normalizeFieldName(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

export function createFormField(label: string, sortOrder: number, type: FormFieldType = 'text'): FormField {
  const name = normalizeFieldName(label) || `field_${sortOrder + 1}`;
  const base: FormField = {
    id: crypto.randomUUID(),
    name,
    label: label.trim() || 'New field',
    field_type: type,
    required: false,
    sort_order: sortOrder,
  };
  switch (type) {
    case 'radio':
    case 'multiselect':
    case 'select':
      return { ...base, options: ['Option 1', 'Option 2', 'Option 3'] };
    case 'consent':
      return {
        ...base,
        label: label.trim() || 'I agree to the Terms of Service',
        placeholder: 'I agree to the Terms of Service and Privacy Policy',
        required: true,
        consent_version: 1,
      };
    case 'file':
      return { ...base, accept: ['image', 'pdf'], max_files: 1, max_size_mb: 5 };
    case 'page_break':
      return { ...base, label: 'Next step' };
    case 'rating':
      return { ...base, label: label.trim() || 'How would you rate this?' };
    case 'heading':
      return {
        ...base,
        label: label.trim() || 'Section title',
        content: 'Add a short description for this section (optional).',
      };
    case 'hidden':
      return { ...base, label: label.trim() || 'hidden_field', placeholder: '' };
    default:
      return base;
  }
}

export function parseFormFields(raw: unknown): FormField[] {
  if (!Array.isArray(raw)) return [];
  return raw as FormField[];
}

export function parseSchemaMapping(raw: unknown): FormSchemaMapping {
  if (!raw || typeof raw !== 'object') return {};
  return raw as FormSchemaMapping;
}

export function parseFormSettings(raw: unknown): FormSettings {
  if (!raw || typeof raw !== 'object') return {};
  return raw as FormSettings;
}

export async function fetchForms(tenantId: string, environment: string): Promise<MarbeeForm[]> {
  const { data, error } = await supabase
    .from('forms')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('environment', environment)
    .order('updated_at', { ascending: false });

  if (error) throw error;

  return (data ?? []).map(normalizeFormRow);
}

export async function fetchFormById(id: string): Promise<MarbeeForm | null> {
  const { data, error } = await supabase.from('forms').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? normalizeFormRow(data) : null;
}

function normalizeFormRow(row: Record<string, unknown>): MarbeeForm {
  return {
    ...(row as unknown as MarbeeForm),
    fields: parseFormFields(row.fields),
    schema_mapping: parseSchemaMapping(row.schema_mapping),
    settings: parseFormSettings(row.settings),
  };
}

async function formNames(tenantId: string, environment: string): Promise<Array<{ id: string; name: string; slug: string }>> {
  const { data, error } = await supabase.from('forms').select('id, name, slug').eq('tenant_id', tenantId).eq('environment', environment);
  if (error) throw error;
  return data ?? [];
}
const NAME_TAKEN = (name: string) => `You already have a form called “${name.trim()}”. Please choose another name.`;
/** A message when another form of this workspace has the name. */
export async function formNameProblem(tenantId: string, environment: string, name: string, exceptId?: string): Promise<string | null> {
  return (await formNames(tenantId, environment)).some((f) => f.id !== exceptId && sameName(f.name, name)) ? NAME_TAKEN(name) : null;
}

export async function createForm(
  tenantId: string,
  environment: string,
  name: string,
  options?: {
    fields?: FormField[];
    settings?: Partial<FormSettings>;
    schema_mapping?: FormSchemaMapping;
    /** The name came from a template or the AI, not from the person: a number is added when it is taken. */
    suggested?: boolean;
  },
): Promise<{ form?: MarbeeForm; error?: string }> {
  if (!name.trim()) return { error: 'Please give the form a name.' };
  const others = await formNames(tenantId, environment);
  if (options?.suggested) name = freeFormName(name, others.map((f) => f.name));
  else if (others.some((f) => sameName(f.name, name))) return { error: NAME_TAKEN(name) };
  // The slug is an old internal key; links use the id. Names in other scripts have no Latin letters for it.
  const wanted = toSchemaSlug(name) || 'form'; let slug = wanted;
  for (let i = 2; others.some((f) => f.slug === slug); i += 1) slug = `${wanted}_${i}`;

  const baseSettings: FormSettings = {
    submit_label: 'Submit',
    success_message: 'Thank you — your response was recorded.',
    build_mode: 'builder',
    live_version: 0,
    ...options?.settings,
  };

  const { data, error } = await supabase
    .from('forms')
    .insert({
      tenant_id: tenantId,
      environment,
      name: name.trim(),
      slug,
      fields: options?.fields ?? [],
      schema_mapping: options?.schema_mapping ?? {},
      settings: baseSettings,
      status: 'draft',
    })
    .select('*')
    .single();

  if (error) return { error: error.message };
  const form = normalizeFormRow(data);
  void logAudit({
    tenantId,
    environment,
    action: 'create',
    resourceType: 'form',
    resourceId: form.id,
    resourceName: form.name,
  });
  return { form };
}

export type SaveFormResult = { error?: string; conflict?: boolean; form?: MarbeeForm };

/** Saves questions and settings together, and with a status also publishes or takes offline (answers stay). */
export async function saveForm(id: string, edits: { fields?: FormField[]; settings?: FormSettings }, status?: 'published' | 'draft', expectedUpdatedAt?: string): Promise<SaveFormResult> {
  const form = await fetchFormById(id);
  if (!form) return { error: 'Form not found' };
  // Version and time of publishing belong to this function, not to what a screen happened to hold.
  const settings: FormSettings = { ...(edits.settings ?? form.settings), published_at: form.settings.published_at, live_version: form.settings.live_version };
  if (status === 'published') { settings.published_at = new Date().toISOString(); settings.live_version = (form.settings.live_version ?? 0) + 1; }
  return updateForm(id, { ...(edits.fields ? { fields: edits.fields } : {}), ...(status ? { status } : {}), settings }, expectedUpdatedAt);
}

export const publishForm = (id: string, publish: boolean): Promise<SaveFormResult> => saveForm(id, {}, publish ? 'published' : 'draft');

export type FormStats = { form_id: string; responses: number; last_7_days: number; last_at: string | null };

/** Counted by the database, for every form of the workspace. */
export async function fetchFormStats(tenantId: string, environment: string): Promise<Map<string, FormStats>> {
  const { data, error } = await supabase.rpc('forms_stats', { p_tenant_id: tenantId, p_environment: environment });
  if (error) throw error;
  return new Map(((data ?? []) as FormStats[]).map((r) => [r.form_id, r]));
}

const FORM_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isFormId = (v: string) => FORM_ID.test(v);

/** The link for visitors. With the form's id it names no workspace; landing pages saved earlier still hold a slug and need the long link. */
export function getFormPublicUrl(
  idOrSlug: string,
  tenantId: string,
  environment: string,
  origin = typeof window !== 'undefined' ? window.location.origin : '',
): string {
  if (isFormId(idOrSlug)) return `${origin}/forms/${idOrSlug}`;
  const params = new URLSearchParams({ tenant: tenantId, environment });
  return `${origin}/forms/${idOrSlug}?${params.toString()}`;
}

export function getFormEmbedCode(publicUrl: string, height = 640): string {
  return `<iframe
  src="${publicUrl}"
  width="100%"
  loading="lazy"
  height="${height}"
  frameborder="0"
  style="border:0;max-width:640px;"
  title="Marbee form"
></iframe>`;
}

export async function updateForm(
  id: string,
  patch: Partial<Pick<MarbeeForm, 'name' | 'fields' | 'schema_mapping' | 'settings' | 'status'>>,
  /** Refuse when somebody else saved the form after this moment. */
  expectedUpdatedAt?: string,
): Promise<SaveFormResult> {
  const prev = await fetchFormById(id);
  let query = supabase
    .from('forms')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id);
  if (expectedUpdatedAt) query = query.eq('updated_at', expectedUpdatedAt);
  const { data: changed, error } = await query.select('*');

  if (error) return { error: error.message };
  if (!changed?.length) {
    return prev && expectedUpdatedAt && prev.updated_at !== expectedUpdatedAt
      ? { conflict: true, error: 'Somebody else changed this form in the meantime.' }
      : { error: 'The form could not be saved. You may not have the permission to change forms.' };
  }
  if (prev) {
    const action = patch.status === 'published' && prev.status !== 'published' ? 'publish' : patch.status === 'draft' && prev.status !== 'draft' ? 'unpublish' : 'update';
    void logAudit({
      tenantId: prev.tenant_id,
      environment: prev.environment,
      action,
      resourceType: 'form',
      resourceId: id,
      resourceName: patch.name ?? prev.name,
      summary: Object.keys(patch).join(', '),
      changes: diffChanges(prev as unknown as Record<string, unknown>, patch as Record<string, unknown>),
    });
  }
  return { form: normalizeFormRow(changed[0]) };
}

/** Deleted files leave the storage now, not at the next hourly round. */
const sweepFiles = () => void supabase.functions.invoke('form-submit', { body: { action: 'sweep' } }).catch(() => undefined);

export async function deleteForm(id: string): Promise<{ error?: string }> {
  const prev = await fetchFormById(id);
  const { error } = await supabase.rpc('form_delete', { p_form_id: id });
  if (error) return { error: error.message };
  sweepFiles();
  if (prev) {
    void logAudit({
      tenantId: prev.tenant_id,
      environment: prev.environment,
      action: 'delete',
      resourceType: 'form',
      resourceId: id,
      resourceName: prev.name,
    });
  }
  return {};
}

export type ResponseQuery = { search?: string; from?: string; to?: string; limit?: number; offset?: number };

/** One page of responses, searched and counted by the database. */
export async function fetchFormResponses(formId: string, q: ResponseQuery = {}): Promise<{ total: number; rows: FormSubmission[] }> {
  const { data, error } = await supabase.rpc('form_responses', {
    p_form_id: formId, p_search: q.search?.trim() || null, p_from: q.from || null, p_to: q.to || null, p_limit: q.limit ?? 25, p_offset: q.offset ?? 0,
  });
  if (error) throw error;
  return data as { total: number; rows: FormSubmission[] };
}

/** Deletes responses with their files. The files leave the storage first, so nothing is left behind unseen. */
export async function deleteFormResponses(formId: string, ids: string[]): Promise<{ error?: string }> {
  const { error } = await supabase.rpc('form_responses_delete', { p_form_id: formId, p_ids: ids });
  if (!error) sweepFiles();
  return error ? { error: error.message } : {};
}

/** A link to a private file that stops working after one minute. */
export async function formFileLink(path: string, name: string): Promise<{ url?: string; error?: string }> {
  const { data, error } = await supabase.storage.from('form-files').createSignedUrl(path, 60, { download: name });
  return error ? { error: error.message } : { url: data.signedUrl };
}

/**
 * Decrypt a stored submission payload back to plaintext, given the form's
 * encryption settings. Returns the payload unchanged when encryption is off
 * or the key cannot be resolved.
 */
export async function decryptSubmissionData(
  form: MarbeeForm,
  tenantId: string,
  environment: string,
  data: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const encryption = form.settings.encryption;
  if (!encryption?.enabled || !encryption.key_variable) return data;

  // Decrypted on the server (needs "View customer data"); the key never reaches the browser.
  const targets = encryption.encrypt_all ? [] : encryption.fields ?? [];
  const r = await decryptFormRecords(tenantId, environment, encryption.key_variable, targets, [{ data }]);
  return r.records?.[0]?.data ?? data;
}

export function getFormPublicPath(slug: string): string {
  return `/forms/${slug}`;
}

/** For the test view: read with the rights of the signed-in person. */
export async function fetchFormByAddress(idOrSlug: string, tenantId: string, environment: string): Promise<MarbeeForm | null> {
  const forms = supabase.from('forms').select('*');
  const { data, error } = await (isFormId(idOrSlug) ? forms.eq('id', idOrSlug) : forms.eq('slug', idOrSlug).eq('tenant_id', tenantId).eq('environment', environment)).maybeSingle();
  if (error) throw error;
  return data ? normalizeFormRow(data) : null;
}

export async function fetchSecurityReport(formId: string): Promise<Record<string, number>> {
  const { data, error } = await supabase.rpc('form_security_report', { p_form_id: formId });
  if (error) throw error;
  return (data ?? {}) as Record<string, number>;
}
type PersonRef = { email?: string; mobile?: string };
export async function exportPersonFormData(tenantId: string, environment: string, ref: PersonRef): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.rpc('form_person_export', { p_tenant_id: tenantId, p_environment: environment, p_ref: ref });
  if (error) throw error;
  return data as Record<string, unknown>;
}
export async function erasePersonFormData(tenantId: string, environment: string, ref: PersonRef): Promise<{ responses: number; files: number; leads: number; own_rows?: number }> {
  const { data, error } = await supabase.rpc('form_person_erase', { p_tenant_id: tenantId, p_environment: environment, p_ref: ref });
  if (error) throw error;
  sweepFiles();
  return data as { responses: number; files: number; leads: number; own_rows?: number };
}
