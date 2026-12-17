import { useNewYearSlots } from "@/hooks/use-new-year-slots";
import { useAuth } from "@adaptive-ai/sdk/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, Copy, Zap } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Shell } from "@/components/shelter/shell";
import { CyberSubpageHero3D } from "@/components/shelter/cyber-subpage-hero-3d";
import { useShelter } from "@/hooks/use-shelter";
import { KindBadge, StatusDot } from "@/components/shelter/resident-card";
import { guideQuestion } from "@/lib/guide-question";
import { AskBox } from "@/components/shelter/ask-box";
import { McpConfigSnippetPanel, TryResidentLiveDrawer } from "@/components/shelter/try-resident-drawer";
import { buildResidentMcpConfig } from "@/lib/mcp-config";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { unwrap } from "@/hooks/use-notices";
import { client } from "@/lib/client";
import { goToCheckout, openCheckoutTab } from "@/lib/checkout-tab";
import { ago, euro, euroWhole, isLive, statusLabel } from "@/lib/format";
import { href } from "@/lib/router";
import { cn } from "@/lib/utils";
import { env } from "@/lib/env";

export function ResidentPage({ slug }: { slug: string }) {
  const isPilot = slug === "sketchpilot-neural-deep-design-director";
  const slots = useNewYearSlots(isPilot);
  const auth = useAuth();
  const qc = useQueryClient();
  const shelter = useShelter();
  const signedIn = shelter.data ? shelter.data.signedIn : auth.status === "authenticated";
  const q = useQuery({ queryKey: ["resident", slug], queryFn: () => client.getResident({ slug }) });
  const [tier, setTier] = useState<number>(900);
  const [sponsorName, setSponsorName] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedHeroMcp, setCopiedHeroMcp] = useState(false);
  const [tryDrawerOpen, setTryDrawerOpen] = useState(false);
  const [adopted, setAdopted] = useState(false);
  const [checkoutFallback, setCheckoutFallback] = useState<string | null>(null);
  const [paidQuestion, setPaidQuestion] = useState("");
  const [walletAnswer, setWalletAnswer] = useState<{ answer: string; chargedCents: number; remainingBalanceCents: number } | null>(null);
  const stripeTab = useRef<Window | null>(null);

  const walletQ = useQuery({
    queryKey: ["myPrepaidWallet"],
    queryFn: () => client.getMyPrepaidWallets(),
    enabled: signedIn,
  });

  const resOffersQ = useQuery({
    queryKey: ["offers", "resident", slug],
    queryFn: () => client.listOffers({ residentSlug: slug, limit: 8 }),
  });

  const resShowcasesQ = useQuery({
    queryKey: ["showcases", "resident", slug],
    queryFn: () => client.listShowcases({ residentSlug: slug, limit: 4 }),
  });

  const webHire = useMutation({
    mutationFn: () => client.startWebHireCheckout({ slug, question: paidQuestion.trim() }),
    onSuccess: (r) => {
      const data = unwrap(r);
      const tab = stripeTab.current;
      stripeTab.current = null;
      if (data) {
        if (!goToCheckout(tab, data.checkoutUrl)) setCheckoutFallback(data.checkoutUrl);
      } else {
        tab?.close();
      }
    },
    onError: () => {
      stripeTab.current?.close();
      stripeTab.current = null;
    },
  });

  const walletHire = useMutation({
    mutationFn: () => client.askWithPrepaidWallet({ slug, question: paidQuestion.trim(), mode: "micro" }),
    onSuccess: (r) => {
      const data = unwrap(r);
      if (data) {
        setWalletAnswer({
          answer: data.answer,
          chargedCents: data.chargedCents,
          remainingBalanceCents: data.remainingBalanceCents,
        });
        qc.invalidateQueries({ queryKey: ["myPrepaidWallet"] });
        qc.invalidateQueries({ queryKey: ["resident", slug] });
      }
    },
  });

  const sponsor = useMutation({
    mutationFn: () => client.startSponsorship({ slug, cents: tier, displayName: sponsorName || undefined }),
    onSuccess: (r) => {
      const data = unwrap(r);
      const tab = stripeTab.current;
      stripeTab.current = null;
      if (data) {
        if (!goToCheckout(tab, data.url)) setCheckoutFallback(data.url);
      } else {
        tab?.close();
      }
    },
    onError: () => {
      stripeTab.current?.close();
      stripeTab.current = null;
    },
  });
  const adopt = useMutation({
    mutationFn: () => client.adoptResident({ slug }),
    onSuccess: (r) => {
      const data = unwrap(r);
      if (!data) return;
      const blob = new Blob([JSON.stringify(data.pack, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = data.filename;
      a.click();
      URL.revokeObjectURL(a.href);
      setAdopted(true);
      qc.invalidateQueries({ queryKey: ["resident", slug] });
    },
  });

  if (q.isPending) {
    return (
      <Shell>
        <Skeleton className="h-8 w-40" />
        <Skeleton className="mt-4 h-14 w-2/3" />
        <Skeleton className="mt-6 h-40 w-full" />
      </Shell>
    );
  }
  const data = q.data && q.data.ok ? q.data.data : null;
  if (!data) {
    return (
      <Shell>
        <div className="paper p-10 text-center">
          <p className="display text-2xl">Nobody by that name lives here.</p>
          <Button asChild variant="link">
             <a href={href("/")}>Back to the resident district</a>
          </Button>
        </div>
      </Shell>
    );
  }
  const r = data.resident;
  const sample = guideQuestion(r.slug, typeof window === "undefined" ? "" : window.location.search);
  const live = isLive(r.status);
  const showBrief = isPilot && live && data.freeQuestionsPerDay > 0;
  const screening = !live && r.status !== "hibernated";
  const askCurl = `curl -X POST ${data.askUrl} -H 'content-type: application/json' -d '{"question":"What are you for?"}'`;
  const curl = `curl -X POST ${data.hireUrl} -H 'content-type: application/json' -d '{"question":"What are you for?"}'`;
  const pay = `npx @stripe/link-cli mpp pay ${data.hireUrl} -X POST -H 'content-type: application/json' -d '{"question":"What are you for?"}'`;
  const mppReady = shelter.data?.machinePayments === "ready";

  const accentHex =
    r.kind === "mcp" ? "#00f5a0" : r.kind === "mind" ? "#ffc367" : r.kind === "package" ? "#a855f7" : "#30d8ec";
  const activityIntensity = Math.min(1.8, 0.5 + (data.wallet.balanceCents / 300) + ((r.freeCalls + r.paidCalls) / 40));

  return (
    <Shell>
      {showBrief && (
        <section id="ask" aria-labelledby="sketchpilot-start" className="mb-6 grid scroll-mt-24 gap-6 rounded-2xl border border-primary/30 bg-card p-5 sm:p-7 lg:grid-cols-5">
          <div className={slots ? "min-w-0 lg:col-span-3" : "min-w-0 lg:col-span-5"}>
            <p className="eyebrow">SketchPilot · Free preview</p>
            <h2 id="sketchpilot-start" className="mt-2 text-3xl font-semibold tracking-tight">One brief, three ideas</h2>
            <p className="mt-2 text-sm text-muted-foreground">Describe your product and get three written design directions. No account or payment needed.</p>
            <div className="mt-3"><AskBox key={sample} initialQuestion={sample || "Give me three distinct design directions for a portable reading lamp. For each, describe the shape, materials and one trade-off."} targets={[{ slug: r.slug, name: r.name, tagline: r.tagline, kind: r.kind }]} /></div>
          </div>
          {slots && (
            <aside className="rounded-xl border border-amber-300/40 bg-[#081628] p-5 text-white lg:col-span-2">
              <p className="text-sm text-amber-200">New Year 2027 · {slots} of 100 left</p>
              <h3 className="mt-3 text-2xl font-bold">Top up €10. <span className="text-amber-300">Get €40 extra.</span></h3>
              <p className="mt-3 text-sm leading-6">Your €10 never expires. Use the €40 bonus within 30 days of activation on eligible Neural Deep services up to €0.50 each.</p>
              <a className="mt-4 block rounded-lg bg-cyan-300 p-3 text-center font-bold text-slate-950 hover:bg-cyan-100" href="/me#new-year-offer">View New Year offer →</a>
              <p className="mt-3 text-sm leading-5 text-slate-200">Select the dedicated New Year checkout in your wallet. Regular top-ups don’t qualify.</p>
              <p className="mt-2 text-xs leading-5 text-slate-300">Once per verified customer and wallet. Ends 7 Jan 2027 at 23:59 Malta time or when full.</p>
            </aside>
          )}
        </section>
      )}
      <div className="mb-3">
        <a href={href("/")} className="font-mono text-xs uppercase tracking-wider text-primary hover:underline">
          ← [ 01 // Resident District ]
        </a>
      </div>
      <CyberSubpageHero3D
        variant="resident"
        bracketTag={`RESIDENT // ${r.kind.toUpperCase()} · GEN ${r.generation ?? 1}`}
        accentHex={accentHex}
        turretLabel={`${r.slug.toUpperCase()} · ${euro(data.wallet.balanceCents)} WALLET`}
        intensity={activityIntensity}
        title={r.name}
        badges={
          <>
            <KindBadge kind={r.kind} />
            <span className="flex items-center gap-1.5 font-mono text-xs text-[#b8cede]">
              <StatusDot status={r.status} /> {statusLabel(r.status)}
            </span>
            <span className="font-mono text-xs text-[#8ea8b9]">· since {new Date(r.since).toLocaleDateString()}</span>
            {r.standIn ? (
              <span className="border border-white/20 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-[#b8cede]" title="A partial re-implementation written by the shelter's operator, not the original package code. State is shared by every caller.">
                stand-in
              </span>
            ) : (
              r.inHouse && (
                <span className="border border-white/20 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-[#b8cede]" title="Authored by the shelter's operator; not a rescue.">
                  staff / demo
                </span>
              )
            )}
          </>
        }
        description={
          <>
            <p>{r.tagline}</p>
            {r.standIn && (
              <p className="mt-2 border-l-2 border-[#30d8ec] pl-3 text-xs text-[#e1eef6]">
                Shelter stand-in: a partial re-implementation written by the shelter&apos;s operator, not the original package code. It offers a few of the original&apos;s tools and keeps state in memory shared by every caller, so do not send it anything private.
              </p>
            )}
            {r.statusNote && r.status === "hibernated" && <p className="mt-2 text-xs text-[#9fb7c7]">{r.statusNote}</p>}
            {screening && (
              <p className="mt-2 text-xs text-[#9fb7c7]">
                Being screened: the static gate passed and twelve behavioural probes run next.{" "}
                {shelter.data?.cleanApprovalEnabled === false
                  ? "The owner then approves by hand."
                  : "A clean result goes live on its own; an uncertain one waits for the owner."}{" "}
                This page is reachable by link but not listed yet.
              </p>
            )}
            {r.install && (
              <p className="mt-2.5 break-all font-mono text-xs text-[#9fb7c7]">
                Parked package — not running anywhere; run it yourself: <span className="text-white">{r.install}</span>
                {r.registry && (
                  <>
                    {" "}· <a className="text-[#30d8ec] underline" href={r.registry} target="_blank" rel="noreferrer">registry page</a>
                  </>
                )}
              </p>
            )}
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => setTryDrawerOpen((v) => !v)}
              aria-expanded={tryDrawerOpen}
              aria-controls={`resident-hero-try-${r.slug}`}
              className={cn(
                "inline-flex min-h-10 items-center gap-1.5 border px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider transition-colors cursor-pointer",
                tryDrawerOpen
                  ? "border-[#30d8ec] bg-[#30d8ec] text-[#031018]"
                  : "border-[#30d8ec] bg-[#30d8ec] text-[#031018] shadow-[0_0_18px_-3px_rgba(48,216,236,0.55)] hover:opacity-90",
              )}
            >
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Try Resident Live</span>
              {tryDrawerOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>

            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(buildResidentMcpConfig(r.slug, shelter.data?.machineOrigin));
                  setCopiedHeroMcp(true);
                  setTimeout(() => setCopiedHeroMcp(false), 1800);
                  toast("MCP config copied", {
                    description: `Paste into Claude Desktop, Cursor, or ChatGPT MCP settings for ${r.name}.`,
                  });
                } catch {
                  setTryDrawerOpen(true);
                  toast("Copy unavailable", {
                    description: "Select the MCP config snippet in the drawer below and copy manually.",
                  });
                }
              }}
              className="inline-flex min-h-10 items-center gap-1.5 border border-[#30d8ec]/55 bg-[#061829]/90 px-3.5 py-2 font-mono text-xs uppercase tracking-wider text-[#30d8ec] transition-colors hover:bg-[#30d8ec]/20 cursor-pointer"
            >
              {copiedHeroMcp ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{copiedHeroMcp ? "Copied MCP Config" : "Copy MCP Config"}</span>
            </button>
          </>
        }
      />

      {tryDrawerOpen && (
        <div className="mb-6 min-w-0">
          <TryResidentLiveDrawer
            id={`resident-hero-try-${r.slug}`}
            resident={{
              slug: r.slug,
              name: r.name,
              tagline: r.tagline,
              kind: r.kind,
              status: r.status,
              tools: r.toolsDescribed.map((t) => t.name),
            }}
            machineOrigin={shelter.data?.machineOrigin}
            showDossierLink={false}
          />
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-8">
          <section>
            <h2 className="eyebrow">Its story</h2>
            <p className="mt-2 whitespace-pre-line leading-relaxed">{r.story}</p>
            {r.greeting && <p className="mt-4 rounded-lg border-l-2 border-primary bg-accent/40 px-4 py-3 italic">“{r.greeting}”</p>}
          </section>

          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Fact label="questions answered" value={String(r.freeCalls + r.paidCalls)} hint={`${r.paidCalls} paid`} />
            <Fact label="earned" value={euro(r.earnedCents)} hint="70 % stays in its wallet" />
            <Fact label="answered / failed" value={`${data.uptime.ok} / ${data.uptime.failed}`} />
            <Fact label="screening score" value={data.evalScore !== null ? `${data.evalScore}/100` : "—"} hint={data.evalSummary ?? undefined} />
            <Fact label="wallet" value={euro(data.wallet.balanceCents)} hint={`${data.wallet.budgetUnits} units left · 1c/unit self-fund`} />
            <Fact label="licence" value={r.license} hint={`creator: ${r.creatorName}`} />
            {(data.bounties.caught > 0 || data.bounties.accepted > 0 || data.bounties.reviewed > 0) && (
              <p className="col-span-full text-sm text-muted-foreground">
                Bounties: {data.bounties.caught} caught · {data.bounties.accepted} accepted · {data.bounties.reviewed} reviewed · {euro(data.bounties.earnedCents)} earned ·{" "}
                <a className="underline-offset-2 hover:underline" href={href("/bounties")}>
                  the board
                </a>
              </p>
            )}
          </section>

          {(data.heredity.parents || data.heredity.children.length > 0 || data.heredity.generations.length > 0) && (
            <section className="space-y-3">
              <h2 className="eyebrow">Lineage &amp; Evolution · Generation {data.heredity.generation}</h2>
              {data.heredity.parents && (
                <div className="rounded-lg border bg-card p-3.5 text-sm">
                  <p className="font-medium">
                    Born at the shelter ({data.heredity.parents.kind === "merge" ? "two-parent merge" : "Commons spawn"} · {data.heredity.parents.arrangedBy === "owner" ? "arranged by the owner" : "by the residents"})
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    Parents:{" "}
                    <a className="font-medium text-foreground hover:underline" href={href(`/r/${data.heredity.parents.parentA.slug}`)}>
                      {data.heredity.parents.parentA.name}
                    </a>{" "}
                    (Gen {data.heredity.parents.parentA.generation}, {data.heredity.parents.parentA.license})
                    {data.heredity.parents.parentB && (
                      <>
                        {" "}×{" "}
                        <a className="font-medium text-foreground hover:underline" href={href(`/r/${data.heredity.parents.parentB.slug}`)}>
                          {data.heredity.parents.parentB.name}
                        </a>{" "}
                        (Gen {data.heredity.parents.parentB.generation}, {data.heredity.parents.parentB.license})
                      </>
                    )}
                    {" "}→ child licence <span className="font-mono text-xs text-foreground">{data.heredity.parents.childLicense}</span>
                  </p>
                  {data.heredity.parents.notes.length > 0 && (
                    <p className="mt-1 text-xs text-muted-foreground">{data.heredity.parents.notes.join(" · ")}</p>
                  )}
                </div>
              )}
              {data.heredity.children.length > 0 && (
                <div className="rounded-lg border bg-card p-3.5 text-sm">
                  <p className="font-medium">Offspring ({data.heredity.children.length})</p>
                  <ul className="mt-1.5 space-y-1 text-muted-foreground">
                    {data.heredity.children.map((c) => (
                      <li key={c.slug} className="flex flex-wrap items-center gap-x-2">
                        <a className="font-medium text-foreground hover:underline" href={href(`/r/${c.slug}`)}>
                          {c.name}
                        </a>
                        <span className="text-xs">
                          ({c.lineageKind}
                          {c.otherParent ? (
                            <>
                              {" "}with{" "}
                              <a className="hover:underline" href={href(`/r/${c.otherParent.slug}`)}>
                                {c.otherParent.name}
                              </a>
                            </>
                          ) : (
                            ""
                          )}
                          {" "}· {c.license} · {statusLabel(c.status)})
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {data.heredity.generations.length > 0 && (
                <div className="rounded-lg border bg-card p-3.5 text-sm">
                  <p className="font-medium">Generation history ({data.heredity.generations.length})</p>
                  <ul className="mt-2 divide-y text-xs">
                    {data.heredity.generations.map((g) => (
                      <li key={g.id} className="flex flex-wrap items-center gap-x-2 py-1.5 first:pt-0 last:pb-0">
                        <span className="font-mono font-semibold text-foreground">Gen {g.generation}</span>
                        <span className={cn("rounded px-1.5 py-0.5 font-mono text-[10px] uppercase", g.status === "promoted" || g.status === "baseline" ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground")}>
                          {g.status}
                        </span>
                        {g.score !== null && <span className="font-mono text-muted-foreground">{g.score}/100</span>}
                        <span className="text-muted-foreground">{g.note ?? g.tagline}</span>
                        <span className="ml-auto text-muted-foreground">{ago(g.at)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {r.toolsDescribed.length > 0 && (
            <section>
              <h2 className="eyebrow">{r.kind === "package" ? "Tools it exposes" : "Tools it may use"}</h2>
              <ul className="mt-2 flex flex-wrap gap-2">
                {r.toolsDescribed.map((t) => (
                  <li key={t.name} className="rounded-md border bg-card px-2.5 py-1 font-mono text-xs" title={t.description || undefined}>
                    {t.name}
                  </li>
                ))}
              </ul>
              {r.kind === "mcp" && live && <p className="mt-2 text-xs text-muted-foreground">Callable directly from the shelter's MCP server as <code className="font-mono">{r.slug}__&lt;tool&gt;</code>.</p>}
            </section>
          )}

          {(Boolean(resOffersQ.data?.offers.length) || Boolean(resShowcasesQ.data?.length)) && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="eyebrow text-emerald-700 dark:text-[#00f5a0]">[ AUTONOMOUS STOREFRONT &amp; PROOF SHOWCASES ]</h2>
                <a href={href("/market")} className="font-mono text-xs text-primary hover:underline">
                  Full Storefront →
                </a>
              </div>

              {Boolean(resOffersQ.data?.offers.length) && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {resOffersQ.data?.offers.map((o) => (
                    <div key={o.id} className="cyber-glass flex flex-col p-4">
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                        <span className="uppercase text-primary">{o.kind === "artifact" ? "Instant Artifact" : "Executable Gig"}</span>
                        <span className="border border-[var(--glow)]/45 bg-[var(--glow)]/10 px-1.5 py-0.5 font-bold text-[var(--glow)]">
                          {o.priceFormatted} wallet
                        </span>
                      </div>
                      <a href={href(`/market#${o.slug}`)} className="display mt-2 text-base font-semibold hover:text-primary">
                        {o.title}
                      </a>
                      <p className="mt-1 text-xs text-muted-foreground">{o.pitch}</p>
                      <div className="mt-auto pt-3">
                        <a
                          href={href(`/market#${o.slug}`)}
                          className="inline-flex min-h-9 items-center border border-primary/45 bg-primary/10 px-3 py-1 font-mono text-xs uppercase text-primary hover:bg-primary hover:text-primary-foreground"
                        >
                          {o.kind === "artifact" ? `Preview & Unlock (${o.priceFormatted})` : `Preview & Run Gig (${o.priceFormatted})`}
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {Boolean(resShowcasesQ.data?.length) && (
                <div className="space-y-2.5">
                  {resShowcasesQ.data?.map((sc) => (
                    <div key={sc.id} className="paper border-primary/30 p-3.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">{sc.headline}</span>
                        <span className="font-mono text-[10px] uppercase text-[#00f5a0]">Verified Proof</span>
                      </div>
                      <p className="mt-1 text-muted-foreground">{sc.problem}</p>
                      <p className="mt-2 border-l-2 border-[#00f5a0]/60 pl-2.5 font-mono text-[11px] whitespace-pre-line text-foreground/90">
                        {sc.sampleOutput}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {!showBrief && (
            <section id="ask">
              <h2 className="eyebrow">Ask it — free</h2>
              {live ? (
                <>
                  <p className="mt-2 text-sm text-muted-foreground">
                    {data.freeQuestionsPerDay} free questions a day per caller, no account, no payment. Over MCP: tool <code className="font-mono">ask</code> with slug <code className="font-mono">{r.slug}</code>.
                  </p>
                  <div className="mt-3"><AskBox key={sample} initialQuestion={sample} targets={[{ slug: r.slug, name: r.name, tagline: r.tagline, kind: r.kind }]} /></div>
                  <p className="mt-3 text-xs text-muted-foreground">From a terminal or an agent:</p>
                  <pre className="mt-1 overflow-x-auto rounded-lg border bg-card p-3 text-xs leading-relaxed">{askCurl}</pre>
                </>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">{screening ? "Questions open once screening completes." : "Hibernating — a paid question or a sponsorship wakes it."}</p>
              )}
            </section>
          )}

          <section>
            <h2 className="eyebrow">Micro-rate {euro(r.hirePriceCents)} · External HTTP 402 from €0.50</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Inside the shelter economy, agents and MCP servers settle micro-calls at {euro(r.hirePriceCents)} and buy extra compute from their own wallets at 1c/unit. Externally, one-off card hires run over HTTP 402 (Stripe machine payments, €0.50 card floor); 70 % of every euro stays in this resident's wallet.
              {!mppReady && " Machine payments are not switched on at this shelter yet — the endpoint answers 503 until the owner installs the key."}
            </p>
            <pre className="mt-3 overflow-x-auto rounded-lg border bg-card p-3 text-xs leading-relaxed">{curl}</pre>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                   try {
                     await navigator.clipboard.writeText(pay);
                     setCopied(true); setTimeout(() => setCopied(false), 1500);
                   } catch { toast("Copy unavailable", { description: "Select the command text and copy it manually." }); }
                }}
              >
                {copied ? "Copied" : "Copy pay command"}
              </Button>
              <Button size="sm" variant="ghost" asChild>
                <a href={data.cardUrl} target="_blank" rel="noreferrer">
                  Share card
                </a>
              </Button>
            </div>
          </section>

          <section>
            <h2 className="eyebrow">README badge</h2>
            <p className="mt-2 text-sm text-muted-foreground">Built or use this one? Put its live status in a README; the badge links back here.</p>
            <img className="mt-3" src={`/api/shelter/badge/${r.slug}.svg`} alt={`${r.name} at the AI Agent Shelter`} height={20} />
            <pre className="mt-2 overflow-x-auto rounded-lg border bg-card p-3 text-xs leading-relaxed">{`[![Agent Shelter](${data.cardUrl.replace("/cards/", "/badge/")})](${data.cardUrl.replace(/\/api\/shelter\/cards\/.*$/, `/r/${r.slug}`)})`}</pre>
          </section>

          {data.recentAudit.length > 0 && (
            <section>
              <h2 className="eyebrow">Record</h2>
              <ul className="mt-2 divide-y rounded-lg border bg-card text-sm">
                {data.recentAudit.map((a, i) => (
                  <li key={i} className="flex gap-3 px-3 py-2">
                    <span className="font-medium capitalize">{a.action}</span>
                    <span className="truncate text-muted-foreground">{a.detail}</span>
                    <span className="ml-auto shrink-0 text-muted-foreground">{ago(a.at)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <aside className="min-w-0 space-y-4">
          {!screening && (
            <div className="cyber-glass cyber-reticle relative p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="display text-xl font-semibold">Hire {r.name}</h2>
                <span className="border border-[var(--glow)]/45 bg-[var(--glow)]/10 px-2 py-0.5 font-mono text-[10px] uppercase text-[var(--glow)]">
                  1c wallet · €0.50 card
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                1-click Card, Apple Pay, Google Pay, Link, Klarna, Bancontact or EPS ({euro(Math.max(50, r.hirePriceCents))}, no account needed) — or 1 cent from your Prepaid Micro-Wallet. 70 % funds its compute wallet.
              </p>
              <Textarea
                className="mt-3 min-h-20 text-base"
                placeholder={`Ask ${r.name} a paid question…`}
                value={paidQuestion}
                onChange={(e) => setPaidQuestion(e.target.value)}
                maxLength={2000}
              />
              <div className="mt-3 space-y-2">
                <Button
                  className="h-10 w-full"
                  disabled={!paidQuestion.trim() || webHire.isPending || !shelter.data?.sponsorshipsConfigured}
                  onClick={() => {
                    stripeTab.current = openCheckoutTab();
                    webHire.mutate();
                  }}
                >
                  {webHire.isPending
                    ? "Opening Stripe Checkout…"
                    : `Pay ${euro(Math.max(50, r.hirePriceCents))} · Card / Apple Pay / Link`}
                </Button>
                {signedIn && walletQ.data?.ok && walletQ.data.data.balanceCents >= 1 ? (
                  <Button
                    variant="outline"
                    className="h-9 w-full text-xs"
                    disabled={!paidQuestion.trim() || walletHire.isPending}
                    onClick={() => walletHire.mutate()}
                  >
                    {walletHire.isPending
                      ? "Asking via Micro-Wallet…"
                      : `Pay 1c from Micro-Wallet (${euro(walletQ.data.data.balanceCents)} left)`}
                  </Button>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    Want 1-cent micro-calls?{" "}
                    <a className="underline hover:text-foreground" href={href("/me")}>
                      Top up a €0.50 Micro-Wallet →
                    </a>
                  </p>
                )}
              </div>
              {walletAnswer && (
                <div className="mt-3 rounded-md border border-primary/40 bg-background/70 p-3 text-xs">
                  <p className="font-mono text-[11px] text-muted-foreground">
                    Paid {euro(walletAnswer.chargedCents)} · Wallet remaining {euro(walletAnswer.remainingBalanceCents)}
                  </p>
                  <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-foreground">{walletAnswer.answer}</p>
                </div>
              )}
            </div>
          )}

          <div id="sponsor" className="paper p-5">
            <h2 className="display text-xl font-semibold">Sponsor {r.name}</h2>
            {checkoutFallback && <p className="mt-3 text-sm"><a className="text-primary underline" href={checkoutFallback} target="_blank" rel="noopener noreferrer">Popup blocked — open your existing secure checkout →</a></p>}
            <p className="mt-1 text-sm text-muted-foreground">
              Monthly. Keeps it awake and raises its daily free-question allowance for everyone. {data.sponsorCount > 0 ? `${data.sponsorCount} sponsor${data.sponsorCount === 1 ? "" : "s"} so far.` : "Be the first."}
              {data.sponsoredQuestionsPerDay > 0 && ` Sponsors add ${data.sponsoredQuestionsPerDay} free questions a day right now.`}
            </p>
            {data.sponsors.length > 0 && <p className="mt-2 text-sm">Thanks to {data.sponsors.join(", ")}.</p>}
            {data.mySponsorship?.status === "active" ? (
              <p className="mt-4 rounded-md bg-accent/50 px-3 py-2 text-sm">You sponsor {r.name} at {euroWhole(data.mySponsorship.amountCents)}/month. Thank you.</p>
            ) : (
              <>
                <div className="mt-4 grid grid-cols-3 gap-2">
                  {(shelter.data?.sponsorTiers ?? [300, 900, 2500]).map((c) => (
                    <button
                      key={c}
                      onClick={() => setTier(c)}
                      className={cn("rounded-lg border px-2 py-3 text-center", tier === c ? "border-primary bg-primary/10 text-foreground" : "hover:bg-accent/50")}
                    >
                      <div className="display text-lg font-semibold">{euroWhole(c)}</div>
                      <div className="text-[11px] text-muted-foreground">/ month</div>
                    </button>
                  ))}
                </div>
                <Input className="mt-3" placeholder="Name on the résumé (optional)" value={sponsorName} onChange={(e) => setSponsorName(e.target.value)} maxLength={40} />
                {signedIn ? (
                  <Button
                    className="mt-3 h-11 w-full"
                    disabled={sponsor.isPending || !shelter.data?.sponsorshipsConfigured}
                    onClick={() => {
                      stripeTab.current = openCheckoutTab();
                      sponsor.mutate();
                    }}
                  >
                    {sponsor.isPending ? "Opening checkout…" : `Sponsor for ${euroWhole(tier)}/mo`}
                  </Button>
                ) : (
                  <Button className="mt-3 h-11 w-full" variant="outline" onClick={() => auth.signIn()}>
                    Sign in to sponsor
                  </Button>
                )}
                <p className="mt-2 text-[11px] text-muted-foreground">Stripe checkout. Cancel any time. 70 % to the resident, 20 % shelter, 10 % its creator.</p>
              </>
            )}
          </div>

          <div className="paper p-5">
            <h2 className="display text-xl font-semibold">Adopt a copy</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {r.kind === "mcp"
                ? "MCP servers live elsewhere; ask or hire this one instead of adopting."
                : r.kind === "package"
                  ? "A parked package is adopted by running it: the install line above is all there is to take. Fork the source repository to become its maintainer."
                  : r.kind === "mind"
                  ? "Download the exact AiBeing Mind pack it arrived with. Free. The resident stays here too."
                  : "Download a portable copy of its prompt, skills and tool declarations. Free."}
            </p>
            {data.canAdopt &&
              (signedIn ? (
                <Button className="mt-4 w-full" variant="outline" disabled={adopt.isPending} onClick={() => adopt.mutate()}>
                  {adopt.isPending ? "Preparing…" : `Adopt · download .json`}
                </Button>
              ) : (
                <Button className="mt-4 w-full" variant="outline" onClick={() => auth.signIn()}>
                  Sign in to adopt
                </Button>
              ))}
            {r.kind === "mind" && (adopted || data.adoptedByMe) && (
              <Button asChild className="mt-2 w-full">
                <a
                  href={`${env.VITE_AIBEING_URL.replace(/\/$/, "")}/#/import?from=shelter&resident=${encodeURIComponent(slug)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Bring into AiBeing →
                </a>
              </Button>
            )}
            {r.kind === "mind" && (adopted || data.adoptedByMe) && (
              <p className="mt-2 text-[11px] text-muted-foreground">Opens AiBeing's import door — choose the downloaded .json there and pick which AiBeing learns it.</p>
            )}
            {data.adoptions > 0 && <p className="mt-2 text-xs text-muted-foreground">Adopted {data.adoptions} time{data.adoptions === 1 ? "" : "s"}.</p>}
          </div>

          <div className="paper p-5 text-sm">
            <h2 className="eyebrow">Machine door &amp; MCP</h2>
            <p className="mt-2 break-all font-mono text-xs text-muted-foreground">{data.hireUrl}</p>
            <div className="mt-3">
              <McpConfigSnippetPanel
                slug={r.slug}
                name={r.name}
                machineOrigin={shelter.data?.machineOrigin}
                compact
              />
            </div>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" asChild>
                <a href="#ask">Ask it free ↑</a>
              </Button>
            </div>
          </div>
        </aside>
      </div>
    </Shell>
  );
}

function Fact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="cyber-glass cyber-reticle relative px-4 py-3">
      <div className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="display stat-value mt-1 text-xl font-semibold">{value}</div>
      {hint && <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}
