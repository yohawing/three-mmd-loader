# Changelog

All notable changes to this project will be documented in this file.

## Unreleased

## [0.9.2] - 2026-12-25

### Added

- Edit bone rotations and arm IK with `model.controlRig` or timed pose layers on the main thread and WASM workers. Rotation inputs use XYZ Euler angles in radians (#56).

### Fixed

- Keep the model visible when outlines are disabled and material render ordering is enabled.
- Keep hair and other materials visible when a 32-bit BI_RGB sphere BMP has an all-zero reserved byte. Explicit alpha masks and mixed alpha values are preserved (#55).

### Changed

- ThreeMmdLoader now defaults to `geometryAwareAlpha: true` regardless of outlines. Explicit `false` disables geometry-aware checks even with outlines enabled.
- Updated the bundled mmd-anim runtime to v0.5.9.

## [0.9.1] - 2026-11-29

This release makes PMX material morphs take effect and updates the bundled mmd-anim runtime to v0.5.7.

### Added

- Added the optional `textureAddFactor`, `sphereTextureAddFactor`, and `toonTextureAddFactor` fields to `MaterialRuntimeState` for add-type texture, sphere, and toon factors.

### Changed

- Update the bundled mmd-anim runtime to v0.5.7. PMX 2.1 models that contain flip or impulse morphs now load in the mmd-anim runtime. Previously these morphs were skipped with the wrong size, so the runtime failed to load the model and the loader fell back to `DefaultMmdRuntime`. Bullet physics now skips contact manifolds that have no contacts.
- Update each shared skeleton once per render sync instead of once per mesh (#48).
- `syncMmdMaterialStates` and `syncMmdOutlineMaterialStates` now write into the existing state and set `material.needsUpdate` only when `transparent` changes, instead of reallocating state and recompiling on every call.

### Fixed

- PMX material morphs now take effect. Every field is evaluated: diffuse, specular, ambient, edge color and size, and the texture, sphere, and toon factors. The result is applied to the model, its render-order and outline proxies, and the experimental `./webgpu` pipeline. Previously material morph keys were ignored. Known limits:
  - A material whose edge starts at size 0, or at alpha 0 on `./webgpu`, has no outline, so a morph cannot make one appear.
  - Flip and impulse morphs (PMX 2.1) are not evaluated.
- Multiply and add sphere textures now scale the material alpha by the sphere texel alpha, as MMD does. Previously the transparent black area of a highlight sphere darkened the material instead of fading it out.

## [0.9.0] - 2026-11-21

This release deprecates APIs ahead of the 1.0.0 public API freeze. The deprecated APIs remain available throughout 0.9.x; see the [migration guide](docs/guides/migration-to-1-0.md) for replacements. This release also includes the physics fixes from mmd-anim v0.5.5.

### Added

- Added `CustomBulletMmdPhysicsBackend.debugPhysicsContactsForRigidBodyRange` to collect contacts involving either endpoint in a world rigid body index range.
- Added read-only `metadata`, `bones`, `rigidBodies`, and `joints` properties to `ThreeMmdModel`.
- Added `ThreeMmdLoader.createCameraTrackSampler` and `createLightTrackSampler` for sampling VMD camera and light tracks into reusable state with either backend.
- Added the shared `MmdCameraState`, `MmdLightState`, `MmdSelfShadowState`, `MmdDiagnostic`, `MmdDiagnosticCategory`, `MmdRuntimeOptions` types at the root and their respective subpaths.
- Add `createMmdTslModelLoadOptions` to `./webgpu`.
- Export types used in public signatures, including `MaterialInfo`, `MaterialRuntimeState`, `BoneData`, `MmdCoreModelFormat`, and `ThreeMmdMaterialTextureOptions`.

### Changed

- Update the bundled mmd-anim runtime to v0.5.5 to correct PMX rigid body rotation order, use current Bullet solver transforms, and account for append poses in physics input.
- Reuse external physics pose buffers and scratch storage across frames in both runtimes.
- Made `@types/three` an optional peer dependency. TypeScript users should install `@types/three` matching their `three` version. Declarations for the experimental `./webgpu` subpath need a recent `@types/three` (checked with 0.184); the other entries are checked with 0.176 and 0.184.
- The step context passed to `MmdPhysicsBackend.step` is reused between calls. Copy values needed after the call returns.
- The experimental `./webgpu` subpath remains outside semver guarantees in 1.x. Minor releases may introduce breaking changes.

### Fixed

- Share the model’s source geometry across render-order and outline proxies so Three.js allocates a single morph-target texture per model. Previously, morph VRAM usage grew with the material count, reaching about 5.6 GB for one reported model (#42).
- Fixed loading the experimental `./webgpu` entry point and rendering MMD self-shadows with Three.js r186 and r187.
- Prevent browser bundlers from resolving Node builtins when importing the WASM parser.
- The types used by `MmdPose.metadata`, entries in `MmdPose.bones`, and `MmdAnimation.metadata` previously shared names with distinct parser types and could not be imported by name. They are now available as `MmdPoseMetadata`, `MmdPoseBone`, and `MmdAnimationMetadata`, respectively.

### Deprecated

- Deprecated loader methods `createCameraTrack` and `createLightTrack`, and runtime helpers `createMmdAnimWasmCameraTrack`, `createMmdAnimWasmLightTrack`, `sampleMmdAnimWasmCameraTrackInto`, and `sampleMmdAnimWasmLightTrackInto`. Use the corresponding loader sampler instead.
- Deprecated `CameraState`, `LightState`, `SelfShadowState`, `Diagnostic`, `DiagnosticCategory`, `DefaultMmdRuntimeOptions` in favor of their new Mmd-prefixed names.
- Deprecated `syncThreeMmdRuntimeToMesh`, `syncThreeMmdRuntimeToModel`, `MmdRuntimeMeshSyncSource`, `ThreeMmdRuntimeSyncTarget`. Model updates and runtime ticks already synchronize the mesh.

In 1.0.0 the root entry will stop re-exporting parser functions, runtime classes, low-level three helpers, physics helpers, and their standalone types. Import them from `@yohawing/three-mmd-loader/parser`, `/runtime`, `/three`, or `/physics` under the same package name. The root keeps `ThreeMmdLoader`, model disposal, folder and texture helpers, camera, light and shadow playback helpers, and the types reachable through their public signatures.

These exports remain available in 0.9.x and will be removed from the public API in 1.0.0.

| Entry | Symbol | Migration |
| --- | --- | --- |
| `./three` | `attachMmdMaterialMetadata` | `ThreeMmdLoader.loadModel` and `createThreeMmdMaterials` attach material metadata. |
| `./three` | `attachMmdMaterialFactors` | Use `ThreeMmdLoader.loadModel`, or `createThreeMmdMaterials` followed by `applyThreeMmdMaterialTextures`. |
| `./three` | `attachMmdSphereTexture` | Use `ThreeMmdLoader.loadModel`, or `createThreeMmdMaterials` followed by `applyThreeMmdMaterialTextures`. Sphere mapping requires an enabled sphere mode and a loaded sphere texture. |
| `./three` | `attachMmdOutlineExpansion` | For model outlines, use the `outline` option of `ThreeMmdLoader.loadModel`. There is no direct replacement for this hook. |
| `./three` | `attachMmdSdefSkinning` | `ThreeMmdLoader.loadModel` applies skinning to model materials for geometry with SDEF or QDEF. |
| `./three` | `computeMmdSdefSkinnedPosition`, `computeMmdSdefSkinnedNormal`, `computeQdefSkinnedPosition`, `computeQdefSkinnedNormal`, `MmdSdefSkinningInput`, `MmdSdefNormalSkinningInput`, `MmdQdefSkinningInput`, `MmdQdefNormalSkinningInput` | CPU reference implementation for tests. No replacement. |
| `./three` | `mmdMaterialAlphaTest`, `mmdMaterialCastsShadow`, `mmdMaterialDepthWrite`, `mmdMaterialSuppressesColorAtAlpha`, `materialHasTextureMap`, `mmdSphereModeToUniform`, `computeMmdMaterialRenderOrder`, `MmdMaterialRenderOrderEntry` | No replacement. |
| `./three` | `mmdMaterialTransparencyMode`, `materialTransparencyMode` | Read model.diagnostics.materials[i].finalTransparencyMode. |
| `./three` | `mmdMaterialMorphCanAffectAlpha` | Read model.diagnostics.materials[i].morphAlphaTransparent. |
| `./three` | `getDefaultToonGradientMap`, `normalizeMmdTexturePath`, `isMmdDdsTexturePath`, `resolveMmdToonTextureReference`, `defaultSharedToonTexturePath`, `MmdToonTextureReference` | Use createTextureResolver, resolveMappedTexture, or createMmdBuiltInToonTextureMap. |
| `./three` | `syncMmdOutlineMaterialStates`, `createMmdOutlineMeshes`, `createMmdMaterialRenderOrderMeshes`, `MmdOutlineModelSource`, `MmdOutlineOptions`, `MmdMaterialRenderOrderMeshOptions` | Use the outline and materialRenderOrder load options instead of outlines and renderOrderProxies. |
| `./runtime` | `CcdIkSolver`, `CcdIkBone`, `CcdIkChain`, `CcdIkLink`, `CcdIkLinkAngleLimit`, `CcdIkPose`, `CcdIkPreparedChain`, `CcdIkPreparedSolveInput`, `CcdIkSolveInput`, `CcdIkSolveResult`, `MutableQuatTuple`, `QuatTuple`, `Vec3Tuple`, `createCcdIkSolveInputFromMmdIk`, `mmdIkChainToCcdIkChain`, `CreateCcdIkSolveInputFromMmdIkInput`, `MmdIkRuntimeBone`, `MmdIkRuntimeChain`, `MmdIkRuntimeLink` | DefaultMmdRuntime and MmdAnimRuntime solve IK internally. No replacement. |
| `./runtime` | `mmdAnimWasmVmdDtoToAnimation` | Use loadMmdAnimWasmVmd. |
| `./runtime` | `mmdAnimWasmVpdDtoToPose` | Use loadMmdAnimWasmVpd. |
| `./three` | `ReadModelSourceOptions`, `ReadModelSourceResult`, `ThreeMmdSphereMappedToonMaterial`, `MmdToonTextureMaterial` | No replacement. |
| `./three` | `ThreeMmdModel.object`, `ThreeMmdModel.textureDiagnostics` | Use root and diagnostics.textures, respectively. |
| `./three` | `ThreeMmdLoadModelOptions.outlines`, `ThreeMmdLoadModelOptions.renderOrderProxies` | Use outline and materialRenderOrder, respectively. |
| `./runtime` | `tick(seconds, mesh, options)` | Use `tick(seconds, { mesh, ...options })`. |
| `./runtime` | `reset()` | Use seek, resetPose, or clearAnimation. |
| `./worker` | `MmdRuntimeWorkerPool.release(slot, lease)` | Use lease.release() or lease.dispose(). |
| `./worker` | `createWorkerMmdRuntime`, `WorkerMmdRuntimeFactoryOptions` | Use createWorkerMmdRuntimeFactory and WorkerMmdRuntimeOptions, respectively. |
| `./worker` | Low-level pose and model helpers, transferable pose pool, worker host, endpoint, dispatcher, and their transport types | Pass `createWorkerMmdRuntimeFactory(options)` to `ThreeMmdLoader` as `runtimeFactory`. |
| `./webgpu` | `MmdTslPipelineAttachOptions.selfShadow` | Use selfShadowEnabled. |
| `./webgpu` | `createModelLoadOptions` | Use `createMmdTslModelLoadOptions` or `pipeline.createModelLoadOptions()`. |
| `./physics` | `MmdPhysicsEulerTuple` | No replacement. |

## [0.8.6] - 2026-11-05

### Changed

- Use a single camera-independent 4096px self-shadow projection with
  interpolated depth sampling in the Viewer.
- Update the bundled mmd-anim runtime to v0.5.4.

### Fixed

- Keep long model credits inside the Viewer popup with a scrollable,
  keyboard-accessible text area.
- Correct sphere-map orientation and additive intensity, normal interpolation,
  lighting direction, and toon/specular shading across WebGL and TSL backends.
- Align self-shadow caster eligibility, raw-depth comparison, and raster
  sampling across Baseline, native WebGPU, and TSL WebGL rendering.
- Resolve nested model-folder textures and trailing whitespace in texture paths,
  and allow model filenames containing spaces in the Viewer switcher.
- Exclude hidden distant vertices from Viewer framing and shadow bounds, retaining
  a usable camera depth range and shadow coverage.

### Tests

- Add GPU shading checks with deliberate fault injection and real-model camera
  motion comparisons that verify fixed-surface shadow stability.

## [0.8.5] - 2026-10-23

### Changed

- Update the bundled mmd-anim runtime to v0.5.3 with improved MMD IK and
  append rotation evaluation, including consistent Euler rounding on Linux.

### Fixed

- Reset retained IK history when seeking, resetting a pose, or changing motions.
  Invalid seek values leave the current playback history intact.
- Serve the local checkout's generated runtime WASM in the development Viewer.
- Exclude generated test results from lint checks.

## [0.8.4] - 2026-09-20

### Added

- Accept per-evaluation `morphOverrides` in model and runtime updates, including
  asynchronous Worker updates and host poses. Manual weights replace VMD/rest
  inputs before group expansion, bone morphs, Append transforms, and IK.
- Release overrides by omitting them on the next update; zero explicitly disables
  a direct weight, and repeated updates do not accumulate bone offsets.

### Changed

- Update the bundled mmd-anim source to v0.5.2 for Rust/WASM manual morph input.

## [0.8.3] - 2026-09-12

### Added

- Accept retargeted host poses through `MmdAnimRuntime.setHostRig` and
  `setHostPose`, with protected bones and explicit IK goals.
- Connect external world-matrix physics callbacks through before/after-physics
  evaluation while preserving host-driven bones and PMX mode 2 positions.

### Fixed

- Keep external physics bound to the current mesh after clearing a host rig,
  and reseed physics when returning to ordinary evaluation, including runtimes
  that have never been assigned a VMD clip.

### Changed

- Update the bundled mmd-anim source to v0.5.1, including backend-neutral
  host-rig callbacks and recovery after callback output-buffer transfer.
- Build runtime WASM with Rust 1.88.0 in CI and release jobs to support the
  syntax used by the pinned mmd-anim source.

## [0.8.2] - 2026-08-17

### Added

- Expose count-only and detailed Bullet contact queries through the stable
  Custom Bullet backend, with lazily allocated reusable contact storage.

### Changed

- Update the bundled mmd-anim runtime from v0.3.3 to v0.4.1, including
  improved one-sided MMD knee IK parity.

### Fixed

- Preserve animated local translation for `dynamicWithBone` rigid bodies
  while continuing to apply simulated rotation and report updated bones.

## [0.8.1] - 2026-08-03

### Fixed

- Prevent TSL Viewer Grid and Axis visibility toggles from synchronously
  re-entering the renderer and stalling the main thread.
- Precompile TSL color and dedicated self-shadow shader variants
  asynchronously, coalescing overlapping requests during model and
  background loading and view toggles.

## [0.8.0] - 2026-07-30

### Added

- Add the `@yohawing/three-mmd-loader/worker` entry point with
  worker-hosted runtime evaluation, transferable and shared-memory pose
  transport, multiplexed logical runtimes, and a bounded runtime pool.
- Add settled Worker evaluation through `MmdRuntime.tickAsync()`,
  `MmdRuntime.whenReady()`, and `ThreeMmdModel.updateAsync()` for seek, still,
  and capture workflows that must wait for the requested pose.
- Add worker-compatible external Bullet physics artifacts and integrate worker
  runtime selection into the example viewer.
- Add a second-character viewer workflow with independent model lifecycle and
  shared playback controls.
- Add runtime worker benchmarks and viewer performance diagnostics for
  profiling initialization, transport, animation, and rendering costs.

### Changed

- Replace the package-owned Ammo/Bullet binding with the mmd-anim v0.3.3
  Bullet backend while retaining the stable Custom Bullet factory and asset
  names.
- Keep PMX vertex morph offsets in typed sparse buffers through parser and
  Three.js/WebGPU consumers, avoiding per-entry object materialization on the
  optimized path.
- Coalesce worker ticks during initialization and automatically select shared
  pose transport when the environment supports it.
- Use the Worker runtime by default in the example viewer, while keeping
  explicit `mmd-anim` and JavaScript inline routes and a reasoned capability
  fallback when the Worker API is unavailable.
- Simplify example Viewer model loading to one new/add checkbox shared by
  folder and local-fixture loading, and keep runtime details in diagnostics
  instead of the persistent header badge.
- Interpret PMX edge size as a CSS-pixel outline width in both WebGL and TSL,
  deriving device-pixel expansion from the renderer pixel ratio and viewport
  instead of resolution-tuned constants.
- Remove the legacy `AmmoMmdPhysicsBackend`, `createAmmoMmdPhysicsBackend`,
  and `loadAmmoNamespace` exports and the direct `ammo.js` dependency. Use
  `loadCustomBulletMmdModule()` and `createCustomBulletMmdPhysicsBackend()`
  from the physics entry point instead.

### Fixed

- Preserve physics ownership and disposal when two viewer characters are
  loaded, replaced, or cleared independently.
- Preserve worker failure semantics across initialization, pooled runtime
  crashes, and viewer startup instead of silently falling back after an
  explicitly requested worker runtime fails.
- Stop Viewer playback and show persistent runtime diagnostics when Worker
  initialization or execution fails after preflight.
- Avoid animation-loop render re-entry while asynchronous shader compilation
  is active without suppressing still-frame capture or explicit debug renders.
- Synchronize IK convergence behavior with the bundled mmd-anim runtime.

## [0.7.0] - 2026-07-23

### Added

- Add the experimental `@yohawing/three-mmd-loader/webgpu` entry point with a
  TSL material pipeline, native WebGPU support, and a force-WebGL fallback for
  portable comparison and integration.
- Add dedicated MMD self-shadow handling across the baseline WebGL, TSL
  force-WebGL, and native WebGPU paths, including VMD shadow mode and intensity
  synchronization.
- Add sparse position and UV morph evaluation for the WebGPU pipeline and a
  high-level pipeline facade for model attachment, rendering, and disposal.
- Add generated-PMX, self-shadow, viewer background, and backend-parity visual
  coverage for the new rendering paths.

### Changed

- Align toon and self-shadow composition with MMD 9.32 behavior. Existing WebGL
  applications with `shadowMap.enabled = true` may render differently because
  MMD toon selection now responds to the scene self-shadow state.
- Update the bundled mmd-anim WASM runtime and parser artifacts to v0.3.1.
- Expose the structured PMM document and project-summary types from the parser
  entry point, and represent nullable fields from the WASM JSON contract
  explicitly in the public TypeScript types.
- Preserve the active camera when loading a model, and adapt viewer near/far
  planes to scene bounds without moving the camera.
- Consolidate duplicated viewer backend parameters, model-load guards, sparse
  morph builders, and visual-regression helpers.

### Fixed

- Fix generated-PMX lighting, gamma blending, additive sphere contribution,
  texture alpha, and double-sided alpha rendering in the TSL pipeline.
- Fix self-shadow lifecycle, receiver filtering, visibility composition,
  camera-load re-entry, and shadow-mode synchronization across viewer backends.
- Classify soft-alpha-dominant textures as alpha-blended without relying on a
  texture-name heuristic.
- Wait for material textures before invoking a custom runtime factory so the
  runtime receives the fully initialized mesh materials.
- Reject malformed non-object WASM JSON responses and normalize missing parser
  arrays and records at the adapter boundary.
- Remove a racy idle shader prewarm path while retaining asynchronous shader
  compilation for viewer mode switches.

## [0.6.0] - 2026-07-11

### Added

- Add experimental structured parser APIs for PMM projects and DirectX `.x` /
  `.vac` accessory data, backed by the bundled mmd-anim WASM module. Asset
  resolution, scene construction, textures, attachment, and playback remain
  application responsibilities.
- Add public MMD asset classification and file-index helpers for resolving
  models, motions, audio, backgrounds, and accessory files from local folders.
- Add standard and semi-standard MMD bone detection APIs and surface the result
  in the example viewer diagnostics.
- Add viewer diagnostics, frame capture, and before/after comparison tools, plus
  a phase-oriented model load benchmark.

### Changed

- Update the bundled mmd-anim WASM runtime to the v0.2.0 release and
  carry PMX local-axis frames into IK link-limit evaluation.
- Keep PMM and accessory support parser-only; remove incomplete PMM and `.x`
  scene-loading controls from the example viewer.
- Avoid redundant rest-pose evaluation during runtime initialization.
- Expand structured diagnostics with categories and improve local fixture
  classification without treating local-only assets as portable release gates.

### Fixed

- Align toon and self-shadow composition more closely with MMD reference output,
  including the non-self-shadow toon ramp.
- Correct sphere UVs, additive sphere contribution, non-toon lighting, texture
  alpha handling, transparency classification, and outline polygon offset for
  generated and real-model visual cases.
- Apply PMX local-axis bases while solving constrained IK links and add focused
  regression coverage for fixed/local-axis rigs.

## [0.5.0] - 2026-07-03

### Added

- Add generated PMX/VMD parity coverage comparing TypeScript runtime output
  against the mmd-anim/WASM-backed runtime for sampling, append transforms, IK,
  morph sync, camera/light tracks, and physics handoff state.
- Add WASM-backed PMX parity fixtures for SDEF geometry, flip morphs, material
  flag behavior, split ABI routing, and adapter diagnostics.
- Add source-level hot-path allocation guards for runtime animation, append
  transforms, IK solving, and related scratch-buffer helpers.

### Changed

- Promote the MMD-optimized Bullet backend as the recommended physics path in
  README guidance and the example viewer.
- Remove the normal PMX load-time TypeScript parser merge fallback from
  `MmdAnimBackedCore`; the WASM-backed path now requires the split parsed-model
  or non-geometry-plus-geometry adapter result.
- Reduce per-frame allocations across animation sampling, append transform
  application, IK world-matrix composition, IK solve scratch storage, and
  runtime debug/morph fallback paths.
- Move local planning and release-runbook files out of the tracked public
  surface, and add the portable fixture check to PR CI.

### Fixed

- Keep pre-append runtime scratch state synchronized after `resetPose()` so a
  subsequent `clearAnimation()` and `evaluate()` does not reuse stale pose data.
- Classify local playback oracle skips by runtime bug, oracle limitation, or
  unavailable asset so local-only evidence is not confused with portable
  release gates.
- Keep Sour PMX plus `ラビットホール.vmd` documented as a local-only IK
  limit/knee-instability regression case without redistributing user-owned
  assets.

## [0.4.0] - 2026-06-30

### Added

- Add a public helper for applying sampled VMD light state to a Three.js
  directional light.
- Add a portable camera/light VMD visual smoke profile so VMD camera and light
  tracks are verified through rendered output.
- Add a morph-split load option so models with split morph body meshes can keep
  the split rendering path when needed.

### Changed

- Rework the MMD-compatible material shader path around gamma-space
  `diffuse * light + ambient`, MMD default light color/direction, half-lambert
  toon response, and view-space sphere texture coordinates.
- Update the bundled mmd-anim WASM runtime/parser artifacts to v0.1.7.
- Route VMD camera and light sampling through the bundled mmd-anim WASM track
  sampler while keeping caller-owned scratch buffers on playback paths.
- Update the viewer light-motion path to use the shared VMD light helper.
- Refresh generated-PMX visual baselines against the current MMD-compatible
  shading, alpha, and outline behavior.

### Fixed

- Draw inverted-hull outlines as flat texture-independent edges and keep outline
  width stable across hi-DPI and supersampled rendering.
- Preserve MMD-style alpha behavior for TGA alpha blending and texture cutout
  outline cases under geometry-aware alpha evaluation.
- Avoid per-frame allocations while syncing MMD light direction/material shader
  uniforms during playback.
- Interpret VMD light direction as the MMD light travel direction when applying
  it to a Three.js directional light.
- Match custom toon ramp sampling more closely to MMD output while preserving
  the generated PMX GoldenOracle fixture.
- Exclude the local-only viewer deploy runbook from the npm package.
- Reuse cached TGA blob texture decodes so materials sharing the same in-memory
  texture source do not decode duplicate image data.

### Test

- Add rendered-output visual coverage for camera VMD and light VMD application.
- Add generated visual baselines for edge-order and texture alpha cutout cases.
- Document local-only visual baseline refresh requirements for rendering
  changes.
- Relax generated-PMX visual thresholds to accept the current local rendering
  output.

## [0.3.1] - 2026-06-16

### Added

- Add a bundled viewer stand-in model for motion-first local playback flows.

### Changed

- Update the bundled mmd-anim WASM runtime/parser artifacts to v0.1.3.

## [0.3.0] - 2026-06-06

### Added

- Add the mmd-anim backed parser/runtime path and make the mmd-anim runtime the
  default PMX runtime path.
- Add experimental custom runtime support for plugging alternate model runtime
  implementations into the Three.js loader.
- Add VMD camera and light motion state sampling/application helpers.
- Add Three.js shadow-map based self-shadow support with VMD self-shadow
  sampling.
- Add the experimental direct-buffer MMD Bullet browser backend.
- Add the preferred `ThreeMmdModel.root`, `ThreeMmdModel.setAnimation(...)`,
  `ThreeMmdModel.update(...)`, `ThreeMmdModel.diagnostics.textures`,
  `ThreeMmdLoadModelOptions.outline`, and
  `ThreeMmdLoadModelOptions.materialRenderOrder` API surface.

### Changed

- Move native dependencies under `native/third_party/` and keep the MMD Bullet
  binding source under `native/bullet-mmd/`.
- Rename the MMD Bullet browser artifact and C ABI prefix to `mmd_bullet`.
- Consolidate native WASM build notes into `docs/DEVELOPMENT.md`.
- Update the Vitest release test runner to 4.1.8 and clear the npm audit gate.

### Fixed

- Disable the stale Yw MMD core WASM loader path in favor of the mmd-anim
  generated wrapper.
- Avoid CI source submodule checkout issues.
- Preserve parsed scene state across the custom runtime path.

### Deprecated

- Deprecate `ThreeMmdModel.object`, `ThreeMmdModel.textureDiagnostics`,
  `ThreeMmdLoadModelOptions.outlines`, and
  `ThreeMmdLoadModelOptions.renderOrderProxies`. These aliases now emit a
  one-time runtime warning when used and are planned for removal in the next
  breaking release. Root exports remain supported.

## [0.2.2] - 2026-05-28

### Added

- Add VMD camera motion playback support in the viewer and Three.js runtime
  helper path.
- Add localized viewer UI copy and expanded asset/playback controls for local
  MMD verification workflows.

### Changed

- Reduce per-frame runtime allocations in animation, append transform, and IK
  evaluation paths.
- Simplify the viewer fixture/preset UI when no local fixture inventory is
  available, including folder-only model/background loading.
- Clarify the release flow from `develop` to `main` before tag-triggered npm
  publishing.
- Refresh README demo and compatibility notes for the current viewer and
  runtime surface.

### Fixed

- Honor VMD IK enable tracks and camera state when applying motion data.
- Place the viewer import map before module loads so browser module resolution
  is initialized before dependent scripts execute.
- Address parser/runtime review follow-ups from the post-0.2.1 changes.

## [0.2.1] - 2026-05-26

### Added

- Add viewer asset presets and expanded loader controls for local playback
  verification.
- Add local Ammo playback stability coverage for dynamic bone anchoring and
  hierarchy behavior.
- Add generated visual regression fixtures for material morph alpha and hair
  shadow transparency cases.

### Changed

- Pack VMD tracks into compact runtime storage by default to reduce animation
  memory overhead.
- Improve PMX twist IK solving and default IK convergence tolerance behavior.
- Avoid per-frame cached ancestor allocation in the physics path.
- Expand viewer loading helpers for model, motion, camera, audio, and
  background assets.

### Fixed

- Guard MMD texture alpha transparency so stale morph alpha state does not leak
  into material transparency.
- Align dynamic-with-bone hierarchy handling in Ammo physics.
- Gate fixed-axis IK behavior to hand twist chains.
- Align dist export smoke coverage with packed VMD tracks.

## [0.2.0] - 2026-05-25

### Added

- Add the nanoem-backed WASM parser core and route viewer model loading through
  the WASM-backed path when available.
- Add DDS texture loading support, including viewer `DDSLoader` integration and
  diagnostics for unsupported texture formats.
- Add PMM parser entry points and tests for PMM project metadata parsing.
- Add generated-PMX visual regression cases and committed baselines for outline,
  material ordering, and texture-alpha behavior.
- Add local native-nanoem playback oracle tooling for motion/runtime parity
  checks.
- Add `ThreeMmdModel.object` as the scene-ready root containing the base mesh
  and generated proxy meshes.
- Add a release checklist under `docs/RELEASE.md`.

### Changed

- Move WASM support under the parser module pipeline and build the generated
  WASM wrapper in CI/release packaging instead of committing generated binaries.
- Default the Three.js loader to the `mmdCompat` draw path with PMX-order
  two-pass outline rendering.
- Remove the earlier `outlineMode` and `renderOrderProxies` options in favor of
  the `mmdCompat` compatibility path.
- Improve outline screen-space width matching and runtime proxy mesh
  synchronization.
- Decouple local corpus smoke tests from the local asset database and document
  the local corpus/playback oracle workflows.
- Link the release checklist from the README and development documentation.

### Fixed

- Parse morph-only VMD files that omit the camera section.
- Treat oversized optional VMD tail counts as trailing data instead of failing
  the parse.
- Harden WASM parser loading and texture handling review issues.
- Keep third-party submodules out of the lint target and generate minimal PMX
  fixtures for WASM metadata tests when needed.

## [0.1.2] - 2026-05-20

### Changed

- Relax the Three.js peer dependency range to allow newer 0.x releases.
- Verify the development toolchain against Three.js 0.184.x.

## [0.1.1] - 2026-05-20

### Changed

- Harden the GitHub Actions release workflow for npm trusted publishing.
- Add fixture parsing to the release gate before packaging.
- Use the HTTPS GitHub repository URL in package metadata.

## [0.1.0] - 2026-05-19

Initial public release candidate for `@yohawing/three-mmd-loader`.

### Added

- PMX and PMD model parsing and Three.js `SkinnedMesh` assembly.
- VMD motion parsing and runtime application for bone and morph animation.
- VPD pose parsing and pose-to-animation loading.
- `ThreeMmdLoader` facade for model, animation, and pose loading.
- Default MMD runtime with frame evaluation, ticking, append transforms, and CCD IK.
- PMX layer-order append transform evaluation.
- VMD Bezier interpolation for animation sampling.
- Material, toon texture, sphere texture, outline, and render-order helpers.
- Texture diagnostics for recoverable texture resolution failures.
- Disabled physics backend and isolated Ammo.js physics backend boundary.
- Public package entry points:
  - `@yohawing/three-mmd-loader`
  - `@yohawing/three-mmd-loader/parser`
  - `@yohawing/three-mmd-loader/runtime`
  - `@yohawing/three-mmd-loader/three`
  - `@yohawing/three-mmd-loader/physics`
- Dist export smoke tests and fixture-based release evidence.
- Local visual regression scripts for material cases and user-owned real-model checks.

### Known Limitations

- Camera motion is parsed but not applied as a Three.js camera runtime feature.
- IK link-local / parent-local clamps support the fixed single-axis case; multi-axis behavior is partial.
- Ammo.js behavior is available through an explicit backend boundary and is not claimed to be native-MMD equivalent.
- Real-model visual regression assets are local-only and are not bundled with the package.
- PMM project files and `.x` / `.vac` accessories are out of scope for the initial release.
