import type { MaterialRuntimeState } from "../parser/model/modelTypes.js";
import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";

import { mmdMaterialDepthWrite, mmdMaterialSuppressesColorAtAlpha } from "../three/material/material-metadata.js";
import { clampColor } from "../three/utils.js";

/** @experimental */
export const MMD_TSL_DEFAULT_LIGHT_COLOR = 154 / 255;
/** @experimental */
export const MMD_TSL_DEFAULT_TOON_COORD_OFFSET = 0.45;

const defaultLightDirection = new THREE.Vector3(0.5, 1.0, 0.5).normalize();

// Add-type material morph texture factors (identity (0,0,0,0)). Kept off the public
// MmdTslMaterialUniforms interface and keyed by its instance instead.
interface MmdTslTextureAddFactors {
  readonly texture: THREE.Vector4;
  readonly sphere: THREE.Vector4;
  readonly toon: THREE.Vector4;
}
const textureAddFactorsByUniforms = new WeakMap<MmdTslMaterialUniforms, MmdTslTextureAddFactors>();

function textureAddFactorsFor(uniforms: MmdTslMaterialUniforms): MmdTslTextureAddFactors {
  let factors = textureAddFactorsByUniforms.get(uniforms);
  if (!factors) {
    factors = {
      texture: new THREE.Vector4(0, 0, 0, 0),
      sphere: new THREE.Vector4(0, 0, 0, 0),
      toon: new THREE.Vector4(0, 0, 0, 0)
    };
    textureAddFactorsByUniforms.set(uniforms, factors);
  }
  return factors;
}

/** saba mmd.frag ComputeTexAddFactor; f = (0,0,0,0) is the identity on [0, 1]. */
function applyTextureAddFactor(color: THREE.Node<"vec3">, factor: THREE.Node<"vec4">): THREE.Node<"vec3"> {
  return TSL.clamp(color.add(color.sub(1).mul(factor.a)), 0, 1).add(factor.rgb) as THREE.Node<"vec3">;
}

interface MmdTslSourceRenderFlags {
  readonly transparent: boolean;
  readonly depthWrite: boolean;
}

// NOTE (self-shadow composite location, mmd-shading-notes.md §10.4): this lighting
// model used to multiply Three's own per-light `shadowNode` (built from the
// renderer's standard shadow-map pipeline, driven by `light.castShadow` +
// `renderer.shadowMap.enabled`) into the final color here. That path is live, not
// dead: the viewer enables both the dedicated self-shadow pass AND
// `renderer.shadowMap.enabled` together (see examples/viewer/lib/scene-setup.js,
// `state.renderer.shadowMap.enabled = state.debugSelfShadowEnabled`), and the same
// `state.keyLight` is used for both. `colorNode` (createMmdTslBaseColorNode) already
// bakes the complete MMD self-shadow dual-lerp composite (§10.2) when the dedicated
// pass is enabled, so multiplying Three's standard shadow factor in here on top of
// that would double-apply self-shadow darkening. Per the "composite happens in one
// place" contract, this model now leaves `colorNode`'s output untouched and does not
// consume `lightNode.shadowNode` at all.
class MmdTslLightingModel extends THREE.LightingModel {
  override finish(builder: Parameters<THREE.LightingModel["finish"]>[0]): void {
    const { outgoingLight } = (builder as unknown as {
      readonly context: { readonly outgoingLight: unknown };
    }).context;
    const typedOutgoingLight = outgoingLight as {
      readonly rgb: { assign(value: THREE.Node): void };
    };
    typedOutgoingLight.rgb.assign(TSL.diffuseColor.rgb);
  }
}

// MMD color nodes already include direct and ambient lighting. Keep Three's light
// traversal only for shadow sampling instead of applying ToonLightingModel again.
class MmdTslToonNodeMaterial extends THREE.MeshToonNodeMaterial {
  override setupOutgoingLight(): THREE.Node {
    return TSL.diffuseColor.rgb;
  }

  override setupLightingModel(): MmdTslLightingModel {
    return new MmdTslLightingModel();
  }
}

export interface MmdTslMaterialCoreOptions {
  readonly diffuse?: readonly [number, number, number];
  readonly ambient?: readonly [number, number, number];
  readonly specular?: readonly [number, number, number];
  readonly specularPower?: number;
  readonly lightColor?: readonly [number, number, number];
  readonly lightDirection?: THREE.Vector3;
  readonly toonCoordinateOffset?: number;
  readonly textureFactor?: readonly [number, number, number, number];
  readonly sphereTextureFactor?: readonly [number, number, number, number];
  readonly toonTextureFactor?: readonly [number, number, number, number];
  readonly shadowTint?: readonly [number, number, number];
  readonly diffuseMap?: THREE.Texture;
  readonly toonMap?: THREE.Texture;
  readonly sphereMap?: THREE.Texture;
  readonly sphereMode?: "none" | "multiply" | "add" | "subTexture";
  readonly dedicatedShadowVisibilityNode?: THREE.Node<"float">;
  readonly gammaSpaceComposite?: boolean;
  /**
   * When true, emit gamma-space composite RGB directly and pair the renderer with
   * `outputColorSpace = LinearSRGBColorSpace`. Reproduces legacy WebGL gamma-space
   * framebuffer blending (no material EOTF before the framebuffer). Default false
   * keeps experimental linear output via sRGBTransferEOTF + SRGBColorSpace.
   */
  readonly legacySrgbFramebuffer?: boolean;
}

export interface MmdTslMaterialUniforms {
  readonly diffuse: THREE.Vector3;
  readonly ambient: THREE.Vector3;
  readonly specular: THREE.Vector3;
  readonly specularPower: ReturnType<typeof TSL.float> & { value: number };
  readonly toonCoordinateOffset: ReturnType<typeof TSL.float> & { value: number };
  readonly lightColor: THREE.Vector3;
  readonly lightDirection: THREE.Vector3;
  readonly shadowTint: THREE.Vector3;
  readonly textureFactor: THREE.Vector4;
  readonly sphereTextureFactor: THREE.Vector4;
  readonly toonTextureFactor: THREE.Vector4;
  readonly dedicatedShadowEnabled: ReturnType<typeof TSL.float> & { value: number };
}

/** @experimental */
export function createMmdTslToonMaterial(options: MmdTslMaterialCoreOptions = {}): THREE.MeshToonNodeMaterial {
  const material = new MmdTslToonNodeMaterial({ color: 0xffffff });
  const uniforms = createMmdTslMaterialUniforms(options);
  material.userData.mmdTslMaterialUniforms = uniforms;
  const nodes = createMmdTslColorNodes({ ...options, uniforms });
  material.colorNode = nodes.color;
  type ScalarNode = { mul(node: THREE.Node): ScalarNode };
  let opacity: ScalarNode | undefined;
  if (options.diffuseMap) {
    opacity = (TSL.materialOpacity as unknown as ScalarNode).mul(TSL.texture(options.diffuseMap).sample(TSL.uv()).a);
  }
  if (nodes.sphereAlpha) {
    opacity = (opacity ?? (TSL.materialOpacity as unknown as ScalarNode)).mul(nodes.sphereAlpha);
  }
  if (opacity) {
    material.opacityNode = opacity as unknown as THREE.Node;
  }
  material.positionNode = TSL.positionLocal;
  material.castShadowNode = TSL.vec4(1, 1, 1, 1);
  material.castShadowPositionNode = TSL.positionLocal;
  return material;
}

/**
 * Applies the sphere-mode composite selector shared by the legacy (`sphereComposite`)
 * and dedicated-self-shadow (`dedicatedLitNoSpec`) chains over their respective
 * `base` lit-color node. Contract per mode (mmd-shading-notes.md):
 * - "multiply": base scaled by a texture-factor-weighted mix toward the sampled sphere.
 * - "add": GoldenOracle full.fx and the MMD-generated baseline add the sampled sphere
 *   once, matching the WebGL injection's aggregated sphere weight.
 * - "subTexture": sphere replaces base, weighted by the sphere texture factor alpha.
 * - anything else (including "none"): base is returned unchanged.
 */
function applySphereComposite(
  base: THREE.Node<"vec3">,
  sphereMode: MmdTslMaterialCoreOptions["sphereMode"],
  compositeSphere: THREE.Node<"vec3">,
  sphereTextureFactor: THREE.Node<"vec4">,
  sphereTextureAddFactor: THREE.Node<"vec4">
): THREE.Node<"vec3"> {
  return sphereMode === "multiply"
    ? base.mul(applyTextureAddFactor(
        TSL.mix(TSL.vec3(1, 1, 1), compositeSphere.mul(sphereTextureFactor.rgb), sphereTextureFactor.a),
        sphereTextureAddFactor
      ))
    : sphereMode === "add"
      ? base.add(applyTextureAddFactor(
          compositeSphere.mul(sphereTextureFactor.rgb).mul(sphereTextureFactor.a),
          sphereTextureAddFactor
        ))
      : sphereMode === "subTexture"
        ? TSL.mix(base, compositeSphere, sphereTextureFactor.a)
        : base;
}

/** @experimental */
export function createMmdTslBaseColorNode(options: MmdTslMaterialCoreOptions & {
  readonly uniforms?: MmdTslMaterialUniforms;
} = {}) {
  return createMmdTslColorNodes(options).color;
}

function createMmdTslColorNodes(options: MmdTslMaterialCoreOptions & {
  readonly uniforms?: MmdTslMaterialUniforms;
}) {
  const uniforms = options.uniforms ?? createMmdTslMaterialUniforms(options);
  const diffuse = TSL.uniform(uniforms.diffuse);
  const ambient = TSL.uniform(uniforms.ambient);
  const specular = TSL.uniform(uniforms.specular);
  const specularPower = uniforms.specularPower;
  const toonCoordinateOffset = uniforms.toonCoordinateOffset;
  const lightColor = TSL.uniform(uniforms.lightColor);
  const textureFactor = TSL.uniform(uniforms.textureFactor);
  const sphereTextureFactor = TSL.uniform(uniforms.sphereTextureFactor);
  const toonTextureFactor = TSL.uniform(uniforms.toonTextureFactor);
  const addFactors = textureAddFactorsFor(uniforms);
  const textureAddFactor = TSL.uniform(addFactors.texture);
  const sphereTextureAddFactor = TSL.uniform(addFactors.sphere);
  const toonTextureAddFactor = TSL.uniform(addFactors.toon);
  const lightDirectionNode = TSL.uniform(uniforms.lightDirection);
  const cameraViewMatrix = TSL.cameraViewMatrix as unknown as {
    transformDirection(direction: THREE.Node<"vec3">): THREE.Node<"vec3">;
  };
  const transformedNormal = TSL.cameraViewMatrix.mul(TSL.vec4(TSL.modelNormalMatrix.mul(TSL.normalLocal), 0)).xyz;
  const normalLengthScale = TSL.length(TSL.normalLocal).div(TSL.max(TSL.length(transformedNormal), 1e-8));
  const mmdNormal = TSL.varying(transformedNormal.mul(normalLengthScale), "vMmdNormal");
  const normalView = TSL.normalize(mmdNormal);
  const lightDirectionView = TSL.normalize(
    cameraViewMatrix.transformDirection(lightDirectionNode as unknown as THREE.Node<"vec3">)
  );
  const halfDirection = TSL.normalize(TSL.positionViewDirection.add(lightDirectionView));
  const signedDot = TSL.dot(normalView, lightDirectionView);
  const lambert = TSL.max(0, signedDot);
  const toonCoordinate = TSL.clamp(
    signedDot.mul(0.5).add(toonCoordinateOffset),
    0,
    1
  );
  const sampledToon = options.toonMap
    ? TSL.texture(options.toonMap).sample(TSL.vec2(0, toonCoordinate)).rgb
    : TSL.vec3(1, 1, 1);
  // Texture factors only apply to a real sample (GLSL USE_MAP / USE_GRADIENTMAP /
  // sphere hook); a white placeholder must not be tinted by a materialIndex -1 morph.
  const toonMul = options.toonMap
    ? applyTextureAddFactor(
        TSL.mix(TSL.vec3(1, 1, 1), sampledToon.mul(toonTextureFactor.rgb), toonTextureFactor.a),
        toonTextureAddFactor
      )
    : TSL.vec3(1, 1, 1);
  // Match MMD's top-down image coordinates and the WebGL sphere-map path.
  const sphereUv = mmdNormal.xy.mul(TSL.vec2(0.5, -0.5)).add(TSL.vec2(0.5, 0.5));
  const sphereTexel = options.sphereMap ? TSL.texture(options.sphereMap).sample(sphereUv) : undefined;
  const sampledSphere = sphereTexel ? sphereTexel.rgb : TSL.vec3(1, 1, 1);
  const diffuseTexture = options.diffuseMap
    ? TSL.texture(options.diffuseMap).sample(TSL.uv()).rgb
    : TSL.vec3(1, 1, 1);
  // GLSL MMD path re-encodes only SRGBColorSpace samples (diffuse/sphere) before the
  // gamma-space composite. Toon ramps are NoColorSpace: sampled RGB is already the
  // authored ramp and must not be OETF-encoded again when gammaSpaceComposite is on
  // solely because a toon map is present.
  const compositeDiffuseTexture =
    options.gammaSpaceComposite === true && options.diffuseMap
      ? TSL.sRGBTransferOETF(diffuseTexture) as ReturnType<typeof TSL.vec3>
      : diffuseTexture;
  const compositeSphere =
    options.gammaSpaceComposite === true && options.sphereMap
      ? TSL.sRGBTransferOETF(sampledSphere) as ReturnType<typeof TSL.vec3>
      : sampledSphere;
  const litBase = options.toonMap
    ? TSL.clamp(diffuse.mul(lightColor).add(ambient), 0, 1)
    : TSL.clamp(ambient.add(lambert.mul(diffuse).mul(lightColor)), 0, 1);
  // saba/GLSL order: mix(1, sample * mul.rgb, mul.a), then the add factor.
  const texturedDiffuse = options.diffuseMap
    ? applyTextureAddFactor(
        TSL.mix(TSL.vec3(1, 1, 1), compositeDiffuseTexture.mul(textureFactor.rgb), textureFactor.a),
        textureAddFactor
      )
    : TSL.vec3(1, 1, 1);
  const sphereMode = options.sphereMap ? options.sphereMode : "none";
  // nanoem model_color.hlsl: multiply and add sphere modes also scale alpha by the
  // sphere texel alpha. Highlight spheres (white RGB, shape in alpha, black where
  // alpha is 0) would otherwise darken the surface instead of fading out.
  const sphereAlpha = sphereTexel && (sphereMode === "multiply" || sphereMode === "add")
    ? sphereTexel.a
    : undefined;
  const baseComposite = litBase.mul(texturedDiffuse);
  // MMD grades the complete base + sphere contribution with the toon ramp.
  const sphereComposite = applySphereComposite(baseComposite, sphereMode, compositeSphere, sphereTextureFactor, sphereTextureAddFactor).mul(toonMul);
  const specularGate = specularPower.greaterThan(0).select(1, 0);
  // pow(0, 0) is undefined on GPU backends; multiplying NaN by a zero gate
  // still poisons the color of materials with specular disabled.
  const safeSpecularPower = specularPower.greaterThan(0).select(specularPower, 1);
  const specularComposite = TSL.pow(TSL.max(0, TSL.dot(halfDirection, normalView)), safeSpecularPower)
    .mul(specular)
    .mul(lightColor)
    .mul(specularGate);
  // MMD composes in gamma space then always converts back to linear for Three's output
  // encode (ywMmdGammaToLinear), whether or not any texture contributed.
  const gammaComposite = TSL.clamp(sphereComposite.add(specularComposite), 0, 1);
  // legacySrgbFramebuffer: skip EOTF so alpha blending happens in gamma space, matching
  // the legacy WebGL MMD framebuffer path when paired with LinearSRGBColorSpace.
  const legacyColor = options.legacySrgbFramebuffer === true
    ? gammaComposite as ReturnType<typeof TSL.vec3>
    : TSL.sRGBTransferEOTF(gammaComposite) as ReturnType<typeof TSL.vec3>;
  if (!options.dedicatedShadowVisibilityNode) {
    return { color: legacyColor, sphereAlpha };
  }

  // Native WebGPU's dedicated pass reproduces the real MMD 9.32 shader contract
  // (mmd-shading-notes.md §10.2): self-shadow ON never uses the continuous toon
  // ramp. Instead every receiver pixel is drawn with one dual-lerp between a
  // "shadowTint" color chain and a fully-lit color chain, blended by a single
  // visibility scalar. This replaces the old per-pixel `< 0.999` hybrid (which
  // mixed the ramp back in for lightly-shadowed pixels and produced a visible
  // seam at the shadow boundary -- see §10.4's explicit warning against that).
  const dedicatedShadowFactor = options.dedicatedShadowVisibilityNode;
  // shadow-visibility.ts returns a negative sentinel outside the light frustum.
  // §10.2: out-of-frustum pixels get no shadow AND no toon darkening at all, so
  // `dedicatedVis` must be forced to 1 there instead of merely clamping the
  // (unusable) sentinel into the N.L combination below.
  const dedicatedInFrustum = dedicatedShadowFactor.greaterThanEqual(0);
  const dedicatedNLGrade = TSL.clamp(signedDot.mul(3), 0, 1);
  // Toon materials clamp visibility by a steep pseudo-N.L grade (the only "tone
  // curve" self-shadow ON uses in place of the ramp); non-toon materials use the
  // raw shadow visibility unmodified.
  const dedicatedVis = dedicatedInFrustum.select(
    options.toonMap ? TSL.min(dedicatedNLGrade, dedicatedShadowFactor) : dedicatedShadowFactor,
    TSL.float(1)
  );
  // shadowTint = toon texture bottom band (v=0). Toon textures are configured with
  // flipY=true (src/three/textures.ts configureMmdToonTexture), which maps source
  // image row 0 (bottom of the authored PNG/BMP, i.e. the darkest band) to shader
  // v=0 -- verified against the identical (0, 0) sample already used by the
  // baseline WebGL path (material-shader-hooks.ts MMD_SELF_SHADOW_TOON_V). No fix
  // needed here; (0, 0) is already correct.
  // Non-toon receivers use the ambient chain below instead of a toon tint.
  const dedicatedSelfShadowToon = options.toonMap
    ? applyTextureAddFactor(TSL.mix(
        TSL.vec3(1, 1, 1),
        TSL.texture(options.toonMap).sample(TSL.vec2(0, 0)).rgb.mul(toonTextureFactor.rgb),
        toonTextureFactor.a
      ), toonTextureAddFactor)
    : TSL.uniform(uniforms.shadowTint);
  const dedicatedBaseComposite = litBase.mul(texturedDiffuse);
  // litColor without specular (§10.2's "litColor(スペキュラ抜き)"), shared by both
  // chains of the dual-lerp.
  const dedicatedLitNoSpec = applySphereComposite(dedicatedBaseComposite, sphereMode, compositeSphere, sphereTextureFactor, sphereTextureAddFactor);
  // Specular is gated by the same combined visibility unconditionally (no
  // `< 0.999` ternary): §10.2 "スペキュラは影とN.L勾配の両方で減衰する".
  const dedicatedSpecularComposite = TSL.pow(
    TSL.max(0, TSL.dot(halfDirection, normalView)),
    safeSpecularPower
  )
    .mul(specular)
    .mul(lightColor)
    .mul(dedicatedVis)
    .mul(specularGate);
  const dedicatedShadowColor = options.toonMap
    ? dedicatedLitNoSpec.mul(dedicatedSelfShadowToon)
    : applySphereComposite(TSL.clamp(ambient, 0, 1).mul(texturedDiffuse), sphereMode, compositeSphere, sphereTextureFactor, sphereTextureAddFactor);
  // Specular is added AFTER the lerp, not folded into the "fully lit" chain before it:
  // apitrace's else-branch does `mul r1.xyz, r1, r3.x` (the base lerp by vis) then
  // `mad r0.xyz, r4, r2, r1` (add specular*vis once). Multiplying specular into
  // dedicatedLitNoSpec before mixing by dedicatedVis would attenuate it by vis twice
  // (dedicatedSpecularComposite is already `* dedicatedVis`).
  const dedicatedGammaComposite = TSL.clamp(
    TSL.mix(dedicatedShadowColor, dedicatedLitNoSpec, dedicatedVis).add(dedicatedSpecularComposite),
    0,
    1
  );
  const dedicatedColor = options.legacySrgbFramebuffer === true
    ? dedicatedGammaComposite as ReturnType<typeof TSL.vec3>
    : TSL.sRGBTransferEOTF(dedicatedGammaComposite) as ReturnType<typeof TSL.vec3>;
  return {
    color: TSL.mix(legacyColor, dedicatedColor, uniforms.dedicatedShadowEnabled) as ReturnType<typeof TSL.vec3>,
    sphereAlpha
  };
}

/** @experimental */
export function syncMmdTslMaterialState(
  material: THREE.Material,
  state: MaterialRuntimeState
): void {
  const uniforms = material.userData.mmdTslMaterialUniforms as MmdTslMaterialUniforms | undefined;
  if (!uniforms) {
    return;
  }
  uniforms.diffuse.set(clampColor(state.diffuse[0]), clampColor(state.diffuse[1]), clampColor(state.diffuse[2]));
  uniforms.ambient.set(clampColor(state.ambient[0]), clampColor(state.ambient[1]), clampColor(state.ambient[2]));
  uniforms.specular.set(clampColor(state.specular[0]), clampColor(state.specular[1]), clampColor(state.specular[2]));
  uniforms.specularPower.value = state.specularPower;
  uniforms.textureFactor.set(
    state.textureFactor[0],
    state.textureFactor[1],
    state.textureFactor[2],
    state.textureFactor[3]
  );
  uniforms.sphereTextureFactor.set(
    state.sphereTextureFactor[0],
    state.sphereTextureFactor[1],
    state.sphereTextureFactor[2],
    state.sphereTextureFactor[3]
  );
  uniforms.toonTextureFactor.set(
    state.toonTextureFactor[0],
    state.toonTextureFactor[1],
    state.toonTextureFactor[2],
    state.toonTextureFactor[3]
  );
  const addFactors = textureAddFactorsFor(uniforms);
  setAddFactor(addFactors.texture, state.textureAddFactor);
  setAddFactor(addFactors.sphere, state.sphereTextureAddFactor);
  setAddFactor(addFactors.toon, state.toonTextureAddFactor);
  const previousVisible = material.visible;
  const previousColorWrite = material.colorWrite;
  const previousTransparent = material.transparent;
  const previousDepthWrite = material.depthWrite;
  material.opacity = clampColor(state.diffuse[3]);
  material.userData.mmdReferenceEdgeAlpha = state.edgeColor[3];
  const materialUserData = material.userData as {
    mmdMaterial?: {
      readonly flags?: Parameters<typeof mmdMaterialSuppressesColorAtAlpha>[1];
      readonly transparencyMode?: Parameters<typeof mmdMaterialDepthWrite>[0];
    };
    readonly mmdTslSourceRenderFlags?: MmdTslSourceRenderFlags;
  };
  const flags = materialUserData.mmdMaterial?.flags;
  const suppressColor = mmdMaterialSuppressesColorAtAlpha(material.opacity, flags);
  const transparencyMode = materialUserData.mmdMaterial?.transparencyMode;
  const sourceRenderFlags = materialUserData.mmdTslSourceRenderFlags;
  const usesAlphaBlend = transparencyMode === "alphaBlend";
  material.visible = material.opacity > 0 || suppressColor;
  material.colorWrite = !suppressColor;
  material.transparent = usesAlphaBlend || material.opacity < 1 || sourceRenderFlags?.transparent === true;
  material.depthWrite = transparencyMode
    ? mmdMaterialDepthWrite(transparencyMode)
    : sourceRenderFlags?.depthWrite ?? !material.transparent;
  if (
    material.visible !== previousVisible ||
    material.colorWrite !== previousColorWrite ||
    material.transparent !== previousTransparent ||
    material.depthWrite !== previousDepthWrite
  ) {
    material.needsUpdate = true;
  }
}

function createMmdTslMaterialUniforms(options: MmdTslMaterialCoreOptions): MmdTslMaterialUniforms {
  return {
    diffuse: vectorFromTuple(options.diffuse ?? [1, 1, 1]),
    ambient: vectorFromTuple(options.ambient ?? [0, 0, 0]),
    specular: vectorFromTuple(options.specular ?? [0, 0, 0]),
    specularPower: TSL.uniform(options.specularPower ?? 0, "float") as unknown as ReturnType<typeof TSL.float> & { value: number },
    toonCoordinateOffset: TSL.uniform(options.toonCoordinateOffset ?? MMD_TSL_DEFAULT_TOON_COORD_OFFSET, "float") as unknown as ReturnType<typeof TSL.float> & { value: number },
    lightColor: vectorFromTuple(options.lightColor ?? [
      MMD_TSL_DEFAULT_LIGHT_COLOR,
      MMD_TSL_DEFAULT_LIGHT_COLOR,
      MMD_TSL_DEFAULT_LIGHT_COLOR
    ]),
    lightDirection: (options.lightDirection ?? defaultLightDirection).clone(),
    shadowTint: vectorFromTuple(options.shadowTint ?? [1, 1, 1]),
    textureFactor: vector4FromTuple(options.textureFactor ?? [1, 1, 1, 1]),
    sphereTextureFactor: vector4FromTuple(options.sphereTextureFactor ?? [0, 0, 0, 0]),
    toonTextureFactor: vector4FromTuple(options.toonTextureFactor ?? [1, 1, 1, 1]),
    dedicatedShadowEnabled: TSL.uniform(0, "float") as unknown as ReturnType<typeof TSL.float> & { value: number }
  };
}

function setAddFactor(target: THREE.Vector4, value: readonly number[] | undefined): void {
  if (value) {
    target.set(value[0], value[1], value[2], value[3]);
  } else {
    target.set(0, 0, 0, 0);
  }
}

function vectorFromTuple(value: readonly [number, number, number]): THREE.Vector3 {
  return new THREE.Vector3(value[0], value[1], value[2]);
}

function vector4FromTuple(value: readonly [number, number, number, number]): THREE.Vector4 {
  return new THREE.Vector4(value[0], value[1], value[2], value[3]);
}
