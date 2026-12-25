import type { HandGoal } from "../runtime/handOrientation.js";
import { Euler, MathUtils, Quaternion } from "three";
import type { MmdPoseLayer } from "../runtime/index.js";

type XYZ = readonly [number, number, number];
type Arm = {
  readonly upperArm?: string;
  readonly elbow?: string;
  readonly hint?: XYZ;
  readonly wrist?: "keep" | "follow";
} & ({ offset: XYZ; target?: never } | { target: XYZ; offset?: never });

export interface MmdAnimationLayerOptions {
  readonly from: number;
  readonly to: number;
  readonly fade?: number;
  readonly weight?: number;
  readonly bones?: Readonly<Record<string, { translate?: XYZ; rotate?: XYZ }>>;
  readonly ik?: Readonly<Record<string, Arm>>;
}

export interface MmdAnimationLayer {
  weight: number;
  remove(): void;
}

export interface MmdAnimationLayers {
  add(options: MmdAnimationLayerOptions): MmdAnimationLayer;
}

function checkWeight(value: number) {
  if (!(value >= 0 && value <= 1)) throw new RangeError("Layer weight must be in [0, 1]");
  return value;
}

function vector(value: XYZ): XYZ {
  if (value.length !== 3 || !value.every(Number.isFinite))
    throw new RangeError("Expected three finite coordinates");
  return [value[0], value[1], value[2]];
}

// Construct all active-prefix views at registration so seeking needs no new typed arrays.
function views<T extends Uint32Array | Float32Array>(buffer: T, stride: number) {
  return Array.from({ length: buffer.length / stride + 1 }, (_, i) => buffer.subarray(0, i * stride) as T);
}

function buffers(bones: number, arms: number) {
  return {
    bones: views(new Uint32Array(bones), 1),
    deltas: views(new Float32Array(bones * 7), 7),
    arms: views(new Uint32Array(arms * 4), 4),
    goals: views(new Float32Array(arms * 7), 7)
  };
}

export function createAnimationLayers(names: readonly { name: string }[]) {
  function index(name: string) {
    const i = names.findIndex((b) => b.name === name);
    if (i < 0) throw new RangeError("Unknown animation layer bone: " + name);
    return i;
  }
  function compile(options: MmdAnimationLayerOptions) {
    const { from, to, fade = 0 } = options;
    const bones = Object.entries(options.bones ?? {}).map(([name, spec]) => {
      const [x, y, z] = vector(spec.rotate ?? [0, 0, 0]);
      const rotation = new Quaternion().setFromEuler(
        new Euler(MathUtils.degToRad(x), MathUtils.degToRad(y), MathUtils.degToRad(z))
      );
      return { index: index(name), translation: vector(spec.translate ?? [0, 0, 0]), rotation };
    });
    const arms = Object.entries(options.ik ?? {}).map(([name, spec]) => {
      if (!!spec.offset === !!spec.target) throw new TypeError("Specify either offset or target for arm IK");
      const side = name.slice(0, 1);
      const flags = (spec.offset ? 1 : 0) | (spec.hint ? 2 : 0) | (spec.wrist === "follow" ? 4 : 0);
      return {
        indices: [
          index(spec.upperArm ?? side + "腕"),
          index(spec.elbow ?? side + "ひじ"),
          index(name),
          flags
        ],
        target: vector(spec.offset ?? spec.target),
        hint: vector(spec.hint ?? [0, 0, 0])
      };
    });
    return { from, to, fade, bones, arms, weight: checkWeight(options.weight ?? 1) };
  }
  const entries: ReturnType<typeof compile>[] = [];
  let controls: ReturnType<typeof compile> | undefined;
  let storage = buffers(0, 0);
  const output = {
    hands: undefined as readonly HandGoal[] | undefined,
    handWeight: 0,
    boneIndices: storage.bones[0],
    boneValues: storage.deltas[0],
    armIndices: storage.arms[0],
    armValues: storage.goals[0]
  };
  const q = new Quaternion();
  function resize() {
    storage = buffers(
      entries.reduce((n, e) => n + e.bones.length, 0),
      entries.reduce((n, e) => n + e.arms.length, 0)
    );
  }
  const layers: MmdAnimationLayers = {
    add(options) {
      const { from, to, fade = 0 } = options;
      if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || !Number.isFinite(fade) || fade < 0)
        throw new RangeError("Invalid animation layer interval");
      const entry = compile(options);
      // Keep controls last even if a timed layer is added after a pose edit.
      entries.splice(entries.length - (controls ? 1 : 0), 0, entry);
      resize();
      return {
        get weight() {
          return entry.weight;
        },
        set weight(value) {
          entry.weight = checkWeight(value);
        },
        remove() {
          const i = entries.indexOf(entry);
          if (i >= 0) {
            entries.splice(i, 1);
            resize();
          }
        }
      };
    }
  };
  function sample(time: number, direct?: MmdPoseLayer): MmdPoseLayer | undefined {
    if (!entries.length) return direct;
    const { bones, deltas, arms, goals } = storage;
    const bi = bones[bones.length - 1],
      bv = deltas[deltas.length - 1];
    const ai = arms[arms.length - 1],
      av = goals[goals.length - 1];
    let nb = 0,
      na = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const distance = Math.min(time - e.from, e.to - time);
      if (distance < 0 || time >= e.to || !e.weight) continue;
      const w = e.fade
        ? e.weight * MathUtils.smoothstep(distance, 0, Math.min(e.fade, (e.to - e.from) / 2))
        : e.weight;
      if (!w) continue;
      for (let j = 0; j < e.bones.length; j++) {
        const b = e.bones[j];
        bi[nb] = b.index;
        for (let k = 0; k < 3; k++) bv[nb * 7 + k] = b.translation[k] * w;
        q.identity()
          .slerp(b.rotation, w)
          .toArray(bv, nb * 7 + 3);
        nb++;
      }
      for (let j = 0; j < e.arms.length; j++) {
        const a = e.arms[j];
        ai.set(a.indices, na * 4);
        av.set(a.target, na * 7);
        av.set(a.hint, na * 7 + 3);
        av[na * 7 + 6] = w;
        na++;
      }
    }
    if (!nb && !na) return direct;
    if (direct) throw new Error("Cannot combine poseLayer with active model layers");
    output.handWeight = controls?.weight ?? 0;
    output.boneIndices = bones[nb];
    output.boneValues = deltas[nb];
    output.armIndices = arms[na];
    output.armValues = goals[na];
    return output;
  }
  function replaceControls(options?: MmdAnimationLayerOptions, hands?: readonly HandGoal[]) {
    const next = options && compile(options);
    if (controls) entries.pop();
    if (next) entries.push(next);
    controls = next;
    output.hands = hands;
    resize();
  }
  function setControlWeight(weight: number) {
    checkWeight(weight);
    if (controls) controls.weight = weight;
  }
  return { layers, sample, index, replaceControls, setControlWeight };
}
