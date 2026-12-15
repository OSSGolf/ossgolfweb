// FM synthesis: the maths has a known answer (Bessel functions), so the operators are checked against it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fmTone, carsonIndex } from "../../_site/utilities/tempo/engine/fm.js";
import { SR, bandShare } from "./measure.js";

/** Amplitude at one frequency, by correlating with a sine and a cosine over whole cycles. */
function amplitudeAt(a, hz, from, n) {
  let re = 0, im = 0;
  for (let i = 0; i < n; i++) { const w = 2 * Math.PI * hz * i / SR; re += a[from + i] * Math.cos(w); im += a[from + i] * Math.sin(w); }
  return 2 * Math.hypot(re, im) / n;
}
// J0(1) and J1(1), the carrier and first sideband of FM at index 1.
const J0 = 0.7651976866, J1 = 0.4400505857;

test("a carrier alone is a sine at its pitch", () => {
  const a = fmTone(SR, 500, { ops: [{ ratio: 1, level: 1 }], seconds: 0.5 });
  const n = SR / 10; // 50 whole cycles
  assert.ok(Math.abs(amplitudeAt(a, 500, SR / 10, n) - 1) < 0.01);
  assert.ok(amplitudeAt(a, 1000, SR / 10, n) < 0.01);
});

test("index 1 puts J0(1) on the carrier and J1(1) on each first sideband", () => {
  // Carrier 1000 Hz, modulator 200 Hz, constant index 1: sidebands at 800 and 1200 Hz.
  const a = fmTone(SR, 1000, { ops: [{ ratio: 1, level: 1 }, { ratio: 0.2, level: 1, to: 0 }], seconds: 0.5, maxHz: 20000 });
  const n = SR / 10, at = SR / 10;
  const c = amplitudeAt(a, 1000, at, n), lo = amplitudeAt(a, 800, at, n), hi = amplitudeAt(a, 1200, at, n);
  assert.ok(Math.abs(c - J0) < 0.01, `carrier ${c}`);
  assert.ok(Math.abs(lo - J1) < 0.01 && Math.abs(hi - J1) < 0.01, `sidebands ${lo} ${hi}`);
});

test("Carson's rule caps the index so the bandwidth stays under a ceiling", () => {
  assert.equal(carsonIndex(4, 1000, 200, 20000), 4);         // plenty of room
  const capped = carsonIndex(8, 2000, 1000, 6000);
  assert.ok(capped < 8 && Math.abs(2000 + (capped + 1) * 1000 - 6000) < 1e-9, `capped ${capped}`);
  assert.equal(carsonIndex(3, 6000, 1000, 6000), 0);          // the carrier already fills it
});

test("a bright patch at a high pitch stays smooth: under 3 % above 6 kHz", () => {
  const a = fmTone(SR, 1568, { ops: [{ ratio: 1, level: 1, decay: 0.2 }, { ratio: 3.5, level: 6, decay: 0.2, to: 0 }], seconds: 0.4 });
  assert.ok(bandShare(a, 6000) < 0.03, `${(bandShare(a, 6000) * 100).toFixed(1)} %`);
});

test("feedback turns a lone operator toward a sawtooth, and stays finite", () => {
  const a = fmTone(SR, 300, { ops: [{ ratio: 1, level: 1, feedback: 0.6 }], seconds: 0.3, maxHz: 20000 });
  assert.ok(a.every(Number.isFinite));
  const n = SR / 10, h2 = amplitudeAt(a, 600, SR / 10, n);
  assert.ok(h2 > 0.05, `second harmonic ${h2}`);
});

test("envelopes: attack, then decay toward sustain", () => {
  const a = fmTone(SR, 440, { ops: [{ ratio: 1, level: 1, attackMs: 5, decay: 0.05, sustain: 0.25 }], seconds: 1 });
  const env = (ms, span = 110) => { const i = Math.round(SR * ms / 1000); let m = 0; for (let j = i; j < i + span; j++) m = Math.max(m, Math.abs(a[j])); return m; };
  assert.ok(env(0, 24) < 0.05, "starts quietly (first half millisecond)");
  assert.ok(env(6) > 0.85, "full after the attack");
  assert.ok(Math.abs(env(600) - 0.25) < 0.03, `settles at the sustain (${env(600)})`);
});
