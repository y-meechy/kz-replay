// The /hud page: a replay in, an overlay layer out.
//
// Creators render KZ gameplay without the in-game HUD and add their own in the
// editor. This page reads the same replay the run was recorded in, so the timer,
// the split deltas, the speed and the keys are the runner's real values tick by
// tick, not something typed in by hand. Typing in splits still works, for runs
// with no replay or maps with no split zones.
//
//   /hud?id=<record>&vs=<record>   loads a run, and optionally one to compare to

import { parseReplay } from "../../src/index.js";
import { buildHudTimeline, compareSplits } from "../../src/hudTimeline.js";
import { parseRecordIds } from "../src/loadRun.js";
import { escapeHtml } from "../src/format.js";
import { drawFrame, formatClock, formatSplitDelta } from "./draw.js";
import { exportPngSequence, exportVideo } from "./export.js";

const el = (id) => document.getElementById(id);

// --- settings ---------------------------------------------------------------

const STORAGE_KEY = "kz-hud-settings-v1";

const DEFAULTS = {
  background: "blue",
  resolution: "1080",
  fps: 120,
  preRoll: 1,
  postRoll: 2,
  fontFamily: "",
  fontWeight: 700,
  tabular: true,
  shadow: "none",
  outlineWidth: 3,
  outlineColor: "#000000",
  colors: { fast: "#34d399", slow: "#f43f5e", gold: "#facc15" },
  timer: {
    show: true,
    x: 50,
    y: 10,
    size: 40,
    color: "#ffffff",
    align: "left",
    ms: true,
    bars: true,
    barWidth: 18,
    barHeight: 6,
    barGap: 4,
    flash: true,
    flashScale: 0.57,
    hold: 3,
  },
  speed: {
    show: true,
    x: 50,
    y: 78,
    size: 44,
    color: "#ffffff",
    prespeed: true,
  },
  keys: {
    show: true,
    x: 50,
    y: 89,
    size: 34,
    color: "#ffffff",
    style: "kz",
    dim: 0.35,
    boxColor: "#000000",
    heldTextColor: "#000000",
  },
};

const FALLBACK_FONT = '"Segoe UI", system-ui, sans-serif';

const merge = (base, saved) => {
  if (!saved || typeof saved !== "object") return structuredClone(base);
  const out = {};
  for (const [key, value] of Object.entries(base)) {
    out[key] =
      value && typeof value === "object"
        ? merge(value, saved[key])
        : typeof saved[key] === typeof value
          ? saved[key]
          : value;
  }
  return out;
};

const loadSettings = () => {
  try {
    return merge(DEFAULTS, JSON.parse(localStorage.getItem(STORAGE_KEY)));
  } catch {
    return structuredClone(DEFAULTS);
  }
};

const settings = loadSettings();
const saveSettings = () => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private mode: the settings just do not outlive the tab.
  }
};

/** A family name typed by a person, as a CSS font-family list. */
const cssFamily = (name) => {
  const trimmed = name.trim();
  if (!trimmed) return FALLBACK_FONT;
  if (trimmed.includes(",") || /^["']/.test(trimmed)) return trimmed;
  return `"${trimmed.replace(/"/g, "")}", ${FALLBACK_FONT}`;
};

/** The settings drawFrame reads: the stored ones plus the resolved font. */
const drawSettings = () => ({
  ...settings,
  fontFamily: cssFamily(settings.fontFamily),
});

// --- controls ---------------------------------------------------------------

// Each control is [path, label, type, options]. Built from data so a new knob is
// one line here rather than markup, a listener and a save call.
const SECTIONS = [
  {
    title: "Timer",
    key: "timer",
    fields: [
      ["timer.show", "Show", "check"],
      ["timer.size", "Size", "range", { min: 10, max: 160, step: 1 }],
      ["timer.x", "Position X %", "range", { min: 0, max: 100, step: 0.5 }],
      ["timer.y", "Position Y %", "range", { min: 0, max: 100, step: 0.5 }],
      ["timer.color", "Colour", "color"],
      [
        "timer.align",
        "Align",
        "select",
        { options: { left: "Left", center: "Centre", right: "Right" } },
      ],
      ["timer.ms", "Milliseconds", "check"],
      ["timer.bars", "Progress bars", "check"],
      ["timer.barWidth", "Bar width px", "number", { min: 2, max: 300 }],
      ["timer.barHeight", "Bar height px", "number", { min: 1, max: 60 }],
      ["timer.barGap", "Bar gap px", "number", { min: 0, max: 60 }],
      ["timer.flash", "Show split time", "check"],
      [
        "timer.flashScale",
        "Split text size",
        "range",
        { min: 0.2, max: 1.5, step: 0.01 },
      ],
      [
        "timer.hold",
        "Split hold (s)",
        "number",
        { min: 0.2, max: 30, step: 0.1 },
      ],
    ],
  },
  {
    title: "Split colours",
    key: "colors",
    fields: [
      ["colors.fast", "Ahead", "color"],
      ["colors.slow", "Behind", "color"],
      ["colors.gold", "Gold", "color"],
    ],
  },
  {
    title: "Speed",
    key: "speed",
    fields: [
      ["speed.show", "Show", "check"],
      ["speed.size", "Size", "range", { min: 10, max: 200, step: 1 }],
      ["speed.x", "Position X %", "range", { min: 0, max: 100, step: 0.5 }],
      ["speed.y", "Position Y %", "range", { min: 0, max: 100, step: 0.5 }],
      ["speed.color", "Colour", "color"],
      ["speed.prespeed", "Takeoff speed", "check"],
    ],
  },
  {
    title: "Keys",
    key: "keys",
    fields: [
      ["keys.show", "Show", "check"],
      ["keys.size", "Size", "range", { min: 10, max: 160, step: 1 }],
      ["keys.x", "Position X %", "range", { min: 0, max: 100, step: 0.5 }],
      ["keys.y", "Position Y %", "range", { min: 0, max: 100, step: 0.5 }],
      ["keys.color", "Colour", "color"],
      [
        "keys.style",
        "Style",
        "select",
        { options: { kz: "KZ (letters and bars)", boxes: "Boxes" } },
      ],
      ["keys.dim", "Released opacity", "range", { min: 0, max: 1, step: 0.05 }],
      ["keys.boxColor", "Box colour", "color"],
      ["keys.heldTextColor", "Held letter colour", "color"],
    ],
  },
];

const FONT_FIELDS = [
  [
    "fontWeight",
    "Weight",
    "select",
    {
      options: {
        400: "Regular",
        500: "Medium",
        600: "Semibold",
        700: "Bold",
        800: "Extra bold",
        900: "Black",
      },
      number: true,
    },
  ],
  ["tabular", "Fixed-width digits", "check"],
  [
    "shadow",
    "Edge",
    "select",
    {
      options: { none: "None", outline: "Outline", soft: "Soft shadow" },
    },
  ],
  ["outlineWidth", "Outline px", "number", { min: 0, max: 20, step: 0.5 }],
  ["outlineColor", "Outline colour", "color"],
];

const EXPORT_FIELDS = [
  [
    "resolution",
    "Resolution",
    "select",
    {
      options: { 1080: "1920×1080", 1440: "2560×1440", 2160: "3840×2160" },
    },
  ],
  [
    "fps",
    "Frame rate",
    "select",
    {
      options: { 30: "30", 60: "60", 120: "120", 144: "144", 240: "240" },
      number: true,
    },
  ],
  [
    "preRoll",
    "Before timer start (s)",
    "number",
    { min: 0, max: 5, step: 0.1 },
  ],
  ["postRoll", "After finish (s)", "number", { min: 0, max: 5, step: 0.1 }],
];

const getPath = (path) =>
  path.split(".").reduce((value, key) => value[key], settings);
const setPath = (path, value) => {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((value, key) => value[key], settings)[last] = value;
};

const controlRefs = new Map();

const buildFields = (container, fields) => {
  for (const [path, label, type, options = {}] of fields) {
    const row = document.createElement("label");
    row.className = "row";
    const name = document.createElement("span");
    name.textContent = label;
    row.append(name);
    let input;
    if (type === "select") {
      input = document.createElement("select");
      for (const [value, text] of Object.entries(options.options)) {
        input.append(new Option(text, value));
      }
    } else {
      input = document.createElement("input");
      input.type =
        type === "check" ? "checkbox" : type === "color" ? "color" : type;
      for (const attr of ["min", "max", "step"]) {
        if (options[attr] !== undefined) input[attr] = options[attr];
      }
    }
    let readout;
    if (type === "range") {
      readout = document.createElement("output");
      row.append(input, readout);
    } else {
      row.append(input);
    }
    const read = () => {
      if (type === "check") return input.checked;
      if (type === "range" || type === "number" || options.number) {
        const n = Number(input.value);
        return Number.isFinite(n) ? n : getPath(path);
      }
      return input.value;
    };
    const write = () => {
      const value = getPath(path);
      if (type === "check") input.checked = value;
      else input.value = String(value);
      if (readout) readout.textContent = String(value);
    };
    input.addEventListener("input", () => {
      setPath(path, read());
      if (readout) readout.textContent = String(getPath(path));
      saveSettings();
      settingsChanged(path);
    });
    write();
    controlRefs.set(path, write);
    container.append(row);
  }
};

const buildControls = () => {
  const root = el("element-controls");
  root.innerHTML = "<h2>Layout</h2>";
  for (const section of SECTIONS) {
    const details = document.createElement("details");
    details.className = "group";
    details.open = section.key === "timer";
    const summary = document.createElement("summary");
    summary.textContent = section.title;
    details.append(summary);
    buildFields(details, section.fields);
    root.append(details);
  }
  const reset = document.createElement("button");
  reset.className = "btn btn--small";
  reset.type = "button";
  reset.textContent = "Reset layout";
  reset.addEventListener("click", () => {
    const { fontFamily } = settings;
    Object.assign(settings, structuredClone(DEFAULTS), { fontFamily });
    saveSettings();
    for (const write of controlRefs.values()) write();
    el("background").value = settings.background;
    settingsChanged("*");
  });
  root.append(reset);
  buildFields(el("font-fields"), FONT_FIELDS);
  buildFields(el("export-fields"), EXPORT_FIELDS);
};

// --- run data ---------------------------------------------------------------

/** The loaded run, the comparison run, and the split rows shown in the table. */
const state = {
  run: null, // { timeline, meta }
  compare: null, // { splits, meta }
  rows: [], // { label, time, delta, status, width }
  playing: false,
  position: 0, // clip seconds
  clip: null,
  boxes: {},
  exporting: null,
};

const RESOLUTIONS = {
  1080: [1920, 1080],
  1440: [2560, 1440],
  2160: [3840, 2160],
};

/** Splits the overlay keys off, in run order, the finish last. */
const runSplits = (timeline) => {
  const splits = timeline.splits.map((split) => ({
    kind: split.kind,
    index: split.index,
    time: split.time,
  }));
  if (timeline.finalTime !== null) {
    splits.push({ kind: "end", index: 0, time: timeline.finalTime });
  }
  return splits;
};

const SPLIT_LABEL = {
  split: "Split",
  cpz: "Checkpoint",
  stage: "Stage",
  end: "Finish",
};

const rebuildRows = () => {
  if (!state.run) return;
  const mine = runSplits(state.run.timeline);
  const deltas = state.compare
    ? compareSplits(mine, state.compare.splits)
    : mine.map(() => null);
  state.rows = mine.map((split, i) => ({
    label: SPLIT_LABEL[split.kind] ?? split.kind,
    time: split.time,
    delta: deltas[i],
    status: "auto",
    width: null,
  }));
  renderRows();
};

/** The clip both preview and export draw: what plays when, and for how long. */
const buildClip = () => {
  const rows = state.rows
    .filter((row) => Number.isFinite(row.time) && row.time > 0)
    .sort((a, b) => a.time - b.time);
  const timeline = state.run?.timeline ?? null;

  if (timeline) {
    const rate = timeline.tickRate;
    const firstTick = Math.max(
      0,
      timeline.startTick - Math.round(settings.preRoll * rate),
    );
    const lastTick = Math.min(
      timeline.count - 1,
      timeline.endTick + Math.round(settings.postRoll * rate),
    );
    // A split shows the moment the clock reaches its time. Searching the clock
    // rather than trusting a stored tick keeps hand-edited times working too.
    const at = (time) => {
      let low = firstTick;
      let high = lastTick;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (timeline.timer[mid] < time - 1e-6) low = mid + 1;
        else high = mid;
      }
      return (low - firstTick) / rate;
    };
    return {
      timeline,
      firstTick,
      duration: (lastTick - firstTick) / rate,
      preRoll: (timeline.startTick - firstTick) / rate,
      splits: rows.map((row) => ({ ...row, at: at(row.time) })),
    };
  }

  const endTime = rows.at(-1)?.time ?? 10;
  return {
    timeline: null,
    preRoll: settings.preRoll,
    endTime,
    duration: settings.preRoll + endTime + settings.postRoll,
    splits: rows.map((row) => ({ ...row, at: settings.preRoll + row.time })),
  };
};

const refreshClip = () => {
  state.clip = buildClip();
  state.position = Math.min(state.position, state.clip.duration);
  el("scrub").max = String(state.clip.duration);
  const start = formatClock(state.clip.preRoll);
  const fps = settings.fps;
  el("sync-hint").textContent =
    `The timer starts ${start.whole}${start.fraction} into the export ` +
    `(frame ${Math.round(state.clip.preRoll * fps)} at ${fps} fps). Line that ` +
    `frame up with the timer start in your gameplay. Length ` +
    `${formatClock(state.clip.duration).whole}${formatClock(state.clip.duration).fraction}.`;
};

// --- the split table --------------------------------------------------------

/** "1:02.345", "62.345", "00:24.195" → seconds. */
const parseTime = (text) => {
  const parts = String(text).trim().split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return NaN;
  return parts.reduce((total, n) => total * 60 + n, 0);
};

const renderRows = () => {
  const list = el("splits");
  list.innerHTML = "";
  state.rows.forEach((row, i) => {
    const line = document.createElement("div");
    line.className = "split-row";
    const clock = formatClock(row.time);
    line.innerHTML = `
      <span title="${escapeHtml(row.label ?? "")}">${i + 1}</span>
      <input data-k="time" value="${clock.whole}${clock.fraction}" aria-label="Time" />
      <input data-k="delta" value="${formatSplitDelta(row.delta)}" placeholder="—" aria-label="Delta" />
      <select data-k="status" aria-label="Colour">
        <option value="auto">Auto</option>
        <option value="fast">Ahead</option>
        <option value="slow">Behind</option>
        <option value="gold">Gold</option>
        <option value="none">Plain</option>
      </select>
      <input data-k="width" type="number" min="2" max="300" placeholder="${settings.timer.barWidth}" value="${row.width ?? ""}" aria-label="Bar width" />
      <button class="btn btn--danger" type="button" aria-label="Remove">×</button>`;
    line.querySelector("[data-k=status]").value = row.status;
    line.addEventListener("change", (event) => {
      const key = event.target.dataset.k;
      if (!key) return;
      const value = event.target.value;
      if (key === "time") {
        const t = parseTime(value);
        if (Number.isFinite(t)) row.time = t;
      } else if (key === "delta") {
        const d = value.trim() === "" ? null : Number(value.replace("±", ""));
        row.delta = d === null || Number.isFinite(d) ? d : row.delta;
      } else if (key === "status") {
        row.status = value;
      } else if (key === "width") {
        const w = Number(value);
        row.width = value === "" || !Number.isFinite(w) ? null : w;
      }
      refreshClip();
      draw();
    });
    line.querySelector("button").addEventListener("click", () => {
      state.rows.splice(i, 1);
      renderRows();
      refreshClip();
      draw();
    });
    list.append(line);
  });
};

el("add-split").addEventListener("click", () => {
  const last = state.rows.at(-1)?.time ?? 0;
  state.rows.push({
    label: "Split",
    time: last + 10,
    delta: null,
    status: "auto",
    width: null,
  });
  renderRows();
  refreshClip();
  draw();
});

// --- loading ----------------------------------------------------------------

const status = (text, bad = false) => {
  const node = el("load-status");
  node.textContent = text;
  node.classList.toggle("bad", bad);
};

const fetchReplay = async (recordId) => {
  const response = await fetch(`/replay/${recordId}`);
  if (!response.ok) {
    throw new Error(
      response.status === 404
        ? "no replay stored for that record (only WRs, ranked top 10s and tier 8 runs are kept)"
        : `the replay download returned ${response.status}`,
    );
  }
  return response.arrayBuffer();
};

const describe = (replay, label) => {
  const run = replay.header.run ?? {};
  return {
    label,
    player: replay.header.player?.name ?? replay.header.player ?? "?",
    map: replay.header.map?.name ?? "?",
    course: run.courseName ?? "",
    mode: run.mode?.name ?? "",
    teleports: run.teleports ?? 0,
  };
};

const infoHtml = (meta, timeline) => {
  const clock =
    timeline.finalTime !== null ? formatClock(timeline.finalTime) : null;
  const splitCount = timeline.splits.length;
  return `
    <strong>${escapeHtml(meta.player)}</strong> · ${escapeHtml(meta.map)}
    ${meta.course ? ` · ${escapeHtml(meta.course)}` : ""}
    ${meta.mode ? ` · ${escapeHtml(meta.mode)}` : ""}
    <br />${clock ? `${clock.whole}${clock.fraction}` : "unfinished"}
    · ${meta.teleports} TP · ${splitCount} zone${splitCount === 1 ? "" : "s"} crossed
    ${splitCount === 0 ? '<br /><span class="muted">No split zones in this run, so only the finish has a split. Add more by hand if you want them.</span>' : ""}`;
};

const readSource = async ({ id, file }) => {
  if (file) return { buffer: await file.arrayBuffer(), label: file.name };
  const ids = parseRecordIds(id);
  if (ids.length === 0) throw new Error("that is not a record ID");
  return { buffer: await fetchReplay(ids[0]), label: ids[0], recordId: ids[0] };
};

const loadRun = async (source) => {
  status("Loading replay…");
  try {
    const { buffer, label, recordId } = await readSource(source);
    const replay = parseReplay(buffer);
    // Enough recording either side for the longest pre and post roll offered.
    const timeline = buildHudTimeline(replay, { paddingSeconds: 5 });
    if (!replay.bounds.hasTimerEvents) {
      status(
        "Loaded, but the replay has no timer start and end, so the clock just counts the recording.",
      );
    } else {
      status("");
    }
    state.run = { timeline, meta: describe(replay, label) };
    el("run-info").innerHTML = infoHtml(state.run.meta, timeline);
    el("run-info").hidden = false;
    if (recordId) setUrlParam("id", recordId);
    rebuildRows();
    state.position = 0;
    refreshClip();
    draw();
  } catch (error) {
    status(`Could not load the replay: ${error.message}`, true);
  }
};

const loadCompare = async (source) => {
  status("Loading comparison…");
  try {
    const { buffer, label, recordId } = await readSource(source);
    const replay = parseReplay(buffer);
    const timeline = buildHudTimeline(replay, { paddingSeconds: 0 });
    state.compare = {
      splits: runSplits(timeline),
      meta: describe(replay, label),
    };
    el("compare-info").innerHTML = infoHtml(state.compare.meta, timeline);
    el("compare-info").hidden = false;
    if (recordId) setUrlParam("vs", recordId);
    status("");
    rebuildRows();
    refreshClip();
    draw();
  } catch (error) {
    status(`Could not load the comparison: ${error.message}`, true);
  }
};

const setUrlParam = (key, value) => {
  const url = new URL(location.href);
  url.searchParams.set(key, value);
  history.replaceState(null, "", url);
};

el("load-form").addEventListener("submit", (event) => {
  event.preventDefault();
  loadRun({ id: el("record-id").value });
});
el("compare-form").addEventListener("submit", (event) => {
  event.preventDefault();
  loadCompare({ id: el("compare-id").value });
});
el("replay-file").addEventListener("change", (event) => {
  const [file] = event.target.files;
  if (file) loadRun({ file });
});
el("compare-file").addEventListener("change", (event) => {
  const [file] = event.target.files;
  if (file) loadCompare({ file });
});

// --- fonts ------------------------------------------------------------------

const fontInput = el("font-family");
const fontList = el("font-list");

const COMMON_FONTS = [
  "Arial",
  "Bahnschrift",
  "Consolas",
  "Courier New",
  "Eurostile",
  "Franklin Gothic Medium",
  "Impact",
  "Microgramma",
  "Roboto",
  "Segoe UI",
  "Tahoma",
  "Trebuchet MS",
  "Verdana",
];

const fillFontList = (names) => {
  fontList.innerHTML = "";
  fontList.append(new Option("Pick a font…", ""));
  for (const name of [...new Set(names)].sort((a, b) => a.localeCompare(b))) {
    fontList.append(new Option(name, name));
  }
};
fillFontList(COMMON_FONTS);

const setFont = async (name) => {
  settings.fontFamily = name;
  fontInput.value = name;
  saveSettings();
  // Canvas text falls back silently while a font is still loading, so wait for
  // it before drawing, or the first frames come out in the wrong face.
  try {
    await document.fonts.load(`${settings.fontWeight} 40px ${cssFamily(name)}`);
  } catch {
    // An unknown family is not an error, it just falls back.
  }
  draw();
};

fontInput.value = settings.fontFamily;
fontInput.addEventListener("change", () => setFont(fontInput.value));
fontList.addEventListener("change", () => {
  if (fontList.value) setFont(fontList.value);
});

el("font-scan").addEventListener("click", async () => {
  if (typeof window.queryLocalFonts !== "function") {
    el("font-scan").textContent = "Not in this browser";
    return;
  }
  try {
    const fonts = await window.queryLocalFonts();
    fillFontList([...COMMON_FONTS, ...fonts.map((font) => font.family)]);
  } catch {
    el("font-scan").textContent = "Permission denied";
  }
});

let fontUploads = 0;
el("font-file").addEventListener("change", async (event) => {
  const [file] = event.target.files;
  if (!file) return;
  // A fresh family name per upload, so loading a second file never reuses the
  // first face out of the cache.
  const family = `HudFont${++fontUploads}`;
  try {
    const face = new FontFace(family, await file.arrayBuffer());
    await face.load();
    document.fonts.add(face);
    await setFont(family);
    status(
      `Using ${file.name}. Uploaded fonts last until the page is reloaded.`,
    );
  } catch {
    status(`Could not read ${file.name} as a font.`, true);
  }
});

// --- preview ----------------------------------------------------------------

const canvas = el("canvas");
const ctx = canvas.getContext("2d");
const stage = el("stage");

const sizeCanvas = () => {
  const [width, height] = RESOLUTIONS[settings.resolution] ?? RESOLUTIONS[1080];
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  stage.dataset.background = settings.background;
};

const draw = () => {
  if (!state.clip) return;
  sizeCanvas();
  state.boxes = drawFrame(ctx, state.clip, drawSettings(), state.position);
  el("scrub").value = String(state.position);
  const clock = formatClock(state.position);
  el("clock").textContent = `${clock.whole}${clock.fraction}`;
};

function settingsChanged(path) {
  if (
    path === "*" ||
    path === "preRoll" ||
    path === "postRoll" ||
    path === "fps" ||
    path.startsWith("timer.barWidth")
  ) {
    refreshClip();
  }
  if (path === "timer.barWidth") renderRows();
  draw();
}

el("background").value = settings.background;
el("background").addEventListener("change", () => {
  settings.background = el("background").value;
  saveSettings();
  draw();
});

let lastFrame = 0;
const loop = (now) => {
  if (!state.playing) return;
  const dt = (now - lastFrame) / 1000;
  lastFrame = now;
  state.position += dt;
  if (state.position >= state.clip.duration) {
    state.position = state.clip.duration;
    setPlaying(false);
  }
  draw();
  if (state.playing) requestAnimationFrame(loop);
};

const setPlaying = (on) => {
  state.playing = on;
  el("play").textContent = on ? "Pause" : "Play";
  if (on) {
    if (state.position >= state.clip.duration) state.position = 0;
    lastFrame = performance.now();
    requestAnimationFrame(loop);
  }
};

el("play").addEventListener("click", () => setPlaying(!state.playing));
el("scrub").addEventListener("input", () => {
  state.position = Number(el("scrub").value);
  draw();
});

const step = (direction) => {
  const rate = state.clip.timeline?.tickRate ?? 64;
  state.position = Math.min(
    Math.max(state.position + direction / rate, 0),
    state.clip.duration,
  );
  draw();
};

document.addEventListener("keydown", (event) => {
  if (event.target.closest("input, select, textarea")) return;
  if (event.key === " ") {
    event.preventDefault();
    setPlaying(!state.playing);
  } else if (event.key === "ArrowRight") step(1);
  else if (event.key === "ArrowLeft") step(-1);
  else if (event.key === "Escape") setRecordView(false);
});

// Dragging an element moves it. Positions are stored as percentages so they
// survive a resolution change.
let drag = null;
const canvasPoint = (event) => {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * canvas.width,
    y: ((event.clientY - rect.top) / rect.height) * canvas.height,
  };
};
canvas.addEventListener("pointerdown", (event) => {
  const point = canvasPoint(event);
  const hit = Object.entries(state.boxes).find(
    ([, box]) =>
      point.x >= box.left - 10 &&
      point.x <= box.left + box.width + 10 &&
      point.y >= box.top - 10 &&
      point.y <= box.top + box.height + 10,
  );
  if (!hit) return;
  const [key] = hit;
  drag = {
    key,
    dx: point.x - (settings[key].x / 100) * canvas.width,
    dy: point.y - (settings[key].y / 100) * canvas.height,
  };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", (event) => {
  const point = canvasPoint(event);
  if (!drag) {
    const over = Object.values(state.boxes).some(
      (box) =>
        point.x >= box.left - 10 &&
        point.x <= box.left + box.width + 10 &&
        point.y >= box.top - 10 &&
        point.y <= box.top + box.height + 10,
    );
    canvas.style.cursor = over ? "move" : "";
    return;
  }
  const round = (value) => Math.round(value * 2) / 2;
  settings[drag.key].x = round(
    Math.min(100, Math.max(0, ((point.x - drag.dx) / canvas.width) * 100)),
  );
  settings[drag.key].y = round(
    Math.min(100, Math.max(0, ((point.y - drag.dy) / canvas.height) * 100)),
  );
  controlRefs.get(`${drag.key}.x`)?.();
  controlRefs.get(`${drag.key}.y`)?.();
  draw();
});
canvas.addEventListener("pointerup", () => {
  if (drag) saveSettings();
  drag = null;
});

// Record view: the frame alone, full screen, for capturing with OBS in real time.
const setRecordView = (on) => {
  document.body.classList.toggle("recording", on);
  if (on) {
    document.documentElement.requestFullscreen?.().catch(() => {});
    state.position = 0;
    draw();
  } else if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
};
el("record-view").addEventListener("click", () => setRecordView(true));
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) document.body.classList.remove("recording");
});

// --- export -----------------------------------------------------------------

const exportStatus = (text, bad = false) => {
  el("export-status").textContent = text;
  el("export-status").classList.toggle("bad", bad);
};

const download = (blob, name) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

const fileStem = () => {
  const meta = state.run?.meta;
  const parts = meta ? [meta.map, meta.course, meta.player] : ["manual"];
  return `hud_${parts
    .filter(Boolean)
    .join("_")
    .replace(/[^\w.-]+/g, "-")}_${settings.fps}fps`;
};

const runExport = async (kind) => {
  if (state.exporting) return;
  setPlaying(false);
  const [width, height] = RESOLUTIONS[settings.resolution];
  const controller = new AbortController();
  state.exporting = controller;
  el("export-progress").hidden = false;
  el("export-bar").style.width = "0%";
  const onProgress = (fraction) => {
    el("export-bar").style.width = `${(fraction * 100).toFixed(1)}%`;
  };
  const common = {
    clip: state.clip,
    settings: drawSettings(),
    width,
    height,
    fps: settings.fps,
    signal: controller.signal,
    onProgress,
  };
  try {
    await document.fonts.ready;
    if (kind === "png") {
      let directory = null;
      if (typeof window.showDirectoryPicker === "function") {
        directory = await window.showDirectoryPicker({ mode: "readwrite" });
      }
      exportStatus(
        directory ? "Writing frames to the folder…" : "Rendering frames…",
      );
      const zip = await exportPngSequence({
        ...common,
        // A PNG sequence is the transparent export, whatever the preview shows.
        settings: { ...common.settings, background: "transparent" },
        directory,
      });
      if (zip) download(zip, `${fileStem()}.zip`);
      exportStatus(
        `Done: ${Math.ceil(state.clip.duration * settings.fps)} frames. Import them as an image sequence at ${settings.fps} fps.`,
      );
    } else {
      const alpha = kind === "alpha";
      const exportSettings = { ...common.settings };
      if (alpha) {
        exportSettings.background = "transparent";
        exportStatus("Encoding…");
      } else if (!["blue", "green"].includes(settings.background)) {
        // An MP4 has no alpha, and the dark preview is no use to a keyer.
        exportSettings.background = "blue";
        exportStatus(
          "An MP4 cannot be transparent, so this one is on blue. Encoding…",
        );
      } else {
        exportStatus("Encoding…");
      }
      const { blob, extension } = await exportVideo({
        ...common,
        settings: exportSettings,
        alpha,
      });
      download(blob, `${fileStem()}.${extension}`);
      exportStatus(
        `Done: ${(blob.size / 1e6).toFixed(1)} MB ${extension.toUpperCase()}.`,
      );
    }
  } catch (error) {
    if (controller.signal.aborted || error.name === "AbortError") {
      exportStatus("Export cancelled.");
    } else {
      exportStatus(`Export failed: ${error.message}`, true);
    }
  } finally {
    state.exporting = null;
    el("export-progress").hidden = true;
  }
};

el("export-video").addEventListener("click", () => runExport("video"));
el("export-alpha").addEventListener("click", () => runExport("alpha"));
el("export-png").addEventListener("click", () => runExport("png"));
el("export-cancel").addEventListener("click", () => state.exporting?.abort());

// --- start ------------------------------------------------------------------

buildControls();

// With nothing loaded the page still works the way the old split tool did:
// typed-in splits and a clock. These are only there so the preview is not empty.
state.rows = [
  { label: "Split", time: 24.195, delta: -0.578, status: "auto", width: null },
  { label: "Split", time: 34.806, delta: -1.28, status: "auto", width: null },
  { label: "Split", time: 65.192, delta: 0.42, status: "auto", width: null },
  { label: "Finish", time: 97.477, delta: -3.167, status: "auto", width: null },
];
renderRows();
refreshClip();
if (settings.fontFamily) await setFont(settings.fontFamily);
draw();

const params = new URLSearchParams(location.search);
if (params.get("id")) {
  el("record-id").value = params.get("id");
  await loadRun({ id: params.get("id") });
}
if (params.get("vs")) {
  el("compare-id").value = params.get("vs");
  await loadCompare({ id: params.get("vs") });
}

// Test hook: lets the browser check drive the page with a run built in memory,
// since CI has no network to fetch a real replay.
window.__hud = { state, settings, refreshClip, draw, rebuildRows, renderRows };
