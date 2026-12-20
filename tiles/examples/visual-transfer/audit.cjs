'use strict'

// Offline only. No imports from the game, visual learner, executor or scoring code.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { PNG } = require('pngjs')

const LIMIT = 60000
const EMPTY = 0x242424
const READY = 0xdddddd
const WON = 0xd6ff3e
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const png = bytes => {
  const image = PNG.sync.read(bytes)
  assert.deepEqual([image.width, image.height], [1000, 850])
  return (x, y) => {
    const i = (image.width * y + x) * 4
    assert.equal(image.data[i + 3], 255)
    return image.data.readUIntBE(i, 3)
  }
}

// A move is expressed as two 1-based row/column points, in either click order.
const add = ([r, c], [dr, dc]) => [r + dr, c + dc]
const distance = ([r, c]) => Math.abs(r) + Math.abs(c)
const tile = (board, [r, c]) => board[r - 1]?.[c - 1]
const samePoint = (x, y) => x[0] === y[0] && x[1] === y[1]
const axes = [[0, 1], [1, 0]]

function endpoints(board, action) {
  if (action === null) return []
  assert.ok(Array.isArray(action) && action.length === 4 && action.every(Number.isInteger))
  const a = action.slice(0, 2)
  const b = action.slice(2)
  if (tile(board, a) === undefined || tile(board, b) === undefined ||
      distance([a[0] - b[0], a[1] - b[1]]) !== 1) return []
  return [a, b]
}

// Fixed source geometry, separate from the measured locator in trial.json.
const views = {
  A: [7, 236, 184, 88, [0xff526d, 0x43daff, 0xd6ff3e, 0xc28aff, 0xffb343]],
  B: [7, 342, 202, 80, [0x64f4bf, 0xff853e, 0x659fff, 0xff67ce, 0xffe845]],
  C: [8, 151, 163, 82, [0xbb89ff, 0xe2ff54, 0xff5959, 0x30e5ec, 0xffad45]],
}

// Reconstruct the initial draw using integer arithmetic. Compare colors
// directly to the PNG, so renaming a saved trial cannot silently change seeds.
function initialBoard([n, , , , colors], seed) {
  let state = BigInt(seed)
  // A dead initial draw is discarded by the page, consuming the same stream.
  // This offline replay runs only against a saved image after the trial.
  for (;;) {
    const board = []
    for (let i = 0; i < n; i++) {
      const row = []
      for (let j = 0; j < n; j++) {
        const choices = new Set(colors)
        if (j > 1 && row[j - 1] === row[j - 2]) choices.delete(row[j - 1])
        if (i > 1 && board[i - 1][j] === board[i - 2][j]) choices.delete(board[i - 1][j])
        state = (1664525n * state + 1013904223n) % (1n << 32n)
        row.push([...choices][Number((state * BigInt(choices.size)) >> 32n)])
      }
      board.push(row)
    }
    for (let r=1; r<=n; r++) for (let c=1; c<=n; c++) {
      for (const axis of axes) {
        const a=[r,c], b=add(a,axis)
        if (tile(board,b) !== undefined && exchange(board,[a,b])) return board
      }
    }
  }
}

function readBoard(pixel, [n, x, y, s]) {
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => pixel(x + j * s, y + i * s)))
}

// Mark all overlapping length-three windows before removing anything.
function clear(board) {
  const outcome = board.map(row => row.slice())
  let removed = false
  for (const [dr, dc] of axes) {
    board.forEach((row, i) => row.forEach((color, j) => {
      if (board[i - dr]?.[j - dc] !== color || board[i + dr]?.[j + dc] !== color) return
      removed = true
      for (const k of [-1, 0, 1]) outcome[i + k * dr][j + k * dc] = EMPTY
    }))
  }
  return removed ? outcome : null
}

function exchange(board, [a, b]) {
  if (!a) return null
  const swapped = board.map(row => row.slice())
  swapped[a[0] - 1][a[1] - 1] = tile(board, b)
  swapped[b[0] - 1][b[1] - 1] = tile(board, a)
  return clear(swapped)
}

// The target g is the origin. The unordered supports p, q and g form a
// consecutive line, with a distinct adjacent donor d carrying their color.
function checkShape({ d, p, q }) {
  for (const point of [d, p, q]) {
    assert.ok(Array.isArray(point) && point.length === 2 && point.every(Number.isInteger))
  }
  assert.equal(distance(d), 1)
  assert.ok(!samePoint(d, p) && !samePoint(d, q))
  assert.ok(axes.some(([r, c]) => {
    if (p[0] * c || p[1] * r || q[0] * c || q[1] * r) return false
    const [u, v, w] = [0, p[0] + p[1], q[0] + q[1]].sort((a, b) => a - b)
    return v === u + 1 && w === v + 1
  }), 'invalid supporting line')
}

// Rebuild the bank from verified clicks and both images. Only supports within
// two squares can belong to a contiguous triple. At equal distance the earlier
// row/column wins. Visit the first clicked target first, horizontal then vertical.
function reconstruct({ board, afterBoard, move, seed, ok }) {
  if (!ok) return []
  const patterns = []
  for (const [g, donor] of [move, [...move].reverse()]) {
    if (tile(afterBoard, g) !== EMPTY) continue
    const d = [donor[0] - g[0], donor[1] - g[1]]
    for (const [dr, dc] of axes) {
      const support = [-1, 1, -2, 2].filter(k => {
        const point = add(g, [dr * k, dc * k])
        return !samePoint(point, donor) && tile(afterBoard, point) === EMPTY &&
          tile(board, point) === tile(board, donor)
      })
      if (support.length < 2 || Math.abs(support[0] - support[1]) > 2) continue
      const [p, q] = support.map(k => [dr ? k : 0, dc ? k : 0])
      patterns.push({ d, p, q, seed })
    }
  }
  return patterns
}

// The ordered dihedral transforms are part of the first-match policy.
function orientations({ d, p, q }) {
  const maps = [
    (r, c) => [r, c], (r, c) => [-c, r], (r, c) => [-r, -c], (r, c) => [c, -r],
    (r, c) => [r, -c], (r, c) => [c, r], (r, c) => [-r, c], (r, c) => [-c, -r],
  ]
  return maps.map(map => {
    const transform = point => map(...point).map(x => x || 0)
    return { d: transform(d), p: transform(p), q: transform(q) }
  })
}

function matches(board, g, { d, p, q }) {
  const color = tile(board, add(g, d))
  return color !== undefined && tile(board, g) !== color &&
    tile(board, add(g, p)) === color && tile(board, add(g, q)) === color
}

function supportsMove(board, [a, b], shape) {
  return a && [[a, b], [b, a]].some(([g, donor]) =>
    (!shape.g || samePoint(g, shape.g)) && samePoint(add(g, shape.d), donor) && matches(board, g, shape))
}

function freeze(bytes, demos) {
  const patterns = demos.flatMap(t => {
    const expected = reconstruct(t)
    assert.deepEqual(t.learned, expected, 'A' + t.seed + ' patterns differ from the observed removal')
    return expected
  })
  assert.deepEqual(JSON.parse(bytes), { patterns }, 'frozen bank differs from the A screenshots')
  const expanded = []
  for (const shape of patterns) {
    assert.deepEqual(Object.keys(shape).sort(), ['d', 'p', 'q', 'seed'])
    checkShape(shape)
    const demo = demos.find(t => t.seed === shape.seed && t.ok)
    assert.ok(demo && supportsMove(demo.board, demo.move, shape), 'pattern lacks a successful A example')
    expanded.push(...orientations(shape).map(copy => ({ ...copy, seed: shape.seed })))
  }
  return { hash: sha256(bytes), expanded, count: patterns.length, patterns }
}

function firstMatch(board, bank) {
  for (const shape of bank.expanded) {
    for (let i = 0; i < board.length; i++) {
      for (let j = 0; j < board[i].length; j++) {
        const g = [i + 1, j + 1]
        if (matches(board, g, shape)) return { g, ...shape }
      }
    }
  }
  return null
}

function verifyUse(t, board, bank) {
  assert.equal(t.mh, bank?.hash ?? null, 'wrong frozen skill digest')
  const hit = t.arm === 'skill' ? firstMatch(board, bank) : null
  if (t.source === 'model') {
    assert.equal(t.pattern ?? null, null)
    assert.equal(hit, null, 'model fallback despite a local match')
    return
  }
  assert.equal(t.source, 'local')
  assert.equal(t.arm, 'skill')
  assert.ok(hit, 'no frozen match')
  assert.deepEqual(t.pattern, hit, 'expected the first frozen match')
  assert.deepEqual(t.action, [...add(hit.g, hit.d), ...hit.g], 'wrong click order for frozen match')
}

// Independently pin the public instruction text and relative offsets. A hash
// shared by all trials alone would also accept a uniformly wrong prompt.
function promptDigest(patterns) {
  const lines = [
    'Use read_image on board.png, the complete current game screen. Solve ONE match-three move visually. Do not use other tools or write code.',
    'Swap two edge-adjacent cells, horizontally or vertically. The swap must create a straight horizontal or vertical line of at least three identical tokens. One line is enough. No diagonals.',
    'Rows are letters from top to bottom. Columns are numbers from left to right. Identical small token letters mean the same piece. Check the two cells and resulting line against this screenshot.',
  ]
  if (patterns.length) {
    lines.push('These previously successful practice patterns are shown as relative offsets (row delta, column delta), never absolute positions. In each, swap the donor with the origin; donor and the other two offsets share a token, the origin differs. Rotations and reflections also work.')
    lines.push(JSON.stringify(patterns.map(s => ({ donor: s.d, others: [s.p, s.q] }))))
  }
  lines.push('Return only a JSON object with two keys "from" and "to". Each value must be a single cell address written as a letter then a digit. No extra text.')
  return sha256(lines.join('\n'))
}

function checkTiming(t, bank) {
  for (const key of ['ms', 'modelMs', 'startupMs', 'penaltyMs', 'decisionMs', 'perceptionMs', 'learnMs']) {
    assert.ok(Number.isFinite(t[key]) && t[key] >= 0, key)
  }
  assert.ok(t.perceptionMs + t.modelMs <= t.decisionMs && t.decisionMs <= t.ms)
  assert.ok(t.learnMs <= t.ms - t.decisionMs)
  if (t.arm !== 'demo') assert.equal(t.learnMs, 0)
  const h = t.harness
  if (t.source === 'model') {
    assert.equal(typeof h.imageRead, 'boolean')
    assert.equal(typeof h.answer, 'boolean')
    if (!h.imageRead) {
      assert.ok(['NO_IMAGE', 'TIMEOUT'].includes(h.reason), 'missing image read')
      assert.equal(t.action, null)
      assert.equal(t.ok, false)
    }
    if (h.reason === 'NO_IMAGE') {
      assert.equal(h.imageRead, false)
      assert.equal(h.exit, 0)
    }
    assert.equal(h.imageSha, t.sha)
    assert.equal(h.promptSha, promptDigest(bank?.patterns ?? []), 'unexpected model prompt')
    assert.equal(h.steps, h.stepTimes.length)
    assert.equal(t.modelMs, h.ms)
    assert.ok(t.startupMs <= h.ms, 'startup longer than the request')
    if (h.imageRead) {
      assert.equal(h.started, true)
      assert.ok(Number.isFinite(h.startupMs))
      if (h.answer) assert.ok(h.finalMs >= h.imageAtMs && h.finalMs <= h.ms, 'reply before image')
    }
    assert.equal(t.startupMs, h.startupMs ?? 0)
    assert.ok(h.tools.every(tool => tool === 'read_image'), 'unexpected tool')
    if (h.imageRead) assert.ok(h.tools.length && h.imageAtMs >= t.startupMs && h.imageAtMs <= h.ms)
    let last = t.startupMs
    for (const at of h.stepTimes) {
      assert.ok(at >= last && at <= h.ms)
      last = at
    }
    assert.equal(t.action !== null, h.reason === 'OK')
    if (t.action) assert.ok(h.imageRead && h.answer && h.exit === 0)
  } else {
    assert.equal(h, null)
    assert.equal(t.modelMs, 0)
    assert.equal(t.startupMs, 0)
  }
}

function checkClicks(t, view, board, dir, lamp) {
  const [n, x, y, s] = view
  const valid = t.action && t.action.every(k => k >= 1 && k <= n)
  assert.ok(Array.isArray(t.clicks) && t.clicks.length <= 2)
  if (!valid) assert.equal(t.clicks.length, 0)
  if (valid && t.ms < LIMIT) assert.equal(t.clicks.length, 2)
  let last = t.decisionMs
  for (const [i, click] of t.clicks.entries()) {
    const row = t.action[2 * i], col = t.action[2 * i + 1]
    assert.deepEqual([click.x, click.y], [x + (col - 1) * s, y + (row - 1) * s])
    assert.ok(click.ms >= last && click.ms <= t.ms)
    last = click.ms
  }
  const selected = path.join(dir, 'selected.png')
  assert.equal(fs.existsSync(selected), t.clicks.length > 0)
  if (t.clicks.length) {
    const first = png(fs.readFileSync(selected))
    assert.equal(first(40, 40), 0xffb343)
    assert.deepEqual(readBoard(first, view), board)
    const offset = 1 - (s - 4) / 2
    assert.equal(first(t.clicks[0].x + offset, t.clicks[0].y + offset), 0xffb343, 'first click highlight')
  }
  if (lamp === WON || lamp === 0xff4985) assert.equal(t.clicks.length, 2)
  if (!t.clicks.length) assert.equal(lamp, READY)
}

function shapeClass({ d, p, q }) {
  checkShape({d,p,q})
  if (samePoint(add(p, q), [0, 0])) return 'middle'
  return d[0]*p[0] + d[1]*p[1] === 0 ? 'side' : 'line'
}

function auditTrial(dir, expected, bank, blocked = false) {
  const read = name => fs.readFileSync(path.join(dir, name))
  const t = JSON.parse(read(blocked ? 'blocked.json' : 'trial.json'))
  for (const [key, value] of Object.entries(expected)) assert.equal(t[key], value, key)
  if (blocked) {
    assert.equal(t.source, 'model')
    const h = t.harness
    assert.equal(h.imageRead, false)
    assert.equal(h.answer, false)
    assert.notEqual(h.exit, 0)
    assert.notEqual(h.reason, 'TIMEOUT')
    assert.equal(t.action, null)
    assert.deepEqual(t.clicks, [])
    assert.equal(t.sha, t.afterSha)
    assert.equal(h.imageSha, t.sha)
    assert.equal(h.promptSha, promptDigest(bank?.patterns ?? []))
    assert.ok(!fs.existsSync(path.join(dir, 'trial.json')), 'blocked trial already scored')
  } else checkTiming(t, bank)
  // Presence/container sanity only. The videos remain for manual review.
  assert.equal(read('window.webm').readUInt32BE(0), 0x1a45dfa3, 'WebM header')
  const bytes = read('before.png')
  assert.equal(t.sha, sha256(bytes), 'input digest')
  const before = png(bytes)
  const result = read('after.png')
  assert.equal(t.afterSha, sha256(result), 'output digest')
  const after = png(result)
  const view = views[t.variant]
  const { n, x, y, s } = t.geometry
  assert.deepEqual([n, x, y, s], view.slice(0, 4), 'geometry')
  assert.equal(before(40, 40), READY)
  const board = readBoard(before, view)
  assert.deepEqual(board, initialBoard(view, t.seed), 'input does not match seed')
  assert.equal(clear(board), null, 'pre-existing run')
  const move = endpoints(board, t.action)
  verifyUse(t, board, bank)
  const outcome = exchange(board, move)
  const lamp = after(40, 40)
  const afterBoard = readBoard(after, view)
  checkClicks(t, view, board, dir, lamp)
  assert.ok([READY, 0xffb343, WON, 0xff4985].includes(lamp), 'unknown status light')
  if (lamp === WON) {
    assert.ok(outcome, 'successful light with invalid swap')
    assert.deepEqual(afterBoard, outcome, 'post-clear board')
  } else {
    if (lamp === 0xff4985) assert.equal(outcome, null, 'rejected legal swap')
    // A hard deadline may capture the in-flight animation instead of a final frame.
    if (lamp !== 0xffb343 || t.clicks.length < 2) {
      assert.deepEqual(afterBoard, board, 'unresolved/failed trial changed board')
    }
  }
  const ok = lamp === WON && t.ms <= LIMIT
  if (ok && t.source === 'model') assert.equal(t.harness.imageRead, true, 'missing image read')
  assert.equal(t.ok, ok, 'success flag')
  assert.equal(t.penaltyMs, ok ? t.ms : LIMIT, 'penalty')
  assert.ok(Array.isArray(t.learned))
  if (!ok || t.arm !== 'demo') assert.deepEqual(t.learned, [])
  for (const pattern of t.learned) assert.equal(pattern.seed, t.seed)
  return { ...t, board, afterBoard, move, ok, misclick: lamp === 0xff4985 }
}

function totals(rows) {
  const sum = fn => rows.reduce((acc, t) => acc + fn(t), 0)
  const count = fn => rows.filter(fn).length
  const model = t => t.source === 'model'
  const fallback = t => t.arm === 'skill' && model(t)
  return {
    trials: rows.length,
    successes: count(t => t.ok),
    failures: count(t => !t.ok),
    timeouts: count(t => !t.ok && (t.ms >= LIMIT || t.harness?.reason === 'TIMEOUT')),
    rawMs: sum(t => t.ms),
    penaltyMs: sum(t => t.ok ? t.ms : LIMIT),
    modelRequests: count(model),
    imageReads: count(t => t.harness?.imageRead),
    missingImageReads: count(t => model(t) && !t.harness.imageRead),
    noImageReplies: count(t => model(t) && !t.harness.imageRead && t.harness.answer),
    replySteps: sum(t => t.harness?.steps ?? 0),
    modelMs: sum(t => t.modelMs),
    startupMs: sum(t => t.startupMs),
    extractionMs: sum(t => t.learnMs),
    fallbacks: count(fallback),
    fallbackMs: sum(t => fallback(t) ? t.ms : 0),
    localHits: count(t => !model(t)),
    localSuccesses: count(t => !model(t) && t.ok),
    localFailures: count(t => !model(t) && !t.ok),
    localMisclicks: count(t => !model(t) && t.misclick),
  }
}

function compare(rows) {
  const select = arm => rows.filter(t => t.arm === arm)
  const base = totals(select('base'))
  const skill = totals(select('skill'))
  const paired = []
  for (const b of select('base')) {
    const s = rows.find(t => t.arm === 'skill' && t.seed === b.seed)
    assert.equal(s.sha, b.sha, 'paired PNGs differ for ' + b.seed)
    if (b.ok && s.ok) paired.push({ seed: b.seed, baseMs: b.ms, skillMs: s.ms, savedMs: b.ms - s.ms })
  }
  const sorted = paired.map(t => t.savedMs).sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const medianSavedMs = !sorted.length ? null : sorted.length % 2 === 1
    ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  const baselineComplete = base.trials === 5 && base.imageReads === 5
  const visualComplete = baselineComplete && skill.trials === 5 && skill.missingImageReads === 0
  const thresholds = base.successes >= 4 && skill.successes >= base.successes &&
    skill.localSuccesses >= 2 && skill.localMisclicks === 0 &&
    medianSavedMs > 0 && skill.penaltyMs < base.penaltyMs
  return { base, skill, paired, medianSavedMs, baselineComplete, visualComplete, thresholds, pass: visualComplete && thresholds }
}

function contract() {
  const spec = [701, 702, 703].map(seed => ['A',seed,'demo'])
  for (let i = 0; i < 10; i++) {
    const variant = i < 5 ? 'B' : 'C'
    const seed = i < 5 ? 801 + i : 901 + i - 5
    for (const arm of i % 2 ? ['skill','base'] : ['base','skill']) spec.push([variant,seed,arm])
  }
  return spec
}

function manifestCheck(meta) {
  assert.deepEqual(meta.spec, contract(), 'changed trial schedule')
  const files = ['scene.cjs','vision.cjs','harness.cjs','screen-only.yml','run.cjs']
  const signature = Object.fromEntries(files.map(f => [f, sha256(fs.readFileSync(path.join(__dirname,f)))]))
  assert.deepEqual(meta.signature, signature, 'runner or configuration differs from the recorded version')
  assert.deepEqual(meta.profile, {
    version:'0.3.0-rc.2', provider:'deepseek-account', model:'deepseek-flash',
    profile:'headless', patch:signature['screen-only.yml'],
  }, 'unexpected Harness profile')
}

// A prefix contains consecutive trials, at most one unscored connection failure,
// and no later trials. Verify the record before resuming or printing any result.
function inspect(root) {
  const meta = JSON.parse(fs.readFileSync(path.join(root,'manifest.json')))
  manifestCheck(meta)
  const names = meta.spec.map(([v,seed,arm]) => v+seed+'-'+arm)
  const keys = fs.readdirSync(root)
  const seen = new Set(keys.filter(k => /^[ABC]\d+-/.test(k)))
  const rows = []
  let bank = null, pending = null
  const seal = path.join(root,'skills.json')
  function verify(loc, i, blocked) {
    const [variant,seed,arm] = meta.spec[i]
    const t = auditTrial(loc,{variant,seed,arm,ordinal:i+1}, i < 3 ? null : bank, blocked)
    if (i < 3) assert.deepEqual(t.learned, reconstruct(t), 'demonstration not supported by its images')
    if (i >= 3 && (i-3)%2 === 1) assert.equal(t.sha,rows[i-1].sha,'paired screens differ')
    return t
  }
  for (const [i,key] of names.entries()) {
    if (i === 3 && fs.existsSync(seal)) bank = freeze(fs.readFileSync(seal),rows)
    if (!seen.delete(key)) break
    assert.ok(i<3 || bank, 'no frozen A bank before testing')
    const loc = path.join(root,key)
    const blocked = fs.existsSync(path.join(loc,'blocked.json'))
    try {
      const t = verify(loc, i, blocked)
      if (blocked) { pending = {key, trial:t}; break }
      rows.push(t)
    } catch (error) {
      throw new Error(key + ' failed audit', {cause:error})
    }
  }
  assert.deepEqual([...seen], [], 'record after a gap or unknown trial')
  assert.ok(rows.length >= 3 || !fs.existsSync(seal),'early freeze')
  const previous = keys.filter(k => k.startsWith('preflight-'))
  const history = new Map()
  for (const name of previous) {
    const base = path.join(root,name)
    const entries = fs.readdirSync(base).filter(k => k!=='.DS_Store')
    assert.equal(entries.length,1,'ambiguous preflight')
    const [key] = entries, i = names.indexOf(key)
    assert.ok(i>=0 && i<=rows.length && (i<3 || bank),'out of order preflight')
    const t = verify(path.join(base,key),i,true)
    const sha = rows[i]?.sha ?? pending?.trial.sha ?? history.get(key)
    if (sha) assert.equal(sha,t.sha,'screen changed after a connection error')
    history.set(key,t.sha)
  }
  return {meta,names,rows,bank,pending,previous:previous.length}
}

function audit(root) {
  const {names, rows, bank} = inspect(root)
  assert.equal(rows.length,names.length,'incomplete run')
  const demos = rows.slice(0,3), tests = rows.slice(3)
  const A = totals(demos)
  const B = compare(tests.slice(0, 10))
  const C = compare(tests.slice(10))
  const base = totals(tests.filter(t => t.arm === 'base'))
  const skill = totals(tests.filter(t => t.arm === 'skill'))
  const classes = [...new Set(bank.patterns.map(shapeClass))]
  return {
    audited: rows.length, frozenPatterns: bank.count, digest: bank.hash, classes, A, B, C, base, skill,
    skillRawIncludingLearningMs: skill.rawMs + A.rawMs,
    skillPenalizedIncludingLearningMs: skill.penaltyMs + A.rawMs,
    bothPass: A.imageReads === 3 && B.pass && C.pass,
  }
}

module.exports = { freeze, verifyUse, checkTiming, totals, compare, inspect, audit, manifestCheck, shapeClass }

if (require.main === module) {
  assert.equal(process.argv.length, 3, 'Usage: node audit.cjs <data-directory>')
  console.log(JSON.stringify(audit(path.resolve(process.argv[2])), null, 2))
}
