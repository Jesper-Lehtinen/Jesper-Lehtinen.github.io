// Night Sky Observatory — the browser shell.
//
// One state object, one scrubber and one `<canvas>` drive the three views
// (R-STATE-02, R-PERF-02). Everything this module draws comes from the pure
// builders in `src/render/`, so the painters are the only impure layer and the
// scenes stay a function of the state alone.
//
// `?probe=1` adds the browser probe of R-LAY-07: a hidden `#layout-probe`
// element carrying one JSON object with the AC-LAY-07.1 key set, and
// `window.__nso` with the seven setters and five read helpers of AC-LAY-07.3.

import { payload } from './data/payloads.js';
import { buildIcs } from './planner/ics.js';
import { classifyScroller, collectNestedScrollers } from './probe/scrollers.js';
import { buildDomeScene } from './render/dome.js';
import { buildOrreryScene } from './render/orrery.js';
import { buildPlannerScene } from './render/planner.js';
import { localFromUtc } from './state.js';
import {
  createState,
  limitingMagnitudeFor,
  setBortle,
  setConstellationOverlay,
  setLocalDateTime,
  setLocation,
  setSelectedPlanet,
  setTimeUtc,
  setView,
  storeState,
  tzOffsetMinutes,
  utcFromLocal,
} from './state.js';

const VIEW_CANVAS_IDS = Object.freeze({
  dome: 'dome-canvas',
  orrery: 'orrery-canvas',
  planner: 'chart-canvas',
});
const VIEW_SLOTS = Object.freeze({ dome: 'dome-slot', orrery: 'orrery-slot', planner: 'chart-slot' });
const PROBE_MODE = new URLSearchParams(window.location.search).get('probe') === '1';
const MAX_TARGET_ROWS = 12;
const MAX_PASS_ROWS = 6;

/** Planet names as they are shown; `PLANETS` ids never reach the screen. */
const PLANET_LABELS = Object.freeze({
  mercury: 'Mercury',
  venus: 'Venus',
  mars: 'Mars',
  jupiter: 'Jupiter',
  saturn: 'Saturn',
  uranus: 'Uranus',
  neptune: 'Neptune',
});

/** Messier type keys as natural labels (never a raw enum on screen). */
const TYPE_LABELS = Object.freeze({
  globular: 'Globular cluster',
  open: 'Open cluster',
  galaxy: 'Galaxy',
  planetary: 'Planetary nebula',
  nebula: 'Nebula',
  'supernova-remnant': 'Supernova remnant',
  asterism: 'Asterism',
  other: 'Deep sky',
});

/** Messier id → catalogue type, so the list can name what each object is. */
let messierTypes = null;
function messierTypeOf(id) {
  if (messierTypes === null) {
    messierTypes = new Map(payload('messier').map((record) => [record.id, record.type]));
  }
  return messierTypes.get(id) || 'other';
}

const SERIES_COLORS = Object.freeze([
  '#8ab4f8',
  '#f4bd72',
  '#6fd6c4',
  '#f08c8c',
  '#b39df1',
  '#9fd47a',
  '#7fc7e8',
  '#e8a6d1',
  '#c8d67a',
  '#a9b6c8',
]);

const STATUS_DEFAULT = 'One clock drives all three views. Scrub the night to move it.';

const MESSAGES = Object.freeze({
  REQUIRED: 'This field is required.',
  INVALID_TIME: 'That is not a date in YYYY-MM-DD form.',
  LEAP_SECOND_UNSUPPORTED: 'Leap seconds are not supported.',
  NOT_A_NUMBER: 'This field needs a number.',
  LAT_OUT_OF_RANGE: 'Latitude must lie between −90° and 90°.',
  LON_OUT_OF_RANGE: 'Longitude must lie between −180° and 180°.',
  HEIGHT_OUT_OF_RANGE: 'Height must lie between −500 m and 9000 m.',
  INVALID_TIMEZONE: 'Unknown time zone — use an IANA name such as Europe/Helsinki.',
  OUT_OF_RANGE: 'That value is outside the allowed range.',
  TLE_COLUMNS: 'The bundled element set is malformed.',
  TLE_CHECKSUM: 'The bundled element set failed its checksum.',
  TLE_SATNUM_MISMATCH: 'The bundled element set is inconsistent.',
  TLE_OUT_OF_WINDOW: 'The bundled element set has aged out of its validity window.',
  EXPORT_EMPTY: 'Nothing on this night is exportable yet.',
  DUPLICATE_UID: 'The export would repeat an event.',
  NO_DARKNESS: 'No darkness threshold applies on this date.',
});

// ------------------------------------------------------------------ elements

function byId(id) {
  return document.getElementById(id);
}

const canvas = byId('dome-canvas');
const context = canvas.getContext('2d');
const probeElement = byId('layout-probe');
const statusLine = byId('status-line');
const mastheadContext = byId('masthead-context');
const presetSelect = byId('location-preset');
const latInput = byId('lat-input');
const lonInput = byId('lon-input');
const heightInput = byId('height-input');
const tzInput = byId('tz-input');
const dateInput = byId('date-input');
const timeSlider = byId('time-slider');
const timeReadout = byId('time-readout');
const bortleSlider = byId('bortle-slider');
const bortleReadout = byId('bortle-readout');
const overlayToggle = byId('overlay-toggle');
const planetSelect = byId('planet-select');
const domeReadouts = byId('dome-readouts');
const orreryReadouts = byId('orrery-readouts');
const chartMeta = byId('chart-meta');
const chartLegend = byId('chart-legend');
const issStatus = byId('iss-status');
const issWarning = byId('iss-stale-warning');
const issRows = byId('iss-rows');
const targetsMeta = byId('targets-meta');
const targetRows = byId('target-rows');
const exportButton = byId('export-ics');
const exportStatus = byId('export-status');
const viewTabs = Array.from(document.querySelectorAll('[data-view]'));
const viewPanels = Array.from(document.querySelectorAll('[data-panel]'));

// ------------------------------------------------------------------- runtime

const consoleErrors = [];
const downloadState = { mime: null };
const longTaskState = { count: 0 };
const sceneCache = new Map();
const buildCounts = new Map();

let state = createState();
let frameCounter = 0;
let updateFrame = 0;
let propagationFrames = 0;
let pendingScrub = null;
let pendingBortle = null;
let scheduled = false;
let loaded = document.readyState === 'complete';
let ready = false;
let highlightedTargetId = null;

window.addEventListener('error', (event) => {
  consoleErrors.push(String(event.message || 'error'));
});
window.addEventListener('unhandledrejection', (event) => {
  consoleErrors.push(String(event.reason));
});

try {
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.duration > 50) {
        longTaskState.count += 1;
      }
    }
  });
  observer.observe({ entryTypes: ['longtask'] });
} catch {
  longTaskState.count = 0;
}

// --------------------------------------------------------------- small utils

function clockText(minutesOfDay) {
  const minutes = ((Math.floor(minutesOfDay) % 1440) + 1440) % 1440;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function numberText(value, places) {
  const rounded = Number(value.toFixed(places));
  return String(rounded);
}

/** One-decimal display, always with the decimal (`6.0`, not `6`). */
function decimalText(value, places) {
  return value.toFixed(places);
}

/** The Sun's altitude as a reader would say it: `25.7° below`, `6.6° above`. */
function sunAltitudeText(sunAltDeg) {
  const magnitude = decimalText(Math.abs(sunAltDeg), 1);
  return sunAltDeg >= 0 ? `${magnitude}° above` : `${magnitude}° below`;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function setStatus(text, code) {
  statusLine.textContent = text;
  if (code) {
    statusLine.dataset.errorCode = code;
    statusLine.dataset.tone = 'error';
  } else {
    delete statusLine.dataset.errorCode;
    statusLine.dataset.tone = 'info';
  }
}

function reportError(error) {
  const message = error instanceof Error ? error.message : String(error);
  const code = message.split(':')[0].trim();
  setStatus(`${MESSAGES[code] || message}`, code);
}

function run(action, recover) {
  try {
    action();
  } catch (error) {
    reportError(error);
    if (recover) {
      recover();
    }
  }
}

function sceneViewOrThrow(view) {
  if (!Object.prototype.hasOwnProperty.call(VIEW_CANVAS_IDS, view)) {
    throw new RangeError(`OUT_OF_RANGE: ${view} is not a view`);
  }
  return view;
}

// --------------------------------------------------------------------- state

/** The logical projection box a scene was built in (R-DOME-08, R-ORR-01). */
function sceneBox(view, scene) {
  if (view === 'dome') {
    return {
      widthPx: scene.horizon.x0 + scene.horizon.x1,
      heightPx: scene.horizon.y0 + scene.horizon.y1,
    };
  }
  return { widthPx: scene.widthPx, heightPx: scene.heightPx };
}

/** Fit a logical scene box into the canvas; returns scale and centring offset. */
function fitBox(box, size) {
  const scale = Math.min(size.cssWidth / box.widthPx, size.cssHeight / box.heightPx);
  return {
    scale,
    offsetX: (size.cssWidth - box.widthPx * scale) / 2,
    offsetY: (size.cssHeight - box.heightPx * scale) / 2,
  };
}

/**
 * Build (or reuse) one scene for the current state.
 *
 * Scenes are viewport-independent: the dome and orrery are built in their fixed
 * logical boxes (`DOME_VIEWPORT`, `ORRERY_VIEWPORT`) and painted scaled to fit,
 * so a resize never re-projects the sky and the browser builds exactly the
 * scenes the Node suite asserts against.
 */
function getScene(view) {
  sceneViewOrThrow(view);
  const cached = sceneCache.get(view);
  if (cached !== undefined) {
    return cached;
  }
  let scene;
  if (view === 'dome') {
    scene = buildDomeScene(state);
  } else if (view === 'orrery') {
    scene = buildOrreryScene(state);
  } else {
    scene = buildPlannerScene(state);
  }
  sceneCache.set(view, scene);
  buildCounts.set(view, (buildCounts.get(view) || 0) + 1);
  return scene;
}

function commitState() {
  storeState(state);
  sceneCache.clear();
  buildCounts.clear();
  updateFrame = frameCounter;
  syncControls();
}

function applyState(next) {
  state = next;
  commitState();
  scheduleRender();
  return state;
}

function scheduleRender() {
  if (!scheduled) {
    scheduled = true;
    window.requestAnimationFrame(onFrame);
  }
}

function onFrame() {
  scheduled = false;
  frameCounter += 1;
  let changed = false;
  if (pendingScrub !== null) {
    state = setLocalDateTime(state, {
      dateLocal: state.scrubber.dateLocal,
      minutesOfDay: pendingScrub,
    });
    pendingScrub = null;
    changed = true;
  }
  if (pendingBortle !== null) {
    state = setBortle(state, pendingBortle);
    pendingBortle = null;
    changed = true;
  }
  if (changed) {
    commitState();
  }
  render();
}

function render() {
  const view = sceneViewOrThrow(state.activeView);
  activateView(view);
  const size = sizeCanvas();
  const scene = getScene(view);
  paint(view, scene, size);
  updatePanels(view, scene);
  // Panels change the layout, so the frame may have settled to a new size in
  // this same frame; re-measure and repaint the *same* scene (scenes are
  // viewport-independent, so no second build happens).
  const settled = sizeCanvas();
  if (settled.cssWidth !== size.cssWidth || settled.cssHeight !== size.cssHeight) {
    paint(view, scene, settled);
  }
  propagationFrames = Math.min(1, Math.max(0, frameCounter - updateFrame));
  ready = true;
  if (PROBE_MODE && loaded) {
    writeProbe();
  }
}

// ---------------------------------------------------------------- chrome sync

function syncControls() {
  presetSelect.value = state.location.presetId === null ? '' : state.location.presetId;
  latInput.value = numberText(state.location.latDeg, 4);
  lonInput.value = numberText(state.location.lonEastDeg, 4);
  heightInput.value = numberText(state.location.heightM, 0);
  tzInput.value = state.location.tzId;
  dateInput.value = state.scrubber.dateLocal;
  timeSlider.value = String(state.scrubber.minutesOfDay);
  timeReadout.textContent = clockText(state.scrubber.minutesOfDay);
  bortleSlider.value = String(state.bortle);
  bortleReadout.textContent = `Bortle ${state.bortle} · LM ${decimalText(state.limitingMagnitude, 1)}`;
  overlayToggle.checked = state.constellationOverlay;
  planetSelect.value = state.selectedPlanetId === null ? '' : state.selectedPlanetId;
  const presetName = state.location.presetId === null
    ? 'Manual site'
    : (payload('locations').presets.find((preset) => preset.id === state.location.presetId) || {}).name ||
      'Manual site';
  mastheadContext.textContent =
    `${presetName} · ${clockText(state.scrubber.minutesOfDay)} local · ` +
    `Bortle ${state.bortle} · LM ${decimalText(state.limitingMagnitude, 1)}`;
  for (const tab of viewTabs) {
    tab.setAttribute('aria-selected', tab.dataset.view === state.activeView ? 'true' : 'false');
  }
}

function activateView(view) {
  for (const panel of viewPanels) {
    panel.hidden = panel.dataset.panel !== view;
  }
  const slot = byId(VIEW_SLOTS[view]);
  if (canvas.parentElement !== slot) {
    slot.appendChild(canvas);
  }
  canvas.id = VIEW_CANVAS_IDS[view];
  canvas.setAttribute('aria-label', {
    dome: 'Sky dome: stars, constellations, planets and the Moon above the horizon',
    orrery: 'Orrery: the Sun, the eight planets and the Earth-to-planet sightlines',
    planner: 'Altitude above the horizon through the night for the Sun and the ranked targets',
  }[view]);
}

function sizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const cssWidth = Math.max(1, Math.round(rect.width || 0));
  const cssHeight = Math.max(1, Math.round(rect.height || 0));
  // The backing store rounds *up* so it is never smaller than the fractional
  // CSS box (AC-LAY-06.1's `attrWidth >= cssWidth`).
  const attrWidth = Math.max(cssWidth, Math.ceil((rect.width || 0) * ratio));
  const attrHeight = Math.max(cssHeight, Math.ceil((rect.height || 0) * ratio));
  if (canvas.width !== attrWidth) {
    canvas.width = attrWidth;
  }
  if (canvas.height !== attrHeight) {
    canvas.height = attrHeight;
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { cssWidth, cssHeight, ratio };
}

// ------------------------------------------------------------------ painters

const SKY = Object.freeze({
  ink: '#070b13',
  grid: 'rgba(150, 180, 220, 0.10)',
  ring: 'rgba(150, 180, 220, 0.28)',
  star: '#eef3ff',
  constellation: 'rgba(138, 180, 248, 0.30)',
  label: 'rgba(138, 180, 248, 0.62)',
  ink2: 'rgba(168, 183, 202, 0.78)',
  amber: '#f4bd72',
  moon: '#efe9d8',
  text: 'rgba(200, 214, 232, 0.86)',
});

function starColor(bv) {
  if (bv === null || bv === undefined) {
    return '#e8f0ff';
  }
  if (bv < 0.3) {
    return '#bcd4ff';
  }
  if (bv < 0.9) {
    return '#e8f0ff';
  }
  if (bv < 1.5) {
    return '#fff3dd';
  }
  return '#ffd7a8';
}

function starRadius(mag) {
  return Math.max(0.7, 2.7 - 0.33 * mag);
}

function drawDome(target, scene, box, scale) {
  const width = box.widthPx;
  const height = box.heightPx;
  const cx = width / 2;
  const cy = height / 2;
  const radius = 0.45 * Math.min(width, height);

  const wash = target.createRadialGradient(cx, cy, radius * 0.05, cx, cy, radius * 1.02);
  if (scene.sunAltDeg > 0) {
    wash.addColorStop(0, '#1f3d61');
    wash.addColorStop(0.6, '#16283f');
    wash.addColorStop(1, '#0e1a2b');
  } else if (scene.sunAltDeg > -6) {
    wash.addColorStop(0, '#152a45');
    wash.addColorStop(0.65, '#101d30');
    wash.addColorStop(1, '#0b1420');
  } else if (scene.sunAltDeg > -18) {
    wash.addColorStop(0, '#0e1a2c');
    wash.addColorStop(0.7, '#0a1320');
    wash.addColorStop(1, '#070c15');
  } else {
    wash.addColorStop(0, '#0a1120');
    wash.addColorStop(0.65, '#070c16');
    wash.addColorStop(1, '#05080f');
  }

  target.save();
  target.beginPath();
  target.arc(cx, cy, radius, 0, Math.PI * 2);
  target.fillStyle = wash;
  target.fill();
  target.clip();

  target.strokeStyle = SKY.grid;
  target.lineWidth = 1;
  for (const altitude of [30, 60]) {
    target.beginPath();
    target.arc(cx, cy, (radius * (90 - altitude)) / 90, 0, Math.PI * 2);
    target.stroke();
  }

  if (scene.constellationSegments.length > 0) {
    target.beginPath();
    let drawn = 0;
    for (const segment of scene.constellationSegments) {
      if (segment.altGeomMidDeg <= 0) {
        continue;
      }
      target.moveTo(segment.x1, segment.y1);
      target.lineTo(segment.x2, segment.y2);
      drawn += 1;
    }
    if (drawn > 0) {
      target.strokeStyle = SKY.constellation;
      target.lineWidth = 1;
      target.stroke();
    }
  }

  // Stars are bucketed by colour and size so the whole catalogue costs a
  // handful of fill calls instead of five thousand arcs.
  const buckets = new Map();
  const bright = [];
  for (const star of scene.stars) {
    if (!star.visible) {
      continue;
    }
    if (star.mag < 2.2) {
      bright.push(star);
      continue;
    }
    const sizeBucket = Math.round(starRadius(star.mag) * 2) / 2;
    const key = `${starColor(star.bv)}|${sizeBucket}`;
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = { color: starColor(star.bv), size: sizeBucket, points: [] };
      buckets.set(key, bucket);
    }
    bucket.points.push(star.x, star.y);
  }
  for (const bucket of buckets.values()) {
    target.beginPath();
    for (let index = 0; index < bucket.points.length; index += 2) {
      target.rect(bucket.points[index] - bucket.size / 2, bucket.points[index + 1] - bucket.size / 2, bucket.size, bucket.size);
    }
    target.fillStyle = bucket.color;
    target.fill();
  }
  for (const star of bright) {
    const starSize = starRadius(star.mag);
    target.beginPath();
    target.arc(star.x, star.y, starSize, 0, Math.PI * 2);
    target.fillStyle = starColor(star.bv);
    target.fill();
    target.beginPath();
    target.arc(star.x, star.y, starSize * 2.4, 0, Math.PI * 2);
    target.fillStyle = 'rgba(220, 234, 255, 0.07)';
    target.fill();
  }

  const labelSize = Math.min(20, Math.max(9.5, 10 / Math.max(0.2, scale)));
  target.font = `500 ${labelSize}px ui-monospace, Menlo, Consolas, monospace`;
  target.fillStyle = SKY.label;
  target.textAlign = 'center';
  target.textBaseline = 'middle';
  if (scale >= 0.5) {
    // Labels are clipped by the dome mask, so anything close to the rim is
    // dropped rather than drawn half-visible.
    const rim = radius * 0.92;
    for (const label of scene.constellationLabels) {
      if (!label.visible) {
        continue;
      }
      if (Math.hypot(label.x - cx, label.y - cy) > rim) {
        continue;
      }
      target.fillText(label.abbr, label.x, label.y);
    }
  }

  target.beginPath();
  target.arc(cx, cy, radius, 0, Math.PI * 2);
  target.strokeStyle = SKY.ring;
  target.lineWidth = 1;
  target.stroke();
  target.restore();

  target.font = `600 ${Math.min(18, Math.max(10, 10 / Math.max(0.2, scale)))}px ui-monospace, Menlo, Consolas, monospace`;
  target.fillStyle = SKY.ink2;
  target.textAlign = 'center';
  target.textBaseline = 'middle';
  for (const cardinal of scene.horizon.cardinals) {
    const angle = (cardinal.azDeg * Math.PI) / 180;
    const inset = radius - 11;
    target.fillText(cardinal.label, cx + inset * Math.sin(angle), cy - inset * Math.cos(angle));
  }

  target.save();
  target.beginPath();
  target.arc(cx, cy, radius, 0, Math.PI * 2);
  target.clip();
  target.font = `600 ${Math.min(18, Math.max(10, 10.5 / Math.max(0.2, scale)))}px ui-monospace, Menlo, Consolas, monospace`;
  target.textAlign = 'left';
  target.textBaseline = 'middle';
  for (const planet of scene.planets) {
    if (!planet.visible) {
      continue;
    }
    const selected = planet.id === state.selectedPlanetId;
    target.beginPath();
    target.arc(planet.x, planet.y, selected ? 4.4 : 3.2, 0, Math.PI * 2);
    target.fillStyle = selected ? '#ffe0ab' : SKY.amber;
    target.fill();
    if (selected) {
      target.beginPath();
      target.arc(planet.x, planet.y, 8, 0, Math.PI * 2);
      target.strokeStyle = 'rgba(244, 189, 114, 0.6)';
      target.lineWidth = 1;
      target.stroke();
    }
    target.fillStyle = 'rgba(244, 189, 114, 0.86)';
    target.fillText(PLANET_LABELS[planet.id] || planet.id, planet.x + 7, planet.y + 0.5);
  }

  const moon = scene.moon;
  const moonRadius = 7.5;
  target.beginPath();
  target.arc(moon.x, moon.y, moonRadius, 0, Math.PI * 2);
  target.fillStyle = 'rgba(233, 230, 216, 0.12)';
  target.fill();
  const phase = Math.acos(Math.min(1, Math.max(-1, 2 * moon.illuminatedFraction - 1)));
  target.save();
  target.translate(moon.x, moon.y);
  if (!moon.waxing) {
    target.scale(-1, 1);
  }
  target.beginPath();
  target.arc(0, 0, moonRadius, -Math.PI / 2, Math.PI / 2);
  target.closePath();
  target.fillStyle = SKY.moon;
  target.fill();
  const terminator = Math.abs(Math.cos(phase)) * moonRadius;
  target.beginPath();
  target.ellipse(0, 0, terminator, moonRadius, 0, 0, Math.PI * 2);
  target.fillStyle = moon.illuminatedFraction >= 0.5 ? SKY.moon : 'rgba(16, 22, 34, 0.92)';
  target.fill();
  target.restore();
  target.beginPath();
  target.arc(moon.x, moon.y, 15, 0, Math.PI * 2);
  target.fillStyle = 'rgba(233, 230, 216, 0.05)';
  target.fill();
  target.restore();
}

function drawOrrery(target, scene, box, scale) {
  const width = box.widthPx;
  const height = box.heightPx;
  const sunX = scene.sun.x;
  const sunY = scene.sun.y;
  const radius = 0.45 * Math.min(scene.widthPx, scene.heightPx);
  // Below this scale the diagram is small on screen; labels keep a readable
  // size in scene units and shed the distance suffix that would collide.
  const compact = scale < 0.75;
  const labelSize = Math.min(20, Math.max(9.5, 10 / Math.max(0.2, scale)));

  target.font = `500 ${labelSize}px ui-monospace, Menlo, Consolas, monospace`;
  target.textAlign = 'left';
  target.textBaseline = 'middle';
  target.strokeStyle = 'rgba(120, 150, 190, 0.14)';
  target.lineWidth = 1;
  target.setLineDash([2, 7]);
  // Ring captions reserve their boxes first, so a body label never lands on one.
  const placed = [];
  for (const au of [1, 5, 10, 20, 30]) {
    const ringRadius = radius * Math.sqrt(Math.min(au, 30.07) / 30.07);
    target.beginPath();
    target.arc(sunX, sunY, ringRadius, 0, Math.PI * 2);
    target.stroke();
    if (!compact) {
      const caption = `${au} au`;
      const x = sunX + ringRadius * 0.7071 + 4;
      const y = sunY - ringRadius * 0.7071 - 4;
      target.fillStyle = 'rgba(126, 146, 172, 0.5)';
      target.fillText(caption, x, y);
      placed.push({
        x0: x,
        x1: x + caption.length * labelSize * 0.62,
        y0: y - labelSize * 0.7,
        y1: y + labelSize * 0.7,
      });
    }
  }
  target.setLineDash([]);

  for (const body of scene.bodies) {
    const bodyRadius = Math.hypot(body.screen.x - sunX, body.screen.y - sunY);
    target.beginPath();
    target.arc(sunX, sunY, bodyRadius, 0, Math.PI * 2);
    target.strokeStyle = 'rgba(138, 180, 248, 0.13)';
    target.lineWidth = 1;
    target.stroke();
  }

  for (const line of scene.sightlines) {
    const active = line.to === scene.selectedId;
    target.beginPath();
    target.moveTo(line.x1, line.y1);
    target.lineTo(line.x2, line.y2);
    target.setLineDash(active ? [] : [3, 5]);
    target.strokeStyle = active ? 'rgba(244, 189, 114, 0.85)' : 'rgba(138, 180, 248, 0.28)';
    target.lineWidth = active ? 1.5 : 1;
    target.stroke();
  }
  target.setLineDash([]);

  const glow = target.createRadialGradient(sunX, sunY, 0, sunX, sunY, 34);
  glow.addColorStop(0, 'rgba(255, 226, 170, 0.95)');
  glow.addColorStop(0.28, 'rgba(244, 189, 114, 0.42)');
  glow.addColorStop(1, 'rgba(244, 189, 114, 0)');
  target.beginPath();
  target.arc(sunX, sunY, 34, 0, Math.PI * 2);
  target.fillStyle = glow;
  target.fill();
  target.beginPath();
  target.arc(sunX, sunY, 4.6, 0, Math.PI * 2);
  target.fillStyle = '#ffe6b8';
  target.fill();

  const bodyColors = {
    mercury: '#cdbcaa',
    venus: '#f2d9a0',
    earth: '#8ab4f8',
    mars: '#e08a6a',
    jupiter: '#e3c08d',
    saturn: '#e8d9a8',
    uranus: '#a6e0e0',
    neptune: '#8fa8f0',
  };
  const bodySizes = {
    mercury: 2.6,
    venus: 3.2,
    earth: 3.4,
    mars: 3,
    jupiter: 5.4,
    saturn: 4.8,
    uranus: 4,
    neptune: 4,
  };

  target.font = `500 ${labelSize}px ui-monospace, Menlo, Consolas, monospace`;
  target.textBaseline = 'middle';
  const candidates = [
    { dx: 9, dy: 0, align: 'left' },
    { dx: -9, dy: 0, align: 'right' },
    { dx: 0, dy: -labelSize, align: 'center' },
    { dx: 0, dy: labelSize, align: 'center' },
    { dx: 9, dy: -labelSize, align: 'left' },
    { dx: 9, dy: labelSize, align: 'left' },
  ];
  for (const body of scene.bodies) {
    const x = body.screen.x;
    const y = body.screen.y;
    const selected = body.id === scene.selectedId;
    target.beginPath();
    target.arc(x, y, bodySizes[body.id] || 3, 0, Math.PI * 2);
    target.fillStyle = bodyColors[body.id] || '#c8d4e4';
    target.fill();
    if (body.id === 'saturn') {
      target.beginPath();
      target.ellipse(x, y, 8.2, 2.6, -0.35, 0, Math.PI * 2);
      target.strokeStyle = 'rgba(232, 217, 168, 0.55)';
      target.lineWidth = 1;
      target.stroke();
    }
    if (selected) {
      target.beginPath();
      target.arc(x, y, bodySizes[body.id] + 5.5, 0, Math.PI * 2);
      target.strokeStyle = 'rgba(244, 189, 114, 0.85)';
      target.lineWidth = 1.2;
      target.stroke();
    }
    const label = body.id === 'earth' ? 'Earth' : PLANET_LABELS[body.id] || body.id;
    const text = compact ? label : `${label} ${numberText(body.rAu, 2)} au`;
    const estimate = text.length * labelSize * 0.62;
    let lane = candidates[0];
    for (const option of candidates) {
      const left = option.align === 'left' ? x + option.dx : option.align === 'right' ? x + option.dx - estimate : x - estimate / 2;
      const box = {
        x0: left,
        x1: left + estimate,
        y0: y + option.dy - labelSize * 0.7,
        y1: y + option.dy + labelSize * 0.7,
      };
      const collides = placed.some(
        (other) => box.x0 < other.x1 && box.x1 > other.x0 && box.y0 < other.y1 && box.y1 > other.y0,
      );
      if (!collides) {
        lane = option;
        placed.push(box);
        break;
      }
    }
    target.textAlign = lane.align;
    target.fillStyle = selected ? 'rgba(244, 189, 114, 0.95)' : 'rgba(190, 204, 224, 0.8)';
    target.fillText(text, x + lane.dx, y + lane.dy);
  }

  if (!compact) {
    target.textAlign = 'left';
    target.fillStyle = 'rgba(126, 146, 172, 0.55)';
    target.fillText('ecliptic plane · Sun at centre', 10, height - 12);
  }
}

function drawChart(target, scene, size) {
  const width = size.cssWidth;
  const height = size.cssHeight;
  const pad = { left: 44, right: 14, top: 12, bottom: 24 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const axis = scene.chart.axis;
  const span = axis.xEndJdUt - axis.xStartJdUt;
  if (plotWidth < 12 || plotHeight < 12 || span <= 0) {
    return;
  }
  const xOf = (jdUt) => pad.left + ((jdUt - axis.xStartJdUt) / span) * plotWidth;
  const yOf = (altDeg) =>
    pad.top + (1 - (altDeg - axis.yMinDeg) / (axis.yMaxDeg - axis.yMinDeg)) * plotHeight;

  target.font = '500 9.5px ui-monospace, Menlo, Consolas, monospace';
  target.textBaseline = 'middle';
  target.textAlign = 'right';
  for (const altitude of [-10, 0, 30, 60, 90]) {
    const y = yOf(altitude);
    target.beginPath();
    target.moveTo(pad.left, y);
    target.lineTo(pad.left + plotWidth, y);
    target.strokeStyle = altitude === 0 ? 'rgba(150, 180, 220, 0.28)' : SKY.grid;
    target.lineWidth = 1;
    target.stroke();
    target.fillStyle = 'rgba(131, 147, 169, 0.85)';
    target.fillText(`${altitude}°`, pad.left - 6, y);
  }

  const samples = scene.chart.samples;
  if (samples.length > 0) {
    target.textBaseline = 'top';
    for (let index = 0; index < samples.length; index += 24) {
      const sample = samples[index];
      const x = xOf(sample.jdUt);
      target.beginPath();
      target.moveTo(x, pad.top);
      target.lineTo(x, pad.top + plotHeight);
      target.strokeStyle = 'rgba(150, 180, 220, 0.07)';
      target.stroke();
      const local = localFromUtc(scene.observer.tzId, sample.isoUtc);
      target.fillStyle = 'rgba(131, 147, 169, 0.85)';
      // Keep the first and last labels inside the plot.
      target.textAlign = index === 0 ? 'left' : index + 24 >= samples.length ? 'right' : 'center';
      target.fillText(clockText(local.minutesOfDay), x, pad.top + plotHeight + 6);
    }
  }

  target.textAlign = 'right';
  target.textBaseline = 'middle';
  target.fillStyle = 'rgba(131, 147, 169, 0.7)';
  target.fillText(`${scene.chart.samples.length} samples`, pad.left + plotWidth, pad.top - 1);

  const threshold = scene.darkness.thresholdDeg;
  if (threshold !== null && threshold >= axis.yMinDeg && threshold <= axis.yMaxDeg) {
    const y = yOf(threshold);
    target.beginPath();
    target.moveTo(pad.left, y);
    target.lineTo(pad.left + plotWidth, y);
    target.setLineDash([4, 4]);
    target.strokeStyle = 'rgba(111, 214, 196, 0.5)';
    target.lineWidth = 1;
    target.stroke();
    target.setLineDash([]);
    target.textAlign = 'right';
    target.fillStyle = 'rgba(111, 214, 196, 0.75)';
    target.fillText(`darkness ${threshold}°`, pad.left + plotWidth, y - 7);
  }

  if (samples.length > 0) {
    target.beginPath();
    samples.forEach((sample, index) => {
      const x = xOf(sample.jdUt);
      const y = yOf(sample.altDeg);
      if (index === 0) {
        target.moveTo(x, y);
      } else {
        target.lineTo(x, y);
      }
    });
    target.strokeStyle = 'rgba(244, 189, 114, 0.62)';
    target.lineWidth = 1.4;
    target.stroke();
  }

  scene.chart.series.forEach((series, index) => {
    const color = SERIES_COLORS[index % SERIES_COLORS.length];
    if (series.points.length === 0) {
      return;
    }
    const active = highlightedTargetId !== null && series.id === highlightedTargetId;
    target.beginPath();
    series.points.forEach((point, pointIndex) => {
      const x = xOf(point.jdUt);
      const y = yOf(point.altDeg);
      if (pointIndex === 0) {
        target.moveTo(x, y);
      } else {
        target.lineTo(x, y);
      }
    });
    target.strokeStyle = color;
    target.globalAlpha = highlightedTargetId === null || active ? 0.92 : 0.28;
    target.lineWidth = active ? 2.2 : 1.3;
    target.stroke();
    target.globalAlpha = 1;
  });

  if (scene.chart.series.length === 0) {
    target.textAlign = 'center';
    target.textBaseline = 'middle';
    target.fillStyle = 'rgba(168, 183, 202, 0.75)';
    target.font = '500 12px ui-monospace, Menlo, Consolas, monospace';
    target.fillText('No target clears 20° on this night', pad.left + plotWidth / 2, pad.top + plotHeight / 2);
  }
}

function paint(view, scene, size) {
  const ratio = size.ratio;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  if (view === 'planner') {
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawChart(context, scene, size);
    return;
  }
  const box = sceneBox(view, scene);
  const fit = fitBox(box, size);
  context.setTransform(
    ratio * fit.scale,
    0,
    0,
    ratio * fit.scale,
    ratio * fit.offsetX,
    ratio * fit.offsetY,
  );
  if (view === 'dome') {
    drawDome(context, scene, box, fit.scale);
  } else {
    drawOrrery(context, scene, box, fit.scale);
  }
}

// -------------------------------------------------------------------- panels

function readout(label, value, accent) {
  const wrapper = document.createElement('div');
  wrapper.className = 'readout';
  const term = document.createElement('dt');
  term.className = 'readout__label';
  term.textContent = label;
  const detail = document.createElement('dd');
  detail.className = accent ? 'readout__value readout__value--accent' : 'readout__value';
  detail.textContent = value;
  wrapper.append(term, detail);
  return wrapper;
}

function replaceChildren(element, children) {
  element.replaceChildren(...children);
}

function updateDomePanels(scene) {
  replaceChildren(domeReadouts, [
    readout('Stars', `${scene.counts.visibleStars.toLocaleString('en-US')} of ${scene.stars.length.toLocaleString('en-US')}`),
    readout('Planets up', `${scene.counts.visiblePlanets} of ${scene.planets.length}`),
    readout('Moon', `${scene.moon.phaseName} · ${Math.round(scene.moon.illuminatedFraction * 100)}% lit`),
    readout('Sun', sunAltitudeText(scene.sunAltDeg), true),
    readout('Limit', `mag ${decimalText(scene.limitingMagnitude, 1)}`),
  ]);
}

function updateOrreryPanels(scene) {
  const selected = scene.selectedId === null
    ? 'No planet'
    : `${PLANET_LABELS[scene.selectedId] || scene.selectedId}`;
  const hint = byId('orrery-hint');
  if (hint !== null) {
    hint.textContent = scene.selectedId === null
      ? 'Click a planet to focus its sightline'
      : `${PLANET_LABELS[scene.selectedId]} focused — click empty space to clear`;
  }
  const widest = scene.sightlines.reduce(
    (best, line) => (best === null || line.distanceAu > best.distanceAu ? line : best),
    null,
  );
  const mostElongated = scene.sightlines.reduce(
    (best, line) => (best === null || line.elongationDeg > best.elongationDeg ? line : best),
    null,
  );
  replaceChildren(orreryReadouts, [
    readout('Selected', selected, true),
    readout(
      'Farthest sightline',
      widest === null
        ? '—'
        : `${PLANET_LABELS[widest.to]} ${numberText(widest.distanceAu, 2)} au`,
    ),
    readout(
      'Widest elongation',
      mostElongated === null
        ? '—'
        : `${PLANET_LABELS[mostElongated.to]} ${numberText(mostElongated.elongationDeg, 1)}°`,
    ),
  ]);
}

function typeLabel(type) {
  return TYPE_LABELS[type] || 'Deep sky';
}

function localClockLabel(tzId, iso) {
  const local = localFromUtc(tzId, iso);
  return clockText(local.minutesOfDay);
}

function updateIssPanel(scene) {
  const tzId = scene.observer.tzId;
  const iss = scene.iss;
  const rows = [];
  for (const pass of iss.passes.slice(0, MAX_PASS_ROWS)) {
    const row = document.createElement('tr');
    const cells = [
      localClockLabel(tzId, pass.riseUtc),
      localClockLabel(tzId, pass.peakUtc),
      localClockLabel(tzId, pass.setUtc),
      `${Math.round(pass.maxAltDeg)}°`,
    ];
    for (const text of cells) {
      const cell = document.createElement('td');
      cell.textContent = text;
      row.appendChild(cell);
    }
    const skyCell = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = pass.visible ? 'pill pill--visible' : 'pill pill--radio';
    pill.textContent = pass.visible ? 'visible' : 'radio';
    skyCell.appendChild(pill);
    row.appendChild(skyCell);
    rows.push(row);
  }
  replaceChildren(issRows, rows);

  if (iss.status === 'expired') {
    issStatus.textContent = `Elements aged out · TLE_OUT_OF_WINDOW · epoch ${iss.epochUtc}`;
  } else if (iss.status === 'stale') {
    issStatus.textContent = `Elements stale · epoch ${iss.epochUtc}`;
  } else {
    issStatus.textContent =
      `Elements live · epoch ${iss.epochUtc} · ${numberText(Math.abs(iss.ageDays), 1)} d from epoch`;
  }
  if (iss.message) {
    issWarning.textContent = iss.message;
    issWarning.hidden = false;
  } else {
    issWarning.textContent = '';
    issWarning.hidden = true;
  }
}

function updateTargetPanel(scene) {
  const tzId = scene.observer.tzId;
  const rows = [];
  scene.targets.slice(0, MAX_TARGET_ROWS).forEach((target, index) => {
    const color = SERIES_COLORS[index % SERIES_COLORS.length];
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'target-row';
    button.dataset.target = String(target.id);
    button.setAttribute('aria-pressed', highlightedTargetId === target.id ? 'true' : 'false');

    const rank = document.createElement('span');
    rank.className = 'target-row__rank';
    rank.textContent = String(target.rank);

    const swatch = document.createElement('span');
    swatch.className = 'target-row__swatch';
    swatch.style.backgroundColor = color;

    const name = document.createElement('span');
    name.className = 'target-row__name';
    const title = document.createElement('span');
    title.className = 'target-row__title';
    title.textContent = target.name;
    const type = document.createElement('span');
    type.className = 'target-row__type';
    type.textContent = typeLabel(messierTypeOf(target.id));
    name.append(title, type);

    const mag = document.createElement('span');
    mag.className = 'target-row__mag';
    mag.textContent = `m${decimalText(target.magnitude, 1)}`;

    const time = document.createElement('span');
    time.className = 'target-row__time';
    time.textContent = localClockLabel(tzId, target.maxAltUtc);

    const alt = document.createElement('span');
    alt.className = 'target-row__alt';
    alt.textContent = `${Math.round(target.maxAltDeg)}°`;

    button.append(rank, swatch, name, mag, time, alt);
    item.appendChild(button);
    rows.push(item);
  });
  const ranked = scene.targets.length;
  if (ranked > rows.length) {
    const item = document.createElement('li');
    item.className = 'target-list__more';
    item.textContent = `+${ranked - rows.length} more ranked — all of them are in the calendar`;
    rows.push(item);
  }
  replaceChildren(targetRows, rows);

  targetsMeta.textContent =
    `${ranked} of ${scene.ranking.considered} ranked · min ${scene.ranking.minAltDeg}° · ` +
    `mag ≤ ${numberText(scene.ranking.limitingMagnitude, 1)}`;

  const legend = [];
  scene.chart.series.forEach((series, index) => {
    const target = scene.targets.find((entry) => entry.id === series.id);
    const item = document.createElement('span');
    item.className = 'legend__item';
    const swatch = document.createElement('span');
    swatch.className = 'legend__swatch';
    swatch.style.backgroundColor = SERIES_COLORS[index % SERIES_COLORS.length];
    const text = document.createElement('span');
    text.textContent = target === undefined ? String(series.id) : target.name;
    item.append(swatch, text);
    legend.push(item);
  });
  if (legend.length === 0) {
    const item = document.createElement('span');
    item.textContent = 'No charted targets';
    legend.push(item);
  }
  replaceChildren(chartLegend, legend);

  const nightHours = (scene.night.endJdUt - scene.night.startJdUt) * 24;
  chartMeta.textContent =
    `${numberText(nightHours, 0)} h of night · 144 samples · ` +
    (scene.darkness.thresholdDeg === null
      ? 'no darkness'
      : `darkness ${scene.darkness.thresholdDeg}°`);

  exportStatus.textContent = scene.export.canExport
    ? `${scene.export.eventCount} events · ${scene.iss.passes.length} passes · ${ranked} targets`
    : 'Nothing on this night is exportable yet.';
  exportButton.disabled = !scene.export.canExport;
}

/** The Messier catalogue record carries the type; the scene does not repeat it. */
function updatePanels(view, scene) {
  if (view === 'dome') {
    updateDomePanels(scene);
  } else if (view === 'orrery') {
    updateOrreryPanels(scene);
  } else {
    updatePlannerPanels(scene);
  }
}

function updatePlannerPanels(scene) {
  updateIssPanel(scene);
  updateTargetPanel(scene);
}

// --------------------------------------------------------------------- probe

function rectInfo(element) {
  const rect = element.getBoundingClientRect();
  return {
    present: true,
    left: round2(rect.left),
    right: round2(rect.right),
    top: round2(rect.top),
    bottom: round2(rect.bottom),
    width: round2(rect.width),
    height: round2(rect.height),
  };
}

function controlInfo(selector) {
  const element = document.querySelector(selector);
  if (element === null) {
    return { present: false };
  }
  return rectInfo(element);
}

const CONTROL_SELECTORS = Object.freeze([
  '#location-preset',
  '#lat-input',
  '#lon-input',
  '#height-input',
  '#tz-input',
  '#date-input',
  '#time-slider',
  '#bortle-slider',
  '#overlay-toggle',
  '#planet-select',
  '#export-ics',
  '#status-line',
  '[data-view="dome"]',
  '[data-view="orrery"]',
  '[data-view="planner"]',
]);

/** AC-LAY-03.2: the scanner is proved on a deliberately broken fixture. */
function scrollerProbeWorks() {
  const host = document.createElement('div');
  host.style.cssText =
    'position:fixed;left:0;top:0;width:200px;height:100px;overflow:auto;visibility:hidden;pointer-events:none;';
  const content = document.createElement('div');
  content.style.cssText = 'width:100%;height:400px;';
  host.appendChild(content);
  document.body.appendChild(host);
  const found = classifyScroller(host);
  host.remove();
  return found.vertical === true && found.horizontal === false;
}

function writeProbe() {
  const viewport = { w: window.innerWidth, h: window.innerHeight };
  const scrolling = document.scrollingElement || document.documentElement;
  const doc = {
    scrollWidth: scrolling.scrollWidth,
    scrollHeight: scrolling.scrollHeight,
    clientWidth: scrolling.clientWidth,
    clientHeight: scrolling.clientHeight,
  };
  const scrollers = collectNestedScrollers(document.body);
  const controls = {};
  for (const selector of CONTROL_SELECTORS) {
    controls[selector] = controlInfo(selector);
  }
  // AC-LAY-02.2 bounds the *active view root*, so the probe reports it too.
  const activePanel = document.querySelector('[data-panel]:not([hidden])');
  if (activePanel !== null && activePanel.id) {
    controls[`#${activePanel.id}`] = rectInfo(activePanel);
  }
  const canvases = Array.from(document.querySelectorAll('canvas')).map((element) => {
    const rect = element.getBoundingClientRect();
    return {
      id: element.id,
      cssWidth: round2(rect.width),
      cssHeight: round2(rect.height),
      attrWidth: element.width,
      attrHeight: element.height,
    };
  });
  const activeCanvas = canvases.find((entry) => entry.id === canvas.id) || null;
  const overlayElements = [...scrollers.vertical, ...scrollers.horizontal];
  const payload = {
    schema: 1,
    view: state.activeView,
    ready,
    viewport,
    doc,
    horizontalOverflow: doc.scrollWidth > viewport.w,
    nestedVerticalScrollers: scrollers.vertical.length,
    nestedHorizontalScrollers: scrollers.horizontal.length,
    overflowElements: overlayElements,
    scrollerProbeWorks: scrollerProbeWorks(),
    controls,
    canvases,
    canvasCount: canvases.length,
    activeCanvas: canvas.id,
    consoleErrors,
    state,
    resizeStable:
      activeCanvas !== null &&
      activeCanvas.cssWidth > 0 &&
      activeCanvas.cssHeight > 0 &&
      activeCanvas.attrWidth >= activeCanvas.cssWidth &&
      activeCanvas.attrHeight >= activeCanvas.cssHeight,
    propagationFrames,
    sceneBuildsPerUpdate: Math.max(0, ...Array.from(buildCounts.values())),
    longTasks: longTaskState.count,
    issPassRows: document.querySelectorAll('#iss-rows tr').length,
    lastDownloadMime: downloadState.mime,
  };
  probeElement.textContent = JSON.stringify(payload);
}

// ------------------------------------------------------------------ transport

function exportCalendar() {
  const scene = getScene('planner');
  if (!scene.export.canExport) {
    reportError(new RangeError('EXPORT_EMPTY: nothing to export'));
    return;
  }
  const text = buildIcs({ events: scene.export.events, dtstampUtc: scene.instantUtc });
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  downloadState.mime = blob.type;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `night-sky-${scene.night.startUtc.slice(0, 10)}.ics`;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus(`Exported ${scene.export.eventCount} events for the night of ${scene.night.startUtc.slice(0, 10)}.`, null);
  if (PROBE_MODE && loaded) {
    writeProbe();
  }
}

function selectPlanetAt(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const scene = getScene('orrery');
  const box = sceneBox('orrery', scene);
  const fit = fitBox(box, { cssWidth: rect.width, cssHeight: rect.height });
  const x = (clientX - rect.left - fit.offsetX) / fit.scale;
  const y = (clientY - rect.top - fit.offsetY) / fit.scale;
  let best = null;
  let bestDistance = 22;
  for (const body of scene.bodies) {
    if (body.id === 'earth') {
      continue;
    }
    const distance = Math.hypot(body.screen.x - x, body.screen.y - y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = body.id;
    }
  }
  applyState(setSelectedPlanet(state, best));
  setStatus(
    best === null
      ? 'Selection cleared.'
      : `${PLANET_LABELS[best]} selected — its Earth sightline is highlighted.`,
    null,
  );
}

// -------------------------------------------------------------------- wiring

function loadPresets() {
  const options = [new Option('Manual coordinates', '')];
  for (const preset of payload('locations').presets) {
    options.push(new Option(preset.name, preset.id));
  }
  presetSelect.replaceChildren(...options);
  const planetOptions = [new Option('None', '')];
  for (const id of ['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune']) {
    planetOptions.push(new Option(PLANET_LABELS[id], id));
  }
  planetSelect.replaceChildren(...planetOptions);
}

function applyQueryState() {
  const params = new URLSearchParams(window.location.search);
  const preset = params.get('preset');
  const lat = params.get('lat');
  const lon = params.get('lon');
  const tz = params.get('tz');
  const date = params.get('date');
  const time = params.get('time');
  const bortle = params.get('bortle');
  const view = params.get('view');
  let next = state;
  try {
    if (preset !== null) {
      next = setLocation(next, { presetId: preset });
    }
    if (lat !== null || lon !== null || tz !== null) {
      next = setLocation(next, {
        presetId: null,
        latDeg: lat === null ? next.location.latDeg : lat,
        lonEastDeg: lon === null ? next.location.lonEastDeg : lon,
        heightM: next.location.heightM,
        tzId: tz === null ? next.location.tzId : tz,
      });
    }
    if (date !== null || time !== null) {
      next = setLocalDateTime(next, {
        dateLocal: date === null ? next.scrubber.dateLocal : date,
        minutesOfDay: time === null ? next.scrubber.minutesOfDay : Number(time),
      });
    }
    if (bortle !== null) {
      next = setBortle(next, Number(bortle));
    }
    if (view !== null) {
      next = setView(next, view);
    }
    state = next;
  } catch (error) {
    reportError(error);
  }
}

function wire() {
  for (const tab of viewTabs) {
    tab.addEventListener('click', () => {
      run(() => {
        applyState(setView(state, tab.dataset.view));
        setStatus(STATUS_DEFAULT, null);
      });
    });
  }

  presetSelect.addEventListener('change', () => {
    if (presetSelect.value === '') {
      return;
    }
    run(
      () => {
        applyState(setLocation(state, { presetId: presetSelect.value }));
        setStatus(`Site set to ${presetSelect.options[presetSelect.selectedIndex].text}.`, null);
      },
      syncControls,
    );
  });

  const commitManual = () => {
    run(
      () => {
        applyState(
          setLocation(state, {
            presetId: null,
            latDeg: latInput.value,
            lonEastDeg: lonInput.value,
            heightM: heightInput.value.trim() === '' ? 0 : heightInput.value,
            tzId: tzInput.value,
          }),
        );
        setStatus(
          `Manual site at ${numberText(state.location.latDeg, 4)}°, ${numberText(state.location.lonEastDeg, 4)}° · ${state.location.tzId}.`,
          null,
        );
      },
      syncControls,
    );
  };
  latInput.addEventListener('change', commitManual);
  lonInput.addEventListener('change', commitManual);
  heightInput.addEventListener('change', commitManual);
  tzInput.addEventListener('change', commitManual);

  dateInput.addEventListener('change', () => {
    run(
      () => {
        applyState(
          setLocalDateTime(state, {
            dateLocal: dateInput.value,
            minutesOfDay: state.scrubber.minutesOfDay,
          }),
        );
        setStatus(STATUS_DEFAULT, null);
      },
      syncControls,
    );
  });

  timeSlider.addEventListener('input', () => {
    const minutes = Number(timeSlider.value);
    timeReadout.textContent = clockText(minutes);
    pendingScrub = minutes;
    scheduleRender();
  });

  bortleSlider.addEventListener('input', () => {
    const bortle = Number(bortleSlider.value);
    bortleReadout.textContent = `Bortle ${bortle} · LM ${numberText(limitingMagnitudeFor(bortle), 1)}`;
    pendingBortle = bortle;
    scheduleRender();
  });

  overlayToggle.addEventListener('change', () => {
    run(() => {
      applyState(setConstellationOverlay(state, overlayToggle.checked));
      setStatus(
        overlayToggle.checked ? 'Constellation figures on.' : 'Constellation figures off.',
        null,
      );
    }, syncControls);
  });

  planetSelect.addEventListener('change', () => {
    run(() => {
      applyState(setSelectedPlanet(state, planetSelect.value === '' ? null : planetSelect.value));
      setStatus(STATUS_DEFAULT, null);
    }, syncControls);
  });

  canvas.addEventListener('click', (event) => {
    const view = state.activeView;
    if (view === 'orrery') {
      run(() => selectPlanetAt(event.clientX, event.clientY), syncControls);
    }
  });

  targetRows.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-target]') : null;
    if (button === null) {
      return;
    }
    const id = Number(button.dataset.target);
    highlightedTargetId = highlightedTargetId === id ? null : id;
    for (const row of targetRows.querySelectorAll('[data-target]')) {
      row.setAttribute('aria-pressed', Number(row.dataset.target) === highlightedTargetId ? 'true' : 'false');
    }
    scheduleRender();
  });

  exportButton.addEventListener('click', () => {
    run(exportCalendar, null);
  });

  window.addEventListener('resize', () => {
    scheduleRender();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      scheduleRender();
    }
  });
}

// ---------------------------------------------------------------- public API

const api = {
  getState: () => state,
  setTimeUtc: (iso) => applyState(setTimeUtc(state, iso)),
  setLocalDateTime: (local) => applyState(setLocalDateTime(state, local)),
  setLocation: (location) => applyState(setLocation(state, location)),
  setBortle: (bortle) => applyState(setBortle(state, bortle)),
  setView: (view) => applyState(setView(state, view)),
  setConstellationOverlay: (enabled) => applyState(setConstellationOverlay(state, enabled)),
  setSelectedPlanet: (idOrNull) => applyState(setSelectedPlanet(state, idOrNull)),
  getScene: (view) => getScene(view),
  tzOffsetMinutes: (tzId, jdUt) => tzOffsetMinutes(tzId, jdUt),
  utcFromLocal: (local, tzId) => utcFromLocal(local, tzId),
  localFromUtc: (tzId, iso) => localFromUtc(tzId, iso),
};

function start() {
  loadPresets();
  applyQueryState();
  storeState(state);
  wire();
  syncControls();
  setStatus(STATUS_DEFAULT, null);
  window.__nso = api;
  window.addEventListener('load', () => {
    loaded = true;
    scheduleRender();
  });
  scheduleRender();
}

start();
