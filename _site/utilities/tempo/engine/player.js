// Live playback of rendered cycles. Web Audio only plays buffers here; render.js makes them.
//
// iOS: the AudioContext is created and resumed inside the first tap (unlock), the audio session is
// set to "playback" so the silent switch does not mute it (Safari 17+, with a silent <audio> loop
// as the fallback), and an "interrupted" context resumes on the next tap or when the page is shown.
// Safari suspends Web Audio in the background, so practice with the screen off (playLocked) plays a
// rendered loop through one <audio> element instead, with Media Session controls on the lock screen.
import { timeline, phaseAt, volumeGain } from "./model.js";
import { render, audition } from "./render.js";
import { loopTrack } from "./wav.js";

const SILENT_WAV = "data:audio/wav;base64,UklGRmQGAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUAGAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 0.1 s of silence, 8 kHz mono
const GRAIN_MS = 70, GRAIN_EVERY_MS = 28, GRAIN_PEAK = 0.6; // grains overlap, so each peaks at 0.6
const FADE_S = 0.008;           // every start and stop ramps over 8 ms, so nothing clicks

export class Player {
  constructor() {
    this.ctx = null; this.spec = null; this.timeline = null; this.buffers = {}; this.source = null;
    this.playing = null;   // { direction, loop, t0 (ctx time at offset 0), offsetMs }
    this.listeners = new Set();
    this.lastGrain = 0; this.lastScrubMs = null; this.wakeLock = null; this.silent = null; this.preview = null; this.media = null;
    document.addEventListener("visibilitychange", () => { if (!document.hidden) this.resume(); });
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(this.state()); }

  /** Call from inside a tap or click. Safe to call on every one. */
  unlock() {
    if (!this.ctx) {
      if (navigator.audioSession) { try { navigator.audioSession.type = "playback"; } catch { /* older Safari */ } }
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: "interactive" });
      this.out = this.ctx.createGain();
      this.out.gain.value = volumeGain(this.volume ?? 1);
      this.out.connect(this.ctx.destination);
      this.ctx.onstatechange = () => this.emit();
    }
    if (!navigator.audioSession && !this.silent) {
      // Older iOS: a playing media element moves the page to the playback category.
      this.silent = new Audio(SILENT_WAV);
      this.silent.loop = true; this.silent.setAttribute("playsinline", "");
      this.silent.play().catch(() => { this.silent = null; });
    }
    this.resume();
  }

  resume() { if (this.ctx && this.ctx.state !== "running") this.ctx.resume().catch(() => {}); }

  /**
   * A new spec. Buffers render when first needed (about 25 ms each), so a drag re-renders only
   * the one playing; playback carries on from the same spot with the new sound.
   */
  setSpec(spec) {
    this.spec = spec;
    this.timeline = timeline(spec);
    this.buffers = {};
    if (this.playing?.locked) this.playLocked({ keepTime: true });
    else if (this.playing && this.ctx) { const { direction, loop } = this.playing; this.play({ direction, loop, fromMs: this.positionMs() }); }
  }

  /** One of the four buffers: "forward", "reverse", plus "Loop" for the seamless loop versions. */
  buffer(key) {
    if (!this.buffers[key]) {
      const sr = this.ctx.sampleRate, direction = key.startsWith("forward") ? "forward" : "reverse";
      const r = render(this.spec, { sampleRate: sr, direction, wrap: key.endsWith("Loop") });
      const b = this.ctx.createBuffer(2, r.left.length, sr);
      b.copyToChannel(r.left, 0); b.copyToChannel(r.right, 1);
      this.buffers[key] = { buffer: b, startMs: r.startMs, lengthMs: r.lengthMs };
    }
    return this.buffers[key];
  }

  /** Swing time (ms, takeaway at 0) to an offset into a buffer, and back. */
  toOffset(direction, ms) { return direction === "forward" ? ms - this.timeline.start : this.timeline.followEnd - ms; }
  fromOffset(direction, off) { return direction === "forward" ? this.timeline.start + off : this.timeline.followEnd - off; }

  play({ direction = "forward", loop = false, fromMs } = {}) {
    this.unlock();
    this.stopSource(); this.stopMedia();
    const b = this.buffer(direction + (loop ? "Loop" : ""));
    let off = fromMs == null ? 0 : this.toOffset(direction, fromMs);
    if (off < 0 || off >= b.lengthMs - 5) off = 0;
    const src = this.ctx.createBufferSource(), gain = this.ctx.createGain();
    src.buffer = b.buffer; src.loop = loop;
    if (loop) { src.loopStart = 0; src.loopEnd = b.buffer.duration; }
    src.connect(gain).connect(this.out);
    const when = this.ctx.currentTime + 0.01;
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(1, when + (off > 0 ? FADE_S : 0.0005)); // from the start: no fade to wait for
    src.start(when, off / 1000);
    src.onended = () => { if (this.source?.src === src) { this.source = null; this.playing = null; this.setWake(false); this.emit(); } };
    this.source = { src, gain };
    this.playing = { direction, loop, t0: when - off / 1000, lengthMs: b.lengthMs };
    this.setWake(loop);
    this.emit();
  }

  /** Fade the current source out over 8 ms, then stop it. */
  stopSource() {
    if (!this.source) return;
    const { src, gain } = this.source, t = this.ctx.currentTime;
    this.source = null;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    gain.gain.linearRampToValueAtTime(0, t + FADE_S);
    try { src.stop(t + FADE_S + 0.002); } catch { /* already stopped */ }
  }

  stop() { this.stopSource(); this.stopMedia(); this.playing = null; this.setWake(false); this.emit(); }

  /**
   * Loop forward through an <audio> element, so it keeps playing with the screen locked or the
   * page in the background. Call from a tap. The track is about two minutes of whole cycles, so
   * any gap where the element loops falls once every two minutes, not once a swing.
   */
  playLocked({ minutes = 2, keepTime = false } = {}) {
    this.unlock();
    const at = keepTime && this.media ? this.media.currentTime : 0;
    this.stopSource(); this.stopMedia();
    const { blob } = loopTrack(this.spec, { minutes, sampleRate: this.ctx.sampleRate, channels: 2 });
    const media = this.media = new Audio(URL.createObjectURL(blob));
    media.loop = true; media.setAttribute("playsinline", "");
    media.volume = volumeGain(this.volume ?? 1); // iOS ignores this: there the phone's own buttons set the level
    media.addEventListener("loadedmetadata", () => { if (at) media.currentTime = at % media.duration; }, { once: true });
    media.play().catch(() => this.stop());
    this.playing = { direction: "forward", loop: true, locked: true, lengthMs: this.timeline.lengthMs };
    if (navigator.mediaSession) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: "Tempo practice", artist: "OSSGolf" });
      navigator.mediaSession.setActionHandler("play", () => media.play());
      navigator.mediaSession.setActionHandler("pause", () => media.pause());
      try { navigator.mediaSession.setActionHandler("stop", () => this.stop()); } catch { /* not supported */ }
    }
    this.emit();
  }

  stopMedia() {
    if (!this.media) return;
    this.media.pause();
    URL.revokeObjectURL(this.media.src);
    this.media = null;
  }

  /**
   * Where the playhead is, or null when stopped: { ms (swing time, clamped to the cycle), phase
   * ("count", "back", "pause", "down", "follow" or "rest") }. It is what you hear now, so the output
   * latency (150 to 250 ms on AirPods) is taken off. Playing backward, the rest comes after
   * takeaway, so its phase is "rest" and ms holds at 0.
   */
  position() {
    if (!this.playing || !this.ctx) return null;
    if (this.playing.locked) {
      if (!this.media) return null;
      return phaseAt(this.timeline, this.timeline.start + (this.media.currentTime * 1000) % this.playing.lengthMs);
    }
    const latency = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    let off = (this.ctx.currentTime - latency - this.playing.t0) * 1000;
    if (off < 0) off = 0;
    if (this.playing.loop) off %= this.playing.lengthMs;
    if (this.playing.direction === "reverse" && off > this.timeline.followEnd) return { ms: 0, phase: "rest" };
    return phaseAt(this.timeline, this.fromOffset(this.playing.direction, off));
  }

  positionMs() { return this.position()?.ms ?? null; }

  /**
   * The level, 0 to 1 on the slider. Everything live goes through one gain, moved over 30 ms so a
   * drag does not click. A locked loop plays through an <audio> element, whose level iOS does not
   * let a page set.
   */
  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 1));
    const g = volumeGain(this.volume);
    if (this.out) this.out.gain.setTargetAtTime(g, this.ctx.currentTime, 0.03);
    if (this.media) { try { this.media.volume = g; } catch { /* read-only on iOS */ } }
  }

  /** Play one sound on its own ({ impact }, { toneVoice } or { voice }), over anything playing. */
  audition(which) {
    this.unlock();
    const r = audition(this.spec, which, this.ctx.sampleRate), b = this.ctx.createBuffer(2, r.left.length, this.ctx.sampleRate);
    b.copyToChannel(r.left, 0); b.copyToChannel(r.right, 1);
    if (this.preview) { try { this.preview.stop(); } catch { /* ended */ } }
    const src = this.ctx.createBufferSource();
    src.buffer = b; src.connect(this.out); src.start(this.ctx.currentTime + 0.005);
    this.preview = src;
  }

  /** Scrubbing: short grains from the forward buffer, or the reverse one when dragging backward. */
  scrub(ms) {
    this.unlock();
    if (this.playing) this.stop();
    const now = performance.now(), prev = this.lastScrubMs;
    this.lastScrubMs = ms;
    // The first touch plays a grain at once; after that, one every 28 ms while the finger moves.
    if (prev != null && (now - this.lastGrain < GRAIN_EVERY_MS || Math.abs(ms - prev) < 0.5)) return;
    this.lastGrain = now;
    const direction = prev == null || ms >= prev ? "forward" : "reverse", b = this.buffer(direction);
    const off = this.toOffset(direction, ms) / 1000, ctx = this.ctx, t = ctx.currentTime + 0.005, d = GRAIN_MS / 1000;
    if (off < 0 || off > b.buffer.duration - d) return;
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = b.buffer;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(GRAIN_PEAK, t + d * 0.35);
    g.gain.linearRampToValueAtTime(0, t + d);
    src.connect(g).connect(this.out);
    src.start(t, off, d);
  }

  scrubEnd() { this.lastScrubMs = null; }

  async setWake(on) {
    try {
      if (on && !this.wakeLock && navigator.wakeLock) { this.wakeLock = await navigator.wakeLock.request("screen"); this.wakeLock.addEventListener("release", () => { this.wakeLock = null; }); }
      else if (!on && this.wakeLock) { await this.wakeLock.release(); this.wakeLock = null; }
    } catch { /* not allowed right now; the screen may sleep */ }
  }

  state() { return { ready: !!this.ctx && this.ctx.state === "running", ctxState: this.ctx?.state ?? "none", playing: this.playing && { ...this.playing } }; }
}
