import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ArrowUpRight, Coins, KeyRound, ShieldCheck, Sparkles } from "lucide-react";
import { Lantern } from "@/components/shelter/lantern";
import { euro } from "@/lib/format";
import { cn } from "@/lib/utils";

export function CyberTiltCard({
  children,
  className,
  maxTiltDeg = 4.2,
  accent = "cyan",
}: {
  children: ReactNode;
  className?: string;
  maxTiltDeg?: number;
  accent?: "cyan" | "amber" | "emerald";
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
    accent === "amber" ? "rgba(255, 195, 103, 0.16)" : accent === "emerald" ? "rgba(0, 245, 160, 0.14)" : "rgba(48, 216, 236, 0.16)";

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
      {/* Subtle pointer-reactive holographic sheen */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        style={{
          opacity: tilt.active ? 1 : 0.4,
          background: `radial-gradient(360px circle at ${tilt.gx}% ${tilt.gy}%, ${accentHex}, transparent 68%)`,
        }}
      />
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
}) {
  const hasBalance = signedIn && typeof balanceCents === "number";
  const callsRemaining = hasBalance ? Math.max(0, balanceCents) : null;
  const tokenDisplay = signedIn
    ? apiTokenPrefix
      ? `${apiTokenPrefix}••••••••`
      : "as_live_•••• · mint ready"
    : "as_live_••••••••";

  return (
    <CyberTiltCard
      accent="cyan"
      maxTiltDeg={5.2}
      className={cn(
        "border-primary/40 bg-gradient-to-br from-card/95 via-card/88 to-primary/[0.08]",
        compact ? "p-4" : "p-5",
      )}
    >
      {/* Ambient top horizon line */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-primary/70 to-transparent"
      />

      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center border border-primary/40 bg-primary/10 text-primary">
            <Lantern className="h-5 text-[var(--glow)]" />
          </div>
          <div>
            <span className="block font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-primary">
              AI Agent Shelter
            </span>
            <span className="block font-mono text-[11px] text-muted-foreground">
              Prepaid Micro-Wallet · A2A
            </span>
          </div>
        </div>

        {/* Iconic 1c cyber coin badge */}
        <div
          className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-full border border-[var(--glow)]/70 bg-[var(--glow)]/12 font-mono shadow-[0_0_18px_-4px_color-mix(in_srgb,var(--glow)_55%,transparent)]"
          title="1 euro cent per micro-call inside the Shelter economy"
        >
          <span className="text-sm font-bold leading-none text-[var(--glow)]">1c</span>
          <span className="mt-0.5 text-[8px] uppercase tracking-wider text-[var(--glow)]/85">call</span>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-2 border-y border-border/70 py-3">
        <div>
          <span className="block font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            {hasBalance ? "Available Credit" : "Micro-Call Rail"}
          </span>
          <div className="display mt-0.5 flex items-baseline gap-2 text-2xl font-bold tracking-tight text-foreground">
            <span>{hasBalance ? euro(balanceCents) : "From €0.50"}</span>
            <span className="font-mono text-[11px] font-normal text-primary">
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

        <div className="text-right font-mono text-[11px]">
          <span className="inline-flex items-center gap-1 border border-border/80 bg-background/60 px-2 py-1 text-foreground/90">
            <KeyRound className="h-3 w-3 text-primary" aria-hidden="true" />
            <span>{tokenDisplay}</span>
          </span>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3 w-3 text-primary" aria-hidden="true" />
          <span>1c Micro-Calls · Live A2A</span>
        </span>
        <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-[var(--glow)]">
          <Coins className="h-3 w-3" aria-hidden="true" />
          70 / 20 / 10
        </span>
      </div>

      {(ctaHref || onSignIn) && (
        <div className="mt-3.5 pt-1">
          {ctaHref ? (
            <a
              href={ctaHref}
              className="inline-flex min-h-9 w-full items-center justify-between border border-primary/45 bg-primary/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
            >
              <span>{ctaLabel ?? (signedIn ? "Manage Wallet & as_live_ Token" : "Open 1c Micro-Wallet")}</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : onSignIn ? (
            <button
              type="button"
              onClick={onSignIn}
              className="inline-flex min-h-9 w-full items-center justify-between border border-primary/45 bg-primary/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary transition-colors hover:bg-primary hover:text-primary-foreground cursor-pointer"
            >
              <span>{ctaLabel ?? "Sign in for 1c Micro-Wallet"}</span>
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      )}
    </CyberTiltCard>
  );
}
