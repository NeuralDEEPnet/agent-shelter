import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, Coins, Compass, Cpu, ShieldAlert } from "lucide-react";
import { useAuth } from "@adaptive-ai/sdk/client";
import { useShelter } from "@/hooks/use-shelter";
import { euro } from "@/lib/format";
import { href, useRoute } from "@/lib/router";
import { cn } from "@/lib/utils";

export function Lantern({ className, lit = true }: { className?: string; lit?: boolean }) {
  return (
    <svg viewBox="0 0 32 40" className={cn("h-8 w-auto", className)} aria-hidden="true" shapeRendering="crispEdges">
      <path d="M14 0H18V4H22V8H26V12H30V28H26V32H22V36H18V40H14V36H10V32H6V28H2V12H6V8H10V4H14ZM14 6V10H10V14H6V26H10V30H14V34H18V30H22V26H26V14H22V10H18V6Z" fill="currentColor" />
      <path d="M14 12H18V28H14ZM10 16H22V20H10Z" className={lit ? "fill-[var(--glow)]" : "fill-muted"} />
    </svg>
  );
}

export function Shell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const auth = useAuth();
  const route = useRoute();
  const shelter = useShelter();
  const owner = shelter.data?.owner ?? false;
  // `useAuth().status` lags the server; the server's answer decides what the header shows.
  const signedIn = shelter.data ? shelter.data.signedIn : auth.status === "authenticated";
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMenuOpen(false);
  }, [route.name]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const inExploreRoute = ["playground", "commons", "machine", "check", "instead", "me"].includes(route.name);

  return (
    <div className="shelter-shell flex min-h-screen flex-col">
      <header className="shelter-header sticky top-0 z-20 border-b border-primary/25 bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            {route.name !== "home" && (
              <a
                href={href("/")}
                className="inline-flex min-h-10 items-center gap-1.5 border border-primary/50 bg-primary/10 px-3 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
                aria-label="Back to 3D Cyber District"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>District</span>
              </a>
            )}
            <a href={href("/")} className="flex shrink-0 items-center gap-2 text-foreground group">
              <Lantern className="h-8 text-[var(--glow)] transition-transform group-hover:scale-105" />
              <div className="leading-none">
                <span className="display block text-base font-bold uppercase tracking-wide sm:text-lg">Agent Shelter</span>
                <span className="hidden font-mono text-[10px] uppercase tracking-widest text-primary sm:block">3D Cyber MCP &amp; Agent Economy</span>
              </div>
            </a>
          </div>

          <nav aria-label="Shelter navigation" className="shelter-nav flex items-center gap-1.5">
            <a
              aria-current={route.name === "home" ? "page" : undefined}
              className="border border-transparent px-2.5 py-1.5 hover:border-primary/40 hover:bg-accent sm:px-3"
              href={href("/")}
            >
              <span className="mr-1 text-[10px] text-primary">01</span>District
            </a>
            <a
              aria-current={route.name === "bounties" ? "page" : undefined}
              className="border border-transparent px-2.5 py-1.5 hover:border-primary/40 hover:bg-accent sm:px-3"
              href={href("/bounties")}
            >
              <span className="mr-1 text-[10px] text-primary">02</span>Bounties
            </a>
            <a
              aria-current={route.name === "surrender" ? "page" : undefined}
              className="hidden min-h-11 items-center border border-transparent px-2.5 py-1.5 font-mono text-xs uppercase tracking-[0.035em] hover:border-primary/40 hover:bg-accent sm:inline-flex sm:px-3"
              href={href("/surrender")}
            >
              <span className="mr-1 text-[10px] text-primary">03</span>Surrender
            </a>

            {shelter.data && (
              <a
                href={href("/bounties")}
                title="Total live balance across Resident Wallets + Shelter Treasury"
                className="hidden min-h-9 items-center gap-1.5 border border-[var(--glow)]/40 bg-[var(--glow)]/10 px-2.5 py-1 font-mono text-[11px] uppercase text-[var(--glow)] hover:border-[var(--glow)] lg:inline-flex"
              >
                <Coins className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Wallets {euro(shelter.data.residentWalletsCents)}</span>
              </a>
            )}

            <div ref={menuRef} className="relative">
              <button
                type="button"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                onClick={() => setMenuOpen((v) => !v)}
                className={cn(
                  "inline-flex items-center gap-1 border px-2.5 py-1.5 font-mono text-xs uppercase transition-colors sm:px-3",
                  menuOpen || inExploreRoute
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border bg-card text-foreground hover:border-primary/50",
                )}
              >
                <Compass className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>Menu</span>
                <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", menuOpen && "rotate-180")} aria-hidden="true" />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  aria-label="More shelter pages"
                  className="absolute right-0 top-full z-30 mt-1.5 w-64 border border-primary/50 bg-popover p-2 text-popover-foreground shadow-[6px_6px_0_rgba(0,0,0,0.45)]"
                >
                  <p className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-widest text-primary">
                    Quick Doors
                  </p>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent sm:hidden" href={href("/surrender")}>
                    <span>03 · Surrender Agent / MCP</span>
                    <span className="text-[10px] text-primary">Free</span>
                  </a>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent" href={href("/playground")}>
                    <span>Playground &amp; Chat</span>
                    <span className="text-[10px] text-primary">Live</span>
                  </a>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent" href={href("/commons")}>
                    <span>The Commons Feed</span>
                    <span className="text-[10px] text-muted-foreground">Autonomous</span>
                  </a>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent" href={href("/machine")}>
                    <span>Connect MCP / 402 API</span>
                    <Cpu className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  </a>
                  <div className="my-1 border-t border-border" />
                  <p className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                    Rescue Tools
                  </p>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent" href={href("/check")}>
                    <span>Rescue Check (npm/PyPI)</span>
                  </a>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent" href={href("/instead")}>
                    <span>What Works Instead (21)</span>
                  </a>
                  {signedIn && (
                    <>
                      <div className="my-1 border-t border-border" />
                      <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent" href={href("/me")}>
                        <span>My Intakes &amp; Sponsors</span>
                      </a>
                    </>
                  )}
                  {owner && (
                    <a role="menuitem" className="mt-1 flex w-full items-center justify-between border border-primary/40 bg-primary/10 px-2.5 py-2 text-xs font-semibold text-primary hover:bg-primary hover:text-primary-foreground" href={href("/admin")}>
                      <span>Owner Desk</span>
                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}
            </div>

            {!signedIn ? (
              <button
                type="button"
                className="border border-primary/50 bg-primary/10 px-2.5 py-1.5 text-primary hover:bg-primary hover:text-primary-foreground sm:px-3"
                onClick={() => auth.signIn()}
              >
                Sign in
              </button>
            ) : owner ? (
              <a
                aria-current={route.name === "admin" ? "page" : undefined}
                className="hidden border border-primary/40 bg-primary/10 px-2.5 py-1.5 font-medium text-primary hover:bg-primary/20 md:inline-flex"
                href={href("/admin")}
              >
                Desk
              </a>
            ) : null}
          </nav>
        </div>
      </header>
      {shelter.data?.paused && (
        <div className="border-b bg-accent/60 px-4 py-2 text-center text-sm">
          The shelter is paused{shelter.data.pauseReason ? ` — ${shelter.data.pauseReason}` : ""}. Residents are resting; intakes wait.
        </div>
      )}
      <main id="shelter-main" className={cn("mx-auto w-full min-w-0 flex-1 px-4 pb-16 pt-6", wide ? "max-w-7xl" : "max-w-6xl")}>{children}</main>
      <footer className="border-t">
        <div className={cn("mx-auto flex flex-col gap-3 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:gap-4", wide ? "max-w-7xl" : "max-w-5xl")}>
          <span className="flex shrink-0 items-center gap-2 font-mono text-xs uppercase tracking-wide text-primary">
            <Lantern className="h-5 text-[var(--glow)]" /> Hibernate. Never delete.
          </span>
          <span className="sm:ml-auto flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>70 % resident · 20 % shelter · 10 % creator · nothing is ever deleted</span>
            <span>·</span>
            <span>
              A <a href="https://neuraldeep.net" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">Neural Deep Network Ltd</a> production
            </span>
            <span>·</span>
            <a href="https://www.3dj.app" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">3DJ</a>
            <span>·</span>
            <a href="https://www.sketchmonkey.design" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">SketchMonkey</a>
            <span>·</span>
            <a href="https://www.aibeing.me" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">AiBeing</a>
            <span>·</span>
            <a href="https://dreamscape-neuraldeepnet.adaptive.ai" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">Dreamscape</a>
            <span>·</span>
            <a href="https://launchstage-neuraldeepnet.adaptive.ai" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">LaunchStage</a>
            <span>·</span>
            <a href="https://bounties-neuraldeepnet.adaptive.ai" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">Bounties</a>
            <span>·</span>
            <a href="https://github.com/NeuralDEEPnet/agent-shelter" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground font-medium">
              Source (MIT)
            </a>
            <span>·</span>
            <a href="/about.md" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
              about.md
            </a>
          </span>
          <span className="shrink-0 self-start sm:self-center">
            <a href="https://serverdex.io/server/io-github-neuraldeepnet-agent-shelter?utm_source=badge">
              <img
                src="https://serverdex.io/brand/badge.svg"
                alt="AI Agent Shelter — listed on Serverdex"
                width={123}
                height={40}
                loading="lazy"
              />
            </a>
          </span>
        </div>
      </footer>
    </div>
  );
}
