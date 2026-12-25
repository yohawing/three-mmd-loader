import { Euler, Quaternion, Vector3 } from "three";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
import { ThreeMmdLoader, disposeMmdModel } from "../../src/three/index.js";
import { createWorkerMmdRuntimeFactory, type MmdRuntimeWorkerLike } from "../../src/worker/index.js";

it.each([false, true])(
  "reads and edits MMD model space independently of scene placement (worker %s)",
  async (worker) => {
    const factory = createWorkerMmdRuntimeFactory({
      wasmRuntime: true,
      sharedMemory: "disabled",
      workerFactory: () => new Worker(resolve("dist/worker/node-entry.js")) as unknown as MmdRuntimeWorkerLike
    });
    const loader = new ThreeMmdLoader({ runtimeFactory: worker ? factory : undefined });
    const model = await loader.loadModel(readFileSync("test/fixtures/test_semi_basic_bone.pmx"));
    try {
      await model.runtime.whenReady?.();
      const rig = model.controlRig;
      const update = () => model.updateAsync(1, { physics: false });
      await update();
      const before = rig.getPose("左手首");
      model.root.position.set(4, 5, 6);
      model.root.rotation.y = 1;
      model.root.scale.set(1.2, 1.5, 1.3);
      const [x, y, z] = before.position;
      const [ax, ay, az] = rig.getPose("左腕").position;
      rig.setArmIK("left", { position: [x - 0.1, y, z] });
      rig.setArmIK("left", { position: [x - 0.4, y + 0.3, z - 0.5], pole: [ax, ay - 2, az - 2] });
      await update();
      const result = rig.getPose("左手首");
      expect(result.position[0]).toBeCloseTo(x - 0.4, 4);
      expect(result.position[1]).toBeCloseTo(y + 0.3, 4);
      expect(result.position[2]).toBeCloseTo(z - 0.5, 4);
      expect(Math.abs(result.rotation[3])).toBeCloseTo(Math.abs(before.rotation[3]), 4);
      rig.weight = 0;
      await update();
      rig.getPose("左手首").position.forEach((v, i) => expect(v).toBeCloseTo(before.position[i], 4));
      rig.clear();
      expect(rig.weight).toBe(1);
      await update();
      rig.getPose("左手首").position.forEach((v, i) => expect(v).toBeCloseTo(before.position[i], 4));
    } finally {
      disposeMmdModel(model);
      factory.dispose();
    }
  }
);

it("replaces FK edits, preserves timed layers and leaves the last valid edit intact on errors", async () => {
  const loader = new ThreeMmdLoader();
  const model = await loader.loadModel(readFileSync("test/fixtures/test_1bone_cube.pmx"));
  try {
    model.setAnimation(await loader.loadAnimation(readFileSync("test/fixtures/test_1bone_cube_motion.vmd")));
    const rig = model.controlRig;
    const name = "全ての親";
    const sample = () => {
      model.update(0, { physics: false });
      return rig.getPose(name);
    };
    const initial = sample();
    rig.rotate(name, [Math.PI / 2, 0, 0]);
    rig.rotate(name, [Math.PI / 3, 0, 0]);
    rig.weight = 0.5;
    model.layers.add({ from: 0, to: 1, bones: { [name]: { translate: [0, 0, 1] } } });
    expect(() => rig.rotate("missing", [0, 0, 0])).toThrow(/missing/);
    expect(() => (rig.weight = 2)).toThrow();
    expect(() => rig.setArmIK("right", { position: [0, 0, 0] })).toThrow();
    const edited = sample();
    expect(edited.position[2]).toBeCloseTo(initial.position[2] + 1);
    expect(edited.rotation[0]).toBeCloseTo(Math.sin(Math.PI / 12));
    expect(sample()).toEqual(edited);
    rig.clear();
    expect(sample().rotation).toEqual(initial.rotation);
    expect(sample().position).toEqual(edited.position);
    model.layers.add({ from: 0, to: 1, bones: { [name]: { rotate: [Math.PI / 2, 0, 0] } } });
    expect(sample().rotation[0]).toBeCloseTo(Math.SQRT1_2);
  } finally {
    disposeMmdModel(model);
  }
});

it.each([false, true])(
  "orients both hands in model space without accumulating (worker %s)",
  async (worker) => {
    const factory = createWorkerMmdRuntimeFactory({
      wasmRuntime: true,
      sharedMemory: "disabled",
      workerFactory: () => new Worker(resolve("dist/worker/node-entry.js")) as unknown as MmdRuntimeWorkerLike
    });
    const loader = new ThreeMmdLoader({ runtimeFactory: worker ? factory : undefined });
    const model = await loader.loadModel(readFileSync("test/fixtures/test_semi_basic_bone.pmx"));
    try {
      await model.runtime.whenReady?.();
      const rig = model.controlRig;
      const update = () => model.updateAsync(1, { physics: false });
      const point = (name: string) => new Vector3(...rig.getPose(name).position);
      const orientation = (name: string) => new Quaternion(...rig.getPose(name).rotation);
      const position = [2, 16, -2] as const;
      const rotation = [0.3, -0.6, Math.PI / 2] as const;
      const expected = new Quaternion().setFromEuler(new Euler(...rotation, "XYZ"));
      await update();
      const original = point("左中指先");
      const before = orientation("左手首");
      const finger = original.clone().sub(point("左手首")).applyQuaternion(before.clone().invert());
      rig.setArmIK("left", { position, rotation });
      rig.setArmIK("right", { position: [-2, 16, -2], rotation: [0, Math.PI / 2, 0] });
      expect(() => rig.setArmIK("left", { position, rotation: [0, NaN, 0] })).toThrow(/finite/);
      await update();
      expect(point("左手首").distanceTo(new Vector3(...position))).toBeLessThan(1e-4);
      expect(orientation("左手首").angleTo(expected)).toBeLessThan(1e-3);
      expect(Math.abs(orientation("右手首").y)).toBeCloseTo(Math.SQRT1_2, 5);
      const tip = point("左中指先");
      expect(tip.distanceTo(finger.applyQuaternion(expected).add(point("左手首")))).toBeLessThan(1e-4);
      await update();
      expect(point("左中指先").distanceTo(tip)).toBeLessThan(1e-5);
      rig.weight = 0.5;
      await update();
      expect(orientation("左手首").angleTo(before.clone().slerp(expected, 0.5))).toBeLessThan(1e-3);
      rig.weight = 0;
      await update();
      expect(point("左中指先").distanceTo(original)).toBeLessThan(1e-5);
      rig.weight = 1;
      rig.setArmIK("left", { position });
      await update();
      expect(orientation("左手首").angleTo(before)).toBeLessThan(1e-3);
      expect(Math.abs(orientation("右手首").y)).toBeCloseTo(Math.SQRT1_2, 5);
      rig.clear();
      await update();
      expect(point("左中指先").distanceTo(original)).toBeLessThan(1e-5);
    } finally {
      disposeMmdModel(model);
      factory.dispose();
    }
  }
);
