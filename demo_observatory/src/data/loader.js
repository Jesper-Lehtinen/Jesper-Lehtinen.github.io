// Browser payload transport (R-ARCH-01, R-ARCH-03.1).
//
// The pinned CSP forbids every fetch API (`connect-src 'none'`, R-ARCH-03.2)
// and Chromium files JSON module requests under that same directive, so the
// bundled catalogues are read once, before the application modules evaluate,
// from same-origin documents: a hidden `<iframe>` per payload, its text read
// through the same-origin `contentDocument` and parsed with `JSON.parse`.
//
// Nothing leaves the origin, no fetch API is used, and the payload files stay
// exactly the pinned UTF-8 JSON of `src/data/` — they are never duplicated.

import { installPayloads } from './payloads.js';

/** The seven bundled payloads, in load order (small ones first). */
export const PAYLOAD_FILES = Object.freeze([
  'locations',
  'tle',
  'planets',
  'messier',
  'moon',
  'constellations',
  'stars',
]);

function readSameOriginText(url) {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.addEventListener('load', () => {
      let text;
      try {
        const children = frame.contentDocument === null ? [] : frame.contentDocument.body.children;
        let pre = null;
        for (const child of children) {
          if (child.tagName === 'PRE') {
            pre = child;
            break;
          }
        }
        text = pre === null ? frame.contentDocument.body.textContent : pre.textContent;
      } catch (error) {
        frame.remove();
        reject(new Error(`PAYLOAD_READ_FAILED: ${url} (${error.message})`));
        return;
      }
      frame.remove();
      resolve(text);
    });
    frame.addEventListener('error', () => {
      frame.remove();
      reject(new Error(`PAYLOAD_READ_FAILED: ${url}`));
    });
    frame.src = url;
    document.body.appendChild(frame);
  });
}

/**
 * Read every payload from `src/data/` and install it, in order.
 *
 * Resolves with the installed payload names once the registry is complete, so
 * the caller can import the application modules afterwards.
 */
export async function loadPayloads() {
  const entries = {};
  for (const name of PAYLOAD_FILES) {
    const url = new URL(`./${name}.json`, import.meta.url).href;
    const text = await readSameOriginText(url);
    entries[name] = JSON.parse(text);
  }
  return installPayloads(entries);
}
