// ICS calendar export (R-ICS-01 … R-ICS-09).
//
// Every line is CRLF-terminated, folded at 75 octets without splitting a UTF-8
// sequence, and every instant is emitted in the `Z`-suffixed UTC form. The
// exporter consumes the planner's event model and never re-derives text from a
// pass or a target (R-ICS-09).

import { julianDateFromUtc, utcIsoFromJulianDate } from '../astro/time.js';
import { requireFinite, requireObject, requireValue } from '../astro/util.js';

const CRLF = '\r\n';
const MAX_OCTETS = 75;
const PRODID = '-//Night Sky Observatory//NONSGML v1.0//EN';
const UID_DOMAIN = 'night-sky-observatory.local';
const encoder = new TextEncoder();

/** Escape a TEXT value: backslash, semicolon, comma and newline (R-ICS-04). */
export function escapeText(value) {
  requireValue(value, 'value');
  if (typeof value !== 'string') {
    throw new RangeError('INVALID_TIME: an ICS TEXT value must be text');
  }
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n/g, '\\n')
    .replace(/\r/g, '\\n')
    .replace(/\n/g, '\\n');
}

/** Fold logical lines into physical lines of at most 75 octets (R-ICS-03). */
export function foldContentLine(logicalLines) {
  requireValue(logicalLines, 'logicalLines');
  const lines = Array.isArray(logicalLines) ? logicalLines : [logicalLines];
  let output = '';
  for (const logical of lines) {
    const text = typeof logical === 'string' ? logical : String(logical);
    let lineIndex = 0;
    let segment = '';
    let segmentOctets = 0;
    const flush = () => {
      output += (lineIndex === 0 ? '' : ' ') + segment + CRLF;
      lineIndex += 1;
      segment = '';
      segmentOctets = 0;
    };
    for (const character of text) {
      const octets = encoder.encode(character).length;
      const limit = lineIndex === 0 ? MAX_OCTETS : MAX_OCTETS - 1;
      if (segmentOctets + octets > limit) {
        flush();
      }
      segment += character;
      segmentOctets += octets;
    }
    flush();
  }
  return output;
}

/** `YYYYMMDDTHHMMSSZ` from an RFC 3339 UTC timestamp or a Julian date (R-ICS-02). */
export function icsUtcStamp(isoOrJd) {
  requireValue(isoOrJd, 'isoOrJd');
  const jd = typeof isoOrJd === 'number' ? requireFinite(isoOrJd, 'jdUt') : julianDateFromUtc(isoOrJd);
  const iso = utcIsoFromJulianDate(jd);
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

/**
 * Build the calendar for a set of planner events (R-ICS-01 … R-ICS-09).
 *
 * Events are emitted sorted by `DTSTART` and then by `UID`; a duplicate
 * `(kind, key, startUtc)` triple throws `DUPLICATE_UID` and an empty export
 * throws `EXPORT_EMPTY` instead of writing an empty calendar.
 */
export function buildIcs(input) {
  const params = requireObject(input, 'buildIcs input');
  requireValue(params.events, 'events');
  if (!Array.isArray(params.events)) {
    throw new TypeError('events must be an array');
  }
  if (params.events.length === 0) {
    throw new RangeError('EXPORT_EMPTY: there is nothing to export');
  }

  const rows = params.events.map((event, index) => {
    const record = requireObject(event, `events[${index}]`);
    const kind = requireValue(record.kind, `events[${index}].kind`);
    const key = requireValue(record.key, `events[${index}].key`);
    if (kind !== 'iss' && kind !== 'target') {
      throw new RangeError(`OUT_OF_RANGE: unknown event kind ${kind}`);
    }
    const stamp = icsUtcStamp(record.startUtc);
    return {
      uid: `${kind}-${key}-${stamp}@${UID_DOMAIN}`,
      dtstart: stamp,
      dtend: icsUtcStamp(record.endUtc),
      summary: record.summary === undefined || record.summary === null ? '' : String(record.summary),
      description:
        record.description === undefined || record.description === null ? '' : String(record.description),
    };
  });

  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.uid)) {
      throw new RangeError(`DUPLICATE_UID: ${row.uid} appears twice`);
    }
    seen.add(row.uid);
  }

  rows.sort((a, b) => {
    if (a.dtstart !== b.dtstart) {
      return a.dtstart < b.dtstart ? -1 : 1;
    }
    if (a.uid !== b.uid) {
      return a.uid < b.uid ? -1 : 1;
    }
    return 0;
  });

  const fallbackStamp = params.events[0].startUtc;
  const dtstamp = icsUtcStamp(params.dtstampUtc === undefined || params.dtstampUtc === null ? fallbackStamp : params.dtstampUtc);

  const logical = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODID}`,
    'CALSCALE:GREGORIAN',
  ];
  for (const row of rows) {
    logical.push(
      'BEGIN:VEVENT',
      `UID:${row.uid}`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART:${row.dtstart}`,
      `DTEND:${row.dtend}`,
      `SUMMARY:${escapeText(row.summary)}`,
      `DESCRIPTION:${escapeText(row.description)}`,
      'END:VEVENT',
    );
  }
  logical.push('END:VCALENDAR');
  return foldContentLine(logical);
}
