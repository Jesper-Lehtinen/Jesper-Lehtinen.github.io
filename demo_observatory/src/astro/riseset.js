// Rise, set and transit by scanning the geometric altitude (R-ALG-16).
//
// Standard altitudes stand in for refraction: -0.5667° for stars and planets,
// -0.8333° for the Sun (refraction plus semidiameter) and +0.125° for the Moon
// (parallax minus refraction).

import { equatorialToHorizontal } from './coords.js';
import { requireFinite, requireObject } from './util.js';

const DEG = Math.PI / 180;
const SCAN_STEP_DAYS = 60 / 86400;
const SCAN_SAMPLES = 1441;
const BISECTION_LIMIT = 20;
const REFINE_TOLERANCE_DAYS = 1 / 86400;

/** Geometric altitude in degrees for one fixed right ascension/declination. */
function altitudeAt(raDeg, decDeg, latDeg, lonEastDeg, jdUt) {
  return equatorialToHorizontal({ raDeg, decDeg, jdUt, latDeg, lonEastDeg }).altDeg;
}

/** Refine a bracketing pair by bisection to ≤ 1 s (R-ALG-16). */
function refineCrossing(context, jdLow, jdHigh, lowValue) {
  let low = jdLow;
  let high = jdHigh;
  let lowAbove = lowValue;
  for (let iteration = 0; iteration < BISECTION_LIMIT; iteration += 1) {
    if (high - low <= REFINE_TOLERANCE_DAYS) {
      break;
    }
    const middle = (low + high) / 2;
    const middleValue = context(middle);
    if ((middleValue > 0) === (lowAbove > 0)) {
      low = middle;
      lowAbove = middleValue;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

/** Geometric altitude series at a fixed step (R-ARCH-05, R-CHART-01). */
export function altitudeSeries(input) {
  const params = requireObject(input, 'altitudeSeries input');
  const raDeg = requireFinite(params.raDeg, 'raDeg');
  const decDeg = requireFinite(params.decDeg, 'decDeg');
  const latDeg = requireFinite(params.latDeg, 'latDeg');
  const lonEastDeg = requireFinite(params.lonEastDeg, 'lonEastDeg');
  const jdUtStart = requireFinite(params.jdUtStart, 'jdUtStart');
  const stepMinutes = requireFinite(params.stepMinutes, 'stepMinutes');
  const count = requireFinite(params.count, 'count');
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError('OUT_OF_RANGE: count must be a non-negative integer');
  }
  const series = new Array(count);
  for (let index = 0; index < count; index += 1) {
    series[index] = altitudeAt(
      raDeg,
      decDeg,
      latDeg,
      lonEastDeg,
      jdUtStart + (index * stepMinutes) / 1440,
    );
  }
  return series;
}

/**
 * Rise, set and transit of a fixed right ascension/declination over the 24 h
 * window starting at `jdUtWindowStart` (R-ALG-16).
 */
export function riseSetForRaDec(input) {
  const params = requireObject(input, 'riseSetForRaDec input');
  const raDeg = requireFinite(params.raDeg, 'raDeg');
  const decDeg = requireFinite(params.decDeg, 'decDeg');
  const jdUtWindowStart = requireFinite(params.jdUtWindowStart, 'jdUtWindowStart');
  const latDeg = requireFinite(params.latDeg, 'latDeg');
  const lonEastDeg = requireFinite(params.lonEastDeg, 'lonEastDeg');
  const standardAltitudeDeg =
    params.standardAltitudeDeg === undefined
      ? -0.5667
      : requireFinite(params.standardAltitudeDeg, 'standardAltitudeDeg');

  const heightAt = (jdUt) =>
    altitudeAt(raDeg, decDeg, latDeg, lonEastDeg, jdUt) - standardAltitudeDeg;

  const times = new Array(SCAN_SAMPLES);
  const heights = new Array(SCAN_SAMPLES);
  for (let index = 0; index < SCAN_SAMPLES; index += 1) {
    const jd = jdUtWindowStart + index * SCAN_STEP_DAYS;
    times[index] = jd;
    heights[index] = heightAt(jd);
  }

  let peakIndex = 0;
  for (let index = 1; index < SCAN_SAMPLES; index += 1) {
    if (heights[index] > heights[peakIndex]) {
      peakIndex = index;
    }
  }
  const transitJdUt = Math.min(
    jdUtWindowStart + (SCAN_SAMPLES - 1) * SCAN_STEP_DAYS,
    times[peakIndex] + SCAN_STEP_DAYS / 2,
  );

  const rises = [];
  const sets = [];
  for (let index = 1; index < SCAN_SAMPLES; index += 1) {
    const previous = heights[index - 1];
    const current = heights[index];
    if (previous <= 0 && current > 0) {
      rises.push(refineCrossing(heightAt, times[index - 1], times[index], previous));
    } else if (previous > 0 && current <= 0) {
      sets.push(refineCrossing(heightAt, times[index - 1], times[index], previous));
    }
  }

  if (rises.length === 0 && sets.length === 0) {
    const alwaysUp = heights[0] > 0;
    return {
      riseJdUt: null,
      setJdUt: null,
      transitJdUt,
      alwaysUp,
      alwaysDown: !alwaysUp,
    };
  }

  let riseJdUt = null;
  let setJdUt = null;
  if (rises.length > 0 && sets.length > 0) {
    const rise = rises.find((value) => value <= transitJdUt);
    const set = sets.find((value) => value >= (rise === undefined ? transitJdUt : rise));
    riseJdUt = rise === undefined ? null : rise;
    setJdUt = set === undefined ? null : set;
    if (riseJdUt === null || setJdUt === null) {
      riseJdUt = rises[0];
      setJdUt = sets[sets.length - 1];
    }
  } else if (rises.length > 0) {
    riseJdUt = rises[0];
  } else {
    setJdUt = sets[0];
  }

  return {
    riseJdUt,
    setJdUt,
    transitJdUt,
    alwaysUp: false,
    alwaysDown: false,
  };
}
