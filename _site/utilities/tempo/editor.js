// The curve editor: one canvas, x = swing time, y = pitch on a log Hz axis.
// The count-in and the rest are drawn as compressed zones at either end so the swing itself gets
// the width. Points drag (relative to where you grab them), bend handles drag the curve's shape,
// the top strip and any empty area scrub, and a tap selects the stage under the finger. A tap on a
// point or on a time in the bottom strip asks the page to open that stage's settings.
import { timeline, pitchOn, ease, FOLLOW_DROP } from "./engine/model.js";

const F_MIN = 70, F_MAX = 2700;
const HIT = 30;            // px, pointer hit radius for points: a 60 px target under a thumb
const TAP_SLOP = 6;        // px of movement before a press becomes a drag
/** Layout at the base size; resize() scales them (and the type) with the plot, in whole pixels. */
const BASE = { RULER: 20, LANE: 30, GUTTER: 34, RIGHT: 6 };
const PULSE_MS = 1600, PULSE_FOR_MS = 16000;
const FLASH_MS = 900;      // how long the curve glows after a new tempo is picked
const OCTAVES = [131, 262, 523, 1047, 2093];
const POINT_NAMES = { start: "START", top: "TOP", impact: "IMPACT", follow: "FOLLOW" };
const BEAT_HZ = 1047;

const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, k) => a + (b - a) * k;

export class CurveEditor {
  constructor({ canvas, wrap, nodesEl, onChange, onCommit, onSelect, onScrub, onScrubEnd, reducedMotion }) {
    Object.assign(this, { canvas, wrap, nodesEl, onChange, onCommit, onSelect, onScrub, onScrubEnd });
    this.ctx = canvas.getContext("2d");
    this.spec = null; this.stage = "backswing"; this.playMs = null; this.cursorMs = null; this.playDir = "forward";
    this.drag = null; this.hover = null; this.layout = null; this.target = null; this.raf = 0;
    this.reducedMotion = reducedMotion;
    this.colors = {
      bg: css("--bg-deep"), border: css("--border"), border2: css("--border-2"), text: css("--text"),
      muted: css("--muted"), dim: css("--dim"), accent: css("--accent"), flag: css("--flag"), flagSoft: css("--flag-soft"), panel: css("--panel"),
    };
    this.mono = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim();
    new ResizeObserver(() => this.resize()).observe(wrap);
    canvas.addEventListener("pointerdown", e => this.down(e));
    canvas.addEventListener("pointermove", e => this.move(e));
    canvas.addEventListener("pointerup", e => this.up(e));
    canvas.addEventListener("pointercancel", e => this.up(e, true));
    canvas.addEventListener("pointerleave", () => { if (!this.drag) { this.hover = null; this.setCursor(); this.request(); } });
    this.resize();
  }

  // ---------- state in ----------
  setSpec(spec) {
    this.spec = spec; this.t = timeline(spec);
    this.target = this.computeLayout();
    if (!this.layout || this.reducedMotion || this.drag) { if (!this.drag || !this.layout) this.layout = { ...this.target }; }
    this.request();
  }
  setStage(stage) { this.stage = stage; this.request(); }
  setPlayhead(ms, dir) { this.playMs = ms; this.playDir = dir; this.request(); }
  setCursor_(ms) { this.cursorMs = ms; this.request(); }
  /** First use: rings pulse on the points you can drag, until the first touch. */
  setPulse(on) { this.pulseT0 = on ? performance.now() : null; this.request(); }

  /** A new tempo was picked: the curve and its times glow and fade, so the change is seen. */
  flash() {
    this.flashT0 = performance.now();
    this.wrap.classList.remove("updated"); void this.wrap.offsetWidth; // restart the frame's fade
    this.wrap.classList.add("updated");
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => { this.wrap.classList.remove("updated"); this.request(); }, FLASH_MS);
    this.request();
  }
  /** 1 at the moment of the change, falling to 0. Under reduced motion it holds, then goes. */
  flashLevel() {
    if (this.flashT0 == null) return 0;
    const k = 1 - (performance.now() - this.flashT0) / FLASH_MS;
    if (k <= 0) { this.flashT0 = null; return 0; }
    if (this.reducedMotion) return 0.6;
    this.request();
    return k * k;
  }

  resize() {
    // Whole CSS pixels, so the backing store maps 1:1 onto device pixels and nothing is resampled.
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    this.W = Math.max(1, this.wrap.clientWidth); this.H = Math.max(1, this.wrap.clientHeight); this.dpr = dpr;
    this.canvas.style.width = `${this.W}px`; this.canvas.style.height = `${this.H}px`;
    this.canvas.width = Math.round(this.W * dpr); this.canvas.height = Math.round(this.H * dpr);
    // Type and margins grow with the plot: 1 on a phone, up to 1.4 on a big desktop plot.
    this.k = clamp(Math.min(this.W / 620, this.H / 300), 1, 1.4);
    for (const [key, v] of Object.entries(BASE)) this[key] = Math.round(v * this.k);
    if (this.spec) { this.target = this.computeLayout(); this.layout = { ...this.target }; }
    this.request();
  }

  // ---------- geometry ----------
  computeLayout() {
    const t = this.t, s = this.spec, plotW = this.W - this.GUTTER - this.RIGHT;
    const countW = t.beats.length ? clamp(plotW * 0.12, 34, 132) : 0;
    const restW = s.restMs > 0 ? clamp(plotW * 0.085, 46, 104) : 0;
    const swingW = plotW - countW - restW - 8;
    const span = t.followEnd; // the swing fills the width
    return { countW, restW, span, pxPerMs: swingW / Math.max(1, span) };
  }
  get swingX() { return this.GUTTER + this.layout.countW + 4; }
  get plotTop() { return this.RULER + 6; }
  get plotBottom() { return this.H - this.LANE - 4; }
  X(ms) {
    const L = this.layout, t = this.t, sx = this.swingX;
    if (ms < 0) return t.start < 0 ? sx - 4 - (ms / t.start) * (L.countW - 4) : sx;
    if (ms <= t.followEnd) return sx + ms * L.pxPerMs;
    return this.restX0() + (this.spec.restMs ? (ms - t.followEnd) / this.spec.restMs : 0) * (L.restW - 4);
  }
  /** Where the rest zone starts: straight after the swing. */
  restX0() { return this.swingX + this.layout.span * this.layout.pxPerMs + 4; }
  msAt(x) {
    const L = this.layout, t = this.t, sx = this.swingX, fe = sx + t.followEnd * L.pxPerMs, r0 = this.restX0();
    if (x < sx) return t.start < 0 ? clamp((sx - 4 - x) / Math.max(1, L.countW - 4), 0, 1) * t.start : 0;
    if (x <= fe) return (x - sx) / L.pxPerMs;
    if (x < r0) return t.followEnd;
    return t.followEnd + clamp((x - r0) / Math.max(1, L.restW - 4), 0, 1) * this.spec.restMs;
  }
  Y(hz) {
    const a = Math.log(F_MIN), b = Math.log(F_MAX), top = this.plotTop, bot = this.plotBottom;
    return bot - (Math.log(hz) - a) / (b - a) * (bot - top);
  }
  hzAt(y) {
    const a = Math.log(F_MIN), b = Math.log(F_MAX), top = this.plotTop, bot = this.plotBottom;
    return Math.exp(a + (bot - y) / (bot - top) * (b - a));
  }

  /** The draggable points for the current spec and stage. */
  points() {
    const s = this.spec, t = this.t, P = [];
    const mid = (a, b) => (a + b) / 2;
    P.push({ id: "start", x: this.X(0), y: this.Y(s.startHz), axes: "y", tap: "backswing", dragStage: "backswing", label: "Start pitch" });
    if (this.stage === "backswing")
      P.push({ id: "backBend", x: this.X(t.top / 2), y: this.Y(pitchOn(s, t, t.top / 2)), axes: "bend", tap: "backswing", dragStage: "backswing", bend: true, label: "Backswing shape" });
    P.push({ id: "top", x: this.X(t.top), y: this.Y(s.topHz), axes: "xy", tap: "top", dragStage: "top", label: "Top of the backswing" });
    if (this.stage === "top" || s.pauseMs > 0)
      P.push({ id: "pause", x: this.X(t.downStart) + (s.pauseMs ? 0 : 14), y: this.Y(s.topHz), axes: "x", tap: "top", dragStage: "top", small: true, label: "End of the pause" });
    if (this.stage === "downswing")
      P.push({ id: "downBend", x: this.X(mid(t.downStart, t.impact)), y: this.Y(pitchOn(s, t, mid(t.downStart, t.impact))), axes: "bend", tap: "downswing", dragStage: "downswing", bend: true, label: "Downswing shape" });
    P.push({ id: "impact", x: this.X(t.impact), y: this.Y(s.impactHz), axes: "xy", tap: "impact", dragStage: "downswing", impact: true, label: "Impact" });
    if (s.followMs > 0 || this.stage === "follow")
      P.push({ id: "follow", x: this.X(t.followEnd) + (s.followMs ? 0 : 14), y: this.Y(s.impactHz * FOLLOW_DROP), axes: "x", tap: "follow", dragStage: "follow", small: true, label: "End of the follow-through" });
    return P;
  }

  /** Stage bands on the x axis, for highlighting and tap-to-select. */
  bands() {
    const s = this.spec, t = this.t, X = ms => this.X(ms), B = {};
    const cz0 = this.GUTTER, cz1 = this.swingX - 2, rz0 = this.restX0() - 2, rz1 = rz0 + this.layout.restW;
    if (t.beats.length) B.count = [cz0, cz1];
    const xt = X(t.top), xd = X(t.downStart), xi = X(t.impact), xf = X(t.followEnd);
    B.backswing = [X(0) - (t.beats.length ? 0 : 10), xt - 7];
    B.top = [xt - 7, xd + 7];
    B.downswing = [xd + 7, xi - 8];
    B.impact = [xi - 8, xi + 8];
    B.follow = [xi + 8, Math.max(xf, xi + 22)];
    if (s.restMs > 0) B.rest = [Math.max(rz0, xi + 22), rz1];
    return B;
  }

  stageAt(x) {
    const B = this.bands();
    for (const [k, [a, b]] of Object.entries(B)) if (x >= a && x <= b) return k;
    const keys = Object.keys(B);
    return x < B[keys[0]][0] ? keys[0] : keys[keys.length - 1];
  }

  /** The stage whose time sits under x in the bottom strip. */
  laneStageAt(x) {
    const t = this.t, s = this.spec;
    if (x < this.swingX - 2) return t.beats.length ? "count" : "backswing";
    const ms = this.msAt(x);
    if (ms < t.top) return "backswing";
    if (ms < t.downStart) return "top";
    if (ms < t.impact) return "downswing";
    if (s.followMs > 0 && x <= this.X(t.followEnd) + 4) return "follow";
    return s.restMs > 0 ? "rest" : "follow";
  }
  get laneTop() { return this.H - this.LANE - 2; }

  /** Which stage the swing is in at a time (for the rail's "now" marker). */
  stageOfMs(ms) {
    const t = this.t;
    if (ms == null) return null;
    if (ms < 0) return "count";
    if (ms < t.top) return "backswing";
    if (ms < t.downStart) return "top";
    if (ms < t.impact - 5) return "downswing";
    if (ms < t.impact + 60) return "impact";
    if (ms <= t.followEnd) return "follow";
    return "rest";
  }

  // ---------- pointer ----------
  local(e) { const r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  hit(x, y) {
    let best = null, bd = HIT;
    for (const p of this.points()) {
      const d = Math.hypot(p.x - x, p.y - y) - (p.bend ? 2 : 0);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  down(e) {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const { x, y } = this.local(e);
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* a pointer the browser no longer tracks */ }
    const p = y > this.RULER ? this.hit(x, y) : null;
    const playX = this.playX();
    if (!p && y >= this.laneTop) this.drag = { kind: "lane", x0: x, y0: y, id: e.pointerId };
    else if (p) this.drag = { kind: "point", p, x0: x, y0: y, spec0: { ...this.spec }, moved: false, id: e.pointerId };
    else if (y <= this.RULER + 2 || (playX != null && Math.abs(x - playX) < 14)) this.startScrub(x, e.pointerId);
    else this.drag = { kind: "pending", x0: x, y0: y, moved: false, id: e.pointerId };
    this.setCursor(); this.request();
  }

  startScrub(x, id) {
    this.drag = { kind: "scrub", id, moved: true };
    const ms = this.scrubMs(x);
    this.cursorMs = ms; this.onScrub(ms);
  }
  scrubMs(x) { return clamp(this.msAt(x), this.t.start, this.t.end); }

  move(e) {
    const { x, y } = this.local(e);
    const d = this.drag;
    if (!d) { const p = y > this.RULER ? this.hit(x, y) : null; const h = p ? p.id : y <= this.RULER + 2 ? "ruler" : y >= this.laneTop ? "lane" : null; if (h !== this.hover) { this.hover = h; this.setCursor(); this.request(); } return; }
    if (d.id !== e.pointerId) return;
    if (d.kind === "lane") return;
    if (d.kind === "pending") {
      if (Math.hypot(x - d.x0, y - d.y0) > TAP_SLOP) { this.startScrub(x, d.id); this.setCursor(); }
      return;
    }
    if (d.kind === "scrub") { const ms = this.scrubMs(x); this.cursorMs = ms; this.onScrub(ms); this.request(); return; }
    if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < TAP_SLOP) return;
    if (!d.moved) { d.moved = true; this.onSelect(d.p.dragStage); }
    const patch = this.dragPatch(d, x, y);
    if (patch) this.onChange(patch);
  }

  dragPatch(d, x, y) {
    const s0 = d.spec0, id = d.p.id, dms = (x - d.x0) / this.layout.pxPerMs;
    const hzFrom = (hz0) => clamp(this.hzAt(this.Y(hz0) + (y - d.y0)), 80, 2400);
    switch (id) {
      case "start": return { startHz: Math.round(hzFrom(s0.startHz)) };
      case "top": return { backMs: Math.round(s0.backMs + dms), topHz: Math.round(hzFrom(s0.topHz)) };
      case "pause": return { pauseMs: Math.round(Math.max(0, s0.pauseMs + dms)) };
      case "impact": return { downMs: Math.round(s0.downMs + dms), impactHz: Math.round(hzFrom(s0.impactHz)) };
      case "follow": return { followMs: Math.round(Math.max(0, s0.followMs + dms)) };
      case "backBend": return { backBend: solveBend(s0.startHz, s0.topHz, this.hzAt(d.p.y + (y - d.y0)), s0.backBend) };
      case "downBend": return { downBend: solveBend(s0.topHz, s0.impactHz, this.hzAt(d.p.y + (y - d.y0)), s0.downBend) };
    }
    return null;
  }

  up(e, cancelled) {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    this.drag = null;
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    const { x, y } = this.local(e);
    if (d.kind === "scrub") this.onScrubEnd(this.cursorMs);
    else if (d.kind === "lane") { if (!cancelled && Math.hypot(x - d.x0, y - d.y0) < TAP_SLOP * 2) this.onSelect(this.laneStageAt(x), { open: true }); }
    else if (d.kind === "pending" && !cancelled) this.onSelect(this.stageAt(x));
    else if (d.kind === "point") { if (!d.moved) { if (!cancelled) this.onSelect(d.p.tap, { open: true }); } else this.onCommit(); }
    this.target = this.computeLayout();
    this.setCursor(); this.request();
  }

  setCursor() {
    const c = this.canvas.classList, d = this.drag;
    c.toggle("grabbing", !!d && d.kind === "point");
    c.toggle("scrub", (!!d && d.kind === "scrub") || (!d && this.hover === "ruler"));
    c.toggle("grab", !d && !!this.hover && this.hover !== "ruler" && this.hover !== "lane");
    c.toggle("tap", !d && this.hover === "lane");
  }

  playX() {
    const ms = this.playMs ?? this.cursorMs;
    if (ms == null || !this.t) return null;
    if (ms > this.t.end || ms < this.t.start) return null;
    return this.X(ms);
  }

  // ---------- keyboard (via focusable buttons laid over the points) ----------
  syncNodeButtons() {
    const pts = this.points(), el = this.nodesEl, have = new Map([...el.children].map(b => [b.dataset.id, b]));
    for (const p of pts) {
      let b = have.get(p.id);
      if (!b) {
        b = document.createElement("button"); b.type = "button"; b.className = "node-btn"; b.dataset.id = p.id;
        b.addEventListener("keydown", e => this.key(e, b.dataset.id));
        b.addEventListener("focus", () => { this.focusId = b.dataset.id; const q = this.points().find(q => q.id === b.dataset.id); if (q) this.onSelect(q.tap, { keepFocus: true }); this.request(); });
        b.addEventListener("blur", () => { this.focusId = null; this.request(); });
        el.appendChild(b);
      }
      have.delete(p.id);
      b.style.left = `${p.x + 1}px`; b.style.top = `${p.y + 1}px`;
      b.setAttribute("aria-label", `${p.label}: ${this.describe(p.id)}`);
    }
    for (const b of have.values()) if (document.activeElement !== b) b.remove();
  }

  describe(id) {
    const s = this.spec;
    switch (id) {
      case "start": return `${s.startHz} Hz`;
      case "top": return `backswing ${s.backMs} ms, ${s.topHz} Hz`;
      case "pause": return `pause ${s.pauseMs} ms`;
      case "impact": return `downswing ${s.downMs} ms, ${s.impactHz} Hz`;
      case "follow": return `${s.followMs} ms`;
      case "backBend": return `bend ${s.backBend.toFixed(2)}`;
      case "downBend": return `bend ${s.downBend.toFixed(2)}`;
    }
    return "";
  }

  key(e, id) {
    const s = this.spec, big = e.shiftKey, semis = big ? 12 : 1, ms = big ? 50 : 10;
    const dx = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const dy = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    const st = (hz, n) => Math.round(clamp(hz * Math.pow(2, n * semis / 12), 80, 2400));
    let patch = null;
    switch (id) {
      case "start": if (dy) patch = { startHz: st(s.startHz, dy) }; break;
      case "top": patch = dx ? { backMs: s.backMs + dx * ms } : { topHz: st(s.topHz, dy) }; break;
      case "pause": if (dx) patch = { pauseMs: Math.max(0, s.pauseMs + dx * ms) }; break;
      case "impact": patch = dx ? { downMs: s.downMs + dx * ms } : { impactHz: st(s.impactHz, dy) }; break;
      case "follow": if (dx) patch = { followMs: Math.max(0, s.followMs + dx * ms) }; break;
      case "backBend": if (dy) patch = { backBend: clamp(s.backBend + (s.topHz >= s.startHz ? -dy : dy) * 0.05, -1, 1) }; break;
      case "downBend": if (dy) patch = { downBend: clamp(s.downBend + (s.impactHz >= s.topHz ? -dy : dy) * 0.05, -1, 1) }; break;
    }
    if (patch) { this.onChange(patch); this.onCommit(); }
  }

  /** A canvas font at a whole pixel size, scaled with the plot. */
  font(px, weight = "") { return `${weight ? weight + " " : ""}${Math.round(px * this.k)}px ${this.mono}`; }

  // ---------- drawing ----------
  request() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }

  draw() {
    if (!this.spec || !this.layout) return;
    // Ease the time scale toward its target after a drag so the curve settles instead of jumping.
    if (!this.drag && this.target) {
      let still = true;
      for (const k of Object.keys(this.target)) {
        const v = this.layout[k], g = this.target[k];
        if (Math.abs(v - g) > 1e-3 * Math.max(1, Math.abs(g))) { this.layout[k] = this.reducedMotion ? g : lerp(v, g, 0.25); still = false; }
        else this.layout[k] = g;
      }
      if (!still) this.request();
    }
    const c = this.ctx, C = this.colors, W = this.W, H = this.H, s = this.spec, t = this.t;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const top = this.plotTop, bot = this.plotBottom, B = this.bands();

    // Ruler strip
    c.fillStyle = "rgba(255,255,255,0.025)"; c.fillRect(0, 0, W, this.RULER);
    c.fillStyle = C.border; c.fillRect(0, this.RULER, W, 1);

    // Selected stage band
    const sel = B[this.stage];
    if (sel) {
      const [a, b] = sel;
      c.fillStyle = "rgba(143,212,107,0.085)"; c.fillRect(a, this.RULER + 1, b - a, H - this.RULER - 1);
      c.fillStyle = "rgba(143,212,107,0.35)"; c.fillRect(a, this.RULER + 1, 1, H - this.RULER); c.fillRect(b - 1, this.RULER + 1, 1, H - this.RULER);
    }

    // Compressed zones: count-in and rest, hatched.
    const hatch = (x0, x1) => {
      if (x1 - x0 < 2) return;
      c.save(); c.beginPath(); c.rect(x0, top - 4, x1 - x0, bot - top + 8); c.clip();
      c.strokeStyle = "rgba(143,160,148,0.10)"; c.lineWidth = 1;
      for (let x = x0 - (bot - top); x < x1; x += 7) { c.beginPath(); c.moveTo(x, bot + 4); c.lineTo(x + (bot - top) + 8, top - 4); c.stroke(); }
      c.restore();
    };
    const czA = this.GUTTER, czB = this.swingX - 4, rzA = this.restX0(), rzB = rzA + this.layout.restW - 4;
    if (t.beats.length) hatch(czA, czB);
    if (s.restMs > 0) hatch(rzA, Math.min(W - this.RIGHT, rzB));

    // Octave grid + labels
    c.font = this.font(10); c.textBaseline = "middle"; c.textAlign = "left";
    for (const hz of OCTAVES) {
      const y = Math.round(this.Y(hz)) + 0.5;
      c.strokeStyle = "rgba(143,160,148,0.13)"; c.setLineDash([2, 4]); c.beginPath(); c.moveTo(this.GUTTER, y); c.lineTo(W - this.RIGHT, y); c.stroke(); c.setLineDash([]);
    }
    // The pitch axis in plain words: high at the top, low at the bottom.
    c.font = this.font(9.5, 600); c.fillStyle = C.muted;
    c.fillText("HIGH", 5, top + 8); c.fillText("LOW", 5, bot - 8);
    if (bot - top > 150) {
      c.save(); c.translate(Math.round(this.GUTTER / 2) - 3, Math.round((top + bot) / 2)); c.rotate(-Math.PI / 2);
      c.textAlign = "center"; c.fillStyle = C.dim; c.fillText("PITCH", 0, 0); c.restore();
    }
    c.font = this.font(10);

    // Ruler ticks (swing zone, every 100 ms; labels every 500 ms or 250 ms when wide)
    const ry = Math.round(this.RULER * 0.45); // the ruler's text line
    const pxMs = this.layout.pxPerMs, labelEvery = pxMs * 250 > 64 ? 250 : pxMs * 500 > 44 ? 500 : 1000;
    c.textAlign = "center"; c.textBaseline = "middle";
    for (let ms = 0; ms <= t.followEnd + 1; ms += 100) {
      const x = Math.round(this.X(ms)) + 0.5, major = ms % labelEvery === 0;
      c.fillStyle = major ? C.muted : C.border2; c.fillRect(x - 0.5, major ? this.RULER - 7 : this.RULER - 4, 1, major ? 7 : 4);
      if (major && ms > 0 && (s.restMs <= 0 || x < rzA - 26 * this.k)) { c.fillStyle = C.muted; c.fillText(ms >= 1000 ? `${String(+(ms / 1000).toFixed(2))} s` : `${ms}`, Math.round(x), ry); }
    }
    c.fillStyle = C.muted; c.textAlign = "left"; c.fillText("ms", 6, ry);

    // Zone labels in the ruler
    c.font = this.font(9.5, 600); c.fillStyle = C.muted; c.textAlign = "center";
    if (t.beats.length && czB - czA > 30) c.fillText(czB - czA > 60 ? "COUNT-IN" : "COUNT", Math.round((czA + czB) / 2), ry);
    if (s.restMs > 0 && rzB - rzA > 24 && rzA < W - 20) c.fillText("REST", Math.round((rzA + Math.min(rzB, W - this.RIGHT)) / 2), ry);

    // Count-in beats
    for (const b of t.beats) {
      const x = this.X(b), y = this.Y(BEAT_HZ);
      c.fillStyle = "rgba(230,234,217,0.16)"; c.fillRect(Math.round(x) - 0.5, y, 1, bot - y);
      c.fillStyle = this.stage === "count" ? C.accent : C.muted;
      c.fillRect(Math.round(x) - 3, y - 3, 6, 6);
    }

    this.drawSweep();

    // Lane labels: durations under each region
    this.drawLane();

    // Playhead / cursor
    const ms = this.playMs ?? this.cursorMs;
    if (ms != null) this.drawPlayhead(ms, this.playMs != null);

    this.drawPulse();
    this.drawReadout();

    this.syncNodeButtons();
  }

  drawSweep() {
    const c = this.ctx, C = this.colors, s = this.spec, t = this.t, bot = this.plotBottom;
    const segs = [
      ["backswing", 0, t.top], ["top", t.top, t.downStart], ["downswing", t.downStart, t.impact], ["follow", t.impact, t.followEnd],
    ];
    const path = (a, b) => {
      c.beginPath();
      const x0 = this.X(a), x1 = this.X(b), n = Math.max(2, Math.ceil((x1 - x0) / 1.5));
      for (let i = 0; i <= n; i++) {
        const ms = a + (b - a) * i / n, hz = pitchOn(s, t, ms) ?? s.impactHz;
        const x = this.X(ms), y = this.Y(hz);
        i ? c.lineTo(x, y) : c.moveTo(x, y);
      }
      return [x0, x1];
    };
    // soft fill under the curve
    const grad = c.createLinearGradient(0, this.plotTop, 0, bot);
    grad.addColorStop(0, "rgba(143,212,107,0.20)"); grad.addColorStop(1, "rgba(143,212,107,0)");
    const [fx0] = path(0, t.impact);
    const fx1 = this.X(t.impact);
    c.lineTo(fx1, bot); c.lineTo(fx0, bot); c.closePath(); c.fillStyle = grad; c.fill();

    for (const [stage, a, b] of segs) {
      if (b - a < 0.5) continue;
      const on = this.stage === stage || (stage === "downswing" && this.stage === "impact");
      path(a, b);
      c.lineJoin = "round"; c.lineCap = "round";
      if (stage === "follow") {
        const g = c.createLinearGradient(this.X(a), 0, this.X(b), 0);
        g.addColorStop(0, on ? C.accent : "rgba(143,212,107,0.8)"); g.addColorStop(1, "rgba(143,212,107,0.05)");
        c.strokeStyle = g; c.lineWidth = on ? 3 : 2; c.setLineDash([]);
      } else {
        c.strokeStyle = on ? C.accent : "rgba(143,212,107,0.72)"; c.lineWidth = on ? 3.2 : 2.2;
      }
      if (on) { c.save(); c.shadowColor = "rgba(143,212,107,0.55)"; c.shadowBlur = 10; c.stroke(); c.restore(); } else c.stroke();
    }

    // just changed: the whole curve glows, then settles
    const glow = this.flashLevel();
    if (glow > 0) {
      path(0, t.followEnd);
      c.save(); c.strokeStyle = `rgba(230,234,217,${0.9 * glow})`; c.lineWidth = 3 + 4 * glow;
      c.shadowColor = `rgba(143,212,107,${glow})`; c.shadowBlur = 18; c.stroke(); c.restore();
    }

    // impact line
    const xi = this.X(t.impact);
    c.strokeStyle = "rgba(224,40,30,0.55)"; c.lineWidth = 1; c.setLineDash([3, 3]);
    c.beginPath(); c.moveTo(Math.round(xi) + 0.5, this.plotTop - 4); c.lineTo(Math.round(xi) + 0.5, bot); c.stroke(); c.setLineDash([]);

    // bend guide: chord from end to end of the selected ramp
    const chord = (a, b, f0, f1) => {
      c.strokeStyle = "rgba(230,234,217,0.22)"; c.setLineDash([3, 3]); c.lineWidth = 1;
      c.beginPath(); c.moveTo(this.X(a), this.Y(f0)); c.lineTo(this.X(b), this.Y(f1)); c.stroke(); c.setLineDash([]);
    };
    if (this.stage === "backswing") chord(0, t.top, s.startHz, s.topHz);
    if (this.stage === "downswing") chord(t.downStart, t.impact, s.topHz, s.impactHz);

    this.drawPoints();
  }

  drawPoints() { const P = this.points(); this.drawNames(P); for (const p of P) this.drawPoint(p); }

  /** A name beside each point, set off to the side the curve leaves clear. */
  drawNames(P) {
    const c = this.ctx, C = this.colors, top = this.plotTop + 7, bot = this.plotBottom - 7;
    c.font = this.font(9.5, 600); c.textBaseline = "middle";
    for (const p of P) {
      const name = POINT_NAMES[p.id];
      if (!name || (p.id === "follow" && !this.spec.followMs)) continue;
      const [align, dx, dy] = p.id === "start" ? ["left", 14, 15] : p.id === "top" ? ["right", -13, -13] : p.id === "impact" ? ["left", 14, -13] : ["right", 9, 18];
      const w = c.measureText(name).width;
      let x = p.x + dx, y = clamp(p.y + dy, top, bot);
      if (align === "left" && x + w > this.W - this.RIGHT) x = this.W - this.RIGHT - w;
      if (align === "right" && x - w < this.GUTTER) x = this.GUTTER + w;
      c.textAlign = align;
      c.fillStyle = p.impact ? C.flagSoft : p.tap === this.stage || p.dragStage === this.stage ? C.text : C.muted;
      c.fillText(name, Math.round(x), Math.round(y));
    }
  }

  /** First use: a ring breathes out from each point that drags. Still under reduced motion. */
  drawPulse() {
    if (this.pulseT0 == null) return;
    const age = performance.now() - this.pulseT0;
    if (age > PULSE_FOR_MS || this.drag) { this.pulseT0 = null; return; }
    const c = this.ctx, k = this.reducedMotion ? 0.35 : (age % PULSE_MS) / PULSE_MS;
    for (const p of this.points()) {
      if (p.small || p.bend) continue;
      c.strokeStyle = p.impact ? `rgba(255,106,92,${0.75 * (1 - k)})` : `rgba(143,212,107,${0.75 * (1 - k)})`;
      c.lineWidth = 2; c.beginPath(); c.arc(p.x, p.y, 11 + 14 * k, 0, Math.PI * 2); c.stroke();
    }
    if (!this.reducedMotion) this.request();
  }

  /** While a point drags, its value rides above the finger, where the finger does not cover it. */
  drawReadout() {
    const d = this.drag;
    if (!d || d.kind !== "point" || !d.moved) return;
    const p = this.points().find(q => q.id === d.p.id), s = this.spec;
    if (!p) return;
    const txt = { start: `${s.startHz} Hz`, top: `${s.backMs} ms`, pause: `+${s.pauseMs} ms pause`, impact: `${s.downMs} ms`, follow: `${s.followMs} ms` }[p.id];
    if (!txt) return;
    const c = this.ctx, C = this.colors;
    c.font = this.font(13, 600); c.textAlign = "center"; c.textBaseline = "middle";
    const w = Math.ceil(c.measureText(txt).width) + 16, h = 26;
    const x = clamp(Math.round(p.x), this.GUTTER + w / 2, this.W - this.RIGHT - w / 2);
    let y = Math.round(p.y) - 52;
    if (y - h / 2 < this.RULER + 3) y = Math.round(p.y) + 52;
    c.fillStyle = C.text; c.fillRect(x - w / 2, y - h / 2, w, h);
    c.fillStyle = C.bg; c.fillText(txt, x, y + 0.5);
  }

  drawPoint(p) {
    const c = this.ctx, C = this.colors, hot = this.hover === p.id || this.drag?.p?.id === p.id || this.focusId === p.id;
    const onStage = p.tap === this.stage || p.dragStage === this.stage;
    if (p.bend) {
      const r = hot ? 10 : 8.5;
      c.save(); c.translate(p.x, p.y); c.rotate(Math.PI / 4);
      c.fillStyle = C.bg; c.strokeStyle = C.text; c.lineWidth = 1.75;
      c.fillRect(-r / 1.4, -r / 1.4, r * 1.41, r * 1.41); c.strokeRect(-r / 1.4, -r / 1.4, r * 1.41, r * 1.41);
      c.restore();
      return;
    }
    const r = p.small ? (hot ? 7.5 : 6) : (hot ? 11 : onStage ? 10 : 9);
    if (hot) { c.fillStyle = p.impact ? "rgba(224,40,30,0.22)" : "rgba(143,212,107,0.22)"; c.beginPath(); c.arc(p.x, p.y, r + 10, 0, Math.PI * 2); c.fill(); }
    c.beginPath();
    if (p.small) c.rect(p.x - r, p.y - r, r * 2, r * 2); else c.arc(p.x, p.y, r, 0, Math.PI * 2);
    c.fillStyle = p.impact ? C.flag : onStage ? C.accent : C.bg;
    c.fill();
    c.lineWidth = 2; c.strokeStyle = p.impact ? (hot ? C.text : C.flag) : onStage ? C.text : C.accent; c.stroke();
  }

  drawLane() {
    const c = this.ctx, C = this.colors, s = this.spec, t = this.t, y = this.H - this.LANE / 2 - 1;
    c.fillStyle = C.panel; c.fillRect(0, this.H - this.LANE - 2, this.W, this.LANE + 2);
    c.fillStyle = C.border2; c.fillRect(0, this.H - this.LANE - 2, this.W, 1);
    const glow = this.flashLevel();
    if (glow > 0) { c.fillStyle = `rgba(143,212,107,${0.28 * glow})`; c.fillRect(0, this.H - this.LANE - 1, this.W, this.LANE + 1); }
    c.font = this.font(12.5, 600); c.textBaseline = "middle"; c.textAlign = "center";
    const segs = [["backswing", 0, t.top, s.backMs], ["top", t.top, t.downStart, s.pauseMs, "+"], ["downswing", t.downStart, t.impact, s.downMs], ["follow", t.impact, t.followEnd, s.followMs]];
    for (const [stage, a, b, v, pre] of segs) {
      if (!v) continue;
      const x0 = this.X(a), x1 = this.X(b), w = x1 - x0, on = this.stage === stage;
      // bracket
      c.fillStyle = on ? C.accent : C.border2;
      c.fillRect(x0 + 1, this.H - this.LANE - 2, Math.max(1, w - 2), on ? 3 : 1);
      // a divider between neighbouring times
      c.fillStyle = C.border2; c.fillRect(Math.round(x0), this.H - this.LANE + 4, 1, this.LANE - 10);
      // A narrow time drops its unit, then its sign and a type size, before it is left out.
      let txt = (pre ?? "") + v + (w > 70 ? " ms" : "");
      c.font = this.font(12.5, 600);
      if (c.measureText(txt).width + 6 > w) { txt = String(v); c.font = this.font(10.5, 600); if (c.measureText(txt).width + 3 > w) continue; }
      c.fillStyle = on ? C.accent : C.text; c.fillText(txt, (x0 + x1) / 2, y);
      c.font = this.font(12.5, 600);
    }
    if (t.beats.length && this.swingX - this.GUTTER > 30) { c.fillStyle = this.stage === "count" ? C.accent : C.muted; c.fillText(`${t.beats.length}×`, (this.GUTTER + this.swingX - 4) / 2, y); }
    if (s.restMs > 0) { const a = this.restX0(), b = Math.min(this.W - this.RIGHT, a + this.layout.restW - 4); if (b - a > 36) { c.fillStyle = this.stage === "rest" ? C.accent : C.muted; c.fillText(`${(s.restMs / 1000).toFixed(1)} s`, (a + b) / 2, y); } }
  }

  drawPlayhead(ms, live) {
    const c = this.ctx, C = this.colors, s = this.spec, t = this.t;
    if (ms > t.end + 1 || ms < t.start - 1) return;
    let x = this.X(ms);
    if (this.playDir === "reverse" && live && ms < 0) x = this.X(0);
    x = Math.round(x) + 0.5;
    c.strokeStyle = live ? C.text : "rgba(230,234,217,0.6)"; c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(x, this.RULER); c.lineTo(x, this.H - this.LANE - 2); c.stroke();
    // head in the ruler
    c.fillStyle = live ? C.text : "rgba(230,234,217,0.8)";
    c.beginPath(); c.moveTo(x - 6, 2); c.lineTo(x + 6, 2); c.lineTo(x + 6, this.RULER - 7); c.lineTo(x, this.RULER); c.lineTo(x - 6, this.RULER - 7); c.closePath(); c.fill();
    // a dot riding the pitch
    if (ms >= 0 && ms <= t.followEnd) {
      const hz = pitchOn(s, t, ms);
      if (hz) { const y = this.Y(hz); c.fillStyle = C.text; c.beginPath(); c.arc(x, y, 4, 0, Math.PI * 2); c.fill(); c.strokeStyle = C.bg; c.lineWidth = 2; c.stroke(); }
    }
  }
}

/** The bend whose curve passes through hz at the middle of the ramp f0 -> f1. */
function solveBend(f0, f1, hz, fallback) {
  const span = Math.log(f1 / f0);
  if (Math.abs(span) < 1e-3) return fallback;
  const p = clamp(Math.log(hz / f0) / span, 0.004, 0.996);
  let lo = -1, hi = 1;           // ease(0.5, b) falls as b rises
  if (ease(0.5, lo) <= p) return -1;
  if (ease(0.5, hi) >= p) return 1;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (ease(0.5, m) > p) lo = m; else hi = m; }
  const b = (lo + hi) / 2;
  return Math.abs(b) < 0.04 ? 0 : Math.round(b * 100) / 100;
}
