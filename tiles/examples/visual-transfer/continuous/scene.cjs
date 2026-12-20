'use strict';

// Only the view configuration is chosen on the host. The game and its RNG
// live in a single, private browser closure. There is no board or move API.
function make(variant, seed) {
  const views = {
    A: [7, 194, 142, 84, ['#ff526d', '#43daff', '#d6ff3e', '#c28aff', '#ffb343']],
    B: [7, 304, 164, 76, ['#64f4bf', '#ff853e', '#659fff', '#ff67ce', '#ffe845']],
    C: [8, 112, 124, 78, ['#bb89ff', '#e2ff54', '#ff5959', '#30e5ec', '#ffad45']],
  };
  if (!['A', 'B', 'C'].includes(variant)) throw new RangeError('Unknown view');
  if (!Number.isSafeInteger(seed)) throw new TypeError('Expected an integer seed');
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Chroma</title>
<style>
  body{margin:0;background:#080808;overflow:hidden;cursor:none;user-select:none}
  canvas{display:block}
</style>
<canvas width="1000" height="850"></canvas>
<script>(${play.toString()})(${JSON.stringify(views[variant])},${seed >>> 0})</script></html>`;
}

function play(view, state) {
  'use strict';
  const [n, left, top, width, palette] = view;
  const canvas = document.querySelector('canvas');
  const g = canvas.getContext('2d', { alpha: false });
  const pitch = width + 4;
  const extent = n * pitch - 4;
  const x = i => left + (i % n) * pitch + width / 2;
  const y = i => top + Math.floor(i / n) * pitch + width / 2;
  const random = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };

  // Refill streams depend only on the initial seed and column. A draw in
  // one column never consumes a tile from another column or the deal stream.
  const refill = Array.from({length: n}, (_, c) => {
    let s = ((state + Math.imul(c + 1, 0x9e3779b9)) >>> 0) || 1;
    return () => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return Math.floor((s >>> 0) * 5 / 4294967296);
    };
  });

  // Overlapping triples give the union of all runs, including crossings.
  function matches(tiles) {
    const hits = new Set();
    for (let i = 0; i < tiles.length; i++) {
      if (i % n >= 2 && tiles[i] === tiles[i - 1] && tiles[i] === tiles[i - 2])
        hits.add(i).add(i - 1).add(i - 2);
      if (i >= 2 * n && tiles[i] === tiles[i - n] && tiles[i] === tiles[i - 2 * n])
        hits.add(i).add(i - n).add(i - 2 * n);
    }
    return hits;
  }

  function exchange(tiles, a, b) {
    const moved = tiles.slice();
    [moved[a], moved[b]] = [moved[b], moved[a]];
    return moved;
  }

  function playable(tiles) {
    for (let i = 0; i < tiles.length; i++) {
      if (i % n < n - 1 && matches(exchange(tiles, i, i + 1)).size) return true;
      if (i + n < tiles.length && matches(exchange(tiles, i, i + n)).size) return true;
    }
    return false;
  }

  function deal() {
    for (;;) {
      const tiles = [];
      for (let i = 0; i < n * n; i++) {
        const choices = [0, 1, 2, 3, 4].filter(c =>
          !(i % n >= 2 && tiles[i - 1] === c && tiles[i - 2] === c) &&
          !(i >= 2 * n && tiles[i - n] === c && tiles[i - 2 * n] === c));
        tiles.push(choices[Math.floor(random() * choices.length)]);
      }
      // Reject only a dead deal, continuing the same random stream.
      if (playable(tiles)) return tiles;
    }
  }

  let board = deal();
  let first = -1;
  let locked = false;
  let light = '#dddddd';
  let cursor = null;
  const marks = 'KMPTW';
  const shapes = (n === 7 ? [
    'M-21 0a21 21 0 1 0 42 0a21 21 0 1 0 -42 0',
    'M0 -26L26 0L0 26L-26 0Z',
    'M-19 -19H19V19H-19Z',
    'M0 -25L25 20H-25Z',
    'M-9 -23H9V-9H23V9H9V23H-9V9H-23V-9H-9Z',
  ] : [
    'M-24 0L-12 -21H12L24 0L12 21H-12Z',
    'M0 -26L8 -11L25 -8L13 5L15 22L0 14L-15 22L-13 5L-25 -8L-8 -11Z',
    'M0 -12C-16 -32 -37 -7 -15 10L0 23L15 10C37 -7 16 -32 0 -12Z',
    'M-10 -10C-10 -29 10 -29 10 -10C29 -10 29 10 10 10C10 29 -10 29 -10 10C-29 10 -29 -10 -10 -10Z',
    'M-20 -7L-7 -20L0 -13L7 -20L20 -7L13 0L20 7L7 20L0 13L-7 20L-20 7L-13 0Z',
  ]).map(path => new Path2D(path));

  function piece(kind, cx, cy) {
    if (kind < 0) return;
    g.save();
    g.translate(cx, cy);
    g.fillStyle = palette[kind];
    g.font = 'bold 18px Arial, sans-serif';
    g.fillText(marks[kind], 13 - width / 2, 16 - width / 2);
    g.scale(width / 84, width / 84);
    g.fill(shapes[kind]);
    g.restore();
  }

  function draw(second = -1, fraction = 0, drops = null) {
    g.fillStyle = '#080808';
    g.fillRect(0, 0, 1000, 850);
    g.fillStyle = light;
    g.fillRect(30, 30, 20, 20);
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.font = 'italic 900 30px Arial, sans-serif';
    g.fillStyle = '#fafafa';
    g.fillText('CHROMA', 65, 42);
    g.fillStyle = '#d6ff3e';
    g.save();
    g.transform(1, 0, -0.4, 1, 0, 0);
    for (let i = 0; i < 5; i++) g.fillRect(912 + 14 * i, 29, 8, 22);
    g.restore();
    g.fillStyle = '#404040';
    g.fillRect(30, 76, 940, 1);
    g.textAlign = 'center';
    g.font = 'bold 23px Arial, sans-serif';
    g.fillStyle = '#fafafa';
    for (let k = 0; k < n; k++) {
      const row = 'ABCDEFGH'[k];
      g.fillText(row, left - 26, y(k * n) + 1);
      g.fillText(row, left + extent + 26, y(k * n) + 1);
      g.fillText(String(k + 1), x(k), top - 22);
      g.fillText(String(k + 1), x(k), top + extent + 24);
    }
    for (let i = 0; i < board.length; i++) {
      const l = x(i) - width / 2, t = y(i) - width / 2;
      g.fillStyle = '#242424';
      g.fillRect(l, t, width, width);
      if (i === first && !locked) {
        g.strokeStyle = '#ffb343';
        g.lineWidth = 3;
        g.strokeRect(l + 1.5, t + 1.5, width - 3, width - 3);
      }
      if (!drops && (second < 0 || (i !== first && i !== second))) piece(board[i], x(i), y(i));
    }
    if (drops) {
      g.save();
      g.beginPath();
      g.rect(left, top, extent, extent);
      g.clip();
      for (let i = 0; i < board.length; i++) {
        piece(board[i], x(i), y(i) - pitch * drops[i] * (1 - fraction));
      }
      g.restore();
    }
    if (second >= 0) {
      const dx = x(second) - x(first), dy = y(second) - y(first);
      const arc = 12 * Math.sin(Math.PI * fraction) / pitch;
      const tx = dx * fraction - dy * arc, ty = dy * fraction + dx * arc;
      piece(board[first], x(first) + tx, y(first) + ty);
      piece(board[second], x(second) - tx, y(second) - ty);
    }
    if (cursor) {
      g.save();
      g.translate(cursor.x, cursor.y);
      g.strokeStyle = '#080808';
      g.lineWidth = 3;
      g.lineJoin = 'round';
      g.fillStyle = '#ffffff';
      const arrow = new Path2D('M0 0L2 24L8 18L13 28L18 25L13 15L22 14Z');
      g.stroke(arrow);
      g.fill(arrow);
      g.restore();
    }
  }

  function tileAt(event) {
    const dx = event.offsetX - left, dy = event.offsetY - top;
    if (dx < 0 || dy < 0 || dx >= extent || dy >= extent) return -1;
    if (dx % pitch >= width || dy % pitch >= width) return -1;
    return Math.floor(dy / pitch) * n + Math.floor(dx / pitch);
  }

  canvas.addEventListener('mousemove', event => {
    if (!event.isTrusted || locked || event.buttons) return;
    cursor = { x: event.offsetX, y: event.offsetY };
    draw();
  });
  for (const type of ['mouseleave', 'mousedown']) {
    canvas.addEventListener(type, event => {
      if (!event.isTrusted || locked) return;
      cursor = null;
      draw();
    });
  }
  function ready(success) {
    first = -1;
    locked = false;
    cursor = null;
    light = success ? '#44eecc' : '#ff4985';
    draw();
  }

  function animate(duration, paint, done) {
    light = '#555555';
    const start = performance.now();
    function tick() {
      const t = (performance.now() - start) / duration;
      if (t >= 1) return done();
      paint(t);
      requestAnimationFrame(tick);
    }
    paint(0);
    requestAnimationFrame(tick);
  }

  function fall() {
    const drops = new Array(board.length);
    for (let c = 0; c < n; c++) {
      // Compact in place, preserving order. New pieces enter bottom first.
      let dest = n - 1;
      for (let src = n - 1; src >= 0; src--) {
        const kind = board[src * n + c];
        if (kind < 0) continue;
        board[dest * n + c] = kind;
        drops[dest * n + c] = dest - src;
        dest--;
      }
      const missing = dest + 1;
      for (; dest >= 0; dest--) {
        board[dest * n + c] = refill[c]();
        drops[dest * n + c] = missing;
      }
    }
    animate(220, t => draw(-1, t * t, drops), () => {
      const hits = matches(board);
      if (hits.size) return clear(hits);
      if (playable(board)) return ready(true);
      // A dead board is visible while locked. Redeal without resetting RNG.
      draw();
      setTimeout(() => { board = deal(); ready(true); }, 440);
    });
  }

  function clear(hits) {
    for (const i of hits) board[i] = -1;
    light = '#d6ff3e';
    draw();
    // Every cascade exposes an intact, cursor-free frame before gravity.
    requestAnimationFrame(() => setTimeout(fall, 440));
  }

  canvas.addEventListener('click', event => {
    if (!event.isTrusted || locked || event.button !== 0) return;
    cursor = null;
    const second = tileAt(event);
    if (first < 0 && second >= 0) {
      first = second;
      light = '#ffb343';
      draw();
      return;
    }
    if (first < 0 || second < 0 ||
        Math.abs(x(first) - x(second)) + Math.abs(y(first) - y(second)) !== pitch) {
      return ready(false);
    }
    locked = true;
    const ease = t => t * t * (3 - 2 * t);
    animate(200, t => draw(second, ease(t)), () => {
      const moved = exchange(board, first, second);
      const hits = matches(moved);
      if (!hits.size) {
        return animate(200, t => draw(second, 1 - ease(t)), () => ready(false));
      }
      first = -1;
      board = moved;
      clear(hits);
    });
  });
  draw();
}

module.exports = { make };
