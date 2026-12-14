// Nested-scroller classification for the layout probe (R-LAY-03, AC-LAY-03.2).
//
// One implementation, imported by both the application shell (`src/main.js`
// fills `nestedVerticalScrollers` / `nestedHorizontalScrollers` /
// `overflowElements` from it) and the deliberately broken fixture page the
// browser harness serves from `tests/fixtures/broken-scroller.html`. The
// criterion requires the *same* code to report a nested scroller on that page,
// so the measurement cannot be vacuous while the app reports zero.
//
// Definition (R-LAY-03): a nested scroller is any element other than
// `document.scrollingElement` whose computed `overflow-y` (or `overflow-x`) is
// `auto` or `scroll` and whose `scrollHeight` (`scrollWidth`) exceeds
// `clientHeight` (`clientWidth`) by more than 1 px.

const SCROLLING_OVERFLOW = new Set(['auto', 'scroll']);

/** Which axes of `element` are scrolling a nested overflow. */
export function classifyScroller(element) {
  const style = window.getComputedStyle(element);
  const vertical =
    SCROLLING_OVERFLOW.has(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
  const horizontal =
    SCROLLING_OVERFLOW.has(style.overflowX) && element.scrollWidth > element.clientWidth + 1;
  return { vertical, horizontal };
}

/** A JSON-serialisable name for an offending element, never its text. */
export function describeElement(element) {
  return {
    tag: element.tagName.toLowerCase(),
    id: element.id || null,
    className: typeof element.className === 'string' ? element.className : null,
  };
}

/**
 * Every nested scroller under `root`, split by axis.
 *
 * `document.scrollingElement` is the page's own scroller and is skipped: the
 * contract allows the page to scroll, never an element inside it.
 */
export function collectNestedScrollers(root) {
  const vertical = [];
  const horizontal = [];
  for (const element of root.querySelectorAll('*')) {
    if (element === document.scrollingElement) {
      continue;
    }
    const found = classifyScroller(element);
    if (found.vertical) {
      vertical.push(describeElement(element));
    }
    if (found.horizontal) {
      horizontal.push(describeElement(element));
    }
  }
  return { vertical, horizontal };
}
