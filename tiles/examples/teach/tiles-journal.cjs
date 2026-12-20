'use strict';

const { createHash } = require('node:crypto');

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const pictureChunks = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);

// Keep the original compressed pixels. Omit metadata (including comments,
// timestamps and paths) and anything after the PNG end marker.
function imageData(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33 || !signature.equals(bytes.subarray(0, 8)) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== 1000 || bytes.readUInt32BE(20) !== 850) {
    throw new TypeError('需要 1000 × 850 的 PNG 棋盘截图');
  }
  const parts = [signature];
  let pixels = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + length + 12;
    if (end > bytes.length) break;
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    if (pictureChunks.has(type)) parts.push(bytes.subarray(offset, end));
    if (type === 'IDAT' && length > 0) pixels = true;
    if (type === 'IEND') {
      if (pixels && length === 0) return Buffer.concat(parts).toString('base64');
      break;
    }
    offset = end;
  }
  throw new TypeError('PNG 截图不完整');
}

function integer(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError('记录数值超出范围');
  return value;
}

function traceData(trace, { known, source, status, action }) {
  if (!trace || typeof trace !== 'object' || Array.isArray(trace)) throw new TypeError('无效的查招记录');
  const { mode, checked, hit } = trace;
  integer(checked, 0, known);
  if (hit !== null) integer(hit, 1, known);
  if (!['manual', 'model', 'one', 'run', 'assist'].includes(mode) || (hit !== null && checked !== hit)) {
    throw new TypeError('无效的查招模式或命中序号');
  }
  // A match selects a candidate. It can still be rejected or cancelled
  // before a move is recorded, and need not result in a successful clear.
  if (source === 'local') {
    const interrupted = status === 'stopped' || status === 'unknown';
    const exhausted = status === 'miss' && checked === known;
    const valid = hit === null ? action === null && (interrupted || exhausted) : status !== 'miss';
    if (!valid || mode === 'manual' || mode === 'model' || status === 'unavailable') {
      throw new TypeError('本地查招记录与操作不符');
    }
  } else {
    const direct = mode === source && checked === 0;
    const fallback = source === 'model' && mode === 'assist' && checked === known;
    if (hit !== null || status === 'miss' || (!direct && !fallback)) {
      throw new TypeError('示范来源与查招记录不符');
    }
  }
  return { checked, hit, mode };
}

function motionData(motion) {
  if (!motion || typeof motion !== 'object' || Array.isArray(motion)) throw new TypeError('无效的提前移动记录');
  const { from, guess, point, gain, count, actual } = motion;
  // Only the estimated mean can lie between pixels.
  function position(pair, fractional = false) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new TypeError('需要一对屏幕坐标');
    return [1000, 850].map((limit, index) => {
      const value = pair[index];
      if (!fractional) return integer(value, 0, limit - 1);
      if (!Number.isFinite(value) || value < 0 || value >= limit) throw new RangeError('预测坐标超出画面');
      return value;
    });
  }
  if (!Number.isFinite(gain) || gain < 0 || gain > 1) throw new RangeError('提前移动比例超出范围');
  return {
    from: position(from), guess: position(guess, true), point: position(point), gain,
    count: integer(count, 1), actual: actual === null ? null : position(actual),
  };
}

function journalData(rows) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 60) throw new RangeError('需要 1 至 60 条记录');
  // A settled frame is often also the starting frame of the next move.
  const images = new Map();
  function frame(buffer) {
    const encoded = imageData(buffer);
    if (!images.has(encoded)) images.set(encoded, images.size);
    return images.get(encoded);
  }
  const entries = Array.from({ length: rows.length }, (_, i) => {
    const { board, round, source, status, action, cleared, added, known, elapsedMs, before, first, after, trace, motion } = rows[i];
    if (!['A', 'B', 'C'].includes(board) || !['manual', 'model', 'local'].includes(source) ||
        !['ok', 'failed', 'stopped', 'unavailable', 'miss', 'invalid', 'unknown'].includes(status)) {
      throw new TypeError('无效的棋盘、操作来源或结果');
    }
    if (action !== null && (!Array.isArray(action) || action.length !== 4)) throw new TypeError('需要两个格号');
    const move = action === null ? null : [0, 1, 2, 3].map(k => integer(action[k], 1, board === 'C' ? 8 : 7));
    const entry = {
      board, round: integer(round, 1), source, status, action: move,
      cleared: integer(cleared), added: integer(added, 0, 3), known: integer(known, 0, 3),
      elapsedMs: integer(elapsedMs), before: frame(before),
      first: first === null ? null : frame(first), after: after === null ? null : frame(after),
    };
    if (trace !== undefined) entry.trace = traceData(trace, entry);
    if (motion !== undefined) entry.motion = motionData(motion);
    return entry;
  });
  return { entries, images: [...images.keys()] };
}

function playJournal() {
  'use strict';
  const $ = id => document.getElementById(id);
  const { entries, images } = JSON.parse($('journal').textContent);
  $('journal').remove();
  const sources = { manual: '手动选格', model: '模型示范', local: '本地复用' };
  const results = {
    ok: '消除成功', failed: '未消除', stopped: '已停止', unavailable: '模型不可用',
    miss: '未找到招式', invalid: '动作无效', unknown: '结果未知',
  };
  const stages = ['before', 'first', 'after'];
  const serial = n => String(n).padStart(2, '0');
  const cell = (r, c) => String.fromCharCode(64 + r) + c;
  const pair = a => a ? cell(a[0], a[1]) + ' → ' + cell(a[2], a[3]) : '未选格';
  let index = 0;
  let phase = 'before';

  function explain(row) {
    const line = $('trace');
    line.replaceChildren();
    line.hidden = $('order').hidden = !row.trace;
    if (!row.trace) return;
    const { mode, checked, hit } = row.trace;
    if (mode === 'manual' || mode === 'model') {
      line.textContent = (mode === 'manual' ? '自己选格' : '主动请模型选格') + '，没查本地招式。';
      return;
    }
    line.append(({ one: '复用一手', run: '连续复用', assist: '带练' })[mode] + ' · ');
    if (hit !== null) {
      if (hit > 1) line.append(hit === 2 ? '第 1 招未命中，' : '前 ' + (hit - 1) + ' 招都未命中，');
      const match = document.createElement('strong');
      match.className = 'good';
      match.textContent = '第 ' + hit + ' 招命中';
      line.append(match);
    } else if (!row.known) {
      line.append('招式库为空');
    } else if (!checked) {
      line.append('没查本地招式');
    } else {
      line.append(checked === 1 ? '第 1 招未命中' : '查了 ' + checked + ' 招，都未命中');
    }
    if (checked && checked < row.known) line.append('，后面没查');
    if (row.source === 'model') line.append('，转到模型示范');
    line.append('。');
  }

  function explainMotion(motion) {
    const line = $('motion');
    line.replaceChildren();
    line.hidden = !motion;
    if (!motion) return;
    const { from, point, actual } = motion;
    const moved = from[0] !== point[0] || from[1] !== point[1];
    line.append(moved ? '消除时鼠标提前移动。' : '消除时鼠标没动。');
    if (!actual) {
      line.append('下一手第一格未确认。');
      return;
    }
    const distance = ([x, y]) => Math.sqrt((x - actual[0]) ** 2 + (y - actual[1]) ** 2);
    const start = distance(from), end = distance(point);
    line.append('落稳后距下一手第一格');
    if (start === end) {
      line.append('仍为 ' + Math.round(end) + ' 像素。');
      return;
    }
    // Show extra decimals only when rounding would hide the direction.
    let digits = 0;
    while (start.toFixed(digits) === end.toFixed(digits)) digits++;
    const change = document.createElement('strong');
    change.className = end < start ? 'good' : 'notice';
    change.textContent = start.toFixed(digits) + ' → ' + end.toFixed(digits) + ' 像素';
    line.append(' ', change, end < start ? '，更近。' : '，更远。');
  }

  // The overlay uses only the public view layout, never the board state.
  function mark(row) {
    const route = row.action !== null && phase === 'before';
    const motion = phase === 'first' && row.motion;
    const show = route || !!motion;
    $('marks').disabled = !show;
    $('overlay').toggleAttribute('hidden', !show || !$('marks').checked);
    $('route').toggleAttribute('hidden', !route);
    $('preparation').toggleAttribute('hidden', !motion);
    if (motion) {
      const { from, point, actual } = motion;
      $('markLabel').textContent = '标注 · 绿点为鼠标' + (actual ? '，粉圈为下一手' : '');
      for (const path of $('travel').children) path.setAttribute('d', 'M' + from + 'L' + point);
      $('position').setAttribute('transform', 'translate(' + point + ')');
      $('target').toggleAttribute('hidden', !actual);
      if (actual) $('target').setAttribute('transform', 'translate(' + actual + ')');
      return;
    }
    $('markLabel').textContent = '标出选格顺序';
    if (!route) return;
    const [left, top, size] = { A: [194, 142, 84], B: [304, 164, 76], C: [112, 124, 78] }[row.board];
    const [r, c, s, d] = row.action;
    const x = left + (size + 4) * (c - 1) + size / 2;
    const y = top + (size + 4) * (r - 1) + size / 2;
    const angle = Math.atan2(s - r, d - c) * 180 / Math.PI;
    const distance = Math.hypot(s - r, d - c) * (size + 4);
    $('route').setAttribute('transform', 'translate(' + x + ' ' + y + ') rotate(' + angle + ')');
    for (const id of ['from', 'to']) {
      const box = $(id);
      box.setAttribute('x', (id === 'to' ? distance : 0) - size / 2);
      box.setAttribute('y', -size / 2);
      box.setAttribute('width', size);
      box.setAttribute('height', size);
    }
    $('arrow').setAttribute('transform', 'translate(' + distance / 2 + ' 0)');
    $('arrow').setAttribute('visibility', distance ? 'visible' : 'hidden');
  }

  function view(name) {
    const row = entries[index];
    if (row[name] === null) return;
    phase = name;
    for (const key of stages) {
      $(key).disabled = row[key] === null;
      $(key).setAttribute('aria-pressed', key === phase);
      $(key).title = row[key] === null ? '这条记录没有此画面' : '';
    }
    $('screen').alt = row.board + ' 盘，第 ' + row.round + ' 局，' + $(name).textContent;
    $('screen').src = 'data:image/png;base64,' + images[row[name]];
    mark(row);
  }

  const buttons = entries.map((row, i) => {
    const item = document.createElement('button');
    item.onclick = () => select(i);
    const who = row.trace?.hit ? '本地第 ' + row.trace.hit + ' 招' : sources[row.source];
    for (const value of [serial(i + 1), row.board, who, pair(row.action),
      row.status === 'ok' ? '消除 ' + row.cleared : results[row.status]]) {
      const part = document.createElement('span');
      part.textContent = value;
      item.append(part);
    }
    $('history').append(item);
    return item;
  });

  function select(i) {
    const row = entries[i];
    if (!row) return;
    buttons[index].removeAttribute('aria-current');
    index = i;
    const current = buttons[i];
    current.setAttribute('aria-current', 'step');
    const list = $('history');
    const y = current.offsetTop;
    if (y < list.scrollTop) list.scrollTop = y;
    if (y + current.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = y + current.offsetHeight - list.clientHeight;
    }
    if (list.contains(document.activeElement)) current.focus({ preventScroll: true });
    const uncertain = row.status === 'unknown' || row.status === 'stopped';
    $('counter').textContent = serial(i + 1) + ' / ' + serial(entries.length);
    $('board').textContent = row.board + ' 盘 · 第 ' + row.round + ' 局';
    $('source').textContent = sources[row.source];
    $('action').textContent = pair(row.action);
    explain(row);
    explainMotion(row.motion);
    $('status').textContent = results[row.status];
    $('status').className = row.status === 'ok' ? 'good' : 'notice';
    $('warning').hidden = !uncertain;
    $('cleared').textContent = uncertain ? '—' : row.cleared;
    $('added').textContent = uncertain ? '—' : '+' + row.added;
    $('known').textContent = row.known;
    $('elapsed').textContent = row.elapsedMs.toLocaleString('zh-CN');
    $('prev').disabled = i === 0;
    $('next').disabled = i === entries.length - 1;
    view('before');
  }

  $('prev').onclick = () => select(index - 1);
  $('next').onclick = () => select(index + 1);
  $('marks').onchange = () => mark(entries[index]);
  for (const name of stages) $(name).onclick = () => view(name);
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'ArrowLeft') select(index - 1);
    else if (e.key === 'ArrowRight') select(index + 1);
    else if (/^[123]$/.test(e.key)) view(stages[Number(e.key) - 1]);
    else return;
    e.preventDefault();
  });
  select(0);
}

function renderJournal(rows) {
  const data = JSON.stringify(journalData(rows)).replace(/</g, '\\u003c');
  const viewer = '(' + playJournal.toString().replace(/\r\n?/g, '\n') + ')();';
  const hash = createHash('sha256').update(viewer).digest('base64');
  return `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; img-src data:; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ReflexLoop · 三消练习回放</title>
<style>
:root{color-scheme:dark;--ink:#0a0a0a;--paper:#f7f7f2;--green:#d6ff3e;--pink:#ff88c5;--soft:#b9b9b2;--line:#393935;--edge:#72726c;--mono:'SFMono-Regular',Consolas,monospace}
*{box-sizing:border-box}
body{margin:0 auto;width:min(93%,1320px);background:var(--ink);color:var(--paper);font:1rem/1.5 'Helvetica Neue','PingFang SC','Microsoft YaHei',sans-serif}
header,footer,.bar,nav,.brand,.info{display:flex;align-items:center;justify-content:space-between;gap:12px}
header{padding:16px 0;border-bottom:1px solid var(--line)}
.brand{font-weight:800;font-size:1.44rem;letter-spacing:-.9px}
.brand i{width:30px;height:20px;transform:skewX(-18deg);background:repeating-linear-gradient(90deg,var(--green) 0 7px,transparent 7px 11px);margin-left:3px}
h1,h2,p,dl,dd,figure{margin:0}
h1{font-size:1rem;letter-spacing:.5px;border-left:1px solid var(--edge);padding-left:12px}
h2{font-size:1rem}
.good,#board,#source{color:var(--green)}
.notice,#warning{color:var(--pink)}
header>span,.bar,nav,footer,dt,.note,label{font-size:.8125rem;color:var(--soft)}
main{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(375px,1fr);gap:clamp(24px,4vw,60px);padding:20px 0;align-items:start}
section,aside{min-width:0}
figure{position:relative;aspect-ratio:1000/850;background:#080808;outline:1px solid var(--line);margin:12px 1px}
img,svg{display:block;width:100%;height:100%}
svg{position:absolute;inset:0;pointer-events:none}
[hidden]{display:none!important}
label{cursor:pointer;display:flex;align-items:center;gap:6px}
#board{white-space:nowrap}
#markLabel{text-wrap:balance}
input{margin:0;accent-color:var(--green);width:16px;height:16px}
button{appearance:none;border-radius:0;border:1px solid var(--edge);padding:8px 14px;min-height:40px;line-height:1.5;font-family:inherit;font-size:.875rem;font-weight:600;background:transparent;color:var(--paper);cursor:pointer}
button:hover:enabled{border-color:var(--green);color:var(--green)}
button:disabled{opacity:.48;cursor:default}
button:focus-visible,input:focus-visible{outline:3px solid var(--pink);outline-offset:2px}
nav{justify-content:flex-start;gap:6px}
nav button[aria-pressed=true],nav button[aria-pressed=true]:hover{background:var(--green);border-color:var(--green);color:var(--ink)}
nav span{margin-left:auto}
.info{padding-top:8px}
#source,#status{font-size:.94rem;font-weight:650}
#action{font:700 clamp(2.2rem,3.6vw,3.45rem)/1.3 var(--mono);letter-spacing:-.05em;margin:8px 0 14px}
#trace,#motion{font-size:.875rem;color:var(--soft);margin:-4px 0 10px;text-wrap:balance}
#trace strong,#motion strong{white-space:nowrap}
#warning{font-size:.875rem;margin-bottom:12px}
dl{display:flex;gap:12px;justify-content:space-between;flex-wrap:wrap;border-block:1px solid var(--line);padding:12px 0}
dd,#counter{font:600 1.32rem/1.5 var(--mono);letter-spacing:-.04em}
#counter{font-size:.94rem}
.note{margin:10px 0 20px;line-height:1.65}
#history{position:relative;max-height:clamp(126px,calc(100svh - 490px),378px);max-height:round(down,clamp(126px,calc(100svh - 490px),378px),42px);overflow:auto;margin:10px 0 14px;scrollbar-color:var(--edge) var(--ink)}
#history button{width:100%;min-height:42px;display:grid;align-items:center;grid-template-columns:9% 8% 24% 30% 29%;text-align:left;border:none;border-bottom:1px solid var(--line);padding:8px 10px;font-weight:450;font-size:.84rem}
#history button:hover{background:var(--line)}
#history button[aria-current]{background:var(--paper);color:var(--ink);font-weight:700;box-shadow:inset 4px 0 var(--green)}
#history button:focus-visible{outline-offset:-3px}
#history span:not(:nth-child(3)){font-family:var(--mono)}
#history span:last-child{text-align:right}
.controls{display:flex;gap:8px}
.controls button{flex:1}
footer{border-top:1px solid var(--line);padding:14px 0 20px;flex-wrap:wrap}
@media(min-width:951px) and (max-height:780px){
 header{padding:9px 0}main{padding:12px 0}figure{margin-block:8px}
 section{width:min(100%,max(520px,calc((100svh - 160px) / .85)));margin-inline:auto}
}
@media(max-width:950px){main{grid-template-columns:minmax(0,1fr) 355px}nav span{display:none}}
@media(max-width:790px){
 body{width:min(92%,620px)}main{display:block;padding:12px 0}header{padding:12px 0;flex-wrap:wrap;gap:4px}
 .brand{font-size:1.2rem;gap:8px}h1{font-size:.9rem;padding-left:8px}
 nav button{flex:1;padding:7px 2px}figure{margin:8px 1px}
 aside{display:flex;flex-direction:column}.controls{order:-1;margin:12px 0 4px}
 #action{font-size:1.95rem;margin:4px 0 8px}dd{font-size:1.12rem}
 #history button{padding:8px 6px;font-size:.75rem;grid-template-columns:9% 8% 27% 29% 27%}
}
</style></head>
<body>
<header><div class="brand"><i></i>ReflexLoop<h1>三消练习回放</h1></div><span>个人练习 · 离线查看</span></header>
<main>
<section aria-label="棋盘画面">
<div class="bar"><b id="board"></b><label><input type="checkbox" id="marks" checked><span id="markLabel">标出选格顺序</span></label></div>
<figure>
<img id="screen" width="1000" height="850" alt="棋盘截图">
<svg id="overlay" viewBox="0 0 1000 850" aria-hidden="true">
<g id="route" fill="none" stroke-width="5">
<rect id="from" stroke="var(--green)"/><rect id="to" stroke="var(--pink)"/>
<g id="arrow"><path d="M-24 0H20M6 -14L20 0L6 14" stroke="black" stroke-width="13"/>
<path d="M-24 0H20M6 -14L20 0L6 14" stroke="white" stroke-width="6"/></g>
</g>
<g id="preparation" hidden>
<g id="travel" fill="none"><path stroke="black" stroke-width="13"/><path stroke="var(--green)" stroke-width="7"/></g>
<circle id="position" r="12" stroke="black" stroke-width="5" fill="var(--green)"/>
<g id="target" fill="none"><circle r="25" stroke="black" stroke-width="12"/><circle r="25" stroke="var(--pink)" stroke-width="6"/></g>
</g></svg>
</figure>
<nav aria-label="切换画面"><button id="before">操作前</button><button id="first">首次消除</button><button id="after">落稳</button><span>按 1 / 2 / 3 切换</span></nav>
</section>
<aside aria-label="练习记录">
<div aria-live="polite" aria-atomic="true">
<div class="info"><span id="source"></span><span id="status"></span></div>
<p id="action"></p>
<p id="trace" hidden></p>
<p id="motion" hidden></p>
<p id="warning" hidden>这次操作的结果可能尚未确认，请核对保存的画面。</p>
</div>
<dl>
<div><dt>消除块数</dt><dd id="cleared"></dd></div>
<div><dt>新增招式</dt><dd id="added"></dd></div>
<div><dt>操作前已知</dt><dd id="known"></dd></div>
<div><dt>耗时 / ms</dt><dd id="elapsed"></dd></div>
</dl>
<p class="note"><span id="order" hidden>招式按这手操作前的顺序编号。</span>耗时从发出请求或手动选完两格起算，直到返回结果。不含人工挑选时间，仅供个人练习回顾，不作为计时实验。</p>
<div class="bar"><h2>操作轨迹</h2><span id="counter"></span></div>
<div id="history"></div>
<div class="controls"><button id="prev">←　上一条</button><button id="next">下一条　→</button></div>
</aside>
</main>
<footer><span>按 ← → 切换记录，按 1、2、3 切换画面。灰色按钮表示没有对应记录。</span><span>截图保存在本页，回放无需联网。</span></footer>
<script id="journal" type="application/json">${data}</script>
<script>${viewer}</script>
</body></html>`;
}

module.exports = { renderJournal };
