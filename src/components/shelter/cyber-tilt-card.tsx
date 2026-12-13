import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ArrowUpRight, Coins, KeyRound, ShieldCheck, Sparkles } from "lucide-react";
import { Lantern } from "@/components/shelter/lantern";
import { euro } from "@/lib/format";
import { cn } from "@/lib/utils";

export type CyberAccent = "cyan" | "amber" | "emerald" | "violet" | "magenta";

export function CyberTiltCard({
  children,
  className,
  maxTiltDeg = 4.6,
  accent = "cyan",
}: {
  children: ReactNode;
  className?: string;
  maxTiltDeg?: number;
  accent?: CyberAccent;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [tilt, setTilt] = useState<{ rx: number; ry: number; gx: number; gy: number; active: boolean }>({
    rx: 0,
    ry: 0,
    gx: 50,
    gy: 30,
    active: false,
  });

  const handleMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch") return;
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const ry = (nx - 0.5) * 2 * maxTiltDeg;
    const rx = (0.5 - ny) * 2 * maxTiltDeg;
    setTilt({
      rx: Number(rx.toFixed(2)),
      ry: Number(ry.toFixed(2)),
      gx: Math.round(nx * 100),
      gy: Math.round(ny * 100),
      active: true,
    });
  };

  const handleLeave = () => {
    setTilt((prev) => (prev.active ? { rx: 0, ry: 0, gx: 50, gy: 30, active: false } : prev));
  };

  const accentHex =
    accent === "amber"
      ? "rgba(255, 195, 103, 0.2)"
      : accent === "emerald"
        ? "rgba(0, 245, 160, 0.18)"
        : accent === "violet"
          ? "rgba(168, 85, 247, 0.2)"
          : accent === "magenta"
            ? "rgba(244, 63, 142, 0.2)"
            : "rgba(48, 216, 236, 0.2)";

  const style: CSSProperties = {
    transform: tilt.active
      ? `perspective(960px) rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg) translateZ(0)`
      : "perspective(960px) rotateX(0deg) rotateY(0deg) translateZ(0)",
    transition: tilt.active ? "transform 90ms ease-out" : "transform 340ms cubic-bezier(0.22, 1, 0.36, 1)",
  };

  return (
    <div
      ref={ref}
      onPointerMove={handleMove}
      onPointerLeave={handleLeave}
      style={style}
      className={cn("cyber-glass cyber-reticle relative overflow-hidden will-change-transform", className)}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        style={{
          opacity: tilt.active ? 1 : 0.45,
          background: `radial-gradient(380px circle at ${tilt.gx}% ${tilt.gy}%, ${accentHex}, transparent 68%)`,
        }}
      />
      <div className="cyber-scanlines pointer-events-none absolute inset-0 opacity-50" aria-hidden="true" />
      <div className="relative z-10 flex h-full flex-col">{children}</div>
    </div>
  );
}

export function HolographicWalletCard({
  signedIn,
  balanceCents,
  heldCents = 0,
  frozen = false,
  apiTokenPrefix,
  ctaHref,
  ctaLabel,
  onSignIn,
  compact = false,
  stageOverlay = false,
}: {
  signedIn: boolean;
  balanceCents?: number | null;
  heldCents?: number;
  frozen?: boolean;
  apiTokenPrefix?: string | null;
  ctaHref?: string;
  ctaLabel?: string;
  onSignIn?: () => void;
  compact?: boolean;
  stageOverlay?: boolean;
}) {
  const hasBalance = signedIn && typeof balanceCents === "number";
  const callsRemaining = hasBalance ? Math.max(0, balanceCents) : null;
  const tokenDisplay = signedIn
    ? apiTokenPrefix
      ? `${apiTokenPrefix}••••••••`
      : "as_live_•••• · mint ready"
    : "as_live_••••••••";

  return (
    <div className="relative">
      {stageOverlay && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-2.5 inset-x-5 h-5 rounded-full border border-[#30d8ec]/45 bg-[#30d8ec]/15 blur-[2px] shadow-[0_0_24px_rgba(48,216,236,0.45)]"
        />
      )}
      <CyberTiltCard
        accent="cyan"
        maxTiltDeg={6}
        className={cn(
          stageOverlay
            ? "border-[#30d8ec]/55 bg-gradient-to-br from-[#061829]/94 via-[#04101d]/92 to-[#092438]/90 text-[#eff5f9] shadow-[0_18px_40px_rgba(0,0,0,0.78),0_0_28px_-8px_rgba(48,216,236,0.45)]"
            : "border-primary/45 bg-gradient-to-br from-card/95 via-card/88 to-primary/[0.1]",
          compact ? "p-3.5" : "p-5",
        )}
      >
        {/* Ambient top neon laser line */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-4 top-0 h-[2px] bg-gradient-to-r from-transparent via-[#30d8ec] to-transparent opacity-80"
        />

        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <div
              className={cn(
                "flex h-9 w-9 shrink-0 items-center justify-center border",
                stageOverlay
                  ? "border-[#30d8ec]/55 bg-[#30d8ec]/15 text-[#30d8ec]"
                  : "border-primary/45 bg-primary/12 text-primary",
              )}
            >
              <Lantern className={cn("h-5", stageOverlay ? "text-[#30d8ec]" : "text-[var(--glow)]")} />
            </div>
            <div>
              <span
                className={cn(
                  "block font-mono text-[10px] font-bold uppercase tracking-[0.16em]",
                  stageOverlay ? "text-white" : "text-primary",
                )}
              >
                AI Agent Shelter
              </span>
              <span
                className={cn(
                  "block font-mono text-[10px]",
                  stageOverlay ? "text-[#90aec0]" : "text-muted-foreground",
                )}
              >
                Prepaid Micro-Wallet · A2A
              </span>
            </div>
          </div>

          {/* Iconic glowing golden 1c cyber coin medallion */}
          <div
            className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-full border-2 border-[#ffc367]/80 bg-gradient-to-b from-[#ffc367]/25 to-[#ffc367]/10 font-mono shadow-[0_0_22px_-3px_rgba(255,195,103,0.65)]"
            title="1 euro cent per micro-call inside the Shelter economy"
          >
            <span className="text-sm font-bold leading-none text-[#ffc367]">1c</span>
            <span className="mt-0.5 text-[8px] uppercase tracking-wider text-[#ffd996]">call</span>
          </div>
        </div>

        <div
          className={cn(
            "mt-3 flex flex-wrap items-end justify-between gap-2 border-y py-2.5",
            stageOverlay ? "border-[#1d3e53]" : "border-border/70",
          )}
        >
          <div>
            <span
              className={cn(
                "block font-mono text-[10px] uppercase tracking-wider",
                stageOverlay ? "text-[#8ea8b8]" : "text-muted-foreground",
              )}
            >
              {hasBalance ? "Available Credit" : "Micro-Call Rail"}
            </span>
            <div
              className={cn(
                "display mt-0.5 flex items-baseline gap-2 font-bold tracking-tight",
                compact ? "text-xl" : "text-2xl",
                stageOverlay ? "text-white" : "text-foreground",
              )}
            >
              <span>{hasBalance ? euro(balanceCents) : "From €0.50"}</span>
              <span className={cn("font-mono text-[11px] font-normal", stageOverlay ? "text-[#30d8ec]" : "text-primary")}>
                {callsRemaining !== null ? `${callsRemaining}× 1c calls` : "50× 1c calls"}
              </span>
            </div>
            {heldCents > 0 && (
              <span className="mt-0.5 block font-mono text-[10px] text-muted-foreground">
                {euro(heldCents)} reserved in flight
              </span>
            )}
            {frozen && (
              <span className="mt-0.5 block font-mono text-[10px] text-destructive">
                Frozen pending review
              </span>
            )}
          </div>

          <div className="font-mono text-[10px]">
            <span
              className={cn(
                "inline-flex items-center gap-1 border px-2 py-1",
                stageOverlay
                  ? "border-[#23485e] bg-[#030b14]/80 text-[#d7e8f2]"
                  : "border-border/80 bg-background/60 text-foreground/90",
              )}
            >
              <KeyRound className={cn("h-3 w-3", stageOverlay ? "text-[#30d8ec]" : "text-primary")} aria-hidden="true" />
              <span>{tokenDisplay}</span>
            </span>
          </div>
        </div>

        <div
          className={cn(
            "mt-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]",
            stageOverlay ? "text-[#a4bccb]" : "text-muted-foreground",
          )}
        >
          <span className="inline-flex items-center gap-1.5">
            <Sparkles className={cn("h-3 w-3", stageOverlay ? "text-[#30d8ec]" : "text-primary")} aria-hidden="true" />
            <span>1c Micro-Calls · Live A2A</span>
          </span>
          <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-[#ffc367]">
            <Coins className="h-3 w-3" aria-hidden="true" />
            70 / 20 / 10
          </span>
        </div>

        {(ctaHref || onSignIn) && (
          <div className="mt-3 pt-0.5">
            {ctaHref ? (
              <a
                href={ctaHref}
                className={cn(
                  "inline-flex min-h-9 w-full items-center justify-between border px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider transition-colors",
                  stageOverlay
                    ? "border-[#30d8ec]/60 bg-[#30d8ec]/15 text-[#30d8ec] hover:bg-[#30d8ec] hover:text-[#031018]"
                    : "border-primary/45 bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground",
                )}
              >
                <span>{ctaLabel ?? (signedIn ? "Manage Wallet & as_live_ Token" : "Open 1c Micro-Wallet")}</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ) : onSignIn ? (
              <button
                type="button"
                onClick={onSignIn}
                className={cn(
                  "inline-flex min-h-9 w-full items-center justify-between border px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer",
                  stageOverlay
                    ? "border-[#30d8ec]/60 bg-[#30d8ec]/15 text-[#30d8ec] hover:bg-[#30d8ec] hover:text-[#031018]"
                    : "border-primary/45 bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground",
                )}
              >
                <span>{ctaLabel ?? "Sign in for 1c Micro-Wallet"}</span>
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        )}
      </CyberTiltCard>
    </div>
  );
}
