// Julian date, sidereal time and hour angle (R-ALG-01 … R-ALG-04, R-TIME-01).
//
// The engine takes exactly one time argument, `jdUt`, on the UTC time scale
// treated as UT1 (R-ALG-02): no DUT1, no ΔT, no leap-second table.

import { normaliseDegrees, requireFinite, requireValue } from './util.js';

const UNIX_EPOCH_JD = 2440587.5;
const MS_PER_DAY = 86400000;
const DJ00 = 2451545.0;
const DJC = 36525.0;

const UTC_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/;

function daysInMonth(year, month) {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

/**
 * ERFA `cal2jd` integer Gregorian arithmetic: the day number is computed for
 * 0 h and the fraction of a day is added afterwards (R-ALG-01).
 */
function julianDateFromCalendarParts(year, month, day, hour, minute, second) {
  let y = year;
  let m = month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  let b = 0;
  const gregorian =
    year > 1582 || (year === 1582 && (month > 10 || (month === 10 && day >= 15)));
  if (gregorian) {
    const a = Math.floor(y / 100);
    b = 2 - a + Math.floor(a / 4);
  }
  const dayNumber =
    Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + b - 1524.5;
  const fraction = (hour * 3600 + minute * 60 + second) / 86400;
  return dayNumber + fraction;
}

function pad(value, width) {
  const text = String(value);
  return text.length >= width ? text : '0'.repeat(width - text.length) + text;
}

/** Proleptic-Gregorian calendar date from a day count relative to 1970-01-01. */
function civilFromUnixDays(dayCount) {
  const z = dayCount + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return { year: y + (m <= 2 ? 1 : 0), month: m, day: d };
}

/** Julian date from Unix milliseconds (R-ALG-01). */
export function julianDateFromUnixMs(ms) {
  return UNIX_EPOCH_JD + requireFinite(ms, 'ms') / MS_PER_DAY;
}

/**
 * Julian date from an RFC 3339 UTC timestamp (R-TIME-01, R-TIME-02).
 *
 * Only the `Z`-suffixed form with an optional `.fraction` is accepted; a blank
 * input throws `REQUIRED`, a seconds value of `60` throws
 * `LEAP_SECOND_UNSUPPORTED` and anything else unusable throws `INVALID_TIME`.
 */
export function julianDateFromUtc(iso) {
  requireValue(iso, 'iso');
  if (typeof iso !== 'string') {
    throw new RangeError('INVALID_TIME: timestamps are text');
  }
  const text = iso.trim();
  if (text === '') {
    throw new RangeError('REQUIRED: a timestamp is required');
  }
  const match = UTC_PATTERN.exec(text);
  if (!match) {
    throw new RangeError(`INVALID_TIME: ${iso} is not an RFC 3339 UTC timestamp`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7] === undefined ? 0 : Number(match[7]);
  if (second === 60) {
    throw new RangeError('LEAP_SECOND_UNSUPPORTED: seconds value 60 cannot be represented');
  }
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new RangeError(`INVALID_TIME: ${iso} is not a real instant`);
  }
  return julianDateFromCalendarParts(year, month, day, hour, minute, second) + fraction / 86400;
}

/**
 * Render the instant of `jdUt` rounded to the nearest whole second, halves
 * rounding up, never emitting fractional seconds (R-TIME-01).
 */
export function utcIsoFromJulianDate(jdUt) {
  const jd = requireFinite(jdUt, 'jdUt');
  const totalSeconds = Math.round((jd - UNIX_EPOCH_JD) * 86400);
  const dayCount = Math.floor(totalSeconds / 86400);
  const secondOfDay = totalSeconds - dayCount * 86400;
  const { year, month, day } = civilFromUnixDays(dayCount);
  const hour = Math.floor(secondOfDay / 3600);
  const minute = Math.floor((secondOfDay - hour * 3600) / 60);
  const second = secondOfDay - hour * 3600 - minute * 60;
  return (
    `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}` +
    `T${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}Z`
  );
}

/** Greenwich mean sidereal time, IAU 1982 polynomial (R-ALG-03). */
export function gmstDegrees(jdUt) {
  const jd = requireFinite(jdUt, 'jdUt');
  const t = (jd - DJ00) / DJC;
  const f = 86400 * (jd - Math.floor(jd));
  const sec = -19089.45159 + 8640184.812866 * t + 0.093104 * t * t - 6.2e-6 * t * t * t + f;
  return normaliseDegrees(sec / 240);
}

/** Local sidereal time, longitude east positive (R-ALG-04). */
export function localSiderealTimeDegrees(jdUt, lonEastDeg) {
  const jd = requireFinite(jdUt, 'jdUt');
  const lon = requireFinite(lonEastDeg, 'lonEastDeg');
  return normaliseDegrees(gmstDegrees(jd) + lon);
}

/** Hour angle in `[-180, 180)`, longitude east positive (R-ALG-04). */
export function hourAngleDegrees(jdUt, lonEastDeg, raDeg) {
  const lst = localSiderealTimeDegrees(jdUt, lonEastDeg);
  const ra = requireFinite(raDeg, 'raDeg');
  const angle = ((((lst - ra + 540) % 360) + 360) % 360) - 180;
  return angle === 0 ? 0 : angle;
}
