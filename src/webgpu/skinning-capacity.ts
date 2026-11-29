import { REVISION, type SkinnedMesh, type WebGPURenderer } from "three/webgpu";

const bytesPerBoneMatrix = 16 * Float32Array.BYTES_PER_ELEMENT;
const texelsPerBoneMatrix = 4;

export function validateMmdTslSkinningCapacity(
  mesh: SkinnedMesh,
  renderer: WebGPURenderer
): void {
  const backend = renderer.backend as unknown as {
    readonly isWebGPUBackend?: boolean;
    readonly device?: {
      readonly limits: {
        readonly maxUniformBufferBindingSize: number;
        readonly maxTextureDimension2D?: number;
      };
    };
  };
  let maxBytes: number | undefined;
  if (backend.isWebGPUBackend === true) {
    maxBytes = backend.device?.limits.maxUniformBufferBindingSize;
  } else {
    const context = renderer.getContext() as WebGL2RenderingContext;
    maxBytes = context.getParameter(context.MAX_UNIFORM_BLOCK_SIZE) as number;
  }
  if (typeof maxBytes !== "number" || !Number.isFinite(maxBytes) || maxBytes < bytesPerBoneMatrix) {
    throw new Error("Cannot check TSL bone capacity. Initialize the renderer before attaching a model.");
  }
  const boneCount = mesh.skeleton.bones.length;
  let maxBones = Math.floor(maxBytes / bytesPerBoneMatrix);
  if (boneCount <= maxBones) {
    return;
  }

  // Three r186+ falls back to a bone texture on native WebGPU. Match the
  // four-texel row alignment in Skeleton.computeBoneTexture; Three allocates it.
  if (backend.isWebGPUBackend === true && Number.parseInt(REVISION, 10) >= 186) {
    const maxTexture = backend.device?.limits.maxTextureDimension2D;
    if (typeof maxTexture === "number" && Number.isFinite(maxTexture) && maxTexture >= texelsPerBoneMatrix) {
      const size = Math.floor(maxTexture / texelsPerBoneMatrix) * texelsPerBoneMatrix;
      maxBones = Math.max(maxBones, size * size / texelsPerBoneMatrix);
    }
  }

  if (boneCount > maxBones) {
    const error = new RangeError(
      `This model has ${boneCount} bones, but this TSL renderer supports at most ${maxBones}. ` +
      "Use the non-TSL WebGL renderer to display this model."
    );
    error.name = "MmdTslSkinningCapacityError";
    throw error;
  }
}
