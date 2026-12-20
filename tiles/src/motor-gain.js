'use strict';

// Use a caller-independent, immutable coordinate pair. Viewport bounds and
// permission to move the pointer belong to the caller.
function pair(value) {
  if (!Array.isArray(value) || value.length !== 2) throw new TypeError('Expected a pixel pair');
  const x = Object.getOwnPropertyDescriptor(value, '0')?.value;
  const y = Object.getOwnPropertyDescriptor(value, '1')?.value;
  if (![x, y].every(v => Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER))
    throw new TypeError('Invalid pixel coordinates');
  return Object.freeze([x, y]);
}

class MotorGain {
  #gain = 0;
  #pending = null;

  gain() { return this.#gain; }

  // Speculate about a verified target without committing it during
  // the animation. Tickets stay with their original owner.
  fork() {
    const copy = new MotorGain();
    copy.#gain = this.#gain;
    return copy;
  }

  plan(from, guess) {
    const p = pair(from), q = pair(guess);
    if (this.#pending) throw new Error('Resolve the pending movement first');
    const gain = this.#gain;
    const point = Object.freeze(p.map((x, i) => Math.round(x + gain * (q[i] - x))));
    this.#pending = Object.freeze({from: p, guess: q, gain, point});
    return this.#pending;
  }

  #require(ticket) {
    if (!this.#pending || ticket !== this.#pending) throw new Error('Stale movement ticket');
  }

  // Supply the subsequently verified target of the independent decision.
  // The prepared point is never a training label or a click authorization.
  feedback(ticket, actual) {
    const target = pair(actual);
    this.#require(ticket);
    const {from, guess, gain} = ticket;
    const dx = guess[0] - from[0], dy = guess[1] - from[1];
    if (dx !== 0 || dy !== 0) {
      const r = ((target[0] - from[0]) * dx + (target[1] - from[1]) * dy) / (dx * dx + dy * dy);
      if (!Number.isFinite(r)) throw new RangeError('Unrepresentable projection');
      // Normalized least mean squares, step 1/2. Clip after the update.
      this.#gain = Math.max(0, Math.min(1, gain + 0.5 * (r - gain)));
    }
    this.#pending = null;
    return this.#gain;
  }

  cancel(ticket) {
    this.#require(ticket);
    this.#pending = null;
  }

  clear() {
    this.#pending = null;
    this.#gain = 0;
  }
}

module.exports = {MotorGain};
