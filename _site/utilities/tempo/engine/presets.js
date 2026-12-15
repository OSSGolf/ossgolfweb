// Golfer tempos: backswing (takeaway to top) and downswing (top to impact) in ms, plus the top pause
// where a source gives one. The same tables as the OSSTempo web page and iOS app
// (github.com/OSSGolf/osstempo, web/index.html PRO_TEMPOS), grouped by how solid the source is.

export const framesToMs = frames => Math.round(frames / 30 * 1000);

/** A tempo given as frames of 30 fps video: backswing frames, then downswing frames. */
const frames = (back, down) => ({ back: framesToMs(back), down: framesToMs(down) });

export const PRESETS = [
  {
    id: "full", club: "full", label: "Full swing · measured",
    source: "Madrid et al. 2020 (66 players, handicap 3 or better); TPI 3D database (PGA Tour, driver); Parker et al. (elite women); pro golfer CC on PING's ENSO sensor.",
    entries: [
      { id: "eliteWedge", label: "Elite · wedge", back: 724, down: 266 },
      { id: "elite5Iron", label: "Elite · 5-iron", back: 741, down: 256 },
      { id: "eliteDriver", label: "Elite · driver", back: 769, down: 253 },
      { id: "tourDriver", label: "Tour average · driver", back: 847, down: 265 },
      { id: "eliteWomenDriver", label: "Elite women · driver", back: 890, down: 280 },
      { id: "conners", label: "Pro golfer CC", back: 937, down: 262 },
    ],
  },
  {
    id: "tourTempo", club: "full", label: "Full swing · frame counts",
    source: "Frame counts from 30 fps video: 24/8 is 24 frames back and 8 frames down. Tour players counted this way fall between 21/7 and 30/10.",
    entries: [
      { id: "tempo18", label: "18/6 · Pro golfer BD", ...frames(18, 6) },
      { id: "tempo21", label: "21/7 · Pro golfers JN, BH, GP", ...frames(21, 7) },
      { id: "tempo24", label: "24/8 · Pro golfers TW, EE, FC", ...frames(24, 8) },
      { id: "tempo27", label: "27/9 · Pro golfers BC, DT, BJ", ...frames(27, 9) },
      { id: "tempo30", label: "30/10 · the slowest on tour", ...frames(30, 10) },
    ],
  },
  {
    id: "fullReported", club: "full", label: "Full swing · reported",
    source: "Figures supplied from unpublished or unverified sources; ranges at their midpoints.",
    entries: [
      { id: "rahm", label: "Pro golfer JR", back: 630, down: 200 },
      { id: "mcilroyFull", label: "Pro golfer RM", back: 615, down: 230 },
      { id: "scheffler", label: "Pro golfer SS", back: 775, down: 240 },
      { id: "smithFull", label: "Pro golfer CS", back: 925, down: 250, pause: 125 },
      { id: "matsuyama", label: "Pro golfer HM", back: 1015, down: 240, pause: 200 },
      { id: "young", label: "Pro golfer CY", back: 1050, down: 240, pause: 250 },
      { id: "im", label: "Pro golfer SI", back: 1150, down: 260, pause: 200 },
    ],
  },
  {
    id: "short", club: "short", label: "Short game · frame counts",
    source: "Short game frame counts from 30 fps video, about 2 to 1: 18/9 is 18 frames back and 9 frames down.",
    entries: [
      { id: "short14", label: "14/7", ...frames(14, 7) },
      { id: "short16", label: "16/8", ...frames(16, 8) },
      { id: "short18", label: "18/9", ...frames(18, 9) },
      { id: "short20", label: "20/10", ...frames(20, 10) },
    ],
  },
  {
    id: "putt", club: "putt", label: "Putting · measured",
    source: "Marquardt 2007 (SAM PuttLab, 99 tour players, about 4 m putts); pro golfer GN measured by Dr Ralph Mann at 4 ft and 32 ft.",
    entries: [
      { id: "tourAverage", label: "Tour average", back: 670, down: 317 },
      { id: "woods", label: "Pro golfer TW", back: 660, down: 300 },
      { id: "roberts", label: "Pro golfer LR", back: 977, down: 444 },
      { id: "normanShort", label: "Pro golfer GN · short putts", back: 620, down: 300 },
      { id: "normanLong", label: "Pro golfer GN · long putts", back: 630, down: 290 },
    ],
  },
];

const ALL = PRESETS.flatMap(g => g.entries.map(e => ({ ...e, group: g.id, pause: e.pause ?? 0 })));

/** A golfer's label with the times it stands for: "Pro golfer HM · 1015 / 240 ms, 200 ms pause". */
export const golferLabel = e => `${e.label} · ${e.back} / ${e.down} ms${e.pause ? `, ${e.pause} ms pause` : ""}`;

export const presetById = id => ALL.find(e => e.id === id) ?? null;

/** The preset whose times match the spec exactly, or null (the spec is custom). */
export const matchPreset = s => ALL.find(e => e.back === s.backMs && e.down === s.downMs && e.pause === s.pauseMs) ?? null;

/**
 * Where tour players fall, per club type, from the OSSTempo research reports (osstempo/reports):
 *  full:  backswing 700-1000 ms is the 21/7 to 30/10 frame counts and holds every measured mean (Madrid
 *         et al. 2020 724-769, TPI 847, Parker et al. 880-890); downswing 230-300 ms holds TPI's tour
 *         range (233-296) and Madrid's 253 ± 26; ratio 2.4-3.7 is the elite spread (Grober's playing
 *         professionals 2.5-3.5, Madrid and Parker up to 3.7).
 *  short: no lab data exists; the range covers Blast Motion's tour short game range (500-750 /
 *         240-320 ms, 1.7-2.5) and the short game frame counts (14/7 to 20/10, 467-667 / 233-333).
 *  putt:  Marquardt 2007, 99 tour players: 670 ± 90 back, 317 ± 35 down, ratio 2.1 ± 0.29 (one SD).
 * The ranges hold most tour players, not all: pro golfer LR putts at 977 / 444, slower than the range.
 */
export const TOUR_BANDS = {
  full: { label: "Full swing", back: [700, 1000], down: [230, 300], ratio: [2.4, 3.7], centre: "tempo24",
    note: "Tour players swing back in 0.7 to 1.0 s and down in 0.23 to 0.30 s, about 3 to 1." },
  short: { label: "Short game", back: [460, 750], down: [230, 335], ratio: [1.7, 2.6], centre: "short18",
    note: "Chips and pitches run near 2 to 1, on the same clock as putting." },
  putt: { label: "Putting", back: [580, 760], down: [282, 352], ratio: [1.8, 2.4], centre: "tourAverage",
    note: "Tour putters take about 0.67 s back and 0.32 s to impact, whatever the length of the putt." },
};

const side = (v, [lo, hi], below, above) => v < lo ? below : v > hi ? above : "in";

/** How a tempo compares with the tour range for its club: each part "in", or which way it is off. */
export function tourCheck(s) {
  const b = TOUR_BANDS[s.club] ?? TOUR_BANDS.full, r = s.backMs / s.downMs;
  const back = side(s.backMs, b.back, "fast", "slow"), down = side(s.downMs, b.down, "fast", "slow");
  const ratio = side(r, b.ratio, "low", "high");
  return { back, down, ratio, inRange: back === "in" && down === "in" && ratio === "in", band: b };
}

/**
 * A swing as one metronome number: one beat is the whole swing, so the takeaway goes on a click and
 * impact lands on the next. 24/8 (800 + 267 ms) is 56 bpm.
 */
export const bpmOfSwing = (backMs, downMs) => Math.round(60000 / (backMs + downMs));

/**
 * Tour swings in beats per minute, by club, counted that way: the range, the average, and where
 * each comes from. These are worked out from measured swing times; no source publishes them as bpm.
 */
export const TOUR_BPM = {
  full: { lo: 45, hi: 64, average: 54,
    source: "Tour players fall between 30/10 and 21/7 frames of 30 fps video, which is 45 to 64 bpm. The TPI tour average with a driver, 847 ms back and 265 ms down, is 54." },
  short: { lo: 60, hi: 86, average: 67,
    source: "Short game frame counts run from 20/10 to 14/7, which is 60 to 86 bpm. 67 is the middle count, 18/9, not a measured average." },
  putt: { lo: 54, hi: 70, average: 61,
    source: "Marquardt 2007: 99 tour players averaged 670 ms back and 317 ms to impact, which is 61 bpm. The range is the tour band of those times." },
};
