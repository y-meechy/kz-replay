// Turning the overlay into files an editor can import.
//
// Every export renders frame by frame at the chosen rate, never in real time, so
// a 240 fps file on a slow laptop is just slower to make, not choppy.
//
//   keyed video     H.264 MP4 (VP9 WebM where H.264 is unavailable) on blue or green
//   alpha video     VP9 WebM with an alpha channel
//   PNG sequence    transparent PNGs, written into a folder or a zip
//
// Premiere and After Effects do not read WebM alpha, so the PNG sequence is the
// transparent option that works everywhere; WebM alpha suits DaVinci Resolve,
// OBS, Kdenlive and browsers.

import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_VERY_HIGH,
  WebMOutputFormat,
  canEncodeVideo,
} from "mediabunny";
import { drawFrame } from "./draw.js";
import { createZip } from "./zip.js";

const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));

const frameCount = (clip, fps) => Math.max(1, Math.ceil(clip.duration * fps));

/**
 * Encode the clip as a video.
 *
 * @param alpha  keep the canvas's transparency (WebM VP9 only)
 * @returns { blob, extension }
 */
export const exportVideo = async ({
  clip,
  settings,
  width,
  height,
  fps,
  alpha,
  signal,
  onProgress,
}) => {
  if (typeof VideoEncoder === "undefined") {
    throw new Error(
      "this browser cannot encode video. Use Chrome, Edge or a recent Firefox, or export a PNG sequence",
    );
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha });
  const options = { width, height, bitrate: QUALITY_VERY_HIGH, frameRate: fps };

  let codec;
  let format;
  let extension;
  if (!alpha && (await canEncodeVideo("avc", options))) {
    [codec, format, extension] = ["avc", new Mp4OutputFormat(), "mp4"];
  } else if (await canEncodeVideo("vp9", options)) {
    [codec, format, extension] = ["vp9", new WebMOutputFormat(), "webm"];
  } else {
    throw new Error(
      `no encoder here handles ${width}×${height} at ${fps} fps. Try a lower resolution or frame rate`,
    );
  }

  const target = new BufferTarget();
  const output = new Output({ format, target });
  const source = new CanvasSource(canvas, {
    codec,
    bitrate: QUALITY_VERY_HIGH,
    alpha: alpha ? "keep" : "discard",
    // One keyframe a second keeps scrubbing in an editor responsive.
    keyFrameInterval: 1,
  });
  output.addVideoTrack(source, { frameRate: fps });

  const total = frameCount(clip, fps);
  try {
    await output.start();
    for (let i = 0; i < total; i++) {
      signal.throwIfAborted();
      drawFrame(ctx, clip, settings, i / fps);
      await source.add(i / fps, 1 / fps);
      if (i % 30 === 0) {
        onProgress(i / total);
        await yieldToBrowser();
      }
    }
    source.close();
    await output.finalize();
  } catch (error) {
    if (output.state !== "finalized" && output.state !== "canceled") {
      await output.cancel();
    }
    throw error;
  }
  onProgress(1);
  return {
    blob: new Blob([target.buffer], {
      type: extension === "mp4" ? "video/mp4" : "video/webm",
    }),
    extension,
  };
};

/**
 * Write the clip as numbered transparent PNGs.
 *
 * Straight into a folder where the browser allows it (Chrome, Edge), because a
 * two minute run at 120 fps is fourteen thousand files and a zip of that has to
 * sit in memory. Elsewhere it falls back to a zip.
 *
 * @returns a Blob for the zip, or null when the frames went to a folder
 */
export const exportPngSequence = async ({
  clip,
  settings,
  width,
  height,
  fps,
  directory,
  signal,
  onProgress,
}) => {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: true });
  const total = frameCount(clip, fps);
  const digits = Math.max(5, String(total).length);
  const zip = directory ? null : createZip();

  for (let i = 0; i < total; i++) {
    signal.throwIfAborted();
    drawFrame(ctx, clip, settings, i / fps);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    const name = `hud_${String(i).padStart(digits, "0")}.png`;
    if (directory) {
      const handle = await directory.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
    } else {
      zip.add(name, new Uint8Array(await blob.arrayBuffer()));
    }
    if (i % 10 === 0) onProgress(i / total);
  }
  onProgress(1);
  return zip ? zip.finish() : null;
};
