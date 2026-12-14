// Boot: install the bundled payloads, then start the application shell.
//
// The order matters and explains this file's existence. Chromium checks a JSON
// module request against `connect-src`, and R-ARCH-03.1 pins `connect-src
// 'none'`, so the catalogues are installed by `loadPayloads()` (a same-origin
// document read, see `src/data/loader.js`) before `src/main.js` — which reads
// them on every call — is imported.

import { loadPayloads } from './data/loader.js';

function reportStartupFailure(error) {
  const status = document.getElementById('status-line');
  if (status !== null) {
    status.textContent = `Could not load the bundled catalogues: ${error.message}`;
    status.dataset.errorCode = 'PAYLOAD_MISSING';
    status.dataset.tone = 'error';
  }
}

loadPayloads().then(
  () => import('./main.js'),
  (error) => reportStartupFailure(error),
);
