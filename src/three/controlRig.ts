import type { HandGoal } from "../runtime/handOrientation.js";
import { Euler, Matrix4, Quaternion, Vector3, type SkinnedMesh } from "three";
import type { MmdAnimationLayerOptions } from "./animationLayers.js";

type XYZ = readonly [number, number, number];

type ArmSide = "left" | "right";

function bonePrefix(side: ArmSide) {
  if (side === "left") return "左";
  if (side === "right") return "右";
  throw new RangeError("Expected left or right");
}

export interface MmdControlRig {
  /** Blend all controls together without changing registered animation layers. */
  weight: number;
  /** Last evaluated model-space MMD pose, independent of the scene transform. */
  getPose(name: string): { position: XYZ; rotation: readonly [number, number, number, number] };
  /** Replace the bone-local XYZ rotation delta in radians. */
  rotate(name: string, radians: XYZ): void;
  /** MMD model-space position and optional elbow pole. Rotation is absolute XYZ Euler
   * in radians. Omit it to preserve the pre-IK wrist orientation. */
  setArmIK(side: ArmSide, options: { position: XYZ; rotation?: XYZ; pole?: XYZ }): void;
  /** Drop all controls and reset weight to one. Apply with the next model update. */
  clear(): void;
}

export function createControlRig(
  mesh: SkinnedMesh,
  bones: readonly { position: XYZ; parentIndex: number }[],
  index: (name: string) => number,
  replace: (options?: MmdAnimationLayerOptions, hands?: readonly HandGoal[]) => void,
  setWeight: (weight: number) => void
): MmdControlRig {
  let edits: Pick<MmdAnimationLayerOptions, "bones" | "ik"> = {};
  let weight = 1;
  let hands: HandGoal[] = [];
  function handGoal(wrist: number, rotation: XYZ): HandGoal {
    if (!Array.isArray(rotation) || rotation.length !== 3 || !rotation.every(Number.isFinite))
      throw new RangeError("Expected three finite wrist angles in radians");
    const subtree = [wrist];
    for (let i = 0; i < bones.length; i++) {
      let p = bones[i].parentIndex;
      for (let n = 0; p >= 0 && n < bones.length; n++) {
        if (p === wrist) {
          subtree.push(i);
          break;
        }
        p = bones[p].parentIndex;
      }
    }
    const [x, y, z] = rotation;
    return { wrist, subtree, rotation: new Quaternion().setFromEuler(new Euler(x, y, z, "XYZ")).toArray() };
  }
  function commit(next: typeof edits, goals = hands) {
    replace({ ...next, from: -Infinity, to: Infinity, weight }, goals);
    hands = goals;
    edits = next;
  }
  function rotate(name: string, radians: XYZ) {
    commit({ ...edits, bones: { ...edits.bones, [name]: { rotate: [...radians] } } });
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
    rotate,
    setArmIK(side, { position, rotation, pole }) {
      const wristName = bonePrefix(side) + "手首";
      const wrist = index(wristName);
      const goals = hands.filter((g) => g.wrist !== wrist);
      if (rotation !== undefined) goals.push(handGoal(wrist, rotation));
      commit(
        {
          ...edits,
          ik: { ...edits.ik, [wristName]: { target: [...position], hint: pole && [...pole] } }
        },
        goals
      );
    },
    clear() {
      replace();
      hands = [];
      edits = {};
      weight = 1;
    }
  };
}
