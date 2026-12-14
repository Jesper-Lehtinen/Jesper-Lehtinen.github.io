// ISS pass prediction from the bundled TLE snapshot (R-ISS-04 … R-ISS-08).
//
// A pass is a maximal contiguous interval with topocentric altitude > 0°; its
// peak is the instant of maximum altitude inside it, and passes whose peak is
// below `minPeakAltDeg` are discarded. The whole status envelope is returned so
// no caller re-derives it (AC-ARCH-05.5).

import { equatorialToHorizontal, observerGeocentricVectorKm, precessFromJ2000 } from './coords.js';
import { parseTle, propagateTeme } from './sgp4.js';
import { sunPosition } from './sun.js';
import { utcIsoFromJulianDate } from './time.js';
import { normaliseDegrees, requireFinite, requireObject } from './util.js';

const DEG = Math.PI / 180;
const DEFAULT_MAX_AGE_DAYS = 14;
const DEFAULT_STALE_AFTER_DAYS = 7;
const REFINEMENT_TOLERANCE_DAYS = 0.01 / 86400;

function horizontalAt(parsed, jdUt, observer) {
  const teme = propagateTeme(parsed, jdUt);
  if (teme.error !== null) {
    return null;
  }
  // Satellite parallax is large (about one Earth radius against a 400 km
  // altitude), so the observer's geocentric position must be subtracted before
  // the altitude is formed; `observerGeocentricVectorKm` rotates the WGS-84
  // site by the same Greenwich mean sidereal time the TEME state is expressed
  // against.
  const site = observerGeocentricVectorKm({
    latDeg: observer.latDeg,
    lonEastDeg: observer.lonEastDeg,
    heightM: observer.heightM === undefined ? 0 : observer.heightM,
    jdUt,
  });
  const dx = teme.xKm - site.xKm;
  const dy = teme.yKm - site.yKm;
  const dz = teme.zKm - site.zKm;
  const distance = Math.hypot(dx, dy, dz);
  if (!(distance > 0)) {
    return null;
  }
  const decDeg = Math.asin(dz / distance) / DEG;
  const raDeg = normaliseDegrees(Math.atan2(dy, dx) / DEG);
  const horizontal = equatorialToHorizontal({
    raDeg,
    decDeg,
    jdUt,
    latDeg: observer.latDeg,
    lonEastDeg: observer.lonEastDeg,
  });
  return { azDeg: horizontal.azDeg, altDeg: horizontal.altDeg };
}

/** Geometric, unrefracted Sun altitude at `jdUt` for one observer (R-ISS-07.3). */
function sunAltitudeDeg(jdUt, observer) {
  const sun = sunPosition(jdUt);
  const mean = precessFromJ2000({ raDeg: sun.raDeg, decDeg: sun.decDeg, jdUt });
  return equatorialToHorizontal({
    raDeg: mean.raDeg,
    decDeg: mean.decDeg,
    jdUt,
    latDeg: observer.latDeg,
    lonEastDeg: observer.lonEastDeg,
  }).altDeg;
}

/** Bisect the altitude zero crossing between an above and a below sample. */
function refineZeroCrossing(parsed, observer, jdAbove, jdBelow) {
  let above = jdAbove;
  let below = jdBelow;
  for (let iteration = 0; iteration < 40; iteration += 1) {
    if (Math.abs(below - above) <= REFINEMENT_TOLERANCE_DAYS) {
      break;
    }
    const middle = (above + below) / 2;
    const horizontal = horizontalAt(parsed, middle, observer);
    if (horizontal !== null && horizontal.altDeg > 0) {
      above = middle;
    } else {
      below = middle;
    }
  }
  return (above + below) / 2;
}

/** Instant of maximum altitude inside `[rise, set]` by ternary search. */
function refinePeak(parsed, observer, rise, set) {
  let low = rise;
  let high = set;
  for (let iteration = 0; iteration < 90; iteration += 1) {
    const third = (high - low) / 3;
    const left = low + third;
    const right = high - third;
    const leftHeight = horizontalAt(parsed, left, observer);
    const rightHeight = horizontalAt(parsed, right, observer);
    const leftAlt = leftHeight === null ? -90 : leftHeight.altDeg;
    const rightAlt = rightHeight === null ? -90 : rightHeight.altDeg;
    if (leftAlt < rightAlt) {
      low = left;
    } else {
      high = right;
    }
    if (high - low <= 1e-7 / 86400) {
      break;
    }
  }
  return (low + high) / 2;
}

function findPasses(parsed, observer, startJdUt, endJdUt, minPeakAltDeg, stepSeconds) {
  const stepDays = stepSeconds / 86400;
  const sampleCount = Math.max(2, Math.floor((endJdUt - startJdUt) / stepDays) + 1);
  const times = new Array(sampleCount);
  const altitudes = new Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    const jd = index === sampleCount - 1 ? endJdUt : startJdUt + index * stepDays;
    times[index] = jd;
    const horizontal = horizontalAt(parsed, jd, observer);
    altitudes[index] = horizontal === null ? null : horizontal.altDeg;
  }
  if (altitudes.some((value) => value === null)) {
    return [];
  }

  const passes = [];
  let index = 1;
  while (index < sampleCount) {
    if (!(altitudes[index - 1] <= 0 && altitudes[index] > 0)) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < sampleCount && altitudes[end] > 0) {
      end += 1;
    }
    if (index > 1 && end < sampleCount) {
      const rise = refineZeroCrossing(parsed, observer, times[index], times[index - 1]);
      const set = refineZeroCrossing(parsed, observer, times[end - 1], times[end]);
      const peak = refinePeak(parsed, observer, rise, set);
      const peakHorizontal = horizontalAt(parsed, peak, observer);
      const riseHorizontal = horizontalAt(parsed, rise, observer);
      const setHorizontal = horizontalAt(parsed, set, observer);
      if (peakHorizontal !== null && riseHorizontal !== null && setHorizontal !== null) {
        const pass = {
          riseJdUt: rise,
          peakJdUt: peak,
          setJdUt: set,
          riseUtc: utcIsoFromJulianDate(rise),
          peakUtc: utcIsoFromJulianDate(peak),
          setUtc: utcIsoFromJulianDate(set),
          riseAzDeg: riseHorizontal.azDeg,
          setAzDeg: setHorizontal.azDeg,
          maxAltDeg: peakHorizontal.altDeg,
          durationS: (set - rise) * 86400,
          visible: false,
          sunAltAtPeakDeg: sunAltitudeDeg(peak, observer),
        };
        pass.visible = pass.sunAltAtPeakDeg < -6;
        if (pass.maxAltDeg >= minPeakAltDeg) {
          passes.push(pass);
        }
      }
    }
    index = end + 1;
  }
  passes.sort((a, b) => a.riseJdUt - b.riseJdUt);
  return passes;
}

/**
 * Predict ISS passes inside `[startJdUt, endJdUt]` and report the staleness
 * envelope of R-ISS-04/R-ISS-05/R-ISS-06.
 */
export function predictPasses(input) {
  const params = requireObject(input, 'predictPasses input');
  const tle = requireObject(params.tle, 'tle');
  const observer = requireObject(params.observer, 'observer');
  const startJdUt = requireFinite(params.startJdUt, 'startJdUt');
  const endJdUt = requireFinite(params.endJdUt, 'endJdUt');
  const minPeakAltDeg =
    params.minPeakAltDeg === undefined ? 10 : requireFinite(params.minPeakAltDeg, 'minPeakAltDeg');
  const stepSeconds =
    params.stepSeconds === undefined ? 10 : requireFinite(params.stepSeconds, 'stepSeconds');
  if (stepSeconds <= 0) {
    throw new RangeError('OUT_OF_RANGE: stepSeconds must be positive');
  }
  if (endJdUt < startJdUt) {
    throw new RangeError('OUT_OF_RANGE: endJdUt precedes startJdUt');
  }
  requireFinite(observer.latDeg, 'observer.latDeg');
  requireFinite(observer.lonEastDeg, 'observer.lonEastDeg');

  const parsed = parseTle(tle.line1, tle.line2);
  const maxAgeDays =
    tle.maxAgeDays === undefined ? DEFAULT_MAX_AGE_DAYS : requireFinite(tle.maxAgeDays, 'maxAgeDays');
  const staleAfterDays =
    tle.staleAfterDays === undefined
      ? DEFAULT_STALE_AFTER_DAYS
      : requireFinite(tle.staleAfterDays, 'staleAfterDays');

  // The age is always measured at the midpoint of the query window (R-ISS-04).
  const ageDays = (startJdUt + endJdUt) / 2 - parsed.epochJdUt;
  const absoluteAge = Math.abs(ageDays);

  if (absoluteAge > maxAgeDays) {
    return {
      status: 'expired',
      ageDays,
      epochUtc: parsed.epochUtc,
      reason: 'TLE_OUT_OF_WINDOW',
      message: null,
      passes: [],
    };
  }

  if (absoluteAge > staleAfterDays) {
    return {
      status: 'stale',
      ageDays,
      epochUtc: parsed.epochUtc,
      reason: null,
      message:
        `ISS elements are ${absoluteAge.toFixed(1)} days from epoch ${parsed.epochUtc}; ` +
        `predictions degrade beyond ±${maxAgeDays} days.`,
      passes: findPasses(parsed, observer, startJdUt, endJdUt, minPeakAltDeg, stepSeconds),
    };
  }

  return {
    status: 'ok',
    ageDays,
    epochUtc: parsed.epochUtc,
    reason: null,
    message: null,
    passes: findPasses(parsed, observer, startJdUt, endJdUt, minPeakAltDeg, stepSeconds),
  };
}
