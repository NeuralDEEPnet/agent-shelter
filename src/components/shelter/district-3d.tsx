import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUpRight,
  Box,
  CheckCircle2,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  Orbit,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Workflow,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { SilentFallbackBoundary } from "@/components/error-boundary";
import { lazyWithChunkRecovery } from "@/lib/chunk-load";
import { canAttemptWebGL2 } from "@/lib/webgl";
import type { SanctuaryWebGLProps } from "@/components/shelter/sanctuary-webgl";

function SanctuaryWebGLChunkFallback({ onWebGLUnavailable }: SanctuaryWebGLProps) {
  useEffect(() => {
    onWebGLUnavailable?.();
  }, [onWebGLUnavailable]);
  return null;
}

const SanctuaryWebGL = lazyWithChunkRecovery(
  () => import("@/components/shelter/sanctuary-webgl"),
  SanctuaryWebGLChunkFallback,
);
import {
  buildDistrictNodes,
  filterDistrictNodes,
  matchesDistrictFilter,
  type ChainId,
  type DistrictFilter,
  type DistrictNode,
} from "@/lib/agentic-network";
import { startersFor, type AskTarget } from "@/lib/ask-starters";
import { euro } from "@/lib/format";
import { href } from "@/lib/router";
import { cn } from "@/lib/utils";

type ProjectedHit = {
  id: string;
  cx: number;
  cy: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  depth: number;
};

type QuickAskResponse = {
  answer?: string;
  cached?: boolean;
  detail?: string;
  resident?: { slug: string; name: string };
  free?: { remainingToday: number; questionsPerDay: number };
};

const FILTER_OPTIONS: ReadonlyArray<{ id: DistrictFilter; label: string }> = [
  { id: "all", label: "All Cyber Nodes" },
  { id: "residents", label: "Agents + MCPs" },
  { id: "mcp", label: "MCP Tool Servers" },
  { id: "apps", label: "Studios" },
];

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const num = Number.parseInt(full, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export type DistrictHeroHud = {
  residentsLive?: number | null;
  mcpCount?: number | null;
  walletsCents?: number | null;
  treasuryCents?: number | null;
  questionsAnswered?: number | null;
  mppReady?: boolean;
  walletCard?: ReactNode;
};

export function District3D({
  residents,
  expanded = false,
  heroHud,
  onToggleExpanded,
  onSelectResident,
  onSelectChain,
}: {
  residents: readonly AskTarget[];
  expanded?: boolean;
  heroHud?: DistrictHeroHud;
  onToggleExpanded?: () => void;
  onSelectResident?: (slug: string) => void;
  onSelectChain?: (
    chainId: ChainId,
    preferredResidentSlugs?: readonly string[],
    customPrompt?: string,
  ) => void;
}) {
  const nodes = useMemo(() => buildDistrictNodes(residents), [residents]);
  const [filter, setFilter] = useState<DistrictFilter>("all");
  const [interactionMode, setInteractionMode] = useState<"inspect" | "chain">("inspect");
  const [autoOrbit, setAutoOrbit] = useState<boolean>(true);
  const [zoom, setZoom] = useState<number>(1.08);
  const [selectedId, setSelectedId] = useState<string>(() =>
    residents[0] ? `res-${residents[0].slug}` : "studio-3dj",
  );
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [engineMode, setEngineMode] = useState<"webgl" | "blueprint">("webgl");
  const [clientMounted, setClientMounted] = useState<boolean>(false);
  const [webglSupported, setWebglSupported] = useState<boolean>(true);

  useEffect(() => {
    setClientMounted(true);
    if (!canAttemptWebGL2()) {
      setWebglSupported(false);
    }
  }, []);

  const webglActive = clientMounted && webglSupported && engineMode === "webgl";

  // 3D Chain Builder state: up to 2 resident slugs + 1 target studio node id
  const [chainResidentSlugs, setChainResidentSlugs] = useState<string[]>([]);
  const [chainStudioNodeId, setChainStudioNodeId] = useState<string>("studio-3dj");

  // Inline Quick Ask state right inside the 3D Stage dock
  const [quickPrompt, setQuickPrompt] = useState<string>("");
  const [quickAsking, setQuickAsking] = useState<boolean>(false);
  const [quickResult, setQuickResult] = useState<{
    slug: string;
    residentName: string;
    answer: string;
    meta?: string;
  } | null>(null);
  const [quickError, setQuickError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hitsRef = useRef<ProjectedHit[]>([]);
  const isPointerInsideRef = useRef<boolean>(false);
  const rotationRef = useRef({ yaw: 0.58, pitch: 0.5 });
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;

  const dragRef = useRef<{ active: boolean; startX: number; startY: number; moved: boolean }>({
    active: false,
    startX: 0,
    startY: 0,
    moved: false,
  });

  const filteredNodes = useMemo(() => filterDistrictNodes(nodes, filter), [filter, nodes]);

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === (hoveredId ?? selectedId)) ?? nodes[0]!,
    [hoveredId, nodes, selectedId],
  );

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) ?? nodes[0]!,
    [nodes, selectedId],
  );

  const selectedResidentTarget = useMemo(() => {
    if (selectedNode.nodeType !== "resident") return null;
    return (
      residents.find((r) => r.slug === selectedNode.slug) ?? {
        slug: selectedNode.slug,
        name: selectedNode.label,
        tagline: selectedNode.subtitle,
        kind: selectedNode.residentKind,
      }
    );
  }, [residents, selectedNode]);

  const starterChips = useMemo(
    () => (selectedResidentTarget ? startersFor(selectedResidentTarget) : []),
    [selectedResidentTarget],
  );

  const didAutoPickResidentRef = useRef(false);
  useEffect(() => {
    if (!didAutoPickResidentRef.current && residents.length > 0 && selectedId === "studio-3dj") {
      didAutoPickResidentRef.current = true;
      setSelectedId(`res-${residents[0]!.slug}`);
      return;
    }
    if (!nodes.some((n) => n.id === selectedId)) {
      const firstRes = nodes.find((n) => n.nodeType === "resident");
      setSelectedId(firstRes?.id ?? "studio-3dj");
    }
  }, [nodes, residents, selectedId]);

  useEffect(() => {
    if (selectedResidentTarget) {
      const starters = startersFor(selectedResidentTarget);
      setQuickPrompt(starters[0] ?? "What are you for, in two crisp sentences?");
      setQuickError(null);
    }
  }, [selectedResidentTarget]);

  const toggleNodeIn3DChain = (node: DistrictNode) => {
    if (node.nodeType === "studio") {
      setChainStudioNodeId(node.id);
      return;
    }
    if (node.nodeType === "resident") {
      setChainResidentSlugs((prev) => {
        if (prev.includes(node.slug)) {
          return prev.filter((s) => s !== node.slug);
        }
        if (prev.length >= 2) {
          return [prev[1]!, node.slug];
        }
        return [...prev, node.slug];
      });
    }
  };

  const handleTowerPick = (nodeId: string) => {
    setSelectedId(nodeId);
    const picked = nodes.find((n) => n.id === nodeId);
    if (!picked) return;
    if (picked.nodeType === "resident") {
      onSelectResident?.(picked.slug);
    }
    if (interactionMode === "chain") {
      toggleNodeIn3DChain(picked);
    }
  };

  const runInlineQuickAsk = async (overrideQuestion?: string) => {
    if (!selectedResidentTarget || quickAsking) return;
    const cleanQ = (overrideQuestion ?? quickPrompt).trim();
    if (!cleanQ) return;
    setQuickPrompt(cleanQ);
    setQuickAsking(true);
    setQuickError(null);
    try {
      const res = await fetch(`/api/mpp/ask/${encodeURIComponent(selectedResidentTarget.slug)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: cleanQ }),
      });
      const body = (await res.json().catch(() => null)) as QuickAskResponse | null;
      if (!res.ok || !body?.answer) {
        setQuickError(
          body?.detail ?? `${selectedResidentTarget.name} could not answer right now. Try another beacon or starter.`,
        );
        return;
      }
      const meta = body.free
        ? `${body.free.remainingToday}/${body.free.questionsPerDay} free asks left today${body.cached ? " · instant cache" : ""}`
        : body.cached
          ? "Instant cached reply"
          : undefined;
      setQuickResult({
        slug: selectedResidentTarget.slug,
        residentName: body.resident?.name ?? selectedResidentTarget.name,
        answer: body.answer,
        meta,
      });
    } catch {
      setQuickError("Network hiccup reaching this resident tower. Try again in a moment.");
    } finally {
      setQuickAsking(false);
    }
  };

  const chosenChainNodes = useMemo(() => {
    const seq: DistrictNode[] = [];
    for (const slug of chainResidentSlugs) {
      const found = nodes.find((n) => n.nodeType === "resident" && n.slug === slug);
      if (found) seq.push(found);
    }
    const studioNode = nodes.find((n) => n.id === chainStudioNodeId && n.nodeType === "studio");
    if (studioNode) seq.push(studioNode);
    return seq;
  }, [chainResidentSlugs, chainStudioNodeId, nodes]);

  useEffect(() => {
    if (webglActive) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frameId = 0;
    let lastTime = performance.now();

    const project = (
      wx: number,
      wy: number,
      wz: number,
      width: number,
      height: number,
      yaw: number,
      pitch: number,
      zoomFactor: number,
    ) => {
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const rx = wx * cosY - wz * sinY;
      const rz = wx * sinY + wz * cosY;

      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      const cy = wy * cosP - rz * sinP;
      const cz = wy * sinP + rz * cosP + 11.4 / Math.max(0.72, Math.min(1.65, zoomFactor));

      const fov = Math.min(width, height) * 0.96;
      const scale = fov / Math.max(2.4, cz);
      return {
        sx: width * 0.5 + rx * scale,
        sy: height * 0.62 - cy * scale,
        cz,
        scale,
      };
    };

    const drawFrame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      // Pause auto-orbit whenever pointer is inside canvas, dragging, or autoOrbit is toggled off!
      if (!reduceMotion && autoOrbit && !isPointerInsideRef.current && !dragRef.current.active) {
        rotationRef.current.yaw += dt * 0.085;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(280, Math.floor(rect.width));
      const height = Math.max(260, Math.floor(rect.height));
      if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
        canvas.width = width * dpr;
        canvas.height = height * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Deep Cyber Matrix night sky backdrop
      const sky = ctx.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, "#020812");
      sky.addColorStop(0.58, "#071828");
      sky.addColorStop(1, "#030a14");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, width, height);

      // Horizon atmospheric cyber glow (cyan + matrix emerald + warm sanctuary core)
      const glow = ctx.createRadialGradient(width * 0.5, height * 0.56, 12, width * 0.5, height * 0.56, width * 0.62);
      glow.addColorStop(0, "rgba(48, 216, 236, 0.24)");
      glow.addColorStop(0.42, "rgba(0, 245, 160, 0.09)");
      glow.addColorStop(0.72, "rgba(255, 195, 103, 0.06)");
      glow.addColorStop(1, "rgba(3, 10, 20, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      const { yaw, pitch } = rotationRef.current;
      const zf = zoomRef.current;

      // Ground perspective grid (-5..5) + cyber pulse ring around Sanctuary Core
      ctx.lineWidth = 1;
      for (let g = -5; g <= 5; g += 1) {
        const a = project(g, 0, -5, width, height, yaw, pitch, zf);
        const b = project(g, 0, 5, width, height, yaw, pitch, zf);
        ctx.strokeStyle = g === 0 ? "rgba(48, 216, 236, 0.42)" : "rgba(24, 118, 148, 0.24)";
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();

        const c = project(-5, 0, g, width, height, yaw, pitch, zf);
        const d = project(5, 0, g, width, height, yaw, pitch, zf);
        ctx.beginPath();
        ctx.moveTo(c.sx, c.sy);
        ctx.lineTo(d.sx, d.sy);
        ctx.stroke();
      }

      if (!reduceMotion) {
        const pulseR = 0.8 + ((now * 0.00055) % 1) * 3.4;
        ctx.strokeStyle = `rgba(0, 245, 160, ${(1 - (pulseR - 0.8) / 3.4) * 0.35})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        for (let seg = 0; seg <= 28; seg++) {
          const ang = (seg / 28) * Math.PI * 2;
          const pt = project(Math.cos(ang) * pulseR, 0.03, Math.sin(ang) * pulseR, width, height, yaw, pitch, zf);
          if (seg === 0) ctx.moveTo(pt.sx, pt.sy);
          else ctx.lineTo(pt.sx, pt.sy);
        }
        ctx.stroke();
      }

      // Ground node-link conduits from Sanctuary Core (0,0) to towers
      const centerBase = project(0, 0.06, 0, width, height, yaw, pitch, zf);
      const tNorm = (now * 0.00045) % 1;
      for (let i = 1; i < nodes.length; i++) {
        const n = nodes[i]!;
        const visibleInFilter = matchesDistrictFilter(n, filter);
        const targetBase = project(n.x, 0.06, n.z, width, height, yaw, pitch, zf);
        const isFocus = n.id === selectedId || n.id === hoveredId;
        ctx.strokeStyle = hexToRgba(
          n.color,
          !visibleInFilter ? 0.08 : isFocus ? 0.85 : n.nodeType === "studio" ? 0.42 : 0.26,
        );
        ctx.lineWidth = isFocus ? 2.2 : 1;
        ctx.beginPath();
        ctx.moveTo(centerBase.sx, centerBase.sy);
        ctx.lineTo(targetBase.sx, targetBase.sy);
        ctx.stroke();

        if (!reduceMotion && visibleInFilter && (isFocus || n.nodeType === "studio" || i % 2 === 0)) {
          const frac = (tNorm + i * 0.17) % 1;
          const px = centerBase.sx + (targetBase.sx - centerBase.sx) * frac;
          const py = centerBase.sy + (targetBase.sy - centerBase.sy) * frac;
          ctx.fillStyle = n.color;
          ctx.fillRect(px - 2, py - 2, 4, 4);
        }
      }

      // Depth-sort buildings back-to-front
      const sorted = nodes
        .map((node) => {
          const center = project(node.x, node.h * 0.5, node.z, width, height, yaw, pitch, zf);
          return { node, depth: center.cz };
        })
        .sort((a, b) => b.depth - a.depth);

      const nextHits: ProjectedHit[] = [];
      const spireCoords = new Map<string, { sx: number; sy: number; color: string }>();

      for (const { node } of sorted) {
        const matchesFilter = matchesDistrictFilter(node, filter);
        const dimFactor = matchesFilter ? 1 : 0.22;
        const hw = node.w * 0.54;
        const hd = node.d * 0.54;
        const cornersBottom = [
          project(node.x - hw, 0, node.z - hd, width, height, yaw, pitch, zf),
          project(node.x + hw, 0, node.z - hd, width, height, yaw, pitch, zf),
          project(node.x + hw, 0, node.z + hd, width, height, yaw, pitch, zf),
          project(node.x - hw, 0, node.z + hd, width, height, yaw, pitch, zf),
        ];
        const cornersTop = [
          project(node.x - hw, node.h, node.z - hd, width, height, yaw, pitch, zf),
          project(node.x + hw, node.h, node.z - hd, width, height, yaw, pitch, zf),
          project(node.x + hw, node.h, node.z + hd, width, height, yaw, pitch, zf),
          project(node.x - hw, node.h, node.z + hd, width, height, yaw, pitch, zf),
        ];

        const isSelected = node.id === selectedId;
        const isHovered = node.id === hoveredId;
        const inChain =
          (node.nodeType === "resident" && chainResidentSlugs.includes(node.slug)) ||
          (interactionMode === "chain" && node.id === chainStudioNodeId);
        const active = isSelected || isHovered || inChain;

        // Ground selection pad glow when hovered / selected / wired
        if (active) {
          const pad = 1.38;
          const g0 = project(node.x - hw * pad, 0.02, node.z - hd * pad, width, height, yaw, pitch, zf);
          const g1 = project(node.x + hw * pad, 0.02, node.z - hd * pad, width, height, yaw, pitch, zf);
          const g2 = project(node.x + hw * pad, 0.02, node.z + hd * pad, width, height, yaw, pitch, zf);
          const g3 = project(node.x - hw * pad, 0.02, node.z + hd * pad, width, height, yaw, pitch, zf);
          ctx.beginPath();
          ctx.moveTo(g0.sx, g0.sy);
          ctx.lineTo(g1.sx, g1.sy);
          ctx.lineTo(g2.sx, g2.sy);
          ctx.lineTo(g3.sx, g3.sy);
          ctx.closePath();
          ctx.fillStyle = hexToRgba(node.color, 0.18);
          ctx.fill();
          ctx.strokeStyle = hexToRgba(node.color, 0.92);
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }

        const faces = [
          { idx: [0, 1], shade: 0.25 },
          { idx: [1, 2], shade: 0.19 },
          { idx: [2, 3], shade: 0.31 },
          { idx: [3, 0], shade: 0.16 },
        ]
          .map((f) => {
            const [i0, i1] = f.idx as [number, number];
            const midZ = (cornersBottom[i0]!.cz + cornersBottom[i1]!.cz) * 0.5;
            return { ...f, i0, i1, midZ };
          })
          .sort((a, b) => b.midZ - a.midZ);

        for (const f of faces) {
          const b0 = cornersBottom[f.i0]!;
          const b1 = cornersBottom[f.i1]!;
          const t1 = cornersTop[f.i1]!;
          const t0 = cornersTop[f.i0]!;
          ctx.beginPath();
          ctx.moveTo(b0.sx, b0.sy);
          ctx.lineTo(b1.sx, b1.sy);
          ctx.lineTo(t1.sx, t1.sy);
          ctx.lineTo(t0.sx, t0.sy);
          ctx.closePath();
          ctx.fillStyle = active
            ? hexToRgba(node.color, (f.shade + 0.18) * dimFactor)
            : hexToRgba(node.color, f.shade * 0.78 * dimFactor);
          ctx.fill();
          ctx.strokeStyle = hexToRgba(node.color, (active ? 0.98 : 0.55) * dimFactor);
          ctx.lineWidth = active ? 1.8 : 1.05;
          ctx.stroke();

          // Cyber window light bands up the front-facing walls
          if (matchesFilter) {
            ctx.strokeStyle = hexToRgba(node.color, active ? 0.55 : 0.25);
            ctx.lineWidth = 1;
            for (const frac of [0.28, 0.54, 0.78]) {
              const lx0 = b0.sx + (t0.sx - b0.sx) * frac;
              const ly0 = b0.sy + (t0.sy - b0.sy) * frac;
              const lx1 = b1.sx + (t1.sx - b1.sx) * frac;
              const ly1 = b1.sy + (t1.sy - b1.sy) * frac;
              ctx.beginPath();
              ctx.moveTo(lx0, ly0);
              ctx.lineTo(lx1, ly1);
              ctx.stroke();
            }
          }
        }

        // Roof cap
        ctx.beginPath();
        ctx.moveTo(cornersTop[0]!.sx, cornersTop[0]!.sy);
        ctx.lineTo(cornersTop[1]!.sx, cornersTop[1]!.sy);
        ctx.lineTo(cornersTop[2]!.sx, cornersTop[2]!.sy);
        ctx.lineTo(cornersTop[3]!.sx, cornersTop[3]!.sy);
        ctx.closePath();
        ctx.fillStyle = hexToRgba(node.color, (active ? 0.68 : 0.36) * dimFactor);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(node.color, (active ? 1 : 0.72) * dimFactor);
        ctx.stroke();

        // Spire + beacon tip
        const roofCenter = project(node.x, node.h, node.z, width, height, yaw, pitch, zf);
        const spireTip = project(
          node.x,
          node.h + (node.nodeType === "studio" ? 0.72 : 0.48),
          node.z,
          width,
          height,
          yaw,
          pitch,
          zf,
        );
        spireCoords.set(node.id, { sx: spireTip.sx, sy: spireTip.sy, color: node.color });

        ctx.strokeStyle = hexToRgba(node.color, dimFactor);
        ctx.lineWidth = active ? 2.2 : 1.3;
        ctx.beginPath();
        ctx.moveTo(roofCenter.sx, roofCenter.sy);
        ctx.lineTo(spireTip.sx, spireTip.sy);
        ctx.stroke();

        ctx.fillStyle = hexToRgba(node.color, dimFactor);
        const dotSize = active ? 7 : node.nodeType === "studio" ? 5.5 : 4;
        ctx.fillRect(spireTip.sx - dotSize * 0.5, spireTip.sy - dotSize * 0.5, dotSize, dotSize);

        // Show floating tags on active/hovered/wired nodes, sanctuary/studios, or primary ring towers (keeps dense 27-tower cyber skylines crisp and readable!)
        const primaryLabel =
          active ||
          node.nodeType !== "resident" ||
          filter !== "all" ||
          Math.hypot(node.x, node.z) <= 2.8;
        let labelBounds: { lx: number; ly: number; lw: number; lh: number } | null = null;
        if ((matchesFilter && primaryLabel) || active) {
          const chainBadgeIdx =
            node.nodeType === "resident" ? chainResidentSlugs.indexOf(node.slug) : -1;
          const prefix =
            chainBadgeIdx >= 0
              ? `[${chainBadgeIdx + 1}] `
              : node.nodeType === "studio"
                ? "◆ "
                : node.nodeType === "resident" && node.residentKind === "mcp"
                  ? "⚙ "
                  : "";
          const priceSuffix =
            active && node.nodeType === "resident" && typeof node.hirePriceCents === "number"
              ? ` · ${node.hirePriceCents}c`
              : "";
          const fontPx = active ? 11 : 10;
          ctx.font = `${active ? "bold " : ""}${fontPx}px Consolas, SFMono-Regular, monospace`;
          const label = `${prefix}${node.shortLabel}${priceSuffix}`;
          const textW = ctx.measureText(label).width;
          const lw = textW + 12;
          const lh = active ? 18 : 16;
          const lx = spireTip.sx - lw * 0.5;
          const ly = spireTip.sy - lh - 6;
          labelBounds = { lx, ly, lw, lh };

          ctx.fillStyle = isSelected
            ? "rgba(8, 29, 42, 0.97)"
            : isHovered
              ? "rgba(10, 34, 49, 0.96)"
              : "rgba(5, 14, 23, 0.86)";
          ctx.fillRect(lx, ly, lw, lh);
          ctx.strokeStyle = isSelected || isHovered ? "#ffffff" : hexToRgba(node.color, active ? 0.95 : 0.6);
          ctx.lineWidth = isSelected || isHovered ? 1.5 : 1;
          ctx.strokeRect(lx, ly, lw, lh);
          ctx.fillStyle = active ? "#ffffff" : node.color;
          ctx.fillText(label, lx + 6, ly + lh - 4.5);
        }

        const allPts = [...cornersBottom, ...cornersTop, spireTip];
        const xs = allPts.map((p) => p.sx);
        const ys = allPts.map((p) => p.sy);
        const minX = Math.min(...xs, labelBounds ? labelBounds.lx : Infinity) - 12;
        const maxX = Math.max(...xs, labelBounds ? labelBounds.lx + labelBounds.lw : -Infinity) + 12;
        const minY = Math.min(...ys, labelBounds ? labelBounds.ly : Infinity) - 10;
        const maxY = Math.max(...ys) + 10;

        // Corner target reticle on hovered / selected tower
        if (isSelected || isHovered) {
          const rx0 = Math.min(...xs) - 8;
          const rx1 = Math.max(...xs) + 8;
          const ry0 = spireTip.sy - 6;
          const ry1 = Math.max(...ys) + 6;
          const arm = 7;
          ctx.strokeStyle = isHovered ? "#ffffff" : node.color;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          // Top-left
          ctx.moveTo(rx0, ry0 + arm);
          ctx.lineTo(rx0, ry0);
          ctx.lineTo(rx0 + arm, ry0);
          // Top-right
          ctx.moveTo(rx1 - arm, ry0);
          ctx.lineTo(rx1, ry0);
          ctx.lineTo(rx1, ry0 + arm);
          // Bottom-left
          ctx.moveTo(rx0, ry1 - arm);
          ctx.lineTo(rx0, ry1);
          ctx.lineTo(rx0 + arm, ry1);
          // Bottom-right
          ctx.moveTo(rx1 - arm, ry1);
          ctx.lineTo(rx1, ry1);
          ctx.lineTo(rx1, ry1 - arm);
          ctx.stroke();
        }

        if (matchesFilter) {
          nextHits.push({
            id: node.id,
            cx: (minX + maxX) * 0.5,
            cy: (minY + maxY) * 0.5,
            minX,
            maxX,
            minY,
            maxY,
            depth: roofCenter.cz,
          });
        }
      }

      // Live Agent -> MCP Micro-Wallet Tool Conduits (shows the autonomous economy in 3D!)
      for (const n of nodes) {
        if (n.nodeType !== "resident" || !n.linkedMcpSlug) continue;
        const pAgent = spireCoords.get(n.id);
        const pMcp = spireCoords.get(`res-${n.linkedMcpSlug}`);
        if (!pAgent || !pMcp) continue;
        const highlighted = selectedId === n.id || selectedId === `res-${n.linkedMcpSlug}` || hoveredId === n.id || hoveredId === `res-${n.linkedMcpSlug}`;
        const midX = (pAgent.sx + pMcp.sx) * 0.5;
        const midY = Math.min(pAgent.sy, pMcp.sy) - 26;
        ctx.save();
        ctx.strokeStyle = highlighted ? "rgba(0, 245, 160, 0.9)" : "rgba(0, 245, 160, 0.32)";
        ctx.lineWidth = highlighted ? 2 : 1.1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(pAgent.sx, pAgent.sy);
        ctx.quadraticCurveTo(midX, midY, pMcp.sx, pMcp.sy);
        ctx.stroke();
        ctx.setLineDash([]);
        if (!reduceMotion) {
          const t = ((now * 0.00065) + n.x * 0.15 + 1) % 1;
          const omt = 1 - t;
          const bx = omt * omt * pAgent.sx + 2 * omt * t * midX + t * t * pMcp.sx;
          const by = omt * omt * pAgent.sy + 2 * omt * t * midY + t * t * pMcp.sy;
          ctx.fillStyle = "#00f5a0";
          ctx.fillRect(bx - 2, by - 2, 4, 4);
        }
        ctx.restore();
      }

      // Overhead 3D Energy Arcs connecting the user's wired chain towers!
      if (chosenChainNodes.length >= 2 && (interactionMode === "chain" || chainResidentSlugs.length > 0)) {
        for (let i = 0; i < chosenChainNodes.length - 1; i++) {
          const fromNode = chosenChainNodes[i]!;
          const toNode = chosenChainNodes[i + 1]!;
          const p0 = spireCoords.get(fromNode.id);
          const p1 = spireCoords.get(toNode.id);
          if (!p0 || !p1) continue;
          const midX = (p0.sx + p1.sx) * 0.5;
          const midY = Math.min(p0.sy, p1.sy) - 42;

          ctx.save();
          ctx.strokeStyle = "#ffc367";
          ctx.lineWidth = 2.6;
          ctx.shadowColor = "rgba(255, 195, 103, 0.7)";
          ctx.shadowBlur = 8;
          ctx.beginPath();
          ctx.moveTo(p0.sx, p0.sy);
          ctx.quadraticCurveTo(midX, midY, p1.sx, p1.sy);
          ctx.stroke();

          if (!reduceMotion) {
            const t = ((now * 0.0009) + i * 0.35) % 1;
            const omt = 1 - t;
            const bx = omt * omt * p0.sx + 2 * omt * t * midX + t * t * p1.sx;
            const by = omt * omt * p0.sy + 2 * omt * t * midY + t * t * p1.sy;
            ctx.fillStyle = "#ffffff";
            ctx.beginPath();
            ctx.arc(bx, by, 4, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }

      hitsRef.current = nextHits.sort((a, b) => a.depth - b.depth);

      if (!reduceMotion) {
        frameId = window.requestAnimationFrame(drawFrame);
      }
    };

    frameId = window.requestAnimationFrame(drawFrame);
    const onResize = () => {
      if (reduceMotion) drawFrame(performance.now());
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", onResize);
    };
  }, [
    autoOrbit,
    chainResidentSlugs,
    chainStudioNodeId,
    chosenChainNodes,
    expanded,
    filter,
    hoveredId,
    interactionMode,
    nodes,
    selectedId,
    webglActive,
    zoom,
  ]);

  const hitAt = (clientX: number, clientY: number): string | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const matches = hitsRef.current.filter(
      (h) => x >= h.minX && x <= h.maxX && y >= h.minY && y <= h.maxY,
    );
    if (matches.length === 0) return null;
    if (matches.length === 1) return matches[0]!.id;
    // Pick closest center among overlapping bounding boxes so tight clusters feel dead-accurate
    matches.sort((a, b) => {
      const da = Math.hypot(x - a.cx, y - a.cy);
      const db = Math.hypot(x - b.cx, y - b.cy);
      return da - db;
    });
    return matches[0]!.id;
  };

  const adjustZoom = (delta: number) => {
    setZoom((prev) => Math.max(0.78, Math.min(1.55, Number((prev + delta).toFixed(2)))));
  };

  const resetCamera = () => {
    rotationRef.current = { yaw: 0.58, pitch: 0.5 };
    setZoom(1.08);
  };

  const activeStudioNode = useMemo(() => {
    const found = nodes.find((n) => n.id === chainStudioNodeId && n.nodeType === "studio");
    return found && found.nodeType === "studio" ? found : null;
  }, [chainStudioNodeId, nodes]);

  return (
    <div className="cyber-stage-frame relative min-w-0 max-w-full overflow-hidden border border-[#1f3b4d] bg-[#040a13] text-[#eff5f9]">
      {/* Top 3D Stage Filter & Mode Bar */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-[#193242] bg-[#06111d]/95 px-3.5 py-2.5 font-mono text-[11px] backdrop-blur-md">
        <div className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto [&>*]:shrink-0" role="group" aria-label="Filter 3D towers">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setFilter(opt.id)}
              aria-pressed={filter === opt.id}
              className={cn(
                "min-h-8 border px-2.5 py-1 uppercase tracking-wider transition-colors cursor-pointer",
                filter === opt.id
                  ? "border-[#30d8ec] bg-[#30d8ec] font-semibold text-[#031018]"
                  : "border-[#1d3545] bg-[#040d17] text-[#9bb0be] hover:border-[#30d8ec]/60 hover:text-white",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {webglSupported && (
            <div className="inline-flex border border-[#1d3545] bg-[#040d17]" role="group" aria-label="3D renderer engine">
              <button
                type="button"
                onClick={() => setEngineMode("webgl")}
                aria-pressed={engineMode === "webgl"}
                className={cn(
                  "inline-flex min-h-8 items-center gap-1 px-2.5 py-1 uppercase tracking-wider cursor-pointer",
                  engineMode === "webgl"
                    ? "bg-[#30d8ec]/20 font-semibold text-[#30d8ec]"
                    : "text-[#8ea5b4] hover:text-white",
                )}
                title="Volumetric Three.js WebGL Sanctuary"
              >
                <Box className="h-3 w-3" aria-hidden="true" />
                <span>WebGL 3D</span>
              </button>
              <button
                type="button"
                onClick={() => setEngineMode("blueprint")}
                aria-pressed={engineMode === "blueprint"}
                className={cn(
                  "inline-flex min-h-8 items-center gap-1 border-l border-[#1d3545] px-2.5 py-1 uppercase tracking-wider cursor-pointer",
                  engineMode === "blueprint"
                    ? "bg-[#30d8ec]/20 font-semibold text-[#30d8ec]"
                    : "text-[#8ea5b4] hover:text-white",
                )}
                title="2D Vector Blueprint Projection"
              >
                <Layers className="h-3 w-3" aria-hidden="true" />
                <span className="hidden sm:inline">Blueprint</span>
              </button>
            </div>
          )}

          <div className="inline-flex border border-[#1d3545] bg-[#040d17]" role="group" aria-label="3D click mode">
            <button
              type="button"
              onClick={() => setInteractionMode("inspect")}
              aria-pressed={interactionMode === "inspect"}
              className={cn(
                "min-h-8 px-2.5 py-1 uppercase tracking-wider cursor-pointer",
                interactionMode === "inspect"
                  ? "bg-[#30d8ec]/20 font-semibold text-[#30d8ec]"
                  : "text-[#9caeba] hover:text-white",
              )}
            >
              Inspect &amp; Ask
            </button>
            <button
              type="button"
              onClick={() => setInteractionMode("chain")}
              aria-pressed={interactionMode === "chain"}
              className={cn(
                "inline-flex min-h-8 items-center gap-1 border-l border-[#1d3545] px-2.5 py-1 uppercase tracking-wider cursor-pointer",
                interactionMode === "chain"
                  ? "bg-[#ffc367] font-semibold text-[#05131c]"
                  : "text-[#ffc367] hover:bg-[#ffc367]/15",
              )}
            >
              <Workflow className="h-3 w-3" aria-hidden="true" />
              Wire Chain {chainResidentSlugs.length > 0 ? `(${chainResidentSlugs.length})` : ""}
            </button>
          </div>

          {onToggleExpanded && (
            <button
              type="button"
              onClick={onToggleExpanded}
              aria-pressed={expanded}
              className="inline-flex min-h-8 items-center gap-1 border border-[#30d8ec]/50 bg-[#30d8ec]/12 px-2.5 py-1 uppercase tracking-wider text-[#30d8ec] hover:bg-[#30d8ec] hover:text-[#041019] cursor-pointer"
              title={expanded ? "Switch to compact stage height" : "Expand 3D Sanctuary stage"}
            >
              {expanded ? <Minimize2 className="h-3 w-3" aria-hidden="true" /> : <Maximize2 className="h-3 w-3" aria-hidden="true" />}
              <span className="hidden sm:inline">{expanded ? "Compact" : "Wide 3D"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Volumetric 3D Sanctuary Stage */}
      <div
        role="region"
        aria-label="Interactive 3D Sanctuary stage"
        className={cn(
          "relative w-full select-none transition-[height] duration-200",
          heroHud
            ? expanded
              ? "h-[430px] sm:h-[520px] lg:h-[660px]"
              : "h-[400px] sm:h-[490px] lg:h-[580px]"
            : expanded
              ? "h-[460px] sm:h-[540px] lg:h-[600px]"
              : "h-[400px] sm:h-[470px] lg:h-[510px]",
        )}
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="Interactive 3D Sanctuary map showing live resident towers and connected Neural Deep Agentic Studios"
          className={cn(
            "block h-full w-full touch-none",
            webglActive && "sr-only",
            hoveredId ? "cursor-pointer" : "cursor-grab active:cursor-grabbing",
          )}
          onPointerEnter={() => {
            isPointerInsideRef.current = true;
          }}
          onPointerDown={(e) => {
            isPointerInsideRef.current = true;
            dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, moved: false };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            isPointerInsideRef.current = true;
            if (dragRef.current.active) {
              const dx = e.clientX - dragRef.current.startX;
              const dy = e.clientY - dragRef.current.startY;
              if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragRef.current.moved = true;
              rotationRef.current.yaw += dx * 0.0075;
              rotationRef.current.pitch = Math.max(0.22, Math.min(0.95, rotationRef.current.pitch + dy * 0.005));
              dragRef.current.startX = e.clientX;
              dragRef.current.startY = e.clientY;
              return;
            }
            setHoveredId(hitAt(e.clientX, e.clientY));
          }}
          onPointerUp={(e) => {
            const wasMoved = dragRef.current.moved;
            dragRef.current.active = false;
            if (!wasMoved) {
              const hit = hitAt(e.clientX, e.clientY);
              if (hit) handleTowerPick(hit);
            }
          }}
          onPointerLeave={() => {
            isPointerInsideRef.current = false;
            dragRef.current.active = false;
            setHoveredId(null);
          }}
          onWheel={(e) => {
            if (!expanded) return;
            e.preventDefault();
            adjustZoom(e.deltaY < 0 ? 0.08 : -0.08);
          }}
        />

        {webglActive && (
          <SilentFallbackBoundary fallback={null} onError={() => setWebglSupported(false)}>
            <Suspense
              fallback={
                <div className="flex h-full w-full items-center justify-center bg-[#020610] font-mono text-xs uppercase tracking-widest text-[#30d8ec]">
                  Initializing 3D Cyberpunk Grid…
                </div>
              }
            >
              <SanctuaryWebGL
                nodes={nodes}
                filter={filter}
                selectedId={selectedId}
                hoveredId={hoveredId}
                autoOrbit={autoOrbit}
                zoom={zoom}
                expanded={expanded}
                chainResidentSlugs={chainResidentSlugs}
                chainStudioNodeId={chainStudioNodeId}
                interactionMode={interactionMode}
                onHoverNode={setHoveredId}
                onSelectNode={handleTowerPick}
                onAdjustZoom={adjustZoom}
                onWebGLUnavailable={() => setWebglSupported(false)}
              />
            </Suspense>
          </SilentFallbackBoundary>
        )}

        {/* Sketch-faithful Top-Center Neon Bracket Banner: [ NO AGENT LEFT IN THE DARK ] */}
        {heroHud && (
          <div className="pointer-events-none absolute inset-x-0 top-2.5 z-20 flex justify-center px-2.5 sm:top-3">
            <div className="relative flex items-center gap-2 bg-[#030a15]/82 px-3 py-1.5 backdrop-blur-md sm:gap-4 sm:px-7 sm:py-2.5">
              {/* Glowing left reticle bracket */}
              <span
                aria-hidden="true"
                className="h-5 w-2 border-b-2 border-l-2 border-t-2 border-[#30d8ec] shadow-[-3px_0_12px_rgba(48,216,236,0.55)] sm:h-7 sm:w-3"
              />
              <span className="cyber-neon-text display text-center text-[11px] font-bold uppercase tracking-[0.14em] text-[#4ce5f7] sm:text-base sm:tracking-[0.22em] lg:text-lg">
                NO AGENT LEFT IN THE DARK
              </span>
              {/* Glowing right reticle bracket */}
              <span
                aria-hidden="true"
                className="h-5 w-2 border-b-2 border-r-2 border-t-2 border-[#30d8ec] shadow-[3px_0_12px_rgba(48,216,236,0.55)] sm:h-7 sm:w-3"
              />
            </div>
          </div>
        )}

        {/* Top-left Status Hint (shown when heroHud is NOT occupying the left HUD rail) */}
        {!heroHud && (
          <div className="pointer-events-none absolute left-3 top-3 z-20 inline-flex max-w-[68%] items-center gap-1.5 border border-white/15 bg-[#040d17]/82 px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-[#c5d7e3] backdrop-blur-md">
            <Orbit className="h-3 w-3 shrink-0 text-[#30d8ec]" aria-hidden="true" />
            <span className="truncate">
              {interactionMode === "chain"
                ? "Chain Mode · Tap 1–2 towers + 1 Studio"
                : hoveredId
                  ? `${activeNode.label} · Click to inspect`
                  : "Drag to orbit · Click any 3D monolith"}
            </span>
          </div>
        )}

        {/* Sketch-faithful Left Floating Chamfered Cyber-Glass Telemetry Stack (Desktop lg+) */}
        {heroHud && (
          <div className="pointer-events-none absolute left-3.5 top-14 z-20 hidden w-[224px] flex-col gap-2.5 lg:flex">
            <div className="cyber-hud-overlay cyber-chamfer p-3 font-mono text-[11px]">
              <div className="flex items-center justify-between border-b border-[#30d8ec]/25 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#8bcbe0]">
                <span>Live Telemetry</span>
                <span className="h-1.5 w-1.5 rounded-full bg-[#00f5a0] animate-pulse" />
              </div>
              <dl className="mt-2 space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between">
                  <dt className="text-[#9cb5c6]">Active Agents</dt>
                  <dd className="stat-value font-bold text-[#00f5a0]">
                    {heroHud.residentsLive != null ? String(heroHud.residentsLive) : "—"}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-[#9cb5c6]">MCP Servers</dt>
                  <dd className="stat-value font-semibold text-white">
                    {heroHud.mcpCount != null ? String(heroHud.mcpCount) : "—"}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-[#9cb5c6]">Agent Wallets</dt>
                  <dd className="stat-value font-semibold text-[#ffc367]">
                    {heroHud.walletsCents != null ? euro(heroHud.walletsCents) : "—"}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-[#9cb5c6]">Calls Answered</dt>
                  <dd className="stat-value font-semibold text-[#30d8ec]">
                    {heroHud.questionsAnswered != null ? String(heroHud.questionsAnswered) : "—"}
                  </dd>
                </div>
              </dl>
              {/* Animated 16-bar emerald/cyan spectrum equalizer */}
              <div className="mt-2.5 flex h-5 items-end gap-[3px] border-t border-[#1e3d52]/70 pt-1.5" aria-hidden="true">
                {[55, 82, 42, 94, 65, 78, 50, 96, 68, 86, 48, 90, 62, 84, 72, 58].map((pct, i) => (
                  <span
                    key={i}
                    style={{
                      height: `${pct}%`,
                      animationDelay: `${(i % 6) * 160}ms`,
                    }}
                    className={cn(
                      "cyber-bar-anim flex-1",
                      i % 3 === 0 ? "bg-[#00f5a0]" : "bg-[#30d8ec]/85",
                    )}
                  />
                ))}
              </div>
            </div>

            <div className="cyber-hud-overlay cyber-chamfer p-3 font-mono text-[11px]">
              <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.14em] text-[#8bcbe0]">
                <span>Network Health</span>
                <Activity className="h-3.5 w-3.5 text-[#00f5a0]" aria-hidden="true" />
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <svg viewBox="0 0 110 24" className="h-5 w-24 shrink-0 text-[#00f5a0]" aria-hidden="true">
                  <path
                    d="M0 13 L22 13 L28 4 L34 21 L40 7 L46 16 L52 13 L74 13 L79 8 L84 17 L89 13 L110 13"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="font-bold text-[#00f5a0]">
                  {heroHud.mppReady ? "402 LIVE" : "ONLINE"}
                </span>
              </div>
              <div className="mt-2 flex items-center justify-between border-t border-[#1e3d52]/70 pt-1.5 text-[10px] text-[#9cb5c6]">
                <span>MICRO-RAIL</span>
                <span className="font-semibold text-[#ffc367]">1c · 5 FREE/DAY</span>
              </div>
            </div>
          </div>
        )}

        {/* Sketch-faithful Bottom-Left 3D Holographic Wallet Smart Card Overlay (Desktop lg+) */}
        {heroHud?.walletCard && (
          <div className="pointer-events-auto absolute bottom-3.5 left-3.5 z-20 hidden w-[292px] lg:block">
            {heroHud.walletCard}
          </div>
        )}

        {/* Sketch-faithful Bottom-Right Docked QUICK-ASK Cyber Terminal Overlay (Desktop lg+ when heroHud active) */}
        {heroHud && selectedResidentTarget && (
          <div className="cyber-hud-overlay cyber-reticle pointer-events-auto absolute bottom-3.5 left-[340px] right-3.5 z-20 hidden p-3.5 lg:block">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
              <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-[0.14em] text-[#30d8ec]">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>QUICK-ASK // {selectedResidentTarget.name}</span>
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {starterChips.slice(0, 2).map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={quickAsking}
                    onClick={() => void runInlineQuickAsk(chip)}
                    className="border border-[#24475b] bg-[#071827]/90 px-2 py-0.5 text-left font-sans text-[11px] text-[#cfe2ee] transition-colors hover:border-[#30d8ec] hover:text-white disabled:opacity-50 cursor-pointer"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>

            <form
              className="mt-2 flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void runInlineQuickAsk();
              }}
            >
              <label className="relative flex min-w-0 flex-1 items-center border border-[#285066] bg-[#04111d]/95 px-3 focus-within:border-[#30d8ec]">
                <span className="mr-2 font-mono text-sm font-bold text-[#30d8ec]" aria-hidden="true">&gt;</span>
                <span className="sr-only">Ask {selectedResidentTarget.name}</span>
                <input
                  type="text"
                  value={quickPrompt}
                  onChange={(e) => setQuickPrompt(e.target.value)}
                  maxLength={400}
                  placeholder={`Ask ${selectedResidentTarget.name} anything…`}
                  className="h-10 w-full bg-transparent font-sans text-base text-white placeholder:text-[#6f8b9d] focus:outline-none"
                />
              </label>
              <button
                type="submit"
                disabled={quickAsking || !quickPrompt.trim()}
                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 border border-[#30d8ec] bg-[#30d8ec]/20 px-4 font-mono text-xs font-bold uppercase tracking-wider text-[#4be6f8] shadow-[0_0_18px_-4px_rgba(48,216,236,0.55)] transition-colors hover:bg-[#30d8ec] hover:text-[#031018] disabled:opacity-50 cursor-pointer"
              >
                {quickAsking ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Asking…
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    Ask
                  </>
                )}
              </button>
            </form>

            {quickError && <p className="mt-1.5 font-mono text-xs text-[#fa856b]">{quickError}</p>}

            {quickResult && quickResult.slug === selectedResidentTarget.slug ? (
              <div className="mt-2 flex items-start gap-2 border-l-2 border-[#00f5a0] bg-[#051a24]/90 px-2.5 py-2 text-xs leading-relaxed text-[#eff5f9]">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#00f5a0]" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider text-[#00f5a0]">
                    <span>{quickResult.residentName} replied</span>
                    {quickResult.meta && <span className="text-[#9cb5c6]">{quickResult.meta}</span>}
                  </div>
                  <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap">{quickResult.answer}</p>
                </div>
              </div>
            ) : (
              <p className="mt-1.5 flex items-center gap-1.5 font-mono text-[10px] text-[#9cb5c6]">
                <CheckCircle2 className="h-3 w-3 text-[#00f5a0]" aria-hidden="true" />
                <span>
                  {residents.length} live nodes ready · Selected:{" "}
                  <strong className="text-white">{selectedResidentTarget.name}</strong> (5 free/day · 1c micro-wallet)
                </span>
              </p>
            )}
          </div>
        )}

        {/* Camera Controls (bottom-right on <sm mobile so top banner breathes; top-right on sm+) */}
        <div
          className={cn(
            "absolute right-3 z-20 flex items-center gap-1 font-mono text-[10px]",
            heroHud ? "bottom-3 sm:bottom-auto sm:top-3" : "top-3",
          )}
        >
          <button
            type="button"
            onClick={() => setAutoOrbit((v) => !v)}
            aria-pressed={autoOrbit}
            className="inline-flex min-h-8 items-center gap-1 border border-white/15 bg-[#040d17]/82 px-2.5 py-1 uppercase tracking-wider text-[#c5d7e3] backdrop-blur-md hover:border-[#30d8ec] hover:text-white cursor-pointer"
            title={autoOrbit ? "Pause idle camera orbit" : "Resume idle camera orbit"}
          >
            {autoOrbit ? <Pause className="h-3 w-3 text-[#30d8ec]" /> : <Play className="h-3 w-3 text-[#ffc367]" />}
            <span className="hidden sm:inline">{autoOrbit ? "Orbit" : "Paused"}</span>
          </button>
          <button
            type="button"
            onClick={() => adjustZoom(0.14)}
            className="inline-flex h-8 w-8 items-center justify-center border border-white/15 bg-[#040d17]/82 text-[#eff5f9] backdrop-blur-md hover:border-[#30d8ec] hover:text-[#30d8ec] cursor-pointer"
            aria-label="Zoom in 3D district"
            title="Zoom in"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => adjustZoom(-0.14)}
            className="inline-flex h-8 w-8 items-center justify-center border border-white/15 bg-[#040d17]/82 text-[#eff5f9] backdrop-blur-md hover:border-[#30d8ec] hover:text-[#30d8ec] cursor-pointer"
            aria-label="Zoom out 3D district"
            title="Zoom out"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={resetCamera}
            className="inline-flex h-8 w-8 items-center justify-center border border-white/15 bg-[#040d17]/82 text-[#eff5f9] backdrop-blur-md hover:border-[#30d8ec] hover:text-[#30d8ec] cursor-pointer"
            aria-label="Reset 3D camera view"
            title="Reset view"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Interactive Selection & Holographic Quick-Ask Dock */}
      <div className="border-t border-[#193242] bg-gradient-to-b from-[#061320] to-[#040c15] p-4 sm:p-5">
        {/* If Wire Chain mode is active OR user has wired towers, show the Live 3D Chain Tray */}
        {(interactionMode === "chain" || chainResidentSlugs.length > 0) && (
          <div className="mb-3 border border-[#ffc367]/45 bg-[#0d2030] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
              <span className="font-semibold uppercase tracking-wider text-[#ffc367]">
                3D Skyway Chain · Click towers above to wire steps
              </span>
              {chainResidentSlugs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setChainResidentSlugs([])}
                  className="text-[10px] uppercase tracking-wider text-[#9caeba] hover:text-white"
                >
                  Clear steps
                </button>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-xs">
              {chainResidentSlugs.length === 0 ? (
                <span className="border border-dashed border-[#385366] px-2.5 py-1 text-[11px] text-[#9caeba]">
                  1. Tap any Resident tower in 3D…
                </span>
              ) : (
                chainResidentSlugs.map((slug, idx) => {
                  const resNode = nodes.find((n) => n.nodeType === "resident" && n.slug === slug);
                  return (
                    <span
                      key={slug}
                      className="inline-flex items-center gap-1.5 border border-[#30d8ec]/60 bg-[#30d8ec]/15 px-2.5 py-1 text-[11px] text-white"
                    >
                      <strong className="text-[#30d8ec]">#{idx + 1}</strong> {resNode?.shortLabel ?? slug}
                      <button
                        type="button"
                        onClick={() => setChainResidentSlugs((prev) => prev.filter((s) => s !== slug))}
                        aria-label={`Remove ${resNode?.label ?? slug} from chain`}
                        className="text-[#9caeba] hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  );
                })
              )}

              <span className="text-[#ffc367]" aria-hidden="true">→</span>

              {activeStudioNode && (
                <span className="inline-flex items-center gap-1 border border-[#ffc367]/60 bg-[#ffc367]/15 px-2.5 py-1 text-[11px] font-semibold text-[#ffc367]">
                  ◆ {activeStudioNode.shortLabel}
                </span>
              )}

              <button
                type="button"
                onClick={() => {
                  const targetChain = activeStudioNode?.chainId ?? "cad-to-3dj";
                  onSelectChain?.(targetChain, chainResidentSlugs);
                }}
                className="ml-auto inline-flex min-h-9 items-center gap-1.5 bg-[#ffc367] px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-[#05131c] hover:opacity-90"
              >
                Load chosen chain in Workbench <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Currently Selected Beacon Details + Instant Quick Ask / Studio Actions */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider">
              <span
                className="inline-block h-2.5 w-2.5 shrink-0"
                style={{ backgroundColor: selectedNode.color }}
                aria-hidden="true"
              />
              <span className="text-[#30d8ec]">
                {selectedNode.nodeType === "studio"
                  ? "Connected Neural Deep App"
                  : selectedNode.nodeType === "resident"
                    ? selectedNode.residentKind === "mcp"
                      ? "Hosted MCP Tool Server"
                      : `Selected ${selectedNode.residentKind} Resident`
                    : "Sanctuary Core"}
              </span>
              {selectedNode.nodeType === "resident" && typeof selectedNode.hirePriceCents === "number" && (
                <span className="border border-[#00f5a0]/50 bg-[#00f5a0]/12 px-1.5 py-0.5 text-[10px] text-[#00f5a0]">
                  {selectedNode.hirePriceCents}c micro-call
                </span>
              )}
              {selectedNode.nodeType === "resident" && typeof selectedNode.walletCents === "number" && (
                <span className="border border-[#ffc367]/50 bg-[#ffc367]/15 px-1.5 py-0.5 text-[10px] text-[#ffc367]">
                  Wallet {euro(selectedNode.walletCents)}
                </span>
              )}
              {hoveredId && hoveredId !== selectedId && (
                <span className="border border-white/25 bg-white/10 px-1.5 py-0.5 text-[10px] text-white">
                  Pointing at: {activeNode.shortLabel}
                </span>
              )}
            </div>
            <p className="mt-1 font-mono text-sm font-semibold text-white">{selectedNode.label}</p>
            <p className="mt-0.5 text-xs text-[#9caeba]">{selectedNode.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
            {selectedNode.nodeType === "resident" && (
              <>
                <button
                  type="button"
                  onClick={() => toggleNodeIn3DChain(selectedNode)}
                  className={cn(
                    "inline-flex min-h-9 items-center gap-1 border px-2.5 py-1 uppercase tracking-wider",
                    chainResidentSlugs.includes(selectedNode.slug)
                      ? "border-[#ffc367] bg-[#ffc367] font-semibold text-[#05131c]"
                      : "border-[#ffc367]/50 bg-[#ffc367]/12 text-[#ffc367] hover:bg-[#ffc367] hover:text-[#05131c]",
                  )}
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  {chainResidentSlugs.includes(selectedNode.slug) ? "Wired in 3D" : "Wire to chain"}
                </button>
                <button
                  type="button"
                  onClick={() => onSelectChain?.("cad-to-3dj", [selectedNode.slug])}
                  className="inline-flex min-h-9 items-center gap-1 border border-[#29404e] px-2.5 py-1 uppercase tracking-wider text-[#eff1e9] hover:border-[#30d8ec]"
                >
                  Node Workbench <ArrowDown className="h-3 w-3" aria-hidden="true" />
                </button>
                <a
                  href={href(`/r/${selectedNode.slug}`)}
                  className="inline-flex min-h-9 items-center border border-[#29404e] px-2.5 py-1 uppercase tracking-wider text-[#b6c8d4] hover:border-white/50 hover:text-white"
                >
                  Résumé →
                </a>
              </>
            )}

            {selectedNode.nodeType === "studio" && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setChainStudioNodeId(selectedNode.id);
                    onSelectChain?.(selectedNode.chainId, chainResidentSlugs);
                  }}
                  className="inline-flex min-h-9 items-center gap-1 border border-[#29404e] px-3 py-1 uppercase tracking-wider text-[#eff1e9] hover:border-[#30d8ec]"
                >
                  Chain w/ nodes <ArrowDown className="h-3 w-3" aria-hidden="true" />
                </button>
                <a
                  href={selectedNode.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-9 items-center gap-1 border border-[#30d8ec] bg-[#30d8ec] px-3 py-1 font-semibold uppercase tracking-wider text-[#041019] hover:opacity-90"
                >
                  Open {selectedNode.shortLabel} <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </>
            )}

            {selectedNode.nodeType === "sanctuary" && (
              <button
                type="button"
                onClick={() => onSelectChain?.("cad-to-3dj", chainResidentSlugs)}
                className="inline-flex min-h-9 items-center gap-1 border border-[#ffc367]/60 bg-[#ffc367]/15 px-3 py-1 uppercase tracking-wider text-[#ffc367] hover:bg-[#ffc367] hover:text-[#05131c]"
              >
                Launch Node Workbench <ArrowDown className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Inline Free Quick-Ask Dock right inside the 3D Stage (hidden on lg+ when heroHud overlays it inside the 3D viewport) */}
        {selectedResidentTarget && (
          <div className={cn("mt-3 border border-[#203646] bg-[#06111c] p-3", heroHud && "lg:hidden")}>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
              <Sparkles className="h-3.5 w-3.5 text-[#30d8ec]" aria-hidden="true" />
              <span className="uppercase tracking-wider text-[#30d8ec]">
                Ask {selectedResidentTarget.name} right here — free:
              </span>
              {starterChips.slice(0, 2).map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={quickAsking}
                  onClick={() => void runInlineQuickAsk(chip)}
                  className="border border-[#243b4a] bg-[#091a29] px-2 py-0.5 text-left font-sans text-[11px] text-[#d6e3ec] hover:border-[#30d8ec] hover:text-white disabled:opacity-50"
                >
                  {chip}
                </button>
              ))}
            </div>

            <form
              className="mt-2 flex flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                void runInlineQuickAsk();
              }}
            >
              <label className="min-w-0 flex-1">
                <span className="sr-only">Ask {selectedResidentTarget.name}</span>
                <input
                  type="text"
                  value={quickPrompt}
                  onChange={(e) => setQuickPrompt(e.target.value)}
                  maxLength={400}
                  placeholder={`Ask ${selectedResidentTarget.name} anything…`}
                  className="h-10 w-full border border-[#29404e] bg-[#081724] px-3 font-sans text-base text-white placeholder:text-[#6e8595] focus:border-[#30d8ec] focus:outline-none"
                />
              </label>
              <button
                type="submit"
                disabled={quickAsking || !quickPrompt.trim()}
                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 bg-[#30d8ec] px-4 font-mono text-xs font-semibold uppercase tracking-wider text-[#041019] hover:opacity-90 disabled:opacity-50"
              >
                {quickAsking ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Asking…
                  </>
                ) : (
                  <>
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    Ask free
                  </>
                )}
              </button>
            </form>

            {quickError && <p className="mt-2 font-mono text-xs text-[#fa856b]">{quickError}</p>}

            {quickResult && quickResult.slug === selectedResidentTarget.slug && (
              <div className="mt-2.5 border-l-2 border-[#30d8ec] bg-[#091c2b] p-2.5 text-xs leading-relaxed text-[#eff1e9]">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider text-[#30d8ec]">
                  <span>{quickResult.residentName} replied</span>
                  {quickResult.meta && <span className="text-[#9caeba]">{quickResult.meta}</span>}
                </div>
                <p className="whitespace-pre-wrap">{quickResult.answer}</p>
              </div>
            )}
          </div>
        )}

        {/* Direct 1-Tap Beacon Selector Strip (Filtered & All-Accessible, Keyboard + Touch Safe) */}
        <div className="mt-3 min-w-0 max-w-full">
          <p className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-[#8ba1b0]">
            Choose any tower directly ({filteredNodes.length} visible):
          </p>
          <div
            className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto pb-1 font-mono text-[11px] [&>*]:shrink-0"
            role="toolbar"
            aria-label="Select 3D district beacon"
          >
            {filteredNodes.map((n) => {
              const isSel = selectedId === n.id;
              const isWired =
                (n.nodeType === "resident" && chainResidentSlugs.includes(n.slug)) ||
                (interactionMode === "chain" && n.id === chainStudioNodeId);
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => handleTowerPick(n.id)}
                  aria-pressed={isSel}
                  className={cn(
                    "min-h-8 border px-2.5 py-1 uppercase tracking-wider transition-colors",
                    isSel
                      ? "border-[#30d8ec] bg-[#30d8ec] font-semibold text-[#041019]"
                      : isWired
                        ? "border-[#ffc367] bg-[#ffc367]/20 text-[#ffc367]"
                        : "border-[#243b4a] bg-[#06111c] text-[#b6c8d4] hover:border-[#30d8ec]/70 hover:text-white",
                  )}
                >
                  {n.nodeType === "studio" ? `◆ ${n.shortLabel}` : n.shortLabel}
                </button>
              );
            })}
          </div>
        </div>

        {/* Cyberpunk Bottom Telemetry Footer Strip (matching the bottom bar of the sketch) */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#183142] pt-2.5 font-mono text-[10px] uppercase tracking-wider text-[#92adc0]">
          <span className="inline-flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-[#00f5a0] shadow-[0_0_8px_#00f5a0]" aria-hidden="true" />
            <span>
              Connected to {residents.length} Live Nodes <span className="text-[#30d8ec]">|</span> 1c Micro-Economy Live
            </span>
          </span>
          <span className="hidden items-center gap-1 text-[#30d8ec]/75 sm:inline-flex" aria-hidden="true">
            <span>////</span>
            <span className="text-[#ffc367]">70 · 20 · 10</span>
            <span>////</span>
          </span>
        </div>
      </div>
    </div>
  );
}
