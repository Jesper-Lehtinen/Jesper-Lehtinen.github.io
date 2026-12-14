// The Moon: Meeus ch. 47 periodic terms from `src/data/moon.json` (R-DATA-05),
// the topocentric correction of R-ALG-12 and the phase geometry of R-ALG-13.

import { payload } from '../data/payloads.js';
import {
  OBLIQUITY_J2000_DEG,
  angularSeparationArcmin,
  applyMatrix3,
  obliquityDeg,
  observerGeocentricVectorKm,
  precessionMatrixFromJ2000,
} from './coords.js';
import { sunPosition } from './sun.js';
import { normaliseDegrees, requireFinite, requireObject } from './util.js';

const DEG = Math.PI / 180;
const DJ00 = 2451545.0;
const DJC = 36525.0;
const MEAN_DISTANCE_KM = 385000.56;

/** The periodic-term table of R-DATA-05, from the installed payload. */
function moonTable() {
  return payload('moon');
}

function meanArgumentDegrees(spec, t) {
  return spec.value + spec.ratePerCentury * t;
}

/**
 * Geocentric ecliptic position of the Moon referred to the mean equinox of
 * date, from the bundled periodic-term table (R-DATA-05, R-ALG-11).
 *
 * The table is a sine series: the argument `d·D + m·M + mp·M' + f·F` of each
 * term enters through `sin` for the longitude and the latitude, and through
 * `cos` for the distance, with the eccentricity factor `E` applied to the terms
 * whose `m` is ±1 or ±2. The additive A1/A2/A3 corrections of the underlying
 * lunar theory are already folded into the bundled amplitudes, so they are not
 * applied a second time.
 */
function moonEclipticOfDate(jdUt) {
  const table = moonTable();
  const ARGUMENTS = table.meanArguments;
  const t = (jdUt - DJ00) / DJC;
  const lp = meanArgumentDegrees(ARGUMENTS.LpDeg, t);
  const d = meanArgumentDegrees(ARGUMENTS.DDeg, t);
  const m = meanArgumentDegrees(ARGUMENTS.MDeg, t);
  const mp = meanArgumentDegrees(ARGUMENTS.MpDeg, t);
  const f = meanArgumentDegrees(ARGUMENTS.FDeg, t);
  const e = 1 - 0.002516 * t - 0.0000074 * t * t;

  let longitudeArcsec = 0;
  let distanceKm = 0;
  let latitudeArcsec = 0;
  for (const term of table.terms) {
    const argument = (term.d * d + term.m * m + term.mp * mp + term.f * f) * DEG;
    let factor = 1;
    if (term.m === 1 || term.m === -1) {
      factor = e;
    } else if (term.m === 2 || term.m === -2) {
      factor = e * e;
    }
    const sine = Math.sin(argument);
    longitudeArcsec += factor * term.lonArcsec * sine;
    distanceKm += factor * term.distKm * Math.cos(argument);
    latitudeArcsec += factor * term.latArcsec * sine;
  }

  return {
    lonDeg: normaliseDegrees(lp + longitudeArcsec / 3600),
    latDeg: latitudeArcsec / 3600,
    distanceKm: MEAN_DISTANCE_KM + distanceKm,
  };
}

/** Rotate an equatorial-of-date vector into the J2000 equator (inverse precession). */
function toJ2000(x, y, z, jdUt) {
  const m = precessionMatrixFromJ2000(jdUt);
  // The transpose of the J2000 → date matrix is the date → J2000 rotation.
  return {
    x: m[0] * x + m[3] * y + m[6] * z,
    y: m[1] * x + m[4] * y + m[7] * z,
    z: m[2] * x + m[5] * y + m[8] * z,
  };
}

/** Geocentric or topocentric astrometric position of the Moon, `frame: 'ICRF'`. */
export function moonPosition(jdUt, observer = null) {
  const jd = requireFinite(jdUt, 'jdUt');
  const obs = observer === null || observer === undefined ? null : requireObject(observer, 'observer');
  const ecliptic = moonEclipticOfDate(jd);

  const lambda = ecliptic.lonDeg * DEG;
  const beta = ecliptic.latDeg * DEG;
  const r = ecliptic.distanceKm;
  const xEcl = r * Math.cos(beta) * Math.cos(lambda);
  const yEcl = r * Math.cos(beta) * Math.sin(lambda);
  const zEcl = r * Math.sin(beta);

  const eps = obliquityDeg(jd) * DEG;
  let x = xEcl;
  let y = yEcl * Math.cos(eps) - zEcl * Math.sin(eps);
  let z = yEcl * Math.sin(eps) + zEcl * Math.cos(eps);

  if (obs !== null) {
    const site = observerGeocentricVectorKm({
      latDeg: obs.latDeg,
      lonEastDeg: obs.lonEastDeg,
      heightM: obs.heightM === undefined ? 0 : obs.heightM,
      jdUt: jd,
    });
    x -= site.xKm;
    y -= site.yKm;
    z -= site.zKm;
  }

  const icrf = toJ2000(x, y, z, jd);
  const distanceKm = Math.hypot(x, y, z);
  const raDeg = normaliseDegrees(Math.atan2(icrf.y, icrf.x) / DEG);
  const decDeg = Math.atan2(icrf.z, Math.hypot(icrf.x, icrf.y)) / DEG;
  return {
    raDeg: raDeg === 0 ? 0 : raDeg,
    decDeg: decDeg === 0 ? 0 : decDeg,
    distanceKm,
    frame: 'ICRF',
  };
}

/** Illuminated fraction from the phase angle: `(1 + cos a) / 2` (R-ALG-13). */
export function illuminationFromPhaseAngle(phaseAngleDeg) {
  const angle = requireFinite(phaseAngleDeg, 'phaseAngleDeg');
  const fraction = (1 + Math.cos(angle * DEG)) / 2;
  return fraction === 0 ? 0 : fraction;
}

/** Geocentric ecliptic longitude of an equatorial-J2000 direction. */
function eclipticLongitudeDeg(raDeg, decDeg) {
  const ra = raDeg * DEG;
  const dec = decDeg * DEG;
  const x = Math.cos(dec) * Math.cos(ra);
  const y = Math.cos(dec) * Math.sin(ra);
  const z = Math.sin(dec);
  const eps = OBLIQUITY_J2000_DEG * DEG;
  const yEcl = y * Math.cos(eps) + z * Math.sin(eps);
  return normaliseDegrees(Math.atan2(yEcl, x) / DEG);
}

function phaseNameFor(fraction, waxing) {
  if (fraction < 0.02) {
    return 'new';
  }
  if (fraction >= 0.98) {
    return 'full';
  }
  if (fraction >= 0.48 && fraction <= 0.52) {
    return waxing ? 'first quarter' : 'last quarter';
  }
  if (fraction > 0.52) {
    return waxing ? 'waxing gibbous' : 'waning gibbous';
  }
  return waxing ? 'waxing crescent' : 'waning crescent';
}

/** Elongation, phase angle, illuminated fraction and phase name of the Moon (R-ALG-13). */
export function moonIllumination(jdUt) {
  const jd = requireFinite(jdUt, 'jdUt');
  const sun = sunPosition(jd);
  const moon = moonPosition(jd);
  const elongationDeg = angularSeparationArcmin(sun, moon) / 60;
  const phaseAngleDeg = 180 - elongationDeg;
  const illuminatedFraction = illuminationFromPhaseAngle(phaseAngleDeg);
  const moonLongitude = eclipticLongitudeDeg(moon.raDeg, moon.decDeg);
  const sunLongitude = eclipticLongitudeDeg(sun.raDeg, sun.decDeg);
  const waxing = normaliseDegrees(moonLongitude - sunLongitude) < 180;
  return {
    elongationDeg,
    phaseAngleDeg,
    illuminatedFraction,
    waxing,
    phaseName: phaseNameFor(illuminatedFraction, waxing),
  };
}
