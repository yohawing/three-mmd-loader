import * as THREE from "three";
import { describe, expect, it } from "vitest";

import type {
  MaterialInfo,
  MaterialMorphOffset,
  MaterialRuntimeState,
  MorphData
} from "../../../src/parser/model/modelTypes.js";
import { attachMmdMaterialFactors, attachMmdSphereTexture } from "../../../src/three/material/material-shader-hooks.js";
import { MMD_ALPHA_ZERO_DISCARD_THRESHOLD } from "../../../src/three/material/material-metadata.js";
import { createMmdMaterialMorphSync } from "../../../src/three/material/material-morph.js";
import { castsMmdReferenceShadow } from "../../../src/three/material/material-shadow-casting.js";
import { syncMmdMaterialStates } from "../../../src/three/material/material-sync.js";
import { createThreeMmdMaterials } from "../../../src/three/materials.js";
import { createMmdMaterialRenderOrderMeshes, createMmdOutlineMeshes } from "../../../src/three/outline.js";
import { createMmdTslMaterialFromSource } from "../../../src/webgpu/material-assembly.js";
import { syncMmdTslMorphedMaterialState, syncOutlineMaterialState } from "../../../src/webgpu/pipeline.js";

type Uniforms = Record<string, { value: unknown }>;

describe("material morph sync", () => {
  it("installs nothing for a model without material morph offsets", () => {
    const fixture = createFixture([createMorph([])]);
    expect(fixture.sync).toBeUndefined();
    expect(fixture.materials[0].userData.mmdMaterialState).toBeUndefined();
  });

  it("blends multiply offsets toward the offset value and accumulates add offsets", () => {
    const multiply = createOffset(0, "multiply", {
      diffuse: [0.5, 2, 1, 0.5],
      specular: [2, 2, 2],
      specularPower: 0.5,
      ambient: [0, 1, 1],
      edgeColor: [1, 1, 1, 0.5],
      edgeSize: 3,
      textureFactor: [0.5, 1, 1, 0],
      sphereTextureFactor: [1, 0.5, 1, 1],
      toonTextureFactor: [1, 1, 0.5, 1]
    });
    const add = createOffset(0, "add", {
      diffuse: [0.1, 0, 0, 0],
      specular: [0, 0.2, 0],
      specularPower: 8,
      ambient: [0, 0, 0.3],
      edgeColor: [0.4, 0, 0, 0],
      edgeSize: 1,
      textureFactor: [0.1, 0.2, 0.3, 0.4],
      sphereTextureFactor: [0.5, 0, 0, 0],
      toonTextureFactor: [0, 0, 0, 0.25]
    });
    const fixture = createFixture([createMorph([multiply]), createMorph([add]), createMorph([multiply])]);
    fixture.setWeights([0.5, 1, 0]);
    const state = fixture.state(0);
    // base * (1 + w * (mul - 1)) + w * add with w(mul) = 0.5, w(add) = 1
    expectTuple(state.diffuse, [0.5 * 0.75 + 0.1, 0.6 * 1.5, 0.7, 1 * 0.75]);
    expectTuple(state.specular, [0.1 * 1.5, 0.2 * 1.5 + 0.2, 0.3 * 1.5]);
    expect(state.specularPower).toBeCloseTo(4 * 0.75 + 8);
    expectTuple(state.ambient, [0.2 * 0.5, 0.2, 0.2 + 0.3]);
    expectTuple(state.edgeColor, [0.4, 0, 0, 0.75]);
    expect(state.edgeSize).toBeCloseTo(1 * 2 + 1);
    expectTuple(state.textureFactor, [0.75, 1, 1, 0.5]);
    expectTuple(state.textureAddFactor ?? [], [0.1, 0.2, 0.3, 0.4]);
    expectTuple(state.sphereTextureFactor, [1, 0.75, 1, 1]);
    expectTuple(state.sphereTextureAddFactor ?? [], [0.5, 0, 0, 0]);
    expectTuple(state.toonTextureFactor, [1, 1, 0.75, 1]);
    expectTuple(state.toonTextureAddFactor ?? [], [0, 0, 0, 0.25]);
    // Two multiply morphs on the same material compound.
    fixture.setWeights([1, 0, 1]);
    expectTuple(fixture.state(0).diffuse, [0.5 * 0.25, 0.6 * 4, 0.7, 0.25]);
    // Material 1 is untouched and gets no state.
    expect(fixture.materials[1].userData.mmdMaterialState).toBeUndefined();
  });

  it("applies materialIndex -1 offsets to every material", () => {
    const fixture = createFixture([createMorph([createOffset(-1, "add", { ambient: [0.5, 0, 0] })])]);
    fixture.setWeights([1]);
    expect(fixture.state(0).ambient[0]).toBeCloseTo(0.7);
    expect(fixture.state(1).ambient[0]).toBeCloseTo(0.7);
  });

  it("pushes the evaluated state into body shader uniforms", () => {
    const fixture = createFixture([
      createMorph([
        createOffset(0, "add", {
          diffuse: [0.5, 0, 0, 0],
          textureFactor: [0.1, 0.2, 0.3, 0.4],
          sphereTextureFactor: [0.5, 0.5, 0.5, 0.5],
          toonTextureFactor: [0, 0, 0, 1]
        })
      ])
    ]);
    const uniforms = fixture.compileBody(0);
    expect(uniforms.mmdTextureAddFactor?.value).toEqual(new THREE.Vector4(0, 0, 0, 0));
    expect(uniforms.mmdSphereAddFactor?.value).toEqual(new THREE.Vector4(0, 0, 0, 0));
    fixture.setWeights([1]);
    expect((uniforms.mmdDiffuseColor?.value as THREE.Color).r).toBeCloseTo(1);
    expect(uniforms.mmdTextureAddFactor?.value).toEqual(new THREE.Vector4(0.1, 0.2, 0.3, 0.4));
    expect(uniforms.mmdSphereAddFactor?.value).toEqual(new THREE.Vector4(0.5, 0.5, 0.5, 0.5));
    expect(uniforms.mmdToonTextureAddFactor?.value).toEqual(new THREE.Vector4(0, 0, 0, 1));
  });

  it("returns every draw to its load state at weight 0", () => {
    const fixture = createFixture([
      createMorph([createOffset(-1, "multiply", { diffuse: [0, 0, 0, 0], edgeColor: [0, 0, 0, 0] })])
    ]);
    const snapshot = () => fixture.draws().map((material) => [
      material.opacity, material.visible, material.transparent, material.colorWrite,
      material.depthWrite, material.alphaTest, (material as THREE.MeshBasicMaterial).color.getHex()
    ]);
    const rest = snapshot();
    fixture.setWeights([0.7]);
    expect(snapshot()).not.toEqual(rest);
    fixture.setWeights([0]);
    expect(snapshot()).toEqual(rest);
  });

  it("follows the load-time transparency rules through alpha 1 -> <1 -> 0", () => {
    const fixture = createFixture([createMorph([createOffset(-1, "multiply", { diffuse: [1, 1, 1, 0] })])]);
    const [plain, caster] = fixture.materials;
    const restVersion = plain.version;
    fixture.setWeights([0.5]);
    expect([plain.transparent, plain.alphaTest, plain.visible]).toEqual([true, MMD_ALPHA_ZERO_DISCARD_THRESHOLD, true]);
    expect(plain.version).toBeGreaterThan(restVersion);
    // Opacity-only changes are uniforms: no program rebuild.
    const blendVersion = plain.version;
    fixture.setWeights([0.6]);
    expect(plain.version).toBe(blendVersion);
    fixture.setWeights([1]);
    expect([plain.visible, plain.opacity]).toEqual([false, 0]);
    // Alpha 0 with shadow flags keeps drawing depth without color (§8).
    expect([caster.visible, caster.colorWrite, caster.depthWrite, caster.alphaTest]).toEqual([true, false, true, 0]);
    fixture.setWeights([0]);
    expect([plain.transparent, plain.alphaTest, plain.visible]).toEqual([false, 0, true]);
    expect([caster.visible, caster.colorWrite]).toEqual([true, true]);
  });

  it("drives shadow-only proxies and outlines from the same state", () => {
    const fixture = createFixture([
      createMorph([
        createOffset(0, "multiply", { diffuse: [1, 1, 1, 0.5], edgeColor: [1, 1, 1, 0.5], edgeSize: 2 }),
        createOffset(0, "add", { edgeColor: [0.25, 0.5, 0, 0] })
      ])
    ]);
    const outline = fixture.outlines[0].material as THREE.MeshBasicMaterial;
    fixture.compileOutline(0);
    const outlineWidth = () => fixture.outlines[0].material.userData.mmdOutlineShader.uniforms.mmdOutlineWidth.value;
    const proxy = fixture.proxies[0].material;
    fixture.setWeights([1]);
    expect(proxy.opacity).toBe(0.5);
    expect([proxy.colorWrite, proxy.depthWrite, proxy.transparent]).toEqual([false, false, true]);
    expect(outline.opacity).toBe(0.5);
    expect(outline.color.toArray()).toEqual([0.25, 0.5, 0]);
    expect(outlineWidth()).toBe(2);
    expect(outline.polygonOffsetFactor).toBe(5);
    // A recompile after the morph keeps the evaluated width.
    expect(fixture.compileOutline(0).mmdOutlineWidth?.value).toBe(2);
    fixture.setWeights([0]);
    expect([outline.opacity, outlineWidth()]).toEqual([1, 1]);
  });

  it("gates the shadow-only proxy reference shadow on the morphed edge alpha", () => {
    const fixture = createFixture([createMorph([createOffset(0, "multiply", { edgeColor: [1, 1, 1, 0] })])], {
      flags: { selfShadowMap: true }
    });
    const proxy = fixture.proxies[0].material;
    expect(proxy.userData.mmdMaterialState).toBe(fixture.state(0));
    const casts: boolean[] = [];
    for (const weight of [0, 1, 0]) {
      fixture.setWeights([weight]);
      casts.push(castsMmdReferenceShadow(proxy));
    }
    expect(casts).toEqual([true, false, true]);
  });

  it("restores the load-time alphaTest on the morph path only", () => {
    const fixture = createFixture([createMorph([createOffset(0, "multiply", { diffuse: [1, 1, 1, 0.5] })])], { alphaTest: 0.3 });
    const body = fixture.materials[0];
    fixture.setWeights([1]);
    fixture.setWeights([0]);
    expect(body.alphaTest).toBe(0.3);
    // The public sync keeps a caller-chosen alphaTest.
    body.alphaTest = 0.42;
    syncMmdMaterialStates(fixture.materials, [fixture.state(0), fixture.state(1)]);
    expect(body.alphaTest).toBe(0.42);
  });

  it("keeps TSL body and outline transparency in step with WebGL through diffuse alpha 1 -> 0.5 -> 0 -> 1", () => {
    const fixture = createFixture([createMorph([createOffset(-1, "multiply", { diffuse: [1, 1, 1, 0] })])]);
    const caster = fixture.materials[1];
    const state = fixture.state(1);
    const tsl = createMmdTslMaterialFromSource(caster);
    const tslOutline = new THREE.MeshBasicMaterial();
    const outline = fixture.outlines[1].material;
    const outlineMetadata = { flags: caster.userData.mmdMaterial.flags, uniforms: {} };
    const pick = (material: THREE.Material) => [material.alphaTest, material.colorWrite, material.depthWrite, material.visible];
    for (const weight of [0, 0.5, 1, 0]) {
      fixture.setWeights([weight]);
      syncMmdTslMorphedMaterialState(tsl, state);
      syncOutlineMaterialState(tslOutline, state, outlineMetadata);
      expect(pick(tsl)).toEqual(pick(caster));
      expect(tslOutline.visible).toBe(outline.visible);
    }
    expect(outline.visible).toBe(true);
    tsl.dispose();
  });

  it("uses the transparency mode cutoff when fading in a material suppressed at load", () => {
    const fixture = createFixture([createMorph([createOffset(0, "add", { diffuse: [0, 0, 0, 0.5] })])], {
      flags: { selfShadowMap: true },
      diffuseAlpha: 0
    });
    const body = fixture.materials[0];
    const tsl = createMmdTslMaterialFromSource(body);
    const thresholds: number[][] = [];
    for (const weight of [0, 1, 0]) {
      fixture.setWeights([weight]);
      syncMmdTslMorphedMaterialState(tsl, fixture.state(0));
      thresholds.push([body.alphaTest, tsl.alphaTest]);
    }
    const cutoff = MMD_ALPHA_ZERO_DISCARD_THRESHOLD;
    expect(thresholds).toEqual([[0, 0], [cutoff, cutoff], [0, 0]]);
    tsl.dispose();
  });

  it("gives a TSL material attached mid-fade the load-time render flags", () => {
    const fixture = createFixture([createMorph([createOffset(0, "multiply", { diffuse: [1, 1, 1, 0] })])]);
    fixture.setWeights([0.5]);
    const tsl = createMmdTslMaterialFromSource(fixture.materials[0]);
    expect(tsl.transparent).toBe(true);
    fixture.setWeights([0]);
    syncMmdTslMorphedMaterialState(tsl, fixture.state(0));
    expect([tsl.transparent, tsl.depthWrite]).toEqual([false, true]);
    tsl.dispose();
  });

  it("copies the morphed alphaTest to the shadow-only proxy", () => {
    const fixture = createFixture([createMorph([createOffset(0, "multiply", { diffuse: [1, 1, 1, 0] })])]);
    const body = fixture.materials[0];
    const proxy = fixture.proxies[0].material;
    for (const weight of [0.5, 0, 0.5, 0]) {
      fixture.setWeights([weight]);
      expect(proxy.alphaTest).toBe(body.alphaTest);
    }
    fixture.setWeights([0.5]);
    expect(proxy.alphaTest).toBe(MMD_ALPHA_ZERO_DISCARD_THRESHOLD);
  });

  it("does no work when material morph weights are unchanged", () => {
    const fixture = createFixture([createMorph([createOffset(0, "multiply", { diffuse: [1, 1, 1, 0.5] })])]);
    fixture.setWeights([1]);
    const body = fixture.materials[0];
    const version = body.version;
    body.opacity = 0.123;
    fixture.setWeights([1]);
    expect(body.opacity).toBe(0.123);
    expect(body.version).toBe(version);
  });

  it("writes into the same state arrays every update (no per-frame allocation)", () => {
    const fixture = createFixture([createMorph([createOffset(0, "add", { diffuse: [0.1, 0, 0, 0] })])]);
    const body = fixture.materials[0];
    const state = body.userData.mmdMaterialState as MaterialRuntimeState;
    const diffuse = state.diffuse;
    const outlineEdgeColor = fixture.outlines[0].material.userData.mmdOutlineMaterial.edgeColor;
    for (const weight of [0.25, 0.5, 1, 0]) {
      fixture.setWeights([weight]);
      expect(body.userData.mmdMaterialState).toBe(state);
      expect(state.diffuse).toBe(diffuse);
      expect(fixture.outlines[0].material.userData.mmdOutlineMaterial.edgeColor).toBe(outlineEdgeColor);
    }
  });
});

function createFixture(
  morphs: MorphData[],
  options: { flags?: Partial<MaterialInfo["flags"]>; alphaTest?: number; diffuseAlpha?: number } = {}
) {
  const infos = [
    createMaterialInfo({
      flags: { ...createFlags(), edge: true, ...options.flags },
      diffuse: [0.5, 0.6, 0.7, options.diffuseAlpha ?? 1]
    }),
    createMaterialInfo({ flags: { ...createFlags(), edge: true, groundShadow: true } })
  ];
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(new Array(18).fill(0), 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(new Array(18).fill(1), 3));
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Array(24).fill(0), 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(new Array(24).fill(0.25), 4));
  geometry.setIndex([0, 1, 2, 3, 4, 5]);
  geometry.addGroup(0, 3, 0);
  geometry.addGroup(3, 3, 1);
  const materials = createThreeMmdMaterials(infos);
  for (const material of materials) {
    material.alphaTest = options.alphaTest ?? material.alphaTest;
    attachMmdMaterialFactors(material);
    attachMmdSphereTexture(material, "multiply", new THREE.Texture());
  }
  const mesh = new THREE.SkinnedMesh(geometry, materials);
  const bone = new THREE.Bone();
  mesh.add(bone);
  mesh.bind(new THREE.Skeleton([bone]));
  mesh.morphTargetInfluences = new Array(morphs.length).fill(0);
  const outlines = createMmdOutlineMeshes({ mesh, materials: infos }) as (THREE.SkinnedMesh & {
    material: THREE.MeshBasicMaterial;
  })[];
  const proxies = createMmdMaterialRenderOrderMeshes({ mesh, materials: infos }, { shadowOnly: true }) as (THREE.SkinnedMesh & {
    material: THREE.Material;
  })[];
  const sync = createMmdMaterialMorphSync(mesh, infos, morphs, proxies, outlines);
  return {
    materials,
    outlines,
    proxies,
    sync,
    draws: (): THREE.Material[] => [...materials, ...proxies.map((proxy) => proxy.material), ...outlines.map((outline) => outline.material)],
    state: (index: number) => materials[index].userData.mmdMaterialState as MaterialRuntimeState,
    setWeights(weights: number[]) {
      weights.forEach((weight, index) => {
        (mesh.morphTargetInfluences as number[])[index] = weight;
      });
      sync?.();
    },
    compileBody(index: number): Uniforms {
      const shader = {
        uniforms: {} as Uniforms,
        vertexShader: "#include <common>\n#include <defaultnormal_vertex>",
        fragmentShader: "#include <map_pars_fragment>\n#include <map_fragment>\n#include <opaque_fragment>"
      };
      materials[index].onBeforeCompile(shader as never, {} as THREE.WebGLRenderer);
      return shader.uniforms;
    },
    compileOutline(index: number): Uniforms {
      const shader = { uniforms: {} as Uniforms, vertexShader: "#include <common>\n#include <project_vertex>", fragmentShader: "" };
      const renderer = {
        getCurrentViewport: (target: THREE.Vector4) => target.set(0, 0, 100, 100),
        getPixelRatio: () => 1
      };
      outlines[index].material.onBeforeCompile(shader as never, renderer as unknown as THREE.WebGLRenderer);
      return shader.uniforms;
    }
  };
}

function createMorph(materialOffsets: MaterialMorphOffset[]): MorphData {
  return {
    name: "m",
    englishName: "m",
    type: "material",
    vertexOffsets: [],
    groupOffsets: [],
    boneOffsets: [],
    uvOffsets: [],
    additionalUvOffsets: [],
    materialOffsets
  } as unknown as MorphData;
}

function createOffset(
  materialIndex: number,
  operation: "multiply" | "add",
  values: Partial<Omit<MaterialMorphOffset, "materialIndex" | "operation">>
): MaterialMorphOffset {
  const identity = operation === "multiply" ? 1 : 0;
  return {
    materialIndex,
    operation,
    diffuse: [identity, identity, identity, identity],
    specular: [identity, identity, identity],
    specularPower: identity,
    ambient: [identity, identity, identity],
    edgeColor: [identity, identity, identity, identity],
    edgeSize: identity,
    textureFactor: [identity, identity, identity, identity],
    sphereTextureFactor: [identity, identity, identity, identity],
    toonTextureFactor: [identity, identity, identity, identity],
    ...values
  };
}

function createFlags(): MaterialInfo["flags"] {
  return {
    doubleSided: false,
    groundShadow: false,
    selfShadowMap: false,
    selfShadow: false,
    edge: false,
    vertexColor: false,
    pointDraw: false,
    lineDraw: false
  };
}

function createMaterialInfo(overrides: Partial<MaterialInfo> = {}): MaterialInfo {
  return {
    name: "mat",
    englishName: "mat",
    texturePath: "",
    sphereTexturePath: "",
    sphereMode: "multiply",
    toonTexturePath: "",
    sharedToonIndex: undefined,
    diffuse: [0.5, 0.6, 0.7, 1],
    specular: [0.1, 0.2, 0.3],
    specularPower: 4,
    ambient: [0.2, 0.2, 0.2],
    edgeColor: [0, 0, 0, 1],
    edgeSize: 1,
    flags: createFlags(),
    faceCount: 1,
    ...overrides
  };
}

function expectTuple(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, index) => expect(actual[index]).toBeCloseTo(value, 6));
}
