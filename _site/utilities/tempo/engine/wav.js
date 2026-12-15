// WAV files for download. A practice track repeats one cycle, so it is written as a Blob of
// repeated parts: one encoded cycle, referenced many times, keeps memory near one cycle's size.
import { timeline } from "./model.js";
import { render } from "./render.js";
import { noise } from "./dsp.js";

export function wavHeader({ channels, sampleRate, frames }) {
  const bytes = frames * channels * 2, h = new DataView(new ArrayBuffer(44));
  const put = (at, s) => { for (let i = 0; i < s.length; i++) h.setUint8(at + i, s.charCodeAt(i)); };
  put(0, "RIFF"); h.setUint32(4, 36 + bytes, true); put(8, "WAVE");
  put(12, "fmt "); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, channels, true);
  h.setUint32(24, sampleRate, true); h.setUint32(28, sampleRate * channels * 2, true);
  h.setUint16(32, channels * 2, true); h.setUint16(34, 16, true);
  put(36, "data"); h.setUint32(40, bytes, true);
  return new Uint8Array(h.buffer);
}

/** Interleaved 16-bit PCM, with TPDF dither by default. */
export function encodePcm16(channels, { dither = true, seed = 1 } = {}) {
  const n = channels[0].length, c = channels.length, out = new DataView(new ArrayBuffer(n * c * 2));
  const rnd = noise(seed);
  for (let i = 0; i < n; i++) for (let ch = 0; ch < c; ch++) {
    let x = channels[ch][i] * 32768;
    if (dither) x += (rnd() + rnd()) * 0.5;
    x = Math.round(x);
    out.setInt16((i * c + ch) * 2, x > 32767 ? 32767 : x < -32768 ? -32768 : x, true);
  }
  return new Uint8Array(out.buffer);
}

const toMono = r => { const m = new Float32Array(r.left.length); for (let i = 0; i < m.length; i++) m[i] = 0.5 * (r.left[i] + r.right[i]); return [m]; };

/** Trailing samples quieter than about −90 dBFS are cut from the final tail. */
function trimTail(chs) {
  let end = chs[0].length;
  while (end > 0 && chs.every(c => Math.abs(c[end - 1]) < 3e-5)) end--;
  return chs.map(c => c.subarray(0, end));
}

/**
 * A practice track: reps cycles (or as many as fit in minutes), then the last cycle's ring-out.
 * The first cycle starts from silence; every later one carries the previous one's room tail.
 */
export function practiceTrack(spec, { reps, minutes, sampleRate = 44100, channels = 1 } = {}) {
  const cycleMs = timeline(spec).lengthMs;
  const count = Math.max(1, reps ?? Math.round(minutes * 60000 / cycleMs));
  const tailMs = Math.min(2500, cycleMs);
  const open = render(spec, { sampleRate, tailMs }), body = render(spec, { sampleRate, wrap: true });
  const n = body.left.length, pick = r => channels === 1 ? toMono(r) : [r.left, r.right];
  const openCh = pick(open), bodyCh = pick(body);
  const first = encodePcm16(openCh.map(c => c.subarray(0, n)), { seed: 1 });
  const middle = encodePcm16(bodyCh, { seed: 2 });
  const tail = encodePcm16(trimTail(openCh.map(c => c.subarray(n))), { seed: 3 });
  const parts = [first];
  for (let i = 1; i < count; i++) parts.push(middle);
  parts.push(tail);
  const frames = parts.reduce((m, p) => m + p.length, 0) / (channels * 2);
  const blob = new Blob([wavHeader({ channels, sampleRate, frames }), ...parts], { type: "audio/wav" });
  return { blob, reps: count, seconds: frames / sampleRate };
}

/**
 * A track for looping in an <audio> element (practice with the screen off): whole wrapped cycles,
 * about minutes long, with no start-up or ring-out, so its end runs straight into its start.
 */
export function loopTrack(spec, { minutes = 2, sampleRate = 44100, channels = 2 } = {}) {
  const count = Math.max(1, Math.round(minutes * 60000 / timeline(spec).lengthMs));
  const body = render(spec, { sampleRate, wrap: true });
  const pcm = encodePcm16(channels === 1 ? toMono(body) : [body.left, body.right], { seed: 2 });
  const frames = count * body.left.length;
  const blob = new Blob([wavHeader({ channels, sampleRate, frames }), ...Array(count).fill(pcm)], { type: "audio/wav" });
  return { blob, reps: count, seconds: frames / sampleRate };
}
