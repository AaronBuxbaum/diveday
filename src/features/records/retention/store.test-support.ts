export const DAY_MS = 24 * 60 * 60 * 1000;
export const NOW = new Date("2026-08-03T00:00:00.000Z");

export function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * DAY_MS);
}
