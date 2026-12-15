import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, KHRMaterialsUnlit } from "@gltf-transform/extensions";
import { trimMap } from "./trimMap.js";
import { publishMapAssets, publishedGeometryPath } from "./mapAssets.js";
import { qualityReductions, resolveMapQuality } from "./mapQuality.js";

test("fidelity conversion preserves foliage, source material/extension, tangents and colours", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kz-fidelity-conversion-"));
  const doc = new Document();
  const buffer = doc.createBuffer();
  const attribute = (type, values) =>
    doc
      .createAccessor()
      .setType(type)
      .setArray(new Float32Array(values))
      .setBuffer(buffer);
  const position = attribute(
    "VEC3",
    Array.from({ length: 1800 }, (_, i) => (i % 3 === 0 ? i / 3 : 0)),
  );
  const normal = attribute(
    "VEC3",
    Array.from({ length: 1800 }, (_, i) => Number(i % 3 === 2)),
  );
  const tangent = attribute(
    "VEC4",
    Array.from({ length: 2400 }, (_, i) => Number(i % 4 === 0 || i % 4 === 3)),
  );
  const colors = attribute("VEC4", new Array(2400).fill(0.7));
  const uv = attribute("VEC2", new Array(1200).fill(0.25));
  const unlit = doc.createExtension(KHRMaterialsUnlit).createUnlit();
  const material = doc
    .createMaterial("authored-solid")
    .setBaseColorFactor([0.7, 0.2, 0.1, 0.5])
    .setAlphaMode("MASK")
    .setAlphaCutoff(0.3)
    .setDoubleSided(true)
    .setExtension("KHR_materials_unlit", unlit);
  const primitive = doc
    .createPrimitive()
    .setAttribute("POSITION", position)
    .setAttribute("NORMAL", normal)
    .setAttribute("TANGENT", tangent)
    .setAttribute("COLOR_0", colors)
    .setAttribute("TEXCOORD_0", uv)
    .setAttribute("TEXCOORD_1", uv)
    .setMaterial(material);
  const mesh = doc.createMesh("poplar_leaf_0").addPrimitive(primitive);
  doc.createScene().addChild(doc.createNode().setMesh(mesh));
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  await io.write(join(dir, "raw.glb"), doc);
  const report = await trimMap({
    input: join(dir, "raw.glb"),
    output: join(dir, "trim.glb"),
    withTextures: true,
    lightmap: { irradiance: { width: 4, height: 4 } },
    lightmapUvScale: [2, 2],
  });
  assert.equal(report.meshesRemoved, 0);
  assert.equal(report.trianglesRetained, 200);
  const result = await io.read(join(dir, "trim.glb"));
  const p = result.getRoot().listMeshes()[0].listPrimitives()[0];
  assert(p.getAttribute("TANGENT"));
  assert(p.getAttribute("COLOR_0"));
  assert.equal(p.getAttribute("TEXCOORD_0").getArray()[0], 0.25);
  assert.equal(p.getAttribute("TEXCOORD_1").getArray()[0], 0.5);
  assert.equal(p.getExtras().kzLightmapUv, 1);
  assert.deepEqual(p.getMaterial().getBaseColorFactor(), [0.7, 0.2, 0.1, 0.5]);
  assert.equal(p.getMaterial().getDoubleSided(), true);
  assert(p.getMaterial().getExtension("KHR_materials_unlit"));
});

test("immutable publication preserves old assets and never retains stale sidecars", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kz-fidelity-publish-"));
  const sourcePath = join(dir, "input.bin");
  await writeFile(sourcePath, "first");
  await writeFile(join(dir, "kz_test.glb"), "legacy");
  const args = {
    outputDir: dir,
    mapName: "kz_test",
    source: { id: 1 },
    converter: { version: 2 },
    audit: {},
    files: {
      geometry: { sourcePath, fileName: "map.glb" },
      sky: { sourcePath, fileName: "sky.exr" },
    },
  };
  const first = await publishMapAssets(args);
  await writeFile(sourcePath, "second");
  const second = await publishMapAssets({
    ...args,
    files: { geometry: args.files.geometry, sky: null },
  });
  assert.notEqual(first.revision, second.revision);
  assert.equal(await readFile(first.paths.geometry, "utf8"), "first");
  assert.equal(await readFile(join(dir, "kz_test.glb"), "utf8"), "legacy");
  assert.equal(second.manifest.revisions[second.revision].files.sky, null);
  assert.equal(
    await publishedGeometryPath(dir, "kz_test"),
    second.paths.geometry,
  );
  await assert.rejects(
    publishMapAssets({
      ...args,
      files: {
        geometry: { sourcePath: join(dir, "missing"), fileName: "map.glb" },
      },
    }),
  );
  assert.equal(
    await publishedGeometryPath(dir, "kz_test"),
    second.paths.geometry,
  );
  await assert.rejects(
    publishMapAssets({ ...args, mapName: "../bad" }),
    /Invalid map name/,
  );
});

test("the default web profile keeps scenery and only reduces resolution and encoding", () => {
  const defaults = resolveMapQuality();
  assert.equal(defaults.profile, "web");
  assert.equal(defaults.dropFoliage, false);
  assert.equal(defaults.preserveMorphTargets, true);
  assert.equal(defaults.attributePolicy, "web");
  assert.equal(defaults.textureSize, 1024);
  assert.equal(defaults.textureEncoding, "etc1s-color");
  assert.equal(defaults.dataTextureSize, 512);
  assert.equal(defaults.lightmapSize, 4096);
  assert.equal(defaults.skySize, 2048);
  assert.equal(defaults.simplifyError, null);
  assert.deepEqual(qualityReductions(defaults), [
    "vertex-attributes",
    "textures-max-1024",
    "textures-etc1s-color",
    "data-textures-max-512",
    "lightmap-4096",
    "sky-2048",
  ]);
  const fidelity = resolveMapQuality({ profile: "fidelity" });
  assert.equal(fidelity.textureSize, null);
  assert.equal(fidelity.lightmapSize, null);
  assert.equal(fidelity.skySize, null);
  assert.deepEqual(qualityReductions(fidelity), []);
  assert.equal(resolveMapQuality({ profile: "legacy" }).dropFoliage, true);
  assert.equal(resolveMapQuality({ skySize: 512 }).skySize, 512);
  assert.throws(() => resolveMapQuality({ skySize: 0 }), TypeError);
});

test("the web attribute policy drops what the browser never reads and keeps referenced UV sets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kz-web-attributes-"));
  const doc = new Document();
  const buffer = doc.createBuffer();
  const attribute = (type, values) =>
    doc
      .createAccessor()
      .setType(type)
      .setArray(new Float32Array(values))
      .setBuffer(buffer);
  const uv = () => attribute("VEC2", new Array(6).fill(0.25));
  const texture = doc
    .createTexture("t")
    .setMimeType("image/png")
    .setImage(new Uint8Array([137, 80, 78, 71]));
  const material = doc.createMaterial("m").setBaseColorTexture(texture);
  material.getBaseColorTextureInfo().setTexCoord(2);
  const primitive = doc
    .createPrimitive()
    .setAttribute("POSITION", attribute("VEC3", new Array(9).fill(1)))
    .setAttribute("NORMAL", attribute("VEC3", new Array(9).fill(1)))
    .setAttribute("TANGENT", attribute("VEC4", new Array(12).fill(1)))
    .setAttribute("COLOR_0", attribute("VEC4", new Array(12).fill(1)))
    .setAttribute("TEXCOORD_0", uv())
    .setAttribute("TEXCOORD_1", uv())
    .setAttribute("TEXCOORD_2", uv())
    .setAttribute("TEXCOORD_3", uv())
    .setAttribute("_TEXCOORD_4", uv())
    .setMaterial(material);
  doc
    .createScene()
    .addChild(
      doc.createNode().setMesh(doc.createMesh("wall").addPrimitive(primitive)),
    );
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  await io.write(join(dir, "raw.glb"), doc);
  const report = await trimMap({
    input: join(dir, "raw.glb"),
    output: join(dir, "trim.glb"),
    attributePolicy: "web",
    withTextures: true,
    lightmap: { irradiance: { width: 4, height: 4 } },
  });
  assert.deepEqual(report.attributesDropped, [
    "TANGENT",
    "TEXCOORD_3",
    "_TEXCOORD_4",
  ]);
  const p = (await io.read(join(dir, "trim.glb")))
    .getRoot()
    .listMeshes()[0]
    .listPrimitives()[0];
  assert.deepEqual(p.listSemantics().sort(), [
    "COLOR_0",
    "NORMAL",
    "POSITION",
    "TEXCOORD_0",
    "TEXCOORD_1",
    "TEXCOORD_2",
  ]);
  assert.equal(p.getExtras().kzLightmapUv, 1);
});

test("world fragments retain the atlas after any detail UV, without painting props or overwriting texture UVs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kz-world-uv-"));
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  const vector = (type, values) =>
    doc
      .createAccessor()
      .setType(type)
      .setArray(new Float32Array(values))
      .setBuffer(buffer);
  const position = vector("VEC3", [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const uv = (v) => vector("VEC2", [0, 0, v, 0, 0, v]);
  const texture = doc
    .createTexture()
    .setMimeType("image/png")
    .setImage(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );
  const sharedAtlas = uv(0.25);
  const add = (name, second, textureUv) => {
    const p = doc
      .createPrimitive()
      .setAttribute("POSITION", position)
      .setAttribute("TEXCOORD_0", uv(1 + scene.listChildren().length))
      .setAttribute("TEXCOORD_1", uv(0.125));
    if (second) p.setAttribute("TEXCOORD_2", sharedAtlas);
    if (textureUv) {
      const mat = doc.createMaterial().setBaseColorTexture(texture);
      mat.getBaseColorTextureInfo().setTexCoord(textureUv);
      p.setMaterial(mat);
    }
    scene.addChild(
      doc.createNode().setMesh(doc.createMesh(name).addPrimitive(p)),
    );
  };
  add("n0_lr0_agg_merge_rock_0_fragment1", true);
  add("n1_lr2_agg_nomerge_trim_0_fragment1", false);
  add("n0_lr0_agg_model_tree_0_fragment1", false);
  add("n0_lr0_c2_s_cb_mesh.meshset_0", true);
  add("unnamed_1.hammer_mesh_0", true);
  add("n0_lr0_agg_merge_tile_0_fragment1", true, 1);
  add("n0_lr0_agg_merge_detail_0_fragment1", true, 2);
  add("node000_world_lr0_agg7_4_hr_dust_ground_dirt_rough_01_fragment1", false);
  add("node000_lr0_c0_s_cb_nomerge0.meshset_0", true);
  add("n0_lr0_c0_s_cb_nomerge0_8.meshset_0", false);
  add("n0_lr0_agg_prop_tree_0_fragment1", false);
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const input = join(dir, "in.glb"),
    output = join(dir, "out.glb");
  await io.write(input, doc);
  const report = await trimMap({
    input,
    output,
    withTextures: true,
    attributePolicy: "web",
    materialNames: new Map([["n0_lr0_c2_s_cb_mesh_meshset_0", "stone.vmat"]]),
    lightmap: { irradiance: { width: 64, height: 64 } },
    lightmapUvScale: [2, 2],
  });
  assert.equal(report.lightmap.lit, 8);
  const surfaces = (await io.read(output))
    .getRoot()
    .listMeshes()
    .map((m) => m.listPrimitives()[0]);
  assert.deepEqual(
    surfaces.map((p) => p.getExtras().kzLightmapUv),
    [1, 1, 1, 1, null, null, 1, 1, 1, 1, null],
  );
  assert.deepEqual(
    surfaces.map((p) => p.getAttribute("TEXCOORD_1")?.getArray()[2]),
    [0.5, 0.25, 0.25, 0.5, undefined, 0.125, 0.25, 0.25, 0.5, 0.25, undefined],
  );
  assert.equal(
    surfaces[0].getAttribute("TEXCOORD_1"),
    surfaces[3].getAttribute("TEXCOORD_1"),
  );
  assert.equal(surfaces[6].getAttribute("TEXCOORD_2").getArray()[2], 0.25);
});
