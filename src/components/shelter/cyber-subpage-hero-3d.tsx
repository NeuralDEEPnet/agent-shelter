import { Suspense, useEffect, useState, type ReactNode } from "react";
import { SilentFallbackBoundary } from "@/components/error-boundary";
import type { CyberHeroVariant } from "@/components/shelter/cyber-subpage-webgl";
import { lazyWithChunkRecovery } from "@/lib/chunk-load";
import { canAttemptWebGL2 } from "@/lib/webgl";
import { cn } from "@/lib/utils";

function CyberSubpageWebGLChunkFallback({ onUnavailable }: { onUnavailable?: () => void }) {
  useEffect(() => {
    onUnavailable?.();
  }, [onUnavailable]);
  return null;
}

const CyberSubpageWebGL = lazyWithChunkRecovery(
  () => import("@/components/shelter/cyber-subpage-webgl"),
  CyberSubpageWebGLChunkFallback,
);

function BlueprintFallbackSvg({ accentHex, label }: { accentHex: string; label: string }) {
  return (
    <svg
      viewBox="0 0 360 220"
      preserveAspectRatio="xMidYMid slice"
      className="block h-full w-full bg-[#020610]"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="cyberHeroGlow" cx="50%" cy="55%" r="55%">
          <stop offset="0%" stopColor={accentHex} stopOpacity="0.32" />
          <stop offset="100%" stopColor="#020610" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="360" height="220" fill="#020610" />
      <rect width="360" height="220" fill="url(#cyberHeroGlow)" />
      {/* Perspective cyber floor grid */}
      <g stroke={accentHex} strokeOpacity="0.28" strokeWidth="1">
        <line x1="0" y1="158" x2="360" y2="158" />
        <line x1="0" y1="176" x2="360" y2="176" />
        <line x1="0" y1="198" x2="360" y2="198" />
        <line x1="180" y1="142" x2="20" y2="220" />
        <line x1="180" y1="142" x2="100" y2="220" />
        <line x1="180" y1="142" x2="180" y2="220" />
        <line x1="180" y1="142" x2="260" y2="220" />
        <line x1="180" y1="142" x2="340" y2="220" />
      </g>
      {/* Hologram monolith wireframe */}
      <polygon
        points="180,38 222,58 222,146 180,164 138,146 138,58"
        fill={accentHex}
        fillOpacity="0.14"
        stroke={accentHex}
        strokeWidth="1.6"
      />
      <line x1="180" y1="38" x2="180" y2="164" stroke={accentHex} strokeOpacity="0.7" />
      <ellipse cx="180" cy="102" rx="64" ry="18" fill="none" stroke="#ffc367" strokeOpacity="0.65" strokeWidth="1.2" />
      <text
        x="180"
        y="208"
        textAnchor="middle"
        fill={accentHex}
        fontSize="9"
        fontFamily="Consolas, monospace"
        letterSpacing="2"
      >
        {label}
      </text>
    </svg>
  );
}

export function CyberSubpageHero3D({
  variant,
  bracketTag,
  title,
  description,
  accentHex = "#30d8ec",
  secondaryHex = "#ffc367",
  turretLabel = "3D HOLO-CORE · DRAG TO ORBIT",
  intensity = 1,
  badges,
  actions,
  aside,
  className,
}: {
  variant: CyberHeroVariant;
  bracketTag: string;
  title: ReactNode;
  description?: ReactNode;
  accentHex?: string;
  secondaryHex?: string;
  turretLabel?: string;
  intensity?: number;
  badges?: ReactNode;
  actions?: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  const [mounted, setMounted] = useState(false);
  const [webglOk, setWebglOk] = useState(true);

  useEffect(() => {
    setMounted(true);
    if (!canAttemptWebGL2()) {
      setWebglOk(false);
    }
  }, []);

  const showWebGL = mounted && webglOk;

  return (
    <section
      className={cn(
        "cyber-stage-frame cyber-reticle relative mb-6 overflow-hidden border border-[#1d3e53] bg-[#040a14] text-[#eff5f9]",
        className,
      )}
    >
      {/* Top neon laser horizon rule */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[2px]"
        style={{
          background: `linear-gradient(90deg, transparent, ${accentHex}, #f43f8e, transparent)`,
        }}
      />

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* Left Cyberpunk HUD Copy & Controls */}
        <div className="cyber-scanlines relative z-10 flex flex-col justify-between p-5 sm:p-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="inline-flex max-w-full items-center gap-1.5 border bg-[#03101c]/90 px-2 py-1 font-mono text-[9px] font-bold uppercase tracking-[0.12em] sm:gap-2 sm:px-2.5 sm:text-[10px] sm:tracking-[0.18em]"
                style={{ borderColor: `${accentHex}66`, color: accentHex }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full animate-pulse"
                  style={{ backgroundColor: accentHex }}
                  aria-hidden="true"
                />
                <span>[ {bracketTag} ]</span>
              </span>
              {badges}
            </div>

            <h1 className="display mt-3 text-3xl font-bold leading-tight tracking-tight text-white sm:text-4xl">
              {title}
            </h1>

            {description && (
              <div className="mt-2.5 max-w-2xl text-sm leading-relaxed text-[#a8c0cf]">
                {description}
              </div>
            )}
          </div>

          {(actions || aside) && (
            <div className="mt-4 flex flex-col gap-3">
              {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
              {aside}
            </div>
          )}
        </div>

        {/* Right Interactive 3D Cyberpunk Hologram Viewport */}
        <div className="relative h-44 border-t border-[#183446] bg-[#020610] sm:h-48 lg:h-auto lg:min-h-[220px] lg:border-l lg:border-t-0">
          {showWebGL ? (
            <SilentFallbackBoundary
              fallback={<BlueprintFallbackSvg accentHex={accentHex} label={turretLabel} />}
              onError={() => setWebglOk(false)}
            >
              <Suspense fallback={<BlueprintFallbackSvg accentHex={accentHex} label={turretLabel} />}>
                <CyberSubpageWebGL
                  variant={variant}
                  accentHex={accentHex}
                  secondaryHex={secondaryHex}
                  intensity={intensity}
                  onUnavailable={() => setWebglOk(false)}
                />
              </Suspense>
            </SilentFallbackBoundary>
          ) : (
            <BlueprintFallbackSvg accentHex={accentHex} label={turretLabel} />
          )}

          <div className="pointer-events-none absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between border border-white/15 bg-[#030b16]/82 px-2.5 py-1 font-mono text-[9px] uppercase tracking-[0.14em] text-[#9eb8c9] backdrop-blur-sm">
            <span style={{ color: accentHex }}>◆ 3D CYBER CORE</span>
            <span>{turretLabel}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
