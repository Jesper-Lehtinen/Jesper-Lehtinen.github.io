/* Offline Team Board — fuzz suite.
 * One implementation, used by the in-page "Run 500 fuzz tests" button and by
 * the Node test harness (tests/node_harness.js). No DOM, no storage.
 */
(function (global) {
  'use strict';
  var TB = (global.TB = global.TB || {});
  var E = TB.engine;
  var B = TB.board;

  var WORDS = [
    'onboarding', 'billing', 'roadmap', 'search', 'exports', 'audit', 'SSO',
    'retro', 'metrics', 'pricing', 'inbox', 'sprints', 'docs', 'alerts', 'mobile'
  ];
  var SUFFIXES = ['v2', 'v3', 'tightened', 'shortened', 'final'];

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pick(rng, list) { return list[Math.floor(rng() * list.length) % list.length]; }

  /* Independent reference comparator — deliberately not engine code. */
  function newer(ra, rb) {
    if (!ra) return { winner: rb, loser: null };
    if (!rb) return { winner: ra, loser: null };
    if (ra.c !== rb.c) return ra.c > rb.c ? { winner: ra, loser: rb } : { winner: rb, loser: ra };
    if (ra.r !== rb.r) return ra.r > rb.r ? { winner: ra, loser: rb } : { winner: rb, loser: ra };
    return { winner: ra, loser: null };
  }

  function altHas(state, cardId, field, reg) {
    var card = state.cards[cardId];
    if (!card || !card.alts || !card.alts[field]) return false;
    return card.alts[field].some(function (alt) {
      return alt.c === reg.c && alt.r === reg.r && JSON.stringify(alt.v) === JSON.stringify(reg.v);
    });
  }

  function verifyAgainstReference(preA, preB, merged, check, round) {
    var ids = Object.keys(preA.cards);
    Object.keys(preB.cards).forEach(function (id) {
      if (ids.indexOf(id) === -1) ids.push(id);
    });
    ids.forEach(function (id) {
      var ca = preA.cards[id];
      var cb = preB.cards[id];
      var m = merged.cards[id];
      check('card ' + id + ' exists after merge', !!m, 'round ' + round + ' card ' + id);
      if (!m) return;

      ['title', 'column'].forEach(function (field) {
        var ref = newer(ca && ca[field], cb && cb[field]);
        check(
          'card ' + id + ' ' + field + ' takes newest register',
          JSON.stringify(m[field].v) === JSON.stringify(ref.winner.v) && m[field].c === ref.winner.c && m[field].r === ref.winner.r,
          'round ' + round
        );
        if (ref.loser && JSON.stringify(ref.loser.v) !== JSON.stringify(ref.winner.v) && ref.loser.c <= E.ALT_LIMIT * 4) {
          check(
            'losing ' + field + ' kept in inspector history',
            altHas(merged, id, field, ref.loser),
            'round ' + round + ' card ' + id + ' field ' + field
          );
        }
      });

      check(
        'tombstone survives merge',
        !!m.deleted === (!!(ca && ca.deleted) || !!(cb && cb.deleted)),
        'round ' + round + ' card ' + id
      );
      if ((ca && ca.deleted) || (cb && cb.deleted)) {
        check('deleted card stays deleted', !!m.deleted, 'round ' + round + ' card ' + id);
      }

      var voters = {};
      [ca, cb].forEach(function (card) {
        if (!card) return;
        Object.keys(card.votes || {}).forEach(function (voter) {
          voters[voter] = newer(voters[voter], card.votes[voter]).winner;
        });
      });
      Object.keys(voters).forEach(function (voter) {
        var expected = voters[voter].v === 1;
        var actual = m.votes[voter] && m.votes[voter].v === 1;
        check('vote of ' + voter + ' on ' + id + ' merges by newest intent', expected === actual, 'round ' + round);
      });
      var refVoters = Object.keys(voters).filter(function (v) { return voters[v].v === 1; }).sort();
      var realVoters = E.votersFor(m);
      check('vote set of ' + id + ' matches union', refVoters.join(',') === realVoters.join(','), 'round ' + round);
    });
  }

  function randomOp(replica, rng, counter) {
    var visible = replica.visible();
    var roll = rng();
    if (!visible.length || roll < 0.3) {
      var title = pick(rng, WORDS) + ' ' + counter.n;
      replica.addCard(title, pick(rng, E.COLUMNS));
      counter.n += 1;
      return { kind: 'add', title: title };
    }
    var card = pick(rng, visible);
    if (roll < 0.5) {
      replica.setTitle(card.id, card.title.v + ' ' + pick(rng, SUFFIXES));
      return { kind: 'rename', cardId: card.id };
    }
    if (roll < 0.68) {
      var next = E.COLUMNS[(E.COLUMNS.indexOf(card.column.v) + 1) % E.COLUMNS.length];
      replica.setColumn(card.id, next);
      return { kind: 'move', cardId: card.id };
    }
    if (roll < 0.9) {
      replica.toggleVote(card.id);
      return { kind: 'vote', cardId: card.id };
    }
    replica.deleteCard(card.id);
    return { kind: 'delete', cardId: card.id };
  }

  function run(options) {
    options = options || {};
    var rounds = options.rounds || 500;
    var seed = options.seed || 20240117;
    var onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    var rng = mulberry32(seed);
    var checks = 0;
    var identicalRounds = 0;
    var failures = [];
    var totals = { ops: 0, adds: 0, renames: 0, moves: 0, votes: 0, deletes: 0, conflicts: 0, syncedCards: 0 };
    var started = Date.now();

    function check(label, ok, detail) {
      checks += 1;
      if (!ok && failures.length < 25) {
        failures.push({ label: label, detail: detail || '' });
      }
      return ok;
    }

    function syncPair(a, b, round) {
      var preA = E.clone(a.state);
      var preB = E.clone(b.state);
      var forward = E.mergeStates(preA, preB);
      var backward = E.mergeStates(preB, preA);
      check('merge is symmetric', E.serialize(forward.state) === E.serialize(backward.state), 'round ' + round);
      a.state = E.adopt(forward.state, a.id);
      b.state = E.adopt(E.clone(forward.state), b.id);
      check('both laptops identical after sync', E.serialize(a.state) === E.serialize(b.state), 'round ' + round);
      check(
        'board views identical after sync',
        JSON.stringify(E.projection(a.state)) === JSON.stringify(E.projection(b.state)),
        'round ' + round
      );
      var mergedAgain = E.mergeStates(a.state, E.clone(b.state));
      check('merge is idempotent', E.serialize(mergedAgain.state) === E.serialize(a.state), 'round ' + round);
      verifyAgainstReference(preA, preB, a.state, check, round);

      var logCtx = {
        axes: { a: 'alice', b: 'bob' },
        persons: { alice: 'alice', bob: 'bob' },
        labels: { alice: "Alice's Laptop", bob: "Bob's Laptop" }
      };
      forward.events.forEach(function (ev) {
        check('event carries a usable title', typeof ev.title === 'string' && ev.title.length > 0, 'round ' + round + ' ' + JSON.stringify(ev));
        check(
          'conflicts only span two laptops',
          ev.type !== 'conflict' || ev.winner !== ev.loser,
          'round ' + round + ' ' + JSON.stringify(ev)
        );
        check(
          'event names a side',
          ev.type === 'conflict' || ev.from === 'a' || ev.from === 'b',
          'round ' + round + ' ' + JSON.stringify(ev)
        );
      });
      B.describe(forward.events, logCtx).forEach(function (line) {
        check(
          'sync log line is plain English',
          typeof line.text === 'string' && line.text.length > 8 && /undefined|null|NaN|\[object/.test(line.text) === false,
          line.text
        );
      });

      totals.conflicts += forward.events.filter(function (ev) { return ev.type === 'conflict'; }).length;
      totals.syncedCards += Object.keys(forward.state.cards).length;
    }

    for (var round = 1; round <= rounds; round += 1) {
      var a = B.createReplica({ id: 'alice', label: "Alice's Laptop", person: 'alice' });
      var b = B.createReplica({ id: 'bob', label: "Bob's Laptop", person: 'bob' });
      a.state = B.seedState('alice');
      b.state = B.seedState('bob');
      var counter = { n: round * 100 };

      var phases = 2 + Math.floor(rng() * 2);
      for (var phase = 0; phase < phases; phase += 1) {
        var burst = 1 + Math.floor(rng() * 4);
        for (var i = 0; i < burst; i += 1) {
          var target = rng() < 0.5 ? a : b;
          var op = randomOp(target, rng, counter);
          totals.ops += 1;
          if (op.kind === 'add') totals.adds += 1;
          if (op.kind === 'rename') totals.renames += 1;
          if (op.kind === 'move') totals.moves += 1;
          if (op.kind === 'vote') totals.votes += 1;
          if (op.kind === 'delete') totals.deletes += 1;
        }
        if (rng() < 0.8) syncPair(a, b, round);
      }

      syncPair(a, b, round);
      var finalA = E.serialize(a.state);
      var finalB = E.serialize(b.state);
      check('round ' + round + ' ends identical', finalA === finalB);
      if (finalA === finalB) identicalRounds += 1;
      check('round ' + round + ' has no empty titles', E.visibleCards(a.state).every(function (c) { return c.title.v.length > 0; }));

      if (onProgress && (round % Math.max(1, Math.floor(rounds / 20)) === 0 || round === rounds)) {
        onProgress({ round: round, rounds: rounds, checks: checks, failures: failures.length });
      }
    }

    return {
      suite: 'offline-team-board/fuzz',
      rounds: rounds,
      identicalRounds: identicalRounds,
      seed: seed,
      checks: checks,
      failures: failures,
      totals: totals,
      ok: failures.length === 0,
      durationMs: Date.now() - started
    };
  }

  TB.fuzz = { run: run, mulberry32: mulberry32, WORDS: WORDS };
  if (typeof module === 'object' && module.exports) module.exports = TB.fuzz;
})(typeof window !== 'undefined' ? window : globalThis);
