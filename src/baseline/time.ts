/**
 * Strict, clock-free timestamp helpers for the baseline model.
 * Parsing is deterministic for the same string and never reads the system time.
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
  if (zone !== "Z") {
    const offsetHour = Number(zone.slice(1, 3));
    const offsetMinute = Number(zone.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) {
      return undefined;
    }
  }
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : undefined;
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
