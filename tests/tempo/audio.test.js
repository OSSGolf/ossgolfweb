// Measured checks on real renders: levels, timing, pitch, clicks, loops, loudness by ear and on a
// phone speaker, smoothness. "Phone" is a 4th-order 450 Hz high-pass; loudness is BS.1770 K-weighted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultSpec, normalize, timeline, pitchAt, VOICES, IMPACTS, TONE_VOICES } from "../../_site/utilities/tempo/engine/model.js";
import { render, CEILING, countInHz, audition } from "../../_site/utilities/tempo/engine/render.js";
import { IMPACT_SOUNDS, TONE_SOUNDS } from "../../_site/utilities/tempo/engine/voices.js";
import { SR, db, peak, phone, level, momentary, phoneLoudness, shareAbove, bandShare, freqAround, kWeight } from "./measure.js";

const HITS = IMPACTS.filter(i => i !== "none");
const idx = (r, ms) => Math.round((ms - r.startMs) * r.sampleRate / 1000);
const slice = (r, a, b) => r.left.subarray(Math.max(0, idx(r, a)), idx(r, b));
/** Both channels through a filter (K-weighting, the phone), for loudness of the whole stereo sound. */
const both = (r, f) => ({ ...r, left: f(r.left), right: f(r.right) });
/** Level of both channels between two times, power-summed as BS.1770 does, in dB per channel. */
const lv = (r, a, b) => {
  const i0 = Math.max(0, idx(r, a)), i1 = idx(r, b), p = ch => Math.pow(10, level(ch.subarray(i0, i1)) / 10);
  return 10 * Math.log10((p(r.left) + p(r.right)) / 2);
};
const quiet = { room: 0 };
const spread = xs => Math.max(...xs) - Math.min(...xs);
const fmt = pairs => pairs.map(([k, v]) => `${k} ${v.toFixed(1)}`).join(", ");

// ---- Levels and integrity ----

test("every voice with every impact stays under −1 dBFS and is finite", () => {
  for (const voice of VOICES) for (const impact of IMPACTS) {
    const r = render({ ...defaultSpec(), voice, impact, room: 0.4 }, { sampleRate: SR });
    for (const ch of [r.left, r.right]) {
      assert.ok(ch.every(Number.isFinite), `${voice}/${impact} has NaN`);
      assert.ok(peak(ch) <= CEILING + 1e-6, `${voice}/${impact} peak ${db(peak(ch)).toFixed(2)} dBFS`);
    }
  }
});

test("the render covers one cycle, plus the room tail when not wrapped", () => {
  const s = defaultSpec(), t = timeline(s);
  const wrapped = render(s, { sampleRate: SR, wrap: true });
  assert.equal(wrapped.left.length, Math.round(t.lengthMs * SR / 1000));
  assert.equal(wrapped.startMs, t.start);
  assert.ok(render(s, { sampleRate: SR }).left.length > wrapped.left.length);
});

test("renders are deterministic", () => {
  const s = { ...defaultSpec(), voice: "whoosh", impact: "snap" };
  assert.deepEqual(render(s, { sampleRate: SR }).left, render(s, { sampleRate: SR }).left);
});

test("a wrapped loop joins without a jump", () => {
  for (const voice of VOICES) {
    const r = render({ ...defaultSpec(), voice, restMs: 0, countIn: 0, followMs: 300 }, { sampleRate: SR, wrap: true });
    for (const ch of [r.left, r.right]) assert.ok(Math.abs(ch.at(-1) - ch[0]) < 0.02, `${voice} loop seam ${Math.abs(ch.at(-1) - ch[0])}`);
  }
});

test("every layer sums to mono with under 1 dB lost (phone speakers are close to mono)", () => {
  for (const voice of VOICES) {
    const r = render({ ...defaultSpec(), voice, ...quiet }, { sampleRate: SR, parts: { sweep: true } });
    const mono = r.left.map((v, i) => 0.5 * (v + r.right[i]));
    const loss = 0.5 * (level(r.left) + level(r.right)) - level(mono);
    assert.ok(loss < 1, `${voice} loses ${loss.toFixed(2)} dB in mono`);
  }
});

test("a default cycle renders in under 60 ms", () => {
  const s = defaultSpec();
  render(s, { sampleRate: SR });
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) render({ ...s, voice: VOICES[i % VOICES.length] }, { sampleRate: SR });
  const each = (performance.now() - t0) / 5;
  assert.ok(each < 60, `${each.toFixed(1)} ms per render`);
});

// ---- Timing and pitch ----

// The first sample over 5 % of the window's peak.
const onset = (a, from = 0, share = 0.05) => { const p = peak(a); return from + a.findIndex(v => Math.abs(v) > p * share); };

test("the impact lands within 1 ms of its time", () => {
  for (const impact of HITS) {
    const s = { ...defaultSpec(), impact, ...quiet }, r = render(s, { sampleRate: SR, parts: { impact: true } });
    const ms = r.startMs + onset(r.left) * 1000 / SR;
    assert.ok(Math.abs(ms - timeline(s).impact) <= 1, `${impact} onset at ${ms.toFixed(2)} ms`);
  }
});

test("count-in beats and the metronome click land within 1 ms, with every tone voice", () => {
  for (const toneVoice of TONE_VOICES) {
    // Long phases so one tone has rung out before the next (glass rings for about a second).
    const s = { ...defaultSpec(), toneVoice, impact: "none", backMs: 1500, downMs: 1200, ...quiet }, t = timeline(s);
    const r = render(s, { sampleRate: SR, parts: { beats: true } });
    for (const ms of [...t.beats, 0]) {
      const i0 = Math.max(0, idx(r, ms - 20)), heard = r.startMs + onset(r.left.subarray(i0, idx(r, ms + 150)), i0) * 1000 / SR;
      assert.ok(Math.abs(heard - ms) <= 1, `${toneVoice}: ${ms} heard at ${heard.toFixed(2)}`);
    }
    const c = render(normalize({ ...defaultSpec(), sound: "click", bpm: 40, toneVoice, ...quiet }), { sampleRate: SR, parts: { beats: true } });
    const at = c.startMs + onset(c.left) * 1000 / SR;
    assert.ok(Math.abs(at) <= 1, `${toneVoice}: the click is heard at ${at.toFixed(2)} ms`);
  }
});

test("the count-in matches the backswing by default, so the top lands on the next beat", () => {
  const t = timeline(defaultSpec());
  assert.deepEqual(t.beats.map(b => -b / t.top), [3, 2, 1]);
  const own = timeline({ ...defaultSpec(), countSync: false, countGapMs: 500 });
  assert.deepEqual(own.beats, [-1500, -1000, -500]);
});

test("the count-in pitch is the impact pitch in the 700 to 1400 Hz octave", () => {
  for (const impactHz of [196, 523, 1047, 1568, 2400]) {
    const hz = countInHz({ ...defaultSpec(), impactHz });
    assert.ok(hz >= 700 && hz < 1400, `${impactHz} -> ${hz}`);
    const oct = Math.log2(hz / impactHz);
    assert.ok(Math.abs(oct - Math.round(oct)) < 1e-9, `${impactHz} -> ${hz} is not an octave`);
  }
});

test("the sweep's pitch follows the curve within 2 %, forward and backward", () => {
  const s = { ...defaultSpec(), voice: "pure", ...quiet, pauseMs: 120 }, t = timeline(s);
  const fwd = render(s, { sampleRate: SR, parts: { sweep: true } });
  for (const ms of [60, t.top * 0.5, t.top - 30, t.top + 60, t.downStart + s.downMs * 0.5, t.impact - 20]) {
    const want = pitchAt(s, ms), got = freqAround(fwd, ms, 24, want);
    assert.ok(Math.abs(got / want - 1) < 0.02, `at ${ms} ms: ${got.toFixed(1)} Hz, curve ${want.toFixed(1)} Hz`);
  }
  const rev = render(s, { sampleRate: SR, parts: { sweep: true }, direction: "reverse" });
  assert.equal(rev.startMs, 0);
  for (const ms of [100, t.top * 0.5, t.downStart + s.downMs * 0.5]) {
    const want = pitchAt(s, ms), got = freqAround(rev, t.followEnd - ms, 24, want);
    assert.ok(Math.abs(got / want - 1) < 0.02, `reverse at ${ms} ms: ${got.toFixed(1)} vs ${want.toFixed(1)}`);
  }
});

test("the sweep has no clicks: its slope never jumps past what its harmonics allow", () => {
  for (const s of [
    { ...defaultSpec(), voice: "pure", ...quiet },
    { ...defaultSpec(), voice: "pure", ...quiet, followMs: 0 },
    { ...defaultSpec(), voice: "pure", ...quiet, pauseMs: 300 },
  ]) {
    const r = render(s, { sampleRate: SR, parts: { sweep: true } }), a = r.left, p = peak(a);
    const limit = 2 * Math.PI * Math.max(s.startHz * 3, s.topHz * 2, s.impactHz) / SR * p * 1.15;
    let worst = 0, at = 0;
    for (let i = 1; i < a.length; i++) { const d = Math.abs(a[i] - a[i - 1]); if (d > worst) { worst = d; at = i; } }
    assert.ok(worst <= limit, `step ${worst.toFixed(4)} > ${limit.toFixed(4)} at ${(r.startMs + at * 1000 / SR).toFixed(1)} ms`);
  }
});

// ---- Hearing the swing ----

test("the top of the backswing can be heard: the level dips at least 3 dB there", () => {
  for (const voice of VOICES) {
    const s = { ...defaultSpec(), voice, ...quiet }, t = timeline(s), r = render(s, { sampleRate: SR, parts: { sweep: true } });
    const k = both(r, kWeight);
    const around = (lv(k, t.top - 110, t.top - 60) + lv(k, t.top + 50, t.top + 80)) / 2;
    const dip = around - lv(k, t.top - 8, t.top + 8);
    assert.ok(dip >= 3, `${voice}: dip ${dip.toFixed(1)} dB`);
  }
});

test("the swing builds: at least +2.5 dB through the backswing and +4 dB through the downswing", () => {
  for (const voice of VOICES) {
    const s = { ...defaultSpec(), voice, ...quiet }, t = timeline(s), r = render(s, { sampleRate: SR, parts: { sweep: true } });
    const k = both(r, kWeight);
    const early = lv(k, 60, 200), late = lv(k, t.top - 200, t.top - 60);
    const preDown = lv(k, t.downStart + 15, t.downStart + 60), preHit = lv(k, t.impact - 45, t.impact);
    assert.ok(late - early >= 2.5, `${voice} backswing builds ${(late - early).toFixed(1)} dB`);
    assert.ok(preHit - preDown >= 4, `${voice} downswing builds ${(preHit - preDown).toFixed(1)} dB`);
  }
});

test("on a phone the takeaway is within 10 dB of the moment before impact", () => {
  for (const voice of VOICES) {
    const s = { ...defaultSpec(), voice, ...quiet }, t = timeline(s), r = render(s, { sampleRate: SR, parts: { sweep: true } });
    const p = both(r, phone);
    const gap = lv(p, t.impact - 60, t.impact) - lv(p, 0, 300);
    assert.ok(gap <= 10, `${voice}: takeaway ${gap.toFixed(1)} dB under impact on a phone`);
  }
});

test("sweep voices are balanced within 1.5 dB by ear", () => {
  const l = VOICES.map(voice => {
    const s = { ...defaultSpec(), voice, ...quiet }, r = render(s, { sampleRate: SR, parts: { sweep: true } });
    return [voice, -0.691 + lv(both(r, kWeight), 0, timeline(s).impact)];
  });
  assert.ok(spread(l.map(x => x[1])) <= 1.5, fmt(l));
});

// ---- Impacts ----

test("impacts are matched by ear within 1.5 dB (momentary loudness)", () => {
  const l = HITS.map(i => [i, momentary(IMPACT_SOUNDS[i](SR))]);
  assert.ok(spread(l.map(x => x[1])) <= 1.5, fmt(l));
});

test("on a phone, impacts are matched within 3 dB", () => {
  const l = HITS.map(i => [i, phoneLoudness(IMPACT_SOUNDS[i](SR))]);
  assert.ok(spread(l.map(x => x[1])) <= 3, fmt(l));
});

test("on a phone, every impact stands at least 4 dB over the sweep before it", () => {
  for (const impact of HITS) for (const voice of VOICES) {
    const s = { ...defaultSpec(), impact, voice, ...quiet }, t = timeline(s);
    const sweep = render(s, { sampleRate: SR, parts: { sweep: true } }), hit = render(s, { sampleRate: SR, parts: { impact: true } });
    const margin = level(phone(slice(hit, t.impact, t.impact + 60))) - level(phone(slice(sweep, t.impact - 60, t.impact)));
    assert.ok(margin >= 4, `${impact} over ${voice}: ${margin.toFixed(1)} dB`);
  }
});

test("impacts ring out to silence instead of stopping", () => {
  for (const impact of HITS) {
    const a = IMPACT_SOUNDS[impact](SR), end = a.subarray(a.length - Math.round(SR * 0.01));
    assert.ok(db(peak(end)) - db(peak(a)) < -80, `${impact} ends at ${(db(peak(end)) - db(peak(a))).toFixed(1)} dB`);
  }
});

// ---- Smooth listening ----

test("impacts do not keep ringing in the harsh band: 2 to 5 kHz is 25 dB down 100 ms after the hit", () => {
  for (const impact of HITS) {
    const a = IMPACT_SOUNDS[impact](SR), late = a.subarray(Math.round(SR * 0.1), Math.round(SR * 0.3));
    const share = bandShare(late, 2000, 5000), harsh = level(late) + 10 * Math.log10(Math.max(share, 1e-12));
    assert.ok(harsh - db(peak(a)) <= -25, `${impact}: ${(harsh - db(peak(a))).toFixed(1)} dB re peak`);
  }
});

test("impacts are not piercing: under 25 % of their energy above 5 kHz", () => {
  for (const impact of HITS) {
    const share = shareAbove(IMPACT_SOUNDS[impact](SR).subarray(0, 8192), 5000);
    assert.ok(share < 0.25, `${impact}: ${(share * 100).toFixed(1)} % above 5 kHz`);
  }
});

test("sweep voices stay smooth at a high impact pitch: under 6 % of their energy above 5 kHz", () => {
  for (const voice of VOICES) {
    const s = { ...defaultSpec(), voice, ...quiet, impactHz: 1568 }, t = timeline(s);
    const r = render(s, { sampleRate: SR, parts: { sweep: true } });
    const share = shareAbove(slice(r, t.impact - 90, t.impact + 90), 5000);
    assert.ok(share < 0.06, `${voice}: ${(share * 100).toFixed(1)} % above 5 kHz near impact`);
  }
});

// ---- Metronome voices ----

test("metronome voices are matched by ear within 1.5 dB", () => {
  const l = TONE_VOICES.map(v => [v, momentary(TONE_SOUNDS[v](SR, 784))]);
  assert.ok(spread(l.map(x => x[1])) <= 1.5, fmt(l));
});

test("metronome voices play on a phone: within 3 dB of each other there", () => {
  const l = TONE_VOICES.map(v => [v, phoneLoudness(TONE_SOUNDS[v](SR, 784))]);
  assert.ok(spread(l.map(x => x[1])) <= 3, fmt(l));
});

test("metronome voices sit a little under the impacts (1 to 6 dB)", () => {
  const tones = TONE_VOICES.map(v => momentary(TONE_SOUNDS[v](SR, 784)));
  const hits = HITS.map(i => momentary(IMPACT_SOUNDS[i](SR)));
  const gap = hits.reduce((a, b) => a + b) / hits.length - tones.reduce((a, b) => a + b) / tones.length;
  assert.ok(gap >= 1 && gap <= 6, `impacts are ${gap.toFixed(1)} dB over the tones`);
});

test("metronome voices start softly: at least 1 ms to the peak, at every pitch", () => {
  for (const v of TONE_VOICES) for (const hz of [523, 784, 1047, 1568]) {
    const a = TONE_SOUNDS[v](SR, hz), p = peak(a), at = a.findIndex(x => Math.abs(x) >= p * 0.999);
    assert.ok(at / SR * 1000 >= 1, `${v} at ${hz} Hz peaks after ${(at / SR * 1000).toFixed(2)} ms`);
  }
});

test("metronome voices are smooth: under 3 % of their energy above 4 kHz, at every pitch", () => {
  for (const v of TONE_VOICES) for (const hz of [523, 784, 1047, 1568]) {
    const share = shareAbove(TONE_SOUNDS[v](SR, hz).subarray(0, 8192), 4000);
    assert.ok(share < 0.03, `${v} at ${hz} Hz: ${(share * 100).toFixed(1)} % above 4 kHz`);
  }
});

test("metronome voices ring out to silence", () => {
  for (const v of TONE_VOICES) {
    const a = TONE_SOUNDS[v](SR, 784), end = a.subarray(a.length - Math.round(SR * 0.01));
    assert.ok(db(peak(end)) - db(peak(a)) < -80, `${v} ends at ${(db(peak(end)) - db(peak(a))).toFixed(1)} dB`);
  }
});

test("the stereo path: the sweep sits to one side at the top, centred at impact", () => {
  const s = { ...defaultSpec(), voice: "pure", ...quiet, pan: 0.4 }, t = timeline(s), r = render(s, { sampleRate: SR, parts: { sweep: true } });
  const side = (a, b) => level(r.left.subarray(idx(r, a), idx(r, b))) - level(r.right.subarray(idx(r, a), idx(r, b)));
  assert.ok(Math.abs(side(t.top - 60, t.top - 30)) > 2, `top: ${side(t.top - 60, t.top - 30).toFixed(1)} dB between sides`);
  assert.ok(Math.abs(side(t.impact - 12, t.impact)) < 1, `impact: ${side(t.impact - 12, t.impact).toFixed(1)} dB`);
  assert.ok(Math.sign(side(t.top - 60, t.top - 30)) !== Math.sign(side(t.impact + 150, t.impact + 200)), "the follow-through goes to the other side");
});

test("auditions: every impact, tone voice and sweep voice plays alone, at its own level", () => {
  const s = { ...defaultSpec(), ...quiet };
  for (const impact of HITS) {
    const a = audition(s, { impact }, SR);
    assert.ok(Math.abs(momentary(a.left) - momentary(IMPACT_SOUNDS[impact](SR))) < 0.5, impact);
  }
  for (const toneVoice of TONE_VOICES) {
    const a = audition(s, { toneVoice }, SR);
    assert.ok(Math.abs(onset(a.left) / SR * 1000) <= 1 && a.left.length < SR * 4, toneVoice);
  }
  for (const voice of VOICES) {
    const a = audition(s, { voice }, SR), t = timeline({ ...s, countIn: 0 });
    assert.ok(a.left.length >= (t.followEnd / 1000) * SR && a.left.length < SR * 4, `${voice} is one swing: ${a.left.length / SR} s`);
    assert.ok(db(peak(a.left)) > -30, `${voice} is heard`);
  }
});

test("click: a looped beat is exactly 60 / bpm long and the click sits at its start", () => {
  for (const bpm of [60, 95, 113, 200]) {
    const s = normalize({ ...defaultSpec(), sound: "click", bpm, room: 0 });
    const r = render(s, { sampleRate: SR, wrap: true });
    assert.equal(r.left.length, Math.round(SR * 60 / bpm), `${bpm} bpm`);
    let peak = 0, at = 0;
    for (let i = 0; i < r.left.length; i++) { const v = Math.abs(r.left[i]); if (v > peak) { peak = v; at = i; } }
    assert.ok(peak > 0.1, "the click sounds");
    assert.ok(at < SR * 0.03, `the click's peak is in the first 30 ms (at ${(at * 1000 / SR).toFixed(1)} ms)`);
    // Backward is the same beat: a click has no direction.
    assert.equal(render(s, { sampleRate: SR, wrap: true, direction: "reverse" }).left.length, r.left.length);
  }
});
