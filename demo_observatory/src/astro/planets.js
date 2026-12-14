// Keplerian planetary positions, heliocentric and geocentric (R-ALG-14, R-ALG-15).
//
// The elements come from `src/data/planets.json` (R-DATA-04): JPL/Standish
// Table 1 value/rate pairs at J2000.0 plus the Table 2b correction terms for
// the four outer bodies.

import { payload } from '../data/payloads.js';
import { OBLIQUITY_J2000_DEG, observerGeocentricVectorKm } from './coords.js';
import { normaliseDegrees, requireFinite, requireObject, requireValue } from './util.js';

const DEG = Math.PI / 180;
const DJ00 = 2451545.0;
const DJC = 36525.0;

/** Speed of light in au/day, `ERFA_DAYSEC / (ERFA_DAU / ERFA_CMPS)` (R-ALG-15). */
export const LIGHT_TIME_AU_PER_DAY = 173.1446326846693;

/** Kilometres in one astronomical unit (IAU 2012). */
const KM_PER_AU = 149597870.7;

/** The seven planets the product draws — every body except the Earth (R-ARCH-05). */
export const PLANETS = Object.freeze([
  'mercury',
  'venus',
  'mars',
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
]);

/** The eight orrery bodies, Earth included (R-ARCH-05). */
export const ORRERY_BODIES = Object.freeze([
  'mercury',
  'venus',
  'earth',
  'mars',
  'jupiter',
  'saturn',
  'uranus',
  'neptune',
]);

/** Mean elements of one body at Julian century `t`, including the Table 2b terms. */
function elementsAt(id, t) {
  const body = payload('planets').bodies[id];
  const elements = {
    aAu: body.aAu.value + body.aAu.ratePerCentury * t,
    e: body.e.value + body.e.ratePerCentury * t,
    iDeg: body.iDeg.value + body.iDeg.ratePerCentury * t,
    LDeg: body.LDeg.value + body.LDeg.ratePerCentury * t,
    longPeriDeg: body.longPeriDeg.value + body.longPeriDeg.ratePerCentury * t,
    longNodeDeg: body.longNodeDeg.value + body.longNodeDeg.ratePerCentury * t,
  };
  for (const key of ['bDeg', 'cDeg', 'sDeg', 'fDeg']) {
    if (body[key] !== undefined) {
      elements[key] = body[key];
    }
  }
  return elements;
}

/** Solve `E - e sin E = M` by Newton iteration from `E0 = M` (R-ALG-14). */
function solveKepler(meanAnomalyRad, eccentricity) {
  let e = meanAnomalyRad;
  for (let iteration = 0; iteration < 50; iteration += 1) {
    const residual = e - eccentricity * Math.sin(e) - meanAnomalyRad;
    const delta = residual / (1 - eccentricity * Math.cos(e));
    e -= delta;
    if (Math.abs(delta) <= 1e-12) {
      break;
    }
  }
  return e;
}

/**
 * Heliocentric rectangular position in the J2000 ecliptic frame, in au.
 *
 * `elements` carries `aAu`, `e`, `iDeg`, `LDeg`, `longPeriDeg`, `longNodeDeg`
 * and optionally the four Table 2b terms `bDeg`, `cDeg`, `sDeg`, `fDeg`; a
 * record without them uses zero for each (R-ALG-14).
 */
export function keplerPosition(elements, T) {
  const el = requireObject(elements, 'elements');
  const t = requireFinite(T, 'T');
  const aAu = requireFinite(el.aAu, 'aAu');
  const e = requireFinite(el.e, 'e');
  const iDeg = requireFinite(el.iDeg, 'iDeg');
  const lDeg = requireFinite(el.LDeg, 'LDeg');
  const longPeriDeg = requireFinite(el.longPeriDeg, 'longPeriDeg');
  const longNodeDeg = requireFinite(el.longNodeDeg, 'longNodeDeg');
  const bDeg = el.bDeg === undefined ? 0 : requireFinite(el.bDeg, 'bDeg');
  const cDeg = el.cDeg === undefined ? 0 : requireFinite(el.cDeg, 'cDeg');
  const sDeg = el.sDeg === undefined ? 0 : requireFinite(el.sDeg, 'sDeg');
  const fDeg = el.fDeg === undefined ? 0 : requireFinite(el.fDeg, 'fDeg');

  const meanAnomalyDeg =
    lDeg - longPeriDeg +
    bDeg * t * t +
    sDeg * Math.sin(fDeg * t * DEG) +
    cDeg * Math.cos(fDeg * t * DEG);
  // Normalise the mean anomaly to [-180, 180).
  const meanAnomaly = (((((meanAnomalyDeg + 180) % 360) + 360) % 360) - 180) * DEG;
  const eccentricAnomaly = solveKepler(meanAnomaly, e);

  const xp = aAu * (Math.cos(eccentricAnomaly) - e);
  const yp = aAu * Math.sqrt(1 - e * e) * Math.sin(eccentricAnomaly);

  const argPeri = (longPeriDeg - longNodeDeg) * DEG;
  const node = longNodeDeg * DEG;
  const inclination = iDeg * DEG;
  const cosPeri = Math.cos(argPeri);
  const sinPeri = Math.sin(argPeri);
  const cosNode = Math.cos(node);
  const sinNode = Math.sin(node);
  const cosInc = Math.cos(inclination);
  const sinInc = Math.sin(inclination);

  return {
    xAu: (cosPeri * cosNode - sinPeri * sinNode * cosInc) * xp +
      (-sinPeri * cosNode - cosPeri * sinNode * cosInc) * yp,
    yAu: (cosPeri * sinNode + sinPeri * cosNode * cosInc) * xp +
      (-sinPeri * sinNode + cosPeri * cosNode * cosInc) * yp,
    zAu: sinPeri * sinInc * xp + cosPeri * sinInc * yp,
  };
}

/** Heliocentric position of one body, `frame: 'ecliptic-J2000'` (R-ALG-14). */
export function planetHeliocentric(id, jdUt) {
  requireValue(id, 'id');
  const jd = requireFinite(jdUt, 'jdUt');
  if (typeof id !== 'string' || !ORRERY_BODIES.includes(id)) {
    throw new RangeError(`OUT_OF_RANGE: ${id} is not an orrery body`);
  }
  const t = (jd - DJ00) / DJC;
  const position = keplerPosition(elementsAt(id, t), t);
  return {
    xAu: position.xAu,
    yAu: position.yAu,
    zAu: position.zAu,
    rAu: Math.hypot(position.xAu, position.yAu, position.zAu),
    frame: 'ecliptic-J2000',
  };
}

/** Rotate an ecliptic-J2000 vector to equatorial-J2000 right ascension and declination. */
function eclipticToEquatorial(raDec) {
  const eps = OBLIQUITY_J2000_DEG * DEG;
  const cosEps = Math.cos(eps);
  const sinEps = Math.sin(eps);
  const yEq = raDec.y * cosEps - raDec.z * sinEps;
  const zEq = raDec.y * sinEps + raDec.z * cosEps;
  const horizontal = Math.hypot(raDec.x, yEq);
  const raDeg = normaliseDegrees(Math.atan2(yEq, raDec.x) / DEG);
  const decDeg = Math.atan2(zEq, horizontal) / DEG;
  return {
    raDeg: raDeg === 0 ? 0 : raDeg,
    decDeg: decDeg === 0 ? 0 : decDeg,
  };
}

/**
 * Geocentric astrometric position of one planet with one light-time iteration
 * (R-ALG-14, R-ALG-15) and the optional observer parallax of R-ALG-12.
 */
export function planetGeocentric(id, jdUt, observer = null) {
  requireValue(id, 'id');
  const jd = requireFinite(jdUt, 'jdUt');
  if (typeof id !== 'string' || !PLANETS.includes(id)) {
    throw new RangeError(`OUT_OF_RANGE: ${id} is not a planet`);
  }
  const obs = observer === null || observer === undefined ? null : requireObject(observer, 'observer');

  const earth = planetHeliocentric('earth', jd);
  const instant = planetHeliocentric(id, jd);
  const firstDistance = Math.hypot(
    instant.xAu - earth.xAu,
    instant.yAu - earth.yAu,
    instant.zAu - earth.zAu,
  );
  const lightTimeDays = firstDistance / LIGHT_TIME_AU_PER_DAY;
  const retarded = planetHeliocentric(id, jd - lightTimeDays);

  let x = retarded.xAu - earth.xAu;
  let y = retarded.yAu - earth.yAu;
  let z = retarded.zAu - earth.zAu;

  if (obs !== null) {
    const site = observerGeocentricVectorKm({
      latDeg: obs.latDeg,
      lonEastDeg: obs.lonEastDeg,
      heightM: obs.heightM === undefined ? 0 : obs.heightM,
      jdUt: jd,
    });
    x -= site.xKm / KM_PER_AU;
    y -= site.yKm / KM_PER_AU;
    z -= site.zKm / KM_PER_AU;
  }

  const distanceAu = Math.hypot(x, y, z);
  const coordinates = eclipticToEquatorial({ x, y, z });
  return {
    raDeg: coordinates.raDeg,
    decDeg: coordinates.decDeg,
    distanceAu,
    lightTimeDays: distanceAu / LIGHT_TIME_AU_PER_DAY,
    frame: 'ICRF',
  };
}
