'use strict';

// One visit per externally confirmed event, never a speculative action.
// The caller marks discontinuities with gap() and starts a new book when
// identifiers or their meaning change. A forecast grants no input authority.
function createTransitionBook() {
  const size = 64;
  // Prefix 0 is reserved for one-event histories. A pair always gets its
  // own row. At most 4,160 rows of 64 saturating counters, allocated lazily.
  const rows = new Array((size + 1) * size).fill(null);
  const key = (a, b) => a * size + b - 1;
  let previous = 0, current = 0, pending = null;

  function learn(a, b, id) {
    const index = key(a, b);
    const row = rows[index] ??= new Uint32Array(size);
    if (row[id - 1] < 0xffffffff) row[id - 1]++;
  }

  function visit(id) {
    if (!Number.isInteger(id) || id < 1 || id > size) throw new RangeError('invalid-transition-id');

    // Score only the prediction committed before this observation. Even
    // self-transitions cannot retroactively earn credit for the current id.
    const expected = pending;
    const verdict = expected === null ? 'none' : expected === id ? 'hit' : 'miss';
    if (current) {
      learn(0, current, id);
      if (previous) learn(previous, current, id);
    }
    previous = current;
    current = id;

    // Once two events are available, require evidence for that exact pair.
    // Never back off to a shorter context, even for an unseen pair. A known
    // pair may disambiguate a branching one-event history.
    const row = rows[key(previous, current)];
    let support = 0, kinds = 0, candidate = null;
    if (row) {
      for (let i = 0; i < size; i++) {
        if (!row[i]) continue;
        kinds++;
        candidate = i + 1;
        support = Math.max(support, row[i]);
      }
    }
    // A single contradiction vetoes this context for the book's lifetime.
    // The largest observed count remains available for diagnostics.
    pending = kinds === 1 && support >= 2 ? candidate : null;
    const order = pending === null ? 0 : previous ? 2 : 1;
    return Object.freeze({expected, verdict, next: pending, support, order});
  }

  function gap() {
    previous = current = 0;
    pending = null;
  }
  return Object.freeze({visit, gap});
}

if (typeof module !== 'undefined' && module && module.exports) module.exports = {createTransitionBook};
