// The payload registry: where the bundled JSON catalogues enter the program.
//
// R-ARCH-01 pins the payloads as UTF-8 JSON under `src/data/` and R-ARCH-03.1
// pins a Content-Security-Policy of `connect-src 'none'`. Chromium classifies a
// JSON module request (`import … with { type: 'json' }`) under `connect-src`
// rather than `script-src`, so such an import is refused even though it is
// same-origin — verified against the image's Chromium 131, where the network
// console reports `Refused to connect … violates … "connect-src 'none'"` and the
// module graph never instantiates. Every fetch API is forbidden by R-ARCH-03.2
// and every payload file is pinned by R-DATA-08, so the payloads are installed
// here instead: under Node from the JSON files the driver imports, in the
// browser from same-origin documents read by `src/data/loader.js`.
//
// Consumers read `payload(name)` inside their functions rather than at module
// evaluation, so importing a module never requires the payloads and only a
// call does.

const store = new Map();

/** Install (or replace) payloads by name. Returns the installed names. */
export function installPayloads(entries) {
  for (const [name, value] of Object.entries(entries)) {
    store.set(name, value);
  }
  return payloadNames();
}

/** The installed payload called `name`, or a hard error naming what is absent. */
export function payload(name) {
  const value = store.get(name);
  if (value === undefined) {
    throw new Error(`PAYLOAD_MISSING: ${name} has not been installed`);
  }
  return value;
}

/** The installed payload names, sorted, for diagnostics and tests. */
export function payloadNames() {
  return [...store.keys()].sort();
}
