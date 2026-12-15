import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { convertPendingMaps, readManifest } from "./geometry.js";
import {
  MAP_PIPELINE_VERSION,
  publishMapAssets,
  publishedGeometry,
} from "./mapAssets.js";
import { materialPaths } from "./mapMaterialNames.js";

const fixture = async (t) => {
  const outputDir = await mkdtemp(join(tmpdir(), "kz-upgrade-"));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const manifestPath = join(outputDir, "geometry.json");
  const sourcePath = join(outputDir, "fixture.glb");
  const header = Buffer.alloc(20);
  header.write("glTF");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(header.length, 8);
  await writeFile(sourcePath, header);
  const publish = async (
    { mapName },
    pipelineVersion = MAP_PIPELINE_VERSION,
  ) => {
    const { paths } = await publishMapAssets({
      outputDir,
      mapName,
      source: {},
      converter: { pipelineVersion },
      files: { geometry: { sourcePath, fileName: "map.glb" } },
      audit: {},
    });
    return { path: paths.geometry, simplifyError: null };
  };
  const maps = ["kz_old", "kz_current", "kz_legacy", "kz_new"].map(
    (name, i) => ({
      name,
      checksum: "abc",
      workshopId: String(i + 1),
      approvedAt: "2026-01-0" + (4 - i),
    }),
  );
  await publish({ mapName: "kz_old" }, MAP_PIPELINE_VERSION - 1);
  await publish({ mapName: "kz_current" });
  await writeFile(join(outputDir, "kz_legacy.glb"), header);
  const run = (options = {}) =>
    convertPendingMaps({
      outputDir,
      toolsDir: outputDir,
      manifestPath,
      maps,
      convert: publish,
      ...options,
    });
  return { run, outputDir, manifestPath, maps };
};

test("refresh prioritizes new maps and resumes upgrades without redoing current bundles", async (t) => {
  const { run, maps } = await fixture(t);
  assert.equal((await run({ budgetMs: 0 })).remaining, 3);
  assert.deepEqual((await run()).converted, ["kz_new", "kz_old", "kz_legacy"]);
  assert.deepEqual((await run()).converted, []);
  maps[1].checksum = "def";
  assert.deepEqual((await run()).converted, ["kz_current"]);
});

test("a failed pipeline upgrade keeps the old 3D map and retries per source version", async (t) => {
  const { run, outputDir, manifestPath, maps } = await fixture(t);
  const previous = await publishedGeometry(outputDir, "kz_old");
  const fail = () =>
    run({
      only: ["kz_old"],
      convert: async () => {
        throw new Error("failed export");
      },
    });
  for (let n = 0; n < 3; n++) assert.equal((await fail()).failed.length, 1);
  assert.equal((await fail()).failed.length, 0);
  const entry = (await readManifest(manifestPath)).maps.kz_old;
  assert.equal(entry.error, null);
  assert.equal(entry.upgradeError, "failed export");
  assert.equal(entry.attempts, 3);
  assert.deepEqual(await publishedGeometry(outputDir, "kz_old"), previous);
  maps[0].checksum = "new";
  assert.deepEqual((await run({ only: ["kz_old"] })).converted, ["kz_old"]);
});

test("binary world-node material paths survive split prefixes, extensions and EOF", async () => {
  assert.deepEqual(
    await materialPaths([
      "\0mate",
      "rials/a.vma",
      "t\0materials/a.vmat\0",
      "materials/b/wet",
      "-2.vmat",
    ]),
    ["materials/a.vmat", "materials/b/wet-2.vmat"],
  );
});
