// A verified transition provides a candidate for the host to consider.
// Changes alone cannot identify all prerequisites of an action.
(function (root, create) {
  'use strict';
  const api = create();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.EpisodePattern = api;
})(globalThis, () => {
  'use strict';
  const compiled = new WeakSet();
  const frozen = rows => Object.freeze(rows.map(row => Object.freeze(row)));
  const abstain = reason => Object.freeze({status: 'abstain', reason});
  function check(valid, message) {
    if (!valid) throw new TypeError(message);
  }
  function own(record, key) {
    const slot = record && Object.getOwnPropertyDescriptor(record, key);
    check(slot && Object.hasOwn(slot, 'value'), 'Missing or indirect input');
    return slot.value;
  }
  function name(value) {
    check(typeof value === 'string' && value.length > 0 && value.length <= 128 &&
      value.trim() === value && !/[\x00-\x1f\x7f]/u.test(value), 'Expected a short identifier');
    return value;
  }
  function list(input, min, max, read) {
    check(Array.isArray(input), 'Expected a list');
    const length = own(input, 'length');
    check(length >= min && length <= max, 'List out of bounds');
    return Array.from({length}, (_, i) => read(own(input, i)));
  }
  function grid(input) {
    const rows = list(input, 1, 64, row => list(row, 1, 64, value => {
      check(value === null || Number.isSafeInteger(value), 'Expected an integer token or null');
      return value === 0 ? 0 : value;
    }));
    check(rows.every(row => row.length === rows[0].length), 'Ragged grid');
    return rows;
  }

  // Anchor all positions at the first click. Only classes, offsets and the
  // supplied identifiers survive. No row count, absolute location or palette.
  function compile(episode, options) {
    const scope = name(own(options, 'scope'));
    const id = name(own(episode, 'id'));
    check(own(episode, 'verified') === true, 'A verified transition is required');
    const pre = grid(own(episode, 'before')), post = grid(own(episode, 'after'));
    const h = pre.length, w = pre[0].length;
    check(h === post.length && w === post[0].length, 'Grid sizes differ');
    const support = new Set();
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++)
      if (pre[r][c] !== post[r][c]) support.add(r * w + c);
    check(support.size, 'No observed change');
    const points = list(own(episode, 'clicks'), 1, 32, point => {
      const [r, c] = list(point, 2, 2, x => x);
      check(Number.isInteger(r) && r >= 0 && r < h && Number.isInteger(c) && c >= 0 && c < w,
        'Invalid click');
      support.add(r * w + c);
      return [r || 0, c || 0];
    });
    check(support.size <= 64, 'Too many changed or clicked cells');
    const [r0, c0] = points[0];
    const clicks = frozen(points.map(([r, c]) => [r - r0, c - c0]));
    const positions = [...support].sort((a, b) => a - b).map(i => [Math.floor(i / w), i % w]);
    const classes = new Map([[null, null]]);
    for (const [r, c] of positions) {
      const token = pre[r][c];
      if (!classes.has(token)) classes.set(token, classes.size - 1);
    }
    const cells = frozen(positions.map(([r, c]) => {
      // An unseen token has no unique value under a new palette.
      check(classes.has(post[r][c]), 'Unbound output token');
      return [r - r0, c - c0, classes.get(pre[r][c]), classes.get(post[r][c])];
    }));
    const pattern = Object.freeze({id, scope, clicks, cells});
    compiled.add(pattern);
    return pattern;
  }

  function flag(options, key) {
    if (!Object.hasOwn(options, key)) return false;
    const value = own(options, key);
    check(typeof value === 'boolean', 'Expected boolean transform option');
    return value;
  }
  function* variants(pattern, rotations, reflections) {
    for (const mirror of reflections ? [1, -1] : [1]) {
      for (let turn = 0; turn < (rotations ? 4 : 1); ++turn) {
        function transform([r, c, ...rest]) {
          c *= mirror;
          for (let i = 0; i < turn; ++i) [r, c] = [-c, r];
          return [r || 0, c || 0, ...rest];
        }
        const cells = pattern.cells.map(transform);
        const rows = cells.map(cell => cell[0]), cols = cells.map(cell => cell[1]);
        yield {cells, clicks: pattern.clicks.map(transform),
          top: -Math.min(...rows), bottom: Math.max(...rows),
          left: -Math.min(...cols), right: Math.max(...cols)};
      }
    }
  }

  // Bind distinct observed classes to distinct nonempty live tokens, using
  // the very same binding for predicted outputs. Null always means empty.
  function match(view, variant, r, c) {
    const bind = new Map([[null, null]]), taken = new Set([null]);
    for (const [dr, dc, from] of variant.cells) {
      const token = view[r + dr][c + dc];
      if (bind.has(from)) {
        if (bind.get(from) !== token) return null;
      } else {
        if (taken.has(token)) return null;
        bind.set(from, token);
        taken.add(token);
      }
    }
    const clicks = variant.clicks.map(([dr, dc]) => [r + dr, c + dc]);
    const changes = [];
    for (const [dr, dc, from, to] of variant.cells)
      if (from !== to) changes.push([r + dr, c + dc, bind.get(to)]);
    // The input is shared, so a sorted sparse difference determines the
    // entire predicted grid. Distinct click orders remain distinct actions.
    changes.sort(([a, b], [x, y]) => a - x || b - y);
    return {key: JSON.stringify([clicks, changes]), clicks, changes};
  }

  function suggest(patterns, input, options) {
    let view, bank, scope, rotations, reflections;
    try {
      view = grid(input);
      scope = name(own(options, 'scope'));
      rotations = flag(options, 'rotations');
      reflections = flag(options, 'reflections');
      bank = list(patterns, 0, 64, pattern => {
        check(compiled.has(pattern), 'Expected an original compiled pattern');
        return pattern;
      });
    } catch { return abstain('invalid'); }
    let winner;
    const ids = new Set();
    for (const pattern of bank) {
      if (pattern.scope !== scope) continue;
      for (const variant of variants(pattern, rotations, reflections)) {
        // The support includes every clicked cell, so these bounds also
        // keep clicks inside the input rectangle, including after rotation.
        const h = view.length - variant.bottom, w = view[0].length - variant.right;
        for (let r = variant.top; r < h; ++r) for (let c = variant.left; c < w; ++c) {
          const hit = match(view, variant, r, c);
          if (!hit) continue;
          if (winner && winner.key !== hit.key) return abstain('ambiguous');
          winner = hit;
          ids.add(pattern.id);
        }
      }
    }
    if (!winner) return abstain('none');
    for (const [r, c, value] of winner.changes) view[r][c] = value;
    return Object.freeze({
      status: 'candidate', clicks: frozen(winner.clicks), after: frozen(view),
      ids: Object.freeze([...ids].sort())
    });
  }
  return Object.freeze({compile, suggest});
});
