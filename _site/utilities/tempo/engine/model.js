// The swing spec and everything computed from it: the timeline, the pitch curve and its shapes.
// Pure functions, no DOM, no audio. Times are in ms with takeaway at 0; the count-in sits before it.

/** Curve bends for the three named shapes. 0 is a straight line on the pitch axis. */
export const SHAPES = { linear: 0, exponential: 0.6, logarithmic: -0.6 };

const BEND_STRENGTH = 5; // how far a bend of ±1 pulls the curve

/**
 * Progress along a segment, 0..1 in, 0..1 out. bend > 0 starts slow and speeds up (exponential),
 * bend < 0 starts fast and settles (logarithmic), 0 is linear.
 */
export function ease(t, bend) {
  const a = bend * BEND_STRENGTH;
  if (Math.abs(a) < 1e-6) return t;
  return Math.expm1(a * t) / Math.expm1(a);
}

export function shapeName(bend) {
  if (Math.abs(bend) < 0.08) return "Linear";
  return bend > 0 ? "Exponential" : "Logarithmic";
}

/** Sweep voices: additive (warm, bright, reed, pure), FM (brass, flute) and noise (whoosh). */
export const VOICES = ["warm", "bright", "reed", "pure", "brass", "flute", "whoosh"];
export const IMPACTS = ["ping", "flush", "wood", "boom", "snap", "chime", "sparkle", "none"];
/** Voices for the metronome click and the count-in; tine, bell and pluck are FM. */
export const TONE_VOICES = ["marimba", "tine", "bell", "pluck", "kalimba", "woodblock", "soft", "drop"];
export const CLUBS = ["full", "short", "putt"];

export function defaultSpec() {
  return {
    sound: "sweep",       // "sweep" (swing sound), or "click" (a metronome: one steady beat)
    bpm: 54,              // the metronome's tempo: the tour full-swing average (presets.js, TOUR_BPM)
    club: "full",         // which tour range the tempo is checked against
    backMs: 800, pauseMs: 0, downMs: 267, followMs: 450, restMs: 1500,   // 24/8, the measured tour centre
    countIn: 3, countSync: true, countGapMs: 600,   // countSync: beats one backswing apart, so the top lands on the next one
    startHz: 262, topHz: 523, impactHz: 1047,   // C4, C5, C6: an octave up for each half
    backBend: 0, downBend: 0.15,   // the downswing starts twice as fast as the backswing ends, so the top is heard
    voice: "warm", impact: "ping", toneVoice: "marimba", room: 0.15,
    pan: 0.3,             // the stereo path: the sweep travels this far to one side going back, through the centre at impact
  };
}

const LIMITS = {
  backMs: [200, 3000], pauseMs: [0, 1000], downMs: [80, 1500], followMs: [0, 2000], restMs: [0, 10000],
  countIn: [0, 8], countGapMs: [250, 1500], bpm: [30, 240],
  startHz: [80, 2400], topHz: [80, 2400], impactHz: [80, 2400],
  backBend: [-1, 1], downBend: [-1, 1], room: [0, 1], pan: [0, 1],
};
const WHOLE = new Set(["backMs", "pauseMs", "downMs", "followMs", "restMs", "countIn", "countGapMs", "bpm"]);

/** A copy of the spec with every value in range; unknown voices and impacts fall back to the default. */
export function normalize(spec) {
  const d = defaultSpec(), s = { ...d, ...spec };
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    let v = Number(s[k]);
    if (!Number.isFinite(v)) v = d[k];
    v = Math.min(hi, Math.max(lo, v));
    s[k] = WHOLE.has(k) ? Math.round(v) : v;
  }
  if (s.sound !== "click") s.sound = "sweep";
  s.countSync = s.countSync !== false;
  if (!VOICES.includes(s.voice)) s.voice = d.voice;
  if (!IMPACTS.includes(s.impact)) s.impact = d.impact;
  if (!TONE_VOICES.includes(s.toneVoice)) s.toneVoice = d.toneVoice;
  if (!CLUBS.includes(s.club)) s.club = d.club;
  return s;
}

/** The gap between count-in beats: the backswing's own length when synced. */
export const countGap = s => s.countSync ? Math.min(1500, Math.max(250, s.backMs)) : s.countGapMs;

export function timeline(s) {
  if (s.sound === "click") { // a metronome: the cycle is one beat, and the click is at its start
    const end = 60000 / s.bpm;
    return { beats: [], takeaway: 0, top: 0, downStart: 0, impact: 0, followEnd: 0, start: 0, end, lengthMs: end };
  }
  const beats = [], gap = countGap(s);
  for (let k = s.countIn; k >= 1; k--) beats.push(-k * gap);
  const top = s.backMs, downStart = top + s.pauseMs, impact = downStart + s.downMs;
  const followEnd = impact + s.followMs,
        start = beats.length ? beats[0] : 0, end = followEnd + s.restMs;
  return { beats, takeaway: 0, top, downStart, impact, followEnd, start, end, lengthMs: end - start };
}

const lerpPitch = (f0, f1, p) => f0 * Math.pow(f1 / f0, p);

/** How far the follow-through tail falls, as a pitch ratio, while it fades. */
export const FOLLOW_DROP = Math.pow(2, -3 / 12);

/** The sweep's pitch in Hz at a time, or null where the sweep is silent. */
export const pitchAt = (s, ms) => pitchOn(s, timeline(s), ms);

/** pitchAt with the timeline already worked out, for per-sample use. */
export function pitchOn(s, t, ms) {
  if (ms < 0 || ms > t.followEnd) return null;
  if (ms <= t.top) return lerpPitch(s.startHz, s.topHz, ease(ms / s.backMs, s.backBend));
  if (ms <= t.downStart) return s.topHz;
  if (ms <= t.impact) return lerpPitch(s.topHz, s.impactHz, ease((ms - t.downStart) / s.downMs, s.downBend));
  return lerpPitch(s.impactHz, s.impactHz * FOLLOW_DROP, (ms - t.impact) / Math.max(1, s.followMs));
}

export const ratio = s => s.backMs / s.downMs;

/**
 * Which part of the cycle a time falls in ("count", "back", "pause", "down", "follow", "rest"),
 * with the time clamped to the cycle, so a playhead never reads outside it.
 */
export function phaseAt(t, at) {
  const ms = Math.min(t.end, Math.max(t.start, at));
  const phase = ms < 0 ? "count" : ms < t.top ? "back" : ms < t.downStart ? "pause"
    : ms < t.impact ? "down" : ms < t.followEnd ? "follow" : "rest";
  return { phase, ms };
}

/**
 * Slider position (0 to 1) to output gain. Squared, so half way is about 12 dB down, which the ear
 * hears as roughly half as loud. A straight line would bunch all the change at the quiet end.
 */
export function volumeGain(v) {
  if (!Number.isFinite(v)) return 1;
  const x = Math.min(1, Math.max(0, v));
  return x * x;
}
