import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { installMapShadows } from "../viewer/src/mapShadows.js";
import { configureWater } from "../viewer/src/mapWater.js";
import { correctSourceMaterial } from "../viewer/src/sourceShading.js";
import { configureLightmapEncoding } from "../viewer/src/mapLighting.js";

test("fallback shadows apply once to older maps with missing lighting, then release on replacement", () => {
  const scene = new THREE.Scene(),
    root = new THREE.Group();
  const sun = new THREE.DirectionalLight(),
    headlight = new THREE.DirectionalLight();
  const renderer = {
    shadowMap: { enabled: false },
    capabilities: { maxTextureSize: 1024 },
  };
  const revision = {
    converter: {
      pipelineVersion: 3,
      settings: {
        environment: { sun: { color: [4, 3, 2], direction: [0, 1, 0] } },
      },
    },
    audit: { trim: { lightmap: { lit: 135, unlit: 811 } } },
  };
  const args = {
    renderer,
    scene,
    root,
    revision,
    sun,
    headlight,
    bounds: new THREE.Box3(
      new THREE.Vector3(-500, 0, -500),
      new THREE.Vector3(1000, 400, 500),
    ),
  };
  const prop = new THREE.Mesh(),
    lit = new THREE.Mesh(),
    glass = new THREE.Mesh();
  for (const mesh of [prop, lit, glass])
    mesh.material = new THREE.MeshStandardMaterial();
  lit.material.lightMap = new THREE.Texture();
  glass.material.transparent = true;
  root.add(prop, lit, glass);
  const remove = installMapShadows(args);
  assert.equal(prop.castShadow, true);
  assert.equal(prop.receiveShadow, true);
  assert.equal(lit.receiveShadow, false);
  assert.equal(glass.castShadow, false);
  assert.equal(sun.shadow.autoUpdate, false);
  assert.equal(sun.shadow.needsUpdate, true);
  assert.equal(sun.shadow.mapSize.x, 1024);
  let freed = 0;
  sun.shadow.map = { dispose: () => freed++ };
  remove();
  assert.equal(freed, 1);
  assert.equal(sun.target.parent, null);
  assert.equal(sun.castShadow, false);
  assert.equal(renderer.shadowMap.enabled, false);
  assert.equal(headlight.intensity, 1);
  revision.converter.pipelineVersion = 4;
  assert.equal(installMapShadows(args), null);
  revision.converter.pipelineVersion = 3;
  revision.audit.trim.lightmap.lit = 941;
  assert.equal(installMapShadows(args), null);
});

test("water keeps replay uniforms and authored shadow sampling together", () => {
  const mat = new THREE.MeshStandardMaterial();
  const time = { value: 3 };
  assert.equal(configureWater(mat, {}), false);
  mat.userData.vmat = {
    ShaderName: "csgo_water_fancy.vfx",
    VectorParams: {
      g_vWaterFogColor: [0.6, 0.5, 0.4],
      g_vWaterDecayColor: [0.3, 0.9, 0.95],
    },
  };
  correctSourceMaterial(mat);
  assert.equal(configureWater(mat, { kzTime: time }), true);
  configureLightmapEncoding(mat, {
    encoding: "rgbm8-linear",
    range: 12,
    sun: { color: [1, 1, 1], direction: [0, 1, 0], shadowMask: [1, 0, 0, 0] },
    shadowTexture: new THREE.Texture(),
  });
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
  mat.onBeforeCompile(shader);
  assert.equal(shader.uniforms.kzTime, time);
  assert.match(shader.fragmentShader, /kzSunShadows/);
  assert.match(shader.fragmentShader, /kzSlope/);
  assert.match(shader.vertexShader, /kzWaterPosition/);
  assert.ok(mat.color.g > mat.color.r);
});

test("baked metal receives indirect specular light without a sun or cubemap", () => {
  const mat = new THREE.MeshStandardMaterial({ metalness: 1 });
  configureLightmapEncoding(mat, {
    encoding: "rgbm8-linear",
    range: 8,
    excludeSceneLights: true,
  });
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
  mat.onBeforeCompile(shader);
  const fragment = shader.fragmentShader;
  const fallback = fragment.indexOf(
    "radiance += metalnessFactor * lightMapIrradiance",
  );
  assert.ok(fallback > fragment.indexOf("vec3 lightMapIrradiance ="));
  assert.ok(fallback < fragment.indexOf("#include <lights_fragment_end>"));
  assert.match(fragment, /!defined\( USE_ENVMAP \)/);
  assert.doesNotMatch(fragment, /kzSunShadows/);
  mat.dispose();
});
