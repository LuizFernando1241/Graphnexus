/** Strict calendar validation; never truncate an invalid date into a valid one. */
export function normalizeDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}
export function boundedInteger(value: unknown, fallback: number, max: number, min = 1): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.trunc(value))) : fallback;
}
export function normalizeLinkIndex(value: unknown, count: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < count ? value : null;
}
export function normalizeRecurrence(value: unknown): string | null {
  if (typeof value !== 'string' || !/^every:[1-9]\d*:(day|week|month|custom_days)$/.test(value)) return null;
  return Number(value.split(':')[1]) <= 365 ? value : null;
}
