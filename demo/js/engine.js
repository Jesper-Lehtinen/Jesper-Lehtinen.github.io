/* Offline Team Board — merge engine.
 * Per-field last-writer-wins registers + tombstones, per-voter vote sets.
 * Pure data layer: no DOM, no storage. Shared by the page and the test harness.
 */
(function (global) {
  'use strict';
  var TB = (global.TB = global.TB || {});

  var COLUMNS = ['todo', 'doing', 'done'];
  var COLUMN_LABELS = { todo: 'To do', doing: 'Doing', done: 'Done' };
  var ALT_LIMIT = 12;

  function clone(value) { return value === undefined ? value : JSON.parse(JSON.stringify(value)); }

  function cmpStamp(a, b) {
    if (!a && !b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    if (a.c !== b.c) return a.c < b.c ? -1 : 1;
    if (a.r === b.r) return 0;
    return a.r < b.r ? -1 : 1;
  }

  function stable(value) { return JSON.stringify(value === undefined ? null : value); }

  function regKey(reg) {
    if (!reg) return 'null';
    return reg.c + '|' + reg.r + '|' + stable(reg.v);
  }

  function createState(replicaId) {
    return { replicaId: replicaId, clock: 0, cards: {} };
  }

  function nextStamp(state) {
    state.clock += 1;
    return { c: state.clock, r: state.replicaId };
  }

  function pushAlt(card, field, reg) {
    if (!reg) return;
    var list = card.alts[field] || (card.alts[field] = []);
    var key = regKey(reg);
    for (var i = 0; i < list.length; i += 1) {
      if (regKey(list[i]) === key) return;
    }
    list.push({ v: clone(reg.v), c: reg.c, r: reg.r });
    list.sort(function (x, y) {
      var s = -cmpStamp(x, y);
      if (s !== 0) return s;
      return stable(x.v) < stable(y.v) ? -1 : stable(x.v) > stable(y.v) ? 1 : 0;
    });
    if (list.length > ALT_LIMIT) list.length = ALT_LIMIT;
  }

  function addCard(state, opts) {
    opts = opts || {};
    var stamp = opts.stamp || nextStamp(state);
    var id = opts.id || 'card-' + stamp.r + '-' + stamp.c;
    var column = COLUMNS.indexOf(opts.column) >= 0 ? opts.column : 'todo';
    var card = {
      id: id,
      created: opts.created || { c: stamp.c, r: stamp.r },
      title: { v: String(opts.title == null ? '' : opts.title).trim(), c: stamp.c, r: stamp.r },
      column: { v: column, c: stamp.c, r: stamp.r },
      votes: opts.votes ? clone(opts.votes) : {},
      deleted: opts.deleted ? clone(opts.deleted) : null,
      alts: { title: [], column: [] }
    };
    state.cards[id] = card;
    if (stamp.c > state.clock) state.clock = stamp.c;
    return card;
  }

  function setField(state, id, field, value) {
    var card = state.cards[id];
    if (!card || card.deleted) return null;
    var cur = card[field];
    if (cur && cur.v === value) return null;
    var stamp = nextStamp(state);
    pushAlt(card, field, cur);
    card[field] = { v: value, c: stamp.c, r: stamp.r };
    return card[field];
  }

  function toggleVote(state, id, voter) {
    var card = state.cards[id];
    if (!card || card.deleted) return null;
    var cur = card.votes[voter];
    var stamp = nextStamp(state);
    card.votes[voter] = { v: cur && cur.v === 1 ? 0 : 1, c: stamp.c, r: stamp.r };
    return card.votes[voter];
  }

  function deleteCard(state, id) {
    var card = state.cards[id];
    if (!card || card.deleted) return null;
    var stamp = nextStamp(state);
    card.deleted = stamp;
    return stamp;
  }

  function votersFor(card) {
    var out = [];
    Object.keys(card.votes || {}).sort().forEach(function (voter) {
      if (card.votes[voter] && card.votes[voter].v === 1) out.push(voter);
    });
    return out;
  }

  function visibleCards(state) {
    var out = [];
    Object.keys(state.cards).forEach(function (id) {
      var card = state.cards[id];
      if (!card.deleted) out.push(card);
    });
    out.sort(function (x, y) {
      var s = cmpStamp(x.created, y.created);
      if (s !== 0) return s;
      return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
    });
    return out;
  }

  function cardView(card) {
    var voters = votersFor(card);
    return {
      id: card.id,
      title: card.title.v,
      column: card.column.v,
      columnLabel: COLUMN_LABELS[card.column.v] || card.column.v,
      voters: voters,
      votes: voters.length
    };
  }

  function pickRegister(ra, rb) {
    if (!ra) return { winner: rb, loser: null, source: 'b', same: false };
    if (!rb) return { winner: ra, loser: null, source: 'a', same: false };
    var c = cmpStamp(ra, rb);
    if (c === 0) {
      if (stable(ra.v) === stable(rb.v)) return { winner: ra, loser: null, source: 'a', same: true };
      return stable(ra.v) >= stable(rb.v)
        ? { winner: ra, loser: rb, source: 'a', same: false }
        : { winner: rb, loser: ra, source: 'b', same: false };
    }
    return c > 0
      ? { winner: ra, loser: rb, source: 'a', same: false }
      : { winner: rb, loser: ra, source: 'b', same: false };
  }

  function mergeAlts(aCard, bCard, field) {
    var seen = {};
    var out = [];
    [[aCard, 'a'], [bCard, 'b']].forEach(function (pair) {
      var card = pair[0];
      if (!card || !card.alts) return;
      (card.alts[field] || []).forEach(function (reg) {
        var key = regKey(reg);
        if (seen[key]) return;
        seen[key] = true;
        out.push({ v: clone(reg.v), c: reg.c, r: reg.r });
      });
    });
    out.sort(function (x, y) {
      var s = -cmpStamp(x, y);
      if (s !== 0) return s;
      return stable(x.v) < stable(y.v) ? -1 : stable(x.v) > stable(y.v) ? 1 : 0;
    });
    if (out.length > ALT_LIMIT) out.length = ALT_LIMIT;
    return out;
  }

  /* Deterministic and symmetric: swapping the arguments merges the same document,
   * only the log direction of an event changes. */
  function mergeStates(a, b) {
    var out = { replicaId: a.replicaId, clock: Math.max(a.clock, b.clock), cards: {} };
    var events = [];
    var ids = Object.keys(a.cards);
    Object.keys(b.cards).forEach(function (id) {
      if (ids.indexOf(id) === -1) ids.push(id);
    });
    ids.sort();

    ids.forEach(function (id) {
      var ca = a.cards[id];
      var cb = b.cards[id];
      if (!ca || !cb) {
        var only = ca || cb;
        var card = clone(only);
        card.alts = card.alts || { title: [], column: [] };
        out.cards[id] = card;
        events.push({
          type: 'card',
          cardId: id,
          from: ca ? 'a' : 'b',
          title: card.title.v,
          deleted: !!card.deleted,
          votes: votersFor(card)
        });
        return;
      }
      var merged = {
        id: id,
        created: clone(pickRegister(ca.created, cb.created).winner),
        title: null,
        column: null,
        votes: {},
        deleted: null,
        alts: { title: [], column: [] }
      };
      var del = pickRegister(ca.deleted, cb.deleted);
      merged.deleted = del.winner ? { c: del.winner.c, r: del.winner.r } : null;

      ['title', 'column'].forEach(function (field) {
        var picked = pickRegister(ca[field], cb[field]);
        var winner = picked.winner;
        merged[field] = { v: clone(winner.v), c: winner.c, r: winner.r };
        merged.alts[field] = mergeAlts(ca, cb, field);
        if (picked.loser) pushAlt(merged, field, picked.loser);
        /* A real conflict means two different laptops wrote the field since they
         * last agreed. A newer register from the same laptop is just its own
         * later edit travelling across. */
        var bothWrote = !!picked.loser && winner.r !== picked.loser.r &&
          stable(picked.loser.v) !== stable(winner.v);
        if (bothWrote) {
          events.push({
            type: 'conflict',
            cardId: id,
            field: field,
            title: merged.title.v,
            winner: winner.r,
            loser: picked.loser.r,
            winnerValue: clone(winner.v),
            loserValue: clone(picked.loser.v)
          });
        } else if (picked.loser && stable(picked.loser.v) !== stable(winner.v)) {
          events.push({
            type: 'field',
            cardId: id,
            field: field,
            from: picked.source,
            value: clone(winner.v),
            title: merged.title.v
          });
        }
      });

      var voterKeys = Object.keys(ca.votes || {});
      Object.keys(cb.votes || {}).forEach(function (voter) {
        if (voterKeys.indexOf(voter) === -1) voterKeys.push(voter);
      });
      voterKeys.sort().forEach(function (voter) {
        var picked = pickRegister((ca.votes || {})[voter], (cb.votes || {})[voter]);
        var winner = picked.winner;
        merged.votes[voter] = { v: winner.v, c: winner.c, r: winner.r };
        if (picked.loser && picked.loser.v !== winner.v) {
          events.push({
            type: 'vote',
            cardId: id,
            voter: voter,
            from: picked.source,
            value: winner.v,
            title: merged.title.v
          });
        }
      });

      if (!!ca.deleted !== !!cb.deleted) {
        events.push({ type: 'delete', cardId: id, from: ca.deleted ? 'a' : 'b', title: merged.title.v });
      }

      out.cards[id] = merged;
    });

    return { state: out, events: events };
  }

  function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    var keys = Object.keys(value).sort();
    return '{' + keys.map(function (k) {
      return JSON.stringify(k) + ':' + stableStringify(value[k]);
    }).join(',') + '}';
  }

  /* A merged document is shared, but identity stays local to each laptop. */
  function adopt(state, replicaId) {
    state.replicaId = replicaId;
    return state;
  }

  /* Identity is local, so convergence is judged on the shared document only. */
  function serialize(state) {
    return stableStringify({ clock: state.clock, cards: state.cards });
  }

  function projection(state) {
    return visibleCards(state).map(function (card) {
      return { id: card.id, title: card.title.v, column: card.column.v, voters: votersFor(card) };
    });
  }

  TB.engine = {
    COLUMNS: COLUMNS,
    COLUMN_LABELS: COLUMN_LABELS,
    ALT_LIMIT: ALT_LIMIT,
    clone: clone,
    cmpStamp: cmpStamp,
    createState: createState,
    nextStamp: nextStamp,
    addCard: addCard,
    setField: setField,
    toggleVote: toggleVote,
    deleteCard: deleteCard,
    votersFor: votersFor,
    visibleCards: visibleCards,
    cardView: cardView,
    mergeStates: mergeStates,
    pushAlt: pushAlt,
    serialize: serialize,
    adopt: adopt,
    stableStringify: stableStringify,
    projection: projection
  };
  if (typeof module === 'object' && module.exports) module.exports = TB.engine;
})(typeof window !== 'undefined' ? window : globalThis);
