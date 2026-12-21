// Gmail connector (D-063). Login: "Connect with Google" (refresh token, scopes gmail.readonly + gmail.send).
// Pull: messages matching a Gmail search become rows (incremental by date, paged). Push: send one plain-text email
// per record from the connected address. Hosts pinned; header injection refused; bodies capped.

import { ConnectorError, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, PushResult, RejectedRow, Row, SourceColumn, TestResult } from './core.ts';
import { googleAccessToken } from './google-sheets.ts';

export type GmailHosts = { tokenUrl: string; api: string };
export const GMAIL: GmailHosts = { tokenUrl: 'https://oauth2.googleapis.com/token', api: 'https://gmail.googleapis.com/gmail/v1/users/me' };
const GMAIL_PAGE = 50;
const GMAIL_BODY_MAX = 10_000;
const GMAIL_MAX_SEND = 100;
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[] };
type Msg = { id: string; threadId?: string; snippet?: string; internalDate?: string; labelIds?: string[]; payload?: Part & { headers?: Array<{ name: string; value: string }> } };
type Cursor = { pageToken?: string; since?: number; maxSeen?: number };

const gmailEnc = new TextEncoder();
export function gmailB64url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s: string): string {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
function findPart(p: Part | undefined, mime: string): string {
  if (!p) return '';
  if (p.mimeType === mime && p.body?.data) return fromB64url(p.body.data);
  for (const c of p.parts ?? []) { const t = findPart(c, mime); if (t) return t; }
  return '';
}
/** Prefer text/plain anywhere in the tree; fall back to text/html with tags stripped. */
function plainText(p: Part | undefined): string {
  return findPart(p, 'text/plain') || findPart(p, 'text/html').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
/** "Asha Rao <asha@x.in>" → { name, email } */
export function parseAddress(v: string): { name: string; email: string } {
  const m = v.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  return m ? { name: m[1].trim(), email: m[2].trim().toLowerCase() } : { name: '', email: v.trim().toLowerCase() };
}
export function messageToRow(m: Msg): Row {
  const h = Object.fromEntries((m.payload?.headers ?? []).map((x) => [x.name.toLowerCase(), x.value]));
  const from = parseAddress(str(h.from));
  return {
    id: m.id, thread_id: str(m.threadId), from: str(h.from), from_email: from.email, from_name: from.name, to: str(h.to),
    subject: str(h.subject), date: new Date(Number(m.internalDate) || Date.parse(str(h.date)) || 0).toISOString(),
    snippet: str(m.snippet), body_text: plainText(m.payload).slice(0, GMAIL_BODY_MAX), labels: (m.labelIds ?? []).join(','),
  };
}

/** Plain-text RFC 2822 message; every header value checked for CR/LF (header injection). */
export function buildMime(to: string, subject: string, body: string, fromName?: string, fromEmail?: string): string {
  for (const v of [to, subject, fromName ?? '']) if (/[\r\n]/.test(v)) throw new ConnectorError('client', 'Line breaks are not allowed in email headers');
  if (!EMAIL_RE.test(to)) throw new ConnectorError('client', 'Recipient is not a valid email');
  const word = (s: string) => `=?UTF-8?B?${btoa(String.fromCharCode(...gmailEnc.encode(s)))}?=`;
  const lines = [
    ...(fromName && fromEmail ? [`From: ${word(fromName)} <${fromEmail}>`] : []),
    `To: ${to}`, `Subject: ${word(subject)}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    gmailB64url(gmailEnc.encode(body)).replace(/-/g, '+').replace(/_/g, '/').replace(/(.{76})/g, '$1\r\n'),
  ];
  return lines.join('\r\n');
}

export function gmailType(h: GmailHosts = GMAIL): ConnectorType {
  async function call(ctx: Ctx, path: string, init: { method?: string; body?: string } = {}) {
    if (!ctx.secrets.refresh_token) throw new ConnectorError('config', 'Connect with Google first');
    const t = await googleAccessToken(ctx, h.tokenUrl, 'https://www.googleapis.com/auth/gmail.readonly');
    return httpCall(ctx, { url: `${h.api}/${path}`, method: init.method ?? 'GET', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: init.body })
      .catch((e) => {
        if (e instanceof ConnectorError && e.status === 403) throw new ConnectorError('auth', 'Gmail access was not granted — connect with Google again and allow Gmail', { status: 403 });
        throw e;
      });
  }
  return {
    key: 'gmail',
    version: '1.0.0',
    directions: ['pull', 'push'],
    secretKeys: ['refresh_token'],
    async test(ctx: Ctx): Promise<TestResult> {
      const checks = [];
      try {
        const p = parseJson((await call(ctx, 'profile')).text) as { emailAddress?: string; messagesTotal?: number };
        checks.push({ label: 'Gmail account', ok: true, detail: str(p.emailAddress) });
        if (str(ctx.config.mode) !== 'send') {
          const q = str(ctx.config.query);
          const l = parseJson((await call(ctx, `messages?maxResults=1&q=${encodeURIComponent(q)}`)).text) as { resultSizeEstimate?: number };
          checks.push({ label: 'Search', ok: true, detail: `${q || 'all mail'} · about ${Number(l.resultSizeEstimate ?? 0)} matching` });
        }
        return { ok: true, checks, message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach Gmail');
        checks.push({ label: 'Connection', ok: false, detail: err.message });
        return { ok: false, checks, message: err.message, code: err.code };
      }
    },
    async discover(ctx: Ctx): Promise<SourceColumn[]> {
      if (str(ctx.config.mode) === 'send') return ['to', 'subject', 'body'].map((name) => ({ name, type: 'text' as const }));
      return ['id', 'thread_id', 'from', 'from_email', 'from_name', 'to', 'subject', 'date', 'snippet', 'body_text', 'labels']
        .map((name) => ({ name, type: name === 'date' ? 'date' as const : 'text' as const }));
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const cur = (cursorIn ?? {}) as Cursor;
      // Mid-run resume keeps the run's own lower bound; a fresh run starts after the newest message seen last time.
      const since = cur.pageToken !== undefined ? cur.since : cur.maxSeen ?? cur.since;
      let maxSeen = cur.maxSeen ?? since ?? 0;
      let token = cur.pageToken;
      const q = [str(ctx.config.query), since ? `after:${Math.floor(since / 1000)}` : ''].filter(Boolean).join(' ');
      do {
        const l = parseJson((await call(ctx, `messages?maxResults=${GMAIL_PAGE}&q=${encodeURIComponent(q)}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`)).text) as { messages?: Array<{ id: string }>; nextPageToken?: string };
        const rows: Row[] = [];
        const rejected: RejectedRow[] = [];
        for (const [i, m] of (l.messages ?? []).entries()) {
          try {
            const full = parseJson((await call(ctx, `messages/${encodeURIComponent(m.id)}?format=full`)).text) as Msg;
            const t = Number(full.internalDate) || 0;
            if (since && t <= since) continue;
            maxSeen = Math.max(maxSeen, t);
            rows.push(messageToRow(full));
          } catch (e) {
            if (e instanceof ConnectorError && e.code === 'not_found') { rejected.push({ index: i, reason: 'message deleted' }); continue; }
            throw e;
          }
        }
        token = l.nextPageToken;
        yield { rows, rejected, cursor: token ? { pageToken: token, since, maxSeen } : { maxSeen }, done: !token };
      } while (token);
    },
    async push(ctx: Ctx, rows: Row[]): Promise<PushResult> {
      const failed: RejectedRow[] = [];
      let sent = 0;
      const fromName = str(ctx.config.from_name).trim();
      const fromEmail = fromName ? str((parseJson((await call(ctx, 'profile')).text) as { emailAddress?: string }).emailAddress) : '';
      for (const [i, r] of rows.entries()) {
        if (i >= GMAIL_MAX_SEND) { failed.push({ index: i, reason: 'over the per-run limit; sent next run' }); continue; }
        try {
          const raw = gmailB64url(gmailEnc.encode(buildMime(str(r.to).trim(), str(r.subject), str(r.body ?? r.text), fromName || undefined, fromEmail || undefined)));
          await call(ctx, 'messages/send', { method: 'POST', body: JSON.stringify({ raw }) });
          sent += 1;
        } catch (e) {
          if (e instanceof ConnectorError && (e.code === 'auth' || e.code === 'config')) throw e;
          failed.push({ index: i, reason: e instanceof Error ? e.message : 'failed' });
        }
      }
      return { sent, failed };
    },
  };
}
