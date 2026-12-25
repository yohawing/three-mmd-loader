import { chromium } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { browserLaunchOptions, isPathInside } from "./visual-regression/render-shared.mjs";

const [file, out = "test-results/control-rig"] = process.argv.slice(2);
if (!file) throw new Error("Usage: node scripts/pose-preview.mjs pose.json [output-directory]");
const config = JSON.parse(await readFile(file, "utf8"));
const model = path.resolve(path.dirname(file), config.model);
const motion = config.motion && path.resolve(path.dirname(file), config.motion);
const roots = {
  dist: path.resolve("dist"),
  three: path.resolve("node_modules/three"),
  model: path.dirname(model)
};
const browser = await chromium.launch(browserLaunchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, serviceWorkers: "block" });
  // Serve only local assets to this isolated renderer, without opening a listening port.
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<style>body{margin:0}</style><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/":"/three/","three/webgpu":"/three/build/three.webgpu.js","three/tsl":"/three/build/three.tsl.js"}}</script>'
      });
    if (url.pathname === "/clip.vmd" && motion) return route.fulfill({ path: motion });
    const [, key, ...parts] = decodeURIComponent(url.pathname).split("/");
    if (!Object.hasOwn(roots, key)) return route.abort();
    const local = path.resolve(roots[key], ...parts);
    if (!isPathInside(local, roots[key])) return route.abort();
    try {
      await route.fulfill({ path: local });
    } catch {
      await route.abort();
    }
  });
  await page.goto("http://localhost/");
  const report = await page.evaluate(
    async ({ modelUrl, motion, seconds = 0, rotate = {}, arms = {}, weight = 1, inspect }) => {
      const THREE = await import("/three/build/three.module.js");
      const { ThreeMmdLoader } = await import("/dist/index.js");
      const loader = new ThreeMmdLoader();
      const model = await loader.loadModel(modelUrl);
      if (motion) model.setAnimation(await loader.loadAnimation("/clip.vmd"));
      const rig = model.controlRig;
      const names = inspect ?? ["頭", "首", "左腕", "左ひじ", "左手首", "右腕", "右ひじ", "右手首"];
      const sample = () => {
        model.update(seconds, { physics: false });
        return Object.fromEntries(names.map((name) => [name, rig.getPose(name)]));
      };
      const before = sample();
      // Use the unedited face direction so a neck edit does not move the camera.
      const front = new THREE.Vector3(0, 0, -1).applyQuaternion(
        new THREE.Quaternion(...rig.getPose("頭").rotation)
      );
      const yaw = Math.atan2(-front.x, front.z);
      for (const [name, angles] of Object.entries(rotate)) rig.rotate(name, angles);
      for (const [side, goal] of Object.entries(arms)) rig.setArmIK(side, goal);
      rig.weight = weight;
      const after = sample();
      const scene = new THREE.Scene();
      const light = new THREE.DirectionalLight(0xffffff, 1);
      light.position.set(2, 4, -3);
      scene.add(model.root, light, new THREE.AmbientLight(0xffffff, 0.55));
      const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      renderer.setSize(640, 720);
      renderer.setClearColor(0x252838);
      const center = new THREE.Vector3(...rig.getPose("頭").position);
      center.z *= -1;
      center.y -= 1.65;
      const camera = new THREE.PerspectiveCamera(32, 640 / 720, 0.1, 200);
      for (const angle of [yaw, yaw + (arms.right ? -1 : 1)]) {
        camera.position.set(-18 * Math.sin(angle), 1, -18 * Math.cos(angle)).add(center);
        camera.lookAt(center);
        renderer.render(scene, camera);
        const canvas = globalThis.document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 720;
        canvas.getContext("2d").drawImage(renderer.domElement, 0, 0);
        globalThis.document.body.appendChild(canvas);
      }
      return { seconds, before, after };
    },
    { ...config, modelUrl: "/model/" + encodeURIComponent(path.basename(model)), motion: !!motion }
  );
  await mkdir(out, { recursive: true });
  await page.screenshot({ path: path.join(out, "pose.png") });
  await writeFile(path.join(out, "pose-report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
}
