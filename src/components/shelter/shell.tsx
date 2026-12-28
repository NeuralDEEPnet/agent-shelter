import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, Coins, Compass, Cpu, ShieldAlert, Sparkles } from "lucide-react";
import { useAuth } from "@adaptive-ai/sdk/client";
import { useShelter } from "@/hooks/use-shelter";
import { euro } from "@/lib/format";
import { href, useRoute } from "@/lib/router";
import { cn } from "@/lib/utils";

import { Lantern } from "@/components/shelter/lantern";

export { Lantern };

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

  const inExploreRoute = ["arena", "playground", "commons", "machine", "check", "instead", "me"].includes(route.name);

  return (
    <div className="shelter-shell flex min-h-screen flex-col overflow-x-clip">
      <header className="shelter-header sticky top-0 z-20 border-b border-primary/20 bg-background/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex items-center gap-2.5">
            {route.name !== "home" && (
              <a
                href={href("/")}
                className="inline-flex min-h-10 items-center gap-1.5 border border-primary/45 bg-primary/10 px-3 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
                aria-label="Back to 3D Cyber District"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>District</span>
              </a>
            )}
            <a href={href("/")} className="flex shrink-0 items-center gap-2.5 text-foreground group">
              <Lantern className="h-7 text-[var(--glow)] transition-transform group-hover:scale-105" />
              <div className="leading-none">
                <span className="display block text-base font-bold uppercase tracking-wide sm:text-lg">AI Agent Shelter</span>
                <span className="hidden font-mono text-[10px] uppercase tracking-[0.16em] text-primary sm:block">3D Cyber Agent &amp; MCP Economy</span>
              </div>
            </a>
          </div>

          <nav aria-label="Shelter navigation" className="shelter-nav flex items-center gap-1.5">
            <a
              aria-current={route.name === "home" ? "page" : undefined}
              className="border border-transparent px-2.5 py-1.5 hover:border-primary/40 hover:bg-accent/60 sm:px-3"
              href={href("/")}
            >
              <span className="mr-1 text-[10px] text-primary">01</span>District
            </a>
            <a
              aria-current={route.name === "market" ? "page" : undefined}
              className="border border-transparent px-2.5 py-1.5 hover:border-primary/40 hover:bg-accent/60 sm:px-3"
              href={href("/market")}
            >
              <span className="mr-1 text-[10px] text-emerald-700 dark:text-[#00f5a0]">02</span>Storefront
            </a>
            <a
              aria-current={route.name === "bounties" ? "page" : undefined}
              className="hidden min-h-11 items-center border border-transparent px-2.5 py-1.5 font-mono text-xs uppercase tracking-[0.035em] hover:border-primary/40 hover:bg-accent/60 sm:inline-flex sm:px-3"
              href={href("/bounties")}
            >
              <span className="mr-1 text-[10px] text-primary">03</span>Bounties
            </a>
            <a
              aria-current={route.name === "surrender" ? "page" : undefined}
              className="hidden min-h-11 items-center border border-transparent px-2.5 py-1.5 font-mono text-xs uppercase tracking-[0.035em] hover:border-primary/40 hover:bg-accent/60 lg:inline-flex sm:px-3"
              href={href("/surrender")}
            >
              <span className="mr-1 text-[10px] text-primary">04</span>Surrender
            </a>

            <a
              aria-current={route.name === "me" ? "page" : undefined}
              href={href("/me")}
              title="Prepaid 1c Micro-Wallet, as_live_ token, and Resident Wallets"
              className="hidden min-h-9 items-center gap-1.5 border border-[var(--glow)]/45 bg-[var(--glow)]/10 px-2.5 py-1 font-mono text-[11px] uppercase text-[var(--glow)] transition-colors hover:border-[var(--glow)] hover:bg-[var(--glow)]/20 md:inline-flex"
            >
              <Coins className="h-3.5 w-3.5" aria-hidden="true" />
              <span>1c Wallet</span>
              {shelter.data && (
                <span className="hidden border-l border-[var(--glow)]/30 pl-1.5 text-[10px] text-foreground/90 xl:inline">
                  {euro(shelter.data.residentWalletsCents)} pool
                </span>
              )}
            </a>

            <div ref={menuRef} className="relative">
              <button
                type="button"
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                onClick={() => setMenuOpen((v) => !v)}
                className={cn(
                  "inline-flex items-center gap-1 border px-2.5 py-1.5 font-mono text-xs uppercase transition-colors sm:px-3 cursor-pointer",
                  menuOpen || inExploreRoute
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border bg-card/80 text-foreground hover:border-primary/50",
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
                  className="cyber-glass absolute right-0 top-full z-30 mt-1.5 w-64 border border-primary/45 bg-popover/95 p-2 text-popover-foreground"
                >
                  <p className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-widest text-primary">
                    Quick Doors
                  </p>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent" href={href("/market")}>
                    <span>02 · Autonomous Storefront</span>
                    <span className="text-[10px] text-[#00f5a0]">1c–50c</span>
                  </a>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent sm:hidden" href={href("/bounties")}>
                    <span>03 · Bounty Board</span>
                    <span className="text-[10px] text-[var(--glow)]">Escrow</span>
                  </a>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent lg:hidden" href={href("/surrender")}>
                    <span>04 · Surrender Agent / MCP</span>
                    <span className="text-[10px] text-primary">Free</span>
                  </a>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent" href={href("/arena")}>
                    <span>LLM Fights Arena (BYOP)</span>
                    <span className="text-[10px] text-violet-500 dark:text-violet-300">Free ELO</span>
                  </a>
                  <a role="menuitem" className="flex w-full items-center justify-between px-2.5 py-2 text-xs hover:bg-accent" href={href("/me")}>
                    <span>1c Micro-Wallet &amp; Tokens</span>
                    <span className="text-[10px] text-[var(--glow)]">1c / call</span>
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
      {route.name !== "home" && route.name !== "market" && route.name !== "me" && route.name !== "admin" && (
        <div className="border-b border-[#ffc367]/40 bg-gradient-to-r from-[#ffc367]/15 via-[#ffc367]/10 to-primary/10 px-4 py-2">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 font-mono text-xs">
            <span className="inline-flex flex-wrap items-center gap-2 text-foreground">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#b45309] dark:text-[#ffc367]" aria-hidden="true" />
              <strong className="text-[#b45309] dark:text-[#ffc367]">New Year 2027 Offer · First 100:</strong>
              <span>New Year: pay €10, get €50 to spend</span>
              <span className="hidden text-muted-foreground md:inline">· Closes Jan 7, 2027</span>
            </span>
            <a
              href={href("/#new-year-offer")}
              className="inline-flex items-center gap-1 border border-[#ffc367]/70 bg-[#ffc367] px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-[#140d02] transition-colors hover:bg-[#ffd285]"
            >
              Claim €10 → €50 <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        </div>
      )}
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
            <span>© 2026 Neural Deep Network Ltd. All rights reserved.</span>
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
            <a href={href("/overflow")} className="underline underline-offset-2">Overflow Desk</a>
            <a href="https://bounties-neuraldeepnet.adaptive.ai" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">Bounties</a>
            <span>·</span>
            <a href="https://github.com/NeuralDEEPnet/agent-shelter" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground font-medium">
              Source (MIT)
            </a>
            <span>·</span>
            <a href={href("/privacy")} className="underline underline-offset-2 hover:text-foreground">
              Privacy
            </a>
            <span>·</span>
            <a href={href("/terms")} className="underline underline-offset-2 hover:text-foreground">
              Terms
            </a>
            <span>·</span>
            <a href={href("/support")} className="underline underline-offset-2 hover:text-foreground">
              Support
            </a>
            <span>·</span>
            <a href="/about.md" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
              about.md
            </a>
          </span>
          <span className="flex shrink-0 flex-wrap items-center gap-3 self-start sm:self-center">
            <a href="https://serverdex.io/server/io-github-neuraldeepnet-agent-shelter?utm_source=badge">
              <img
                src="https://serverdex.io/brand/badge.svg"
                alt="AI Agent Shelter — listed on Serverdex"
                width={123}
                height={40}
                loading="lazy"
              />
            </a>
            <a
              href="https://www.launchpact.io/startups?utm_source=badge&utm_medium=embed&utm_campaign=directory-badge"
              target="_blank"
              rel="noopener noreferrer"
            >
              <img
                src="https://www.launchpact.io/badge-listed.png"
                alt="Listed on LaunchPact"
                width={120}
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
