// What each sound is made of. Sweep voices are additive (a table of harmonics, band-limited and
// softened above 2.5 kHz) or noise through a band-pass that follows the pitch. Impacts and
// metronome voices are modal: a few damped partials plus a short filtered noise transient, faded to
// silence at the end of their buffer. Levels are matched by ear (BS.1770 momentary loudness) in the
// CALIBRATION tables; tests/audio.test.js holds them to it.
import { SVF, noise, fade } from "./dsp.js";
import { fmTone } from "./fm.js";

/**
 * Sweep timbres. partials: [harmonic, amplitude]; low: extra harmonics that only sound while the
 * pitch is low (so a phone speaker, which cannot play a low fundamental, still hears it); chorus: a
 * detuned copy panned left and right; air: the whoosh's tracking band-pass noise.
 */
export const SWEEP_VOICES = {
  warm:   { partials: [[1, 1], [2, 0.3], [3, 0.12], [4, 0.05], [5, 0.025]], sub: 0.06, chorus: 0.3, cents: 4, gain: 0.82 },
  bright: { partials: [[1, 1], [2, 0.5], [3, 0.33], [4, 0.24], [5, 0.16], [6, 0.1], [7, 0.06], [8, 0.04]], sub: 0, chorus: 0.25, cents: 5, gain: 0.67 },
  reed:   { partials: [[1, 1], [3, 0.36], [5, 0.19], [7, 0.11], [9, 0.06], [11, 0.03]], sub: 0, chorus: 0.2, cents: 3, gain: 0.78 },
  pure:   { partials: [[1, 1]], low: [[2, 0.35], [3, 0.15]], sub: 0, chorus: 0, cents: 0, gain: 0.84 },
  // FM (Chowning's brass and a breathy flute): one modulator at the carrier's own pitch, whose index
  // follows the swing's energy [quiet at takeaway, full at impact], so the tone brightens as it builds.
  // low: extra index on the lowest notes, for a phone speaker (default 1.1).
  brass:  { fm: { ratio: 1, index: [0.7, 2.2] }, partials: [[1, 1]], sub: 0, chorus: 0.2, cents: 4, gain: 0.93 },
  flute:  { fm: { ratio: 1, index: [0.2, 0.6], low: 1.9 }, partials: [[1, 1]], sub: 0, chorus: 0, cents: 0, gain: 0.96, air: { ratio: 2, q: 2.2, level: 0.35, spread: 0.3 } },
  whoosh: { partials: [[1, 0.22]], low: [[2, 0.3]], sub: 0, chorus: 0, cents: 0, gain: 1.9, air: { ratio: 2.6, q: 3.2, level: 1.5, spread: 0.3 } },
};

const TAU = 2 * Math.PI;
const END_FADE_MS = 50;

/** A buffer long enough for every mode to fall 87 dB (10 time constants), plus the end fade. */
const sized = (sr, taus, minS = 0) => new Float32Array(Math.round(sr * (Math.max(minS, 10 * Math.max(...taus)) + END_FADE_MS / 1000)));

/** Fade the last 50 ms to silence, so nothing stops with a step. */
function endFade(out, sr) {
  const n = Math.min(out.length, Math.round(sr * END_FADE_MS / 1000));
  for (let i = 0; i < n; i++) out[out.length - 1 - i] *= fade(i, n);
  return out;
}

/** Damped partials: [frequency Hz, amplitude, decay time constant s], each with a raised-cosine attack. */
function modes(out, sr, list, { attackMs = 0.6 } = {}) {
  const atk = Math.max(1, Math.round(sr * attackMs / 1000));
  for (const [f0, amp, tau] of list) {
    if (f0 >= sr * 0.45) continue;
    const n = Math.min(out.length, Math.round(sr * tau * 10)), k = TAU * f0 / sr, d = Math.exp(-1 / (sr * tau));
    let env = amp;
    for (let i = 0; i < n; i++) { out[i] += env * fade(i, atk) * Math.sin(k * i); env *= d; }
  }
}

/** A filtered noise burst ("bp", "hp" or "lp" at a cutoff), decaying with a time constant. */
function burst(out, sr, seed, { cutoff, q = 0.9, mode = "bp", amp, tau, offsetMs = 0, attackMs = 0.3 }) {
  const rnd = noise(seed), f = new SVF(sr), off = Math.round(sr * offsetMs / 1000);
  const atk = Math.max(1, Math.round(sr * attackMs / 1000)), n = Math.round(sr * tau * 10);
  for (let i = 0; i < n && off + i < out.length; i++) {
    const y = f.step(rnd(), cutoff, q)[mode];
    out[off + i] += amp * Math.exp(-i / sr / tau) * fade(i, atk) * y;
  }
}

/** Soft saturation, for harmonics a phone speaker can play. */
function drive(out, amount) {
  const norm = Math.tanh(amount);
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i] * amount) / norm;
  return out;
}

/** Partials above 2.5 kHz are softened, steeper the higher they go, so nothing turns shrill. */
export const soften = f => f <= 2500 ? 1 : Math.pow(2500 / f, 1.5);
const soft = list => list.map(([f, a, tau]) => [f, a * soften(f), tau]);

const mix = (out, layer, g = 1) => { const n = Math.min(out.length, layer.length); for (let i = 0; i < n; i++) out[i] += g * layer[i]; return out; };

/** An FM note, sized to ring out: 10 time constants of its longest carrier, plus the end fade. */
function fm(sr, hz, ops, maxHz = 4000) {
  const longest = Math.max(...ops.filter(o => o.to == null).map(o => o.decay));
  return fmTone(sr, hz, { ops, seconds: 10 * longest + END_FADE_MS / 1000, maxHz });
}

// ---------------------------------------------------------------------------------------------
// Impacts: each a mono buffer starting at the hit.

const DESIGNS = {
  // Titanium driver: a short, hollow ping spread over 2.5 to 6.5 kHz with a 1.35 kHz body and a
  // crack. The ring is short (35 ms) so it reads as a strike, not a notification ding, and its
  // main mode sits at 3330 Hz, clear of the sweep's third harmonic at C6 (3141 Hz).
  ping(sr) {
    const list = [[3330, 0.42, 0.035], [3980, 0.3, 0.028], [4870, 0.2, 0.02], [6420, 0.1, 0.012],
      [2550, 0.15, 0.02], [5600, 0.1, 0.015], [1350, 0.25, 0.012], [420, 0.22, 0.018]];
    const out = sized(sr, list.map(m => m[2]), 0.3);
    modes(out, sr, list);
    burst(out, sr, 11, { cutoff: 3500, q: 0.7, amp: 0.8, tau: 0.0015 });
    return out;
  },
  // Forged iron, struck flush: the click and the mid "tock" carry it; the 190 Hz thump is a
  // separate, driven layer, so it adds weight without muddying the click.
  flush(sr) {
    const out = sized(sr, [0.03], 0.3), low = new Float32Array(out.length);
    burst(out, sr, 21, { cutoff: 3200, q: 0.8, amp: 1.4, tau: 0.0025 });
    modes(out, sr, [[1180, 0.36, 0.022], [2710, 0.35, 0.012], [4100, 0.2, 0.006]]);
    modes(low, sr, [[190, 0.2, 0.028], [380, 0.12, 0.02]]);
    return drive(mix(out, drive(low, 1.6)), 1.5); // a light overall drive keeps the click's peak in check
  },
  // Persimmon wood: a quick "thock". Two close body modes and a low-passed breath of noise for the "th".
  wood(sr) {
    const list = [[820, 0.62, 0.028], [1150, 0.3, 0.02], [2260, 0.3, 0.02], [3960, 0.06, 0.009], [520, 0.2, 0.03]];
    const out = sized(sr, list.map(m => m[2]), 0.3);
    modes(out, sr, list);
    burst(out, sr, 31, { cutoff: 1200, q: 0.7, mode: "lp", amp: 0.5, tau: 0.003 });
    return drive(out, 1.4); // a little saturation: woodier, and the first peak stays in check
  },
  // A deep hit: a falling sine for headphones, plus a driven mid body and a knock, so a phone
  // speaker (which plays almost nothing under 300 Hz) still hears a thud.
  boom(sr) {
    const out = new Float32Array(Math.round(sr * 1.2)), mid = new Float32Array(out.length);
    let ph = 0, phM = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sr, f = 56 + 100 * Math.exp(-t / 0.035), fm = 420 + 380 * Math.exp(-t / 0.025);
      const atk = fade(i, Math.round(sr * 0.0008));
      ph += TAU * f / sr; phM += TAU * fm / sr;
      out[i] = Math.exp(-t / 0.17) * atk * Math.sin(ph);
      mid[i] = Math.exp(-t / 0.05) * atk * Math.sin(phM);
    }
    drive(out, 3.2); drive(mid, 3.0);
    const knock = new Float32Array(out.length);
    burst(knock, sr, 41, { cutoff: 1100, q: 0.8, amp: 1.3, tau: 0.007 });
    for (let i = 0; i < out.length; i++) out[i] = 0.15 * out[i] + 0.75 * mid[i] + knock[i];
    return out;
  },
  // A dry clap: three spikes about a millisecond wide, 8 and 9 ms apart, then a short room-like tail.
  snap(sr) {
    const out = sized(sr, [0.04], 0.35);
    burst(out, sr, 51, { cutoff: 1500, q: 1.1, amp: 1.0, tau: 0.0018, offsetMs: 0 });
    burst(out, sr, 52, { cutoff: 1350, q: 1.1, amp: 0.85, tau: 0.0018, offsetMs: 8 });
    burst(out, sr, 53, { cutoff: 1250, q: 1.0, amp: 0.9, tau: 0.0018, offsetMs: 17 });
    burst(out, sr, 54, { cutoff: 1100, q: 0.7, amp: 0.5, tau: 0.04, offsetMs: 17 });
    return drive(out, 5); // round the spikes so it plays as loud as the rest
  },
  // A bell at C6: a quick strike, then the fundamental rings and the upper partials fade fast, so it stays sweet.
  chime(sr) {
    const f = 1047;
    const list = [[f, 0.42, 0.32], [f * 2.0, 0.18, 0.12], [f * 2.76, 0.15, 0.06], [f * 5.4, 0.06, 0.025], [f * 0.5, 0.1, 0.25],
      [f * 1.5, 0.3, 0.01], [f * 2.0, 0.25, 0.008]]; // the strike: two quick partials, so the hit is heard at once
    const out = sized(sr, list.map(m => m[2]));
    modes(out, sr, soft(list), { attackMs: 1.2 });
    return out;
  },
  // A sparkle: a quick FM bell arpeggio up a major triad on C6, the "good shot" flourish of an arcade
  // golf game. Each note is short, and the index falls fast, so the shimmer is in the first moment only.
  sparkle(sr) {
    const notes = [[1047, 0, 1], [1319, 40, 0.8], [1568, 80, 0.7]];
    const out = new Float32Array(Math.round(sr * (0.08 + 10 * 0.07 + END_FADE_MS / 1000)));
    for (const [hz, ms, a] of notes) {
      const note = fm(sr, hz, [
        { ratio: 1, level: a, attackMs: 0.6, decay: 0.07 },
        { ratio: 2, level: 0.8, to: 0, attackMs: 0.6, decay: 0.03 },
      ], 5000);
      mix(out.subarray(Math.round(sr * ms / 1000)), note);
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Metronome voices: each a mono buffer at a pitch. Soft attacks (at least 1 ms to the peak), no
// energy to speak of above 4 kHz, and a natural decay, because they repeat hundreds of times.

const TONES = {
  // A marimba bar: the fundamental with the bar's 3.93 and 9.2 overtones and a felt mallet.
  marimba(sr, hz) {
    const list = [[hz, 1, 0.11], [hz * 3.93, 0.25, 0.012], [hz * 9.2, 0.08, 0.004]];
    const out = sized(sr, [0.11]);
    modes(out, sr, soft(list), { attackMs: 1.5 });
    burst(out, sr, 61, { cutoff: 900, q: 0.7, mode: "lp", amp: 0.12, tau: 0.002, attackMs: 1.5 });
    return out;
  },
  // A rounded sine beep with a touch of second harmonic.
  soft(sr, hz) {
    const out = sized(sr, [0.07]);
    modes(out, sr, soft([[hz, 1, 0.07], [hz * 2, 0.1, 0.03]]), { attackMs: 3 });
    return out;
  },
  // A thumb piano tine: a ringing fundamental, a quick metallic overtone, a soft pluck.
  kalimba(sr, hz) {
    const out = sized(sr, [0.16]);
    modes(out, sr, soft([[hz, 1, 0.16], [hz * 2, 0.06, 0.05], [hz * 5.9, 0.18, 0.01]]), { attackMs: 1.2 });
    burst(out, sr, 71, { cutoff: 1200, q: 0.7, mode: "lp", amp: 0.08, tau: 0.002, attackMs: 1.2 });
    return out;
  },
  // FM voices, after the classic FM chips. The index (the brightness) falls faster than the note,
  // so each one opens with a little colour and settles to a near-pure tone.
  // An electric piano tine: a warm 1:1 body with a short 3:1 "tine" transient on a second carrier.
  tine: (sr, hz) => fm(sr, hz, [
    { ratio: 1, level: 1, attackMs: 1.5, decay: 0.22 },
    { ratio: 1, level: 0.25, attackMs: 1.5, decay: 0.015 },
    { ratio: 1, level: 1.3, to: 0, attackMs: 1.5, decay: 0.12 },
    { ratio: 3, level: 1.2, to: 1, attackMs: 1, decay: 0.01 },
  ]),
  // A soft bell: an inharmonic 1:1.4 pair, so it rings like metal, with the index dying away first.
  bell: (sr, hz) => fm(sr, hz, [
    { ratio: 1, level: 1, attackMs: 1.5, decay: 0.3 },
    { ratio: 1.4, level: 1.6, to: 0, attackMs: 1.5, decay: 0.1 },
  ]),
  // A pluck: a 1:2 pair (odd and even harmonics) with a quick index fall, like a picked string.
  pluck: (sr, hz) => fm(sr, hz, [
    { ratio: 1, level: 1, attackMs: 1.2, decay: 0.15 },
    { ratio: 2, level: 1.4, to: 0, attackMs: 1.2, decay: 0.035 },
  ]),
  // A hollow wood block, rounded off so it knocks rather than clicks.
  woodblock(sr, hz) {
    const out = sized(sr, [0.03], 0.25);
    modes(out, sr, soft([[hz, 1, 0.028], [hz * 2.3, 0.25, 0.012], [hz * 0.62, 0.2, 0.02]]), { attackMs: 1.1 });
    burst(out, sr, 81, { cutoff: 1500, q: 0.7, mode: "lp", amp: 0.25, tau: 0.0015, attackMs: 1.1 });
    return out;
  },
  // A water drop: a sine that rises into its pitch over 30 ms and fades.
  drop(sr, hz) {
    const out = sized(sr, [0.06]), atk = Math.round(sr * 0.0015);
    let ph = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / sr, f = hz * (1 - 0.38 * Math.exp(-t / 0.01));
      ph += TAU * f / sr;
      out[i] = Math.exp(-t / 0.06) * fade(i, atk) * (Math.sin(ph) + 0.08 * Math.sin(2 * ph));
    }
    return out;
  },
};

/**
 * Gains that match every sound by ear: impacts at −21 LUFS momentary (the chime, which rings rather
 * than strikes, 1 dB over so its first moment stands out of the sweep), metronome voices 3 dB under
 * them. Change a design, re-measure (node tools/calibrate.mjs) and update its gain here.
 */
const CALIBRATION = { ping: 0.759, flush: 0.768, wood: 0.667, boom: 0.375, snap: 0.88, chime: 0.487, sparkle: 0.248 };
const TONE_CALIBRATION = { marimba: 0.253, tine: 0.19, bell: 0.151, pluck: 0.191, kalimba: 0.21, woodblock: 0.496, soft: 0.323, drop: 0.347 };

const scaled = (out, g, sr) => { for (let i = 0; i < out.length; i++) out[i] *= g; return endFade(out, sr); };

export const IMPACT_SOUNDS = Object.fromEntries(Object.entries(DESIGNS).map(([name, make]) =>
  [name, sr => scaled(make(sr), CALIBRATION[name], sr)]));

export const TONE_SOUNDS = Object.fromEntries(Object.entries(TONES).map(([name, make]) =>
  [name, (sr, hz) => scaled(make(sr, hz), TONE_CALIBRATION[name], sr)]));
