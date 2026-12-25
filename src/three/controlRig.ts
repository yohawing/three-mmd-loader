import { Matrix4, Quaternion, Vector3, type SkinnedMesh } from "three";
import type { MmdAnimationLayerOptions } from "./animationLayers.js";

type XYZ = readonly [number, number, number];

export interface MmdControlRig {
  /** Blend all controls together without changing registered animation layers. */
  weight: number;
  /** Last evaluated model-space MMD pose, independent of the scene transform. */
  getPose(name: string): { position: XYZ; rotation: readonly [number, number, number, number] };
  /** Replace the bone-local XYZ rotation delta in degrees. */
  rotate(name: string, degrees: XYZ): void;
  /** Replace one wrist goal. Both target and pole are points in MMD model space. */
  setArmIK(side: "左" | "右", options: { target: XYZ; pole?: XYZ; wrist?: "keep" | "follow" }): void;
  /** Drop all controls and reset weight to one. Apply with the next model update. */
  clear(): void;
}

export function createControlRig(
  mesh: SkinnedMesh,
  index: (name: string) => number,
  replace: (options?: MmdAnimationLayerOptions) => void,
  setWeight: (weight: number) => void
): MmdControlRig {
  let edits: Pick<MmdAnimationLayerOptions, "bones" | "ik"> = {};
  let weight = 1;
  function commit(next: typeof edits) {
    replace({ ...next, from: -Infinity, to: Infinity, weight });
    edits = next;
  }
  return {
    get weight() {
      return weight;
    },
    set weight(value) {
      setWeight(value);
      weight = value;
    },
    getPose(name) {
      const bone = mesh.skeleton.bones[index(name)];
      bone.updateWorldMatrix(true, false);
      const local = new Matrix4().copy(mesh.matrixWorld).invert().multiply(bone.matrixWorld);
      const p = new Vector3(),
        q = new Quaternion();
      local.decompose(p, q, new Vector3());
      return { position: [p.x, p.y, -p.z], rotation: [-q.x, -q.y, q.z, q.w] };
    },
    rotate(name, degrees) {
      commit({ ...edits, bones: { ...edits.bones, [name]: { rotate: [...degrees] } } });
    },
    setArmIK(side, { target, pole, wrist }) {
      if (side !== "左" && side !== "右") throw new RangeError("Expected 左 or 右");
      if (wrist !== undefined && wrist !== "keep" && wrist !== "follow")
        throw new RangeError("Invalid wrist mode");
      commit({
        ...edits,
        ik: {
          ...edits.ik,
          [side + "手首"]: {
            target: [...target],
            hint: pole && [...pole],
            wrist
          }
        }
      });
    },
    clear() {
      replace();
      edits = {};
      weight = 1;
    }
  };
}
