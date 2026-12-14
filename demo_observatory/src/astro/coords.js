// Coordinate transformations: horizontal coordinates, refraction, precession,
// angular separation, obliquity and the observer's geocentric vector
// (R-ALG-05 … R-ALG-09, R-ALG-12.1, R-ALG-17).

import { gmstDegrees, hourAngleDegrees } from './time.js';
import { normaliseDegrees, requireFinite, requireObject } from './util.js';

const DEG = Math.PI / 180;
const DAS2R = 4.848136811095359935899141e-6;
const DJ00 = 2451545.0;
const DJC = 36525.0;

/** WGS-84 ellipsoid (R-ALG-12). */
const WGS84_A_KM = 6378.137;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);

/** Obliquity of the ecliptic at J2000.0, used to rotate ecliptic-J2000 vectors. */
export const OBLIQUITY_J2000_DEG = 23.4392911;

/** Equatorial to horizontal, azimuth from north through east (R-ALG-05). */
export function equatorialToHorizontal(input) {
  const params = requireObject(input, 'equatorialToHorizontal input');
  const raDeg = requireFinite(params.raDeg, 'raDeg');
  const decDeg = requireFinite(params.decDeg, 'decDeg');
  const jdUt = requireFinite(params.jdUt, 'jdUt');
  const latDeg = requireFinite(params.latDeg, 'latDeg');
  const lonEastDeg = requireFinite(params.lonEastDeg, 'lonEastDeg');

  const h = hourAngleDegrees(jdUt, lonEastDeg, raDeg) * DEG;
  const dec = decDeg * DEG;
  const lat = latDeg * DEG;
  const sinDec = Math.sin(dec);
  const cosDec = Math.cos(dec);
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const cosH = Math.cos(h);

  const x = sinDec * cosLat - cosDec * sinLat * cosH;
  const y = -cosDec * Math.sin(h);
  const z = cosDec * cosLat * cosH + sinDec * sinLat;
  const horizontal = Math.hypot(x, y);

  const altDeg = horizontal === 0 ? 90 : Math.atan2(z, horizontal) / DEG;
  const azDeg = horizontal === 0 ? 0 : normaliseDegrees(Math.atan2(y, x) / DEG);
  return {
    azDeg: azDeg === 0 ? 0 : azDeg,
    altDeg: altDeg === 0 ? 0 : altDeg,
  };
}

/** Refraction coefficients A and B in radians, ERFA `refco` (R-ALG-06). */
function refractionCoefficients(pressureHpa, temperatureC, humidity, wavelengthMicrometre) {
  const t = Math.min(200, Math.max(-150, temperatureC));
  const p = Math.min(10000, Math.max(0, pressureHpa));
  const rh = Math.min(1, Math.max(0, humidity));
  const wl = Math.min(1e6, Math.max(0.1, wavelengthMicrometre));
  const tk = t + 273.15;
  const ps =
    10 ** ((0.7859 + 0.03477 * t) / (1 + 0.00412 * t)) *
    (1 + p * (4.5e-6 + 6e-10 * t * t));
  const pw = p > 0 ? (rh * ps) / (1 - ((1 - rh) * ps) / p) : 0;
  const wlsq = wl * wl;
  const gamma =
    (((77.53484e-6 + (4.39108e-7 + 3.666e-9 / wlsq) / wlsq) * p - 11.2684e-6 * pw) / tk);
  const beta = 4.4474e-6 * tk;
  return { a: gamma * (1 - beta), b: -gamma * (beta - gamma / 2) };
}

/**
 * Atmospheric refraction over the pinned domain of R-ALG-06.
 *
 * Below the mathematical horizon the refraction is exactly zero; between 0°
 * and 5° the value the model produces at 5° is held constant; from 5° upwards
 * the two-term model is evaluated with exactly two fixed-point iterations.
 */
export function applyRefraction(altDeg, options) {
  const rawAlt = requireFinite(altDeg, 'altDeg');
  const opts = options === null || options === undefined ? {} : requireObject(options, 'options');
  const pressureHpa = opts.pressureHpa === undefined ? 1013.25 : requireFinite(opts.pressureHpa, 'pressureHpa');
  const temperatureC = opts.temperatureC === undefined ? 10 : requireFinite(opts.temperatureC, 'temperatureC');
  const humidity = opts.humidity === undefined ? 0.5 : requireFinite(opts.humidity, 'humidity');
  const wavelengthMicrometre =
    opts.wavelengthMicrometre === undefined ? 0.55 : requireFinite(opts.wavelengthMicrometre, 'wavelengthMicrometre');

  const alt = Math.min(90, Math.max(-90, rawAlt));
  if (alt < 0 || pressureHpa === 0) {
    return { altDeg: alt === 0 ? 0 : alt, refractionArcmin: 0 };
  }

  const { a, b } = refractionCoefficients(pressureHpa, temperatureC, humidity, wavelengthMicrometre);
  const dZdeg = (zenithDistanceDeg) => {
    const tangent = Math.tan(zenithDistanceDeg * DEG);
    return (a * tangent + b * tangent * tangent * tangent) / DEG;
  };
  const twoIterations = (geometricAltDeg) => {
    let r = 0;
    for (let i = 0; i < 2; i += 1) {
      r = dZdeg(90 - geometricAltDeg - r);
    }
    return r;
  };

  const r = alt < 5 ? twoIterations(5) : twoIterations(alt);
  const refracted = alt + r;
  return {
    altDeg: refracted,
    refractionArcmin: 60 * r === 0 ? 0 : 60 * r,
  };
}

/**
 * IAU 1976 precession matrix from J2000.0 to the date, row-major.
 *
 * The rotation is `Rz(z) · Ry(-theta) · Rz(zeta)` in the right-handed
 * convention; that is the transpose-free form of the SOFA `pmat76` assembly
 * `Rz(-z) · Ry(theta) · Rz(-zeta)` and reproduces the pinned anchor of
 * AC-ALG-08.2.
 */
export function precessionMatrixFromJ2000(jdUt) {
  const jd = requireFinite(jdUt, 'jdUt');
  const t = (jd - DJ00) / DJC;
  const zeta = (2306.2181 + (0.30188 + 0.017998 * t) * t) * t * DAS2R;
  const z = (2306.2181 + (1.09468 + 0.018203 * t) * t) * t * DAS2R;
  const theta = (2004.3109 + (-0.42665 - 0.041833 * t) * t) * t * DAS2R;

  const cz = Math.cos(z);
  const sz = Math.sin(z);
  const ct = Math.cos(theta);
  const st = Math.sin(theta);
  const cze = Math.cos(zeta);
  const sze = Math.sin(zeta);

  // Ry(-theta) · Rz(zeta)
  const m00 = ct * cze;
  const m01 = -ct * sze;
  const m02 = -st;
  const m10 = sze;
  const m11 = cze;
  const m12 = 0;
  const m20 = st * cze;
  const m21 = -st * sze;
  const m22 = ct;

  // Rz(z) · (previous)
  return [
    cz * m00 - sz * m10,
    cz * m01 - sz * m11,
    cz * m02 - sz * m12,
    sz * m00 + cz * m10,
    sz * m01 + cz * m11,
    sz * m02 + cz * m12,
    m20,
    m21,
    m22,
  ];
}

/** Apply a row-major 3×3 matrix to a vector. */
export function applyMatrix3(matrix, x, y, z) {
  return {
    x: matrix[0] * x + matrix[1] * y + matrix[2] * z,
    y: matrix[3] * x + matrix[4] * y + matrix[5] * z,
    z: matrix[6] * x + matrix[7] * y + matrix[8] * z,
  };
}

/** Precess equatorial coordinates from J2000.0 to the mean equator of date (R-ALG-08). */
export function precessFromJ2000(input) {
  const params = requireObject(input, 'precessFromJ2000 input');
  const raDeg = requireFinite(params.raDeg, 'raDeg');
  const decDeg = requireFinite(params.decDeg, 'decDeg');
  const jdUt = requireFinite(params.jdUt, 'jdUt');

  const ra = raDeg * DEG;
  const dec = decDeg * DEG;
  const cosDec = Math.cos(dec);
  const x = cosDec * Math.cos(ra);
  const y = cosDec * Math.sin(ra);
  const z = Math.sin(dec);
  const v = applyMatrix3(precessionMatrixFromJ2000(jdUt), x, y, z);
  const outRa = normaliseDegrees(Math.atan2(v.y, v.x) / DEG);
  const outDec = Math.atan2(v.z, Math.hypot(v.x, v.y)) / DEG;
  return {
    raDeg: outRa === 0 ? 0 : outRa,
    decDeg: outDec === 0 ? 0 : outDec,
  };
}

/** Angular separation in arcminutes, haversine form (R-ALG-17). */
export function angularSeparationArcmin(a, b) {
  const first = requireObject(a, 'a');
  const second = requireObject(b, 'b');
  const ra1 = requireFinite(first.raDeg, 'a.raDeg');
  const dec1 = requireFinite(first.decDeg, 'a.decDeg');
  const ra2 = requireFinite(second.raDeg, 'b.raDeg');
  const dec2 = requireFinite(second.decDeg, 'b.decDeg');
  const dRa = (ra2 - ra1) * DEG;
  const dDec = (dec2 - dec1) * DEG;
  const sinDec = Math.sin(dDec / 2);
  const sinRa = Math.sin(dRa / 2);
  const h =
    sinDec * sinDec + Math.cos(dec1 * DEG) * Math.cos(dec2 * DEG) * sinRa * sinRa;
  const clamped = Math.min(1, Math.max(0, h));
  return ((2 * Math.asin(Math.sqrt(clamped))) / DEG) * 60;
}

/** Obliquity of the ecliptic of date, Meeus eq. 22.3 (R-ALG-09). */
export function obliquityDeg(jdUt) {
  const jd = requireFinite(jdUt, 'jdUt');
  const t = (jd - DJ00) / DJC;
  return 23.4392911 - 0.0130042 * t - 1.64e-7 * t * t + 5.04e-7 * t * t * t;
}

/**
 * Observer geocentric position vector in km, WGS-84 ellipsoid rotated by the
 * Greenwich mean sidereal time of R-ALG-03 (R-ALG-12).
 */
export function observerGeocentricVectorKm(input) {
  const params = requireObject(input, 'observerGeocentricVectorKm input');
  const latDeg = requireFinite(params.latDeg, 'latDeg');
  const lonEastDeg = requireFinite(params.lonEastDeg, 'lonEastDeg');
  const heightM = params.heightM === undefined ? 0 : requireFinite(params.heightM, 'heightM');
  const jdUt = requireFinite(params.jdUt, 'jdUt');

  const lat = latDeg * DEG;
  const lon = lonEastDeg * DEG;
  const heightKm = heightM / 1000;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const n = WGS84_A_KM / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const xEarth = (n + heightKm) * cosLat * Math.cos(lon);
  const yEarth = (n + heightKm) * cosLat * Math.sin(lon);
  const zEarth = (n * (1 - WGS84_E2) + heightKm) * sinLat;

  const theta = gmstDegrees(jdUt) * DEG;
  const cosTheta = Math.cos(theta);
  const sinTheta = Math.sin(theta);
  return {
    xKm: xEarth * cosTheta - yEarth * sinTheta,
    yKm: xEarth * sinTheta + yEarth * cosTheta,
    zKm: zEarth,
  };
}
