// Measurements for the audio tests. All assume 48 kHz.
import { SVF } from "../../_site/utilities/tempo/engine/dsp.js";

export const SR = 48000;
export const db = x => 20 * Math.log10(Math.max(x, 1e-12));
export const peak = a => { let m = 0; for (const v of a) m = Math.max(m, Math.abs(v)); return m; };

function biquad(a, [b0, b1, b2], [, a1, a2]) {
  const out = new Float32Array(a.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y; out[i] = y;
  }
  return out;
}

/** ITU-R BS.1770 K-weighting at 48 kHz: the head's high shelf, then a 38 Hz high-pass. */
export const kWeight = a => biquad(
  biquad(a, [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]),
  [1, -2, 1], [1, -1.99004745483398, 0.99007225036621]);

/** A phone speaker, roughly: 4th-order Butterworth high-pass at 450 Hz. */
export function phone(a) {
  const f1 = new SVF(SR), f2 = new SVF(SR), out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = f2.step(f1.step(a[i], 450, 0.5412).hp, 450, 1.3066).hp;
  return out;
}

/** Loudest mean square over a window (ms), stepped every 10 ms, in dB. */
export function maxLevel(a, winMs) {
  const w = Math.round(SR * winMs / 1000), step = Math.round(SR * 0.01);
  const sq = new Float64Array(a.length + 1);
  for (let i = 0; i < a.length; i++) sq[i + 1] = sq[i] + a[i] * a[i];
  let best = 0;
  for (let i = 0; i + w <= a.length; i += step) best = Math.max(best, (sq[i + w] - sq[i]) / w);
  if (a.length < w) best = sq[a.length] / w;
  return 10 * Math.log10(Math.max(best, 1e-24));
}

/** Momentary loudness (BS.1770, 400 ms), in LUFS. */
export const momentary = a => -0.691 + maxLevel(kWeight(a), 400);
/** The same, as a phone speaker would play it. */
export const phoneLoudness = a => -0.691 + maxLevel(kWeight(phone(a)), 400);
/** Mean level of a stretch, in dB. */
export function level(a) { let s = 0; for (const v of a) s += v * v; return 10 * Math.log10(Math.max(s / a.length, 1e-24)); }

/** In-place radix-2 FFT of re/im (length a power of two). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** Share of energy from lo up to hi Hz, from Hann-windowed 2048-point frames. */
export function bandShare(a, lo, hi = Infinity) {
  const N = 2048;
  let band = 0, all = 0;
  const frames = Math.max(1, Math.floor((a.length - N) / (N / 2)) + 1);
  for (let f = 0; f < frames; f++) {
    const re = new Float64Array(N), im = new Float64Array(N), off = f * N / 2;
    for (let i = 0; i < N; i++) re[i] = (a[off + i] ?? 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
    fft(re, im);
    for (let k = 1; k < N / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k], fr = k * SR / N;
      all += p; if (fr >= lo && fr < hi) band += p;
    }
  }
  return all ? band / all : 0;
}

/** Share of energy at or above a frequency. */
export const shareAbove = (a, hz) => bandShare(a, hz);

/**
 * The fundamental near an expected pitch, by autocorrelation over a window (ms) centred on a swing
 * time: the best lag within ±30 % of the expected period, refined by parabolic interpolation.
 */
export function freqAround(r, ms, winMs = 16, expectHz) {
  const at = t => Math.round((t - r.startMs) * r.sampleRate / 1000), a = r.left;
  const i0 = at(ms - winMs / 2), n = at(ms + winMs / 2) - i0;
  const lo = Math.floor(r.sampleRate / (expectHz * 1.3)), hi = Math.ceil(r.sampleRate / (expectHz / 1.3));
  const ac = lag => { let sum = 0, e0 = 0, e1 = 0; for (let i = 0; i < n - lag; i++) { const x = a[i0 + i], y = a[i0 + i + lag]; sum += x * y; e0 += x * x; e1 += y * y; } return sum / Math.sqrt(e0 * e1 + 1e-30); };
  let best = lo, bestV = -Infinity;
  for (let lag = lo; lag <= hi; lag++) { const v = ac(lag); if (v > bestV) { bestV = v; best = lag; } }
  const y0 = ac(best - 1), y2 = ac(best + 1), shift = (y0 - y2) / (2 * (y0 - 2 * bestV + y2));
  return r.sampleRate / (best + (Number.isFinite(shift) ? shift : 0));
}
