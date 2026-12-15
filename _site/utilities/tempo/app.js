// The Tempo page: wiring between the spec, the metronome face, the golfer card, the curve editor,
// the stage tiles and the stage panel (a bottom sheet on a phone, inline on desktop).
import { defaultSpec, normalize, timeline, countGap, shapeName, SHAPES, VOICES, IMPACTS, TONE_VOICES, CLUBS } from "./engine/model.js";
import { PRESETS, presetById, golferLabel, TOUR_BANDS, TOUR_BPM } from "./engine/presets.js";
import { Player } from "./engine/player.js";
import { practiceTrack } from "./engine/wav.js";
import { CurveEditor } from "./editor.js";

// ---------- constants ----------
const STORE = "ossgolf-tempo", MINE = "ossgolf-tempo-mine";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const isTouch = matchMedia("(pointer: coarse)").matches;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const cap = w => w[0].toUpperCase() + w.slice(1);

/** The tiles, in order: the stages of the swing, then the sound. */
const STAGES = {
  sweep: ["count", "backswing", "top", "downswing", "impact", "follow", "rest", "sound"],
  click: ["sound"], // the metronome is one steady click: its only settings are its sound
};
const NAMES = {
  count: "Count-in", backswing: "Backswing", top: "Top", downswing: "Downswing", impact: "Impact",
  follow: "Follow-through", rest: "Rest", download: "Download", sound: "Sound",
};
/** Shorter names for the phone's tiles; the full name stays in the tile's label. */
const SHORT = { follow: "Follow" };
const metro = () => state.spec.sound === "click";
const nameOf = st => st === "sound" && metro() ? "Click" : NAMES[st];
/** Panels with no tile: Download opens from the transport. */
const EXTRA = ["download"];
const MODE_MAP = {
  click: { download: "download" }, // anything else lands on the one stage, the sound
  sweep: { download: "download", sound: "sound" },
};
const VOICE_INFO = {
  warm: ["Warm", "Round and soft"], bright: ["Bright", "Rich in overtones"], reed: ["Reed", "Hollow, like a clarinet"],
  pure: ["Pure", "One plain sine"], brass: ["Brass", "Opens up as it builds"], flute: ["Flute", "Soft, with breath"],
  whoosh: ["Whoosh", "Air that follows the pitch"],
};
const IMPACT_INFO = {
  ping: ["Ping", "Titanium driver"], flush: ["Flush", "Forged iron"], wood: ["Wood", "Persimmon"], boom: ["Boom", "A deep thud"],
  snap: ["Snap", "A dry clap"], chime: ["Chime", "A bell that rings on"], sparkle: ["Sparkle", "An arcade flourish"], none: ["None", "Sweep only"],
};
const TONE_INFO = {
  marimba: ["Marimba", "A wooden bar"], tine: ["Tine", "Electric piano"], bell: ["Bell", "A soft metal ring"],
  pluck: ["Pluck", "A picked string"], kalimba: ["Kalimba", "A thumb piano"], woodblock: ["Woodblock", "A rounded knock"],
  soft: ["Soft", "A gentle beep"], drop: ["Drop", "A water drop"],
};
const PANS = [[0, "Off"], [0.3, "Subtle"], [0.6, "Wide"]];
const CLUB_LABEL = { full: "Full swing", short: "Short game", putt: "Putting" };
const CLUB_SHORT = { full: "Full", short: "Short", putt: "Putt" };
const HINT_KEY = "ossgolf-tempo-hint-seen";
const phone = matchMedia("(max-width: 959px)");
/** The ratio as shown: rounded half up to one decimal, so 630/200 reads 3.2. */
const ratioText = s => (Math.round(s.backMs * 10 / s.downMs) / 10).toFixed(1);

// ---------- state ----------
const saved = (() => { try { return JSON.parse(localStorage.getItem(STORE)) ?? {}; } catch { return {}; } })();
const state = {
  // A first visit opens on the first tab, the metronome.
  spec: normalize(saved.spec ?? { ...defaultSpec(), sound: "click" }),
  stage: saved.stage ?? "sound",
  loop: saved.loop ?? true,
  volume: Number.isFinite(saved.volume) ? Math.min(1, Math.max(0, saved.volume)) : 1,
  muted: false,
  dl: { by: "reps", reps: 50, minutes: 5, channels: 1, ...(saved.dl ?? {}) },
  cursor: null,
};
const canShow = st => STAGES[state.spec.sound].includes(st) || EXTRA.includes(st);
if (!canShow(state.stage)) state.stage = STAGES[state.spec.sound][1];
let mine = (() => { try { return JSON.parse(localStorage.getItem(MINE)); } catch { return null; } })();


// ---------- dom helpers ----------
const $ = id => document.getElementById(id);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
}
const svg = (html, cls = "") => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 20 16"); s.setAttribute("aria-hidden", "true"); if (cls) s.setAttribute("class", cls); s.innerHTML = html; return s; };
const CHEV_L = '<path d="M7 1 2 6l5 5" fill="none" stroke="currentColor" stroke-width="1.8"/>';
const CHEV_R = '<path d="m1 1 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8"/>';

let toastTimer = 0;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 2200); }

const NOTES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
function noteName(hz) { const m = Math.round(69 + 12 * Math.log2(hz / 440)); return NOTES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1); }
const fmtS = ms => `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : ms < 10000 ? 1 : 0)} s`;
const fmtDur = sec => { const m = Math.floor(sec / 60), s = Math.round(sec % 60); return m ? `${m} min ${String(s).padStart(2, "0")} s` : `${s} s`; };

// ---------- player ----------
const player = new Player();
player.setSpec(state.spec);
let intentStop = false;
const unlockOnce = () => player.unlock();
document.addEventListener("pointerup", unlockOnce, { capture: true });
document.addEventListener("keydown", e => { if (e.key === " " || e.key === "Enter") unlockOnce(); }, { capture: true });

let lastAudio = 0, audioTimer = 0;
function pushAudio(force) {
  const now = performance.now();
  clearTimeout(audioTimer);
  if (force || now - lastAudio > 110) { lastAudio = now; player.setSpec(state.spec); }
  else audioTimer = setTimeout(() => pushAudio(true), 110 - (now - lastAudio));
}

// ---------- the curve editor ----------
const editor = new CurveEditor({
  canvas: $("curve"), wrap: $("canvas-wrap"), nodesEl: $("nodes"), reducedMotion,
  onChange: patch => set(patch),
  onCommit: () => { pushAudio(true); save(); },
  // A tap on the curve selects its stage; an open sheet follows it. On a phone, a tap on a point
  // or on a time under the curve opens that stage's settings.
  onSelect: (stage, o = {}) => { selectStage(stage); if (o.open && phone.matches && canShow(stage)) openSheet(btnEdit); },
  onScrub: ms => { player.unlock(); intentStop = true; player.scrub(ms); state.cursor = ms; },
  onScrubEnd: ms => { player.scrubEnd(); state.cursor = ms; },
});

// ---------- updates ----------
let updaters = [];
function set(patch, { commit = false } = {}) {
  state.spec = normalize({ ...state.spec, ...patch });
  refresh();
  pushAudio(commit);
  save();
}

let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(STORE, JSON.stringify({ spec: state.spec, stage: state.stage, loop: state.loop, volume: state.volume, dl: state.dl })); } catch { /* private mode */ }
  }, 250);
}

function refresh() {
  editor.setSpec(state.spec);
  document.body.classList.toggle("metro-mode", metro());
  syncPreset();
  syncChips();
  syncMetro();
  for (const u of updaters) u();
}

// ---------- mode ----------
const modeTabs = [...document.querySelectorAll(".tabs-mode .tab")];
const syncModeTabs = () => { for (const b of modeTabs) { const on = b.dataset.mode === state.spec.sound; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; } };
for (const b of modeTabs) {
  b.addEventListener("click", () => setMode(b.dataset.mode));
  // Tabs: the arrow keys move between them and switch at once.
  b.addEventListener("keydown", e => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const to = modeTabs[(modeTabs.indexOf(b) + (e.key === "ArrowRight" ? 1 : modeTabs.length - 1)) % modeTabs.length];
    setMode(to.dataset.mode); to.focus();
  });
}
function setMode(mode) {
  if (state.spec.sound === mode) return;
  const stage = MODE_MAP[mode][state.stage] ?? (mode === "sweep" ? "backswing" : "sound");
  state.spec = normalize({ ...state.spec, sound: mode });
  syncModeTabs();
  buildRail();
  state.stage = stage;
  buildPanel();
  refresh();
  pushAudio(true);
  save();
}

// ---------- golfer: club and preset ----------
const clubSeg = $("clubs");
for (const c of CLUBS) clubSeg.append(h("button", { type: "button", role: "radio", "data-club": c, "aria-label": CLUB_LABEL[c], onclick: () => setClub(c) },
  h("span", { class: "short", "aria-hidden": "true" }, CLUB_SHORT[c]), h("span", { class: "full", "aria-hidden": "true" }, CLUB_LABEL[c])));
function setClub(club) {
  if (state.spec.club === club) return;
  const centre = presetById(TOUR_BANDS[club].centre);
  // The metronome moves to that club's tour average; the swing sound to its typical tempo.
  const patch = { club, bpm: TOUR_BPM[club].average };
  if (centre) Object.assign(patch, { backMs: centre.back, downMs: centre.down, pauseMs: centre.pause ?? 0 });
  set(patch, { commit: true });
  buildPresetOptions();
  refresh();
  if (!metro()) editor.flash();
  if (metro()) toast(`${CLUB_LABEL[club]}: tour average ${TOUR_BPM[club].average} bpm`);
  else if (centre) toast(`${CLUB_LABEL[club]}: starting from ${centre.label}`);
}

const presetSel = $("preset");
function presetsForClub(club) { return PRESETS.filter(g => (g.club ?? "full") === club); }
function matchInClub(s) {
  for (const g of presetsForClub(s.club)) for (const e of g.entries) if (e.back === s.backMs && e.down === s.downMs && (e.pause ?? 0) === s.pauseMs) return { ...e, group: g };
  return null;
}
const mineMatches = s => mine && mine.back === s.backMs && mine.down === s.downMs && (mine.pause ?? 0) === s.pauseMs;

function buildPresetOptions() {
  presetSel.innerHTML = "";
  const yours = h("optgroup", { label: "Yours" });
  yours.append(mine ? h("option", { value: "mine" }, golferLabel({ label: "My tempo", ...mine })) : h("option", { value: "mine", disabled: true }, "My tempo (not saved yet)"));
  yours.append(h("option", { value: "custom" }, "Custom"));
  presetSel.append(yours);
  for (const g of presetsForClub(state.spec.club)) {
    const og = h("optgroup", { label: g.label });
    for (const e of g.entries) og.append(h("option", { value: e.id }, golferLabel(e)));
    presetSel.append(og);
  }
}
presetSel.addEventListener("change", () => {
  const v = presetSel.value;
  if (v === "mine" && mine) set({ backMs: mine.back, downMs: mine.down, pauseMs: mine.pause ?? 0, club: mine.club ?? state.spec.club }, { commit: true });
  else if (v !== "custom") { const e = presetById(v); if (e) set({ backMs: e.back, downMs: e.down, pauseMs: e.pause ?? 0 }, { commit: true }); }
  if (v !== "custom") buildPresetOptions();
  refresh();
  editor.flash();
});
/** The times as the card and the picker show them: "1015 / 240 ms +200". */
const timesText = s => `${s.backMs} / ${s.downMs} ms${s.pauseMs ? ` +${s.pauseMs}` : ""}`;
/**
 * The card's name and the line under it, which leads with the times in ms so they follow the curve
 * as it is dragged. A frame count moves to that line: "24/8 · Pro golfers TW, EE, FC" reads as
 * "Pro golfers TW, EE, FC" over "800 / 267 ms · 24/8".
 */
function golferText(s, m) {
  const times = timesText(s);
  if (mineMatches(s)) return { times, eye: "saved here", name: "My Tempo" };
  if (!m) return { times, eye: "your own", name: "Custom" };
  const [first, ...rest] = m.label.split(" · ");
  if (/^\d+\/\d+$/.test(first) && rest.length) return { times, eye: first, name: cap(rest.join(" · ")) };
  return { times, eye: m.group.label.split(" · ").slice(1).join(" · "), name: m.label };
}
function syncPreset() {
  const s = state.spec, m = matchInClub(s);
  const val = mineMatches(s) ? "mine" : m ? m.id : "custom";
  if (presetSel.value !== val) presetSel.value = val;
  const g = golferText(s, m);
  $("g-eyebrow").replaceChildren(h("b", { class: "g-ms" }, g.times), ` · ${g.eye}`);
  $("g-name").textContent = g.name;
  $("golfer").title = `${g.name}, ${g.times}, ${g.eye}`;
  $("g-back").textContent = s.backMs;
  $("g-pause").textContent = s.pauseMs ? `, pause ${s.pauseMs} ms` : "";
  $("g-down").textContent = s.downMs;
  $("g-ratio").textContent = ratioText(s);
  $("preset-source").textContent = val === "mine" ? "Your own times, saved on this device."
    : m ? m.group.source : "Your own times. Save them as My Tempo to keep them on this device.";
  for (const b of clubSeg.children) b.setAttribute("aria-checked", String(b.dataset.club === s.club));
}
$("save-mine").addEventListener("click", () => {
  const s = state.spec;
  mine = { back: s.backMs, down: s.downMs, pause: s.pauseMs, club: s.club };
  try { localStorage.setItem(MINE, JSON.stringify(mine)); } catch { /* private mode */ }
  buildPresetOptions(); refresh();
  toast(`Saved My Tempo: ${s.backMs}/${s.downMs} ms`);
});

// ---------- sounds ----------
const toneName = s => (TONE_INFO[s.toneVoice] ?? [cap(s.toneVoice)])[0];
const voiceName = s => s.sound === "click" ? toneName(s) : (VOICE_INFO[s.voice] ?? [cap(s.voice)])[0];
const impactName = s => (IMPACT_INFO[s.impact] ?? [cap(s.impact)])[0];

/** Play the sound you just picked on its own, at once, over anything playing. */
function hear(key, value) {
  if (key === "impact" && value === "none") player.audition({ voice: state.spec.voice });
  else player.audition({ [key]: value });
}
let flashTimer = 0;
function flashTile(el) {
  document.querySelectorAll(".tile.playing").forEach(t => t.classList.remove("playing"));
  el.classList.add("playing"); clearTimeout(flashTimer); flashTimer = setTimeout(() => el.classList.remove("playing"), 900);
}

// ---------- stage tiles (desktop; a phone reaches the stages from the curve, Edit and Sound) ----------
const btnPlay = $("btn-play"), btnRev = $("btn-rev"), btnStop = $("btn-stop"), btnLoop = $("btn-loop"), btnDl = $("btn-dl"), btnEdit = $("btn-edit"), btnSound = $("btn-sound");
const rail = $("rail");
function buildRail() {
  rail.innerHTML = "";
  const list = STAGES[state.spec.sound];
  rail.style.setProperty("--n", list.length);
  list.forEach((st, i) => {
    const name = nameOf(st);
    const chip = h("button", {
      type: "button", role: "tab", id: `chip-${st}`, class: `chip${st === "impact" ? " impact-chip" : ""}`,
      "data-stage": st, "aria-controls": "panel",
      onclick: () => openStage(st, chip),
      onkeydown: e => {
        const k = e.key, idx = list.indexOf(st);
        const to = k === "ArrowRight" ? list[idx + 1] : k === "ArrowLeft" ? list[idx - 1] : k === "Home" ? list[0] : k === "End" ? list[list.length - 1] : null;
        if (to) { e.preventDefault(); selectStage(to); $(`chip-${to}`).focus(); }
      },
    },
      h("span", { class: "chip-top" }, h("span", { class: "chip-num" }, st === "sound" ? "♪" : String(i + 1).padStart(2, "0")),
        h("span", { class: "chip-name" }, h("span", { class: "short" }, SHORT[st] ?? name), h("span", { class: "full" }, name))),
      h("span", { class: "chip-val" }, ""));
    rail.append(chip);
  });
}
function chipValue(st) {
  const s = state.spec;
  switch (st) {
    case "count": return s.countIn ? `${s.countIn} beeps` : "Off";
    case "backswing": return `${s.backMs} ms`;
    case "top": return s.pauseMs ? `+${s.pauseMs} ms` : "No pause";
    case "downswing": return `${s.downMs} ms`;
    case "impact": return impactName(s);
    case "follow": return s.followMs ? `${s.followMs} ms` : "Off";
    case "rest": return fmtS(s.restMs);
    case "sound": return voiceName(s);
  }
  return "";
}
function syncChips() {
  for (const chip of rail.children) {
    const st = chip.dataset.stage;
    const val = chipValue(st);
    chip.querySelector(".chip-val").textContent = val;
    chip.setAttribute("aria-label", `${nameOf(st)}: ${val}`);
    const on = st === state.stage;
    chip.setAttribute("aria-selected", String(on));
    chip.tabIndex = on || (EXTRA.includes(state.stage) && st === list0()) ? 0 : -1;
  }
  btnDl.setAttribute("aria-pressed", String(state.stage === "download"));
  $("sound-name").textContent = voiceName(state.spec);
  btnSound.setAttribute("aria-label", `Sound: ${voiceName(state.spec)}. Change the sound`);
  btnEdit.setAttribute("aria-label", `Edit ${EXTRA.includes(state.stage) ? nameOf(list0()) : nameOf(state.stage)}`);
}
const list0 = () => STAGES[state.spec.sound][0];
function selectStage(st, { scroll = false } = {}) {
  if (!canShow(st)) return;
  const changed = st !== state.stage;
  state.stage = st;
  if (changed) buildPanel();
  editor.setStage(st);
  syncChips();
  if (scroll && !phone.matches) revealPanel();
  save();
}

/** A tile or the download button: on a phone it opens the sheet (or closes it, tapped again). */
function openStage(st, from) {
  if (phone.matches) {
    if (sheetOpen && st === state.stage) { closeSheet(); return; }
    selectStage(st);
    openSheet(from);
  } else selectStage(st, { scroll: true });
}

// ---------- the phone's sheet ----------
const panel = $("panel");
let sheetOpen = false, sheetReturn = null;
function openSheet(from) {
  sheetReturn = from ?? sheetReturn;
  if (sheetOpen) return;
  sheetOpen = true;
  if (scrollY) scrollTo(0, 0);
  document.documentElement.classList.add("sheet-open");
  panel.style.setProperty("--drag", "0px");
  panel.classList.add("open");
  panel.querySelector(".sheet-title h2")?.focus({ preventScroll: true });
}
function closeSheet({ restoreFocus = true } = {}) {
  if (!sheetOpen) return;
  sheetOpen = false;
  panel.classList.remove("open", "dragging");
  panel.style.setProperty("--drag", "0px");
  document.documentElement.classList.remove("sheet-open");
  const back = sheetReturn?.isConnected ? sheetReturn : btnEdit;
  if (restoreFocus) back?.focus({ preventScroll: true });
}
document.addEventListener("keydown", e => { if (e.key === "Escape" && sheetOpen) { e.preventDefault(); closeSheet(); } });
phone.addEventListener("change", () => { if (!phone.matches) closeSheet({ restoreFocus: false }); });

/** Swipe the sheet's header down to close it. */
function sheetSwipe(head) {
  let y0 = null, dy = 0, t0 = 0;
  head.addEventListener("pointerdown", e => {
    if (e.target.closest("button")) return;
    y0 = e.clientY; dy = 0; t0 = performance.now();
    try { head.setPointerCapture(e.pointerId); } catch { /* not tracked */ }
    panel.classList.add("dragging");
  });
  head.addEventListener("pointermove", e => {
    if (y0 == null) return;
    dy = Math.max(0, e.clientY - y0);
    panel.style.setProperty("--drag", `${Math.round(dy)}px`);
  });
  const end = () => {
    if (y0 == null) return;
    y0 = null; panel.classList.remove("dragging");
    const fast = dy / Math.max(1, performance.now() - t0) > 0.5;
    if (dy > 72 || (dy > 24 && fast)) closeSheet(); else panel.style.setProperty("--drag", "0px");
  };
  head.addEventListener("pointerup", end);
  head.addEventListener("pointercancel", end);
}

/** Desktop: the panel sits below the fold, so bring its top up under the dock, which sticks there. */
function revealPanel() {
  const dock = $("dock"), gap = parseFloat(getComputedStyle(document.querySelector(".below")).paddingTop) || 0;
  const off = $("panel").getBoundingClientRect().top - dock.offsetHeight - gap;
  if (Math.abs(off) < 2) return;
  scrollTo({ top: Math.max(0, scrollY + off), behavior: reducedMotion ? "auto" : "smooth" });
}

// ---------- field builders ----------
function rangePct(input) { const p = (input.value - input.min) / (input.max - input.min) * 100; input.style.setProperty("--p", `${p}%`); }

/** A number field: label, typed value, minus and plus, and a slider. */
function msField({ key, label, hint, min, max, step = 10, slideStep = 5, unit = "ms", fmt }) {
  const input = h("input", { class: "num", type: "text", inputmode: "numeric", "aria-label": `${label} in ${unit}`, enterkeyhint: "done" });
  const range = h("input", { type: "range", min, max, step: slideStep, "aria-label": label });
  const minus = h("button", { type: "button", class: "step", "aria-label": `${label}: ${step} ${unit} less`, onclick: () => set({ [key]: state.spec[key] - step }, { commit: true }) }, "−");
  const plus = h("button", { type: "button", class: "step plus", "aria-label": `${label}: ${step} ${unit} more`, onclick: () => set({ [key]: state.spec[key] + step }, { commit: true }) }, "+");
  const wrapR = h("div", { class: "range-wrap" }, range);
  const el = h("div", { class: "field" },
    h("div", { class: "field-row" },
      h("div", { class: "field-label" }, label, hint ? h("small", {}, hint) : null),
      minus, h("div", { class: "field-value" }, input, h("span", { class: "unit" }, unit)), plus),
    wrapR);
  input.addEventListener("change", () => { const v = parseFloat(input.value); if (Number.isFinite(v)) set({ [key]: fmt?.parse ? fmt.parse(v) : v }, { commit: true }); else update(); });
  input.addEventListener("focus", () => input.select());
  range.addEventListener("input", () => { set({ [key]: Number(range.value) }); });
  range.addEventListener("change", () => pushAudio(true));
  function update() {
    const v = state.spec[key];
    if (document.activeElement !== input) input.value = fmt ? fmt.show(v) : v;
    if (document.activeElement !== range || Math.abs(range.value - v) > slideStep) range.value = v;
    rangePct(range);
    minus.disabled = v <= min; plus.disabled = v >= max;
  }
  return { el, update };
}

const HZ_MIN = 80, HZ_MAX = 2400;
function hzField({ key, label, hint }) {
  const toPos = hz => Math.round(Math.log(hz / HZ_MIN) / Math.log(HZ_MAX / HZ_MIN) * 1000);
  const fromPos = p => Math.round(HZ_MIN * Math.pow(HZ_MAX / HZ_MIN, p / 1000));
  const semis = n => Math.round(clamp(state.spec[key] * Math.pow(2, n / 12), HZ_MIN, HZ_MAX));
  const input = h("input", { class: "num", type: "text", inputmode: "numeric", "aria-label": `${label} in hertz`, enterkeyhint: "done" });
  const note = h("span", { class: "note-name" });
  const range = h("input", { type: "range", min: 0, max: 1000, step: 1, "aria-label": label });
  const minus = h("button", { type: "button", class: "step", "aria-label": `${label}: one semitone lower`, onclick: () => set({ [key]: semis(-1) }, { commit: true }) }, "−");
  const plus = h("button", { type: "button", class: "step plus", "aria-label": `${label}: one semitone higher`, onclick: () => set({ [key]: semis(1) }, { commit: true }) }, "+");
  const el = h("div", { class: "field" },
    h("div", { class: "field-row" },
      h("div", { class: "field-label" }, label, hint ? h("small", {}, hint) : null),
      minus, h("div", { class: "field-value" }, input, h("span", { class: "unit" }, "Hz"), note), plus),
    h("div", { class: "range-wrap" }, range));
  input.addEventListener("change", () => { const v = parseFloat(input.value); if (Number.isFinite(v)) set({ [key]: v }, { commit: true }); else update(); });
  input.addEventListener("focus", () => input.select());
  range.addEventListener("input", () => set({ [key]: fromPos(Number(range.value)) }));
  range.addEventListener("change", () => pushAudio(true));
  function update() {
    const v = state.spec[key];
    if (document.activeElement !== input) input.value = v;
    note.textContent = noteName(v);
    if (document.activeElement !== range) range.value = toPos(v);
    rangePct(range);
    minus.disabled = v <= HZ_MIN; plus.disabled = v >= HZ_MAX;
  }
  return { el, update };
}

const ICONS = {
  linear: '<path d="M2 14 18 2"/>',
  exponential: '<path d="M2 14C11 14 15 10 18 2"/>',
  logarithmic: '<path d="M2 14C5 6 9 2 18 2"/>',
};
function shapeField({ key, label, falling }) {
  const seg = h("div", { class: "seg seg-full shape-seg", role: "radiogroup", "aria-label": `${label} shape` });
  for (const [name, bend] of Object.entries(SHAPES)) {
    const b = h("button", { type: "button", role: "radio", "data-shape": name, onclick: () => set({ [key]: bend }, { commit: true }) },
      svg(ICONS[name], "shape-ico"), h("span", {}, name === "logarithmic" ? "Log" : cap(name)));
    b.setAttribute("aria-label", cap(name));
    seg.append(b);
  }
  const range = h("input", { type: "range", min: -100, max: 100, step: 1, "aria-label": `${label} bend` });
  const out = h("output", {});
  range.addEventListener("input", () => set({ [key]: Number(range.value) / 100 }));
  range.addEventListener("change", () => pushAudio(true));
  const el = h("div", { class: "field" },
    h("div", { class: "field-row" }, h("div", { class: "field-label" }, "Shape", h("small", {}, "Or drag the diamond on the curve."))),
    h("div", { style: "margin-top:8px" }, seg),
    h("div", { class: "sub-row" }, h("span", { class: "mini" }, "Fine bend"), range, out));
  function update() {
    const v = state.spec[key], nm = shapeName(v).toLowerCase();
    for (const b of seg.children) b.setAttribute("aria-checked", String(b.dataset.shape === nm));
    seg.classList.toggle("flip", falling());
    if (document.activeElement !== range) range.value = Math.round(v * 100);
    rangePct(range);
    out.textContent = (v > 0 ? "+" : "") + v.toFixed(2);
  }
  return { el, update };
}

function directionField() {
  const seg = h("div", { class: "seg seg-full", role: "radiogroup", "aria-label": "Downswing direction" });
  const mk = (dir, text) => h("button", { type: "button", role: "radio", "data-dir": dir, onclick: () => {
    const s = state.spec, up = s.impactHz >= s.topHz;
    if ((dir === "up") === up) return;
    const mirrored = clamp(Math.round(s.topHz * s.topHz / s.impactHz), HZ_MIN, HZ_MAX);
    set({ impactHz: mirrored === s.topHz ? (dir === "up" ? s.topHz * 2 : s.topHz / 2) : mirrored }, { commit: true });
  } }, text);
  seg.append(mk("up", "Ramp up higher"), mk("down", "Ramp down"));
  const el = h("div", { class: "field" }, h("div", { class: "field-row" }, h("div", { class: "field-label" }, "Direction", h("small", {}, "From the top pitch to impact."))), h("div", { style: "margin-top:8px" }, seg));
  return { el, update() { const up = state.spec.impactHz >= state.spec.topHz; for (const b of seg.children) b.setAttribute("aria-checked", String((b.dataset.dir === "up") === up)); } };
}

function countField() {
  const count = h("span", { class: "count", "aria-live": "polite" });
  const minus = h("button", { type: "button", class: "step", "aria-label": "One beep fewer", onclick: () => set({ countIn: state.spec.countIn - 1 }, { commit: true }) }, "−");
  const plus = h("button", { type: "button", class: "step plus", "aria-label": "One beep more", onclick: () => set({ countIn: state.spec.countIn + 1 }, { commit: true }) }, "+");
  const dots = h("div", { class: "dots", "aria-hidden": "true" });
  const el = h("div", { class: "field" },
    h("div", { class: "field-row" }, h("div", { class: "field-label" }, "Beeps before each swing", h("small", {}, "You start the takeaway on the next beat.")), minus, count, plus),
    dots);
  return { el, update() {
    const n = state.spec.countIn;
    count.textContent = n; minus.disabled = n <= 0; plus.disabled = n >= 8;
    dots.innerHTML = ""; for (let i = 0; i < n; i++) dots.append(h("i", { class: "on" })); dots.append(h("i", { class: "go" }));
  } };
}

/** A grid of sound tiles. A tap picks the sound and plays it on its own. */
function tilesField({ key, items, info, label, wide = true }) {
  const grid = h("div", { class: `tiles${key === "impact" ? "" : " tone-tiles"}${wide ? " wide" : ""}`, role: "radiogroup", "aria-label": label });
  grid.style.setProperty("--n", items.length);
  for (const it of items) {
    const [name, desc] = info(it);
    const tile = h("button", { type: "button", role: "radio", class: "tile", "data-v": it, onclick: () => { set({ [key]: it }, { commit: true }); hear(key, it); flashTile(tile); } },
      h("b", {}, name), h("span", {}, desc));
    grid.append(tile);
  }
  return { el: grid, update() { for (const b of grid.children) b.setAttribute("aria-checked", String(b.dataset.v === state.spec[key])); } };
}

function roomField() {
  const range = h("input", { type: "range", min: 0, max: 100, step: 1, "aria-label": "Room" });
  const out = h("span", { class: "num-s" });
  range.addEventListener("input", () => set({ room: Number(range.value) / 100 }));
  range.addEventListener("change", () => pushAudio(true));
  const el = h("div", { class: "field" },
    h("div", { class: "field-row" }, h("div", { class: "field-label" }, "Room", h("small", {}, "How much the sound rings around you.")), out),
    h("div", { class: "range-wrap" }, range),
    h("div", { class: "range-scale" }, h("span", {}, "Dry"), h("span", {}, "Big room")));
  return { el, update() { const v = state.spec.room; if (document.activeElement !== range) range.value = Math.round(v * 100); rangePct(range); out.textContent = `${Math.round(v * 100)}%`; } };
}

function stereoField() {
  const seg = h("div", { class: "seg seg-full", role: "radiogroup", "aria-label": "Stereo" });
  for (const [v, t] of PANS) seg.append(h("button", { type: "button", role: "radio", "data-v": v, onclick: () => {
    set({ pan: v }, { commit: true });
    if (!player.playing) player.audition({ voice: state.spec.voice });
  } }, t));
  const el = h("div", { class: "field" },
    h("div", { class: "field-row" }, h("div", { class: "field-label" }, "Stereo", h("small", {}, "The sweep moves right on the way back and left after impact. Best on headphones."))),
    h("div", { style: "margin-top:8px" }, seg));
  return { el, update() {
    const p = state.spec.pan, near = PANS.reduce((a, b) => Math.abs(b[0] - p) < Math.abs(a[0] - p) ? b : a)[0];
    for (const b of seg.children) b.setAttribute("aria-checked", String(Number(b.dataset.v) === near));
  } };
}

/** A row that shows a sound picked in another panel, with a button that opens that panel. */
function linkField({ label, hint, value, to }) {
  const val = h("span", {});
  const btn = h("button", { type: "button", class: "link-btn", onclick: () => { selectStage(to, { scroll: true }); panel.querySelector(".sheet-title h2")?.focus({ preventScroll: true }); } }, val, svg(CHEV_R));
  btn.querySelector("svg").setAttribute("viewBox", "0 0 8 12");
  const el = h("div", { class: "link-row" }, h("div", { class: "field-label" }, label, hint ? h("small", {}, hint) : null), btn);
  return { el, update() { val.textContent = value(); btn.setAttribute("aria-label", `${label}: ${value()}. Change it under ${nameOf(to)}.`); } };
}

function callout(fn) { const el = h("p", { class: "callout wide" }); return { el, update() { el.innerHTML = fn(); } }; }


// ---------- download ----------
function downloadPanel() {
  const d = state.dl;
  const bySeg = h("div", { class: "seg seg-full", role: "radiogroup", "aria-label": "Track length by" });
  for (const [v, t] of [["reps", "By count"], ["minutes", "By minutes"]]) bySeg.append(h("button", { type: "button", role: "radio", "data-v": v, onclick: () => { d.by = v; save(); upd(); } }, t));
  const chSeg = h("div", { class: "seg seg-full", role: "radiogroup", "aria-label": "Channels" });
  for (const [v, t] of [[1, "Mono"], [2, "Stereo"]]) chSeg.append(h("button", { type: "button", role: "radio", "data-v": v, onclick: () => { d.channels = v; save(); upd(); } }, t));
  const count = h("input", { class: "num", type: "text", inputmode: "numeric", "aria-label": "Length" });
  const unit = h("span", { class: "unit" });
  const howLabel = h("div", { class: "field-label" });
  const lim = () => d.by === "reps" ? [1, 1000, 10] : [1, 60, 1];
  const bump = k => { const [lo, hi, st] = lim(); d[d.by] = clamp((d[d.by] ?? 0) + k * st, lo, hi); save(); upd(); };
  const minus = h("button", { type: "button", class: "step", "aria-label": "Shorter", onclick: () => bump(-1) }, "−");
  const plus = h("button", { type: "button", class: "step plus", "aria-label": "Longer", onclick: () => bump(1) }, "+");
  count.addEventListener("change", () => { const v = parseInt(count.value, 10); const [lo, hi] = lim(); if (Number.isFinite(v)) d[d.by] = clamp(v, lo, hi); save(); upd(); });
  count.addEventListener("focus", () => count.select());
  const summary = h("div", { class: "dl-summary", "aria-live": "polite" });
  const btnLabel = h("span", {}, isTouch && navigator.canShare ? "Save WAV" : "Download WAV");
  const btn = h("button", { type: "button", class: "primary", onclick: go },
    svg('<path d="M9 1h2v8.2l3-3 1.4 1.4L10 13 4.6 7.6 6 6.2l3 3z"/><path d="M2 13h2v1h12v-1h2v3H2z"/>'), btnLabel);
  btn.querySelector("svg").setAttribute("viewBox", "0 0 20 16");

  const unitName = () => metro() ? "beats" : "reps";
  function plan() {
    const sp = state.spec, cyc = timeline(sp).lengthMs;
    const reps = d.by === "reps" ? d.reps : Math.max(1, Math.round(d.minutes * 60000 / cyc));
    const sec = reps * cyc / 1000 + 1.5;
    return { sp, reps, sec, mb: sec * 44100 * 2 * d.channels / 1e6 };
  }
  function upd() {
    for (const b of bySeg.children) b.setAttribute("aria-checked", String(b.dataset.v === d.by));
    for (const b of chSeg.children) b.setAttribute("aria-checked", String(Number(b.dataset.v) === d.channels));
    if (document.activeElement !== count) count.value = d[d.by];
    unit.textContent = d.by === "reps" ? unitName() : "min";
    howLabel.textContent = d.by === "reps" ? "How many" : "How long";
    const [lo, hi] = lim(); minus.disabled = d[d.by] <= lo; plus.disabled = d[d.by] >= hi;
    const p = plan();
    summary.innerHTML = `<span><b>${p.reps}</b> ${unitName()}</span><span><b>${fmtDur(p.sec)}</b></span><span>about <b>${p.mb < 10 ? p.mb.toFixed(1) : Math.round(p.mb)} MB</b></span><span>44.1 kHz WAV</span>`;
  }
  function go() {
    player.unlock();
    const p = plan(), s = state.spec;
    btn.disabled = true;
    try {
      const { blob, reps } = practiceTrack(p.sp, d.by === "reps" ? { reps: d.reps, sampleRate: 44100, channels: d.channels } : { minutes: d.minutes, sampleRate: 44100, channels: d.channels });
      const name = metro() ? `ossgolf-metronome-${s.bpm}bpm-${s.toneVoice}-${reps}beats.wav`
        : `ossgolf-tempo-${s.backMs}-${s.downMs}${s.pauseMs ? `-pause${s.pauseMs}` : ""}-${s.voice}-${s.impact}-${reps}reps.wav`;
      const file = new File([blob], name, { type: "audio/wav" });
      if (isTouch && navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: "Tempo practice track" })
          .catch(err => { if (err.name !== "AbortError") saveBlob(blob, name); });
      } else { saveBlob(blob, name); toast(`Saved ${name}`); }
    } catch (err) {
      console.warn(err); toast("Could not make the file on this device.");
    } finally { btn.disabled = false; }
  }
  const el = h("div", { class: "dl-grid wide" },
    h("div", { class: "panel-body" },
      h("div", { class: "field inline" }, h("div", { class: "field-label" }, "Length"), bySeg),
      h("div", { class: "field" }, h("div", { class: "field-row" }, howLabel, minus, h("div", { class: "field-value" }, count, unit), plus)),
      h("div", { class: "field inline" }, h("div", { class: "field-label" }, "Channels"), chSeg)),
    summary, btn,
    h("p", { class: "fine" }, metro() ? "The track is made on this device. It is a steady click at your tempo, so you can put it on loop in any music app."
      : "The track is made on this device from the sound you built. Each rep starts with your count-in, so you can put it on loop in any music app."));
  upd();
  return { el, update: upd };
}
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob), a = h("a", { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------- panels ----------
const DESC = {
  count: "Beeps before each swing, one beat apart. You start the takeaway on the beat after the last one.",
  backswing: "From takeaway to the top. The pitch rises from the start note to the top note.",
  top: "The top of the backswing: the pitch you reach, and how long you hold it before you start down.",
  downswing: "From the top to impact. Ramp up higher to feel the speed build, or ramp down to land on a low note.",
  impact: "The strike at impact, when it lands and the note it lands on.",
  sound: "The voice of the sweep, its stereo path, the room and the count-in beep.",
  "sound-click": "The sound of the click, and the room around it.",
  follow: "A tail that fades after impact so the sound finishes like a swing.",
  rest: "Silence between reps, so you can reset before the next one.",
  download: "A practice track of the sound you built, as a WAV file.",
};
const TITLES = {
  count: "Count-in", backswing: "Backswing", top: "Top of the Backswing", downswing: "Downswing", impact: "Impact",
  follow: "Follow-through", rest: "Rest Between Swings", download: "Download a Practice Track",
  sound: "Sound", "sound-click": "Click Sound",
};

function stageFields(st) {
  const toneTiles = () => tilesField({ key: "toneVoice", items: TONE_VOICES, info: v => TONE_INFO[v] ?? [cap(v), ""], label: "Tone sound" });
  const impactTiles = () => tilesField({ key: "impact", items: IMPACTS, info: v => IMPACT_INFO[v] ?? [cap(v), ""], label: "Impact sound" });
  const voiceTiles = () => tilesField({ key: "voice", items: VOICES, info: v => VOICE_INFO[v] ?? [cap(v), ""], label: "Voice" });
  const gap = () => msField({ key: "countGapMs", label: "Time between beeps", min: 250, max: 1500, step: 10 });
  const pause = () => msField({ key: "pauseMs", label: "Pause at the top", hint: "The ratio leaves the pause out.", min: 0, max: 1000, step: 10 });
  const back = () => msField({ key: "backMs", label: "Time", hint: "Takeaway to top.", min: 200, max: 3000, step: 10 });
  const down = () => msField({ key: "downMs", label: "Time", hint: "Top to impact.", min: 80, max: 1500, step: 10 });
  const toneLink = label => linkField({ label, hint: "The beeps before each swing.", value: () => toneName(state.spec), to: "sound" });
  const bpm = () => callout(() => state.spec.countIn ? `Beeps at <b>${Math.round(60000 / state.spec.countGapMs)} per minute</b>. The count-in adds <b>${fmtS(state.spec.countIn * state.spec.countGapMs)}</b> to each rep.` : "No count-in: the swing starts straight away on every rep.");
  switch (st) {
    case "count": return [countField(), gap(), toneLink("Beep sound"), bpm()];
    case "backswing": return [back(), hzField({ key: "startHz", label: "Start pitch", hint: "Where the sweep begins." }), shapeField({ key: "backBend", label: "Backswing", falling: () => state.spec.topHz < state.spec.startHz })];
    case "top": return [hzField({ key: "topHz", label: "Top pitch", hint: "The note at the top." }), pause(), callout(() => state.spec.pauseMs ? `With the pause, the top lasts <b>${state.spec.pauseMs} ms</b>. The ratio counts the backswing and downswing only.` : "No pause: the downswing starts the moment you reach the top. Drag the small square on the curve to add one.")];
    case "downswing": return [down(), directionField(), shapeField({ key: "downBend", label: "Downswing", falling: () => state.spec.impactHz < state.spec.topHz })];
    case "impact": return [toneHead("Impact sound", "Tap one to hear it."), impactTiles(),
        msField({ key: "downMs", label: "When it lands", hint: "Time from the top.", min: 80, max: 1500, step: 10 }),
        hzField({ key: "impactHz", label: "Impact pitch", hint: "The note you land on." })];
    case "sound": return metro()
      ? [toneHead("Click", "Tap one to hear it."), toneTiles(), roomField()]
      : [toneHead("Voice", "The sweep from takeaway to the finish. Tap one to hear it."), voiceTiles(), stereoField(), roomField(),
        toneHead("Count-in beep", "The beeps before each swing."), toneTiles()];
    case "follow": return [msField({ key: "followMs", label: "Follow-through", hint: "Set it to 0 to stop at impact.", min: 0, max: 2000, step: 10 })];
    case "rest": return [msField({ key: "restMs", label: "Rest between swings", min: 0, max: 10000, step: 100, slideStep: 50 }),
      callout(() => { const L = timeline(state.spec).lengthMs; return `One rep every <b>${(L / 1000).toFixed(1)} s</b>, about <b>${Math.floor(60000 / L)} reps a minute</b>.`; })];
    case "download": return [downloadPanel()];
  }
  return [];
}
function toneHead(text, hint) {
  const el = h("div", { class: "field-row tiles-head wide" }, h("div", { class: "field-label" }, text, h("small", {}, hint)));
  return { el, update() {} };
}

const ICON = {
  prev: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>',
  next: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>',
  close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 3 10 10M13 3 3 13"/></svg>',
  play: '<svg class="i-play" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11L13.5 8z"/></svg><svg class="i-pause" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3h3v10h-3zM9.5 3h3v10h-3z"/></svg>',
};

/**
 * The panel for the selected stage. One element serves both layouts: on a phone it is the bottom
 * sheet (the sheet header has its own title, previous and next, play and close); on desktop it sits
 * inline with its own heading and previous and next links.
 */
function buildPanel() {
  const st = state.stage, s = state.spec, list = STAGES[s.sound], i = list.indexOf(st);
  const key = metro() && st === "sound" ? "sound-click" : st;
  const fields = stageFields(st);
  updaters = fields.map(f => f.update);
  const extra = i < 0, prev = extra ? null : list[i - 1], next = extra ? null : list[i + 1];
  const role = panel.contains(document.activeElement) ? document.activeElement.dataset.role : null;
  const go = to => () => { selectStage(to, { scroll: true }); };
  const sbtn = (r, label, html, onclick, disabled) => h("button", { type: "button", class: `sbtn sbtn-${r}`, "data-role": r, "aria-label": label, html, onclick, disabled });
  const head = h("div", { class: "sheet-head" },
    sbtn("prev", prev ? `Previous: ${nameOf(prev)}` : "Previous", ICON.prev, prev ? go(prev) : null, !prev),
    h("div", { class: "sheet-title" }, h("h2", { tabindex: "-1", "data-role": "title" }, TITLES[key]), h("span", { class: "sheet-step" }, extra ? "WAV" : `${i + 1} of ${list.length}`)),
    sbtn("next", next ? `Next: ${nameOf(next)}` : "Next", ICON.next, next ? go(next) : null, !next),
    sbtn("play", "Play", ICON.play, () => playDir("forward")),
    sbtn("close", "Close", ICON.close, () => closeSheet()));
  sheetSwipe(head);
  panel.innerHTML = "";
  panel.setAttribute("aria-labelledby", extra ? "btn-dl" : `chip-${st}`);
  panel.classList.toggle("is-download", st === "download");
  panel.append(head, h("div", { class: "sheet-body" },
    h("div", { class: "panel-head" }, h("h2", {}, TITLES[key]), h("span", { class: "panel-step" }, extra ? "Practice track" : `Step ${i + 1} of ${list.length}`), h("p", { class: "panel-desc" }, DESC[key])),
    h("div", { class: "panel-body" }, ...fields.map(f => f.el)),
    h("div", { class: "panel-foot" },
      prev ? h("button", { type: "button", class: "nav-btn prev", onclick: go(prev) }, svg(CHEV_L), nameOf(prev)) : null,
      next ? h("button", { type: "button", class: "nav-btn next", onclick: go(next) }, `Next: ${nameOf(next)}`, svg(CHEV_R)) : null)));
  for (const u of updaters) u();
  syncTransport();
  // Keep focus on the same control when previous or next rebuilds the sheet.
  if (role) { const b = panel.querySelector(`[data-role="${role}"]`); (b && !b.disabled ? b : panel.querySelector('[data-role="title"]'))?.focus({ preventScroll: true }); }
}

// ---------- transport ----------
btnDl.addEventListener("click", () => openStage("download", btnDl));
btnSound.addEventListener("click", () => openStage("sound", btnSound));
// Edit opens the stage that is selected on the curve (the first stage, after a download).
btnEdit.addEventListener("click", () => {
  if (sheetOpen) { closeSheet(); return; }
  if (EXTRA.includes(state.stage)) selectStage(list0());
  if (phone.matches) openSheet(btnEdit); else revealPanel();
});
function playDir(direction) {
  player.unlock();
  const p = player.playing;
  if (p && p.direction === direction) { // pause where it is
    state.cursor = player.positionMs(); intentStop = true; player.stop(); editor.setCursor_(state.cursor); return;
  }
  const from = p ? player.positionMs() : state.cursor;
  intentStop = false;
  // A metronome always runs on; the swing sound loops only when Loop is on.
  player.play({ direction, loop: metro() || state.loop, fromMs: from ?? undefined });
}
btnPlay.addEventListener("click", () => playDir("forward"));
btnRev.addEventListener("click", () => playDir("reverse"));
btnStop.addEventListener("click", () => { intentStop = true; player.stop(); state.cursor = null; editor.setCursor_(null); editor.setPlayhead(null); });
btnLoop.addEventListener("click", () => {
  state.loop = !state.loop; save(); syncTransport();
  const p = player.playing;
  if (p) player.play({ direction: p.direction, loop: state.loop, fromMs: player.positionMs() });
});
document.addEventListener("keydown", e => {
  if (e.key !== " " || e.target !== document.body) return;
  e.preventDefault(); playDir("forward");
});

let wasPlaying = false, rafId = 0;
player.on(st => {
  syncTransport();
  if (st.playing && !rafId) rafId = requestAnimationFrame(tick);
  if (!st.playing && wasPlaying && !intentStop) { state.cursor = null; editor.setCursor_(null); }
  if (!st.playing) editor.setPlayhead(null);
  wasPlaying = !!st.playing;
});
function syncTransport() {
  const p = player.playing;
  btnPlay.setAttribute("aria-pressed", String(!!p && p.direction === "forward"));
  btnPlay.setAttribute("aria-label", p && p.direction === "forward" ? "Pause" : "Play");
  btnRev.setAttribute("aria-pressed", String(!!p && p.direction === "reverse"));
  btnLoop.setAttribute("aria-pressed", String(state.loop));
  $("loop-label").textContent = state.loop ? "Loop on" : "Loop off";
  const sp = panel.querySelector(".sbtn-play");
  if (sp) { const on = !!p && p.direction === "forward"; sp.setAttribute("aria-pressed", String(on)); sp.setAttribute("aria-label", on ? "Pause" : "Play"); }
}
let nowStage = null;
function tick() {
  rafId = 0;
  const p = player.playing;
  const ms = p ? player.positionMs() : null;
  editor.setPlayhead(ms, p?.direction);
  const st = p ? editor.stageOfMs(ms) : null;
  if (st !== nowStage) {
    for (const c of rail.children) c.classList.toggle("now", c.dataset.stage === st);
    nowStage = st;
  }
  lightMetro(p ? ms : null);
  if (p) rafId = requestAnimationFrame(tick);
  else { for (const c of rail.children) c.classList.remove("now"); nowStage = null; }
}

// ---------- the metronome's face: the tempo, four beat lights and the tour range ----------
const mBeats = [...$("m-beats").children], mSlider = $("m-slider"), mBand = $("m-band");
const BAND_NAME = { full: "full swing", short: "short game", putt: "putting" };
function syncMetro() {
  const s = state.spec;
  if (!metro()) return;
  const tour = TOUR_BPM[s.club] ?? TOUR_BPM.full, lo = Number(mSlider.min), hi = Number(mSlider.max);
  $("m-bpm").firstChild.textContent = s.bpm;
  if (document.activeElement !== mSlider || Math.abs(mSlider.value - s.bpm) > 1) mSlider.value = s.bpm;
  rangePct(mSlider);
  mSlider.setAttribute("aria-valuetext", `${s.bpm} beats per minute`);
  // The tour range, marked on the slider's track and named under it.
  const at = v => (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo);
  mBand.style.left = `calc(12px + (100% - 24px) * ${at(tour.lo)})`;
  mBand.style.width = `calc((100% - 24px) * ${at(tour.hi) - at(tour.lo)})`;
  $("m-range").textContent = `Tour ${BAND_NAME[s.club]} ${tour.lo} to ${tour.hi} bpm`;
  const avg = $("m-avg");
  avg.textContent = `Tour average ${tour.average}`;
  avg.disabled = s.bpm === tour.average;
  avg.title = tour.source;
  $("preset-source").textContent = tour.source;
  $("m-minus").disabled = s.bpm <= 30; $("m-plus").disabled = s.bpm >= 240;
}
// The lights step one along on each click. The player reports a time inside one beat, so a time
// that falls back means the next beat has begun.
let beatNo = -1, lastBeatMs = null;
function lightMetro(ms) {
  if (ms == null) { beatNo = -1; lastBeatMs = null; }
  else { if (lastBeatMs == null || ms < lastBeatMs) beatNo = (beatNo + 1) % mBeats.length; lastBeatMs = ms; }
  mBeats.forEach((el, i) => el.classList.toggle("on", i === beatNo));
}
$("m-minus").addEventListener("click", () => set({ bpm: state.spec.bpm - 1 }, { commit: true }));
$("m-plus").addEventListener("click", () => set({ bpm: state.spec.bpm + 1 }, { commit: true }));
mSlider.addEventListener("input", () => set({ bpm: Number(mSlider.value) }));
mSlider.addEventListener("change", () => pushAudio(true));
$("m-avg").addEventListener("click", () => set({ bpm: (TOUR_BPM[state.spec.club] ?? TOUR_BPM.full).average }, { commit: true }));

// ---------- level: a slider and a mute button under the play controls ----------
const volEl = $("volume"), btnMute = $("btn-mute");
function syncLevel() {
  const v = state.muted ? 0 : state.volume;
  player.setVolume(v);
  volEl.value = Math.round(v * 100); rangePct(volEl);
  volEl.setAttribute("aria-valuetext", state.muted ? "Muted" : `${Math.round(v * 100)} percent`);
  btnMute.setAttribute("aria-pressed", String(state.muted || state.volume === 0));
  btnMute.setAttribute("aria-label", state.muted || state.volume === 0 ? "Unmute" : "Mute");
}
volEl.addEventListener("input", () => { state.volume = volEl.value / 100; state.muted = false; syncLevel(); save(); });
btnMute.addEventListener("click", () => {
  if (!state.muted && state.volume === 0) state.volume = 0.6; // dragged to nothing: bring it back
  else state.muted = !state.muted;
  syncLevel(); save();
});
syncLevel();

// ---------- first use: rings pulse on the points that drag, until the first touch ----------
let hintSeen = (() => { try { return localStorage.getItem(HINT_KEY) === "1"; } catch { return false; } })();
function dismissHint() {
  if (hintSeen) return;
  hintSeen = true;
  try { localStorage.setItem(HINT_KEY, "1"); } catch { /* private mode */ }
  editor.setPulse(false);
}
$("curve").addEventListener("pointerdown", dismissHint);
$("nodes").addEventListener("keydown", dismissHint);
if (!hintSeen) editor.setPulse(true);

// ---------- boot ----------
syncModeTabs();
buildPresetOptions();
buildRail();
buildPanel();
editor.setStage(state.stage);
refresh();
syncTransport();
