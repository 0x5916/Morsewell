import { scoreGrade } from '#lib/score.ts';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';

const caches = new Map<string, Intl.DateTimeFormat | Intl.NumberFormat>();
function cached<T extends Intl.DateTimeFormat | Intl.NumberFormat>(
  k: string,
  mk: (l: string) => T
): T {
  const locale = getLocale(),
    key = `${k}:${locale}`;
  let fmt = caches.get(key) as T | undefined;
  if (!fmt) caches.set(key, (fmt = mk(locale)));
  return fmt;
}
const dateFmt = (k: string, o: Intl.DateTimeFormatOptions) =>
  cached(k, (l) => new Intl.DateTimeFormat(l, o));
const fmtDate = (
  v: string | number | Date | undefined,
  k: string,
  o: Intl.DateTimeFormatOptions
) => {
  if (v === undefined || v === '') return '';
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? '' : dateFmt(k, o).format(d);
};

export const formatDate = (value?: string) =>
  fmtDate(value, 'date', { year: 'numeric', month: 'short', day: 'numeric' });
export const formatDateTime = (value: string | number | Date) =>
  fmtDate(value, 'dt', { dateStyle: 'medium', timeStyle: 'short' });
export const formatLongDate = (value: string | number | Date) =>
  fmtDate(value, 'long', { year: 'numeric', month: 'long', day: 'numeric' });
export const formatWeekday = (index: number) =>
  dateFmt('weekday', { weekday: 'long', timeZone: 'UTC' }).format(
    Date.UTC(2024, 0, 7 + (Number.isInteger(index) ? Math.min(Math.max(index, 0), 6) : 0))
  );
export const formatPercent = (value: number) =>
  Number.isFinite(value)
    ? cached(
        'pct',
        (l) => new Intl.NumberFormat(l, { style: 'percent', maximumFractionDigits: 0 })
      ).format(value)
    : '';
export const authorLabel = (author: { username?: string } | null | undefined) =>
  author?.username ?? m.forum_community_member();
export const formatClock = (seconds: number) => {
  const safe = Number.isFinite(seconds) ? Math.max(seconds, 0) : 0;
  return `${Math.floor(safe / 60)}:${String(Math.floor(safe % 60)).padStart(2, '0')}`;
};
export const accuracyClass = (value: number) => `acc-${scoreGrade(value)}`;
