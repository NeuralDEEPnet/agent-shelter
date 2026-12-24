import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Lantern } from "@/components/shelter/lantern";
import { matchesDistrictFilter, type DistrictFilter, type DistrictNode } from "@/lib/agentic-network";
import { euro } from "@/lib/format";
import { acquireWebGL2Context, markWebGL2Unavailable, releaseCanvasMemory } from "@/lib/webgl";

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
  trail: THREE.Mesh;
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

function safeNum(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function sameAnchor(a: ProjectedAnchor | null, b: ProjectedAnchor | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.id === b.id && a.x === b.x && a.y === b.y && a.visible === b.visible;
}

function sameAnchorList(a: readonly ProjectedAnchor[], b: readonly ProjectedAnchor[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!sameAnchor(a[i]!, b[i]!)) return false;
  }
  return true;
}

/** Procedural emissive cyber-circuit & illuminated window-grid texture for 3D monoliths. */
function createCyberFacadeTexture(primaryHex: string, variant: "core" | "tower" | "skyline"): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#02060d";
  ctx.fillRect(0, 0, 128, 256);

  // Subtle vertical gradient glow
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, primaryHex);
  grad.addColorStop(0.28, "rgba(6, 18, 32, 0.35)");
  grad.addColorStop(0.85, "rgba(4, 12, 22, 0.5)");
  grad.addColorStop(1, primaryHex);
  ctx.globalAlpha = variant === "core" ? 0.36 : 0.22;
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 256);
  ctx.globalAlpha = 1;

  // Vertical neon circuit conduits
  ctx.strokeStyle = primaryHex;
  ctx.lineWidth = variant === "core" ? 2 : 1.5;
  for (const x of [10, 34, 64, 94, 118]) {
    ctx.globalAlpha = x === 64 ? 0.72 : 0.38;
    ctx.beginPath();
    ctx.moveTo(x, 8);
    ctx.lineTo(x, 248);
    ctx.stroke();
  }

  // Illuminated cyberpunk micro-window / data cells
  const rows = variant === "skyline" ? 26 : 18;
  const cols = variant === "core" ? 8 : 6;
  const cellW = Math.floor(96 / cols);
  const cellH = Math.floor(210 / rows);
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const seed = (r * 13 + c * 7) % 11;
      if (seed < 4) continue;
      ctx.globalAlpha = seed > 8 ? 0.88 : 0.34;
      ctx.fillStyle = primaryHex;
      ctx.fillRect(16 + c * cellW, 20 + r * cellH, Math.max(3, cellW - 5), Math.max(2, cellH - 5));
    }
  }

  // Top & mid data bands
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = primaryHex;
  ctx.fillRect(6, 10, 116, 4);
  ctx.globalAlpha = 0.45;
  ctx.fillRect(12, 92, 104, 2);
  ctx.fillRect(12, 174, 104, 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/** Procedural vertical cyberpunk neon billboard strip for distant Neo-Tokyo skyscrapers. */
function createNeonBillboardTexture(neonA: string, neonB: string): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#030813";
  ctx.fillRect(0, 0, 64, 256);

  // Dark skyscraper window grid
  ctx.fillStyle = "rgba(48, 216, 236, 0.16)";
  for (let y = 14; y < 244; y += 9) {
    for (let x = 6; x < 58; x += 10) {
      if (((x + y) * 3) % 7 > 2) {
        ctx.fillRect(x, y, 5, 4);
      }
    }
  }

  // Vertical glowing neon billboard strip
  ctx.fillStyle = neonA;
  ctx.globalAlpha = 0.86;
  ctx.fillRect(20, 22, 24, 86);
  ctx.fillStyle = "#040a15";
  ctx.globalAlpha = 0.65;
  for (let y = 30; y < 100; y += 14) {
    ctx.fillRect(24, y, 16, 6);
  }

  // Secondary lower neon sign
  ctx.fillStyle = neonB;
  ctx.globalAlpha = 0.78;
  ctx.fillRect(14, 134, 36, 42);
  ctx.fillStyle = "#ffffff";
  ctx.globalAlpha = 0.55;
  ctx.fillRect(18, 144, 28, 4);
  ctx.fillRect(18, 156, 20, 4);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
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
  const [coreAnchor, setCoreAnchor] = useState<ProjectedAnchor | null>(null);
  const [secondaryAnchors, setSecondaryAnchors] = useState<ProjectedAnchor[]>([]);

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

  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const nodesGeometryKey = useMemo(
    () =>
      (Array.isArray(nodes) ? nodes : [])
        .filter((n): n is DistrictNode => Boolean(n && typeof n === "object"))
        .map((n) => {
          const extra =
            n.nodeType === "resident"
              ? `${n.walletCents ?? ""}:${n.linkedMcpSlug ?? ""}`
              : "";
          return `${n.id ?? ""}:${n.nodeType ?? ""}:${safeNum(n.x).toFixed(3)}:${safeNum(n.z).toFixed(3)}:${safeNum(n.w, 0.7).toFixed(3)}:${safeNum(n.d, 0.7).toFixed(3)}:${safeNum(n.h, 1.8).toFixed(3)}:${n.color ?? ""}:${extra}`;
        })
        .join("|"),
    [nodes],
  );

  const orbitRef = useRef({
    yaw: 0.56,
    targetYaw: 0.56,
    pitch: 0.34,
    targetPitch: 0.34,
    lookX: 0,
    lookZ: 0,
    pointerInside: false,
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
  });

  useEffect(() => {
    const sel = (Array.isArray(nodes) ? nodes : []).find((n) => n?.id === selectedId);
    if (!sel || sel.nodeType === "sanctuary") {
      orbitRef.current.lookX = 0;
      orbitRef.current.lookZ = 0;
      return;
    }
    orbitRef.current.lookX = safeNum(sel.x) * 0.2;
    orbitRef.current.lookZ = safeNum(sel.z) * 0.2;
  }, [selectedId, nodes]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const nodes = (Array.isArray(nodesRef.current) ? nodesRef.current : []).filter(
      (n): n is DistrictNode => Boolean(n && typeof n === "object"),
    );

    const canvas = document.createElement("canvas");
    const glAttrs: WebGLContextAttributes = {
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    };
    const gl = acquireWebGL2Context(canvas, glAttrs);
    if (!gl) {
      callbacksRef.current.onWebGLUnavailable?.();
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
      callbacksRef.current.onWebGLUnavailable?.();
      return;
    }

    const onContextLost = (event: Event) => {
      event.preventDefault();
      callbacksRef.current.onWebGLUnavailable?.();
    };
    canvas.addEventListener("webglcontextlost", onContextLost);

    const reduceMotion =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.24;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.display = "block";
    renderer.domElement.style.touchAction = "none";
    renderer.domElement.setAttribute("aria-hidden", "true");
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#020610");
    scene.fog = new THREE.FogExp2("#030816", 0.032);

    const camera = new THREE.PerspectiveCamera(39, 16 / 9, 0.1, 90);

    const disposables: Array<{ dispose: () => void }> = [];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    // Cyberpunk Neo-Tokyo multi-chromatic lighting (cyan + emerald + magenta/violet + golden core)
    const ambient = new THREE.AmbientLight("#7ab8d9", 0.68);
    scene.add(ambient);

    const hemi = new THREE.HemisphereLight("#38bdf8", "#0b0418", 0.82);
    scene.add(hemi);

    const corePoint = new THREE.PointLight("#ffc367", 4.4, 16, 1.35);
    corePoint.position.set(0, 2.1, 0);
    scene.add(corePoint);

    const cyanRim = new THREE.DirectionalLight("#30d8ec", 1.35);
    cyanRim.position.set(-8, 9, 6);
    scene.add(cyanRim);

    const emeraldRim = new THREE.DirectionalLight("#00f5a0", 0.9);
    emeraldRim.position.set(7, 7, 5);
    scene.add(emeraldRim);

    const magentaRim = new THREE.DirectionalLight("#f43f8e", 0.95);
    magentaRim.position.set(-6, 8, -9);
    scene.add(magentaRim);

    // 1. Wet Cyberpunk Obsidian Street Plaza & Laser Grid
    const floorGeo = track(new THREE.CircleGeometry(22, 72));
    const floorMat = track(
      new THREE.MeshStandardMaterial({
        color: "#040a15",
        roughness: 0.1,
        metalness: 0.88,
      }),
    );
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.015;
    scene.add(floor);

    const grid = new THREE.GridHelper(20, 40, "#2486ab", "#0d2a40");
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.56;
    disposables.push(grid.geometry, grid.material as THREE.Material);
    scene.add(grid);

    // Concentric golden & cyan cyber plaza rings
    [1.45, 2.85, 4.45, 6.1].forEach((radius, idx) => {
      const ringGeo = track(new THREE.RingGeometry(radius - 0.022, radius + 0.022, 80));
      const ringMat = track(
        new THREE.MeshBasicMaterial({
          color: idx === 0 ? "#ffc367" : idx === 3 ? "#a855f7" : "#30d8ec",
          transparent: true,
          opacity: idx === 0 ? 0.58 : 0.22,
          side: THREE.DoubleSide,
        }),
      );
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.004;
      scene.add(ring);
    });

    // 2. Neo-Tokyo Cyberpunk Megacity Background Skyline (with glowing neon magenta/cyan/violet/gold billboards)
    const skylineGroup = new THREE.Group();
    const billboardPalettes: ReadonlyArray<[string, string]> = [
      ["#f43f8e", "#30d8ec"],
      ["#30d8ec", "#a855f7"],
      ["#00f5a0", "#30d8ec"],
      ["#a855f7", "#ffc367"],
    ];
    const billboardMats = billboardPalettes.map(([a, b]) => {
      const tex = createNeonBillboardTexture(a, b);
      if (tex) track(tex);
      return track(
        new THREE.MeshStandardMaterial({
          color: "#050d1a",
          emissive: new THREE.Color("#ffffff"),
          emissiveMap: tex,
          emissiveIntensity: 0.92,
          roughness: 0.42,
          metalness: 0.68,
          transparent: true,
          opacity: 0.88,
        }),
      );
    });
    const bgLineMats = ["#1d6b87", "#7e22ce", "#be185d"].map((c) =>
      track(
        new THREE.LineBasicMaterial({
          color: c,
          transparent: true,
          opacity: 0.34,
        }),
      ),
    );

    for (let i = 0; i < 38; i += 1) {
      const angle = (i / 38) * Math.PI * 2 + (i % 3) * 0.03;
      const dist = 8.9 + (i % 5) * 1.15;
      const bh = 1.9 + ((i * 11) % 7) * 0.82;
      const bw = 0.52 + (i % 4) * 0.22;
      const box = track(new THREE.BoxGeometry(bw, bh, bw));
      const m = new THREE.Mesh(box, billboardMats[i % billboardMats.length]);
      m.position.set(Math.cos(angle) * dist, bh * 0.5, Math.sin(angle) * dist);
      m.lookAt(0, bh * 0.5, 0);
      const edges = track(new THREE.EdgesGeometry(box));
      m.add(new THREE.LineSegments(edges, bgLineMats[i % bgLineMats.length]));

      // Tall cyberpunk antenna spire on every 3rd megastructure
      if (i % 3 === 0) {
        const spireGeo = track(new THREE.CylinderGeometry(0.012, 0.03, 0.85, 6));
        const spireMat = track(
          new THREE.MeshBasicMaterial({
            color: i % 2 === 0 ? "#f43f8e" : "#30d8ec",
            transparent: true,
            opacity: 0.75,
          }),
        );
        const spire = new THREE.Mesh(spireGeo, spireMat);
        spire.position.y = bh * 0.5 + 0.42;
        m.add(spire);
      }

      skylineGroup.add(m);
    }
    scene.add(skylineGroup);

    // Cache procedural facade textures by color so towers share GPU textures efficiently
    const facadeCache = new Map<string, THREE.CanvasTexture | null>();
    const getFacadeTex = (hex: string, variant: "core" | "tower") => {
      const key = `${variant}:${hex}`;
      if (!facadeCache.has(key)) {
        const t = createCyberFacadeTexture(hex, variant);
        if (t) track(t);
        facadeCache.set(key, t);
      }
      return facadeCache.get(key) ?? null;
    };

    // 3. Towering Golden SANCTUARY CORE Reactor + Cyberpunk Glass Monoliths
    const towers: TowerRecord[] = [];
    const pickables: THREE.Object3D[] = [];
    let coreHaloA: THREE.Mesh | null = null;
    let coreHaloB: THREE.Mesh | null = null;
    let coreInner: THREE.Mesh | null = null;

    nodes.forEach((node) => {
      const group = new THREE.Group();
      group.position.set(node.x, 0, node.z);
      const accentHex =
        node.nodeType === "studio" && node.color === "#30d8ec"
          ? "#a855f7"
          : node.color;
      const accent = new THREE.Color(accentHex);

      if (node.nodeType === "sanctuary") {
        const h = 2.55;

        // Multi-tiered octagonal cyber-plaza reactor pedestal
        const plinthOuterGeo = track(new THREE.CylinderGeometry(1.18, 1.34, 0.12, 16));
        const plinthMat = track(
          new THREE.MeshStandardMaterial({
            color: "#111c2a",
            metalness: 0.86,
            roughness: 0.2,
          }),
        );
        const plinthOuter = new THREE.Mesh(plinthOuterGeo, plinthMat);
        plinthOuter.position.y = 0.06;
        group.add(plinthOuter);

        const plinthInnerGeo = track(new THREE.CylinderGeometry(0.92, 1.04, 0.16, 24));
        const plinthInner = new THREE.Mesh(plinthInnerGeo, plinthMat);
        plinthInner.position.y = 0.16;
        group.add(plinthInner);

        // Glowing golden base rim
        const baseRimGeo = track(new THREE.TorusGeometry(1.16, 0.018, 10, 48));
        const baseRimMat = track(new THREE.MeshBasicMaterial({ color: "#ffc367" }));
        const baseRim = new THREE.Mesh(baseRimGeo, baseRimMat);
        baseRim.rotation.x = Math.PI / 2;
        baseRim.position.y = 0.125;
        group.add(baseRim);

        // Translucent Golden Cyber Reactor Cylinder with emissive circuit lattice
        const coreTex = getFacadeTex("#ffc367", "core");
        const shellGeo = track(new THREE.CylinderGeometry(0.76, 0.84, h, 24, 1, false));
        const shellMat = track(
          new THREE.MeshPhysicalMaterial({
            color: new THREE.Color("#ffb84d"),
            emissive: new THREE.Color("#ffc367"),
            emissiveMap: coreTex,
            emissiveIntensity: 0.75,
            transparent: true,
            opacity: 0.48,
            roughness: 0.1,
            metalness: 0.22,
            transmission: 0.3,
            depthWrite: false,
          }),
        );
        const shell = new THREE.Mesh(shellGeo, shellMat);
        shell.position.y = h * 0.5 + 0.22;
        group.add(shell);

        // Architectural golden cage ribs
        const shellEdges = track(new THREE.EdgesGeometry(shellGeo, 14));
        const edgeMat = track(
          new THREE.LineBasicMaterial({
            color: "#ffe09e",
            transparent: true,
            opacity: 0.88,
          }),
        );
        const wire = new THREE.LineSegments(shellEdges, edgeMat);
        wire.position.copy(shell.position);
        group.add(wire);

        // Crown spire atop Sanctuary Core
        const crownSpireGeo = track(new THREE.CylinderGeometry(0.02, 0.14, 0.55, 8));
        const crownSpireMat = track(new THREE.MeshBasicMaterial({ color: "#ffe2a8" }));
        const crownSpire = new THREE.Mesh(crownSpireGeo, crownSpireMat);
        crownSpire.position.y = h + 0.48;
        group.add(crownSpire);

        // Glowing inner plasma hearth column
        const coreGeo = track(new THREE.CylinderGeometry(0.36, 0.44, h * 0.88, 20));
        const coreMat = track(
          new THREE.MeshBasicMaterial({
            color: "#ffd584",
            transparent: true,
            opacity: 0.92,
          }),
        );
        coreInner = new THREE.Mesh(coreGeo, coreMat);
        coreInner.position.y = h * 0.5 + 0.22;
        group.add(coreInner);

        // Counter-rotating golden orbital energy rings
        const haloGeoA = track(new THREE.TorusGeometry(1.08, 0.02, 12, 64));
        const haloMat = track(
          new THREE.MeshBasicMaterial({
            color: "#ffc367",
            transparent: true,
            opacity: 0.92,
          }),
        );
        coreHaloA = new THREE.Mesh(haloGeoA, haloMat);
        coreHaloA.position.y = h * 0.58;
        coreHaloA.rotation.x = Math.PI * 0.44;
        group.add(coreHaloA);

        const haloGeoB = track(new THREE.TorusGeometry(1.26, 0.015, 12, 64));
        coreHaloB = new THREE.Mesh(haloGeoB, haloMat);
        coreHaloB.position.y = h * 0.46;
        coreHaloB.rotation.x = Math.PI * 0.55;
        coreHaloB.rotation.y = 0.42;
        group.add(coreHaloB);

        // Wet street golden reflection column + aura puddle
        const coreReflGeo = track(new THREE.CylinderGeometry(0.76, 0.9, 1.35, 20));
        const coreReflMat = track(
          new THREE.MeshBasicMaterial({
            color: "#ffb84d",
            transparent: true,
            opacity: 0.16,
            depthWrite: false,
          }),
        );
        const coreRefl = new THREE.Mesh(coreReflGeo, coreReflMat);
        coreRefl.position.y = -0.7;
        group.add(coreRefl);

        const padGeo = track(new THREE.CircleGeometry(1.85, 48));
        const padMat = track(
          new THREE.MeshBasicMaterial({
            color: "#ffc367",
            transparent: true,
            opacity: 0.28,
            depthWrite: false,
          }),
        );
        const pad = new THREE.Mesh(padGeo, padMat);
        pad.rotation.x = -Math.PI / 2;
        pad.position.y = 0.006;
        group.add(pad);

        const pickGeo = track(new THREE.CylinderGeometry(1.08, 1.08, h + 0.6, 16));
        const pickMat = track(new THREE.MeshBasicMaterial({ visible: false }));
        const pickMesh = new THREE.Mesh(pickGeo, pickMat);
        pickMesh.position.y = h * 0.5 + 0.3;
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
          topY: h + 0.68,
        });
        return;
      }

      // Cyberpunk Neon Glass Monolith Tower (Agent / MCP / Mind / Studio)
      const w = node.w * 0.92;
      const d = node.d * 0.92;
      const h = node.h * 0.96;

      // Stepped cyber plinth
      const baseGeo = track(new THREE.BoxGeometry(w * 1.24, 0.1, d * 1.24));
      const baseMat = track(
        new THREE.MeshStandardMaterial({
          color: "#091828",
          metalness: 0.82,
          roughness: 0.22,
        }),
      );
      const base = new THREE.Mesh(baseGeo, baseMat);
      base.position.y = 0.05;
      group.add(base);

      // Outer translucent cyber-glass monolith with procedural circuit/window emissive facade
      const towerTex = getFacadeTex(accentHex, "tower");
      const shellGeo = track(new THREE.BoxGeometry(w, h, d));
      const shellMat = track(
        new THREE.MeshPhysicalMaterial({
          color: accent,
          emissive: accent,
          emissiveMap: towerTex,
          emissiveIntensity: 0.58,
          transparent: true,
          opacity: 0.38,
          roughness: 0.1,
          metalness: 0.22,
          depthWrite: false,
        }),
      );
      const shell = new THREE.Mesh(shellGeo, shellMat);
      shell.position.y = h * 0.5 + 0.1;
      group.add(shell);

      // Inner glowing energy spine proportional to real wallet
      const walletBoost =
        node.nodeType === "resident" && typeof node.walletCents === "number"
          ? Math.min(1, 0.42 + node.walletCents / 450)
          : 0.78;
      const spineH = Math.max(0.4, h * 0.82 * walletBoost);
      const coreGeo = track(new THREE.BoxGeometry(w * 0.36, spineH, d * 0.36));
      const coreMat = track(
        new THREE.MeshBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 0.78,
        }),
      );
      const spine = new THREE.Mesh(coreGeo, coreMat);
      spine.position.y = spineH * 0.5 + 0.12;
      group.add(spine);

      // Razor-sharp neon edge cage + rooftop trim
      const edgesGeo = track(new THREE.EdgesGeometry(shellGeo));
      const edgeMat = track(
        new THREE.LineBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 0.92,
        }),
      );
      const edges = new THREE.LineSegments(edgesGeo, edgeMat);
      edges.position.copy(shell.position);
      group.add(edges);

      // Wet-asphalt mirror reflection pillar underneath y = 0
      const reflH = h * 0.58;
      const reflGeo = track(new THREE.BoxGeometry(w * 0.96, reflH, d * 0.96));
      const reflMat = track(
        new THREE.MeshBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
        }),
      );
      const refl = new THREE.Mesh(reflGeo, reflMat);
      refl.position.y = -reflH * 0.5 - 0.02;
      group.add(refl);

      // Neon puddle reflection disc
      const padGeo = track(new THREE.CircleGeometry(Math.max(w, d) * 1.15, 32));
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
      pad.position.y = 0.005;
      group.add(pad);

      // Rooftop holographic crown + antenna
      let crown: THREE.Object3D | undefined;
      if (node.nodeType === "studio") {
        const diaGeo = track(new THREE.OctahedronGeometry(0.2, 0));
        const diaMat = track(new THREE.MeshBasicMaterial({ color: accent }));
        crown = new THREE.Mesh(diaGeo, diaMat);
        crown.position.y = h + 0.36;
        group.add(crown);
      } else if (node.residentKind === "mcp") {
        const hexGeo = track(new THREE.TorusGeometry(0.2, 0.024, 8, 6));
        const hexMat = track(new THREE.MeshBasicMaterial({ color: "#00f5a0" }));
        crown = new THREE.Mesh(hexGeo, hexMat);
        crown.rotation.x = Math.PI / 2;
        crown.position.y = h + 0.26;
        group.add(crown);
      } else {
        const capGroup = new THREE.Group();
        const ringGeo = track(new THREE.TorusGeometry(0.16, 0.016, 8, 24));
        const ringMat = track(new THREE.MeshBasicMaterial({ color: accent }));
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = Math.PI / 3;
        capGroup.add(ring);
        const capGeo = track(new THREE.SphereGeometry(0.075, 12, 12));
        const cap = new THREE.Mesh(capGeo, ringMat);
        capGroup.add(cap);
        capGroup.position.y = h + 0.28;
        crown = capGroup;
        group.add(capGroup);
      }

      const pickGeo = track(new THREE.BoxGeometry(Math.max(0.78, w * 1.5), h + 0.65, Math.max(0.78, d * 1.5)));
      const pickMat = track(new THREE.MeshBasicMaterial({ visible: false }));
      const pickMesh = new THREE.Mesh(pickGeo, pickMat);
      pickMesh.position.y = (h + 0.65) * 0.5;
      pickMesh.userData.nodeId = node.id;
      group.add(pickMesh);
      pickables.push(pickMesh);

      scene.add(group);
      towers.push({
        id: node.id,
        node: { ...node, color: accentHex },
        group,
        shellMat,
        coreMat,
        edgeMat,
        padMat,
        crown,
        pickMesh,
        topY: h + 0.5,
      });
    });

    // 4. Golden & Neon 1c Energy Payment Conduits + Plasma Pulses
    const arcGroup = new THREE.Group();
    const pulses: ArcPulse[] = [];
    const pulseGeo = track(new THREE.SphereGeometry(0.062, 12, 12));
    const trailGeo = track(new THREE.SphereGeometry(0.036, 8, 8));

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
      const tubeGeo = track(new THREE.TubeGeometry(curve, 28, 0.014, 6, false));
      const tubeMat = track(
        new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.48,
        }),
      );
      arcGroup.add(new THREE.Mesh(tubeGeo, tubeMat));

      const pulseMat = track(
        new THREE.MeshBasicMaterial({
          color: "#fff3d1",
          transparent: true,
          opacity: 0.98,
        }),
      );
      const trailMat = track(
        new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.72,
        }),
      );
      const pulseMesh = new THREE.Mesh(pulseGeo, pulseMat);
      const trailMesh = new THREE.Mesh(trailGeo, trailMat);
      arcGroup.add(pulseMesh);
      arcGroup.add(trailMesh);
      pulses.push({
        curve,
        mesh: pulseMesh,
        trail: trailMesh,
        speed: 0.25 + (idx % 4) * 0.055,
        offset: (idx * 0.23) % 1,
      });
    };

    const residentTowers = towers.filter((t) => t.node.nodeType === "resident");
    residentTowers.slice(0, 9).forEach((t, idx) => {
      addEnergyArc(
        { x: 0, y: 1.85, z: 0 },
        { x: t.node.x, y: t.topY - 0.34, z: t.node.z },
        "#ffc367",
        0.78 + (idx % 3) * 0.2,
        idx,
      );
    });

    residentTowers.forEach((t, idx) => {
      if (t.node.nodeType === "resident" && t.node.linkedMcpSlug) {
        const linkedSlug = t.node.linkedMcpSlug;
        const target = towers.find(
          (cand) => cand.node.nodeType === "resident" && cand.node.slug === linkedSlug,
        );
        if (target) {
          addEnergyArc(
            { x: t.node.x, y: t.topY - 0.32, z: t.node.z },
            { x: target.node.x, y: target.topY - 0.32, z: target.node.z },
            "#00f5a0",
            0.68,
            idx + 12,
          );
        }
      }
    });
    scene.add(arcGroup);

    // 5. Atmospheric Cyberpunk Neon Light Motes (zero-overhead GPU Points)
    const moteCount = 140;
    const motePositions = new Float32Array(moteCount * 3);
    const moteColors = new Float32Array(moteCount * 3);
    const paletteColors = [
      new THREE.Color("#30d8ec"),
      new THREE.Color("#ffc367"),
      new THREE.Color("#00f5a0"),
      new THREE.Color("#f43f8e"),
    ];
    for (let i = 0; i < moteCount; i += 1) {
      const r = 1.6 + ((i * 37) % 100) * 0.095;
      const a = (i / moteCount) * Math.PI * 2 * 3.7;
      motePositions[i * 3] = Math.cos(a) * r;
      motePositions[i * 3 + 1] = 0.25 + ((i * 19) % 45) * 0.11;
      motePositions[i * 3 + 2] = Math.sin(a) * r;
      const c = paletteColors[i % paletteColors.length]!;
      moteColors[i * 3] = c.r;
      moteColors[i * 3 + 1] = c.g;
      moteColors[i * 3 + 2] = c.b;
    }
    const moteGeo = track(new THREE.BufferGeometry());
    moteGeo.setAttribute("position", new THREE.BufferAttribute(motePositions, 3));
    moteGeo.setAttribute("color", new THREE.BufferAttribute(moteColors, 3));
    const moteMat = track(
      new THREE.PointsMaterial({
        size: 0.075,
        vertexColors: true,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      }),
    );
    const motes = new THREE.Points(moteGeo, moteMat);
    scene.add(motes);

    // Dynamic highlight reticle ring under active/selected tower
    const selRingGeo = track(new THREE.RingGeometry(0.62, 0.72, 48));
    const selRingMat = track(
      new THREE.MeshBasicMaterial({
        color: "#30d8ec",
        transparent: true,
        opacity: 0.94,
        side: THREE.DoubleSide,
      }),
    );
    const selRing = new THREE.Mesh(selRingGeo, selRingMat);
    selRing.rotation.x = -Math.PI / 2;
    selRing.position.y = 0.014;
    scene.add(selRing);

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
        // Synthetic pointer fallback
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
          0.16,
          Math.min(0.84, orbitRef.current.targetPitch + dy * 0.0048),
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

    let width = 0;
    let height = 0;
    let resizeRaf = 0;
    const syncSize = () => {
      const nextW = Math.max(280, Math.round(host.clientWidth));
      const nextH = Math.max(260, Math.round(host.clientHeight));
      if (nextW === width && nextH === height) return;
      width = nextW;
      height = nextH;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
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

    const lookVec = new THREE.Vector3(0, 1.05, 0);
    const projVec = new THREE.Vector3();
    let raf = 0;
    let inView = true;
    let lastNow = performance.now();
    let elapsed = 0;
    let lastOverlayTick = 0;

    const animate = (now: number) => {
      if (document.hidden || !inView) {
        raf = 0;
        return;
      }
      raf = window.requestAnimationFrame(animate);

      const dt = Math.min(0.05, (now - lastNow) / 1000);
      lastNow = now;
      elapsed += dt;

      const st = stateRef.current;
      const orb = orbitRef.current;

      if (!reduceMotion && st.autoOrbit && !orb.pointerInside && !orb.dragging) {
        orb.targetYaw += dt * 0.068;
      }

      const damp = 1 - Math.exp(-dt * 10);
      orb.yaw += (orb.targetYaw - orb.yaw) * damp;
      orb.pitch += (orb.targetPitch - orb.pitch) * damp;

      const dist = 11.2 / Math.max(0.75, Math.min(1.6, st.zoom));
      const horiz = Math.cos(orb.pitch) * dist;
      const camY = Math.sin(orb.pitch) * dist + 0.95;
      lookVec.x += (orb.lookX - lookVec.x) * damp;
      lookVec.z += (orb.lookZ - lookVec.z) * damp;

      camera.position.set(
        lookVec.x + Math.sin(orb.yaw) * horiz,
        camY,
        lookVec.z + Math.cos(orb.yaw) * horiz,
      );
      camera.lookAt(lookVec.x, 1.18, lookVec.z);

      if (!reduceMotion) {
        if (coreHaloA) coreHaloA.rotation.z = elapsed * 0.48;
        if (coreHaloB) coreHaloB.rotation.z = -elapsed * 0.35;
        if (coreInner) {
          (coreInner.material as THREE.MeshBasicMaterial).opacity = 0.8 + Math.sin(elapsed * 2.4) * 0.14;
        }
        motes.rotation.y = elapsed * 0.025;
        pulses.forEach((p) => {
          const t = (elapsed * p.speed + p.offset) % 1;
          const trailT = (t - 0.045 + 1) % 1;
          p.curve.getPoint(t, p.mesh.position);
          p.curve.getPoint(trailT, p.trail.position);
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
          t.shellMat.opacity = isFocus ? 0.62 : isWired ? 0.5 : 0.36;
          t.shellMat.emissiveIntensity = isFocus ? 0.92 : isWired ? 0.72 : 0.52;
          t.edgeMat.opacity = isFocus || isSelected ? 1 : 0.82;
          t.padMat.opacity = isFocus ? 0.46 : 0.22;
        }

        if (t.crown && !reduceMotion) {
          t.crown.rotation.y = elapsed * 0.95;
        }

        if (isFocus) {
          selRing.position.set(t.node.x, 0.015, t.node.z);
          selRingMat.color.set(t.node.color);
          const s = t.node.nodeType === "sanctuary" ? 1.75 : 0.96;
          const pulse = reduceMotion ? 1 : 1 + Math.sin(elapsed * 3.5) * 0.06;
          selRing.scale.setScalar(s * pulse);
        }
      });

      renderer.render(scene, camera);

      if (now - lastOverlayTick > 48) {
        lastOverlayTick = now;

        // Sanctuary Core diegetic emblem projection
        const coreRec = towers.find((t) => t.node.nodeType === "sanctuary");
        if (coreRec) {
          projVec.set(0, 1.55, 0);
          projVec.project(camera);
          const cx = Math.round((projVec.x * 0.5 + 0.5) * width);
          const cy = Math.round((-projVec.y * 0.5 + 0.5) * height);
          const coreVis = projVec.z < 1 && cx > 80 && cx < width - 80 && cy > 70 && cy < height - 90;
          const nextCore: ProjectedAnchor = { id: coreRec.id, x: cx, y: cy, visible: coreVis };
          setCoreAnchor((prev) => (sameAnchor(prev, nextCore) ? prev : nextCore));
        }

        const activeRec = towers.find((t) => t.id === focusId && t.group.visible);
        if (activeRec && activeRec.node.nodeType !== "sanctuary") {
          projVec.set(activeRec.node.x, activeRec.topY + 0.18, activeRec.node.z);
          projVec.project(camera);
          const rawX = (projVec.x * 0.5 + 0.5) * width;
          const rawY = (-projVec.y * 0.5 + 0.5) * height;
          const inViewProj = projVec.z < 1 && rawX > 16 && rawX < width - 16 && rawY > 12 && rawY < height - 12;
          const clampedX = Math.max(132, Math.min(width - 132, Math.round(rawX)));
          const minTopY = width < 640 ? 116 : 96;
          const clampedY = Math.max(minTopY, Math.min(height - 150, Math.round(rawY)));
          const nextActive: ProjectedAnchor = {
            id: activeRec.id,
            x: clampedX,
            y: clampedY,
            visible: inViewProj,
          };
          setActiveAnchor((prev) => (sameAnchor(prev, nextActive) ? prev : nextActive));
        } else {
          setActiveAnchor((prev) => (prev === null ? prev : null));
        }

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
          if (sx > 220 && sx < width - 90 && sy > 76 && sy < height - 165) {
            extras.push({ id: t.id, x: sx, y: sy, visible: true });
          }
        }
        setSecondaryAnchors((prev) => (sameAnchorList(prev, extras) ? prev : extras));
      }
    };

    const syncLoop = () => {
      if (!document.hidden && inView) {
        if (!raf) {
          lastNow = performance.now();
          raf = window.requestAnimationFrame(animate);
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
            { threshold: 0.02 },
          )
        : null;
    io?.observe(host);
    document.addEventListener("visibilitychange", syncLoop);
    syncLoop();

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      document.removeEventListener("visibilitychange", syncLoop);
      io?.disconnect();
      ro.disconnect();
      canvasEl.removeEventListener("webglcontextlost", onContextLost);
      canvasEl.removeEventListener("pointerenter", onPointerEnter);
      canvasEl.removeEventListener("pointerdown", onPointerDown);
      canvasEl.removeEventListener("pointermove", onPointerMove);
      canvasEl.removeEventListener("pointerup", onPointerUp);
      canvasEl.removeEventListener("pointerleave", onPointerLeave);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      releaseCanvasMemory(canvasEl);
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, [nodesGeometryKey]);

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
      className="relative h-full w-full overflow-hidden bg-[#020610]"
    >
      {/* Diegetic Golden SANCTUARY CORE Hologram Emblem (matching the sketch center cylinder) */}
      {coreAnchor?.visible && (
        <button
          type="button"
          onClick={() => onSelectNode("sanctuary-core")}
          style={{
            left: `${coreAnchor.x}px`,
            top: `${coreAnchor.y}px`,
            transform: "translate(-50%, -50%)",
          }}
          className="pointer-events-auto absolute z-10 flex flex-col items-center gap-0.5 text-center transition-transform hover:scale-105 cursor-pointer"
          aria-label="Inspect Sanctuary Core"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full border border-[#ffc367]/70 bg-[#1a1104]/75 shadow-[0_0_22px_rgba(255,195,103,0.65)] backdrop-blur-sm">
            <Lantern className="h-4 text-[#ffd280]" />
          </span>
          <span className="border border-[#ffc367]/60 bg-[#130c03]/85 px-2 py-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.18em] text-[#ffd78e] shadow-[0_0_18px_rgba(255,195,103,0.45)]">
            Sanctuary Core
          </span>
        </button>
      )}

      {/* Ambient secondary tower labels with 1c arc tags */}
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
            className="pointer-events-auto absolute z-10 hidden items-center gap-1.5 border border-white/20 bg-[#040e1a]/86 px-2.5 py-0.5 font-mono text-[10px] tracking-wide text-[#d4e5f0] shadow-[0_0_16px_rgba(0,0,0,0.65)] backdrop-blur-md transition-colors hover:border-[#30d8ec] hover:text-white sm:inline-flex cursor-pointer"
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
            className="flex items-center gap-2 rounded-full border bg-[#04101d]/92 px-3.5 py-1.5 font-mono text-[11px] text-[#eff5f9] shadow-[0_10px_28px_rgba(0,0,0,0.75)] backdrop-blur-md"
            style={{
              borderColor: focusNode.color,
              boxShadow: `0 0 22px -6px ${focusNode.color}, 0 10px 26px rgba(0,0,0,0.75)`,
            }}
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
            {focusNode.nodeType === "studio" && (
              <span className="text-[#c084fc]">· Studio Portal</span>
            )}
          </div>
          <span
            className="h-3.5 w-px"
            style={{ backgroundColor: focusNode.color }}
            aria-hidden="true"
          />
        </div>
      )}
    </div>
  );
}
