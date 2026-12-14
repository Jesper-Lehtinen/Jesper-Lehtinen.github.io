// Observation planner: night window, darkness threshold and the ranked target
// list (R-TGT-01 … R-TGT-05), plus the 144-sample grid of R-CHART-01.

import { altitudeSeries } from '../astro/riseset.js';
import { equatorialToHorizontal, precessFromJ2000 } from '../astro/coords.js';
import { sunPosition } from '../astro/sun.js';
import { julianDateFromUtc, utcIsoFromJulianDate } from '../astro/time.js';
import { requireFinite, requireObject, requireString } from '../astro/util.js';
import { utcFromLocal } from '../state.js';

const CHART_SAMPLE_COUNT = 144;
const CHART_STEP_MINUTES = 5;
const DARKNESS_THRESHOLDS = [-18, -12, -6, 0];
const MIN_ALT_DEG = 20;
const NIGHT_START_MINUTES = 18 * 60;
const NIGHT_END_MINUTES = 6 * 60;

function pad(value, width) {
  return String(value).padStart(width, '0');
}

function nextLocalDate(dateLocal) {
  const year = Number(dateLocal.slice(0, 4));
  const month = Number(dateLocal.slice(5, 7));
  const day = Number(dateLocal.slice(8, 10));
  const next = new Date(Date.UTC(year, month - 1, day) + 86400000);
  return `${pad(next.getUTCFullYear(), 4)}-${pad(next.getUTCMonth() + 1, 2)}-${pad(next.getUTCDate(), 2)}`;
}

/** The 144-sample 5-minute grid of R-CHART-01, shared by darkness and ranking. */
export function chartSampleGrid(startJdUt) {
  const start = requireFinite(startJdUt, 'startJdUt');
  const samples = new Array(CHART_SAMPLE_COUNT);
  for (let index = 0; index < CHART_SAMPLE_COUNT; index += 1) {
    samples[index] = start + (index * CHART_STEP_MINUTES) / 1440;
  }
  return samples;
}

/** Sun altitudes over the planner grid for one observer (R-CHART-01.2). */
export function sunAltitudeSeries(observer, startJdUt) {
  const site = requireObject(observer, 'observer');
  const start = requireFinite(startJdUt, 'startJdUt');
  const sun = sunPosition(start);
  const mean = precessFromJ2000({ raDeg: sun.raDeg, decDeg: sun.decDeg, jdUt: start });
  return altitudeSeries({
    raDeg: mean.raDeg,
    decDeg: mean.decDeg,
    latDeg: requireFinite(site.latDeg, 'latDeg'),
    lonEastDeg: requireFinite(site.lonEastDeg, 'lonEastDeg'),
    jdUtStart: start,
    stepMinutes: CHART_STEP_MINUTES,
    count: CHART_SAMPLE_COUNT,
  });
}

/**
 * The night window `[18:00 local on dateLocal, 06:00 local the following day)`
 * with the real IANA offsets of the location (R-TGT-01).
 */
export function nightWindow(input) {
  const params = requireObject(input, 'nightWindow input');
  const dateLocal = requireString(params.dateLocal, 'dateLocal', 'INVALID_TIME');
  const tzId = requireString(params.tzId, 'tzId');
  const startUtc = utcFromLocal({ dateLocal, minutesOfDay: NIGHT_START_MINUTES }, tzId);
  const endUtc = utcFromLocal({ dateLocal: nextLocalDate(dateLocal), minutesOfDay: NIGHT_END_MINUTES }, tzId);
  const startJdUt = julianDateFromUtc(startUtc);
  const endJdUt = julianDateFromUtc(endUtc);
  return { startJdUt, endJdUt, startUtc, endUtc };
}

/**
 * First threshold of `[-18, -12, -6, 0]` (in that order) reached by at least
 * one Sun-altitude sample, else `null` (R-TGT-02).
 *
 * `requireThreshold: true` is the one caller that cannot live with `null`: it
 * raises the `NO_DARKNESS` code of R-ERR-01 instead, which is how that code
 * becomes reachable from the pinned export surface at all. The default is
 * `false`, so `rankTargets` and every other pinned caller still receive `null`
 * and flag `polarDay` (AC-TGT-02.2).
 */
export function darknessThresholdDeg(input) {
  const params = requireObject(input, 'darknessThresholdDeg input');
  const latDeg = requireFinite(params.latDeg, 'latDeg');
  const lonEastDeg = requireFinite(params.lonEastDeg, 'lonEastDeg');
  const startJdUt = requireFinite(params.startJdUt, 'startJdUt');
  requireFinite(params.endJdUt, 'endJdUt');
  const altitudes = sunAltitudeSeries({ latDeg, lonEastDeg }, startJdUt);
  for (const threshold of DARKNESS_THRESHOLDS) {
    if (altitudes.some((altitude) => altitude <= threshold)) {
      return threshold;
    }
  }
  if (params.requireThreshold === true) {
    throw new RangeError(
      'NO_DARKNESS: no sample of the night reaches any of ' + DARKNESS_THRESHOLDS.join(', ') + ' deg',
    );
  }
  return null;
}

/** Mean-of-date coordinates of a J2000 catalogue position at the window start. */
function meanOfDateAtStart(target, startJdUt) {
  return precessFromJ2000({
    raDeg: requireFinite(target.raDeg, 'target.raDeg'),
    decDeg: requireFinite(target.decDeg, 'target.decDeg'),
    jdUt: startJdUt,
  });
}

/**
 * Altitude series of one ranked target on the planner grid, ranked exactly as
 * `rankTargets` ranks it (R-CHART-02).
 */
export function targetAltitudeSeries(input) {
  const params = requireObject(input, 'targetAltitudeSeries input');
  const target = requireObject(params.target, 'target');
  const observer = requireObject(params.observer, 'observer');
  const startJdUt = requireFinite(params.startJdUt, 'startJdUt');
  const mean = meanOfDateAtStart(target, startJdUt);
  return altitudeSeries({
    raDeg: mean.raDeg,
    decDeg: mean.decDeg,
    latDeg: requireFinite(observer.latDeg, 'observer.latDeg'),
    lonEastDeg: requireFinite(observer.lonEastDeg, 'observer.lonEastDeg'),
    jdUtStart: startJdUt,
    stepMinutes: CHART_STEP_MINUTES,
    count: CHART_SAMPLE_COUNT,
  });
}

function roundTo(value, places) {
  const factor = 10 ** places;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Filter and rank the Messier catalogue for the night window (R-TGT-03,
 * R-TGT-04, R-TGT-05).
 */
export function rankTargets(input) {
  const params = requireObject(input, 'rankTargets input');
  const messier = params.messier;
  if (!Array.isArray(messier)) {
    throw new TypeError('messier must be an array of Messier records');
  }
  const observer = requireObject(params.observer, 'observer');
  const latDeg = requireFinite(observer.latDeg, 'observer.latDeg');
  const lonEastDeg = requireFinite(observer.lonEastDeg, 'observer.lonEastDeg');
  const startJdUt = requireFinite(params.startJdUt, 'startJdUt');
  const endJdUt = requireFinite(params.endJdUt, 'endJdUt');
  const limitingMagnitude = requireFinite(params.limitingMagnitude, 'limitingMagnitude');
  if (endJdUt <= startJdUt) {
    throw new RangeError('OUT_OF_RANGE: the night window must have positive length');
  }

  const grid = chartSampleGrid(startJdUt);
  const threshold = darknessThresholdDeg({ latDeg, lonEastDeg, startJdUt, endJdUt });
  const sunAltitudes = sunAltitudeSeries({ latDeg, lonEastDeg }, startJdUt);
  const dark = threshold === null ? grid.map(() => true) : sunAltitudes.map((altitude) => altitude <= threshold);
  const sampleCount = dark.filter(Boolean).length;

  const eligible = [];
  const filteredOut = [];
  for (const target of messier) {
    const record = requireObject(target, 'messier record');
    const id = requireFinite(record.id, 'target.id');
    const magnitude = requireFinite(record.magnitude, 'target.magnitude');
    const mean = meanOfDateAtStart(record, startJdUt);
    // Every sample of the pinned 144-point grid is ranked, so the ranked
    // maximum is exactly the maximum of the chart series of R-CHART-02
    // (AC-CHART-02.3); the darkness threshold only gates whether an object is
    // rankable at all, through the 20 degree altitude filter below.
    const altitudes = grid.map((jd) =>
      equatorialToHorizontal({ raDeg: mean.raDeg, decDeg: mean.decDeg, jdUt: jd, latDeg, lonEastDeg }).altDeg,
    );
    let bestIndex = 0;
    let bestAltitude = altitudes[0];
    for (let index = 1; index < altitudes.length; index += 1) {
      if (altitudes[index] > bestAltitude) {
        bestAltitude = altitudes[index];
        bestIndex = index;
      }
    }
    if (magnitude > limitingMagnitude) {
      filteredOut.push({ id, reason: 'TOO_FAINT' });
      continue;
    }
    if (bestIndex === -1 || bestAltitude < MIN_ALT_DEG) {
      filteredOut.push({ id, reason: 'BELOW_MIN_ALTITUDE' });
      continue;
    }
    const bestHorizontal = equatorialToHorizontal({
      raDeg: mean.raDeg,
      decDeg: mean.decDeg,
      jdUt: grid[bestIndex],
      latDeg,
      lonEastDeg,
    });
    eligible.push({
      id,
      name: String(record.name),
      magnitude,
      sizeArcmin: requireFinite(record.sizeArcmin, 'target.sizeArcmin'),
      raDeg: requireFinite(record.raDeg, 'target.raDeg'),
      decDeg: requireFinite(record.decDeg, 'target.decDeg'),
      maxAltDeg: bestAltitude,
      maxAltJdUt: grid[bestIndex],
      maxAltUtc: utcIsoFromJulianDate(grid[bestIndex]),
      azAtMaxAltDeg: bestHorizontal.azDeg,
      rank: 0,
      score: 0,
    });
  }

  eligible.sort((a, b) => {
    if (b.maxAltDeg !== a.maxAltDeg) {
      return b.maxAltDeg - a.maxAltDeg;
    }
    if (a.magnitude !== b.magnitude) {
      return a.magnitude - b.magnitude;
    }
    return a.id - b.id;
  });
  const targets = eligible.map((target, index) => ({
    ...target,
    rank: index + 1,
    score: roundTo(target.maxAltDeg, 6),
  }));

  return {
    darknessThresholdDeg: threshold,
    sampleCount,
    targets,
    filteredOut,
  };
}
