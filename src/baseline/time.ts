/**
 * Strict, clock-free timestamp helpers for the baseline model.
 * Parsing is deterministic for the same string and never reads the system time.
 *
 * Timestamps must use an explicit zone and at most millisecond precision.
 * Non-zero fractional digits beyond milliseconds are rejected rather than
 * silently truncated.
 */

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/u;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Parses an RFC 3339 timestamp with an explicit zone; returns epoch milliseconds. */
export function parseTimestamp(value: unknown): number | undefined {
  if (typeof value !== "string" || value.length > 40) {
    return undefined;
  }
  const match = TIMESTAMP.exec(value);
  if (match === null) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7] ?? "";
  const zone = match[8];
  if (
    !Number.isSafeInteger(year) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    zone === undefined
  ) {
    return undefined;
  }
  // Reject non-zero precision beyond milliseconds instead of truncating it.
  if (fraction.length > 3 && /[1-9]/u.test(fraction.slice(3))) {
    return undefined;
  }
  const milliseconds = Number(fraction.padEnd(3, "0").slice(0, 3));
  let epoch = Date.UTC(year, month - 1, day, hour, minute, second, milliseconds);
  if (year >= 0 && year <= 99) {
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, milliseconds);
    epoch = date.getTime();
  }
  if (!Number.isFinite(epoch)) {
    return undefined;
  }
  if (zone !== "Z") {
    const offsetHour = Number(zone.slice(1, 3));
    const offsetMinute = Number(zone.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) {
      return undefined;
    }
    const sign = zone.startsWith("+") ? 1 : -1;
    epoch -= sign * (offsetHour * 60 + offsetMinute) * 60_000;
  }
  return Number.isFinite(epoch) ? epoch : undefined;
}

/** Accepts only an explicit UTC timestamp ending in Z. */
export function parseStrictUtcTimestamp(value: unknown): number | undefined {
  return typeof value === "string" && value.endsWith("Z")
    ? parseTimestamp(value)
    : undefined;
}

export function normalizeTimestamp(value: string): string | undefined {
  const milliseconds = parseTimestamp(value);
  return milliseconds === undefined
    ? undefined
    : new Date(milliseconds).toISOString();
}
