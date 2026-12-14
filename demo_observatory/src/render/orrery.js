// Orrery scene builder (R-ORR-01 … R-ORR-04).
//
// The diagram is a top-down, Sun-centred view of the eight bodies with a
// square-root radial compression, plus one live Earth-to-planet sightline per
// non-Earth planet. It is a pure function of its arguments (R-ARCH-07.2) and
// never reads the clock (AC-ORR-03.2).

import { angularSeparationArcmin } from '../astro/coords.js';
import {
  ORRERY_BODIES,
  PLANETS,
  planetGeocentric,
  planetHeliocentric,
} from '../astro/planets.js';
import { sunPosition } from '../astro/sun.js';
import { julianDateFromUtc } from '../astro/time.js';
import { requireFinite, requireObject, requireString } from '../astro/util.js';

/** The radial compression reference of R-ORR-01, in au (Neptune's aphelion). */
const R_REF_AU = 30.07;
const EARTH_INDEX = 2;

/**
 * The logical diagram box used when no viewport is supplied. The scene itself
 * carries `widthPx`/`heightPx`, so this default is only what a headless call
 * gets; the browser passes the real canvas size.
 */
export const ORRERY_VIEWPORT = Object.freeze({ widthPx: 760, heightPx: 500 });

/** `-0` becomes `0` so JSON serialisation round-trips exactly (AC-ARCH-06.1). */
function signed(value) {
  return value === 0 ? 0 : value;
}

function resolveViewport(viewport) {
  if (viewport === null || viewport === undefined) {
    return ORRERY_VIEWPORT;
  }
  const box = requireObject(viewport, 'viewport');
  const widthPx = requireFinite(box.widthPx, 'widthPx');
  const heightPx = requireFinite(box.heightPx, 'heightPx');
  if (widthPx <= 0 || heightPx <= 0) {
    throw new RangeError('OUT_OF_RANGE: the diagram box must be positive');
  }
  return { widthPx, heightPx };
}

/**
 * Build the orrery scene of R-ORR-01 from one state object.
 *
 * Screen placement: `rho = R * sqrt(min(rAu, 30.07) / 30.07)` with
 * `R = 0.45 * min(widthPx, heightPx)`, the Sun at the centre and the ecliptic
 * longitude as the polar angle (east counter-clockwise, north up).
 */
export function buildOrreryScene(source, viewport) {
  const state = requireObject(source, 'state');
  const timeUtc = requireString(state.timeUtc, 'state.timeUtc', 'INVALID_TIME');
  const jdUt = julianDateFromUtc(timeUtc);
  const box = resolveViewport(viewport);

  const radius = 0.45 * Math.min(box.widthPx, box.heightPx);
  const cx = box.widthPx / 2;
  const cy = box.heightPx / 2;

  const bodies = new Array(ORRERY_BODIES.length);
  const screenById = {};
  for (let index = 0; index < ORRERY_BODIES.length; index += 1) {
    const id = ORRERY_BODIES[index];
    const heliocentric = planetHeliocentric(id, jdUt);
    const rho = radius * Math.sqrt(Math.min(heliocentric.rAu, R_REF_AU) / R_REF_AU);
    const lambda = Math.atan2(heliocentric.yAu, heliocentric.xAu);
    const screen = {
      x: signed(cx + rho * Math.cos(lambda)),
      y: signed(cy - rho * Math.sin(lambda)),
    };
    screenById[id] = screen;
    bodies[index] = {
      id,
      heliocentricAu: {
        x: signed(heliocentric.xAu),
        y: signed(heliocentric.yAu),
        z: signed(heliocentric.zAu),
      },
      rAu: signed(heliocentric.rAu),
      screen,
      visible: true,
    };
  }

  const earth = bodies[EARTH_INDEX];
  const earthHeliocentric = planetHeliocentric('earth', jdUt);
  const sun = sunPosition(jdUt);
  const sightlines = PLANETS.map((id) => {
    const heliocentric = planetHeliocentric(id, jdUt);
    const dx = heliocentric.xAu - earthHeliocentric.xAu;
    const dy = heliocentric.yAu - earthHeliocentric.yAu;
    const dz = heliocentric.zAu - earthHeliocentric.zAu;
    const geocentric = planetGeocentric(id, jdUt);
    const screen = screenById[id];
    return {
      from: 'earth',
      to: id,
      x1: earth.screen.x,
      y1: earth.screen.y,
      x2: screen.x,
      y2: screen.y,
      distanceAu: signed(Math.sqrt(dx * dx + dy * dy + dz * dz)),
      // AC-ORR-02.3: the elongation is the Sun-to-planet angular separation.
      elongationDeg: signed(angularSeparationArcmin(sun, geocentric) / 60),
    };
  });

  const selectedId =
    typeof state.selectedPlanetId === 'string' && PLANETS.includes(state.selectedPlanetId)
      ? state.selectedPlanetId
      : null;

  return {
    schema: 1,
    instantUtc: timeUtc,
    jdUt,
    widthPx: box.widthPx,
    heightPx: box.heightPx,
    selectedId,
    sun: { x: signed(cx), y: signed(cy) },
    bodies,
    sightlines,
    bounds: { x0: 0, y0: 0, x1: box.widthPx, y1: box.heightPx },
  };
}
