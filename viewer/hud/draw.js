// Drawing the overlay onto a canvas.
//
// One function draws one frame, and both the live preview and every export call
// it, so what the creator lines up in the browser is what lands in the file. All
// sizes are given for a 1080p frame and scaled by the canvas height, so switching
// the export to 4K changes the sharpness and nothing else.

import { HUD_KEY } from "../../src/hudTimeline.js";

/** Chroma key colours: pure primaries, the easiest thing for a keyer to pull. */
export const BACKGROUNDS = {
  blue: "#0000ff",
  green: "#00ff00",
  transparent: null,
  dark: "#10151f",
};

/** `00:24.195`, or `1:02:03.456` for anything past an hour. */
export const formatClock = (seconds, { ms = true } = {}) => {
  const total = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor(total / 60_000) % 60;
  const secs = Math.floor(total / 1000) % 60;
  const millis = total % 1000;
  const mmss = `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return {
    whole: hours > 0 ? `${hours}:${mmss}` : mmss,
    fraction: ms ? `.${String(millis).padStart(3, "0")}` : "",
  };
};

export const formatSplitDelta = (delta) =>
  delta === null || !Number.isFinite(delta)
    ? ""
    : `${delta > 0 ? "+" : delta < 0 ? "-" : "±"}${Math.abs(delta).toFixed(3)}`;

/** The colour a finished split is drawn in. */
export const splitColour = (split, settings) => {
  const status =
    split.status === "auto"
      ? split.delta === null || !Number.isFinite(split.delta)
        ? "none"
        : split.delta <= 0
          ? "fast"
          : "slow"
      : split.status;
  return settings.colors[status] ?? settings.timer.color;
};

/**
 * The state of the overlay at one moment of the clip.
 *
 * `clip` is what main.js builds from the loaded replay (or the typed-in splits):
 * a timer that maps clip seconds to run time, the live values, and the splits
 * with the clip second each one fires at.
 */
export const sampleClip = (clip, seconds) => {
  const { timeline } = clip;
  let timer;
  let speed = null;
  let prespeed = null;
  let keys = 0;
  if (timeline) {
    const position = Math.min(
      Math.max(clip.firstTick + seconds * timeline.tickRate, 0),
      timeline.count - 1,
    );
    const i = Math.floor(position);
    const j = Math.min(i + 1, timeline.count - 1);
    const f = position - i;
    // The clock and the speed are smooth between ticks, so a 120 or 240 fps
    // export does not show every value twice. Keys are on or off.
    timer = timeline.timer[i] + (timeline.timer[j] - timeline.timer[i]) * f;
    speed = timeline.speed[i] + (timeline.speed[j] - timeline.speed[i]) * f;
    prespeed = Number.isNaN(timeline.prespeed[i]) ? null : timeline.prespeed[i];
    keys = timeline.keys[Math.round(position)];
  } else {
    timer = Math.min(Math.max(seconds - clip.preRoll, 0), clip.endTime);
  }

  let done = 0;
  while (done < clip.splits.length && clip.splits[done].at <= seconds) done++;
  return { timer, speed, prespeed, keys, done };
};

const font = (settings, size, weight = settings.fontWeight) =>
  `${settings.fontStyle === "italic" ? "italic " : ""}${weight} ${size}px ${settings.fontFamily}`;

const applyShadow = (ctx, settings, k) => {
  if (settings.shadow === "soft") {
    ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
    ctx.shadowBlur = 6 * k;
    ctx.shadowOffsetY = 2 * k;
  } else {
    ctx.shadowColor = "transparent";
  }
};

const digitWidths = new Map();

/** The widest digit in the current font, so every digit can get that much room. */
const digitWidth = (ctx) => {
  let width = digitWidths.get(ctx.font);
  if (width === undefined) {
    width = 0;
    for (let d = 0; d <= 9; d++) {
      width = Math.max(width, ctx.measureText(String(d)).width);
    }
    digitWidths.set(ctx.font, width);
  }
  return width;
};

const isDigit = (char) => char >= "0" && char <= "9";

/**
 * How wide a number is drawn. With fixed-width digits on, a running clock keeps
 * the same width every frame, so a centred timer does not shiver as it counts.
 * Canvas has no tabular-nums switch, hence the cells.
 */
const measure = (ctx, settings, value) => {
  if (!settings.tabular) return ctx.measureText(value).width;
  const cell = digitWidth(ctx);
  let width = 0;
  for (const char of value) {
    width += isDigit(char) ? cell : ctx.measureText(char).width;
  }
  return width;
};

const stroke = (ctx, settings, k, value, x, y) => {
  if (settings.shadow !== "outline" || settings.outlineWidth <= 0) return;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineWidth = settings.outlineWidth * k;
  ctx.strokeStyle = settings.outlineColor;
  ctx.shadowColor = "transparent";
  ctx.strokeText(value, x, y);
  ctx.restore();
};

/** A plain label with the optional outline, honouring the current textAlign. */
const label = (ctx, settings, k, value, x, y) => {
  stroke(ctx, settings, k, value, x, y);
  ctx.fillText(value, x, y);
};

/** A number, left-aligned at x, with fixed-width digits if they are on. */
const text = (ctx, settings, k, value, x, y) => {
  if (!settings.tabular) {
    label(ctx, settings, k, value, x, y);
    return;
  }
  const cell = digitWidth(ctx);
  // Outline every glyph first, then fill, so one digit's outline never paints
  // over its neighbour's fill.
  for (const pass of ["stroke", "fill"]) {
    let cursor = x;
    for (const char of value) {
      const w = isDigit(char) ? cell : ctx.measureText(char).width;
      const glyph = ctx.measureText(char).width;
      const gx = cursor + (w - glyph) / 2;
      if (pass === "stroke") stroke(ctx, settings, k, char, gx, y);
      else ctx.fillText(char, gx, y);
      cursor += w;
    }
  }
};

const alignedX = (align, left, blockWidth, lineWidth) =>
  align === "left"
    ? left
    : align === "right"
      ? left + blockWidth - lineWidth
      : left + (blockWidth - lineWidth) / 2;

const drawTimer = (ctx, clip, frame, settings, k, now) => {
  const t = settings.timer;
  const size = t.size * k;
  const { whole, fraction } = formatClock(frame.timer, { ms: t.ms });

  ctx.font = font(settings, size);
  const wholeWidth = measure(ctx, settings, whole);
  ctx.font = font(settings, size * 0.64);
  const timerWidth = wholeWidth + measure(ctx, settings, fraction);

  const splits = clip.splits;
  const segH = Math.max(1, t.barHeight * k);
  const gap = t.barGap * k;
  const barsWidth = t.bars
    ? splits.reduce((sum, s) => sum + (s.width ?? t.barWidth) * k, 0) +
      Math.max(0, splits.length - 1) * gap
    : 0;

  const last = frame.done > 0 ? splits[frame.done - 1] : null;
  const age = last ? now - last.at : Infinity;
  const fade = 0.25;
  const flashOpacity = t.flash
    ? Math.max(0, Math.min(1, age / fade, (t.hold + fade - age) / fade))
    : 0;
  const flashSize = size * t.flashScale;
  let flashTimeText = "";
  let flashDeltaText = "";
  let flashWidth = 0;
  let flashTimeWidth = 0;
  if (last && t.flash) {
    const clock = formatClock(last.time);
    flashTimeText = clock.whole + clock.fraction;
    flashDeltaText = formatSplitDelta(last.delta);
    ctx.font = font(settings, flashSize);
    flashTimeWidth = measure(ctx, settings, flashTimeText);
    flashWidth =
      flashTimeWidth +
      (flashDeltaText
        ? flashSize * 0.6 + measure(ctx, settings, flashDeltaText)
        : 0);
  }

  const timerHeight = size;
  const barsGapY = t.bars && splits.length ? size * 0.35 : 0;
  const barsHeight = t.bars && splits.length ? segH : 0;
  const flashGapY = t.flash ? size * 0.35 : 0;
  const flashHeight = t.flash ? flashSize : 0;
  const blockWidth = Math.max(timerWidth, barsWidth, flashWidth, 1);
  const blockHeight =
    timerHeight + barsGapY + barsHeight + flashGapY + flashHeight;
  const left = (t.x / 100) * ctx.canvas.width - blockWidth / 2;
  const top = (t.y / 100) * ctx.canvas.height - blockHeight / 2;

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = t.color;
  const timerX = alignedX(t.align, left, blockWidth, timerWidth);
  const baseline = top + size * 0.82;
  ctx.font = font(settings, size);
  text(ctx, settings, k, whole, timerX, baseline);
  ctx.font = font(settings, size * 0.64);
  ctx.globalAlpha = 0.8;
  text(ctx, settings, k, fraction, timerX + wholeWidth, baseline);
  ctx.globalAlpha = 1;

  let y = top + timerHeight + barsGapY;
  if (t.bars && splits.length) {
    let x = alignedX(t.align, left, blockWidth, barsWidth);
    for (let i = 0; i < splits.length; i++) {
      const split = splits[i];
      const w = (split.width ?? t.barWidth) * k;
      ctx.save();
      ctx.shadowColor = "transparent";
      ctx.beginPath();
      ctx.roundRect(x, y, w, segH, segH / 2);
      ctx.fillStyle = t.color;
      ctx.globalAlpha = 0.25;
      ctx.fill();
      ctx.globalAlpha = 1;
      let fill = 0;
      if (i < frame.done) fill = 1;
      else if (i === frame.done) {
        const from = i > 0 ? splits[i - 1].time : 0;
        const span = Math.max(1e-3, split.time - from);
        fill = Math.min(0.98, Math.max(0, (frame.timer - from) / span));
      }
      if (fill > 0) {
        ctx.clip();
        ctx.fillStyle = i < frame.done ? splitColour(split, settings) : t.color;
        ctx.fillRect(x, y, w * fill, segH);
      }
      ctx.restore();
      x += w + gap;
    }
    y += barsHeight;
  }

  if (flashOpacity > 0) {
    y += flashGapY;
    const flashBaseline = y + flashSize * 0.82 - (1 - flashOpacity) * 4 * k;
    const x = alignedX(t.align, left, blockWidth, flashWidth);
    ctx.globalAlpha = flashOpacity;
    ctx.font = font(settings, flashSize);
    ctx.fillStyle = t.color;
    text(ctx, settings, k, flashTimeText, x, flashBaseline);
    if (flashDeltaText) {
      ctx.fillStyle = splitColour(last, settings);
      text(
        ctx,
        settings,
        k,
        flashDeltaText,
        x + flashTimeWidth + flashSize * 0.6,
        flashBaseline,
      );
    }
    ctx.globalAlpha = 1;
  }

  return { left, top, width: blockWidth, height: blockHeight };
};

const drawSpeed = (ctx, frame, settings, k) => {
  const s = settings.speed;
  const size = s.size * k;
  const value = String(Math.round(frame.speed ?? 0));
  const pre =
    s.prespeed && frame.prespeed !== null
      ? `(${Math.round(frame.prespeed)})`
      : "";
  ctx.font = font(settings, size);
  const valueWidth = measure(ctx, settings, value);
  const preSize = size * 0.55;
  ctx.font = font(settings, preSize);
  const preWidth = pre ? measure(ctx, settings, pre) : 0;
  const width = Math.max(valueWidth, preWidth, size);
  const height = size + (s.prespeed ? preSize * 1.15 : 0);
  const cx = (s.x / 100) * ctx.canvas.width;
  const top = (s.y / 100) * ctx.canvas.height - height / 2;

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = s.color;
  ctx.font = font(settings, size);
  text(ctx, settings, k, value, cx - valueWidth / 2, top + size * 0.82);
  if (pre) {
    ctx.font = font(settings, preSize);
    ctx.globalAlpha = 0.75;
    text(ctx, settings, k, pre, cx - preWidth / 2, top + size + preSize * 0.95);
    ctx.globalAlpha = 1;
  }
  return { left: cx - width / 2, top, width, height };
};

// The KZTimer arrangement: crouch and jump flanking W, A S D underneath.
const KEY_LAYOUT = [
  ["C", HUD_KEY.DUCK, 0, 0],
  ["W", HUD_KEY.W, 1, 0],
  ["J", HUD_KEY.JUMP, 2, 0],
  ["A", HUD_KEY.A, 0, 1],
  ["S", HUD_KEY.S, 1, 1],
  ["D", HUD_KEY.D, 2, 1],
];

const drawKeys = (ctx, frame, settings, k) => {
  const s = settings.keys;
  const cell = s.size * k;
  const gap = cell * 0.12;
  const width = cell * 3 + gap * 2;
  const height = cell * 2 + gap;
  const left = (s.x / 100) * ctx.canvas.width - width / 2;
  const top = (s.y / 100) * ctx.canvas.height - height / 2;

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = font(settings, cell * 0.62);
  for (const [name, bit, col, row] of KEY_LAYOUT) {
    const held = (frame.keys & bit) !== 0;
    const x = left + col * (cell + gap);
    const y = top + row * (cell + gap);
    if (s.style === "boxes") {
      ctx.save();
      ctx.shadowColor = "transparent";
      ctx.beginPath();
      ctx.roundRect(x, y, cell, cell, cell * 0.18);
      ctx.fillStyle = held ? s.color : s.boxColor;
      ctx.globalAlpha = held ? 1 : s.dim;
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = held ? s.heldTextColor : s.color;
      ctx.globalAlpha = held ? 1 : Math.max(s.dim, 0.35);
      if (held || s.dim > 0) {
        label(ctx, settings, k, name, x + cell / 2, y + cell / 2);
      }
    } else {
      // "kz": a held key reads as its letter, a free one as a bar, so the block
      // keeps its shape and only what is pressed stands out.
      ctx.fillStyle = s.color;
      ctx.globalAlpha = held ? 1 : s.dim;
      if (held || s.dim > 0) {
        label(ctx, settings, k, held ? name : "_", x + cell / 2, y + cell / 2);
      }
    }
    ctx.globalAlpha = 1;
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  return { left, top, width, height };
};

/**
 * Draw one frame.
 *
 * @returns the box each element was drawn in, in canvas pixels, so the preview
 *          can let the creator drag them around.
 */
export const drawFrame = (ctx, clip, settings, seconds) => {
  const { width, height } = ctx.canvas;
  const k = height / 1080;
  const background = BACKGROUNDS[settings.background];
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  }
  applyShadow(ctx, settings, k);

  const frame = sampleClip(clip, seconds);
  const boxes = {};
  if (settings.timer.show) {
    boxes.timer = drawTimer(ctx, clip, frame, settings, k, seconds);
  }
  if (settings.speed.show && clip.timeline) {
    boxes.speed = drawSpeed(ctx, frame, settings, k);
  }
  if (settings.keys.show && clip.timeline) {
    boxes.keys = drawKeys(ctx, frame, settings, k);
  }
  ctx.restore();
  return boxes;
};
