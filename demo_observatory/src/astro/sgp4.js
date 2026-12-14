// TLE parsing (R-ISS-01, R-ISS-02) and the SGP4 propagator in TEME with
// WGS-72 constants (R-ISS-03).
//
// The propagator is a port of the near-Earth branch of the reference SGP4
// implementation of AIAA 2006-6753 (Vallado et al., 2023 May release), the
// same model `specs/references/tle-sgp4.md` pins. Deep-space element sets
// (period >= 225 min) are outside the product's scope and report
// `SGP4_ERRORS[7]` instead of a silently wrong position.

import { julianDateFromUtc, utcIsoFromJulianDate } from './time.js';
import { requireFinite, requireObject, requireValue } from './util.js';

const PI = Math.PI;
const TWOPI = 2 * PI;
const X2O3 = 2 / 3;
const TEMP4 = 1.5e-12;
const DEG2RAD = PI / 180;

/** WGS-72 gravity constants (R-ISS-03). */
const MU = 398600.8;
const RADIUS_EARTH_KM = 6378.135;
const XKE = 60.0 / Math.sqrt((RADIUS_EARTH_KM * RADIUS_EARTH_KM * RADIUS_EARTH_KM) / MU);
const TUMIN = 1.0 / XKE;
const J2 = 0.001082616;
const J3 = -0.00000253881;
const J4 = -0.00000165597;
const J3OJ2 = J3 / J2;

/** SGP4 error codes, at least 1..6 with non-empty text (AC-ISS-03.3). */
export const SGP4_ERRORS = Object.freeze({
  1: 'mean eccentricity is outside the range 0.0 to 1.0',
  2: 'nm is less than zero',
  3: 'perturbed eccentricity is outside the range 0.0 to 1.0',
  4: 'semilatus rectum is less than zero',
  5: '(error 5 no longer in use; it meant the satellite was underground)',
  6: 'mrt is less than 1.0 which indicates the satellite has decayed',
  7: 'deep-space element sets (period >= 225 min) are not supported',
});

/** Modulo-10 checksum over columns 1-68 (R-ISS-02). */
function computeChecksum(line) {
  let sum = 0;
  for (let index = 0; index < 68; index += 1) {
    const character = line[index];
    if (character >= '0' && character <= '9') {
      sum += character.charCodeAt(0) - 48;
    } else if (character === '-') {
      sum += 1;
    }
  }
  return sum % 10;
}

function checksumDigit(line) {
  if (line.length < 69) {
    return null;
  }
  const digit = line[68];
  if (digit < '0' || digit > '9') {
    throw new RangeError(`TLE_CHECKSUM: column 69 of ${line.slice(0, 8)}… is not a digit`);
  }
  return Number(digit);
}

/**
 * Parse a two-line element set with the fixed-column layout of
 * `specs/references/tle-sgp4.md` (R-ISS-01, R-ISS-02).
 */
export function parseTle(line1, line2) {
  requireValue(line1, 'line1');
  requireValue(line2, 'line2');
  if (typeof line1 !== 'string' || typeof line2 !== 'string') {
    throw new RangeError('TLE_COLUMNS: TLE lines are text');
  }
  const first = line1.replace(/\s+$/, '');
  const second = line2.replace(/\s+$/, '');
  if (first.length < 64 || second.length < 68) {
    throw new RangeError('TLE_COLUMNS: TLE lines are shorter than the fixed-column format');
  }
  if (!first.startsWith('1 ') || !second.startsWith('2 ')) {
    throw new RangeError('TLE_COLUMNS: TLE lines must begin with "1 " and "2 "');
  }
  const satnum1 = first.slice(2, 7);
  const satnum2 = second.slice(2, 7);
  if (satnum1 !== satnum2) {
    throw new RangeError(`TLE_SATNUM_MISMATCH: ${satnum1} and ${satnum2} differ`);
  }

  const checksum1 = checksumDigit(first);
  const checksum2 = checksumDigit(second);

  const twoDigitYear = Number(first.slice(18, 20));
  const epochDays = Number(first.slice(20, 32));
  const inclinationDeg = Number(second.slice(8, 16));
  const raanDeg = Number(second.slice(17, 25));
  const eccentricity = Number(`0.${second.slice(26, 33).replace(/ /g, '0')}`);
  const argumentOfPerigeeDeg = Number(second.slice(34, 42));
  const meanAnomalyDeg = Number(second.slice(43, 51));
  const meanMotionRevPerDay = Number(second.slice(52, 63));
  const revolutionNumber = Number(second.slice(63, 68));
  const bstarMantissa = Number(`${first[53]}.${first.slice(54, 59).replace(/ /g, '0')}`);
  const bstarExponent = Number(first.slice(59, 61));

  if (
    !Number.isFinite(epochDays) ||
    !Number.isFinite(inclinationDeg) ||
    !Number.isFinite(raanDeg) ||
    !Number.isFinite(eccentricity) ||
    !Number.isFinite(argumentOfPerigeeDeg) ||
    !Number.isFinite(meanAnomalyDeg) ||
    !Number.isFinite(meanMotionRevPerDay)
  ) {
    throw new RangeError('TLE_COLUMNS: a numeric field of the element set is unreadable');
  }

  const year = twoDigitYear < 57 ? 2000 + twoDigitYear : 1900 + twoDigitYear;
  const yearStartJd = julianDateFromUtc(`${String(year).padStart(4, '0')}-01-01T00:00:00Z`);
  const epochJdUt = yearStartJd + (epochDays - 1);

  return {
    noradId: Number(satnum1),
    classification: first[7] || 'U',
    internationalDesignator: first.slice(9, 17).trim(),
    epochUtc: utcIsoFromJulianDate(epochJdUt),
    epochJdUt,
    meanMotionRevPerDay,
    eccentricity,
    inclinationDeg,
    raanDeg,
    argumentOfPerigeeDeg,
    meanAnomalyDeg,
    bstar: Number.isFinite(bstarExponent) ? bstarMantissa * 10 ** bstarExponent : 0,
    revolutionNumber,
    checksumOk:
      checksum1 !== null &&
      checksum2 !== null &&
      checksum1 === computeChecksum(first) &&
      checksum2 === computeChecksum(second),
  };
}

/** Un-Kozai the mean motion and derive the auxiliary epoch quantities. */
function initl(elements) {
  const { eccentricity, inclinationRad, meanMotionRadPerMin } = elements;
  const eccsq = eccentricity * eccentricity;
  const omeosq = 1.0 - eccsq;
  const rteosq = Math.sqrt(omeosq);
  const cosio = Math.cos(inclinationRad);
  const cosio2 = cosio * cosio;
  const ak = (XKE / meanMotionRadPerMin) ** X2O3;
  const d1 = (0.75 * J2 * (3.0 * cosio2 - 1.0)) / (rteosq * omeosq);
  let del = d1 / (ak * ak);
  const adel = ak * (1.0 - del * del - del * (1.0 / 3.0 + (134.0 * del * del) / 81.0));
  del = d1 / (adel * adel);
  const no = meanMotionRadPerMin / (1.0 + del);
  const ao = (XKE / no) ** X2O3;
  const sinio = Math.sin(inclinationRad);
  const po = ao * omeosq;
  const con42 = 1.0 - 5.0 * cosio2;
  const con41 = -con42 - cosio2 - cosio2;
  const posq = po * po;
  const rp = ao * (1.0 - eccentricity);
  return {
    no,
    ainv: 1.0 / ao,
    ao,
    con41,
    con42,
    cosio,
    cosio2,
    eccsq,
    omeosq,
    posq,
    rp,
    rteosq,
    sinio,
  };
}

/** Initialise the near-Earth SGP4 coefficients (sgp4init). */
function sgp4init(input) {
  const satrec = {
    isimp: 0,
    method: 'n',
    aycof: 0,
    con41: 0,
    cc1: 0,
    cc4: 0,
    cc5: 0,
    d2: 0,
    d3: 0,
    d4: 0,
    delmo: 0,
    eta: 0,
    argpdot: 0,
    omgcof: 0,
    sinmao: 0,
    t2cof: 0,
    t3cof: 0,
    t4cof: 0,
    t5cof: 0,
    x1mth2: 0,
    x7thm1: 0,
    mdot: 0,
    nodedot: 0,
    xlcof: 0,
    xmcof: 0,
    nodecf: 0,
    deepSpace: false,
  };
  satrec.bstar = input.bstar;
  satrec.ecco = input.eccentricity;
  satrec.argpo = input.argumentOfPerigeeRad;
  satrec.inclo = input.inclinationRad;
  satrec.mo = input.meanAnomalyRad;
  satrec.noKozai = input.meanMotionRadPerMin;
  satrec.meanMotionRadPerMin = input.meanMotionRadPerMin;
  satrec.nodeo = input.raanRad;

  const ss = 78.0 / RADIUS_EARTH_KM + 1.0;
  const qzms2ttemp = (120.0 - 78.0) / RADIUS_EARTH_KM;
  const qzms2t = qzms2ttemp * qzms2ttemp * qzms2ttemp * qzms2ttemp;

  const aux = initl({
    eccentricity: satrec.ecco,
    inclinationRad: satrec.inclo,
    meanMotionRadPerMin: satrec.noKozai,
  });
  satrec.noUnkozai = aux.no;
  satrec.con41 = aux.con41;
  satrec.a = (aux.no * TUMIN) ** (-2.0 / 3.0);
  satrec.alta = satrec.a * (1.0 + satrec.ecco) - 1.0;
  satrec.altp = satrec.a * (1.0 - satrec.ecco) - 1.0;

  const ao = aux.ao;
  const cosio = aux.cosio;
  const cosio2 = aux.cosio2;
  const eccsq = aux.eccsq;
  const omeosq = aux.omeosq;
  const posq = aux.posq;
  const rp = aux.rp;
  const rteosq = aux.rteosq;
  const sinio = aux.sinio;

  if (!(omeosq >= 0.0 || satrec.noUnkozai >= 0.0)) {
    return satrec;
  }

  satrec.isimp = 0;
  if (rp < 220.0 / RADIUS_EARTH_KM + 1.0) {
    satrec.isimp = 1;
  }
  let sfour = ss;
  let qzms24 = qzms2t;
  const perige = (rp - 1.0) * RADIUS_EARTH_KM;
  if (perige < 156.0) {
    sfour = perige - 78.0;
    if (perige < 98.0) {
      sfour = 20.0;
    }
    const qzms24temp = (120.0 - sfour) / RADIUS_EARTH_KM;
    qzms24 = qzms24temp * qzms24temp * qzms24temp * qzms24temp;
    sfour = sfour / RADIUS_EARTH_KM + 1.0;
  }
  const pinvsq = 1.0 / posq;
  const tsi = 1.0 / (ao - sfour);
  satrec.eta = ao * satrec.ecco * tsi;
  const etasq = satrec.eta * satrec.eta;
  const eeta = satrec.ecco * satrec.eta;
  const psisq = Math.abs(1.0 - etasq);
  const coef = qzms24 * tsi ** 4.0;
  const coef1 = coef / psisq ** 3.5;
  const cc2 =
    coef1 *
    satrec.noUnkozai *
    (ao * (1.0 + 1.5 * etasq + eeta * (4.0 + etasq)) +
      ((0.375 * J2 * tsi) / psisq) * satrec.con41 * (8.0 + 3.0 * etasq * (8.0 + etasq)));
  satrec.cc1 = satrec.bstar * cc2;
  let cc3 = 0.0;
  if (satrec.ecco > 0.0001) {
    cc3 = (-2.0 * coef * tsi * J3OJ2 * satrec.noUnkozai * sinio) / satrec.ecco;
  }
  satrec.x1mth2 = 1.0 - cosio2;
  satrec.cc4 =
    2.0 *
    satrec.noUnkozai *
    coef1 *
    ao *
    omeosq *
    (satrec.eta * (2.0 + 0.5 * etasq) +
      satrec.ecco * (0.5 + 2.0 * etasq) -
      ((J2 * tsi) / (ao * psisq)) *
        (-3.0 * satrec.con41 * (1.0 - 2.0 * eeta + etasq * (1.5 - 0.5 * eeta)) +
          0.75 * satrec.x1mth2 * (2.0 * etasq - eeta * (1.0 + etasq)) * Math.cos(2.0 * satrec.argpo)));
  satrec.cc5 =
    2.0 * coef1 * ao * omeosq * (1.0 + 2.75 * (etasq + eeta) + eeta * etasq);
  const cosio4 = cosio2 * cosio2;
  const temp1 = 1.5 * J2 * pinvsq * satrec.noUnkozai;
  const temp2 = 0.5 * temp1 * J2 * pinvsq;
  const temp3 = -0.46875 * J4 * pinvsq * pinvsq * satrec.noUnkozai;
  satrec.mdot =
    satrec.noUnkozai +
    0.5 * temp1 * rteosq * satrec.con41 +
    0.0625 * temp2 * rteosq * (13.0 - 78.0 * cosio2 + 137.0 * cosio4);
  satrec.argpdot =
    -0.5 * temp1 * aux.con42 +
    0.0625 * temp2 * (7.0 - 114.0 * cosio2 + 395.0 * cosio4) +
    temp3 * (3.0 - 36.0 * cosio2 + 49.0 * cosio4);
  const xhdot1 = -temp1 * cosio;
  satrec.nodedot =
    xhdot1 +
    (0.5 * temp2 * (4.0 - 19.0 * cosio2) + 2.0 * temp3 * (3.0 - 7.0 * cosio2)) * cosio;
  satrec.omgcof = satrec.bstar * cc3 * Math.cos(satrec.argpo);
  satrec.xmcof = 0.0;
  if (satrec.ecco > 0.0001) {
    satrec.xmcof = (-X2O3 * coef * satrec.bstar) / eeta;
  }
  satrec.nodecf = 3.5 * omeosq * xhdot1 * satrec.cc1;
  satrec.t2cof = 1.5 * satrec.cc1;
  if (Math.abs(cosio + 1.0) > 1.5e-12) {
    satrec.xlcof = (-0.25 * J3OJ2 * sinio * (3.0 + 5.0 * cosio)) / (1.0 + cosio);
  } else {
    satrec.xlcof = (-0.25 * J3OJ2 * sinio * (3.0 + 5.0 * cosio)) / TEMP4;
  }
  satrec.aycof = -0.5 * J3OJ2 * sinio;
  const delmotemp = 1.0 + satrec.eta * Math.cos(satrec.mo);
  satrec.delmo = delmotemp * delmotemp * delmotemp;
  satrec.sinmao = Math.sin(satrec.mo);
  satrec.x7thm1 = 7.0 * cosio2 - 1.0;

  if ((2 * PI) / satrec.noUnkozai >= 225.0) {
    satrec.method = 'd';
    satrec.deepSpace = true;
    return satrec;
  }

  if (satrec.isimp !== 1) {
    const cc1sq = satrec.cc1 * satrec.cc1;
    satrec.d2 = 4.0 * ao * tsi * cc1sq;
    const temp = (satrec.d2 * tsi * satrec.cc1) / 3.0;
    satrec.d3 = (17.0 * ao + sfour) * temp;
    satrec.d4 = 0.5 * temp * ao * tsi * (221.0 * ao + 31.0 * sfour) * satrec.cc1;
    satrec.t3cof = satrec.d2 + 2.0 * cc1sq;
    satrec.t4cof =
      0.25 * (3.0 * satrec.d3 + satrec.cc1 * (12.0 * satrec.d2 + 10.0 * cc1sq));
    satrec.t5cof =
      0.2 *
      (3.0 * satrec.d4 +
        12.0 * satrec.cc1 * satrec.d3 +
        6.0 * satrec.d2 * satrec.d2 +
        15.0 * cc1sq * (2.0 * satrec.d2 + cc1sq));
  }
  return satrec;
}

/** Propagate an initialised record by `tsince` minutes (sgp4). */
function sgp4(state, tsince) {
  const satrec = state;
  const vkmpersec = (RADIUS_EARTH_KM * XKE) / 60.0;
  const xmdf = satrec.mo + satrec.mdot * tsince;
  const argpdf = satrec.argpo + satrec.argpdot * tsince;
  const nodedf = satrec.nodeo + satrec.nodedot * tsince;
  let argpm = argpdf;
  let mm = xmdf;
  const t2 = tsince * tsince;
  let nodem = nodedf + satrec.nodecf * t2;
  let tempa = 1.0 - satrec.cc1 * tsince;
  let tempe = satrec.bstar * satrec.cc4 * tsince;
  let templ = satrec.t2cof * t2;

  if (satrec.isimp !== 1) {
    const delomg = satrec.omgcof * tsince;
    const delmtemp = 1.0 + satrec.eta * Math.cos(xmdf);
    const delm = satrec.xmcof * (delmtemp * delmtemp * delmtemp - satrec.delmo);
    const temp = delomg + delm;
    mm = xmdf + temp;
    argpm = argpdf - temp;
    const t3 = t2 * tsince;
    const t4 = t3 * tsince;
    tempa = tempa - satrec.d2 * t2 - satrec.d3 * t3 - satrec.d4 * t4;
    tempe += satrec.bstar * satrec.cc5 * (Math.sin(mm) - satrec.sinmao);
    templ = templ + satrec.t3cof * t3 + t4 * (satrec.t4cof + tsince * satrec.t5cof);
  }

  let nm = satrec.noUnkozai;
  let em = satrec.ecco;
  const inclm = satrec.inclo;
  if (satrec.method === 'd') {
    return { error: 7 };
  }
  if (nm <= 0.0) {
    return { error: 2 };
  }
  let am = (XKE / nm) ** X2O3 * tempa * tempa;
  nm = XKE / am ** 1.5;
  em -= tempe;
  if (em >= 1.0 || em < -0.001) {
    return { error: 1 };
  }
  if (em < 1e-6) {
    em = 1e-6;
  }
  mm += satrec.noUnkozai * templ;
  const xlm = mm + argpm + nodem;
  const emsq = em * em;
  nodem %= TWOPI;
  argpm %= TWOPI;
  const xlmMod = xlm % TWOPI;
  mm = (xlmMod - argpm - nodem) % TWOPI;

  const sinim = Math.sin(inclm);
  const cosim = Math.cos(inclm);
  const ep = em;
  const xincp = inclm;
  const argpp = argpm;
  const nodep = nodem;
  const mp = mm;
  const sinip = sinim;
  const cosip = cosim;

  const axnl = ep * Math.cos(argpp);
  const temp = 1.0 / (am * (1.0 - ep * ep));
  const aynl = ep * Math.sin(argpp) + temp * satrec.aycof;
  const xl = mp + argpp + nodep + temp * satrec.xlcof * axnl;
  const u = (xl - nodep) % TWOPI;
  let eo1 = u;
  let tem5 = 9999.9;
  let sineo1 = 0;
  let coseo1 = 0;
  let ktr = 1;
  while (Math.abs(tem5) >= 1e-12 && ktr <= 10) {
    sineo1 = Math.sin(eo1);
    coseo1 = Math.cos(eo1);
    tem5 = 1.0 - coseo1 * axnl - sineo1 * aynl;
    tem5 = (u - aynl * coseo1 + axnl * sineo1 - eo1) / tem5;
    if (Math.abs(tem5) >= 0.95) {
      tem5 = tem5 > 0.0 ? 0.95 : -0.95;
    }
    eo1 += tem5;
    ktr += 1;
  }

  const ecose = axnl * coseo1 + aynl * sineo1;
  const esine = axnl * sineo1 - aynl * coseo1;
  const el2 = axnl * axnl + aynl * aynl;
  const pl = am * (1.0 - el2);
  if (pl < 0.0) {
    return { error: 4 };
  }

  const rl = am * (1.0 - ecose);
  const rdotl = (Math.sqrt(am) * esine) / rl;
  const rvdotl = Math.sqrt(pl) / rl;
  const betal = Math.sqrt(1.0 - el2);
  const temp2 = esine / (1.0 + betal);
  let sinu = (am / rl) * (sineo1 - aynl - axnl * temp2);
  let cosu = (am / rl) * (coseo1 - axnl + aynl * temp2);
  let su = Math.atan2(sinu, cosu);
  let sin2u = (cosu + cosu) * sinu;
  let cos2u = 1.0 - 2.0 * sinu * sinu;
  const tempPl = 1.0 / pl;
  const temp1 = 0.5 * J2 * tempPl;
  const temp22 = temp1 * tempPl;
  const mrt =
    rl * (1.0 - 1.5 * temp22 * betal * satrec.con41) +
    0.5 * temp1 * satrec.x1mth2 * cos2u;
  su -= 0.25 * temp22 * satrec.x7thm1 * sin2u;
  const xnode = nodep + 1.5 * temp22 * cosip * sin2u;
  const xinc = xincp + 1.5 * temp22 * cosip * sinip * cos2u;
  const mvt = rdotl - (nm * temp1 * satrec.x1mth2 * sin2u) / XKE;
  const rvdot = rvdotl + (nm * temp1 * (satrec.x1mth2 * cos2u + 1.5 * satrec.con41)) / XKE;

  const sinsu = Math.sin(su);
  const cossu = Math.cos(su);
  const snod = Math.sin(xnode);
  const cnod = Math.cos(xnode);
  const sini = Math.sin(xinc);
  const cosi = Math.cos(xinc);
  const xmx = -snod * cosi;
  const xmy = cnod * cosi;
  const ux = xmx * sinsu + cnod * cossu;
  const uy = xmy * sinsu + snod * cossu;
  const uz = sini * sinsu;
  const vx = xmx * cossu - cnod * sinsu;
  const vy = xmy * cossu - snod * sinsu;
  const vz = sini * cossu;

  const radius = mrt * RADIUS_EARTH_KM;
  if (mrt < 1.0) {
    return { error: 6 };
  }
  return {
    error: 0,
    xKm: radius * ux,
    yKm: radius * uy,
    zKm: radius * uz,
    vxKmS: (mvt * ux + rvdot * vx) * vkmpersec,
    vyKmS: (mvt * uy + rvdot * vy) * vkmpersec,
    vzKmS: (mvt * uz + rvdot * vz) * vkmpersec,
  };
}

/** Initialised propagator state for one parsed element set, cached by epoch and elements. */
const initCache = new Map();

function initialisedState(parsedTle) {
  const key = [
    parsedTle.epochJdUt,
    parsedTle.meanMotionRevPerDay,
    parsedTle.eccentricity,
    parsedTle.inclinationDeg,
    parsedTle.raanDeg,
    parsedTle.argumentOfPerigeeDeg,
    parsedTle.meanAnomalyDeg,
    parsedTle.bstar,
  ].join('|');
  const cached = initCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const state = sgp4init({
    bstar: requireFinite(parsedTle.bstar, 'bstar'),
    eccentricity: requireFinite(parsedTle.eccentricity, 'eccentricity'),
    argumentOfPerigeeRad: requireFinite(parsedTle.argumentOfPerigeeDeg, 'argumentOfPerigeeDeg') * DEG2RAD,
    inclinationRad: requireFinite(parsedTle.inclinationDeg, 'inclinationDeg') * DEG2RAD,
    meanAnomalyRad: requireFinite(parsedTle.meanAnomalyDeg, 'meanAnomalyDeg') * DEG2RAD,
    meanMotionRadPerMin: (requireFinite(parsedTle.meanMotionRevPerDay, 'meanMotionRevPerDay') * 2 * PI) / 1440,
    raanRad: requireFinite(parsedTle.raanDeg, 'raanDeg') * DEG2RAD,
  });
  initCache.set(key, state);
  return state;
}

/**
 * Propagate a parsed element set to `jdUt`, returning TEME position in km and
 * velocity in km/s, or an SGP4 error string with null components (R-ISS-03).
 */
export function propagateTeme(parsedTle, jdUt) {
  const tle = requireObject(parsedTle, 'parsedTle');
  const jd = requireFinite(jdUt, 'jdUt');
  const epochJd = requireFinite(tle.epochJdUt, 'epochJdUt');
  const state = initialisedState(tle);
  if (state.deepSpace) {
    return {
      xKm: null,
      yKm: null,
      zKm: null,
      vxKmS: null,
      vyKmS: null,
      vzKmS: null,
      error: SGP4_ERRORS[7],
    };
  }
  const result = sgp4(state, (jd - epochJd) * 1440);
  if (result.error !== 0) {
    return {
      xKm: null,
      yKm: null,
      zKm: null,
      vxKmS: null,
      vyKmS: null,
      vzKmS: null,
      error: SGP4_ERRORS[result.error] || SGP4_ERRORS[1],
    };
  }
  return {
    xKm: result.xKm,
    yKm: result.yKm,
    zKm: result.zKm,
    vxKmS: result.vxKmS,
    vyKmS: result.vyKmS,
    vzKmS: result.vzKmS,
    error: null,
  };
}
