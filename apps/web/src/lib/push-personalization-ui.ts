// UI helpers for Web Push personalisation (D-035): time zones, preview text, token problems.
import { renderTokens, scanTokens } from '@/lib/push-personalization';

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function timeZones(): string[] {
  try {
    const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone');
    if (list && list.length) return list.includes('UTC') ? list : ['UTC', ...list];
  } catch {
    /* older browser */
  }
  return ['UTC', 'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York'];
}

/** Preview text: system values and fallbacks filled; a column with no fallback shows as ‹column›. */
export function previewText(text: string, tz: string, sample: Record<string, string> = {}): string {
  if (!text.includes('{{')) return text;
  const named: Record<string, string> = { ...sample };
  for (const c of scanTokens(text).columns) if (!named[c]) named[c] = '';
  // Fill columns with a visible placeholder only when they have no sample value and no fallback.
  const withMarkers = text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.]{0,63})\s*\}\}/g, (all, name: string) =>
    name.toLowerCase().startsWith('system.') || named[name] ? all : `‹${name}›`,
  );
  return renderTokens(withMarkers, named, { now: new Date(), tz });
}

/** Problems with the tokens of a message, plus columns the previous step does not have (when known). */
export function tokenProblems(texts: string[], columns: string[]): string[] {
  const scan = scanTokens(...texts);
  const out = [...scan.problems];
  if (columns.length) {
    const unknown = scan.columns.filter((c) => !columns.includes(c));
    if (unknown.length) out.push(`The step before this one has no column ${unknown.map((c) => `{{${c}}}`).join(', ')}. Check the name or the workflow.`);
  }
  return out;
}
