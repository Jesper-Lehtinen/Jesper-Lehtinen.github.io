/* Offline Team Board — replica wrapper: local ops, storage, merge, log wording. */
(function (global) {
  'use strict';
  var TB = (global.TB = global.TB || {});
  var E = TB.engine;

  var PERSON_NAMES = { alice: 'Alice', bob: 'Bob' };
  var STORAGE_VERSION = 'v1';

  function reg(v, c, r) { return { v: v, c: c, r: r }; }

  /* A shared starting document: both laptops hold identical registers. */
  function seedState(replicaId) {
    var state = E.createState(replicaId);
    var cards = [
      {
        id: 'card-roadmap',
        created: { c: 1, r: 'alice' },
        title: reg('Draft Q3 roadmap', 2, 'alice'),
        column: reg('doing', 4, 'bob'),
        votes: { alice: reg(1, 5, 'alice'), bob: reg(1, 6, 'bob') }
      },
      {
        id: 'card-billing',
        created: { c: 7, r: 'alice' },
        title: reg('Wire up billing webhook', 8, 'alice'),
        column: reg('todo', 8, 'alice'),
        votes: { alice: reg(1, 9, 'alice') }
      },
      {
        id: 'card-onboarding',
        created: { c: 10, r: 'bob' },
        title: reg('Ship onboarding email', 11, 'bob'),
        column: reg('done', 12, 'bob'),
        votes: { bob: reg(1, 13, 'bob') }
      },
      {
        id: 'card-sso',
        created: { c: 14, r: 'bob' },
        title: reg('Audit SSO flow', 15, 'bob'),
        column: reg('todo', 15, 'bob'),
        votes: {}
      }
    ];
    cards.forEach(function (src) {
      state.cards[src.id] = {
        id: src.id,
        created: src.created,
        title: src.title,
        column: src.column,
        votes: src.votes,
        deleted: null,
        alts: { title: [], column: [] }
      };
    });
    state.clock = 16;
    return state;
  }

  function memoryStorage() {
    var map = {};
    return {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null; },
      setItem: function (k, v) { map[k] = String(v); },
      removeItem: function (k) { delete map[k]; }
    };
  }

  function createReplica(opts) {
    opts = opts || {};
    var storage = opts.storage || null;
    var key = 'offlineTeamBoard.' + STORAGE_VERSION + '.' + opts.id;
    var replica = {
      id: opts.id,
      label: opts.label || opts.id,
      person: opts.person || opts.id,
      storageKey: key,
      storage: storage,
      state: null,
      lastSavedAt: null
    };

    replica.load = function () {
      var raw = storage ? storage.getItem(key) : null;
      if (raw) {
        try {
          var parsed = JSON.parse(raw);
          if (parsed && parsed.cards && typeof parsed.clock === 'number') {
            parsed.replicaId = replica.id;
            Object.keys(parsed.cards).forEach(function (id) {
              var card = parsed.cards[id];
              card.alts = card.alts || { title: [], column: [] };
              card.votes = card.votes || {};
            });
            replica.state = parsed;
            return replica.state;
          }
        } catch (err) {
          replica.loadError = err;
        }
      }
      replica.state = seedState(replica.id);
      replica.save();
      return replica.state;
    };

    replica.save = function () {
      if (!storage) return;
      try {
        storage.setItem(key, JSON.stringify(replica.state));
        replica.lastSavedAt = Date.now();
      } catch (err) {
        replica.saveError = err;
      }
    };

    replica.reset = function () {
      replica.state = seedState(replica.id);
      replica.save();
    };

    replica.addCard = function (title, column) {
      var card = E.addCard(replica.state, { title: title, column: column || 'todo' });
      replica.save();
      return card;
    };
    replica.setTitle = function (id, title) {
      var out = E.setField(replica.state, id, 'title', title);
      replica.save();
      return out;
    };
    replica.setColumn = function (id, column) {
      var out = E.setField(replica.state, id, 'column', column);
      replica.save();
      return out;
    };
    replica.toggleVote = function (id) {
      var out = E.toggleVote(replica.state, id, replica.person);
      replica.save();
      return out;
    };
    replica.deleteCard = function (id) {
      var out = E.deleteCard(replica.state, id);
      replica.save();
      return out;
    };
    replica.visible = function () { return E.visibleCards(replica.state); };

    /* Pull the peer snapshot in and hand it back so both sides converge. */
    replica.mergeWith = function (peerState) {
      var merged = E.mergeStates(replica.state, peerState);
      replica.state = E.adopt(merged.state, replica.id);
      replica.save();
      return merged.events;
    };

    return replica;
  }

  function nameOf(tag, ctx) {
    var axis = ctx.axes[tag] || tag;
    var person = ctx.persons[axis] || axis;
    return PERSON_NAMES[person] || person;
  }

  function labelOf(tag, ctx) {
    return ctx.axes[tag] ? ctx.labels[ctx.axes[tag]] : tag;
  }

  function columnLabel(value) { return E.COLUMN_LABELS[value] || value; }

  /* Plain-English sync log lines for one merge exchange. */
  function describe(events, ctx) {
    var lines = [];
    events.forEach(function (ev) {
      var who = labelOf(ev.from, ctx);
      var name = nameOf(ev.from, ctx);
      if (ev.type === 'card') {
        if (ev.deleted) return;
        lines.push({
          tone: 'info',
          text: 'New card “' + ev.title + '” from ' + who + ' reached ' + labelOf(other(ev.from), ctx) + '.'
        });
      } else if (ev.type === 'conflict' && ev.field === 'title') {
        lines.push({
          tone: 'conflict',
          text: 'Conflict: both laptops renamed the same card. Kept ' + nameOf(ev.winner, ctx) +
            '’s “' + ev.winnerValue + '” — ' + nameOf(ev.loser, ctx) + '’s “' + ev.loserValue +
            '” is kept in the Inspector, so nothing is lost.'
        });
      } else if (ev.type === 'conflict') {
        lines.push({
          tone: 'conflict',
          text: 'Conflict: both laptops moved “' + ev.title + '”. Kept ' + nameOf(ev.winner, ctx) +
            '’s column (' + columnLabel(ev.winnerValue) + ') — ' + nameOf(ev.loser, ctx) + '’s move to ' +
            columnLabel(ev.loserValue) + ' is kept in the Inspector.'
        });
      } else if (ev.type === 'field' && ev.field === 'title') {
        lines.push({
          tone: 'info',
          text: who + ': renamed a card to “' + ev.value + '” — both laptops show it now.'
        });
      } else if (ev.type === 'field') {
        lines.push({
          tone: 'info',
          text: who + ': “' + ev.title + '” is now in ' + columnLabel(ev.value) + ' on both laptops.'
        });
      } else if (ev.type === 'delete') {
        lines.push({
          tone: 'warn',
          text: name + ' deleted “' + ev.title + '” — a tombstone travels with the next sync so it stays gone on both laptops.'
        });
      } else if (ev.type === 'vote') {
        lines.push({
          tone: 'info',
          text: name + (ev.value === 1 ? ' voted for ' : ' cleared their vote on ') + '“' + ev.title + '”.'
        });
      }
    });
    return lines;
  }

  function other(tag) { return tag === 'a' ? 'b' : 'a'; }

  TB.board = {
    PERSON_NAMES: PERSON_NAMES,
    STORAGE_VERSION: STORAGE_VERSION,
    seedState: seedState,
    memoryStorage: memoryStorage,
    createReplica: createReplica,
    describe: describe,
    columnLabel: columnLabel
  };
  if (typeof module === 'object' && module.exports) module.exports = TB.board;
})(typeof window !== 'undefined' ? window : globalThis);
