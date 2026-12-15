// A spec in, one swing cycle of stereo samples out. Everything you hear (playing, looping,
// scrubbing, playing backward, downloading) is one of these buffers.
import { timeline, pitchOn } from "./model.js";
import { SVF, noise, fade, room, limit } from "./dsp.js";
import { carsonIndex } from "./fm.js";
import { SWEEP_VOICES, IMPACT_SOUNDS, TONE_SOUNDS, soften } from "./voices.js";

export const CEILING = Math.pow(10, -1 / 20); // −1 dBFS
const SWEEP_LEVEL = 0.15;   // under the impacts, so every impact stands out of the sweep, even on a phone
const TAKEAWAY_TICK = Math.pow(10, -10 / 20);
const ALL_PARTS = { sweep: true, impact: true, beats: true };

/** The count-in pitch: the impact pitch moved by octaves into 700-1400 Hz, so the two agree. */
export function countInHz(s) {
  let hz = s.impactHz;
  while (hz < 700) hz *= 2;
  while (hz >= 1400) hz /= 2;
  return hz;
}

/** Loudness through the swing: builds on the way back, swells into impact, fades through. */
export function sweepLevel(s, t, ms) {
  if (ms < 0) return 0;
  const release = Math.max(s.followMs, 12);
  if (ms > t.impact + release) return 0;
  let a;
  if (ms <= t.top) a = 0.36 + 0.3 * (ms / s.backMs);
  else if (ms <= t.downStart) a = 0.66;
  else if (ms <= t.impact) { const p = (ms - t.downStart) / s.downMs; a = 0.66 + 0.5 * p * p; }
  else {
    const u = (ms - t.impact) / release;
    a = (1 - u) * (1 - u) * Math.exp(-1.5 * u);
    if (s.impact !== "none") a *= 1 - 0.4 * Math.min(1, (ms - t.impact) / 3) * Math.exp(-(ms - t.impact) / 90);
  }
  // A 5 dB dip over 40 ms at the top, so the turn from backswing to downswing is heard.
  const d = Math.abs(ms - t.top);
  if (d < TOP_DIP_MS) a *= 1 - (1 - TOP_DIP) * (0.5 + 0.5 * Math.cos(Math.PI * d / TOP_DIP_MS));
  return a * fade(ms, 15);
}
const TOP_DIP = Math.pow(10, -5 / 20), TOP_DIP_MS = 20;

/** 0 through the backswing and the pause, rising to 1 at impact. */
const downProgress = (s, t, ms) => ms <= t.downStart ? 0 : Math.min(1, (ms - t.downStart) / s.downMs);

/** Equal-loudness tilt: high notes sound louder at the same level, so they are played a little softer. */
const tilt = hz => Math.min(1.2, Math.max(0.75, Math.pow(hz / 440, -0.12)));
const clamp01 = x => Math.min(1, Math.max(0, x));

/**
 * Where the sweep sits, −1 (left) to 1 (right): it travels out to the right with the club going
 * back (a right-handed golfer's view, the target on the left), holds there through the pause,
 * comes back to the centre at impact and goes on through to the left.
 */
export function panAt(s, t, ms) {
  if (s.pan === 0 || ms <= 0) return 0;
  if (ms <= t.top) return s.pan * Math.sin(0.5 * Math.PI * ms / s.backMs);
  if (ms <= t.downStart) return s.pan;
  if (ms <= t.impact) return s.pan * Math.cos(0.5 * Math.PI * (ms - t.downStart) / s.downMs);
  return -s.pan * Math.min(1, (ms - t.impact) / Math.max(1, s.followMs * 0.5));
}

/** Equal-power gains for a position, √2 each at the centre so a centred sweep is unchanged. */
const panGains = x => { const a = (x + 1) * Math.PI / 4; return [Math.SQRT2 * Math.cos(a), Math.SQRT2 * Math.sin(a)]; };

const FM_MAX_HZ = 4500; // FM sidebands are capped (Carson's rule) under this: bright, never shrill
const FM_LOW_INDEX = 1.1; // extra index at the lowest notes
const AIR_MAX_HZ = 2500; // the whoosh's band never climbs into hiss
const BLOCK = 32; // pitch and level are worked out every 32 samples and interpolated in between

/** Σ w[h]·sin(h·θ) for h = from..H, by the Chebyshev recurrence: one sin and one cos per call. */
function harmonics(theta, w, from) {
  const c2 = 2 * Math.cos(theta);
  let prev = 0, cur = Math.sin(theta), sum = 0;
  for (let h = 1; h < w.length; h++) {
    if (h >= from) sum += w[h] * cur;
    const next = c2 * cur - prev; prev = cur; cur = next;
  }
  return sum;
}

function addSweep(s, t, L, R, sr, toSwingMs, toSample) {
  const v = SWEEP_VOICES[s.voice], low = v.low ?? [];
  const H = Math.max(...v.partials.map(p => p[0]), ...low.map(p => p[0])) + 1;
  const amp = new Float64Array(H), lowAmp = new Float64Array(H), w = new Float64Array(H);
  for (const [h, a] of v.partials) amp[h] = a;
  for (const [h, a] of low) lowAmp[h] = a;
  const detA = Math.pow(2, -v.cents / 1200), detB = Math.pow(2, v.cents / 1200), nyq = sr * 0.45;
  const air = v.air && { l: new SVF(sr), r: new SVF(sr), nc: noise(6), nl: noise(7), nr: noise(8), norm: 1 / Math.sqrt(1 + v.air.spread ** 2) };
  const k = 2 * Math.PI / sr, level = SWEEP_LEVEL * v.gain, release = Math.max(s.followMs, 12);
  const pitch = ms => pitchOn(s, t, ms) ?? s.impactHz;
  const a0 = toSample(0), a1 = toSample(t.impact + release);
  const i0 = Math.max(0, Math.min(a0, a1) - 1), i1 = Math.min(L.length, Math.max(a0, a1) + 1);
  const fm = v.fm;
  let th = 0, thA = 0, thB = 0, thSub = 0, thM = 0, thMA = 0, thMB = 0;
  for (let b = i0; b < i1; b += BLOCK) {
    const e = Math.min(i1, b + BLOCK), msB = toSwingMs(b), msE = toSwingMs(e);
    const hzB = pitch(msB), hzE = pitch(msE);
    const gB = sweepLevel(s, t, msB) * level * tilt(hzB), gE = sweepLevel(s, t, msE) * level * tilt(hzE);
    if (gB === 0 && gE === 0) continue;
    const hz = Math.max(hzB, hzE), p = downProgress(s, t, msB);
    // Low notes: a phone speaker cannot play the fundamental, so part of its energy moves up into
    // the harmonics it can play (the power stays about the same).
    const lowness = clamp01((520 - hz) / 260), lift = 1 + 2.2 * lowness;
    const lowOn = clamp01((650 - hz) / 150);            // the low-only harmonics fade out by 650 Hz
    const open = 0.7 + 0.3 * p;                         // the tone opens up through the downswing
    let before = 0, after = 0;
    for (let h = 1; h < H; h++) {
      const f = hz * h * detB;
      const band = f >= nyq ? 0 : f > nyq * 0.8 ? (nyq - f) / (nyq * 0.2) : 1;
      const base = (h === 1 ? amp[1] : (amp[h] + lowAmp[h] * lowOn) * open * soften(f)) * band;
      w[h] = h === 1 ? base * (1 - 0.55 * lowness) : base * (h <= 4 ? lift : 1);
      before += base * base; after += w[h] * w[h];
    }
    if (after > 0) { const keep = Math.sqrt(before / after); for (let h = 1; h < H; h++) w[h] *= keep; }
    const back = clamp01(msB / s.backMs);
    const airLevel = air ? v.air.level * (0.62 + 0.18 * back + 0.4 * p) : 0;  // quiet going back, a swoosh coming down
    // FM: the index follows the swing's energy. Low notes get extra index, so their energy moves up
    // into harmonics a phone speaker can play (the FM counterpart of the additive voices' lift).
    const energy = clamp01(0.35 * back + 0.65 * p);
    const index = fm ? carsonIndex(fm.index[0] + (fm.index[1] - fm.index[0]) * energy + (fm.low ?? FM_LOW_INDEX) * lowness, hz, hz * fm.ratio, FM_MAX_HZ) : 0;
    const [plB, prB] = panGains(panAt(s, t, msB)), [plE, prE] = panGains(panAt(s, t, msE));
    for (let i = b; i < e; i++) {
      const u = (i - b) / BLOCK, f0 = hzB + (hzE - hzB) * u, g = gB + (gE - gB) * u;
      th += k * f0; thA += k * f0 * detA; thB += k * f0 * detB;
      if (th > 1e4) { th %= 2 * Math.PI; thA %= 2 * Math.PI; thB %= 2 * Math.PI; }
      let l, r;
      if (fm) {
        thM += k * f0 * fm.ratio; thMA += k * f0 * fm.ratio * detA; thMB += k * f0 * fm.ratio * detB;
        if (thM > 1e4) { thM %= 2 * Math.PI; thMA %= 2 * Math.PI; thMB %= 2 * Math.PI; }
        l = r = Math.sin(th + index * Math.sin(thM));
        if (v.chorus) { l += v.chorus * Math.sin(thA + index * Math.sin(thMA)); r += v.chorus * Math.sin(thB + index * Math.sin(thMB)); }
      } else {
        l = r = harmonics(th, w, 1);
        if (v.chorus) { l += v.chorus * harmonics(thA, w, 2); r += v.chorus * harmonics(thB, w, 2); }
      }
      if (v.sub) { thSub += k * f0 * 0.5; const sub = v.sub * Math.sin(thSub); l += sub; r += sub; }
      if (air) {
        // One shared noise with a little independent noise per side: wide, but it sums to mono.
        const c = Math.min(AIR_MAX_HZ, f0 * v.air.ratio), norm = airLevel * air.norm / Math.sqrt(v.air.q * c / 1000), shared = air.nc();
        l += norm * air.l.step(shared + v.air.spread * air.nl(), c, v.air.q).bp;
        r += norm * air.r.step(shared + v.air.spread * air.nr(), c, v.air.q).bp;
      }
      L[i] += g * l * (plB + (plE - plB) * u); R[i] += g * r * (prB + (prE - prB) * u);
    }
  }
}

function addAt(L, R, buf, at, gain = 1) {
  for (let i = 0; i < buf.length; i++) {
    const j = at + i;
    if (j < 0) continue;
    if (j >= L.length) break;
    L[j] += buf[i] * gain; R[j] += buf[i] * gain;
  }
}

/**
 * Render one cycle.
 *  direction "forward": sample 0 is the first count-in beat (startMs = timeline start).
 *  direction "reverse": the swing plays from the end of the follow-through back to takeaway, then
 *    the rest; startMs is 0 and elapsed time e maps to swing time followEnd − e. Impacts and beeps
 *    still sound the right way round.
 *  wrap: fold the room tail onto the start, so the buffer loops seamlessly; otherwise the tail is
 *    appended after the cycle.
 *  parts: which layers to include (tests and auditions isolate them).
 */
export function render(spec, { sampleRate: sr = 48000, direction = "forward", wrap = false, parts = ALL_PARTS, tailMs = 2500 } = {}) {
  const s = spec, t = timeline(s), fwd = direction === "forward";
  const click = s.sound === "click";
  const lengthMs = fwd || click ? t.lengthMs : t.followEnd + s.restMs;
  const startMs = fwd ? t.start : 0;
  const n = Math.round(lengthMs * sr / 1000), tail = wrap ? 0 : Math.round(tailMs * sr / 1000);
  const L = new Float32Array(n + Math.round(tailMs * sr / 1000)), R = new Float32Array(L.length);
  const toSwingMs = fwd ? i => startMs + i * 1000 / sr : i => t.followEnd - i * 1000 / sr;
  const toSample = ms => Math.round((fwd ? ms - startMs : t.followEnd - ms) * sr / 1000);

  if (parts.sweep && !click) addSweep(s, t, L, R, sr, toSwingMs, toSample);
  const tone = hz => TONE_SOUNDS[s.toneVoice](sr, hz);
  if (parts.beats && fwd && t.beats.length) {
    const beat = tone(countInHz(s));
    for (const b of t.beats) addAt(L, R, beat, toSample(b));
    addAt(L, R, beat, toSample(0), TAKEAWAY_TICK); // a soft tick where the sweep starts
  }
  if (parts.beats && click) addAt(L, R, tone(countInHz(s)), 0); // the metronome: one click, at the start of the beat
  if (parts.impact && !click && s.impact !== "none") addAt(L, R, IMPACT_SOUNDS[s.impact](sr), toSample(t.impact));

  if (s.room > 0) {
    const send = new Float32Array(L.length);
    for (let i = 0; i < send.length; i++) send[i] = 0.5 * (L[i] + R[i]);
    room(send, L, R, sr, { size: 0.45, damp: 0.55, wet: s.room });
  }

  let left = L, right = R;
  if (wrap) {
    left = L.slice(0, n); right = R.slice(0, n);
    for (let i = n; i < L.length; i++) { left[(i - n) % n] += L[i]; right[(i - n) % n] += R[i]; }
  } else if (tail < L.length - n) {
    left = L.subarray(0, n + tail); right = R.subarray(0, n + tail);
  }
  limit(left, right, sr, CEILING);
  return { left, right, sampleRate: sr, startMs, lengthMs, direction };
}

/**
 * One sound on its own, for trying it out: { impact }, { toneVoice } (at the count-in pitch) or
 * { voice } (one swing of the sweep, no count-in and no impact), in the spec's room.
 */
export function audition(spec, which, sr = 48000) {
  if (which.voice) {
    const s = { ...spec, voice: which.voice, sound: "sweep", countIn: 0, impact: "none", restMs: 0 };
    return render(s, { sampleRate: sr, parts: { sweep: true }, tailMs: 400 });
  }
  const mono = which.impact ? IMPACT_SOUNDS[which.impact](sr) : TONE_SOUNDS[which.toneVoice](sr, countInHz(spec));
  const left = new Float32Array(mono.length + Math.round(sr * 0.4));
  left.set(mono);
  const right = left.slice();
  if (spec.room > 0) room(left.slice(), left, right, sr, { size: 0.45, damp: 0.55, wet: spec.room });
  limit(left, right, sr, CEILING);
  return { left, right, sampleRate: sr, startMs: 0, lengthMs: left.length * 1000 / sr, direction: "forward" };
}
