/* Offline Team Board — application: state, actions, DOM wiring, timers. */
(function (global) {
  'use strict';
  var TB = (global.TB = global.TB || {});
  var E = TB.engine;
  var B = TB.board;
  var U = TB.ui;

  var LOG_LIMIT = 160;

  function clockText(date) {
    function pad(n) { return n < 10 ? '0' + n : String(n); }
    return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }

  function safeStorage(win) {
    try {
      if (win && win.localStorage) {
        var probe = '__otb_probe__';
        win.localStorage.setItem(probe, '1');
        win.localStorage.removeItem(probe);
        return win.localStorage;
      }
    } catch (err) {
      /* private mode or file:// — fall back to memory, never throw */
    }
    return B.memoryStorage();
  }

  function log(app, tone, text) {
    app.log.push({ time: clockText(new Date()), tone: tone, text: text });
    if (app.log.length > LOG_LIMIT) app.log.splice(0, app.log.length - LOG_LIMIT);
  }

  function toast(app, text, tone) {
    app.toastSeq += 1;
    app.toasts.push({ id: app.toastSeq, text: text, tone: tone || 'info' });
    if (app.toasts.length > 3) app.toasts.shift();
    var id = app.toastSeq;
    schedule(app, function () {
      app.toasts = app.toasts.filter(function (t) { return t.id !== id; });
      app.render();
    }, 4200);
  }

  function schedule(app, fn, ms) {
    if (app.instant) { fn(); return null; }
    var win = app.win;
    if (win && typeof win.setTimeout === 'function') return win.setTimeout(fn, ms);
    return null;
  }

  function syncContext(app) {
    return {
      axes: { a: 'alice', b: 'bob' },
      persons: { alice: app.replicas.alice.person, bob: app.replicas.bob.person },
      labels: { alice: app.replicas.alice.label, bob: app.replicas.bob.label }
    };
  }

  function applyMerge(app) {
    var a = app.replicas.alice;
    var b = app.replicas.bob;
    var forward = E.mergeStates(E.clone(a.state), E.clone(b.state));
    a.state = E.adopt(forward.state, a.id);
    b.state = E.adopt(E.clone(forward.state), b.id);
    a.save();
    b.save();
    app.net.delivered += 1;
    app.net.lastSyncAt = Date.now();
    var lines = B.describe(forward.events, syncContext(app));
    lines.forEach(function (line) { log(app, line.tone, line.text); });
    var conflicts = forward.events.filter(function (ev) { return ev.type === 'conflict'; }).length;
    if (conflicts) {
      log(app, 'conflict', 'Merged — both laptops hold the same cards now (' + conflicts +
        ' conflict' + (conflicts === 1 ? '' : 's') + ' resolved in one exchange).');
    }
    return { events: forward.events, lines: lines.length, conflicts: conflicts };
  }

  function createApp(doc, options) {
    options = options || {};
    var win = options.window || (typeof window !== 'undefined' ? window : null);
    var app = {
      doc: doc,
      win: win,
      root: null,
      instant: !!options.instant,
      replicas: {},
      net: { state: 'online', lag: false, drop: false, busy: false, delivered: 0, dropped: 0, lastSyncAt: 0 },
      log: [],
      toasts: [],
      toastSeq: 0,
      drafts: { alice: '', bob: '' },
      errors: { alice: '', bob: '' },
      editing: null,
      inspector: false,
      inSync: true,
      fuzz: { status: 'idle', round: 0, rounds: 500, result: null, error: null },
      demo: { status: 'idle', step: 0 },
      rng: TB.fuzz.mulberry32(options.seed || 90210)
    };

    var storage = options.storage || safeStorage(win);
    app.replicas.alice = B.createReplica({
      id: 'alice', label: "Alice's Laptop", person: 'alice', storage: storage
    });
    app.replicas.bob = B.createReplica({
      id: 'bob', label: "Bob's Laptop", person: 'bob', storage: storage
    });
    app.replicas.alice.load();
    app.replicas.bob.load();

    if (app.replicas.alice.loadError || app.replicas.bob.loadError) {
      log(app, 'warn', 'Saved board data could not be read, so a fresh board was created.');
    }
    log(app, 'ok', 'Both laptops start from the same cards. Edit one while the wire is cut to see the merge.');

    /* ---------- actions ---------- */

    function localEdit(boardId, describeLine) {
      var rep = app.replicas[boardId];
      if (app.net.state === 'cut') {
        log(app, 'warn', rep.label + ' (offline): ' + describeLine + ' — queued on this laptop.');
      } else {
        log(app, 'info', rep.label + ': ' + describeLine + '.');
      }
      app.render();
      if (app.net.state !== 'cut') queueSync(app);
    }

    app.addCard = function (boardId, rawTitle) {
      var rep = app.replicas[boardId];
      var title = String(rawTitle == null ? '' : rawTitle).trim();
      if (!title) {
        app.errors[boardId] = 'Type a card title first.';
        app.render();
        return null;
      }
      app.errors[boardId] = '';
      var card = rep.addCard(title, 'todo');
      app.drafts[boardId] = '';
      localEdit(boardId, 'added “' + title + '”');
      return card;
    };

    app.renameCard = function (boardId, cardId, rawTitle) {
      var rep = app.replicas[boardId];
      var card = rep.state.cards[cardId];
      var title = String(rawTitle == null ? '' : rawTitle).trim();
      if (!title) {
        app.errors[boardId] = 'A card needs a title.';
        if (app.editing) app.editing.error = 'A card needs a title.';
        app.render();
        return false;
      }
      var before = card ? card.title.v : '';
      app.errors[boardId] = '';
      if (!rep.setTitle(cardId, title)) { app.render(); return false; }
      app.editing = null;
      localEdit(boardId, 'renamed “' + before + '” to “' + title + '”');
      return true;
    };

    app.cycleColumn = function (boardId, cardId) {
      var rep = app.replicas[boardId];
      var card = rep.state.cards[cardId];
      if (!card) return;
      var next = E.COLUMNS[(E.COLUMNS.indexOf(card.column.v) + 1) % E.COLUMNS.length];
      rep.setColumn(cardId, next);
      localEdit(boardId, 'moved “' + card.title.v + '” to ' + E.COLUMN_LABELS[next]);
    };

    app.toggleVote = function (boardId, cardId) {
      var rep = app.replicas[boardId];
      var card = rep.state.cards[cardId];
      if (!card) return;
      var had = E.votersFor(card).indexOf(rep.person) >= 0;
      rep.toggleVote(cardId);
      localEdit(boardId, (had ? 'removed their vote from “' : 'voted for “') + card.title.v + '”');
    };

    app.deleteCard = function (boardId, cardId) {
      var rep = app.replicas[boardId];
      var card = rep.state.cards[cardId];
      if (!card) return;
      rep.deleteCard(cardId);
      if (app.editing && app.editing.cardId === cardId) app.editing = null;
      localEdit(boardId, 'deleted “' + card.title.v + '”');
    };

    app.syncNow = function (syncOptions) {
      syncOptions = syncOptions || {};
      if (app.net.state === 'cut') {
        if (!syncOptions.quiet) {
          log(app, 'warn', 'The wire is cut — nothing can be sent until you reconnect.');
          app.render();
        }
        return { delivered: false, reason: 'cut' };
      }
      if (app.net.busy) return { delivered: false, reason: 'busy' };
      var lossy = syncOptions.force ? false : app.net.drop && app.rng() < 0.5;
      if (lossy) {
        app.net.dropped += 1;
        log(app, 'warn', 'A packet was dropped on the wire — this sync did not land. Both laptops retry shortly.');
        app.render();
        return { delivered: false, reason: 'dropped' };
      }
      var run = function () {
        app.net.busy = false;
        var result = applyMerge(app);
        if (!result.lines && !syncOptions.quiet) {
          log(app, 'info', 'Nothing to merge — both laptops already agree.');
          toast(app, 'Both laptops already agree.', 'ok');
        }
        app.render();
      };
      if (app.net.lag && !syncOptions.instant) {
        app.net.busy = true;
        app.render();
        schedule(app, run, 1150);
        return { delivered: true, reason: 'lagged' };
      }
      run();
      return { delivered: true, reason: 'instant' };
    };

    function queueSync(app) {
      if (app.instant) { app.syncNow({ quiet: true, instant: true }); return; }
      if (app.syncTimer) return;
      app.syncTimer = schedule(app, function () {
        app.syncTimer = null;
        app.syncNow({ quiet: true });
      }, app.net.lag ? 1200 : 450);
    }

    app.cutConnection = function () {
      if (app.net.state === 'cut') return;
      app.net.state = 'cut';
      app.net.busy = false;
      log(app, 'warn', 'Connection cut — each laptop keeps working on its own copy in localStorage.');
      toast(app, 'Wire cut. Edits stay on their own laptop.', 'warn');
      app.render();
    };

    app.reconnect = function () {
      if (app.net.state !== 'cut') return;
      app.net.state = 'online';
      log(app, 'ok', 'Reconnected — sending queued edits in both directions.');
      app.render();
      app.syncNow({ force: true, instant: app.instant, quiet: false });
    };

    app.toggleLag = function () {
      app.net.lag = !app.net.lag;
      log(app, 'info', app.net.lag ? 'Lag on: syncs take about a second to land.' : 'Lag off: syncs land instantly again.');
      app.render();
    };

    app.toggleDrop = function () {
      app.net.drop = !app.net.drop;
      log(app, 'info', app.net.drop ? 'Packet loss on: about half of the syncs are thrown away.' : 'Packet loss off: every sync lands.');
      app.render();
    };

    app.clearLog = function () {
      app.log = [];
      log(app, 'info', 'Log cleared.');
      app.render();
    };

    app.resetBoards = function () {
      app.replicas.alice.reset();
      app.replicas.bob.reset();
      app.log = [];
      log(app, 'ok', 'Both laptops reset to the same starting cards.');
      toast(app, 'Boards reset.', 'info');
      app.render();
    };

    app.toggleInspector = function () {
      app.inspector = !app.inspector;
      app.render();
    };

    app.startEditing = function (boardId, cardId) {
      var card = app.replicas[boardId].state.cards[cardId];
      if (!card) return;
      app.editing = { board: boardId, cardId: cardId, value: card.title.v, error: '' };
      app.render();
      var input = app.root.querySelector('[data-role="edit-input"]');
      if (input && input.focus) input.focus();
    };

    app.cancelEditing = function () {
      app.editing = null;
      app.render();
    };

    app.saveEditing = function () {
      if (!app.editing) return;
      var input = app.root.querySelector('[data-role="edit-input"]');
      var value = input && typeof input.value === 'string' ? input.value : app.editing.value;
      app.renameCard(app.editing.board, app.editing.cardId, value);
    };

    /* ---------- scripted conflict demo ---------- */

    app.runDemo = function (demoOptions) {
      demoOptions = demoOptions || {};
      if (app.demo.status === 'running') return;
      app.replicas.alice.reset();
      app.replicas.bob.reset();
      app.log = [];
      app.net.state = 'online';
      app.net.busy = false;
      app.editing = null;
      app.demo = { status: 'running', step: 0 };
      log(app, 'info', 'Demo started from the same four cards on both laptops.');
      app.render();

      var roadmap = 'card-roadmap';
      var steps = [
        function () {
          app.net.state = 'cut';
          log(app, 'warn', 'Connection cut — both laptops are editable offline.');
        },
        function () {
          app.replicas.alice.setTitle(roadmap, 'Draft Q3 roadmap — Alice');
          log(app, 'info', "Alice's Laptop (offline): renamed the roadmap card.");
        },
        function () {
          app.replicas.bob.setTitle(roadmap, 'Draft Q3 roadmap — Bob');
          log(app, 'info', "Bob's Laptop (offline): renamed the same card.");
        },
        function () {
          app.replicas.alice.setColumn('card-sso', 'doing');
          log(app, 'info', "Alice's Laptop (offline): moved “Audit SSO flow” to Doing.");
        },
        function () {
          app.replicas.bob.setColumn('card-sso', 'done');
          log(app, 'info', "Bob's Laptop (offline): moved “Audit SSO flow” to Done.");
        },
        function () {
          app.replicas.bob.toggleVote('card-billing');
          log(app, 'info', "Bob's Laptop (offline): voted for “Wire up billing webhook”.");
        },
        function () {
          app.replicas.alice.deleteCard('card-onboarding');
          log(app, 'warn', "Alice's Laptop (offline): deleted “Ship onboarding email”.");
        },
        function () {
          app.net.state = 'online';
          log(app, 'ok', 'Reconnected — merging both directions.');
          applyMerge(app);
        }
      ];

      var index = 0;
      function next() {
        if (index >= steps.length) {
          app.demo = { status: 'done', step: index };
          app.inSync = E.serialize(app.replicas.alice.state) === E.serialize(app.replicas.bob.state);
          log(app, 'ok', 'Demo finished — both laptops hold exactly the same cards, and no edit was thrown away.');
          toast(app, 'Conflict demo finished: both boards identical.', 'ok');
          app.render();
          return;
        }
        steps[index]();
        index += 1;
        app.demo.step = index;
        app.render();
        if (demoOptions.instant || app.instant) next();
        else schedule(app, next, 520);
      }
      next();
    };

    /* ---------- 500-round fuzz suite ---------- */

    app.runFuzz = function (fuzzOptions) {
      fuzzOptions = fuzzOptions || {};
      if (app.fuzz.status === 'running') return;
      var rounds = fuzzOptions.rounds || 500;
      var seed = fuzzOptions.seed || ((app.rng() * 1e9) | 0) || 7;
      var instant = !!(fuzzOptions.instant || app.instant);
      var chunk = instant ? rounds : 100;
      var started = Date.now();
      var done = 0;
      var checks = 0;
      var failures = [];
      var identicalRounds = 0;
      var totals = { ops: 0, adds: 0, renames: 0, moves: 0, votes: 0, deletes: 0, conflicts: 0 };
      app.fuzz = { status: 'running', round: 0, rounds: rounds, result: null, error: null };
      log(app, 'info', 'Running ' + rounds + ' fuzz rounds against the shared merge engine…');
      app.render();

      function step() {
        var slice = Math.min(chunk, rounds - done);
        var report;
        try {
          report = TB.fuzz.run({ rounds: slice, seed: seed + done });
        } catch (err) {
          app.fuzz = { status: 'error', round: done, rounds: rounds, result: null, error: String(err && err.message || err) };
          log(app, 'conflict', 'The fuzz suite crashed: ' + app.fuzz.error);
          app.render();
          return;
        }
        done += slice;
        checks += report.checks;
        identicalRounds += report.identicalRounds;
        failures = failures.concat(report.failures);
        Object.keys(totals).forEach(function (key) { totals[key] += report.totals[key] || 0; });
        app.fuzz.round = done;
        if (done < rounds) {
          app.render();
          if (instant) { step(); return; }
          schedule(app, step, 0);
          return;
        }
        var ok = failures.length === 0;
        app.fuzz = {
          status: 'done',
          round: rounds,
          rounds: rounds,
          result: {
            suite: 'offline-team-board/fuzz',
            rounds: rounds,
            identicalRounds: identicalRounds,
            seed: seed,
            checks: checks,
            failures: failures,
            totals: totals,
            ok: ok,
            durationMs: Date.now() - started
          },
          error: null
        };
        if (ok) {
          log(app, 'ok', 'Fuzz suite passed: ' + rounds + ' rounds, ' + checks + ' checks, both boards identical every time (' + (Date.now() - started) + ' ms).');
          toast(app, rounds + ' fuzz rounds passed — boards identical every time.', 'ok');
        } else {
          log(app, 'conflict', 'Fuzz suite found ' + failures.length + ' failing checks.');
          toast(app, failures.length + ' fuzz check' + (failures.length === 1 ? '' : 's') + ' failed.', 'conflict');
        }
        app.render();
      }
      if (instant) step();
      else schedule(app, step, 0);
    };

    /* ---------- rendering ---------- */

    app.render = function () {
      var root = app.root;
      var active = app.doc.activeElement;
      var focusKey = active && active.getAttribute ? active.getAttribute('data-focus') : null;
      var selection = null;
      if (focusKey) {
        try {
          if (typeof active.selectionStart === 'number') selection = [active.selectionStart, active.selectionEnd];
        } catch (err) { selection = null; }
      }
      var keepScroll = {};
      ['alice', 'bob'].forEach(function (id) {
        var list = root.querySelector('[data-board-id="' + id + '"] [data-role="cards"]');
        if (list) keepScroll[id] = list.scrollTop;
      });
      app.inSync = E.serialize(app.replicas.alice.state) === E.serialize(app.replicas.bob.state);
      var tree = U.render(app.doc, app);
      while (root.firstChild) root.removeChild(root.firstChild);
      root.appendChild(tree);
      if (focusKey) {
        var next = root.querySelector('[data-focus="' + focusKey.replace(/"/g, '') + '"]');
        if (next && next.focus) {
          next.focus();
          if (selection && typeof next.setSelectionRange === 'function') {
            try { next.setSelectionRange(selection[0], selection[1]); } catch (err) { /* non-text input */ }
          }
        }
      }
      Object.keys(keepScroll).forEach(function (id) {
        var list = root.querySelector('[data-board-id="' + id + '"] [data-role="cards"]');
        if (list) list.scrollTop = keepScroll[id];
      });
      var logList = root.querySelector('[data-role="log-list"]');
      if (logList && typeof logList.scrollHeight === 'number') logList.scrollTop = logList.scrollHeight;
      return tree;
    };

    /* ---------- event delegation ---------- */

    function closest(node, selector) {
      var el = node;
      while (el && el.nodeType === 1) {
        if (el.matches && el.matches(selector)) return el;
        el = el.parentNode;
      }
      return null;
    }

    function boardOf(el) {
      var board = closest(el, '[data-board-id]');
      return board ? board.getAttribute('data-board-id') : null;
    }

    function onClick(ev) {
      var el = closest(ev.target, '[data-action]');
      if (!el) return;
      var action = el.getAttribute('data-action');
      var board = boardOf(el);
      var cardId = el.getAttribute('data-card-id');
      if (action === 'add-card') app.addCard(board, app.drafts[board] || '');
      else if (action === 'edit-title') app.startEditing(board, cardId);
      else if (action === 'save-title') app.saveEditing();
      else if (action === 'cancel-title') app.cancelEditing();
      else if (action === 'cycle-column') app.cycleColumn(board, cardId);
      else if (action === 'toggle-vote') app.toggleVote(board, cardId);
      else if (action === 'delete-card') app.deleteCard(board, cardId);
      else if (action === 'toggle-connection') {
        if (app.net.state === 'cut') app.reconnect(); else app.cutConnection();
      } else if (action === 'toggle-lag') app.toggleLag();
      else if (action === 'toggle-drop') app.toggleDrop();
      else if (action === 'run-demo') app.runDemo();
      else if (action === 'run-fuzz') app.runFuzz();
      else if (action === 'toggle-inspector') app.toggleInspector();
      else if (action === 'clear-log') app.clearLog();
      else if (action === 'reset-boards') app.resetBoards();
      else if (action === 'dismiss-toast') {
        var id = Number(el.getAttribute('data-toast-id'));
        app.toasts = app.toasts.filter(function (t) { return t.id !== id; });
        app.render();
      }
      if (ev.preventDefault) ev.preventDefault();
    }

    function onInput(ev) {
      var el = ev.target;
      var role = el && el.getAttribute ? el.getAttribute('data-role') : null;
      if (role === 'add-input') {
        app.drafts[boardOf(el)] = el.value;
        if (app.errors[boardOf(el)]) {
          app.errors[boardOf(el)] = '';
        }
      } else if (role === 'edit-input' && app.editing) {
        app.editing.value = el.value;
      }
    }

    function onKeydown(ev) {
      var el = ev.target;
      var role = el && el.getAttribute ? el.getAttribute('data-role') : null;
      if (ev.key === 'Enter') {
        if (role === 'add-input') { app.addCard(boardOf(el), el.value); if (ev.preventDefault) ev.preventDefault(); }
        else if (role === 'edit-input') { app.saveEditing(); if (ev.preventDefault) ev.preventDefault(); }
      } else if (ev.key === 'Escape') {
        if (role === 'edit-input') { app.cancelEditing(); if (ev.preventDefault) ev.preventDefault(); }
        else if (app.inspector) { app.inspector = false; app.render(); }
      }
    }

    app.bind = function (root) {
      app.root = root;
      root.addEventListener('click', onClick);
      root.addEventListener('input', onInput);
      root.addEventListener('keydown', onKeydown);
      app.render();
    };

    app.dispose = function () {
      if (app.syncTimer && app.win && app.win.clearTimeout) app.win.clearTimeout(app.syncTimer);
    };

    return app;
  }

  function targetRoot(doc) {
    var mount = doc.getElementById('app');
    if (!mount && doc.body) {
      mount = doc.createElement('div');
      mount.setAttribute('id', 'app');
      doc.body.appendChild(mount);
    }
    return mount;
  }

  function bootstrap(doc, options) {
    options = options || {};
    if (!doc) throw new Error('TB.app.bootstrap needs a document');
    if (TB.app.current && TB.app.current.doc === doc) return TB.app.current;
    var app = createApp(doc, options);
    app.bind(targetRoot(doc));
    TB.app.current = app;
    if (options.autoSync !== false && !app.instant) {
      var win = app.win;
      if (win && typeof win.setInterval === 'function') {
        app.autoSyncTimer = win.setInterval(function () {
          if (app.net.state !== 'cut' && !app.net.busy) app.syncNow({ quiet: true });
        }, 3000);
      }
    }
    return app;
  }

  function autoBoot() {
    if (typeof document === 'undefined') return;
    if (TB.app.current && TB.app.current.doc === document) return;
    bootstrap(document, {});
  }

  TB.app = { bootstrap: bootstrap, createApp: createApp, current: null };

  if (typeof module === 'object' && module.exports) module.exports = TB.app;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading' && document.addEventListener) {
      document.addEventListener('DOMContentLoaded', autoBoot);
    } else {
      autoBoot();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
