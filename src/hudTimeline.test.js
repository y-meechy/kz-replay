import assert from "node:assert/strict";
import test from "node:test";
import { buildHudTimeline, compareSplits, HUD_KEY } from "./hudTimeline.js";

// A run built by hand: 200 recorded ticks, timer from tick 50 to 150, a pause
// from 100 to 110, one split zone at tick 80.
const fakeReplay = ({ reportedTime } = {}) => {
  const count = 200;
  const ticks = {
    count,
    serverTick: Int32Array.from({ length: count }, (_, i) => 1000 + i),
    velocity: new Float32Array(count * 3),
    forward: new Float32Array(count),
    left: new Float32Array(count),
    buttons: new Uint32Array(count),
    duckAmount: new Float32Array(count),
    entityFlags: new Uint32Array(count),
    teleportCount: new Uint16Array(count),
  };
  for (let i = 0; i < count; i++) {
    ticks.velocity[i * 3] = 300;
    ticks.velocity[i * 3 + 1] = 400;
  }
  ticks.forward[60] = 0.88;
  ticks.left[61] = -0.88;
  ticks.duckAmount[62] = 1;
  ticks.velocity[70 * 3 + 2] = 290; // a takeoff the button mask missed
  ticks.velocity[71 * 3 + 2] = 280;

  const events = [
    { kind: "timer", event: "start", serverTick: 1050, time: 0, index: 0 },
    {
      kind: "timer",
      event: "split",
      serverTick: 1080,
      time: 30 / 64,
      index: 1,
    },
    { kind: "timer", event: "pause", serverTick: 1100, time: 0, index: 0 },
    { kind: "timer", event: "resume", serverTick: 1110, time: 0, index: 0 },
    {
      kind: "timer",
      event: "end",
      serverTick: 1150,
      time: reportedTime,
      index: 0,
    },
  ];
  return {
    ticks,
    events,
    bounds: {
      startIndex: 50,
      endIndex: 150,
      pausedRanges: [[1100, 1110]],
      reportedTime,
      hasTimerEvents: true,
    },
  };
};

test("the clock starts at zero, freezes in pauses and ends on the reported time", () => {
  const timeline = buildHudTimeline(fakeReplay({ reportedTime: 90 / 64 }), {
    paddingSeconds: 10 / 64,
  });
  assert.equal(timeline.count, 121);
  assert.equal(timeline.startTick, 10);
  assert.equal(timeline.endTick, 110);
  assert.equal(timeline.timer[0], 0);
  assert.equal(timeline.timer[10], 0);
  assert.equal(timeline.timer[20], 10 / 64);
  // Paused from recorded tick 100 to 110: the clock holds.
  assert.equal(timeline.timer[60], 50 / 64);
  assert.equal(timeline.timer[65], 50 / 64);
  assert.equal(timeline.timer[70], 50 / 64);
  assert.equal(timeline.timer[71], 51 / 64);
  assert.equal(timeline.timer[110], 90 / 64);
  assert.equal(timeline.timer[120], 90 / 64);
  assert.equal(timeline.finalTime, 90 / 64);
});

test("the tick clock is stretched onto the game's own time", () => {
  const timeline = buildHudTimeline(fakeReplay({ reportedTime: 1.5 }), {
    paddingSeconds: 0,
  });
  assert.equal(timeline.timer[timeline.endTick], 1.5);
  assert.ok(
    Math.abs(timeline.timer[45] - (45 / 64) * (1.5 / (90 / 64))) < 1e-9,
  );
});

test("speed, keys and prespeed come off the ticks", () => {
  const timeline = buildHudTimeline(fakeReplay({ reportedTime: 90 / 64 }), {
    paddingSeconds: 0,
  });
  assert.equal(timeline.speed[0], 500);
  assert.equal(timeline.keys[10], HUD_KEY.W);
  assert.equal(timeline.keys[11], HUD_KEY.D);
  assert.equal(timeline.keys[12], HUD_KEY.DUCK);
  assert.ok(timeline.keys[20] & HUD_KEY.JUMP);
  assert.ok(timeline.keys[23] & HUD_KEY.JUMP);
  assert.equal(timeline.keys[24] & HUD_KEY.JUMP, 0);
  assert.ok(Number.isNaN(timeline.prespeed[19]));
  assert.equal(timeline.prespeed[20], 500);
  assert.equal(timeline.prespeed[100], 500);
});

test("splits land on their tick with the game's time", () => {
  const timeline = buildHudTimeline(fakeReplay({ reportedTime: 90 / 64 }), {
    paddingSeconds: 0,
  });
  assert.deepEqual(timeline.splits, [
    { kind: "split", index: 1, time: 30 / 64, tick: 30 },
  ]);
});

test("split deltas match by zone, then by order", () => {
  const mine = [
    { kind: "split", index: 1, time: 10 },
    { kind: "split", index: 2, time: 20 },
    { kind: "split", index: -1, time: 30 },
  ];
  const theirs = [
    { kind: "split", index: 2, time: 21 },
    { kind: "split", index: 1, time: 9 },
    { kind: "split", index: -1, time: 29.5 },
  ];
  assert.deepEqual(compareSplits(mine, theirs), [1, -1, 0.5]);
  assert.deepEqual(compareSplits(mine, []), [null, null, null]);
});
