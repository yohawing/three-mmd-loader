import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { beforeAll, expect, it } from "vitest";
import * as wasm from "../../src/parser/wasm/generated/mmd_anim_wasm.js";
import { DefaultMmdRuntime, MmdAnimRuntime, type MmdPoseLayer } from "../../src/runtime/index.js";
import { ThreeMmdLoader, disposeMmdModel } from "../../src/three/index.js";
import { createWorkerMmdRuntimeFactory, type MmdRuntimeWorkerLike } from "../../src/worker/index.js";

beforeAll(() => {
  wasm.initSync({ module: readFileSync(resolve("artifacts/mmd-anim/runtime/mmd_anim_wasm_bg.wasm")) });
});

const layer: MmdPoseLayer = {
  boneIndices: Uint32Array.of(0),
  boneValues: Float32Array.of(0, 1, 0, 0, 0, 0, 1),
  armIndices: Uint32Array.of(0, 1, 2, 3),
  armValues: Float32Array.of(-1, 0, 0, 1, 2, 0, 1)
};

it("rejects unsupported runtimes explicitly", () => {
  expect(() => new DefaultMmdRuntime().evaluate(0, { poseLayer: layer })).toThrow(/pose layer/);

});

it("solves the arm after translation even with MMD IK off and clears the rest pose", () => {
  const model = new wasm.WasmMmdModel(Int32Array.of(-1, 0, 1), Float32Array.of(0, 0, 0, 1, 0, 0, 1, 0, 0));
  const runtime = new MmdAnimRuntime({ wasm, model });
  try {
    for (let i = 0; i < 2; i++) {
      runtime.evaluate(0, { poseLayer: layer, ik: false });
      const world = runtime.debugState().stages.ik.worldMatricesColumnMajor;
      expect(world[44]).toBeCloseTo(1);
      expect(world[45]).toBeCloseTo(1);
      expect(world[29]).toBeCloseTo(1 + Math.sqrt(0.75));
    }
    runtime.evaluate(0);
    expect(runtime.debugState().stages.ik.worldMatricesColumnMajor[44]).toBeCloseTo(2);
  } finally {
    runtime.dispose();
  }
});

it.each([false, true])(
  "samples fades, seek and removal on rest and VMD (worker %s)",
  async (worker) => {
    const factory = createWorkerMmdRuntimeFactory({
      wasmRuntime: true,
      sharedMemory: "disabled",
      workerFactory: () => new Worker(resolve("dist/worker/node-entry.js")) as unknown as MmdRuntimeWorkerLike
    });
    const loader = new ThreeMmdLoader({ runtimeFactory: worker ? factory : undefined });
    const model = await loader.loadModel(readFileSync("test/fixtures/test_1bone_cube.pmx"));
    try {
      await model.runtime.whenReady?.();
      const bone = model.mesh.skeleton.bones[0];
      for (const clip of [false, true]) {
        if (clip)
          model.setAnimation(
            await loader.loadAnimation(readFileSync("test/fixtures/test_1bone_cube_motion.vmd"))
          );
        const sample = async (t: number) => {
          await model.updateAsync(t, { physics: false });
          return bone.position.y;
        };
        const rest = await sample(1.25);
        const handle = model.layers.add({
          from: 1,
          to: 3,
          fade: 0.5,
          bones: { 全ての親: { translate: [0, 2, 0] } }
        });
        expect(await sample(1.25)).toBeCloseTo(rest + 1);
        await sample(2);
        expect(await sample(1.25)).toBeCloseTo(rest + 1);
        handle.weight = 0;
        expect(await sample(1.25)).toBeCloseTo(rest);
        handle.weight = 0.5;
        expect(await sample(1.25)).toBeCloseTo(rest + 0.5);
        handle.remove();
        expect(await sample(1.25)).toBeCloseTo(rest);
      }
    } finally {
      disposeMmdModel(model);
      factory.dispose();
    }
  }
);

it(
  "applies overlapping arm offsets in order across twist bones on both threads",
  async () => {
    const factory = createWorkerMmdRuntimeFactory({
      wasmRuntime: true,
      workerFactory: () => new Worker(resolve("dist/worker/node-entry.js")) as unknown as MmdRuntimeWorkerLike
    });
    try {
      for (const runtimeFactory of [undefined, factory]) {
        const loader = new ThreeMmdLoader({ runtimeFactory });
        const model = await loader.loadModel(readFileSync("test/fixtures/test_semi_basic_bone.pmx"));
        try {
          await model.runtime.whenReady?.();
          const sample = async () => {
            await model.updateAsync(1, { physics: false });
            model.mesh.updateMatrixWorld(true);
            const wrist = model.mesh.skeleton.bones[model.bones.findIndex((b) => b.name === "左手首")];
            if (!wrist) throw new Error("Missing wrist");
            return wrist.matrixWorld.elements.slice(12, 15);
          };
          const before = await sample();
          const first = model.layers.add({ from: 0, to: 2, ik: { 左手首: { offset: [-0.4, 0, 0] } } });
          const second = model.layers.add({ from: 0, to: 2, ik: { 左手首: { offset: [0, 0.2, 0] } } });
          const after = await sample();
          expect(after[0]).toBeCloseTo(before[0] - 0.4, 4);
          expect(after[1]).toBeCloseTo(before[1] + 0.2, 4);
          first.remove();
          second.remove();
          expect(await sample()).toEqual(before);
        } finally {
          disposeMmdModel(model);
        }
      }
    } finally {
      factory.dispose();
    }
  }
);
