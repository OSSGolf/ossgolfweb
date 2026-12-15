import { test } from "node:test";
import assert from "node:assert/strict";
import { ease, shapeName, defaultSpec, timeline, pitchAt, normalize, SHAPES, VOICES, IMPACTS, phaseAt, volumeGain } from "../../_site/utilities/tempo/engine/model.js";
import { PRESETS, presetById, framesToMs } from "../../_site/utilities/tempo/engine/presets.js";

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ""} ${a} vs ${b} (±${tol})`);

test("ease hits both ends for every bend", () => {
  for (const b of [-1, -0.5, 0, 0.3, 1]) {
    near(ease(0, b), 0, 1e-12, `bend ${b} start`);
    near(ease(1, b), 1, 1e-12, `bend ${b} end`);
  }
});

test("ease is linear at 0, speeds up above 0 and slows down below 0", () => {
  near(ease(0.5, 0), 0.5, 1e-12);
  assert.ok(ease(0.5, SHAPES.exponential) < 0.4, "exponential starts slow");
  assert.ok(ease(0.5, SHAPES.logarithmic) > 0.6, "logarithmic starts fast");
});

test("ease is monotonic", () => {
  for (const b of [-1, -0.4, 0, 0.4, 1]) {
    let prev = -1;
    for (let i = 0; i <= 200; i++) { const v = ease(i / 200, b); assert.ok(v >= prev, `bend ${b} at ${i}`); prev = v; }
  }
});

test("shapeName reads the bend", () => {
  assert.equal(shapeName(0), "Linear");
  assert.equal(shapeName(0.04), "Linear");
  assert.equal(shapeName(SHAPES.exponential), "Exponential");
  assert.equal(shapeName(SHAPES.logarithmic), "Logarithmic");
});

test("timeline adds up the phases and puts the count-in before takeaway", () => {
  const s = { ...defaultSpec(), countIn: 3, countSync: false, countGapMs: 500, backMs: 900, pauseMs: 100, downMs: 300, followMs: 400, restMs: 1000 };
  const t = timeline(s);
  assert.deepEqual(t.beats, [-1500, -1000, -500]);
  assert.equal(t.takeaway, 0);
  assert.equal(t.top, 900);
  assert.equal(t.downStart, 1000);
  assert.equal(t.impact, 1300);
  assert.equal(t.followEnd, 1700);
  assert.equal(t.start, -1500);
  assert.equal(t.end, 2700);
  assert.equal(t.lengthMs, 4200);
});

test("timeline with no count-in starts at takeaway", () => {
  const t = timeline({ ...defaultSpec(), countIn: 0 });
  assert.deepEqual(t.beats, []);
  assert.equal(t.start, 0);
});

test("pitch follows the curve through every phase", () => {
  const s = { ...defaultSpec(), startHz: 200, topHz: 400, impactHz: 800, backBend: 0, downBend: 0, pauseMs: 100 };
  const t = timeline(s);
  near(pitchAt(s, 0), 200, 1e-9, "takeaway");
  near(pitchAt(s, t.top), 400, 1e-9, "top");
  near(pitchAt(s, t.top / 2), Math.sqrt(200 * 400), 1e-6, "linear in pitch: halfway is the geometric mean");
  near(pitchAt(s, t.top + 50), 400, 1e-9, "the pause holds the top pitch");
  near(pitchAt(s, t.impact), 800, 1e-9, "impact");
  assert.equal(pitchAt(s, -10), null, "silent before takeaway");
});

test("a downswing can fall below the top", () => {
  const s = { ...defaultSpec(), topHz: 600, impactHz: 300, downBend: 0 };
  const t = timeline(s);
  assert.ok(pitchAt(s, (t.downStart + t.impact) / 2) < 600);
  near(pitchAt(s, t.impact), 300, 1e-9);
});

test("normalize clamps out-of-range values and rounds times to whole ms", () => {
  const s = normalize({ ...defaultSpec(), backMs: 99999, downMs: -5, startHz: 5, countIn: 12, pauseMs: 40.6 });
  assert.ok(s.backMs <= 3000);
  assert.ok(s.downMs >= 80);
  assert.ok(s.startHz >= 80);
  assert.ok(s.countIn <= 8);
  assert.equal(s.pauseMs, 41);
});

test("normalize keeps a valid spec unchanged", () => {
  assert.deepEqual(normalize(defaultSpec()), defaultSpec());
});

test("frame counts convert at 30 fps", () => {
  assert.equal(framesToMs(27), 900);
  assert.equal(framesToMs(8), 267);
  assert.equal(framesToMs(7), 233);
});

test("presets have unique ids and sane times", () => {
  const ids = PRESETS.flatMap(g => g.entries.map(e => e.id));
  assert.equal(new Set(ids).size, ids.length);
  for (const g of PRESETS) {
    assert.ok(g.source, `${g.label} needs a source note`);
    for (const e of g.entries) {
      assert.ok(e.back >= 300 && e.back <= 1300, `${e.id} back`);
      assert.ok(e.down >= 150 && e.down <= 500, `${e.id} down`);
      const r = e.back / e.down;
      assert.ok(r >= 1.4 && r <= 4.5, `${e.id} ratio ${r}`);
    }
  }
  assert.equal(presetById("tempo27").back, 900);
  assert.equal(presetById("tourAverage").down, 317);
});

import { TOUR_BANDS, tourCheck } from "../../_site/utilities/tempo/engine/presets.js";
import { TONE_VOICES } from "../../_site/utilities/tempo/engine/model.js";

test("the default is the centre of the measured tour range, 24/8 with no pause", () => {
  const s = defaultSpec();
  assert.equal(s.backMs, 800); assert.equal(s.downMs, 267); assert.equal(s.pauseMs, 0);
  assert.equal(s.club, "full");
});

test("every preset group belongs to a club with a tour range", () => {
  for (const g of PRESETS) assert.ok(TOUR_BANDS[g.club], `${g.id} has club ${g.club}`);
});

test("the measured tour means and each range's centre sit inside their range", () => {
  const inside = { full: ["eliteWedge", "elite5Iron", "eliteDriver", "tourDriver", "eliteWomenDriver", "conners", "tempo21", "tempo24", "tempo27"],
    short: ["short14", "short16", "short18", "short20"], putt: ["tourAverage", "woods", "normanShort", "normanLong"] };
  for (const [club, ids] of Object.entries(inside)) for (const id of [...ids, TOUR_BANDS[club].centre]) {
    const e = presetById(id);
    assert.ok(tourCheck({ club, backMs: e.back, downMs: e.down }).inRange, `${id} out of the ${club} range`);
  }
  assert.equal(tourCheck({ club: "putt", backMs: 977, downMs: 444 }).back, "slow", "pro golfer LR is slower than most");
  const t30 = presetById("tempo30"); // the slowest frame count: a tour backswing, a downswing slower than measured
  assert.deepEqual([tourCheck({ club: "full", backMs: t30.back, downMs: t30.down }).back, tourCheck({ club: "full", backMs: t30.back, downMs: t30.down }).down], ["in", "slow"]);
});

test("the frame counts span 21/7 to 30/10", () => {
  assert.equal(presetById("tempo30").back, 1000);
  assert.equal(presetById("tempo30").down, 333);
});

test("tourCheck says which way a tempo is off", () => {
  const ok = tourCheck({ club: "full", backMs: 800, downMs: 267 });
  assert.deepEqual([ok.back, ok.down, ok.ratio, ok.inRange], ["in", "in", "in", true]);
  const slow = tourCheck({ club: "full", backMs: 1200, downMs: 400 });
  assert.equal(slow.back, "slow"); assert.equal(slow.down, "slow"); assert.equal(slow.inRange, false);
  const quickRatio = tourCheck({ club: "putt", backMs: 700, downMs: 230 });
  assert.equal(quickRatio.down, "fast"); assert.equal(quickRatio.ratio, "high");
});

test("normalize keeps known tone voices and clubs and replaces unknown ones", () => {
  assert.equal(normalize({ toneVoice: "marimba" }).toneVoice, "marimba");
  assert.equal(normalize({ toneVoice: "kazoo" }).toneVoice, defaultSpec().toneVoice);
  assert.equal(normalize({ club: "putt" }).club, "putt");
  assert.equal(normalize({ club: "bowling" }).club, "full");
  assert.ok(TONE_VOICES.length >= 5);
});

test("the retired three-tone mode falls back to the swing sound", () => {
  assert.equal(normalize({ sound: "tones" }).sound, "sweep");
  const t = timeline(normalize({ sound: "tones", followMs: 450 }));
  assert.equal(t.followEnd, t.impact + 450);
});

test("the FM voices, the sparkle impact and the stereo path are part of the spec", () => {
  for (const v of ["brass", "flute"]) assert.ok(VOICES.includes(v), v);
  for (const v of ["tine", "bell", "pluck"]) assert.ok(TONE_VOICES.includes(v), v);
  assert.ok(IMPACTS.includes("sparkle"));
  assert.equal(normalize({ pan: 3 }).pan, 1);
  assert.ok(defaultSpec().pan > 0 && defaultSpec().pan <= 0.5);
});

test("phaseAt names the part of the cycle at a time, and clamps to the cycle", () => {
  const s = { ...defaultSpec(), pauseMs: 100 }, t = timeline(s);
  const at = ms => phaseAt(t, ms);
  assert.deepEqual(at(t.start - 50), { phase: "count", ms: t.start });
  assert.equal(at(t.start + 10).phase, "count");
  assert.equal(at(10).phase, "back");
  assert.equal(at(t.top + 50).phase, "pause");
  assert.equal(at(t.downStart + 10).phase, "down");
  assert.equal(at(t.impact + 10).phase, "follow");
  assert.equal(at(t.followEnd + 10).phase, "rest");
  assert.deepEqual(at(t.end + 500), { phase: "rest", ms: t.end });
  assert.equal(phaseAt(timeline({ ...defaultSpec(), countIn: 0 }), -10).phase, "back");
});

test("volumeGain: the level slider follows the ear, not the meter", () => {
  assert.equal(volumeGain(0), 0);
  assert.equal(volumeGain(1), 1);
  // Half way on the slider is about 12 dB down, which sounds like half as loud.
  assert.ok(Math.abs(20 * Math.log10(volumeGain(0.5)) + 12) < 0.1);
  assert.ok(volumeGain(0.25) < volumeGain(0.5) && volumeGain(0.5) < volumeGain(0.75));
  // Out-of-range and bad values are held to the ends.
  assert.equal(volumeGain(-1), 0);
  assert.equal(volumeGain(3), 1);
  assert.equal(volumeGain(NaN), 1);
});

// ---------- the metronome: a steady click at a tempo in beats per minute ----------
import { TOUR_BPM, bpmOfSwing } from "../../_site/utilities/tempo/engine/presets.js";

test("click: one beat is the whole cycle, with no count-in, swing or rest", () => {
  const t = timeline(normalize({ ...defaultSpec(), sound: "click", bpm: 120, countIn: 3, restMs: 1500 }));
  assert.deepEqual(t.beats, []);
  assert.equal(t.start, 0);
  assert.equal(t.lengthMs, 500);
  assert.equal(timeline(normalize({ ...defaultSpec(), sound: "click", bpm: 95 })).lengthMs, 60000 / 95);
});

test("click: normalize keeps the mode and holds bpm to 30 to 240, whole numbers", () => {
  assert.equal(normalize({ sound: "click" }).sound, "click");
  assert.equal(normalize({ sound: "click" }).bpm, 54);
  assert.equal(normalize({ bpm: 500 }).bpm, 240);
  assert.equal(normalize({ bpm: 1 }).bpm, 30);
  assert.equal(normalize({ bpm: 90.4 }).bpm, 90);
  assert.equal(normalize({ bpm: "x" }).bpm, 54);
});

test("tour bpm: one beat is the whole swing, takeaway on a click and impact on the next", () => {
  // Frame counts at 30 fps.
  assert.equal(bpmOfSwing(framesToMs(18), framesToMs(6)), 75);
  assert.equal(bpmOfSwing(framesToMs(21), framesToMs(7)), 64);
  assert.equal(bpmOfSwing(framesToMs(24), framesToMs(8)), 56);
  assert.equal(bpmOfSwing(framesToMs(27), framesToMs(9)), 50);
  assert.equal(bpmOfSwing(framesToMs(30), framesToMs(10)), 45);
  for (const club of ["full", "short", "putt"]) {
    const b = TOUR_BPM[club];
    assert.ok(b.lo < b.average && b.average < b.hi, club);
    assert.ok(b.source.length > 10);
  }
  // Full swing: the slowest and quickest tour frame counts, and the TPI tour average with a driver.
  assert.deepEqual([TOUR_BPM.full.lo, TOUR_BPM.full.hi, TOUR_BPM.full.average], [45, 64, bpmOfSwing(847, 265)]);
  assert.equal(TOUR_BPM.full.average, 54);
  // Putting: Marquardt's 99 tour players.
  assert.equal(TOUR_BPM.putt.average, bpmOfSwing(670, 317));
  // A new metronome starts on the tour full-swing average.
  assert.equal(defaultSpec().bpm, TOUR_BPM.full.average);
});

// ---------- what the page calls things ----------
import { TOUR_BANDS as BANDS, golferLabel } from "../../_site/utilities/tempo/engine/presets.js";

test("copy: no trainer brand, and golfers are 'Pro golfer' with initials", () => {
  const texts = [...PRESETS.flatMap(g => [g.label, g.source, ...g.entries.map(e => e.label)]),
    ...Object.values(TOUR_BPM).map(b => b.source), ...Object.values(BANDS).map(b => b.note)];
  const surnames = /Woods|Els\b|Couples|Nicklaus|Hogan|Player\b|DeChambeau|Crenshaw|Toms|Jones|Conners|Rahm|McIlroy|Scheffler|Smith|Matsuyama|Young|\bIm\b|Roberts|Norman|Novosel/;
  for (const t of texts) {
    assert.ok(!/tour tempo/i.test(t), `"${t}" has the brand in it`);
    assert.ok(!surnames.test(t), `"${t}" has a golfer's name in it`);
  }
  assert.equal(presetById("tempo24").label, "24/8 · Pro golfers TW, EE, FC");
  assert.equal(presetById("matsuyama").label, "Pro golfer HM");
  assert.equal(presetById("woods").label, "Pro golfer TW");
});

test("copy: a golfer's label carries the times in ms", () => {
  assert.equal(golferLabel(presetById("tempo24")), "24/8 · Pro golfers TW, EE, FC · 800 / 267 ms");
  assert.equal(golferLabel(presetById("matsuyama")), "Pro golfer HM · 1015 / 240 ms, 200 ms pause");
  for (const g of PRESETS) for (const e of g.entries) assert.match(golferLabel(e), new RegExp(`${e.back} / ${e.down} ms`));
});
