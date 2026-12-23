/** A cell that starts like a formula would run in Excel; an apostrophe keeps it text. Plain numbers and phone numbers stay readable. */
export function csvCell(value: unknown): string {
  let v = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[\s]*[=+\-@\t\r]/.test(v) && !/^[+-]?\d[\d\s().]*$/.test(v)) v = `'${v}`;
  return `"${v.replace(/"/g, '""')}"`;
}
/** With a byte order mark, so that Excel reads Hindi and other scripts correctly. */
export const toCsv = (rows: unknown[][]): string => '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

/** Every page of a list, one after the other. Stops with an error above the limit instead of cutting rows off silently. */
export async function allPages<T>(page: (limit: number, offset: number) => Promise<{ total: number; rows: T[] }>, onProgress?: (done: number, total: number) => void, max = 50_000): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const r = await page(1000, out.length);
    if (r.total > max) throw new Error(`This is more than ${max.toLocaleString()} rows. Please choose a shorter time.`);
    out.push(...r.rows); onProgress?.(out.length, r.total);
    if (!r.rows.length || out.length >= r.total) return out;
  }
}
