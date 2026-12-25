import type { HandGoal } from "../runtime/handOrientation.js";
import { Euler, MathUtils, Matrix4, Quaternion, Vector3, type SkinnedMesh } from "three";
import type { MmdAnimationLayerOptions } from "./animationLayers.js";

type XYZ = readonly [number, number, number];

type ArmSide = "left" | "right";
const axes = {
  up: [0, 1, 0],
  down: [0, -1, 0],
  left: [1, 0, 0],
  right: [-1, 0, 0],
  forward: [0, 0, -1],
  back: [0, 0, 1]
} as const;
type HandDirection = keyof typeof axes | XYZ | { bone: string };
type WristAngles = { bend?: number; tilt?: number; twist?: number };
type Hand = WristAngles & { palmToward: HandDirection; fingersToward: HandDirection };

function bonePrefix(side: ArmSide) {
  if (side === "left") return "左";
  if (side === "right") return "右";
  throw new RangeError("Expected left or right");
}

function wristRotation(side: ArmSide, { bend = 0, tilt = 0, twist = 0 }: WristAngles) {
  if (![bend, tilt, twist].every(Number.isFinite)) throw new RangeError("Expected finite wrist angles");
  return new Quaternion().setFromEuler(
    new Euler(
      MathUtils.degToRad(twist),
      MathUtils.degToRad(side === "left" ? -tilt : tilt),
      MathUtils.degToRad(bend)
    )
  );
}

export interface MmdControlRig {
  /** Blend all controls together without changing registered animation layers. */
  weight: number;
  /** Last evaluated model-space MMD pose, independent of the scene transform. */
  getPose(name: string): { position: XYZ; rotation: readonly [number, number, number, number] };
  /** Replace the bone-local XYZ rotation delta in degrees. */
  rotate(name: string, degrees: XYZ): void;
  /** Replace one wrist goal. Both target and pole are points in MMD model space. */
  setArmIK(
    side: ArmSide,
    options: { target: XYZ; pole?: XYZ; wrist?: "keep" | "follow"; hand?: Hand }
  ): void;
  /** Replace wrist fine tuning in degrees, relative to the requested hand frame or FK pose. */
  adjustWrist(side: ArmSide, angles: WristAngles): void;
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
  function direction(value: HandDirection) {
    if (typeof value === "string" && Object.hasOwn(axes, value)) return axes[value];
    if (value && typeof value === "object" && "bone" in value && typeof value.bone === "string")
      return index(value.bone);
    if (Array.isArray(value) && value.length === 3 && value.every(Number.isFinite) && Math.hypot(...value))
      return [...value];
    throw new RangeError("Expected a hand direction, { bone: name }, or a nonzero vector");
  }
  function basis(side: ArmSide) {
    const point = (name: string) => new Vector3().fromArray(bones[index(bonePrefix(side) + name)].position);
    const forward = point("中指１").sub(point("手首")).normalize();
    const width = point("人指１").sub(point("小指１"));
    const palm = width.cross(forward).multiplyScalar(side === "left" ? 1 : -1);
    if (palm.lengthSq() < 1e-10) throw new RangeError("Cannot determine palm from finger bones");
    palm.normalize();
    return new Quaternion().setFromRotationMatrix(
      new Matrix4().makeBasis(forward, palm, new Vector3().crossVectors(forward, palm))
    );
  }
  function handGoal(side: ArmSide, hand: Hand): HandGoal {
    const wrist = index(bonePrefix(side) + "手首");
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
    const palm = direction(hand.palmToward),
      fingers = direction(hand.fingersToward);
    if (
      palm === wrist ||
      fingers === wrist ||
      (typeof palm === "number" && palm === fingers) ||
      (typeof palm !== "number" &&
        typeof fingers !== "number" &&
        new Vector3()
          .fromArray(palm)
          .normalize()
          .cross(new Vector3().fromArray(fingers).normalize())
          .lengthSq() < 1e-10)
    )
      throw new RangeError("Hand directions must define distinct nonparallel axes");
    return {
      wrist,
      subtree,
      palm,
      fingers,
      inverseBasis: basis(side).invert().toArray(),
      adjustment: wristRotation(side, hand).toArray()
    };
  }
  function commit(next: typeof edits, goals = hands) {
    replace({ ...next, from: -Infinity, to: Infinity, weight }, goals);
    hands = goals;
    edits = next;
  }
  function rotate(name: string, degrees: XYZ) {
    commit({ ...edits, bones: { ...edits.bones, [name]: { rotate: [...degrees] } } });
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
    setArmIK(side, { target, pole, wrist, hand }) {
      const wristName = bonePrefix(side) + "手首";
      if (wrist !== undefined && wrist !== "keep" && wrist !== "follow")
        throw new RangeError("Invalid wrist mode");
      const wristIndex = index(wristName);
      const goals = hands.filter((g) => g.wrist !== wristIndex);
      if (hand) goals.push(handGoal(side, hand));
      commit(
        {
          ...edits,
          ik: {
            ...edits.ik,
            [wristName]: {
              target: [...target],
              hint: pole && [...pole],
              wrist
            }
          }
        },
        goals
      );
    },
    adjustWrist(side, angles) {
      const wristName = bonePrefix(side) + "手首";
      const wrist = index(wristName);
      const delta = wristRotation(side, angles);
      const goal = hands.find((g) => g.wrist === wrist);
      if (goal) {
        goal.adjustment = delta.toArray();
      } else {
        const frame = basis(side);
        const e = new Euler().setFromQuaternion(frame.clone().multiply(delta).multiply(frame.invert()));
        rotate(wristName, [
          MathUtils.radToDeg(e.x),
          MathUtils.radToDeg(e.y),
          MathUtils.radToDeg(e.z)
        ]);
      }
    },
    clear() {
      replace();
      hands = [];
      edits = {};
      weight = 1;
    }
  };
}
