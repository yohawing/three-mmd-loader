import { Vector3 } from "three";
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
      rig.setArmIK("left", { target: [x - 0.1, y, z] });
      rig.setArmIK("left", { target: [x - 0.4, y + 0.3, z - 0.5], pole: [ax, ay - 2, az - 2], wrist: "keep" });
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
    expect(() => rig.setArmIK("right", { target: [0, 0, 0] })).toThrow();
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
      const sides = ["左", "右"] as const;
      const fingers = (side: string) =>
        point(side + "中指１")
          .sub(point(side + "手首"))
          .normalize();
      const width = (side: string) =>
        point(side + "人指１")
          .sub(point(side + "小指１"))
          .normalize();
      await update();
      const original = point("左中指先");
      for (const side of sides) {
        rig.setArmIK(side === "左" ? "left" : "right", {
          target: [side === "左" ? 2 : -2, 16, -2],
          hand: { palmToward: { bone: "頭" }, fingersToward: "up" }
        });
      }
      await update();
      const first = point("左中指先");
      await update();
      expect(point("左中指先").distanceTo(first)).toBeLessThan(1e-5);
      for (const side of sides) {
        const wrist = point(side + "手首");
        expect(wrist.distanceTo(new Vector3(side === "左" ? 2 : -2, 16, -2))).toBeLessThan(1e-4);
        expect(fingers(side).y).toBeCloseTo(1, 5);
        const palm = width(side)
          .cross(fingers(side))
          .normalize()
          .multiplyScalar(side === "左" ? 1 : -1);
        expect(palm.dot(point("頭").sub(wrist).setY(0).normalize())).toBeCloseTo(1, 5);
      }
      const leftWidth = width("左"),
        rightWidth = width("右");
      for (const side of sides) rig.adjustWrist(side === "左" ? "left" : "right", { tilt: 20 });
      await update();
      expect(fingers("左").dot(leftWidth)).toBeGreaterThan(0.25);
      expect(fingers("右").dot(rightWidth)).toBeGreaterThan(0.25);
      rig.adjustWrist("left", { twist: 90 });
      await update();
      expect(fingers("左").y).toBeCloseTo(1, 5);
      expect(Math.abs(width("左").dot(leftWidth))).toBeLessThan(0.1);
      expect(() =>
        rig.setArmIK("left", { target: [1, 2, 3], hand: { palmToward: "up", fingersToward: "down" } })
      ).toThrow(/nonparallel/);
      for (const invalid of ["upp", "頭", "toString", { bone: 1 }, [0, 0, 0]]) {
        expect(() =>
          rig.setArmIK("left", {
            target: [1, 2, 3],
            // @ts-expect-error Simulate untyped JSON input.
            hand: { palmToward: invalid, fingersToward: "up" }
          })
        ).toThrow(/hand direction/);
      }
      // @ts-expect-error Only English side names are accepted.
      expect(() => rig.adjustWrist("左", {})).toThrow(/left or right/);
      rig.adjustWrist("left", { bend: 15 });
      await update();
      const towardHead = point("頭").sub(point("左手首")).setY(0).normalize();
      expect(fingers("左").dot(towardHead)).toBeCloseTo(Math.sin(Math.PI / 12), 4);
      rig.setArmIK("left", {
        target: [2, 16, -2],
        hand: { palmToward: [0, 0, -1], fingersToward: [1, 1, 0] }
      });
      await update();
      expect(fingers("左").dot(new Vector3(1, 1, 0).normalize())).toBeCloseTo(1, 5);
      rig.weight = 0.5;
      await update();
      const partial = point("左中指先");
      await update();
      expect(point("左中指先").distanceTo(partial)).toBeLessThan(1e-5);
      rig.weight = 0;
      await update();
      expect(point("左中指先").distanceTo(original)).toBeLessThan(1e-5);
      rig.clear();
      rig.adjustWrist("left", { bend: 25 });
      await update();
      expect(point("左中指先").distanceTo(original)).toBeGreaterThan(0.1);
      rig.clear();
      await update();
      expect(point("左中指先").distanceTo(original)).toBeLessThan(1e-5);
    } finally {
      disposeMmdModel(model);
      factory.dispose();
    }
  }
);
