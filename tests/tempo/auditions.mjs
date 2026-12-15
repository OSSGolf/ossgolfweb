// Render the sound auditions to drafts/tempo-sounds/*.wav plus an index.html, for listening on a
// phone and on headphones. drafts/ is not committed.  node tests/tempo/auditions.mjs
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defaultSpec, normalize, SHAPES } from "../../_site/utilities/tempo/engine/model.js";
import { practiceTrack, encodePcm16, wavHeader } from "../../_site/utilities/tempo/engine/wav.js";
import { render } from "../../_site/utilities/tempo/engine/render.js";
import { presetById, TOUR_BPM } from "../../_site/utilities/tempo/engine/presets.js";

const out = fileURLToPath(new URL("../../drafts/tempo-sounds/", import.meta.url));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const base = { ...defaultSpec(), restMs: 900 };
const tempo = id => { const p = presetById(id); return { backMs: p.back, downMs: p.down, pauseMs: p.pause }; };

const sets = [
  { title: "Impact Sounds", note: "Each impact alone, three times, with a little room.", items: [
    ["ping", "Ping: titanium driver"], ["flush", "Flush: forged iron"], ["wood", "Wood: persimmon"],
    ["boom", "Boom: a deep hit"], ["snap", "Snap: a dry clap"], ["chime", "Chime: a bell"],
    ["sparkle", "Sparkle: an FM bell flourish"],
  ].map(([impact, label]) => ({ file: `impact-${impact}`, label, reps: 3,
    spec: { ...base, impact, countIn: 0, restMs: 400, room: 0.15 }, onlyImpact: true })) },
  { title: "Metronome Voices", note: "A steady click at 54 beats a minute, the tour full swing average: start back on one click, hit on the next. Eight beats each.", items:
    [["marimba", "Marimba"], ["tine", "Tine (FM electric piano)"], ["bell", "Bell (FM)"], ["pluck", "Pluck (FM)"], ["kalimba", "Kalimba"], ["woodblock", "Wood block"], ["soft", "Soft"], ["drop", "Drop"]].map(([toneVoice, label]) =>
      ({ file: `metronome-${toneVoice}`, label, reps: 8, spec: { ...base, sound: "click", bpm: TOUR_BPM.full.average, toneVoice } })) },
  { title: "Tour Ranges", note: "Marimba click at the slow end, the average and the fast end of each tour range. Eight beats each.", items:
    [["full", "Full swing"], ["short", "Short game"], ["putt", "Putting"]].flatMap(([club, name]) =>
      [["lo", "slow end"], ["average", club === "short" ? "middle" : "average"], ["hi", "fast end"]].map(([k, what]) =>
        ({ file: `tour-${club}-${k}`, label: `${name}, ${what}: ${TOUR_BPM[club][k]} bpm`, reps: 8, spec: { ...base, club, sound: "click", bpm: TOUR_BPM[club][k] } }))) },
  { title: "Swing Sound Voices", note: "24/8 with a count-in on the backswing's beat, a sweep and a ping, two reps. On headphones the sweep travels right going back and left through the ball.", items:
    [["warm", "Warm"], ["bright", "Bright"], ["reed", "Reed"], ["pure", "Pure"], ["brass", "Brass (FM)"], ["flute", "Flute (FM)"], ["whoosh", "Whoosh"]].map(([voice, label]) =>
      ({ file: `voice-${voice}`, label, reps: 2, spec: { ...base, voice } })) },
  { title: "Downswing", note: "Warm voice, how the downswing moves to impact.", items: [
    { file: "down-up-default", label: "Ramps up higher (the default bend)", spec: { ...base } },
    { file: "down-up-exponential", label: "Ramps up higher, exponential", spec: { ...base, downBend: SHAPES.exponential } },
    { file: "down-up-log", label: "Ramps up higher, logarithmic", spec: { ...base, downBend: SHAPES.logarithmic } },
    { file: "down-falling", label: "Ramps down", spec: { ...base, impactHz: 196, downBend: 0 } },
  ].map(x => ({ ...x, reps: 2 })) },
  { title: "Swing Sound Impacts", note: "Warm voice, each impact in the swing.", items:
    ["flush", "wood", "boom", "snap", "chime", "sparkle"].map(impact => ({ file: `swing-${impact}`, label: impact[0].toUpperCase() + impact.slice(1), reps: 2, spec: { ...base, impact } })) },
  { title: "Stereo Path", note: "Headphones: warm voice, the sweep's path from side to side. On a phone speaker these sound the same.", items: [
    { file: "stereo-off", label: "Off (centred)", spec: { ...base, pan: 0 } },
    { file: "stereo-subtle", label: "Subtle (the default)", spec: { ...base, pan: 0.3 } },
    { file: "stereo-wide", label: "Wide", spec: { ...base, pan: 0.6 } },
  ].map(x => ({ ...x, reps: 2 })) },
  { title: "Pause at the Top", note: "Pro golfer HM as reported: 1015 / 240 ms with a 200 ms pause.", items: [
    { file: "pause-matsuyama", label: "Pro golfer HM, flush iron", spec: { ...base, ...tempo("matsuyama"), impact: "flush" }, reps: 2 },
  ] },
];

/** The impact layer alone, once a second. */
function impactOnly(spec, reps) {
  const sr = 48000, r = render(spec, { sampleRate: sr, parts: { impact: true }, tailMs: 2500 });
  const at = Math.round((r.startMs * -1 + spec.backMs + spec.pauseMs + spec.downMs) * sr / 1000), gap = sr;
  const n = gap * (reps - 1) + Math.min(r.left.length - at, sr * 2.2), L = new Float32Array(n), R = new Float32Array(n);
  for (let k = 0; k < reps; k++) for (let i = 0; i + at < r.left.length && k * gap + i < n; i++) { L[k * gap + i] += r.left[at + i]; R[k * gap + i] += r.right[at + i]; }
  const pcm = encodePcm16([L, R]);
  return { blob: new Blob([wavHeader({ channels: 2, sampleRate: sr, frames: n }), pcm]), seconds: n / sr };
}

/** 16-bit stereo WAV bytes back to [left, right] samples. */
function stereoOf(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset + 44), n = (bytes.length - 44) / 4, l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) { l[i] = v.getInt16(i * 4, true) / 32768; r[i] = v.getInt16(i * 4 + 2, true) / 32768; }
  return [l, r];
}

mkdirSync(out + "reels", { recursive: true });
const rows = [], reels = [];
for (const [n, set] of sets.entries()) {
  rows.push(`<h2>${set.title}</h2><p>${set.note}</p>`);
  const parts = [], gap = new Float32Array(48000 * 1.2);
  for (const it of set.items) {
    const spec = normalize(it.spec);
    const { blob, seconds } = it.onlyImpact ? impactOnly(spec, it.reps) : practiceTrack(spec, { reps: it.reps, sampleRate: 48000, channels: 2 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    writeFileSync(out + it.file + ".wav", bytes);
    parts.push(stereoOf(bytes), [gap, gap]);
    rows.push(`<figure><figcaption>${it.label} <small>${seconds.toFixed(1)} s</small></figcaption><audio controls preload="none" src="${it.file}.wav"></audio></figure>`);
  }
  // One reel per section: every item in order, 1.2 s apart, stereo.
  const total = parts.reduce((m, p) => m + p[0].length, 0), L = new Float32Array(total), R = new Float32Array(total);
  let at = 0; for (const [l, r] of parts) { L.set(l, at); R.set(r, at); at += l.length; }
  const name = `${n + 1}-${set.title.toLowerCase().replace(/[^a-z]+/g, "-")}.wav`;
  writeFileSync(out + "reels/" + name, Buffer.concat([wavHeader({ channels: 2, sampleRate: 48000, frames: total }), encodePcm16([L, R])]));
  reels.push(`${name}: ${set.items.map(i => i.label).join(" | ")}`);
}
writeFileSync(out + "reels/ORDER.txt", reels.join("\n") + "\n");
writeFileSync(out + "index.html", `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>OSSGolf Tempo: Sound Auditions</title>
<style>body{background:#0e1712;color:#e6ead9;font:17px/1.5 system-ui,sans-serif;max-width:640px;margin:0 auto;padding:1.5rem 1rem 4rem}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin:2rem 0 .25rem;color:#8fd46b}p{color:#8fa094;margin:0 0 .75rem}
figure{margin:0 0 .9rem}figcaption{margin-bottom:.25rem}small{color:#8fa094}audio{width:100%}</style>
<h1>Sound Auditions</h1><p>Listen once on the phone speaker and once on headphones. Every sound is matched in loudness, so set the volume once.</p>${rows.join("\n")}</html>`);
console.log(`${sets.reduce((n, s) => n + s.items.length, 0)} auditions in ${out}`);
