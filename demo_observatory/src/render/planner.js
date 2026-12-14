// Observation-planner scene builder (R-TGT-06, R-CHART-01 … R-CHART-03).
//
// Everything the planner view draws — the night window, the darkness
// threshold, the ranked targets, the 144-sample altitude chart, the ISS status
// envelope and the shared calendar event model — is assembled here from the
// computation layer. The builder is a pure function of `state`
// (R-ARCH-07.2) and never reads the clock: every instant comes from
// `state.timeUtc`, `state.scrubber` and the bundled element epoch.

import { payload } from '../data/payloads.js';
import { predictPasses } from '../astro/passes.js';
import { julianDateFromUtc, utcIsoFromJulianDate } from '../astro/time.js';
import { requireFinite, requireObject, requireString } from '../astro/util.js';
import { localFromUtc } from '../state.js';
import {
  nightWindow,
  rankTargets,
  sunAltitudeSeries,
  targetAltitudeSeries,
} from '../planner/targets.js';

/** Minimum ranked altitude of R-TGT-03, in degrees. */
const MIN_ALT_DEG = 20;
/** Length of a target's calendar event, in seconds (R-ICS-09.2). */
const TARGET_EVENT_SECONDS = 1800;
/** Chart axis domain of R-CHART-03. */
const CHART_Y_MIN_DEG = -10;
const CHART_Y_MAX_DEG = 90;
/** How many ranked targets get a per-target series (R-CHART-02). */
const MAX_SERIES = 10;
const SECONDS_PER_DAY = 86400;

/** `-0` becomes `0` so JSON serialisation round-trips exactly (AC-ARCH-06.1). */
function signed(value) {
  return value === 0 ? 0 : value;
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** `minutesOfDay` as `hh:mm`. */
function hourMinute(minutesOfDay) {
  const minutes = Math.floor(minutesOfDay);
  return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

function localClock(tzId, iso) {
  return hourMinute(localFromUtc(tzId, iso).minutesOfDay);
}

function durationSeconds(startJdUt, endJdUt) {
  return Math.round((endJdUt - startJdUt) * SECONDS_PER_DAY * 1000) / 1000;
}

function issEvents(iss, tzId) {
  return iss.passes.map((pass) => {
    const startJdUt = julianDateFromUtc(pass.riseUtc);
    const passSeconds = (pass.setJdUt - pass.riseJdUt) * SECONDS_PER_DAY;
    const roundedSeconds = Math.max(60, 60 * Math.ceil(passSeconds / 60));
    const endJdUt = startJdUt + roundedSeconds / SECONDS_PER_DAY;
    return {
      kind: 'iss',
      key: String(payload('tle').noradId),
      startUtc: pass.riseUtc,
      endUtc: utcIsoFromJulianDate(endJdUt),
      summary: `ISS pass, max altitude ${Math.round(pass.maxAltDeg)} deg`,
      description:
        `Rise ${localClock(tzId, pass.riseUtc)}, peak ${localClock(tzId, pass.peakUtc)}, ` +
        `set ${localClock(tzId, pass.setUtc)} local time. Elements epoch ${iss.epochUtc}.`,
      durationS: durationSeconds(startJdUt, endJdUt),
    };
  });
}

function targetEvents(targets, tzId) {
  return targets.map((target) => {
    const startJdUt = julianDateFromUtc(target.maxAltUtc);
    const endJdUt = startJdUt + TARGET_EVENT_SECONDS / SECONDS_PER_DAY;
    const bestLocal = localClock(tzId, target.maxAltUtc);
    return {
      kind: 'target',
      key: String(target.id),
      startUtc: target.maxAltUtc,
      endUtc: utcIsoFromJulianDate(endJdUt),
      summary:
        `${target.name} best at ${bestLocal} local, ` +
        `altitude ${Math.round(target.maxAltDeg)} deg`,
      description:
        `Messier ${target.id}: magnitude ${target.magnitude}, ` +
        `size ${target.sizeArcmin} arcmin. Best time ${bestLocal} local, ` +
        `azimuth ${Math.round(target.azAtMaxAltDeg)} deg.`,
      durationS: durationSeconds(startJdUt, endJdUt),
    };
  });
}

/**
 * Build the planner scene of R-TGT-06 from one state object.
 *
 * The night window follows the location's real IANA offsets (`R-TGT-01`); the
 * ranked list, chart and ISS envelope are the computation layer's own outputs,
 * carried through unchanged so no caller re-derives them.
 */
export function buildPlannerScene(source) {
  const state = requireObject(source, 'state');
  const timeUtc = requireString(state.timeUtc, 'state.timeUtc', 'INVALID_TIME');
  const jdUt = julianDateFromUtc(timeUtc);
  const location = requireObject(state.location, 'state.location');
  const latDeg = requireFinite(location.latDeg, 'state.location.latDeg');
  const lonEastDeg = requireFinite(location.lonEastDeg, 'state.location.lonEastDeg');
  const tzId = requireString(location.tzId, 'state.location.tzId');
  const scrubber = requireObject(state.scrubber, 'state.scrubber');
  const dateLocal = requireString(scrubber.dateLocal, 'state.scrubber.dateLocal', 'INVALID_TIME');
  const limitingMagnitude = requireFinite(state.limitingMagnitude, 'state.limitingMagnitude');
  const messier = payload('messier');
  const tle = payload('tle');

  const night = nightWindow({ dateLocal, tzId });
  const observer = { latDeg, lonEastDeg };
  const ranking = rankTargets({
    messier,
    observer,
    startJdUt: night.startJdUt,
    endJdUt: night.endJdUt,
    limitingMagnitude,
  });
  const iss = predictPasses({
    tle,
    observer,
    startJdUt: night.startJdUt,
    endJdUt: night.endJdUt,
  });

  const sunAltitudes = sunAltitudeSeries(observer, night.startJdUt);
  const samples = sunAltitudes.map((altDeg, index) => {
    const sampleJdUt = night.startJdUt + (index * 5) / 1440;
    return {
      jdUt: signed(sampleJdUt),
      isoUtc: utcIsoFromJulianDate(sampleJdUt),
      altDeg: signed(altDeg),
    };
  });

  const series = ranking.targets.slice(0, MAX_SERIES).map((target) => {
    const altitudes = targetAltitudeSeries({
      target,
      observer,
      startJdUt: night.startJdUt,
    });
    return {
      id: target.id,
      points: altitudes.map((altDeg, index) => ({
        jdUt: signed(night.startJdUt + (index * 5) / 1440),
        altDeg: signed(altDeg),
      })),
    };
  });

  const events = [
    ...issEvents(
      { status: iss.status, epochUtc: iss.epochUtc, passes: iss.passes },
      tzId,
    ),
    ...targetEvents(ranking.targets, tzId),
  ];

  return {
    schema: 1,
    instantUtc: timeUtc,
    jdUt,
    observer: { latDeg, lonEastDeg, tzId },
    night: {
      startUtc: night.startUtc,
      endUtc: night.endUtc,
      startJdUt: signed(night.startJdUt),
      endJdUt: signed(night.endJdUt),
    },
    darkness: {
      thresholdDeg: ranking.darknessThresholdDeg,
      sampleCount: ranking.sampleCount,
      polarDay: ranking.darknessThresholdDeg === null,
    },
    ranking: {
      limitingMagnitude,
      considered: messier.length,
      ranked: ranking.targets.length,
      minAltDeg: MIN_ALT_DEG,
    },
    targets: ranking.targets,
    filteredOut: ranking.filteredOut,
    chart: {
      samples,
      series,
      axis: {
        yMinDeg: CHART_Y_MIN_DEG,
        yMaxDeg: CHART_Y_MAX_DEG,
        xStartJdUt: signed(night.startJdUt),
        xEndJdUt: signed(night.endJdUt),
      },
    },
    iss: {
      status: iss.status,
      epochUtc: iss.epochUtc,
      ageDays: signed(iss.ageDays),
      reason: iss.reason,
      message: iss.message,
      passes: iss.passes,
    },
    export: {
      canExport: events.length > 0,
      eventCount: events.length,
      events,
    },
  };
}
