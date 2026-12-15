# The map pipeline

`node bin/kzreplay.js map <name>` converts a Workshop map into a versioned bundle:
geometry and surface textures, linear HDR irradiance, independent direct-shadow
channels, and an HDR sky when available. Conversion uses
[ValveResourceFormat / Source 2 Viewer](https://github.com/ValveResourceFormat/ValveResourceFormat).

The default `web` profile is what a browser downloads. The full-resolution `fidelity`
profile is a diagnostic reference: on kz_grotto it produced a 347 MB GLB beside a
94 MB sky and 84–158 MB of lighting, which stalled or failed to load in the deployed
viewer. Do not bulk reconvert or deploy based on unit tests alone. See
[the evidence log](fidelity-log.md) and
[the capture/benchmark instructions](fidelity-capture.md).

## Tools

- Node 24 and `npm ci`.
- SteamCMD for anonymous Workshop downloads, unless `--workshop-dir` points at an
  already downloaded Workshop item.
- `tools/Source2Viewer-CLI`: the release pinned in the Dockerfile (20.1). 19.2 still
  works. 20.x writes a single-file glTF export flat beside `-o`; both layouts are read.
- `tools/DepotDownloader` and `xz` for missing base-game assets.
- KTX-Software 4.4.2 for GPU textures. The Dockerfile pins the Linux archive checksum.
  Default installation: `tools/KTX-Software-4.4.2-Linux-x86_64`. Set `KTX_TOKTX`
  to your platform's `toktx` executable, with `ktx` beside it, to override.

For chunk-level retrieval, `scripts/cs2-depot-key.py` prepares the local depot access
cache. Never commit that cache. Without chunk access, the existing downloader can
fetch whole archive parts. Asset rights remain with their authors; see
[third-party notices](third-party-notices.md).

## Conversion and publication

```sh
node bin/kzreplay.js map kz_grotto --workshop-id 3121168339 --keep-work
node bin/kzreplay.js map kz_grotto --workshop-id 3121168339 \
  --workshop-dir /path/to/workshop/content/730/3121168339 --keep-work
```

Three named profiles; every reduction is recorded in the manifest's `audit.dropped`:

- `web` (default) keeps every mesh, material, vertex colour and lightmap UV, and
  reduces only resolution and encoding: colour textures capped at 1024 as ETC1S,
  normal/roughness/occlusion data capped at 512 as UASTC; tangents,
  exporter-private and unreferenced UV sets dropped (Three derives tangents in
  the shader); the lighting atlas at the compiler's authored 4096 mip, whose
  native BC6H blocks ship unchanged, with the RGBM fallback and shadow atlas as
  lossless WebP; the HDR sky box-filtered to 2048×1024 half-float EXR.
- `fidelity` retains source resolution and every stream. Use it for comparison
  captures, not for publication. File size never triggers simplification.
- `legacy` explicitly selects the old geometry/texture reductions; it does **not**
  recreate the old tone-mapping pipeline.

`--texture-size`, `--lightmap-size` and `--sky-size` override a profile's values.
`--texture-compression source` retains source PNGs for compression comparisons.

1. Extract Workshop content, read world material references, and borrow missing
   base-game materials and texture dependencies.
2. Export glTF with Source 2 material metadata retained in `extras.vmat`.
3. Extract compiled lighting metadata, light entities and the actual sky material.
4. Repair verified exporter losses: source opacity for supported shaders, material
   extensions, and atlas UV scale for exporter revisions known not to bake it.
   Releases up to `LAST_VERIFIED_RELEASE` (`src/mapEnvironment.js`) were measured
   not to bake it; a newer release is assumed to match and logs a warning until
   `scripts/compare-lightmap-uvs.mjs` confirms it. `--exporter-lightmap-uvs
source|baked` overrides the detection.
5. Resize textures to the profile caps, encode colour to ETC1S and data maps to
   UASTC KTX2 with mipmaps, then pack geometry using meshopt. A later texture
   transform would decode meshopt again.
6. Publish a complete immutable revision directory, then atomically switch
   `<map>.assets.json`. Existing revisions and root legacy assets remain untouched.

Manifests record source VPK SHA-256, tool fingerprints/settings, file hashes,
dimensions/encodings, retention and unresolved gaps. The viewer resolves one revision
once: a broken published file must not borrow a sidecar from another revision.
An immutable revision GLB URL uses its sibling manifest for comparison or rollback.

## Lighting contract and known gaps

Pipeline 3 preserves supported unsigned BC6H irradiance blocks and authored mips in
a version-1 `.bc6` container, without decoding/recompressing their radiance. On
WebGL devices with BPTC support, the viewer loads this native atlas. Other devices
retain the same-resolution, explicitly ranged RGBM8 lossless-WebP fallback. A failed native
download also uses that same-generation fallback and records the reason in debug
output. No resolution reduction is hidden behind capability selection.

EXR decoding reverses rows for Three's ordinary texture convention. Atlas conversion
now reverses those rows back because exported Source atlas UVs are unchanged.
This correction does not apply to equirectangular skies, whose north pole maps to
v=1 in Three. See [native-HDR validation](fidelity/native-hdr.md).

Neither path tone-maps during conversion. Native BC6H preserves the original engine
quantization and filters linear radiance. WebP losslessness does not make RGBM
quantization or interpolation lossless; fallback filtering remains a known gap.

Direct-shadow RGBA contains four independent shadow amounts, not colour plus opacity.
For supported v8.2–v8.4 maps, the sun's assigned channel gives visibility as
`1 - dot(shadows, oneHotMask)`. Direction, colour and brightness come from
`light_environment`, not atlas statistics. Unsupported versions are recorded gaps.
Source baked diffuse and Three's Lambert irradiance use different units; the shader
bridges those units with PI.

Pipeline version 4 keeps the atlas coordinates on merged world fragments even
when their exported names have no matching material table entry. For world
meshes with detail coordinates in UV1 and a lightmap in UV2, conversion moves
the atlas to UV1 before applying the map scale and trimming unused attributes.
An explicit texture binding takes priority. Check the coverage counts in
`audit.trim.lightmap` after rebuilding with `node bin/kzreplay.js map <name>`.
The Grotto web build went from 135 to 941 lightmapped surfaces out of 946.

Versioned lightmapped surfaces exclude scene lights. When no environment map is
bound, metals use the baked irradiance to estimate incoming radiance. This
retains roughness and viewing angle but cannot show local reflected objects.
In sunlit maps a small
hemisphere fill preserves detail at fixed exposure. On older bundles where
most surfaces lack atlas coordinates, the viewer renders one static shadow map
around the replay route using the authored sun direction and colour. It costs
an additional depth pass at load time and a filtered shadow lookup on receivers.
Outside the route bounds this approximation can miss shadows. Rebuild the map
to get the authored shadows and indirect lighting.

Foliage uses vertex alpha for ambient occlusion when the material requests it.
The other channels carry animation data. Supported water surfaces combine
the material's fog and decay colours with a sky reflection and ripples driven
by replay time. This approximates water depth and omits local reflections.
Directional irradiance, light probes, local lights, fog, terrain blends, 3D
skyboxes and character lighting remain under review.

Sky extraction searches Workshop content before the base-game cache, retaining EXR
radiance and authored material tint/exposure bias. Display tone mapping occurs after
surfaces and sky. Actual CS2 exposure and orientation need matched references;
synthetic shader tests cannot establish them.

## Compatibility and caching

New corrections require reconversion. Legacy assets remain supported but cannot
recover channels already discarded from their textures. The stable manifest uses
`no-cache`; revision assets use immutable caching. The nightly refresh compares each active revision with
`MAP_PIPELINE_VERSION`. It processes new and republished maps first, then upgrades
older bundles and legacy GLBs within the remaining time budget. A failed
upgrade leaves the previous revision playable and records `upgradeError` in
`geometry.json`. A new pipeline version, exporter release or Workshop checksum
resets the retry limit.

## When a new map will not convert

Maps compiled after a Source 2 update can fail with `Unknown KVType` or another
`UnexpectedMagicException`: the map is newer than Source2Viewer. The log says so in
plain words. The `Source2Viewer update` workflow opens a pull request for each new
release every Monday. Failed tries are counted per converter release, so merging
that update retries every map that was given up on at the next nightly refresh.
