// The public surface of the astronomy layer (R-ARCH-05, AC-ARCH-05.2).
//
// This module contains no mathematics of its own: every name below is a
// re-statement of an export of the defining module, so each imported name is
// identical (`===`) to the same name imported directly from that module.

export {
  julianDateFromUnixMs,
  julianDateFromUtc,
  utcIsoFromJulianDate,
  gmstDegrees,
  localSiderealTimeDegrees,
  hourAngleDegrees,
} from './time.js';

export {
  equatorialToHorizontal,
  applyRefraction,
  precessFromJ2000,
  angularSeparationArcmin,
  obliquityDeg,
  observerGeocentricVectorKm,
} from './coords.js';

export { sunPosition } from './sun.js';

export {
  moonPosition,
  moonIllumination,
  illuminationFromPhaseAngle,
} from './moon.js';

export {
  PLANETS,
  ORRERY_BODIES,
  keplerPosition,
  planetHeliocentric,
  planetGeocentric,
} from './planets.js';

export { riseSetForRaDec, altitudeSeries } from './riseset.js';

export { parseTle, propagateTeme, SGP4_ERRORS } from './sgp4.js';

export { predictPasses } from './passes.js';
