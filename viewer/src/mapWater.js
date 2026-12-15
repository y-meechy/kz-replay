import * as THREE from "three";

// The export has a flat opaque plane but no water depth or reflection probes.
// Approximate a shallow column using the material's absorption colour, then
// reflect the same sky the viewer draws. Waves follow replay time through seeks.
export const configureWater = (material, uniforms) => {
  if (material.userData.kzSourceShading?.shader !== "csgo_water_fancy.vfx")
    return false;
  const { VectorParams, FloatParams = {} } = material.userData.vmat;
  const decay = VectorParams?.g_vWaterDecayColor;
  if (
    !Array.isArray(decay) ||
    decay.length < 3 ||
    !decay.slice(0, 3).every(Number.isFinite)
  )
    return false;
  const parameter = (name, fallback, max) => {
    const value = FloatParams[name];
    return Number.isFinite(value)
      ? THREE.MathUtils.clamp(value, 0, max)
      : fallback;
  };
  material.color.multiply(
    new THREE.Color().setRGB(...decay.slice(0, 3), THREE.SRGBColorSpace),
  );
  material.vertexColors = false;
  material.roughness = parameter("g_flWaterRoughnessMin", 0.3, 1);
  material.needsUpdate = true;
  const previous = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => key + ":kz-water-v1";
  material.onBeforeCompile = function (shader, renderer) {
    previous.call(this, shader, renderer);
    Object.assign(shader.uniforms, uniforms, {
      kzWaveSpeed: { value: parameter("g_flWavesSpeed", 1, 10) },
      kzWaveStrength: { value: parameter("g_flWavesNormalStrength", 1, 4) },
      kzReflectance: { value: parameter("g_flReflectance", 0.02, 1) },
      kzFresnel: {
        value: Math.max(1, parameter("g_flFresnelExponent", 5, 16)),
      },
    });
    shader.vertexShader =
      "varying vec2 kzWaterPosition;\n" +
      shader.vertexShader.replace(
        "#include <project_vertex>",
        `#include <project_vertex>
      kzWaterPosition = (modelMatrix * vec4(transformed, 1.0)).xz;`,
      );
    shader.fragmentShader =
      `
      varying vec2 kzWaterPosition;
      uniform sampler2D kzSky;
      uniform float kzTime, kzSkyYaw, kzWaveSpeed, kzWaveStrength, kzReflectance, kzFresnel;
      float kzHash(vec2 cell) {
        vec3 q = fract(cell.xyx * vec3(.1031, .1030, .0973));
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      // Analytic slope of a smooth noise field in world space. Adjacent water
      // meshes meet seamlessly even when the exporter split their UV islands.
      vec2 kzSlope(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f*f*(3.0 - 2.0*f);
        float a = kzHash(i), b = kzHash(i+vec2(1,0));
        float c = kzHash(i+vec2(0,1)), d = kzHash(i+1.0);
        return 6.0*f*(1.0-f)*(vec2(b-a,c-a) + (a-b-c+d)*u.yx);
      }
    ` +
      shader.fragmentShader
        .replace(
          "#include <normal_fragment_maps>",
          `
      #include <normal_fragment_maps>
      vec2 p = kzWaterPosition;
      float t = kzTime * kzWaveSpeed;
      // Cross waves with a slower swell. Fade the small ripples before they alias.
      float footprint = length(fwidth(p));
      vec2 swell = kzSlope(p * .032 + t*vec2(.13,-.09));
      vec2 ripple = kzSlope(p * vec2(.09,.15) + .22*swell + t*vec2(-.24,.32));
      vec2 fine = kzSlope(p * vec2(.22,.37) + .2*ripple + t*vec2(.35,.52));
      vec2 slope = .082*swell + .105*ripple*(1.0-smoothstep(1.0,6.0,footprint))
                   + .062*fine*(1.0-smoothstep(.35,2.4,footprint));
      slope *= kzWaveStrength;
      normal = normalize(normal + mat3(viewMatrix)*vec3(slope.x,0.,slope.y));
    `,
        )
        .replace(
          "#include <opaque_fragment>",
          `
      vec3 ray = inverseTransformDirection(reflect(-geometryViewDir,normal),viewMatrix);
      vec2 uvSky = equirectUv(ray);
      uvSky.x = fract(uvSky.x + kzSkyYaw);
      float fresnel = mix(kzReflectance,1.0,pow(1.0-saturate(dot(normal,geometryViewDir)),kzFresnel));
      outgoingLight = mix(outgoingLight,texture2D(kzSky,uvSky).rgb,fresnel);
      #include <opaque_fragment>`,
        );
  };
  return true;
};
