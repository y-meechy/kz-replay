import * as THREE from "three";

// Old web bundles discarded atlas UVs on merged world geometry. Use one
// stationary depth map until those maps are rebuilt. The replay bounds exclude
// distant skybox meshes that would otherwise consume most of the resolution.
export const installMapShadows = ({
  renderer,
  scene,
  root,
  bounds,
  revision,
  sun,
  headlight,
}) => {
  const source = revision?.converter?.settings?.environment?.sun;
  const coverage = revision?.audit?.trim?.lightmap;
  if (
    !source ||
    source.renderDiffuse === false ||
    !coverage ||
    coverage.unlit <= coverage.lit ||
    revision.converter.pipelineVersion >= 4
  )
    return null;

  const original = {
    position: sun.position.clone(),
    color: sun.color.clone(),
    intensity: sun.intensity,
    headlight: headlight.intensity,
  };
  const center = bounds.getCenter(new THREE.Vector3());
  const radius = bounds.getSize(new THREE.Vector3()).length() / 2 + 640;
  const resolution = Math.min(renderer.capabilities.maxTextureSize, 2048);
  sun.target.position.copy(center);
  scene.add(sun.target);
  sun.position
    .fromArray(source.direction)
    .normalize()
    .multiplyScalar(radius + 4096)
    .add(center);
  // Keep the fill in shadow. Limit the direct contribution since the substitute
  // has no light probes or exposure volumes and also illuminates the runner.
  const peak = Math.max(...source.color);
  sun.color.fromArray(source.color).multiplyScalar(1 / Math.max(peak, 0.001));
  sun.intensity = Math.min(peak * Math.PI, 4.0);
  headlight.intensity *= 0.65;
  const shadow = sun.shadow;
  Object.assign(shadow.camera, {
    left: -radius,
    right: radius,
    bottom: -radius,
    top: radius,
    near: 1,
    far: 2 * radius + 8192,
  });
  shadow.camera.updateProjectionMatrix();
  shadow.mapSize.set(resolution, resolution);
  shadow.normalBias = (1.5 * radius) / resolution;
  shadow.bias = -0.00004;
  shadow.autoUpdate = false;
  shadow.needsUpdate = true;
  root.traverse((object) => {
    if (!object.isMesh) return;
    const materials = Array.isArray(object.material)
      ? object.material
      : [object.material];
    object.receiveShadow = materials.some((m) => !m.lightMap);
    object.castShadow = materials.every(
      (m) =>
        !m.transparent &&
        !m.isMeshBasicMaterial &&
        m.userData.kzSourceShading?.shader !== "csgo_water_fancy.vfx",
    );
    if (object.castShadow)
      for (const m of materials) m.shadowSide = THREE.DoubleSide;
  });
  sun.castShadow = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.enabled = true;
  return () => {
    renderer.shadowMap.enabled = false;
    sun.castShadow = false;
    shadow.dispose();
    shadow.map = null;
    sun.target.removeFromParent();
    sun.target.position.set(0, 0, 0);
    sun.target.updateMatrixWorld();
    sun.position.copy(original.position);
    sun.color.copy(original.color);
    sun.intensity = original.intensity;
    headlight.intensity = original.headlight;
  };
};
