// The overlay's look: defaults, ready-made presets, and remembering the last one.

const STORAGE_KEY = "kz-hud-settings-v2";

export const DEFAULTS = {
  background: "blue",
  resolution: "1080",
  fps: 60,
  preRoll: 1,
  postRoll: 2,
  fontFamily: "",
  fontWeight: 700,
  fontStyle: "normal",
  tabular: true,
  shadow: "soft",
  outlineWidth: 3,
  outlineColor: "#000000",
  colors: { fast: "#34d399", slow: "#f43f5e", gold: "#facc15" },
  timer: {
    show: true,
    x: 50,
    y: 9,
    size: 44,
    color: "#ffffff",
    align: "center",
    ms: true,
    bars: true,
    barWidth: 18,
    barHeight: 6,
    barGap: 4,
    flash: true,
    flashScale: 0.55,
    hold: 3,
  },
  speed: {
    show: true,
    x: 50,
    y: 77,
    size: 44,
    color: "#ffffff",
    prespeed: true,
  },
  keys: {
    show: true,
    x: 50,
    y: 88,
    size: 32,
    color: "#ffffff",
    style: "kz",
    dim: 0.35,
    boxColor: "#000000",
    heldTextColor: "#000000",
  },
};

/**
 * Starting points. Each only says what differs from the defaults, and none of
 * them touches the font, the background or the export settings: picking a look
 * should not undo choices made somewhere else.
 */
export const PRESETS = [
  {
    id: "clean",
    name: "Clean",
    description: "Timer on top, speed and keys low in the middle.",
    settings: {},
  },
  {
    id: "speedrun",
    name: "Speedrun",
    description: "Big split timer bottom right, small speed and keys.",
    settings: {
      timer: {
        x: 86,
        y: 86,
        size: 64,
        align: "right",
        barWidth: 26,
        barHeight: 7,
      },
      speed: { x: 50, y: 88, size: 34, prespeed: false },
      keys: { x: 50, y: 95, size: 22 },
    },
  },
  {
    id: "classic",
    name: "KZ classic",
    description: "The in-game look: speed and keys centre screen.",
    settings: {
      shadow: "outline",
      outlineWidth: 2,
      timer: { x: 12, y: 8, size: 34, align: "left", bars: false },
      speed: { x: 50, y: 64, size: 36 },
      keys: { x: 50, y: 74, size: 28 },
    },
  },
  {
    id: "bold",
    name: "Bold",
    description: "Large and outlined, readable on a phone.",
    settings: {
      shadow: "outline",
      outlineWidth: 5,
      fontWeight: 900,
      timer: { y: 10, size: 72, barWidth: 30, barHeight: 9, barGap: 6 },
      speed: { y: 74, size: 72 },
      keys: { y: 88, size: 44, style: "boxes", dim: 0.3 },
    },
  },
];

const isObject = (value) => value && typeof value === "object";

/** `base` with every key `over` has of the same type taken from `over`. */
export const merge = (base, over) => {
  const out = structuredClone(base);
  if (!isObject(over)) return out;
  for (const [key, value] of Object.entries(base)) {
    if (isObject(value)) out[key] = merge(value, over[key]);
    else if (typeof over[key] === typeof value) out[key] = over[key];
  }
  return out;
};

export const loadSettings = () => {
  try {
    return merge(DEFAULTS, JSON.parse(localStorage.getItem(STORAGE_KEY)));
  } catch {
    return structuredClone(DEFAULTS);
  }
};

export const saveSettings = (settings) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private mode: the settings just do not outlive the tab.
  }
};

/** The settings with a preset applied, keeping what presets never change. */
export const withPreset = (settings, preset) => {
  const next = merge(DEFAULTS, preset.settings);
  for (const key of [
    "background",
    "resolution",
    "fps",
    "preRoll",
    "postRoll",
    "fontFamily",
    "fontStyle",
  ]) {
    next[key] = settings[key];
  }
  // A preset never shows an element the creator switched off.
  for (const key of ["timer", "speed", "keys"])
    next[key].show = settings[key].show;
  return next;
};
