import type * as THREE from "three";
import { weightedThreeQuaternion, zeroVector3 } from "./math.js";
import type { RuntimeRestTransform } from "./types.js";
export function appendTransformOrder(bones: readonly THREE.Bone[]): number[] {
  return bones
    .map((bone, index) => ({
      index,
      layer: readBoneLayer(bone)
    }))
    .sort((left, right) => left.layer - right.layer || left.index - right.index)
    .map((entry) => entry.index);
}

function readBoneLayer(bone: THREE.Bone): number {
  const layer = bone.userData.mmdLayer;
  return Number.isFinite(layer) ? Number(layer) : 0;
}

export function applyAppendTransforms(
  mesh: THREE.SkinnedMesh | undefined,
  appendOrder: readonly number[],
  restTransforms: readonly RuntimeRestTransform[],
  scratchAppendTranslations: THREE.Vector3[],
  scratchAppendRotations: THREE.Quaternion[],
  scratchVector3A: THREE.Vector3,
  scratchQuaternionA: THREE.Quaternion
): void {
  if (!mesh) {
    return;
  }

  const bones = mesh.skeleton.bones;
  const appendTranslations = scratchAppendTranslations;
  const appendRotations = scratchAppendRotations;
  resetVectorScratchArray(appendTranslations, bones.length);
  resetQuaternionScratchArray(appendRotations, bones.length);
  for (let orderIndex = 0; orderIndex < appendOrder.length; orderIndex += 1) {
    const index = appendOrder[orderIndex];
    const bone = bones[index];
    if (!bone) {
      continue;
    }
    const appendTransform = bone.userData.mmdAppendTransform as
      | { readonly parentIndex: number; readonly weight: number }
      | undefined;
    const flags = bone.userData.mmdFlags as
      | {
          readonly appendRotate?: boolean;
          readonly appendTranslate?: boolean;
          readonly appendLocal?: boolean;
        }
      | undefined;
    if (!appendTransform || (!flags?.appendRotate && !flags?.appendTranslate)) {
      continue;
    }

    const sourceIndex = appendTransform.parentIndex;
    const sourceBone = bones[sourceIndex];
    if (!sourceBone) {
      continue;
    }
    const weight = appendTransform.weight;
    const parentHasAppend = sourceBone.userData.mmdAppendTransform !== undefined;

    if (flags.appendRotate) {
      const sourceRotation = sourceBone.quaternion;
      const slerpQ = weightedThreeQuaternion(sourceRotation, weight, scratchQuaternionA);
      appendRotations[index].copy(slerpQ);
      bone.quaternion.multiply(slerpQ);
    }
    if (flags.appendTranslate) {
      const inheritedTranslation = appendTranslations[sourceIndex];
      const weightedTranslation = scratchVector3A;
      if (!flags.appendLocal && parentHasAppend) {
        weightedTranslation.copy(inheritedTranslation);
      } else {
        const bindPosition = restTransforms[sourceIndex]?.position ?? zeroVector3;
        // The authored local delta includes bone morphs but excludes incoming grants.
        weightedTranslation.subVectors(sourceBone.position, bindPosition).sub(inheritedTranslation);
      }
      weightedTranslation.multiplyScalar(weight);
      appendTranslations[index].copy(weightedTranslation);
      bone.position.add(weightedTranslation);
    }
  }
}

export function reapplyAppendTransformsForSources(
  mesh: THREE.SkinnedMesh | undefined,
  sourceBoneIndices: ReadonlySet<number>,
  appendOrder: readonly number[],
  preAppendTransforms: readonly RuntimeRestTransform[],
  appendTranslations: readonly THREE.Vector3[],
  scratchChangedBoneIndices: Set<number>,
  scratchReappliedBoneIndices: Set<number>,
  scratchReapplyAppendRotations: THREE.Quaternion[],
  scratchQuaternionA: THREE.Quaternion
): void {
  if (!mesh || sourceBoneIndices.size === 0 || preAppendTransforms.length === 0) {
    return;
  }
  const bones = mesh.skeleton.bones;
  const appendRotations = scratchReapplyAppendRotations;
  resetQuaternionScratchArray(appendRotations, bones.length);
  const changedBoneIndices = scratchChangedBoneIndices;
  const reappliedBoneIndices = scratchReappliedBoneIndices;
  changedBoneIndices.clear();
  reappliedBoneIndices.clear();
  for (const index of sourceBoneIndices) {
    changedBoneIndices.add(index);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let orderIndex = 0; orderIndex < appendOrder.length; orderIndex += 1) {
      const index = appendOrder[orderIndex];
      if (reappliedBoneIndices.has(index)) {
        continue;
      }
      const bone = bones[index];
      const appendTransform = bone?.userData.mmdAppendTransform as
        | { readonly parentIndex: number; readonly weight: number }
        | undefined;
      const flags = bone?.userData.mmdFlags as
        | {
            readonly appendRotate?: boolean;
            readonly appendTranslate?: boolean;
            readonly appendLocal?: boolean;
          }
        | undefined;
      if (
        !bone ||
        !appendTransform ||
        !changedBoneIndices.has(appendTransform.parentIndex) ||
        (!flags?.appendRotate && !flags?.appendTranslate)
      ) {
        continue;
      }
      const base = preAppendTransforms[index];
      const sourceBone = bones[appendTransform.parentIndex];
      if (!base || !sourceBone) {
        continue;
      }
      bone.position.copy(base.position);
      bone.quaternion.copy(base.quaternion);

      const parentHasAppend = sourceBone.userData.mmdAppendTransform !== undefined;
      if (flags.appendRotate) {
        const sourceRotation =
          !flags.appendLocal && parentHasAppend
            ? appendRotations[appendTransform.parentIndex]
            : sourceBone.quaternion;
        const weightedRotation = weightedThreeQuaternion(
          sourceRotation,
          appendTransform.weight,
          scratchQuaternionA
        );
        appendRotations[index].copy(weightedRotation);
        bone.quaternion.multiply(weightedRotation);
      }
      if (flags.appendTranslate) {
        // IK changed rotations only. Keep the translation from the original append pass.
        bone.position.add(appendTranslations[index]);
      }
      reappliedBoneIndices.add(index);
      changedBoneIndices.add(index);
      changed = true;
    }
  }
}

function resetVectorScratchArray(values: readonly THREE.Vector3[], length: number): void {
  for (let index = 0; index < length; index += 1) {
    values[index]?.set(0, 0, 0);
  }
}

function resetQuaternionScratchArray(values: readonly THREE.Quaternion[], length: number): void {
  for (let index = 0; index < length; index += 1) {
    values[index]?.identity();
  }
}
