import type { HistorySessionRecord } from '#lib/training/v2/types.ts';
import { sessionOccurredAt } from '#lib/training/v2/progress-summary.ts';

export const DAY_MS = 86_400_000;
type ProgressDay = { date: string; count: number };
export interface HeatmapCell {
  dateMs: number;
  dateKey: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
  outsideYear: boolean;
  beforeAccount: boolean;
  inFuture: boolean;
}

export const utcDayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
const weekMonday = (ms: number) => {
  const day = utcDayStart(ms);
  return day - ((((Math.floor(day / DAY_MS) + 3) % 7) + 7) % 7) * DAY_MS;
};
const yearBounds = (y: number) => [Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1)] as const;

export function progressRecordDays(items: HistorySessionRecord[]): ProgressDay[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const ms = item.status === 'completed' ? Date.parse(sessionOccurredAt(item)) : NaN;
    if (!Number.isNaN(ms)) {
      const date = new Date(ms).toISOString().slice(0, 10);
      counts.set(date, (counts.get(date) ?? 0) + 1);
    }
  }
  return [...counts].map(([date, count]) => ({ date, count }));
}

export function buildTrainingHabits(
  records: HistorySessionRecord[],
  year: number,
  todayMs: number
) {
  const [start, next] = yearBounds(year);
  const daySet = new Set<number>();
  for (const item of records) {
    if (item.status !== 'completed') continue;
    const ms = Date.parse(sessionOccurredAt(item));
    if (ms >= start && ms < next && ms <= todayMs) daySet.add(utcDayStart(ms));
  }
  const days = [...daySet].sort((a, b) => a - b);
  const weekdays = Array<number>(7).fill(0);
  let longestStreak = 0,
    streak = 0,
    prev = -Infinity;
  for (const day of days) {
    streak = day - prev === DAY_MS ? streak + 1 : 1;
    if (streak > longestStreak) longestStreak = streak;
    weekdays[new Date(day).getUTCDay()]++;
    prev = day;
  }
  return {
    activeDays: days.length,
    longestStreak,
    favoriteWeekday: days.length
      ? [1, 2, 3, 4, 5, 6, 0].reduce((best, d) => (weekdays[d] > weekdays[best] ? d : best))
      : null
  };
}

export function getAvailableYears(createdAtMs: number | null, currentYear: number): number[] {
  const start = createdAtMs === null ? currentYear : new Date(createdAtMs).getUTCFullYear();
  return Array.from({ length: Math.max(0, currentYear - start + 1) }, (_, i) => currentYear - i);
}

export function countSessionsForYear(items: ProgressDay[], year: number): number {
  const [start, next] = yearBounds(year);
  return items.reduce((sum, { date, count }) => {
    const ms = Date.parse(date);
    return ms >= start && ms < next ? sum + count : sum;
  }, 0);
}

export function buildHeatmap(
  items: ProgressDay[],
  createdAtMs: number | null,
  year: number,
  options: { todayMs: number; formatMonth: (ms: number) => string }
) {
  const [yearStart, yearNext] = yearBounds(year);
  const yearEnd = yearNext - DAY_MS,
    todayMs = utcDayStart(options.todayMs),
    accountStart = createdAtMs === null ? null : utcDayStart(createdAtMs);
  const startWeek = weekMonday(yearStart);
  const weekCount = Math.max(1, Math.floor((weekMonday(yearEnd) - startWeek) / (7 * DAY_MS)) + 1);
  const byDay = new Map<number, number>();
  let maxCount = 0;
  for (const { date, count } of items) {
    const dayMs = utcDayStart(Date.parse(date));
    if (
      dayMs >= yearStart &&
      dayMs <= yearEnd &&
      dayMs <= todayMs &&
      (accountStart === null || dayMs >= accountStart)
    ) {
      const next = (byDay.get(dayMs) ?? 0) + count;
      byDay.set(dayMs, next);
      if (next > maxCount) maxCount = next;
    }
  }
  const weeks = Array.from({ length: weekCount }, (_, w) => {
    const startMs = startWeek + w * 7 * DAY_MS;
    let monthLabel = '';
    const cells = Array.from({ length: 7 }, (_, d): HeatmapCell => {
      const dateMs = startMs + d * DAY_MS;
      if (!monthLabel && dateMs <= yearEnd && new Date(dateMs).getUTCDate() === 1)
        monthLabel = options.formatMonth(dateMs);
      const outsideYear = dateMs < yearStart || dateMs > yearEnd;
      const beforeAccount = accountStart !== null && dateMs < accountStart;
      const inFuture = dateMs > todayMs;
      const count = outsideYear || inFuture || beforeAccount ? 0 : (byDay.get(dateMs) ?? 0);
      const level = (
        !count ? 0 : maxCount <= 1 ? 4 : Math.min(4, Math.ceil((count / maxCount) * 4))
      ) as HeatmapCell['level'];
      return {
        dateMs,
        dateKey: String(dateMs),
        count,
        level,
        outsideYear,
        beforeAccount,
        inFuture
      };
    });
    return { startMs, monthLabel, cells };
  });
  if (weeks[0] && !weeks[0].monthLabel) weeks[0].monthLabel = options.formatMonth(weeks[0].startMs);
  return weeks;
}
