// Local, observation-only bridge for a host-owned click function. Node 20+.
// No global event hooks, page access, model calls or automatic input.
'use strict';
const childProcess = require('node:child_process');
const { resolve } = require('node:path');

const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const localErrors = new WeakMap();
function fail(code) {
  const error = Object.assign(new Error(code), { code });
  localErrors.set(error, code);
  return error;
}
function need(ok, code) { if (!ok) throw fail(code); }
function label(x, limit = 160) {
  return typeof x === 'string' && x.length <= limit * 2 && Array.from(x).length <= limit &&
    x.trim() === x && x.length > 0 && !/[\x00-\x1f\x7f-\x9f]/u.test(x);
}
function dimensions(png) {
  need(Buffer.isBuffer(png) && png.length >= 45 && png.length <= 12 * 1024 * 1024 &&
       png.subarray(0, 16).equals(pngHeader), 'motor-png');
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  need(w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16777216 &&
       png[24] === 8, 'motor-png');
  return { w, h };
}
function frame(raw) {
  need(raw && typeof raw === 'object', 'motor-frame');
  const { png, width, height, windowId } = raw;
  const { w, h } = dimensions(png);
  need([width, height].every(n => Number.isFinite(n) && n > 0) &&
       (label(windowId) || Number.isSafeInteger(windowId) ||
        (windowId !== null && typeof windowId === 'object')), 'motor-frame');
  // Some screenshot APIs reuse a buffer. Keep a private copy only for this click.
  return { png: Buffer.from(png), windowId, width, height, w, h };
}

// One request at a time. Any framing error, timeout or broken pipe retires
// the link. Never retry a request after an uncertain memory write.
function transport(python, args, timeout) {
  let child, pending, retired = false, buffer = '', joined = Promise.resolve();
  function settle(err, value) {
    if (!pending) return;
    clearTimeout(pending.timer);
    const request = pending;
    pending = undefined;
    if (err) request.reject(err);
    else request.resolve(value);
  }
  function stop(code) {
    if (retired) return;
    retired = true;
    buffer = '';
    settle(fail(code));
    if (child && child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
  }
  function receive(chunk) {
    if (retired) return;
    buffer += chunk;
    if (!pending || buffer.length > 1024 * 1024) return stop('motor-protocol');
    const n = buffer.indexOf('\n');
    if (n < 0) return;
    if (n !== buffer.length - 1) return stop('motor-protocol');
    let msg;
    try { msg = JSON.parse(buffer); } catch { return stop('motor-protocol'); }
    buffer = '';
    if (msg?.ok === false && typeof msg.error === 'string') {
      settle(fail(/^[a-zA-Z0-9_-]{1,80}$/.test(msg.error) ? msg.error : 'motor-refused'));
    } else if (msg?.ok === true && msg.result && typeof msg.result === 'object' &&
               !Array.isArray(msg.result)) {
      settle(null, msg.result);
    } else stop('motor-protocol');
  }
  function start() {
    try {
      child = childProcess.spawn(python, args, {
        shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
      });
    } catch {
      stop('motor-start');
      throw fail('motor-start');
    }
    joined = new Promise(done => child.once('close', () => { stop('motor-exit'); done(); }));
    child.on('error', () => stop('motor-start'));
    child.stdin.on('error', () => stop('motor-pipe'));
    child.stdout.on('error', () => stop('motor-pipe'));
    child.stdout.setEncoding('utf8').on('data', receive);
  }
  async function request(obj) {
    need(!retired, 'motor-closed');
    need(!pending, 'motor-busy');
    if (!child) start();
    return new Promise((resolve, reject) => {
      pending = { resolve, reject, timer: setTimeout(() => stop('motor-timeout'), timeout) };
      try { child.stdin.write(JSON.stringify(obj) + '\n'); }
      catch { stop('motor-pipe'); }
    });
  }
  async function close() {
    if (!retired && child && !pending) {
      retired = true;
      child.stdin.end();
      const t = setTimeout(() => child.kill('SIGKILL'), 1500);
      try { await joined; } finally { clearTimeout(t); }
    } else {
      stop('motor-closed');
      await joined;
    }
  }
  return { request, close, closed: () => retired };
}

function createMotorObserver({ app, goal, store, python = 'python3', timeoutMs = 15000 } = {}) {
  need(label(app) && label(goal) && label(store, 4096) && label(python, 4096) &&
       Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 300000, 'motor-options');
  const link = transport(python, ['-I', '-u', '-m', 'reflexloop', 'motor', 'serve',
    '--app', app, '--goal', goal, '--store', resolve(store)], timeoutMs);
  let owner, running = 0, generation = 0, dispatch = Promise.resolve();
  // No deadline applies to the host's click itself. A late observer callback
  // can return but will not start an input or record an observation.
  async function bounded(fn, arg) {
    let timeout;
    try {
      return await Promise.race([
        Promise.resolve().then(() => fn(arg)),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(fail('motor-callback-timeout')), timeoutMs);
        })
      ]);
    } finally { clearTimeout(timeout); }
  }

  async function predict(png) {
    dimensions(png);
    return link.request({ op: 'predict', png: png.toString('base64') });
  }
  async function observe({ before, x, y, after, outcome = 'unknown', episode } = {}) {
    const first = dimensions(before), last = dimensions(after);
    need(first.w === last.w && first.h === last.h, 'motor-resized');
    need(Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 &&
         x < first.w && y < first.h, 'motor-point');
    need(label(episode) && ['unknown', 'verified', 'rejected'].includes(outcome), 'motor-observation');
    return link.request({ op: 'observe', before: before.toString('base64'), x, y,
      after: after.toString('base64'), outcome, episode });
  }
  function wrapClick({ capture, click, episode, verify, onObservation } = {}) {
    need(typeof click === 'function' && typeof capture === 'function' &&
      (label(episode) || typeof episode === 'function') &&
      [verify, onObservation].every(fn => fn === undefined || typeof fn === 'function'), 'motor-wrapper');

    // Report the shadow prediction only after the agent has acted. It never
    // modifies arguments, authorizes the click or causes a second dispatch.
    async function report(event) {
      try { if (onObservation) await bounded(onObservation, event); } catch { /* Observer errors cannot reclassify input. */ }
    }
    return async function observedClick(...args) {
      const [x, y, options] = args;
      const id = ++generation;
      const concurrent = running++ > 0;
      const previous = dispatch;
      let release;
      dispatch = new Promise(done => { release = done; });
      const fresh = () => {
        need(!link.closed(), 'motor-closed');
        need(id === generation, 'motor-overlap');
      };
      const episodeNow = () => typeof episode === 'function' ? episode() : episode;
      let prior, point, prediction, record, skip;
      try {
        try {
          fresh();
          need(!concurrent, 'motor-overlap');
          need(args.length <= 3 && (options === undefined ||
            (options && typeof options === 'object' &&
             (options.button === undefined || options.button === 'left') &&
             (options.clickCount === undefined || options.clickCount === 1))), 'motor-gesture');
          record = episodeNow();
          need(label(record), 'motor-episode');
          prior = frame(await bounded(capture));
          fresh();
          if (owner === undefined) owner = prior.windowId;
          need(owner === prior.windowId, 'motor-window');
          need(Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 &&
               x < prior.width && y < prior.height, 'motor-point');
          point = { x: Math.floor(x * prior.w / prior.width), y: Math.floor(y * prior.h / prior.height) };
          prediction = await predict(prior.png);
          fresh();
          need(record === episodeNow(), 'motor-episode');
        } catch (err) {
          skip = localErrors.get(err) || 'motor-preflight';
        }

        let value;
        // A later overlapping call can skip observation while this one is
        // still capturing. Never let it overtake the earlier host dispatch.
        await previous;
        release();
        try {
          value = await click.apply(this, args);
        } catch (error) {
          await report({ recorded: false, reason: 'click-threw', prediction });
          throw error;
        }

        let event;
        try {
          need(value !== false && value?.ok !== false, 'motor-click-failed');
          if (skip) throw fail(skip);
          fresh();
          const post = frame(await bounded(capture));
          fresh();
          need(owner === post.windowId, 'motor-window');
          need(prior.width === post.width && prior.height === post.height &&
               prior.w === post.w && prior.h === post.h, 'motor-resized');
          need(record === episodeNow(), 'motor-episode');
          const verdict = verify ? await bounded(verify, { episode: record, x, y, value,
            before: Buffer.from(prior.png), after: Buffer.from(post.png) }) : undefined;
          fresh();
          need(record === episodeNow(), 'motor-episode');
          need(verdict == null || typeof verdict === 'boolean', 'motor-verdict');
          const outcome = verdict === true ? 'verified' : verdict === false ? 'rejected' : 'unknown';
          const result = await observe({ before: prior.png, after: post.png, ...point, episode: record, outcome });
          event = { recorded: true, prediction, result };
        } catch (err) {
          event = { recorded: false, prediction,
            reason: localErrors.get(err) || 'motor-observer' };
        }
        await report(event);
        return value;
      } finally { running--; }
    };
  }
  const detached = fn => async data => {
    need(!running, 'motor-busy');
    return fn(data);
  };
  return Object.freeze({ predict: detached(predict), observe: detached(observe),
    status: () => link.request({ op: 'status' }),
    wrapClick, close: link.close });
}
module.exports = { createMotorObserver };
