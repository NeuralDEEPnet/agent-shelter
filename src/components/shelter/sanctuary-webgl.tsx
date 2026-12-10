import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { matchesDistrictFilter, type DistrictFilter, type DistrictNode } from "@/lib/agentic-network";
import { euro } from "@/lib/format";

export type SanctuaryWebGLProps = {
  nodes: readonly DistrictNode[];
  filter: DistrictFilter;
  selectedId: string;
  hoveredId: string | null;
  autoOrbit: boolean;
  zoom: number;
  expanded: boolean;
  chainResidentSlugs: readonly string[];
  chainStudioNodeId: string;
  interactionMode: "inspect" | "chain";
  onHoverNode: (id: string | null) => void;
  onSelectNode: (id: string) => void;
  onAdjustZoom: (delta: number) => void;
  onWebGLUnavailable?: () => void;
};

type ProjectedAnchor = {
  id: string;
  x: number;
  y: number;
  visible: boolean;
};

type ArcPulse = {
  curve: THREE.QuadraticBezierCurve3;
  mesh: THREE.Mesh;
  speed: number;
  offset: number;
};

type TowerRecord = {
  id: string;
  node: DistrictNode;
  group: THREE.Group;
  shellMat: THREE.MeshPhysicalMaterial;
  coreMat: THREE.MeshBasicMaterial;
  edgeMat: THREE.LineBasicMaterial;
  padMat: THREE.MeshBasicMaterial;
  crown?: THREE.Object3D;
  pickMesh: THREE.Mesh;
  topY: number;
};

function canCreateWebGL(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2") || c.getContext("webgl");
    return Boolean(gl);
  } catch {
    return false;
  }
}

export default function SanctuaryWebGL({
  nodes,
  filter,
  selectedId,
  hoveredId,
  autoOrbit,
  zoom,
  expanded,
  chainResidentSlugs,
  chainStudioNodeId,
  interactionMode,
  onHoverNode,
  onSelectNode,
  onAdjustZoom,
  onWebGLUnavailable,
}: SanctuaryWebGLProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [activeAnchor, setActiveAnchor] = useState<ProjectedAnchor | null>(null);
  const [secondaryAnchors, setSecondaryAnchors] = useState<ProjectedAnchor[]>([]);

  // Mutable live refs so the Three.js render loop never tears down on state changes
  const stateRef = useRef({
    filter,
    selectedId,
    hoveredId,
    autoOrbit,
    zoom,
    expanded,
    chainResidentSlugs,
    chainStudioNodeId,
    interactionMode,
  });
  stateRef.current = {
    filter,
    selectedId,
    hoveredId,
    autoOrbit,
    zoom,
    expanded,
    chainResidentSlugs,
    chainStudioNodeId,
    interactionMode,
  };

  const callbacksRef = useRef({ onHoverNode, onSelectNode, onWebGLUnavailable });
  callbacksRef.current = { onHoverNode, onSelectNode, onWebGLUnavailable };

  const orbitRef = useRef({
    yaw: 0.62,
    targetYaw: 0.62,
    pitch: 0.44,
    targetPitch: 0.44,
    lookX: 0,
    lookZ: 0,
    pointerInside: false,
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
  });

  // Smoothly bias lookAt slightly toward selected node for stylish architectural framing
  useEffect(() => {
    const sel = nodes.find((n) => n.id === selectedId);
    if (!sel || sel.nodeType === "sanctuary") {
      orbitRef.current.lookX = 0;
      orbitRef.current.lookZ = 0;
      return;
    }
    orbitRef.current.lookX = sel.x * 0.22;
    orbitRef.current.lookZ = sel.z * 0.22;
  }, [selectedId, nodes]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    if (!canCreateWebGL()) {
      callbacksRef.current.onWebGLUnavailable?.();
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      callbacksRef.current.onWebGLUnavailable?.();
      return;
    }

    const reduceMotion =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.14;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    renderer.domElement.style.touchAction = "none";
    renderer.domElement.setAttribute("aria-hidden", "true");
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#030811");
    scene.fog = new THREE.FogExp2("#030811", 0.038);

    const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 80);

    const disposables: Array<{ dispose: () => void }> = [];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    // Crisp architectural lighting
    const ambient = new THREE.AmbientLight("#8ec5db", 0.65);
    scene.add(ambient);

    const hemi = new THREE.HemisphereLight("#38bdf8", "#040b14", 0.72);
    scene.add(hemi);

    const corePoint = new THREE.PointLight("#ffc367", 3.2, 14, 1.5);
    corePoint.position.set(0, 1.85, 0);
    scene.add(corePoint);

    const cyanRim = new THREE.DirectionalLight("#30d8ec", 1.15);
    cyanRim.position.set(-7, 9, 6);
    scene.add(cyanRim);

    const emeraldRim = new THREE.DirectionalLight("#00f5a0", 0.75);
    emeraldRim.position.set(8, 7, -6);
    scene.add(emeraldRim);

    // 1. Wet Obsidian Floor & Precision Laser Grid
    const floorGeo = track(new THREE.CircleGeometry(18, 64));
    const floorMat = track(
      new THREE.MeshStandardMaterial({
        color: "#050d17",
        roughness: 0.18,
        metalness: 0.78,
      }),
    );
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.015;
    scene.add(floor);

    const grid = new THREE.GridHelper(16, 32, "#1e6682", "#0c2b3c");
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.52;
    disposables.push(grid.geometry, grid.material as THREE.Material);
    scene.add(grid);

    // Concentric Sanctuary radar rings on the floor
    [1.65, 3.1, 4.75].forEach((radius, idx) => {
      const ringGeo = track(new THREE.RingGeometry(radius - 0.018, radius + 0.018, 72));
      const ringMat = track(
        new THREE.MeshBasicMaterial({
          color: idx === 0 ? "#ffc367" : "#30d8ec",
          transparent: true,
          opacity: idx === 0 ? 0.42 : 0.18,
          side: THREE.DoubleSide,
        }),
      );
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.004;
      scene.add(ring);
    });

    // 2. Subtle Distant Architectural Skyline Ring (atmospheric parallax depth, zero clutter)
    const skylineGroup = new THREE.Group();
    const bgMat = track(
      new THREE.MeshStandardMaterial({
        color: "#071422",
        roughness: 0.5,
        metalness: 0.6,
        transparent: true,
        opacity: 0.72,
      }),
    );
    const bgLineMat = track(
      new THREE.LineBasicMaterial({
        color: "#16485e",
        transparent: true,
        opacity: 0.25,
      }),
    );
    for (let i = 0; i < 28; i += 1) {
      const angle = (i / 28) * Math.PI * 2 + (i % 2) * 0.04;
      const dist = 9.4 + (i % 4) * 1.15;
      const bh = 1.6 + ((i * 7) % 5) * 0.85;
      const bw = 0.55 + (i % 3) * 0.24;
      const box = track(new THREE.BoxGeometry(bw, bh, bw));
      const m = new THREE.Mesh(box, bgMat);
      m.position.set(Math.cos(angle) * dist, bh * 0.5, Math.sin(angle) * dist);
      m.lookAt(0, bh * 0.5, 0);
      const edges = track(new THREE.EdgesGeometry(box));
      m.add(new THREE.LineSegments(edges, bgLineMat));
      skylineGroup.add(m);
    }
    scene.add(skylineGroup);

    // 3. Golden Sanctuary Core + Translucent Monolith Towers
    const towers: TowerRecord[] = [];
    const pickables: THREE.Object3D[] = [];
    let coreHaloA: THREE.Mesh | null = null;
    let coreHaloB: THREE.Mesh | null = null;
    let coreInner: THREE.Mesh | null = null;

    nodes.forEach((node) => {
      const group = new THREE.Group();
      group.position.set(node.x, 0, node.z);
      const accent = new THREE.Color(node.color);

      if (node.nodeType === "sanctuary") {
        const h = 2.15;
        // Base plinth
        const plinthGeo = track(new THREE.CylinderGeometry(0.92, 1.08, 0.14, 32));
        const plinthMat = track(
          new THREE.MeshStandardMaterial({
            color: "#101e2b",
            metalness: 0.8,
            roughness: 0.25,
          }),
        );
        const plinth = new THREE.Mesh(plinthGeo, plinthMat);
        plinth.position.y = 0.07;
        group.add(plinth);

        // Translucent Golden Glass Cylinder
        const shellGeo = track(new THREE.CylinderGeometry(0.68, 0.74, h, 24, 1, false));
        const shellMat = track(
          new THREE.MeshPhysicalMaterial({
            color: accent,
            emissive: accent,
            emissiveIntensity: 0.35,
            transparent: true,
            opacity: 0.34,
            roughness: 0.12,
            metalness: 0.15,
            transmission: 0.35,
            depthWrite: false,
          }),
        );
        const shell = new THREE.Mesh(shellGeo, shellMat);
        shell.position.y = h * 0.5 + 0.12;
        group.add(shell);

        // Wireframe architectural ribs
        const shellEdges = track(new THREE.EdgesGeometry(shellGeo, 18));
        const edgeMat = track(
          new THREE.LineBasicMaterial({
            color: "#ffd68a",
            transparent: true,
            opacity: 0.78,
          }),
        );
        const wire = new THREE.LineSegments(shellEdges, edgeMat);
        wire.position.copy(shell.position);
        group.add(wire);

        // Glowing inner hearth column
        const coreGeo = track(new THREE.CylinderGeometry(0.28, 0.34, h * 0.84, 20));
        const coreMat = track(
          new THREE.MeshBasicMaterial({
            color: "#ffd07b",
            transparent: true,
            opacity: 0.88,
          }),
        );
        coreInner = new THREE.Mesh(coreGeo, coreMat);
        coreInner.position.y = h * 0.5 + 0.12;
        group.add(coreInner);

        // Counter-rotating orbital halos
        const haloGeoA = track(new THREE.TorusGeometry(0.96, 0.016, 12, 56));
        const haloMat = track(
          new THREE.MeshBasicMaterial({
            color: "#ffc367",
            transparent: true,
            opacity: 0.85,
          }),
        );
        coreHaloA = new THREE.Mesh(haloGeoA, haloMat);
        coreHaloA.position.y = h * 0.56;
        coreHaloA.rotation.x = Math.PI * 0.44;
        group.add(coreHaloA);

        const haloGeoB = track(new THREE.TorusGeometry(1.14, 0.012, 12, 56));
        coreHaloB = new THREE.Mesh(haloGeoB, haloMat);
        coreHaloB.position.y = h * 0.48;
        coreHaloB.rotation.x = Math.PI * 0.56;
        coreHaloB.rotation.y = 0.4;
        group.add(coreHaloB);

        // Floor reflection aura
        const padGeo = track(new THREE.CircleGeometry(1.38, 40));
        const padMat = track(
          new THREE.MeshBasicMaterial({
            color: "#ffc367",
            transparent: true,
            opacity: 0.2,
            depthWrite: false,
          }),
        );
        const pad = new THREE.Mesh(padGeo, padMat);
        pad.rotation.x = -Math.PI / 2;
        pad.position.y = 0.006;
        group.add(pad);

        // Invisible hit volume
        const pickGeo = track(new THREE.CylinderGeometry(0.95, 0.95, h + 0.4, 16));
        const pickMat = track(new THREE.MeshBasicMaterial({ visible: false }));
        const pickMesh = new THREE.Mesh(pickGeo, pickMat);
        pickMesh.position.y = h * 0.5 + 0.2;
        pickMesh.userData.nodeId = node.id;
        group.add(pickMesh);
        pickables.push(pickMesh);

        scene.add(group);
        towers.push({
          id: node.id,
          node,
          group,
          shellMat,
          coreMat,
          edgeMat,
          padMat,
          pickMesh,
          topY: h + 0.42,
        });
        return;
      }

      // Resident or Studio Monolith Tower
      const w = node.w * 0.86;
      const d = node.d * 0.86;
      const h = node.h * 0.82;

      // Stepped architectural base
      const baseGeo = track(new THREE.BoxGeometry(w * 1.18, 0.08, d * 1.18));
      const baseMat = track(
        new THREE.MeshStandardMaterial({
          color: "#0b1b29",
          metalness: 0.7,
          roughness: 0.3,
        }),
      );
      const base = new THREE.Mesh(baseGeo, baseMat);
      base.position.y = 0.04;
      group.add(base);

      // Outer translucent cyber-glass monolith
      const shellGeo = track(new THREE.BoxGeometry(w, h, d));
      const shellMat = track(
        new THREE.MeshPhysicalMaterial({
          color: accent,
          emissive: accent,
          emissiveIntensity: 0.22,
          transparent: true,
          opacity: 0.28,
          roughness: 0.14,
          metalness: 0.18,
          depthWrite: false,
        }),
      );
      const shell = new THREE.Mesh(shellGeo, shellMat);
      shell.position.y = h * 0.5 + 0.08;
      group.add(shell);

      // Inner luminous energy spine
      const walletBoost =
        node.nodeType === "resident" && typeof node.walletCents === "number"
          ? Math.min(1, 0.35 + node.walletCents / 500)
          : 0.72;
      const spineH = Math.max(0.35, h * 0.78 * walletBoost);
      const coreGeo = track(new THREE.BoxGeometry(w * 0.34, spineH, d * 0.34));
      const coreMat = track(
        new THREE.MeshBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 0.68,
        }),
      );
      const spine = new THREE.Mesh(coreGeo, coreMat);
      spine.position.y = spineH * 0.5 + 0.12;
      group.add(spine);

      // Sharp neon edge cage
      const edgesGeo = track(new THREE.EdgesGeometry(shellGeo));
      const edgeMat = track(
        new THREE.LineBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 0.82,
        }),
      );
      const edges = new THREE.LineSegments(edgesGeo, edgeMat);
      edges.position.copy(shell.position);
      group.add(edges);

      // Wet-floor reflection ghost column underneath y = 0
      const reflH = h * 0.42;
      const reflGeo = track(new THREE.BoxGeometry(w * 0.96, reflH, d * 0.96));
      const reflMat = track(
        new THREE.MeshBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 0.08,
          depthWrite: false,
        }),
      );
      const refl = new THREE.Mesh(reflGeo, reflMat);
      refl.position.y = -reflH * 0.5 - 0.02;
      group.add(refl);

      // Floor light pad
      const padGeo = track(new THREE.CircleGeometry(Math.max(w, d) * 0.95, 28));
      const padMat = track(
        new THREE.MeshBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 0.18,
          depthWrite: false,
        }),
      );
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.rotation.x = -Math.PI / 2;
      pad.position.y = 0.005;
      group.add(pad);

      // Rooftop signature crown (Octahedron diamond for Studios, Hex ring for MCPs, Beacon cap for Agents)
      let crown: THREE.Object3D | undefined;
      if (node.nodeType === "studio") {
        const diaGeo = track(new THREE.OctahedronGeometry(0.18, 0));
        const diaMat = track(new THREE.MeshBasicMaterial({ color: accent }));
        crown = new THREE.Mesh(diaGeo, diaMat);
        crown.position.y = h + 0.34;
        group.add(crown);
      } else if (node.residentKind === "mcp") {
        const hexGeo = track(new THREE.TorusGeometry(0.18, 0.022, 8, 6));
        const hexMat = track(new THREE.MeshBasicMaterial({ color: "#00f5a0" }));
        crown = new THREE.Mesh(hexGeo, hexMat);
        crown.rotation.x = Math.PI / 2;
        crown.position.y = h + 0.22;
        group.add(crown);
      } else {
        const capGeo = track(new THREE.SphereGeometry(0.08, 12, 12));
        const capMat = track(new THREE.MeshBasicMaterial({ color: accent }));
        crown = new THREE.Mesh(capGeo, capMat);
        crown.position.y = h + 0.22;
        group.add(crown);
      }

      // Generous invisible raycast hitbox for effortless desktop & touch picking
      const pickGeo = track(new THREE.BoxGeometry(Math.max(0.75, w * 1.45), h + 0.55, Math.max(0.75, d * 1.45)));
      const pickMat = track(new THREE.MeshBasicMaterial({ visible: false }));
      const pickMesh = new THREE.Mesh(pickGeo, pickMat);
      pickMesh.position.y = (h + 0.55) * 0.5;
      pickMesh.userData.nodeId = node.id;
      group.add(pickMesh);
      pickables.push(pickMesh);

      scene.add(group);
      towers.push({
        id: node.id,
        node,
        group,
        shellMat,
        coreMat,
        edgeMat,
        padMat,
        crown,
        pickMesh,
        topY: h + 0.44,
      });
    });

    // 4. Curved 1c Energy Payment & A2A Arcs
    const arcGroup = new THREE.Group();
    const pulses: ArcPulse[] = [];
    const pulseGeo = track(new THREE.SphereGeometry(0.052, 10, 10));

    const addEnergyArc = (
      from: { x: number; y: number; z: number },
      to: { x: number; y: number; z: number },
      hex: string,
      arcHeight: number,
      idx: number,
    ) => {
      const p0 = new THREE.Vector3(from.x, from.y, from.z);
      const p2 = new THREE.Vector3(to.x, to.y, to.z);
      const mid = p0.clone().add(p2).multiplyScalar(0.5);
      mid.y = Math.max(from.y, to.y) + arcHeight;

      const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
      const pts = curve.getPoints(32);
      const lineGeo = track(new THREE.BufferGeometry().setFromPoints(pts));
      const lineMat = track(
        new THREE.LineBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.34,
        }),
      );
      arcGroup.add(new THREE.Line(lineGeo, lineMat));

      const pulseMat = track(
        new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.95,
        }),
      );
      const pulseMesh = new THREE.Mesh(pulseGeo, pulseMat);
      arcGroup.add(pulseMesh);
      pulses.push({
        curve,
        mesh: pulseMesh,
        speed: 0.24 + (idx % 4) * 0.055,
        offset: (idx * 0.27) % 1,
      });
    };

    const residentTowers = towers.filter((t) => t.node.nodeType === "resident");
    residentTowers.slice(0, 8).forEach((t, idx) => {
      addEnergyArc(
        { x: 0, y: 1.55, z: 0 },
        { x: t.node.x, y: t.topY - 0.28, z: t.node.z },
        idx % 2 === 0 ? "#ffc367" : t.node.color,
        0.72 + (idx % 3) * 0.18,
        idx,
      );
    });

    // Agent -> MCP direct A2A tool arcs
    residentTowers.forEach((t, idx) => {
      if (t.node.nodeType === "resident" && t.node.linkedMcpSlug) {
        const linkedSlug = t.node.linkedMcpSlug;
        const target = towers.find(
          (cand) => cand.node.nodeType === "resident" && cand.node.slug === linkedSlug,
        );
        if (target) {
          addEnergyArc(
            { x: t.node.x, y: t.topY - 0.3, z: t.node.z },
            { x: target.node.x, y: target.topY - 0.3, z: target.node.z },
            "#00f5a0",
            0.65,
            idx + 12,
          );
        }
      }
    });
    scene.add(arcGroup);

    // Dynamic highlight ring under active/selected tower
    const selRingGeo = track(new THREE.RingGeometry(0.58, 0.66, 40));
    const selRingMat = track(
      new THREE.MeshBasicMaterial({
        color: "#30d8ec",
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
      }),
    );
    const selRing = new THREE.Mesh(selRingGeo, selRingMat);
    selRing.rotation.x = -Math.PI / 2;
    selRing.position.y = 0.012;
    scene.add(selRing);

    // Raycaster & Pointer interactions
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();

    const pickNodeAt = (clientX: number, clientY: number): string | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const visiblePickables = pickables.filter((m) => {
        const id = String(m.userData.nodeId ?? "");
        const rec = towers.find((t) => t.id === id);
        return rec ? matchesDistrictFilter(rec.node, stateRef.current.filter) : false;
      });
      const hits = raycaster.intersectObjects(visiblePickables, false);
      return hits.length > 0 ? String(hits[0]!.object.userData.nodeId ?? "") || null : null;
    };

    const canvasEl = renderer.domElement;
    const onPointerEnter = () => {
      orbitRef.current.pointerInside = true;
    };
    const onPointerDown = (e: PointerEvent) => {
      orbitRef.current.pointerInside = true;
      orbitRef.current.dragging = true;
      orbitRef.current.moved = false;
      orbitRef.current.startX = e.clientX;
      orbitRef.current.startY = e.clientY;
      try {
        canvasEl.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events safe fallback
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      orbitRef.current.pointerInside = true;
      if (orbitRef.current.dragging) {
        const dx = e.clientX - orbitRef.current.startX;
        const dy = e.clientY - orbitRef.current.startY;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) orbitRef.current.moved = true;
        orbitRef.current.targetYaw -= dx * 0.0068;
        orbitRef.current.targetPitch = Math.max(
          0.2,
          Math.min(0.88, orbitRef.current.targetPitch + dy * 0.0048),
        );
        orbitRef.current.startX = e.clientX;
        orbitRef.current.startY = e.clientY;
        return;
      }
      const hit = pickNodeAt(e.clientX, e.clientY);
      canvasEl.style.cursor = hit ? "pointer" : "grab";
      callbacksRef.current.onHoverNode(hit);
    };
    const onPointerUp = (e: PointerEvent) => {
      const wasMoved = orbitRef.current.moved;
      orbitRef.current.dragging = false;
      if (!wasMoved) {
        const hit = pickNodeAt(e.clientX, e.clientY);
        if (hit) callbacksRef.current.onSelectNode(hit);
      }
    };
    const onPointerLeave = () => {
      orbitRef.current.pointerInside = false;
      orbitRef.current.dragging = false;
      canvasEl.style.cursor = "grab";
      callbacksRef.current.onHoverNode(null);
    };

    canvasEl.addEventListener("pointerenter", onPointerEnter);
    canvasEl.addEventListener("pointerdown", onPointerDown);
    canvasEl.addEventListener("pointermove", onPointerMove);
    canvasEl.addEventListener("pointerup", onPointerUp);
    canvasEl.addEventListener("pointerleave", onPointerLeave);

    let width = Math.max(300, host.clientWidth);
    let height = Math.max(280, host.clientHeight);
    const syncSize = () => {
      width = Math.max(280, host.clientWidth);
      height = Math.max(260, host.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    };
    syncSize();

    const ro = new ResizeObserver(() => syncSize());
    ro.observe(host);

    const lookVec = new THREE.Vector3(0, 0.9, 0);
    const projVec = new THREE.Vector3();
    let raf = 0;
    let lastNow = performance.now();
    let elapsed = 0;
    let lastOverlayTick = 0;

    const animate = (now: number) => {
      raf = window.requestAnimationFrame(animate);
      if (document.hidden) {
        lastNow = now;
        return;
      }

      const dt = Math.min(0.05, (now - lastNow) / 1000);
      lastNow = now;
      elapsed += dt;

      const st = stateRef.current;
      const orb = orbitRef.current;

      if (!reduceMotion && st.autoOrbit && !orb.pointerInside && !orb.dragging) {
        orb.targetYaw += dt * 0.075;
      }

      const damp = 1 - Math.exp(-dt * 10);
      orb.yaw += (orb.targetYaw - orb.yaw) * damp;
      orb.pitch += (orb.targetPitch - orb.pitch) * damp;

      const dist = 11.6 / Math.max(0.75, Math.min(1.6, st.zoom));
      const horiz = Math.cos(orb.pitch) * dist;
      const camY = Math.sin(orb.pitch) * dist + 1.05;
      lookVec.x += (orb.lookX - lookVec.x) * damp;
      lookVec.z += (orb.lookZ - lookVec.z) * damp;

      camera.position.set(
        lookVec.x + Math.sin(orb.yaw) * horiz,
        camY,
        lookVec.z + Math.cos(orb.yaw) * horiz,
      );
      camera.lookAt(lookVec.x, 1.15, lookVec.z);

      // Gentle core & crown animation
      if (!reduceMotion) {
        if (coreHaloA) coreHaloA.rotation.z = elapsed * 0.45;
        if (coreHaloB) coreHaloB.rotation.z = -elapsed * 0.32;
        if (coreInner) {
          (coreInner.material as THREE.MeshBasicMaterial).opacity = 0.76 + Math.sin(elapsed * 2.1) * 0.12;
        }
        pulses.forEach((p) => {
          const t = (elapsed * p.speed + p.offset) % 1;
          p.curve.getPoint(t, p.mesh.position);
        });
      }

      const focusId = st.hoveredId ?? st.selectedId;
      towers.forEach((t) => {
        const visible = matchesDistrictFilter(t.node, st.filter);
        t.group.visible = visible;
        if (!visible) return;

        const isFocus = t.id === focusId;
        const isSelected = t.id === st.selectedId;
        const isWired =
          (t.node.nodeType === "resident" && st.chainResidentSlugs.includes(t.node.slug)) ||
          (st.interactionMode === "chain" && t.id === st.chainStudioNodeId);

        if (t.node.nodeType !== "sanctuary") {
          t.shellMat.opacity = isFocus ? 0.56 : isWired ? 0.44 : 0.26;
          t.shellMat.emissiveIntensity = isFocus ? 0.58 : isWired ? 0.42 : 0.2;
          t.edgeMat.opacity = isFocus || isSelected ? 1 : 0.72;
          t.padMat.opacity = isFocus ? 0.42 : 0.16;
        }

        if (t.crown && !reduceMotion) {
          t.crown.rotation.y = elapsed * 0.9;
        }

        if (isFocus) {
          selRing.position.set(t.node.x, 0.014, t.node.z);
          selRingMat.color.set(t.node.color);
          const s = t.node.nodeType === "sanctuary" ? 1.55 : 0.92;
          const pulse = reduceMotion ? 1 : 1 + Math.sin(elapsed * 3.5) * 0.05;
          selRing.scale.setScalar(s * pulse);
        }
      });

      renderer.render(scene, camera);

      // Update floating diegetic HTML HUD anchor coordinates at ~30 Hz (zero React thrash)
      if (now - lastOverlayTick > 32) {
        lastOverlayTick = now;
        const activeRec = towers.find((t) => t.id === focusId && t.group.visible);
        if (activeRec) {
          projVec.set(activeRec.node.x, activeRec.topY + 0.18, activeRec.node.z);
          projVec.project(camera);
          const rawX = (projVec.x * 0.5 + 0.5) * width;
          const rawY = (-projVec.y * 0.5 + 0.5) * height;
          const inView = projVec.z < 1 && rawX > 16 && rawX < width - 16 && rawY > 12 && rawY < height - 12;
          const clampedX = Math.max(128, Math.min(width - 128, Math.round(rawX)));
          const clampedY = Math.max(58, Math.min(height - 18, Math.round(rawY)));
          setActiveAnchor({ id: activeRec.id, x: clampedX, y: clampedY, visible: inView });
        } else {
          setActiveAnchor(null);
        }

        // Project up to 4 ambient callout tags for key towers so the 3D district reads effortlessly
        const extras: ProjectedAnchor[] = [];
        for (const t of towers) {
          if (!t.group.visible || t.id === focusId || t.node.nodeType === "sanctuary") continue;
          if (extras.length >= 4) break;
          if (t.node.nodeType !== "resident" && t.node.id !== "studio-3dj" && t.node.id !== "studio-aibeing") {
            continue;
          }
          projVec.set(t.node.x, t.topY + 0.12, t.node.z);
          projVec.project(camera);
          if (projVec.z >= 1) continue;
          const sx = Math.round((projVec.x * 0.5 + 0.5) * width);
          const sy = Math.round((-projVec.y * 0.5 + 0.5) * height);
          if (sx > 48 && sx < width - 48 && sy > 36 && sy < height - 36) {
            extras.push({ id: t.id, x: sx, y: sy, visible: true });
          }
        }
        setSecondaryAnchors(extras);
      }
    };

    raf = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
      canvasEl.removeEventListener("pointerenter", onPointerEnter);
      canvasEl.removeEventListener("pointerdown", onPointerDown);
      canvasEl.removeEventListener("pointermove", onPointerMove);
      canvasEl.removeEventListener("pointerup", onPointerUp);
      canvasEl.removeEventListener("pointerleave", onPointerLeave);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, [nodes]);

  const focusId = hoveredId ?? selectedId;
  const focusNode = nodes.find((n) => n.id === focusId) ?? nodes[0];

  return (
    <div
      ref={hostRef}
      onWheel={(e) => {
        if (!expanded && !e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        onAdjustZoom(e.deltaY < 0 ? 0.08 : -0.08);
      }}
      className="relative h-full w-full overflow-hidden bg-[#030811]"
    >
      {/* Ambient secondary tower labels (clean, minimal, clickable) */}
      {secondaryAnchors.map((anc) => {
        const node = nodes.find((n) => n.id === anc.id);
        if (!node) return null;
        return (
          <button
            key={anc.id}
            type="button"
            onClick={() => onSelectNode(node.id)}
            style={{
              left: `${anc.x}px`,
              top: `${anc.y}px`,
              transform: "translate(-50%, -100%)",
            }}
            className="pointer-events-auto absolute z-10 hidden items-center gap-1.5 border border-white/15 bg-[#040d17]/78 px-2 py-0.5 font-mono text-[10px] tracking-wide text-[#c8dae6] backdrop-blur-sm transition-colors hover:border-[#30d8ec] hover:text-white sm:inline-flex"
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: node.color }} />
            <span>{node.shortLabel}</span>
            {node.nodeType === "resident" && typeof node.hirePriceCents === "number" && (
              <span className="text-[#00f5a0]">· {node.hirePriceCents}c</span>
            )}
          </button>
        );
      })}

      {/* Primary Diegetic Floating Callout Pill above the active 3D Tower */}
      {activeAnchor?.visible && focusNode && (
        <div
          style={{
            left: `${activeAnchor.x}px`,
            top: `${activeAnchor.y}px`,
            transform: "translate(-50%, -115%)",
          }}
          className="pointer-events-none absolute z-20 flex flex-col items-center"
        >
          <div
            className=" flex items-center gap-2 border bg-[#05111d]/92 px-3 py-1.5 font-mono text-[11px] text-[#eff5f9] shadow-[0_10px_28px_rgba(0,0,0,0.65)] backdrop-blur-md"
            style={{ borderColor: focusNode.color }}
          >
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: focusNode.color }} />
            <span className="font-semibold tracking-wide text-white">{focusNode.shortLabel}</span>
            {focusNode.nodeType === "resident" && (
              <>
                {typeof focusNode.walletCents === "number" && (
                  <span className="text-[#ffc367]">· {euro(focusNode.walletCents)} wallet</span>
                )}
                <span className="text-[#00f5a0]">· {focusNode.hirePriceCents ?? 1}c call</span>
              </>
            )}
            {focusNode.nodeType === "sanctuary" && (
              <span className="text-[#ffc367]">· 5 free/day · 70/20/10</span>
            )}
            {focusNode.nodeType === "studio" && (
              <span className="text-[#30d8ec]">· Studio Portal</span>
            )}
          </div>
          <span
            className="h-3 w-px"
            style={{ backgroundColor: focusNode.color }}
            aria-hidden="true"
          />
        </div>
      )}
    </div>
  );
}
