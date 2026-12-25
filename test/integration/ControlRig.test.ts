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
      rig.setArmIK("左", { target: [x - 0.1, y, z] });
      rig.setArmIK("左", { target: [x - 0.4, y + 0.3, z - 0.5], pole: [ax, ay - 2, az - 2], wrist: "keep" });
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
    rig.rotate(name, [90, 0, 0]);
    rig.rotate(name, [60, 0, 0]);
    rig.weight = 0.5;
    model.layers.add({ from: 0, to: 1, bones: { [name]: { translate: [0, 0, 1] } } });
    expect(() => rig.rotate("missing", [0, 0, 0])).toThrow(/missing/);
    expect(() => (rig.weight = 2)).toThrow();
    expect(() => rig.setArmIK("右", { target: [0, 0, 0] })).toThrow();
    const edited = sample();
    expect(edited.position[2]).toBeCloseTo(initial.position[2] + 1);
    expect(edited.rotation[0]).toBeCloseTo(Math.sin(Math.PI / 12));
    expect(sample()).toEqual(edited);
    rig.clear();
    expect(sample().rotation).toEqual(initial.rotation);
    expect(sample().position).toEqual(edited.position);
  } finally {
    disposeMmdModel(model);
  }
});
