// 1-Click Campaign (D-061): one place to start a campaign on any channel. Web Push sends today
// (lib/web-push-broadcasts). The other channels save drafts (SQL 170) until their sending exists.
import { supabase } from './supabase';
import type { EmailContent, RcsContent, SmsContent, TemplateContent, WhatsAppContent } from './content-templates';

export type DraftChannel = 'email' | 'whatsapp' | 'sms' | 'rcs';
export type OneClickChannel = 'web_push' | DraftChannel;

export type DraftAudience = { kind: 'all' } | { kind: 'audience'; audienceId: string; audienceName: string };

export type DraftRow = {
  id: string;
  channel: DraftChannel;
  name: string;
  content: TemplateContent;
  audience: DraftAudience;
  planned_at: string | null;
  folder_path: string;
  created_at: string;
  updated_at: string;
};

const COLUMNS = 'id, channel, name, content, audience, planned_at, folder_path, created_at, updated_at';

/** Drafts of this workspace, or null when SQL 170 has not been run on this database yet. */
export async function listDrafts(tenantId: string, environment: string, limit = 500): Promise<DraftRow[] | null> {
  const { data, error } = await supabase
    .from('one_click_campaign_drafts')
    .select(COLUMNS)
    .eq('tenant_id', tenantId)
    .eq('environment', environment)
    .order('updated_at', { ascending: false })
    .limit(limit);
  if (error) {
    if (error.code === 'PGRST205' || error.code === '42P01') return null;
    throw new Error(error.message);
  }
  return (data ?? []) as unknown as DraftRow[];
}

export async function saveDraft(input: {
  id: string | null;
  tenantId: string;
  environment: string;
  channel: DraftChannel;
  name: string;
  content: TemplateContent;
  audience: DraftAudience;
  plannedAt: string | null;
  folderPath: string;
}): Promise<string> {
  const fields = { name: input.name, content: input.content, audience: input.audience, planned_at: input.plannedAt };
  const table = supabase.from('one_click_campaign_drafts');
  const { data, error } = input.id
    ? await table.update(fields).eq('id', input.id).select('id').maybeSingle()
    : await table
        .insert({ ...fields, tenant_id: input.tenantId, environment: input.environment, channel: input.channel, folder_path: input.folderPath })
        .select('id')
        .maybeSingle();
  if (error) {
    if (error.code === 'PGRST205' || error.code === '42P01') {
      throw new Error('Drafts are not switched on for this database yet. Run SQL 170 first.');
    }
    if (error.code === '42501') throw new Error('You do not have permission to manage campaigns in this workspace.');
    throw new Error(error.message);
  }
  // RLS hides rows the member may not change: no row back means nothing was saved.
  if (!data) throw new Error('The draft was not saved. It may have been deleted, or you do not have permission to edit it.');
  return (data as { id: string }).id;
}

export async function deleteDraft(id: string): Promise<void> {
  const { data, error } = await supabase.from('one_click_campaign_drafts').delete().eq('id', id).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('The draft was not deleted. You may not have permission.');
}

export async function moveDraft(id: string, folderPath: string): Promise<void> {
  const { data, error } = await supabase.from('one_click_campaign_drafts').update({ folder_path: folderPath }).eq('id', id).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('The draft was not moved. You may not have permission.');
}

/** The one-line summary shown under a draft's name in the list. */
export function draftSummary(channel: DraftChannel, content: TemplateContent): string {
  if (channel === 'email') return (content as EmailContent).subject ?? '';
  if (channel === 'sms') return (content as SmsContent).message ?? '';
  if (channel === 'whatsapp') return (content as WhatsAppContent).body ?? '';
  const c = content as RcsContent;
  return c.title || c.description || '';
}

/** What is still missing before a draft would be ready to send. */
export function draftProblems(channel: DraftChannel, content: TemplateContent): string[] {
  if (channel === 'email') {
    const c = content as EmailContent;
    return [!c.subject?.trim() && 'Add a subject', !c.html_body?.trim() && 'Pick a template or write the email'].filter(Boolean) as string[];
  }
  return draftSummary(channel, content).trim() ? [] : ['Write the message'];
}

// ------------------------------------------------------------- quick edit of an email's text
const SKIP = new Set(['STYLE', 'SCRIPT', 'TITLE', 'NOSCRIPT', 'TEMPLATE']);

function textNodes(doc: Document): Text[] {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    // Letters or digits only: bullets and ornaments are design, not wording.
    if (/[\p{L}\p{N}]/u.test(n.nodeValue ?? '') && !SKIP.has(n.parentElement?.tagName ?? '')) out.push(n as Text);
  }
  return out;
}

/** The visible pieces of text in an email, in reading order. */
export function emailTexts(html: string): string[] {
  return textNodes(new DOMParser().parseFromString(html, 'text/html')).map((n) => (n.nodeValue ?? '').trim());
}

/** Applies edits (position in emailTexts(html) → new text), leaving design, links and spacing as they are. */
export function applyEmailEdits(html: string, edits: Record<number, string>): string {
  if (!Object.keys(edits).length) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nodes = textNodes(doc);
  for (const [i, value] of Object.entries(edits)) {
    const node = nodes[Number(i)];
    if (!node) continue;
    const old = node.nodeValue ?? '';
    node.nodeValue = `${old.match(/^\s*/)?.[0] ?? ''}${value}${old.match(/\s*$/)?.[0] ?? ''}`;
  }
  const doctype = html.match(/^\s*<!doctype[^>]*>/i)?.[0] ?? '';
  return `${doctype}${doc.documentElement.outerHTML}`;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A plain email written without a template. */
export function plainEmailHtml(text: string): string {
  if (!text.trim()) return '';
  const paragraphs = text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
  return `<!doctype html><html><body style="margin:0;padding:24px;font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#0f172a">${paragraphs}</body></html>`;
}
