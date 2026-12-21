// Slack connector (D-063): post one message per record to a channel with a bot token (scope chat:write).
// Host pinned to slack.com. Slack answers HTTP 200 with {ok:false,error} for most failures; those are mapped to
// connector error codes. Record values are escaped so a record can't @-mention a channel or inject links.

import { ConnectorError, httpCall, parseJson, str } from './core.ts';
import type { ConnectorType, Ctx, PushResult, RejectedRow, Row, TestResult } from './core.ts';

export const SLACK_API = 'https://slack.com/api';
const SLACK_MAX_PER_PUSH = 50;
const SLACK_AUTH_ERRORS = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'missing_scope', 'no_permission']);
const SLACK_CONFIG_ERRORS = new Set(['channel_not_found', 'not_in_channel', 'is_archived', 'msg_too_long', 'no_text', 'restricted_action']);

/** Escape for Slack mrkdwn: & < > are the only control characters (they start mentions and links). */
export const slackEscape = (v: unknown) => str(typeof v === 'object' && v !== null ? JSON.stringify(v) : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** "New lead: {{name}} ({{email}})" → values from the record (escaped); no template → "key: value" lines. */
export function renderSlack(template: string, row: Row): string {
  if (!template.trim()) return Object.entries(row).slice(0, 20).map(([k, v]) => `*${slackEscape(k)}*: ${slackEscape(v)}`).join('\n');
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, k: string) => slackEscape(row[k]));
}

export function slackType(base = SLACK_API): ConnectorType {
  async function call(ctx: Ctx, method: string, body?: Record<string, unknown>) {
    const token = str(ctx.secrets.bot_token);
    if (!/^xox[bp]-/.test(token)) throw new ConnectorError('config', 'Bot token should start with xoxb-');
    const res = await httpCall(ctx, {
      url: `${base}/${method}`, method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body ?? {}),
    });
    const j = parseJson(res.text, 'Slack response') as { ok?: boolean; error?: string; [k: string]: unknown };
    if (!j?.ok) {
      const e = str(j?.error) || 'unknown_error';
      if (SLACK_AUTH_ERRORS.has(e)) throw new ConnectorError('auth', `Slack refused the token (${e})`);
      if (SLACK_CONFIG_ERRORS.has(e)) throw new ConnectorError('config', e === 'not_in_channel' ? 'Invite the app to the channel first (/invite @your-app)' : `Slack: ${e.replace(/_/g, ' ')}`);
      throw new ConnectorError('client', `Slack: ${e.replace(/_/g, ' ')}`);
    }
    return { j, scopes: res.headers.get('x-oauth-scopes') ?? '' };
  }
  const channel = (ctx: Ctx) => {
    const c = str(ctx.config.channel).trim();
    if (!/^(#?[a-z0-9._-]{1,80}|[CGD][A-Z0-9]{6,})$/.test(c)) throw new ConnectorError('config', 'Channel should look like #leads or a channel ID');
    return c;
  };

  return {
    key: 'slack',
    version: '1.0.0',
    directions: ['push'],
    secretKeys: ['bot_token'],
    async test(ctx: Ctx): Promise<TestResult> {
      const checks = [];
      try {
        const { j, scopes } = await call(ctx, 'auth.test');
        checks.push({ label: 'Workspace', ok: true, detail: `${str(j.team)} as ${str(j.user)}` });
        if (scopes && !scopes.split(',').includes('chat:write')) throw new ConnectorError('auth', 'The app is missing the chat:write scope');
        const ch = channel(ctx);
        checks.push({ label: 'Channel', ok: true, detail: ch });
        return { ok: true, checks, message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach Slack');
        checks.push({ label: 'Connection', ok: false, detail: err.message });
        return { ok: false, checks, message: err.message, code: err.code };
      }
    },
    async push(ctx: Ctx, rows: Row[]): Promise<PushResult> {
      const ch = channel(ctx);
      const failed: RejectedRow[] = [];
      let sent = 0;
      const slice = rows.slice(0, SLACK_MAX_PER_PUSH);
      rows.slice(SLACK_MAX_PER_PUSH).forEach((_, i) => failed.push({ index: SLACK_MAX_PER_PUSH + i, reason: 'over the per-run limit; sent next run' }));
      for (let i = 0; i < slice.length; i += 1) {
        const text = renderSlack(str(ctx.config.message), slice[i]).slice(0, 3900);
        try {
          await call(ctx, 'chat.postMessage', { channel: ch, text, unfurl_links: false, unfurl_media: false });
          sent += 1;
        } catch (e) {
          if (e instanceof ConnectorError && (e.code === 'auth' || e.code === 'config')) throw e; // whole run is wrong
          failed.push({ index: i, reason: e instanceof Error ? e.message : 'failed' });
        }
        if (i < slice.length - 1) await ctx.env.sleep(1100); // Slack: ~1 message per second per channel
      }
      return { sent, failed };
    },
  };
}
