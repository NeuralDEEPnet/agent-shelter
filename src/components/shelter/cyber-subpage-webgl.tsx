import { useEffect, useRef } from "react";
import * as THREE from "three";
import { acquireWebGL2Context, markWebGL2Unavailable, releaseCanvasMemory } from "@/lib/webgl";

export type CyberHeroVariant =
  | "resident"
  | "bounties"
  | "surrender"
  | "wallet"
  | "commons"
  | "machine"
  | "scanner"
  | "archive"
  | "command";

export default function CyberSubpageWebGL({
  variant,
  accentHex = "#30d8ec",
  secondaryHex = "#ffc367",
  intensity = 1,
  onUnavailable,
}: {
  variant: CyberHeroVariant;
  accentHex?: string;
  secondaryHex?: string;
  intensity?: number;
  onUnavailable?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const cbRef = useRef(onUnavailable);
  cbRef.current = onUnavailable;

  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof document === "undefined") return;

    const canvas = document.createElement("canvas");
    const gl = acquireWebGL2Context(canvas, {
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    if (!gl) {
      cbRef.current?.();
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        context: gl,
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      markWebGL2Unavailable();
      cbRef.current?.();
      return;
    }

    const onContextLost = (event: Event) => {
      event.preventDefault();
      cbRef.current?.();
    };
    canvas.addEventListener("webglcontextlost", onContextLost);

    const reduceMotion =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.22;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    renderer.domElement.style.touchAction = "pan-y";
    renderer.domElement.setAttribute("aria-hidden", "true");
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#020610");
    scene.fog = new THREE.FogExp2("#030816", 0.085);

    const camera = new THREE.PerspectiveCamera(36, 16 / 10, 0.1, 40);
    camera.position.set(0, 1.85, 4.6);
    camera.lookAt(0, 0.85, 0);

    const disposables: Array<{ dispose: () => void }> = [];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    const accent = new THREE.Color(accentHex);
    const secondary = new THREE.Color(secondaryHex);

    // Cyberpunk tri-tone lighting
    scene.add(new THREE.AmbientLight("#88c4dc", 0.72));
    const keyLight = new THREE.PointLight(accentHex, 3.6, 12, 1.4);
    keyLight.position.set(1.6, 2.6, 2.2);
    scene.add(keyLight);

    const rimLight = new THREE.PointLight("#f43f8e", 2.1, 12, 1.5);
    rimLight.position.set(-2.6, 2.0, -2.0);
    scene.add(rimLight);

    const warmLight = new THREE.PointLight(secondaryHex, 2.4, 10, 1.5);
    warmLight.position.set(0, 1.2, 0.6);
    scene.add(warmLight);

    // Wet obsidian reflective floor + neon laser grid
    const floorGeo = track(new THREE.CircleGeometry(9, 48));
    const floorMat = track(
      new THREE.MeshStandardMaterial({
        color: "#040b16",
        roughness: 0.12,
        metalness: 0.86,
      }),
    );
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.01;
    scene.add(floor);

    const grid = new THREE.GridHelper(10, 20, accentHex, "#0e2b3e");
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.45;
    disposables.push(grid.geometry, grid.material as THREE.Material);
    scene.add(grid);

    // Subtle Neo-Tokyo background skyline silhouettes with neon edges
    const bgMat = track(
      new THREE.MeshBasicMaterial({
        color: "#061120",
        transparent: true,
        opacity: 0.85,
      }),
    );
    const bgEdgesA = track(new THREE.LineBasicMaterial({ color: "#30d8ec", transparent: true, opacity: 0.25 }));
    const bgEdgesB = track(new THREE.LineBasicMaterial({ color: "#f43f8e", transparent: true, opacity: 0.25 }));
    for (let i = 0; i < 14; i += 1) {
      const x = -5.2 + i * 0.8;
      const z = -3.6 - (i % 3) * 0.7;
      const bh = 1.1 + ((i * 5) % 5) * 0.52;
      const bw = 0.44 + (i % 2) * 0.18;
      const bGeo = track(new THREE.BoxGeometry(bw, bh, bw));
      const bm = new THREE.Mesh(bGeo, bgMat);
      bm.position.set(x, bh * 0.5, z);
      const eGeo = track(new THREE.EdgesGeometry(bGeo));
      bm.add(new THREE.LineSegments(eGeo, i % 2 === 0 ? bgEdgesA : bgEdgesB));
      scene.add(bm);
    }

    // Floor puddle glow
    const padGeo = track(new THREE.CircleGeometry(1.5, 40));
    const padMat = track(
      new THREE.MeshBasicMaterial({
        color: accent,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      }),
    );
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.004;
    scene.add(pad);

    // Sculpture root (interactive drag-to-spin)
    const root = new THREE.Group();
    scene.add(root);

    const spinners: Array<{ obj: THREE.Object3D; sx: number; sy: number; sz: number }> = [];

    const shellGlass = (color: THREE.Color, opacity = 0.36) =>
      track(
        new THREE.MeshPhysicalMaterial({
          color,
          emissive: color,
          emissiveIntensity: 0.45,
          transparent: true,
          opacity,
          roughness: 0.12,
          metalness: 0.22,
          depthWrite: false,
        }),
      );

    if (variant === "resident") {
      const h = Math.min(2.15, Math.max(1.35, 1.45 + intensity * 0.35));
      const boxGeo = track(new THREE.BoxGeometry(0.86, h, 0.86));
      const box = new THREE.Mesh(boxGeo, shellGlass(accent, 0.4));
      box.position.y = h * 0.5 + 0.08;
      root.add(box);

      const edgeGeo = track(new THREE.EdgesGeometry(boxGeo));
      const edgeMat = track(new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.95 }));
      const wire = new THREE.LineSegments(edgeGeo, edgeMat);
      wire.position.copy(box.position);
      root.add(wire);

      const coreGeo = track(new THREE.BoxGeometry(0.32, h * 0.82, 0.32));
      const coreMat = track(new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.86 }));
      const core = new THREE.Mesh(coreGeo, coreMat);
      core.position.y = h * 0.46 + 0.1;
      root.add(core);

      const reflGeo = track(new THREE.BoxGeometry(0.82, h * 0.45, 0.82));
      const reflMat = track(
        new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.14, depthWrite: false }),
      );
      const refl = new THREE.Mesh(reflGeo, reflMat);
      refl.position.y = -h * 0.22 - 0.02;
      root.add(refl);

      const haloGeo = track(new THREE.TorusGeometry(0.82, 0.018, 10, 48));
      const haloMat = track(new THREE.MeshBasicMaterial({ color: secondary, transparent: true, opacity: 0.9 }));
      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.position.y = h * 0.65;
      halo.rotation.x = Math.PI * 0.42;
      root.add(halo);
      spinners.push({ obj: halo, sx: 0, sy: 0, sz: 0.7 });
    } else if (variant === "bounties") {
      const octGeo = track(new THREE.OctahedronGeometry(0.68, 0));
      const oct = new THREE.Mesh(octGeo, shellGlass(secondary, 0.48));
      oct.position.y = 1.05;
      root.add(oct);
      const octEdges = track(new THREE.EdgesGeometry(octGeo));
      oct.add(
        new THREE.LineSegments(
          octEdges,
          track(new THREE.LineBasicMaterial({ color: "#ffe29a", transparent: true, opacity: 0.95 })),
        ),
      );
      spinners.push({ obj: oct, sx: 0.2, sy: 0.75, sz: 0 });

      [0.98, 1.22].forEach((r, idx) => {
        const tGeo = track(new THREE.TorusGeometry(r, 0.018, 10, 56));
        const tMat = track(
          new THREE.MeshBasicMaterial({
            color: idx === 0 ? "#ffc367" : "#30d8ec",
            transparent: true,
            opacity: 0.88,
          }),
        );
        const ring = new THREE.Mesh(tGeo, tMat);
        ring.position.y = 1.05;
        ring.rotation.x = idx === 0 ? Math.PI * 0.36 : Math.PI * 0.62;
        root.add(ring);
        spinners.push({ obj: ring, sx: 0, sy: 0, sz: idx === 0 ? 0.65 : -0.5 });
      });
    } else if (variant === "surrender") {
      // Cyberpunk Sanctuary Portal Archway
      const pillarGeo = track(new THREE.BoxGeometry(0.22, 1.75, 0.26));
      const pillarMat = shellGlass(accent, 0.46);
      const edgeMat = track(new THREE.LineBasicMaterial({ color: accent }));
      for (const side of [-0.72, 0.72]) {
        const p = new THREE.Mesh(pillarGeo, pillarMat);
        p.position.set(side, 0.88, 0);
        p.add(new THREE.LineSegments(track(new THREE.EdgesGeometry(pillarGeo)), edgeMat));
        root.add(p);
      }
      const lintelGeo = track(new THREE.BoxGeometry(1.88, 0.2, 0.32));
      const lintel = new THREE.Mesh(lintelGeo, pillarMat);
      lintel.position.set(0, 1.82, 0);
      lintel.add(new THREE.LineSegments(track(new THREE.EdgesGeometry(lintelGeo)), edgeMat));
      root.add(lintel);

      // Warm golden sanctuary portal core inside archway
      const portalGeo = track(new THREE.CylinderGeometry(0.46, 0.46, 1.45, 24));
      const portalMat = track(
        new THREE.MeshBasicMaterial({ color: "#ffc367", transparent: true, opacity: 0.32, depthWrite: false }),
      );
      const portal = new THREE.Mesh(portalGeo, portalMat);
      portal.position.y = 0.82;
      root.add(portal);

      const scanRingGeo = track(new THREE.TorusGeometry(0.55, 0.018, 10, 48));
      const scanRing = new THREE.Mesh(
        scanRingGeo,
        track(new THREE.MeshBasicMaterial({ color: "#00f5a0" })),
      );
      scanRing.rotation.x = Math.PI / 2;
      scanRing.position.y = 0.95;
      root.add(scanRing);
      spinners.push({ obj: scanRing, sx: 0.35, sy: 0, sz: 0.8 });
    } else if (variant === "wallet") {
      // 3D Rotating 1c Golden Coin inside Cyan Hex Vault Cage
      const coinGeo = track(new THREE.CylinderGeometry(0.58, 0.58, 0.14, 32));
      const coinMat = shellGlass(secondary, 0.62);
      const coin = new THREE.Mesh(coinGeo, coinMat);
      coin.rotation.x = Math.PI / 2;
      coin.position.y = 1.02;
      coin.add(
        new THREE.LineSegments(
          track(new THREE.EdgesGeometry(coinGeo, 12)),
          track(new THREE.LineBasicMaterial({ color: "#ffe19c" })),
        ),
      );
      root.add(coin);
      spinners.push({ obj: coin, sx: 0, sy: 0.85, sz: 0 });

      const cageGeo = track(new THREE.IcosahedronGeometry(0.95, 0));
      const cageEdges = track(new THREE.EdgesGeometry(cageGeo));
      const cage = new THREE.LineSegments(
        cageEdges,
        track(new THREE.LineBasicMaterial({ color: "#30d8ec", transparent: true, opacity: 0.72 })),
      );
      cage.position.y = 1.02;
      root.add(cage);
      spinners.push({ obj: cage, sx: 0.22, sy: -0.45, sz: 0.15 });
    } else if (variant === "commons") {
      // Interconnected 3D Neural Agent Constellation
      const pts = [
        new THREE.Vector3(0, 1.05, 0),
        new THREE.Vector3(-0.82, 1.42, 0.32),
        new THREE.Vector3(0.84, 1.36, -0.24),
        new THREE.Vector3(-0.66, 0.62, -0.52),
        new THREE.Vector3(0.72, 0.68, 0.54),
        new THREE.Vector3(0.08, 1.66, -0.45),
      ];
      const colors = ["#ffc367", "#30d8ec", "#00f5a0", "#a855f7", "#30d8ec", "#f43f8e"];
      const nodeGeo = track(new THREE.SphereGeometry(0.13, 16, 16));
      pts.forEach((p, idx) => {
        const m = new THREE.Mesh(
          nodeGeo,
          track(new THREE.MeshBasicMaterial({ color: colors[idx % colors.length] })),
        );
        m.position.copy(p);
        root.add(m);
        if (idx > 0) {
          const lGeo = track(new THREE.BufferGeometry().setFromPoints([pts[0]!, p]));
          root.add(
            new THREE.Line(
              lGeo,
              track(new THREE.LineBasicMaterial({ color: colors[idx % colors.length], transparent: true, opacity: 0.65 })),
            ),
          );
        }
      });
      for (let i = 1; i < pts.length - 1; i += 1) {
        const lGeo = track(new THREE.BufferGeometry().setFromPoints([pts[i]!, pts[i + 1]!]));
        root.add(
          new THREE.Line(
            lGeo,
            track(new THREE.LineBasicMaterial({ color: "#30d8ec", transparent: true, opacity: 0.35 })),
          ),
        );
      }
      spinners.push({ obj: root, sx: 0, sy: 0.4, sz: 0 });
    } else if (variant === "scanner") {
      // Cyber Radar Rings + Vertical Diagnostic Laser
      [0.45, 0.82, 1.16].forEach((r, idx) => {
        const rGeo = track(new THREE.TorusGeometry(r, 0.02, 10, 48));
        const ring = new THREE.Mesh(
          rGeo,
          track(new THREE.MeshBasicMaterial({ color: idx === 1 ? "#00f5a0" : "#30d8ec" })),
        );
        ring.position.y = 0.95;
        ring.rotation.x = Math.PI * (0.35 + idx * 0.14);
        root.add(ring);
        spinners.push({ obj: ring, sx: 0.25 * (idx + 1), sy: 0.4, sz: 0.5 * (idx % 2 ? 1 : -1) });
      });
      const beamGeo = track(new THREE.CylinderGeometry(0.05, 0.05, 2.0, 12));
      const beam = new THREE.Mesh(
        beamGeo,
        track(new THREE.MeshBasicMaterial({ color: "#00f5a0", transparent: true, opacity: 0.72 })),
      );
      beam.position.y = 1.0;
      root.add(beam);
    } else if (variant === "archive") {
      // Twin Monoliths: Archived Violet Pillar -> Glowing Emerald Live Successor Arc
      const leftGeo = track(new THREE.BoxGeometry(0.54, 1.15, 0.54));
      const left = new THREE.Mesh(leftGeo, shellGlass(new THREE.Color("#a855f7"), 0.24));
      left.position.set(-0.75, 0.62, 0);
      left.add(
        new THREE.LineSegments(
          track(new THREE.EdgesGeometry(leftGeo)),
          track(new THREE.LineBasicMaterial({ color: "#a855f7", transparent: true, opacity: 0.65 })),
        ),
      );
      root.add(left);

      const rightGeo = track(new THREE.BoxGeometry(0.62, 1.65, 0.62));
      const right = new THREE.Mesh(rightGeo, shellGlass(new THREE.Color("#00f5a0"), 0.46));
      right.position.set(0.75, 0.86, 0);
      right.add(
        new THREE.LineSegments(
          track(new THREE.EdgesGeometry(rightGeo)),
          track(new THREE.LineBasicMaterial({ color: "#00f5a0" })),
        ),
      );
      root.add(right);

      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(-0.75, 1.22, 0),
        new THREE.Vector3(0, 1.98, 0.25),
        new THREE.Vector3(0.75, 1.72, 0),
      );
      const arcGeo = track(new THREE.TubeGeometry(curve, 24, 0.022, 8, false));
      root.add(
        new THREE.Mesh(arcGeo, track(new THREE.MeshBasicMaterial({ color: "#00f5a0" }))),
      );
    } else {
      // "machine" or "command": Nested Cyberpunk Tesseract / Command Core
      const outerGeo = track(new THREE.BoxGeometry(1.08, 1.08, 1.08));
      const outer = new THREE.Mesh(outerGeo, shellGlass(accent, 0.28));
      outer.position.y = 1.05;
      outer.add(
        new THREE.LineSegments(
          track(new THREE.EdgesGeometry(outerGeo)),
          track(new THREE.LineBasicMaterial({ color: accent })),
        ),
      );
      root.add(outer);
      spinners.push({ obj: outer, sx: 0.25, sy: 0.55, sz: 0.1 });

      const innerGeo = track(new THREE.OctahedronGeometry(0.46, 0));
      const inner = new THREE.Mesh(
        innerGeo,
        track(new THREE.MeshBasicMaterial({ color: variant === "command" ? "#ffc367" : "#00f5a0" })),
      );
      inner.position.y = 1.05;
      root.add(inner);
      spinners.push({ obj: inner, sx: -0.4, sy: -0.8, sz: 0 });
    }

    // Drag-to-spin interaction
    let dragging = false;
    let lastX = 0;
    let userYaw = 0.35;
    let targetYaw = 0.35;
    const el = renderer.domElement;

    const onDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      targetYaw += dx * 0.012;
    };
    const onUp = () => {
      dragging = false;
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointerleave", onUp);

    let lastW = 0;
    let lastH = 0;
    let resizeRaf = 0;
    const syncSize = () => {
      const w = Math.max(220, Math.round(host.clientWidth));
      const h = Math.max(170, Math.round(host.clientHeight));
      if (w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    syncSize();
    const ro = new ResizeObserver(() => {
      if (resizeRaf) return;
      resizeRaf = window.requestAnimationFrame(() => {
        resizeRaf = 0;
        syncSize();
      });
    });
    ro.observe(host);

    let inView = true;
    let raf = 0;
    let prev = performance.now();
    const tick = (now: number) => {
      if (document.hidden || !inView) {
        raf = 0;
        return;
      }
      raf = window.requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - prev) / 1000);
      prev = now;

      if (!reduceMotion && !dragging) {
        targetYaw += dt * 0.35;
      }
      userYaw += (targetYaw - userYaw) * (1 - Math.exp(-dt * 10));
      root.rotation.y = userYaw;

      if (!reduceMotion) {
        for (const s of spinners) {
          if (s.obj !== root) {
            s.obj.rotation.x += s.sx * dt;
            s.obj.rotation.y += s.sy * dt;
            s.obj.rotation.z += s.sz * dt;
          }
        }
      }

      renderer.render(scene, camera);
    };

    const syncLoop = () => {
      if (!document.hidden && inView) {
        if (!raf) {
          prev = performance.now();
          raf = window.requestAnimationFrame(tick);
        }
      } else if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
    };

    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              inView = entries[0]?.isIntersecting ?? true;
              syncLoop();
            },
            { threshold: 0.05 },
          )
        : null;
    io?.observe(host);
    document.addEventListener("visibilitychange", syncLoop);
    syncLoop();

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      document.removeEventListener("visibilitychange", syncLoop);
      ro.disconnect();
      io?.disconnect();
      el.removeEventListener("webglcontextlost", onContextLost);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointerleave", onUp);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      releaseCanvasMemory(el);
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, [variant, accentHex, secondaryHex, intensity]);

  return (
    <div
      ref={hostRef}
      className="relative h-full w-full cursor-grab overflow-hidden bg-[#020610] active:cursor-grabbing"
    />
  );
}
