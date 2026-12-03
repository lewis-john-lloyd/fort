/**
 * The first 3D view: the reviewed walls extruded, on a floor, to orbit around (decision 18: Three.js with
 * its WebGPU renderer, which falls back to WebGL 2 where WebGPU is missing). Loaded only when opened.
 */
import * as THREE from "three/webgpu";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { isSoftwareAdapter } from "../platform/capabilities.ts";
import type { Piece } from "./pieces.ts";

/** WebGPU on a real GPU; WebGL 2 where WebGPU is missing or emulated in software. */
async function useWebGL(): Promise<boolean> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  return !adapter || isSoftwareAdapter(adapter.info as GPUAdapterInfo & { isFallbackAdapter?: boolean });
}

export interface ModelView {
  /** "WebGPU" or "WebGL 2". */
  backend: string;
  dispose(): void;
}

export interface ModelOptions {
  /** Draw with WebGL 2 even where WebGPU exists. Unset: WebGPU on a real GPU, WebGL 2 otherwise. */
  forceWebGL?: boolean | undefined;
  /** The GPU device was lost (a driver reset, or a software GPU giving up); the view is already disposed. */
  onLost?: () => void;
}

export async function mountModelView(container: HTMLElement, pieces: readonly Piece[], options: ModelOptions = {}): Promise<ModelView> {
  const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: options.forceWebGL ?? (await useWebGL()) });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  await renderer.init();
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? "WebGPU" : "WebGL 2";
  container.replaceChildren(renderer.domElement);
  renderer.domElement.className = "model-canvas";

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe9ecef);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8d8d8d, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-1, 2, -0.6);
  scene.add(sun);

  const wallMaterial = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.9 });
  const glassMaterial = new THREE.MeshStandardMaterial({ color: 0x7fb2e5, roughness: 0.1, transparent: true, opacity: 0.35 });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const bounds = new THREE.Box3();
  for (const p of pieces) {
    const mesh = new THREE.Mesh(box, p.kind === "glass" ? glassMaterial : wallMaterial);
    mesh.scale.set(p.length, p.y1 - p.y0, p.thickness);
    mesh.position.set(p.x, (p.y0 + p.y1) / 2, p.z);
    // the sheet's +z is down the page; a positive angle turns +x toward +z, which is negative about +y
    mesh.rotation.y = -p.angle;
    scene.add(mesh);
    bounds.expandByObject(mesh);
  }

  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(size.x + 120, size.z + 120),
    new THREE.MeshStandardMaterial({ color: 0xc9b99a, roughness: 1 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(center.x, 0, center.z);
  scene.add(floor);

  const camera = new THREE.PerspectiveCamera(45, 1, 6, 50000);
  const reach = Math.max(size.x, size.z, 120);
  camera.position.set(center.x - reach * 0.15, reach * 0.9, center.z + reach * 0.95);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(center.x, 0, center.z);
  controls.maxPolarAngle = Math.PI / 2 - 0.02;
  controls.update();

  const resize = () => {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });

  let disposed = false;
  renderer.onDeviceLost = () => {
    if (disposed) return;
    view.dispose();
    options.onLost?.();
  };

  const view: ModelView = {
    backend,
    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.setAnimationLoop(null);
      observer.disconnect();
      controls.dispose();
      box.dispose();
      wallMaterial.dispose();
      glassMaterial.dispose();
      renderer.dispose();
      container.replaceChildren();
    },
  };
  return view;
}
