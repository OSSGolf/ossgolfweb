// Small DSP building blocks, sample by sample on Float32Arrays. Pure and deterministic.

/** Seeded noise in −1..1 (mulberry32), so every render of the same spec is identical. */
export function noise(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  };
}

/**
 * State-variable filter (Simper's trapezoidal SVF): stable at any cutoff, and the cutoff can change
 * every sample. step() returns the low, band and high outputs.
 */
export class SVF {
  constructor(sr) { this.sr = sr; this.ic1 = 0; this.ic2 = 0; this.lp = 0; this.bp = 0; this.hp = 0; }
  step(x, cutoff, q) {
    const g = Math.tan(Math.PI * Math.min(cutoff, this.sr * 0.49) / this.sr), k = 1 / q;
    const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
    const v3 = x - this.ic2, v1 = a1 * this.ic1 + a2 * v3, v2 = this.ic2 + a2 * this.ic1 + a3 * v3;
    this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2;
    this.lp = v2; this.bp = v1; this.hp = x - k * v1 - v2;
    return this;
  }
}

/** A second-order high-pass copy of a signal (Butterworth, Q 0.707). */
export function highpass(a, cutoff, sr) {
  const f = new SVF(sr), out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = f.step(a[i], cutoff, Math.SQRT1_2).hp;
  return out;
}

/** Raised-cosine fade, 0..1 over n samples. */
export const fade = (i, n) => i <= 0 ? 0 : i >= n ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * i / n);

/** A damped feedback comb, added into acc. */
function comb(x, acc, m, d1, d2, feedback) {
  const buf = new Float32Array(m);
  let j = 0, store = 0;
  for (let i = 0; i < x.length; i++) {
    const y = buf[j];
    store = y * d2 + store * d1;
    buf[j] = x[i] + store * feedback;
    if (++j === m) j = 0;
    acc[i] += y;
  }
}

/** A Schroeder all-pass, in place. */
function allpass(acc, m) {
  const buf = new Float32Array(m);
  let j = 0;
  for (let i = 0; i < acc.length; i++) {
    const b = buf[j], v = acc[i];
    buf[j] = v + b * 0.5;
    if (++j === m) j = 0;
    acc[i] = b - v;
  }
}

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], PASSES = [556, 441, 341, 225];

/**
 * Freeverb (Jezar's public domain design): eight damped combs and four all-passes per side, with
 * the classic tunings scaled to the sample rate. Adds the wet signal into out (stereo) from a mono send.
 * Each comb and all-pass is its own small function run over the whole signal: tight loops every
 * engine optimises (as one large function of hot loops, it ran ten times slower in Safari).
 */
export function room(send, outL, outR, sr, { size = 0.5, damp = 0.5, wet = 0.2 } = {}) {
  if (wet <= 0) return;
  const scale = sr / 44100, spread = 23, n = outL.length;
  const feedback = 0.7 + 0.28 * size * 0.6, d1 = damp * 0.4, d2 = 1 - d1, gain = 0.045 * wet;
  const x = new Float32Array(n);
  for (let i = 0; i < Math.min(n, send.length); i++) x[i] = send[i] * gain;
  for (const [out, off] of [[outL, 0], [outR, spread]]) {
    const acc = new Float32Array(n);
    for (const len of COMBS) comb(x, acc, Math.round((len + off) * scale), d1, d2, feedback);
    for (const len of PASSES) allpass(acc, Math.round((len + off) * scale));
    for (let i = 0; i < n; i++) out[i] += acc[i];
  }
}

/**
 * Look-ahead peak limiter, offline: the gain needed to keep every sample under the ceiling is taken
 * as a minimum over the next few ms (so the gain is already down when a peak arrives) and released
 * smoothly. Changes nothing when the signal is already under the ceiling.
 */
export function limit(left, right, sr, ceiling, { lookMs = 2, releaseMs = 80 } = {}) {
  const n = left.length, need = new Float32Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    const p = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    need[i] = p > ceiling ? ceiling / p : 1;
    if (need[i] < 1) any = true;
  }
  if (!any) return;
  const look = Math.max(1, Math.round(sr * lookMs / 1000));
  // Backward pass: ramp down ahead of each peak over the look-ahead window (raised-cosine attack).
  const gain = new Float32Array(n).fill(1);
  for (let i = 0; i < n; i++) {
    if (need[i] >= 1) continue;
    for (let j = Math.max(0, i - look); j <= i; j++) {
      const g = 1 - (1 - need[i]) * fade(j - (i - look), look);
      if (g < gain[j]) gain[j] = g;
    }
  }
  // Forward pass: release with a one-pole recovery toward 1.
  const rel = Math.exp(-1 / (sr * releaseMs / 1000));
  let g = 1;
  for (let i = 0; i < n; i++) {
    g = gain[i] < g ? gain[i] : gain[i] + (g - gain[i]) * rel;
    left[i] *= g; right[i] *= g;
  }
  for (let i = 0; i < n; i++) { // safety: numerical edge cases only
    if (left[i] > ceiling) left[i] = ceiling; else if (left[i] < -ceiling) left[i] = -ceiling;
    if (right[i] > ceiling) right[i] = ceiling; else if (right[i] < -ceiling) right[i] = -ceiling;
  }
}
