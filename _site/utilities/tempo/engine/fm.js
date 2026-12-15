// FM synthesis (phase modulation, as on the classic FM chips): sine operators that modulate each
// other's phase. A modulator at ratio r and index I puts sidebands at the carrier ± k·r·f with
// Bessel amplitudes J_k(I), so one index sets the brightness and the total power stays the same.
// Every index is capped by Carson's rule so the bandwidth never climbs past maxHz: bright, never shrill.
import { fade } from "./dsp.js";

const TAU = 2 * Math.PI;

/** The largest index ≤ index whose Carson bandwidth (carrier + (I + 1)·modulator) stays under maxHz. */
export function carsonIndex(index, carrierHz, modHz, maxHz) {
  return Math.max(0, Math.min(index, (maxHz - carrierHz) / modHz - 1));
}

/**
 * One FM note as a mono buffer.
 *  ops: operators, carriers first. Each { ratio (of hz) or hz (fixed), level (amplitude for a
 *       carrier, index in radians for a modulator), to (index of the operator it modulates; omit for
 *       a carrier), attackMs, decay (s, time constant toward sustain), sustain (0..1), release (s,
 *       an overall ring-out; omit for none), feedback (0..1, self-modulation) }.
 *  seconds: length. maxHz: bandwidth ceiling for every modulator → carrier pair.
 *  glide: optional (t) => pitch multiplier, for drops and falls.
 */
export function fmTone(sr, hz, { ops, seconds, maxHz = 6000, glide = null }) {
  const n = Math.round(sr * seconds), out = new Float32Array(n);
  const freq = ops.map(o => o.hz ?? hz * o.ratio);
  const carrierOf = i => { let j = i; while (ops[j].to != null) j = ops[j].to; return j; };
  // Cap each modulator's index for the carrier it feeds (and the operator it modulates).
  const level = ops.map((o, i) => o.to == null ? o.level
    : carsonIndex(o.level, freq[o.to] + (ops[o.to].to != null ? freq[carrierOf(i)] : 0), freq[i], maxHz));
  const ph = new Float64Array(ops.length), val = new Float64Array(ops.length), prev = new Float64Array(ops.length);
  const order = ops.map((_, i) => i).reverse(); // modulators are listed after what they modulate
  const env = ops.map(o => ({
    atk: Math.max(1, Math.round(sr * (o.attackMs ?? 0.5) / 1000)),
    d: o.decay ? Math.exp(-1 / (sr * o.decay)) : 1, s: o.sustain ?? 0,
    r: o.release ? Math.exp(-1 / (sr * o.release)) : 1, x: 1, y: 1,
  }));
  const mod = new Float64Array(ops.length);
  for (let i = 0; i < n; i++) {
    const g = glide ? glide(i / sr) : 1;
    mod.fill(0);
    let sum = 0;
    for (const k of order) {
      const o = ops[k], e = env[k];
      const amp = fade(i, e.atk) * (e.s + (1 - e.s) * e.x) * e.y;
      e.x *= e.d; e.y *= e.r;
      ph[k] += TAU * freq[k] * g / sr;
      if (ph[k] > 1e4) ph[k] %= TAU;
      const fb = o.feedback ? o.feedback * 0.5 * (val[k] + prev[k]) : 0; // averaged: tames feedback's buzz
      prev[k] = val[k];
      val[k] = Math.sin(ph[k] + mod[k] + fb * Math.PI);
      if (o.to == null) sum += amp * level[k] * val[k];
      else mod[o.to] += amp * level[k] * val[k];
    }
    out[i] = sum;
  }
  return out;
}
