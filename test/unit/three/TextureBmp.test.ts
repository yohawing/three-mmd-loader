import { expect, it } from "vitest";
import { createTextureLoadRequest, evaluateMmdBmpTextureAlpha } from "../../../src/three/texture-bmp.js";

function bmp(alpha: number[], masked = false) {
  const offset = masked ? 122 : 54;
  const bytes = new Uint8Array(offset + alpha.length * 4);
  const view = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, offset, true);
  view.setUint32(14, offset - 14, true);
  view.setInt32(18, alpha.length, true);
  view.setInt32(22, -1, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 32, true);
  if (masked) {
    view.setUint32(30, 3, true);
    [0xff0000, 0xff00, 0xff, 0xff000000].forEach((mask, i) => view.setUint32(54 + i * 4, mask, true));
  }
  alpha.forEach((a, i) => bytes.set([12, 34, 56, a], offset + 4 * i));
  return bytes;
}

it.each(["hair.bmp", "hair.spa", "hair.sph"])("keeps zero-filled BI_RGB padding opaque in %s", async (name) => {
  const bytes = bmp([0, 0]);
  const blob = new Blob([bytes], { type: "image/bmp" });
  const url = URL.createObjectURL(blob);
  try {
    const request = await createTextureLoadRequest(name.endsWith(".bmp") ? blob : url, name);
    try {
      const result = await (await fetch(request.url)).arrayBuffer();
      expect(request.alphaMode).toBe("opaque");
      expect(evaluateMmdBmpTextureAlpha(result)).toBe("opaque");
      expect(new Uint8Array(result).slice(-8)).toEqual(new Uint8Array([12, 34, 56, 255, 12, 34, 56, 255]));
    } finally {
      if (request.revokeUrl) URL.revokeObjectURL(request.url);
    }
  } finally {
    URL.revokeObjectURL(url);
  }
});

it("preserves explicit zero alpha and mixed legacy alpha", async () => {
  for (const bytes of [bmp([0, 0], true), bmp([0, 128])]) {
    const request = await createTextureLoadRequest(new Blob([bytes]), "hair.bmp");
    try {
      expect(request.alphaMode).toBe("alphaBlend");
      const result = new Uint8Array(await (await fetch(request.url)).arrayBuffer());
      expect(result.slice(-8)).toEqual(bytes.slice(-8));
    } finally {
      URL.revokeObjectURL(request.url);
    }
  }
});
