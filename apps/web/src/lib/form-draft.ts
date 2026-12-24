// Small rules of the form studio that a test can run without a browser.
import type { FormField, FormSettings } from './forms';

export type FormDraft = { fields: FormField[]; settings: FormSettings };

/** The database stores settings with its own order of keys. The same content must look the same, or a save looks like somebody else's change. */
const ordered = (_: string, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);

/** Without what only the server changes, so that publishing does not look like an edit. */
export const draftContent = (d: FormDraft) => JSON.stringify({ fields: d.fields, settings: { ...d.settings, live_version: undefined, published_at: undefined } }, ordered);

/** Questions that are shown only because of this one. */
export const dependsOn = (fields: FormField[], id: string) => { const f = fields.find((x) => x.id === id); return f ? fields.filter((x) => x.id !== id && x.condition?.field === f.name) : []; };

export const sameName = (a: string, b: string) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();
/** "Contact", then "Contact 2", "Contact 3"… */
export const freeFormName = (name: string, taken: string[]) => { let n = name.trim(), i = 2; while (taken.some((t) => sameName(t, n))) n = `${name.trim()} ${i++}`; return n; };

type Limits = { rate_limit_per_minute?: number; rate_limit_per_hour?: number; rate_limit_per_day?: number };
/** Nothing saved: the usual limit. 0 a minute and nothing else: no limit for one visitor. */
export const limitChoice = (b: Limits): 'usual' | 'none' | 'own' => {
  if (b.rate_limit_per_minute === undefined && !b.rate_limit_per_hour && !b.rate_limit_per_day) return 'usual';
  return b.rate_limit_per_minute === 0 && !b.rate_limit_per_hour && !b.rate_limit_per_day ? 'none' : 'own';
};
