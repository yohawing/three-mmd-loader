import { Matrix4, Quaternion, Vector3 } from "three";
import type { MmdPoseLayer } from "./types.js";

// Plain data crosses the Worker boundary together with the packed IK goals.
export interface HandGoal {
  wrist: number;
  subtree: number[];
  palm: number | readonly number[];
  fingers: number | readonly number[];
  inverseBasis: number[];
  adjustment: number[];
}

export interface HandPoseLayer extends MmdPoseLayer {
  hands?: readonly HandGoal[];
  handWeight?: number;
}

export class HandOrientation {
  private readonly origin = new Vector3();
  private readonly forward = new Vector3();
  private readonly palm = new Vector3();
  private readonly normal = new Vector3();
  private readonly matrix = new Matrix4();
  private readonly delta = new Matrix4();
  private readonly current = new Quaternion();
  private readonly rotation = new Quaternion();
  private readonly scratch = new Quaternion();

  private direction(out: Vector3, source: HandGoal["palm"], matrices: Float32Array) {
    if (typeof source === "number") out.fromArray(matrices, source * 16 + 12).sub(this.origin);
    else out.fromArray(source);
    return out.normalize();
  }

  apply(matrices: Float32Array, goals: readonly HandGoal[], weight: number) {
    const { origin, forward, palm, normal, matrix, delta, current, rotation, scratch } = this;
    for (let i = 0; i < goals.length; i++) {
      const goal = goals[i];
      matrix.fromArray(matrices, goal.wrist * 16);
      origin.setFromMatrixPosition(matrix);
      current.setFromRotationMatrix(matrix).normalize();
      this.direction(forward, goal.fingers, matrices);
      this.direction(palm, goal.palm, matrices);
      normal.crossVectors(forward, palm);
      // A coincident landmark or parallel axes cannot define a unique hand frame.
      if (normal.lengthSq() < 1e-10) continue;
      normal.normalize();
      palm.crossVectors(normal, forward);
      rotation
        .setFromRotationMatrix(matrix.makeBasis(forward, palm, normal))
        .multiply(scratch.fromArray(goal.adjustment))
        .multiply(scratch.fromArray(goal.inverseBasis));
      scratch.copy(current).slerp(rotation, weight).multiply(current.invert());
      delta.makeRotationFromQuaternion(scratch);
      normal.copy(origin).applyQuaternion(scratch).negate().add(origin);
      delta.setPosition(normal);
      // Rotate all descendants around the wrist, preserving the sampled finger articulation.
      for (let j = 0; j < goal.subtree.length; j++) {
        const offset = goal.subtree[j] * 16;
        matrix.fromArray(matrices, offset).premultiply(delta).toArray(matrices, offset);
      }
    }
  }
}
