import type * as THREE from "three";

import type {
  MaterialInfo,
  MaterialMorphOffset,
  MaterialRuntimeState,
  MorphData
} from "../../parser/model/modelTypes.js";
import { syncMmdOutlineMaterialStates } from "../outline.js";
import { syncRenderOrderProxyMaterialState } from "../runtime-sync.js";
import { mmdMorphedMaterialAlphaTest } from "./material-metadata.js";
import { syncMmdMaterialState } from "./material-sync.js";

// One record per offset / per material accumulator:
// diffuse4 specular3 specularPower ambient3 edgeColor4 edgeSize texture4 sphere4 toon4.
const SPECULAR = 4;
const SPECULAR_POWER = 7;
const AMBIENT = 8;
const EDGE_COLOR = 11;
const EDGE_SIZE = 15;
const TEXTURE = 16;
const SPHERE = 20;
const TOON = 24;
const STRIDE = 28;

/**
 * Evaluates PMX material morphs from the expanded weights the runtime leaves in
 * `mesh.morphTargetInfluences`, and pushes the result to every draw of each
 * affected material. Returns undefined (no per-frame cost) when the model has no
 * material morph offsets.
 *
 * Per material: value = base * PROD(1 + w * (mul - 1)) + SUM(w * add). Texture,
 * sphere and toon factors keep the multiply and add accumulators separate (base
 * 1 and 0) for the shader's applyMul/applyAdd. Clamping happens where the state
 * is applied (colors and alpha to [0, 1], edge size to >= 0).
 */
export function createMmdMaterialMorphSync(
  mesh: THREE.SkinnedMesh,
  infos: readonly MaterialInfo[],
  morphs: readonly MorphData[],
  renderOrderMeshes: readonly THREE.SkinnedMesh[],
  outlineMeshes: readonly THREE.SkinnedMesh[]
): (() => void) | undefined {
  const materialCount = infos.length;
  const offsets: { readonly morphIndex: number; readonly offset: MaterialMorphOffset }[] = [];
  const touched = new Uint8Array(materialCount);
  for (let morphIndex = 0; morphIndex < morphs.length; morphIndex += 1) {
    for (const offset of morphs[morphIndex].materialOffsets ?? []) {
      if (offset.materialIndex >= materialCount || offset.materialIndex < -1) {
        continue;
      }
      offsets.push({ morphIndex, offset });
      if (offset.materialIndex === -1) {
        touched.fill(1);
      } else {
        touched[offset.materialIndex] = 1;
      }
    }
  }
  if (offsets.length === 0) {
    return undefined;
  }
  const offsetMorph = Int32Array.from(offsets, (entry) => entry.morphIndex);
  const offsetMaterial = Int32Array.from(offsets, (entry) => entry.offset.materialIndex);
  const offsetMultiply = Uint8Array.from(offsets, (entry) => (entry.offset.operation === "multiply" ? 1 : 0));
  const offsetValues = new Float64Array(offsets.length * STRIDE);
  offsets.forEach(({ offset }, index) => writeOffsetRecord(offsetValues, index * STRIDE, offset));
  const watchedMorphs = Int32Array.from(new Set(offsetMorph));
  const lastWeights = new Float64Array(watchedMorphs.length);
  const mul = new Float64Array(materialCount * STRIDE);
  const add = new Float64Array(materialCount * STRIDE);
  const touchedIndices = Int32Array.from(touched.keys()).filter((index) => touched[index] === 1);

  const originalMaterials = mesh.material;
  const bodyMaterials = Array.isArray(originalMaterials) ? originalMaterials : [originalMaterials];
  // Same rest sphere factor as the TSL assembly: a material whose sphere texture
  // failed to load must not add a white sphere.
  const sphereBase = Float64Array.from(bodyMaterials.slice(0, materialCount), (material) =>
    material?.userData.mmdSphereMap?.texture ?? material?.userData.mmdSphereTexture ? 1 : 0
  );
  const states = infos.map((info, index) => createRestState(info, sphereBase[index] ?? 0));
  for (const index of touchedIndices) {
    // Shared by reference: shader hooks read it at compile, the TSL assembly and
    // the reference-shadow gate read it at runtime.
    if (bodyMaterials[index]) {
      bodyMaterials[index].userData.mmdMaterialState = states[index];
      bodyMaterials[index].userData.mmdRestAlphaTest = bodyMaterials[index].alphaTest;
      // A TSL assembly attached mid-fade must not latch the faded render flags.
      bodyMaterials[index].userData.mmdRestRenderFlags = {
        transparent: bodyMaterials[index].transparent,
        depthWrite: bodyMaterials[index].depthWrite
      };
    }
  }
  const shadowOnlyProxies = renderOrderMeshes.filter((proxy) =>
    !Array.isArray(proxy.material) &&
    proxy.material.userData.mmdShadowOnlyRenderProxy &&
    touched[proxy.userData.mmdMaterialRenderProxy?.materialIndex] === 1
  );
  for (const proxy of shadowOnlyProxies) {
    // The proxy material is a clone made before the state existed; the reference
    // shadow gate reads its edge alpha from this shared state.
    (proxy.material as THREE.Material).userData.mmdMaterialState =
      states[proxy.userData.mmdMaterialRenderProxy.materialIndex];
  }
  const outlines = outlineMeshes.filter((outline) =>
    touched[outline.userData.mmdOutlineProxy?.sourceMaterialIndex] === 1
  );

  return () => {
    const weights = mesh.morphTargetInfluences;
    if (!weights) {
      return;
    }
    let changed = false;
    for (let index = 0; index < watchedMorphs.length; index += 1) {
      const weight = weights[watchedMorphs[index]] ?? 0;
      if (weight !== lastWeights[index]) {
        lastWeights[index] = weight;
        changed = true;
      }
    }
    if (!changed) {
      return;
    }
    mul.fill(1);
    add.fill(0);
    for (let offset = 0; offset < offsetMorph.length; offset += 1) {
      const weight = weights[offsetMorph[offset]] ?? 0;
      if (weight === 0) {
        continue;
      }
      const target = offsetMaterial[offset];
      const first = target === -1 ? 0 : target;
      const end = target === -1 ? materialCount : target + 1;
      const source = offset * STRIDE;
      for (let material = first; material < end; material += 1) {
        const base = material * STRIDE;
        for (let field = 0; field < STRIDE; field += 1) {
          if (offsetMultiply[offset] === 1) {
            // saba MaterialFactor::Mul: mix(x, x * value, weight). Group morphs arrive as
            // expanded per-morph weights, so saba's group-path aggregation is not mirrored.
            mul[base + field] *= 1 + weight * (offsetValues[source + field] - 1);
          } else {
            add[base + field] += weight * offsetValues[source + field];
          }
        }
      }
    }
    for (let index = 0; index < touchedIndices.length; index += 1) {
      const material = touchedIndices[index];
      writeEvaluatedState(states[material], infos[material], sphereBase[material], mul, add, material * STRIDE);
    }
    // Keep syncing the draws collected at load even after a TSL pipeline replaced
    // mesh.material: split bodies, proxies and outlines still reference them.
    for (let index = 0; index < touchedIndices.length; index += 1) {
      const material = bodyMaterials[touchedIndices[index]];
      if (material) {
        syncMmdMaterialState(material, states[touchedIndices[index]]);
        syncMorphedAlphaTest(material);
      }
    }
    for (let index = 0; index < shadowOnlyProxies.length; index += 1) {
      const proxy = shadowOnlyProxies[index];
      syncRenderOrderProxyMaterialState(proxy, states, index);
      // WebGLShadowMap copies the proxy's alphaTest into its depth material.
      const body = bodyMaterials[proxy.userData.mmdMaterialRenderProxy.materialIndex];
      if (body) {
        (proxy.material as THREE.Material).alphaTest = body.alphaTest;
      }
    }
    for (let index = 0; index < outlines.length; index += 1) {
      syncMmdOutlineMaterialStates(outlines[index].material, states);
    }
  };
}

function syncMorphedAlphaTest(material: THREE.Material): void {
  const metadata = material.userData.mmdMaterial;
  material.alphaTest = mmdMorphedMaterialAlphaTest(
    material.opacity,
    metadata?.flags,
    metadata?.transparencyMode,
    material.userData.mmdRestAlphaTest
  );
}

function writeOffsetRecord(target: Float64Array, base: number, offset: MaterialMorphOffset): void {
  target.set(offset.diffuse, base);
  target.set(offset.specular, base + SPECULAR);
  target[base + SPECULAR_POWER] = offset.specularPower;
  target.set(offset.ambient, base + AMBIENT);
  target.set(offset.edgeColor, base + EDGE_COLOR);
  target[base + EDGE_SIZE] = offset.edgeSize;
  target.set(offset.textureFactor, base + TEXTURE);
  target.set(offset.sphereTextureFactor, base + SPHERE);
  target.set(offset.toonTextureFactor, base + TOON);
}

function createRestState(info: MaterialInfo, sphere: number): Required<MaterialRuntimeState> {
  return {
    diffuse: [...info.diffuse],
    specular: [...info.specular],
    specularPower: info.specularPower,
    ambient: [...info.ambient],
    edgeColor: [...info.edgeColor],
    edgeSize: info.edgeSize,
    textureFactor: [1, 1, 1, 1],
    sphereTextureFactor: [sphere, sphere, sphere, sphere],
    toonTextureFactor: [1, 1, 1, 1],
    textureAddFactor: [0, 0, 0, 0],
    sphereTextureAddFactor: [0, 0, 0, 0],
    toonTextureAddFactor: [0, 0, 0, 0]
  };
}

function writeEvaluatedState(
  state: Required<MaterialRuntimeState>,
  info: MaterialInfo,
  sphereBase: number,
  mul: Float64Array,
  add: Float64Array,
  base: number
): void {
  for (let index = 0; index < 4; index += 1) {
    state.diffuse[index] = info.diffuse[index] * mul[base + index] + add[base + index];
    state.edgeColor[index] = info.edgeColor[index] * mul[base + EDGE_COLOR + index] + add[base + EDGE_COLOR + index];
    state.textureFactor[index] = mul[base + TEXTURE + index];
    state.sphereTextureFactor[index] = sphereBase * mul[base + SPHERE + index];
    state.toonTextureFactor[index] = mul[base + TOON + index];
    state.textureAddFactor[index] = add[base + TEXTURE + index];
    state.sphereTextureAddFactor[index] = add[base + SPHERE + index];
    state.toonTextureAddFactor[index] = add[base + TOON + index];
  }
  for (let index = 0; index < 3; index += 1) {
    state.specular[index] = info.specular[index] * mul[base + SPECULAR + index] + add[base + SPECULAR + index];
    state.ambient[index] = info.ambient[index] * mul[base + AMBIENT + index] + add[base + AMBIENT + index];
  }
  state.specularPower = info.specularPower * mul[base + SPECULAR_POWER] + add[base + SPECULAR_POWER];
  state.edgeSize = info.edgeSize * mul[base + EDGE_SIZE] + add[base + EDGE_SIZE];
}
