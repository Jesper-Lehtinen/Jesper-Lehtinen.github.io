/* Offline Team Board — view layer. Pure render functions: every node is built
 * with createElement/textContent, never innerHTML, so user text is always inert. */
(function (global) {
  'use strict';
  var TB = (global.TB = global.TB || {});
  var E = TB.engine;
  var B = TB.board;

  function h(doc, tag, props, children) {
    var el = doc.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (key) {
      var value = props[key];
      if (value === null || value === undefined || value === false) return;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = String(value);
      else if (key === 'value') el.value = String(value);
      else if (key === 'dataset') {
        Object.keys(value).forEach(function (name) {
          var attr = name.replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); });
          el.setAttribute('data-' + attr, String(value[name]));
        });
      } else if (key === 'attrs') {
        Object.keys(value).forEach(function (name) {
          if (value[name] === null || value[name] === undefined || value[name] === false) return;
          el.setAttribute(name, String(value[name]));
        });
      } else if (key === 'on') {
        throw new Error('TB.ui.h takes no listeners; app.js delegates events');
      } else {
        throw new Error('TB.ui.h unknown prop: ' + key);
      }
    });
    append(el, children);
    return el;
  }

  function append(el, children) {
    if (children === null || children === undefined) return;
    if (Array.isArray(children)) {
      children.forEach(function (child) { append(el, child); });
      return;
    }
    el.appendChild(typeof children === 'object' ? children : el.ownerDocument.createTextNode(String(children)));
  }

  function initials(name) {
    if (!name) return '?';
    var parts = String(name).trim().split(/\s+/);
    return parts.map(function (part) { return part.charAt(0).toUpperCase(); }).join('').slice(0, 2);
  }

  function clockTime(stamp) {
    var date = new Date(stamp);
    function pad(n) { return n < 10 ? '0' + n : String(n); }
    return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }

  function personLabel(app, replicaId) {
    var rep = app.replicas[replicaId];
    return rep ? (B.PERSON_NAMES[rep.person] || rep.person) : replicaId;
  }

  function boardStatus(app, id) {
    if (app.net.state === 'cut') return { text: 'Offline', tone: 'offline' };
    if (app.net.lag) return { text: 'Online · lag', tone: 'lag' };
    if (app.net.drop) return { text: 'Online · lossy', tone: 'drop' };
    return { text: 'Online', tone: 'online' };
  }

  function renderCard(doc, app, boardId, card, editing) {
    var rep = app.replicas[boardId];
    var view = E.cardView(card);
    var mine = view.voters.indexOf(rep.person) >= 0;
    var isEditing = editing && editing.board === boardId && editing.cardId === card.id;

    var titleNode;
    if (isEditing) {
      titleNode = h(doc, 'div', { class: 'card__edit' }, [
        h(doc, 'input', {
          class: 'card__edit-input',
          dataset: { role: 'edit-input', cardId: card.id },
          attrs: {
            type: 'text',
            maxlength: 80,
            'aria-label': 'Rename card on ' + rep.label,
            'data-focus': 'edit:' + boardId + ':' + card.id
          },
          value: editing.value
        }),
        h(doc, 'button', {
          class: 'btn btn--tonal btn--sm',
          dataset: { action: 'save-title', cardId: card.id },
          attrs: { type: 'button' }
        }, 'Save'),
        h(doc, 'button', {
          class: 'btn btn--ghost btn--sm',
          dataset: { action: 'cancel-title', cardId: card.id },
          attrs: { type: 'button' }
        }, 'Cancel'),
        editing.error
          ? h(doc, 'p', { class: 'card__edit-error', dataset: { role: 'edit-error' }, attrs: { role: 'alert' } }, editing.error)
          : null
      ]);
    } else {
      titleNode = h(doc, 'button', {
        class: 'card__title',
        dataset: { action: 'edit-title', cardId: card.id },
        attrs: { type: 'button', title: 'Rename this card', 'aria-label': 'Rename “' + view.title + '” on ' + rep.label }
      }, view.title);
    }

    return h(doc, 'li', {
      class: 'card' + (isEditing ? ' card--editing' : ''),
      dataset: { cardId: card.id, column: view.column, title: view.title }
    }, [
      h(doc, 'div', { class: 'card__main' }, [
        titleNode,
        h(doc, 'div', { class: 'card__meta' }, [
          h(doc, 'button', {
            class: 'chip chip--col',
            dataset: { action: 'cycle-column', cardId: card.id },
            attrs: {
              type: 'button',
              'data-column': view.column,
              title: 'Move to the next column',
              'aria-label': 'Column ' + view.columnLabel + ' — move card to next column'
            }
          }, view.columnLabel),
          view.votes
            ? h(doc, 'span', { class: 'card__voters', dataset: { role: 'voters' } }, [
                view.voters.map(function (voter) {
                  return h(doc, 'span', {
                    class: 'avatar' + (voter === rep.person ? ' avatar--mine' : ''),
                    text: initials(B.PERSON_NAMES[voter] || voter)
                  });
                }),
                h(doc, 'span', { class: 'card__vote-word', text: view.votes === 1 ? '1 vote' : view.votes + ' votes' })
              ])
            : h(doc, 'span', { class: 'card__voters card__voters--none', dataset: { role: 'voters' } }, 'No votes')
        ])
      ]),
      h(doc, 'div', { class: 'card__side' }, [
        h(doc, 'button', {
          class: 'vote' + (mine ? ' vote--on' : ''),
          dataset: { action: 'toggle-vote', cardId: card.id },
          attrs: {
            type: 'button',
            'aria-pressed': mine ? 'true' : 'false',
            'aria-label': (mine ? 'Remove your vote from' : 'Vote for') + ' “' + view.title + '”',
            title: mine ? 'Remove your vote' : 'Vote for this card'
          }
        }, [
          h(doc, 'span', { class: 'vote__mark', text: '▲' }),
          h(doc, 'span', { class: 'vote__count', dataset: { role: 'vote-count' }, text: String(view.votes) })
        ]),
        h(doc, 'button', {
          class: 'card__del',
          dataset: { action: 'delete-card', cardId: card.id },
          attrs: { type: 'button', 'aria-label': 'Delete “' + view.title + '” on ' + rep.label, title: 'Delete card' }
        }, '✕')
      ])
    ]);
  }

  function renderBoard(doc, app, boardId) {
    var rep = app.replicas[boardId];
    var cards = E.visibleCards(rep.state);
    var status = boardStatus(app, boardId);
    var draft = app.drafts[boardId] || '';
    var error = app.errors[boardId] || '';
    var editing = app.editing && app.editing.board === boardId ? app.editing : null;

    return h(doc, 'article', {
      class: 'board',
      dataset: { boardId: boardId, online: app.net.state !== 'cut' ? 'yes' : 'no' }
    }, [
      h(doc, 'header', { class: 'board__head' }, [
        h(doc, 'span', { class: 'laptop', attrs: { 'aria-hidden': 'true' } }, [
          h(doc, 'span', { class: 'laptop__screen', text: initials(B.PERSON_NAMES[rep.person] || rep.person) })
        ]),
        h(doc, 'div', { class: 'board__id' }, [
          h(doc, 'h2', { class: 'board__name', dataset: { role: 'board-name' }, text: rep.label }),
          h(doc, 'p', { class: 'board__meta' }, [
            h(doc, 'span', { dataset: { role: 'card-count' }, text: String(cards.length) }),
            ' ' + (cards.length === 1 ? 'card' : 'cards'),
            h(doc, 'span', { class: 'dot', text: '·' }),
            h(doc, 'span', { dataset: { role: 'save-state' }, text: rep.lastSavedAt ? 'saved to this laptop' : 'local only' })
          ])
        ]),
        h(doc, 'span', {
          class: 'pill pill--' + status.tone,
          dataset: { role: 'board-status' },
          attrs: { title: 'Connection state for this laptop' }
        }, status.text)
      ]),
      h(doc, 'div', { class: 'add' }, [
        h(doc, 'input', {
          class: 'add__input',
          dataset: { role: 'add-input', boardId: boardId },
          attrs: {
            type: 'text',
            maxlength: 80,
            'aria-label': 'New card title on ' + rep.label,
            'data-focus': 'draft:' + boardId,
            placeholder: 'New card title'
          },
          value: draft
        }),
        h(doc, 'button', {
          class: 'btn btn--tonal btn--sm',
          dataset: { action: 'add-card', boardId: boardId },
          attrs: { type: 'button', 'aria-label': 'Add card on ' + rep.label }
        }, 'Add')
      ]),
      error ? h(doc, 'p', { class: 'add__error', dataset: { role: 'add-error' }, attrs: { role: 'alert' } }, error) : null,
      h(doc, 'ul', { class: 'cards', dataset: { role: 'cards' }, attrs: { role: 'list' } },
        cards.length
          ? cards.map(function (card) { return renderCard(doc, app, boardId, card, editing); })
          : [h(doc, 'li', {
              class: 'empty',
              dataset: { role: 'empty' },
              text: 'No cards yet on ' + rep.label + ' — add one above and it stays here while the wire is cut.'
            })]
      )
    ]);
  }

  function renderWire(doc, app) {
    var mode = 'online';
    if (app.net.state === 'cut') mode = 'offline';
    else if (app.net.busy) mode = 'syncing';
    else if (app.net.drop) mode = 'drop';
    else if (app.net.lag) mode = 'lag';
    var glyph = { online: '⇄', offline: '✕', syncing: '↻', drop: '⇢', lag: '≈' }[mode];
    return h(doc, 'div', {
      class: 'wire wire--' + mode,
      dataset: { role: 'wire', state: mode },
      attrs: { 'aria-label': 'Connection between the two laptops: ' + mode, role: 'img' }
    }, [
      h(doc, 'span', { class: 'wire__line', attrs: { 'aria-hidden': 'true' } }),
      h(doc, 'span', { class: 'wire__packet wire__packet--a', attrs: { 'aria-hidden': 'true' } }),
      h(doc, 'span', { class: 'wire__packet wire__packet--b', attrs: { 'aria-hidden': 'true' } }),
      h(doc, 'span', { class: 'wire__packet wire__packet--c', attrs: { 'aria-hidden': 'true' } }),
      h(doc, 'span', { class: 'wire__node', text: glyph, attrs: { 'aria-hidden': 'true' } })
    ]);
  }

  function renderLog(doc, app) {
    var entries = app.log;
    return h(doc, 'section', { class: 'log', attrs: { 'aria-label': 'Sync Log' } }, [
      h(doc, 'header', { class: 'log__head' }, [
        h(doc, 'h2', { class: 'log__title', text: 'Sync Log' }),
        h(doc, 'span', {
          class: 'pill pill--' + (app.inSync ? 'online' : 'pending'),
          dataset: { role: 'log-state' },
          text: app.inSync ? 'boards identical' : 'changes pending'
        }),
        h(doc, 'span', { class: 'log__hint', text: 'plain English' }),
        h(doc, 'button', {
          class: 'btn btn--ghost btn--sm',
          dataset: { action: 'clear-log' },
          attrs: { type: 'button' }
        }, 'Clear')
      ]),
      h(doc, 'ol', { class: 'log__list', dataset: { role: 'log-list' }, attrs: { 'aria-live': 'polite' } },
        entries.length
          ? entries.map(function (entry) {
              return h(doc, 'li', {
                class: 'log__item log__item--' + entry.tone,
                dataset: { role: 'log-item', tone: entry.tone }
              }, [
                h(doc, 'span', { class: 'log__time', text: entry.time }),
                h(doc, 'span', { class: 'log__text', text: entry.text })
              ]);
            })
          : [h(doc, 'li', { class: 'log__empty', text: 'Nothing yet. Edit a card while the wire is cut, then reconnect.' })])
    ]);
  }

  function inspectorRows(doc, rep) {
    var cards = Object.keys(rep.state.cards).sort().map(function (id) { return rep.state.cards[id]; });
    return h(doc, 'div', { class: 'insp__replica', dataset: { replicaId: rep.id } }, [
      h(doc, 'h3', { class: 'insp__name', text: rep.label }),
      h(doc, 'dl', { class: 'insp__facts' }, [
        h(doc, 'dt', { text: 'Lamport clock' }),
        h(doc, 'dd', { dataset: { role: 'insp-clock' }, text: String(rep.state.clock) }),
        h(doc, 'dt', { text: 'Records' }),
        h(doc, 'dd', { text: String(cards.length) + ' (' + E.visibleCards(rep.state).length + ' live, ' + (cards.length - E.visibleCards(rep.state).length) + ' tombstoned)' }),
        h(doc, 'dt', { text: 'localStorage key' }),
        h(doc, 'dd', { class: 'mono', text: rep.storageKey })
      ]),
      h(doc, 'ul', { class: 'insp__cards' }, cards.map(function (card) {
        return h(doc, 'li', { class: 'insp__card', dataset: { cardId: card.id } }, [
          h(doc, 'div', { class: 'insp__card-head' }, [
            h(doc, 'span', { class: 'mono insp__card-id', text: card.id }),
            card.deleted ? h(doc, 'span', { class: 'pill pill--tomb', text: 'tombstone' }) : null
          ]),
          h(doc, 'div', { class: 'insp__regs' }, [
            h(doc, 'span', { class: 'insp__reg', text: 'title “' + card.title.v + '” @' + card.title.c + '/' + card.title.r }),
            h(doc, 'span', { class: 'insp__reg', text: 'column ' + card.column.v + ' @' + card.column.c + '/' + card.column.r }),
            h(doc, 'span', {
              class: 'insp__reg',
              text: 'votes ' + (E.votersFor(card).join(', ') || 'none') + ' · ' + Object.keys(card.votes).sort().map(function (voter) {
                var reg = card.votes[voter];
                return voter + ':' + reg.v + '@' + reg.c + '/' + reg.r;
              }).join(' ')
            }),
            card.alts && card.alts.title.length
              ? h(doc, 'span', { class: 'insp__reg insp__reg--alt', text: 'superseded titles: ' + card.alts.title.slice(0, 3).map(function (alt) { return '“' + alt.v + '” @' + alt.c + '/' + alt.r; }).join(' · ') })
              : null
          ])
        ]);
      }))
    ]);
  }

  function renderInspector(doc, app) {
    return h(doc, 'aside', {
      class: 'inspector' + (app.inspector ? ' inspector--open' : ''),
      dataset: { role: 'inspector' },
      attrs: { 'aria-label': 'Technical Inspector', 'aria-hidden': app.inspector ? 'false' : 'true' }
    }, [
      h(doc, 'header', { class: 'insp__head' }, [
        h(doc, 'div', {}, [
          h(doc, 'h2', { class: 'insp__title', text: 'Technical Inspector' }),
          h(doc, 'p', { class: 'insp__sub', text: 'Per-field LWW · tombstones · per-voter vote sets · stamps read counter/replica' })
        ]),
        h(doc, 'button', {
          class: 'btn btn--ghost btn--sm',
          dataset: { action: 'toggle-inspector' },
          attrs: { type: 'button', 'aria-label': 'Close the Inspector' }
        }, 'Close')
      ]),
      h(doc, 'div', { class: 'insp__body' }, [
        inspectorRows(doc, app.replicas.alice),
        inspectorRows(doc, app.replicas.bob)
      ]),
      h(doc, 'footer', { class: 'insp__foot' }, [
        h(doc, 'p', { class: 'insp__note', text: 'Stamps read as counter/replica. A losing write is kept as “superseded”, never thrown away.' }),
        h(doc, 'button', {
          class: 'btn btn--danger btn--sm',
          dataset: { action: 'reset-boards' },
          attrs: { type: 'button' }
        }, 'Reset both boards')
      ])
    ]);
  }

  function renderControls(doc, app) {
    var offline = app.net.state === 'cut';
    var fuzz = app.fuzz;
    var fuzzText = 'Not run yet';
    if (fuzz.status === 'running') fuzzText = 'Running… ' + fuzz.round + '/' + fuzz.rounds;
    else if (fuzz.status === 'done') fuzzText = fuzz.result.rounds + '/' + fuzz.result.rounds + ' rounds · ' + (fuzz.result.ok ? 'boards identical' : fuzz.result.failures.length + ' failures');
    else if (fuzz.status === 'error') fuzzText = 'Suite error: ' + fuzz.error;

    return h(doc, 'section', { class: 'controls', attrs: { 'aria-label': 'Connection and test controls' } }, [
      h(doc, 'button', {
        class: 'btn ' + (offline ? 'btn--primary' : 'btn--danger'),
        dataset: { action: 'toggle-connection' },
        attrs: { type: 'button' }
      }, offline ? 'Reconnect' : 'Cut connection'),
      h(doc, 'button', {
        class: 'btn btn--toggle' + (app.net.lag ? ' is-on' : ''),
        dataset: { action: 'toggle-lag' },
        attrs: { type: 'button', 'aria-pressed': app.net.lag ? 'true' : 'false' }
      }, 'Simulate lag'),
      h(doc, 'button', {
        class: 'btn btn--toggle' + (app.net.drop ? ' is-on' : ''),
        dataset: { action: 'toggle-drop' },
        attrs: { type: 'button', 'aria-pressed': app.net.drop ? 'true' : 'false' }
      }, 'Drop packets'),
      h(doc, 'span', { class: 'controls__sep', attrs: { 'aria-hidden': 'true' } }),
      h(doc, 'button', {
        class: 'btn btn--tonal',
        dataset: { action: 'run-fuzz' },
        attrs: { type: 'button', 'aria-label': 'Run 500 fuzz tests' }
      }, 'Run 500 fuzz tests'),
      h(doc, 'span', {
        class: 'fuzz-status fuzz-status--' + fuzz.status,
        dataset: { role: 'fuzz-status' },
        attrs: { 'aria-live': 'polite' }
      }, fuzzText),
      h(doc, 'span', { class: 'controls__spacer', attrs: { 'aria-hidden': 'true' } }),
      h(doc, 'span', {
        class: 'counter',
        dataset: { role: 'sync-counter' },
        text: app.net.delivered + (app.net.delivered === 1 ? ' sync' : ' syncs') +
          (app.net.lastSyncAt ? ' · last ' + clockTime(app.net.lastSyncAt) : '') +
          (app.net.dropped ? ' · ' + app.net.dropped + ' dropped' : '')
      })
    ]);
  }

  function renderAppbar(doc, app) {
    var wireLabel = app.net.state === 'cut'
      ? 'Wire cut'
      : app.net.busy
        ? 'Syncing…'
        : app.net.drop
          ? 'Wire lossy'
          : app.net.lag
            ? 'Wire lagging'
            : 'Wire connected';
    return h(doc, 'header', { class: 'appbar' }, [
      h(doc, 'div', { class: 'brand' }, [
        h(doc, 'span', { class: 'brand__mark', attrs: { 'aria-hidden': 'true' } }, [
          h(doc, 'span', { class: 'brand__mark-a' }),
          h(doc, 'span', { class: 'brand__mark-b' })
        ]),
        h(doc, 'div', { class: 'brand__text' }, [
          h(doc, 'h1', { class: 'brand__title', text: 'Offline Team Board' }),
          h(doc, 'p', { class: 'brand__sub', text: 'Two laptops, one board — merges itself without a server' })
        ])
      ]),
      h(doc, 'div', { class: 'appbar__actions' }, [
        h(doc, 'span', {
          class: 'pill pill--' + (app.net.state === 'cut' ? 'offline' : app.inSync ? 'online' : 'pending'),
          dataset: { role: 'wire-status' },
          text: wireLabel
        }),
        h(doc, 'button', {
          class: 'btn btn--primary',
          dataset: { action: 'run-demo' },
          attrs: { type: 'button' }
        }, app.demo.status === 'running' ? 'Demo running…' : 'Watch Conflict Demo'),
        h(doc, 'button', {
          class: 'btn btn--ghost' + (app.inspector ? ' is-on' : ''),
          dataset: { action: 'toggle-inspector' },
          attrs: { type: 'button', 'aria-expanded': app.inspector ? 'true' : 'false' }
        }, 'Inspector')
      ])
    ]);
  }

  function renderToasts(doc, app) {
    return h(doc, 'div', { class: 'toasts', dataset: { role: 'toasts' }, attrs: { 'aria-live': 'polite' } },
      app.toasts.map(function (toast) {
        return h(doc, 'div', { class: 'toast toast--' + toast.tone, dataset: { toastId: String(toast.id) } }, [
          h(doc, 'span', { class: 'toast__text', text: toast.text }),
          h(doc, 'button', {
            class: 'toast__close',
            dataset: { action: 'dismiss-toast', toastId: String(toast.id) },
            attrs: { type: 'button', 'aria-label': 'Dismiss message' }
          }, '✕')
        ]);
      }));
  }

  function render(doc, app) {
    return h(doc, 'div', { class: 'app', dataset: { inSync: app.inSync ? 'yes' : 'no' } }, [
      renderAppbar(doc, app),
      renderControls(doc, app),
      h(doc, 'main', { class: 'stage', attrs: { 'aria-label': 'Boards' } }, [
        renderBoard(doc, app, 'alice'),
        renderWire(doc, app),
        renderBoard(doc, app, 'bob')
      ]),
      renderLog(doc, app),
      renderInspector(doc, app),
      renderToasts(doc, app)
    ]);
  }

  TB.ui = { h: h, render: render, initials: initials, renderCard: renderCard };
  if (typeof module === 'object' && module.exports) module.exports = TB.ui;
})(typeof window !== 'undefined' ? window : globalThis);
