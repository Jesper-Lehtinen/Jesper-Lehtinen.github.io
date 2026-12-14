// Sky-dome scene builder (R-DOME-01 … R-DOME-08).
//
// `projectSkyToDome` is the zenith-centred azimuthal equidistant projection of
// R-DOME-01; `buildDomeScene` is a pure function of the state object it is
// given (R-ARCH-07.2): it reads the clock only through `state.timeUtc`, never
// touches the DOM and returns a plain JSON-serialisable object (R-ARCH-06.1).

import { payload } from '../data/payloads.js';
import { applyRefraction, equatorialToHorizontal, precessFromJ2000 } from '../astro/coords.js';
import { moonIllumination, moonPosition } from '../astro/moon.js';
import { PLANETS, planetGeocentric, planetHeliocentric } from '../astro/planets.js';
import { sunPosition } from '../astro/sun.js';
import { julianDateFromUtc } from '../astro/time.js';
import { requireFinite, requireObject, requireString } from '../astro/util.js';

const DEG = Math.PI / 180;
const INCLUSIVE_EPSILON = 1e-9;

/**
 * The logical projection box used when no viewport is supplied.
 *
 * `DomeScene` carries no `widthPx`/`heightPx` field (R-DOME-08 pins its key
 * set), so the box is recoverable from `horizon`: `widthPx === x0 + x1` and
 * `heightPx === y0 + y1` (AC-DOME-06.1). The browser passes the real canvas
 * size so the painter can draw one scene pixel per canvas pixel.
 */
export const DOME_VIEWPORT = Object.freeze({ widthPx: 1000, heightPx: 1000 });

const CARDINALS = Object.freeze([
  { label: 'N', azDeg: 0 },
  { label: 'E', azDeg: 90 },
  { label: 'S', azDeg: 180 },
  { label: 'W', azDeg: 270 },
]);

/**
 * Planet magnitudes are not pinned by the specification beyond "a finite
 * number" (AC-DOME-04.1). These are the standard V(1,0) constants with their
 * published phase-angle terms, evaluated from the heliocentric distance, the
 * geocentric distance and the Sun-planet-Earth phase angle.
 */
const PLANET_MAGNITUDE_MODELS = Object.freeze({
  mercury: { v1: -0.42, phase: (a) => 0.038 * a - 0.000273 * a * a + 0.000002 * a * a * a },
  venus: { v1: -4.4, phase: (a) => 0.0009 * a + 0.000239 * a * a - 0.00000065 * a * a * a },
  mars: { v1: -1.52, phase: (a) => 0.016 * a },
  jupiter: { v1: -9.4, phase: (a) => 0.005 * a },
  saturn: { v1: -8.88, phase: (a) => 0.044 * a },
  uranus: { v1: -7.19, phase: () => 0 },
  neptune: { v1: -6.87, phase: () => 0 },
});

/** `-0` becomes `0` so JSON serialisation round-trips exactly (AC-ARCH-06.1). */
function signed(value) {
  return value === 0 ? 0 : value;
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function resolveViewport(viewport) {
  if (viewport === null || viewport === undefined) {
    return DOME_VIEWPORT;
  }
  const box = requireObject(viewport, 'viewport');
  const widthPx = requireFinite(box.widthPx, 'widthPx');
  const heightPx = requireFinite(box.heightPx, 'heightPx');
  if (widthPx <= 0 || heightPx <= 0) {
    throw new RangeError('OUT_OF_RANGE: the projection box must be positive');
  }
  return { widthPx, heightPx };
}

function requireState(source) {
  const state = requireObject(source, 'state');
  const timeUtc = requireString(state.timeUtc, 'state.timeUtc', 'INVALID_TIME');
  const location = requireObject(state.location, 'state.location');
  return {
    state,
    timeUtc,
    jdUt: julianDateFromUtc(timeUtc),
    latDeg: requireFinite(location.latDeg, 'state.location.latDeg'),
    lonEastDeg: requireFinite(location.lonEastDeg, 'state.location.lonEastDeg'),
    heightM: location.heightM === undefined ? 0 : requireFinite(location.heightM, 'state.location.heightM'),
    bortle: requireFinite(state.bortle, 'state.bortle'),
    limitingMagnitude: requireFinite(state.limitingMagnitude, 'state.limitingMagnitude'),
  };
}

/** Mean-of-date direction of a J2000 position, in the three forms the dome uses. */
function skyDirection(raDeg, decDeg, context) {
  const mean = precessFromJ2000({ raDeg, decDeg, jdUt: context.jdUt });
  const horizontal = equatorialToHorizontal({
    raDeg: mean.raDeg,
    decDeg: mean.decDeg,
    jdUt: context.jdUt,
    latDeg: context.latDeg,
    lonEastDeg: context.lonEastDeg,
  });
  const refraction = applyRefraction(horizontal.altDeg);
  return {
    azDeg: signed(horizontal.azDeg),
    altGeomDeg: signed(horizontal.altDeg),
    altRefrDeg: signed(refraction.altDeg),
  };
}

function project(direction, box) {
  // AC-DOME-02.4: the drawn position uses the refracted altitude, never the
  // geometric one.
  const point = projectSkyToDome({
    azDeg: direction.azDeg,
    altDeg: direction.altRefrDeg,
    widthPx: box.widthPx,
    heightPx: box.heightPx,
  });
  return { x: point.x, y: point.y };
}

function planetMagnitude(id, jdUt, geocentric, earthRadiusAu) {
  const model = PLANET_MAGNITUDE_MODELS[id];
  const heliocentric = planetHeliocentric(id, jdUt);
  const rAu = heliocentric.rAu;
  const distanceAu = geocentric.distanceAu;
  const cosine = clamp(
    (distanceAu * distanceAu + rAu * rAu - earthRadiusAu * earthRadiusAu) / (2 * distanceAu * rAu),
    -1,
    1,
  );
  const phaseAngleDeg = Math.acos(cosine) / DEG;
  const magnitude = model.v1 + 5 * Math.log10(rAu * distanceAu) + model.phase(phaseAngleDeg);
  return Math.round(magnitude * 100) / 100;
}

/**
 * Project a sky direction onto the dome (R-DOME-01).
 *
 * `R = 0.45 * min(widthPx, heightPx)`, `r = R * (90 - altDeg) / 90`, north up;
 * `visible` is `altDeg > 0` — the mathematical horizon (AC-DOME-02.3).
 */
export function projectSkyToDome(input) {
  const params = requireObject(input, 'projectSkyToDome input');
  const azDeg = requireFinite(params.azDeg, 'azDeg');
  const altDeg = requireFinite(params.altDeg, 'altDeg');
  const widthPx = requireFinite(params.widthPx, 'widthPx');
  const heightPx = requireFinite(params.heightPx, 'heightPx');
  if (widthPx <= 0 || heightPx <= 0) {
    throw new RangeError('OUT_OF_RANGE: the projection box must be positive');
  }
  const radius = 0.45 * Math.min(widthPx, heightPx);
  const cx = widthPx / 2;
  const cy = heightPx / 2;
  const r = (radius * (90 - altDeg)) / 90;
  const azimuth = azDeg * DEG;
  return {
    x: signed(cx + r * Math.sin(azimuth)),
    y: signed(cy - r * Math.cos(azimuth)),
    visible: altDeg > 0,
  };
}

/**
 * Build the complete dome scene of R-DOME-08 from one state object.
 *
 * The optional second argument is the logical projection box; it defaults to
 * `DOME_VIEWPORT` and is the only view-dependent input, so two calls with the
 * same arguments are byte-identical (AC-ARCH-07.2).
 */
export function buildDomeScene(source, viewport) {
  const context = requireState(source);
  const box = resolveViewport(viewport);
  const stars = payload('stars');

  const starsOut = new Array(stars.length);
  for (let index = 0; index < stars.length; index += 1) {
    const star = stars[index];
    const direction = skyDirection(star.raDeg, star.decDeg, context);
    const point = project(direction, box);
    starsOut[index] = {
      hip: star.hip,
      mag: star.mag,
      azDeg: direction.azDeg,
      altGeomDeg: direction.altGeomDeg,
      altRefrDeg: direction.altRefrDeg,
      x: point.x,
      y: point.y,
      // AC-DOME-02.3: the mathematical horizon plus the inclusive magnitude cut.
      visible:
        direction.altGeomDeg > 0 && star.mag <= context.limitingMagnitude + INCLUSIVE_EPSILON,
    };
  }

  const overlay = context.state.constellationOverlay === true;
  const segmentsOut = [];
  const labelsOut = [];
  if (overlay) {
    const sortedConstellations = [...payload('constellations')].sort((left, right) =>
      left.abbr < right.abbr ? -1 : left.abbr > right.abbr ? 1 : 0,
    );
    for (const constellation of sortedConstellations) {
      for (const segment of constellation.segments) {
        const first = skyDirection(segment[0], segment[1], context);
        const second = skyDirection(segment[2], segment[3], context);
        const pointA = project(first, box);
        const pointB = project(second, box);
        segmentsOut.push({
          abbr: constellation.abbr,
          x1: pointA.x,
          y1: pointA.y,
          x2: pointB.x,
          y2: pointB.y,
          altGeomMidDeg: signed((first.altGeomDeg + second.altGeomDeg) / 2),
          altRefrMidDeg: signed((first.altRefrDeg + second.altRefrDeg) / 2),
        });
      }
      const label = skyDirection(constellation.labelRaDeg, constellation.labelDecDeg, context);
      const labelPoint = project(label, box);
      labelsOut.push({
        abbr: constellation.abbr,
        x: labelPoint.x,
        y: labelPoint.y,
        azDeg: label.azDeg,
        altGeomDeg: label.altGeomDeg,
        altRefrDeg: label.altRefrDeg,
        visible: label.altGeomDeg > 0,
      });
    }
  }

  const planetsOut = new Array(PLANETS.length);
  for (let index = 0; index < PLANETS.length; index += 1) {
    const id = PLANETS[index];
    const geocentric = planetGeocentric(id, context.jdUt);
    const direction = skyDirection(geocentric.raDeg, geocentric.decDeg, context);
    const point = project(direction, box);
    planetsOut[index] = {
      id,
      azDeg: direction.azDeg,
      altGeomDeg: direction.altGeomDeg,
      altRefrDeg: direction.altRefrDeg,
      x: point.x,
      y: point.y,
      magnitude: planetMagnitude(
        id,
        context.jdUt,
        geocentric,
        planetHeliocentric('earth', context.jdUt).rAu,
      ),
      // AC-DOME-04.2: resolved bodies are never filtered by limiting magnitude.
      visible: direction.altGeomDeg > 0,
    };
  }

  const moon = moonPosition(context.jdUt, {
    latDeg: context.latDeg,
    lonEastDeg: context.lonEastDeg,
    heightM: context.heightM,
  });
  const moonDirection = skyDirection(moon.raDeg, moon.decDeg, context);
  const moonPoint = project(moonDirection, box);
  const illumination = moonIllumination(context.jdUt);

  const sun = sunPosition(context.jdUt);
  const sunMean = precessFromJ2000({ raDeg: sun.raDeg, decDeg: sun.decDeg, jdUt: context.jdUt });
  const sunHorizontal = equatorialToHorizontal({
    raDeg: sunMean.raDeg,
    decDeg: sunMean.decDeg,
    jdUt: context.jdUt,
    latDeg: context.latDeg,
    lonEastDeg: context.lonEastDeg,
  });

  const radius = 0.45 * Math.min(box.widthPx, box.heightPx);
  const cx = box.widthPx / 2;
  const cy = box.heightPx / 2;

  const visibleStars = starsOut.filter((star) => star.visible).length;
  const visiblePlanets = planetsOut.filter((planet) => planet.visible).length;
  const visibleSegments = segmentsOut.filter((segment) => segment.altGeomMidDeg > 0).length;
  const visibleLabels = labelsOut.filter((label) => label.visible).length;

  return {
    schema: 1,
    frame: 'mean-of-date',
    instantUtc: context.timeUtc,
    jdUt: context.jdUt,
    observer: { latDeg: context.latDeg, lonEastDeg: context.lonEastDeg },
    bortle: context.bortle,
    limitingMagnitude: context.limitingMagnitude,
    sunAltDeg: signed(sunHorizontal.altDeg),
    stars: starsOut,
    constellationSegments: segmentsOut,
    constellationLabels: labelsOut,
    planets: planetsOut,
    moon: {
      azDeg: moonDirection.azDeg,
      altGeomDeg: moonDirection.altGeomDeg,
      altRefrDeg: moonDirection.altRefrDeg,
      x: moonPoint.x,
      y: moonPoint.y,
      illuminatedFraction: signed(illumination.illuminatedFraction),
      phaseName: illumination.phaseName,
      waxing: illumination.waxing,
    },
    horizon: {
      x0: signed(cx - radius),
      y0: signed(cy - radius),
      x1: signed(cx + radius),
      y1: signed(cy + radius),
      cardinals: CARDINALS.map((cardinal) => ({
        label: cardinal.label,
        azDeg: cardinal.azDeg,
        altDeg: 0,
      })),
    },
    counts: {
      visibleStars,
      visiblePlanets,
      visibleSegments,
      visibleLabels,
    },
  };
}
