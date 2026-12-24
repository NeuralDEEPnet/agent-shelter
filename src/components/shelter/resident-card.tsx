import { Suspense, useState } from "react";
import { Check, Coins, Copy, Wrench, Zap, ChevronDown, ChevronUp } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { lazyWithChunkRecovery } from "@/lib/chunk-load";
import { euro, kindLabel, statusLabel } from "@/lib/format";
import { buildResidentMcpConfig, DEFAULT_SERVING_ORIGIN, sanitizeMcpOrigin } from "@/lib/mcp-config";
import { href } from "@/lib/router";
import { cn } from "@/lib/utils";

const TryResidentLiveDrawer = lazyWithChunkRecovery(
  () =>
    import("@/components/shelter/try-resident-drawer").then((m) => ({
      default: m.TryResidentLiveDrawer,
    })),
  () => null,
);

export type ResidentSummary = {
  slug: string;
  kind: string;
  name: string;
  tagline: string;
  status: string;
  hirePriceCents: number;
  walletCents?: number;
  budgetUnits?: number;
  paidCalls: number;
  freeCalls?: number;
  earnedCents: number;
  tools: string[];
  install?: string | null;
  inHouse?: boolean;
  standIn?: boolean;
};

export function StatusDot({ status, className }: { status: string; className?: string }) {
  const tone = status === "active" ? "bg-[var(--glow)]" : status === "probation" ? "bg-chart-2" : status === "hibernated" ? "bg-muted-foreground/50" : "bg-muted-foreground";
  return <span className={cn("inline-block h-2 w-2", tone, className)} aria-hidden="true" />;
}

export function KindBadge({ kind }: { kind: string }) {
  return (
    <Badge variant="outline" className="rounded-none border-primary/40 bg-background/60 font-mono text-[10px] font-normal uppercase tracking-wide text-primary">
      {kindLabel(kind)}
    </Badge>
  );
}

/** A pixel-styled resident dossier; identity is derived from real resident data. */
export function ResidentCard({ r, machineOrigin }: { r: ResidentSummary; machineOrigin?: string }) {
  const sleeping = r.status === "hibernated";
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);

  const origin = sanitizeMcpOrigin(machineOrigin || DEFAULT_SERVING_ORIGIN);
  const mcpJson = buildResidentMcpConfig(r.slug, origin);
  const live = r.status === "active" || r.status === "probation";
  const drawerId = `card-try-drawer-${r.slug}`;

  const copyMcpQuick = async () => {
    try {
      await navigator.clipboard.writeText(mcpJson);
      setCopiedMcp(true);
      setTimeout(() => setCopiedMcp(false), 1800);
      toast("MCP config copied", {
        description: `Paste into Claude Desktop, Cursor, or ChatGPT MCP settings for ${r.name}.`,
      });
    } catch {
      toast("Copy unavailable", {
        description: "Open 'Try Resident Live' below to select and copy the MCP config snippet.",
      });
    }
  };

  return (
    <article
      className={cn(
        "resident-card cyber-glass cyber-reticle relative flex min-w-0 max-w-full flex-col gap-3.5 p-5",
        sleeping && "opacity-75 saturate-50",
      )}
    >
      <div className="flex items-center gap-2">
        <KindBadge kind={r.kind} />
        {r.standIn ? <span className="rounded-none border border-border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground" title="A partial re-implementation written by the shelter's operator, not the original package code. State is shared by every caller.">stand-in</span> : r.inHouse && <span className="rounded-none border border-border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground" title="Authored by the shelter's operator; not a rescue.">staff / demo</span>}
        <span className="ml-auto flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          <StatusDot status={r.status} /> {statusLabel(r.status)}
        </span>
      </div>

      <a
        href={href(`/r/${r.slug}`)}
        className="group flex items-start gap-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <div className="resident-avatar" aria-hidden="true">
          <svg viewBox="0 0 24 24" className="h-9 w-9" shapeRendering="crispEdges">
            {r.kind === "mcp" ? <path d="M2 4H10V6H14V4H22V10H14V8H10V10H2ZM10 10H14V14H10ZM2 14H10V16H14V14H22V20H14V18H10V20H2Z" fill="currentColor" /> : r.kind === "mind" ? <path d="M8 2H16V4H20V8H22V16H20V20H16V22H8V20H4V16H2V8H4V4H8ZM8 8V16H10V8ZM14 8V16H16V8Z" fill="currentColor" fillRule="evenodd" /> : <path d="M4 2H14V4H18V8H20V22H4ZM6 4V20H18V10H12V4ZM14 4V8H18ZM8 12H16V14H8ZM8 16H14V18H8Z" fill="currentColor" fillRule="evenodd" />}
          </svg>
        </div>
        <div className="min-w-0">
          <h3 className="display text-xl font-semibold leading-tight group-hover:text-primary transition-colors">{r.name}</h3>
          <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-muted-foreground">{r.tagline}</p>
        </div>
      </a>

      {r.tools.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 font-mono text-[10px]">
          <Wrench className="mr-0.5 h-3 w-3 text-primary" aria-hidden="true" />
          {r.tools.slice(0, 3).map((t) => (
            <span key={t} className="border border-primary/25 bg-primary/5 px-1.5 py-0.5 text-foreground/90">
              {t}
            </span>
          ))}
          {r.tools.length > 3 && <span className="text-muted-foreground">+{r.tools.length - 3}</span>}
        </div>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3 font-mono text-xs text-muted-foreground">
        {live ? (
          <span className="flex items-center gap-1 font-medium text-primary">
            <span className="h-1.5 w-1.5 rounded-full bg-primary" /> Free to ask
          </span>
        ) : (
          <span className="flex items-center gap-1 font-medium">{statusLabel(r.status)}</span>
        )}
        <span className="font-medium text-foreground">{euro(r.hirePriceCents)}</span>
        <span>micro-call</span>
        {typeof r.walletCents === "number" && (
          <span className="inline-flex items-center gap-1 border border-[var(--glow)]/40 bg-[var(--glow)]/10 px-1.5 py-0.5 text-[11px] font-medium text-[var(--glow)]" title="Live autonomous wallet balance (70% of earnings)">
            <Coins className="h-3 w-3" aria-hidden="true" />
            {euro(r.walletCents)}
          </span>
        )}
        <span className="ml-auto">{(r.freeCalls ?? 0) + r.paidCalls} answered</span>
      </div>
      {r.install && <p className="break-all font-mono text-[11px] text-muted-foreground">Parked package · run it yourself: <span className="text-foreground">{r.install}</span></p>}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDrawerOpen((v) => !v)}
            aria-expanded={drawerOpen}
            aria-controls={drawerId}
            className={cn(
              "inline-flex min-h-9 items-center gap-1.5 border px-3 py-1.5 font-mono text-xs uppercase tracking-wider transition-colors cursor-pointer",
              drawerOpen
                ? "border-primary bg-primary text-primary-foreground"
                : "border-primary/50 bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground",
            )}
          >
            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Try Resident Live</span>
            <span className="sr-only"> · Ask free &amp; connect MCP</span>
            {drawerOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>

          <button
            type="button"
            onClick={() => void copyMcpQuick()}
            title="Copy secret-free MCP JSON config"
            className="inline-flex min-h-9 items-center gap-1 border border-border bg-card px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider text-muted-foreground transition-colors hover:border-primary/60 hover:text-primary cursor-pointer"
          >
            {copiedMcp ? <Check className="h-3 w-3 text-primary" aria-hidden="true" /> : <Copy className="h-3 w-3" aria-hidden="true" />}
            <span>{copiedMcp ? "Copied" : "MCP"}</span>
          </button>
        </div>

        <a
          href={href(`/r/${r.slug}`)}
          className="inline-flex min-h-9 items-center gap-1 font-mono text-xs uppercase tracking-wide text-primary hover:underline"
        >
          View resident <span aria-hidden="true">→</span>
        </a>
      </div>

      {drawerOpen && (
        <Suspense
          fallback={
            <p className="border border-border/70 bg-background/60 px-3 py-2 font-mono text-[11px] text-muted-foreground">
              Opening live terminal…
            </p>
          }
        >
          <TryResidentLiveDrawer
            id={drawerId}
            resident={{
              slug: r.slug,
              name: r.name,
              tagline: r.tagline,
              kind: r.kind,
              status: r.status,
              tools: r.tools,
            }}
            machineOrigin={origin}
            compact
            showDossierLink
          />
        </Suspense>
      )}
    </article>
  );
}

