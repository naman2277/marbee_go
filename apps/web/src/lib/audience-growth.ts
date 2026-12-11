// Pure growth helpers for the audience detail page (tested in tests/audience-list.test.ts).

/** Change between the last point and the last point on or before `daysBack` days ago (null when unknown). */
export function growthChange(points: { day: string; count: number }[], daysBack: number): { abs: number; pct: number | null } | null {
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  const cutoff = new Date(new Date(last.day).getTime() - daysBack * 86_400_000).toISOString().slice(0, 10);
  const base = [...points].reverse().find((p) => p.day <= cutoff) ?? points[0];
  if (base === last) return null;
  return { abs: last.count - base.count, pct: base.count ? Math.round(((last.count - base.count) / base.count) * 100) : null };
}
