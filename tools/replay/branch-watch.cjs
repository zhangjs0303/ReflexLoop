'use strict';

// Observe confirmed screen-sequence events in order. A branch is evidence
// against relying on this pair alone. Absence of a branch grants no action.
function createBranchWatch() {
  const size = 64;
  // At most one row and one frozen contradiction per ordered pair. Do not
  // retain the input event, its screenshots, or an unbounded visit history.
  const rows = new Array(size * size).fill(null);
  const key = (a, b) => (a - 1) * size + b - 1;
  let left = null, right = null, lastIndex = 0, lastMs = -1;

  function reset() {
    rows.fill(null);
    left = right = null;
    lastIndex = 0;
    lastMs = -1;
  }

  function peek() {
    return left === null ? null : rows[key(left, right)]?.conflict ?? null;
  }

  function observe(event) {
    if (!event || typeof event !== 'object' || Array.isArray(event))
      throw new TypeError('invalid-branch-event');
    // Read only the four scalar data fields. Predictions, verdicts, and
    // even optional getters on a caller's event cannot supply evidence.
    const field = name => Object.getOwnPropertyDescriptor(event, name)?.value;
    const index = field('index'), atMs = field('atMs'), id = field('id'), from = field('from');
    if (!Number.isSafeInteger(index) || index !== lastIndex + 1 ||
        !Number.isSafeInteger(atMs) || atMs <= lastMs ||
        !Number.isInteger(id) || id < 1 || id > size ||
        (from !== null && from !== right))
      throw new RangeError('invalid-branch-event');

    let found = null;
    // A null source marks a discontinuity *before* this event. Preserve
    // earlier complete triples but never complete a triple across the gap.
    if (from !== null && left !== null) {
      const slot = key(left, right);
      const row = rows[slot];
      if (!row) {
        rows[slot] = {prior:id, priorIndex:index, priorMs:atMs, repetitions:1, conflict:null};
      } else if (!row.conflict) {
        if (row.prior === id) {
          row.priorIndex = index;
          row.priorMs = atMs;
          row.repetitions++;
        } else {
          found = Object.freeze({a:left, b:right, prior:row.prior, actual:id,
            priorIndex:row.priorIndex, index, priorMs:row.priorMs, atMs, repetitions:row.repetitions});
          row.conflict = found;
        }
      }
    }
    left = from;
    right = id;
    lastIndex = index;
    lastMs = atMs;
    return found;
  }

  return Object.freeze({observe, peek, reset});
}

if (typeof module !== 'undefined' && module && module.exports) module.exports = {createBranchWatch};
