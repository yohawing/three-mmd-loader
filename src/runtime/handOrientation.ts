import { Matrix4, Quaternion, Vector3 } from "three";
import type { MmdPoseLayer } from "./types.js";

// Plain data crosses the Worker boundary together with the packed IK goals.
export interface HandGoal {
  wrist: number;
  subtree: number[];
  rotation: number[];
}

export interface HandPoseLayer extends MmdPoseLayer {
  hands?: readonly HandGoal[];
  handWeight?: number;
}

export class HandOrientation {
  private readonly origin = new Vector3();
  private readonly translation = new Vector3();
  private readonly matrix = new Matrix4();
  private readonly delta = new Matrix4();
  private readonly current = new Quaternion();
  private readonly rotation = new Quaternion();
  private readonly scratch = new Quaternion();

  apply(matrices: Float32Array, goals: readonly HandGoal[], weight: number) {
    const { origin, translation, matrix, delta, current, rotation, scratch } = this;
    for (let i = 0; i < goals.length; i++) {
      const goal = goals[i];
      matrix.fromArray(matrices, goal.wrist * 16);
      origin.setFromMatrixPosition(matrix);
      current.setFromRotationMatrix(matrix).normalize();
      rotation.fromArray(goal.rotation);
      scratch.copy(current).slerp(rotation, weight).multiply(current.invert());
      delta.makeRotationFromQuaternion(scratch);
      translation.copy(origin).applyQuaternion(scratch).negate().add(origin);
      delta.setPosition(translation);
      // Rotate all descendants around the wrist, preserving the sampled finger articulation.
      for (let j = 0; j < goal.subtree.length; j++) {
        const offset = goal.subtree[j] * 16;
        matrix.fromArray(matrices, offset).premultiply(delta).toArray(matrices, offset);
      }
    }
  }
}
