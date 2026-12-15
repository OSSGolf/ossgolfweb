import { test } from "node:test";
import assert from "node:assert/strict";
import { encodePcm16, wavHeader, practiceTrack, loopTrack } from "../../_site/utilities/tempo/engine/wav.js";
import { defaultSpec, timeline } from "../../_site/utilities/tempo/engine/model.js";

const read = async blob => new DataView(await blob.arrayBuffer());
const str = (v, at, n) => String.fromCharCode(...Array.from({ length: n }, (_, i) => v.getUint8(at + i)));

test("the header describes 16-bit PCM", () => {
  const v = new DataView(wavHeader({ channels: 2, sampleRate: 44100, frames: 1000 }).buffer);
  assert.equal(str(v, 0, 4), "RIFF");
  assert.equal(v.getUint32(4, true), 36 + 4000);
  assert.equal(str(v, 8, 4), "WAVE");
  assert.equal(str(v, 12, 4), "fmt ");
  assert.equal(v.getUint16(20, true), 1);          // PCM
  assert.equal(v.getUint16(22, true), 2);          // channels
  assert.equal(v.getUint32(24, true), 44100);
  assert.equal(v.getUint32(28, true), 44100 * 4);  // byte rate
  assert.equal(v.getUint16(32, true), 4);          // block align
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(str(v, 36, 4), "data");
  assert.equal(v.getUint32(40, true), 4000);
});

test("samples are interleaved, scaled and clipped", () => {
  const pcm = encodePcm16([new Float32Array([0, 1, -1, 2]), new Float32Array([0.5, -0.5, 0, -2])], { dither: false });
  const v = new DataView(pcm.buffer);
  const got = Array.from({ length: 8 }, (_, i) => v.getInt16(i * 2, true));
  assert.deepEqual(got, [0, 16384, 32767, -16384, -32768, 0, 32767, -32768]);
});

test("dither stays within one step", () => {
  const pcm = encodePcm16([new Float32Array(1000)], { dither: true });
  const v = new DataView(pcm.buffer);
  for (let i = 0; i < 1000; i++) assert.ok(Math.abs(v.getInt16(i * 2, true)) <= 1);
});

test("a practice track repeats one cycle and its size matches the header", async () => {
  const s = defaultSpec(), sr = 8000, cycle = Math.round(timeline(s).lengthMs * sr / 1000);
  const { blob, reps, seconds } = practiceTrack(s, { reps: 4, sampleRate: sr, channels: 1 });
  assert.equal(reps, 4);
  const v = await read(blob), frames = v.getUint32(40, true) / 2;
  assert.equal(blob.size, 44 + frames * 2);
  assert.ok(frames >= cycle * 4 && frames <= cycle * 4 + sr * 2.5, `frames ${frames}`);
  assert.ok(Math.abs(seconds - frames / sr) < 1e-9);
});

test("a practice track by minutes rounds to whole reps", () => {
  const s = defaultSpec(), cycleSec = timeline(s).lengthMs / 1000;
  const { reps } = practiceTrack(s, { minutes: 2, sampleRate: 8000, channels: 1 });
  assert.equal(reps, Math.round(120 / cycleSec));
});

test("loopTrack: whole wrapped cycles, about the minutes asked for, that loop without a seam", async () => {
  const s = { ...defaultSpec(), room: 0.3 }, cycleMs = timeline(s).lengthMs;
  const { blob, reps, seconds } = loopTrack(s, { minutes: 1, sampleRate: 22050, channels: 2 });
  assert.equal(reps, Math.round(60000 / cycleMs));
  assert.ok(Math.abs(seconds - reps * cycleMs / 1000) < 0.001);
  const v = new DataView(await blob.arrayBuffer()), frames = (v.byteLength - 44) / 4;
  assert.equal(frames, reps * Math.round(cycleMs * 22.05));
  const at = i => v.getInt16(44 + i * 4, true) / 32768;
  assert.ok(Math.abs(at(frames - 1) - at(0)) < 0.02, "the end runs into the start");
});
