import { useEffect, useRef } from "react";
import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { acquireWebGL2Context, markWebGL2Unavailable, releaseCanvasMemory } from "@/lib/webgl";

type Size = { desk: number; cord: number };

function assembly({ desk, cord }: Size) {
  const part = new T.Group();
  const gap = desk / 2;
  const r = cord / 2;
  const width = Math.max(34, 4 * r + 16);
  const reach = 20;
  const cyan = new T.MeshStandardMaterial({ color: 0x29cedc, metalness: 0.4, roughness: 0.33 });
  const edge = new T.LineBasicMaterial({ color: 0xafffff, transparent: true, opacity: 0.66 });
  const profile = new T.Shape();
  profile.moveTo(-width / 2, gap);
  profile.lineTo(width / 2, gap);
  profile.lineTo(width / 2, -gap);
  profile.lineTo(-width / 2, -gap);
  profile.lineTo(-width / 2, -gap - 3);
  profile.lineTo(width / 2, -gap - 3);
  profile.quadraticCurveTo(width / 2 + 3, -gap - 3, width / 2 + 3, -gap);
  profile.lineTo(width / 2 + 3, gap);
  profile.quadraticCurveTo(width / 2 + 3, gap + 3, width / 2, gap + 3);
  profile.lineTo(-width / 2, gap + 3);
  profile.closePath();
  const extrude = (shape: T.Shape) => {
    const geometry = new T.ExtrudeGeometry(shape, { depth: reach, bevelSize: 0.32, bevelThickness: 0.36, bevelSegments: 3 });
    geometry.translate(0, 0, -reach / 2);
    part.add(new T.Mesh(geometry, cyan), new T.LineSegments(new T.EdgesGeometry(geometry, 32), edge));
  };
  extrude(profile);

  const deskMesh = new T.Mesh(new T.BoxGeometry(width + 10, desk, reach + 9),
    new T.MeshStandardMaterial({ color: 0x254961, transparent: true, opacity: 0.36 }));
  deskMesh.position.x = -5;
  deskMesh.add(new T.LineSegments(new T.EdgesGeometry(deskMesh.geometry), new T.LineBasicMaterial({ color: 0x43718a })));
  part.add(deskMesh);
  for (const sign of [-1, 1]) {
    const x = sign * (r + 3);
    const y = gap + r + 5;
    const ring = new T.Shape();
    const start = Math.PI * 0.74, end = Math.PI * 2.26;
    ring.absarc(x, y, r + 2.3, start, end, false);
    ring.absarc(x, y, r + 0.55, end, start, true);
    ring.closePath();
    extrude(ring);
    const wire = new T.Mesh(new T.CylinderGeometry(r, r, 53, 48),
      new T.MeshStandardMaterial({ color: sign === 1 ? 0xff67ab : 0xffbd54, roughness: 0.42 }));
    wire.rotation.x = Math.PI / 2;
    wire.position.set(x, y, 0);
    part.add(wire);
  }
  part.position.y = -r - 3;
  return part;
}

function release(group: T.Group) {
  group.traverse((child) => {
    if (child instanceof T.Mesh || child instanceof T.LineSegments) {
      child.geometry.dispose();
      child.material.dispose();
    }
  });
}

export default function ClipModel({ desk, cord, reset, onReady }: Size & { reset: number; onReady: (ready: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<{ update: (size: Size) => void; reset: () => void } | null>(null);

  useEffect(() => {
    const element = canvas.current!;
    const gl = acquireWebGL2Context(element, { alpha: true, antialias: true });
    if (!gl) { onReady(false); return; }
    let renderer: T.WebGLRenderer;
    try { renderer = new T.WebGLRenderer({ canvas: element, context: gl, alpha: true, antialias: true }); }
    catch { markWebGL2Unavailable(); onReady(false); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const camera = new T.OrthographicCamera(-50, 50, 35, -35, 0.1, 500);
    camera.position.set(65, 50, 100);
    const scene = new T.Scene();
    const sun = new T.DirectionalLight(0xfffaff, 3.2);
    sun.position.set(1, 3, 2);
    const rim = new T.DirectionalLight(0x958aff, 5);
    rim.position.set(2, 1, -3);
    scene.add(sun, rim, new T.HemisphereLight(0xd8faff, 0x8c7cfa, 1.65));
    const controls = new OrbitControls(camera, element);
    controls.enablePan = controls.enableZoom = false;
    controls.saveState();
    let part: T.Group | undefined;
    let extent = 40;
    let lastW = 0;
    let lastH = 0;
    let resizeRaf = 0;
    const host = element.parentElement ?? element;
    const draw = () => renderer.render(scene, camera);
    const applyCameraAndSize = (forceProjection = false) => {
      const w = Math.round(host.clientWidth);
      const h = Math.round(host.clientHeight);
      if (!w || !h) return;
      const sizeChanged = w !== lastW || h !== lastH;
      if (sizeChanged) {
        lastW = w;
        lastH = h;
        renderer.setSize(w, h, false);
      }
      if (sizeChanged || forceProjection) {
        camera.top = extent * Math.max(1, h / w);
        camera.right = (camera.top * w) / h;
        camera.left = -camera.right;
        camera.bottom = -camera.top;
        camera.updateProjectionMatrix();
      }
      draw();
    };
    const scheduleResize = () => {
      if (resizeRaf) return;
      resizeRaf = window.requestAnimationFrame(() => {
        resizeRaf = 0;
        applyCameraAndSize(false);
      });
    };
    const observer = new ResizeObserver(scheduleResize);
    observer.observe(host);
    controls.addEventListener("change", draw);
    const lost = () => onReady(false);
    element.addEventListener("webglcontextlost", lost);
    viewer.current = {
      update(size) {
        if (part) { scene.remove(part); release(part); }
        part = assembly(size);
        scene.add(part);
        extent = Math.max(41, (size.desk + size.cord + 14) * 0.8, size.cord * 1.6 + 21);
        applyCameraAndSize(true);
        onReady(!gl.isContextLost());
      },
      reset: () => controls.reset(),
    };
    return () => {
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      observer.disconnect();
      element.removeEventListener("webglcontextlost", lost);
      onReady(false);
      controls.dispose();
      if (part) release(part);
      renderer.dispose();
      releaseCanvasMemory(element);
      viewer.current = null;
    };
  }, [onReady]);
  useEffect(() => viewer.current?.update({ desk, cord }), [desk, cord]);
  useEffect(() => viewer.current?.reset(), [reset]);
  return <canvas aria-hidden="true" ref={canvas} className="absolute inset-0 h-full w-full cursor-grab active:cursor-grabbing" />;
}
