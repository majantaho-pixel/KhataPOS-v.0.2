export const PAKISTAN_TIMEZONE = 'Asia/Karachi';
export const PAKISTAN_UTC_OFFSET_MS = 5 * 60 * 60 * 1000;
export const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export type PakistanDatePreset = 'all' | 'today' | 'yesterday' | '7d' | 'monthly';

export interface TimeRangeBounds {
  startMs: number | null;
  endMs: number | null;
}

export interface PakistanDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  dateKey: string; // YYYY-MM-DD
}

/**
 * Computes Pakistan (Asia/Karachi, UTC+5) calendar date parts for an epoch timestamp.
 * Pakistan Standard Time has no DST transitions, so fixed UTC+5 matches Asia/Karachi
 * identically across all Node.js and browser host timezones.
 */
export function getPakistanDateParts(ms: number = Date.now()): PakistanDateParts {
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  const shifted = new Date(safeMs + PAKISTAN_UTC_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, dateKey };
}

/**
 * Returns the UTC epoch ms for 00:00:00.000+05:00 of the Pakistan calendar date
 * corresponding to the given timestamp or ISO string.
 */
export function getPakistanDayStartMs(dateOrMs: number | string = Date.now()): number {
  const ms = typeof dateOrMs === 'number' ? dateOrMs : Date.parse(dateOrMs);
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  const { year, month, day } = getPakistanDateParts(safeMs);
  return Date.UTC(year, month - 1, day) - PAKISTAN_UTC_OFFSET_MS;
}

/**
 * Parses a YYYY-MM-DD date input as 00:00:00.000+05:00 in Pakistan Standard Time.
 */
export function parsePakistanDateInputToStartMs(dateStr: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utc - PAKISTAN_UTC_OFFSET_MS;
}

/**
 * Computes inclusive [startMs, endMs] bounds in Pakistan local time (Asia/Karachi):
 * - all: unbounded
 * - today: 00:00:00.000 PKT today through 23:59:59.999 PKT today
 * - yesterday: 00:00:00.000 PKT yesterday through 23:59:59.999 PKT yesterday
 * - 7d: rolling 7 calendar days including today (today + 6 previous days)
 * - monthly: rolling 30 calendar days including today (today + 29 previous days)
 */
export function getPakistanDateRangeBounds(
  preset: PakistanDatePreset,
  nowMs: number = Date.now()
): TimeRangeBounds {
  if (preset === 'all') {
    return { startMs: null, endMs: null };
  }
  const todayStart = getPakistanDayStartMs(nowMs);
  const todayEnd = todayStart + ONE_DAY_MS - 1;

  if (preset === 'today') {
    return { startMs: todayStart, endMs: todayEnd };
  }
  if (preset === 'yesterday') {
    return { startMs: todayStart - ONE_DAY_MS, endMs: todayStart - 1 };
  }
  if (preset === '7d') {
    return { startMs: todayStart - 6 * ONE_DAY_MS, endMs: todayEnd };
  }
  // 'monthly' => Rolling 30-day period ending today (today + 29 prior days)
  return { startMs: todayStart - 29 * ONE_DAY_MS, endMs: todayEnd };
}

export function isTimestampInRange(
  isoOrMs: string | number,
  bounds: TimeRangeBounds
): boolean {
  if (bounds.startMs === null && bounds.endMs === null) {
    return true;
  }
  const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ts)) return false;
  if (bounds.startMs !== null && ts < bounds.startMs) return false;
  if (bounds.endMs !== null && ts > bounds.endMs) return false;
  return true;
}

export function formatPakistanShortDate(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: PAKISTAN_TIMEZONE,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(ts));
  } catch {
    return getPakistanDateParts(ts).dateKey;
  }
}

export function formatPakistanDateTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: PAKISTAN_TIMEZONE,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ts));
  } catch {
    return getPakistanDateParts(ts).dateKey;
  }
}
