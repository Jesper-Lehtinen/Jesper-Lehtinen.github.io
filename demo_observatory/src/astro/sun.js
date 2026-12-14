// The Sun: the negated geocentric vector of the Earth (R-ALG-10).
//
// No separate low-precision solar series is used, so the Sun and the planets
// cannot disagree about the Earth's orbit.

import { OBLIQUITY_J2000_DEG } from './coords.js';
import { planetHeliocentric } from './planets.js';
import { normaliseDegrees, requireFinite } from './util.js';

const DEG = Math.PI / 180;

/** Geocentric astrometric position of the Sun, `frame: 'ICRF'` (R-ALG-10). */
export function sunPosition(jdUt) {
  const jd = requireFinite(jdUt, 'jdUt');
  const earth = planetHeliocentric('earth', jd);
  const x = -earth.xAu;
  const y = -earth.yAu;
  const z = -earth.zAu;
  const eps = OBLIQUITY_J2000_DEG * DEG;
  const cosEps = Math.cos(eps);
  const sinEps = Math.sin(eps);
  const yEq = y * cosEps - z * sinEps;
  const zEq = y * sinEps + z * cosEps;
  const raDeg = normaliseDegrees(Math.atan2(yEq, x) / DEG);
  const decDeg = Math.atan2(zEq, Math.hypot(x, yEq)) / DEG;
  return {
    raDeg: raDeg === 0 ? 0 : raDeg,
    decDeg: decDeg === 0 ? 0 : decDeg,
    distanceAu: earth.rAu,
    frame: 'ICRF',
  };
}
