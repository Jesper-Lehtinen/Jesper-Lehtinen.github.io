// Shared application state, its seven setters, the light-pollution mapping and
// the time-zone helpers (R-STATE-01 … R-STATE-04, R-LOC-01 … R-LOC-05).
//
// Every setter is pure: it validates, returns a new state object and leaves its
// argument untouched. Local wall-clock resolution uses `Intl.DateTimeFormat`
// offsets, so a real IANA zone (including its DST transitions) is honoured and
// never a fixed offset.

import { payload } from './data/payloads.js';
import { PLANETS } from './astro/planets.js';
import { julianDateFromUnixMs, julianDateFromUtc, utcIsoFromJulianDate } from './astro/time.js';
import { requireFinite, requireObject, requireString, requireValue } from './astro/util.js';

const UNIX_EPOCH_JD = 2440587.5;
const MS_PER_DAY = 86400000;
const MINUTES_PER_DAY = 1440;
const VIEWS = ['dome', 'orrery', 'planner'];

const formatterCache = new Map();

function formatterFor(tzId) {
  let formatter = formatterCache.get(tzId);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tzId,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(tzId, formatter);
  }
  return formatter;
}

/** Throw `INVALID_TIMEZONE` unless `Intl.DateTimeFormat` accepts the zone (R-LOC-02). */
function requireTimezone(tzId) {
  const value = requireString(tzId, 'tzId', 'REQUIRED');
  try {
    formatterFor(value);
  } catch {
    throw new RangeError(`INVALID_TIMEZONE: ${value} is not an IANA time zone`);
  }
  return value;
}

function wallClockParts(tzId, epochMs) {
  const parts = formatterFor(tzId).formatToParts(new Date(epochMs));
  const values = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      values[part.type] = part.value;
    }
  }
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

function wallClockMs(tzId, epochMs) {
  const parts = wallClockParts(tzId, epochMs);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function offsetMinutesAtMs(tzId, epochMs) {
  return Math.round((wallClockMs(tzId, epochMs) - epochMs) / 60000);
}

function millisecondsFromJulianDate(jdUt) {
  return Math.round((jdUt - UNIX_EPOCH_JD) * MS_PER_DAY);
}

function daysInMonth(year, month) {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function parseLocalDate(dateLocal) {
  const text = requireString(dateLocal, 'dateLocal', 'INVALID_TIME');
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!match) {
    throw new RangeError('INVALID_TIME: dateLocal must be YYYY-MM-DD');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new RangeError(`INVALID_TIME: ${dateLocal} is not a real date`);
  }
  return { year, month, day };
}

function requireMinutesOfDay(value) {
  const minutes = requireFinite(value, 'minutesOfDay', 'OUT_OF_RANGE');
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > MINUTES_PER_DAY - 1) {
    throw new RangeError('OUT_OF_RANGE: minutesOfDay must be an integer in 0..1439');
  }
  return minutes;
}

function pad(value, width) {
  return String(value).padStart(width, '0');
}

function locationFromPreset(preset) {
  return {
    presetId: preset.id,
    latDeg: preset.latDeg,
    lonEastDeg: preset.lonEastDeg,
    heightM: preset.heightM,
    tzId: preset.tzId,
  };
}

/** Time-zone offset in minutes east of UTC at `jdUt` (R-LOC-04). */
export function tzOffsetMinutes(tzId, jdUt) {
  requireTimezone(tzId);
  const jd = requireFinite(jdUt, 'jdUt');
  return offsetMinutesAtMs(tzId, millisecondsFromJulianDate(jd));
}

/** Local calendar date and minute of day of a UTC instant (R-LOC-05). */
export function localFromUtc(tzId, iso) {
  requireTimezone(tzId);
  const jdUt = julianDateFromUtc(iso);
  const parts = wallClockParts(tzId, millisecondsFromJulianDate(jdUt));
  return {
    dateLocal: `${pad(parts.year, 4)}-${pad(parts.month, 2)}-${pad(parts.day, 2)}`,
    minutesOfDay: parts.hour * 60 + parts.minute,
  };
}

/**
 * Resolve a local wall clock to a UTC instant (R-LOC-05).
 *
 * A local time that does not exist (spring-forward gap) resolves with the
 * offset in force before the gap; an ambiguous local time (fall-back) resolves
 * to its first occurrence.
 */
export function utcFromLocal(local, tzId) {
  const input = requireObject(local, 'local');
  requireTimezone(tzId);
  const { year, month, day } = parseLocalDate(input.dateLocal);
  const minutesOfDay = requireMinutesOfDay(input.minutesOfDay);
  const clock = Date.UTC(year, month - 1, day, 0, 0, 0) + minutesOfDay * 60000;

  const beforeOffset = offsetMinutesAtMs(tzId, clock - MS_PER_DAY);
  const afterOffset = offsetMinutesAtMs(tzId, clock + MS_PER_DAY);
  const candidates = [];
  for (const offset of beforeOffset === afterOffset ? [beforeOffset] : [beforeOffset, afterOffset]) {
    const instant = clock - offset * 60000;
    if (offsetMinutesAtMs(tzId, instant) === offset) {
      candidates.push(instant);
    }
  }

  let instantMs;
  if (candidates.length === 0) {
    // Non-existent local time: the offset in force before the gap.
    instantMs = clock - beforeOffset * 60000;
  } else {
    instantMs = Math.min(...candidates);
  }
  return utcIsoFromJulianDate(julianDateFromUnixMs(instantMs));
}

/** Limiting magnitude of a Bortle class: `7.5 - 0.5 (bortle - 1)` (R-STATE-04). */
export function limitingMagnitudeFor(bortle) {
  const value = requireFinite(bortle, 'bortle', 'OUT_OF_RANGE');
  if (!Number.isInteger(value) || value < 1 || value > 9) {
    throw new RangeError('OUT_OF_RANGE: bortle must be an integer in 1..9');
  }
  return 7.5 - 0.5 * (value - 1);
}

/** The curated presets of R-DATA-06, read from the installed payload. */
function presets() {
  return payload('locations').presets;
}

/** The R-STATE-01 default state, a fresh object on each call. */
export function createState() {
  const available = presets();
  const preset = available.find((entry) => entry.id === 'helsinki') || available[0];
  return {
    version: 1,
    location: locationFromPreset(preset),
    timeUtc: '2024-01-15T17:30:00Z',
    activeView: 'dome',
    bortle: 4,
    limitingMagnitude: 6.0,
    constellationOverlay: true,
    selectedPlanetId: null,
    scrubber: { dateLocal: '2024-01-15', minutesOfDay: 1170 },
  };
}

function withChanges(state, changes) {
  const base = requireObject(state, 'state');
  return {
    version: base.version,
    location: base.location,
    timeUtc: base.timeUtc,
    activeView: base.activeView,
    bortle: base.bortle,
    limitingMagnitude: base.limitingMagnitude,
    constellationOverlay: base.constellationOverlay,
    selectedPlanetId: base.selectedPlanetId,
    scrubber: base.scrubber,
    ...changes,
  };
}

/**
 * Validate a location against the R-LOC-02 table without changing anything.
 *
 * Returns `{ok: true}` or `{ok: false, code}`; the codes are the R-ERR-01 ones
 * the location control surfaces in `#status-line[data-error-code]`.
 */
export function validateLocation(location) {
  const value = requireObject(location, 'location');
  const numeric = (input, name) => {
    if (input === null || input === undefined) {
      return { code: 'NOT_A_NUMBER' };
    }
    const text = typeof input === 'string' ? input.trim() : input;
    if (text === '') {
      return { code: 'NOT_A_NUMBER' };
    }
    const number = Number(text);
    if (!Number.isFinite(number)) {
      return { code: 'NOT_A_NUMBER' };
    }
    return { number, name };
  };
  const lat = numeric(value.latDeg, 'latDeg');
  if (lat.code) {
    return { ok: false, code: lat.code };
  }
  if (lat.number < -90 || lat.number > 90) {
    return { ok: false, code: 'LAT_OUT_OF_RANGE' };
  }
  const lon = numeric(value.lonEastDeg, 'lonEastDeg');
  if (lon.code) {
    return { ok: false, code: lon.code };
  }
  if (lon.number < -180 || lon.number > 180) {
    return { ok: false, code: 'LON_OUT_OF_RANGE' };
  }
  if (value.heightM !== undefined && value.heightM !== null) {
    const height = numeric(value.heightM, 'heightM');
    if (height.code) {
      return { ok: false, code: height.code };
    }
    if (height.number < -500 || height.number > 9000) {
      return { ok: false, code: 'HEIGHT_OUT_OF_RANGE' };
    }
  }
  if (value.tzId === undefined || value.tzId === null || String(value.tzId).trim() === '') {
    return { ok: false, code: 'REQUIRED' };
  }
  try {
    requireTimezone(String(value.tzId));
  } catch {
    return { ok: false, code: 'INVALID_TIMEZONE' };
  }
  return { ok: true };
}

/** Set the location, normalising the longitude onto `[-180, 180)` (R-LOC-02, R-LOC-03). */
export function setLocation(state, location) {
  requireObject(state, 'state');
  const value = requireObject(location, 'location');
  const preset = value.presetId === undefined || value.presetId === null
    ? null
    : presets().find((entry) => entry.id === value.presetId) || null;
  if (value.presetId !== undefined && value.presetId !== null && preset === null) {
    throw new RangeError(`OUT_OF_RANGE: ${value.presetId} is not a curated preset`);
  }
  const source = preset === null
    ? value
    : {
        presetId: preset.id,
        latDeg: value.latDeg === undefined ? preset.latDeg : value.latDeg,
        lonEastDeg: value.lonEastDeg === undefined ? preset.lonEastDeg : value.lonEastDeg,
        heightM: value.heightM === undefined ? preset.heightM : value.heightM,
        tzId: value.tzId === undefined ? preset.tzId : value.tzId,
      };

  const latDeg = requireFinite(source.latDeg, 'latDeg');
  if (latDeg < -90 || latDeg > 90) {
    throw new RangeError('LAT_OUT_OF_RANGE: latitude must lie in [-90, 90]');
  }
  const rawLon = requireFinite(source.lonEastDeg, 'lonEastDeg');
  if (rawLon < -540 || rawLon > 540) {
    throw new RangeError('LON_OUT_OF_RANGE: longitude cannot be normalised');
  }
  // R-LOC-03: the stored longitude lives on [-180, 180); an in-range value is
  // kept bit-exact so a preset round-trips, and 180 becomes -180.
  let lonEastDeg = rawLon;
  if (rawLon === 180) {
    lonEastDeg = -180;
  } else if (rawLon > 180 || rawLon < -180) {
    lonEastDeg = ((rawLon + 540) % 360) - 180;
  }
  const heightM = source.heightM === undefined ? 0 : requireFinite(source.heightM, 'heightM');
  if (heightM < -500 || heightM > 9000) {
    throw new RangeError('HEIGHT_OUT_OF_RANGE: height must lie in [-500, 9000] m');
  }
  const tzId = requireTimezone(source.tzId);

  return withChanges(state, {
    location: {
      presetId: preset === null ? null : preset.id,
      latDeg,
      lonEastDeg: lonEastDeg === 0 ? 0 : lonEastDeg,
      heightM,
      tzId,
    },
  });
}

/** Set the instant from an RFC 3339 UTC timestamp, resynchronising the scrubber. */
export function setTimeUtc(state, iso) {
  requireObject(state, 'state');
  const jdUt = julianDateFromUtc(iso);
  const timeUtc = utcIsoFromJulianDate(jdUt);
  return withChanges(state, {
    timeUtc,
    scrubber: localFromUtc(state.location.tzId, timeUtc),
  });
}

/** Set the instant from a local date plus a minute of day (R-STATE-02). */
export function setLocalDateTime(state, local) {
  const base = requireObject(state, 'state');
  const input = requireObject(local, 'local');
  const { year, month, day } = parseLocalDate(input.dateLocal);
  const minutesOfDay = requireMinutesOfDay(input.minutesOfDay);
  const dateLocal = `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
  const timeUtc = utcFromLocal({ dateLocal, minutesOfDay }, base.location.tzId);
  return withChanges(base, {
    timeUtc,
    scrubber: { dateLocal, minutesOfDay },
  });
}

/** Set the Bortle class and its derived limiting magnitude (R-STATE-04). */
export function setBortle(state, bortle) {
  const base = requireObject(state, 'state');
  const value = limitingMagnitudeFor(bortle);
  return withChanges(base, { bortle, limitingMagnitude: value });
}

/** Set the active view: `dome`, `orrery` or `planner`. */
export function setView(state, view) {
  const base = requireObject(state, 'state');
  requireValue(view, 'view');
  if (typeof view !== 'string' || !VIEWS.includes(view)) {
    throw new RangeError(`OUT_OF_RANGE: ${view} is not a view`);
  }
  return withChanges(base, { activeView: view });
}

/** Enable or disable the constellation overlay. */
export function setConstellationOverlay(state, enabled) {
  const base = requireObject(state, 'state');
  requireValue(enabled, 'enabled');
  if (typeof enabled !== 'boolean') {
    throw new RangeError('OUT_OF_RANGE: the constellation overlay is a boolean');
  }
  return withChanges(base, { constellationOverlay: enabled });
}

/** Select a planet of `PLANETS`, or clear the selection with `null`. */
export function setSelectedPlanet(state, idOrNull) {
  const base = requireObject(state, 'state');
  if (idOrNull === undefined) {
    throw new TypeError('idOrNull is required (use null to clear the selection)');
  }
  if (idOrNull !== null && (typeof idOrNull !== 'string' || !PLANETS.includes(idOrNull))) {
    throw new RangeError(`OUT_OF_RANGE: ${idOrNull} is not a selectable planet`);
  }
  return withChanges(base, { selectedPlanetId: idOrNull });
}

let currentState = null;

/** The live state of the running application (browser wiring of R-LAY-07.3). */
export function getState() {
  if (currentState === null) {
    currentState = createState();
  }
  return currentState;
}

/** Store the live state so `getState()` reflects the rendered scene. */
export function storeState(state) {
  currentState = requireObject(state, 'state');
  return currentState;
}
