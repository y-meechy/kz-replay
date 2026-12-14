// The /hud page: a replay in, an overlay layer out.
//
// Creators render KZ gameplay without the in-game HUD and add their own in the
// editor. This page reads the same replay the run was recorded in, so the timer,
// the split deltas, the speed and the keys are the runner's real values tick by
// tick. Typing splits in by hand still works, for runs with no replay.
//
// The page is laid out as the three things a creator does, in order: load a run,
// make it look right, export it. Export asks which editor they use rather than
// which codec they want, because that is the question they can answer.
//
//   /hud?id=<record>&vs=<record>   loads a run, and optionally one to compare to

import { parseReplay } from "../../src/index.js";
import { buildHudTimeline, compareSplits } from "../../src/hudTimeline.js";
import { parseRecordIds } from "../src/loadRun.js";
import { escapeHtml } from "../src/format.js";
import { drawFrame, formatClock, formatSplitDelta } from "./draw.js";
import { FONT_STYLES } from "./fonts.js";
import { exportPngSequence, exportVideo } from "./export.js";
import {
  DEFAULTS,
  PRESETS,
  loadSettings,
  saveSettings,
  withPreset,
} from "./settings.js";

const el = (id) => document.getElementById(id);

let settings = loadSettings();
const save = () => saveSettings(settings);

const FALLBACK_FONT = '"Segoe UI", system-ui, sans-serif';

/** A family name typed by a person, as a CSS font-family list. */
const cssFamily = (name) => {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return FALLBACK_FONT;
  if (trimmed.includes(",") || /^["']/.test(trimmed)) return trimmed;
  return `"${trimmed.replace(/"/g, "")}", ${FALLBACK_FONT}`;
};

/** The settings drawFrame reads: the stored ones plus the resolved font. */
const drawSettings = (from = settings) => ({
  ...from,
  fontFamily: cssFamily(from.fontFamily),
});

const RESOLUTIONS = {
  1080: [1920, 1080],
  1440: [2560, 1440],
  2160: [3840, 2160],
};

const fmt = (seconds) => {
  const clock = formatClock(seconds);
  return clock.whole + clock.fraction;
};

// --- state ------------------------------------------------------------------

const state = {
  run: null, // { timeline, meta }
  compare: null, // { splits, meta }
  rows: [], // { label, time, delta, status, width }
  clip: null,
  position: 0,
  playing: false,
  selected: "timer",
  boxes: {},
  guides: null,
  exporting: null,
};

// --- small UI builders ------------------------------------------------------

/**
 * A row of buttons that acts like a radio group.
 *
 * @returns a function that re-reads the value and highlights it
 */
const segmented = (container, options, get, set) => {
  container.innerHTML = "";
  container.classList.add("segmented");
  const buttons = Object.entries(options).map(([value, label]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "radio");
    button.dataset.value = value;
    button.textContent = label;
    button.addEventListener("click", () => {
      set(value);
      refresh();
    });
    container.append(button);
    return button;
  });
  const refresh = () => {
    const current = String(get());
    for (const button of buttons) {
      const on = button.dataset.value === current;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-checked", String(on));
    }
  };
  refresh();
  return refresh;
};

const SWATCHES = [
  "#ffffff",
  "#facc15",
  "#22d3ee",
  "#a3e635",
  "#f472b6",
  "#000000",
];

const field = (container, label, control, { full = false } = {}) => {
  const row = document.createElement("div");
  row.className = full ? "field field--full" : "field";
  const name = document.createElement("span");
  name.textContent = label;
  row.append(name, control);
  container.append(row);
  return row;
};

const slider = (get, set, { min, max, step = 1, unit = "" }) => {
  const wrap = document.createElement("span");
  wrap.className = "slider";
  const input = document.createElement("input");
  input.type = "range";
  Object.assign(input, { min, max, step, value: get() });
  const out = document.createElement("output");
  const show = () => (out.textContent = `${get()}${unit}`);
  input.addEventListener("input", () => {
    set(Number(input.value));
    show();
  });
  show();
  wrap.append(input, out);
  return wrap;
};

const toggle = (get, set) => {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.className = "switch";
  input.checked = get();
  input.addEventListener("change", () => set(input.checked));
  return input;
};

const colour = (get, set) => {
  const wrap = document.createElement("span");
  wrap.className = "swatches";
  const custom = document.createElement("input");
  custom.type = "color";
  custom.title = "Any colour";
  const refresh = () => {
    for (const swatch of wrap.querySelectorAll("button")) {
      swatch.classList.toggle("is-on", swatch.dataset.value === get());
    }
    custom.value = get();
  };
  for (const value of SWATCHES) {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.dataset.value = value;
    swatch.style.background = value;
    swatch.title = value;
    swatch.addEventListener("click", () => {
      set(value);
      refresh();
    });
    wrap.append(swatch);
  }
  custom.addEventListener("input", () => {
    set(custom.value);
    refresh();
  });
  wrap.append(custom);
  refresh();
  return wrap;
};

const numberInput = (get, set, { min, max, step = 1 }) => {
  const input = document.createElement("input");
  input.type = "number";
  Object.assign(input, { min, max, step, value: get() });
  input.addEventListener("change", () => {
    const n = Number(input.value);
    if (Number.isFinite(n)) set(Math.min(max, Math.max(min, n)));
    input.value = get();
  });
  return input;
};

/** Every control ends here: store, redraw. */
const changed = ({ clip = false } = {}) => {
  save();
  if (clip) refreshClip();
  draw();
};

// --- screens ----------------------------------------------------------------

const setStep = (step) => {
  for (const item of document.querySelectorAll(".steps li")) {
    const order = ["load", "style", "export"];
    item.classList.toggle("is-on", item.dataset.step === step);
    item.classList.toggle(
      "is-done",
      order.indexOf(item.dataset.step) < order.indexOf(step),
    );
  }
};

const showEditor = () => {
  el("start").hidden = true;
  el("editor").hidden = false;
  el("open-export").hidden = false;
  setStep("style");
  renderControls();
  requestAnimationFrame(draw);
};

const showStart = () => {
  setPlaying(false);
  el("start").hidden = false;
  el("editor").hidden = true;
  el("open-export").hidden = true;
  setStep("load");
};

// --- loading ----------------------------------------------------------------

const fetchReplay = async (recordId) => {
  const response = await fetch(`/replay/${recordId}`);
  if (!response.ok) {
    throw new Error(
      response.status === 404
        ? "there is no replay stored for that record. The game only keeps world records, ranked top 10s and tier 8 runs"
        : `the replay download failed (${response.status})`,
    );
  }
  return response.arrayBuffer();
};

const readSource = async ({ id, file }) => {
  if (file) return { buffer: await file.arrayBuffer() };
  const ids = parseRecordIds(id ?? "");
  if (ids.length === 0) {
    throw new Error(
      "that doesn't look like a record link or ID. It is a long code like 0193a1b2-…",
    );
  }
  return { buffer: await fetchReplay(ids[0]), recordId: ids[0] };
};

const describe = (replay) => {
  const run = replay.header.run ?? {};
  return {
    player: replay.header.player?.name ?? "Unknown player",
    map: replay.header.map?.name ?? "unknown map",
    course: run.courseName ?? "",
    mode: run.mode?.name ?? "",
    teleports: run.teleports ?? 0,
  };
};

/** Splits the overlay shows, in run order, the finish last. */
const runSplits = (timeline) => {
  const splits = timeline.splits.map(({ kind, index, time }) => ({
    kind,
    index,
    time,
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

const setUrlParam = (key, value) => {
  const url = new URL(location.href);
  if (value) url.searchParams.set(key, value);
  else url.searchParams.delete(key);
  history.replaceState(null, "", url);
};

const loadRun = async (source) => {
  const status = el("load-status");
  status.textContent = "Loading the replay…";
  status.classList.remove("bad");
  try {
    const { buffer, recordId } = await readSource(source);
    const replay = parseReplay(buffer);
    // Enough recording either side for the longest lead-in and lead-out offered.
    const timeline = buildHudTimeline(replay, { paddingSeconds: 5 });
    state.run = {
      timeline,
      meta: describe(replay),
      timed: replay.bounds.hasTimerEvents,
    };
    setUrlParam("id", recordId);
    status.textContent = "";
    rebuildRows();
    state.position = 0;
    refreshClip();
    renderRunCard();
    showEditor();
    renderPresets();
  } catch (error) {
    status.textContent = `Couldn't load it: ${error.message}.`;
    status.classList.add("bad");
  }
};

const loadCompare = async (source) => {
  const status = el("compare-status");
  status.textContent = "Loading…";
  status.classList.remove("bad");
  try {
    const { buffer, recordId } = await readSource(source);
    const replay = parseReplay(buffer);
    const timeline = buildHudTimeline(replay, { paddingSeconds: 0 });
    state.compare = {
      splits: runSplits(timeline),
      meta: describe(replay),
      finalTime: timeline.finalTime,
    };
    setUrlParam("vs", recordId);
    status.textContent = "";
    rebuildRows();
    refreshClip();
    renderCompareCard();
    draw();
  } catch (error) {
    status.textContent = `Couldn't load it: ${error.message}.`;
    status.classList.add("bad");
  }
};

el("load-form").addEventListener("submit", (event) => {
  event.preventDefault();
  loadRun({ id: el("record-id").value });
});
el("replay-file").addEventListener("change", (event) => {
  const [file] = event.target.files;
  if (file) loadRun({ file });
});
el("compare-form").addEventListener("submit", (event) => {
  event.preventDefault();
  loadCompare({ id: el("compare-id").value });
});
el("compare-file").addEventListener("change", (event) => {
  const [file] = event.target.files;
  if (file) loadCompare({ file });
});

// A replay dropped anywhere on the page loads, not just on the drop box.
const drop = el("drop");
document.addEventListener("dragover", (event) => {
  event.preventDefault();
  drop.classList.add("is-over");
});
document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) drop.classList.remove("is-over");
});
document.addEventListener("drop", (event) => {
  event.preventDefault();
  drop.classList.remove("is-over");
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  // Dropped on the splits tab, a replay is something to compare against.
  const onSplits = !el("editor").hidden && state.run && currentTab === "splits";
  if (onSplits) loadCompare({ file });
  else loadRun({ file });
});

el("manual").addEventListener("click", () => {
  state.run = null;
  state.rows = [
    {
      label: "Split",
      time: 24.195,
      delta: -0.578,
      status: "auto",
      width: null,
    },
    { label: "Split", time: 34.806, delta: -1.28, status: "auto", width: null },
    { label: "Split", time: 65.192, delta: 0.42, status: "auto", width: null },
    {
      label: "Finish",
      time: 97.477,
      delta: -3.167,
      status: "auto",
      width: null,
    },
  ];
  renderRows();
  refreshClip();
  renderRunCard();
  showEditor();
  selectTab("splits");
  renderPresets();
});

const renderRunCard = () => {
  const card = el("run-card");
  if (!state.run) {
    card.innerHTML = `
      <div class="run__title">Typed-in splits</div>
      <div class="run__meta">No replay, so there is no speed or keys. Edit the times under Splits.</div>
      <button class="link" type="button" data-change>Load a replay instead</button>`;
  } else {
    const { meta, timeline, timed } = state.run;
    const zones = timeline.splits.length;
    card.innerHTML = `
      <div class="run__title">${escapeHtml(meta.player)}</div>
      <div class="run__meta">${escapeHtml(meta.map)}${meta.course ? ` · ${escapeHtml(meta.course)}` : ""}${meta.mode ? ` · ${escapeHtml(meta.mode)}` : ""}</div>
      <div class="run__time">${timeline.finalTime !== null ? fmt(timeline.finalTime) : "unfinished"} <span>${meta.teleports} TP · ${zones} split zone${zones === 1 ? "" : "s"}</span></div>
      ${timed ? "" : '<div class="run__warn">This replay has no timer start or end, so the clock counts the whole recording.</div>'}
      <button class="link" type="button" data-change>Load a different run</button>`;
  }
  card.querySelector("[data-change]").addEventListener("click", showStart);
};

const renderCompareCard = () => {
  const card = el("compare-card");
  if (!state.compare) {
    card.hidden = true;
    return;
  }
  const { meta, finalTime } = state.compare;
  card.hidden = false;
  card.innerHTML = `
    <div><strong>${escapeHtml(meta.player)}</strong> · ${finalTime !== null ? fmt(finalTime) : "unfinished"}</div>
    <button class="link" type="button">Remove</button>`;
  card.querySelector("button").addEventListener("click", () => {
    state.compare = null;
    setUrlParam("vs", null);
    rebuildRows();
    refreshClip();
    renderCompareCard();
    draw();
  });
};

// --- splits -----------------------------------------------------------------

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

/** "1:02.345", "62.345", "00:24.195" → seconds. */
const parseTime = (text) => {
  const parts = String(text).trim().split(":").map(Number);
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n))) return NaN;
  return parts.reduce((total, n) => total * 60 + n, 0);
};

const STATUS_LABEL = {
  auto: "Auto",
  fast: "Ahead",
  slow: "Behind",
  gold: "Gold",
  none: "Plain",
};

const renderRows = () => {
  const list = el("splits");
  list.innerHTML = "";
  const hint = el("splits-hint");
  if (!state.run) {
    hint.textContent =
      "Type each split's time and, if you want, how far ahead (−) or behind (+) it was.";
  } else if (state.run.timeline.splits.length === 0) {
    hint.textContent =
      "This map has no split zones, so the finish is the only split. Add more by hand if you like.";
  } else {
    hint.textContent = state.compare
      ? "Times from the replay, deltas against the comparison run. You can change any of them."
      : "Times from the replay's zones. Load a comparison run above to fill in the deltas, or type them.";
  }

  if (state.rows.length === 0) {
    list.innerHTML = '<p class="hint">No splits yet.</p>';
    return;
  }

  state.rows.forEach((row, i) => {
    const item = document.createElement("div");
    item.className = "split";
    item.innerHTML = `
      <span class="split__name">${escapeHtml(row.label)} ${i + 1}</span>
      <input data-k="time" value="${fmt(row.time)}" aria-label="Time" />
      <input data-k="delta" value="${formatSplitDelta(row.delta)}" placeholder="± delta" aria-label="Ahead or behind" />
      <select data-k="status" aria-label="Colour">
        ${Object.entries(STATUS_LABEL)
          .map(([value, label]) => `<option value="${value}">${label}</option>`)
          .join("")}
      </select>
      <button class="icon" type="button" aria-label="Remove split">×</button>`;
    item.querySelector("[data-k=status]").value = row.status;
    item.addEventListener("change", (event) => {
      const { k } = event.target.dataset;
      const value = event.target.value;
      if (k === "time") {
        const t = parseTime(value);
        if (Number.isFinite(t) && t > 0) row.time = t;
        event.target.value = fmt(row.time);
      } else if (k === "delta") {
        const d =
          value.trim() === ""
            ? null
            : Number(value.replace("±", "").replace("−", "-"));
        if (d === null || Number.isFinite(d)) row.delta = d;
        event.target.value = formatSplitDelta(row.delta);
      } else if (k === "status") {
        row.status = value;
      }
      refreshClip();
      draw();
    });
    item.querySelector("button").addEventListener("click", () => {
      state.rows.splice(i, 1);
      renderRows();
      refreshClip();
      draw();
    });
    list.append(item);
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

// --- the clip ---------------------------------------------------------------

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
  const marks = el("marks");
  marks.innerHTML = "";
  for (const split of state.clip.splits) {
    const mark = document.createElement("span");
    mark.style.left = `${(split.at / state.clip.duration) * 100}%`;
    mark.title = `${split.label} · ${fmt(split.time)}`;
    marks.append(mark);
  }
};

// --- preview ----------------------------------------------------------------

const canvas = el("canvas");
const ctx = canvas.getContext("2d");

const BACKGROUND_HINTS = {
  blue: "Remove the blue with a chroma key in your editor.",
  green: "Remove the green with a chroma key in your editor.",
  transparent: "The checkerboard means see-through.",
  dark: "For looking only. Exports use blue or transparency.",
};

const ELEMENT_NAMES = { timer: "Timer", speed: "Speed", keys: "Keys" };

const drawSelection = () => {
  const k = canvas.height / 1080;
  ctx.save();
  if (state.guides) {
    ctx.strokeStyle = "#f472b6";
    ctx.lineWidth = 2 * k;
    ctx.setLineDash([10 * k, 8 * k]);
    if (state.guides.x) {
      ctx.beginPath();
      ctx.moveTo(canvas.width / 2, 0);
      ctx.lineTo(canvas.width / 2, canvas.height);
      ctx.stroke();
    }
    if (state.guides.y) {
      ctx.beginPath();
      ctx.moveTo(0, canvas.height / 2);
      ctx.lineTo(canvas.width, canvas.height / 2);
      ctx.stroke();
    }
  }
  const box = state.boxes[state.selected];
  if (box && !state.playing) {
    const pad = 12 * k;
    ctx.setLineDash([8 * k, 6 * k]);
    ctx.lineWidth = 2 * k;
    ctx.strokeStyle = "#22d3ee";
    ctx.strokeRect(
      box.left - pad,
      box.top - pad,
      box.width + pad * 2,
      box.height + pad * 2,
    );
    ctx.setLineDash([]);
    ctx.font = `600 ${18 * k}px system-ui, sans-serif`;
    const label = ELEMENT_NAMES[state.selected];
    const w = ctx.measureText(label).width + 14 * k;
    ctx.fillStyle = "#22d3ee";
    ctx.fillRect(box.left - pad, box.top - pad - 26 * k, w, 26 * k);
    ctx.fillStyle = "#04111a";
    ctx.textBaseline = "middle";
    ctx.fillText(label, box.left - pad + 7 * k, box.top - pad - 13 * k);
    // Corner handles: drag one to make the element bigger or smaller.
    const size = 16 * k;
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#22d3ee";
    ctx.lineWidth = 2 * k;
    for (const corner of selectionCorners(box)) {
      ctx.fillRect(corner.x - size / 2, corner.y - size / 2, size, size);
      ctx.strokeRect(corner.x - size / 2, corner.y - size / 2, size, size);
    }
  }
  ctx.restore();
};

const selectionCorners = (box) => {
  const pad = 12 * (canvas.height / 1080);
  const left = box.left - pad;
  const right = box.left + box.width + pad;
  const top = box.top - pad;
  const bottom = box.top + box.height + pad;
  return [
    { x: left, y: top, cursor: "nwse-resize" },
    { x: right, y: top, cursor: "nesw-resize" },
    { x: left, y: bottom, cursor: "nesw-resize" },
    { x: right, y: bottom, cursor: "nwse-resize" },
  ];
};

/** The corner handle under the pointer, if the selected element shows any. */
const handleAt = (point) => {
  const box = state.boxes[state.selected];
  if (!box || state.playing) return null;
  // Generous: the preview is drawn at about half size, so a handle is small.
  const reach = 26 * (canvas.height / 1080);
  return (
    selectionCorners(box).find(
      (corner) =>
        Math.abs(point.x - corner.x) <= reach &&
        Math.abs(point.y - corner.y) <= reach,
    ) ?? null
  );
};

const SIZE_LIMITS = { min: 10, max: 200 };

const resizeSelected = (size) => {
  const s = settings[state.selected];
  s.size = Math.round(
    Math.min(SIZE_LIMITS.max, Math.max(SIZE_LIMITS.min, size)),
  );
};

function draw() {
  if (!state.clip || el("editor").hidden) return;
  const [width, height] = RESOLUTIONS[1080];
  if (canvas.width !== width) {
    canvas.width = width;
    canvas.height = height;
  }
  el("stage").dataset.background = settings.background;
  state.boxes = drawFrame(ctx, state.clip, drawSettings(), state.position);
  drawSelection();
  el("scrub").value = String(state.position);
  el("clock").textContent = fmt(
    Math.max(0, state.position - state.clip.preRoll),
  );
}

let lastFrame = 0;
const loop = (now) => {
  if (!state.playing) return;
  state.position += (now - lastFrame) / 1000;
  lastFrame = now;
  if (state.position >= state.clip.duration) {
    state.position = state.clip.duration;
    setPlaying(false);
  }
  draw();
  if (state.playing) requestAnimationFrame(loop);
};

function setPlaying(on) {
  state.playing = on;
  el("play").textContent = on ? "❚❚" : "▶";
  el("play").setAttribute("aria-label", on ? "Pause" : "Play");
  if (on) {
    if (state.position >= state.clip.duration - 1e-3) state.position = 0;
    lastFrame = performance.now();
    requestAnimationFrame(loop);
  } else {
    draw();
  }
}

el("play").addEventListener("click", () => setPlaying(!state.playing));
el("scrub").addEventListener("input", () => {
  state.position = Number(el("scrub").value);
  draw();
});

const step = (direction) => {
  setPlaying(false);
  const rate = state.clip.timeline?.tickRate ?? 64;
  state.position = Math.min(
    Math.max(state.position + direction / rate, 0),
    state.clip.duration,
  );
  draw();
};

// Clicking selects, dragging moves, and the centre lines snap.
let drag = null;
const canvasPoint = (event) => {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * canvas.width,
    y: ((event.clientY - rect.top) / rect.height) * canvas.height,
  };
};
const hitTest = (point) => {
  const pad = 14;
  return Object.entries(state.boxes).find(
    ([, box]) =>
      point.x >= box.left - pad &&
      point.x <= box.left + box.width + pad &&
      point.y >= box.top - pad &&
      point.y <= box.top + box.height + pad,
  )?.[0];
};
canvas.addEventListener("pointerdown", (event) => {
  const point = canvasPoint(event);
  const handle = handleAt(point);
  if (handle) {
    // Resizing scales around the element's centre, which is also the point its
    // position is stored as, so the element grows in place.
    const box = state.boxes[state.selected];
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    drag = {
      resize: true,
      key: state.selected,
      cx,
      cy,
      startDistance: Math.max(1, Math.hypot(point.x - cx, point.y - cy)),
      startSize: settings[state.selected].size,
    };
    canvas.setPointerCapture(event.pointerId);
    return;
  }
  const key = hitTest(point);
  if (!key) return;
  select(key);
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
    canvas.style.cursor =
      handleAt(point)?.cursor ?? (hitTest(point) ? "move" : "");
    return;
  }
  if (drag.resize) {
    const distance = Math.hypot(point.x - drag.cx, point.y - drag.cy);
    resizeSelected((drag.startSize * distance) / drag.startDistance);
    draw();
    return;
  }
  const SNAP = 1.2;
  let x = ((point.x - drag.dx) / canvas.width) * 100;
  let y = ((point.y - drag.dy) / canvas.height) * 100;
  const guides = { x: Math.abs(x - 50) < SNAP, y: Math.abs(y - 50) < SNAP };
  if (guides.x) x = 50;
  if (guides.y) y = 50;
  state.guides = guides;
  settings[drag.key].x = Math.round(Math.min(100, Math.max(0, x)) * 10) / 10;
  settings[drag.key].y = Math.round(Math.min(100, Math.max(0, y)) * 10) / 10;
  draw();
});
const endDrag = () => {
  if (!drag) return;
  drag = null;
  state.guides = null;
  save();
  draw();
  // The size slider and position readouts follow what the mouse did.
  renderElementEdit();
};
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);

const refreshBackground = segmented(
  el("background"),
  { blue: "Blue", green: "Green", transparent: "Transparent", dark: "Dark" },
  () => settings.background,
  (value) => {
    settings.background = value;
    el("bg-hint").textContent = BACKGROUND_HINTS[value];
    changed();
    renderPresets();
  },
);
el("bg-hint").textContent = BACKGROUND_HINTS[settings.background];

// --- the look tab -----------------------------------------------------------

let currentTab = "look";
const selectTab = (tab) => {
  currentTab = tab;
  for (const button of document.querySelectorAll("[data-tab]")) {
    button.setAttribute("aria-selected", String(button.dataset.tab === tab));
  }
  for (const panel of document.querySelectorAll("[data-panel]")) {
    panel.hidden = panel.dataset.panel !== tab;
  }
};
for (const button of document.querySelectorAll("[data-tab]")) {
  button.addEventListener("click", () => selectTab(button.dataset.tab));
}

/** Little previews of each preset, drawn with the real renderer. */
const renderPresets = () => {
  const root = el("presets");
  root.innerHTML = "";
  for (const preset of PRESETS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "preset";
    const thumb = document.createElement("canvas");
    thumb.width = 480;
    thumb.height = 270;
    const look = withPreset(settings, preset);
    if (state.clip) {
      // Just after a split, so the split time and its colour show too.
      const split =
        state.clip.splits[Math.min(1, state.clip.splits.length - 1)];
      const at = split ? split.at + 0.6 : state.clip.duration / 2;
      drawFrame(thumb.getContext("2d"), state.clip, drawSettings(look), at);
    }
    const name = document.createElement("strong");
    name.textContent = preset.name;
    const description = document.createElement("span");
    description.textContent = preset.description;
    button.append(thumb, name, description);
    button.addEventListener("click", () => {
      settings = withPreset(settings, preset);
      save();
      refreshClip();
      renderControls();
      setFont(settings.fontFamily);
    });
    root.append(button);
  }
};

const renderElements = () => {
  const root = el("elements");
  root.innerHTML = "";
  for (const key of ["timer", "speed", "keys"]) {
    const row = document.createElement("div");
    row.className = "element";
    row.classList.toggle("is-on", state.selected === key);
    const needsRun = key !== "timer" && !state.run;
    const name = document.createElement("button");
    name.type = "button";
    name.className = "element__name";
    name.innerHTML = `${ELEMENT_NAMES[key]}${needsRun ? " <small>needs a replay</small>" : ""}`;
    name.addEventListener("click", () => select(key));
    const show = toggle(
      () => settings[key].show,
      (on) => {
        settings[key].show = on;
        changed();
      },
    );
    show.setAttribute("aria-label", `Show ${ELEMENT_NAMES[key]}`);
    row.append(name, show);
    root.append(row);
  }
};

function select(key) {
  state.selected = key;
  renderElements();
  renderElementEdit();
  draw();
}

const centreButtons = (key) => {
  const wrap = document.createElement("span");
  wrap.className = "buttons";
  for (const [label, axis] of [
    ["Centre left–right", "x"],
    ["Centre up–down", "y"],
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn--small";
    button.textContent = label;
    button.addEventListener("click", () => {
      settings[key][axis] = 50;
      changed();
    });
    wrap.append(button);
  }
  return wrap;
};

/** The controls for the selected element: the common ones, then "More". */
const renderElementEdit = () => {
  const root = el("element-edit");
  root.innerHTML = "";
  const key = state.selected;
  const s = settings[key];
  const set =
    (prop, { clip = false } = {}) =>
    (value) => {
      s[prop] = value;
      changed({ clip });
    };
  const get = (prop) => () => s[prop];

  field(root, "Size", slider(get("size"), set("size"), { min: 10, max: 200 }));
  field(root, "Colour", colour(get("color"), set("color")));
  field(root, "Position", centreButtons(key));

  const more = document.createElement("details");
  more.className = "more";
  more.innerHTML = "<summary>More options</summary>";

  if (key === "timer") {
    const align = document.createElement("div");
    segmented(
      align,
      { left: "Left", center: "Centre", right: "Right" },
      get("align"),
      set("align"),
    );
    field(root, "Line up", align);
    field(root, "Milliseconds", toggle(get("ms"), set("ms")));
    field(root, "Progress bars", toggle(get("bars"), set("bars")));
    field(root, "Show each split", toggle(get("flash"), set("flash")));
    field(
      more,
      "Split shows for",
      numberInput(get("hold"), set("hold"), { min: 0.2, max: 30, step: 0.1 }),
    );
    field(
      more,
      "Split text size",
      slider(
        () => Math.round(s.flashScale * 100),
        (v) => set("flashScale")(v / 100),
        { min: 20, max: 150, unit: "%" },
      ),
    );
    field(
      more,
      "Bar width",
      slider(get("barWidth"), set("barWidth"), { min: 2, max: 120 }),
    );
    field(
      more,
      "Bar height",
      slider(get("barHeight"), set("barHeight"), { min: 1, max: 40 }),
    );
    field(
      more,
      "Bar gap",
      slider(get("barGap"), set("barGap"), { min: 0, max: 40 }),
    );
    const c = settings.colors;
    field(
      more,
      "Ahead colour",
      colour(
        () => c.fast,
        (v) => ((c.fast = v), changed()),
      ),
    );
    field(
      more,
      "Behind colour",
      colour(
        () => c.slow,
        (v) => ((c.slow = v), changed()),
      ),
    );
    field(
      more,
      "Gold colour",
      colour(
        () => c.gold,
        (v) => ((c.gold = v), changed()),
      ),
    );
  } else if (key === "speed") {
    field(root, "Takeoff speed", toggle(get("prespeed"), set("prespeed")));
  } else {
    const style = document.createElement("div");
    segmented(
      style,
      { kz: "Letters", boxes: "Boxes" },
      get("style"),
      (value) => {
        set("style")(value);
        renderElementEdit();
      },
    );
    field(root, "Style", style);
    field(
      root,
      "Released keys",
      slider(
        () => Math.round(s.dim * 100),
        (v) => set("dim")(v / 100),
        { min: 0, max: 100, unit: "%" },
      ),
    );
    if (s.style === "boxes") {
      field(more, "Box colour", colour(get("boxColor"), set("boxColor")));
      field(
        more,
        "Pressed letter",
        colour(get("heldTextColor"), set("heldTextColor")),
      );
    }
  }

  field(
    more,
    "Left–right",
    slider(get("x"), set("x"), { min: 0, max: 100, step: 0.5, unit: "%" }),
  );
  field(
    more,
    "Up–down",
    slider(get("y"), set("y"), { min: 0, max: 100, step: 0.5, unit: "%" }),
  );
  root.append(more);
};

// --- text -------------------------------------------------------------------

const COMMON_FONTS = [
  "Arial",
  "Bahnschrift",
  "Consolas",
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

let fontUploads = 0;

const setFont = async (name) => {
  settings.fontFamily = name;
  save();
  // Canvas text falls back silently while a font is still loading, so wait for
  // it before drawing, or the first frames come out in the wrong face.
  try {
    await document.fonts.load(
      `${settings.fontStyle === "italic" ? "italic " : ""}${settings.fontWeight} 40px ${cssFamily(name)}`,
    );
  } catch {
    // An unknown family is not an error, it just falls back.
  }
  draw();
  renderPresets();
};

const BUNDLED = new Set(FONT_STYLES.map((style) => style.family));

const renderFontControls = () => {
  const root = el("font-controls");
  root.innerHTML = "";

  // The bundled styles, each written in its own face so the choice is visual.
  const grid = document.createElement("div");
  grid.className = "fonts";
  for (const style of FONT_STYLES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "font";
    button.classList.toggle("is-on", settings.fontFamily === style.family);
    const sample = document.createElement("span");
    sample.className = "font__sample";
    sample.textContent = "01:24.195";
    sample.style.fontFamily = cssFamily(style.family);
    sample.style.fontWeight = settings.fontWeight;
    sample.style.fontStyle = settings.fontStyle;
    const name = document.createElement("span");
    name.className = "font__name";
    name.textContent = style.label;
    button.append(sample, name);
    button.addEventListener("click", async () => {
      await setFont(style.family);
      renderFontControls();
    });
    grid.append(button);
  }
  root.append(grid);

  const select = document.createElement("select");
  const fill = (names) => {
    select.innerHTML = "";
    select.append(new Option("Choose…", "__none"));
    const all = [
      ...new Set(
        [...names, settings.fontFamily].filter(
          (name) => name && !BUNDLED.has(name),
        ),
      ),
    ];
    for (const name of all.sort((a, b) => a.localeCompare(b))) {
      select.append(
        new Option(
          name.startsWith("Uploaded")
            ? name.replace(/^Uploaded \d+ /, "")
            : name,
          name,
        ),
      );
    }
    select.append(new Option("Find fonts on this computer…", "__scan"));
    select.append(new Option("Upload a font file…", "__upload"));
    select.value = BUNDLED.has(settings.fontFamily)
      ? "__none"
      : settings.fontFamily;
  };
  fill(COMMON_FONTS);

  const file = document.createElement("input");
  file.type = "file";
  file.accept = ".ttf,.otf,.woff,.woff2";
  file.hidden = true;
  file.addEventListener("change", async () => {
    const [chosen] = file.files;
    if (!chosen) return;
    // A fresh family per upload, so a second file never reuses the first face.
    const family = `Uploaded ${++fontUploads} ${chosen.name.replace(/\.\w+$/, "")}`;
    try {
      const face = new FontFace(family, await chosen.arrayBuffer());
      await face.load();
      document.fonts.add(face);
      await setFont(family);
      renderFontControls();
    } catch {
      select.value = settings.fontFamily;
      alertFont(`Couldn't read ${chosen.name} as a font.`);
    }
  });

  select.addEventListener("change", async () => {
    if (select.value === "__upload") {
      fill(COMMON_FONTS);
      file.click();
    } else if (select.value === "__scan") {
      fill(COMMON_FONTS);
      if (typeof window.queryLocalFonts !== "function") {
        alertFont(
          "This browser can't list fonts. Use Chrome or Edge, or upload a font file.",
        );
        return;
      }
      try {
        const fonts = await window.queryLocalFonts();
        fill([...COMMON_FONTS, ...fonts.map((font) => font.family)]);
        alertFont(`Found ${new Set(fonts.map((f) => f.family)).size} fonts.`);
      } catch {
        alertFont("The browser didn't allow it.");
      }
    } else if (select.value !== "__none") {
      await setFont(select.value);
      renderFontControls();
    }
  });
  field(root, "Your own font", select, { full: true });
  root.append(file);

  const note = document.createElement("p");
  note.className = "hint";
  note.id = "font-note";
  root.append(note);
  const alertFont = (text) => (note.textContent = text);
  if (settings.fontFamily.startsWith("Uploaded")) {
    alertFont("Uploaded fonts are forgotten when the page reloads.");
  }

  const weight = document.createElement("div");
  segmented(
    weight,
    { 400: "Regular", 700: "Bold", 900: "Black" },
    () => settings.fontWeight,
    (value) => {
      settings.fontWeight = Number(value);
      // Another weight or slant is another file to fetch before drawing.
      setFont(settings.fontFamily);
      renderFontControls();
    },
  );
  field(root, "Weight", weight);

  const slant = document.createElement("div");
  segmented(
    slant,
    { normal: "Upright", italic: "Italic" },
    () => settings.fontStyle,
    (value) => {
      settings.fontStyle = value;
      // Another weight or slant is another file to fetch before drawing.
      setFont(settings.fontFamily);
      renderFontControls();
    },
  );
  field(root, "Style", slant);

  const edge = document.createElement("div");
  segmented(
    edge,
    { none: "None", soft: "Shadow", outline: "Outline" },
    () => settings.shadow,
    (value) => {
      settings.shadow = value;
      // Another weight or slant is another file to fetch before drawing.
      setFont(settings.fontFamily);
      renderFontControls();
    },
  );
  field(root, "Edge", edge);
  if (settings.shadow === "outline") {
    field(
      root,
      "Outline",
      slider(
        () => settings.outlineWidth,
        (v) => ((settings.outlineWidth = v), changed()),
        { min: 1, max: 12, step: 0.5 },
      ),
    );
    field(
      root,
      "Outline colour",
      colour(
        () => settings.outlineColor,
        (v) => ((settings.outlineColor = v), changed()),
      ),
    );
  }
  field(
    root,
    "Even-width digits",
    toggle(
      () => settings.tabular,
      (on) => ((settings.tabular = on), changed()),
    ),
  );
};

const renderControls = () => {
  renderElements();
  renderElementEdit();
  renderFontControls();
  refreshBackground();
};

// --- export -----------------------------------------------------------------

const TARGETS = {
  png: {
    title: "Premiere Pro, After Effects, Vegas",
    detail: "See-through image sequence. Imports as one clip.",
  },
  webm: {
    title: "DaVinci Resolve, OBS, Kdenlive",
    detail: "See-through WebM video.",
  },
  mp4: {
    title: "Anything else (CapCut, Shotcut…)",
    detail: "MP4 on a blue or green screen that you key out.",
  },
  live: {
    title: "Record it live with OBS",
    detail: "Plays full screen in real time for screen capture.",
  },
};

let target = localStorage.getItem("kz-hud-target") ?? "png";
if (!TARGETS[target]) target = "png";

const dialog = el("export");

const exportSummary = () => {
  const [width, height] = RESOLUTIONS[settings.resolution];
  const fps = settings.fps;
  const frames = Math.ceil(state.clip.duration * fps);
  const startFrame = Math.round(state.clip.preRoll * fps);
  const parts =
    target === "live"
      ? [`${fmt(state.clip.duration)} long`]
      : [
          `${width}×${height}`,
          `${fps} fps`,
          `${fmt(state.clip.duration)} long`,
          `${frames.toLocaleString()} frames`,
        ];
  el("export-summary").innerHTML = `
    ${parts.join(" · ")}<br />
    The timer starts <strong>${fmt(state.clip.preRoll)}</strong> in${target === "live" ? "" : ` (frame ${startFrame})`}.
    Line that up with the moment the timer starts in your gameplay.`;
  el("start-export").textContent =
    target === "live" ? "Start full screen" : "Export";
};

const renderExportSetup = () => {
  const root = el("targets");
  root.innerHTML = "";
  for (const [key, info] of Object.entries(TARGETS)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "choice";
    button.classList.toggle("is-on", key === target);
    button.innerHTML = `<strong>${info.title}</strong><span>${info.detail}</span>`;
    button.addEventListener("click", () => {
      target = key;
      localStorage.setItem("kz-hud-target", key);
      renderExportSetup();
    });
    root.append(button);
  }
  segmented(
    el("resolution"),
    { 1080: "1080p", 1440: "1440p", 2160: "4K" },
    () => settings.resolution,
    (value) => {
      settings.resolution = value;
      save();
      exportSummary();
    },
  );
  segmented(
    el("fps"),
    { 30: "30", 60: "60", 120: "120", 144: "144", 240: "240" },
    () => settings.fps,
    (value) => {
      settings.fps = Number(value);
      save();
      exportSummary();
    },
  );
  el("resolution").closest(".pair").hidden = target === "live";
  el("pre-roll").value = settings.preRoll;
  el("post-roll").value = settings.postRoll;
  exportSummary();
};

for (const [id, key] of [
  ["pre-roll", "preRoll"],
  ["post-roll", "postRoll"],
]) {
  el(id).addEventListener("change", () => {
    const n = Number(el(id).value);
    settings[key] = Number.isFinite(n)
      ? Math.min(5, Math.max(0, n))
      : DEFAULTS[key];
    el(id).value = settings[key];
    save();
    refreshClip();
    draw();
    exportSummary();
  });
}

const exportView = (view) => {
  el("export-setup").hidden = view !== "setup";
  el("export-running").hidden = view !== "running";
  el("export-done").hidden = view !== "done";
};

el("open-export").addEventListener("click", () => {
  setPlaying(false);
  exportView("setup");
  renderExportSetup();
  setStep("export");
  dialog.showModal();
});
const closeExport = () => {
  if (state.exporting) return;
  dialog.close();
};
el("close-export").addEventListener("click", closeExport);
el("finish-export").addEventListener("click", closeExport);
dialog.addEventListener("close", () => setStep("style"));
dialog.addEventListener("cancel", (event) => {
  if (state.exporting) event.preventDefault();
});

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
  const parts = meta ? [meta.map, meta.course, meta.player] : ["splits"];
  return `hud_${parts
    .filter(Boolean)
    .join("_")
    .replace(/[^\w.-]+/g, "-")}_${settings.fps}fps`;
};

const HOWTO = {
  png: (fps) => `
    <ol>
      <li>Unzip it if it came as a zip.</li>
      <li>Premiere: File › Import, pick the first image, tick <em>Image Sequence</em>.
          After Effects: the same, with <em>PNG Sequence</em> ticked.</li>
      <li>If the clip plays at the wrong speed, set its frame rate to ${fps} (Premiere: Modify › Interpret Footage).</li>
      <li>Put it on the track above your gameplay.</li>
    </ol>`,
  webm: () => `
    <ol>
      <li>Drop the file on the track above your gameplay. The see-through parts stay see-through.</li>
    </ol>`,
  mp4: () => `
    <ol>
      <li>Put the video on the track above your gameplay.</li>
      <li>Add a chroma key effect to it and pick the ${settings.background === "green" ? "green" : "blue"} (Ultra Key in Premiere, Chroma key in CapCut).</li>
    </ol>`,
};

el("start-export").addEventListener("click", async () => {
  if (target === "live") {
    dialog.close();
    startCapture();
    return;
  }
  const [width, height] = RESOLUTIONS[settings.resolution];
  const fps = settings.fps;
  const controller = new AbortController();
  state.exporting = controller;
  exportView("running");
  el("export-bar").style.width = "0%";
  el("export-eta").textContent = "";
  const started = performance.now();
  const onProgress = (fraction) => {
    el("export-bar").style.width = `${(fraction * 100).toFixed(1)}%`;
    const elapsed = (performance.now() - started) / 1000;
    if (fraction > 0.02 && elapsed > 2) {
      const left = Math.round((elapsed / fraction) * (1 - fraction));
      el("export-eta").textContent =
        left > 90
          ? `About ${Math.round(left / 60)} minutes left`
          : `About ${left} seconds left`;
    }
  };
  const look = drawSettings();
  const common = {
    clip: state.clip,
    width,
    height,
    fps,
    signal: controller.signal,
    onProgress,
  };
  try {
    await document.fonts.ready;
    let result;
    if (target === "png") {
      let directory = null;
      if (typeof window.showDirectoryPicker === "function") {
        el("export-phase").textContent = "Pick an empty folder for the frames…";
        directory = await window.showDirectoryPicker({ mode: "readwrite" });
      }
      el("export-phase").textContent = directory
        ? "Writing frames to the folder…"
        : "Rendering frames…";
      const zip = await exportPngSequence({
        ...common,
        settings: { ...look, background: "transparent" },
        directory,
      });
      if (zip) download(zip, `${fileStem()}.zip`);
      result = directory
        ? `Saved ${Math.ceil(state.clip.duration * fps).toLocaleString()} frames to the folder you picked.`
        : `Downloaded ${fileStem()}.zip.`;
    } else {
      const alpha = target === "webm";
      const background = alpha
        ? "transparent"
        : settings.background === "green"
          ? "green"
          : "blue";
      el("export-phase").textContent = "Encoding the video…";
      const { blob, extension } = await exportVideo({
        ...common,
        settings: { ...look, background },
        alpha,
      });
      download(blob, `${fileStem()}.${extension}`);
      result = `Downloaded ${fileStem()}.${extension} (${(blob.size / 1e6).toFixed(1)} MB).`;
    }
    el("export-result").textContent = result;
    el("export-howto").innerHTML =
      HOWTO[target](fps) +
      (state.clip.preRoll > 0
        ? `<p>Then slide it so frame ${Math.round(state.clip.preRoll * fps)} (${fmt(state.clip.preRoll)} in) sits where the timer starts in your gameplay.</p>`
        : "<p>Then line its first frame up with the moment the timer starts in your gameplay.</p>");
    exportView("done");
  } catch (error) {
    exportView("setup");
    el("export-summary").innerHTML =
      controller.signal.aborted || error.name === "AbortError"
        ? "Export cancelled."
        : `<span class="bad">Export failed: ${escapeHtml(error.message)}.</span>`;
  } finally {
    state.exporting = null;
  }
});
el("cancel-export").addEventListener("click", () => state.exporting?.abort());

// --- live capture -----------------------------------------------------------

const capture = {
  canvas: el("capture-canvas"),
  playing: false,
  position: 0,
  last: 0,
};

const captureSettings = () => ({
  ...drawSettings(),
  // OBS can key a colour but a browser window has no alpha.
  background: settings.background === "green" ? "green" : "blue",
});

const drawCapture = () => {
  const [width, height] = RESOLUTIONS[settings.resolution];
  if (capture.canvas.width !== width) {
    capture.canvas.width = width;
    capture.canvas.height = height;
  }
  drawFrame(
    capture.canvas.getContext("2d"),
    state.clip,
    captureSettings(),
    capture.position,
  );
};

const captureLoop = (now) => {
  if (!capture.playing) return;
  capture.position = Math.min(
    capture.position + (now - capture.last) / 1000,
    state.clip.duration,
  );
  capture.last = now;
  drawCapture();
  if (capture.position >= state.clip.duration) capture.playing = false;
  else requestAnimationFrame(captureLoop);
};

const startCapture = () => {
  el("capture").hidden = false;
  capture.position = 0;
  capture.playing = false;
  el("capture-hint").hidden = false;
  drawCapture();
  document.documentElement.requestFullscreen?.().catch(() => {});
};

const stopCapture = () => {
  capture.playing = false;
  el("capture").hidden = true;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
};

document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && !el("capture").hidden) stopCapture();
});

// A face that finishes downloading after a frame was drawn would otherwise stay
// in the fallback until the next change.
document.fonts.addEventListener("loadingdone", () => {
  draw();
  renderPresets();
});

// --- keyboard ---------------------------------------------------------------

document.addEventListener("keydown", (event) => {
  if (event.target.closest("input, select, textarea") || dialog.open) return;
  if (!el("capture").hidden) {
    if (event.key === " ") {
      event.preventDefault();
      capture.playing = !capture.playing;
      el("capture-hint").hidden = true;
      if (capture.playing) {
        if (capture.position >= state.clip.duration) capture.position = 0;
        capture.last = performance.now();
        requestAnimationFrame(captureLoop);
      }
    } else if (event.key === "r" || event.key === "R") {
      capture.position = 0;
      drawCapture();
    } else if (event.key === "Escape") {
      stopCapture();
    }
    return;
  }
  if (el("editor").hidden) return;
  if (event.key === " ") {
    event.preventDefault();
    setPlaying(!state.playing);
  } else if (event.key === "ArrowRight") step(1);
  else if (event.key === "ArrowLeft") step(-1);
  else if (event.key === "+" || event.key === "=" || event.key === "-") {
    const s = settings[state.selected];
    resizeSelected(s.size * (event.key === "-" ? 1 / 1.08 : 1.08));
    save();
    draw();
    renderElementEdit();
  }
});

// --- start ------------------------------------------------------------------

setStep("load");
renderControls();

const params = new URLSearchParams(location.search);
if (params.get("id")) {
  el("record-id").value = params.get("id");
  await loadRun({ id: params.get("id") });
  if (params.get("vs") && state.run) {
    el("compare-id").value = params.get("vs");
    await loadCompare({ id: params.get("vs") });
  }
}
if (settings.fontFamily && !settings.fontFamily.startsWith("Uploaded")) {
  await setFont(settings.fontFamily);
} else if (settings.fontFamily) {
  settings.fontFamily = "";
  save();
  renderFontControls();
}

// Test hook: lets the browser check drive the page with a run built in memory,
// since CI has no network to fetch a real replay.
window.__hud = {
  state,
  get settings() {
    return settings;
  },
  refreshClip,
  draw,
  rebuildRows,
  renderRows,
  renderRunCard,
  renderPresets,
  showEditor,
};
