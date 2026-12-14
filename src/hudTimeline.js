// What a video overlay needs from a replay, one value per recorded tick.
//
// The /hud page draws a runner's timer, splits, speed and keys onto their own
// layer so a creator can put them over gameplay they rendered without a HUD.
// Everything here is read straight off the decoded ticks rather than the
// quantised .kztrack: the track skips paused stretches, and a video cannot, so
// the overlay has to keep every recorded tick and freeze the clock instead.
//
// Browser-imported, so no Node APIs.

import { FL_ONGROUND } from "./ticks.js";

/** IN_JUMP and IN_DUCK, bits 1 and 2 of the button mask. */
const IN_JUMP = 1 << 1;
const IN_DUCK = 1 << 2;

export const HUD_KEY = {
  W: 1 << 0,
  A: 1 << 1,
  S: 1 << 2,
  D: 1 << 3,
  JUMP: 1 << 4,
  DUCK: 1 << 5,
};

/**
 * A movement key counts as held above this. Same threshold as the watch page's
 * HUD: the move axes sit around 0.88 while a key is held and pass through smaller
 * values on the press and release ticks.
 */
const KEY_HELD = 0.25;

/**
 * Upward speed that means the runner has just jumped. The jump button alone
 * misses scroll-wheel hops (CS2 takes jump input between ticks), the impulse
 * never does. See viewer/src/jumps.js for the measurements.
 */
const JUMP_IMPULSE = 250;

/** How long the jump key stays lit after a takeoff the button mask missed. */
const JUMP_FLASH_TICKS = 4;

/** Timer events that mark a zone crossed mid-run. */
const SPLIT_EVENTS = new Set(["split", "cpz", "stage"]);

/** Recording kept either side of the timed run, in seconds, by default. */
const DEFAULT_PADDING_SECONDS = 2;

/**
 * Build the overlay timeline for a parsed replay.
 *
 * @param replay  the result of parseReplay()
 * @returns {{
 *   tickRate: number, count: number,
 *   startTick: number, endTick: number,   timeline indices where the timer starts and stops
 *   timer: Float64Array,                  timer seconds per tick; 0 before the start, frozen in pauses
 *   speed: Float32Array,                  horizontal speed, units per second
 *   keys: Uint8Array,                     HUD_KEY bits
 *   prespeed: Float32Array,               takeoff speed of the last jump, NaN before the first
 *   splits: { kind: string, index: number, time: number, tick: number }[],
 *   finalTime: number | null,             the time the game reported, when the run finished
 * }}
 */
export const buildHudTimeline = (
  replay,
  { paddingSeconds = DEFAULT_PADDING_SECONDS } = {},
) => {
  const { ticks, bounds } = replay;
  const tickRate = replay.tickRate ?? 64;

  const pad = Math.max(0, Math.round(paddingSeconds * tickRate));
  const from = Math.max(0, bounds.startIndex - pad);
  const to = Math.min(ticks.count - 1, bounds.endIndex + pad);
  const count = to - from + 1;

  const timer = new Float64Array(count);
  const speed = new Float32Array(count);
  const keys = new Uint8Array(count);
  const prespeed = new Float32Array(count).fill(NaN);

  const startServerTick = ticks.serverTick[bounds.startIndex];
  const endServerTick = ticks.serverTick[bounds.endIndex];
  const pauses = bounds.pausedRanges ?? [];
  const pausedBefore = (serverTick) => {
    let paused = 0;
    for (const [a, b] of pauses) {
      if (serverTick <= a) break;
      paused += Math.min(serverTick, b) - a;
    }
    return paused;
  };

  // The tick count between start and end, minus pauses, is the run's length in
  // ticks. The game's own time is the authority when it exists (it counts
  // subtick-precise), so the tick clock is stretched onto it: the overlay then
  // ends on exactly the time the leaderboard shows.
  const tickDuration =
    (endServerTick - startServerTick - pausedBefore(endServerTick)) / tickRate;
  const finalTime = bounds.hasTimerEvents
    ? (bounds.reportedTime ?? tickDuration)
    : null;
  const stretch =
    finalTime !== null && tickDuration > 0 ? finalTime / tickDuration : 1;

  let lastTakeoffSpeed = NaN;
  let jumpLit = 0;
  for (let i = 0; i < count; i++) {
    const t = from + i;
    const serverTick = ticks.serverTick[t];

    if (bounds.hasTimerEvents) {
      const running = Math.min(
        Math.max(serverTick, startServerTick),
        endServerTick,
      );
      timer[i] =
        ((running - startServerTick - pausedBefore(running)) / tickRate) *
        stretch;
      if (t >= bounds.endIndex) timer[i] = finalTime;
    } else {
      // No timer events: count the whole recording, so the clock still moves.
      timer[i] = (serverTick - ticks.serverTick[from]) / tickRate;
    }

    const vx = ticks.velocity[t * 3];
    const vy = ticks.velocity[t * 3 + 1];
    const vz = ticks.velocity[t * 3 + 2];
    speed[i] = Math.hypot(vx, vy);

    const prevVz = t > 0 ? ticks.velocity[(t - 1) * 3 + 2] : 0;
    const sameTeleport =
      t > 0 && ticks.teleportCount[t] === ticks.teleportCount[t - 1];
    if (vz > JUMP_IMPULSE && prevVz <= JUMP_IMPULSE && sameTeleport) {
      lastTakeoffSpeed = speed[i];
      jumpLit = JUMP_FLASH_TICKS;
    }
    prespeed[i] = lastTakeoffSpeed;

    let bits = 0;
    const forward = ticks.forward[t];
    const left = ticks.left[t];
    if (forward > KEY_HELD) bits |= HUD_KEY.W;
    if (forward < -KEY_HELD) bits |= HUD_KEY.S;
    if (left > KEY_HELD) bits |= HUD_KEY.A;
    if (left < -KEY_HELD) bits |= HUD_KEY.D;
    const buttons = ticks.buttons[t];
    if (buttons & IN_JUMP || jumpLit > 0) bits |= HUD_KEY.JUMP;
    if (buttons & IN_DUCK || ticks.duckAmount[t] > 0.5) bits |= HUD_KEY.DUCK;
    keys[i] = bits;
    if (jumpLit > 0) jumpLit -= 1;
  }

  const lowerBound = (serverTick) => {
    let low = from;
    let high = to + 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (ticks.serverTick[middle] < serverTick) low = middle + 1;
      else high = middle;
    }
    return Math.min(low, to) - from;
  };

  // Split, checkpoint and stage zones all write a timer event with the clock
  // value at the moment the runner crossed them. Only the submitted attempt's
  // count: earlier attempts in the same recording crossed the same zones.
  const splits = replay.events
    .filter(
      (event) =>
        event.kind === "timer" &&
        SPLIT_EVENTS.has(event.event) &&
        Number.isFinite(event.time) &&
        (!bounds.hasTimerEvents ||
          (event.serverTick >= startServerTick &&
            event.serverTick <= endServerTick)),
    )
    .map((event) => ({
      kind: event.event,
      index: event.index,
      time: event.time,
      tick: lowerBound(event.serverTick),
    }));

  return {
    tickRate,
    count,
    startTick: bounds.startIndex - from,
    endTick: bounds.endIndex - from,
    timer,
    speed,
    keys,
    prespeed,
    splits,
    finalTime,
    // Kept so the page can tell a runner on the ground from one in the air if it
    // ever wants to; cheap, and the ticks are about to be thrown away.
    onGround: Uint8Array.from({ length: count }, (_, i) =>
      ticks.entityFlags[from + i] & FL_ONGROUND ? 1 : 0,
    ),
  };
};

/**
 * Split deltas against a comparison run, matched by order.
 *
 * Split zones carry an index, but runs on the same course hit them in the same
 * order, and order still works when an old replay wrote -1 for every index.
 * A split the comparison run does not have gets no delta.
 */
export const compareSplits = (splits, reference) =>
  splits.map((split, i) => {
    const other =
      reference.find(
        (r) =>
          r.kind === split.kind && r.index === split.index && split.index >= 0,
      ) ?? reference[i];
    return other === undefined ? null : split.time - other.time;
  });
