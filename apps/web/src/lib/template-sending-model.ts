// Pure helpers, tested in apps/web/tests/template-studio.test.ts.

export type AccountSender = { from_name?: string; from_email?: string; reply_to?: string; sender_id?: string };
export type SendingAccount = { id: string; name: string; providerType: string; isDefault: boolean; sender: AccountSender };

export type TemplateApproval = { note: string; by?: string; by_name?: string; at?: string };
export const APPROVAL_NOTE_MIN = 3;
export const APPROVAL_NOTE_MAX = 500;
export const approvalNoteOk = (note: string) => note.trim().length >= APPROVAL_NOTE_MIN && note.trim().length <= APPROVAL_NOTE_MAX;

const KEYS = ['from_name', 'from_email', 'reply_to', 'sender_id'] as const;

/** The sender saved on an account: directly, or per kind of traffic (marketing first, as templates are mostly that). */
export function describeSender(config: unknown): AccountSender {
  const c = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>;
  const traffic = (c.message_traffic ?? {}) as Record<string, { enabled?: boolean; config?: Record<string, unknown> } | undefined>;
  const places = [
    ...(['promotional', 'transactional'] as const).filter((t) => traffic[t]?.enabled !== false).map((t) => traffic[t]?.config),
    c,
  ];
  const read = (p: Record<string, unknown> | undefined) => {
    const out: AccountSender = {};
    for (const k of KEYS) if (typeof p?.[k] === 'string' && (p[k] as string).trim()) out[k] = (p[k] as string).trim();
    return out;
  };
  // One place only: never the name of one sender with the address of another.
  return places.map(read).find((s) => Object.keys(s).length > 0) ?? {};
}

/** The sender fields after choosing an account. A value that came from the account before goes away with it; own text stays when the new account has none. */
export function senderAfterPick<T extends AccountSender>(now: T, before: AccountSender | undefined, next: AccountSender | undefined): AccountSender {
  const out: AccountSender = {};
  for (const k of KEYS) out[k] = next?.[k] ?? (now[k] && now[k] === before?.[k] ? '' : (now[k] ?? ''));
  return out;
}

export type RuleChoice = { id: string; channels: string[]; position: number; enabled: boolean };
/** The workspace's rules that can apply to this channel. */
export const rulesForChannel = <R extends RuleChoice>(rules: R[], channel: string) => rules.filter((r) => !r.channels.length || r.channels.includes(channel));
