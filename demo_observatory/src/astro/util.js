// Shared argument validation and angle helpers for the astronomy modules.
//
// Nothing in this file is part of the public surface of `src/astro/index.js`
// (R-ARCH-05). It exists so every module rejects a null/undefined required
// argument with a TypeError (AC-ARCH-05.3) and every rejected *value* with a
// RangeError carrying an R-ERR-01 code (AC-ERR-01.1, AC-ERR-01.3).

/** Throw a TypeError when a required argument is null or undefined. */
export function requireValue(value, name) {
  if (value === null || value === undefined) {
    throw new TypeError(`${name} is required`);
  }
  return value;
}

/** Throw a TypeError unless `value` is a plain (non-array) object. */
export function requireObject(value, name) {
  requireValue(value, name);
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
  return value;
}

/**
 * Coerce a numeric argument to a finite number.
 *
 * `null`/`undefined` throw a TypeError (AC-ARCH-05.3); any other unusable
 * value throws a RangeError whose message begins with the R-ERR-01 code
 * (AC-ERR-01.1). Numeric strings are accepted so form controls can feed the
 * pure layer directly.
 */
export function requireFinite(value, name, code = 'NOT_A_NUMBER') {
  if (value === null || value === undefined) {
    throw new TypeError(`${name} is required`);
  }
  if (typeof value === 'string') {
    if (value.trim() === '') {
      throw new RangeError(`${code}: ${name} is empty`);
    }
  }
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) {
    throw new RangeError(`${code}: ${name} must be a finite number`);
  }
  return number;
}

/** Require a non-blank string. */
export function requireString(value, name, code = 'REQUIRED') {
  requireValue(value, name);
  if (typeof value !== 'string') {
    throw new RangeError(`${code}: ${name} must be text`);
  }
  if (value.trim() === '') {
    throw new RangeError(`${code}: ${name} is empty`);
  }
  return value;
}

/** Normalise an angle in degrees to `[0, 360)` without producing `-0`. */
export function normaliseDegrees(value) {
  let angle = value % 360;
  if (angle < 0) {
    angle += 360;
  }
  if (angle >= 360) {
    angle -= 360;
  }
  return angle === 0 ? 0 : angle;
}

/** Round to `places` decimal places, returning a number (never a string). */
export function roundTo(value, places) {
  const factor = 10 ** places;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}
