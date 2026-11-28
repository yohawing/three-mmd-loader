import type { MaterialRuntimeState } from "../../parser/model/modelTypes.js";
import * as THREE from "three";

import { clampColor } from "../utils.js";
import { mmdMaterialDepthWrite, mmdMaterialSuppressesColorAtAlpha } from "./material-metadata.js";

type ShaderUniformMap = Record<string, { value: unknown }>;
const mmdDirectionalLightPositionScratch = new THREE.Vector3();
const mmdDirectionalLightTargetScratch = new THREE.Vector3();
const mmdDirectionalLightNormalizedScratch = new THREE.Vector3();

export function syncMmdMaterialStates(
  materials: THREE.Material | THREE.Material[],
  states: readonly MaterialRuntimeState[]
): void {
  if (!Array.isArray(materials)) {
    syncMmdMaterialState(materials, states[0]);
    return;
  }
  for (let index = 0; index < materials.length; index += 1) {
    syncMmdMaterialState(materials[index], states[index]);
  }
}

/** Per-frame safe: writes into the material's existing state arrays and uniforms. */
export function syncMmdMaterialState(
  material: THREE.Material,
  state: MaterialRuntimeState | undefined
): void {
  if (!state) {
    return;
  }
  const materialColor = (material as { color?: unknown }).color;
  if (materialColor instanceof THREE.Color) {
    setClampedRgb(materialColor, state.diffuse);
  }
  material.opacity = clampColor(state.diffuse[3]);
  const metadata = material.userData.mmdMaterial;
  const suppressColor = mmdMaterialSuppressesColorAtAlpha(material.opacity, metadata?.flags);
  const transparencyMode = metadata?.transparencyMode;
  const previousTransparent = material.transparent;
  material.visible = material.opacity > 0 || suppressColor;
  material.colorWrite = !suppressColor;
  material.transparent = transparencyMode === "alphaBlend" || material.opacity < 1;
  material.depthWrite = transparencyMode
    ? mmdMaterialDepthWrite(transparencyMode)
    : !material.transparent;
  writeMaterialState(material, state);
  const sphereShader = material.userData.mmdSphereShader as
    | { uniforms?: ShaderUniformMap }
    | undefined;
  const materialFactorShader = material.userData.mmdMaterialFactorShader as
    | { uniforms?: ShaderUniformMap }
    | undefined;
  const emissive = (material as { emissive?: unknown }).emissive;
  if (
    !material.userData.mmdMaterialFactors?.shaderApplied &&
    !materialFactorShader &&
    emissive instanceof THREE.Color
  ) {
    setClampedRgb(emissive, state.ambient);
  }
  const uniforms = materialFactorShader?.uniforms;
  setColorUniform(uniforms?.mmdDiffuseColor, state.diffuse);
  setVector4Uniform(uniforms?.mmdTextureFactor, state.textureFactor);
  setVector4Uniform(uniforms?.mmdTextureAddFactor, state.textureAddFactor);
  setVector4Uniform(sphereShader?.uniforms?.mmdSphereFactor, state.sphereTextureFactor);
  setVector4Uniform(sphereShader?.uniforms?.mmdSphereAddFactor, state.sphereTextureAddFactor);
  setVector4Uniform(uniforms?.mmdToonTextureFactor, state.toonTextureFactor);
  setVector4Uniform(uniforms?.mmdToonTextureAddFactor, state.toonTextureAddFactor);
  setColorUniform(uniforms?.mmdMaterialAmbient, state.ambient);
  setColorUniform(uniforms?.mmdSpecularColor, state.specular);
  const specularPowerUniform = uniforms?.mmdSpecularPower;
  if (specularPowerUniform && typeof specularPowerUniform.value === "number") {
    specularPowerUniform.value = state.specularPower;
  }
  // Only the OPAQUE program define depends on `transparent`; the rest is render state.
  if (material.transparent !== previousTransparent) {
    material.needsUpdate = true;
  }
}

const runtimeStateTupleKeys = [
  "diffuse",
  "specular",
  "ambient",
  "edgeColor",
  "textureFactor",
  "sphereTextureFactor",
  "toonTextureFactor",
  "textureAddFactor",
  "sphereTextureAddFactor",
  "toonTextureAddFactor"
] as const;

function writeMaterialState(material: THREE.Material, state: MaterialRuntimeState): void {
  const target = material.userData.mmdMaterialState as MaterialRuntimeState | undefined;
  if (target === state) {
    return;
  }
  if (!target) {
    material.userData.mmdMaterialState = cloneMaterialRuntimeState(state);
    return;
  }
  target.specularPower = state.specularPower;
  target.edgeSize = state.edgeSize;
  for (let keyIndex = 0; keyIndex < runtimeStateTupleKeys.length; keyIndex += 1) {
    const key = runtimeStateTupleKeys[keyIndex];
    const source = state[key];
    const destination = target[key];
    if (!source) {
      destination?.fill(0);
      continue;
    }
    if (!destination) {
      (target as unknown as Record<string, number[]>)[key] = source.slice();
      continue;
    }
    for (let index = 0; index < source.length; index += 1) {
      destination[index] = source[index];
    }
  }
}

function cloneMaterialRuntimeState(state: MaterialRuntimeState): MaterialRuntimeState {
  const clone = { ...state } as unknown as Record<string, unknown>;
  for (const key of runtimeStateTupleKeys) {
    const tuple = state[key];
    if (tuple) {
      clone[key] = [...tuple];
    }
  }
  return clone as unknown as MaterialRuntimeState;
}

function setClampedRgb(color: THREE.Color, value: readonly number[]): void {
  color.setRGB(clampColor(value[0]), clampColor(value[1]), clampColor(value[2]));
}

function setColorUniform(uniform: { value: unknown } | undefined, value: readonly number[]): void {
  if (uniform?.value instanceof THREE.Color) {
    setClampedRgb(uniform.value, value);
  }
}

function setVector4Uniform(
  uniform: { value: unknown } | undefined,
  value: readonly number[] | undefined
): void {
  if (uniform?.value instanceof THREE.Vector4) {
    if (value) {
      uniform.value.set(value[0], value[1], value[2], value[3]);
    } else {
      uniform.value.set(0, 0, 0, 0);
    }
  }
}

export function syncMmdSpecularDirection(
  material: THREE.Material | THREE.Material[],
  lightDirection: THREE.Vector3 | THREE.DirectionalLight
): void {
  const materialList = Array.isArray(material) ? material : [material];
  const directionSource = mmdLightDirectionSource(lightDirection);
  const directColor =
    lightDirection instanceof THREE.Light
      ? [
          lightDirection.visible ? lightDirection.color.r * lightDirection.intensity : 0,
          lightDirection.visible ? lightDirection.color.g * lightDirection.intensity : 0,
          lightDirection.visible ? lightDirection.color.b * lightDirection.intensity : 0
        ]
      : [1, 1, 1];
  materialList.forEach((mat) => {
    const normalizedDirection = mmdDirectionalLightNormalizedScratch.copy(directionSource).normalize();
    const lightUniformState = getMmdLightUniformState(mat);
    lightUniformState.direction[0] = normalizedDirection.x;
    lightUniformState.direction[1] = normalizedDirection.y;
    lightUniformState.direction[2] = normalizedDirection.z;
    lightUniformState.directColor[0] = directColor[0];
    lightUniformState.directColor[1] = directColor[1];
    lightUniformState.directColor[2] = directColor[2];
    const shader = mat.userData.mmdMaterialFactorShader as
      | { uniforms?: ShaderUniformMap }
      | undefined;
    const dir = shader?.uniforms?.mmdLightDirection?.value;
    if (dir instanceof THREE.Vector3) {
      dir.copy(normalizedDirection);
    }
    const color = shader?.uniforms?.mmdDirectLightColor?.value;
    if (color instanceof THREE.Color) {
      color.setRGB(directColor[0], directColor[1], directColor[2]);
    }
    const mmdLightColor = shader?.uniforms?.mmdLightColor?.value;
    if (mmdLightColor instanceof THREE.Color) {
      mmdLightColor.setRGB(directColor[0], directColor[1], directColor[2]);
    }
    const toonCoordinateOffsetUniform = shader?.uniforms?.mmdToonCoordinateOffset;
    if (toonCoordinateOffsetUniform && typeof toonCoordinateOffsetUniform.value === "number") {
      toonCoordinateOffsetUniform.value = 0.5;
    }
  });
}

function getMmdLightUniformState(material: THREE.Material): {
  direction: [number, number, number];
  directColor: [number, number, number];
} {
  const existing = material.userData.mmdLightUniformState as
    | { direction?: unknown; directColor?: unknown }
    | undefined;
  if (
    existing &&
    Array.isArray(existing.direction) &&
    existing.direction.length >= 3 &&
    Array.isArray(existing.directColor) &&
    existing.directColor.length >= 3
  ) {
    return existing as {
      direction: [number, number, number];
      directColor: [number, number, number];
    };
  }
  const created = {
    direction: [0, 0, 1] as [number, number, number],
    directColor: [1, 1, 1] as [number, number, number]
  };
  material.userData.mmdLightUniformState = created;
  return created;
}

function mmdLightDirectionSource(lightDirection: THREE.Vector3 | THREE.DirectionalLight): THREE.Vector3 {
  if (!(lightDirection instanceof THREE.DirectionalLight)) {
    return lightDirection;
  }
  lightDirection.updateMatrixWorld();
  lightDirection.target.updateMatrixWorld();
  mmdDirectionalLightPositionScratch.setFromMatrixPosition(lightDirection.matrixWorld);
  mmdDirectionalLightTargetScratch.setFromMatrixPosition(lightDirection.target.matrixWorld);
  return mmdDirectionalLightPositionScratch.sub(mmdDirectionalLightTargetScratch);
}
